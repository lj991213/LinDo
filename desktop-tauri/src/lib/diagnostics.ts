import { redactLegacyHost } from "./featureRoutes";
import { invoke } from "@tauri-apps/api/core";
import { getVersion as getTauriAppVersion } from "@tauri-apps/api/app";
import type { DiagRuntimeSnapshot } from "./types";

export const DESKTOP_APP_VERSION = "1.1.62-beta.8";

export type DiagCategory = "NETWORK" | "AUTH" | "ERROR" | "SYSTEM";
export type DiagLevel = "INFO" | "WARN" | "ERROR";

export interface DiagEntryMeta {
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  note?: string;
}

export interface DiagEntry extends DiagEntryMeta {
  id: number;
  timestampIso: string;
  level: DiagLevel;
  category: DiagCategory;
  tag: string;
  summary: string;
  detail?: string;
}

const STORAGE_KEY = "lindo_desktop_diag_v1";
const BREADCRUMBS_STORAGE_KEY = "lindo_desktop_diag_breadcrumbs_v1";
const MAX_ENTRIES = 1200;
const MAX_PERSISTED_ENTRIES = 400;
const MAX_PERSISTED_BREADCRUMBS = 20;
const PERSIST_DEBOUNCE_MS = 1500;
const DUPLICATE_FOLD_WINDOW_MS = 30_000;
const MAX_TRAFFIC_SAMPLES = 120;
const MAX_BREADCRUMBS = 40;

