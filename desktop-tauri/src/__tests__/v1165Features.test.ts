import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { HomeFeedPane } from "../components/HomeFeedPane";
import { ShortcutGuide } from "../components/ShortcutGuide";
import { TopicReaderPane } from "../components/TopicReaderPane";
import {
  buildCustomRangeTopSearchQuery,
  clearTopicDetailCache,
  fetchCustomRangeTopTopics,
  fetchTopicDetail,
  recordLocalTopicVisit,
} from "../lib/api";
import {
  computeMaxTopicId,
  countEffectivePendingTopics,
  createEmptyPendingFeedSnapshot,
  evaluatePendingFeedPoll,
  formatPendingFeedBannerText,
} from "../lib/pendingFeedState";
import {
  buildExportFilename,
  buildTopicMarkdownDocument,
  buildTopicPrintHtml,
  cookedHtmlToMarkdown,
  formatExportFloorRangeSummary,
  printTopicDocument,
  resolvePostsForTopicExport,
} from "../lib/topicExporter";
import type { PostItemModel, TopicDetailModel, TopicSummary, UserProfile } from "../lib/types";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => {
    root!.render(element);
  });
  return host;
}

async function flush(cycles = 4, ms = 20): Promise<void> {
  for (let i = 0; i < cycles; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }
}

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as any);
      }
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
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = function (optsOrX?: any, y?: number) {
      if (typeof optsOrX === "object" && optsOrX !== null) {
        if (typeof optsOrX.top === "number") this.scrollTop = optsOrX.top;
      } else if (typeof y === "number") {
        this.scrollTop = y;
      }
    };
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = function () {};
  }
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  document.getElementById("lindo-print-document")?.remove();
  document.getElementById("lindo-print-portal-style")?.remove();
  document.body.classList.remove("lindo-printing");
  localStorage.clear();
  clearMocks();
  clearTopicDetailCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const TEST_USER: UserProfile = {
  userId: 42,
  username: "lindo_dev",
  displayName: "Lindo Dev",
  avatarTemplate: "/user_avatar/linux.do/lindo_dev/{size}/1.png",
  trustLevel: 3,
};

function makeTopicSummary(id: number, title: string, extra: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id,
    title,
    slug: `topic-${id}`,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "0088CC",
    postsCount: 5,
    replyCount: 4,
    views: 128,
    likeCount: 16,
    highestPostNumber: 5,
    unreadPosts: 0,
    unseen: false,
    pinned: false,
    closed: false,
    archived: false,
    bookmarked: false,
    tags: ["rust", "tauri"],
    createdAt: "2026-03-01T08:00:00.000Z",
    lastPostedAt: "2026-03-02T10:30:00.000Z",
    originalPoster: {
      userId: 42,
      username: "lindo_dev",
      name: "Lindo Dev",
      avatarTemplate: "/user_avatar/linux.do/lindo_dev/{size}/1.png",
    },
    ...extra,
  };
}

function makePost(postNumber: number, extra: Partial<PostItemModel> = {}): PostItemModel {
  return {
    id: 1000 + postNumber,
    topicId: 9001,
    postNumber,
    userId: postNumber === 1 ? 42 : 100 + postNumber,
    username: postNumber === 1 ? "lindo_dev" : `user_${postNumber}`,
    displayName: postNumber === 1 ? "Lindo Dev" : `User ${postNumber}`,
    avatarTemplate: "",
    createdAt: "2026-03-01T08:00:00.000Z",
    cookedHtml: `<p>第 ${postNumber} 楼正文内容</p>`,
    replyCount: 0,
    likeCount: 2,
    liked: false,
    canLike: true,
    bookmarked: false,
    trustLevel: 2,
    isModerator: false,
    isAdmin: false,
    isRead: true,
    reactions: [],
    boosts: [],
    polls: [],
    currentUserReaction: null,
    canEdit: false,
    canDelete: false,
    acceptedAnswer: false,
    canAcceptAnswer: false,
    ...extra,
  };
}

function makeDetail(posts: PostItemModel[], extra: Partial<TopicDetailModel> = {}): TopicDetailModel {
  return {
    id: 9001,
    title: "Lindo v1.1.65 阅读与工作台升级说明",
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "0088CC",
    tags: ["lindo", "desktop"],
    views: 1024,
    likeCount: 88,
    postsCount: posts.length,
    streamIds: posts.map((p) => p.id),
    posts,
    closed: false,
    archived: false,
    bookmarked: false,
    bookmarkId: null,
    notificationLevel: 1,
    opUsername: "lindo_dev",
    hasSummary: false,
    highestPostNumber: posts[posts.length - 1]?.postNumber ?? 1,
    lastReadPostNumber: 1,
    ...extra,
  };
}

function baseReaderProps(overrides: Partial<React.ComponentProps<typeof TopicReaderPane>> = {}) {
  const posts = [makePost(1), makePost(2), makePost(3)];
  return {
    summary: makeTopicSummary(9001, "Lindo v1.1.65 阅读与工作台升级说明", {
      postsCount: posts.length,
      highestPostNumber: posts[posts.length - 1].postNumber,
    }),
    detail: makeDetail(posts),
    isLoading: false,
    errorMessage: null,
    targetFloor: null,
    targetJumpNonce: 0,
    onlyOpFilter: false,
    isAuthorized: true,
    currentUser: TEST_USER,
    showBackButton: false,
    onBack: vi.fn(),
    onRefresh: vi.fn(),
    onToggleOnlyOp: vi.fn(),
    onAppendPosts: vi.fn(),
    onOpenComposer: vi.fn(),
    onInspectUser: vi.fn(),
    onOpenImageLightbox: vi.fn(),
    onNavigateTopicLink: vi.fn(),
    onRequestGuestLogin: vi.fn(),
    onTriggerVerify: vi.fn(),
    onFloorSeen: vi.fn(),
    ...overrides,
  };
}

/* ============================================================================
 * 1. LD-023 — Official Reader Mode Fusion
 * ========================================================================== */
