#!/usr/bin/env node
/**
 * Zero-dependency headless Chrome/Chromium CDP screenshot runner for LinDo Desktop UI verification.
 *
 * Serves the real built `desktop-tauri/dist` bundle with a mocked Tauri bridge, drives key UI flows,
 * and saves Retina (2x) PNG screenshots into `build/ui-verify/desktop/` (or LINDO_UI_SCREENSHOT_DIR).
 *
 * Usage:
 *   node scripts/capture-desktop-ui-screenshots.mjs
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(REPO_ROOT, "desktop-tauri", "dist");
const PLATFORM_BRIDGE_RS = path.join(REPO_ROOT, "desktop-tauri", "src-tauri", "src", "platform_bridge.rs");
const OUT_DIR = process.env.LINDO_UI_SCREENSHOT_DIR
  ? path.resolve(process.env.LINDO_UI_SCREENSHOT_DIR)
  : path.join(REPO_ROOT, "build", "ui-verify", "desktop");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
};

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error(
    "No Chrome/Chromium/Edge binary found. Install Google Chrome or set CHROME_BIN=/path/to/chrome."
  );
}

function loadConnectFixCssFromRust() {
  const src = fs.readFileSync(PLATFORM_BRIDGE_RS, "utf8");
  const match = src.match(/LINUX_CONNECT_WEBKIT_FIX_CSS:\s*&str\s*=\s*r#"([\s\S]*?)"#;/);
  if (!match) {
    throw new Error(`Could not extract LINUX_CONNECT_WEBKIT_FIX_CSS from ${PLATFORM_BRIDGE_RS}`);
  }
  return match[1];
}

function buildConnectFixtureHtml(injectFixCss) {
  const extraStyle = injectFixCss
    ? `<style id="lindo-connect-webkit-fix">${loadConnectFixCssFromRust()}</style>`
    : "";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>connect.linux.do 信任级别合规卡片验收</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px; background: #141417; color: #f4f4f5;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif;
  }
  .header { margin-bottom: 20px; }
  .header h1 { margin: 0 0 6px; font-size: 18px; font-weight: 600; color: #fafafa; }
  .header p { margin: 0; font-size: 13px; color: #a1a1aa; }
  .tl3-veto-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; width: 880px; }
  .tl3-veto-item { perspective: 900px; min-height: 82px; position: relative; }
  .tl3-veto-inner {
    position: relative; width: 100%; min-height: 82px;
    transform-style: preserve-3d;
  }
  .tl3-veto-item.unmet .tl3-veto-inner { transform: rotateX(180deg); }
  .tl3-veto-front, .tl3-veto-back {
    width: 100%; min-height: 82px; padding: 16px 20px;
    border-radius: 14px; display: flex; align-items: center; justify-content: space-between;
    backface-visibility: hidden; -webkit-backface-visibility: hidden;
    border: 1px solid rgba(255,255,255,0.08);
  }
  .tl3-veto-front {
    position: relative; background: #132a1c; color: #4ade80;
  }
  .tl3-veto-back {
    position: absolute; inset: 0; background: #3b1318; color: #f87171;
    transform: rotateX(180deg);
  }
  .tl3-veto-label { font-size: 15px; font-weight: 600; }
  .tl3-veto-desc { font-size: 12px; opacity: 0.78; margin-top: 4px; }
  .tl3-veto-value { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }
</style>
${extraStyle}
</head>
<body>
  <div class="header">
    <h1>connect.linux.do · LINUX_CONNECT_WEBKIT_FIX_CSS 验收</h1>
    <p>左：达标项（正立绿色正面，隐藏背面红卡） · 右：未达标项（正立红色背面，无镜像/倒置）</p>
  </div>
  <div class="tl3-veto-grid">
    <div id="pass-card" class="tl3-veto-item">
      <div class="tl3-veto-inner">
        <div class="tl3-veto-front">
          <div><div class="tl3-veto-label">被禁言</div><div class="tl3-veto-desc">过去 6 个月 · 达标</div></div>
          <div class="tl3-veto-value">0</div>
        </div>
        <div class="tl3-veto-back">
          <div><div class="tl3-veto-label">被禁言</div><div class="tl3-veto-desc">过去 6 个月 · 未达标</div></div>
          <div class="tl3-veto-value">0</div>
        </div>
      </div>
    </div>
    <div id="fail-card" class="tl3-veto-item unmet">
      <div class="tl3-veto-inner">
        <div class="tl3-veto-front">
          <div><div class="tl3-veto-label">被封禁</div><div class="tl3-veto-desc">过去 6 个月 · 达标</div></div>
          <div class="tl3-veto-value">0</div>
        </div>
        <div class="tl3-veto-back">
          <div><div class="tl3-veto-label">被封禁</div><div class="tl3-veto-desc">过去 6 个月 · 未达标</div></div>
          <div class="tl3-veto-value">1</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

const TAURI_MOCK_INIT_SCRIPT = `(() => {
  if (location.protocol !== "http:" || location.pathname.startsWith("/__connect_")) return;
  const reply = "是 0元的，还是 29u 的那个吗？115 本来就是没会员基本用不了的";
  const mainBody =
    "<p>还是不太一样。115 从一开始就基本是无VIP不可用的状态；123 是朝令夕改根本不考虑用户…</p>" +
    "<p>115 没有 vip 能干啥，所以我一直也没用过 115</p>" +
    "<p>附件上传与图片上传现已拆分为两个独立工具栏按钮，互不干扰。</p>";
  const topic = {
    id: 711,
    title: "桌面端发版验收：图片/附件双按钮拆分 & 混排渲染",
    posts_count: 2,
    views: 328,
    like_count: 19,
    category_id: 4,
    created_at: "2026-12-10T05:30:00.000Z",
    last_posted_at: "2026-12-10T06:00:00.000Z",
    posters: [{ user_id: 101, description: "Original Poster" }],
  };
  const posts = [
    {
      id: 701,
      post_number: 1,
      username: "Jedilus",
      name: "Jedilus",
      cooked: mainBody,
      reply_count: 1,
      created_at: "2026-12-10T05:30:00.000Z",
      can_wiki: false,
    },
    {
      id: 702,
      post_number: 2,
      username: "Octopus058",
      name: "Octopus058",
      cooked: "<p>" + reply + "</p>",
      reply_to_post_number: 1,
      created_at: "2026-12-10T05:48:00.000Z",
    },
  ];
  const preferences = { appearance: "dark", autoOpenFirstTopic: false, enableAnimations: false };
  let callbackId = 0;

  function mockResponse(url) {
    if (url.pathname === "/latest.json" || url.pathname === "/top.json") {
      return {
        users: [{ id: 101, username: "Jedilus", name: "Jedilus" }],
        topic_list: { topics: [topic] },
      };
    }
    if (url.pathname.endsWith("/replies.json")) return [posts[1]];
    if (url.pathname.startsWith("/t/711")) {
      return {
        ...topic,
        details: { can_create_post: true, can_reply_as_new_topic: true },
        post_stream: { stream: [701, 702], posts },
      };
    }
    if (url.pathname === "/site.json") {
      return {
        categories: [{ id: 4, name: "开发调优", slug: "develop", color: "3AB54A" }],
        default_archetype: "regular",
      };
    }
    return {};
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => ++callbackId,
    unregisterCallback() {},
    convertFileSrc: p => p,
    async invoke(cmd, args) {
      if (cmd === "bootstrap_state") {
        return {
          platform: "macos",
          isAuthorized: true,
          state: {
            currentUser: { userId: 101, username: "Jedilus", name: "Jedilus", trustLevel: 3 },
            preferences,
          },
        };
      }
      if (cmd === "save_preferences") {
        Object.assign(preferences, args.preferences || {});
        return {};
      }
      if (cmd === "site_request") {
        const body = JSON.stringify(mockResponse(new URL(args.url)));
        return { status: 200, body };
      }
      return {};
    },
  };
})();`;

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/__connect_veto_fixture_fixed__.html") {
      const html = buildConnectFixtureHtml(true);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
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
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function launchChromeCdp(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lindo-ui-verify-"));
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--disable-gpu",
      "--hide-scrollbars",
      "--window-size=1280,820",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools websocket. stderr:\n${stderr}`));
    }, 15_000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}). stderr:\n${stderr}`));
    });
  });

  // Discover the initial page target websocket URL.
  const debugOrigin = new URL(wsUrl).origin.replace(/^ws:/, "http:");
  const targetsResp = await fetch(`${debugOrigin}/json/list`);
  const targets = await targetsResp.json();
  const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    throw new Error(`No page target found in Chrome DevTools list: ${JSON.stringify(targets)}`);
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const close = async () => {
    try { ws.close(); } catch {}
    try { proc.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };

  return { send, close };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalJs(send, expression) {
  const res = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`JS evaluation error: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res.result?.value;
}

async function waitForSelector(send, jsPredicate, description, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evalJs(send, `Boolean(${jsPredicate})`);
    if (ok) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

async function savePng(send, filename, clip = undefined) {
  const params = { format: "png" };
  if (clip) params.clip = { ...clip, scale: 1 };
  const { data } = await send("Page.captureScreenshot", params);
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, Buffer.from(data, "base64"));
  console.log(`[ui-verify] saved Desktop screenshot: ${outPath}`);
  return outPath;
}

async function main() {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error("desktop-tauri/dist/index.html missing. Run `pnpm --dir desktop-tauri build` first.");
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const chromeBin = findChromeBinary();
  const { server, port } = await startStaticServer();
  const { send, close } = await launchChromeCdp(chromeBin);

  try {
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Network.setBlockedURLs", { urls: ["https://*"] });
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 820,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: TAURI_MOCK_INIT_SCRIPT });

    // 1. Open main app, click topic #711, expand nested reply, capture dark typography shot.
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });
    await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "topic #711 card");
    await evalJs(send, `document.querySelector('[data-topic-id="711"]').click()`);
    await waitForSelector(
      send,
      `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "1 条回复")`,
      "expand reply button"
    );
    await evalJs(
      send,
      `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "1 条回复").click()`
    );
    await waitForSelector(
      send,
      `document.body.innerText.includes("是 0元的，还是 29u 的那个吗")`,
      "nested reply content"
    );
    await sleep(300);
    await savePng(send, "desktop-typography-dark.png");

    // 2. Open Reply Composer and verify split Image + Attachment upload buttons.
    await evalJs(
      send,
      `(() => {
        const btn =
          document.querySelector('button[title="回复话题"]') ||
          document.querySelector('button[aria-label="回复话题"]') ||
          [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "回复话题" || b.textContent.trim() === "回复");
        if (!btn) throw new Error("Reply trigger button not found");
        btn.click();
      })()`
    );
    await waitForSelector(
      send,
      `document.querySelector('button[aria-label="上传图片"]') && document.querySelector('button[aria-label="上传附件"]')`,
      "split Image & Attachment upload buttons"
    );
    await sleep(350);
    await savePng(send, "desktop-composer-image-and-attachment-buttons.png");

    // A button can exist in the DOM but be unreachable without scrolling.
    const checkTools = async (label) => {
      const rect = await evalJs(send, `(() => {
        const insert = document.querySelector('[role="group"][aria-label="插入内容"]');
        const format = document.querySelector('[role="group"][aria-label="设置格式"]');
        const image = insert?.querySelector('button[aria-label="上传图片"]');
        const attachment = insert?.querySelector('button[aria-label="上传附件"]');
        if (!image || !attachment || image.nextElementSibling !== attachment || !format) return null;
        const first = insert.getBoundingClientRect();
        const second = format.getBoundingClientRect();
        if (first.bottom > second.top || !first.height || !second.height ||
            [insert, format].some(row => row.scrollWidth > row.clientWidth + 1)) return null;
        const r = insert.parentElement.getBoundingClientRect();
        return { x: Math.floor(r.left), y: Math.floor(r.top),
          width: Math.ceil(r.width), height: Math.ceil(r.height) };
      })()`);
      if (!rect || rect.width <= 100 || rect.height <= 20) {
        throw new Error(label + " must show two rows with adjacent image and attachment controls");
      }
      return rect;
    };
    await savePng(send, "desktop-composer-toolbar-crop.png", await checkTools("Reply"));
    await send("Emulation.setDeviceMetricsOverride", {
      width: 320, height: 720, deviceScaleFactor: 2, mobile: false,
    });
    await waitForSelector(send, "innerWidth === 320", "narrow reply viewport");
    // Let the bottom sheet finish reflowing after the reply snippet wraps.
    await sleep(350);
    await savePng(send, "desktop-composer-narrow.png", await checkTools("Narrow reply"));

    // Open the real PM editor in a fresh mocked session. Do not send anything.
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1120, height: 780, deviceScaleFactor: 1, mobile: false,
    });
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });
    await waitForSelector(send, `!document.querySelector('[data-composer-sheet]')`, "reset composer");
    for (const label of ["消息", "私信", "写私信"]) {
      const button = `[...document.querySelectorAll('button')].find(b =>
        b.textContent.trim() === '${label}' || b.getAttribute('aria-label') === '${label}')`;
      await waitForSelector(send, button, label);
      await evalJs(send, button + ".click()");
    }
    await waitForSelector(send, `document.querySelector('button[aria-label="上传附件"]')`, "PM attachments");
    await checkTools("Private message");
    await savePng(send, "desktop-pm.png");

    // 4. Render Connect flip-card fixture with real LINUX_CONNECT_WEBKIT_FIX_CSS from platform_bridge.rs.
    await send("Emulation.setDeviceMetricsOverride", {
      width: 960,
      height: 240,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/__connect_veto_fixture_fixed__.html` });
    await waitForSelector(send, `document.getElementById("fail-card")`, "Connect veto fixture");
    await sleep(250);
    await savePng(send, "desktop-connect-css-fix-preview.png");
  } finally {
    await close();
    server.close();
  }
}

main().catch((err) => {
  console.error("[ui-verify] Desktop screenshot capture failed:", err);
  process.exit(1);
});
