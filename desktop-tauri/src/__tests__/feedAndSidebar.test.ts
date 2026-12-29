import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { HomeFeedPane } from "../components/HomeFeedPane";
import { DiscoverView } from "../screens/DiscoverScreen";
import { SideRail } from "../components/SideRail";
import { TopicReaderPane } from "../components/TopicReaderPane";
import { clearTopicDetailCache } from "../lib/cache/topicDetailCache";
import {
  countEffectivePendingTopics,
  createEmptyPendingFeedSnapshot,
  evaluatePendingFeedPoll,
  formatPendingFeedBannerText,
  resolvePendingFeedApply,
  type PendingFeedTopicItem,
} from "../lib/pendingFeedState";
import type { CategoryMeta, TopicDetailModel, TopicSummary, UserPreferences } from "../lib/types";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let activeRoot: Root | null = null;
let activeEl: HTMLDivElement | null = null;

function unmountActive(): void {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  if (activeEl) {
    activeEl.remove();
    activeEl = null;
  }
}

function mount(node: React.ReactElement): HTMLDivElement {
  unmountActive();
  activeEl = document.createElement("div");
  document.body.appendChild(activeEl);
  activeRoot = createRoot(activeEl);
  act(() => {
    activeRoot!.render(node);
  });
  return activeEl;
}

function makeTopic(overrides: Partial<TopicSummary> & { id: number; title: string }): TopicSummary {
  return {
    slug: `topic-${overrides.id}`,
    postsCount: 3,
    replyCount: 2,
    views: 120,
    likeCount: 5,
    highestPostNumber: 3,
    unreadPosts: 0,
    unseen: false,
    pinned: false,
    closed: false,
    archived: false,
    bookmarked: false,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "#3B82F6",
    tags: [],
    createdAt: "2026-12-10T08:00:00Z",
    lastPostedAt: "2026-12-10T09:00:00Z",
    originalPoster: {
      userId: 1,
      username: "author",
      name: "Author",
      avatarTemplate: "",
    },
    ...overrides,
  };
}

function makePendingItem(
  overrides: Partial<PendingFeedTopicItem> & { id: number }
): PendingFeedTopicItem {
  return {
    pinned: false,
    highestPostNumber: 1,
    postsCount: 1,
    replyCount: 0,
    views: 10,
    likeCount: 0,
    unseen: true,
    unreadPosts: 0,
    ...overrides,
  };
}

