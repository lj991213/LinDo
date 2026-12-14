#!/usr/bin/env node
/**
 * Lindo Desktop Automated Functional & UI E2E Runner.
 *
 * Modes:
 *  --mode=chaos (default, 100% automated, offline):
 *    Serves the real built `desktop-tauri/dist` bundle against the local Chaos Proxy +
 *    Chaos Edge server and executes real user interactions in Headless Chrome CDP:
 *      1. Home feed + Topic reader load
 *      2. Discover ranking cache, scroll restoration, split reader and manual refresh
 *      3. Reply Composer 403 upload challenge, verify, one-shot resume and zero auto-publish
 *      4. Settings -> Diagnostics -> Export Log chip selector
 *
 *  --mode=live (uses persisted profile from `scripts/e2e/auth-bootstrap.mjs`):
 *    Runs low-frequency, strictly read-only authenticated smoke checks against real
 *    `https://linux.do`. Never solves/bypasses real Turnstile challenges; reports
 *    BLOCKED if human verification is needed.
 *
 * Usage:
 *   node scripts/e2e/run-desktop-e2e.mjs [--mode=chaos|live] [--out <dir>]
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NETWORK_PROFILES } from "../network-chaos-lab/profiles.mjs";
import { startChaosEdgeServer } from "../network-chaos-lab/chaos-edge.mjs";
import { startChaosProxy } from "../network-chaos-lab/proxy.mjs";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(REPO_ROOT, "desktop-tauri", "dist");
const DEFAULT_PROFILE_DIR = process.env.LINDO_E2E_PROFILE_DIR
  ? path.resolve(process.env.LINDO_E2E_PROFILE_DIR)
  : path.join(os.homedir(), ".lindo-e2e-profile");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
};

function parseArgs(argv) {
  const modeArg = argv.find((a) => a.startsWith("--mode="));
  const mode = modeArg ? modeArg.split("=")[1] : "chaos";
  if (!["chaos", "live"].includes(mode)) throw new Error("Expected --mode=chaos or --mode=live");
  const outIdx = argv.indexOf("--out");
  const outDir =
    outIdx >= 0 && argv[outIdx + 1]
      ? path.resolve(argv[outIdx + 1])
      : path.join(REPO_ROOT, "build", "e2e-reports", `desktop-${mode}`);
  return { mode, outDir };
}

function classifyChallenge(status, headers, body) {
  const cf = String(headers["cf-mitigated"] || "").toLowerCase();
  const ct = String(headers["content-type"] || "").toLowerCase();
  const isHtml = ct.includes("text/html") || String(body || "").includes("Just a moment");
  const isChallenge = (status === 403 || status === 429) && (cf.includes("challenge") || isHtml);
  return { isChallenge, isChallenge429: status === 429 && isChallenge };
}

export function startDistChaosServer(proxyUrl, edgeOrigin, { forward = fetch, distDir = DIST_DIR } = {}) {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/__tauri_bridge__") {
      let bodyText = "";
      for await (const chunk of req) bodyText += chunk;
      const payload = bodyText ? JSON.parse(bodyText) : {};
      const targetUrl = new URL(payload.url || "https://linux.do/latest.json");
      const base = targetUrl.pathname.startsWith("/__chaos__/") ? edgeOrigin : proxyUrl;
      const headers = { ...(payload.headers || {}) };
      delete headers.host;
      try {
        const upstream = await forward(`${base}${targetUrl.pathname}${targetUrl.search}`, {
          method: payload.method || "GET",
          headers,
          body: payload.body,
        });
        const text = await upstream.text();
        const hdrs = Object.fromEntries(upstream.headers.entries());
        const cls = classifyChallenge(upstream.status, hdrs, text);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            status: upstream.status,
            body: text,
            headers: hdrs,
            isChallenge: cls.isChallenge,
            isChallenge429: cls.isChallenge429,
            isUnauthenticated: false,
          })
        );
      } catch (err) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ status: 0, body: "", error: err?.message || String(err) }));
      }
      return;
    }

    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === "/") relPath = "/index.html";
    const fullPath = path.resolve(distDir, "." + relPath);
    if (!fullPath.startsWith(distDir + path.sep) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(fullPath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

export function buildBridgeInitScript({ enableAnimations = false } = {}) {
  return `(() => {
    const preferences = {
      appearance: "dark",
      themeStyle: "standard",
      autoOpenFirstTopic: true,
      enableAnimations: ${Boolean(enableAnimations)},
      keepOpenTopics: true,
    };
    window.__lindoFeedRequests = { latest: 0, top: 0 };
    const eventListeners = new Map();
    const callbacks = new Map();
    let nextCbId = 1;

    window.__lindoE2eEmit = (eventName, payload) => {
      const ids = eventListeners.get(eventName) || [];
      for (const id of ids) {
        const fn = callbacks.get(id);
        if (fn) fn({ event: eventName, payload });
      }
    };

    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(eventName, id) {
        const arr = eventListeners.get(eventName) || [];
        eventListeners.set(eventName, arr.filter((x) => x !== id));
      },
    };

    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(fn) {
        const id = nextCbId++;
        callbacks.set(id, fn);
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      convertFileSrc: (p) => p,
      async invoke(cmd, args = {}) {
        if (cmd === "plugin:event|listen") {
          const list = eventListeners.get(args.event) || [];
          list.push(args.handler);
          eventListeners.set(args.event, list);
          return args.handler;
        }
        if (cmd === "plugin:event|emit") return null;
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            originReady: true,
            cfAttentionNeeded: false,
            state: {
              currentUser: { userId: 101, username: "chaos_tester", displayName: "Chaos Tester", trustLevel: 3 },
              preferences,
              savedAccounts: [{ userId: 101, username: "chaos_tester", displayName: "Chaos Tester" }],
              drafts: {},
              readFloors: {},
              pinnedTopics: [],
            },
          };
        }
        if (cmd === "save_preferences") {
          Object.assign(preferences, args.preferences || {});
          return {};
        }
        if (cmd === "save_local_draft" || cmd === "delete_local_draft") return {};
        if (cmd === "get_ech_status") return { mode: "smart_auto", active: false, port: 0, proxyOrVpn: false };
        if (cmd === "site_request") {
          const { pathname } = new URL(args.url);
          if (pathname === "/top.json") window.__lindoFeedRequests.top++;
          if (pathname === "/latest.json") window.__lindoFeedRequests.latest++;
          const r = await fetch("/__tauri_bridge__", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              url: args.url,
              method: args.method || "GET",
              headers: args.headers || {},
              body: args.body,
            }),
          });
          return r.json();
        }
        if (cmd === "site_upload") {
          const r = await fetch("/__tauri_bridge__", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              url: "https://linux.do/uploads.json",
              method: "POST",
              headers: { Accept: "application/json", Referer: "https://linux.do/" },
              body: args.filename || "fixture.png",
            }),
          });
          return r.json();
        }
        if (cmd === "site_verify") {
          const r = await fetch("/__tauri_bridge__", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: "https://linux.do/challenge", method: "GET" }),
          });
          const data = await r.json();
          if (data.status === 200) {
            window.__lindoE2eEmit("lindo://verified", { refreshBlocked: true });
            return true;
          }
          return false;
        }
        return {};
      },
    };
  })();`;
}

async function runChaosMode(outDir) {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing ${DIST_DIR}/index.html — run vite build first.`);
  }
  const edge = await startChaosEdgeServer({
    defaultEgressIp: NETWORK_PROFILES[0].egressIp,
    writeChallengesRemaining: 1,
    chatReadChallengesRemaining: 1,
    chatSendChallengesRemaining: 1,
  });
  const proxy = await startChaosProxy(edge.port, NETWORK_PROFILES[0]);
  const distServer = await startDistChaosServer(proxy.url, edge.origin);
  const chrome = await launchChrome({ headless: true, windowSize: "1360,860" });
  const shotsDir = path.join(outDir, "screenshots");
  const checks = [];

  async function recordStep(id, label, fn) {
    const start = Date.now();
    try {
      const detail = await fn();
      checks.push({ id, label, status: "PASS", durationMs: Date.now() - start, ...(detail || {}) });
      console.log(`[desktop-e2e] PASS ${id}: ${detail?.summary || "ok"}`);
    } catch (err) {
      checks.push({
        id,
        label,
        status: "FAIL",
        durationMs: Date.now() - start,
        summary: err?.message || String(err),
      });
      console.error(`[desktop-e2e] FAIL ${id}: ${err?.message || err}`);
    }
  }

  try {
    const { cdp } = chrome;
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: buildBridgeInitScript() });
    await cdp.send("Page.navigate", { url: `${distServer.origin}/` });

    await recordStep("feed-and-reader", "首页与话题阅读加载", async () => {
      await cdp.waitFor(
        `document.body?.innerText.includes("Chaos Lab 测试主题") && !!document.querySelector(".lindo-reader-scroll")`,
        { timeoutMs: 12_000, label: "Feed and TopicReader" }
      );
      const shot = await cdp.screenshot(path.join(shotsDir, "01-feed-reader.png"));
      return { summary: "Loaded HomeFeed & Topic #711", screenshot: path.relative(outDir, shot) };
    });

    await recordStep("discover-ranking-cache", "热门话题跨页切换、分栏阅读与手动刷新", async () => {
      const tab = async (name) => {
        await cdp.eval(`[...document.querySelectorAll("aside button")].find(b => b.textContent.trim() === "${name}").click()`);
      };
      const ranking = `document.querySelector('[data-discover-section="hot-topics"]')`;
      const ready = `${ranking}?.textContent.includes("Chaos Lab 测试主题") && document.querySelector('[title="刷新热门"]')?.disabled === false`;
      const scroll = `document.querySelector("[data-discover-scroll]")`;
      const counts = () => cdp.eval("window.__lindoFeedRequests");
      const before = await counts();
      assert.equal(before.top, 0);
      for (let i = 0; i < 3; i++) {
        if (i > 0) {
          await tab("首页");
          await cdp.waitFor(`!${ranking}`, { label: "Home active" });
        }
        await tab("发现");
        await cdp.waitFor(ready, { label: "Discover ranking ready" });
        if (i === 0) {
          await cdp.eval(`new Promise(resolve => {
            const list = ${scroll};
            list.addEventListener("scroll", () => resolve(true), { once: true });
            list.scrollTop = 80;
            if (!list.scrollTop) resolve(false);
          })`);
        }
        assert.equal(await cdp.eval(`${scroll}.scrollTop`), 80, "Discover must restore the scroll offset");
      }
      await cdp.eval(`${scroll}.scrollTop = 0`);
      assert.deepEqual(await counts(), { latest: before.latest, top: 1 });
      await cdp.eval(`[...${ranking}.querySelectorAll("button")].find(b => b.textContent.includes("Chaos Lab")).click()`);
      await cdp.waitFor(`${ranking}?.querySelector('[aria-current="true"]') && !!document.querySelector('[data-pane="right"] .lindo-reader-scroll')`, { label: "Discover split view" });
      const toggle = action => `document.querySelector('[aria-label="${action}右侧阅读栏"]')`;
      const normal = await cdp.eval(`getComputedStyle(${toggle("收起")}).color`);
      await cdp.eval(`${toggle("收起")}.click()`);
      await cdp.waitFor(`!!${toggle("展开")} && !document.querySelector('[data-pane="right"]')`, {label: "Discover collapsed"});
      assert.equal(await cdp.eval(`getComputedStyle(${toggle("展开")}).color`), normal);
      await cdp.eval(`${toggle("展开")}.click()`);
      await cdp.waitFor(`${ranking}?.querySelector('[aria-current="true"]') && !!document.querySelector('[data-pane="right"] .lindo-reader-scroll')`, {label: "Reopened reader"});
      assert.deepEqual(await counts(), { latest: before.latest, top: 1 });
      const shot = await cdp.screenshot(path.join(shotsDir, "discover-split.png"));
      await cdp.eval(`document.querySelector('[title="刷新热门"]').click()`);
      await cdp.waitFor(`window.__lindoFeedRequests.top >= 2 && ${ready}`, { label: "Manual refresh" });
      assert.deepEqual(await counts(), { latest: before.latest, top: 2 });
      await tab("首页");
      await cdp.waitFor(`!${ranking} && !!document.querySelector(".lindo-reader-scroll")`, { label: "Return to Home" });
      return { summary: "3 visits, scrollTop=80, 1 ranking request + 1 manual refresh, no extra Home requests", screenshot: path.relative(outDir, shot) };
    });

    await recordStep("composer-upload-403-auto-resume", "回复框附件 403 弹盾 + 验证后自动续传 + 性能隔离", async () => {
      await cdp.eval(`(() => {
        const btn = document.querySelector("[data-testid='reader-quick-reply-btn']") ||
          Array.from(document.querySelectorAll("button")).find((b) =>
            (b.getAttribute("aria-label") || b.title || b.textContent || "").includes("回复")
          );
        btn?.click();
      })()`);
      await cdp.waitFor(`!!document.querySelector("[data-composer-sheet='bottom']")`, {
        timeoutMs: 8000,
        label: "ComposerModal open",
      });
      const perf = await cdp.eval(`(() => {
        const hasClass = document.documentElement.classList.contains("lindo-composer-open");
        const ta = document.querySelector("[data-composer-sheet='bottom'] textarea");
        return { hasClass, contain: ta ? getComputedStyle(ta).contain : "" };
      })()`);
      assert.equal(perf.hasClass, true, "html.lindo-composer-open must be set");

      await cdp.eval(`(() => {
        const input = document.querySelector("[data-composer-sheet='bottom'] input[type='file']");
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], "e2e-pic.png", { type: "image/png" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(`document.body.innerText.includes("上传附件需要站点确认")`, {
        timeoutMs: 8000,
        label: "Composer upload 403 banner",
      });
      const shot = await cdp.screenshot(path.join(shotsDir, "02-composer-403-banner.png"));

      await cdp.eval(`(() => {
        const sheet = document.querySelector("[data-composer-sheet='bottom']");
        const btn = Array.from(sheet.querySelectorAll("button")).find((b) => b.textContent?.trim() === "去验证");
        btn?.click();
      })()`);
      await cdp.waitFor(
        `Boolean(document.querySelector("[data-composer-sheet='bottom'] textarea")?.value.includes("upload://chaos-fixture.png"))`,
        { timeoutMs: 8000, label: "Auto-resumed upload markdown insertion" }
      );
      const metrics = await (await fetch(`${edge.origin}/__chaos__/metrics`)).json();
      assert.equal(metrics.uploadCount, 2);
      assert.equal(metrics.postPublishCount, 0);

      // Close composer cleanly (auto-saves draft silently and closes modal)
      await cdp.eval(`(() => {
        const closeBtn = document.querySelector("[data-composer-sheet='bottom'] button[title='关闭'], [data-composer-sheet='bottom'] button[aria-label='关闭']");
        closeBtn?.click();
      })()`);
      await cdp.waitFor(`!document.querySelector("[data-composer-sheet='bottom']")`, {
        timeoutMs: 6000,
        label: "ComposerModal closed",
      });
      return {
        summary: `lindo-composer-open=true, uploads=2, postPublishCount=0`,
        screenshot: path.relative(outDir, shot),
      };
    });

    await recordStep("diagnostics-export-log-ui", "运行日志导出弹窗（3x2 Lindo 胶囊范围选择，零原生 select）", async () => {
      // Navigate to Settings/Profile tab -> open 诊断日志与导出 -> click 导出
      await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("button")).find((b) =>
          (b.getAttribute("aria-label") || b.title || b.textContent || "").includes("我的")
        );
        btn?.click();
      })()`);
      await cdp.waitFor(`document.body.innerText.includes("诊断日志与导出")`, {
        timeoutMs: 8000,
        label: "Profile settings with 诊断日志与导出",
      });
      await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("诊断日志与导出")
        );
        btn?.click();
      })()`);
      await cdp.waitFor(`document.body.innerText.includes("运行日志")`, {
        timeoutMs: 6000,
        label: "Diagnostics log modal",
      });
      await cdp.eval(`(() => {
        const btn = document.querySelector(".lindo-diagnostic-actions button.lindo-settings-button") ||
          Array.from(document.querySelectorAll("button")).find((b) =>
            b.textContent?.trim() === "导出"
          );
        btn?.click();
      })()`);
      await cdp.waitFor(`document.body.innerText.includes("导出诊断日志")`, {
        timeoutMs: 6000,
        label: "Export log modal (导出诊断日志)",
      });
      const uiAudit = await cdp.eval(`(() => {
        const dialog = document.querySelector("dialog[open], [role='dialog']");
        const nativeSelects = dialog ? dialog.querySelectorAll("select").length : document.querySelectorAll("select").length;
        const radioChips = document.querySelectorAll("[role='radiogroup'] [role='radio']").length;
        return { nativeSelects, radioChips };
      })()`);
      assert.equal(uiAudit.nativeSelects, 0, "Export dialog must not render native <select>");
      assert.equal(uiAudit.radioChips, 6, "Export dialog must render 6 rounded range chips");
      const shot = await cdp.screenshot(path.join(shotsDir, "03-export-log-chips.png"));
      return {
        summary: `nativeSelects=${uiAudit.nativeSelects}, radioChips=${uiAudit.radioChips}`,
        screenshot: path.relative(outDir, shot),
      };
    });
  } finally {
    await chrome.close();
    await distServer.close();
    await proxy.close();
    await edge.close();
  }

  return checks;
}

async function runLiveMode(siteOrigin) {
  if (!fs.existsSync(DEFAULT_PROFILE_DIR)) {
    return [{ id: "live-session", label: "独立测试登录态", status: "BLOCKED", durationMs: 0,
      summary: "Missing isolated browser profile. Run scripts/e2e/auth-bootstrap.mjs first." }];
  }
  const { checkLiveSession, openLivePage } = await import("./live-smoke.mjs");
  const chrome = await launchChrome({ headless: true, userDataDir: DEFAULT_PROFILE_DIR });
  const { cdp } = chrome;
  try {
    // Capture the navigation itself. A challenge page must not be counted as a
    // successful login just because a screenshot was created.
    const issue = await openLivePage(cdp, siteOrigin);
    if (issue) return [issue];
    return await checkLiveSession(cdp, siteOrigin);
  } catch {
    return [{ id: "live-page", label: "站点页面", status: "FAIL", durationMs: 0,
      summary: "Failed to open the test site or evaluate the session check" }];
  } finally {
    await chrome.close();
  }
}

async function main() {
  const { mode, outDir } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  const origin = mode === "live" ? new URL(process.env.LINDO_E2E_ORIGIN || "https://linux.do").origin : null;
  const checks = origin ? await runLiveMode(origin) : await runChaosMode(outDir);

  const passed = checks.filter((c) => c.status === "PASS").length;
  const failed = checks.filter((c) => c.status === "FAIL").length;
  const blocked = checks.filter((c) => c.status === "BLOCKED").length;

  const report = {
    mode,
    target: !origin ? "local-chaos" : origin === "https://linux.do" ? "linux.do" : "custom-origin",
    coverage: origin ? "Chrome API reads only, no native client or message send" : "Desktop UI with simulated IPC",
    generatedAt: new Date().toISOString(),
    summary: { total: checks.length, passed, failed, blocked },
    checks,
  };
  const jsonPath = path.join(outDir, "report.json");
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`\n[desktop-e2e] mode=${mode} | PASS=${passed} FAIL=${failed} BLOCKED=${blocked}`);
  console.log(`[desktop-e2e] Report: ${jsonPath}`);

  if (failed > 0 || blocked > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err) => {
  console.error(err);
  process.exit(1);
});
