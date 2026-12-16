// Only compiled into the test binary in the runner's temporary source tree.
use super::*;
use lindo_ech::lab::{CUT, LIMIT, OTP, OTP_ABORTS, OTP_NAVIGATIONS, PROBES, SHIELD};
use std::sync::atomic::Ordering::SeqCst;

fn set_proxy(on: bool) {
    use winreg::{enums::*, RegKey};
    assert_eq!(std::env::var("LINDO_RUNNER_ENV").as_deref(), Ok("github-hosted"));
    assert_eq!(std::env::var("GITHUB_ACTIONS").as_deref(), Ok("true"));
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings", KEY_SET_VALUE).unwrap();
    key.set_value("ProxyEnable", &u32::from(on)).unwrap();
    let env = crate::ech_desktop::detect_net_env();
    assert_eq!(env.sys_proxy, on);
    if on { assert_eq!(env.http_proxy.unwrap().port(), 10808); }
    eprintln!("LAB Windows registry proxy={on} tun={}", env.tun_active);
    assert!(!env.tun_active);
}

// The local test issuer replaces the external browser. Everything after the
// encrypted redirect (nonce verification, OTP, WebView2, save/restore) is real.
fn callback(engine: &BridgeEngine, token: &str) -> String {
    use base64::Engine as _;
    use rsa::{pkcs8::DecodePublicKey, Pkcs1v15Encrypt, RsaPublicKey};
    let (pem, private_base64) = crate::crypto_rsa::generate_rsa_keypair().unwrap();
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let payload = json!({"nonce": nonce, "one_time_password":token}).to_string();
    let public = RsaPublicKey::from_public_key_pem(&pem).unwrap();
    let bytes = public.encrypt(&mut rand::rngs::OsRng, Pkcs1v15Encrypt, payload.as_bytes()).unwrap();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    engine.inner.lock().unwrap().pending_rsa = Some(PendingRsaGrant {
        private_base64, nonce, created_at_ms: now_epoch_ms() as u64,
    });
    format!("discourse://auth_redirect?payload={}", percent_encode_component(&encoded))
}

async fn get(engine: &BridgeEngine, app: &AppHandle, path: &str, header: &str) -> Result<SiteHttpResponse, String> {
    let headers = (!header.is_empty()).then(|| HashMap::from([(header.to_owned(), "1".to_owned())]));
    engine.request(app, &format!("https://linux.do/{path}"), "GET", None, headers).await
}

// Fault injection in the isolated WebView2 only, before any HTTP response.
// Chromium generates the navigation event. No LinDo status or error is stubbed.
async fn cdp(window: &tauri::WebviewWindow, method: &'static str, args: Value) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, _| {
            let _ = tx.send(hr.is_ok());
            Ok(())
        }));
        let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(method),
            &HSTRING::from(args.to_string().as_str()), &handler);
    }).unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(4), rx).await.unwrap().unwrap(), "{method}");
}

