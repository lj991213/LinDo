import { clearTopicPositions } from "./topicResume";
import { chatFile, messageRows, optionValues, type Options } from "./communityTools";
import { siteEmojiGroup } from "./siteEmojiPacks";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import type React from "react";
import type {
  BootstrapPayload,
  CategoryMeta,
  ClearLocalCachesResult,
  CloudDraftItem,
  CommunitySearchFilters,
  CommunitySearchTagHit,
  CommunitySearchUserHit,
  ConnectMetricItem,
  ConnectTrustLevelReport,
  CustomEmojiItem,
  CustomTopOrder,
  DesktopUpdateInfo,
  EchDesktopSnapshot,
  FlairInfo,
  FollowUserEntry,
  GrantedBadge,
  LocalDraftRecord,
  LocalHistoryItem,
  MentionUserCandidate,
  NotificationItem,
  PendingPostItem,
  PinnedTopicRecord,
  PollVoterItem,
  PostBoostItem,
  PostItemModel,
  PostLinkCountItem,
  PostPollModel,
  PostReactionItem,
  PostRevisionDetail,
  PublicUserProfile,
  ReactionUserGroup,
  SiteHttpResponse,
  TagChoiceOption,
  TagChoiceResult,
  TopicDetailModel,
  TopicMapInfo,
  TopicMapLink,
  TopicMapParticipant,
  TopicPoster,
  TopicSummary,
  UserAccountPreferencesSnapshot,
  UserActivityItem,
  UserPreferences,
  UserProfile,
} from "./types";
import { clearCookedMemoryCaches, parseInternalTopicLink } from "./cooked";
import { extractUsernameFromAvatarUrl, resolveAvatarUrl, resolveForumAssetUrl } from "./palette";
import {
  diagLog,
  formatLast10sApiTraffic,
  normalizeApiPathForDiag,
  recordApiTraffic,
  recordDiagBreadcrumb,
  registerDiagMemoryCollector,
} from "./diagnostics";
import { FORUM_CONNECTION_PENDING } from "./verificationStatus";
import { parseForumTemplates } from "./composerTemplates";
import {
  clearForumMediaBlobCache,
  getCachedUploadShortUrl,
  registerShortUrlResolver,
  rememberUploadShortUrl,
} from "./forumMedia";
import { registerCustomSiteEmojis } from "./markdownPreview";
import {
  ScreenTrackController,
  type TimingBatchPayload,
  type TimingSendOutcome,
} from "./screenTrack";

export class SiteError extends Error {
  get retryReadAfterVerification(): boolean {
    return this.isVerification || this.isChallenge429 || this.message === FORUM_CONNECTION_PENDING;
  }
  readonly isVerification: boolean;
  readonly isChallenge429: boolean;
  readonly isAuthRequired: boolean;
  readonly isCancelled: boolean;
  readonly isLocalCooldown: boolean;
  readonly localCooldownMs: number;
  readonly status: number;
  readonly retryAfterMs: number;

  constructor(
    message: string,
    opts: {
      isVerification?: boolean;
      isChallenge429?: boolean;
      isAuthRequired?: boolean;
      isCancelled?: boolean;
      isLocalCooldown?: boolean;
      localCooldownMs?: number;
      status?: number;
      retryAfterMs?: number;
    } = {}
  ) {
    super(message);
    this.name = "SiteError";
    this.isVerification = Boolean(opts.isVerification);
    this.isChallenge429 = Boolean(opts.isChallenge429);
    this.isAuthRequired = Boolean(opts.isAuthRequired);
    this.isCancelled = Boolean(opts.isCancelled);
    this.isLocalCooldown = Boolean(opts.isLocalCooldown);
    this.localCooldownMs = opts.localCooldownMs ?? 0;
    this.status = opts.status ?? 0;
    this.retryAfterMs = opts.retryAfterMs ?? 0;
  }
}

export function serverRetryDeadline(error: unknown): number {
  return error instanceof SiteError && error.status === 429 && error.retryAfterMs > 0
    ? Date.now() + error.retryAfterMs : 0;
}

let forceNextRetryUntilMs = 0;
let recoveryEpoch = 0;
export function currentRecoveryEpoch(): number { return recoveryEpoch; }

const inflightGetRequests = new Map<string, Promise<SiteHttpResponse>>();

/**
 * Arms a 2s window where manual user retry buttons bypass local short-circuiting
 * and invalidate short SWR caches so an explicit click on 「重试 / 刷新」 performs a live probe.
 */
export function markManualRetryIntent(): void {
  forceNextRetryUntilMs = Date.now() + 2000;
  shortFeedCache.clear();
  invalidateNotificationShortCache();
}

/** A server deadline only changes what the user can do. Timers never send requests. */
export function useServerWait(deadline: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!deadline) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time < deadline) timer = setTimeout(tick, Math.min(1_000, deadline - time));
    };
    tick();
    return () => clearTimeout(timer);
  }, [deadline]);

  const seconds = Math.max(0, Math.ceil((deadline - now) / 1_000));
  const hint = seconds > 0 ? `站点要求等待，${seconds} 秒后可重试` : deadline ? "等待已结束，可以重试" : null;
  return { seconds, hint };
}

export async function bootstrapApp(): Promise<BootstrapPayload> {
  return invoke<BootstrapPayload>("bootstrap_state");
}

function responseEndpoint(method: string, url: string, res: SiteHttpResponse) {
  if (res.diag?.responseSource === "csrf") return { method: "GET", path: "/session/csrf.json" };
  return { method, path: normalizeApiPathForDiag(url) };
}

function isLocalResponse(res: SiteHttpResponse): boolean {
  return Boolean(res.diag?.localCooldown || res.diag?.responseSource === "local");
}

function hasChallengeHeader(res: SiteHttpResponse): boolean {
  return res.diag?.cfMitigated?.trim().toLowerCase() === "challenge";
}

function summarizeDiagBody(rawBody: string, maxLen = 680): string {
  const clean = (rawBody || "")
    .replace(/^<!--lindo-cf-challenge-->/i, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (clean.startsWith("<")) {
    const titleMatch = clean.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    const title = titleMatch?.[1]?.trim();
    return title ? `<HTML title="${title}"> (${clean.length}B)` : `<HTML> ${clean.slice(0, 220)}`;
  }
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function formatHttpDiagDetail(
  url: string,
  method: string,
  res: SiteHttpResponse,
  ms: number,
  bgKey: string,
  includeBody = true
): string {
  const d = res.diag;
  const endpoint = responseEndpoint(method, url, res);
  const local = isLocalResponse(res);
  const lines: string[] = [
    `url: ${endpoint.path}`,
    `meta: method=${endpoint.method} status=${res.status} duration=${ms}ms lane=${bgKey} bodyBytes=${d?.bodyBytes ?? new TextEncoder().encode(res.body ?? "").length}`,
  ];
  if (d?.responseSource === "csrf") lines.push(`operation=${method} ${normalizeApiPathForDiag(url)}`);
  const hdrParts: string[] = [];
  if (d?.cfMitigated) hdrParts.push(`cf-mitigated=${d.cfMitigated}`);
  if (d?.cfRay) hdrParts.push(`cf-ray=${d.cfRay}`);
  if (d?.retryAfter) hdrParts.push(`retry-after=${d.retryAfter}`);
  if (d?.rateLimitReset) hdrParts.push(`rate-limit-reset=${d.rateLimitReset}`);
  if (d?.contentType) hdrParts.push(`content-type=${d.contentType}`);
  if (d?.requestId) hdrParts.push(`x-request-id=${d.requestId}`);
  if (hdrParts.length > 0) {
    lines.push(`headers: ${hdrParts.join(" | ")}`);
  }
  const bridgeParts: string[] = [];
  if (d?.localCooldown) bridgeParts.push("localCooldown=true");
  if (d?.responseSource) bridgeParts.push(`source=${d.responseSource}`);
  if (d?.sharedCsrf) bridgeParts.push("sharedCsrf=true");
  if (d?.targetDispatched != null) bridgeParts.push(`targetDispatched=${d.targetDispatched}`);
  if (!local && hasChallengeHeader(res)) bridgeParts.push("challengeSource=header");
  else if (!local && res.isChallenge) bridgeParts.push("challengeSource=client");
  if (d?.isChallenge429) bridgeParts.push("challenge429=true");
  if (!local && res.status === 429) bridgeParts.push(`waitSource=${d?.waitSource ?? "unknown"}`);
  if (res.rateLimitedMs != null) bridgeParts.push(`${local ? "localRemainingMs" : "waitHintMs"}=${res.rateLimitedMs}`);
  if (d?.cooldownWaitMs) bridgeParts.push(`cooldownWait=${d.cooldownWaitMs}ms`);
  if (d?.paceWaitMs) bridgeParts.push(`paceWait=${d.paceWaitMs}ms`);
  if (d?.retried) bridgeParts.push("retried=true");
  if (d?.silentCfRevalidated) bridgeParts.push("cfRevalidated=true");
  if (d?.verifyAttempted) bridgeParts.push("verifyAttempted=true");
  if (d?.verifyRound) bridgeParts.push(`verifyRound=${d.verifyRound}`);
  if (d?.verifyCooldownMs) bridgeParts.push(`verifyCooldown=${d.verifyCooldownMs}ms`);
  if (d?.ineffectiveClearance) bridgeParts.push("ineffectiveClearance=true");
  if (d?.csrfRefreshed) bridgeParts.push("csrfRefreshed=true");
  if (d?.guestFallback) bridgeParts.push("guestFallback=true");
  if (bridgeParts.length > 0) {
    lines.push(`bridge: ${bridgeParts.join(" | ")}`);
  }
  if (d?.routeStart) lines.push(`routeStart: ${d.routeStart}`);
  if (d?.routeEnd) lines.push(`routeEnd: ${d.routeEnd}`);
  const sensitive = res.isChallenge || res.isUnauthenticated || [401, 403, 429].includes(res.status)
    || endpoint.path.startsWith("/session/") || endpoint.path.startsWith("/uploads");
  if (includeBody && !sensitive && res.body) {
    const snippet = summarizeDiagBody(res.body);
    if (snippet) {
      lines.push(`body: ${snippet}`);
    }
  }
  return lines.join("\n");
}

export async function testForumConnection() {
  const response = await siteRequest("https://linux.do/about.json", "GET", undefined, {
    "Cache-Control": "no-cache",
    "X-LinDo-Connection-Probe": "1",
  });
  return {
    status: response.status,
    challenge: !!response.isChallenge,
    deferred: !!response.diag?.localCooldown,
  };
}

type ExpectedSession = { username: string; generation: number };

export async function siteRequest(
  url: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  form?: Record<string, string>,
  headers?: Record<string, string>,
  opts?: { silentDiag?: boolean; readOwner?: string; expectedSession?: ExpectedSession }
): Promise<SiteHttpResponse> {
  const isGet = method === "GET";
  const isWrite = method === "POST" || method === "PUT" || method === "DELETE";
  const isForceRetry = headers?.["X-LinDo-Force-Retry"] === "1";
  const bgKey = headers?.["Discourse-Background"] === "true" ? "bg" : "fg";
  // A manual read skips stale cache entries, but simultaneous taps share one live request.
  const dedupeKey = isGet ? `${opts?.readOwner ?? ""}:${bgKey}:${isForceRetry ? "manual" : "auto"}:${url}` : null;
  const diagPath = normalizeApiPathForDiag(url);

  if (dedupeKey) {
    const existing = inflightGetRequests.get(dedupeKey);
    if (existing) return existing;
  }

  const run = (async (): Promise<SiteHttpResponse> => {
    const t0 = performance.now();
    const silent = Boolean(opts?.silentDiag);
    try {
      const res = await invoke<SiteHttpResponse>("site_request", {
        url, method, form, headers, ...(opts?.expectedSession && { expectedSession: opts.expectedSession })
      });
      const ms = Math.round(performance.now() - t0);
      // A poll skipped by the native bridge is neither a network response nor
      // a new failure of the visible reader's recovery.
      const localPause = isLocalResponse(res);
      const endpoint = responseEndpoint(method, url, res);
      const label = `${endpoint.method} ${endpoint.path}`;
      const reportFailure = !silent || (!localPause && (res.status === 403 || res.status === 429));
      if (res.isUnauthenticated || ((bgKey === "fg" || !localPause) && (res.isChallenge || res.status === 429))) {
        recoveryEpoch++;
      }
      if (!localPause && !res.diag?.sharedCsrf) recordApiTraffic(endpoint.method, endpoint.path, res.status, ms, bgKey, Boolean(res.isChallenge));
      const withTrafficTrail = (baseDetail: string): string => {
        const trail = formatLast10sApiTraffic();
        return trail ? `${baseDetail}\nlast10s_requests: ${trail}` : baseDetail;
      };
      if (res.isChallenge) {
        if (reportFailure && !localPause) {
          diagLog(
            "WARN",
            "NETWORK",
            hasChallengeHeader(res) ? "Cloudflare" : "Challenge",
            `${label} -> HTTP ${res.status} (站点验证挑战, ${ms}ms)`,
            withTrafficTrail(formatHttpDiagDetail(url, method, res, ms, bgKey, true)),
            { ...endpoint, status: res.status, durationMs: ms, note: "需站点验证挑战" }
          );
        }
      } else if (res.isUnauthenticated) {
        if (reportFailure) {
          diagLog(
            "WARN",
            "AUTH",
            "Session",
            `${label} -> HTTP ${res.status} (未授权或登录态失效, ${ms}ms)`,
            formatHttpDiagDetail(url, method, res, ms, bgKey, true),
            { ...endpoint, status: res.status, durationMs: ms, note: "未授权或登录态失效" }
          );
        }
      } else if (res.status === 429) {
        const wait = res.rateLimitedMs ? ` · 等待 ${Math.ceil(res.rateLimitedMs / 1000)} 秒` : "";
        if (reportFailure && (!localPause || (isWrite && bgKey === "fg"))) {
          const source = localPause ? "本地冷却" : res.diag?.sharedCsrf ? "复用会话检查结果" : "收到限流响应";
          const sourceNote = source + wait;
          diagLog(
            "WARN",
            "NETWORK",
            localPause ? "LocalCooldown" : "RateLimit",
            `${label} -> ${localPause ? "本地暂停" : "HTTP 429"} (${sourceNote}, ${ms}ms)`,
            withTrafficTrail(formatHttpDiagDetail(url, method, res, ms, bgKey, true)),
            { ...endpoint, status: localPause ? undefined : 429, durationMs: ms, note: sourceNote }
          );
        }
      } else if ((res.status < 200 || res.status >= 300) && reportFailure) {
        const errHint = [401, 403].includes(res.status) || endpoint.path.startsWith("/session/")
          ? undefined : extractDiscourseError(safeJson(res.body));
        const rawDetail = formatHttpDiagDetail(url, method, res, ms, bgKey, true);
        diagLog(
          res.status >= 500 ? "ERROR" : "WARN",
          "NETWORK",
          "HttpStatus",
          `${label} -> ${localPause ? "本地暂停" : `HTTP ${res.status}`} (${ms}ms)`,
          res.status >= 500 || res.status === 403 ? withTrafficTrail(rawDetail) : rawDetail,
          {
            ...endpoint,
            status: localPause ? undefined : res.status,
            durationMs: ms,
            note: errHint || undefined,
          }
        );
      } else if (!silent) {
        const isTimings = url.includes("/topics/timings");
        if (isWrite && !isTimings) {
          const flags: string[] = [];
          if (res.diag?.csrfRefreshed) flags.push("已刷新 CSRF");
          if (res.diag?.silentCfRevalidated) flags.push("静默验证恢复");
          if (res.diag?.cooldownWaitMs) flags.push(`等待冷却 ${res.diag.cooldownWaitMs}ms`);
          if (res.diag?.retried) flags.push("已自动重试");
          const isNotableWrite = flags.length > 0 || ms >= 3000;
          if (isNotableWrite) {
            diagLog(
              ms >= 3000 ? "WARN" : "INFO",
              "NETWORK",
              "Mutation",
              `${method} ${normalizeApiPathForDiag(url)} -> HTTP ${res.status} (${ms}ms)`,
              formatHttpDiagDetail(url, method, res, ms, bgKey, false),
              {
                method,
                path: diagPath,
                status: res.status,
                durationMs: ms,
                note: flags.length > 0 ? flags.join(" · ") : "响应较慢",
              }
            );
          } else {
            recordDiagBreadcrumb("Write", `${method} ${normalizeApiPathForDiag(url)} -> ${res.status} (${ms}ms)`);
          }
        } else if (ms >= 3000 && !isTimings) {
          const waitNotes: string[] = [];
          if (res.diag?.cooldownWaitMs) waitNotes.push(`冷却等待 ${res.diag.cooldownWaitMs}ms`);
          if (res.diag?.paceWaitMs) waitNotes.push(`节流排队 ${res.diag.paceWaitMs}ms`);
          if (res.diag?.silentCfRevalidated) waitNotes.push("静默验证恢复");
          if (res.diag?.retried) waitNotes.push("已自动重试");
          diagLog(
            "WARN",
            "NETWORK",
            "SlowRequest",
            `${method} ${diagPath} -> HTTP ${res.status} (慢请求 ${ms}ms)`,
            formatHttpDiagDetail(url, method, res, ms, bgKey, false),
            {
              method,
              path: diagPath,
              status: res.status,
              durationMs: ms,
              note: waitNotes.length > 0 ? `慢响应 · ${waitNotes.join(" · ")}` : "响应较慢",
            }
          );
        }
      }
      return res;
    } catch (err: any) {
      const ms = Math.round(performance.now() - t0);
      if (err === FORUM_CONNECTION_PENDING) throw new SiteError(FORUM_CONNECTION_PENDING);
      recordApiTraffic(method, url, 0, ms, bgKey, false);
      if (!silent) {
        const errMsg = String(err?.message || err || "未知异常").replaceAll(url, diagPath);
        diagLog(
          "ERROR",
          "NETWORK",
          "BridgeIPC",
          `${method} ${diagPath} 调用异常 (${ms}ms)`,
          `url: ${diagPath}\nmeta: method=${method} lane=${bgKey} duration=${ms}ms\nerror: ${errMsg}`,
          { method, path: diagPath, durationMs: ms, note: errMsg }
        );
      }
      throw typeof err === "string" ? new SiteError(err) : err;
    }
  })();

  if (dedupeKey) {
    inflightGetRequests.set(dedupeKey, run);
    try {
      return await run;
    } finally {
      if (inflightGetRequests.get(dedupeKey) === run) inflightGetRequests.delete(dedupeKey);
    }
  }
  return run;
}

let currentApiDarkTheme = true;
let inflightVerifyReplayPromise: Promise<boolean> | null = null;

export function setApiDarkTheme(isDark: boolean): void {
  currentApiDarkTheme = isDark;
}

export interface InteractiveVerifyOptions {
  manual?: boolean;
  forceRefresh?: boolean;
  source?: "settings" | "sidebar" | "page" | "pill";
}

export function triggerInteractiveVerifyOnce(
  manualOrOpts: boolean | InteractiveVerifyOptions = true
): Promise<boolean> {
  const manual =
    typeof manualOrOpts === "boolean" ? manualOrOpts : (manualOrOpts.manual ?? true);
  const forceRefresh =
    typeof manualOrOpts === "boolean" ? false : Boolean(manual && manualOrOpts.forceRefresh);
  if (inflightVerifyReplayPromise) return inflightVerifyReplayPromise;
  inflightVerifyReplayPromise = siteVerify(
    false,
    currentApiDarkTheme,
    manual,
    forceRefresh,
    typeof manualOrOpts === "object" ? manualOrOpts.source : undefined
  ).finally(() => {
    inflightVerifyReplayPromise = null;
  });
  return inflightVerifyReplayPromise;
}

export async function siteVerify(
  login: boolean,
  isDark: boolean,
  manual = true,
  forceRefresh = false,
  source?: InteractiveVerifyOptions["source"]
): Promise<boolean> {
  const effectiveForceRefresh = Boolean(!login && manual && forceRefresh);
  diagLog(
    "INFO",
    "AUTH",
    "AuthPending",
    login
      ? "已打开内置登录窗口，等待完成登录"
      : effectiveForceRefresh
        ? "已请求重新验证"
        : "已请求检查站点连接",
    source ? `source=${source}` : undefined
  );
  const started = performance.now();
  const ok = await invoke<boolean>("site_verify", {
    login,
    isDark,
    manual,
    forceRefresh: effectiveForceRefresh,
  });
  if (ok) {
    if (login) { cardReads.clear(); inflightGetRequests.clear(); recoveryEpoch++; }
    shortFeedCache.clear();
    invalidateNotificationShortCache();
  }
  diagLog(
    ok ? "INFO" : "WARN",
    "AUTH",
    ok ? "AuthSuccess" : "WebVerify",
    ok
      ? (login ? "内置窗口登录已完成" : "站点安全验证已通过")
      : (login ? "登录窗口已关闭（未完成）" : "站点验证窗口已结束"),
    `totalMs=${Math.round(performance.now() - started)}`
  );
  return ok;
}

function buildChallengeSiteError(res: SiteHttpResponse, defaultMsg: string): SiteError {
  if (res.status === 429) return siteRateLimitError(res);
  return new SiteError(defaultMsg, { isVerification: true, status: res.status });
}

export async function startBrowserOneClickAuth(): Promise<string> {
  const url = await invoke<string>("start_browser_auth");
  diagLog(
    "INFO",
    "AUTH",
    "AuthPending",
    "已打开默认浏览器授权页，等待点击「授权」返回应用"
  );
  return url;
}

export async function updateCurrentUserInRust(profile: UserProfile): Promise<void> {
  return invoke("update_current_user", { profile });
}

export async function clearExpiredNoticeInRust(): Promise<void> {
  return invoke("clear_expired_notice");
}

export async function switchSavedAccount(username: string): Promise<boolean> {
  clearTopicDetailCache();
  resetNotificationReadState();
  diagLog("INFO", "AUTH", "AccountSwitch", "切换至已保存账号");
  const ok = await invoke<boolean>("switch_account", { username });
  if (!ok) {
    diagLog("WARN", "AUTH", "AccountSwitch", "切换已保存账号未成功");
  }
  return ok;
}

export async function logoutAccount(removeSaved = true): Promise<void> {
  clearTopicDetailCache();
  resetNotificationReadState();
  if (removeSaved) {
    clearCachedConnectReport();
  }
  diagLog("INFO", "AUTH", "Logout", removeSaved ? "退出登录并移除本地凭据" : "退出当前会话（保留已保存账号）");
  return invoke("logout_account", { removeSaved });
}

export async function removeSavedAccountInRust(username: string): Promise<void> {
  clearCachedConnectReport(username);
  return invoke("remove_saved_account", { username });
}

export async function addAccountWebLoginInRust(isDark: boolean): Promise<boolean> {
  clearTopicDetailCache();
  resetNotificationReadState();
  return invoke<boolean>("add_account_web_login", { isDark });
}

export interface QrLoginGrantDto {
  uri: string;
  username: string;
  expiresAtEpochMs: number;
}

export async function generateQrLoginInRust(): Promise<QrLoginGrantDto> {
  return invoke<QrLoginGrantDto>("generate_qr_login");
}

export async function importManualCredentialInRust(rawInput: string, isDark: boolean): Promise<boolean> {
  clearTopicDetailCache();
  resetNotificationReadState();
  return invoke<boolean>("import_manual_credential", { rawInput, isDark });
}

export function extractTauriErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string") {
    const trimmed = err.trim();
    if (trimmed) return trimmed;
  }
  if (err && typeof err === "object") {
    const maybeMessage = (err as { message?: unknown }).message;
    if (typeof maybeMessage === "string" && maybeMessage.trim()) {
      return maybeMessage.trim();
    }
    const maybeError = (err as { error?: unknown }).error;
    if (typeof maybeError === "string" && maybeError.trim()) {
      return maybeError.trim();
    }
  }
  return fallback;
}

const IMAGE_ATTACHMENT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "svg",
  "ico",
  "heic",
  "heif",
  "tif",
  "tiff",
]);

const WEB_PAGE_EXTENSIONS = new Set([
  "html",
  "htm",
  "xhtml",
  "php",
  "asp",
  "aspx",
  "jsp",
]);

