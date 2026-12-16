import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchChatChannels, markManualRetryIntent, SiteError } from "./api";
import { diagLog } from "./diagnostics";
import { discourseMessageBus } from "./messageBus";

import { remainingUnread, type ChatRead, channelRows, chatEventMessage, type Message, type Channel } from "./communityTools";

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
  viewingChat = false
) {
  const owner = userId && username ? `${userId}:${username}` : "";
  const receipts = useChatReads(owner);
  const [updates, setUpdates] = useState<Record<number,number>>({});
  const retry = useRef<(() => void) | null>(null);
  const refresh = useRef<(() => void) | null>(null);
  const nudge = useRef<(() => void) | null>(null);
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
    let confirmedUnread = false;
    let dirty = false;
    let nextAllowed = 0;
    let protectedUntil = 0;
    let serverProtectedUntil = 0;
    let transportFailed = false;
    let timer: ReturnType<typeof setTimeout>;
    const subscriptions = new Map<string, () => void>();
    function schedule(delay = 300) {
      clearTimeout(timer);
      if (disposed || document.hidden) return;
      if (reading) { dirty = true; return; }
      timer = setTimeout(() => void read(false), Math.max(delay, nextAllowed - Date.now()));
    }
    async function read(interactive = false) {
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
      let cooldown = 60_000;
      let localDeferMs = 0;
      try {
        const useForeground = interactive || viewingChatRef.current;
        const next = parseDirectChatSnapshot(await fetchChatChannels(owner, useForeground), userId!);
        if (disposed) return;
        if (!next) {
          diagLog("WARN", "NETWORK", "ChatList", "会话列表未更新", "reason=invalid_channels_or_tracking");
          setFailure(owner);
          return;
        }
        setFailure("");
        protectedUntil = 0;
        serverProtectedUntil = 0;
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
              if (!incoming || !confirmedUnread || reading) schedule();
            }, cursor));
          }
        }
        confirmedUnread = next.unread;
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
              }
            }
          }
          if (!disposed) setFailure(owner);
        }
      } finally {
        reading = false;
        if (!disposed) setLoadingOwner("");
        if (pendingInteractive && !disposed && !document.hidden) {
          pendingInteractive = false;
          void read(true);
        } else if (localDeferMs > 0) {
          nextAllowed = Date.now() + localDeferMs;
          schedule(localDeferMs);
        } else {
          nextAllowed = Date.now() + cooldown;
          schedule(dirty ? 300 : 180_000);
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
    const resume = () => schedule();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    schedule(viewingChatRef.current ? 0 : 1500);
    return () => {
      disposed = true;
      retry.current = null;
      refresh.current = null;
      nudge.current = null;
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
  useEffect(() => {
    if (!viewingChat || paused || !owner) return;
    if (!ready) {
      refresh.current?.();
    }
  }, [viewingChat, paused, owner, ready]);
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
  const unread = ready && snapshot.channels.some(c => c.direct && remainingUnread(c, receipts.confirmed.get(c.id)) > 0);
  return ready
    ? { ...snapshot, unread, updates, chatList, upsertChannel }
    : { unread: false, channels: [], updates: {}, chatList, upsertChannel };
}
