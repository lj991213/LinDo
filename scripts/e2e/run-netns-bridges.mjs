#!/usr/bin/env node
// Run the shipped JS templates with real browser fetch and HTTPS. Only the
// forum origin is substituted. Rust/Kotlin hosts and OS WebViews are not run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";
import { startChaosEdgeServer } from "../network-chaos-lab/chaos-edge.mjs";
import { startKernelLink } from "./netns-lab.mjs";
import { openLivePage } from "./live-smoke.mjs";

function fixtureTls() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),"lindo-tls-"));
  try {
    const key = path.join(temp,"key.pem");
    const cert = execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=localhost","-keyout",key], {stdio:["ignore","pipe","ignore"]});
    const spki = new X509Certificate(cert).publicKey.export({type:"spki",format:"der"});
    return {tls:{cert,key:fs.readFileSync(key)}, pin:createHash("sha256").update(spki).digest("base64")};
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}

function extract(file, start, end) {
  const raw = fs.readFileSync(new URL("../../"+file,import.meta.url),"utf8");
  const body = raw.split(start)[1]?.split(end)[0];
  assert(body && body.includes("fetch("), "Missing production bridge template in " + file);
  return body;
}
const desktop = extract("desktop-tauri/src-tauri/src/bridge.rs",
  'pub(crate) const DESKTOP_HTTP_BRIDGE_TEMPLATE_JS: &str = r#"', '"#;');
const android = extract("composeApp/src/commonMain/kotlin/do_/linux/lindo/core/network/AndroidWebViewBridgeContract.kt",
  'internal val ANDROID_HTTP_BRIDGE_TEMPLATE_JS: String = """', '""".trimIndent()');

function request(platform, origin, route, method, id) {
  const cfg = { url:origin+route, method, headers:{"Discourse-Background":"true",Accept:"application/json"},
    csrfOwner:"fixture", reqId:String(id), referrer:origin+"/", referer:origin+"/",
    headerTimeoutMs:8000, bodyTimeoutMs:5000, csrfHeaderTimeoutMs:8000, csrfBodyTimeoutMs:5000,
    csrfMaxAttempts:1, jsHardCapMs:16000, hardCapMs:16000, formBody:method==="POST"?"message=fixture":"", form:method==="POST"?{message:"fixture"}:null };
  if (platform==="desktop") return desktop.replaceAll("https://linux.do",origin)
    .replace("__LINDO_CFG_JSON__",JSON.stringify(cfg));
  return `new Promise((resolve,reject) => {
    const deadline = setTimeout(() => reject(Error("No bridge callback")), 18000);
    window.callbacks ??= new Map();
    window.callbacks.set("${id}", value => { clearTimeout(deadline); resolve(value); });
    window.LinDoJsBridge={onHttpResultDiag:(req,status,body,challenge,retryAfter,loggedOut,ray,server,csrf,responseSource,targetDispatched,rateLimitReset) => {
      window.callbacks.get(req)({status,body,challenge,retryAfter,rateLimitReset,responseSource,targetDispatched,sharedCsrf:csrf==="shared"});
      window.callbacks.delete(req);
    }};
    ${android.replaceAll("https://linux.do",origin).replace("__LINDO_BRIDGE_CFG__",JSON.stringify(cfg))}
  })`;
}

