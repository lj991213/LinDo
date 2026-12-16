// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryMeta, TopicDetailModel, TopicSummary } from "../lib/types";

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

const mermaidRenderMock = vi.fn(async (_id: string, source: string) => ({
  svg: `<svg viewBox="0 0 200 100" data-src="${source.replace(/"/g, "&quot;")}"><g>${source}</g></svg>`,
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: (id: string, source: string) => mermaidRenderMock(id, source),
  },
}));

import * as markdownPreviewMod from "../lib/markdownPreview";
import * as cookedMod from "../lib/cooked";
import * as forumMediaMod from "../lib/forumMedia";
import { renderMermaidBlock } from "../lib/richMathMermaid";
import {
  COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS,
  COMPOSER_PREVIEW_DEBOUNCE_MS,
  ComposerModal,
  computeComposerPreviewDebounceMs,
  countTrimmedCodePoints,
  detectInlineComposerTrigger,
  reconcileCookedPreviewChildren,
  remainingTrimmedCodePoints,
} from "../components/ComposerModal";
import { TopicReaderPane } from "../components/TopicReaderPane";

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
  if (el instanceof HTMLTextAreaElement) {
    el.setSelectionRange(value.length, value.length);
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(jsonResponse({ draft: null, draft_sequence: 0, results: [] }));
  localStorage.clear();
  forumMediaMod.clearForumMediaBlobCache();
  forumMediaMod.clearUploadShortUrlCache();
  markdownPreviewMod.clearMarkdownPreviewInlineCache();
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

describe("ComposerModal performance guards", () => {
  it("skips preview parsing in SOURCE mode and coalesces 20 rapid SPLIT keystrokes into 1 preview render", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SOURCE");

    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");
    const prepareSpy = vi.spyOn(cookedMod, "prepareCookedHtml");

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
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await flushMicrotasks();

    const textarea = el.querySelector("textarea")!;
    let content = "";
    for (let i = 1; i <= 20; i += 1) {
      content += `字${i}`;
      act(() => {
        setControlValue(textarea, content);
      });
      act(() => {
        vi.advanceTimersByTime(40);
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    // Zero preview parsing while preview pane is closed in SOURCE mode
    expect(renderSpy).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();

    // Switch to SPLIT -> immediate initial render (1 call)
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="分栏"]')!.click();
    });
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(prepareSpy).toHaveBeenCalledTimes(1);

    const baseRender = renderSpy.mock.calls.length;
    const basePrepare = prepareSpy.mock.calls.length;

    // 20 rapid keystrokes in SPLIT mode (40ms apart) -> 0 preview renders during burst
    const splitTa = el.querySelector("textarea")!;
    for (let i = 1; i <= 20; i += 1) {
      content += String.fromCharCode(96 + ((i - 1) % 26) + 1);
      act(() => {
        setControlValue(splitTa, content);
      });
      act(() => {
        vi.advanceTimersByTime(40);
      });
    }
    expect(renderSpy.mock.calls.length).toBe(baseRender);
    expect(prepareSpy.mock.calls.length).toBe(basePrepare);

    // Settles cleanly into 1 single preview render after debounce
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });
    expect(renderSpy.mock.calls.length).toBe(baseRender + 1);
    expect(prepareSpy.mock.calls.length).toBe(basePrepare + 1);
  });

  it("scales preview debounce adaptively for long documents without slowing short posts", async () => {
    expect(computeComposerPreviewDebounceMs(120)).toBe(COMPOSER_PREVIEW_DEBOUNCE_MS);
    expect(computeComposerPreviewDebounceMs(2_500)).toBe(COMPOSER_PREVIEW_DEBOUNCE_MS);
    expect(computeComposerPreviewDebounceMs(5_000)).toBeGreaterThan(COMPOSER_PREVIEW_DEBOUNCE_MS);
    expect(computeComposerPreviewDebounceMs(15_000)).toBeGreaterThan(
      computeComposerPreviewDebounceMs(5_000)
    );

    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SPLIT");
    const longInitial = "这是一段用于测试长文自适应防抖的段落内容。\n\n".repeat(450);
    expect(longInitial.length).toBeGreaterThan(10_000);

    const renderSpy = vi.spyOn(markdownPreviewMod, "renderDiscourseMarkdownPreview");
    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC", initialRaw: longInitial },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await flushMicrotasks();
    const baseRender = renderSpy.mock.calls.length;

    const textarea = el.querySelector("textarea")!;
    act(() => {
      setControlValue(textarea, `${longInitial}新增结尾`);
    });
    // Still debounced at 240ms because doc > 10KB uses adaptive 440ms window
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });
    expect(renderSpy.mock.calls.length).toBe(baseRender);

    // Renders once after full adaptive window elapses
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        computeComposerPreviewDebounceMs(longInitial.length) - COMPOSER_PREVIEW_DEBOUNCE_MS + 10
      );
    });
    expect(renderSpy.mock.calls.length).toBe(baseRender + 1);
  });

  it("reconciles split preview DOM incrementally so untouched paragraphs, images, and code blocks keep node identity", async () => {
    // Unit check for prefix + suffix preservation even when inserting in the middle
    const box = document.createElement("div");
    reconcileCookedPreviewChildren(
      box,
      '<p>第一段</p><pre><code class="lang-ts">const a = 1;</code></pre><p>末段</p>'
    );
    const firstP = box.children[0];
    const codePre = box.children[1] as HTMLElement;
    const lastP = box.children[2];
    // Simulate post-render syntax highlighting mutating codePre's DOM
    codePre.dataset.lindoHljs = "1";
    codePre.querySelector("code")!.innerHTML = '<span class="hljs-keyword">const</span> a = 1;';

    // Insert a brand-new paragraph between firstP and codePre -> BOTH firstP, codePre, and lastP stay mounted!
    reconcileCookedPreviewChildren(
      box,
      '<p>第一段</p><p>中间插入</p><pre><code class="lang-ts">const a = 1;</code></pre><p>末段</p>'
    );
    expect(box.children.length).toBe(4);
    expect(box.children[0]).toBe(firstP);
    expect(box.children[1].textContent).toBe("中间插入");
    expect(box.children[2]).toBe(codePre);
    expect((box.children[2] as HTMLElement).dataset.lindoHljs).toBe("1");
    expect(box.children[3]).toBe(lastP);

    // Integration check inside ComposerModal SPLIT mode
    vi.useFakeTimers();
    localStorage.setItem("lindo_composer_view_mode", "SPLIT");
    const initial =
      "第一段不变\n\n![img](https://cdn3.ldstatic.com/original/4X/demo.png)\n\n末段初始";
    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC", initialRaw: initial },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await flushMicrotasks();

    const cooked = el.querySelector<HTMLDivElement>(".lindo-cooked")!;
    const stablePara = cooked.children[0];
    const stableImg = cooked.querySelector("img")!;
    expect(stablePara.textContent).toContain("第一段不变");
    expect(stableImg).toBeTruthy();

    const textarea = el.querySelector("textarea")!;
    act(() => {
      setControlValue(
        textarea,
        "第一段不变\n\n![img](https://cdn3.ldstatic.com/original/4X/demo.png)\n\n末段已修改"
      );
    });
    act(() => {
      vi.advanceTimersByTime(COMPOSER_PREVIEW_DEBOUNCE_MS);
    });

    // Untouched paragraph & image DOM nodes must NOT be destroyed/recreated
    expect(cooked.children[0]).toBe(stablePara);
    expect(cooked.querySelector("img")).toBe(stableImg);
    expect(cooked.textContent).toContain("末段已修改");
  });

  it("preserves Mermaid-replaced div.lindo-mermaid-card and intermediate siblings when editing later paragraphs, while updating when Mermaid source changes", async () => {
    mermaidRenderMock.mockClear();

    const makeDocHtml = (mermaidSrc: string, tailText: string) =>
      cookedMod.prepareCookedHtml(
        markdownPreviewMod.renderDiscourseMarkdownPreview(
          `前置段落\n\n\`\`\`mermaid\n${mermaidSrc}\n\`\`\`\n\n中间稳定段落\n\n${tailText}`
        )
      );

    const container = document.createElement("div");
    container.className = "lindo-cooked";
    document.body.appendChild(container);
    try {
      reconcileCookedPreviewChildren(container, makeDocHtml("graph TD; A-->B;", "尾部初始"));
      const preEl = container.querySelector<HTMLElement>("pre")!;
      const middlePara = container.children[2];
      expect(preEl).toBeTruthy();
      expect(middlePara.textContent).toBe("中间稳定段落");

      // Render Mermaid -> calls preEl.replaceWith(div.lindo-mermaid-card)
      await renderMermaidBlock(preEl);
      expect(mermaidRenderMock).toHaveBeenCalledTimes(1);

      const mermaidCard = container.querySelector<HTMLDivElement>(".lindo-mermaid-card")!;
      expect(mermaidCard).toBeTruthy();
      expect(mermaidCard.dataset.lindoMermaid).toBe("1");
      expect(container.children[1]).toBe(mermaidCard);

      // Edit only the trailing paragraph -> Mermaid wrapper AND middle paragraph stay strictly mounted (===)
      reconcileCookedPreviewChildren(container, makeDocHtml("graph TD; A-->B;", "尾部已编辑"));
      expect(container.children[1]).toBe(mermaidCard);
      expect(container.children[2]).toBe(middlePara);
      expect(container.children[3].textContent).toBe("尾部已编辑");

      // Edit the Mermaid diagram source itself -> wrapper IS replaced with the updated <pre> block while middle/tail siblings stay intact!
      reconcileCookedPreviewChildren(container, makeDocHtml("graph TD; A-->C;", "尾部已编辑"));
      expect(container.children[1]).not.toBe(mermaidCard);
      expect(container.children[1].tagName).toBe("PRE");
      expect(container.children[1].textContent).toContain("A-->C;");
      expect(container.children[2]).toBe(middlePara);
    } finally {
      container.remove();
    }
  });

  it("coalesces rapid local draft saves, pauses during IME composition, and flushes once cleanly on blur without duplicate writes", async () => {
    vi.useFakeTimers();
    const savedDrafts: any[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "save_local_draft") {
        savedDrafts.push(args.draft);
        return {};
      }
      return jsonResponse({ draft: null, draft_sequence: 0, results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "REPLY", topicId: 88 },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await flushMicrotasks();

    const textarea = el.querySelector("textarea")!;

    // 1. 20 rapid keystrokes -> 0 saves mid-burst, exactly 1 save after debounce
    let draft = "";
    for (let i = 1; i <= 20; i += 1) {
      draft += `a`;
      act(() => {
        setControlValue(textarea, draft);
      });
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }
    expect(savedDrafts).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS);
    });
    await flushMicrotasks();
    expect(savedDrafts).toHaveLength(1);
    expect(savedDrafts[0].raw).toBe(draft);

    // 2. Active IME composition pauses disk writes and never loses committed text
    act(() => {
      textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setControlValue(textarea, `${draft} nihao`);
    });
    act(() => {
      vi.advanceTimersByTime(COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS + 300);
    });
    await flushMicrotasks();
    expect(savedDrafts).toHaveLength(1);

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, `${draft} 你好世界`);
      textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好世界" }));
    });
    expect(textarea.value).toBe(`${draft} 你好世界`);

    // 3. Blur flushes immediately before debounce expires, and subsequent debounce tick does NOT double-write
    act(() => {
      textarea.focus();
      textarea.blur();
    });
    await flushMicrotasks();
    expect(savedDrafts).toHaveLength(2);
    expect(savedDrafts[1].raw).toBe(`${draft} 你好世界`);

    act(() => {
      vi.advanceTimersByTime(COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS + 200);
    });
    await flushMicrotasks();
    expect(savedDrafts).toHaveLength(2);
  });

  it("avoids per-keystroke window keydown listener churn and removes full-screen modal backdrop-blur", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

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

    // Full-screen modal backdrop must not use backdrop-blur (GPU readback lag on every caret blink/keystroke)
    const overlay = el.firstElementChild as HTMLElement;
    expect(overlay.className).not.toContain("backdrop-blur");

    const baseKeydownAdds = addSpy.mock.calls.filter(([type]) => type === "keydown").length;
    const baseKeydownRemoves = removeSpy.mock.calls.filter(([type]) => type === "keydown").length;

    const textarea = el.querySelector("textarea")!;
    for (let i = 1; i <= 20; i += 1) {
      act(() => {
        setControlValue(textarea, "测试性能".repeat(i));
      });
    }

    const afterKeydownAdds = addSpy.mock.calls.filter(([type]) => type === "keydown").length;
    const afterKeydownRemoves = removeSpy.mock.calls.filter(([type]) => type === "keydown").length;
    expect(afterKeydownAdds).toBe(baseKeydownAdds);
    expect(afterKeydownRemoves).toBe(baseKeydownRemoves);
  });

  it("detects @mention and :emoji: triggers in O(1) bounded window on 120KB+ documents and counts code points accurately", () => {
    const hugePrefix = "这是一段不含触发符号的超长中文文档内容，用来模拟大型技术长帖。".repeat(4_000);
    expect(hugePrefix.length).toBeGreaterThan(110_000);

    // Trigger at end of 120KB doc
    const withMention = `${hugePrefix} 请问@alice`;
    expect(detectInlineComposerTrigger(withMention, withMention.length)).toEqual({
      kind: "MENTION",
      query: "alice",
      startIdx: withMention.length - 6,
      endIdx: withMention.length,
    });

    // Bare '@' at start of document
    expect(detectInlineComposerTrigger("@", 1)).toEqual({
      kind: "MENTION",
      query: "",
      startIdx: 0,
      endIdx: 1,
    });

    // Email address & URL must NOT trigger
    const withEmail = `${hugePrefix} contact foo@bar.com`;
    expect(detectInlineComposerTrigger(withEmail, withEmail.length)).toBeNull();
    const withUrl = `${hugePrefix} https://linux.do/t/123`;
    expect(detectInlineComposerTrigger(withUrl, withUrl.length)).toBeNull();

    // Emoji trigger near cursor in huge doc
    const withEmoji = `${hugePrefix} :rock`;
    expect(detectInlineComposerTrigger(withEmoji, withEmoji.length)).toEqual({
      kind: "EMOJI",
      query: "rock",
      startIdx: withEmoji.length - 5,
      endIdx: withEmoji.length,
    });

    // No trigger char -> fast O(1) short-circuit even across 1,000 calls on a 120KB doc
    const startMs = performance.now();
    for (let i = 0; i < 1_000; i += 1) {
      expect(detectInlineComposerTrigger(hugePrefix, hugePrefix.length - i)).toBeNull();
    }
    expect(performance.now() - startMs).toBeLessThan(200);

    // Zero-allocation code-point counters match Array.from(s.trim()).length (including surrogate emoji)
    const samples = ["", "   \n\t ", "你好", "  🚀👍abc  ", "a".repeat(20)];
    for (const sample of samples) {
      expect(countTrimmedCodePoints(sample)).toBe(Array.from(sample.trim()).length);
      expect(remainingTrimmedCodePoints(sample, 5)).toBe(Math.max(0, 5 - Array.from(sample.trim()).length));
    }
  });

  it("preserves exact Markdown preview output with inline caching and custom emoji invalidation", () => {
    const md = [
      "# 标题",
      "",
      "普通段落 __*加粗斜体*__ 和 ~~*删除斜体*~~ 与 :rocket: 和 @neo",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "> [!tip]+ 提示标题",
      "> 内容行",
    ].join("\n");

    const first = markdownPreviewMod.renderDiscourseMarkdownPreview(md);
    const second = markdownPreviewMod.renderDiscourseMarkdownPreview(md);
    expect(second).toBe(first);
    expect(first).toContain("<strong><em>加粗斜体</em></strong>");
    expect(first).toContain("<del><em>删除斜体</em></del>");
    expect(first).toContain("🚀");
    expect(first).toContain('class="mention"');
    expect(first).toContain('class="lang-ts"');
    expect(first).toContain("lindo-callout-tip");

    // Registering a new custom emoji invalidates inline cache immediately
    const customMd = "测试 :custom_perf_emoji:";
    expect(markdownPreviewMod.renderDiscourseMarkdownPreview(customMd)).toContain(":custom_perf_emoji:");
    markdownPreviewMod.registerCustomSiteEmojis([
      { name: "custom_perf_emoji", url: "https://cdn3.ldstatic.com/emoji/custom_perf.png" },
    ]);
    expect(markdownPreviewMod.renderDiscourseMarkdownPreview(customMd)).toContain(
      'src="https://cdn3.ldstatic.com/emoji/custom_perf.png"'
    );
  });

  it("isolates TopicReaderPane inline Boost typing so post floor DOM is not torn down on keystrokes", async () => {
    const summary: TopicSummary = {
      id: 9001,
      title: "性能测试话题",
      slug: "perf-topic",
      categoryId: 4,
      categoryName: "开发调优",
      categoryColorHex: "10B981",
      tags: [],
      postsCount: 2,
      replyCount: 1,
      highestPostNumber: 2,
      unreadPosts: 0,
      unseen: false,
      views: 100,
      likeCount: 5,
      createdAt: "2026-12-10T10:00:00Z",
      lastPostedAt: "2026-12-10T11:00:00Z",
      pinned: false,
      closed: false,
      archived: false,
      bookmarked: false,
      originalPoster: {
        userId: 1,
        username: "op_user",
        name: "楼主",
        avatarTemplate: "",
      },
    };
    const detail: TopicDetailModel = {
      id: 9001,
      title: "性能测试话题",
      categoryId: 4,
      categoryName: "开发调优",
      categoryColorHex: "10B981",
      tags: [],
      postsCount: 2,
      highestPostNumber: 2,
      views: 100,
      likeCount: 5,
      closed: false,
      archived: false,
      bookmarked: false,
      notificationLevel: 1,
      hasSummary: false,
      opUsername: "op_user",
      opDisplayName: "楼主",
      streamIds: [101, 102],
      posts: [
        {
          id: 101,
          topicId: 9001,
          postNumber: 1,
          username: "op_user",
          displayName: "楼主",
          avatarTemplate: "",
          trustLevel: 2,
          isModerator: false,
          isAdmin: false,
          createdAt: "2026-12-10T10:00:00Z",
          cookedHtml: "<p>主贴内容</p>",
          likeCount: 1,
          liked: false,
          bookmarked: false,
          canEdit: false,
          canDelete: false,
          canBoost: true,
          hasCanBoostField: true,
          boosts: [],
          hasBoostsField: true,
          reactions: [],
          polls: [],
          replyCount: 0,
          acceptedAnswer: false,
          canAcceptAnswer: false,
        },
        {
          id: 102,
          topicId: 9001,
          postNumber: 2,
          username: "bob",
          displayName: "Bob",
          avatarTemplate: "",
          trustLevel: 2,
          isModerator: false,
          isAdmin: false,
          createdAt: "2026-12-10T10:05:00Z",
          cookedHtml: "<p>二楼内容</p>",
          likeCount: 0,
          liked: false,
          bookmarked: false,
          canEdit: false,
          canDelete: false,
          canBoost: true,
          hasCanBoostField: true,
          boosts: [],
          hasBoostsField: true,
          reactions: [],
          polls: [],
          replyCount: 0,
          acceptedAnswer: false,
          canAcceptAnswer: false,
        },
      ],
    };

    const el = mount(
      React.createElement(TopicReaderPane, {
        summary,
        detail,
        isLoading: false,
        errorMessage: null,
        targetFloor: null,
        targetJumpNonce: 0,
        onlyOpFilter: false,
        isAuthorized: true,
        currentUser: {
          userId: 99,
          username: "me_tester",
          displayName: "我",
          avatarTemplate: "",
          trustLevel: 3,
        },
        onRefresh: vi.fn().mockResolvedValue(undefined),
        onToggleOnlyOp: vi.fn(),
        onAppendPosts: vi.fn(),
        onUpdateDetail: vi.fn(),
        onRemovePost: vi.fn(),
        onOpenComposer: vi.fn(),
        onInspectUser: vi.fn(),
        onOpenImageLightbox: vi.fn(),
        onNavigateTopicLink: vi.fn(),
        onRequestGuestLogin: vi.fn(),
        onTriggerVerify: vi.fn(),
        showBackButton: false,
        onBack: vi.fn(),
        onFloorSeen: vi.fn(),
      })
    );
    await flushMicrotasks();

    const floor1Node = el.querySelector('[data-floor="1"]')!;
    const floor2Node = el.querySelector('[data-floor="2"]')!;
    expect(floor1Node).toBeTruthy();
    expect(floor2Node).toBeTruthy();

    // Open inline Boost composer on floor #1
    const boostBtn = floor1Node.querySelector<HTMLButtonElement>('button[title="发短评"]')!;
    act(() => boostBtn.click());

    const boostInput = el.querySelector<HTMLInputElement>('input[placeholder="说点什么…"]')!;
    expect(boostInput).toBeTruthy();

    // Spy on extractPostReplyPreview or cooked prepare: typing 15 chars in Boost must NOT re-render TopicReaderPane floors
    const cookedSpy = vi.spyOn(cookedMod, "prepareCookedHtmlCached");
    for (let i = 1; i <= 15; i += 1) {
      act(() => {
        setControlValue(boostInput, "赞".repeat(i));
      });
    }
    expect(boostInput.value).toBe("赞".repeat(15));
    expect(cookedSpy).not.toHaveBeenCalled();
    expect(el.querySelector('[data-floor="1"]')).toBe(floor1Node);
    expect(el.querySelector('[data-floor="2"]')).toBe(floor2Node);
  });

  it("toggles html.lindo-composer-open to suspend background blurs/animations, isolates textarea paint, and avoids React re-renders mid-IME composition", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/app.css"), "utf8");
    expect(css).toContain("html.lindo-composer-open .lindo-avatar-anim");
    expect(css).toContain("html.lindo-composer-open .lindo-avatar-halo");
    expect(css).toContain("html.lindo-composer-open .lindo-feed-header");
    expect(css).toContain("-webkit-backdrop-filter: none !important;");

    expect(document.documentElement.classList.contains("lindo-composer-open")).toBe(false);
    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "REPLY", topicId: 42 },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flushMicrotasks();

    expect(document.documentElement.classList.contains("lindo-composer-open")).toBe(true);
    const textarea = el.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.style.contain).toBe("layout style paint");
    expect(textarea.style.transform).toMatch(/translateZ\(0(px)?\)/);

    // Mid-IME composition updates must keep DOM value responsive without triggering footer char-count re-renders until compositionend
    act(() => {
      textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setControlValue(textarea, "nihao");
      setControlValue(textarea, "nihaoshijie");
    });
    expect(textarea.value).toBe("nihaoshijie");
    expect(el.textContent).toContain("0 字");

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "你好世界");
      textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好世界" }));
    });
    expect(textarea.value).toBe("你好世界");
    expect(el.textContent).toContain("4 字");

    unmount();
    expect(document.documentElement.classList.contains("lindo-composer-open")).toBe(false);
  });
});
