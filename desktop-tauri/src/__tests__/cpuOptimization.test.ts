// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TopicDetailModel, TopicSummary } from "../lib/types";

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

import { TopicReaderPane } from "../components/TopicReaderPane";
import { AvatarWithFlair } from "../components/SecondaryScreens";
import { desktopScreenTrack } from "../lib/api";
import { prepareCookedHtml } from "../lib/cooked";
import {
  clearDiagEntries,
  diagLog,
  getDiagEntries,
} from "../lib/diagnostics";
import {
  clearForumMediaBlobCache,
  clearUploadShortUrlCache,
  observeCookedForumImages,
  rememberUploadShortUrl,
} from "../lib/forumMedia";
import {
  isBackgroundMotionAllowed,
  isWindowActive,
  observeScrollActivity,
  setModalMotionPaused,
  setWindowFocusedState,
} from "../lib/scrollActivity";
import { resolveUiVisualMode, UiVisualModeProvider } from "../lib/uiVisualMode";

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

const SAMPLE_SUMMARY: TopicSummary = {
  id: 901,
  title: "CPU Audit Topic",
  slug: "cpu-audit-topic",
  postsCount: 2,
  replyCount: 1,
  views: 42,
  likeCount: 3,
  highestPostNumber: 2,
  unreadPosts: 0,
  unseen: false,
  pinned: false,
  closed: false,
  archived: false,
  bookmarked: false,
  tags: [],
  createdAt: "2026-12-10T00:00:00Z",
  lastPostedAt: "2026-12-10T01:00:00Z",
  originalPoster: {
    userId: 1,
    username: "alice",
    name: "Alice",
    avatarTemplate: "",
  },
};

const SAMPLE_DETAIL: TopicDetailModel = {
  id: 901,
  title: "CPU Audit Topic",
  postsCount: 2,
  views: 42,
  likeCount: 3,
  highestPostNumber: 2,
  streamIds: [101, 102],
  opUsername: "alice",
  closed: false,
  archived: false,
  bookmarked: false,
  notificationLevel: 1,
  hasSummary: false,
  tags: [],
  posts: [
    {
      id: 101,
      topicId: 901,
      postNumber: 1,
      username: "alice",
      displayName: "Alice",
      avatarTemplate: "",
      trustLevel: 2,
      isModerator: false,
      isAdmin: false,
      cookedHtml: "<p>First floor body</p>",
      createdAt: "2026-12-10T00:00:00Z",
      likeCount: 1,
      liked: false,
      bookmarked: false,
      canEdit: false,
      canDelete: false,
      acceptedAnswer: false,
      canAcceptAnswer: false,
      replyCount: 0,
      reactions: [],
      boosts: [],
      polls: [],
    },
    {
      id: 102,
      topicId: 901,
      postNumber: 2,
      username: "bob",
      displayName: "Bob",
      avatarTemplate: "",
      trustLevel: 2,
      isModerator: false,
      isAdmin: false,
      cookedHtml: "<p>Second floor body</p>",
      createdAt: "2026-12-10T00:05:00Z",
      likeCount: 0,
      liked: false,
      bookmarked: false,
      canEdit: false,
      canDelete: false,
      acceptedAnswer: false,
      canAcceptAnswer: false,
      replyCount: 0,
      reactions: [],
      boosts: [],
      polls: [],
    },
  ],
};