export function normalizeSiteAttachmentUrl(rawUrl: string): string | null {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;
  if (
    !trimmed.startsWith("https://") &&
    !trimmed.startsWith("http://") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/")
  ) {
    return null;
  }
  let parsed: URL;
  try {
    const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
    parsed = new URL(normalized, "https://linux.do");
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const isLinuxDo = host === "linux.do" || host === "www.linux.do";
  const isLdstatic = host === "ldstatic.com" || host.endsWith(".ldstatic.com");
  if (!isLinuxDo && !isLdstatic) return null;

  const pathname = parsed.pathname;
  const lowerPath = pathname.toLowerCase();
  if (pathname.split("/").some((seg) => seg === "..")) return null;

  if (isLinuxDo) {
    if (lowerPath === "/uploads/lookup-urls" || lowerPath.startsWith("/uploads/lookup-urls/")) {
      return null;
    }
    const rest = lowerPath.startsWith("/uploads/short-url/")
      ? lowerPath.slice("/uploads/short-url/".length)
      : lowerPath.startsWith("/uploads/default/")
        ? lowerPath.slice("/uploads/default/".length)
        : lowerPath.startsWith("/secure-uploads/")
          ? lowerPath.slice("/secure-uploads/".length)
          : lowerPath.startsWith("/uploads/")
            ? lowerPath.slice("/uploads/".length)
            : null;
    if (!rest || !rest.replace(/^\/+|\/+$/g, "")) return null;
  } else {
    const rest = lowerPath.startsWith("/original/")
      ? lowerPath.slice("/original/".length)
      : lowerPath.startsWith("/uploads/")
        ? lowerPath.slice("/uploads/".length)
        : lowerPath.startsWith("/optimized/")
          ? lowerPath.slice("/optimized/".length)
          : null;
    if (!rest || !rest.replace(/^\/+|\/+$/g, "")) return null;
  }

  let hasDownloadFlag = false;
  parsed.searchParams.forEach((v, k) => {
    const kl = k.toLowerCase();
    const vl = v.trim().toLowerCase();
    if ((kl === "dl" || kl === "download") && (vl === "1" || vl === "true")) {
      hasDownloadFlag = true;
    }
  });

  const lastSeg = lowerPath.split("/").pop() || "";
  const dotIdx = lastSeg.lastIndexOf(".");
  const rawExt = dotIdx > 0 ? lastSeg.slice(dotIdx + 1) : "";
  const ext = /^[a-z0-9]{1,16}$/.test(rawExt) ? rawExt : "";

  if (!hasDownloadFlag) {
    if (ext) {
      if (IMAGE_ATTACHMENT_EXTENSIONS.has(ext) || WEB_PAGE_EXTENSIONS.has(ext)) {
        return null;
      }
    } else if (!lowerPath.startsWith("/uploads/short-url/")) {
      return null;
    }
  } else if (ext && WEB_PAGE_EXTENSIONS.has(ext)) {
    return null;
  }

  if (parsed.protocol === "http:") {
    parsed.protocol = "https:";
  }
  return parsed.href;
}

export function isSiteAttachmentUrl(rawUrl: string): boolean {
  return normalizeSiteAttachmentUrl(rawUrl) !== null;
}

export interface SiteAttachmentDownloadOutcome {
  ok: boolean;
  status: number;
  errorKind?: "challenge" | "cdn_challenge" | "auth_required" | "cancelled" | "not_found" | "too_large" | "invalid_url" | "error" | string | null;
  errorMessage?: string | null;
  fileName?: string | null;
  savedPath?: string | null;
  contentType?: string | null;
  bytes: number;
  opened: boolean;
}

export interface DownloadedSiteAttachment {
  fileName: string;
  savedPath: string;
  contentType: string;
  bytes: number;
  opened: boolean;
}

const inflightSiteAttachmentDownloads = new Map<string, Promise<DownloadedSiteAttachment>>();
const recentAttachmentChallengeAtByUrl = new Map<string, number>();
const ATTACHMENT_VERIFY_LOOP_GUARD_MS = 15_000;

export function resetAttachmentVerifyLoopGuardForTest(): void {
  recentAttachmentChallengeAtByUrl.clear();
}

export async function downloadAndOpenSiteAttachment(
  rawUrl: string,
  suggestedFileName?: string
): Promise<DownloadedSiteAttachment> {
  const normalizedUrl = normalizeSiteAttachmentUrl(rawUrl);
  if (!normalizedUrl) {
    throw new SiteError("不支持的社区附件链接", { status: 400 });
  }
  const existing = inflightSiteAttachmentDownloads.get(normalizedUrl);
  if (existing) return existing;

  const run = (async (): Promise<DownloadedSiteAttachment> => {
    const t0 = performance.now();
    const diagPath = normalizeApiPathForDiag(normalizedUrl);
    try {
      const payload: { url: string; suggestedFileName?: string } = { url: normalizedUrl };
      const cleanSuggested = (suggestedFileName || "").trim();
      if (cleanSuggested) payload.suggestedFileName = cleanSuggested;
      const res = await invoke<SiteAttachmentDownloadOutcome>(
        "download_and_open_site_attachment",
        payload
      );
      const ms = Math.round(performance.now() - t0);
      if (!res?.ok) {
        const kind = res?.errorKind || "error";
        const msg = res?.errorMessage || "附件下载失败，请稍后重试";
        if (kind === "cancelled") {
          throw new SiteError(msg || "已取消保存", { isCancelled: true, status: 0 });
        }
        diagLog(
          "WARN",
          kind === "auth_required" ? "AUTH" : "NETWORK",
          "AttachmentDownload",
          `GET ${diagPath} -> ${kind} (HTTP ${res?.status ?? 0}, ${ms}ms)`,
          `path: ${diagPath}\nerrorKind: ${kind}\nmessage: ${msg}`,
          { method: "GET", path: diagPath, status: res?.status ?? 0, durationMs: ms, note: msg }
        );
        if (kind === "challenge") {
          const now = Date.now();
          const prevChallengeAt = recentAttachmentChallengeAtByUrl.get(normalizedUrl) ?? 0;
          recentAttachmentChallengeAtByUrl.set(normalizedUrl, now);
          if (prevChallengeAt > 0 && now - prevChallengeAt < ATTACHMENT_VERIFY_LOOP_GUARD_MS) {
            throw new SiteError(
              "站点验证刚刚通过，但附件下载通道仍被拦截，请稍候重试或在浏览器中打开原链接下载",
              { status: res?.status || 403 }
            );
          }
          throw new SiteError(msg, { isVerification: true, status: res?.status || 403 });
        }
        if (kind === "auth_required") {
          throw new SiteError(msg, { isAuthRequired: true, status: res?.status || 401 });
        }
        throw new SiteError(msg, { status: res?.status || 0 });
      }
      recentAttachmentChallengeAtByUrl.delete(normalizedUrl);
      const fileName = String(res.fileName || "attachment");
      const savedPath = String(res.savedPath || "");
      const safeBasename = savedPath.split(/[\\/]/).filter(Boolean).pop() || fileName;
      diagLog(
        "INFO",
        "NETWORK",
        "AttachmentDownload",
        `附件已保存：${fileName} (${Math.max(1, Math.round((res.bytes || 0) / 1024))}KB, ${ms}ms)`,
        `path: ${diagPath}\nsavedFile: ${safeBasename}\nopened: false`,
        { method: "GET", path: diagPath, status: res.status || 200, durationMs: ms, note: fileName }
      );
      return {
        fileName,
        savedPath,
        contentType: String(res.contentType || ""),
        bytes: Number(res.bytes || 0),
        opened: false,
      };
    } catch (err) {
      if (err instanceof SiteError) throw err;
      const msg = extractTauriErrorMessage(err, "附件下载失败，请稍后重试");
      throw new SiteError(msg);
    }
  })();

  inflightSiteAttachmentDownloads.set(normalizedUrl, run);
  try {
    return await run;
  } finally {
    if (inflightSiteAttachmentDownloads.get(normalizedUrl) === run) {
      inflightSiteAttachmentDownloads.delete(normalizedUrl);
    }
  }
}

export async function saveBinaryFileInRust(
  fileName: string,
  dataBase64: string
): Promise<string | null> {
  const saved = await invoke<string | null>("save_binary_file", {
    fileName,
    dataBase64,
  });
  return saved ? String(saved) : null;
}

export async function printMainWebviewInRust(): Promise<void> {
  await invoke("print_main_webview");
}

export async function openInAppForumPanel(
  url: string,
  isDark: boolean,
  opts?: { compact?: boolean }
): Promise<void> {
  return invoke("open_in_app_forum_panel", {
    url,
    isDark,
    ...(opts?.compact ? { compact: true } : {}),
  });
}

export async function savePreferencesToRust(preferences: UserPreferences): Promise<void> {
  return invoke("save_preferences", { preferences });
}

export async function clearNetworkMemory(): Promise<void> {
  recentAttachmentChallengeAtByUrl.clear();
  return invoke("clear_network_memory");
}

export async function getEchStatus(): Promise<EchDesktopSnapshot> {
  return invoke<EchDesktopSnapshot>("get_ech_status");
}

export async function dismissChallengeLoopHint(): Promise<void> {
  return invoke("dismiss_challenge_loop_hint");
}

export async function recordReadFloorInRust(topicId: number, floor: number): Promise<void> {
  return invoke("record_read_floor", { topicId, floor });
}

export async function clearReadHistoryInRust(): Promise<void> {
  return invoke("clear_read_history");
}

export async function clearLocalCachesInRust(): Promise<ClearLocalCachesResult> {
  clearTopicDetailCache();
  clearCookedMemoryCaches();
  clearCachedConnectReport();
  userAvatarMemoryCache.clear();
  knownBadgesCache.clear();
  followFeedCursors.clear();
  cachedSiteCustomEmojis = null;
  recentLinkTopicsCache = null;
  directoryUserSearchCache.clear();
  mentionUserSearchCache.clear();
  categoryAllowedTagCache.clear();
  linkPickerSearchCache.clear();
  const clearedBlobEntries = clearForumMediaBlobCache();

  try {
    const res = await invoke<ClearLocalCachesResult>("clear_local_caches");
    return {
      freedBytes: Number(res?.freedBytes ?? 0),
      clearedEntries: Number(res?.clearedEntries ?? 0) + clearedBlobEntries,
    };
  } catch {
    return {
      freedBytes: 0,
      clearedEntries: clearedBlobEntries,
    };
  }
}

export async function saveLocalDraftInRust(draft: LocalDraftRecord): Promise<void> {
  return invoke("save_local_draft", { draft });
}

export async function deleteLocalDraftInRust(key: string): Promise<void> {
  return invoke("delete_local_draft", { key });
}

export const MAX_PINNED_TOPICS = 20;

function sanitizePinnedText(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1F\x7F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizePinnedTopicList(raw: PinnedTopicRecord[]): PinnedTopicRecord[] {
  const seen = new Set<number>();
  const out: PinnedTopicRecord[] = [];
  for (const item of raw) {
    const topicId = Math.floor(Number(item?.topicId || 0));
    if (!Number.isFinite(topicId) || topicId <= 0 || seen.has(topicId)) continue;
    seen.add(topicId);
    const title = sanitizePinnedText(item.title, 180) || `话题 #${topicId}`;
    const slug = sanitizePinnedText(item.slug, 160);
    const categoryName = sanitizePinnedText(item.categoryName, 64);
    const categoryColorHex = sanitizePinnedText(item.categoryColorHex, 16);
    const categoryRestricted = Boolean(item.categoryRestricted);
    const authorUsername = sanitizePinnedText(item.authorUsername, 64);
    const authorAvatarTemplate = sanitizePinnedText(item.authorAvatarTemplate, 300);
    const tags: string[] = [];
    if (Array.isArray(item.tags)) {
      const seenTags = new Set<string>();
      for (const rawTag of item.tags) {
        const cleanTag = sanitizePinnedText(rawTag, 36);
        if (!cleanTag) continue;
        const lower = cleanTag.toLowerCase();
        if (seenTags.has(lower)) continue;
        seenTags.add(lower);
        tags.push(cleanTag);
        if (tags.length >= 5) break;
      }
    }
    const pinnedAt = Math.max(0, Math.floor(Number(item.pinnedAt || 0)));
    out.push({
      topicId,
      title,
      ...(slug ? { slug } : {}),
      ...(categoryName ? { categoryName } : {}),
      ...(categoryColorHex ? { categoryColorHex } : {}),
      ...(categoryRestricted ? { categoryRestricted: true } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(authorUsername ? { authorUsername } : {}),
      ...(authorAvatarTemplate ? { authorAvatarTemplate } : {}),
      pinnedAt,
    });
    if (out.length >= MAX_PINNED_TOPICS) break;
  }
  return out;
}

export function parsePinnedTopicInput(raw: string): { topicId: number; slug?: string } | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  const idMatch = trimmed.match(/^#?(\d{1,12})$/);
  if (idMatch) {
    const topicId = Number(idMatch[1]);
    return Number.isSafeInteger(topicId) && topicId > 0 ? { topicId } : null;
  }
  const internal = parseInternalTopicLink(trimmed);
  if (internal && internal.topicId > 0) {
    let slug: string | undefined;
    try {
      const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
      const u = new URL(normalized, "https://linux.do");
      const m = u.pathname.match(/^\/t\/([^/]+)\/\d+/i);
      if (m && m[1] && m[1].toLowerCase() !== "topic") {
        slug = decodeURIComponent(m[1]);
      }
    } catch {
      // ignore slug decode errors
    }
    return { topicId: internal.topicId, slug };
  }
  return null;
}

export async function savePinnedTopicsInRust(topics: PinnedTopicRecord[]): Promise<void> {
  await invoke("save_pinned_topics", { topics: normalizePinnedTopicList(topics) });
}

export async function setChatBadgeInRust(chatOwner: string, chatCount: number): Promise<void> {
  return invoke("set_unread_badge", { chatOwner, chatCount: Math.min(100, chatCount) });
}

export async function setUnreadBadgeInRust(count: number): Promise<void> {
  return invoke("set_unread_badge", { count });
}

export interface ClipboardMediaItem {
  filename: string;
  mime: string;
  dataBase64: string;
}

export interface ClipboardMediaResult {
  source: "none" | "file-url" | "image-data" | string;
  items: ClipboardMediaItem[];
}

export async function readClipboardMediaInRust(
  onlyFileUrls = false
): Promise<ClipboardMediaResult> {
  try {
    return await invoke<ClipboardMediaResult>("read_clipboard_media", { onlyFileUrls });
  } catch {
    return { source: "none", items: [] };
  }
}

export async function readDroppedFilesInRust(paths: string[]): Promise<ClipboardMediaItem[]> {
  if (!paths.length) return [];
  try {
    return await invoke<ClipboardMediaItem[]>("read_dropped_files", { paths });
  } catch {
    return [];
  }
}

export async function cancelSiteUploadInRust(uploadId: string): Promise<void> {
  if (!uploadId) return;
  await invoke("cancel_site_upload", { uploadId }).catch(() => {});
}

export async function uploadMediaToSite(
  filename: string,
  mime: string,
  dataBase64: string,
  expectedSession?: ExpectedSession,
  uploadType?: string,
  uploadId?: string
): Promise<{ uploadId?: number; shortUrl: string; url: string; width: number; height: number; originalFilename: string }> {
  const t0 = performance.now();
  const approxBytes = Math.floor((dataBase64.length * 3) / 4);
  const res = await invoke<SiteHttpResponse>("site_upload", {
    filename,
    mime,
    dataBase64,
    ...(expectedSession && { expectedSession }),
    ...(uploadType && { uploadType }),
    ...(uploadId && { uploadId }),
  }).catch(err => {
    if (err === FORUM_CONNECTION_PENDING) throw new SiteError(FORUM_CONNECTION_PENDING);
    throw typeof err === "string" ? new SiteError(err) : err;
  });
  const durationMs = Math.round(performance.now() - t0);
  const parsed = safeJson(res.body);
  const endpoint = responseEndpoint("POST", "/uploads.json", res);
  const local = isLocalResponse(res);
  const failed = res.isChallenge || res.isUnauthenticated || res.status < 200 || res.status >= 300 || !parsed;
  if (!local) recordApiTraffic(endpoint.method, endpoint.path, res.status, durationMs, "fg", Boolean(res.isChallenge));
  const details = [`sizeBytesApprox=${approxBytes}`];
  if (failed) {
    details.push(formatHttpDiagDetail("/uploads.json", "POST", res, durationMs, "fg", false));
    const trail = formatLast10sApiTraffic();
    if (trail) details.push(`last10s_requests: ${trail}`);
  }
  diagLog(
    failed ? "WARN" : "INFO",
    res.isUnauthenticated ? "AUTH" : "NETWORK",
    "Upload",
    `${endpoint.method} ${endpoint.path} -> ${local ? "本地暂停" : `HTTP ${res.status}`} (${durationMs}ms)`,
    details.join("\n"),
    { ...endpoint, status: local ? undefined : res.status, durationMs }
  );
  if (res.status === 429) throw siteRateLimitError(res);
  if (res.isChallenge) throw buildChallengeSiteError(res, "需要完成安全确认");
  if (res.isUnauthenticated) {
    throw new SiteError("请先登录账号", { isAuthRequired: true, status: res.status });
  }
  if (res.status < 200 || res.status >= 300 || !parsed) {
    const serverReason = extractDiscourseError(parsed);
    const errMsg =
      serverReason ||
      (res.status === 413
        ? "文件过大，超出社区上传大小限制（HTTP 413），请压缩或更换较小的文件"
        : res.status === 415
          ? "不支持该文件格式（HTTP 415），请更换社区允许的图片或附件类型"
          : `文件上传失败 (HTTP ${res.status})`);
    throw new SiteError(errMsg, { status: res.status });
  }
  const shortUrl = String(parsed.short_url || parsed.url || "");
  const shortPath = typeof parsed.short_path === "string" ? parsed.short_path.trim() : "";
  const rawUrl = typeof parsed.url === "string" ? parsed.url.trim() : "";
  const url =
    rawUrl && !/^upload:\/\//i.test(rawUrl)
      ? rawUrl
      : shortPath.startsWith("/")
        ? shortPath
        : /^upload:\/\//i.test(shortUrl)
          ? "/uploads/short-url/" + shortUrl.slice("upload://".length).replace(/^\/+/, "")
          : rawUrl || shortUrl;
  if (shortUrl.startsWith("upload://") && url && !url.includes("/uploads/short-url/")) {
    rememberUploadShortUrl(shortUrl, url);
  }
  return {
    uploadId: parsed.id,
    shortUrl,
    url,
    width: Number(parsed.width || 0),
    height: Number(parsed.height || 0),
    originalFilename: String(parsed.original_filename || filename),
  };
}

const inflightShortUrlLookups = new Map<string, Promise<string | null>>();

/**
 * Resolves Discourse `upload://<hash>.<ext>` short URLs into canonical CDN / image URLs via official
 * `POST https://linux.do/uploads/lookup-urls`, avoiding cross-origin 302 CORS errors on `/uploads/short-url/...`.
 */
export async function lookupUploadShortUrls(
  shortUrls: string[]
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  const uniqueMissing: string[] = [];
  const pendingPromises: Array<Promise<void>> = [];

  for (const raw of shortUrls) {
    const key = (raw || "").trim();
    if (!key.startsWith("upload://")) continue;
    const cached = getCachedUploadShortUrl(key);
    if (cached) {
      resolved[key] = cached;
      continue;
    }
    const existing = inflightShortUrlLookups.get(key);
    if (existing) {
      pendingPromises.push(
        existing.then((url) => {
          if (url) resolved[key] = url;
        })
      );
      continue;
    }
    if (!uniqueMissing.includes(key)) {
      uniqueMissing.push(key);
    }
  }

  if (uniqueMissing.length > 0) {
    const batch = uniqueMissing.slice(0, 50);
    const batchPromise = (async (): Promise<Record<string, string>> => {
      const form: Record<string, string> = {};
      batch.forEach((u, idx) => {
        form[`short_urls[${idx}]`] = u;
      });
      try {
        const res = await siteRequest(
          "https://linux.do/uploads/lookup-urls",
          "POST",
          form,
          { "Discourse-Background": "true" },
          { silentDiag: true }
        );
        if (res.status < 200 || res.status >= 300 || res.isChallenge || res.isUnauthenticated) {
          return {};
        }
        const parsed = safeJson(res.body);
        const list: any[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.uploads)
            ? parsed.uploads
            : [];
        const found: Record<string, string> = {};
        for (const item of list) {
          const sUrl = String(item?.short_url || "").trim();
          const target = String(item?.url || "").trim();
          if (sUrl.startsWith("upload://") && target && !target.includes("/uploads/short-url/")) {
            const fullUrl = resolveForumAssetUrl(target);
            if (fullUrl) {
              rememberUploadShortUrl(sUrl, fullUrl);
              found[sUrl] = fullUrl;
            }
          }
        }
        return found;
      } catch {
        return {};
      }
    })();

    for (const key of batch) {
      const itemPromise = batchPromise
        .then((map) => map[key] ?? null)
        .finally(() => {
          if (inflightShortUrlLookups.get(key) === itemPromise) {
            inflightShortUrlLookups.delete(key);
          }
        });
      inflightShortUrlLookups.set(key, itemPromise);
    }

    const batchFound = await batchPromise;
    Object.assign(resolved, batchFound);
  }

  if (pendingPromises.length > 0) {
    await Promise.all(pendingPromises);
  }
  return resolved;
}

registerShortUrlResolver(lookupUploadShortUrls);

function safeJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function stripErrorHtml(raw: string): string {
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function extractDiscourseError(obj: any): string | null {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    const joined = obj.errors
      .map((item: unknown) => (typeof item === "string" ? stripErrorHtml(item) : String(item ?? "")))
      .filter((item: string) => item.length > 0)
      .join("；");
    if (joined) return joined.slice(0, 400);
  }
  if (typeof obj.error === "string" && obj.error.trim()) {
    return stripErrorHtml(obj.error).slice(0, 400);
  }
  if (typeof obj.message === "string" && obj.message.trim()) {
    return stripErrorHtml(obj.message).slice(0, 400);
  }
  return null;
}

function siteRateLimitError(res: SiteHttpResponse): SiteError {
  const isPureLocalCooldown = Boolean(res.diag?.localCooldown && !res.diag?.isChallenge429 && !res.isChallenge);
  const localWaitMs = isPureLocalCooldown ? Math.max(0, res.rateLimitedMs ?? 0) : 0;
  const wait = res.diag?.localCooldown ? 0 : res.rateLimitedMs ?? 0;
  const serverErr = extractDiscourseError(safeJson(res.body));
  const localChallengeBackoff = res.diag?.localCooldown && res.diag.isChallenge429;
  const isChallenge429 = Boolean(localChallengeBackoff || (res.isChallenge && wait === 0 && !res.diag?.localCooldown && !serverErr));
  const reason = res.isChallenge ? "站点安全检查返回 HTTP 429" : "请求过于频繁";
  const fallback = wait > 0 ? `${reason}，请在 ${Math.ceil(wait / 1000)} 秒后再试` : `${reason}，请稍后再试`;
  const message = isChallenge429 ? "站点安全检查返回 HTTP 429，可直接重试" : serverErr || fallback;
  return new SiteError(message, {
    status: 429,
    retryAfterMs: wait,
    isChallenge429,
    isLocalCooldown: isPureLocalCooldown,
    localCooldownMs: localWaitMs,
  });
}

async function getJsonOrThrow(
  url: string,
  background = false,
  extraHeaders?: Record<string, string>,
  readOwner?: string
): Promise<any> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (background) {
    headers["Discourse-Background"] = "true";
  } else if (Date.now() < forceNextRetryUntilMs) {
    headers["X-LinDo-Force-Retry"] = "1";
    forceNextRetryUntilMs = 0;
  }
  const res = await siteRequest(url, "GET", undefined, Object.keys(headers).length ? headers : undefined, { readOwner });
  if (res.status === 429) throw siteRateLimitError(res);
  if (res.isChallenge) {
    throw buildChallengeSiteError(res, "需要完成站点验证");
  }
  if (res.isUnauthenticated) {
    if (background) {
      throw new SiteError("", { isAuthRequired: true, status: res.status });
    }
    throw new SiteError("登录状态已过期，请重新登录", { isAuthRequired: true, status: res.status });
  }
  const data = safeJson(res.body);
  if (res.status < 200 || res.status >= 300 || !data) {
    const rawErr = extractDiscourseError(data);
    const localizedErr =
      res.status === 404 &&
      (!rawErr || /could not be found|not_found/i.test(rawErr) || data?.error_type === "not_found")
        ? "内容不存在，或当前账号暂未获得访问权限"
        : rawErr;
    throw new SiteError(localizedErr || `加载失败 (${res.status})`, { status: res.status });
  }
  return data;
}

async function mutateJsonOrThrow(
  url: string,
  method: "POST" | "PUT" | "DELETE",
  form?: Record<string, string>,
  extraHeaders?: Record<string, string>,
  expectedSession?: ExpectedSession
): Promise<any> {
  const res = await siteRequest(url, method, form, extraHeaders, { expectedSession });
  if (res.status === 429) throw siteRateLimitError(res);
  if (res.isChallenge) {
    throw buildChallengeSiteError(res, "需要完成安全确认");
  }
  if (res.isUnauthenticated) {
    throw new SiteError("请先登录账号后再执行此操作", { isAuthRequired: true, status: res.status });
  }
  const data = safeJson(res.body);
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError(extractDiscourseError(data) || `操作未成功 (${res.status})`, { status: res.status });
  }
  const error = extractDiscourseError(data);
  if (error || data?.success === false) throw new SiteError(error || "操作未成功");
  if (!url.startsWith("https://linux.do/drafts") && !url.startsWith("https://linux.do/notifications/") && !url.startsWith("https://linux.do/chat/")) {
    clearTopicDetailCache();
  }
  return data ?? {};
}

/* ==================== 1. 官方中文版块目录与权限同步引擎 (1:1 对齐 LinDoNetworkStack.kt) ==================== */

const CANONICAL_TOP_CATEGORIES: CategoryMeta[] = [
  { id: 4, name: "开发调优", displayName: "开发调优", slug: "develop", colorHex: "32C3C3", description: "软件开发与开源实践", readRestricted: false, icon: "code", canCreateTopic: true },
  { id: 14, name: "资源荟萃", displayName: "资源荟萃", slug: "resource", colorHex: "12A89D", description: "软件工具与数字资源", readRestricted: false, icon: "square-share-nodes", canCreateTopic: true },
  { id: 42, name: "文档共建", displayName: "文档共建", slug: "wiki", colorHex: "9CB6C4", description: "技术沉淀与教程指南", readRestricted: false, icon: "book", canCreateTopic: true },
  { id: 11, name: "搞七捻三", displayName: "搞七捻三", slug: "gossip", colorHex: "3AB54A", description: "日常交流与职场故事", readRestricted: false, icon: "droplet", canCreateTopic: true },
  { id: 36, name: "福利羊毛", displayName: "福利羊毛", slug: "welfare", colorHex: "E45735", description: "社区福利与公益接口", readRestricted: false, icon: "piggy-bank", canCreateTopic: true },
  { id: 34, name: "前沿快讯", displayName: "前沿快讯", slug: "news", colorHex: "BB8FCE", description: "AI 动态与前沿科技", readRestricted: false, icon: "newspaper", canCreateTopic: true },
  { id: 27, name: "非我莫属", displayName: "非我莫属", slug: "job", colorHex: "A8C6FE", description: "人才对接与远程协作", readRestricted: false, icon: "briefcase", canCreateTopic: true },
  { id: 10, name: "跳蚤市场", displayName: "跳蚤市场", slug: "market", colorHex: "ED207B", description: "闲置数码与算力流转", readRestricted: true, icon: "store", canCreateTopic: false },
  { id: 32, name: "读书成诗", displayName: "读书成诗", slug: "reading", colorHex: "E0D900", description: "书评笔记与阅读推荐", readRestricted: false, icon: "book-open-reader", canCreateTopic: true },
  { id: 46, name: "扬帆起航", displayName: "扬帆起航", slug: "startup", colorHex: "F7941D", description: "独立开发与产品出海", readRestricted: true, icon: "rocket", canCreateTopic: false },
  { id: 2, name: "运营反馈", displayName: "运营反馈", slug: "feedback", colorHex: "808281", description: "社区站务与功能建议", readRestricted: false, icon: "comments", canCreateTopic: true },
  { id: 98, name: "国产替代", displayName: "国产替代", slug: "domestic", colorHex: "D12C25", description: "软硬件国产化与信创", readRestricted: false, icon: "seedling", canCreateTopic: true },
  { id: 95, name: "积分乐园", displayName: "积分乐园", slug: "playground", colorHex: "E0D900", description: "社区活动与积分互动", readRestricted: true, icon: "coins", canCreateTopic: false },
  { id: 92, name: "网络记忆", displayName: "网络记忆", slug: "feeds", colorHex: "F7941D", description: "互联网记忆与归档", readRestricted: false, icon: "rss", canCreateTopic: true },
  { id: 102, name: "社区孵化", displayName: "社区孵化", slug: "incubation", colorHex: "F7941D", description: "社区共创与项目孵化", readRestricted: true, icon: "lightbulb", canCreateTopic: false },
  { id: 110, name: "虫洞广场", displayName: "虫洞广场", slug: "square", colorHex: "FF00F7", description: "跨界视野与奇思妙想", readRestricted: false, icon: "hurricane", canCreateTopic: true },
  { id: 108, name: "深海幽域", displayName: "深海幽域", slug: "abyss", colorHex: "12A89D", description: "深度讨论与高阶专区", readRestricted: true, icon: "water", canCreateTopic: false },
];

const CANONICAL_DEFAULT_SUBS: CategoryMeta[] = [
  {
    id: 94,
    name: "网盘资源",
    displayName: "资源荟萃 · 网盘资源",
    slug: "cloud-asset",
    colorHex: "16B176",
    description: "网盘资源分享专区",
    readRestricted: false,
    parentId: 14,
    parentSlug: "resource",
    hasServerParent: true,
    subLabel: "网盘",
    trustLevel: null,
    icon: "hard-drive",
    canCreateTopic: true,
  },
];

// Official read-only announcement/admin categories where regular topics cannot be created unless server explicitly grants permission === 1
const READ_ONLY_ADMIN_CATEGORY_IDS = new Set([49, 30, 124]);

const CANONICAL_NAME_BY_ID = new Map<number, string>([
  ...CANONICAL_TOP_CATEGORIES.map((c) => [c.id, c.name] as const),
  [94, "网盘资源"],
  [49, "公告"],
  [123, "悬赏"],
  [30, "活动"],
  [124, "模板"],
]);

let categoryCatalog: CategoryMeta[] = [...CANONICAL_TOP_CATEGORIES, ...CANONICAL_DEFAULT_SUBS];
let siteCanCreateTag = false;
const MAX_USER_AVATAR_MEMORY_CACHE = 600;
const MAX_FOLLOW_FEED_CURSORS = 24;
const MAX_KNOWN_BADGES_CACHE = 400;
const MAX_SHORT_FEED_CACHE = 20;
const userAvatarMemoryCache = new Map<string, string>();
const followFeedCursors = new Map<string, string>();

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function getApiMemoryCacheStats(): {
  topicDetails: number;
  shortFeeds: number;
  avatars: number;
  badges: number;
  followCursors: number;
} {
  return {
    topicDetails: topicDetailMemoryCache.size,
    shortFeeds: shortFeedCache.size,
    avatars: userAvatarMemoryCache.size,
    badges: knownBadgesCache.size,
    followCursors: followFeedCursors.size,
  };
}

registerDiagMemoryCollector("apiCache", () => getApiMemoryCacheStats());

export function getCachedCategories(): CategoryMeta[] {
  return categoryCatalog;
}

export function findCategoryMeta(id?: number | null): CategoryMeta | undefined {
  if (!id) return undefined;
  return categoryCatalog.find((c) => c.id === id);
}

function hasNonAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 127) return true;
  }
  return false;
}

function mergeCategoriesFromRawArray(rawCategories: any[], hasFullSitePermissions: boolean): CategoryMeta[] {
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
    return categoryCatalog;
  }

  const topById = new Map<number, CategoryMeta>();
  for (const def of CANONICAL_TOP_CATEGORIES) {
    topById.set(def.id, { ...def });
  }

  const subById = new Map<number, CategoryMeta>();
  for (const subDef of CANONICAL_DEFAULT_SUBS) {
    subById.set(subDef.id, { ...subDef });
  }

  const rawById = new Map<number, any>();
  for (const item of rawCategories) {
    if (!item || typeof item !== "object") continue;
    const id = Number(item.id || 0);
    if (id <= 0) continue;
    rawById.set(id, item);
    if (Array.isArray(item.subcategory_list)) {
      for (const sub of item.subcategory_list) {
        const sid = Number(sub?.id || 0);
        if (sid > 0 && !rawById.has(sid)) {
          rawById.set(sid, { ...sub, parent_category_id: sub.parent_category_id ?? id });
        }
      }
    }
  }

  interface PendingSub {
    id: number;
    cObj: any;
    preferredName: string;
    slug: string;
    rawParentId: number | null;
    detectedLv: number | null;
    basePrefix: string;
  }

  const pendingSubs: PendingSub[] = [];

  // Pass 1: Top-level categories (prefer canonical Chinese name over ASCII slugs like "Develop")
  for (const [id, cObj] of rawById.entries()) {
    const rawName = String(cObj.name || "").trim();
    if (!rawName) continue;
    const slug = String(cObj.slug || `cat-${id}`).trim();
    const rawParentId = cObj.parent_category_id ? Number(cObj.parent_category_id) : null;
    const existingTop = topById.get(id);
    const canonicalName = CANONICAL_NAME_BY_ID.get(id);

    let preferredName = rawName;
    if (existingTop && hasNonAscii(existingTop.name) && !hasNonAscii(rawName)) {
      preferredName = existingTop.name;
    } else if (canonicalName && hasNonAscii(canonicalName) && !hasNonAscii(rawName)) {
      preferredName = canonicalName;
    }

    const lvMatch = preferredName.match(/Lv\s*([1-4])/i);
    const detectedLv = lvMatch ? Number(lvMatch[1]) : null;
    const basePrefix = preferredName.split(",")[0].trim();

    const isSubCandidate =
      rawParentId !== null ||
      preferredName.startsWith("网盘资源") ||
      (detectedLv !== null && basePrefix !== preferredName);

    if (isSubCandidate) {
      pendingSubs.push({
        id,
        cObj,
        preferredName,
        slug,
        rawParentId,
        detectedLv,
        basePrefix,
      });
      continue;
    }

    const colorHex = String(cObj.color || existingTop?.colorHex || "32C3C3").replace("#", "").trim();
    const readRestricted =
      cObj.read_restricted != null ? Boolean(cObj.read_restricted) : Boolean(existingTop?.readRestricted);
    const desc = stripHtmlTags(String(cObj.description_text || cObj.description_excerpt || existingTop?.description || preferredName)).slice(0, 42);
    const canCreateTopic =
      cObj.permission != null
        ? Number(cObj.permission) === 1
        : hasFullSitePermissions
          ? false
          : !READ_ONLY_ADMIN_CATEGORY_IDS.has(id);
    const topicTemplate = cObj.topic_template ? String(cObj.topic_template).trim() : existingTop?.topicTemplate;

    // Remove any canonical fallback entry that shares the same Chinese display name under an older hardcoded ID
    // (prevents duplicate pills like `积分乐园` / `深海幽域` when server category IDs differ from canonical defaults).
    for (const [existingId, existingMeta] of Array.from(topById.entries())) {
      if (existingId !== id && existingMeta.name === preferredName) {
        topById.delete(existingId);
      }
    }

    topById.set(id, {
      id,
      name: preferredName,
      displayName: preferredName,
      slug,
      colorHex,
      description: desc,
      readRestricted,
      parentId: null,
      icon: cObj.icon ? String(cObj.icon) : existingTop?.icon,
      canCreateTopic,
      topicTemplate,
      topicCount: Number(cObj.topic_count || 0),
    });
  }

  // Pass 2: Lv1–Lv3 & nested subcategories collapsed cleanly under root top-level parent
  for (const sub of pendingSubs) {
    const { id, cObj } = sub;
    let rootParentId: number | null =
      sub.rawParentId !== null
        ? sub.rawParentId
        : sub.preferredName.startsWith("网盘资源")
          ? 14
          : sub.detectedLv !== null
            ? Array.from(topById.values()).find((t) => t.name === sub.basePrefix)?.id ?? null
            : null;

    let guard = 0;
    while (rootParentId !== null && !topById.has(rootParentId) && guard++ < 5) {
      const pRaw = rawById.get(rootParentId);
      const upper = pRaw?.parent_category_id ? Number(pRaw.parent_category_id) : null;
      if (upper && upper !== rootParentId) {
        rootParentId = upper;
      } else if (sub.preferredName.startsWith("网盘资源")) {
        rootParentId = 14;
        break;
      } else {
        break;
      }
    }

    const canCreateTopic =
      cObj.permission != null
        ? Number(cObj.permission) === 1
        : !READ_ONLY_ADMIN_CATEGORY_IDS.has(id);
    const topicTemplate = cObj.topic_template ? String(cObj.topic_template).trim() : undefined;

    if (!rootParentId || rootParentId === id) {
      const existingTop = topById.get(id);
      const colorHex = String(cObj.color || existingTop?.colorHex || "32C3C3").replace("#", "").trim();
      topById.set(id, {
        id,
        name: sub.preferredName,
        displayName: sub.preferredName,
        slug: sub.slug,
        colorHex,
        description: stripHtmlTags(String(cObj.description_text || cObj.description_excerpt || sub.preferredName)).slice(0, 42),
        readRestricted: cObj.read_restricted != null ? Boolean(cObj.read_restricted) : Boolean(sub.detectedLv),
        parentId: null,
        canCreateTopic,
        topicTemplate,
      });
      continue;
    }

    const parentMeta = topById.get(rootParentId);
    const directParentObj = sub.rawParentId ? rawById.get(sub.rawParentId) : null;
    const rawColor = cObj.color ? String(cObj.color).replace("#", "").trim() : "";
    const parentColor = directParentObj?.color
      ? String(directParentObj.color).replace("#", "").trim()
      : parentMeta?.colorHex;
    const colorHex =
      rawColor && !(parentColor && rawColor.toUpperCase() === "0088CC")
        ? rawColor
        : parentColor || "32C3C3";

    const computedSubLabel =
      sub.preferredName.startsWith("网盘资源") && sub.detectedLv !== null
        ? `网盘 Lv${sub.detectedLv}`
        : sub.preferredName.startsWith("网盘资源")
          ? "网盘"
          : sub.detectedLv !== null
            ? `Lv${sub.detectedLv}`
            : sub.preferredName.includes(",")
              ? sub.preferredName.split(",").slice(1).join(",").trim()
              : sub.preferredName;

    const directParentIsTopLevel =
      sub.rawParentId !== null && !rawById.get(sub.rawParentId)?.parent_category_id;
    const serverParentSlug = directParentIsTopLevel
      ? String(directParentObj?.slug || parentMeta?.slug || "").trim() || null
      : null;

    const displayName = parentMeta
      ? sub.preferredName.startsWith(parentMeta.name)
        ? sub.preferredName.replace(",", " ·")
        : `${parentMeta.name} · ${sub.preferredName}`
      : sub.preferredName;

    subById.set(id, {
      id,
      name: sub.preferredName,
      displayName,
      slug: sub.slug,
      colorHex,
      description: stripHtmlTags(String(cObj.description_text || cObj.description_excerpt || sub.preferredName)).slice(0, 42),
      readRestricted: cObj.read_restricted != null ? Boolean(cObj.read_restricted) : Boolean(sub.detectedLv),
      parentId: rootParentId,
      parentSlug: serverParentSlug,
      hasServerParent: directParentIsTopLevel,
      subLabel: computedSubLabel,
      trustLevel: sub.detectedLv,
      icon: cObj.icon ? String(cObj.icon) : parentMeta?.icon,
      canCreateTopic,
      topicTemplate: topicTemplate || parentMeta?.topicTemplate,
      topicCount: Number(cObj.topic_count || 0),
    });
  }

  const orderedSubs = Array.from(subById.values()).sort((a, b) => {
    const lvA = a.trustLevel ?? 99;
    const lvB = b.trustLevel ?? 99;
    if (lvA !== lvB) return lvA - lvB;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  return [...Array.from(topById.values()), ...orderedSubs];
}

let lastCategoriesFetchedAt = 0;
let inflightCategoriesPromise: Promise<CategoryMeta[]> | null = null;
const CATEGORIES_TTL_MS = 5 * 60 * 1000;

let categoriesOwner = "";
let categoriesGeneration = 0;

function pausedRead(error: unknown): boolean {
  return error instanceof SiteError &&
    (error.status === 429 || error.retryReadAfterVerification || error.isAuthRequired);
}

export async function fetchSiteCategories(force = false, owner = categoriesOwner): Promise<CategoryMeta[]> {
  if (owner !== categoriesOwner) {
    categoriesOwner = owner;
    categoriesGeneration++;
    categoryCatalog = [...CANONICAL_TOP_CATEGORIES, ...CANONICAL_DEFAULT_SUBS];
    siteCanCreateTag = false;
    lastCategoriesFetchedAt = 0;
    inflightCategoriesPromise = null;
  }
  const generation = categoriesGeneration;
  if (!force && lastCategoriesFetchedAt > 0 && Date.now() - lastCategoriesFetchedAt < CATEGORIES_TTL_MS) {
    return categoryCatalog;
  }
  if (inflightCategoriesPromise) {
    return inflightCategoriesPromise;
  }

  inflightCategoriesPromise = (async () => {
    try {
      // Primary: `/site.json` contains user-accessible Lv1–Lv3 subcategories, `permission` bitmasks, `can_create_tag`, and `topic_template`!
      const siteRoot = await getJsonOrThrow("https://linux.do/site.json", !force);
      if (generation !== categoriesGeneration) return categoryCatalog;
      if (typeof siteRoot?.can_create_tag === "boolean") {
        siteCanCreateTag = siteRoot.can_create_tag;
      }
      if (Array.isArray(siteRoot?.categories) && siteRoot.categories.length > 0) {
        categoryCatalog = mergeCategoriesFromRawArray(siteRoot.categories, true);
        lastCategoriesFetchedAt = Date.now();
        return categoryCatalog;
      }
    } catch (error) {
      if (generation !== categoriesGeneration || pausedRead(error)) return categoryCatalog;
      // Fallback to public `/categories.json?include_subcategories=true` if `/site.json` fails
    }

    try {
      const data = await getJsonOrThrow("https://linux.do/categories.json?include_subcategories=true", true);
      if (generation !== categoriesGeneration) return categoryCatalog;
      const rawList: any[] = data?.category_list?.categories ?? [];
      if (rawList.length > 0) {
        categoryCatalog = mergeCategoriesFromRawArray(rawList, false);
        lastCategoriesFetchedAt = Date.now();
      }
    } catch {
      // Retain canonical Chinese catalog on offline/transient failure
    }
    return categoryCatalog;
  })().finally(() => {
    if (generation === categoriesGeneration) inflightCategoriesPromise = null;
  });

  return inflightCategoriesPromise;
}

/* ==================== 2. 当前登录用户会话与未读角标同步 ==================== */

/**
 * 统一解析 Discourse `/session/current.json`（及 MessageBus 通知推送）中的权威未读总数：
 * Discourse 将回复/提及/引用/私信归入 `unread_high_priority_notifications`，将普通点赞/徽章归入 `unread_notifications`，
 * 必须综合两者与 `all_unread_notifications_count` / `unread_private_messages`，避免高优回复未读被漏计。
 */
export function parseSessionUnreadCount(cu: any): number {
  if (!cu || typeof cu !== "object") return 0;
  const safe = (v: unknown): number => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const allUnread = safe(cu.all_unread_notifications_count);
  const regularUnread = safe(cu.unread_notifications);
  const highPriorityUnread = safe(cu.unread_high_priority_notifications);
  const unreadPm = safe(cu.unread_private_messages);
  return Math.max(
    allUnread,
    regularUnread + highPriorityUnread,
    highPriorityUnread,
    unreadPm
  );
}

export async function refreshCurrentUserSession(stillCurrent: () => boolean = () => true): Promise<{ profile: UserProfile | null; unread: number }> {
  const res = await siteRequest("https://linux.do/session/current.json", "GET", undefined, {
    "Discourse-Background": "true",
  });
  if (res.isChallenge || res.status >= 500 || res.status === 429) {
    throw new SiteError("Session check deferred", {
      isVerification: res.isChallenge,
      status: res.status,
      retryAfterMs: res.rateLimitedMs ?? 0,
    });
  }
  if (res.status === 404 || res.isUnauthenticated) {
    return { profile: null, unread: 0 };
  }
  const data = safeJson(res.body);
  const cu = data?.current_user;
  if (!stillCurrent() || !cu?.username) {
    return { profile: null, unread: 0 };
  }
  const profile: UserProfile = {
    userId: Number(cu.id || 0),
    username: String(cu.username),
    displayName: String(cu.name || cu.username),
    avatarTemplate: String(cu.avatar_template || ""),
    animatedAvatar: cu.animated_avatar ? String(cu.animated_avatar) : null,
    trustLevel: Number(cu.trust_level ?? 1),
    canUseTemplates: typeof cu.can_use_templates === "boolean" ? cu.can_use_templates : undefined,
    userTitle: cu.title ? String(cu.title) : null,
    admin: Boolean(cu.admin),
    moderator: Boolean(cu.moderator),
  };
  if (profile.avatarTemplate) {
    setBoundedMapEntry(userAvatarMemoryCache, profile.username.toLowerCase(), profile.avatarTemplate, MAX_USER_AVATAR_MEMORY_CACHE);
  }
  ensureNotificationOwner(profile.username);
  const rawUnread = parseSessionUnreadCount(cu);
  let unread = rawUnread;
  if (shortNotifCache) {
    const overlayedCache = overlayNotificationsWithLocalState(shortNotifCache.items);
    const cachedUnread = overlayedCache.filter((item) => !item.read).length;
    if (rawUnread > cachedUnread) {
      // 服务端回报了新增未读通知：立即使短缓存失效，既不压低新角标，也保证点进「消息」直接看到新通知
      invalidateNotificationShortCache();
      unread = rawUnread;
    } else if (Date.now() - shortNotifCache.ts <= SHORT_LIST_CACHE_TTL_MS) {
      unread = resolveAuthoritativeUnreadCount(overlayedCache, rawUnread, 60);
    }
  }
  await updateCurrentUserInRust(profile);
  if (stillCurrent()) await setUnreadBadgeInRust(unread);
  return { profile, unread };
}

/* ==================== 3. 首页话题流与关注动态流 ==================== */

function parseFlairFromObj(obj: any): FlairInfo | null {
  if (!obj || typeof obj !== "object") return null;
  const url = obj.flair_url ? String(obj.flair_url).trim() : "";
  if (!url) return null;
  return {
    url,
    name: obj.flair_name ? String(obj.flair_name) : null,
    bgColorHex: obj.flair_bg_color ? String(obj.flair_bg_color) : null,
    fgColorHex: obj.flair_color ? String(obj.flair_color) : null,
    groupId: obj.flair_group_id != null ? Number(obj.flair_group_id) : null,
  };
}

const knownBadgesCache = new Map<number, GrantedBadge>();

export function lookupCachedBadge(badgeId: number): GrantedBadge | undefined {
  return knownBadgesCache.get(badgeId);
}

export function parseGrantedBadgeObj(
  obj: any,
  fallbackId = 0,
  isFirstGrant = false
): GrantedBadge | null {
  if (!obj || typeof obj !== "object") return null;
  const nested = obj.badge && typeof obj.badge === "object" ? obj.badge : null;
  const target = nested || obj;
  const resolvedId = Number(nested?.id ?? obj.badge_id ?? target.id ?? fallbackId ?? 0);
  const known = resolvedId ? knownBadgesCache.get(resolvedId) : undefined;
  const rawName = String(target.name || obj.badge_name || known?.name || "").trim();
  if (!resolvedId && !rawName) return null;
  const badge: GrantedBadge = {
    id: resolvedId || known?.id || 0,
    name: rawName || `徽章 #${resolvedId}`,
    description: stripHtmlTags(String(target.description ?? known?.description ?? "")),
    longDescription: stripHtmlTags(
      String(target.long_description ?? known?.longDescription ?? "")
    ),
    badgeTypeId: Number(target.badge_type_id ?? known?.badgeTypeId ?? 3),
    icon: target.icon !== undefined ? (target.icon ? String(target.icon) : null) : known?.icon ?? null,
    imageUrl:
      target.image_url !== undefined || target.image !== undefined
        ? String(target.image_url || target.image || "") || null
        : known?.imageUrl ?? null,
    slug: String(target.slug || obj.badge_slug || known?.slug || ""),
    grantCount: Number(target.grant_count ?? known?.grantCount ?? 0),
    allowTitle: Boolean(target.allow_title ?? known?.allowTitle ?? false),
    badgeGroupingId: Number(target.badge_grouping_id ?? known?.badgeGroupingId ?? 0),
    isFirstTimeGrant: isFirstGrant,
    count: Number(obj.count ?? target.count ?? 1),
    grantedAt: String(obj.granted_at || target.granted_at || "").slice(0, 10) || undefined,
    isEarned: true,
  };
  if (badge.id > 0 && (target.name || obj.badge_name) && !isFirstGrant) {
    setBoundedMapEntry(knownBadgesCache, badge.id, badge, MAX_KNOWN_BADGES_CACHE);
  }
  return badge;
}

function readBadgeDefinitionsAny(elem: any): GrantedBadge[] {
  if (!elem) return [];
  if (Array.isArray(elem)) {
    return elem
      .map((x) => parseGrantedBadgeObj(x))
      .filter((x): x is GrantedBadge => Boolean(x));
  }
  if (typeof elem === "object") {
    return Object.entries(elem)
      .map(([k, v]) => parseGrantedBadgeObj(v, Number(k) || 0))
      .filter((x): x is GrantedBadge => Boolean(x));
  }
  return [];
}

function readTopicAuthorBadgesMap(root: any): Map<number, GrantedBadge[]> {
  const out = new Map<number, GrantedBadge[]>();
  if (!root || typeof root !== "object") return out;
  const stream = root.post_stream;
  readBadgeDefinitionsAny(root.badges);
  readBadgeDefinitionsAny(stream?.badges);
  const payload = root.user_badges || stream?.user_badges;
  if (!payload || typeof payload !== "object") return out;
  const defs = readBadgeDefinitionsAny(payload.badges);
  if (defs.length === 0) return out;
  const byId = new Map<number, GrantedBadge>();
  for (const d of defs) byId.set(d.id, d);
  const rawUsers = Array.isArray(payload.users)
    ? payload.users
    : payload.users && typeof payload.users === "object"
      ? Object.values(payload.users)
      : [];
  for (const rec of rawUsers as any[]) {
    const uid = Number(rec?.id || 0);
    const ids: any[] = Array.isArray(rec?.badge_ids) ? rec.badge_ids : [];
    if (!uid || ids.length === 0) continue;
    const seen = new Set<number>();
    const list: GrantedBadge[] = [];
    for (const rawId of ids) {
      const bid = Number(rawId);
      const found = byId.get(bid);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        list.push(found);
      }
    }
    const trustCandidates = list.filter((b) => b.badgeGroupingId === 4 && b.id >= 1 && b.id <= 4);
    const highestTrust =
      trustCandidates.length > 0 ? Math.max(...trustCandidates.map((b) => b.id)) : 0;
    out.set(
      uid,
      list.filter(
        (b) => b.badgeGroupingId !== 4 || b.id < 1 || b.id > 4 || b.id === highestTrust
      )
    );
  }
  return out;
}

