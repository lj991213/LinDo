// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const getVersionMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: (...args: any[]) => getVersionMock(...args),
}));

import { AppErrorBoundary } from "../components/AppErrorBoundary";
import {
  buildDiagReport,
  clearDiagEntries,
  collectClientMemorySummary,
  DESKTOP_APP_VERSION,
  diagLog,
  exportDiagLogToFile,
  flushDiagPersistenceNow,
  getDiagBreadcrumbs,
  getDiagEntries,
  getEffectiveDesktopAppVersion,
  observeRuntimePerf,
  recordBreadcrumb,
  redactDiagText,
  resetBreadcrumbsCacheForTest,
  resetRuntimeAppVersionForTest,
  resetRuntimePerfStatsForTest,
  resolveRuntimeAppVersion,
  sanitizeDiagText,
  setUiSettingsCollector,
} from "../lib/diagnostics";
import { measureDisplayRefresh } from "../lib/scrollActivity";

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

describe("Desktop diagnostics & pre-release polish (#140)", () => {
  beforeEach(() => {
    vi.useRealTimers();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    getVersionMock.mockReset();
    getVersionMock.mockResolvedValue("1.1.59");
    clearDiagEntries();
    resetRuntimeAppVersionForTest();
    setUiSettingsCollector(null);
  });

  afterEach(() => {
    unmountActive();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearDiagEntries();
    resetRuntimeAppVersionForTest();
    setUiSettingsCollector(null);
  });

  it("AppErrorBoundary catches render crash, logs componentStack + breadcrumbs immediately, and renders reload/export recovery UI", async () => {
    const consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    recordBreadcrumb("UI", "tab=HOME");
    recordBreadcrumb("UI", "openTopic(id=9988)");

    const Bomb: React.FC = () => {
      throw new Error("boom for @alice_secret at /Users/alice/Downloads/a.pdf");
    };

    const onReload = vi.fn();
    const onExportDiag = vi.fn(async () => "/Downloads/lindo-diag.log");

    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    act(() => {
      activeRoot!.render(
        React.createElement(
          AppErrorBoundary,
          { onReload, onExportDiag },
          React.createElement(Bomb)
        )
      );
    });

    const boundary = activeContainer.querySelector('[data-testid="app-error-boundary"]');
    expect(boundary).not.toBeNull();
    expect(boundary!.textContent).toContain("界面遇到意外错误");
    const msgText =
      activeContainer.querySelector('[data-testid="app-error-boundary-message"]')?.textContent || "";
    expect(msgText).not.toContain("alice_secret");
    expect(msgText).not.toContain("/Users/alice/");

    // Error entry flushed immediately to localStorage with componentStack + pre-crash breadcrumbs
    const storedRaw = localStorage.getItem("lindo_desktop_diag_v1");
    expect(storedRaw).not.toBeNull();
    const stored = JSON.parse(storedRaw!);
    expect(Array.isArray(stored)).toBe(true);
    expect(stored[0].tag).toBe("ErrorBoundary");
    expect(stored[0].level).toBe("ERROR");
    expect(stored[0].detail).toContain("componentStack:");
    expect(stored[0].detail).toContain("openTopic(id=9988)");
    expect(stored[0].detail).not.toContain("alice_secret");

    // Reload button works
    act(() => {
      activeContainer!
        .querySelector<HTMLButtonElement>('[data-testid="app-error-boundary-reload"]')!
        .click();
    });
    expect(onReload).toHaveBeenCalledTimes(1);

    // Export button invokes export and shows feedback
    await act(async () => {
      activeContainer!
        .querySelector<HTMLButtonElement>('[data-testid="app-error-boundary-export"]')!
        .click();
      await Promise.resolve();
    });
    expect(onExportDiag).not.toHaveBeenCalled();
    await act(async () => {
      activeContainer!.querySelector<HTMLButtonElement>('[data-testid="crash-export-confirm"]')!.click();
    });
    expect(onExportDiag).toHaveBeenCalledTimes(1);
    expect(
      activeContainer.querySelector('[data-testid="app-error-boundary-status"]')?.textContent
    ).toContain("/Downloads/lindo-diag.log");

    // A failed file save must not write potentially large reports to the system clipboard.
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    onExportDiag.mockRejectedValueOnce(new Error("fs error"));
    await act(async () => {
      activeContainer!
        .querySelector<HTMLButtonElement>('[data-testid="app-error-boundary-export"]')!
        .click();
      await Promise.resolve();
    });
    const rangeGroup = activeContainer!.querySelector('[role="radiogroup"][aria-label="时间范围"]')!;
    const oneHourBtn = [...rangeGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === "近 1 小时"
    )!;
    act(() => {
      oneHourBtn.click();
    });
    await act(async () => {
      activeContainer!.querySelector<HTMLButtonElement>('[data-testid="crash-export-confirm"]')!.click();
    });
    expect(onExportDiag).toHaveBeenLastCalledWith(1);
    expect(writeText).not.toHaveBeenCalled();
    expect(
      activeContainer.querySelector('[data-testid="app-error-boundary-status"]')?.textContent
    ).toContain("导出失败");

    consoleErrSpy.mockRestore();
  });

  it("redacts /u/<username>, /user_avatar/.../<username>, @username handles, and macOS/Linux/Windows home paths while keeping npm scopes", () => {
    const raw =
      "GET https://linux.do/u/secret_user/summary.json " +
      "https://linux.do/users/other_dev/activity " +
      "https://cdn.ldstatic.com/user_avatar/linux.do/avatar_owner/96/123.png " +
      "切换账号 @handle_guy (@inline_guy) " +
      "mac=/Users/lushuo/Downloads/file.pdf " +
      "linux=/home/bob_dev/docs/a.txt " +
      "win=C:\\Users\\JaneDoe\\Downloads\\report.pdf " +
      "stack at @tauri-apps/api/core.js:12";

    const safe = sanitizeDiagText(raw);
    expect(safe).toBe(redactDiagText(raw));
    expect(safe).not.toContain("secret_user");
    expect(safe).not.toContain("other_dev");
    expect(safe).not.toContain("avatar_owner");
    expect(safe).not.toContain("handle_guy");
    expect(safe).not.toContain("inline_guy");
    expect(safe).not.toContain("lushuo");
    expect(safe).not.toContain("bob_dev");
    expect(safe).not.toContain("JaneDoe");

    expect(safe).toContain("/u/<REDACTED_USER>/summary.json");
    expect(safe).toContain("/users/<REDACTED_USER>/activity");
    expect(safe).toContain("/user_avatar/linux.do/<REDACTED_USER>/96/123.png");
    expect(safe).toContain("@<REDACTED_USER>");
    expect(safe).toContain("/Users/<REDACTED_USER>/Downloads/file.pdf");
    expect(safe).toContain("/home/<REDACTED_USER>/docs/a.txt");
    expect(safe).toContain("C:\\Users\\<REDACTED_USER>\\Downloads\\report.pdf");
    expect(safe).toContain("@tauri-apps/api/core.js:12");
  });

  it("normalizes variable <ms> durations when folding duplicate entries within 30s", () => {
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429 (站点限流, 142ms)");
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429 (站点限流, 198ms)");
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429 (站点限流, 85.5ms)");

    const entries = getDiagEntries("NETWORK");
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toContain("[x3 in 30s]");
  });

  it("matches the packaged stable or beta version and preserves a runtime beta suffix", async () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));
    expect(DESKTOP_APP_VERSION).toBe(manifest.version);
    expect(DESKTOP_APP_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/);
    getVersionMock.mockResolvedValueOnce("2.0.0-beta.3");
    expect(await resolveRuntimeAppVersion()).toBe("2.0.0-beta.3");
    expect(getEffectiveDesktopAppVersion(DESKTOP_APP_VERSION)).toBe("2.0.0-beta.3");
  });

  it("always exports the complete redacted timeline even if a caller passes an old AUTH filter", async () => {
    diagLog("INFO", "AUTH", "Browser", "login completed");
    diagLog("WARN", "NETWORK", "Bridge", "HTTP 429 cfMitigated=challenge cf_clearance=secret-test");
    recordBreadcrumb("Nav", "openTopic");
    invokeMock.mockResolvedValueOnce({ nativeDiagRing: ["[INFO] [NETWORK/SiteVerify] native verification"] });
    await exportDiagLogToFile(DESKTOP_APP_VERSION, true, "AUTH");
    const report = invokeMock.mock.calls.find(([cmd]) => cmd === "export_diagnostic_log")?.[1].content;
    expect(report).toContain("login completed");
    expect(report).toContain("HTTP 429 cfMitigated=challenge");
    expect(report).toContain("openTopic");
    expect(report).toContain("native verification");
    expect(report).not.toContain("secret-test");
  });

  it("keeps the first and last records of a report over 1 MiB at the Tauri file export boundary", async () => {
    const detail = "a ".repeat(950);
    for (let i = 0; i < 601; i++) {
      diagLog("INFO", "SYSTEM", "Event" + i, "sample-" + i, detail);
    }
    await exportDiagLogToFile(DESKTOP_APP_VERSION, true);
    const report = invokeMock.mock.calls.find(([cmd]) => cmd === "export_diagnostic_log")?.[1].content;
    expect(report.length).toBeGreaterThan(1024 * 1024);
    expect(report).toContain("[SYSTEM/Event0] sample-0");
    expect(report).toContain("[SYSTEM/Event600] sample-600");
    expect(report.match(/\[SYSTEM\/Event\d+\]/g)).toHaveLength(601);
  });

  it("deduplicates mirrored native ring entries in buildDiagReport while keeping native-only ring lines and UiSettings/runtime version", async () => {
    getVersionMock.mockResolvedValueOnce("1.1.61");
    expect(await resolveRuntimeAppVersion()).toBe("1.1.61");
    expect(getEffectiveDesktopAppVersion(DESKTOP_APP_VERSION)).toBe("1.1.61");

    setUiSettingsCollector(
      () =>
        "themeStyle=lightweight · darkMode=true · hideMascot=true · enableAnimations=false · compactFeed=true · splitFraction=0.39 · readerCollapsed=false · floatingRefreshButton=false · pinnedCount=3"
    );

    // Mirrored into frontend diagLog via lindo://diag-event
    diagLog(
      "INFO",
      "AUTH",
      "SiteWindow",
      "已进入论坛页面并收起安全确认窗口",
      "visibleMs=512"
    );

    const report = buildDiagReport(DESKTOP_APP_VERSION, true, "ALL", {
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
      challenge429Streak: 0,
      mediaCacheEntries: 0,
      mediaCacheBytes: 0,
      nativeDiagRing: [
        "[2026-12-11T07:00:00.100Z] [INFO] [AUTH/SiteWindow] 已进入论坛页面并收起安全确认窗口 | visibleMs=512",
        "[2026-12-11T06:59:58.000Z] [INFO] [SYSTEM/EchBoot] early native boot event",
      ],
    });

    expect(report).toContain("Version      : v1.1.61");
    expect(report).toContain("UiSettings   : themeStyle=lightweight");
    expect(report).toContain("--- Native Bridge Ring (last 1) ---");
    expect(report).toContain("early native boot event");
    // Mirrored native event appears ONCE (in main timeline), NOT duplicated in Native Bridge Ring
    expect(report.match(/已进入论坛页面并收起安全确认窗口/g)).toHaveLength(1);
  });

  it("persists the last 20 breadcrumbs across reloads while keeping lindo_desktop_diag_v1 an array", () => {
    for (let i = 1; i <= 25; i++) {
      recordBreadcrumb("UI", `step-${i}`);
    }
    diagLog("INFO", "SYSTEM", "Test", "hello");
    flushDiagPersistenceNow();

    const storedEntries = JSON.parse(localStorage.getItem("lindo_desktop_diag_v1") || "[]");
    expect(Array.isArray(storedEntries)).toBe(true);

    // Simulate reload by clearing in-memory breadcrumb cache only
    resetBreadcrumbsCacheForTest();
    const reloaded = getDiagBreadcrumbs();
    expect(reloaded).toHaveLength(20);
    expect(reloaded[0].action).toBe("step-6");
    expect(reloaded[19].action).toBe("step-25");
  });

  it("does not emit WARN for standard 60Hz displays and only warns below 45Hz", () => {
    vi.useFakeTimers();
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;

    const runWithFrameDelta = (deltaMs: number) => {
      clearDiagEntries();
      let now = 1000;
      let rafId = 0;
      const pending = new Map<number, FrameRequestCallback>();
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = ++rafId;
        pending.set(id, cb);
        return id;
      }) as any;
      globalThis.cancelAnimationFrame = ((id: number) => {
        pending.delete(id);
      }) as any;

      const stop = measureDisplayRefresh();
      vi.advanceTimersByTime(1700);
      for (let i = 0; i < 40 && pending.size > 0; i++) {
        const entries = Array.from(pending.entries());
        pending.clear();
        now += deltaMs;
        for (const [, cb] of entries) cb(now);
      }
      stop();
      return getDiagEntries("SYSTEM").filter((e) => e.tag === "DisplayRefresh");
    };

    try {
      // Standard 60Hz (16.67ms) -> INFO, NOT WARN
      const hz60 = runWithFrameDelta(16.67);
      expect(hz60).toHaveLength(1);
      expect(hz60[0].level).toBe("INFO");

      // Severely degraded ~30Hz (33.33ms) -> WARN
      const hz30 = runWithFrameDelta(33.33);
      expect(hz30).toHaveLength(1);
      expect(hz30[0].level).toBe("WARN");
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
    }
  });

  it("removes redundant floating refresh hint and avoids plaintext username/path leaks in source call sites", () => {
    const secondarySrc = fs.readFileSync(
      path.resolve(__dirname, "../components/SecondaryScreens.tsx"),
      "utf8"
    );
    expect(secondarySrc).not.toContain("页面边缘显示可拖动玻璃刷新球，随时一键刷新当前页面");
    expect(secondarySrc).not.toContain("(@${username");

    const apiSrc = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    expect(apiSrc).not.toContain("切换至已保存账号 @${username}");
    expect(apiSrc).not.toContain("切换账号 @${username}");
    expect(apiSrc).not.toContain("savedPath: ${savedPath}");

    const diagSrc = fs.readFileSync(path.resolve(__dirname, "../lib/diagnostics.ts"), "utf8");
    expect(diagSrc).toContain(`export const DESKTOP_APP_VERSION = "${DESKTOP_APP_VERSION}";`);
  });

  it("reports active animAvatars/halos DOM counts and longtask jank counters in client telemetry", () => {
    resetRuntimePerfStatsForTest();
    const origPO = (globalThis as any).PerformanceObserver;
    const capturedCbs: Array<(list: { getEntries: () => Array<{ duration: number }> }) => void> = [];
    class StubPerformanceObserver {
      static supportedEntryTypes = ["longtask"];
      constructor(cb: any) {
        capturedCbs.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    (globalThis as any).PerformanceObserver = StubPerformanceObserver;
    const animImg = document.createElement("img");
    animImg.className = "lindo-avatar-anim";
    const haloSpan = document.createElement("span");
    haloSpan.className = "lindo-avatar-halo";
    document.body.appendChild(animImg);
    document.body.appendChild(haloSpan);
    try {
      const stop = observeRuntimePerf();
      expect(capturedCbs).toHaveLength(1);
      capturedCbs[0]({ getEntries: () => [{ duration: 75 }, { duration: 140 }, { duration: 12 }] });
      const summary = collectClientMemorySummary();
      expect(summary).toContain("animAvatars=1,halos=1");
      expect(summary).toContain("longTasks=2(max=140ms,total=215ms)");
      stop();
    } finally {
      animImg.remove();
      haloSpan.remove();
      resetRuntimePerfStatsForTest();
      (globalThis as any).PerformanceObserver = origPO;
    }
  });
});
