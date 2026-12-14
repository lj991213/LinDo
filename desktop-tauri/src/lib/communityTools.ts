export type CommunityRoute = { page: "chat"; channel?: number } | { page: "profile" | "apps" | "wiki" };
export type Channel = {
  id: number; title: string; direct: boolean; unread: number;
  date?: string; preview?: string; muted?: boolean; lastId?: number;
  peer?: string; avatar?: string; threadUnread?: number; cursor?: number; memberRead?: number;
};
export type Quote = { id: number; text: string; author: string };
export type ChatFile = { id: number; name: string; url: string; thumbnailUrl?: string; isImage?: boolean };
export type Message = Quote & { date: string; avatar?: string; quote?: Quote; attachments?: ChatFile[] };

const CHAT_IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif)(?:\?|$)/i;
const CHAT_UPLOAD_URL = /^https:\/\/(?:linux\.do|(?:[a-z0-9-]+\.)*ldstatic\.com)\/(?:uploads|original|optimized|secure-uploads)\/[^\s\\#]+$/;

function normalizeChatUploadUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  let url = trimmed;
  if (/^upload:\/\//i.test(trimmed)) {
    const token = trimmed.slice("upload://".length).replace(/^\/+/, "");
    if (!token) return;
    url = "https://linux.do/uploads/short-url/" + token;
  } else if (trimmed.startsWith("//")) {
    url = "https:" + trimmed;
  } else if (trimmed.startsWith("/")) {
    url = "https://linux.do" + trimmed;
  }
  if (!CHAT_UPLOAD_URL.test(url)) return;
  try {
    const path = decodeURIComponent(url.split("?")[0]);
    if (path.includes("\\") || path.split("/").some(p => p === "." || p === "..")) return;
  } catch { return; }
  return url;
}

export function isChatImageFile(file: ChatFile): boolean {
  return Boolean(file.isImage || CHAT_IMAGE_EXT.test(file.url) || CHAT_IMAGE_EXT.test(file.name));
}

export function chatFile(
  id: unknown,
  name: unknown,
  raw: unknown,
  meta?: { thumbnailUrl?: unknown; extension?: unknown; width?: unknown; height?: unknown; isImage?: boolean }
): ChatFile | undefined {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return;
  const url = normalizeChatUploadUrl(raw);
  if (!url) return;
  const safeName = String(name || "附件").slice(0, 160);
  const thumbnailUrl = normalizeChatUploadUrl(meta?.thumbnailUrl);
  const ext = typeof meta?.extension === "string" ? meta.extension.trim().replace(/^\./, "").toLowerCase() : "";
  const w = Number(meta?.width || 0);
  const h = Number(meta?.height || 0);
  const isImageHint = Boolean(
    meta?.isImage ||
    (w > 0 && h > 0) ||
    (ext && /^(png|jpe?g|webp|gif|avif)$/.test(ext))
  );
  return {
    id,
    name: safeName,
    url,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(isImageHint ? { isImage: true } : {}),
  };
}

export function mergeChatArrival(existing: Message[], incoming: Message): Message[] | null {
  const idx = existing.findIndex(m => m.id === incoming.id);
  if (idx >= 0) {
    const next = existing.slice();
    next[idx] = incoming;
    return next;
  }
  const oldest = existing[0]?.id;
  if (oldest != null && incoming.id < oldest) return null;
  return [...existing, incoming].sort((a, b) => a.id - b.id);
}
export type ChatRead = { through: number; row?: Channel };

export function remainingUnread(row: Channel, receipt?: ChatRead) {
  if (row.muted || !row.unread) return 0;
  const before = receipt?.row;
  const covered = row.lastId ? row.lastId <= Math.max(receipt?.through || 0, row.memberRead || 0) :
    before && !before.lastId && before.cursor === row.cursor && before.date === row.date &&
    before.preview === row.preview && before.unread === row.unread && before.memberRead === row.memberRead;
  return covered ? row.threadUnread || 0 : row.unread;
}

function avatar(value: unknown) {
  if (typeof value !== "string") return;
  return /^(?:(?:https:)?\/\/(?:linux\.do|(?:[a-z0-9-]+\.)*ldstatic\.com))?\/(?:user_avatar\/linux\.do|letter_avatar|letter_avatar_proxy)\/[^\\\s]+$|^https:\/\/avatars\.discourse-cdn\.com\/[^\\\s]+$/.test(value.trim()) ? value.trim() : undefined;
}

