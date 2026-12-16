import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { App } from "../App";
import {
  createDiscoverSession,
  GlobalSearchModal,
  ProfileSettingsView,
  PublicUserCardModal,
  SiteBadgesModal,
} from "../components/SecondaryScreens";
import {
  fetchSiteCategories, fetchUserCardDetail, fetchPublicUserProfile,
  clearTopicDetailCache,
  currentRecoveryEpoch,
  markSingleNotificationRead,
  publishReply,
  publishTopic,
  resetNotificationReadState,
  siteRequest,
  uploadMediaToSite,
} from "../lib/api";
import { discourseMessageBus } from "../lib/messageBus";
import { buildDiagReport, clearDiagEntries, formatLast10sApiTraffic, getDiagEntries } from "../lib/diagnostics";
import { initialVerificationStatus, verificationStatus } from "../lib/verificationStatus";

const { listeners, invoke } = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: async (name: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

it.each([true, false])("home only reuses an authenticated browser login (fresh=%s)", async fresh => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  clearTopicDetailCache();
  const paths: string[] = [];
  const user = { userId: 1, username: "reader" };
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") return {
      platform: "macos", isAuthorized: true, recentBrowserLoginMs: fresh ? 8000 : 0, state: { currentUser: user },
    };
    if (cmd === "site_request") {
      const path = new URL(args.url).pathname;
      paths.push(path);
      const body = path === "/latest.json" ? { topic_list: { topics: [{ id: 10, title: "home", posts_count: 1 }] } }
        : path === "/session/current.json" ? { current_user: user } : {};
      return { status: 200, body: JSON.stringify(body) };
    }
    return {};
  });
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    await act(async () => root.render(React.createElement(App)));
    expect(paths).toContain("/latest.json");
    await act(async () => listeners.get("lindo://state-updated")!({ payload: null }));
    expect(paths.filter(p => p === "/session/current.json")).toHaveLength(fresh ? 0 : 1);
    expect(paths.filter(p => p === "/site.json" || p.startsWith("/u/"))).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("home and profile never try a different endpoint after a challenge", async () => {
  clearTopicDetailCache();
  const paths: string[] = [];
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd !== "site_request") return {};
    paths.push(new URL(args.url).pathname);
    return { status: 429, isChallenge: true, body: "" };
  });
  await fetchSiteCategories();
  await expect(fetchPublicUserProfile("alpha")).rejects.toMatchObject({status: 429});
  expect(paths).toEqual(["/site.json", "/u/alpha.json"]);
});

it("home avoids duplicate card reads and never reuses them across accounts", async () => {
  clearTopicDetailCache();
  let calls = 0;
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd !== "site_request") return {};
    return { status: 200, body: JSON.stringify({ user: { username: "alpha", id: ++calls } }) };
  });
  await Promise.all([fetchUserCardDetail("alpha"), fetchUserCardDetail("alpha")]);
  expect((await fetchUserCardDetail("alpha")).user.id).toEqual(1);
  resetNotificationReadState();
  expect((await fetchUserCardDetail("alpha")).user.id).toEqual(2);
  clearTopicDetailCache();
});

