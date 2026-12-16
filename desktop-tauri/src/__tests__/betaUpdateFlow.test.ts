// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { destinations, readGuestChoice, writeGuestChoice } from "../lib/guestAndLinks";
import { CopyFeature } from "../components/FeatureControls";
import { ChatBody } from "../components/ChatEditor";
import { prepareCookedHtml } from "../lib/cooked";
import { App } from "../App";
import { ProfileSettingsView } from "../components/SecondaryScreens";
import type { DesktopUpdateInfo, UserPreferences } from "../lib/types";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULT_PREFS: UserPreferences = {
  appearance: "dark",
  themeOption: "WARM_ORANGE",
  compactFeed: false,
  fontScale: 1,
  enableAnimations: true,
  splitFraction: 0.39,
  defaultSearchExpanded: false,
  echRoutingMode: "smart_auto",
};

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

function findButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find((b) =>
    (b.textContent || "").includes(text)
  );
}

function findExactButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find(
    (b) => (b.textContent || "").trim() === text
  );
}

describe("Desktop opt-in Beta update flow", () => {
  afterEach(() => {
    unmountActive();
    clearMocks();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("copies domain-free diagnostic links from both menu actions and renders chat locally", async () => {
    const writeText = vi.fn(async (_text:string) => {});
    Object.assign(navigator, { clipboard: { writeText } });
    activeContainer = document.createElement("div");
    document.body.append(activeContainer);
    activeRoot = createRoot(activeContainer);
    await act(async () => activeRoot!.render(React.createElement(CopyFeature, {id:"diagnostics"})));
    const trigger = activeContainer.querySelector("button")!;
    await act(async () => trigger.click());
    expect(writeText).toHaveBeenCalledWith("lindo://go/diagnostics");
    expect(trigger.textContent).toBe("");
    expect(trigger.getAttribute("aria-label")).toContain("已复制");
    await act(async () => { trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles:true })); });
    await act(async () => findExactButton(document.body, "复制为 Markdown")!.click());
    const md = "[LinDo · 我的 → 诊断日志](#lindo-go-diagnostics)";
    expect(writeText.mock.calls).toEqual([["lindo://go/diagnostics"], [md]]);
    await act(async () => activeRoot!.render(React.createElement(ChatBody, {
      text: md + " lindo://go/beta。 `lindo://go/apps`"
    })));
    expect([...activeContainer.querySelectorAll("a")].map(a => a.getAttribute("href")))
      .toEqual(["#lindo-go-diagnostics", "#lindo-go-beta"]);
  });

  it.each([200,429,503])("boots a remembered guest once, HTTP %i never prompts for an account", async status => {
    vi.stubGlobal("IntersectionObserver", class { observe(){} unobserve(){} disconnect(){} });
    writeGuestChoice("browse");
    const reads: string[] = [];
    mockWindows("main");
    mockIPC((command, args: any) => {
      if (command === "bootstrap_state") return {
        platform:"windows", isAuthorized:false, state:{preferences:DEFAULT_PREFS}
      };
      if (command === "site_request") {
        reads.push(args.url);
        return {status, body:status===200 ? '{"topic_list":{"topics":[]}}' : '{"errors":["busy"]}'};
      }
      return {};
    }, {shouldMockEvents:true});
    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);
    await act(async () => activeRoot!.render(React.createElement(App)));
    expect(reads.filter(url=>url.includes("/latest.json"))).toHaveLength(1);
    expect(reads.filter(url=>/session|notifications|chat|private-messages/.test(url))).toEqual([]);
    expect(activeContainer.textContent).not.toContain("先逛逛");
    expect(activeContainer.textContent).not.toContain("二维码 / 口令登录");
    expect(readGuestChoice()).toBe("browse");
  });

  it("places Beta 版本 directly under 检查更新, shows warning modal, and cancels with zero side effects", () => {
    const onConfirmBetaUpdate = vi.fn();
    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    act(() => {
      activeRoot!.render(
        React.createElement(ProfileSettingsView, {
          isAuthorized: false,
          isDark: true,
          currentUser: null,
          savedAccounts: [],
          preferences: DEFAULT_PREFS,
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
          onCheckUpdate: vi.fn(),
          onConfirmBetaUpdate,
        })
      );
    });

    const buttons = Array.from(activeContainer.querySelectorAll("button"));
    const checkBtn = findButton(activeContainer, "检查更新");
    const betaBtn = findButton(activeContainer, "Beta 版本");
    const aboutBtn = findButton(activeContainer, "关于 Lindo");
    expect(checkBtn).toBeDefined();
    expect(betaBtn).toBeDefined();
    expect(aboutBtn).toBeDefined();
    expect(buttons.indexOf(betaBtn!)).toBe(buttons.indexOf(checkBtn!) + 1);
    expect(buttons.indexOf(aboutBtn!)).toBe(buttons.indexOf(betaBtn!) + 1);

    // Click Beta 版本 -> opens confirmation dialog with best-practice warning copy
    act(() => {
      betaBtn!.click();
    });
    const dialog = activeContainer.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("体验 Beta 测试版");
    expect(dialog!.textContent).toContain("不稳定、闪退或界面调整");
    expect(dialog!.textContent).toContain("不会触发全局更新弹窗提醒");
    expect(dialog!.textContent).toContain("直接覆盖升级回正式版");

    // Clicking 取消 closes cleanly with zero side effects
    const cancelBtn = findExactButton(dialog as HTMLElement, "取消");
    expect(cancelBtn).toBeDefined();
    act(() => {
      cancelBtn!.click();
    });
    expect(activeContainer.querySelector('[role="dialog"]')).toBeNull();
    expect(onConfirmBetaUpdate).not.toHaveBeenCalled();

    // Reopen and click 检查 Beta 版本 -> invokes callback and closes modal
    act(() => {
      betaBtn!.click();
    });
    const confirmBtn = findExactButton(
      activeContainer.querySelector('[role="dialog"]') as HTMLElement,
      "检查 Beta 版本"
    );
    expect(confirmBtn).toBeDefined();
    act(() => {
      confirmBtn!.click();
    });
    expect(activeContainer.querySelector('[role="dialog"]')).toBeNull();
    expect(onConfirmBetaUpdate).toHaveBeenCalledOnce();
  });

  it("checks check_beta_app_update on confirm, requires a second confirmation to install with channel=beta, and never triggers global stable prompt", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const ipcCalls: Array<{ cmd: string; args: any }> = [];
    let betaResponse: DesktopUpdateInfo = {
      currentVersion: "1.1.58",
      latestVersion: "1.1.59-beta.2",
      hasUpdate: true,
      arch: "arm64",
      zipUrl: "https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.2/Lindo-arm64.zip",
      dmgUrl: "https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.2/Lindo-arm64.dmg",
      sha256: "a".repeat(64),
      updatedAt: "2026-12-10",
      notes: ["Beta 测试版功能"],
    };
    let resolveInstall!: (v: string) => void;
    let rejectNextInstall = false;

    mockWindows("main");
    mockIPC(
      (command, args: any) => {
        ipcCalls.push({ cmd: command, args });
        if (command === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: { username: "tester", userId: 7 },
              preferences: DEFAULT_PREFS,
            },
          };
        }
        if (command === "check_app_update") {
          return {
            currentVersion: "1.1.58",
            latestVersion: "1.1.58",
            hasUpdate: false,
            arch: "arm64",
            zipUrl: "",
            dmgUrl: "",
            sha256: "",
            updatedAt: "",
            notes: [],
          };
        }
        if (command === "check_beta_app_update") {
          return betaResponse;
        }
        if (command === "download_and_install_update") {
          if (rejectNextInstall) {
            return Promise.reject(new Error("网络波动，下载中断"));
          }
          return new Promise<string>((resolve) => {
            resolveInstall = resolve;
          });
        }
        if (command === "site_request") {
          return { status: 200, body: JSON.stringify({ topic_list: { topics: [] } }) };
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    await act(async () => {
      activeRoot!.render(React.createElement(App));
    });

    // Never calls check_beta_app_update automatically on boot
    expect(ipcCalls.some((c) => c.cmd === "check_beta_app_update")).toBe(false);

    const post = document.createElement("div");
    const beta = destinations.find(item => item.id === "beta")!;
    post.innerHTML = prepareCookedHtml('<p><a href="#lindo-go-beta">版本说明</a> 或 ' + beta.url + '。</p>');
    document.body.append(post);
    const callsBefore = ipcCalls.length;
    expect(post.querySelectorAll("a")).toHaveLength(2);
    for (const anchor of post.querySelectorAll("a")) {
      const click = new MouseEvent("click", {bubbles:true, cancelable:true});
      act(() => { anchor.dispatchEvent(click); });
      expect(click.defaultPrevented).toBe(true);
      const prompt = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(prompt.textContent).toContain("检查 Beta 版本");
      act(() => findExactButton(prompt,"取消")!.click());
    }
    expect(ipcCalls.slice(callsBefore).filter(call => ["site_request","plugin:opener|open_url","open_in_app_url",
      "check_beta_app_update","download_and_install_update"].includes(call.cmd))).toEqual([]);
    post.remove();

    // Navigate to 我的 -> Beta 版本 -> 检查 Beta 版本
    await act(async () => {
      findExactButton(activeContainer!, "我的")!.click();
    });
    await act(async () => {
      findButton(activeContainer!, "Beta 版本")!.click();
    });
    expect(activeContainer.textContent).toContain("体验 Beta 测试版");

    await act(async () => {
      findExactButton(activeContainer!, "检查 Beta 版本")!.click();
    });

    expect(ipcCalls.some(c => c.cmd === "download_and_install_update")).toBe(false);
    await act(async () => { findExactButton(activeContainer!, "下载 Beta")!.click(); });
    expect(ipcCalls.some((c) => c.cmd === "check_beta_app_update")).toBe(true);
    const installCall = ipcCalls.find((c) => c.cmd === "download_and_install_update");
    expect(installCall).toBeDefined();
    expect(installCall!.args).toEqual({
      expectedVersion: "1.1.59-beta.2",
      channel: "beta",
    });

    // Live Beta progress modal is visible and global stable prompt storage was NOT mutated
    const modal = activeContainer.querySelector('[role="dialog"]');
    expect(modal).not.toBeNull();
    expect(modal!.textContent).toContain("Beta 测试版 v1.1.59-beta.2");
    expect(modal!.textContent).toContain("正在下载 Beta 测试版");
    expect(localStorage.getItem("lindo_last_prompted_release")).toBeNull();
    expect(activeContainer.textContent).not.toContain("发现新版本");

    // Resolve download -> modal closes & shows friendly notice
    await act(async () => {
      resolveInstall("restarted");
    });
    expect(activeContainer.querySelector('[role="dialog"]')).toBeNull();
    expect(activeContainer.textContent).toContain("Beta 更新包已就绪");

    // Error feedback + retry button when beta install fails
    rejectNextInstall = true;
    await act(async () => {
      findButton(activeContainer!, "Beta 版本")!.click();
    });
    await act(async () => {
      findExactButton(activeContainer!, "检查 Beta 版本")!.click();
    });
    await act(async () => { findExactButton(activeContainer!, "下载 Beta")!.click(); });
    const errModal = activeContainer.querySelector('[role="dialog"]');
    expect(errModal).not.toBeNull();
    expect(errModal!.textContent).toContain("网络波动，下载中断");
    expect(findExactButton(errModal as HTMLElement, "下载 Beta")).toBeDefined();
    await act(async () => {
      findExactButton(errModal as HTMLElement, "稍后")!.click();
    });

    // No newer Beta available -> friendly notice, no install call
    const installCountBefore = ipcCalls.filter(
      (c) => c.cmd === "download_and_install_update"
    ).length;
    betaResponse = {
      ...betaResponse,
      currentVersion: "1.1.59",
      latestVersion: "1.1.59",
      hasUpdate: false,
      updatedAt: "",
    };
    await act(async () => {
      findButton(activeContainer!, "Beta 版本")!.click();
    });
    await act(async () => {
      findExactButton(activeContainer!, "检查 Beta 版本")!.click();
    });
    expect(
      ipcCalls.filter((c) => c.cmd === "download_and_install_update")
    ).toHaveLength(installCountBefore);
    expect(activeContainer.textContent).toContain("当前暂无可用的新版 Beta 测试版");

    // Already on latest Beta -> clear up-to-date Beta notice
    betaResponse = {
      ...betaResponse,
      currentVersion: "1.1.59-beta.2",
      latestVersion: "1.1.59-beta.2",
      hasUpdate: false,
    };
    await act(async () => {
      findButton(activeContainer!, "Beta 版本")!.click();
    });
    await act(async () => {
      findExactButton(activeContainer!, "检查 Beta 版本")!.click();
    });
    expect(activeContainer.textContent).toContain("当前已是最新 Beta 测试版");
  });
});
