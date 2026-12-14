// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const { listeners, invokeMock } = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: async (name: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ startDragging: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { App } from "../App";
import { HomeFeedPane } from "../components/HomeFeedPane";
import { MessagesView, NetworkRoutingSetting } from "../components/SecondaryScreens";
import { TopicReaderPane } from "../components/TopicReaderPane";
import { clearTopicDetailCache, fetchPostReplies, fetchTopicDetail, fetchTopicFeed, markManualRetryIntent, SiteError, testForumConnection } from "../lib/api";
import { shouldOfferManualVerifyEscape } from "../lib/verificationStatus";
import type { PostItemModel, TopicDetailModel, TopicSummary, UserProfile } from "../lib/types";

it("tests the selected route with one foreground read and reports the HTTP result without opening verification", async () => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ status: 403, isChallenge: true, body: "challenge" });
  await expect(testForumConnection()).resolves.toEqual({status:403,challenge:true,deferred:false});
  expect(invokeMock).toHaveBeenCalledTimes(1);
  expect(invokeMock).toHaveBeenCalledWith("site_request", expect.objectContaining({
    url: "https://linux.do/about.json",
    method: "GET",
    headers: { "Cache-Control": "no-cache", "X-LinDo-Connection-Probe": "1" },
  }));
});

const CURRENT_USER: UserProfile = {
  userId: 42,
  username: "jedilus",
  displayName: "Jedilus",
  avatarTemplate: "/user_avatar/linux.do/jedilus/{size}/1.png",
  trustLevel: 3,
};

function makeSummary(id: number, title = `测试话题 ${id}`): TopicSummary {
  return {
    id,
    title,
    slug: `topic-${id}`,
    postsCount: 5,
    replyCount: 4,
    views: 120,
    likeCount: 6,
    createdAt: "2026-12-04T15:00:00.000Z",
    lastPostedAt: "2026-12-04T15:40:00.000Z",
    unreadPosts: 0,
    unseen: false,
    pinned: false,
    closed: false,
    archived: false,
    bookmarked: false,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "#1F6FEB",
    tags: [],
    originalPoster: {
      userId: 1,
      username: "author",
      name: "Author",
      avatarTemplate: "/user_avatar/linux.do/author/{size}/1.png",
    },
    highestPostNumber: 5,
  };
}

function makePost(topicId: number, id: number, postNumber: number, replyCount: number): PostItemModel {
  return {
    id,
    topicId,
    postNumber,
    username: `user_${postNumber}`,
    displayName: `User ${postNumber}`,
    avatarTemplate: "/user_avatar/linux.do/author/{size}/1.png",
    trustLevel: 2,
    isModerator: false,
    isAdmin: false,
    cookedHtml: `<p>Floor ${postNumber} content</p>`,
    createdAt: "2026-12-04T15:00:00.000Z",
    likeCount: 0,
    liked: false,
    replyCount,
    canEdit: false,
    canDelete: false,
    bookmarked: false,
    reactions: [],
    currentUserReaction: null,
    boosts: [],
    canBoost: false,
    polls: [],
    acceptedAnswer: false,
    canAcceptAnswer: false,
  };
}

