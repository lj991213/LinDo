import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { applyPaletteToDocument, BRAND_THEMES, resolveAvatarUrl } from "../lib/palette";
import {
  normalizeThemeStyle,
  resolveUiVisualMode,
  UiVisualModeProvider,
} from "../lib/uiVisualMode";
import { BrandMarkIcon, MascotIllustration } from "../components/MascotIllustration";
import { SideRail } from "../components/SideRail";
import { TopicReaderPane } from "../components/TopicReaderPane";
import { App } from "../App";
import type { UserPreferences } from "../lib/types";

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = parseHexRgb(hex).map((v) => v / 255);
    const lin = (c: number) =>
      c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const l1 = lum(hexA);
  const l2 = lum(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("Hide Mascot (隐藏零度娘元素) & Lightweight Theme (轻量主题)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const mount = (node: React.ReactElement) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(node);
    });
    return host;
  };

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
    clearMocks();
    document.documentElement.className = "";
    delete document.documentElement.dataset.themeStyle;
    document.documentElement.removeAttribute("style");
  });

  it("resolves visual mode with lightweight theme automatically linking hideMascot", () => {
    expect(normalizeThemeStyle(undefined)).toBe("standard");
    expect(normalizeThemeStyle("LIGHTWEIGHT")).toBe("lightweight");
    expect(normalizeThemeStyle("unknown")).toBe("standard");

    expect(resolveUiVisualMode("standard", false)).toEqual({
      themeStyle: "standard",
      lightweight: false,
      hideMascotPref: false,
      hideMascot: false,
      enableAnimations: true,
    });
    expect(resolveUiVisualMode("standard", true)).toEqual({
      themeStyle: "standard",
      lightweight: false,
      hideMascotPref: true,
      hideMascot: true,
      enableAnimations: true,
    });
    // Explicit disable of animations in standard mode
    expect(resolveUiVisualMode("standard", false, false)).toEqual({
      themeStyle: "standard",
      lightweight: false,
      hideMascotPref: false,
      hideMascot: false,
      enableAnimations: false,
    });
    // Lightweight theme automatically hides mascot and disables animations even when prefs are off/on
    expect(resolveUiVisualMode("lightweight", false)).toEqual({
      themeStyle: "lightweight",
      lightweight: true,
      hideMascotPref: false,
      hideMascot: true,
      enableAnimations: false,
    });
    expect(resolveUiVisualMode("lightweight", false, true)).toEqual({
      themeStyle: "lightweight",
      lightweight: true,
      hideMascotPref: false,
      hideMascot: true,
      enableAnimations: false,
    });
  });

  it("applies WCAG AA/AAA lightweight palettes for both light and dark modes while preserving standard mode", () => {
    const read = (v: string) => document.documentElement.style.getPropertyValue(v).trim();

    // Standard mode stays default & has no lightweight class
    applyPaletteToDocument(false, "WARM_ORANGE", 1.0, "standard");
    expect(document.documentElement.classList.contains("lindo-theme-lightweight")).toBe(false);
    expect(document.documentElement.dataset.themeStyle).toBe("standard");
    expect(read("--canvas")).toBe("#F4F6F8");

    // Lightweight light mode: pure white canvas + high-contrast editorial inks
    applyPaletteToDocument(false, "WARM_ORANGE", 1.0, "lightweight");
    expect(document.documentElement.classList.contains("lindo-theme-lightweight")).toBe(true);
    expect(document.documentElement.dataset.themeStyle).toBe("lightweight");
    expect(read("--canvas")).toBe("#FFFFFF");
    expect(read("--feed-surface")).toBe("#FAFAFB");
    expect(read("--accent")).toBe("#9A3412");
    expect(contrastRatio(read("--ink-primary"), read("--canvas"))).toBeGreaterThanOrEqual(15.0);
    expect(contrastRatio(read("--ink-secondary"), read("--canvas"))).toBeGreaterThanOrEqual(6.0);
    expect(contrastRatio(read("--ink-tertiary"), read("--feed-surface"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(read("--publish-btn-fg"), read("--publish-btn-bg"))).toBeGreaterThanOrEqual(4.5);
    // Success and error remain distinguishable without motion.
    expect(read("--solved-fg")).toBe("#166343");
    expect(read("--error-fg")).toBe("#B33838");

    // Lightweight dark mode: pure neutral graphite + crisp light inks
    applyPaletteToDocument(true, "WARM_ORANGE", 1.0, "lightweight");
    expect(document.documentElement.classList.contains("lindo-theme-lightweight")).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(read("--canvas")).toBe("#111214");
    expect(read("--feed-surface")).toBe("#141619");
    expect(read("--accent")).toBe("#FDBA74");
    expect(read("--solved-fg")).toBe("#77DAB1");
    expect(read("--error-fg")).toBe("#FF9090");
    expect(contrastRatio(read("--ink-primary"), read("--canvas"))).toBeGreaterThanOrEqual(15.0);
    expect(contrastRatio(read("--ink-secondary"), read("--feed-surface"))).toBeGreaterThanOrEqual(6.0);
    expect(contrastRatio(read("--ink-tertiary"), read("--feed-surface"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(read("--publish-btn-fg"), read("--publish-btn-bg"))).toBeGreaterThanOrEqual(4.5);

    for (const theme of BRAND_THEMES) for (const dark of [false,true]) {
      applyPaletteToDocument(dark,theme.key,1,"lightweight");
      expect(read("--accent")).toBe(dark ? theme.darkChipText : theme.lightChipText);
      expect(read("--tab-indicator")).toBe(read("--accent"));
      expect(contrastRatio(read("--publish-btn-fg"),read("--publish-btn-bg"))).toBeGreaterThanOrEqual(4.5);
    }
    // Lightweight CSS enforces thorough 0px sharp geometry & 0ms zero motion
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/app.css"), "utf8");
    expect(css).toContain("html.lindo-theme-lightweight *");
    expect(css).toContain("border-radius: 0 !important;");
    expect(css).toContain("transition: none !important;");
    expect(css).toContain("animation: none !important;");
  });

  it("never falls back to mascot SVG in resolveAvatarUrl when hideMascot is active", () => {
    expect(resolveAvatarUrl("")).toBe("/brand/lindo-mark.svg");
    document.documentElement.classList.add("lindo-hide-mascot");
    expect(resolveAvatarUrl("")).toBe("/brand/linuxdo-mark.svg");
    expect(resolveAvatarUrl(null)).toBe("/brand/linuxdo-mark.svg");
  });

  it("replaces mascot illustrations, brand marks, SideRail Home icon, and empty reader placeholder when hideMascot is active", () => {
    const emptyReaderProps: React.ComponentProps<typeof TopicReaderPane> = {
      summary: null,
      detail: null,
      isLoading: false,
      errorMessage: null,
      isAuthorized: true,
      currentUser: null,
      onlyOpFilter: false,
      summaryFilter: false,
      targetFloor: null,
      targetJumpNonce: 0,
      showBackButton: false,
      onBack: vi.fn(),
      onRefresh: vi.fn(),
      onToggleOnlyOp: vi.fn(),
      onToggleSummaryFilter: vi.fn(),
      onAppendPosts: vi.fn(),
      onUpdateDetail: vi.fn(),
      onRemovePost: vi.fn(),
      onOpenComposer: vi.fn(),
      onInspectUser: vi.fn(),
      onOpenImageLightbox: vi.fn(),
      onNavigateTopicLink: vi.fn(),
      onSelectCategory: vi.fn(),
      onSelectTag: vi.fn(),
      onRequestGuestLogin: vi.fn(),
      onTriggerVerify: vi.fn(),
      onOpenInAppUrl: vi.fn(),
      onFloorSeen: vi.fn(),
    };

    const el = mount(
      React.createElement(
        UiVisualModeProvider,
        { value: resolveUiVisualMode("standard", true) },
        React.createElement(
          "div",
          null,
          React.createElement(BrandMarkIcon, { sizePx: 30 }),
          React.createElement(MascotIllustration, { pose: "waiting", sizePx: 26 }),
          React.createElement(MascotIllustration, { pose: "retry", sizePx: 24 }),
          React.createElement(MascotIllustration, { pose: "rest", sizePx: 20 }),
          React.createElement(MascotIllustration, { pose: "success", sizePx: 24 }),
          React.createElement(MascotIllustration, { pose: "greeting", sizePx: 144, alt: "零度娘向你挥手" }),
          React.createElement(SideRail, {
            currentTab: "HOME",
            isDark: true,
            unreadCount: 0,
            isMacos: true,
            onSelectTab: vi.fn(),
            onPublishClick: vi.fn(),
            onToggleTheme: vi.fn(),
          }),
          React.createElement(TopicReaderPane, emptyReaderProps)
        )
      )
    );

    // Zero mascot assets rendered anywhere
    expect(el.querySelector('img[src*="lindo-mark.svg"]')).toBeNull();
    expect(el.querySelector('img[src*="lindo_mascot_"]')).toBeNull();
    // Standard replacements present
    expect(el.querySelector('[data-brand-mark="standard"]')?.getAttribute("src")).toBe(
      "/brand/linuxdo-mark.svg"
    );
    expect(el.querySelector('[data-standard-mascot-fallback="waiting"] .lindo-std-spinner')).not.toBeNull();
    expect(el.querySelector('[data-standard-mascot-fallback="retry"] svg')).not.toBeNull();
    expect(el.querySelector('[data-standard-mascot-fallback="rest"] svg')).not.toBeNull();
    expect(el.querySelector('[data-standard-mascot-fallback="success"] svg')).not.toBeNull();
    expect(el.querySelector('[data-standard-mascot-fallback="greeting"] img[src="/brand/linuxdo-mark.svg"]')).not.toBeNull();
    expect(el.querySelector('[data-standard-reader-empty="1"] svg')).not.toBeNull();
    expect(el.querySelector(".lindo-reader-empty-minimal")).not.toBeNull();
  });

  it("persists 隐藏零度娘元素 and 界面主题 (轻量) from Settings and links lightweight -> hideMascot live", async () => {
    mockWindows("main");
    const savedPrefsRef: { current: UserPreferences | null } = { current: null };
    const basePrefs: UserPreferences = {
      appearance: "dark",
      themeOption: "WARM_ORANGE",
      themeStyle: "standard",
      fontScale: 1.0,
      splitFraction: 0.42,
      compactFeed: true,
      defaultSearchExpanded: true,
      enableAnimations: true,
      showHomeMotto: false,
      autoOpenFirstTopic: false,
      keepOpenTopics: false,
      hideMascot: false,
      discoverSectionOrder: ["hot-topics", "categories", "tags", "ecosystem"],
    };

    mockIPC((cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      if (cmd === "bootstrap_state") {
        return {
          platform: "macos",
          isAuthorized: true,
          state: {
            currentUser: {
              userId: 1,
              username: "lucas",
              displayName: "Lucas",
              avatarTemplate: "",
              trustLevel: 3,
            },
            savedAccounts: [],
            preferences: basePrefs,
            readFloors: {},
            drafts: {},
            unreadNotifications: 0,
          },
        };
      }
      if (cmd === "save_preferences") {
        savedPrefsRef.current = payload.preferences as UserPreferences;
        return {};
      }
      if (cmd === "site_request") {
        const path = String(payload.path ?? "");
        if (path.includes("categories.json")) {
          return { status: 200, body: JSON.stringify({ category_list: { categories: [] } }) };
        }
        if (path.includes("/u/lucas.json")) {
          return { status: 200, body: JSON.stringify({ user: { id: 1, username: "lucas", name: "Lucas", trust_level: 3 } }) };
        }
        return { status: 200, body: JSON.stringify({ topic_list: { topics: [] }, users: [] }) };
      }
      if (cmd === "get_ech_status") {
        return { mode: "smart_auto", active: false, summary: "系统默认" };
      }
      return {};
    });

    const el = mount(React.createElement(App));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // Default: mascot visible, standard theme active
    expect(document.documentElement.classList.contains("lindo-hide-mascot")).toBe(false);
    expect(document.documentElement.classList.contains("lindo-theme-lightweight")).toBe(false);
    expect(el.querySelector('img[src="/brand/lindo-mark.svg"]')).not.toBeNull();

    // Open 我的 tab
    const profileBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "我的"
    );
    expect(profileBtn).toBeTruthy();
    await act(async () => {
      profileBtn!.click();
    });

    // Expand 佬友定制 and toggle 隐藏零度娘元素
    const customBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("佬友定制")
    );
    expect(customBtn).toBeTruthy();
    await act(async () => {
      customBtn!.click();
    });

    const hideMascotSwitch = Array.from(el.querySelectorAll('button[role="switch"]')).find((b) =>
      b.textContent?.includes("隐藏零度娘元素")
    ) as HTMLButtonElement | undefined;
    expect(hideMascotSwitch).toBeTruthy();
    expect(hideMascotSwitch!.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      hideMascotSwitch!.click();
    });
    expect(savedPrefsRef.current?.hideMascot).toBe(true);
    expect(document.documentElement.classList.contains("lindo-hide-mascot")).toBe(true);
    expect(el.querySelector('img[src="/brand/lindo-mark.svg"]')).toBeNull();

    // Turn 隐藏零度娘元素 back OFF, then switch 界面主题 -> 轻量 and verify auto-linkage!
    await act(async () => {
      hideMascotSwitch!.click();
    });
    expect(savedPrefsRef.current?.hideMascot).toBe(false);
    expect(document.documentElement.classList.contains("lindo-hide-mascot")).toBe(false);

    const styleBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("界面主题")
    );
    expect(styleBtn).toBeTruthy();
    await act(async () => {
      styleBtn!.click();
    });

    const liteRadio = Array.from(el.querySelectorAll<HTMLButtonElement>('button[role="radio"]')).find(
      (b) => b.textContent?.trim() === "轻量"
    );
    expect(liteRadio).toBeTruthy();
    await act(async () => {
      liteRadio!.click();
    });

    expect(savedPrefsRef.current?.themeStyle).toBe("lightweight");
    expect(document.documentElement.classList.contains("lindo-theme-lightweight")).toBe(true);
    expect(document.documentElement.classList.contains("lindo-hide-mascot")).toBe(true);
    // Lightweight theme also automatically forces zero motion (lindo-reduce-motion) and locks 界面与头像动效 off
    expect(document.documentElement.classList.contains("lindo-reduce-motion")).toBe(true);
    expect(el.querySelector('img[src="/brand/lindo-mark.svg"]')).toBeNull();
    const animSwitch = Array.from(el.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find((b) =>
      b.textContent?.includes("界面与头像动效")
    );
    expect(animSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(animSwitch?.disabled).toBe(true);
    expect(animSwitch?.textContent).toContain("轻量主题已自动关闭");
  });

  it("renders swaying mascot loader for earlier/later floors in standard theme and minimal spinner in lightweight theme", () => {
    const readerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/TopicReaderPane.tsx"),
      "utf8"
    );
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/app.css"), "utf8");
    expect(readerSrc).toContain('data-lazy-reader-loading={label}');
    expect(readerSrc).toContain('<MascotIllustration pose="waiting" sizePx={20} className="lindo-mascot-sway" />');
    expect(readerSrc).toContain('data-reader-loading-bottom="1"');
    expect(readerSrc).not.toContain("正在加载后续楼层");
    expect(readerSrc).not.toContain("{label}加载中");
    expect(readerSrc).toContain("加载中");
    expect(readerSrc).toContain('<MascotIllustration pose="waiting" sizePx={22} className="lindo-mascot-sway" />');
    expect(css).toContain("@keyframes lindo-mascot-sway");
    expect(css).toContain("img.lindo-mascot-sway");
    expect(css).toContain("html.lindo-theme-lightweight:not(.lindo-page-hidden):not(.lindo-window-inactive) .lindo-std-spinner");

    const withMascot = mount(
      React.createElement(
        UiVisualModeProvider,
        { value: resolveUiVisualMode("standard", false) },
        React.createElement(MascotIllustration, {
          pose: "waiting",
          sizePx: 20,
          className: "lindo-mascot-sway",
        })
      )
    );
    expect(withMascot.querySelector("img.lindo-mascot-sway")).not.toBeNull();

    act(() => {
      root!.render(
        React.createElement(
          UiVisualModeProvider,
          { value: resolveUiVisualMode("standard", true) },
          React.createElement(MascotIllustration, {
            pose: "waiting",
            sizePx: 20,
            className: "lindo-mascot-sway",
          })
        )
      );
    });
    const fallbackSpan = withMascot.querySelector('[data-standard-mascot-fallback="waiting"]');
    expect(fallbackSpan).not.toBeNull();
    expect(fallbackSpan!.classList.contains("lindo-mascot-sway")).toBe(false);
  });
});
