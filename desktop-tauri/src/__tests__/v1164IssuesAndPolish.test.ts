// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasUnfinishedUploadPlaceholder, stripUploadPlaceholders } from "../lib/composerMedia";
import {
  ingestBookmarkNamesIntoHistory,
  parseBookmarkName,
  recordBookmarkTags,
  serializeBookmarkName,
  suggestBookmarkTags,
} from "../lib/bookmarkTags";
import { BookmarkReminderModal, ReaderFloorScrubberRail } from "../components/ReaderEnhancements";
import { OpenTopicBar } from "../components/OpenTopicBar";
import { ShortcutGuide } from "../components/ShortcutGuide";
import { normalizeUserSignatureHtml } from "../components/TopicReaderPane";
import { prepareCookedHtml } from "../lib/cooked";
import type { TopicSummary } from "../lib/types";

const sampleTopic = (id: number, title: string): TopicSummary => ({
  id,
  title,
  slug: `topic-${id}`,
  postsCount: 40,
  replyCount: 39,
  views: 100,
  likeCount: 5,
  highestPostNumber: 40,
  unreadPosts: 0,
  unseen: false,
  pinned: false,
  closed: false,
  archived: false,
  bookmarked: false,
  categoryId: 1,
  categoryName: "开发调优",
  categoryColorHex: "#0088cc",
  tags: [],
  createdAt: "2026-12-15T00:00:00Z",
  lastPostedAt: "2026-12-15T00:00:00Z",
  originalPoster: { userId: 1, username: "tester", avatarTemplate: "" },
});

