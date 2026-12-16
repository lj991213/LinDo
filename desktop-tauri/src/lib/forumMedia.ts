import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { resolveForumAssetUrl } from "./palette";
import {
  diagLog,
  normalizeApiPathForDiag,
  registerDiagMemoryCollector,
} from "./diagnostics";

export const TRANSPARENT_1PX_GIF =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

interface ForumMediaPayload {
  status: number;
  contentType: string;
  dataBase64: string;
}

const MAX_BLOB_CACHE_ENTRIES = 160;
export const MAX_BLOB_CACHE_TOTAL_BYTES = 56 * 1024 * 1024;
const blobUrlCache = new Map<string, { url: string; bytes: number }>();
let blobCacheTotalBytes = 0;
const inFlightFetches = new Map<string, Promise<string | null>>();
let mediaGeneration = 0;
const loggedMediaFailures = new Set<string>();
const loggedSignatureFailures = new Set<string>();

const UPLOAD_SHORT_URL_STORAGE_KEY = "lindo.upload_short_url_cache.v1";
const MAX_SHORT_URL_CACHE_ENTRIES = 300;
const SHORT_URL_PERSIST_DEBOUNCE_MS = 1500;
const uploadShortUrlCache = new Map<string, string>();
let shortUrlCacheHydrated = false;
let shortUrlPersistTimer: ReturnType<typeof setTimeout> | null = null;
let shortUrlUnloadHookInstalled = false;
type ShortUrlResolverFn = (shortUrls: string[]) => Promise<Record<string, string>>;
let registeredShortUrlResolver: ShortUrlResolverFn | null = null;

function hydrateUploadShortUrlCacheOnce(): void {
  if (shortUrlCacheHydrated) return;
  shortUrlCacheHydrated = true;
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(UPLOAD_SHORT_URL_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === "string" && k.startsWith("upload://") && typeof v === "string" && v.trim()) {
        uploadShortUrlCache.set(k, v.trim());
      }
    }
  } catch {
    // ignore storage read failures
  }
}

