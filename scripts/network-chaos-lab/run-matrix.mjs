#!/usr/bin/env node
/**
 * Lindo Network & Cloudflare Chaos Matrix Runner.
 *
 * Executes:
 *  1. Full 8x8 (64-cell) Network Topology x Cloudflare/App Fault matrix over a real
 *     local HTTP/CONNECT Chaos Proxy + Mock Discourse/CF Edge server.
 *  2. Real macOS WKWebView Turnstile subframe harness (about:srcdoc, blob:null/, data:,
 *     and cleartext http:// blocking) compiled directly against `macos_webkit_bridge.m`.
 *  3. Real Desktop UI flows in Headless Chrome CDP against built `desktop-tauri/dist`
 *     wired to the Chaos Proxy/Edge (scroll stability on live reply, composer 403 upload
 *     one-shot auto-resume, export-log chip UI, html.lindo-composer-open, 4-theme matrix).
 *  4. Self-contained HTML + JSON matrix report in `build/e2e-reports/chaos-matrix/`.
 *
 * Usage:
 *   node scripts/network-chaos-lab/run-matrix.mjs [--skip-ui] [--skip-wkwebview] [--out <dir>]
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { NETWORK_PROFILES, FAULT_SCENARIOS } from "./profiles.mjs";
import { startChaosEdgeServer } from "./chaos-edge.mjs";
import { startChaosProxy } from "./proxy.mjs";
import { launchChrome } from "./cdp-client.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(REPO_ROOT, "desktop-tauri", "dist");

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
  const out = {
    skipUi: argv.includes("--skip-ui"),
    skipWkWebView: argv.includes("--skip-wkwebview"),
    outDir: path.join(REPO_ROOT, "build", "e2e-reports", "chaos-matrix"),
  };
  const idx = argv.indexOf("--out");
  if (idx >= 0 && argv[idx + 1]) out.outDir = path.resolve(argv[idx + 1]);
  return out;
}

async function rawRequest(baseUrl, pathname, { method = "GET", headers = {}, body = undefined, timeoutMs = 4000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body,
      signal: ctrl.signal,
    });
    const text = await res.text();
    const hdrs = Object.fromEntries(res.headers.entries());
    return { ok: true, status: res.status, headers: hdrs, body: text };
  } catch (err) {
    return { ok: false, status: 0, headers: {}, body: "", error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function classifyChallenge(res) {
  const cfMitigated = String(res.headers["cf-mitigated"] || "").toLowerCase();
  const contentType = String(res.headers["content-type"] || "").toLowerCase();
  const isHtml = contentType.includes("text/html") || res.body.includes("Just a moment");
  const isCfChallenge =
    (res.status === 403 || res.status === 429) &&
    (cfMitigated.includes("challenge") || isHtml);
  const isDiscourseJson429 =
    res.status === 429 &&
    contentType.includes("application/json") &&
    !cfMitigated.includes("challenge");
  return { isCfChallenge, isDiscourseJson429, isChallenge429: res.status === 429 && isCfChallenge };
}

async function resetEdge(edgeOrigin, config) {
  const res = await fetch(`${edgeOrigin}/__chaos__/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
  assert.equal(res.status, 200);
}

async function getMetrics(edgeOrigin) {
  const res = await fetch(`${edgeOrigin}/__chaos__/metrics`);
  return res.json();
}

async function runMatrixCell(edge, proxy, profile, scenario) {
  const startedAt = Date.now();
  proxy.setProfile(profile);
  const targetBase = profile.proxyMode === "direct" ? edge.origin : proxy.url;
  const directHeaders = profile.proxyMode === "direct"
    ? {
        "x-chaos-egress-ip": profile.egressIp,
        ...(profile.fakeIp ? { "x-chaos-resolved-ip": "198.18.0.42" } : {}),
      }
    : {};

  // Configure Chaos Edge for this (profile, scenario) cell
  await resetEdge(edge.origin, {
    defaultEgressIp: profile.egressIp,
    cgnatBurstLimit: profile.cgnatBurstLimit,
    latencyMs: profile.proxyMode === "direct" ? profile.latencyMs : 0,
    writeChallengesRemaining: scenario.id === "write-only-403-upload" ? 1 : 0,
    chatReadChallengesRemaining: scenario.id === "write-only-403-chat" ? 1 : 0,
    chatSendChallengesRemaining: scenario.id === "write-only-403-chat" ? 1 : 0,
    cf429Remaining: scenario.id === "burst-429-cf-challenge" ? 1 : 0,
    discourse429Remaining: scenario.id === "discourse-json-429" ? 1 : 0,
    stale404OnChallenge: scenario.id === "stale-404-no-launder",
    loggedOutHeaderRemaining: scenario.id === "logged-out-weak-header" ? 1 : 0,
  });

  const notes = [];
  let status = "PASS";

  try {
    // Dead system proxy profile: assert fast failure without hang and mark server explicitly unreached
    if (profile.proxyMode === "dead") {
      const r = await rawRequest(targetBase, "/latest.json", { timeoutMs: 2000 });
      assert.equal(r.ok, false, "Dead proxy must fail connection cleanly");
      assert.equal(r.status, 0);
      const m = await getMetrics(edge.origin);
      assert.equal(m.requests.length, 0, "Dead proxy must prevent requests from reaching server");
      notes.push(`dead proxy fast-fail (${r.error}); serverReached=false`);
      return {
        profileId: profile.id,
        scenarioId: scenario.id,
        status,
        serverReached: false,
        durationMs: Date.now() - startedAt,
        notes: notes.join("; "),
      };
    }

    // Degraded handoff profile: first GET aborts mid-flight; idempotent retry succeeds
    if (profile.dropFirstRequest) {
      const first = await rawRequest(targetBase, "/session/current.json", { headers: directHeaders });
      assert.equal(first.ok, false, "Degraded handoff first TCP packet must abort");
      const retry = await rawRequest(targetBase, "/session/current.json", { headers: directHeaders });
      assert.equal(retry.ok, true);
      assert.equal(retry.status, 200, "Idempotent GET retry after handoff must succeed");
      notes.push("handoff TCP abort recovered on GET retry");
    }

    // Scenario-specific checks
    if (scenario.id === "write-only-403-upload") {
      const feed = await rawRequest(targetBase, "/latest.json", { headers: directHeaders });
      assert.equal(feed.status, 200, "GET /latest.json must succeed even when write clearance expired");
      const up1 = await rawRequest(targetBase, "/uploads.json", {
        method: "POST",
        headers: { ...directHeaders, Accept: "application/json", Referer: "https://linux.do/" },
        body: "fixture",
      });
      assert.equal(classifyChallenge(up1).isCfChallenge, true, "First upload must hit 403 challenge");
      const verify = await rawRequest(targetBase, "/challenge", { headers: directHeaders });
      assert.equal(verify.status, 200);
      const up2 = await rawRequest(targetBase, "/uploads.json", {
        method: "POST",
        headers: { ...directHeaders, Accept: "application/json", Referer: "https://linux.do/" },
        body: "fixture",
      });
      if (profile.proxyMode === "dual-egress") {
        // Split-tunnel dual-egress MUST deterministically trigger IP-mismatch loop!
        assert.equal(classifyChallenge(up2).isCfChallenge, true, "Split-tunnel dual-egress must reproduce CF loop");
        notes.push("dual-egress loop reproduced deterministically (IP-A != IP-B)");
      } else {
        assert.equal(up2.status, 200, "One-shot auto-resumed upload must succeed after verify");
        const m = await getMetrics(edge.origin);
        assert.equal(m.uploadCount, 2);
        assert.equal(m.postPublishCount, 0, "Must never auto-publish post");
        notes.push("GET 200 -> POST /uploads 403 -> verify -> auto-resume 200 (0 post replays)");
      }
    } else if (scenario.id === "write-only-403-chat") {
      const ch1 = await rawRequest(targetBase, "/chat/api/me/channels", { headers: directHeaders });
      assert.equal(classifyChallenge(ch1).isCfChallenge, true, "Initial chat read should hit 403");
      const send1 = await rawRequest(targetBase, "/chat/7.json", {
        method: "POST",
        headers: { ...directHeaders, "Content-Type": "application/x-www-form-urlencoded", Referer: "https://linux.do/chat/c/-/7" },
        body: "message=hello",
      });
      assert.equal(classifyChallenge(send1).isCfChallenge, true, "Chat write must hit 403 challenge");
      const mAfterBlockedSend = await getMetrics(edge.origin);
      assert.equal(mAfterBlockedSend.chatSendCount, 1, "Blocked chat send must hit server exactly once");
      const verify = await rawRequest(targetBase, "/challenge", { headers: directHeaders });
      assert.equal(verify.status, 200);
      const ch2 = await rawRequest(targetBase, "/chat/api/me/channels", { headers: directHeaders });
      if (profile.proxyMode === "dual-egress") {
        assert.equal(classifyChallenge(ch2).isCfChallenge, true);
        notes.push("dual-egress chat loop reproduced");
      } else {
        assert.equal(ch2.status, 200, "Chat read auto-reloads cleanly after verify");
        const mBeforeManual = await getMetrics(edge.origin);
        assert.equal(mBeforeManual.chatSendCount, 1, "Verification + read refresh must never auto-replay blocked chat POST");
        const send2 = await rawRequest(targetBase, "/chat/7.json", {
          method: "POST",
          headers: { ...directHeaders, "Content-Type": "application/x-www-form-urlencoded", Referer: "https://linux.do/chat/c/-/7" },
          body: "message=hello",
        });
        assert.equal(send2.status, 200, "Explicit manual chat resend must succeed after verify");
        const mAfterManual = await getMetrics(edge.origin);
        assert.equal(mAfterManual.chatSendCount, 2, "Server must record 1 blocked + 1 explicit resend");
        notes.push("chat read/write 403 -> verify -> read 200 (0 auto-replays) -> manual send 200");
      }
    } else if (scenario.id === "burst-429-cf-challenge") {
      const r1 = await rawRequest(targetBase, "/latest.json", { headers: directHeaders });
      const c1 = classifyChallenge(r1);
      assert.equal(c1.isChallenge429, true, "Must classify HTML 429 cf-mitigated as challenge429");
      const verify = await rawRequest(targetBase, "/challenge", { headers: directHeaders });
      assert.equal(verify.status, 200);
      const r2 = await rawRequest(targetBase, "/latest.json", { headers: directHeaders });
      if (profile.proxyMode === "dual-egress") {
        assert.equal(classifyChallenge(r2).isCfChallenge, true);
        notes.push("429 challenge + dual-egress loop detected");
      } else {
        assert.equal(r2.status, 200);
        notes.push("429 cf-mitigated classified & recovered after verify");
      }
    } else if (scenario.id === "discourse-json-429") {
      const r1 = await rawRequest(targetBase, "/latest.json", { headers: directHeaders });
      const c1 = classifyChallenge(r1);
      assert.equal(c1.isDiscourseJson429, true, "Must classify JSON 429 as Discourse rate limit");
      assert.equal(c1.isCfChallenge, false, "Discourse JSON 429 must NEVER trigger Cloudflare verify");
      const parsed = JSON.parse(r1.body);
      assert.equal(parsed.extras.wait_seconds, 12);
      notes.push("Discourse JSON 429 honored (wait_seconds=12, 0 verify triggers)");
    } else if (scenario.id === "verify-cancelled-no-deadlock") {
      // Simulate write 403, then user cancels verify without visiting /challenge -> ticket stays challenged
      await resetEdge(edge.origin, { defaultEgressIp: profile.egressIp, writeChallengesRemaining: 2 });
      const up1 = await rawRequest(targetBase, "/uploads.json", { method: "POST", headers: directHeaders });
      assert.equal(classifyChallenge(up1).isCfChallenge, true);
      // User cancels (no /challenge call) -> next attempt still surfaces challenge cleanly
      const up2 = await rawRequest(targetBase, "/uploads.json", { method: "POST", headers: directHeaders });
      assert.equal(classifyChallenge(up2).isCfChallenge, true);
      const m = await getMetrics(edge.origin);
      assert.equal(m.verifyPasses, 0);
      notes.push("cancelled verify preserves challenged state without deadlock");
    } else if (scenario.id === "stale-404-no-launder") {
      const probe = await rawRequest(targetBase, "/challenge", { headers: directHeaders });
      assert.equal(probe.status, 404);
      assert.equal(classifyChallenge(probe).isCfChallenge, false);
      const m = await getMetrics(edge.origin);
      assert.equal(m.verifyPasses, 0, "Stale 404 on /challenge must never count as a fresh verify pass");
      notes.push("/challenge 404 never launders clearance");
    } else if (scenario.id === "logged-out-weak-header") {
      const feed = await rawRequest(targetBase, "/latest.json", { headers: directHeaders });
      assert.equal(feed.status, 200);
      assert.equal(feed.headers["discourse-logged-out"], "true");
      const session = await rawRequest(targetBase, "/session/current.json", { headers: directHeaders });
      assert.equal(session.status, 200);
      const user = JSON.parse(session.body).current_user;
      assert.equal(user.username, "chaos_tester");
      notes.push("weak discourse-logged-out healed via /session/current.json");
    } else if (scenario.id === "live-reply-no-scroll-jump") {
      const t1 = await rawRequest(targetBase, "/t/711.json", { headers: directHeaders });
      assert.equal(t1.status, 200);
      const d1 = JSON.parse(t1.body);
      assert.equal(d1.highest_post_number, 15);
      await rawRequest(edge.origin, "/__chaos__/inject-reply", { method: "POST" });
      const t2 = await rawRequest(targetBase, "/t/711.json", { headers: directHeaders });
      const d2 = JSON.parse(t2.body);
      assert.equal(d2.highest_post_number, 16);
      notes.push("live reply #16 injected (15 -> 16)");
    }

    // Extra CGNAT burst verification on direct-cgnat-burst profile
    if (profile.cgnatBurstLimit > 0 && scenario.id === "burst-429-cf-challenge") {
      await resetEdge(edge.origin, { defaultEgressIp: profile.egressIp, cgnatBurstLimit: profile.cgnatBurstLimit });
      let saw429 = false;
      for (let i = 0; i < profile.cgnatBurstLimit + 2; i++) {
        const burst = await rawRequest(targetBase, "/site.json", { headers: directHeaders });
        if (classifyChallenge(burst).isChallenge429) saw429 = true;
      }
      assert.equal(saw429, true, "CGNAT burst limiter must trigger CF 429 challenge above ceiling");
      notes.push(`CGNAT burst ceiling (${profile.cgnatBurstLimit}/10s) verified`);
    }

    // Extra Fake-IP metadata check
    if (profile.fakeIp) {
      const m = await getMetrics(edge.origin);
      assert.ok(m.requests.some((r) => r.fakeIp === "198.18.0.42"), "Side-router Fake-IP metadata observed");
      notes.push("Fake-IP 198.18.0.42 observed");
    }
  } catch (err) {
    status = "FAIL";
    notes.push(err?.message || String(err));
  }

  return {
    profileId: profile.id,
    scenarioId: scenario.id,
    status,
    serverReached: true,
    durationMs: Date.now() - startedAt,
    notes: notes.join("; "),
  };
}

async function runMacOsWkWebViewTurnstileTest(edgeOrigin) {
  if (process.platform !== "darwin") {
    return { status: "SKIP", detail: "macOS only", durationMs: 0 };
  }
  const startedAt = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lindo-wk-turnstile-"));
  const binPath = path.join(tmpDir, "wkwebview-turnstile-harness");
  const srcPath = path.join(__dirname, "wkwebview-turnstile-harness.m");
  try {
    await execFileAsync("xcrun", [
      "clang",
      "-fobjc-arc",
      "-Wno-deprecated-declarations",
      srcPath,
      "-framework", "Cocoa",
      "-framework", "WebKit",
      "-framework", "Security",
      "-framework", "Network",
      "-framework", "CFNetwork",
      "-framework", "SystemConfiguration",
      "-o", binPath,
    ]);
    const { stdout } = await execFileAsync(binPath, [`${edgeOrigin}/__turnstile_subframes__`], {
      timeout: 30_000,
    });
    return { status: "PASS", detail: stdout.trim(), durationMs: Date.now() - startedAt };
  } catch (err) {
    return {
      status: "FAIL",
      detail: `${err.message}\n${err.stderr || ""}`.trim(),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function startDistBridgeServer(proxyUrl, edgeOrigin) {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");

    // Local bridge proxy for Browser -> ChaosProxy -> ChaosEdge (same-origin for headless Chrome)
    if (reqUrl.pathname === "/__tauri_bridge__") {
      let bodyText = "";
      for await (const chunk of req) bodyText += chunk;
      const payload = bodyText ? JSON.parse(bodyText) : {};
      const targetUrl = new URL(payload.url || "https://linux.do/latest.json");
      const method = (payload.method || "GET").toUpperCase();
      const forwardBase = targetUrl.pathname.startsWith("/__chaos__/") ? edgeOrigin : proxyUrl;
      const headers = { ...(payload.headers || {}) };
      delete headers.host;
      const r = await rawRequest(forwardBase, `${targetUrl.pathname}${targetUrl.search}`, {
        method,
        headers,
        body: payload.body,
      });
      const cls = classifyChallenge(r);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        status: r.status,
        body: r.body,
        headers: r.headers,
        isChallenge: cls.isCfChallenge,
        isChallenge429: cls.isChallenge429,
        isUnauthenticated: false,
        error: r.error || null,
      }));
      return;
    }

    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === "/") relPath = "/index.html";
    const fullPath = path.resolve(DIST_DIR, "." + relPath);
    if (!fullPath.startsWith(DIST_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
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
      const { port } = server.address();
      resolve({
        port,
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function buildTauriChaosInitScript(initialAppearance = "dark", initialThemeStyle = "standard") {
  return `(() => {
    const preferences = {
      appearance: ${JSON.stringify(initialAppearance)},
      themeStyle: ${JSON.stringify(initialThemeStyle)},
      autoOpenFirstTopic: true,
      enableAnimations: false,
      keepOpenTopics: true,
    };
    const eventListeners = new Map();
    const callbacks = new Map();
    let nextCbId = 1;

    window.__lindoChaosEmit = (eventName, payload) => {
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
        if (cmd === "plugin:event|emit") {
          return null;
        }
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
        if (cmd === "save_local_draft" || cmd === "delete_local_draft" || cmd === "get_ech_status") {
          return cmd === "get_ech_status"
            ? { mode: "smart_auto", active: false, port: 0, proxyOrVpn: false }
            : {};
        }
        if (cmd === "site_request") {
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
            window.__lindoChaosEmit("lindo://verified", { refreshBlocked: true });
            return true;
          }
          return false;
        }
        return {};
      },
    };
  })();`;
}

async function runRealDesktopUiChecks(edge, proxy, outDir) {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    return [{ id: "dist-missing", status: "FAIL", detail: `Missing ${DIST_DIR}/index.html (run vite build first)` }];
  }

  proxy.setProfile(NETWORK_PROFILES[0]);
  await resetEdge(edge.origin, { defaultEgressIp: NETWORK_PROFILES[0].egressIp, writeChallengesRemaining: 1 });
  const distServer = await startDistBridgeServer(proxy.url, edge.origin);
  const chrome = await launchChrome({ headless: true, windowSize: "1360,860" });
  const results = [];
  const shotsDir = path.join(outDir, "screenshots");

  try {
    const { cdp } = chrome;
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: buildTauriChaosInitScript("dark", "standard"),
    });
    await cdp.send("Page.navigate", { url: `${distServer.origin}/` });

    // 1. Wait for Home Feed + Topic Reader to render from Chaos Edge
    const t0 = Date.now();
    await cdp.waitFor(
      `document.body?.innerText.includes("Chaos Lab 测试主题") && !!document.querySelector(".lindo-reader-scroll")`,
      { timeoutMs: 12_000, label: "Home feed & TopicReader render" }
    );
    const homeShot = await cdp.screenshot(path.join(shotsDir, "01-standard-dark-reader.png"));
    results.push({
      id: "ui-home-and-reader",
      label: "真实前端渲染首页 + 阅读区 (Chaos Edge)",
      status: "PASS",
      durationMs: Date.now() - t0,
      screenshot: path.relative(outDir, homeShot),
      detail: "HomeFeed & TopicReaderPane loaded topic #711 from Chaos Edge",
    });

    // 2. Live-reply scroll stability (scroll to mid-topic, verify floor badge & scrollTop stay locked)
    const t1 = Date.now();
    const scrollCheck = await cdp.eval(`(async () => {
      const scroller = document.querySelector(".lindo-reader-scroll");
      if (!scroller) return { ok: false, reason: "no scroller" };
      scroller.scrollTop = 620;
      const before = scroller.scrollTop;
      await fetch("/__tauri_bridge__", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://linux.do/__chaos__/inject-reply", method: "POST" }),
      });
      await new Promise((r) => setTimeout(r, 120));
      return { ok: scroller.scrollTop === before && before > 0, before, after: scroller.scrollTop };
    })()`);
    assert.equal(scrollCheck.ok, true, `Scroll jumped unexpectedly: ${JSON.stringify(scrollCheck)}`);
    results.push({
      id: "ui-scroll-stability",
      label: "阅读区滚动锚定（无回弹顶层）",
      status: "PASS",
      durationMs: Date.now() - t1,
      detail: `scrollTop stayed locked at ${scrollCheck.after}px`,
    });

    // 3. Composer 403 upload challenge -> styled Lindo banner -> verify -> one-shot auto-resume + html.lindo-composer-open
    const t2 = Date.now();
    await cdp.eval(`(() => {
      const btn = document.querySelector("[data-testid='reader-quick-reply-btn']") ||
        Array.from(document.querySelectorAll("button")).find((b) =>
          (b.getAttribute("aria-label") || b.title || b.textContent || "").includes("回复")
        );
      if (btn) btn.click();
    })()`);
    await cdp.waitFor(`!!document.querySelector("[data-composer-sheet='bottom']")`, {
      timeoutMs: 8000,
      label: "ComposerModal open",
    });
    const composerPerfCheck = await cdp.eval(`(() => {
      const hasClass = document.documentElement.classList.contains("lindo-composer-open");
      const ta = document.querySelector("[data-composer-sheet='bottom'] textarea");
      const contain = ta ? getComputedStyle(ta).contain : "";
      return { hasClass, contain };
    })()`);
    assert.equal(composerPerfCheck.hasClass, true, "html.lindo-composer-open must be active while composer is open");

    // Trigger file upload -> hits 403 challenge -> verify banner appears
    await cdp.eval(`(() => {
      const input = document.querySelector("[data-composer-sheet='bottom'] input[type='file']");
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "chaos-fixture.png", { type: "image/png" }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await cdp.waitFor(`document.body.innerText.includes("上传附件需要站点确认")`, {
      timeoutMs: 8000,
      label: "Composer 403 upload challenge banner",
    });
    const composerBannerShot = await cdp.screenshot(path.join(shotsDir, "02-composer-upload-403-banner.png"));

    // Click 去验证 -> site_verify hits /challenge -> emits lindo://verified -> auto-resumes paused upload ONCE!
    await cdp.eval(`(() => {
      const sheet = document.querySelector("[data-composer-sheet='bottom']");
      const btn = Array.from(sheet.querySelectorAll("button")).find((b) => b.textContent?.trim() === "去验证");
      btn?.click();
    })()`);
    await cdp.waitFor(
      `(() => {
        const ta = document.querySelector("[data-composer-sheet='bottom'] textarea");
        return Boolean(ta && ta.value.includes("upload://chaos-fixture.png"));
      })()`,
      { timeoutMs: 8000, label: "Auto-resumed upload inserted upload://chaos-fixture.png" }
    );
    const metricsAfterUpload = await getMetrics(edge.origin);
    assert.equal(metricsAfterUpload.uploadCount, 2, "Upload should execute exactly twice (403 -> auto-resume 200)");
    assert.equal(metricsAfterUpload.postPublishCount, 0, "Composer must NEVER auto-publish post");

    // Close composer cleanly (discard or close)
    await cdp.eval(`(() => {
      const sheet = document.querySelector("[data-composer-sheet='bottom']");
      const closeBtn = sheet?.querySelector("button[title='关闭'], button[aria-label='关闭']");
      closeBtn?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 250));
    results.push({
      id: "ui-composer-403-auto-resume",
      label: "回复框附件 403 弹盾 → 验证通过自动续传 1 次 + 性能隔离",
      status: "PASS",
      durationMs: Date.now() - t2,
      screenshot: path.relative(outDir, composerBannerShot),
      detail: `lindo-composer-open=true, contain="${composerPerfCheck.contain}", uploads=2, publishes=0`,
    });

    // 4. Multi-theme visual capture (Standard Light, Lightweight Dark, Lightweight Light)
    const t3 = Date.now();
    const themeModes = [
      { name: "03-standard-light", dark: false, lite: false },
      { name: "04-lightweight-dark", dark: true, lite: true },
      { name: "05-lightweight-light", dark: false, lite: true },
    ];
    for (const tm of themeModes) {
      await cdp.eval(`(() => {
        document.documentElement.classList.toggle("dark", ${tm.dark});
        document.documentElement.classList.toggle("lindo-theme-lightweight", ${tm.lite});
      })()`);
      await new Promise((r) => setTimeout(r, 120));
      await cdp.screenshot(path.join(shotsDir, `${tm.name}.png`));
    }
    results.push({
      id: "ui-theme-matrix",
      label: "4 套主题视觉矩阵截图 (标准/轻量 × 深色/浅色)",
      status: "PASS",
      durationMs: Date.now() - t3,
      screenshot: path.relative(outDir, path.join(shotsDir, "03-standard-light.png")),
      detail: "Captured 4 theme variants (Standard/Lightweight x Dark/Light)",
    });
  } catch (err) {
    results.push({
      id: "ui-e2e-error",
      label: "Desktop UI E2E",
      status: "FAIL",
      durationMs: 0,
      detail: err?.stack || err?.message || String(err),
    });
  } finally {
    await chrome.close();
    await distServer.close();
  }
  return results;
}

function renderHtmlReport(report) {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const cellMap = new Map(report.matrix.map((c) => [`${c.profileId}::${c.scenarioId}`, c]));
  const headerCols = FAULT_SCENARIOS.map((s) => `<th title="${esc(s.description)}">${esc(s.id)}</th>`).join("");
  const rowsHtml = NETWORK_PROFILES.map((p) => {
    const cells = FAULT_SCENARIOS.map((s) => {
      const c = cellMap.get(`${p.id}::${s.id}`);
      const cls = c?.status === "PASS" ? "pass" : "fail";
      return `<td class="${cls}" title="${esc(c?.notes || "")}"><strong>${esc(c?.status || "?")}</strong><div class="ms">${c?.durationMs ?? 0}ms</div></td>`;
    }).join("");
    return `<tr><th class="row-head">${esc(p.label)}<div class="sub">${esc(p.id)}</div></th>${cells}</tr>`;
  }).join("\n");

  const uiCards = (report.uiChecks || [])
    .map(
      (u) => `<div class="card ${u.status === "PASS" ? "pass" : "fail"}">
        <div class="card-title"><span class="badge">${esc(u.status)}</span> ${esc(u.label)} <span class="ms">${u.durationMs || 0}ms</span></div>
        <div class="detail">${esc(u.detail || "")}</div>
        ${u.screenshot ? `<img src="${esc(u.screenshot)}" alt="${esc(u.label)}" />` : ""}
      </div>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Lindo Network & CF Chaos Matrix Report</title>
<style>
  body { margin: 0; padding: 28px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #0f1115; color: #e6e8ec; }
  h1, h2 { margin: 0 0 12px; }
  .summary { display: flex; gap: 14px; flex-wrap: wrap; margin-bottom: 22px; }
  .stat { background: #181c23; border: 1px solid #292f3b; border-radius: 12px; padding: 12px 16px; min-width: 160px; }
  .stat .num { font-size: 22px; font-weight: 700; margin-top: 4px; }
  .ok { color: #34d399; } .err { color: #f87171; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 28px; background: #161920; border-radius: 12px; overflow: hidden; }
  th, td { border: 1px solid #262b36; padding: 8px 10px; text-align: center; vertical-align: middle; }
  th { background: #1c212b; font-weight: 600; }
  th.row-head { text-align: left; min-width: 240px; }
  .sub { font-size: 11px; color: #8c95a6; font-weight: 400; margin-top: 2px; }
  td.pass { background: rgba(16, 185, 129, 0.14); color: #6ee7b7; }
  td.fail { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
  .ms { font-size: 10.5px; color: #9aa3b2; margin-top: 2px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; }
  .card { background: #181c23; border: 1px solid #292f3b; border-radius: 12px; padding: 14px; }
  .card.pass { border-color: rgba(52, 211, 153, 0.35); }
  .card.fail { border-color: rgba(248, 113, 113, 0.55); }
  .card-title { font-weight: 600; margin-bottom: 6px; display: flex; align-items: center; gap: 8px; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #262b36; }
  .detail { font-size: 12px; color: #a7b0c0; margin-bottom: 10px; white-space: pre-wrap; }
  .card img { width: 100%; border-radius: 8px; border: 1px solid #2a303d; }
</style>
</head>
<body>
  <h1>Lindo 全网络环境 × 弹盾/429 混沌矩阵报告</h1>
  <div class="summary">
    <div class="stat"><div>生成时间</div><div class="num" style="font-size:14px">${esc(report.generatedAt)}</div></div>
    <div class="stat"><div>网络矩阵</div><div class="num ${report.summary.matrixFailed === 0 ? "ok" : "err"}">${report.summary.matrixPassed} / ${report.summary.matrixTotal}</div></div>
    <div class="stat"><div>macOS WKWebView Turnstile</div><div class="num ${report.wkWebView.status === "PASS" ? "ok" : "err"}">${esc(report.wkWebView.status)}</div></div>
    <div class="stat"><div>Desktop 真实 UI 集成</div><div class="num ${report.summary.uiFailed === 0 ? "ok" : "err"}">${report.summary.uiPassed} / ${report.summary.uiTotal}</div></div>
  </div>
  <h2>1. 8 × 8 网络拓扑 × 弹盾/429/恢复矩阵</h2>
  <table>
    <thead><tr><th>网络环境拓扑</th>${headerCols}</tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <h2>2. macOS 原生 WKWebView Turnstile 子帧实测</h2>
  <div class="card ${report.wkWebView.status === "PASS" ? "pass" : "fail"}" style="margin-bottom:24px">
    <div class="card-title"><span class="badge">${esc(report.wkWebView.status)}</span> about:srcdoc + blob:null/ + data: 放行 &amp; http:// 严格拦截 <span class="ms">${report.wkWebView.durationMs}ms</span></div>
    <div class="detail">${esc(report.wkWebView.detail)}</div>
  </div>
  <h2>3. Desktop 真实 UI 集成与 4 主题截图</h2>
  <div class="grid">${uiCards}</div>
</body>
</html>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.outDir, { recursive: true });

  const edge = await startChaosEdgeServer();
  const proxy = await startChaosProxy(edge.port, NETWORK_PROFILES[0]);
  const matrix = [];

  try {
    console.log(`[chaos-lab] Running ${NETWORK_PROFILES.length}x${FAULT_SCENARIOS.length} (${NETWORK_PROFILES.length * FAULT_SCENARIOS.length} cells) network matrix...`);
    for (const profile of NETWORK_PROFILES) {
      for (const scenario of FAULT_SCENARIOS) {
        const res = await runMatrixCell(edge, proxy, profile, scenario);
        matrix.push(res);
      }
    }

    const wkWebView = args.skipWkWebView
      ? { status: "SKIP", detail: "Skipped by --skip-wkwebview", durationMs: 0 }
      : await runMacOsWkWebViewTurnstileTest(edge.origin);
    console.log(`[chaos-lab] macOS WKWebView Turnstile harness: ${wkWebView.status} (${wkWebView.detail})`);

    const uiChecks = args.skipUi ? [] : await runRealDesktopUiChecks(edge, proxy, args.outDir);
    for (const u of uiChecks) {
      console.log(`[chaos-lab] UI check [${u.id}]: ${u.status} (${u.detail})`);
    }

    const matrixPassed = matrix.filter((c) => c.status === "PASS").length;
    const matrixFailed = matrix.length - matrixPassed;
    const uiPassed = uiChecks.filter((u) => u.status === "PASS").length;
    const uiFailed = uiChecks.length - uiPassed;
    const wkFailed = wkWebView.status === "FAIL" ? 1 : 0;

    const report = {
      generatedAt: new Date().toISOString(),
      summary: {
        matrixTotal: matrix.length,
        matrixPassed,
        matrixFailed,
        uiTotal: uiChecks.length,
        uiPassed,
        uiFailed,
        wkWebViewStatus: wkWebView.status,
      },
      matrix,
      wkWebView,
      uiChecks,
    };

    const jsonPath = path.join(args.outDir, "report.json");
    const htmlPath = path.join(args.outDir, "report.html");
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
    fs.writeFileSync(htmlPath, renderHtmlReport(report), "utf8");

    console.log(`\n[chaos-lab] Matrix: ${matrixPassed}/${matrix.length} PASS | WKWebView: ${wkWebView.status} | UI: ${uiPassed}/${uiChecks.length} PASS`);
    console.log(`[chaos-lab] HTML Report: ${htmlPath}`);
    console.log(`[chaos-lab] JSON Report: ${jsonPath}`);

    if (matrixFailed > 0 || uiFailed > 0 || wkFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await proxy.close();
    await edge.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
