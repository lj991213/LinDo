#![cfg(target_os = "windows")]

use crate::bridge::NO_NAVIGATION_ERROR;
use crate::platform_bridge::{
    build_win_async_cancel_js, build_win_async_isolated_js, build_win_async_launch_js,
    build_win_async_poll_js, format_windows_memory_diag, next_win_async_poll_delay_ms,
    WinWebViewProcSample,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Cookie, ICoreWebView2CookieManager, ICoreWebView2Environment8, ICoreWebView2_19,
    ICoreWebView2_2, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    COREWEBVIEW2_PROCESS_KIND, COREWEBVIEW2_PROCESS_KIND_BROWSER, COREWEBVIEW2_PROCESS_KIND_GPU,
    COREWEBVIEW2_PROCESS_KIND_PPAPI_BROKER, COREWEBVIEW2_PROCESS_KIND_PPAPI_PLUGIN,
    COREWEBVIEW2_PROCESS_KIND_RENDERER, COREWEBVIEW2_PROCESS_KIND_SANDBOX_HELPER,
    COREWEBVIEW2_PROCESS_KIND_UTILITY,
};
use webview2_com::{take_pwstr, GetCookiesCompletedHandler, NavigationStartingEventHandler, NavigationCompletedEventHandler};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2NavigationCompletedEventArgs2, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
};
use windows_core::{Interface, HSTRING, PCWSTR, PWSTR};

const BRIDGE_WINDOW_LABEL: &str = "lindo-bridge-host";
const BROWSER_WINDOW_LABEL: &str = "lindo-forum-browser";

static VERIFY_CANCELLED: AtomicBool = AtomicBool::new(false);
static MAIN_STATUS: AtomicU64 = AtomicU64::new(0);
static DOCUMENT_PENDING: AtomicBool = AtomicBool::new(false);
static BRIDGE_LOADING: AtomicBool = AtomicBool::new(false);
static BRIDGE_ORIGIN_404: AtomicBool = AtomicBool::new(false);
static BRIDGE_INTERACTIVE: AtomicBool = AtomicBool::new(false);
static CHALLENGE: crate::platform_bridge::DocumentChallenge = crate::platform_bridge::DocumentChallenge::new();
static MAIN_MEMORY_LOW: AtomicBool = AtomicBool::new(false);
static POST_CHALLENGE_NAVS: AtomicU64 = AtomicU64::new(0);
static EVAL_SEQ: AtomicU64 = AtomicU64::new(1);
static RELOAD_EPOCH: AtomicU64 = AtomicU64::new(0);
static PROTOCOL_REGISTERED: OnceLock<()> = OnceLock::new();
static CACHED_BRIDGE_UA: OnceLock<std::sync::Mutex<String>> = OnceLock::new();

#[repr(C)]
#[allow(non_snake_case)]
struct ProcessMemoryCountersEx {
    cb: u32,
    PageFaultCount: u32,
    PeakWorkingSetSize: usize,
    WorkingSetSize: usize,
    QuotaPeakPagedPoolUsage: usize,
    QuotaPagedPoolUsage: usize,
    QuotaPeakNonPagedPoolUsage: usize,
    QuotaNonPagedPoolUsage: usize,
    PagefileUsage: usize,
    PeakPagefileUsage: usize,
    PrivateUsage: usize,
}

const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(
        dwDesiredAccess: u32,
        bInheritHandle: i32,
        dwProcessId: u32,
    ) -> *mut core::ffi::c_void;
    fn CloseHandle(hObject: *mut core::ffi::c_void) -> i32;
    fn GetCurrentProcess() -> *mut core::ffi::c_void;
    fn K32GetProcessMemoryInfo(
        Process: *mut core::ffi::c_void,
        ppsmemCounters: *mut ProcessMemoryCountersEx,
        cb: u32,
    ) -> i32;
}

fn query_process_memory_bytes(pid: Option<u32>) -> Option<(u64, u64)> {
    unsafe {
        let (handle, owned) = match pid {
            Some(id) => {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id);
                if h.is_null() {
                    return None;
                }
                (h, true)
            }
            None => (GetCurrentProcess(), false),
        };
        let mut counters: ProcessMemoryCountersEx = std::mem::zeroed();
        counters.cb = std::mem::size_of::<ProcessMemoryCountersEx>() as u32;
        let ok = K32GetProcessMemoryInfo(handle, &mut counters, counters.cb) != 0;
        if owned {
            let _ = CloseHandle(handle);
        }
        if ok {
            Some((counters.PrivateUsage as u64, counters.WorkingSetSize as u64))
        } else {
            None
        }
    }
}

fn webview2_process_kind_label(kind: COREWEBVIEW2_PROCESS_KIND) -> &'static str {
    if kind == COREWEBVIEW2_PROCESS_KIND_BROWSER {
        "browser"
    } else if kind == COREWEBVIEW2_PROCESS_KIND_RENDERER {
        "renderer"
    } else if kind == COREWEBVIEW2_PROCESS_KIND_GPU {
        "gpu"
    } else if kind == COREWEBVIEW2_PROCESS_KIND_UTILITY {
        "utility"
    } else if kind == COREWEBVIEW2_PROCESS_KIND_SANDBOX_HELPER {
        "sandbox"
    } else if kind == COREWEBVIEW2_PROCESS_KIND_PPAPI_PLUGIN
        || kind == COREWEBVIEW2_PROCESS_KIND_PPAPI_BROKER
    {
        "plugin"
    } else {
        "other"
    }
}