async fn abort_document(app: &AppHandle) -> tokio::task::JoinHandle<()> {
    use webview2_com::{take_pwstr, DevToolsProtocolEventReceivedEventHandler};
    use windows_core::{HSTRING, PWSTR};
    native_call("init", json!({}), 10).await.unwrap();
    let view = app.get_webview_window("lindo-bridge-host").unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let Ok(events) = core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Fetch.requestPaused")) else { return };
        let mut sender = Some(tx);
        let paused = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, event| {
            if let Some(event) = event {
                let mut raw = PWSTR::null();
                event.ParameterObjectAsJson(&mut raw)?;
                if let Ok(data) = serde_json::from_str::<Value>(&take_pwstr(raw)) {
                    if data["request"]["url"] == "https://linux.do/about" {
                        if let Some(sender) = sender.take() {
                            let _ = sender.send(data["requestId"].clone());
                        }
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = events.add_DevToolsProtocolEventReceived(&paused, &mut token);
    }).unwrap();
    cdp(&view, "Fetch.enable", json!({"patterns":[{"urlPattern":"https://linux.do/about","resourceType":"Document"}]})).await;
    tokio::spawn(async move {
        let request = tokio::time::timeout(Duration::from_secs(4), rx).await.unwrap().unwrap();
        tokio::time::sleep(Duration::from_secs(11)).await;
        cdp(&view, "Fetch.failRequest", json!({"requestId":request,"errorReason":"ConnectionAborted"})).await;
        cdp(&view, "Fetch.disable", json!({})).await;
    })
}

async fn check(app: AppHandle, engine: Arc<BridgeEngine>) {
    use lindo_ech::proxy::GatewayRouteMode::EchDirect;
    let baseline = std::env::var("LINDO_LAB_VERSION").unwrap() == "old";
    let case = std::env::var("LINDO_LAB_CASE").unwrap();
    let probe = "X-LinDo-Connection-Probe";
    set_proxy(true);
    let abort = if case == "aborted" { Some(abort_document(&app).await) } else { None };
    let start = Instant::now();
    let first = get(&engine, &app, "about.json", probe).await;
    let st = native_call("status", json!({}), 5).await.unwrap();
    eprintln!("LAB initial test={}ms err={:?} http={} code={} upstream_cuts={}",
        start.elapsed().as_millis(), first.as_ref().err(), st["mainFrameStatus"], st["navigationErrorCode"], CUT.load(SeqCst));
    assert!(first.is_err() && PROBES.load(SeqCst) == 0 && st["mainFrameStatus"] == 0);
    if let Some(task) = abort {
        task.await.unwrap();
        assert!(start.elapsed() >= Duration::from_secs(11));
        assert!(st["navigationErrorCode"] == 9 || st["error"].as_str().is_some_and(|s| s.contains("(9)")));
        assert_eq!(CUT.load(SeqCst), 0);
        assert!(!engine.inner.lock().unwrap().verifying);
        eprintln!("LAB CDP ConnectionAborted injected -> real WebView2 code 9, HTTP 0");
    } else {
        assert!(CUT.load(SeqCst) > 0);
    }
    let port = lindo_ech::current_gateway_port();
    let old = lindo_ech::current_gateway_route_mode();
    assert!(port > 0 && old.is_some() && old != Some(EchDirect));
    let cb = if case == "otp" {
        let initial = callback(&engine, "first");
        let result = engine.handle_auth_redirect(&app, &initial).await;
        eprintln!("LAB first callback via broken upstream={result:?}");
        assert!(result.is_err() && engine.state.lock().unwrap().current_user.is_none());
        assert!(!engine.state.lock().unwrap().account_change_pending);
        assert_eq!(OTP.load(SeqCst), 0);
        assert_eq!(OTP_NAVIGATIONS.load(SeqCst), 1);
        assert!(OTP_ABORTS.load(SeqCst) > 0);
        eprintln!("LAB first grant app_navigations=1 failed_network_gets={} accepted=0", OTP_ABORTS.load(SeqCst));
        Some(callback(&engine, "second"))
    } else { None };
    let failed_gets = OTP_ABORTS.load(SeqCst);
    let cuts = CUT.load(SeqCst);
    set_proxy(false);
    let switched = Instant::now();
    let recovered = if let Some(cb) = cb {
        let result = engine.handle_auth_redirect(&app, &cb).await;
        eprintln!("LAB second encrypted callback={result:?} app_navigations={} failed_network_gets={} accepted={}",
            OTP_NAVIGATIONS.load(SeqCst) - 1, OTP_ABORTS.load(SeqCst) - failed_gets, OTP.load(SeqCst));
        assert_eq!(OTP_NAVIGATIONS.load(SeqCst), 2);
        matches!(result, Ok(true))
    } else {
        let result = get(&engine, &app, "about.json", probe).await;
        eprintln!("LAB second connection probe={:?}", result.as_ref().map(|r| r.status));
        matches!(result, Ok(r) if r.status == 200)
    };
    let active = lindo_ech::current_gateway_route_mode();
    let ech = lindo_ech::tls_upstream::ech_handshake_count();
    eprintln!("LAB case={case} baseline={baseline} recovered={recovered} stale={} elapsed={}ms new_cuts={} ECH={ech} otp={} probes={}",
        active == old, switched.elapsed().as_millis(), CUT.load(SeqCst) - cuts, OTP.load(SeqCst), PROBES.load(SeqCst));
    assert_eq!(lindo_ech::current_gateway_port(), port);
    if baseline {
        assert!(!recovered && active == old && ech == 0);
        if case == "otp" { assert!(CUT.load(SeqCst) > cuts); }
        assert!(engine.state.lock().unwrap().current_user.is_none());
        eprintln!("LAB RED reproduced old proxy retained");
        return;
    }
    assert!(recovered && active == Some(EchDirect) && ech > 0 && CUT.load(SeqCst) == cuts);
    if case != "otp" {
        assert_eq!(PROBES.load(SeqCst), 1);
        return;
    }
    let signed_in = || {
        let s = crate::legacy::load_or_migrate_state();
        assert_eq!(s.current_user.unwrap().username, "fixture");
        assert!(s.raw_cookies.contains("_t=fixture_session") && !s.account_change_pending);
        assert!(!engine.inner.lock().unwrap().verifying);
    };
    signed_in();
    assert_eq!(OTP.load(SeqCst), 1);
    let limited = get(&engine, &app, "lab-limit.json", "").await.unwrap();
    assert_eq!((limited.status, limited.is_challenge, limited.rate_limited_ms), (429, false, Some(2000)));
    set_proxy(true);
    let blocked = get(&engine, &app, "about.json", probe).await.unwrap();
    assert_eq!(blocked.status, 429);
    assert!(blocked.diag.unwrap().local_cooldown);
    set_proxy(false);
    assert_eq!((LIMIT.load(SeqCst), CUT.load(SeqCst), PROBES.load(SeqCst)), (1, cuts, 0));
    tokio::time::sleep(Duration::from_millis(2150)).await;
    let user = get(&engine, &app, "session/current.json", "").await.unwrap();
    assert_eq!(user.status, 200);
    assert!(user.body.contains("fixture"));
    let shield = get(&engine, &app, "lab-shield.json", "").await.unwrap();
    assert_eq!((shield.status, shield.is_challenge), (429, true));
    let duplicate = get(&engine, &app, "lab-shield.json", "").await.unwrap();
    assert!(duplicate.diag.unwrap().local_cooldown);
    assert_eq!((SHIELD.load(SeqCst), LIMIT.load(SeqCst), OTP.load(SeqCst)), (1, 1, 1));
    signed_in();
    eprintln!("LAB GREEN authenticated session on disk and HTTP 200 after Retry-After, server429=1 challenge429=1 OTP=1");
}

#[test]
#[ignore = "Isolated Windows test runner only"]
fn virtual_windows_login_journey() {
    assert_eq!(std::env::var("LINDO_RUNNER_ENV").as_deref(), Ok("github-hosted"));
    let mut state = PersistedState::default();
    state.preferences.ech_routing_mode = "smart_auto".into();
    let engine = BridgeEngine::new(state);
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    static FINISHED: AtomicBool = AtomicBool::new(false);
    let app = tauri::Builder::default().any_thread().manage(engine.clone()).setup(move |app| {
        let handle = app.handle().clone();
        BridgeEngine::bind_app_handle(&handle);
        tauri::async_runtime::spawn(async move {
            let result = tokio::time::timeout(Duration::from_secs(90),
                tokio::spawn(check(handle.clone(), engine))).await;
            if !matches!(result, Ok(Ok(()))) { eprintln!("LAB failed {result:?}"); }
            FINISHED.store(matches!(result, Ok(Ok(()))), SeqCst);
            handle.exit(0);
        });
        Ok(())
    }).build(context).unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
    assert!(FINISHED.load(SeqCst), "Tauri session did not finish");
}
