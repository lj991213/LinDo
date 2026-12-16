#![cfg(target_os = "linux")]

use cookie::SameSite;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;
use url::Url;

const BRIDGE_WINDOW_LABEL: &str = "lindo-bridge-host";
const BROWSER_WINDOW_LABEL: &str = "lindo-forum-browser";
const ISOLATED_WORLD_NAME: &str = "lindo_isolated";

const FORUM_ECH_PINNED_HOSTS: [&str; 17] = [
    "linux.do",
    "www.linux.do",
    "connect.linux.do",
    "cdk.linux.do",
    "credit.linux.do",
    "hub.linux.do",
    "lottery.linux.do",
    "wiki.linux.do",
    "ldstatic.com",
    "cdn.ldstatic.com",
    "cdn1.ldstatic.com",
    "cdn2.ldstatic.com",
    "cdn3.ldstatic.com",
    "cdn4.ldstatic.com",
    "cdn5.ldstatic.com",
    "idcflare.com",
    "www.idcflare.com",
];

static ACTIVE_PROXY_PORT: AtomicU16 = AtomicU16::new(0);
static VERIFY_CANCELLED: AtomicBool = AtomicBool::new(false);
static MAIN_STATUS: AtomicU64 = AtomicU64::new(0);
static DOCUMENT_PENDING: AtomicBool = AtomicBool::new(false);
static BRIDGE_LOADING: AtomicBool = AtomicBool::new(false);
static BRIDGE_ORIGIN_404: AtomicBool = AtomicBool::new(false);
static BRIDGE_INTERACTIVE: AtomicBool = AtomicBool::new(false);
static CHALLENGE: crate::platform_bridge::DocumentChallenge = crate::platform_bridge::DocumentChallenge::new();
static POST_CHALLENGE_NAVS: AtomicU64 = AtomicU64::new(0);
static EVAL_SEQ: AtomicU64 = AtomicU64::new(1);
static RELOAD_EPOCH: AtomicU64 = AtomicU64::new(0);
static PROTOCOL_REGISTERED: OnceLock<()> = OnceLock::new();
static CACHED_BRIDGE_UA: OnceLock<std::sync::Mutex<String>> = OnceLock::new();
static BRIDGE_LAST_ERROR: OnceLock<std::sync::Mutex<String>> = OnceLock::new();
static DYNAMIC_PINNED_HOSTS: OnceLock<std::sync::Mutex<(u16, std::collections::HashSet<String>)>> =
    OnceLock::new();

fn dynamic_pinned_hosts() -> &'static std::sync::Mutex<(u16, std::collections::HashSet<String>)> {
    DYNAMIC_PINNED_HOSTS.get_or_init(|| std::sync::Mutex::new((0, std::collections::HashSet::new())))
}

fn register_linux_url_protocols_once() {
    PROTOCOL_REGISTERED.get_or_init(|| {
        std::thread::spawn(|| {
            let Some(data_dir) = dirs::data_local_dir()
                .or_else(|| dirs::home_dir().map(|h| h.join(".local/share")))
            else {
                return;
            };
            let apps_dir = data_dir.join("applications");
            let local_desktop = apps_dir.join("lindo-url-handler.desktop");

            let system_installed = [
                "/usr/share/applications/Lindo.desktop",
                "/usr/share/applications/lindo.desktop",
                "/usr/share/applications/lindo-desktop.desktop",
            ]
            .iter()
            .any(|p| std::path::Path::new(p).exists())
                || apps_dir.join("lindo.desktop").exists()
                || apps_dir.join("Lindo.desktop").exists();

            if system_installed {
                if local_desktop.exists() {
                    let _ = std::fs::remove_file(&local_desktop);
                    let _ = std::process::Command::new("update-desktop-database")
                        .arg("-q")
                        .arg(&apps_dir)
                        .status();
                }
                return;
            }

            let exe_path = std::env::var_os("APPIMAGE")
                .map(std::path::PathBuf::from)
                .filter(|p| p.exists())
                .or_else(|| std::env::current_exe().ok());
            let Some(exe) = exe_path else {
                return;
            };
            let Some(exe_str) = exe.to_str() else {
                return;
            };
            if std::fs::create_dir_all(&apps_dir).is_err() {
                return;
            }
            let escaped_exec = exe_str.replace('\\', "\\\\").replace('"', "\\\"");
            let content = format!(
                "[Desktop Entry]\n\
                 Type=Application\n\
                 Name=Lindo\n\
                 Exec=\"{escaped_exec}\" %u\n\
                 Terminal=false\n\
                 NoDisplay=true\n\
                 MimeType=x-scheme-handler/discourse;x-scheme-handler/lindo;\n"
            );
            if std::fs::write(&local_desktop, content).is_ok() {
                let _ = std::process::Command::new("xdg-mime")
                    .args([
                        "default",
                        "lindo-url-handler.desktop",
                        "x-scheme-handler/discourse",
                        "x-scheme-handler/lindo",
                    ])
                    .status();
                let _ = std::process::Command::new("update-desktop-database")
                    .arg("-q")
                    .arg(&apps_dir)
                    .status();
            }
        });
    });
}

fn bridge_last_error() -> &'static std::sync::Mutex<String> {
    BRIDGE_LAST_ERROR.get_or_init(|| std::sync::Mutex::new(String::new()))
}

fn set_bridge_last_error(msg: &str) {
    if let Ok(mut g) = bridge_last_error().lock() {
        *g = msg.to_string();
    }
}

fn get_bridge_last_error() -> String {
    bridge_last_error()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn cached_bridge_ua() -> &'static std::sync::Mutex<String> {
    CACHED_BRIDGE_UA.get_or_init(|| std::sync::Mutex::new(String::new()))
}

fn is_forum_host(host: Option<&str>) -> bool {
    let Some(h) = host else { return false };
    let lower = h.to_ascii_lowercase();
    lower == "linux.do" || lower.ends_with(".linux.do")
}

fn is_auth_redirect_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "discourse" | "lindo")
}

