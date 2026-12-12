import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { App } from "../App";
import { OpenTopicBar } from "../components/OpenTopicBar";
import { clearTopicDetailCache } from "../lib/api";
import { discoverSectionOrder, navigationOrder } from "../lib/customization";
import type { TopicSummary, UserPreferences } from "../lib/types";

it("repairs older orders without hiding or duplicating navigation actions", () => {
  expect(navigationOrder(["MESSAGES", "obsolete", "MESSAGES"])).toEqual([
    "MESSAGES", "HOME", "DISCOVER", "PUBLISH", "SEARCH", "PROFILE",
  ]);
});

it("defaults and repairs discover section order without dropping or duplicating sections", () => {
  expect(discoverSectionOrder()).toEqual(["hot-topics", "categories", "tags", "ecosystem"]);
  expect(discoverSectionOrder(["ecosystem", "obsolete", "ecosystem", "tags"])).toEqual([
    "ecosystem",
    "tags",
    "hot-topics",
    "categories",
  ]);
});

it("applies customization immediately, drops background tabs on disable, and reloads preferences", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class {
    observe() {} unobserve() {} disconnect() {}
  });
  let saved: UserPreferences | undefined;
  let topicReads = 0;
  const topics = [{id: 711, title: "话题甲"}, {id: 712, title: "话题乙"}];
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") return { platform: "macos", isAuthorized: true, state: {
      currentUser: { username: "reader", userId: 7 }, preferences: saved,
    } };
    if (command === "save_preferences") { saved = args.preferences; return; }
    if (command === "site_request") {
      const path = new URL(args.url).pathname;
      const topic = topics.find(t => path.startsWith("/t/" + t.id));
      if (topic) topicReads++;
      const body = path === "/latest.json" ? {topic_list: {topics}} : topic ? {
        ...topic, posts_count: 1, post_stream: {stream: [topic.id], posts: [
          {id: topic.id, post_number: 1, username: "reader", cooked: "<p>正文</p>"},
        ]},
      } : {};
      return {status: 200, body: JSON.stringify(body)};
    }
    return {};
  }, { shouldMockEvents: true });
  const el = document.body.appendChild(document.createElement("div"));
  let root = createRoot(el);
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent === label)!;
  const click = async (target: HTMLElement) => { expect(target).toBeTruthy(); await act(async () => target.click()); };
  const read = async (id: number) => click(el.querySelector<HTMLElement>(`[data-topic-id="${id}"]`)!);
  const settings = async () => { await click(button("我的")); await click(button("佬友定制")); };
  const bar = () => el.querySelector('nav[aria-label="打开的帖子"]');
  try {
    await act(async () => root.render(React.createElement(App)));
    expect(el.textContent).not.toContain("真诚 · 友善 · 团结 · 专业");
    await read(711);
    expect(bar()).toBeNull();
    await settings();
    const settingsText = el.textContent ?? "";
    expect(settingsText.indexOf("定制")).toBeGreaterThan(-1);
    expect(settingsText.indexOf("定制")).toBeLessThan(settingsText.indexOf("佬友定制"));
    expect(settingsText.indexOf("佬友定制")).toBeLessThan(settingsText.indexOf("通用"));
    expect(button("显示首页标语").getAttribute("aria-checked")).toBe("false");
    expect(button("保留多个打开的帖子").getAttribute("aria-checked")).toBe("false");
    await click(button("显示首页标语"));
    await click(button("保留多个打开的帖子"));
    expect(el.querySelector("[data-nav-item]")).toBeNull();
    const editOrder = el.querySelector<HTMLButtonElement>('button[aria-label="导航顺序"]')!;
    expect(editOrder.getAttribute("aria-expanded")).toBe("false");
    expect(editOrder.textContent).toContain("首页 · 发现 · 发布");
    await click(editOrder);
    const publish = el.querySelector('[data-nav-item="PUBLISH"] button')!;
    const discover = el.querySelector('[data-nav-item="DISCOVER"]')!;
    const list = publish.closest("ul")!;
    list.setPointerCapture = vi.fn();
    const row = publish.closest("li")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ height: 40 } as DOMRect);
    const pointer = async (type: string, target: Element, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientY: y });
      Object.defineProperty(event, "pointerId", { value: 1 });
      await act(async () => { target.dispatchEvent(event); });
    };
    await pointer("pointerdown", publish, 100);
    await pointer("pointermove", list, 66);
    expect(row.dataset.dragging).toBe("true");
    expect((discover as HTMLElement).style.transform).toBe("translateY(200%)");
    expect(saved?.navOrder).toBeUndefined();
    await pointer("pointercancel", list, 66);
    expect(row.dataset.dragging).toBe("false");
    expect((discover as HTMLElement).style.transform).toBe("translateY(100%)");
    await pointer("pointerdown", publish, 100);
    await pointer("pointermove", list, 66);
    await pointer("pointerup", list, 66);
    expect(saved?.navOrder).toEqual(["HOME", "PUBLISH", "DISCOVER", "MESSAGES", "SEARCH", "PROFILE"]);
    await click(editOrder);
    expect(editOrder.textContent).toContain("首页 · 发布 · 发现");
    await click(button("首页"));
    expect(el.textContent).toContain("真诚 · 友善 · 团结 · 专业");
    expect(bar()?.textContent).toContain("话题甲");
    await read(712);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    clearTopicDetailCache();
    const beforeSwitch = topicReads;
    const openA = bar()!.querySelector<HTMLButtonElement>('[title="话题甲"]')!;
    await click(openA);
    expect(bar()?.querySelector('[aria-current="page"]')?.textContent).toBe("话题甲");
    expect(el.querySelector('.lindo-reader-scroll [data-floor="1"]')).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    expect(topicReads).toBe(beforeSwitch);
    await settings();
    await click(button("保留多个打开的帖子"));
    await click(button("首页"));
    expect(bar()).toBeNull();
    expect(el.querySelector('[data-selected="true"]')?.getAttribute("data-topic-id")).toBe("711");
    await settings();
    await click(button("保留多个打开的帖子"));
    await click(button("首页"));
    expect(bar()?.textContent).toBe("话题甲");
    const closeTopic = (name: string) => click(bar()!.querySelector<HTMLButtonElement>(`[aria-label="关闭帖子：${name}"]`)!);
    await read(712);
    await closeTopic("话题甲");
    expect(bar()?.querySelector('[aria-current="page"]')?.textContent).toBe("话题乙");
    await read(711);
    const pressW = async (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true, ...init });
      await act(async () => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    await pressW({metaKey:true,repeat:true});
    await pressW({metaKey:true,shiftKey:true});
    await pressW({metaKey:true,isComposing:true});
    expect(bar()?.querySelector('[aria-current="page"]')?.textContent).toBe("话题甲");
    expect(await pressW({metaKey:true})).toBe(true);
    expect(bar()?.querySelector('[aria-current="page"]')?.textContent).toBe("话题乙");
    await act(async () => { window.dispatchEvent(new Event("lindo:close-tab", {cancelable:true})); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 210)); });
    expect(bar()).toBeNull();
    expect(el.querySelector('[data-selected="true"][data-topic-id]')).toBeNull();
    await read(711);
    expect(bar()?.querySelector('[aria-current="page"]')?.textContent).toBe("话题甲");
    await act(async () => root.unmount());
    root = createRoot(el);
    await act(async () => root.render(React.createElement(App)));
    const rail = Array.from(el.querySelectorAll("aside button")).slice(0, 6).map(b => b.textContent);
    expect(rail).toEqual(["首页", "发布", "发现", "消息", "搜索", "我的"]);
    expect(el.textContent).toContain("真诚 · 友善 · 团结 · 专业");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    clearMocks();
    vi.unstubAllGlobals();
  }
});