const SENSITIVE_PATTERNS: Array<[RegExp, string]> = [
  [/\b(_t|_rt|authentication_data|_forum_session|cf_clearance|__cf_bm|_cfuvid|cf_chl_rc_i|cf_chl_rc_ni|cf_chl_rc_m)\s*=\s*([^;\r\n"'\s&]+)/gi, "$1=<REDACTED>"],
  [/\b(User-Api-Key|X-CSRF-Token|Authorization|Set-Cookie|Cookie)\s*:\s*([^\r\n;]+)/gi, "$1: <REDACTED>"],
  [/\b(Bearer)\s+([A-Za-z0-9._\-+/=]+)/gi, "$1 <REDACTED>"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<REDACTED_JWT>"],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "<REDACTED_EMAIL>"],
  [/(\/session\/otp\/)([^/?#\s"']+)/gi, "$1<REDACTED_OTP>"],
  [/(\/(?:Users|home)\/)([^/\s"'`<>]+)/g, "$1<REDACTED_USER>"],
  [/([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\s"'`<>]+)/gi, "$1<REDACTED_USER>"],
  [/(\/(?:u|users|follow)\/)([A-Za-z0-9._%-]+)\.json\b/gi, "$1<REDACTED_USER>.json"],
  [/(\/(?:u|users|follow)\/)([A-Za-z0-9._%-]+)/gi, "$1<REDACTED_USER>"],
  [/(\/user_avatar\/[^/\s"'?#]+\/)([^/\s"'?#]+)/gi, "$1<REDACTED_USER>"],
  [/(^|[\s([{"'，。：:])@(?![A-Za-z0-9_-]+\/)([A-Za-z0-9][A-Za-z0-9._-]{1,39})\b/g, "$1@<REDACTED_USER>"],
  [
    /([?&](?:payload|oneTimePassword|one_time_password|public_key|nonce|api_key|user_api_key|token|csrf|password|secret|q|term|search|query|email|login|username)=)([^&#\s"']+)/gi,
    "$1<REDACTED>",
  ],
];

function shortPrivacyHash(raw: string): string {
  let h = 0x811c9dc5;
  const input = `lindo-diag:${raw.trim().toLowerCase()}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

export function normalizeApiPathForDiag(rawUrl: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "/";
  let host = "";
  let pathname = trimmed.split("?")[0].split("#")[0] || "/";
  try {
    const u = new URL(trimmed, "https://linux.do");
    host = u.hostname.toLowerCase();
    pathname = u.pathname || "/";
  } catch {
    // keep fallback pathname
  }
  if (/\/message-bus\//i.test(pathname)) {
    pathname = "/message-bus/:cid/poll";
  } else if (/\/session\/otp\//i.test(pathname)) {
    pathname = "/session/otp/:otp";
  } else {
    pathname = pathname
      .replace(/^\/t\/[^/]+\/\d+(\/\d+)?(\.json)?$/i, (_m, fl, ext) => `/t/:id${fl ? "/:floor" : ""}${ext || ""}`)
      .replace(/^\/t\/\d+(\/\d+)?(\.json)?$/i, (_m, fl, ext) => `/t/:id${fl ? "/:floor" : ""}${ext || ""}`)
      .replace(
        /^\/(u|users|follow)\/([^/]+?)(\.json)?(\/.*)?$/i,
        (_m, p, _u, ext, rest) => `/${p.toLowerCase()}/:user${ext || ""}${rest || ""}`
      )
      .replace(/\/\d+(?=[/.]|$)/g, "/:id");
  }
  const hostPrefix = host && host !== "linux.do" && host !== "www.linux.do" ? host : "";
  return `${hostPrefix}${pathname}`.slice(0, 96);
}

export function redactDiagText(raw: string): string {
  if (!raw) return "";
  let out = redactLegacyHost(raw);
  out = out.replace(/lindo:\/\/\/?qr-login\?[^\s"']+/gi, (match) =>
    match.replace(/([?&](?:k|o)=)([^&#\s"']+)/gi, "$1<REDACTED>")
  );
  for (const [re, rep] of SENSITIVE_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

export const sanitizeDiagText = redactDiagText;

let resolvedRuntimeAppVersion: string | null = null;
let runtimeVersionPromise: Promise<string> | null = null;

export function resolveRuntimeAppVersion(): Promise<string> {
  if (resolvedRuntimeAppVersion) return Promise.resolve(resolvedRuntimeAppVersion);
  if (runtimeVersionPromise) return runtimeVersionPromise;
  runtimeVersionPromise = Promise.resolve()
    .then(() => getTauriAppVersion())
    .then((ver) => {
      const clean = typeof ver === "string" ? ver.trim() : "";
      if (clean) {
        resolvedRuntimeAppVersion = clean;
        return clean;
      }
      return DESKTOP_APP_VERSION;
    })
    .catch(() => DESKTOP_APP_VERSION);
  return runtimeVersionPromise;
}

export function getEffectiveDesktopAppVersion(explicitVersion?: string | null): string {
  const clean = explicitVersion?.trim();
  if (clean && clean !== DESKTOP_APP_VERSION) {
    return clean;
  }
  return resolvedRuntimeAppVersion || clean || DESKTOP_APP_VERSION;
}

export function resetRuntimeAppVersionForTest(): void {
  resolvedRuntimeAppVersion = null;
  runtimeVersionPromise = null;
}

interface ApiTrafficSample {
  ts: number;
  method: string;
  normPath: string;
  status: number;
  durationMs: number;
  lane: "fg" | "bg";
  isChallenge: boolean;
}

interface DiagBreadcrumb {
  ts: number;
  tsIso: string;
  tag: string;
  action: string;
}

let nextId = Date.now();
let memoryEntries: DiagEntry[] | null = null;
let breadcrumbsLoaded = false;
const listeners = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let diagUnloadHookInstalled = false;
const memoryCollectors = new Map<string, () => Record<string, number>>();
let uiSettingsCollector: (() => string) | null = null;
const apiTrafficRing: ApiTrafficSample[] = [];
const diagBreadcrumbs: DiagBreadcrumb[] = [];
let lastFoldMeta: {
  entryId: number;
  windowStartMs: number;
  baseSummary: string;
  key: string;
  count: number;
} | null = null;

function ensureBreadcrumbsLoaded(): DiagBreadcrumb[] {
  if (breadcrumbsLoaded) return diagBreadcrumbs;
  breadcrumbsLoaded = true;
  try {
    if (typeof localStorage === "undefined") return diagBreadcrumbs;
    const raw = localStorage.getItem(BREADCRUMBS_STORAGE_KEY);
    if (!raw) return diagBreadcrumbs;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed.slice(-MAX_PERSISTED_BREADCRUMBS)) {
        if (
          item &&
          typeof item.ts === "number" &&
          typeof item.tsIso === "string" &&
          typeof item.tag === "string" &&
          typeof item.action === "string"
        ) {
          diagBreadcrumbs.push({
            ts: item.ts,
            tsIso: item.tsIso,
            tag: item.tag.slice(0, 28),
            action: redactDiagText(item.action).slice(0, 160),
          });
        }
      }
      if (diagBreadcrumbs.length > MAX_BREADCRUMBS) {
        diagBreadcrumbs.splice(0, diagBreadcrumbs.length - MAX_BREADCRUMBS);
      }
    }
  } catch {
    // ignore corrupted breadcrumb cache
  }
  return diagBreadcrumbs;
}

export function setUiSettingsCollector(collector: (() => string) | null): void {
  uiSettingsCollector = collector;
}

function formatRecentBreadcrumbsBlock(maxItems = 15): string {
  const list = ensureBreadcrumbsLoaded();
  if (list.length === 0) return "";
  const slice = list.slice(-maxItems);
  return (
    `recent_breadcrumbs(${slice.length}):\n` +
    slice.map((b) => `  [${b.tsIso}] [${b.tag}] ${b.action}`).join("\n")
  );
}

function normalizeSummaryForFoldKey(summary: string): string {
  return summary.replace(/\b\d+(?:\.\d+)?ms\b/gi, "<ms>");
}

function stripFoldSuffix(summary: string): string {
  return summary.replace(/\s+\[x\d+ in 30s\]$/, "").trim();
}

function parseNativeRingLine(line: string): {
  tsMs: number | null;
  level: string;
  category: string;
  tag: string;
  summary: string;
} | null {
  const m = line.match(/^\[([^\]]+)\]\s+\[([A-Z]+)\]\s+\[([^/\]]+)\/([^\]]+)\]\s+([\s\S]+)$/);
  if (!m) return null;
  const [, tsRaw, level, category, tag, rest] = m;
  const parsedTs = Date.parse(tsRaw);
  const summaryPart = rest.split(" | ")[0]?.trim() || rest.trim();
  return {
    tsMs: Number.isFinite(parsedTs) ? parsedTs : null,
    level,
    category,
    tag,
    summary: summaryPart,
  };
}

export function recordApiTraffic(
  method: string,
  url: string,
  status: number,
  durationMs: number,
  lane: "fg" | "bg" = "fg",
  isChallenge = false
): void {
  apiTrafficRing.push({
    ts: Date.now(),
    method: (method || "GET").toUpperCase().slice(0, 12),
    normPath: normalizeApiPathForDiag(url),
    status,
    durationMs: Math.max(0, Math.round(durationMs)),
    lane,
    isChallenge,
  });
  if (apiTrafficRing.length > MAX_TRAFFIC_SAMPLES) {
    apiTrafficRing.splice(0, apiTrafficRing.length - MAX_TRAFFIC_SAMPLES);
  }
}

export function summarizeRecentApiTraffic(windowMs = 60_000): string | null {
  const now = Date.now();
  const recent = apiTrafficRing.filter((s) => now - s.ts >= 0 && now - s.ts <= windowMs);
  if (recent.length === 0) return null;
  let ok2xx = 0;
  let r429 = 0;
  let chl = 0;
  let r5xx = 0;
  let ioErr = 0;
  let bg = 0;
  let totalMs = 0;
  let maxMs = 0;
  const counts = new Map<string, number>();
  for (const s of recent) {
    if (s.status >= 200 && s.status < 300 && !s.isChallenge) ok2xx++;
    if (s.status === 429) r429++;
    if (s.isChallenge) chl++;
    if (s.status >= 500 && s.status < 600) r5xx++;
    if (s.status <= 0) ioErr++;
    if (s.lane === "bg") bg++;
    totalMs += s.durationMs;
    if (s.durationMs > maxMs) maxMs = s.durationMs;
    const key = `${s.method} ${s.normPath}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const avgMs = Math.round(totalMs / recent.length);
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]) => `${k}x${v}`)
    .join(", ");
  return `total=${recent.length} (2xx=${ok2xx}, 429=${r429}, chl=${chl}, 5xx=${r5xx}, err=${ioErr}, bg=${bg}, avg=${avgMs}ms, max=${maxMs}ms) top=[${top}]`;
}

export function formatLast10sApiTraffic(windowMs = 10_000, maxItems = 12): string | null {
  const now = Date.now();
  const recent = apiTrafficRing
    .filter((s) => now - s.ts >= 0 && now - s.ts <= windowMs)
    .slice(-maxItems);
  if (recent.length === 0) return null;
  return recent
    .map((s) => {
      const ageSec = (Math.max(0, now - s.ts) / 1000).toFixed(1);
      const flags = `${s.isChallenge ? ",chl" : ""}${s.lane === "bg" ? ",bg" : ""}`;
      return `-${ageSec}s ${s.method} ${s.normPath}->${s.status}(${s.durationMs}ms${flags})`;
    })
    .join("; ");
}

export function recordDiagBreadcrumb(tag: string, action: string): void {
  const list = ensureBreadcrumbsLoaded();
  const cleanTag = (tag || "UI").replace(/[|\r\n]/g, "/").trim().slice(0, 28) || "UI";
  const cleanAction = redactDiagText(action || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 160);
  if (!cleanAction) return;
  const now = Date.now();
  const prev = list[list.length - 1];
  if (prev && prev.tag === cleanTag && prev.action === cleanAction && now - prev.ts < 500) {
    return;
  }
  list.push({
    ts: now,
    tsIso: new Date(now).toISOString(),
    tag: cleanTag,
    action: cleanAction,
  });
  if (list.length > MAX_BREADCRUMBS) {
    list.splice(0, list.length - MAX_BREADCRUMBS);
  }
  scheduleDiagPersistenceOnly();
}

export const recordBreadcrumb = recordDiagBreadcrumb;

export function getDiagBreadcrumbs(): DiagBreadcrumb[] {
  return [...ensureBreadcrumbsLoaded()];
}

export function resetBreadcrumbsCacheForTest(): void {
  diagBreadcrumbs.length = 0;
  breadcrumbsLoaded = false;
}

let perfLongTaskCount = 0;
let perfLongTaskMaxMs = 0;
let perfLongTaskTotalMs = 0;

/**
 * Observes main-thread long tasks (>= 50ms) so exported diagnostic logs surface UI/typing jank
 * alongside native host CPU seconds and active animated avatar / halo DOM counts.
 */
export function observeRuntimePerf(): () => void {
  if (typeof PerformanceObserver === "undefined") {
    return () => {};
  }
  const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] })
    .supportedEntryTypes;
  if (Array.isArray(supported) && !supported.includes("longtask")) {
    return () => {};
  }
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const dur = Number(entry.duration) || 0;
        if (dur >= 50) {
          perfLongTaskCount += 1;
          perfLongTaskTotalMs += dur;
          if (dur > perfLongTaskMaxMs) perfLongTaskMaxMs = dur;
        }
      }
    });
    observer.observe({ type: "longtask", buffered: true } as PerformanceObserverInit);
    return () => {
      try {
        observer.disconnect();
      } catch {
        // ignore
      }
    };
  } catch {
    return () => {};
  }
}

export function resetRuntimePerfStatsForTest(): void {
  perfLongTaskCount = 0;
  perfLongTaskMaxMs = 0;
  perfLongTaskTotalMs = 0;
}

export function registerDiagMemoryCollector(
  name: string,
  collector: () => Record<string, number>
): void {
  if (!name) return;
  memoryCollectors.set(name, collector);
}

export function collectClientMemorySummary(): string {
  const parts: string[] = [];
  if (typeof performance !== "undefined") {
    const mem = (performance as any).memory;
    if (mem && typeof mem.usedJSHeapSize === "number" && typeof mem.totalJSHeapSize === "number") {
      const usedMb = (mem.usedJSHeapSize / (1024 * 1024)).toFixed(1);
      const totalMb = (mem.totalJSHeapSize / (1024 * 1024)).toFixed(1);
      parts.push(`jsHeap=${usedMb}/${totalMb}MB`);
    }
  }
  if (typeof document !== "undefined") {
    const domNodes = document.getElementsByTagName("*").length;
    const imgs = document.getElementsByTagName("img").length;
    const videos = document.getElementsByTagName("video").length;
    const animAvatars = document.querySelectorAll(".lindo-avatar-anim").length;
    const halos = document.querySelectorAll(".lindo-avatar-halo").length;
    parts.push(`dom=${domNodes}(imgs=${imgs},videos=${videos},animAvatars=${animAvatars},halos=${halos})`);
  }
  parts.push(
    `longTasks=${perfLongTaskCount}(max=${Math.round(perfLongTaskMaxMs)}ms,total=${Math.round(perfLongTaskTotalMs)}ms)`
  );
  for (const [name, fn] of memoryCollectors.entries()) {
    try {
      const metrics = fn();
      const kv = Object.entries(metrics)
        .filter(([, v]) => Number.isFinite(v))
        .map(([k, v]) => {
          if (k.toLowerCase().endsWith("bytes")) {
            return `${k.slice(0, -5)}MB=${(v / (1024 * 1024)).toFixed(1)}`;
          }
          return `${k}=${v}`;
        })
        .join(",");
      if (kv) parts.push(`${name}[${kv}]`);
    } catch {
      // isolate collector errors
    }
  }
  return parts.join(" | ");
}

function ensureLoaded(): DiagEntry[] {
  if (memoryEntries !== null) return memoryEntries;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryEntries = parsed.slice(0, MAX_ENTRIES);
        return memoryEntries;
      }
    }
  } catch {
    // ignore corrupted cache
  }
  memoryEntries = [];
  return memoryEntries;
}

export function flushDiagPersistenceNow(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    if (memoryEntries) {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(memoryEntries.slice(0, MAX_PERSISTED_ENTRIES))
      );
    }
  } catch {
    // Trim oldest half if storage quota is tight
    try {
      if (memoryEntries && memoryEntries.length > 100) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryEntries.slice(0, 150)));
      }
    } catch {
      // ignore
    }
  }
  if (breadcrumbsLoaded) {
    try {
      localStorage.setItem(
        BREADCRUMBS_STORAGE_KEY,
        JSON.stringify(diagBreadcrumbs.slice(-MAX_PERSISTED_BREADCRUMBS))
      );
    } catch {
      // ignore storage quota errors
    }
  }
}

function ensureDiagUnloadHook(): void {
  if (!diagUnloadHookInstalled && typeof window !== "undefined") {
    diagUnloadHookInstalled = true;
    const flush = () => {
      if (persistTimer !== null) flushDiagPersistenceNow();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
  }
}

function scheduleDiagPersistenceOnly(): void {
  ensureDiagUnloadHook();
  if (persistTimer === null) {
    persistTimer = setTimeout(flushDiagPersistenceNow, PERSIST_DEBOUNCE_MS);
  }
}

function persistAndNotify(immediate = false): void {
  ensureDiagUnloadHook();
  if (immediate) {
    flushDiagPersistenceNow();
  } else if (persistTimer === null) {
    persistTimer = setTimeout(flushDiagPersistenceNow, PERSIST_DEBOUNCE_MS);
  }
  listeners.forEach((fn) => fn());
}

export function diagLog(
  level: DiagLevel,
  category: DiagCategory,
  tag: string,
  summary: string,
  detail?: string,
  meta?: DiagEntryMeta
): void {
  const list = ensureLoaded();
  const nowMs = Date.now();
  const safeSummary = redactDiagText(summary).slice(0, 360);
  const safeDetail = detail ? redactDiagText(detail).slice(0, 4000) : undefined;
  const foldKey = `${level}|${category}|${tag}|${normalizeSummaryForFoldKey(safeSummary)}`;
  if (
    lastFoldMeta &&
    lastFoldMeta.key === foldKey &&
    nowMs - lastFoldMeta.windowStartMs <= DUPLICATE_FOLD_WINDOW_MS &&
    list.length > 0 &&
    list[0].id === lastFoldMeta.entryId &&
    // Keep distinct response evidence (ray, route, request stage) during a burst.
    ((tag !== "SiteWindow" && ![403, 429].includes(meta?.status ?? 0)) || list[0].detail === safeDetail)
  ) {
    lastFoldMeta.count += 1;
    list[0] = {
      ...list[0],
      timestampIso: new Date(nowMs).toISOString(),
      summary: `${lastFoldMeta.baseSummary} [x${lastFoldMeta.count} in 30s]`.slice(0, 360),
    };
    persistAndNotify(false);
    return;
  }
  const entry: DiagEntry = {
    id: ++nextId,
    timestampIso: new Date(nowMs).toISOString(),
    level,
    category,
    tag,
    summary: safeSummary,
    detail: safeDetail,
    ...(meta?.method ? { method: meta.method.toUpperCase() } : {}),
    ...(meta?.path ? { path: redactDiagText(meta.path).slice(0, 260) } : {}),
    ...(typeof meta?.status === "number" ? { status: meta.status } : {}),
    ...(typeof meta?.durationMs === "number" ? { durationMs: Math.max(0, Math.round(meta.durationMs)) } : {}),
    ...(meta?.note ? { note: redactDiagText(meta.note).slice(0, 180) } : {}),
  };
  lastFoldMeta = {
    entryId: entry.id,
    windowStartMs: nowMs,
    baseSummary: safeSummary,
    key: foldKey,
    count: 1,
  };
  list.unshift(entry);
  if (list.length > MAX_ENTRIES) {
    list.length = MAX_ENTRIES;
  }
  persistAndNotify(level === "ERROR");
}

export function getDiagEntries(category?: DiagCategory | "ALL"): DiagEntry[] {
  const list = ensureLoaded();
  if (!category || category === "ALL") return [...list];
  if (category === "ERROR") {
    return list.filter(
      (e) => e.category === "ERROR" || e.level === "ERROR" || e.level === "WARN"
    );
  }
  return list.filter((e) => e.category === category);
}

export function clearDiagEntries(): void {
  void Promise.resolve()
    .then(() => invoke("clear_startup_log"))
    .catch(() => {});
  memoryEntries = [];
  apiTrafficRing.length = 0;
  diagBreadcrumbs.length = 0;
  breadcrumbsLoaded = false;
  lastFoldMeta = null;
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(BREADCRUMBS_STORAGE_KEY);
  } catch {
    // ignore
  }
  listeners.forEach((fn) => fn());
}

export function subscribeDiagEntries(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function fetchDiagRuntimeSnapshot(): Promise<DiagRuntimeSnapshot | null> {
  try {
    return await invoke<DiagRuntimeSnapshot>("get_diag_runtime_snapshot");
  } catch {
    return null;
  }
}

export const DIAGNOSTIC_RANGES = [
  [0, "全部时间"], [1, "近 1 小时"], [6, "近 6 小时"], [24, "近 24 小时"],
  [168, "近 7 天"], [720, "近 30 天"],
] as const;
export type DiagnosticHours = typeof DIAGNOSTIC_RANGES[number][0];

export function buildDiagReport(
  appVersion: string,
  isAuthorized: boolean,
  category?: DiagCategory | "ALL",
  snapshot?: DiagRuntimeSnapshot | null,
  username?: string | null,
  hours: DiagnosticHours = 0
): string {
  const now = Date.now();
  const from = now - hours * 3_600_000;
  const inRange = (ts: number | null) => !hours || (ts != null && ts >= from && ts <= now);
  const entries = getDiagEntries(category).filter(e => inRange(Date.parse(e.timestampIso)));
  const warnCount = entries.filter((e) => e.level === "WARN").length;
  const errCount = entries.filter((e) => e.level === "ERROR").length;
  const sessionLabel = isAuthorized
    ? username
      ? `Authorized (user#${shortPrivacyHash(username)})`
      : "Authorized"
    : "Guest";
  const screenInfo =
    typeof screen !== "undefined" ? `screen=${screen.width}x${screen.height}` : "";
  const hwInfo =
    typeof navigator !== "undefined"
      ? [
          typeof navigator.hardwareConcurrency === "number" ? `cores=${navigator.hardwareConcurrency}` : "",
          typeof (navigator as any).deviceMemory === "number" ? `ramGB=${(navigator as any).deviceMemory}` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  const themeMode =
    typeof document !== "undefined"
      ? document.documentElement.classList.contains("dark")
        ? "dark"
        : "light"
      : "unknown";
  const visState = typeof document !== "undefined" ? document.visibilityState || "unknown" : "unknown";
  const effectiveVersion = getEffectiveDesktopAppVersion(appVersion);
  let uiSettingsLine = "";
  if (uiSettingsCollector) {
    try {
      uiSettingsLine = redactDiagText(uiSettingsCollector() || "").trim();
    } catch {
      uiSettingsLine = "";
    }
  }
  const headerLines = [
    `=== Lindo Desktop Diagnostics Report ===`,
    `Version      : v${effectiveVersion}`,
    `ExportedAt   : ${new Date().toISOString()}`,
    `Platform     : ${snapshot ? `${snapshot.os} (${snapshot.arch})` : navigator.platform || "unknown"} · DPR ${window.devicePixelRatio || 1} · ${window.innerWidth}x${window.innerHeight} · ${navigator.onLine ? "Online" : "Offline"}`,
    `ClientEnv    : ${[screenInfo, hwInfo, `theme=${themeMode}`, `visibility=${visState}`].filter(Boolean).join(" · ")}`,
    ...(uiSettingsLine ? [`UiSettings   : ${uiSettingsLine}`] : []),
    `UserAgent    : ${redactDiagText(navigator.userAgent)}`,
    `Session      : ${sessionLabel}${snapshot ? ` · SavedAccounts=${snapshot.savedAccountsCount}` : ""}`,
  ];
  if (snapshot) {
    headerLines.push(
      `BridgeUA     : ${snapshot.bridgeUa ? redactDiagText(snapshot.bridgeUa) : "unknown"}`,
      `BridgeState  : originReady=${snapshot.originReady}, verifying=${snapshot.verifying}, bootChallenged=${snapshot.bootstrapChallenged}, cfAttention=${snapshot.cfAttentionNotified}`,
      ...(snapshot.echState?.supported ? [`ECH State    : ${snapshot.echState.diagLine}`] : []),
      `CookieFlags  : _t=${snapshot.hasCookieT}, _forum_session=${snapshot.hasForumSession}, cf_clearance=${snapshot.hasCfClearance}${snapshot.cfClearanceAgeSecs != null ? ` (age=${snapshot.cfClearanceAgeSecs}s)` : ""}`,
      `VerifyPolicy : round=${snapshot.verifyRound ?? 0}, pendingConnectionRound=${snapshot.pendingConnectionRound ?? "-"}, fails=${snapshot.verifyConsecutiveFailures ?? 0}, cooldownRemainMs=${snapshot.verifyCooldownRemainMs ?? 0}, ineffectiveBreaker=${Boolean(snapshot.verifyIneffectiveBreaker)}, chl429=${snapshot.chl429RecentCount ?? 0}, lastPassAge=${snapshot.lastPassAgeSecs != null ? `${snapshot.lastPassAgeSecs}s` : "none"}`,
      `GuardState   : rateLimitRemainMs=${snapshot.rateLimitRemainMs}, fgChallengeRemainMs=${snapshot.fgChallengeRemainMs}, bgChallengeRemainMs=${snapshot.bgChallengeRemainMs}, mediaCooldownRemainMs=${snapshot.mediaCooldownRemainMs}, pacer=${snapshot.pacerRatePerSec ?? 0}/s, gen=${snapshot.sessionGeneration ?? 1}`,
      `MediaCache   : entries=${snapshot.mediaCacheEntries}, bytes=${snapshot.mediaCacheBytes}`,
      ...(snapshot.memoryDiag ? [`WindowsMem   : ${snapshot.memoryDiag}`] : [])
    );
  }
  const clientMem = collectClientMemorySummary();
  if (clientMem) {
    headerLines.push(`ClientMemory : ${clientMem}`);
  }
  const trafficSummary = summarizeRecentApiTraffic();
  if (trafficSummary) {
    headerLines.push(`Traffic(60s) : ${trafficSummary}`);
  }
  headerLines.push(
    `Time range   : ${hours ? "last " + hours + "h" : "all retained"}`,
    `Entries      : ${entries.length} (filter=${category || "ALL"}, errors=${errCount}, warns=${warnCount})`,
    `Privacy      : All tokens, cookies, CSRF headers, emails, usernames, search queries and OTP payloads are automatically redacted.`,
    `========================================`,
    ""
  );

  if (snapshot?.startupLog && (!category || category === "ALL" || category === "SYSTEM")) {
    const startup = hours ? snapshot.startupLog.split(/\r?\n/)
      .filter(line => inRange(Date.parse(line.split(" ", 1)[0]))).join("\n") : snapshot.startupLog.trimEnd();
    if (startup) headerLines.push("Native startup", redactDiagText(startup), "");
  }
  if (snapshot?.nativeDiagRing && snapshot.nativeDiagRing.length > 0 && (!category || category === "ALL" || category === "SYSTEM" || category === "NETWORK")) {
    const mirroredKeys = new Set<string>();
    for (const e of entries) {
      const baseSummary = normalizeSummaryForFoldKey(stripFoldSuffix(e.summary));
      mirroredKeys.add(`${e.level}|${e.category}|${e.tag}|${baseSummary}`);
    }
    const uniqueNativeLines = snapshot.nativeDiagRing.filter((rawLine) => {
      const safeLine = redactDiagText(rawLine);
      const parsed = parseNativeRingLine(safeLine);
      if (!inRange(parsed?.tsMs ?? null)) return false;
      if (!parsed) return true;
      const key = `${parsed.level}|${parsed.category}|${parsed.tag}|${normalizeSummaryForFoldKey(parsed.summary)}`;
      return !mirroredKeys.has(key);
    });
    if (uniqueNativeLines.length > 0) {
      headerLines.push(
        `--- Native Bridge Ring (last ${uniqueNativeLines.length}) ---`,
        ...uniqueNativeLines.map((line) => redactDiagText(line)),
        ""
      );
    }
  }
  const breadcrumbs = ensureBreadcrumbsLoaded().filter(b => inRange(Date.parse(b.tsIso)));
  if (breadcrumbs.length > 0 && (!category || category === "ALL" || category === "SYSTEM")) {
    headerLines.push(
      `--- Recent Breadcrumbs (last ${breadcrumbs.length}) ---`,
      ...breadcrumbs.map((b) => `[${b.tsIso}] [${b.tag}] ${b.action}`),
      ""
    );
  }
  const body = entries
    .map((e) => {
      const metaParts: string[] = [];
      if (e.method) metaParts.push(e.method);
      if (typeof e.status === "number") metaParts.push(`HTTP ${e.status}`);
      if (typeof e.durationMs === "number") metaParts.push(`${e.durationMs}ms`);
      const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
      const head = `[${e.timestampIso}] [${e.level}] [${e.category}/${e.tag}] ${e.summary}${metaSuffix}`;
      return e.detail ? `${head}\n  ${e.detail.replace(/\n/g, "\n  ")}` : head;
    })
    .join("\n\n");

  return redactLegacyHost(headerLines.join("\n") + (body || "(暂无运行日志记录)\n"));
}

export async function exportDiagLogToFile(
  appVersion: string,
  isAuthorized: boolean,
  _legacyCategory?: DiagCategory | "ALL",
  username?: string | null,
  hours: DiagnosticHours = 0
): Promise<string> {
  return (await saveDiagnostics(appVersion, isAuthorized, username, hours)).path;
}

export async function saveDiagnostics(appVersion: string, isAuthorized: boolean, username?: string | null, hours: DiagnosticHours = 0) {
  await resolveRuntimeAppVersion();
  const snapshot = await fetchDiagRuntimeSnapshot();
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const fileName = `lindo-desktop-diagnostics-${stamp}.log`;
  const content = buildDiagReport(appVersion, isAuthorized, "ALL", snapshot, username, hours);
  const path = await invoke<string>("export_diagnostic_log", { fileName, content });
  return { path, content, fileName, generation: snapshot?.sessionGeneration };
}

export function recordErrorBoundaryCrash(
  error: Error,
  componentStack?: string | null
): void {
  const parts: string[] = [];
  if (error?.stack) {
    parts.push(`stack:\n${String(error.stack)}`);
  }
  const comp = (componentStack || "").trim();
  if (comp) {
    parts.push(`componentStack:\n${comp}`);
  }
  const crumbs = formatRecentBreadcrumbsBlock();
  if (crumbs) {
    parts.push(crumbs);
  }
  diagLog(
    "ERROR",
    "ERROR",
    "ErrorBoundary",
    error?.message ? `React 渲染异常: ${error.message}` : "React 渲染异常",
    parts.join("\n\n") || undefined
  );
  flushDiagPersistenceNow();
}

let globalHooksInstalled = false;
export function installGlobalDiagHooks(appVersion: string): void {
  if (globalHooksInstalled || typeof window === "undefined") return;
  globalHooksInstalled = true;
  ensureBreadcrumbsLoaded();
  void resolveRuntimeAppVersion();
  diagLog(
    "INFO",
    "SYSTEM",
    "Bootstrap",
    `Lindo Desktop v${getEffectiveDesktopAppVersion(appVersion)} 界面启动`,
    `viewport=${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio || 1} online=${navigator.onLine} platform=${navigator.platform || "unknown"}`
  );
  window.addEventListener("online", () => {
    recordDiagBreadcrumb("Net", "online");
    diagLog("INFO", "NETWORK", "Connectivity", "系统网络已恢复连接");
  });
  window.addEventListener("offline", () => {
    recordDiagBreadcrumb("Net", "offline");
    diagLog("WARN", "NETWORK", "Connectivity", "系统网络已断开");
  });
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      recordDiagBreadcrumb("Lifecycle", `visibility=${document.visibilityState}`);
    });
  }
  window.addEventListener("beforeunload", flushDiagPersistenceNow);
  window.addEventListener("error", (ev) => {
    const baseDetail = ev.error?.stack
      ? String(ev.error.stack)
      : `${ev.filename || ""}:${ev.lineno || 0}`;
    const crumbs = formatRecentBreadcrumbsBlock();
    diagLog(
      "ERROR",
      "ERROR",
      "WindowError",
      ev.message || "未捕获运行时异常",
      crumbs ? `${baseDetail}\n\n${crumbs}` : baseDetail
    );
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    const msg =
      reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "Promise 异常";
    const baseDetail = reason instanceof Error && reason.stack ? String(reason.stack) : "";
    const crumbs = formatRecentBreadcrumbsBlock();
    const detail = [baseDetail, crumbs].filter(Boolean).join("\n\n") || undefined;
    diagLog(
      "WARN",
      "ERROR",
      "UnhandledRejection",
      msg,
      detail
    );
  });
}
