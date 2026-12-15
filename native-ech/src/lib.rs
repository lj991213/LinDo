pub mod ca;
pub mod doh;
pub mod net_bind;
pub mod proxy;
pub mod tls_upstream;

use std::sync::{Arc, OnceLock};

use jni::objects::{JByteArray, JClass, JString};
use jni::sys::{jboolean, jint, jlong, jstring, JNI_TRUE};
use jni::JNIEnv;
use parking_lot::Mutex;
use serde::Serialize;
use tokio::runtime::Runtime;

use crate::ca::CaAuthority;
use crate::doh::DohResolver;
use crate::proxy::GatewayServer;
use crate::tls_upstream::UpstreamPool;

struct GatewayState {
    server: GatewayServer,
    ca: Arc<CaAuthority>,
    doh: Arc<DohResolver>,
    upstream: Arc<UpstreamPool>,
    bypass_vpn: bool,
    net_handle: u64,
}

static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static GATEWAY: OnceLock<Mutex<Option<GatewayState>>> = OnceLock::new();
static LAST_ERROR: OnceLock<Mutex<String>> = OnceLock::new();

fn runtime() -> Result<&'static Runtime, String> {
    if let Some(rt) = RUNTIME.get() {
        return Ok(rt);
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("lindo-ech")
        .enable_all()
        .build()
        .map_err(|e| format!("tokio runtime init: {e}"))?;
    let _ = RUNTIME.set(rt);
    RUNTIME
        .get()
        .ok_or_else(|| "tokio runtime unavailable".to_string())
}

fn gateway_lock() -> &'static Mutex<Option<GatewayState>> {
    GATEWAY.get_or_init(|| Mutex::new(None))
}

fn set_last_error(msg: impl Into<String>) {
    let lock = LAST_ERROR.get_or_init(|| Mutex::new(String::new()));
    *lock.lock() = msg.into();
}

fn last_error_string() -> String {
    LAST_ERROR
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .clone()
}

#[derive(Serialize)]
struct GeneratedCaPayload {
    #[serde(rename = "certPem")]
    cert_pem: String,
    #[serde(rename = "keyPem")]
    key_pem: String,
    #[serde(rename = "spkiSha256")]
    spki_sha256: String,
}

#[derive(Serialize)]
struct GatewayStatusPayload {
    active: bool,
    #[serde(rename = "listenPort")]
    listen_port: u16,
    #[serde(rename = "routeMode")]
    route_mode: String,
    #[serde(rename = "stickyIp")]
    sticky_ip: String,
    #[serde(rename = "bypassVpnRequested")]
    bypass_vpn_requested: bool,
    #[serde(rename = "bypassVpnBound")]
    bypass_vpn_bound: bool,
    #[serde(rename = "netHandle")]
    net_handle: u64,
    #[serde(rename = "networkGen")]
    network_gen: u64,
    #[serde(rename = "echHandshakeCount")]
    ech_handshake_count: u64,
    #[serde(rename = "lastEchAccepted")]
    last_ech_accepted: bool,
    #[serde(rename = "lastBindErrno")]
    last_bind_errno: i32,
    #[cfg(any(windows, test))]
    #[serde(rename = "forumProxyStage", skip_serializing_if = "Option::is_none")]
    forum_proxy_stage: Option<&'static str>,
    #[serde(rename = "lastError")]
    last_error: String,
}

pub fn generate_ca_json() -> Result<String, String> {
    let (cert_pem, key_pem) = ca::generate_root_ca_pem()?;
    let ca = CaAuthority::from_pem(&cert_pem, &key_pem)?;
    let spki_sha256 = ca.spki_sha256_base64()?;
    serde_json::to_string(&GeneratedCaPayload {
        cert_pem,
        key_pem,
        spki_sha256,
    })
    .map_err(|e| format!("serialize ca json: {e}"))
}

pub fn start_gateway(
    cert_pem: &str,
    key_pem: &str,
    net_handle: u64,
    bypass_vpn: bool,
) -> Result<u16, String> {
    start_gateway_with_mode(
        cert_pem,
        key_pem,
        net_handle,
        bypass_vpn,
        proxy::GatewayRouteMode::EchDirect,
    )
}

pub fn start_gateway_with_mode(
    cert_pem: &str,
    key_pem: &str,
    net_handle: u64,
    bypass_vpn: bool,
    initial_mode: proxy::GatewayRouteMode,
) -> Result<u16, String> {
    let rt = runtime()?;
    let ca = CaAuthority::from_pem(cert_pem, key_pem)?;
    let doh = DohResolver::new()?;
    let upstream = UpstreamPool::new(Arc::clone(&doh))?;

    let mut guard = gateway_lock().lock();
    let server = GatewayServer::start_on_runtime(
        rt.handle(),
        Arc::clone(&ca),
        Arc::clone(&doh),
        Arc::clone(&upstream),
    )?;
    server.set_route_mode(initial_mode.clone());
    net_bind::update_network(net_handle, bypass_vpn);
    if let Some(mut old) = guard.take() {
        old.server.stop();
    }
    tls_upstream::reset_ech_handshake_stats();
    let port = server.listen_port;

    // Warm up DoH ECH + sticky Cloudflare IP asynchronously ONLY when starting in `EchDirect` mode.
    if initial_mode == proxy::GatewayRouteMode::EchDirect {
        let doh_warm = Arc::clone(&doh);
        rt.spawn(async move {
            let _ = doh_warm.get_ech_and_sticky_ip().await;
        });
    }

    *guard = Some(GatewayState {
        server,
        ca,
        doh,
        upstream,
        bypass_vpn,
        net_handle,
    });
    set_last_error("");
    Ok(port)
}

pub fn stop_gateway() {
    if let Some(mut old) = gateway_lock().lock().take() {
        old.server.stop();
    }
    tls_upstream::reset_ech_handshake_stats();
}