fn apply_proxy_and_certs_on_inner(inner: &webkit2gtk::WebView, port: u16) {
    use webkit2gtk::{
        NetworkProxyMode, NetworkProxySettings, WebContextExt, WebViewExt, WebsiteDataManagerExt,
    };

    if port == 0 {
        if let Some(dm) = inner.website_data_manager() {
            dm.set_network_proxy_settings(NetworkProxyMode::Default, None);
        }
        if let Some(ctx_dm) = inner.context().and_then(|c| c.website_data_manager()) {
            ctx_dm.set_network_proxy_settings(NetworkProxyMode::Default, None);
        }
    } else {
        let proxy_uri = format!("http://127.0.0.1:{port}");
        let ignore = ["127.0.0.1", "localhost"];
        if let Some(dm) = inner.website_data_manager() {
            let mut settings = NetworkProxySettings::new(Some(&proxy_uri), &ignore);
            dm.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut settings));
        }
        if let Some(ctx) = inner.context() {
            if let Some(ctx_dm) = ctx.website_data_manager() {
                let mut settings = NetworkProxySettings::new(Some(&proxy_uri), &ignore);
                ctx_dm.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut settings));
            }
            for host in FORUM_ECH_PINNED_HOSTS {
                if let Some(pem) = lindo_ech::mint_active_gateway_leaf_pem(host) {
                    if let Ok(tls_cert) = gio::TlsCertificate::from_pem(&pem) {
                        ctx.allow_tls_certificate_for_host(&tls_cert, host);
                    }
                }
            }
        }
    }
}

/// Live-switches WebKitGTK's proxy configuration across all forum WebViews (1:1 with macOS `WKWebsiteDataStore`).
/// `port == 0` routes WebKitGTK directly through OS / TUN (`NetworkProxyMode::Default`);
/// `port > 0` routes WebKitGTK through the local ECH gateway (`http://127.0.0.1:{port}`).
pub fn set_webkit_proxy_port(port: u16) {
    let prev = ACTIVE_PROXY_PORT.swap(port, Ordering::SeqCst);
    if prev != port {
        if let Ok(mut g) = dynamic_pinned_hosts().lock() {
            g.0 = port;
            g.1.clear();
        }
    }
    let Some(app) = crate::bridge::global_app_handle() else {
        return;
    };
    for label in [BRIDGE_WINDOW_LABEL, BROWSER_WINDOW_LABEL] {
        if let Some(wv) = app.get_webview_window(label) {
            let _ = wv.with_webview(move |platform_wv| {
                let inner = platform_wv.inner();
                apply_proxy_and_certs_on_inner(&inner, port);
            });
        }
    }
}

/// Ensures any dynamically encountered `should_mitm_host` subdomain (e.g., future `cdn9.ldstatic.com`)
/// has its local gateway leaf certificate pinned on WebKitGTK's `WebContext` BEFORE subresource `fetch()`.
pub async fn ensure_host_cert_pinned_for_url(raw_url: &str) {
    let port = ACTIVE_PROXY_PORT.load(Ordering::SeqCst);
    if port == 0 {
        return;
    }
    let Ok(parsed) = Url::parse(raw_url) else {
        return;
    };
    let Some(raw_host) = parsed.host_str() else {
        return;
    };
    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || FORUM_ECH_PINNED_HOSTS.contains(&host.as_str()) {
        return;
    }
    {
        if let Ok(mut g) = dynamic_pinned_hosts().lock() {
            if g.0 != port {
                g.0 = port;
                g.1.clear();
            }
            if g.1.contains(&host) {
                return;
            }
        }
    }
    let Some(pem) = lindo_ech::mint_active_gateway_leaf_pem(&host) else {
        return;
    };
    let Some(app) = crate::bridge::global_app_handle() else {
        return;
    };
    let Some(wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) else {
        return;
    };
    let host_for_gtk = host.clone();
    let (tx, rx) = oneshot::channel::<bool>();
    let scheduled = wv.with_webview(move |platform_wv| {
        use webkit2gtk::{WebContextExt, WebViewExt};
        let mut pinned = false;
        if let (Ok(tls_cert), Some(ctx)) = (
            gio::TlsCertificate::from_pem(&pem),
            platform_wv.inner().context(),
        ) {
            ctx.allow_tls_certificate_for_host(&tls_cert, &host_for_gtk);
            pinned = true;
        }
        let _ = tx.send(pinned);
    });
    if scheduled.is_ok() {
        if let Ok(Ok(true)) = tokio::time::timeout(Duration::from_secs(2), rx).await {
            if let Ok(mut g) = dynamic_pinned_hosts().lock() {
                if g.0 == port {
                    g.1.insert(host);
                }
            }
        }
    }
}

