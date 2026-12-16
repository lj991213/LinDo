import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { App } from "../App";
import { parseDirectChatSnapshot, useDirectChatUnread } from "../lib/chatUnread";
import { discourseMessageBus } from "../lib/messageBus";

function report(count: number, muted = false) {
  return {
    public_channels: [{ id: 99 }],
    direct_message_channels: [{ id: 7, current_user_membership: { muted }, meta: { message_bus_last_ids: { new_messages: 9 } } }],
    tracking: { channel_tracking: { 7: { unread_count: count }, 99: { unread_count: 4 } } },
  };
}

it("excludes public and muted channels and never treats a malformed response as read", () => {
  expect(parseDirectChatSnapshot(report(0), 42)?.unread).toBe(false);
  expect(parseDirectChatSnapshot(report(2, true), 42)?.unread).toBe(false);
  expect(parseDirectChatSnapshot({ ...report(0), tracking: {} }, 42)).toBeNull();
  expect(parseDirectChatSnapshot(report(1), 42)?.cursors.get("/chat/7/new-messages")).toBe(9);
});

it("shows incoming direct chat on both entry points until the server confirms it is read", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const subscriptions = new Map<string, (data: unknown, seq: number) => void>();
  const subscribe = vi.spyOn(discourseMessageBus, "subscribe").mockImplementation((ch, cb) => {
    subscriptions.set(ch, cb);
    return () => { subscriptions.delete(ch); };
  });
  let count = 0;
  let unavailable: number | null = null;
  let reads = 0;
  let historyReads = 0;
  const opened: string[] = [];
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") return { platform: "macos", isAuthorized: true,
      state: { currentUser: { userId: 42, username: "reader" } } };
    if (command === "open_in_app_forum_panel") { opened.push(args.url); return; }
    if (command === "site_request") {
      const path = new URL(args.url).pathname;
      if (path === "/chat/api/channels/7/messages") {
        historyReads++;
        return { status: 200, body: JSON.stringify({ messages: [] }) };
      }
      if (path === "/chat/api/me/channels") {
        reads++;
        if (unavailable !== null) return { status: unavailable, body: "" };
        return { status: 200, body: JSON.stringify(report(count)) };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  }, { shouldMockEvents: true });
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const dots = () => el.querySelectorAll('[aria-label="有未读聊天"]').length;
  const click = async (label: string) => {
    const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent === label);
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  };
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(React.createElement(App)));
    await tick(1600);
    expect(reads).toBe(1);
    expect(dots()).toBe(0);
    await click("消息");

    count = 2;
    const notify = subscriptions.get("/chat/7/new-messages")!;
    notify({}, 10); notify({}, 11);
    await tick(8100);
    expect(reads).toBe(2);
    expect(dots()).toBe(2);
    expect(el.querySelector('aside [aria-label="有未读聊天"]')?.textContent).toBe("2");
    count = 3;
    notify({}, 12);
    await tick(9000);
    expect(reads).toBe(3);
    expect(el.querySelector('aside [aria-label="有未读聊天"]')?.textContent).toBe("3");
    await click("聊天");
    expect(opened).toEqual([]);
    expect(document.querySelector('[aria-label="社区聊天"]')?.textContent).toContain("会话 7");
    expect(reads).toBe(3);
    await click("网页版聊天");
    expect(opened).toEqual(["https://linux.do/chat"]);
    expect(dots()).toBe(2);
    await act(async () => (document.querySelector(".chat-room") as HTMLButtonElement).click());
    const event = {type: "channel", channel_id: 7, message: {
      id: 41, chat_channel_id: 7, user: {username: "Lin"}, created_at: "2026-12-12T09:00:00Z", message: "实时消息",
    }};
    await act(async () => { notify(event, 13); notify(event, 14); });
    expect(document.querySelectorAll(".chat-log article")).toHaveLength(1);
    expect(document.querySelector(".chat-log")?.textContent).toContain("实时消息");
    await act(async () => notify({...event, channel_id: 9}, 15));
    expect(document.querySelector(".chat-jump")?.textContent).toContain("有新消息");
    expect(historyReads).toBe(1);
    expect(reads).toBe(3);

    unavailable = 503;
    subscriptions.get("/chat/user-tracking-state/42")!({ channel_id: 7 }, 12);
    await tick(8100);
    expect(dots()).toBe(2);
    unavailable = null;
    count = 0;
    subscriptions.get("/chat/bulk-user-tracking-state/42")!({}, 13);
    await tick(61_000);
    expect(dots()).toBe(0);
    expect(reads).toBe(5);
    const reconnect = () => window.dispatchEvent(new Event("online"));
    for (const status of [0, 429]) {
      unavailable = status;
      subscriptions.get("/chat/user-tracking-state/42")!({}, 15);
      await tick(8100);
      const afterFailure = reads;
      unavailable = null;
      reconnect(); reconnect();
      await tick(1200);
      expect(reads).toBe(afterFailure + (status === 0 ? 1 : 0));
    }
    expect(reads).toBe(8);
  } finally {
    await act(async () => root.unmount());
    expect(subscriptions.has("/chat/7/new-messages")).toBe(false);
    el.remove();
    subscribe.mockRestore();
    clearMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps chat inside the Messages split, preserves drafts, switches to a single pane on narrow windows, and live-syncs open room without MessageBus", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("innerWidth", 1240);
  const history: Array<{ path: string; bg: boolean }> = [];
  let finishSend!: () => void;
  let sends = 0;
  let serverMessages: any[] = [{
    id: 50,
    chat_channel_id: 7,
    user: { username: "peer" },
    created_at: "2026-12-15T12:00:00Z",
    message: "首条消息",
  }];
  let unreadNotifications = 0;
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") return { platform: "macos", isAuthorized: true,
      state: { currentUser: { userId: 42, username: "reader" } } };
    if (command !== "site_request") return {};
    const path = new URL(args.url).pathname;
    if (path === "/session/current.json") {
      return {
        status: 200,
        body: JSON.stringify({
          current_user: {
            id: 42,
            username: "reader",
            unread_notifications: unreadNotifications,
            all_unread_notifications_count: unreadNotifications,
          },
        }),
      };
    }
    if (path === "/chat/api/me/channels") return { status: 200, body: JSON.stringify(report(0)) };
    if (path.endsWith("/messages")) {
      history.push({ path, bg: args.headers?.["Discourse-Background"] === "true" });
      return { status: 200, body: JSON.stringify({ messages: serverMessages }) };
    }
    if (path === "/chat/7.json" && args.method === "POST") {
      sends++;
      return new Promise(resolve => {
        finishSend = () => resolve({ status: 200, body: '{"message_id":100}' });
      });
    }
    return { status: 200, body: "{}" };
  }, { shouldMockEvents: true });
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const click = (name: string) => act(async () => {
    const button = Array.from(el.querySelectorAll("button")).find(b =>
      b.textContent === name || b.getAttribute("aria-label") === name);
    expect(button, name).toBeTruthy();
    button!.click();
  });
  const field = () => el.querySelector<HTMLTextAreaElement>('[data-pane="right"] .chat-edit textarea')!;
  const resize = (width: number) => act(async () => {
    vi.stubGlobal("innerWidth", width);
    window.dispatchEvent(new Event("resize"));
  });
  try {
    await act(async () => root.render(React.createElement(App)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    await click("消息");
    await click("私信");
    await click("聊天");
    expect(document.querySelector("dialog.lindo-chat")).toBeNull();
    const left = el.querySelector('[data-pane="left"]')!;
    const right = el.querySelector('[data-pane="right"]')!;
    expect(left.querySelector('button[aria-pressed=true]')?.textContent).toBe("聊天");
    expect(left.querySelectorAll(".chat-room")).toHaveLength(2);
    expect(right.textContent).toContain("选择一个会话");
    expect(history).toEqual([]);
    await act(async () => left.querySelector<HTMLButtonElement>(".chat-room")!.click());
    expect(right.querySelector(".chat-history")?.textContent).toContain("会话 7");
    expect(right.querySelector(".chat-log")?.textContent).toContain("首条消息");

    // 1. Live background fallback poll pulls incoming message without manual refresh and updates left list preview
    serverMessages = [
      ...serverMessages,
      {
        id: 51,
        chat_channel_id: 7,
        user: { username: "peer" },
        created_at: "2026-12-15T12:00:15Z",
        message: "后台实时同步的新消息",
      },
    ];
    await act(async () => { await vi.advanceTimersByTimeAsync(15_200); });
    expect(right.querySelector(".chat-log")?.textContent).toContain("后台实时同步的新消息");
    expect(left.querySelector(".chat-room")?.textContent).toContain("后台实时同步的新消息");
    expect(history).toEqual([
      { path: "/chat/api/channels/7/messages", bg: false },
      { path: "/chat/api/channels/7/messages", bg: true },
    ]);

    // 2. Advance past the 30s focus-sync dedupe window (two more 15s active room ticks -> t ~ 46.8s, 1.6s after last room tick so focus alone < 12s won't poll),
    // then let global notification sync detect a new unread notification -> open room immediately reconciles in 1.7s!
    await act(async () => { await vi.advanceTimersByTimeAsync(30_200); });
    serverMessages = [
      ...serverMessages,
      {
        id: 52,
        chat_channel_id: 7,
        user: { username: "peer" },
        created_at: "2026-12-15T12:00:45Z",
        message: "通知触发即时同步消息",
      },
    ];
    unreadNotifications = 1;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(1700);
    });
    expect(right.querySelector(".chat-log")?.textContent).toContain("通知触发即时同步消息");

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field(), "保留的草稿");
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("收起会话列表");
    expect(left.getAttribute("data-collapsed")).toBe("true");
    await click("展开会话列表");
    await click("收起右侧阅读栏");
    expect(right.hasAttribute("inert")).toBe(true);
    await act(async () => left.querySelector<HTMLButtonElement>(".chat-room")!.click());
    expect(right.hasAttribute("inert")).toBe(false);
    await resize(720);
    expect(left.hasAttribute("inert")).toBe(true);
    expect(field().value).toBe("保留的草稿");
    await click("返回会话列表");
    expect(left.hasAttribute("inert")).toBe(false);
    expect(right.querySelector(".chat-history")).toBeNull();
    await resize(1240);
    await act(async () => left.querySelector<HTMLButtonElement>(".chat-room")!.click());
    await click("私信");
    expect(left.textContent).toContain("收件箱");
    expect(right.querySelector(".chat-history")).toBeNull();
    await click("聊天");
    expect(field().value).toBe("保留的草稿");
    await click("发送");
    await click("通知");
    await act(async () => finishSend());
    await click("聊天");
    expect(field().value).toBe("");
    expect(sends).toBe(1);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    clearMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("never locks chat list as failed on post-verify localCooldown and loads immediately in foreground when entering Chat tab", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("innerWidth", 1240);
  const channelCalls: Array<{ bg: boolean }> = [];
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") {
      return {
        platform: "macos",
        isAuthorized: true,
        state: { currentUser: { userId: 42, username: "reader" } },
      };
    }
    if (command !== "site_request") return {};
    const path = new URL(args.url).pathname;
    if (path === "/chat/api/me/channels") {
      const isBg = args.headers?.["Discourse-Background"] === "true";
      channelCalls.push({ bg: isBg });
      if (isBg) {
        // Simulate bridge post_verify_bg_quiet_until returning localCooldown 429
        return {
          status: 429,
          body: '{"errors":["请求较频繁，请稍后再试"],"localCooldown":true}',
          isChallenge: false,
          isUnauthenticated: false,
          rateLimitedMs: 18_000,
          diag: { localCooldown: true },
        };
      }
      return { status: 200, body: JSON.stringify(report(1)) };
    }
    return { status: 200, body: "{}" };
  }, { shouldMockEvents: true });

  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const click = (name: string) => act(async () => {
    const button = Array.from(el.querySelectorAll("button")).find(b =>
      b.textContent === name || b.getAttribute("aria-label") === name);
    expect(button, name).toBeTruthy();
    button!.click();
  });

  try {
    await act(async () => root.render(React.createElement(App)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    // Background initial read hit localCooldown 429
    expect(channelCalls).toEqual([{ bg: true }]);

    // User immediately opens Messages -> Chat within the 20s post-verify window:
    // list must NOT be stuck empty or failed, and must load immediately via foreground lane!
    await click("消息");
    await click("聊天");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(channelCalls).toEqual([{ bg: true }, { bg: false }]);
    const left = el.querySelector('[data-pane="left"]')!;
    expect(left.textContent).not.toContain("暂时无法加载会话");
    expect(left.querySelectorAll(".chat-room")).toHaveLength(2);
    expect(left.querySelector('button[aria-label="刷新聊天"]')).toBeTruthy();

    // Tapping top-right refresh button triggers another foreground refresh immediately
    await click("刷新聊天");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(channelCalls).toEqual([{ bg: true }, { bg: false }, { bg: false }]);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    clearMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("without MessageBus, updates the combined badge silently and keeps forum and chat reads independent", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  mockWindows("main");
  let pending = 0;
  const reads: boolean[] = [];
  const chatBadges: number[] = [];
  let hidden = false;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  mockIPC((cmd, args: any) => {
    if (cmd === "bootstrap_state") return { platform: "macos", isAuthorized: true,
      state: { currentUser: { userId: 42, username: "reader" }, unreadNotifications: 3 } };
    if (cmd === "set_unread_badge" && args.chatOwner === "reader") chatBadges.push(args.chatCount);
    if (cmd !== "site_request") return {};
    const path = new URL(args.url).pathname;
    if (path === "/chat/api/me/channels") {
      reads.push(args.headers?.["Discourse-Background"] === "true");
      return { status: 200, body: JSON.stringify(report(pending)) };
    }
    if (path === "/session/current.json") return { status: 200, body: JSON.stringify({
      current_user: { id: 42, username: "reader", unread_notifications: 3 }
    }) };
    return { status: 200, body: "{}" };
  }, { shouldMockEvents: true });
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const badge = () => Array.from(el.querySelectorAll("aside button")).find(b => b.textContent?.includes("消息"))?.textContent;
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(React.createElement(App)));
    await tick(1600);
    expect(badge()).toContain("3");
    pending = 2;
    await tick(60_000);
    expect(reads).toEqual([true, true]);
    expect(badge()).toContain("5");
    expect(chatBadges.at(-1)).toBe(2);
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    pending = 0;
    await tick(90_000);
    expect(reads).toHaveLength(2);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await tick(2_000);
    expect(reads).toEqual([true, true, true]);
    expect(badge()).toContain("3");
    expect(chatBadges.at(-1)).toBe(0);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    visibility.mockRestore();
    clearMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("chat timers stay silent in the open directory and preserve server Retry-After across a pause", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const background: boolean[] = [];
  mockIPC((cmd, args: any) => {
    if (cmd !== "site_request") return {};
    background.push(args.headers?.["Discourse-Background"] === "true");
    if (background.length === 2) return { status: 429, body: "{}", rateLimitedMs: 90_000 };
    return { status: 200, body: JSON.stringify(report(background.length === 1 ? 2 : 0)) };
  }, { shouldMockEvents: true });
  const el = document.createElement("div");
  const root = createRoot(el);
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const View = ({ paused }: { paused: boolean }) => {
    const {unreadCount} = useDirectChatUnread(42, "reader", paused, 0, true, true);
    return React.createElement("span", null, String(unreadCount));
  };
  const render = (paused: boolean) => act(async () => root.render(React.createElement(View, { paused })));
  try {
    await render(false);
    expect(background).toEqual([false]);
    await tick(60_001);
    expect(background).toEqual([false, true]);
    expect(el.textContent).toBe("2");
    await render(true);
    await tick(10_000);
    await render(false);
    window.dispatchEvent(new Event("focus"));
    await tick(79_000);
    expect(background).toHaveLength(2);
    await tick(1_100);
    expect(background).toEqual([false, true, true]);
    expect(el.textContent).toBe("0");
  } finally {
    await act(async () => root.unmount());
    clearMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