describe("LD-023: Official Reader Mode Fusion (TopicMap, Linear Bidirectional Replies & Immersive Mode)", () => {
  it("parses topicMap participants and links directly from GET /t/{id}.json with 0 extra HTTP requests", async () => {
    const requestedUrls: string[] = [];
    mockWindows("main");
    mockIPC((cmd, args: any) => {
      if (cmd === "site_request") {
        requestedUrls.push(String(args.url));
        return {
          status: 200,
          body: JSON.stringify({
            id: 7701,
            title: "TopicMap 零请求解析验证",
            posts_count: 12,
            views: 640,
            like_count: 35,
            participant_count: 5,
            created_at: "2026-03-01T08:00:00.000Z",
            last_posted_at: "2026-03-03T12:00:00.000Z",
            post_stream: {
              stream: [8101, 8102],
              posts: [
                {
                  id: 8101,
                  post_number: 1,
                  username: "alice",
                  cooked: "<p>主贴</p>",
                },
                {
                  id: 8102,
                  post_number: 2,
                  username: "bob",
                  cooked: "<p>二楼</p>",
                },
              ],
            },
            details: {
              created_by: { username: "alice" },
              participants: [
                {
                  id: 11,
                  username: "alice",
                  name: "Alice",
                  avatar_template: "/user_avatar/linux.do/alice/{size}/1.png",
                  post_count: 4,
                },
                {
                  id: 12,
                  username: "bob",
                  name: "Bob",
                  avatar_template: "/user_avatar/linux.do/bob/{size}/2.png",
                  post_count: 2,
                },
              ],
              links: [
                {
                  url: "/t/topic/8800/3",
                  title: "内部架构参考帖",
                  clicks: 9,
                  internal: true,
                  attachment: false,
                  reflection: false,
                },
                {
                  url: "https://github.com/lucaslus/LinDo",
                  title: "LinDo GitHub 仓库",
                  domain: "github.com",
                  clicks: 42,
                  internal: false,
                  attachment: false,
                  reflection: false,
                },
              ],
            },
          }),
        };
      }
      return {};
    });

    const detail = await fetchTopicDetail(7701, { forceRefresh: true, trackVisit: false });
    expect(requestedUrls).toHaveLength(1);
    expect(detail.topicMap).toBeDefined();
    expect(detail.topicMap?.participantCount).toBe(5);
    expect(detail.topicMap?.participants).toHaveLength(2);
    expect(detail.topicMap?.participants[0]).toMatchObject({
      id: 11,
      username: "alice",
      postCount: 4,
    });
    // Links sorted descending by clicks
    expect(detail.topicMap?.links.map((l) => l.clicks)).toEqual([42, 9]);
    expect(detail.topicMap?.links[1].url).toBe("https://linux.do/t/topic/8800/3");
  });

  it("renders TopicMapCard below #1, supports upward in-place parent expansion & collapsed-by-default child replies in flatPostStreamLayout, and shows wide mini-timeline", async () => {
    const requestedCalls: Array<{ url: string; headers?: Record<string, string> }> = [];
    mockWindows("main");
    mockIPC((cmd, args: any) => {
      if (cmd === "site_request") {
        requestedCalls.push({ url: String(args.url), headers: args.headers });
        if (String(args.url).includes("/posts/by_number/9001/2.json")) {
          return {
            status: 200,
            body: JSON.stringify({
              id: 1002,
              post_number: 2,
              username: "parent_author",
              name: "Parent Author",
              cooked: "<p>按需拉取的二楼父帖内容</p>",
            }),
          };
        }
        if (String(args.url).includes("/posts/1003/replies.json")) {
          return {
            status: 200,
            body: JSON.stringify([
              {
                id: 1005,
                post_number: 5,
                username: "child_replier",
                cooked: "<p>展开后的子回复内容</p>",
              },
            ]),
          };
        }
      }
      return {};
    });

    const onInspectUser = vi.fn();
    const onNavigateTopicLink = vi.fn();
    // Load #1, #3 (replies to unloaded #2, and has 1 child reply), #4 (replies to loaded #3)
    const posts = [
      makePost(1, { cookedHtml: "<p>一楼主帖正文</p>" }),
      makePost(3, {
        replyToPostNumber: 2,
        replyToUsername: "parent_author",
        replyCount: 2,
        cookedHtml: "<p>三楼正文</p>",
      }),
      makePost(4, {
        replyToPostNumber: 3,
        replyToUsername: "user_3",
        cookedHtml: "<p>四楼正文</p>",
      }),
    ];
    const detail = makeDetail(posts, {
      postsCount: 5,
      highestPostNumber: 5,
      topicMap: {
        createdAt: "2026-03-01T08:00:00.000Z",
        lastPostedAt: "2026-03-05T10:00:00.000Z",
        participantCount: 3,
        participants: [
          {
            id: 42,
            username: "lindo_dev",
            name: "Lindo Dev",
            avatarUrl: "",
            postCount: 2,
          },
        ],
        links: [
          {
            url: "https://linux.do/t/topic/9988/1",
            title: "关联站内讨论帖",
            domain: "linux.do",
            clicks: 18,
            internal: true,
            attachment: false,
          },
        ],
      },
    });

    const el = mount(
      React.createElement(
        TopicReaderPane,
        baseReaderProps({
          detail,
          flatPostStreamLayout: true,
          expandFloorRepliesByDefault: true, // Even when default-expand is on, flat mode MUST stay collapsed by default!
          isWideReader: true,
          onInspectUser,
          onNavigateTopicLink,
        })
      )
    );
    await flush(3);

    // 1. TopicMapCard below #1
    const mapCard = el.querySelector<HTMLElement>('[data-testid="reader-topic-map-card"]');
    expect(mapCard).not.toBeNull();
    mapCard!
      .querySelector<HTMLButtonElement>('[data-testid="topic-map-participant-lindo_dev"]')!
      .click();
    expect(onInspectUser).toHaveBeenCalledWith("lindo_dev");

    await act(async () => {
      mapCard!.querySelector<HTMLButtonElement>('[data-testid="topic-map-links-toggle"]')!.click();
    });
    expect(mapCard!.textContent).toContain("关联站内讨论帖");
    await act(async () => {
      const linkBtn = Array.from(mapCard!.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("关联站内讨论帖")
      )!;
      linkBtn.click();
    });
    expect(onNavigateTopicLink).toHaveBeenCalledWith(9988, 1, "关联站内讨论帖", 1);

    // 2. Persistent wide mini-timeline on right scrubber rail
    const miniTimeline = el.querySelector<HTMLElement>(
      '[data-testid="reader-persistent-mini-timeline"]'
    );
    expect(miniTimeline).not.toBeNull();
    expect(miniTimeline!.textContent).toContain("/ 5");

    // 3. Upward in-place parent expansion on #4 (in-memory #3 -> 0 HTTP requests, no scroll jump)
    expect(requestedCalls).toHaveLength(0);
    const parentToggle4 = el.querySelector<HTMLButtonElement>(
      '[data-testid="flat-parent-toggle-4"]'
    )!;
    expect(parentToggle4).not.toBeNull();
    await act(async () => {
      parentToggle4.click();
    });
    expect(requestedCalls).toHaveLength(0);
    const inlineCard3 = el.querySelector<HTMLElement>(
      '[data-testid="flat-inline-parent-card-3"]'
    );
    expect(inlineCard3).not.toBeNull();
    expect(inlineCard3!.textContent).toContain("三楼正文");
    expect(inlineCard3!.textContent).toContain("定位至 #3 楼");

    // Upward in-place parent expansion on #3 (unloaded #2 -> background fetchPostByNumber)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="flat-parent-toggle-3"]')!.click();
    });
    await flush(3);
    expect(
      requestedCalls.some(
        (c) =>
          c.url.includes("/posts/by_number/9001/2.json") &&
          c.headers?.["Discourse-Background"] === "true"
      )
    ).toBe(true);
    expect(
      el.querySelector<HTMLElement>('[data-testid="flat-inline-parent-card-2"]')?.textContent
    ).toContain("按需拉取的二楼父帖内容");

    // 4. Downward child replies in flat mode: collapsed by default (0 auto-requests), expands in place on click
    expect(el.textContent).not.toContain("展开后的子回复内容");
    const floor3El = el.querySelector<HTMLElement>('[data-floor="3"]')!;
    const childReplyToggle = Array.from(floor3El.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("2 条回复")
    )!;
    expect(childReplyToggle).toBeDefined();
    await act(async () => {
      childReplyToggle.click();
    });
    await flush(3);
    expect(
      requestedCalls.some(
        (c) =>
          c.url.includes("/posts/1003/replies.json") &&
          c.headers?.["Discourse-Background"] === "true"
      )
    ).toBe(true);
    expect(floor3El.textContent).toContain("展开后的子回复内容");
  });

  it("toggles Immersive Reader Mode via button & Ctrl+Alt+R, hides signatures/mini-timeline, and updates typography & paper canvas", async () => {
    const onUpdateReaderTypography = vi.fn();
    const posts = [
      makePost(1, { userSignature: "https://linux.do/uploads/default/original/1X/sig.png" }),
      makePost(2),
    ];
    const el = mount(
      React.createElement(
        TopicReaderPane,
        baseReaderProps({
          detail: makeDetail(posts),
          flatPostStreamLayout: true,
          isWideReader: true,
          showPostSignatures: true,
          allowFindShortcut: true,
          readerFontFamily: "sans",
          readerFontStep: 0,
          readerWidthMode: "standard",
          readerPaperMode: "theme",
          onUpdateReaderTypography,
        })
      )
    );
    await flush(2);

    const mainEl = () => el.querySelector<HTMLElement>("main")!;
    const toggleBtn = () =>
      el.querySelector<HTMLButtonElement>('[data-testid="reader-immersive-toggle"]')!;

    expect(toggleBtn().getAttribute("aria-pressed")).toBe("false");
    expect(mainEl().getAttribute("data-immersive-reader")).toBe("false");
    expect(el.querySelector(".lindo-signature-img")).not.toBeNull();
    expect(el.querySelector('[data-testid="reader-persistent-mini-timeline"]')).not.toBeNull();

    // Activate via Ctrl+Alt+R shortcut
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "r",
          code: "KeyR",
          ctrlKey: true,
          altKey: true,
          bubbles: true,
        })
      );
    });
    expect(toggleBtn().getAttribute("aria-pressed")).toBe("true");
    expect(mainEl().getAttribute("data-immersive-reader")).toBe("true");
    // Post signature and persistent mini-timeline are hidden in distraction-free immersive mode
    expect(el.querySelector(".lindo-signature-img")).toBeNull();
    expect(el.querySelector('[data-testid="reader-persistent-mini-timeline"]')).toBeNull();

    // Open typography popover (portaled to document.body, height: auto, never .lindo-reader-glass)
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        '[data-testid="reader-immersive-typography-btn"]'
      )!.click();
    });
    const popover = document.body.querySelector<HTMLElement>(
      '[data-testid="immersive-typography-popover"]'
    )!;
    expect(popover).not.toBeNull();
    expect(popover.className).not.toContain("lindo-reader-glass");
    expect(popover.style.height).toBe("auto");

    const findPopBtn = (label: string) =>
      Array.from(popover.querySelectorAll("button")).find((b) =>
        b.textContent?.includes(label)
      )!;

    await act(async () => {
      findPopBtn("衬线阅读").click();
      findPopBtn("A+").click();
      findPopBtn("专注窄版").click();
      findPopBtn("暖黄羊皮纸").click();
    });
    expect(onUpdateReaderTypography).toHaveBeenCalledWith({ readerFontFamily: "serif" });
    expect(onUpdateReaderTypography).toHaveBeenCalledWith({ readerFontStep: 1 });
    expect(onUpdateReaderTypography).toHaveBeenCalledWith({ readerWidthMode: "narrow" });
    expect(onUpdateReaderTypography).toHaveBeenCalledWith({ readerPaperMode: "sepia" });

    // VerifyShortcutGuide documents Ctrl + Alt + R and middle-click / Cmd+Click
    const guideEl = mount(
      React.createElement(ShortcutGuide, {
        platform: "macOS",
        keepOpenTopics: true,
      })
    );
    expect(guideEl.textContent).toContain("沉浸阅读模式");
    expect(guideEl.textContent).toContain("Ctrl");
    expect(guideEl.textContent).toContain("Alt");
    expect(guideEl.textContent).toContain("鼠标中键");
  });

  it("hides only failed signature images and keeps the body retry and mixed signature content", () => {
    const props = baseReaderProps({
      showPostSignatures: true,
      detail: makeDetail([
        makePost(1, {
          cookedHtml: '<img src="https://cards.example.com/body.png">',
          userSignature: "https://cards.example.com/dead.png",
        }),
        makePost(2, {
          userSignature: '<a href="https://linux.do/">文字</a><img width="16" src="https://cards.example.com/tiny.png"><img src="https://cards.example.com/live.svg">',
        }),
      ]),
    });
    const el = mount(React.createElement(TopicReaderPane, props));
    const [single, mixed] = el.querySelectorAll<HTMLElement>("[data-post-signature]");
    const failed = single.querySelector("img")!;
    const [small, live] = mixed.querySelectorAll("img");
    act(() => {
      failed.dispatchEvent(new Event("error"));
      small.dispatchEvent(new Event("error"));
      el.querySelector(".lindo-cooked img")!.dispatchEvent(new Event("error"));
    });
    expect(single.hidden).toBe(true);
    expect(mixed.hidden).toBe(false);
    expect(mixed.textContent).toBe("文字");
    expect(small.dataset.lindoIconError).toBe("1");
    expect(live.dataset.lindoIconError).toBeUndefined();
    expect(el.querySelector("[data-post-signature] .lindo-retry-image")).toBeNull();
    expect(el.querySelector(".lindo-cooked .lindo-retry-image")).toBeTruthy();
    act(() => root!.render(React.createElement(TopicReaderPane, { ...props, playAnimatedSignatures: false })));
    expect(single.querySelector("img")).toBe(failed);
    expect(single.hidden).toBe(true);
  });

  it("does not open an unrelated topic image in lightbox when clicking an unlinked post signature image", async () => {
    const onOpenImageLightbox = vi.fn();
    const onNavigateTopicLink = vi.fn();
    const posts = [
      makePost(1, {
        cookedHtml:
          '<p>一楼附图：<img src="https://cdn3.ldstatic.com/original/4X/first_post_photo.png" alt="photo1" /><img src="https://cdn3.ldstatic.com/original/4X/second_post_photo.png" alt="photo2" /></p>',
      }),
      makePost(2, {
        cookedHtml: "<p>二楼普通文字回复</p>",
        userSignature: "https://cards.example.com/bodada-sig.svg",
      }),
      makePost(3, {
        cookedHtml: "<p>三楼带超链接的签名</p>",
        userSignature:
          '<a href="https://linux.do/t/topic/9988/3"><img src="https://cards.example.com/linked-sig.svg" alt="sig" /></a>',
      }),
    ];
    const el = mount(
      React.createElement(
        TopicReaderPane,
        baseReaderProps({
          detail: makeDetail(posts),
          showPostSignatures: true,
          onOpenImageLightbox,
          onNavigateTopicLink,
        })
      )
    );
    await flush(2);

    const sigImgs = el.querySelectorAll<HTMLImageElement>("[data-post-signature] img");
    expect(sigImgs.length).toBe(2);

    // 1. Clicking unlinked signature image on #2 must be completely inert (never hijack #1's gallery images!)
    await act(async () => {
      sigImgs[0].click();
    });
    expect(onOpenImageLightbox).not.toHaveBeenCalled();

    // 2. Clicking a signature image explicitly wrapped in a webpage/topic link still navigates to that link without opening lightbox
    await act(async () => {
      sigImgs[1].click();
    });
    expect(onOpenImageLightbox).not.toHaveBeenCalled();
    expect(onNavigateTopicLink).toHaveBeenCalledWith(9988, 3, undefined, 3);

    // 3. Clicking an actual post body image in `.lindo-cooked` still opens the lightbox normally
    const bodyImg = el.querySelector<HTMLImageElement>(".lindo-cooked img")!;
    await act(async () => {
      bodyImg.click();
    });
    expect(onOpenImageLightbox).toHaveBeenCalledTimes(1);
    expect(onOpenImageLightbox).toHaveBeenCalledWith(
      "https://cdn3.ldstatic.com/original/4X/first_post_photo.png",
      {
        images: [
          "https://cdn3.ldstatic.com/original/4X/first_post_photo.png",
          "https://cdn3.ldstatic.com/original/4X/second_post_photo.png",
        ],
        index: 0,
      }
    );
  });
});

