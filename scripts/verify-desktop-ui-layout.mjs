#!/usr/bin/env node
/**
 * Real-browser (Chrome/Chromium/Edge CDP) Desktop UI layout & overflow invariant gate.
 *
 * Unlike Vitest/jsdom (which has no CSS layout engine), this script loads the real built
 * `desktop-tauri/dist` bundle in headless Chromium, drives core surfaces across desktop and
 * narrow viewports, and fails on:
 *   1. Horizontal root / vertical `.lindo-scroll` overflow
 *   2. Interactive control child/text bleed outside button borders (`control-bleed`)
 *   3. Label truncation on primary pill/tab/nav bars at desktop widths (`control-truncated`)
 *   4. Sibling interactive control overlap (`sibling-overlap`)
 *   5. Multi-column CSS grid orphan crush (`grid-column-crush`, e.g. 3rd child stuck in col 1)
 *   6. Profile-specific semantic invariants (full-width `社区资产入口`, no duplicate `Connect 保级与成长`, Lv.1 `Connect 进度`)
 *
 * Usage:
 *   node scripts/verify-desktop-ui-layout.mjs [--build] [--self-test]
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DESKTOP_DIR = path.join(REPO_ROOT, "desktop-tauri");
const DIST_DIR = path.join(DESKTOP_DIR, "dist");
const OUT_DIR = process.env.LINDO_UI_SCREENSHOT_DIR
  ? path.resolve(process.env.LINDO_UI_SCREENSHOT_DIR)
  : path.join(REPO_ROOT, "build", "ui-verify", "desktop");

const ARGS = new Set(process.argv.slice(2));
const SHOULD_BUILD = ARGS.has("--build");
const SELF_TEST = ARGS.has("--self-test");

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

function whichFirst(names) {
  const tool = process.platform === "win32" ? "where" : "which";
  for (const name of names) {
    try {
      const out = execFileSync(tool, [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const first = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s && fs.existsSync(s));
      if (first) return first;
    } catch {
      // ignore missing binary
    }
  }
  return null;
}

function findChromeBinary() {
  const env = process.env;
  const candidates = [
    env.CHROME_BIN,
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    // Linux
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    // Windows
    env.ProgramFiles && path.join(env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
    env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Google", "Chrome", "Application", "chrome.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
    env.ProgramFiles && path.join(env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }

  const fromPath = whichFirst(
    process.platform === "win32"
      ? ["chrome.exe", "msedge.exe"]
      : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]
  );
  if (fromPath) return fromPath;

  throw new Error(
    "No Chrome/Chromium/Edge binary found. Install Google Chrome or set CHROME_BIN=/path/to/chrome."
  );
}

function buildDesktopDist() {
  const viteBin = path.join(
    DESKTOP_DIR,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "vite.cmd" : "vite"
  );
  if (!fs.existsSync(viteBin)) {
    throw new Error(`vite binary not found at ${viteBin}. Install desktop-tauri dependencies first.`);
  }
  console.log("[ui-layout] building desktop-tauri/dist via vite build...");
  execFileSync(viteBin, ["build"], {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

const TAURI_MOCK_INIT_SCRIPT = `(() => {
  if (location.protocol !== "http:") return;
  const rawTl = localStorage.getItem("__lindo_mock_trust_level");
  const savedTl = rawTl === null || rawTl === "" ? NaN : Number(rawTl);
  const trustLevel = Number.isFinite(savedTl) && savedTl >= 0 ? savedTl : 3;
  const categories = [
    { id: 4, name: "开发调优", slug: "develop", color: "3AB54A" },
    { id: 41, parent_category_id: 4, name: "人工智能", slug: "ai", color: "12A89D" },
    { id: 42, parent_category_id: 4, name: "前端工程", slug: "fe", color: "25AAE2" },
    { id: 11, name: "搞七捻三", slug: "gossip", color: "652D90" },
    { id: 14, name: "福利羊毛", slug: "welfare", color: "F1592A" },
  ];
  const topics = [
    {
      id: 711,
      title: "桌面端布局门禁验收：多视口溢出与栅格挤压自检",
      posts_count: 3,
      views: 512,
      like_count: 28,
      category_id: 4,
      tags: ["人工智能", "前端工程"],
      created_at: "2026-12-20T05:30:00.000Z",
      last_posted_at: "2026-12-20T06:00:00.000Z",
      posters: [{ user_id: 101, description: "Original Poster" }],
    },
    {
      id: 712,
      title: "Connect / Credit 积分 / CDK 快捷入口对齐规范",
      posts_count: 1,
      views: 196,
      like_count: 14,
      category_id: 11,
      tags: ["福利"],
      created_at: "2026-12-20T04:10:00.000Z",
      last_posted_at: "2026-12-20T04:10:00.000Z",
      posters: [{ user_id: 102, description: "Original Poster" }],
    },
  ];
  const posts = [
    {
      id: 701,
      post_number: 1,
      username: "kingkare",
      name: "kingkare",
      cooked: "<p>使用真实 Chromium 计算布局几何，防止多列 Grid 自动落位挤压导致文字溢出按钮边界。</p>",
      reply_count: 1,
      created_at: "2026-12-20T05:30:00.000Z",
      can_wiki: false,
    },
    {
      id: 702,
      post_number: 2,
      username: "alice",
      name: "Alice",
      cooked: "<p>同意，jsdom 不执行 CSS Grid 和 container query，必须上真浏览器回归。</p>",
      reply_to_post_number: 1,
      created_at: "2026-12-20T05:45:00.000Z",
    },
  ];
  const preferences = {
    appearance: "light", autoOpenFirstTopic: false, enableAnimations: false,
    enhanceReading: location.search === "?enhanced",
  };
  if (preferences.enhanceReading) topics[0].title += " · Windows、macOS 和 Linux 小窗口的长标题与悬停提示";
  let callbackId = 0;

  function mockResponse(url) {
    if (url.pathname === "/site.json") {
      return {
        categories,
        default_archetype: "regular",
        top_tags: ["人工智能", "前端", "福利", "工具", "开源"],
      };
    }
    if (url.pathname === "/latest.json" || url.pathname === "/new.json" || url.pathname === "/top.json" || url.pathname === "/hot.json") {
      return {
        users: [
          { id: 101, username: "kingkare", name: "kingkare" },
          { id: 102, username: "alice", name: "Alice" },
        ],
        topic_list: { topics },
      };
    }
    if (url.pathname.endsWith("/replies.json")) return [posts[1]];
    if (url.pathname.startsWith("/t/711")) {
      return {
        ...topics[0],
        details: { can_create_post: true, can_reply_as_new_topic: true },
        post_stream: { stream: [701, 702], posts },
      };
    }
    if (url.pathname.startsWith("/t/712")) {
      return {
        ...topics[1],
        details: { can_create_post: true, can_reply_as_new_topic: true },
        post_stream: { stream: [703], posts: [{ ...posts[0], id: 703 }] },
      };
    }
    if (url.pathname === "/notifications.json") {
      return {
        notifications: [
          {
            id: 901,
            notification_type: 1,
            read: false,
            created_at: "2026-12-20T06:00:00.000Z",
            topic_id: 711,
            post_number: 2,
            data: { topic_title: topics[0].title, display_username: "alice" },
          },
        ],
        total_rows_notifications: 1,
      };
    }
    if (url.pathname.startsWith("/topics/private-messages")) {
      return {
        users: [{ id: 102, username: "alice", name: "Alice" }],
        topic_list: {
          topics: [
            {
              id: 801,
              title: "关于 Lindo 布局自检的私信",
              archetype: "private_message",
              posts_count: 2,
              created_at: "2026-12-20T05:00:00.000Z",
              last_posted_at: "2026-12-20T05:20:00.000Z",
              posters: [{ user_id: 102, description: "Original Poster" }],
            },
          ],
        },
      };
    }
    if (url.pathname === "/search.json") {
      return {
        topics,
        posts: topics.map((t) => ({ id: t.id, topic_id: t.id, post_number: 1, username: "kingkare", blurb: t.title })),
        grouped_search_result: { more_full_page_results: false },
      };
    }
    return {};
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => ++callbackId,
    unregisterCallback() {},
    convertFileSrc: (p) => p,
    async invoke(cmd, args) {
      if (cmd === "bootstrap_state") {
        return {
          platform: "windows",
          isAuthorized: true,
          state: {
            currentUser: {
              userId: 101,
              username: "kingkare",
              displayName: "kingkare",
              name: "kingkare",
              trustLevel,
              userTitle: "不二之选",
            },
            preferences,
          },
        };
      }
      if (cmd === "save_preferences") {
        Object.assign(preferences, args?.preferences || {});
        return {};
      }
      if (cmd === "site_request") {
        const body = JSON.stringify(mockResponse(new URL(args.url)));
        return { status: 200, body };
      }
      if (cmd === "discourse_call") {
        const op = String(args?.op || "");
        const params = args?.params || {};
        const camelTopics = topics.map((t) => ({
          id: t.id,
          title: t.title,
          slug: "topic-" + t.id,
          postsCount: t.posts_count,
          replyCount: Math.max(0, t.posts_count - 1),
          views: t.views,
          likeCount: t.like_count,
          highestPostNumber: t.posts_count,
          categoryId: t.category_id,
          tags: t.tags,
          createdAt: t.created_at,
          lastPostedAt: t.last_posted_at,
          originalPoster: {
            userId: t.posters[0]?.user_id || 101,
            username: t.posters[0]?.user_id === 102 ? "alice" : "kingkare",
            name: t.posters[0]?.user_id === 102 ? "Alice" : "kingkare",
            avatarTemplate: "",
          },
        }));
        const camelPosts = posts.map((p) => ({
          id: p.id,
          postNumber: p.post_number,
          userId: p.username === "alice" ? 102 : 101,
          username: p.username,
          displayName: p.name,
          avatarTemplate: "",
          cooked: p.cooked,
          replyCount: p.reply_count || 0,
          replyToPostNumber: p.reply_to_post_number ?? null,
          createdAt: p.created_at,
          canWiki: Boolean(p.can_wiki),
          topicOwner: p.post_number === 1,
        }));
        if (op === "fetch_current_session") {
          return {
            authenticated: true,
            currentUser: {
              id: 101,
              username: "kingkare",
              name: "kingkare",
              avatarTemplate: "",
              animatedAvatar: null,
              trustLevel,
              canUseTemplates: true,
              title: "不二之选",
              admin: false,
              moderator: false,
              unreadNotifications: 0,
              unreadHighPriorityNotifications: 0,
              unreadPrivateMessages: 0,
              allUnreadNotificationsCount: 0,
            },
          };
        }
        if (op === "fetch_site_enabled_reactions") {
          return { reactions: ["heart", "+1", "laughing", "clap", "hugs"] };
        }
        if (op === "poll_message_bus") {
          return { messages: [] };
        }
        if (op === "fetch_direct_link_preview") {
          return { preview: null };
        }
        if (op === "fetch_site_categories") {
          return {
            source: "site",
            canCreateTag: true,
            categories: categories.map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
              colorHex: c.color,
              parentId: c.parent_category_id ?? null,
              canCreateTopic: true,
            })),
            rawRoot: { categories, top_tags: ["人工智能", "前端", "福利", "工具", "开源"] },
          };
        }
        if (op === "fetch_topic_feed" || op === "fetch_custom_range_top_topics" || op === "fetch_read_history_topics") {
          return { topics: camelTopics, hasMore: false, nextCursor: null };
        }
        if (op === "fetch_nested_topic_tree") {
          const id = Number(params.topicId);
          const meta = camelTopics.find((item) => item.id === id) || { ...camelTopics[0], id, title: "话题 #" + id };
          const cooked = id === 711
            ? "<h2>布局</h2>" + camelPosts[0].cooked + "<h2>视口尺寸</h2><p>宽屏和窄屏均需检查。</p>" +
              "<p><a href='/t/712'>查看积分入口</a> · <a href='/t/711/2'>查看回复</a></p>" +
              "<h2>操作按钮</h2><p>右上角可以切换阅读模式。</p>" + camelPosts[0].cooked.repeat(6)
            : "<p>已打开目标话题。</p>";
          return {
            kind: "nested", meta,
            opPost: { ...camelPosts[0], topicId: id, cooked },
            roots: id === 711 ? [{ ...camelPosts[1], topicId: id, children: [] }] : [], hasMoreRoots: false, page: 0,
          };
        }
        if (op === "fetch_topic_ai_summary") {
          return { summary: "这是一段用于短窗口裁切校验的 AI 话题总结内容。\\n".repeat(18) };
        }
        if (op === "fetch_topic_detail") {
          const tid = Number(params.topicId || 711);
          const t = camelTopics.find((item) => item.id === tid) || camelTopics[0];
          const detailPosts = tid === 712 ? [{ ...camelPosts[0], id: 703 }] : camelPosts;
          return {
            id: t.id,
            title: t.title,
            slug: t.slug,
            postsCount: t.postsCount,
            views: t.views,
            likeCount: t.likeCount,
            highestPostNumber: t.highestPostNumber,
            categoryId: t.categoryId,
            tags: t.tags,
            canCreatePost: true,
            summarizable: preferences.enhanceReading,
            createdBy: t.originalPoster,
            stream: detailPosts.map((p) => p.id),
            posts: detailPosts,
            participants: [{ username: "kingkare", postCount: 1 }, { username: "alice", postCount: 1 }],
            suggestedTopics: [],
          };
        }
        if (op === "fetch_notifications_page") {
          return {
            items: [
              {
                id: 901,
                notificationType: 1,
                isPrivateMessage: false,
                read: false,
                createdAt: "2026-12-20T06:00:00.000Z",
                topicId: 711,
                postNumber: 2,
                title: topics[0].title,
                actorUsername: "alice",
                primaryActor: "alice",
              },
            ],
            nextPageUrl: null,
            avatarWarmups: [],
          };
        }
        if (op === "fetch_private_messages") {
          return {
            topics: [
              {
                id: 801,
                title: "关于 Lindo 布局自检的私信",
                postsCount: 2,
                highestPostNumber: 2,
                unreadPosts: 0,
                unseen: false,
                createdAt: "2026-12-20T05:00:00.000Z",
                lastPostedAt: "2026-12-20T05:20:00.000Z",
                originalPoster: { id: 102, username: "alice", name: "Alice", avatarTemplate: "" },
                participantAvatars: [{ id: 102, username: "alice", name: "Alice", avatarTemplate: "" }],
              },
            ],
            hasMore: false,
          };
        }
        if (op === "search_community" || op === "search_topics_for_link_picker") {
          return {
            hits: camelTopics.map((t) => ({
              id: "p_" + t.id + "_1",
              topicId: t.id,
              postNumber: 1,
              title: t.title,
              blurb: t.title,
              username: "kingkare",
              avatarTemplate: "",
              createdAt: t.createdAt,
              categoryId: t.categoryId,
              likeCount: t.likeCount,
              postsCount: t.postsCount,
            })),
            users: [],
            tags: [],
            hasMore: false,
          };
        }
        if (op === "search_browse_tags" || op === "fetch_category_allowed_tags") {
          return {
            tags: ["人工智能", "前端", "福利", "工具", "开源"].map((name) => ({ name, count: 42 })),
            requiredTagGroup: null,
            minimumRequiredTags: 0,
          };
        }
        if (op === "fetch_public_user_profile") {
          return {
            userId: 101,
            username: "kingkare",
            displayName: "kingkare",
            trustLevel,
            userTitle: "不二之选",
            unreadNotifications: 1,
            avatarTemplate: "",
          };
        }
        if (op === "fetch_user_badges" || op === "fetch_all_site_badges") {
          return { badges: [] };
        }
        if (op === "fetch_post_replies") {
          return { posts: [camelPosts[1]] };
        }
        if (op === "fetch_chat_channels") {
          return { publicChannels: [], directChannels: [], totalUnread: 0 };
        }
        if (op === "fetch_site_emojis") {
          return { entries: [] };
        }
        if (op === "fetch_forum_templates") {
          return { templates: [] };
        }
        if (op === "fetch_cloud_draft_by_key") {
          return { draft: null };
        }
        if (op === "fetch_community_about") {
          return { title: "LINUX DO", description: "" };
        }
        return {};
      }
      if (cmd === "open_in_app_forum_panel") {
        return {};
      }
      return {};
    },
  };
})();`;

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === "/") relPath = "/index.html";
    const fullPath = path.resolve(DIST_DIR, "." + relPath);
    if (!fullPath.startsWith(DIST_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      const fallback = path.join(DIST_DIR, "index.html");
      res.writeHead(200, { "Content-Type": MIME_TYPES[".html"] });
      fs.createReadStream(fallback).pipe(res);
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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lindo-ui-layout-"));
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

  const exitPromise = new Promise((resolve) => {
    proc.once("exit", () => resolve());
  });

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
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}). stderr:\n${stderr}`));
    });
  });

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
    if (proc.exitCode === null && !proc.killed) {
      try { proc.kill("SIGTERM"); } catch {}
      const exited = await Promise.race([
        exitPromise.then(() => true),
        sleep(2000).then(() => false),
      ]);
      if (!exited && proc.exitCode === null) {
        try { proc.kill("SIGKILL"); } catch {}
        await Promise.race([exitPromise, sleep(1000)]);
      }
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore lingering OS temp lock
    }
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
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

async function setViewport(send, width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await waitForSelector(send, `window.innerWidth === ${width}`, `viewport ${width}x${height}`);
  await evalJs(send, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await sleep(150);
}

async function savePng(send, filename) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, Buffer.from(data, "base64"));
  console.log(`[ui-layout] saved screenshot: ${outPath}`);
  return outPath;
}

async function clickNav(send, label) {
  const ok = await evalJs(
    send,
    `(() => {
      const btn = [...document.querySelectorAll('aside button, nav button')]
        .find(b => b.getClientRects().length > 0 && b.textContent.trim().startsWith(${JSON.stringify(label)}));
      if (!btn) return false;
      btn.click();
      return true;
    })()`
  );
  if (!ok) {
    throw new Error(`Navigation button not found: ${label}`);
  }
  await evalJs(send, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await sleep(180);
}

// CDP drives native focus navigation. DOM-dispatched KeyboardEvents skip the browser's Tab action.
async function pressKey(send, key, { shift = false } = {}) {
  const windowsVirtualKeyCode = { Tab: 9, Escape: 27 }[key];
  for (const type of ["rawKeyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode, modifiers: shift ? 8 : 0 });
  }
}

/**
 * Runs the universal DOM geometry invariant scanner in the live Chromium page.
 */
