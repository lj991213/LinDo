// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryMeta, CustomEmojiItem } from "../lib/types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

import * as markdownPreviewMod from "../lib/markdownPreview";
import * as cookedMod from "../lib/cooked";
import * as forumMediaMod from "../lib/forumMedia";
import * as richDecoratorsMod from "../lib/richDecorators";
import {
  COMPOSER_PREVIEW_DEBOUNCE_MS,
  COMPOSER_UPLOAD_LOOKUP_SETTLE_MS,
  ComposerModal,
} from "../components/ComposerModal";
import { InTopicFindBar } from "../components/ReaderEnhancements";
import { MessagesView, ProfileSettingsView } from "../components/SecondaryScreens";
import { SiteEmojiPicker } from "../components/SiteEmojiPicker";
import { clearDiagEntries, diagLog } from "../lib/diagnostics";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: any, status = 200) {
  return {
    status,
    body: JSON.stringify(body),
    isChallenge: false,
    isUnauthenticated: false,
  };
}

const CATEGORIES: CategoryMeta[] = [
  {
    id: 4,
    name: "开发调优",
    displayName: "开发调优",
    slug: "develop",
    colorHex: "10B981",
    description: "",
    topicCount: 100,
    readRestricted: false,
    canCreateTopic: true,
  },
];

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(node: React.ReactElement): HTMLDivElement {
  unmount();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

function unmount(): void {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flushMicrotasks(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({});
  localStorage.clear();
  forumMediaMod.clearForumMediaBlobCache();
  forumMediaMod.clearUploadShortUrlCache();
  clearDiagEntries();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  if (!Element.prototype.scrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
  }
});

afterEach(() => {
  unmount();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ComposerModal split preview debounce, IME guard & upload:// settling", () => {
  it("debounces SPLIT preview rendering & rich-content observation across rapid keystrokes", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SPLIT");
    invokeMock.mockResolvedValue(jsonResponse({ draft: null, draft_sequence: 0, results: [] }));

    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");
    const prepareSpy = vi.spyOn(cookedMod, "prepareCookedHtml");
    const richSpy = vi.spyOn(richDecoratorsMod, "observeCookedRichContent");
    const imgSpy = vi.spyOn(forumMediaMod, "observeCookedForumImages");

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC", initialRaw: "初始段落" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    // Initial mount renders initialRaw once
    act(() => {
      vi.advanceTimersByTime(10);
    });
    await flushMicrotasks(6);
    expect(el.querySelector(".lindo-cooked")?.textContent).toContain("初始段落");
    const baseRenderCalls = renderSpy.mock.calls.length;
    const basePrepareCalls = prepareSpy.mock.calls.length;
    const baseRichCalls = richSpy.mock.calls.length;
    const baseImgCalls = imgSpy.mock.calls.length;

    const previewPane = el.querySelector<HTMLDivElement>(".lindo-cooked")!.parentElement!;
    previewPane.scrollTop = 180;
    const textarea = el.querySelector("textarea")!;

    // Type 6 rapid keystrokes (50ms apart, total 250ms of continuous typing)
    const steps = ["初始段落\nH", "初始段落\nHe", "初始段落\nHel", "初始段落\nHell", "初始段落\nHello", "初始段落\nHello!"];
    for (const next of steps) {
      act(() => {
        setControlValue(textarea, next);
      });
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }

    // Zero preview recomputation or observer teardown during rapid typing
    expect(renderSpy.mock.calls.length).toBe(baseRenderCalls);
    expect(prepareSpy.mock.calls.length).toBe(basePrepareCalls);
    expect(richSpy.mock.calls.length).toBe(baseRichCalls);
    expect(imgSpy.mock.calls.length).toBe(baseImgCalls);
    expect(previewPane.scrollTop).toBe(180);

    // Advance past debounce window -> preview refreshes exactly once
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });
    expect(renderSpy.mock.calls.length).toBe(baseRenderCalls + 1);
    expect(prepareSpy.mock.calls.length).toBe(basePrepareCalls + 1);
    expect(richSpy.mock.calls.length).toBe(baseRichCalls + 1);
    expect(imgSpy.mock.calls.length).toBe(baseImgCalls + 1);
    expect(el.querySelector(".lindo-cooked")?.textContent).toContain("Hello!");
  });

  it("pauses SPLIT preview updates during IME composition and renders once after compositionEnd settles", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SPLIT");
    invokeMock.mockResolvedValue(jsonResponse({ draft: null, draft_sequence: 0, results: [] }));

    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");
    const richSpy = vi.spyOn(richDecoratorsMod, "observeCookedRichContent");

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC", initialRaw: "前缀 " },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();
    act(() => {
      vi.advanceTimersByTime(10);
    });
    await flushMicrotasks(6);

    const baseRender = renderSpy.mock.calls.length;
    const baseRich = richSpy.mock.calls.length;
    const textarea = el.querySelector("textarea")!;

    // Start CJK IME composition and type pinyin slowly (300ms > 240ms debounce per keystroke)
    act(() => {
      textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    for (const pinyin of ["前缀 c", "前缀 ce", "前缀 ces", "前缀 ceshi"]) {
      act(() => {
        setControlValue(textarea, pinyin);
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
    }

    // Must NOT refresh preview while IME composition is still active
    expect(renderSpy.mock.calls.length).toBe(baseRender);
    expect(richSpy.mock.calls.length).toBe(baseRich);
    expect(el.querySelector(".lindo-cooked")?.textContent).not.toContain("ceshi");

    // End IME composition with committed Chinese text
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "前缀 测试防抖");
      textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "测试防抖" }));
    });

    // Does not flicker immediately on compositionend (allows multi-word Chinese typing)
    expect(renderSpy.mock.calls.length).toBe(baseRender);

    // Settles cleanly once after debounce
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });
    expect(renderSpy.mock.calls.length).toBe(baseRender + 1);
    expect(el.querySelector(".lindo-cooked")?.textContent).toContain("测试防抖");
  });

  it("flushes preview immediately on SOURCE -> PREVIEW/SPLIT switch and when clearing content to empty", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SOURCE");
    invokeMock.mockResolvedValue(jsonResponse({ draft: null, draft_sequence: 0, results: [] }));

    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    const textarea = el.querySelector("textarea")!;
    act(() => {
      setControlValue(textarea, "**即时切换预览**");
    });
    // Zero preview parsing while in SOURCE mode
    expect(renderSpy).not.toHaveBeenCalled();

    // Switch SOURCE -> PREVIEW: must render immediately with 0ms timer advance
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="预览"]')!.click();
    });
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(el.querySelector(".lindo-cooked strong")?.textContent).toBe("即时切换预览");

    // Switch to SPLIT, type more, then clear to empty -> clears immediately (0ms)
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="分栏"]')!.click();
    });
    const splitTa = el.querySelector("textarea")!;
    act(() => {
      setControlValue(splitTa, "");
    });
    expect(el.querySelector(".lindo-cooked")).toBeNull();
    expect(el.textContent).toContain("右侧将实时渲染 Markdown 预览");
  });

  it("debounces upload:// lookup while typing so partial short URLs never fire network requests", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SPLIT");
    const lookupRequests: any[] = [];
    const finalShortUrl = "upload://finalToken12345.png";
    const cdnUrl = "https://cdn3.ldstatic.com/original/4X/finalToken12345.png";

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && args.url === "https://linux.do/uploads/lookup-urls") {
        lookupRequests.push(args.form);
        return jsonResponse([{ short_url: finalShortUrl, url: cdnUrl }]);
      }
      return jsonResponse({ draft: null, draft_sequence: 0, results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    const textarea = el.querySelector("textarea")!;
    const partials = [
      "![a](upload://fin",
      "![a](upload://final",
      "![a](upload://finalToken",
      `![a](${finalShortUrl})`,
    ];
    for (const val of partials) {
      act(() => {
        setControlValue(textarea, val);
      });
      act(() => {
        vi.advanceTimersByTime(60);
      });
    }

    // No partial-token network requests fired during typing
    expect(lookupRequests).toHaveLength(0);

    // Advance past preview debounce -> commits previewRaw; then advance lookup settle debounce
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });
    expect(lookupRequests).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(COMPOSER_UPLOAD_LOOKUP_SETTLE_MS);
    });
    await flushMicrotasks(6);

    expect(lookupRequests).toHaveLength(1);
    expect(lookupRequests[0]).toEqual({ "short_urls[0]": finalShortUrl });
    expect(el.querySelector<HTMLImageElement>(".lindo-cooked img")?.getAttribute("src")).toBe(cdnUrl);
  });

  it("guards ComposerModal @mention picker search against mid-IME pinyin network bursts", async () => {
    vi.useFakeTimers();
    const mentionQueries: string[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && String(args.url).includes("/u/search/users.json")) {
        mentionQueries.push(String(args.url));
        return jsonResponse({ users: [{ username: "zhongwen", name: "中文用户", avatar_template: "" }] });
      }
      return jsonResponse({ draft: null, draft_sequence: 0, results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    // Open @mention picker (clears initial open query)
    const mentionBtn = el.querySelector<HTMLButtonElement>('button[title="搜索并提及 @用户"]')!;
    act(() => {
      mentionBtn.click();
    });
    act(() => {
      vi.advanceTimersByTime(220);
    });
    await flushMicrotasks();
    mentionQueries.length = 0;

    const mentionInput = el.querySelector<HTMLInputElement>('input[placeholder*="输入用户名或昵称"]')!;
    act(() => {
      mentionInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setControlValue(mentionInput, "zhong");
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    await flushMicrotasks();
    // Pinyin must NOT trigger a server search
    expect(mentionQueries).toHaveLength(0);

    // Commit Chinese text -> triggers once after 200ms debounce
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(mentionInput, "中文");
      mentionInput.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
    });
    act(() => {
      vi.advanceTimersByTime(220);
    });
    await flushMicrotasks();
    expect(mentionQueries).toHaveLength(1);
    expect(decodeURIComponent(mentionQueries[0])).toContain("term=中文");
  });
});