function parsePostGrantedBadgesList(rawArr: any): GrantedBadge[] {
  if (!Array.isArray(rawArr) || rawArr.length === 0) return [];
  const seen = new Set<number>();
  const out: GrantedBadge[] = [];
  for (const item of rawArr) {
    let badge: GrantedBadge | null = null;
    if (typeof item === "number" || typeof item === "string") {
      const cached = knownBadgesCache.get(Number(item));
      if (cached) badge = { ...cached, isFirstTimeGrant: true };
    } else if (item && typeof item === "object") {
      badge = parseGrantedBadgeObj(item, 0, true);
    }
    if (badge && badge.id > 0 && !seen.has(badge.id)) {
      seen.add(badge.id);
      out.push(badge);
    }
  }
  return out;
}

function isTodayMonthDay(rawDate?: string | null, requirePreviousYear = false): boolean {
  if (!rawDate) return false;
  const m = String(rawDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false;
  const now = new Date();
  const yr = Number(m[1]);
  const mo = Number(m[2]);
  const dy = Number(m[3]);
  if (requirePreviousYear && yr >= now.getFullYear()) return false;
  return mo === now.getMonth() + 1 && dy === now.getDate();
}

function localizeSmallActionCode(code: string): string {
  const c = code.toLowerCase();
  if (c === "closed.enabled") return "已关闭此话题";
  if (c === "closed.disabled") return "已重新开启此话题";
  if (c === "archived.enabled") return "已归档此话题";
  if (c === "archived.disabled") return "已取消归档此话题";
  if (c === "pinned.enabled" || c === "pinned_globally.enabled") return "已置顶此话题";
  if (c === "pinned.disabled" || c === "pinned_globally.disabled") return "已取消置顶";
  if (c === "visible.enabled" || c === "public_topic") return "已设为公开话题";
  if (c === "visible.disabled") return "已设为隐藏话题";
  if (c === "split_topic") return "已拆分部分回复至新话题";
  if (c === "invited_user" || c === "invited_group") return "邀请了成员参与讨论";
  if (c === "autobumped") return "话题已自动顶起";
  return "更新了话题状态";
}

function mapTopicListEntry(t: any, usersMap: Map<number, any>): TopicSummary {
  const opEntry =
    (t.posters ?? []).find(
      (p: any) =>
        String(p.description || "").includes("Original Poster") ||
        String(p.description || "").includes("原始发帖人")
    ) ?? t.posters?.[0];
  const opUser = (opEntry && usersMap.get(Number(opEntry.user_id))) || t.user || {};
  const catId = t.category_id ? Number(t.category_id) : undefined;
  const catMeta = findCategoryMeta(catId);
  const fallbackCatName = catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined;
  const tags: string[] = Array.isArray(t.tags)
    ? t.tags.map((tg: any) => (typeof tg === "string" ? tg : String(tg?.name || ""))).filter(Boolean)
    : [];

  const opUsername = String(opUser.username || t.last_poster_username || "linuxdo");
  const opTpl = String(opUser.avatar_template || "");
  if (opUsername && opTpl) {
    setBoundedMapEntry(userAvatarMemoryCache, opUsername.toLowerCase(), opTpl, MAX_USER_AVATAR_MEMORY_CACHE);
  }

  return {
    id: Number(t.id),
    title: String(t.fancy_title ? stripHtmlEntities(t.title || stripHtmlTags(t.fancy_title)) : t.title || ""),
    slug: String(t.slug || "topic"),
    excerpt: t.excerpt ? stripHtmlTags(String(t.excerpt)) : undefined,
    postsCount: Number(t.posts_count || 1),
    replyCount: Math.max(0, Number(t.posts_count || 1) - 1, Number(t.reply_count || 0)),
    views: Number(t.views || 0),
    likeCount: Number(t.like_count || 0),
    highestPostNumber: Number(t.highest_post_number || t.posts_count || 1),
    lastReadPostNumber: t.last_read_post_number != null ? Number(t.last_read_post_number) : undefined,
    unreadPosts: Number(t.unread_posts || t.unread || 0),
    unseen: Boolean(t.unseen),
    pinned: Boolean(t.pinned || t.pinned_globally),
    closed: Boolean(t.closed),
    archived: Boolean(t.archived),
    bookmarked: Boolean(t.bookmarked),
    hasAcceptedAnswer: Boolean(t.has_accepted_answer),
    categoryId: catId,
    categoryName: catMeta?.displayName || fallbackCatName,
    categoryColorHex: catMeta?.colorHex,
    tags,
    createdAt: String(t.created_at || ""),
    lastPostedAt: String(t.last_posted_at || t.bumped_at || t.created_at || ""),
    originalPoster: {
      userId: Number(opUser.id || 0),
      username: opUsername,
      name: opUser.name ? String(opUser.name) : undefined,
      avatarTemplate: opTpl,
      animatedAvatar: opUser.animated_avatar ? String(opUser.animated_avatar) : null,
      primaryGroupName: opUser.primary_group_name ? String(opUser.primary_group_name) : null,
      flair: parseFlairFromObj(opUser),
    },
  };
}

export async function fetchTopicFeed(params: {
  sort: string;
  page?: number;
  categoryId?: number | null;
  tag?: string | null;
  topPeriod?: string;
  username?: string;
  background?: boolean;
  bypassShortCache?: boolean;
}): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  const page = Math.max(0, params.page ?? 0);
  const sort = params.sort || "latest";

  // `follow` stream uses `discourse-follow` plugin endpoint (`/follow/posts/{username}.json?limit=30`)
  if (sort === "follow") {
    const uname = (params.username || "").trim();
    if (!uname) {
      throw new SiteError("请先登录账号查看关注动态", { isAuthRequired: true, status: 401 });
    }
    const cursorKeyPrefix = `${uname.toLowerCase()}:`;
    let cursorParam = "";
    if (page === 0) {
      if (!params.background) {
        for (const k of Array.from(followFeedCursors.keys())) {
          if (k.startsWith(cursorKeyPrefix)) followFeedCursors.delete(k);
        }
      }
    } else {
      const cursor = followFeedCursors.get(`${cursorKeyPrefix}${page}`);
      if (!cursor) return { topics: [], hasMore: false };
      cursorParam = `&created_before=${encodeURIComponent(cursor)}`;
    }

    const followUrl = `https://linux.do/follow/posts/${encodeURIComponent(uname)}.json?limit=30${cursorParam}`;
    const data = await getJsonOrThrow(followUrl, Boolean(params.background));
    const postsArr: any[] | null = Array.isArray(data?.posts)
      ? data.posts
      : Array.isArray(data?.feed)
        ? data.feed
        : null;

    if (postsArr) {
      const hasMore = Boolean(data?.extras?.has_more);
      const lastIso = postsArr.length > 0 ? String(postsArr[postsArr.length - 1]?.created_at || "") : "";
      if (!params.background && hasMore && lastIso) {
        setBoundedMapEntry(followFeedCursors, `${cursorKeyPrefix}${page + 1}`, lastIso, MAX_FOLLOW_FEED_CURSORS);
      }
      const seenTopics = new Set<number>();
      const mapped: TopicSummary[] = postsArr
        .map((pObj: any) => {
          const tObj = pObj.topic || {};
          const uObj = pObj.user || {};
          const tid = Number(tObj.id || pObj.topic_id || 0);
          if (!tid) return null;
          const catId = Number(tObj.category_id || pObj.category_id || 4);
          const catMeta = findCategoryMeta(catId);
          const postNumber = Number(pObj.post_number || 1);
          const postsCount = Math.max(1, Number(tObj.posts_count ?? (postNumber > 1 ? 2 : 1)));
          const tags: string[] = Array.isArray(tObj.tags)
            ? tObj.tags.map((tg: any) => (typeof tg === "string" ? tg : String(tg?.name || ""))).filter(Boolean)
            : [];
          return {
            id: tid,
            title: String(tObj.title || pObj.title || stripHtmlTags(String(tObj.fancy_title || "")) || `话题 #${tid}`),
            slug: String(tObj.slug || pObj.slug || "topic"),
            excerpt: stripHtmlTags(String(pObj.excerpt || pObj.cooked || "")).slice(0, 180) || undefined,
            postsCount,
            replyCount: Math.max(0, Number(tObj.reply_count ?? postsCount - 1)),
            views: Number(tObj.views || 0),
            likeCount: Number(tObj.like_count || 0),
            highestPostNumber: Math.max(Number(tObj.highest_post_number || postsCount), postNumber),
            unreadPosts: 0,
            unseen: Boolean(tObj.unseen),
            pinned: false,
            closed: Boolean(tObj.closed),
            archived: Boolean(tObj.archived),
            bookmarked: Boolean(tObj.bookmarked),
            hasAcceptedAnswer: Boolean(tObj.has_accepted_answer),
            categoryId: catId,
            categoryName: catMeta?.displayName || CANONICAL_NAME_BY_ID.get(catId),
            categoryColorHex: catMeta?.colorHex,
            tags,
            createdAt: String(pObj.created_at || ""),
            lastPostedAt: String(pObj.created_at || ""),
            originalPoster: {
              userId: Number(uObj.id || 0),
              username: String(uObj.username || pObj.username || "linuxdo"),
              name: uObj.name ? String(uObj.name) : undefined,
              avatarTemplate: String(uObj.avatar_template || pObj.avatar_template || ""),
              animatedAvatar: uObj.animated_avatar ? String(uObj.animated_avatar) : null,
              primaryGroupName: uObj.primary_group_name ? String(uObj.primary_group_name) : null,
            },
          } as TopicSummary;
        })
        .filter((x): x is TopicSummary => Boolean(x))
        .filter((item) => {
          const catOk =
            !params.categoryId ||
            item.categoryId === params.categoryId ||
            findCategoryMeta(item.categoryId)?.parentId === params.categoryId;
          const tagOk =
            !params.tag ||
            item.tags.some((tg) => tg.toLowerCase() === params.tag!.trim().toLowerCase());
          if (!catOk || !tagOk || seenTopics.has(item.id)) return false;
          seenTopics.add(item.id);
          return true;
        });

      return { topics: mapped, hasMore: hasMore && Boolean(lastIso) };
    }
  }

  // Standard Discourse topic list routes (aligned 1:1 with LinDoNetworkStack.kt lines 3153–3202)
  const sortSuffix = ["top", "new", "unread", "hot"].includes(sort) ? `/l/${sort}.json` : ".json";
  let basePath: string;
  const encodedTag = params.tag?.trim() ? encodeURIComponent(params.tag.trim()) : null;
  if (params.categoryId) {
    const cat = findCategoryMeta(params.categoryId);
    const catPrefix = !cat
      ? `c/${params.categoryId}`
      : cat.hasServerParent && cat.parentSlug && !cat.slug.includes("/")
        ? `c/${cat.parentSlug}/${cat.slug}/${cat.id}`
        : `c/${cat.slug}/${cat.id}`;
    basePath = encodedTag ? `tags/${catPrefix}/${encodedTag}${sortSuffix}` : `${catPrefix}${sortSuffix}`;
  } else if (encodedTag) {
    basePath = `tag/${encodedTag}${sortSuffix}`;
  } else {
    basePath = `${sort}.json`;
  }

  const qs = ["no_definitions=true"];
  if (sort === "top") {
    qs.push(`period=${encodeURIComponent(params.topPeriod || "daily")}`);
  }
  if (page > 0) {
    qs.push(`page=${page}`);
  }
  const url = `https://linux.do/${basePath}?${qs.join("&")}`;
  const canUseShortCache =
    page === 0 &&
    !params.background &&
    !params.bypassShortCache &&
    Date.now() >= forceNextRetryUntilMs;
  if (canUseShortCache) {
    const hit = shortFeedCache.get(url);
    if (hit && Date.now() - hit.ts <= SHORT_LIST_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  const data = await getJsonOrThrow(url, Boolean(params.background));
  const usersMap = new Map<number, any>();
  for (const u of data?.users ?? []) {
    usersMap.set(Number(u.id), u);
  }

  // A 200 error envelope is not a successful empty ranking. Keep the previous
  // list available for manual retry, but accept a real empty topics array.
  const receivedTopics = data?.topic_list?.topics ?? data?.topics;
  if (sort === "top" && !Array.isArray(receivedTopics)) {
    throw new SiteError("热门话题响应不完整，请稍后重试");
  }
  const rawTopics: any[] = receivedTopics ?? [];
  const topics = rawTopics.map((t) => mapTopicListEntry(t, usersMap));
  const moreUrl = data?.topic_list?.more_topics_url;
  const result = {
    topics,
    hasMore: data?.topic_list && "more_topics_url" in data.topic_list
      ? Boolean(moreUrl)
      : rawTopics.length >= (Number(data?.topic_list?.per_page) || 15),
  };
  if (page === 0 && topics.length > 0) {
    const nowMs = Date.now();
    for (const [k, v] of shortFeedCache.entries()) {
      if (nowMs - v.ts > SHORT_LIST_CACHE_TTL_MS) shortFeedCache.delete(k);
    }
    setBoundedMapEntry(shortFeedCache, url, { ts: nowMs, data: result }, MAX_SHORT_FEED_CACHE);
  }
  return result;
}

export function buildCustomRangeTopSearchQuery(params: {
  after?: string;
  before?: string;
  order?: CustomTopOrder;
  categorySlug?: string | null;
  categoryId?: number | null;
  tag?: string | null;
}): string {
  const parts: string[] = ["in:first"];
  const cleanAfter = (params.after || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanAfter)) {
    parts.push(`after:${cleanAfter}`);
  }
  const cleanBefore = (params.before || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanBefore)) {
    parts.push(`before:${cleanBefore}`);
  }
  let resolvedCatSlug = (params.categorySlug || "").trim().replace(/^#/, "");
  if (!resolvedCatSlug && params.categoryId) {
    const cat = findCategoryMeta(params.categoryId);
    if (cat) {
      resolvedCatSlug =
        cat.hasServerParent && cat.parentSlug && !cat.slug.includes("/")
          ? `${cat.parentSlug}:${cat.slug}`
          : cat.slug.replace("/", ":");
    }
  }
  if (resolvedCatSlug) {
    parts.push(`category:${resolvedCatSlug}`);
  }
  const cleanTag = (params.tag || "").trim().replace(/^#/, "");
  if (cleanTag) {
    parts.push(`tags:${cleanTag}`);
  }
  const order: CustomTopOrder =
    params.order === "views" || params.order === "posts" ? params.order : "likes";
  parts.push(`order:${order}`);
  return parts.join(" ");
}

export async function fetchCustomRangeTopTopics(params: {
  after?: string;
  before?: string;
  order?: CustomTopOrder;
  categorySlug?: string | null;
  categoryId?: number | null;
  tag?: string | null;
  page?: number;
  bypassShortCache?: boolean;
}): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  const safePage = Math.max(1, Math.floor(params.page ?? 1));
  const query = buildCustomRangeTopSearchQuery(params);
  const url = `https://linux.do/search.json?q=${encodeURIComponent(query)}&page=${safePage}`;

  const canUseShortCache =
    safePage === 1 &&
    !params.bypassShortCache &&
    Date.now() >= forceNextRetryUntilMs;
  if (canUseShortCache) {
    const hit = shortFeedCache.get(url);
    if (hit && Date.now() - hit.ts <= SHORT_LIST_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  // Strictly background=true (`Discourse-Background: true`) so custom-range searches NEVER trigger foreground CF popups
  const data = await getJsonOrThrow(url, true);

  const topicsMap = new Map<number, any>();
  for (const t of data?.topics ?? []) {
    const tid = Number(t?.id || 0);
    if (tid > 0) topicsMap.set(tid, t);
  }
  const usersMap = new Map<number, any>();
  for (const u of data?.users ?? []) {
    const uid = Number(u?.id || 0);
    if (uid > 0) usersMap.set(uid, u);
  }

  const seenTopicIds = new Set<number>();
  const topics: TopicSummary[] = [];

  const mapSearchTopicAndPost = (t: any, p?: any): TopicSummary | null => {
    const tid = Number(t?.id || p?.topic_id || 0);
    if (!(tid > 0) || seenTopicIds.has(tid)) return null;
    seenTopicIds.add(tid);

    if (t && Array.isArray(t.posters) && t.posters.length > 0 && usersMap.size > 0) {
      const mapped = mapTopicListEntry(t, usersMap);
      if (p?.blurb && !mapped.excerpt) {
        mapped.excerpt = stripHtmlTags(String(p.blurb)).slice(0, 180) || undefined;
      }
      if (p?.like_count != null && mapped.likeCount === 0) {
        mapped.likeCount = Number(p.like_count || 0);
      }
      return mapped;
    }

    const catId = t?.category_id != null ? Number(t.category_id) : undefined;
    const catMeta = findCategoryMeta(catId);
    const fallbackCatName = catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined;
    const postsCount = Math.max(1, Number(t?.posts_count || 1));
    const replyCount = Math.max(0, postsCount - 1, Number(t?.reply_count || 0));
    const tags: string[] = Array.isArray(t?.tags)
      ? t.tags
          .map((tg: any) => (typeof tg === "string" ? tg : String(tg?.name || "")))
          .filter(Boolean)
      : [];
    const opUsername = String(
      p?.username || t?.last_poster_username || "linuxdo"
    ).trim() || "linuxdo";
    const opName = p?.name ? String(p.name).trim() || undefined : undefined;
    const opAvatar = String(p?.avatar_template || "");
    const rawTitle = String(
      t?.title || t?.fancy_title || p?.topic_title_headline || `话题 #${tid}`
    );

    return {
      id: tid,
      title: stripHtmlTags(rawTitle) || `话题 #${tid}`,
      slug: String(t?.slug || "topic"),
      excerpt: stripHtmlTags(String(p?.blurb || t?.excerpt || "")).slice(0, 180) || undefined,
      postsCount,
      replyCount,
      views: Number(t?.views || 0),
      likeCount: Math.max(Number(t?.like_count || 0), Number(p?.like_count || 0)),
      highestPostNumber: Number(t?.highest_post_number || postsCount),
      lastReadPostNumber:
        t?.last_read_post_number != null ? Number(t.last_read_post_number) : undefined,
      unreadPosts: Number(t?.unread_posts || t?.unread || 0),
      unseen: Boolean(t?.unseen),
      pinned: Boolean(t?.pinned || t?.pinned_globally),
      closed: Boolean(t?.closed),
      archived: Boolean(t?.archived),
      bookmarked: Boolean(t?.bookmarked),
      hasAcceptedAnswer: Boolean(t?.has_accepted_answer),
      categoryId: catId,
      categoryName: catMeta?.displayName || fallbackCatName,
      categoryColorHex: catMeta?.colorHex,
      tags,
      createdAt: String(t?.created_at || p?.created_at || ""),
      lastPostedAt: String(t?.last_posted_at || t?.bumped_at || t?.created_at || p?.created_at || ""),
      originalPoster: {
        userId: Number(p?.user_id || 0),
        username: opUsername,
        name: opName,
        avatarTemplate: opAvatar,
        animatedAvatar: p?.animated_avatar ? String(p.animated_avatar) : null,
        primaryGroupName: p?.primary_group_name ? String(p.primary_group_name) : null,
        flair: p ? parseFlairFromObj(p) : null,
      },
    };
  };

  for (const p of data?.posts ?? []) {
    const tid = Number(p?.topic_id || 0);
    if (!(tid > 0)) continue;
    const item = mapSearchTopicAndPost(topicsMap.get(tid), p);
    if (item) topics.push(item);
  }
  for (const t of data?.topics ?? []) {
    const item = mapSearchTopicAndPost(t, undefined);
    if (item) topics.push(item);
  }

  const result = {
    topics,
    hasMore: Boolean(data?.grouped_search_result?.more_full_page_results),
  };

  if (safePage === 1 && topics.length > 0) {
    const nowMs = Date.now();
    for (const [k, v] of shortFeedCache.entries()) {
      if (nowMs - v.ts > SHORT_LIST_CACHE_TTL_MS) shortFeedCache.delete(k);
    }
    setBoundedMapEntry(shortFeedCache, url, { ts: nowMs, data: result }, MAX_SHORT_FEED_CACHE);
  }

  return result;
}

/* ==================== 4. 话题阅读器、投票、嵌套回复、小火箭助力与解答采纳 ==================== */

function parsePollsOnPost(p: any): PostPollModel[] {
  if (!Array.isArray(p?.polls) || p.polls.length === 0) return [];
  const userPollsVotes = p.polls_votes && typeof p.polls_votes === "object" ? p.polls_votes : {};
  return p.polls
    .map((pl: any): PostPollModel | null => {
      const name = String(pl?.name || "poll");
      const rawOptions: any[] = Array.isArray(pl?.options) ? pl.options : [];
      if (rawOptions.length === 0) return null;
      const myVotesRaw = userPollsVotes[name];
      const myVotes = Array.isArray(myVotesRaw) ? myVotesRaw.map((v: any) => String(v)) : [];
      return {
        name,
        type: pl.type === "multiple" ? "multiple" : pl.type === "number" ? "number" : "regular",
        status: String(pl.status || "open").toLowerCase() === "closed" ? "closed" : "open",
        results: pl.results || "always",
        options: rawOptions.map((o: any) => ({
          id: String(o.id || ""),
          html: String(o.html || ""),
          votes: Number(o.votes || 0),
        })),
        voters: Number(pl.voters || 0),
        min: pl.min != null ? Number(pl.min) : undefined,
        max: pl.max != null ? Number(pl.max) : undefined,
        title: pl.title ? String(pl.title) : undefined,
        isPublic: pl.public === true || String(pl.public || "").toLowerCase() === "true",
        myVotes,
        // 投票截止时间（ISO 字符串）与显式投票权限（兼容 snake_case / camelCase）。
        close: pl.close ? String(pl.close) : undefined,
        canVote:
          typeof pl.can_vote === "boolean"
            ? pl.can_vote
            : typeof pl.canVote === "boolean"
              ? pl.canVote
              : undefined,
      };
    })
    .filter((x: PostPollModel | null): x is PostPollModel => Boolean(x));
}

export function parsePostModel(
  p: any,
  fallbackTopicId: number,
  authorBadgesMap?: Map<number, GrantedBadge[]>,
  lastReadPostNumber?: number | null
): PostItemModel {
  const reactions: PostReactionItem[] = Array.isArray(p.reactions)
    ? p.reactions
        .map((r: any) => ({ id: String(r.id || ""), count: Number(r.count || 0) }))
        .filter((r: PostReactionItem) => r.id && r.count > 0)
    : [];

  const currentReaction = p.current_user_reaction?.id
    ? String(p.current_user_reaction.id)
    : p.current_user_used_main_reaction
      ? "heart"
      : null;

  const hasBoostsField = Array.isArray(p.boosts);
  const hasCanBoostField = typeof p.can_boost === "boolean";
  const boosts: PostBoostItem[] = hasBoostsField
    ? p.boosts.map((b: any) => ({
        id: Number(b.id || 0),
        username: String(b.user?.username || b.username || ""),
        displayName: b.user?.name ? String(b.user.name) : undefined,
        avatarTemplate: String(b.user?.avatar_template || b.avatar_template || ""),
        cooked: String(b.cooked || b.raw || ""),
        canDelete: Boolean(b.can_delete),
      }))
    : [];

  const linkCounts: PostLinkCountItem[] = Array.isArray(p.link_counts)
    ? (() => {
        const seen = new Set<string>();
        const out: PostLinkCountItem[] = [];
        for (const rawLink of p.link_counts) {
          const url = String(rawLink?.url || "").trim();
          const title = stripHtmlTags(String(rawLink?.title || "")).trim();
          if (!url || !title) continue;
          const internal = Boolean(rawLink?.internal);
          const reflection = Boolean(rawLink?.reflection);
          const parsedTopic = parseInternalTopicLink(url);
          const dedupeKey = parsedTopic
            ? `t:${parsedTopic.topicId}:${reflection ? 1 : 0}`
            : `u:${url}:${reflection ? 1 : 0}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          out.push({
            url,
            title,
            clicks: Number(rawLink?.clicks || 0),
            internal: internal || Boolean(parsedTopic),
            reflection,
            topicId: parsedTopic?.topicId,
            postNumber: parsedTopic?.postNumber,
          });
        }
        return out;
      })()
    : [];

  const userId = Number(p.user_id || 0);
  const username = String(p.username || "");
  const avatarTemplate = String(p.avatar_template || "");
  if (username && avatarTemplate) {
    setBoundedMapEntry(userAvatarMemoryCache, username.toLowerCase(), avatarTemplate, MAX_USER_AVATAR_MEMORY_CACHE);
  }

  const postNumber = Number(p.post_number || 1);
  const postType = Number(p.post_type || 1);
  const actionCode = p.action_code ? String(p.action_code).trim() : "";
  const isSmallAction = postType === 3 || Boolean(actionCode);
  const rawCooked = String(p.cooked || "").trim();
  const isDeletedTombstone =
    Boolean(p.user_deleted) ||
    rawCooked.includes("(帖子已被作者删除)") ||
    rawCooked.includes("（帖子已被作者删除）");

  const cookedHtml =
    !rawCooked && isSmallAction
      ? `<p><em>${actionCode ? localizeSmallActionCode(actionCode) : "话题动态更新"}</em></p>`
      : rawCooked;

  const userStatusObj = p.user_status && typeof p.user_status === "object" ? p.user_status : null;
  const userStatus =
    userStatusObj && (userStatusObj.emoji || userStatusObj.description)
      ? {
          emoji: userStatusObj.emoji ? String(userStatusObj.emoji) : null,
          description: userStatusObj.description ? String(userStatusObj.description) : null,
        }
      : null;

  const rawRead = typeof p.read === "boolean" ? p.read : undefined;
  const isRead =
    rawRead === true
      ? true
      : lastReadPostNumber != null && lastReadPostNumber > 0
        ? postNumber <= lastReadPostNumber && rawRead !== false
        : rawRead === false
          ? false
          : true;

  const likeAction = Array.isArray(p.actions_summary)
    ? p.actions_summary.find((a: any) => Number(a?.id) === 2)
    : undefined;
  const yours = Boolean(p.yours);
  const canLike = yours
    ? false
    : typeof likeAction?.can_act === "boolean"
      ? likeAction.can_act
      : undefined;

  const replyUser = p.reply_to_user || {};
  return {
    id: Number(p.id),
    topicId: Number(p.topic_id || fallbackTopicId),
    postNumber,
    userId,
    username,
    displayName: String(p.name || p.display_username || username),
    avatarTemplate,
    animatedAvatar: p.animated_avatar ? String(p.animated_avatar) : null,
    primaryGroupName: p.primary_group_name ? String(p.primary_group_name) : null,
    userTitle: p.user_title ? String(p.user_title) : null,
    titleIsGroup: Boolean(p.title_is_group),
    trustLevel: Number(p.trust_level ?? 1),
    isModerator: Boolean(p.moderator),
    isGroupModerator: Boolean(p.group_moderator || p.category_group_moderator),
    isAdmin: Boolean(p.admin),
    flair: parseFlairFromObj(p),
    userStatus,
    iosDeviceName: p.ios_device_name ? String(p.ios_device_name).trim() || null : null,
    isTodayBirthday: isTodayMonthDay(p.user_birthdate, false),
    isTodayCakeday: isTodayMonthDay(p.user_cakedate, true),
    badgesGranted: parsePostGrantedBadgesList(p.badges_granted),
    authorBadges: authorBadgesMap?.get(userId) ?? [],
    createdAt: String(p.created_at || ""),
    cookedHtml,
    raw: p.raw ? String(p.raw) : undefined,
    replyCount: Number(p.reply_count || 0),
    replyToPostNumber: p.reply_to_post_number ? Number(p.reply_to_post_number) : null,
    replyToUsername: replyUser.username ? String(replyUser.username) : null,
    replyToDisplayName: replyUser.name
      ? String(replyUser.name)
      : replyUser.username
        ? String(replyUser.username)
        : null,
    replyToAvatarTemplate: replyUser.avatar_template
      ? String(replyUser.avatar_template)
      : replyUser.username
        ? userAvatarMemoryCache.get(String(replyUser.username).toLowerCase()) || null
        : null,
    likeCount:
      reactions.reduce((acc, r) => acc + r.count, 0) ||
      Number((p.actions_summary ?? []).find((a: any) => Number(a.id) === 2)?.count || p.like_count || 0),
    liked: Boolean(
      currentReaction || (p.actions_summary ?? []).find((a: any) => Number(a.id) === 2)?.acted
    ),
    isRead,
    currentUserReaction: currentReaction,
    reactions,
    boosts,
    linkCounts,
    canBoost: hasCanBoostField ? Boolean(p.can_boost) : false,
    hasBoostsField,
    hasCanBoostField,
    polls: parsePollsOnPost(p),
    bookmarked: Boolean(p.bookmarked),
    bookmarkId: p.bookmark_id ? Number(p.bookmark_id) : null,
    bookmarkName: p.bookmark_name ? String(p.bookmark_name) : null,
    bookmarkReminderAt: p.bookmark_reminder_at ? String(p.bookmark_reminder_at) : null,
    version: Number(p.version || 1),
    updatedAt: p.updated_at ? String(p.updated_at) : null,
    canViewEditHistory:
      p.can_view_edit_history !== undefined
        ? Boolean(p.can_view_edit_history)
        : Number(p.version || 1) > 1,
    editReason: p.edit_reason ? String(p.edit_reason) : null,
    canEdit: Boolean(p.can_edit ?? p.yours),
    canDelete: Boolean(p.can_delete),
    yours,
    canLike,
    isSmallAction,
    actionCode: actionCode || null,
    isDeletedTombstone,
    acceptedAnswer: Boolean(p.accepted_answer),
    canAcceptAnswer: Boolean(p.can_accept_answer),
    userSignature: typeof p.user_signature === "string" && p.user_signature.trim() ? p.user_signature.trim() : null,
  };
}

const TOPIC_DETAIL_CACHE_TTL_MS = 90_000;
const TOPIC_DETAIL_CACHE_MAX = 16;
const topicDetailMemoryCache = new Map<number, { ts: number; detail: TopicDetailModel }>();
let lastTopicTrackVisitAtMs = 0;

const SHORT_LIST_CACHE_TTL_MS = 12000;
const shortFeedCache = new Map<string, { ts: number; data: { topics: TopicSummary[]; hasMore: boolean } }>();
let shortNotifCache: { ts: number; items: NotificationItem[]; nextPageUrl: string | null } | null = null;
let notifCacheEpoch = 0;

const MAX_TRACKED_NOTIF_IDS = 1000;
const MAX_PENDING_MARK_READ_IDS = 500;
const POST_FLOOR_READABLE_NOTIF_TYPES = new Set([1, 2, 3, 6, 9, 15, 17, 36, 37, 38, 801, 802]);
let notificationOwner = "";

function isNotifAutoReadableByTopicFloor(item: NotificationItem): boolean {
  return (
    Boolean(item.topicId && item.topicId > 0) &&
    Boolean(item.postNumber && item.postNumber > 0) &&
    !item.isConsolidatedReplies &&
    (item.count ?? 0) <= 1 &&
    POST_FLOOR_READABLE_NOTIF_TYPES.has(item.notificationType)
  );
}
const locallyReadNotifIds = new Set<number>();
const pendingMarkReadNotifIds = new Set<number>();
const confirmedTopicReadFloors = new Map<number, number>();
let inFlightMarkReadDrain: Promise<void> | null = null;

function addBoundedSetId(set: Set<number>, id: number, maxEntries: number): boolean {
  if (id <= 0) return false;
  if (set.has(id)) return false;
  set.add(id);
  while (set.size > maxEntries) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  return true;
}

function ensureNotificationOwner(username?: string | null): void {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean) return;
  if (notificationOwner && notificationOwner !== clean) {
    locallyReadNotifIds.clear();
    pendingMarkReadNotifIds.clear();
    confirmedTopicReadFloors.clear();
    invalidateNotificationShortCache();
  }
  notificationOwner = clean;
}

export function resetNotificationReadState(): void {
  recoveryEpoch++;
  inflightGetRequests.clear();
  cardReads.clear();
  notificationOwner = "";
  locallyReadNotifIds.clear();
  pendingMarkReadNotifIds.clear();
  confirmedTopicReadFloors.clear();
  invalidateNotificationShortCache();
}

export function invalidateNotificationShortCache(): void {
  notifCacheEpoch += 1;
  shortNotifCache = null;
  for (const key of inflightGetRequests.keys()) {
    if (key.endsWith(":https://linux.do/notifications.json?limit=60&silent=true")) {
      inflightGetRequests.delete(key);
    }
  }
}

export function resolveAuthoritativeUnreadCount(
  pageZeroItems: NotificationItem[],
  previousCount: number,
  pageSizeLimit = 60
): number {
  const pageUnread = pageZeroItems.filter((item) => !item.read).length;
  if (pageZeroItems.length < pageSizeLimit || pageUnread < pageZeroItems.length) {
    return pageUnread;
  }
  return Math.max(Math.max(0, previousCount), pageUnread);
}

function overlayNotificationsWithLocalState(items: NotificationItem[]): NotificationItem[] {
  if (items.length === 0) return items;
  return items.map((item) => {
    if (item.read) {
      pendingMarkReadNotifIds.delete(item.id);
      return item;
    }
    const readLocally = locallyReadNotifIds.has(item.id);
    const confirmedFloor = item.topicId && item.topicId > 0
      ? confirmedTopicReadFloors.get(item.topicId) ?? 0
      : 0;
    const readByTopicFloor =
      isNotifAutoReadableByTopicFloor(item) &&
      confirmedFloor >= (item.postNumber ?? 0);
    if (readLocally || readByTopicFloor) {
      addBoundedSetId(locallyReadNotifIds, item.id, MAX_TRACKED_NOTIF_IDS);
      if (readByTopicFloor) {
        addBoundedSetId(pendingMarkReadNotifIds, item.id, MAX_PENDING_MARK_READ_IDS);
      }
      return { ...item, read: true };
    }
    return item;
  });
}

function applySingleNotifReadLocally(notificationId: number): boolean {
  if (notificationId <= 0) return false;
  const addedToLedger = addBoundedSetId(locallyReadNotifIds, notificationId, MAX_TRACKED_NOTIF_IDS);
  addBoundedSetId(pendingMarkReadNotifIds, notificationId, MAX_PENDING_MARK_READ_IDS);
  let transitioned = false;
  if (shortNotifCache) {
    shortNotifCache = {
      ...shortNotifCache,
      items: shortNotifCache.items.map((item) => {
        if (item.id === notificationId && !item.read) {
          transitioned = true;
          return { ...item, read: true };
        }
        return item;
      }),
    };
  }
  return transitioned || addedToLedger;
}

export function recordConfirmedTopicFloorForNotifications(topicId: number, floor: number): number {
  if (topicId <= 0 || floor <= 0) return 0;
  const prev = confirmedTopicReadFloors.get(topicId) ?? 0;
  const updatedFloor = Math.max(prev, floor);
  if (updatedFloor > prev) {
    confirmedTopicReadFloors.delete(topicId);
    confirmedTopicReadFloors.set(topicId, updatedFloor);
    while (confirmedTopicReadFloors.size > 1500) {
      const oldest = confirmedTopicReadFloors.keys().next().value;
      if (oldest === undefined) break;
      confirmedTopicReadFloors.delete(oldest);
    }
  }
  if (!shortNotifCache || shortNotifCache.items.length === 0) {
    return 0;
  }
  let newlyMarked = 0;
  shortNotifCache = {
    ...shortNotifCache,
    items: shortNotifCache.items.map((item) => {
      if (
        !item.read &&
        isNotifAutoReadableByTopicFloor(item) &&
        item.topicId === topicId &&
        updatedFloor >= (item.postNumber ?? 0)
      ) {
        newlyMarked += 1;
        addBoundedSetId(locallyReadNotifIds, item.id, MAX_TRACKED_NOTIF_IDS);
        addBoundedSetId(pendingMarkReadNotifIds, item.id, MAX_PENDING_MARK_READ_IDS);
        return { ...item, read: true };
      }
      return item;
    }),
  };
  if (newlyMarked > 0) {
    void drainPendingMarkReads();
  }
  return newlyMarked;
}

export function getShortCachedUnreadCount(): number | null {
  if (!shortNotifCache) return null;
  return shortNotifCache.items.filter((x) => !x.read).length;
}

export function clearTopicDetailCache(): void {
  cardReads.clear();
  topicDetailMemoryCache.clear();
  shortFeedCache.clear();
  invalidateNotificationShortCache();
}

export function getCachedTopicDetail(topicId: number): TopicDetailModel | null {
  const hit = topicDetailMemoryCache.get(topicId);
  if (!hit) return null;
  if (Date.now() - hit.ts > TOPIC_DETAIL_CACHE_TTL_MS) {
    topicDetailMemoryCache.delete(topicId);
    return null;
  }
  topicDetailMemoryCache.delete(topicId);
  topicDetailMemoryCache.set(topicId, hit);
  return hit.detail;
}

export function putCachedTopicDetail(detail: TopicDetailModel): void {
  if (!detail || detail.id <= 0 || detail.posts.length === 0) return;
  const nowMs = Date.now();
  for (const [k, v] of topicDetailMemoryCache.entries()) {
    if (nowMs - v.ts > TOPIC_DETAIL_CACHE_TTL_MS) topicDetailMemoryCache.delete(k);
  }
  topicDetailMemoryCache.delete(detail.id);
  topicDetailMemoryCache.set(detail.id, { ts: nowMs, detail });
  while (topicDetailMemoryCache.size > TOPIC_DETAIL_CACHE_MAX) {
    const oldestKey = topicDetailMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    topicDetailMemoryCache.delete(oldestKey);
  }
}

export function parseSuggestedTopicsFromTopicDetail(
  data: any,
  currentTopicId: number,
  fallbackPosts: PostItemModel[] = []
): TopicSummary[] {
  const rawSuggested: any[] =
    Array.isArray(data?.suggested_topics) && data.suggested_topics.length > 0
      ? data.suggested_topics
      : Array.isArray(data?.related_topics)
        ? data.related_topics
        : [];
  if (rawSuggested.length === 0) return [];

  const userById = new Map<number, any>();
  const userByUsername = new Map<string, any>();
  const indexUserObj = (u: any) => {
    if (!u || typeof u !== "object") return;
    const uid = Number(u.id || 0);
    const uname = String(u.username || "").trim();
    if (uid > 0) {
      const prev = userById.get(uid);
      if (!prev || (!prev.avatar_template && u.avatar_template)) {
        userById.set(uid, u);
      }
    }
    if (uname) {
      const key = uname.toLowerCase();
      const prev = userByUsername.get(key);
      if (!prev || (!prev.avatar_template && u.avatar_template)) {
        userByUsername.set(key, u);
      }
    }
  };

  for (const list of [data?.users, data?.suggested_users, data?.details?.participants]) {
    if (Array.isArray(list)) {
      for (const u of list) indexUserObj(u);
    }
  }
  indexUserObj(data?.details?.created_by);
  indexUserObj(data?.details?.last_poster);
  for (const p of fallbackPosts) {
    indexUserObj({
      id: p.userId,
      username: p.username,
      name: p.displayName,
      avatar_template: p.avatarTemplate,
      animated_avatar: p.animatedAvatar,
      primary_group_name: p.primaryGroupName,
    });
  }

  const selfId = Number(data?.id || currentTopicId);
  return rawSuggested
    .filter((st: any) => Number(st?.id || 0) > 0 && Number(st?.id) !== selfId)
    .slice(0, 6)
    .map((st: any) => {
      const sCatId = st.category_id ? Number(st.category_id) : undefined;
      const sCatMeta = findCategoryMeta(sCatId);
      const sTags: string[] = Array.isArray(st.tags)
        ? st.tags
            .map((tg: any) => (typeof tg === "string" ? tg : String(tg?.name || "")))
            .filter(Boolean)
        : [];
      const posters: any[] = Array.isArray(st.posters) ? st.posters : [];
      for (const p of posters) {
        if (p?.user && typeof p.user === "object") {
          indexUserObj(p.user);
        }
      }
      const opEntry =
        posters.find((p: any) =>
          /original poster|原始|creator/i.test(String(p?.description || "") + " " + String(p?.extras || ""))
        ) ??
        posters[0] ??
        null;

      const resolvePosterUser = (entry: any): any => {
        if (!entry) return null;
        if (entry.user && typeof entry.user === "object") return entry.user;
        if (entry.user_id != null) return userById.get(Number(entry.user_id)) ?? null;
        return null;
      };

      let opUser = resolvePosterUser(opEntry);
      if (!opUser) {
        for (const p of posters) {
          const candidate = resolvePosterUser(p);
          if (candidate) {
            opUser = candidate;
            break;
          }
        }
      }
      if (!opUser && st?.user && typeof st.user === "object") {
        opUser = st.user;
      }
      if (!opUser && st?.last_poster_username) {
        opUser = userByUsername.get(String(st.last_poster_username).toLowerCase()) ?? null;
      }

      return {
        id: Number(st.id),
        title: stripHtmlTags(String(st.title || st.fancy_title || `话题 #${st.id}`)),
        slug: String(st.slug || "topic"),
        categoryId: sCatId,
        categoryName: sCatMeta?.displayName || (sCatId ? CANONICAL_NAME_BY_ID.get(sCatId) : undefined),
        categoryColorHex: sCatMeta?.colorHex,
        tags: sTags,
        postsCount: Number(st.posts_count || 1),
        replyCount: Math.max(0, Number(st.reply_count ?? Number(st.posts_count || 1) - 1)),
        views: Number(st.views || 0),
        likeCount: Number(st.like_count || 0),
        highestPostNumber: Number(st.highest_post_number || st.posts_count || 1),
        unreadPosts: Number(st.unread_posts || 0),
        unseen: Boolean(st.unseen),
        pinned: Boolean(st.pinned),
        closed: Boolean(st.closed),
        archived: Boolean(st.archived),
        bookmarked: Boolean(st.bookmarked),
        createdAt: String(st.created_at || ""),
        lastPostedAt: String(st.last_posted_at || st.bumped_at || st.created_at || ""),
        originalPoster: {
          userId: Number(opUser?.id ?? opEntry?.user_id ?? 0),
          username: String(opUser?.username || st.last_poster_username || "linuxdo"),
          name: opUser?.name ? String(opUser.name) : undefined,
          avatarTemplate: String(opUser?.avatar_template || st.avatar_template || ""),
          animatedAvatar: opUser?.animated_avatar ? String(opUser.animated_avatar) : null,
          primaryGroupName: opUser?.primary_group_name ? String(opUser.primary_group_name) : null,
          flair: opUser ? parseFlairFromObj(opUser) : null,
        },
      };
    });
}

export function isLotteryTopicTags(tags?: readonly string[] | null): boolean {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => {
    const clean = String(t || "").trim().toLowerCase();
    return clean === "抽奖" || clean === "lottery";
  });
}

export function extractLotteryReplyCostFromOpHtml(cookedOrText?: string | null): number {
  if (!cookedOrText) return 0;
  const plain = String(cookedOrText)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[ \t]+/g, " ");
  const m = plain.match(
    /(?:回复[^。\n]{0,20})?(?:自动)?(?:扣|扣除|消耗)\s*(\d{1,4})\s*社区(?:点数|积分)/i
  );
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function resolveTopicReplyCost(
  rawReplyCost: unknown,
  tags?: readonly string[] | null,
  opCookedHtml?: string | null
): number {
  const direct = Number(rawReplyCost);
  if (Number.isFinite(direct) && direct > 0) return Math.floor(direct);
  if (isLotteryTopicTags(tags)) {
    return extractLotteryReplyCostFromOpHtml(opCookedHtml);
  }
  return 0;
}

export function hasViewerParticipatedInTopic(
  detail: TopicDetailModel | null | undefined,
  currentUser?: Pick<UserProfile, "userId" | "username"> | null
): boolean {
  if (!detail) return false;
  if (detail.viewerParticipated) return true;
  const viewerLower = currentUser?.username?.trim().toLowerCase() || "";
  if (viewerLower && Array.isArray(detail.participantUsernames)) {
    if (detail.participantUsernames.some((u) => u.toLowerCase() === viewerLower)) {
      return true;
    }
  }
  if (Array.isArray(detail.posts)) {
    for (const p of detail.posts) {
      if (p.yours) return true;
      if (currentUser && isPostOwnedByCurrentUser(p, currentUser)) return true;
    }
  }
  return false;
}

export async function fetchTopicDetail(
  topicId: number,
  opts: {
    targetPostNumber?: number | null;
    onlyOpUsername?: string | null;
    filterSummary?: boolean;
    trackVisit?: boolean;
    forceRefresh?: boolean;
  } = {}
): Promise<TopicDetailModel> {
  const canUseCache =
    !opts.forceRefresh &&
    !opts.onlyOpUsername &&
    !opts.filterSummary &&
    (!opts.targetPostNumber || opts.targetPostNumber <= 1);
  if (canUseCache) {
    const cached = getCachedTopicDetail(topicId);
    if (cached) return cached;
  }

  const nowMs = Date.now();
  const shouldTrack =
    opts.trackVisit !== false &&
    (Boolean(opts.forceRefresh) || nowMs - lastTopicTrackVisitAtMs >= 1800);
  if (shouldTrack) {
    lastTopicTrackVisitAtMs = nowMs;
  }

  const params = new URLSearchParams();
  if (shouldTrack) params.set("track_visit", "true");
  if (opts.onlyOpUsername) params.set("username_filters", opts.onlyOpUsername);
  if (opts.filterSummary) params.set("filter", "summary");

  const qs = params.toString();
  const suffix = qs ? `?${qs}` : "";
  const path =
    opts.targetPostNumber && opts.targetPostNumber > 1
      ? `https://linux.do/t/${topicId}/${opts.targetPostNumber}.json${suffix}`
      : `https://linux.do/t/${topicId}.json${suffix}`;

  // Include Discourse-Track-View headers so reading topics counts toward Connect `topics_entered`!
  const trackHeaders = shouldTrack
    ? {
        "Discourse-Track-View": "1",
        "Discourse-Track-View-Topic-Id": String(topicId),
      }
    : undefined;

  const data = await getJsonOrThrow(path, false, trackHeaders);
  const catId = data.category_id ? Number(data.category_id) : undefined;
  const catMeta = findCategoryMeta(catId);
  const authorBadgesMap = readTopicAuthorBadgesMap(data);
  const lastReadPostNum =
    data.last_read_post_number != null ? Number(data.last_read_post_number) : null;
  const rawPosts: any[] = data?.post_stream?.posts ?? [];
  const streamIds: number[] = (data?.post_stream?.stream ?? []).map((n: any) => Number(n));
  const posts = rawPosts.map((p) =>
    parsePostModel(p, topicId, authorBadgesMap, lastReadPostNum)
  );
  const rawTopicBookmarks: any[] = Array.isArray(data?.bookmarks) ? data.bookmarks : [];
  let topicLevelBm: {
    id: number;
    name: string | null;
    reminderAt: string | null;
    bookmarkableId: number;
    bookmarkableType: "Post" | "Topic";
  } | null = null;
  for (const bm of rawTopicBookmarks) {
    const bmId = Number(bm?.id || 0);
    const bmTargetId = Number(bm?.bookmarkable_id || 0);
    const bmType = String(bm?.bookmarkable_type || "");
    if (!(bmId > 0) || !(bmTargetId > 0)) continue;
    const bmName = bm?.name ? String(bm.name).trim() || null : null;
    const bmReminder = bm?.reminder_at ? String(bm.reminder_at).trim() || null : null;
    if (bmType === "Post") {
      const targetPost = posts.find((pt) => pt.id === bmTargetId);
      if (targetPost) {
        targetPost.bookmarked = true;
        targetPost.bookmarkId = targetPost.bookmarkId || bmId;
        targetPost.bookmarkName = targetPost.bookmarkName ?? bmName;
        targetPost.bookmarkReminderAt = targetPost.bookmarkReminderAt ?? bmReminder;
        if (targetPost.postNumber === 1 && !topicLevelBm) {
          topicLevelBm = { id: bmId, name: bmName, reminderAt: bmReminder, bookmarkableId: bmTargetId, bookmarkableType: "Post" };
        }
      } else if (streamIds[0] === bmTargetId && !topicLevelBm) {
        topicLevelBm = { id: bmId, name: bmName, reminderAt: bmReminder, bookmarkableId: bmTargetId, bookmarkableType: "Post" };
      }
    } else if (bmType === "Topic" && bmTargetId === Number(data.id || topicId)) {
      topicLevelBm = { id: bmId, name: bmName, reminderAt: bmReminder, bookmarkableId: bmTargetId, bookmarkableType: "Topic" };
    }
  }
  const createdByObj = data?.details?.created_by;
  const opFloorPost = posts.find((p) => p.postNumber === 1);
  if (!topicLevelBm && opFloorPost?.bookmarked && opFloorPost.bookmarkId) {
    topicLevelBm = {
      id: opFloorPost.bookmarkId,
      name: opFloorPost.bookmarkName ?? null,
      reminderAt: opFloorPost.bookmarkReminderAt ?? null,
      bookmarkableId: opFloorPost.id,
      bookmarkableType: "Post",
    };
  }
  const opUsername = String(createdByObj?.username || opFloorPost?.username || posts[0]?.username || "");
  const opDisplayName = String(
    createdByObj?.name || opFloorPost?.displayName || opUsername || ""
  ).trim() || undefined;
  const opAvatarTemplate = String(
    createdByObj?.avatar_template || opFloorPost?.avatarTemplate || ""
  );
  const opAnimatedAvatar = createdByObj?.animated_avatar
    ? String(createdByObj.animated_avatar)
    : opFloorPost?.animatedAvatar ?? null;
  const tags: string[] = Array.isArray(data.tags)
    ? data.tags.map((tg: any) => (typeof tg === "string" ? tg : String(tg?.name || ""))).filter(Boolean)
    : [];
  const acceptedNum = data?.accepted_answer?.post_number
    ? Number(data.accepted_answer.post_number)
    : posts.find((p) => p.acceptedAnswer)?.postNumber ?? null;

  const suggestedTopics: TopicSummary[] = parseSuggestedTopicsFromTopicDetail(
    data,
    topicId,
    posts
  );

  const rawAllowedUsers: any[] = Array.isArray(data?.details?.allowed_users)
    ? data.details.allowed_users
    : [];
  const allowedUsers: TopicPoster[] = rawAllowedUsers
    .filter((u: any) => Boolean(u?.username))
    .map((u: any) => ({
      userId: Number(u.id || 0),
      username: String(u.username || ""),
      name: u.name ? String(u.name) : undefined,
      avatarTemplate: String(u.avatar_template || ""),
      animatedAvatar: u.animated_avatar ? String(u.animated_avatar) : null,
      primaryGroupName: u.primary_group_name ? String(u.primary_group_name) : null,
    }));

  const rawParticipants: any[] = Array.isArray(data?.details?.participants)
    ? data.details.participants
    : [];
  const participantUsernames: string[] = rawParticipants
    .filter((p: any) => Boolean(p?.username) && Number(p?.post_count ?? 1) > 0)
    .map((p: any) => String(p.username).trim().toLowerCase());
  const topicMapParticipants: TopicMapParticipant[] = rawParticipants
    .filter((p: any) => Boolean(p?.username) && Number(p?.post_count ?? 1) > 0)
    .map((p: any) => {
      const username = String(p.username).trim();
      const avatarTemplate = String(p.avatar_template || "");
      return {
        id: Number(p.id || 0),
        username,
        name: String(p.name || username).trim() || username,
        avatarUrl: resolveAvatarUrl(avatarTemplate, 64),
        avatarTemplate,
        animatedAvatar: p.animated_avatar ? String(p.animated_avatar) : null,
        primaryGroupName: p.primary_group_name ? String(p.primary_group_name) : null,
        flair: parseFlairFromObj(p),
        postCount: Math.max(1, Number(p.post_count ?? 1)),
      };
    });
  const rawTopicLinks: any[] = Array.isArray(data?.details?.links)
    ? data.details.links
    : [];
  const topicMapLinks: TopicMapLink[] = rawTopicLinks
    .filter((l: any) => Boolean(l?.url) && !l?.reflection)
    .map((l: any): TopicMapLink => {
      const rawUrl = String(l.url || "").trim();
      const normalizedUrl = rawUrl.startsWith("/")
        ? `https://linux.do${rawUrl}`
        : rawUrl.startsWith("//")
          ? `https:${rawUrl}`
          : rawUrl;
      let domain = String(l.domain || l.root_domain || "").trim();
      if (!domain) {
        try {
          domain = new URL(normalizedUrl, "https://linux.do").hostname;
        } catch {
          domain = "";
        }
      }
      return {
        url: normalizedUrl,
        title: stripHtmlTags(String(l.title || "")).trim(),
        domain,
        clicks: Math.max(0, Number(l.clicks || 0)),
        internal: Boolean(l.internal),
        attachment: Boolean(l.attachment),
      };
    })
    .sort((a, b) => b.clicks - a.clicks);
  const topicMap: TopicMapInfo = {
    createdAt: String(data.created_at || opFloorPost?.createdAt || ""),
    lastPostedAt: String(
      data.last_posted_at ||
        posts[posts.length - 1]?.createdAt ||
        data.created_at ||
        opFloorPost?.createdAt ||
        ""
    ),
    participantCount: Math.max(
      Number(data.participant_count || 0),
      topicMapParticipants.length
    ),
    participants: topicMapParticipants,
    links: topicMapLinks,
  };
  const replyCost = resolveTopicReplyCost(data.reply_cost, tags, opFloorPost?.cookedHtml);
  const viewerParticipated =
    Boolean(data?.posted) || posts.some((p) => Boolean(p.yours));

  const detail: TopicDetailModel = {
    id: Number(data.id || topicId),
    title: String(data.title || ""),
    archetype: String(data.archetype || "regular"),
    categoryId: catId,
    categoryName: catMeta?.displayName || (catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined),
    categoryColorHex: catMeta?.colorHex,
    tags,
    views: Number(data.views || 0),
    postsCount: Number(data.posts_count || posts.length || 1),
    likeCount: Number(data.like_count || 0),
    bookmarked: Boolean(data.bookmarked || topicLevelBm),
    bookmarkId: topicLevelBm?.id ?? null,
    bookmarkName: topicLevelBm?.name ?? null,
    bookmarkReminderAt: topicLevelBm?.reminderAt ?? null,
    bookmarkableId: topicLevelBm?.bookmarkableId ?? (opFloorPost?.id || streamIds[0] || null),
    bookmarkableType: topicLevelBm?.bookmarkableType ?? ((opFloorPost?.id || streamIds[0]) ? "Post" : "Topic"),
    closed: Boolean(data.closed),
    archived: Boolean(data.archived),
    notificationLevel: Number(data?.details?.notification_level ?? 1),
    acceptedAnswerPostNumber: acceptedNum,
    highestPostNumber: data.highest_post_number != null ? Number(data.highest_post_number) : null,
    lastReadPostNumber: lastReadPostNum,
    opUsername,
    lastPosterUsername: data.last_poster_username || data.details?.last_poster?.username,
    opDisplayName,
    opAvatarTemplate,
    opAnimatedAvatar,
    streamIds,
    posts,
    suggestedTopics,
    allowedUsers,
    canInviteTo: Boolean(data?.details?.can_invite_to),
    canRemoveAllowedUsers: Boolean(data?.details?.can_remove_allowed_users),
    canEditTopic:
      data?.details?.can_edit != null ? Boolean(data.details.can_edit) : undefined,
    hasSummary: Boolean(data.has_summary),
    summarizable: Boolean(data.summarizable),
    replyCost,
    viewerParticipated,
    participantUsernames,
    topicMap,
  };
  if (lastReadPostNum != null && lastReadPostNum > 0) {
    recordConfirmedTopicFloorForNotifications(detail.id, lastReadPostNum);
  }
  if (
    !opts.onlyOpUsername &&
    !opts.filterSummary &&
    (!opts.targetPostNumber || opts.targetPostNumber <= 1)
  ) {
    putCachedTopicDetail(detail);
  }
  return detail;
}

/** Resolve Discourse `/p/{postId}` short permalink to `{ topicId, postNumber }` so it opens natively in Lindo PC */
export async function fetchPostLocationById(
  postId: number
): Promise<{ topicId: number; postNumber: number; title?: string } | null> {
  if (!postId || postId <= 0) return null;
  try {
    const data = await getJsonOrThrow(`https://linux.do/posts/${postId}.json`);
    const tid = Number(data?.topic_id || 0);
    const pnum = Number(data?.post_number || 1);
    if (tid > 0) {
      return {
        topicId: tid,
        postNumber: pnum > 0 ? pnum : 1,
        title: data?.topic_slug ? undefined : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchPostsByIds(
  topicId: number,
  postIds: number[],
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>,
  lastReadPostNumber?: number | null,
  background = false
): Promise<PostItemModel[]> {
  if (postIds.length === 0) return [];
  const batch = postIds.slice(0, 20);
  const qs = batch.map((id) => `post_ids[]=${encodeURIComponent(String(id))}`).join("&");
  return fetchTopicPostsPage(topicId, qs, fallbackAuthorBadges, lastReadPostNumber, background);
}

export function fetchNewTopicReplies(
  topicId: number, afterFloor: number, badges?: Map<number, GrantedBadge[]>, lastRead?: number | null
): Promise<PostItemModel[]> {
  return fetchTopicPostsPage(topicId, `post_number=${afterFloor}&asc=true`, badges, lastRead, true);
}

async function fetchTopicPostsPage(
  topicId: number, qs: string, fallbackAuthorBadges: Map<number, GrantedBadge[]> | undefined,
  lastReadPostNumber: number | null | undefined, background: boolean
): Promise<PostItemModel[]> {
  const data = await getJsonOrThrow(`https://linux.do/t/${topicId}/posts.json?${qs}`, background);
  const parsedMap = readTopicAuthorBadgesMap(data);
  const effectiveBadges = parsedMap.size > 0 ? parsedMap : fallbackAuthorBadges;
  const rawPosts = data?.post_stream?.posts;
  if (!Array.isArray(rawPosts)) throw new SiteError("楼层数据格式异常");
  return rawPosts.map((p) => parsePostModel(p, topicId, effectiveBadges, lastReadPostNumber));
}

/**
 * 轻量尾部增量刷新：仅探测当前最后楼层之后的新增 `post_ids` 并拉取未加载楼层，绝不重载整页。
 */
export async function fetchTopicTailNewPosts(
  topicId: number,
  afterPostNumber: number,
  loadedPosts: readonly PostItemModel[],
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>,
  lastReadPostNumber?: number | null
): Promise<{ incomingStreamIds: number[]; fetchedPosts: PostItemModel[] }> {
  const safeFloor = Math.max(1, Math.floor(afterPostNumber));
  let candidateIds: number[] = [];
  let inlinePosts: PostItemModel[] = [];

  try {
    const idsResp = await getJsonOrThrow(
      `https://linux.do/t/${topicId}/post_ids.json?post_number=${safeFloor}&limit=100`
    );
    if (Array.isArray(idsResp?.post_ids)) {
      candidateIds = idsResp.post_ids
        .map((x: any) => Number(x))
        .filter((n: number) => Number.isFinite(n) && n > 0);
    }
  } catch (err) {
    if (err instanceof SiteError && (err.isVerification || err.status === 429)) {
      throw err;
    }
    // 部分节点或私信不支持 `/post_ids.json` 时，回退轻量锚点尾页拉取
    const tailData = await getJsonOrThrow(
      `https://linux.do/t/${topicId}/${safeFloor}.json?track_visit=false`
    );
    const parsedMap = readTopicAuthorBadgesMap(tailData);
    const effectiveBadges = parsedMap.size > 0 ? parsedMap : fallbackAuthorBadges;
    if (Array.isArray(tailData?.post_stream?.stream)) {
      candidateIds = tailData.post_stream.stream
        .map((x: any) => Number(x))
        .filter((n: number) => Number.isFinite(n) && n > 0);
    }
    if (Array.isArray(tailData?.post_stream?.posts)) {
      inlinePosts = tailData.post_stream.posts.map((p: any) =>
        parsePostModel(p, topicId, effectiveBadges, lastReadPostNumber)
      );
    }
  }

  const loadedIds = new Set(loadedPosts.map((p) => p.id));
  const inlineMap = new Map<number, PostItemModel>();
  for (const p of inlinePosts) {
    if (!loadedIds.has(p.id)) {
      inlineMap.set(p.id, p);
    }
  }

  const missingIds: number[] = [];
  const seenMissing = new Set<number>();
  for (const id of candidateIds) {
    if (loadedIds.has(id) || inlineMap.has(id) || seenMissing.has(id)) continue;
    seenMissing.add(id);
    missingIds.push(id);
    if (missingIds.length >= 20) break;
  }

  let fetchedFromApi: PostItemModel[] = [];
  if (missingIds.length > 0) {
    fetchedFromApi = await fetchPostsByIds(
      topicId,
      missingIds,
      fallbackAuthorBadges,
      lastReadPostNumber,
      false
    );
  }

  const combinedMap = new Map<number, PostItemModel>();
  for (const p of inlineMap.values()) combinedMap.set(p.id, p);
  for (const p of fetchedFromApi) combinedMap.set(p.id, p);

  return {
    incomingStreamIds: candidateIds,
    fetchedPosts: Array.from(combinedMap.values()).sort((a, b) => a.postNumber - b.postNumber),
  };
}

export async function fetchPostByNumber(
  topicId: number,
  postNumber: number,
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>
): Promise<PostItemModel | null> {
  if (!topicId || postNumber <= 0) return null;
  const data = await getJsonOrThrow(
    `https://linux.do/posts/by_number/${topicId}/${postNumber}.json`,
    true
  );
  if (!data || !data.id) return null;
  return parsePostModel(data, topicId, fallbackAuthorBadges);
}

export async function fetchPostReplies(
  postId: number,
  fallbackTopicId: number,
  opts?: { background?: boolean }
): Promise<PostItemModel[]> {
  const data = await getJsonOrThrow(
    `https://linux.do/posts/${postId}/replies.json`,
    opts?.background ?? true
  );
  const arr = Array.isArray(data) ? data : data?.replies;
  if (!Array.isArray(arr)) throw new SiteError("回复数据格式异常");
  return arr.map((r) => parsePostModel(r, fallbackTopicId));
}

/**
 * 增强阅读：站内嵌套树接口（`/n/-/{topicId}.json`）。
 * 私信等不支持树形结构的话题会被站点重定向到标准话题 JSON，由调用方降级处理。
 */
export async function fetchNestedTopicTree(
  topicId: number,
  page = 0,
  opts?: { background?: boolean }
): Promise<any> {
  // 增强阅读使用 sort=old 保证楼层顺序稳定；page=0 时省略分页参数。
  let url = `https://linux.do/n/-/${topicId}.json?sort=old`;
  if (page > 0) url += `&page=${page}`;
  return getJsonOrThrow(url, Boolean(opts?.background));
}

/** 读取指定楼层某一页的直接子回复（depth=1 只展开一层）。 */
export async function fetchNestedTopicChildren(
  topicId: number,
  postNumber: number,
  page = 0,
  opts?: { background?: boolean }
): Promise<any> {
  return getJsonOrThrow(
    `https://linux.do/n/-/${topicId}/children/${postNumber}.json?sort=old&page=${page}&depth=1`,
    Boolean(opts?.background)
  );
}

/** 读取指定楼层的全部直接子回复分页（每条子回复可继续携带下级 children）。 */
export async function fetchAllNestedTopicChildren(
  topicId: number,
  postNumber: number,
  opts?: { background?: boolean }
): Promise<any[]> {
  // 按楼层 ID 去重并记录已取得页，循环分页直到 has_more 为 false。
  const children: any[] = [];
  const seen = new Set<number>();
  let page = 0;
  // guard 为安全上限，避免服务端分页标记异常时陷入死循环。
  for (let guard = 0; guard < 100; guard++) {
    const response = await fetchNestedTopicChildren(topicId, postNumber, page, opts);
    const batch = Array.isArray(response?.children) ? response.children : [];
    let added = 0;
    for (const post of batch) {
      const id = Number(post?.id || 0);
      if (id > 0 && seen.has(id)) continue;
      if (id > 0) seen.add(id);
      children.push(post);
      added++;
    }
    if (!response?.has_more) return children;
    // 分页没有新增任何楼层时直接报错，避免重复请求同一页。
    if (added === 0) throw new SiteError(`楼层 #${postNumber} 的子回复分页没有继续推进`);
    const responsePage = Number(response?.page);
    page = Number.isFinite(responsePage) ? responsePage + 1 : page + 1;
  }
  throw new SiteError(`楼层 #${postNumber} 的子回复分页超过安全上限`);
}

export async function fetchTopicAiSummary(topicId: number): Promise<string> {
  const endpointJson = `https://linux.do/discourse-ai/summarization/t/${topicId}.json`;
  const endpointBare = `https://linux.do/discourse-ai/summarization/t/${topicId}`;

  const extractSummaryText = (obj: any): string | null => {
    const raw =
      obj?.ai_topic_summary?.summarized_text ??
      obj?.summarized_text ??
      (typeof obj?.summary === "string" ? obj.summary : null);
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    return trimmed.length > 0 ? trimmed : null;
  };

  // 1. Check existing cached summary first (`GET .../t/{id}.json`)
  const firstRes = await siteRequest(endpointJson, "GET");
  function checkResponse(res: SiteHttpResponse): void {
    if (res.isChallenge) throw buildChallengeSiteError(res, "需要完成安全确认");
    if (res.status === 429) throw siteRateLimitError(res);
    if (res.status === 403) throw new SiteError("当前账号等级或该话题暂不支持 AI 总结", { status: 403 });
    if (res.status !== 404 && res.status !== 405 && (res.status < 200 || res.status >= 300)) {
      throw new SiteError(`加载总结失败 (${res.status})`, { status: res.status });
    }
  }
  checkResponse(firstRes);
  if (firstRes.status >= 200 && firstRes.status < 300) {
    const firstJson = safeJson(firstRes.body);
    const cached = extractSummaryText(firstJson);
    if (cached) return cached;
  }

  // 2. Modern Discourse AI triggers summary generation via `POST /discourse-ai/summarization/t/{id}` when cache misses (404/405)
  const createRes = await siteRequest(endpointBare, "POST", { stream: "false" });
  checkResponse(createRes);
  if (createRes.status >= 200 && createRes.status < 300) {
    const createJson = safeJson(createRes.body);
    const immediate = extractSummaryText(createJson);
    if (immediate) return immediate;
  } else if (createRes.status === 404 || createRes.status === 405) {
    // Legacy Discourse fallback (`GET ?stream=true`)
    const legacyRes = await siteRequest(`${endpointJson}?stream=true`, "GET");
    checkResponse(legacyRes);
    if (legacyRes.status >= 200 && legacyRes.status < 300) {
      const legacyText = extractSummaryText(safeJson(legacyRes.body));
      if (legacyText) return legacyText;
    }
  }

  // 3. Poll briefly if server queued background generation
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 1100));
    const pollRes = await siteRequest(endpointJson, "GET", undefined, { "Discourse-Background": "true" });
    checkResponse(pollRes);
    if (pollRes.status >= 200 && pollRes.status < 300) {
      const polled = extractSummaryText(safeJson(pollRes.body));
      if (polled) return polled;
    }
  }

  return "暂无可用总结，请稍后再试";
}

export async function togglePostReaction(postId: number, reactionId = "heart"): Promise<PostItemModel | null> {
  const data = await mutateJsonOrThrow(
    `https://linux.do/discourse-reactions/posts/${postId}/custom-reactions/${encodeURIComponent(reactionId)}/toggle.json`,
    "PUT"
  );
  if (data && data.id) {
    return parsePostModel(data, Number(data.topic_id || 0));
  }
  return null;
}

/**
 * 标准 Discourse 核心点赞（不走 discourse-reactions）：
 * 点赞 `POST /post_actions.json`，取消点赞 `DELETE /post_actions/{postId}.json?post_action_type_id=2`。
 * 返回服务端下发的完整楼层（若接口只返回最小回执则返回 null，由调用方本地更新状态）。
 */
export async function toggleCorePostLike(
  postId: number,
  wasLiked: boolean
): Promise<PostItemModel | null> {
  if (!postId || postId <= 0) return null;
  // 已点赞时调用 DELETE 取消，否则 POST 表单创建核心点赞动作（type_id=2）。
  const data = await mutateJsonOrThrow(
    wasLiked
      ? `https://linux.do/post_actions/${postId}.json?post_action_type_id=2`
      : "https://linux.do/post_actions.json",
    wasLiked ? "DELETE" : "POST",
    wasLiked
      ? undefined
      : {
          id: String(postId),
          post_action_type_id: "2",
          flag_topic: "false",
        }
  );
  // 不同接口版本可能把楼层包在 `{ post }` 中，也可能直接返回楼层对象。
  const postObj = data?.post && typeof data.post === "object" ? data.post : data;
  if (postObj && postObj.id && postObj.post_number) {
    return parsePostModel(postObj, Number(postObj.topic_id || 0));
  }
  return null;
}

/**
 * 权威判定某楼层/回复是否属于当前登录用户：
 * 优先尊重 Discourse 服务端下发的 `yours === true`，再回退 `userId` / `username` 匹配，
 * 避免用户信息尚未同步或大小写差异导致误判。
 */
export function isPostOwnedByCurrentUser(
  post: Pick<PostItemModel, "yours" | "userId" | "username">,
  currentUser?: Pick<UserProfile, "userId" | "username"> | null
): boolean {
  if (post.yours === true) return true;
  if (currentUser?.userId && currentUser.userId > 0 && post.userId && post.userId > 0) {
    return post.userId === currentUser.userId;
  }
  return Boolean(
    currentUser?.username &&
      post.username &&
      post.username.toLowerCase() === currentUser.username.toLowerCase()
  );
}

/**
 * 权威判定某楼层/回复的点赞与表情回应按钮是否应置灰拦截：
 * 本人帖子、已删除墓碑帖、系统小动作帖、已归档话题或服务端显式拒绝点赞且当前未表态时，
 * 直接在 UI 层面禁用拦截，避免点击后触发 Discourse 403 `You are not allowed...` 报错。
 */
export function isPostReactionBlocked(params: {
  post: Pick<
    PostItemModel,
    | "yours"
    | "userId"
    | "username"
    | "isDeletedTombstone"
    | "isSmallAction"
    | "canLike"
    | "liked"
    | "currentUserReaction"
  >;
  currentUser?: Pick<UserProfile, "userId" | "username"> | null;
  topicArchived?: boolean;
}): boolean {
  const { post, currentUser, topicArchived } = params;
  if (isPostOwnedByCurrentUser(post, currentUser)) return true;
  if (post.isDeletedTombstone || post.isSmallAction || topicArchived) return true;
  const hasMyReaction = Boolean(post.currentUserReaction || post.liked);
  if (post.canLike === false && !hasMyReaction) return true;
  return false;
}

/**
 * 权威判定某楼层是否应当展示小火箭短评 (`discourse-boosts`) 入口：
 * 仅当当前用户已登录、非本人楼层、非删除/系统小动作楼层、话题未归档、
 * 服务端 `can_boost === true`（未达每楼上限、未被禁言、插件启用）且本人尚未发过短评时才展示。
 */
export function canShowPostBoostAction(params: {
  isAuthorized: boolean;
  isOwnPost: boolean;
  isDeletedTombstone?: boolean;
  isSmallAction?: boolean;
  topicArchived?: boolean;
  canBoost?: boolean;
  hasMyBoost: boolean;
}): boolean {
  return (
    params.isAuthorized &&
    !params.isOwnPost &&
    !params.isDeletedTombstone &&
    !params.isSmallAction &&
    !params.topicArchived &&
    params.canBoost === true &&
    !params.hasMyBoost
  );
}

/**
 * 识别发送短评时的服务端拒绝原因（如并发场景下短评恰好达到上限）：
 * 当 `disableCanBoost = true` 时调用方应立即隐藏该楼层短评按钮与输入条，避免重复碰壁。
 */
export function classifyBoostSubmitFailure(err: unknown): {
  disableCanBoost: boolean;
  message: string;
} {
  if (err instanceof SiteError && err.isAuthRequired) {
    return { disableCanBoost: false, message: "站点未识别本次登录，短评未发送。文字已保留，可稍后重试。" };
  }
  const raw = String((err as any)?.message || err || "").trim();
  const lower = raw.toLowerCase();
  if (
    lower.includes("maximum number of boosts") ||
    lower.includes("post_boost_limit_reached") ||
    lower.includes("reached the maximum") ||
    raw.includes("短评已达上限") ||
    raw.includes("达到上限")
  ) {
    return { disableCanBoost: true, message: "该楼层短评已达上限" };
  }
  if (
    lower.includes("already boosted") ||
    lower.includes("already_boosted") ||
    raw.includes("已经发过短评") ||
    raw.includes("已发过短评")
  ) {
    return { disableCanBoost: true, message: "你已发过短评" };
  }
  if (
    lower.includes("cannot boost") ||
    lower.includes("not allowed to boost") ||
    lower.includes("can_boost")
  ) {
    return { disableCanBoost: true, message: "当前楼层暂不支持发短评" };
  }
  return { disableCanBoost: false, message: raw || "发送短评失败" };
}

/**
 * Sends a Discourse Boost (`POST /discourse-boosts/posts/{id}/boosts.json` with `raw` parameter — aligned 1:1 with LinDoNetworkStack.kt).
 */
export async function sendPostBoost(
  postId: number,
  content: string,
  opts?: { topicId?: number; refererUrl?: string }
): Promise<PostBoostItem | null> {
  const trimmed = content.trim();
  const rawRef = opts?.refererUrl?.trim();
  const cleanReferer =
    rawRef && rawRef.startsWith("https://linux.do/")
      ? rawRef
      : opts?.topicId && opts.topicId > 0
        ? `https://linux.do/t/topic/${opts.topicId}`
        : "https://linux.do/";
  const data = await mutateJsonOrThrow(
    `https://linux.do/discourse-boosts/posts/${postId}/boosts.json`,
    "POST",
    { raw: trimmed },
    { "X-LinDo-Referer": cleanReferer }
  );
  const b = data?.boost || data;
  if (!b?.id) return null;
  return {
    id: Number(b.id),
    username: String(b.user?.username || ""),
    displayName: b.user?.name ? String(b.user.name) : undefined,
    avatarTemplate: String(b.user?.avatar_template || ""),
    cooked: String(b.cooked || trimmed),
    canDelete: true,
  };
}

export async function deletePostBoost(boostId: number): Promise<void> {
  await mutateJsonOrThrow(`https://linux.do/discourse-boosts/boosts/${boostId}.json`, "DELETE");
}

export async function deletePostFloor(postId: number): Promise<void> {
  await mutateJsonOrThrow(`https://linux.do/posts/${postId}.json`, "DELETE");
}

export async function acceptPostSolution(postId: number, accept = true): Promise<void> {
  const endpoint = accept
    ? "https://linux.do/solution/accept.json"
    : "https://linux.do/solution/unaccept.json";
  await mutateJsonOrThrow(endpoint, "POST", { id: String(postId) });
}

/**
 * 举报违规楼层 (`POST /post_actions.json`)
 * `flagTypeId`: 8=垃圾广告, 4=不当内容, 3=偏离主题, 7=其他问题（上报版主，需附带说明）
 */
export async function flagPost(
  postId: number,
  flagTypeId: 3 | 4 | 7 | 8,
  message?: string
): Promise<void> {
  const form: Record<string, string> = {
    id: String(postId),
    post_action_type_id: String(flagTypeId),
    flag_topic: "false",
  };
  if (message && message.trim()) {
    form.message = message.trim();
  }
  await mutateJsonOrThrow("https://linux.do/post_actions.json", "POST", form);
}

export async function voteInPoll(
  postId: number,
  pollName: string,
  options: string[]
): Promise<{ poll: PostPollModel | null; myVotes: string[] }> {
  const form: Record<string, string> = {
    post_id: String(postId),
    poll_name: pollName,
  };
  options.forEach((opt, idx) => {
    form[`options[${idx}]`] = opt;
  });
  const root = await mutateJsonOrThrow("https://linux.do/polls/vote.json", "PUT", form);
  const myVotes = Array.isArray(root?.vote)
    ? root.vote.map((v: any) => String(v))
    : options;
  const parsed = root?.poll
    ? parsePollsOnPost({ polls: [root.poll], polls_votes: { [pollName]: myVotes } })[0] ?? null
    : null;
  return { poll: parsed, myVotes };
}

export async function removePollVote(
  postId: number,
  pollName: string
): Promise<PostPollModel | null> {
  const root = await mutateJsonOrThrow(
    `https://linux.do/polls/vote.json?post_id=${encodeURIComponent(String(postId))}&poll_name=${encodeURIComponent(pollName)}`,
    "DELETE",
    { post_id: String(postId), poll_name: pollName }
  );
  const pollObj = root?.poll || (root?.options ? root : null);
  if (!pollObj) return null;
  return parsePollsOnPost({ polls: [pollObj], polls_votes: {} })[0] ?? null;
}

export async function setTopicNotificationLevel(topicId: number, level: number): Promise<void> {
  await mutateJsonOrThrow(`https://linux.do/t/${topicId}/notifications.json`, "POST", {
    notification_level: String(level),
  });
}

export async function togglePostBookmark(
  postId: number,
  existingBookmarkId?: number | null
): Promise<number | null> {
  if (existingBookmarkId) {
    await mutateJsonOrThrow(`https://linux.do/bookmarks/${existingBookmarkId}.json`, "DELETE");
    return null;
  }
  const data = await mutateJsonOrThrow("https://linux.do/bookmarks.json", "POST", {
    bookmarkable_id: String(postId),
    bookmarkable_type: "Post",
  });
  return createdBookmarkId(data);
}

function createdBookmarkId(data: any): number {
  const id = Number(data?.id);
  if (!(id > 0)) throw new SiteError("未收到书签编号，请刷新收藏列表确认");
  return id;
}

export async function deleteBookmarkById(bookmarkId: number): Promise<void> {
  await mutateJsonOrThrow(`https://linux.do/bookmarks/${bookmarkId}.json`, "DELETE");
}

export async function removeTopicBookmarks(topicId: number): Promise<void> {
  await mutateJsonOrThrow(`https://linux.do/t/${topicId}/remove_bookmarks.json`, "PUT");
}

export async function openOrCreateDirectMessageChannel(
  targetUsername: string
): Promise<{ id: number; rawChannel: any }> {
  const clean = targetUsername.trim().replace(/^[@＠]+/, "").trim();
  if (!clean) throw new SiteError("目标用户名无效");
  const data = await mutateJsonOrThrow(
    "https://linux.do/chat/api/direct-message-channels",
    "POST",
    { "target_usernames[]": clean }
  );
  const ch = data?.channel;
  const id = Number(ch?.id || 0);
  if (!(id > 0)) {
    throw new SiteError("无法向该用户发起聊天");
  }
  return { id, rawChannel: ch };
}

export async function saveBookmarkWithDetails(params: {
  postId: number;
  bookmarkableType?: "Post" | "Topic";
  existingBookmarkId?: number | null;
  name?: string;
  reminderAt?: string | null;
  autoDeletePreference?: number;
}): Promise<{ id: number; name?: string | null; reminderAt?: string | null }> {
  const isUpdate = Boolean(params.existingBookmarkId && params.existingBookmarkId > 0);
  const cleanName = (params.name || "").trim();
  const form: Record<string, string> = {
    bookmarkable_id: String(params.postId),
    bookmarkable_type: params.bookmarkableType === "Topic" ? "Topic" : "Post",
    name: cleanName,
    auto_delete_preference: String(params.autoDeletePreference ?? 3),
  };
  if (params.reminderAt) {
    form.reminder_at = params.reminderAt;
  } else if (isUpdate) {
    form.reminder_at = "";
  }
  if (isUpdate && params.existingBookmarkId) {
    const res = await mutateJsonOrThrow(
      `https://linux.do/bookmarks/${params.existingBookmarkId}.json`,
      "PUT",
      form
    );
    return {
      id: Number(res?.id || params.existingBookmarkId),
      name: cleanName || null,
      reminderAt: params.reminderAt || null,
    };
  }
  const data = await mutateJsonOrThrow("https://linux.do/bookmarks.json", "POST", form);
  return {
    id: createdBookmarkId(data),
    name: cleanName || null,
    reminderAt: params.reminderAt || null,
  };
}

export async function fetchPostRevision(
  postId: number,
  revision?: number
): Promise<PostRevisionDetail> {
  const path = revision
    ? `https://linux.do/posts/${postId}/revisions/${revision}.json`
    : `https://linux.do/posts/${postId}/revisions/latest.json`;
  const data = await getJsonOrThrow(path);
  return {
    postId,
    currentRevision: Number(data?.current_revision ?? revision ?? 2),
    previousRevision:
      data?.previous_revision != null ? Number(data.previous_revision) : null,
    nextRevision: data?.next_revision != null ? Number(data.next_revision) : null,
    versionCount: Number(data?.version_count ?? data?.current_revision ?? 2),
    username: String(data?.username || ""),
    displayName: data?.display_username ? String(data.display_username) : undefined,
    avatarTemplate: String(data?.avatar_template || ""),
    createdAt: String(data?.created_at || ""),
    editReason: data?.edit_reason ? String(data.edit_reason) : null,
    bodyChangesHtml: data?.body_changes?.inline
      ? String(data.body_changes.inline)
      : data?.body_changes?.side_by_side
        ? String(data.body_changes.side_by_side)
        : null,
    titleChangesHtml: data?.title_changes?.inline
      ? String(data.title_changes.inline)
      : null,
  };
}

export async function fetchPostReactionUsers(postId: number): Promise<ReactionUserGroup[]> {
  const data = await getJsonOrThrow(
    `https://linux.do/discourse-reactions/posts/${postId}/reactions-users.json`
  );
  const rawGroups: any[] = Array.isArray(data?.reaction_users)
    ? data.reaction_users
    : Array.isArray(data)
      ? data
      : [];
  return rawGroups
    .map((g: any) => ({
      id: String(g?.id || "heart"),
      count: Number(g?.count || g?.users?.length || 0),
      users: Array.isArray(g?.users)
        ? g.users
            .filter((u: any) => Boolean(u?.username))
            .map((u: any) => ({
              username: String(u.username),
              name: u.name ? String(u.name) : undefined,
              avatarTemplate: String(u.avatar_template || ""),
            }))
        : [],
    }))
    .filter((g) => g.users.length > 0 || g.count > 0);
}

export async function fetchPollVoters(
  postId: number,
  pollName: string,
  optionId: string,
  page = 1
): Promise<PollVoterItem[]> {
  const qs = new URLSearchParams({
    post_id: String(postId),
    poll_name: pollName,
    option_id: optionId,
    page: String(page),
  });
  const data = await getJsonOrThrow(`https://linux.do/polls/voters.json?${qs.toString()}`);
  const votersMap = data?.voters && typeof data.voters === "object" ? data.voters : {};
  const list: any[] = Array.isArray(votersMap[optionId])
    ? votersMap[optionId]
    : Array.isArray(data?.voters)
      ? data.voters
      : [];
  return list
    .filter((u: any) => Boolean(u?.username))
    .map((u: any) => ({
      username: String(u.username),
      name: u.name ? String(u.name) : undefined,
      avatarTemplate: String(u.avatar_template || ""),
    }));
}

export async function inviteUserToPm(topicId: number, username: string): Promise<void> {
  const clean = username.trim().replace(/^@/, "");
  if (!clean) throw new Error("请输入用户名");
  await mutateJsonOrThrow(`https://linux.do/t/${topicId}/invite.json`, "POST", {
    user: clean,
  });
}

export async function removeUserFromPm(topicId: number, username: string): Promise<void> {
  const clean = username.trim().replace(/^@/, "");
  if (!clean) return;
  await mutateJsonOrThrow(`https://linux.do/t/${topicId}/remove-allowed-user.json`, "PUT", {
    username: clean,
  });
}

// Real dwell-time ScreenTrack engine (`src/lib/screenTrack.ts`) backed by official Discourse `/topics/timings` headers & retry queue.
export async function sendTopicTimingsBatch(
  batch: TimingBatchPayload
): Promise<TimingSendOutcome> {
  const entries = Object.entries(batch.timings).filter(
    ([k, ms]) => Number(k) > 0 && Number.isFinite(ms) && ms > 0
  );
  if (batch.topicId <= 0 || entries.length === 0) return "ok";

  const form: Record<string, string> = {
    topic_id: String(batch.topicId),
    topic_time: String(Math.max(100, Math.round(batch.topicTimeMs))),
  };
  for (const [postNum, ms] of entries) {
    form[`timings[${postNum}]`] = String(Math.max(100, Math.round(ms)));
  }

  try {
    const res = await siteRequest(
      "https://linux.do/topics/timings",
      "POST",
      form,
      {
        "Discourse-Background": "true",
        "X-SILENCE-LOGGER": "true",
        "Discourse-Present": batch.isPresent ? "true" : "false",
        "Discourse-Logged-In": "true",
      },
      { silentDiag: true }
    );
    if (res.status >= 200 && res.status < 300 && !res.isChallenge && !res.isUnauthenticated) {
      return "ok";
    }
    if (res.isChallenge || res.isUnauthenticated || res.status === 401 || res.status === 403 || res.status === 404) {
      return "drop";
    }
    return "retryable";
  } catch {
    return "retryable";
  }
}

export const desktopScreenTrack = new ScreenTrackController({
  sendBatch: sendTopicTimingsBatch,
  minSendIntervalMs: 15_000,
  postVerifyQuietMs: 20_000,
  startupQuietMs: 15_000,
  onConfirmed: (topicId, maxPostNum) => {
    recordConfirmedTopicFloorForNotifications(topicId, maxPostNum);
  },
});

/**
 * Cloudflare 验证期间冻结并丢弃阻塞期未发出的阅读时长批次，
 * 避免过盾恢复瞬间积压的 `/topics/timings` 齐射把刚恢复的通道直接打成 429。
 */
export function pauseAndDropPendingTimings(): void {
  desktopScreenTrack.pauseAndDropPending();
}

export function resumeTimingsAfterVerify(): void {
  desktopScreenTrack.resumeAfterVerify();
}

export async function flushTopicTimingsNow(): Promise<void> {
  await desktopScreenTrack.flushNow();
}

export async function reportTopicTimings(topicId: number, postNumbers: number[]): Promise<void> {
  desktopScreenTrack.recordManualTimings(topicId, postNumbers);
}

/* ==================== 5. 社区通知中心 (1:1 对齐 fetchUserNotifications & parseNotificationItemsFromRoot) ==================== */

const CONSOLIDATED_COUNT_RE =
  /^(\d+)\s*(?:个|条|位|次)?\s*(?:新)?(?:回复|消息|用户|人|发言|赞|replies|users|messages|notifications).*$/i;

const DOTTED_I18N_KEY_RE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/i;

export function translateNotificationCustomMessage(rawMessage?: string | null): string {
  const msg = String(rawMessage || "").trim();
  if (!msg) return "";
  if (!DOTTED_I18N_KEY_RE.test(msg)) return msg;
  const lower = msg.toLowerCase();
  if (lower.includes("solved") || lower.includes("accepted_notification")) {
    return "采纳了你的回答为解决方案";
  }
  if (lower.includes("assign")) {
    return "指派了话题给你";
  }
  if (lower.includes("follow")) {
    return "关注了你";
  }
  if (lower.includes("vote")) {
    return "投票额度已归还";
  }
  if (lower.includes("approval") || lower.includes("approved")) {
    return "你的帖子已通过审核";
  }
  if (lower.includes("policy")) {
    return "提醒你确认政策条款";
  }
  if (lower.includes("lottery") || lower.includes("raffle")) {
    return "抽奖结果通知";
  }
  // Unknown raw dotted i18n key: omit rather than leaking bare English identifier into title/UI.
  return "";
}

export function formatNotificationGroupSummary(
  notificationType: number,
  rawGroupName?: string | null,
  count = 0
): string {
  const g = String(rawGroupName || "").trim();
  if (!g) return "";
  switch (notificationType) {
    case 22:
      return `已通过加入群组「${g}」的申请`;
    case 23:
      return count > 1
        ? `收到 ${count} 条加入群组「${g}」的申请`
        : `收到加入群组「${g}」的申请`;
    case 15:
      return `提及了群组 @${g}`;
    case 16:
      return count > 0 ? `群组「${g}」有 ${count} 条新消息` : `群组「${g}」新消息`;
    default:
      return count > 0 ? `群组「${g}」(${count} 条消息)` : `群组「${g}」`;
  }
}

export interface NotificationPageResult {
  items: NotificationItem[];
  nextPageUrl: string | null;
}

export function normalizeNotificationsLoadMoreUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutFragment = trimmed.split("#")[0].trim();
  const lower = withoutFragment.toLowerCase();
  let relPath: string;
  if (lower.startsWith("https://linux.do/")) {
    relPath = withoutFragment.slice("https://linux.do".length);
  } else if (withoutFragment.startsWith("/") && !withoutFragment.startsWith("//")) {
    relPath = withoutFragment;
  } else {
    return null;
  }
  const queryIdx = relPath.indexOf("?");
  if (queryIdx < 0) return null;
  const path = relPath.slice(0, queryIdx);
  const query = relPath.slice(queryIdx + 1).trim();
  if (!query) return null;
  if (path !== "/notifications" && path !== "/notifications.json") return null;
  return `https://linux.do/notifications.json?${query}`;
}

export async function fetchChatHistory(
  owner: string,
  channel: number,
  before?: number,
  opts?: { background?: boolean }
) {
  const url = "https://linux.do/chat/api/channels/" + channel + "/messages?page_size=30&direction=past" +
    (before ? "&target_message_id=" + before : "");
  return messageRows(
    await getJsonOrThrow(url, Boolean(opts?.background), { Referer: "https://linux.do/chat/c/-/" + channel }, owner),
    channel
  );
}

export const LINDO_AUTHOR_USERNAME = "jedilus";

export class DiagnosticSendError extends Error {
  readonly notice: string;
  constructor(notice: string) {
    super(notice);
    this.name = "DiagnosticSendError";
    this.notice = notice;
  }
}

function classifyDiagnosticSendError(err: unknown, duringMessagePost: boolean): DiagnosticSendError {
  if (err instanceof DiagnosticSendError) return err;
  if (err instanceof Error && err.message.includes("账号已切换")) {
    return new DiagnosticSendError("已导出，账号已切换");
  }
  if (err instanceof SiteError) {
    if (err.isAuthRequired) return new DiagnosticSendError("已导出，账号已切换");
    if (err.isVerification || err.isChallenge429) return new DiagnosticSendError("已导出，需完成站点验证后再发送");
    if (err.status === 429) return new DiagnosticSendError("已导出，请求较频繁，未发送");
    if (duringMessagePost && (err.status === 0 || err.status >= 500)) {
      return new DiagnosticSendError("已导出，发送未确认，请查看聊天");
    }
    return new DiagnosticSendError("已导出，未发送");
  }
  return new DiagnosticSendError(duringMessagePost ? "已导出，发送未确认，请查看聊天" : "已导出，未发送");
}

export async function sendDiagnosticReport(
  username: string,
  report: { generation?: number; content: string; fileName: string }
): Promise<number> {
  if (!username.trim() || username === "linuxdo_user") {
    throw new DiagnosticSendError("已导出，账号已切换");
  }
  const generation = report.generation;
  if (!generation || !Number.isSafeInteger(generation) || generation < 1) {
    throw new DiagnosticSendError("已导出，未发送");
  }
  const session = {username, generation};
  let channelId = 0;
  let fileId = 0;
  try {
    const {channel} = await mutateJsonOrThrow("https://linux.do/chat/api/direct-message-channels", "POST",
      {"target_usernames[]": LINDO_AUTHOR_USERNAME}, undefined, session);
    const chat = channel?.chatable;
    if (channel?.chatable_type !== "DirectMessage" || !Number.isSafeInteger(channel.id) || channel.id <= 0 ||
        chat?.group !== false || !Array.isArray(chat.users) || chat.users.length !== 1 ||
        chat.users[0]?.username?.toLowerCase() !== LINDO_AUTHOR_USERNAME) {
      throw new DiagnosticSendError("已导出，未发送");
    }
    channelId = channel.id;
    const bytes = new TextEncoder().encode(report.content);
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 0x4000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x4000)));
    }
    const upload = await uploadMediaToSite(report.fileName.replace(/\.log$/, ".txt"), "text/plain",
      btoa(chunks.join("")), session, "chat-composer");
    const file = chatFile(upload.uploadId, upload.originalFilename, upload.url);
    if (!file) throw new DiagnosticSendError("已导出，未发送");
    fileId = file.id;
  } catch (err) {
    throw classifyDiagnosticSendError(err, false);
  }
  try {
    await sendChatMessage(channelId, "Lindo 诊断日志", undefined, fileId, session);
    return channelId;
  } catch (err) {
    throw classifyDiagnosticSendError(err, true);
  }
}