const {tls,pin} = fixtureTls();
const edge = await startChaosEdgeServer({closeConnections:true});
const secure = https.createServer(tls,edge.server.listeners("request")[0]);
await new Promise((resolve,reject) => secure.on("error",reject).listen(0,"127.0.0.1",resolve));
let link, chrome;
const rows = [];
try {
  link = await startKernelLink(secure.address().port);
  const origin = "https://127.0.0.1:" + link.port;
  chrome = await launchChrome({extraArgs:["--disable-background-networking","--ignore-certificate-errors-spki-list="+pin,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
  const {cdp} = chrome;
  await cdp.send("Network.setBlockedURLs",{urls:["*/favicon.ico"]});
  for (const profile of ["clean","slow","loss","narrow","switch"]) {
    const route = await link.command(profile);
    for (const platform of ["desktop","android"]) {
      // Each native host has its own window, CSRF cache and cooldown.
      assert.equal(await openLivePage(cdp,origin),null);
      const before = (await link.command("stats"))["c"+route.link];
      for (const [scenario, pathname, settings, status, challenge, wait] of [
        ["feed","/latest.json",{},200,false,0],
        ["rate","/latest.json",{discourse429Remaining:1,discourse429WaitSec:8},429,false,8],
        ["zeroRetryReset","/latest.json",{discourse429Remaining:1,discourse429WaitSec:12,discourse429ResetSec:8},429,false,0],
        ["challenge429","/latest.json",{cf429Remaining:1,cf429RetryAfterSec:13},429,true,13],
        ["chat403","/chat/api/me/channels",{chatReadChallengesRemaining:1},403,true,0],
        ["stale","/challenge",{stale404OnChallenge:true},404,false,0],
        ["csrf429","/chat/7.json",{discourse429Remaining:1,discourse429WaitSec:8},429,false,8],
      ]) {
        Object.assign(edge.state,{stale404OnChallenge:false,discourse429ResetSec:null,...settings});
        const count = edge.state.requests.length;
        const csrf = scenario==="csrf429";
        const start = Date.now();
        const call = n => request(platform,origin,pathname,csrf?"POST":"GET",rows.length*4+n);
        const replies = await cdp.eval("Promise.all([" + (csrf ? [1,2,3] : [1]).map(call).join(",") + "])");
        const reply = replies[0];
        const wire = edge.state.requests.slice(count);
        const row = {platform,profile,scenario,ms:Date.now()-start,status:reply.status,
          challenge:reply.challenge==="challenge", retryAfter:Number(reply.retryAfter||0),
          rawRetryAfter:reply.retryAfter ?? null, rateLimitReset:reply.rateLimitReset ?? null,
          source:reply.responseSource, dispatched:reply.targetDispatched,
          requests:wire.map(r=>r.method+" "+r.pathname)};
        rows.push(row);
        assert.equal(row.status,status,JSON.stringify(row));
        assert.equal(row.challenge,challenge);
        assert.equal(row.retryAfter,wait);
        if (scenario==="zeroRetryReset") {
          assert.equal(row.rawRetryAfter,"0");
          assert.equal(row.rateLimitReset,"8");
          assert.equal(JSON.parse(reply.body).extras.wait_seconds,12);
        }
        assert.equal(row.dispatched,!csrf);
        assert.equal(row.source,csrf?"csrf":"target");
        assert.deepEqual(row.requests,["GET "+(csrf?"/session/csrf.json":pathname)]);
        if (csrf) {
          assert.equal(replies.filter(r=>r.sharedCsrf).length,2);
          for (const r of replies) {
            assert.equal(r.status,429);
            assert.equal(r.targetDispatched,false);
            assert.equal(Number(r.retryAfter),8);
          }
          row.blockedWrites = replies.length;
          const again = await cdp.eval(request(platform,origin,pathname,"POST",rows.length+1));
          assert.equal(again.responseSource,"local");
          assert.equal(again.targetDispatched,false);
          assert.equal(edge.state.requests.length,count+1,"Cooldown must not send a second request");
          row.localCooldown = true;
        }
        if (status===200) assert.equal(JSON.parse(reply.body).topic_list.topics[0].id,711);
      }
      const after = (await link.command("stats"))["c"+route.link];
      assert(after.packets>before.packets);
      console.log("PASS",profile,platform,"7 cases",after.packets-before.packets,"packets,",after.drops-before.drops,"drops");
    }
  }
  assert.equal(edge.state.chatSendCount,0);
  assert.equal(rows.length,70);
  const dir = path.resolve(process.argv[2] || "build/e2e-reports/netns");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,"bridges.json"),JSON.stringify({passed:rows.length,chatSends:0,rows},null,2));
} finally {
  await chrome?.close();
  secure.closeAllConnections();
  secure.close();
  await edge.close();
  await link?.close();
}
