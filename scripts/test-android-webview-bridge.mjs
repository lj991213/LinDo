import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const ktSource = readFileSync(
  new URL('../composeApp/src/commonMain/kotlin/do_/linux/lindo/core/network/AndroidWebViewBridgeContract.kt', import.meta.url),
  'utf8'
);
const templateJs = ktSource
  .split('internal val ANDROID_HTTP_BRIDGE_TEMPLATE_JS: String = """')[1]
  .split('""".trimIndent()')[0];

function createBridgeEnv({
  origin = 'https://linux.do',
  protocol = 'https:',
  href = 'https://linux.do/about',
  domCsrf = '',
  fetchImpl
} = {}) {
  let now = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const results = [];
  const csrfUpdates = [];
  let fetchCalls = [];

  const context = vm.createContext({
    location: { origin, protocol, href },
    document: {
      querySelector: (sel) => (sel.includes('csrf-token') && domCsrf ? { content: domCsrf } : null)
    },
    Date: { now: () => now },
    AbortController,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    LinDoJsBridge: {
      onHttpResultFull: (reqId, status, body, cfMitigated, retryAfter, loggedOut) => {
        results.push({ reqId, status, body, cfMitigated, retryAfter, loggedOut });
      },
      onCsrfTokenUpdated: (token) => {
        csrfUpdates.push(token);
      }
    },
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts });
      return fetchImpl(url, opts);
    }
  });
  context.window = context;

  async function advanceTime(ms) {
    const target = now + ms;
    while (true) {
      let earliestId = null;
      let earliestDue = Infinity;
      for (const [id, entry] of timers.entries()) {
        if (entry.due <= target && entry.due < earliestDue) {
          earliestDue = entry.due;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = timers.get(earliestId);
      timers.delete(earliestId);
      now = entry.due;
      entry.fn();
      await new Promise((r) => setImmediate(r));
    }
    now = target;
    await new Promise((r) => setImmediate(r));
  }

  function buildCfg(overrides = {}) {
    return {
      reqId: 'req_1',
      url: 'https://linux.do/latest.json?no_definitions=true',
      method: 'GET',
      headers: {},
      formBody: '',
      referer: 'https://linux.do/',
      csrfOwner: 'owner_a',
      kotlinCsrf: '',
      csrfInCooldown: false,
      csrfFallbackErr: '会话校验失败',
      csrfHeaderTimeoutMs: 3500,
      csrfBodyTimeoutMs: 2500,
      csrfMaxAttempts: 1,
      headerTimeoutMs: 6500,
      bodyTimeoutMs: 4500,
      jsHardCapMs: 16000,
      ...overrides
    };
  }

  function dispatch(cfgOverrides = {}) {
    const cfg = buildCfg(cfgOverrides);
    const script = templateJs.replace('__LINDO_BRIDGE_CFG__', JSON.stringify(cfg));
    vm.runInContext(script, context);
    return cfg.reqId;
  }

  return {
    context,
    results,
    csrfUpdates,
    get fetchCalls() {
      return fetchCalls;
    },
    dispatch,
    advanceTime
  };
}

test('chrome-error and about:blank documents fail fast with origin_lost and zero fetch calls', async () => {
  for (const bad of [
    { origin: 'null', protocol: 'chrome-error:', href: 'chrome-error://chromewebdata/' },
    { origin: 'null', protocol: 'about:', href: 'about:blank' },
    { origin: 'http://linux.do', protocol: 'http:', href: 'http://linux.do/about' }
  ]) {
    const env = createBridgeEnv({
      ...bad,
      fetchImpl: async () => {
        throw new Error('must never call fetch');
      }
    });
    env.dispatch();
    await env.advanceTime(10);
    assert.equal(env.fetchCalls.length, 0);
    assert.equal(env.results.length, 1);
    assert.equal(env.results[0].status, 0);
    assert.match(env.results[0].body, /^\[BRIDGE_DIAG:origin_lost\]/);
  }
});

test('background write hard-cap fires cleanly before Kotlin 22s timeout and reports at-most-once', async () => {
  const env = createBridgeEnv({
    fetchImpl: (url, opts) =>
      new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted');
          e.name = 'AbortError';
          reject(e);
        });
      })
  });
  env.dispatch({
    reqId: 'bg_mark_read',
    url: 'https://linux.do/notifications/mark-read.json',
    method: 'PUT',
    headers: { 'Discourse-Background': 'true' },
    formBody: 'id=123',
    kotlinCsrf: 'seeded_csrf',
    jsHardCapMs: 16000,
    headerTimeoutMs: 20000
  });
  // Before 16s hard cap: still in flight
  await env.advanceTime(15000);
  assert.equal(env.results.length, 0);

  // At 16s (< Kotlin's 22s timeout): JS reports timeout cleanly and never double-reports
  await env.advanceTime(1500);
  assert.equal(env.results.length, 1);
  assert.equal(env.results[0].reqId, 'bg_mark_read');
  assert.equal(env.results[0].status, 0);
  assert.match(env.results[0].body, /^\[BRIDGE_DIAG:js_timeout\]/);

  await env.advanceTime(10000);
  assert.equal(env.results.length, 1);
});