export async function sendChatMessage(channel: number, message: string, replyTo?: number, uploadId?: number, expectedSession?: ExpectedSession): Promise<number> {
  if (uploadId != null && (!Number.isSafeInteger(uploadId) || uploadId <= 0)) throw new Error("附件无效");
  if (!message.trim() && !uploadId) throw new Error("请输入消息或附加文件");
  const form: Record<string, string> = { message };
  if (replyTo) form.in_reply_to_id = String(replyTo);
  if (uploadId) form["upload_ids[]"] = String(uploadId);
  const data = await mutateJsonOrThrow(
    "https://linux.do/chat/" + channel + ".json",
    "POST",
    form,
    { Referer: "https://linux.do/chat/c/-/" + channel },
    expectedSession
  );
  if (!Number.isSafeInteger(data?.message_id) || data.message_id <= 0) throw new Error("未确认发送结果，请先刷新核对");
  return data.message_id;
}

export async function markChatRead(channel: number, messageId: number) {
  const result = await mutateJsonOrThrow("https://linux.do/chat/api/channels/" + channel + "/read", "PUT",
    { message_id: String(messageId) }, { "Discourse-Background": "true", Referer: "https://linux.do/chat/c/-/" + channel });
  if (result.success !== true && result.success !== "OK") throw new Error("未能确认已读状态");
}