export function flushUploadShortUrlCachePersistence(): void {
  if (shortUrlPersistTimer !== null) {
    clearTimeout(shortUrlPersistTimer);
    shortUrlPersistTimer = null;
  }
  try {
    if (typeof localStorage === "undefined") return;
    const obj: Record<string, string> = {};
    for (const [k, v] of uploadShortUrlCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(UPLOAD_SHORT_URL_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage quota errors
  }
}

function schedulePersistUploadShortUrlCache(): void {
  if (typeof localStorage === "undefined") return;
  if (!shortUrlUnloadHookInstalled && typeof window !== "undefined") {
    shortUrlUnloadHookInstalled = true;
    const flush = () => {
      if (shortUrlPersistTimer !== null) flushUploadShortUrlCachePersistence();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
  }
  if (shortUrlPersistTimer !== null) {
    clearTimeout(shortUrlPersistTimer);
  }
  shortUrlPersistTimer = setTimeout(() => {
    flushUploadShortUrlCachePersistence();
  }, SHORT_URL_PERSIST_DEBOUNCE_MS);
}

export function registerShortUrlResolver(fn: ShortUrlResolverFn): void {
  registeredShortUrlResolver = fn;
}

export function normalizeShortUploadKey(raw: string): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("upload://")) return trimmed;
  const m = trimmed.match(/^https?:\/\/(?:www\.)?linux\.do\/uploads\/short-url\/([^/?#]+)/i);
  if (m && m[1]) return `upload://${m[1]}`;
  return null;
}

export function getCachedUploadShortUrl(shortUrlOrPath: string): string | null {
  hydrateUploadShortUrlCacheOnce();
  const key = normalizeShortUploadKey(shortUrlOrPath);
  if (!key) return null;
  const hit = uploadShortUrlCache.get(key);
  if (!hit) return null;
  uploadShortUrlCache.delete(key);
  uploadShortUrlCache.set(key, hit);
  return hit;
}

export function rememberUploadShortUrl(shortUrl: string, resolvedUrl: string): void {
  hydrateUploadShortUrlCacheOnce();
  const key = normalizeShortUploadKey(shortUrl);
  const cleanResolved = resolveForumAssetUrl(resolvedUrl);
  if (!key || !cleanResolved || cleanResolved.includes("/uploads/short-url/")) return;
  uploadShortUrlCache.delete(key);
  uploadShortUrlCache.set(key, cleanResolved);
  while (uploadShortUrlCache.size > MAX_SHORT_URL_CACHE_ENTRIES) {
    const oldest = uploadShortUrlCache.keys().next().value;
    if (!oldest) break;
    uploadShortUrlCache.delete(oldest);
  }
  schedulePersistUploadShortUrlCache();
}

export function clearUploadShortUrlCache(): void {
  if (shortUrlPersistTimer !== null) {
    clearTimeout(shortUrlPersistTimer);
    shortUrlPersistTimer = null;
  }
  uploadShortUrlCache.clear();
  shortUrlCacheHydrated = true;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(UPLOAD_SHORT_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * Returns true if the resolved URL points to `linux.do` or `*.linux.do`
 * (meaning cross-site `<img>` from `tauri://localhost` / `http://tauri.localhost`
 * would lack `SameSite=Lax` `_t` / ITP-blocked `cf_clearance` and must use same-origin bridge).
 */
export function needsSameOriginMediaBridge(url?: string | null): boolean {
  if (!url) return false;
  if (
    url.startsWith("/") ||
    url.startsWith("data:") ||
    url.startsWith("blob:") ||
    url.startsWith("https://cdn.ldstatic.com/") ||
    url.startsWith("https://avatars.discourse-cdn.com/")
  ) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === "linux.do" || host.endsWith(".linux.do");
  } catch {
    return false;
  }
}

export function getForumMediaCacheStats(): {
  entries: number;
  bytes: number;
  inFlight: number;
  shortUrlEntries: number;
  dimEntries: number;
} {
  return {
    entries: blobUrlCache.size,
    bytes: blobCacheTotalBytes,
    inFlight: inFlightFetches.size,
    shortUrlEntries: uploadShortUrlCache.size,
    dimEntries: imageNaturalDimCache.size,
  };
}

registerDiagMemoryCollector("mediaBlob", () => getForumMediaCacheStats());

export function clearForumMediaBlobCache(): number {
  mediaGeneration++;
  const count = blobUrlCache.size;
  for (const entry of blobUrlCache.values()) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // ignore
    }
  }
  blobUrlCache.clear();
  blobCacheTotalBytes = 0;
  inFlightFetches.clear();
  loggedMediaFailures.clear();
  loggedSignatureFailures.clear();
  return count;
}

export function getCachedForumMediaBlobUrl(url: string): string | null {
  const hit = blobUrlCache.get(url);
  if (!hit) return null;
  // Refresh LRU order
  blobUrlCache.delete(url);
  blobUrlCache.set(url, hit);
  return hit.url;
}

export function discardFailedBlob(source: string, failed?: string) {
  const cleanSource = resolveForumAssetUrl(source) || source;
  for (const key of new Set([source, cleanSource])) {
    if (!key) continue;
    loggedMediaFailures.delete(key);
    const hit = blobUrlCache.get(key);
    if (hit && (!failed || hit.url === failed)) {
      blobUrlCache.delete(key);
      blobCacheTotalBytes = Math.max(0, blobCacheTotalBytes - hit.bytes);
      try {
        URL.revokeObjectURL(hit.url);
      } catch {
        // ignore
      }
    }
  }
  const shortKey = normalizeShortUploadKey(source) || normalizeShortUploadKey(cleanSource);
  if (shortKey) {
    hydrateUploadShortUrlCacheOnce();
    const mapped = uploadShortUrlCache.get(shortKey);
    if (mapped && (!failed || mapped === failed)) {
      uploadShortUrlCache.delete(shortKey);
      loggedMediaFailures.delete(mapped);
      schedulePersistUploadShortUrlCache();
    }
  }
}

export function reloadDirectImageCache(rawUrl?: string | null, srcset?: string | null): void {
  if (typeof fetch !== "function") return;
  const candidates = new Set<string>();
  const addCandidate = (u?: string | null) => {
    const trimmed = (u || "").trim();
    if (!trimmed || (!trimmed.startsWith("https://") && !trimmed.startsWith("http://"))) return;
    if (needsSameOriginMediaBridge(trimmed)) return;
    candidates.add(trimmed);
  };
  addCandidate(rawUrl);
  if (srcset) {
    for (const part of srcset.split(",")) {
      const token = part.trim().split(/\s+/)[0];
      if (token) addCandidate(token);
      if (candidates.size >= 3) break;
    }
  }
  for (const target of candidates) {
    try {
      void fetch(target, { mode: "no-cors", cache: "reload", credentials: "omit" }).catch(() => {});
    } catch {
      // ignore offline or mocked environments
    }
  }
}

function putCachedForumMediaBlobUrl(url: string, blobUrl: string, byteSize = 0): void {
  const bytes = Number.isFinite(byteSize) && byteSize > 0 ? Math.round(byteSize) : 0;
  const prev = blobUrlCache.get(url);
  if (prev) {
    blobCacheTotalBytes = Math.max(0, blobCacheTotalBytes - prev.bytes);
    if (prev.url !== blobUrl) {
      try {
        URL.revokeObjectURL(prev.url);
      } catch {
        // ignore
      }
    }
    blobUrlCache.delete(url);
  }
  blobUrlCache.set(url, { url: blobUrl, bytes });
  blobCacheTotalBytes += bytes;
  while (
    blobUrlCache.size > MAX_BLOB_CACHE_ENTRIES ||
    (blobCacheTotalBytes > MAX_BLOB_CACHE_TOTAL_BYTES && blobUrlCache.size > 1)
  ) {
    const oldestKey = blobUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestEntry = blobUrlCache.get(oldestKey);
    blobUrlCache.delete(oldestKey);
    if (oldestEntry) {
      blobCacheTotalBytes = Math.max(0, blobCacheTotalBytes - oldestEntry.bytes);
      try {
        URL.revokeObjectURL(oldestEntry.url);
      } catch {
        // ignore
      }
    }
  }
}

let pendingShortUrlBatch = new Set<string>();
let pendingShortUrlBatchPromise: Promise<Record<string, string>> | null = null;

function resolveShortUrlBatched(shortKey: string): Promise<string | null> {
  const immediate = getCachedUploadShortUrl(shortKey);
  if (immediate) return Promise.resolve(immediate);
  if (!registeredShortUrlResolver) return Promise.resolve(null);

  pendingShortUrlBatch.add(shortKey);
  if (!pendingShortUrlBatchPromise) {
    const resolver = registeredShortUrlResolver;
    pendingShortUrlBatchPromise = Promise.resolve().then(async () => {
      const keys = Array.from(pendingShortUrlBatch).slice(0, 20);
      for (const k of keys) pendingShortUrlBatch.delete(k);
      pendingShortUrlBatchPromise = null;
      if (keys.length === 0) return {} as Record<string, string>;
      return resolver(keys).catch(() => ({} as Record<string, string>));
    });
  }
  return pendingShortUrlBatchPromise.then(
    (mapped) => mapped[shortKey] || getCachedUploadShortUrl(shortKey) || null
  );
}

export function fetchForumMediaBlobUrl(rawUrl: string): Promise<string | null> {
  const cleanUrl = resolveForumAssetUrl(rawUrl);
  if (!cleanUrl) return Promise.resolve(null);
  if (!needsSameOriginMediaBridge(cleanUrl)) {
    return Promise.resolve(cleanUrl);
  }
  const cached = getCachedForumMediaBlobUrl(cleanUrl);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightFetches.get(cleanUrl);
  if (existing) return existing;

  const generation = mediaGeneration;
  const task = (async () => {
    const t0 = performance.now();
    try {
      // Discourse `/uploads/short-url/<hash>` 302-redirects to cross-origin edge CDN (`cdn3.ldstatic.com`),
      // which aborts same-origin WebKit `fetch()` with `TypeError: Load failed`.
      // Resolve via official `POST /uploads/lookup-urls` first so CDN URLs load natively without CORS failure!
      const shortKey = normalizeShortUploadKey(cleanUrl);
      let fetchTargetUrl = cleanUrl;
      if (shortKey) {
        let resolvedShort = getCachedUploadShortUrl(shortKey);
        if (!resolvedShort && registeredShortUrlResolver) {
          resolvedShort = await resolveShortUrlBatched(shortKey);
        }
        if (resolvedShort && !resolvedShort.includes("/uploads/short-url/")) {
          if (!needsSameOriginMediaBridge(resolvedShort)) {
            return resolvedShort;
          }
          const resolvedBlobHit = getCachedForumMediaBlobUrl(resolvedShort);
          if (resolvedBlobHit) {
            return resolvedBlobHit;
          }
          fetchTargetUrl = resolvedShort;
        }
      }

      const payload = await invoke<ForumMediaPayload>("site_fetch_media", { url: fetchTargetUrl });
      const ms = Math.round(performance.now() - t0);
      if (
        !payload ||
        payload.status < 200 ||
        payload.status >= 300 ||
        !payload.dataBase64
      ) {
        const status = payload?.status ?? 0;
        if (loggedMediaFailures.size < 24 && !loggedMediaFailures.has(cleanUrl)) {
          loggedMediaFailures.add(cleanUrl);
          const normPath = normalizeApiPathForDiag(cleanUrl);
          const failNote = status === 413 ? "媒体体积超过桥接上限" : "媒体桥接加载失败";
          const isRoutineMissing = status === 404 || status === 410;
          diagLog(
            isRoutineMissing ? "INFO" : "WARN",
            "NETWORK",
            "MediaBridge",
            `GET ${normPath} -> HTTP ${status} (${failNote}, ${ms}ms)`,
            `path: ${normPath}\nstatus: ${status}\ncontentType: ${payload?.contentType || "unknown"}\nduration: ${ms}ms`,
            { method: "GET", path: normPath, status, durationMs: ms, note: failNote }
          );
        }
        return null;
      }
      const mime = payload.contentType || "image/png";
      const approxBytes = Math.floor((payload.dataBase64.length * 3) / 4);
      // Off-main-thread native C++ base64 decode via `fetch(data:...)` instead of synchronous JS `atob` + multi-million charCodeAt loop
      const dataResp = await fetch(`data:${mime};base64,${payload.dataBase64}`);
      const blob = await dataResp.blob();
      if (generation !== mediaGeneration) return null;
      const blobUrl = URL.createObjectURL(blob);
      putCachedForumMediaBlobUrl(cleanUrl, blobUrl, blob.size || approxBytes);
      return blobUrl;
    } catch (err: any) {
      const ms = Math.round(performance.now() - t0);
      const reason = String(err?.message || err || "媒体桥接异常");
      if (
        !reason.includes("verification in progress") &&
        loggedMediaFailures.size < 24 &&
        !loggedMediaFailures.has(cleanUrl)
      ) {
        loggedMediaFailures.add(cleanUrl);
        const normPath = normalizeApiPathForDiag(cleanUrl);
        diagLog(
          "WARN",
          "NETWORK",
          "MediaBridge",
          `GET ${normPath} 调用异常 (${ms}ms)`,
          `path: ${normPath}\nerror: ${reason}\nduration: ${ms}ms`,
          { method: "GET", path: normPath, durationMs: ms, note: reason }
        );
      }
      return null;
    } finally {
      if (generation === mediaGeneration) inFlightFetches.delete(cleanUrl);
    }
  })();

  inFlightFetches.set(cleanUrl, task);
  return task;
}

/**
 * React hook that resolves static CDN URLs synchronously on the first frame,
 * and seamlessly bridges same-origin `https://linux.do/...` assets (`/uploads/...`, GIF avatars)
 * into cached `blob:` URLs without EVER emitting a cross-site `<img>` request to `linux.do`.
 */
export function useForumImageSrc(
  rawUrl?: string | null,
  fallbackUrl: string = TRANSPARENT_1PX_GIF,
  attempt = 0,
  onFailure?: () => void
): string {
  const resolved = rawUrl ? resolveForumAssetUrl(rawUrl) : "";
  const requiresBridge = needsSameOriginMediaBridge(resolved);
  const lastAttemptRef = useRef<{ url: string; attempt: number }>({ url: resolved, attempt });

  const [bridged, setBridged] = useState<{ source: string; src: string }>();

  useEffect(() => {
    const prev = lastAttemptRef.current;
    const isManualRetry = prev.url === resolved && attempt > prev.attempt;
    lastAttemptRef.current = { url: resolved, attempt };
    if (!resolved) return;
    if (isManualRetry) {
      discardFailedBlob(resolved);
      if (!requiresBridge) {
        reloadDirectImageCache(resolved);
      }
    }
    if (!requiresBridge) return;
    const syncHit = isManualRetry ? null : getCachedForumMediaBlobUrl(resolved);
    if (syncHit) {
      setBridged({ source: resolved, src: syncHit });
      return;
    }
    setBridged(undefined);
    let cancelled = false;
    fetchForumMediaBlobUrl(resolved).then((blobUrl) => {
      if (cancelled) return;
      if (blobUrl) setBridged({ source: resolved, src: blobUrl });
      else onFailure?.();
    });
    return () => {
      cancelled = true;
    };
  }, [resolved, requiresBridge, fallbackUrl, attempt, onFailure]);

  if (!resolved) return fallbackUrl;
  if (!requiresBridge) return resolved;
  return getCachedForumMediaBlobUrl(resolved) ?? (bridged?.source === resolved ? bridged.src : fallbackUrl);
}

let sharedCookedObserver: IntersectionObserver | null = null;
let sharedExternalSkeletonObserver: IntersectionObserver | null = null;

const MAX_IMAGE_DIM_CACHE = 500;
const imageNaturalDimCache = new Map<string, { width: number; height: number }>();

export function rememberImageNaturalDimensions(
  url: string | null | undefined,
  width: number,
  height: number
): void {
  const key = (url || "").trim();
  if (!key || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return;
  }
  const w = Math.round(width);
  const h = Math.round(height);
  if (w <= 0 || h <= 0 || w > 20000 || h > 20000) return;
  if (imageNaturalDimCache.has(key)) {
    imageNaturalDimCache.delete(key);
  } else if (imageNaturalDimCache.size >= MAX_IMAGE_DIM_CACHE) {
    const oldest = imageNaturalDimCache.keys().next().value;
    if (oldest) imageNaturalDimCache.delete(oldest);
  }
  imageNaturalDimCache.set(key, { width: w, height: h });
}

export function getCachedImageNaturalDimensions(
  url: string | null | undefined
): { width: number; height: number } | null {
  const key = (url || "").trim();
  if (!key) return null;
  return imageNaturalDimCache.get(key) ?? null;
}

// Request state belongs to the node, never to serialized quote HTML.
const hydrating = new WeakSet<HTMLImageElement>();
const pendingImages = new Set<HTMLImageElement>();
const slowTimers = new WeakMap<HTMLImageElement, number>();
function clearSlow(img: HTMLImageElement) {
  window.clearTimeout(slowTimers.get(img));
  slowTimers.delete(img);
}
function removeRecovery(img: HTMLImageElement) {
  if (img.nextElementSibling?.matches("button.lindo-retry-image")) img.nextElementSibling.remove();
}

const signatureSelector = '.lindo-post-signature[data-post-signature="1"]';

function syncSignatureVisibility(signature: HTMLElement) {
  // A signature can mix text, linked images, <picture> and inline SVG.
  signature.hidden = !!signature.querySelector('img[data-lindo-icon-error="1"]') &&
    !signature.textContent?.trim() &&
    !signature.querySelector('img:not([data-lindo-icon-error="1"]), svg, video, audio');
}

function hideUnavailableSignatureImage(img: HTMLImageElement, reason: "error" | "timeout" = "error"): boolean {
  const signature = img.closest<HTMLElement>(signatureSelector);
  if (!signature) return false;
  img.dataset.lindoIconError = "1";
  syncSignatureVisibility(signature);
  // External image errors don't go through the bridge. Never log the user-controlled path or query.
  let host = "unknown";
  try {
    const url = new URL(img.dataset.canonicalSrc || img.currentSrc || img.src);
    if (url.protocol === "https:" || url.protocol === "http:") host = url.hostname;
  } catch { /* Do not log the invalid URL. */ }
  const key = `host=${host} reason=${reason}`;
  if (loggedSignatureFailures.size < 12 && !loggedSignatureFailures.has(key)) {
    loggedSignatureFailures.add(key);
    diagLog("INFO", "NETWORK", "SignatureImage", `签名图片暂不可用，已收起 · ${key}`);
  }
  return true;
}

function offerRecovery(img: HTMLImageElement) {
  if (hideUnavailableSignatureImage(img)) return;
  if (!img.parentElement || img.nextElementSibling?.matches("button.lindo-retry-image")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "lindo-retry-image";
  button.textContent = "重试图片";
  img.after(button);
  button.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const source = img.dataset.canonicalSrc;
    if (!source) return;
    // Preserve the original observer's ownership, the anchor and gallery metadata.
    removeRecovery(img);
    decodeCleanups.get(img)?.();
    discardFailedBlob(source, img.currentSrc || img.src);
    img.classList.remove("lindo-img-error");
    img.classList.add("lindo-img-loading");
    img.dataset.lindoLoading = "1";
    img.loading = "eager";
    const savedSrcset = img.getAttribute("srcset");
    const pictureSources =
      img.parentElement?.tagName === "PICTURE"
        ? Array.from(img.parentElement.querySelectorAll<HTMLSourceElement>("source[srcset]")).map(
            (el) => [el, el.getAttribute("srcset") || ""] as const
          )
        : [];
    if (savedSrcset !== null) img.removeAttribute("srcset");
    for (const [sourceEl] of pictureSources) {
      sourceEl.removeAttribute("srcset");
    }
    if (needsSameOriginMediaBridge(source)) {
      img.dataset.lindoSrc = source;
      img.src = TRANSPARENT_1PX_GIF;
      hydrateImageElement(img);
    } else {
      reloadDirectImageCache(img.currentSrc || source, savedSrcset);
      img.removeAttribute("src");
      attachDecodeCleanupOnce(img);
      for (const [sourceEl, val] of pictureSources) {
        if (val) sourceEl.setAttribute("srcset", val);
      }
      if (savedSrcset) img.setAttribute("srcset", savedSrcset);
      img.src = source;
    }
    watchPending(img);
  };
}
function finishWatching(img: HTMLImageElement) {
  clearSlow(img);
  pendingImages.delete(img);
  removeRecovery(img);
  if (!pendingImages.size) {
    window.removeEventListener("focus", reconcilePending);
    window.removeEventListener("online", reconcilePending);
    document.removeEventListener("visibilitychange", reconcilePending);
  }
}
function checkVisible(img: HTMLImageElement) {
  if (document.hidden || !img.isConnected || !pendingImages.has(img)) return;
  const box = img.getBoundingClientRect();
  if (!box.width || !box.height || box.bottom <= 0 || box.top >= window.innerHeight ||
      box.right <= 0 || box.left >= window.innerWidth) return;
  if (img.dataset.lindoSrc) {
    hydrateImageElement(img);
    if (!pendingImages.has(img)) return;
  } else if (img.complete && img.naturalWidth > 0) { markCookedImageLoaded(img); return; }
  else if (img.loading === "lazy") img.loading = "eager";
  if (!slowTimers.has(img)) slowTimers.set(img, window.setTimeout(() => {
    slowTimers.delete(img);
    if (!img.isConnected) { finishWatching(img); return; }
    if (!img.dataset.lindoSrc && img.complete && img.naturalWidth > 0) markCookedImageLoaded(img);
    else if (!document.hidden && pendingImages.has(img)) {
      if (hideUnavailableSignatureImage(img, "timeout")) return;
      diagLog("INFO","NETWORK","PostImage", `可见图片仍未完成 · ${img.dataset.lindoSrc ? "bridge" : "direct"} · complete=${img.complete} width=${img.naturalWidth}`);
      offerRecovery(img);
    }
  }, 12000));
}
function reconcilePending() {
  for (const img of pendingImages) {
    if (!img.isConnected) finishWatching(img);
    else checkVisible(img);
  }
}
function detachCookedImage(img: HTMLImageElement) {
  decodeCleanups.get(img)?.();
  finishWatching(img);
  sharedExternalSkeletonObserver?.unobserve(img);
  sharedCookedObserver?.unobserve(img);
}

export function detachQuoteImages(quote: HTMLElement) {
  quote.querySelectorAll<HTMLImageElement>("img").forEach(detachCookedImage);
}

function watchPending(img: HTMLImageElement) {
  pendingImages.add(img);
  window.addEventListener("focus", reconcilePending);
  window.addEventListener("online", reconcilePending);
  document.addEventListener("visibilitychange", reconcilePending);
  if (typeof IntersectionObserver === "undefined") checkVisible(img);
  else {
    img.setAttribute("data-lindo-img-offscreen", "1");
    getSharedExternalSkeletonObserver()?.observe(img);
  }
  return () => detachCookedImage(img);
}

export function markCookedImageLoaded(img: HTMLImageElement): void {
  finishWatching(img);
  img.classList.remove("lindo-img-loading", "lindo-img-loading-fallback", "lindo-img-error");
  img.removeAttribute("data-lindo-loading");
  img.removeAttribute("data-lindo-img-offscreen");
  sharedExternalSkeletonObserver?.unobserve(img);
  img.style.removeProperty("aspect-ratio");

  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (nw > 0 && nh > 0) {
    const canonical = img.getAttribute("data-canonical-src") || img.getAttribute("src");
    if (canonical && !canonical.startsWith("data:") && !canonical.startsWith("blob:")) {
      rememberImageNaturalDimensions(canonical, nw, nh);
    }
    if (img.classList.contains("lindo-img-sized")) {
      const declaredAr = Number(img.style.getPropertyValue("--lindo-img-ar"));
      const actualAr = nw / nh;
      if (
        Number.isFinite(declaredAr) &&
        declaredAr > 0 &&
        Math.abs(actualAr - declaredAr) / declaredAr > 0.05
      ) {
        // Declared HTML dimensions disagreed with real bitmap aspect ratio: release lock to prevent distortion
        img.classList.remove("lindo-img-sized");
        img.style.removeProperty("--lindo-img-w");
        img.style.removeProperty("--lindo-img-ar");
      }
    }
  }
  img.classList.add("lindo-img-loaded");
}

function isSmallDecorativeCookedImage(img: HTMLImageElement): boolean {
  const cls = img.classList;
  if (
    cls.contains("site-icon") ||
    cls.contains("favicon") ||
    cls.contains("emoji") ||
    cls.contains("avatar") ||
    cls.contains("onebox-avatar") ||
    cls.contains("badge-icon") ||
    cls.contains("flair-icon") ||
    cls.contains("user-flair") ||
    cls.contains("d-icon") ||
    cls.contains("lindo-excerpt-img")
  ) {
    return true;
  }
  return Boolean(
    img.closest("aside.onebox header.source, aside.quote .title, .badge-category__wrapper, .hashtag-cooked")
  );
}

export function markCookedImageError(img: HTMLImageElement): void {
  finishWatching(img);
  img.classList.remove(
    "lindo-img-loading",
    "lindo-img-loading-fallback",
    "lindo-img-loaded",
    "lindo-img-sized"
  );
  img.removeAttribute("data-lindo-loading");
  img.removeAttribute("data-lindo-img-offscreen");
  sharedExternalSkeletonObserver?.unobserve(img);
  img.style.removeProperty("aspect-ratio");
  img.style.removeProperty("--lindo-img-w");
  img.style.removeProperty("--lindo-img-ar");
  if (hideUnavailableSignatureImage(img)) return;
  // Decorative icons (onebox site-icon/favicon, emoji, avatars) and onebox thumbnails must NEVER
  // blow up into a 160x72 dashed error slab when a remote icon fails to load — hide cleanly instead.
  if (
    isSmallDecorativeCookedImage(img) ||
    (img.classList.contains("thumbnail") && Boolean(img.closest("aside.onebox")))
  ) {
    img.classList.remove("lindo-img-error");
    img.setAttribute("data-lindo-icon-error", "1");
    return;
  }
  img.classList.add("lindo-img-error");
  if (img.dataset.canonicalSrc) offerRecovery(img);
}

const decodeCleanups = new WeakMap<HTMLImageElement, () => void>();
function attachDecodeCleanupOnce(img: HTMLImageElement): () => void {
  decodeCleanups.get(img)?.();
  const onLoad = () => {
    cleanup();
    markCookedImageLoaded(img);
  };
  const onError = () => {
    cleanup();
    markCookedImageError(img);
  };
  const cleanup = () => {
    if (decodeCleanups.get(img) === cleanup) decodeCleanups.delete(img);
    img.removeEventListener("load", onLoad);
    img.removeEventListener("error", onError);
  };
  decodeCleanups.set(img, cleanup);
  img.addEventListener("load", onLoad, { once: true });
  img.addEventListener("error", onError, { once: true });
  return cleanup;
}

function applyResolvedBlobToImage(img: HTMLImageElement, blobUrl: string): void {
  attachDecodeCleanupOnce(img);
  img.src = blobUrl;
  img.removeAttribute("data-lindo-src");
  if (img.complete && img.naturalWidth > 0) {
    markCookedImageLoaded(img);
  }
}

function hydrateImageElement(img: HTMLImageElement): void {
  const targetUrl = img.getAttribute("data-lindo-src");
  if (!targetUrl || hydrating.has(img)) return;
  const cached = getCachedForumMediaBlobUrl(targetUrl);
  if (cached) {
    applyResolvedBlobToImage(img, cached);
    return;
  }
  hydrating.add(img);
  const generation = mediaGeneration;
  fetchForumMediaBlobUrl(targetUrl).then((blobUrl) => {
    hydrating.delete(img);
    if (mediaGeneration !== generation || img.dataset.lindoSrc !== targetUrl) return;
    if (blobUrl) {
      applyResolvedBlobToImage(img, blobUrl);
    } else {
      img.removeAttribute("data-lindo-src");
      markCookedImageError(img);
    }
  });
}

function getSharedCookedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedCookedObserver) {
    sharedCookedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const img = entry.target as HTMLImageElement;
            img.removeAttribute("data-lindo-img-offscreen");
            sharedCookedObserver?.unobserve(img);
            hydrateImageElement(img);
          }
        }
      },
      { rootMargin: "220px 0px" }
    );
  }
  return sharedCookedObserver;
}

function getSharedExternalSkeletonObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedExternalSkeletonObserver) {
    sharedExternalSkeletonObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const img = entry.target as HTMLImageElement;
          if (!img.classList.contains("lindo-img-loading")) {
            img.removeAttribute("data-lindo-img-offscreen");
            sharedExternalSkeletonObserver?.unobserve(img);
            continue;
          }
          if (entry.isIntersecting) {
            img.removeAttribute("data-lindo-img-offscreen");
            checkVisible(img);
          } else {
            clearSlow(img);
            img.setAttribute("data-lindo-img-offscreen", "1");
          }
        }
      },
      { rootMargin: "0px" }
    );
  }
  return sharedExternalSkeletonObserver;
}

export function observeCookedForumImages(container: HTMLElement | null): () => void {
  if (!container) return () => {};
  const cleanups: Array<() => void> = [];
  if (container.matches(signatureSelector)) {
    // Small decorative images skip the skeleton. A late load or a <picture> source
    // change can still recover a hidden image without starting a retry ourselves.
    const onSignatureImage = (event: Event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || img.dataset.lindoSrc) return;
      if (event.type === "error" && !img.dataset.lindoLoading) {
        hideUnavailableSignatureImage(img);
      } else if (event.type === "load" && img.dataset.lindoIconError && (img.currentSrc || img.src) !== TRANSPARENT_1PX_GIF) {
        delete img.dataset.lindoIconError;
        syncSignatureVisibility(container);
      }
    };
    container.addEventListener("error", onSignatureImage, true);
    container.addEventListener("load", onSignatureImage, true);
    cleanups.push(() => {
      container.removeEventListener("error", onSignatureImage, true);
      container.removeEventListener("load", onSignatureImage, true);
    });
    for (const img of container.querySelectorAll<HTMLImageElement>("img[src]:not([data-lindo-loading]):not([data-lindo-src])")) {
      if (img.complete && !img.naturalWidth) hideUnavailableSignatureImage(img);
    }
    syncSignatureVisibility(container);
  }
  // Quote expansion restores serialized HTML. Browser callbacks and blob URLs
  // don't survive that round trip, and a failed request must stay manual.
  container.querySelectorAll("button.lindo-retry-image").forEach(node => node.remove());
  for (const img of container.querySelectorAll<HTMLImageElement>("img.lindo-img-error[data-canonical-src]")) {
    offerRecovery(img);
    cleanups.push(() => detachCookedImage(img));
  }
  for (const img of container.querySelectorAll<HTMLImageElement>('img[src^="blob:"][data-canonical-src]')) {
    const source = img.dataset.canonicalSrc!;
    if (needsSameOriginMediaBridge(source) && getCachedForumMediaBlobUrl(source) !== img.src) {
      img.src = TRANSPARENT_1PX_GIF;
      img.dataset.lindoSrc = source;
      img.dataset.lindoLoading = "1";
      img.classList.remove("lindo-img-loaded");
      img.classList.add("lindo-img-loading");
    } else if (!img.dataset.lindoLoading) {
      if (img.complete && !img.naturalWidth) markCookedImageError(img);
      else if (!img.complete) attachDecodeCleanupOnce(img);
      cleanups.push(() => detachCookedImage(img));
    }
  }
  for (const img of container.querySelectorAll<HTMLImageElement>('img[data-lindo-loading="1"]')) {
    cleanups.push(watchPending(img));
  }

  // 1. Track direct/external images marked with skeleton loading state (cached or still fetching)
  const externalLoading = Array.from(
    container.querySelectorAll<HTMLImageElement>('img[data-lindo-loading="1"]:not([data-lindo-src])')
  );
  for (const img of externalLoading) {
    if (img.complete && img.naturalWidth > 0) markCookedImageLoaded(img);
    else if (img.complete && img.getAttribute("src") && !img.src.startsWith("data:image/gif")) markCookedImageError(img);
    else cleanups.push(attachDecodeCleanupOnce(img));
  }

  // 1b. Hide broken external onebox favicons/site-icons cleanly so broken images never clutter onebox headers
  const decorativeIcons = Array.from(
    container.querySelectorAll<HTMLImageElement>(
      "aside.onebox header.source img:not([data-lindo-src]), img.site-icon:not([data-lindo-src])"
    )
  );
  for (const icon of decorativeIcons) {
    const srcAttr = icon.getAttribute("src") || "";
    if (!srcAttr || srcAttr.startsWith("data:image/gif")) continue;
    if (icon.complete && icon.naturalWidth === 0) {
      icon.setAttribute("data-lindo-icon-error", "1");
    } else if (!icon.complete) {
      const onIconError = () => {
        icon.setAttribute("data-lindo-icon-error", "1");
      };
      icon.addEventListener("error", onIconError, { once: true });
      cleanups.push(() => icon.removeEventListener("error", onIconError));
    }
  }

  // 1c. Hydrate `<picture><source media="..." data-lindo-srcset="...">` (e.g. dark/light adaptive uploads on linux.do)
  const pendingSources = Array.from(
    container.querySelectorAll<HTMLSourceElement>("picture > source[data-lindo-srcset]")
  );
  for (const sourceEl of pendingSources) {
    const targetUrl = sourceEl.getAttribute("data-lindo-srcset");
    if (!targetUrl) continue;
    const syncHit = getCachedForumMediaBlobUrl(targetUrl);
    if (syncHit) {
      sourceEl.setAttribute("srcset", syncHit);
      sourceEl.removeAttribute("data-lindo-srcset");
    } else {
      let cancelled = false;
      cleanups.push(() => {
        cancelled = true;
      });
      fetchForumMediaBlobUrl(targetUrl).then((blobUrl) => {
        if (cancelled || !sourceEl.isConnected) return;
        if (blobUrl && sourceEl.getAttribute("data-lindo-srcset") === targetUrl) {
          sourceEl.setAttribute("srcset", blobUrl);
          sourceEl.removeAttribute("data-lindo-srcset");
        }
      });
    }
  }

  // 2. Hydrate same-origin bridged images via IntersectionObserver + cache
  const pending = Array.from(
    container.querySelectorAll<HTMLImageElement>("img[data-lindo-src]")
  );
  const cleanupExternal = () => {
    cleanups.forEach((fn) => fn());
  };
  if (pending.length === 0) {
    return cleanupExternal;
  }

  const observer = getSharedCookedObserver();
  if (!observer) {
    pending.forEach(hydrateImageElement);
    return cleanupExternal;
  }

  for (const img of pending) {
    const targetUrl = img.getAttribute("data-lindo-src");
    if (!targetUrl) continue;
    const syncHit = getCachedForumMediaBlobUrl(targetUrl);
    if (syncHit) {
      applyResolvedBlobToImage(img, syncHit);
    } else {
      img.setAttribute("data-lindo-img-offscreen", "1");
      observer.observe(img);
    }
  }

  return () => {
    cleanupExternal();
    for (const img of pending) {
      observer.unobserve(img);
    }
  };
}
