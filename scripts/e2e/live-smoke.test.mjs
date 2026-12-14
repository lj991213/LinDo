import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";
import { checkLiveSession, openLivePage } from "./live-smoke.mjs";

test("live checks fail closed in a disposable browser", async t => {
  let scenario, calls;
  const server = http.createServer((req,res) => {
    const path = new URL(req.url,"http://localhost").pathname;
    const json = data => {
      res.setHeader("content-type","application/json");
      res.end(JSON.stringify(data));
    };
    if (path==="/favicon.ico") return res.writeHead(204).end();
    calls.push(path);
    if (path==="/latest") {
      if (scenario==="doc429") return res.writeHead(429).end();
      if (scenario==="doc403") return res.writeHead(403,{"cf-mitigated":"challenge"}).end();
      return res.writeHead(200,{"Content-Type":"text/html"}).end("<!doctype html><title>fixture</title>");
    }
    if (path==="/session/current.json") return json({current_user:scenario==="guest" ? null : {id:4,username:"fixture"}});
    if (path==="/latest.json") return json({topic_list:{topics:[{id:5,pinned:true},{id:8}]}});
    if (path==="/t/8.json") {
      if (scenario==="refresh429" && calls.length===5) return res.writeHead(429).end();
      return json({id:scenario==="wrong" ? 20 : 8,post_stream:{posts:[{cooked:"<p>fixture</p>"}]}});
    }
    if (path==="/chat/api/me/channels") return json({direct_message_channels:[],
      tracking:scenario==="brokenChat"?{}:{channel_tracking:{}}});
    return res.writeHead(404).end();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin = "http://127.0.0.1:"+server.address().port;
  let chrome;
  try {
    chrome = await launchChrome({extraArgs:["--disable-background-networking"]});
    const {cdp} = chrome;
    const expected = ["/latest","/session/current.json","/latest.json","/t/8.json","/t/8.json","/chat/api/me/channels"];
    for (const [name, status, count] of [
      ["doc429","BLOCKED",1], ["doc403","BLOCKED",1], ["guest","BLOCKED",2], ["wrong","FAIL",4],
      ["refresh429","BLOCKED",5], ["brokenChat","FAIL",6], ["ok","PASS",6],
    ]) {
      await t.test(name, async () => {
        scenario=name;
        calls=[];
        const issue = await openLivePage(cdp,origin);
        const result = issue || (await checkLiveSession(cdp,origin,async()=>{})).at(-1);
        assert.equal(result.status,status);
        assert.deepEqual(calls,expected.slice(0,count));
      });
    }
  } finally {
    await chrome?.close();
    server.closeAllConnections();
    server.close();
  }
});