/// Hints WebView2's official memory target level (`ICoreWebView2_19`, runtime >= 117) without
/// clearing cookies, `cf_clearance`, `sessionStorage`, or disrupting same-origin `fetch()`.
pub fn set_window_memory_low(wv: &WebviewWindow, low: bool) {
    let level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    let _ = wv.with_webview(move |platform_wv| unsafe {
        if let Ok(core) = platform_wv.controller().CoreWebView2() {
            if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                let _ = wv19.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

/// Tracks the main window's low-memory state so repeated Focus events are a zero-cost atomic check.
pub fn set_main_window_memory_low(app: &AppHandle, low: bool) {
    if MAIN_MEMORY_LOW.swap(low, Ordering::AcqRel) == low {
        return;
    }
    if let Some(main_wv) = app.get_webview_window("main") {
        set_window_memory_low(&main_wv, low);
    }
}

/// Nudges WebView2 environments to discard caches / GC when the user explicitly clears local caches.
pub fn trim_webview_memory(app: &AppHandle) {
    if let Some(bridge_wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
        if !bridge_wv.is_visible().unwrap_or(false) {
            set_window_memory_low(&bridge_wv, true);
        }
    }
    if let Some(main_wv) = app.get_webview_window("main") {
        let visible = main_wv.is_visible().unwrap_or(true) && !main_wv.is_minimized().unwrap_or(false);
        set_window_memory_low(&main_wv, true);
        if visible {
            MAIN_MEMORY_LOW.store(false, Ordering::Release);
            let restore = main_wv.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(320)).await;
                if restore.is_visible().unwrap_or(false) && !restore.is_minimized().unwrap_or(false) {
                    set_window_memory_low(&restore, false);
                }
            });
        } else {
            MAIN_MEMORY_LOW.store(true, Ordering::Release);
        }
    }
}

async fn sample_webview_env_processes(
    wv: &WebviewWindow,
    env_label: &'static str,
) -> Vec<WinWebViewProcSample> {
    let (tx, rx) = oneshot::channel::<Vec<(u32, &'static str)>>();
    let cell = std::sync::Mutex::new(Some(tx));
    let dispatch = wv.with_webview(move |platform_wv| {
        let mut list = Vec::new();
        unsafe {
            if let Ok(env8) = platform_wv.environment().cast::<ICoreWebView2Environment8>() {
                if let Ok(col) = env8.GetProcessInfos() {
                    let mut count = 0u32;
                    if col.Count(&mut count).is_ok() {
                        list.reserve(count as usize);
                        for idx in 0..count {
                            if let Ok(info) = col.GetValueAtIndex(idx) {
                                let mut pid: i32 = 0;
                                let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
                                if info.ProcessId(&mut pid).is_ok() && pid > 0 {
                                    let _ = info.Kind(&mut kind);
                                    list.push((pid as u32, webview2_process_kind_label(kind)));
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Ok(mut g) = cell.lock() {
            if let Some(sender) = g.take() {
                let _ = sender.send(list);
            }
        }
    });
    if dispatch.is_err() {
        return Vec::new();
    }
    let raw = match tokio::time::timeout(Duration::from_secs(2), rx).await {
        Ok(Ok(v)) => v,
        _ => return Vec::new(),
    };
    raw.into_iter()
        .map(|(pid, kind)| {
            let (priv_b, ws_b) = query_process_memory_bytes(Some(pid)).unwrap_or((0, 0));
            WinWebViewProcSample {
                env_label,
                pid,
                kind,
                private_bytes: priv_b,
                working_set_bytes: ws_b,
            }
        })
        .collect()
}

pub async fn collect_windows_memory_diag(app: &AppHandle) -> Option<String> {
    let (host_priv, host_ws) = query_process_memory_bytes(None).unwrap_or((0, 0));
    let mut samples = Vec::new();
    if let Some(main_wv) = app.get_webview_window("main") {
        samples.extend(sample_webview_env_processes(&main_wv, "main").await);
    }
    let bridge_state = if let Some(bridge_wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
        samples.extend(sample_webview_env_processes(&bridge_wv, "forum").await);
        if bridge_wv.is_visible().unwrap_or(false) {
            "visible"
        } else {
            "hidden"
        }
    } else {
        "none"
    };
    let forum_browser_state = if let Some(browser_wv) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        if browser_wv.is_visible().unwrap_or(false) {
            "open"
        } else {
            "hidden"
        }
    } else {
        "closed"
    };
    Some(format_windows_memory_diag(
        host_priv,
        host_ws,
        &samples,
        bridge_state,
        forum_browser_state,
    ))
}

fn configure_forum_webview<'a, R: tauri::Runtime, M: Manager<R>>(
    mut builder: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle,
    window_label: &'static str,
) -> WebviewWindowBuilder<'a, R, M> {
    let mode_pref = app
        .try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
        .map(|e| e.state.lock().unwrap().preferences.ech_routing_mode.clone())
        .unwrap_or_else(|| "smart_auto".to_string());
    if let Some((args, data_dir)) = crate::ech_desktop::windows_webview_proxy_args(&mode_pref) {
        builder = builder
            .data_directory(data_dir)
            .additional_browser_args(&args);
    } else {
        let data_dir = crate::legacy::lindo_home_dir().join("webview2-forum");
        let _ = std::fs::create_dir_all(&data_dir);
        builder = builder.data_directory(data_dir);
    }
    let host = app.clone();
    let load_host = app.clone();
    builder
        .on_navigation(move |url| {
            if !matches!(url.scheme(), "discourse" | "lindo")
                || !matches!(url.host_str(), Some("auth_redirect" | "qr-login"))
            {
                if window_label == BRIDGE_WINDOW_LABEL {
                    // `observe_main_document`'s `NavigationStarting` handler runs after `on_navigation`
                    // and resets per-document challenge state via `CHALLENGE.begin_document()` before
                    // observing challenge URLs, so track post-challenge navs and wake verifier here.
                    if !crate::platform_bridge::is_cloudflare_challenge_nav_url(url)
                        && CHALLENGE.seen()
                        && is_forum_host(url.host_str())
                    {
                        POST_CHALLENGE_NAVS.fetch_add(1, Ordering::Relaxed);
                    }
                    if is_forum_host(url.host_str()) {
                        if let Some(engine) =
                            host.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                        {
                            engine.notify_verify_event();
                        }
                    }
                }
                return true;
            }
            let left_site_window = window_label == BRIDGE_WINDOW_LABEL;
            if left_site_window {
                VERIFY_CANCELLED.store(true, Ordering::SeqCst);
            }
            if let Some(window) = host.get_webview_window(window_label) {
                if window_label == BROWSER_WINDOW_LABEL {
                    let _ = window.destroy();
                } else {
                    let _ = window.hide();
                    set_window_memory_low(&window, true);
                }
            }
            let app = host.clone();
            let raw = url.to_string();
            tauri::async_runtime::spawn(async move {
                if let Some(engine) = app.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>() {
                    let _ = engine.handle_window_redirect(&app, &raw, left_site_window).await;
                }
            });
            false
        })
        .on_page_load(move |_wv, payload| {
            if window_label != BRIDGE_WINDOW_LABEL {
                return;
            }
            match payload.event() {
                PageLoadEvent::Started => {
                    BRIDGE_LOADING.store(true, Ordering::Relaxed);
                    if is_forum_host(payload.url().host_str()) {
                        if let Some(engine) =
                            load_host.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                        {
                            engine.notify_verify_event();
                        }
                    }
                }
                PageLoadEvent::Finished => {
                    // Native completion owns the loading flag when an ID is available.
                    if NAVIGATION_ID.load(Ordering::Acquire) == 0 {
                        BRIDGE_LOADING.store(false, Ordering::Release);
                    }
                    if let Some(engine) =
                        load_host.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                    {
                        engine.notify_verify_event();
                    }
                }
            }
        })
}

fn cached_bridge_ua() -> &'static std::sync::Mutex<String> {
    CACHED_BRIDGE_UA.get_or_init(|| std::sync::Mutex::new(String::new()))
}

fn is_forum_host(host: Option<&str>) -> bool {
    let Some(h) = host else { return false };
    let lower = h.to_ascii_lowercase();
    lower == "linux.do" || lower.ends_with(".linux.do")
}

fn is_ecosystem_subdomain(clean_domain: &str) -> bool {
    matches!(
        clean_domain.to_ascii_lowercase().as_str(),
        "connect.linux.do"
            | "credit.linux.do"
            | "cdk.linux.do"
            | "hub.linux.do"
            | "lottery.linux.do"
    )
}

fn register_windows_url_protocols_once() {
    PROTOCOL_REGISTERED.get_or_init(|| {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        let Some(exe_str) = exe_path.to_str() else {
            return;
        };
        let cmd_val = format!("\"{}\" \"%1\"", exe_str);
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        for scheme in ["discourse", "lindo"] {
            let base_key = format!(r"HKCU\Software\Classes\{scheme}");
            let cmd_key = format!(r"{base_key}\shell\open\command");
            let _ = std::process::Command::new("reg")
                .args(["add", &base_key, "/ve", "/d", &format!("URL:{scheme} Protocol"), "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            let _ = std::process::Command::new("reg")
                .args(["add", &base_key, "/v", "URL Protocol", "/d", "", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            let _ = std::process::Command::new("reg")
                .args(["add", &cmd_key, "/ve", "/d", &cmd_val, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    });
}

static NAVIGATION_ID: AtomicU64 = AtomicU64::new(0);
static NAVIGATION_ERROR: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(NO_NAVIGATION_ERROR);

// These WebView2 events are top-level only. A superseded document must not finish a new navigation.
fn observe_main_document(wv: &WebviewWindow, app: &AppHandle) -> Result<(), String> {
    let app = app.clone();
    wv.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else { return };
        let mut token = 0;
        let started = NavigationStartingEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else { return Ok(()) };
            // If an earlier handler (e.g. Tauri `on_navigation` handling `discourse://` / `lindo://`)
            // already cancelled this navigation, `ContentLoading`/`NavigationCompleted` will never fire:
            // bail out cleanly instead of sticking `DOCUMENT_PENDING = true` for 300 seconds.
            let mut cancelled = windows_core::BOOL::default();
            if args.Cancel(&mut cancelled).is_ok() && cancelled.as_bool() {
                return Ok(());
            }
            let mut id = 0;
            args.NavigationId(&mut id)?;
            DOCUMENT_PENDING.store(true, Ordering::Release);
            CHALLENGE.begin_document();
            let mut uri = PWSTR::null();
            if args.Uri(&mut uri).is_ok() {
                let raw = take_pwstr(uri);
                if Url::parse(&raw)
                    .is_ok_and(|u| crate::platform_bridge::is_cloudflare_challenge_nav_url(&u))
                {
                    CHALLENGE.observe();
                }
            }
            NAVIGATION_ID.store(id, Ordering::Release);
            NAVIGATION_ERROR.store(NO_NAVIGATION_ERROR, Ordering::Release);
            MAIN_STATUS.store(0, Ordering::Release);
            BRIDGE_ORIGIN_404.store(false, Ordering::Relaxed);
            BRIDGE_LOADING.store(true, Ordering::Release);
            Ok(())
        }));
        let content = webview2_com::ContentLoadingEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut id = 0;
            args.NavigationId(&mut id)?;
            if id == NAVIGATION_ID.load(Ordering::Acquire) {
                DOCUMENT_PENDING.store(false, Ordering::Release);
            }
            Ok(())
        }));
        let completed = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else { return Ok(()) };
            let mut id = 0;
            args.NavigationId(&mut id)?;
            if NAVIGATION_ID.load(Ordering::Acquire) != id { return Ok(()); }
            let mut code = 0;
            if let Ok(details) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                let _ = details.HttpStatusCode(&mut code);
            }
            let mut ok = windows_core::BOOL::default();
            args.IsSuccess(&mut ok)?;
            if !ok.as_bool() && code <= 0 {
                let mut reason = COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
                args.WebErrorStatus(&mut reason)?;
                if reason != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                    NAVIGATION_ERROR.store(reason.0, Ordering::Release);
                    let recent = lindo_ech::proxy::recent_forum_proxy_stage().unwrap_or("none");
                    crate::bridge::emit_diag(
                        &app, "WARN", "NET", "WebView2Navigation", "主文档未收到 HTTP 响应",
                        Some(&format!("code={} recentForumProxy={recent}", reason.0)),
                    );
                }
            }
            // Completion can wake the verifier before the queued title-change callback.
            // Check the same top-level document before publishing its error status.
            if code >= 400 {
                if let Some(view) = sender {
                    let mut uri = PWSTR::null();
                    let mut title = PWSTR::null();
                    if view.Source(&mut uri).is_ok()
                        && Url::parse(&take_pwstr(uri)).is_ok_and(|u| crate::platform_bridge::is_verification_origin(&u))
                        && view.DocumentTitle(&mut title).is_ok()
                        && crate::platform_bridge::is_cloudflare_challenge_title(&take_pwstr(title))
                    {
                        CHALLENGE.observe();
                    }
                }
            }
            MAIN_STATUS.store(code.max(0) as u64, Ordering::Release);
            DOCUMENT_PENDING.store(false, Ordering::Release);
            BRIDGE_LOADING.store(false, Ordering::Release);
            if let Some(engine) = app.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>() {
                engine.notify_verify_event();
            }
            Ok(())
        }));
        if core.add_NavigationStarting(&started, &mut token).is_err() ||
            core.add_NavigationCompleted(&completed, &mut token).is_err() {
            log::warn!("WebView2 main navigation reporting unavailable");
        }
        let _ = core.add_ContentLoading(&content, &mut token);
    }).map_err(|e| e.to_string())
}

