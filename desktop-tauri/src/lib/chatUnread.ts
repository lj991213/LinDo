import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchChatChannels, markManualRetryIntent, SiteError } from "./api";
import { diagLog } from "./diagnostics";
import { discourseMessageBus } from "./messageBus";

import { remainingUnread, type ChatRead, channelRows, chatEventMessage, type Message, type Channel } from "./communityTools";

const CHAT_SNAPSHOT_INTERVAL_MS = 60_000;
const CHAT_RESUME_AGE_MS = 30_000;

type LiveHandler = (message: Message, seq: number, previous?: number) => void;

interface ChatSnapshot {
  channels: Channel[];
  unread: boolean;
  cursors: Map<string, number>;
}

export function parseDirectChatSnapshot(data: any, userId: number): ChatSnapshot | null {
  const channels = data?.direct_message_channels;
  const tracking = data?.tracking?.channel_tracking;
  if (!Array.isArray(channels) || !tracking || typeof tracking !== "object" || Array.isArray(tracking)) return null;
  const cursor = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : -1;
  const ids = data.meta?.message_bus_last_ids;
  const cursors = new Map<string, number>([
    ["/chat/new-channel", cursor(ids?.new_channel)],
    [`/chat/user-tracking-state/${userId}`, cursor(ids?.user_tracking_state)],
    [`/chat/bulk-user-tracking-state/${userId}`, cursor(ids?.bulk_user_tracking_state)],
    [`/chat/user-channel-mute/${userId}`, cursor(ids?.user_channel_mute)],
  ]);
  let unread = false;
  for (const channel of channels) {
    if (!Number.isSafeInteger(channel?.id) || channel.id <= 0) return null;
    if (channel.current_user_membership?.muted) continue;
    const state = tracking[channel.id];
    if (!Number.isSafeInteger(state?.unread_count) || state.unread_count < 0) return null;
    unread ||= state.unread_count > 0 || state.watched_threads_unread_count > 0;
    cursors.set(`/chat/${channel.id}/new-messages`, cursor(channel.meta?.message_bus_last_ids?.new_messages));
  }
  return { unread, cursors, channels: channelRows(data, userId) };
}

export function useChatReads(owner: string) {
  const records = useMemo(() => ({
    confirmed: new Map<number, ChatRead>(), attempted: new Map<number, number>(), pending: new Set<number>(),
  }), [owner]);
  const [, redraw] = useState(0);
  const confirm = useCallback((id: number, through: number, row?: Channel) => {
    if ((records.confirmed.get(id)?.through ?? 0) >= through) return;
    records.confirmed.set(id, {through, row});
    redraw(n => n + 1);
  }, [records]);
  return { ...records, confirm };
}