fn install_linux_webview_hooks(wv: &WebviewWindow, app: &AppHandle, is_bridge_host: bool) {
    let main_wv_opt = if is_bridge_host {
        app.get_webview_window("main")
    } else {
        None
    };
    let app_for_events = app.clone();
    let initial_port = ACTIVE_PROXY_PORT.load(Ordering::SeqCst);

    let _ = wv.with_webview(move |platform_wv| {
        use gio::prelude::TlsCertificateExt;
        use glib::Cast;
        use gtk::prelude::{GtkWindowExt, WidgetExt};
        use webkit2gtk::{
            CookieAcceptPolicy, CookieManagerExt, LoadEvent, SettingsExt,
            UserContentInjectedFrames, UserContentManagerExt, UserStyleLevel, UserStyleSheet,
            WebContextExt, WebViewExt, WebsiteDataManagerExt,
        };

        let inner = platform_wv.inner();

        if let Some(settings) = WebViewExt::settings(&inner) {
            if let Some(ua_gstr) = settings.user_agent() {
                let ua_str = ua_gstr.as_str().trim();
                if !ua_str.is_empty() {
                    if let Ok(mut g) = cached_bridge_ua().lock() {
                        if g.is_empty() {
                            *g = ua_str.to_string();
                        }
                    }
                }
            }
        }

        if let Some(cm) = inner
            .website_data_manager()
            .and_then(|dm| dm.cookie_manager())
        {
            // Allow Cloudflare Turnstile cross-origin iframe (`challenges.cloudflare.com`) cookies
            cm.set_accept_policy(CookieAcceptPolicy::Always);
        }

        apply_proxy_and_certs_on_inner(&inner, initial_port);

        if !is_bridge_host {
            if let Some(ucm) = inner.user_content_manager() {
                let sheet = UserStyleSheet::new(
                    crate::platform_bridge::LINUX_CONNECT_WEBKIT_FIX_CSS,
                    UserContentInjectedFrames::TopFrame,
                    UserStyleLevel::User,
                    crate::platform_bridge::LINUX_CONNECT_STYLE_ALLOW_LIST,
                    &[],
                );
                ucm.add_style_sheet(&sheet);
            }
        }

        if is_bridge_host {
            if let Some(bridge_top) = inner
                .toplevel()
                .and_then(|w| w.downcast::<gtk::Window>().ok())
            {
                bridge_top.set_type_hint(gtk::gdk::WindowTypeHint::Dialog);
                if let Some(main_wv) = main_wv_opt {
                    if let Ok(main_top) = main_wv.gtk_window() {
                        bridge_top.set_transient_for(Some(&main_top));
                    }
                }
            }
        }

        inner.connect_load_failed_with_tls_errors(|web_view, failing_uri, cert, _errors| {
            let Ok(parsed) = Url::parse(failing_uri) else {
                return false;
            };
            let Some(host) = parsed.host_str() else {
                return false;
            };
            let Some(der_bytes) = cert.certificate() else {
                return false;
            };
            if !lindo_ech::verify_leaf_der(&der_bytes, host) {
                return false;
            }
            if let Some(ctx) = web_view.context() {
                ctx.allow_tls_certificate_for_host(cert, host);
                web_view.load_uri(failing_uri);
                return true;
            }
            false
        });

        if is_bridge_host {
            // Read the URI on the same WebKit object that delivered the title.
            let app_title = app_for_events.clone();
            inner.connect_title_notify(move |view| {
                if view.title().is_some_and(|t| crate::platform_bridge::is_cloudflare_challenge_title(&t))
                    && view.uri().and_then(|s| Url::parse(&s).ok())
                        .is_some_and(|url| crate::platform_bridge::is_verification_origin(&url))
                {
                    CHALLENGE.observe();
                    if let Some(eng) = app_title.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>() {
                        eng.notify_verify_event();
                    }
                }
            });
            let app_load = app_for_events.clone();
            inner.connect_load_changed(move |web_view, event| match event {
                LoadEvent::Started => {
                    DOCUMENT_PENDING.store(true, Ordering::Release);
                    CHALLENGE.begin_document();
                    if web_view
                        .uri()
                        .and_then(|s| Url::parse(&s).ok())
                        .is_some_and(|u| crate::platform_bridge::is_cloudflare_challenge_nav_url(&u))
                    {
                        CHALLENGE.observe();
                    }
                    MAIN_STATUS.store(0, Ordering::Release);
                    BRIDGE_ORIGIN_404.store(false, Ordering::Relaxed);
                    BRIDGE_LOADING.store(true, Ordering::Relaxed);
                    set_bridge_last_error("");
                    if CHALLENGE.seen() {
                        POST_CHALLENGE_NAVS.fetch_add(1, Ordering::Relaxed);
                    }
                }
                LoadEvent::Committed => {
                    use webkit2gtk::{WebResourceExt, URIResponseExt};
                    if let Some(response) = web_view.main_resource().and_then(|r| r.response()) {
                        if response.uri() == web_view.uri() {
                            let forum = response.uri().and_then(|s| Url::parse(&s).ok())
                                .is_some_and(|url| crate::platform_bridge::is_verification_origin(&url));
                            if forum && response.http_headers().and_then(|h| h.one("cf-mitigated"))
                                .is_some_and(|value| value.trim().eq_ignore_ascii_case("challenge"))
                            {
                                CHALLENGE.observe();
                            }
                            MAIN_STATUS.store(response.status_code() as u64, Ordering::Release);
                        }
                    }
                    DOCUMENT_PENDING.store(false, Ordering::Release);
                    if let Some(eng) =
                        app_load.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                    {
                        eng.notify_verify_event();
                    }
                }
                LoadEvent::Finished => {
                    BRIDGE_LOADING.store(false, Ordering::Relaxed);
                    if let Some(eng) =
                        app_load.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                    {
                        eng.notify_verify_event();
                    }
                }
                _ => {}
            });

            let app_fail = app_for_events.clone();
            inner.connect_load_failed(move |web_view, _event, failing_uri, err| {
                let is_superseded = web_view.uri().is_some_and(|u| u.as_str() != failing_uri);
                if err.matches(webkit2gtk::NetworkError::Cancelled) {
                    if !is_superseded {
                        DOCUMENT_PENDING.store(false, Ordering::Release);
                        BRIDGE_LOADING.store(false, Ordering::Relaxed);
                    }
                    return false;
                }
                if is_superseded {
                    return false;
                }
                DOCUMENT_PENDING.store(false, Ordering::Release);
                BRIDGE_LOADING.store(false, Ordering::Relaxed);
                set_bridge_last_error(&format!("WebKitGTK 导航失败 ({:?})", err.domain()));
                if let Some(eng) =
                    app_fail.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                {
                    eng.notify_verify_event();
                }
                false
            });


        }
    });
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
    crate::ech_desktop::ensure_linux_ech_reconciled(&mode_pref);

    let data_dir = crate::legacy::lindo_home_dir().join("webkitgtk-forum");
    let _ = std::fs::create_dir_all(&data_dir);
    builder = builder.data_directory(data_dir);

    let app_for_nav = app.clone();
    builder = builder.on_navigation(move |nav_url| {
        if is_auth_redirect_scheme(nav_url) {
            let raw = nav_url.as_str().to_string();
            let app_clone = app_for_nav.clone();
            let left_site_window = window_label == BRIDGE_WINDOW_LABEL;
            if left_site_window { VERIFY_CANCELLED.store(true, Ordering::SeqCst); }
            if let Some(window) = app_for_nav.get_webview_window(window_label) {
                let _ = window.hide();
                if !left_site_window {
                    let _ = window.with_webview(|platform_wv| {
                        use webkit2gtk::WebViewExt;
                        let inner = platform_wv.inner();
                        inner.stop_loading();
                        inner.load_uri("about:blank");
                    });
                }
            }
            tauri::async_runtime::spawn(async move {
                if let Some(eng) = app_clone.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>() {
                    let _ = eng.handle_window_redirect(&app_clone, &raw, left_site_window).await;
                }
            });
            return false;
        }
        if window_label == BRIDGE_WINDOW_LABEL
            && crate::platform_bridge::is_cloudflare_challenge_nav_url(nav_url)
        {
            CHALLENGE.observe();
        }
        true
    });
    builder
}