export function fetchChatChannels(owner: string, foreground = false): Promise<unknown> {
  return getJsonOrThrow("https://linux.do/chat/api/me/channels", !foreground, undefined, owner);
}

export async function fetchNotificationsPage(
  nextPageUrl: string | null = null,
  forceRefresh = false
): Promise<NotificationPageResult> {
  const isFirstPage = !nextPageUrl;
  if (
    isFirstPage &&
    !forceRefresh &&
    Date.now() >= forceNextRetryUntilMs &&
    shortNotifCache &&
    Date.now() - shortNotifCache.ts <= SHORT_LIST_CACHE_TTL_MS
  ) {
    return {
      items: overlayNotificationsWithLocalState(shortNotifCache.items),
      nextPageUrl: shortNotifCache.nextPageUrl,
    };
  }
  // Discourse removed `offset` pagination in NotificationsController#index (returns HTTP 400 InvalidParameters).
  // Page 0 uses `limit=60&silent=true` without `offset`; subsequent pages follow server `load_more_notifications`.
  let requestUrl: string;
  if (isFirstPage) {
    requestUrl = "https://linux.do/notifications.json?limit=60&silent=true";
  } else {
    const normalized = normalizeNotificationsLoadMoreUrl(nextPageUrl);
    if (!normalized) {
      throw new Error("无效的通知分页链接");
    }
    requestUrl = normalized;
  }
  const requestEpoch = notifCacheEpoch;
  const data = await getJsonOrThrow(requestUrl);
  const list: any[] = Array.isArray(data?.notifications) ? data.notifications : [];
  const rawNextUrl = normalizeNotificationsLoadMoreUrl(data?.load_more_notifications);
  const resolvedNextUrl = rawNextUrl && rawNextUrl !== requestUrl ? rawNextUrl : null;

  // Pass 1: warm user avatar cache across consolidated items
  for (const n of list) {
    const d = n?.data || {};
    const tpl =
      String(
        n?.acting_user_avatar_template ||
          d?.acting_user_avatar_template ||
          d?.original_user_avatar_template ||
          ""
      ).trim();
    if (!tpl) continue;
    const candidates = [
      d?.original_username,
      d?.username,
      d?.display_username,
      n?.acting_user_name,
      extractUsernameFromAvatarUrl(tpl),
    ];
    for (const cand of candidates) {
      const s = String(cand || "").trim();
      if (s && s !== "系统" && !CONSOLIDATED_COUNT_RE.test(s)) {
        setBoundedMapEntry(userAvatarMemoryCache, s.toLowerCase(), tpl, MAX_USER_AVATAR_MEMORY_CACHE);
        break;
      }
    }
  }

  const parsed: NotificationItem[] = list.map((n) => {
    const d = n?.data || {};
    const nType = Number(n?.notification_type || 0);
    const topicId = n?.topic_id ? Number(n.topic_id) : undefined;
    const postNumber = n?.post_number ? Number(n.post_number) : 1;
    const slug = n?.slug ? String(n.slug) : undefined;

    const rawDisplay = String(d?.display_username || "").trim();
    const consolMatch = rawDisplay ? rawDisplay.match(CONSOLIDATED_COUNT_RE) : null;
    const count = Number(
      d?.consolidated_count ??
        d?.count ??
        d?.inbox_count ??
        (consolMatch ? Number(consolMatch[1]) : 0) ??
        0
    );

    const rawActingTpl = String(
      n?.acting_user_avatar_template ||
        d?.acting_user_avatar_template ||
        d?.original_user_avatar_template ||
        ""
    ).trim();

    const pickCleanActor = (v: any) => {
      const s = String(v || "").trim();
      return s && !CONSOLIDATED_COUNT_RE.test(s) ? s : "";
    };

    const primaryActor =
      (!consolMatch ? rawDisplay : "") ||
      pickCleanActor(d?.original_username) ||
      pickCleanActor(d?.username) ||
      pickCleanActor(d?.mentioned_by_username) ||
      pickCleanActor(extractUsernameFromAvatarUrl(rawActingTpl)) ||
      pickCleanActor(n?.acting_user_name) ||
      "系统";

    const secondActor = pickCleanActor(d?.username2);
    const actorUsername =
      secondActor && secondActor !== primaryActor && primaryActor !== "系统"
        ? `${primaryActor}、${secondActor}`
        : primaryActor;

    const badgeName = String(d?.badge_name || "").trim();
    const cleanFancyTitle = n?.fancy_title ? stripHtmlTags(String(n.fancy_title)).trim() : "";
    const rawTopicTitle =
      String(d?.topic_title || "").trim() ||
      cleanFancyTitle ||
      String(d?.title || "").trim() ||
      String(d?.bookmark_name || "").trim();
    const chatChannelTitle = String(d?.chat_channel_title || "").trim();
    const groupName = String(d?.group_name || "").trim();
    const customMsg = String(d?.message || "").trim();
    const isCustomI18nKey = DOTTED_I18N_KEY_RE.test(customMsg);
    const translatedCustomMsg = translateNotificationCustomMessage(customMsg);
    const groupSummary = groupName ? formatNotificationGroupSummary(nType, groupName, count) : "";
    const slugTitle = slug && slug !== "topic" ? slug.replace(/-/g, " ") : "";

    const title =
      rawTopicTitle ||
      badgeName ||
      chatChannelTitle ||
      groupSummary ||
      translatedCustomMsg ||
      slugTitle ||
      (topicId ? `话题 #${topicId}` : "");

    const rawExcerpt =
      d?.excerpt ||
      n?.excerpt ||
      d?.chat_message ||
      d?.original_post_excerpt ||
      (rawTopicTitle && translatedCustomMsg && !isCustomI18nKey ? translatedCustomMsg : "");

    const actorAvatarTemplate =
      rawActingTpl ||
      (primaryActor !== "系统" ? userAvatarMemoryCache.get(primaryActor.toLowerCase()) : undefined);

    const reactionIcon = String(
      d?.reaction_icon || d?.reaction || d?.emoji || ""
    ).trim();
    const isConsolidatedReplies = Boolean(
      consolMatch && [2, 9, 17, 38, 802].includes(nType)
    );

    return {
      id: Number(n.id),
      notificationType: nType,
      read: Boolean(n.read),
      createdAt: String(n.created_at || ""),
      topicId,
      postNumber,
      originalPostId: d?.original_post_id ? Number(d.original_post_id) : undefined,
      slug,
      title,
      actorUsername,
      actorAvatarTemplate,
      excerpt: rawExcerpt ? stripHtmlTags(String(rawExcerpt)).trim() : undefined,
      count: count > 0 ? count : undefined,
      reactionIcon: reactionIcon || undefined,
      isConsolidatedReplies,
      badgeId: d?.badge_id ? Number(d.badge_id) : undefined,
      badgeName: badgeName || undefined,
      chatChannelId: d?.chat_channel_id ? Number(d.chat_channel_id) : undefined,
      chatChannelTitle: chatChannelTitle || undefined,
      groupName: groupName || undefined,
      customActionLabel: (isCustomI18nKey && translatedCustomMsg ? translatedCustomMsg : "") || undefined,
    };
  });

  const overlayed = overlayNotificationsWithLocalState(parsed);

  if (isFirstPage) {
    if (requestEpoch === notifCacheEpoch) {
      shortNotifCache = { ts: Date.now(), items: overlayed, nextPageUrl: resolvedNextUrl };
      const pageUnread = overlayed.filter((x) => !x.read).length;
      if (overlayed.length < 60 || pageUnread < overlayed.length) {
        const resolved = resolveAuthoritativeUnreadCount(overlayed, pageUnread, 60);
        setUnreadBadgeInRust(resolved).catch(() => {});
      }
    }
    if (pendingMarkReadNotifIds.size > 0) {
      void drainPendingMarkReads();
    }
  }

  return { items: overlayed, nextPageUrl: resolvedNextUrl };
}