pub fn update_network(net_handle: u64, bypass_vpn: bool) {
    let changed = net_bind::update_network(net_handle, bypass_vpn);
    let doh_to_warm = {
        let mut guard = gateway_lock().lock();
        if let Some(ref mut state) = *guard {
            state.net_handle = net_handle;
            state.bypass_vpn = bypass_vpn;
            state.upstream.clear_h2_pool();
            if changed {
                state.doh.clear_degraded_ips();
            }
            if changed && state.server.route_mode() == proxy::GatewayRouteMode::EchDirect {
                Some(Arc::clone(&state.doh))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(doh) = doh_to_warm {
        if let Ok(rt) = runtime() {
            rt.spawn(async move {
                let _ = doh.get_ech_and_sticky_ip().await;
            });
        }
    }
}

/// Notifies the active ECH gateway that the host's underlying network route/interface/proxy changed
/// even when `(net_handle, bypass_vpn)` or `GatewayRouteMode` stayed identical (e.g., Desktop Wi-Fi switch).
/// Bumps `NETWORK_GEN`, evicts dead pooled HTTP/2 sessions, and warms DoH ECH + sticky IP in background when in `EchDirect`.
pub fn notify_network_changed() {
    let meta = {
        let guard = gateway_lock().lock();
        guard.as_ref().map(|g| {
            g.server.abort_active_tunnels();
            (
                g.net_handle,
                g.bypass_vpn,
                g.server.route_mode() == proxy::GatewayRouteMode::EchDirect,
                Arc::clone(&g.doh),
                Arc::clone(&g.upstream),
            )
        })
    };
    if let Some((handle, bypass, is_ech_direct, doh, upstream)) = meta {
        // A real network/route switch moves to a fresh path; clear prior-network degraded IPs
        // (matching `update_network`) instead of blacklisting a previously healthy edge IP.
        doh.clear_degraded_ips();
        net_bind::update_network(handle, bypass);
        upstream.clear_h2_pool();
        if is_ech_direct {
            if let Ok(rt) = runtime() {
                rt.spawn(async move {
                    let _ = doh.get_ech_and_sticky_ip().await;
                });
            }
        }
    } else {
        net_bind::update_network(net_bind::physical_handle(), net_bind::bypass_vpn());
    }
}

pub fn verify_leaf_der(leaf_der: &[u8], expected_host: &str) -> bool {
    let ca_opt = gateway_lock().lock().as_ref().and_then(|g| {
        if g.server.route_mode().uses_local_tls_mitm() {
            Some(Arc::clone(&g.ca))
        } else {
            None
        }
    });
    let Some(ca) = ca_opt else {
        return false;
    };
    ca.verify_leaf_der(leaf_der, expected_host)
}

pub fn set_gateway_route_mode(mode: proxy::GatewayRouteMode) -> bool {
    let (has_gateway, updated) = {
        let guard = gateway_lock().lock();
        if let Some(ref state) = *guard {
            let upd = if state.server.route_mode() != mode {
                let warm_doh = if mode == proxy::GatewayRouteMode::EchDirect {
                    Some(Arc::clone(&state.doh))
                } else {
                    None
                };
                state.server.set_route_mode(mode);
                state.upstream.clear_h2_pool();
                Some((state.net_handle, state.bypass_vpn, warm_doh))
            } else {
                None
            };
            (true, upd)
        } else {
            (false, None)
        }
    };
    if let Some((handle, bypass, warm_doh)) = updated {
        net_bind::update_network(handle, bypass);
        if let Some(doh) = warm_doh {
            if let Ok(rt) = runtime() {
                rt.spawn(async move {
                    let _ = doh.get_ech_and_sticky_ip().await;
                });
            }
        }
    }
    has_gateway
}

pub fn current_ca_spki_sha256() -> String {
    let ca_opt = gateway_lock().lock().as_ref().map(|g| Arc::clone(&g.ca));
    ca_opt
        .and_then(|ca| ca.spki_sha256_base64().ok())
        .unwrap_or_default()
}

/// Returns the PEM-encoded leaf certificate cached/minted by the active ECH gateway's `CaAuthority`
/// for `host` (if `should_mitm_host(host)` holds), allowing WebKitGTK (`allow_tls_certificate_for_host`)
/// to pin the exact leaf certificate per host without trusting a global Root CA.
pub fn mint_active_gateway_leaf_pem(host: &str) -> Option<String> {
    if !proxy::should_mitm_host(host) {
        return None;
    }
    let ca = gateway_lock().lock().as_ref().map(|g| Arc::clone(&g.ca))?;
    let leaf = ca.leaf_for_host(host).ok()?;
    let pem_bytes = leaf.cert.to_pem().ok()?;
    String::from_utf8(pem_bytes).ok()
}

pub fn current_gateway_port() -> u16 {
    gateway_lock()
        .lock()
        .as_ref()
        .map(|g| g.server.listen_port)
        .unwrap_or(0)
}

pub fn current_gateway_route_mode() -> Option<proxy::GatewayRouteMode> {
    gateway_lock()
        .lock()
        .as_ref()
        .map(|g| g.server.route_mode())
}

/// Clears dead/pooled HTTP/2 sessions, bumps `NETWORK_GEN` (invalidating stale host/tunnel caches),
/// and rotates `sticky_ip` away from the degraded Cloudflare edge IP while re-racing candidates in
/// background when in `EchDirect` mode (providing full `notify_network_changed` + `rotate_sticky_ip`
/// semantics behind the existing `nativeRotateStickyIp` JNI entry point).
pub fn rotate_sticky_ip() {
    rotate_sticky_ip_with_ttl(doh::DEGRADED_STICKY_IP_TTL);
}

/// Rotates `sticky_ip` away from a Cloudflare Anycast edge that repeatedly triggered short-interval
/// `HTTP 429 [cf-mitigated: challenge]`, penalizing that edge IP for 30 minutes (`CHALLENGE_DEGRADED_STICKY_IP_TTL`)
/// so subsequent DoH re-races do not immediately snap back to the lowest-ping high-friction edge.
pub fn rotate_sticky_ip_for_challenge() {
    rotate_sticky_ip_with_ttl(doh::CHALLENGE_DEGRADED_STICKY_IP_TTL);
}

fn rotate_sticky_ip_with_ttl(degraded_ttl: std::time::Duration) {
    let meta = {
        let guard = gateway_lock().lock();
        guard.as_ref().map(|g| {
            (
                g.net_handle,
                g.bypass_vpn,
                g.server.route_mode() == proxy::GatewayRouteMode::EchDirect,
                Arc::clone(&g.doh),
                Arc::clone(&g.upstream),
            )
        })
    };
    if let Some((handle, bypass, is_ech_direct, doh, upstream)) = meta {
        if is_ech_direct {
            doh.note_degraded_current_sticky_ip_with_ttl(degraded_ttl);
        }
        net_bind::update_network(handle, bypass);
        let new_gen = net_bind::network_gen();
        upstream.clear_h2_pool();
        if is_ech_direct {
            let _ = doh.try_advance_sticky_ip_for_gen_with_ttl_sync(new_gen, degraded_ttl);
            if let Ok(rt) = runtime() {
                rt.spawn(async move {
                    doh.refresh_sticky_ip_after_rotation().await;
                });
            }
        }
    } else {
        net_bind::update_network(net_bind::physical_handle(), net_bind::bypass_vpn());
    }
}

fn route_mode_status_name(mode: &proxy::GatewayRouteMode) -> &'static str {
    match mode {
        proxy::GatewayRouteMode::EchDirect => "ech_direct",
        proxy::GatewayRouteMode::SystemTlsBridge { .. } => "system_tls_bridge",
        proxy::GatewayRouteMode::SystemPassThrough { .. }
        | proxy::GatewayRouteMode::SystemPassThroughSpec { .. } => "system_passthrough",
    }
}

pub fn parse_jni_route_mode(
    mode_code: i32,
    proxy_host: &str,
    proxy_port: i32,
) -> Result<proxy::GatewayRouteMode, String> {
    match mode_code {
        0 => Ok(proxy::GatewayRouteMode::EchDirect),
        1 => {
            let trimmed_host = proxy_host.trim();
            let http_proxy = if !trimmed_host.is_empty() {
                if !(1..=65535).contains(&proxy_port) {
                    return Err(format!("invalid bridge proxy port: {proxy_port}"));
                }
                let port_u16 = proxy_port as u16;
                let ip: std::net::IpAddr = if trimmed_host.eq_ignore_ascii_case("localhost") {
                    std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
                } else {
                    trimmed_host
                        .trim_start_matches('[')
                        .trim_end_matches(']')
                        .parse::<std::net::IpAddr>()
                        .map_err(|e| format!("invalid bridge proxy ip '{trimmed_host}': {e}"))?
                };
                Some(std::net::SocketAddr::new(ip, port_u16))
            } else {
                None
            };
            Ok(proxy::GatewayRouteMode::SystemTlsBridge { http_proxy })
        }
        other => Err(format!("unsupported JNI route mode code: {other}")),
    }
}

pub fn get_status_json() -> String {
    let snap_meta = gateway_lock().lock().as_ref().map(|g| {
        let mode = g.server.route_mode();
        (
            g.server.listen_port,
            mode == proxy::GatewayRouteMode::EchDirect,
            route_mode_status_name(&mode),
            Arc::clone(&g.doh),
            g.bypass_vpn,
            g.net_handle,
        )
    });

    let payload = if let Some((listen_port, is_ech_direct, route_mode_name, doh, bypass_req, net_handle)) =
        snap_meta
    {
        let sticky_ip = if is_ech_direct {
            doh.cached_sticky_ip_sync()
                .map(|ip| ip.to_string())
                .unwrap_or_default()
        } else {
            String::new()
        };
        GatewayStatusPayload {
            active: true,
            #[cfg(any(windows, test))]
            forum_proxy_stage: proxy::recent_forum_proxy_stage(),
            listen_port,
            route_mode: route_mode_name.to_string(),
            sticky_ip,
            bypass_vpn_requested: bypass_req,
            bypass_vpn_bound: bypass_req && net_handle != 0 && net_bind::last_bound_physical(),
            net_handle,
            network_gen: net_bind::network_gen(),
            ech_handshake_count: tls_upstream::ech_handshake_count(),
            last_ech_accepted: tls_upstream::last_ech_accepted(),
            last_bind_errno: net_bind::last_bind_errno(),
            last_error: last_error_string(),
        }
    } else {
        GatewayStatusPayload {
            active: false,
            #[cfg(any(windows, test))]
            forum_proxy_stage: None,
            listen_port: 0,
            route_mode: "stopped".to_string(),
            sticky_ip: String::new(),
            bypass_vpn_requested: false,
            bypass_vpn_bound: false,
            net_handle: net_bind::physical_handle(),
            network_gen: net_bind::network_gen(),
            ech_handshake_count: tls_upstream::ech_handshake_count(),
            last_ech_accepted: tls_upstream::last_ech_accepted(),
            last_bind_errno: net_bind::last_bind_errno(),
            last_error: last_error_string(),
        }
    };

    serde_json::to_string(&payload).unwrap_or_else(|_| "{\"active\":false}".to_string())
}

fn new_jstring(env: &JNIEnv<'_>, text: &str) -> jstring {
    match env.new_string(text) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeGenerateCaJson<'local>(
    env: JNIEnv<'local>,
    _cls: JClass<'local>,
) -> jstring {
    match generate_ca_json() {
        Ok(json) => new_jstring(&env, &json),
        Err(err) => {
            set_last_error(err);
            new_jstring(&env, "")
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeStartGateway<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    cert_pem: JString<'local>,
    key_pem: JString<'local>,
    net_handle: jlong,
    bypass_vpn: jboolean,
) -> jint {
    let Ok(cert) = env.get_string(&cert_pem).map(|s| s.to_string_lossy().into_owned()) else {
        set_last_error("invalid certPem JNI string");
        return -1;
    };
    let Ok(key) = env.get_string(&key_pem).map(|s| s.to_string_lossy().into_owned()) else {
        set_last_error("invalid keyPem JNI string");
        return -1;
    };
    let handle_u64 = net_handle as u64;
    let bypass = bypass_vpn == JNI_TRUE;
    match start_gateway(&cert, &key, handle_u64, bypass) {
        Ok(port) => port as jint,
        Err(err) => {
            set_last_error(err);
            -1
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeStartGatewayWithMode<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    cert_pem: JString<'local>,
    key_pem: JString<'local>,
    net_handle: jlong,
    bypass_vpn: jboolean,
    route_mode: jint,
    proxy_host: JString<'local>,
    proxy_port: jint,
) -> jint {
    let Ok(cert) = env.get_string(&cert_pem).map(|s| s.to_string_lossy().into_owned()) else {
        set_last_error("invalid certPem JNI string");
        return -1;
    };
    let Ok(key) = env.get_string(&key_pem).map(|s| s.to_string_lossy().into_owned()) else {
        set_last_error("invalid keyPem JNI string");
        return -1;
    };
    let host_str = if proxy_host.is_null() {
        String::new()
    } else {
        match env.get_string(&proxy_host) {
            Ok(s) => s.to_string_lossy().into_owned(),
            Err(_) => {
                set_last_error("invalid proxyHost JNI string");
                return -1;
            }
        }
    };
    let initial_mode = match parse_jni_route_mode(route_mode as i32, &host_str, proxy_port as i32) {
        Ok(m) => m,
        Err(err) => {
            set_last_error(err);
            return -1;
        }
    };
    let handle_u64 = net_handle as u64;
    let bypass = bypass_vpn == JNI_TRUE;
    match start_gateway_with_mode(&cert, &key, handle_u64, bypass, initial_mode) {
        Ok(port) => port as jint,
        Err(err) => {
            set_last_error(err);
            -1
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeSetRouteMode<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    route_mode: jint,
    proxy_host: JString<'local>,
    proxy_port: jint,
) -> jboolean {
    let host_str = if proxy_host.is_null() {
        String::new()
    } else {
        match env.get_string(&proxy_host) {
            Ok(s) => s.to_string_lossy().into_owned(),
            Err(_) => {
                set_last_error("invalid proxyHost JNI string");
                return 0;
            }
        }
    };
    let parsed_mode = match parse_jni_route_mode(route_mode as i32, &host_str, proxy_port as i32) {
        Ok(m) => m,
        Err(err) => {
            set_last_error(err);
            return 0;
        }
    };
    if set_gateway_route_mode(parsed_mode) {
        JNI_TRUE
    } else {
        0
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeStopGateway<'local>(
    _env: JNIEnv<'local>,
    _cls: JClass<'local>,
) {
    stop_gateway();
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeUpdateNetwork<'local>(
    _env: JNIEnv<'local>,
    _cls: JClass<'local>,
    net_handle: jlong,
    bypass_vpn: jboolean,
) {
    update_network(net_handle as u64, bypass_vpn == JNI_TRUE);
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeCanBindNetwork<'local>(
    _env: JNIEnv<'local>,
    _cls: JClass<'local>,
    net_handle: jlong,
) -> jboolean {
    if net_bind::can_bind_network(net_handle as u64) {
        JNI_TRUE
    } else {
        0
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeVerifyLeafDer<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    leaf_der: JByteArray<'local>,
    host: JString<'local>,
) -> jboolean {
    let Ok(der_bytes) = env.convert_byte_array(&leaf_der) else {
        return 0;
    };
    let Ok(host_str) = env.get_string(&host).map(|s| s.to_string_lossy().into_owned()) else {
        return 0;
    };
    if verify_leaf_der(&der_bytes, &host_str) {
        JNI_TRUE
    } else {
        0
    }
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeRotateStickyIp<'local>(
    _env: JNIEnv<'local>,
    _cls: JClass<'local>,
) {
    rotate_sticky_ip();
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeRotateStickyIpForChallenge<'local>(
    _env: JNIEnv<'local>,
    _cls: JClass<'local>,
) {
    rotate_sticky_ip_for_challenge();
}

#[no_mangle]
pub extern "system" fn Java_do_1_linux_lindo_ech_NativeEchBridge_nativeGetStatusJson<'local>(
    env: JNIEnv<'local>,
    _cls: JClass<'local>,
) -> jstring {
    let json = get_status_json();
    new_jstring(&env, &json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};
    use std::pin::Pin;
    use std::sync::Arc;

    use base64::Engine as _;
    use boring2::ssl::{Ssl, SslAcceptor, SslConnector, SslMethod, SslVerifyMode};
    use boring2::x509::store::X509StoreBuilder;
    use foreign_types::ForeignTypeRef;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio_boring2::SslStream;

    #[test]
    fn test_ca_leaf_minting_and_strict_verification() {
        let (ca1_cert, ca1_key) = ca::generate_root_ca_pem().unwrap();
        let (ca2_cert, ca2_key) = ca::generate_root_ca_pem().unwrap();
        let auth1 = CaAuthority::from_pem(&ca1_cert, &ca1_key).unwrap();
        let auth2 = CaAuthority::from_pem(&ca2_cert, &ca2_key).unwrap();

        let leaf_linuxdo = auth1.leaf_for_host("linux.do").unwrap();
        let der = leaf_linuxdo.cert.to_der().unwrap();
        assert!(auth1.verify_leaf_der(&der, "linux.do"));
        assert!(auth1.verify_leaf_der(&der, "LINUX.DO."));
        assert!(!auth1.verify_leaf_der(&der, "evil.example.com"));
        assert!(!auth1.verify_leaf_der(&der, "notlinux.do"));
        assert!(!auth1.verify_leaf_der(&der, "cdn.ldstatic.com"));
        // Reject certificate signed by another local CA
        assert!(!auth2.verify_leaf_der(&der, "linux.do"));
        // Reject corrupted DER bytes
        assert!(!auth1.verify_leaf_der(b"not-a-der-cert", "linux.do"));
    }

    #[test]
    fn test_dns_wire_encode_decode_https_ech_and_fakeip_filter() {
        let query = doh::build_dns_query("cloudflare-ech.com", doh::QTYPE_HTTPS);
        assert!(query.len() > 18);
        assert_eq!(&query[query.len() - 4..], &[0x00, 65, 0x00, 1]);

        // Synthetic DNS response with 2 answers:
        // 1) A record for linux.do -> 104.16.132.229 (TTL 120)
        // 2) HTTPS (Type 65) record with SvcPriority=1, Target='.', SvcParam key=4 (ipv4hint 172.67.150.25), key=5 (ECH=[0xAA, 0xBB, 0xCC, 0xDD])
        let mut pkt = vec![
            0x00, 0x00, 0x81, 0x80, // Header
            0x00, 0x01, // QDCOUNT=1
            0x00, 0x02, // ANCOUNT=2
            0x00, 0x00, 0x00, 0x00,
        ];
        // Question: cloudflare-ech.com HTTPS IN
        pkt.extend_from_slice(b"\x0ecloudflare-ech\x03com\x00");
        pkt.extend_from_slice(&[0x00, 65, 0x00, 0x01]);
        // Answer 1 (compressed pointer 0xC00C): A 104.16.132.229 TTL=120
        pkt.extend_from_slice(&[0xC0, 0x0C, 0x00, 1, 0x00, 1, 0x00, 0x00, 0x00, 120, 0x00, 4]);
        pkt.extend_from_slice(&[104, 16, 132, 229]);
        // Answer 2 (compressed pointer 0xC00C): HTTPS Type 65 TTL=90
        let https_rdata: Vec<u8> = vec![
            0x00, 0x01, // Priority=1
            0x00,       // TargetName='.'
            0x00, 0x04, 0x00, 0x04, 172, 67, 150, 25, // SvcParamKey=4 ipv4hint
            0x00, 0x05, 0x00, 0x04, 0xAA, 0xBB, 0xCC, 0xDD, // SvcParamKey=5 ECHConfigList
        ];
        pkt.extend_from_slice(&[0xC0, 0x0C, 0x00, 65, 0x00, 1, 0x00, 0x00, 0x00, 90]);
        pkt.extend_from_slice(&(https_rdata.len() as u16).to_be_bytes());
        pkt.extend_from_slice(&https_rdata);

        let parsed = doh::parse_dns_response(&pkt).unwrap();
        assert_eq!(parsed.ipv4, vec![Ipv4Addr::new(104, 16, 132, 229)]);
        assert_eq!(parsed.ipv4_hints, vec![Ipv4Addr::new(172, 67, 150, 25)]);
        assert_eq!(parsed.ech_configs, vec![vec![0xAA, 0xBB, 0xCC, 0xDD]]);
        assert_eq!(parsed.min_ttl_secs, 90);

        // FakeIP / bogon / public IP checks
        assert!(!doh::is_valid_public_ipv4(Ipv4Addr::new(198, 18, 0, 2)));
        assert!(!doh::is_valid_public_ipv4(Ipv4Addr::new(198, 19, 255, 1)));
        assert!(!doh::is_valid_public_ipv4(Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!doh::is_valid_public_ipv4(Ipv4Addr::new(10, 0, 0, 1)));
        assert!(!doh::is_valid_public_ipv4(Ipv4Addr::new(100, 64, 0, 1)));
        assert!(doh::is_valid_public_ipv4(Ipv4Addr::new(104, 16, 132, 229)));
    }

    #[test]
    fn test_doh_cf_ip_filter_rejects_gfw_poison_and_enterprise_1034_ips() {
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 16, 132, 229)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 16, 133, 229)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(199, 96, 59, 95)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 244, 46, 21)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(108, 160, 165, 139)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(173, 252, 248, 244)));
        assert!(!doh::is_cloudflare_for_linux_do(Ipv4Addr::new(198, 18, 0, 2)));

        assert!(doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 18, 10, 118)));
        assert!(doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 18, 11, 118)));
        assert!(doh::is_cloudflare_for_linux_do(Ipv4Addr::new(104, 20, 16, 234)));
        assert!(doh::is_cloudflare_for_linux_do(Ipv4Addr::new(172, 66, 166, 61)));
    }

    #[test]
    fn test_mitm_policy_excludes_turnstile_challenges() {
        assert!(proxy::should_mitm_host("linux.do"));
        assert!(proxy::should_mitm_host("LINUX.DO."));
        assert!(proxy::should_mitm_host("cdn.ldstatic.com"));
        assert!(proxy::should_mitm_host("idcflare.com"));
        assert!(!proxy::should_mitm_host("challenges.cloudflare.com"));
        assert!(!proxy::should_mitm_host("static.cloudflareinsights.com"));
        assert!(!proxy::should_mitm_host("github.com"));
    }

    fn global_test_lock() -> &'static tokio::sync::Mutex<()> {
        static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
    }

    #[tokio::test]
    async fn test_loopback_ech_gateway_and_tunnel_end_to_end() {
        let _serial = global_test_lock().lock().await;
        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        // Mint an upstream server CA + leaf for "linux.do" + an ECH acceptor.
        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();

        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"http/1.1" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert!(!hpke_key.is_null());
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert!(!ech_keys.is_null());
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(
                    ech_keys,
                    1,
                    ech_cfg.as_ptr(),
                    ech_cfg.len(),
                    hpke_key,
                ),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (tcp, _) = upstream_listener.accept().await.unwrap();
            let ssl = Ssl::new(up_acceptor.context()).unwrap();
            let mut tls = SslStream::new(ssl, tcp).unwrap();
            Pin::new(&mut tls).accept().await.unwrap();
            assert!(tls.ssl().ech_accepted());
            let mut buf = [0u8; 1024];
            let _ = tls.read(&mut buf).await.unwrap();
            tls.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nech-works",
            )
            .await
            .unwrap();
            tls.flush().await.unwrap();
        });

        // Start local ECH proxy gateway targeting our loopback ECH server.
        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: upstream_addr,
                ech_config_list: ech_list,
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let mut server = GatewayServer::start(Arc::clone(&gw_ca), doh, upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        // Client simulates WebView connecting through `HTTP CONNECT linux.do:443`.
        let mut client_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        client_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = vec![0u8; 64];
        let n = client_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n]).unwrap().contains("200 Connection Established"));

        let mut cli_builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        cli_builder.set_verify(SslVerifyMode::PEER);
        let mut cli_store = X509StoreBuilder::new().unwrap();
        cli_store.add_cert(gw_ca_cert).unwrap();
        cli_builder.set_verify_cert_store(cli_store.build()).unwrap();
        let _ = cli_builder.set_alpn_protos(b"\x08http/1.1");
        let ssl = cli_builder
            .build()
            .configure()
            .unwrap()
            .into_ssl("linux.do")
            .unwrap();
        let mut cli_tls = SslStream::new(ssl, client_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();
        cli_tls
            .write_all(b"GET /about.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut http_buf = Vec::new();
        cli_tls.read_to_end(&mut http_buf).await.unwrap();
        let text = String::from_utf8_lossy(&http_buf);
        assert!(text.contains("200 OK") && text.contains("ech-works"), "unexpected response: {text}");
        assert!(tls_upstream::ech_handshake_count() >= 1);
        assert!(tls_upstream::last_ech_accepted());

        // Also test transparent non-MITM CONNECT tunnel passthrough.
        let echo_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_addr = echo_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = echo_listener.accept().await.unwrap();
            let mut buf = [0u8; 32];
            let n = s.read(&mut buf).await.unwrap();
            s.write_all(&buf[..n]).await.unwrap();
        });
        let mut tun = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        tun.write_all(format!("CONNECT 127.0.0.1:{} HTTP/1.1\r\n\r\n", echo_addr.port()).as_bytes())
            .await
            .unwrap();
        let mut hdr = [0u8; 64];
        let hn = tun.read(&mut hdr).await.unwrap();
        assert!(std::str::from_utf8(&hdr[..hn]).unwrap().contains("200 Connection Established"));
        tun.write_all(b"PING_TURNSTILE").await.unwrap();
        let mut echo = [0u8; 32];
        let en = tun.read(&mut echo).await.unwrap();
        assert_eq!(&echo[..en], b"PING_TURNSTILE");

        server.stop();
    }

    #[tokio::test]
    async fn test_loopback_h2_over_ech_gateway_and_pooled_reuse() {
        let _serial = global_test_lock().lock().await;
        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();

        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert!(!hpke_key.is_null());
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert!(!ech_keys.is_null());
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(
                    ech_keys,
                    1,
                    ech_cfg.as_ptr(),
                    ech_cfg.len(),
                    hpke_key,
                ),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let up_accept_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let up_accept_count_srv = Arc::clone(&up_accept_count);
        tokio::spawn(async move {
            while let Ok((tcp, _)) = upstream_listener.accept().await {
                up_accept_count_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let ssl = Ssl::new(up_acceptor.context()).unwrap();
                let mut tls = SslStream::new(ssl, tcp).unwrap();
                Pin::new(&mut tls).accept().await.unwrap();
                assert!(tls.ssl().ech_accepted());
                assert_eq!(tls.ssl().selected_alpn_protocol(), Some(b"h2".as_slice()));
                let svc = hyper::service::service_fn(|req: hyper::Request<hyper::body::Incoming>| async move {
                    assert_eq!(req.uri().scheme_str(), Some("https"));
                    assert_eq!(req.uri().authority().map(|a| a.as_str()), Some("linux.do"));
                    assert!(!req.headers().contains_key(http::header::HOST));
                    let pq = req.uri().path_and_query().map(|v| v.as_str()).unwrap_or("/");
                    if pq == "/restricted" {
                        return Ok(hyper::Response::builder().status(403).header("content-length", "6")
                            .body(http_body_util::Full::new(bytes::Bytes::from_static(b"denied"))).unwrap());
                    }
                    let body = format!("h2-ech:{pq}");
                    Ok::<_, std::convert::Infallible>(hyper::Response::new(
                        http_body_util::Full::new(bytes::Bytes::from(body)),
                    ))
                });
                tokio::spawn(async move {
                    let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                        .await;
                });
            }
        });

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: upstream_addr,
                ech_config_list: ech_list,
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let mut server = GatewayServer::start(Arc::clone(&gw_ca), doh, upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let mut client_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        client_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = vec![0u8; 64];
        let n = client_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n]).unwrap().contains("200 Connection Established"));

        let mut cli_builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        cli_builder.set_verify(SslVerifyMode::PEER);
        let mut cli_store = X509StoreBuilder::new().unwrap();
        cli_store.add_cert(gw_ca_cert).unwrap();
        cli_builder.set_verify_cert_store(cli_store.build()).unwrap();
        let _ = cli_builder.set_alpn_protos(b"\x08http/1.1");
        let ssl = cli_builder
            .build()
            .configure()
            .unwrap()
            .into_ssl("linux.do")
            .unwrap();
        let mut cli_tls = SslStream::new(ssl, client_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        // Request 1 (keep-alive) establishes pooled H2 over ECH.
        cli_tls
            .write_all(
                b"GET /latest.json?ascending=false HTTP/1.1\r\nHost: linux.do\r\nProxy-Connection: keep-alive\r\n\r\n",
            )
            .await
            .unwrap();
        let mut first_buf = Vec::new();
        let mut tmp = [0u8; 1024];
        loop {
            let r = cli_tls.read(&mut tmp).await.unwrap();
            assert!(r > 0, "unexpected EOF waiting for H2 response 1");
            first_buf.extend_from_slice(&tmp[..r]);
            if String::from_utf8_lossy(&first_buf).contains("h2-ech:/latest.json?ascending=false") {
                break;
            }
        }

        // A complete refusal must reach the client without opening another upstream connection.
        cli_tls.write_all(b"GET /restricted HTTP/1.1\r\nHost: linux.do\r\n\r\n").await.unwrap();
        let mut refused = Vec::new();
        while !String::from_utf8_lossy(&refused).contains("denied") {
            let n = tokio::time::timeout(std::time::Duration::from_secs(5), cli_tls.read(&mut tmp))
                .await.expect("timed out waiting for the 403").unwrap();
            assert!(n > 0);
            refused.extend_from_slice(&tmp[..n]);
        }
        assert!(String::from_utf8_lossy(&refused).contains("403 Forbidden"));

        // Request 2 reuses the pooled H2 sender on the same upstream connection.
        cli_tls
            .write_all(b"GET /t/topic/123.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut second_buf = Vec::new();
        cli_tls.read_to_end(&mut second_buf).await.unwrap();
        let second_text = String::from_utf8_lossy(&second_buf);
        assert!(
            second_text.contains("200 OK") && second_text.contains("h2-ech:/t/topic/123.json"),
            "unexpected pooled H2 response: {second_text}"
        );
        assert_eq!(
            up_accept_count.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "expected second request to reuse the pooled H2 connection"
        );
        assert!(tls_upstream::ech_handshake_count() >= 1);
        assert!(tls_upstream::last_ech_accepted());

        server.stop();
    }

    #[tokio::test]
    async fn test_dead_pooled_h2_evicts_and_transparently_reconnects() {
        let _serial = global_test_lock().lock().await;
        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();

        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(
                    ech_keys,
                    1,
                    ech_cfg.as_ptr(),
                    ech_cfg.len(),
                    hpke_key,
                ),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let up_accept_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let up_accept_count_srv = Arc::clone(&up_accept_count);
        let kill_conn1 = Arc::new(tokio::sync::Notify::new());
        let kill_conn1_srv = Arc::clone(&kill_conn1);

        tokio::spawn(async move {
            while let Ok((tcp, _)) = upstream_listener.accept().await {
                let conn_idx = up_accept_count_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                let ssl = Ssl::new(up_acceptor.context()).unwrap();
                let mut tls = SslStream::new(ssl, tcp).unwrap();
                Pin::new(&mut tls).accept().await.unwrap();
                let svc = hyper::service::service_fn(move |req: hyper::Request<hyper::body::Incoming>| async move {
                    let pq = req.uri().path_and_query().map(|v| v.as_str()).unwrap_or("/");
                    let body = format!("conn{conn_idx}:{pq}");
                    Ok::<_, std::convert::Infallible>(hyper::Response::new(
                        http_body_util::Full::new(bytes::Bytes::from(body)),
                    ))
                });
                let conn_kill = Arc::clone(&kill_conn1_srv);
                tokio::spawn(async move {
                    let h2_fut = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc);
                    if conn_idx == 1 {
                        tokio::select! {
                            _ = h2_fut => {}
                            _ = conn_kill.notified() => {}
                        }
                    } else {
                        let _ = h2_fut.await;
                    }
                });
            }
        });

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: upstream_addr,
                ech_config_list: ech_list,
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let mut server = GatewayServer::start(Arc::clone(&gw_ca), doh, upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let mut client_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        client_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = vec![0u8; 64];
        let n = client_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n]).unwrap().contains("200 Connection Established"));

        let mut cli_builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        cli_builder.set_verify(SslVerifyMode::PEER);
        let mut cli_store = X509StoreBuilder::new().unwrap();
        cli_store.add_cert(gw_ca_cert).unwrap();
        cli_builder.set_verify_cert_store(cli_store.build()).unwrap();
        let _ = cli_builder.set_alpn_protos(b"\x08http/1.1");
        let ssl = cli_builder.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, client_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        // Request 1 succeeds on conn 1.
        cli_tls
            .write_all(b"GET /step1 HTTP/1.1\r\nHost: linux.do\r\nProxy-Connection: keep-alive\r\n\r\n")
            .await
            .unwrap();
        let mut first_buf = Vec::new();
        let mut tmp = [0u8; 1024];
        loop {
            let r = cli_tls.read(&mut tmp).await.unwrap();
            assert!(r > 0);
            first_buf.extend_from_slice(&tmp[..r]);
            if String::from_utf8_lossy(&first_buf).contains("conn1:/step1") {
                break;
            }
        }

        // Drop upstream connection #1 completely before Request 2.
        kill_conn1.notify_waiters();
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;

        // Request 2 evicts dead conn 1 and reconnects transparently on conn 2.
        cli_tls
            .write_all(b"GET /challenge HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut second_buf = Vec::new();
        cli_tls.read_to_end(&mut second_buf).await.unwrap();
        let second_text = String::from_utf8_lossy(&second_buf);
        assert!(
            second_text.contains("200 OK") && second_text.contains("conn2:/challenge"),
            "expected transparent reconnect onto conn 2, got: {second_text}"
        );
        assert_eq!(
            up_accept_count.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "expected dead pooled connection eviction and reconnect to conn 2"
        );

        server.stop();
    }

    #[tokio::test]
    async fn loopback_proxy_records_connect_stage_without_reply_or_credentials() {
        let _serial = global_test_lock().lock().await;
        let (cert, key) = ca::generate_root_ca_pem().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_addr = listener.local_addr().unwrap();
        let mode = proxy::GatewayRouteMode::SystemPassThroughSpec {
            spec: proxy::SystemProxySpec::Proxy {
                proxy: proxy::UpstreamProxy::from_socket_addr(proxy_addr),
                bypass: vec![],
            },
        };
        let port = start_gateway_with_mode(&cert, &key, 0, false, mode).unwrap();
        let upstream = tokio::spawn(async move {
            for accepted in [false, true] {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req = Vec::new();
                while !req.ends_with(b"\r\n\r\n") {
                    req.push(sock.read_u8().await.unwrap());
                }
                assert!(req.starts_with(b"CONNECT linux.do:443 HTTP/1.1"));
                if accepted {
                    sock.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await.unwrap();
                    let mut buf = [0; 5];
                    sock.read_exact(&mut buf).await.unwrap();
                } else {
                    sock.write_all(b"HTTP/1.1 407 private-proxy-message\r\n\r\n").await.unwrap();
                }
            }
        });
        for (stage, code) in [("connect_rejected", 502), ("closed_before_reply", 200)] {
            let mut client = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            client.write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n").await.unwrap();
            let mut reply = Vec::new();
            while !reply.ends_with(b"\r\n\r\n") {
                reply.push(client.read_u8().await.unwrap());
            }
            assert!(reply.starts_with(format!("HTTP/1.1 {code}").as_bytes()));
            if code == 200 { client.write_all(b"hello").await.unwrap(); }
            client.shutdown().await.unwrap();
            client.read_to_end(&mut reply).await.unwrap();
            // Peer EOF can arrive before the copy task publishes its final byte counts.
            let status = tokio::time::timeout(std::time::Duration::from_secs(1), async {
                loop {
                    let status = get_status_json();
                    if status.contains(stage) { break status; }
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            }).await.unwrap();
            assert!(!status.contains("private-proxy-message"));
            let data: serde_json::Value = serde_json::from_str(&status).unwrap();
            assert_eq!(data["forumProxyStage"], stage);
            assert_eq!(data["routeMode"], "system_passthrough");
        }
        upstream.await.unwrap();
        notify_network_changed();
        let status: serde_json::Value = serde_json::from_str(&get_status_json()).unwrap();
        assert!(status["forumProxyStage"].is_null());
        stop_gateway();
    }

    #[tokio::test]
    async fn test_system_passthrough_mode_bypasses_mitm_and_chains_http_proxy() {
        let _serial = global_test_lock().lock().await;
        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        assert!(!gw_ca.spki_sha256_base64().unwrap().is_empty());

        let doh = DohResolver::new().unwrap();
        let upstream = UpstreamPool::new(Arc::clone(&doh)).unwrap();
        let mut server = GatewayServer::start(Arc::clone(&gw_ca), doh, upstream)
            .await
            .unwrap();

        // Spawn a mock upstream HTTP proxy (simulating Clash / V2RayN) and echo target.
        let upstream_proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_proxy_addr = upstream_proxy_listener.local_addr().unwrap();
        let captured_connect = Arc::new(Mutex::new(String::new()));
        let captured_clone = Arc::clone(&captured_connect);

        tokio::spawn(async move {
            let (mut sock, _) = upstream_proxy_listener.accept().await.unwrap();
            let mut buf = [0u8; 512];
            let n = sock.read(&mut buf).await.unwrap();
            *captured_clone.lock() = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            let mut payload = [0u8; 64];
            let pn = sock.read(&mut payload).await.unwrap();
            let mut reply = b"PROXY_ECHO:".to_vec();
            reply.extend_from_slice(&payload[..pn]);
            sock.write_all(&reply).await.unwrap();
        });

        server.set_route_mode(proxy::GatewayRouteMode::SystemPassThrough {
            http_proxy: Some(upstream_proxy_addr),
        });
        assert!(matches!(
            server.route_mode(),
            proxy::GatewayRouteMode::SystemPassThrough { .. }
        ));

        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);
        let mut cli = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        // Notice: even for MITM domain `linux.do:443`, SystemPassThrough MUST tunnel transparently without TLS MITM!
        cli.write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut hdr = [0u8; 64];
        let hn = cli.read(&mut hdr).await.unwrap();
        assert!(std::str::from_utf8(&hdr[..hn]).unwrap().contains("200 Connection Established"));

        cli.write_all(b"HELLO_ECH_BYPASS").await.unwrap();
        let mut echoed = [0u8; 64];
        let en = cli.read(&mut echoed).await.unwrap();
        assert_eq!(&echoed[..en], b"PROXY_ECHO:HELLO_ECH_BYPASS");
        assert!(captured_connect.lock().starts_with("CONNECT linux.do:443 HTTP/1.1"));

        server.stop();
    }

    #[tokio::test]
    async fn test_upstream_send_timeout_and_notify_network_changed_bump_gen() {
        let _serial = global_test_lock().lock().await;
        assert_eq!(tls_upstream::H2_POOL_PROBE_TIMEOUT, std::time::Duration::from_secs(3));
        assert_eq!(tls_upstream::UPSTREAM_TCP_CONNECT_TIMEOUT, std::time::Duration::from_millis(3500));
        assert_eq!(tls_upstream::UPSTREAM_TLS_HANDSHAKE_TIMEOUT, std::time::Duration::from_millis(4000));
        assert_eq!(tls_upstream::UPSTREAM_GET_HEADER_TIMEOUT, std::time::Duration::from_secs(8));
        assert_eq!(
            tls_upstream::upstream_send_timeout_for_path(&http::Method::POST, "/uploads.json"),
            std::time::Duration::from_secs(95)
        );
        assert_eq!(
            tls_upstream::upstream_send_timeout_for_path(&http::Method::POST, "/posts.json"),
            std::time::Duration::from_secs(25)
        );
        assert_eq!(
            tls_upstream::upstream_send_timeout_for_path(&http::Method::GET, "/latest.json"),
            std::time::Duration::from_secs(8)
        );

        let before_gen = net_bind::network_gen();
        notify_network_changed();
        assert!(net_bind::network_gen() > before_gen);
    }

    #[tokio::test]
    async fn test_tls_handshake_timeout_rotates_sticky_ip_and_recovers() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        // Listener 1 accepts TCP immediately but stalls TLS ServerHello to trigger TLS handshake timeout.
        let stalled_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stalled_addr = stalled_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((_tcp, _)) = stalled_listener.accept().await {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        });

        // Listener 2 completes BoringSSL ECH + H2 cleanly.
        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();
        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(ech_keys, 1, ech_cfg.as_ptr(), ech_cfg.len(), hpke_key),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        let healthy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_addr = healthy_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((tcp, _)) = healthy_listener.accept().await {
                let ssl = Ssl::new(up_acceptor.context()).unwrap();
                let mut tls = SslStream::new(ssl, tcp).unwrap();
                Pin::new(&mut tls).accept().await.unwrap();
                assert!(tls.ssl().ech_accepted());
                let svc = hyper::service::service_fn(|_req: hyper::Request<hyper::body::Incoming>| async move {
                    Ok::<_, std::convert::Infallible>(hyper::Response::new(
                        http_body_util::Full::new(bytes::Bytes::from_static(b"recovered-after-tls-timeout")),
                    ))
                });
                let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                    .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                    .await;
            }
        });

        let ip1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip2 = Ipv4Addr::new(104, 18, 11, 118);
        let doh = DohResolver::new().unwrap();
        doh.seed_ech_cache_for_test(ech_list, vec![ip1, ip2]).await;
        assert_eq!(doh.cached_sticky_ip_sync(), Some(ip1));

        let mut ip_map = std::collections::HashMap::new();
        ip_map.insert(ip1, stalled_addr);
        ip_map.insert(ip2, healthy_addr);

        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_for_doh_rotation_test(
            Arc::clone(&doh),
            &up_ca_x509,
            ip_map,
            std::time::Duration::from_millis(200),
        )
        .unwrap();

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let mut server = GatewayServer::start(Arc::clone(&gw_ca), Arc::clone(&doh), upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let mut client_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        client_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let n = client_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n]).unwrap().contains("200 Connection Established"));

        let mut cli_builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        cli_builder.set_verify(SslVerifyMode::PEER);
        let mut cli_store = X509StoreBuilder::new().unwrap();
        cli_store.add_cert(gw_ca_cert).unwrap();
        cli_builder.set_verify_cert_store(cli_store.build()).unwrap();
        let _ = cli_builder.set_alpn_protos(b"\x08http/1.1");
        let ssl = cli_builder.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, client_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        cli_tls
            .write_all(b"GET /latest.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        cli_tls.read_to_end(&mut buf).await.unwrap();
        let resp_text = String::from_utf8_lossy(&buf);
        assert!(
            resp_text.contains("200 OK") && resp_text.contains("recovered-after-tls-timeout"),
            "expected retry onto healthy sticky IP after TLS timeout, got: {resp_text}"
        );
        assert_eq!(
            doh.cached_sticky_ip_sync(),
            Some(ip2),
            "expected TLS handshake timeout on ip1 to rotate sticky_ip to ip2"
        );

        server.stop();
    }

    #[tokio::test]
    async fn test_per_host_sharded_connect_lock_does_not_block_other_hosts() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let leaf_main = up_ca.leaf_for_host("linux.do").unwrap();

        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&leaf_main.cert).unwrap();
        up_acc_builder.set_private_key(&leaf_main.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(ech_keys, 1, ech_cfg.as_ptr(), ech_cfg.len(), hpke_key),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        // Connection 1 (cdn.ldstatic.com) stalls handshake for 650ms; Connection 2 (linux.do) responds immediately.
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let conn_seq = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let conn_seq_srv = Arc::clone(&conn_seq);
        tokio::spawn(async move {
            while let Ok((tcp, _)) = upstream_listener.accept().await {
                let idx = conn_seq_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let acc = Arc::clone(&up_acceptor);
                tokio::spawn(async move {
                    if idx == 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(650)).await;
                        return;
                    }
                    let ssl = Ssl::new(acc.context()).unwrap();
                    let mut tls = SslStream::new(ssl, tcp).unwrap();
                    Pin::new(&mut tls).accept().await.unwrap();
                    let svc = hyper::service::service_fn(|_req: hyper::Request<hyper::body::Incoming>| async move {
                        Ok::<_, std::convert::Infallible>(hyper::Response::new(
                            http_body_util::Full::new(bytes::Bytes::from_static(b"fast-linuxdo")),
                        ))
                    });
                    let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                        .await;
                });
            }
        });

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: upstream_addr,
                ech_config_list: ech_list,
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let mut server = GatewayServer::start(Arc::clone(&gw_ca), doh, upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let gw_ca_cdn = gw_ca_cert.clone();
        let slow_cdn_task = tokio::spawn(async move {
            let mut tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
            tcp.write_all(b"CONNECT cdn.ldstatic.com:443 HTTP/1.1\r\nHost: cdn.ldstatic.com:443\r\n\r\n")
                .await
                .unwrap();
            let mut resp = [0u8; 64];
            let _ = tcp.read(&mut resp).await.unwrap();
            let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
            b.set_verify(SslVerifyMode::PEER);
            let mut s = X509StoreBuilder::new().unwrap();
            s.add_cert(gw_ca_cdn).unwrap();
            b.set_verify_cert_store(s.build()).unwrap();
            let _ = b.set_alpn_protos(b"\x08http/1.1");
            let ssl = b.build().configure().unwrap().into_ssl("cdn.ldstatic.com").unwrap();
            let mut tls = SslStream::new(ssl, tcp).unwrap();
            Pin::new(&mut tls).connect().await.unwrap();
            let _ = tls
                .write_all(b"GET /asset.js HTTP/1.1\r\nHost: cdn.ldstatic.com\r\nConnection: close\r\n\r\n")
                .await;
            let mut out = Vec::new();
            let _ = tls.read_to_end(&mut out).await;
        });

        // Wait until `cdn.ldstatic.com` has accepted TCP on upstream (holding its per-host connect_lock).
        while conn_seq.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }

        let start = std::time::Instant::now();
        let mut fast_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        fast_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut resp = [0u8; 64];
        let _ = fast_tcp.read(&mut resp).await.unwrap();
        let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
        b.set_verify(SslVerifyMode::PEER);
        let mut s = X509StoreBuilder::new().unwrap();
        s.add_cert(gw_ca_cert).unwrap();
        b.set_verify_cert_store(s.build()).unwrap();
        let _ = b.set_alpn_protos(b"\x08http/1.1");
        let ssl = b.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut fast_tls = SslStream::new(ssl, fast_tcp).unwrap();
        Pin::new(&mut fast_tls).connect().await.unwrap();
        fast_tls
            .write_all(b"GET /latest.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut out = Vec::new();
        fast_tls.read_to_end(&mut out).await.unwrap();
        let elapsed = start.elapsed();
        let body = String::from_utf8_lossy(&out);
        assert!(body.contains("fast-linuxdo"), "unexpected body: {body}");
        assert!(
            elapsed < std::time::Duration::from_millis(450),
            "expected per-host sharded connect_lock not to wait 650ms for cdn.ldstatic.com, took {elapsed:?}"
        );

        slow_cdn_task.abort();
        server.stop();
    }

    #[tokio::test]
    async fn test_bypass_vpn_never_falls_back_to_unbound_tun_or_fakeip() {
        let _serial = global_test_lock().lock().await;
        net_bind::reset_test_unbound_connect_count();
        net_bind::set_test_force_bind_errno(1); // EPERM on physical interface
        net_bind::update_network(777, true);

        let pub_addr: SocketAddr = "104.18.10.118:443".parse().unwrap();
        let res = net_bind::connect_tcp(pub_addr, std::time::Duration::from_millis(300)).await;
        assert!(res.is_err(), "expected bound socket failure to propagate directly without tun0 fallback");
        assert_eq!(
            net_bind::test_unbound_connect_count(),
            0,
            "MUST NOT fall back to unbound connect_with_handle(..., None) when bypass_vpn == true"
        );
        assert!(!net_bind::last_bound_physical());
        assert_eq!(net_bind::last_bind_errno(), 1);

        // Missing physical handle under bypass_vpn == true must also reject without unbound fallback.
        net_bind::update_network(0, true);
        let res_no_handle = net_bind::connect_tcp(pub_addr, std::time::Duration::from_millis(300)).await;
        assert!(res_no_handle.is_err());
        assert_eq!(net_bind::test_unbound_connect_count(), 0);

        // FakeIP literal must be rejected immediately under bypass_vpn == true.
        net_bind::update_network(777, true);
        let doh = DohResolver::new().unwrap();
        assert!(doh.resolve_clean_a("198.18.0.2").await.is_err());

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let upstream = UpstreamPool::new(Arc::clone(&doh)).unwrap();
        let mut server = GatewayServer::start(gw_ca, doh, upstream).await.unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);
        let mut tun = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        tun.write_all(b"CONNECT 198.18.0.2:443 HTTP/1.1\r\nHost: 198.18.0.2:443\r\n\r\n")
            .await
            .unwrap();
        let mut resp = [0u8; 64];
        let n = tun.read(&mut resp).await.unwrap();
        assert!(
            std::str::from_utf8(&resp[..n]).unwrap().contains("502 Bad Gateway"),
            "expected FakeIP tunnel target to fail fast with 502 under bypass_vpn"
        );
        assert_eq!(net_bind::test_unbound_connect_count(), 0);

        server.stop();
        net_bind::set_test_force_bind_errno(0);
        net_bind::update_network(0, false);
    }

    #[tokio::test]
    async fn test_fast_tcp_candidate_ordering_and_rotate_sticky_ip_clears_pool() {
        let _serial = global_test_lock().lock().await;
        net_bind::set_test_force_bind_errno(0);
        net_bind::update_network(0, false);

        // Verify Cloudflare Anycast filter accepts 104.16.x.x for Turnstile while rejecting FakeIP/poison.
        assert!(doh::is_cloudflare_anycast_ipv4(Ipv4Addr::new(104, 16, 132, 229)));
        assert!(doh::is_cloudflare_anycast_ipv4(Ipv4Addr::new(104, 18, 10, 118)));
        assert!(!doh::is_cloudflare_anycast_ipv4(Ipv4Addr::new(198, 18, 0, 2)));
        assert!(!doh::is_cloudflare_anycast_ipv4(Ipv4Addr::new(199, 96, 59, 95)));

        // Candidate 0 is a closed port (immediate ECONNREFUSED); Candidate 1 is a live TCP listener.
        let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        let live_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let live_addr = live_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = live_listener.accept().await;
        });

        let ordered = doh::order_socket_addrs_by_fast_tcp(
            &[dead_addr, live_addr],
            std::time::Duration::from_millis(500),
        )
        .await;
        assert_eq!(ordered, vec![live_addr, dead_addr]);

        // Verify `rotate_sticky_ip()` (JNI `nativeRotateStickyIp`) bumps NETWORK_GEN and rotates sticky IP.
        let (ca_pem, key_pem) = ca::generate_root_ca_pem().unwrap();
        let port = tokio::task::spawn_blocking(move || start_gateway(&ca_pem, &key_pem, 0, false))
            .await
            .unwrap()
            .unwrap();
        assert!(port > 0);

        let ip1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip2 = Ipv4Addr::new(104, 18, 11, 118);
        let gw_doh = gateway_lock()
            .lock()
            .as_ref()
            .map(|g| Arc::clone(&g.doh))
            .unwrap();
        gw_doh
            .seed_ech_cache_for_test(vec![0xAA, 0xBB], vec![ip1, ip2])
            .await;

        let gen_before = net_bind::network_gen();
        rotate_sticky_ip();
        let gen_after = net_bind::network_gen();
        assert!(gen_after > gen_before, "expected rotate_sticky_ip to bump NETWORK_GEN");

        let status = get_status_json();
        assert!(
            status.contains(&format!("\"stickyIp\":\"{ip2}\"")),
            "expected rotate_sticky_ip to rotate stickyIp from {ip1} to {ip2}, got: {status}"
        );

        stop_gateway();
    }

    #[tokio::test]
    async fn test_blackholed_h2_pool_probe_timeout_rotates_sticky_ip_and_reconnects() {
        let _serial = global_test_lock().lock().await;
        net_bind::set_test_force_bind_errno(0);
        net_bind::update_network(0, false);

        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();
        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(ech_keys, 1, ech_cfg.as_ptr(), ech_cfg.len(), hpke_key),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        // Listener 1 (ip1): serves /req1, then blackholes /req2 for 10s (simulating NAT/edge silent drop).
        let l1 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let l1_addr = l1.local_addr().unwrap();
        let acc1 = Arc::clone(&up_acceptor);
        tokio::spawn(async move {
            if let Ok((tcp, _)) = l1.accept().await {
                let ssl = Ssl::new(acc1.context()).unwrap();
                let mut tls = SslStream::new(ssl, tcp).unwrap();
                Pin::new(&mut tls).accept().await.unwrap();
                let svc = hyper::service::service_fn(|req: hyper::Request<hyper::body::Incoming>| async move {
                    if req.uri().path() == "/req2" {
                        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    }
                    Ok::<_, std::convert::Infallible>(hyper::Response::new(
                        http_body_util::Full::new(bytes::Bytes::from_static(b"ip1-ok")),
                    ))
                });
                let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                    .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                    .await;
            }
        });

        // Listener 2 (ip2): responds immediately.
        let l2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let l2_addr = l2.local_addr().unwrap();
        let acc2 = Arc::clone(&up_acceptor);
        tokio::spawn(async move {
            if let Ok((tcp, _)) = l2.accept().await {
                let ssl = Ssl::new(acc2.context()).unwrap();
                let mut tls = SslStream::new(ssl, tcp).unwrap();
                Pin::new(&mut tls).accept().await.unwrap();
                let svc = hyper::service::service_fn(|_req: hyper::Request<hyper::body::Incoming>| async move {
                    Ok::<_, std::convert::Infallible>(hyper::Response::new(
                        http_body_util::Full::new(bytes::Bytes::from_static(b"ip2-recovered")),
                    ))
                });
                let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                    .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                    .await;
            }
        });

        let ip1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip2 = Ipv4Addr::new(104, 18, 11, 118);
        let doh = DohResolver::new().unwrap();
        doh.seed_ech_cache_for_test(ech_list, vec![ip1, ip2]).await;

        let mut ip_map = std::collections::HashMap::new();
        ip_map.insert(ip1, l1_addr);
        ip_map.insert(ip2, l2_addr);

        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_for_doh_rotation_test(
            Arc::clone(&doh),
            &up_ca_x509,
            ip_map,
            std::time::Duration::from_secs(4),
        )
        .unwrap();

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let mut server = GatewayServer::start(gw_ca, Arc::clone(&doh), upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let mut cli_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let _ = cli_tcp.read(&mut conn_resp).await.unwrap();

        let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
        b.set_verify(SslVerifyMode::PEER);
        let mut s = X509StoreBuilder::new().unwrap();
        s.add_cert(gw_ca_cert).unwrap();
        b.set_verify_cert_store(s.build()).unwrap();
        let _ = b.set_alpn_protos(b"\x08http/1.1");
        let ssl = b.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, cli_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        // Request 1 warms h2_pool on ip1.
        cli_tls
            .write_all(b"GET /req1 HTTP/1.1\r\nHost: linux.do\r\nProxy-Connection: keep-alive\r\n\r\n")
            .await
            .unwrap();
        let mut r1 = Vec::new();
        let mut tmp = [0u8; 256];
        loop {
            let n = cli_tls.read(&mut tmp).await.unwrap();
            assert!(n > 0);
            r1.extend_from_slice(&tmp[..n]);
            if String::from_utf8_lossy(&r1).contains("ip1-ok") {
                break;
            }
        }
        assert_eq!(doh.cached_sticky_ip_sync(), Some(ip1));

        // Request 2 hits 5s H2_POOL_GET_FAILOVER_TIMEOUT on ip1, rotates sticky_ip -> ip2, and succeeds.
        let t0 = std::time::Instant::now();
        cli_tls
            .write_all(b"GET /req2 HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut r2 = Vec::new();
        cli_tls.read_to_end(&mut r2).await.unwrap();
        let elapsed = t0.elapsed();
        let r2_text = String::from_utf8_lossy(&r2);
        assert!(
            r2_text.contains("200 OK") && r2_text.contains("ip2-recovered"),
            "expected pooled H2 probe timeout to failover onto ip2, got: {r2_text}"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(6500),
            "expected H2 pool failover ~5s + reconnect well below 10s JS timeout, took {elapsed:?}"
        );
        assert_eq!(doh.cached_sticky_ip_sync(), Some(ip2));

        server.stop();
    }

    #[tokio::test]
    async fn test_ech_config_validator_rejects_boringssl_placeholder_and_protects_doh_cache() {
        let _serial = global_test_lock().lock().await;
        let valid_ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();
        let boringssl_poison_placeholder = [0xfe_u8, 0x0d, 0xff, 0xff, 0xff];

        assert!(tls_upstream::is_valid_ech_config_list(&valid_ech_list));
        assert!(!tls_upstream::is_valid_ech_config_list(&[]));
        assert!(!tls_upstream::is_valid_ech_config_list(&boringssl_poison_placeholder));
        assert!(!tls_upstream::is_valid_ech_config_list(&valid_ech_list[..10]));

        let ip1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip2 = Ipv4Addr::new(172, 66, 166, 61);
        let doh = DohResolver::new().unwrap();
        doh.seed_ech_cache_for_test(valid_ech_list.clone(), vec![ip1, ip2]).await;

        // Poison placeholder or empty slice MUST NEVER overwrite cached `ech_config_list`!
        doh.update_ech_retry_configs(boringssl_poison_placeholder.to_vec()).await;
        doh.update_ech_retry_configs(Vec::new()).await;
        let (cached_list, cached_ip) = doh.get_ech_and_sticky_ip().await.unwrap();
        assert_eq!(cached_list, valid_ech_list);
        assert_eq!(cached_ip, ip1);
    }

    #[tokio::test]
    async fn test_hedged_backup_tls_handshake_wins_when_primary_stalls() {
        let _serial = global_test_lock().lock().await;
        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();

        let mut up_acc_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());
        unsafe {
            boring_sys2::init();
            let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
            assert_eq!(
                boring_sys2::EVP_HPKE_KEY_init(
                    hpke_key,
                    boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                    ech_key.as_ptr(),
                    ech_key.len(),
                ),
                1
            );
            let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
            assert_eq!(
                boring_sys2::SSL_ECH_KEYS_add(ech_keys, 1, ech_cfg.as_ptr(), ech_cfg.len(), hpke_key),
                1
            );
            assert_eq!(
                boring_sys2::SSL_CTX_set1_ech_keys(up_acceptor.context().as_ptr() as *mut _, ech_keys),
                1
            );
            boring_sys2::SSL_ECH_KEYS_free(ech_keys);
            boring_sys2::EVP_HPKE_KEY_free(hpke_key);
        }

        // Primary listener accepts TCP immediately (0ms) and blackholes TLS ServerHello for 10s!
        let l_stalled = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stalled_addr = l_stalled.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((_tcp, _)) = l_stalled.accept().await {
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    drop(_tcp);
                });
            }
        });

        // Backup listener serves healthy ECH + HTTP/2 immediately!
        let l_backup = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_addr = l_backup.local_addr().unwrap();
        let acc_clone = Arc::clone(&up_acceptor);
        tokio::spawn(async move {
            while let Ok((tcp, _)) = l_backup.accept().await {
                let acc = Arc::clone(&acc_clone);
                tokio::spawn(async move {
                    let ssl = Ssl::new(acc.context()).unwrap();
                    let mut tls = SslStream::new(ssl, tcp).unwrap();
                    if Pin::new(&mut tls).accept().await.is_ok() {
                        let svc = hyper::service::service_fn(|_req: hyper::Request<hyper::body::Incoming>| async move {
                            Ok::<_, std::convert::Infallible>(hyper::Response::new(
                                http_body_util::Full::new(bytes::Bytes::from_static(b"hedged-backup-ok")),
                            ))
                        });
                        let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                            .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                            .await;
                    }
                });
            }
        });

        let ip_primary = Ipv4Addr::new(104, 18, 10, 118);
        let ip_backup = Ipv4Addr::new(172, 66, 166, 61);
        let doh = DohResolver::new().unwrap();
        doh.seed_ech_cache_for_test(ech_list, vec![ip_primary, ip_backup]).await;

        let mut ip_map = std::collections::HashMap::new();
        ip_map.insert(ip_primary, stalled_addr);
        ip_map.insert(ip_backup, backup_addr);

        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_for_doh_rotation_test(
            Arc::clone(&doh),
            &up_ca_x509,
            ip_map,
            std::time::Duration::from_secs(4),
        )
        .unwrap();

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let mut server = GatewayServer::start(gw_ca, Arc::clone(&doh), upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let t0 = std::time::Instant::now();
        let mut cli_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let _ = cli_tcp.read(&mut conn_resp).await.unwrap();

        let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
        b.set_verify(SslVerifyMode::PEER);
        let mut s = X509StoreBuilder::new().unwrap();
        s.add_cert(gw_ca_cert).unwrap();
        b.set_verify_cert_store(s.build()).unwrap();
        let _ = b.set_alpn_protos(b"\x08http/1.1");
        let ssl = b.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, cli_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        cli_tls
            .write_all(b"GET /hedged HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut resp = Vec::new();
        cli_tls.read_to_end(&mut resp).await.unwrap();
        let elapsed = t0.elapsed();
        let text = String::from_utf8_lossy(&resp);
        assert!(
            text.contains("200 OK") && text.contains("hedged-backup-ok"),
            "expected hedged backup to serve response, got: {text}"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(2900),
            "expected 1.5s hedged backup handshake to beat 4.0s primary timeout, took {elapsed:?}"
        );
        assert_eq!(doh.cached_sticky_ip_sync(), Some(ip_backup));

        server.stop();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn test_start_gateway_from_inside_tokio_worker_does_not_panic() {
        let _serial = global_test_lock().lock().await;
        let (cert_pem, key_pem) = ca::generate_root_ca_pem().unwrap();
        let port = start_gateway(&cert_pem, &key_pem, 0, false)
            .expect("start_gateway inside async Tokio worker must not panic on nested block_on");
        assert!(port > 0);
        let leaf_pem = mint_active_gateway_leaf_pem("linux.do")
            .expect("active gateway must mint cached leaf PEM for linux.do");
        assert!(leaf_pem.contains("BEGIN CERTIFICATE"));
        set_gateway_route_mode(proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None });
        let leaf_der = ca::CaAuthority::from_pem(&cert_pem, &key_pem)
            .unwrap()
            .leaf_for_host("linux.do")
            .unwrap()
            .cert
            .to_der()
            .unwrap();
        // Verify active gateway's own leaf cert passes `verify_leaf_der` under `SystemTlsBridge` too
        let active_leaf_der = boring2::x509::X509::from_pem(leaf_pem.as_bytes())
            .unwrap()
            .to_der()
            .unwrap();
        let _ = leaf_der;
        assert!(verify_leaf_der(&active_leaf_der, "linux.do"));
        stop_gateway();
    }

    #[tokio::test]
    async fn test_system_tls_bridge_mitms_forum_and_tunnels_turnstile() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        // 1. Upstream mock origin TLS server for `linux.do` + raw tunnel target for `challenges.cloudflare.com`
        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();
        let mut up_acc_builder =
            SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        up_acc_builder.set_certificate(&up_leaf.cert).unwrap();
        up_acc_builder.set_private_key(&up_leaf.key).unwrap();
        up_acc_builder.set_alpn_select_callback(|_, protos| {
            let mut p = 0usize;
            while p < protos.len() {
                let l = protos[p] as usize;
                p += 1;
                if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                    return Ok(&protos[p..p + l]);
                }
                p += l;
            }
            Err(boring2::ssl::AlpnError::NOACK)
        });
        let up_acceptor = Arc::new(up_acc_builder.build());

        let origin_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_addr = origin_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = origin_listener.accept().await {
                let acc = Arc::clone(&up_acceptor);
                tokio::spawn(async move {
                    let ssl = Ssl::new(acc.context()).unwrap();
                    let mut tls = SslStream::new(ssl, tcp).unwrap();
                    if Pin::new(&mut tls).accept().await.is_ok() {
                        let svc = hyper::service::service_fn(
                            |_req: hyper::Request<hyper::body::Incoming>| async move {
                                Ok::<_, std::convert::Infallible>(hyper::Response::new(
                                    http_body_util::Full::new(bytes::Bytes::from_static(
                                        b"{\"bridge\":\"system-tls-h2-ok\"}",
                                    )),
                                ))
                            },
                        );
                        let _ = hyper::server::conn::http2::Builder::new(
                            hyper_util::rt::TokioExecutor::new(),
                        )
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                        .await;
                    }
                });
            }
        });

        let turnstile_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let turnstile_addr = turnstile_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut s, _)) = turnstile_listener.accept().await {
                let mut buf = [0u8; 32];
                let n = s.read(&mut buf).await.unwrap_or(0);
                if &buf[..n] == b"TURNSTILE_RAW" {
                    let _ = s.write_all(b"TURNSTILE_PASSTHROUGH_OK").await;
                }
            }
        });

        // 2. Mock upstream HTTP CONNECT proxy routing `linux.do:443` -> `origin_addr` and `challenges.cloudflare.com:443` -> `turnstile_addr`
        let up_proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_proxy_addr = up_proxy_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = up_proxy_listener.accept().await {
                tokio::spawn(async move {
                    let mut reader = tokio::io::BufReader::new(stream);
                    let mut req_line = String::new();
                    let _ = tokio::io::AsyncBufReadExt::read_line(&mut reader, &mut req_line).await;
                    loop {
                        let mut hdr = String::new();
                        let n = tokio::io::AsyncBufReadExt::read_line(&mut reader, &mut hdr)
                            .await
                            .unwrap_or(0);
                        if n == 0 || hdr == "\r\n" || hdr == "\n" {
                            break;
                        }
                    }
                    let mut cli = reader.into_inner();
                    let dst = if req_line.contains("challenges.cloudflare.com:443") {
                        turnstile_addr
                    } else {
                        origin_addr
                    };
                    let mut remote = tokio::net::TcpStream::connect(dst).await.unwrap();
                    let _ = cli
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await;
                    let _ = tokio::io::copy_bidirectional(&mut cli, &mut remote).await;
                });
            }
        });

        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: origin_addr,
                ech_config_list: Vec::new(),
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let mut server = GatewayServer::start(gw_ca, Arc::clone(&doh), upstream)
            .await
            .unwrap();
        server.set_route_mode(proxy::GatewayRouteMode::SystemTlsBridge {
            http_proxy: Some(up_proxy_addr),
        });
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        // A. `linux.do:443` is locally terminated and bridged upstream via BoringSSL H2
        let mut cli_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let n = cli_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n])
            .unwrap()
            .contains("200 Connection Established"));

        let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
        b.set_verify(SslVerifyMode::PEER);
        let mut s = X509StoreBuilder::new().unwrap();
        s.add_cert(gw_ca_cert).unwrap();
        b.set_verify_cert_store(s.build()).unwrap();
        let _ = b.set_alpn_protos(b"\x08http/1.1");
        let ssl = b.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, cli_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();
        cli_tls
            .write_all(b"GET /u/jedilus.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut resp = Vec::new();
        cli_tls.read_to_end(&mut resp).await.unwrap();
        let text = String::from_utf8_lossy(&resp);
        assert!(
            text.contains("200 OK") && text.contains("system-tls-h2-ok"),
            "expected SystemTlsBridge BoringSSL H2 response, got: {text}"
        );

        // B. `challenges.cloudflare.com:443` is NEVER MITM'd (transparent raw TCP tunnel)
        let mut cf_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cf_tcp
            .write_all(
                b"CONNECT challenges.cloudflare.com:443 HTTP/1.1\r\nHost: challenges.cloudflare.com:443\r\n\r\n",
            )
            .await
            .unwrap();
        let mut cf_conn = [0u8; 64];
        let cn = cf_tcp.read(&mut cf_conn).await.unwrap();
        assert!(std::str::from_utf8(&cf_conn[..cn])
            .unwrap()
            .contains("200 Connection Established"));
        cf_tcp.write_all(b"TURNSTILE_RAW").await.unwrap();
        let mut cf_out = [0u8; 64];
        let rn = cf_tcp.read(&mut cf_out).await.unwrap();
        assert_eq!(&cf_out[..rn], b"TURNSTILE_PASSTHROUGH_OK");

        server.stop();
    }

    #[tokio::test]
    async fn test_live_route_switch_on_persistent_local_h2_connection() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("/g0AOgAAIAAguy8p4+MFfgQZ1S/F9EEYd2+NthzqT992B5uTYGxaYkgACAABAAEAAQADAAdlY2guY29tAAA=")
            .unwrap();
        let ech_key = base64::engine::general_purpose::STANDARD
            .decode("nx3rjPVWNbMfaatuM+8AnorXKBktqxI3lEvHfD+pH4I=")
            .unwrap();
        let ech_list = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();

        let (up_ca_pem, up_ca_key) = ca::generate_root_ca_pem().unwrap();
        let up_ca = CaAuthority::from_pem(&up_ca_pem, &up_ca_key).unwrap();
        let up_leaf = up_ca.leaf_for_host("linux.do").unwrap();

        let make_acceptor = |with_ech: bool| {
            let mut b = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
            b.set_certificate(&up_leaf.cert).unwrap();
            b.set_private_key(&up_leaf.key).unwrap();
            b.set_alpn_select_callback(|_, protos| {
                let mut p = 0usize;
                while p < protos.len() {
                    let l = protos[p] as usize;
                    p += 1;
                    if p + l <= protos.len() && &protos[p..p + l] == b"h2" {
                        return Ok(&protos[p..p + l]);
                    }
                    p += l;
                }
                Err(boring2::ssl::AlpnError::NOACK)
            });
            let acc = Arc::new(b.build());
            if with_ech {
                unsafe {
                    boring_sys2::init();
                    let hpke_key = boring_sys2::EVP_HPKE_KEY_new();
                    assert_eq!(
                        boring_sys2::EVP_HPKE_KEY_init(
                            hpke_key,
                            boring_sys2::EVP_hpke_x25519_hkdf_sha256(),
                            ech_key.as_ptr(),
                            ech_key.len(),
                        ),
                        1
                    );
                    let ech_keys = boring_sys2::SSL_ECH_KEYS_new();
                    assert_eq!(
                        boring_sys2::SSL_ECH_KEYS_add(
                            ech_keys,
                            1,
                            ech_cfg.as_ptr(),
                            ech_cfg.len(),
                            hpke_key,
                        ),
                        1
                    );
                    assert_eq!(
                        boring_sys2::SSL_CTX_set1_ech_keys(
                            acc.context().as_ptr() as *mut _,
                            ech_keys,
                        ),
                        1
                    );
                    boring_sys2::SSL_ECH_KEYS_free(ech_keys);
                    boring_sys2::EVP_HPKE_KEY_free(hpke_key);
                }
            }
            acc
        };

        // Origin A: SystemTlsBridge upstream (behind mock HTTP CONNECT proxy)
        let sys_acc = make_acceptor(false);
        let sys_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let sys_origin_addr = sys_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = sys_listener.accept().await {
                let acc = Arc::clone(&sys_acc);
                tokio::spawn(async move {
                    let ssl = Ssl::new(acc.context()).unwrap();
                    let mut tls = SslStream::new(ssl, tcp).unwrap();
                    if Pin::new(&mut tls).accept().await.is_ok() {
                        let svc = hyper::service::service_fn(
                            |_req: hyper::Request<hyper::body::Incoming>| async move {
                                Ok::<_, std::convert::Infallible>(hyper::Response::new(
                                    http_body_util::Full::new(bytes::Bytes::from_static(
                                        b"route=system-bridge",
                                    )),
                                ))
                            },
                        );
                        let _ = hyper::server::conn::http2::Builder::new(
                            hyper_util::rt::TokioExecutor::new(),
                        )
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                        .await;
                    }
                });
            }
        });

        let up_proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_proxy_addr = up_proxy_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = up_proxy_listener.accept().await {
                tokio::spawn(async move {
                    let mut reader = tokio::io::BufReader::new(stream);
                    loop {
                        let mut hdr = String::new();
                        let n = tokio::io::AsyncBufReadExt::read_line(&mut reader, &mut hdr)
                            .await
                            .unwrap_or(0);
                        if n == 0 || hdr == "\r\n" || hdr == "\n" {
                            break;
                        }
                    }
                    let mut cli = reader.into_inner();
                    let mut remote = tokio::net::TcpStream::connect(sys_origin_addr).await.unwrap();
                    let _ = cli
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await;
                    let _ = tokio::io::copy_bidirectional(&mut cli, &mut remote).await;
                });
            }
        });

        // Origin B: EchDirect upstream
        let ech_acc = make_acceptor(true);
        let ech_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ech_origin_addr = ech_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = ech_listener.accept().await {
                let acc = Arc::clone(&ech_acc);
                tokio::spawn(async move {
                    let ssl = Ssl::new(acc.context()).unwrap();
                    let mut tls = SslStream::new(ssl, tcp).unwrap();
                    if Pin::new(&mut tls).accept().await.is_ok() {
                        let svc = hyper::service::service_fn(
                            |_req: hyper::Request<hyper::body::Incoming>| async move {
                                Ok::<_, std::convert::Infallible>(hyper::Response::new(
                                    http_body_util::Full::new(bytes::Bytes::from_static(
                                        b"route=ech-direct",
                                    )),
                                ))
                            },
                        );
                        let _ = hyper::server::conn::http2::Builder::new(
                            hyper_util::rt::TokioExecutor::new(),
                        )
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), svc)
                        .await;
                    }
                });
            }
        });

        let doh = DohResolver::new().unwrap();
        let up_ca_x509 = boring2::x509::X509::from_pem(up_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_with_test_override(
            Arc::clone(&doh),
            tls_upstream::TestTargetOverride {
                addr: ech_origin_addr,
                ech_config_list: ech_list,
                ca_cert: up_ca_x509,
            },
        )
        .unwrap();

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let mut server = GatewayServer::start(gw_ca, Arc::clone(&doh), Arc::clone(&upstream))
            .await
            .unwrap();
        server.set_route_mode(proxy::GatewayRouteMode::SystemTlsBridge {
            http_proxy: Some(up_proxy_addr),
        });
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        // Establish ONE persistent local HTTP/2 client session (matching WebKit2GTK libsoup3 behavior)
        let mut cli_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let n = cli_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n])
            .unwrap()
            .contains("200 Connection Established"));

        let mut b = SslConnector::builder(SslMethod::tls_client()).unwrap();
        b.set_verify(SslVerifyMode::PEER);
        let mut s = X509StoreBuilder::new().unwrap();
        s.add_cert(gw_ca_cert).unwrap();
        b.set_verify_cert_store(s.build()).unwrap();
        let _ = b.set_alpn_protos(b"\x02h2");
        let ssl = b.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, cli_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();
        assert_eq!(cli_tls.ssl().selected_alpn_protocol(), Some(b"h2".as_slice()));

        let (mut h2_sender, h2_driver) = hyper::client::conn::http2::Builder::new(
            hyper_util::rt::TokioExecutor::new(),
        )
        .handshake::<_, http_body_util::Empty<bytes::Bytes>>(hyper_util::rt::TokioIo::new(cli_tls))
        .await
        .unwrap();
        tokio::spawn(async move {
            let _ = h2_driver.await;
        });

        let send_one = |sender: &mut hyper::client::conn::http2::SendRequest<
            http_body_util::Empty<bytes::Bytes>,
        >,
                        path: &'static str| {
            let mut s_clone = sender.clone();
            async move {
                s_clone.ready().await.unwrap();
                let req = http::Request::builder()
                    .method("GET")
                    .uri(format!("https://linux.do{path}"))
                    .body(http_body_util::Empty::new())
                    .unwrap();
                let resp = s_clone.send_request(req).await.unwrap();
                assert_eq!(resp.status(), http::StatusCode::OK);
                let body = http_body_util::BodyExt::collect(resp.into_body())
                    .await
                    .unwrap()
                    .to_bytes();
                String::from_utf8_lossy(&body).to_string()
            }
        };

        // Stream 1: SystemTlsBridge
        assert_eq!(send_one(&mut h2_sender, "/s1").await, "route=system-bridge");

        // Live toggle OFF VPN -> EchDirect on the SAME local HTTP/2 connection!
        server.set_route_mode(proxy::GatewayRouteMode::EchDirect);
        upstream.clear_h2_pool();
        assert_eq!(send_one(&mut h2_sender, "/s2").await, "route=ech-direct");

        // Live toggle ON VPN -> SystemTlsBridge on the SAME local HTTP/2 connection!
        server.set_route_mode(proxy::GatewayRouteMode::SystemTlsBridge {
            http_proxy: Some(up_proxy_addr),
        });
        upstream.clear_h2_pool();
        assert_eq!(send_one(&mut h2_sender, "/s3").await, "route=system-bridge");

        server.stop();
    }

    #[test]
    fn test_upstream_proxy_and_pac_parsers_handle_socks5_hostnames_and_bypass() {
        use proxy::{
            host_matches_bypass, parse_pac_proxy_list, parse_proxy_bypass_list,
            parse_upstream_proxy, PacCandidate, UpstreamProxy, UpstreamProxyScheme,
        };

        // Hostname HTTP proxy
        let corp = parse_upstream_proxy("proxy.corp.local:8080").unwrap();
        assert_eq!(corp, UpstreamProxy::http("proxy.corp.local", 8080));

        // Windows Registry SOCKS5 format
        let win_socks = parse_upstream_proxy("socks=127.0.0.1:1080").unwrap();
        assert_eq!(win_socks, UpstreamProxy::socks5("127.0.0.1", 1080));

        let win_socks_host = parse_upstream_proxy("socks=socks.corp.internal:1080").unwrap();
        assert_eq!(
            win_socks_host,
            UpstreamProxy::socks5("socks.corp.internal", 1080)
        );

        // Windows per-protocol preference: https > socks > http (including explicit scheme URLs)
        let win_multi =
            parse_upstream_proxy("http=127.0.0.1:7890;socks=127.0.0.1:1080").unwrap();
        assert_eq!(win_multi, UpstreamProxy::socks5("127.0.0.1", 1080));
        let win_https_wins =
            parse_upstream_proxy("http=127.0.0.1:7890;https=proxy.lan:7891;socks=127.0.0.1:1080")
                .unwrap();
        assert_eq!(win_https_wins, UpstreamProxy::http("proxy.lan", 7891));
        let win_scheme_urls =
            parse_upstream_proxy("http=http://127.0.0.1:7890;https=http://proxy.lan:7891").unwrap();
        assert_eq!(win_scheme_urls, UpstreamProxy::http("proxy.lan", 7891));
        let win_socks_scheme_url =
            parse_upstream_proxy("socks=socks5://127.0.0.1:1080").unwrap();
        assert_eq!(win_socks_scheme_url, UpstreamProxy::socks5("127.0.0.1", 1080));

        // Explicit socks5h:// with credentials containing `=` (redacted on Display)
        let auth_socks =
            parse_upstream_proxy("socks5h://alice:s3cr=3t@proxy.example:1080/").unwrap();
        assert_eq!(auth_socks.scheme, UpstreamProxyScheme::Socks5);
        assert_eq!(auth_socks.host, "proxy.example");
        assert_eq!(auth_socks.port, 1080);
        assert_eq!(auth_socks.username.as_deref(), Some("alice"));
        assert_eq!(auth_socks.password.as_deref(), Some("s3cr=3t"));
        assert_eq!(auth_socks.display_redacted(), "socks5://proxy.example:1080");

        // PAC multi-entry parsing (semicolon, WinHTTP space-delimited, and mixed `k=v` failover)
        let pac = parse_pac_proxy_list(
            "PROXY proxy.corp.local:8080; SOCKS5 127.0.0.1:1080; DIRECT",
        );
        assert_eq!(
            pac,
            vec![
                PacCandidate::Proxy(UpstreamProxy::http("proxy.corp.local", 8080)),
                PacCandidate::Proxy(UpstreamProxy::socks5("127.0.0.1", 1080)),
                PacCandidate::Direct,
            ]
        );
        assert_eq!(
            parse_pac_proxy_list("127.0.0.1:7890 127.0.0.1:7891"),
            vec![
                PacCandidate::Proxy(UpstreamProxy::http("127.0.0.1", 7890)),
                PacCandidate::Proxy(UpstreamProxy::http("127.0.0.1", 7891)),
            ]
        );
        assert_eq!(
            parse_pac_proxy_list("127.0.0.1:7890;socks=127.0.0.1:1080"),
            vec![
                PacCandidate::Proxy(UpstreamProxy::http("127.0.0.1", 7890)),
                PacCandidate::Proxy(UpstreamProxy::socks5("127.0.0.1", 1080)),
            ]
        );
        assert_eq!(
            parse_pac_proxy_list("http=127.0.0.1:7890;https=127.0.0.1:7891"),
            vec![
                PacCandidate::Proxy(UpstreamProxy::http("127.0.0.1", 7891)),
                PacCandidate::Proxy(UpstreamProxy::http("127.0.0.1", 7890)),
            ]
        );
        assert_eq!(parse_pac_proxy_list("DIRECT"), vec![PacCandidate::Direct]);

        // Bypass matching
        let bypass = parse_proxy_bypass_list("localhost;127.*;*.corp.local;<local>");
        assert!(host_matches_bypass("localhost", 443, &bypass));
        assert!(host_matches_bypass("127.0.0.1", 443, &bypass));
        assert!(host_matches_bypass("git.corp.local", 443, &bypass));
        assert!(host_matches_bypass("intranet", 443, &bypass));
        assert!(!host_matches_bypass("linux.do", 443, &bypass));
    }

    #[tokio::test]
    async fn test_system_passthrough_spec_tunnels_socks5_hostname_and_fails_closed() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        // 1. Mock SOCKS5 server (no-auth + ATYP=0x03 domain CONNECT)
        let socks_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let socks_addr = socks_listener.local_addr().unwrap();
        let captured_target = Arc::new(Mutex::new(String::new()));
        let cap_clone = Arc::clone(&captured_target);
        tokio::spawn(async move {
            let (mut sock, _) = socks_listener.accept().await.unwrap();
            let mut greet = [0u8; 3];
            sock.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [0x05, 0x01, 0x00]);
            sock.write_all(&[0x05, 0x00]).await.unwrap();

            let mut hdr = [0u8; 4];
            sock.read_exact(&mut hdr).await.unwrap();
            assert_eq!(hdr[0], 0x05);
            assert_eq!(hdr[1], 0x01); // CONNECT
            assert_eq!(hdr[3], 0x03); // DOMAINNAME (remote DNS!)
            let mut dlen = [0u8; 1];
            sock.read_exact(&mut dlen).await.unwrap();
            let mut domain = vec![0u8; dlen[0] as usize];
            sock.read_exact(&mut domain).await.unwrap();
            let mut port_b = [0u8; 2];
            sock.read_exact(&mut port_b).await.unwrap();
            let port = u16::from_be_bytes(port_b);
            *cap_clone.lock() = format!("{}:{}", String::from_utf8_lossy(&domain), port);

            // Reply success (IPv4 127.0.0.1:0)
            sock.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0])
                .await
                .unwrap();

            let mut payload = [0u8; 64];
            let pn = sock.read(&mut payload).await.unwrap();
            let mut reply = b"SOCKS5_OK:".to_vec();
            reply.extend_from_slice(&payload[..pn]);
            sock.write_all(&reply).await.unwrap();
        });

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let doh = DohResolver::new().unwrap();
        let upstream = UpstreamPool::new(Arc::clone(&doh)).unwrap();
        let mut server = GatewayServer::start(gw_ca, doh, upstream).await.unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        // Route via SOCKS5 using hostname "localhost" to exercise both hostname resolution and SOCKS5!
        server.set_route_mode(proxy::GatewayRouteMode::SystemPassThroughSpec {
            spec: proxy::SystemProxySpec::Proxy {
                proxy: proxy::UpstreamProxy::socks5("localhost", socks_addr.port()),
                bypass: Vec::new(),
            },
        });

        let mut cli = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli.write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut hdr = [0u8; 64];
        let hn = cli.read(&mut hdr).await.unwrap();
        assert!(std::str::from_utf8(&hdr[..hn])
            .unwrap()
            .contains("200 Connection Established"));
        cli.write_all(b"PING_SOCKS5").await.unwrap();
        let mut echoed = [0u8; 64];
        let en = cli.read(&mut echoed).await.unwrap();
        assert_eq!(&echoed[..en], b"SOCKS5_OK:PING_SOCKS5");
        assert_eq!(*captured_target.lock(), "linux.do:443");

        // 2. Fail-closed verification: when an explicit upstream proxy is unreachable (or Unresolvable),
        // gateway MUST return 502 instead of silently leaking a direct TCP connection!
        let echo_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_port = echo_listener.local_addr().unwrap().port();
        let direct_hit = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let hit_clone = Arc::clone(&direct_hit);
        tokio::spawn(async move {
            if let Ok((_s, _)) = echo_listener.accept().await {
                hit_clone.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        });

        // Closed port proxy
        let closed_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_port = closed_listener.local_addr().unwrap().port();
        drop(closed_listener);

        server.set_route_mode(proxy::GatewayRouteMode::SystemPassThroughSpec {
            spec: proxy::SystemProxySpec::Proxy {
                proxy: proxy::UpstreamProxy::socks5("127.0.0.1", closed_port),
                bypass: Vec::new(),
            },
        });

        let mut cli2 = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli2.write_all(
            format!("CONNECT 127.0.0.1:{echo_port} HTTP/1.1\r\nHost: 127.0.0.1:{echo_port}\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
        let mut resp2 = [0u8; 128];
        let n2 = cli2.read(&mut resp2).await.unwrap();
        assert!(
            std::str::from_utf8(&resp2[..n2])
                .unwrap()
                .contains("502 Bad Gateway"),
            "expected 502 Bad Gateway when configured proxy is unreachable, got: {}",
            String::from_utf8_lossy(&resp2[..n2])
        );
        assert!(
            !direct_hit.load(std::sync::atomic::Ordering::SeqCst),
            "gateway MUST NOT bypass unreachable configured proxy to direct TCP!"
        );

        server.stop();
    }

    #[tokio::test]
    async fn test_parse_jni_route_mode_and_status_payload() {
        let _serial = global_test_lock().lock().await;
        assert_eq!(
            parse_jni_route_mode(0, "", 0).unwrap(),
            proxy::GatewayRouteMode::EchDirect
        );
        assert_eq!(
            parse_jni_route_mode(1, "", 0).unwrap(),
            proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None }
        );
        assert_eq!(
            parse_jni_route_mode(1, "127.0.0.1", 7890).unwrap(),
            proxy::GatewayRouteMode::SystemTlsBridge {
                http_proxy: Some("127.0.0.1:7890".parse().unwrap())
            }
        );
        assert_eq!(
            parse_jni_route_mode(1, "localhost", 10809).unwrap(),
            proxy::GatewayRouteMode::SystemTlsBridge {
                http_proxy: Some("127.0.0.1:10809".parse().unwrap())
            }
        );
        assert_eq!(
            parse_jni_route_mode(1, "[::1]", 7890).unwrap(),
            proxy::GatewayRouteMode::SystemTlsBridge {
                http_proxy: Some("[::1]:7890".parse().unwrap())
            }
        );
        assert!(parse_jni_route_mode(1, "127.0.0.1", 0).is_err());
        assert!(parse_jni_route_mode(1, "proxy.example.com", 8080).is_err());
        assert!(parse_jni_route_mode(99, "", 0).is_err());

        stop_gateway();
        assert!(
            !set_gateway_route_mode(proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None }),
            "set_gateway_route_mode must return false when no gateway is running"
        );

        let (cert_pem, key_pem) = ca::generate_root_ca_pem().unwrap();
        let port = start_gateway_with_mode(
            &cert_pem,
            &key_pem,
            0,
            false,
            proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None },
        )
        .unwrap();
        assert!(port > 0);
        let status_bridge = get_status_json();
        assert!(
            status_bridge.contains("\"routeMode\":\"system_tls_bridge\""),
            "expected system_tls_bridge in status JSON, got: {status_bridge}"
        );
        assert_eq!(
            current_gateway_route_mode(),
            Some(proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None })
        );
        assert!(set_gateway_route_mode(proxy::GatewayRouteMode::EchDirect));
        let status_ech = get_status_json();
        assert!(
            status_ech.contains("\"routeMode\":\"ech_direct\""),
            "expected ech_direct in status JSON, got: {status_ech}"
        );
        stop_gateway();
    }

    #[tokio::test]
    async fn test_doh_rotation_prefers_distinct_prefix16_and_remembers_multiple_degraded_ips() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        let ip_a1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip_a2 = Ipv4Addr::new(104, 18, 11, 118);
        let ip_b1 = Ipv4Addr::new(172, 66, 166, 61);
        let ip_c1 = Ipv4Addr::new(104, 20, 16, 234);

        let doh = DohResolver::new().unwrap();
        doh.seed_ech_cache_for_test(vec![0x00, 0x06, 0xfe, 0x0d, 0x00, 0x02, 0x01, 0x02], vec![ip_a1, ip_a2, ip_b1, ip_c1])
            .await;

        // Rotating off 104.18.10.118 MUST skip same-/16 sibling 104.18.11.118 and jump to 172.66.166.61.
        let next1 = doh.rotate_sticky_ip(ip_a1).await;
        assert_eq!(next1, Some(ip_b1), "rotation must prefer distinct /16 prefix over same-/16 sibling");

        // Rotating again off 172.66.166.61 must remember ip_a1 is STILL degraded and jump to 104.20.16.234.
        let next2 = doh.rotate_sticky_ip(ip_b1).await;
        assert_eq!(next2, Some(ip_c1), "rotation must not bounce back to previously degraded ip_a1");

        // Hedged backup peek for ip_a1 should also prefer a non-degraded distinct-/16 candidate.
        assert_eq!(doh.peek_alternate_sticky_ip(ip_a1).await, Some(ip_c1));

        // Diversity ordering leads with healthy distinct-/16 IPs and pushes all degraded IPs to tail.
        let mut degraded = std::collections::HashMap::new();
        degraded.insert(ip_a1, std::time::Instant::now());
        degraded.insert(ip_b1, std::time::Instant::now());
        let ordered = doh::order_candidates_by_diversity(&[ip_a1, ip_a2, ip_b1, ip_c1], &degraded);
        assert_eq!(&ordered[..2], &[ip_a2, ip_c1]);
        assert!(ordered[2..].contains(&ip_a1) && ordered[2..].contains(&ip_b1));
    }

    #[tokio::test]
    async fn test_establish_tls_ech_rotates_away_on_final_attempt_rst_instead_of_pinning_bad_ip() {
        let _serial = global_test_lock().lock().await;
        net_bind::update_network(0, false);

        // Two TCP listeners that accept and immediately close/reset the connection (simulating TLS RST).
        let rst1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let rst1_addr = rst1.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = rst1.accept().await {
                drop(stream);
            }
        });
        let rst2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let rst2_addr = rst2.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = rst2.accept().await {
                drop(stream);
            }
        });

        let ip1 = Ipv4Addr::new(104, 18, 10, 118);
        let ip2 = Ipv4Addr::new(172, 66, 166, 61);
        let ip3 = Ipv4Addr::new(104, 20, 16, 234);

        let doh = DohResolver::new().unwrap();
        let ech_cfg = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();
        doh.seed_ech_cache_for_test(ech_cfg, vec![ip1, ip2, ip3]).await;

        let mut ip_map = std::collections::HashMap::new();
        ip_map.insert(ip1, rst1_addr);
        ip_map.insert(ip2, rst2_addr);

        let (gw_ca_pem, gw_ca_key) = ca::generate_root_ca_pem().unwrap();
        let gw_ca = CaAuthority::from_pem(&gw_ca_pem, &gw_ca_key).unwrap();
        let gw_ca_cert = boring2::x509::X509::from_pem(gw_ca_pem.as_bytes()).unwrap();
        let upstream = UpstreamPool::new_for_doh_rotation_test(
            Arc::clone(&doh),
            &gw_ca_cert,
            ip_map,
            std::time::Duration::from_millis(500),
        )
        .unwrap();

        let mut server = GatewayServer::start(Arc::clone(&gw_ca), Arc::clone(&doh), upstream)
            .await
            .unwrap();
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);

        let mut client_tcp = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        client_tcp
            .write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut conn_resp = [0u8; 64];
        let n = client_tcp.read(&mut conn_resp).await.unwrap();
        assert!(std::str::from_utf8(&conn_resp[..n]).unwrap().contains("200 Connection Established"));

        let mut cli_builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        cli_builder.set_verify(SslVerifyMode::PEER);
        let mut cli_store = X509StoreBuilder::new().unwrap();
        cli_store.add_cert(gw_ca_cert).unwrap();
        cli_builder.set_verify_cert_store(cli_store.build()).unwrap();
        let _ = cli_builder.set_alpn_protos(b"\x08http/1.1");
        let ssl = cli_builder.build().configure().unwrap().into_ssl("linux.do").unwrap();
        let mut cli_tls = SslStream::new(ssl, client_tcp).unwrap();
        Pin::new(&mut cli_tls).connect().await.unwrap();

        cli_tls
            .write_all(b"GET /latest.json HTTP/1.1\r\nHost: linux.do\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        cli_tls.read_to_end(&mut buf).await.unwrap();
        let resp_text = String::from_utf8_lossy(&buf);
        assert!(
            resp_text.contains("502 Bad Gateway") && resp_text.contains("upstream boringssl connect linux.do:"),
            "expected local 502 boringssl error body, got: {resp_text}"
        );
        // Critical regression check: BOTH attempt 0 (ip1) and attempt 1 (ip2) failed; sticky_ip MUST
        // have rotated away from ip2 onto ip3 instead of staying pinned to failing ip2 forever.
        assert_eq!(
            doh.cached_sticky_ip_sync(),
            Some(ip3),
            "final-attempt TLS RST must rotate sticky_ip off ip2 onto ip3"
        );

        server.stop();
    }

    #[tokio::test]
    async fn test_gateway_restart_and_stop_reset_ech_handshake_count() {
        let _serial = global_test_lock().lock().await;
        stop_gateway();
        assert_eq!(tls_upstream::ech_handshake_count(), 0);
        assert!(!tls_upstream::last_ech_accepted());

        let (cert_pem, key_pem) = ca::generate_root_ca_pem().unwrap();
        let port = start_gateway_with_mode(
            &cert_pem,
            &key_pem,
            0,
            false,
            proxy::GatewayRouteMode::SystemTlsBridge { http_proxy: None },
        )
        .unwrap();
        assert!(port > 0);
        let status = get_status_json();
        assert!(
            status.contains("\"echHandshakeCount\":0"),
            "fresh gateway must start with echHandshakeCount=0, got: {status}"
        );
        stop_gateway();
        assert_eq!(tls_upstream::ech_handshake_count(), 0);
        assert!(!tls_upstream::last_ech_accepted());
    }
}