fn ensure_bridge_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
        return Ok(existing);
    }
    let init_url: Url = "about:blank"
        .parse()
        .map_err(|e| format!("Invalid blank URL: {e}"))?;

    let wv = configure_forum_webview(
        WebviewWindowBuilder::new(app, BRIDGE_WINDOW_LABEL, WebviewUrl::External(init_url)),
        app,
        BRIDGE_WINDOW_LABEL,
    )
    .title("安全确认")
    .inner_size(480.0, 380.0)
    .min_inner_size(380.0, 340.0)
    .resizable(false)
    .visible(false)
    .center()
    .build()
    .map_err(|e| format!("无法初始化 WebKitGTK 桥接实例: {e}"))?;
    install_linux_webview_hooks(&wv, app, true);

    wv.on_window_event({
        let wv_clone = wv.clone();
        let app_clone = app.clone();
        move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !crate::EXPLICIT_QUIT_REQUESTED.load(Ordering::SeqCst) {
                    api.prevent_close();
                    VERIFY_CANCELLED.store(true, Ordering::SeqCst);
                    let _ = wv_clone.hide();
                    if let Some(eng) =
                        app_clone.try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
                    {
                        eng.notify_verify_event();
                    }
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
    let mode_pref = app
        .try_state::<std::sync::Arc<crate::bridge::BridgeEngine>>()
        .map(|e| e.state.lock().unwrap().preferences.ech_routing_mode.clone())
        .unwrap_or_else(|| "smart_auto".to_string());
    crate::ech_desktop::ensure_linux_ech_reconciled(&mode_pref);
    let cur_port = ACTIVE_PROXY_PORT.load(Ordering::SeqCst);

    if let Some(existing) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        let _ = existing.set_theme(Some(theme));
        let _ = existing.set_title(&initial_title);
        let _ = existing.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        let _ = existing.set_size(tauri::LogicalSize::new(width, height));
        let _ = existing.center();
        let target_str = target_url.as_str().to_string();
        let _ = existing.with_webview(move |platform_wv| {
            use webkit2gtk::WebViewExt;
            let inner = platform_wv.inner();
            apply_proxy_and_certs_on_inner(&inner, cur_port);
            inner.load_uri(&target_str);
        });
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let blank_url: Url = "about:blank"
        .parse()
        .map_err(|e| format!("Invalid blank URL: {e}"))?;
    let new_win_app = app.clone();
    let browser = configure_forum_webview(
        WebviewWindowBuilder::new(app, BROWSER_WINDOW_LABEL, WebviewUrl::External(blank_url)),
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
    install_linux_webview_hooks(&browser, app, false);
    let _ = browser.navigate(target_url);

    browser.on_window_event({
        let b_clone = browser.clone();
        move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !crate::EXPLICIT_QUIT_REQUESTED.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = b_clone.hide();
                    // Unload closed in-app Chat / Red Envelope / Connect SPAs so hidden WebKitGTK processes stop burning CPU.
                    let _ = b_clone.with_webview(|platform_wv| {
                        use webkit2gtk::WebViewExt;
                        let inner = platform_wv.inner();
                        inner.stop_loading();
                        inner.load_uri("about:blank");
                    });
                }
            }
        }
    });

    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LinuxForumCookie {
    name: String,
    value: String,
    /// Exact domain as stored by libsoup (`".linux.do"` for domain cookies, `"linux.do"` for host-only cookies).
    /// NEVER pass through `cookie::Cookie::domain()`, which strips the leading `.`!
    domain: String,
    path: String,
    http_only: bool,
    secure: bool,
    same_site: SameSite,
    expires_unix: Option<i64>,
    max_age_secs: i32,
}

impl LinuxForumCookie {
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

fn is_connect_cookie_domain(domain: &str) -> bool {
    domain
        .strip_prefix('.')
        .unwrap_or(domain)
        .trim_end_matches('.')
        .eq_ignore_ascii_case("connect.linux.do")
}

fn is_ecosystem_subdomain_cookie(domain: &str) -> bool {
    if is_connect_cookie_domain(domain) {
        return true;
    }
    let clean = domain
        .strip_prefix('.')
        .unwrap_or(domain)
        .trim_end_matches('.')
        .to_ascii_lowercase();
    matches!(
        clean.as_str(),
        "credit.linux.do" | "cdk.linux.do" | "hub.linux.do" | "lottery.linux.do"
    )
}

fn soup_to_linux_cookie(mut sc: soup::Cookie) -> LinuxForumCookie {
    let name = sc.name().map(|n| n.to_string()).unwrap_or_default();
    let value = sc.value().map(|v| v.to_string()).unwrap_or_default();
    let domain = sc
        .domain()
        .map(|d| d.to_string())
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| "linux.do".to_string());
    let path = sc
        .path()
        .map(|p| p.to_string())
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "/".to_string());
    let same_site = match sc.same_site_policy() {
        soup::SameSitePolicy::Lax => SameSite::Lax,
        soup::SameSitePolicy::Strict => SameSite::Strict,
        _ => SameSite::None,
    };
    let expires_unix = sc.expires().map(|dt| dt.to_unix());
    LinuxForumCookie {
        name,
        value,
        domain,
        path,
        http_only: sc.is_http_only(),
        secure: sc.is_secure(),
        same_site,
        expires_unix,
        max_age_secs: -1,
    }
}

fn linux_to_soup_cookie(ck: &LinuxForumCookie) -> soup::Cookie {
    let mut sc = soup::Cookie::new(
        &ck.name,
        &ck.value,
        &ck.domain,
        &ck.path,
        ck.max_age_secs,
    );
    if let Some(ts) = ck.expires_unix {
        if let Ok(gdt) = glib::DateTime::from_unix_utc(ts) {
            sc.set_expires(&gdt);
        }
    }
    sc.set_http_only(ck.http_only);
    sc.set_same_site_policy(match ck.same_site {
        SameSite::Lax => soup::SameSitePolicy::Lax,
        SameSite::Strict => soup::SameSitePolicy::Strict,
        SameSite::None => soup::SameSitePolicy::None,
    });
    sc.set_secure(ck.secure);
    sc
}

async fn read_cookies_for_uri_async(
    wv: &WebviewWindow,
    uri: &str,
) -> Result<Vec<LinuxForumCookie>, String> {
    let uri = uri.to_owned();
    let (tx, rx) = oneshot::channel::<Result<Vec<LinuxForumCookie>, String>>();
    wv.with_webview(move |platform_wv| {
        use webkit2gtk::{CookieManagerExt, WebViewExt, WebsiteDataManagerExt};
        let inner = platform_wv.inner();
        let Some(cm) = inner
            .website_data_manager()
            .and_then(|dm| dm.cookie_manager())
        else {
            let _ = tx.send(Err("获取 WebKitGTK CookieManager 失败".to_string()));
            return;
        };
        cm.cookies(&uri, None::<&gio::Cancellable>, move |res| {
            let mapped = res
                .map(|list| list.into_iter().map(soup_to_linux_cookie).collect::<Vec<_>>())
                .map_err(|e| format!("读取 WebKitGTK Cookie 失败: {e}"));
            let _ = tx.send(mapped);
        });
    })
    .map_err(|e| format!("调度 WebKitGTK Cookie 读取失败: {e}"))?;

    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "WebKitGTK Cookie 读取超时".to_string())?
        .map_err(|_| "WebKitGTK Cookie 通道已关闭".to_string())?
}

async fn read_forum_cookies_async(wv: &WebviewWindow) -> Result<Vec<LinuxForumCookie>, String> {
    Ok(read_cookies_for_uri_async(wv, "https://linux.do/")
        .await?
        .into_iter()
        .filter(|c| is_forum_host(Some(c.clean_domain())))
        .collect())
}