fn ensure_bridge_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
        return Ok(existing);
    }
    let init_url: Url = "about:blank"
        .parse()
        .map_err(|e| format!("Invalid init URL: {e}"))?;

    // Preserve genuine Edge WebView2 User-Agent and untouched document DOM (zero initialization scripts).
    let app_for_title = app.clone();
    let wv = configure_forum_webview(
        WebviewWindowBuilder::new(app, BRIDGE_WINDOW_LABEL, WebviewUrl::External(init_url)),
        app,
        BRIDGE_WINDOW_LABEL,
    )
        .on_document_title_changed(move |window, title| {
            if crate::platform_bridge::is_cloudflare_challenge_title(&title)
                && window.url().is_ok_and(|url| crate::platform_bridge::is_verification_origin(&url)) {
                CHALLENGE.observe();
                if let Some(engine) =
                    app_for_title.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                {
                    engine.notify_verify_event();
                }
            }
        })
        .title("linux.do · 安全验证与登录")
        .inner_size(680.0, 560.0)
        .min_inner_size(380.0, 400.0)
        .resizable(true)
        .visible(false)
        .center()
        .build()
        .map_err(|e| format!("无法初始化 WebView2 桥接实例: {e}"))?;

    observe_main_document(&wv, app)?;
    set_window_memory_low(&wv, true);

    wv.on_window_event({
        let wv_clone = wv.clone();
        let app_clone = app.clone();
        move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                VERIFY_CANCELLED.store(true, Ordering::SeqCst);
                let _ = wv_clone.hide();
                set_window_memory_low(&wv_clone, true);
                if let Some(engine) =
                    app_clone.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                {
                    engine.notify_verify_event();
                }
            }
        }
    });

    Ok(wv)
}

