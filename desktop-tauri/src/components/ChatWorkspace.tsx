import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { fetchChatHistory, handleTitlebarMouseDown, markChatRead, sendChatMessage, SiteError } from "../lib/api";
import { extractSyncClipboardFiles, fileToPreparedUpload, handleComposerTextareaPaste, prepareDroppedPaths, type PreparedUploadFile } from "../lib/composerMedia";
import { mergeChatArrival, remainingUnread, type Channel, type Message, type Quote } from "../lib/communityTools";
import { useChatReads } from "../lib/chatUnread";
import { discourseMessageBus } from "../lib/messageBus";
import { AvatarWithFlair } from "./SecondaryScreens";
import { useUiVisualMode } from "../lib/uiVisualMode";
import { isImeComposingEvent } from "../lib/imeGuard";
import { LinDoIcons as I } from "./LinDoIcons";
import { ChatBody, ChatEditor, FileLink } from "./ChatEditor";
import type { ChatFile } from "../lib/communityTools";
import "./ChatWorkspace.css";

type Receipts = ReturnType<typeof useChatReads>;
export type ChatListState = {
  receipts?: Receipts;
  ready: boolean; failed: boolean; loading?: boolean; paused: boolean; deferred: boolean;
  retry: () => void;
  refresh?: () => void;
  listen: (id: number, handler: (row: Message, seq: number, previous?: number) => void) => () => void;
  fallbackPollingNeeded?: () => boolean;
  noteRoomLatest?: (channelId: number, last: Message) => void;
};
type Props = {
  username: string;
  channel?: number;
  onSelect: (id?: number) => void;
  active: boolean;
  narrow?: boolean;
  listCollapsed?: boolean;
  onToggleList?: () => void;
  obscured?: boolean;
  nudgeNonce?: number;
  refreshRef?: React.RefObject<HTMLButtonElement | null>;
  children: React.ReactNode;
  channels: Channel[];
  updates?: Record<number, number>;
  chatList?: ChatListState;
  onWeb: (url: string) => void;
  onVerify?: () => void;
  verifyNeeded?: boolean;
  lastVerifiedAtMs?: number | null;
};
const base = "https://linux.do/chat";
const filters = ["全部", "私聊", "频道", "未读"] as const;

function localTime(iso: string | undefined, kind: "day" | "time" | "summary") {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return "";
  const today = new Date();
  const same = date.toDateString() === today.toDateString();
  if (kind === "time" || (same && kind === "summary")) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  if (same) return "今天";
  const year = date.getFullYear() === today.getFullYear() ? "" : date.getFullYear() + "年";
  today.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString() ? "昨天" : year + (date.getMonth() + 1) + "月" + date.getDate() + "日";
}

function Mark({ title, avatar, channel = false, size = 34 }: { title: string; avatar?: string; channel?: boolean; size?: number }) {
  if (!channel && avatar) return <span className="chat-portrait" aria-hidden>
    <AvatarWithFlair username={title} avatarTemplate={avatar} sizePx={size} allowOriginFallback={false}/>
  </span>;
  return <span aria-hidden className={"chat-mark" + (channel ? " channel" : "")}>
    {channel ? <I.MessageCircle size={19}/> : Array.from(title.replace(/^@/, ""))[0]?.toUpperCase() || "?"}
  </span>;
}

function Skeleton({ label }: { label: string }) {
  return <div className="chat-skeleton" role="status">
    {[0, 1, 2, 3].map(index => <div key={index} aria-hidden><i/><b/></div>)}
    <span>{label}</span>
  </div>;
}