/* ============================================================================
 * 2. LD-024 — Desktop Split-Pane Workbench for Bookmarks, History, Drafts & Activity
 * ========================================================================== */
describe("LD-024: Profile Split-Pane Workbench (Bookmarks, History, Drafts & Activity)", () => {
  it("opens 2-column split-pane workbench on wide layout, preserving filters & scrollTop across topic clicks and rendering Draft Preview card for standalone drafts", async () => {
    vi.stubGlobal("innerWidth", 1440);
    localStorage.setItem(
      "lindo_local_topic_history_v1",
      JSON.stringify([
        {
          topicId: 3101,
          title: "Rust 异步运行时调优指南",
          categoryId: 4,
          categoryName: "开发调优",
          visitedAt: Date.now() - 10_000,
        },
        {
          topicId: 3102,
          title: "Tauri 2 桌面端打包笔记",
          categoryId: 4,
          categoryName: "开发调优",
          visitedAt: Date.now() - 20_000,
        },
      ])
    );

    mockWindows("main");
    mockIPC(
      (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: TEST_USER,
              preferences: {
                splitFraction: 0.42,
                enableAnimations: false,
              },
              drafts: {
                new_topic: {
                  key: "new_topic",
                  action: "NEW_TOPIC",
                  title: "我的未发布独立新话题草稿",
                  raw: "这里是新话题草稿的详细 Markdown 正文。",
                  categoryId: 4,
                  tags: ["tauri"],
                  updatedAt: Date.now(),
                },
              },
            },
          };
        }
        if (cmd === "site_request") {
          const url = new URL(args.url);
          if (url.pathname === "/latest.json") {
            return {
              status: 200,
              body: JSON.stringify({
                topic_list: { topics: [{ id: 3101, title: "Rust 异步运行时调优指南" }] },
              }),
            };
          }
          if (url.pathname.includes("/bookmarks.json")) {
            return {
              status: 200,
              body: JSON.stringify({
                user_bookmark_list: {
                  bookmarks: [
                    {
                      id: 501,
                      topic_id: 3101,
                      bookmarkable_id: 93101,
                      bookmarkable_type: "Post",
                      post_number: 3,
                      title: "Rust 异步运行时调优指南",
                      name: "#rust 核心干货",
                      excerpt: "Tokio 调度器细节",
                      user: { username: "alice" },
                    },
                    {
                      id: 502,
                      topic_id: 3102,
                      bookmarkable_id: 93102,
                      bookmarkable_type: "Post",
                      post_number: 1,
                      title: "Tauri 2 桌面端打包笔记",
                      name: "#tauri 备忘",
                      excerpt: "macOS 签名流程",
                      user: { username: "bob" },
                    },
                  ],
                },
              }),
            };
          }
          if (url.pathname === "/read.json") {
            return { status: 200, body: JSON.stringify({ topic_list: { topics: [] } }) };
          }
          if (url.pathname === "/drafts.json") {
            return { status: 200, body: JSON.stringify({ drafts: [] }) };
          }
          if (url.pathname.startsWith("/t/3101")) {
            return {
              status: 200,
              body: JSON.stringify({
                id: 3101,
                title: "Rust 异步运行时调优指南",
                posts_count: 3,
                post_stream: {
                  stream: [91, 92, 93],
                  posts: [
                    { id: 91, post_number: 1, username: "alice", cooked: "<p>一楼</p>" },
                    { id: 93, post_number: 3, username: "alice", cooked: "<p>书签定位的三楼内容</p>" },
                  ],
                },
              }),
            };
          }
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    const el = mount(React.createElement(App));
    await flush(4, 30);

    // Navigate to PROFILE tab
    const profileNavBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "我的" || b.textContent?.trim() === "我的"
    )!;
    await act(async () => {
      profileNavBtn.click();
    });
    await flush(2);

    // Click "收藏" in 快捷入口 -> enters 2-column Split-Pane Workbench
    const bookmarksEntry = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[aria-label="快捷入口"] button')
    ).find((b) => b.textContent?.trim() === "收藏")!;
    await act(async () => {
      bookmarksEntry.click();
    });
    await flush(4, 30);

    const leftPane = el.querySelector<HTMLElement>('[data-pane="left"]')!;
    const rightPane = el.querySelector<HTMLElement>('[data-pane="right"]')!;
    expect(leftPane).not.toBeNull();
    expect(rightPane).not.toBeNull();
    expect(rightPane.dataset.collapsed).toBe("false");
    expect(leftPane.querySelector('[data-testid="profile-workbench-pane"]')).not.toBeNull();

    // Filter bookmarks by #rust tag and set left scrollTop
    const rustTagChip = Array.from(leftPane.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "#rust"
    )!;
    await act(async () => {
      rustTagChip.click();
    });
    const scrollBox = leftPane.querySelector<HTMLElement>(
      '[data-testid="profile-workbench-scroll"]'
    )!;
    scrollBox.scrollTop = 148;
    expect(leftPane.textContent).toContain("Rust 异步运行时调优指南");
    expect(leftPane.textContent).not.toContain("Tauri 2 桌面端打包笔记");

    // Click the bookmark -> opens in RIGHT TopicReaderPane without closing left list or losing filter/scroll!
    const bmRow = Array.from(leftPane.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Rust 异步运行时调优指南")
    )!;
    await act(async () => {
      bmRow.click();
    });
    await flush(4, 30);

    expect(rightPane.textContent).toContain("书签定位的三楼内容");
    expect(leftPane.querySelector('[data-testid="profile-workbench-pane"]')).not.toBeNull();
    expect(leftPane.textContent).not.toContain("Tauri 2 桌面端打包笔记");
    expect(scrollBox.scrollTop).toBe(148);

    // Switch to 草稿 pill -> click standalone new-topic draft -> renders Draft Preview card in right pane
    await act(async () => {
      leftPane
        .querySelector<HTMLButtonElement>('[data-testid="profile-workbench-tab-drafts"]')!
        .click();
    });
    await flush(3, 25);
    const draftRow = Array.from(leftPane.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("我的未发布独立新话题草稿")
    )!;
    await act(async () => {
      draftRow.click();
    });
    await flush(2);

    const previewPane = rightPane.querySelector<HTMLElement>(
      '[data-testid="profile-draft-preview-pane"]'
    )!;
    expect(previewPane).not.toBeNull();
    expect(previewPane.textContent).toContain("这里是新话题草稿的详细 Markdown 正文。");

    // Click "继续编辑" -> opens ComposerModal
    await act(async () => {
      previewPane.querySelector<HTMLButtonElement>('[data-testid="draft-preview-edit-btn"]')!.click();
    });
    await flush(2);
    expect(document.body.querySelector('textarea[aria-autocomplete="list"]')).not.toBeNull();
  });

  it("preserves History search filter and scroll position on narrow window when returning from TopicReaderPane", async () => {
    vi.stubGlobal("innerWidth", 700);
    recordLocalTopicVisit({
      topicId: 4101,
      title: "窄屏历史返回保留筛选测试帖",
      categoryId: 4,
      categoryName: "开发调优",
    });
    recordLocalTopicVisit({
      topicId: 4102,
      title: "另一篇无关历史记录",
      categoryId: 4,
      categoryName: "开发调优",
    });

    mockWindows("main");
    mockIPC(
      (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: false,
            state: {
              preferences: { enableAnimations: false },
            },
          };
        }
        if (cmd === "site_request") {
          const url = new URL(args.url);
          if (url.pathname === "/latest.json") {
            return { status: 200, body: JSON.stringify({ topic_list: { topics: [] } }) };
          }
          if (url.pathname.startsWith("/t/4101")) {
            return {
              status: 200,
              body: JSON.stringify({
                id: 4101,
                title: "窄屏历史返回保留筛选测试帖",
                posts_count: 1,
                post_stream: {
                  stream: [4101],
                  posts: [{ id: 4101, post_number: 1, username: "alice", cooked: "<p>窄屏阅读正文</p>" }],
                },
              }),
            };
          }
        }
        return {};
      },
      { shouldMockEvents: true }
    );
    localStorage.setItem("lindo.start.unauthed.v1", "browse");

    const el = mount(React.createElement(App));
    await flush(4, 25);

    const profileNavBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "我的" || b.textContent?.trim() === "我的"
    )!;
    await act(async () => {
      profileNavBtn.click();
    });
    await flush(2);

    const historyEntry = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[aria-label="快捷入口"] button')
    ).find((b) => b.textContent?.trim() === "历史")!;
    await act(async () => {
      historyEntry.click();
    });
    await flush(2);

    const searchInput = el.querySelector<HTMLInputElement>(
      'input[placeholder*="搜索历史帖子标题"]'
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!
        .set!;
      setter.call(searchInput, "保留筛选");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      searchInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(2);

    const scrollBox = el.querySelector<HTMLElement>('[data-testid="profile-workbench-scroll"]')!;
    scrollBox.scrollTop = 96;
    expect(el.textContent).toContain("窄屏历史返回保留筛选测试帖");
    expect(el.textContent).not.toContain("另一篇无关历史记录");

    const itemBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("窄屏历史返回保留筛选测试帖")
    )!;
    await act(async () => {
      itemBtn.click();
    });
    await flush(4, 25);

    expect(el.textContent).toContain("窄屏阅读正文");

    // Click reader Back button -> returns directly to History workbench with filter & scrollTop intact!
    const backBtn = el.querySelector<HTMLButtonElement>('button[aria-label="返回列表"]')!;
    expect(backBtn).not.toBeNull();
    await act(async () => {
      backBtn.click();
    });
    await flush(2);

    expect(el.querySelector('[data-testid="profile-workbench-pane"]')).not.toBeNull();
    expect(searchInput.value).toBe("保留筛选");
    expect(el.textContent).not.toContain("另一篇无关历史记录");
    expect(scrollBox.scrollTop).toBe(96);
  });
});