async function auditCurrentSurface(send, surfaceLabel, opts = {}) {
  const violations = await evalJs(
    send,
    `(() => {
      const surface = ${JSON.stringify(surfaceLabel)};
      const opts = ${JSON.stringify(opts)};
      const vw = window.innerWidth;
      const isDesktop = vw >= 860;
      const issues = [];
      const TOL = 1.5;

      function isSrOnly(el, rect) {
        const cs = getComputedStyle(el);
        return (
          rect.width <= 1.5 &&
          rect.height <= 1.5 &&
          (cs.overflow === "hidden" || cs.clip !== "auto" || cs.clipPath !== "none")
        );
      }

      function isHiddenSubtree(el) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (cur.getAttribute("aria-hidden") === "true") return true;
          const cs = getComputedStyle(cur);
          if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) {
            return true;
          }
          cur = cur.parentElement;
        }
        return false;
      }

      function isVisible(el) {
        if (!el || el.nodeType !== 1) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0.5 || r.height <= 0.5) return false;
        if (isHiddenSubtree(el)) return false;
        if (isSrOnly(el, r)) return false;
        return true;
      }

      function describe(el) {
        const tag = el.tagName.toLowerCase();
        const tid = el.getAttribute("data-testid");
        const aria = el.getAttribute("aria-label");
        const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 32);
        return tag + (tid ? "[data-testid=" + tid + "]" : "") + (aria ? "[aria-label=" + aria + "]" : "") + (text ? '("' + text + '")' : "");
      }

      function hasPositionedAncestorInside(node, root) {
        let cur = node.nodeType === 1 ? node : node.parentElement;
        while (cur && cur !== root) {
          const pos = getComputedStyle(cur).position;
          if (pos === "absolute" || pos === "fixed") return true;
          cur = cur.parentElement;
        }
        return false;
      }

      function hasEllipsisClip(el, root) {
        let cur = el;
        while (cur && cur !== root) {
          const cs = getComputedStyle(cur);
          if ((cs.overflowX === "hidden" || cs.overflow === "hidden") && cs.textOverflow === "ellipsis") {
            return true;
          }
          cur = cur.parentElement;
        }
        return false;
      }

      // 1. Root & vertical .lindo-scroll horizontal overflow
      if (document.documentElement.scrollWidth > vw + 1) {
        issues.push({
          kind: "root-overflow",
          surface,
          vw,
          detail: "documentElement.scrollWidth=" + document.documentElement.scrollWidth + " > innerWidth=" + vw,
        });
      }
      for (const scroller of document.querySelectorAll(".lindo-scroll")) {
        if (!isVisible(scroller)) continue;
        const cs = getComputedStyle(scroller);
        const yScroll = cs.overflowY === "auto" || cs.overflowY === "scroll";
        const xScroll = cs.overflowX === "auto" || cs.overflowX === "scroll";
        if (yScroll && !xScroll && scroller.scrollWidth > scroller.clientWidth + 2) {
          issues.push({
            kind: "scroller-overflow",
            surface,
            vw,
            detail: describe(scroller) + " scrollWidth=" + scroller.scrollWidth + " > clientWidth=" + scroller.clientWidth,
          });
        }
      }

      // 2. Interactive control child/text bleed & desktop primary-bar truncation
      const PRIMARY_BAR_SELECTORS = [
        '[aria-label="社区资产入口"]',
        '[aria-label="快捷入口"]',
        '[aria-label="我的内容切换"]',
        '[aria-label="插入内容"]',
        '[aria-label="设置格式"]',
        "aside",
      ];
      const primaryControls = new Set();
      for (const sel of PRIMARY_BAR_SELECTORS) {
        for (const container of document.querySelectorAll(sel)) {
          for (const btn of container.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"]')) {
            primaryControls.add(btn);
          }
        }
      }

      const controls = [...document.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"]')]
        .filter((el) => {
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 1 || r.height <= 1) return false;
          return true;
        });

      const byParent = new Map();
      for (const el of controls) {
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const allowsXScroll = cs.overflowX === "auto" || cs.overflowX === "scroll";
        if (!allowsXScroll && el.scrollWidth > Math.ceil(rect.width) + 2) {
          issues.push({
            kind: "control-bleed",
            surface,
            vw,
            detail: describe(el) + " scrollWidth=" + el.scrollWidth + " > width=" + Math.ceil(rect.width),
          });
        }

        // Check in-flow element descendants (svg, img, span, div)
        for (const child of el.querySelectorAll("svg, img, span, div")) {
          if (!isVisible(child)) continue;
          if (hasPositionedAncestorInside(child, el)) continue;
          const cr = child.getBoundingClientRect();
          if (cr.width <= 2 || cr.height <= 2) continue;
          if (
            cr.left < rect.left - TOL ||
            cr.right > rect.right + TOL ||
            cr.top < rect.top - TOL ||
            cr.bottom > rect.bottom + TOL
          ) {
            issues.push({
              kind: "control-bleed",
              surface,
              vw,
              detail:
                describe(el) +
                " child " +
                describe(child) +
                " [" + cr.left.toFixed(1) + "," + cr.right.toFixed(1) + "," + cr.top.toFixed(1) + "," + cr.bottom.toFixed(1) + "]" +
                " outside [" + rect.left.toFixed(1) + "," + rect.right.toFixed(1) + "," + rect.top.toFixed(1) + "," + rect.bottom.toFixed(1) + "]",
            });
          }
        }

        // Check in-flow text nodes via Range
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let tn;
        while ((tn = walker.nextNode())) {
          if (!tn.textContent || !tn.textContent.trim()) continue;
          const parent = tn.parentElement;
          if (!parent || !isVisible(parent)) continue;
          if (hasPositionedAncestorInside(tn, el)) continue;
          if (hasEllipsisClip(parent, el) && !primaryControls.has(el)) continue;
          if (hasEllipsisClip(parent, el) && !isDesktop) continue;
          const range = document.createRange();
          range.selectNodeContents(tn);
          const tr = range.getBoundingClientRect();
          if (tr.width <= 0.5 || tr.height <= 0.5) continue;
          if (
            tr.left < rect.left - TOL ||
            tr.right > rect.right + TOL ||
            tr.top < rect.top - TOL ||
            tr.bottom > rect.bottom + TOL
          ) {
            issues.push({
              kind: "control-bleed",
              surface,
              vw,
              detail:
                describe(el) +
                ' text "' + tn.textContent.trim().slice(0, 24) + '"' +
                " [" + tr.left.toFixed(1) + "," + tr.right.toFixed(1) + ",t=" + tr.top.toFixed(1) + ",b=" + tr.bottom.toFixed(1) + "]" +
                " outside [" + rect.left.toFixed(1) + "," + rect.right.toFixed(1) + ",t=" + rect.top.toFixed(1) + ",b=" + rect.bottom.toFixed(1) + "]",
            });
          }
        }

        // Zero text truncation on primary pill/tab/nav bars at desktop widths
        if (isDesktop && primaryControls.has(el)) {
          for (const sp of el.querySelectorAll("span")) {
            if (!isVisible(sp)) continue;
            if (!sp.textContent || !sp.textContent.trim()) continue;
            if (hasPositionedAncestorInside(sp, el)) continue;
            if (sp.scrollWidth > sp.clientWidth + 1 && sp.clientWidth > 0) {
              issues.push({
                kind: "control-truncated",
                surface,
                vw,
                detail: describe(el) + " span scrollWidth=" + sp.scrollWidth + " > clientWidth=" + sp.clientWidth,
              });
            }
          }
        }

        // Check inline control icon-text vertical alignment (catches chevrons wrapping beneath labels)
        if (rect.height <= 36 && !cs.flexDirection.startsWith("column")) {
          const textWalker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let firstTextRect = null;
          let firstTextNode;
          while ((firstTextNode = textWalker.nextNode())) {
            if (!firstTextNode.textContent || !firstTextNode.textContent.trim()) continue;
            const tp = firstTextNode.parentElement;
            if (!tp || !isVisible(tp)) continue;
            if (hasPositionedAncestorInside(firstTextNode, el)) continue;
            const r = document.createRange();
            r.selectNodeContents(firstTextNode);
            const rr = r.getBoundingClientRect();
            if (rr.width > 0.5 && rr.height > 0.5) {
              firstTextRect = rr;
              break;
            }
          }
          if (firstTextRect) {
            const textCenterY = (firstTextRect.top + firstTextRect.bottom) / 2;
            for (const svg of el.querySelectorAll("svg")) {
              if (!isVisible(svg)) continue;
              if (hasPositionedAncestorInside(svg, el)) continue;
              const sr = svg.getBoundingClientRect();
              if (sr.width <= 2 || sr.height <= 2) continue;
              const svgCenterY = (sr.top + sr.bottom) / 2;
              if (Math.abs(svgCenterY - textCenterY) > 6) {
                issues.push({
                  kind: "inline-icon-wrap",
                  surface,
                  vw,
                  detail:
                    describe(el) +
                    " svg centerY=" + svgCenterY.toFixed(1) +
                    " vs text centerY=" + textCenterY.toFixed(1) +
                    " (delta=" + Math.abs(svgCenterY - textCenterY).toFixed(1) + "px)",
                });
              }
            }
          }
        }

        // Collect for sibling overlap check
        const pos = cs.position;
        if (pos !== "absolute" && pos !== "fixed" && el.parentElement) {
          const arr = byParent.get(el.parentElement) || [];
          arr.push({ el, rect });
          byParent.set(el.parentElement, arr);
        }
      }

      // 3. Sibling interactive overlap
      for (const [, list] of byParent.entries()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = list[i];
            const b = list[j];
            const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
            const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
            if (overlapX > TOL && overlapY > TOL) {
              issues.push({
                kind: "sibling-overlap",
                surface,
                vw,
                detail: describe(a.el) + " overlaps " + describe(b.el) + " by " + overlapX.toFixed(1) + "x" + overlapY.toFixed(1) + "px",
              });
            }
          }
        }
      }

      // 4. Multi-column CSS grid orphan crush
      if (isDesktop) {
        for (const group of document.querySelectorAll('[role="group"], [role="tablist"]')) {
          if (!isVisible(group)) continue;
          const btnCount = [...group.querySelectorAll('button, [role="tab"]')].filter(isVisible).length;
          if (btnCount < 3) continue;
          const parent = group.parentElement;
          if (!parent) continue;
          const pcs = getComputedStyle(parent);
          if (!pcs.display.includes("grid")) continue;
          const trackStr = pcs.gridTemplateColumns.trim();
          const tracks = trackStr && trackStr !== "none" ? trackStr.split(/\\s+/).length : 0;
          if (tracks < 2) continue;
          const gr = group.getBoundingClientRect();
          const pr = parent.getBoundingClientRect();
          if (pr.width <= 0 || gr.width >= pr.width * 0.55) continue;
          const hasRowNeighbor = [...parent.children].some((sib) => {
            if (sib === group || !isVisible(sib)) return false;
            const sr = sib.getBoundingClientRect();
            const sameRow = Math.min(sr.bottom, gr.bottom) - Math.max(sr.top, gr.top) > 4;
            return sameRow && (sr.left >= gr.right - 2 || sr.right <= gr.left + 2);
          });
          if (!hasRowNeighbor) {
            issues.push({
              kind: "grid-column-crush",
              surface,
              vw,
              detail:
                describe(group) +
                " width=" + gr.width.toFixed(1) + "px inside " + tracks + "-col grid width=" + pr.width.toFixed(1) + "px with no row neighbor",
            });
          }
        }
      }

      // 4b. Single-cell .lindo-tab-label misuse & home sort tab baseline alignment
      for (const tabLabel of document.querySelectorAll(".lindo-tab-label")) {
        if (!isVisible(tabLabel)) continue;
        if (tabLabel.children.length > 1) {
          issues.push({
            kind: "tab-label-misuse",
            surface,
            vw,
            detail: describe(tabLabel) + " has " + tabLabel.children.length + " children inside 1-cell inline-grid .lindo-tab-label",
          });
        }
      }
      const sortTabs = [...document.querySelectorAll('[data-testid="home-sort-row"] [data-testid^="feed-sort-tab-"]')]
        .filter(isVisible);
      if (sortTabs.length >= 2) {
        const centers = sortTabs.map((tab) => {
          const inner = tab.querySelector(".lindo-tab-label");
          const r = (inner && isVisible(inner) ? inner : tab).getBoundingClientRect();
          return { tab, centerY: (r.top + r.bottom) / 2 };
        });
        const minY = Math.min(...centers.map((c) => c.centerY));
        const maxY = Math.max(...centers.map((c) => c.centerY));
        if (maxY - minY > 2) {
          issues.push({
            kind: "tab-baseline-misaligned",
            surface,
            vw,
            detail:
              "home-sort-row tab label centers span " +
              (maxY - minY).toFixed(1) +
              "px (" +
              centers.map((c) => c.tab.getAttribute("data-testid") + "=" + c.centerY.toFixed(1)).join(", ") +
              ")",
          });
        }
      }

      // 5. Profile-specific semantic invariants
      if (opts.checkProfile) {
        if (document.body.innerText.includes("Connect 保级与成长")) {
          issues.push({
            kind: "duplicate-connect-entry",
            surface,
            vw,
            detail: 'Profile page still renders duplicate "Connect 保级与成长" text',
          });
        }
        const assetGroup = document.querySelector('[role="group"][aria-label="社区资产入口"]');
        const profileContainer = document.querySelector('[data-profile-container="1"]');
        if (!assetGroup || !profileContainer) {
          issues.push({
            kind: "profile-missing-group",
            surface,
            vw,
            detail: "Missing 社区资产入口 or data-profile-container",
          });
        } else {
          const ar = assetGroup.getBoundingClientRect();
          const cr = profileContainer.getBoundingClientRect();
          const expectedMin = cr.width - 44;
          if (ar.width < expectedMin) {
            issues.push({
              kind: "grid-column-crush",
              surface,
              vw,
              detail: "社区资产入口 width=" + ar.width.toFixed(1) + "px < expected min=" + expectedMin.toFixed(1) + "px (container=" + cr.width.toFixed(1) + "px)",
            });
          }
        }
        if (opts.expectConnectLabel) {
          const btn = document.querySelector('[data-testid="profile-asset-connect"]');
          const actual = btn ? btn.textContent.trim() : "<missing>";
          if (actual !== opts.expectConnectLabel) {
            issues.push({
              kind: "profile-connect-label",
              surface,
              vw,
              detail: "Expected profile-asset-connect label=" + JSON.stringify(opts.expectConnectLabel) + ", got=" + JSON.stringify(actual),
            });
          }
        }
      }

      return issues;
    })()`
  );
  return violations;
}

