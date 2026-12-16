#!/usr/bin/env node
// Deterministic animated-avatar fixture. Counts are gates, trace events are observations.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import path from "node:path";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";
import { startChaosEdgeServer } from "../network-chaos-lab/chaos-edge.mjs";
import { buildBridgeInitScript, startDistChaosServer } from "./run-desktop-e2e.mjs";

// Two solid colours at 10 fps. An image per post exercises the real <img> lifecycle.
const gif = Buffer.from("474946383961010001008000002776abf0ae25" +
  "21ff0b4e45545343415045322e300301000000" +
  "21f904000a0000002c0000000001000100000202440100" +
  "21f904000a0000002c00000000010001000002024c01003b", "hex").toString("base64");
const edge = await startChaosEdgeServer();
async function forward(url, opts) {
  const res = await fetch(url, opts);
  if (new URL(url).pathname !== "/t/711.json") return res;
  const data = await res.json();
  for (const p of data.post_stream.posts) {
    p.primary_group_name = "g-merchant";
    p.animated_avatar = "/user_avatar/linux.do/motion/96/" + p.id + ".gif";
  }
  return Response.json(data);
}
async function measure(build, dir) {
  const dist = await startDistChaosServer(edge.origin, edge.origin, {forward, distDir:dir});
  const chrome = await launchChrome({extraArgs:["--disable-background-networking","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
  try {
    const {cdp} = chrome;
    const source = buildBridgeInitScript({enableAnimations:true}) + `
      window.avatarRequests=0;
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
        if (cmd === "site_fetch_media" && args.url.endsWith(".gif")) {
          window.avatarRequests++;
          return Promise.resolve({status:200, contentType:"image/gif", dataBase64:"${gif}"});
        }
        return invoke(cmd,args);
      };`;
    await cdp.send("Network.setBlockedURLs",{urls:["https://*"]});
    await cdp.send("Page.addScriptToEvaluateOnNewDocument",{source});
    await cdp.send("Page.navigate",{url:dist.origin});
    const targets = 'document.querySelectorAll(".lindo-reader-scroll .lindo-avatar-wrap")';
    await cdp.waitFor(targets+".length >= 3",{label:"reader avatars"});
    await pause(1500);
    const snapshot = () => cdp.eval(`({
      avatars:${targets}.length, requests:window.avatarRequests,
      images:document.querySelectorAll(".lindo-avatar-anim").length,
      halos:document.querySelectorAll(".lindo-avatar-halo").length
    })`);
    const idle = await snapshot();
    let frames = 0, paints = 0;
    cdp.on("Tracing.dataCollected", ({value}) => {
      for (const e of value) {
        if (e.name === "DrawFrame") frames++;
        if (e.name === "Paint") paints++;
      }
    });
    const done = new Promise(resolve => cdp.on("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.start", {categories:"devtools.timeline,disabled-by-default-devtools.timeline.frame"});
    await pause(3000);
    await cdp.send("Tracing.end");
    await done;
    const point = await cdp.eval(`(() => {
      for (const el of ${targets}) {
        const {left,top,width,height}=el.getBoundingClientRect();
        const x=left+width/2, y=top+height/2;
        if (el.contains(document.elementFromPoint(x,y))) return {x,y};
      }
    })()`);
    assert(point,"No visible avatar");
    await cdp.send("Input.dispatchMouseEvent",{type:"mouseMoved",...point});
    await pause(500);
    const hover = await snapshot();
    await pause(5100);
    const parked = await snapshot();
    console.log(JSON.stringify({build,idle,frames,paints,hover,parked}));
    if (build === "current") {
      assert.equal(idle.requests + idle.images + idle.halos,0);
      assert.equal(hover.images,1);
      assert.equal(hover.halos,1);
      assert.equal(parked.images + parked.halos,0);
      assert.equal(parked.requests,1);
    }
  } finally { await chrome.close(); await dist.close(); }
}
try {
  if (process.argv[2]) await measure("baseline",path.resolve(process.argv[2]));
  await measure("current");
} finally { await edge.close(); }
