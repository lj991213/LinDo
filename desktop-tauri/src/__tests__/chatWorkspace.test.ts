import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import { TestChatWorkspace } from "./testChatWorkspace";
import { chatFile, isChatImageFile, messageRows } from "../lib/communityTools";

afterEach(() => {
  document.body.replaceChildren();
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
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = () => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7, username: "reader",
    channels: [7, 8].map(id => ({id, title: "Channel" + id, direct: true, unread: 1})),
    onWeb: vi.fn(),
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

it("shows verify action on chat send 403 challenge without replaying write on refresh", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const calls: string[] = [];
  const onVerify = vi.fn();
  mockIPC((command, args: any) => {
    if (command !== "site_request") return {};
    calls.push(args.method);
    if (args.method === "GET") {
      expect(args.headers?.Referer).toBe("https://linux.do/chat/c/-/7");
      return result(1);
    }
    if (args.method === "POST") {
      expect(args.headers?.Referer).toBe("https://linux.do/chat/c/-/7");
      return { status: 403, isChallenge: true, body: "<html>Just a moment...</html>" };
    }
    return { status: 200, body: '{"success":"OK"}' };
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(TestChatWorkspace, {
      initial: 7, username: "reader",
      channels: [{ id: 7, title: "Channel7", direct: true, unread: 0 }],
      onWeb: vi.fn(), onVerify, verifyNeeded: true,
    })));
    const field = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "你好");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>("button.primary")!.click());
    const verifyBtn = document.querySelector<HTMLButtonElement>(".chat-note .chat-verify-btn");
    expect(verifyBtn?.textContent).toBe("去验证");
    expect(field.value).toBe("你好");
    await act(async () => verifyBtn!.click());
    expect(onVerify).toHaveBeenCalledTimes(1);
    await act(async () => document.querySelector<HTMLButtonElement>("[aria-label=刷新聊天]")!.click());
    expect(calls.filter(c => c === "POST")).toHaveLength(1);
    expect(document.querySelector(".chat-note .chat-verify-btn")?.textContent).toBe("去验证");
  } finally {
    await act(async () => root.unmount());
  }
});

