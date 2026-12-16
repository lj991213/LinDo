// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createImeCompositionGuard,
  matchesShortcutCode,
  matchesShortcutKey,
} from "../lib/imeGuard";
import { OpenTopicBar } from "../components/OpenTopicBar";
import type { TopicSummary } from "../lib/types";

const sampleTopic = (id: number, title: string): TopicSummary => ({
  id,
  title,
  slug: `topic-${id}`,
  postsCount: 1,
  replyCount: 0,
  views: 1,
  likeCount: 0,
  highestPostNumber: 1,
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

describe("Desktop keyboard shortcuts & IME guard regressions", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;
  let prevPlatform: string | undefined;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    prevPlatform = document.documentElement.dataset.platform;
    document.documentElement.dataset.platform = "macos";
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
    if (prevPlatform === undefined) delete document.documentElement.dataset.platform;
    else document.documentElement.dataset.platform = prevPlatform;
  });

  it("Cmd+W / lindo:close-tab still closes active tab even when a hidden modal div exists in DOM", () => {
    // Reproduce the real production bug: GlobalSearchModal stays mounted with display:none after closing.
    const hiddenModal = document.createElement("div");
    hiddenModal.setAttribute("role", "dialog");
    hiddenModal.setAttribute("aria-modal", "true");
    hiddenModal.style.display = "none";
    document.body.appendChild(hiddenModal);

    const onRemove = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(
        React.createElement(OpenTopicBar, {
          topics: [sampleTopic(101, "话题 A"), sampleTopic(102, "话题 B")],
          activeId: 101,
          onSelect: vi.fn(),
          onRemove,
        })
      );
    });

    try {
      // 1. Native macOS bridge event (`lindo:close-tab`) must close the active tab and cancel fallback
      const nativeEvent = new Event("lindo:close-tab", { cancelable: true });
      let unhandled = true;
      act(() => {
        unhandled = window.dispatchEvent(nativeEvent);
      });
      expect(unhandled).toBe(false);
      expect(onRemove).toHaveBeenCalledTimes(1);
      expect(onRemove).toHaveBeenCalledWith(101);

      // 2. Direct Cmd+W keydown also works
      const keyEvent = new KeyboardEvent("keydown", {
        key: "w",
        code: "KeyW",
        metaKey: true,
        cancelable: true,
      });
      act(() => {
        window.dispatchEvent(keyEvent);
      });
      expect(keyEvent.defaultPrevented).toBe(true);
      expect(onRemove).toHaveBeenCalledTimes(2);
    } finally {
      hiddenModal.remove();
    }
  });

  it("does not swallow lindo:close-tab (preventDefault=false) when blocked or a visible modal is open", () => {
    const onRemove = vi.fn();
    root = createRoot(host);
    act(() => {
      root!.render(
        React.createElement(OpenTopicBar, {
          topics: [sampleTopic(201, "话题 C")],
          activeId: 201,
          blocked: true,
          onSelect: vi.fn(),
          onRemove,
        })
      );
    });

    const evtWhenBlocked = new Event("lindo:close-tab", { cancelable: true });
    let unhandled = false;
    act(() => {
      unhandled = window.dispatchEvent(evtWhenBlocked);
    });
    expect(unhandled).toBe(true);
    expect(onRemove).not.toHaveBeenCalled();

    // Unblock, but mount a visible aria-modal dialog
    act(() => {
      root!.render(
        React.createElement(OpenTopicBar, {
          topics: [sampleTopic(201, "话题 C")],
          activeId: 201,
          blocked: false,
          onSelect: vi.fn(),
          onRemove,
        })
      );
    });
    const visibleModal = document.createElement("div");
    visibleModal.setAttribute("role", "dialog");
    visibleModal.setAttribute("aria-modal", "true");
    document.body.appendChild(visibleModal);
    try {
      const evtWithModal = new Event("lindo:close-tab", { cancelable: true });
      act(() => {
        unhandled = window.dispatchEvent(evtWithModal);
      });
      expect(unhandled).toBe(true);
      expect(onRemove).not.toHaveBeenCalled();
    } finally {
      visibleModal.remove();
    }
  });

  it("IME guard self-heals when an input detaches mid-composition and never kills Cmd/Ctrl shortcuts", () => {
    const guard = createImeCompositionGuard();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    // Simulate Chinese IME compositionstart on input
    guard.onCompositionStart(input);
    expect(
      guard.isComposingEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false }))
    ).toBe(true);

    // Command shortcut with native isComposing=false must NOT be killed by stale latch
    expect(
      guard.isComposingEvent(
        new KeyboardEvent("keydown", { key: "k", code: "KeyK", metaKey: true, isComposing: false })
      )
    ).toBe(false);

    // Detaching the input without compositionend (common WKWebView bug) auto-heals the guard
    input.remove();
    expect(
      guard.isComposingEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: false }))
    ).toBe(false);

    // Focusout also clears composing
    const input2 = document.createElement("input");
    document.body.appendChild(input2);
    guard.onCompositionStart(input2);
    guard.onFocusOut(input2);
    expect(
      guard.isComposingEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false }))
    ).toBe(false);
    input2.remove();
  });

  it("matches punctuation & letter shortcuts under Chinese IME full-width keys while preserving Latin layouts", () => {
    // Chinese Pinyin full-width punctuation with physical e.code
    expect(
      matchesShortcutCode({ key: "【", code: "BracketLeft" }, ["[", "【"], ["BracketLeft"])
    ).toBe(true);
    expect(
      matchesShortcutCode({ key: "、", code: "Backslash" }, ["\\", "|", "、", "｜"], ["Backslash"])
    ).toBe(true);
    expect(
      matchesShortcutCode({ key: "｜", code: "Backslash" }, ["\\", "|", "、", "｜"], ["Backslash"])
    ).toBe(true);
    expect(
      matchesShortcutCode({ key: "》", code: "Period" }, [".", ">", "。", "》"], ["Period"])
    ).toBe(true);
    expect(
      matchesShortcutCode({ key: "＝", code: "Equal" }, ["+", "=", "＋", "＝"], ["Equal", "NumpadAdd"])
    ).toBe(true);

    // Letter matching: respects AZERTY ('z' on KeyW must NOT match 'w'), falls back on non-ASCII / Process
    expect(matchesShortcutKey({ key: "w", code: "KeyW" }, "w", "KeyW")).toBe(true);
    expect(matchesShortcutKey({ key: "z", code: "KeyW" }, "w", "KeyW")).toBe(false);
    expect(matchesShortcutKey({ key: "Process", code: "KeyW" }, "w", "KeyW")).toBe(true);
    expect(matchesShortcutKey({ key: "ц", code: "KeyW" }, "w", "KeyW")).toBe(true);
  });

  it("wires GlobalSearchModal conditional aria-modal, Messages Cmd+R, Beta Esc, and Composer Cmd+Enter", () => {
    const srcRoot = resolve(__dirname, "..");
    const secondary = readFileSync(resolve(srcRoot, "components/SecondaryScreens.tsx"), "utf8");
    expect(secondary).toContain('aria-modal={visible ? "true" : undefined}');
    expect(secondary).toContain("handleSubmitRef.current = handleSubmit;");

    const appSrc = readFileSync(resolve(srcRoot, "App.tsx"), "utf8");
    expect(appSrc).toContain('else if (currentTab === "MESSAGES") setMessagesManualRefreshNonce');
    expect(appSrc).toContain("else if (betaModalInfo) setBetaModalInfo(null);");
    expect(appSrc).toContain('matchesShortcutCode(e, ["[", "【"], ["BracketLeft"])');
    expect(appSrc).toContain('matchesShortcutCode(e, ["\\\\", "|", "、", "｜"], ["Backslash"])');
    expect(appSrc).toContain("(e.shiftKey ? canToggleReader : splitWorkspace)");

    const composerSrc = readFileSync(resolve(srcRoot, "components/ComposerModal.tsx"), "utf8");
    expect(composerSrc).toContain('window.addEventListener("keydown", onSubmitKeyDown)');
  });
});
