import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import { ChatWorkspace } from "../components/ChatWorkspace";

afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
});

function chat(response: (id: number, before: number) => any, readStatus = 200) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const requests: string[] = [];
  mockIPC((command, args: any) => {
    if (command !== "site_request") return {};
    const url = new URL(args.url);
    const id = Number(url.pathname.split("/")[4]);
    const before = Number(url.searchParams.get("target_message_id"));
    requests.push([args.method, id, before].join("-"));
    if (args.method === "PUT") {
      expect(args.headers["Discourse-Background"]).toBe("true");
      if (readStatus !== 200) return { status: readStatus, isChallenge: true, body: '{"errors":["busy"]}' };
      return {status:200, body:'{"success":"OK"}'};
    }
    return response(id, before);
  });
  const root = createRoot(document.createElement("div"));
  const render = () => act(async () => root.render(createElement(ChatWorkspace, {
    initial: 7, username: "reader",
    channels: [7, 8].map(id => ({id, title: "Channel" + id, direct: true, unread: 1})),
    onClose: vi.fn(), onWeb: vi.fn(),
  })));
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  return {render, click, requests, stop: () => act(async () => root.unmount())};
}

it("keeps the draft and insertion point across editor modes without fetching on menu open", async () => {
  const view = chat(() => result(70));
  try {
    await view.render();
    const field = () => document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const type = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      type.call(field(), "你好世界");
      field().dispatchEvent(new Event("input", {bubbles:true}));
    });
    field().setSelectionRange(2, 2);
    await view.click(".chat-plus");
    expect(document.querySelector(".chat-tools")?.textContent).toContain("附加文件插入日期/时间插入功能链接插入模板富文本格式工具栏");
    await view.click(".chat-tools input[type=checkbox]");
    expect(document.querySelector(".chat-rich")?.textContent).toBe("你好世界");
    await view.click(".chat-tools input[type=checkbox]");
    expect(field().value).toBe("你好世界");
    expect(field().selectionStart).toBe(2);
    await view.click(".chat-tools label:last-child input");
    await view.click('[aria-label="关闭聊天工具"]');
    await view.click('[aria-label="加粗"]');
    expect(field().value).toBe("你好****世界");
    expect(view.requests).toEqual(["GET-7-0"]);
  } finally { await view.stop(); }
});

it("only acknowledges visible messages, without clearing other rooms", async () => {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const view = chat(() => result(70));
  try {
    await view.render();
    const log = document.querySelector<HTMLDivElement>(".chat-log")!;
    Object.defineProperties(log, {clientHeight:{value:100}, scrollHeight:{value:300}});
    log.scrollTop = 30;
    await act(async () => { log.dispatchEvent(new Event("scroll")); await vi.advanceTimersByTimeAsync(1000); });
    expect(view.requests).toEqual(["GET-7-0"]);
    await act(async () => { log.scrollTop = 200; log.dispatchEvent(new Event("scroll")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(view.requests).toEqual(["GET-7-0","PUT-7-0"]);
    expect(document.querySelectorAll(".chat-room b")).toHaveLength(1);
    await view.render();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(view.requests).toHaveLength(2);
  } finally { focus.mockRestore(); vi.useRealTimers(); await view.stop(); }
});

const result = (...ids: number[]) => ({
  status: 200, body: JSON.stringify({messages: ids.map(id => ({id, message: "message-" + id}))}),
});

it("never replays a challenged receipt on focus, re-render or switching back", async () => {
  const focus = vi.spyOn(document,"hasFocus").mockReturnValue(true);
  vi.useFakeTimers();
  const view = chat(() => result(70), 429);
  try {
    await view.render();
    Object.defineProperty(document.querySelector(".chat-log")!, "clientHeight", { value: 120 });
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    await view.render();
    await act(async () => window.dispatchEvent(new Event("blur")) && undefined);
    await act(async () => window.dispatchEvent(new Event("focus")) && undefined);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    await view.click(".chat-room:nth-of-type(2)");
    await view.click(".chat-room:nth-of-type(1)");
    Object.defineProperty(document.querySelector(".chat-log")!, "clientHeight", { value: 120 });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(view.requests).toEqual(["GET-7-0","PUT-7-0","GET-8-0","GET-7-0"]);
    expect(document.querySelectorAll(".chat-room b")).toHaveLength(2);
  } finally { focus.mockRestore(); vi.useRealTimers(); await view.stop(); }
});

it("never displays a late history response in a different room or triggers another read on selection", async () => {
  let finish!: (data: any) => void;
  const old = new Promise(resolve => { finish = resolve; });
  const view = chat(id => id === 7 ? old : result(80));
  try {
    await view.render();
    expect(document.querySelector(".chat-skeleton")).toBeTruthy();
    await view.click(".chat-room:nth-of-type(2)");
    await act(async () => finish(result(70)));
    await view.click(".chat-room:nth-of-type(2)");
    expect(document.querySelector(".chat-log")?.textContent).toContain("message-80");
    expect(document.querySelector(".chat-log")?.textContent).not.toContain("message-70");
    expect(view.requests).toEqual(["GET-7-0", "GET-8-0"]);
  } finally { await view.stop(); }
});

it("preserves older messages, the scroll anchor and previous content on a failed refresh", async () => {
  let failed = false;
  const view = chat((_, before) => failed ? {status: 429, body: '{"errors":["busy"]}'} :
    before ? result(5, 6, 7) : result(...Array.from({length: 30}, (_, i) => 7 + i)));
  try {
    await view.render();
    const log = document.querySelector<HTMLDivElement>(".chat-log")!;
    Object.defineProperty(log, "scrollHeight", {get: () => 50 * log.querySelectorAll("article").length});
    log.scrollTop = 25;
    await view.click(".chat-older");
    expect(log.scrollTop).toBe(125);
    expect(log.querySelectorAll("article")).toHaveLength(32);
    await view.click("[aria-label=刷新聊天]");
    expect(log.querySelectorAll("article")).toHaveLength(32);
    failed = true;
    await view.click("[aria-label=刷新聊天]");
    expect(log.querySelectorAll("article")).toHaveLength(32);
    expect(view.requests).toEqual(["GET-7-0", "GET-7-7", "GET-7-0", "GET-7-0"]);
  } finally { await view.stop(); }
});
