use crate::legacy::{
    apply_logout_state, apply_switch_saved_account_state, clear_pending_rsa, lindo_home_dir,
    load_pending_rsa, normalize_pinned_topics, save_pending_rsa, save_state,
    snapshot_active_account_state, PendingRsaDiskRecord, PersistedState, SavedAccountEntry,
    UserProfile,
};
use crate::net_policy::{
    compute_bridge_timeouts, is_logout_exempt_from_session_recovery, is_transient_retryable_status, parse_retry_after_secs,
    transient_backoff_ms, AdaptiveTokenBucket, AttemptBudget, BackgroundChallengeTracker,
    BridgeTimeoutSpec, CallDeadline, Cf429AdaptiveClassifier, CfClearanceAuthority,
    ChallengeLoopDetector, EchDirectMicroPacer, PriorityGate, RequestPriority, SlidingWindowPacer,
    VerificationTimeline, VerifyCoordinator, VerifyPresentation, VERIFY_TYPING_QUIET_GUARD_MS,
};
use crate::forum_recovery::{ForumReadTarget, ReadResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
#[cfg(target_os = "macos")]
use std::ffi::{CStr, CString};
#[cfg(target_os = "macos")]
use std::os::raw::c_char;
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicI64;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Listener, Manager};
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;
use tokio::sync::{Mutex, Notify, OnceCell, RwLock, Semaphore};

const FORUM_DOCUMENT: &str = include_str!("../../../composeApp/src/androidMain/assets/visible-forum-page.js");
/// Read-only isolated-world probe for Desktop `SiteWindow::Verification` (`!needs_user`).
/// Confirms a committed Discourse origin document as soon as `#data-preloaded` or
/// `[data-discourse-setup]` appears in the DOM (~100-300ms after HTTP 200 commit),
/// without waiting seconds for `DOMContentLoaded` (`<script defer>` bundles) or `window.onload`
/// (avatars/images). A rendered forum can retain an idle widget host after verification.
pub(crate) const DESKTOP_VERIFY_PAGE_PROBE_JS: &str = r#"(function inspectDesktopVerificationDocument(doc, inspectIdentity) {
    if (location.origin !== 'https://linux.do') return {};
    const interstitial = Boolean(doc.querySelector('#challenge-running, #challenge-stage, #challenge-form')) ||
        /^(Just a moment|请稍候|Attention Required!?|Security Check)(?:\.{3}|…|\s*\|\s*Cloudflare)?$/i.test((doc.title || '').trim());
    if (interstitial) return { challenge: true, reason: 'interstitial' };
    const preload = doc.getElementById('data-preloaded');
    const hasPreload = Boolean(preload || doc.querySelector('[data-discourse-setup]'));
    const guest = Boolean(preload && inspectIdentity && inspectIdentity(doc, false, false, true).guest);
    const renderedForum = Boolean(doc.querySelector('.d-header') && (
        doc.querySelector('#main-outlet .topic-list, #main-outlet #topic, #main-outlet .category-list, #main-outlet .categories-list, #main-outlet .about-page, #main-outlet .navigation-container, #main-outlet .list-container') ||
        (hasPreload && doc.querySelector('#main-outlet'))
    ));
    const widgetSelector = '.cf-turnstile, iframe[src^="https://challenges.cloudflare.com/"]';
    if (doc.querySelector(widgetSelector)) {
        // The forum embeds a site-wide/background Turnstile widget or 0x0 iframe on normal HTTP 200 pages.
        // Treat hidden, opacity-0, or zero/tiny-dimension Turnstile nodes as passive so a passed forum
        // document never stalls in `widget` for 300s, while visible interactive widgets still prompt the user.
        const view = doc.defaultView;
        const hidden = node => {
            if (node.closest('[hidden]')) return true;
            if (!view) return false;
            const style = view.getComputedStyle(node);
            if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return true;
            for (let el = node; el; el = el.parentElement) {
                const s = view.getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return true;
            }
            return false;
        };
        const isVisiblySized = node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 2 && rect.height > 2;
        };
        const passive = node => {
            if (hidden(node) || !isVisiblySized(node)) return true;
            if (node.matches('.cf-turnstile')) {
                if (!node.shadowRoot && Array.from(node.children).every(child => child.matches('input[type="hidden"]') || hidden(child))) {
                    return true;
                }
                const rect = node.getBoundingClientRect();
                if (rect.height === 0 || rect.width === 0) return true;
            }
            return false;
        };
        const nodes = Array.from(doc.querySelectorAll(widgetSelector));
        const allPassive = nodes.every(passive);
        if (renderedForum && allPassive) {
            return { forum: true, guest, hasPreload, reason: 'forum_with_idle_widget' };
        }
        if (hasPreload && !renderedForum && allPassive) {
            // Normal Discourse HTML is still hydrating `.d-header` / `#main-outlet`; wait instead of popping the modal early.
            return { forum: false, guest, hasPreload, reason: 'awaiting_forum' };
        }
        return { challenge: true, guest, hasPreload, reason: 'widget' };
    }
    if (location.pathname === '/challenge') {
        const navigation = performance.getEntriesByType('navigation')[0];
        if (navigation?.responseStatus === 404 && new URL(navigation.name).pathname === '/challenge')
            return { origin404: true };
    }
    return { forum: Boolean(hasPreload || renderedForum), guest, hasPreload };
})"#;
const CF_CHALLENGE_PREFIX: &str = "<!--lindo-cf-challenge-->";
const FORUM_CONNECTION_PENDING: &str = "论坛连接尚未恢复";
const MAX_MEDIA_CACHE_ITEMS: usize = 192;
const MAX_MEDIA_CACHE_SINGLE_BYTES: usize = 4 * 1024 * 1024;
const MAX_MEDIA_CACHE_TOTAL_BYTES: usize = 36 * 1024 * 1024;
/// Hard ceiling on single binary asset pulled through the JS->Base64->IPC media bridge (12 MB).
/// Prevents huge uploaded videos/GIFs from multiplying 6-8x across WebView2 + Rust IPC heaps.
pub(crate) const MAX_MEDIA_BRIDGE_FETCH_BYTES: usize = 12 * 1024 * 1024;

static MAIN_WINDOW_ACTIVE: AtomicBool = AtomicBool::new(true);
static NET_ENV_WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
static SYSTEM_DNS_CHANGED: OnceLock<Notify> = OnceLock::new();

fn net_env_wake() -> &'static tokio::sync::Notify {
    NET_ENV_WAKE.get_or_init(tokio::sync::Notify::new)
}

pub(crate) fn notify_system_dns_changed() {
    SYSTEM_DNS_CHANGED.get_or_init(Notify::new).notify_one();
}

pub fn set_main_window_active(active: bool) {
    let prev = MAIN_WINDOW_ACTIVE.swap(active, Ordering::AcqRel);
    if active && !prev {
        net_env_wake().notify_one();
    }
}

pub(crate) fn net_env_poll_interval(
    window_active: bool,
    has_native_path_monitor: bool,
) -> Duration {
    match (window_active, has_native_path_monitor) {
        (true, true) => Duration::from_secs(20),
        (true, false) => Duration::from_secs(15),
        (false, true) => Duration::from_secs(60),
        (false, false) => Duration::from_secs(45),
    }
}

/// Stops Discourse's internal MessageBus on hidden bridge pages immediately and re-checks for 12s
/// in case deferred Ember bundles boot after initial DOM ready. Never runs on `/challenge`.
const QUIET_DISCOURSE_MESSAGE_BUS_JS: &str = r#"try {
    const __stopBus = () => {
        try {
            if (window.MessageBus && typeof window.MessageBus.stop === 'function') {
                window.MessageBus.stop();
                if (Array.isArray(window.MessageBus.callbacks)) window.MessageBus.callbacks.length = 0;
            }
        } catch (_) {}
    };
    __stopBus();
    if (!window.__lindoBusQuietInstalled) {
        window.__lindoBusQuietInstalled = true;
        let __ticks = 0;
        const __t = setInterval(() => {
            __stopBus();
            if (++__ticks >= 8) { clearInterval(__t); window.__lindoBusQuietInstalled = false; }
        }, 1500);
    }
} catch (_) {}"#;

/// Neutralizes a settled, hidden `https://linux.do` bridge document so the Discourse Ember SPA,
/// `common_theme_138` infinite CSS animations, animated GIF/WebP avatars (`ImageDecoder` threads),
/// and WebRTC/Audio/MessageBus loops cannot spin CPU or hold hundreds of MB of RAM in the background.
///
/// Safety invariants:
/// - ONLY runs on `https://linux.do` (`location.origin === 'https://linux.do'` && `location.hostname === 'linux.do'`).
/// - NEVER runs on `/challenge`, `/login`, or `/session/otp/` paths, nor on any active Cloudflare challenge DOM/title.
/// - Preserves `location.origin`, cookies, `sessionStorage`, `<meta name="csrf-token">`, and `window.__lindoCsrf`
///   (caching `<meta name="csrf-token">` onto `window.__lindoCsrf` when allowed), and marks the bare document with
///   `<meta name="lindo-bridge-document" content="1">` so subsequent `origin_ready` probes recognize it cleanly.
pub(crate) const NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS: &str = r#"try {
    const __isProtectedBridgeDoc = () => {
        if (location.origin !== 'https://linux.do' || location.hostname !== 'linux.do') return true;
        const __p = (location.pathname || '').toLowerCase();
        if (/^\/(?:challenge|login|session\/otp)(?:\/|$)/.test(__p)) return true;
        if (document.querySelector('#challenge-running, #challenge-stage, #challenge-form, .cf-turnstile, iframe[src^="https://challenges.cloudflare.com/"]')) return true;
        if (/^(Just a moment|请稍候|Attention Required!?|Security Check)(?:\.{3}|…|\s*\|\s*Cloudflare)?$/i.test((document.title || '').trim())) return true;
        return false;
    };
    if (!__isProtectedBridgeDoc()) {
        try {
            const __csrfVal = document.querySelector('meta[name="csrf-token"]')?.content || '';
            if (__csrfVal && !window.__lindoIgnoreDomCsrf && !window.__lindoCsrf) {
                window.__lindoCsrf = __csrfVal;
            }
        } catch (_) {}
        try { window.stop(); } catch (_) {}
        const __neutralizeBridgeDoc = () => {
            if (__isProtectedBridgeDoc()) return false;
            try {
                if (window.MessageBus && typeof window.MessageBus.stop === 'function') {
                    window.MessageBus.stop();
                    if (Array.isArray(window.MessageBus.callbacks)) window.MessageBus.callbacks.length = 0;
                }
            } catch (_) {}
            try {
                if (typeof document.getAnimations === 'function') {
                    document.getAnimations().forEach((a) => { try { a.cancel(); } catch (_) {} });
                }
            } catch (_) {}
            try {
                document.querySelectorAll('video, audio').forEach((m) => {
                    try {
                        if (typeof m.pause === 'function') m.pause();
                        if (m.srcObject && typeof m.srcObject.getTracks === 'function') {
                            m.srcObject.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
                        }
                        m.srcObject = null;
                        m.removeAttribute('src');
                        if (typeof m.load === 'function') m.load();
                    } catch (_) {}
                });
            } catch (_) {}
            try {
                document.querySelectorAll('style:not(#__lindo_bridge_quiet), link[rel="stylesheet"], link[rel="preload"], link[rel="modulepreload"], img, picture, video, audio, iframe, svg, script, canvas').forEach((el) => {
                    try {
                        if (el.tagName === 'IMG') {
                            el.removeAttribute('src');
                            el.removeAttribute('srcset');
                        } else if (el.tagName === 'IFRAME') {
                            el.src = 'about:blank';
                        } else if (el.tagName === 'LINK') {
                            el.disabled = true;
                        }
                        el.remove();
                    } catch (_) {}
                });
            } catch (_) {}
            try {
                if (document.body) {
                    document.body.replaceChildren();
                    document.body.removeAttribute('style');
                }
                if (document.documentElement) {
                    document.documentElement.removeAttribute('style');
                }
            } catch (_) {}
            try {
                const __head = document.head || document.documentElement;
                if (__head) {
                    if (!document.querySelector('meta[name="lindo-bridge-document"]')) {
                        const __meta = document.createElement('meta');
                        __meta.setAttribute('name', 'lindo-bridge-document');
                        __meta.setAttribute('content', '1');
                        __head.appendChild(__meta);
                    }
                    if (!document.getElementById('__lindo_bridge_quiet')) {
                        const __style = document.createElement('style');
                        __style.id = '__lindo_bridge_quiet';
                        __style.textContent = '*{animation:none!important;transition:none!important;}';
                        __head.appendChild(__style);
                    }
                }
            } catch (_) {}
            return true;
        };
        __neutralizeBridgeDoc();
        if (!window.__lindoBusQuietInstalled) {
            window.__lindoBusQuietInstalled = true;
            let __ticks = 0;
            const __t = setInterval(() => {
                if (!__neutralizeBridgeDoc() || ++__ticks >= 4) {
                    clearInterval(__t);
                    window.__lindoBusQuietInstalled = false;
                }
            }, 1500);
        }
    }
} catch (_) {}"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnifiedVerifyDisposition {
    Passed,
    Failed,
    Abandoned,
    UserDismissed,
}

enum ConfirmFreshXhrStep {
    NoCandidate,
    Confirmed {
        winner: String,
        csrf: Option<String>,
        adopted_under_429: bool,
    },
    BackoffRetry,
    StoppedNon2xx,
    Rejected403,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OriginRecovery {
    Ready,
    Challenged,
    Unavailable,
}

struct RecoveryRead {
    target: ForumReadTarget,
    headers: HashMap<String, String>,
    referrer: String,
    session_generation: Option<u64>,
    response: Option<Value>,
}

impl RecoveryRead {
    fn standalone(target: ForumReadTarget) -> Self {
        Self {
            target,
            headers: HashMap::from([("Accept".into(), "application/json".into())]),
            referrer: "https://linux.do/".into(),
            session_generation: None,
            response: None,
        }
    }
}

impl VerificationTimeline {
    fn log(&self, app: &AppHandle, level: &str, summary: &str) {
        emit_diag(app, level, "AUTH", "VerifyRound", summary, Some(&json!(self).to_string()));
    }

    async fn page_passed(&mut self, app: &AppHandle, shown: bool) {
        self.record_page_pass(
            shown,
            native_call("hide", json!({}), 5),
            |timeline| {
                let _ = app.emit("lindo://verify-pill", json!({
                    "visible": false, "round": timeline.round, "stage": "recovering",
                }));
                timeline.log(app, "INFO", "网页验证已通过，正在读取论坛数据");
            },
        ).await;
        if shown {
            self.log_panel_close(app);
        }
    }

    async fn record_page_pass(
        &mut self,
        shown: bool,
        hide: impl std::future::Future<Output = Result<Value, String>>,
        on_passed: impl FnOnce(&Self),
    ) {
        self.panel_shown = shown;
        self.web_passed_at_ms = Some(now_epoch_ms());
        on_passed(self);
        if shown && hide.await.is_ok() {
            self.panel_closed_at_ms = Some(now_epoch_ms());
        }
    }

    fn finish_recovery(&mut self, recovery: OriginRecovery) -> (&'static str, &'static str) {
        match recovery {
            OriginRecovery::Ready => {
                self.connection_ready_at_ms = Some(now_epoch_ms());
                ("INFO", "验证后的连接已恢复")
            }
            OriginRecovery::Challenged => ("WARN", "论坛读取仍收到站点验证，已停止自动重试"),
            OriginRecovery::Unavailable => ("WARN", "网页验证已通过，连接暂未恢复"),
        }
    }

    fn log_panel_close(&self, app: &AppHandle) {
        if self.panel_closed_at_ms.is_some() {
            self.log(app, "INFO", "验证窗口已关闭");
        } else {
            self.log(app, "WARN", "未收到验证窗口关闭确认");
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UiActivityEventPayload {
    pub composer_open: Option<bool>,
    pub typing_active: Option<bool>,
    pub ime_composing: Option<bool>,
    pub window_visible: Option<bool>,
}

/// Standalone, VM-testable Desktop WebView HTTP bridge script template (`__LINDO_CFG_JSON__` placeholder).
/// Enforces:
/// 1. At-most-once settlement with an outer JS `hardCapMs` timer (`rust_ipc_timeout_secs * 1000 >= js_hard_cap_ms + 5_000`),
///    guaranteeing JS resolves structured `{ netErr, originLost, timedOut }` BEFORE Rust IPC ever times out.
/// 2. Account-scoped CSRF owner isolation (`window.__lindoCsrfOwner`), clearing stale cached tokens across account switches
///    without penalizing fresh WebView boot.
/// 3. Remaining-budget-clamped `AbortController` timeouts across CSRF fetch, primary fetch, guest fallback, and `BAD CSRF` retry.
pub(crate) const DESKTOP_HTTP_BRIDGE_TEMPLATE_JS: &str = r#"(() => new Promise((resolve) => {
    const c = __LINDO_CFG_JSON__;
    const hardCapMs = Math.max(3000, Number(c.hardCapMs) || 22000);
    const deadlineMs = Date.now() + hardCapMs;
    let settled = false;
    let phase = 'init';
    let localTimerFired = false;
    let responseStatus = null;
    const activeControllers = new Set();
    const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        resolve(payload);
    };
    const makeScopedSignal = (capMs) => {
        const remain = Math.max(400, deadlineMs - Date.now() - 150);
        const effMs = Math.max(400, Math.min(Number(capMs) || 10000, remain));
        const ctrl = new AbortController();
        activeControllers.add(ctrl);
        const t = setTimeout(() => {
            localTimerFired = true;
            try { ctrl.abort(); } catch (_) {}
        }, effMs);
        return {
            ctrl,
            cleanup: () => {
                clearTimeout(t);
                activeControllers.delete(ctrl);
            }
        };
    };
    let targetDispatched = false;
    const hardTimer = setTimeout(() => {
        for (const ctrl of Array.from(activeControllers)) {
            try { ctrl.abort(); } catch (_) {}
        }
        activeControllers.clear();
        let originLostNow = false;
        try { originLostNow = location.origin !== 'https://linux.do'; } catch (_) { originLostNow = true; }
        finish({
            netErr: 'bridge_js_hard_timeout:' + phase + ':' + hardCapMs + 'ms',
            originLost: originLostNow,
            phase, responseStatus, targetDispatched, timedOut: true
        });
    }, hardCapMs);

    (async () => {
        try {
            if (location.origin !== 'https://linux.do') {
                return finish({ originLost: true, phase });
            }
            const owner = (typeof c.csrfOwner === 'string' && c.csrfOwner.length > 0) ? c.csrfOwner : '__anon__';
            const hadPriorOwner = typeof window.__lindoCsrfOwner === 'string' && window.__lindoCsrfOwner.length > 0;
            if (hadPriorOwner && window.__lindoCsrfOwner !== owner) {
                window.__lindoCsrf = null;
                window.__lindoIgnoreDomCsrf = true;
                window.__lindoCsrfCooldownUntil = 0;
            }
            window.__lindoCsrfOwner = owner;

            const write = !['GET', 'HEAD'].includes(c.method);
            const isOtp = c.url.indexOf('/session/otp/') !== -1;
            const reqTimeoutMs = Number(c.reqTimeoutMs) || (write ? 15000 : 12000);
            const csrfTimeoutMs = Number(c.csrfTimeoutMs) || 8000;
            const retryTimeoutMs = Number(c.retryTimeoutMs) || 10000;
            const reqReferrer = c.referrer || 'https://linux.do/';
            const readResetHdr = (hdrs) =>
                hdrs.get('x-ratelimit-reset') || hdrs.get('ratelimit-reset') || hdrs.get('x-rate-limit-reset');

            async function fetchFreshCsrf(bypassCooldown) {
                const nowMs = Date.now();
                if (!bypassCooldown && window.__lindoCsrfCooldownUntil && nowMs < window.__lindoCsrfCooldownUntil) {
                    return { err: { status: 429, body: '{"errors":["会话凭证刷新冷却中，请稍候再试"]}', localCooldown: true } };
                }
                if (window.__lindoCsrfPromise) {
                    // Each waiter sees the same failure, but there was only one HTTP exchange.
                    const shared = await window.__lindoCsrfPromise;
                    return shared.err ? { err: { ...shared.err, sharedCsrf: true } } : shared;
                }
                window.__lindoCsrfPromise = (async () => {
                    const sig = makeScopedSignal(csrfTimeoutMs);
                    try {
                        const cr = await fetch('/session/csrf.json', {
                            credentials: 'include',
                            cache: 'no-store',
                            referrer: reqReferrer,
                            referrerPolicy: 'strict-origin-when-cross-origin',
                            headers: { 'Accept': 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest', 'Discourse-Present': 'true' },
                            signal: sig.ctrl.signal
                        });
                        if (!cr.ok) {
                            window.__lindoCsrfCooldownUntil = Date.now() + 30000;
                            return {
                                err: {
                                    status: cr.status,
                                    body: await cr.text(),
                                    retryAfter: cr.headers.get('Retry-After'),
                                    rateLimitReset: readResetHdr(cr.headers),
                                    challenge: cr.headers.get('cf-mitigated'),
                                    cfRay: cr.headers.get('cf-ray'),
                                    contentType: cr.headers.get('content-type')
                                }
                            };
                        }
                        const tok = (await cr.json()).csrf;
                        if (tok) {
                            window.__lindoCsrf = tok;
                            window.__lindoCsrfCooldownUntil = 0;
                        }
                        return { token: tok };
                    } catch (e) {
                        window.__lindoCsrfCooldownUntil = Date.now() + 30000;
                        throw e;
                    } finally {
                        sig.cleanup();
                        window.__lindoCsrfPromise = null;
                    }
                })();
                return await window.__lindoCsrfPromise;
            }

            if (write) {
                phase = 'csrf';
                let token = isOtp
                    ? null
                    : (window.__lindoCsrf || (!window.__lindoIgnoreDomCsrf && document.querySelector('meta[name="csrf-token"]')?.content));
                if (!token) {
                    const fc = await fetchFreshCsrf(false);
                    // A shared CSRF lookup may finish after this request has already timed out.
                    if (settled) return;
                    if (Date.now() >= deadlineMs) {
                        return finish({ netErr: 'deadline_before_dispatch', phase, responseStatus, timedOut: true });
                    }
                    if (fc.err) return finish({
                        ...fc.err, responseSource: fc.err.localCooldown ? 'local' : 'csrf', targetDispatched: false
                    });
                    token = fc.token;
                }
                if (!token) return finish({ responseSource: 'local', targetDispatched: false, status: 422, body: '{"errors":["会话尚未就绪，请稍后再试"]}' });
                c.headers['X-CSRF-Token'] = token;
            }

            phase = 'fetch';
            window.__lindoActiveHttp = window.__lindoActiveHttp || Object.create(null);
            if (!window.__lindoCancelHttp) {
                window.__lindoCancelHttp = function(k) {
                    try {
                        const ac = window.__lindoActiveHttp && window.__lindoActiveHttp[k];
                        if (ac) { delete window.__lindoActiveHttp[k]; ac.abort(); }
                    } catch (_) {}
                };
            }
            const reqKey = 'r_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
            const primarySig = makeScopedSignal(reqTimeoutMs);
            window.__lindoActiveHttp[reqKey] = primarySig.ctrl;
            const noStore = !!c.forceNoStore || /\/session\/(csrf|current)\.json|\/notifications|\/drafts/i.test(c.url);
            let r;
            let bodyText;
            try {
                targetDispatched = true;
                r = await fetch(c.url, {
                    method: c.method,
                    headers: c.headers,
                    credentials: 'include',
                    referrer: reqReferrer,
                    referrerPolicy: 'strict-origin-when-cross-origin',
                    cache: noStore ? 'no-store' : 'default',
                    body: c.form ? new URLSearchParams(c.form) : undefined,
                    signal: primarySig.ctrl.signal
                });
                responseStatus = r.status;
                phase = 'read_body';
                bodyText = await r.text();
            } finally {
                primarySig.cleanup();
                try { delete window.__lindoActiveHttp[reqKey]; } catch (_) {}
            }

            let cfHeader = r.headers.get('cf-mitigated');
            let csrfRefreshed = false;
            const isAuthOnlyReadUrl = (rawUrl) => {
                try {
                    const p = new URL(rawUrl, location.origin).pathname.toLowerCase();
                    return p === '/notifications' || p === '/notifications.json' || p.startsWith('/notifications/') ||
                        p === '/drafts' || p === '/drafts.json' || p.startsWith('/drafts/') ||
                        p === '/bookmarks' || p === '/bookmarks.json' || p.startsWith('/bookmarks/') ||
                        p.startsWith('/topics/private-messages') ||
                        p === '/chat' || p === '/chat.json' || p.startsWith('/chat/') ||
                        p.startsWith('/my/') ||
                        p === '/unread.json' || p === '/new.json' || p === '/read.json' || p === '/posted.json' ||
                        p === '/search.json' || p === '/search/query.json' || p === '/u/search/users.json' ||
                        p === '/session/current.json' ||
                        (p.startsWith('/u/') && (p.endsWith('/bookmarks.json') || p.includes('/preferences/') || p.endsWith('/emails.json')));
                } catch (_) { return false; }
            };
            if (!c.singleRead && !write && !cfHeader && (r.status === 403 || r.status === 401) && c.headers['Discourse-Logged-In'] && !isAuthOnlyReadUrl(c.url) && /not_logged_in|need to be logged in/i.test(bodyText)) {
                if (deadlineMs - Date.now() > 1200) {
                    phase = 'guest_fallback';
                    const guestHdrs = Object.assign({}, c.headers);
                    delete guestHdrs['Discourse-Logged-In'];
                    const guestSig = makeScopedSignal(retryTimeoutMs);
                    try {
                        const gr = await fetch(c.url, {
                            method: c.method,
                            headers: guestHdrs,
                            credentials: 'include',
                            referrer: reqReferrer,
                            referrerPolicy: 'strict-origin-when-cross-origin',
                            cache: 'no-store',
                            signal: guestSig.ctrl.signal
                        });
                        if (gr.ok || gr.status === 429) {
                            return finish({
                                status: gr.status,
                                body: await gr.text(),
                                retryAfter: gr.headers.get('Retry-After'),
                                rateLimitReset: readResetHdr(gr.headers),
                                challenge: gr.headers.get('cf-mitigated'),
                                cfRay: gr.headers.get('cf-ray'),
                                contentType: gr.headers.get('content-type'),
                                requestId: gr.headers.get('x-request-id'),
                                discourseUser: gr.headers.get('x-discourse-username') || '',
                                loggedOutHeader: gr.headers.get('discourse-logged-out') || '',
                                hadUnauthLoggedHeader: true,
                                responseSource: 'guest', targetDispatched,
                                guestFallback: true
                            });
                        }
                    } finally {
                        guestSig.cleanup();
                    }
                }
            }

            if (write && !isOtp && !cfHeader && (r.status === 403 || r.status === 422) && /csrf|authenticity token/i.test(bodyText)) {
                window.__lindoCsrf = null;
                window.__lindoIgnoreDomCsrf = true;
            }

            return finish({
                status: r.status,
                body: bodyText,
                responseSource: 'target', targetDispatched,
                redirected: r.redirected,
                retryAfter: r.headers.get('Retry-After'),
                rateLimitReset: readResetHdr(r.headers),
                challenge: cfHeader,
                cfRay: r.headers.get('cf-ray'),
                contentType: r.headers.get('content-type'),
                requestId: r.headers.get('x-request-id'),
                discourseUser: r.headers.get('x-discourse-username') || '',
                loggedOutHeader: r.headers.get('discourse-logged-out') || '',
                csrfRefreshed
            });
        } catch (err) {
            let originLostNow = false;
            try { originLostNow = location.origin !== 'https://linux.do'; } catch (_) { originLostNow = true; }
            return finish({
                netErr: String((err && err.message) || err || 'Network error'),
                originLost: originLostNow, phase, responseStatus, targetDispatched, timedOut: localTimerFired
            });
        }
    })();
}))()"#;

fn discourse_form_entries(form: &HashMap<String, String>) -> Vec<(String, &str)> {
    let mut pairs: Vec<_> = form.iter().map(|(key, value)| {
        if let Some((base, index)) = key.strip_suffix(']').and_then(|k| k.split_once('[')) {
            if matches!(base, "tags" | "options" | "post_ids" | "short_urls") {
                if let Ok(index) = index.parse::<usize>() {
                    return (format!("{base}[]"), index, value.as_str());
                }
            }
        }
        (key.clone(), 0, value.as_str())
    }).collect();
    pairs.sort_by(|a, b| (&a.0, a.1).cmp(&(&b.0, b.1)));
    pairs.into_iter().map(|(key, _, value)| (key, value)).collect()
}

pub(crate) fn build_http_bridge_script(
    url: &str,
    method: &str,
    headers: &HashMap<String, String>,
    form: &Option<HashMap<String, String>>,
    referrer: &str,
    force_no_store: bool,
    csrf_owner: &str,
    timeouts: BridgeTimeoutSpec,
    single_read: bool,
) -> String {
    let cfg = json!({
        "url": url,
        "method": method,
        "headers": headers,
        "form": form.as_ref().map(discourse_form_entries),
        "referrer": referrer,
        "forceNoStore": force_no_store,
        "csrfOwner": csrf_owner,
        "singleRead": single_read,
        "reqTimeoutMs": timeouts.fetch_timeout_ms,
        "csrfTimeoutMs": timeouts.csrf_timeout_ms,
        "retryTimeoutMs": timeouts.retry_fetch_timeout_ms,
        "hardCapMs": timeouts.js_hard_cap_ms,
    });
    DESKTOP_HTTP_BRIDGE_TEMPLATE_JS.replacen("__LINDO_CFG_JSON__", &cfg.to_string(), 1)
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForumMediaPayload {
    pub status: u16,
    pub content_type: String,
    pub data_base64: String,
}

struct MediaCacheState {
    entries: HashMap<String, (ForumMediaPayload, usize)>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl Default for MediaCacheState {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            total_bytes: 0,
        }
    }
}

impl MediaCacheState {
    fn clear(&mut self) -> (usize, usize) {
        let count = self.entries.len();
        let bytes = self.total_bytes;
        self.entries.clear();
        self.order.clear();
        self.total_bytes = 0;
        (count, bytes)
    }

    fn get(&mut self, url: &str) -> Option<ForumMediaPayload> {
        let payload = self.entries.get(url)?.0.clone();
        if let Some(pos) = self.order.iter().position(|k| k == url) {
            self.order.remove(pos);
            self.order.push_back(url.to_string());
        }
        Some(payload)
    }

    fn insert(&mut self, url: String, payload: ForumMediaPayload) {
        let approx_bytes = payload.data_base64.len();
        if approx_bytes == 0 || approx_bytes > MAX_MEDIA_CACHE_SINGLE_BYTES {
            return;
        }
        if let Some((_, old_len)) = self.entries.remove(&url) {
            self.total_bytes = self.total_bytes.saturating_sub(old_len);
            if let Some(pos) = self.order.iter().position(|k| k == &url) {
                self.order.remove(pos);
            }
        }
        self.total_bytes += approx_bytes;
        self.order.push_back(url.clone());
        self.entries.insert(url, (payload, approx_bytes));

        while self.entries.len() > MAX_MEDIA_CACHE_ITEMS
            || self.total_bytes > MAX_MEDIA_CACHE_TOTAL_BYTES
        {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some((_, len)) = self.entries.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(len);
            }
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn lindo_bridge_command(
        request: i64,
        raw: *const c_char,
        callback: extern "C" fn(i64, *const c_char),
    );
    fn lindo_bridge_set_event_callback(callback: extern "C" fn(i64, *const c_char));
    fn lindo_bridge_enable_high_refresh();
}

pub fn enable_high_refresh() {
    #[cfg(target_os = "macos")]
    unsafe {
        lindo_bridge_enable_high_refresh();
    }
}

#[cfg(target_os = "macos")]
type PendingMap = StdMutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>;
#[cfg(target_os = "macos")]
static NEXT_REQ_ID: AtomicI64 = AtomicI64::new(1);
#[cfg(target_os = "macos")]
static PENDING_CALLS: OnceLock<PendingMap> = OnceLock::new();
static GLOBAL_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

pub(crate) fn global_app_handle() -> Option<&'static AppHandle> {
    GLOBAL_APP_HANDLE.get()
}

#[cfg(target_os = "macos")]
fn pending_map() -> &'static PendingMap {
    PENDING_CALLS.get_or_init(|| StdMutex::new(HashMap::new()))
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_bridge_reply(request: i64, raw: *const c_char) {
    let text = if raw.is_null() {
        "{}".to_string()
    } else {
        unsafe { CStr::from_ptr(raw).to_string_lossy().into_owned() }
    };
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({"error": "Invalid JSON"}));
    if request == 0 {
        if let Some(redirect) = parsed
            .get("value")
            .and_then(|v| v.get("redirect"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
        {
            let left_site_window = parsed["value"]["leftSiteWindow"] == true;
            if let Some(app) = GLOBAL_APP_HANDLE.get().cloned() {
                tauri::async_runtime::spawn(async move {
                    if let Some(engine) = app.try_state::<Arc<BridgeEngine>>() {
                        let _ = engine.handle_window_redirect(&app, &redirect, left_site_window).await;
                    }
                });
            }
        } else if parsed
            .get("value")
            .and_then(|v| v.get("browserAuth"))
            .and_then(|v| v.as_bool())
            == Some(true)
        {
            if let Some(app) = GLOBAL_APP_HANDLE.get().cloned() {
                tauri::async_runtime::spawn(async move {
                    if let Some(engine) = app.try_state::<Arc<BridgeEngine>>() {
                        // The panel closed itself before notifying us. Let its account rollback finish first.
                        drop(engine.verify_lock.lock().await);
                        match engine.start_browser_one_click_auth(&app) {
                            Err(error) => { let _ = app.emit("lindo://auth-notice", error); }
                            Ok(_) => {
                                let _ = app.emit(
                                    "lindo://auth-notice",
                                    "已在默认浏览器打开授权页，点击「授权」并在浏览器弹窗确认「打开 Lindo」即可完成登录",
                                );
                                let _ = app.emit(
                                    "lindo://diag-event",
                                    json!({
                                        "level": "INFO",
                                        "category": "AUTH",
                                        "tag": "AuthPending",
                                        "summary": "已切换至默认浏览器授权页，等待点击「授权」返回"
                                    }),
                                );
                            }
                        }
                    }
                });
            }
        } else if let Some(net_sig) = parsed
            .get("value")
            .and_then(|v| v.get("networkChanged"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
        {
            if let Some(app) = GLOBAL_APP_HANDLE.get().cloned() {
                tauri::async_runtime::spawn(async move {
                    if let Some(engine) = app.try_state::<Arc<BridgeEngine>>() {
                        engine.on_network_changed(&app, &net_sig).await;
                    }
                });
            }
        } else {
            if let Some(diag) = parsed.get("value").and_then(|v| v.get("bridgeDiag")) {
                let level = diag.get("level").and_then(|v| v.as_str()).unwrap_or("WARN");
                let category = diag.get("category").and_then(|v| v.as_str()).unwrap_or("BRIDGE");
                let tag = diag.get("tag").and_then(|v| v.as_str()).unwrap_or("WebKit");
                let summary = diag
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .unwrap_or("macOS WebKit bridge event");
                let detail = diag.get("detail").and_then(|v| v.as_str());
                if let Some(app) = GLOBAL_APP_HANDLE.get() {
                    emit_diag(app, level, category, tag, summary, detail);
                } else {
                    record_native_diag_ring(level, category, tag, summary, detail);
                }
            }
            if parsed
                .get("value")
                .and_then(|v| v.get("cfVerifyEvent"))
                .is_some()
            {
                if let Some(app) = GLOBAL_APP_HANDLE.get() {
                    if let Some(engine) = app.try_state::<Arc<BridgeEngine>>() {
                        engine.notify_verify_event();
                    }
                }
            }
        }
        return;
    }
    let sender = pending_map().lock().ok().and_then(|mut m| m.remove(&request));
    if let Some(tx) = sender {
        if let Some(err) = parsed.get("error").and_then(|e| e.as_str()) {
            let _ = tx.send(Err(err.to_string()));
        } else {
            let _ = tx.send(Ok(parsed.get("value").cloned().unwrap_or(Value::Null)));
        }
    }
}

#[cfg(target_os = "macos")]
async fn native_call(method: &str, params: Value, timeout_secs: u64) -> Result<Value, String> {
    let id = NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    pending_map()
        .lock()
        .map_err(|_| "Bridge mutex poisoned".to_string())?
        .insert(id, tx);
    let payload = json!({ "method": method, "params": params }).to_string();
    let c_payload = CString::new(payload).map_err(|_| "NUL byte in command".to_string())?;
    unsafe {
        lindo_bridge_command(id, c_payload.as_ptr(), on_native_bridge_reply);
    }
    match tokio::time::timeout(Duration::from_secs(timeout_secs), rx).await {
        Ok(Ok(res)) => res,
        Ok(Err(_)) => Err("Bridge channel closed".to_string()),
        Err(_) => {
            if let Ok(mut m) = pending_map().lock() {
                m.remove(&id);
            }
            Err(format!("Native WebKit command timed out: {method}"))
        }
    }
}

#[cfg(not(target_os = "macos"))]
async fn native_call(method: &str, params: Value, timeout_secs: u64) -> Result<Value, String> {
    crate::platform_bridge::native_webview_call(GLOBAL_APP_HANDLE.get(), method, params, timeout_secs)
        .await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardMediaItem {
    pub filename: String,
    pub mime: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardMediaResult {
    pub source: String,
    pub items: Vec<ClipboardMediaItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteHttpDiag {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_dispatched: Option<bool>,
    #[serde(default)]
    pub shared_csrf: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate_limit_reset: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_end: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cf_ray: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cf_mitigated: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub local_cooldown: bool,
    pub is_challenge_429: bool,
    pub pace_wait_ms: u64,
    pub cooldown_wait_ms: u64,
    pub retried: bool,
    pub silent_cf_revalidated: bool,
    pub verify_attempted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verify_round: Option<u64>,
    pub verify_cooldown_ms: u64,
    pub ineffective_clearance: bool,
    pub csrf_refreshed: bool,
    pub guest_fallback: bool,
    pub body_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagRuntimeSnapshot {
    pub startup_log: String,
    pub os: String,
    pub arch: String,
    pub bridge_ua: String,
    pub origin_ready: bool,
    pub verifying: bool,
    pub bootstrap_challenged: bool,
    pub cf_attention_notified: bool,
    pub has_cookie_t: bool,
    pub has_forum_session: bool,
    pub has_cf_clearance: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cf_clearance_age_secs: Option<u64>,
    pub saved_accounts_count: usize,
    pub rate_limit_remain_ms: u64,
    pub fg_challenge_remain_ms: u64,
    pub bg_challenge_remain_ms: u64,
    pub media_cooldown_remain_ms: u64,
    pub challenge_429_streak: u32,
    pub chl429_recent_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_pass_age_secs: Option<u64>,
    pub verify_round: u64,
    pub pending_connection_round: Option<u64>,
    pub verify_consecutive_failures: u32,
    pub verify_cooldown_remain_ms: u64,
    pub verify_ineffective_breaker: bool,
    pub pacer_rate_per_sec: f64,
    pub session_generation: u64,
    pub media_cache_entries: usize,
    pub media_cache_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_diag: Option<String>,
    pub ech_state: crate::ech_desktop::EchDesktopSnapshot,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub native_diag_ring: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearLocalCachesResult {
    pub freed_bytes: u64,
    pub cleared_entries: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteHttpResponse {
    pub status: u16,
    pub body: String,
    pub is_challenge: bool,
    pub is_unauthenticated: bool,
    pub rate_limited_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diag: Option<SiteHttpDiag>,
}

// A missing duration is meaningful: keep the 429 and let the user decide when to retry.
fn server_wait_ms(response: &Value, now_secs: i64) -> Option<u64> {
    server_wait_hint(response, now_secs).map(|(ms, _)| ms)
}

fn server_wait_hint(response: &Value, now_secs: i64) -> Option<(u64, &'static str)> {
    if response["status"].as_u64() != Some(429) {
        return None;
    }
    let body = response["body"].as_str().unwrap_or("");
    let body = if body.trim_start().starts_with('<') { "" } else { body };
    // Reuse the policy parser in priority order. A malformed higher-priority
    // header must not be credited for a duration obtained from a later source.
    for (source, retry, reset, payload) in [
        ("retry-after", response["retryAfter"].as_str(), None, ""),
        ("rate-limit-reset", None, response["rateLimitReset"].as_str(), ""),
        ("body", None, None, body),
    ] {
        if retry.is_none() && reset.is_none() && payload.is_empty() { continue; }
        if let Some(secs) = parse_retry_after_secs(retry, reset, payload, now_secs).filter(|s| *s > 0) {
            return Some((secs.min(604_800) * 1_000, source));
        }
    }
    None
}

impl SiteHttpDiag {
    fn response_context(reply: &Value, route_start: Option<String>, wait_source: Option<&str>) -> Self {
        let route_end = crate::ech_desktop::diagnostic_route().filter(|end| route_start.as_ref() != Some(end));
        Self {
            response_source: reply["responseSource"].as_str()
                .filter(|s| matches!(*s, "target" | "csrf" | "local" | "guest")).map(str::to_owned),
            target_dispatched: reply["targetDispatched"].as_bool(),
            shared_csrf: reply["responseSource"] == "csrf" && reply["sharedCsrf"] == true,
            rate_limit_reset: reply["rateLimitReset"].as_str().filter(|s| !s.is_empty()).map(str::to_owned),
            wait_source: wait_source.map(str::to_owned),
            route_start,
            route_end,
            ..Default::default()
        }
    }
}

// The JS bridge may have skipped the CSRF lookup locally. Never penalize
// the shared rate limiter or count this as another response from the site.
fn local_csrf_cooldown(reply: &Value) -> Option<SiteHttpResponse> {
    if reply["status"] != 429 || reply["localCooldown"] != true {
        return None;
    }
    Some(SiteHttpResponse {
        status: 429,
        body: reply["body"].as_str().unwrap_or_default().to_owned(),
        is_challenge: false,
        is_unauthenticated: false,
        rate_limited_ms: None,
        diag: Some(SiteHttpDiag {
            response_source: Some("local".into()),
            target_dispatched: Some(false),
            local_cooldown: true,
            ..Default::default()
        }),
    })
}

fn login_preflight_needs_verification(status: u16, challenged: bool) -> Result<bool, &'static str> {
    match (status, challenged) {
        (429, _) => Err("站点请求较频繁，请稍后再试"),
        (_, true) => Ok(true),
        (200..=299, false) => Ok(false),
        (0, false) => Err("连接站点失败，请检查网络后重试"),
        _ => Err("站点暂时无法准备登录会话，请稍后再试"),
    }
}

impl SiteHttpResponse {
    #[allow(dead_code)]
    fn cooldown(remaining_ms: u64) -> Self {
        Self {
            status: 429,
            body: r#"{"errors":["请求较频繁，请稍后再试"],"localCooldown":true}"#.into(),
            is_challenge: false,
            is_unauthenticated: false,
            rate_limited_ms: Some(remaining_ms),
            diag: Some(SiteHttpDiag { local_cooldown: true, ..Default::default() }),
        }
    }

    fn challenge_backoff() -> Self {
        Self {
            status: 429,
            body: "站点安全检查返回 HTTP 429，可直接重试".into(),
            is_challenge: true,
            is_unauthenticated: false,
            rate_limited_ms: None,
            diag: Some(SiteHttpDiag { local_cooldown: true, is_challenge_429: true, ..Default::default() }),
        }
    }
}

#[derive(Clone, Default)]
struct PendingRsaGrant {
    private_base64: String,
    nonce: String,
    created_at_ms: u64,
}

#[derive(Clone, Copy)]
enum SiteWindow<'a> {
    Verification,
    Login,
    Otp(&'a str),
    ImportedAccount(&'a str),
}

// The login probe can contain an account, the CSRF token and a navigation nonce.
// Only fixed phase names and bounded numeric/enum fields may enter diagnostics.
fn login_observation(page: &Value) -> &'static str {
    match page["state"].as_str() {
        Some("login") if page["challengePage"] == true => "login_challenge",
        Some("login") => "login",
        Some("challenge") => "interstitial",
        Some("lookupChallenge") => "lookup_challenge",
        Some("ready") => "identity_ready",
        Some("guest") => "guest",
        Some("waiting") if page["rateLimitAttempt"].is_number() => "lookup_limited",
        Some("waiting") => "lookup_pending",
        Some("denied") => "lookup_denied",
        Some("error") => "lookup_error",
        _ if page.is_null() => "previous_document",
        _ => "awaiting_login",
    }
}

fn site_window_evidence(status: &Value, probe: &Value) -> Value {
    let source = probe["waitSource"].as_str()
        .filter(|s| matches!(*s, "retry-after" | "rate-limit-reset" | "body" | "local"));
    json!({
        "http": status["mainFrameStatus"].as_u64().filter(|code| (100..=599).contains(code)),
        "mainFrameChallenge": status["mainFrameChallenge"].as_bool(),
        "loading": status["loading"].as_bool(),
        "committed": status["originCommitted"].as_bool(),
        "subframeAllowed": status["subframeAllowed"].as_u64(),
        "subframeBlocked": status["subframeBlocked"].as_u64(),
        "waitSource": source,
        "waitMs": source.and_then(|_| probe["waitMs"].as_u64()).filter(|v| *v <= 604_800_000),
    })
}

struct ConfirmedGuestSession {
    generation: u64,
    navigation: u64,
    identity: (String, Option<String>),
    // Non-empty SHA-256 digests of `_t` cookies verified to exist in the browser store when expiry was observed.
    // A missing/empty `_t` in the browser cookie store can NEVER prove official server-side session expiry.
    browser_token: Vec<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SessionProbeOutcome {
    Authenticated { username: String, user_id: Option<i64> },
    ConfirmedGuest,
    Unknown(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FallbackRescueDecision {
    Recovered { username: String },
    ConfirmedGuest,
    PreserveAndBackoff(&'static str),
}

enum SiteWindowResult {
    Completed,
    OriginReachedWithoutChallenge,
    Closed,
    SessionExpired(ConfirmedGuestSession),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LoginProbeRecoveryAction {
    Continue,
    NavigateToLoginInPlace { notice: &'static str },
    ReloadInPlace { notice: &'static str },
    Fail(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UnchallengedVerifyOriginDecision {
    /// JSON `/session/csrf.json` probe succeeded (200..300 JSON, non-challenge) -> treat connection as restored & complete.
    CompleteAsHealthyApi,
    /// JSON `/session/csrf.json` hit CF challenge (403/429/503 challenge) and `/challenge` was not yet attempted -> escalate once to `/challenge`.
    EscalateToChallengeRoute,
    /// `/challenge` was already attempted (or probe failed without challenge) -> report honest unchallenged origin.
    ReportOriginWithoutChallenge,
}

pub(crate) fn decide_unchallenged_verify_origin_action(
    probe_status: u16,
    probe_challenged: bool,
    probe_has_json_csrf: bool,
    challenge_route_attempted: bool,
) -> UnchallengedVerifyOriginDecision {
    if !probe_challenged && (200..300).contains(&probe_status) && probe_has_json_csrf {
        UnchallengedVerifyOriginDecision::CompleteAsHealthyApi
    } else if probe_challenged && !challenge_route_attempted {
        UnchallengedVerifyOriginDecision::EscalateToChallengeRoute
    } else {
        UnchallengedVerifyOriginDecision::ReportOriginWithoutChallenge
    }
}

type BootstrapKey = (u64, u64);
const BOOTSTRAP_FAILURE_COALESCE: Duration = Duration::from_secs(4);
const BOOTSTRAP_BG_FAILURE_COALESCE: Duration = Duration::from_secs(45);
const BOOTSTRAP_NON_INTERACTIVE_CHALLENGE_WAIT_MS: u64 = 3_000;
const BOOTSTRAP_VISIBLE_WIDGET_CHALLENGE_WAIT_MS: u64 = 900;

struct BootstrapResult {
    finished_at: Instant,
    result: Result<(), String>,
}

#[derive(Default)]
struct BootstrapFlight {
    result: OnceCell<BootstrapResult>,
}

type BootstrapTicket = (BootstrapKey, Arc<BootstrapFlight>);

#[derive(Default)]
struct BootstrapFlights(StdMutex<Option<BootstrapTicket>>);

impl BootstrapFlights {
    #[cfg(test)]
    fn join(&self, key: BootstrapKey, explicit_retry: bool, now: Instant) -> Arc<BootstrapFlight> {
        self.join_with_lane(key, explicit_retry, false, now)
    }

    fn join_with_lane(
        &self,
        key: BootstrapKey,
        explicit_retry: bool,
        is_background: bool,
        now: Instant,
    ) -> Arc<BootstrapFlight> {
        let coalesce = if is_background {
            BOOTSTRAP_BG_FAILURE_COALESCE
        } else {
            BOOTSTRAP_FAILURE_COALESCE
        };
        let mut slot = self.0.lock().unwrap();
        if let Some((active_key, active)) = slot.as_ref() {
            if *active_key == key && active.result.get().is_none_or(|round| {
                !explicit_retry && round.result.is_err() &&
                    now.saturating_duration_since(round.finished_at) < coalesce
            }) {
                return Arc::clone(active);
            }
        }
        let flight = Arc::new(BootstrapFlight::default());
        *slot = Some((key, Arc::clone(&flight)));
        flight
    }
}

// WebView2's Unknown is a real failure with value zero when IsSuccess is false.
// Reserve a distinct value for a new navigation or a received HTTP response.
#[cfg(any(windows, test))]
pub(crate) const NO_NAVIGATION_ERROR: i32 = -1;

#[cfg(any(windows, test))]
pub(crate) fn windows_navigation_notice(code: i32, stage: Option<&str>) -> String {
    if code == NO_NAVIGATION_ERROR { return String::new(); }
    if matches!(code, 0 | 9) {
        let reason = if code == 9 { "连接中断" } else { "连接未完成" };
        let action = if stage.is_some() { "请检查系统代理后重试" } else { "请检查网络后重试" };
        return format!("{reason}，{action}（WebView2 {code}）");
    }
    format!("WebView2 导航失败 ({code})")
}

fn bootstrap_navigation_error(status: &Value) -> Option<&str> {
    status.get("error").and_then(Value::as_str).filter(|error| !error.trim().is_empty())
}

struct SessionRecoveryResult {
    key: [u8; 32],
    finished: Instant,
    recovered: bool,
}

#[derive(Deserialize)]
pub struct ExpectedSession {
    username: String,
    generation: u64,
}

impl ExpectedSession {
    fn check(&self, state: &PersistedState, generation: u64) -> Result<(), String> {
        if state.account_change_pending || self.generation != generation || self.username.is_empty()
            || !state.current_user.as_ref().is_some_and(|u| u.username == self.username)
        {
            return Err("账号已切换，发送已取消".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VerifyPollStepEvaluation {
    pub connection_result: Option<bool>,
    pub saw_challenge: bool,
    pub challenge_active: bool,
    pub observation: &'static str,
}

pub struct BridgeEngine {
    pub state: StdMutex<PersistedState>,
    bootstrap_lock: Mutex<()>,
    bootstrap_flights: BootstrapFlights,
    bootstrap_route_generation: AtomicU64,
    session_recovery: Mutex<Option<SessionRecoveryResult>>,
    cookie_lock: Mutex<()>,
    startup_clearance: OnceCell<()>,
    verify_lock: Mutex<()>,
    account_lock: RwLock<()>,
    nav_lock: RwLock<()>,
    priority_gate: PriorityGate,
    total_media_sem: Semaphore,
    avatar_sem: Semaphore,
    emoji_sem: Semaphore,
    media_sem: Semaphore,
    sliding_pacer: StdMutex<SlidingWindowPacer>,
    ech_micro_pacer: StdMutex<EchDirectMicroPacer>,
    api_pacer: StdMutex<AdaptiveTokenBucket>,
    media_pacer: StdMutex<AdaptiveTokenBucket>,
    active_fg_requests: AtomicUsize,
    session_generation: AtomicU64,
    nav_nonce_seq: AtomicU64,
    warmup_spawned: AtomicBool,
    inner: StdMutex<BridgeRuntime>,
    verify_coord: Arc<StdMutex<VerifyCoordinator>>,
    cf_authority: StdMutex<CfClearanceAuthority>,
    cf_429_classifier: StdMutex<Cf429AdaptiveClassifier>,
    bg_challenge_tracker: StdMutex<BackgroundChallengeTracker>,
    challenge_loop_detector: StdMutex<ChallengeLoopDetector>,
    last_loop_hint_visible: AtomicBool,
    media_cache: StdMutex<MediaCacheState>,
    media_inflight: StdMutex<HashMap<String, Arc<tokio::sync::watch::Sender<Option<Result<ForumMediaPayload, String>>>>>>,
    verify_event_notify: Notify,
}

struct FgRequestGuard<'a>(&'a AtomicUsize);
impl<'a> FgRequestGuard<'a> {
    fn enter(counter: &'a AtomicUsize) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter)
    }
}
impl Drop for FgRequestGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

struct VerifyingFlagGuard<'a>(&'a StdMutex<BridgeRuntime>);
impl<'a> VerifyingFlagGuard<'a> {
    fn enter(inner: &'a StdMutex<BridgeRuntime>, login: bool) -> Self {
        {
            let mut rt = inner.lock().unwrap();
            rt.verifying = true;
            rt.login_window_open = login;
            rt.origin_ready = false;
            rt.bootstrap_challenged = false;
            rt.bg_challenge_until = None;
        }
        Self(inner)
    }
}
impl Drop for VerifyingFlagGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut rt) = self.0.lock() {
            rt.verifying = false;
            rt.login_window_open = false;
        }
    }
}

const MAX_NATIVE_DIAG_RING_ENTRIES: usize = 300;
static NATIVE_DIAG_RING: OnceLock<StdMutex<VecDeque<String>>> = OnceLock::new();
#[cfg(test)]
pub(crate) static NATIVE_DIAG_RING_TEST_LOCK: StdMutex<()> = StdMutex::new(());

fn is_secret_value_delim(c: char) -> bool {
    matches!(
        c,
        ';' | '&' | ' ' | '\t' | '"' | '\'' | ',' | ')' | ']' | '}' | '|'
    )
}

fn is_path_segment_delim(c: char) -> bool {
    matches!(
        c,
        '/' | '\\' | ' ' | '\t' | '"' | '\'' | ';' | ',' | ')' | ']' | '}' | '|'
    )
}

fn redact_header_secrets_ci(input: &str) -> String {
    const HEADERS: &[&str] = &[
        "authorization:",
        "user-api-key:",
        "x-csrf-token:",
        "set-cookie:",
        "cookie:",
    ];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while cursor < input.len() {
        let mut next_match: Option<(usize, usize, bool)> = None;
        for &hdr in HEADERS {
            let mut search_from = cursor;
            while let Some(rel) = lower[search_from..].find(hdr) {
                let pos = search_from + rel;
                let boundary_ok = pos == 0
                    || (!bytes[pos - 1].is_ascii_alphanumeric()
                        && bytes[pos - 1] != b'-'
                        && bytes[pos - 1] != b'_');
                if boundary_ok {
                    let is_auth = hdr == "authorization:";
                    if next_match.is_none_or(|(best_pos, _, _)| pos < best_pos) {
                        next_match = Some((pos, hdr.len(), is_auth));
                    }
                    break;
                }
                search_from = pos + 1;
            }
        }

        let Some((pos, key_len, is_auth)) = next_match else {
            out.push_str(&input[cursor..]);
            break;
        };

        out.push_str(&input[cursor..pos + key_len]);
        let mut val_start = pos + key_len;
        while val_start < bytes.len() && matches!(bytes[val_start], b' ' | b'\t') {
            out.push(bytes[val_start] as char);
            val_start += 1;
        }
        let mut quote_char: Option<u8> = None;
        if val_start < bytes.len() && matches!(bytes[val_start], b'"' | b'\'') {
            quote_char = Some(bytes[val_start]);
            out.push(bytes[val_start] as char);
            val_start += 1;
        }
        let rest = &input[val_start..];
        let mut consume_from = val_start;
        if is_auth {
            let rest_lower = &lower[val_start..];
            for scheme in ["bearer ", "basic ", "token "] {
                if rest_lower.starts_with(scheme) {
                    let mut after_scheme = val_start + scheme.len();
                    while after_scheme < bytes.len() && matches!(bytes[after_scheme], b' ' | b'\t')
                    {
                        after_scheme += 1;
                    }
                    consume_from = after_scheme;
                    break;
                }
            }
        }
        let token_rest = &input[consume_from..];
        let token_end_rel = if let Some(q) = quote_char {
            token_rest
                .find(|c: char| (c as u32) == (q as u32) || is_secret_value_delim(c))
                .unwrap_or(token_rest.len())
        } else {
            token_rest
                .find(is_secret_value_delim)
                .unwrap_or(token_rest.len())
        };
        let val_end = consume_from + token_end_rel;
        if val_end > val_start {
            out.push_str("<REDACTED>");
            cursor = val_end;
        } else if !rest.is_empty() {
            cursor = val_start;
        } else {
            cursor = input.len();
        }
    }
    out
}

fn redact_bearer_tokens_ci(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while let Some(rel) = lower[cursor..].find("bearer") {
        let pos = cursor + rel;
        let before_ok = pos == 0
            || (!bytes[pos - 1].is_ascii_alphanumeric()
                && bytes[pos - 1] != b'_'
                && bytes[pos - 1] != b'-');
        let after = pos + "bearer".len();
        let has_ws = after < bytes.len() && matches!(bytes[after], b' ' | b'\t');
        if !before_ok || !has_ws {
            out.push_str(&input[cursor..after]);
            cursor = after;
            continue;
        }
        let mut tok_start = after;
        while tok_start < bytes.len() && matches!(bytes[tok_start], b' ' | b'\t') {
            tok_start += 1;
        }
        let tok_rest = &input[tok_start..];
        let tok_len = tok_rest
            .find(is_secret_value_delim)
            .unwrap_or(tok_rest.len());
        if tok_len == 0 {
            out.push_str(&input[cursor..tok_start]);
            cursor = tok_start;
            continue;
        }
        out.push_str(&input[cursor..tok_start]);
        out.push_str("<REDACTED>");
        cursor = tok_start + tok_len;
    }
    out.push_str(&input[cursor..]);
    out
}

fn redact_cookie_kv_ci(input: &str) -> String {
    const KEYS: &[&str] = &[
        "_t=",
        "_rt=",
        "_forum_session=",
        "cf_clearance=",
        "__cf_bm=",
        "authentication_data=",
    ];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while cursor < input.len() {
        let mut next_match: Option<(usize, usize)> = None;
        for &key in KEYS {
            let mut search_from = cursor;
            while let Some(rel) = lower[search_from..].find(key) {
                let pos = search_from + rel;
                let boundary_ok = pos == 0
                    || (!bytes[pos - 1].is_ascii_alphanumeric() && bytes[pos - 1] != b'_');
                if boundary_ok {
                    if next_match.is_none_or(|(best_pos, _)| pos < best_pos) {
                        next_match = Some((pos, key.len()));
                    }
                    break;
                }
                search_from = pos + 1;
            }
        }

        let Some((pos, key_len)) = next_match else {
            out.push_str(&input[cursor..]);
            break;
        };

        let val_start = pos + key_len;
        let rest = &input[val_start..];
        let end_rel = rest.find(is_secret_value_delim).unwrap_or(rest.len());
        out.push_str(&input[cursor..val_start]);
        out.push_str("<REDACTED>");
        cursor = val_start + end_rel;
    }
    out
}

fn is_b64url_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

fn redact_jwts(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while let Some(rel) = input[cursor..].find("eyJ") {
        let pos = cursor + rel;
        let boundary_ok = pos == 0 || !is_b64url_byte(bytes[pos - 1]);
        if !boundary_ok {
            out.push_str(&input[cursor..pos + 3]);
            cursor = pos + 3;
            continue;
        }
        let mut i = pos;
        while i < bytes.len() && is_b64url_byte(bytes[i]) {
            i += 1;
        }
        let seg1_len = i - pos;
        if seg1_len >= 6 && i < bytes.len() && bytes[i] == b'.' {
            let seg2_start = i + 1;
            let mut j = seg2_start;
            while j < bytes.len() && is_b64url_byte(bytes[j]) {
                j += 1;
            }
            let seg2_len = j - seg2_start;
            if seg2_len >= 6 && j < bytes.len() && bytes[j] == b'.' {
                let seg3_start = j + 1;
                let mut k = seg3_start;
                while k < bytes.len() && is_b64url_byte(bytes[k]) {
                    k += 1;
                }
                let seg3_len = k - seg3_start;
                if seg3_len >= 4 {
                    out.push_str(&input[cursor..pos]);
                    out.push_str("<REDACTED_JWT>");
                    cursor = k;
                    continue;
                }
            }
        }
        out.push_str(&input[cursor..pos + 3]);
        cursor = pos + 3;
    }
    out.push_str(&input[cursor..]);
    out
}

fn is_email_local_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'%' | b'+' | b'-')
}

fn is_email_domain_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')
}

fn is_valid_email_domain(domain: &str) -> bool {
    if !domain.contains('.') || domain.starts_with('.') || domain.ends_with('.') {
        return false;
    }
    let mut tld = "";
    for label in domain.split('.') {
        if label.is_empty() || label.starts_with('-') || label.ends_with('-') {
            return false;
        }
        tld = label;
    }
    tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic())
}

fn redact_emails(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let mut search = 0usize;

    while let Some(rel) = input[search..].find('@') {
        let at = search + rel;
        let mut local_start = at;
        while local_start > cursor && is_email_local_byte(bytes[local_start - 1]) {
            local_start -= 1;
        }
        while local_start < at && bytes[local_start] == b'.' {
            local_start += 1;
        }
        let mut dom_end = at + 1;
        while dom_end < bytes.len() && is_email_domain_byte(bytes[dom_end]) {
            dom_end += 1;
        }
        while dom_end > at + 1 && bytes[dom_end - 1] == b'.' {
            dom_end -= 1;
        }
        let local_ok = local_start < at && bytes[at - 1] != b'.';
        let domain = &input[at + 1..dom_end];
        if local_ok && is_valid_email_domain(domain) {
            out.push_str(&input[cursor..local_start]);
            out.push_str("<REDACTED_EMAIL>");
            cursor = dom_end;
            search = dom_end;
        } else {
            search = at + 1;
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn redact_os_home_paths_ci(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while cursor < input.len() {
        let mut next_match: Option<(usize, usize)> = None;

        for prefix in ["/users/", "/home/"] {
            let mut search_from = cursor;
            while let Some(rel) = lower[search_from..].find(prefix) {
                let pos = search_from + rel;
                let boundary_ok =
                    pos == 0 || (!bytes[pos - 1].is_ascii_alphanumeric() && bytes[pos - 1] != b'_');
                if boundary_ok {
                    if next_match.is_none_or(|(best, _)| pos < best) {
                        next_match = Some((pos, prefix.len()));
                    }
                    break;
                }
                search_from = pos + 1;
            }
        }

        for win_prefix in [":\\users\\", ":/users/"] {
            let mut search_from = cursor;
            while let Some(rel) = lower[search_from..].find(win_prefix) {
                let colon_pos = search_from + rel;
                if colon_pos >= 1 && bytes[colon_pos - 1].is_ascii_alphabetic() {
                    let drive_pos = colon_pos - 1;
                    let boundary_ok = drive_pos == 0
                        || (!bytes[drive_pos - 1].is_ascii_alphanumeric()
                            && bytes[drive_pos - 1] != b'_');
                    if boundary_ok {
                        if next_match.is_none_or(|(best, _)| drive_pos < best) {
                            next_match = Some((drive_pos, 1 + win_prefix.len()));
                        }
                        break;
                    }
                }
                search_from = colon_pos + 1;
            }
        }

        let Some((pos, prefix_len)) = next_match else {
            out.push_str(&input[cursor..]);
            break;
        };

        let seg_start = pos + prefix_len;
        let rest = &input[seg_start..];
        let seg_len = rest.find(is_path_segment_delim).unwrap_or(rest.len());
        out.push_str(&input[cursor..seg_start]);
        if seg_len > 0 {
            out.push_str("<USER>");
            cursor = seg_start + seg_len;
        } else {
            cursor = seg_start;
        }
    }
    out
}

pub(crate) fn redact_native_diag_fragment(raw: &str) -> String {
    let normalized = raw.replace('\r', " ").replace('\n', " ");
    let step1 = redact_header_secrets_ci(&normalized);
    let step2 = redact_bearer_tokens_ci(&step1);
    let step3 = redact_cookie_kv_ci(&step2);
    let step4 = redact_jwts(&step3);
    let step5 = redact_emails(&step4);
    redact_os_home_paths_ci(&step5)
}

fn format_native_diag_line(
    level: &str,
    category: &str,
    tag: &str,
    summary: &str,
    detail: Option<&str>,
) -> String {
    let ts = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let safe_summary = redact_native_diag_fragment(summary);
    let mut line = format!("[{ts}] [{level}] [{category}/{tag}] {safe_summary}");
    if let Some(d) = detail.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_detail = redact_native_diag_fragment(d);
        line.push_str(" | ");
        line.push_str(&safe_detail);
    }
    if line.chars().count() > 600 {
        line = line.chars().take(600).collect::<String>() + "…";
    }
    line
}

pub(crate) fn record_native_diag_ring(
    level: &str,
    category: &str,
    tag: &str,
    summary: &str,
    detail: Option<&str>,
) {
    let ring = NATIVE_DIAG_RING
        .get_or_init(|| StdMutex::new(VecDeque::with_capacity(MAX_NATIVE_DIAG_RING_ENTRIES)));
    let line = format_native_diag_line(level, category, tag, summary, detail);
    if let Ok(mut guard) = ring.lock() {
        while guard.len() >= MAX_NATIVE_DIAG_RING_ENTRIES {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

/// Non-blocking variant of `record_native_diag_ring` for panic hooks and `log::Log` callbacks:
/// uses `try_lock()` so a panic or warning occurring while the current thread already holds
/// `NATIVE_DIAG_RING` can never self-deadlock.
pub(crate) fn try_record_native_diag_ring(
    level: &str,
    category: &str,
    tag: &str,
    summary: &str,
    detail: Option<&str>,
) -> bool {
    let ring = NATIVE_DIAG_RING
        .get_or_init(|| StdMutex::new(VecDeque::with_capacity(MAX_NATIVE_DIAG_RING_ENTRIES)));
    let line = format_native_diag_line(level, category, tag, summary, detail);
    match ring.try_lock() {
        Ok(mut guard) => {
            while guard.len() >= MAX_NATIVE_DIAG_RING_ENTRIES {
                guard.pop_front();
            }
            guard.push_back(line);
            true
        }
        Err(_) => false,
    }
}

#[cfg(test)]
pub(crate) fn lock_native_diag_ring_for_test() -> std::sync::MutexGuard<'static, VecDeque<String>> {
    NATIVE_DIAG_RING
        .get_or_init(|| StdMutex::new(VecDeque::with_capacity(MAX_NATIVE_DIAG_RING_ENTRIES)))
        .lock()
        .unwrap()
}

pub(crate) fn snapshot_native_diag_ring() -> Vec<String> {
    NATIVE_DIAG_RING
        .get()
        .and_then(|ring| ring.lock().ok())
        .map(|guard| guard.iter().cloned().collect())
        .unwrap_or_default()
}

pub(crate) fn clear_native_diag_ring() {
    if let Some(ring) = NATIVE_DIAG_RING.get() {
        if let Ok(mut guard) = ring.lock() {
            guard.clear();
        }
    }
}

pub(crate) fn emit_diag(
    app: &AppHandle,
    level: &str,
    category: &str,
    tag: &str,
    summary: &str,
    detail: Option<&str>,
) {
    record_native_diag_ring(level, category, tag, summary, detail);
    let safe_summary = redact_native_diag_fragment(summary);
    let mut payload = json!({
        "level": level,
        "category": category,
        "tag": tag,
        "summary": safe_summary
    });
    if let Some(d) = detail.map(str::trim).filter(|s| !s.is_empty()) {
        payload["detail"] = json!(redact_native_diag_fragment(d));
    }
    let _ = app.emit("lindo://diag-event", payload);
}

pub const QR_LOGIN_CURRENT_VERSION: u32 = 2;
pub const QR_LOGIN_APPLICATION_NAME: &str = "Lindo QR Login";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrLoginPayload {
    pub version: u32,
    pub api_key: String,
    pub otp: String,
    pub username: String,
    pub expires_at_epoch_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrLoginGrantDto {
    pub uri: String,
    pub username: String,
    pub expires_at_epoch_ms: u64,
}

fn percent_encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn percent_decode_query_val(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn encode_qr_login_uri(
    api_key: &str,
    otp: &str,
    username: &str,
    expires_at_epoch_ms: u64,
) -> String {
    format!(
        "lindo://qr-login?v={}&k={}&o={}&u={}&exp={}",
        QR_LOGIN_CURRENT_VERSION,
        percent_encode_component(api_key),
        percent_encode_component(otp),
        percent_encode_component(username),
        expires_at_epoch_ms
    )
}

fn extract_qr_scheme_and_action(uri: &url::Url) -> (String, String) {
    let scheme = uri.scheme().to_ascii_lowercase();
    let host = uri.host_str().unwrap_or("").to_ascii_lowercase();
    let action = if !host.is_empty() {
        host
    } else {
        uri.path()
            .trim_matches('/')
            .split('/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    (scheme, action)
}

pub fn is_qr_login_uri(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(uri) = url::Url::parse(trimmed) else {
        return false;
    };
    let (scheme, action) = extract_qr_scheme_and_action(&uri);
    scheme == "lindo" && action == "qr-login"
}

pub fn parse_qr_login_uri(raw: &str, now_ms: u64) -> Result<QrLoginPayload, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("无效的登录二维码".to_string());
    }
    let Ok(uri) = url::Url::parse(trimmed) else {
        return Err("无效的登录二维码".to_string());
    };
    let (scheme, action) = extract_qr_scheme_and_action(&uri);
    if scheme != "lindo" || action != "qr-login" {
        return Err("不是 Lindo 登录二维码".to_string());
    }
    let mut params = HashMap::new();
    if let Some(raw_query) = uri.query() {
        for part in raw_query.split('&') {
            if let Some((k, v)) = part.split_once('=') {
                if !k.is_empty() {
                    params.insert(percent_decode_query_val(k), percent_decode_query_val(v));
                }
            }
        }
    }
    let Some(version) = params
        .get("v")
        .and_then(|s| s.trim().parse::<u32>().ok())
    else {
        return Err("无效的登录二维码".to_string());
    };
    if version != QR_LOGIN_CURRENT_VERSION {
        return Err("二维码版本不受支持，请升级客户端".to_string());
    }
    let api_key = params
        .get("k")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let otp = params
        .get("o")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let username = params
        .get("u")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let exp_raw = params.get("exp").map(|s| s.trim()).unwrap_or("");
    let exp_parsed = if exp_raw.is_empty() {
        Some(0i64)
    } else {
        exp_raw.parse::<i64>().ok()
    };
    let Some(exp_val) = exp_parsed.filter(|&v| v >= 0) else {
        return Err("无效的登录二维码".to_string());
    };
    if api_key.is_empty() || otp.is_empty() {
        return Err("无效的登录二维码".to_string());
    }
    let exp_ms = exp_val as u64;
    if exp_ms > 0 && now_ms > exp_ms {
        return Err("登录二维码已过期，请重新生成".to_string());
    }
    Ok(QrLoginPayload {
        version,
        api_key,
        otp,
        username,
        expires_at_epoch_ms: exp_ms,
    })
}

/// In-memory observations from the WebView cookie store at the reply URL.
#[derive(Clone)]
struct ReplySessionSnapshot {
    window: String,
    generation: u64,
    cookies: Option<HashMap<String, Vec<Vec<u8>>>>,
}

fn reply_cookie_digests(result: &Value) -> Option<HashMap<String, Vec<Vec<u8>>>> {
    use sha2::{Digest, Sha256};
    let mut digests: HashMap<String, Vec<Vec<u8>>> = HashMap::new();
    for c in result["cookies"].as_array()? {
        let Some(name) = c["name"].as_str() else { continue; };
        if !matches!(name, "_t" | "_forum_session" | "_rt" | "cf_clearance") { continue; }
        let domain = c["domain"].as_str().unwrap_or("linux.do").trim_start_matches('.');
        let path = c["path"].as_str().unwrap_or("/");
        if domain != "linux.do" || !(path == "/" || path == "/posts.json") { continue; }
        if let Some(value) = c["value"].as_str().filter(|v| !v.is_empty()) {
            digests.entry(name.to_owned()).or_default().push(Sha256::digest(value.as_bytes()).to_vec());
        }
    }
    for values in digests.values_mut() { values.sort(); }
    Some(digests)
}

struct BridgeRuntime {
    last_user_window: Option<ReplySessionSnapshot>,
    initialized: bool,
    origin_ready: bool,
    bootstrap_challenged: bool,
    pending_interactive_challenge: bool,
    ui_composer_open: bool,
    ui_ime_composing: bool,
    ui_last_typing_at_ms: u64,
    ui_document_visible: bool,
    bridge_ua: String,
    last_seeded_token: String,
    // Generation-scoped fallback `_t` preserved when an existing browser cookie differs from persisted state
    // (e.g. switching between regular/preview/christmas builds on macOS), tested once before ever expiring.
    fallback_t_token: Option<(u64, String)>,
    last_challenge_url: Option<String>,
    last_cookie_sync: Option<Instant>,
    last_login_at: Option<Instant>,
    browser_login_proof: Option<([u8; 32], Instant)>,
    last_expiry_check: Option<([u8; 32], Instant)>,
    rate_limit_until: Option<Instant>,
    background_read_wait_until: Option<Instant>,
    last_passive_poll: Option<Instant>,
    upload_wait_until: Option<Instant>,
    rate_limit_epoch: u64,
    fg_challenge_until: Option<Instant>,
    fg_challenge_operation: Option<u64>,
    early_retry_until: Option<Instant>,
    uncertain_session: Option<([u8; 32], Instant)>,
    bg_challenge_until: Option<Instant>,
    post_verify_bg_quiet_until: Option<Instant>,
    media_cooldown_until: Option<Instant>,
    challenge_429_streak: u32,
    cf_attention_notified: bool,
    verifying: bool,
    login_window_open: bool,
    has_browser_rt_cookie: bool,
    pending_verified_csrf: Option<(String, String)>,
    pending_rsa: Option<PendingRsaGrant>,
    consumed_nonces: Vec<String>,
}

impl BridgeRuntime {
    // Only optional refreshes share this interval. Autocomplete, explicit
    // reads and writes (including chat receipts) keep their usual priority.
    fn is_passive_poll(background: bool, method: &str, url: &str) -> bool {
        if !background { return false; }
        let Some(path) = url.strip_prefix("https://linux.do/") else { return false };
        let path = path.split(['?', '#']).next().unwrap_or_default();
        if method == "POST" { return matches!(path, "topics/timings" | "drafts.json"); }
        method == "GET" && (matches!(path,
            "latest.json" | "new.json" | "unread.json" | "session/current.json"
            | "notifications.json" | "chat/api/me/channels")
            || (path.starts_with("t/") && path.ends_with("/posts.json")))
    }

    fn passive_poll_wait(&self, now: Instant) -> Duration {
        self.last_passive_poll.map_or(Duration::ZERO, |last| {
            (last + Duration::from_millis(500)).saturating_duration_since(now)
        })
    }

    fn record_wait(&mut self, now: Instant, ms: u64, background: bool, upload: bool) {
        let wait = Duration::from_millis(ms);
        let slot = if background { &mut self.background_read_wait_until }
            else if upload { &mut self.upload_wait_until }
            else { return self.extend_rate_limit(now, wait); };
        let until = now + wait;
        *slot = Some(slot.map_or(until, |old| old.max(until)));
    }

    fn note_probe_fault(&mut self, evidence: &Value, now: Instant) -> bool {
        let fault = &evidence["fault"];
        let status = fault["status"].as_u64().unwrap_or_default();
        let challenge = fault["challenge"].as_str().is_some_and(|v| v.eq_ignore_ascii_case("challenge"))
            || fault["htmlChallenge"] == true;
        if status != 429 && !challenge { return false; }
        let wait = server_wait_hint(fault, (now_epoch_ms() / 1000) as i64);
        if let Some((ms, _)) = wait { self.record_wait(now, ms, true, false); }
        if challenge {
            self.pause_background(now + Duration::from_secs(30));
        } else if wait.is_none() {
            self.record_wait(now, 30_000, true, false);
        }
        true
    }

    fn pause_background(&mut self, until: Instant) {
        self.bg_challenge_until = Some(self.bg_challenge_until.map_or(until, |old| old.max(until)));
    }

    fn writes_paused(&self, key: Option<[u8; 32]>, now: Instant) -> bool {
        self.uncertain_session.is_some_and(|(owner, until)| key == Some(owner) && now < until)
    }

    // Called exactly once per logical request. A second click in the same
    // challenge window cannot acquire a second early dispatch.
    fn claim_retry(&mut self, now: Instant, operation: Option<u64>, requested: bool) -> bool {
        if !requested || self.rate_limit_response(now).is_some() { return false; }
        if self.fg_challenge_until.is_none_or(|until| now >= until) { return true; }
        if operation.is_none() || operation != self.fg_challenge_operation ||
            self.early_retry_until == self.fg_challenge_until { return false; }
        self.early_retry_until = self.fg_challenge_until;
        true
    }

    fn begin_expiry_check(&mut self, key: [u8; 32], now: Instant) -> bool {
        if self.verifying || self.last_expiry_check.is_some_and(|(previous, at)| {
            previous == key && now.saturating_duration_since(at) < Duration::from_secs(25)
        }) {
            return false;
        }
        self.last_expiry_check = Some((key, now));
        true
    }

    // A queued poll can outlive the request that started a background-only pause.
    // Keep this separate from the origin-wide server deadline and retry ownership.
    fn background_backoff(&self, now: Instant) -> Option<SiteHttpResponse> {
        if self.bg_challenge_until.is_some_and(|until| now < until) {
            return Some(SiteHttpResponse {
                status: 403,
                body: format!("{CF_CHALLENGE_PREFIX}cooldown"),
                is_challenge: true,
                is_unauthenticated: false,
                rate_limited_ms: None,
                diag: Some(SiteHttpDiag { local_cooldown: true, ..Default::default() }),
            });
        }
        let wait = self.background_read_wait_until?.checked_duration_since(now)?;
        (!wait.is_zero()).then(|| SiteHttpResponse::cooldown(wait.as_millis().max(1) as u64))
    }

    fn passive_poll_post_verify_backoff(&self, now: Instant) -> Option<SiteHttpResponse> {
        let wait = self.post_verify_bg_quiet_until?.checked_duration_since(now)?;
        (!wait.is_zero()).then(|| SiteHttpResponse::cooldown(wait.as_millis().max(1) as u64))
    }

    fn upload_backoff(&self, now: Instant) -> Option<SiteHttpResponse> {
        self.request_backoff_for(now, None).or_else(|| {
            let wait = self.upload_wait_until?.checked_duration_since(now)?;
            (!wait.is_zero()).then(|| SiteHttpResponse::cooldown(wait.as_millis().max(1) as u64))
        })
    }

    fn request_backoff_for(&self, now: Instant, operation: Option<u64>) -> Option<SiteHttpResponse> {
        self.request_backoff_for_dispatch(now, operation, false)
    }

    fn request_backoff_for_dispatch(
        &self, now: Instant, operation: Option<u64>, explicit_retry: bool,
    ) -> Option<SiteHttpResponse> {
        self.rate_limit_response(now).or_else(|| {
            // A deliberate retry can test the original read, without waking background work.
            if explicit_retry && operation.is_some() && operation == self.fg_challenge_operation {
                return None;
            }
            let remaining = self.fg_challenge_until?.checked_duration_since(now)?;
            if remaining.is_zero() { return None; }
            // A global pause blocks every request. Only the original read owns the verify action.
            Some(if operation.is_some() && operation == self.fg_challenge_operation {
                SiteHttpResponse::challenge_backoff()
            } else {
                SiteHttpResponse::cooldown(remaining.as_millis().max(1) as u64)
            })
        })
    }

    #[allow(dead_code)]
    fn rate_limit_response(&self, now: Instant) -> Option<SiteHttpResponse> {
        let remaining = self.rate_limit_until?.checked_duration_since(now)?;
        if remaining.is_zero() { return None; }
        Some(SiteHttpResponse::cooldown(remaining.as_millis().max(1) as u64))
    }

    #[allow(dead_code)]
    fn extend_rate_limit(&mut self, now: Instant, duration: Duration) {
        let until = now + duration;
        self.rate_limit_epoch = self.rate_limit_epoch.wrapping_add(1);
        self.rate_limit_until = Some(self.rate_limit_until.map_or(until, |old| old.max(until)));
    }

    fn clear_rate_limit_if_epoch(&mut self, dispatched_epoch: u64) {
        if self.rate_limit_epoch == dispatched_epoch && self.rate_limit_until.is_some() {
            self.rate_limit_epoch = self.rate_limit_epoch.wrapping_add(1);
            self.rate_limit_until = None;
        }
    }
}

impl BridgeEngine {
    pub fn new(mut initial: PersistedState) -> Arc<Self> {
        initial.retain_account_cookies();

        let saved_ua = initial.last_bridge_ua.clone();
        Arc::new(Self {
            state: StdMutex::new(initial),
            bootstrap_lock: Mutex::new(()),
            bootstrap_flights: BootstrapFlights::default(),
            bootstrap_route_generation: AtomicU64::new(0),
            session_recovery: Mutex::new(None),
            cookie_lock: Mutex::new(()),
            startup_clearance: OnceCell::new(),
            verify_lock: Mutex::new(()),
            account_lock: RwLock::new(()),
            nav_lock: RwLock::new(()),
            priority_gate: PriorityGate::new(3, 1),
            // Conservative 3-lane media concurrency (max 3 total in-flight) + AIMD media pacer so same-origin `/uploads/` never 429 JSON APIs
            total_media_sem: Semaphore::new(3),
            avatar_sem: Semaphore::new(1),
            emoji_sem: Semaphore::new(2),
            media_sem: Semaphore::new(2),
            sliding_pacer: StdMutex::new(SlidingWindowPacer::new(6, Duration::from_secs(3))),
            ech_micro_pacer: StdMutex::new(EchDirectMicroPacer::default()),
            api_pacer: StdMutex::new(AdaptiveTokenBucket::new(6.0, 2.0, 0.8, 2.0)),
            media_pacer: StdMutex::new(AdaptiveTokenBucket::new(3.0, 2.0, 0.8, 2.5)),
            active_fg_requests: AtomicUsize::new(0),
            session_generation: AtomicU64::new(1),
            nav_nonce_seq: AtomicU64::new(1),
            warmup_spawned: AtomicBool::new(false),
            inner: StdMutex::new(BridgeRuntime {
                last_user_window: None,
                initialized: false,
                origin_ready: false,
                bootstrap_challenged: false,
                pending_interactive_challenge: false,
                ui_composer_open: false,
                ui_ime_composing: false,
                ui_last_typing_at_ms: 0,
                ui_document_visible: true,
                bridge_ua: saved_ua,
                last_seeded_token: "__unseeded__".to_string(),
                fallback_t_token: None,
                last_challenge_url: None,
                last_cookie_sync: None,
                last_login_at: None,
                browser_login_proof: None,
                last_expiry_check: None,
                rate_limit_until: None,
                background_read_wait_until: None,
                last_passive_poll: None,
                upload_wait_until: None,
                rate_limit_epoch: 0,
                fg_challenge_until: None,
                fg_challenge_operation: None,
                early_retry_until: None,
                uncertain_session: None,
                bg_challenge_until: None,
                post_verify_bg_quiet_until: None,
                media_cooldown_until: None,
                challenge_429_streak: 0,
                cf_attention_notified: false,
                verifying: false,
                login_window_open: false,
                has_browser_rt_cookie: false,
                pending_verified_csrf: None,
                pending_rsa: None,
                consumed_nonces: Vec::new(),
            }),
            verify_coord: Arc::new(StdMutex::new(VerifyCoordinator::default())),
            cf_authority: StdMutex::new(CfClearanceAuthority::default()),
            cf_429_classifier: StdMutex::new(Cf429AdaptiveClassifier::default()),
            bg_challenge_tracker: StdMutex::new(BackgroundChallengeTracker::default()),
            challenge_loop_detector: StdMutex::new(ChallengeLoopDetector::default()),
            last_loop_hint_visible: AtomicBool::new(false),
            media_cache: StdMutex::new(MediaCacheState::default()),
            media_inflight: StdMutex::new(HashMap::new()),
            verify_event_notify: Notify::new(),
        })
    }

    pub fn notify_verify_event(&self) {
        self.verify_event_notify.notify_one();
    }

    pub fn spawn_warmup(self: &Arc<Self>) {
        if self.warmup_spawned.swap(true, Ordering::SeqCst) {
            return;
        }
        let eng = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            // Initialize same-origin bridge WebView without proactively hitting `/challenge`;
            // verification runs strictly on-demand when an actual foreground request encounters a real challenge
            // or when the user explicitly opens manual verification.
            let _ = eng.ensure_ready(false).await;
        });

        // Adaptive network / proxy / VPN watcher (backed off: 15–20s active, 45–60s hidden/unfocused;
        // macOS also receives instant `nw_path_monitor_t` interface/VPN callbacks).
        let eng_net = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let has_native_path_monitor = cfg!(target_os = "macos");
            let mut last_sig = crate::ech_desktop::detect_net_env().route_watch_signature();
            let mut last_probe_at = Instant::now();
            let mut pending_dns_reconcile = false;
            loop {
                let active = MAIN_WINDOW_ACTIVE.load(Ordering::Acquire);
                let delay = if pending_dns_reconcile {
                    Duration::from_millis(250)
                } else {
                    net_env_poll_interval(active, has_native_path_monitor)
                };
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = SYSTEM_DNS_CHANGED.get_or_init(Notify::new).notified() => {}
                    _ = net_env_wake().notified() => {
                        if last_probe_at.elapsed() < Duration::from_secs(5) {
                            continue;
                        }
                    }
                }
                last_probe_at = Instant::now();
                let new_sig = crate::ech_desktop::detect_net_env().route_watch_signature();
                if new_sig != last_sig {
                    last_sig = new_sig.clone();
                    if let Some(app) = GLOBAL_APP_HANDLE.get().cloned() {
                        eng_net.on_network_changed(&app, &new_sig).await;
                    } else {
                        let mode_pref = eng_net
                            .state
                            .lock()
                            .unwrap()
                            .preferences
                            .ech_routing_mode
                            .clone();
                        let mode = crate::ech_desktop::EchRoutingMode::from_pref(&mode_pref);
                        crate::ech_desktop::notify_network_route_changed();
                        let _ = crate::ech_desktop::reconcile_with_mode(mode);
                    }
                } else {
                    let mode = crate::ech_desktop::EchRoutingMode::from_pref(
                        &eng_net.state.lock().unwrap().preferences.ech_routing_mode,
                    );
                    pending_dns_reconcile = crate::ech_desktop::needs_dns_route_reconcile(mode);
                    if pending_dns_reconcile
                        && eng_net.active_fg_requests.load(Ordering::Acquire) == 0
                        && !eng_net.inner.lock().unwrap().verifying
                    {
                        if let Ok(_nav) = eng_net.nav_lock.try_write() {
                            eng_net.bootstrap_route_generation.fetch_add(1, Ordering::AcqRel);
                            let snapshot = crate::ech_desktop::reconcile_with_mode(mode);
                            let mut rt = eng_net.inner.lock().unwrap();
                            rt.origin_ready = false;
                            rt.bootstrap_challenged = false;
                            if let Some(app) = GLOBAL_APP_HANDLE.get() {
                                crate::ech_desktop::notify_ui_ech_updated(app, &snapshot);
                            }
                            pending_dns_reconcile = false;
                        }
                    }
                }
            }
        });
    }

    fn reset_network_route_state(&self, reset_cf_incumbent: bool) {
        {
            let mut rt = self.inner.lock().unwrap();
            rt.bg_challenge_until = None;
            rt.post_verify_bg_quiet_until = None;
            rt.media_cooldown_until = None;
            rt.pending_interactive_challenge = false;
        }
        self.ech_micro_pacer.lock().unwrap().reset();
        self.verify_coord.lock().unwrap().reset_on_network_change();
        self.bg_challenge_tracker.lock().unwrap().reset();
        self.challenge_loop_detector
            .lock()
            .unwrap()
            .reset_on_network_change();
        {
            let mut auth = self.cf_authority.lock().unwrap();
            if reset_cf_incumbent {
                auth.reset();
            } else {
                auth.mark_rotation_open();
            }
        }
    }

    fn current_loop_hint_context(&self) -> (String, &'static str, String) {
        let ech_snap = crate::ech_desktop::current_snapshot();
        let sig = format!(
            "{}|{}|{}|{}",
            ech_snap.tun_active,
            ech_snap.proxy_or_vpn_active,
            ech_snap.http_proxy,
            ech_snap.route_iface
        );
        let env_str = if ech_snap.upstream_fake_ip {
            "fake_ip"
        } else if ech_snap.tun_active {
            "tun"
        } else if ech_snap.proxy_or_vpn_active {
            "system_proxy"
        } else {
            "direct"
        };
        let ech_mode = self
            .state
            .lock()
            .unwrap()
            .preferences
            .ech_routing_mode
            .clone();
        (sig, env_str, ech_mode)
    }

    fn emit_challenge_loop_hint_if_changed(&self, app: &AppHandle) {
        let (sig, env_str, ech_mode) = self.current_loop_hint_context();
        let visible = self
            .challenge_loop_detector
            .lock()
            .unwrap()
            .should_show_hint(&sig, now_epoch_ms());
        let prev = self.last_loop_hint_visible.swap(visible, Ordering::AcqRel);
        if visible || prev {
            let _ = app.emit(
                "lindo://challenge-loop-hint",
                json!({
                    "visible": visible,
                    "env": env_str,
                    "echMode": ech_mode,
                }),
            );
        }
    }

    pub fn dismiss_challenge_loop_hint(&self, app: &AppHandle) {
        let (sig, env_str, ech_mode) = self.current_loop_hint_context();
        self.challenge_loop_detector
            .lock()
            .unwrap()
            .dismiss_hint(&sig, now_epoch_ms());
        self.last_loop_hint_visible.store(false, Ordering::Release);
        let _ = app.emit(
            "lindo://challenge-loop-hint",
            json!({
                "visible": false,
                "env": env_str,
                "echMode": ech_mode,
            }),
        );
    }

    /// 切网 / VPN / 系统代理切换实时自愈（由 macOS NWPathMonitor 或 Windows 代理监听驱动）：
    /// 更新连接池；保留服务端限流窗口和正在进行的人工验证。
    pub async fn on_network_changed(&self, app: &AppHandle, _signature: &str) {
        self.bootstrap_route_generation.fetch_add(1, Ordering::AcqRel);
        let prev_snap = crate::ech_desktop::current_snapshot();
        let mode_pref = self
            .state
            .lock()
            .unwrap()
            .preferences
            .ech_routing_mode
            .clone();
        let mode = crate::ech_desktop::EchRoutingMode::from_pref(&mode_pref);
        crate::ech_desktop::notify_network_route_changed();
        let ech_snap = crate::ech_desktop::reconcile_with_mode(mode);
        crate::ech_desktop::notify_ui_ech_updated(app, &ech_snap);
        let route_flipped = prev_snap.active != ech_snap.active;
        if let Ok(_guard) = self.verify_lock.try_lock() {
            self.reset_network_route_state(route_flipped);
        }
        self.emit_challenge_loop_hint_if_changed(app);
        emit_diag(
            app,
            "INFO",
            "NET",
            "NetworkChanged",
            "检测到网络或 VPN 路径切换，已同步 ECH 路由策略并清空陈旧冷却",
            Some(&ech_snap.diag_line),
        );
        // Clear JS CSRF cooldown & gently refresh `/about` only if idle and not verifying
        let idle = self.active_fg_requests.load(Ordering::Relaxed) == 0
            && !self.inner.lock().map(|rt| rt.verifying).unwrap_or(true);
        if idle {
            let _ = native_call(
                "evaluate",
                json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; window.__lindoCsrfCooldownUntil = 0; return true; })()" }),
                3,
            )
            .await;
            let _ = self.ensure_ready(true).await;
        }
    }

    pub async fn on_ech_mode_switched(&self, app: &AppHandle) {
        self.bootstrap_route_generation.fetch_add(1, Ordering::AcqRel);
        let prev_snap = crate::ech_desktop::current_snapshot();
        let mode_pref = self
            .state
            .lock()
            .unwrap()
            .preferences
            .ech_routing_mode
            .clone();
        let mode = crate::ech_desktop::EchRoutingMode::from_pref(&mode_pref);
        crate::ech_desktop::notify_network_route_changed();
        let ech_snap = crate::ech_desktop::reconcile_with_mode(mode);
        crate::ech_desktop::notify_ui_ech_updated(app, &ech_snap);
        let exit_changed = prev_snap.active != ech_snap.active
            || (!prev_snap.sticky_ip.is_empty() && prev_snap.sticky_ip != ech_snap.sticky_ip);
        if let Ok(_guard) = self.verify_lock.try_lock() {
            self.reset_network_route_state(exit_changed);
        }
        self.emit_challenge_loop_hint_if_changed(app);
        emit_diag(
            app,
            "INFO",
            "NET",
            "EchModeSwitched",
            "网络加速模式已实时生效，已清理连接池并重绑代理通道",
            Some(&ech_snap.diag_line),
        );
        let idle = self.active_fg_requests.load(Ordering::Relaxed) == 0
            && !self.inner.lock().map(|rt| rt.verifying).unwrap_or(true);
        if idle {
            let _ = native_call(
                "evaluate",
                json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; window.__lindoCsrfCooldownUntil = 0; return true; })()" }),
                3,
            )
            .await;
            let _ = self.ensure_ready(true).await;
        }
    }

    fn is_main_window_visible(&self, app: &AppHandle) -> bool {
        let doc_vis = self
            .inner
            .lock()
            .map(|rt| rt.ui_document_visible)
            .unwrap_or(true);
        let win_vis = app
            .get_webview_window("main")
            .map(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
            .unwrap_or(true);
        doc_vis && win_vis
    }

    fn ui_typing_guard_state(&self, now_ms: u64) -> (bool, bool) {
        let (composer_open, ime_composing, last_typing_ms) = self
            .inner
            .lock()
            .map(|rt| {
                (
                    rt.ui_composer_open,
                    rt.ui_ime_composing,
                    rt.ui_last_typing_at_ms,
                )
            })
            .unwrap_or((false, false, 0));
        let recent_draft_ms = self
            .state
            .lock()
            .ok()
            .and_then(|st| st.drafts.values().map(|d| d.updated_at.max(0) as u64).max())
            .unwrap_or(0);
        let latest_typing_ms = last_typing_ms.max(recent_draft_ms);
        let actively_typing = ime_composing
            || (latest_typing_ms > 0
                && now_ms.saturating_sub(latest_typing_ms) < VERIFY_TYPING_QUIET_GUARD_MS);
        (composer_open, actively_typing)
    }

    fn handle_ui_activity_event(&self, app: &AppHandle, payload: UiActivityEventPayload) {
        let now_ms = now_epoch_ms();
        let (
            composer_just_opened,
            composer_just_closed,
            window_just_became_visible,
            has_pending_interactive,
            already_notified_attention,
            is_verifying,
            boot_challenged,
        ) = {
            let mut rt = self.inner.lock().unwrap();
            let prev_composer = rt.ui_composer_open;
            let prev_visible = rt.ui_document_visible;
            if let Some(co) = payload.composer_open {
                rt.ui_composer_open = co;
            }
            if let Some(ime) = payload.ime_composing {
                rt.ui_ime_composing = ime;
            }
            if payload.typing_active == Some(true) {
                rt.ui_last_typing_at_ms = now_ms;
            }
            if let Some(vis) = payload.window_visible {
                rt.ui_document_visible = vis;
            }
            (
                !prev_composer && rt.ui_composer_open,
                prev_composer && !rt.ui_composer_open,
                !prev_visible && rt.ui_document_visible,
                rt.pending_interactive_challenge,
                rt.cf_attention_notified,
                rt.verifying,
                rt.bootstrap_challenged,
            )
        };

        let _ = boot_challenged;
        if composer_just_opened {
            if has_pending_interactive || already_notified_attention {
                self.inner.lock().unwrap().cf_attention_notified = true;
                let _ = app.emit("lindo://cf-attention-needed", true);
            }
        } else if (composer_just_closed || window_just_became_visible)
            && has_pending_interactive
            && !is_verifying
        {
            let _ = app.emit("lindo://cf-attention-needed", true);
        }
    }

    async fn sweep_auth_cookies(&self, clear_all: bool, preferred_t: Option<&str>) {
        let _ = native_call(
            "sweepAuthCookies",
            json!({
                "mode": if clear_all { "clear" } else { "dedupe" },
                "preferredT": preferred_t.unwrap_or("")
            }),
            8,
        )
        .await;
    }

    pub fn bind_app_handle(app: &AppHandle) {
        if GLOBAL_APP_HANDLE.set(app.clone()).is_ok() {
            let app_for_evt = app.clone();
            let _ = app.listen("lindo://ui-activity", move |event| {
                if let Ok(payload) = serde_json::from_str::<UiActivityEventPayload>(event.payload()) {
                    if let Some(eng) = app_for_evt.try_state::<Arc<BridgeEngine>>() {
                        eng.handle_ui_activity_event(&app_for_evt, payload);
                    }
                }
            });
        }
        #[cfg(target_os = "macos")]
        unsafe {
            lindo_bridge_set_event_callback(on_native_bridge_reply);
        }
    }

    pub async fn set_dock_badge(&self, count: i32) {
        let label = if count <= 0 {
            "".to_string()
        } else if count > 99 {
            "99+".to_string()
        } else {
            count.to_string()
        };
        let _ = native_call("setDockBadge", json!({ "label": label }), 5).await;
    }

    fn is_allowed_forum_url(url: &str) -> bool {
        url == "https://linux.do" || url.starts_with("https://linux.do/")
    }

    pub fn looks_like_challenge(body: &str) -> bool {
        if body.starts_with(CF_CHALLENGE_PREFIX) {
            return true;
        }
        let lower = body.to_lowercase();
        if lower.contains("error code: 1034") {
            return true;
        }
        (lower.contains("<html") || lower.contains("<!doctype html"))
            && (lower.contains("just a moment")
                || lower.contains("请稍候")
                || lower.contains("<title>something went wrong")
                || lower.contains("cf-turnstile")
                || lower.contains("challenges.cloudflare.com")
                || lower.contains("challenge-platform")
                || lower.contains("_cf_chl_opt"))
    }

    /// Authoritative Cloudflare challenge classifier:
    /// - `cf-mitigated: challenge` is an authoritative CF challenge signal on BOTH 403 AND 429/503 (never treat CF challenge 429 as a blind retryable rate limit!).
    /// - Explicit non-HTML responses (e.g. Discourse JSON 429/403) are never CF challenges.
    pub fn is_cf_challenge_response(
        status: u16,
        cf_header: &str,
        content_type: &str,
        raw_body: &str,
    ) -> bool {
        if raw_body.starts_with(CF_CHALLENGE_PREFIX) {
            return true;
        }
        if cf_header.to_ascii_lowercase().contains("challenge") {
            return true;
        }
        if status != 403 && status != 429 && status != 503 {
            return false;
        }
        let ct = content_type.to_ascii_lowercase();
        if !ct.is_empty() && !ct.contains("text/html") {
            return false;
        }
        Self::looks_like_challenge(raw_body)
    }

    fn current_csrf_owner(&self) -> String {
        self.state
            .lock()
            .unwrap()
            .current_user
            .as_ref()
            .map(|u| u.username.to_ascii_lowercase())
            .unwrap_or_else(|| "__anon__".into())
    }

    fn matching_verified_csrf(&self) -> Option<String> {
        let owner = self.current_csrf_owner();
        self.inner
            .lock()
            .unwrap()
            .pending_verified_csrf
            .as_ref()
            .and_then(|(saved_owner, tok)| {
                if saved_owner == &owner && !tok.is_empty() {
                    Some(tok.clone())
                } else {
                    None
                }
            })
    }

    fn healthy_api_payload(body: &str) -> bool {
        let trimmed = body.trim_start();
        (trimmed.starts_with('{') || trimmed.starts_with('['))
            && serde_json::from_str::<serde::de::IgnoredAny>(trimmed).is_ok()
    }

    fn is_unauthenticated_response(status: u16, body: &str) -> bool {
        if status == 401 {
            return true;
        }
        if status == 403 && !Self::looks_like_challenge(body) {
            return body.contains("\"not_logged_in\"")
                || body.contains("You need to be logged in");
        }
        false
    }

    fn is_auth_sensitive_404_path(url: &str) -> bool {
        url.contains("/t/")
            || url.contains("/topics/private-messages")
            || url.contains("/notifications")
            || url.contains("/c/")
            || url.contains("/u/")
            || url.contains("/chat/")
            || url.contains("/session/current.json")
    }

    fn parse_cookie_map(raw: &str) -> HashMap<String, String> {
        let mut out = HashMap::new();
        for seg in raw.split(';') {
            let trimmed = seg.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                let name = k.trim();
                let val = v.trim();
                if !name.is_empty() && !val.is_empty() {
                    out.insert(name.to_string(), val.to_string());
                }
            }
        }
        out
    }

    fn account_cookies_to_restore(saved: &HashMap<String, String>, has_forum_session: bool) -> Vec<Value> {
        // Runtime cookies belong to the browser profile that received them.
        ["_t", "_forum_session"].into_iter()
            .filter(|name| *name != "_forum_session" || !has_forum_session)
            .filter_map(|name| {
                let value = saved.get(name)?;
                if value.is_empty() || value == "demo_session_token" {
                    return None;
                }
                Some(json!({ "name": name, "value": value }))
            })
            .collect()
    }

    fn current_is_dark(&self) -> bool {
        self.state
            .lock()
            .map(|st| st.preferences.appearance != "light")
            .unwrap_or(true)
    }

    fn next_nav_nonce(&self) -> String {
        format!(
            "nav_{}_{}",
            now_epoch_ms(),
            self.nav_nonce_seq.fetch_add(1, Ordering::Relaxed)
        )
    }

    async fn stamp_leaving_nonce(&self, nonce: &str) {
        let js = format!(
            "(() => {{ try {{ window.__lindoLeavingNonce = {}; }} catch (_) {{}} return true; }})()",
            json!(nonce)
        );
        let _ = native_call("evaluate", json!({ "isolated": true, "script": js }), 3).await;
    }

    // Login and Connect can leave the forum origin. The normal verification flow uses a forum read.
    async fn park_hidden_bridge_frame() {
        #[cfg(target_os = "macos")]
        {
            let _ = native_call("parkHiddenFrame", json!({}), 3).await;
        }
    }

    async fn restore_about_origin_context(&self) -> OriginRecovery {
        self.restore_about_origin_context_after_verify(false).await
    }

    async fn restore_about_origin_context_after_verify(
        &self,
        preserve_verified_origin_on_block: bool,
    ) -> OriginRecovery {
        // Fast path: if the bridge WebView is ALREADY committed on a clean non-challenged `https://linux.do`
        // document (excluding protected auth/challenge paths that cannot be neutralized), reuse it in-place
        // (<5ms) without navigating to `/about`!
        let already_clean_origin = native_call(
            "evaluate",
            json!({
                "isolated": true,
                "script": format!(r#"(() => {{
                    if (location.origin !== 'https://linux.do' || document.readyState === 'loading') return false;
                    if (/^\/(?:challenge|login|session\/otp)(?:\/|$)/i.test(location.pathname || '')) return false;
                    const page = ({FORUM_DOCUMENT})(document);
                    return !page.challenge && !!(page.forum || page.csrf || document.querySelector('header.d-header, meta[name="lindo-bridge-document"]'));
                }})()"#)
            }),
            3,
        )
        .await
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

        let fallback_csrf = self.matching_verified_csrf().unwrap_or_default();
        let csrf_owner = self.current_csrf_owner();
        if already_clean_origin {
            let sync_js = format!(
                "(() => {{ const domTok = document.querySelector('meta[name=\"csrf-token\"]')?.content || ''; const fb = {fb_json}; const tok = domTok || fb || window.__lindoCsrf || null; if (tok) {{ window.__lindoCsrfOwner = {owner_json}; window.__lindoCsrf = tok; window.__lindoIgnoreDomCsrf = false; }} window.__lindoCsrfCooldownUntil = 0; window.__lindoCsrfPromise = null; {neutralize} return true; }})()",
                fb_json = json!(fallback_csrf),
                owner_json = json!(csrf_owner),
                neutralize = NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS,
            );
            let _ = native_call("evaluate", json!({ "script": sync_js }), 3).await;
            Self::park_hidden_bridge_frame().await;
            let mut rt = self.inner.lock().unwrap();
            rt.origin_ready = true;
            rt.bootstrap_challenged = false;
            return OriginRecovery::Ready;
        }

        let nonce = self.next_nav_nonce();
        self.stamp_leaving_nonce(&nonce).await;
        let _ = native_call("navigate", json!({ "url": "https://linux.do/about" }), 6).await;
        let probe_script = format!(
            r#"(() => {{
                if (location.origin !== 'https://linux.do') return {{ state: 'waiting' }};
                if (window.__lindoLeavingNonce === {nonce_json}) return {{ state: 'waiting' }};
                if (location.pathname.indexOf('/about') !== 0) return {{ state: 'waiting' }};
                if (document.readyState === 'loading') return {{ state: 'waiting' }};
                if (({FORUM_DOCUMENT})(document).challenge) return {{ state: 'challenge' }};
                return {{ state: document.querySelector('meta[name="csrf-token"], #data-preloaded, header.d-header, meta[name="lindo-bridge-document"]') ? 'ready' : 'waiting' }};
            }})()"#,
            nonce_json = json!(nonce)
        );
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut saw_challenge = false;
        while Instant::now() < deadline {
            let state_str = native_call(
                "evaluate",
                json!({
                    "isolated": true,
                    "script": probe_script
                }),
                4,
            )
            .await
            .ok()
            .and_then(|v| v.get("state")?.as_str().map(|s| s.to_string()));
            match state_str.as_deref() {
                Some("ready") => {
                    let ready_js = format!(
                        "(() => {{ const domTok = document.querySelector('meta[name=\"csrf-token\"]')?.content || ''; const fb = {fb_json}; const tok = domTok || fb || null; if (tok) {{ window.__lindoCsrfOwner = {owner_json}; }} window.__lindoCsrf = tok; window.__lindoIgnoreDomCsrf = !domTok && !tok; window.__lindoCsrfCooldownUntil = 0; window.__lindoCsrfPromise = null; {neutralize} return true; }})()",
                        fb_json = json!(fallback_csrf),
                        owner_json = json!(csrf_owner),
                        neutralize = NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS,
                    );
                    let _ = native_call("evaluate", json!({ "script": ready_js }), 4).await;
                    Self::park_hidden_bridge_frame().await;
                    let mut rt = self.inner.lock().unwrap();
                    rt.origin_ready = true;
                    rt.bootstrap_challenged = false;
                    return OriginRecovery::Ready;
                }
                Some("challenge") => {
                    saw_challenge = true;
                    if preserve_verified_origin_on_block {
                        break;
                    }
                }
                _ => {}
            }
            tokio::time::sleep(Duration::from_millis(65)).await;
        }
        if preserve_verified_origin_on_block {
            // Avoid re-poisoning `bootstrap_challenged = true` if `/about` hits a transient 429 rate-limit
            // challenge immediately after Turnstile already verified/rotated `cf_clearance`!
            let on_linux_do_origin = native_call(
                "evaluate",
                json!({
                    "isolated": true,
                    "script": "(() => location.origin === 'https://linux.do')()"
                }),
                3,
            )
            .await
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
            if on_linux_do_origin {
                let preserve_js = format!(
                    "(() => {{ try {{ window.stop(); }} catch (_) {{}} {quiet_bus} try {{ if (document && document.documentElement) {{ document.documentElement.innerHTML = '<head><meta name=\"lindo-bridge-document\" content=\"1\"><style id=\"__lindo_bridge_quiet\">*{{animation:none!important;transition:none!important;}}</style><title>LinDo Bridge</title></head><body></body>'; }} }} catch (_) {{}} const fb = {fb_json}; if (fb) {{ window.__lindoCsrfOwner = {owner_json}; window.__lindoCsrf = fb; }} window.__lindoIgnoreDomCsrf = true; window.__lindoCsrfCooldownUntil = 0; window.__lindoCsrfPromise = null; return true; }})()",
                    fb_json = json!(fallback_csrf),
                    owner_json = json!(csrf_owner),
                    quiet_bus = QUIET_DISCOURSE_MESSAGE_BUS_JS,
                );
                let _ = native_call("evaluate", json!({ "script": preserve_js }), 3).await;
                Self::park_hidden_bridge_frame().await;
                let mut rt = self.inner.lock().unwrap();
                rt.origin_ready = true;
                rt.bootstrap_challenged = false;
                return OriginRecovery::Ready;
            }
            let mut rt = self.inner.lock().unwrap();
            rt.origin_ready = false;
            rt.bootstrap_challenged = false;
            return OriginRecovery::Unavailable;
        }
        let _ = native_call(
            "evaluate",
            json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; return true; })()" }),
            4,
        )
        .await;
        let mut rt = self.inner.lock().unwrap();
        rt.origin_ready = false;
        if saw_challenge {
            rt.bootstrap_challenged = true;
            OriginRecovery::Challenged
        } else {
            OriginRecovery::Unavailable
        }
    }

    fn mark_forum_ready(&self) {
        self.cf_429_classifier.lock().unwrap().reset();
        self.bg_challenge_tracker.lock().unwrap().reset();
        {
            let mut rt = self.inner.lock().unwrap();
            rt.origin_ready = true;
            rt.bootstrap_challenged = false;
            rt.pending_interactive_challenge = false;
            rt.last_challenge_url = None;
            rt.fg_challenge_until = None;
            rt.bg_challenge_until = None;
            rt.challenge_429_streak = 0;
            rt.cf_attention_notified = false;
        }
    }

    fn reset_challenge_429_state(&self) {
        self.cf_429_classifier.lock().unwrap().reset();
        let mut rt = self.inner.lock().unwrap();
        rt.challenge_429_streak = 0;
        rt.fg_challenge_until = None;
        rt.media_cooldown_until = None;
    }

    fn apply_verified_site_window_cooldown_reset(&self, needs_user: bool, saw_challenge: bool) {
        if needs_user || saw_challenge {
            self.reset_challenge_429_state();
        }
        if !needs_user {
            self.challenge_loop_detector
                .lock()
                .unwrap()
                .note_verify_passed(now_epoch_ms());
            if saw_challenge {
                let mut rt = self.inner.lock().unwrap();
                let until = Instant::now() + Duration::from_secs(20);
                rt.post_verify_bg_quiet_until =
                    Some(rt.post_verify_bg_quiet_until.map_or(until, |old| old.max(until)));
            }
        }
    }

    /// A Cloudflare API challenge without a server wait arms a local backoff and exposes a manual action.
    #[cfg(test)]
    fn record_fg_challenge_429_for_passive_attention(&self, challenge: bool, wait: Option<u64>, verifying: bool, now: Instant) -> bool {
        self.record_operation_challenge(challenge, wait, verifying, now, Some(0), true)
    }

    fn challenge_read_key(session_gen: u64, method: &str, url: &str) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut key = std::collections::hash_map::DefaultHasher::new();
        (session_gen, method).hash(&mut key);
        // In-place refresh can omit visit tracking. Preserve the floor and all other filters.
        if let Some((path, query)) = url.split_once('?').filter(|(p, _)| p.starts_with("https://linux.do/t/")) {
            path.hash(&mut key);
            for item in query.split('&').filter(|s| !s.starts_with("track_visit=")) {
                item.hash(&mut key);
            }
        } else {
            url.hash(&mut key);
        }
        key.finish()
    }

    fn record_operation_challenge(
        &self,
        is_challenge_429: bool,
        server_wait_ms: Option<u64>,
        in_verification: bool,
        now: Instant,
        operation: Option<u64>,
        manual: bool,
    ) -> bool {
        if in_verification || !is_challenge_429 || server_wait_ms.is_some() {
            return false;
        }
        if self.verify_coord.lock().unwrap().pending_connection().is_some() {
            return false;
        }
        let mut classifier = self.cf_429_classifier.lock().unwrap();
        let until = classifier.for_operation(now, operation, manual);
        let mut rt = self.inner.lock().unwrap();
        if rt.fg_challenge_until != Some(until) {
            rt.fg_challenge_operation = operation;
            rt.rate_limit_epoch = rt.rate_limit_epoch.wrapping_add(1);
        }
        rt.challenge_429_streak = classifier.consecutive_hits();
        rt.fg_challenge_until = Some(until);
        let was_notified = rt.cf_attention_notified;
        rt.cf_attention_notified = true;
        !was_notified
    }

    fn announce_ready_connection(app: &AppHandle, round: u64, refresh_blocked: bool) {
        let _ = app.emit(
            "lindo://verify-pill",
            json!({ "visible": false, "round": round, "stage": "done" }),
        );
        let _ = app.emit("lindo://cf-attention-needed", false);
        let _ = app.emit(
            "lindo://verified",
            json!({ "refreshBlocked": refresh_blocked }),
        );
    }

    async fn read_forum_for_recovery(
        &self,
        app: &AppHandle,
        timeline: &VerificationTimeline,
        read: &RecoveryRead,
    ) -> (ReadResult, Value) {
        if read
            .session_generation
            .is_some_and(|generation| generation != self.session_generation.load(Ordering::Acquire))
        {
            return (ReadResult::Unavailable, json!({ "accountChanged": true }));
        }
        let owner = self
            .state
            .lock()
            .unwrap()
            .current_user
            .as_ref()
            .map(|u| u.username.to_ascii_lowercase())
            .unwrap_or_else(|| "__anon__".into());
        let timeouts = compute_bridge_timeouts(true, false, false);
        let script = build_http_bridge_script(
            read.target.url.as_str(),
            "GET",
            &read.headers,
            &None,
            &read.referrer,
            true,
            &owner,
            timeouts,
            true,
        );
        let rate_limit_epoch_at_dispatch = self.inner.lock().unwrap().rate_limit_epoch;
        let reply = native_call(
            "evaluate",
            json!({ "script": script }),
            timeouts.rust_ipc_timeout_secs,
        )
        .await
        .unwrap_or(Value::Null);
        let result = read.target.classify(&reply);
        if let Some(ms) = server_wait_ms(&reply, (now_epoch_ms() / 1000) as i64) {
            self.inner.lock().unwrap().extend_rate_limit(Instant::now(), Duration::from_millis(ms));
        } else if result == ReadResult::Ready {
            self.inner
                .lock()
                .unwrap()
                .clear_rate_limit_if_epoch(rate_limit_epoch_at_dispatch);
        }
        let detail = json!({ "round": timeline.round, "resource": read.target.label(),
            "originalRequest": read.session_generation.is_some(), "result": format!("{result:?}"),
            "httpStatus": reply["status"].as_u64(), "challengeHeader": result == ReadResult::Challenge,
            "expectedData": result == ReadResult::Ready, "originLost": reply["originLost"] == true });
        emit_diag(
            app,
            "INFO",
            "NETWORK",
            "ForumRead",
            "检查论坛读取结果",
            Some(&detail.to_string()),
        );
        (result, reply)
    }

    async fn ensure_ready(&self, force_reload: bool) -> Result<(), String> {
        self.ensure_ready_with_ticket(force_reload, None).await
    }

    fn has_ready_origin(&self) -> bool {
        let rt = self.inner.lock().unwrap();
        rt.verifying || (rt.initialized && (rt.origin_ready || rt.bootstrap_challenged) &&
            rt.last_seeded_token != "__unseeded__")
    }

    fn queue_bootstrap(&self, explicit_retry: bool, is_background: bool) -> BootstrapTicket {
        let key = self.bootstrap_key();
        (
            key,
            self.bootstrap_flights
                .join_with_lane(key, explicit_retry, is_background, Instant::now()),
        )
    }

    async fn ensure_ready_with_ticket(&self, force_reload: bool, ticket: Option<BootstrapTicket>) -> Result<(), String> {
        if self.verify_coord.lock().unwrap().pending_connection().is_some() {
            return Err(FORUM_CONNECTION_PENDING.into());
        }
        if !force_reload && self.has_ready_origin() {
            return Ok(());
        }
        let (key, flight) = ticket.unwrap_or_else(|| self.queue_bootstrap(force_reload, false));
        let round = flight.result.get_or_init(|| async {
            let result = self.bootstrap_once(force_reload, key).await;
            BootstrapResult { finished_at: Instant::now(), result }
        }).await;
        if self.bootstrap_key() != key {
            return Err("网络或会话已切换，请重试".into());
        }
        round.result.clone()
    }

    fn bootstrap_key(&self) -> BootstrapKey {
        (
            self.session_generation.load(Ordering::Acquire),
            self.bootstrap_route_generation.load(Ordering::Acquire),
        )
    }

    // WebView2 keeps the same local gateway for the process lifetime. If Windows
    // proxy settings changed since a failed document load, rebind that gateway
    // before the next navigation instead of waiting for the 15/45s watcher.
    #[cfg(windows)]
    fn sync_windows_navigation_route(&self) {
        if lindo_ech::current_gateway_port() == 0 { return; } // init configures the first WebView
        let pref = self.state.lock().unwrap().preferences.ech_routing_mode.clone();
        let previous = crate::ech_desktop::current_snapshot();
        let current = crate::ech_desktop::refresh_status_snapshot(&pref);
        if previous.active != current.active || previous.http_proxy != current.http_proxy ||
            previous.proxy_or_vpn_active != current.proxy_or_vpn_active
        {
            if let Some(app) = GLOBAL_APP_HANDLE.get() {
                crate::ech_desktop::notify_ui_ech_updated(app, &current);
                emit_diag(app, "INFO", "NET", "NavigationRoute", "已同步系统网络变更", None);
            }
        }
    }

    async fn init_browser(&self) -> Result<(), String> {
        native_call("init", json!({}), 10).await?;
        self.refresh_clearance_once(
            Self::startup_bridge_ua(),
            || async {
                let timeout = crate::platform_bridge::COOKIE_OPERATION_SECS;
                native_call("clearForumClearance", json!({}), timeout).await?;
                native_call("cookies", json!({ "checkClearance": true }), timeout).await
            },
            save_state,
        ).await;
        self.inner.lock().unwrap().initialized = true;
        Ok(())
    }

    async fn startup_bridge_ua() -> String {
        // WebView2 may not have a script context on its first about:blank frame.
        for attempt in 0..2 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(120)).await;
            }
            if let Ok(status) = native_call("status", json!({}), 3).await {
                let ua = status["bridgeUa"].as_str().unwrap_or_default().trim();
                if !ua.is_empty() && ua != "null" && ua != "undefined" {
                    return ua.to_owned();
                }
            }
        }
        String::new()
    }

    async fn refresh_clearance_once<F>(
        &self,
        read_ua: impl std::future::Future<Output = String>,
        refresh: impl Fn() -> F,
        persist: impl FnOnce(&PersistedState),
    ) where F: std::future::Future<Output = Result<Value, String>> {
        // Warmup, login, account replacement and the web panel can race at startup.
        // Check the UA before any of them can seed the browser's previous clearance.
        self.startup_clearance.get_or_init(|| async {
            let version = crate::network_memory::build_id();
            let ua = read_ua.await;
            if !ua.is_empty() {
                self.inner.lock().unwrap().bridge_ua = ua.clone();
            }
            // Build changes invalidate routing hints, but do not prove a live browser
            // clearance is stale. In particular the first migration has no version stamp.
            let ua_changed = {
                let st = self.state.lock().unwrap();
                !ua.is_empty() && !st.last_bridge_ua.trim().is_empty() && st.last_bridge_ua.trim() != ua
            };
            if ua_changed {
                self.cf_authority.lock().unwrap().reset();
                {
                    let mut st = self.state.lock().unwrap();
                    st.raw_cookies = st.raw_cookies.split(';').map(str::trim)
                        .filter(|pair| !pair.is_empty() && !pair.starts_with("cf_clearance="))
                        .collect::<Vec<_>>().join("; ");
                    st.cf_clearance_updated_at_ms = 0;
                }
                // Each WebView2 operation has a 6s deadline. Allow both plus scheduling slack,
                // with one bounded retry before navigation, never after a new ticket can be issued.
                let budget = Duration::from_secs(2 * crate::platform_bridge::COOKIE_OPERATION_SECS + 2);
                let confirmed = tokio::time::timeout(budget, async {
                    for _ in 0..2 {
                        if let Ok(snapshot) = refresh().await {
                            if snapshot["cookies"].as_array().is_some_and(|items|
                                !items.iter().any(Self::is_forum_clearance)) {
                                return true;
                            }
                        }
                    }
                    false
                }).await.unwrap_or(false);
                if !confirmed {
                    log::warn!("Startup cookie cleanup not confirmed, retrying next launch");
                    return;
                }
                log::info!("Startup forum clearance refreshed for {version}");
            }
            let mut st = self.state.lock().unwrap();
            if st.last_clearance_version != version || (!ua.is_empty() && st.last_bridge_ua != ua) {
                st.last_clearance_version = version;
                if !ua.is_empty() {
                    st.last_bridge_ua = ua;
                }
                persist(&st);
            }
        }).await;
    }

    fn is_forum_clearance(cookie: &Value) -> bool {
        crate::platform_bridge::is_forum_clearance(
            cookie["name"].as_str().unwrap_or_default(),
            cookie["domain"].as_str().unwrap_or_default(),
        )
    }

    async fn bootstrap_once(&self, force_reload: bool, key: BootstrapKey) -> Result<(), String> {
        let _guard = self.bootstrap_lock.lock().await;
        if self.bootstrap_key() != key {
            return Err("网络或会话已切换，请重试".into());
        }
        if self.verify_coord.lock().unwrap().pending_connection().is_some() {
            return Err(FORUM_CONNECTION_PENDING.into());
        }
        {
            let rt = self.inner.lock().unwrap();
            if rt.verifying {
                return Ok(());
            }
            if !force_reload && rt.initialized && (rt.origin_ready || rt.bootstrap_challenged) && rt.last_seeded_token != "__unseeded__" {
                return Ok(());
            }
        }
        let need_init = {
            let rt = self.inner.lock().unwrap();
            !rt.initialized
        };
        if need_init {
            let ech_mode = {
                let st = self.state.lock().unwrap();
                crate::ech_desktop::EchRoutingMode::from_pref(&st.preferences.ech_routing_mode)
            };
            let ech_snap = crate::ech_desktop::reconcile_with_mode(ech_mode);
            if let Some(app) = GLOBAL_APP_HANDLE.get() {
                crate::ech_desktop::notify_ui_ech_updated(app, &ech_snap);
            }
            self.init_browser().await?;
        }
        #[cfg(windows)]
        if !need_init && !force_reload {
            self.sync_windows_navigation_route();
        }
        self.seed_session_verified(need_init || force_reload).await?;

        // A matching URL alone also matches a stalled navigation or HTTP error page.
        if !self.inner.lock().unwrap().verifying {
            let _nav_guard = self.nav_lock.write().await;
            if self.inner.lock().unwrap().verifying { return Ok(()); }
            {
                let mut rt = self.inner.lock().unwrap();
                rt.origin_ready = false;
                rt.bootstrap_challenged = false;
            }
            let nav_nonce = self.next_nav_nonce();
            self.stamp_leaving_nonce(&nav_nonce).await;
            // Bootstrap same-origin `https://linux.do` via lightweight `/about` HTML document:
            // establishes genuine `Sec-Fetch-Mode: navigate` HTML context (`__cf_bm` + `_forum_session` + `<meta name="csrf-token">`)
            // without loading heavy 30-topic image streams!
            native_call("navigate", json!({ "url": "https://linux.do/about" }), 10).await?;
            tokio::time::sleep(Duration::from_millis(80)).await;
            let boot_probe_script = format!(
                r#"(() => {{
                    if (location.origin !== 'https://linux.do') return {{ state: 'waiting' }};
                    if (window.__lindoLeavingNonce === {nonce_json}) return {{ state: 'waiting' }};
                    const page = ({FORUM_DOCUMENT})(document);
                    if (page.challenge) {{
                        const hasTurnstileWidget = !document.querySelector('#challenge-running, #challenge-stage') &&
                            Boolean(document.querySelector('.cf-turnstile, iframe[src^="https://challenges.cloudflare.com/"]'));
                        return {{ state: 'challenge', widget: hasTurnstileWidget }};
                    }}
                    if (document.readyState !== 'loading' && (page.forum || page.csrf ||
                        document.querySelector('header.d-header, #main-outlet, #d-splash, meta[name="lindo-bridge-document"]'))) {{
                        return {{state:'ready', csrf:page.csrf, guest:page.guest}};
                    }}
                    return {{ state: 'waiting' }};
                }})()"#,
                nonce_json = json!(nav_nonce)
            );
            let deadline = Instant::now() + Duration::from_secs(14);
            let mut challenge_seen_since: Option<Instant> = None;
            while Instant::now() < deadline {
                if self.bootstrap_key() != key {
                    return Err("网络或会话已切换，请重试".into());
                }
                if self.inner.lock().unwrap().verifying {
                    break;
                }
                let st_obj = native_call("status", json!({}), 5).await.ok();
                if let Some(error) = st_obj.as_ref().and_then(bootstrap_navigation_error) {
                    if let Some(app) = GLOBAL_APP_HANDLE.get() {
                        emit_diag(app, "WARN", "NET", "BootstrapNavigation", "站点主文档导航失败", Some(error));
                    }
                    return Err(format!("站点连接失败：{error}"));
                }
                let is_loading = st_obj
                    .as_ref()
                    .and_then(|s| s.get("loading")?.as_bool())
                    .unwrap_or(false);
                let is_interactive = st_obj
                    .as_ref()
                    .and_then(|s| s.get("interactiveRequired")?.as_bool())
                    .unwrap_or(false);
                if !is_loading && !is_interactive {
                    let status = st_obj.as_ref().and_then(|s| s.get("mainFrameStatus")?.as_u64());
                    let challenged = st_obj.as_ref().is_some_and(|s| s["mainFrameChallenge"] == true ||
                        s["observedMainFrameChallenge"] == true);
                    if let Some(code @ 500..=599) = status.filter(|_| !challenged) {
                        return Err(format!("站点暂时不可用（HTTP {code}），请稍后重试"));
                    }
                }

                let boot_state = native_call(
                    "evaluate",
                    json!({
                        "isolated": true,
                        "script": boot_probe_script
                    }),
                    5,
                )
                .await
                .ok();

                if let Some(ref obj) = boot_state {
                    match obj.get("state").and_then(|v| v.as_str()) {
                        Some("ready") => {
                            let tok_val = obj.get("csrf").and_then(|v| v.as_str()).unwrap_or("");
                            let unauth_bootstrap_mismatch = obj["guest"] == true && self.state.lock().unwrap().current_user.is_some();
                            if unauth_bootstrap_mismatch {
                                // Cold-start WKHTTPCookieStore propagation race: `/about` loaded before `_t` flushed to Networking XPC.
                                // Re-verify & flush `_t` now and discard anonymous DOM CSRF so the first API call runs authenticated!
                                let _ = self.seed_session_verified(true).await;
                            }
                            let fallback_csrf = if unauth_bootstrap_mismatch {
                                String::new()
                            } else {
                                self.matching_verified_csrf().unwrap_or_default()
                            };
                            let eff_tok = if unauth_bootstrap_mismatch {
                                ""
                            } else if !tok_val.is_empty() {
                                tok_val
                            } else {
                                fallback_csrf.as_str()
                            };
                            let csrf_owner = self.current_csrf_owner();
                            let quiet_js = format!(
                                "(() => {{ if ({tok}.length > 0) {{ window.__lindoCsrfOwner = {owner}; window.__lindoCsrf = {tok}; window.__lindoIgnoreDomCsrf = false; window.__lindoCsrfCooldownUntil = 0; }} else if ({clear}) {{ window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; }} try {{ const sp = document.getElementById('d-splash'); if (sp) sp.remove(); }} catch (_) {{}} {neutralize} return true; }})()",
                                tok = json!(eff_tok),
                                owner = json!(csrf_owner),
                                clear = unauth_bootstrap_mismatch,
                                neutralize = NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS,
                            );
                            let _ = native_call("evaluate", json!({ "script": quiet_js }), 4).await;
                            Self::park_hidden_bridge_frame().await;
                            let mut rt = self.inner.lock().unwrap();
                            rt.origin_ready = true;
                            rt.bootstrap_challenged = false;
                            break;
                        }
                        Some("challenge") => {
                            let first_at = *challenge_seen_since.get_or_insert_with(Instant::now);
                            let has_widget = obj.get("widget").and_then(|v| v.as_bool()).unwrap_or(false);
                            let wait_budget_ms = if has_widget {
                                BOOTSTRAP_VISIBLE_WIDGET_CHALLENGE_WAIT_MS
                            } else {
                                BOOTSTRAP_NON_INTERACTIVE_CHALLENGE_WAIT_MS
                            };
                            // Give non-interactive JS subframes up to 3.0s to auto-pass while exiting within 0.9s
                            // once an interactive Turnstile widget is already mounted in the hidden bridge WebView.
                            if is_interactive
                                || (!is_loading
                                    && first_at.elapsed() >= Duration::from_millis(wait_budget_ms))
                            {
                                let should_emit_attention = {
                                    let mut rt = self.inner.lock().unwrap();
                                    rt.origin_ready = false;
                                    rt.bootstrap_challenged = true;
                                    if !rt.cf_attention_notified {
                                        rt.cf_attention_notified = true;
                                        true
                                    } else {
                                        false
                                    }
                                };
                                if should_emit_attention {
                                    if let Some(app) = GLOBAL_APP_HANDLE.get() {
                                        let _ = app.emit("lindo://cf-attention-needed", true);
                                    }
                                }
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                tokio::time::sleep(Duration::from_millis(90)).await;
            }
        }
        let rt = self.inner.lock().unwrap();
        if !rt.origin_ready && !rt.bootstrap_challenged && !rt.verifying {
            return Err("站点连接尚未恢复，请稍后重试".to_string());
        }
        Ok(())
    }

    async fn seed_session(&self) -> Result<(), String> {
        self.seed_session_verified(false).await
    }

    async fn seed_session_verified(&self, verify_browser_store: bool) -> Result<(), String> {
        let _cookie_guard = self.cookie_lock.lock().await;
        let interrupted = {
            let st = self.state.lock().unwrap();
            st.account_change_pending.then(|| st.current_user.as_ref().map(|_| st.raw_cookies.clone()).unwrap_or_default())
        };
        if let Some(previous) = interrupted {
            self.restore_login_account(&previous).await?;
        }
        let (saved_raw, fallback_acct_cookies, has_current_user) = {
            let st = self.state.lock().unwrap();
            let fb = st.current_user.as_ref().and_then(|u| {
                st.saved_accounts
                    .iter()
                    .find(|a| !a.needs_login && a.profile.username.eq_ignore_ascii_case(&u.username))
                    .map(|a| a.cookies.clone())
            });
            (st.raw_cookies.clone(), fb, st.current_user.is_some())
        };
        let mut saved_map = Self::parse_cookie_map(&saved_raw);
        if !saved_map.contains_key("_t") {
            if let Some(ref fb_raw) = fallback_acct_cookies {
                for (k, v) in Self::parse_cookie_map(fb_raw) {
                    saved_map.entry(k).or_insert(v);
                }
            }
        }
        let app_token = if has_current_user {
            saved_map
                .get("_t")
                .cloned()
                .filter(|v| !v.is_empty() && v != "demo_session_token")
        } else {
            None
        };

        if !verify_browser_store {
            let rt = self.inner.lock().unwrap();
            if rt.last_seeded_token == app_token.as_deref().unwrap_or("") {
                return Ok(());
            }
        }

        let inspect_auth = |val: &Value| -> (bool, usize, bool, usize, bool) {
            let arr = val.get("cookies").and_then(|c| c.as_array());
            let has_cf = arr
                .map(|items| {
                    items.iter().any(|item| {
                        Self::is_forum_clearance(item)
                            && !item
                                .get("value")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .is_empty()
                    })
                })
                .unwrap_or(false);
            let (t_cnt, t_dot, f_cnt, f_dot) = arr
                .map(|items| {
                    let mut tc = 0usize;
                    let mut td = false;
                    let mut fc = 0usize;
                    let mut fd = false;
                    for item in items {
                        let val_non_empty = !item
                            .get("value")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .is_empty();
                        if !val_non_empty {
                            continue;
                        }
                        let host_only = item.get("hostOnly").and_then(|h| h.as_bool()).unwrap_or(true);
                        match item.get("name").and_then(|n| n.as_str()) {
                            Some("_t") => {
                                tc += 1;
                                if !host_only {
                                    td = true;
                                }
                            }
                            Some("_forum_session") => {
                                fc += 1;
                                if !host_only {
                                    fd = true;
                                }
                            }
                            _ => {}
                        }
                    }
                    (tc, td, fc, fd)
                })
                .unwrap_or((0, false, 0, false));
            (has_cf, t_cnt, t_dot, f_cnt, f_dot)
        };

        let mut current = native_call("cookies", json!({}), 10).await?;
        let (mut browser_has_cf, mut t_count, mut has_dot_domain_t, mut fs_count, mut has_dot_domain_fs) =
            inspect_auth(&current);

        // macOS WKHTTPCookieStore can transiently omit `_t` during cold-start XPC wake-up or rotation:
        // re-check once after 120ms before ever falling back to disk `_t`.
        if has_current_user && t_count == 0 && verify_browser_store {
            tokio::time::sleep(Duration::from_millis(120)).await;
            current = native_call("cookies", json!({}), 10).await?;
            let snap = inspect_auth(&current);
            browser_has_cf = snap.0;
            t_count = snap.1;
            has_dot_domain_t = snap.2;
            fs_count = snap.3;
            has_dot_domain_fs = snap.4;
        }

        if !has_current_user {
            if t_count > 0 {
                self.sweep_auth_cookies(true, None).await;
            } else if fs_count > 1 || has_dot_domain_fs {
                self.sweep_auth_cookies(false, None).await;
            }
            self.inner.lock().unwrap().last_seeded_token = String::new();
            return Ok(());
        }

        if t_count > 1 || has_dot_domain_t || fs_count > 1 || has_dot_domain_fs {
            // Never bias dedupe toward a potentially older disk `app_token` over a live rotated host-only `_t`!
            self.sweep_auth_cookies(false, None).await;
            current = native_call("cookies", json!({}), 10).await?;
            let snap = inspect_auth(&current);
            browser_has_cf = snap.0;
            fs_count = snap.3;
        }

        let cookies_arr = current.get("cookies").and_then(|c| c.as_array());
        let browser_token = cookies_arr.and_then(|arr| {
            arr.iter()
                .rev()
                .find_map(|item| {
                    if item.get("name")?.as_str()? == "_t"
                        && item.get("hostOnly").and_then(|h| h.as_bool()) == Some(true)
                    {
                        let val = item.get("value")?.as_str()?.to_string();
                        if !val.is_empty() {
                            return Some(val);
                        }
                    }
                    None
                })
                .or_else(|| {
                    arr.iter().rev().find_map(|item| {
                        if item.get("name")?.as_str()? == "_t" {
                            let val = item.get("value")?.as_str()?.to_string();
                            if !val.is_empty() {
                                return Some(val);
                            }
                        }
                        None
                    })
                })
        });

        let browser_has_rt = cookies_arr
            .map(|arr| {
                arr.iter().any(|item| {
                    item.get("name").and_then(|n| n.as_str()) == Some("_rt")
                        && !item.get("value").and_then(|v| v.as_str()).unwrap_or("").is_empty()
                })
            })
            .unwrap_or(false);
        self.inner.lock().unwrap().has_browser_rt_cookie = browser_has_rt;

        // Preserve WebKit/WebView2's live rotated `_t` when present; otherwise reliably restore `_t` from persisted session!
        if let Some(bt) = browser_token {
            {
                let mut rt = self.inner.lock().unwrap();
                rt.last_seeded_token = bt.clone();
                if let Some(ref persisted_t) = app_token {
                    if persisted_t != &bt {
                        let gen = self.session_generation.load(Ordering::Acquire);
                        rt.fallback_t_token = Some((gen, persisted_t.clone()));
                    }
                }
            }
            if app_token.as_deref() != Some(bt.as_str()) || browser_has_cf {
                let _ = self.sync_cookies_from_webkit_inner(false, false).await;
            }
            return Ok(());
        }

        let to_set = Self::account_cookies_to_restore(&saved_map, fs_count > 0);
        if !to_set.is_empty() {
            native_call("setCookies", json!({ "cookies": to_set }), 10).await?;
            if verify_browser_store && app_token.is_some() {
                for _ in 0..2 {
                    if Self::browser_session_token()
                        .await
                        .is_some_and(|opt| opt.is_some_and(|v| !v.is_empty()))
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
        self.inner.lock().unwrap().last_seeded_token = app_token.unwrap_or_default();
        Ok(())
    }

    pub async fn sync_cookies_from_webkit(&self, expect_auth: bool) -> Result<bool, String> {
        self.sync_cookies_from_webkit_verified(expect_auth, false)
            .await
    }

    pub async fn sync_cookies_from_webkit_verified(
        &self,
        expect_auth: bool,
        verified: bool,
    ) -> Result<bool, String> {
        Ok(self
            .sync_cookies_from_webkit_verified_with_snapshot(expect_auth, verified)
            .await?
            .0)
    }

    async fn sync_cookies_from_webkit_verified_with_snapshot(
        &self,
        expect_auth: bool,
        verified: bool,
    ) -> Result<(bool, Value), String> {
        let _cookie_guard = self.cookie_lock.lock().await;
        if self.state.lock().unwrap().account_change_pending {
            return Ok((false, Value::Null));
        }
        self.sync_cookies_from_webkit_inner(expect_auth, verified)
            .await
    }

    async fn sync_cookies_from_webkit_inner(
        &self,
        expect_auth: bool,
        verified: bool,
    ) -> Result<(bool, Value), String> {
        let has_current_user = self.state.lock().unwrap().current_user.is_some();
        let mut cookies_val = native_call("cookies", json!({}), 10).await?;
        let inspect_t = |val: &Value| -> (usize, bool) {
            val.get("cookies")
                .and_then(|c| c.as_array())
                .map(|arr| {
                    let mut cnt = 0usize;
                    let mut dot = false;
                    for i in arr {
                        if i.get("name").and_then(|n| n.as_str()) == Some("_t")
                            && !i.get("value").and_then(|v| v.as_str()).unwrap_or("").is_empty()
                        {
                            cnt += 1;
                            if i.get("hostOnly").and_then(|h| h.as_bool()) == Some(false) {
                                dot = true;
                            }
                        }
                    }
                    (cnt, dot)
                })
                .unwrap_or((0, false))
        };
        let (mut t_cnt, mut t_dot) = inspect_t(&cookies_val);
        // Always retry once after 160ms when a logged-in user's `_t` is transiently absent from `getAllCookies`
        // (avoids clobbering a live rotated `_t` with an older disk copy during WebKit cookie-store churn!).
        if (expect_auth || has_current_user) && t_cnt == 0 {
            tokio::time::sleep(Duration::from_millis(160)).await;
            cookies_val = native_call("cookies", json!({}), 10).await?;
            let pair = inspect_t(&cookies_val);
            t_cnt = pair.0;
            t_dot = pair.1;
        }
        // Only sweep Discourse `_t` if duplicates or legacy `.linux.do` domain variants actually exist
        if t_cnt > 1 || t_dot {
            self.sweep_auth_cookies(false, None).await;
            cookies_val = native_call("cookies", json!({}), 10).await?;
        }

        let allowed = ["_t", "_forum_session", "cf_clearance", "__cf_bm", "_cfuvid"];
        let mut deduped: HashMap<String, (String, bool)> = HashMap::new();
        let mut cf_candidates: Vec<(String, bool)> = Vec::new();
        let mut found_rt = false;

        if let Some(arr) = cookies_val.get("cookies").and_then(|c| c.as_array()) {
            for item in arr {
                let Some(name) = item.get("name").and_then(|n| n.as_str()) else { continue };
                let Some(value) = item.get("value").and_then(|v| v.as_str()) else { continue };
                if value.is_empty() {
                    continue;
                }
                if name == "_rt" {
                    found_rt = true;
                    continue;
                }
                if !allowed.contains(&name) {
                    continue;
                }
                let host_only = item.get("hostOnly").and_then(|h| h.as_bool()).unwrap_or(true);
                if name == "cf_clearance" {
                    if Self::is_forum_clearance(item) {
                        cf_candidates.push((value.to_string(), host_only));
                    }
                    continue;
                }
                let is_cf_domain_cookie = matches!(name, "__cf_bm" | "_cfuvid");
                let replace = match deduped.get(name) {
                    None => true,
                    // Discourse _t / _forum_session prefer host_only=true; Cloudflare __cf_bm / _cfuvid prefer host_only=false (.linux.do)!
                    Some((_, prev_host_only)) => {
                        if is_cf_domain_cookie {
                            !host_only || *prev_host_only
                        } else {
                            host_only || !*prev_host_only
                        }
                    }
                };
                if replace {
                    deduped.insert(name.to_string(), (value.to_string(), host_only));
                }
            }
        }

        let now_ms = now_epoch_ms();
        let (winning_cf, cf_ts_ms) = {
            let mut cf_auth = self.cf_authority.lock().unwrap();
            let win = cf_auth.select_winner(&cf_candidates, verified, now_ms);
            (win, cf_auth.updated_at_ms)
        };
        if let Some(cf_val) = winning_cf {
            deduped.insert("cf_clearance".to_string(), (cf_val, false));
        }

        let mut pairs = Vec::new();
        let mut auth_pairs = Vec::new();
        let found_t = deduped.get("_t").map(|(v, _)| v.clone());
        for name in allowed {
            if let Some((value, _)) = deduped.get(name) {
                pairs.push(format!("{name}={value}"));
                if matches!(name, "_t" | "_forum_session") {
                    auth_pairs.push(format!("{name}={value}"));
                }
            }
        }

        {
            let mut rt = self.inner.lock().unwrap();
            rt.has_browser_rt_cookie = found_rt;
            if let Some(ref t) = found_t {
                rt.last_seeded_token = t.clone();
            }
        }

        if !pairs.is_empty() {
            let mut missing_t_to_reseed: Vec<Value> = Vec::new();
            {
                let mut st = self.state.lock().unwrap();
                // 严禁在 WKWebView 瞬态仅返回 cf_clearance / __cf_bm 而漏读 _t 时覆盖抹除已登录用户的持久化 _t！
                if found_t.is_none() && st.current_user.is_some() {
                    let prev_map = Self::parse_cookie_map(&st.raw_cookies);
                    for auth_name in ["_t", "_forum_session"] {
                        if deduped.contains_key(auth_name) {
                            continue;
                        }
                        if let Some(saved_val) = prev_map.get(auth_name) {
                            if !saved_val.is_empty() && saved_val != "demo_session_token" {
                                pairs.push(format!("{auth_name}={saved_val}"));
                                missing_t_to_reseed.push(json!({ "name": auth_name, "value": saved_val }));
                            }
                        }
                    }
                }
                // Only a successful login can re-adopt account cookies after confirmed expiry.
                if st.current_user.is_none() && st.expired_username.is_some() {
                    pairs.retain(|pair| !pair.starts_with("_t=") && !pair.starts_with("_forum_session="));
                }
                st.raw_cookies = pairs.join("; ");
                if cf_ts_ms > 0 && deduped.contains_key("cf_clearance") {
                    st.cf_clearance_updated_at_ms = cf_ts_ms;
                }
                if found_t.is_some() {
                    if let Some(user) = st.current_user.clone() {
                        let auth_cookie_str = auth_pairs.join("; ");
                        Self::upsert_saved_account(&mut st, user, auth_cookie_str, false);
                    }
                }
                save_state(&st);
            }
            if !missing_t_to_reseed.is_empty() {
                let _ = native_call("setCookies", json!({ "cookies": missing_t_to_reseed }), 8).await;
            }
        }
        Ok((found_t.is_some(), cookies_val))
    }

    async fn log_reply_session(&self, app: &AppHandle, generation: u64) -> Option<bool> {
        let baseline = self.inner.lock().unwrap().last_user_window.clone();
        let Some(baseline) = baseline.filter(|s| s.generation == generation) else {
            emit_diag(app, "INFO", "AUTH", "ReplySession", "回复即将发送，本账号还没有验证窗口记录", None);
            return Self::browser_session_token().await.map(|tokens| tokens.is_some());
        };
        let marker = native_call("evaluate", json!({"isolated":true,
            "script":"(() => {try { return sessionStorage.getItem('__lindoUserWindow'); } catch (_) { return null; }})()"}), 4).await;
        let tab = match marker {
            Ok(Value::String(id)) if id == baseline.window => "same",
            Ok(Value::String(_)) => "different",
            _ => "unknown",
        };
        let current = native_call("cookies", json!({}), 5).await.ok().and_then(|v| reply_cookie_digests(&v));
        let state = |name: &str| match (&baseline.cookies, &current) {
            (Some(before), Some(after)) => match (before.get(name), after.get(name)) {
                (Some(a), Some(b)) if a == b => "same",
                (Some(_), Some(_)) => "changed",
                (Some(_), None) => "missing",
                (None, Some(_)) => "appeared",
                (None, None) => "absent",
            },
            _ => "unknown",
        };
        emit_diag(app, "INFO", "AUTH", "ReplySession", "回复发送前的浏览器会话",
            Some(&format!("window={} tab={tab} accountGen={generation} _t={} _forum_session={} _rt={} cf_clearance={}",
            baseline.window, state("_t"), state("_forum_session"), state("_rt"), state("cf_clearance"))));
        current.as_ref().map(|cookies| cookies.contains_key("_t"))
    }

    fn upsert_saved_account(
        st: &mut PersistedState,
        profile: UserProfile,
        cookies: String,
        needs_login: bool,
    ) {
        if profile.username.is_empty() || profile.username == "linuxdo_user" {
            return;
        }
        let cookies = crate::legacy::account_cookie_snapshot(&cookies);
        if let Some(existing) = st
            .saved_accounts
            .iter_mut()
            .find(|a| a.profile.username.eq_ignore_ascii_case(&profile.username))
        {
            existing.profile = profile;
            if !cookies.is_empty() || needs_login {
                existing.cookies = cookies;
            }
            existing.needs_login = needs_login;
        } else {
            st.saved_accounts.push(SavedAccountEntry {
                profile,
                cookies,
                needs_login,
                read_floors: HashMap::new(),
                drafts: HashMap::new(),
                pinned_topics: Vec::new(),
            });
        }
    }

    pub async fn request(
        &self,
        app: &AppHandle,
        url: &str,
        method: &str,
        form: Option<HashMap<String, String>>,
        headers: Option<HashMap<String, String>>,
    ) -> Result<SiteHttpResponse, String> {
        self.request_for_session(app, url, method, form, headers, None).await
    }

    pub async fn request_for_session(
        &self,
        app: &AppHandle,
        url: &str,
        method: &str,
        form: Option<HashMap<String, String>>,
        headers: Option<HashMap<String, String>>,
        expected_session: Option<&ExpectedSession>,
    ) -> Result<SiteHttpResponse, String> {
        let connection_probe = method == "GET" && url == "https://linux.do/about.json" &&
            headers.as_ref().is_some_and(|headers| {
                headers.iter().any(|(key, value)| key.eq_ignore_ascii_case("x-lindo-connection-probe") && value == "1")
            });
        let request = self.request_unlocked(app, url, method, form, headers, false, expected_session);
        let response = if connection_probe {
            tokio::time::timeout(Duration::from_secs(15), request).await
                .map_err(|_| "站点连接测试已超时，请稍后重试".to_string())??
        } else {
            request.await?
        };
        if response.status != 429 && response.is_challenge && self.verify_coord.lock().unwrap().pending_connection().is_some() {
            return Err(FORUM_CONNECTION_PENDING.into());
        }
        Ok(response)
    }

    // Automatic reading-time reports are not evidence that a reply can (or cannot)
    // be sent. A challenge pauses background traffic without changing write ownership.
    fn note_timing_response(&self, now: Instant, challenge: bool, wait_ms: Option<u64>) {
        let mut rt = self.inner.lock().unwrap();
        if let Some(ms) = wait_ms {
            rt.record_wait(now, ms, true, false);
        }
        if challenge {
            let until = now + Duration::from_secs(30);
            rt.pause_background(until);
        }
    }

    async fn request_unlocked(
        &self,
        app: &AppHandle,
        url: &str,
        method: &str,
        form: Option<HashMap<String, String>>,
        headers: Option<HashMap<String, String>>,
        in_verification: bool,
        expected_session: Option<&ExpectedSession>,
    ) -> Result<SiteHttpResponse, String> {
        if !Self::is_allowed_forum_url(url) {
            return Err("Blocked non-forum URL".to_string());
        }
        let session_gen = self.session_generation.load(Ordering::Acquire);
        let method_upper = method.to_uppercase();
        let (is_logged_in, csrf_owner) = {
            let st = self.state.lock().unwrap();
            if let Some(expected) = expected_session {
                expected.check(&st, session_gen)?;
            }
            match st.current_user.as_ref() {
                Some(u) if !u.username.trim().is_empty() => (true, u.username.to_ascii_lowercase()),
                Some(_) => (true, "__auth__".to_string()),
                None => (false, "__anon__".to_string()),
            }
        };
        let mut safe_headers = HashMap::new();
        safe_headers.insert(
            "Accept".to_string(),
            "application/json, text/javascript, */*; q=0.01".to_string(),
        );
        let mut is_background = false;
        let mut explicit_retry = false;
        let mut connection_probe = false;
        let mut expects_html = false;
        let mut custom_referrer = "https://linux.do/".to_string();
        if let Some(h) = headers {
            for (k, v) in h {
                let lower = k.to_lowercase();
                if lower == "x-lindo-force-retry" {
                    explicit_retry = v == "1";
                    continue;
                }
                if lower == "x-lindo-connection-probe" {
                    connection_probe = v == "1" && method_upper == "GET" && url == "https://linux.do/about.json";
                    continue;
                }
                if lower == "x-lindo-referer" {
                    if v.starts_with("https://linux.do/") {
                        custom_referrer = v;
                    }
                    continue;
                }
                if lower == "discourse-background" && v == "true" {
                    is_background = true;
                }
                if lower == "accept" && v.to_lowercase().starts_with("text/html") {
                    expects_html = true;
                }
                if !["cookie", "host", "origin", "referer", "user-agent", "content-length"]
                    .contains(&lower.as_str())
                {
                    safe_headers.insert(k, v);
                }
            }
        }

        let is_timings_req = method_upper == "POST"
            && url.split(['?', '#']).next() == Some("https://linux.do/topics/timings");
        if is_timings_req {
            is_background = true;
        }
        let is_write = method_upper != "GET" && method_upper != "HEAD";
        let passive_poll = BridgeRuntime::is_passive_poll(is_background, &method_upper, url);
        let req_priority = if is_background || is_timings_req {
            RequestPriority::Low
        } else if is_write {
            RequestPriority::High
        } else {
            RequestPriority::Normal
        };

        let cooldown_wait_ms: u64 = 0;
        let mut pace_wait_ms: u64 = 0;
        let mut retried = false;
        let silent_cf_revalidated = false;
        let verify_attempted = false;
        let verify_round: Option<u64> = None;
        let verify_cooldown_ms: u64 = 0;
        let ineffective_clearance = false;
        let mut joined_active_verify = false;

        {
            let rt = self.inner.lock().unwrap();
            if !in_verification {
                if rt.login_window_open { return Err("正在确认登录账号，请稍后再试".into()); }
                if rt.verifying {
                    if is_background || is_timings_req {
                        return Ok(SiteHttpResponse {
                            status: 403,
                            body: format!("{CF_CHALLENGE_PREFIX}verifying"),
                            is_challenge: true,
                            is_unauthenticated: false,
                            rate_limited_ms: None,
                            diag: Some(SiteHttpDiag {
                                local_cooldown: true,
                                ..Default::default()
                            }),
                        });
                    }
                    joined_active_verify = true;
                }
                if is_background {
                    if let Some(response) = rt.background_backoff(Instant::now()) {
                        return Ok(response);
                    }
                }
            }
        }

        if joined_active_verify {
            return Err("请先完成已打开的站点验证，再重试操作".into());
        }
        // Reuse failures on the same route. Only an explicit probe on a changed
        // network may discard a cached failure. It still joins a live flight.
        #[cfg(windows)]
        let fresh_probe = connection_probe && !is_background && crate::ech_desktop::windows_route_change_pending();
        #[cfg(not(windows))]
        let fresh_probe = false;
        let mut bootstrap_ticket = (!in_verification && !self.has_ready_origin())
            .then(|| self.queue_bootstrap(explicit_retry || fresh_probe, is_background));

        if !expects_html {
            safe_headers
                .entry("X-Requested-With".to_string())
                .or_insert_with(|| "XMLHttpRequest".to_string());
            if is_timings_req {
                safe_headers
                    .entry("Discourse-Background".to_string())
                    .or_insert_with(|| "true".to_string());
                safe_headers
                    .entry("X-SILENCE-LOGGER".to_string())
                    .or_insert_with(|| "true".to_string());
            } else if !is_background {
                safe_headers
                    .entry("Discourse-Present".to_string())
                    .or_insert_with(|| "true".to_string());
            }
            if is_logged_in {
                safe_headers
                    .entry("Discourse-Logged-In".to_string())
                    .or_insert_with(|| "true".to_string());
            }
        }

        let creating_post = !is_background && method_upper == "POST" && url == "https://linux.do/posts.json";
        let bridge_timeouts = if creating_post {
            crate::net_policy::POST_CREATION_TIMEOUTS
        } else {
            compute_bridge_timeouts(!is_write, is_background, is_timings_req)
        };
        // Optional polls and private reads must not fan out into a JS guest read,
        // a native replay and a separate session confirmation on a single denial.
        let single_auth_read = is_background || matches!(url.split('?').next().unwrap_or(url),
            "https://linux.do/read.json" | "https://linux.do/search.json" |
            "https://linux.do/search/query.json" | "https://linux.do/u/search/users.json");
        let build_script = |force_no_store: bool| -> String {
            build_http_bridge_script(
                url,
                &method_upper,
                &safe_headers,
                &form,
                &custom_referrer,
                force_no_store,
                &csrf_owner,
                bridge_timeouts,
                single_auth_read,
            )
        };

        let original_read = || {
            if is_background || expects_html || form.is_some() { return None; }
            ForumReadTarget::from_request(&method_upper, url).map(|target| RecoveryRead {
                target, headers: safe_headers.clone(), referrer: custom_referrer.clone(), session_generation: Some(session_gen), response: None,
            })
        };

        let idempotent = !in_verification && !connection_probe && (method_upper == "GET" || method_upper == "HEAD");
        let operation = (idempotent && !is_background)
            .then(|| Self::challenge_read_key(session_gen, &method_upper, url));
        // Background identity checks must not trigger a second recovery+replay chain
        // alongside the independent session/document confirmation below.
        let passive_auth_read = idempotent && is_background
            && !is_logout_exempt_from_session_recovery(&method_upper, url)
            && (url.starts_with("https://linux.do/session/current.json")
                || url.starts_with("https://linux.do/notifications.json")
                || url.starts_with("https://linux.do/chat/api/me/channels"));
        let explicit_retry = self.inner.lock().unwrap().claim_retry(Instant::now(), operation, explicit_retry);
        let guard_write = is_write && !in_verification && !url.contains("/session/otp/") &&
            !url.contains("/user-api-key") && !is_logout_exempt_from_session_recovery(&method_upper, url);
        if guard_write { self.check_write_session(session_gen)?; }
        let mut budget = AttemptBudget::for_request(idempotent);
        let mut call_deadline = CallDeadline::for_request(idempotent, is_background, Instant::now());
        let mut auth_replayed = false;
        let mut force_no_store_replay = false;
        let dispatch_backoff = |rt: &BridgeRuntime| {
            let now = Instant::now();
            rt.request_backoff_for_dispatch(now, operation, explicit_retry).or_else(|| {
                if is_background {
                    rt.background_backoff(now).or_else(|| {
                        if passive_poll { rt.passive_poll_post_verify_backoff(now) } else { None }
                    })
                } else {
                    None
                }
            })
        };
        let route_start = crate::ech_desktop::diagnostic_route();
        let mut rate_limit_epoch_at_dispatch: u64;
        let route_ticket = crate::ech_desktop::route_ticket();

        // Execute fetch inside scoped `account_lock.read()` + `PriorityGate` (always released before verification!)
        let (eval_res, request_navigation) = loop {
            {
                let rt = self.inner.lock().unwrap();
                if is_background && !in_verification {
                    let now = Instant::now();
                    if let Some(response) = rt.background_backoff(now).or_else(|| {
                        if passive_poll { rt.passive_poll_post_verify_backoff(now) } else { None }
                    }) {
                        return Ok(response);
                    }
                }
                rate_limit_epoch_at_dispatch = rt.rate_limit_epoch;
            }
            if !in_verification && call_deadline.is_expired(Instant::now()) {
                return Err("请求超出端到端逻辑时限，请稍后重试".to_string());
            }
            let _acct = if in_verification {
                None
            } else {
                Some(self.account_lock.read().await)
            };
            if !in_verification && self.session_generation.load(Ordering::Acquire) != session_gen {
                return Err("账号会话已切换，请求已取消".to_string());
            }

            let _permit = if in_verification {
                None
            } else {
                Some(self.priority_gate.acquire(req_priority).await)
            };
            let _fg_guard = if !in_verification && !is_background {
                Some(FgRequestGuard::enter(&self.active_fg_requests))
            } else {
                None
            };

            if !in_verification {
                {
                    let rt = self.inner.lock().unwrap();
                    if rt.login_window_open {
                        return Err("正在确认登录账号，请稍后再试".into());
                    }
                    if let Some(response) = dispatch_backoff(&rt) {
                        return Ok(response);
                    }
                    rate_limit_epoch_at_dispatch = rt.rate_limit_epoch;
                }
                let now_pace = Instant::now();
                let min_floor = if is_background || is_timings_req { 1.6 } else { 0.0 };
                let window_wait = self.sliding_pacer.lock().unwrap().reserve(now_pace);
                let bucket_wait = self.api_pacer.lock().unwrap().reserve(now_pace, min_floor);
                let ech_micro_wait = self
                    .ech_micro_pacer
                    .lock()
                    .unwrap()
                    .reserve(crate::ech_desktop::current_snapshot().active, now_pace);
                // The low-priority gate serializes background dispatch, but
                // fast replies can still bunch up on resume. Overlap all waits.
                let poll_wait = if passive_poll {
                    self.inner.lock().unwrap().passive_poll_wait(now_pace)
                } else {
                    Duration::ZERO
                };
                let pace_wait = window_wait.max(bucket_wait).max(ech_micro_wait).max(poll_wait);
                if !pace_wait.is_zero() {
                    pace_wait_ms += pace_wait.as_millis() as u64;
                    tokio::time::sleep(pace_wait).await;
                }
                let pending = self.verify_coord.lock().unwrap().pending_forum_read();
                if let Some(pending) = pending {
                    let read = original_read().ok_or(FORUM_CONNECTION_PENDING)?;
                    let _verify = self.verify_lock.try_lock().map_err(|_| FORUM_CONNECTION_PENDING)?;
                    let _nav = self.nav_lock.read().await;
                    let (result, reply) = self.read_forum_for_recovery(app, &pending.timeline, &read).await;
                    if result.reached_forum() {
                        self.mark_forum_ready();
                        if self.verify_coord.lock().unwrap().finish_pending_connection(pending.timeline.round, Instant::now()) {
                            self.challenge_loop_detector
                                .lock()
                                .unwrap()
                                .note_verify_passed(now_epoch_ms());
                            {
                                let mut rt = self.inner.lock().unwrap();
                                let until = Instant::now() + Duration::from_secs(20);
                                rt.post_verify_bg_quiet_until =
                                    Some(rt.post_verify_bg_quiet_until.map_or(until, |old| old.max(until)));
                            }
                            let mut timeline = pending.timeline;
                            let (level, summary) = timeline.finish_recovery(OriginRecovery::Ready);
                            timeline.log(app, level, summary);
                            Self::announce_ready_connection(app, timeline.round, pending.target.url == read.target.url);
                        }
                        break (reply, self.nav_nonce_seq.load(Ordering::Acquire));
                    }
                    if result != ReadResult::Challenge && reply["status"].as_u64().is_some_and(|n| n >= 400) {
                        break (reply, self.nav_nonce_seq.load(Ordering::Acquire));
                    }
                    return Err(FORUM_CONNECTION_PENDING.into());
                }
                self.ensure_ready_with_ticket(false, bootstrap_ticket.take()).await?;
                let (verifying_now, boot_challenged) = {
                    let rt = self.inner.lock().unwrap();
                    if rt.login_window_open { return Err("正在确认登录账号，请稍后再试".into()); }
                    if let Some(response) = dispatch_backoff(&rt) {
                        return Ok(response);
                    }
                    (rt.verifying, rt.bootstrap_challenged)
                };
                if verifying_now || boot_challenged {
                    if boot_challenged && !is_background && method_upper == "GET" {
                        if !url.contains("/session/") && !url.contains("/user-api-key/") {
                            self.inner.lock().unwrap().last_challenge_url = Some(url.to_string());
                        }
                    }
                    let _ = (is_timings_req, boot_challenged, verifying_now);
                    return Ok(SiteHttpResponse {
                        status: 403,
                        body: format!("{CF_CHALLENGE_PREFIX}verifying"),
                        is_challenge: true,
                        is_unauthenticated: false,
                        rate_limited_ms: None,
                        diag: Some(SiteHttpDiag {
                            local_cooldown: true,
                            pace_wait_ms,
                            cooldown_wait_ms,
                            ..Default::default()
                        }),
                    });
                }


            }

            let script = build_script(force_no_store_replay);
            let eval_started = Instant::now();
            let navigation;
            let raw_eval = if in_verification {
                navigation = self.nav_nonce_seq.load(Ordering::Acquire);
                native_call(
                    "evaluate",
                    json!({ "script": script }),
                    bridge_timeouts.rust_ipc_timeout_secs,
                )
                .await
            } else {
                let _nav = self.nav_lock.read().await;
                // A single low-priority permit is held through dispatch.
                // Stamp actual bridge handoff, never a cancelled reservation.
                if is_background {
                    let mut rt = self.inner.lock().unwrap();
                    if let Some(response) = dispatch_backoff(&rt) {
                        return Ok(response);
                    }
                    if passive_poll {
                        let now = Instant::now();
                        if call_deadline.is_expired(now) {
                            return Err("后台检查已超时，等待下次刷新".into());
                        }
                        rt.last_passive_poll = Some(now);
                    }
                }
                // Bootstrap may have navigated since the request started. Bind the response to the document that sent it.
                navigation = self.nav_nonce_seq.load(Ordering::Acquire);
                if creating_post && is_logged_in && self.log_reply_session(app, session_gen).await == Some(false) {
                    emit_diag(app, "WARN", "AUTH", "WriteSession", "浏览器缺少登录凭据，未提交内容",
                        Some("local=true sent=false reason=browser_session_missing"));
                    return Err("浏览器登录状态已丢失，本次操作未发送。请重新登录后重试".into());
                }
                if guard_write { self.check_write_session(session_gen)?; }
                if let Some(response) = dispatch_backoff(&self.inner.lock().unwrap()) {
                    return Ok(response);
                }
                native_call(
                    "evaluate",
                    json!({ "script": script }),
                    bridge_timeouts.rust_ipc_timeout_secs,
                )
                .await
            };

            if creating_post {
                let failure_phase = match &raw_eval {
                    Ok(v) if v.get("netErr").is_some() || v["originLost"] == true => {
                        Some(v["phase"].as_str().unwrap_or("unknown"))
                    }
                    Err(_) => Some("native_evaluate"),
                    _ => None,
                };
                if let Some(phase) = failure_phase {
                    let value = raw_eval.as_ref().ok();
                    let local_timeout = value.and_then(|v| v["timedOut"].as_bool());
                    let status = value.and_then(|v| v["responseStatus"].as_u64());
                    emit_diag(app, "WARN", "NETWORK", "PostTransport", "发布请求中断",
                        Some(&json!({
                            "phase": phase, "elapsedMs": eval_started.elapsed().as_millis(),
                            "localTimerFired": local_timeout, "responseStatus": status,
                            "fetchTimeoutMs": bridge_timeouts.fetch_timeout_ms, "hardCapMs": bridge_timeouts.js_hard_cap_ms,
                        }).to_string()));
                    let message = if matches!(phase, "init" | "csrf") {
                        "发送前的连接准备中断，内容尚未提交，请稍后再试"
                    } else if form.as_ref().is_some_and(|f| f.contains_key("topic_id")) {
                        "未收到完整的回复回执，请先查看话题，确认后再决定是否重发"
                    } else if form.as_ref().and_then(|f| f.get("archetype")).is_some_and(|a| a == "private_message") {
                        "未收到完整的私信回执，请先查看已发送的私信，再决定是否重发"
                    } else {
                        "未收到完整的发帖回执，请先查看话题列表，再决定是否重发"
                    };
                    return Err(message.into());
                }
            }

            // Check transient network/origin failure or retryable 502/503/504 (STRICTLY idempotent GET/HEAD only!)
            // On IPC timeout/channel error (`Err`), probe actual WebView status/origin instead of blindly assuming
            // `originLost = true` (which previously force-reloaded `/about` and aborted sibling in-flight fetches!).
            let (is_net_or_origin_err, is_origin_lost, is_transient_5xx) = match &raw_eval {
                Ok(v) if v.is_object() => {
                    let origin_lost = v.get("originLost").and_then(|b| b.as_bool()) == Some(true);
                    let net_err = v.get("netErr").is_some();
                    let st = v.get("status").and_then(|s| s.as_u64()).unwrap_or(0) as u16;
                    let cf = v.get("challenge").and_then(|s| s.as_str()).unwrap_or("");
                    let ct = v.get("contentType").and_then(|s| s.as_str()).unwrap_or("");
                    let bd = v.get("body").and_then(|s| s.as_str()).unwrap_or("");
                    let is_cf = Self::is_cf_challenge_response(st, cf, ct, bd);
                    (
                        origin_lost || net_err,
                        origin_lost,
                        !origin_lost && !net_err && is_transient_retryable_status(st, is_cf),
                    )
                }
                _ => {
                    let terminated = native_call("status", json!({}), 3)
                        .await
                        .ok()
                        .and_then(|s| s.get("processTerminated")?.as_bool())
                        .unwrap_or(false);
                    let origin_ok = if terminated {
                        false
                    } else {
                        native_call(
                            "evaluate",
                            json!({
                                "isolated": true,
                                "script": "location.origin === 'https://linux.do'"
                            }),
                            3,
                        )
                        .await
                        .ok()
                        .and_then(|b| b.as_bool())
                        .unwrap_or(true)
                    };
                    (true, !origin_ok, false)
                }
            };

            if (is_net_or_origin_err || is_transient_5xx)
                && idempotent
                && !self.inner.lock().unwrap().verifying
            {
                if let Some(attempt_idx) = budget.try_consume_transient() {
                    retried = true;
                    if is_origin_lost {
                        self.inner.lock().unwrap().origin_ready = false;
                        let _ = self.ensure_ready(true).await;
                    } else {
                        let wait_ms = transient_backoff_ms(attempt_idx, rand::random::<f64>());
                        // Release permit during backoff sleep so other lanes keep moving!
                        drop(_fg_guard);
                        drop(_permit);
                        drop(_acct);
                        tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                    }
                    continue;
                }
            }

            let forum_write = creating_post || (is_write && url.starts_with("https://linux.do/posts/"));
            let unconfirmed = "发布结果暂未确认，草稿已保留，请先查看原帖或话题列表再决定是否重发";
            let val = raw_eval.map_err(|err| if forum_write { unconfirmed.to_string() } else { err })?;
            if forum_write && val["targetDispatched"] != false && (val["originLost"] == true || val["netErr"].is_string()) {
                return Err(unconfirmed.into());
            }
            if val.get("originLost").and_then(|v| v.as_bool()) == Some(true) {
                return Err("内置网页上下文正在唤醒，请重试".to_string());
            }
            if let Some(net_err) = val.get("netErr").and_then(|v| v.as_str()) {
                return Err(format!("网络请求超时或中断: {net_err}"));
            }

            if let Some(local) = local_csrf_cooldown(&val) {
                return Ok(local);
            }
            if idempotent
                && !single_auth_read
                && !auth_replayed
                && is_logged_in
                && !is_timings_req
                && !url.contains("/session/otp/")
            {
                let st = val.get("status").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
                let cf = val.get("challenge").and_then(|v| v.as_str()).unwrap_or("");
                let ct = val.get("contentType").and_then(|v| v.as_str()).unwrap_or("");
                let bd = val.get("body").and_then(|v| v.as_str()).unwrap_or("");
                let discourse_user = val
                    .get("discourseUser")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let is_cf = Self::is_cf_challenge_response(st, cf, ct, bd);
                let is_unauth_err = !is_cf && Self::is_unauthenticated_response(st, bd);
                let is_session_404 = !is_cf && st == 404 && url.contains("/session/current.json");
                let is_suspect_pm_or_restricted_404 = !is_cf
                    && !is_background
                    && st == 404
                    && method_upper == "GET"
                    && discourse_user.is_empty()
                    && Self::is_auth_sensitive_404_path(url);

                if !is_logout_exempt_from_session_recovery(&method_upper, url)
                    && (is_unauth_err || is_session_404 || is_suspect_pm_or_restricted_404)
                {
                    auth_replayed = true;
                    // Release concurrency permit & account lock before verifying/recovering cookies!
                    drop(_fg_guard);
                    drop(_permit);
                    drop(_acct);
                    if self.shared_session_recovery(session_gen, navigation, is_background, self.recover_session_for_replay()).await {
                        if self.session_generation.load(Ordering::Acquire) != session_gen {
                            return Err("账号会话已切换，请求已取消".to_string());
                        }
                        retried = true;
                        force_no_store_replay = true;
                        continue;
                    }
                }
            }

            break (val, navigation);
        };

        // Post-fetch session generation double-guard: discard stale-account responses if account switched mid-flight!
        if !in_verification && self.session_generation.load(Ordering::Acquire) != session_gen {
            return Err("账号会话已切换，过期响应已丢弃".to_string());
        }

        let logged_out_hdr = eval_res
            .get("loggedOutHeader")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if !in_verification
            && !single_auth_read
            && !auth_replayed
            && eval_res["status"].as_u64().is_some_and(|s| (200..300).contains(&s))
            && eval_res["challenge"].as_str().is_none_or(str::is_empty)
            && is_logged_in
            && !logged_out_hdr.is_empty()
            && !is_logout_exempt_from_session_recovery(&method_upper, url)
        {
            if let Some(eng) = app.try_state::<Arc<BridgeEngine>>() {
                let eng_clone = Arc::clone(&eng);
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    if eng_clone.shared_session_recovery(session_gen, request_navigation, true, eng_clone.recover_session_for_replay()).await {
                        if let Some((username, _)) = eng_clone.passive_identity(session_gen, request_navigation) {
                            let _ = app_clone.emit(
                                "lindo://session-login-hint",
                                json!({ "username": username, "needed": false }),
                            );
                        }
                        emit_diag(
                            &app_clone,
                            "INFO",
                            "AUTH",
                            "LoggedOutHeaderHeal",
                            "捕获 discourse-logged-out 弱信号，已单飞复核并同步会话",
                            None,
                        );
                    }
                });
            }
        }

        let status = eval_res
            .get("status")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| "Empty WebKit fetch status".to_string())? as u16;
        if auth_replayed && (200..300).contains(&status) {
            if let Some((username, _)) = self.passive_identity(session_gen, request_navigation) {
                let _ = app.emit(
                    "lindo://session-login-hint",
                    json!({ "username": username, "needed": false }),
                );
            }
            emit_diag(
                app,
                "INFO",
                "AUTH",
                "SessionRecovered",
                "检测到瞬态登录态未生效，已自动同步会话并恢复请求",
                Some(&format!("method={method_upper} status={status}")),
            );
        }
        let raw_body = eval_res
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cf_header = eval_res
            .get("challenge")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let raw_content_type = eval_res
            .get("contentType")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        // Authoritative Cloudflare challenge detection & transparent server response passthrough:
        // - `403` / `429` / `503` with `cf-mitigated: challenge` (or HTML challenge page) is classified truthfully as a challenge.
        // - Genuine Discourse 429 responses pass straight through with their authentic server body & `Retry-After` without local lockouts.
        let is_challenge =
            Self::is_cf_challenge_response(status, cf_header, raw_content_type, &raw_body);
        let is_challenge_429 = status == 429 && is_challenge;
        let body = if is_challenge {
            if raw_body.starts_with(CF_CHALLENGE_PREFIX) {
                raw_body
            } else {
                format!("{CF_CHALLENGE_PREFIX}{raw_body}")
            }
        } else {
            raw_body
        };
        let had_unauth_logged_hdr = eval_res
            .get("hadUnauthLoggedHeader")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let is_unauth = Self::is_unauthenticated_response(status, &body);

        let wait_hint = server_wait_hint(&eval_res, (now_epoch_ms() / 1000) as i64);
        let rate_limited_ms = wait_hint.map(|(ms, _)| ms);
        if status == 429 {
            let now = Instant::now();
            if !(eval_res["responseSource"] == "csrf" && eval_res["sharedCsrf"] == true) {
                self.api_pacer.lock().unwrap().on_rate_limit(now);
            }
            if let Some(ms) = rate_limited_ms {
                let is_json_429 = !is_challenge && body.trim_start().starts_with('{');
                let lower_req_url = url.to_ascii_lowercase();
                let is_search_endpoint = lower_req_url.contains("/search.json")
                    || lower_req_url.contains("/search/query.json")
                    || lower_req_url.contains("/u/search/users.json")
                    || lower_req_url.contains("/tags/filter/search");
                // Action-scoped Discourse JSON 429s (write actions or search rate limits) must not lock out
                // unrelated foreground reads globally; only pace/cool background traffic.
                let is_action_only_429 = is_json_429 && (is_write || is_search_endpoint);
                let mut rt = self.inner.lock().unwrap();
                if !is_timings_req {
                    if is_background || !is_action_only_429 {
                        rt.record_wait(now, ms, is_background, false);
                    } else if is_search_endpoint {
                        rt.record_wait(now, ms.min(15_000), true, false);
                    }
                }
            }
        }
        if is_timings_req {
            self.note_timing_response(Instant::now(), is_challenge, rate_limited_ms);
            if is_challenge_429 {
                self.challenge_loop_detector.lock().unwrap().note_background_challenge_429(now_epoch_ms());
            }
        } else if is_challenge {
            if is_write && !is_challenge_429 {
                self.verify_coord.lock().unwrap().note_write_challenge();
            }
            let had_healthy_cf = self.cf_authority.lock().unwrap().has_healthy_incumbent();
            let carried_cf = {
                let raw = self.state.lock().unwrap().raw_cookies.clone();
                Self::parse_cookie_map(&raw).remove("cf_clearance")
            };
            if is_background {
                let now = Instant::now();
                let (bg_escalated, bg_write_streak) = {
                    let mut tr = self.bg_challenge_tracker.lock().unwrap();
                    let esc = tr.note_background_challenge_with_health(is_write, had_healthy_cf, now);
                    (esc, tr.consecutive_write_hits())
                };
                if is_challenge_429 {
                    self.challenge_loop_detector
                        .lock()
                        .unwrap()
                        .note_background_challenge_429(now_epoch_ms());
                    self.emit_challenge_loop_hint_if_changed(app);
                }
                if bg_escalated && !is_challenge_429 {
                    self.cf_authority
                        .lock()
                        .unwrap()
                        .note_challenged(carried_cf.as_deref());
                }
                let mut rt = self.inner.lock().unwrap();
                let bg_cool_secs = if is_write && bg_write_streak == 1 && !bg_escalated {
                    10
                } else {
                    30
                };
                rt.pause_background(now + Duration::from_secs(bg_cool_secs));
            } else {
                if !is_challenge_429 {
                    self.cf_authority
                        .lock()
                        .unwrap()
                        .note_challenged(carried_cf.as_deref());
                }
                let emit_cf_attention = if is_challenge_429 {
                    let now_ms = now_epoch_ms();
                    let ech_snap = crate::ech_desktop::current_snapshot();
                    let (rotated_sticky, pass_age, chl_count) = {
                        let mut det = self.challenge_loop_detector.lock().unwrap();
                        det.note_challenge_429(now_ms);
                        let rot = det.should_rotate_ech_sticky_ip_on_challenge_429(
                            ech_snap.active,
                            in_verification,
                            now_ms,
                        );
                        (
                            rot,
                            det.last_pass_age_secs(now_ms),
                            det.recent_challenge_429_count(now_ms),
                        )
                    };
                    if rotated_sticky {
                        let _ = lindo_ech::rotate_sticky_ip_for_challenge();
                        emit_diag(
                            app,
                            "INFO",
                            "NETWORK",
                            "EchGateway",
                            "短间隔重复触发 challenge-429，已轮换 ECH stickyIp 边缘节点 (30m 冷宫)",
                            Some(&format!(
                                "stickyIp={} lastPassAge={}s chl429={chl_count}",
                                if ech_snap.sticky_ip.is_empty() { "auto" } else { &ech_snap.sticky_ip },
                                pass_age.map(|v| v as i64).unwrap_or(-1)
                            )),
                        );
                    }
                    self.emit_challenge_loop_hint_if_changed(app);
                    self.record_operation_challenge(
                        true, rate_limited_ms, in_verification, Instant::now(), operation, explicit_retry,
                    )
                } else if !in_verification
                    && self.verify_coord.lock().unwrap().pending_connection().is_none()
                {
                    self.inner.lock().unwrap().cf_attention_notified = true;
                    true
                } else {
                    false
                };
                if emit_cf_attention {
                    let _ = app.emit("lindo://cf-attention-needed", true);
                }
            }
        } else if (200..300).contains(&status) {
            let now = Instant::now();
            self.api_pacer.lock().unwrap().on_success(now);
            let same_epoch = self.inner.lock().unwrap().rate_limit_epoch == rate_limit_epoch_at_dispatch;
            let confirmed_read = operation.is_some()
                && same_epoch
                && !had_unauth_logged_hdr
                && Self::healthy_api_payload(&body);
            if confirmed_read {
                crate::ech_desktop::record_route_success(route_ticket);
            }
            let healthy_after_challenge = !is_background && same_epoch
                && (confirmed_read || is_write)
                && self.cf_429_classifier.lock().unwrap().confirm_read(operation, now, explicit_retry);
            let has_unresolved_bg_writes = {
                let mut tr = self.bg_challenge_tracker.lock().unwrap();
                tr.note_healthy_response(is_write);
                tr.has_unresolved_write_challenges()
            };
            let has_any_unresolved_writes = if !is_background {
                let mut coord = self.verify_coord.lock().unwrap();
                coord.note_healthy_response(is_write, has_unresolved_bg_writes);
                has_unresolved_bg_writes || coord.has_unresolved_write_challenge()
            } else {
                if is_write && !has_unresolved_bg_writes && self.cf_authority.lock().unwrap().has_healthy_incumbent() {
                    self.verify_coord
                        .lock()
                        .unwrap()
                        .note_healthy_response(true, false);
                }
                has_unresolved_bg_writes
                    || self
                        .verify_coord
                        .lock()
                        .unwrap()
                        .has_unresolved_write_challenge()
            };
            let clear_banner = {
                let mut rt = self.inner.lock().unwrap();
                if healthy_after_challenge {
                    rt.challenge_429_streak = 0;
                    rt.fg_challenge_until = None;
                }
                if !is_background {
                    if confirmed_read {
                        rt.clear_rate_limit_if_epoch(rate_limit_epoch_at_dispatch);
                    }
                    rt.bootstrap_challenged = false;
                    // Never clear `bg_challenge_until` or hide `cf-attention-needed` on a foreground GET 200
                    // while ANY write challenge (foreground or background) remains unresolved!
                    if !has_any_unresolved_writes && healthy_after_challenge {
                        rt.bg_challenge_until = None;
                        rt.pending_interactive_challenge = false;
                        rt.last_challenge_url = None;
                        if rt.cf_attention_notified {
                            rt.cf_attention_notified = false;
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                } else if is_write && !has_any_unresolved_writes {
                    rt.bg_challenge_until = None;
                    rt.pending_interactive_challenge = false;
                    if rt.cf_attention_notified {
                        rt.cf_attention_notified = false;
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if clear_banner {
                let _ = app.emit("lindo://cf-attention-needed", false);
            }
            if !is_background && !has_any_unresolved_writes {
                let live_cf = {
                    let raw = self.state.lock().unwrap().raw_cookies.clone();
                    Self::parse_cookie_map(&raw).remove("cf_clearance")
                };
                if let Some(cf_val) = live_cf {
                    let ts = now_epoch_ms();
                    self.cf_authority.lock().unwrap().confirm_healthy(&cf_val, ts);
                }
            }
        }

        if !in_verification && !is_background && is_challenge && method_upper == "GET" {
            if !url.contains("/session/") && !url.contains("/user-api-key/") {
                self.inner.lock().unwrap().last_challenge_url = Some(url.to_string());
            }
        }

        if !in_verification && is_challenge && method_upper == "POST" && url == "https://linux.do/posts.json" {
            if let Some(id) = form.as_ref().and_then(|f| f.get("topic_id")).and_then(|id| id.parse::<u64>().ok()) {
                self.inner.lock().unwrap().last_challenge_url = Some(format!("https://linux.do/t/{id}"));
            }
        }

        // Sync rotated _t cookies synchronously on writes/auth, and asynchronously in background on periodic reads so UI never waits!
        if !in_verification && (200..400).contains(&status) && !is_challenge {
            let should_sync = {
                let mut rt = self.inner.lock().unwrap();
                let elapsed_ok = rt
                    .last_cookie_sync
                    .map(|t| t.elapsed() >= Duration::from_secs(20))
                    .unwrap_or(true);
                if !idempotent || url.contains("/session/") || elapsed_ok {
                    rt.last_cookie_sync = Some(Instant::now());
                    true
                } else {
                    false
                }
            };
            if should_sync {
                let expect_auth = url.contains("/session/otp/");
                if !idempotent || url.contains("/session/") {
                    let _ = self.sync_cookies_from_webkit(expect_auth).await;
                } else if let Some(eng) = app.try_state::<Arc<BridgeEngine>>() {
                    let eng_clone = Arc::clone(&eng);
                    tauri::async_runtime::spawn(async move {
                        let _ = eng_clone.sync_cookies_from_webkit(false).await;
                    });
                }
            }
        }

        // A response from Discourse's identity endpoint can clear a stale re-login hint
        // immediately on authenticated 200, while `needed == true` is deferred to
        // `confirm_passive_expiry` -> `observe_guest_session` so an unconfirmed single 404
        // (or an interrupted pre-verify check) never leaves a false re-login banner stuck.
        if !in_verification && is_logged_in && method_upper == "GET" && url == "https://linux.do/session/current.json" {
            if let Some((username, _)) = self.passive_identity(session_gen, request_navigation) {
                if Self::session_login_hint(&eval_res, &username) == Some(false) {
                    let key = self.session_recovery_key(session_gen, request_navigation);
                    let mut rt = self.inner.lock().unwrap();
                    if rt.writes_paused(key, Instant::now()) { rt.uncertain_session = None; }
                    drop(rt);
                    let _ = app.emit("lindo://session-login-hint", json!({ "username": username, "needed": false }));
                }
            }
        }

        // Throttled non-blocking passive session expiry check (eliminates 4x synchronous request storm per click when `_t` expires!)
        let session_rejected = url.contains("/session/current.json")
            && !is_challenge
            && (status == 404
                || (status == 403
                    && (body.contains("\"invalid_access\"")
                        || body.contains("\"not_logged_in\""))));
        let weak_background_signal = passive_auth_read && !logged_out_hdr.is_empty();
        if !in_verification && !is_challenge && status != 429
            && (is_unauth || had_unauth_logged_hdr || session_rejected || weak_background_signal)
        {
            if let (Some(key), Some(eng)) = (
                self.session_recovery_key(session_gen, request_navigation),
                app.try_state::<Arc<BridgeEngine>>(),
            ) {
                if self.inner.lock().unwrap().begin_expiry_check(key, Instant::now()) {
                    let eng_clone = Arc::clone(&eng);
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        eng_clone.confirm_passive_expiry(
                            &app_clone, session_gen, request_navigation, key, passive_auth_read,
                        ).await;
                    });
                }
            }
        }

        let cf_ray = eval_res
            .get("cfRay")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string());
        let retry_after = eval_res
            .get("retryAfter")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string());
        let content_type = eval_res
            .get("contentType")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string());
        let request_id = eval_res
            .get("requestId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string());
        let csrf_refreshed = eval_res
            .get("csrfRefreshed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let guest_fallback = eval_res
            .get("guestFallback")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let body_bytes = body.len();

        Ok(SiteHttpResponse {
            status,
            body,
            is_challenge,
            is_unauthenticated: is_unauth,
            rate_limited_ms,
            diag: Some(SiteHttpDiag {
                cf_ray,
                cf_mitigated: if cf_header.is_empty() {
                    None
                } else {
                    Some(cf_header.to_string())
                },
                retry_after,
                content_type,
                request_id,
                local_cooldown: false,
                is_challenge_429,
                pace_wait_ms,
                cooldown_wait_ms,
                retried,
                silent_cf_revalidated,
                verify_attempted,
                verify_round,
                verify_cooldown_ms,
                ineffective_clearance,
                csrf_refreshed,
                guest_fallback,
                body_bytes,
                ..SiteHttpDiag::response_context(&eval_res, route_start, wait_hint.map(|(_, source)| source))
            }),
        })
    }

    async fn probe_current_session_logged_in(&self) -> Option<bool> {
        if self.inner.lock().unwrap().verifying {
            return None;
        }
        let script = r#"(async () => {
            if (location.origin !== 'https://linux.do') return { originLost: true };
            try {
                const r = await fetch('/session/current.json', {
                    method: 'GET',
                    credentials: 'include',
                    cache: 'no-store',
                    referrer: 'https://linux.do/',
                    headers: { 'Accept': 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest', 'Discourse-Background': 'true' },
                    signal: AbortSignal.timeout(8000)
                });
                return {
                    status: r.status,
                    body: await r.text(),
                    challenge: r.headers.get('cf-mitigated') || '',
                    contentType: r.headers.get('content-type') || ''
                };
            } catch (_) {
                return { netErr: true };
            }
        })()"#;
        let val = {
            let _nav = self.nav_lock.read().await;
            native_call("evaluate", json!({ "script": script }), 12)
                .await
                .ok()?
        };
        if val.get("originLost").and_then(|b| b.as_bool()) == Some(true)
            || val.get("netErr").and_then(|b| b.as_bool()) == Some(true)
        {
            return None;
        }
        let st = val.get("status").and_then(|v| v.as_u64())? as u16;
        let body = val.get("body").and_then(|v| v.as_str()).unwrap_or("");
        let cf = val.get("challenge").and_then(|v| v.as_str()).unwrap_or("");
        let ct = val.get("contentType").and_then(|v| v.as_str()).unwrap_or("");
        if Self::is_cf_challenge_response(st, cf, ct, body) || st >= 500 || st == 429 {
            return None;
        }
        let logged_in = (200..300).contains(&st)
            && serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|v| {
                    v.get("current_user")?
                        .get("username")?
                        .as_str()
                        .map(|s| !s.is_empty())
                })
                .unwrap_or(false);
        Some(logged_in)
    }

    // A saved account is not a fresh browser login. Never persist or reuse proof
    // after a credential change. Passive expiry checks deliberately ignore this.
    fn browser_login_key(&self) -> Option<[u8; 32]> {
        let generation = self.session_generation.load(Ordering::Acquire);
        let (name, token) = self.passive_identity(generation, self.nav_nonce_seq.load(Ordering::Acquire))?;
        let token = token.filter(|t| !t.is_empty())?;
        Some(Self::identity_digest(generation, 0, name, token))
    }

    fn note_browser_login(&self, now: Instant) {
        let proof = self.browser_login_key().map(|key| (key, now));
        self.inner.lock().unwrap().browser_login_proof = proof;
    }

    pub fn recent_browser_login_ms(&self, now: Instant) -> u64 {
        let Some((key, at)) = self.inner.lock().unwrap().browser_login_proof else { return 0 };
        if self.browser_login_key() != Some(key) { return 0; }
        Duration::from_secs(8).saturating_sub(now.saturating_duration_since(at)).as_millis() as u64
    }

    fn session_recovery_key(&self, generation: u64, navigation: u64) -> Option<[u8; 32]> {
        let (account, token) = self.passive_identity(generation, navigation)?;
        Some(Self::identity_digest(generation, navigation, account, token.unwrap_or_default()))
    }

    fn identity_digest(generation: u64, navigation: u64, account: String, token: String) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        let mut digest = Sha256::new();
        digest.update(generation.to_be_bytes());
        digest.update(navigation.to_be_bytes());
        digest.update(Sha256::digest(account));
        digest.update(token);
        digest.finalize().into()
    }

    // Share the entire seed/probe/confirm sequence, not just the cookie write.
    // Only overlapping callers may use a positive result to replay their own read.
    async fn shared_session_recovery(
        &self, generation: u64, navigation: u64, background: bool,
        check: impl std::future::Future<Output = bool>,
    ) -> bool {
        const BACKGROUND_QUIET: Duration = Duration::from_secs(8);
        let started = Instant::now();
        let Some(key) = self.session_recovery_key(generation, navigation) else { return false };
        let mut last = self.session_recovery.lock().await;
        let still_current = || self.session_recovery_key(generation, navigation) == Some(key)
            && !self.inner.lock().unwrap().verifying;
        if !still_current() { return false; }
        if let Some(result) = last.as_ref().filter(|r| r.key == key) {
            if result.finished >= started { return result.recovered; }
            if background && !result.recovered && result.finished.elapsed() < BACKGROUND_QUIET {
                return false;
            }
        }
        let recovered = check.await;
        if !still_current() { return false; }
        *last = Some(SessionRecoveryResult { key, finished: Instant::now(), recovered });
        recovered
    }

    async fn recover_session_for_replay(&self) -> bool {
        if self.inner.lock().unwrap().verifying {
            return false;
        }
        if self.state.lock().unwrap().current_user.is_none() {
            return false;
        }
        // Atomically verify/re-seed `_t` into WKHTTPCookieStore (serialized by `cookie_lock` + XPC read-back barrier)
        let _ = self.seed_session_verified(true).await;
        match self.probe_current_session_logged_in().await {
            Some(true) => {
                let _ = native_call(
                    "evaluate",
                    json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; return true; })()" }),
                    4,
                )
                .await;
                true
            }
            Some(false) => {
                // Allow newly-seeded WKHTTPCookieStore cookie a brief 220ms propagation window to Networking XPC and re-check once
                tokio::time::sleep(Duration::from_millis(220)).await;
                if self.probe_current_session_logged_in().await == Some(true) {
                    let _ = native_call(
                        "evaluate",
                        json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; return true; })()" }),
                        4,
                    )
                    .await;
                    true
                } else {
                    false
                }
            }
            None => false,
        }
    }

    fn should_emit_relogin_hint_for_session_denial(browser_tokens: Option<&[Vec<u8>]>) -> bool {
        browser_tokens.is_some_and(|tokens| !tokens.is_empty())
    }

    fn login_hint_update_from_probe_evidence(
        expected_username: &str,
        browser_tokens: Option<&[Vec<u8>]>,
        evidence: &Value,
    ) -> Option<bool> {
        if !Self::should_emit_relogin_hint_for_session_denial(browser_tokens) {
            return None;
        }
        if evidence["authenticated"] == true {
            let matches_user = evidence
                .get("username")
                .and_then(|u| u.as_str())
                .map(|u| u.eq_ignore_ascii_case(expected_username))
                .unwrap_or(true);
            if matches_user {
                return Some(false);
            }
        }
        if evidence["sessionGuest"] == true && evidence["pageGuest"] != true {
            return Some(true);
        }
        None
    }

    fn session_login_hint(response: &Value, username: &str) -> Option<bool> {
        if response["redirected"].as_bool() != Some(false)
            || response["challenge"].as_str().is_some_and(|value| !value.is_empty()) {
            return None;
        }
        let body = response["body"].as_str()?;
        let mime = response["contentType"].as_str()?.split(';').next()?.trim().to_ascii_lowercase();
        match response["status"].as_u64()? {
            404 if body.is_empty() && matches!(mime.as_str(), "text/plain" | "application/json") => Some(true),
            200 if mime == "application/json" => {
                let session: Value = serde_json::from_str(body).ok()?;
                let user = session.get("current_user")?;
                if user.is_null() {
                    Some(true)
                } else if user["username"].as_str()?.eq_ignore_ascii_case(username) {
                    Some(false)
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    fn passive_identity(&self, generation: u64, navigation: u64) -> Option<(String, Option<String>)> {
        let st = self.state.lock().unwrap();
        if st.account_change_pending || self.session_generation.load(Ordering::Acquire) != generation ||
            self.nav_nonce_seq.load(Ordering::Acquire) != navigation {
            return None;
        }
        Some((st.current_user.as_ref()?.username.clone(), Self::parse_cookie_map(&st.raw_cookies).remove("_t")))
    }

    async fn browser_session_token() -> Option<Option<Vec<Vec<u8>>>> {
        let cookies = native_call("cookies", json!({}), 5).await.ok()?;
        Some(reply_cookie_digests(&cookies)?.remove("_t"))
    }

    fn can_confirm_official_session_expiry(
        browser_token_digests: Option<&[Vec<u8>]>,
        session_guest: bool,
        page_guest: Option<bool>,
    ) -> bool {
        let Some(digests) = browser_token_digests else {
            return false;
        };
        if digests.is_empty() {
            return false;
        }
        session_guest && page_guest == Some(true)
    }

    fn classify_session_probe_outcome(
        browser_token_digests: Option<&[Vec<u8>]>,
        required_digest: Option<&[u8]>,
        evidence: &Value,
    ) -> SessionProbeOutcome {
        let Some(digests) = browser_token_digests.filter(|d| !d.is_empty()) else {
            return SessionProbeOutcome::Unknown("missing_browser_t");
        };
        if let Some(req) = required_digest {
            if !digests.iter().any(|d| d.as_slice() == req) {
                return SessionProbeOutcome::Unknown("fallback_token_digest_mismatch");
            }
        }
        if evidence["authenticated"].as_bool() == Some(true) {
            if let Some(username) = evidence["username"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return SessionProbeOutcome::Authenticated {
                    username: username.to_string(),
                    user_id: evidence["userId"].as_i64(),
                };
            }
        }
        let session_guest = evidence["sessionGuest"].as_bool() == Some(true);
        let page_guest = evidence["pageGuest"].as_bool();
        if Self::can_confirm_official_session_expiry(Some(digests), session_guest, page_guest) {
            return SessionProbeOutcome::ConfirmedGuest;
        }
        match evidence["status"].as_u64() {
            None => SessionProbeOutcome::Unknown("probe_network_or_timeout"),
            Some(429) => SessionProbeOutcome::Unknown("probe_rate_limited_429"),
            Some(403) => SessionProbeOutcome::Unknown("probe_challenge_or_403"),
            Some(s) if s >= 500 => SessionProbeOutcome::Unknown("probe_server_error_5xx"),
            Some(_) => SessionProbeOutcome::Unknown("probe_inconclusive"),
        }
    }

    fn evaluate_fallback_rescue(
        expected_username: &str,
        outcome: SessionProbeOutcome,
        generation_matches: bool,
        sync_ok: bool,
    ) -> FallbackRescueDecision {
        if !generation_matches {
            return FallbackRescueDecision::PreserveAndBackoff("session_generation_changed");
        }
        match outcome {
            SessionProbeOutcome::Authenticated { username, .. } => {
                if !username.eq_ignore_ascii_case(expected_username) {
                    return FallbackRescueDecision::PreserveAndBackoff("authenticated_username_mismatch");
                }
                if !sync_ok {
                    return FallbackRescueDecision::PreserveAndBackoff("cookie_persistence_sync_failed");
                }
                FallbackRescueDecision::Recovered { username }
            }
            SessionProbeOutcome::ConfirmedGuest => FallbackRescueDecision::ConfirmedGuest,
            SessionProbeOutcome::Unknown(reason) => FallbackRescueDecision::PreserveAndBackoff(reason),
        }
    }

    fn take_fallback_t_for_generation(&self, generation: u64) -> Option<String> {
        let mut rt = self.inner.lock().unwrap();
        match rt.fallback_t_token.take() {
            Some((gen, tok)) if gen == generation && !tok.is_empty() && tok != "demo_session_token" => Some(tok),
            _ => None,
        }
    }

    async fn observe_guest_session(&self, app: &AppHandle, generation: u64, navigation: u64, visible_page: bool) -> Option<ConfirmedGuestSession> {
        let identity = self.passive_identity(generation, navigation)?;
        let source = if visible_page { "site_window" } else { "background" };
        let key = self.session_recovery_key(generation, navigation)?;
        let Some(browser_token) = Self::browser_session_token().await?.filter(|v| !v.is_empty()) else {
            // Browser cookie store has NO `_t` at all — never mistake a client-side cookie miss for an official logout!
            emit_diag(
                app,
                "WARN",
                "AUTH",
                "SessionCheck",
                "浏览器 Cookie 存储缺少 _t，已拒绝误判掉登录并保留本机会话",
                Some(&format!("source={source} browserHasT=false")),
            );
            return None;
        };
        if !visible_page && !self.passive_probe_allowed() { return None; }
        let confirm = include_str!("confirm-session-expiry.js");
        // Always pass `false` so confirm-session-expiry fetches BOTH a fresh `/session/current.json` AND a fresh `GET /`
        // document while `_t` is verified in the cookie store, never trusting a stale pre-seed Turnstile document.
        let script = format!("({confirm})({FORUM_DOCUMENT}, false)");
        let evidence = native_call("evaluate", json!({"isolated":true, "script":script}), 20).await.unwrap_or(Value::Null);
        let status = evidence["status"].as_u64().map(|code| code.to_string()).unwrap_or_else(|| "unknown".into());
        let session_guest = evidence["sessionGuest"].as_bool() == Some(true);
        let page_guest = evidence["pageGuest"].as_bool();
        if self.session_recovery_key(generation, navigation) != Some(key) { return None; }
        self.record_probe_outcome(app, key, &evidence);
        let page = match page_guest { Some(true) => "guest", Some(false) => "unconfirmed", None => "unchecked" };
        emit_diag(app, "INFO", "AUTH", "SessionCheck", "核对站点登录状态",
            Some(&format!("source={source} status={status} browserHasT=true sessionGuest={session_guest} page={page}")));
        if let Some(needed) = Self::login_hint_update_from_probe_evidence(&identity.0, Some(&browser_token), &evidence) {
            let _ = app.emit(
                "lindo://session-login-hint",
                json!({ "username": identity.0, "needed": needed }),
            );
        }
        if !Self::can_confirm_official_session_expiry(Some(&browser_token), session_guest, page_guest) {
            return None;
        }

        // Before accepting official expiry, check if we have a distinct persisted fallback `_t`
        // (e.g. WebKit carried an older `_t` from another build while `tauri_state.json` had a valid `_t`).
        if let Some(fallback_t) = self.take_fallback_t_for_generation(generation) {
            use sha2::{Digest, Sha256};
            let fallback_digest = Sha256::digest(fallback_t.as_bytes()).to_vec();
            if !browser_token.iter().any(|d| d == &fallback_digest) {
                let to_set = vec![json!({ "name": "_t", "value": fallback_t })];
                if native_call("setCookies", json!({ "cookies": to_set }), 10).await.is_ok() {
                    tokio::time::sleep(Duration::from_millis(800)).await;
                    let Some(fb_browser_token) = Self::browser_session_token().await?.filter(|v| !v.is_empty()) else {
                        emit_diag(
                            app,
                            "WARN",
                            "AUTH",
                            "SessionRecovery",
                            "备用 _t 写入后未在 Cookie 存储中读回，保留当前登录态并退避",
                            Some(&format!("source={source} reason=missing_browser_t")),
                        );
                        return None;
                    };
                    let fb_evidence = native_call("evaluate", json!({"isolated":true, "script":script}), 20).await.unwrap_or(Value::Null);
                    if let Some(current) = self.session_recovery_key(generation, navigation) {
                        self.record_probe_outcome(app, current, &fb_evidence);
                    }
                    let fb_status = fb_evidence["status"].as_u64().map(|code| code.to_string()).unwrap_or_else(|| "unknown".into());
                    let fb_outcome = Self::classify_session_probe_outcome(
                        Some(&fb_browser_token),
                        Some(&fallback_digest),
                        &fb_evidence,
                    );
                    let latest_identity = self.passive_identity(generation, navigation);
                    let generation_matches = latest_identity
                        .as_ref()
                        .is_some_and(|(u, _)| u.eq_ignore_ascii_case(&identity.0));
                    let sync_ok = if generation_matches
                        && matches!(
                            fb_outcome,
                            SessionProbeOutcome::Authenticated { ref username, .. }
                                if username.eq_ignore_ascii_case(&identity.0)
                        )
                    {
                        matches!(self.sync_cookies_from_webkit_verified(true, false).await, Ok(true))
                    } else {
                        false
                    };
                    let decision = Self::evaluate_fallback_rescue(
                        &identity.0,
                        fb_outcome,
                        generation_matches,
                        sync_ok,
                    );
                    emit_diag(
                        app,
                        "INFO",
                        "AUTH",
                        "SessionCheck",
                        "使用持久化备用 _t 复核站点登录状态",
                        Some(&format!("source={source} status={fb_status} decision={decision:?}")),
                    );
                    match decision {
                        FallbackRescueDecision::Recovered { username } => {
                            let _ = app.emit(
                                "lindo://session-login-hint",
                                json!({ "username": username, "needed": false }),
                            );
                            emit_diag(
                                app,
                                "INFO",
                                "AUTH",
                                "SessionRecovery",
                                "已通过持久化备用 _t 核验身份并同步恢复登录态，避免误掉登录",
                                Some(&format!("source={source} status={fb_status} user={username}")),
                            );
                            return None;
                        }
                        FallbackRescueDecision::PreserveAndBackoff(reason) => {
                            emit_diag(
                                app,
                                "WARN",
                                "AUTH",
                                "SessionRecovery",
                                "备用 _t 复核未确认身份或同步未完成，保留当前登录态并退避",
                                Some(&format!("source={source} status={fb_status} reason={reason}")),
                            );
                            return None;
                        }
                        FallbackRescueDecision::ConfirmedGuest => {
                            let Some(confirmed_identity) = latest_identity else {
                                return None;
                            };
                            return Some(ConfirmedGuestSession {
                                generation,
                                navigation,
                                identity: confirmed_identity,
                                browser_token: fb_browser_token,
                            });
                        }
                    }
                }
            }
        }

        Some(ConfirmedGuestSession { generation, navigation, identity, browser_token })
    }

    fn passive_probe_allowed(&self) -> bool {
        let rt = self.inner.lock().unwrap();
        let now = Instant::now();
        !rt.verifying && rt.request_backoff_for(now, None).is_none() && rt.background_backoff(now).is_none()
    }

    fn record_probe_outcome(&self, app: &AppHandle, key: [u8; 32], evidence: &Value) {
        let now = Instant::now();
        let mut rt = self.inner.lock().unwrap();
        if evidence["sessionGuest"] == true && evidence["pageGuest"].is_null() {
            rt.uncertain_session = Some((key, now + Duration::from_secs(30)));
        } else if evidence["authenticated"] == true && rt.writes_paused(Some(key), now) {
            rt.uncertain_session = None;
        }
        if !rt.note_probe_fault(evidence, now) { return; }
        drop(rt);
        let fault = &evidence["fault"];
        let stage = if fault["stage"] == "home" { "home" } else { "session" };
        let status = fault["status"].as_u64().unwrap_or_default();
        if status == 429 { self.api_pacer.lock().unwrap().on_rate_limit(now); }
        let header = fault["challenge"].as_str().is_some_and(|v| v.eq_ignore_ascii_case("challenge"));
        let html = fault["htmlChallenge"] == true;
        let wait = server_wait_hint(fault, (now_epoch_ms() / 1000) as i64);
        emit_diag(app, "WARN", "AUTH", "SessionCheck", "会话检查遇到限制，暂停后台请求",
            Some(&format!("stage={stage} status={status} cfHeader={header} htmlChallenge={html} wait={wait:?}")));
    }

    async fn confirm_passive_expiry(
        &self, app: &AppHandle, generation: u64, navigation: u64, key: [u8; 32], restore: bool,
    ) {
        let current = || self.session_recovery_key(generation, navigation) == Some(key)
            && !self.inner.lock().unwrap().verifying;
        if !current() || !self.passive_probe_allowed() { return; }
        let needs_seed = restore
            || Self::browser_session_token()
                .await
                .is_none_or(|opt| opt.is_none_or(|v| v.is_empty()));
        if needs_seed {
            // Preserve the browser cookie barrier while avoiding a replay of the background read.
            if self.seed_session_verified(true).await.is_err() || !current() { return; }
            // Match Android's confirmation interval, outside all locks.
            tokio::time::sleep(Duration::from_secs(1)).await;
            if !current() || !self.passive_probe_allowed() {
                return;
            }
        }
        let allow_expiry = self.inner.lock().unwrap().last_login_at
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(20));
        if !allow_expiry && !restore { return; }
        let Some(guest) = self.observe_guest_session(app, generation, navigation, false).await else { return };
        if !allow_expiry || !current() { return; }
        // Give an interactive window priority. It checks its own guest document in the new navigation.
        let Ok(_verify) = self.verify_lock.try_lock() else { return };
        self.expire_confirmed_session(app, guest).await;
    }

    // Called with verify_lock held and without any navigation or account lock.
    async fn expire_confirmed_session(&self, app: &AppHandle, guest: ConfirmedGuestSession) {
        let _account = self.account_lock.write().await;
        let _nav = self.nav_lock.write().await;
        let _cookies = self.cookie_lock.lock().await;
        if self.passive_identity(guest.generation, guest.navigation).as_ref() != Some(&guest.identity) ||
            Self::browser_session_token().await != Some(Some(guest.browser_token)) { return; }
        if let Err(error) = native_call("resetAccountBrowser", json!({}), 10).await {
            emit_diag(app, "ERROR", "AUTH", "SessionExpired", "关闭旧账号网页失败", Some(&error));
        }
        let _ = native_call("sweepAuthCookies", json!({"mode": "clear"}), 5).await;
        let _ = native_call(
            "evaluate",
            json!({ "script": "(() => { window.__lindoCsrf = null; window.__lindoCsrfPromise = null; window.__lindoIgnoreDomCsrf = true; return true; })()" }),
            3,
        )
        .await;
        {
            let mut st = self.state.lock().unwrap();
            let Some(profile) = st.current_user.clone() else { return };
            apply_logout_state(&mut st, false);
            st.expired_username = Some(profile.username.clone());
            Self::upsert_saved_account(&mut st, profile, String::new(), true);
            save_state(&st);
        }
        self.session_generation.fetch_add(1, Ordering::SeqCst);
        self.verify_coord.lock().unwrap().reset_on_session_change();
        {
            let mut rt = self.inner.lock().unwrap();
            rt.last_seeded_token.clear();
            rt.fallback_t_token = None;
            rt.last_user_window = None;
            rt.cf_attention_notified = false;
            rt.last_challenge_url = None;
        }
        let _ = app.emit("lindo://cf-attention-needed", false);
        self.set_dock_badge(0).await;
        emit_diag(app, "INFO", "AUTH", "SessionExpired", "站点会话接口和论坛页面均确认游客身份，已切换至访客模式", None);
        let _ = app.emit("lindo://state-updated", ());
    }

    fn check_write_session(&self, generation: u64) -> Result<(), String> {
        let key = self.session_recovery_key(generation, self.nav_nonce_seq.load(Ordering::Acquire));
        if self.inner.lock().unwrap().writes_paused(key, Instant::now()) {
            return Err("登录状态暂时无法确认，本次操作未发送。请检查登录状态后重试".into());
        }
        Ok(())
    }

    fn check_upload_runtime_guard(&self) -> Result<Option<SiteHttpResponse>, String> {
        self.check_write_session(self.session_generation.load(Ordering::Acquire))?;
        let rt = self.inner.lock().unwrap();
        if rt.login_window_open {
            return Err("正在确认登录账号，请稍后再试".to_string());
        }
        if rt.verifying || rt.bootstrap_challenged {
            return Ok(Some(SiteHttpResponse {
                status: 403,
                body: format!("{CF_CHALLENGE_PREFIX}verifying"),
                is_challenge: true,
                is_unauthenticated: false,
                rate_limited_ms: None,
                diag: Some(SiteHttpDiag {
                    local_cooldown: true,
                    ..Default::default()
                }),
            }));
        }
        Ok(rt.upload_backoff(Instant::now()))
    }

    pub async fn cancel_upload(&self, upload_id: &str) {
        let clean = upload_id.trim();
        if clean.is_empty() {
            return;
        }
        let key_json = serde_json::to_string(clean).unwrap_or_else(|_| "\"\"".to_string());
        let script = format!(
            r#"(() => {{
                const k = {key_json};
                if (!k) return false;
                window.__lindoCancelledUploads = window.__lindoCancelledUploads || {{}};
                window.__lindoCancelledUploads[k] = Date.now();
                const map = window.__lindoActiveUploads;
                const fn = map && map[k];
                if (typeof fn === 'function') {{
                    delete map[k];
                    try {{ fn(); }} catch (_) {{}}
                    return true;
                }}
                return false;
            }})()"#
        );
        let _ = native_call("evaluate", json!({ "script": script }), 5).await;
    }

    pub async fn upload(
        &self,
        app: &AppHandle,
        filename: &str,
        mime: &str,
        data_base64: &str,
        expected_session: Option<&ExpectedSession>,
        upload_type: Option<&str>,
        upload_id: Option<&str>,
    ) -> Result<SiteHttpResponse, String> {
        let session_gen = self.session_generation.load(Ordering::Acquire);
        if let Some(expected) = expected_session {
            expected.check(&self.state.lock().unwrap(), session_gen)?;
        }
        let resolved_upload_type = upload_type
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or("composer");
        let resolved_upload_id = upload_id.map(str::trim).filter(|v| !v.is_empty()).unwrap_or("");
        let cfg = json!({
            "name": filename,
            "mime": mime,
            "data": data_base64,
            "uploadType": resolved_upload_type,
            "uploadId": resolved_upload_id
        });
        let script = format!(
            r#"(() => new Promise((resolve) => {{
                const c = {cfg};
                const uid = c.uploadId || '';
                const hardCapMs = 96000;
                const readResetHdr = (h) =>
                    h.get('x-ratelimit-reset') || h.get('ratelimit-reset') || h.get('x-rate-limit-reset');
                let settled = false;
                let activeCtrl = null;
                const cleanupUid = () => {{
                    if (!uid) return;
                    if (window.__lindoActiveUploads) delete window.__lindoActiveUploads[uid];
                    if (window.__lindoCancelledUploads) delete window.__lindoCancelledUploads[uid];
                }};
                const finish = (payload) => {{
                    if (settled) return;
                    settled = true;
                    clearTimeout(hardTimer);
                    cleanupUid();
                    resolve(payload);
                }};
                if (uid) {{
                    if (window.__lindoCancelledUploads && window.__lindoCancelledUploads[uid]) {{
                        return finish({{ netErr: 'upload_aborted_by_user', originLost: false }});
                    }}
                    window.__lindoActiveUploads = window.__lindoActiveUploads || {{}};
                    window.__lindoActiveUploads[uid] = () => {{
                        try {{ if (activeCtrl) activeCtrl.abort(); }} catch (_) {{}}
                        finish({{ netErr: 'upload_aborted_by_user', originLost: false }});
                    }};
                }}
                const hardTimer = setTimeout(() => {{
                    try {{ if (activeCtrl) activeCtrl.abort(); }} catch (_) {{}}
                    let originLostNow = false;
                    try {{ originLostNow = location.origin !== 'https://linux.do'; }} catch (_) {{ originLostNow = true; }}
                    finish({{ netErr: 'upload_js_hard_timeout:96000ms', originLost: originLostNow }});
                }}, hardCapMs);
                (async () => {{
                    try {{
                        if (location.origin !== 'https://linux.do') return finish({{ beforeDispatch: true }});
                        const csrfCtrl = new AbortController();
                        activeCtrl = csrfCtrl;
                        const csrfTimer = setTimeout(() => {{ try {{ csrfCtrl.abort(); }} catch (_) {{}} }}, 10000);
                        let csrfRes;
                        try {{
                            csrfRes = await fetch('/session/csrf.json', {{ credentials: 'include', cache: 'no-store', signal: csrfCtrl.signal }});
                        }} finally {{
                            clearTimeout(csrfTimer);
                        }}
                        if (!csrfRes.ok) return finish({{ responseSource: 'csrf', targetDispatched: false, status: csrfRes.status, body: await csrfRes.text(), challenge: csrfRes.headers.get('cf-mitigated'), cfRay: csrfRes.headers.get('cf-ray'), contentType: csrfRes.headers.get('content-type'), retryAfter: csrfRes.headers.get('Retry-After'), rateLimitReset: readResetHdr(csrfRes.headers) }});
                        const token = (await csrfRes.json()).csrf;
                        if (!token) return finish({{ responseSource: 'local', targetDispatched: false, status: 422, body: '{{"errors":["请先完成登录"]}}' }});
                        const bin = atob(c.data);
                        const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                        const form = new FormData();
                        form.append('upload_type', c.uploadType || 'composer');
                        form.append('type', c.uploadType || 'composer');
                        form.append('synchronous', 'true');
                        form.append('files[]', new Blob([bytes], {{ type: c.mime }}), c.name);
                        const upCtrl = new AbortController();
                        activeCtrl = upCtrl;
                        const upTimer = setTimeout(() => {{ try {{ upCtrl.abort(); }} catch (_) {{}} }}, 85000);
                        let r;
                        let bodyText;
                        try {{
                            r = await fetch('/uploads.json', {{
                                method: 'POST',
                                credentials: 'include',
                                referrer: 'https://linux.do/',
                                referrerPolicy: 'strict-origin-when-cross-origin',
                                headers: {{
                                    'Accept': 'application/json, text/javascript, */*; q=0.01',
                                    'X-CSRF-Token': token,
                                    'X-Requested-With': 'XMLHttpRequest',
                                    'Discourse-Present': 'true'
                                }},
                                body: form,
                                signal: upCtrl.signal
                            }});
                            bodyText = await r.text();
                        }} finally {{
                            clearTimeout(upTimer);
                        }}
                        return finish({{ responseSource: 'target', targetDispatched: true, status: r.status, body: bodyText, challenge: r.headers.get('cf-mitigated'), cfRay: r.headers.get('cf-ray'), contentType: r.headers.get('content-type'), retryAfter: r.headers.get('Retry-After'), rateLimitReset: readResetHdr(r.headers) }});
                    }} catch (err) {{
                        let originLostNow = false;
                        try {{ originLostNow = location.origin !== 'https://linux.do'; }} catch (_) {{ originLostNow = true; }}
                        return finish({{ netErr: String((err && err.message) || err || 'Upload failed'), originLost: originLostNow }});
                    }}
                }})();
            }}))()"#
        );

        let verify_attempted = false;
        let verify_round: Option<u64> = None;
        let verify_cooldown_ms: u64 = 0;
        let ineffective_clearance = false;
        let mut origin_reloaded_once = false;

        let route_start = crate::ech_desktop::diagnostic_route();
        let res: Value = loop {
            let _acct = self.account_lock.read().await;
            if self.session_generation.load(Ordering::Acquire) != session_gen {
                return Err("账号会话已切换，上传已取消".to_string());
            }
            let _permit = self.priority_gate.acquire(RequestPriority::High).await;
            let _fg = FgRequestGuard::enter(&self.active_fg_requests);
            if let Some(guarded) = self.check_upload_runtime_guard()? {
                return Ok(guarded);
            }
            self.ensure_ready(false).await?;
            if let Some(guarded) = self.check_upload_runtime_guard()? {
                return Ok(guarded);
            }

            let eval_val = {
                let _nav = self.nav_lock.read().await;
                native_call("evaluate", json!({ "script": script }), 105).await?
            };
            if eval_val.get("beforeDispatch").and_then(|v| v.as_bool()) == Some(true) {
                if !origin_reloaded_once {
                    origin_reloaded_once = true;
                    self.inner.lock().unwrap().origin_ready = false;
                    self.ensure_ready(true).await?;
                    continue;
                }
                return Err("内置网页上下文正在唤醒，请重试上传".to_string());
            }
            if let Some(net_err) = eval_val.get("netErr").and_then(|v| v.as_str()) {
                return Err(format!("上传请求超时或中断: {net_err}"));
            }
            break eval_val;
        };

        let status = res.get("status").and_then(|v| v.as_u64()).unwrap_or(500) as u16;
        let body = res.get("body").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let cf_hdr = res.get("challenge").and_then(|v| v.as_str()).unwrap_or("");
        let ct_hdr = res.get("contentType").and_then(|v| v.as_str()).unwrap_or("");
        let is_challenge = Self::is_cf_challenge_response(status, cf_hdr, ct_hdr, &body);
        let is_challenge_429 = status == 429 && is_challenge;
        let is_unauthenticated = Self::is_unauthenticated_response(status, &body);
        let wait_hint = server_wait_hint(&res, (now_epoch_ms() / 1000) as i64);
        let rate_limited_ms = wait_hint.map(|(ms, _)| ms);
        if let Some(ms) = rate_limited_ms {
            self.inner.lock().unwrap().record_wait(Instant::now(), ms, false, true);
        }
        if is_challenge {
            if !is_challenge_429 {
                self.verify_coord.lock().unwrap().note_write_challenge();
                let carried_cf = {
                    let raw = self.state.lock().unwrap().raw_cookies.clone();
                    Self::parse_cookie_map(&raw).remove("cf_clearance")
                };
                self.cf_authority
                    .lock()
                    .unwrap()
                    .note_challenged(carried_cf.as_deref());
                self.inner.lock().unwrap().last_challenge_url = None;
            }
            let emit_cf_attention = if is_challenge_429 {
                self.challenge_loop_detector
                    .lock()
                    .unwrap()
                    .note_challenge_429(now_epoch_ms());
                self.emit_challenge_loop_hint_if_changed(app);
                self.record_operation_challenge(true, rate_limited_ms, false, Instant::now(), None, false)
            } else if self.verify_coord.lock().unwrap().pending_connection().is_none() {
                self.inner.lock().unwrap().cf_attention_notified = true;
                true
            } else {
                false
            };
            if emit_cf_attention {
                let _ = app.emit("lindo://cf-attention-needed", true);
            }
        } else if (200..300).contains(&status) && !is_challenge {
            let now = Instant::now();
            self.api_pacer.lock().unwrap().on_success(now);
            let healthy_after_challenge = self.cf_429_classifier.lock().unwrap().confirm(None, now);
            let has_bg_writes = {
                let mut tr = self.bg_challenge_tracker.lock().unwrap();
                tr.note_healthy_response(true);
                tr.has_unresolved_write_challenges()
            };
            let any_unresolved = {
                let mut coord = self.verify_coord.lock().unwrap();
                coord.note_healthy_response(true, has_bg_writes);
                has_bg_writes || coord.has_unresolved_write_challenge()
            };
            let clear_banner = {
                let mut rt = self.inner.lock().unwrap();
                if healthy_after_challenge && !any_unresolved && rt.cf_attention_notified {
                    rt.cf_attention_notified = false;
                    true
                } else {
                    false
                }
            };
            if clear_banner {
                let _ = app.emit("lindo://cf-attention-needed", false);
            }
        }
        let body_bytes = body.len();
        Ok(SiteHttpResponse {
            status,
            body,
            is_challenge,
            is_unauthenticated,
            rate_limited_ms,
            diag: Some(SiteHttpDiag {
                retry_after: res["retryAfter"].as_str().filter(|s| !s.is_empty()).map(str::to_owned),
                is_challenge_429,
                cf_ray: res.get("cfRay").and_then(|v| v.as_str()).map(|s| s.to_string()),
                cf_mitigated: if cf_hdr.is_empty() {
                    None
                } else {
                    Some(cf_hdr.to_string())
                },
                content_type: if ct_hdr.is_empty() {
                    None
                } else {
                    Some(ct_hdr.to_string())
                },
                verify_attempted,
                verify_round,
                verify_cooldown_ms,
                ineffective_clearance,
                body_bytes,
                ..SiteHttpDiag::response_context(&res, route_start, wait_hint.map(|(_, source)| source))
            }),
        })
    }

    pub async fn read_clipboard_media(
        &self,
        only_file_urls: bool,
    ) -> Result<ClipboardMediaResult, String> {
        #[cfg(target_os = "macos")]
        {
            let val = native_call(
                "readClipboardMedia",
                json!({ "onlyFileUrls": only_file_urls }),
                6,
            )
            .await?;
            let parsed: ClipboardMediaResult = serde_json::from_value(val).unwrap_or_default();
            Ok(parsed)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = only_file_urls;
            Ok(ClipboardMediaResult {
                source: "none".to_string(),
                items: Vec::new(),
            })
        }
    }

    pub async fn convert_local_image_to_png(&self, path: &str) -> Result<Option<String>, String> {
        #[cfg(target_os = "macos")]
        {
            let val = native_call("convertLocalImageToPng", json!({ "path": path }), 12).await?;
            Ok(val
                .get("dataBase64")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Ok(None)
        }
    }

    pub fn diag_runtime_snapshot(&self) -> DiagRuntimeSnapshot {
        let now = Instant::now();
        let now_ms = now_epoch_ms();
        let rem = |opt: Option<Instant>| -> u64 {
            opt.and_then(|t| t.checked_duration_since(now))
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        };
        let (
            bridge_ua,
            origin_ready,
            verifying,
            bootstrap_challenged,
            cf_attention_notified,
            rate_limit_remain_ms,
            fg_challenge_remain_ms,
            bg_challenge_remain_ms,
            media_cooldown_remain_ms,
            challenge_429_streak,
        ) = {
            let rt = self.inner.lock().unwrap();
            (
                rt.bridge_ua.clone(),
                rt.origin_ready,
                rt.verifying,
                rt.bootstrap_challenged,
                rt.cf_attention_notified,
                rem(rt.rate_limit_until),
                rem(rt.fg_challenge_until),
                rem(rt.bg_challenge_until),
                rem(rt.media_cooldown_until),
                rt.challenge_429_streak,
            )
        };
        let (has_cookie_t, has_forum_session, has_cf_clearance, saved_accounts_count) = {
            let st = self.state.lock().unwrap();
            let cmap = Self::parse_cookie_map(&st.raw_cookies);
            (
                cmap.get("_t").map(|v| !v.trim().is_empty()).unwrap_or(false),
                cmap.get("_forum_session")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false),
                cmap.get("cf_clearance")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false),
                st.saved_accounts.len(),
            )
        };
        let cf_clearance_age_secs = self.cf_authority.lock().unwrap().age_secs(now_ms);
        let v_snap = self.verify_coord.lock().unwrap().snapshot(now);
        let pacer_rate_per_sec =
            (self.api_pacer.lock().unwrap().current_rate() * 100.0).round() / 100.0;
        let session_generation = self.session_generation.load(Ordering::Acquire);
        let (media_cache_entries, media_cache_bytes) = {
            let mc = self.media_cache.lock().unwrap();
            (mc.entries.len(), mc.total_bytes)
        };
        let ech_mode_pref = self.state.lock().unwrap().preferences.ech_routing_mode.clone();
        let ech_state = crate::ech_desktop::refresh_status_snapshot(&ech_mode_pref);
        let (chl429_recent_count, last_pass_age_secs) = {
            let mut det = self.challenge_loop_detector.lock().unwrap();
            (
                det.recent_challenge_429_count(now_ms),
                det.last_pass_age_secs(now_ms),
            )
        };
        DiagRuntimeSnapshot {
            startup_log: String::new(),
            os: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            bridge_ua,
            origin_ready,
            verifying: verifying || v_snap.active,
            bootstrap_challenged,
            cf_attention_notified,
            has_cookie_t,
            has_forum_session,
            has_cf_clearance,
            cf_clearance_age_secs,
            saved_accounts_count,
            rate_limit_remain_ms,
            fg_challenge_remain_ms,
            bg_challenge_remain_ms,
            media_cooldown_remain_ms,
            challenge_429_streak,
            chl429_recent_count,
            last_pass_age_secs,
            verify_round: v_snap.round,
            pending_connection_round: v_snap.pending_connection_round,
            verify_consecutive_failures: v_snap.consecutive_failures,
            verify_cooldown_remain_ms: v_snap.cooldown_remain_ms,
            verify_ineffective_breaker: v_snap.cooldown_is_ineffective
                && v_snap.cooldown_remain_ms > 0,
            pacer_rate_per_sec,
            session_generation,
            media_cache_entries,
            media_cache_bytes,
            memory_diag: None,
            ech_state,
            native_diag_ring: snapshot_native_diag_ring(),
        }
    }

    /// Fetches `https://linux.do/...` binary assets (`/uploads/...`, animated `.gif` avatars, custom badges)
    /// exclusively inside the same-origin `gHost.web` / `lindo-bridge-host` WebView so the main UI window
    /// (`tauri://localhost` / `http://tauri.localhost`) NEVER sends cross-site requests without `cf_clearance` / `_t`!
    pub async fn fetch_media(&self, url: &str) -> Result<ForumMediaPayload, String> {
        let clean_url = url.trim();
        if !Self::is_allowed_forum_url(clean_url) {
            return Err("Blocked non-forum media URL".to_string());
        }

        if let Some(hit) = self.media_cache.lock().unwrap().get(clean_url) {
            return Ok(hit);
        }

        // Single-flight deduplication across concurrent post / reaction / avatar renders.
        // Uses a watch channel + drop guard so cancelling the leader future never deadlocks waiters,
        // and failures propagate cleanly to waiters instead of triggering a retry stampede.
        struct MediaInflightGuard<'a> {
            map: &'a StdMutex<HashMap<String, Arc<tokio::sync::watch::Sender<Option<Result<ForumMediaPayload, String>>>>>>,
            key: String,
            tx: Arc<tokio::sync::watch::Sender<Option<Result<ForumMediaPayload, String>>>>,
            completed: bool,
        }
        impl Drop for MediaInflightGuard<'_> {
            fn drop(&mut self) {
                self.map.lock().unwrap().remove(&self.key);
                if !self.completed {
                    let _ = self.tx.send(Some(Err("Media request cancelled".to_string())));
                }
            }
        }

        let (leader_tx, existing_rx) = {
            let mut inflight = self.media_inflight.lock().unwrap();
            if let Some(tx) = inflight.get(clean_url) {
                (None, Some(tx.subscribe()))
            } else {
                let (tx, _rx) = tokio::sync::watch::channel(None);
                let tx = Arc::new(tx);
                inflight.insert(clean_url.to_string(), Arc::clone(&tx));
                (Some(tx), None)
            }
        };

        if let Some(mut rx) = existing_rx {
            loop {
                if let Some(res) = rx.borrow().clone() {
                    return res;
                }
                if rx.changed().await.is_err() {
                    if let Some(hit) = self.media_cache.lock().unwrap().get(clean_url) {
                        return Ok(hit);
                    }
                    return Err("Media request aborted".to_string());
                }
            }
        }

        let mut guard = MediaInflightGuard {
            map: &self.media_inflight,
            key: clean_url.to_string(),
            tx: leader_tx.unwrap(),
            completed: false,
        };

        let result = self.fetch_media_uncached(clean_url).await;
        if let Ok(ref payload) = result {
            if (200..300).contains(&payload.status) && !payload.data_base64.is_empty() {
                self.media_cache
                    .lock()
                    .unwrap()
                    .insert(clean_url.to_string(), payload.clone());
            }
        }

        let _ = guard.tx.send(Some(result.clone()));
        guard.completed = true;
        drop(guard);
        result
    }

    async fn fetch_media_uncached(&self, clean_url: &str) -> Result<ForumMediaPayload, String> {
        {
            let rt = self.inner.lock().unwrap();
            if rt.verifying || rt.bootstrap_challenged || rt.login_window_open {
                return Err("Site verification in progress".to_string());
            }
            let now = Instant::now();
            if let Some(until) = rt.media_cooldown_until {
                if now < until {
                    return Err("Media cooldown active".to_string());
                }
            }
            if let Some(until) = rt.rate_limit_until {
                if now < until {
                    return Err("Rate limit cooldown active".to_string());
                }
            }
            if let Some(until) = rt.fg_challenge_until {
                if now < until {
                    return Err("Foreground challenge cooldown active".to_string());
                }
            }
            if let Some(until) = rt.bg_challenge_until {
                if now < until {
                    return Err("Challenge cooldown active".to_string());
                }
            }
        }
        // Yield politely while foreground JSON API calls are active so subresource image `fetch()` never spikes Cloudflare burst counters
        let mut waited_ms = 0u64;
        while waited_ms < 560 && self.active_fg_requests.load(Ordering::Relaxed) > 0 {
            tokio::time::sleep(Duration::from_millis(80)).await;
            waited_ms += 80;
        }
        // 3-lane image concurrency gate + smooth media pacer (emojis also pace uncached network fetches while still using force-cache)
        let lower_url = clean_url.to_ascii_lowercase();
        let is_emoji = lower_url.contains("/images/emoji/") || lower_url.contains("/svg-sprite/");
        let is_avatar = lower_url.contains("/user_avatar/") || lower_url.contains("/letter_avatar");
        let sem = if is_emoji {
            &self.emoji_sem
        } else if is_avatar {
            &self.avatar_sem
        } else {
            &self.media_sem
        };
        let _permit = sem.acquire().await.ok();
        let _total_permit = self.total_media_sem.acquire().await.ok();
        let pace_wait = {
            let floor = if self.active_fg_requests.load(Ordering::Relaxed) > 0 {
                1.0
            } else {
                0.0
            };
            self.media_pacer.lock().unwrap().reserve(Instant::now(), floor)
        };
        if !pace_wait.is_zero() {
            tokio::time::sleep(pace_wait).await;
        }
        {
            let rt = self.inner.lock().unwrap();
            let now = Instant::now();
            if rt.verifying || rt.bootstrap_challenged || rt.login_window_open
                || rt.media_cooldown_until.is_some_and(|u| now < u)
                || rt.rate_limit_until.is_some_and(|u| now < u)
                || rt.fg_challenge_until.is_some_and(|u| now < u)
                || rt.bg_challenge_until.is_some_and(|u| now < u)
            {
                return Err("Site verification required".to_string());
            }
        }
        self.ensure_ready(false).await?;
        {
            let rt = self.inner.lock().unwrap();
            if rt.verifying || rt.bootstrap_challenged || rt.login_window_open {
                return Err("Site verification required".to_string());
            }
        }
        #[cfg(target_os = "linux")]
        crate::linux_webview_bridge::ensure_host_cert_pinned_for_url(clean_url).await;
        let cache_mode = if is_emoji || is_avatar { "force-cache" } else { "default" };
        let cfg = json!({
            "url": clean_url,
            "cacheMode": cache_mode,
            "maxBytes": MAX_MEDIA_BRIDGE_FETCH_BYTES
        });
        let script = format!(
            r#"(async () => {{
                const c = {cfg};
                if (location.origin !== 'https://linux.do') return null;
                const maxBytes = Number(c.maxBytes) || 12582912;
                const r = await fetch(c.url, {{
                    method: 'GET',
                    credentials: 'include',
                    cache: c.cacheMode || 'default',
                    referrer: 'https://linux.do/',
                    referrerPolicy: 'strict-origin-when-cross-origin',
                    headers: {{ 'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }},
                    signal: AbortSignal.timeout(20000)
                }});
                const cf = r.headers.get('cf-mitigated') || '';
                const ct = r.headers.get('content-type') || 'image/png';
                if (!r.ok || cf === 'challenge' || ct.toLowerCase().includes('text/html')) {{
                    const ra = r.headers.get('retry-after') || '';
                    try {{ await r.body?.cancel(); }} catch (_) {{}}
                    return {{ status: r.status || 502, contentType: ct, dataBase64: '', challenge: cf, retryAfter: ra }};
                }}
                const clRaw = r.headers.get('content-length');
                const clNum = clRaw ? Number(clRaw) : 0;
                if (Number.isFinite(clNum) && clNum > maxBytes) {{
                    try {{ await r.body?.cancel(); }} catch (_) {{}}
                    return {{ status: 413, contentType: ct, dataBase64: '', challenge: '' }};
                }}
                const buf = await r.arrayBuffer();
                const bytes = new Uint8Array(buf);
                if (!bytes.length) return {{ status: 204, contentType: ct, dataBase64: '', challenge: '' }};
                if (bytes.length > maxBytes) {{
                    return {{ status: 413, contentType: ct, dataBase64: '', challenge: '' }};
                }}
                const chunk = 0x8000;
                const parts = [];
                for (let i = 0; i < bytes.length; i += chunk) {{
                    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
                }}
                return {{ status: r.status, contentType: ct, dataBase64: btoa(parts.join('')), challenge: '' }};
            }})()"#
        );

        let res = {
            let _nav = self.nav_lock.read().await;
            native_call("evaluate", json!({ "script": script }), 25).await?
        };
        let status = res.get("status").and_then(|v| v.as_u64()).unwrap_or(502) as u16;
        let content_type = res
            .get("contentType")
            .and_then(|v| v.as_str())
            .unwrap_or("image/png")
            .to_string();
        let data_base64 = res
            .get("dataBase64")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cf_hdr = res.get("challenge").and_then(|v| v.as_str()).unwrap_or("");
        if status == 429 || cf_hdr == "challenge" {
            // Isolate image throttling to `media_cooldown_until` so subresource fetches never lock out foreground API calls,
            // while still honoring server Retry-After hints (clamped to [4s, 60s]).
            let now = Instant::now();
            self.media_pacer.lock().unwrap().on_rate_limit(now);
            let default_secs = if cf_hdr == "challenge" { 8u64 } else { 4u64 };
            let retry_after_secs = res
                .get("retryAfter")
                .and_then(|v| v.as_str())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .map(|s| s.clamp(4, 60));
            let cooldown = retry_after_secs.unwrap_or(default_secs).max(default_secs);
            let until = now + Duration::from_secs(cooldown);
            let mut rt = self.inner.lock().unwrap();
            rt.media_cooldown_until = Some(rt.media_cooldown_until.map_or(until, |old| old.max(until)));
        } else if (200..300).contains(&status) {
            self.media_pacer.lock().unwrap().on_success(Instant::now());
        }
        Ok(ForumMediaPayload {
            status,
            content_type,
            data_base64,
        })
    }

    pub async fn verify_or_login(
        &self,
        app: &AppHandle,
        login: bool,
        is_dark: bool,
        manual: bool,
    ) -> Result<bool, String> {
        self.verify_or_login_with_options(app, login, is_dark, manual, false)
            .await
    }

    pub async fn verify_or_login_with_options(
        &self,
        app: &AppHandle,
        login: bool,
        is_dark: bool,
        manual: bool,
        force_refresh: bool,
    ) -> Result<bool, String> {
        let _ = (manual, force_refresh);
        let window = if login { SiteWindow::Login } else { SiteWindow::Verification };
        self.verify_internal(app, window, is_dark).await
    }

    pub async fn verify_with_otp(
        &self,
        app: &AppHandle,
        otp_token: &str,
        is_dark: bool,
    ) -> Result<bool, String> {
        self.verify_internal(app, SiteWindow::Otp(otp_token), is_dark)
            .await
    }

    async fn verify_internal(
        &self,
        app: &AppHandle,
        window: SiteWindow<'_>,
        is_dark: bool,
    ) -> Result<bool, String> {
        let result = self.complete_site_window(app, window, is_dark).await;
        if !matches!(window, SiteWindow::Verification) && matches!(result, Ok(true)) {
            // The home screen can issue requests as soon as it receives this event.
            let _ = app.emit("lindo://state-updated", ());
        }
        result
    }

    async fn complete_site_window(
        &self,
        app: &AppHandle,
        window: SiteWindow<'_>,
        is_dark: bool,
    ) -> Result<bool, String> {
        let Ok(_guard) = self.verify_lock.try_lock() else {
            return Ok(false);
        };
        let changes_account = !matches!(window, SiteWindow::Verification);
        let _flag = VerifyingFlagGuard::enter(&self.inner, changes_account);
        let _account = if changes_account { Some(self.account_lock.write().await) } else { None };
        let _navigation = self.nav_lock.write().await;
        // A pending background sync must see either the old account or the committed new identity.
        let _cookies = if changes_account { Some(self.cookie_lock.lock().await) } else { None };
        let previous = if changes_account { Some(self.begin_account_change().await?) } else { None };
        let mut result = match self.run_verify_loop(app, window, is_dark).await {
            Ok(SiteWindowResult::OriginReachedWithoutChallenge) => {
                // Neutralize the hidden Discourse SPA before parking so Windows/macOS renderers don't
                // stay resident at 800MB+ running background MessageBus after an unchallenged load.
                let _ = native_call(
                    "evaluate",
                    json!({ "script": format!("(() => {{ if (location.origin === 'https://linux.do') {{ {NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS} }} return true; }})()") }),
                    3,
                )
                .await;
                let _ = native_call("hide", json!({}), 5).await;
                self.reset_challenge_429_state();
                {
                    let mut rt = self.inner.lock().unwrap();
                    rt.cf_attention_notified = false;
                    rt.bootstrap_challenged = false;
                    rt.origin_ready = false;
                    rt.last_challenge_url = None;
                }
                let _ = app.emit("lindo://cf-attention-needed", false);
                let _ = app.emit("lindo://cf-origin-without-challenge", ());
                emit_diag(app, "INFO", "AUTH", "SiteWindow", "已到达站点，本轮没有可完成的挑战", None);
                return Ok(false);
            }
            Ok(SiteWindowResult::SessionExpired(guest)) => {
                let _ = native_call("hide", json!({}), 5).await;
                drop(_cookies);
                drop(_navigation);
                drop(_account);
                self.expire_confirmed_session(app, guest).await;
                return Ok(false);
            }
            result => result.map(|outcome| matches!(outcome, SiteWindowResult::Completed)),
        };
        if !matches!(result, Ok(true)) {
            let _ = native_call("hide", json!({}), 5).await;
            if let Some(cookies) = previous {
                if let Err(error) = self.restore_login_account(&cookies).await {
                    emit_diag(app, "ERROR", "AUTH", "AccountRestore", "原账号会话恢复失败", None);
                    result = Err(format!("无法恢复原账号会话，请重新选择账号。{error}"));
                }
            } else {
                if self.restore_about_origin_context().await == OriginRecovery::Challenged {
                    self.inner.lock().unwrap().cf_attention_notified = true;
                    let _ = app.emit("lindo://cf-attention-needed", true);
                }
            }
        }
        result
    }

    pub(crate) fn extract_topic_id_from_url(url: &str) -> Option<u64> {
        let path = url
            .strip_prefix("https://linux.do")
            .or_else(|| url.strip_prefix("https://www.linux.do"))
            .unwrap_or(url)
            .split(['?', '#'])
            .next()
            .unwrap_or("");
        let rest = path.strip_prefix("/t/")?;
        for seg in rest.split('/') {
            let clean = seg.strip_suffix(".json").unwrap_or(seg);
            if !clean.is_empty() && clean.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(id) = clean.parse::<u64>() {
                    if id > 0 {
                        return Some(id);
                    }
                }
            }
        }
        None
    }

    fn verification_result(page: &Value, closed: bool) -> Option<bool> {
        if page["forum"] == true && page["challenge"] != true {
            Some(true)
        } else {
            closed.then_some(false)
        }
    }

    fn main_frame_status_blocks_verification(status: &Value) -> bool {
        if status["mainFrameChallenge"] == true {
            return true;
        }
        status["mainFrameStatus"]
            .as_i64()
            .is_some_and(|code| code >= 400)
    }

    pub(crate) fn evaluate_verify_poll_step(
        page: &Value,
        status: &Value,
        closed: bool,
        prev_saw_challenge: bool,
    ) -> VerifyPollStepEvaluation {
        // Never force-complete when `page["reason"] == "widget"`:
        // `DESKTOP_VERIFY_PAGE_PROBE_JS` already classifies hidden / 0x0 passive Turnstile nodes
        // as `forum_with_idle_widget` (`forum: true`), so `reason == "widget"` strictly indicates
        // a visibly sized interactive Turnstile widget that the user has not completed yet.
        let connection_result = Self::verification_result_with_status(page, status, closed);
        let challenge_active = page["challenge"] == true;
        let saw_challenge = prev_saw_challenge
            || status["mainFrameChallenge"] == true
            || status["observedMainFrameChallenge"] == true
            || challenge_active;
        let observation = match page["reason"].as_str() {
            Some("interstitial") => "interstitial",
            Some("widget") => "widget",
            Some("forum_with_idle_widget") => "forum_with_idle_widget",
            _ if connection_result == Some(true) => "forum",
            _ if page.is_null() => "previous_document",
            _ => "awaiting_forum",
        };
        VerifyPollStepEvaluation {
            connection_result,
            saw_challenge,
            challenge_active,
            observation,
        }
    }

    fn verification_result_with_status(page: &Value, status: &Value, closed: bool) -> Option<bool> {
        if status["documentPending"] == true || Self::main_frame_status_blocks_verification(status) {
            return closed.then_some(false);
        }
        Self::verification_result(page, closed)
    }

    fn is_unchallenged_fallback_404(status: &Value, saw_challenge: bool) -> bool {
        !saw_challenge && status["origin404"] == true &&
            status["mainFrameStatus"] == 404 && status["mainFrameChallenge"] != true
    }

    // Only used for a page the user has already asked to open. Login, OTP and
    // interactive controls are immediate. Never navigate a second time to show it.
    fn present_site_window(needs_user: bool, interactive: bool, age: Duration) -> bool {
        needs_user || interactive || age >= Duration::from_millis(1200)
    }

    fn verify_poll_interval(loading: bool, origin_committed: bool, needs_user: bool) -> Duration {
        Self::verify_poll_interval_for_state(loading, origin_committed, needs_user, false)
    }

    fn verify_poll_interval_for_state(
        loading: bool,
        origin_committed: bool,
        needs_user: bool,
        challenge_active: bool,
    ) -> Duration {
        if challenge_active && !loading {
            // While an interactive Cloudflare challenge is stationary on screen (during Verification,
            // Login, or OTP), back off polling to minimize JS probes (especially on Windows WebView2
            // pageWorld); `verify_event_notify` still wakes the loop immediately on navigation commit.
            Duration::from_millis(650)
        } else if !needs_user && (loading || origin_committed) {
            Duration::from_millis(100)
        } else {
            Duration::from_millis(200)
        }
    }

    fn site_window_stall_guidance(
        changed_route: bool,
        challenge_tunnel_stage: Option<&str>,
        snap: &crate::ech_desktop::EchDesktopSnapshot,
    ) -> &'static str {
        if changed_route {
            "验证期间网络发生变化。请待网络稳定后重试，或关闭窗口重新发起验证。"
        } else if matches!(
            challenge_tunnel_stage,
            Some("connect_failed" | "connect_timeout" | "connect_rejected" | "closed_before_reply")
        ) {
            "验证组件（challenges.cloudflare.com）连接失败。若开启了代理或 TUN，请确保 challenges.cloudflare.com 与 linux.do 走同一可用节点；也可在设置中切换网络连接模式后重试。"
        } else if snap.proxy_or_vpn_active || snap.tun_active || !snap.http_proxy.is_empty() {
            "验证反复刷新无法通过：检测到系统代理或 TUN 已开启。请确认代理规则中 linux.do 与 challenges.cloudflare.com 走同一固定节点（勿直连分流或负载均衡），或暂时关闭代理/TUN 改用内置直连重试。"
        } else if snap.active {
            "验证长时间无响应，已自动切换备用直连边缘节点。若仍未加载，可关闭窗口重试，或在「设置 → 网络连接模式」切换为「跟随系统网络」。"
        } else {
            "站点仍在验证。若验证框长时间未加载或反复刷新，请检查代理分流规则或切换网络后重试。"
        }
    }

    fn should_skip_verify_evaluate(status: &Value, needs_user: bool) -> bool {
        status["documentPending"] == true || (!needs_user && Self::main_frame_status_blocks_verification(status))
    }

    fn should_fallback_verify_subpath_to_root(
        target: &str,
        status: &Value,
        needs_user: bool,
        already_fallback_attempted: bool,
    ) -> bool {
        if needs_user || already_fallback_attempted {
            return false;
        }
        if target.trim().trim_end_matches('/') == "https://linux.do" {
            return false;
        }
        if status["loading"] == true || status["mainFrameChallenge"] == true {
            return false;
        }
        matches!(status["mainFrameStatus"].as_u64(), Some(403 | 404 | 410))
    }

    fn build_post_verify_finalize_script(
        window_id: &str,
        csrf_owner: &str,
        stop_page: bool,
    ) -> String {
        let quiet_or_neutralize = if stop_page {
            NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS
        } else {
            QUIET_DISCOURSE_MESSAGE_BUS_JS
        };
        format!(
            r#"(() => {{
                try {{ sessionStorage.setItem('__lindoUserWindow', {win}); }} catch (_) {{}}
                try {{
                    const domTok = document.querySelector('meta[name="csrf-token"]')?.content || '';
                    if (domTok) {{
                        window.__lindoCsrfOwner = {owner};
                        window.__lindoCsrf = domTok;
                        window.__lindoIgnoreDomCsrf = false;
                    }}
                    window.__lindoCsrfCooldownUntil = 0;
                    window.__lindoCsrfPromise = null;
                }} catch (_) {{}}
                {quiet_or_neutralize}
                return true;
            }})()"#,
            win = json!(window_id),
            owner = json!(csrf_owner),
        )
    }

    fn verification_page(challenged_url: Option<&str>) -> String {
        challenged_url.and_then(Self::extract_topic_id_from_url)
            .map(|id| format!("https://linux.do/t/{id}"))
            .unwrap_or_else(|| "https://linux.do/".to_string())
    }

    fn decide_login_probe_recovery(
        state: Option<&str>,
        is_otp_window: bool,
        has_rate_limit_attempt: bool,
        fallback_to_login_attempted: bool,
        lookup_challenge_reloads: u8,
    ) -> LoginProbeRecoveryAction {
        match state {
            Some("error") if has_rate_limit_attempt => {
                LoginProbeRecoveryAction::Fail("站点暂时限制了登录状态查询，请稍后重试")
            }
            Some("guest") => {
                if !fallback_to_login_attempted {
                    LoginProbeRecoveryAction::NavigateToLoginInPlace {
                        notice: if is_otp_window {
                            "一次性授权链接在人机验证期间已失效，已保留当前验证状态并跳转登录页，请直接完成登录。"
                        } else {
                            "站点尚未确认登录账号，已在当前窗口重新打开登录页，请继续完成登录。"
                        },
                    }
                } else {
                    LoginProbeRecoveryAction::Fail("站点页面尚未确认登录账号，请重新打开登录。")
                }
            }
            Some("lookupChallenge") => {
                if lookup_challenge_reloads < 2 {
                    LoginProbeRecoveryAction::ReloadInPlace {
                        notice: "站点要求继续完成安全确认，请在当前窗口操作。",
                    }
                } else {
                    LoginProbeRecoveryAction::Fail("站点要求确认登录状态，请重新打开登录并按站点页面提示操作。")
                }
            }
            Some("error" | "denied") => {
                LoginProbeRecoveryAction::Fail("站点未能确认当前登录账号，请稍后重试")
            }
            _ => LoginProbeRecoveryAction::Continue,
        }
    }

    async fn run_verify_loop(
        &self,
        app: &AppHandle,
        window: SiteWindow<'_>,
        is_dark: bool,
    ) -> Result<SiteWindowResult, String> {
        let started = Instant::now();
        #[cfg(windows)]
        if matches!(window, SiteWindow::Login | SiteWindow::Otp(_)) {
            self.sync_windows_navigation_route();
        }
        self.init_browser().await?;
        let needs_user = !matches!(window, SiteWindow::Verification);
        let mut target = match window {
            SiteWindow::Login | SiteWindow::Otp(_) => {
                native_call("sweepAuthCookies", json!({"mode":"clear"}), 8).await?;
                if let SiteWindow::Otp(token) = window {
                    let mut url = url::Url::parse("https://linux.do/session/otp/").unwrap();
                    url.path_segments_mut().unwrap().pop_if_empty().push(token);
                    url.to_string()
                } else {
                    "https://linux.do/login".to_string()
                }
            }
            SiteWindow::ImportedAccount(cookies) => {
                self.replace_account_cookies_locked(cookies).await?;
                let me = self.request_unlocked(app, "https://linux.do/session/current.json", "GET", None, None, true, None).await?;
                if !me.is_challenge {
                    let data: Value = serde_json::from_str(&me.body).unwrap_or(Value::Null);
                    let profile = Self::user_from_json(&data["current_user"])
                        .ok_or("凭证校验未通过，请重新登录")?;
                    let unread = Self::login_unread(&data["current_user"]);
                    return Ok(if self.commit_browser_login(app, profile, unread).await?.is_some() { SiteWindowResult::Completed } else { SiteWindowResult::Closed });
                }
                "https://linux.do/".to_string()
            }
            SiteWindow::Verification => {
                // Ensure `_t` is present and XPC-flushed in WKHTTPCookieStore BEFORE navigating to the forum
                // so a cold-start or cross-build launch never lands on a false guest document after Turnstile.
                if self.state.lock().unwrap().current_user.is_some() {
                    let _ = self.seed_session_verified(true).await;
                }
                Self::verification_page(self.inner.lock().unwrap().last_challenge_url.as_deref())
            }
        };
        let mut leaving = self.next_nav_nonce();
        self.stamp_leaving_nonce(&leaving).await;
        native_call("navigate", json!({ "url": target }), 10).await?;
        let show = || native_call("show", json!({ "dark": is_dark, "login": needs_user, "forumConnection": !needs_user }), 8);
        let mut shown = Self::present_site_window(needs_user, false, Duration::ZERO);
        if shown { show().await?; }
        let opened = Instant::now();
        let is_otp_window = matches!(window, SiteWindow::Otp(_));
        let make_login_check = |nonce: &str| -> String {
            let probe = if needs_user {
                let login_probe = include_str!("../../../composeApp/src/androidMain/assets/visible-login-session.js");
                format!("JSON.parse(({})({}, {FORUM_DOCUMENT}))", login_probe.trim(), json!(nonce))
            } else {
                let inspect_identity = if self.state.lock().unwrap().current_user.is_some() { FORUM_DOCUMENT } else { "null" };
                format!("({DESKTOP_VERIFY_PAGE_PROBE_JS})(document, {inspect_identity})")
            };
            format!("window.__lindoLeavingNonce === {} ? null : ({probe})", json!(nonce))
        };
        let mut check = make_login_check(&leaving);
        let mut identity_ready_since = None;
        let mut reported_cookie_wait = false;
        let mut guest_checked = false;
        let mut challenge_active = false;
        let mut saw_challenge = false;
        let mut fallback_to_root_attempted = false;
        let mut challenge_fallback_attempted = false;
        let mut login_fallback_to_login_attempted = false;
        let mut lookup_challenge_reloads: u8 = 0;
        let mut settled_subpath_non_forum_ticks: u8 = 0;
        let mut consecutive_eval_errors: u8 = 0;
        let mut next_poll_delay = Self::verify_poll_interval(true, false, needs_user);
        let kind = match window {
            SiteWindow::Login => "login",
            SiteWindow::Otp(_) => "browser_callback",
            SiteWindow::ImportedAccount(_) => "account",
            SiteWindow::Verification => "verification",
        };
        let initial_route = self.bootstrap_route_generation.load(Ordering::Acquire);
        let mut last_observation = None;
        let mut challenge_stall_start: Option<Instant> = None;
        let mut warned = false;
        let mut report_observation = |reason: &'static str, status: &Value, probe: &Value| {
            let route = self.bootstrap_route_generation.load(Ordering::Acquire);
            let observation = (reason, status["mainFrameStatus"].as_u64(), route,
                status["subframeBlocked"].as_u64().unwrap_or(0) > 0,
                status["subframeAllowed"].as_u64().unwrap_or(0) > 0);
            let in_challenge_stall = matches!(reason, "interstitial" | "widget" | "login_challenge" | "main_frame_blocked");
            if in_challenge_stall {
                challenge_stall_start.get_or_insert_with(Instant::now);
            } else if matches!(reason, "forum" | "ready" | "login" | "forum_with_idle_widget") {
                challenge_stall_start = None;
            }
            let changed_route = route != initial_route;
            let stalled = !warned && status["cancelled"] != true
                && in_challenge_stall
                && challenge_stall_start.is_some_and(|t| t.elapsed() >= Duration::from_secs(18));
            if last_observation != Some(observation) || stalled {
                last_observation = Some(observation);
                let challenge_stage = lindo_ech::proxy::recent_challenge_tunnel_stage();
                let ech_snap = crate::ech_desktop::current_snapshot();
                let mut evidence = site_window_evidence(status, probe);
                evidence["mode"] = json!(kind);
                evidence["state"] = json!(reason);
                evidence["sinceOpenMs"] = json!(opened.elapsed().as_millis());
                evidence["routeChanged"] = json!(changed_route);
                evidence["challengeTunnel"] = json!(challenge_stage);
                evidence["echActive"] = json!(ech_snap.active);
                evidence["tun"] = json!(ech_snap.tun_active);
                evidence["proxyOrVpn"] = json!(ech_snap.proxy_or_vpn_active);
                if stalled {
                    warned = true;
                    // Never rotate sticky IP mid-widget while the user is interacting with a loaded Turnstile
                    // widget (or on a settled HTTP 200 page); only rotate when the challenge interstitial itself stalls.
                    if ech_snap.active
                        && !changed_route
                        && matches!(reason, "interstitial" | "main_frame_blocked" | "login_challenge")
                    {
                        let _ = lindo_ech::rotate_sticky_ip();
                    }
                    let hint = Self::site_window_stall_guidance(changed_route, challenge_stage, &ech_snap);
                    let _ = app.emit("lindo://auth-notice", hint);
                }
                emit_diag(app, if stalled { "WARN" } else { "INFO" }, "AUTH", "SiteWindow",
                    if stalled { "站点确认停留超过 18 秒" } else { "安全确认窗口页面状态" },
                    Some(&evidence.to_string()));
            }
        };
        emit_diag(app, "INFO", "AUTH", "SiteWindow", "已开始加载站点页面",
            Some(&format!("mode={kind} openMs={}", opened.duration_since(started).as_millis())));
        let deadline = Instant::now() + Duration::from_secs(300);
        while Instant::now() < deadline {
            tokio::select! {
                _ = self.verify_event_notify.notified() => {}
                _ = tokio::time::sleep(next_poll_delay) => {}
            }
            let status = native_call("status", json!({}), 5).await?;
            let closed = status["cancelled"] == true;
            let loading = status["loading"] == true;
            let origin_committed = status["originCommitted"] == true;
            saw_challenge |= status["mainFrameChallenge"] == true || status["observedMainFrameChallenge"] == true;
            if loading {
                challenge_active = false;
                settled_subpath_non_forum_ticks = 0;
            }
            if closed && needs_user {
                report_observation("closed", &status, &Value::Null);
                return Ok(SiteWindowResult::Closed);
            }
            if !loading && status["error"].as_str().is_some_and(|error| !error.is_empty()) {
                if closed { return Ok(SiteWindowResult::Closed); }
                #[cfg(windows)]
                if let Some(code @ (0 | 9)) = status["navigationErrorCode"].as_i64() {
                    return Err(windows_navigation_notice(code as i32, lindo_ech::proxy::recent_forum_proxy_stage()));
                }
                return Err("站点页面未能加载，请检查连接后重试".into());
            }
            // If verification targeted a restricted/deleted sub-path (e.g. /t/3304843) and Discourse origin
            // returned a non-challenge HTTP 403/404/410 after Turnstile passed, redirect once to forum root
            // so verification completes cleanly on a genuine 200 OK Discourse document instead of trapping the user.
            if !needs_user && Self::is_unchallenged_fallback_404(&status, saw_challenge) {
                return Ok(SiteWindowResult::OriginReachedWithoutChallenge);
            }
            if Self::should_fallback_verify_subpath_to_root(&target, &status, needs_user, fallback_to_root_attempted) {
                if closed { return Ok(SiteWindowResult::Closed); }
                fallback_to_root_attempted = true;
                settled_subpath_non_forum_ticks = 0;
                target = "https://linux.do/".to_string();
                self.inner.lock().unwrap().last_challenge_url = None;
                leaving = self.next_nav_nonce();
                self.stamp_leaving_nonce(&leaving).await;
                check = make_login_check(&leaving);
                emit_diag(app, "INFO", "AUTH", "SiteWindow", "验证子路径返回非挑战错误，自动回落论坛首页确认", None);
                native_call("navigate", json!({ "url": target }), 10).await?;
                next_poll_delay = Self::verify_poll_interval(true, false, needs_user);
                continue;
            }
            if !closed && !shown && Self::present_site_window(false, status["interactiveRequired"] == true, opened.elapsed()) {
                show().await?;
                shown = true;
                emit_diag(app, "INFO", "AUTH", "SiteWindow", "已展开站点确认窗口", None);
            }
            // Until the new document commits, WebKit can still return the previous
            // forum's DOM. Do not treat it as a completed login or verification.
            if Self::should_skip_verify_evaluate(&status, needs_user) {
                let pending = status["documentPending"] == true;
                report_observation(if pending { "awaiting_document" } else { "main_frame_blocked" }, &status, &Value::Null);
                challenge_active = !pending;
                next_poll_delay = Self::verify_poll_interval_for_state(loading || pending, origin_committed, needs_user, !pending);
                if closed { return Ok(SiteWindowResult::Closed); }
                continue;
            }
            next_poll_delay = Self::verify_poll_interval_for_state(loading, origin_committed, needs_user, challenge_active);
            let page = match native_call("evaluate", json!({ "isolated": true, "script": check }), 5).await {
                Ok(page) => {
                    consecutive_eval_errors = 0;
                    page
                }
                Err(_) if closed => return Ok(SiteWindowResult::Closed),
                Err(_) if loading => continue,
                Err(error) => {
                    let recheck = native_call("status", json!({}), 3).await.ok();
                    if recheck.as_ref().is_some_and(|s| s["cancelled"] == true) {
                        return Ok(SiteWindowResult::Closed);
                    }
                    if recheck.as_ref().is_some_and(|s| s["loading"] == true) {
                        next_poll_delay = Self::verify_poll_interval(true, false, needs_user);
                        continue;
                    }
                    // Tolerate brief WebView2/WebKit navigation transitions where evaluate races a redirect.
                    consecutive_eval_errors = consecutive_eval_errors.saturating_add(1);
                    if consecutive_eval_errors < 5 {
                        next_poll_delay = Duration::from_millis(220);
                        continue;
                    }
                    return Err(error);
                }
            };
            let mut login_cookie_store: Option<Value> = None;
            if needs_user {
                report_observation(login_observation(&page), &status, &page);
                challenge_active = status["mainFrameChallenge"] == true
                    || matches!(page["state"].as_str(), Some("challenge"))
                    || page["challengePage"] == true;
                next_poll_delay = Self::verify_poll_interval_for_state(loading, origin_committed, true, challenge_active);
                if page["state"] != "ready" { identity_ready_since = None; }
                match page["state"].as_str() {
                    Some("ready") => {
                        let Some(profile) = Self::user_from_json(&page["user"]) else { continue; };
                        let unread = Self::login_unread(&page["user"]);
                        let Some(store) = self.commit_browser_login(app, profile, unread).await? else {
                            if identity_ready_since.get_or_insert_with(Instant::now).elapsed() >= Duration::from_secs(3) && !reported_cookie_wait {
                                reported_cookie_wait = true;
                                let _ = app.emit("lindo://auth-notice", "站点已识别账号，正在等待浏览器保存登录会话。");
                            }
                            continue;
                        };
                        login_cookie_store = Some(store);
                    }
                    other_state => match Self::decide_login_probe_recovery(
                        other_state,
                        is_otp_window,
                        page.get("rateLimitAttempt").is_some(),
                        login_fallback_to_login_attempted,
                        lookup_challenge_reloads,
                    ) {
                        LoginProbeRecoveryAction::Continue => continue,
                        LoginProbeRecoveryAction::NavigateToLoginInPlace { notice } => {
                            login_fallback_to_login_attempted = true;
                            target = "https://linux.do/login".to_string();
                            leaving = self.next_nav_nonce();
                            self.stamp_leaving_nonce(&leaving).await;
                            check = make_login_check(&leaving);
                            let _ = app.emit("lindo://auth-notice", notice);
                            emit_diag(
                                app,
                                "WARN",
                                "AUTH",
                                "SiteWindow",
                                "登录窗落地为游客态，保留已通过验证窗口并同窗跳转 /login",
                                Some(&format!("otp={is_otp_window}")),
                            );
                            native_call("navigate", json!({ "url": target }), 10).await?;
                            next_poll_delay = Self::verify_poll_interval(true, false, true);
                            continue;
                        }
                        LoginProbeRecoveryAction::ReloadInPlace { notice } => {
                            lookup_challenge_reloads = lookup_challenge_reloads.saturating_add(1);
                            let reload_target = if is_otp_window && !login_fallback_to_login_attempted {
                                "https://linux.do/"
                            } else {
                                "https://linux.do/login"
                            };
                            leaving = self.next_nav_nonce();
                            self.stamp_leaving_nonce(&leaving).await;
                            check = make_login_check(&leaving);
                            let _ = app.emit("lindo://auth-notice", notice);
                            emit_diag(
                                app,
                                "WARN",
                                "AUTH",
                                "SiteWindow",
                                "登录状态查询再次触发站点验证，保留窗口同窗重载继续确认",
                                Some(&format!("attempt={lookup_challenge_reloads}")),
                            );
                            native_call("navigate", json!({ "url": reload_target }), 10).await?;
                            next_poll_delay = Self::verify_poll_interval(true, false, true);
                            continue;
                        }
                        LoginProbeRecoveryAction::Fail(msg) => return Err(msg.into()),
                    },
                }
                let _ = native_call("hide", json!({}), 5).await;
            } else {
                let poll_step = Self::evaluate_verify_poll_step(&page, &status, closed, saw_challenge);
                let mut connection_result = poll_step.connection_result;
                saw_challenge = poll_step.saw_challenge;
                if !saw_challenge && (connection_result == Some(true) || page["origin404"] == true) {
                    // JSON API may have hit HTTP 429/403 `cf-mitigated: challenge` while the HTML page loaded
                    // HTTP 200 without Turnstile. Probe same-origin `/session/csrf.json` before giving up:
                    // - If JSON API is already healthy (200 JSON with csrf), complete cleanly so blocked feeds recover!
                    // - If JSON API is still challenged and `/challenge` was not yet visited, escalate once to `/challenge`.
                    let csrf_owner = self.current_csrf_owner();
                    let api_probe_js = format!(
                        r#"(async () => {{
                            const ctrl = new AbortController();
                            const t = setTimeout(() => ctrl.abort(), 3200);
                            try {{
                                const r = await fetch('https://linux.do/session/csrf.json', {{
                                    method: 'GET',
                                    credentials: 'include',
                                    cache: 'no-store',
                                    headers: {{ 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }},
                                    signal: ctrl.signal
                                }});
                                const cf = (r.headers.get('cf-mitigated') || '').toLowerCase();
                                const ct = (r.headers.get('content-type') || '').toLowerCase();
                                const txt = await r.text();
                                let csrf = '';
                                if (txt && txt.trim().startsWith('{{')) {{
                                    try {{ csrf = String((JSON.parse(txt) || {{}}).csrf || ''); }} catch (_) {{}}
                                }}
                                const bodyChl = /cf-turnstile|challenges\.cloudflare\.com|_cf_chl_opt|Just a moment/i.test(txt);
                                const challenged = cf.includes('challenge') || ((r.status === 403 || r.status === 429 || r.status === 503) && (bodyChl || ct.includes('text/html')));
                                if (!challenged && r.status >= 200 && r.status < 300 && csrf.length > 0) {{
                                    window.__lindoCsrfOwner = {owner};
                                    window.__lindoCsrf = csrf;
                                    window.__lindoIgnoreDomCsrf = false;
                                    window.__lindoCsrfCooldownUntil = 0;
                                }}
                                return {{ status: r.status, challenged, hasCsrf: csrf.length > 0 }};
                            }} catch (_) {{
                                return {{ status: 0, challenged: false, hasCsrf: false }};
                            }} finally {{
                                clearTimeout(t);
                            }}
                        }})()"#,
                        owner = json!(csrf_owner)
                    );
                    let probe_res = native_call("evaluate", json!({ "script": api_probe_js }), 5)
                        .await
                        .unwrap_or(Value::Null);
                    let probe_status = probe_res["status"].as_u64().unwrap_or(0) as u16;
                    let probe_challenged = probe_res["challenged"] == true;
                    let probe_has_csrf = probe_res["hasCsrf"] == true;
                    match decide_unchallenged_verify_origin_action(
                        probe_status,
                        probe_challenged,
                        probe_has_csrf,
                        challenge_fallback_attempted,
                    ) {
                        UnchallengedVerifyOriginDecision::CompleteAsHealthyApi => {
                            self.reset_challenge_429_state();
                            connection_result = Some(true);
                            emit_diag(
                                app,
                                "INFO",
                                "AUTH",
                                "SiteWindow",
                                "站点 HTML 免盾直达且 JSON 会话探针已恢复放行",
                                Some(&format!("probeStatus={probe_status}")),
                            );
                        }
                        UnchallengedVerifyOriginDecision::EscalateToChallengeRoute => {
                            challenge_fallback_attempted = true;
                            settled_subpath_non_forum_ticks = 0;
                            let carried_cf = {
                                let raw = self.state.lock().unwrap().raw_cookies.clone();
                                Self::parse_cookie_map(&raw).remove("cf_clearance")
                            };
                            self.cf_authority
                                .lock()
                                .unwrap()
                                .note_challenged(carried_cf.as_deref());
                            target = "https://linux.do/challenge".to_string();
                            leaving = self.next_nav_nonce();
                            self.stamp_leaving_nonce(&leaving).await;
                            check = make_login_check(&leaving);
                            emit_diag(
                                app,
                                "INFO",
                                "AUTH",
                                "SiteWindow",
                                "HTML 页面免盾但 JSON 接口仍受挑战，升级至 /challenge 触发验证",
                                Some(&format!("probeStatus={probe_status}")),
                            );
                            native_call("navigate", json!({ "url": target }), 10).await?;
                            next_poll_delay = Self::verify_poll_interval(true, false, needs_user);
                            continue;
                        }
                        UnchallengedVerifyOriginDecision::ReportOriginWithoutChallenge => {
                            return Ok(SiteWindowResult::OriginReachedWithoutChallenge);
                        }
                    }
                }
                let observation = if connection_result == Some(true) && poll_step.observation == "awaiting_forum" {
                    "forum"
                } else {
                    poll_step.observation
                };
                report_observation(observation, &status, &Value::Null);
                if !closed && !shown && observation == "widget" {
                    show().await?;
                    shown = true;
                    emit_diag(app, "INFO", "AUTH", "SiteWindow", "已展开站点确认窗口", None);
                }
                if connection_result == Some(true) {
                    // The manual interaction is finished. A separate account check can take seconds.
                    native_call("hide", json!({}), 5).await?;
                    emit_diag(app, "INFO", "AUTH", "SiteWindow", "站点已返回论坛页面",
                        Some(&format!("panelShown={shown} elapsedMs={}", opened.elapsed().as_millis())));
                }
                // Only probe guest-session expiry AFTER verification reached a real forum document
                // (never block the verification loop up to 40s while a Turnstile widget is still active).
                if !guest_checked && connection_result == Some(true) && page["guest"] == true {
                    guest_checked = true;
                    // Never expire on a Turnstile-redirect guest document before ensuring `_t` is actually seeded
                    // and propagated in WKHTTPCookieStore (fixes false logout on cold-start / build switches).
                    if self.state.lock().unwrap().current_user.is_some() {
                        let _ = self.seed_session_verified(true).await;
                        tokio::time::sleep(Duration::from_millis(800)).await;
                    }
                    let generation = self.session_generation.load(Ordering::Acquire);
                    let navigation = self.nav_nonce_seq.load(Ordering::Acquire);
                    if let Some(guest) = self.observe_guest_session(app, generation, navigation, true).await {
                        return Ok(SiteWindowResult::SessionExpired(guest));
                    }
                }
                challenge_active = poll_step.challenge_active;
                if challenge_active && !loading {
                    settled_subpath_non_forum_ticks = 0;
                    next_poll_delay = Self::verify_poll_interval_for_state(false, origin_committed, false, true);
                } else if !loading
                    && !closed
                    && !fallback_to_root_attempted
                    && target.trim().trim_end_matches('/') != "https://linux.do"
                    && page.is_object()
                    && page["forum"] != true
                    && page["challenge"] != true
                {
                    // Fallback for platforms (e.g. Windows WebView2) that don't expose mainFrameStatus:
                    // if a verified sub-path settles on a non-challenge non-forum document (like Discourse's
                    // minimal 404 page), redirect once to forum root so verification can complete cleanly.
                    settled_subpath_non_forum_ticks = settled_subpath_non_forum_ticks.saturating_add(1);
                    if settled_subpath_non_forum_ticks >= 3 {
                        fallback_to_root_attempted = true;
                        settled_subpath_non_forum_ticks = 0;
                        target = "https://linux.do/".to_string();
                        self.inner.lock().unwrap().last_challenge_url = None;
                        leaving = self.next_nav_nonce();
                        self.stamp_leaving_nonce(&leaving).await;
                        check = make_login_check(&leaving);
                        emit_diag(app, "INFO", "AUTH", "SiteWindow", "验证子路径未进入常规论坛文档，回落首页确认", None);
                        native_call("navigate", json!({ "url": target }), 10).await?;
                        next_poll_delay = Self::verify_poll_interval(true, false, needs_user);
                        continue;
                    }
                } else {
                    settled_subpath_non_forum_ticks = 0;
                }
                // Even after a close, inspect the current document once. A forum page may
                // already be ready on the first poll, without an intermediate challenge.
                match connection_result {
                    Some(true) => (),
                    Some(false) => return Ok(SiteWindowResult::Closed),
                    None => continue,
                }
            }
            let window_id = uuid::Uuid::new_v4().to_string();
            let csrf_owner = self.current_csrf_owner();
            let finalize_js = Self::build_post_verify_finalize_script(&window_id, &csrf_owner, true);
            let _ = native_call("evaluate", json!({ "script": finalize_js }), 4).await;
            Self::park_hidden_bridge_frame().await;
            let cookies_val = if let Some(store) = login_cookie_store {
                store
            } else {
                let (_, snapshot) = self
                    .sync_cookies_from_webkit_verified_with_snapshot(false, true)
                    .await?;
                snapshot
            };
            let cookies = reply_cookie_digests(&cookies_val);
            self.apply_verified_site_window_cooldown_reset(needs_user, saw_challenge);
            {
                let mut rt = self.inner.lock().unwrap();
                rt.origin_ready = true;
                rt.bootstrap_challenged = false;
                rt.cf_attention_notified = false;
                rt.bg_challenge_until = None;
                rt.last_challenge_url = None;
                rt.last_user_window = Some(ReplySessionSnapshot {
                    window: window_id,
                    generation: self.session_generation.load(Ordering::Acquire),
                    cookies,
                });
            }
            let _ = app.emit("lindo://cf-attention-needed", false);
            emit_diag(app, "INFO", "AUTH", "SiteWindow", "站点页面已就绪，将继续使用当前 WebView", None);
            return Ok(SiteWindowResult::Completed);
        }
        emit_diag(app, "WARN", "AUTH", "SiteWindow", "站点窗口等待超时",
            Some(&format!("mode={kind} elapsedMs={}", opened.elapsed().as_millis())));
        if identity_ready_since.is_some() {
            return Err("站点已识别账号，但浏览器尚未保存登录会话，请重新打开登录".into());
        }
        Ok(SiteWindowResult::Closed)
    }

    #[cfg(test)]
    fn extract_current_user(body: &str) -> Option<UserProfile> {
        let root: Value = serde_json::from_str(body).ok()?;
        Self::user_from_json(root.get("current_user")?)
    }

    fn user_from_json(u: &Value) -> Option<UserProfile> {
        let username = u.get("username")?.as_str()?.trim().to_string();
        if username.is_empty() {
            return None;
        }
        Some(UserProfile {
            user_id: u.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
            display_name: u
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&username)
                .to_string(),
            username,
            avatar_template: u
                .get("avatar_template")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            animated_avatar: u
                .get("animated_avatar")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            trust_level: u.get("trust_level").and_then(|v| v.as_i64()).unwrap_or(1) as i32,
            user_title: u
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            can_use_templates: u.get("can_use_templates").and_then(|v| v.as_bool()),
            admin: u.get("admin").and_then(|v| v.as_bool()).unwrap_or(false),
            moderator: u.get("moderator").and_then(|v| v.as_bool()).unwrap_or(false),
        })
    }

    fn forum_account_cookies(store: &Value) -> Option<String> {
        let cookies = store.get("cookies")?.as_array()?;
        let find = |name: &str| cookies.iter().filter(|c| {
            c["name"] == name && c["path"] == "/" &&
                c["domain"].as_str().is_some_and(|d| d.trim_start_matches('.').eq_ignore_ascii_case("linux.do")) &&
                c["value"].as_str().is_some_and(|v| !v.is_empty())
        }).max_by_key(|c| c["hostOnly"].as_bool().unwrap_or(false))
            .and_then(|c| c["value"].as_str());
        let mut raw = format!("_t={}", find("_t")?);
        if let Some(session) = find("_forum_session") { raw.push_str(&format!("; _forum_session={session}")); }
        Some(raw)
    }

    // Keep this consistent with parseSessionUnreadCount. A missing count must
    // never inherit a badge from a different account.
    fn login_unread(user: &Value) -> i32 {
        let count = |field: &str| user[field].as_u64().unwrap_or(0).min(i32::MAX as u64) as i32;
        count("all_unread_notifications_count")
            .max(count("unread_notifications").saturating_add(count("unread_high_priority_notifications")))
            .max(count("unread_private_messages"))
    }

    async fn commit_browser_login(
        &self,
        app: &AppHandle,
        profile: UserProfile,
        unread: i32,
    ) -> Result<Option<Value>, String> {
        let store = native_call("cookies", json!({}), 5).await?;
        let Some(cookies) = Self::forum_account_cookies(&store) else {
            return Ok(None);
        };
        self.commit_authenticated_user(app, profile, cookies, unread);
        Ok(Some(store))
    }

    fn commit_authenticated_user(&self, app: &AppHandle, profile: UserProfile, cookies: String, unread: i32) {
        let logged_username = profile.username.clone();
        self.session_generation.fetch_add(1, Ordering::SeqCst);
        self.verify_coord.lock().unwrap().reset_on_session_change();
        {
            let mut rt = self.inner.lock().unwrap();
            rt.last_seeded_token = Self::parse_cookie_map(&cookies).remove("_t").unwrap_or_default();
            rt.fallback_t_token = None;
            rt.last_login_at = Some(Instant::now());
            rt.fg_challenge_until = None;
            rt.bg_challenge_until = None;
            rt.bootstrap_challenged = false;
            rt.pending_verified_csrf = None;
            rt.last_challenge_url = None;
        }
        {
            let mut st = self.state.lock().unwrap();
            Self::apply_authenticated_session(&mut st, profile, cookies);
            st.unread_notifications = unread;
            save_state(&st);
        }
        self.note_browser_login(Instant::now());
        emit_diag(
            app,
            "INFO",
            "AUTH",
            "AuthSuccess",
            &format!("登录会话已就绪 · @{}", logged_username),
            None,
        );
    }

    pub async fn refresh_active_profile(&self, profile: UserProfile) -> Result<(), String> {
        let _account = self.account_lock.read().await;
        {
            let mut st = self.state.lock().unwrap();
            let same_user = match st.current_user.as_ref() {
                Some(active) if active.user_id > 0 && profile.user_id > 0 => active.user_id == profile.user_id,
                Some(active) => active.username.eq_ignore_ascii_case(&profile.username),
                None => Self::parse_cookie_map(&st.raw_cookies).get("_t").is_some_and(|t| !t.is_empty()),
            };
            if !same_user { return Err("账号会话已切换，资料更新已取消".into()); }
            st.current_user = Some(profile);
            st.expired_username = None;
            save_state(&st);
        }
        let _ = self.sync_cookies_from_webkit(false).await;
        Ok(())
    }

    fn apply_authenticated_session(st: &mut PersistedState, profile: UserProfile, cookies: String) {
        let switched_account = st
            .current_user
            .as_ref()
            .map(|prev| !prev.username.eq_ignore_ascii_case(&profile.username))
            .unwrap_or(true);
        if switched_account {
            snapshot_active_account_state(st);
            if let Some(saved) = st
                .saved_accounts
                .iter()
                .find(|a| a.profile.username.eq_ignore_ascii_case(&profile.username))
                .cloned()
            {
                st.read_floors = saved.read_floors;
                st.drafts = saved.drafts;
                st.pinned_topics = normalize_pinned_topics(saved.pinned_topics);
            } else {
                st.read_floors.clear();
                st.drafts.clear();
                st.pinned_topics.clear();
            }
        }
        st.account_change_pending = false;
        st.raw_cookies = cookies.clone();
        st.current_user = Some(profile.clone());
        st.expired_username = None;
        Self::upsert_saved_account(st, profile, cookies, false);
    }

    pub fn start_browser_one_click_auth(&self, app: &AppHandle) -> Result<String, String> {
        use tauri_plugin_opener::OpenerExt;
        let (public_pem, private_b64) = crate::crypto_rsa::generate_rsa_keypair()?;

        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let client_id = { self.state.lock().unwrap().client_id.clone() };
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let encode = |s: &str| -> String {
            let mut out = String::new();
            for b in s.bytes() {
                match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                        out.push(b as char)
                    }
                    b' ' => out.push('+'),
                    _ => out.push_str(&format!("%{:02X}", b)),
                }
            }
            out
        };

        let url = format!(
            "https://linux.do/user-api-key/new?application_name={}&client_id={}&scopes=one_time_password&public_key={}&nonce={}&auth_redirect={}&otp=true",
            encode("Lindo"),
            encode(&client_id),
            encode(&public_pem),
            encode(&nonce),
            encode("discourse://auth_redirect")
        );
        {
            let mut rt = self.inner.lock().unwrap();
            save_pending_rsa(&PendingRsaDiskRecord {
                private_base64: private_b64.clone(),
                nonce: nonce.clone(),
                created_at_ms: now_ms,
            });
            rt.pending_rsa = Some(PendingRsaGrant {
                private_base64: private_b64,
                nonce: nonce.clone(),
                created_at_ms: now_ms,
            });
        }
        if app.opener().open_url(&url, None::<&str>).is_err() {
            let mut rt = self.inner.lock().unwrap();
            if rt.pending_rsa.as_ref().is_some_and(|grant| grant.nonce == nonce) {
                rt.pending_rsa = None;
                clear_pending_rsa();
            }
            return Err("无法打开系统浏览器，请检查默认浏览器设置或使用站内登录".into());
        }
        Ok(url)
    }

    fn url_decode(raw: &str) -> String {
        percent_decode_query_val(raw)
    }

    pub async fn revoke_user_api_key_silently(&self, app: &AppHandle, api_key: &str) -> bool {
        let clean = api_key.trim();
        if clean.is_empty() {
            return false;
        }
        let mut headers = HashMap::new();
        headers.insert("User-Api-Key".to_string(), clean.to_string());
        headers.insert("Discourse-Background".to_string(), "true".to_string());
        let res = self
            .request(
                app,
                "https://linux.do/user-api-key/revoke.json",
                "POST",
                Some(HashMap::new()),
                Some(headers),
            )
            .await;
        let ok = matches!(&res, Ok(r) if (200..300).contains(&r.status) && !r.is_challenge);
        if ok {
            emit_diag(
                app,
                "INFO",
                "AUTH",
                "QrLogin",
                "跨设备临时登录 API Key 已自动销毁",
                None,
            );
        } else {
            let status = res.as_ref().map(|r| r.status).unwrap_or(0);
            emit_diag(
                app,
                "WARN",
                "AUTH",
                "QrLogin",
                &format!("跨设备临时登录 API Key 销毁未完成 (HTTP {status})"),
                None,
            );
        }
        ok
    }

    fn spawn_ephemeral_api_key_revoke(app: &AppHandle, api_key: Option<&str>) {
        let Some(clean) = api_key.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            return;
        };
        let key_owned = clean.to_string();
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(eng) = app_clone.try_state::<Arc<BridgeEngine>>() {
                let _ = eng.revoke_user_api_key_silently(&app_clone, &key_owned).await;
            }
        });
    }

    pub async fn create_qr_login(&self, app: &AppHandle) -> Result<QrLoginGrantDto, String> {
        let (qr_client_id, current_username) = {
            let mut st = self.state.lock().unwrap();
            let uname = match st.current_user.as_ref() {
                Some(user) => {
                    if user.username.trim().is_empty() || user.username == "linuxdo_user" {
                        String::new()
                    } else {
                        user.username.trim().to_string()
                    }
                }
                None => return Err("当前未登录，请先登录账号后再生成登录二维码".to_string()),
            };
            if st.qr_client_id.trim().is_empty() {
                st.qr_client_id = format!("lindo-qr-{}", uuid::Uuid::new_v4());
                save_state(&st);
            }
            (st.qr_client_id.clone(), uname)
        };

        let (public_pem, private_b64) = crate::crypto_rsa::generate_rsa_keypair()?;
        let nonce = uuid::Uuid::new_v4().simple().to_string();

        let mut form = HashMap::new();
        form.insert(
            "application_name".to_string(),
            QR_LOGIN_APPLICATION_NAME.to_string(),
        );
        form.insert("client_id".to_string(), qr_client_id);
        form.insert("scopes".to_string(), "one_time_password".to_string());
        form.insert("public_key".to_string(), public_pem);
        form.insert("nonce".to_string(), nonce.clone());
        form.insert(
            "auth_redirect".to_string(),
            "discourse://auth_redirect".to_string(),
        );

        let res = self
            .request(
                app,
                "https://linux.do/user-api-key.json",
                "POST",
                Some(form),
                None,
            )
            .await?;

        if res.is_challenge {
            return Err("需要先完成站点安全确认后才能生成登录二维码".to_string());
        }
        if res.rate_limited_ms.is_some() || res.status == 429 {
            return Err("生成过于频繁，请稍后再试".to_string());
        }
        if res.is_unauthenticated || res.status == 401 || res.status == 403 {
            if let Ok(err_json) = serde_json::from_str::<Value>(&res.body) {
                if let Some(first_err) = err_json
                    .get("errors")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    if !first_err.to_ascii_lowercase().contains("logged in") {
                        return Err(first_err.trim().to_string());
                    }
                }
            }
            return Err("登录状态已失效，请重新登录后再试".to_string());
        }
        if !(200..300).contains(&res.status) {
            if let Ok(err_json) = serde_json::from_str::<Value>(&res.body) {
                if let Some(first_err) = err_json
                    .get("errors")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    return Err(first_err.trim().to_string());
                }
            }
            return Err(format!("生成登录二维码失败 (HTTP {})", res.status));
        }

        let root: Value = serde_json::from_str(&res.body)
            .map_err(|_| "服务端授权响应格式异常，请稍后重试".to_string())?;
        let redirect_url = root
            .get("redirect_url")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "服务端未返回授权结果，请先确认登录状态".to_string())?;

        let (_, query) = redirect_url
            .split_once('?')
            .ok_or_else(|| "授权响应缺少查询载荷".to_string())?;
        let mut params = HashMap::new();
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                params.insert(k.to_string(), Self::url_decode(v));
            }
        }

        let normalize_b64 = |s: &str| -> String {
            s.trim()
                .replace(' ', "+")
                .replace('-', "+")
                .replace('_', "/")
        };

        let raw_payload = params
            .get("payload")
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "授权响应缺少加密载荷".to_string())?;
        let plain_payload = crate::crypto_rsa::decrypt_rsa_pkcs1v15(
            &private_b64,
            &normalize_b64(raw_payload),
        )
        .map_err(|_| "授权载荷解密失败".to_string())?;
        let payload_obj: Value = serde_json::from_str(&plain_payload)
            .map_err(|_| "授权载荷解析失败".to_string())?;

        let returned_nonce = payload_obj
            .get("nonce")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if returned_nonce != nonce {
            return Err("授权校验随机数不匹配".to_string());
        }

        let api_key = payload_obj
            .get("key")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "授权响应缺少 API Key".to_string())?;

        let otp = if let Some(enc_otp) = params
            .get("oneTimePassword")
            .or_else(|| params.get("one_time_password"))
            .filter(|s| !s.trim().is_empty())
        {
            crate::crypto_rsa::decrypt_rsa_pkcs1v15(&private_b64, &normalize_b64(enc_otp))
                .ok()
                .map(|s| s.trim().to_string())
        } else {
            payload_obj
                .get("one_time_password")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
        }
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "一次性登录令牌解密失败".to_string())?;

        let uri = encode_qr_login_uri(&api_key, &otp, &current_username, 0);
        emit_diag(
            app,
            "INFO",
            "AUTH",
            "QrLogin",
            &format!(
                "已生成跨设备一次性登录二维码 (user=@{})",
                if current_username.is_empty() {
                    "current"
                } else {
                    &current_username
                }
            ),
            None,
        );

        Ok(QrLoginGrantDto {
            uri,
            username: current_username,
            expires_at_epoch_ms: 0,
        })
    }

    async fn redeem_otp_session(
        &self,
        app: &AppHandle,
        otp_token: &str,
        revoke_api_key: Option<&str>,
        source_tag: &str,
        emit_ui_notice: bool,
    ) -> Result<bool, String> {
        let _ = app.emit("lindo://auth-completing", true);
        let result = self.verify_with_otp(app, otp_token, self.current_is_dark()).await;
        let _ = app.emit("lindo://auth-completing", false);
        match &result {
            Ok(true) => Self::spawn_ephemeral_api_key_revoke(app, revoke_api_key),
            Err(error) => {
                emit_diag(app, "WARN", "AUTH", source_tag, "站点登录确认未完成", None);
                if emit_ui_notice { let _ = app.emit("lindo://auth-notice", error); }
            }
            Ok(false) => {}
        }
        result
    }

    pub async fn redeem_qr_login_uri(
        &self,
        app: &AppHandle,
        raw_uri: &str,
        emit_ui_notice: bool,
    ) -> Result<bool, String> {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let payload = match parse_qr_login_uri(raw_uri, now_ms) {
            Ok(p) => p,
            Err(msg) => {
                if emit_ui_notice {
                    let _ = app.emit("lindo://auth-notice", &msg);
                }
                return Err(msg);
            }
        };

        let dedup_key = format!("qr:{}", payload.otp);
        {
            let rt = self.inner.lock().unwrap();
            if rt.consumed_nonces.contains(&dedup_key) {
                return Ok(true);
            }
        }

        emit_diag(
            app,
            "INFO",
            "AUTH",
            "QrLogin",
            &format!(
                "收到跨设备登录凭证，正在兑换会话 (user=@{})",
                if payload.username.is_empty() {
                    "unknown"
                } else {
                    &payload.username
                }
            ),
            None,
        );

        let ok = self
            .redeem_otp_session(
                app,
                &payload.otp,
                Some(&payload.api_key),
                "QrLogin",
                emit_ui_notice,
            )
            .await?;

        if ok {
            let mut rt = self.inner.lock().unwrap();
            if !rt.consumed_nonces.contains(&dedup_key) {
                rt.consumed_nonces.push(dedup_key);
                if rt.consumed_nonces.len() > 16 {
                    rt.consumed_nonces.remove(0);
                }
            }
            return Ok(true);
        }

        if !emit_ui_notice {
            return Err("本次登录确认未完成".to_string());
        }
        Ok(false)
    }

    pub async fn handle_window_redirect(&self, app: &AppHandle, uri: &str, left_site_window: bool) -> Result<bool, String> {
        // The native host has dismissed this panel. Finish its rollback before consuming the callback.
        if left_site_window { drop(self.verify_lock.lock().await); }
        self.handle_auth_redirect(app, uri).await
    }

    pub async fn handle_auth_redirect(&self, app: &AppHandle, uri_str: &str) -> Result<bool, String> {
        let trimmed_uri = uri_str.trim();
        if is_qr_login_uri(trimmed_uri) {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            return self.redeem_qr_login_uri(app, trimmed_uri, true).await;
        }

        let Some((prefix, query)) = trimmed_uri.split_once('?') else {
            return Ok(false);
        };
        let prefix_lower = prefix.to_ascii_lowercase();
        if !prefix_lower.starts_with("discourse://auth_redirect")
            && !prefix_lower.starts_with("lindo://auth_redirect")
        {
            return Ok(false);
        }

        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        emit_diag(
            app,
            "INFO",
            "AUTH",
            "AuthPending",
            "收到默认浏览器授权回调，正在校验并兑换登录会话",
            None,
        );

        // Peek pending RSA grant without destroying it until payload & nonce pass verification
        let grant = { self.inner.lock().unwrap().pending_rsa.clone() }.or_else(|| {
            load_pending_rsa().map(|d| PendingRsaGrant {
                private_base64: d.private_base64,
                nonce: d.nonce,
                created_at_ms: d.created_at_ms,
            })
        });
        let Some(grant) = grant else {
            emit_diag(
                app,
                "WARN",
                "AUTH",
                "BrowserAuth",
                "未找到待确认的浏览器授权会话（可能已完成或已重置）",
                None,
            );
            return Ok(false);
        };

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        if now_ms.saturating_sub(grant.created_at_ms) > 900_000 {
            {
                let mut rt = self.inner.lock().unwrap();
                if rt.pending_rsa.as_ref().is_some_and(|pending| pending.nonce != grant.nonce) {
                    return Ok(false);
                }
                rt.pending_rsa = None;
                clear_pending_rsa();
            }
            emit_diag(
                app,
                "WARN",
                "AUTH",
                "BrowserAuth",
                "浏览器授权链接已超过 15 分钟有效期",
                None,
            );
            let _ = app.emit(
                "lindo://auth-notice",
                "授权链接已超过 15 分钟有效期，请重新发起浏览器授权",
            );
            return Ok(false);
        }

        let mut params = HashMap::new();
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                params.insert(k.to_string(), Self::url_decode(v));
            }
        }

        let normalize_b64 = |s: &str| -> String {
            s.trim()
                .replace(' ', "+")
                .replace('-', "+")
                .replace('_', "/")
        };

        let Some(payload_cipher) = params.get("payload").filter(|s| !s.trim().is_empty()) else {
            emit_diag(
                app,
                "ERROR",
                "AUTH",
                "BrowserAuth",
                "浏览器授权回调缺少 payload 参数",
                None,
            );
            let _ = app.emit("lindo://auth-notice", "授权回调缺少 payload 参数，请重试");
            return Ok(false);
        };
        let plain_payload = match crate::crypto_rsa::decrypt_rsa_pkcs1v15(
            &grant.private_base64,
            &normalize_b64(payload_cipher),
        ) {
            Ok(plain) => plain,
            Err(dec_err) => {
                emit_diag(
                    app,
                    "WARN",
                    "AUTH",
                    "BrowserAuth",
                    "回调密钥不匹配（可能点击了旧的浏览器授权标签页）",
                    Some(&dec_err),
                );
                let _ = app.emit(
                    "lindo://auth-notice",
                    "收到的是旧授权页回调，请在最新打开的浏览器授权页点击「授权」",
                );
                return Ok(false);
            }
        };
        let Ok(payload_json) = serde_json::from_str::<Value>(&plain_payload) else {
            emit_diag(
                app,
                "ERROR",
                "AUTH",
                "BrowserAuth",
                "浏览器授权回调载荷 JSON 解析失败",
                None,
            );
            let _ = app.emit("lindo://auth-notice", "授权载荷解析失败，请重试");
            return Ok(false);
        };
        let returned_nonce = payload_json
            .get("nonce")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if returned_nonce != grant.nonce {
            emit_diag(
                app,
                "WARN",
                "AUTH",
                "BrowserAuth",
                "浏览器授权回调 nonce 不匹配，请使用最新打开的授权页",
                None,
            );
            let _ = app.emit(
                "lindo://auth-notice",
                "收到的是较早一次授权页的回调，请使用最新打开的授权页",
            );
            return Ok(false);
        }

        let otp = if let Some(enc_otp) = params
            .get("oneTimePassword")
            .or_else(|| params.get("one_time_password"))
            .filter(|s| !s.trim().is_empty())
        {
            crate::crypto_rsa::decrypt_rsa_pkcs1v15(&grant.private_base64, &normalize_b64(enc_otp))
                .ok()
                .map(|s| s.trim().to_string())
        } else {
            payload_json
                .get("one_time_password")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
        };

        let Some(otp_token) = otp.filter(|s| !s.is_empty()) else {
            emit_diag(
                app,
                "ERROR",
                "AUTH",
                "BrowserAuth",
                "授权回调未包含有效的一次性登录令牌 (OTP)",
                None,
            );
            let _ = app.emit("lindo://auth-notice", "未获取到一次性登录令牌，请重试");
            return Ok(false);
        };

        // Only the validated grant can consume this slot. A newer browser attempt may already own it.
        {
            let mut rt = self.inner.lock().unwrap();
            if rt.consumed_nonces.contains(&grant.nonce) {
                return Ok(true);
            }
            if rt.pending_rsa.as_ref().is_some_and(|pending| pending.nonce != grant.nonce) {
                return Ok(false);
            }
            rt.consumed_nonces.push(grant.nonce.clone());
            if rt.consumed_nonces.len() > 16 {
                rt.consumed_nonces.remove(0);
            }
            rt.pending_rsa = None;
            clear_pending_rsa();
        }

        self.redeem_otp_session(app, &otp_token, None, "BrowserAuth", true)
            .await
    }

    async fn begin_account_change(&self) -> Result<String, String> {
        native_call("resetAccountBrowser", json!({}), 10).await?;
        let mut st = self.state.lock().unwrap();
        st.account_change_pending = true;
        save_state(&st);
        Ok(st.current_user.as_ref().map(|_| st.raw_cookies.clone()).unwrap_or_default())
    }

    // Rollback leaves the next ordinary request to load its forum document.
    async fn restore_login_account(&self, raw: &str) -> Result<(), String> {
        {
            let mut rt = self.inner.lock().unwrap();
            rt.origin_ready = false;
            rt.last_seeded_token = "__unseeded__".into();
            rt.fallback_t_token = None;
            rt.pending_verified_csrf = None;
        }
        native_call("navigate", json!({"url":"about:blank"}), 10).await?;
        native_call("sweepAuthCookies", json!({"mode":"clear"}), 8).await?;
        let map = Self::parse_cookie_map(raw);
        let cookies = Self::account_cookies_to_restore(&map, false);
        if !cookies.is_empty() { native_call("setCookies", json!({"cookies":cookies}), 10).await?; }
        let mut st = self.state.lock().unwrap();
        st.account_change_pending = false;
        save_state(&st);
        Ok(())
    }

    async fn replace_account_cookies_locked(&self, raw_cookies: &str) -> Result<(), String> {
        self.session_generation.fetch_add(1, Ordering::SeqCst);
        self.verify_coord.lock().unwrap().reset_on_session_change();
        self.init_browser().await?;
        {
            let mut rt = self.inner.lock().unwrap();
            rt.origin_ready = false;
            rt.bootstrap_challenged = false;
            rt.has_browser_rt_cookie = false;
            rt.pending_verified_csrf = None;
            rt.last_seeded_token = "__unseeded__".to_string();
            rt.fallback_t_token = None;
        }

        native_call("navigate", json!({ "url": "about:blank" }), 10).await?;
        tokio::time::sleep(Duration::from_millis(120)).await;

        self.sweep_auth_cookies(true, None).await;

        let stored = native_call("cookies", json!({}), 10).await?;
        let cf_names = ["cf_clearance", "__cf_bm", "_cfuvid", "cf_chl_rc_i", "cf_chl_rc_ni"];
        if let Some(arr) = stored.get("cookies").and_then(|c| c.as_array()) {
            for item in arr {
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let domain = item.get("domain").and_then(|v| v.as_str()).unwrap_or("linux.do");
                let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("/");
                if !cf_names.contains(&name) {
                    let _ = native_call(
                        "deleteCookie",
                        json!({ "name": name, "domain": domain, "path": path }),
                        6,
                    )
                    .await;
                }
            }
        }

        let map = Self::parse_cookie_map(raw_cookies);
        let to_set = Self::account_cookies_to_restore(&map, false);
        let installed_t = map.get("_t").filter(|v| *v != "demo_session_token").cloned().unwrap_or_default();
        if !to_set.is_empty() {
            native_call("setCookies", json!({ "cookies": to_set }), 10).await?;
        }
        {
            let mut rt = self.inner.lock().unwrap();
            rt.last_seeded_token = installed_t;
        }
        let nav_nonce = self.next_nav_nonce();
        self.stamp_leaving_nonce(&nav_nonce).await;
        native_call("navigate", json!({ "url": "https://linux.do/about" }), 10).await?;
        let check_js = format!(
            "location.origin === 'https://linux.do' && window.__lindoLeavingNonce !== {} && document.readyState !== 'loading'",
            json!(nav_nonce)
        );
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut settled_origin = false;
        while Instant::now() < deadline {
            let ok = native_call(
                "evaluate",
                json!({ "isolated": true, "script": check_js }),
                6,
            )
            .await
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
            if ok {
                self.inner.lock().unwrap().origin_ready = true;
                settled_origin = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        let finalize_switch_js = if settled_origin {
            format!(
                "(() => {{ window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; {neutralize} return true; }})()",
                neutralize = NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS,
            )
        } else {
            "(() => { window.__lindoCsrf = null; window.__lindoIgnoreDomCsrf = true; return true; })()".to_string()
        };
        let _ = native_call("evaluate", json!({ "script": finalize_switch_js }), 4).await;
        if settled_origin {
            Self::park_hidden_bridge_frame().await;
        }
        Ok(())
    }

    pub fn clear_local_caches(&self) -> ClearLocalCachesResult {
        let (media_entries, media_bytes) = {
            let mut mc = self.media_cache.lock().unwrap();
            mc.clear()
        };
        let mut freed_bytes = media_bytes as u64;
        let mut cleared_entries = media_entries;

        fn dir_size_and_files(dir: &std::path::Path) -> (u64, usize) {
            let mut bytes = 0u64;
            let mut files = 0usize;
            if let Ok(rd) = std::fs::read_dir(dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_dir() {
                            let (sub_b, sub_f) = dir_size_and_files(&p);
                            bytes = bytes.saturating_add(sub_b);
                            files = files.saturating_add(sub_f);
                        } else if meta.is_file() {
                            bytes = bytes.saturating_add(meta.len());
                            files = files.saturating_add(1);
                        }
                    }
                }
            }
            (bytes, files)
        }

        // Safely clear ONLY disposable cache/update staging dirs; NEVER touch tauri_state.json or pending_rsa.json
        let home = lindo_home_dir();
        for sub in ["cache", "media_cache", "updates"] {
            let dir = home.join(sub);
            if dir.is_dir() {
                let (b, f) = dir_size_and_files(&dir);
                if std::fs::remove_dir_all(&dir).is_ok() {
                    freed_bytes = freed_bytes.saturating_add(b);
                    cleared_entries = cleared_entries.saturating_add(f);
                }
            }
        }
        ClearLocalCachesResult {
            freed_bytes,
            cleared_entries,
        }
    }

    pub async fn switch_saved_account(&self, app: &AppHandle, username: &str) -> Result<bool, String> {
        let _account = self.account_lock.write().await;
        let _navigation = self.nav_lock.write().await;
        let _cookies = self.cookie_lock.lock().await;
        let target = {
            let st = self.state.lock().unwrap();
            st.saved_accounts
                .iter()
                .find(|a| a.profile.username.eq_ignore_ascii_case(username))
                .cloned()
        };
        let Some(entry) = target else {
            return Ok(false);
        };
        if entry.needs_login || entry.cookies.is_empty() {
            return Ok(false);
        }
        let previous = self.begin_account_change().await?;
        if let Err(error) = self.replace_account_cookies_locked(&entry.cookies).await {
            self.restore_login_account(&previous).await?;
            return Err(error);
        }
        {
            let mut rt = self.inner.lock().unwrap();
            rt.last_login_at = Some(Instant::now());
            rt.fg_challenge_until = None;
            rt.bg_challenge_until = None;
            rt.bootstrap_challenged = false;
            rt.last_challenge_url = None;
        }
        {
            let mut st = self.state.lock().unwrap();
            apply_switch_saved_account_state(&mut st, username);
            st.account_change_pending = false;
            save_state(&st);
        }
        let _ = app.emit("lindo://state-updated", ());
        Ok(true)
    }

    pub async fn logout(&self, app: &AppHandle, remove_saved: bool) -> Result<(), String> {
        let _account = self.account_lock.write().await;
        let _navigation = self.nav_lock.write().await;
        let _cookies = self.cookie_lock.lock().await;
        let previous = self.begin_account_change().await?;
        if let Err(error) = self.replace_account_cookies_locked("").await {
            self.restore_login_account(&previous).await?;
            return Err(error);
        }
        {
            let mut rt = self.inner.lock().unwrap();
            rt.last_challenge_url = None;
            rt.bootstrap_challenged = false;
            rt.fallback_t_token = None;
        }
        {
            let mut st = self.state.lock().unwrap();
            apply_logout_state(&mut st, remove_saved);
            st.account_change_pending = false;
            save_state(&st);
        }
        self.set_dock_badge(0).await;
        let _ = app.emit("lindo://state-updated", ());
        Ok(())
    }

    pub async fn remove_saved_account(&self, app: &AppHandle, username: &str) -> Result<(), String> {
        let _account = self.account_lock.write().await;
        {
            let mut st = self.state.lock().unwrap();
            st.saved_accounts
                .retain(|a| !a.profile.username.eq_ignore_ascii_case(username));
            save_state(&st);
        }
        let _ = app.emit("lindo://state-updated", ());
        Ok(())
    }

    pub async fn add_account_via_web(&self, app: &AppHandle, is_dark: bool) -> Result<bool, String> {
        self.verify_or_login(app, true, is_dark, true).await
    }

    pub async fn import_manual_credential(
        &self,
        app: &AppHandle,
        raw_input: &str,
        is_dark: bool,
    ) -> Result<bool, String> {
        let trimmed = raw_input.trim();
        if trimmed.is_empty() {
            return Err("请输入登录口令、授权回调链接、_t Cookie 或 cURL 命令".to_string());
        }
        let lower_trimmed = trimmed.to_ascii_lowercase();
        if is_qr_login_uri(trimmed)
            || lower_trimmed.starts_with("lindo://qr-login")
            || lower_trimmed.starts_with("lindo:///qr-login")
        {
            return self.redeem_qr_login_uri(app, trimmed, false).await;
        }
        if lower_trimmed.starts_with("discourse://auth_redirect")
            || lower_trimmed.starts_with("lindo://auth_redirect")
        {
            return self.handle_auth_redirect(app, trimmed).await;
        }

        // Extract cookie header from cURL (`-b '...'` / `-H 'cookie: ...'`), `Cookie: ...`, `_t=...`, or bare token
        let mut extracted_t = String::new();
        let mut extracted_fs = String::new();

        for seg in trimmed
            .replace('\n', " ")
            .replace('\r', " ")
            .split(&[';', '\'', '"'][..])
        {
            let s = seg.trim().trim_start_matches("Cookie:").trim_start_matches("cookie:").trim();
            if let Some(rest) = s.strip_prefix("_t=") {
                let clean = rest.split_whitespace().next().unwrap_or("").trim();
                if !clean.is_empty() {
                    extracted_t = clean.to_string();
                }
            } else if let Some(rest) = s.strip_prefix("_forum_session=") {
                let clean = rest.split_whitespace().next().unwrap_or("").trim();
                if !clean.is_empty() {
                    extracted_fs = clean.to_string();
                }
            }
        }

        if extracted_t.is_empty()
            && !trimmed.contains(' ')
            && !trimmed.contains('=')
            && trimmed.len() >= 16
        {
            extracted_t = trimmed.to_string();
        }

        if extracted_t.is_empty() {
            return Err("未检测到有效的 _t 登录会话 Cookie 或回调链接".to_string());
        }

        let mut cookie_str = format!("_t={extracted_t}");
        if !extracted_fs.is_empty() {
            cookie_str.push_str(&format!("; _forum_session={extracted_fs}"));
        }

        self.verify_internal(app, SiteWindow::ImportedAccount(&cookie_str), is_dark).await
    }

    pub async fn open_forum_web_panel(&self, url: &str, is_dark: bool, compact: bool) -> Result<(), String> {
        let generation = self.session_generation.load(Ordering::Acquire);
        let initialized = self.inner.lock().unwrap().initialized;
        if !initialized {
            self.init_browser().await?;
        }
        self.seed_session_verified(true).await?;
        // A queued click must not open a document after the account that requested it has gone.
        let _account = self.account_lock.try_read().map_err(|_| "账号正在切换，请稍后再打开网页")?;
        if generation != self.session_generation.load(Ordering::Acquire) {
            return Err("账号已变更，请重新打开网页".into());
        }
        native_call("openBrowser", json!({ "url": url, "dark": is_dark, "compact": compact }), 10).await?;
        Ok(())
    }

    /// Collects the current read-only attachment cookies (`_t`, `cf_clearance`, `__cf_bm`, `_cfuvid` —
    /// strictly excluding ephemeral `_rt` and mutable `_forum_session` so Rust `reqwest` media downloads
    /// never replay single-use refresh tokens or desync browser session rotation) and exact WebView `User-Agent`.
    pub async fn attachment_session_snapshot(
        &self,
        target: &url::Url,
    ) -> Result<AttachmentSessionSnapshot, String> {
        // CDN links need neither a forum navigation nor a cookie-store read. A pending
        // forum challenge must not turn a direct file download into a verification loop.
        if !crate::platform_bridge::is_verification_origin(target) {
            let user_agent = self.inner.lock().unwrap().bridge_ua.clone();
            return Ok(AttachmentSessionSnapshot {
                cookie_header: String::new(),
                user_agent,
                is_logged_in: self.state.lock().unwrap().current_user.is_some(),
                bootstrap_challenged: false,
                origin_ready: false,
            });
        }
        self.ensure_ready(false).await?;
        let cookies_val = native_call("cookies", json!({}), 10).await.ok();

        let allowed = ["_t", "cf_clearance", "__cf_bm", "_cfuvid"];
        let mut deduped: HashMap<String, (String, bool)> = HashMap::new();
        let mut cf_candidates: Vec<(String, bool)> = Vec::new();

        if let Some(arr) = cookies_val
            .as_ref()
            .and_then(|v| v.get("cookies"))
            .and_then(|c| c.as_array())
        {
            for item in arr {
                let Some(name) = item.get("name").and_then(|n| n.as_str()) else {
                    continue;
                };
                let Some(value) = item.get("value").and_then(|v| v.as_str()) else {
                    continue;
                };
                if value.is_empty() || !allowed.contains(&name) {
                    continue;
                }
                let host_only = item.get("hostOnly").and_then(|h| h.as_bool()).unwrap_or(true);
                if name == "cf_clearance" {
                    if Self::is_forum_clearance(item) {
                        cf_candidates.push((value.to_string(), host_only));
                    }
                    continue;
                }
                let is_cf_domain_cookie = matches!(name, "__cf_bm" | "_cfuvid");
                let replace = match deduped.get(name) {
                    None => true,
                    Some((_, prev_host_only)) => {
                        if is_cf_domain_cookie {
                            !host_only || *prev_host_only
                        } else {
                            host_only || !*prev_host_only
                        }
                    }
                };
                if replace {
                    deduped.insert(name.to_string(), (value.to_string(), host_only));
                }
            }
        }

        if let Some(cf_val) = self
            .cf_authority
            .lock()
            .unwrap()
            .select_winner(&cf_candidates, false, now_epoch_ms())
        {
            deduped.insert("cf_clearance".to_string(), (cf_val, false));
        }

        let (is_logged_in, persisted_raw_cookies, persisted_ua) = {
            let st = self.state.lock().unwrap();
            (
                st.current_user.is_some(),
                st.raw_cookies.clone(),
                st.last_bridge_ua.clone(),
            )
        };

        if is_logged_in {
            let saved_map = Self::parse_cookie_map(&persisted_raw_cookies);
            for auth_name in ["_t"] {
                if !deduped.contains_key(auth_name) {
                    if let Some(saved_val) = saved_map.get(auth_name) {
                        if !saved_val.is_empty() && saved_val != "demo_session_token" {
                            deduped.insert(auth_name.to_string(), (saved_val.clone(), true));
                        }
                    }
                }
            }
        }

        let mut pairs = Vec::new();
        for name in allowed {
            if let Some((value, _)) = deduped.get(name) {
                pairs.push(format!("{name}={value}"));
            }
        }

        let (mut user_agent, origin_ready, bootstrap_challenged) = {
            let rt = self.inner.lock().unwrap();
            (
                rt.bridge_ua.clone(),
                rt.origin_ready,
                rt.bootstrap_challenged,
            )
        };
        if user_agent.is_empty() {
            if let Ok(status_obj) = native_call("status", json!({}), 5).await {
                if let Some(ua) = status_obj
                    .get("bridgeUa")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    user_agent = ua.to_string();
                    self.inner.lock().unwrap().bridge_ua = user_agent.clone();
                }
            }
        }
        if user_agent.is_empty() {
            user_agent = persisted_ua;
        }

        Ok(AttachmentSessionSnapshot {
            cookie_header: pairs.join("; "),
            user_agent,
            is_logged_in,
            bootstrap_challenged,
            origin_ready,
        })
    }

    /// Fetches a same-origin `https://linux.do/...` attachment inside the authenticated bridge WebView.
    /// Uses the browser's exact TLS fingerprint, cookies, `cf_clearance`, and ECH proxy.
    /// If Discourse 302-redirects to a cross-origin CDN lacking CORS headers (e.g. `cdn3.ldstatic.com`)
    /// or the file exceeds `max_bytes`, returns `fallback_to_http = true` so the caller seamlessly
    /// switches to authenticated HTTP streaming + `/uploads/lookup-urls`.
    pub async fn fetch_site_attachment_via_webview(
        &self,
        url: &str,
        max_bytes: usize,
    ) -> Result<WebViewAttachmentFetchResult, String> {
        use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};

        #[cfg(target_os = "linux")]
        crate::linux_webview_bridge::ensure_host_cert_pinned_for_url(url).await;

        let cfg = json!({
            "url": url,
            "maxBytes": max_bytes
        });
        let script = format!(
            r#"(async () => {{
                const c = {cfg};
                if (location.origin !== 'https://linux.do') {{
                    return {{ fallbackToHttp: true, fallbackReason: 'origin_not_ready' }};
                }}
                const maxBytes = Number(c.maxBytes) || 10485760;
                let r;
                try {{
                    r = await fetch(c.url, {{
                        method: 'GET',
                        credentials: 'same-origin',
                        cache: 'no-store',
                        redirect: 'manual',
                        referrer: 'https://linux.do/',
                        referrerPolicy: 'strict-origin-when-cross-origin',
                        headers: {{ 'Accept': 'application/pdf,application/octet-stream,*/*;q=0.9' }},
                        signal: AbortSignal.timeout(45000)
                    }});
                }} catch (err) {{
                    return {{
                        fallbackToHttp: true,
                        fallbackReason: String((err && err.message) || err || 'fetch_failed')
                    }};
                }}
                const cf = r.headers.get('cf-mitigated') || '';
                const ct = r.headers.get('content-type') || '';
                if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) {{
                    return {{ fallbackToHttp: true, fallbackReason: 'validate_redirect_hops' }};
                }}
                const cd = r.headers.get('content-disposition') || '';
                const finalUrl = r.url || c.url;
                const ctLower = ct.toLowerCase();
                if (!r.ok || cf.toLowerCase() === 'challenge' || ctLower.includes('text/html') || ctLower.includes('application/xhtml')) {{
                    let snippet = '';
                    try {{
                        if (r.body && typeof r.body.getReader === 'function') {{
                            const errReader = r.body.getReader();
                            const dec = new TextDecoder('utf-8', {{ fatal: false }});
                            let readBytes = 0;
                            while (readBytes < 4096) {{
                                const step = await errReader.read();
                                if (step.done) break;
                                if (step.value && step.value.byteLength) {{
                                    const slice = step.value.subarray(0, 4096 - readBytes);
                                    snippet += dec.decode(slice, {{ stream: true }});
                                    readBytes += slice.byteLength;
                                }}
                            }}
                            try {{ await errReader.cancel(); }} catch (_) {{}}
                        }} else {{
                            const text = await r.text();
                            snippet = text.slice(0, 4096);
                        }}
                    }} catch (_) {{}}
                    return {{
                        status: r.status || 502,
                        contentType: ct,
                        contentDisposition: cd,
                        finalUrl,
                        cfMitigated: cf,
                        errorSnippet: snippet,
                        dataBase64: '',
                        fallbackToHttp: false,
                        fallbackReason: ''
                    }};
                }}
                const clRaw = r.headers.get('content-length');
                const clNum = clRaw ? Number(clRaw) : 0;
                if (Number.isFinite(clNum) && clNum > maxBytes) {{
                    try {{ await r.body?.cancel(); }} catch (_) {{}}
                    return {{
                        status: r.status,
                        contentType: ct,
                        contentDisposition: cd,
                        finalUrl,
                        cfMitigated: cf,
                        errorSnippet: '',
                        dataBase64: '',
                        fallbackToHttp: true,
                        fallbackReason: 'too_large_for_webview'
                    }};
                }}
                // Stream chunks with an immediate hard cap so chunked / missing Content-Length
                // responses can NEVER allocate unbounded RAM inside the WebView.
                const chunks = [];
                let totalLen = 0;
                if (r.body && typeof r.body.getReader === 'function') {{
                    const reader = r.body.getReader();
                    try {{
                        while (true) {{
                            const step = await reader.read();
                            if (step.done) break;
                            const val = step.value;
                            if (!val || !val.byteLength) continue;
                            totalLen += val.byteLength;
                            if (totalLen > maxBytes) {{
                                try {{ await reader.cancel(); }} catch (_) {{}}
                                return {{
                                    status: r.status,
                                    contentType: ct,
                                    contentDisposition: cd,
                                    finalUrl,
                                    cfMitigated: cf,
                                    errorSnippet: '',
                                    dataBase64: '',
                                    fallbackToHttp: true,
                                    fallbackReason: 'too_large_for_webview'
                                }};
                            }}
                            chunks.push(val);
                        }}
                    }} catch (streamErr) {{
                        try {{ await reader.cancel(); }} catch (_) {{}}
                        return {{
                            fallbackToHttp: true,
                            fallbackReason: String((streamErr && streamErr.message) || streamErr || 'stream_read_failed')
                        }};
                    }}
                }} else {{
                    const buf = await r.arrayBuffer();
                    const arr = new Uint8Array(buf);
                    if (arr.length > maxBytes) {{
                        return {{
                            status: r.status,
                            contentType: ct,
                            contentDisposition: cd,
                            finalUrl,
                            cfMitigated: cf,
                            errorSnippet: '',
                            dataBase64: '',
                            fallbackToHttp: true,
                            fallbackReason: 'too_large_for_webview'
                        }};
                    }}
                    totalLen = arr.length;
                    if (totalLen > 0) chunks.push(arr);
                }}
                const bytes = new Uint8Array(totalLen);
                let offset = 0;
                for (const part of chunks) {{
                    bytes.set(part, offset);
                    offset += part.byteLength;
                }}
                const chunk = 0x8000;
                const parts = [];
                for (let i = 0; i < bytes.length; i += chunk) {{
                    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
                }}
                return {{
                    status: r.status,
                    contentType: ct,
                    contentDisposition: cd,
                    finalUrl,
                    cfMitigated: cf,
                    errorSnippet: '',
                    dataBase64: btoa(parts.join('')),
                    fallbackToHttp: false,
                    fallbackReason: ''
                }};
            }})()"#
        );

        let res = {
            let _nav = self.nav_lock.read().await;
            native_call("evaluate", json!({ "script": script }), 50).await?
        };
        let fallback_to_http = res
            .get("fallbackToHttp")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let fallback_reason = res
            .get("fallbackReason")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let status = res.get("status").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
        let content_type = res
            .get("contentType")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let content_disposition = res
            .get("contentDisposition")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let final_url = res
            .get("finalUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(url)
            .to_string();
        let cf_mitigated = res
            .get("cfMitigated")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let data_base64 = res
            .get("dataBase64")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let error_snippet = res
            .get("errorSnippet")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let bytes = if !data_base64.is_empty() {
            BASE64_STD
                .decode(data_base64)
                .map_err(|e| format!("附件数据解码失败: {e}"))?
        } else if !error_snippet.is_empty() {
            error_snippet.as_bytes().to_vec()
        } else {
            Vec::new()
        };

        Ok(WebViewAttachmentFetchResult {
            status,
            content_type,
            content_disposition,
            final_url,
            cf_mitigated,
            bytes,
            fallback_to_http,
            fallback_reason,
        })
    }

    /// Resolves a Discourse `upload://<short_key>` via the authenticated bridge `POST /uploads/lookup-urls`
    /// so cross-origin CDN attachments (e.g. `cdn3.ldstatic.com`) can be fetched directly when `/uploads/short-url/`
    /// 302-redirects across origins or triggers a Cloudflare non-browser TLS check.
    pub async fn resolve_upload_short_url(
        &self,
        app: &AppHandle,
        short_url_key: &str,
    ) -> Option<url::Url> {
        let key = short_url_key.trim();
        if key.is_empty() {
            return None;
        }
        let upload_uri = if key.starts_with("upload://") {
            key.to_string()
        } else {
            format!("upload://{key}")
        };
        let mut form = HashMap::new();
        form.insert("short_urls[0]".to_string(), upload_uri.clone());
        let mut headers = HashMap::new();
        headers.insert("Discourse-Background".to_string(), "true".to_string());
        let resp = self
            .request(
                app,
                "https://linux.do/uploads/lookup-urls",
                "POST",
                Some(form),
                Some(headers),
            )
            .await
            .ok()?;
        if !(200..300).contains(&resp.status) || resp.is_challenge || resp.is_unauthenticated {
            return None;
        }
        let parsed: Value = serde_json::from_str(&resp.body).ok()?;
        attachment_lookup_target(&parsed, &upload_uri)
    }
}

fn attachment_lookup_target(parsed: &Value, upload_uri: &str) -> Option<url::Url> {
    let items = parsed.as_array().or_else(|| parsed.get("uploads")?.as_array())?;
    let item = items.iter().find(|item| match item.get("short_url") {
        Some(key) => key.as_str().map(str::trim) == Some(upload_uri),
        None => items.len() == 1,
    })?;
    let target = item.get("url")?.as_str()?.trim();
    if !target.starts_with("https://") && !target.starts_with('/') {
        return None;
    }
    let target = url::Url::parse("https://linux.do/").ok()?.join(target).ok()?;
    let url = crate::validate_site_attachment_url(target.as_str()).ok()?;
    if url.path().to_ascii_lowercase().starts_with("/uploads/short-url/") {
        return None;
    }
    Some(url)
}

#[derive(Debug, Clone)]
pub struct AttachmentSessionSnapshot {
    pub cookie_header: String,
    pub user_agent: String,
    pub is_logged_in: bool,
    pub bootstrap_challenged: bool,
    pub origin_ready: bool,
}

#[derive(Debug, Clone)]
pub struct WebViewAttachmentFetchResult {
    pub status: u16,
    pub content_type: String,
    pub content_disposition: String,
    pub final_url: String,
    pub cf_mitigated: String,
    pub bytes: Vec<u8>,
    pub fallback_to_http: bool,
    pub fallback_reason: String,
}

/// Aligns with Android `SilentVerifyPolicy.shouldAllowProactivePrewarm`:
/// Unauthenticated guest/Welcome sessions must never auto-escalate background cold-start or
/// near-expiry prewarms into interactive security modals.
pub(crate) fn should_allow_proactive_prewarm(has_authenticated_user: bool) -> bool {
    has_authenticated_user
}

pub(crate) fn resolve_proactive_cf_presentation(
    reason: &str,
    has_authenticated_user: bool,
    main_window_visible: bool,
    composer_open: bool,
) -> VerifyPresentation {
    if matches!(reason, "cold_start" | "near_expiry") && !should_allow_proactive_prewarm(has_authenticated_user) {
        return VerifyPresentation::Silent;
    }
    if main_window_visible && !composer_open {
        VerifyPresentation::Proactive
    } else {
        VerifyPresentation::Silent
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "windows")]
    #[tokio::test]
    #[ignore = "Run only in the disposable Windows proxy lab"]
    async fn windows_loopback_webview_retry_rechecks_a_removed_proxy_before_navigation() {
        use crate::ech_desktop::{build_system_route_for_env, detect_net_env};
        let mut initial = PersistedState::default();
        initial.preferences.ech_routing_mode = "system_default".to_string();
        let engine = BridgeEngine::new(initial);
        {
            // Failed bootstrap, then the user disabled the proxy before the watcher tick.
            let mut rt = engine.inner.lock().unwrap();
            rt.initialized = true;
            rt.last_seeded_token.clear();
        }
        let current = detect_net_env();
        let mut stale = current.clone();
        stale.sys_proxy = true;
        stale.http_proxy = Some("127.0.0.1:10808".parse().unwrap());
        stale.upstream_proxy = None;
        stale.pac_url = None;
        let (cert, key) = lindo_ech::ca::generate_root_ca_pem().unwrap();
        let old = build_system_route_for_env(&stale);
        let expected = build_system_route_for_env(&current);
        assert_ne!(old, expected);
        lindo_ech::start_gateway_with_mode(&cert, &key, 0, false, old).unwrap();
        // No AppHandle here. Exercise the real production path up to the WebView boundary.
        let err = engine.ensure_ready(false).await.unwrap_err();
        assert!(err.contains("AppHandle"), "{err}");
        let selected = lindo_ech::current_gateway_route_mode();
        lindo_ech::stop_gateway();
        assert_eq!(selected, Some(expected), "manual retry retained the previous proxy");
    }

    #[test]
    fn diagnostic_chat_sender_guard_rejects_logout_switch_and_stale_generation() {
        let bound = ExpectedSession { username: "alice".into(), generation: 15 };
        let mut state = PersistedState::default();
        assert!(bound.check(&state, 15).is_err());
        state.current_user = Some(serde_json::from_value(json!({
            "userId": 8, "username": "alice", "displayName": "Alice", "avatarTemplate": ""
        })).unwrap());
        assert!(bound.check(&state, 15).is_ok());
        assert!(bound.check(&state, 16).is_err());
        state.account_change_pending = true;
        assert!(bound.check(&state, 15).is_err());
        state.account_change_pending = false;
        state.current_user.as_mut().unwrap().username = "other".into();
        assert!(bound.check(&state, 15).is_err());
    }

    #[test]
    fn proxy_retry_keeps_server_and_challenge_limits_and_does_not_open_verification() {
        let engine = BridgeEngine::new(PersistedState::default());
        let now = Instant::now();
        let mut rt = engine.inner.lock().unwrap();
        rt.extend_rate_limit(now, Duration::from_secs(60));
        rt.fg_challenge_until = Some(now + Duration::from_secs(90));
        rt.fg_challenge_operation = Some(8);
        drop(rt);
        engine.reset_network_route_state(true);
        let rt = engine.inner.lock().unwrap();
        assert!(rt.request_backoff_for_dispatch(now, Some(8), true).is_some());
        let after_server_wait = now + Duration::from_secs(61);
        assert!(rt.request_backoff_for_dispatch(after_server_wait, None, false).is_some());
        assert!(rt.request_backoff_for_dispatch(after_server_wait, Some(9), false).is_some());
        assert!(!rt.verifying && !rt.cf_attention_notified);
    }

    #[tokio::test]
    async fn startup_failure_is_available_to_late_automatic_callers_and_manual_retry_starts_a_new_flight() {
        let flights = super::BootstrapFlights::default();
        let key = (4, 9);
        let now = Instant::now();
        let cold = flights.join(key, false, now);
        cold.result.get_or_init(|| async { super::BootstrapResult {
            finished_at: now,
            result: Err("HTTP 503".into()),
        }}).await;
        let automatic = flights.join(key, false, now + Duration::from_secs(1));
        assert!(Arc::ptr_eq(&cold, &automatic));
        let manual = flights.join(key, true, now + Duration::from_secs(1));
        assert!(!Arc::ptr_eq(&cold, &manual));
        assert!(manual.result.get().is_none());
    }

    #[tokio::test]
    async fn bootstrap_failure_is_shared_only_with_callers_of_that_flight() {
        let flights = super::BootstrapFlights::default();
        let key = (2, 7);
        let now = Instant::now();
        let leader = flights.join(key, false, now);
        let waiter = flights.join(key, false, now);
        let other_network = flights.join((2, 8), false, now);
        assert!(super::Arc::ptr_eq(&leader, &waiter));
        assert!(!super::Arc::ptr_eq(&leader, &other_network));
        leader.result.get_or_init(|| async { super::BootstrapResult {
            finished_at: now,
            result: Err("TLS failure".into()),
        }}).await;
        assert_eq!(waiter.result.get().and_then(|round| round.result.as_ref().err()).map(String::as_str), Some("TLS failure"));

        let next = super::BootstrapFlights::default();
        let round = next.join(key, false, now);
        round.result.get_or_init(|| async { super::BootstrapResult {
            finished_at: now,
            result: Err("first round".into()),
        }}).await;
        drop(round);
        assert!(next.join(key, false, now + super::BOOTSTRAP_FAILURE_COALESCE).result.get().is_none());

        // Background polls coalesce failed bootstrap navigations for 45s on the same route key
        // (preventing offline VPN/TUN windows from firing main-frame WKWebView navigations every 30s),
        // while a foreground read after 4s or a route-key change starts a fresh attempt immediately.
        let bg_flights = super::BootstrapFlights::default();
        let bg_round = bg_flights.join_with_lane(key, false, true, now);
        bg_round.result.get_or_init(|| async { super::BootstrapResult {
            finished_at: now,
            result: Err("offline -1009".into()),
        }}).await;
        assert!(super::Arc::ptr_eq(
            &bg_round,
            &bg_flights.join_with_lane(key, false, true, now + Duration::from_secs(30))
        ));
        assert!(bg_flights.join_with_lane(key, false, false, now + Duration::from_secs(5)).result.get().is_none());
        assert!(bg_flights.join_with_lane((2, 9), false, true, now + Duration::from_secs(1)).result.get().is_none());
    }

    #[test]
    fn windows_unknown_failure_is_distinct_from_idle_and_from_a_real_response() {
        assert!(super::windows_navigation_notice(-1, None).is_empty());
        for code in [0, 9] {
            let message = super::windows_navigation_notice(code, Some("closed_before_reply"));
            assert!(message.contains("系统代理"));
            assert!(super::bootstrap_navigation_error(&json!({
                "mainFrameStatus":0, "error":message,
            })).is_some());
        }
        let idle = super::windows_navigation_notice(-1, Some("established"));
        for code in [200, 403, 429] {
            assert!(super::bootstrap_navigation_error(&json!({
                "mainFrameStatus":code, "error":idle,
            })).is_none());
        }
    }

    #[test]
    fn windows_abort_is_not_a_challenge_or_an_authorization_response() {
        assert!(super::windows_navigation_notice(9, Some("closed_before_reply")).contains("系统代理"));
        assert!(!super::windows_navigation_notice(9, None).contains("系统代理"));
        assert_eq!(super::windows_navigation_notice(7, Some("established")), "WebView2 导航失败 (7)");
        for code in [403, 429] {
            assert!(super::bootstrap_navigation_error(&json!({
                "mainFrameStatus":code, "mainFrameChallenge":true, "error":""
            })).is_none());
        }
    }

    #[test]
    fn bootstrap_reports_current_navigation_failure_but_does_not_mistake_an_http_status_for_tls_failure() {
        assert_eq!(super::bootstrap_navigation_error(&json!({"error":"TLS rejected"})), Some("TLS rejected"));
        assert_eq!(super::bootstrap_navigation_error(&json!({"mainFrameStatus":503,"error":""})), None);
        assert_eq!(super::bootstrap_navigation_error(&json!({"mainFrameStatus":403,"interactiveRequired":true})), None);
    }

    #[test]
    fn only_the_fallback_main_document_404_can_end_an_unchallenged_verification() {
        let fallback = json!({"origin404":true,"mainFrameStatus":404,"mainFrameChallenge":false});
        assert!(BridgeEngine::is_unchallenged_fallback_404(&fallback, false));
        assert!(!BridgeEngine::is_unchallenged_fallback_404(&fallback, true));
        assert!(!BridgeEngine::is_unchallenged_fallback_404(&json!({"mainFrameStatus":404}), false));
        assert!(!BridgeEngine::is_unchallenged_fallback_404(
            &json!({"origin404":true,"mainFrameStatus":404,"mainFrameChallenge":true}), false));
    }

    #[test]
    fn completed_forum_document_can_be_the_first_or_final_window_observation() {
        for closed in [false, true] {
            assert_eq!(BridgeEngine::verification_result(&json!({"forum": true}), closed), Some(true));
        }
        for page in [Value::Null, json!({}), json!({"challenge": true}), json!({"forum":false})] {
            assert_eq!(BridgeEngine::verification_result(&page, false), None);
            assert_eq!(BridgeEngine::verification_result(&page, true), Some(false));
        }
    }

    #[test]
    fn restoring_a_saved_account_leaves_runtime_and_live_forum_cookies_in_the_browser() {
        let saved = BridgeEngine::parse_cookie_map("_t=account; _forum_session=old; _rt=stale");
        let token = json!({ "name": "_t", "value": "account" });
        let forum = json!({ "name": "_forum_session", "value": "old" });
        assert_eq!(BridgeEngine::account_cookies_to_restore(&saved, true), vec![token.clone()]);
        assert_eq!(BridgeEngine::account_cookies_to_restore(&saved, false), vec![token, forum]);
        let runtime_only = BridgeEngine::parse_cookie_map("_rt=stale");
        assert!(BridgeEngine::account_cookies_to_restore(&runtime_only, false).is_empty());
    }

    #[tokio::test]
    async fn app_upgrade_and_first_migration_preserve_live_clearance_and_login() {
        for (version, ua) in [("", ""), ("", "ua"), ("1.1.64", "ua"), ("1.1.65|preview", "ua")] {
            let engine = BridgeEngine::new(PersistedState {
                last_clearance_version: version.into(),
                last_bridge_ua: ua.into(),
                raw_cookies: "_t=account; _forum_session=keep; cf_clearance=old_snapshot".into(),
                ..Default::default()
            });
            engine.cf_authority.lock().unwrap().confirm_healthy("browser", now_epoch_ms());
            engine.refresh_clearance_once(async { "ua".into() },
                || async { panic!("an app build alone must not delete browser cookies") },
                |state| {
                    assert_eq!(state.raw_cookies, "_t=account; _forum_session=keep");
                    assert_eq!(state.last_clearance_version, crate::network_memory::build_id());
                }).await;
            assert_eq!(engine.cf_authority.lock().unwrap().incumbent.as_deref(), Some("browser"));
            assert_eq!(engine.state.lock().unwrap().last_bridge_ua, "ua");
        }
    }

    #[tokio::test]
    async fn ua_change_waits_for_one_clearance_sweep_and_keeps_new_tickets_on_restart() {
        let engine = BridgeEngine::new(PersistedState {
            last_bridge_ua: "old ua".into(), ..Default::default()
        });
        let calls = AtomicUsize::new(0);
        let run = || engine.refresh_clearance_once(async { "ua".into() }, || async {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::task::yield_now().await;
            Ok(json!({"cookies": [
                {"name": "_t", "domain": "linux.do"},
                {"name": "__cf_bm", "domain": ".linux.do"},
                {"name": "cf_clearance", "domain": "connect.linux.do"}
            ]}))
        }, |state| assert_eq!(state.last_clearance_version, crate::network_memory::build_id()));
        tokio::join!(run(), run());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let restarted = BridgeEngine::new(engine.state.lock().unwrap().clone());
        restarted.refresh_clearance_once(async { "ua".into() }, || async { panic!("same version must keep live clearance") },
            |_| panic!("no update expected")).await;
    }

    #[tokio::test]
    async fn changed_ua_resets_incumbent_and_retries_before_committing_both_markers() {
        let engine = BridgeEngine::new(PersistedState {
            last_clearance_version: crate::network_memory::build_id(),
            last_bridge_ua: "old".into(), ..Default::default()
        });
        engine.cf_authority.lock().unwrap().confirm_healthy("old_ticket", now_epoch_ms());
        engine.state.lock().unwrap().raw_cookies = "_t=keep; cf_clearance=old_ticket; _forum_session=keep".into();
        let calls = AtomicUsize::new(0);
        engine.refresh_clearance_once(async { "new".into() }, || async {
            assert!(!engine.cf_authority.lock().unwrap().has_healthy_incumbent());
            assert_eq!(engine.state.lock().unwrap().last_bridge_ua, "old");
            if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                return Err("WebView starting".into());
            }
            Ok(json!({"cookies": []}))
        }, |state| {
            assert_eq!(state.raw_cookies, "_t=keep; _forum_session=keep");
            assert_eq!(state.last_bridge_ua, "new");
        }).await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(engine.state.lock().unwrap().last_bridge_ua, "new");
    }

    #[tokio::test]
    async fn unknown_ua_does_not_drop_tickets_or_overwrite_a_known_ua() {
        for (previous, observed, expected) in [("old", "", "old"), ("", "new", "new")] {
            let engine = BridgeEngine::new(PersistedState {
                last_clearance_version: crate::network_memory::build_id(),
                last_bridge_ua: previous.into(), ..Default::default()
            });
            engine.refresh_clearance_once(async { observed.into() },
                || async { panic!("no known UA change") }, |_| {}).await;
            assert_eq!(engine.state.lock().unwrap().last_bridge_ua, expected);
        }
    }

    #[tokio::test]
    async fn failed_or_incomplete_clearance_sweep_retries_only_after_restart() {
        for result in [
            Err("unavailable".to_string()),
            Ok(json!({})),
            Ok(json!({"cookies": [{"name":"cf_clearance", "domain":".linux.do"}]})),
            Ok(json!({"cookies": [{"name":"cf_clearance", "domain":"linux.do"}]})),
        ] {
            let engine = BridgeEngine::new(PersistedState {
                last_clearance_version: "previous".into(), last_bridge_ua: "previous ua".into(), ..Default::default()
            });
            engine.refresh_clearance_once(async { "ua".into() }, || async { result.clone() }, |_| panic!("incomplete")).await;
            engine.refresh_clearance_once(async { "ua".into() }, || async { panic!("must not sweep during login") }, |_| {}).await;
            let state = engine.state.lock().unwrap().clone();
            assert_eq!(state.last_clearance_version, "previous");
            assert_eq!(state.last_bridge_ua, "previous ua");
            let restarted = BridgeEngine::new(state);
            restarted.refresh_clearance_once(async { "ua".into() }, || async { Ok(json!({"cookies": []})) }, |_| {}).await;
            assert_eq!(restarted.state.lock().unwrap().last_clearance_version, crate::network_memory::build_id());
        }
    }

    #[test]
    fn server_wait_uses_only_durations_from_a_429_response() {
        let now = 1_700_000_000;
        assert_eq!(server_wait_ms(&json!({"status":429,"retryAfter":"60","challenge":"challenge"}), now), Some(60_000));
        assert_eq!(server_wait_ms(&json!({"status":429,"body":r#"{"extras":{"wait_seconds":13}}"#}), now), Some(13_000));
        assert_eq!(server_wait_ms(&json!({"status":429,"retryAfter":"invalid"}), now), None);
        assert_eq!(server_wait_ms(&json!({"status":429,"body":"<html>Please wait 5 seconds</html>"}), now), None);
        assert_eq!(server_wait_ms(&json!({"status":403,"retryAfter":"60"}), now), None);
    }
    #[test]
    fn otp_preflight_only_opens_a_window_for_an_explicit_site_challenge() {
        use super::login_preflight_needs_verification as needs_window;
        assert_eq!(needs_window(200, false), Ok(false));
        assert_eq!(needs_window(403, true), Ok(true));
        assert!(needs_window(429, true).is_err());
        for status in [0, 403, 429, 503] {
            assert!(needs_window(status, false).is_err());
        }
    }
    use super::*;

    #[tokio::test]
    async fn cdn_attachment_does_not_bootstrap_or_inherit_the_forum_challenge() {
        let engine = BridgeEngine::new(PersistedState {
            raw_cookies: "_t=fixture".into(),
            last_bridge_ua: "test-browser".into(),
            ..Default::default()
        });
        engine.inner.lock().unwrap().bootstrap_challenged = true;
        let url = url::Url::parse("https://linuxdo-uploads.s3.ldstatic.com/original/4X/report.txt").unwrap();
        let snapshot = engine.attachment_session_snapshot(&url).await.unwrap();
        assert_eq!(snapshot.user_agent, "test-browser");
        assert!(snapshot.cookie_header.is_empty());
        assert!(!snapshot.bootstrap_challenged && !snapshot.origin_ready);
        let rt = engine.inner.lock().unwrap();
        assert!(rt.bootstrap_challenged && !rt.initialized);
    }

    #[test]
    fn attachment_lookup_matches_key_and_only_accepts_trusted_uploads() {
        let key = "upload://abc.zip";
        let response = json!({"uploads": [
            {"short_url": "upload://wrong.zip", "url": "/uploads/default/wrong.zip"},
            {"short_url": key, "url": "//cdn3.ldstatic.com/original/abc.zip?sig=fixture"}
        ]});
        let target = attachment_lookup_target(&response, key).unwrap();
        assert_eq!(
            target.as_str(),
            "https://cdn3.ldstatic.com/original/abc.zip?sig=fixture"
        );
        assert!(attachment_lookup_target(&response, "upload://unrelated.zip").is_none());
        for candidate in [
            "https://example.org/original/abc.zip",
            "http://linux.do/uploads/abc.zip",
            "/uploads/short-url/abc.zip",
            "/session/current.json",
            "//127.0.0.1/original/abc.zip",
        ] {
            assert!(attachment_lookup_target(&json!([{"url": candidate}]), key).is_none());
        }
        assert!(attachment_lookup_target(&json!([{"url": "/uploads/default/abc.zip"}]), key).is_some());
    }

    #[tokio::test]
    async fn web_pass_dismisses_panel_before_connection_recovery() {
        use std::cell::Cell;

        let notified = Cell::new(false);
        let mut times = VerificationTimeline { round: 7, ..Default::default() };
        times.record_page_pass(true, async {
            assert!(notified.get(), "UI must already be in connection recovery");
            Ok(json!({}))
        }, |phase| {
            assert!(phase.web_passed_at_ms.is_some());
            assert!(phase.panel_closed_at_ms.is_none());
            notified.set(true);
        }).await;

        assert_eq!(times.round, 7);
        assert!(times.panel_closed_at_ms.unwrap() >= times.web_passed_at_ms.unwrap());
        assert!(times.connection_ready_at_ms.is_none());
        times.finish_recovery(OriginRecovery::Ready);
        let logged = serde_json::to_value(&times).unwrap();
        assert_eq!(logged["round"], 7);
        let passed = logged["webPassedAtMs"].as_u64().unwrap();
        let closed = logged["panelClosedAtMs"].as_u64().unwrap();
        let ready = logged["connectionReadyAtMs"].as_u64().unwrap();
        assert!(passed <= closed && closed <= ready);
    }

    #[tokio::test]
    async fn hidden_or_failed_panel_is_not_reported_as_successfully_closed() {
        let mut hidden = VerificationTimeline::default();
        hidden.record_page_pass(false, async { panic!("no visible panel") }, |_| {}).await;
        assert!(hidden.web_passed_at_ms.is_some());
        assert!(hidden.panel_closed_at_ms.is_none());

        let mut failed = VerificationTimeline::default();
        failed.record_page_pass(true, async { Err("window unavailable".into()) }, |_| {}).await;
        assert!(failed.web_passed_at_ms.is_some());
        assert!(failed.panel_closed_at_ms.is_none());
        for recovery in [OriginRecovery::Unavailable, OriginRecovery::Challenged] {
            failed.finish_recovery(recovery);
            assert!(failed.connection_ready_at_ms.is_none());
        }
    }

    #[test]
    fn forum_forms_encode_repeated_values_and_keep_named_fields() {
        let fields = HashMap::from([
            ("tags[10]".to_string(), "later".to_string()),
            ("tags[2]".to_string(), "earlier".to_string()),
            ("options[0]".to_string(), "first".to_string()),
            ("short_urls[1]".to_string(), "upload://second.png".to_string()),
            ("short_urls[0]".to_string(), "upload://first.jpeg".to_string()),
            ("timings[42]".to_string(), "1000".to_string()),
            ("post[raw]".to_string(), "body".to_string()),
        ]);
        assert_eq!(discourse_form_entries(&fields), [
            ("options[]".into(), "first"),
            ("post[raw]".into(), "body"),
            ("short_urls[]".into(), "upload://first.jpeg"),
            ("short_urls[]".into(), "upload://second.png"),
            ("tags[]".into(), "earlier"),
            ("tags[]".into(), "later"),
            ("timings[42]".into(), "1000"),
        ]);
    }

    #[test]
    fn cf_authority_cold_seed_respects_browser_presence_and_ttl() {
        let now = 1_700_000_000_000u64;
        let auth = CfClearanceAuthority::from_persisted(
            "_t=tok; cf_clearance=recent_cf",
            now - 3600_000,
            now,
        );
        // Never overwrite live browser cf_clearance
        assert!(!auth.should_seed_cold_start("recent_cf", now - 3600_000, true, now));
        // Seed recent unchallenged cf_clearance when browser has none
        assert!(auth.should_seed_cold_start("recent_cf", now - 3600_000, false, now));
        // Never seed ancient (> 12h) cf_clearance
        assert!(!auth.should_seed_cold_start(
            "recent_cf",
            now - (13 * 3600 * 1000),
            false,
            now
        ));
    }

    #[test]
    fn identity_endpoint_offers_login_only_on_explicit_guest_responses() {
        let hint = |status, mime, body, redirected, challenge| BridgeEngine::session_login_hint(
            &json!({ "status": status, "contentType": mime, "body": body, "redirected": redirected,
                "challenge": challenge }), "reader");
        assert_eq!(hint(404, "text/plain; charset=utf-8", "", false, ""), Some(true));
        assert_eq!(hint(200, "application/json", r#"{"current_user":null}"#, false, ""), Some(true));
        assert_eq!(hint(200, "application/json", r#"{"current_user":{"username":"Reader"}}"#, false, ""), Some(false));
        for (status, mime, body, redirected, challenge) in [
            (404, "text/html", "", false, ""),
            (404, "text/plain", "not found", false, ""),
            (404, "text/plain", "", true, ""),
            (404, "text/plain", "", false, "challenge"),
            (429, "text/html", "Just a moment...", false, "challenge"),
            (429, "application/json", "{}", false, ""),
            (403, "application/json", r#"{"error_type":"invalid_access"}"#, false, ""),
            (200, "application/json", "{}", false, ""),
            (200, "application/json", r#"{"current_user":{"username":"other"}}"#, false, ""),
        ] {
            assert_eq!(hint(status, mime, body, redirected, challenge), None);
        }
    }

    #[test]
    fn issue9_login_carries_its_own_unread_badge_without_another_request() {
        assert_eq!(BridgeEngine::login_unread(&json!({
            "unread_notifications": 2, "unread_high_priority_notifications": 3,
            "all_unread_notifications_count": 4, "unread_private_messages": 1
        })), 5);
        assert_eq!(BridgeEngine::login_unread(&json!({"unread_private_messages": 6})), 6);
        assert_eq!(BridgeEngine::login_unread(&json!({})), 0);
    }

    #[test]
    fn issue9_quick_navigation_does_not_flash_a_panel() {
        use std::time::Duration;
        assert!(BridgeEngine::present_site_window(true, false, Duration::ZERO));
        assert!(BridgeEngine::present_site_window(false, true, Duration::ZERO));
        assert!(!BridgeEngine::present_site_window(false, false, Duration::from_millis(500)));
        assert!(BridgeEngine::present_site_window(false, false, Duration::from_millis(1200)));
    }

    #[test]
    fn issue9_home_proof_does_not_survive_restoration_rotation_or_expiry() {
        let mut state = PersistedState::default();
        state.current_user = BridgeEngine::user_from_json(&json!({"id":1,"username":"fixture"}));
        state.raw_cookies = "_t=first".into();
        let engine = BridgeEngine::new(state);
        let now = std::time::Instant::now();
        assert_eq!(engine.recent_browser_login_ms(now), 0);
        engine.note_browser_login(now);
        assert_eq!(engine.recent_browser_login_ms(now), 8000);
        assert_eq!(engine.recent_browser_login_ms(now + std::time::Duration::from_secs(9)), 0);
        engine.state.lock().unwrap().raw_cookies = "_t=second".into();
        assert_eq!(engine.recent_browser_login_ms(now), 0);
        engine.note_browser_login(now);
        engine.session_generation.fetch_add(1, Ordering::SeqCst);
        assert_eq!(engine.recent_browser_login_ms(now), 0);
    }

    #[tokio::test]
    async fn issue9_background_auth_burst_shares_checks_but_not_rotated_credentials() {
        let mut state = PersistedState::default();
        state.current_user = BridgeEngine::user_from_json(&json!({"id":1,"username":"fixture"}));
        state.raw_cookies = "_t=first".into();
        let engine = BridgeEngine::new(state);
        let calls = AtomicUsize::new(0);
        let check = || async {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::task::yield_now().await;
            false
        };
        let (a,b) = tokio::join!(
            engine.shared_session_recovery(1, 1, true, check()),
            engine.shared_session_recovery(1, 1, true, check()),
        );
        assert!(!a && !b);
        assert!(!engine.shared_session_recovery(1, 1, true, check()).await);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        engine.state.lock().unwrap().raw_cookies = "_t=second".into();
        assert!(!engine.shared_session_recovery(1, 1, true, check()).await);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(!engine.shared_session_recovery(1, 1, false, check()).await);
        assert_eq!(calls.load(Ordering::SeqCst), 3, "fresh foreground signals must still be checked");
        engine.next_nav_nonce();
        assert!(!engine.shared_session_recovery(1, 1, true, check()).await);
        assert!(!engine.shared_session_recovery(1, 2, true, check()).await);
        engine.session_generation.fetch_add(1, Ordering::SeqCst);
        assert!(!engine.shared_session_recovery(1, 2, true, check()).await);
        assert!(!engine.shared_session_recovery(2, 2, true, check()).await);
        assert_eq!(calls.load(Ordering::SeqCst), 5);
        assert!(!engine.shared_session_recovery(2, 2, false, async {
            engine.state.lock().unwrap().raw_cookies = "_t=third".into();
            true
        }).await, "do not replay on evidence from the previous credential");
    }

    #[test]
    fn issue9_passive_confirmation_throttle_is_scoped_to_the_credential() {
        let engine = BridgeEngine::new(PersistedState::default());
        let mut rt = engine.inner.lock().unwrap();
        let now = Instant::now();
        assert!(rt.begin_expiry_check([1; 32], now));
        assert!(!rt.begin_expiry_check([1; 32], now + Duration::from_secs(2)));
        assert!(rt.begin_expiry_check([2; 32], now + Duration::from_secs(2)));
        assert!(rt.begin_expiry_check([2; 32], now + Duration::from_secs(27)));
        rt.verifying = true;
        assert!(!rt.begin_expiry_check([3; 32], now + Duration::from_secs(28)));
    }

    #[test]
    fn issue9_visit_tracking_does_not_change_the_challenge_owner() {
        let key = |generation, url| BridgeEngine::challenge_read_key(generation, "GET", url);
        let original = key(1, "https://linux.do/t/42.json");
        assert_eq!(original, key(1, "https://linux.do/t/42.json?track_visit=true"));
        assert_ne!(original, key(2, "https://linux.do/t/42.json"));
        assert_ne!(original, key(1, "https://linux.do/t/42.json?filter=summary"));
    }

    #[test]
    fn session_probe_429s_pause_drafts_without_claiming_verification_or_shortening_wait() {
        let engine = BridgeEngine::new(PersistedState::default());
        let now = Instant::now();
        let mut rt = engine.inner.lock().unwrap();
        assert!(BridgeRuntime::is_passive_poll(true, "POST", "https://linux.do/drafts.json"));
        assert!(!rt.note_probe_fault(&json!({"status":404,"sessionGuest":true}), now));
        assert!(rt.note_probe_fault(&json!({"fault":{"status":429,"stage":"home","challenge":"challenge"}}), now));
        assert!(rt.background_backoff(now).unwrap().is_challenge);
        assert!(!rt.cf_attention_notified);
        assert!(rt.request_backoff_for(now, None).is_none());
        rt.pause_background(now + Duration::from_secs(10));
        assert!(rt.background_backoff(now + Duration::from_secs(20)).is_some());
        assert!(rt.note_probe_fault(&json!({"fault":{"status":429,"retryAfter":"0","rateLimitReset":"75"}}), now));
        assert!(rt.background_backoff(now + Duration::from_secs(35)).is_some());
        assert!(rt.background_backoff(now + Duration::from_secs(76)).is_none());
        rt.uncertain_session = Some(([1; 32], now + Duration::from_secs(30)));
        assert!(rt.writes_paused(Some([1; 32]), now));
        assert!(!rt.writes_paused(Some([2; 32]), now));
        assert!(!rt.writes_paused(Some([1; 32]), now + Duration::from_secs(31)));
    }

    #[test]
    fn first_matching_explicit_retry_only_per_challenge() {
        let engine = BridgeEngine::new(PersistedState::default());
        let now = Instant::now();
        engine.record_operation_challenge(true, None, false, now, Some(17), false);
        let mut rt = engine.inner.lock().unwrap();
        assert!(!rt.claim_retry(now, Some(17), false));
        assert!(!rt.claim_retry(now, Some(18), true));
        assert!(rt.claim_retry(now, Some(17), true));
        assert!(!rt.claim_retry(now, Some(17), true));
        assert!(rt.claim_retry(now + Duration::from_secs(31), Some(17), true));
    }

    #[test]
    fn issue9_local_retry_preserves_only_the_original_challenged_read() {
        let engine = BridgeEngine::new(PersistedState::default());
        let now = Instant::now();
        engine.record_operation_challenge(true, None, false, now, Some(17), false);
        let mut rt = engine.inner.lock().unwrap();
        let local = rt.request_backoff_for(now, Some(17)).unwrap();
        assert!(rt.request_backoff_for_dispatch(now, Some(17), true).is_none());
        assert!(rt.request_backoff_for_dispatch(now, Some(18), true).is_some());
        assert!(rt.request_backoff_for_dispatch(now, None, true).is_some());
        assert!(local.is_challenge && local.diag.unwrap().is_challenge_429);
        assert!(!rt.request_backoff_for(now, Some(18)).unwrap().is_challenge);
        assert!(!rt.request_backoff_for(now, None).unwrap().is_challenge);
        assert!(rt.request_backoff_for(now + Duration::from_secs(30), Some(17)).is_none());
        rt.extend_rate_limit(now, Duration::from_secs(75));
        assert!(rt.request_backoff_for_dispatch(now, Some(17), true).is_some());
        assert!(!rt.request_backoff_for(now, Some(17)).unwrap().is_challenge);
    }

    #[test]
    fn passive_expiry_discards_observations_after_rotation_switch_or_site_window() {
        let mut state = PersistedState::default();
        state.current_user = BridgeEngine::user_from_json(&json!({"id":1,"username":"fixture"}));
        state.raw_cookies = "_t=first".into();
        let engine = BridgeEngine::new(state);
        let identity = engine.passive_identity(1, 1).unwrap();
        engine.state.lock().unwrap().raw_cookies = "_t=second".into();
        assert_ne!(engine.passive_identity(1, 1), Some(identity));
        engine.next_nav_nonce();
        assert!(engine.passive_identity(1, 1).is_none());
        engine.session_generation.fetch_add(1, Ordering::SeqCst);
        assert!(engine.passive_identity(1, 2).is_none());
        engine.state.lock().unwrap().account_change_pending = true;
        assert!(engine.passive_identity(2, 2).is_none());
    }

    #[test]
    fn explicit_verification_opens_the_topic_or_forum_home() {
        assert_eq!(BridgeEngine::verification_page(Some("https://linux.do/t/1895432.json?track_visit=true")), "https://linux.do/t/1895432");
        assert_eq!(BridgeEngine::verification_page(Some("https://linux.do/posts.json")), "https://linux.do/");
        assert_eq!(BridgeEngine::verification_page(None), "https://linux.do/");
    }

    #[test]
    fn later_rate_limit_survives_shorter_response_and_verification() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t = Instant::now();
        eng.inner.lock().unwrap().extend_rate_limit(t, Duration::from_secs(75));
        {
            let _guard = VerifyingFlagGuard::enter(&eng.inner, false);
            eng.inner.lock().unwrap().extend_rate_limit(t + Duration::from_secs(1), Duration::from_secs(3));
        }
        let rt = eng.inner.lock().unwrap();
        let response = rt.rate_limit_response(t + Duration::from_secs(5)).unwrap();
        assert_eq!(response.status, 429);
        assert_eq!(response.rate_limited_ms, Some(70_000));
        assert!(!response.is_challenge);
        assert!(rt.rate_limit_response(t + Duration::from_secs(75)).is_none());
    }

    #[test]
    fn healthy_foreground_read_after_429_clears_stale_rate_limit_without_racing_newer_429() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t = Instant::now();
        let epoch_before_429 = eng.inner.lock().unwrap().rate_limit_epoch;
        eng.inner
            .lock()
            .unwrap()
            .extend_rate_limit(t, Duration::from_secs(1822));
        let epoch_after_429 = eng.inner.lock().unwrap().rate_limit_epoch;

        // An in-flight read dispatched BEFORE the 429 must NOT clear the newer 429.
        eng.inner
            .lock()
            .unwrap()
            .clear_rate_limit_if_epoch(epoch_before_429);
        assert!(eng
            .inner
            .lock()
            .unwrap()
            .rate_limit_response(t + Duration::from_secs(5))
            .is_some());

        // A foreground read dispatched AFTER the 429 succeeding with 200 OK clears stale wait immediately.
        eng.inner
            .lock()
            .unwrap()
            .clear_rate_limit_if_epoch(epoch_after_429);
        assert!(eng
            .inner
            .lock()
            .unwrap()
            .rate_limit_response(t + Duration::from_secs(5))
            .is_none());
    }

    #[test]
    fn verifying_flag_guard_and_discourse_url_encoded_rsa_callback_roundtrip() {
        let eng = BridgeEngine::new(PersistedState::default());
        assert!(!eng.inner.lock().unwrap().verifying);
        {
            let _g = VerifyingFlagGuard::enter(&eng.inner, false);
            assert!(eng.inner.lock().unwrap().verifying);
        }
        assert!(!eng.inner.lock().unwrap().verifying);

        // Verify diagnostic runtime snapshot reports healthy initial policy state
        let snap = eng.diag_runtime_snapshot();
        assert_eq!(snap.session_generation, 1);
        assert_eq!(snap.verify_round, 0);
        assert_eq!(snap.verify_consecutive_failures, 0);
        assert!(!snap.verify_ineffective_breaker);
        assert!((snap.pacer_rate_per_sec - 2.0).abs() < 0.01);

        // Simulate Ruby Discourse CGI.escape(Base64.encode64(...)) with 60-col `%0A` line wraps and `+`/`/`/`=`
        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine;
        use rand::rngs::OsRng;
        use rsa::pkcs8::DecodePublicKey;
        use rsa::{Pkcs1v15Encrypt, RsaPublicKey};

        let (pub_pem, priv_b64) = crate::crypto_rsa::generate_rsa_keypair().unwrap();
        let pub_key = RsaPublicKey::from_public_key_pem(&pub_pem).unwrap();
        let raw_json = r#"{"nonce":"nonce_7788","one_time_password":"otp_token_991122"}"#;
        let cipher = pub_key
            .encrypt(&mut OsRng, Pkcs1v15Encrypt, raw_json.as_bytes())
            .unwrap();
        let wrapped_b64 = B64
            .encode(&cipher)
            .as_bytes()
            .chunks(60)
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        let cgi_escaped = wrapped_b64
            .replace('+', "%2B")
            .replace('/', "%2F")
            .replace('=', "%3D")
            .replace('\n', "%0A");
        let decoded = BridgeEngine::url_decode(&cgi_escaped);
        let plain = crate::crypto_rsa::decrypt_rsa_pkcs1v15(&priv_b64, &decoded).unwrap();
        assert_eq!(plain, raw_json);
    }

    #[test]
    fn cf_challenge_classifier_separates_cf_429_from_discourse_json_429() {
        // 1. CF managed challenge on 429 MUST be classified as CF challenge (never blind rate-limit loop)
        assert!(BridgeEngine::is_cf_challenge_response(
            429,
            "challenge",
            "text/html; charset=UTF-8",
            "<html><title>Just a moment...</title></html>"
        ));
        assert!(BridgeEngine::is_cf_challenge_response(
            429,
            "",
            "text/html; charset=UTF-8",
            "<!DOCTYPE html><html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={};</script></html>"
        ));
        // 2. Genuine Discourse JSON 429 (e.g., reaction toggle / reply cooldown) MUST NOT be classified as CF challenge
        assert!(!BridgeEngine::is_cf_challenge_response(
            429,
            "",
            "application/json; charset=utf-8",
            r#"{"errors":["您执行此操作的次数过多。请等待 29 秒后再试。"],"error_type":"rate_limit","extras":{"wait_seconds":29}}"#
        ));
        // 3. Genuine Discourse JSON 403 MUST NOT be classified as CF challenge, while CF 403 IS
        assert!(!BridgeEngine::is_cf_challenge_response(
            403,
            "",
            "application/json; charset=utf-8",
            r#"{"errors":["You need to be logged in"]}"#
        ));
        assert!(BridgeEngine::is_cf_challenge_response(
            403,
            "challenge",
            "text/html; charset=UTF-8",
            "<html><title>Just a moment...</title></html>"
        ));
    }

    #[test]
    fn auth_sensitive_404_and_unauth_classifiers_cover_pm_and_mark_read() {
        assert!(BridgeEngine::is_auth_sensitive_404_path(
            "https://linux.do/t/3209343.json?track_visit=true"
        ));
        assert!(BridgeEngine::is_auth_sensitive_404_path(
            "https://linux.do/session/current.json"
        ));
        assert!(BridgeEngine::is_auth_sensitive_404_path(
            "https://linux.do/topics/private-messages/jedilus.json"
        ));
        assert!(!BridgeEngine::is_auth_sensitive_404_path(
            "https://linux.do/latest.json?no_definitions=true"
        ));
        assert!(BridgeEngine::is_unauthenticated_response(
            403,
            r#"{"errors":["You need to be logged in to do that."],"error_type":"not_logged_in"}"#
        ));
        assert!(!BridgeEngine::is_unauthenticated_response(
            404,
            r#"{"errors":["The requested URL or resource could not be found."],"error_type":"not_found"}"#
        ));
    }

    #[test]
    fn qr_login_uri_codec_matches_mobile_v2_contract() {
        let now = 1_795_436_436_560u64;
        let uri = encode_qr_login_uri("api_key_abc123", "otp_xyz_789", "测试佬友_01", 0);
        assert!(is_qr_login_uri(&uri));
        let parsed = parse_qr_login_uri(&uri, now).expect("valid lindo qr-login URI");
        assert_eq!(parsed.version, 2);
        assert_eq!(parsed.api_key, "api_key_abc123");
        assert_eq!(parsed.otp, "otp_xyz_789");
        assert_eq!(parsed.username, "测试佬友_01");
        assert_eq!(parsed.expires_at_epoch_ms, 0);

        let future_uri = "lindo://qr-login?v=2&k=lk_001&o=lo_002&u=lindo_user&exp=1895436436560";
        assert!(is_qr_login_uri(future_uri));
        let future_parsed = parse_qr_login_uri(future_uri, now).expect("valid lindo URI");
        assert_eq!(future_parsed.api_key, "lk_001");
        assert_eq!(future_parsed.otp, "lo_002");
        assert_eq!(future_parsed.username, "lindo_user");
        assert_eq!(future_parsed.expires_at_epoch_ms, 1_895_436_436_560);

        let triple_slash = "lindo:///qr-login?v=2&k=k3&o=o3&u=alice&exp=0";
        assert!(is_qr_login_uri(triple_slash));
        assert_eq!(parse_qr_login_uri(triple_slash, now).unwrap().username, "alice");

        // Reject expired, unsupported version, missing fields, and unrelated URLs
        let expired = "lindo://qr-login?v=2&k=k1&o=o1&u=bob&exp=1700000000000";
        assert_eq!(
            parse_qr_login_uri(expired, now).unwrap_err(),
            "登录二维码已过期，请重新生成"
        );
        let bad_ver = "lindo://qr-login?v=3&k=k1&o=o1&u=bob&exp=0";
        assert_eq!(
            parse_qr_login_uri(bad_ver, now).unwrap_err(),
            "二维码版本不受支持，请升级客户端"
        );
        let missing_otp = "lindo://qr-login?v=2&k=k1&u=bob&exp=0";
        assert_eq!(
            parse_qr_login_uri(missing_otp, now).unwrap_err(),
            "无效的登录二维码"
        );
        assert!(!is_qr_login_uri("https://linux.do/latest"));
        assert_eq!(
            parse_qr_login_uri("https://linux.do/latest", now).unwrap_err(),
            "不是 Lindo 登录二维码"
        );

        let def_prefs = crate::legacy::UserPreferences::default();
        assert_eq!(def_prefs.theme_option, "WARM_ORANGE");
        assert!(def_prefs.compact_feed);
    }

    #[test]
    fn media_cache_clear_resets_entries_and_reports_freed_bytes() {
        let mut cache = MediaCacheState::default();
        cache.insert(
            "https://linux.do/uploads/a.png".to_string(),
            ForumMediaPayload {
                status: 200,
                content_type: "image/png".to_string(),
                data_base64: "AAAA".repeat(64),
            },
        );
        cache.insert(
            "https://linux.do/uploads/b.png".to_string(),
            ForumMediaPayload {
                status: 200,
                content_type: "image/png".to_string(),
                data_base64: "BBBB".repeat(32),
            },
        );
        assert_eq!(cache.entries.len(), 2);
        assert_eq!(cache.total_bytes, 256 + 128);

        let (entries, bytes) = cache.clear();
        assert_eq!(entries, 2);
        assert_eq!(bytes, 384);
        assert_eq!(cache.entries.len(), 0);
        assert!(cache.order.is_empty());
        assert_eq!(cache.total_bytes, 0);
    }

    #[test]
    fn guest_welcome_prewarm_guard_blocks_proactive_escalation_for_cold_start_and_near_expiry() {
        assert!(!should_allow_proactive_prewarm(false));
        assert!(should_allow_proactive_prewarm(true));

        // Unauthenticated Welcome screen: cold_start & near_expiry MUST stay Silent
        assert_eq!(
            resolve_proactive_cf_presentation("cold_start", false, true, false),
            VerifyPresentation::Silent
        );
        assert_eq!(
            resolve_proactive_cf_presentation("near_expiry", false, true, false),
            VerifyPresentation::Silent
        );

        // Authenticated user with visible window & closed composer: Proactive allowed
        assert_eq!(
            resolve_proactive_cf_presentation("cold_start", true, true, false),
            VerifyPresentation::Proactive
        );
        assert_eq!(
            resolve_proactive_cf_presentation("near_expiry", true, true, false),
            VerifyPresentation::Proactive
        );

        // Composer open or hidden window stays Silent even when authenticated
        assert_eq!(
            resolve_proactive_cf_presentation("cold_start", true, true, true),
            VerifyPresentation::Silent
        );
        assert_eq!(
            resolve_proactive_cf_presentation("cold_start", true, false, false),
            VerifyPresentation::Silent
        );

        // Non-prewarm explicit/foreground triggers still escalate normally
        assert_eq!(
            resolve_proactive_cf_presentation("route_changed", false, true, false),
            VerifyPresentation::Proactive
        );
    }

    #[test]
    fn committing_a_login_keeps_cookies_progress_and_drafts_with_their_owner() {
        let profile = |name: &str| BridgeEngine::user_from_json(&json!({"username":name,"id":7})).unwrap();
        let mut state = PersistedState::default();
        BridgeEngine::apply_authenticated_session(&mut state, profile("alice"), "_t=first".into());
        state.read_floors.insert("10".into(), 6);
        state.drafts.insert("reply".into(), serde_json::from_value(json!({
            "key":"reply", "action":"REPLY", "raw":"alice's draft"
        })).unwrap());

        state.account_change_pending = true;
        let interrupted: PersistedState = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
        assert!(interrupted.account_change_pending);
        assert_eq!(interrupted.raw_cookies, "_t=first");
        BridgeEngine::apply_authenticated_session(&mut state, profile("bob"), "_t=second".into());
        assert!(!state.account_change_pending);
        assert_eq!(state.raw_cookies, "_t=second");
        assert!(state.drafts.is_empty() && state.read_floors.is_empty());
        state.read_floors.insert("20".into(), 9);
        BridgeEngine::apply_authenticated_session(&mut state, profile("BOB"), "_t=rotated".into());
        assert_eq!(state.read_floors["20"], 9);
        apply_switch_saved_account_state(&mut state, "alice").unwrap();
        assert_eq!(state.raw_cookies, "_t=first");
        assert_eq!(state.drafts["reply"].raw, "alice's draft");
        assert_eq!(state.read_floors["10"], 6);
        apply_switch_saved_account_state(&mut state, "bob").unwrap();
        assert_eq!(state.raw_cookies, "_t=rotated");
        assert_eq!(state.read_floors["20"], 9);
    }

    #[test]
    fn login_requires_a_root_forum_session_cookie() {
        let cookie = |domain, path, name, value, host| json!({
            "domain":domain, "path":path, "name":name, "value":value, "hostOnly":host
        });
        let mut cookies = vec![
            cookie("connect.linux.do", "/", "_t", "other", true),
            cookie("linux.do", "/path", "_t", "scoped", true),
            cookie("linux.do", "/", "_forum_session", "forum", true),
        ];
        assert_eq!(BridgeEngine::forum_account_cookies(&json!({"cookies":cookies})), None);
        cookies.push(cookie("linux.do", "/", "_t", "active", true));
        cookies.push(cookie(".linux.do", "/", "_t", "domain", false));
        assert_eq!(BridgeEngine::forum_account_cookies(&json!({"cookies":cookies})).as_deref(),
            Some("_t=active; _forum_session=forum"));
    }

    #[test]
    fn extract_current_user_populates_admin_and_moderator_staff_flags() {
        let staff_json = r#"{
            "current_user": {
                "id": 7,
                "username": "mod_alice",
                "name": "Alice",
                "avatar_template": "/a.png",
                "trust_level": 4,
                "admin": true,
                "moderator": true
            }
        }"#;
        let staff = BridgeEngine::extract_current_user(staff_json).expect("staff profile");
        assert_eq!(staff.username, "mod_alice");
        assert!(staff.admin);
        assert!(staff.moderator);

        let regular_json = r#"{
            "current_user": {
                "id": 8,
                "username": "regular_bob",
                "name": "Bob",
                "avatar_template": "/b.png",
                "trust_level": 2
            }
        }"#;
        let regular = BridgeEngine::extract_current_user(regular_json).expect("regular profile");
        assert_eq!(regular.username, "regular_bob");
        assert!(!regular.admin);
        assert!(!regular.moderator);
    }

    #[test]
    fn fast_close_status_defense_in_depth_allows_early_200_and_blocks_cf_or_http_errors() {
        let forum_page = json!({ "forum": true });

        // Early forum pass succeeds during loading=true on Win/Linux (no mainFrameStatus) and macOS (0 or 2xx/3xx).
        for ok_status in [
            json!({ "loading": true }),
            json!({ "loading": true, "mainFrameStatus": 0, "mainFrameChallenge": false }),
            json!({ "loading": true, "mainFrameStatus": 200, "mainFrameChallenge": false, "originCommitted": true }),
            json!({ "loading": false, "mainFrameStatus": 304, "mainFrameChallenge": false }),
        ] {
            assert_eq!(
                BridgeEngine::verification_result_with_status(&forum_page, &ok_status, false),
                Some(true),
                "expected pass for status {ok_status}"
            );
        }

        // Defense-in-depth blocks false positives whenever main frame was challenged or returned HTTP >= 400.
        for blocked_status in [
            json!({ "loading": false, "mainFrameStatus": 403, "mainFrameChallenge": true }),
            json!({ "loading": false, "mainFrameStatus": 200, "mainFrameChallenge": true }),
            json!({ "loading": false, "mainFrameStatus": 404, "mainFrameChallenge": false }),
            json!({ "loading": false, "mainFrameStatus": 429, "mainFrameChallenge": true }),
            json!({ "loading": false, "mainFrameStatus": 503, "mainFrameChallenge": false }),
        ] {
            assert_eq!(
                BridgeEngine::verification_result_with_status(&forum_page, &blocked_status, false),
                None,
                "open window must not pass on blocked status {blocked_status}"
            );
            assert_eq!(
                BridgeEngine::verification_result_with_status(&forum_page, &blocked_status, true),
                Some(false),
                "closed window must return false on blocked status {blocked_status}"
            );
        }

        // Probe script checks Discourse markers without blocking on document.readyState === 'loading',
        // and classifies hidden/opacity-0/tiny Turnstile frames as passive so HTTP 200 forum documents never stall 300s.
        assert!(!DESKTOP_VERIFY_PAGE_PROBE_JS.contains("readyState"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("https://linux.do"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("data-preloaded"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("data-discourse-setup"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains(".cf-turnstile"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("challenges.cloudflare.com"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("isVisiblySized"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("forum_with_idle_widget"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("awaiting_forum"));
        assert!(DESKTOP_VERIFY_PAGE_PROBE_JS.contains("hasPreload"));
    }

    #[test]
    fn previous_forum_document_cannot_resolve_a_pending_navigation() {
        let previous = json!({"forum":true,"challenge":false});
        for loading in [true, false] {
            let pending = json!({"documentPending":true,"loading":loading,"mainFrameStatus":0});
            assert!(BridgeEngine::should_skip_verify_evaluate(&pending, false));
            assert!(BridgeEngine::should_skip_verify_evaluate(&pending, true));
            assert_eq!(BridgeEngine::verification_result_with_status(&previous, &pending, false), None);
            assert_eq!(BridgeEngine::verification_result_with_status(&previous, &pending, true), Some(false));
        }
        let committed = json!({"documentPending":false,"loading":true,"mainFrameStatus":200});
        assert!(!BridgeEngine::should_skip_verify_evaluate(&committed, false));
        assert_eq!(BridgeEngine::verification_result_with_status(&previous, &committed, false), Some(true));
    }

    #[test]
    fn adaptive_verify_poll_interval_and_finalize_script_cover_fast_close_path() {
        assert_eq!(
            BridgeEngine::verify_poll_interval(true, false, false),
            Duration::from_millis(100)
        );
        assert_eq!(
            BridgeEngine::verify_poll_interval(false, true, false),
            Duration::from_millis(100)
        );
        assert_eq!(
            BridgeEngine::verify_poll_interval(false, false, false),
            Duration::from_millis(200)
        );
        assert_eq!(
            BridgeEngine::verify_poll_interval(true, true, true),
            Duration::from_millis(200)
        );

        let script_stop =
            BridgeEngine::build_post_verify_finalize_script("win-123", "alice", true);
        assert!(script_stop.contains("__lindoUserWindow"));
        assert!(script_stop.contains("\"win-123\""));
        assert!(script_stop.contains("window.__lindoCsrf = domTok"));
        assert!(script_stop.contains("window.__lindoCsrfOwner = \"alice\""));
        assert!(script_stop.contains("window.MessageBus.stop()"));
        assert!(script_stop.contains("clearInterval"));
        assert!(script_stop.contains("window.stop()"));
        assert_eq!(MAX_MEDIA_BRIDGE_FETCH_BYTES, 12 * 1024 * 1024);

        let script_no_stop =
            BridgeEngine::build_post_verify_finalize_script("win-456", "__anon__", false);
        assert!(!script_no_stop.contains("window.stop()"));

        assert!(BridgeEngine::should_skip_verify_evaluate(
            &json!({ "mainFrameChallenge": true, "mainFrameStatus": 403 }),
            false
        ));
        assert!(BridgeEngine::should_skip_verify_evaluate(
            &json!({ "mainFrameChallenge": false, "mainFrameStatus": 429 }),
            false
        ));
        assert!(!BridgeEngine::should_skip_verify_evaluate(
            &json!({ "mainFrameChallenge": false, "mainFrameStatus": 200 }),
            false
        ));
        assert!(!BridgeEngine::should_skip_verify_evaluate(
            &json!({ "mainFrameChallenge": true, "mainFrameStatus": 403 }),
            true
        ));
        assert_eq!(
            BridgeEngine::verify_poll_interval_for_state(false, true, false, true),
            Duration::from_millis(650)
        );
        assert_eq!(
            BridgeEngine::verify_poll_interval_for_state(false, false, true, true),
            Duration::from_millis(650)
        );
        assert_eq!(
            BridgeEngine::verify_poll_interval_for_state(true, false, false, true),
            Duration::from_millis(100)
        );

        // Stall guidance distinguishes route changes, Turnstile tunnel failures, TUN/proxy split-routing, and EchDirect.
        let mut snap = crate::ech_desktop::EchDesktopSnapshot::default();
        assert!(BridgeEngine::site_window_stall_guidance(true, None, &snap).contains("网络发生变化"));
        assert!(BridgeEngine::site_window_stall_guidance(false, Some("closed_before_reply"), &snap).contains("challenges.cloudflare.com"));
        assert!(BridgeEngine::site_window_stall_guidance(false, Some("connect_timeout"), &snap).contains("连接失败"));
        snap.proxy_or_vpn_active = true;
        snap.tun_active = true;
        assert!(BridgeEngine::site_window_stall_guidance(false, Some("exchanged"), &snap).contains("系统代理或 TUN"));
        snap.proxy_or_vpn_active = false;
        snap.tun_active = false;
        snap.active = true;
        assert!(BridgeEngine::site_window_stall_guidance(false, None, &snap).contains("跟随系统网络"));
        snap.active = false;
        assert!(BridgeEngine::site_window_stall_guidance(false, None, &snap).contains("站点仍在验证"));

        // Sub-path non-challenge 403/404/410 redirects once to forum root without weakening root or challenge gates.
        assert!(BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/t/3304843",
            &json!({ "loading": false, "mainFrameChallenge": false, "mainFrameStatus": 404 }),
            false,
            false
        ));
        assert!(BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/t/3304843",
            &json!({ "loading": false, "mainFrameChallenge": false, "mainFrameStatus": 403 }),
            false,
            false
        ));
        assert!(!BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/t/3304843",
            &json!({ "loading": false, "mainFrameChallenge": false, "mainFrameStatus": 404 }),
            false,
            true
        ));
        assert!(!BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/",
            &json!({ "loading": false, "mainFrameChallenge": false, "mainFrameStatus": 404 }),
            false,
            false
        ));
        assert!(!BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/t/3304843",
            &json!({ "loading": false, "mainFrameChallenge": true, "mainFrameStatus": 403 }),
            false,
            false
        ));
        assert!(!BridgeEngine::should_fallback_verify_subpath_to_root(
            "https://linux.do/t/3304843",
            &json!({ "loading": false, "mainFrameChallenge": false, "mainFrameStatus": 429 }),
            false,
            false
        ));
        assert!(DESKTOP_HTTP_BRIDGE_TEMPLATE_JS.contains("isAuthOnlyReadUrl"));
        let confirm_js = include_str!("confirm-session-expiry.js");
        assert!(confirm_js.contains("not_logged_in"));
        assert!(confirm_js.contains("rawText === ''"));
    }

    #[tokio::test]
    async fn notify_verify_event_preserves_permit_without_lost_wakeup() {
        let eng = BridgeEngine::new(PersistedState::default());
        // Firing before the loop re-enters `select!` must store a permit so the next wait wakes immediately.
        eng.notify_verify_event();
        tokio::time::timeout(Duration::from_millis(50), eng.verify_event_notify.notified())
            .await
            .expect("notify_verify_event must not lose wakeups arriving mid-IPC");
    }

    #[test]
    fn verified_true_cookie_sync_promotes_rotated_cf_clearance_over_old_incumbent() {
        let t0 = 1_750_000_000_000u64;
        let mut auth = CfClearanceAuthority::from_persisted(
            "_t=tok; cf_clearance=old_ticket",
            t0 - 60_000,
            t0,
        );
        // Simulate old incumbent still sitting in cookie jar alongside freshly rotated `.linux.do` ticket.
        let candidates = vec![
            ("old_ticket".to_string(), false),
            ("new_rotated_ticket".to_string(), false),
        ];

        // With verified=false (old bug), sticky incumbent kept `old_ticket` instead of adopting rotated ticket.
        let non_verified = auth.select_winner(&candidates, false, t0);
        assert_eq!(non_verified.as_deref(), Some("old_ticket"));

        // With verified=true (post-verification sync), the freshly rotated `.linux.do` ticket is promoted immediately.
        let promoted = auth.select_winner(&candidates, true, t0 + 1_000);
        assert_eq!(promoted.as_deref(), Some("new_rotated_ticket"));
        assert_eq!(auth.incumbent.as_deref(), Some("new_rotated_ticket"));
        assert_eq!(auth.total_rotations, 1);

        // Challenged stale ticket is still strictly excluded even when verified=true.
        auth.note_challenged(Some("new_rotated_ticket"));
        let only_challenged = vec![("new_rotated_ticket".to_string(), false)];
        assert_eq!(auth.select_winner(&only_challenged, true, t0 + 2_000), None);
    }

    #[test]
    fn fg_challenge_429_passive_attention_preserves_incumbent_and_coalesces_bursts() {
        let eng = BridgeEngine::new(PersistedState::default());
        eng.cf_authority.lock().unwrap().confirm_healthy("healthy_incumbent_ticket", now_epoch_ms());
        let t0 = Instant::now();
        assert!(eng.record_fg_challenge_429_for_passive_attention(true, None, false, t0));
        assert!(!eng.record_fg_challenge_429_for_passive_attention(true, None, false, t0 + Duration::from_secs(29)));
        {
            let rt = eng.inner.lock().unwrap();
            assert_eq!(rt.challenge_429_streak, 1);
            assert_eq!(rt.fg_challenge_until, Some(t0 + Duration::from_secs(30)));
            assert!(rt.cf_attention_notified);
            assert!(!rt.verifying);
        }
        eng.record_fg_challenge_429_for_passive_attention(true, None, false, t0 + Duration::from_secs(30));
        assert_eq!(eng.inner.lock().unwrap().fg_challenge_until, Some(t0 + Duration::from_secs(90)));
        assert!(eng.cf_authority.lock().unwrap().has_healthy_incumbent());
        eng.reset_challenge_429_state();
        assert_eq!(eng.inner.lock().unwrap().fg_challenge_until, None);
    }

    #[test]
    fn recovery_cannot_be_confirmed_by_login_html_or_malformed_api_body() {
        assert!(!BridgeEngine::healthy_api_payload("<html>login</html>"));
        assert!(!BridgeEngine::healthy_api_payload(" {broken"));
        assert!(!BridgeEngine::healthy_api_payload(""));
        assert!(BridgeEngine::healthy_api_payload(" [{}]"));
        assert!(BridgeEngine::healthy_api_payload(r#"{"topic_list":{}}"#));
    }

    #[test]
    fn reading_time_reports_neither_create_nor_clear_user_write_challenges() {
        let eng = BridgeEngine::new(PersistedState::default());
        let now = Instant::now();
        eng.note_timing_response(now, true, None);
        eng.note_timing_response(now, true, Some(45_000));
        assert!(!eng.verify_coord.lock().unwrap().has_unresolved_write_challenge());
        assert!(!eng.bg_challenge_tracker.lock().unwrap().has_unresolved_write_challenges());
        eng.verify_coord.lock().unwrap().note_write_challenge();
        eng.note_timing_response(now, false, None);
        assert!(eng.verify_coord.lock().unwrap().has_unresolved_write_challenge());
        let rt = eng.inner.lock().unwrap();
        assert!(rt.request_backoff_for(now, None).is_none());
        assert_eq!(rt.background_backoff(now).unwrap().status, 403);
        assert_eq!(rt.background_backoff(now + Duration::from_secs(30)).unwrap().rate_limited_ms, Some(15_000));
        assert!(rt.background_backoff(now + Duration::from_secs(45)).is_none());
    }

    #[test]
    fn csrf_cooldown_is_local_only_when_marked_by_the_bridge() {
        let local = local_csrf_cooldown(&json!({"status":429,"localCooldown":true})).unwrap();
        assert_eq!(local.rate_limited_ms, None);
        let diag = local.diag.unwrap();
        assert!(diag.local_cooldown);
        assert_eq!(diag.target_dispatched, Some(false));
        assert!(local_csrf_cooldown(&json!({"status":429,"body":"{\"localCooldown\":true}"})).is_none());
    }

    #[test]
    fn zero_or_elapsed_retry_after_falls_through_to_reset_then_body() {
        let now = 1_900_000_000;
        for retry in ["0", "Wed, 21 Oct 2015 07:28:00 GMT", "2015-10-21T07:28:00Z"] {
            let mut reply = json!({"status":429, "retryAfter":retry});
            assert_eq!(server_wait_hint(&reply, now), None);
            reply["body"] = json!(r#"{"extras":{"wait_seconds":12}}"#);
            assert_eq!(server_wait_hint(&reply, now), Some((12000, "body")));
            for reset in ["8", "1900000008"] {
                reply["rateLimitReset"] = json!(reset);
                assert_eq!(server_wait_hint(&reply, now), Some((8000, "rate-limit-reset")));
            }
            reply["retryAfter"] = json!("2");
            assert_eq!(server_wait_hint(&reply, now), Some((2000, "retry-after")));
        }
    }

    #[test]
    fn reset_header_and_body_hints_preserve_their_provenance() {
        let mut reply = json!({"status":429, "responseSource":"csrf", "targetDispatched":false,
            "body":r#"{"extras":{"wait_seconds":8.17}}"#});
        assert_eq!(server_wait_hint(&reply, 0), Some((9000, "body")));
        reply["retryAfter"] = json!("bad");
        reply["rateLimitReset"] = json!("60");
        let hint = server_wait_hint(&reply, 0);
        assert_eq!(hint, Some((60000, "rate-limit-reset")));
        let diag = SiteHttpDiag::response_context(&reply, None, hint.map(|(_, source)| source));
        let fields = serde_json::to_value(diag).unwrap();
        assert_eq!(fields["responseSource"], "csrf");
        assert_eq!(fields["targetDispatched"], false);
        assert_eq!(fields["sharedCsrf"], false);
        reply["sharedCsrf"] = json!(true);
        assert!(SiteHttpDiag::response_context(&reply, None, None).shared_csrf);
        assert_eq!(fields["waitSource"], "rate-limit-reset");
        assert_eq!(fields["rateLimitReset"], "60");
        reply["retryAfter"] = json!("10");
        assert_eq!(server_wait_hint(&reply, 0), Some((10000, "retry-after")));
    }

    #[test]
    fn resume_poll_spacing_excludes_manual_reads_search_and_user_writes() {
        for url in [
            "https://linux.do/chat/api/me/channels", "https://linux.do/latest.json?no_definitions=true",
            "https://linux.do/t/42/posts.json?post_number=2&asc=true", "https://linux.do/session/current.json",
            "https://linux.do/notifications.json", "https://linux.do/new.json", "https://linux.do/unread.json",
        ] {
            assert!(BridgeRuntime::is_passive_poll(true, "GET", url));
            assert!(!BridgeRuntime::is_passive_poll(false, "GET", url));
        }
        assert!(BridgeRuntime::is_passive_poll(true, "POST", "https://linux.do/topics/timings"));
        for url in ["https://linux.do/search.json?q=x", "https://linux.do/t/42.json"] {
            assert!(!BridgeRuntime::is_passive_poll(true, "GET", url));
        }
        for url in ["https://linux.do/chat/api/channels/1/messages", "https://linux.do/posts.json"] {
            assert!(!BridgeRuntime::is_passive_poll(true, "POST", url));
            assert!(!BridgeRuntime::is_passive_poll(false, "POST", url));
        }
    }

    #[test]
    fn resume_poll_spacing_uses_actual_handoffs_and_preserves_longer_waits() {
        let eng = BridgeEngine::new(PersistedState::default());
        let mut rt = eng.inner.lock().unwrap();
        let t = Instant::now();
        let mut sent = Vec::new();
        for ms in [312, 1011, 1211, 1509, 3011] {
            let now = t + Duration::from_millis(ms);
            let dispatch = now + rt.passive_poll_wait(now);
            rt.last_passive_poll = Some(dispatch);
            sent.push(dispatch.duration_since(t).as_millis());
        }
        assert_eq!(sent, [312, 1011, 1511, 2011, 3011]);
        let at = rt.last_passive_poll.unwrap();
        rt.record_wait(at, 8_000, true, false);
        assert_eq!(rt.passive_poll_wait(at + Duration::from_millis(500)), Duration::ZERO);
        assert_eq!(rt.background_backoff(at + Duration::from_secs(1)).unwrap().rate_limited_ms, Some(7_000));
        assert!(rt.request_backoff_for(at, Some(42)).is_none());
    }

    #[test]
    fn queued_background_work_rechecks_challenge_and_server_wait_without_blocking_the_reader() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t = Instant::now();
        let mut rt = eng.inner.lock().unwrap();
        assert!(rt.background_backoff(t).is_none());
        rt.record_wait(t, 9_000, true, false);
        let queued = t + Duration::from_secs(1);
        let limited = rt.background_backoff(queued).unwrap();
        assert_eq!(limited.status, 429);
        assert_eq!(limited.rate_limited_ms, Some(8_000));
        assert!(!limited.is_challenge);
        assert!(limited.diag.unwrap().local_cooldown);
        assert!(rt.request_backoff_for(queued, None).is_none());
        rt.bg_challenge_until = Some(t + Duration::from_secs(5));
        let challenge = rt.background_backoff(queued).unwrap();
        assert_eq!(challenge.status, 403);
        assert!(challenge.is_challenge && challenge.diag.unwrap().local_cooldown);
        assert!(rt.request_backoff_for(queued, Some(42)).is_none());
        assert_eq!(rt.background_backoff(t + Duration::from_secs(5)).unwrap().rate_limited_ms, Some(4_000));
        assert!(rt.background_backoff(t + Duration::from_secs(9)).is_none());
    }

    #[test]
    fn server_wait_survives_background_challenge_and_upload_retries() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t = Instant::now();
        let mut rt = eng.inner.lock().unwrap();
        rt.record_wait(t, 75000, true, false);
        assert!(rt.background_read_wait_until.unwrap() >= t + Duration::from_secs(75));
        assert!(rt.request_backoff_for(t, None).is_none());
        rt.record_wait(t, 75000, false, true);
        assert!(rt.upload_backoff(t + Duration::from_secs(74)).is_some());
        assert!(rt.request_backoff_for(t, None).is_none());
        assert!(rt.upload_backoff(t + Duration::from_secs(75)).is_none());
    }

    #[test]
    fn passed_challenge_verification_clears_local_fg_challenge_backoff_without_clearing_server_rate_limit() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t0 = Instant::now();
        assert!(eng.record_fg_challenge_429_for_passive_attention(true, None, false, t0));
        eng.inner
            .lock()
            .unwrap()
            .extend_rate_limit(t0, Duration::from_secs(45));

        // Unchallenged fallback (OriginReachedWithoutChallenge / saw_challenge == false) keeps local backoff.
        eng.apply_verified_site_window_cooldown_reset(false, false);
        {
            let rt = eng.inner.lock().unwrap();
            assert_eq!(rt.fg_challenge_until, Some(t0 + Duration::from_secs(30)));
            assert_eq!(rt.rate_limit_until, Some(t0 + Duration::from_secs(45)));
        }

        // Genuine challenge completion (saw_challenge == true) clears local fg_challenge_until
        // so immediate post-verify reload is not self-blocked, while preserving server rate_limit_until.
        eng.apply_verified_site_window_cooldown_reset(false, true);
        {
            let rt = eng.inner.lock().unwrap();
            assert_eq!(rt.fg_challenge_until, None);
            assert_eq!(rt.challenge_429_streak, 0);
            assert_eq!(rt.rate_limit_until, Some(t0 + Duration::from_secs(45)));
        }
    }

    #[test]
    fn discourse_json_429_and_retry_after_429_never_escalate_to_verification() {
        let eng = BridgeEngine::new(PersistedState::default());
        let t0 = Instant::now();

        // Discourse JSON 429 (with or without Retry-After) is never a CF challenge.
        let json_429_challenge = BridgeEngine::is_cf_challenge_response(
            429,
            "",
            "application/json; charset=utf-8",
            r#"{"errors":["操作过于频繁，请稍后再试"],"extras":{"wait_seconds":29}}"#,
        );
        assert!(!json_429_challenge);
        for i in 0..3 {
            assert!(!eng.record_fg_challenge_429_for_passive_attention(
                json_429_challenge,
                Some(29_000),
                false,
                t0 + Duration::from_secs(i),
            ));
            assert!(!eng.record_fg_challenge_429_for_passive_attention(
                json_429_challenge,
                None,
                false,
                t0 + Duration::from_secs(i),
            ));
        }

        // Even an HTML challenge-429 carrying an explicit server Retry-After must NOT escalate to verification.
        let html_429_challenge = BridgeEngine::is_cf_challenge_response(
            429,
            "challenge",
            "text/html; charset=UTF-8",
            "<html><title>Just a moment...</title></html>",
        );
        assert!(html_429_challenge);
        for i in 0..3 {
            assert!(!eng.record_fg_challenge_429_for_passive_attention(
                html_429_challenge,
                Some(60_000),
                false,
                t0 + Duration::from_secs(i),
            ));
        }

        let rt = eng.inner.lock().unwrap();
        assert!(!rt.cf_attention_notified);
        assert!(!rt.verifying);
        assert_eq!(rt.challenge_429_streak, 0);
    }

    #[tokio::test]
    async fn upload_and_fetch_media_guard_verifying_bootstrap_challenged_and_login_window() {
        let eng = BridgeEngine::new(PersistedState::default());

        // Clean state allows upload guard to proceed
        assert!(eng.check_upload_runtime_guard().unwrap().is_none());

        // login_window_open blocks both upload and fetch_media_uncached
        eng.inner.lock().unwrap().login_window_open = true;
        let err = eng.check_upload_runtime_guard().unwrap_err();
        assert!(err.contains("登录"));
        let media_err = eng
            .fetch_media_uncached("https://linux.do/uploads/default/original/1X/test.png")
            .await
            .unwrap_err();
        assert!(media_err.contains("verification"));
        eng.inner.lock().unwrap().login_window_open = false;

        // bootstrap_challenged blocks upload with challenge 403 and blocks fetch_media_uncached
        eng.inner.lock().unwrap().bootstrap_challenged = true;
        let resp = eng
            .check_upload_runtime_guard()
            .unwrap()
            .expect("bootstrap_challenged must guard upload");
        assert_eq!(resp.status, 403);
        assert!(resp.is_challenge);
        let media_err = eng
            .fetch_media_uncached("https://linux.do/uploads/default/original/1X/test.png")
            .await
            .unwrap_err();
        assert!(media_err.contains("verification"));
        eng.inner.lock().unwrap().bootstrap_challenged = false;

        // verifying blocks upload with challenge 403 and blocks fetch_media_uncached
        eng.inner.lock().unwrap().verifying = true;
        let resp = eng
            .check_upload_runtime_guard()
            .unwrap()
            .expect("verifying must guard upload");
        assert_eq!(resp.status, 403);
        assert!(resp.is_challenge);
        let media_err = eng
            .fetch_media_uncached("https://linux.do/uploads/default/original/1X/test.png")
            .await
            .unwrap_err();
        assert!(media_err.contains("verification"));
        eng.inner.lock().unwrap().verifying = false;
    }

    #[test]
    fn native_diag_ring_buffers_early_events_redacts_secrets_and_clears() {
        let _guard = NATIVE_DIAG_RING_TEST_LOCK.lock().unwrap();
        clear_native_diag_ring();
        record_native_diag_ring(
            "INFO",
            "SYSTEM",
            "EchBoot",
            "Gateway started before frontend mounted",
            Some("Cookie: _t=super_secret_t; cf_clearance=cf_secret_val"),
        );
        let snap = snapshot_native_diag_ring();
        assert_eq!(snap.len(), 1);
        assert!(snap[0].contains("[SYSTEM/EchBoot]"));
        assert!(snap[0].contains("Gateway started before frontend mounted"));
        assert!(!snap[0].contains("super_secret_t"));
        assert!(!snap[0].contains("cf_secret_val"));
        assert!(snap[0].contains("<REDACTED>"));

        clear_native_diag_ring();
        assert!(snapshot_native_diag_ring().is_empty());
    }

    #[test]
    fn login_observations_keep_frame_evidence_but_never_log_auth_material() {
        let status = json!({"mainFrameStatus":0, "loading":false, "subframeAllowed":3, "subframeBlocked":1,
            "url":"https://linux.do/session/otp/private"});
        let probe = json!({"state":"login","challengePage":true,"user":{"username":"private"},"csrf":"private",
            "waitSource":"private","waitMs":123});
        assert_eq!(login_observation(&probe), "login_challenge");
        let evidence = site_window_evidence(&status, &probe);
        assert!(!evidence.to_string().contains("private"));
        assert!(evidence["waitSource"].is_null() && evidence["waitMs"].is_null() && evidence["http"].is_null());
        assert_eq!(evidence["subframeBlocked"], 1);
        assert_eq!(evidence["subframeAllowed"], 3);
        let limited = json!({"state":"waiting","rateLimitAttempt":1,"waitSource":"rate-limit-reset","waitMs":8000});
        assert_eq!(login_observation(&limited), "lookup_limited");
        assert_eq!(site_window_evidence(&status, &limited)["waitMs"], 8000);
        assert_eq!(login_observation(&json!({"state":"ready"})), "identity_ready");
    }

    #[test]
    fn login_probe_recovery_preserves_verified_window_for_otp_guest_and_lookup_challenge() {
        // 1. After 3x Cloudflare Turnstile, an expired OTP landing on guest homepage MUST
        //    redirect in-place to /login instead of closing the verified window.
        let otp_guest = BridgeEngine::decide_login_probe_recovery(
            Some("guest"),
            true,
            false,
            false,
            0,
        );
        match otp_guest {
            LoginProbeRecoveryAction::NavigateToLoginInPlace { notice } => {
                assert!(notice.contains("一次性授权链接"));
            }
            other => panic!("expected NavigateToLoginInPlace for OTP guest, got {other:?}"),
        }

        // 2. If guest happens again AFTER we already fell back to /login once, fail cleanly.
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("guest"), true, false, true, 0),
            LoginProbeRecoveryAction::Fail(_)
        ));

        // 3. lookupChallenge gets up to 2 in-place reloads before failing.
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("lookupChallenge"), true, false, false, 0),
            LoginProbeRecoveryAction::ReloadInPlace { .. }
        ));
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("lookupChallenge"), true, false, false, 1),
            LoginProbeRecoveryAction::ReloadInPlace { .. }
        ));
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("lookupChallenge"), true, false, false, 2),
            LoginProbeRecoveryAction::Fail(_)
        ));

        // 4. Explicit rate limit or denied still fail immediately.
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("error"), false, true, false, 0),
            LoginProbeRecoveryAction::Fail(_)
        ));
        assert!(matches!(
            BridgeEngine::decide_login_probe_recovery(Some("denied"), false, false, false, 0),
            LoginProbeRecoveryAction::Fail(_)
        ));
    }

    #[test]
    fn net_env_poll_interval_backs_off_when_hidden_or_using_native_path_monitor() {
        assert_eq!(net_env_poll_interval(true, false), Duration::from_secs(15));
        assert_eq!(net_env_poll_interval(true, true), Duration::from_secs(20));
        assert_eq!(net_env_poll_interval(false, false), Duration::from_secs(45));
        assert_eq!(net_env_poll_interval(false, true), Duration::from_secs(60));
    }

    #[test]
    fn hidden_bridge_neutralization_preserves_csrf_and_guards_auth_challenge_paths() {
        let js = NEUTRALIZE_HIDDEN_BRIDGE_DOCUMENT_JS;
        // Strict origin + hostname guard
        assert!(js.contains("location.origin !== 'https://linux.do'"));
        assert!(js.contains("location.hostname !== 'linux.do'"));
        // Strict protected path guard: never neutralize /challenge, /login, or /session/otp/
        assert!(js.contains("challenge|login|session\\/otp"));
        // Active Cloudflare interstitial / Turnstile DOM + title guards
        assert!(js.contains("#challenge-running"));
        assert!(js.contains("#challenge-form"));
        assert!(js.contains(".cf-turnstile"));
        assert!(js.contains("challenges.cloudflare.com"));
        assert!(js.contains("Just a moment"));
        // Preserves <meta name="csrf-token"> (never in removal selector) and caches onto window.__lindoCsrf
        assert!(js.contains("meta[name=\"csrf-token\"]"));
        assert!(js.contains("window.__lindoCsrf = __csrfVal"));
        assert!(!js.contains("meta[name=\"csrf-token\"]').remove"));
        // Stops in-flight loads, MessageBus, media elements, heavy DOM nodes, and CSS animations
        assert!(js.contains("window.stop()"));
        assert!(js.contains("window.MessageBus.stop()"));
        assert!(js.contains("document.body.replaceChildren()"));
        assert!(js.contains("link[rel=\"stylesheet\"]"));
        assert!(js.contains("video, audio"));
        assert!(js.contains("lindo-bridge-document"));
        assert!(js.contains("*{animation:none!important;transition:none!important;}"));

        // Post-verify finalize with stop_page=true embeds neutralization; stop_page=false remains non-destructive.
        let finalize_stop = BridgeEngine::build_post_verify_finalize_script("win-cpu", "bob", true);
        assert!(finalize_stop.contains("lindo-bridge-document"));
        assert!(finalize_stop.contains("document.body.replaceChildren()"));
        assert!(finalize_stop.contains("challenge|login|session\\/otp"));

        let finalize_no_stop = BridgeEngine::build_post_verify_finalize_script("win-cpu", "bob", false);
        assert!(!finalize_no_stop.contains("window.stop()"));
        assert!(!finalize_no_stop.contains("document.body.replaceChildren()"));
    }

    #[test]
    fn redact_native_diag_fragment_redacts_all_occurrences_case_insensitively() {
        let jwt_a = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
        let jwt_b = "eyJraWQiOiIxIn0.eyJ1c2VyIjoiYWxpY2UifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
        let sample = format!(
            "Cookie: _t=first_t; _rt=first_rt; _forum_session=sess1; CF_CLEARANCE=cf1; __CF_BM=bm1 | \
             retry _T=second_t&_RT=second_rt&cf_clearance=cf2&__cf_bm=bm2 | \
             authorization: bearer secret_tok_1 AUTHORIZATION: Basic dXNlcjpwYXNz bearer standalone_tok | \
             x-csrf-token: csrf_val_1 USER-API-KEY: uak_val_1 | \
             X-CSRF-Token: \"quoted_csrf_1\" Authorization: \"Basic cXVvdGVkOmJhc2lj\" User-Api-Key: 'quoted_key_1' | \
             jwt1={jwt_a} jwt2={jwt_b} | \
             mail alice.smith+1@example.com and Bob@sub.linux.do | \
             mac=/Users/alice/Downloads/a.pdf win=C:\\Users\\Bob\\AppData\\Local\\Temp\\u.exe linux=/home/charlie/.lindo/startup.log 中文保留"
        );
        let redacted = redact_native_diag_fragment(&sample);

        for leaked in [
            "first_t",
            "second_t",
            "first_rt",
            "second_rt",
            "sess1",
            "cf1",
            "cf2",
            "bm1",
            "bm2",
            "secret_tok_1",
            "dXNlcjpwYXNz",
            "standalone_tok",
            "csrf_val_1",
            "uak_val_1",
            "quoted_csrf_1",
            "cXVvdGVkOmJhc2lj",
            "quoted_key_1",
            jwt_a,
            jwt_b,
            "alice.smith+1@example.com",
            "Bob@sub.linux.do",
            "/Users/alice/",
            "C:\\Users\\Bob\\",
            "/home/charlie/",
        ] {
            assert!(
                !redacted.contains(leaked),
                "expected secret/PII `{leaked}` to be redacted in: {redacted}"
            );
        }
        assert!(redacted.contains("X-CSRF-Token: \"<REDACTED>\""));
        assert!(redacted.contains("Authorization: \"<REDACTED>\""));
        assert!(redacted.contains("User-Api-Key: '<REDACTED>'"));
        assert!(redacted.contains("<REDACTED>"));
        assert!(redacted.contains("<REDACTED_JWT>"));
        assert!(redacted.contains("<REDACTED_EMAIL>"));
        assert!(redacted.contains("/Users/<USER>/Downloads/a.pdf"));
        assert!(redacted.contains("C:\\Users\\<USER>\\AppData\\Local\\Temp\\u.exe"));
        assert!(redacted.contains("/home/<USER>/.lindo/startup.log"));
        assert!(redacted.contains("中文保留"));
        // Idempotent on second pass
        assert_eq!(redact_native_diag_fragment(&redacted), redacted);
    }

    #[test]
    fn apply_authenticated_session_restores_and_isolates_pinned_topics() {
        use crate::legacy::PinnedTopicRecord;

        let mk_user = |user_id: i64, username: &str| UserProfile {
            user_id,
            username: username.to_string(),
            display_name: username.to_string(),
            avatar_template: String::new(),
            animated_avatar: None,
            trust_level: 2,
            user_title: None,
            can_use_templates: None,
            admin: false,
            moderator: false,
        };
        let mk_pin = |topic_id: i64, title: &str| PinnedTopicRecord {
            topic_id,
            title: title.to_string(),
            pinned_at: 1000,
            ..Default::default()
        };

        let mut st = PersistedState::default();
        let alice = mk_user(1, "alice");
        let bob = mk_user(2, "bob");

        // 1. Alice signs in and pins two topics.
        BridgeEngine::apply_authenticated_session(&mut st, alice.clone(), "_t=tok_a".into());
        st.pinned_topics = vec![mk_pin(1001, "Alice Pin 1"), mk_pin(1002, "Alice Pin 2")];

        // 2. Alice logs out (keeping saved account) -> active pins cleared, saved entry retains them.
        apply_logout_state(&mut st, false);
        assert!(st.pinned_topics.is_empty());

        // 3. Alice re-logs in via browser/web/QR auth -> exact 2 pinned topics restored!
        BridgeEngine::apply_authenticated_session(&mut st, alice.clone(), "_t=tok_a2".into());
        assert_eq!(st.pinned_topics.len(), 2);
        assert_eq!(st.pinned_topics[0].topic_id, 1001);
        assert_eq!(st.pinned_topics[1].topic_id, 1002);

        // 4. Alice adds a brand-new account Bob -> Alice's pins MUST NOT leak into Bob!
        BridgeEngine::apply_authenticated_session(&mut st, bob.clone(), "_t=tok_b".into());
        assert!(st.pinned_topics.is_empty());

        // 5. Bob pins a topic, then Alice logs in again -> Bob's pin saved, Alice's 2 pins restored.
        st.pinned_topics.push(mk_pin(2001, "Bob Pin 1"));
        BridgeEngine::apply_authenticated_session(&mut st, alice, "_t=tok_a3".into());
        assert_eq!(st.pinned_topics.len(), 2);
        assert_eq!(st.pinned_topics[0].topic_id, 1001);

        BridgeEngine::apply_authenticated_session(&mut st, bob, "_t=tok_b2".into());
        assert_eq!(st.pinned_topics.len(), 1);
        assert_eq!(st.pinned_topics[0].topic_id, 2001);
    }

    #[test]
    fn official_session_expiry_requires_present_browser_t_cookie_and_double_confirmation() {
        let valid_digest = vec![vec![0xAB; 32]];
        // Missing or empty browser `_t` cookie MUST NEVER confirm official session expiry
        // (protects against cold-start WKHTTPCookieStore XPC races or cross-build cookie misses).
        assert!(!BridgeEngine::can_confirm_official_session_expiry(None, true, Some(true)));
        assert!(!BridgeEngine::can_confirm_official_session_expiry(Some(&[]), true, Some(true)));

        // Non-guest or unconfirmed HTML page MUST NEVER confirm official session expiry.
        assert!(!BridgeEngine::can_confirm_official_session_expiry(Some(&valid_digest), false, Some(true)));
        assert!(!BridgeEngine::can_confirm_official_session_expiry(Some(&valid_digest), true, Some(false)));
        assert!(!BridgeEngine::can_confirm_official_session_expiry(Some(&valid_digest), true, None));

        // Only when a real non-empty `_t` was actually in the browser cookie store AND both
        // `/session/current.json` and fresh `GET /` HTML confirmed guest can expiry be accepted.
        assert!(BridgeEngine::can_confirm_official_session_expiry(Some(&valid_digest), true, Some(true)));

        // Fallback `_t` token is strictly scoped to session_generation and consumed at most once.
        let mut st = PersistedState::default();
        st.current_user = BridgeEngine::user_from_json(&json!({"id": 1, "username": "alice"}));
        st.raw_cookies = "_t=persisted_good_token".into();
        let engine = BridgeEngine::new(st);
        let gen = engine.session_generation.load(Ordering::Acquire);
        engine.inner.lock().unwrap().fallback_t_token = Some((gen, "persisted_good_token".into()));
        // Wrong generation is rejected (and cleared).
        assert_eq!(engine.take_fallback_t_for_generation(gen + 1), None);
        // Matching generation returns the token exactly once, never looping.
        engine.inner.lock().unwrap().fallback_t_token = Some((gen, "persisted_good_token".into()));
        assert_eq!(engine.take_fallback_t_for_generation(gen).as_deref(), Some("persisted_good_token"));
        assert_eq!(engine.take_fallback_t_for_generation(gen), None);
    }

    #[test]
    fn fallback_rescue_requires_verified_digest_matching_account_and_sync() {
        let fb_digest = vec![9u8; 32];
        let other_digest = vec![3u8; 32];
        let digests_with_fb = vec![fb_digest.clone()];
        let digests_without_fb = vec![other_digest];

        // 1. Read-back cookie store lacking fallback digest -> Unknown, NEVER recovered or confirmed guest
        let miss = BridgeEngine::classify_session_probe_outcome(
            Some(&digests_without_fb),
            Some(&fb_digest),
            &json!({"status": 200, "authenticated": true, "username": "alice", "userId": 1}),
        );
        assert_eq!(miss, SessionProbeOutcome::Unknown("fallback_token_digest_mismatch"));
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", miss, true, true),
            FallbackRescueDecision::PreserveAndBackoff("fallback_token_digest_mismatch")
        );

        // 2. Network timeout (status=null), 429, CF challenge 403, and 5xx -> Unknown, NEVER falsely logged as recovered
        for (ev, expected_reason) in [
            (json!({"status": null, "authenticated": false, "sessionGuest": false, "pageGuest": null}), "probe_network_or_timeout"),
            (json!({"status": 429, "authenticated": false, "sessionGuest": false, "pageGuest": null}), "probe_rate_limited_429"),
            (json!({"status": 403, "authenticated": false, "sessionGuest": false, "pageGuest": null}), "probe_challenge_or_403"),
            (json!({"status": 503, "authenticated": false, "sessionGuest": false, "pageGuest": null}), "probe_server_error_5xx"),
        ] {
            let outcome = BridgeEngine::classify_session_probe_outcome(
                Some(&digests_with_fb),
                Some(&fb_digest),
                &ev,
            );
            assert_eq!(outcome, SessionProbeOutcome::Unknown(expected_reason));
            assert_eq!(
                BridgeEngine::evaluate_fallback_rescue("alice", outcome, true, true),
                FallbackRescueDecision::PreserveAndBackoff(expected_reason)
            );
        }

        // 3. Authenticated as a DIFFERENT user -> PreserveAndBackoff (never cross-account recover!)
        let wrong_user = BridgeEngine::classify_session_probe_outcome(
            Some(&digests_with_fb),
            Some(&fb_digest),
            &json!({"status": 200, "authenticated": true, "username": "bob", "userId": 2}),
        );
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", wrong_user, true, true),
            FallbackRescueDecision::PreserveAndBackoff("authenticated_username_mismatch")
        );

        // 4. Matching authenticated user, but generation changed OR persistence sync failed -> PreserveAndBackoff
        let ok_alice = BridgeEngine::classify_session_probe_outcome(
            Some(&digests_with_fb),
            Some(&fb_digest),
            &json!({"status": 200, "authenticated": true, "username": "Alice", "userId": 1}),
        );
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", ok_alice.clone(), false, true),
            FallbackRescueDecision::PreserveAndBackoff("session_generation_changed")
        );
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", ok_alice.clone(), true, false),
            FallbackRescueDecision::PreserveAndBackoff("cookie_persistence_sync_failed")
        );

        // 5. Only matching authenticated user + verified digest + matching generation + sync_ok -> Recovered
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", ok_alice, true, true),
            FallbackRescueDecision::Recovered { username: "Alice".to_string() }
        );

        // 6. Official double-probe confirmed guest with verified fallback digest -> ConfirmedGuest
        let guest = BridgeEngine::classify_session_probe_outcome(
            Some(&digests_with_fb),
            Some(&fb_digest),
            &json!({"status": 404, "authenticated": false, "sessionGuest": true, "pageGuest": true}),
        );
        assert_eq!(guest, SessionProbeOutcome::ConfirmedGuest);
        assert_eq!(
            BridgeEngine::evaluate_fallback_rescue("alice", guest, true, false),
            FallbackRescueDecision::ConfirmedGuest
        );
    }

    #[test]
    fn unchallenged_verify_origin_action_recovers_healthy_api_and_escalates_api_only_challenge() {
        assert_eq!(
            decide_unchallenged_verify_origin_action(200, false, true, false),
            UnchallengedVerifyOriginDecision::CompleteAsHealthyApi
        );
        assert_eq!(
            decide_unchallenged_verify_origin_action(429, true, false, false),
            UnchallengedVerifyOriginDecision::EscalateToChallengeRoute
        );
        assert_eq!(
            decide_unchallenged_verify_origin_action(403, true, false, false),
            UnchallengedVerifyOriginDecision::EscalateToChallengeRoute
        );
        // Never infinite-loop `/challenge` once already attempted
        assert_eq!(
            decide_unchallenged_verify_origin_action(429, true, false, true),
            UnchallengedVerifyOriginDecision::ReportOriginWithoutChallenge
        );
        assert_eq!(
            decide_unchallenged_verify_origin_action(0, false, false, false),
            UnchallengedVerifyOriginDecision::ReportOriginWithoutChallenge
        );
    }

    #[test]
    fn relogin_hint_guards_against_unseeded_cold_start_and_clears_on_authenticated_probe() {
        let seeded_tokens = vec![vec![0xaa, 0xbb, 0xcc]];
        let empty_tokens: Vec<Vec<u8>> = Vec::new();

        // 1. Cold-start WKHTTPCookieStore XPC propagation race (`browser_tokens` absent/empty):
        // must NEVER prematurely flash `站点未识别 @xxx 的登录状态` before `confirm_passive_expiry` seeds `_t`!
        assert!(!BridgeEngine::should_emit_relogin_hint_for_session_denial(None));
        assert!(!BridgeEngine::should_emit_relogin_hint_for_session_denial(Some(&empty_tokens)));
        assert!(BridgeEngine::should_emit_relogin_hint_for_session_denial(Some(&seeded_tokens)));
        assert_eq!(
            BridgeEngine::login_hint_update_from_probe_evidence(
                "jedilus",
                None,
                &json!({"status": 200, "authenticated": true, "username": "jedilus"}),
            ),
            None
        );

        // 2. Once `_t` is present and background `observe_guest_session` confirms `authenticated: true`,
        // emit `Some(false)` to immediately clear any stale re-login banner!
        assert_eq!(
            BridgeEngine::login_hint_update_from_probe_evidence(
                "jedilus",
                Some(&seeded_tokens),
                &json!({"status": 200, "authenticated": true, "username": "Jedilus", "sessionGuest": false}),
            ),
            Some(false)
        );
        // Mismatched username must not clear the current account's warning
        assert_eq!(
            BridgeEngine::login_hint_update_from_probe_evidence(
                "jedilus",
                Some(&seeded_tokens),
                &json!({"status": 200, "authenticated": true, "username": "someone_else"}),
            ),
            None
        );

        // 3. When `_t` IS in the browser store and `/session/current.json` confirms guest while homepage
        // is blocked/unconfirmed (`pageGuest != true`), surface the non-destructive re-login hint (`Some(true)`).
        assert_eq!(
            BridgeEngine::login_hint_update_from_probe_evidence(
                "jedilus",
                Some(&seeded_tokens),
                &json!({"status": 404, "authenticated": false, "sessionGuest": true, "pageGuest": null}),
            ),
            Some(true)
        );
    }

    #[test]
    fn visible_turnstile_widget_on_200_page_never_force_completes_until_resolved_or_closed() {
        let status_200 = json!({
            "loading": false,
            "documentPending": false,
            "mainFrameStatus": 200,
            "mainFrameChallenge": false,
            "observedMainFrameChallenge": false
        });
        let visible_widget_page = json!({
            "challenge": true,
            "hasPreload": true,
            "reason": "widget"
        });

        // 1. Consecutive polls on the SAME HTTP 200 document with a visible Turnstile widget (`reason: "widget"`)
        // must keep waiting (`connection_result == None`) across polls 1, 2, 3... instead of self-completing on poll 2!
        let mut saw_challenge = false;
        for poll in 1..=5 {
            let step = BridgeEngine::evaluate_verify_poll_step(
                &visible_widget_page,
                &status_200,
                false,
                saw_challenge,
            );
            assert_eq!(
                step.connection_result, None,
                "poll {poll} must keep waiting while visible Turnstile widget is unresolved"
            );
            assert!(step.saw_challenge);
            assert!(step.challenge_active);
            assert_eq!(step.observation, "widget");
            saw_challenge = step.saw_challenge;
        }

        // 2. If user closes the verification window while the visible widget is still active, report `Some(false)`:
        let closed_while_widget = BridgeEngine::evaluate_verify_poll_step(
            &visible_widget_page,
            &status_200,
            true,
            saw_challenge,
        );
        assert_eq!(closed_while_widget.connection_result, Some(false));

        // 3. Once the user completes Turnstile and the widget hides/collapses (`forum_with_idle_widget`)
        // or the document transitions to an unchallenged rendered forum (`forum: true`), complete cleanly (`Some(true)`):
        let idle_widget_forum = json!({
            "forum": true,
            "hasPreload": true,
            "reason": "forum_with_idle_widget"
        });
        let passed_idle = BridgeEngine::evaluate_verify_poll_step(
            &idle_widget_forum,
            &status_200,
            false,
            saw_challenge,
        );
        assert_eq!(passed_idle.connection_result, Some(true));
        assert!(!passed_idle.challenge_active);
        assert_eq!(passed_idle.observation, "forum_with_idle_widget");

        let clean_forum = json!({
            "forum": true,
            "hasPreload": true
        });
        let passed_clean = BridgeEngine::evaluate_verify_poll_step(
            &clean_forum,
            &status_200,
            false,
            saw_challenge,
        );
        assert_eq!(passed_clean.connection_result, Some(true));
        assert!(!passed_clean.challenge_active);
        assert_eq!(passed_clean.observation, "forum");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_webkit_subframe_policy_allows_turnstile_frames_and_blocks_cleartext_http() {
        extern "C" {
            fn lindo_macos_test_subframe_navigation_policy() -> i32;
        }
        assert_eq!(
            unsafe { lindo_macos_test_subframe_navigation_policy() },
            0,
            "macOS WebKit subframe policy must allow Turnstile about:srcdoc/blob:https:// frames while blocking http://"
        );
    }
}