describe("Desktop CPU optimization regressions", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({});
    clearForumMediaBlobCache();
    clearUploadShortUrlCache();
    clearDiagEntries();
  });

  afterEach(() => {
    unmountActive();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses compositor-only opacity pulse for .lindo-img-loading and pauses it when offscreen, scrolling, animating, or hidden", () => {
    const cssPath = path.resolve(__dirname, "../styles/app.css");
    const css = fs.readFileSync(cssPath, "utf8");

    const keyframeMatch = css.match(/@keyframes\s+lindo-img-skeleton-shimmer\s*\{[\s\S]*?\n\}/);
    expect(keyframeMatch).not.toBeNull();
    expect(keyframeMatch![0]).toContain("opacity:");
    expect(keyframeMatch![0]).not.toContain("background-position");

    const style = document.createElement("style");
    style.textContent = css.replace('@import "tailwindcss";', "");
    const post = document.createElement("div");
    post.className = "lindo-cooked";
    post.innerHTML = prepareCookedHtml(
      '<img src="https://cdn.example.com/photo.jpg" width="320" height="180">'
    );
    const img = post.querySelector("img")!;
    const root = document.documentElement;
    const origClasses = root.className;

    try {
      document.head.append(style);
      document.body.append(post);

      for (const cls of ["lindo-scrolling", "lindo-pane-animating", "lindo-page-hidden"]) {
        root.className = cls;
        expect(getComputedStyle(img).animationPlayState).toBe("paused");
      }

      root.className = "";
      img.setAttribute("data-lindo-img-offscreen", "1");
      expect(getComputedStyle(img).animationPlayState).toBe("paused");

      img.removeAttribute("data-lindo-img-offscreen");
      expect(getComputedStyle(img).animationPlayState).not.toBe("paused");
    } finally {
      root.className = origClasses;
      style.remove();
      post.remove();
    }
  });

  it("marks offscreen loading images paused until intersecting and clears the flag on intersection or load", () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const origIO = (globalThis as any).IntersectionObserver;
    class FakeIO {
      cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (globalThis as any).IntersectionObserver = FakeIO;

    try {
      const container = document.createElement("div");
      container.innerHTML = prepareCookedHtml(`
        <p><img class="ext-lazy" src="https://cdn.example.com/lazy.jpg" width="600" height="400" /></p>
        <p><img class="bridged-lazy" src="https://linux.do/uploads/default/original/4X/a/b/c/lazy.png" width="600" height="400" /></p>
      `);
      const extImg = container.querySelector<HTMLImageElement>("img.ext-lazy")!;
      const bridgedImg = container.querySelector<HTMLImageElement>("img.bridged-lazy")!;
      Object.defineProperty(extImg, "complete", { value: false, configurable: true });

      invokeMock.mockResolvedValue({ status: 404, contentType: "", dataBase64: "" });
      const cleanup = observeCookedForumImages(container);

      // Both images start marked offscreen so their skeleton animation stays paused until near viewport
      expect(extImg.getAttribute("data-lindo-img-offscreen")).toBe("1");
      expect(bridgedImg.getAttribute("data-lindo-img-offscreen")).toBe("1");

      // Intersecting unpauses both
      for (const cb of callbacks) {
        cb(
          [
            { isIntersecting: true, target: extImg } as unknown as IntersectionObserverEntry,
            { isIntersecting: true, target: bridgedImg } as unknown as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver
        );
      }
      expect(extImg.getAttribute("data-lindo-img-offscreen")).toBeNull();
      expect(bridgedImg.getAttribute("data-lindo-img-offscreen")).toBeNull();

      // Leaving viewport before load re-pauses external lazy skeleton
      for (const cb of callbacks) {
        cb(
          [{ isIntersecting: false, target: extImg } as unknown as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      }
      expect(extImg.getAttribute("data-lindo-img-offscreen")).toBe("1");

      // Load clears the attribute completely
      extImg.dispatchEvent(new Event("load"));
      expect(extImg.getAttribute("data-lindo-img-offscreen")).toBeNull();

      cleanup();
    } finally {
      (globalThis as any).IntersectionObserver = origIO;
    }
  });

  it("does not re-bind TopicReaderPane scroll effect or remount cooked DOM when parent callback identities change", () => {
    const origIO = (globalThis as any).IntersectionObserver;
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    try {
      activeContainer = document.createElement("div");
      document.body.appendChild(activeContainer);
      activeRoot = createRoot(activeContainer);

      const makeProps = (confirmedReadFloor: number) => ({
        summary: SAMPLE_SUMMARY,
        detail: SAMPLE_DETAIL,
        isLoading: false,
        errorMessage: null,
        targetFloor: null,
        targetJumpNonce: 0,
        onlyOpFilter: false,
        isAuthorized: false,
        currentUser: null,
        confirmedReadFloor,
        showBackButton: false,
        onBack: () => {},
        onRefresh: () => {},
        onToggleOnlyOp: () => {},
        // Fresh inline callbacks every render simulating parent state churn
        onAppendPosts: () => {},
        onOpenComposer: () => {},
        onInspectUser: () => {},
        onOpenImageLightbox: () => {},
        onNavigateTopicLink: () => {},
        onRequestGuestLogin: () => {},
        onTriggerVerify: () => {},
        onFloorSeen: () => {},
        onViewportScroll: () => {},
      });

      act(() => {
        activeRoot!.render(React.createElement(TopicReaderPane, makeProps(1)));
      });

      const scrollEl = activeContainer.querySelector<HTMLElement>(".lindo-reader-scroll")!;
      expect(scrollEl).not.toBeNull();
      const firstCookedDiv = activeContainer.querySelector<HTMLElement>(".lindo-cooked")!;
      expect(firstCookedDiv).not.toBeNull();

      const qsaSpy = vi.spyOn(scrollEl, "querySelectorAll");

      // Re-render with updated confirmedReadFloor and brand-new callback references
      act(() => {
        activeRoot!.render(React.createElement(TopicReaderPane, makeProps(2)));
      });

      const floorScans = qsaSpy.mock.calls.filter(([sel]) => sel === "[data-floor]");
      expect(floorScans).toHaveLength(0);
      expect(activeContainer.querySelector<HTMLElement>(".lindo-cooked")).toBe(firstCookedDiv);
    } finally {
      (globalThis as any).IntersectionObserver = origIO;
    }
  });

  it("pauses desktopScreenTrack 1s interval when document.hidden is true and resumes on visibility", () => {
    vi.useFakeTimers();
    const hiddenSpy = vi.spyOn(document, "hidden", "get");
    const tickSpy = vi.spyOn(desktopScreenTrack, "tick").mockImplementation(() => {});
    vi.spyOn(desktopScreenTrack, "onTopicEntered").mockImplementation(() => {});
    vi.spyOn(desktopScreenTrack, "onTopicExited").mockResolvedValue();
    vi.spyOn(desktopScreenTrack, "setDocumentVisible").mockImplementation(() => {});
    const origIO = (globalThis as any).IntersectionObserver;
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    try {
      hiddenSpy.mockReturnValue(true);
      activeContainer = document.createElement("div");
      document.body.appendChild(activeContainer);
      activeRoot = createRoot(activeContainer);

      act(() => {
        activeRoot!.render(
          React.createElement(TopicReaderPane, {
            summary: SAMPLE_SUMMARY,
            detail: SAMPLE_DETAIL,
            isLoading: false,
            errorMessage: null,
            targetFloor: null,
            targetJumpNonce: 0,
            onlyOpFilter: false,
            isAuthorized: true,
            currentUser: {
              userId: 1,
              username: "alice",
              displayName: "Alice",
              avatarTemplate: "",
              trustLevel: 2,
            },
            showBackButton: false,
            onBack: () => {},
            onRefresh: () => {},
            onToggleOnlyOp: () => {},
            onAppendPosts: () => {},
            onOpenComposer: () => {},
            onInspectUser: () => {},
            onOpenImageLightbox: () => {},
            onNavigateTopicLink: () => {},
            onRequestGuestLogin: () => {},
            onTriggerVerify: () => {},
            onFloorSeen: () => {},
          })
        );
      });

      act(() => {
        vi.advanceTimersByTime(3500);
      });
      expect(tickSpy).not.toHaveBeenCalled();

      // Become visible -> ticks resume
      hiddenSpy.mockReturnValue(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        vi.advanceTimersByTime(2200);
      });
      expect(tickSpy).toHaveBeenCalledTimes(2);

      // Hide again -> interval stops cleanly
      hiddenSpy.mockReturnValue(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        vi.advanceTimersByTime(3500);
      });
      expect(tickSpy).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as any).IntersectionObserver = origIO;
    }
  });

  it("debounces upload short-URL and diagnostics localStorage writes and caps persisted diagnostics at 400", () => {
    vi.useFakeTimers();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    // 1. Upload short-URL burst coalesces into one debounced localStorage write
    for (let i = 0; i < 6; i += 1) {
      rememberUploadShortUrl(
        `upload://burst_${i}.png`,
        `https://cdn3.ldstatic.com/original/4X/burst_${i}.png`
      );
    }
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === "lindo.upload_short_url_cache.v1")
    ).toHaveLength(0);

    vi.advanceTimersByTime(1600);
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === "lindo.upload_short_url_cache.v1")
    ).toHaveLength(1);

    // 2. Diagnostics burst debounces to 1500ms and caps persisted JSON at 400 entries while keeping in-memory entries
    for (let i = 0; i < 450; i += 1) {
      diagLog("INFO", "SYSTEM", "BurstTest", `msg-${i}`);
    }
    expect(getDiagEntries("SYSTEM")).toHaveLength(450);

    vi.advanceTimersByTime(300);
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === "lindo_desktop_diag_v1")
    ).toHaveLength(0);

    vi.advanceTimersByTime(1300);
    const diagWrites = setItemSpy.mock.calls.filter(([k]) => k === "lindo_desktop_diag_v1");
    expect(diagWrites).toHaveLength(1);
    const persisted = JSON.parse(String(diagWrites[0][1]));
    expect(persisted).toHaveLength(400);
  });

  it("guards App.tsx stable callbacks and macOS/Linux closed-browser about:blank cleanup & scoped App Nap", () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    expect(appSrc).toContain("onSelectTopic={handleSelectTopicFromHomeWide}");
    expect(appSrc).toContain("onSelectTopic={handleSelectTopicFromHomeNarrow}");
    expect(appSrc).toContain("onInspectUser={handleInspectUser}");
    expect(appSrc).toContain("onOpenImageLightbox={handleOpenImageLightbox}");
    expect(appSrc).toContain("onAppendPosts={appendPostsToActiveReader}");
    expect(appSrc).toContain("onAppendPosts={appendPostsToHomeReader}");

    const macSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src-tauri/native/macos_webkit_bridge.m"),
      "utf8"
    );
    expect(macSrc).toContain("parkWebViewToBlankIfNoDownloads");
    expect(macSrc).toContain("beginBridgeActivityForRequest:");
    expect(macSrc).toContain("scheduleBridgeActivityIdleRelease");
    expect(macSrc).toContain("endActivity:strongSelf.activityToken");

    const linuxSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src-tauri/src/linux_webview_bridge.rs"),
      "utf8"
    );
    expect(linuxSrc).toContain('inner.stop_loading();');
    expect(linuxSrc).toContain('inner.load_uri("about:blank");');

    const echSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src-tauri/src/ech_desktop.rs"),
      "utf8"
    );
    expect(echSrc).toContain("parse_proc_net_route_for_ipv4");
    expect(echSrc).not.toContain('Command::new("ip")');
  });

  it("keeps .lindo-title-holo as a static gradient (0% CPU) and stops animations under html.lindo-window-inactive", () => {
    const css = fs.readFileSync(
      path.resolve(__dirname, "../styles/app.css"),
      "utf8"
    );
    expect(css).not.toContain("@keyframes lindo-holo-text");
    expect(css).not.toContain("lindo-holo-text");

    const holoMatch = css.match(/\.lindo-title-holo\s*\{[\s\S]*?\}/);
    expect(holoMatch).not.toBeNull();
    expect(holoMatch![0]).toContain("linear-gradient(");
    expect(holoMatch![0]).toContain("background-clip: text;");
    expect(holoMatch![0]).not.toMatch(/\banimation\s*:/);

    expect(css).toMatch(/html\.lindo-window-inactive\s+\.lindo-avatar-anim[\s\S]*?display:\s*none\s*!important;/);
    expect(css).toContain("html.lindo-window-inactive .lindo-avatar-halo");
    expect(css).toContain("html.lindo-window-inactive .lindo-shimmer::after");
    expect(css).toContain("html.lindo-window-inactive .lindo-cooked img.lindo-img-loading");
    expect(css).toContain("html.lindo-window-inactive .lindo-spin-concentric");
    expect(css).toContain("html.lindo-window-inactive .lindo-std-spinner");
  });

  it("blocks animated GIF avatar IPC & halo nodes when enableAnimations is false or lightweight mode is active", () => {
    invokeMock.mockResolvedValue({
      status: 200,
      contentType: "image/gif",
      dataBase64: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    });

    const origIO = (globalThis as any).IntersectionObserver;
    const observeSpy = vi.fn();
    class StubIO {
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(_cb: IntersectionObserverCallback) {}
    }
    (globalThis as any).IntersectionObserver = StubIO;

    try {
      activeContainer = document.createElement("div");
      document.body.appendChild(activeContainer);
      activeRoot = createRoot(activeContainer);

      // 1. Standard theme with animations explicitly disabled
      act(() => {
        activeRoot!.render(
          React.createElement(
            UiVisualModeProvider,
            { value: resolveUiVisualMode("standard", false, false) },
            React.createElement(AvatarWithFlair, {
              username: "neo",
              avatarTemplate: "/user_avatar/linux.do/neo/{size}/1001.png",
              animatedAvatar: "/user_avatar/linux.do/neo/96/1001.gif",
              primaryGroupName: "g-merchant",
              sizePx: 40,
            })
          )
        );
      });

      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);
      expect(observeSpy).not.toHaveBeenCalled();
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(0);

      // 2. Lightweight theme overrides enableAnimations=true
      act(() => {
        activeRoot!.render(
          React.createElement(
            UiVisualModeProvider,
            { value: resolveUiVisualMode("lightweight", false, true) },
            React.createElement(AvatarWithFlair, {
              username: "neo",
              avatarTemplate: "/user_avatar/linux.do/neo/{size}/1002.png",
              animatedAvatar: "/user_avatar/linux.do/neo/96/1002.gif",
              primaryGroupName: "g-merchant",
              sizePx: 40,
            })
          )
        );
      });

      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);
      expect(observeSpy).not.toHaveBeenCalled();
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(0);
    } finally {
      (globalThis as any).IntersectionObserver = origIO;
    }
  });

  it("mounts animated avatars & halos only inside viewport and unmounts them on viewport exit or window blur/inactive", async () => {
    const origIO = (globalThis as any).IntersectionObserver;
    const origFetch = globalThis.fetch;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    let ioCallback: IntersectionObserverCallback | null = null;
    const observedTargets = new Set<Element>();
    class ControlledIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe(el: Element) {
        observedTargets.add(el);
      }
      unobserve(el: Element) {
        observedTargets.delete(el);
      }
      disconnect() {
        observedTargets.clear();
      }
    }
    (globalThis as any).IntersectionObserver = ControlledIO;
    globalThis.fetch = vi.fn().mockResolvedValue({
      blob: () => Promise.resolve(new Blob(["gif"], { type: "image/gif" })),
    }) as any;
    URL.createObjectURL = vi.fn(() => "blob:mock-avatar-gif");
    URL.revokeObjectURL = vi.fn();

    invokeMock.mockResolvedValue({
      status: 200,
      contentType: "image/gif",
      dataBase64: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    });

    const stopScrollActivity = observeScrollActivity();
    const triggerIntersection = (isIntersecting: boolean) => {
      const target = activeContainer?.querySelector(".lindo-avatar-wrap");
      expect(target).not.toBeNull();
      expect(ioCallback).not.toBeNull();
      act(() => {
        ioCallback!(
          [{ target: target!, isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
    };

    try {
      expect(isWindowActive()).toBe(true);
      expect(document.documentElement.classList.contains("lindo-window-inactive")).toBe(false);

      activeContainer = document.createElement("div");
      document.body.appendChild(activeContainer);
      activeRoot = createRoot(activeContainer);

      act(() => {
        activeRoot!.render(
          React.createElement(
            UiVisualModeProvider,
            { value: resolveUiVisualMode("standard", false, true) },
            React.createElement(AvatarWithFlair, {
              username: "neo",
              avatarTemplate: "/user_avatar/linux.do/neo/{size}/2001.png",
              animatedAvatar: "/user_avatar/linux.do/neo/96/2001.gif",
              sizePx: 40,
            })
          )
        );
      });

      // Idle and brief pointer crossings never start a decoder, observer or IPC.
      const avatar = activeContainer.querySelector(".lindo-avatar-wrap")!;
      expect(observedTargets.size).toBe(0);
      vi.useFakeTimers();
      const hover = () => avatar.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      act(() => {
        hover();
        avatar.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        vi.advanceTimersByTime(200);
      });
      expect(observedTargets.size).toBe(0);
      act(() => { hover(); vi.advanceTimersByTime(200); });
      expect(observedTargets.size).toBe(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(0);

      // Enters viewport -> mounts halo & fetches animated GIF overlay
      triggerIntersection(true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(1);

      // Window loses focus (browser blur event) -> sets html.lindo-window-inactive and unmounts animated avatar & halo
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(isWindowActive()).toBe(false);
      expect(document.documentElement.classList.contains("lindo-window-inactive")).toBe(true);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);

      // Window regains focus -> clears html.lindo-window-inactive and restores animated avatar from blob cache (no extra IPC)
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(isWindowActive()).toBe(true);
      expect(document.documentElement.classList.contains("lindo-window-inactive")).toBe(false);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(1);
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(1);

      // Native Tauri focus bridge helper (setWindowFocusedState) also gates cleanly
      act(() => {
        setWindowFocusedState(false);
      });
      expect(isWindowActive()).toBe(false);
      expect(document.documentElement.classList.contains("lindo-window-inactive")).toBe(true);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);

      act(() => {
        setWindowFocusedState(true);
      });
      expect(isWindowActive()).toBe(true);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(1);

      // Opening any modal / composer pauses background motion -> physically unmounts .lindo-avatar-anim & .lindo-avatar-halo
      act(() => {
        setModalMotionPaused(true, "composer");
      });
      expect(isWindowActive()).toBe(true);
      expect(isBackgroundMotionAllowed()).toBe(false);
      expect(document.documentElement.classList.contains("lindo-modal-motion-paused")).toBe(true);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);

      // Closing modal restores animated avatar & halo cleanly from RAM blob cache without extra IPC
      act(() => {
        setModalMotionPaused(false, "composer");
      });
      expect(isBackgroundMotionAllowed()).toBe(true);
      expect(document.documentElement.classList.contains("lindo-modal-motion-paused")).toBe(false);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(1);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(1);
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "site_fetch_media")
      ).toHaveLength(1);

      // Scrolls out of viewport -> unmounts animated avatar & halo cleanly
      triggerIntersection(false);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-halo")).toHaveLength(0);
      triggerIntersection(true);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim")).toHaveLength(1);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(observedTargets.size).toBe(0);
      expect(activeContainer.querySelectorAll(".lindo-avatar-anim, .lindo-avatar-halo")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      stopScrollActivity();
      setModalMotionPaused(false, "composer");
      setWindowFocusedState(true);
      (globalThis as any).IntersectionObserver = origIO;
      globalThis.fetch = origFetch;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("caps infinite decorative animations to stepped ~24-30fps and disables animated avatars with display:none under composer/modal overlays", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/app.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain("animation: lindo-avatar-glow-pulse 3s steps(72, end) infinite;");
    expect(css).toContain("animation: lindo-avatar-glow-pulse 5s steps(120, end) infinite;");
    expect(css).toContain("animation: lindo-shimmer-sweep 1.65s steps(48, end) infinite;");
    expect(css).toContain("animation: lindo-img-skeleton-shimmer 1.8s steps(48, end) infinite;");
    expect(css).toContain("animation: lindo-mascot-sway 0.52s steps(16, end) infinite alternate;");
    expect(css).toContain("html.lindo-composer-open .lindo-avatar-anim,\nhtml.lindo-modal-motion-paused .lindo-avatar-anim");
  });
});