// WebKitGTK's URI query misses non-root paths (e.g. /challenge). Use Wry's full
// profile enumeration only to discover paths. The native libsoup re-read preserves
// leading dots, which are essential for deleting the exact host and domain variants.
async fn read_forum_clearances(wv: &WebviewWindow) -> Result<Vec<LinuxForumCookie>, String> {
    let window = wv.clone();
    let paths = tokio::task::spawn_blocking(move || {
        let cookies = window.cookies().map_err(|e| e.to_string())?;
        Ok::<_, String>(crate::platform_bridge::forum_clearance_paths(&cookies))
    }).await.map_err(|e| e.to_string())??;
    let mut result = Vec::new();
    for path in paths {
        if !path.starts_with('/') {
            return Err("WebKitGTK 验证 Cookie 路径无效".into());
        }
        let uri = format!("https://linux.do{path}");
        let list = read_cookies_for_uri_async(wv, &uri).await?;
        let before = result.len();
        result.extend(list.into_iter().filter(|c| {
            c.path == path && crate::platform_bridge::is_forum_clearance(&c.name, &c.domain)
        }));
        if result.len() == before {
            return Err("WebKitGTK 验证 Cookie 枚举结果不一致".into());
        }
    }
    Ok(result)
}

pub(crate) async fn clear_connect_cookies_native(wv: &WebviewWindow) -> Result<(), String> {
    // Query libsoup directly via `CookieManagerExt::cookies` (never `wry`'s `cookie::Cookie`,
    // which strips leading dots and fails to delete `.connect.linux.do` domain cookies).
    // Only delete cookies whose domain is `connect.linux.do` or `.connect.linux.do`,
    // leaving `.linux.do` / `linux.do` cookies untouched.
    let mut seen = std::collections::HashSet::new();
    let mut to_delete = Vec::new();
    for uri in [
        "https://connect.linux.do/",
        "https://connect.linux.do/oauth2/authorize",
        "https://connect.linux.do/login",
        "https://connect.linux.do/session",
        "https://credit.linux.do/",
        "https://credit.linux.do/api/v1/redenvelope",
        "https://cdk.linux.do/",
        "https://hub.linux.do/",
        "https://lottery.linux.do/",
    ] {
        let list = read_cookies_for_uri_async(wv, uri).await?;
        for c in list {
            if is_ecosystem_subdomain_cookie(&c.domain)
                && seen.insert((c.name.clone(), c.domain.clone(), c.path.clone()))
            {
                to_delete.push(c);
            }
        }
    }
    delete_forum_cookies_best_effort(wv, "clearConnectCookies", to_delete)
        .await
        .map_err(|e| format!("清理 Connect 会话失败: {e}"))
}

async fn set_forum_cookie_async(wv: &WebviewWindow, ck: LinuxForumCookie) -> Result<(), String> {
    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    wv.with_webview(move |platform_wv| {
        use webkit2gtk::{CookieManagerExt, WebViewExt, WebsiteDataManagerExt};
        let inner = platform_wv.inner();
        let Some(cm) = inner
            .website_data_manager()
            .and_then(|dm| dm.cookie_manager())
        else {
            let _ = tx.send(Err("获取 WebKitGTK CookieManager 失败".to_string()));
            return;
        };
        let mut sc = linux_to_soup_cookie(&ck);
        cm.add_cookie(&mut sc, None::<&gio::Cancellable>, move |res| {
            let _ = tx.send(res.map_err(|e| format!("写入 Cookie 失败: {e}")));
        });
    })
    .map_err(|e| format!("调度写入 Cookie 失败: {e}"))?;
    tokio::time::timeout(Duration::from_secs(4), rx)
        .await
        .map_err(|_| "写入 WebKitGTK Cookie 超时".to_string())?
        .map_err(|_| "写入 WebKitGTK Cookie 通道已关闭".to_string())?
}

async fn delete_forum_cookie_async(wv: &WebviewWindow, ck: LinuxForumCookie) -> Result<(), String> {
    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    wv.with_webview(move |platform_wv| {
        use webkit2gtk::{CookieManagerExt, WebViewExt, WebsiteDataManagerExt};
        let inner = platform_wv.inner();
        let Some(cm) = inner
            .website_data_manager()
            .and_then(|dm| dm.cookie_manager())
        else {
            let _ = tx.send(Err("获取 WebKitGTK CookieManager 失败".to_string()));
            return;
        };
        let mut sc = linux_to_soup_cookie(&ck);
        cm.delete_cookie(&mut sc, None::<&gio::Cancellable>, move |res| {
            let _ = tx.send(res.map_err(|e| format!("删除 Cookie 失败: {e}")));
        });
    })
    .map_err(|e| format!("调度删除 Cookie 失败: {e}"))?;
    tokio::time::timeout(Duration::from_secs(4), rx)
        .await
        .map_err(|_| "删除 WebKitGTK Cookie 超时".to_string())?
        .map_err(|_| "删除 WebKitGTK Cookie 通道已关闭".to_string())?
}

async fn delete_forum_cookies_best_effort(
    wv: &WebviewWindow,
    op_label: &str,
    cookies: Vec<LinuxForumCookie>,
) -> Result<(), String> {
    let mut first_err: Option<String> = None;
    for c in cookies {
        let name = c.name.clone();
        if let Err(err) = delete_forum_cookie_async(wv, c).await {
            log::warn!("[linux_webview_bridge] {op_label} failed deleting {name}: {err}");
            if first_err.is_none() {
                first_err = Some(err);
            }
        }
    }
    if let Some(err) = first_err {
        Err(err)
    } else {
        Ok(())
    }
}

#[allow(deprecated)]
fn eval_fire_and_forget_in_world(
    wv: &WebviewWindow,
    js: String,
    world: Option<&'static str>,
) -> Result<(), String> {
    wv.with_webview(move |platform_wv| {
        use webkit2gtk::WebViewExt;
        if let Some(world_name) = world {
            platform_wv.inner().run_javascript_in_world(
                &js,
                world_name,
                None::<&gio::Cancellable>,
                |_res| {},
            );
        } else {
            platform_wv
                .inner()
                .run_javascript(&js, None::<&gio::Cancellable>, |_res| {});
        }
    })
    .map_err(|e| format!("WebKitGTK 启动脚本失败: {e}"))
}