it("blocks sending after a challenged chat upload, sends uploadType=chat-composer, and reconciles late & missing-upload echoes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  let uploadFail = true;
  let capturedUploadType: string | undefined;
  let listener: ((row: any, seq: number, previous?: number) => void) | undefined;
  const onVerify = vi.fn();
  mockIPC((command, args: any) => {
    if (command === "site_upload") {
      capturedUploadType = args.uploadType;
      if (uploadFail) return { status: 403, isChallenge: true, body: "<html>Just a moment...</html>" };
      return {
        status: 200,
        body: JSON.stringify({
          id: 71,
          original_filename: "demo.txt",
          short_path: "/uploads/short-url/demo.txt",
        }),
      };
    }
    if (command === "site_request") {
      if (args.method === "GET") return result(1);
      if (args.method === "POST") return { status: 200, body: '{"success":"OK","message_id":3}' };
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(TestChatWorkspace, {
      initial: 7, username: "reader",
      channels: [{ id: 7, title: "Channel7", direct: true, unread: 0 }],
      chatList: {
        ready: true, failed: false, paused: false, deferred: false, retry: vi.fn(),
        listen: (_id, handler) => { listener = handler; return () => {}; },
      },
      onWeb: vi.fn(), onVerify,
    })));
    const field = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "带附件发送");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const f = new File(["hello"], "demo.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { configurable: true, value: [f] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(capturedUploadType).toBe("chat-composer");
    expect(document.querySelector(".chat-file-row .chat-verify-btn")?.textContent).toBe("去验证");
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭上传提示"]')!.click());
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(false);

    // Retry upload with success, send message id=3, then receive late id=2 & authoritative id=3 without upload
    uploadFail = false;
    Object.defineProperty(input, "files", { configurable: true, value: [f] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => document.querySelector<HTMLButtonElement>("button.primary")!.click());
    expect(document.querySelector(".chat-log")?.textContent).toContain("demo.txt");

    await act(async () => {
      listener?.({
        id: 2, author: "bob", date: "2026-01-01T00:00:01Z", text: "较早的消息",
        attachments: [{ id: 72, name: "late.txt", url: "https://assets.ldstatic.com/original/1/late.txt" }],
      }, 90, undefined);
    });
    expect(document.querySelector(".chat-log")?.textContent).toContain("late.txt");
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["1", "2", "3"]);

    // Duplicate late id=2 must deduplicate cleanly without reordering or duplicating rows
    await act(async () => {
      listener?.({
        id: 2, author: "bob", date: "2026-01-01T00:00:01Z", text: "较早的消息",
        attachments: [{ id: 72, name: "late.txt", url: "https://assets.ldstatic.com/original/1/late.txt" }],
      }, 91, 90);
    });
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["1", "2", "3"]);

    await act(async () => {
      listener?.({
        id: 3, author: "reader", date: "2026-01-01T00:00:02Z", text: "带附件发送", attachments: [],
      }, 92, 91);
    });
    expect(document.querySelector(".chat-log")?.textContent).not.toContain("demo.txt");
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["1", "2", "3"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("parses ldstatic subdomains, short_path, upload:// and image heuristics while rejecting untrusted attachment URLs", () => {
  const sub = chatFile(10, "a.webp", "https://assets.ldstatic.com/original/1/a.webp");
  expect(sub?.url).toBe("https://assets.ldstatic.com/original/1/a.webp");
  expect(sub && isChatImageFile(sub)).toBe(true);

  const shortScheme = chatFile(11, "screen.png", "upload://abc123.png");
  expect(shortScheme?.url).toBe("https://linux.do/uploads/short-url/abc123.png");
  expect(shortScheme && isChatImageFile(shortScheme)).toBe(true);

  const rows = messageRows({
    messages: [{
      id: 5,
      message: "",
      user: { username: "bob" },
      created_at: "2026-01-01T00:00:00Z",
      uploads: [
        { id: 21, original_filename: "pic.png", short_path: "/uploads/short-url/noext", width: 320, height: 240, thumbnail: { url: "https://img.ldstatic.com/optimized/1/t.webp" } },
        { id: 22, original_filename: "evil.png", url: "https://evil.example/uploads/x.png" },
        { id: 23, original_filename: "bad.txt", url: "https://linux.do/uploads/%2e%2e/secret.txt" },
      ],
    }],
  }, 7);
  expect(rows[0].attachments).toEqual([{
    id: 21,
    name: "pic.png",
    url: "https://linux.do/uploads/short-url/noext",
    thumbnailUrl: "https://img.ldstatic.com/optimized/1/t.webp",
    isImage: true,
  }]);
});

it("auto-reloads failed chat list and room history on lastVerifiedAtMs without auto-replaying sends", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  let historyCalls = 0;
  let sendCalls = 0;
  const retryList = vi.fn();
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") {
      historyCalls += 1;
      if (historyCalls === 1) return { status: 403, isChallenge: true, body: "<html>Just a moment</html>" };
      return result(1);
    }
    if (cmd === "site_request" && args.method === "POST") {
      sendCalls += 1;
      return { status: 403, isChallenge: true, body: "<html>Just a moment</html>" };
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (lastVerifiedAtMs: number | null, listFailed: boolean) => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7, username: "reader",
    channels: listFailed ? [] : [{ id: 7, title: "Channel7", direct: true, unread: 0 }],
    chatList: {
      ready: !listFailed, failed: listFailed, paused: false, deferred: false, retry: retryList,
      listen: () => () => {},
    },
    onWeb: vi.fn(), onVerify: vi.fn(),
    lastVerifiedAtMs,
  })));
  try {
    await render(null, true);
    expect(historyCalls).toBe(1);
    expect(retryList).not.toHaveBeenCalled();

    // Verification completes -> auto-retries failed list AND failed initial history read
    await render(100, true);
    expect(retryList).toHaveBeenCalledTimes(1);
    expect(historyCalls).toBe(2);
    expect(document.querySelector(".chat-log")?.textContent).toContain("message-1");

    // Challenged POST send must NEVER auto-replay when verification finishes again
    const field = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "不自动重发");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>("button.primary")!.click());
    expect(sendCalls).toBe(1);
    await render(200, false);
    expect(sendCalls).toBe(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("routes chat file attachment downloads through Save dialog without auto-open or browser fallback on cancel", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const onWeb = vi.fn();
  const onVerify = vi.fn();
  const downloadCalls: Array<{ url: string; suggestedFileName?: string }> = [];
  let downloadOutcome: any = {
    ok: true,
    status: 200,
    fileName: "crash-report.log.txt",
    savedPath: "/Users/demo/Desktop/crash-report.log.txt",
    contentType: "text/plain",
    bytes: 4096,
    opened: false,
  };
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") {
      return {
        status: 200,
        body: JSON.stringify({
          messages: [{
            id: 41,
            message: "请查收日志",
            user: { username: "cresha" },
            created_at: "2026-12-14T03:42:00Z",
            uploads: [{
              id: 901,
              original_filename: "crash-report.log.txt",
              short_path: "/uploads/short-url/log901.txt",
            }],
          }],
        }),
      };
    }
    if (cmd === "download_and_open_site_attachment") {
      downloadCalls.push({ url: args.url, suggestedFileName: args.suggestedFileName });
      return downloadOutcome;
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(TestChatWorkspace, {
      initial: 7, username: "reader",
      channels: [{ id: 7, title: "Channel7", direct: true, unread: 0 }],
      chatList: {
        ready: true, failed: false, paused: false, deferred: false, retry: vi.fn(),
        listen: () => () => {},
      },
      onWeb, onVerify,
    })));
    const fileBtn = document.querySelector<HTMLButtonElement>("button.chat-file")!;
    expect(fileBtn).not.toBeNull();

    // 1. Confirmed save shows reveal-only confirmation and passes suggestedFileName
    await act(async () => { fileBtn.click(); });
    expect(downloadCalls).toEqual([{
      url: "https://linux.do/uploads/short-url/log901.txt",
      suggestedFileName: "crash-report.log.txt",
    }]);
    expect(document.querySelector(".chat-note")?.textContent).toContain("已保存并在文件夹中定位：crash-report.log.txt");
    expect(onWeb).not.toHaveBeenCalled();

    // 2. Cancelled Save dialog clears notice quietly and NEVER calls onWeb
    downloadOutcome = {
      ok: false,
      status: 0,
      errorKind: "cancelled",
      errorMessage: "已取消保存",
      bytes: 0,
      opened: false,
    };
    await act(async () => { fileBtn.click(); });
    expect(document.querySelector(".chat-note")).toBeNull();
    expect(onWeb).not.toHaveBeenCalled();

    // A CDN challenge after redirection must not open an unrelated forum verification.
    downloadOutcome = {
      ok: false,
      status: 200,
      errorKind: "cdn_challenge",
      errorMessage: "附件服务器要求单独验证，请在浏览器中打开原链接下载",
      bytes: 0,
      opened: false,
    };
    await act(async () => { fileBtn.click(); });
    expect(document.querySelector(".chat-note")?.textContent).toContain("附件服务器要求单独验证");
    expect(onVerify).not.toHaveBeenCalled();
    expect(onWeb).not.toHaveBeenCalled();

    // A forum challenge still triggers onVerify without browser fallback.
    downloadOutcome = {
      ok: false,
      status: 403,
      errorKind: "challenge",
      errorMessage: "下载附件需要先完成站点安全验证",
      bytes: 0,
      opened: false,
    };
    await act(async () => { fileBtn.click(); });
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(onWeb).not.toHaveBeenCalled();

    // Immediate repeated challenge on the same attachment must break the verification popup loop.
    await act(async () => { fileBtn.click(); });
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".chat-note")?.textContent).toContain("站点验证刚刚通过");
  } finally {
    await act(async () => root.unmount());
  }
});