test('csrfInCooldown short-circuits missing-CSRF write with zero /session/csrf.json network calls', async () => {
  const env = createBridgeEnv({
    fetchImpl: async () => {
      throw new Error('should not fetch csrf during cooldown');
    }
  });
  env.dispatch({
    url: 'https://linux.do/notifications/mark-read.json',
    method: 'PUT',
    kotlinCsrf: '',
    csrfInCooldown: true
  });
  await env.advanceTime(50);
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(env.results.length, 1);
  assert.match(env.results[0].body, /^\[BRIDGE_DIAG:csrf_cooldown\]/);
});

test('a rejected reply clears the old CSRF token and returns the 403 without resending', async () => {
  let attempt = 0;
  const env = createBridgeEnv({
    fetchImpl: async (url, opts) => {
      attempt++;
      if (url.endsWith('/session/csrf.json')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ csrf: 'fresh_csrf_999' })
        };
      }
      if (opts.headers['X-CSRF-Token'] === 'stale_csrf') {
        return {
          ok: false,
          status: 403,
          headers: { get: () => null },
          text: async () => '["BAD CSRF"]'
        };
      }
      assert.equal(opts.headers['X-CSRF-Token'], 'fresh_csrf_999');
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '{"success":"OK"}'
      };
    }
  });
  env.dispatch({
    url: 'https://linux.do/posts.json',
    method: 'POST',
    kotlinCsrf: 'stale_csrf'
  });
  await env.advanceTime(100);
  assert.equal(attempt, 1);
  assert.deepEqual(env.csrfUpdates, ['']);
  assert.equal(env.results.length, 1);
  assert.equal(env.results[0].status, 403);
  assert.equal(env.results[0].body, '["BAD CSRF"]');
});

test('OTP exchange forces redirect:manual and converts opaqueredirect to HTTP 302', async () => {
  const env = createBridgeEnv({
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/session/csrf.json')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ csrf: 'otp_csrf' })
        };
      }
      assert.equal(opts.redirect, 'manual');
      return {
        ok: false,
        status: 0,
        type: 'opaqueredirect',
        headers: { get: () => null },
        text: async () => ''
      };
    }
  });
  env.dispatch({
    url: 'https://linux.do/session/otp/secret_token',
    method: 'POST',
    kotlinCsrf: 'ignored_for_otp',
    csrfInCooldown: true // OTP must bypass csrfInCooldown
  });
  await env.advanceTime(100);
  assert.equal(env.results.length, 1);
  assert.equal(env.results[0].status, 302);
});

test('window.__lindoCancelHttp aborts in-flight fetch and suppresses late bridge callback', async () => {
  let aborted = false;
  const env = createBridgeEnv({
    fetchImpl: (_, opts) =>
      new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      })
  });
  const reqId = env.dispatch({ reqId: 'cancel_me' });
  await env.advanceTime(50);
  env.context.__lindoCancelHttp(reqId);
  await env.advanceTime(20000);
  assert.equal(aborted, true);
  assert.equal(env.results.length, 0);
});

test('Cloudflare 403 challenge on /session/csrf.json never poisons foreground Like/Reply writes with CsrfCooldownActive', async () => {
  const env = createBridgeEnv({
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      headers: { get: (k) => (k.toLowerCase() === 'cf-mitigated' ? 'challenge' : null) },
      text: async () => '<html><head><title>Just a moment...</title></head><body></body></html>'
    })
  });
  // 1st background write hits CF 403 on /session/csrf.json
  env.dispatch({
    reqId: 'bg_mark_read',
    url: 'https://linux.do/notifications/mark-read.json',
    method: 'PUT',
    headers: { 'Discourse-Background': 'true' },
    kotlinCsrf: ''
  });
  await env.advanceTime(50);
  assert.equal(env.results[0].status, 403);
  assert.equal(env.results[0].cfMitigated, 'challenge');

  // 2s later, foreground Like toggle MUST NOT return status=0 csrf_cooldown — it must surface 403 challenge!
  await env.advanceTime(2000);
  env.dispatch({
    reqId: 'fg_heart_toggle',
    url: 'https://linux.do/discourse-reactions/posts/25358989/custom-reactions/heart/toggle.json',
    method: 'PUT',
    headers: {},
    kotlinCsrf: ''
  });
  await env.advanceTime(50);
  assert.equal(env.results[1].reqId, 'fg_heart_toggle');
  assert.equal(env.results[1].status, 403);
  assert.equal(env.results[1].cfMitigated, 'challenge');
});

