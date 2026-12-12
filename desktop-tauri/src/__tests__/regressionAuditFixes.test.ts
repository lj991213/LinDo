/**
 * @vitest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostItemModel, TopicDetailModel, TopicSummary } from "../lib/types";
import { UiVisualModeContext, resolveUiVisualMode } from "../lib/uiVisualMode";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    isMaximized: vi.fn(async () => false),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    onResized: vi.fn(async () => () => {}),
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../lib/forumMedia", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/forumMedia")>();
  return {
    ...actual,
    observeCookedForumImages: () => () => {},
    useForumImageSrc: (url?: string | null) => url ?? "",
    resolveForumMediaUrl: async (url: string) => url,
  };
});
vi.mock("../lib/richDecorators", () => ({
  observeCookedRichContent: () => () => {},
}));

import { TopicReaderPane } from "../components/TopicReaderPane";
import { SideRail } from "../components/SideRail";
import { HomeFeedPane } from "../components/HomeFeedPane";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}

const SRC_ROOT = path.resolve(__dirname, "..");

const mountedRoots: Array<{ root: Root; el: HTMLDivElement }> = [];

function mountEl(node: React.ReactElement): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(node);
  });
  mountedRoots.push({ root, el });
  return el;
}

function makePost(id: number, postNumber: number, extra: Partial<PostItemModel> = {}): PostItemModel {
  return {
    id,
    topicId: extra.topicId ?? 9001,
    postNumber,
    username: extra.username ?? `user_${postNumber}`,
    displayName: extra.displayName ?? `User ${postNumber}`,
    trustLevel: 2,
    isModerator: false,
    isAdmin: false,
    avatarTemplate: "",
    createdAt: "2026-04-12T10:00:00Z",
    cookedHtml: extra.cookedHtml ?? `<p>Post body #${postNumber} selectable content</p>`,
    likeCount: 0,
    liked: false,
    canEdit: false,
    canDelete: false,
    bookmarked: false,
    acceptedAnswer: false,
    canAcceptAnswer: false,
    replyCount: 0,
    reactions: [],
    boosts: [],
    isDeletedTombstone: false,
    isSmallAction: false,
    polls: [],
    ...extra,
  };
}

function makeSummary(overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: 9001,
    title: "回归审计测试话题标题",
    slug: "regression-audit-test",
    postsCount: 20,
    highestPostNumber: 20,
    replyCount: 19,
    views: 500,
    likeCount: 10,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "2563EB",
    tags: ["ai", "desktop"],
    pinned: false,
    closed: false,
    archived: false,
    unreadPosts: 0,
    unseen: false,
    bookmarked: false,
    lastReadPostNumber: 1,
    lastPostedAt: "2026-04-12T10:00:00Z",
    createdAt: "2026-04-12T08:00:00Z",
    originalPoster: { userId: 1, username: "op_author", name: "OP Author", avatarTemplate: "" },
    ...overrides,
  };
}

function makeDetail(posts: PostItemModel[], overrides: Partial<TopicDetailModel> = {}): TopicDetailModel {
  return {
    id: 9001,
    title: "回归审计测试话题标题",
    postsCount: posts.length,
    highestPostNumber: posts.reduce((m, p) => Math.max(m, p.postNumber), 1),
    views: 500,
    likeCount: 10,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "2563EB",
    tags: ["ai", "desktop"],
    closed: false,
    archived: false,
    bookmarked: false,
    hasSummary: false,
    opUsername: "op_author",
    opDisplayName: "OP Author",
    opAvatarTemplate: "",
    posts,
    streamIds: posts.map((p) => p.id),
    lastReadPostNumber: 1,
    notificationLevel: 1,
    ...overrides,
  };
}

function baseReaderProps() {
  return {
    summary: makeSummary(),
    detail: makeDetail([makePost(1001, 1, { username: "op_author" }), makePost(1002, 2)]),
    isLoading: false,
    errorMessage: null,
    targetFloor: null as number | null,
    targetJumpNonce: 0,
    onlyOpFilter: false,
    summaryFilter: false,
    isAuthorized: true,
    currentUser: {
      userId: 99,
      username: "tester",
      displayName: "Tester",
      avatarTemplate: "",
      trustLevel: 3,
      unreadNotifications: 0,
      unreadHighPriorityNotifications: 0,
    },
    showBackButton: false,
    onBack: vi.fn(),
    onRefresh: vi.fn(async () => ({})),
    onToggleOnlyOp: vi.fn(),
    onAppendPosts: vi.fn(),
    onOpenComposer: vi.fn(),
    onInspectUser: vi.fn(),
    onOpenImageLightbox: vi.fn(),
    onNavigateTopicLink: vi.fn(),
    onRequestGuestLogin: vi.fn(),
    onTriggerVerify: vi.fn(),
    onFloorSeen: vi.fn(),
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ status: 200, body: "{}" });
  delete document.documentElement.dataset.platform;
});

afterEach(() => {
  vi.useRealTimers();
  while (mountedRoots.length > 0) {
    const { root, el } = mountedRoots.pop()!;
    act(() => root.unmount());
    el.remove();
  }
  document.querySelectorAll("[data-selection-quote-popover]").forEach((n) => n.remove());
  window.getSelection()?.removeAllRanges();
  delete document.documentElement.dataset.platform;
});

describe("Regression Audit Fixes (#153/#154)", () => {
  it("Finding #1 & #2: selectionQuote portals to document.body as single-line pill, rejects cross-header/cross-floor/boost selections, attributes inline replies accurately, and flips below sticky header", () => {
    vi.useFakeTimers();
    const replyPost = makePost(2081, 81, {
      username: "inline_alice",
      displayName: "Inline Alice",
      replyToPostNumber: 2,
      cookedHtml: "<p>Unique inline reply text for quoting</p>",
    });
    const post1 = makePost(1001, 1, {
      username: "op_author",
      cookedHtml: "<p>First floor body alpha</p>",
      boosts: [
        {
          id: 55,
          cooked: "<p>Boost comment text here</p>",
          username: "booster",
          avatarTemplate: "",
        },
      ],
    });
    const post2 = makePost(1002, 2, {
      username: "floor_two",
      replyCount: 1,
      cookedHtml: "<p>Second floor body beta</p>",
    });

    const props = baseReaderProps();
    const detail = makeDetail([post1, post2]);
    const container = mountEl(
      React.createElement(TopicReaderPane, {
        ...props,
        detail,
        targetInlineReply: {
          topicId: detail.id,
          parentPostId: post2.id,
          parentFloor: 2,
          replyPost,
          nonce: 1,
        },
      })
    );

    const mockSelection = (
      anchorNode: Node,
      focusNode: Node,
      commonAncestor: Node,
      text: string,
      rect: { left: number; top: number; bottom: number; width: number; height: number }
    ) => {
      const range = {
        commonAncestorContainer: commonAncestor,
        getBoundingClientRect: () => ({
          ...rect,
          right: rect.left + rect.width,
          x: rect.left,
          y: rect.top,
          toJSON: () => ({}),
        }),
      } as unknown as Range;
      vi.spyOn(window, "getSelection").mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode,
        focusNode,
        toString: () => text,
        getRangeAt: () => range,
        removeAllRanges: vi.fn(),
      } as unknown as Selection);
      act(() => {
        window.dispatchEvent(new Event("pointerup"));
        vi.advanceTimersByTime(100);
      });
    };

    const h1Text = container.querySelector("h1")!.firstChild!;
    const floor1P = container.querySelector('[data-floor="1"] .lindo-cooked[data-quote-post-id="1001"] p')!.firstChild!;
    const floor2P = container.querySelector('[data-floor="2"] .lindo-cooked[data-quote-post-id="1002"] p')!.firstChild!;
    const inlineP = container.querySelector('[data-inline-reply-id="2081"] .lindo-cooked[data-quote-post-id="2081"] p')!.firstChild!;

    // 1. Cross-header selection (h1 -> floor 1 body) MUST be rejected
    mockSelection(h1Text, floor1P, container, "标题和正文跨区选区", {
      left: 200,
      top: 180,
      bottom: 200,
      width: 140,
      height: 20,
    });
    expect(document.body.querySelector("[data-selection-quote-popover]")).toBeNull();

    // 2. Cross-floor selection (floor 1 -> floor 2) MUST be rejected
    mockSelection(floor1P, floor2P, container, "跨楼层选区文本", {
      left: 200,
      top: 260,
      bottom: 300,
      width: 140,
      height: 40,
    });
    expect(document.body.querySelector("[data-selection-quote-popover]")).toBeNull();

    // 3. Inline reply selection near sticky top header (rect.top = 60 -> preferredAbove = 18 < minVisibleTop = 64)
    //    MUST portal to document.body, stay single-line (whitespace-nowrap + w-max), flip below rect.bottom + 8,
    //    and quote inline_alice #81 (NOT floor_two #2)!
    mockSelection(inlineP, inlineP, inlineP.parentElement!, "Unique inline reply text", {
      left: 300,
      top: 60,
      bottom: 80,
      width: 160,
      height: 20,
    });

    const pill = document.body.querySelector<HTMLElement>("[data-selection-quote-popover]");
    expect(pill).not.toBeNull();
    // Portaled directly under document.body (outside TopicReaderPane container!)
    expect(pill!.parentElement).toBe(document.body);
    expect(container.contains(pill)).toBe(false);
    // Single-line pill CSS guards
    expect(pill!.className).toContain("whitespace-nowrap");
    expect(pill!.className).toContain("w-max");
    // Flipped below sticky header (rect.bottom + 8 = 88)
    expect(parseFloat(pill!.style.top)).toBeGreaterThanOrEqual(80);

    // Clicking the quote pill passes inline_alice & postNumber 81 to composer!
    const quoteBtn = pill!.querySelector("button")!;
    act(() => {
      quoteBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(props.onOpenComposer).toHaveBeenCalledOnce();
    const req = props.onOpenComposer.mock.calls[0][0];
    expect(req.replyToUsername).toBe("inline_alice");
    expect(req.replyToPostNumber).toBe(81);
    expect(req.replyQuote).toContain('inline_alice, post:81, topic:9001');
  });

  it("Finding #3: 末楼 works when streamIds.length < postCount (whispers/deleted), cancels active ResizeObserver from stale targetFloor, and updates visible floor badge", async () => {
    const resizeCallbacks: Array<() => void> = [];
    const disconnectSpy = vi.fn();
    const origResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnectSpy();
      }
    }
    (globalThis as Record<string, unknown>).ResizeObserver = MockResizeObserver;

    // 268 stream IDs < 272 postsCount (4 deleted/whisper posts)
    const streamIds = Array.from({ length: 268 }, (_, i) => 5001 + i);
    const initialPosts = [makePost(5001, 1, { username: "op_author" }), makePost(5059, 59)];
    const tailPostId = streamIds[streamIds.length - 1];
    const requestedUrls: URL[] = [];
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "site_request") return {};
      const url = new URL(args.url);
      requestedUrls.push(url);
      if (url.pathname.endsWith("/posts.json")) {
        return {
          status: 200,
          body: JSON.stringify({
            post_stream: {
              posts: [
                {
                  id: tailPostId,
                  post_number: 272,
                  username: "tail_user",
                  cooked: "<p>真正的末楼 #272</p>",
                },
              ],
            },
          }),
        };
      }
      return { status: 404, body: "{}" };
    });

    const scrolledFloors: string[] = [];
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      scrolledFloors.push(this.dataset.floor ?? "");
    };

    try {
      const base = baseReaderProps();
      const summary = makeSummary({ postsCount: 272, highestPostNumber: 272 });
      const initialDetail = makeDetail(initialPosts, {
        postsCount: 272,
        highestPostNumber: 272,
        streamIds,
      });

      function Harness() {
        const [posts, setPosts] = React.useState(initialDetail.posts);
        return React.createElement(TopicReaderPane, {
          ...base,
          summary,
          detail: { ...initialDetail, posts },
          targetFloor: 59,
          highlightTargetFloor: true,
          targetJumpNonce: 1,
          onAppendPosts: (incoming) =>
            setPosts((prev) => [...new Map([...prev, ...incoming].map((p) => [p.id, p])).values()]),
        });
      }

      const pane = mountEl(React.createElement(Harness));
      expect(scrolledFloors.at(-1)).toBe("59");
      const countBeforeLast = resizeCallbacks.length;
      expect(countBeforeLast).toBeGreaterThan(0);

      // Open floor navigator and click 末楼
      act(() => {
        pane.querySelector<HTMLButtonElement>('[title="楼层导航"]')!.click();
      });
      await act(async () => {
        const lastBtn = Array.from(pane.querySelectorAll("button")).find(
          (b) => b.textContent === "末楼"
        );
        lastBtn!.click();
      });

      // Must fetch /posts.json with streamIds.at(-1) even though streamIds.length (268) < postCount (272)
      expect(
        requestedUrls.some(
          (u) =>
            u.pathname.endsWith("/posts.json") &&
            u.searchParams.getAll("post_ids[]").includes(String(tailPostId))
        )
      ).toBe(true);
      // Must scroll to #272 and update badge immediately
      expect(scrolledFloors.at(-1)).toBe("272");
      expect(pane.querySelector('[title="楼层导航"]')?.textContent).toContain("272 / 272 楼");
      // Prior ResizeObserver from targetFloor=59 MUST have been disconnected!
      expect(disconnectSpy).toHaveBeenCalled();

      // Firing the stale ResizeObserver callback from floor #59 must NOT yank scroll back to #59!
      const lenAfterLast = scrolledFloors.length;
      act(() => {
        resizeCallbacks[0]?.();
      });
      expect(scrolledFloors).toHaveLength(lenAfterLast);
    } finally {
      (globalThis as Record<string, unknown>).ResizeObserver = origResizeObserver;
      if (origScrollIntoView) HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("Finding #4: inline reply can be collapsed via 收起回复 after post-reply jump and does not leak under onlyOpFilter", () => {
    const replyPost = makePost(1081, 81, {
      username: "other_user",
      displayName: "Other User",
      replyToPostNumber: 2,
      cookedHtml: "<p>Non-OP inline reply</p>",
    });
    const post1 = makePost(1001, 1, { username: "op_author" });
    const post2 = makePost(1002, 2, { username: "op_author", replyCount: 1 });
    const detail = makeDetail([post1, post2]);
    const base = baseReaderProps();
    const targetInlineReply = {
      topicId: detail.id,
      parentPostId: post2.id,
      parentFloor: 2,
      replyPost,
      nonce: 1,
    };

    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    mountedRoots.push({ root, el });

    act(() => {
      root.render(
        React.createElement(TopicReaderPane, {
          ...base,
          detail,
          targetInlineReply,
          onlyOpFilter: false,
        })
      );
    });

    // Inline reply is visible right after post-reply jump
    expect(el.querySelector('[data-inline-reply-id="1081"]')).not.toBeNull();

    // Clicking the reply toggle button ("1 条回复" with aria-expanded=true) MUST collapse it
    const toggleBtn = Array.from(el.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')).find(
      (b) => b.textContent?.includes("1 条回复")
    );
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn!.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      toggleBtn!.click();
    });
    expect(el.querySelector('[data-inline-reply-id="1081"]')).toBeNull();
    expect(toggleBtn!.getAttribute("aria-expanded")).toBe("false");

    // Re-expand and toggle onlyOpFilter=true -> non-OP inline reply must NOT leak even with stale targetInlineReply prop
    act(() => {
      toggleBtn!.click();
    });
    expect(el.querySelector('[data-inline-reply-id="1081"]')).not.toBeNull();

    act(() => {
      root.render(
        React.createElement(TopicReaderPane, {
          ...base,
          detail,
          targetInlineReply: { ...targetInlineReply, nonce: 2 },
          onlyOpFilter: true,
        })
      );
    });
    expect(el.querySelector('[data-inline-reply-id="1081"]')).toBeNull();
  });

  it("toggles local creation time on the current floor and inline reply without loading them again", () => {
    const parentTime = new Date(2026, 10, 10, 23, 59, 12).toISOString();
    const replyTime = new Date(2026, 10, 11, 1, 7, 45).toISOString();
    const detail = makeDetail([
      makePost(101, 1, { createdAt: parentTime, replyCount: 1 }),
      makePost(102, 2, { createdAt: replyTime, replyToPostNumber: 1, cookedHtml: "<p>日期测试</p>" }),
    ]);
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    mountedRoots.push({ root, el });
    const base = { ...baseReaderProps(), detail, expandFloorRepliesByDefault: true };
    const render = (showExactPostTime?: boolean) => act(() => {
      root.render(React.createElement(TopicReaderPane, { ...base, showExactPostTime }));
    });
    render();
    expect(el.textContent).not.toContain("2026/11/10 23:59");
    expect(el.textContent).not.toContain("2026/11/11 01:07");
    const calls = invokeMock.mock.calls.length;
    render(true);
    expect(el.querySelector('[data-floor="1"] time')?.textContent).toBe("2026/11/10 23:59");
    expect(el.querySelector('[data-floor="2"] time')?.textContent).toBe("2026/11/11 01:07");
    expect(el.querySelector('[data-inline-reply-id="102"] time')?.textContent).toBe("2026/11/11 01:07");
    for (const [selector, number] of [
      ['[data-floor="1"]', 1], ['[data-floor="2"]', 2], ['[data-inline-reply-id="102"]', 2],
    ] as const) {
      const time = el.querySelector(selector + " time")!;
      expect(time.parentElement?.textContent).toBe(`#${number} · ${time.textContent}`);
      expect(time.getAttribute("datetime")).toBe(number === 1 ? parentTime : replyTime);
    }
    expect(el.querySelector('[data-inline-reply-id="102"] time')?.closest("button")?.title).toBe("定位至 #2 楼");
    render(false);
    expect(el.textContent).not.toContain("2026/11/10 23:59");
    expect(el.textContent).not.toContain("2026/11/11 01:07");
    expect(invokeMock.mock.calls.length).toBe(calls);
  });

  it("collapses floor inline replies by default and honors expandFloorRepliesByDefault=true", () => {
    const post1 = makePost(2001, 1, { username: "alice", replyCount: 1 });
    const post2 = makePost(2002, 2, {
      username: "bob",
      replyToPostNumber: 1,
      cookedHtml: "<p>紧跟回复</p>",
    });
    const detail = makeDetail([post1, post2]);
    const base = baseReaderProps();

    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    mountedRoots.push({ root, el });

    // Default (expandFloorRepliesByDefault omitted -> false): collapsed by default
    act(() => {
      root.render(React.createElement(TopicReaderPane, { ...base, detail }));
    });
    const toggleBtn = () =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')).find((b) =>
        b.textContent?.includes("1 条回复")
      )!;
    expect(toggleBtn().getAttribute("aria-expanded")).toBe("false");
    expect(el.querySelector('[data-inline-reply-id="2002"]')).toBeNull();

    // Clicking manually expands inline reply
    act(() => {
      toggleBtn().click();
    });
    expect(toggleBtn().getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelector('[data-inline-reply-id="2002"]')).not.toBeNull();

    // Enabling expandFloorRepliesByDefault=true expands by default
    act(() => {
      root.render(
        React.createElement(TopicReaderPane, {
          ...base,
          detail,
          expandFloorRepliesByDefault: true,
        })
      );
    });
    expect(toggleBtn().getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelector('[data-inline-reply-id="2002"]')).not.toBeNull();
  });

  it("compacts adjacent reply quote cards by default, preserves non-adjacent quote cards, and restores full cards when toggled off", () => {
    const post1 = makePost(3001, 1, { username: "alice", cookedHtml: "<p>一楼原文</p>", replyCount: 2 });
    const post2 = makePost(3002, 2, {
      username: "bob",
      replyToPostNumber: 1,
      replyToUsername: "alice",
      cookedHtml: "<p>紧邻回复一楼</p>",
    });
    const post3 = makePost(3003, 3, {
      username: "carol",
      replyToPostNumber: 1,
      replyToUsername: "alice",
      cookedHtml: "<p>跨楼回复一楼</p>",
    });
    const detail = makeDetail([post1, post2, post3]);
    const base = baseReaderProps();

    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    mountedRoots.push({ root, el });

    // Default (compactAdjacentReplyQuote = true): #2 uses 1-line compact hint, #3 keeps full quote card
    act(() => {
      root.render(React.createElement(TopicReaderPane, { ...base, detail }));
    });
    const floor2 = el.querySelector('[data-floor="2"]')!;
    const floor3 = el.querySelector('[data-floor="3"]')!;
    expect(floor2.querySelector('[data-compact-reply-hint="1"]')).not.toBeNull();
    expect(floor2.querySelector('[data-full-reply-card="1"]')).toBeNull();
    expect(floor3.querySelector('[data-compact-reply-hint="1"]')).toBeNull();
    expect(floor3.querySelector('[data-full-reply-card="1"]')).not.toBeNull();

    // Toggled OFF (compactAdjacentReplyQuote = false): #2 restores full quote card
    act(() => {
      root.render(
        React.createElement(TopicReaderPane, {
          ...base,
          detail,
          compactAdjacentReplyQuote: false,
        })
      );
    });
    expect(floor2.querySelector('[data-compact-reply-hint="1"]')).toBeNull();
    expect(floor2.querySelector('[data-full-reply-card="1"]')).not.toBeNull();
  });

  it("Finding #5: SideRail raises rail to z-40, uses var(--card-surface) in lightweight mode, and clamps popover inside short viewports", () => {
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 640, configurable: true });
    try {
      const pane = mountEl(
        React.createElement(
          UiVisualModeContext.Provider,
          { value: resolveUiVisualMode("lightweight", false, true) },
          React.createElement(SideRail, {
            currentTab: "HOME",
            isDark: false,
            unreadCount: 0,
            isMacos: false,
            onSelectTab: vi.fn(),
            onPublishClick: vi.fn(),
            onToggleTheme: vi.fn(),
          })
        )
      );

      const aside = pane.querySelector("aside")!;
      expect(aside.className).toContain("z-40");

      // Search button on Windows/Linux shows Ctrl+K (Finding #8)
      const searchBtn = pane.querySelector<HTMLButtonElement>('button[title*="搜索"]');
      expect(searchBtn?.getAttribute("title")).toBe("搜索 (Ctrl+K)");

      // Mock anchor rect near bottom of a 640px window (top=420)
      const pinBtn = pane.querySelector<HTMLButtonElement>('[data-testid="siderail-pinned-btn"]')!;
      const anchorWrap = pinBtn.parentElement!;
      anchorWrap.getBoundingClientRect = () => ({
        top: 420,
        bottom: 456,
        left: 18,
        right: 54,
        width: 36,
        height: 36,
        x: 18,
        y: 420,
        toJSON: () => ({}),
      });

      act(() => {
        pinBtn.click();
      });

      const drawer = document.querySelector<HTMLElement>('[data-testid="siderail-pinned-popover"]')!;
      expect(drawer).not.toBeNull();
      // Portaled to document.body as left-list bottom half-screen drawer
      expect(drawer.parentElement).toBe(document.body);
      expect(drawer.getAttribute("data-drawer-mode")).toBe("left-half");
      // Must use defined token var(--card-surface), NOT undefined var(--surface)
      expect(drawer.style.backgroundColor).toBe("var(--card-surface)");
      // Half-screen height stays bounded inside viewport
      expect(drawer.style.height).toBe("52vh");
      expect(drawer.style.maxHeight).toBe("62vh");
    } finally {
      Object.defineProperty(window, "innerHeight", { value: origInnerHeight, configurable: true });
    }
  });

  it("Finding #6 & #8: HomeFeedPane tag filter skips remote search during CJK IME composition and uses Ctrl+ tooltips on Windows", async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.platform = "windows";
    const onSearchTags = vi.fn(async () => [{ name: "抽奖", count: 42 }]);

    const pane = mountEl(
      React.createElement(HomeFeedPane, {
        topics: [makeSummary()],
        categories: [],
        currentSort: "latest",
        topPeriod: "daily",
        selectedCategoryId: null,
        selectedTag: null,
        selectedTopicId: null,
        isAuthorized: true,
        currentUser: null,
        unreadNotificationCount: 0,
        pendingNewCount: 0,
        isLoading: false,
        isLoadingMore: false,
        hasMore: false,
        errorMessage: null,
        loadMoreError: null,
        isCompact: false,
        onSelectSort: vi.fn(),
        onSelectTopPeriod: vi.fn(),
        onSelectCategory: vi.fn(),
        onSelectTag: vi.fn(),
        onSearchTags,
        onSelectTopic: vi.fn(),
        onRefresh: vi.fn(),
        onLoadMore: vi.fn(),
        onToggleCompact: vi.fn(),
        onOpenAuth: vi.fn(),
        onTriggerVerify: vi.fn(),
        onOpenNotifications: vi.fn(),
        onApplyPendingNew: vi.fn(),
        readFloors: {},
        onToggleReaderCollapse: vi.fn(),
      })
    );

    // Non-macOS tooltips use Ctrl+ (ZERO hardcoded ⌘)
    expect(pane.querySelector('button[title="刷新列表 (Ctrl+R)"]')).not.toBeNull();
    expect(pane.querySelector('button[title*="Ctrl+→"]')).not.toBeNull();
    expect(pane.innerHTML).not.toContain("⌘");

    // Open tag filter drawer
    const tagChipBtn = pane.querySelector<HTMLButtonElement>('[data-testid="home-tag-filter-btn"]')!;
    act(() => {
      tagChipBtn.click();
    });

    const input = pane.querySelector<HTMLInputElement>('[data-testid="home-tag-filter-input"]')!;
    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

    // Start IME composition and type intermediate pinyin "chou" -> MUST NOT call onSearchTags!
    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setInputValue.call(input, "chou");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onSearchTags).not.toHaveBeenCalled();

    // Commit Chinese text "抽奖" -> remote search fires ONCE with "抽奖"
    act(() => {
      setInputValue.call(input, "抽奖");
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "抽奖" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });
    expect(onSearchTags).toHaveBeenCalledTimes(1);
    expect(onSearchTags).toHaveBeenCalledWith("抽奖");
  });

  it("Finding #1, #3, #7 & #8 source guards: App.tsx, ComposerModal.tsx, TopicReaderPane.tsx, and SecondaryScreens.tsx", () => {
    const appSrc = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
    const composerSrc = fs.readFileSync(path.join(SRC_ROOT, "components/ComposerModal.tsx"), "utf8");
    const readerSrc = fs.readFileSync(path.join(SRC_ROOT, "components/TopicReaderPane.tsx"), "utf8");
    const secondarySrc = fs.readFileSync(path.join(SRC_ROOT, "components/SecondaryScreens.tsx"), "utf8");

    // Finding #1: ComposerModal must NOT trap fixed ConfirmDialogs with `contain: "layout style"`
    expect(composerSrc).not.toContain('contain: "layout style"');
    // Finding #1: App.tsx split panes only apply transform/contain while lock*InnerWidth is active (style={undefined} when idle!)
    expect(appSrc).toMatch(/lockLeftInnerWidth\s*\?\s*\{[\s\S]*?transform:[\s\S]*?\}\s*:\s*undefined/);
    expect(appSrc).toMatch(/lockRightInnerWidth\s*\?\s*\{[\s\S]*?transform:[\s\S]*?\}\s*:\s*undefined/);
    // Finding #3: Live new-reply pill jumps with "nearest" mode
    expect(readerSrc).toContain('jumpToFloor(liveNotice.first, undefined, false, "nearest")');
    // Finding #7: FloatingRefreshButton resetKey includes selectedTag & Messages refresh preserves msgSummaryFilter
    expect(appSrc).toContain('${selectedTag ?? ""}');
    expect(appSrc).toContain("summary: msgSummaryFilter,");
    // Finding #8: SecondaryScreens & TopicReaderPane have no hardcoded macOS-only "(⌘" tooltips
    expect(secondarySrc).not.toContain('title={readerCollapsed ? "展开右侧阅读栏 (⌘←)"');
    expect(readerSrc).not.toContain('title="帖内查找 (⌘F)"');
  });
});