describe("v1.1.64 Open Issues (#15, #18, #22, #23, #24) & T2 polish regressions", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host.remove();
  });

  it("Issue #24: detects unfinished upload placeholders and strips them cleanly while preserving draft text", () => {
    const draft = "前文段落\n![正在上传 pic.png...](uploading-1734-1)\n后文保留";
    expect(hasUnfinishedUploadPlaceholder(draft)).toBe(true);
    expect(hasUnfinishedUploadPlaceholder("![Uploading: file.webp]()")).toBe(true);
    expect(hasUnfinishedUploadPlaceholder("正常完成 ![pic](upload://xyz.png)")).toBe(false);

    const cleaned = stripUploadPlaceholders(draft);
    expect(hasUnfinishedUploadPlaceholder(cleaned)).toBe(false);
    expect(cleaned).toBe("前文段落\n后文保留");
  });

  it("Issue #18: round-trips bookmark #tags + remark and portals BookmarkReminderModal to document.body", () => {
    const serialized = serializeBookmarkName(["配置", "#教程", "配置"], "周末回看");
    expect(serialized).toBe("#配置 #教程 周末回看");
    expect(parseBookmarkName(serialized)).toEqual({
      tags: ["配置", "教程"],
      note: "周末回看",
    });

    const hashNote = serializeBookmarkName([], "#5 楼脚本");
    expect(parseBookmarkName(hashNote)).toEqual({
      tags: [],
      note: "#5 楼脚本",
    });

    recordBookmarkTags("alice", ["Rust", "Tauri"]);
    ingestBookmarkNamesIntoHistory("alice", ["#LinuxDo 收藏帖"]);
    recordBookmarkTags("bob", ["Android"]);

    expect(
      suggestBookmarkTags({
        username: "alice",
        selectedTags: ["Rust"],
        query: "",
      })
    ).toEqual(["Tauri", "LinuxDo"]);

    // Verify modal portals out of split-pane host directly onto document.body with all 6 unified presets
    root = createRoot(host);
    act(() => {
      root!.render(
        React.createElement(BookmarkReminderModal, {
          postId: 1001,
          postNumber: 3,
          existingBookmarkId: 88,
          initialName: "#Tauri 重点配置",
          accountUsername: "alice",
          onSaved: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    const dialog = document.body.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();
    const text = dialog?.textContent ?? "";
    expect(text).toContain("不提醒");
    expect(text).toContain("2 小时后");
    expect(text).toContain("明天 09:00");
    expect(text).toContain("3 天后");
    expect(text).toContain("下周一 09:00");
    expect(text).toContain("自定义时间");
    expect(text).toContain("移除书签");
  });

  it("Issue #15: renders ReaderFloorScrubberRail and OpenTopicBar '关闭全部' button when >= 2 topics are open", () => {
    const onJump = vi.fn();
    const onRemoveAll = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(OpenTopicBar, {
            topics: [sampleTopic(1, "帖子一"), sampleTopic(2, "帖子二")],
            activeId: 1,
            onSelect: vi.fn(),
            onRemove: vi.fn(),
            onRemoveAll,
          }),
          React.createElement(ReaderFloorScrubberRail, {
            lastFloor: 50,
            thumbRef: { current: null },
            onSelectFloor: onJump,
          })
        )
      );
    });

    const closeAllBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("关闭全部")
    );
    expect(closeAllBtn).toBeTruthy();
    act(() => {
      closeAllBtn!.click();
    });
    expect(onRemoveAll).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="reader-floor-scrubber-rail"]')).not.toBeNull();
  });

  it("Issue #22 & #23: normalizes bare/Markdown signature URLs and lists mouse side button shortcut in ShortcutGuide", () => {
    expect(normalizeUserSignatureHtml("https://readme-typing-svg.demolab.com?lines=Hi")).toContain(
      '<img class="lindo-signature-img" src="https://readme-typing-svg.demolab.com?lines=Hi"'
    );
    expect(normalizeUserSignatureHtml("/uploads/default/original/1X/sig.svg")).toContain(
      'src="https://linux.do/uploads/default/original/1X/sig.svg"'
    );
    expect(normalizeUserSignatureHtml("![sig](/uploads/default/1.png)")).toContain(
      'src="https://linux.do/uploads/default/1.png"'
    );

    root = createRoot(host);
    act(() => {
      root!.render(
        React.createElement(ShortcutGuide, {
          platform: "Windows",
          keepOpenTopics: true,
          mouseSideButtonToggleFeed: true,
        })
      );
    });
    expect(host.textContent).toContain("鼠标侧键收起或展开列表栏");
    expect(host.textContent).toContain("鼠标返回侧键");
  });

  it("preserves <picture><source media='(prefers-color-scheme: dark)'> in signatures & bridges protected linux.do srcset", () => {
    const wrappedAdaptiveSig = `
      <a href="https://cards.example.com/sig.svg">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="//cards.example.com/sig-dark.svg" />
          <img src="https://cards.example.com/sig-light.svg" alt="signature" />
        </picture>
      </a>
    `;
    const cookedExternal = prepareCookedHtml(wrappedAdaptiveSig);
    const wrap = document.createElement("div");
    wrap.innerHTML = cookedExternal;
    const picture = wrap.querySelector("picture");
    expect(picture).not.toBeNull();
    const darkSource = picture?.querySelector("source");
    expect(darkSource?.getAttribute("media")).toBe("(prefers-color-scheme: dark)");
    expect(darkSource?.getAttribute("srcset")).toBe("https://cards.example.com/sig-dark.svg");
    expect(picture?.querySelector("img")?.getAttribute("src")).toBe("https://cards.example.com/sig-light.svg");

    const protectedAdaptiveSig = `
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="/uploads/default/original/1X/sig-dark.svg" />
        <img src="/uploads/default/original/1X/sig-light.svg" alt="signature" />
      </picture>
    `;
    const cookedProtected = prepareCookedHtml(protectedAdaptiveSig);
    const protectedWrap = document.createElement("div");
    protectedWrap.innerHTML = cookedProtected;
    const protectedSource = protectedWrap.querySelector("picture > source");
    expect(protectedSource).not.toBeNull();
    expect(protectedSource?.hasAttribute("srcset")).toBe(false);
    expect(protectedSource?.getAttribute("data-lindo-srcset")).toBe(
      "https://linux.do/uploads/default/original/1X/sig-dark.svg"
    );
  });
});