it("surfaces refresh prompt and pauses auto-read when an out-of-window arrival cannot be merged", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  mockWindows("main");
  const requests: string[] = [];
  let listener: ((row: any, seq: number, previous?: number) => void) | undefined;
  let refreshed = false;
  mockIPC((cmd, args: any) => {
    if (cmd !== "site_request") return {};
    requests.push(args.method);
    if (args.method === "GET") {
      return refreshed ? result(2, 5, 6) : result(5, 6);
    }
    if (args.method === "PUT") {
      return { status: 200, body: '{"success":"OK"}' };
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (updates?: Record<number, number>) => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7, username: "reader",
    channels: [{ id: 7, title: "Channel7", direct: true, unread: 1, lastId: 6 }],
    updates,
    chatList: {
      ready: true, failed: false, paused: false, deferred: false, retry: vi.fn(),
      listen: (_id, handler) => { listener = handler; return () => {}; },
    },
    onWeb: vi.fn(),
  })));
  try {
    await render(undefined);
    const log = document.querySelector<HTMLDivElement>(".chat-log")!;
    Object.defineProperties(log, { clientHeight: { value: 120 }, scrollHeight: { value: 120 } });
    // Before auto-read timer fires (450ms), receive an out-of-window arrival (id=2 < oldest loaded id=5)
    await act(async () => {
      listener?.({ id: 2, author: "bob", date: "2026-01-01T00:00:00Z", text: "窗口外旧消息", attachments: [] }, 90, undefined);
    });
    await render({ 7: 90 });
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["5", "6"]);
    expect(document.querySelector(".chat-jump")?.textContent).toContain("有新消息");

    // Auto-read MUST stay paused across the gap until the user refreshes
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(requests.filter(m => m === "PUT")).toHaveLength(0);

    // Clicking "有新消息" refreshes the authoritative window, clears the prompt, and permits markChatRead
    refreshed = true;
    await act(async () => document.querySelector<HTMLButtonElement>(".chat-jump")!.click());
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["2", "5", "6"]);
    expect(document.querySelector(".chat-jump")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(requests.filter(m => m === "PUT")).toHaveLength(1);
  } finally {
    focus.mockRestore();
    vi.useRealTimers();
    await act(async () => root.unmount());
  }
});

