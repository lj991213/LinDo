// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { App } from "../App";
import { SideRail } from "../components/SideRail";

const SRC_ROOT = path.resolve(__dirname, "..");

const mountedRoots: Array<{ unmount: () => void; container: HTMLElement }> = [];

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (next: React.ReactElement) => void;
} {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mountedRoots.push({
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
    container,
  });
  return {
    container,
    rerender: (next) => {
      act(() => {
        root.render(next);
      });
    },
  };
}

async function flushUi(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function setupAppMocks(opts?: {
  platform?: "macos" | "windows" | "linux";
  showSidebarToggleButton?: boolean;
  showTopHeaderToggleButton?: boolean;
}) {
  const platform = opts?.platform ?? "macos";
  const savedPrefsLog: any[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("innerWidth", 1280);
  mockWindows("main");
  mockIPC((cmd, args: any) => {
    if (cmd === "bootstrap_state") {
      return {
        platform,
        isAuthorized: true,
        state: {
          currentUser: { userId: 1, username: "tester", name: "Tester", trustLevel: 2 },
          savedAccounts: [],
          preferences: {
            appearance: "dark",
            themeOption: "WARM_ORANGE",
            compactFeed: false,
            fontScale: 1,
            enableAnimations: true,
            splitFraction: 0.42,
            defaultSearchExpanded: false,
            echRoutingMode: "smart_auto",
            showSidebarToggleButton: opts?.showSidebarToggleButton ?? false,
            showTopHeaderToggleButton: opts?.showTopHeaderToggleButton ?? false,
          },
          readFloors: {},
          drafts: {},
          pinnedTopics: [],
        },
      };
    }
    if (cmd === "save_preferences") {
      savedPrefsLog.push(args?.preferences ?? args);
      return args?.preferences ?? args;
    }
    if (cmd === "site_request") {
      return {
        status: 200,
        body: JSON.stringify({ topic_list: { topics: [] }, category_list: { categories: [] } }),
      };
    }
    return null;
  });
  return { savedPrefsLog };
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop()!;
    entry.unmount();
    entry.container.remove();
  }
  clearMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("Collapsible left sidebar and top navigation bar gated by 佬友定制", () => {
  it("SideRail defaults to visible with zero idle transform, collapses smoothly, and closes pinned drawer on collapse", () => {
    const baseProps = {
      currentTab: "HOME" as const,
      isDark: true,
      unreadCount: 0,
      isMacos: true,
      pinnedTopics: [{ topicId: 42, title: "固定话题测试", pinnedAt: 1700000000000 }],
      onSelectTab: vi.fn(),
      onPublishClick: vi.fn(),
      onToggleTheme: vi.fn(),
    };

    const { container, rerender } = mount(React.createElement(SideRail, baseProps));
    const aside = container.querySelector("aside")!;
    const inner = aside.querySelector(".lindo-side-rail-inner") as HTMLElement;

    expect(aside.getAttribute("data-collapsed")).toBe("false");
    expect(aside.style.width).toBe("76px");
    expect(aside.getAttribute("aria-hidden")).toBeNull();
    expect(inner.style.transform).toBe("");

    const pinBtn = container.querySelector<HTMLButtonElement>('[data-testid="siderail-pinned-btn"]')!;
    act(() => pinBtn.click());
    expect(document.querySelector('[data-testid="siderail-pinned-popover"]')).not.toBeNull();

    rerender(React.createElement(SideRail, { ...baseProps, collapsed: true }));
    expect(aside.getAttribute("data-collapsed")).toBe("true");
    expect(aside.style.width).toBe("0px");
    expect(aside.style.opacity).toBe("0");
    expect(aside.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector('[data-testid="siderail-pinned-popover"]')).toBeNull();
  });

  it("hides both toggle buttons by default and reveals them when enabled in 佬友定制", async () => {
    const { savedPrefsLog } = setupAppMocks({ platform: "macos" });
    const { container } = mount(React.createElement(App));
    await flushUi(10);

    // Off by default
    expect(container.querySelector('[data-testid="sidebar-toggle-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="home-top-header-toggle-btn"]')).toBeNull();

    // Open Profile -> 佬友定制 and enable both switches
    const profileBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("我的")
    )!;
    act(() => profileBtn.click());
    await flushUi(4);

    const customBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("佬友定制")
    )!;
    act(() => customBtn.click());
    await flushUi(4);

    const findSwitchByRowTitle = (title: string) =>
      container.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${title}"]`) ??
      Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
        (btn) => btn.parentElement?.textContent?.includes(title)
      ) ??
      null;

    const sidebarSwitch = findSwitchByRowTitle("隐藏左侧导航栏按钮")!;
    const topHeaderSwitch = findSwitchByRowTitle("隐藏顶部导航栏按钮")!;
    expect(sidebarSwitch).not.toBeNull();
    expect(topHeaderSwitch).not.toBeNull();
    expect(sidebarSwitch.getAttribute("aria-checked")).toBe("false");
    expect(topHeaderSwitch.getAttribute("aria-checked")).toBe("false");

    act(() => sidebarSwitch.click());
    await flushUi(4);
    act(() => findSwitchByRowTitle("隐藏顶部导航栏按钮")!.click());
    await flushUi(4);

    expect(savedPrefsLog.some((p) => p?.showSidebarToggleButton === true)).toBe(true);
    expect(savedPrefsLog.some((p) => p?.showTopHeaderToggleButton === true)).toBe(true);

    // Return to HOME -> both buttons are now visible
    const homeBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("首页")
    )!;
    act(() => homeBtn.click());
    await flushUi(4);

    expect(container.querySelector('[data-testid="sidebar-toggle-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="home-top-header-toggle-btn"]')).not.toBeNull();
  });

  it("places sidebar toggle before 动态 on Home, toggles SideRail cleanly, and keeps fallback toggle on Discover", async () => {
    setupAppMocks({ platform: "macos", showSidebarToggleButton: true });
    const { container } = mount(React.createElement(App));
    await flushUi(10);

    const toggleBtns = container.querySelectorAll<HTMLButtonElement>('[data-testid="sidebar-toggle-btn"]');
    expect(toggleBtns.length).toBe(1);
    const toggleBtn = toggleBtns[0]!;
    const rail = container.querySelector<HTMLElement>('[data-testid="lindo-side-rail"]')!;
    const splitContainer = rail.nextElementSibling as HTMLElement;

    expect(toggleBtn.nextElementSibling?.textContent?.trim()).toBe("动态");
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(rail.style.width).toBe("76px");
    expect(splitContainer.style.getPropertyValue("--lindo-topbar-left-inset")).toBe("0px");

    act(() => toggleBtn.click());
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    expect(rail.getAttribute("data-collapsed")).toBe("true");
    expect(rail.style.width).toBe("0px");
    expect(splitContainer.style.getPropertyValue("--lindo-topbar-left-inset")).toBe("80px");

    act(() => toggleBtn.click());
    expect(rail.getAttribute("data-collapsed")).toBe("false");
    expect(rail.style.width).toBe("76px");

    // Switch to Discover -> top-left toggle remains available
    const discoverBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("发现")
    )!;
    act(() => discoverBtn.click());
    await flushUi(4);

    const discoverToggle = container.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle-btn"]')!;
    expect(discoverToggle.style.left).toBe("82px");
    act(() => discoverToggle.click());
    expect(rail.getAttribute("data-collapsed")).toBe("true");
  });

  it("hides Home top navigation row and moves refresh/compact/reader actions into the sort row", async () => {
    setupAppMocks({
      platform: "macos",
      showSidebarToggleButton: true,
      showTopHeaderToggleButton: true,
    });
    const { container } = mount(React.createElement(App));
    await flushUi(10);

    const topHeaderRow = () => container.querySelector<HTMLElement>('[data-testid="home-top-header-row"]');
    const sortRowActions = () => container.querySelector<HTMLElement>('[data-testid="home-sort-row-actions"]')!;
    const topToggleBtn = () => container.querySelector<HTMLButtonElement>('[data-testid="home-top-header-toggle-btn"]')!;

    // Initially top header is visible and refresh/compact/reader buttons live in the top row
    expect(topHeaderRow()).not.toBeNull();
    expect(topHeaderRow()!.querySelector('button[title*="刷新列表"]')).not.toBeNull();
    expect(sortRowActions().querySelector('button[title*="刷新列表"]')).toBeNull();
    expect(topToggleBtn().getAttribute("aria-expanded")).toBe("true");

    // Click hide top header -> top row disappears and green-box action buttons move into sort row
    act(() => topToggleBtn().click());
    expect(topHeaderRow()).toBeNull();
    expect(topToggleBtn().getAttribute("aria-expanded")).toBe("false");
    expect(sortRowActions().querySelector('button[title*="刷新列表"]')).not.toBeNull();
    expect(sortRowActions().querySelector('button[title*="列表视图"]')).not.toBeNull();
    expect(sortRowActions().querySelector('button[aria-label*="右侧阅读栏"]')).not.toBeNull();

    // Click again -> top header restores and buttons move back up
    act(() => topToggleBtn().click());
    expect(topHeaderRow()).not.toBeNull();
    expect(topHeaderRow()!.querySelector('button[title*="刷新列表"]')).not.toBeNull();
    expect(sortRowActions().querySelector('button[title*="刷新列表"]')).toBeNull();
  });

  it("transfers Windows frameless caption inset to home-sort-row when top header is collapsed and insets ProfileWorkbench", async () => {
    setupAppMocks({
      platform: "windows",
      showSidebarToggleButton: true,
      showTopHeaderToggleButton: true,
    });
    vi.stubGlobal("innerWidth", 980);
    const { container } = mount(React.createElement(App));
    await flushUi(10);

    const topHeaderRow = container.querySelector<HTMLElement>('[data-testid="home-top-header-row"]')!;
    const sortRow = container.querySelector<HTMLElement>('[data-testid="home-sort-row"]')!;
    expect(topHeaderRow.className).toContain("lindo-win-top-edge");
    expect(sortRow.className).not.toContain("lindo-win-top-edge");

    const topToggleBtn = container.querySelector<HTMLButtonElement>('[data-testid="home-top-header-toggle-btn"]')!;
    act(() => topToggleBtn.click());
    expect(sortRow.className).toContain("lindo-win-top-edge");
  });

  it("app.css includes smooth Safari-style sidebar transitions and reduced-motion overrides", () => {
    const css = fs.readFileSync(path.join(SRC_ROOT, "styles/app.css"), "utf8");
    expect(css).toContain(".lindo-side-rail-shell");
    expect(css).toContain(".lindo-sidebar-toggle-btn");
    expect(css).toContain(".lindo-topbar-inset");
    expect(css).toContain("html.lindo-reduce-motion .lindo-side-rail-shell");
  });
});
