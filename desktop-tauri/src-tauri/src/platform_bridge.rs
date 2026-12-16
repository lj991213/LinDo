use serde_json::Value;
use std::collections::BTreeMap;
use tauri::AppHandle;

pub(crate) const COOKIE_OPERATION_SECS: u64 = 6;

/// Only the forum's host and domain cookies belong to this migration. Subdomains
/// retain their own sessions and their own clearance.
pub(crate) fn is_forum_clearance(name: &str, domain: &str) -> bool {
    name == "cf_clearance" && domain.strip_prefix('.').unwrap_or(domain).eq_ignore_ascii_case("linux.do")
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn forum_clearance_paths(cookies: &[cookie::Cookie<'_>]) -> std::collections::BTreeSet<String> {
    cookies.iter()
        .filter(|c| is_forum_clearance(c.name(), c.domain().unwrap_or_default()))
        .map(|c| c.path().unwrap_or("/").to_owned())
        .collect()
}

/// Explicit platform capability matrix so shared logic (`bridge.rs`, `lib.rs`) branches on
/// documented engine capabilities rather than ad-hoc OS checks, keeping macOS, Windows, and Linux
/// strictly isolated where engines differ while sharing 100% of common logic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlatformCaps {
    /// WebKitGTK navigation error recovery, first-boot UA recording, and XHR OTP headers on Linux.
    pub linux_webkit_quirks: bool,
    /// Closing the main window exits the application cleanly instead of hiding to background tray/dock.
    pub close_main_exits_app: bool,
}

#[cfg(target_os = "linux")]
pub const CAPS: PlatformCaps = PlatformCaps {
    linux_webkit_quirks: true,
    close_main_exits_app: true,
};

#[cfg(not(target_os = "linux"))]
pub const CAPS: PlatformCaps = PlatformCaps {
    linux_webkit_quirks: false,
    close_main_exits_app: false,
};

#[cfg(target_os = "windows")]
pub async fn native_webview_call(
    app_opt: Option<&AppHandle>,
    method: &str,
    params: Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    crate::win_webview_bridge::native_call(app_opt, method, params, timeout_secs).await
}

#[cfg(target_os = "linux")]
pub async fn native_webview_call(
    app_opt: Option<&AppHandle>,
    method: &str,
    params: Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    crate::linux_webview_bridge::native_call(app_opt, method, params, timeout_secs).await
}

/// A main-document marker protects its own 4xx page from the restricted-topic
/// fallback. History survives a redirect so a later forum document can finish the round.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
#[derive(Default)]
pub(crate) struct DocumentChallenge {
    current: std::sync::atomic::AtomicBool,
    seen: std::sync::atomic::AtomicBool,
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
impl DocumentChallenge {
    pub const fn new() -> Self {
        Self {
            current: std::sync::atomic::AtomicBool::new(false),
            seen: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub fn begin_document(&self) {
        self.current.store(false, std::sync::atomic::Ordering::Release);
    }

    pub fn begin_round(&self) {
        self.begin_document();
        self.seen.store(false, std::sync::atomic::Ordering::Release);
    }

    pub fn observe(&self) {
        self.seen.store(true, std::sync::atomic::Ordering::Release);
        self.current.store(true, std::sync::atomic::Ordering::Release);
    }

    pub fn seen(&self) -> bool {
        self.seen.load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn protects_error(&self, status: u64) -> bool {
        // A 200 page can settle in place and still needs the normal forum check.
        status >= 400 && self.current.load(std::sync::atomic::Ordering::Acquire)
    }
}

/// Detects Cloudflare interstitial / Turnstile page titles from the native webview
/// so Windows WebView2 and Linux WebKitGTK record `observedMainFrameChallenge` without any DOM/JS
/// tampering—even when an automatic JS challenge passes and redirects before an idle JS probe runs.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn is_cloudflare_challenge_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return false;
    }
    let head = match trimmed.split_once('|') {
        Some((head, issuer)) if issuer.trim().eq_ignore_ascii_case("Cloudflare") => head,
        Some(_) => return false,
        None => trimmed,
    }.trim().trim_end_matches(['.', '…', '!', '?']).trim();
    head.eq_ignore_ascii_case("Just a moment")
        || head == "请稍候"
        || head.eq_ignore_ascii_case("Attention Required")
        || head.eq_ignore_ascii_case("Security Check")
}

/// Detects Cloudflare challenge URLs / token redirects natively in `on_navigation` without
/// treating an unchallenged `/challenge` 404 probe itself as a seen challenge.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn is_cloudflare_challenge_nav_url(url: &url::Url) -> bool {
    is_verification_origin(url) && (
        url.path().starts_with("/cdn-cgi/challenge-platform/") ||
        url.query_pairs().any(|(name, value)| !value.is_empty() &&
            matches!(name.as_ref(), "__cf_chl_tk" | "__cf_chl_rt_tk" | "__cf_chl_f_tk"))
    )
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn is_verification_origin(url: &url::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("linux.do") && url.port().is_none()
}

/// Adaptive poll backoff for Windows WebView2 async script slots:
/// stays snappy (10–35ms) for fast API responses while cutting COM `ExecuteScript` overhead ~3x on slow calls.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn next_win_async_poll_delay_ms(current_ms: u64) -> u64 {
    match current_ms {
        0..=14 => 20,
        15..=25 => 35,
        26..=45 => 55,
        46..=70 => 85,
        71..=110 => 125,
        _ => 180,
    }
}

/// Shared JS helper injected inline per async evaluation on Windows WebView2 so timed-out promises
/// never permanently leak large response strings into `window.__lindoAsyncStore`.
const WIN_ASYNC_STORE_COMMIT_FN: &str = r#"const __commit = (slot, payload, ttlMs) => {
    const now = Date.now();
    const cancel = window.__lindoAsyncCancelled;
    if (cancel && cancel[slot]) {
      delete cancel[slot];
      return;
    }
    const st = (window.__lindoAsyncStore = window.__lindoAsyncStore || Object.create(null));
    const keys = Object.keys(st);
    if (keys.length >= 24) {
      for (const k of keys) {
        const entry = st[k];
        if (!entry || typeof entry !== 'object' || now > entry.exp) delete st[k];
      }
      const rem = Object.keys(st);
      if (rem.length >= 32) {
        for (const k of rem.slice(0, rem.length - 24)) delete st[k];
      }
    }
    if (cancel) {
      for (const k of Object.keys(cancel)) {
        if (now > cancel[k]) delete cancel[k];
      }
    }
    st[slot] = { v: payload, exp: now + ttlMs };
  };"#;

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn build_win_async_launch_js(slot: &str, script: &str, timeout_secs: u64) -> String {
    let ttl_ms = timeout_secs.max(2).saturating_add(12).saturating_mul(1000);
    format!(
        r#"(() => {{
  {WIN_ASYNC_STORE_COMMIT_FN}
  const __deadline = Date.now() + {ttl_ms};
  (async () => {{
    try {{
      const val = await ({script});
      if (Date.now() > __deadline) return;
      __commit("{slot}", JSON.stringify({{ done: true, ok: true, value: val === undefined ? null : val }}), 45000);
    }} catch (err) {{
      if (Date.now() > __deadline) return;
      __commit("{slot}", JSON.stringify({{ done: true, ok: false, error: String((err && err.message) || err || "Eval error") }}), 45000);
    }}
  }})();
  return true;
}})()"#
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn build_win_async_isolated_js(slot: &str, script: &str, timeout_secs: u64) -> String {
    let ttl_ms = timeout_secs.max(2).saturating_add(12).saturating_mul(1000);
    format!(
        r#"(() => {{
  try {{
    const val = ({script});
    if (val && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function') {{
      {WIN_ASYNC_STORE_COMMIT_FN}
      const __deadline = Date.now() + {ttl_ms};
      Promise.resolve(val).then(
        (resolved) => {{
          if (Date.now() > __deadline) return;
          __commit("{slot}", JSON.stringify({{ done: true, ok: true, value: resolved === undefined ? null : resolved }}), 45000);
        }},
        (err) => {{
          if (Date.now() > __deadline) return;
          __commit("{slot}", JSON.stringify({{ done: true, ok: false, error: String((err && err.message) || err || "Eval error") }}), 45000);
        }}
      );
      return JSON.stringify({{ pendingPromise: true }});
    }}
    return JSON.stringify({{ ok: true, value: val === undefined ? null : val }});
  }} catch (err) {{
    return JSON.stringify({{ ok: false, error: String((err && err.message) || err || "Eval error") }});
  }}
}})()"#
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn build_win_async_poll_js(slot: &str) -> String {
    format!(
        r#"(() => {{
  const st = window.__lindoAsyncStore;
  if (!st) return "";
  const hit = st["{slot}"];
  if (hit !== undefined) {{
    delete st["{slot}"];
    return typeof hit === "string" ? hit : (hit && typeof hit.v === "string" ? hit.v : "");
  }}
  return "";
}})()"#
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn build_win_async_cancel_js(slot: &str) -> String {
    format!(
        r#"(() => {{
  try {{
    if (window.__lindoAsyncStore) delete window.__lindoAsyncStore["{slot}"];
    window.__lindoAsyncCancelled = window.__lindoAsyncCancelled || Object.create(null);
    window.__lindoAsyncCancelled["{slot}"] = Date.now() + 90000;
  }} catch (_) {{}}
}})()"#
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WinWebViewProcSample {
    pub env_label: &'static str,
    pub pid: u32,
    pub kind: &'static str,
    pub private_bytes: u64,
    pub working_set_bytes: u64,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn format_windows_memory_diag(
    host_private_bytes: u64,
    host_working_set_bytes: u64,
    samples: &[WinWebViewProcSample],
    bridge_state: &str,
    forum_browser_state: &str,
) -> String {
    let mb = |b: u64| format!("{:.1}", (b as f64) / (1024.0 * 1024.0));
    let mut by_env: BTreeMap<&'static str, (usize, u64, BTreeMap<&'static str, u64>)> = BTreeMap::new();
    let mut seen_pids = std::collections::HashSet::new();
    let mut total_wv_priv = 0u64;
    let mut total_wv_procs = 0usize;

    for s in samples {
        if !seen_pids.insert(s.pid) {
            continue;
        }
        total_wv_procs += 1;
        total_wv_priv = total_wv_priv.saturating_add(s.private_bytes);
        let entry = by_env
            .entry(s.env_label)
            .or_insert_with(|| (0, 0, BTreeMap::new()));
        entry.0 += 1;
        entry.1 = entry.1.saturating_add(s.private_bytes);
        *entry.2.entry(s.kind).or_insert(0) += s.private_bytes;
    }

    let mut env_parts = Vec::new();
    for (env_name, (count, priv_sum, kinds)) in by_env {
        let kind_desc = kinds
            .into_iter()
            .map(|(k, b)| format!("{k}={}MB", mb(b)))
            .collect::<Vec<_>>()
            .join(",");
        env_parts.push(format!("{env_name}:{count}p/{}MB[{kind_desc}]", mb(priv_sum)));
    }
    let env_summary = if env_parts.is_empty() {
        "none".to_string()
    } else {
        env_parts.join("; ")
    };

    format!(
        "hostPriv={}MB(ws={}MB) | webview2Total={}p/{}MB ({}) | windows(bridge={}, forumBrowser={})",
        mb(host_private_bytes),
        mb(host_working_set_bytes),
        total_wv_procs,
        mb(total_wv_priv),
        env_summary,
        bridge_state,
        forum_browser_state,
    )
}