it("uploads pasted clipboard images directly (browser + macOS native fallback) and supports drag-drop without breaking existing attachment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const uploaded: Array<{ filename: string; mime: string; uploadType?: string }> = [];
  let nativeClipboardCalls = 0;
  let nextUploadId = 201;
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") return result(1);
    if (cmd === "site_request" && args.method === "POST") {
      return { status: 200, body: '{"success":"OK","message_id":9}' };
    }
    if (cmd === "site_upload") {
      uploaded.push({ filename: args.filename, mime: args.mime, uploadType: args.uploadType });
      const id = nextUploadId++;
      return {
        status: 200,
        body: JSON.stringify({
          id,
          original_filename: args.filename,
          url: `/uploads/default/original/1/${args.filename}`,
          width: 120,
          height: 80,
        }),
      };
    }
    if (cmd === "read_clipboard_media") {
      nativeClipboardCalls += 1;
      return {
        source: "image",
        items: [{
          filename: "native-shot.png",
          mime: "image/png",
          dataBase64: "iVBORw0KGgo=",
        }],
      };
    }
    return {};
  });
  const makeClipboardEvent = (type: "paste" | "drop", files: File[], extra?: { types?: string[]; plain?: string }) => {
    const evt = new Event(type, { bubbles: true, cancelable: true }) as any;
    const dt = {
      files,
      items: files.map(f => ({ kind: "file", type: f.type, getAsFile: () => f })),
      types: extra?.types ?? (files.length ? ["Files"] : []),
      getData: (mime: string) => (mime === "text/plain" ? (extra?.plain ?? "") : ""),
      dropEffect: "none",
    };
    if (type === "paste") evt.clipboardData = dt;
    else evt.dataTransfer = dt;
    return evt;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(TestChatWorkspace, {
      initial: 7, username: "reader",
      channels: [
        { id: 7, title: "Channel7", direct: true, unread: 0 },
        { id: 8, title: "Channel8", direct: true, unread: 0 },
      ],
      onWeb: vi.fn(),
    })));
    const textarea = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;

    // 1. Direct browser clipboard image paste uploads immediately with thumbnail preview
    const shot = new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
    await act(async () => {
      textarea.dispatchEvent(makeClipboardEvent("paste", [shot]));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].mime).toBe("image/png");
    expect(uploaded[0].uploadType).toBe("chat-composer");
    expect(document.querySelector(".chat-file-row .chat-file-thumb")).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(false);

    // 2. Pasting a second image while one is attached shows non-blocking hint and does not replace or block sending
    const second = new File([new Uint8Array([1, 2, 3])], "second.png", { type: "image/png" });
    await act(async () => {
      textarea.dispatchEvent(makeClipboardEvent("paste", [second]));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(uploaded).toHaveLength(1);
    expect(document.querySelector(".chat-note")?.textContent).toContain("当前消息已有 1 个附件");
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(false);

    // Remove attachment, then test macOS WKWebView native clipboard fallback (empty files + empty plain text)
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="移除附件"]')!.click());
    expect(document.querySelector(".chat-file-row")).toBeNull();

    await act(async () => {
      textarea.dispatchEvent(makeClipboardEvent("paste", [], { types: [], plain: "" }));
      await new Promise(r => setTimeout(r, 10));
    });
    expect(nativeClipboardCalls).toBe(1);
    expect(uploaded).toHaveLength(2);
    expect(uploaded[1].filename).toBe("native-shot.png");
    expect(document.querySelector(".chat-file-row")?.textContent).toContain("native-shot.png");

    // 3. Remove attachment, then test HTML5 drag-and-drop onto .chat-history
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="移除附件"]')!.click());
    const history = document.querySelector<HTMLElement>(".chat-history")!;
    const dropped = new File([new Uint8Array([9, 8, 7])], "dragged.txt", { type: "text/plain" });
    await act(async () => {
      history.dispatchEvent(makeClipboardEvent("drop", [dropped]));
      await new Promise(r => setTimeout(r, 10));
    });
    expect(uploaded).toHaveLength(3);
    expect(uploaded[2].filename).toBe("dragged.txt");
    expect(document.querySelector(".chat-file-row")?.textContent).toContain("dragged.txt");
  } finally {
    await act(async () => root.unmount());
  }
});