export async function fetchNotifications(
  nextPageUrl: string | null = null,
  forceRefresh = false
): Promise<NotificationItem[]> {
  const page = await fetchNotificationsPage(nextPageUrl, forceRefresh);
  return page.items;
}

function isPermanentPerItemNotificationReadError(res: {
  status: number;
  isChallenge: boolean;
  isUnauthenticated: boolean;
}): boolean {
  return (
    !res.isChallenge &&
    !res.isUnauthenticated &&
    (res.status === 400 || res.status === 404 || res.status === 410 || res.status === 422)
  );
}

export async function drainPendingMarkReads(): Promise<void> {
  if (inFlightMarkReadDrain) {
    await inFlightMarkReadDrain;
  }
  if (inFlightMarkReadDrain || pendingMarkReadNotifIds.size === 0) return;

  const task = (async () => {
    const snapshot = Array.from(pendingMarkReadNotifIds);
    for (const id of snapshot) {
      if (!pendingMarkReadNotifIds.has(id)) continue;
      if (!Number.isInteger(id) || id <= 0) {
        pendingMarkReadNotifIds.delete(id);
        continue;
      }
      try {
        const res = await siteRequest(
          "https://linux.do/notifications/mark-read.json",
          "PUT",
          { id: String(id) },
          { "Discourse-Background": "true" },
          { silentDiag: true }
        );
        if (res.status >= 200 && res.status < 300 && !res.isChallenge && !res.isUnauthenticated) {
          pendingMarkReadNotifIds.delete(id);
        } else if (isPermanentPerItemNotificationReadError(res)) {
          pendingMarkReadNotifIds.delete(id);
          continue;
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  })().finally(() => {
    if (inFlightMarkReadDrain === task) {
      inFlightMarkReadDrain = null;
    }
  });
  inFlightMarkReadDrain = task;
  await task;
}

export async function markAllNotificationsRead(): Promise<void> {
  await mutateJsonOrThrow("https://linux.do/notifications/mark-read.json", "PUT");
  if (shortNotifCache) {
    for (const item of shortNotifCache.items) {
      addBoundedSetId(locallyReadNotifIds, item.id, MAX_TRACKED_NOTIF_IDS);
    }
    shortNotifCache = {
      ...shortNotifCache,
      ts: Date.now(),
      items: shortNotifCache.items.map((x) => ({ ...x, read: true })),
    };
  }
  pendingMarkReadNotifIds.clear();
  setUnreadBadgeInRust(0).catch(() => {});
}

export async function markSingleNotificationRead(id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) return;
  applySingleNotifReadLocally(id);
  try {
    const res = await siteRequest(
      "https://linux.do/notifications/mark-read.json",
      "PUT",
      { id: String(id) },
      { "Discourse-Background": "true" },
      { silentDiag: true }
    );
    if (res.status >= 200 && res.status < 300 && !res.isChallenge && !res.isUnauthenticated) {
      pendingMarkReadNotifIds.delete(id);
    } else if (isPermanentPerItemNotificationReadError(res)) {
      pendingMarkReadNotifIds.delete(id);
    }
  } catch {
    // keep id in pendingMarkReadNotifIds so drainPendingMarkReads retries after recovery
  }
}

/* ==================== 6. 全站搜索、快速引用搜索与 @提及联想 ==================== */

export interface CommunitySearchHit {
  id: string;
  topicId: number;
  postNumber: number;
  visited?: boolean;
  title: string;
  blurb: string;
  username: string;
  avatarTemplate: string;
  createdAt: string;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
  likeCount: number;
  postsCount: number;
}

function parseSearchRoot(data: any): {
  posts: CommunitySearchHit[];
  users: CommunitySearchUserHit[];
  tags: CommunitySearchTagHit[];
  hasMore: boolean;
} {
  const topicsMap = new Map<number, any>();
  for (const t of data?.topics ?? []) {
    topicsMap.set(Number(t.id), t);
  }
  const seenKeys = new Set<string>();
  const hits: CommunitySearchHit[] = [];

  for (const p of data?.posts ?? []) {
    const tid = Number(p.topic_id || 0);
    if (!tid) continue;
    const postNum = Number(p.post_number || 1);
    const t = topicsMap.get(tid) || {};
    const catId = t.category_id ? Number(t.category_id) : undefined;
    const catMeta = findCategoryMeta(catId);
    seenKeys.add(`${tid}_${postNum}`);
    seenKeys.add(`${tid}_1`);
    hits.push({
      id: `p_${p.id || `${tid}_${postNum}`}`,
      topicId: tid,
      visited: Number(t.last_read_post_number ?? 0) > 0,
      postNumber: postNum,
      title: stripHtmlTags(String(t.title || t.fancy_title || p.topic_title_headline || `话题 #${tid}`)),
      blurb: stripHtmlTags(String(p.blurb || "")),
      username: String(p.username || "linuxdo"),
      avatarTemplate: String(p.avatar_template || ""),
      createdAt: String(p.created_at || ""),
      categoryId: catId,
      categoryName: catMeta?.displayName || (catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined),
      categoryColorHex: catMeta?.colorHex,
      likeCount: Number(p.like_count || 0),
      postsCount: Number(t.posts_count || 1),
    });
  }

  // Also include title-only matches in `topics` array (from `/search/query.json` or tag/title hits)
  for (const [tid, t] of topicsMap.entries()) {
    if (seenKeys.has(`${tid}_1`)) continue;
    const catId = t.category_id ? Number(t.category_id) : undefined;
    const catMeta = findCategoryMeta(catId);
    hits.push({
      id: `t_${tid}`,
      topicId: tid,
      visited: Number(t.last_read_post_number ?? 0) > 0,
      postNumber: 1,
      title: stripHtmlTags(String(t.title || t.fancy_title || `话题 #${tid}`)),
      blurb: stripHtmlTags(String(t.excerpt || "")),
      username: String(t.last_poster_username || "linuxdo"),
      avatarTemplate: "",
      createdAt: String(t.created_at || t.last_posted_at || ""),
      categoryId: catId,
      categoryName: catMeta?.displayName || (catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined),
      categoryColorHex: catMeta?.colorHex,
      likeCount: Number(t.like_count || 0),
      postsCount: Number(t.posts_count || 1),
    });
  }

  const users: CommunitySearchUserHit[] = Array.isArray(data?.users)
    ? data.users
        .filter((u: any) => Boolean(u?.username))
        .slice(0, 6)
        .map((u: any) => ({
          username: String(u.username),
          name: u.name ? String(u.name) : undefined,
          avatarTemplate: String(u.avatar_template || ""),
          trustLevel: u.trust_level != null ? Number(u.trust_level) : undefined,
        }))
    : [];

  const tags: CommunitySearchTagHit[] = Array.isArray(data?.tags)
    ? data.tags
        .filter((tg: any) => Boolean(tg?.name || tg?.id))
        .slice(0, 8)
        .map((tg: any) => ({
          name: String(tg.name || tg.id),
          topicCount: Number(tg.topic_count || tg.count || 0),
        }))
    : [];

  const hasMore = Boolean(data?.grouped_search_result?.more_full_page_results);
  return { posts: hits, users, tags, hasMore };
}

export function buildDiscourseSearchQuery(
  rawQuery: string,
  order?: string | null,
  filters?: CommunitySearchFilters
): string {
  const parts: string[] = [];
  const cleanQ = rawQuery.trim();
  if (cleanQ) parts.push(cleanQ);
  if (filters?.categorySlug) {
    parts.push(`#${filters.categorySlug.replace(/^#/, "").trim()}`);
  }
  if (filters?.tag) {
    parts.push(`tags:${filters.tag.replace(/^#/, "").trim()}`);
  }
  if (filters?.author) {
    parts.push(`@${filters.author.replace(/^@/, "").trim()}`);
  }
  if (filters?.inTitle) {
    parts.push("in:title");
  }
  if (filters?.solved) {
    parts.push("status:solved");
  }
  if (filters?.afterDays && filters.afterDays > 0) {
    const d = new Date(Date.now() - filters.afterDays * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    parts.push(`after:${iso}`);
  }
  if (order) {
    parts.push(`order:${order}`);
  }
  return parts.join(" ").trim();
}

const SEARCH_CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

/**
 * 提取适合并行补查 `/u/search/users.json` 的用户关键词：
 * - 显式 `@用户名` 始终提取（去掉前缀 `@`/`＠`）；
 * - 无高级筛选的单个纯净关键词（不含空格/操作符 `:`/`#`，中文 >=1 字或英文 >=2 字）提取；
 * - 带筛选条件或多词长句返回 `null`，避免触发额外请求。
 */
export function extractInlineUserSearchTerm(
  rawQuery: string,
  filters?: CommunitySearchFilters
): string | null {
  if (
    filters &&
    (filters.categorySlug ||
      filters.tag ||
      filters.author ||
      filters.inTitle ||
      filters.solved ||
      (filters.afterDays && filters.afterDays > 0))
  ) {
    return null;
  }
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("@") || trimmed.startsWith("＠")) {
    const handle = trimmed.slice(1).trim().split(/\s+/)[0] || "";
    return handle.length >= 1 ? handle : null;
  }
  if (/[\s:#]/.test(trimmed)) return null;
  if (SEARCH_CJK_RE.test(trimmed)) return trimmed.length >= 1 ? trimmed : null;
  return trimmed.length >= 2 ? trimmed : null;
}

export function mergeSearchUserHits(
  primary: CommunitySearchUserHit[],
  secondary: CommunitySearchUserHit[],
  term?: string | null,
  limit = 6
): CommunitySearchUserHit[] {
  const byKey = new Map<string, CommunitySearchUserHit>();
  for (const list of [primary, secondary]) {
    for (const u of list) {
      const uname = u.username?.trim();
      if (!uname) continue;
      const key = uname.toLowerCase();
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, {
          username: uname,
          name: u.name?.trim() || undefined,
          avatarTemplate: u.avatarTemplate || "",
          trustLevel: u.trustLevel,
        });
      } else {
        byKey.set(key, {
          username: prev.username,
          name: prev.name || u.name?.trim() || undefined,
          avatarTemplate: prev.avatarTemplate || u.avatarTemplate || "",
          trustLevel: prev.trustLevel ?? u.trustLevel,
        });
      }
    }
  }
  const merged = Array.from(byKey.values());
  const normalizedTerm = term?.trim().replace(/^[@＠]/, "").toLowerCase();
  if (normalizedTerm) {
    merged.sort((a, b) => {
      const aExact = a.username.toLowerCase() === normalizedTerm ? 0 : 1;
      const bExact = b.username.toLowerCase() === normalizedTerm ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aPrefix = a.username.toLowerCase().startsWith(normalizedTerm) ? 0 : 1;
      const bPrefix = b.username.toLowerCase().startsWith(normalizedTerm) ? 0 : 1;
      return aPrefix - bPrefix;
    });
  }
  return merged.slice(0, Math.max(1, limit));
}

const directoryUserSearchCache = new Map<string, { expiresAt: number; items: CommunitySearchUserHit[] }>();
const directoryUserSearchInFlight = new Map<string, Promise<CommunitySearchUserHit[]>>();
const mentionUserSearchCache = new Map<string, { expiresAt: number; items: MentionUserCandidate[] }>();
const mentionUserSearchInFlight = new Map<string, Promise<MentionUserCandidate[]>>();
const categoryAllowedTagCache = new Map<string, { expiresAt: number; result: TagChoiceResult }>();
const categoryAllowedTagInFlight = new Map<string, Promise<TagChoiceResult>>();
const linkPickerSearchCache = new Map<string, { expiresAt: number; items: CommunitySearchHit[] }>();
const linkPickerSearchInFlight = new Map<string, Promise<CommunitySearchHit[]>>();

function putBoundedCache<T>(map: Map<string, T>, key: string, value: T, maxSize = 64): void {
  map.delete(key);
  while (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, value);
}

export async function searchDirectoryUsers(
  term: string,
  limit = 15,
  background = true,
  useCache = true
): Promise<CommunitySearchUserHit[]> {
  const clean = term.trim().replace(/^[@＠]/, "").trim();
  if (!clean) return [];
  const safeLimit = Math.max(1, Math.min(30, limit));
  const cacheKey = `${clean.toLowerCase()}|${safeLimit}`;
  if (useCache) {
    const now = Date.now();
    const cached = directoryUserSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.items;
    }
  }
  const inflight = directoryUserSearchInFlight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<CommunitySearchUserHit[]> => {
    try {
      const data = await getJsonOrThrow(
        `https://linux.do/u/search/users.json?term=${encodeURIComponent(clean)}&include_groups=false&limit=${safeLimit}`,
        background
      );
      const rawUsers: CommunitySearchUserHit[] = Array.isArray(data?.users)
        ? data.users
            .filter((u: any) => Boolean(u?.username))
            .map((u: any) => ({
              username: String(u.username),
              name: u.name ? String(u.name) : undefined,
              avatarTemplate: String(u.avatar_template || ""),
              trustLevel: u.trust_level != null ? Number(u.trust_level) : undefined,
            }))
        : [];
      const merged = mergeSearchUserHits(rawUsers, [], clean, safeLimit);
      if (useCache) {
        putBoundedCache(directoryUserSearchCache, cacheKey, { expiresAt: Date.now() + 30_000, items: merged });
      }
      return merged;
    } catch (err) {
      if (background && err instanceof SiteError && (err.isVerification || err.status === 429)) {
        return [];
      }
      throw err;
    } finally {
      directoryUserSearchInFlight.delete(cacheKey);
    }
  })();

  directoryUserSearchInFlight.set(cacheKey, task);
  return task;
}

export async function searchCommunity(
  query: string,
  page = 1,
  order?: string | null,
  filters?: CommunitySearchFilters
): Promise<{
  posts: CommunitySearchHit[];
  users: CommunitySearchUserHit[];
  tags: CommunitySearchTagHit[];
  hasMore: boolean;
}> {
  const fullQ = buildDiscourseSearchQuery(query, order, filters);
  if (!fullQ) return { posts: [], users: [], tags: [], hasMore: false };
  const safePage = Math.max(1, page);
  const inlineUserTerm = safePage === 1 ? extractInlineUserSearchTerm(query, filters) : null;
  const searchPromise = getJsonOrThrow(
    `https://linux.do/search.json?q=${encodeURIComponent(fullQ)}&page=${safePage}`
  );
  const userPromise = inlineUserTerm
    ? searchDirectoryUsers(inlineUserTerm, 6, true, false).catch(() => [] as CommunitySearchUserHit[])
    : Promise.resolve([] as CommunitySearchUserHit[]);
  const [data, directoryUsers] = await Promise.all([searchPromise, userPromise]);
  const parsed = parseSearchRoot(data);
  if (directoryUsers.length === 0) return parsed;
  return {
    ...parsed,
    users: mergeSearchUserHits(directoryUsers, parsed.users, inlineUserTerm, 6),
  };
}

let recentLinkTopicsCache: { at: number; items: CommunitySearchHit[] } | null = null;

export async function fetchRecentTopicsForLinkPicker(limit = 15): Promise<CommunitySearchHit[]> {
  const now = Date.now();
  if (recentLinkTopicsCache && now - recentLinkTopicsCache.at < 45_000 && recentLinkTopicsCache.items.length > 0) {
    return recentLinkTopicsCache.items.slice(0, limit);
  }
  const mapTopicToHit = (t: TopicSummary): CommunitySearchHit => ({
    id: `recent_${t.id}`,
    topicId: t.id,
    postNumber: 1,
    title: t.title,
    blurb: "",
    username: t.originalPoster?.username || "linuxdo",
    avatarTemplate: t.originalPoster?.avatarTemplate || "",
    createdAt: t.lastPostedAt || t.createdAt || "",
    categoryId: t.categoryId,
    categoryName: t.categoryName,
    categoryColorHex: t.categoryColorHex,
    likeCount: t.likeCount || 0,
    postsCount: t.postsCount || 1,
  });

  try {
    const { topics } = await fetchTopicFeed({ sort: "latest", page: 0 });
    const hits = topics.slice(0, limit).map(mapTopicToHit);
    if (hits.length > 0) {
      recentLinkTopicsCache = { at: now, items: hits };
      return hits;
    }
  } catch {
    // Graceful fallback to local visited history if network fails
  }
  return getLocalTopicHistory()
    .slice(0, limit)
    .map((h) => ({
      id: `hist_${h.topicId}`,
      topicId: h.topicId,
      postNumber: 1,
      title: h.title,
      blurb: "",
      username: h.authorUsername || "linuxdo",
      avatarTemplate: h.authorAvatar || "",
      createdAt: h.visitedAt || "",
      categoryId: h.categoryId,
      categoryName: h.categoryName,
      categoryColorHex: h.categoryColorHex,
      likeCount: 0,
      postsCount: (h.replyCount || 0) + 1,
    }));
}

export async function searchTopicsForLinkPicker(query: string): Promise<CommunitySearchHit[]> {
  const cleanQ = query.trim();
  if (!cleanQ) return [];
  const cacheKey = cleanQ.toLowerCase();
  const now = Date.now();
  const cached = linkPickerSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.items;
  }
  const inflight = linkPickerSearchInFlight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<CommunitySearchHit[]> => {
    try {
      try {
        const quick = await getJsonOrThrow(
          `https://linux.do/search/query.json?term=${encodeURIComponent(cleanQ)}&include_blurbs=true`,
          true
        );
        const parsed = parseSearchRoot(quick);
        if (parsed.posts.length > 0) {
          const items = parsed.posts.slice(0, 12);
          putBoundedCache(linkPickerSearchCache, cacheKey, { expiresAt: Date.now() + 30_000, items });
          return items;
        }
      } catch (err) {
        if (err instanceof SiteError && (err.isVerification || err.status === 429)) return [];
      }
      try {
        const fallback = await getJsonOrThrow(
          `https://linux.do/search.json?q=${encodeURIComponent(cleanQ)}&page=1`,
          true
        );
        const items = parseSearchRoot(fallback).posts.slice(0, 12);
        putBoundedCache(linkPickerSearchCache, cacheKey, { expiresAt: Date.now() + 30_000, items });
        return items;
      } catch (err) {
        if (err instanceof SiteError && (err.isVerification || err.status === 429)) return [];
        throw err;
      }
    } finally {
      linkPickerSearchInFlight.delete(cacheKey);
    }
  })();

  linkPickerSearchInFlight.set(cacheKey, task);
  return task;
}

export async function searchUsersForMention(
  term: string,
  topicId?: number | null
): Promise<MentionUserCandidate[]> {
  const clean = term.trim().replace(/^[@＠]/, "");
  const topicParam = topicId && topicId > 0 ? `&topic_id=${topicId}` : "";
  const cacheKey = `${clean.toLowerCase()}|${topicId ?? 0}`;
  const now = Date.now();
  const cached = mentionUserSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.items;
  }
  const inflight = mentionUserSearchInFlight.get(cacheKey);
  if (inflight) return inflight;

  const url = `https://linux.do/u/search/users.json?term=${encodeURIComponent(clean)}&include_groups=true&include_mentionable_groups=true&limit=8${topicParam}`;
  const task = (async (): Promise<MentionUserCandidate[]> => {
    try {
      const data = await getJsonOrThrow(url, true);
      const users: MentionUserCandidate[] = (data?.users ?? []).map((u: any) => ({
        username: String(u.username || ""),
        name: u.name ? String(u.name) : undefined,
        avatarTemplate: String(u.avatar_template || ""),
        isGroup: false,
      }));
      const groups: MentionUserCandidate[] = (data?.groups ?? []).map((g: any) => ({
        username: String(g.name || ""),
        name: g.full_name ? String(g.full_name) : "群组",
        avatarTemplate: "",
        isGroup: true,
      }));
      const items = [...users, ...groups].filter((x) => Boolean(x.username));
      putBoundedCache(mentionUserSearchCache, cacheKey, { expiresAt: Date.now() + 45_000, items });
      return items;
    } catch (err) {
      if (err instanceof SiteError && (err.isVerification || err.status === 429)) {
        return [];
      }
      throw err;
    } finally {
      mentionUserSearchInFlight.delete(cacheKey);
    }
  })();

  mentionUserSearchInFlight.set(cacheKey, task);
  return task;
}

/* ==================== 7. 创作台版块可选标签查询 (1:1 对齐 fetchCategoryAllowedTags) ==================== */

export async function fetchForumTemplates(owner: string) {
  return parseForumTemplates(await getJsonOrThrow("https://linux.do/discourse_templates", false, undefined, owner));
}

export async function recordForumTemplateUse(id: number) {
  await mutateJsonOrThrow(`https://linux.do/discourse_templates/${id}/use`, "POST");
}