function Empty({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return <div className="chat-empty" role="status"><I.MessageCircle size={34}/>
    <strong>{title}</strong>{hint && <span>{hint}</span>}{children}
  </div>;
}

// Keep drafts with the account while the two panes use the same layout as private messages.
const ChatPanes = createContext<{ list: React.ReactNode; room: React.ReactNode } | null>(null);

export function ChatPane({ part }: { part: "list" | "room" }) {
  return useContext(ChatPanes)?.[part] ?? null;
}

export function ChatWorkspace({
  username, channel: id, onSelect, active, narrow, listCollapsed, onToggleList, obscured = false, nudgeNonce = 0,
  children, refreshRef, channels, chatList, updates, onWeb, onVerify, verifyNeeded, lastVerifiedAtMs = null,
}: Props) {
  const [filter, pick] = useState<typeof filters[number]>("全部");
  const [query, search] = useState("");
  const [files, setFiles] = useState<Record<number, ChatFile | undefined>>({});
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const localReceipts = useChatReads(username);
  const receipts = chatList?.receipts ?? localReceipts;
  const [replies, setReplies] = useState<Record<number, Quote | undefined>>({});
  const [busy, setBusy] = useState(false);
  const directory = useRef<HTMLDivElement>(null);
  const mode = useUiVisualMode();
  const current = active && id ? channels.find(c => c.id === id) : undefined;
  const unread = (c: Channel) => remainingUnread(c, receipts.confirmed.get(c.id));
  const rows = !active ? [] : channels.filter(c => [c.title, c.peer].some(name => name?.toLowerCase().includes(query.trim().toLowerCase())) &&
    (filter === "全部" || (filter === "未读" ? unread(c) > 0 : c.direct === (filter === "私聊"))));
  const pending = !!chatList && !chatList.ready && !chatList.failed;
  useLayoutEffect(() => {
    if (directory.current) directory.current.scrollTop = 0;
  }, [filter, query]);
  const lastHandledVerifyAt = useRef<number | null>(lastVerifiedAtMs ?? null);
  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAt.current) return;
    lastHandledVerifyAt.current = lastVerifiedAtMs;
    if (active && chatList?.failed && !chatList.paused && !chatList.deferred) {
      chatList.retry();
    }
  }, [lastVerifiedAtMs, chatList, active]);

  const paneClass = "lindo-chat" + (mode.lightweight ? " lite" : "");
  const list = active && (
    <aside aria-label="社区聊天" className={paneClass + " chat-directory lindo-feed-centered-track"}>
      <div className="chat-search">
        <I.Search size={16}/>
        <input aria-label="搜索会话" placeholder="搜索私聊或频道" value={query} onChange={e => search(e.target.value)}/>
        {query && <button aria-label="清空搜索" onClick={() => search("")}><I.Close size={14}/></button>}
      </div>
      <div className="chat-filters">
        {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => pick(f)}>{f}</button>)}
      </div>
      <div className="chat-channels lindo-scroll" ref={directory}>
        {pending && chatList?.paused ? <Empty title="正在等待站点连接" hint="连接恢复后会自动更新会话"/> :
          pending ? <Skeleton label="正在加载会话"/> : chatList?.failed && !channels.length ?
          <Empty title="暂时无法加载会话" hint={verifyNeeded ? "需要完成站点验证后重新加载" : chatList.deferred || chatList.paused ? "站点恢复后会自动更新" : "请检查网络连接"}>
            {verifyNeeded && onVerify && <button onClick={onVerify}>去验证</button>}
            {!chatList.paused && !chatList.deferred && <button onClick={chatList.retry}>重新加载</button>}
          </Empty> : !channels.length ?
          <Empty title="暂时没有会话" hint="可在网页版发起私聊或加入频道">
            <button onClick={() => onWeb(base)}>打开网页版</button>
          </Empty> : !rows.length ?
          <Empty title={query.trim() ? "没有匹配的会话" : filter === "未读" ? "没有未读消息" : "还没有" + filter}/> :
          <>
            {chatList?.failed && <p className="chat-stale">会话暂未更新，显示上次的内容</p>}
            {rows.map(c => {
              const draft = drafts[c.id]?.trim() || files[c.id]?.name;
              return <button key={c.id} className="chat-room" data-unread={unread(c) > 0} aria-current={c.id === id} disabled={busy}
                onClick={() => onSelect(c.id)}>
                <Mark title={c.peer || c.title} avatar={c.avatar} size={40} channel={!c.direct}/>
                <span className="chat-overview">
                  <span><strong>{c.title}</strong><time>{localTime(c.date, "summary")}</time></span>
                  <span><span className={draft ? "chat-draft" : ""}>
                    {draft ? "草稿 · " + draft : unread(c) > 0 && unread(c) === c.threadUnread ? "子讨论有新消息 · 网页版查看" : c.preview || (c.muted ? "消息已静音" : c.direct ? "私聊" : "公开频道")}
                  </span>{unread(c) > 0 && <b aria-label={unread(c) + " 条未读"}>{unread(c) > 99 ? "99+" : unread(c)}</b>}</span>
                </span>
              </button>;
            })}
          </>}
      </div>
    </aside>
  );
  const room = active && (
    <div className={paneClass + " chat-detail"}>
      {id ? <History key={id} id={id} username={username} room={current} version={updates?.[id]} chatList={chatList}
        file={files[id]} attach={file => setFiles(prev => ({...prev, [id]: file}))}
        draft={drafts[id] ?? ""} edit={v => setDrafts(old => ({ ...old, [id]: v }))}
        receipts={receipts} obscured={obscured} reply={replies[id]} setReply={target => setReplies(old => ({ ...old, [id]: target }))}
        navigation={narrow
          ? <button className="icon" disabled={busy} aria-label="返回会话列表" onClick={() => onSelect()}><I.ArrowLeft/></button>
          : <button className="icon" aria-label={listCollapsed ? "展开会话列表" : "收起会话列表"} onClick={onToggleList}>
              {listCollapsed ? <I.PanelLeftOpen size={17}/> : <I.PanelLeftClose size={17}/>}
            </button>}
        refreshRef={refreshRef} nudgeNonce={nudgeNonce} busy={busy} setBusy={setBusy} onWeb={onWeb} onVerify={onVerify} verifyNeeded={verifyNeeded} lastVerifiedAtMs={lastVerifiedAtMs}/> :
        <>
          <div onMouseDown={handleTitlebarMouseDown} className="absolute inset-x-0 top-0 z-10 h-[48px]" />
          <Empty title="选择一个会话" hint="在左侧打开私聊或频道，查看聊天记录"/>
        </>}
    </div>
  );
  return <ChatPanes.Provider value={{ list, room }}>{children}</ChatPanes.Provider>;
}