it("reveals the whole selected chip when the reader opens before its tab is registered", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const first = { id: 1, title: "甲" } as TopicSummary;
  const second = { id: 2, title: "乙" } as TopicSummary;
  const render = (topics: TopicSummary[]) => act(async () => {
    root.render(React.createElement(OpenTopicBar, {
      topics, activeId: second.id, onSelect: () => {}, onRemove: () => {},
    }));
  });
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    if (this.classList.contains("lindo-tab-viewport")) return new DOMRect(0, 0, 220, 40);
    if (this.dataset.active === "true") return new DOMRect(190, 0, 160, 40);
    return new DOMRect();
  });
  try {
    await render([first]);
    const viewport = el.querySelector<HTMLElement>(".lindo-tab-viewport")!;
    expect(viewport.scrollLeft).toBe(0);
    await render([first, second]);
    expect(viewport.scrollLeft).toBeGreaterThanOrEqual(130);
  } finally {
    await act(async () => root.unmount());
    rect.mockRestore();
    vi.unstubAllGlobals();
    el.remove();
  }
});

it("respects the saved first-topic preference and keeps an explicitly closed reader empty", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("innerWidth", 1200);
  const topics = [
    { id: 901, title: "置顶公告", pinned: true },
    { id: 902, title: "第一篇普通话题" },
    { id: 903, title: "另一篇话题" },
  ];
  let preferences: UserPreferences | undefined;
  const detailRequests: number[] = [];
  let feedReads = 0;
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") return { platform: "macos", isAuthorized: true,
      state: { currentUser: { username: "reader", userId: 7 }, preferences } };
    if (command === "save_preferences") { preferences = args.preferences; return; }
    if (command !== "site_request") return {};
    const path = new URL(args.url).pathname;
    if (path === "/latest.json") feedReads++;
    const topic = topics.find(t => path === `/t/${t.id}.json`);
    if (topic) detailRequests.push(topic.id);
    const body = path === "/latest.json" ? { topic_list: { topics } } : topic ? {
      ...topic, posts_count: 1, post_stream: { stream: [topic.id], posts: [
        { id: topic.id, post_number: 1, username: "reader", cooked: "<p>正文</p>" },
      ] },
    } : {};
    return {status: 200, body: JSON.stringify(body)};
  }, { shouldMockEvents: true });
  const el = document.body.appendChild(document.createElement("div"));
  let root = createRoot(el);
  const select = (selector: string) => el.querySelector<HTMLButtonElement>(selector);
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent === label);
  const click = async (target: HTMLElement | null | undefined) => {
    expect(target).toBeTruthy();
    await act(async () => target!.click());
  };
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  const empty = () => el.textContent?.includes("选一篇帖子，开始阅读");
  const current = () => select('[data-topic-id][data-selected="true"]')?.dataset.topicId;
  const close = () => click(select('[aria-label="关闭当前帖子"]'));
  const toggle = async () => {
    await click(button("我的"));
    await click(button("佬友定制"));
    await click(button("自动打开首页第一帖"));
    await click(button("首页"));
  };
  try {
    clearTopicDetailCache();
    await act(async () => root.render(React.createElement(App)));
    await settle();
    expect(empty()).toBe(true);
    expect(current()).toBeUndefined();
    expect(detailRequests).toEqual([]);
    await toggle();
    await settle();
    expect(preferences?.autoOpenFirstTopic).toBe(true);
    expect(current()).toBe("902");
    expect(detailRequests).toContain(902);
    expect(select('nav[aria-label="打开的帖子"]')).toBeNull();
    await close();
    const feedScroller = select('[data-topic-id="902"]')!.closest<HTMLElement>(".lindo-scroll")!;
    feedScroller.scrollTo = vi.fn();
    const beforeRefresh = feedReads;
    await click(select('[title="刷新列表 (⌘R)"]'));
    expect(feedReads).toBeGreaterThan(beforeRefresh);
    await settle();
    expect(current()).toBeUndefined();
    expect(empty()).toBe(true);
    expect(el.querySelector('img[src*="lindo_mascot_reading"]')).toBeTruthy();

    await toggle();
    expect(preferences?.autoOpenFirstTopic).toBe(false);
    await act(async () => root.unmount());
    clearTopicDetailCache();
    detailRequests.length = 0;
    root = createRoot(el);
    await act(async () => root.render(React.createElement(App)));
    await settle();
    expect(empty()).toBe(true);
    expect(detailRequests).toEqual([]);
    await click(select('[data-topic-id="903"]'));
    expect(current()).toBe("903");
    await close();
    await toggle();
    await settle();
    expect(current()).toBe("902");
    await toggle();
    expect(current()).toBe("902");
    await close();

    vi.stubGlobal("innerWidth", 720);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    await toggle();
    await settle();
    expect(current()).toBeUndefined();
    await click(select('[data-topic-id="903"]'));
    await close();
    expect(select('[aria-label="关闭当前帖子"]')).toBeNull();
    expect(select('[data-topic-id="903"]')).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    clearTopicDetailCache();
    clearMocks();
    vi.unstubAllGlobals();
  }
});

