// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProfileSettingsView } from "../components/SecondaryScreens";

it.each([
  ["macos", "macOS", "⌘"],
  ["windows", "Windows", "Ctrl"],
  ["linux", "Linux", "Ctrl"],
])("shows the %s shortcut guide in guest settings without changing preferences", (platform, name, mod) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { dataset } = document.documentElement;
  const previous = dataset.platform;
  dataset.platform = platform;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onUpdatePreferences = vi.fn();
  const button = (label: string) => Array.from(container.querySelectorAll("button"))
    .find(b => b.textContent?.startsWith(label))!;
  try {
    act(() => root.render(React.createElement(ProfileSettingsView, {
      isAuthorized: false, isDark: true, currentUser: null, savedAccounts: [],
      preferences: {
        appearance: "dark", themeOption: "WARM_ORANGE", compactFeed: false, fontScale: 1,
        enableAnimations: true, splitFraction: 0.39, defaultSearchExpanded: false, echRoutingMode: "smart_auto",
      },
      readFloors: {}, drafts: {}, knownTopics: [], onUpdatePreferences,
      onToggleDark: vi.fn(), onRequestLogin: vi.fn(), onOpenAuthSheet: vi.fn(),
      onOpenQrLoginSheet: vi.fn(), onRequestGuestLogin: vi.fn(), onOpenInAppUrl: vi.fn(),
      onRequestLogout: vi.fn(), onOpenTopicById: vi.fn(), onResumeComposerDraft: vi.fn(),
      onInspectUser: vi.fn(), onHistoryCleared: vi.fn(), onDraftsChanged: vi.fn(),
      onProfileUpdated: vi.fn(), onCheckUpdate: vi.fn(), onConfirmBetaUpdate: vi.fn(),
    })));
    const toggle = button("操作快捷键");
    expect(toggle?.textContent).toContain(name);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const guide = container.querySelector('section[aria-label="操作快捷键"]')!;
    const keys = (action: string) => {
      const term = Array.from(guide.querySelectorAll("dt")).find(dt => dt.textContent?.includes(action))!;
      return Array.from(term.nextElementSibling!.querySelectorAll("kbd"), k => k.textContent);
    };
    expect(keys("全站搜索")).toEqual([mod, "K"]);
    expect(keys("插入链接")).toEqual([mod, "K"]);
    expect(keys("关闭当前标签")).toEqual([mod, "W"]);
    expect(guide.textContent).toContain("保留多个打开的帖子");
    expect(keys("展开或收起阅读栏")).toEqual([mod, "Shift", "\\"]);
    expect(keys("为选中文字添加链接")).toEqual([mod, "V"]);
    expect(keys("发送短评")).toEqual(["Enter"]);
    expect(keys("上一个匹配项")).toEqual(["Shift", "Enter"]);
    expect(keys("发送消息")).toEqual(["Enter"]);
    expect(keys("换行")).toEqual(["Shift", "Enter"]);
    expect(guide.textContent?.includes("退出 Lindo")).toBe(platform === "linux");
    act(() => button("佬友定制").click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(onUpdatePreferences).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
    if (previous === undefined) delete dataset.platform;
    else dataset.platform = previous;
    vi.unstubAllGlobals();
  }
});
