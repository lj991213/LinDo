import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  classifyForumSpecialEmbed,
  isCompactForumPanelUrl,
  prepareCookedHtml,
} from "../lib/cooked";
import { markCookedImageError } from "../lib/forumMedia";
import { TopicReaderPane } from "../components/TopicReaderPane";
import type { TopicDetailModel, TopicSummary } from "../lib/types";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    flushTopicTimingsNow: vi.fn(),
    recordTopicTimings: vi.fn(),
    recordReadFloorInRust: vi.fn().mockResolvedValue(undefined),
  };
});

function makeDetail(cookedHtml: string): TopicDetailModel {
  return {
    id: 9001,
    title: "给大家发红包哟！",
    postsCount: 1,
    views: 42,
    likeCount: 5,
    bookmarked: false,
    notificationLevel: 1,
    opUsername: "alex",
    categoryId: 106,
    tags: [],
    closed: false,
    archived: false,
    hasSummary: false,
    streamIds: [101],
    posts: [
      {
        id: 101,
        topicId: 9001,
        postNumber: 1,
        username: "alex",
        displayName: "Alex",
        avatarTemplate: "",
        trustLevel: 2,
        isModerator: false,
        isAdmin: false,
        createdAt: "2026-12-10T07:00:00Z",
        cookedHtml,
        likeCount: 0,
        liked: false,
        bookmarked: false,
        canEdit: false,
        canDelete: false,
        replyCount: 0,
        polls: [],
        acceptedAnswer: false,
        canAcceptAnswer: false,
        reactions: [],
        boosts: [],
      },
    ],
  };
}

function makeSummary(): TopicSummary {
  return {
    id: 9001,
    title: "给大家发红包哟！",
    slug: "red-envelope-test",
    postsCount: 1,
    replyCount: 0,
    views: 42,
    likeCount: 5,
    highestPostNumber: 1,
    unreadPosts: 0,
    unseen: false,
    createdAt: "2026-12-10T07:00:00Z",
    lastPostedAt: "2026-12-10T07:00:00Z",
    categoryId: 106,
    tags: [],
    pinned: false,
    closed: false,
    archived: false,
    bookmarked: false,
    originalPoster: {
      userId: 1,
      username: "alex",
      avatarTemplate: "",
    },
  };
}