it.each(["sidebar", "corner-pill", "automatic", "reconnect-sidebar"])(
  "%s passive verification dismisses the shield while staying in Settings without a proactive Settings row",
  async entry => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const originalInnerWidth = window.innerWidth;
    if (entry === "corner-pill") {
      Object.defineProperty(window, "innerWidth", { value: 720, configurable: true, writable: true });
    } else {
      Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
    }
    let finish!: (ready: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    invoke.mockReset().mockImplementation(async (cmd: string) => {
      if (cmd === "bootstrap_state") return { platform: "macos", isAuthorized: false, state: { expiredUsername: "tester" } };
      if (cmd === "site_verify") return pending;
      if (cmd === "site_request") return { status: 200, body: "{}" };
      return {};
    });
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    const node = document.body.appendChild(document.createElement("div"));
    const root = createRoot(node);
    const button = (label: string) => [...node.querySelectorAll("button")].find(el => el.textContent?.includes(label));
    const shield = () => node.querySelector<HTMLButtonElement>('[data-testid="siderail-shield-verify"]');
    const reconnect = () => node.querySelector<HTMLButtonElement>('[data-testid="siderail-reconnect"]');
    const delayed = entry === "reconnect-sidebar";
    const automatic = entry === "automatic" || delayed;
    async function event(name: string, payload: unknown) {
      const listener = listeners.get("lindo://" + name);
      expect(listener).toBeDefined();
      await act(async () => listener!({ payload }));
    }
    try {
      await act(async () => root.render(React.createElement(App)));
      expect(button("我的")).toBeDefined();
      await act(async () => button("我的")!.click());
      // Settings must never render proactive manual "站点安全验证" row in idle state
      expect(button("站点安全验证")).toBeUndefined();

      await event("cf-attention-needed", true);
      // Settings still omits proactive manual row even when attention is needed; passive entrypoints take over
      expect(button("站点安全验证")).toBeUndefined();
      expect(shield()).toBeTruthy();
      if (entry === "corner-pill") {
        expect(button("连接需安全确认 · 去验证")).toBeDefined();
      }
      if (!automatic) {
        const trigger = entry === "sidebar" ? shield() : button("连接需安全确认 · 去验证");
        expect(trigger).toBeTruthy();
        await act(async () => trigger!.click());
        expect(invoke).toHaveBeenCalledWith("site_verify", expect.objectContaining({ manual: true, forceRefresh: false }));
      }
      if (automatic) {
        await event("verify-pill", { round: 7, stage: "checking", visible: true });
        await event("verify-pill", { round: 7, stage: "panel", visible: false });
      }
      await event("verify-pill", { round: 7, stage: "recovering", visible: false });
      await event("cf-attention-needed", true);
      expect(shield()).toBeNull();
      expect(button("站点安全验证")).toBeUndefined();
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(automatic ? 0 : 1);
      if (delayed) {
        await event("verify-pill", { round: 7, stage: "unavailable", visible: false });
        await event("cf-attention-needed", true);
        expect(shield()).toBeNull();
        expect(button("站点安全验证")).toBeUndefined();
        expect(reconnect()?.getAttribute("aria-label")).toBe("重试论坛连接");
        expect(invoke.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(0);
        await act(async () => { reconnect()!.click(); reconnect()!.click(); });
        expect(invoke.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(1);
        expect(invoke).toHaveBeenCalledWith("site_verify", expect.objectContaining({ manual: true, forceRefresh: false }));
        await event("verify-pill", { round: 7, stage: "recovering", visible: false });
      }
      await event("verify-pill", { round: 7, stage: "done", visible: false });
      await event("verified", undefined);
      await act(async () => finish(true));
      expect(shield()).toBeNull();
      expect(reconnect()).toBeNull();
      expect(button("站点安全验证")).toBeUndefined();
      if (entry !== "automatic") {
        expect(node.textContent).toContain("站点验证已完成");
      }
    } finally {
      Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true, writable: true });
      await act(async () => { finish(false); root.unmount(); });
      node.remove();
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  { outcome: "confirmed", closed: true, status: 200, expectReads: 2 },
  { outcome: "cancelled", closed: false, status: 200, expectReads: 1 },
  { outcome: "still challenged", closed: true, status: 403, expectReads: 2 },
  { outcome: "server rate limit", closed: true, status: 429, expectReads: 2 },
  { outcome: "also receives a native ready event", closed: true, status: 200, expectReads: 2 },
  { outcome: "confirmed in Messages", fromMessages: true, closed: true, status: 200, expectReads: 2 },
  { outcome: "cancelled in Messages", fromMessages: true, closed: false, status: 200, expectReads: 1 },
  { outcome: "confirmed in Messages but Home is challenged again", fromMessages: true, closed: true, status: 403, expectReads: 2 },
])("restores the blocked Mac home feed after the site window is $outcome", async scenario => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  clearTopicDetailCache();
  let reads = 0;
  let confirmed = false;
  let finish!: (value: boolean) => void;
  const confirmation = new Promise<boolean>(resolve => { finish = resolve; });
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") return { platform: "macos", isAuthorized: true, state: { currentUser: { id: 1, username: "reader" } } };
    if (cmd === "site_verify") return confirmation;
    if (cmd === "site_request" && new URL(args.url).pathname === "/notifications.json") {
      return scenario.fromMessages && !confirmed
        ? { status: 403, isChallenge: true, body: "" }
        : { status: 200, body: '{"notifications":[]}' };
    }
    if (cmd === "site_request" && new URL(args.url).pathname === "/latest.json") {
      const status = ++reads === 1 ? 403 : scenario.status;
      return { status, isChallenge: status === 403, body: status === 200
        ? JSON.stringify({topic_list:{topics:[{id:77, title:"关窗后可读的话题", posts_count:1}]}})
        : status === 429 ? '{"errors":["请稍后重试"]}' : "" };
    }
    if (cmd === "site_request") return { status: 200, body: "{}" };
    return {};
  });
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const switchTab = async (label: string) => {
    const tab = [...node.querySelectorAll("aside button")].find(el => el.textContent === label);
    expect(tab).toBeDefined();
    await act(async () => (tab as HTMLButtonElement).click());
  };
  try {
    await act(async () => root.render(React.createElement(App)));
    if (scenario.fromMessages) await switchTab("消息");
    const verify = [...node.querySelectorAll("button")].find(el => el.textContent === "去验证");
    expect(verify).toBeDefined();
    await act(async () => verify!.click());
    if (scenario.outcome.startsWith("also") || (scenario.fromMessages && scenario.closed)) {
      await act(async () => listeners.get("lindo://verified")!({payload:{refreshBlocked:true}}));
    }
    confirmed = scenario.closed;
    await act(async () => finish(confirmed));
    if (scenario.fromMessages) {
      expect(reads).toBe(1);
      await switchTab("首页");
      expect(reads).toBe(scenario.expectReads);
      await switchTab("消息");
      await switchTab("首页");
    }
    expect(reads).toBe(scenario.expectReads);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(1);
    if (scenario.closed && scenario.status === 200) {
      expect(node.textContent).toContain("关窗后可读的话题");
      expect(node.textContent).not.toContain("需要完成站点验证");
    } else if (scenario.status === 429) {
      expect(node.textContent).toContain("请稍后重试");
    } else {
      expect(node.textContent).toContain("需要完成站点验证");
    }
  } finally {
    await act(async () => root.unmount());
    node.remove();
    clearTopicDetailCache();
    vi.unstubAllGlobals();
  }
});