for (const blockedAt of ['csrf', 'target']) {
  test('multipart challenge identifies ' + blockedAt + ' without replaying the upload', async () => {
    const source = readFileSync(
      new URL('../composeApp/src/androidMain/kotlin/do_/linux/lindo/MainActivity.kt', import.meta.url), 'utf8'
    );
    const js = source.split('private suspend fun uploadOnce(')[1].split('val jsCode = """')[1]
      .split('""".trimIndent()')[0]
      .replaceAll('$reqIdQuoted', '"test-id"')
      .replaceAll('$uploadTypeQuoted', '"composer"')
      .replaceAll('$hasBrowserSessionCookie', 'true')
      .replace(/\$\{JSONObject.quote\((\w+)\)\}/g, (_, key) => JSON.stringify({
        fileName: 'test.txt', mimeType: 'text/plain', initialCachedCsrf: '', currentCsrfOwner: 'test'
      }[key]));
    const paths = [];
    const results = [];
    const env = vm.createContext({
      AbortController, Blob, FormData, atob, setTimeout, clearTimeout,
      location: { origin: 'https://linux.do' }, document: { querySelector: () => null },
      LinDoJsBridge: {
        getUploadByteLength: () => 1, readUploadChunkBase64: () => 'AA==',
        onHttpResultDiag: (...args) => results.push(args),
        onHttpResultWithRetryAfter: (...args) => results.push(args)
      },
      fetch: async (url) => {
        paths.push(new URL(url).pathname);
        if (paths.length === 1 && blockedAt === 'target') return Response.json({ csrf: 'fixture' });
        return new Response('<html>Just a moment...</html>', {
          status: 429, headers: { 'cf-mitigated': 'challenge', 'cf-ray': 'fixture-ray', server: 'cloudflare', 'X-RateLimit-Reset': '17' }
        });
      }
    });
    env.window = env;
    await vm.runInContext(js, env);
    assert.deepEqual(paths, blockedAt === 'csrf' ? ['/session/csrf.json'] : ['/session/csrf.json', '/uploads.json']);
    assert.equal(results.length, 1);
    assert.equal(results[0][1], 429);
    assert.equal(results[0][3], 'challenge');
    assert.equal(results[0][9], blockedAt);
    assert.equal(results[0][10], blockedAt === 'target');
    assert.equal(results[0][6], 'fixture-ray');
    assert.equal(results[0][11], '17');
  });
}

for (const status of [429, 403]) {
  test("concurrent writes share a single failed CSRF request, HTTP " + status, async () => {
    const env = createBridgeEnv({fetchImpl: async () => new Response("blocked", {
      status, headers: status === 429 ? { "Retry-After":"8" } : {"cf-mitigated":"challenge"}
    })});
    const calls = [];
    env.context.LinDoJsBridge.onHttpResultDiag = (...args) => calls.push(args);
    for (const reqId of ["one","two","three"]) {
      env.dispatch({reqId, method:"POST", url:"https://linux.do/chat/7.json"});
    }
    await env.advanceTime(100);
    assert.equal(env.fetchCalls.length,1);
    assert.equal(calls.length,3);
    assert.equal(calls.filter(c=>c[8]==="shared").length,2);
    for (const result of calls) {
      assert.equal(result[1],status);
      assert.equal(result[9],"csrf");
      assert.equal(result[10],false);
      assert.equal(result[status === 429 ? 4 : 3], status === 429 ? "8" : "challenge");
    }
  });
}

test("shared CSRF success dispatches each distinct operation once", async () => {
  const env = createBridgeEnv({fetchImpl: async url =>
    Response.json(url.endsWith("/session/csrf.json") ? {csrf:"fixture"} : {message_id:5})});
  for (const id of [7,8]) {
    env.dispatch({reqId:String(id), method:"POST", url:"https://linux.do/chat/"+id+".json"});
  }
  await env.advanceTime(100);
  assert.deepEqual(env.fetchCalls.map(c=>new URL(c.url).pathname).sort(),
    ["/chat/7.json","/chat/8.json","/session/csrf.json"]);
  assert.deepEqual(env.results.map(c=>c.status),[200,200]);
});

