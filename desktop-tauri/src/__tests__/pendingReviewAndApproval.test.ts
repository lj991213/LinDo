import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryMeta, LocalDraftRecord } from "../lib/types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

import { ComposerModal } from "../components/ComposerModal";
import {
  DiscoverView,
  MessagesView,
  ProfileSettingsView,
  classifyNotificationCategory,
  notificationFallbackVerb,
  resolveNotificationCornerIcon,
} from "../components/SecondaryScreens";
import { fetchCategoryAllowedTags, fetchPendingPosts } from "../lib/api";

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
    colorHex: "32C3C3",
    description: "",
    topicCount: 100,
    readRestricted: false,
    canCreateTopic: true,
  },
  {
    id: 46,
    name: "扬帆起航",
    displayName: "扬帆起航",
    slug: "startup",
    colorHex: "F7941D",
    description: "",
    topicCount: 50,
    readRestricted: true,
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

async function flush(ticks = 8): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  localStorage.clear();
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
});

describe("Pending review lifecycle, approval notifications, and tag query parity", () => {
  it("fetches and parses /posts/:username/pending.json for both pending topics and pending replies", async () => {
    const requestedUrls: string[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request") {
        requestedUrls.push(String(args?.url || ""));
        return jsonResponse({
          pending_posts: [
            {
              id: 901,
              title: "【开源推广 Lindo】新话题待审",
              raw_text: "待审核的新话题正文内容",
              category_id: 46,
              topic_id: null,
              topic_url: null,
              username: "jedilus",
              created_at: "2026-12-09T06:44:00.000Z",
            },
            {
              id: 902,
              title: "某个已有话题",
              raw_text: "待审核的回复正文",
              category_id: 4,
              topic_id: 54321,
              topic_url: "/t/topic/54321",
              username: "jedilus",
              created_at: "2026-12-09T06:45:00.000Z",
            },
          ],
        });
      }
      return {};
    });

    const items = await fetchPendingPosts("jedilus");
    expect(requestedUrls).toEqual(["https://linux.do/posts/jedilus/pending.json"]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 901,
      title: "【开源推广 Lindo】新话题待审",
      rawText: "待审核的新话题正文内容",
      categoryId: 46,
      topicId: null,
    });
    expect(items[1]).toMatchObject({
      id: 902,
      title: "某个已有话题",
      topicId: 54321,
    });
    expect(await fetchPendingPosts("   ")).toEqual([]);
  });

  it("prefers selected_tag_ids[] when IDs are known and falls back to selected_tags[] otherwise", async () => {
    const requestedUrls: string[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request") {
        requestedUrls.push(String(args?.url || ""));
        return jsonResponse({
          results: [{ id: 42, name: "快问快答", count: 100 }],
        });
      }
      return {};
    });

    await fetchCategoryAllowedTags(4, "", ["快问快答", "LINUX-DO"], {
      快问快答: 42,
      "linux-do": 88,
    });
    expect(requestedUrls[0]).toContain("selected_tag_ids%5B%5D=42");
    expect(requestedUrls[0]).toContain("selected_tag_ids%5B%5D=88");
    expect(requestedUrls[0]).not.toContain("selected_tags%5B%5D=");

    await fetchCategoryAllowedTags(4, "", ["快问快答", "未知标签"], {
      快问快答: 42,
    });
    expect(requestedUrls[1]).toContain("selected_tags%5B%5D=");
    expect(requestedUrls[1]).not.toContain("selected_tag_ids%5B%5D=");
  });

  it("auto-resumes challenged attachments once after verification completes without auto-publishing or looping", async () => {
    let attempts = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== "site_upload") return jsonResponse({});
      if (++attempts === 1) return { ...jsonResponse({}, 403), isChallenge: true };
      return jsonResponse({ short_url: "upload://fixture.png", original_filename: "fixture.png", width: 10, height: 12 });
    });
    const onVerify = vi.fn();
    const published = vi.fn();
    const render = (verifiedAt: number | null) => React.createElement(ComposerModal, {
      request: {action: "REPLY", topicId: 12}, categories: [], onTopicEdited: vi.fn(), onPublished: published,
      onClose: vi.fn(), onTriggerVerify: onVerify, lastVerifiedAtMs: verifiedAt,
    });
    const el = mount(render(null));
    const button = (text: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent === text);
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["test"], "fixture.png", {type: "image/png"});
    Object.defineProperty(file, "arrayBuffer", {value: async () => new Uint8Array([1, 2, 3]).buffer});
    Object.defineProperty(input, "files", {value: [file]});
    await act(async () => { input.dispatchEvent(new Event("change", {bubbles:true})); });
    expect(attempts).toBe(1);
    expect(button("去验证")).toBeDefined();
    await act(async () => { button("去验证")!.click(); });
    expect(onVerify).toHaveBeenCalledOnce();
    expect(button("继续上传")).toBeUndefined();
    // Completing verification advances lastVerifiedAtMs -> automatically resumes the paused upload ONCE.
    await act(async () => { root!.render(render(100)); });
    expect(attempts).toBe(2);
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "site_upload").map(([,args]) => args.dataBase64)).toEqual(["AQID", "AQID"]);
    expect(el.querySelector("textarea")?.value).toContain("upload://fixture.png");
    expect(button("继续上传")).toBeUndefined();
    expect(published).not.toHaveBeenCalled();
  });

  it("stops cleanly without looping when auto-resumed upload hits a second challenge", async () => {
    let attempts = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== "site_upload") return jsonResponse({});
      attempts += 1;
      return { ...jsonResponse({}, 403), isChallenge: true };
    });
    const render = (verifiedAt: number | null) => React.createElement(ComposerModal, {
      request: {action: "REPLY", topicId: 12}, categories: [], onTopicEdited: vi.fn(), onPublished: vi.fn(),
      onClose: vi.fn(), onTriggerVerify: vi.fn(), lastVerifiedAtMs: verifiedAt,
    });
    const el = mount(render(null));
    const button = (text: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent === text);
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["test"], "loop.png", {type: "image/png"});
    Object.defineProperty(file, "arrayBuffer", {value: async () => new Uint8Array([9, 8]).buffer});
    Object.defineProperty(input, "files", {value: [file]});
    await act(async () => { input.dispatchEvent(new Event("change", {bubbles:true})); });
    expect(attempts).toBe(1);
    // First verification passes -> auto-resumes once, hits 2nd challenge, then stops and asks to verify again
    await act(async () => { root!.render(render(100)); });
    expect(attempts).toBe(2);
    expect(button("去验证")).toBeDefined();
    // Re-rendering with same lastVerifiedAtMs must not loop
    await act(async () => { root!.render(render(100)); });
    expect(attempts).toBe(2);
  });

  it.each(["a.png", "b.png"])("pauses the upload batch at %s, retains pending files on close, and auto-resumes once after verification", async (blockedFile) => {
    const sent: string[] = [];
    let verified = false;
    const onClose = vi.fn();
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "site_upload") return jsonResponse({});
      sent.push(args.filename);
      if (args.filename === blockedFile && !verified) {
        return { ...jsonResponse({}, 429), isChallenge: true, body: "<html></html>" };
      }
      return jsonResponse({ short_url: "upload://" + args.filename, original_filename: args.filename });
    });
    const render = () => React.createElement(ComposerModal, {
      request:{action:"REPLY",topicId:42}, categories:[], onPublished:vi.fn(), onTopicEdited:vi.fn(),
      onClose, onTriggerVerify:vi.fn(), lastVerifiedAtMs:verified ? 1 : null,
    });
    const el = mount(render());
    const names = ["a.png", "b.png", "c.png"];
    const blockedIndex = names.indexOf(blockedFile);
    const pendingLabel = `${names.length - blockedIndex} 个附件待上传`;
    const files = names.map(name => {
      const file = new File(["1"],name,{type:"image/png"});
      Object.defineProperty(file,"arrayBuffer",{value:async()=>new Uint8Array([1]).buffer});
      return file;
    });
    const picker = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker,"files",{value:files});
    await act(async () => { picker.dispatchEvent(new Event("change",{bubbles:true})); });
    expect(sent).toEqual(names.slice(0, blockedIndex + 1));
    const raw = el.querySelector("textarea")!.value.trim();
    if (blockedIndex === 0) expect(raw).toBe("");
    else expect(raw).toContain("upload://a.png");
    expect(raw).not.toContain("uploading-");
    expect(el.textContent).toContain(pendingLabel);
    await act(async () => el.querySelector<HTMLButtonElement>('button[title="关闭"]')!.click());
    expect(onClose).not.toHaveBeenCalled();
    const button = (text:string) => Array.from(document.querySelectorAll("button")).find(b=>b.textContent===text)!;
    await act(async () => button("继续编辑").click());
    expect(el.textContent).toContain(pendingLabel);
    verified = true;
    await act(async () => { root!.render(render()); });
    expect(sent).toEqual([...names.slice(0, blockedIndex + 1), ...names.slice(blockedIndex)]);
    expect(el.textContent).not.toContain("个附件待上传");
  });

  it("clears both local and cloud drafts when a new topic enters pending review (enqueued)", async () => {
    const deletedLocalKeys: string[] = [];
    const deletedCloudUrls: string[] = [];

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "delete_local_draft") {
        deletedLocalKeys.push(String(args?.key || ""));
        return null;
      }
      if (cmd === "save_local_draft") {
        return null;
      }
      if (cmd === "site_request") {
        const url = String(args?.url || "");
        const method = String(args?.method || "GET");
        if (url.includes("/tags/filter/search.json")) {
          return jsonResponse({ results: [{ id: 10, name: "开源推广", count: 50 }] });
        }
        if (url.includes("/drafts/new_topic.json") && method === "GET") {
          return jsonResponse({
            draft_sequence: 446,
            draft: JSON.stringify({
              action: "createTopic",
              title: "【开源推广】测试待审帖子",
              reply: "这是一段超过五个字的待审核正文内容",
              categoryId: 46,
              tags: ["开源推广"],
            }),
          });
        }
        if (url.includes("/drafts/new_topic.json") && method === "DELETE") {
          deletedCloudUrls.push(url);
          return jsonResponse({ success: "OK" });
        }
        if (url.includes("/posts.json") && method === "POST") {
          return jsonResponse({
            action: "enqueued",
            pending_post: { id: 999 },
          });
        }
      }
      return jsonResponse({});
    });

    const onPublished = vi.fn();
    const savedDraft: LocalDraftRecord = {
      key: "new_topic",
      action: "NEW_TOPIC",
      categoryId: 46,
      title: "【开源推广】测试待审帖子",
      raw: "这是一段超过五个字的待审核正文内容",
      tags: ["开源推广"],
      sequence: 446,
      updatedAt: Date.now(),
    };

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC", initialCategoryId: 46 },
        categories: CATEGORIES,
        savedDraft,
        onTopicEdited: vi.fn(),
        onPublished,
        onClose: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flush(10);

    const sendBtn = el.querySelector('button[aria-label="发布"]') as HTMLButtonElement | null;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn!.click();
    });
    await flush(12);

    expect(deletedLocalKeys).toContain("new_topic");
    expect(deletedCloudUrls).toEqual(["https://linux.do/drafts/new_topic.json?sequence=446"]);
    expect(onPublished).toHaveBeenCalledWith({ topicId: 0, pendingReview: true });
  });

  it("shows a transient validation hint instead of silently swallowing publish clicks while tags are loading", async () => {
    let resolveTags!: (value: any) => void;
    const tagsPromise = new Promise((resolve) => {
      resolveTags = resolve;
    });

    invokeMock.mockImplementation((cmd: string, args: any) => {
      if (cmd === "site_request") {
        const url = String(args?.url || "");
        if (url.includes("/tags/filter/search.json")) {
          return tagsPromise;
        }
        if (url.includes("/drafts/new_topic.json")) {
          return Promise.resolve(jsonResponse({ draft: null, draft_sequence: 0 }));
        }
      }
      return Promise.resolve(jsonResponse({}));
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: {
          action: "NEW_TOPIC",
          initialCategoryId: 4,
          initialTitle: "测试标题足够长",
          initialRaw: "测试正文内容足够长",
        },
        categories: CATEGORIES,
        onTopicEdited: vi.fn(),
        onPublished: vi.fn(),
        onClose: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const sendBtn = el.querySelector('button[aria-label="发布"]') as HTMLButtonElement | null;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn!.click();
    });
    expect(el.textContent).toContain("正在核验当前版块标签规则，请稍候再点发布");

    await act(async () => {
      resolveTags(jsonResponse({ results: [{ id: 1, name: "软件开发", count: 10 }] }));
    });
    await flush(8);
    expect(el.textContent).not.toContain("正在核验当前版块标签规则，请稍候再点发布");
  });

  it("renders 待审核 tab in ProfileSettingsView activity drawer with direct openSheetRequest support", async () => {
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request") {
        const url = String(args?.url || "");
        if (url.includes("/posts/jedilus/pending.json")) {
          return jsonResponse({
            pending_posts: [
              {
                id: 701,
                title: "待审新主帖标题",
                raw_text: "这是新主帖的完整待审内容",
                category_id: 46,
                topic_id: null,
                username: "jedilus",
                created_at: new Date().toISOString(),
              },
              {
                id: 702,
                title: "待审回复所属话题",
                raw_text: "这是待审核的回复内容",
                category_id: 4,
                topic_id: 8888,
                username: "jedilus",
                created_at: new Date().toISOString(),
              },
            ],
          });
        }
      }
      return jsonResponse({});
    });

    const onOpenTopicById = vi.fn();
    const onConsumeOpenSheetRequest = vi.fn();
    const el = mount(
      React.createElement(ProfileSettingsView, {
        isAuthorized: true,
        isDark: true,
        currentUser: {
          userId: 1,
          username: "jedilus",
          displayName: "Jedilus",
          avatarTemplate: "",
          trustLevel: 3,
        },
        savedAccounts: [],
        preferences: {
          appearance: "dark",
          themeOption: "WARM_ORANGE",
          fontScale: 1,
          splitFraction: 0.42,
          compactFeed: true,
          defaultSearchExpanded: true,
          enableAnimations: true,
          echRoutingMode: "smart_bypass",
        },
        readFloors: {},
        drafts: {},
        knownTopics: [],
        onUpdatePreferences: vi.fn(),
        onToggleDark: vi.fn(),
        onRequestLogin: vi.fn(),
        onOpenAuthSheet: vi.fn(),
        onOpenQrLoginSheet: vi.fn(),
        onRequestGuestLogin: vi.fn(),
        onOpenInAppUrl: vi.fn(),
        onRequestLogout: vi.fn(),
        onOpenTopicById,
        onResumeComposerDraft: vi.fn(),
        onInspectUser: vi.fn(),
        onHistoryCleared: vi.fn(),
        onDraftsChanged: vi.fn(),
        onProfileUpdated: vi.fn(),
        openSheetRequest: { sheet: "activity", activityFilter: "pending", nonce: 1 },
        onConsumeOpenSheetRequest,
      })
    );
    await flush(10);

    expect(onConsumeOpenSheetRequest).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain("待审核 (2)");
    expect(el.textContent).toContain("审核中");
    expect(el.textContent).toContain("待审新主帖标题");
    expect(el.textContent).toContain("待审回复所属话题");

    // Clicking a pending new topic (no topicId) expands inline and never opens topicId 0
    const newTopicRow = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("待审新主帖标题")
    );
    expect(newTopicRow).toBeDefined();
    await act(async () => {
      newTopicRow!.click();
    });
    expect(onOpenTopicById).not.toHaveBeenCalled();

    // Clicking a pending reply opens the parent topic
    const replyRow = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("待审回复所属话题")
    );
    expect(replyRow).toBeDefined();
    await act(async () => {
      replyRow!.click();
    });
    expect(onOpenTopicById).toHaveBeenCalledWith(8888, "待审回复所属话题", 1);
  });

  it("labels notification_type 20 (post_approved) explicitly in MessagesView and helpers", async () => {
    expect(classifyNotificationCategory({ notificationType: 20 })).toBe("SYSTEM");
    expect(notificationFallbackVerb(20)).toBe("你的帖子已通过审核");
    expect(
      resolveNotificationCornerIcon({
        id: 2001,
        notificationType: 20,
        read: false,
        createdAt: "",
        title: "已通过的话题",
        actorUsername: "系统",
      })
    ).toBeTruthy();

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request") {
        const url = String(args?.url || "");
        if (url.includes("/notifications.json")) {
          return jsonResponse({
            notifications: [
              {
                id: 5001,
                notification_type: 20,
                read: false,
                created_at: new Date().toISOString(),
                topic_id: 9988,
                post_number: 1,
                fancy_title: "【开源推广 Lindo】终于见面了",
                data: { post_url: "/t/lindo/9988/1" },
              },
            ],
          });
        }
      }
      return jsonResponse({});
    });

    const el = mount(
      React.createElement(MessagesView, {
        isAuthorized: true,
        isDark: true,
        currentUser: {
          userId: 1,
          username: "jedilus",
          displayName: "Jedilus",
          avatarTemplate: "",
          trustLevel: 3,
        },
        selectedTopicId: null,
        pmRefreshNonce: 0,
        onOpenNotificationTopic: vi.fn(),
        onUnreadCleared: vi.fn(),
        onOpenAuth: vi.fn(),
        onOpenChat: vi.fn(),
      })
    );
    await flush(10);

    expect(el.textContent).toContain("帖子已通过审核");
    expect(el.textContent).toContain("【开源推广 Lindo】终于见面了");
  });

  it("keeps DiscoverView and ProfileSettingsView scroll containers full-width with centered max-width inner containers", async () => {
    invokeMock.mockImplementation(async () => jsonResponse({ topic_list: { topics: [] }, users: [] }));

    const discoverEl = mount(
      React.createElement(DiscoverView, {
        categories: CATEGORIES,
        isAuthorized: true,
        onSelectTopic: vi.fn(),
        onSelectCategoryInHome: vi.fn(),
        onSelectTagInHome: vi.fn(),
        onOpenGlobalSearch: vi.fn(),
        onOpenPortalUrl: vi.fn(),
      })
    );
    await flush(6);

    const discoverScroll = discoverEl.querySelector('[data-discover-scroll="1"]') as HTMLElement | null;
    const discoverInner = discoverEl.querySelector('[data-discover-container="1"]') as HTMLElement | null;
    expect(discoverScroll).not.toBeNull();
    expect(discoverInner).not.toBeNull();
    expect(discoverScroll!.className).toContain("lindo-scroll");
    expect(discoverScroll!.className).not.toMatch(/\bmax-w-/);
    expect(discoverInner!.className).toContain("mx-auto");
    expect(discoverInner!.className).toContain("w-full");
    expect(discoverInner!.className).toContain("max-w-5xl");

    const profileEl = mount(
      React.createElement(ProfileSettingsView, {
        isAuthorized: true,
        isDark: true,
        currentUser: {
          userId: 1,
          username: "jedilus",
          displayName: "Jedilus",
          avatarTemplate: "",
          trustLevel: 3,
        },
        savedAccounts: [],
        preferences: {
          appearance: "dark",
          themeOption: "WARM_ORANGE",
          fontScale: 1,
          splitFraction: 0.42,
          compactFeed: true,
          defaultSearchExpanded: true,
          enableAnimations: true,
          echRoutingMode: "smart_bypass",
        },
        readFloors: {},
        drafts: {},
        knownTopics: [],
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
        onHistoryCleared: vi.fn(),
        onDraftsChanged: vi.fn(),
        onProfileUpdated: vi.fn(),
      })
    );
    await flush(4);

    const profileScroll = profileEl.querySelector('[data-profile-scroll="1"]') as HTMLElement | null;
    const profileInner = profileEl.querySelector('[data-profile-container="1"]') as HTMLElement | null;
    expect(profileScroll).not.toBeNull();
    expect(profileInner).not.toBeNull();
    expect(profileScroll!.className).toContain("lindo-scroll");
    expect(profileScroll!.className).not.toMatch(/\bmax-w-/);
    expect(profileInner!.className).toContain("mx-auto");
    expect(profileInner!.className).toContain("w-full");
    expect(profileInner!.className).toContain("max-w-3xl");
  });
});
