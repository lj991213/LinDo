/**
 * Programmable local Mock Discourse + Mock Cloudflare Edge server.
 *
 * Faithfully simulates:
 *  - IP-bound `cf_clearance` cookies (so split-tunnel dual-egress genuinely loops!)
 *  - Write-only 403 Cloudflare challenges (8h clearance expiry: GET 200, POST 403)
 *  - Carrier CGNAT burst 429 (`HTTP 429` + `cf-mitigated: challenge` HTML)
 *  - Genuine Discourse JSON 429 (`extras.wait_seconds`, must NOT trigger verify)
 *  - Transient `discourse-logged-out: true` weak header
 *  - `/challenge` 404 stale probe vs interactive Turnstile HTML page with real
 *    `about:srcdoc`, `blob:https://`, and sandboxed `blob:null/` iframes
 *  - Live topic replies injection (`/__chaos__/inject-reply`)
 *  - Full request telemetry (`/__chaos__/metrics`) for strict matrix assertions
 */

import http from "node:http";
import crypto from "node:crypto";

const CF_CHALLENGE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Just a moment...</title></head>
<body id="challenge-running">
  <div class="cf-turnstile" data-sitekey="0x4AAAAAAAChaosFixture"></div>
  <p>Checking if the site connection is secure...</p>