#[allow(deprecated)]
async fn eval_single_sync_in_world(
    wv: &WebviewWindow,
    js: String,
    world: Option<&'static str>,
) -> Result<String, String> {
    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    wv.with_webview(move |platform_wv| {
        use javascriptcore::ValueExt;
        use webkit2gtk::WebViewExt;
        let handler = move |res: Result<webkit2gtk::JavascriptResult, glib::Error>| {
            let mapped = match res {
                Ok(js_res) => Ok(js_res
                    .js_value()
                    .and_then(|v| v.to_json(0))
                    .map(|g| g.to_string())
                    .unwrap_or_default()),
                Err(err) => Err(format!("WebKitGTK 脚本执行错误: {err}")),
            };
            let _ = tx.send(mapped);
        };
        if let Some(world_name) = world {
            platform_wv.inner().run_javascript_in_world(
                &js,
                world_name,
                None::<&gio::Cancellable>,
                handler,
            );
        } else {
            platform_wv
                .inner()
                .run_javascript(&js, None::<&gio::Cancellable>, handler);
        }
    })
    .map_err(|e| format!("WebKitGTK 脚本调用失败: {e}"))?;

    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "WebKitGTK 同步脚本读取超时".to_string())?
        .map_err(|_| "WebKitGTK 回调通道已关闭".to_string())?
}

async fn eval_async_promise_in_world(
    wv: &WebviewWindow,
    script: &str,
    timeout_secs: u64,
    world: Option<&'static str>,
) -> Result<Value, String> {
    let slot = format!("__lindo_r_{}", EVAL_SEQ.fetch_add(1, Ordering::Relaxed));
    let launch_js = format!(
        r#"(() => {{
  window.__lindoAsyncStore = window.__lindoAsyncStore || Object.create(null);
  (async () => {{
    try {{
      const val = await ({script});
      window.__lindoAsyncStore["{slot}"] = JSON.stringify({{ done: true, ok: true, value: val === undefined ? null : val }});
    }} catch (err) {{
      window.__lindoAsyncStore["{slot}"] = JSON.stringify({{ done: true, ok: false, error: String((err && err.message) || err || "Eval error") }});
    }}
  }})();
  return true;
}})()"#
    );

    eval_fire_and_forget_in_world(wv, launch_js, world)?;
    poll_async_slot_in_world(wv, &slot, timeout_secs, world).await
}

async fn poll_async_slot_in_world(
    wv: &WebviewWindow,
    slot: &str,
    timeout_secs: u64,
    world: Option<&'static str>,
) -> Result<Value, String> {
    let poll_js = format!(
        r#"(() => {{
  const st = window.__lindoAsyncStore;
  if (!st) return "";
  const hit = st["{slot}"];
  if (hit !== undefined) {{
    delete st["{slot}"];
    return hit;
  }}
  return "";
}})()"#
    );

    let deadline = Instant::now() + Duration::from_secs(timeout_secs.max(2));
    let mut delay_ms = 10u64;
    let mut last_poll_err: Option<String> = None;

    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        delay_ms = (delay_ms + 12).min(55);

        let raw = match eval_single_sync_in_world(wv, poll_js.clone(), world).await {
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
                let cleanup_js = format!(
                    r#"if (window.__lindoAsyncStore) {{ delete window.__lindoAsyncStore["{slot}"]; }}"#
                );
                let _ = eval_fire_and_forget_in_world(wv, cleanup_js, world);
                return Err(format!("解析 WebKitGTK 返回结果失败: {e}"));
            }
        };
        if envelope.get("ok").and_then(|b| b.as_bool()) == Some(true) {
            return Ok(envelope.get("value").cloned().unwrap_or(Value::Null));
        } else {
            let err_msg = envelope
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("WebKitGTK script execution failed");
            return Err(err_msg.to_string());
        }
    }

    let cleanup_js = format!(
        r#"if (window.__lindoAsyncStore) {{ delete window.__lindoAsyncStore["{slot}"]; }}"#
    );
    let _ = eval_fire_and_forget_in_world(wv, cleanup_js, world);
    if let Some(err) = last_poll_err {
        Err(format!("WebKitGTK 异步操作超时 ({err})"))
    } else {
        Err("WebKitGTK 异步操作超时".to_string())
    }
}

fn purge_storage_auth_js(wv: &WebviewWindow) {
    let _ = eval_fire_and_forget_in_world(
        wv,
        r#"try {
  if (location.hostname === 'linux.do') {
    for (const k of ['authentication_data']) {
      try { localStorage.removeItem(k); } catch (_) {}
      try { sessionStorage.removeItem(k); } catch (_) {}
    }
  }
} catch (_) {}"#
            .to_string(),
        Some(ISOLATED_WORLD_NAME),
    );
}