it("offers re-login before a topic challenge while the saved account is still present", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") return {
      platform: "macos", isAuthorized: true, state: { currentUser: { username: "reader" } },
    };
    if (cmd === "site_request") {
      if (args.url.endsWith("/session/current.json")) {
        listeners.get("lindo://session-login-hint")!({ payload: { username: "reader", needed: true } });
        return { status: 404, body: "", diag: { contentType: "text/plain; charset=utf-8" } };
      }
      return { status: 200, body: "{}" };
    }
    return false;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
  const hint = async (needed: boolean, username = "reader") => {
    await act(async () => listeners.get("lindo://session-login-hint")!({ payload: { username, needed } }));
  };
  try {
    await act(async () => root.render(React.createElement(App)));
    expect(button("重新登录")).toBeDefined();
    await act(async () => listeners.get("lindo://cf-attention-needed")!({ payload: true }));
    expect(host.querySelector('[data-testid="siderail-shield-verify"]')).toBeNull();
    await hint(false, "another-account");
    expect(button("重新登录")).toBeDefined();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="关闭登录提醒"]')!.click());
    await hint(true);
    expect(button("重新登录")).toBeUndefined();
    expect(host.querySelector('[data-testid="siderail-shield-verify"]')).toBeTruthy();
    await hint(false);
    await hint(true);
    await act(async () => button("重新登录")!.click());
    expect(button("系统浏览器授权")).toBeDefined();
    expect(button("稍后再说")).toBeDefined();
    await act(async () => button("使用 Linuxdo 登录")!.click());
    const windows = invoke.mock.calls.filter(([cmd]) => cmd === "site_verify");
    expect(windows).toHaveLength(1);
    expect(windows[0][1]).toMatchObject({ login: true });
    expect(invoke.mock.calls.some(([cmd]) => cmd === "logout_account" || cmd === "clear_expired_notice")).toBe(false);
    await hint(false);
    expect(button("重新登录")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows the existing re-login action when a security window confirms an expired account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  let expired = false;
  let closeWindow!: (value: boolean) => void;
  const windowResult = new Promise<boolean>(resolve => { closeWindow = resolve; });
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") return {
      platform: "macos", isAuthorized: !expired,
      state: expired ? { expiredUsername: "reader" } : { currentUser: { username: "reader" } },
    };
    if (cmd === "site_verify") return windowResult;
    if (cmd === "site_request") {
      if (args.url.includes("/session/current.json")) return { status: 404, body: "" };
      return { status: 200, body: "{}" };
    }
    return {};
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(App)));
    await act(async () => listeners.get("lindo://cf-attention-needed")!({ payload: true }));
    const shield = host.querySelector<HTMLButtonElement>('[data-testid="siderail-shield-verify"]');
    expect(shield).toBeTruthy();
    await act(async () => shield!.click());
    expired = true;
    await act(async () => {
      listeners.get("lindo://cf-attention-needed")!({ payload: false });
      listeners.get("lindo://state-updated")!({ payload: null });
      closeWindow(false);
    });
    expect(host.textContent).toContain("@reader 登录已过期");
    expect([...host.querySelectorAll("button")].some(el => el.textContent === "重新登录")).toBe(true);
    expect(host.querySelector('[data-testid="siderail-shield-verify"]')).toBeNull();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "site_verify")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("ignores old attention while reconnecting and accepts a new verification round", () => {
  const recovering = verificationStatus(initialVerificationStatus, {
    type: "progress", event: { round: 7, stage: "recovering", visible: false },
  });
  const offline = verificationStatus(recovering, {
    type: "progress", event: { round: 7, stage: "unavailable", visible: false },
  });
  expect(offline.attentionNeeded).toBe(false);
  expect(verificationStatus(offline, {
    type: "progress", event: { round: 6, stage: "panel", visible: true },
  })).toEqual(offline);
  expect(verificationStatus(offline, { type: "attention", needed: true })).toEqual(offline);
  const next = verificationStatus(offline, {
    type: "progress", event: { round: 8, stage: "checking", visible: true },
  });
  expect(verificationStatus(next, { type: "attention", needed: true }).attentionNeeded).toBe(true);
});

it("keeps locally skipped polls out of network counts and visible reader recovery", async () => {
  const request = () => siteRequest("https://linux.do/t/799/posts.json", "GET", undefined,
    { "Discourse-Background": "true" }, { silentDiag: true });
  const epoch = currentRecoveryEpoch();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    const before = formatLast10sApiTraffic();
    invoke.mockReset()
      .mockResolvedValueOnce({ status: 403, isChallenge: true, body: "", diag: { localCooldown: true } })
      .mockResolvedValueOnce({ status: 429, body: '{"localCooldown":true}', diag: { localCooldown: true } })
      .mockResolvedValueOnce({ status: 429, body: '{"localCooldown":true,"extras":{"wait_seconds":8.17}}' });
    await request();
    await request();
    expect(formatLast10sApiTraffic()).toEqual(before);
    expect(currentRecoveryEpoch()).toBe(epoch);
    await request();
    expect(formatLast10sApiTraffic()).toContain("->429");
    expect(currentRecoveryEpoch()).toBe(epoch + 1);
  } finally {
    clock.mockRestore();
  }
});

it("reports unavailable reads as waiting for connection and never opens verification on their behalf", async () => {
  invoke.mockReset().mockRejectedValue("论坛连接尚未恢复");
  await expect(siteRequest("https://linux.do/latest.json")).rejects.toMatchObject({
    message: "论坛连接尚未恢复", retryReadAfterVerification: true, isVerification: false,
  });
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["site_request"]);
});

it.each(["topic", "reply"])("returns the %s submission to the author after verification without posting twice", async type => {
  const text = "回复内容保留在编辑器里";
  const submit = () => type === "topic"
    ? publishTopic({ title: "讨论", raw: text, categoryId: 4, tags: [] })
    : publishReply({ topicId: 482293, raw: text, replyToPostNumber: 2 });
  invoke.mockReset().mockRejectedValueOnce("论坛连接已恢复，请确认后重新提交");
  await expect(submit()).rejects.toThrow("请确认后重新提交");
  expect(invoke.mock.calls).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith("site_request", expect.objectContaining({
    method: "POST", form: expect.objectContaining({ raw: text }),
  }));
  invoke.mockResolvedValueOnce({ status: 200, body: '{"action":"enqueued"}' });
  await expect(submit()).resolves.toMatchObject({ pendingReview: true });
  expect(invoke.mock.calls).toHaveLength(2);
});

it("narrow window returns from a message topic back to Messages without resetting its sub-tab", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const originalInnerWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { value: 720, configurable: true, writable: true });
  clearTopicDetailCache();

  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") {
      return { platform: "macos", isAuthorized: true, state: { currentUser: { id: 1, username: "reader" } } };
    }
    if (cmd === "site_request") {
      const path = new URL(args.url).pathname;
      if (path === "/latest.json") {
        return { status: 200, body: JSON.stringify({ topic_list: { topics: [{ id: 10, title: "首页热门帖子", posts_count: 1 }] } }) };
      }
      if (path === "/notifications.json") {
        return {
          status: 200,
          body: JSON.stringify({
            notifications: [
              {
                id: 501,
                notification_type: 2,
                read: false,
                topic_id: 909,
                post_number: 2,
                fancy_title: "消息来源验证帖",
                data: { display_username: "bob", topic_title: "消息来源验证帖" },
              },
            ],
          }),
        };
      }
      if (path.startsWith("/topics/private-messages/")) {
        return {
          status: 200,
          body: JSON.stringify({
            users: [{ id: 2, username: "bob", name: "Bob", avatar_template: "" }],
            topic_list: {
              topics: [
                {
                  id: 991,
                  title: "私信来源对话",
                  slug: "pm-origin",
                  posts_count: 2,
                  archetype: "private_message",
                  posters: [{ user_id: 2 }],
                },
              ],
            },
          }),
        };
      }
      if (path.startsWith("/t/991")) {
        return {
          status: 200,
          body: JSON.stringify({
            id: 991,
            title: "私信来源对话",
            slug: "pm-origin",
            archetype: "private_message",
            posts_count: 1,
            post_stream: {
              stream: [1001],
              posts: [{ id: 1001, post_number: 1, username: "bob", cooked: "<p>私信正文内容</p>", created_at: "2026-12-05T10:00:00Z" }],
            },
          }),
        };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  });

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));

  try {
    await act(async () => root.render(React.createElement(App)));
    const messagesTab = buttonContaining("消息");
    expect(messagesTab).toBeDefined();
    await act(async () => messagesTab!.click());

    // Switch to 私信 sub-tab inside MessagesView
    const pmSubTab = buttonContaining("私信");
    expect(pmSubTab).toBeDefined();
    await act(async () => pmSubTab!.click());
    expect(node.textContent).toContain("私信来源对话");

    // Open the PM topic in narrow overlay reader
    const pmRow = buttonContaining("私信来源对话");
    expect(pmRow).toBeDefined();
    await act(async () => pmRow!.click());
    expect(node.textContent).toContain("私信正文内容");

    // Click Back in TopicReaderPane -> must return directly to Messages > 私信 (not HOME)
    const backBtn = node.querySelector<HTMLButtonElement>('button[aria-label="返回列表"]');
    expect(backBtn).toBeTruthy();
    await act(async () => backBtn!.click());
    expect(node.textContent).toContain("私信来源对话");
    expect(node.textContent).not.toContain("首页热门帖子");
  } finally {
    Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true, writable: true });
    await act(async () => root.unmount());
    node.remove();
    clearTopicDetailCache();
    vi.unstubAllGlobals();
  }
});

