import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const probe = read('../desktop-tauri/src-tauri/src/confirm-session-expiry.js');
const inspector = read('../composeApp/src/androidMain/assets/visible-forum-page.js');
const response = (status, type, body, blocked = false) => ({
  status, headers: {get: key => key === 'content-type' ? type : (blocked ? 'challenge' : null)},
  json: async () => JSON.parse(body), text: async () => body
});
const missing = response(404, 'application/json', '{"errors":["missing"]}');
const empty404 = response(404, 'text/plain; charset=utf-8', '');
const currentUser = {id:7, username:'reader'};
const page = (data, {blocked = false, guestForm = false, headerUser = false, loading = false} = {}) => ({
  readyState: loading ? 'loading' : 'complete',
  querySelector: selector => {
    if (selector.startsWith('#challenge') && blocked) return {};
    if (selector.includes('#hidden-login-form') && guestForm) return {};
    if (selector.includes('#current-user') && headerUser) return {};
    return null;
  },
  getElementById: () => data && ({textContent: JSON.stringify(data)})
});

async function check(me, forum, home = response(200, 'text/html', 'fixture'), visiblePage = false) {
  const calls = [];
  const ctx = {
    location:{origin:'https://linux.do'}, document:visiblePage ? forum : {}, AbortSignal, visiblePage,
    fetch:async path => { calls.push(path); return calls.length === 1 ? me : home; },
    DOMParser: class {parseFromString() { return forum; }}
  };
  const evidence = await vm.runInNewContext('('+probe+')('+inspector+',visiblePage)',ctx);
  return {expired:evidence.sessionGuest === true && evidence.pageGuest === true, calls};
}

test('two independent guest observations are required to expire the session', async () => {
  for (const me of [empty404, response(403,'application/json','{"error_type":"not_logged_in"}'), response(200,'application/json','{"current_user":null}')]) {
    assert.deepEqual(await check(me,page({site:{}}, {guestForm:true})), {expired:true,calls:['/session/current.json','/']});
  }
  for (const doc of [page({currentUser:{id:7,username:'reader'},site:{}}),page({site:{}},{blocked:true}),page(),page({})]) {
    assert.equal((await check(empty404,doc)).expired,false);
  }
  assert.equal((await check(empty404, page({currentUser:null}),response(403,'text/html','blocked',true))).expired,false);
});
test('ambiguous or blocked session responses retain the account without a second request', async () => {
  for (const me of [missing, response(401,'application/json','{}'),
    response(403,'application/json','{"error_type":"invalid_access"}'), response(200,'application/json','{}'),response(200,'application/json','{broken'),
    response(200,'application/json','{"current_user":{"id":7}}'),response(404,'text/html','not found'),
    response(403,'application/json','{}',true),response(429,'application/json','{}'),response(500,'application/json','{}')]) {
    assert.deepEqual(await check(me,page({site:{}})),{expired:false,calls:['/session/current.json']});
  }
});

test('a visible guest topic and an empty session 404 confirm expiry without fetching the homepage', async () => {
  const guest = page({siteSettings:{}}, {guestForm:true});
  assert.deepEqual(await check(empty404, guest, undefined, true), {
    expired:true, calls:['/session/current.json']
  });
  for (const doc of [page({currentUser:{id:7, username:'reader'},site:{}}),page({site:{}},{blocked:true}),page(),page({})]) {
    assert.equal((await check(empty404, doc, undefined, true)).expired, false);
  }
  for (const me of [response(429,'text/html','Just a moment...',true), response(404,'text/html',''),
    response(200,'application/json','{"current_user":{"id":7,"username":"reader"}}')]) {
    assert.equal((await check(me, guest, undefined, true)).expired, false);
  }
});