export function channelRows(data: any, ownerId?: number): Channel[] {
  const rows = new Map<number, Channel>();
  for (const direct of [true, false]) {
    const channels = direct ? data?.direct_message_channels : data?.public_channels;
    if (!Array.isArray(channels)) continue;
    for (const channel of channels) {
      const id = channel?.id;
      if (!Number.isSafeInteger(id) || id <= 0 || rows.has(id)) continue;
      const state = data.tracking?.channel_tracking?.[id];
      const count = Number(state?.unread_count || 0) + Number(state?.watched_threads_unread_count || 0);
      const title = typeof channel.title === "string" ? channel.title.trim() : "";
      const members = Array.isArray(channel.chatable?.users)
        ? channel.chatable.users.filter((u: any) => typeof u?.username === "string" && (!ownerId || u.id !== ownerId)) : [];
      const people = members.map((u: any) => u.username).join("、");
      const peer = direct && members.length === 1 ? members[0] : undefined;
      const item = channel.last_message;
      const last = item && !item.deleted_at && (item.chat_channel_id == null || item.chat_channel_id === id) ? item : null;
      const excerpt = last?.excerpt || last?.message;
      rows.set(id, {
        id,
        direct,
        peer: peer?.username, avatar: avatar(peer?.avatar_template),
        threadUnread: Number.isSafeInteger(state?.watched_threads_unread_count) ? Math.max(0, state.watched_threads_unread_count) : 0,
        cursor: channel.meta?.message_bus_last_ids?.new_messages,
        memberRead: Number.isSafeInteger(channel.current_user_membership?.last_read_message_id)
          ? channel.current_user_membership.last_read_message_id : undefined,
        title: title || people || "会话 " + id,
        preview: typeof excerpt === "string" ? excerpt.slice(0, 160).trim() : "",
        date: typeof last?.created_at === "string" ? last.created_at : "",
        lastId: Number.isSafeInteger(last?.id) ? last.id : undefined,
        muted: !!channel.current_user_membership?.muted,
        unread:
          !channel.current_user_membership?.muted && Number.isSafeInteger(count) && count > 0 ? count : 0,
      });
    }
  }
  return [...rows.values()];
}

export function messageRows(data: any, channel: number): Message[] {
  if (!Array.isArray(data?.messages)) throw new Error("无法读取聊天记录，请在网页版查看");
  const rows = new Map<number, Message>();
  for (const m of data.messages) {
    if (
      !Number.isSafeInteger(m?.id) ||
      m.id <= 0 ||
      m.deleted_at ||
      (m.chat_channel_id != null && m.chat_channel_id !== channel)
    )
      continue;
    const ref = m.in_reply_to;
    const quote = Number.isSafeInteger(ref?.id) && ref.id > 0 && ref.id < m.id && !ref.deleted_at &&
      (ref.chat_channel_id == null || ref.chat_channel_id === channel)
      ? { id: ref.id, author: String(ref.user?.username || "原消息"), text: String(ref.excerpt || "查看原消息").slice(0,180) }
      : undefined;
    const attachments = Array.isArray(m.uploads) ? m.uploads.flatMap((u: any) =>
      chatFile(u?.id, u?.original_filename, u?.url || u?.short_path || u?.short_url, {
        thumbnailUrl: u?.thumbnail?.url,
        extension: u?.extension,
        width: u?.width,
        height: u?.height,
      }) ?? []) : [];
    rows.set(m.id, {
      ...(attachments.length ? { attachments } : {}),
      avatar: avatar(m.user?.avatar_template), quote,
      id: m.id,
      author: String(m.user?.username || "系统"),
      date: String(m.created_at || ""),
      text: typeof m.message === "string" && m.message.trim() ? m.message : attachments.length ? "" : "请在网页版查看附件或卡片",
    });
  }
  return [...rows.values()].sort((a, b) => a.id - b.id);
}

export function chatEventMessage(channel: number, data: any): Message | undefined {
  const row = data?.message;
  if (data?.type !== "channel" || data.channel_id !== channel || !row?.user?.username || !row.created_at) return;
  const result = messageRows({ messages: [row] }, channel)[0];
  if ((typeof row.message === "string" && row.message.trim()) || result?.attachments?.length) return result;
}

