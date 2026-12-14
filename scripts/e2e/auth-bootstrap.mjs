#!/usr/bin/env node
/**
 * Isolated Persistent-Auth Bootstrapper for Lindo E2E Tests.
 *
 * Manages a dedicated Chrome profile (`~/.lindo-e2e-profile` by default, or
 * `LINDO_E2E_PROFILE_DIR`) completely isolated from the user's personal browser
 * and personal Lindo app data.
 *
 * Security / compliance:
 *  - Never automates, solves, or bypasses Cloudflare Turnstile / CAPTCHAs.
 *  - The human user completes initial web login & any site verification in a
 *    visible browser window once; subsequent E2E runs reuse the saved profile.
 *  - Only stores non-secret session metadata (`session-meta.json`); cookies stay
 *    encrypted inside Chrome's isolated profile storage.
 *
 * Usage:
 *   node scripts/e2e/auth-bootstrap.mjs             # Open visible browser to sign in once
 *   node scripts/e2e/auth-bootstrap.mjs --check     # Check persisted session headlessly
 *   node scripts/e2e/auth-bootstrap.mjs --reset     # Wipe isolated test profile
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launchChrome } from "../network-chaos-lab/cdp-client.mjs";

const DEFAULT_PROFILE_DIR = process.env.LINDO_E2E_PROFILE_DIR
  ? path.resolve(process.env.LINDO_E2E_PROFILE_DIR)
  : path.join(os.homedir(), ".lindo-e2e-profile");

const META_PATH = path.join(DEFAULT_PROFILE_DIR, "session-meta.json");
const SITE_ORIGIN = process.env.LINDO_E2E_ORIGIN || "https://linux.do";

function parseArgs(argv) {
  return {
    check: argv.includes("--check"),
    reset: argv.includes("--reset"),
    timeoutSec: (() => {
      const i = argv.indexOf("--timeout");
      return i >= 0 && argv[i + 1] ? Math.max(30, Number(argv[i + 1]) || 300) : 300;
    })(),
  };
}

async function probeSessionInTab(cdp) {
  return cdp.eval(`(async () => {
    try {
      const res = await fetch(${JSON.stringify(`${SITE_ORIGIN}/session/current.json`)}, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      const cf = (res.headers.get("cf-mitigated") || "").toLowerCase();
      if (cf.includes("challenge") || ct.includes("text/html")) {
        return { state: "CHALLENGE_REQUIRED", status: res.status };
      }
      if (!res.ok) return { state: "LOGGED_OUT", status: res.status };
      const data = await res.json();
      const user = data && data.current_user;
      if (user && user.username) {
        return {
          state: "AUTHORIZED",
          status: res.status,
          username: user.username,
          userId: user.id,
          trustLevel: user.trust_level ?? 0,
        };
      }
      return { state: "LOGGED_OUT", status: res.status };
    } catch (err) {
      return { state: "ERROR", error: String(err && err.message || err) };
    }
  })()`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.reset) {
    if (fs.existsSync(DEFAULT_PROFILE_DIR)) {
      fs.rmSync(DEFAULT_PROFILE_DIR, { recursive: true, force: true });
      console.log(`[e2e-auth] Cleared isolated profile: ${DEFAULT_PROFILE_DIR}`);
    } else {
      console.log(`[e2e-auth] Profile already clean: ${DEFAULT_PROFILE_DIR}`);
    }
    return;
  }

  if (args.check) {
    if (!fs.existsSync(DEFAULT_PROFILE_DIR)) {
      console.log(`[e2e-auth] No profile found at ${DEFAULT_PROFILE_DIR}. Run without --check to sign in.`);
      process.exitCode = 2;
      return;
    }
    const chrome = await launchChrome({
      headless: true,
      userDataDir: DEFAULT_PROFILE_DIR,
      startUrl: `${SITE_ORIGIN}/about`,
    });
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const probe = await probeSessionInTab(chrome.cdp);
      console.log(`[e2e-auth] Session check (${SITE_ORIGIN}): ${JSON.stringify(probe)}`);
      if (probe.state === "AUTHORIZED") {
        fs.writeFileSync(
          META_PATH,
          JSON.stringify(
            {
              origin: SITE_ORIGIN,
              username: probe.username,
              userId: probe.userId,
              trustLevel: probe.trustLevel,
              checkedAt: new Date().toISOString(),
              profileDir: DEFAULT_PROFILE_DIR,
            },
            null,
            2
          ),
          "utf8"
        );
      } else {
        process.exitCode = probe.state === "CHALLENGE_REQUIRED" ? 3 : 2;
      }
    } finally {
      await chrome.close();
    }
    return;
  }

  // Interactive first-time login & human verification
  console.log(`[e2e-auth] Launching isolated Chrome profile at: ${DEFAULT_PROFILE_DIR}`);
  console.log(`[e2e-auth] Please complete login (and any site verification if shown) on ${SITE_ORIGIN}.`);
  console.log(`[e2e-auth] Waiting up to ${args.timeoutSec}s...`);

  const chrome = await launchChrome({
    headless: false,
    userDataDir: DEFAULT_PROFILE_DIR,
    windowSize: "1120,780",
    startUrl: `${SITE_ORIGIN}/login`,
  });

  try {
    const deadline = Date.now() + args.timeoutSec * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      const url = await chrome.cdp.eval("location.href").catch(() => "");
      if (!String(url).startsWith(SITE_ORIGIN)) continue;
      const probe = await probeSessionInTab(chrome.cdp).catch(() => ({ state: "PENDING" }));
      if (probe.state === "AUTHORIZED") {
        const meta = {
          origin: SITE_ORIGIN,
          username: probe.username,
          userId: probe.userId,
          trustLevel: probe.trustLevel,
          authorizedAt: new Date().toISOString(),
          profileDir: DEFAULT_PROFILE_DIR,
        };
        fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2), "utf8");
        console.log(`[e2e-auth] Authorized as @${probe.username} (TL${probe.trustLevel}). Session persisted!`);
        return;
      }
    }
    throw new Error(`Timed out after ${args.timeoutSec}s waiting for interactive login.`);
  } finally {
    await chrome.close();
  }
}

main().catch((err) => {
  console.error(`[e2e-auth] ${err?.message || err}`);
  process.exit(1);
});