function makeDetail(id: number, posts: PostItemModel[]): TopicDetailModel {
  return {
    id,
    title: `测试话题 ${id}`,
    postsCount: posts.length,
    views: 120,
    likeCount: 6,
    bookmarked: false,
    notificationLevel: 1,
    categoryId: 4,
    categoryName: "开发调优",
    categoryColorHex: "#1F6FEB",
    tags: [],
    closed: false,
    archived: false,
    opUsername: "user_1",
    posts,
    streamIds: posts.map((p) => p.id),
    highestPostNumber: posts[posts.length - 1]?.postNumber ?? 1,
    hasSummary: false,
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("HTTP 429 Cloudflare challenge escape hatch and serialized inline reply queue", () => {
  const mountedRoots: Array<{ unmount: () => void; host: HTMLElement }> = [];

  function mount(element: React.ReactElement): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(element);
    });
    mountedRoots.push({ unmount: () => act(() => root.unmount()), host });
    return host;
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    invokeMock.mockReset();
    listeners.clear();
    clearTopicDetailCache();
  });

  afterEach(() => {
    while (mountedRoots.length > 0) {
      const item = mountedRoots.pop()!;
      item.unmount();
      item.host.remove();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps route feedback local and never clears memory without confirmation", async () => {
    let finish!: (v: unknown) => void;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ech_status") return { mode: "smart_auto", statusSubtitle: "旧的状态说明" };
      if (cmd === "site_request") return new Promise(resolve => { finish = resolve; });
    });
    const host = mount(React.createElement(NetworkRoutingSetting, { mode:"smart_auto", onSelect:vi.fn(), initiallyOpen:true }));
    await flushMicrotasks();
    expect(host.textContent).not.toContain("网络设置");
    expect(invokeMock.mock.calls.filter(([s]) => s === "site_request")).toHaveLength(0);
    expect(host.textContent).not.toContain("旧的状态说明");
    expect(host.textContent).not.toContain("24 小时");
    expect(host.querySelectorAll("[role=radio]")).toHaveLength(2);
    const probe = host.querySelector<HTMLButtonElement>(".lindo-route-test")!;
    const clear = host.querySelector<HTMLButtonElement>(".lindo-route-clear")!;
    act(() => {probe.click(); probe.click();});
    await flushMicrotasks();
    expect(probe.textContent).toBe("测试中");
    expect(clear.disabled).toBe(true);
    expect(invokeMock.mock.calls.filter(([s])=>s==="site_request")).toHaveLength(1);
    await act(async () => finish({status:429,body:"{}",isChallenge:true}));
    expect(probe.textContent).toBe("需要验证");
    act(()=>clear.click());
    expect(invokeMock).not.toHaveBeenCalledWith("clear_network_memory");
    act(()=>probe.click());
    expect(probe.textContent).toBe("测试连接");
    act(()=>clear.click());
    await act(async()=>clear.click());
    expect(probe.textContent).toBe("已清除记忆");
    expect(invokeMock.mock.calls.filter(([s])=>s==="clear_network_memory")).toHaveLength(1);
  });

  it("classifies HTML challenge-429 without Retry-After as verifiable escape while keeping Discourse JSON 429 pure rate-limit", async () => {
    invokeMock.mockResolvedValueOnce({
      status: 429,
      isChallenge: true,
      isUnauthenticated: false,
      rateLimitedMs: null,
      body: "<!--lindo-cf-challenge--><html><title>Just a moment...</title></html>",
      diag: { isChallenge429: true },
    });

    await expect(fetchTopicDetail(3303051, { forceRefresh: true })).rejects.toMatchObject({
      status: 429,
      isVerification: false,
      isChallenge429: true,
      retryReadAfterVerification: true,
      retryAfterMs: 0,
      message: "站点安全检查返回 HTTP 429，可直接重试",
    });

    invokeMock.mockResolvedValueOnce({
      status: 429,
      isChallenge: false,
      isUnauthenticated: false,
      rateLimitedMs: 29_000,
      body: '{"errors":["您执行此操作的次数过多。请等待 29 秒后再试。"],"error_type":"rate_limit","extras":{"wait_seconds":29}}',
    });

    const jsonErr = await fetchTopicDetail(3303299, { forceRefresh: true }).catch((e) => e);
    expect(jsonErr).toBeInstanceOf(SiteError);
    expect(jsonErr).toMatchObject({
      status: 429,
      isVerification: false,
      isChallenge429: false,
      retryReadAfterVerification: false,
      retryAfterMs: 29_000,
    });

    expect(
      shouldOfferManualVerifyEscape({
        message: "站点安全检查返回 HTTP 429，可直接重试",
        isChallenge429: true,
        retrySecs: 0,
      })
    ).toBe(true);
    expect(
      shouldOfferManualVerifyEscape({
        message: "站点安全检查返回 HTTP 429，请在 60 秒后再试",
        isChallenge429: false,
        retrySecs: 45,
      })
    ).toBe(false);
    expect(
      shouldOfferManualVerifyEscape({
        message: "您执行此操作的次数过多。请等待 29 秒后再试。",
        isChallenge429: false,
        retrySecs: 0,
      })
    ).toBe(false);
  });

  it("keeps the original verification action on an early retry without treating local time as Retry-After", async () => {
    invokeMock.mockResolvedValueOnce({
      status: 429, isChallenge: true, isUnauthenticated: false, rateLimitedMs: null,
      body: "站点暂缓请求，请在 24 秒后重试",
      diag: { localCooldown: true, isChallenge429: true },
    });
    const err = await fetchTopicDetail(3303051, { forceRefresh: true }).catch((e) => e);
    expect(err).toMatchObject({
      message: "站点安全检查返回 HTTP 429，可直接重试",
      isChallenge429: true, isVerification: false, retryAfterMs: 0,
    });
    expect(shouldOfferManualVerifyEscape(err)).toBe(true);
    invokeMock.mockResolvedValueOnce({
      status: 429, isChallenge: false, isUnauthenticated: false, rateLimitedMs: 24000,
      body: '{"errors":["请求较频繁，请稍后再试"],"localCooldown":true}',
      diag: { localCooldown: true, isChallenge429: false },
    });
    const limited = await fetchTopicDetail(3303051, { forceRefresh: true }).catch((e) => e);
    expect(shouldOfferManualVerifyEscape(limited)).toBe(false);
  });

  it("coalesces rapid explicit retries of a challenged read without scheduling a timer", async () => {
    invokeMock.mockResolvedValue({
      status: 429, isChallenge: true, isUnauthenticated: false, rateLimitedMs: null,
      body: "<html>Just a moment...</html>", diag: { isChallenge429: true },
    });
    const attempts = Array.from({ length: 4 }, () => {
      markManualRetryIntent();
      return fetchTopicDetail(3303051, { forceRefresh: true }).catch(e => e);
    });
    const replies = await Promise.all(attempts);
    expect(invokeMock.mock.calls.filter(([command]) => command === "site_request")).toHaveLength(1);
    for (const reply of replies) {
      expect(reply).toMatchObject({ retryAfterMs: 0, isChallenge429: true });
      expect(reply.message).not.toContain("稍后");
    }
  });

  it("renders both 去验证 and 重试 on TopicReaderPane & HomeFeedPane for challenge-429, and pure 重试 for Discourse JSON 429", () => {
    const onTriggerVerify = vi.fn();
    const onRefresh = vi.fn();

    const challengeReader = mount(
      React.createElement(TopicReaderPane, {
        summary: makeSummary(3303051),
        detail: null,
        isLoading: false,
        errorMessage: "站点安全检查返回 HTTP 429，可直接重试",
        errorIsChallenge429: true,
        retryAt: 0,
        targetFloor: null,
        targetJumpNonce: 0,
        onlyOpFilter: false,
        isAuthorized: true,
        currentUser: CURRENT_USER,
        showBackButton: false,
        onBack: vi.fn(),
        onRefresh,
        onToggleOnlyOp: vi.fn(),
        onAppendPosts: vi.fn(),
        onOpenComposer: vi.fn(),
        onInspectUser: vi.fn(),
        onOpenImageLightbox: vi.fn(),
        onNavigateTopicLink: vi.fn(),
        onRequestGuestLogin: vi.fn(),
        onTriggerVerify,
        onFloorSeen: vi.fn(),
      })
    );

    const readerButtons = [...challengeReader.querySelectorAll("button")].map((b) =>
      b.textContent?.trim()
    );
    expect(readerButtons).toContain("去验证");
    expect(readerButtons).toContain("重试");

    const verifyBtn = [...challengeReader.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "去验证"
    )!;
    const retryBtn = [...challengeReader.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "重试"
    )!;
    act(() => verifyBtn.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(1);
    act(() => retryBtn.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const discourse429Reader = mount(
      React.createElement(TopicReaderPane, {
        summary: makeSummary(3303299),
        detail: null,
        isLoading: false,
        errorMessage: "请求过于频繁，请稍后重试",
        errorIsChallenge429: false,
        cfAttentionNeeded: true,
        retryAt: 0,
        targetFloor: null,
        targetJumpNonce: 0,
        onlyOpFilter: false,
        isAuthorized: true,
        currentUser: CURRENT_USER,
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
      })
    );

    const jsonReaderButtons = [...discourse429Reader.querySelectorAll("button")].map((b) =>
      b.textContent?.trim()
    );
    expect(jsonReaderButtons).toContain("重试");
    expect(jsonReaderButtons).not.toContain("去验证");

    const onFeedVerify = vi.fn();
    const onFeedRefresh = vi.fn();
    const challengeFeed = mount(
      React.createElement(HomeFeedPane, {
        topics: [],
        categories: [],
        currentSort: "latest",
        topPeriod: "daily",
        selectedCategoryId: null,
        selectedTag: null,
        selectedTopicId: null,
        isAuthorized: true,
        currentUser: CURRENT_USER,
        unreadNotificationCount: 0,
        pendingNewCount: 0,
        isLoading: false,
        isLoadingMore: false,
        hasMore: false,
        errorMessage: "站点安全检查返回 HTTP 429，可直接重试",
        errorIsChallenge429: true,
        retryAt: 0,
        loadMoreError: null,
        isCompact: false,
        readFloors: {},
        onSelectSort: vi.fn(),
        onSelectTopPeriod: vi.fn(),
        onSelectCategory: vi.fn(),
        onSelectTag: vi.fn(),
        onSelectTopic: vi.fn(),
        onRefresh: onFeedRefresh,
        onApplyPendingNew: vi.fn(),
        onLoadMore: vi.fn(),
        onToggleCompact: vi.fn(),
        onOpenSearch: vi.fn(),
        onOpenNotifications: vi.fn(),
        onOpenAuth: vi.fn(),
        onTriggerVerify: onFeedVerify,
      })
    );

    const feedButtons = [...challengeFeed.querySelectorAll("button")].map((b) =>
      b.textContent?.trim()
    );
    expect(feedButtons).toContain("去验证");
    expect(feedButtons).toContain("重试");
  });

  it.each([true, false])("returns a guest to the requested floor after login only if the same post exists (%s)", async exists => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    // jsdom does not implement scrolling. Only the targeted floor and editor are asserted here.
    if (!HTMLElement.prototype.scrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {value: vi.fn(), configurable:true});
      onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView"); });
    }
    let authorized = false;
    const topicId = exists ? 908126 : 908127;
    const calls: string[] = [];
    const topic = { id: topicId, title:"登录后回到本楼", posts_count:5 };
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "bootstrap_state") return {platform:"windows",isAuthorized:authorized,state:{currentUser:authorized ? CURRENT_USER : null}};
      if (cmd === "site_verify") { authorized = true; return true; }
      if (cmd !== "site_request") return {};
      calls.push(args.method+" "+args.url);
      const path = new URL(args.url).pathname;
      const posts = [1,5].map(floor => ({
        id: (authorized && !exists && floor===5 ? 300 : 100) + floor, post_number:floor, username:"author",
        cooked:"<p>测试回复</p>",created_at:"2026-12-04T00:00:00Z",
      }));
      const data = path === "/latest.json" ? {topic_list:{topics:[topic]}} :
        path.startsWith("/t/"+topicId) ? {...topic,post_stream:{stream:posts.map(p=>p.id),posts}} : {};
      return {status:200,body:JSON.stringify(data)};
    });
    const node = mount(React.createElement(App));
    await flushMicrotasks(6);
    const button = (text:string) => Array.from(node.querySelectorAll("button")).find(b=>b.textContent?.trim()===text)!;
    await act(async () => button("先逛逛").click());
    await flushMicrotasks(6);
    await act(async () => node.querySelector<HTMLElement>(`[data-topic-id="${topicId}"]`)!.click());
    await flushMicrotasks(6);
    const reply = () => node.querySelector<HTMLButtonElement>('button[title="回复 #5 楼"]')!;
    await act(async () => reply().click());
    expect(node.textContent).toContain("登录后回复 5 楼");
    await act(async () => button("继续以游客浏览").click());
    expect(reply()).toBeTruthy();
    expect(calls.some(c=>c.includes("track_visit=true"))).toBe(false);
    await act(async () => reply().click());
    await act(async () => button("使用 Linuxdo 登录").click());
    await flushMicrotasks(8);
    const editor = node.querySelector("textarea");
    expect(Boolean(editor)).toBe(exists);
    if (!exists) expect(node.textContent).toContain("暂时无法回复原楼层");
    await act(async () => listeners.get("lindo://state-updated")?.({payload:null}));
    await flushMicrotasks(5);
    expect(node.querySelector("textarea")).toBe(editor);
    expect(calls.some(c=>/^POST .*\/posts/.test(c))).toBe(false);
  });

  it("keeps the open reply, its local slot and pending attachments when retargeting another floor", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    const topicId = 17845;
    const posts = [1, 5].map(floor => ({
      id: 100 + floor, post_number: floor, username: "author", cooked: "<p>test</p>",
      created_at: "2026-12-04T00:00:00Z",
    }));
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "bootstrap_state") return { platform:"windows", isAuthorized:true, state:{currentUser:CURRENT_USER} };
      if (cmd === "site_upload") return { status:403, isChallenge:true, body:"" };
      if (cmd !== "site_request") return {};
      const path = new URL(args.url).pathname;
      const data = path === "/latest.json" ? { topic_list:{ topics:[{id:topicId,title:"draft test",posts_count:5}] } }
        : path === `/t/${topicId}.json` ? { id:topicId,title:"draft test",posts_count:5,post_stream:{stream:posts.map(p=>p.id), posts} } : {};
      return { status:200, body:JSON.stringify(data) };
    });
    const node = mount(React.createElement(App));
    await flushMicrotasks(6);
    await act(async () => node.querySelector<HTMLElement>(`[data-topic-id="${topicId}"]`)!.click());
    await flushMicrotasks(6);
    const reply = (floor: number) => node.querySelector<HTMLButtonElement>(`button[title="回复 #${floor} 楼"]`)!;
    await act(async () => reply(1).click());
    const editor = node.querySelector<HTMLTextAreaElement>("textarea")!;
    const file = new File(["one"], "one.png", {type:"image/png"});
    Object.defineProperty(file,"arrayBuffer",{value:async()=>new Uint8Array([1]).buffer});
    const picker = node.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker,"files",{value:[file]});
    await act(async () => { picker.dispatchEvent(new Event("change",{bubbles:true})); });
    expect(node.textContent).toContain("1 个附件待上传");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(editor, "尚未落盘的文字");
      editor.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async () => reply(5).click());
    expect(node.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("尚未落盘的文字");
    expect(node.textContent).toContain("1 个附件待上传");
    expect(invokeMock.mock.calls.filter(([cmd])=>cmd==="site_upload")).toHaveLength(1);
  });

  it("auto-reloads a challenge-429 blocked topic in App as soon as manual verification finishes", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });

    let topicReads = 0;
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "bootstrap_state") {
        return {
          platform: "macos",
          isAuthorized: true,
          state: { currentUser: CURRENT_USER },
        };
      }
      if (cmd === "site_verify") return true;
      if (cmd === "site_request") {
        const pathname = new URL(args.url).pathname;
        if (pathname === "/latest.json") {
          return {
            status: 200,
            isChallenge: false,
            body: JSON.stringify({
              topic_list: {
                topics: [
                  {
                    id: 3303051,
                    title: "429 挑战可恢复话题",
                    posts_count: 1,
                    posters: [{ user_id: 1, description: "Original Poster" }],
                  },
                ],
              },
              users: [{ id: 1, username: "author", name: "Author", avatar_template: "/a.png" }],
            }),
          };
        }
        if (pathname === "/t/3303051.json") {
          topicReads += 1;
          if (topicReads === 1) {
            return {
              status: 429,
              isChallenge: true,
              rateLimitedMs: null,
              body: "<!--lindo-cf-challenge--><html><title>Just a moment...</title></html>",
              diag: { isChallenge429: true },
            };
          }
          return {
            status: 200,
            isChallenge: false,
            body: JSON.stringify({
              id: 3303051,
              title: "429 挑战可恢复话题",
              posts_count: 1,
              post_stream: {
                stream: [999],
                posts: [
                  {
                    id: 999,
                    post_number: 1,
                    username: "author",
                    name: "Author",
                    avatar_template: "/a.png",
                    cooked: "<p>验证通过后自动加载的正文</p>",
                    created_at: "2026-12-04T15:00:00.000Z",
                  },
                ],
              },
            }),
          };
        }
        return { status: 200, isChallenge: false, body: "{}" };
      }
      return {};
    });

    const node = mount(React.createElement(App));
    await flushMicrotasks(6);

    const topicRow = node.querySelector<HTMLElement>('[data-topic-id="3303051"]');
    expect(topicRow).toBeTruthy();
    await act(async () => {
      topicRow!.click();
    });
    await flushMicrotasks(6);

    expect(topicReads).toBe(1);
    expect(node.textContent).toContain("站点安全检查返回 HTTP 429，可直接重试");
    const verifyBtn = [...node.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "去验证"
    );
    const retryBtn = [...node.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "重试"
    );
    expect(verifyBtn).toBeDefined();
    expect(retryBtn).toBeDefined();
    // Never auto-opens site_verify on 429!
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(0);

    await act(async () => {
      verifyBtn!.click();
    });
    await flushMicrotasks(6);

    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(1);
    expect(topicReads).toBe(2);
    expect(node.textContent).toContain("验证通过后自动加载的正文");
  });

  it("serializes auto-expanded /posts/<id>/replies.json loads (max 1 in-flight, background lane) and cancels queued work on topic switch", async () => {
    const observers: Array<{
      element: Element;
      trigger: (intersecting: boolean) => void;
    }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        private cb: IntersectionObserverCallback;
        constructor(cb: IntersectionObserverCallback) {
          this.cb = cb;
        }
        observe(el: Element) {
          observers.push({
            element: el,
            trigger: (isIntersecting: boolean) =>
              this.cb([{ isIntersecting, target: el } as IntersectionObserverEntry], this as any),
          });
        }
        unobserve() {}
        disconnect() {}
      }
    );

    let inFlight = 0;
    let maxConcurrent = 0;
    const dispatchedUrls: string[] = [];
    const dispatchedHeaders: Array<Record<string, string> | undefined> = [];
    const resolvers: Array<() => void> = [];

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && String(args?.url).includes("/replies.json")) {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        dispatchedUrls.push(args.url);
        dispatchedHeaders.push(args.headers);
        return await new Promise((resolve) => {
          resolvers.push(() => {
            inFlight -= 1;
            resolve({
              status: 200,
              isChallenge: false,
              body: JSON.stringify([]),
            });
          });
        });
      }
      return { status: 200, isChallenge: false, body: "{}" };
    });

    const postsTopic100 = [
      makePost(100, 25672540, 1, 2),
      makePost(100, 25672552, 2, 2),
      makePost(100, 25672565, 3, 2),
      makePost(100, 25672595, 4, 2),
    ];
    const detail100 = makeDetail(100, postsTopic100);
    const detail200 = makeDetail(200, [makePost(200, 99001, 1, 0)]);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    mountedRoots.push({ unmount: () => act(() => root.unmount()), host });

    const renderWith = (detail: TopicDetailModel) => {
      act(() => {
        root.render(
          React.createElement(TopicReaderPane, {
            expandFloorRepliesByDefault: true,
            summary: makeSummary(detail.id),
            detail,
            isLoading: false,
            errorMessage: null,
            targetFloor: null,
            targetJumpNonce: 0,
            onlyOpFilter: false,
            isAuthorized: true,
            currentUser: CURRENT_USER,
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
          })
        );
      });
    };

    renderWith(detail100);
    expect(observers).toHaveLength(4);

    // Simulate all 4 LazyReaderLoad markers intersecting in the exact same frame.
    act(() => {
      for (const obs of observers) {
        obs.trigger(true);
      }
    });
    await flushMicrotasks();

    // Only 1 request may be in-flight at a time, and it uses the low-priority background lane.
    expect(dispatchedUrls).toEqual(["https://linux.do/posts/25672540/replies.json"]);
    expect(dispatchedHeaders[0]?.["Discourse-Background"]).toBe("true");
    expect(inFlight).toBe(1);
    expect(maxConcurrent).toBe(1);

    // Finishing #1 starts #2 (never #3 or #4 simultaneously).
    await act(async () => {
      resolvers.shift()!();
    });
    await flushMicrotasks();

    expect(dispatchedUrls).toEqual([
      "https://linux.do/posts/25672540/replies.json",
      "https://linux.do/posts/25672552/replies.json",
    ]);
    expect(inFlight).toBe(1);
    expect(maxConcurrent).toBe(1);

    // Switching to topic 200 cancels queued #3 and #4 so they NEVER hit the network.
    renderWith(detail200);
    await act(async () => {
      resolvers.shift()!();
    });
    await flushMicrotasks();

    expect(dispatchedUrls).toHaveLength(2);
    expect(inFlight).toBe(0);
    expect(maxConcurrent).toBe(1);
  });

  it("defaults fetchPostReplies to low-priority Discourse-Background lane", async () => {
    invokeMock.mockResolvedValueOnce({ status: 200, isChallenge: false, body: "[]" });
    await fetchPostReplies(12345, 99);
    expect(invokeMock).toHaveBeenCalledWith(
      "site_request",
      expect.objectContaining({
        url: "https://linux.do/posts/12345/replies.json",
        headers: expect.objectContaining({ "Discourse-Background": "true" }),
      })
    );
  });

  it("shows 去验证 + 重试 on MessagesView notifications challenge-429 and auto-reloads after verification", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    let notifReads = 0;
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && String(args?.url).includes("/notifications.json")) {
        notifReads += 1;
        if (notifReads === 1) {
          return {
            status: 429,
            isChallenge: true,
            rateLimitedMs: null,
            body: "<!--lindo-cf-challenge--><html><title>Just a moment...</title></html>",
            diag: { isChallenge429: true },
          };
        }
        return {
          status: 200,
          isChallenge: false,
          body: JSON.stringify({
            notifications: [
              {
                id: 501,
                notification_type: 2,
                read: false,
                created_at: "2026-12-04T15:47:00.000Z",
                topic_id: 3303051,
                post_number: 1,
                data: {
                  topic_title: "过盾后自动恢复的通知",
                  display_username: "alice",
                },
              },
            ],
          }),
        };
      }
      return { status: 200, isChallenge: false, body: "{}" };
    });

    const onTriggerVerify = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    mountedRoots.push({ unmount: () => act(() => root.unmount()), host });

    const renderMsg = (lastVerifiedAtMs: number | null) => {
      act(() => {
        root.render(
          React.createElement(MessagesView, {
            isAuthorized: true,
            currentUser: CURRENT_USER,
            onOpenNotificationTopic: vi.fn(),
            onUnreadCleared: vi.fn(),
            onOpenAuth: vi.fn(),
            onOpenChat: vi.fn(),
            onTriggerVerify,
            cfAttentionNeeded: false,
            lastVerifiedAtMs,
          })
        );
      });
    };

    renderMsg(null);
    await flushMicrotasks(6);

    expect(notifReads).toBe(1);
    expect(host.textContent).toContain("站点安全检查返回 HTTP 429，可直接重试");
    const buttons = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons).toContain("去验证");
    expect(buttons).toContain("重试");

    const verifyBtn = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "去验证"
    )!;
    act(() => verifyBtn.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(1);

    // Completing verification bumps lastVerifiedAtMs -> MessagesView automatically reloads notifications.
    renderMsg(Date.now());
    await flushMicrotasks(6);

    expect(notifReads).toBe(2);
    expect(host.textContent).toContain("过盾后自动恢复的通知");
  });

  it("keeps serialized inline reply loading alive under React.StrictMode double mount/cleanup/remount", async () => {
    let activeObservers: Array<(isIntersecting: boolean) => void> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        private cb: IntersectionObserverCallback;
        private disconnected = false;
        constructor(cb: IntersectionObserverCallback) {
          this.cb = cb;
        }
        observe(el: Element) {
          const trigger = (isIntersecting: boolean) => {
            if (this.disconnected) return;
            this.cb([{ isIntersecting, target: el } as IntersectionObserverEntry], this as any);
          };
          activeObservers.push(trigger);
        }
        unobserve() {}
        disconnect() {
          this.disconnected = true;
        }
      }
    );

    let inFlight = 0;
    let maxConcurrent = 0;
    const dispatchedUrls: string[] = [];
    const resolvers: Array<() => void> = [];

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && String(args?.url).includes("/replies.json")) {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        dispatchedUrls.push(args.url);
        return await new Promise((resolve) => {
          resolvers.push(() => {
            inFlight -= 1;
            resolve({ status: 200, isChallenge: false, body: JSON.stringify([]) });
          });
        });
      }
      return { status: 200, isChallenge: false, body: "{}" };
    });

    const detail = makeDetail(555, [
      makePost(555, 7001, 1, 1),
      makePost(555, 7002, 2, 1),
    ]);

    mount(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(TopicReaderPane, {
          expandFloorRepliesByDefault: true,
          summary: makeSummary(555),
          detail,
          isLoading: false,
          errorMessage: null,
          targetFloor: null,
          targetJumpNonce: 0,
          onlyOpFilter: false,
          isAuthorized: true,
          currentUser: CURRENT_USER,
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
        })
      )
    );

    // Trigger all surviving post-StrictMode-remount observers simultaneously.
    act(() => {
      for (const trigger of activeObservers) {
        trigger(true);
      }
    });
    await flushMicrotasks();

    expect(dispatchedUrls).toEqual(["https://linux.do/posts/7001/replies.json"]);
    expect(inFlight).toBe(1);
    expect(maxConcurrent).toBe(1);

    await act(async () => {
      resolvers.shift()!();
    });
    await flushMicrotasks();

    expect(dispatchedUrls).toEqual([
      "https://linux.do/posts/7001/replies.json",
      "https://linux.do/posts/7002/replies.json",
    ]);
    expect(maxConcurrent).toBe(1);

    await act(async () => {
      resolvers.shift()!();
    });
    await flushMicrotasks();
    expect(inFlight).toBe(0);
  });

  function mountLimitedFeed(
    topics: TopicSummary[], retryAt: number, onRefresh: () => void,
    overrides: Partial<React.ComponentProps<typeof HomeFeedPane>> = {}
  ) {
    return mount(
      React.createElement(HomeFeedPane, {
        topics,
        categories: [],
        currentSort: "latest",
        topPeriod: "daily",
        selectedCategoryId: null,
        selectedTag: null,
        selectedTopicId: null,
        isAuthorized: true,
        currentUser: CURRENT_USER,
        unreadNotificationCount: 0,
        pendingNewCount: 0,
        isLoading: false,
        isLoadingMore: false,
        hasMore: true,
        errorMessage: "站点安全检查返回 HTTP 429，请在 60 秒后再试",
        errorIsChallenge429: false,
        retryAt,
        loadMoreError: "您执行此操作的次数过多。请等待 29 秒后再试。",
        loadMoreErrorIsChallenge429: false,
        loadMoreRetryAt: Date.now() + 29_000,
        cfAttentionNeeded: true,
        isCompact: false,
        readFloors: {},
        onSelectSort: vi.fn(),
        onSelectTopPeriod: vi.fn(),
        onSelectCategory: vi.fn(),
        onSelectTag: vi.fn(),
        onSelectTopic: vi.fn(),
        onRefresh,
        onApplyPendingNew: vi.fn(),
        onLoadMore: vi.fn(),
        onToggleCompact: vi.fn(),
        onOpenSearch: vi.fn(),
        onOpenNotifications: vi.fn(),
        onOpenAuth: vi.fn(),
        onTriggerVerify: vi.fn(),
        ...overrides,
      })
    );
  }

  it("marks only an explicit pagination retry as manual after a challenge without Retry-After", async () => {
    invokeMock.mockResolvedValue({ status: 200, body: '{"topic_list":{"topics":[]}}' });
    const loadPage = () => fetchTopicFeed({ sort: "latest", page: 2 });
    const feed = mountLimitedFeed([makeSummary(123)], 0, vi.fn(), {
      errorMessage: null,
      loadMoreError: "站点安全检查返回 HTTP 429，可直接重试",
      loadMoreErrorIsChallenge429: true,
      loadMoreRetryAt: 0,
      onLoadMore: loadPage,
    });
    const retry = [...feed.querySelectorAll("button")].find(b => b.textContent?.trim() === "重试")!;
    await act(async () => { retry.click(); });
    await loadPage();
    const reads = invokeMock.mock.calls.filter(([command]) => command === "site_request");
    expect(reads).toHaveLength(2);
    expect(reads[0][1].headers?.["X-LinDo-Force-Retry"]).toBe("1");
    expect(reads[1][1].headers?.["X-LinDo-Force-Retry"]).toBeUndefined();
  });

  it("lets a server wait expire on an empty feed without sending another request until a click", () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn();
      const feed = mountLimitedFeed([], Date.now() + 75_000, refresh);
      const retry = [...feed.querySelectorAll("button")].find(b => b.textContent?.trim() === "重试")!;
      act(() => { vi.advanceTimersByTime(74_999); });
      expect(retry.disabled).toBe(true);
      act(() => retry.click());
      expect(refresh).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(5_001); });
      expect(refresh).not.toHaveBeenCalled();
      expect(retry.disabled).toBe(false);
      expect(feed.textContent).not.toContain("60 秒后");
      act(() => retry.click());
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never renders 去验证 on HomeFeedPane inline banner or load-more footer during explicit Retry-After 429s even if cfAttentionNeeded is true", () => {
    const futureRetryAt = Date.now() + 60_000;
    const feed = mountLimitedFeed([makeSummary(101, "已有缓存的话题")], futureRetryAt, vi.fn());

    const buttons = [...feed.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons).not.toContain("去验证");
    expect(buttons.some((label) => label?.includes("重试"))).toBe(true);

    // Direct helper check: explicit Retry-After message & isChallenge429 === false both suppress escape even if retrySecs wasn't computed.
    expect(
      shouldOfferManualVerifyEscape({
        message: "站点安全检查返回 HTTP 429，请在 60 秒后再试",
        isChallenge429: false,
        retrySecs: 0,
      })
    ).toBe(false);
    expect(
      shouldOfferManualVerifyEscape({
        message: "站点安全检查返回 HTTP 429，请在 60 秒后再试",
        retrySecs: 0,
      })
    ).toBe(false);
    expect(
      shouldOfferManualVerifyEscape({
        message: "请求过于频繁，请稍后再试",
        isChallenge429: false,
        retrySecs: 0,
        retryAt: futureRetryAt,
      })
    ).toBe(false);
  });
});