fn open_or_reuse_browser_window(
    app: &AppHandle,
    target_url: Url,
    dark: bool,
    compact: bool,
) -> Result<(), String> {
    let theme = if dark { Theme::Dark } else { Theme::Light };
    let (width, height, min_w, min_h) = if compact {
        (460.0, 680.0, 380.0, 520.0)
    } else {
        (1120.0, 780.0, 720.0, 520.0)
    };
    let initial_title = target_url.host_str().unwrap_or("linux.do").to_string();
    if let Some(existing) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        set_window_memory_low(&existing, false);
        let _ = existing.set_theme(Some(theme));
        let _ = existing.set_title(&initial_title);
        let _ = existing.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        let _ = existing.set_size(tauri::LogicalSize::new(width, height));
        let _ = existing.center();
        let _ = existing.navigate(target_url);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    // Allow `lindo-forum-browser` (Chat / Red Envelope / in-app forum web panel) to destroy cleanly when closed
    // so full Discourse SPAs never stay resident in hidden WebView2 renderer RAM.
    let new_win_app = app.clone();
    let _browser = configure_forum_webview(
        WebviewWindowBuilder::new(
            app,
            BROWSER_WINDOW_LABEL,
            WebviewUrl::External(target_url),
        ),
        app,
        BROWSER_WINDOW_LABEL,
    )
    .on_document_title_changed(|window, title| {
        let clean = title.trim();
        if !clean.is_empty() {
            let _ = window.set_title(clean);
        }
    })
    .on_new_window(move |url, _features| {
        if matches!(url.scheme(), "https" | "http") {
            // Dispatch asynchronously to avoid re-entrant WebView2 callback deadlocks on Windows.
            let host = new_win_app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(browser) = host.get_webview_window(BROWSER_WINDOW_LABEL) {
                    let _ = browser.navigate(url);
                }
            });
        }
        NewWindowResponse::Deny
    })
    .title(initial_title)
    .inner_size(width, height)
    .min_inner_size(min_w, min_h)
    .resizable(true)
    .theme(Some(theme))
    .center()
    .visible(true)
    .focused(true)
    .build()
    .map_err(|e| format!("无法打开内置浏览器窗口: {e}"))?;

    Ok(())
}

async fn eval_single_sync_with_timeout(
    wv: &WebviewWindow,
    js: String,
    limit: Duration,
) -> Result<String, String> {
    let (tx, rx) = oneshot::channel::<String>();
    let cell = std::sync::Mutex::new(Some(tx));
    wv.eval_with_callback(js, move |raw_json| {
        if let Ok(mut guard) = cell.lock() {
            if let Some(sender) = guard.take() {
                let _ = sender.send(raw_json);
            }
        }
    })
    .map_err(|e| format!("WebView2 脚本调用失败: {e}"))?;

    tokio::time::timeout(limit, rx)
        .await
        .map_err(|_| "WebView2 同步脚本读取超时".to_string())?
        .map_err(|_| "WebView2 回调通道已关闭".to_string())
}

async fn eval_single_sync(wv: &WebviewWindow, js: String) -> Result<String, String> {
    eval_single_sync_with_timeout(wv, js, Duration::from_secs(6)).await
}

async fn eval_async_promise(
    wv: &WebviewWindow,
    script: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let slot = format!("__lindo_r_{}", EVAL_SEQ.fetch_add(1, Ordering::Relaxed));
    let launch_js = build_win_async_launch_js(&slot, script, timeout_secs);

    wv.eval(launch_js)
        .map_err(|e| format!("WebView2 启动异步脚本失败: {e}"))?;

    poll_async_slot(wv, &slot, timeout_secs).await
}

async fn poll_async_slot(
    wv: &WebviewWindow,
    slot: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let poll_js = build_win_async_poll_js(slot);

    let deadline = Instant::now() + Duration::from_secs(timeout_secs.max(2));
    let mut delay_ms = 10u64;
    let mut last_poll_err: Option<String> = None;

    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        delay_ms = next_win_async_poll_delay_ms(delay_ms);

        let raw = match eval_single_sync(wv, poll_js.clone()).await {
            Ok(r) => {
                last_poll_err = None;
                r
            }
            Err(e) => {
                last_poll_err = Some(e);
                continue;
            }
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed == "null" || trimmed == "\"\"" {
            continue;
        }
        // `eval_with_callback` returns a JSON-encoded string of our `JSON.stringify(...)` payload
        let inner_json_str: String = match serde_json::from_str::<String>(trimmed) {
            Ok(s) => s,
            Err(_) => trimmed.to_string(),
        };
        if inner_json_str.is_empty() {
            continue;
        }
        let envelope: Value = match serde_json::from_str(&inner_json_str) {
            Ok(v) => v,
            Err(e) => {
                let _ = wv.eval(build_win_async_cancel_js(slot));
                return Err(format!("解析 WebView2 返回结果失败: {e}"));
            }
        };
        if envelope.get("ok").and_then(|b| b.as_bool()) == Some(true) {
            return Ok(envelope.get("value").cloned().unwrap_or(Value::Null));
        } else {
            let err_msg = envelope
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("WebView2 script execution failed");
            return Err(err_msg.to_string());
        }
    }

    let _ = wv.eval(build_win_async_cancel_js(slot));
    if let Some(err) = last_poll_err {
        Err(format!("WebView2 异步操作超时 ({err})"))
    } else {
        Err("WebView2 异步操作超时".to_string())
    }
}

