// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryMeta, TopicSummary } from "../lib/types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    toggleMaximize: vi.fn(),
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

import { HomeFeedPane } from "../components/HomeFeedPane";
import {
  clearBrowseTagSearchCache,
  normalizeBrowseTagInput,
  searchBrowseTags,
  type BrowseTagSuggestion,
} from "../lib/api";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function unmountActive(): void {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  if (activeContainer) {
    activeContainer.remove();
    activeContainer = null;
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeTopic(id: number, tags: string[]): TopicSummary {
  return {
    id,
    title: `Topic ${id}`,
    slug: `topic-${id}`,
    postsCount: 3,
    replyCount: 2,
    views: 100,
    likeCount: 5,
    highestPostNumber: 3,
    unreadPosts: 0,
    unseen: false,
    pinned: false,
    closed: false,
    archived: false,
    bookmarked: false,
    tags,
    createdAt: "2026-12-10T00:00:00Z",
    lastPostedAt: "2026-12-10T01:00:00Z",
    originalPoster: {
      userId: id,
      username: `user${id}`,
      name: `User ${id}`,
      avatarTemplate: "",
    },
  };
}

const SAMPLE_CATEGORIES: CategoryMeta[] = [
  {
    id: 4,
    name: "开发调优",
    displayName: "开发调优",
    slug: "develop",
    colorHex: "0088CC",
    description: "开发与调优讨论",
    topicCount: 1000,
    readRestricted: false,
  },
];

function renderHomeFeed(overrides: {
  selectedCategoryId?: number | null;
  selectedTag?: string | null;
  topics?: TopicSummary[];
  onSelectCategory?: ReturnType<typeof vi.fn<(catId: number | null) => void>>;
  onSelectTag?: ReturnType<typeof vi.fn<(tag: string | null) => void>>;
  onSearchTags?: (q: string) => Promise<BrowseTagSuggestion[]>;
} = {}) {
  const onSelectCategory = overrides.onSelectCategory ?? vi.fn<(catId: number | null) => void>();
  const onSelectTag = overrides.onSelectTag ?? vi.fn<(tag: string | null) => void>();
  const onSearchTags = overrides.onSearchTags ?? vi.fn(async () => []);
  activeContainer = document.createElement("div");
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);

  const props = {
    topics: overrides.topics ?? [
      makeTopic(1, ["rust", "linux"]),
      makeTopic(2, ["rust", "tauri"]),
      makeTopic(3, ["docker"]),
    ],
    categories: SAMPLE_CATEGORIES,
    currentSort: "latest" as const,
    topPeriod: "weekly" as const,
    selectedCategoryId: overrides.selectedCategoryId ?? null,
    selectedTag: overrides.selectedTag ?? null,
    selectedTopicId: null,
    isAuthorized: true,
    currentUser: {
      userId: 1,
      username: "alice",
      displayName: "Alice",
      avatarTemplate: "",
      trustLevel: 2,
    },
    unreadNotificationCount: 0,
    pendingNewCount: 0,
    isLoading: false,
    isLoadingMore: false,
    hasMore: false,
    errorMessage: null,
    loadMoreError: null,
    isCompact: false,
    readFloors: {},
    onSelectSort: vi.fn(),
    onSelectTopPeriod: vi.fn(),
    onSelectCategory,
    onSelectTag,
    onSearchTags,
    onSelectTopic: vi.fn(),
    onRefresh: vi.fn(),
    onApplyPendingNew: vi.fn(),
    onLoadMore: vi.fn(),
    onToggleCompact: vi.fn(),
    onOpenNotifications: vi.fn(),
    onOpenAuth: vi.fn(),
    onTriggerVerify: vi.fn(),
  };

  act(() => {
    activeRoot!.render(React.createElement(HomeFeedPane, props));
  });

  return { container: activeContainer, onSelectCategory, onSelectTag, onSearchTags };
}

describe("GitHub Issue #8: Desktop tag browsing & editing UX", () => {
  beforeEach(() => {
    vi.useRealTimers();
    invokeMock.mockReset();
    clearBrowseTagSearchCache();
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    unmountActive();
    vi.useRealTimers();
    clearBrowseTagSearchCache();
  });

  it("normalizes tag input by stripping surrounding whitespace and leading # while preserving inner #", () => {
    expect(normalizeBrowseTagInput("  #Claude  ")).toBe("Claude");
    expect(normalizeBrowseTagInput("###开源项目")).toBe("开源项目");
    expect(normalizeBrowseTagInput("  C#  ")).toBe("C#");
    expect(normalizeBrowseTagInput("   #   ")).toBe("");
  });

  it("searchBrowseTags uses background GET without filterForInput/limit, caches 5m with LRU + in-flight dedup, and silently falls back on 429/challenge", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T07:00:00Z"));

    let resolveFirst!: (val: any) => void;
    const firstPromise = new Promise((r) => {
      resolveFirst = r;
    });

    invokeMock.mockImplementationOnce(() => firstPromise);

    // Concurrent calls for same query (case-insensitive) share 1 in-flight request
    const p1 = searchBrowseTags("  #Claude ");
    const p2 = searchBrowseTags("claude");
    expect(invokeMock).toHaveBeenCalledTimes(1);

    const [cmd, args] = invokeMock.mock.calls[0];
    expect(cmd).toBe("site_request");
    expect(args.url).toBe("https://linux.do/tags/filter/search.json?q=Claude");
    expect(args.url).not.toContain("filterForInput");
    expect(args.url).not.toContain("limit=");
    expect(args.headers?.["Discourse-Background"]).toBe("true");

    resolveFirst({
      status: 200,
      body: JSON.stringify({
        results: [
          { id: "Claude", name: "Claude", count: 1280 },
          { id: "claude", name: "claude", count: 999 },
          { id: "claude-code", text: "claude-code", topic_count: 420 },
        ],
      }),
      isChallenge: false,
      isUnauthenticated: false,
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual([
      { name: "Claude", count: 1280 },
      { name: "claude-code", count: 420 },
    ]);
    expect(r2).toEqual(r1);

    // Cache hit within 5-minute TTL makes 0 additional IPC calls
    const r3 = await searchBrowseTags("CLAUDE");
    expect(r3).toEqual(r1);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // After 5-minute TTL expires, it re-fetches
    vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
    invokeMock.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ results: [{ name: "Claude", count: 1290 }] }),
      isChallenge: false,
      isUnauthenticated: false,
    });
    const r4 = await searchBrowseTags("claude");
    expect(r4).toEqual([{ name: "Claude", count: 1290 }]);
    expect(invokeMock).toHaveBeenCalledTimes(2);

    // 429 rate limit silently returns [] and does NOT poison cache
    invokeMock.mockResolvedValueOnce({
      status: 429,
      body: JSON.stringify({ errors: ["Too many requests"] }),
      isChallenge: false,
      isUnauthenticated: false,
    });
    expect(await searchBrowseTags("rate-limited")).toEqual([]);

    // Cloudflare challenge silently returns [] without throwing
    invokeMock.mockResolvedValueOnce({
      status: 403,
      body: "<html>Just a moment...</html>",
      isChallenge: true,
      isUnauthenticated: false,
    });
    expect(await searchBrowseTags("rate-limited")).toEqual([]);
    expect(invokeMock).toHaveBeenCalledTimes(4);

    // Empty query short-circuits with 0 IPC calls
    expect(await searchBrowseTags("   #  ")).toEqual([]);
    expect(invokeMock).toHaveBeenCalledTimes(4);
  });

  it("clicking active tag body opens inline editor prefilled with tag without clearing; only clicking × clears the tag", () => {
    const { container, onSelectTag } = renderHomeFeed({ selectedTag: "Docker" });

    const editBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-active-tag-edit-btn"]'
    );
    const clearBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-active-tag-clear-btn"]'
    );
    expect(editBtn).not.toBeNull();
    expect(clearBtn).not.toBeNull();
    expect(editBtn!.textContent).toContain("Docker");

    // Clicking tag body opens drawer prefilled & selected, NEVER clears
    act(() => {
      editBtn!.click();
    });
    expect(onSelectTag).not.toHaveBeenCalled();

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("Docker");
    expect(document.activeElement).toBe(input);

    // Clicking × button clears the active tag and closes the drawer
    act(() => {
      clearBtn!.click();
    });
    expect(onSelectTag).toHaveBeenCalledTimes(1);
    expect(onSelectTag).toHaveBeenCalledWith(null);
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();
  });

  it("edits active tag with # normalization, guards CJK IME Enter composition, submits on real Enter/button, and closes on Escape", () => {
    const { container, onSelectTag } = renderHomeFeed({ selectedTag: "Docker" });

    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="home-active-tag-edit-btn"]')!
        .click();
    });

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    )!;
    act(() => {
      setInputValue(input, "  #Claude  ");
    });

    // 1. IME composing Enter (isComposing: true) MUST NOT submit
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          isComposing: true,
        })
      );
    });
    expect(onSelectTag).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).not.toBeNull();

    // 2. IME keyCode 229 MUST NOT submit
    act(() => {
      const ev = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(ev, "keyCode", { value: 229 });
      input.dispatchEvent(ev);
    });
    expect(onSelectTag).not.toHaveBeenCalled();

    // 3. Escape closes cleanly without submitting
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(onSelectTag).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();

    // 4. Re-open and submit via Enter -> normalizes # and switches tag
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="home-active-tag-edit-btn"]')!
        .click();
    });
    const input2 = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    )!;
    act(() => {
      setInputValue(input2, "  #DeepSeek  ");
    });
    act(() => {
      input2.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(onSelectTag).toHaveBeenCalledTimes(1);
    expect(onSelectTag).toHaveBeenCalledWith("DeepSeek");
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();

    // 5. Re-open and submit via explicit 浏览 button
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="home-active-tag-edit-btn"]')!
        .click();
    });
    const input3 = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    )!;
    act(() => {
      setInputValue(input3, "#开源项目");
    });
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="home-tag-filter-submit"]')!
        .click();
    });
    expect(onSelectTag).toHaveBeenCalledTimes(2);
    expect(onSelectTag).toHaveBeenLastCalledWith("开源项目");
  });

  it("opens direct 标签 browse drawer with instant local/popular suggestions, debounces remote search (300ms), merges deduplicated counts, and stays mutually exclusive with 分类 drawer", async () => {
    vi.useFakeTimers();
    const onSearchTags = vi.fn(async (q: string): Promise<BrowseTagSuggestion[]> => {
      if (q.toLowerCase() === "rust") {
        return [
          { name: "rust", count: 2450 },
          { name: "rust-lang", count: 310 },
        ];
      }
      return [];
    });

    const { container, onSelectTag } = renderHomeFeed({
      selectedTag: null,
      onSearchTags,
    });

    const tagBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-tag-filter-btn"]'
    );
    const catBtn = container.querySelector<HTMLButtonElement>('[data-testid="home-category-filter-btn"]');
    for (const btn of [catBtn, tagBtn]) {
      expect(btn?.textContent).toBe("");
      expect(btn?.getAttribute("aria-expanded")).toBe("false");
      expect(Number(btn?.querySelector("svg")?.getAttribute("width"))).toBeGreaterThanOrEqual(16);
    }
    expect(catBtn?.getAttribute("aria-label")).toBe("展开分类筛选");
    expect(tagBtn).not.toBeNull();
    expect(catBtn).not.toBeNull();

    // Open 分类 drawer first, then open 标签 drawer -> 分类 closes cleanly
    act(() => {
      catBtn!.click();
    });
    expect(container.textContent).toContain("全部分类");

    act(() => {
      tagBtn!.click();
    });
    expect(container.textContent).not.toContain("全部分类");
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).not.toBeNull();

    // Instant zero-network suggestions: `rust` appears twice in topics so it comes first, plus popular tags
    expect(onSearchTags).not.toHaveBeenCalled();
    const suggestionButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-testid^="home-tag-suggestion-"]')
    );
    expect(suggestionButtons.length).toBeGreaterThanOrEqual(5);
    expect(suggestionButtons[0].getAttribute("data-testid")).toBe("home-tag-suggestion-rust");
    expect(
      container.querySelector('[data-testid="home-tag-suggestion-人工智能"]')
    ).not.toBeNull();

    // Rapid typing debounces remote search to 300ms
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    )!;
    act(() => {
      setInputValue(input, "r");
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    act(() => {
      setInputValue(input, "rust");
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onSearchTags).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onSearchTags).toHaveBeenCalledTimes(1);
    expect(onSearchTags).toHaveBeenCalledWith("rust");

    // Merged & deduplicated: single `rust` chip now displays remote count `2.5k`, plus `rust-lang` with `310`
    const rustChips = container.querySelectorAll('[data-testid="home-tag-suggestion-rust"]');
    expect(rustChips).toHaveLength(1);
    expect(rustChips[0].textContent).toContain("2.5k");
    const rustLangChip = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-tag-suggestion-rust-lang"]'
    );
    expect(rustLangChip).not.toBeNull();
    expect(rustLangChip!.textContent).toContain("310");

    // Opening 分类 drawer closes 标签 drawer
    act(() => {
      catBtn!.click();
    });
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();
    expect(container.textContent).toContain("全部分类");

    // Re-open 标签 drawer and click a suggestion -> calls onSelectTag and closes drawer
    act(() => {
      tagBtn!.click();
    });
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="home-tag-suggestion-rust"]')!
        .click();
    });
    expect(onSelectTag).toHaveBeenCalledTimes(1);
    expect(onSelectTag).toHaveBeenCalledWith("rust");
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();
  });

  it("clicking active category chip opens category picker panel without clearing, and clicking active tag chip opens full searchable/popular tag drawer", () => {
    vi.useFakeTimers();
    const { container, onSelectCategory, onSelectTag, onSearchTags } = renderHomeFeed({
      selectedCategoryId: 4,
      selectedTag: "Docker",
    });

    // 1. Clicking active category body opens category picker drawer (shows 全部分类), NEVER clears
    const catSwitchBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-active-category-switch-btn"]'
    );
    expect(catSwitchBtn).not.toBeNull();
    expect(catSwitchBtn!.textContent).toContain("开发调优");
    act(() => {
      catSwitchBtn!.click();
    });
    expect(onSelectCategory).not.toHaveBeenCalled();
    expect(container.textContent).toContain("全部分类");

    // Close category drawer by clicking top category toggle so active pills show again
    const topCatToggle = container.querySelector<HTMLButtonElement>('[data-testid="home-category-filter-btn"]');
    expect(topCatToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(topCatToggle).not.toBeNull();
    act(() => {
      topCatToggle!.click();
    });
    expect(container.textContent).not.toContain("全部分类");

    // 2. Clicking active tag body opens comprehensive drawer with BOTH prefilled input AND full 当前与热门标签 chips
    const tagEditBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-active-tag-edit-btn"]'
    )!;
    act(() => {
      tagEditBtn.click();
    });
    expect(onSelectTag).not.toHaveBeenCalled();
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="home-tag-filter-input"]'
    )!;
    expect(input.value).toBe("Docker");
    expect(container.textContent).toContain("当前与热门标签");
    expect(
      container.querySelector('[data-testid="home-tag-suggestion-人工智能"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="home-tag-suggestion-rust"]')
    ).not.toBeNull();

    // No premature remote search before the user edits
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(onSearchTags).not.toHaveBeenCalled();

    // Clicking active tag body while open toggles the drawer closed
    act(() => {
      tagEditBtn.click();
    });
    expect(container.querySelector('[data-testid="home-tag-filter-drawer"]')).toBeNull();

    // 3. Clicking active category × clear button clears category
    const catClearBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="home-active-category-clear-btn"]'
    )!;
    act(() => {
      catClearBtn.click();
    });
    expect(onSelectCategory).toHaveBeenCalledTimes(1);
    expect(onSelectCategory).toHaveBeenCalledWith(null);
  });
});