export async function fetchCategoryAllowedTags(
  categoryId: number,
  query: string,
  selectedTags: string[],
  selectedTagIds?: Record<string, number | null>
): Promise<TagChoiceResult> {
  const cleanQ = query.trim().replace(/^#/, "").trim();
  let url = `https://linux.do/tags/filter/search.json?q=${encodeURIComponent(cleanQ)}&filterForInput=true&categoryId=${categoryId}`;
  if (!cleanQ) {
    url += "&prioritizeRecentTags=true";
  }
  const cleanSelected = selectedTags.map((t) => t.trim()).filter(Boolean);
  const resolvedIds = cleanSelected.map((name) => {
    const rawId = selectedTagIds?.[name] ?? selectedTagIds?.[name.toLowerCase()];
    return typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0 ? rawId : null;
  });
  if (cleanSelected.length > 0 && resolvedIds.every((id): id is number => id !== null)) {
    for (const id of resolvedIds) {
      url += `&selected_tag_ids%5B%5D=${id}`;
    }
  } else {
    for (const name of cleanSelected) {
      url += `&selected_tags%5B%5D=${encodeURIComponent(name)}`;
    }
  }

  const cacheKey = `${categoryId}|${cleanQ.toLowerCase()}|${cleanSelected.map((s) => s.toLowerCase()).sort().join(",")}|${resolvedIds.join(",")}`;
  const now = Date.now();
  const cached = categoryAllowedTagCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }
  const inflight = categoryAllowedTagInFlight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<TagChoiceResult> => {
    try {
      // CRITICAL: Do NOT pass `limit=24`! Discourse raises 400 InvalidParameters if `limit > SiteSetting.max_tag_search_results`.
      let data: any;
      try {
        data = await getJsonOrThrow(url, true);
      } catch (err) {
        if (err instanceof SiteError && (err.isVerification || err.status === 429 || err.isAuthRequired)) {
          return {
            options: [],
            requiredGroup: null,
            forbiddenMessage: null,
            canCreateTag: siteCanCreateTag,
          };
        }
        data = await getJsonOrThrow(`${url}&limit=5`, true);
      }

      const seen = new Set<string>();
      const options: TagChoiceOption[] = [];
      for (const r of data?.results ?? []) {
        if (!r || typeof r !== "object") continue;
        const name = String(
          r.name || r.text || (typeof r.id === "string" ? r.id : "") || ""
        ).trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        options.push({
          name,
          id: typeof r.id === "number" ? r.id : null,
          count: Number(r.count || 0),
          disabled: Boolean(r.disabled),
          reason: r.title ? String(r.title) : null,
        });
      }

      const result: TagChoiceResult = {
        options: options.slice(0, 100),
        requiredGroup: data?.required_tag_group?.name ? String(data.required_tag_group.name) : null,
        forbiddenMessage: data?.forbidden_message
          ? String(data.forbidden_message)
          : data?.forbidden
            ? "该版块限制使用此标签"
            : null,
        canCreateTag: siteCanCreateTag,
      };
      putBoundedCache(categoryAllowedTagCache, cacheKey, { expiresAt: Date.now() + 30_000, result });
      return result;
    } finally {
      categoryAllowedTagInFlight.delete(cacheKey);
    }
  })();

  categoryAllowedTagInFlight.set(cacheKey, task);
  return task;
}

export interface BrowseTagSuggestion {
  name: string;
  count: number;
}

const BROWSE_TAG_SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const BROWSE_TAG_SEARCH_CACHE_MAX = 40;
const browseTagSearchCache = new Map<
  string,
  { expiresAt: number; items: BrowseTagSuggestion[] }
>();
const browseTagSearchInFlight = new Map<string, Promise<BrowseTagSuggestion[]>>();

export function normalizeBrowseTagInput(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

export function clearBrowseTagSearchCache(): void {
  browseTagSearchCache.clear();
  browseTagSearchInFlight.clear();
}

/**
 * 429-safe cached tag search for Home Feed browsing/switching (GitHub Issue #8).
 * Uses `background = true` (`Discourse-Background: true`) so autocomplete NEVER triggers
 * interactive Cloudflare verification dialogs or disrupts reading, omits `filterForInput`
 * so read-only/announcement tags remain browseable, and omits `limit` to avoid Discourse
 * `max_tag_search_results` 400 rejections.
 */
export async function searchBrowseTags(query: string): Promise<BrowseTagSuggestion[]> {
  const cleanQ = normalizeBrowseTagInput(query);
  if (!cleanQ) return [];

  const cacheKey = cleanQ.toLowerCase();
  const now = Date.now();
  const cached = browseTagSearchCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > now) {
      // Refresh LRU position
      browseTagSearchCache.delete(cacheKey);
      browseTagSearchCache.set(cacheKey, cached);
      return cached.items;
    }
    browseTagSearchCache.delete(cacheKey);
  }

  const inflight = browseTagSearchInFlight.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const url = `https://linux.do/tags/filter/search.json?q=${encodeURIComponent(cleanQ)}`;
  const task = (async (): Promise<BrowseTagSuggestion[]> => {
    try {
      const data = await getJsonOrThrow(url, true);
      const seen = new Set<string>();
      const items: BrowseTagSuggestion[] = [];
      for (const r of data?.results ?? []) {
        if (!r || typeof r !== "object") continue;
        const name = String(
          r.name || r.text || (typeof r.id === "string" ? r.id : "") || ""
        ).trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const rawCount = Number(r.count ?? r.topic_count ?? 0);
        items.push({
          name,
          count: Number.isFinite(rawCount) && rawCount > 0 ? Math.trunc(rawCount) : 0,
        });
        if (items.length >= 24) break;
      }

      while (browseTagSearchCache.size >= BROWSE_TAG_SEARCH_CACHE_MAX) {
        const oldestKey = browseTagSearchCache.keys().next().value;
        if (!oldestKey) break;
        browseTagSearchCache.delete(oldestKey);
      }
      browseTagSearchCache.set(cacheKey, {
        expiresAt: Date.now() + BROWSE_TAG_SEARCH_CACHE_TTL_MS,
        items,
      });
      return items;
    } catch {
      return [];
    } finally {
      browseTagSearchInFlight.delete(cacheKey);
    }
  })();

  browseTagSearchInFlight.set(cacheKey, task);
  return task;
}

export async function fetchPostRawMarkdown(postId: number): Promise<string> {
  const data = await getJsonOrThrow(`https://linux.do/posts/${postId}.json`);
  const raw = data?.raw ?? data?.post?.raw;
  if (typeof raw !== "string" || !raw.trim()) throw new SiteError("无法读取原帖正文，请重新打开编辑器");
  return raw;
}

export async function publishTopic(params: {
  title: string;
  raw: string;
  categoryId: number;
  tags: string[];
  typingDurationMs?: number;
  composerOpenDurationMs?: number;
}): Promise<{ topicId: number; pendingReview: boolean }> {
  const openMs = Math.max(1200, Math.round(params.composerOpenDurationMs ?? 3200));
  const typingMs = Math.max(800, Math.min(openMs, Math.round(params.typingDurationMs ?? 2100)));
  const form: Record<string, string> = {
    title: params.title.trim(),
    raw: params.raw,
    category: String(params.categoryId),
    archetype: "regular",
    nested_post: "true",
    is_warning: "false",
    draft_key: "new_topic",
    typing_duration_msecs: String(typingMs),
    composer_open_duration_msecs: String(openMs),
  };
  params.tags
    .map((t) => t.trim())
    .filter(Boolean)
    .forEach((t, idx) => {
      form[`tags[${idx}]`] = t;
    });
  const res = await mutateJsonOrThrow("https://linux.do/posts.json", "POST", form, {
    "X-LinDo-Referer": "https://linux.do/latest",
  });
  if (res?.action === "enqueued" || res?.pending_post) {
    return { topicId: 0, pendingReview: true };
  }
  const topicId = Number(res?.topic_id || res?.post?.topic_id);
  if (!(topicId > 0)) throw new SiteError("未收到发帖回执，请先查看话题列表再决定是否重发");
  return { topicId, pendingReview: false };
}

export async function publishReply(params: {
  topicId: number;
  raw: string;
  replyToPostNumber?: number;
  typingDurationMs?: number;
  composerOpenDurationMs?: number;
}): Promise<{ post: PostItemModel | null; pendingReview: boolean }> {
  const openMs = Math.max(1000, Math.round(params.composerOpenDurationMs ?? 2800));
  const typingMs = Math.max(600, Math.min(openMs, Math.round(params.typingDurationMs ?? 1800)));
  const form: Record<string, string> = {
    topic_id: String(params.topicId),
    raw: params.raw,
    archetype: "regular",
    nested_post: "true",
    is_warning: "false",
    draft_key: `topic_${params.topicId}`,
    typing_duration_msecs: String(typingMs),
    composer_open_duration_msecs: String(openMs),
  };
  if (params.replyToPostNumber && params.replyToPostNumber > 0) {
    form.reply_to_post_number = String(params.replyToPostNumber);
  }
  const res = await mutateJsonOrThrow("https://linux.do/posts.json", "POST", form, {
    "X-LinDo-Referer": `https://linux.do/t/topic/${params.topicId}`,
  });
  if (res?.action === "enqueued" || res?.pending_post) {
    return { post: null, pendingReview: true };
  }
  const postObj = res?.post || res;
  if (!(Number(postObj?.id) > 0)) throw new SiteError("未收到回复回执，请先查看话题再决定是否重发");
  return { post: parsePostModel(postObj, params.topicId), pendingReview: false };
}

export async function updateTopicMetadata(
  topicId: number,
  changes: { title?: string; categoryId?: number; tags?: string[] }
): Promise<string | undefined> {
  const form: Record<string, string> = {};
  if (changes.title !== undefined) form.title = changes.title.trim();
  if (changes.categoryId !== undefined) form.category_id = String(changes.categoryId);
  if (changes.tags !== undefined) {
    if (!changes.tags.length) form.tags = "";
    changes.tags.forEach((tag, index) => { form[`tags[${index}]`] = tag; });
  }
  const res = await mutateJsonOrThrow(`https://linux.do/t/-/${topicId}.json`, "PUT", form, {
    "X-LinDo-Referer": `https://linux.do/t/topic/${topicId}`,
  });
  return res?.basic_topic?.title ?? res?.title;
}

export async function updateExistingPost(params: {
  postId: number;
  topicId: number;
  raw: string;
  editReason?: string;
}): Promise<PostItemModel> {
  const topicReferer = { "X-LinDo-Referer": `https://linux.do/t/topic/${params.topicId}` };
  const postForm: Record<string, string> = { "post[raw]": params.raw };
  if (params.editReason && params.editReason.trim()) {
    postForm["post[edit_reason]"] = params.editReason.trim();
  }
  const res = await mutateJsonOrThrow(
    `https://linux.do/posts/${params.postId}.json`,
    "PUT",
    postForm,
    topicReferer
  );
  const postObj = res?.post || res;
  if (Number(postObj?.id) !== params.postId) throw new SiteError("未收到修改回执，请先查看原帖确认");
  return parsePostModel(postObj, params.topicId);
}

/* ==================== 8. 私信中心、云端草稿、关注与粉丝、徽章与个人资料 ==================== */

const privateMailboxRoutes = {
  inbox: "private-messages",
  sent: "private-messages-sent",
  new: "private-messages-new",
  unread: "private-messages-unread",
  archive: "private-messages-archive",
} as const;
export type PrivateMailbox = keyof typeof privateMailboxRoutes;

export type PrivateMessageSummary = TopicSummary & { recipients: TopicPoster[] };

export async function fetchPrivateMessages(
  username: string,
  box: PrivateMailbox = "inbox",
  page = 0
): Promise<PrivateMessageSummary[]> {
  const segment = privateMailboxRoutes[box];
  const path = `https://linux.do/topics/${segment}/${encodeURIComponent(username)}.json?page=${page}`;
  const data = await getJsonOrThrow(path);
  const rawTopics: any[] = data?.topic_list?.topics ?? [];
  const usersMap = new Map<number, any>();
  for (const u of data?.users ?? []) {
    usersMap.set(Number(u.id), u);
  }
  const asPoster = (u: any): TopicPoster => ({
    userId: Number(u.id || 0),
    username: String(u.username || username),
    name: u.name ? String(u.name) : undefined,
    avatarTemplate: String(u.avatar_template || ""),
    animatedAvatar: u.animated_avatar ? String(u.animated_avatar) : null,
  });
  return rawTopics.map((t) => {
    const originalPoster = asPoster(usersMap.get(Number(t.posters?.[0]?.user_id)) ?? {});
    // Participants include recipients who haven't replied yet. Never fetch profiles per row.
    const otherUsers = new Map<number, TopicPoster>();
    if (originalPoster.username.toLowerCase() === username.toLowerCase()) {
      for (const ref of t.participants?.length ? t.participants : (t.posters ?? [])) {
        const user = usersMap.get(Number(ref?.user_id));
        if (user?.username && String(user.username).toLowerCase() !== username.toLowerCase()) {
          otherUsers.set(Number(user.id), asPoster(user));
        }
      }
    }
    return {
      id: Number(t.id),
      title: String(t.title || ""),
      slug: String(t.slug || "pm"),
      postsCount: Number(t.posts_count || 1),
      replyCount: Math.max(0, Number(t.posts_count || 1) - 1),
      views: Number(t.views || 0),
      likeCount: Number(t.like_count || 0),
      highestPostNumber: Number(t.highest_post_number || 1),
      unreadPosts: Number(t.unread_posts ?? t.unread ?? t.new_posts ?? 0),
      unseen: Boolean(t.unseen),
      pinned: false,
      closed: Boolean(t.closed),
      archived: Boolean(t.archived),
      bookmarked: Boolean(t.bookmarked),
      tags: [],
      createdAt: String(t.created_at || ""),
      lastPostedAt: String(t.last_posted_at || t.created_at || ""),
      originalPoster,
      recipients: [...otherUsers.values()],
    };
  });
}

export async function archivePrivateMessage(topicId: number, archived = true): Promise<void> {
  const route = archived ? "archive-message" : "move-to-inbox";
  await mutateJsonOrThrow(`https://linux.do/t/${topicId}/${route}.json`, "PUT", {});
}

export async function sendPrivateMessage(params: {
  recipients: string;
  title: string;
  raw: string;
}): Promise<number> {
  const targetRecipients = params.recipients
    .split(/[,，\s]+/)
    .map((s) => s.replace(/^@/, "").trim())
    .filter(Boolean)
    .join(",");
  const res = await mutateJsonOrThrow("https://linux.do/posts.json", "POST", {
    title: params.title.trim(),
    raw: params.raw,
    target_recipients: targetRecipients,
    archetype: "private_message",
  });
  if (res?.action === "enqueued" || res?.pending_post) return 0;
  const topicId = Number(res?.topic_id || res?.post?.topic_id);
  if (!(topicId > 0)) throw new SiteError("未收到私信回执，请先查看已发送的私信再决定是否重发");
  return topicId;
}

function parseCloudDraftObject(obj: any, fallbackKey = ""): CloudDraftItem | null {
  const draftKey = String(obj?.draft_key || fallbackKey || "").trim();
  if (!draftKey) return null;
  let dObj: any = {};
  if (obj?.data && typeof obj.data === "object") {
    dObj = obj.data;
  } else if (typeof obj?.data === "string" && obj.data.trim().startsWith("{")) {
    dObj = safeJson(obj.data) || {};
  } else if (typeof obj?.draft === "string" && obj.draft.trim().startsWith("{")) {
    dObj = safeJson(obj.draft) || {};
  } else if (obj?.draft && typeof obj.draft === "object") {
    dObj = obj.draft;
  }
  const actionStr = String(dObj.action || "").toLowerCase();
  const archetypeStr = String(dObj.archetypeId || dObj.archetype || obj?.archetype || "").toLowerCase();
  const isPrivateMessage =
    draftKey.startsWith("new_private_message") ||
    draftKey.startsWith("pm_") ||
    actionStr === "privatemessage" ||
    actionStr === "private_message" ||
    archetypeStr === "private_message";
  const action: CloudDraftItem["action"] = isPrivateMessage
    ? "PRIVATE_MESSAGE"
    : actionStr === "edit" || draftKey.startsWith("edit")
      ? "EDIT"
      : obj?.topic_id || draftKey.startsWith("topic_") || draftKey.startsWith("reply_")
        ? "REPLY"
        : "NEW_TOPIC";

  const rawText = String(dObj.reply || dObj.raw || "");
  const titleText = String(dObj.title || obj?.title || "");
  if (!rawText.trim() && !titleText.trim()) return null;

  const recipients = Array.isArray(dObj.recipients)
    ? dObj.recipients.map((r: any) => String(r || "").trim()).filter(Boolean).join(", ")
    : typeof dObj.recipients === "string"
      ? dObj.recipients.trim()
      : undefined;

  return {
    draftKey,
    sequence: Number(obj?.sequence ?? obj?.draft_sequence ?? 0),
    action,
    topicId: obj?.topic_id
      ? Number(obj.topic_id)
      : (dObj.topicId ?? dObj.topic_id)
        ? Number(dObj.topicId ?? dObj.topic_id)
        : draftKey.startsWith("topic_")
          ? Number(draftKey.slice(6)) || null
          : null,
    postId: dObj.postId ? Number(dObj.postId) : dObj.post_id ? Number(dObj.post_id) : null,
    replyToPostNumber: dObj.replyToPostNumber
      ? Number(dObj.replyToPostNumber)
      : dObj.replyToPostId
        ? Number(dObj.replyToPostId)
        : null,
    categoryId: obj?.category_id
      ? Number(obj.category_id)
      : dObj.categoryId
        ? Number(dObj.categoryId)
        : null,
    title: titleText,
    raw: rawText,
    tags: Array.isArray(dObj.tags) ? dObj.tags.map((t: any) => typeof t === "string" ? t : String(t?.name ?? "")).filter(Boolean) : [],
    recipients: recipients || undefined,
    createdAt: obj?.created_at ? String(obj.created_at) : undefined,
  };
}

export async function fetchCloudDrafts(): Promise<CloudDraftItem[]> {
  const data = await getJsonOrThrow("https://linux.do/drafts.json");
  const arr: any[] = Array.isArray(data?.drafts) ? data.drafts : [];
  return arr
    .map((obj) => parseCloudDraftObject(obj))
    .filter((x): x is CloudDraftItem => Boolean(x));
}

export async function fetchSingleCloudDraft(draftKey: string): Promise<{ draft: CloudDraftItem | null; sequence: number }> {
  const cleanKey = draftKey.trim();
  try {
    const data = await getJsonOrThrow(`https://linux.do/drafts/${encodeURIComponent(cleanKey)}.json`, true);
    const sequence = Number(data?.draft_sequence ?? data?.sequence ?? 0);
    const draft = data?.draft || data?.data
      ? parseCloudDraftObject({ ...data, draft_key: cleanKey, sequence })
      : null;
    return { draft, sequence };
  } catch (error) {
    if (error instanceof SiteError && error.status === 404) return { draft: null, sequence: 0 };
    throw error;
  }
}

export async function saveCloudDraft(params: {
  draftKey: string;
  sequence: number;
  data: Record<string, any>;
}): Promise<number> {
  const res = await mutateJsonOrThrow(
    "https://linux.do/drafts.json",
    "POST",
    {
      draft_key: params.draftKey,
      sequence: String(Math.max(0, params.sequence)),
      data: JSON.stringify(params.data),
    },
    { "Discourse-Background": "true" }
  );
  const nextSeq = Number(res?.draft_sequence ?? params.sequence);
  return Number.isFinite(nextSeq) ? nextSeq : params.sequence;
}

export async function deleteCloudDraft(draftKey: string, sequence = 0, verify = false): Promise<void> {
  await mutateJsonOrThrow(
    `https://linux.do/drafts/${encodeURIComponent(draftKey)}.json?sequence=${sequence}`,
    "DELETE"
  );
  if (verify) {
    const remaining = await fetchSingleCloudDraft(draftKey);
    if (remaining.draft && remaining.sequence <= sequence) throw new Error("云端草稿未清除");
  }
}

// Reuse successful reads only. A rejected request must not mask a manual retry.
const cardReads = new Map<string, { expires: number; promise: Promise<any> }>();

export function fetchUserCardDetail(username: string): Promise<any> {
  const key = username.trim().replace(/^@/, "").toLowerCase();
  const prior = cardReads.get(key);
  if (prior && prior.expires > performance.now()) return prior.promise;
  const promise = getJsonOrThrow(`https://linux.do/u/${encodeURIComponent(key)}/card.json`);
  const entry = { expires: Infinity, promise };
  setBoundedMapEntry(cardReads, key, entry, 64);
  const remove = () => { if (cardReads.get(key) === entry) cardReads.delete(key); };
  promise.then(data => {
    if (data?.user?.username?.toLowerCase() === key) entry.expires = performance.now() + 8000;
    else remove();
  }, remove);
  return promise;
}

function parseUserBadgesFromPayload(root: any): GrantedBadge[] {
  if (!root || typeof root !== "object") return [];
  const defs = new Map<number, any>();
  for (const b of root.badges ?? []) {
    if (b?.id) defs.set(Number(b.id), b);
  }
  readBadgeDefinitionsAny(root.badges);
  const out: GrantedBadge[] = [];
  const seen = new Set<number>();

  if (Array.isArray(root.user_badges) && root.user_badges.length > 0) {
    for (const ub of root.user_badges) {
      const bid = Number(ub?.badge_id ?? ub?.id ?? 0);
      if (!bid || seen.has(bid)) continue;
      const def = defs.get(bid);
      const mergedObj = def
        ? { ...def, count: ub?.count ?? def.count ?? 1, granted_at: ub?.granted_at ?? def.granted_at }
        : ub;
      const parsed = parseGrantedBadgeObj(mergedObj, bid);
      if (parsed && parsed.id > 0) {
        seen.add(parsed.id);
        out.push(parsed);
      }
    }
  }
  if (Array.isArray(root.badges)) {
    for (const b of root.badges) {
      const parsed = parseGrantedBadgeObj(b);
      if (parsed && parsed.id > 0 && !seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
    }
  }
  return out;
}

export async function fetchPublicUserProfile(username: string): Promise<PublicUserProfile> {
  const clean = username.trim().replace(/^@/, "");
  const encoded = encodeURIComponent(clean);

  const userRoot = await getJsonOrThrow(`https://linux.do/u/${encoded}.json`).catch(error => {
    if (pausedRead(error)) throw error;
    return fetchUserCardDetail(clean);
  });
  const summaryRoot = userRoot?.user
    ? await getJsonOrThrow(`https://linux.do/u/${encoded}/summary.json`).catch(() => null)
    : null;

  const u = userRoot?.user;
  if (!u || typeof u !== "object") {
    throw new SiteError("未能读取该用户的公开资料");
  }

  const us = summaryRoot?.user_summary || {};
  const mergedBadges: GrantedBadge[] = [];
  const seenBadgeIds = new Set<number>();
  for (const b of [
    ...parseUserBadgesFromPayload(userRoot),
    ...parseUserBadgesFromPayload(summaryRoot),
  ]) {
    if (!seenBadgeIds.has(b.id)) {
      seenBadgeIds.add(b.id);
      mergedBadges.push(b);
    }
  }

  const resolvedUsername = String(u.username || clean);
  const avatarTemplate = String(u.avatar_template || "");
  if (avatarTemplate) {
    setBoundedMapEntry(userAvatarMemoryCache, resolvedUsername.toLowerCase(), avatarTemplate, MAX_USER_AVATAR_MEMORY_CACHE);
  }

  const websiteUrl = String(u.website || "").trim();
  const websiteName = String(u.website_name || "").trim() || websiteUrl;
  const rawStatus = u.status && typeof u.status === "object" ? u.status : null;
  const status =
    rawStatus && (rawStatus.emoji || rawStatus.description)
      ? {
          emoji: rawStatus.emoji ? String(rawStatus.emoji).trim() : null,
          description: rawStatus.description ? String(rawStatus.description).trim() : null,
        }
      : null;

  return {
    id: Number(u.id || 0),
    username: resolvedUsername,
    displayName: String(u.name || "").trim() || resolvedUsername,
    avatarTemplate,
    animatedAvatar: u.animated_avatar ? String(u.animated_avatar) : null,
    trustLevel: Number(u.trust_level ?? 1),
    title: String(u.title || "").trim(),
    bioExcerptHtml: String(u.bio_excerpt || u.bio_cooked || "").trim(),
    primaryGroupName: u.primary_group_name ? String(u.primary_group_name).trim() : null,
    admin: Boolean(u.admin),
    moderator: Boolean(u.moderator),
    flair: parseFlairFromObj(u),
    status,
    createdAtText: String(u.created_at || "").slice(0, 10),
    lastSeenText: String(u.last_seen_at || u.last_posted_at || "").trim(),
    location: String(u.location || "").trim(),
    websiteName,
    websiteUrl,
    solvedCount: Number(us.solved_count ?? u.solved_count ?? 0),
    daysVisited: Number(us.days_visited ?? 0),
    timeReadSeconds: Number(us.time_read ?? 0),
    topicsEntered: Number(us.topics_entered ?? 0),
    postsReadCount: Number(us.posts_read_count ?? 0),
    likesReceived: Number(us.likes_received ?? 0),
    likesGiven: Number(us.likes_given ?? 0),
    topicCount: Number(us.topic_count ?? 0),
    postCount: Number(us.post_count ?? 0),
    badgeCount: Math.max(Number(u.badge_count ?? 0), mergedBadges.length),
    badges: mergedBadges,
    canFollow: u.can_follow !== false,
    canChatUser: u.can_chat_user !== false,
    isFollowedHint:
      typeof u.is_followed === "boolean"
        ? u.is_followed
        : typeof u.following === "boolean"
          ? u.following
          : undefined,
  };
}

export function mapRawUserActionItem(raw: any): UserActivityItem | null {
  if (!raw || typeof raw !== "object") return null;
  const topicId = Number(raw.topic_id || 0);
  if (!topicId) return null;
  const postNumber = Number(raw.post_number || 1);
  const categoryId = raw.category_id != null ? Number(raw.category_id) : undefined;
  const catMeta = categoryId
    ? getCachedCategories().find((c) => c.id === categoryId)
    : undefined;
  return {
    id: Number(raw.post_id || topicId * 1000 + postNumber),
    topicId,
    postNumber,
    title: stripHtmlTags(String(raw.title || `话题 #${topicId}`)),
    excerpt: raw.excerpt ? stripHtmlTags(String(raw.excerpt)) : "",
    actionType: Number(raw.action_type ?? 5),
    createdAt: String(raw.created_at || ""),
    categoryId,
    categoryName:
      catMeta?.displayName ||
      catMeta?.name ||
      (categoryId ? CANONICAL_NAME_BY_ID.get(categoryId) : undefined),
    categoryColorHex: catMeta?.colorHex,
  };
}

export async function fetchUserActivityItems(
  username: string,
  filter?: string | null,
  offset = 0
): Promise<UserActivityItem[]> {
  const rawList = await fetchUserActions(username, filter ?? "", offset);
  return rawList
    .map(mapRawUserActionItem)
    .filter((x): x is UserActivityItem => Boolean(x));
}

export function mapSiteBadgeList(rawList: any[], isEarned = false): GrantedBadge[] {
  if (!Array.isArray(rawList)) return [];
  const out: GrantedBadge[] = [];
  const seen = new Set<number>();
  for (const item of rawList) {
    const parsed = parseGrantedBadgeObj(item);
    if (parsed && parsed.id > 0 && !seen.has(parsed.id)) {
      seen.add(parsed.id);
      out.push({ ...parsed, isEarned });
    }
  }
  return out;
}

export async function toggleFollowUser(username: string, follow: boolean): Promise<void> {
  await mutateJsonOrThrow(
    `https://linux.do/follow/${encodeURIComponent(username)}.json`,
    follow ? "PUT" : "DELETE"
  );
}

export const DEFAULT_ENABLED_REACTIONS: readonly string[] = [
  "heart",
  "+1",
  "laughing",
  "open_mouth",
  "clap",
  "confetti_ball",
  "hugs",
  "distorted_face",
  "tieba_087",
  "bili_057",
];

let cachedEnabledReactions: string[] | null = null;
let inflightEnabledReactions: Promise<string[]> | null = null;
let nextEnabledReactionsRetryAt = 0;

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&quot;|&#34;|&#x22;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function parseJsonMaybeString(raw: unknown): Record<string, any> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = safeJson(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
  }
  return null;
}

/**
 * 解析 Discourse 首页 HTML 中 `data-preloaded` 的 `siteSettings.discourse_reactions_enabled_reactions`
 * 与 `discourse_reactions_reaction_for_like`，对齐 FluxDO / CFluxDo 的动态楼层表态白名单逻辑。
 */