fn purge_storage_auth_js(wv: &WebviewWindow) {
    let _ = wv.eval(
        r#"try {
  if (location.hostname === 'linux.do') {
    for (const k of ['authentication_data']) {
      try { localStorage.removeItem(k); } catch (_) {}
      try { sessionStorage.removeItem(k); } catch (_) {}
    }
  }
} catch (_) {}"#,
    );
}



#[derive(Debug, Clone, PartialEq, Eq)]
struct WinForumCookie {
    name: String,
    value: String,
    /// Exact raw WebView2 domain including leading dot (e.g. `".linux.do"` vs host-only `"linux.do"`).
    /// NEVER pass through `cookie::Cookie::domain()`, which strips the leading dot and breaks
    /// both `hostOnly` detection and WebView2 `DeleteCookie` for dot-prefixed domains!
    domain: String,
    path: String,
}

impl WinForumCookie {
    fn clean_domain(&self) -> &str {
        self.domain
            .strip_prefix('.')
            .unwrap_or(&self.domain)
            .trim_end_matches('.')
    }

    fn host_only(&self) -> bool {
        !self.domain.starts_with('.')
    }
}

unsafe fn extract_win32_cookie(ck: &ICoreWebView2Cookie) -> Result<WinForumCookie, String> {
    let mut name = PWSTR::null();
    ck.Name(&mut name)
        .map_err(|e| format!("读取 Cookie 名称失败: {e}"))?;
    let name = take_pwstr(name);

    let mut value = PWSTR::null();
    ck.Value(&mut value)
        .map_err(|e| format!("读取 Cookie 值失败: {e}"))?;
    let value = take_pwstr(value);

    let mut domain = PWSTR::null();
    ck.Domain(&mut domain)
        .map_err(|e| format!("读取 Cookie 域名失败: {e}"))?;
    let domain = take_pwstr(domain);

    let mut path = PWSTR::null();
    ck.Path(&mut path)
        .map_err(|e| format!("读取 Cookie 路径失败: {e}"))?;
    let path = take_pwstr(path);

    Ok(WinForumCookie {
        name,
        value,
        domain: if domain.is_empty() {
            "linux.do".to_string()
        } else {
            domain
        },
        path: if path.is_empty() {
            "/".to_string()
        } else {
            path
        },
    })
}

async fn with_cookie_manager_cookies<F>(
    wv: &WebviewWindow,
    uri: Option<&'static str>,
    op: F,
) -> Result<Vec<WinForumCookie>, String>
where
    F: FnOnce(&ICoreWebView2CookieManager, Vec<(WinForumCookie, ICoreWebView2Cookie)>) -> Result<Vec<WinForumCookie>, String>
        + Send
        + 'static,
{
    let (tx, rx) = oneshot::channel::<Result<Vec<WinForumCookie>, String>>();
    let tx_cell = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let op_cell = std::sync::Mutex::new(Some(op));

    wv.with_webview(move |platform_wv| {
        let send_err = |cell: &std::sync::Arc<std::sync::Mutex<Option<oneshot::Sender<Result<Vec<WinForumCookie>, String>>>>>, msg: String| {
            if let Ok(mut g) = cell.lock() {
                if let Some(sender) = g.take() {
                    let _ = sender.send(Err(msg));
                }
            }
        };

        let cookie_manager = unsafe {
            let core = match platform_wv.controller().CoreWebView2() {
                Ok(c) => c,
                Err(e) => {
                    send_err(&tx_cell, format!("获取 CoreWebView2 失败: {e}"));
                    return;
                }
            };
            let wv2: ICoreWebView2_2 = match core.cast() {
                Ok(v) => v,
                Err(e) => {
                    send_err(&tx_cell, format!("转换 ICoreWebView2_2 失败: {e}"));
                    return;
                }
            };
            match wv2.CookieManager() {
                Ok(cm) => cm,
                Err(e) => {
                    send_err(&tx_cell, format!("获取 WebView2 CookieManager 失败: {e}"));
                    return;
                }
            }
        };

        let uri_hstring = uri.map(HSTRING::from);
        let uri_pcwstr = uri_hstring
            .as_ref()
            .map(|h| PCWSTR::from_raw(h.as_ptr()))
            .unwrap_or(PCWSTR::null());

        let cm_for_cb = cookie_manager.clone();
        let tx_for_cb = std::sync::Arc::clone(&tx_cell);
        let op_for_cb = op_cell;

        let handler = GetCookiesCompletedHandler::create(Box::new(move |error_code, list| {
            let outcome: Result<Vec<WinForumCookie>, String> = (|| {
                error_code.map_err(|e| format!("读取 WebView2 Cookie 失败: {e}"))?;
                let mut raw_items = Vec::new();
                if let Some(list) = list {
                    unsafe {
                        let mut count = 0u32;
                        list.Count(&mut count)
                            .map_err(|e| format!("读取 Cookie 数量失败: {e}"))?;
                        raw_items.reserve(count as usize);
                        for idx in 0..count {
                            if let Ok(ck) = list.GetValueAtIndex(idx) {
                                if let Ok(meta) = extract_win32_cookie(&ck) {
                                    raw_items.push((meta, ck));
                                }
                            }
                        }
                    }
                }
                // A slow GetCookies can finish after the caller's deadline. Do not perform a
                // delayed deletion after the bridge has moved on to a new login or challenge.
                if !tx_for_cb.lock().ok().is_some_and(|g| g.as_ref().is_some_and(|tx| !tx.is_closed())) {
                    return Err("WebView2 Cookie 操作已取消".to_string());
                }
                let Some(cb) = op_for_cb.lock().ok().and_then(|mut g| g.take()) else {
                    return Err("WebView2 Cookie 回调已消耗".to_string());
                };
                cb(&cm_for_cb, raw_items)
            })();
            if let Ok(mut g) = tx_for_cb.lock() {
                if let Some(sender) = g.take() {
                    let _ = sender.send(outcome);
                }
            }
            Ok(())
        }));

        let call_res = unsafe { cookie_manager.GetCookies(uri_pcwstr, &handler) };

        if let Err(e) = call_res {
            send_err(&tx_cell, format!("调用 WebView2 GetCookies 失败: {e}"));
        }
    })
    .map_err(|e| format!("调度 WebView2 Cookie 操作失败: {e}"))?;

    tokio::time::timeout(Duration::from_secs(crate::platform_bridge::COOKIE_OPERATION_SECS), rx)
        .await
        .map_err(|_| "WebView2 Cookie 操作超时".to_string())?
        .map_err(|_| "WebView2 Cookie 回调通道已关闭".to_string())?
}