test("a late CSRF refresh from a previous owner cannot dispatch or replace the current owner's token", async () => {
  let finish;
  const old = new Promise(resolve => {finish=resolve;});
  let reads=0;
  const env = createBridgeEnv({fetchImpl: async url => {
    if (url.endsWith("/session/csrf.json")) return ++reads===1 ? old : Response.json({csrf:"fresh"});
    return Response.json({message_id:5});
  }});
  env.dispatch({reqId:"a",csrfOwner:"old",method:"POST",url:"https://linux.do/chat/7.json"});
  env.dispatch({reqId:"b",csrfOwner:"new",method:"POST",url:"https://linux.do/chat/8.json"});
  await env.advanceTime(50);
  finish(Response.json({csrf:"obsolete"}));
  await env.advanceTime(50);
  assert.deepEqual(env.csrfUpdates,["fresh"]);
  assert.deepEqual(env.fetchCalls.filter(c=>c.opts.method==="POST").map(c=>c.url),["https://linux.do/chat/8.json"]);
  assert.equal(env.results.find(r=>r.reqId==="a").status,0);
});

test("transitioning from empty guest csrfOwner to authenticated csrfOwner invalidates cached guest CSRF", async () => {
  let csrfFetches = 0;
  const env = createBridgeEnv({
    fetchImpl: async (url) => {
      if (url.endsWith("/session/csrf.json")) {
        csrfFetches += 1;
        return Response.json({ csrf: "authed_csrf" });
      }
      return Response.json({ ok: true });
    }
  });
  // 1. Guest read establishes `window.__lindoCsrfCookieOwner = ""` and suppose a guest CSRF was cached:
  env.dispatch({ reqId: "guest_get", csrfOwner: "", method: "GET", url: "https://linux.do/latest.json" });
  await env.advanceTime(50);
  env.context.__lindoCsrf = "stale_guest_csrf";
  // 2. First authenticated POST after WebLogin (`csrfOwner: "authed_owner"`) MUST discard `stale_guest_csrf` and fetch `authed_csrf`!
  env.dispatch({ reqId: "authed_post", csrfOwner: "authed_owner", method: "POST", url: "https://linux.do/topics/timings" });
  await env.advanceTime(50);
  assert.equal(csrfFetches, 1);
  const postCall = env.fetchCalls.find((c) => c.url.endsWith("/topics/timings"));
  assert.ok(postCall);
  assert.equal(postCall.opts.headers["X-CSRF-Token"], "authed_csrf");
});

test('after a VPN switch the verification probe checks the new route once without replaying the blocked operation', async () => {
  const activity = readFileSync(
    new URL('../composeApp/src/androidMain/kotlin/do_/linux/lindo/MainActivity.kt', import.meta.url), 'utf8'
  );
  const probe = activity.split('private suspend fun probeOriginApiHealthInVerifyWebView(')[1]
    .split('"""')[1].replaceAll('$slotId', 'test').replaceAll('$afterVpnChange', 'true');
  for (const [status, body, headers, challenged, token] of [
    [200, '{"csrf":"fresh"}', {}, false, 'fresh'],
    [200, '<html>forum</html>', {}, false, ''],
    [403, 'blocked', { 'cf-mitigated': 'challenge' }, true, ''],
    [403, '<html>_cf_chl_opt</html>', { 'content-type': 'text/html' }, true, ''],
    [403, 'denied', { 'content-type': 'text/html' }, false, ''],
    [404, 'missing', {}, false, ''],
    [429, 'please wait', { 'content-type': 'text/html', 'retry-after': '60' }, false, '']
  ]) {
    const env = createBridgeEnv({ fetchImpl: async () => new Response(body, { status, headers }) });
    assert.equal(vm.runInContext(probe, env.context), 'started');
    await env.advanceTime(100);
    const result = env.context.__lindoVerifyProbes.test;
    assert.equal(result.done, true);
    assert.equal(result.status, status);
    assert.equal(result.challenged, challenged);
    assert.equal(result.csrf, token);
    assert.deepEqual(env.fetchCalls.map(({ url, opts }) => [url, opts.method]), [
      ['https://linux.do/session/csrf.json', 'GET']
    ]);
  }
  const wrongOrigin = createBridgeEnv({ origin: 'https://example.org' });
  assert.equal(vm.runInContext(probe, wrongOrigin.context), 'bad_origin');
  assert.equal(wrongOrigin.fetchCalls.length, 0);
});