it("recovers DiscoverView hot topics and ProfileSettingsView sub-sheets after verification and drains pending reads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  clearTopicDetailCache();
  resetNotificationReadState();

  let topReads = 0;
  let bookmarkReads = 0;
  let markReadCalls = 0;
  let verifyResolves = 0;

  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") {
      return { platform: "macos", isAuthorized: true, state: { currentUser: { id: 1, username: "reader" } } };
    }
    if (cmd === "site_verify") {
      verifyResolves += 1;
      // Match real Rust bridge.rs order: emit `lindo://verified` BEFORE returning `true`!
      listeners.get("lindo://verified")?.({ payload: { refreshBlocked: true } });
      await new Promise((r) => setTimeout(r, 5));
      return true;
    }
    if (cmd === "site_request") {
      const path = new URL(args.url).pathname;
      if (path === "/notifications/mark-read.json") {
        markReadCalls += 1;
        return markReadCalls === 1
          ? { status: 403, isChallenge: true, body: "" }
          : { status: 200, body: '{"success":"OK"}' };
      }
      if (path === "/top.json") {
        topReads += 1;
        return topReads === 1
          ? { status: 403, isChallenge: true, body: "" }
          : { status: 200, body: JSON.stringify({ topic_list: { topics: [{ id: 88, title: "验证恢复后的热门榜", posts_count: 5, views: 99 }] } }) };
      }
      if (path.includes("/bookmarks.json")) {
        bookmarkReads += 1;
        return bookmarkReads === 1
          ? { status: 403, isChallenge: true, body: "" }
          : {
              status: 200,
              body: JSON.stringify({
                user_bookmark_list: {
                  bookmarks: [{ id: 1, topic_id: 301, title: "恢复后的书签条目", linked_post_number: 1 }],
                },
              }),
            };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  });

  // Queue a failed notification mark-read so handleTriggerVerify must drain it on completion.
  await markSingleNotificationRead(707);
  expect(markReadCalls).toBe(1);

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));

  try {
    await act(async () => root.render(React.createElement(App)));

    // 1. DiscoverView shows 去验证 on 403 challenge and reloads after verification + drains mark-read
    await act(async () => buttonContaining("发现")!.click());
    expect(node.textContent).toContain("去验证");
    await act(async () => {
      buttonContaining("去验证")!.click();
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(verifyResolves).toBe(1);
    expect(topReads).toBe(2);
    expect(markReadCalls).toBe(1); // Do not send the backlog with the visible read.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1300)); });
    expect(markReadCalls).toBe(2);
    expect(node.textContent).toContain("验证恢复后的热门榜");

    // 2. ProfileSettingsView bookmarks sub-sheet shows 去验证 on 403 challenge and recovers on verify
    await act(async () => buttonContaining("我的")!.click());
    expect(buttonContaining("站点安全验证")).toBeUndefined();
    await act(async () => buttonContaining("收藏")!.click());
    expect(node.textContent).toContain("去验证");
    await act(async () => {
      buttonContaining("去验证")!.click();
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(verifyResolves).toBe(2);
    expect(bookmarkReads).toBe(2);
    expect(node.textContent).toContain("恢复后的书签条目");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    clearTopicDetailCache();
    resetNotificationReadState();
    vi.unstubAllGlobals();
  }
});

it("narrow window DISCOVER reader subscribes to MessageBus and handles Cmd+[ back shortcut", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const originalInnerWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { value: 720, configurable: true, writable: true });
  clearTopicDetailCache();

  const subscribeSpy = vi.spyOn(discourseMessageBus, "subscribe");

  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") {
      return { platform: "macos", isAuthorized: true, state: { currentUser: { id: 1, username: "reader" } } };
    }
    if (cmd === "site_request") {
      const path = new URL(args.url).pathname;
      if (path === "/top.json") {
        return { status: 200, body: JSON.stringify({ topic_list: { topics: [{ id: 456, title: "发现页窄窗话题", posts_count: 1, views: 10 }] } }) };
      }
      if (path.startsWith("/t/456")) {
        return {
          status: 200,
          body: JSON.stringify({
            id: 456,
            title: "发现页窄窗话题",
            slug: "discover-narrow",
            posts_count: 1,
            post_stream: {
              stream: [5001],
              posts: [{ id: 5001, post_number: 1, username: "alice", cooked: "<p>窄窗正文内容</p>", created_at: "2026-12-06T00:00:00Z" }],
            },
          }),
        };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  });

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));

  try {
    await act(async () => root.render(React.createElement(App)));
    await act(async () => buttonContaining("发现")!.click());
    expect(node.textContent).toContain("发现页窄窗话题");

    // Open topic from Discover in narrow overlay
    await act(async () => buttonContaining("发现页窄窗话题")!.click());
    expect(node.textContent).toContain("窄窗正文内容");
    expect(subscribeSpy).toHaveBeenCalledWith("/topic/456", expect.any(Function));

    // Cmd+[ closes narrow reader overlay back to Discover
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", metaKey: true, bubbles: true }));
    });
    expect(node.textContent).not.toContain("窄窗正文内容");
    expect(node.textContent).toContain("热门话题");
  } finally {
    subscribeSpy.mockRestore();
    Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true, writable: true });
    await act(async () => root.unmount());
    node.remove();
    clearTopicDetailCache();
    vi.unstubAllGlobals();
  }
});

