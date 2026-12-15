// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockWindow, getCurrentWindowMock } = vi.hoisted(() => {
  let maximized = false;
  let resizeCb: (() => void) | null = null;
  const unlisten = vi.fn();
  const win = {
    isMaximized: vi.fn(async () => maximized),
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {
      maximized = !maximized;
    }),
    startDragging: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onResized: vi.fn(async (cb: () => void) => {
      resizeCb = cb;
      return unlisten;
    }),
    __setMaximized(next: boolean) {
      maximized = next;
    },
    __triggerResize() {
      resizeCb?.();
    },
    __unlisten: unlisten,
    __reset() {
      maximized = false;
      resizeCb = null;
      win.isMaximized.mockClear();
      win.minimize.mockClear();
      win.toggleMaximize.mockClear();
      win.startDragging.mockClear();
      win.close.mockClear();
      win.onResized.mockClear();
      unlisten.mockClear();
    },
  };
  return {
    mockWindow: win,
    getCurrentWindowMock: vi.fn(() => win),
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: getCurrentWindowMock,
}));

import { WindowsWindowControls } from "../components/WindowsWindowControls";
import { handleTitlebarMouseDown } from "../lib/api";

describe("Windows frameless integrated titlebar", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    mockWindow.__reset();
    getCurrentWindowMock.mockClear();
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

  it("renders nothing on non-Windows platforms (enabled=false)", () => {
    root = createRoot(host);
    act(() => {
      root!.render(React.createElement(WindowsWindowControls, { enabled: false }));
    });
    expect(document.querySelector('[data-testid="win-window-controls"]')).toBeNull();
    expect(mockWindow.isMaximized).not.toHaveBeenCalled();
  });

  it("portals Windows caption controls to document.body and drives minimize/maximize/close", async () => {
    root = createRoot(host);
    await act(async () => {
      root!.render(React.createElement(WindowsWindowControls, { enabled: true }));
    });

    const controls = document.querySelector('[data-testid="win-window-controls"]');
    expect(controls).not.toBeNull();
    expect(controls?.parentElement).toBe(document.body);
    expect(controls?.classList.contains("lindo-no-drag")).toBe(true);

    const minBtn = controls?.querySelector('button[aria-label="最小化"]') as HTMLButtonElement;
    const maxBtn = controls?.querySelector('button[aria-label="最大化"]') as HTMLButtonElement;
    const closeBtn = controls?.querySelector('button[aria-label="关闭窗口"]') as HTMLButtonElement;
    expect(minBtn).not.toBeNull();
    expect(maxBtn).not.toBeNull();
    expect(closeBtn).not.toBeNull();

    // Pressing controls must never initiate window drag or double-click maximize
    expect(minBtn.closest(".lindo-no-drag")).toBe(controls);
    handleTitlebarMouseDown({
      button: 0,
      detail: 2,
      screenX: 100,
      screenY: 10,
      target: minBtn,
    } as unknown as React.MouseEvent);
    expect(mockWindow.toggleMaximize).not.toHaveBeenCalled();
    expect(mockWindow.startDragging).not.toHaveBeenCalled();

    await act(async () => {
      minBtn.click();
    });
    expect(mockWindow.minimize).toHaveBeenCalledTimes(1);

    await act(async () => {
      maxBtn.click();
    });
    expect(mockWindow.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(controls?.querySelector('button[aria-label="还原窗口"]')).not.toBeNull();

    // External resize back to normal restores "最大化" label
    mockWindow.__setMaximized(false);
    await act(async () => {
      mockWindow.__triggerResize();
    });
    expect(controls?.querySelector('button[aria-label="最大化"]')).not.toBeNull();

    await act(async () => {
      closeBtn.click();
    });
    expect(mockWindow.close).toHaveBeenCalledTimes(1);

    act(() => {
      root!.unmount();
      root = null;
    });
    expect(mockWindow.__unlisten).toHaveBeenCalledTimes(1);
  });

  it("gates native borderless setup strictly to Windows and prevents duplicate drag handlers", () => {
    const repoDesktop = resolve(__dirname, "..", "..");
    const libRs = readFileSync(resolve(repoDesktop, "src-tauri/src/lib.rs"), "utf8");
    expect(libRs).toMatch(/#\[cfg\(target_os = "windows"\)\][\s\S]{0,400}main_win\.set_decorations\(false\)/);
    expect(libRs).toMatch(/#\[cfg\(target_os = "windows"\)\][\s\S]{0,450}main_win\.set_shadow\(true\)/);

    const caps = readFileSync(resolve(repoDesktop, "src-tauri/capabilities/default.json"), "utf8");
    expect(caps).toContain('"core:window:allow-is-maximized"');

    const css = readFileSync(resolve(repoDesktop, "src/styles/app.css"), "utf8");
    expect(css).toContain("--win-caption-width: 0px;");
    expect(css).toMatch(/html\[data-platform="windows"\][\s\S]{0,400}--win-caption-width:\s*132px;/);
    expect(css).toContain('html[data-platform="windows"] .lindo-reader-top-scrim::before');

    // Ensure HomeFeedPane and TopicReaderPane top bars don't attach nested duplicate
    // handleTitlebarMouseDown handlers (which would fire toggleMaximize twice on double-click).
    const homeFeed = readFileSync(resolve(repoDesktop, "src/components/HomeFeedPane.tsx"), "utf8");
    const homeDragMatches = homeFeed.match(/onMouseDown=\{handleTitlebarMouseDown\}/g) ?? [];
    expect(homeDragMatches.length).toBe(1);

    const readerPane = readFileSync(resolve(repoDesktop, "src/components/TopicReaderPane.tsx"), "utf8");
    const readerDragMatches = readerPane.match(/onMouseDown=\{handleTitlebarMouseDown\}/g) ?? [];
    // One for empty placeholder header, one for active topic topBar
    expect(readerDragMatches.length).toBe(2);
  });
});