describe("Cross-component desktop debounce, memoization & IME audit regressions", () => {
  it("debounces InTopicFindBar DOM highlighting, guards IME, and clears immediately when emptied", () => {
    vi.useFakeTimers();
    const contentRoot = document.createElement("div");
    contentRoot.innerHTML = `<div class="lindo-cooked"><p>Claude Code performance test with claude debounce</p></div>`;
    document.body.appendChild(contentRoot);
    const ref = { current: contentRoot };

    try {
      const el = mount(
        React.createElement(InTopicFindBar, {
          containerRef: ref,
          onClose: vi.fn(),
        })
      );
      const input = el.querySelector("input")!;

      // Rapid keystrokes must not highlight synchronously before 160ms
      for (const q of ["c", "cl", "cla", "clau", "claude"]) {
        act(() => {
          setControlValue(input, q);
        });
        act(() => {
          vi.advanceTimersByTime(40);
        });
      }
      expect(contentRoot.querySelectorAll("mark.lindo-find-hit")).toHaveLength(0);

      // After 160ms settle, matches highlight once
      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(contentRoot.querySelectorAll("mark.lindo-find-hit")).toHaveLength(2);

      // Clearing to empty removes marks immediately (0ms)
      act(() => {
        setControlValue(input, "");
      });
      expect(contentRoot.querySelectorAll("mark.lindo-find-hit")).toHaveLength(0);

      // Active IME composition must not trigger mid-pinyin DOM tree walks even past 160ms
      act(() => {
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        setControlValue(input, "cl");
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(contentRoot.querySelectorAll("mark.lindo-find-hit")).toHaveLength(0);

      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "claude");
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "claude" }));
      });
      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(contentRoot.querySelectorAll("mark.lindo-find-hit")).toHaveLength(2);
    } finally {
      contentRoot.remove();
    }
  });

  it("memoizes MessagesView PM preview so typing recipient/title does not re-parse Markdown", async () => {
    invokeMock.mockResolvedValue(jsonResponse({ topic_list: { topics: [] }, notifications: [] }));
    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");
    const prepareSpy = vi.spyOn(cookedMod, "prepareCookedHtml");

    const el = mount(
      React.createElement(MessagesView, {
        isAuthorized: true,
        currentUser: {
          userId: 1,
          username: "alice",
          displayName: "Alice",
          avatarTemplate: "",
          trustLevel: 3,
        },
        selectedTopicId: null,
        pmRefreshNonce: 0,
        lastVerifiedAtMs: null,
        onOpenAuth: vi.fn(),
        onOpenNotificationTopic: vi.fn(),
        onOpenChat: vi.fn(),
        onUnreadCleared: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    // Switch to 私信 -> 写私信
    const pmTab = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "私信")!;
    act(() => pmTab.click());
    await flushMicrotasks();
    const composeBtn = el.querySelector<HTMLButtonElement>('button[aria-label="写私信"]')!;
    act(() => composeBtn.click());

    const bodyTa = el.querySelector("textarea")!;
    act(() => {
      setControlValue(bodyTa, "**私信正文** `code`");
    });
    expect(renderSpy).not.toHaveBeenCalled();

    // Switch to 预览 -> parses once
    const previewBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "预览")!;
    act(() => previewBtn.click());
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(prepareSpy).toHaveBeenCalledTimes(1);

    // Editing recipient & title while preview is open must NOT re-run Markdown/DOMPurify
    const recipientInput = el.querySelector<HTMLInputElement>('input[placeholder*="接收人"]')!;
    const titleInput = el.querySelector<HTMLInputElement>('input[placeholder*="私信主题"]')!;
    act(() => {
      setControlValue(recipientInput, "bob");
      setControlValue(recipientInput, "bob,charlie");
      setControlValue(titleInput, "测试标题1");
      setControlValue(titleInput, "测试标题123");
    });
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(prepareSpy).toHaveBeenCalledTimes(1);
  });

  it("guards SiteEmojiPicker against IME pinyin flash-empty while preserving instant committed filtering", () => {
    const items: CustomEmojiItem[] = [
      { name: "bili_057", url: "/bili.png", group: "B站" },
      { name: "lark_016", url: "/lark.png", group: "飞书" },
    ];
    const el = mount(
      React.createElement(SiteEmojiPicker, {
        items,
        onSelect: vi.fn(),
      })
    );
    const input = el.querySelector<HTMLInputElement>('input[aria-label="搜索站内表情"]')!;

    // Mid-composition pinyin must not flash "未找到匹配的站内表情"
    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setControlValue(input, "feishu_pinyin");
    });
    expect(el.textContent).not.toContain("未找到匹配的站内表情");
    expect(el.querySelector('button[title=":lark_016:"]')).toBeTruthy();

    // Committing "飞书" filters cleanly
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "飞书");
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "飞书" }));
    });
    expect(el.querySelector('button[title=":lark_016:"]')).toBeTruthy();
    expect(el.querySelector('button[title=":bili_057:"]')).toBeNull();
  });

  it("coalesces bursty diagnostics log events in ProfileSettingsView instead of firing IPC per log entry", async () => {
    vi.useFakeTimers();
    let diagSnapCalls = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_diag_runtime_snapshot") {
        diagSnapCalls += 1;
        return {
          os: "macos",
          arch: "aarch64",
          originReady: true,
          verifying: false,
          bootstrapChallenged: false,
          cfAttentionNotified: false,
          hasCookieT: true,
          hasForumSession: true,
          hasCfClearance: true,
          savedAccountsCount: 1,
          rateLimitRemainMs: 0,
          fgChallengeRemainMs: 0,
          bgChallengeRemainMs: 0,
          mediaCooldownRemainMs: 0,
          challenge429Streak: 0,
          mediaCacheEntries: 0,
          mediaCacheBytes: 0,
          nativeDiagRing: [],
        };
      }
      return {};
    });

    const el = mount(
      React.createElement(ProfileSettingsView, {
        isAuthorized: true,
        isDark: true,
        currentUser: {
          userId: 1,
          username: "alice",
          displayName: "Alice",
          avatarTemplate: "",
          trustLevel: 3,
        },
        savedAccounts: [],
        preferences: {
          themeOption: "gold",
          appearance: "dark",
          fontScale: 1,
          compactFeed: false,
          defaultSearchExpanded: false,
          splitFraction: 0.42,
          enableAnimations: true,
        },
        drafts: {},
        readFloors: {},
        knownTopics: [],
        checkingUpdate: false,
        checkingBetaUpdate: false,
        onUpdatePreferences: vi.fn(),
        onToggleDark: vi.fn(),
        onRequestLogin: vi.fn(),
        onOpenAuthSheet: vi.fn(),
        onOpenQrLoginSheet: vi.fn(),
        onRequestGuestLogin: vi.fn(),
        onOpenInAppUrl: vi.fn(),
        onRequestLogout: vi.fn(),
        onOpenTopicById: vi.fn(),
        onResumeComposerDraft: vi.fn(),
        onInspectUser: vi.fn(),
        onInspectBadge: vi.fn(),
        onHistoryCleared: vi.fn(),
        onDraftsChanged: vi.fn(),
        onProfileUpdated: vi.fn(),
        onCheckUpdate: vi.fn(),
        onConfirmBetaUpdate: vi.fn(),
        onOpenMessages: vi.fn(),
        lastVerifiedAtMs: null,
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    // Open 诊断日志与导出
    const diagBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("诊断日志与导出")
    )!;
    act(() => diagBtn.click());
    await flushMicrotasks();
    const initialCalls = diagSnapCalls;
    expect(initialCalls).toBe(1);

    // Emit a burst of 12 distinct log entries synchronously
    act(() => {
      for (let i = 0; i < 12; i += 1) {
        diagLog("INFO", "NETWORK", "Burst", `GET /t/${100 + i}.json -> HTTP 200`);
      }
    });

    // Must NOT fire 12 synchronous IPC snapshots
    expect(diagSnapCalls).toBe(initialCalls);

    // After 180ms throttle window, coalesces into a single snapshot refresh
    act(() => {
      vi.advanceTimersByTime(200);
    });
    await flushMicrotasks();
    expect(diagSnapCalls).toBe(initialCalls + 1);
  });
});