/// Strict allow-list for Linux WebKitGTK visual compatibility stylesheet:
/// scoped ONLY to `https://connect.linux.do/*` inside the user-facing `lindo-forum-browser`
/// window — NEVER applied to `lindo-bridge-host`, `linux.do`, or Cloudflare challenge origins.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) const LINUX_CONNECT_STYLE_ALLOW_LIST: &[&str] = &["https://connect.linux.do/*"];

/// Fixes two Linux WebKitGTK rendering bugs on `connect.linux.do`:
/// 1. GitHub #4: WebKitGTK's 3D TextureMapper / software fallback fails to cull
///    `backface-visibility: hidden` inside `transform-style: preserve-3d` on `.tl3-veto-item`
///    compliance flip cards ("被禁言" / "被封禁"), painting the rotated red `.tl3-veto-back`
///    face upside-down on top of the green `.tl3-veto-front` face even when passing (`0`).
///    Flattening 3D transforms and toggling faces explicitly via `.unmet` keeps both passing
///    (green ✓) and failing (red ✕) states upright and accurate without touching JS or DOM.
/// 2. GitHub #5: Disables WebKitGTK `text-autospace` / fractional tracking glitches on Connect.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) const LINUX_CONNECT_WEBKIT_FIX_CSS: &str = r#"
html, body {
  text-autospace: no-autospace !important;
}
.tl3-veto-item,
.tl3-veto-item *,
.tl3-veto-front,
.tl3-veto-back {
  backface-visibility: visible !important;
  -webkit-backface-visibility: visible !important;
}
.tl3-veto-item,
.tl3-veto-item > *,
.tl3-veto-item > * > *,
.tl3-veto-inner,
.tl3-veto-card,
.tl3-veto-flipper,
.tl3-veto-front,
.tl3-veto-back {
  perspective: none !important;
  -webkit-perspective: none !important;
  transform-style: flat !important;
  -webkit-transform-style: flat !important;
  transform: none !important;
  -webkit-transform: none !important;
  transition: none !important;
}
.tl3-veto-item:not(.unmet) .tl3-veto-front {
  visibility: visible !important;
  opacity: 1 !important;
  z-index: 2 !important;
}
.tl3-veto-item:not(.unmet) .tl3-veto-back {
  display: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  z-index: 0 !important;
}
.tl3-veto-item.unmet .tl3-veto-front {
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  z-index: 0 !important;
}
.tl3-veto-item.unmet .tl3-veto-back {
  visibility: visible !important;
  opacity: 1 !important;
  z-index: 2 !important;
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clearance_paths_include_non_root_variants_and_exclude_accounts_and_subdomains() {
        let cookies = [
            ("cf_clearance", "linux.do", "/"),
            ("cf_clearance", ".linux.do", "/challenge"),
            ("cf_clearance", "linux.do", "/challenge"),
            ("cf_clearance", "connect.linux.do", "/oauth"),
            ("cf_clearance", ".example.org", "/other"),
            ("_t", "linux.do", "/login"),
            ("_forum_session", ".linux.do", "/session"),
            ("__cf_bm", ".linux.do", "/bot"),
        ].map(|(name, domain, path)| cookie::Cookie::build((name, "test")).domain(domain).path(path).build());
        assert!(is_forum_clearance("cf_clearance", ".linux.do"));
        assert!(!is_forum_clearance("cf_clearance", ".connect.linux.do"));
        assert_eq!(forum_clearance_paths(&cookies), ["/".to_string(), "/challenge".to_string()].into());
    }


    #[test]
    fn test_platform_caps_match_target_os() {
        if cfg!(target_os = "linux") {
            assert!(CAPS.linux_webkit_quirks);
            assert!(CAPS.close_main_exits_app);
        } else {
            assert!(!CAPS.linux_webkit_quirks);
            assert!(!CAPS.close_main_exits_app);
        }
    }

    #[test]
    fn win_async_poll_backoff_is_snappy_then_bounded() {
        let mut d = 10;
        let mut seq = vec![d];
        for _ in 0..8 {
            d = next_win_async_poll_delay_ms(d);
            seq.push(d);
        }
        assert_eq!(seq, vec![10, 20, 35, 55, 85, 125, 180, 180, 180]);
    }

    #[test]
    fn win_async_js_builders_embed_cancel_guard_and_ttl() {
        let launch = build_win_async_launch_js("__lindo_r_7", "Promise.resolve(1)", 10);
        assert!(launch.contains("__lindoAsyncCancelled"));
        assert!(launch.contains("__deadline = Date.now() + 22000"));
        assert!(launch.contains("__lindo_r_7"));

        let iso = build_win_async_isolated_js("__lindo_r_8", "1 + 1", 5);
        assert!(iso.contains("pendingPromise"));
        assert!(iso.contains("__lindoAsyncCancelled"));

        let poll = build_win_async_poll_js("__lindo_r_7");
        assert!(poll.contains("delete st[\"__lindo_r_7\"]"));

        let cancel = build_win_async_cancel_js("__lindo_r_7");
        assert!(cancel.contains("__lindoAsyncCancelled[\"__lindo_r_7\"]"));
    }

    #[test]
    fn format_windows_memory_diag_dedupes_pids_and_groups_by_env() {
        let samples = vec![
            WinWebViewProcSample {
                env_label: "main",
                pid: 100,
                kind: "renderer",
                private_bytes: 120 * 1024 * 1024,
                working_set_bytes: 140 * 1024 * 1024,
            },
            WinWebViewProcSample {
                env_label: "main",
                pid: 101,
                kind: "gpu",
                private_bytes: 60 * 1024 * 1024,
                working_set_bytes: 70 * 1024 * 1024,
            },
            WinWebViewProcSample {
                env_label: "forum",
                pid: 200,
                kind: "renderer",
                private_bytes: 80 * 1024 * 1024,
                working_set_bytes: 90 * 1024 * 1024,
            },
            // Duplicate PID should only be counted once
            WinWebViewProcSample {
                env_label: "forum",
                pid: 200,
                kind: "renderer",
                private_bytes: 80 * 1024 * 1024,
                working_set_bytes: 90 * 1024 * 1024,
            },
        ];
        let line = format_windows_memory_diag(
            40 * 1024 * 1024,
            52 * 1024 * 1024,
            &samples,
            "hidden",
            "closed",
        );
        assert!(line.contains("hostPriv=40.0MB(ws=52.0MB)"));
        assert!(line.contains("webview2Total=3p/260.0MB"));
        assert!(line.contains("main:2p/180.0MB[gpu=60.0MB,renderer=120.0MB]"));
        assert!(line.contains("forum:1p/80.0MB[renderer=80.0MB]"));
        assert!(line.contains("windows(bridge=hidden, forumBrowser=closed)"));
    }

    #[test]
    fn linux_connect_webkit_fix_css_is_scoped_and_flattens_veto_flip_cards() {
        assert_eq!(LINUX_CONNECT_STYLE_ALLOW_LIST, &["https://connect.linux.do/*"]);
        assert!(
            LINUX_CONNECT_STYLE_ALLOW_LIST
                .iter()
                .all(|p| !p.contains("challenges.cloudflare.com") && !p.starts_with("https://linux.do")),
            "Connect compatibility stylesheet must never match main forum or Cloudflare origins"
        );
        let css = LINUX_CONNECT_WEBKIT_FIX_CSS;
        assert!(css.contains("transform-style: flat !important;"));
        assert!(css.contains("transform: none !important;"));
        assert!(css.contains(".tl3-veto-item:not(.unmet) .tl3-veto-back"));
        assert!(css.contains("display: none !important;"));
        assert!(css.contains(".tl3-veto-item.unmet .tl3-veto-front"));
        assert!(css.contains(".tl3-veto-item.unmet .tl3-veto-back"));
        assert!(css.contains("text-autospace: no-autospace !important;"));
    }

    #[test]
    fn challenge_error_belongs_only_to_its_document_but_history_survives_site_redirect() {
        let state = DocumentChallenge::new();
        assert!(!state.protects_error(403));
        state.observe();
        assert!(state.protects_error(403));
        assert!(!state.protects_error(200));
        state.begin_document();
        assert!(!state.protects_error(403));
        assert!(state.seen());
        state.begin_round();
        assert!(!state.seen());
    }

    #[test]
    fn cloudflare_challenge_title_and_nav_url_match_interstitials_without_false_positives() {
        assert!(!is_cloudflare_challenge_title("Security Check | LINUX DO"));
        for ordinary in [
            "https://linux.do/search?q=__cf_chl_foo",
            "https://example.invalid/cdn-cgi/challenge-platform/test",
            "https://linux.do/cdn-cgi/challenge-platform-article",
            "https://linux.do/?__cf_chl_tk=",
        ] {
            assert!(!is_cloudflare_challenge_nav_url(&url::Url::parse(ordinary).unwrap()));
        }
        assert!(is_cloudflare_challenge_title("Just a moment..."));
        assert!(is_cloudflare_challenge_title("Just a moment…"));
        assert!(is_cloudflare_challenge_title("请稍候…"));
        assert!(is_cloudflare_challenge_title("请稍候..."));
        assert!(is_cloudflare_challenge_title("Attention Required! | Cloudflare"));
        assert!(is_cloudflare_challenge_title("Security Check"));
        assert!(!is_cloudflare_challenge_title("LINUX DO - 新的理想型社区"));
        assert!(!is_cloudflare_challenge_title("Just a moment to share our roadmap - LINUX DO"));
        assert!(!is_cloudflare_challenge_title(""));

        let cf_platform = url::Url::parse("https://linux.do/cdn-cgi/challenge-platform/h/b/turnstile").unwrap();
        let cf_token = url::Url::parse("https://linux.do/t/123?__cf_chl_tk=abc123").unwrap();
        let plain_challenge_404 = url::Url::parse("https://linux.do/challenge").unwrap();
        let forum_home = url::Url::parse("https://linux.do/").unwrap();
        assert!(is_cloudflare_challenge_nav_url(&cf_platform));
        assert!(is_cloudflare_challenge_nav_url(&cf_token));
        assert!(!is_cloudflare_challenge_nav_url(&plain_challenge_404));
        assert!(!is_cloudflare_challenge_nav_url(&forum_home));
    }
}