unsafe fn add_host_only_forum_cookie_win32(
    cm: &ICoreWebView2CookieManager,
    name: &str,
    value: &str,
    persistent: bool,
) -> Result<(), String> {
    let ck = cm
        .CreateCookie(
            &HSTRING::from(name),
            &HSTRING::from(value),
            &HSTRING::from("linux.do"),
            &HSTRING::from("/"),
        )
        .map_err(|e| format!("创建 WebView2 Cookie 失败: {e}"))?;
    let _ = ck.SetIsHttpOnly(true);
    let _ = ck.SetIsSecure(true);
    let _ = ck.SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX);
    if persistent {
        let expires = (chrono::Utc::now().timestamp() + 60 * 86_400) as f64;
        let _ = ck.SetExpires(expires);
    }
    cm.AddOrUpdateCookie(&ck)
        .map_err(|e| format!("写入 WebView2 Cookie 失败: {e}"))
}

async fn read_forum_cookies_native(wv: &WebviewWindow, check_clearance: bool) -> Result<Vec<WinForumCookie>, String> {
    // Verify deletion across the same paths as the sweep. Regular session sync remains root-only.
    let uri = (!check_clearance).then_some("https://linux.do/");
    with_cookie_manager_cookies(wv, uri, move |_cm, items| {
        Ok(items
            .into_iter()
            .map(|(meta, _)| meta)
            .filter(|c| if check_clearance {
                crate::platform_bridge::is_forum_clearance(&c.name, &c.domain)
            } else {
                is_forum_host(Some(c.clean_domain()))
            })
            .collect())
    })
    .await
}

pub(crate) async fn clear_connect_cookies_native(wv: &WebviewWindow) -> Result<(), String> {
    // Pass `None` (`PCWSTR::null()`) so WebView2 returns ALL profile cookies, including both
    // `connect.linux.do` host-only cookies AND dot-prefixed `.connect.linux.do` domain cookies.
    with_cookie_manager_cookies(wv, None, |cm, items| {
        for (meta, raw) in items {
            if is_ecosystem_subdomain(meta.clean_domain()) {
                unsafe {
                    cm.DeleteCookie(&raw)
                        .map_err(|e| format!("清理子域会话失败: {e}"))?;
                }
            }
        }
        Ok(Vec::new())
    })
    .await?;
    Ok(())
}