test('the desktop window reports explicit guest evidence independently from the connection status', () => {
  const bridge = read('../desktop-tauri/src-tauri/src/bridge.rs');
  const windowProbe = bridge.match(/DESKTOP_VERIFY_PAGE_PROBE_JS: &str = r#"([^]*?)"#;/)[1];
  const inspect = (doc, authorized) => vm.runInNewContext(
    '(' + windowProbe + ')(document, ' + (authorized ? inspector : 'null') + ')',
    {location:{origin:'https://linux.do'}, document:doc}
  );
  const guest = page({siteSettings:{}}, {guestForm:true});
  assert.equal(inspect(guest, true).guest, true);
  assert.equal(inspect(guest, false).guest, false);
  const recovered = inspect(page({site:{}, siteSettings:{}}, {headerUser:true}), true);
  assert.equal(recovered.forum, true);
  assert.equal(recovered.guest, false);
  assert.equal(inspect(page({site:{},currentUser:{id:3,username:'reader'}}), true).guest, false);
  assert.equal(inspect(page(), true).guest, false);
  const challenge = inspect(page({site:{}}, {blocked:true}), true);
  assert.equal(challenge.challenge, true);
  assert.notEqual(challenge.guest, true);
});

test('a rendered desktop forum returns to the composer even after bootstrap nodes have been removed', () => {
  const bridge = read('../desktop-tauri/src-tauri/src/bridge.rs');
  const inspect = vm.runInNewContext(bridge.match(/DESKTOP_VERIFY_PAGE_PROBE_JS: &str = r#"([^]*?)"#;/)[1],
    {location:{origin:'https://linux.do'}});
  const doc = ({header=true, content=true, interstitial=false, widgets=[]}={}) => ({
    getElementById: () => null,
    querySelector(selector) {
      if (selector.startsWith('#challenge')) return interstitial;
      if (selector === '.d-header') return header;
      if (selector.startsWith('#main-outlet')) return content;
      if (selector.startsWith('.cf-turnstile')) return widgets[0];
      return null;
    },
    querySelectorAll: () => widgets,
  });
  const hidden = {closest: selector => selector === '[hidden]' ? {} : null};
  const empty = {
    closest: () => null, matches: selector => selector === '.cf-turnstile',
    children: [], getBoundingClientRect: () => ({width:0, height:0}),
  };
  const visibleChild = {matches: () => false, closest: () => null};
  const active = {...empty, children: [visibleChild], getBoundingClientRect: () => ({width:300, height:65})};
  assert.equal(inspect(doc(), null).forum, true);
  assert.equal(inspect(doc({widgets:[hidden]}), null).forum, true);
  assert.equal(inspect(doc({widgets:[empty]}), null).forum, true);
  for (const node of [active, {...active, children: [], matches: () => false}, {...active, children: [], shadowRoot:{}},
    {...active, children:[visibleChild]}]) {
    assert.equal(inspect(doc({widgets:[empty, node]}), null).challenge, true);
  }
  assert.equal(inspect(doc({widgets:[hidden, active]}), null).challenge, true);
  assert.equal(inspect(doc({interstitial:true}), null).challenge, true);
  assert.equal(inspect(doc({header:false, widgets:[hidden]}), null).challenge, true);
  assert.equal(inspect(doc({content:false, widgets:[empty]}), null).challenge, true);
  assert.equal(inspect(doc({header:false}), null).forum, false);
  assert.equal(inspect(doc({content:false}), null).forum, false);
});

test('desktop verification distinguishes rendered categories and hidden frames from a pending manual challenge', async () => {
  const {createRequire} = await import('node:module');
  const {JSDOM} = createRequire(new URL('../desktop-tauri/package.json', import.meta.url))('jsdom');
  const bridge = read('../desktop-tauri/src-tauri/src/bridge.rs');
  const probe = bridge.match(/DESKTOP_VERIFY_PAGE_PROBE_JS: &str = r#"([^]*?)"#;/)[1];
  const frame = '<iframe src="https://challenges.cloudflare.com/"></iframe>';
  for (const [content, widget, passed] of [
    ['categories-list', '<div class="cf-turnstile"></div>', true],
    ['category-list', '<div class="cf-turnstile"><div style="display:none">' + frame + '</div></div>', true],
    ['topic-list', '<div style="visibility:hidden">' + frame + '</div>', true],
    ['topic-list', frame, false],
    ['topic-list', '<form id="challenge-form"></form><div style="display:none">' + frame + '</div>', false],
    ['loading', '<div style="display:none">' + frame + '</div>', false],
  ]) {
    const dom = new JSDOM('<header class="d-header"></header><main id="main-outlet"><div class="' + content +
      '"></div></main>' + widget, {url:'https://linux.do/categories', runScripts:'outside-only'});
    try {
      // JSDOM has no layout engine (defaults all elements to 0x0); give Turnstile iframes realistic
      // intrinsic browser dimensions while leaving CSS display/visibility checks to getComputedStyle.
      dom.window.HTMLIFrameElement.prototype.getBoundingClientRect = () => ({
        width: 300, height: 65, top: 0, left: 0, right: 300, bottom: 65, x: 0, y: 0, toJSON() {}
      });
      const status = dom.window.eval('(' + probe + ')')(dom.window.document, null);
      assert.equal(status.forum === true, passed, content + ' ' + widget);
      assert.equal(status.challenge === true, !passed);
    } finally { dom.window.close(); }
  }
});

test('a forum homepage following manual verification is not evidence of session expiry', async () => {
  for (const doc of [
    page({site:{}, siteSettings:{}}),
    page({site:{}}, {headerUser:true}),
    page({currentUser:null, site:{}}, {headerUser:true, guestForm:true}),
    page({site:{}}, {guestForm:true, loading:true}),
    page({currentUser, site:{}}),
  ]) {
    assert.equal((await check(empty404, doc, undefined, true)).expired, false);
  }
  for (const value of [null, 'null']) {
    assert.equal((await check(empty404, page({currentUser:value}), undefined, true)).expired, true);
  }
});

test('an account appearing while the session request is pending wins over its guest response', async () => {
  const doc = page({currentUser:null});
  const me = {...empty404, text:async () => {
    Object.assign(doc, page({currentUser:null, site:{}}, {headerUser:true}));
    return '';
  }};
  assert.equal((await check(me, doc, undefined, true)).expired, false);
});

test('retain both the guest session status and the blocked homepage without logging content', async () => {
  for (const stage of ['home', 'session']) {
    const blocked = new Response('<html>private diagnostic fixture</html>', {status:429, headers:{
      'cf-mitigated':'challenge', 'Retry-After':'0', 'X-RateLimit-Reset':'8', 'Content-Type':'text/html'
    }});
    const ctx = {location:{origin:'https://linux.do'}, AbortSignal,
      fetch:async path => stage === 'home' && path !== '/' ? empty404 : blocked};
    const evidence = await vm.runInNewContext('('+probe+')('+inspector+',false)',ctx);
    assert.equal(evidence.status, stage === 'home' ? 404 : 429);
    assert.equal(evidence.fault.stage, stage);
    assert.equal(evidence.fault.status, 429);
    assert.equal(evidence.fault.challenge,'challenge');
    assert.equal(evidence.fault.rateLimitReset,'8');
    assert.equal(evidence.pageGuest,null);
    assert(!JSON.stringify(evidence).includes('private diagnostic fixture'));
  }
});