describe("Red envelope, CDK & LINUX DO mini-app rendering and click routing", () => {
  it("classifies red envelopes, CDK giveaways, and mini-apps while keeping portal roots full-size", () => {
    expect(classifyForumSpecialEmbed("https://credit.linux.do/redenvelope/123456")).toMatchObject({
      kind: "redenvelope",
      title: "LDC 积分红包",
      compactPanel: true,
    });
    expect(classifyForumSpecialEmbed("https://cdk.linux.do/receive/abc")).toMatchObject({
      kind: "cdk",
      title: "CDK 福利分发",
      compactPanel: true,
    });
    expect(
      classifyForumSpecialEmbed("https://linux.do/apps/019a2a58-0000-7000-8000-000000000001", {
        fromIframe: true,
        hintTitle: "❄LDC红包分发",
      })
    ).toMatchObject({
      kind: "redenvelope",
      title: "❄LDC红包分发",
      compactPanel: true,
    });
    expect(
      classifyForumSpecialEmbed("https://linux.do/apps/019a2a58-0000-7000-8000-000000000002", {
        fromIframe: true,
      })
    ).toMatchObject({
      kind: "mapp",
      title: "LINUX DO 社区微应用",
      compactPanel: true,
    });

    // Root portals keep standard browser window size
    expect(isCompactForumPanelUrl("https://credit.linux.do/")).toBe(false);
    expect(isCompactForumPanelUrl("https://cdk.linux.do/")).toBe(false);
    expect(isCompactForumPanelUrl("https://linux.do/chat")).toBe(false);
    expect(isCompactForumPanelUrl("https://credit.linux.do/redenvelope/123")).toBe(true);
    expect(isCompactForumPanelUrl("https://cdk.linux.do/receive/xyz")).toBe(true);
    expect(isCompactForumPanelUrl("https://linux.do/apps")).toBe(false);
    expect(isCompactForumPanelUrl("https://linux.do/apps/?sort=top")).toBe(false);
    expect(isCompactForumPanelUrl("https://linux.do/apps/019a")).toBe(true);
  });

  it("upgrades iframes, standalone links, image links, and oneboxes into native cards without breaking normal embeds", () => {
    const html = `
      <iframe src="https://linux.do/apps/019a" title="❄LDC红包分发"></iframe>
      <iframe src="https://linux.do/apps/019b"></iframe>
      <p><a href="https://credit.linux.do/redenvelope/777">https://credit.linux.do/redenvelope/777</a></p>
      <p><a href="https://cdk.linux.do/receive/gift1">https://cdk.linux.do/receive/gift1</a></p>
      <p><a href="https://credit.linux.do/redenvelope/999"><img src="https://cdn.example.com/rp.png" alt="抢红包"></a></p>
      <aside class="onebox" data-onebox-src="https://credit.linux.do/redenvelope/888">
        <div class="onebox-body">
          <img class="thumbnail" src="https://cdn.example.com/thumb.png">
          <h3><a href="https://credit.linux.do/redenvelope/888">LDC 红包</a></h3>
        </div>
      </aside>
    `;
    const out = prepareCookedHtml(html);
    const doc = new DOMParser().parseFromString(out, "text/html");

    const cards = Array.from(doc.querySelectorAll<HTMLAnchorElement>("a.lindo-special-card"));
    expect(cards.map((c) => c.getAttribute("data-special-kind"))).toEqual([
      "redenvelope",
      "mapp",
      "redenvelope",
      "cdk",
    ]);
    expect(cards.every((c) => c.getAttribute("data-compact-panel") === "1")).toBe(true);
    expect(cards[0]?.textContent).toContain("❄LDC红包分发");
    expect(cards[1]?.textContent).toContain("LINUX DO 社区微应用");
    expect(out).not.toContain("外部嵌入内容 (linux.do)");

    const coverAnchor = doc.querySelector<HTMLAnchorElement>('a[data-image-link="1"]');
    expect(coverAnchor?.getAttribute("href")).toBe("https://credit.linux.do/redenvelope/999");
    expect(coverAnchor?.getAttribute("data-special-kind")).toBe("redenvelope");
    expect(coverAnchor?.getAttribute("data-compact-panel")).toBe("1");
    expect(coverAnchor?.getAttribute("data-image-link-label")).toContain("LDC 红包");

    const onebox = doc.querySelector<HTMLElement>("aside.onebox");
    expect(onebox?.getAttribute("data-onebox-href")).toBe("https://credit.linux.do/redenvelope/888");
    expect(onebox?.getAttribute("data-special-kind")).toBe("redenvelope");
    expect(onebox?.getAttribute("data-compact-panel")).toBe("1");
  });

  it("opens linked red-envelope cover images and onebox thumbnails in compact panel instead of image lightbox", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const onOpenInAppUrl = vi.fn();
    const onOpenImageLightbox = vi.fn();

    const cooked = `
      <p><a href="https://credit.linux.do/redenvelope/999"><img class="rp-cover" src="https://cdn.example.com/rp.png" alt="抢红包"></a></p>
      <div class="lightbox-wrapper">
        <a class="lightbox" href="https://cdn3.ldstatic.com/original/photo.jpg">
          <img class="plain-photo" src="https://cdn3.ldstatic.com/optimized/photo.jpg">
        </a>
      </div>
      <aside class="onebox" data-onebox-src="https://credit.linux.do/redenvelope/888">
        <div class="onebox-body">
          <img class="thumbnail ob-thumb" src="https://cdn.example.com/thumb.png">
          <h3><a href="https://credit.linux.do/redenvelope/888">LDC 红包</a></h3>
        </div>
      </aside>
      <iframe src="https://linux.do/apps/019a" title="❄LDC红包分发"></iframe>
    `;

    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(TopicReaderPane, {
            summary: makeSummary(),
            detail: makeDetail(cooked),
            isLoading: false,
            errorMessage: null,
            targetFloor: null,
            targetJumpNonce: 0,
            onlyOpFilter: false,
            isAuthorized: true,
            currentUser: {
              userId: 1,
              username: "tester",
              displayName: "Tester",
              avatarTemplate: "",
              trustLevel: 2,
            },
            showBackButton: false,
            onBack: vi.fn(),
            onCloseTopic: vi.fn(),
            onRefresh: vi.fn(),
            onToggleOnlyOp: vi.fn(),
            onAppendPosts: vi.fn(),
            onOpenComposer: vi.fn(),
            onInspectUser: vi.fn(),
            onOpenImageLightbox,
            onNavigateTopicLink: vi.fn(),
            onOpenInAppUrl,
            onRequestGuestLogin: vi.fn(),
            onTriggerVerify: vi.fn(),
            onFloorSeen: vi.fn(),
          })
        );
      });

      // 1. Clicking red-packet cover image MUST open compact panel, NEVER lightbox
      const coverImg = container.querySelector<HTMLImageElement>("img.rp-cover")!;
      expect(coverImg).not.toBeNull();
      await act(async () => {
        coverImg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(onOpenImageLightbox).not.toHaveBeenCalled();
      expect(onOpenInAppUrl).toHaveBeenLastCalledWith("https://credit.linux.do/redenvelope/999", {
        compact: true,
      });

      // 2. Alt+clicking cover image still lets power users inspect raw image in lightbox
      await act(async () => {
        coverImg.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })
        );
      });
      expect(onOpenImageLightbox).toHaveBeenCalledTimes(1);

      // 3. Clicking Onebox thumbnail MUST open compact panel, NEVER lightbox
      onOpenImageLightbox.mockClear();
      onOpenInAppUrl.mockClear();
      const obThumb = container.querySelector<HTMLImageElement>("img.ob-thumb")!;
      expect(obThumb).not.toBeNull();
      await act(async () => {
        obThumb.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(onOpenImageLightbox).not.toHaveBeenCalled();
      expect(onOpenInAppUrl).toHaveBeenLastCalledWith("https://credit.linux.do/redenvelope/888", {
        compact: true,
      });

      // 4. Clicking Mini-App iframe card opens compact panel
      onOpenInAppUrl.mockClear();
      const miniAppCard = container.querySelector<HTMLAnchorElement>("a.lindo-special-card")!;
      expect(miniAppCard).not.toBeNull();
      await act(async () => {
        miniAppCard.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(onOpenInAppUrl).toHaveBeenLastCalledWith("https://linux.do/apps/019a", {
        compact: true,
      });

      // 5. Clicking a normal unwrapped lightbox photo STILL opens the image lightbox
      onOpenImageLightbox.mockClear();
      onOpenInAppUrl.mockClear();
      const plainPhoto = container.querySelector<HTMLImageElement>("img.plain-photo")!;
      expect(plainPhoto).not.toBeNull();
      await act(async () => {
        plainPhoto.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(onOpenInAppUrl).not.toHaveBeenCalled();
      expect(onOpenImageLightbox).toHaveBeenCalledWith(
        "https://cdn3.ldstatic.com/original/photo.jpg",
        undefined
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it("upgrades thumbnail-less CDK oneboxes into native cards and never blows up failed onebox site-icons", () => {
    const html = `
      <aside class="onebox allowlistedgeneric" data-onebox-src="https://cdk.linux.do/receive/abc123">
        <header class="source">
          <img src="https://linux.do/uploads/default/original/1X/favicon.ico" class="site-icon" width="32" height="32">
          <a href="https://cdk.linux.do/receive/abc123">cdk.linux.do</a>
        </header>
        <article class="onebox-body">
          <h3><a href="https://cdk.linux.do/receive/abc123">LINUX DO CDK</a></h3>
          <p>Linux Do 社区 CDK 快速分享平台 - 让分享变得更简单</p>
        </article>
      </aside>
      <aside class="onebox allowlistedgeneric" data-onebox-src="https://example.com/post">
        <header class="source">
          <img src="https://linux.do/uploads/default/original/1X/other-favicon.ico" class="site-icon" width="32" height="32">
          <a href="https://example.com/post">example.com</a>
        </header>
        <article class="onebox-body">
          <h3><a href="https://example.com/post">普通外部链接卡片</a></h3>
          <p>普通站点描述</p>
        </article>
      </aside>
    `;
    const out = prepareCookedHtml(html);
    const doc = new DOMParser().parseFromString(out, "text/html");

    // 1. Thumbnail-less CDK onebox upgrades into native CDK card (matching Mobile)
    const cdkCard = doc.querySelector<HTMLAnchorElement>('a.lindo-special-card[data-special-kind="cdk"]');
    expect(cdkCard).not.toBeNull();
    expect(cdkCard?.getAttribute("href")).toBe("https://cdk.linux.do/receive/abc123");
    expect(cdkCard?.getAttribute("data-compact-panel")).toBe("1");
    expect(cdkCard?.textContent).toContain("LINUX DO CDK");
    expect(cdkCard?.textContent).toContain("Linux Do 社区 CDK 快速分享平台");
    expect(cdkCard?.textContent).toContain("领取");

    // 2. Ordinary onebox stays as aside.onebox, and failed site-icon hides cleanly instead of getting 160x72 lindo-img-error
    const normalOnebox = doc.querySelector<HTMLElement>('aside.onebox[data-onebox-href="https://example.com/post"]');
    expect(normalOnebox).not.toBeNull();
    const siteIcon = normalOnebox!.querySelector<HTMLImageElement>("img.site-icon")!;
    expect(siteIcon).not.toBeNull();
    markCookedImageError(siteIcon);
    expect(siteIcon.classList.contains("lindo-img-error")).toBe(false);
    expect(siteIcon.getAttribute("data-lindo-icon-error")).toBe("1");

    // 3. Regular content images still receive lindo-img-error on load failure
    const contentImg = doc.createElement("img");
    contentImg.src = "https://cdn.example.com/photo.png";
    markCookedImageError(contentImg);
    expect(contentImg.classList.contains("lindo-img-error")).toBe(true);
    expect(contentImg.getAttribute("data-lindo-icon-error")).toBeNull();
  });

  it("keeps compact window mode, new-window handling, and ecosystem cookie cleanup aligned across macOS, Windows, and Linux", () => {
    const tauriRoot = path.resolve(__dirname, "../../src-tauri");
    const macSrc = fs.readFileSync(path.join(tauriRoot, "native/macos_webkit_bridge.m"), "utf8");
    const winSrc = fs.readFileSync(path.join(tauriRoot, "src/win_webview_bridge.rs"), "utf8");
    const linuxSrc = fs.readFileSync(path.join(tauriRoot, "src/linux_webview_bridge.rs"), "utf8");

    for (const src of [macSrc, winSrc, linuxSrc]) {
      expect(src).toContain("credit.linux.do");
      expect(src).toContain("cdk.linux.do");
      expect(src).toContain("compact");
    }
    for (const src of [winSrc, linuxSrc]) {
      expect(src).toContain("on_document_title_changed");
      expect(src).toContain("on_new_window");
      expect(src).toContain("NewWindowResponse::Deny");
    }
  });
});
