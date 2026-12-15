import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import { TestChatWorkspace } from "./testChatWorkspace";
import { CommunityPanel } from "../components/CommunityPanel";
import { OpenTopicBar } from "../components/OpenTopicBar";
import type { TopicSummary } from "../lib/types";

afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
});

it.each([429, 200])("loads badge metadata in the background only after a valid profile (%i)", async (status) => {
  mockWindows("main");
  const reads: string[] = [];
  mockIPC((command, args: any) => {
    if (command !== "site_request") return {};
    if (args.url.includes("/user-badges/")) {
      reads.push("badges:" + args.headers?.["Discourse-Background"]);
      return { status: 503, body: "not available" };
    }
    reads.push("profile");
    return { status, body: JSON.stringify({user: {username: "reader"}}), isChallenge: status === 429 };
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(CommunityPanel, {
      username: "reader", route: { page: "profile" }, onWeb: vi.fn(), onClose: vi.fn(),
    })));
    const editor = document.querySelector("dialog input");
    if (status === 429) expect(editor).toBeNull();
    else expect(editor).toBeTruthy();
    expect(reads).toEqual(status === 429 ? ["profile"] : ["profile", "badges:true"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("does not request history, read receipts or verification for each incoming chat event after 429", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const calls: string[] = [];
  mockIPC((command, args: any) => {
    if (command === "site_request") {
      calls.push(args.method + " " + new URL(args.url).pathname);
      return { status: 429, body: '{"errors":["busy"]}', isChallenge: true };
    }
    if (/verif|challenge/i.test(command)) calls.push(command);
    return {};
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    for (const seq of [1, 2, 3, 4]) {
      await act(async () => root.render(createElement(TestChatWorkspace, {
        username: "reader", initial: 7, channels: [],
        updates: { 7: seq }, onWeb: vi.fn(),
      })));
    }
    expect(calls).toEqual(["GET /chat/api/channels/7/messages"]);
    expect(host.querySelector(".chat-history")?.textContent).toContain("重新加载");
    expect(host.querySelector(".chat-history button.primary:not(:disabled)")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["windows", "linux"])(
  "Ctrl+W closes just the active tab on %s and respects editors",
  async (platform) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const previous = document.documentElement.dataset.platform;
    document.documentElement.dataset.platform = platform;
    const root = createRoot(document.createElement("div"));
    const close = vi.fn();
    const press = async (options: KeyboardEventInit) => {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", cancelable: true, ...options }));
      });
    };
    const input = document.body.appendChild(document.createElement("textarea"));
    try {
      await act(async () =>
        root.render(
          createElement(OpenTopicBar, {
            topics: [
              { id: 1, title: "one" },
              { id: 2, title: "two" },
            ] as TopicSummary[],
            activeId: 2,
            onSelect: vi.fn(),
            onRemove: close,
          }),
        ),
      );
      input.focus();
      await press({ ctrlKey: true });
      input.blur();
      await press({ metaKey: true });
      await press({ ctrlKey: true, altKey: true });
      expect(close).not.toHaveBeenCalled();
      await press({ ctrlKey: true });
      expect(close.mock.calls).toEqual([[2]]);
    } finally {
      input.remove();
      await act(async () => root.unmount());
      if (previous == null) delete document.documentElement.dataset.platform;
      else document.documentElement.dataset.platform = previous;
    }
  },
);

it.each(["chat", "profile"] as const)(
  "submits only explicit %s changes once and preserves input on 429",
  async (page) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const writes: any[] = [];
    mockWindows("main");
    mockIPC((command, args: any) => {
      if (command !== "site_request") return {};
      if (args.method !== "GET") {
        writes.push([new URL(args.url).pathname, args.method, args.form]);
        return { status: 429, body: '{"errors":["slow down"]}', isChallenge: true };
      }
      const body =
        page === "chat"
          ? { messages: [{ id: 1, message: "上一条" }] }
          : { user: { username: "me", name: "Me", user_option: { email_level: 1 } } };
      return { status: 200, body: JSON.stringify(body) };
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(
        page === "chat"
          ? createElement(TestChatWorkspace, { username: "me", initial: 7, channels: [], onWeb: vi.fn() })
          : createElement(CommunityPanel, { username: "me", route: { page }, onWeb: vi.fn(), onClose: vi.fn() })
      ));
      const panel = document.querySelector(page === "chat" ? ".chat-history" : "dialog")!;
      const field = panel.querySelector(page === "chat" ? "textarea" : "input") as HTMLInputElement;
      expect(field).toBeTruthy();
      if (page === "profile") expect(panel.querySelector("textarea")?.disabled).toBe(true);
      const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
      await act(async () => {
        setValue.call(field, "修改内容");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const submit = panel.querySelector("button.primary") as HTMLButtonElement;
      expect(submit.disabled).toBe(false);
      await act(async () => submit.click());
      expect(field.value).toBe("修改内容");
      expect(writes).toEqual([
        page === "chat"
          ? ["/chat/7.json", "POST", { message: "修改内容" }]
          : ["/u/me.json", "PUT", { name: "修改内容" }],
      ]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);
