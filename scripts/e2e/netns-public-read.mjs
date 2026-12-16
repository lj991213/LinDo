#!/usr/bin/env node
// Opt-in, two anonymous reads through the user's existing local HTTP proxy.
// No browser profile, cookies, retries, redirects, writes or TLS interception.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { startKernelLink } from "./netns-lab.mjs";

const port = Number(process.env.LINDO_LAB_LOCAL_PROXY_PORT);
assert(Number.isInteger(port) && port > 0 && port < 65536, "Specify the existing loopback HTTP proxy port");
const link = await startKernelLink(port);
try {
  let target = "/latest.json?no_definitions=true";
  for (const profile of ["slow", "switch"]) {
    const route = await link.command(profile);
    const dev = "c" + route.link;
    const before = (await link.command("stats"))[dev];
    const { stdout } = await promisify(execFile)("curl", [
      "--disable", "--silent", "--show-error", "--max-time", "25", "--proxy", link.url,
      "--proto", "=https", "--header", "Accept: application/json", "--header", "Discourse-Background: true",
      "--write-out", "\n%{http_code} %{time_total} %{ssl_verify_result} %header{cf-mitigated}",
      "https://linux.do" + target,
    ], { env:{PATH:process.env.PATH}, maxBuffer: 8*1024*1024 });
    const split = stdout.lastIndexOf("\n");
    const [status, seconds, tls, marker] = stdout.slice(split+1).trim().split(" ");
    const after = (await link.command("stats"))[dev];
    const evidence = {profile, resource:profile === "slow" ? "feed" : "topic",
      status:Number(status), seconds:Number(seconds), verified:tls === "0",
      challenge:marker?.toLowerCase()==="challenge", packets:after.packets-before.packets};
    if (status !== "200" || evidence.challenge || !evidence.verified || !evidence.packets) {
      console.log(JSON.stringify({...evidence, result:"STOP"}));
      process.exitCode=1;
      break;
    }
    const data = JSON.parse(stdout.slice(0,split));
    if (profile === "slow") {
      const first = data.topic_list?.topics?.find(t => !t.pinned && t.visible !== false &&
        t.archetype === "regular" && Number.isSafeInteger(t.id) && t.id > 0);
      assert(first, "No public topic available");
      target = "/t/" + first.id + ".json?track_visit=false";
    } else {
      assert(target === "/t/" + data.id + ".json?track_visit=false" &&
        data.post_stream?.posts?.some(p => typeof p?.cooked === "string" && p.cooked.trim()), "Topic mismatch");
    }
    console.log(JSON.stringify({...evidence, result:"PASS"}));
    if (profile === "slow") await pause(5000);
  }
} catch {
  console.log(JSON.stringify({result:"STOP", reason:"Transport failed or unexpected response. No retry."}));
  process.exitCode=1;
} finally {
  await link.close();
}