export const optionLabels = {
  email_level: ["通知邮件", "始终", "仅离线时", "从不"],
  email_messages_level: ["私信邮件", "始终", "仅离线时", "从不"],
  like_notification_frequency: ["点赞通知", "每次", "首次和每日", "仅首次", "从不"],
};
export type Options = Partial<Record<keyof typeof optionLabels, number>>;
export function optionValues(source: any): Options {
  const values: Options = {};
  for (const key of Object.keys(optionLabels) as (keyof Options)[]) {
    const n = source?.[key];
    if (Number.isInteger(n) && n >= 0 && n < optionLabels[key].length - 1) values[key] = n;
  }
  return values;
}

// Published document routes are case-sensitive. Keep the index local. Only a click opens the public page.
export const wikiEntries = [
  ["社区文化", "LinuxDo/culture"],
  ["社区守则", "LinuxDo/rules"],
  ["信任等级", "LinuxDo/trustlevel"],
  ["管理者组", "LinuxDo/administrator"],
  ["社区邮箱", "Community/LinuxDoWebMail"],
  ["社区抽奖指南", "Community/LinuxDoLottery"],
  ["社区元宇宙", "Community/LinuxDoMetaverse"],
  ["VPS", "Encyclopedia/Cant/VPS"],
].map(([title, slug]) => ({ title, url: "https://wiki.linux.do/" + slug }));

export const appServices = [
  { title: "LD Hub", url: "https://hub.linux.do/", detail: "AI 工具与服务", icon: "Sparkles", tint: "#9067db" },
  { title: "Credit 积分", url: "https://credit.linux.do/", detail: "积分余额与交易记录", icon: "Coins", tint: "#d38a16" },
  { title: "CDK 分发", url: "https://cdk.linux.do/", detail: "发布与领取社区福利", icon: "Gift", tint: "#da5586" },
  { title: "社区抽奖", url: "https://lottery.linux.do/", detail: "发起或参与抽奖", icon: "Trophy", tint: "#e67532" },
] as const;
export type SavedApp = { title: string; url: string; favorite: boolean; opened?: boolean };
export function savedApp(raw: string, title = "", favorite = false): SavedApp | null {
  const service = appServices.find((e) => e.url === raw)?.title ?? wikiEntries.find((e) => e.url === raw)?.title;
  if (service) return { url: raw, title: title.trim().slice(0, 64) || service, favorite };
  const match = /^https:\/\/linux\.do\/apps\/([a-zA-Z0-9_-]{1,100})\/?(?:[?#].*)?$/.exec(raw);
  if (!match) return null;
  return { url: "https://linux.do/apps/" + match[1], title: title.trim().slice(0, 64) || match[1], favorite };
}
const appKey = (owner: string) => "lindo.apps." + owner;
export function loadApps(owner: string): SavedApp[] {
  try {
    const rows: SavedApp[] = JSON.parse(localStorage.getItem(appKey(owner)) || "[]");
    const valid = new Map<string, SavedApp>();
    for (const row of rows) {
      if (typeof row?.title !== "string" || typeof row.url !== "string") continue;
      const app = savedApp(row.url, row.title, row.favorite === true);
      if (app && !valid.has(app.url)) valid.set(app.url, { ...app, opened: row.opened !== false });
    }
    return Array.from(valid.values());
  } catch {
    return [];
  }
}
export function saveApps(owner: string, apps: SavedApp[]) {
  const seen = new Set<string>();
  let recent = 0;
  const next = apps.filter(a => {
    if (seen.has(a.url)) return false;
    seen.add(a.url);
    return a.favorite || (a.opened !== false && recent++ < 30);
  });
  try {
    localStorage.setItem(appKey(owner), JSON.stringify(next));
  } catch {
    /* private storage unavailable */
  }
  return next;
}
export function recordApp(owner: string, raw: string, title?: string) {
  const app = savedApp(raw, title);
  if (!app) return;
  const previous = loadApps(owner);
  const known = previous.find((a) => a.url === app.url);
  const name = known && known.title !== savedApp(app.url)?.title ? known.title : app.title;
  if (known && known === previous[0] && known.opened && name === known.title) return;
  saveApps(owner, [
    { ...(known ?? app), opened: true, title: name },
    ...previous.filter((a) => a.url !== app.url),
  ]);
}