/* ============================================================================
 * 3. LD-025 — Zero-429 Export Topic to Markdown or PDF
 * ========================================================================== */
describe("LD-025: Zero-429 Topic Exporter (Markdown AST, CJK Filename & @media print Portal)", () => {
  it("converts Discourse cooked HTML AST cleanly to Markdown and normalizes relative URLs", () => {
    const html = `
      <h2>核心特性总览</h2>
      <p>支持 <strong>加粗</strong>、<em>斜体</em>、<del>删除线</del> 与 <code>inline_code()</code>，还有 <a href="/t/topic/1234">站内链接</a>。</p>
      <pre><code class="lang-rust">fn main() {\n    println!("Hello Lindo");\n}</code></pre>
      <table>
        <thead><tr><th>模块</th><th>状态</th></tr></thead>
        <tbody><tr><td>Reader</td><td>已完成</td></tr></tbody>
      </table>
      <ul>
        <li><input type="checkbox" checked /> 零额外请求导出</li>
        <li><input type="checkbox" /> 后台爬虫（已禁止）</li>
      </ul>
      <aside class="quote" data-username="alice" data-post="3">
        <div class="title">alice:</div>
        <blockquote><p>引用三楼的核心观点</p></blockquote>
      </aside>
      <details><summary>展开查看补充说明</summary><p>折叠块内部详情</p></details>
      <p><a class="lightbox" href="/uploads/default/original/3X/a/b/full.png" title="架构图"><img src="/uploads/default/optimized/3X/a/b/thumb.png" alt="架构图" /></a></p>
      <div class="math">E = mc^2</div>
    `;

    const md = cookedHtmlToMarkdown(html, "https://linux.do");
    expect(md).toContain("## 核心特性总览");
    expect(md).toContain("**加粗**");
    expect(md).toContain("*斜体*");
    expect(md).toContain("~~删除线~~");
    expect(md).toContain("`inline_code()`");
    expect(md).toContain("[站内链接](https://linux.do/t/topic/1234)");
    expect(md).toContain("```rust\nfn main() {\n    println!(\"Hello Lindo\");\n}\n```");
    expect(md).toContain("| 模块 | 状态 |");
    expect(md).toContain("| Reader | 已完成 |");
    expect(md).toContain("- [x] 零额外请求导出");
    expect(md).toContain("- [ ] 后台爬虫（已禁止）");
    expect(md).toContain("> **@alice** (#3):");
    expect(md).toContain("> 引用三楼的核心观点");
    expect(md).toContain("<details>\n<summary>展开查看补充说明</summary>");
    expect(md).toContain("![架构图](https://linux.do/uploads/default/original/3X/a/b/full.png)");
    expect(md).toContain("$$\nE = mc^2\n$$");
  });

  it("preserves readable CJK titles while sanitizing illegal path characters, includes honest floor-range summary, and never crawls unloaded floors", async () => {
    expect(buildExportFilename("【干货】Rust / Tauri: 跨平台桌面指南?*", 9001, "md")).toBe(
      "【干货】Rust - Tauri- 跨平台桌面指南-9001.md"
    );

    const loadedPosts = [
      makePost(1, { username: "lindo_dev", cookedHtml: "<p>主贴内容</p>" }),
      makePost(2, { username: "bob", cookedHtml: "<p>二楼评论</p>" }),
      makePost(5, { username: "lindo_dev", cookedHtml: "<p>五楼楼主补充</p>" }),
    ];
    const detail = makeDetail(loadedPosts, { postsCount: 20, highestPostNumber: 20 });

    const rangeSummary = formatExportFloorRangeSummary(loadedPosts, loadedPosts.length, detail.postsCount);
    expect(rangeSummary).toBe("已导出楼层：#1–#5（当前已加载 3 层 / 全帖共 20 层）");

    let networkCalls = 0;
    mockWindows("main");
    mockIPC((cmd) => {
      if (cmd === "site_request") networkCalls += 1;
      return {};
    });

    const opPosts = await resolvePostsForTopicExport({
      topicId: detail.id,
      detail,
      opUsername: detail.opUsername,
      scope: "op_loaded",
    });
    expect(networkCalls).toBe(0);
    expect(opPosts.map((p) => p.postNumber)).toEqual([1, 5]);

    const doc = buildTopicMarkdownDocument({
      topicId: detail.id,
      title: detail.title,
      categoryName: detail.categoryName,
      tags: detail.tags,
      opUsername: detail.opUsername,
      scope: "op_loaded",
      posts: opPosts,
      loadedPostsCount: detail.posts.length,
      totalPostsCount: detail.postsCount,
      exportedAtIso: "2026-03-10T00:00:00.000Z",
    });
    expect(doc).toContain("已导出楼层：#1–#5（当前已加载 3 层 / 全帖共 20 层）");
    expect(doc).toContain("主贴内容");
    expect(doc).toContain("五楼楼主补充");
    expect(doc).not.toContain("二楼评论");
  });

  it("mounts isolated #lindo-print-document under document.body, invokes print_main_webview, and cleans up", async () => {
    let printedDuringActiveIsolation = false;
    let savedFileName = "";
    mockWindows("main");
    mockIPC((cmd, args: any) => {
      if (cmd === "print_main_webview") {
        const container = document.getElementById("lindo-print-document");
        const styleEl = document.getElementById("lindo-print-portal-style");
        printedDuringActiveIsolation =
          document.body.classList.contains("lindo-printing") &&
          Boolean(container?.textContent?.includes("打印隔离正文验证")) &&
          Boolean(styleEl?.textContent?.includes("@media print"));
        return null;
      }
      if (cmd === "save_binary_file") {
        savedFileName = String(args.fileName || "");
        return "/tmp/" + savedFileName;
      }
      return {};
    });

    const detail = makeDetail([
      makePost(1, {
        cookedHtml:
          '<p>打印隔离正文验证</p><img src="https://cdn3.ldstatic.com/optimized/4X/a/b/demo.png" alt="CDN图片" /><img src="/uploads/default/original/3X/a/b/origin-only.png" alt="源站未缓存图片" />',
      }),
    ], { title: "中文标题/导出:测试" });

    const printHtml = buildTopicPrintHtml({
      topicId: detail.id,
      title: detail.title,
      categoryName: detail.categoryName,
      tags: detail.tags,
      posts: detail.posts,
      loadedPostsCount: detail.posts.length,
      totalPostsCount: detail.postsCount,
    });
    expect(printHtml).toContain('src="https://cdn3.ldstatic.com/optimized/4X/a/b/demo.png"');
    expect(printHtml).not.toContain('src="https://linux.do/uploads/');
    expect(printHtml).toContain("[图片：源站未缓存图片 (https://linux.do/uploads/default/original/3X/a/b/origin-only.png)]");
    await printTopicDocument(printHtml);
    expect(printedDuringActiveIsolation).toBe(true);

    // Also test via TopicReaderPane `⋯` menu -> `导出帖子` modal
    const el = mount(React.createElement(TopicReaderPane, baseReaderProps({ detail })));
    await flush(2);
    const moreBtn = el.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]') ??
      Array.from(el.querySelectorAll("button")).find((b) =>
        (b.getAttribute("aria-label") || b.getAttribute("title") || "").includes("更多")
      )!;
    await act(async () => {
      moreBtn.click();
    });
    const exportMenuBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("导出帖子")
    )!;
    expect(exportMenuBtn).toBeDefined();
    await act(async () => {
      exportMenuBtn.click();
    });

    const mdBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="export-markdown-btn"]'
    )!;
    expect(mdBtn).not.toBeNull();
    await act(async () => {
      mdBtn.click();
    });
    await flush(2);
    expect(savedFileName).toBe("中文标题-导出-测试-9001.md");
  });
});