it("reorders Discover sections live from 佬友定制, persists via save_preferences, and resets to default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  let saved: UserPreferences | undefined;
  mockWindows("main");
  mockIPC((command, args: any) => {
    if (command === "bootstrap_state") {
      return {
        platform: "macos",
        isAuthorized: true,
        state: {
          currentUser: { username: "reader", userId: 7 },
          preferences: saved,
        },
      };
    }
    if (command === "save_preferences") {
      saved = args.preferences;
      return;
    }
    if (command === "site_request") {
      return {
        status: 200,
        body: JSON.stringify({
          topic_list: { topics: [{ id: 801, title: "热门示例话题", posts_count: 10, views: 500 }] },
        }),
      };
    }
    return {};
  }, { shouldMockEvents: true });

  const el = document.body.appendChild(document.createElement("div"));
  let root = createRoot(el);
  const button = (label: string) =>
    Array.from(el.querySelectorAll("button")).find((b) => b.textContent === label)!;
  const click = async (target: HTMLElement) => {
    expect(target).toBeTruthy();
    await act(async () => target.click());
  };
  const discoverOrderInDom = () =>
    Array.from(el.querySelectorAll<HTMLElement>("[data-discover-section]")).map(
      (s) => s.dataset.discoverSection
    );

  try {
    await act(async () => root.render(React.createElement(App)));
    // 1. Default Discover section order has 热门话题 first
    await click(button("发现"));
    expect(discoverOrderInDom()).toEqual(["hot-topics", "categories", "tags", "ecosystem"]);

    // 2. Open 我的 -> 佬友定制 -> 发现页板块顺序
    await click(button("我的"));
    await click(button("佬友定制"));
    const orderToggle = el.querySelector<HTMLButtonElement>('button[aria-label="发现页板块顺序"]')!;
    expect(orderToggle).toBeTruthy();
    expect(orderToggle.getAttribute("aria-expanded")).toBe("false");
    expect(orderToggle.textContent).toContain("热门话题 · 社区版块 · 热门标签 · 官方生态");
    await click(orderToggle);

    // 3. Reorder via pointer drag (drag 热门标签 from index 2 up to index 0)
    const tagsBtn = el.querySelector('[data-discover-order-item="tags"] button')!;
    const list = tagsBtn.closest("ul")!;
    list.setPointerCapture = vi.fn();
    const row = tagsBtn.closest("li")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ height: 40 } as DOMRect);
    const pointer = async (type: string, target: Element, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientY: y });
      Object.defineProperty(event, "pointerId", { value: 2 });
      await act(async () => {
        target.dispatchEvent(event);
      });
    };
    await pointer("pointerdown", tagsBtn, 160);
    await pointer("pointermove", list, 80);
    await pointer("pointerup", list, 80);

    expect(saved?.discoverSectionOrder).toEqual(["tags", "hot-topics", "categories", "ecosystem"]);

    // 4. Also reorder via keyboard ArrowUp on ecosystem (index 3 -> index 2)
    const ecoBtn = el.querySelector<HTMLButtonElement>(
      '[data-discover-order-item="ecosystem"] button'
    )!;
    await act(async () => {
      ecoBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(saved?.discoverSectionOrder).toEqual(["tags", "hot-topics", "ecosystem", "categories"]);

    // 5. Switch to 发现 immediately (no reload) -> DOM order reflects customized order live!
    await click(button("发现"));
    expect(discoverOrderInDom()).toEqual(["tags", "hot-topics", "ecosystem", "categories"]);

    // 6. Remount App -> saved discoverSectionOrder persists across restart
    await act(async () => root.unmount());
    root = createRoot(el);
    await act(async () => root.render(React.createElement(App)));
    await click(button("发现"));
    expect(discoverOrderInDom()).toEqual(["tags", "hot-topics", "ecosystem", "categories"]);

    // 7. Reset back to default order via 恢复默认顺序
    await click(button("我的"));
    await click(button("佬友定制"));
    await click(el.querySelector<HTMLButtonElement>('button[aria-label="发现页板块顺序"]')!);
    await click(button("恢复默认顺序"));
    expect(saved?.discoverSectionOrder).toEqual(["hot-topics", "categories", "tags", "ecosystem"]);
    await click(button("发现"));
    expect(discoverOrderInDom()).toEqual(["hot-topics", "categories", "tags", "ecosystem"]);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    clearMocks();
    vi.unstubAllGlobals();
  }
});