type Task = "initial" | "latest" | "earlier" | "send" | "read";
type RoomProps = {
  navigation: React.ReactNode;
  busy: boolean;
  nudgeNonce?: number;
  refreshRef?: React.RefObject<HTMLButtonElement | null>;
  file?: ChatFile; attach: (file?: ChatFile) => void;
  id: number; username: string; room?: Channel; version?: number; chatList?: ChatListState; draft: string; edit: (v: string) => void;
  receipts: Receipts; obscured: boolean; reply?: Quote; setReply: (target?: Quote) => void; setBusy: (v: boolean) => void;
  onWeb: (url: string) => void; onVerify?: () => void; verifyNeeded?: boolean; lastVerifiedAtMs?: number | null;
};

function History({ navigation, refreshRef, busy, nudgeNonce = 0, id, username, file, attach, room, version, draft, edit, receipts, obscured, reply, setReply, setBusy, chatList, onWeb, onVerify, verifyNeeded, lastVerifiedAtMs = null }: RoomProps) {
  const [panel, setPanel] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  // The editor cancels its upload callbacks on unmount. Release the room switch lock too.
  useEffect(() => {
    if (uploading) return () => setBusy(false);
  }, [uploading, setBusy]);
  const [rows, setRows] = useState<Message[]>();
  const [more, setMore] = useState(false);
  const [seen, setSeen] = useState(version);
  const [task, setTask] = useState<Task | null>("initial");
  const [note, notify] = useState("");
  const [scrolled, setScrolled] = useState(false);
  const [failed, setFailed] = useState<Task | null>(null);
  const [verifyRequired, setVerifyRequired] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const uploadPreparedRef = useRef<((items: PreparedUploadFile[]) => void) | null>(null);
  const lock = useRef(false);
  const historyBusy = useRef(false);
  const mounted = useRef(false);
  const prevVerifyNeeded = useRef(Boolean(verifyNeeded));
  useEffect(() => {
    const prev = prevVerifyNeeded.current;
    prevVerifyNeeded.current = Boolean(verifyNeeded);
    if (prev && !verifyNeeded && verifyRequired) {
      setVerifyRequired(false);
      if (rows) {
        notify("");
        setFailed(null);
      } else {
        void perform("initial");
      }
    }
  }, [verifyNeeded, verifyRequired, rows]);
  const lastHandledVerifyAt = useRef<number | null>(lastVerifiedAtMs ?? null);
  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAt.current) return;
    lastHandledVerifyAt.current = lastVerifiedAtMs;
    if (verifyRequired) {
      setVerifyRequired(false);
      if (rows) {
        notify("");
        setFailed(null);
      } else {
        void perform("initial");
      }
    } else if (!rows && failed === "initial") {
      void perform("initial");
    }
  }, [lastVerifiedAtMs, verifyRequired, rows, failed]);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const anchor = useRef<number | undefined>(undefined);
  const rowsRef = useRef<Message[] | undefined>(rows);
  rowsRef.current = rows;
  const [unseenRemoteId, setUnseenRemoteId] = useState(0);
  const bgSyncInFlight = useRef(false);
  const mutationGen = useRef(0);
  const liveSession = useRef({
    lastSyncedAt: Date.now(),
    retryAt: 0,
    failures: 0,
    activeUntil: Date.now() + 90_000,
    idlePolls: 0,
  });
  const cursor = useRef(seen);
  const listen = chatList?.listen;
  const ready = !!rows;
  const paused = !!chatList?.paused;
  const receipt = receipts.confirmed.get(id);
  const read = Math.max(receipt?.through ?? 0, room?.memberRead ?? 0);
  const latest = rows?.at(-1)?.id || 0;
  const roomLastId = room?.lastId ?? 0;
  const incoming = Boolean(rows && (seen !== version || unseenRemoteId > latest || (scrolled && roomLastId > latest)));
  const [focused, setFocused] = useState(!document.hidden);
  const [marking, setMarking] = useState(false);
  const [highlight, setHighlight] = useState<number>();
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(undefined), 1100);
    return () => clearTimeout(timer);
  }, [highlight]);
  useEffect(() => {
    const resume = () => setFocused(!document.hidden && document.hasFocus());
    const blur = () => setFocused(false);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const { attempted, pending, confirm } = receipts;
  const eligible = room && remainingUnread(room, receipt) > (room.threadUnread || 0) && (room.lastId || 0) <= latest;
  useEffect(() => {
    if (!focused || paused || obscured || panel || uploading || task || marking || failed || chatList?.failed || incoming || scrolled ||
        !eligible || read >= latest || (attempted.get(id) || 0) >= latest || pending.has(id)) return;
    const timer = setTimeout(async () => {
      const el = list.current;
      if (document.hidden || !document.hasFocus() || !el?.clientHeight ||
          el.scrollHeight - el.scrollTop - el.clientHeight > 2 || lock.current || pending.has(id)) return;
      attempted.set(id, latest);
      pending.add(id);
      setMarking(true);
      try {
        await markChatRead(id, latest);
        confirm(id, latest, room);
      } catch {
        // Keep the unread count and manual action. No automatic retry or verification.
      } finally {
        pending.delete(id);
        if (mounted.current) setMarking(false);
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [focused, paused, obscured, panel, uploading, task, failed, marking, chatList?.failed, incoming, scrolled, eligible,
    read, latest, id, room, attempted, pending, confirm]);
  useEffect(() => {
    if (!ready || paused) return;
    return listen?.(id, (message, seq, previous) => {
      const el = list.current;
      if (historyBusy.current || cursor.current !== previous || (el && el.scrollHeight - el.scrollTop - el.clientHeight > 45)) return;
      const current = rowsRef.current;
      if (!current) return;
      const merged = mergeChatArrival(current, message);
      // If completeness cannot be confirmed (e.g. message older than loaded window), do NOT advance cursor/seen
      // so the "有新消息" refresh prompt appears and automatic markChatRead stays paused until reconciled.
      if (!merged) return;
      cursor.current = seq;
      setSeen(seq);
      rowsRef.current = merged;
      setRows(merged);
      setUnseenRemoteId(0);
      const tail = merged.at(-1);
      if (tail) chatList?.noteRoomLatest?.(id, tail);
    });
  }, [ready, paused, id, listen, chatList]);
  async function syncLatestSilently() {
    if (
      !mounted.current ||
      !rowsRef.current ||
      lock.current ||
      historyBusy.current ||
      bgSyncInFlight.current ||
      uploading ||
      paused ||
      obscured ||
      verifyNeeded ||
      verifyRequired ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      return;
    }
    if (Date.now() < liveSession.current.retryAt) return;
    const genBefore = mutationGen.current;
    bgSyncInFlight.current = true;
    try {
      const page = await fetchChatHistory(username, id, undefined, { background: true });
      if (!mounted.current || lock.current || historyBusy.current || mutationGen.current !== genBefore) return;
      liveSession.current.lastSyncedAt = Date.now();
      liveSession.current.failures = 0;
      liveSession.current.retryAt = 0;
      const current = rowsRef.current;
      if (!current) return;
      const curLatest = current.at(-1)?.id ?? 0;
      const pageLatest = page.at(-1)?.id ?? 0;
      if (pageLatest > curLatest) {
        liveSession.current.idlePolls = 0;
        liveSession.current.activeUntil = Date.now() + 90_000;
        chatList?.noteRoomLatest?.(id, page[page.length - 1]);
        const el = list.current;
        const nearBottom = !el || el.scrollHeight - el.clientHeight - el.scrollTop <= 45;
        if (nearBottom) {
          const overlap = current.findIndex(m => m.id === page[0]?.id);
          const next = current.length && overlap >= 0 ? [...current.slice(0, overlap), ...page] : page;
          rowsRef.current = next;
          setRows(next);
          setUnseenRemoteId(0);
        } else {
          setUnseenRemoteId(prev => Math.max(prev, pageLatest));
        }
      } else {
        liveSession.current.idlePolls = Math.min(4, liveSession.current.idlePolls + 1);
      }
    } catch (error) {
      // Background sync fails silently: never show error banner or trigger foreground verification.
      if (
        error instanceof SiteError &&
        (error.isVerification || error.isChallenge429 || error.isAuthRequired || [401, 403, 404].includes(error.status))
      ) {
        liveSession.current.retryAt = Date.now() + Math.max(error.retryAfterMs || 0, 120_000);
      } else {
        liveSession.current.failures = Math.min(4, liveSession.current.failures + 1);
        const wait = Math.min(180_000, 30_000 * 2 ** (liveSession.current.failures - 1));
        liveSession.current.retryAt = Date.now() + Math.max(wait, error instanceof SiteError ? error.retryAfterMs : 0);
      }
    } finally {
      bgSyncInFlight.current = false;
    }
  }
  // Reconcile immediately when the left channel directory observes a newer lastId for the open room.
  useEffect(() => {
    if (!ready || paused || obscured || roomLastId <= latest) return;
    const el = list.current;
    const nearBottom = !el || el.scrollHeight - el.clientHeight - el.scrollTop <= 45;
    if (nearBottom) {
      void syncLatestSilently();
    } else {
      setUnseenRemoteId(prev => Math.max(prev, roomLastId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, paused, obscured, roomLastId, latest]);
  // Reconcile immediately when global notification badge detects new incoming activity.
  const lastNudgeRef = useRef(nudgeNonce);
  useEffect(() => {
    if (nudgeNonce === lastNudgeRef.current) return;
    lastNudgeRef.current = nudgeNonce;
    if (!ready || paused || obscured) return;
    liveSession.current.idlePolls = 0;
    void syncLatestSilently();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nudgeNonce, ready, paused, obscured]);
  // Calm adaptive background live-polling for the active open room when MessageBus push is unavailable.
  useEffect(() => {
    if (!ready || paused || obscured || verifyNeeded || verifyRequired) return;
    const needsFallback = () =>
      chatList?.fallbackPollingNeeded ? chatList.fallbackPollingNeeded() : discourseMessageBus.topicFallbackNeeded;
    if (!needsFallback()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const nextDelay = () => {
      if (Date.now() < liveSession.current.activeUntil) return 15_000;
      const steps = [15_000, 20_000, 30_000, 45_000, 60_000];
      return steps[Math.min(liveSession.current.idlePolls, steps.length - 1)];
    };
    const schedule = (ms = nextDelay()) => {
      clearTimeout(timer);
      if (disposed || !needsFallback()) return;
      timer = setTimeout(async () => {
        if (disposed || !needsFallback()) return;
        if (typeof document === "undefined" || !document.hidden) {
          await syncLatestSilently();
        }
        schedule();
      }, Math.max(ms, liveSession.current.retryAt - Date.now()));
    };
    const onResume = () => {
      if ((typeof document === "undefined" || !document.hidden) && needsFallback()) {
        const elapsed = Date.now() - liveSession.current.lastSyncedAt;
        if (elapsed >= 12_000) {
          liveSession.current.idlePolls = 0;
          schedule(1200);
        }
      }
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("focus", onResume);
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("focus", onResume);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ready, paused, obscured, verifyNeeded, verifyRequired, chatList]);
  const bottom = () => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
    setScrolled(false);
  };
  const scroll = () => {
    const el = list.current;
    setScrolled(!!el && el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  };
  useLayoutEffect(() => {
    if (!rows) return;
    if (anchor.current != null && list.current) {
      list.current.scrollTop += list.current.scrollHeight - anchor.current;
      scroll();
    } else bottom();
    anchor.current = undefined;
  }, [rows]);
  async function perform(action: Task) {
    const write = action === "send" || action === "read";
    if (lock.current || uploading || (write && (busy || !rows))) return;
    if (action === "send" && uploadFailed) return;
    if (paused) {
      setTask(null);
      setFailed(action);
      setVerifyRequired(false);
      notify("站点连接恢复后请重试");
      return;
    }
    if (action === "send" && !draft.trim() && !file) return;
    mutationGen.current += 1;
    lock.current = true;
    historyBusy.current = !write;
    if (write) setBusy(true);
    setTask(action);
    setFailed(null);
    setVerifyRequired(false);
    notify("");
    try {
      if (action === "read") {
        const last = rows?.at(-1)?.id;
        if (!last || read >= last || pending.has(id)) return;
        await markChatRead(id, last);
        if (!mounted.current) return;
        confirm(id, last, room);
        notify("已标记为已读");
      } else if (action === "send") {
        const text = draft.trim();
        const messageId = await sendChatMessage(id, text, reply?.id, file?.id);
        // A successful send owns this draft even if the user has since left the tab.
        attach();
        setReply();
        edit("");
        if (!mounted.current) return;
        const localEcho: Message = { id: messageId, author: username, date: new Date().toISOString(), text, quote: reply, attachments: file ? [file] : [] };
        chatList?.noteRoomLatest?.(id, localEcho);
        liveSession.current.idlePolls = 0;
        liveSession.current.activeUntil = Date.now() + 90_000;
        setRows(old => {
          const current = old || [];
          const next = current.some(r => r.id === messageId) ? current : [...current, localEcho].sort((a, b) => a.id - b.id);
          rowsRef.current = next;
          return next;
        });
        setUnseenRemoteId(0);
        requestAnimationFrame(() => input.current?.focus());
      } else {
        const before = action === "earlier" ? rows?.[0]?.id : undefined;
        const page = await fetchChatHistory(username, id, before);
        if (!mounted.current) return;
        if (before) {
          const batch = page.filter(m => m.id < before);
          anchor.current = list.current?.scrollHeight;
          setMore(page.length >= 30 && batch.length > 0);
          const next = [...batch, ...(rows || [])];
          rowsRef.current = next;
          setRows(next);
        } else {
          const overlap = rows?.findIndex(m => m.id === page[0]?.id) ?? -1;
          if (overlap < 0) setMore(page.length >= 30);
          const next = rows && overlap >= 0 ? [...rows.slice(0, overlap), ...page] : page;
          rowsRef.current = next;
          setRows(next);
          setUnseenRemoteId(0);
          const tail = next.at(-1);
          if (tail) chatList?.noteRoomLatest?.(id, tail);
          liveSession.current.lastSyncedAt = Date.now();
          liveSession.current.idlePolls = 0;
          liveSession.current.activeUntil = Date.now() + 90_000;
          cursor.current = version;
          setSeen(version);
        }
      }
    } catch (e) {
      if (mounted.current) {
        setFailed(action);
        const needsVerify = e instanceof SiteError && (e.isVerification || e.isChallenge429);
        setVerifyRequired(needsVerify);
        const reason = e instanceof Error && e.message ? e.message : "操作未完成";
        notify((action === "send" ? "未确认发送，草稿已保留。请先刷新核对。" : "") + reason);
      }
    } finally {
      lock.current = false;
      historyBusy.current = false;
      if (write) setBusy(false);
      if (mounted.current) setTask(null);
    }
  }
  useEffect(() => {
    mounted.current = true;
    void perform("initial");
    return () => { mounted.current = false; };
  }, [id, username]);

  useEffect(() => {
    if (obscured) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const webview = getCurrentWebview();
        const off = await webview.onDragDropEvent((event) => {
          if (!active) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setIsDragActive(true);
          } else if (payload.type === "leave") {
            setIsDragActive(false);
          } else if (payload.type === "drop") {
            setIsDragActive(false);
            if (payload.paths && payload.paths.length > 0) {
              void prepareDroppedPaths(payload.paths).then((prepared) => {
                if (active && prepared.length > 0) {
                  uploadPreparedRef.current?.(prepared);
                }
              });
            }
          }
        });
        if (active) unlisten = off;
        else off();
      } catch {
        // Non-Tauri environment fallback uses HTML5 drag-drop below.
      }
    })();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [id, obscured]);

  const handleHistoryDragOver = (e: DragEvent<HTMLElement>) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isDragActive) setIsDragActive(true);
    }
  };
  const handleHistoryDragLeave = (e: DragEvent<HTMLElement>) => {
    if (e.currentTarget === e.target) setIsDragActive(false);
  };
  const handleHistoryDrop = (e: DragEvent<HTMLElement>) => {
    const dropped = extractSyncClipboardFiles(e.dataTransfer);
    setIsDragActive(false);
    if (!dropped.length) return;
    e.preventDefault();
    const first = dropped[0];
    if (first.size > 20 * 1024 * 1024) {
      notify("请选择不超过 20 MB 的非空文件");
      return;
    }
    void fileToPreparedUpload(first, 0).then((prepared) => {
      if (!mounted.current) {
        if (prepared.localPreviewUrl) URL.revokeObjectURL(prepared.localPreviewUrl);
        return;
      }
      if (dropped.length > 1) {
        notify("单条聊天消息仅支持 1 个附件，已附加上传第一个文件");
      }
      uploadPreparedRef.current?.([prepared]);
    });
  };
  const handleHistoryPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const target = e.target;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement ||
        (target instanceof HTMLElement && target.isContentEditable)) {
      return;
    }
    handleComposerTextareaPaste(e, {
      textarea: null,
      value: draft,
      onUploadFiles: (files) => { uploadPreparedRef.current?.(files); },
      onInsertText: () => {},
    });
  };

  return <section className={"chat-history" + (isDragActive ? " drag-active" : "")} aria-label="聊天记录"
    onDragOver={handleHistoryDragOver} onDragLeave={handleHistoryDragLeave} onDrop={handleHistoryDrop} onPaste={handleHistoryPaste}>
    {isDragActive && <div className="chat-drop-overlay" aria-hidden="true"><span>松开即可作为附件上传</span></div>}
    <header onMouseDown={handleTitlebarMouseDown}>
      {navigation}
      <Mark title={room?.peer || room?.title || String(id)} avatar={room?.avatar} channel={room?.direct === false}/>
      <h3>{room?.title || "会话 " + id}</h3>
      {room && <small>{!room.direct ? "频道" : room.peer && room.peer !== room.title ? "@" + room.peer : "私聊"}</small>}
      <button ref={refreshRef} className="icon chat-refresh" aria-label="刷新聊天" title="刷新聊天" disabled={!!task} onClick={() => perform("latest")}><I.Refresh size={17}/></button>
      <button className="icon" aria-label="标为已读" title="标为已读" disabled={busy || !!task || paused || marking || latest <= read}
        onClick={() => perform("read")}><I.Check size={17}/></button>
    </header>
    {(task === "latest" || task === "read") && <div role="status" className="chat-updating">{task === "read" ? "正在标记已读…" : "正在更新…"}</div>}
    <div className="chat-thread">
      {!rows ? (task ? <Skeleton label="正在加载聊天记录"/> :
        <Empty title="聊天记录加载失败" hint={note}>
          {(verifyRequired || verifyNeeded) && onVerify && <button onClick={onVerify}>去验证</button>}
          <button onClick={() => perform("initial")}>重新加载</button>
        </Empty>) :
        rows.length === 0 ? <Empty title="还没有消息" hint="发一条消息开始聊天"/> :
        <div ref={list} className="chat-log" onScroll={scroll} tabIndex={0}>
          {more && <button className="chat-older" disabled={!!task} onClick={() => perform("earlier")}>
            {task === "earlier" ? "正在加载…" : "查看更早的消息"}
          </button>}
          {rows.map((m, i) => <MessageRow key={m.id} message={m} prior={rows[i-1]} onWeb={onWeb}
            onVerify={onVerify} onNotify={notify}
            highlighted={highlight === m.id} jump={m.quote && rows.some(row => row.id === m.quote!.id) ? () => {
              const target = m.quote!.id;
              list.current?.querySelector('[data-message="' + target + '"]')?.scrollIntoView({block:"nearest"});
              setHighlight(target);
            } : undefined} self={m.author.toLowerCase() === username.toLowerCase()} room={room} onReply={() => {
            if (!busy) { setReply({id:m.id, author:m.author, text:m.text.slice(0,180) || m.attachments?.[0]?.name || "附件"}); input.current?.focus(); }
          }}/>)}
        </div>}
      {(scrolled || incoming) && <button className="chat-jump lindo-glass-pill" disabled={!!task} onClick={() => incoming ? perform("latest") : bottom()}>
        {incoming ? "有新消息" : "回到最新"}<I.ChevronDown size={15}/>
      </button>}
    </div>
    {rows && note && <div className="chat-note" role="status">
      <span>{note}</span>
      {(verifyRequired || verifyNeeded) && onVerify && <button className="chat-verify-btn" onClick={onVerify}>去验证</button>}
      {failed && <button onClick={() => perform(failed === "earlier" ? "earlier" : "latest")}>{failed === "earlier" ? "重试" : "刷新"}</button>}
      <button className="icon" aria-label="关闭提示" onClick={() => { notify(""); setVerifyRequired(false); }}><I.Close size={14}/></button>
    </div>}
    {rows && !note && verifyNeeded && onVerify && <div className="chat-note" role="status">
      <span>当前会话需要完成站点验证后才能发送消息</span>
      <button className="chat-verify-btn" onClick={onVerify}>去验证</button>
    </div>}
    {paused && rows && !note && !verifyNeeded && <div className="chat-note" role="status">正在等待站点连接，草稿会保留</div>}
    <footer>
      {reply && <div className="chat-reply"><QuoteBlock quote={reply}/>
        <button className="icon" disabled={busy} aria-label="取消回复" onClick={() => setReply()}><I.Close size={17}/></button>
      </div>}
      <ChatEditor input={input} owner={username} id={id} channel={room?.title ?? ""} peer={reply?.author ?? room?.peer}
        draft={draft} edit={edit} file={file} attach={attach} disabled={!!task || (busy && !uploading)} paused={paused}
        panel={panel} setPanel={setPanel} uploading={uploading}
        setUploading={value => { setUploading(value); setBusy(value); }}
        onUploadErrorChange={setUploadFailed} onNotify={notify} uploadPreparedRef={uploadPreparedRef}
        onVerify={onVerify} verifyNeeded={verifyNeeded} lastVerifiedAtMs={lastVerifiedAtMs}
        keyDown={e => {
          if (e.key !== "Enter" || e.shiftKey || e.repeat || isImeComposingEvent(e.nativeEvent)) return;
          e.preventDefault();
          if (!task && rows && !uploadFailed) void perform("send");
        }}/>
      <button className="primary lindo-reader-glass" aria-label={task === "send" ? "发送中" : "发送"} title="发送"
        disabled={paused || !!task || !rows || busy || uploadFailed || (!draft.trim() && !file)} onClick={() => perform("send")}>
        {task === "send" ? "…" : <I.Send size={19}/>}
      </button>
      <small>Enter 发送，Shift + Enter 换行，支持粘贴或拖拽图片与文件</small>
    </footer>
  </section>;
}

function QuoteBlock({quote}: {quote: Quote}) {
  return <blockquote><strong>{quote.author}</strong><span>{quote.text}</span></blockquote>;
}

function MessageRow({ message, prior, self, room, onReply, highlighted, jump, onWeb, onVerify, onNotify }: {
  highlighted: boolean; jump?: () => void; onWeb: (url: string) => void;
  onVerify?: () => void; onNotify?: (text: string) => void;
  message: Message; prior?: Message; self: boolean; room?: Channel; onReply: () => void;
}) {
  const day = localTime(message.date, "day");
  const dateChanged = day && day !== localTime(prior?.date, "day");
  const gap = Date.parse(message.date) - Date.parse(prior?.date ?? "");
  const grouped = !dateChanged && prior?.author === message.author && gap >= 0 && gap <= 300000;
  return <>
    {dateChanged && <div className="chat-date">{day}</div>}
    <article data-message={message.id} className={(highlighted ? "highlight " : "") + (self ? "self " : "") + (grouped ? "continuation" : "")}>
      {!self && !grouped && <Mark title={message.author}
        avatar={message.avatar ?? (room?.peer === message.author ? room.avatar : undefined)}/>}
      <div className="chat-bubble">
        {!self && !grouped && !room?.peer && <strong>{message.author}</strong>}
        {message.quote && (jump ? <button className="chat-reference" aria-label="定位原消息" onClick={jump}><QuoteBlock quote={message.quote}/></button> : <QuoteBlock quote={message.quote}/>)}
        {message.attachments?.map(file => <FileLink key={file.id} file={file} onWeb={onWeb} onVerify={onVerify} onNotify={onNotify}/>)}
        {message.text ? (
          <p><ChatBody text={message.text} onWeb={onWeb}/><time dateTime={message.date}>{localTime(message.date, "time")}</time></p>
        ) : (
          <p className="chat-time-only"><time dateTime={message.date}>{localTime(message.date, "time")}</time></p>
        )}
      </div>
      <button className="chat-respond icon" title="回复" aria-label={"回复 " + message.author} onClick={onReply}>
        <I.Reply size={16}/>
      </button>
    </article>
  </>;
}
