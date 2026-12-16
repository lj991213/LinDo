#!/usr/bin/env node
// Chrome -> SSH stream socket -> client ns -> netem/veth -> server ns -> SSH -> fixture.
// No user profile, public host, host route changes, or real messages.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { startChaosEdgeServer } from "../network-chaos-lab/chaos-edge.mjs";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";
import { buildBridgeInitScript, startDistChaosServer } from "./run-desktop-e2e.mjs";
import { checkLiveSession, openLivePage } from "./live-smoke.mjs";
import { startKernelLink } from "./netns-lab.mjs";

const dir = path.resolve(process.argv[2] || "build/e2e-reports/netns");
fs.mkdirSync(dir, {recursive:true});
const checks = [];
async function check(name, test) {
  const start = Date.now();
  try {
    const evidence = await test();
    checks.push({ name, pass:true, ms: Date.now()-start, ...evidence });
    console.log("PASS", name, Date.now()-start, "ms");
  } catch (err) {
    checks.push({ name, pass:false, ms: Date.now()-start, error:err.message });
    console.error("FAIL", name, err.message);
    process.exitCode = 1;
  }
}
const edge = await startChaosEdgeServer({ closeConnections: true });
async function config(settings) {
  const res = await fetch(edge.origin + "/__chaos__/config", {method:"POST", body:JSON.stringify(settings)});
  assert.equal(res.status, 200);
  await res.text();
}
const metrics = async () => (await fetch(edge.origin + "/__chaos__/metrics")).json();
let link, chrome, dist;
try {
  link = await startKernelLink(edge.port);
  chrome = await launchChrome({ extraArgs:["--disable-background-networking","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  const { cdp } = chrome;
  await cdp.send("Network.setBlockedURLs", { urls:["https://*","http://linux.do/*"] });
  assert.equal(await openLivePage(cdp, link.url), null);
  for (const profile of ["clean","slow","loss","narrow","switch"]) {
    const route = await link.command(profile);
    const dev = "c" + route.link;
    for (const [scenario, fault, expected, detail] of [
      ["read", {}, 5, "PASS"],
      ["rate", {discourse429Remaining:1}, 2, "HTTP 429, rate limited"],
      ["challenge429", {cf429Remaining:1}, 2, "HTTP 429, cf-mitigated=challenge"],
      ["chat403", {chatReadChallengesRemaining:1}, 5, "HTTP 403, cf-mitigated=challenge"],
    ]) {
      await check(profile + "/" + scenario, async () => {
        await config({cf429Remaining:0, discourse429Remaining:0, chatReadChallengesRemaining:0, ...fault});
        const start = (await metrics()).totalRequests;
        const before = (await link.command("stats"))[dev];
        const steps = await checkLiveSession(cdp, link.url, () => pause(30));
        const after = (await link.command("stats"))[dev];
        const records = (await metrics()).requests.slice(start);
        assert.equal(steps.length, expected, JSON.stringify(steps));
        assert.equal(records.length, expected, "Unexpected retries on the wire");
        assert(steps.slice(0,-1).every(s => s.status === "PASS"));
        if (detail === "PASS") assert.equal(steps.at(-1).status, "PASS");
        else {
          assert.equal(steps.at(-1).status, "BLOCKED");
          assert(steps.at(-1).summary.startsWith(detail), steps.at(-1).summary);
        }
        assert(after.packets > before.packets, "No packets on selected interface: " + dev);
        return { route, steps, sent:after.packets-before.packets, drops:after.drops-before.drops,
          wire: records.map(({method,pathname,status}) => ({method,pathname,status})) };
      });
    }
  }

  await check("desktop/blackout-reconnect", async () => {
    await config({cf429Remaining:0, discourse429Remaining:0, chatReadChallengesRemaining:0});
    await link.command("clean");
    let attempts = 0;
    const start = (await metrics()).totalRequests;
    const before = await link.command("stats");
    dist = await startDistChaosServer(link.url, edge.origin, {forward: async (url, opts) => {
      const isList = new URL(url).pathname === "/chat/api/me/channels";
      if (isList && ++attempts === 1) await link.command("blackout");
      return fetch(url, { ...opts, signal:AbortSignal.timeout(12000), headers:{...opts.headers, connection:"close"} });
    }});
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {source:buildBridgeInitScript()});
    await cdp.send("Page.navigate", {url:dist.origin});
    const wait = (expr, label) => cdp.waitFor(expr, {timeoutMs:18000, label});
    const click = async text => {
      const button = `[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(text)})`;
      await wait(`!!${button}`, text);
      await cdp.eval(button + ".click()");
    };
    await wait('document.body?.innerText.includes("Chaos Lab 测试主题") && !!document.querySelector(".lindo-reader-scroll")', "feed and reader");
    await click("消息");
    await click("聊天");
    await wait('document.body.innerText.includes("暂时无法加载会话")', "chat transport failure");
    assert.equal(attempts, 1);
    const offline = await link.command("stats");
    assert(offline.c0.drops > before.c0.drops, "The kernel did not drop any packets");
    await link.command("switch");
    await cdp.eval('window.dispatchEvent(new Event("online"));window.dispatchEvent(new Event("online"))');
    await wait('!!document.querySelector(".chat-room")', "reconnected channels");
    assert.equal(attempts, 2, "Only one reload expected after reconnect");
    await cdp.eval('document.querySelector(".chat-room").click()');
    await wait('!!document.querySelector(".chat-log article")', "chat history");
    await cdp.eval('document.querySelector(\'[aria-label="刷新聊天"]\').click()');
    await wait('document.querySelector(\'[aria-label="刷新聊天"]\')?.disabled === false && document.querySelectorAll(".chat-log article").length === 1', "refresh without duplicates");
    const results = await metrics();
    const calls = results.requests.slice(start).filter(r=>r.pathname.startsWith("/chat/"));
    assert.equal(calls.filter(r=>r.kind==="chat_list_ok").length, 1);
    assert.equal(calls.filter(r=>r.kind==="chat_history_ok").length, 2);
    assert.equal(results.chatSendCount,0);
    assert.equal(results.verifyPasses,0);
    const recovered = await link.command("stats");
    assert(recovered.c1.packets > offline.c1.packets);
    await cdp.screenshot(path.join(dir,"chat-after-reconnect.png"));
    return {attempts, before, offline, recovered, sends:results.chatSendCount, verify:results.verifyPasses};
  });
} finally {
  fs.writeFileSync(path.join(dir,"report.json"), JSON.stringify({
    coverage:"Linux netns + netem, Chrome API checks and built Desktop UI with fixture server and simulated IPC",
    passed:checks.filter(c=>c.pass).length, failed:checks.filter(c=>!c.pass).length, checks
  },null,2));
  await chrome?.close();
  await dist?.close();
  await edge.close();
  await link?.close();
}