// Read receipts and new-message events invalidate the same server snapshot. Keeping
// one scheduled read also coalesces bursts from several channels or devices.
export function useDirectChatUnread(
  userId: number | undefined,
  username: string | undefined,
  paused: boolean,
  nudgeNonce = 0,
  viewingChat = false,
  viewingMessages = false
) {
  const owner = userId && username ? `${userId}:${username}` : "";
  const receipts = useChatReads(owner);
  const [updates, setUpdates] = useState<Record<number,number>>({});
  const retry = useRef<(() => void) | null>(null);
  const refresh = useRef<(() => void) | null>(null);
  const nudge = useRef<(() => void) | null>(null);
  const refreshStale = useRef<(() => void) | null>(null);
  const lastSuccess = useRef({ owner: "", at: 0 });
  // Preserve Retry-After across verification overlays and focus changes.
  const serverQuiet = useRef({ owner: "", until: 0 });
  const viewingChatRef = useRef(viewingChat);
  viewingChatRef.current = viewingChat;
  const [loadingOwner, setLoadingOwner] = useState("");
  const busActiveRef = useRef(false);
  const active = useRef<{ owner: string; id: number; handler: LiveHandler } | null>(null);
  const listen = useCallback((id: number, handler: LiveHandler) => {
    const listener = { owner, id, handler };
    active.current = listener;
    return () => { if (active.current === listener) active.current = null; };
  }, [owner]);
  const fallbackPollingNeeded = useCallback(
    () => discourseMessageBus.topicFallbackNeeded && !busActiveRef.current,
    []
  );
  const [failure, setFailure] = useState("");
  const [deferredOwner, defer] = useState("");
  const [snapshot, setSnapshot] = useState({ owner: "", unread: false, channels: [] as Channel[] });
  const upsertChannel = useCallback((rawChannel: unknown) => {
    if (!owner || !userId || !rawChannel || typeof rawChannel !== "object") return;
    const chId = Number((rawChannel as { id?: unknown }).id || 0);
    if (!(chId > 0)) return;
    const parsed = channelRows(
      {
        direct_message_channels: [rawChannel],
        tracking: { channel_tracking: { [String(chId)]: { unread_count: 0 } } },
      },
      userId
    )?.[0];
    if (!parsed) return;
    setSnapshot((prev) => ({
      owner: prev.owner || owner,
      unread: prev.unread,
      channels: [parsed, ...(prev.owner === owner ? prev.channels.filter((c) => c.id !== parsed.id) : [])],
    }));
  }, [owner, userId]);
  const noteRoomLatest = useCallback((channelId: number, last: Message) => {
    if (!owner || !(channelId > 0) || !(last?.id > 0)) return;
    setSnapshot((prev) => {
      if (prev.owner !== owner) return prev;
      const idx = prev.channels.findIndex((c) => c.id === channelId);
      if (idx < 0) return prev;
      const target = prev.channels[idx];
      if ((target.lastId ?? 0) >= last.id) return prev;
      const wasCovered = remainingUnread(target, receipts.confirmed.get(channelId)) <= (target.threadUnread || 0);
      const previewText = (last.text?.trim() || last.attachments?.[0]?.name || target.preview || "").slice(0, 160);
      const updated: Channel = {
        ...target,
        lastId: last.id,
        unread: wasCovered ? (target.threadUnread || 0) : target.unread,
        preview: previewText,
        date: last.date || target.date,
      };
      const nextChannels = prev.channels.slice();
      nextChannels[idx] = updated;
      return { ...prev, channels: nextChannels };
    });
  }, [owner, receipts]);
  useEffect(() => {
    busActiveRef.current = false;
  }, [owner]);
  useEffect(() => {
    if (!owner || !userId || paused) {
      if (!owner) {
        lastSuccess.current = { owner: "", at: 0 };
        setSnapshot({ owner: "", unread: false, channels: [] as Channel[] });
        setFailure("");
        setLoadingOwner("");
      }
      return;
    }
    setUpdates({});
    const sequences = new Map<number, number>();
    let disposed = false;
    let reading = false;
    let pendingInteractive = false;
    let failures = 0;
    let dirty = false;
    let serverProtectedUntil = serverQuiet.current.owner === owner ? serverQuiet.current.until : 0;
    let nextAllowed = serverProtectedUntil;
    let protectedUntil = serverProtectedUntil;
    let transportFailed = false;
    let timer: ReturnType<typeof setTimeout>;
    let scheduledAt = Infinity;
    const subscriptions = new Map<string, () => void>();
    function schedule(delay = 300) {
      clearTimeout(timer);
      if (disposed || document.hidden) return;
      if (reading) { dirty = true; return; }
      const now = Date.now();
      scheduledAt = Math.max(now + delay, nextAllowed);
      timer = setTimeout(() => void read(false), scheduledAt - now);
    }
    async function read(interactive = false) {
      scheduledAt = Infinity;
      if (disposed || document.hidden) return;
      if (reading) {
        if (interactive) pendingInteractive = true;
        else dirty = true;
        return;
      }
      clearTimeout(timer);
      defer("");
      reading = true;
      if (interactive) setLoadingOwner(owner);
      transportFailed = false;
      dirty = false;
      let cooldown = Math.min(60_000 * 2 ** Math.min(failures, 2), 180_000);
      let localDeferMs = 0;
      try {
        // A timer must never claim an interactive request just because the chat tab is open.
        const next = parseDirectChatSnapshot(await fetchChatChannels(owner, interactive), userId!);
        if (disposed) return;
        if (!next) {
          diagLog("WARN", "NETWORK", "ChatList", "会话列表未更新", "reason=invalid_channels_or_tracking");
          setFailure(owner);
          return;
        }
        setFailure("");
        lastSuccess.current = { owner, at: Date.now() };
        protectedUntil = 0;
        serverProtectedUntil = 0;
        serverQuiet.current = { owner, until: 0 };
        failures = 0;
        cooldown = 8_000;
        for (const [channel, unsub] of subscriptions) {
          if (!next.cursors.has(channel)) { unsub(); subscriptions.delete(channel); }
        }
        for (const [channel, cursor] of next.cursors) {
          if (!subscriptions.has(channel)) {
            const incoming = channel.endsWith("/new-messages");
            const chatId = incoming ? Number(channel.split("/")[2]) : 0;
            subscriptions.set(channel, discourseMessageBus.subscribe(channel, (data, seq) => {
              busActiveRef.current = true;
              if (chatId && !disposed) {
                const previous = sequences.get(chatId);
                if (previous != null && seq <= previous) return;
                sequences.set(chatId, seq);
                setUpdates(old => ({...old, [chatId]:seq}));
                const listener = active.current;
                if (listener?.id === chatId && listener.owner === owner && (previous == null || seq === previous + 1)) {
                  const row = chatEventMessage(chatId, data);
                  if (row) listener.handler(row, seq, previous);
                }
              }
              schedule();
            }, cursor));
          }
        }
        setSnapshot({ owner, unread: next.unread, channels: next.channels });
      } catch (error) {
        if (disposed) return;
        if (error instanceof SiteError && error.isLocalCooldown) {
          // Post-verify local quiet window deferral is NOT a server error: never mark failed or lock for 60-180s.
          localDeferMs = Math.min(Math.max(error.localCooldownMs || 1_500, 350), 21_000) + 150;
          cooldown = localDeferMs;
        } else {
          if (error instanceof SiteError) {
            transportFailed = error.status === 0 && !error.isAuthRequired && !error.isCancelled &&
              !error.isVerification && !error.isChallenge429 && !error.retryAfterMs;
            cooldown = Math.max(cooldown, error.retryAfterMs || 0);
            if (error.status === 429 || error.isVerification || error.isChallenge429 || error.retryAfterMs > 0) {
              protectedUntil = Date.now() + cooldown;
              if (error.retryAfterMs > 0) {
                serverProtectedUntil = Date.now() + error.retryAfterMs;
                serverQuiet.current = { owner, until: serverProtectedUntil };
              }
            }
          }
          if (!disposed) setFailure(owner);
        }
      } finally {
        reading = false;
        if (disposed) return;
        setLoadingOwner("");
        if (!localDeferMs && cooldown >= 60_000) failures++;
        if (pendingInteractive && Date.now() < serverProtectedUntil) {
          pendingInteractive = false;
          defer(owner);
        }
        if (pendingInteractive && !document.hidden) {
          pendingInteractive = false;
          void read(true);
        } else if (localDeferMs > 0) {
          nextAllowed = Date.now() + localDeferMs;
          schedule(localDeferMs);
        } else {
          nextAllowed = Date.now() + cooldown;
          schedule(dirty ? 300 : CHAT_SNAPSHOT_INTERVAL_MS);
        }
      }
    }
    // Deliberate user retry/refresh runs in foreground immediately unless an explicit server Retry-After is active.
    retry.current = () => {
      if (disposed || document.hidden) return;
      if (Date.now() < serverProtectedUntil) { defer(owner); schedule(0); return; }
      protectedUntil = 0;
      nextAllowed = 0;
      setFailure("");
      markManualRetryIntent();
      void read(true);
    };
    refresh.current = () => {
      if (disposed || document.hidden) return;
      if (Date.now() < serverProtectedUntil) return;
      protectedUntil = 0;
      nextAllowed = 0;
      setFailure("");
      markManualRetryIntent();
      void read(true);
    };
    nudge.current = () => {
      if (disposed || document.hidden || Date.now() < protectedUntil) return;
      schedule(250);
    };
    // Only a failed transport read can be brought forward on reconnect.
    // One timer coalesces repeated online events. Keep server cooldowns intact.
    const online = () => {
      if (!transportFailed || disposed || reading || document.hidden || Date.now() < protectedUntil) return;
      transportFailed = false;
      nextAllowed = 0;
      schedule(500);
    };
    window.addEventListener("online", online);
    const resume = () => {
      if (reading || disposed) return;
      if (document.hidden) {
        clearTimeout(timer);
        scheduledAt = Infinity;
        return;
      }
      const age = lastSuccess.current.owner === owner ? Date.now() - lastSuccess.current.at : Infinity;
      // Visibility changes can restore a cancelled timer. Keep the original deadline on quick returns.
      const delay = age >= CHAT_RESUME_AGE_MS ? 1_000 : CHAT_SNAPSHOT_INTERVAL_MS - age;
      if (Date.now() + delay < scheduledAt) schedule(delay);
    };
    refreshStale.current = resume;
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    if (lastSuccess.current.owner === owner) resume();
    else schedule(viewingChatRef.current ? 0 : 1500);
    return () => {
      disposed = true;
      retry.current = null;
      refresh.current = null;
      nudge.current = null;
      refreshStale.current = null;
      setLoadingOwner("");
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", online);
      subscriptions.forEach(unsub => unsub());
    };
  }, [owner, userId, paused]);
  const ready = !!owner && snapshot.owner === owner;
  const failed = !!owner && failure === owner;
  const loading = !!owner && loadingOwner === owner;
  const wasViewingChat = useRef(false);
  useEffect(() => {
    const opening = viewingChat && !wasViewingChat.current;
    wasViewingChat.current = viewingChat;
    if (paused || !owner) return;
    if (opening && !ready) refresh.current?.();
    else if (viewingMessages || viewingChat) refreshStale.current?.();
  }, [viewingChat, viewingMessages, paused, owner, ready]);
  const lastNudgeRef = useRef(nudgeNonce);
  useEffect(() => {
    if (nudgeNonce === lastNudgeRef.current) return;
    lastNudgeRef.current = nudgeNonce;
    if (!paused && owner) nudge.current?.();
  }, [nudgeNonce, paused, owner]);
  const chatList = {
    ready, failed, loading, deferred: !!owner && deferredOwner === owner, paused: paused || !owner, listen, receipts,
    fallbackPollingNeeded, noteRoomLatest,
    retry: () => { if (failed && !paused) retry.current?.(); },
    refresh: () => { if (!paused && owner) refresh.current?.(); },
  };
  const unreadCount = ready ? snapshot.channels.reduce((count, channel) =>
    channel.direct ? count + remainingUnread(channel, receipts.confirmed.get(channel.id)) : count, 0) : 0;
  return ready
    ? { ...snapshot, unread: unreadCount > 0, unreadCount, updates, chatList, upsertChannel }
    : { unread: false, unreadCount: 0, channels: [], updates: {}, chatList, upsertChannel };
}