it("ProfileSettingsView keeps activityError and bookmarksError visible with verify/retry when list has <25 items and !hasMore", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let activityCalls = 0;
  let bookmarkCalls = 0;
  const onTriggerVerify = vi.fn();

  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "site_request") {
      const url = new URL(args.url);
      if (url.pathname === "/user_actions.json") {
        activityCalls += 1;
        // 1st call ("全部" filter): returns 2 items (< 25, so activityHasMore === false)
        if (activityCalls === 1) {
          return {
            status: 200,
            body: JSON.stringify({
              user_actions: [
                { topic_id: 101, post_number: 1, title: "已加载的动态条目", action_type: 4, created_at: "2026-12-06T00:00:00Z" },
              ],
            }),
          };
        }
        // 2nd call (switching filter): hits 403 challenge while old list (<25 items) remains rendered
        if (activityCalls === 2) {
          return { status: 403, isChallenge: true, body: "" };
        }
        // 3rd call (after verification): recovers
        return {
          status: 200,
          body: JSON.stringify({
            user_actions: [
              { topic_id: 202, post_number: 2, title: "筛选恢复后的新动态", action_type: 5, created_at: "2026-12-06T01:00:00Z" },
            ],
          }),
        };
      }
      if (url.pathname.includes("/bookmarks.json")) {
        bookmarkCalls += 1;
        // 1st call: returns 1 item with hasMore=false
        if (bookmarkCalls === 1) {
          return {
            status: 200,
            body: JSON.stringify({
              user_bookmark_list: {
                bookmarks: [{ id: 1, topic_id: 301, title: "已有书签条目", linked_post_number: 1 }],
              },
            }),
          };
        }
        // 2nd call (re-entering bookmarks): hits 403 challenge while previous item stays rendered and !bookmarksHasMore
        return { status: 403, isChallenge: true, body: "" };
      }
      if (url.pathname.includes("/follow/following.json")) {
        return {
          status: 200,
          body: JSON.stringify([{ username: "friend1", name: "已关注好友", avatar_template: "", trust_level: 2 }]),
        };
      }
      if (url.pathname.includes("/follow/followers.json")) {
        return { status: 403, isChallenge: true, body: "" };
      }
      if (url.pathname.includes("/user-badges/")) {
        return {
          status: 200,
          body: JSON.stringify({
            badges: [{ id: 10, name: "铜质初见徽章", description: "测试", badge_type_id: 3 }],
            user_badges: [{ badge_id: 10 }],
          }),
        };
      }
      if (url.pathname === "/badges.json") {
        return { status: 403, isChallenge: true, body: "" };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  });

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const baseProps = {
    isAuthorized: true,
    isDark: true,
    currentUser: {
      userId: 1,
      username: "reader",
      displayName: "Reader",
      avatarTemplate: "",
      trustLevel: 2,
    },
    savedAccounts: [],
    preferences: {} as any,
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
    cfAttentionNeeded: false,
    verifyActive: false,
    lastVerifiedAtMs: null as number | null,
    onTriggerVerify,
  };

  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));

  try {
    await act(async () => root.render(React.createElement(ProfileSettingsView, baseProps)));

    // Open 活动 -> loads 1 item (<25 -> !activityHasMore)
    await act(async () => buttonContaining("活动")!.click());
    expect(node.textContent).toContain("已加载的动态条目");

    // Settings stays mounted behind the sheet and also has controls containing “回复”.
    const repliesTab = [...node.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "我的回复"
    );
    expect(repliesTab).toBeDefined();
    await act(async () => repliesTab!.click());
    expect(activityCalls).toBe(2);
    expect(baseProps.onUpdatePreferences).not.toHaveBeenCalled();
    expect(node.textContent).toContain("已加载的动态条目");
    const verifyBtn = buttonContaining("去验证");
    const retryBtn = buttonContaining("重试");
    expect(verifyBtn).toBeDefined();
    expect(retryBtn).toBeDefined();
    await act(async () => verifyBtn!.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(1);

    // Verification completes -> auto-reloads activity filter
    await act(async () =>
      root.render(React.createElement(ProfileSettingsView, { ...baseProps, lastVerifiedAtMs: 1001 }))
    );
    expect(activityCalls).toBe(3);
    expect(node.textContent).toContain("筛选恢复后的新动态");

    // Close 活动 and open 收藏 -> loads 1 bookmark (!bookmarksHasMore), close and re-open -> fails with 403 while item stays rendered
    const closeSubSheetBtn = () => node.querySelector<HTMLButtonElement>('button[aria-label="关闭"]');
    await act(async () => closeSubSheetBtn()!.click());
    await act(async () => buttonContaining("收藏")!.click());
    expect(node.textContent).toContain("已有书签条目");
    await act(async () => closeSubSheetBtn()!.click());
    await act(async () => buttonContaining("收藏")!.click());
    expect(node.textContent).toContain("已有书签条目");
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();

    // Close 收藏 and open 关注 -> loads 1 following user, switch to 我的粉丝 -> fails with 403 and exposes verify/retry
    await act(async () => closeSubSheetBtn()!.click());
    await act(async () => buttonContaining("关注")!.click());
    expect(node.textContent).toContain("已关注好友");
    const followersTabBtn = [...node.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "我的粉丝"
    );
    expect(followersTabBtn).toBeDefined();
    await act(async () => followersTabBtn!.click());
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();

    // Close 关注 and open 徽章 -> loads 1 bronze badge, filter by 金质 (filteredBadges.length === 0),
    // switch to 全站徽章 -> fails with 403 -> badgesError banner with verify/retry must STILL render!
    await act(async () => closeSubSheetBtn()!.click());
    await act(async () => buttonContaining("徽章")!.click());
    expect(node.textContent).toContain("铜质初见徽章");
    const goldTierBtn = [...node.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "金"
    );
    expect(goldTierBtn).toBeDefined();
    await act(async () => goldTierBtn!.click());
    expect(node.textContent).toContain("暂无匹配的徽章数据");
    const siteBadgesTabBtn = [...node.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "全站徽章"
    );
    expect(siteBadgesTabBtn).toBeDefined();
    await act(async () => siteBadgesTabBtn!.click());
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("GlobalSearchModal, PublicUserCardModal, and SiteBadgesModal offer verify/retry actions and auto-recover on lastVerifiedAtMs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let searchCalls = 0;
  let profileCalls = 0;
  let badgesCalls = 0;
  const onTriggerVerify = vi.fn();

  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "site_request") {
      const url = new URL(args.url);
      if (url.pathname === "/search.json") {
        searchCalls += 1;
        return searchCalls === 1
          ? { status: 403, isChallenge: true, body: "" }
          : {
              status: 200,
              body: JSON.stringify({
                posts: [{ id: 1, topic_id: 901, post_number: 1, username: "bob", blurb: "搜索命中摘要", created_at: "2026-12-06T00:00:00Z" }],
                topics: [{ id: 901, title: "搜索恢复后的话题", posts_count: 3, like_count: 2 }],
              }),
            };
      }
      if (url.pathname === "/u/targetuser.json" || url.pathname === "/u/targetuser/card.json") {
        if (url.pathname === "/u/targetuser.json") {
          profileCalls += 1;
        }
        return profileCalls === 1
          ? { status: 403, isChallenge: true, body: "" }
          : {
              status: 200,
              body: JSON.stringify({
                user: { id: 42, username: "targetuser", name: "恢复后的用户", trust_level: 3, avatar_template: "" },
              }),
            };
      }
      if (url.pathname === "/u/targetuser/summary.json") {
        return { status: 200, body: JSON.stringify({ user_summary: {} }) };
      }
      if (url.pathname === "/badges.json") {
        badgesCalls += 1;
        return badgesCalls === 1
          ? { status: 403, isChallenge: true, body: "" }
          : {
              status: 200,
              body: JSON.stringify({
                badges: [{ id: 7, name: "恢复后的徽章", description: "站点验证恢复测试", badge_type_id: 1 }],
              }),
            };
      }
      return { status: 200, body: "{}" };
    }
    return {};
  });

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));

  try {
    // 1. SiteBadgesModal: shows 去验证 + 重试 on 403 and recovers when lastVerifiedAtMs advances
    await act(async () =>
      root.render(
        React.createElement(SiteBadgesModal, {
          lastVerifiedAtMs: null,
          onTriggerVerify,
          onInspectBadge: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();
    await act(async () => buttonContaining("去验证")!.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(1);
    await act(async () =>
      root.render(
        React.createElement(SiteBadgesModal, {
          lastVerifiedAtMs: 2001,
          onTriggerVerify,
          onInspectBadge: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    expect(badgesCalls).toBe(2);
    expect(node.textContent).toContain("恢复后的徽章");

    // 2. PublicUserCardModal: shows 去验证 + 重试 on 403 and recovers when lastVerifiedAtMs advances
    await act(async () =>
      root.render(
        React.createElement(PublicUserCardModal, {
          username: "targetuser",
          isAuthorized: true,
          currentUsername: "reader",
          lastVerifiedAtMs: 2001,
          onTriggerVerify,
          onStartPm: vi.fn(),
          onOpenTopic: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();
    await act(async () => buttonContaining("去验证")!.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(2);
    await act(async () =>
      root.render(
        React.createElement(PublicUserCardModal, {
          username: "targetuser",
          isAuthorized: true,
          currentUsername: "reader",
          lastVerifiedAtMs: 2002,
          onTriggerVerify,
          onStartPm: vi.fn(),
          onOpenTopic: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    expect(profileCalls).toBe(2);
    expect(node.textContent).toContain("恢复后的用户");

    // 3. GlobalSearchModal: shows 去验证 + 重试 on 403 and recovers when lastVerifiedAtMs advances
    await act(async () =>
      root.render(
        React.createElement(GlobalSearchModal, {
          categories: [],
          lastVerifiedAtMs: 2002,
          onTriggerVerify,
          onSelectHit: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    // Click hot search keyword "Claude" (triggers immediate search with 0ms delay)
    await act(async () => buttonContaining("Claude")!.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(searchCalls).toBe(1);
    expect(buttonContaining("去验证")).toBeDefined();
    expect(buttonContaining("重试")).toBeDefined();
    await act(async () => buttonContaining("去验证")!.click());
    expect(onTriggerVerify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(
        React.createElement(GlobalSearchModal, {
          categories: [],
          lastVerifiedAtMs: 2003,
          onTriggerVerify,
          onSelectHit: vi.fn(),
          onClose: vi.fn(),
        })
      )
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(searchCalls).toBe(2);
    expect(node.textContent).toContain("搜索恢复后的话题");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("challenge-loop-hint banner displays env-specific actions, dismisses via command, and diag report includes chl429 & lastPassAge", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const commands: string[] = [];
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    commands.push(cmd);
    if (cmd === "bootstrap_state") {
      return {
        platform: "macos",
        isAuthorized: true,
        state: {
          preferences: { echRoutingMode: "system_default" },
        },
      };
    }
    if (cmd === "site_request") return { status: 200, body: "{}" };
    return {};
  });
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const buttonContaining = (label: string) =>
    [...node.querySelectorAll("button")].find((el) => el.textContent?.includes(label));
  try {
    await act(async () => root.render(React.createElement(App)));
    const listener = listeners.get("lindo://challenge-loop-hint");
    expect(listener).toBeDefined();

    // 1. System proxy shows proxy title, guidance link, and dismiss action
    await act(async () =>
      listener!({
        payload: { visible: true, env: "system_proxy", echMode: "smart_auto" },
      })
    );
    expect(node.querySelector('[data-testid="challenge-loop-guidance"]')).toBeTruthy();
    expect(node.textContent).toContain("近期多次触发站点验证");
    expect(node.textContent).not.toContain("当前代理节点可能正被站点频繁风控");
    expect(node.textContent).toContain("系统代理");
    expect(buttonContaining("查看排查方法")).toBeDefined();
    expect(buttonContaining("不再提示")).toBeDefined();

    // Dismissing calls dismiss_challenge_loop_hint and hides card
    await act(async () => buttonContaining("不再提示")!.click());
    expect(commands).toContain("dismiss_challenge_loop_hint");
    expect(node.querySelector('[data-testid="challenge-loop-guidance"]')).toBeNull();

    // 2. TUN env shows TUN guidance
    await act(async () =>
      listener!({
        payload: { visible: true, env: "tun", echMode: "smart_auto" },
      })
    );
    expect(node.textContent).toContain("TUN / 全局代理");

    // 3. Direct env uses direct-network title (does not blame a proxy node) and surfaces Redir-Host router hint
    await act(async () =>
      listener!({
        payload: { visible: true, env: "direct", echMode: "smart_auto" },
      })
    );
    expect(node.textContent).toContain("Redir-Host");
    expect(node.textContent).toContain("导出全部诊断日志");
    expect(node.textContent).not.toContain("当前代理节点可能正被站点频繁风控");

    // 4. Diagnostics report contains chl429 and lastPassAge fields
    const report = buildDiagReport("1.1.57", true, "ALL", {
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
      challenge429Streak: 2,
      chl429RecentCount: 5,
      lastPassAgeSecs: 495,
      mediaCacheEntries: 0,
      mediaCacheBytes: 0,
    });
    expect(report).toContain("chl429=5");
    expect(report).toContain("lastPassAge=495s");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps Discover rankings, scroll and reader on tab switches, and only re-fetches on refresh", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("innerWidth", 1360);
  clearTopicDetailCache();
  const calls: string[] = [];
  let resolveWeek!: (data: unknown) => void;
  let owner = "reader";
  const response = (data: unknown) => ({ status: 200, body: JSON.stringify(data) });
  const ranking = (title: string) => response({ topic_list: { topics: [
    { id: 705, title: title + "一", posts_count: 1, views: 100 },
    { id: 706, title: title + "二", posts_count: 1, views: 120 },
  ] } });
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "bootstrap_state") return {
      platform: "macos", isAuthorized: true,
      state: { currentUser: { userId: owner === "reader" ? 1 : 2, username: owner }, preferences: { autoOpenFirstTopic: false } },
    };
    if (cmd !== "site_request") return {};
    const url = new URL(args.url);
    if (url.pathname === "/top.json") {
      const period = url.searchParams.get("period")!;
      calls.push(owner + "/" + period);
      if (period === "weekly" && calls.length === 2) return new Promise(resolve => { resolveWeek = resolve; });
      return ranking(owner + period + calls.length);
    }
    const id = Number(url.pathname.match(/^\/t\/(705|706)/)?.[1]);
    if (id) return response({ id, title: "话题" + id, posts_count: 1, post_stream: { stream: [id],
      posts: [{ id, post_number: 1, username: "alice", cooked: "<p>榜单正文" + id + "</p>", created_at: "2026-12-06T00:00:00Z" }] } });
    return response({});
  });
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const scroll = () => node.querySelector<HTMLElement>("[data-discover-scroll]")!;
  const tap = async (text: string, selector = "aside button") => {
    const button = [...node.querySelectorAll<HTMLButtonElement>(selector)].find(el => el.textContent?.includes(text))!;
    await act(async () => button.click());
  };
  const hot = '[data-discover-section="hot-topics"] button';
  try {
    await act(async () => root.render(React.createElement(App)));
    expect(calls).toEqual([]);
    await tap("发现");
    expect(scroll().textContent).toContain("readerdaily1一");
    // Even with auto-open off and no selected topic, the wide reader
    // can be opened explicitly without fetching or marking a topic read.
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="展开右侧阅读栏"]')!.click());
    expect(node.querySelector('[data-pane="right"]')).toBeTruthy();
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="收起右侧阅读栏"]')!.click());
    expect(node.querySelector('[data-pane="right"]')).toBeNull();
    scroll().scrollTop = 134;
    scroll().dispatchEvent(new Event("scroll"));
    await tap("首页");
    await tap("发现");
    expect(calls).toEqual(["reader/daily"]);
    expect(scroll().scrollTop).toBe(134);
    await tap("本周", hot);
    await tap("首页");
    await tap("发现");
    await act(async () => resolveWeek(ranking("本周热门")));
    expect(scroll().textContent).toContain("本周热门一");
    expect(calls).toEqual(["reader/daily", "reader/weekly"]);
    const list = scroll();
    await tap("本周热门一", hot);
    expect(scroll()).toBe(list);
    expect(node.querySelector('[data-pane="right"]')?.textContent).toContain("榜单正文705");
    await tap("本周热门二", hot);
    // App debounces rapid skimming for 165 ms before sending the next request.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
    expect(scroll()).toBe(list);
    expect(node.querySelector('[data-pane="right"]')?.textContent).toContain("榜单正文706");
    expect(scroll().querySelector('[aria-current="true"]')?.textContent).toContain("本周热门二");
    for (const width of [720, 1360]) {
      vi.stubGlobal("innerWidth", width);
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      expect(scroll()).toBe(list);
      expect(node.textContent).toContain("榜单正文706");
    }
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="收起右侧阅读栏"]')!.click());
    expect(scroll()).toBe(list);
    expect(node.querySelector('[data-pane="right"]')).toBeNull();
    const reopen = node.querySelector<HTMLButtonElement>('[aria-label="展开右侧阅读栏"]')!;
    expect(reopen.style.color).toBe("var(--ink-secondary)");
    await act(async () => reopen.click());
    expect(scroll()).toBe(list);
    expect(node.querySelector('[data-pane="right"]')?.textContent).toContain("榜单正文706");
    expect(calls).toHaveLength(2);
    await tap("今日", hot);
    expect(scroll().textContent).toContain("readerdaily1一");
    await tap("本周", hot);
    expect(calls).toHaveLength(2);
    await act(async () => node.querySelector<HTMLButtonElement>('[title="刷新热门"]')!.click());
    expect(calls).toEqual(["reader/daily", "reader/weekly", "reader/weekly"]);
    expect(scroll().textContent).toContain("readerweekly3一");
    await tap("首页");
    owner = "other";
    await act(async () => listeners.get("lindo://state-updated")!({ payload: null }));
    await tap("发现");
    expect(scroll().textContent).toContain("otherdaily4一");
    expect(scroll().textContent).not.toContain("readerweekly");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    clearTopicDetailCache();
    vi.unstubAllGlobals();
  }
});

it("retains a successful ranking on 429 and does not retry on remount or unrelated verification", async () => {
  const session = createDiscoverSession();
  const response = { status: 200, body: JSON.stringify({ topic_list: {
    topics: [{ id: 17, title: "上次成功的热门话题", posts_count: 1, views: 5 }],
  } }) };
  invoke.mockReset().mockResolvedValueOnce(response)
    .mockResolvedValueOnce({ status: 429, body: '{"errors":["请稍后重试"]}', headers: { "retry-after": "60" } })
    .mockResolvedValueOnce(response);
  await session.load("daily", null);
  await session.load("daily", null, true);
  expect(session.read("daily")?.topics[0]?.id).toBe(17);
  expect(session.read("daily")?.error).toBeTruthy();
  await session.load("daily", null);
  await session.load("daily", 1000);
  expect(invoke).toHaveBeenCalledTimes(2);
  await session.load("daily", 1000, true);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(session.read("daily")?.error).toBeNull();
});

it("rejects an HTTP 200 error envelope without losing a ranking and accepts an empty list", async () => {
  const session = createDiscoverSession();
  const response = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
  invoke.mockReset()
    .mockResolvedValueOnce(response({ topic_list: { topics: [{ id: 71, title: "旧榜单" }] } }))
    .mockResolvedValueOnce(response({ errors: ["upstream error"] }))
    .mockResolvedValueOnce(response({ topic_list: { topics: [] } }));
  await session.load("daily", null);
  await session.load("daily", null, true);
  expect(session.read("daily")?.topics[0]?.id).toBe(71);
  expect(session.read("daily")?.error).toBeTruthy();
  await session.load("daily", null, true);
  expect(session.read("daily")?.topics).toEqual([]);
  expect(session.read("daily")?.error).toBeNull();
});

it("logs the actual preflight of a silent operation, keeping distinct 429 evidence", async () => {
  clearDiagEntries();
  let request = 0;
  invoke.mockReset().mockImplementation(async (cmd: string) => cmd === "site_request" ? {
    status: 429, body: "private_payload", rateLimitedMs: 8000, isChallenge: false,
    diag: { responseSource: "csrf", targetDispatched: false, cfRay: `edge-${++request}`, waitSource: "body" }
  } : undefined);
  for (let i = 0; i < 2; i++) {
    await siteRequest("https://linux.do/topics/timings?secret=private_query", "POST", {},
      { "Discourse-Background": "true" }, { silentDiag: true });
  }
  const entries = getDiagEntries();
  expect(entries.filter(e => e.status === 429)).toHaveLength(2);
  expect(entries[0]).toMatchObject({ method: "GET", path: "/session/csrf.json", tag: "RateLimit" });
  const report = buildDiagReport("test", true, "ALL");
  for (const text of ["edge-1", "edge-2", "source=csrf", "targetDispatched=false",
    "operation=POST /topics/timings", "waitSource=body", "waitHintMs=8000"]) expect(report).toContain(text);
  expect(report).not.toMatch(/private_query|private_payload|retry-after=|challengeSource=/);
  expect(formatLast10sApiTraffic()).toContain("GET /session/csrf.json->429");
  expect(formatLast10sApiTraffic()).not.toContain("POST /topics/timings");
});

it("exports upload 429 headers and route change without leaking filenames or response text", async () => {
  clearDiagEntries();
  invoke.mockReset().mockImplementation(async (cmd: string) => cmd === "site_upload" ? {
    status: 429, body: '{"errors":["secret_message"]}', rateLimitedMs: 9000, isChallenge: true,
    diag: { cfMitigated: "challenge", cfRay: "example-ray", rateLimitReset: "9", waitSource: "rate-limit-reset",
      responseSource: "target", targetDispatched: true, routeStart: "tun=0", routeEnd: "tun=1" }
  } : undefined);
  await expect(uploadMediaToSite("secret_file.png", "image/png", "YWJj")).rejects.toMatchObject({ status: 429 });
  const report = buildDiagReport("test", true, "ALL");
  for (const text of ["POST /uploads.json", "example-ray", "challengeSource=header", "rate-limit-reset=9",
    "waitSource=rate-limit-reset", "routeStart: tun=0", "routeEnd: tun=1", "targetDispatched=true"]) expect(report).toContain(text);
  expect(report).not.toMatch(/secret_message|secret_file|YWJj|retry-after=/);
  expect(formatLast10sApiTraffic()).toContain("POST /uploads.json->429");
});

it("keeps a local pause out of traffic and a client-only challenge out of raw headers", async () => {
  clearDiagEntries();
  invoke.mockReset().mockImplementation(async (cmd: string) => cmd === "site_request" ? {
    status: 429, body: "", diag: { responseSource: "local", targetDispatched: false, localCooldown: true }
  } : undefined);
  await siteRequest("https://linux.do/posts.json", "POST");
  expect(formatLast10sApiTraffic()).toBeNull();
  expect(getDiagEntries()[0].tag).toBe("LocalCooldown");
  expect(getDiagEntries()[0].summary).not.toContain("HTTP 429");
  invoke.mockResolvedValueOnce({ status: 403, isChallenge: true, body: "private_html", diag: { responseSource: "target" } });
  await siteRequest("https://linux.do/latest.json", "GET", undefined, undefined, { silentDiag: true });
  expect(getDiagEntries()[0].detail).toContain("challengeSource=client");
  expect(getDiagEntries()[0].detail).not.toMatch(/cf-mitigated|private_html/);
  clearDiagEntries();
});

it("records one HTTP sample when two operations share a single failed CSRF fetch", async () => {
  clearDiagEntries();
  let calls = 0;
  invoke.mockReset().mockImplementation(async (cmd: string) => cmd === "site_request" ? {
    status: 429, body: "limited", diag: { responseSource: "csrf", targetDispatched: false, sharedCsrf: ++calls > 1 }
  } : undefined);
  await siteRequest("https://linux.do/posts.json", "POST");
  await siteRequest("https://linux.do/topics/timings", "POST");
  expect(formatLast10sApiTraffic()?.match(/csrf.json->429/g)).toHaveLength(1);
  expect(getDiagEntries()[0].detail).toContain("sharedCsrf=true");
  clearDiagEntries();
});