export function parseEnabledReactionsFromPreloadedHtml(html: string): string[] | null {
  if (!html || !html.includes("data-preloaded")) return null;
  let preloadedRaw: string | null = null;
  const scriptMatch = html.match(
    /<script[^>]*\bid=["']data-preloaded["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (scriptMatch && scriptMatch[1]?.trim()) {
    preloadedRaw = scriptMatch[1].trim();
  } else {
    const anchoredAttrMatch = html.match(
      /<[^>]*\bid=["']data-preloaded["'][^>]*\bdata-preloaded=(?:"([^"]+)"|'([^']+)')/i
    );
    const attrMatch =
      anchoredAttrMatch ?? html.match(/\bdata-preloaded=(?:"([^"]+)"|'([^']+)')/i);
    const encoded = attrMatch?.[1] ?? attrMatch?.[2];
    if (encoded) {
      preloadedRaw = decodeHtmlEntities(encoded);
    }
  }
  if (!preloadedRaw) return null;

  const preloaded = parseJsonMaybeString(preloadedRaw);
  const siteSettings = parseJsonMaybeString(preloaded?.siteSettings);
  const rawEnabled = siteSettings?.discourse_reactions_enabled_reactions;
  if (typeof rawEnabled !== "string" || !rawEnabled.trim()) return null;

  const rawLike =
    typeof siteSettings?.discourse_reactions_reaction_for_like === "string"
      ? siteSettings.discourse_reactions_reaction_for_like.trim().replace(/^:|:$/g, "")
      : "";
  const likeId = rawLike || "heart";
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    const clean = id.trim().replace(/^:|:$/g, "");
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(clean);
  };
  push(likeId);
  for (const part of rawEnabled.split("|")) {
    push(part);
  }
  return ordered.length > 0 ? ordered : null;
}

export function getEnabledReactionsSync(): string[] {
  return cachedEnabledReactions ? [...cachedEnabledReactions] : [...DEFAULT_ENABLED_REACTIONS];
}

export function resetEnabledReactionsCacheForTest(): void {
  cachedEnabledReactions = null;
  inflightEnabledReactions = null;
  nextEnabledReactionsRetryAt = 0;
}

export async function fetchSiteEnabledReactions(forceRefresh = false): Promise<string[]> {
  if (!forceRefresh && cachedEnabledReactions && cachedEnabledReactions.length > 0) {
    return [...cachedEnabledReactions];
  }
  if (!forceRefresh && Date.now() < nextEnabledReactionsRetryAt) {
    return getEnabledReactionsSync();
  }
  if (inflightEnabledReactions) {
    return inflightEnabledReactions;
  }

  const run = (async (): Promise<string[]> => {
    try {
      const res = await siteRequest(
        "https://linux.do/",
        "GET",
        undefined,
        {
          Accept: "text/html,application/xhtml+xml",
          "Discourse-Background": "true",
        },
        { silentDiag: true }
      );
      if (
        res.status >= 200 &&
        res.status < 300 &&
        !res.isChallenge &&
        !res.isUnauthenticated &&
        res.body
      ) {
        const parsed = parseEnabledReactionsFromPreloadedHtml(res.body);
        if (parsed && parsed.length > 0) {
          cachedEnabledReactions = parsed;
          nextEnabledReactionsRetryAt = 0;
          return [...parsed];
        }
      }
      nextEnabledReactionsRetryAt = Date.now() + 120_000;
    } catch {
      nextEnabledReactionsRetryAt = Date.now() + 120_000;
    } finally {
      inflightEnabledReactions = null;
    }
    return getEnabledReactionsSync();
  })();

  inflightEnabledReactions = run;
  return run;
}

const DEFAULT_SITE_CUSTOM_EMOJIS: CustomEmojiItem[] = [
  {
    name: "tieba_087",
    url: "https://linux.do/uploads/default/original/3X/2/e/2e092708f7b0a5e8f8a4b2520e3f452d62a3ef59.png",
    group: "社区常用",
  },
];

let nextEmojiRetryAt = 0;
let cachedSiteCustomEmojis: CustomEmojiItem[] | null = null;
let inflightSiteCustomEmojis: Promise<CustomEmojiItem[]> | null = null;

function normalizeEmojiUrl(rawUrl: string): string {
  const u = (rawUrl || "").trim();
  if (!u) return "";
  if (u.startsWith("https://") || u.startsWith("http://")) return u;
  if (u.startsWith("//")) return `https:${u}`;
  if (u.startsWith("/")) return `https://linux.do${u}`;
  return `https://linux.do/${u}`;
}

export async function fetchSiteCustomEmojis(forceRefresh = false): Promise<CustomEmojiItem[]> {
  if (!forceRefresh && cachedSiteCustomEmojis && cachedSiteCustomEmojis.length > 0) {
    return cachedSiteCustomEmojis;
  }
  if (!forceRefresh && Date.now() < nextEmojiRetryAt) return DEFAULT_SITE_CUSTOM_EMOJIS;
  if (inflightSiteCustomEmojis) {
    return inflightSiteCustomEmojis;
  }

  const run = (async (): Promise<CustomEmojiItem[]> => {
    try {
      const data = await getJsonOrThrow("https://linux.do/emojis.json", true);
      const out: CustomEmojiItem[] = [];
      const seen = new Set<string>();

      const pushEntry = (raw: any, groupName: string) => {
        const name = String(raw?.name || "").trim().replace(/^:|:$/g, "");
        const url = normalizeEmojiUrl(String(raw?.url || ""));
        if (!name || !url) return;
        const lower = name.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        out.push({
          name,
          url,
          group: siteEmojiGroup(name, String(raw?.group || groupName)),
        });
      };

      if (Array.isArray(data)) {
        for (const item of data) pushEntry(item, "社区自定义");
      } else if (data && typeof data === "object") {
        for (const [groupKey, list] of Object.entries(data)) {
          if (Array.isArray(list)) {
            for (const item of list) {
              pushEntry(item, groupKey);
            }
          }
        }
      }

      if (out.length) {
        nextEmojiRetryAt = 0;
        cachedSiteCustomEmojis = out;
        registerCustomSiteEmojis(out);
        return out;
      }
      nextEmojiRetryAt = Date.now() + 60_000;
    } catch (error) {
      nextEmojiRetryAt = Date.now() + Math.max(60_000, error instanceof SiteError ? error.retryAfterMs : 0);
    } finally {
      inflightSiteCustomEmojis = null;
    }
    if (cachedSiteCustomEmojis) return cachedSiteCustomEmojis;
    registerCustomSiteEmojis(DEFAULT_SITE_CUSTOM_EMOJIS);
    return DEFAULT_SITE_CUSTOM_EMOJIS;
  })();

  inflightSiteCustomEmojis = run;
  return run;
}

export async function fetchUserFollowList(
  username: string,
  followers = false,
  viewerUsername?: string | null
): Promise<FollowUserEntry[]> {
  const kind = followers ? "followers" : "following";
  const [data, viewerFollowingRaw] = await Promise.all([
    getJsonOrThrow(`https://linux.do/u/${encodeURIComponent(username)}/follow/${kind}.json`),
    followers && (viewerUsername || username)
      ? getJsonOrThrow(
          `https://linux.do/u/${encodeURIComponent(viewerUsername || username)}/follow/following.json`
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  const followingSet = new Set<string>();
  if (viewerFollowingRaw) {
    const fArr: any[] = Array.isArray(viewerFollowingRaw)
      ? viewerFollowingRaw
      : viewerFollowingRaw?.users ?? viewerFollowingRaw?.following ?? viewerFollowingRaw?.follow ?? [];
    for (const f of fArr) {
      const u = String(f?.username || "").trim().toLowerCase();
      if (u) followingSet.add(u);
    }
  }

  const arr: any[] = Array.isArray(data)
    ? data
    : data?.users ?? data?.[kind] ?? data?.follow ?? [];
  return arr
    .map((u: any): FollowUserEntry | null => {
      const uname = String(u?.username || "").trim();
      if (!uname) return null;
      const lower = uname.toLowerCase();
      const crossCheckedFollowing = followers
        ? viewerFollowingRaw !== null
          ? followingSet.has(lower)
          : Boolean(u?.is_followed ?? u?.following)
        : true;
      return {
        username: uname,
        displayName: String(u?.name || uname),
        avatarTemplate: String(u?.avatar_template || ""),
        animatedAvatar: u?.animated_avatar ? String(u.animated_avatar) : null,
        bio: u?.bio_excerpt ? stripHtmlTags(String(u.bio_excerpt)) : undefined,
        trustLevel: u?.trust_level != null ? Number(u.trust_level) : undefined,
        title: u?.title ? String(u.title).trim() : undefined,
        isFollowing: crossCheckedFollowing,
      };
    })
    .filter((x): x is FollowUserEntry => Boolean(x));
}

export async function fetchUserBookmarksPage(
  username: string,
  page = 0
): Promise<{ bookmarks: any[]; hasMore: boolean }> {
  const qs = page > 0 ? `?page=${page}` : "";
  const data = await getJsonOrThrow(
    `https://linux.do/u/${encodeURIComponent(username)}/bookmarks.json${qs}`
  );
  const bookmarks: any[] = data?.user_bookmark_list?.bookmarks ?? [];
  const moreUrl = String(data?.user_bookmark_list?.more_bookmarks_url || "").trim();
  return {
    bookmarks,
    hasMore: Boolean(moreUrl) && bookmarks.length > 0,
  };
}

export async function fetchUserBookmarks(username: string): Promise<any[]> {
  const res = await fetchUserBookmarksPage(username, 0);
  return res.bookmarks;
}

export async function fetchBadgeDetailById(badgeId: number): Promise<GrantedBadge | null> {
  if (!badgeId || badgeId <= 0) return null;
  const data = await getJsonOrThrow(`https://linux.do/badges/${badgeId}.json`);
  const raw = data?.badge || data?.badges?.[0] || data;
  return parseGrantedBadgeObj(raw, badgeId);
}

export async function fetchUserActions(username: string, filter = "1,4,5", offset = 0): Promise<any[]> {
  const filterQs = filter ? `&filter=${encodeURIComponent(filter)}` : "";
  const data = await getJsonOrThrow(
    `https://linux.do/user_actions.json?offset=${Math.max(0, offset)}&username=${encodeURIComponent(username)}${filterQs}`
  );
  return data?.user_actions ?? [];
}

export async function fetchPendingPosts(username: string): Promise<PendingPostItem[]> {
  const cleanUser = username.trim();
  if (!cleanUser) return [];
  const data = await getJsonOrThrow(
    `https://linux.do/posts/${encodeURIComponent(cleanUser)}/pending.json`
  );
  const rows: any[] = Array.isArray(data?.pending_posts) ? data.pending_posts : [];
  return rows
    .filter((row) => row && typeof row === "object")
    .map((row) => ({
      id: Number(row.id || 0),
      title: String(row.title || "").trim(),
      rawText: String(row.raw_text || "").trim(),
      categoryId: row.category_id != null && Number(row.category_id) > 0 ? Number(row.category_id) : null,
      topicId: row.topic_id != null && Number(row.topic_id) > 0 ? Number(row.topic_id) : null,
      topicUrl: row.topic_url ? String(row.topic_url) : null,
      username: String(row.username || cleanUser),
      createdAt: String(row.created_at || ""),
    }))
    .filter((item) => item.id > 0 || item.title.length > 0 || item.rawText.length > 0);
}

export async function fetchUserBadges(username: string, background = false): Promise<any[]> {
  const data = await getJsonOrThrow(
    `https://linux.do/user-badges/${encodeURIComponent(username)}.json?grouped=true`,
    background, undefined, background ? username : undefined
  );
  readBadgeDefinitionsAny(data?.badges);
  const badgeDefs = new Map<number, any>();
  for (const b of data?.badges ?? []) {
    badgeDefs.set(Number(b.id), b);
  }
  const userBadges: any[] = data?.user_badges ?? [];
  if (userBadges.length > 0 && badgeDefs.size > 0) {
    const seen = new Set<number>();
    const merged: any[] = [];
    for (const ub of userBadges) {
      const def = badgeDefs.get(Number(ub.badge_id));
      if (def && !seen.has(Number(def.id))) {
        seen.add(Number(def.id));
        merged.push({
          ...def,
          granted_at: ub.granted_at,
          count: ub.count || 1,
          user_badge_id: ub.id,
        });
      }
    }
    if (merged.length > 0) return merged;
  }
  return data?.badges ?? userBadges;
}

export async function fetchSiteBadges(): Promise<any[]> {
  const data = await getJsonOrThrow("https://linux.do/badges.json");
  readBadgeDefinitionsAny(data?.badges);
  return data?.badges ?? [];
}

export async function fetchUserAccountPreferences(
  username: string
): Promise<UserAccountPreferencesSnapshot> {
  const encoded = encodeURIComponent(username);
  const userRoot = await getJsonOrThrow(`https://linux.do/u/${encoded}.json`, false, undefined, username);
  const u = userRoot?.user;
  if (u?.username?.toLowerCase() !== username.toLowerCase()) throw new SiteError("当前账号资料不可用");
  const uOpt = u.user_option || {};
  const badgeTitles = parseUserBadgesFromPayload(userRoot)
    .filter(b => b.allowTitle)
    .map(b => b.name.trim())
    .filter(Boolean);
  const groupTitles = (u.groups ?? [])
    .map((g: any) => String(g?.title || "").trim())
    .filter(Boolean);
  const currentTitle = String(u.title || "").trim();
  const availableTitles = Array.from(
    new Set([...badgeTitles, ...groupTitles, ...(currentTitle ? [currentTitle] : [])])
  );

  const activeDeviceCount = Array.isArray(u.user_auth_tokens)
    ? u.user_auth_tokens.length
    : null;
  const associatedAccounts: string[] = Array.isArray(u.associated_accounts)
    ? u.associated_accounts
        .map((acc: any) => {
          const name = String(acc?.name || "").trim();
          const desc = String(acc?.description || "").trim();
          if (!name) return "";
          return desc ? `${name} (${desc})` : name;
        })
        .filter(Boolean)
    : [];

  return {
    username: String(u.username || username),
    options: optionValues(uOpt),
    canEditBio: typeof u.bio_raw === "string",
    displayName: String(u.name || ""),
    email: String(u.email || ""),
    bioRaw: String(u.bio_raw || ""),
    title: currentTitle,
    location: String(u.location || ""),
    website: String(u.website || ""),
    trustLevel: Number(u.trust_level ?? 1),
    createdAtText: String(u.created_at || "").slice(0, 10),
    twoFactorEnabled:
      typeof u.second_factor_enabled === "boolean" ? u.second_factor_enabled : null,
    hideProfileAndPresence: Boolean(uOpt.hide_profile_and_presence),
    allowPrivateMessages: uOpt.allow_private_messages !== false,
    activeDeviceCount,
    associatedAccounts,
    availableTitles,
  };
}

export async function updateUserProfileInfo(
  username: string,
  params: {
    displayName?: string;
    bioRaw?: string;
    title?: string;
    location?: string;
    website?: string;
    hidePresence?: boolean;
    allowPrivateMessages?: boolean;
    options?: Options;
  }
): Promise<void> {
  const form: Record<string, string> = {};
  for (const [key, value] of Object.entries(optionValues(params.options))) form[key] = String(value);
  if (params.displayName !== undefined) form.name = params.displayName.trim();
  if (params.bioRaw !== undefined) form.bio_raw = params.bioRaw;
  if (params.title !== undefined) form.title = params.title.trim();
  if (params.location !== undefined) form.location = params.location.trim();
  if (params.website !== undefined) form.website = params.website.trim();
  if (params.hidePresence !== undefined) {
    form.hide_profile_and_presence = String(params.hidePresence);
  }
  if (params.allowPrivateMessages !== undefined) {
    form.allow_private_messages = String(params.allowPrivateMessages);
  }
  await mutateJsonOrThrow(`https://linux.do/u/${encodeURIComponent(username)}.json`, "PUT", form);
}

/* ==================== 6b. Connect 保级与成长原生解析引擎 (1:1 对齐 ConnectStatsParser) ==================== */

function parseCssCustomPropInt(styleAttr: string | null | undefined, varName: string): number {
  if (!styleAttr) return 0;
  const m = styleAttr.match(new RegExp(`${varName}\\s*:\\s*([0-9.]+)`));
  return m ? Math.round(Number(m[1]) || 0) : 0;
}

function parseFirstIntInText(raw: string | null | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,，]/g, "").trim();
  const m = cleaned.match(/-?\d+/);
  return m ? Number(m[0]) || 0 : 0;
}

export interface ConnectBaselineSummary {
  trustLevel: number;
  daysVisited: number;
  topicsEntered: number;
  postsReadCount: number;
  postCount: number;
  likesGiven: number;
  likesReceived: number;
  timeReadSeconds: number;
}

const CONNECT_REPORT_CACHE_KEY = "lindo_connect_report_cache_v1";
function normalizeConnectUsernameKey(username?: string | null): string {
  return (username || "").trim().replace(/^@/, "").toLowerCase();
}

export function getCachedConnectReport(username?: string | null): ConnectTrustLevelReport | null {
  const key = normalizeConnectUsernameKey(username);
  if (!key || typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(CONNECT_REPORT_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ConnectTrustLevelReport>;
    const hit = map?.[key];
    if (hit && hit.isLiveConnectData && Array.isArray(hit.metrics) && hit.metrics.length > 0) {
      return hit;
    }
  } catch {
    // ignore corrupted cache
  }
  return null;
}

export function saveCachedConnectReport(
  username: string | undefined | null,
  report: ConnectTrustLevelReport
): void {
  const key = normalizeConnectUsernameKey(username);
  if (!key || !report.isLiveConnectData || !report.metrics?.length || typeof localStorage === "undefined") {
    return;
  }
  try {
    const raw = localStorage.getItem(CONNECT_REPORT_CACHE_KEY);
    const map: Record<string, ConnectTrustLevelReport> = raw ? JSON.parse(raw) || {} : {};
    map[key] = report;
    localStorage.setItem(CONNECT_REPORT_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearCachedConnectReport(username?: string | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (!username) {
      localStorage.removeItem(CONNECT_REPORT_CACHE_KEY);
      return;
    }
    const key = normalizeConnectUsernameKey(username);
    const raw = localStorage.getItem(CONNECT_REPORT_CACHE_KEY);
    if (!raw) return;
    const map: Record<string, ConnectTrustLevelReport> = JSON.parse(raw) || {};
    if (key in map) {
      delete map[key];
      localStorage.setItem(CONNECT_REPORT_CACHE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function parseConnectHtml(
  htmlContent: string,
  fallbackUsername?: string,
  fallbackSummary?: ConnectBaselineSummary
): ConnectTrustLevelReport | null {
  if (
    !htmlContent ||
    (!htmlContent.includes("tl3-ring") &&
      !htmlContent.includes("tl3-bar-item") &&
      !htmlContent.includes("empty-state") &&
      !htmlContent.includes("card-title") &&
      !/<table/i.test(htmlContent))
  ) {
    return null;
  }

  const doc = new DOMParser().parseFromString(htmlContent, "text/html");
  const titleEl = doc.querySelector("h2.card-title, .card-title");
  let title = (titleEl?.textContent || "").trim();
  if (!title) {
    const headingMatch = Array.from(doc.querySelectorAll("h1, h2, h3")).find((h) =>
      /信任(?:等级|级别)/.test(h.textContent || "")
    );
    title = (headingMatch?.textContent || "").trim() || "信任级别 3 的要求";
  }

  const subEl = doc.querySelector(".card-subtitle");
  const rawSubtitle = (subEl?.textContent || "").trim() || "过去 100 天内的数据";
  const cleanUser = (fallbackUsername || "").trim().replace(/^@/, "");
  const subtitle =
    cleanUser && !rawSubtitle.includes("@")
      ? `@${cleanUser} · ${rawSubtitle}`
      : rawSubtitle;
  const periodMatch = rawSubtitle.match(/(\d+)\s*(?:天|days)/i);
  const periodDays = periodMatch ? Number(periodMatch[1]) || 100 : 100;

  const badgeEl = doc.querySelector("span[class*='badge'], .badge");
  const badgeClasses = badgeEl?.getAttribute("class") || "";
  const badgeText =
    (badgeEl?.textContent || "").trim() ||
    (htmlContent.includes("符合信任") || htmlContent.includes("已达到")
      ? "已达到"
      : "Connect 实时数据");

  const metrics: ConnectMetricItem[] = [];
  const makeItem = (
    label: string,
    cur: number,
    target: number,
    dispCur: string,
    dispTarget: string,
    isMet: boolean,
    kind: ConnectMetricItem["kind"]
  ): ConnectMetricItem => ({
    label,
    currentValue: cur,
    targetValue: target,
    displayCurrent: dispCur,
    displayTarget: dispTarget,
    isMet,
    progress: target > 0 ? Math.max(0, Math.min(1, cur / target)) : isMet ? 1 : 0,
    kind,
  });

  // 1. 环形指标 (.tl3-ring)
  doc.querySelectorAll(".tl3-ring").forEach((ring) => {
    const label = (ring.querySelector(".tl3-ring-label")?.textContent || "").trim();
    const circle = ring.querySelector(".tl3-ring-circle");
    const style = circle?.getAttribute("style") || "";
    const curText = (ring.querySelector(".tl3-ring-current")?.textContent || "").trim();
    const cssVal = parseCssCustomPropInt(style, "--val");
    const cur = curText ? parseFirstIntInText(curText) : cssVal;
    const max = Math.max(1, parseCssCustomPropInt(style, "--max"));
    const isMet = Boolean(circle?.classList.contains("met")) || cur >= max;
    if (label) {
      metrics.push(makeItem(label, cur, max, String(cur), String(max), isMet, "ring"));
    }
  });

  // 2. 条形指标 (.tl3-bar-item)
  doc.querySelectorAll(".tl3-bar-item").forEach((bar) => {
    const label = (bar.querySelector(".tl3-bar-label")?.textContent || "").trim();
    const nums = (bar.querySelector(".tl3-bar-nums")?.textContent || "").trim();
    const fill = bar.querySelector(".tl3-bar-fill");
    const style = fill?.getAttribute("style") || "";
    const cssVal = parseCssCustomPropInt(style, "--val");
    const cssMax = Math.max(1, parseCssCustomPropInt(style, "--max"));
    const parsedNum = parseFirstIntInText(nums);
    const cur = parsedNum > 0 ? parsedNum : cssVal;
    const isMet = Boolean(fill?.classList.contains("met")) || cur >= cssMax;
    if (label) {
      metrics.push(makeItem(label, cur, cssMax, String(cur), String(cssMax), isMet, "bar"));
    }
  });

  // 3. 举报/违规上限配额 (.tl3-quota-card)
  doc.querySelectorAll(".tl3-quota-card").forEach((card) => {
    const label = (card.querySelector(".tl3-quota-label")?.textContent || "").trim();
    const nums = (card.querySelector(".tl3-quota-nums")?.textContent || "").trim();
    const m = nums.match(/(\d+)\s*\/\s*(\d+)/);
    if (label && m) {
      const cur = Number(m[1]) || 0;
      const limit = Number(m[2]) || 0;
      metrics.push({
        label,
        currentValue: cur,
        targetValue: limit,
        displayCurrent: String(cur),
        displayTarget: String(limit),
        isMet: cur <= limit,
        progress: limit > 0 ? Math.max(0, Math.min(1, cur / limit)) : 0,
        kind: "quota",
      });
    }
  });

  // 4. 合规记录状态卡片（优先 `.tl3-veto-item` 正反面卡片，兜底 `.tl3-status-card` · 过去 6 个月）
  doc.querySelectorAll(".tl3-veto-item").forEach((vetoEl) => {
    const isMet = !vetoEl.classList.contains("unmet");
    const face =
      (isMet ? vetoEl.querySelector(".tl3-veto-front") : vetoEl.querySelector(".tl3-veto-back")) ||
      vetoEl.querySelector(".tl3-veto-front") ||
      vetoEl;
    const rawLabel = (face?.querySelector(".tl3-veto-label")?.textContent || "").trim();
    const normalizedLabel = rawLabel.includes("禁言")
      ? "被禁言"
      : rawLabel.includes("封禁")
        ? "被封禁"
        : rawLabel;
    if (!normalizedLabel || metrics.some((m) => m.label === normalizedLabel)) return;
    const sub = (face?.querySelector(".tl3-veto-desc")?.textContent || "").trim() || "过去 6 个月";
    const valStr = (face?.querySelector(".tl3-veto-value")?.textContent || "").trim();
    const count = parseFirstIntInText(valStr);
    metrics.push({
      label: normalizedLabel,
      currentValue: count,
      targetValue: 0,
      displayCurrent: valStr || String(count),
      displayTarget: "0",
      isMet: isMet && count === 0,
      progress: isMet && count === 0 ? 1 : 0,
      kind: "status",
      sublabel: sub,
    });
  });

  const parsePenaltyStatusCard = (targetLabel: "被禁言" | "被封禁") => {
    if (metrics.some((m) => m.label === targetLabel)) return true;
    const candidates = Array.from(doc.querySelectorAll("div, span, strong, p, td")).filter(
      (el) => el.children.length === 0 && (el.textContent || "").trim() === targetLabel
    );
    for (const leaf of candidates) {
      let curEl: HTMLElement | null = leaf.parentElement;
      for (let depth = 0; depth < 4 && curEl; depth += 1) {
        const rawText = (curEl.textContent || "").replace(/\s+/g, " ").trim();
        if (rawText.length > 80) break;
        const periodSubMatch = rawText.match(/(?:过去|近)\s*\d+\s*个?(?:月|天)/);
        const stripped = rawText
          .replace(targetLabel, " ")
          .replace(/(?:过去|近)\s*\d+\s*个?(?:月|天)/g, " ")
          .trim();
        const numMatches = stripped.match(/\b\d+\b/g);
        if (numMatches && numMatches.length > 0) {
          const count = Number(numMatches[numMatches.length - 1]) || 0;
          const cls = (curEl.getAttribute("class") || "").toLowerCase();
          const explicitlyBad =
            cls.includes("unmet") || cls.includes("danger") || cls.includes("fail");
          metrics.push({
            label: targetLabel,
            currentValue: count,
            targetValue: 0,
            displayCurrent: String(count),
            displayTarget: "0",
            isMet: !explicitlyBad && count === 0,
            progress: count === 0 ? 1 : 0,
            kind: "status",
            sublabel: periodSubMatch ? periodSubMatch[0] : "过去 6 个月",
          });
          return true;
        }
        curEl = curEl.parentElement;
      }
    }
    return false;
  };
  const foundSilence = parsePenaltyStatusCard("被禁言");
  const foundBan = parsePenaltyStatusCard("被封禁");

  // 5. 经典表格布局兜底 (<table><tr><td>)
  if (metrics.length === 0) {
    doc.querySelectorAll("tr").forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      if (tds.length >= 3) {
        const rawLabel = (tds[0].textContent || "").trim();
        const rawCur = (tds[1].textContent || "").trim();
        const rawTarget = (tds[2].textContent || "").trim();
        const curVal = parseFirstIntInText(rawCur);
        const targetVal = parseFirstIntInText(rawTarget);
        if (rawLabel && !rawLabel.includes("项目")) {
          if (rawLabel.includes("禁言") || rawLabel.includes("封禁")) {
            metrics.push({
              label: rawLabel.includes("禁言") ? "被禁言" : "被封禁",
              currentValue: curVal,
              targetValue: 0,
              displayCurrent: String(curVal),
              displayTarget: "0",
              isMet: curVal === 0,
              progress: curVal === 0 ? 1 : 0,
              kind: "status",
              sublabel: "过去 6 个月",
            });
          } else if (targetVal > 0) {
            const td1Html = tds[1].outerHTML.toLowerCase();
            const trHtml = tr.outerHTML.toLowerCase();
            const isUnmet = td1Html.includes("red") || trHtml.includes("unmet");
            const isMet = td1Html.includes("green") ? true : isUnmet ? false : curVal >= targetVal;
            metrics.push(
              makeItem(
                rawLabel,
                curVal,
                targetVal,
                rawCur || String(curVal),
                rawTarget || String(targetVal),
                isMet,
                "bar"
              )
            );
          }
        }
      }
    });
  }

  // 6. 解析已登录低等级用户 `div.card.empty-state`（Lv.0 / Lv.1 尚未进入 TL3 周期表），生成真实晋升进度条
  if (metrics.length === 0) {
    const emptyCard = doc.querySelector("div.card.empty-state, .empty-state");
    const hasLoginTrigger = Boolean(
      doc.querySelector(
        'a[href*="/login"], a[href*="/oauth"], a[href*="/auth"], a[href*="/oidc"], form[action*="/login"]'
      )
    );
    if (emptyCard && !hasLoginTrigger) {
      const paragraphs = Array.from(emptyCard.querySelectorAll("p"))
        .map((p) => (p.textContent || "").trim())
        .filter(Boolean);
      const allEmptyText = [title, ...paragraphs].join(" ");
      const lvlMatch =
        allEmptyText.match(/当前\s*(\d+)\s*级/) ||
        allEmptyText.match(/当前信任(?:等级|级别)[:：]?\s*(\d+)/) ||
        allEmptyText.match(/(\d+)\s*级用户/);
      const parsedLevel = lvlMatch ? Number(lvlMatch[1]) : fallbackSummary?.trustLevel;
      if (parsedLevel === 0 || parsedLevel === 1) {
        const readMinutes = Math.floor((fallbackSummary?.timeReadSeconds ?? 0) / 60);
        const mkReq = (label: string, cur: number, target: number, suffix = ""): ConnectMetricItem =>
          makeItem(label, cur, target, `${cur}${suffix}`, `${target}${suffix}`, cur >= target, "bar");
        const reqMetrics =
          parsedLevel === 0
            ? [
                mkReq("浏览话题", fallbackSummary?.topicsEntered ?? 0, 5),
                mkReq("已读帖子", fallbackSummary?.postsReadCount ?? 0, 30),
                mkReq("阅读时间", readMinutes, 10, " 分钟"),
              ]
            : [
                mkReq("访问天数", fallbackSummary?.daysVisited ?? 0, 15, " 天"),
                mkReq("送出赞", fallbackSummary?.likesGiven ?? 0, 1),
                mkReq("获赞", fallbackSummary?.likesReceived ?? 0, 1),
                mkReq("发表回复", fallbackSummary?.postCount ?? 0, 3),
                mkReq("浏览话题", fallbackSummary?.topicsEntered ?? 0, 20),
                mkReq("已读帖子", fallbackSummary?.postsReadCount ?? 0, 100),
                mkReq("阅读时间", readMinutes, 60, " 分钟"),
              ];
        const rawSub = paragraphs[0] || `当前 ${parsedLevel} 级，达到 2 级后解锁 100 天保级详情面板`;
        const subWithUser =
          cleanUser && !rawSub.includes("@") ? `@${cleanUser} · ${rawSub}` : rawSub;
        const footer = paragraphs.slice(1).join(" ") || undefined;
        return {
          title,
          subtitle: subWithUser,
          statusBadgeText: `Lv.${parsedLevel} → Lv.${parsedLevel + 1} 晋升进度`,
          isQualified: Boolean(fallbackSummary) && reqMetrics.every((m) => m.isMet),
          timePeriodDays: 100,
          metrics: reqMetrics,
          isLiveConnectData: true,
          footerSummary: footer,
        };
      }
    }
  }

  if (metrics.length === 0) return null;

  const lowerBadge = `${badgeClasses} ${badgeText}`.toLowerCase();
  const explicitlyUnqualified =
    lowerBadge.includes("不符合") ||
    lowerBadge.includes("未达") ||
    lowerBadge.includes("danger") ||
    lowerBadge.includes("unmet") ||
    lowerBadge.includes("fail");
  const explicitlyQualified =
    !explicitlyUnqualified &&
    (lowerBadge.includes("符合") ||
      lowerBadge.includes("已达") ||
      lowerBadge.includes("success") ||
      lowerBadge.includes("met"));

  const isQualified = explicitlyQualified
    ? true
    : explicitlyUnqualified
      ? false
      : metrics.every((m) => m.isMet);

  // 若为现代 TL3 卡片布局但部分精简片段未包含禁言/封禁节点且整体已达标，补齐标准 0 次状态卡保持与 Web 端一致
  const hasTl3ModernLayout = metrics.some((m) => m.kind === "ring" || m.kind === "quota");
  if (hasTl3ModernLayout && isQualified) {
    if (!foundSilence && !metrics.some((m) => m.label === "被禁言")) {
      metrics.push({
        label: "被禁言",
        currentValue: 0,
        targetValue: 0,
        displayCurrent: "0",
        displayTarget: "0",
        isMet: true,
        progress: 1,
        kind: "status",
        sublabel: "过去 6 个月",
      });
    }
    if (!foundBan && !metrics.some((m) => m.label === "被封禁")) {
      metrics.push({
        label: "被封禁",
        currentValue: 0,
        targetValue: 0,
        displayCurrent: "0",
        displayTarget: "0",
        isMet: true,
        progress: 1,
        kind: "status",
        sublabel: "过去 6 个月",
      });
    }
  }

  let footerSummary: string | undefined;
  const bodyText = (doc.body?.textContent || "").replace(/\s+/g, " ");
  const summaryMatch = bodyText.match(
    /((?:已达到|尚未达到|未达到|符合|不符合)[^。！!\n]*信任(?:级别|等级)\s*\d+[^。！!\n]*[。！!]?)/
  );
  if (summaryMatch) {
    footerSummary = summaryMatch[1].trim();
  } else if (hasTl3ModernLayout) {
    footerSummary = isQualified
      ? "已达到信任级别 3 要求，请保持。"
      : "尚未达到信任级别 3 要求，请继续保持活跃。";
  }

  return {
    title,
    subtitle,
    statusBadgeText: badgeText,
    isQualified,
    timePeriodDays: periodDays,
    metrics,
    isLiveConnectData: true,
    footerSummary,
  };
}

function stripHtmlTags(s: string): string {
  return stripHtmlEntities(s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
}

function stripHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&hellip;/g, "…")
    .replace(/&nbsp;/g, " ");
}

/* ==================== 7. 浏览历史（服务端 /read.json + 本地富元数据缓存）与客户端静默更新 ==================== */

const LOCAL_HISTORY_STORAGE_KEY = "lindo.reading_history.v1";

export function getLocalTopicHistory(): LocalHistoryItem[] {
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x: any) =>
        x &&
        Number(x.topicId) > 0 &&
        typeof x.title === "string" &&
        x.title.trim() &&
        !/^话题\s*#\d+$/.test(x.title.trim())
    );
  } catch {
    return [];
  }
}

export function recordLocalTopicVisit(item: {
  topicId: number;
  title: string;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
  authorUsername?: string;
  authorName?: string;
  authorAvatar?: string;
  replyCount?: number;
  views?: number;
}): void {
  const cleanTitle = (item.title || "").trim();
  if (!item.topicId || !cleanTitle || /^话题\s*#\d+$/.test(cleanTitle)) return;
  try {
    const prev = getLocalTopicHistory();
    const existing = prev.find((x) => x.topicId === item.topicId);
    const entry: LocalHistoryItem = {
      topicId: item.topicId,
      title: cleanTitle,
      categoryId: item.categoryId ?? existing?.categoryId,
      categoryName: item.categoryName || existing?.categoryName,
      categoryColorHex: item.categoryColorHex || existing?.categoryColorHex,
      authorUsername:
        item.authorUsername && item.authorUsername !== "linuxdo"
          ? item.authorUsername
          : existing?.authorUsername || "linuxdo",
      authorName: item.authorName || existing?.authorName,
      authorAvatar: item.authorAvatar || existing?.authorAvatar || "",
      replyCount: item.replyCount ?? existing?.replyCount ?? 0,
      views: item.views ?? existing?.views ?? 0,
      visitedAt: new Date().toISOString(),
    };
    const next = [entry, ...prev.filter((x) => x.topicId !== item.topicId)].slice(0, 120);
    localStorage.setItem(LOCAL_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function clearLocalTopicHistory(): void {
  clearTopicPositions();
  try {
    localStorage.removeItem(LOCAL_HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export async function fetchReadHistoryTopics(
  page = 0
): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  const url =
    page > 0 ? `https://linux.do/read.json?page=${page}` : "https://linux.do/read.json";
  const data = await getJsonOrThrow(url);
  const usersMap = new Map<number, any>();
  for (const u of data?.users ?? []) {
    usersMap.set(Number(u.id), u);
  }
  const rawTopics: any[] = data?.topic_list?.topics ?? [];
  const topics = rawTopics.map((t) => mapTopicListEntry(t, usersMap));
  const moreUrl = data?.topic_list?.more_topics_url;
  return {
    topics,
    hasMore: Boolean(moreUrl) && topics.length >= 20,
  };
}

export async function checkAppUpdateInRust(): Promise<DesktopUpdateInfo> {
  return invoke<DesktopUpdateInfo>("check_app_update");
}

export async function checkBetaAppUpdateInRust(): Promise<DesktopUpdateInfo> {
  return invoke<DesktopUpdateInfo>("check_beta_app_update");
}

export async function downloadAndInstallUpdateInRust(
  info: DesktopUpdateInfo,
  channel: "stable" | "beta" = "stable"
): Promise<string> {
  return invoke<string>(
    "download_and_install_update",
    channel === "beta"
      ? { expectedVersion: info.latestVersion, channel: "beta" }
      : { expectedVersion: info.latestVersion }
  );
}

export async function requestUserArchive(): Promise<void> {
  const res = await siteRequest("https://linux.do/export_csv/export_entity.json", "POST", {
    entity: "user_archive",
  });
  if (res.isChallenge) {
    throw new SiteError("需要完成站点安全验证", { isVerification: true, status: res.status });
  }
  if (res.isUnauthenticated) {
    throw new SiteError("登录状态已过期，请重新登录", { isAuthRequired: true, status: res.status });
  }
  let parsed: any = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : null;
  } catch {}
  const errs = Array.isArray(parsed?.errors)
    ? parsed.errors.filter(Boolean).join("；")
    : typeof parsed?.errors === "string"
      ? parsed.errors
      : typeof parsed?.error === "string"
        ? parsed.error
        : "";
  if (errs) {
    throw new SiteError(errs, { status: res.status });
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError(`导出申请未成功 (HTTP ${res.status})`, { status: res.status });
  }
}

/**
 * Surgical window drag handler ONLY for narrow top header strips (`<=52px`).
 * Never uses `-webkit-app-region: drag` and only initiates native window drag after `>= 5px` intentional pointer movement,
 * so screenshot overlays (`⌘⇧4` / Snipaste / Shottr / WeChat / Feishu) and clicks/drags across the app are NEVER interrupted!
 */
export function handleTitlebarMouseDown(e: React.MouseEvent): void {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest(
      "button, a, input, textarea, select, [role='button'], .lindo-no-drag, .lindo-selectable, .lindo-cooked"
    )
  ) {
    return;
  }
  if (e.detail === 2) {
    getCurrentWindow().toggleMaximize().catch(() => {});
    return;
  }
  const startX = e.screenX;
  const startY = e.screenY;
  let started = false;

  const cleanup = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("mouseup", cleanup, true);
    window.removeEventListener("blur", cleanup, true);
  };

  const onMove = (ev: MouseEvent) => {
    if (started) return;
    if ((ev.buttons & 1) === 0) {
      cleanup();
      return;
    }
    const dx = ev.screenX - startX;
    const dy = ev.screenY - startY;
    if (dx * dx + dy * dy >= 25) {
      started = true;
      cleanup();
      getCurrentWindow().startDragging().catch(() => {});
    }
  };

  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", cleanup, true);
  window.addEventListener("blur", cleanup, true);
}