/* ============================================================================
 * 4. LD-091 (#19) — Hot / Top List Custom Date Range + quarterly
 * ========================================================================== */
describe("LD-091: Hot / Top List Custom Date Range & Quarterly Period", () => {
  it("builds /search.json query with Discourse-Background: true, fires 0 requests until 应用 is clicked, and guards guest users", async () => {
    expect(
      buildCustomRangeTopSearchQuery({
        after: "2026-01-01",
        before: "2026-03-31",
        order: "views",
        categorySlug: "develop",
        tag: "rust",
      })
    ).toBe("in:first after:2026-01-01 before:2026-03-31 category:develop tags:rust order:views");

    const searchCalls: Array<{ url: string; headers?: Record<string, string> }> = [];
    mockWindows("main");
    mockIPC((cmd, args: any) => {
      if (cmd === "site_request") {
        const url = String(args.url);
        if (url.includes("/search.json")) {
          searchCalls.push({ url, headers: args.headers });
          return {
            status: 200,
            body: JSON.stringify({
              posts: [
                {
                  id: 701,
                  topic_id: 6601,
                  post_number: 1,
                  username: "rustacean",
                  avatar_template: "/user_avatar/linux.do/rustacean/{size}/1.png",
                  like_count: 99,
                  blurb: "季度高赞帖摘要",
                },
              ],
              topics: [
                {
                  id: 6601,
                  title: "自定义日期区间高赞热帖",
                  slug: "custom-top",
                  category_id: 4,
                  posts_count: 25,
                  reply_count: 24,
                  views: 4096,
                  like_count: 99,
                  highest_post_number: 25,
                  tags: ["rust"],
                  created_at: "2026-02-10T08:00:00.000Z",
                  last_posted_at: "2026-02-12T08:00:00.000Z",
                },
              ],
              grouped_search_result: { more_full_page_results: false },
            }),
          };
        }
      }
      return {};
    });

    const result = await fetchCustomRangeTopTopics({
      after: "2026-02-01",
      before: "2026-02-28",
      order: "likes",
      bypassShortCache: true,
    });
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0].headers?.["Discourse-Background"]).toBe("true");
    expect(result.topics[0]).toMatchObject({
      id: 6601,
      title: "自定义日期区间高赞热帖",
      likeCount: 99,
      views: 4096,
    });

    // UI verification: quarterly pill + 0 requests while editing dates until 应用 is clicked + guest guard
    const onSelectTopPeriod = vi.fn();
    const onToggleCustomTopMode = vi.fn();
    const onApplyCustomTopRange = vi.fn();
    const onRequestCustomTopGuestLogin = vi.fn();

    const baseFeedProps: React.ComponentProps<typeof HomeFeedPane> = {
      topics: [],
      categories: [],
      currentSort: "top",
      topPeriod: "monthly",
      selectedCategoryId: null,
      selectedTag: null,
      selectedTopicId: null,
      isAuthorized: true,
      currentUser: TEST_USER,
      unreadNotificationCount: 0,
      pendingNewCount: 0,
      isLoading: false,
      isLoadingMore: false,
      hasMore: false,
      errorMessage: null,
      loadMoreError: null,
      isCompact: true,
      readFloors: {},
      onSelectSort: vi.fn(),
      onSelectTopPeriod,
      onSelectCategory: vi.fn(),
      onSelectTag: vi.fn(),
      onSelectTopic: vi.fn(),
      onRefresh: vi.fn(),
      onApplyPendingNew: vi.fn(),
      onLoadMore: vi.fn(),
      onToggleCompact: vi.fn(),
      onOpenNotifications: vi.fn(),
      onOpenAuth: vi.fn(),
      onTriggerVerify: vi.fn(),
      customTopMode: true,
      onToggleCustomTopMode,
      onApplyCustomTopRange,
      onRequestCustomTopGuestLogin,
    };

    const el = mount(React.createElement(HomeFeedPane, baseFeedProps));
    const periodLabels = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[data-testid^="top-period-"]')
    ).map((b) => b.textContent?.trim());
    expect(periodLabels).toEqual(["今日", "本周", "本月", "本季", "今年", "全部", "自定义"]);

    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="top-period-quarterly"]')!.click();
    });
    expect(onSelectTopPeriod).toHaveBeenCalledWith("quarterly");

    // Picking dates and sort metric fires 0 apply calls until explicit `应用` click
    const afterInput = el.querySelector<HTMLInputElement>(
      '[data-testid="top-custom-after-input"]'
    )!;
    const beforeInput = el.querySelector<HTMLInputElement>(
      '[data-testid="top-custom-before-input"]'
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!
        .set!;
      setter.call(afterInput, "2026-01-10");
      afterInput.dispatchEvent(new Event("change", { bubbles: true }));
      setter.call(beforeInput, "2026-02-20");
      beforeInput.dispatchEvent(new Event("change", { bubbles: true }));
      el.querySelector<HTMLButtonElement>('[data-testid="top-custom-order-views"]')!.click();
    });
    expect(onApplyCustomTopRange).not.toHaveBeenCalled();

    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="top-custom-apply-btn"]')!.click();
    });
    expect(onApplyCustomTopRange).toHaveBeenCalledTimes(1);
    expect(onApplyCustomTopRange).toHaveBeenCalledWith({
      after: "2026-01-10",
      before: "2026-02-20",
      order: "views",
    });

    // Guest guard: clicking 自定义 when !isAuthorized triggers guest login prompt, never opening or querying search.json
    onToggleCustomTopMode.mockClear();
    const guestEl = mount(
      React.createElement(HomeFeedPane, {
        ...baseFeedProps,
        isAuthorized: false,
        customTopMode: false,
      })
    );
    await act(async () => {
      guestEl.querySelector<HTMLButtonElement>('[data-testid="top-period-custom-pill"]')!.click();
    });
    expect(onRequestCustomTopGuestLogin).toHaveBeenCalledTimes(1);
    expect(onToggleCustomTopMode).not.toHaveBeenCalled();
  });
});