fn build_host_only_forum_cookie(
    name: String,
    value: String,
    persistent: bool,
) -> LinuxForumCookie {
    let max_age_secs = if persistent { 60 * 86_400 } else { -1 };
    let expires_unix = if persistent {
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        Some(now_secs + 60 * 86_400)
    } else {
        None
    };
    LinuxForumCookie {
        name,
        value,
        domain: "linux.do".to_string(),
        path: "/".to_string(),
        http_only: true,
        secure: true,
        same_site: SameSite::Lax,
        expires_unix,
        max_age_secs,
    }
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
            VERIFY_CANCELLED.store(false, Ordering::SeqCst);
            let dark = params.get("dark").and_then(|v| v.as_bool()).unwrap_or(true);
            let login = params.get("login").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = wv.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
            let _ = wv.set_title(if login { "登录 LINUX DO" } else { "安全确认" });
            if login {
                let _ = wv.set_resizable(true);
                let _ = wv.set_min_size(Some(tauri::LogicalSize::new(420.0, 460.0)));
                let _ = wv.set_size(tauri::LogicalSize::new(540.0, 620.0));
            } else {
                // Fixed dialog size floats cleanly on tiling Wayland WMs (Hyprland / Sway).
                let _ = wv.set_resizable(false);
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

            // Cache navigator.userAgent once if WebKitGTK settings didn't already provide it;
            // never force synchronous `document.body.innerText` layout flushes on every poll tick.
            if ua.is_empty() {
                if let Some(wv) = app.get_webview_window(BRIDGE_WINDOW_LABEL) {
                    if let Ok(raw) = eval_single_sync_in_world(
                        &wv,
                        "navigator.userAgent || ''".to_string(),
                        Some(ISOLATED_WORLD_NAME),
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
            let nav_err = get_bridge_last_error();
            let pending = DOCUMENT_PENDING.load(Ordering::Acquire);
            let main_status = MAIN_STATUS.load(Ordering::Acquire);
            Ok(json!({
                "cancelled": cancelled,
                "loading": loading,
                "error": nav_err,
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
            register_linux_url_protocols_once();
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
            set_bridge_last_error("");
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
            let target_str = parsed.as_str().to_string();
            let cur_port = ACTIVE_PROXY_PORT.load(Ordering::SeqCst);
            DOCUMENT_PENDING.store(true, Ordering::Release);
            BRIDGE_LOADING.store(true, Ordering::Relaxed);
            wv.with_webview(move |platform_wv| {
                use webkit2gtk::WebViewExt;
                let inner = platform_wv.inner();
                apply_proxy_and_certs_on_inner(&inner, cur_port);
                // Explicit bootstrap must observe the actual document status, not our parked frame.
                inner.load_uri(&target_str);
            })
            .map_err(|e| format!("WebKitGTK 导航失败: {e}"))?;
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
                // Fast-path synchronous expressions in 1 IPC round-trip inside WebKitGTK's isolated script world
                // (`lindo_isolated` — zero globals/listeners exposed to `pageWorld` on `/challenge`!),
                // and attach `.then(...)` directly onto the ALREADY-CREATED Promise in the same single evaluation
                // so async scripts (such as `confirm_fresh_cf_clearance_via_xhr`) NEVER execute twice!
                let slot = format!("__lindo_r_{}", EVAL_SEQ.fetch_add(1, Ordering::Relaxed));
                let sync_or_thenable_js = format!(
                    r#"(() => {{
  try {{
    const val = ({script});
    if (val && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function') {{
      window.__lindoAsyncStore = window.__lindoAsyncStore || Object.create(null);
      Promise.resolve(val).then(
        (resolved) => {{
          window.__lindoAsyncStore["{slot}"] = JSON.stringify({{ done: true, ok: true, value: resolved === undefined ? null : resolved }});
        }},
        (err) => {{
          window.__lindoAsyncStore["{slot}"] = JSON.stringify({{ done: true, ok: false, error: String((err && err.message) || err || "Eval error") }});
        }}
      );
      return JSON.stringify({{ pendingPromise: true }});
    }}
    return JSON.stringify({{ ok: true, value: val === undefined ? null : val }});
  }} catch (err) {{
    return JSON.stringify({{ ok: false, error: String((err && err.message) || err || "Eval error") }});
  }}
}})()"#
                );
                let raw =
                    eval_single_sync_in_world(&wv, sync_or_thenable_js, Some(ISOLATED_WORLD_NAME))
                        .await?;
                let trimmed = raw.trim();
                let inner_json_str: String = match serde_json::from_str::<String>(trimmed) {
                    Ok(s) => s,
                    Err(_) => trimmed.to_string(),
                };
                let envelope: Value = serde_json::from_str(&inner_json_str)
                    .map_err(|e| format!("解析 WebKitGTK 返回结果失败: {e}"))?;
                if envelope.get("pendingPromise").and_then(|b| b.as_bool()) == Some(true) {
                    poll_async_slot_in_world(&wv, &slot, timeout_secs, Some(ISOLATED_WORLD_NAME))
                        .await
                } else if envelope.get("ok").and_then(|b| b.as_bool()) == Some(true) {
                    Ok(envelope.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    Err(envelope
                        .get("error")
                        .and_then(|e| e.as_str())
                        .unwrap_or("WebKitGTK script execution failed")
                        .to_string())
                }
            } else {
                eval_async_promise_in_world(&wv, script, timeout_secs, None).await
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
            let list = if params["checkClearance"] == true {
                read_forum_clearances(&wv).await?
            } else {
                read_forum_cookies_async(&wv).await?
            };
            let mut out = Vec::new();
            for c in list {
                if is_forum_host(Some(c.clean_domain())) {
                    let host_only = c.host_only();
                    out.push(json!({
                        "name": c.name,
                        "value": c.value,
                        "domain": c.domain,
                        "path": c.path,
                        "hostOnly": host_only
                    }));
                }
            }
            Ok(json!({ "cookies": out }))
        }
        "setCookies" => {
            let wv = ensure_bridge_window(&app)?;
            let incoming = params
                .get("cookies")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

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

            let to_delete: Vec<LinuxForumCookie> = read_forum_cookies_async(&wv)
                .await?
                .into_iter()
                .filter(|c| target_names.contains(&c.name))
                .collect();
            delete_forum_cookies_best_effort(&wv, "setCookies", to_delete).await?;

            for (name, val) in target_pairs {
                let persistent = name == "_t";
                let ck = build_host_only_forum_cookie(name.clone(), val, persistent);
                if let Err(err) = set_forum_cookie_async(&wv, ck).await {
                    log::warn!("[linux_webview_bridge] setCookies failed for {name}: {err}");
                    return Err(err);
                }
            }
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

            let existing = read_forum_cookies_async(&wv).await?;

            if mode == "clear" {
                let to_delete: Vec<LinuxForumCookie> = existing
                    .into_iter()
                    .filter(|c| {
                        matches!(
                            c.name.as_str(),
                            "_t" | "_forum_session" | "authentication_data" | "_rt"
                        )
                    })
                    .collect();
                delete_forum_cookies_best_effort(&wv, "sweepAuthCookies(clear)", to_delete).await?;
                return Ok(json!({ "cleared": true }));
            }

            let mut t_variants = Vec::new();
            let mut fs_variants = Vec::new();
            for c in existing {
                if c.name == "_t" && !c.value.is_empty() {
                    t_variants.push(c);
                } else if c.name == "_forum_session" && !c.value.is_empty() {
                    fs_variants.push(c);
                }
            }

            let t_needs =
                t_variants.len() > 1 || t_variants.first().map(|c| !c.host_only()).unwrap_or(false);
            let fs_needs = fs_variants.len() > 1
                || fs_variants
                    .first()
                    .map(|c| !c.host_only())
                    .unwrap_or(false);

            if !t_needs && !fs_needs {
                return Ok(json!({ "swept": false }));
            }

            let winner_t = if t_needs {
                t_variants
                    .iter()
                    .find(|c| !preferred_t.is_empty() && c.value == preferred_t)
                    .or_else(|| t_variants.iter().rev().find(|c| c.host_only()))
                    .or_else(|| t_variants.last())
                    .map(|c| c.value.clone())
            } else {
                None
            };

            let winner_fs = if fs_needs {
                fs_variants
                    .iter()
                    .rev()
                    .find(|c| c.host_only())
                    .or_else(|| fs_variants.last())
                    .map(|c| c.value.clone())
            } else {
                None
            };

            let mut to_delete = Vec::new();
            if t_needs {
                to_delete.extend(t_variants);
            }
            if fs_needs {
                to_delete.extend(fs_variants);
            }
            let delete_res =
                delete_forum_cookies_best_effort(&wv, "sweepAuthCookies(dedupe)", to_delete).await;
            if let Some(wt) = winner_t {
                if let Err(err) = set_forum_cookie_async(
                    &wv,
                    build_host_only_forum_cookie("_t".to_string(), wt, true),
                )
                .await
                {
                    log::warn!("[linux_webview_bridge] sweepAuthCookies failed restoring _t: {err}");
                    return Err(err);
                }
            }
            if let Some(wfs) = winner_fs {
                if let Err(err) = set_forum_cookie_async(
                    &wv,
                    build_host_only_forum_cookie("_forum_session".to_string(), wfs, false),
                )
                .await
                {
                    log::warn!(
                        "[linux_webview_bridge] sweepAuthCookies failed restoring _forum_session: {err}"
                    );
                    return Err(err);
                }
            }
            delete_res?;
            Ok(json!({ "swept": true }))
        }
        "clearForumClearance" => {
            let wv = ensure_bridge_window(&app)?;
            let cookies = read_forum_clearances(&wv).await?;
            delete_forum_cookies_best_effort(&wv, method, cookies).await?;
            Ok(json!({}))
        }
        "clearCookies" | "deleteCookie" => {
            let wv = ensure_bridge_window(&app)?;
            let is_clear_all = method == "clearCookies";
            let target_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let to_delete: Vec<LinuxForumCookie> = read_forum_cookies_async(&wv)
                .await?
                .into_iter()
                .filter(|c| is_clear_all || c.name == target_name)
                .collect();
            delete_forum_cookies_best_effort(&wv, method, to_delete).await?;
            Ok(json!({}))
        }
        "setVerifyMask" => Ok(json!({})),
        _ => Err(format!("Unsupported bridge command: {method}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_linux_forum_cookie_preserves_leading_dot_domain_roundtrip() {
        let mut sc_dom = soup::Cookie::new("cf_clearance", "token123", ".linux.do", "/", 3600);
        sc_dom.set_http_only(true);
        sc_dom.set_secure(true);
        sc_dom.set_same_site_policy(soup::SameSitePolicy::None);

        let parsed_dom = soup_to_linux_cookie(sc_dom);
        assert_eq!(parsed_dom.domain, ".linux.do");
        assert_eq!(parsed_dom.clean_domain(), "linux.do");
        assert!(!parsed_dom.host_only());

        let mut rebuilt_dom = linux_to_soup_cookie(&parsed_dom);
        assert_eq!(rebuilt_dom.domain().as_deref(), Some(".linux.do"));
        assert_eq!(rebuilt_dom.value().as_deref(), Some("token123"));
        assert!(rebuilt_dom.is_http_only());
        assert!(rebuilt_dom.is_secure());

        let sc_host = soup::Cookie::new("_t", "auth_tok", "linux.do", "/", -1);
        let parsed_host = soup_to_linux_cookie(sc_host);
        assert_eq!(parsed_host.domain, "linux.do");
        assert!(parsed_host.host_only());

        let mut rebuilt_host = linux_to_soup_cookie(&parsed_host);
        assert_eq!(rebuilt_host.domain().as_deref(), Some("linux.do"));

        // Connect cookies must preserve leading dots (`.connect.linux.do`) and never match `.linux.do`.
        let sc_connect_dom = soup::Cookie::new("_connect_session", "sess1", ".connect.linux.do", "/", 3600);
        let parsed_connect_dom = soup_to_linux_cookie(sc_connect_dom);
        assert_eq!(parsed_connect_dom.domain, ".connect.linux.do");
        assert!(is_connect_cookie_domain(&parsed_connect_dom.domain));
        let mut rebuilt_connect_dom = linux_to_soup_cookie(&parsed_connect_dom);
        assert_eq!(rebuilt_connect_dom.domain().as_deref(), Some(".connect.linux.do"));

        assert!(is_connect_cookie_domain("connect.linux.do"));
        assert!(is_connect_cookie_domain(".connect.linux.do"));
        assert!(!is_connect_cookie_domain(".linux.do"));
        assert!(!is_connect_cookie_domain("linux.do"));
    }

    #[test]
    fn live_soup3_via_system_tls_bridge_passes_cloudflare_when_enabled() {
        if std::env::var("LINDO_LIVE_LINUX_BRIDGE_E2E").as_deref() != Ok("1") {
            return;
        }
        use gio::prelude::TlsCertificateExt;
        use soup::prelude::SessionExt;

        let cookie_file = crate::legacy::lindo_home_dir()
            .join("webkitgtk-forum")
            .join("cookies");
        let raw_cookies = std::fs::read_to_string(&cookie_file)
            .expect("expected ~/.lindo/webkitgtk-forum/cookies for live E2E");
        let mut pairs = Vec::new();
        for line in raw_cookies.lines() {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() >= 7 {
                pairs.push(format!("{}={}", cols[5], cols[6]));
            }
        }
        let cookie_hdr = pairs.join("; ");
        assert!(cookie_hdr.contains("cf_clearance="));

        let snap = crate::ech_desktop::reconcile_with_mode(
            crate::ech_desktop::EchRoutingMode::SmartAuto,
        );
        let port = ACTIVE_PROXY_PORT.load(Ordering::SeqCst);
        assert!(
            port > 0,
            "Linux bridge must route WebKitGTK via local BoringSSL gateway even when ECH yields to TUN ({snap:?})"
        );

        let proxy_uri = format!("http://127.0.0.1:{port}");
        let resolver = gio::SimpleProxyResolver::new(Some(&proxy_uri), ["127.0.0.1", "localhost"]);
        let session = soup::Session::new();
        session.set_proxy_resolver(Some(&resolver));
        session.set_user_agent(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15",
        );

        for (url, expected_status) in [
            ("https://linux.do/challenge", soup::Status::NotFound),
            ("https://linux.do/session/csrf.json", soup::Status::Ok),
            ("https://linux.do/u/jedilus.json", soup::Status::Ok),
            (
                "https://linux.do/user-badges/jedilus.json?grouped=true",
                soup::Status::Ok,
            ),
        ] {
            let msg = soup::Message::new("GET", url).unwrap();
            msg.connect_accept_certificate(|_msg, cert, _err| {
                cert.certificate()
                    .map(|der| lindo_ech::verify_leaf_der(&der, "linux.do"))
                    .unwrap_or(false)
            });
            if let Some(hdrs) = msg.request_headers() {
                if url.ends_with("/challenge") {
                    hdrs.append(
                        "Accept",
                        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    );
                } else {
                    hdrs.append("Accept", "application/json, text/javascript, */*; q=0.01");
                    hdrs.append("X-Requested-With", "XMLHttpRequest");
                }
                hdrs.append("Cookie", &cookie_hdr);
            }
            let body = session
                .send_and_read(&msg, None::<&gio::Cancellable>)
                .expect("Soup3 request via SystemTlsBridge failed");
            let st = msg.status();
            let cf = msg
                .response_headers()
                .and_then(|h| h.one("cf-mitigated"))
                .unwrap_or_default();
            println!(
                "LIVE Soup3 -> SystemTlsBridge {url}: status={st:?} cf={cf:?} bytes={}",
                body.len()
            );
            assert_ne!(cf.as_str(), "challenge", "{url} hit CF challenge!");
            assert_eq!(st, expected_status, "{url} unexpected status {st:?}");
        }
        lindo_ech::stop_gateway();
    }
}