it("locks room switch while uploading and discards a late upload response if account switches before completion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  let resolveUpload!: (val: any) => void;
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") return result(1);
    if (cmd === "site_upload") {
      return new Promise(resolve => { resolveUpload = resolve; });
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const renderFor = (username: string) => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7, username,
    channels: [
      { id: 7, title: "Channel7", direct: true, unread: 0 },
      { id: 8, title: "Channel8", direct: true, unread: 0 },
    ],
    onWeb: vi.fn(),
  })));
  try {
    await renderFor("reader");
    const textarea = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const shot = new File([new Uint8Array([1, 2, 3])], "late-room.png", { type: "image/png" });
    const evt = new Event("paste", { bubbles: true, cancelable: true }) as any;
    evt.clipboardData = {
      files: [shot],
      items: [{ kind: "file", type: "image/png", getAsFile: () => shot }],
      types: ["Files"],
      getData: () => "",
    };
    await act(async () => {
      textarea.dispatchEvent(evt);
      await new Promise(r => setTimeout(r, 10));
    });
    expect(document.querySelector(".chat-file-row")?.textContent).toContain("正在上传");
    expect(document.querySelector<HTMLButtonElement>(".chat-room:nth-of-type(2)")!.disabled).toBe(true);

    // Account switches before the Channel 7 upload resolves -> stale callback must be discarded cleanly
    await renderFor("other-user");
    await act(async () => {
      resolveUpload({
        status: 200,
        body: JSON.stringify({ id: 301, original_filename: "late-room.png", url: "/uploads/default/original/1/late-room.png" }),
      });
      await new Promise(r => setTimeout(r, 10));
    });
    expect(document.querySelector(".chat-file-row")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("never unlocks plain-text send after verification when chat upload failed until retried or abandoned, and surfaces exact server error reason", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  let uploadMode: "422" | "413" | "403" | "200" = "422";
  let uploadCalls = 0;
  const sentPosts: Array<{ message?: string; uploadId?: string }> = [];
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") return result(1);
    if (cmd === "site_request" && args.method === "POST") {
      sentPosts.push({ message: args.form?.message, uploadId: args.form?.["upload_ids[]"] });
      return { status: 200, body: '{"success":"OK","message_id":12}' };
    }
    if (cmd === "site_upload") {
      uploadCalls += 1;
      if (uploadMode === "422") {
        return {
          status: 422,
          body: JSON.stringify({
            errors: ["很抱歉，您尝试上传的文件不受支持（授权的扩展名：jpg, jpeg, png, gif, webp）。"],
            error_type: "invalid_parameters",
          }),
        };
      }
      if (uploadMode === "413") {
        return { status: 413, body: "<html><body>413 Request Entity Too Large</body></html>" };
      }
      if (uploadMode === "403") {
        return { status: 403, isChallenge: true, body: "<html>Just a moment...</html>" };
      }
      return {
        status: 200,
        body: JSON.stringify({ id: 88, original_filename: "shot.png", url: "/uploads/default/original/1/shot.png", width: 64, height: 64 }),
      };
    }
    return {};
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const renderWith = (verifyNeeded: boolean, lastVerifiedAtMs: number | null) => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7, username: "reader",
    channels: [{ id: 7, title: "Channel7", direct: true, unread: 0 }],
    onWeb: vi.fn(), onVerify: vi.fn(),
    verifyNeeded, lastVerifiedAtMs,
  })));
  try {
    await renderWith(false, null);
    const field = document.querySelector<HTMLTextAreaElement>(".chat-edit textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "带附件");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;

    // 1. Discourse 422 file-type restriction surfaces exact server error message and blocks sending
    const badFile = new File(["bin"], "demo.exe", { type: "application/octet-stream" });
    Object.defineProperty(picker, "files", { configurable: true, value: [badFile] });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(document.querySelector(".chat-file-row.is-error")?.textContent).toContain("授权的扩展名：jpg, jpeg, png, gif, webp");
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭上传提示"]')!.click());

    // 2. HTTP 413 payload too large surfaces explicit size-limit explanation
    uploadMode = "413";
    const bigFile = new File(["big"], "big.zip", { type: "application/zip" });
    Object.defineProperty(picker, "files", { configurable: true, value: [bigFile] });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(document.querySelector(".chat-file-row.is-error")?.textContent).toContain("HTTP 413");
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭上传提示"]')!.click());

    // 3. Upload 403 -> verification completes WITHOUT dismissing banner -> Send MUST stay disabled (zero plain-text POST)
    uploadMode = "403";
    const shot = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    Object.defineProperty(picker, "files", { configurable: true, value: [shot] });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(uploadCalls).toBe(3);
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(true);

    // Verification completes globally -> banner switches to "验证已完成...重新上传", Send STILL blocked!
    uploadMode = "200";
    await renderWith(true, null);
    await renderWith(false, 100);
    expect(document.querySelector(".chat-file-row.is-error")?.textContent).toContain("验证已完成");
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>("button.primary")!.click());
    expect(sentPosts).toHaveLength(0);

    // 4. Clicking "重新上传" uploads the retained file and enables Send with upload_ids[]=88
    const retryBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".chat-file-row button"))
      .find(btn => btn.textContent?.includes("重新上传"));
    expect(retryBtn).toBeTruthy();
    await act(async () => { retryBtn!.click(); });
    expect(uploadCalls).toBe(4);
    expect(document.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(false);
    await act(async () => document.querySelector<HTMLButtonElement>("button.primary")!.click());
    expect(sentPosts).toEqual([{ message: "带附件", uploadId: "88" }]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("auto-fetches new messages when channel lastId advances at bottom, and shows refresh pill without jumping scroll when scrolled up", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const bgFlags: boolean[] = [];
  let serverIds = [10, 11];
  mockIPC((cmd, args: any) => {
    if (cmd === "site_request" && args.method === "GET") {
      bgFlags.push(args.headers?.["Discourse-Background"] === "true");
      return result(...serverIds);
    }
    return { status: 200, body: '{"success":"OK"}' };
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (lastId: number) => act(async () => root.render(createElement(TestChatWorkspace, {
    initial: 7,
    username: "reader",
    channels: [{ id: 7, title: "Channel7", direct: true, unread: 1, lastId }],
    onWeb: vi.fn(),
  })));
  try {
    await render(11);
    expect(bgFlags).toEqual([false]);
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["10", "11"]);

    // At bottom: channel directory advances lastId to 12 -> immediately pulls message-12 silently in background
    serverIds = [10, 11, 12];
    await render(12);
    expect(bgFlags).toEqual([false, true]);
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["10", "11", "12"]);

    // Scrolled up reading history: channel directory advances lastId to 13 -> shows "有新消息" pill without auto-jumping scroll
    const log = document.querySelector<HTMLDivElement>(".chat-log")!;
    Object.defineProperties(log, { clientHeight: { value: 100 }, scrollHeight: { value: 400 } });
    log.scrollTop = 20;
    await act(async () => { log.dispatchEvent(new Event("scroll")); });
    serverIds = [10, 11, 12, 13];
    await render(13);
    expect(bgFlags).toEqual([false, true]);
    expect(document.querySelector(".chat-jump")?.textContent).toContain("有新消息");

    // Clicking "有新消息" reconciles message-13 cleanly
    await act(async () => { document.querySelector<HTMLButtonElement>(".chat-jump")!.click(); });
    expect(Array.from(document.querySelectorAll(".chat-log article")).map(a => a.getAttribute("data-message"))).toEqual(["10", "11", "12", "13"]);
  } finally {
    await act(async () => root.unmount());
  }
});