/* ============================================================================
 * 5. LD-092 — Multi-Tab Left-Click Overwrite vs Middle-Click / Cmd+Click New Tab
 * ========================================================================== */
describe("LD-092: Multi-Tab Browser Click Mode (Left-Click Overwrite vs Middle/Cmd+Click New Tab)", () => {
  it("prevents middle-button autoscroll on mouseDown, appends new tabs on middle-click & Cmd+Click, replaces active tab on left-click, and preserves active tab when ComposerModal has an unsent draft", async () => {
    vi.stubGlobal("innerWidth", 1440);
    const topics = [
      { id: 801, title: "多标签话题 A" },
      { id: 802, title: "多标签话题 B" },
      { id: 803, title: "多标签话题 C" },
      { id: 804, title: "多标签话题 D" },
      { id: 805, title: "多标签话题 E" },
    ];
    mockWindows("main");
    mockIPC(
      (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: TEST_USER,
              preferences: {
                splitFraction: 0.42,
                keepOpenTopics: true,
                multiTabBrowserClickMode: true,
                enableAnimations: false,
              },
            },
          };
        }
        if (cmd === "site_request") {
          const pathname = new URL(args.url).pathname;
          if (pathname === "/latest.json") {
            return { status: 200, body: JSON.stringify({ topic_list: { topics } }) };
          }
          const matched = topics.find((t) => pathname.startsWith(`/t/${t.id}`));
          if (matched) {
            return {
              status: 200,
              body: JSON.stringify({
                ...matched,
                posts_count: 1,
                post_stream: {
                  stream: [matched.id],
                  posts: [
                    {
                      id: matched.id,
                      post_number: 1,
                      username: "lindo_dev",
                      cooked: `<p>${matched.title} 正文</p>`,
                    },
                  ],
                },
              }),
            };
          }
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    const el = mount(React.createElement(App));
    await flush(4, 30);

    const leftPane = () => el.querySelector<HTMLElement>('[data-pane="left"]')!;
    const findFeedCard = (title: string) =>
      Array.from(leftPane().querySelectorAll<HTMLElement>(".lindo-feed-card")).find((b) =>
        b.textContent?.includes(title)
      )!;
    const openTabTitles = () =>
      Array.from(
        el.querySelectorAll<HTMLButtonElement>('nav[aria-label="打开的帖子"] .lindo-tab-title')
      ).map((b) => b.textContent?.trim());

    // 1. Middle-button mouseDown MUST call preventDefault() when keepOpenTopics is true
    const cardB = findFeedCard("多标签话题 B");
    const middleDownEv = new MouseEvent("mousedown", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    cardB.dispatchEvent(middleDownEv);
    expect(middleDownEv.defaultPrevented).toBe(true);

    // 2. Left-click Topic A -> [A]
    await act(async () => {
      findFeedCard("多标签话题 A").click();
    });
    await flush(2);
    expect(openTabTitles()).toEqual(["多标签话题 A"]);

    // 3. Middle-click Topic B -> appends new tab [A, B]
    await act(async () => {
      findFeedCard("多标签话题 B").dispatchEvent(
        new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true })
      );
    });
    await flush(2);
    expect(openTabTitles()).toEqual(["多标签话题 A", "多标签话题 B"]);

    // 4. Cmd+Click Topic C -> appends new tab [A, B, C]
    await act(async () => {
      findFeedCard("多标签话题 C").dispatchEvent(
        new MouseEvent("click", { button: 0, metaKey: true, bubbles: true, cancelable: true })
      );
    });
    await flush(2);
    expect(openTabTitles()).toEqual(["多标签话题 A", "多标签话题 B", "多标签话题 C"]);

    // 5. Plain left-click Topic D -> overwrites currently active tab C -> [A, B, D]
    await act(async () => {
      findFeedCard("多标签话题 D").click();
    });
    await flush(2);
    expect(openTabTitles()).toEqual(["多标签话题 A", "多标签话题 B", "多标签话题 D"]);

    // 6. Plain left-click Topic A (already open) -> switches to existing tab A without removing D -> [A, B, D]
    await act(async () => {
      findFeedCard("多标签话题 A").click();
    });
    await flush(3, 25);
    expect(openTabTitles()).toEqual(["多标签话题 A", "多标签话题 B", "多标签话题 D"]);

    // 7. Open reply ComposerModal on active Topic A with unsent draft -> plain left-click Topic E preserves A and appends E!
    const quickReplyBtn =
      el
        .querySelector<HTMLElement>('[data-pane="right"]')!
        .querySelector<HTMLButtonElement>('button[aria-label="回复 #1 楼"]') ??
      Array.from(
        el.querySelector<HTMLElement>('[data-pane="right"]')!.querySelectorAll("button")
      ).find((b) => (b.getAttribute("aria-label") || b.textContent || "").includes("回复"))!;
    await act(async () => {
      quickReplyBtn.click();
    });
    await flush(2);
    const composerTextarea = document.body.querySelector<HTMLTextAreaElement>(
      'textarea[aria-autocomplete="list"]'
    )!;
    expect(composerTextarea).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )!.set!;
      setter.call(composerTextarea, "尚未发送的重要回复草稿");
      composerTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      composerTextarea.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(2);

    await act(async () => {
      findFeedCard("多标签话题 E").click();
    });
    await flush(3, 25);
    expect(openTabTitles()).toEqual([
      "多标签话题 A",
      "多标签话题 B",
      "多标签话题 D",
      "多标签话题 E",
    ]);
  });
});