describe("Desktop UX Wave Polish (Items 3, 4, 5, 7)", () => {
  afterEach(() => {
    unmountActive();
    clearTopicDetailCache();
    clearMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Item 3: tones down pinned badges to calm neutral hairline without loud active-chip gold fill", () => {
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const pinnedTopics = [
      makeTopic({ id: 101, title: "社区公告一", pinned: true }),
      makeTopic({ id: 102, title: "社区公告二", pinned: true }),
      makeTopic({ id: 103, title: "社区公告三", pinned: true }),
      makeTopic({ id: 201, title: "普通讨论贴", pinned: false }),
    ];

    const el = mount(
      React.createElement(HomeFeedPane, {
        topics: pinnedTopics,
        categories: [],
        currentSort: "latest",
        topPeriod: "daily",
        selectedCategoryId: null,
        selectedTag: null,
        selectedTopicId: null,
        isAuthorized: true,
        currentUser: { userId: 7, username: "reader", displayName: "Reader", avatarTemplate: "", trustLevel: 2 },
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
        onSelectTopPeriod: vi.fn(),
        onSelectCategory: vi.fn(),
        onSelectTag: vi.fn(),
        onSelectTopic: vi.fn(),
        onRefresh: vi.fn(),
        onApplyPendingNew: vi.fn(),
        onLoadMore: vi.fn(),
        onToggleCompact: vi.fn(),
        onOpenSearch: vi.fn(),
        onOpenNotifications: vi.fn(),
        onOpenAuth: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );

    // Home feed header must NOT render a duplicate inline search box (SideRail already has 搜索 + ⌘K)
    expect(el.textContent).not.toContain("搜索话题、标签或用户");

    const collapsedBadge = el.querySelector<HTMLButtonElement>('[data-pinned-badge="1"]')!;
    expect(collapsedBadge).not.toBeNull();
    expect(collapsedBadge.textContent).toContain("3 置顶");
    expect(collapsedBadge.style.backgroundColor).not.toContain("--active-chip-bg");
    expect(collapsedBadge.style.color).toBe("var(--ink-secondary)");
    expect(collapsedBadge.style.border).toContain("0.5px solid");

    // Expand pinned bar and verify expanded badges use the same quiet neutral styling
    act(() => {
      collapsedBadge.click();
    });
    const expandedBadges = Array.from(el.querySelectorAll<HTMLElement>('[data-pinned-badge="1"]'));
    expect(expandedBadges).toHaveLength(3);
    for (const badge of expandedBadges) {
      expect(badge.textContent).toContain("置顶");
      expect(badge.style.backgroundColor).not.toContain("--active-chip-bg");
      expect(badge.style.color).toBe("var(--ink-secondary)");
      expect(badge.style.border).toContain("0.5px solid");
    }
  });

  it("Item 5: places 热门话题 as the very first section on DiscoverView", async () => {
    mockWindows("main");
    mockIPC((cmd, args: any) => {
      if (cmd === "discourse_call" && args?.op === "fetch_topic_feed") {
        return {
          topics: [{ id: 88, title: "今日热榜第一帖", postsCount: 15, views: 500 }],
          hasMore: false,
        };
      }
      if (cmd === "site_request") {
        return { status: 200, body: "{}" };
      }
      return {};
    });

    const categories: CategoryMeta[] = [
      {
        id: 4,
        name: "开发调优",
        displayName: "开发调优",
        slug: "develop",
        colorHex: "3B82F6",
        description: "",
        readRestricted: false,
      },
    ];
    const el = mount(
      React.createElement(DiscoverView, {
        categories,
        isAuthorized: true,
        onSelectTopic: vi.fn(),
        onSelectCategoryInHome: vi.fn(),
        onSelectTagInHome: vi.fn(),
        onOpenGlobalSearch: vi.fn(),
        onOpenPortalUrl: vi.fn(),
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const sections = Array.from(
      el.querySelectorAll<HTMLElement>('[data-discover-container="1"] > section')
    );
    expect(sections.length).toBe(4);
    expect(sections.map((s) => s.dataset.discoverSection)).toEqual([
      "hot-topics",
      "categories",
      "tags",
      "ecosystem",
    ]);
    expect(sections[0].textContent).toContain("热门话题");
    expect(sections[0].textContent).toContain("今日");
    expect(sections[0].textContent).toContain("本周");
  });

  it("Item 4: removes SideRail protruding ear and supports smooth centered collapse for both left and right panes", async () => {
    // SideRail never renders the removed protruding curved `<` ear
    const railEl = mount(
      React.createElement(SideRail, {
        currentTab: "HOME",
        isDark: true,
        unreadCount: 0,
        isMacos: true,
        onSelectTab: vi.fn(),
        onPublishClick: vi.fn(),
        onToggleTheme: vi.fn(),
      })
    );
    expect(railEl.innerHTML).not.toContain("lindo-feed-ear-fill");
    expect(railEl.querySelector('[aria-label="收起话题流"]')).toBeNull();
    expect(railEl.querySelector("aside")?.className).toContain("lindo-hairline-r");

    // Full App wide-layout split collapse & auto-restore flow
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("innerWidth", 1440);
    const topics = [
      { id: 501, title: "分屏收起测试话题一" },
      { id: 502, title: "分屏收起测试话题二" },
    ];
    mockWindows("main");
    let latestFetchCount = 0;
    mockIPC(
      (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: { username: "reader", userId: 7 },
              preferences: {
                appearance: "dark",
                themeOption: "WARM_ORANGE",
                fontScale: 1,
                splitFraction: 0.42,
                compactFeed: true,
                defaultSearchExpanded: true,
                enableAnimations: true,
              } satisfies UserPreferences,
            },
          };
        }
        if (cmd === "discourse_call") {
          const p = args?.params ?? {};
          if (args?.op === "fetch_topic_feed" && p.sort === "latest") {
            latestFetchCount += 1;
            return {
              topics: topics.map((t) => ({ id: t.id, title: t.title, postsCount: 1 })),
              hasMore: false,
            };
          }
          if (args?.op === "fetch_topic_detail") {
            const matched = topics.find((t) => t.id === Number(p.topicId));
            if (matched) {
              return {
                id: matched.id,
                title: matched.title,
                postsCount: 1,
                stream: [matched.id],
                posts: [{ id: matched.id, topicId: matched.id, postNumber: 1, username: "reader", cooked: "<p>正文</p>" }],
              };
            }
          }
          if (args?.op === "fetch_site_categories") {
            return { source: "site", canCreateTag: false, categories: [], rawRoot: {} };
          }
          if (args?.op === "fetch_notifications_page") {
            return { items: [], nextPageUrl: null, avatarWarmups: [] };
          }
          return {};
        }
        if (cmd === "site_request") {
          return { status: 200, body: "{}" };
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    const appEl = mount(React.createElement(App));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    // 0. No topic open on first launch -> right reader pane defaults to COLLAPSED (feed centered);
    //    the user can manually expand it from the same top-right header button.
    const leftPane = () => appEl.querySelector<HTMLElement>('[data-pane="left"]')!;
    const rightPane = () => appEl.querySelector<HTMLElement>('[data-pane="right"]')!;
    expect(rightPane().dataset.collapsed).toBe("true");
    expect(leftPane().dataset.centered).toBe("true");
    const expandRightBtn = appEl.querySelector<HTMLButtonElement>('button[aria-label="展开右侧阅读栏"]')!;
    expect(expandRightBtn).not.toBeNull();
    await act(async () => {
      expandRightBtn.click();
    });
    expect(rightPane().dataset.collapsed).toBe("false");
    expect(leftPane().dataset.centered).toBe("false");

    // Given the split view is open, the divider is keyboard-operable and exposes its current ratio.
    const splitDivider = appEl.querySelector<HTMLElement>('[role="separator"]')!;
    expect(splitDivider.tabIndex).toBe(0);
    expect(splitDivider.getAttribute("aria-valuenow")).toBe("42");
    expect(splitDivider.getAttribute("aria-valuetext")).toBe("左侧话题流 42%");
    await act(async () => {
      splitDivider.focus();
      splitDivider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(splitDivider.getAttribute("aria-valuenow")).toBe("44");
    expect(splitDivider.getAttribute("aria-valuetext")).toBe("左侧话题流 44%");
    await act(async () => {
      splitDivider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(splitDivider.getAttribute("aria-valuenow")).toBe("39");
    await act(async () => {
      splitDivider.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(splitDivider.getAttribute("aria-valuenow")).toBe("28");
    await act(async () => {
      splitDivider.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(splitDivider.getAttribute("aria-valuenow")).toBe("62");

    // 1. Collapse right reader from top-right feed header button (Shot 1 red box)
    const collapseRightBtn = appEl.querySelector<HTMLButtonElement>('button[aria-label="收起右侧阅读栏"]')!;
    expect(collapseRightBtn).not.toBeNull();
    await act(async () => {
      collapseRightBtn.click();
    });

    expect(rightPane().dataset.collapsed).toBe("true");
    expect(leftPane().dataset.centered).toBe("true");
    expect(leftPane().style.width).toBe("100%");
    expect(appEl.querySelector('[role="separator"]')).toBeNull();
    const centeredTrack = leftPane().querySelector<HTMLElement>(".lindo-feed-centered-track")!;
    expect(centeredTrack.style.maxWidth).toBe("820px");

    // 2. Clicking a topic in centered feed-only mode smoothly restores split view
    const topicRow = appEl.querySelector<HTMLElement>('[data-topic-id="501"]')!;
    await act(async () => {
      topicRow.click();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(rightPane().dataset.collapsed).toBe("false");
    expect(leftPane().dataset.centered).toBe("false");
    expect(appEl.querySelector('[role="separator"]')).not.toBeNull();

    // 3. Collapse left feed from Reader secondary bar next to 浏览器打开 (Shot 4 red box)
    const moreBtn = appEl.querySelector<HTMLButtonElement>('button[title="更多操作"]')!;
    expect(moreBtn).not.toBeNull();
    await act(async () => {
      moreBtn.click();
    });
    const secondaryCollapseLeft = Array.from(appEl.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "收起左侧栏"
    )!;
    expect(secondaryCollapseLeft).toBeTruthy();
    await act(async () => {
      secondaryCollapseLeft.click();
    });
    expect(leftPane().dataset.collapsed).toBe("true");
    expect(leftPane().style.width).toBe("0px");
    expect(rightPane().dataset.centered).toBe("true");
    expect(rightPane().dataset.collapsed).toBe("false");

    // 4. Restore left feed directly from the always-visible Reader top-left button
    const expandLeftBtn = appEl.querySelector<HTMLButtonElement>('button[aria-label="展开左侧列表"]')!;
    expect(expandLeftBtn).not.toBeNull();
    await act(async () => {
      expandLeftBtn.click();
    });
    expect(leftPane().dataset.collapsed).toBe("false");
    expect(rightPane().dataset.centered).toBe("false");

    // 5. Keyboard shortcut Cmd+Shift+\ toggles right collapse; Cmd+\ toggles left collapse
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", metaKey: true, shiftKey: true, bubbles: true }));
    });
    expect(rightPane().dataset.collapsed).toBe("true");
    expect(leftPane().dataset.collapsed).toBe("false");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", metaKey: true, bubbles: true }));
    });
    // Mutually exclusive: collapsing left automatically un-collapses right
    expect(leftPane().dataset.collapsed).toBe("true");
    expect(rightPane().dataset.collapsed).toBe("false");

    // 6. Directional Cmd+ArrowRight / Cmd+ArrowLeft 3-state folding:
    // Left-folded -> Cmd+ArrowRight restores 2-pane Split
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("false");
    expect(rightPane().dataset.collapsed).toBe("false");

    // Split -> Cmd+ArrowRight folds right reader (Feed centered)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("false");
    expect(rightPane().dataset.collapsed).toBe("true");

    // Right-folded -> Cmd+ArrowLeft restores 2-pane Split
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("false");
    expect(rightPane().dataset.collapsed).toBe("false");

    // Split -> Cmd+ArrowLeft folds left feed (Reader centered)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("true");
    expect(rightPane().dataset.collapsed).toBe("false");

    // Editable input focus MUST preserve native Cmd+Arrow cursor movement without toggling panes
    const tempInput = document.createElement("input");
    document.body.appendChild(tempInput);
    tempInput.focus();
    await act(async () => {
      tempInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("true");
    tempInput.remove();

    // Restore split via Cmd+ArrowRight
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true, bubbles: true }));
    });
    expect(leftPane().dataset.collapsed).toBe("false");
    expect(rightPane().dataset.collapsed).toBe("false");

    // 7. Issue #6: Double-clicking 首页 in SideRail refreshes the Home feed (single click only scrolls to top)
    const homeBtn = appEl.querySelector<HTMLButtonElement>('button[title*="首页（双击"]')!;
    expect(homeBtn).not.toBeNull();
    const beforeClicks = latestFetchCount;
    await act(async () => {
      homeBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(latestFetchCount).toBe(beforeClicks);
    await act(async () => {
      homeBtn.click();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(latestFetchCount).toBeGreaterThan(beforeClicks);
  });

  it("Item 7: formats sort-specific banners and tracks newly arrived topics on an empty 新帖/未读 list", () => {
    expect(formatPendingFeedBannerText("latest", 0)).toBe("");
    expect(formatPendingFeedBannerText("latest", 12)).toBe("12 条新动态");
    expect(formatPendingFeedBannerText("latest", 120)).toBe("99+ 条新动态");
    expect(formatPendingFeedBannerText("new", 4)).toBe("4 篇新帖");
    expect(formatPendingFeedBannerText("unread", 7)).toBe("7 条未读更新");

    const freshNewTopics = [
      makePendingItem({ id: 9001, postsCount: 1, highestPostNumber: 1 }),
      makePendingItem({ id: 9002, postsCount: 1, highestPostNumber: 1 }),
    ];

    // Default behavior (unloaded list) stays safe and returns 0
    const blocked = evaluatePendingFeedPoll(
      createEmptyPendingFeedSnapshot(),
      [],
      freshNewTopics,
      1000
    );
    expect(countEffectivePendingTopics(blocked, [])).toBe(0);

    // Loaded empty 新帖/未读 list with allowEmptyCurrent=true detects newly posted topics
    const detected = evaluatePendingFeedPoll(
      createEmptyPendingFeedSnapshot(),
      [],
      freshNewTopics,
      1000,
      { allowEmptyCurrent: true }
    );
    expect(countEffectivePendingTopics(detected, [])).toBe(2);

    // Applying instant snapshot populates empty list cleanly
    const applied = resolvePendingFeedApply(detected, [], 5000);
    expect(applied.kind).toBe("apply_instant");
    if (applied.kind === "apply_instant") {
      expect(applied.nextTopics.map((t) => t.id)).toEqual([9001, 9002]);
      expect(applied.resetPageToZero).toBe(true);
    }
  });

  it("Item 7: renames 最新 -> 动态, preserves 新帖, refreshes on active-tab click, and fetches fresh 新帖 on switch", async () => {
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("innerWidth", 1280);
    let latestCalls = 0;
    let newCalls = 0;
    mockWindows("main");
    mockIPC(
      (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: { username: "reader", userId: 7 },
            },
          };
        }
        if (cmd === "discourse_call") {
          const p = args?.params ?? {};
          if (args?.op === "fetch_topic_feed") {
            if (p.sort === "latest") {
              latestCalls += 1;
              return {
                topics: [{ id: 1000 + latestCalls, title: `动态第 ${latestCalls} 轮话题`, postsCount: 1 }],
                hasMore: false,
              };
            }
            if (p.sort === "new") {
              newCalls += 1;
              return {
                topics: [{ id: 2000 + newCalls, title: `新帖第 ${newCalls} 轮话题`, postsCount: 1 }],
                hasMore: false,
              };
            }
          }
          if (args?.op === "fetch_site_categories") {
            return { source: "site", canCreateTag: false, categories: [], rawRoot: {} };
          }
          if (args?.op === "fetch_notifications_page") {
            return { items: [], nextPageUrl: null, avatarWarmups: [] };
          }
          return {};
        }
        if (cmd === "site_request") {
          return { status: 200, body: "{}" };
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    const appEl = mount(React.createElement(App));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    const findTab = (label: string) =>
      Array.from(appEl.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === label
      );

    expect(findTab("最新")).toBeUndefined();
    const activityTab = findTab("动态")!;
    const newTab = findTab("新帖")!;
    expect(activityTab).toBeTruthy();
    expect(newTab).toBeTruthy();
    expect(activityTab.title).toContain("回复");
    expect(newTab.title).toContain("尚未浏览");
    expect(latestCalls).toBe(1);

    // Clicking active 动态 tab opens dropdown; clicking active 按回复 triggers fresh live reload
    const scroller = appEl.querySelector<HTMLElement>(".lindo-scroll");
    if (scroller) scroller.scrollTo = vi.fn();
    await act(async () => {
      activityTab.click();
    });
    expect(document.body.querySelector('[data-testid="latest-subfilter-dropdown-menu"]')).toBeTruthy();
    const activityOption = document.body.querySelector<HTMLButtonElement>('[data-testid="latest-subfilter-activity"]')!;
    expect(activityOption).toBeTruthy();
    await act(async () => {
      activityOption.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(latestCalls).toBe(2);
    expect(appEl.textContent).toContain("动态第 2 轮话题");

    // Switching to 新帖 fetches /new.json fresh; clicking active 新帖 opens dropdown and 全部新帖 refreshes again
    await act(async () => {
      newTab.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(newCalls).toBe(1);
    expect(appEl.textContent).toContain("新帖第 1 轮话题");

    await act(async () => {
      newTab.click();
    });
    expect(document.body.querySelector('[data-testid="latest-subfilter-dropdown-menu"]')).toBeTruthy();
    const allNewOption = document.body.querySelector<HTMLButtonElement>('[data-testid="latest-subfilter-activity"]')!;
    expect(allNewOption).toBeTruthy();
    await act(async () => {
      allNewOption.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(newCalls).toBe(2);
    expect(appEl.textContent).toContain("新帖第 2 轮话题");
  });

  it("Item 4: TopicReaderPane keeps toolbar.textContent clean when onToggleFeedCollapse is provided", () => {
    const summary = makeTopic({ id: 777, title: "阅读器工具栏测试" });
    const detail: TopicDetailModel = {
      id: 777,
      title: "阅读器工具栏测试",
      categoryId: 4,
      categoryName: "开发调优",
      categoryColorHex: "#3B82F6",
      tags: [],
      postsCount: 1,
      views: 42,
      likeCount: 0,
      bookmarked: false,
      closed: false,
      archived: false,
      notificationLevel: 1,
      streamIds: [7771],
      opUsername: "author",
      hasSummary: false,
      posts: [
        {
          id: 7771,
          topicId: 777,
          postNumber: 1,
          username: "author",
          displayName: "Author",
          avatarTemplate: "",
          trustLevel: 2,
          isModerator: false,
          isAdmin: false,
          cookedHtml: "<p>测试正文</p>",
          createdAt: "2026-12-10T08:00:00Z",
          likeCount: 0,
          liked: false,
          bookmarked: false,
          replyCount: 0,
          reactions: [],
          boosts: [],
          polls: [],
          canEdit: false,
          canDelete: false,
          acceptedAnswer: false,
          canAcceptAnswer: false,
        },
      ],
    };
    const onToggleFeedCollapse = vi.fn();
    const onCloseTopic = vi.fn();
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
        currentUser: { userId: 7, username: "reader", displayName: "Reader", avatarTemplate: "", trustLevel: 2 },
        showBackButton: false,
        feedCollapsed: false,
        onToggleFeedCollapse,
        onBack: vi.fn(),
        onCloseTopic,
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
      })
    );

    const header = el.querySelector("header")!;
    expect(header.textContent).toBe("话题");
    const toggleBtn = header.querySelector<HTMLButtonElement>('button[aria-label="收起左侧列表"]')!;
    const titleRegion = header.querySelector<HTMLElement>('[data-reader-title-region="1"]')!;
    const closeBtn = header.querySelector<HTMLButtonElement>('button[aria-label="关闭当前帖子"]')!;
    expect(toggleBtn).not.toBeNull();
    expect(titleRegion).not.toBeNull();
    expect(closeBtn).not.toBeNull();
    // Collapse-left button matches the clean transparent close icon button (no circular hover bg)
    expect(toggleBtn.className).toContain("lindo-reader-close");
    expect(toggleBtn.className).not.toContain("lindo-interactive");
    expect(toggleBtn.className).not.toContain("rounded-full");
    // Close button sits on the right end of the title pill, after the flex-1 min-w-0 title region
    expect(titleRegion.className).toContain("flex-1");
    expect(titleRegion.className).toContain("min-w-0");
    expect(Boolean(toggleBtn.compareDocumentPosition(titleRegion) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(titleRegion.compareDocumentPosition(closeBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    act(() => {
      toggleBtn.click();
      closeBtn.click();
    });
    expect(onToggleFeedCollapse).toHaveBeenCalledOnce();
    expect(onCloseTopic).toHaveBeenCalledOnce();
  });
});
