import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { App } from "../App";
import { parseDirectChatSnapshot } from "../lib/chatUnread";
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
    notify({}, 12);
    await tick(9000);
    expect(reads).toBe(2);
    await click("聊天");
    expect(opened).toEqual([]);
    expect(document.querySelector('[aria-label="社区聊天"]')?.textContent).toContain("会话 7");
    expect(reads).toBe(2);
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
    expect(reads).toBe(2);

    unavailable = 503;
    subscriptions.get("/chat/user-tracking-state/42")!({ channel_id: 7 }, 12);
    await tick(8100);
    expect(dots()).toBe(2);
    unavailable = null;
    count = 0;
    subscriptions.get("/chat/bulk-user-tracking-state/42")!({}, 13);
    await tick(61_000);
    expect(dots()).toBe(0);
    expect(reads).toBe(4);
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
    expect(reads).toBe(7);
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
