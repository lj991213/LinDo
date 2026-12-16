// Android repository + production JS fetch + real Chromium + isolated netem link.
// Server outcomes are scripted, including authentication and challenge documents.
// Do not give this process credentials or point it at any remote host.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import readline from "node:readline";
import {once} from "node:events";
import {launchChrome} from "../network-chaos-lab/cdp-client.mjs";
import {startKernelLink} from "./netns-lab.mjs";
import {fixtureTls} from "./netns-tls.mjs";
import {openLivePage} from "./live-smoke.mjs";

assert(process.env.LINDO_REPLAY_CP, "Pass the JVM runner and testDebugUnitTest classpath");
const {tls,pin} = fixtureTls();
const stages = [];
let step, link, chrome, child, clearance = 0, before;
const forum = '<html class="anon"><script id="data-preloaded">{"site":{}}</script></html>';
const post = {id:52,topic_id:42,post_number:2,username:"alpha",cooked:"<p>fixture</p>",raw:"fixture"};
const server = https.createServer(tls, (req,res) => {
  req.resume();
  const route = req.url.split("?")[0];
  const html = req.headers["sec-fetch-dest"] === "document";
  res.setHeader("Connection","close");
  res.setHeader("Cache-Control","no-store");
  function reply(status, data) {
    if (step) {
      const entry = {route,method:req.method,status,document:html,bg:req.headers["discourse-background"]==="true",
        login:/\b_t=lab\d+/.test(req.headers.cookie || "")};
      step.requests.push(entry);
      console.log(step.name, req.method, route, status, html ? "doc" : entry.bg ? "bg" : "fg");
    }
    res.writeHead(status,{"Content-Type": typeof data === "string" ? "text/html" : "application/json"});
    res.end(typeof data === "string" ? data : JSON.stringify(data));
  }
  function challenge() {
    res.setHeader("cf-mitigated","challenge");
    return reply(429,"<html>Just a moment...</html>");
  }
  function denied() { return reply(403,{error_type:"not_logged_in",errors:["login required"]}); }
  if (!step) return reply(200,forum);
  const {name,requests} = step;
  const seen = requests.filter(r=>r.route===route && r.document===html).length;
  if (html) {
    if (route==="/read" && name==="history" && seen) return reply(404,"<html>missing</html>");
    if (route==="/login" && name==="network-mode") return reply(200,forum);
    if (route!=="/" || (name==="history-reload" && !step.reload)) return challenge();
    res.setHeader("Set-Cookie","cf_clearance=local"+(++clearance)+"; Path=/; Secure; HttpOnly");
    return reply(200,forum);
  }
  switch (route) {
    case "/session/csrf.json": return reply(200,{csrf:"fixture"});
    case "/notifications.json": return name==="notifications" ? denied() : reply(200,{notifications:[]});
    case "/session/current.json": return name==="notifications" && seen ? challenge() : reply(404,"");
    case "/": return name==="reply-denied" ? challenge() : reply(200,forum);
    case "/t/42.json": return !seen ? challenge() : reply(200,{id:42,title:"ok",post_stream:{stream:[52],posts:[post]}});
    case "/topics/timings": return name==="timings" ? denied() : reply(200,{});
    case "/drafts.json": return reply(200,{draft_sequence:1});
    case "/posts.json": return name==="reply-denied" ? denied() : reply(200,post);
    case "/latest.json": return !seen ? challenge() : reply(200,{topic_list:{topics:[]},users:[]});
    case "/read.json": return !seen ? challenge() : denied();
    case "/about.json": return challenge();
    case "/chat/api/me/channels": return name==="private-poll" ? denied() : reply(200,{
      direct_message_channels:[{id:7}],tracking:{channel_tracking:{"7":{unread_count:0}}},
      meta:{message_bus_last_ids:{user_tracking_state:3}}
    });
    case "/chat/api/channels/7/messages": return reply(200,{messages:[]});
    default: return reply(501,{});
  }
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
try {
  link = await startKernelLink(server.address().port);
  const origin = "https://127.0.0.1:"+link.port;
  chrome = await launchChrome({extraArgs:["--disable-background-networking","--ignore-certificate-errors-spki-list="+pin,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
  const {cdp} = chrome;
  await cdp.send("Network.setBlockedURLs",{urls:["*/favicon.ico"]});
  assert.equal(await openLivePage(cdp,origin),null);
  async function finishStage() {
    if (!step) return;
    const stats = await link.command("stats");
    const deltas = ["c"+step.link,"s"+step.link].map(key => ({
      packets:stats[key].packets-before[key].packets,drops:stats[key].drops-before[key].drops
    }));
    step.traffic = deltas;
    assert(deltas.every(d=>d.packets>0),"Missing netem traffic for "+step.name);
  }
  async function command([kind,arg,value]) {
    switch (kind) {
      case "stage": {
        await finishStage();
        const route = await link.command(value);
        before = await link.command("stats");
        step = {name:arg,profile:value,link:route.link,requests:[]};
        stages.push(step);
        break;
      }
      case "login":
        assert((await cdp.send("Network.setCookie",{url:origin+"/",name:"_t",value:"lab"+arg,secure:true,httpOnly:true})).success);
        break;
      case "expire": await cdp.send("Network.deleteCookies",{url:origin+"/",name:"_t"}); break;
      case "clearance": {
        const {cookies} = await cdp.send("Network.getCookies",{urls:[origin+"/"]});
        return {observed:cookies.find(c=>c.name==="cf_clearance")?.value || ""};
      }
      case "count": return {count:step.requests.length};
      case "blocked-draft": (step.blockedDraftsMs ??= []).push(Number(arg)); break;
      case "reload": step.reload = true; break;
      case "close": await cdp.send("Page.navigate",{url:"about:blank"}); break;
      case "page": {
        const documents = new Map();
        const off = cdp.on("Network.responseReceived",({type,loaderId,response})=>{
          if(type==="Document") documents.set(loaderId,{status:response.status,
            challenge:Object.entries(response.headers).some(([k,v])=>k.toLowerCase()==="cf-mitigated" && v==="challenge")});
        });
        try {
          const {loaderId} = await cdp.send("Page.navigate",{url:origin+arg});
          assert(documents.has(loaderId),"Missing response for "+arg);
          await cdp.waitFor("document.readyState === 'complete' && location.href === "+JSON.stringify(origin+arg),{timeoutMs:8000});
          return documents.get(loaderId);
        } finally { off(); }
      }
      case "fetch": return cdp.eval("new Promise((resolve,reject)=>{setTimeout(()=>reject(Error('callback timed out')),25000);"+
        "window.LinDoJsBridge={onHttpResultDiag:(id,status,body,challenge)=>resolve({status,body,challenge})};"+
        arg.replaceAll("https://linux.do",origin)+"\n})");
      case "complete": await finishStage(); step.done = true; break;
      default: throw new Error("Unknown JVM event");
    }
    return {};
  }
  child = spawn(process.env.LINDO_JAVA || "java",["-Djava.awt.headless=true","-cp",process.env.LINDO_REPLAY_CP,
    "do_.linux.lindo.NetworkSessionReplayKt"],{stdio:["pipe","pipe","inherit"],timeout:240000});
  const done = once(child,"exit");
  for await (const line of readline.createInterface({input:child.stdout})) {
    if (!line.startsWith("LAB ")) continue;
    const result = await command(JSON.parse(line.slice(4)));
    child.stdin.write(JSON.stringify(result)+"\n");
  }
  assert.equal((await done)[0],0);
  assert(step.done);
  const requests = stages.flatMap(stage=>stage.requests);
  assert(!requests.some(r=>r.status===501));
  const targets = route=>requests.filter(r=>r.route===route && !r.document);
  assert.deepEqual(targets("/posts.json").map(r=>[r.method,r.status,r.login]),[["POST",403,true],["POST",200,true]]);
  assert.deepEqual(targets("/drafts.json").map(r=>r.status),[200]);
  assert.deepEqual(targets("/read.json").map(r=>r.status),[429,403,429]);
  assert.deepEqual(targets("/notifications.json").map(r=>r.status),[403,200]);
  assert.deepEqual(targets("/topics/timings").map(r=>r.status),[403,200]);
  assert.deepEqual(targets("/t/42.json").map(r=>r.status),[429,200]);
  assert.deepEqual(targets("/latest.json").map(r=>r.status),[429,200]);
  assert.deepEqual(targets("/about.json").map(r=>r.status),[429]);
  assert.deepEqual(targets("/chat/api/me/channels").map(r=>[r.status,r.bg]),[[403,true],[200,true]]);
  assert.deepEqual(targets("/chat/api/channels/7/messages").map(r=>r.method),["GET"]);
  assert.deepEqual(stages.find(s=>s.name==="private-poll").requests.map(r=>r.route),
    ["/chat/api/me/channels","/session/current.json"]);
  const denial = stages.find(s=>s.name==="reply-denied");
  assert.deepEqual(denial.blockedDraftsMs,[1483,4932,9554]);
  assert.deepEqual(denial.requests.filter(r=>r.route!=="/session/csrf.json").map(r=>r.status),[403,404,404,429]);
  const dir = path.resolve(process.argv[2] || "build/e2e-reports/netns");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,"session.json"),JSON.stringify({passed:true,syntheticServer:true,stages},null,2));
  console.log("PASS",stages.length,"stages",requests.length,"requests");
} finally {
  child?.kill();
  await chrome?.close();
  server.closeAllConnections();
  server.close();
  await link?.close();
}