</body>
</html>`;

const TURNSTILE_SUBFRAME_HTML = [
  "<!doctype html>",
  '<html lang="en">',
  '<head><meta charset="utf-8"><title>Just a moment...</title></head>',
  "<body>",
  '  <div id="turnstile-status">verifying</div>',
  '  <div class="cf-turnstile" data-sitekey="0x4AAAAAAAChaosFixture"></div>',
  "  <script>",
  "    window.__turnstileResults = { srcdoc: false, blankHash: false, dataUrl: false, cleartextBlocked: true };",
  '    window.addEventListener("message", function (ev) {',
  '      if (!ev || !ev.data || typeof ev.data !== "object") return;',
  '      if (ev.data.kind === "srcdoc-ok") window.__turnstileResults.srcdoc = true;',
  '      if (ev.data.kind === "blank-hash-ok") window.__turnstileResults.blankHash = true;',
  '      if (ev.data.kind === "data-ok") window.__turnstileResults.dataUrl = true;',
  '      if (ev.data.kind === "cleartext-loaded") window.__turnstileResults.cleartextBlocked = false;',
  "      var r = window.__turnstileResults;",
  "      if (r.srcdoc && r.blankHash && r.dataUrl) {",
  '        document.getElementById("turnstile-status").textContent = "passed";',
  "      }",
  "    });",
  '    var END_SCRIPT = "</scr" + "ipt>";',
  "    // 1. about:srcdoc iframe (standard Turnstile widget frame)",
  '    var f1 = document.createElement("iframe");',
  '    f1.srcdoc = "<!doctype html><body><script>parent.postMessage({kind:\'srcdoc-ok\'},\'*\');" + END_SCRIPT;',
  "    document.body.appendChild(f1);",
  "    // 2. about:blank#turnstile subframe (Turnstile hidden sandbox frame)",
  '    var f2 = document.createElement("iframe");',
  '    f2.src = "about:blank#turnstile";',
  '    f2.onload = function () {',
  '      try {',
  '        var href = String((f2.contentWindow && f2.contentWindow.location && f2.contentWindow.location.href) || "");',
  '        if (href.indexOf("#turnstile") >= 0 || href.toLowerCase().indexOf("%23turnstile") >= 0) {',
  '          f2.contentWindow.eval("parent.postMessage({kind:\'blank-hash-ok\'},\'*\')");',
  '        }',
  '      } catch (e) {}',
  "    };",
  "    document.body.appendChild(f2);",
  "    // 3. data:text/html subframe",
  '    var f3 = document.createElement("iframe");',
  '    f3.src = "data:text/html;charset=utf-8," + encodeURIComponent("<!doctype html><body><script>parent.postMessage({kind:\'data-ok\'},\'*\');" + END_SCRIPT);',
  "    document.body.appendChild(f3);",
  "    // 4. Cleartext http:// subframe (MUST be blocked by WKNavigationDelegate)",
  '    var f4 = document.createElement("iframe");',
  '    f4.src = "http://insecure.example.invalid/should-block";',
  "    document.body.appendChild(f4);",
  "  </script>",
  "</body>",
  "</html>",
].join("\n");

export function createDefaultState() {
  return {
    mode: "clean", // clean | write-403 | chat-403 | burst-429 | discourse-429 | stale-404 | logged-out-weak
    cgnatBurstLimit: 0,
    cgnatWindowMs: 10_000,
    latencyMs: 0,
    defaultEgressIp: "198.51.100.1",
    requireClearanceIpMatch: true,
    /** Map<token, { egressIp: string, writeAuthorized: boolean, issuedAt: number }> */
    clearances: new Map(),
    /** Active token issued on last /challenge pass */
    latestClearanceToken: "seed-valid-clearance",
    /** Write-only 403 consumes once (or stays failing until verify grants writeAuthorized) */
    writeChallengesRemaining: 0,
    chatReadChallengesRemaining: 0,
    chatSendChallengesRemaining: 0,
    cf429Remaining: 0,
    cf429RetryAfterSec: 0,
    discourse429Remaining: 0,
    discourse429WaitSec: 12,
    discourse429ResetSec: null,
    loggedOutHeaderRemaining: 0,
    stale404OnChallenge: false,
    extraReplies: [],
    requestTimestamps: [],
    requests: [],
    uploadCount: 0,
    postPublishCount: 0,
    chatSendCount: 0,
    verifyPasses: 0,
  };
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export async function startChaosEdgeServer(initialConfig = {}) {
  const state = createDefaultState();
  Object.assign(state, initialConfig);
  state.clearances.set("seed-valid-clearance", {
    egressIp: state.defaultEgressIp,
    writeAuthorized: true,
    issuedAt: Date.now(),
  });

  function buildTopicPosts(baseCount = 15) {
    const posts = [];
    for (let i = 1; i <= baseCount; i++) {
      posts.push({
        id: 1000 + i,
        topic_id: 711,
        post_number: i,
        username: i === 1 ? "SomerMax" : `linuxdo_user_${i}`,
        name: i === 1 ? "SomerMax" : `佬友 ${i}`,
        avatar_template: "/user_avatar/linux.do/somermax/{size}/1.png",
        trust_level: 2,
        cooked: i === 1
          ? "<p>测试主楼：模拟长帖阅读与实时新回复到达，确保阅读位置稳定不回弹。</p>"
          : `<p>第 #${i} 楼回复内容：用于验证滚动锚定、引用与实时增量更新。</p>`,
        created_at: new Date(Date.now() - (baseCount - i + 5) * 60_000).toISOString(),
        reply_count: 0,
        reads: 25,
        score: 10,
        yours: false,
        can_edit: false,
        can_delete: false,
        actions_summary: [{ id: 2, count: i % 3 }],
      });
    }
    for (const extra of state.extraReplies) {
      posts.push(extra);
    }
    return posts;
  }

  function recordRequest(entry) {
    state.requests.push({ ...entry, ts: Date.now() });
    if (state.requests.length > 500) state.requests.shift();
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "CF-Ray": `chaos-${crypto.randomBytes(4).toString("hex")}-LAX`,
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendCfChallenge(res, status = 403, extraHeaders = {}) {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "cf-mitigated": "challenge",
      "CF-Ray": `chaos-${crypto.randomBytes(4).toString("hex")}-LAX`,
      ...extraHeaders,
    });
    res.end(CF_CHALLENGE_HTML);
  }

  const server = http.createServer(async (req, res) => {
    if (initialConfig.closeConnections) res.setHeader("Connection", "close");
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();
    const egressIp = String(req.headers["x-chaos-egress-ip"] || state.defaultEgressIp);
    const fakeIp = String(req.headers["x-chaos-resolved-ip"] || "");
    const cookies = parseCookies(req.headers.cookie);

    // Control plane endpoints (bypass chaos latency/faults)
    if (pathname.startsWith("/__chaos__/")) {
      let bodyText = "";
      for await (const chunk of req) bodyText += chunk;
      const bodyJson = bodyText ? JSON.parse(bodyText) : {};

      if (pathname === "/__chaos__/reset" && method === "POST") {
        const fresh = createDefaultState();
        Object.assign(state, fresh, bodyJson);
        state.clearances = new Map();
        state.clearances.set("seed-valid-clearance", {
          egressIp: state.defaultEgressIp,
          writeAuthorized: state.writeChallengesRemaining === 0 && state.chatSendChallengesRemaining === 0,
          issuedAt: Date.now(),
        });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === "/__chaos__/config" && method === "POST") {
        Object.assign(state, bodyJson);
        return sendJson(res, 200, { ok: true, mode: state.mode });
      }

      if (pathname === "/__chaos__/inject-reply" && method === "POST") {
        const nextNum = 15 + state.extraReplies.length + 1;
        state.extraReplies.push({
          id: 1000 + nextNum,
          topic_id: 711,
          post_number: nextNum,
          username: "live_poster",
          name: "实时回复佬友",
          avatar_template: "/user_avatar/linux.do/live/{size}/1.png",
          trust_level: 3,
          cooked: `<p>实时到达的新回复 #${nextNum}</p>`,
          created_at: new Date().toISOString(),
          reply_count: 0,
          reads: 1,
          score: 1,
          yours: false,
          can_edit: false,
          can_delete: false,
          actions_summary: [],
        });
        return sendJson(res, 200, { ok: true, postNumber: nextNum });
      }

      if (pathname === "/__chaos__/metrics") {
        return sendJson(res, 200, {
          totalRequests: state.requests.length,
          uploadCount: state.uploadCount,
          postPublishCount: state.postPublishCount,
          chatSendCount: state.chatSendCount,
          verifyPasses: state.verifyPasses,
          remaining: {
            writeChallenges: state.writeChallengesRemaining,
            chatReadChallenges: state.chatReadChallengesRemaining,
            chatSendChallenges: state.chatSendChallengesRemaining,
            cf429: state.cf429Remaining,
            discourse429: state.discourse429Remaining,
          },
          requests: state.requests,
        });
      }
      return sendJson(res, 404, { error: "unknown chaos control endpoint" });
    }

    // Consume request body so sockets stay reusable
    let reqBody = "";
    for await (const chunk of req) reqBody += chunk;

    if (state.latencyMs > 0) await sleep(state.latencyMs);

    // Special Turnstile subframe test page (for real macOS WKWebView harness)
    if (pathname === "/__turnstile_subframes__") {
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "turnstile_fixture" });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(TURNSTILE_SUBFRAME_HTML);
      return;
    }

    // /challenge endpoint (interactive verify / stale 404 simulation)
    if (pathname === "/challenge") {
      if (state.stale404OnChallenge) {
        recordRequest({ method, pathname, status: 404, egressIp, fakeIp, kind: "stale_404" });
        res.writeHead(404, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("<html><body>404 Not Found</body></html>");
        return;
      }
      const token = `cf-${crypto.randomBytes(6).toString("hex")}`;
      state.clearances.set(token, {
        egressIp,
        writeAuthorized: true,
        issuedAt: Date.now(),
      });
      state.latestClearanceToken = token;
      state.verifyPasses += 1;
      // Passing challenge clears one-shot challenge gates on the verified egress IP
      state.cf429Remaining = 0;
      state.writeChallengesRemaining = 0;
      state.chatReadChallengesRemaining = 0;
      state.chatSendChallengesRemaining = 0;
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "verify_pass", token });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": `cf_clearance=${token}; Path=/; HttpOnly; SameSite=Lax`,
        "Cache-Control": "no-store",
      });
      res.end('<!doctype html><meta name="csrf-token" content="chaos-csrf"><body data-discourse-setup><main id="main-outlet">Verified</main></body>');
      return;
    }

    // Carrier CGNAT sliding-window burst limiter
    const now = Date.now();
    state.requestTimestamps = state.requestTimestamps.filter((t) => now - t < state.cgnatWindowMs);
    state.requestTimestamps.push(now);
    if (state.cgnatBurstLimit > 0 && state.requestTimestamps.length > state.cgnatBurstLimit) {
      recordRequest({ method, pathname, status: 429, egressIp, fakeIp, kind: "cgnat_429_challenge" });
      return sendCfChallenge(res, 429);
    }

    // IP-bound cf_clearance enforcement (reproduces real Cloudflare split-tunnel loop!)
    const activeToken = cookies.cf_clearance || state.latestClearanceToken;
    const clearance = activeToken ? state.clearances.get(activeToken) : null;
    if (state.requireClearanceIpMatch && clearance && clearance.egressIp !== egressIp) {
      recordRequest({
        method,
        pathname,
        status: 403,
        egressIp,
        expectedEgressIp: clearance.egressIp,
        fakeIp,
        kind: "dual_egress_ip_mismatch_403",
      });
      return sendCfChallenge(res, 403);
    }

    // Forced CF 429 challenge injection
    if (state.cf429Remaining > 0 && pathname !== "/session/current.json") {
      state.cf429Remaining -= 1;
      const headers = state.cf429RetryAfterSec > 0
        ? { "Retry-After": String(state.cf429RetryAfterSec) }
        : {};
      recordRequest({ method, pathname, status: 429, egressIp, fakeIp, kind: "cf_429_challenge" });
      return sendCfChallenge(res, 429, headers);
    }

    // Forced genuine Discourse JSON 429 injection (must NOT trigger verification!)
    if (state.discourse429Remaining > 0 && pathname !== "/session/current.json") {
      state.discourse429Remaining -= 1;
      recordRequest({ method, pathname, status: 429, egressIp, fakeIp, kind: "discourse_json_429" });
      return sendJson(
        res,
        429,
        {
          errors: ["您执行此操作的次数过多，请稍后再试。"],
          error_type: "rate_limit",
          extras: { wait_seconds: state.discourse429WaitSec },
        },
        state.discourse429ResetSec == null
          ? { "Retry-After": String(state.discourse429WaitSec) }
          : { "Retry-After": "0", "X-RateLimit-Reset": String(state.discourse429ResetSec) }
      );
    }

    const extraHeaders = {};
    if (state.loggedOutHeaderRemaining > 0 && pathname === "/latest.json") {
      state.loggedOutHeaderRemaining -= 1;
      extraHeaders["discourse-logged-out"] = "true";
    }

    // Discourse API routes
    if (pathname === "/session/current.json") {
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "session" });
      return sendJson(res, 200, {
        current_user: {
          id: 101,
          username: "chaos_tester",
          name: "Chaos Tester",
          trust_level: 3,
          unread_notifications: 0,
          unread_high_priority_notifications: 0,
        },
      });
    }

    if (pathname === "/site.json") {
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "site" });
      return sendJson(res, 200, {
        categories: [
          { id: 4, name: "开发调优", slug: "develop", color: "3AB54A", text_color: "FFFFFF" },
          { id: 11, name: "搞七捻三", slug: "gossip", color: "0088CC", text_color: "FFFFFF" },
        ],
        default_archetype: "regular",
      });
    }

    if (pathname === "/latest.json" || pathname === "/top.json") {
      const posts = buildTopicPosts(15);
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "feed", loggedOutWeak: Boolean(extraHeaders["discourse-logged-out"]) });
      return sendJson(
        res,
        200,
        {
          users: [{ id: 101, username: "SomerMax", name: "SomerMax", avatar_template: "/user_avatar/linux.do/somermax/{size}/1.png" }],
          topic_list: {
            topics: [
              {
                id: 711,
                title: "Chaos Lab 测试主题：验证阅读稳定与附件上传",
                slug: "chaos-lab-topic",
                posts_count: posts.length,
                highest_post_number: posts.at(-1).post_number,
                reply_count: posts.length - 1,
                views: 312,
                like_count: 14,
                category_id: 4,
                created_at: new Date(Date.now() - 3600_000).toISOString(),
                bumped_at: new Date().toISOString(),
                last_posted_at: new Date().toISOString(),
                posters: [{ extras: "latest", user_id: 101 }],
              },
            ],
          },
        },
        extraHeaders
      );
    }

    if (pathname.startsWith("/t/711") && pathname.endsWith(".json")) {
      const posts = buildTopicPosts(15);
      if (pathname.includes("/posts.json")) {
        recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "topic_posts" });
        return sendJson(res, 200, { post_stream: { posts: posts.slice(-Math.max(1, state.extraReplies.length)) } });
      }
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "topic_detail" });
      return sendJson(res, 200, {
        id: 711,
        title: "Chaos Lab 测试主题：验证阅读稳定与附件上传",
        slug: "chaos-lab-topic",
        posts_count: posts.length,
        highest_post_number: posts.at(-1).post_number,
        views: 312,
        like_count: 14,
        category_id: 4,
        details: {
          can_create_post: true,
          can_reply_as_new_topic: true,
          notification_level: 2,
          created_by: { id: 101, username: "SomerMax", name: "SomerMax" },
        },
        post_stream: {
          stream: posts.map((p) => p.id),
          posts,
        },
      });
    }

    if (pathname === "/uploads.json" && method === "POST") {
      state.uploadCount += 1;
      if (state.writeChallengesRemaining > 0) {
        state.writeChallengesRemaining -= 1;
        recordRequest({
          method,
          pathname,
          status: 403,
          egressIp,
          fakeIp,
          kind: "upload_403_challenge",
          accept: req.headers.accept || "",
          referer: req.headers.referer || "",
        });
        return sendCfChallenge(res, 403);
      }
      recordRequest({
        method,
        pathname,
        status: 200,
        egressIp,
        fakeIp,
        kind: "upload_ok",
        accept: req.headers.accept || "",
        referer: req.headers.referer || "",
      });
      return sendJson(res, 200, {
        id: 500 + state.uploadCount,
        url: "/uploads/default/original/1X/chaos-fixture.png",
        short_url: "upload://chaos-fixture.png",
        short_path: "/uploads/short-url/chaos-fixture.png",
        original_filename: "chaos-fixture.png",
        filesize: 128,
        width: 320,
        height: 180,
        extension: "png",
      });
    }

    if (pathname === "/posts.json" && method === "POST") {
      state.postPublishCount += 1;
      if (state.writeChallengesRemaining > 0) {
        state.writeChallengesRemaining -= 1;
        recordRequest({ method, pathname, status: 403, egressIp, fakeIp, kind: "post_403_challenge" });
        return sendCfChallenge(res, 403);
      }
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "post_ok" });
      return sendJson(res, 200, {
        id: 2000 + state.postPublishCount,
        topic_id: 711,
        post_number: 16 + state.extraReplies.length,
        username: "chaos_tester",
        cooked: "<p>发表成功</p>",
        created_at: new Date().toISOString(),
      });
    }

    if (pathname === "/chat/api/me/channels") {
      if (state.chatReadChallengesRemaining > 0) {
        state.chatReadChallengesRemaining -= 1;
        recordRequest({ method, pathname, status: 403, egressIp, fakeIp, kind: "chat_list_403_challenge" });
        return sendCfChallenge(res, 403);
      }
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "chat_list_ok" });
      return sendJson(res, 200, {
        public_channels: [],
        direct_message_channels: [
          {
            id: 7,
            title: "佬友测试私聊",
            chatable_type: "DirectMessage",
            chatable: { users: [{ id: 202, username: "alice", name: "Alice" }] },
            current_user_membership: { last_read_message_id: 1, muted: false },
            last_message: { id: 1, message: "你好，这是聊天测试消息", created_at: new Date().toISOString() },
          },
        ],
        tracking: { channel_tracking: { "7": { unread_count: 0 } } },
      });
    }

    if (pathname.startsWith("/chat/api/channels/7/messages")) {
      if (state.chatReadChallengesRemaining > 0) {
        state.chatReadChallengesRemaining -= 1;
        recordRequest({ method, pathname, status: 403, egressIp, fakeIp, kind: "chat_history_403_challenge" });
        return sendCfChallenge(res, 403);
      }
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "chat_history_ok" });
      return sendJson(res, 200, {
        messages: [
          {
            id: 1,
            message: "你好，这是聊天附件展示测试",
            created_at: new Date().toISOString(),
            user: { id: 202, username: "alice", name: "Alice" },
            uploads: [
              {
                id: 88,
                original_filename: "diagram.png",
                short_path: "/uploads/short-url/diagram.png",
                width: 320,
                height: 200,
              },
            ],
          },
        ],
        meta: { can_load_more_past: false, can_load_more_future: false },
      });
    }

    if (pathname === "/chat/7.json" && method === "POST") {
      state.chatSendCount += 1;
      if (state.chatSendChallengesRemaining > 0) {
        state.chatSendChallengesRemaining -= 1;
        recordRequest({ method, pathname, status: 403, egressIp, fakeIp, kind: "chat_send_403_challenge" });
        return sendCfChallenge(res, 403);
      }
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "chat_send_ok" });
      return sendJson(res, 200, { success: "OK", message_id: 10 + state.chatSendCount });
    }

    if (pathname === "/notifications.json" || pathname === "/drafts.json" || pathname === "/topics/timings") {
      recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "aux_ok" });
      return sendJson(res, 200, pathname === "/notifications.json" ? { notifications: [] } : { ok: true });
    }

    recordRequest({ method, pathname, status: 200, egressIp, fakeIp, kind: "fallback_ok" });
    return sendJson(res, 200, {});
  });

  await new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address();
  return {
    server,
    port,
    origin: `http://127.0.0.1:${port}`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