pub async fn native_call(
    app_opt: Option<&AppHandle>,
    method: &str,
    params: Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    let app = app_opt
        .cloned()
        .ok_or_else(|| "Tauri AppHandle 尚未就绪".to_string())?;

    match method {
        "init" => {
            VERIFY_CANCELLED.store(false, Ordering::SeqCst);
            CHALLENGE.begin_round();
            POST_CHALLENGE_NAVS.store(0, Ordering::Relaxed);
            register_windows_url_protocols_once();
            let wv = ensure_bridge_window(&app)?;
            purge_storage_auth_js(&wv);
            Ok(json!({}))
        }
        "resetAccountBrowser" => {
            if let Some(browser) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
                browser
                    .destroy()
                    .map_err(|e| format!("关闭旧账号网页失败: {e}"))?;
            }
            let store = ensure_bridge_window(&app)?;
            clear_connect_cookies_native(&store).await?;
            Ok(json!({}))
        }
        "openBrowser" => {
            let raw_url = params.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let parsed: Url = raw_url
                .parse()
                .map_err(|_| "无效的社区链接".to_string())?;
            if parsed.scheme() != "https" || !is_forum_host(parsed.host_str()) {
                return Err("仅允许在内置浏览器打开 linux.do 域名".to_string());
            }
            let dark = params.get("dark").and_then(|v| v.as_bool()).unwrap_or(true);
            let compact = params.get("compact").and_then(|v| v.as_bool()).unwrap_or(false);
            open_or_reuse_browser_window(&app, parsed, dark, compact)?;
            Ok(json!({}))
        }
        "show" => {
            let wv = ensure_bridge_window(&app)?;
            set_window_memory_low(&wv, false);
            VERIFY_CANCELLED.store(false, Ordering::SeqCst);
            let dark = params.get("dark").and_then(|v| v.as_bool()).unwrap_or(true);
            let login = params.get("login").and_then(|v| v.as_bool()).unwrap_or(false);
            let forum_connection = params.get("forumConnection").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = wv.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
            let _ = wv.set_title(if login { "登录 LINUX DO" } else { "安全确认" });
            let _ = wv.set_resizable(true);
            if login || forum_connection {
                let _ = wv.set_min_size(Some(tauri::LogicalSize::new(420.0, 460.0)));
                let _ = wv.set_size(tauri::LogicalSize::new(540.0, 620.0));
            } else {
                // Match macOS unclipped 480x380 verification window with ZERO DOM/CSS tampering on `/challenge`.
                let _ = wv.set_min_size(Some(tauri::LogicalSize::new(420.0, 340.0)));
                let _ = wv.set_size(tauri::LogicalSize::new(480.0, 380.0));
            }
            let _ = wv.unminimize();
            let _ = wv.center();
            let _ = wv.show();
            let _ = wv.set_focus();
            Ok(json!({}))
        }
        "hide" => {
            CHALLENGE.begin_round();
            POST_CHALLENGE_NAVS.store(0, Ordering::Relaxed);
            if let Some(wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
                wv.hide().map_err(|err| err.to_string())?;
                set_window_memory_low(&wv, true);
            }
            Ok(json!({}))
        }
        "status" => {
            let cancelled = VERIFY_CANCELLED.load(Ordering::SeqCst);
            let mut ua = cached_bridge_ua()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let loading = BRIDGE_LOADING.load(Ordering::Relaxed);
            let origin_404 = BRIDGE_ORIGIN_404.load(Ordering::Relaxed);
            let interactive_required = BRIDGE_INTERACTIVE.load(Ordering::Relaxed);

            // Cache navigator.userAgent once with a tight 1.2s bound so cold-start `status`
            // never outlives the caller's 5s `native_call` deadline and aborts verification.
            if ua.is_empty() {
                if let Some(wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
                    if let Ok(raw) = eval_single_sync_with_timeout(
                        &wv,
                        "navigator.userAgent || ''".to_string(),
                        Duration::from_millis(1200),
                    )
                    .await
                    {
                        let trimmed = raw.trim();
                        let parsed_ua: String = serde_json::from_str::<String>(trimmed)
                            .unwrap_or_else(|_| trimmed.trim_matches('"').to_string());
                        if !parsed_ua.is_empty() {
                            if let Ok(mut g) = cached_bridge_ua().lock() {
                                *g = parsed_ua.clone();
                            }
                            ua = parsed_ua;
                        }
                    }
                }
            }
            let pending = DOCUMENT_PENDING.load(Ordering::Acquire);
            let main_status = MAIN_STATUS.load(Ordering::Acquire);
            let nav_error = NAVIGATION_ERROR.load(Ordering::Acquire);
            let error = if nav_error == NO_NAVIGATION_ERROR {
                String::new()
            } else {
                crate::bridge::windows_navigation_notice(nav_error, lindo_ech::proxy::recent_forum_proxy_stage())
            };
            Ok(json!({
                "cancelled": cancelled,
                "loading": loading,
                "navigationErrorCode": nav_error,
                "error": error,
                "documentPending": pending,
                "mainFrameStatus": main_status,
                "mainFrameChallenge": CHALLENGE.protects_error(main_status),
                "origin404": origin_404,
                "interactiveRequired": interactive_required,
                "observedMainFrameChallenge": CHALLENGE.seen(),
                "userReloading": false,
                "reloadEpoch": RELOAD_EPOCH.load(Ordering::Relaxed),
                "postChallengeNavs": POST_CHALLENGE_NAVS.load(Ordering::Relaxed),
                "maskVisible": Value::Null,
                "maskMessage": "",
                "processTerminated": false,
                "bridgeUa": ua
            }))
        }
        "setDockBadge" => {
            let label = params.get("label").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(main_win) = app.get_webview_window("main") {
                let title = if label.is_empty() {
                    "Lindo".to_string()
                } else {
                    format!("Lindo ({label})")
                };
                let _ = main_win.set_title(&title);
            }
            Ok(json!({}))
        }
        "navigate" => {
            let wv = ensure_bridge_window(&app)?;
            VERIFY_CANCELLED.store(false, Ordering::SeqCst);
            BRIDGE_LOADING.store(true, Ordering::Relaxed);
            NAVIGATION_ID.store(u64::MAX, Ordering::Release);
            DOCUMENT_PENDING.store(true, Ordering::Release);
            NAVIGATION_ERROR.store(NO_NAVIGATION_ERROR, Ordering::Release);
            MAIN_STATUS.store(0, Ordering::Release);
            BRIDGE_ORIGIN_404.store(false, Ordering::Relaxed);
            BRIDGE_INTERACTIVE.store(false, Ordering::Relaxed);
            CHALLENGE.begin_round();
            POST_CHALLENGE_NAVS.store(0, Ordering::Relaxed);
            let raw_url = params.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let parsed: Url = raw_url
                .parse()
                .map_err(|_| "无效的跳转目标".to_string())?;
            let valid = (parsed.scheme() == "https" && is_forum_host(parsed.host_str()))
                || parsed.as_str() == "about:blank";
            if !valid {
                return Err("非法跳转域名".to_string());
            }
            wv.navigate(parsed)
                .map_err(|e| format!("WebView2 导航失败: {e}"))?;
            Ok(json!({}))
        }
        "evaluate" => {
            let wv = ensure_bridge_window(&app)?;
            let script = params.get("script").and_then(|v| v.as_str()).unwrap_or("null");
            let isolated = params
                .get("isolated")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let eval_res = if isolated {
                let slot = format!("__lindo_r_{}", EVAL_SEQ.fetch_add(1, Ordering::Relaxed));
                let sync_or_thenable_js = build_win_async_isolated_js(&slot, script, timeout_secs);
                let raw = eval_single_sync(&wv, sync_or_thenable_js).await?;
                let trimmed = raw.trim();
                let inner_json_str: String = match serde_json::from_str::<String>(trimmed) {
                    Ok(s) => s,
                    Err(_) => trimmed.to_string(),
                };
                let envelope: Value = serde_json::from_str(&inner_json_str)
                    .map_err(|e| format!("解析 WebView2 返回结果失败: {e}"))?;
                if envelope.get("pendingPromise").and_then(|b| b.as_bool()) == Some(true) {
                    poll_async_slot(&wv, &slot, timeout_secs).await
                } else if envelope.get("ok").and_then(|b| b.as_bool()) == Some(true) {
                    Ok(envelope.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    Err(envelope
                        .get("error")
                        .and_then(|e| e.as_str())
                        .unwrap_or("WebView2 script execution failed")
                        .to_string())
                }
            } else {
                eval_async_promise(&wv, script, timeout_secs).await
            };
            if let Ok(ref val) = eval_res {
                if val.get("challenge").and_then(|v| v.as_bool()) == Some(true) {
                    CHALLENGE.observe();
                }
                if val.get("origin404").and_then(|v| v.as_bool()) == Some(true) {
                    BRIDGE_ORIGIN_404.store(true, Ordering::Relaxed);
                }
            }
            eval_res
        }
        "cookies" => {
            let wv = ensure_bridge_window(&app)?;
            let list = read_forum_cookies_native(&wv, params["checkClearance"] == true).await?;
            let out: Vec<Value> = list
                .into_iter()
                .map(|c| {
                    let host_only = c.host_only();
                    json!({
                        "name": c.name,
                        "value": c.value,
                        "domain": c.domain,
                        "path": c.path,
                        "hostOnly": host_only
                    })
                })
                .collect();
            Ok(json!({ "cookies": out }))
        }
        "setCookies" => {
            let wv = ensure_bridge_window(&app)?;
            let incoming = params
                .get("cookies")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            // Site-owned Cloudflare cookies remain 100% managed by WebView2's native store; never delete or synthesize them.
            let target_pairs: Vec<(String, String)> = incoming
                .iter()
                .filter_map(|i| {
                    let name = i.get("name")?.as_str()?;
                    let val = i.get("value")?.as_str()?;
                    if val.is_empty() || !matches!(name, "_t" | "_forum_session") {
                        None
                    } else {
                        Some((name.to_string(), val.to_string()))
                    }
                })
                .collect();

            let target_names: std::collections::HashSet<String> =
                target_pairs.iter().map(|(n, _)| n.clone()).collect();
            if target_names.is_empty() {
                return Ok(json!({}));
            }

            // Enumerate all profile cookies (`None`) so both host-only `linux.do` and dot-prefixed
            // `.linux.do` variants across any path are cleanly deleted before writing fresh host-only cookies.
            with_cookie_manager_cookies(&wv, None, move |cm, items| {
                for (meta, raw) in items {
                    if meta.clean_domain().eq_ignore_ascii_case("linux.do")
                        && target_names.contains(&meta.name)
                    {
                        unsafe {
                            let _ = cm.DeleteCookie(&raw);
                        }
                    }
                }
                for (name, val) in target_pairs {
                    let persistent = name == "_t";
                    unsafe {
                        if let Err(err) = add_host_only_forum_cookie_win32(cm, &name, &val, persistent) {
                            log::warn!("[win_webview_bridge] setCookies failed for {name}: {err}");
                            return Err(err);
                        }
                    }
                }
                Ok(Vec::new())
            })
            .await?;
            Ok(json!({}))
        }
        "sweepAuthCookies" => {
            let wv = ensure_bridge_window(&app)?;
            let mode = params
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or("dedupe")
                .to_string();
            if mode == "clear" {
                purge_storage_auth_js(&wv);
            }
            let preferred_t = params
                .get("preferredT")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            if mode == "clear" {
                with_cookie_manager_cookies(&wv, None, move |cm, items| {
                    for (meta, raw) in items {
                        if is_forum_host(Some(meta.clean_domain()))
                            && matches!(
                                meta.name.as_str(),
                                "_t" | "_forum_session" | "authentication_data" | "_rt"
                            )
                        {
                            unsafe {
                                let _ = cm.DeleteCookie(&raw);
                            }
                        }
                    }
                    Ok(Vec::new())
                })
                .await?;
                return Ok(json!({ "cleared": true }));
            }

            // Strictly deduplicate Discourse `_t` / `_forum_session` when needed (including dot-prefixed `.linux.do`
            // and any non-root paths); never touch `cf_clearance`!
            let swept_marker = with_cookie_manager_cookies(
                &wv,
                None,
                move |cm, items| {
                    let mut t_variants = Vec::new();
                    let mut fs_variants = Vec::new();
                    for (meta, raw) in items {
                        if !meta.clean_domain().eq_ignore_ascii_case("linux.do") {
                            continue;
                        }
                        if meta.name == "_t" && !meta.value.is_empty() {
                            t_variants.push((meta, raw));
                        } else if meta.name == "_forum_session" && !meta.value.is_empty() {
                            fs_variants.push((meta, raw));
                        }
                    }

                    let t_needs =
                        t_variants.len() > 1 || t_variants.iter().any(|(m, _)| !m.host_only());
                    let fs_needs =
                        fs_variants.len() > 1 || fs_variants.iter().any(|(m, _)| !m.host_only());

                    if !t_needs && !fs_needs {
                        return Ok(Vec::new());
                    }

                    let winner_t = if t_needs {
                        t_variants
                            .iter()
                            .find(|(m, _)| !preferred_t.is_empty() && m.value == preferred_t)
                            .or_else(|| t_variants.iter().rev().find(|(m, _)| m.host_only()))
                            .or_else(|| t_variants.last())
                            .map(|(m, _)| m.value.clone())
                    } else {
                        None
                    };

                    let winner_fs = if fs_needs {
                        fs_variants
                            .iter()
                            .rev()
                            .find(|(m, _)| m.host_only())
                            .or_else(|| fs_variants.last())
                            .map(|(m, _)| m.value.clone())
                    } else {
                        None
                    };

                    if t_needs {
                        for (_, raw) in t_variants {
                            unsafe {
                                let _ = cm.DeleteCookie(&raw);
                            }
                        }
                    }
                    if fs_needs {
                        for (_, raw) in fs_variants {
                            unsafe {
                                let _ = cm.DeleteCookie(&raw);
                            }
                        }
                    }
                    if let Some(wt) = winner_t {
                        unsafe {
                            if let Err(err) = add_host_only_forum_cookie_win32(cm, "_t", &wt, true) {
                                log::warn!("[win_webview_bridge] sweepAuthCookies failed restoring _t: {err}");
                                return Err(err);
                            }
                        }
                    }
                    if let Some(wfs) = winner_fs {
                        unsafe {
                            if let Err(err) =
                                add_host_only_forum_cookie_win32(cm, "_forum_session", &wfs, false)
                            {
                                log::warn!(
                                    "[win_webview_bridge] sweepAuthCookies failed restoring _forum_session: {err}"
                                );
                                return Err(err);
                            }
                        }
                    }
                    Ok(vec![WinForumCookie {
                        name: "swept".to_string(),
                        value: "1".to_string(),
                        domain: "linux.do".to_string(),
                        path: "/".to_string(),
                    }])
                },
            )
            .await?;
            Ok(json!({ "swept": !swept_marker.is_empty() }))
        }
        "clearCookies" | "deleteCookie" | "clearForumClearance" => {
            let wv = ensure_bridge_window(&app)?;
            let is_clear_all = method == "clearCookies";
            let clearance_only = method == "clearForumClearance";
            let target_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            // Enumerate all profile cookies (`None`) and filter by `is_forum_host` so dot-prefixed
            // `.linux.do`, `.connect.linux.do`, `connect.linux.do`, and non-root paths are all deleted cleanly.
            with_cookie_manager_cookies(&wv, None, move |cm, items| {
                for (meta, raw) in items {
                    if clearance_only {
                        if crate::platform_bridge::is_forum_clearance(&meta.name, &meta.domain) {
                            unsafe { cm.DeleteCookie(&raw).map_err(|e| format!("清理旧版验证 Cookie 失败: {e}"))?; }
                        }
                    } else if is_forum_host(Some(meta.clean_domain()))
                        && (is_clear_all || meta.name == target_name)
                    {
                        unsafe {
                            let _ = cm.DeleteCookie(&raw);
                        }
                    }
                }
                Ok(Vec::new())
            })
            .await?;
            Ok(json!({}))
        }
        "setVerifyMask" => {
            // Never inject overlay DOM nodes into Cloudflare `/challenge` documents on Windows WebView2:
            // keep the Turnstile document 100% authentic and untouched.
            Ok(json!({}))
        }
        _ => Err(format!("Unsupported bridge command: {method}")),
    }
}
