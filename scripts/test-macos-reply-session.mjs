import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);

test('macOS site panel keeps its tab and sends its own confirmed session on both following POSTs', {skip:process.platform !== 'darwin'}, async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'lindo-wk-handoff-'));
  const records = [];
  const session = randomUUID();
  let confirmations = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/posts.json' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const confirmed = req.headers.cookie?.split('; ').includes('fixture_session=' + session) === true;
      records.push({raw:new URLSearchParams(body).get('raw'), confirmed});
      res.writeHead(confirmed ? 200 : 403, {'Content-Type':'application/json'});
      res.end('{}');
    } else if (req.url === '/confirmed') {
      confirmations++;
      res.writeHead(200, {'Set-Cookie':'fixture_session=' + session + '; HttpOnly; SameSite=Strict; Path=/', 'Content-Type':'text/html'});
      res.end('<!doctype html><meta name="csrf-token" content="local"><body>' +
        '<header class="d-header"></header><main id="main-outlet"><div class="category-list">Categories</div></main>' +
        '<div class="cf-turnstile" data-sitekey="fixture"></div></body>');
    } else {
      res.writeHead(200, {'Content-Type':'text/html'});
      res.end('<meta name="csrf-token" content="local"><a id="finish" href="/confirmed">Confirm local session</a>');
    }
  });
  try {
    const source = fileURLToPath(new URL('./fixtures/macos-reply-session.m', import.meta.url));
    const binary = join(tmp, 'handoff');
    await run('xcrun', ['clang','-fobjc-arc','-Wno-deprecated-declarations',source,'-framework','Cocoa','-framework','WebKit','-framework','Security','-framework','Network','-framework','CFNetwork','-framework','SystemConfiguration','-o',binary]);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const rust = await readFile(new URL('../desktop-tauri/src-tauri/src/bridge.rs', import.meta.url), 'utf8');
    const [, template] = rust.match(/const DESKTOP_HTTP_BRIDGE_TEMPLATE_JS: &str = r#"([\s\S]*?)"#;/);
    const script = template.replaceAll('https://linux.do', origin).replace('__LINDO_CFG_JSON__',
      "({method:'POST',url:'/posts.json',headers:{},form:[['raw', raw]],csrfOwner:'local'})");
    const file = join(tmp, 'post.js');
    await writeFile(file, 'return await ' + script);
    const [, probe] = rust.match(/const DESKTOP_VERIFY_PAGE_PROBE_JS: &str = r#"([\s\S]*?)"#;/);
    const probeFile = join(tmp, 'verify.js');
    await writeFile(probeFile, 'return (' + probe.replaceAll('https://linux.do', origin) + ')(document, null)');
    await run(binary, [origin, file, probeFile], {timeout:65000});
    assert.equal(confirmations, 1);
    assert.deepEqual(records, [{raw:'draft',confirmed:false}, {raw:'draft',confirmed:true}, {raw:'next',confirmed:true}]);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(tmp, {recursive:true,force:true});
  }
});
