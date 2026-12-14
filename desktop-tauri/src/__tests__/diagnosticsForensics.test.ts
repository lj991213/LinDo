// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDiagReport,
  clearDiagEntries,
  diagLog,
  formatLast10sApiTraffic,
  getDiagEntries,
  normalizeApiPathForDiag,
  recordApiTraffic,
  recordDiagBreadcrumb,
  redactDiagText,
} from "../lib/diagnostics";

describe("Desktop diagnostics forensics & strict privacy redaction", () => {
  afterEach(() => {
    clearDiagEntries();
  });

  it("redacts emails, JWTs, search queries, tokens, and hashes username in report header", () => {
    const raw =
      "GET https://linux.do/search.json?q=secret_query&email=alice@example.com " +
      "contact bob@linux.do " +
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U " +
      "cf_clearance=live_cf_val";
    const safe = redactDiagText(raw);
    expect(safe).not.toContain("secret_query");
    expect(safe).not.toContain("alice@example.com");
    expect(safe).not.toContain("bob@linux.do");
    expect(safe).not.toContain("dozjgNryP4J3jVmNHl0w5N");
    expect(safe).not.toContain("live_cf_val");
    expect(safe).toContain("<REDACTED_JWT>");
    expect(safe).toContain("<REDACTED_EMAIL>");

    expect(normalizeApiPathForDiag("https://linux.do/t/my-secret-slug/12345/42.json?q=abc")).toBe(
      "/t/:id/:floor.json"
    );
    expect(normalizeApiPathForDiag("https://linux.do/u/alice_real/summary.json")).toBe(
      "/u/:user/summary.json"
    );

    const report = buildDiagReport("1.1.58-beta.1", true, "ALL", null, "alice_real");
    expect(report).toContain("Authorized (user#");
    expect(report).not.toContain("alice_real");
  });

  it("retains distinct login and verification stages even within one fold window", () => {
    for (const state of ["previous_document", "interstitial", "forum"]) {
      diagLog("INFO", "AUTH", "SiteWindow", "安全确认窗口页面状态", JSON.stringify({state}));
    }
    expect(getDiagEntries("AUTH").map(e => JSON.parse(e.detail!).state)).toEqual([
      "forum", "interstitial", "previous_document",
    ]);
  });

  it("folds consecutive duplicate entries within 30s so root causes are not evicted", () => {
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429");
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429");
    diagLog("WARN", "NETWORK", "RateLimit", "GET /latest.json -> HTTP 429");

    const entries = getDiagEntries("NETWORK");
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toContain("[x3 in 30s]");
  });

  it("records normalized traffic window, breadcrumbs, and native bridge ring in report", () => {
    recordDiagBreadcrumb("Nav", "openTopic(hasTargetFloor=true)");
    recordApiTraffic("GET", "https://linux.do/t/private-title/77777.json", 200, 140, "fg", false);
    recordApiTraffic("GET", "https://linux.do/latest.json", 429, 85, "fg", false);

    const trail = formatLast10sApiTraffic();
    expect(trail).toContain("GET /t/:id.json->200");
    expect(trail).toContain("GET /latest.json->429");
    expect(trail).not.toContain("private-title");
    expect(trail).not.toContain("77777");

    const report = buildDiagReport("1.1.58-beta.1", true, "ALL", {
      os: "windows",
      arch: "x86_64",
      originReady: true,
      verifying: false,
      bootstrapChallenged: false,
      cfAttentionNotified: false,
      hasCookieT: true,
      hasForumSession: true,
      hasCfClearance: true,
      savedAccountsCount: 1,
      rateLimitRemainMs: 0,
      fgChallengeRemainMs: 0,
      bgChallengeRemainMs: 0,
      mediaCooldownRemainMs: 0,
      challenge429Streak: 0,
      mediaCacheEntries: 0,
      mediaCacheBytes: 0,
      nativeDiagRing: ["[2026-12-10T06:00:00.000Z] [INFO] [SYSTEM/EchBoot] early native boot event"],
    });

    expect(report).toContain("ClientEnv    :");
    expect(report).toContain("Traffic(60s) : total=2 (2xx=1, 429=1");
    expect(report).toContain("--- Native Bridge Ring (last 1) ---");
    expect(report).toContain("early native boot event");
    expect(report).toContain("--- Recent Breadcrumbs (last 1) ---");
    expect(report).toContain("openTopic(hasTargetFloor=true)");
  });
});