/* ============================================================================
 * 6. LD-029 & LD-072 — Fast Zero-Network Polish
 * ========================================================================== */
describe("LD-029 & LD-072: New-Topics-Only Pending Filter & Direct Jump-to-Comments Pill", () => {
  it("LD-029: filters out bumped older topics when pendingFeedNewTopicsOnly is enabled and formats banner as X 篇新主题", () => {
    const current = [
      makeTopicSummary(1000, "现有话题 1000", { highestPostNumber: 3, postsCount: 3 }),
      makeTopicSummary(995, "现有话题 995", { highestPostNumber: 2, postsCount: 2 }),
    ];
    const baselineMaxTopicId = computeMaxTopicId(current);
    expect(baselineMaxTopicId).toBe(1000);

    // Poll brings:
    // - topic 995 bumped with new reply (id <= 1000)
    // - topic 980 older topic bumped into page 0 (id <= 1000)
    // - topic 1001 & 1002 brand-new topics (id > 1000)
    const freshPage0 = [
      makeTopicSummary(1002, "全新主题 1002", { highestPostNumber: 1, postsCount: 1 }),
      makeTopicSummary(995, "现有话题 995 被顶起", { highestPostNumber: 8, postsCount: 8 }),
      makeTopicSummary(1001, "全新主题 1001", { highestPostNumber: 1, postsCount: 1 }),
      makeTopicSummary(980, "老帖 980 被顶回首页", { highestPostNumber: 15, postsCount: 15 }),
      makeTopicSummary(1000, "现有话题 1000", { highestPostNumber: 3, postsCount: 3 }),
    ];

    const snapNewOnly = evaluatePendingFeedPoll(
      createEmptyPendingFeedSnapshot(),
      current,
      freshPage0,
      Date.now(),
      { newTopicsOnly: true, baselineMaxTopicId }
    );
    const countNewOnly = countEffectivePendingTopics(snapNewOnly, current, {
      newTopicsOnly: true,
      baselineMaxTopicId,
    });
    expect(countNewOnly).toBe(2);
    expect(formatPendingFeedBannerText("latest", countNewOnly, { newTopicsOnly: true })).toBe(
      "2 篇新主题"
    );

    // When newTopicsOnly is false, all 4 changed/bumped topics are counted
    const snapAll = evaluatePendingFeedPoll(
      createEmptyPendingFeedSnapshot(),
      current,
      freshPage0,
      Date.now(),
      { newTopicsOnly: false, baselineMaxTopicId }
    );
    expect(countEffectivePendingTopics(snapAll, current)).toBe(4);
    expect(formatPendingFeedBannerText("latest", 4, { newTopicsOnly: false })).toBe("4 条新动态");
  });

  it("LD-072: shows single-line ↓ 直达评论 pill on #1 of multi-post topics and pairs seamlessly with 返回 #1 楼", async () => {
    const posts = [
      makePost(1, { cookedHtml: "<p>超长一楼主帖内容</p>" }),
      makePost(2, { cookedHtml: "<p>二楼首条评论</p>" }),
      makePost(3, { cookedHtml: "<p>三楼第二条评论</p>" }),
    ];
    const el = mount(
      React.createElement(
        TopicReaderPane,
        baseReaderProps({
          detail: makeDetail(posts),
        })
      )
    );
    await flush(2);

    const jumpPill = el.querySelector<HTMLButtonElement>(
      '[data-testid="reader-jump-to-comments-pill"]'
    )!;
    expect(jumpPill).not.toBeNull();
    expect(jumpPill.textContent).toContain("↓ 直达评论");
    expect(jumpPill.className).toContain("whitespace-nowrap");
    expect(jumpPill.className).toContain("w-max");

    // Click ↓ 直达评论 -> jumps to floor #2 and activates 返回 #1 楼 pill
    await act(async () => {
      jumpPill.click();
    });
    await flush(2);

    const returnPill = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("返回 #1 楼")
    );
    expect(returnPill).toBeDefined();

    // Clicking 返回 #1 楼 clears returnFloor and jumps back to #1
    await act(async () => {
      returnPill!.click();
    });
    await flush(2);
    expect(
      Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.includes("返回 #1 楼"))
    ).toBeUndefined();
  });

  it("strips srcset, sizes, data-srcset and <picture><source> in buildTopicPrintHtml so Retina print never bypasses cached media", () => {
    const html = buildTopicPrintHtml({
      topicId: 3370001,
      title: "Retina 打印图片缓存隔离测试",
      loadedPostsCount: 1,
      totalPostsCount: 1,
      posts: [
        makePost(1, {
          cookedHtml:
            '<picture><source srcset="https://linux.do/uploads/example@2x.png 2x">' +
            '<img src="blob:https://tauri.localhost/already-cached" ' +
            'srcset="https://linux.do/uploads/example@2x.png 2x" ' +
            'sizes="(max-width: 600px) 100vw, 600px" ' +
            'data-srcset="https://linux.do/uploads/example@3x.png 3x" width="320" height="180"></picture>',
        }),
      ],
    });
    expect(html).toContain('src="blob:https://tauri.localhost/already-cached"');
    expect(html).not.toContain("srcset=");
    expect(html).not.toContain("sizes=");
    expect(html).not.toContain("example@2x.png");
    expect(html).not.toContain("<source");
  });
});