async function runAuditStep(send, surfaceLabel, width, height, opts = {}) {
  const issues = await auditCurrentSurface(send, surfaceLabel, opts);
  if (issues.length > 0) {
    const safeName = `FAIL-${surfaceLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}-${width}.png`;
    await savePng(send, safeName);
    console.error(`[ui-layout] FAIL ${surfaceLabel} @ ${width}x${height} (${issues.length} issue(s)):`);
    for (const iss of issues) {
      console.error(`  - [${iss.kind}] ${iss.detail}`);
    }
    return issues;
  }
  console.log(`[ui-layout] PASS ${surfaceLabel} @ ${width}x${height}`);
  return [];
}

async function openProfileFresh(send, port, trustLevel, width, height) {
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });
  await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "home feed loaded");
  await evalJs(send, `localStorage.setItem("__lindo_mock_trust_level", ${JSON.stringify(String(trustLevel))})`);
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });
  await setViewport(send, width, height);
  await waitForSelector(send, `document.querySelector('aside')`, "aside nav");
  await clickNav(send, "我的");
  await waitForSelector(send, `document.querySelector('[data-testid="profile-asset-connect"]')`, "profile quick assets");
  await sleep(200);
}

async function runSurfaceMatrix(send, port) {
  const allIssues = [];
  const viewports = [
    [1280, 820],
    [900, 780],
    [420, 780],
  ];

  await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });
  await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "topic #711 card");

  for (const [w, h] of viewports) {
    await setViewport(send, w, h);

    // 1. 首页 + 动态 sort dropdown
    await clickNav(send, "首页");
    await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "home feed");
    allIssues.push(...(await runAuditStep(send, "home", w, h)));
    await evalJs(
      send,
      `(() => {
        const tab = [...document.querySelectorAll('button, [role="tab"]')]
          .find(el => el.getClientRects().length > 0 && el.textContent.trim().startsWith("动态"));
        if (tab) tab.click();
      })()`
    );
    await sleep(160);
    allIssues.push(...(await runAuditStep(send, "home-dropdown", w, h)));
    await evalJs(send, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(120);
    const clickedNewTab = await evalJs(
      send,
      `(() => {
        const tab = document.querySelector('[data-testid="feed-sort-tab-new"]');
        if (!tab || tab.getClientRects().length === 0) return false;
        tab.click();
        return true;
      })()`
    );
    if (clickedNewTab) {
      await sleep(160);
      allIssues.push(...(await runAuditStep(send, "home-sort-new", w, h)));
      await evalJs(
        send,
        `(() => {
          const tab = document.querySelector('[data-testid="feed-sort-tab-latest"]');
          if (tab) tab.click();
        })()`
      );
      await sleep(120);
    }

    // 2. 发现
    await clickNav(send, "发现");
    await waitForSelector(send, `document.querySelector('[data-discover-section="categories"]')`, "discover view");
    allIssues.push(...(await runAuditStep(send, "discover", w, h)));

    // 3. 消息 (通知 & 私信)
    await clickNav(send, "消息");
    await sleep(200);
    allIssues.push(...(await runAuditStep(send, "messages-notifications", w, h)));
    await evalJs(
      send,
      `(() => {
        const btn = [...document.querySelectorAll('button, [role="tab"]')]
          .find(el => el.getClientRects().length > 0 && el.textContent.trim() === "私信");
        if (btn) btn.click();
      })()`
    );
    await sleep(200);
    allIssues.push(...(await runAuditStep(send, "messages-pm", w, h)));

    // 4. 搜索 modal
    await clickNav(send, "搜索");
    await waitForSelector(send, `document.querySelector('[role="dialog"][aria-label="全站搜索"]')`, "search dialog");
    allIssues.push(...(await runAuditStep(send, "search-modal", w, h)));
    await evalJs(
      send,
      `(() => {
        const btn = document.querySelector('[role="dialog"][aria-label="全站搜索"] button[aria-label="关闭"], [role="dialog"][aria-label="全站搜索"] button[title="关闭"]');
        if (btn) btn.click();
        else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      })()`
    );
    await sleep(150);

    // 5. 我的 (Lv.3)
    await clickNav(send, "我的");
    await waitForSelector(send, `document.querySelector('[data-testid="profile-asset-connect"]')`, "profile quick assets");
    allIssues.push(
      ...(await runAuditStep(send, "profile-lv3", w, h, {
        checkProfile: true,
        expectConnectLabel: "Connect",
      }))
    );
    if (w === 1280 && allIssues.length === 0) {
      await savePng(send, "desktop-profile-layout-verified.png");
    }

    // 6. 阅读器 + 回复编辑器
    await clickNav(send, "首页");
    await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "topic #711");
    await evalJs(send, `document.querySelector('[data-topic-id="711"]').click()`);
    await waitForSelector(
      send,
      `document.body.innerText.includes("使用真实 Chromium 计算布局几何")`,
      "reader content"
    );
    await sleep(180);
    allIssues.push(...(await runAuditStep(send, "reader", w, h)));
    await evalJs(
      send,
      `(() => {
        const btn =
          document.querySelector('button[title="回复话题"]') ||
          document.querySelector('button[aria-label="回复话题"]') ||
          [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "回复话题" || b.textContent.trim() === "回复");
        if (btn) btn.click();
      })()`
    );
    await waitForSelector(
      send,
      `document.querySelector('button[aria-label="上传图片"]')`,
      "composer modal"
    );
    await sleep(220);
    allIssues.push(...(await runAuditStep(send, "reader-composer", w, h)));
    await evalJs(
      send,
      `(() => {
        const btn = document.querySelector('[data-composer-sheet] button[aria-label="关闭"], [data-composer-sheet] button[title="关闭"]');
        if (btn) btn.click();
        else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      })()`
    );
    await sleep(180);
  }

  // Headless Chrome can start unfocused. Keep the window focused for keyboard trap checks.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await setViewport(send, 1280, 820);
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html?enhanced` });
  await waitForSelector(send, `document.querySelector('[data-topic-id="711"]')`, "enhanced home feed");
  await evalJs(send, `document.querySelector('[data-topic-id="711"]').click()`);
  const reader = 'document.querySelector("[data-enhanced-reading-dialog]")';
  const toolbar = `${reader}?.querySelector('[role="toolbar"]')`;
  const first = `${toolbar}?.querySelector('[aria-label="正文目录"]')`;
  const last = `${reader}?.querySelector('footer [aria-label="打开原贴"]')`;
  await waitForSelector(send, `${first} && ${last}`, "enhanced reader header and footer");
  await evalJs(send, `${last}.focus()`);
  await pressKey(send, "Tab");
  await waitForSelector(send, `document.activeElement === ${first}`, "Tab wraps from footer to header");
  await pressKey(send, "Tab", { shift: true });
  await waitForSelector(send, `document.activeElement === ${last}`, "Shift+Tab wraps from header to footer");
  console.log("[ui-layout] PASS enhanced reader keyboard focus loop");

  // A real mouse press runs the browser's default focus action after pointerdown.
  await evalJs(send, `${first}.click()`);
  const outlineClose = `${reader}.querySelector('[aria-label="关闭正文目录"]')`;
  await waitForSelector(send, `document.activeElement === ${outlineClose}`, "focus inside the outline");
  const point = await evalJs(send, `(() => {
    const r = ${reader}.querySelector('[data-enhanced-cooked-floor="1"]').getBoundingClientRect();
    return { x: r.left + 12, y: r.top + 12 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
  await waitForSelector(send, `!${outlineClose} && document.activeElement === ${first}`, "outside click returns focus to outline trigger");

  // Exercise the largest enhanced toolbar (TOC + summary + Aa) across wide, 640-760px mid, and 420px narrow viewports.
  const more = `${reader}.querySelector('[data-testid="enhanced-reader-more-toolbar"]')`;
  const openMore = async () => {
    await evalJs(send, `${toolbar}.querySelector('[aria-label="更多操作"]').click()`);
    await waitForSelector(send, `${more}?.innerText.includes("浏览器打开")`, "enhanced link actions");
  };
  const nonImmersiveTitlePx = await evalJs(send, `parseFloat(getComputedStyle(${reader}.querySelector('header h2')).fontSize)`);
  await evalJs(send, `${toolbar}.querySelector('[aria-label="沉浸阅读"]').click()`);
  const immersiveTitlePx = await evalJs(send, `parseFloat(getComputedStyle(${reader}.querySelector('header h2')).fontSize)`);
  if (Math.abs(immersiveTitlePx - nonImmersiveTitlePx) > 0.5) {
    throw new Error(`Immersive mode unexpectedly enlarged fixed modal header h2 (${nonImmersiveTitlePx}px -> ${immersiveTitlePx}px)`);
  }
  for (const [w, h] of [...viewports, [680, 780]]) {
    await setViewport(send, w, h);
    await openMore();
    const isCompactToolbar = w < 800;
    const secondary = isCompactToolbar ? more : toolbar;
    const problem = await evalJs(send, `(() => {
      const bar = ${toolbar};
      const secondary = ${secondary};
      const close = ${reader}.querySelector('[aria-label="关闭增强阅读"]');
      const title = ${reader}.querySelector('header h2');
      const bounds = bar.getBoundingClientRect();
      if (!close || bar.scrollWidth > bar.clientWidth + 1 || bounds.left < 0 || bounds.right > close.getBoundingClientRect().left) {
        return "toolbar clipped";
      }
      if (title.getBoundingClientRect().width < 180) {
        return "header title squeezed: " + Math.round(title.getBoundingClientRect().width) + "px";
      }
      const primary = ["帖内查找", "收藏主帖", "更多操作"];
      const extra = ["正文目录", "沉浸阅读", "沉浸阅读排版设置", "AI 话题总结", "刷新当前话题", "固定帖子到侧边栏"];
      const visible = area => [...area.querySelectorAll('button')].filter(b => b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
      const topButtons = visible(bar);
      if (secondary !== bar && topButtons.length !== primary.length) return "unexpected primary actions: " + topButtons.map(b => b.ariaLabel);
      for (const [area, labels] of [[bar, primary], [secondary, extra], [${reader}, ["关闭增强阅读"]]]) {
        const buttons = visible(area);
        for (const label of labels) {
          const button = buttons.find(b => b.ariaLabel === label);
          if (!button) return "missing action: " + label;
          const r = button.getBoundingClientRect();
          if (r.left < 0 || r.right > innerWidth || !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
            return "unreachable action: " + label;
          }
        }
      }
      return null;
    })()`);
    if (problem) {
      await savePng(send, `FAIL-enhanced-toolbar-${w}.png`);
      throw new Error(`Enhanced toolbar at ${w}x${h}: ${problem}`);
    }
    allIssues.push(...(await runAuditStep(send, "enhanced-toolbar", w, h)));
    if (w === 1280 || w === 420) await savePng(send, `desktop-enhanced-toolbar-${w}.png`);
    await evalJs(send, `${secondary}.querySelector('[aria-label="沉浸阅读排版设置"]').click()`);
    await waitForSelector(send, `document.querySelector('[data-testid="immersive-typography-popover"]')`, "typography");
    const inside = await evalJs(send, `(() => {
      const r = document.querySelector('[data-testid="immersive-typography-popover"]').getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })()`);
    if (!inside) throw new Error(`Enhanced typography clipped at ${w}x${h}`);
    await evalJs(send, `document.querySelector('[aria-label="关闭排版设置"]').click()`);
    const findButton = `${toolbar}.querySelector('[aria-label="帖内查找"]')`;
    const findInput = `${reader}.querySelector('input[aria-label="在当前话题内查找"]')`;
    await evalJs(send, `${findButton}.click()`);
    await waitForSelector(send, `document.activeElement === ${findInput}`, "enhanced find input focused");
    allIssues.push(...(await runAuditStep(send, "enhanced-find", w, h)));
    await pressKey(send, "Escape");
    await waitForSelector(send, `!${findInput} && document.activeElement === ${findButton}`, "Escape returns focus to Find");
  }

  // Check short-window (420x560) TOC & AI Summary popovers sit flush below header and never clip at bottom.
  await openMore();
  await evalJs(send, `${more}.querySelector('[aria-label="沉浸阅读"]').click()`);
  await waitForSelector(send, `!${more} && ${reader}.dataset.immersiveReader === "false"`, "exit immersive mode from More");
  await setViewport(send, 420, 560);
  for (const [label, popoverAttr] of [["正文目录", "toc"], ["AI 话题总结", "summary"]]) {
    await openMore();
    await evalJs(send, `${more}.querySelector('[aria-label="${label}"]').click()`);
    const popSel = `${reader}.querySelector('[data-reader-popover="${popoverAttr}"]')`;
    await waitForSelector(send, `Boolean(${popSel})`, `${label} popover at 420x560`);
    const popProblem = await evalJs(send, `(() => {
      const modalRect = ${reader}.getBoundingClientRect();
      const headerRect = ${reader}.querySelector('header').getBoundingClientRect();
      const footerRect = ${reader}.querySelector('footer').getBoundingClientRect();
      const r = ${popSel}.getBoundingClientRect();
      if (r.top < headerRect.bottom - 1 || r.top > headerRect.bottom + 20) {
        return "detached from header: top=" + Math.round(r.top) + " headerBottom=" + Math.round(headerRect.bottom);
      }
      if (r.bottom > footerRect.top + 1 || r.bottom > modalRect.bottom - 4 || r.left < 0 || r.right > innerWidth) {
        return "clipped in short modal: bottom=" + Math.round(r.bottom) + " footerTop=" + Math.round(footerRect.top);
      }
      return null;
    })()`);
    if (popProblem) throw new Error(`${label} popover geometry failed at 420x560: ${popProblem}`);
    await pressKey(send, "Escape");
    await waitForSelector(send, `!${popSel}`, `${label} closed via Escape`);
  }

  // Check the smaller non-immersive title, including a short window with the wide layout.
  const info = `${reader}.querySelector('.lindo-enhanced-info')`;
  const toggle = `${reader}.querySelector('.lindo-enhanced-info-toggle')`;
  const scroll = `${reader}.querySelector('[data-enhanced-reading-scroll]')`;
  for (const [w, h, compact] of [[900, 780, false], [900, 600, true], [680, 780, true], [420, 780, true], [420, 560, true]]) {
    await setViewport(send, w, h);
    const visible = await evalJs(send, `[${info}.offsetHeight > 0, ${toggle}.offsetHeight > 0]`);
    if (visible[0] === compact || visible[1] !== compact) throw new Error(`Unexpected topic header at ${w}x${h}`);
    if (!compact) continue;
    const titleFits = await evalJs(send, `(() => {
      const title = ${reader}.querySelector('header h2');
      const style = getComputedStyle(title);
      return title.clientWidth > 180 && title.scrollWidth > title.clientWidth &&
        Math.abs(title.clientHeight - parseFloat(style.lineHeight)) < 1 &&
        style.overflowX === "hidden" && style.textOverflow === "ellipsis" && title.title === title.textContent;
    })()`);
    if (!titleFits) throw new Error(`Expected a single ellipsized title with full hover text at ${w}x${h}`);
    const before = await evalJs(send, `${scroll}.clientHeight`);
    await evalJs(send, `${toggle}.click()`);
    await waitForSelector(send, `${info}.offsetHeight && ${info}.innerText.includes('楼主 @') && ${info}.innerText.includes('#')`, "expanded topic metadata");
    const saved = before - await evalJs(send, `${scroll}.clientHeight`);
    if (saved <= 0) throw new Error("Collapsing the topic header did not free reading space");
    console.log(`[ui-layout] PASS compact header @ ${w}x${h} (+${saved}px)`);
    await evalJs(send, `${toggle}.click()`);
    await waitForSelector(send, `!${info}.offsetHeight`, "collapsed topic metadata");
  }
  await savePng(send, "desktop-enhanced-compact.png");

  // Return from both a topic and a floor link to the same paragraph of a long first post.
  for (const [path, back] of [["712", "返回上一话题"], ["711/2", "返回上一位置"]]) {
    await evalJs(send, `${scroll}.scrollTop = 100`);
    await waitForSelector(send, `${scroll}.scrollTop === 100`, "source paragraph");
    await evalJs(send, `${reader}.querySelector('a[href$="/t/${path}"]').click()`);
    const button = `${reader}.querySelector('[aria-label="${back}"]')`;
    await waitForSelector(send, `(() => {
      const back = ${button};
      if (!back) return false;
      const r = back.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && back.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`, back);
    if (path === "712") {
      await waitForSelector(send, `${reader}.innerText.includes('已打开目标话题')`, "linked topic");
      await savePng(send, "desktop-enhanced-back.png");
    } else await waitForSelector(send, `${scroll}.scrollTop > 150`, "linked floor");
    await evalJs(send, `${button}.click()`);
    await waitForSelector(send, `!${button} && Math.abs(${scroll}.scrollTop - 100) < 2`, "return to source paragraph");
  }
  console.log("[ui-layout] PASS enhanced link history and short-window popover geometry");

  // Dedicated Lv.1 profile check across 1280 & 420 to prove "Connect 进度" never overflows
  await openProfileFresh(send, port, 1, 1280, 820);
  allIssues.push(
    ...(await runAuditStep(send, "profile-lv1", 1280, 820, {
      checkProfile: true,
      expectConnectLabel: "Connect 进度",
    }))
  );
  await setViewport(send, 420, 780);
  allIssues.push(
    ...(await runAuditStep(send, "profile-lv1", 420, 780, {
      checkProfile: true,
      expectConnectLabel: "Connect 进度",
    }))
  );

  return allIssues;
}

async function runSelfTest(send, port) {
  console.log("[ui-layout] running --self-test synthetic regression checks...");
  await openProfileFresh(send, port, 3, 1280, 820);
  const baseline = await auditCurrentSurface(send, "self-test-baseline", {
    checkProfile: true,
    expectConnectLabel: "Connect",
  });
  if (baseline.length > 0) {
    throw new Error(`self-test baseline failed with ${baseline.length} issue(s): ${JSON.stringify(baseline)}`);
  }

  // Simulate Ubuntu's narrower font metrics where Column-2 快捷入口 is < 55% of the 2-col grid width
  // while [Avatar + kingkare] sits in Column 1 to its left.
  await evalJs(
    send,
    `(() => {
      const shortcuts = document.querySelector('[role="group"][aria-label="快捷入口"]');
      if (shortcuts) {
        shortcuts.dataset.__prevWidth = shortcuts.style.width || "";
        shortcuts.dataset.__prevMaxWidth = shortcuts.style.maxWidth || "";
        shortcuts.style.width = "385px";
        shortcuts.style.maxWidth = "385px";
      }
    })()`
  );
  await evalJs(send, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  const narrowCol2 = await auditCurrentSurface(send, "self-test-narrow-col2", {
    checkProfile: false,
  });
  await evalJs(
    send,
    `(() => {
      const shortcuts = document.querySelector('[role="group"][aria-label="快捷入口"]');
      if (shortcuts) {
        shortcuts.style.width = shortcuts.dataset.__prevWidth || "";
        shortcuts.style.maxWidth = shortcuts.dataset.__prevMaxWidth || "";
        delete shortcuts.dataset.__prevWidth;
        delete shortcuts.dataset.__prevMaxWidth;
      }
    })()`
  );
  await evalJs(send, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  if (narrowCol2.length > 0) {
    throw new Error(
      `self-test narrow col2 failed with ${narrowCol2.length} issue(s): ${JSON.stringify(narrowCol2)}`
    );
  }

  // Inject the 3 exact regressions: (1) 2-col grid crush + overflow:visible Credit bleed,
  // (2) sibling overlap of 8px, (3) duplicate "Connect 保级与成长" text row.
  await evalJs(
    send,
    `(() => {
      const assetGroup = document.querySelector('[role="group"][aria-label="社区资产入口"]');
      const headerGrid = assetGroup.previousElementSibling;
      assetGroup.className = "grid grid-cols-3 gap-2";
      headerGrid.appendChild(assetGroup);
      for (const btn of assetGroup.querySelectorAll("button")) {
        btn.style.overflow = "visible";
        btn.classList.remove("min-w-0", "overflow-hidden");
        const sp = btn.querySelector("span:last-child");
        if (sp) {
          sp.classList.remove("min-w-0", "truncate");
          sp.style.overflow = "visible";
        }
      }
      const cdk = assetGroup.querySelector('[data-testid="profile-asset-cdk"]');
      if (cdk) cdk.style.marginLeft = "-12px";

      const dup = document.createElement("div");
      dup.id = "__selftest_dup_connect";
      dup.textContent = "Connect 保级与成长";
      document.querySelector('[data-profile-container="1"]').appendChild(dup);

      const badTabBtn = document.createElement("button");
      badTabBtn.id = "__selftest_bad_tab";
      badTabBtn.type = "button";
      badTabBtn.style.cssText = "height:32px;display:inline-flex;align-items:center;justify-content:center;position:relative;";
      badTabBtn.innerHTML = '<span class="lindo-tab-label" data-label="新帖"><span>新帖</span><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"/></svg></span>';
      document.querySelector('[data-profile-container="1"]').appendChild(badTabBtn);
    })()`
  );
  await evalJs(send, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");

  const rule4Only = await auditCurrentSurface(send, "self-test-rule4", {
    checkProfile: false,
  });
  if (!rule4Only.some((i) => i.kind === "grid-column-crush")) {
    throw new Error(
      `self-test rule4 FAILED: expected grid-column-crush without checkProfile; got ${JSON.stringify(rule4Only)}`
    );
  }

  const injected = await auditCurrentSurface(send, "self-test-injected", {
    checkProfile: true,
    expectConnectLabel: "Connect",
  });
  await evalJs(
    send,
    `(() => {
      document.getElementById("__selftest_bad_tab")?.remove();
      document.getElementById("__selftest_dup_connect")?.remove();
    })()`
  );
  const kinds = new Set(injected.map((i) => i.kind));
  const required = ["grid-column-crush", "control-bleed", "sibling-overlap", "duplicate-connect-entry", "tab-label-misuse", "inline-icon-wrap"];
  const missed = required.filter((k) => !kinds.has(k));
  if (missed.length > 0) {
    throw new Error(
      `self-test FAILED: missed violation kinds ${JSON.stringify(missed)}; got ${JSON.stringify(injected)}`
    );
  }
  console.log(`[ui-layout] self-test PASS: caught all synthetic regressions (${[...kinds].join(", ")})`);
}

async function main() {
  if (SHOULD_BUILD) {
    buildDesktopDist();
  }
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error("desktop-tauri/dist/index.html missing. Run with --build or build desktop-tauri first.");
  }
  if (fs.existsSync(OUT_DIR)) {
    for (const name of fs.readdirSync(OUT_DIR)) {
      if (name.startsWith("FAIL-") && name.endsWith(".png")) {
        try { fs.rmSync(path.join(OUT_DIR, name), { force: true }); } catch {}
      }
    }
  }

  const chromeBin = findChromeBinary();
  console.log(`[ui-layout] using browser: ${chromeBin}`);
  const { server, port } = await startStaticServer();
  const { send, close } = await launchChromeCdp(chromeBin);

  try {
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Network.setBlockedURLs", { urls: ["https://*"] });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: TAURI_MOCK_INIT_SCRIPT });

    const issues = await runSurfaceMatrix(send, port);
    if (issues.length > 0) {
      throw new Error(`Desktop UI layout audit found ${issues.length} violation(s).`);
    }

    if (SELF_TEST) {
      await runSelfTest(send, port);
    }
    console.log("[ui-layout] ALL DESKTOP UI LAYOUT INVARIANTS PASSED");
  } finally {
    await close();
    server.close();
  }
}

main().catch((err) => {
  console.error("[ui-layout] FAILED:", err.message || err);
  process.exit(1);
});
