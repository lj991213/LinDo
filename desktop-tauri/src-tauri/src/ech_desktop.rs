use crate::legacy;
use lindo_ech::proxy::{
    parse_proxy_bypass_list, parse_upstream_proxy, redact_proxy_string, GatewayRouteMode,
    SystemProxySpec, UpstreamProxy,
};
#[cfg(not(target_os = "macos"))]
use lindo_ech::proxy::UpstreamProxyScheme;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::ffi::{c_char, CStr};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EchRoutingMode {
    SmartAuto,
    SystemDefault,
}

impl EchRoutingMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            EchRoutingMode::SmartAuto => "smart_auto",
            EchRoutingMode::SystemDefault => "system_default",
        }
    }

    pub fn from_pref(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "system_default" => EchRoutingMode::SystemDefault,
            "smart_auto" | "smart_bypass" | "ech_priority" | "direct_only" => EchRoutingMode::SmartAuto,
            _ => EchRoutingMode::SmartAuto,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EchDesktopSnapshot {
    pub supported: bool,
    pub active: bool,
    pub mode: String,
    pub listen_port: u16,
    pub sticky_ip: String,
    pub proxy_or_vpn_active: bool,
    pub tun_active: bool,
    pub upstream_fake_ip: bool,
    pub http_proxy: String,
    pub route_iface: String,
    pub vpn_yielded: bool,
    pub ech_handshake_count: u64,
    pub last_ech_accepted: bool,
    pub status_subtitle: String,
    pub diag_line: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NetEnv {
    pub local_ip: String,
    pub sys_proxy: bool,
    pub http_proxy: Option<SocketAddr>,
    pub upstream_proxy: Option<UpstreamProxy>,
    pub pac_url: Option<String>,
    pub proxy_bypass: String,
    pub raw_proxy_server: String,
    pub tun_active: bool,
    pub route_iface: String,
    pub ipv4_unavailable: bool,
    pub upstream_fake_ip: bool,
    dns_configuration: String,
    network_identity: String,
}

impl NetEnv {
    pub fn signature(&self) -> String {
        let proxy_str = self
            .upstream_proxy
            .as_ref()
            .map(|p| p.display_redacted())
            .or_else(|| self.http_proxy.map(|a| a.to_string()))
            .unwrap_or_default();
        let pac_str = self.pac_url.as_deref().unwrap_or("");
        format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            self.sys_proxy,
            proxy_str,
            pac_str,
            self.proxy_bypass,
            self.raw_proxy_server,
            self.tun_active,
            self.local_ip,
            self.route_iface,
            self.dns_configuration, self.network_identity
        )
    }

    /// Stable routing-change signature used by the background network watcher.
    /// Excludes volatile ARP-table `network_identity` (on Windows `GetIpNetEntry2` ages out every
    /// 5–15 minutes and flips `Some <-> None`, which previously triggered phantom `NET/NetworkChanged`
    /// storms, double `sticky_ip` blacklisting, and `/about` reloads with zero real route change).
    pub fn route_watch_signature(&self) -> String {
        let proxy_str = self
            .upstream_proxy
            .as_ref()
            .map(|p| p.display_redacted())
            .or_else(|| self.http_proxy.map(|a| a.to_string()))
            .unwrap_or_default();
        let pac_str = self.pac_url.as_deref().unwrap_or("");
        format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}",
            self.sys_proxy,
            proxy_str,
            pac_str,
            self.proxy_bypass,
            self.raw_proxy_server,
            self.tun_active,
            self.local_ip,
            self.route_iface,
            self.dns_configuration
        )
    }

    pub fn has_proxy_or_vpn(&self) -> bool {
        self.sys_proxy || self.tun_active
    }

    pub fn display_proxy(&self) -> String {
        if let Some(p) = &self.upstream_proxy {
            p.display_redacted()
        } else if let Some(addr) = self.http_proxy {
            addr.to_string()
        } else if let Some(pac) = &self.pac_url {
            format!("pac:{}", redact_proxy_string(pac))
        } else if self.sys_proxy && !self.raw_proxy_server.is_empty() {
            format!("raw:{}", redact_proxy_string(&self.raw_proxy_server))
        } else {
            String::new()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DnsClassification {
    FakeIp,
    Public,
    Unknown,
}

fn classify_system_dns(addresses: &[IpAddr]) -> DnsClassification {
    if addresses.iter().any(|ip| matches!(ip, IpAddr::V4(ip) if matches!(ip.octets(), [198, 18 | 19, ..]))) {
        return DnsClassification::FakeIp;
    }
    if !addresses.is_empty() && addresses.iter().all(|ip| match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            (1..=223).contains(&a)
                && !matches!((a, b, c),
                    (10 | 127, _, _) | (100, 64..=127, _) | (169, 254, _) |
                    (172, 16..=31, _) | (192, 168, _) | (192, 0, 0 | 2) |
                    (192, 88, 99) | (198, 18 | 19, _) | (198, 51, 100) | (203, 0, 113))
        }
        IpAddr::V6(ip) => {
            let octets = ip.octets();
            (0x20..=0x3f).contains(&octets[0]) && !octets.starts_with(&[0x20, 0x01, 0x0d, 0xb8])
        }
    }) {
        DnsClassification::Public
    } else {
        DnsClassification::Unknown
    }
}

#[derive(Default)]
struct FakeIpProbe {
    signature: String,
    generation: u64,
    detected: bool,
    consecutive_public: u8,
    resolved_at: Option<Instant>,
    in_flight: bool,
    waited_for_startup: bool,
    memory_key: Option<String>,
    provisional: bool,
    confirmed: bool,
}

impl FakeIpProbe {
    fn use_system(&self) -> bool {
        self.detected || self.provisional
    }

    fn record(&mut self, result: DnsClassification) {
        if result != DnsClassification::Unknown {
            self.confirmed = true;
            self.provisional = false;
        }
        match result {
            DnsClassification::FakeIp => {
                self.detected = true;
                self.consecutive_public = 0;
            }
            DnsClassification::Unknown => self.consecutive_public = 0,
            DnsClassification::Public if self.detected => {
                self.consecutive_public += 1;
                if self.consecutive_public >= 2 {
                    self.detected = false;
                    self.consecutive_public = 0;
                }
            }
            DnsClassification::Public => {}
        }
        self.resolved_at = Some(Instant::now());
    }

    fn reset(&mut self, signature: String) {
        *self = Self { signature, generation: self.generation.wrapping_add(1), ..Self::default() };
    }
}

const DNS_PROBE_TTL: Duration = Duration::from_secs(15);
const DNS_STARTUP_WAIT: Duration = Duration::from_millis(250);
static SYSTEM_DNS_PROBE: OnceLock<(Mutex<FakeIpProbe>, Condvar)> = OnceLock::new();

fn history() -> &'static Mutex<crate::network_memory::History> {
    static HISTORY: OnceLock<Mutex<crate::network_memory::History>> = OnceLock::new();
    HISTORY.get_or_init(|| Mutex::new(crate::network_memory::History::load(
        legacy::lindo_home_dir().join("routing-history-v1.json"), crate::network_memory::now())))
}

pub fn clear_network_memory() -> Result<(), String> {
    let (state, _) = SYSTEM_DNS_PROBE.get_or_init(|| (Mutex::default(), Condvar::new()));
    let mut probe = state.lock().unwrap();
    history().lock().unwrap().clear().map_err(|_| "网络记忆清除失败".to_owned())?;
    probe.memory_key = None;
    probe.provisional = false;
    crate::bridge::notify_system_dns_changed();
    Ok(())
}

pub fn route_ticket() -> Option<(u64, bool)> {
    let probe = SYSTEM_DNS_PROBE.get()?.0.lock().ok()?;
    probe.memory_key.as_ref()?;
    let snapshot = current_snapshot();
    if snapshot.mode != "smart_auto" || snapshot.proxy_or_vpn_active ||
        snapshot.upstream_fake_ip != probe.use_system() { return None; }
    Some((probe.generation, snapshot.active))
}

pub fn record_route_success(ticket: Option<(u64, bool)>) {
    let Some((generation, ech)) = ticket else { return };
    let Some((state, _)) = SYSTEM_DNS_PROBE.get() else { return };
    let probe = state.lock().unwrap();
    if probe.generation == generation && probe.confirmed && probe.detected != ech {
        if let Some(key) = &probe.memory_key {
            history().lock().unwrap().success(key, ech, crate::network_memory::now());
        }
    }
}

fn system_fake_ip(mode: EchRoutingMode, env: &NetEnv, wait_for_initial: bool) -> bool {
    let (state, settled) = SYSTEM_DNS_PROBE.get_or_init(|| (Mutex::default(), Condvar::new()));
    let mut probe = state.lock().unwrap();
    if mode != EchRoutingMode::SmartAuto || env.has_proxy_or_vpn() || env.ipv4_unavailable {
        if !probe.signature.is_empty() {
            probe.reset(String::new());
            settled.notify_all();
        }
        return false;
    }
    let signature = env.signature();
    if probe.signature != signature {
        probe.reset(signature.clone());
        if !env.network_identity.is_empty() && !env.dns_configuration.is_empty() {
            let memory = history().lock().unwrap();
            let key = memory.key(&format!("{}|{}|{}", env.network_identity, env.route_iface, env.dns_configuration));
            probe.provisional = memory.hint(&key, crate::network_memory::now());
            probe.memory_key = Some(key);
        }
    }
    if probe.provisional {
        probe.provisional = probe.memory_key.as_ref().is_some_and(|key|
            history().lock().unwrap().hint(key, crate::network_memory::now()));
    }
    let generation = probe.generation;
    if !probe.in_flight && probe.resolved_at.is_none_or(|at| at.elapsed() >= DNS_PROBE_TTL) {
        probe.in_flight = true;
        let worker = std::thread::Builder::new().name("lindo-system-dns".into()).spawn(move || {
            let addresses = ("linux.do", 443).to_socket_addrs()
                .map(|answers| answers.map(|address| address.ip()).collect::<Vec<_>>())
                .unwrap_or_default();
            let result = classify_system_dns(&addresses);
            let current_signature = detect_net_env().signature();
            let mut probe = state.lock().unwrap();
            if generation != probe.generation { return; }
            probe.in_flight = false;
            if current_signature != signature {
                settled.notify_all();
                return;
            }
            let was_detected = probe.use_system();
            probe.record(result);
            if result != DnsClassification::Unknown && probe.consecutive_public == 0 {
                if let Some(key) = &probe.memory_key {
                    history().lock().unwrap().record(key, probe.detected, crate::network_memory::now());
                }
            }
            settled.notify_all();
            if was_detected != probe.use_system() {
                crate::bridge::notify_system_dns_changed();
            }
        });
        if worker.is_err() {
            probe.in_flight = false;
            probe.record(DnsClassification::Unknown);
        }
    }
    if wait_for_initial && !probe.waited_for_startup && probe.resolved_at.is_none() && probe.in_flight {
        probe.waited_for_startup = true;
        (probe, _) = settled.wait_timeout_while(probe, DNS_STARTUP_WAIT, |probe| {
            probe.generation == generation && probe.in_flight
        }).unwrap();
    }
    probe.generation == generation && probe.use_system()
}

pub fn needs_dns_route_reconcile(mode: EchRoutingMode) -> bool {
    let env = detect_net_env();
    let snapshot = current_snapshot();
    snapshot.mode == mode.as_str() &&
        system_fake_ip(mode, &env, false) != snapshot.upstream_fake_ip
}

pub fn build_system_route_for_env(env: &NetEnv) -> GatewayRouteMode {
    let bypass = parse_proxy_bypass_list(&env.proxy_bypass);
    let static_proxy = env
        .upstream_proxy
        .clone()
        .or_else(|| env.http_proxy.map(UpstreamProxy::from_socket_addr));
    if let Some(pac_url) = env
        .pac_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        // Match WinINET/Chromium precedence: evaluate AutoConfigURL (PAC) first,
        // falling back to manual ProxyServer (with ProxyOverride bypass) if PAC fails.
        return GatewayRouteMode::SystemPassThroughSpec {
            spec: SystemProxySpec::WindowsPac {
                pac_url: pac_url.to_string(),
                fallback_proxy: static_proxy,
                bypass,
            },
        };
    }
    if let Some(proxy) = static_proxy {
        return GatewayRouteMode::SystemPassThroughSpec {
            spec: SystemProxySpec::Proxy { proxy, bypass },
        };
    }
    if env.sys_proxy && !env.raw_proxy_server.trim().is_empty() {
        return GatewayRouteMode::SystemPassThroughSpec {
            spec: SystemProxySpec::Unresolvable(format!(
                "unparseable proxy server: {}",
                redact_proxy_string(&env.raw_proxy_server)
            )),
        };
    }
    GatewayRouteMode::SystemPassThrough { http_proxy: None }
}

#[no_mangle]
pub extern "C" fn lindo_ech_verify_leaf_der(
    der_ptr: *const u8,
    der_len: usize,
    host_utf8: *const c_char,
) -> i32 {
    if der_ptr.is_null() || der_len == 0 || der_len > 65_536 || host_utf8.is_null() {
        return 0;
    }
    let der = unsafe { std::slice::from_raw_parts(der_ptr, der_len) };
    let Ok(host_str) = (unsafe { CStr::from_ptr(host_utf8) }).to_str() else {
        return 0;
    };
    if lindo_ech::proxy::should_mitm_host(host_str) && lindo_ech::verify_leaf_der(der, host_str) {
        1
    } else {
        0
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn lindo_macos_supports_wk_proxy() -> i32;
    fn lindo_macos_set_webkit_proxy(port: u16);
    fn lindo_macos_detect_proxy_json(local_ip_utf8: *const c_char, buf: *mut u8, buf_len: usize);
}

static STOP_SEQ: AtomicU64 = AtomicU64::new(0);
static DESIRED_ECH: AtomicBool = AtomicBool::new(false);
static PROXY_TUNNEL_UNREACHABLE: AtomicBool = AtomicBool::new(false);
static LAST_ENV_SIGNATURE: OnceLock<Mutex<String>> = OnceLock::new();
static LAST_SNAPSHOT: OnceLock<Mutex<EchDesktopSnapshot>> = OnceLock::new();
static CA_MATERIAL_CACHE: OnceLock<Mutex<Option<(String, String)>>> = OnceLock::new();
static RECONCILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn last_env_sig_lock() -> &'static Mutex<String> {
    LAST_ENV_SIGNATURE.get_or_init(|| Mutex::new(String::new()))
}

fn last_snapshot_lock() -> &'static Mutex<EchDesktopSnapshot> {
    LAST_SNAPSHOT.get_or_init(|| Mutex::new(EchDesktopSnapshot::default()))
}

fn ca_cache_lock() -> &'static Mutex<Option<(String, String)>> {
    CA_MATERIAL_CACHE.get_or_init(|| Mutex::new(None))
}

fn reconcile_mutex() -> &'static Mutex<()> {
    RECONCILE_LOCK.get_or_init(|| Mutex::new(()))
}

fn ensure_ca_material() -> Result<(String, String), String> {
    if let Some(pair) = ca_cache_lock().lock().unwrap().clone() {
        return Ok(pair);
    }
    let dir = legacy::lindo_home_dir();
    let cert_path = dir.join("ech_ca_cert.pem");
    let key_path = dir.join("ech_ca_key.pem");
    if cert_path.is_file() && key_path.is_file() {
        if let (Ok(cert), Ok(key)) = (fs::read_to_string(&cert_path), fs::read_to_string(&key_path))
        {
            if cert.contains("BEGIN CERTIFICATE") && key.contains("PRIVATE KEY") {
                let pair = (cert, key);
                *ca_cache_lock().lock().unwrap() = Some(pair.clone());
                return Ok(pair);
            }
        }
    }
    let raw = lindo_ech::generate_ca_json()?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("parse generated CA json: {e}"))?;
    let cert = parsed
        .get("certPem")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "missing certPem".to_string())?
        .to_string();
    let key = parsed
        .get("keyPem")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "missing keyPem".to_string())?
        .to_string();
    let _ = fs::write(&cert_path, &cert);
    let _ = fs::write(&key_path, &key);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    }
    let pair = (cert, key);
    *ca_cache_lock().lock().unwrap() = Some(pair.clone());
    Ok(pair)
}

fn probe_default_route_ipv4() -> String {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
        return String::new();
    };
    if sock.connect("104.18.10.118:443").is_err() {
        return String::new();
    }
    match sock.local_addr() {
        Ok(SocketAddr::V4(addr)) => {
            let ip = *addr.ip();
            if ip.is_unspecified() {
                String::new()
            } else {
                ip.to_string()
            }
        }
        _ => String::new(),
    }
}

pub fn parse_http_proxy_addr(raw: &str) -> Option<SocketAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut selected = trimmed;
    if trimmed.contains('=') {
        let mut https_val = None;
        let mut http_val = None;
        for part in trimmed.split(';') {
            let p = part.trim();
            if let Some(rest) = p.strip_prefix("https=").or_else(|| p.strip_prefix("HTTPS=")) {
                https_val = Some(rest.trim());
            } else if let Some(rest) = p.strip_prefix("http=").or_else(|| p.strip_prefix("HTTP=")) {
                http_val = Some(rest.trim());
            }
        }
        selected = https_val.or(http_val).unwrap_or("");
    }
    let clean = selected
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("")
        .trim();
    if clean.is_empty() {
        return None;
    }
    if let Ok(addr) = clean.parse::<SocketAddr>() {
        return Some(addr);
    }
    if let Some((host, port_str)) = clean.rsplit_once(':') {
        if let Ok(port) = port_str.parse::<u16>() {
            let h = host.trim().trim_start_matches('[').trim_end_matches(']');
            if h.eq_ignore_ascii_case("localhost") {
                return Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port));
            }
            if let Ok(ip) = h.parse::<IpAddr>() {
                return Some(SocketAddr::new(ip, port));
            }
        }
    }
    None
}

fn is_fake_or_tun_ip(ip_str: &str) -> bool {
    let Ok(ip) = ip_str.parse::<Ipv4Addr>() else {
        return false;
    };
    let oct = ip.octets();
    // 198.18.0.0/15 FakeIP/benchmark TUN, 172.19.0.0/16 Clash TUN
    (oct[0] == 198 && (oct[1] == 18 || oct[1] == 19)) || (oct[0] == 172 && oct[1] == 19)
}

#[cfg(target_os = "macos")]
pub fn detect_net_env() -> NetEnv {
    let local_ip = probe_default_route_ipv4();
    let mut env = NetEnv {
        ipv4_unavailable: local_ip.is_empty(),
        local_ip: local_ip.clone(),
        ..Default::default()
    };
    let Ok(ip_c) = std::ffi::CString::new(local_ip.as_str()) else {
        return env;
    };
    let mut buf = [0u8; 1024];
    unsafe {
        lindo_macos_detect_proxy_json(ip_c.as_ptr(), buf.as_mut_ptr(), buf.len());
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    if let Ok(text) = std::str::from_utf8(&buf[..end]) {
        if let Ok(v) = serde_json::from_str::<Value>(text) {
            env.sys_proxy = v.get("sysProxy").and_then(|x| x.as_bool()).unwrap_or(false);
            env.network_identity = v.get("networkIdentity").and_then(Value::as_str).unwrap_or_default().into();
            env.dns_configuration = v.get("dnsConfiguration").and_then(Value::as_str).unwrap_or_default().into();
            let proxy_raw = v.get("httpProxy").and_then(|x| x.as_str()).unwrap_or("");
            env.http_proxy = parse_http_proxy_addr(proxy_raw);
            env.upstream_proxy = parse_upstream_proxy(proxy_raw);
            env.raw_proxy_server = redact_proxy_string(proxy_raw);
            env.route_iface = v
                .get("routeIface")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            env.tun_active = v
                .get("hasTunIface")
                .and_then(|x| x.as_bool())
                .unwrap_or(false)
                || is_fake_or_tun_ip(&env.local_ip);
        }
    }
    env
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn canonicalize_windows_dns_entries(
    global_ns: &str,
    global_dhcp_ns: &str,
    interface_entries: &[(String, String, String)],
) -> String {
    let mut parts = Vec::new();
    let g_ns = global_ns.trim();
    let g_dhcp = global_dhcp_ns.trim();
    if !g_ns.is_empty() || !g_dhcp.is_empty() {
        parts.push(format!("global:{g_ns}/{g_dhcp}"));
    }
    let mut active_ifaces: Vec<(String, &str, &str)> = interface_entries
        .iter()
        .filter_map(|(id, ns, dhcp)| {
            let ns_trim = ns.trim();
            let dhcp_trim = dhcp.trim();
            if ns_trim.is_empty() && dhcp_trim.is_empty() {
                None
            } else {
                Some((id.trim().to_ascii_lowercase(), ns_trim, dhcp_trim))
            }
        })
        .collect();
    active_ifaces.sort_by(|a, b| a.0.cmp(&b.0));
    for (id, ns, dhcp) in active_ifaces {
        parts.push(format!("{id}:{ns}/{dhcp}"));
    }
    parts.join(";")
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn is_windows_tun_adapter_metadata(if_type: u32, alias: &str, description: &str) -> bool {
    // Win32 IF_TYPE_TUNNEL = 131, IF_TYPE_PROP_VIRTUAL = 53 (Wintun / WireGuard / Sing-box / Clash TUN).
    if if_type == 131 || if_type == 53 {
        return true;
    }
    let combined = format!("{} {}", alias.to_ascii_lowercase(), description.to_ascii_lowercase());
    [
        "wintun",
        "wireguard",
        "tailscale",
        "clash",
        "mihomo",
        "sing-box",
        "singtun",
        "nekoray",
        "v2ray",
        "openvpn",
        "tap-windows",
        "utun",
        "meta",
    ]
    .iter()
    .any(|kw| combined.contains(kw))
}

#[cfg(target_os = "windows")]
struct WindowsDefaultRouteInfo {
    guid_braced: Option<String>,
    is_tun: bool,
    iface_label: String,
}

#[cfg(target_os = "windows")]
fn probe_windows_default_route_info() -> WindowsDefaultRouteInfo {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetBestRoute, GetIfEntry2, MIB_IF_ROW2, MIB_IPFORWARDROW,
    };

    let mut route = MIB_IPFORWARDROW::default();
    let ok_route = unsafe { GetBestRoute(u32::from_ne_bytes([104, 18, 10, 118]), 0, &mut route) == 0 };
    if !ok_route || route.dwForwardIfIndex == 0 {
        return WindowsDefaultRouteInfo {
            guid_braced: None,
            is_tun: false,
            iface_label: String::new(),
        };
    }

    let mut row: MIB_IF_ROW2 = unsafe { std::mem::zeroed() };
    row.InterfaceIndex = route.dwForwardIfIndex;
    if unsafe { GetIfEntry2(&mut row) } != 0 {
        return WindowsDefaultRouteInfo {
            guid_braced: None,
            is_tun: false,
            iface_label: String::new(),
        };
    }

    let utf16_to_string = |buf: &[u16]| -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len]).trim().to_string()
    };
    let alias = utf16_to_string(&row.Alias);
    let description = utf16_to_string(&row.Description);
    let is_tun = is_windows_tun_adapter_metadata(row.Type, &alias, &description);

    let g = row.InterfaceGuid;
    let guid_braced = Some(format!(
        "{{{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
        g.data1,
        g.data2,
        g.data3,
        g.data4[0],
        g.data4[1],
        g.data4[2],
        g.data4[3],
        g.data4[4],
        g.data4[5],
        g.data4[6],
        g.data4[7],
    ));

    WindowsDefaultRouteInfo {
        guid_braced,
        is_tun,
        iface_label: if is_tun {
            "tun".to_string()
        } else {
            String::new()
        },
    }
}

#[cfg(target_os = "windows")]
fn read_windows_dns_configuration(active_iface_guid: Option<&str>) -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut global_ns = String::new();
    let mut global_dhcp = String::new();
    let mut ifaces = Vec::new();

    // Only inspect IPv4 `Tcpip\Parameters` (and narrow to the active default-route interface GUID
    // when available) so unrelated Hyper-V / WSL2 / Docker / Bluetooth / IPv6 DHCPv6 lease renewals
    // never trigger phantom `NET/NetworkChanged` storms on Windows.
    if let Ok(params) = hklm.open_subkey("SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters") {
        let ns: String = params.get_value("NameServer").unwrap_or_default();
        let dhcp: String = params.get_value("DhcpNameServer").unwrap_or_default();
        if !ns.trim().is_empty() {
            global_ns.push_str(ns.trim());
        }
        if !dhcp.trim().is_empty() {
            global_dhcp.push_str(dhcp.trim());
        }
        if let Ok(ifaces_root) = params.open_subkey("Interfaces") {
            let mut matched_active = false;
            if let Some(target_guid) = active_iface_guid {
                for sub_res in ifaces_root.enum_keys() {
                    let Ok(sub_name) = sub_res else { continue };
                    if !sub_name.eq_ignore_ascii_case(target_guid) {
                        continue;
                    }
                    if let Ok(sub_key) = ifaces_root.open_subkey(&sub_name) {
                        let sub_ns: String = sub_key.get_value("NameServer").unwrap_or_default();
                        let sub_dhcp: String =
                            sub_key.get_value("DhcpNameServer").unwrap_or_default();
                        if !sub_ns.trim().is_empty() || !sub_dhcp.trim().is_empty() {
                            ifaces.push((format!("v4:{sub_name}"), sub_ns, sub_dhcp));
                        }
                        matched_active = true;
                        break;
                    }
                }
            }
            if !matched_active {
                for sub_res in ifaces_root.enum_keys() {
                    let Ok(sub_name) = sub_res else { continue };
                    let Ok(sub_key) = ifaces_root.open_subkey(&sub_name) else {
                        continue;
                    };
                    let sub_ns: String = sub_key.get_value("NameServer").unwrap_or_default();
                    let sub_dhcp: String = sub_key.get_value("DhcpNameServer").unwrap_or_default();
                    if !sub_ns.trim().is_empty() || !sub_dhcp.trim().is_empty() {
                        ifaces.push((format!("v4:{sub_name}"), sub_ns, sub_dhcp));
                    }
                }
            }
        }
    }
    canonicalize_windows_dns_entries(&global_ns, &global_dhcp, &ifaces)
}

#[cfg(target_os = "windows")]
pub fn detect_net_env() -> NetEnv {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let local_ip = probe_default_route_ipv4();
    let route_info = probe_windows_default_route_info();
    let mut sys_proxy = false;
    let mut http_proxy = None;
    let mut upstream_proxy = None;
    let mut pac_url = None;
    let mut proxy_bypass = String::new();
    let mut raw_proxy_server = String::new();
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
    {
        let enable: u32 = key.get_value("ProxyEnable").unwrap_or(0);
        let pac: String = key.get_value("AutoConfigURL").unwrap_or_default();
        let server: String = key.get_value("ProxyServer").unwrap_or_default();
        let bypass: String = key.get_value("ProxyOverride").unwrap_or_default();
        let clean_pac = pac.trim().to_string();
        let clean_server = server.trim().to_string();
        if !clean_pac.is_empty() {
            pac_url = Some(clean_pac);
        }
        sys_proxy = enable != 0 || pac_url.is_some();
        if enable != 0 {
            proxy_bypass = bypass.trim().to_string();
            if !clean_server.is_empty() {
                raw_proxy_server = redact_proxy_string(&clean_server);
                upstream_proxy = parse_upstream_proxy(&clean_server);
                http_proxy = parse_http_proxy_addr(&clean_server).or_else(|| {
                    upstream_proxy
                        .as_ref()
                        .filter(|p| p.scheme == UpstreamProxyScheme::Http)
                        .and_then(|p| p.as_socket_addr())
                });
            }
        }
    }
    let tun_active = is_fake_or_tun_ip(&local_ip) || route_info.is_tun;
    let dns_configuration = read_windows_dns_configuration(route_info.guid_braced.as_deref());
    NetEnv {
        ipv4_unavailable: local_ip.is_empty(),
        local_ip,
        sys_proxy,
        http_proxy,
        upstream_proxy,
        pac_url,
        proxy_bypass,
        raw_proxy_server,
        tun_active,
        route_iface: if tun_active {
            if route_info.iface_label.is_empty() {
                "tun".to_string()
            } else {
                route_info.iface_label
            }
        } else {
            String::new()
        },
        dns_configuration,
        network_identity: crate::network_memory::gateway_identity().unwrap_or_default(),
        ..Default::default()
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn parse_proc_net_route_for_ipv4(
    table: &str,
    target_ip: std::net::Ipv4Addr,
) -> Option<String> {
    let target_u32 = u32::from(target_ip);
    let mut best: Option<(u32, u32, String)> = None; // (prefix_len, metric, iface)
    for line in table.lines().skip(1) {
        let mut cols = line.split_whitespace();
        let Some(iface) = cols.next() else { continue };
        let Some(dest_hex) = cols.next() else { continue };
        let Some(_gateway) = cols.next() else { continue };
        let Some(flags_hex) = cols.next() else { continue };
        let Some(_refcnt) = cols.next() else { continue };
        let Some(_use_cnt) = cols.next() else { continue };
        let Some(metric_str) = cols.next() else { continue };
        let Some(mask_hex) = cols.next() else { continue };

        let Ok(flags) = u32::from_str_radix(flags_hex, 16) else {
            continue;
        };
        // RTF_UP = 0x1; skip down routes
        if (flags & 0x1) == 0 {
            continue;
        }
        let Ok(dest_raw) = u32::from_str_radix(dest_hex, 16) else {
            continue;
        };
        let Ok(mask_raw) = u32::from_str_radix(mask_hex, 16) else {
            continue;
        };
        let metric = metric_str.parse::<u32>().unwrap_or(u32::MAX);
        // Linux `/proc/net/route` prints `__be32` values using host-order `%08X`.
        let dest_u32 = u32::from(std::net::Ipv4Addr::from(dest_raw.to_ne_bytes()));
        let mask_u32 = u32::from(std::net::Ipv4Addr::from(mask_raw.to_ne_bytes()));
        if (target_u32 & mask_u32) != (dest_u32 & mask_u32) {
            continue;
        }
        let prefix_len = mask_u32.count_ones();
        let is_better = match &best {
            None => true,
            Some((best_prefix, best_metric, _)) => {
                prefix_len > *best_prefix || (prefix_len == *best_prefix && metric < *best_metric)
            }
        };
        if is_better {
            best = Some((prefix_len, metric, iface.to_string()));
        }
    }
    best.map(|(_, _, iface)| iface)
}

#[cfg(target_os = "linux")]
fn probe_linux_route_iface() -> String {
    // Parse `/proc/net/route` in-process (zero external `ip` subprocess fork!).
    let Ok(table) = std::fs::read_to_string("/proc/net/route") else {
        return String::new();
    };
    parse_proc_net_route_for_ipv4(&table, std::net::Ipv4Addr::new(104, 18, 10, 118))
        .unwrap_or_default()
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_linux_tun_iface_name(iface: &str) -> bool {
    let lower = iface.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    lower.starts_with("tun")
        || lower.starts_with("utun")
        || lower.starts_with("flclash")
        || lower.starts_with("mihomo")
        || lower.starts_with("meta")
        || lower.starts_with("clash")
        || lower.starts_with("singtun")
        || lower.starts_with("nekoray")
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn detect_net_env() -> NetEnv {
    let local_ip = probe_default_route_ipv4();
    let env_proxy_raw = std::env::var("HTTPS_PROXY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("https_proxy").ok().filter(|s| !s.trim().is_empty()))
        .or_else(|| std::env::var("ALL_PROXY").ok().filter(|s| !s.trim().is_empty()))
        .or_else(|| std::env::var("all_proxy").ok().filter(|s| !s.trim().is_empty()))
        .or_else(|| std::env::var("HTTP_PROXY").ok().filter(|s| !s.trim().is_empty()))
        .or_else(|| std::env::var("http_proxy").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_default();
    let proxy_bypass = std::env::var("NO_PROXY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("no_proxy").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_default();
    let upstream_proxy = parse_upstream_proxy(&env_proxy_raw);
    let http_proxy = parse_http_proxy_addr(&env_proxy_raw).or_else(|| {
        upstream_proxy
            .as_ref()
            .filter(|p| p.scheme == UpstreamProxyScheme::Http)
            .and_then(|p| p.as_socket_addr())
    });
    let sys_proxy = upstream_proxy.is_some() || !env_proxy_raw.trim().is_empty();

    #[cfg(target_os = "linux")]
    let route_iface = probe_linux_route_iface();
    #[cfg(not(target_os = "linux"))]
    let route_iface = String::new();

    #[cfg(target_os = "linux")]
    let iface_is_tun = is_linux_tun_iface_name(&route_iface);
    #[cfg(not(target_os = "linux"))]
    let iface_is_tun = false;

    let tun_active = is_fake_or_tun_ip(&local_ip) || iface_is_tun;
    NetEnv {
        ipv4_unavailable: local_ip.is_empty(),
        local_ip,
        sys_proxy,
        http_proxy,
        upstream_proxy,
        pac_url: None,
        proxy_bypass,
        raw_proxy_server: redact_proxy_string(&env_proxy_raw),
        tun_active,
        #[cfg(target_os = "linux")]
        network_identity: crate::network_memory::gateway_identity(&route_iface).unwrap_or_default(),
        route_iface,
        dns_configuration: fs::read_to_string("/etc/resolv.conf").unwrap_or_default(),
        ..Default::default()
    }
}

pub fn decide_should_use_ech(mode: EchRoutingMode, env: &NetEnv) -> (bool, bool) {
    decide_should_use_ech_with_fallback(mode, env, false)
}

pub fn decide_should_use_ech_with_fallback(
    mode: EchRoutingMode,
    env: &NetEnv,
    _proxy_tunnel_unreachable: bool,
) -> (bool, bool) {
    match mode {
        EchRoutingMode::SystemDefault => (false, false),
        EchRoutingMode::SmartAuto => {
            if !env.has_proxy_or_vpn() && !env.upstream_fake_ip && !env.ipv4_unavailable {
                (true, false)
            } else {
                // Strict binary routing: whenever a system proxy or VPN/TUN is active,
                // unconditionally route through the system proxy/VPN without silently flipping to direct ECH.
                (false, false)
            }
        }
    }
}

/// Binary routing policy never overrides an active system proxy/VPN into direct ECH.
pub fn note_proxy_tunnel_unreachable() -> bool {
    false
}

pub fn format_status_subtitle(
    supported: bool,
    mode: EchRoutingMode,
    active: bool,
    env: &NetEnv,
    sticky_ip: &str,
) -> String {
    if !supported {
        return if cfg!(target_os = "macos") {
            "当前系统低于 macOS 14 · 使用系统默认网络".to_string()
        } else {
            "当前平台不支持 · 使用系统默认网络".to_string()
        };
    }
    if mode == EchRoutingMode::SystemDefault {
        return "已关闭 · 使用系统默认网络".to_string();
    }
    if mode == EchRoutingMode::SmartAuto && env.has_proxy_or_vpn() && !active {
        return "检测到代理/VPN · 已自动使用代理通道（关闭代理后自动启用直连）".to_string();
    }
    if mode == EchRoutingMode::SmartAuto && env.upstream_fake_ip && !active {
        return "系统 DNS 命中软路由 Fake-IP · 跟随系统网络".into();
    }
    if env.ipv4_unavailable && !active {
        return "当前没有 IPv4 出站路由 · 跟随系统网络".into();
    }
    if !active {
        return "正在初始化 ECH 通道…".to_string();
    }
    let iface = if env.route_iface.is_empty() {
        "直连"
    } else {
        env.route_iface.as_str()
    };
    if sticky_ip.is_empty() {
        format!("已开启直连 ({iface})")
    } else {
        format!("已开启直连 ({iface} · 固定边缘 {sticky_ip})")
    }
}

fn is_platform_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { lindo_macos_supports_wk_proxy() == 1 }
    }
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        true
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        false
    }
}

#[cfg(target_os = "linux")]
pub fn ensure_linux_ech_reconciled(initial_mode: &str) {
    let mode = EchRoutingMode::from_pref(initial_mode);
    let _snap = reconcile_with_mode(mode);
}

#[cfg(target_os = "windows")]
static WINDOWS_WEBVIEW_ARGS_LOCK: OnceLock<(String, std::path::PathBuf)> = OnceLock::new();

#[cfg(target_os = "windows")]
pub fn windows_webview_proxy_args(initial_mode: &str) -> Option<(String, std::path::PathBuf)> {
    // WebView2 requires every window sharing the same `data_directory` to pass identical
    // `additional_browser_args` (otherwise secondary windows fail with ERROR_INVALID_STATE).
    // Pin the args once for the process lifetime and always preserve the `webview2-forum` profile dir.
    let pair = WINDOWS_WEBVIEW_ARGS_LOCK.get_or_init(|| {
        let mode = EchRoutingMode::from_pref(initial_mode);
        let _snap = reconcile_with_mode(mode);
        let port = lindo_ech::current_gateway_port();
        let spki = lindo_ech::current_ca_spki_sha256();
        let data_dir = legacy::lindo_home_dir().join("webview2-forum");
        let _ = fs::create_dir_all(&data_dir);
        let args = if port > 0 && !spki.is_empty() {
            format!(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
                 --proxy-server=http://127.0.0.1:{port} \
                 --proxy-bypass-list=<-loopback> \
                 --ignore-certificate-errors-spki-list={spki}"
            )
        } else {
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection".to_string()
        };
        (args, data_dir)
    });
    Some(pair.clone())
}

#[cfg(not(target_os = "windows"))]
pub fn windows_webview_proxy_args(_initial_mode: &str) -> Option<(String, std::path::PathBuf)> {
    None
}

pub fn reconcile_with_mode(mode: EchRoutingMode) -> EchDesktopSnapshot {
    let _guard = reconcile_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let prev_mode = last_snapshot_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .mode
        .clone();
    let mode_changed = !prev_mode.is_empty() && prev_mode != mode.as_str();
    let prev_gw_route = lindo_ech::current_gateway_route_mode();
    let had_running_gateway = lindo_ech::current_gateway_port() > 0;

    let mut env = detect_net_env();
    let supported = is_platform_supported();
    if supported {
        env.upstream_fake_ip = system_fake_ip(mode, &env, true);
    }
    let cur_sig = env.signature();
    let env_changed = {
        let mut sig_guard = last_env_sig_lock().lock().unwrap();
        let changed = !sig_guard.is_empty() && *sig_guard != cur_sig;
        if *sig_guard != cur_sig || mode_changed {
            *sig_guard = cur_sig;
            PROXY_TUNNEL_UNREACHABLE.store(false, Ordering::Release);
        }
        changed
    };
    let (mut should_ech, vpn_yielded) = if supported {
        decide_should_use_ech_with_fallback(
            mode,
            &env,
            PROXY_TUNNEL_UNREACHABLE.load(Ordering::Acquire),
        )
    } else {
        (false, false)
    };

    DESIRED_ECH.store(should_ech, Ordering::SeqCst);
    if should_ech || cfg!(target_os = "linux") {
        // Cancel any pending delayed gateway shutdown from a rapid `ech -> system_default -> ech` toggle.
        STOP_SEQ.fetch_add(1, Ordering::AcqRel);
    }
    let mut last_err = String::new();

    if cfg!(target_os = "linux") && supported {
        let target_route = if should_ech {
            GatewayRouteMode::EchDirect
        } else {
            build_system_route_for_env(&env)
        };
        if lindo_ech::current_gateway_port() == 0 {
            if let Err(e) = ensure_ca_material().and_then(|(cert, key)| {
                lindo_ech::start_gateway_with_mode(&cert, &key, 0, false, target_route.clone())
            }) {
                last_err = e;
                should_ech = false;
            }
        }
        let port = lindo_ech::current_gateway_port();
        if port > 0 {
            let effective_route = if should_ech {
                GatewayRouteMode::EchDirect
            } else {
                build_system_route_for_env(&env)
            };
            lindo_ech::set_gateway_route_mode(effective_route.clone());
            if had_running_gateway
                && (mode_changed || env_changed || prev_gw_route.as_ref() != Some(&effective_route))
            {
                lindo_ech::notify_network_changed();
            }
            #[cfg(target_os = "linux")]
            crate::linux_webview_bridge::set_webkit_proxy_port(port);
        } else {
            #[cfg(target_os = "linux")]
            crate::linux_webview_bridge::set_webkit_proxy_port(0);
        }
    } else if cfg!(target_os = "macos") {
        if supported && should_ech {
            if lindo_ech::current_gateway_port() == 0 {
                match ensure_ca_material()
                    .and_then(|(cert, key)| lindo_ech::start_gateway(&cert, &key, 0, false))
                {
                    Ok(_) => {}
                    Err(e) => {
                        last_err = e;
                        should_ech = false;
                    }
                }
            }
            if should_ech {
                lindo_ech::set_gateway_route_mode(GatewayRouteMode::EchDirect);
                if had_running_gateway
                    && (mode_changed || prev_gw_route != Some(GatewayRouteMode::EchDirect))
                {
                    lindo_ech::notify_network_changed();
                }
                #[cfg(target_os = "macos")]
                unsafe {
                    lindo_macos_set_webkit_proxy(lindo_ech::current_gateway_port());
                }
            }
        } else if supported {
            if lindo_ech::current_gateway_port() > 0 {
                lindo_ech::set_gateway_route_mode(build_system_route_for_env(&env));
                lindo_ech::notify_network_changed();
            }
            #[cfg(target_os = "macos")]
            unsafe {
                lindo_macos_set_webkit_proxy(0);
            }
            if lindo_ech::current_gateway_port() > 0 {
                let seq = STOP_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                        if STOP_SEQ.load(Ordering::Acquire) == seq
                            && !DESIRED_ECH.load(Ordering::Acquire)
                        {
                            lindo_ech::stop_gateway();
                        }
                    });
                } else {
                    lindo_ech::stop_gateway();
                }
            }
        }
    } else if cfg!(target_os = "windows") && supported {
        let target_route = if should_ech {
            GatewayRouteMode::EchDirect
        } else {
            build_system_route_for_env(&env)
        };
        if lindo_ech::current_gateway_port() == 0 {
            if let Err(e) = ensure_ca_material().and_then(|(cert, key)| {
                lindo_ech::start_gateway_with_mode(&cert, &key, 0, false, target_route.clone())
            }) {
                last_err = e;
                should_ech = false;
            }
        }
        if lindo_ech::current_gateway_port() > 0 {
            let effective_route = if should_ech {
                GatewayRouteMode::EchDirect
            } else {
                build_system_route_for_env(&env)
            };
            lindo_ech::set_gateway_route_mode(effective_route.clone());
            if had_running_gateway
                && (mode_changed || env_changed || prev_gw_route.as_ref() != Some(&effective_route))
            {
                lindo_ech::notify_network_changed();
            }
        }
    }

    let raw_status = lindo_ech::get_status_json();
    let v: Value = serde_json::from_str(&raw_status).unwrap_or(Value::Null);
    let listen_port = v.get("listenPort").and_then(|x| x.as_u64()).unwrap_or(0) as u16;
    let sticky_ip = v
        .get("stickyIp")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let ech_handshake_count = v
        .get("echHandshakeCount")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let last_ech_accepted = v
        .get("lastEchAccepted")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let gw_err = v
        .get("lastError")
        .and_then(|x| x.as_str())
        .unwrap_or("");
    if last_err.is_empty() && !gw_err.is_empty() {
        last_err = gw_err.to_string();
    }

    let is_ech_active = supported
        && should_ech
        && listen_port > 0
        && matches!(
            lindo_ech::current_gateway_route_mode(),
            Some(GatewayRouteMode::EchDirect)
        );
    let subtitle = if !last_err.is_empty() && !is_ech_active && should_ech {
        format!("网关异常：{last_err}")
    } else {
        format_status_subtitle(supported, mode, is_ech_active, &env, &sticky_ip)
    };
    let http_proxy_str = env.display_proxy();
    let diag_line = format_diag_line(
        mode,
        is_ech_active,
        listen_port,
        &sticky_ip,
        &env,
        &http_proxy_str,
        vpn_yielded,
        ech_handshake_count,
        last_ech_accepted,
        &last_err,
    );

    let snap = EchDesktopSnapshot {
        supported,
        active: is_ech_active,
        mode: mode.as_str().to_string(),
        listen_port,
        sticky_ip,
        proxy_or_vpn_active: env.has_proxy_or_vpn(),
        tun_active: env.tun_active,
        upstream_fake_ip: env.upstream_fake_ip,
        http_proxy: http_proxy_str,
        route_iface: env.route_iface,
        vpn_yielded,
        ech_handshake_count,
        last_ech_accepted,
        status_subtitle: subtitle,
        diag_line,
    };
    *last_snapshot_lock().lock().unwrap() = snap.clone();
    snap
}

#[allow(clippy::too_many_arguments)]
fn format_diag_line(
    mode: EchRoutingMode,
    is_ech_active: bool,
    listen_port: u16,
    sticky_ip: &str,
    env: &NetEnv,
    http_proxy_str: &str,
    vpn_yielded: bool,
    ech_handshake_count: u64,
    last_ech_accepted: bool,
    last_err: &str,
) -> String {
    format!(
        "mode={} active={} port={} stickyIp={} proxyOrVpn={} tun={} sysProxy={} upstreamFakeIp={} ipv4Available={} httpProxy={} iface={} yield={} echCount={} lastEch={}{}",
        mode.as_str(),
        is_ech_active,
        listen_port,
        if sticky_ip.is_empty() { "pending" } else { sticky_ip },
        env.has_proxy_or_vpn(),
        env.tun_active,
        env.sys_proxy,
        env.upstream_fake_ip,
        !env.ipv4_unavailable,
        if http_proxy_str.is_empty() { "none" } else { http_proxy_str },
        if env.route_iface.is_empty() { "none" } else { env.route_iface.as_str() },
        vpn_yielded,
        ech_handshake_count,
        last_ech_accepted,
        if last_err.is_empty() {
            String::new()
        } else {
            format!(" err={last_err}")
        }
    )
}

#[cfg(windows)]
pub(crate) fn windows_route_change_pending() -> bool {
    let current = detect_net_env().signature();
    let previous = last_env_sig_lock().lock().unwrap();
    !previous.is_empty() && *previous != current
}

pub fn refresh_status_snapshot(mode_pref: &str) -> EchDesktopSnapshot {
    let mode = EchRoutingMode::from_pref(mode_pref);
    let prev = last_snapshot_lock().lock().unwrap().clone();
    if prev.mode == mode.as_str() {
        // Pull fresh live counters/stickyIp/network flags from native gateway if active
        let mut env = detect_net_env();
        env.upstream_fake_ip = prev.upstream_fake_ip;
        if cfg!(any(target_os = "linux", target_os = "windows")) {
            let need_reconcile = lindo_ech::current_gateway_port() == 0
                || *last_env_sig_lock().lock().unwrap() != env.signature();
            if need_reconcile {
                return reconcile_with_mode(mode);
            }
        }
        let raw_status = lindo_ech::get_status_json();
        let v: Value = serde_json::from_str(&raw_status).unwrap_or(Value::Null);
        let listen_port = v
            .get("listenPort")
            .and_then(|x| x.as_u64())
            .map(|p| p as u16)
            .unwrap_or(prev.listen_port);
        let sticky_ip = v
            .get("stickyIp")
            .and_then(|x| x.as_str())
            .unwrap_or(&prev.sticky_ip)
            .to_string();
        let ech_handshake_count = v
            .get("echHandshakeCount")
            .and_then(|x| x.as_u64())
            .unwrap_or(prev.ech_handshake_count);
        let last_ech_accepted = v
            .get("lastEchAccepted")
            .and_then(|x| x.as_bool())
            .unwrap_or(prev.last_ech_accepted);
        let gw_err = v
            .get("lastError")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let is_ech_active = prev.supported
            && listen_port > 0
            && matches!(
                lindo_ech::current_gateway_route_mode(),
                Some(GatewayRouteMode::EchDirect)
            );
        let subtitle =
            format_status_subtitle(prev.supported, mode, is_ech_active, &env, &sticky_ip);
        let http_proxy_str = env.display_proxy();
        let diag_line = format_diag_line(
            mode,
            is_ech_active,
            listen_port,
            &sticky_ip,
            &env,
            &http_proxy_str,
            prev.vpn_yielded,
            ech_handshake_count,
            last_ech_accepted,
            gw_err,
        );
        let updated = EchDesktopSnapshot {
            supported: prev.supported,
            active: is_ech_active,
            mode: prev.mode,
            listen_port,
            sticky_ip,
            proxy_or_vpn_active: env.has_proxy_or_vpn(),
            tun_active: env.tun_active,
            upstream_fake_ip: env.upstream_fake_ip,
            http_proxy: http_proxy_str,
            route_iface: env.route_iface,
            vpn_yielded: prev.vpn_yielded,
            ech_handshake_count,
            last_ech_accepted,
            status_subtitle: subtitle,
            diag_line,
        };
        *last_snapshot_lock().lock().unwrap() = updated.clone();
        updated
    } else {
        reconcile_with_mode(mode)
    }
}

/// Coarse, point-in-time signals only. No IP, proxy credentials, or host names.
pub(crate) fn diagnostic_route() -> Option<String> {
    let snap = last_snapshot_lock().lock().unwrap();
    if !snap.supported {
        return None;
    }
    Some(format!(
        "mode={},gateway={},proxyOrVpn={},tun={},fakeIp={}",
        snap.mode, snap.active, snap.proxy_or_vpn_active, snap.tun_active, snap.upstream_fake_ip
    ))
}

pub fn current_snapshot() -> EchDesktopSnapshot {
    last_snapshot_lock().lock().unwrap().clone()
}

pub fn rotate_sticky_ip() {
    lindo_ech::rotate_sticky_ip();
}

pub fn notify_network_route_changed() {
    lindo_ech::notify_network_changed();
}

pub fn notify_ui_ech_updated(app: &AppHandle, snap: &EchDesktopSnapshot) {
    let _ = app.emit("lindo://ech-updated", snap);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_ip_dns_classification_and_network_history_match_android() {
        let mut historical = FakeIpProbe { provisional: true, ..Default::default() };
        historical.record(DnsClassification::Unknown);
        assert!(historical.use_system());
        historical.record(DnsClassification::Public);
        assert!(!historical.use_system());
        let fake = "198.18.0.43".parse().unwrap();
        let public = "2606:4700::1111".parse().unwrap();
        for answers in [vec![fake, public], vec![public, fake]] {
            assert_eq!(classify_system_dns(&answers), DnsClassification::FakeIp);
        }
        assert_eq!(classify_system_dns(&[public]), DnsClassification::Public);
        assert_eq!(classify_system_dns(&["172.19.0.1".parse().unwrap(), public]), DnsClassification::Unknown);
        assert_eq!(classify_system_dns(&[]), DnsClassification::Unknown);

        let mut probe = FakeIpProbe::default();
        probe.record(DnsClassification::FakeIp);
        probe.record(DnsClassification::Public);
        probe.record(DnsClassification::Unknown);
        probe.record(DnsClassification::Public);
        assert!(probe.detected);
        probe.record(DnsClassification::Public);
        assert!(!probe.detected);

        assert!(!decide_should_use_ech(EchRoutingMode::SmartAuto, &NetEnv {
            ipv4_unavailable: true, ..Default::default()
        }).0);
        assert!(!decide_should_use_ech(EchRoutingMode::SmartAuto, &NetEnv {
            upstream_fake_ip: true, ..Default::default()
        }).0);
    }

    #[test]
    fn test_parse_proxy_server_variants() {
        assert_eq!(
            parse_http_proxy_addr("127.0.0.1:7890"),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)), 7890))
        );
        assert_eq!(
            parse_http_proxy_addr("http://localhost:8888/"),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 8888))
        );
        assert_eq!(
            parse_http_proxy_addr("http=127.0.0.1:7890;https=127.0.0.1:7891"),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7891))
        );
        assert_eq!(parse_http_proxy_addr(""), None);
    }

    #[test]
    fn test_mode_decision_matrix_matches_android() {
        let direct_env = NetEnv {
            local_ip: "192.168.1.50".to_string(),
            sys_proxy: false,
            http_proxy: None,
            tun_active: false,
            route_iface: "en0".to_string(),
            ..Default::default()
        };
        let sys_proxy_env = NetEnv {
            sys_proxy: true,
            http_proxy: parse_http_proxy_addr("127.0.0.1:7890"),
            ..direct_env.clone()
        };
        let tun_env = NetEnv {
            local_ip: "198.18.0.1".to_string(),
            tun_active: true,
            route_iface: "utun4".to_string(),
            ..direct_env.clone()
        };

        assert_eq!(
            decide_should_use_ech(EchRoutingMode::SmartAuto, &direct_env),
            (true, false)
        );
        assert_eq!(
            decide_should_use_ech(EchRoutingMode::SmartAuto, &sys_proxy_env),
            (false, false)
        );
        assert_eq!(
            decide_should_use_ech(EchRoutingMode::SmartAuto, &tun_env),
            (false, false)
        );

        for pref in ["ech_priority", "direct_only", " ECH_PRIORITY "] {
            let mode = EchRoutingMode::from_pref(pref);
            assert_eq!(mode.as_str(), "smart_auto");
            assert_eq!(decide_should_use_ech(mode, &direct_env), (true, false));
            assert_eq!(decide_should_use_ech(mode, &sys_proxy_env), (false, false));
            assert_eq!(decide_should_use_ech(mode, &tun_env), (false, false));
        }

        assert_eq!(
            decide_should_use_ech(EchRoutingMode::SystemDefault, &direct_env),
            (false, false)
        );
        assert_eq!(
            EchRoutingMode::from_pref("smart_bypass"),
            EchRoutingMode::SmartAuto
        );
        assert_eq!(
            EchRoutingMode::from_pref("direct_only"),
            EchRoutingMode::SmartAuto
        );

        // Binary SmartAuto strictly respects active system proxy and global TUN without flipping to direct ECH
        assert_eq!(
            decide_should_use_ech_with_fallback(EchRoutingMode::SmartAuto, &sys_proxy_env, true),
            (false, false)
        );
        assert_eq!(
            decide_should_use_ech_with_fallback(EchRoutingMode::SmartAuto, &tun_env, true),
            (false, false)
        );
    }

    #[test]
    fn test_status_subtitle_consistency() {
        let env = NetEnv {
            local_ip: "192.168.1.2".to_string(),
            sys_proxy: true,
            http_proxy: None,
            tun_active: false,
            route_iface: "en0".to_string(),
            ..Default::default()
        };
        assert_eq!(
            format_status_subtitle(true, EchRoutingMode::SmartAuto, false, &env, ""),
            "检测到代理/VPN · 已自动使用代理通道（关闭代理后自动启用直连）"
        );
        assert_eq!(
            format_status_subtitle(true, EchRoutingMode::SmartAuto, true, &NetEnv { sys_proxy: false, ..env }, "104.16.132.229"),
            "已开启直连 (en0 · 固定边缘 104.16.132.229)"
        );
    }

    #[test]
    fn test_linux_tun_iface_detection_ignores_split_tunnel_wireguard() {
        assert!(is_linux_tun_iface_name("FlClash"));
        assert!(is_linux_tun_iface_name("mihomo0"));
        assert!(is_linux_tun_iface_name("tun0"));
        assert!(is_linux_tun_iface_name("singtun0"));
        assert!(!is_linux_tun_iface_name("wt0"));
        assert!(!is_linux_tun_iface_name("wlan0"));
        assert!(!is_linux_tun_iface_name("enp8s0"));
        assert!(!is_linux_tun_iface_name(""));
    }

    #[test]
    fn test_parse_proc_net_route_for_ipv4_longest_prefix_and_tun_precedence() {
        let hex_ip = |a: u8, b: u8, c: u8, d: u8| -> String {
            format!("{:08X}", u32::from_ne_bytes([a, b, c, d]))
        };
        let target = std::net::Ipv4Addr::new(104, 18, 10, 118);

        // 1. Default routes: picks lowest metric, skips blank/malformed lines and down routes
        let table_default = format!(
            "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n\
             \n\
             broken_line\n\
             dead0\t{exact}\t00000000\t0000\t0\t0\t1\t{mask32}\t0\t0\t0\n\
             wlan0\t00000000\t{gw}\t0003\t0\t0\t600\t00000000\t0\t0\t0\n\
             eth0\t00000000\t{gw}\t0003\t0\t0\t100\t00000000\t0\t0\t0\n",
            exact = hex_ip(104, 18, 10, 118),
            mask32 = hex_ip(255, 255, 255, 255),
            gw = hex_ip(192, 168, 1, 1),
        );
        assert_eq!(
            parse_proc_net_route_for_ipv4(&table_default, target).as_deref(),
            Some("eth0")
        );

        // 2. Split-default 0.0.0.0/1 TUN route beats 0.0.0.0/0 default route regardless of metric
        let table_split_tun = format!(
            "{table_default}\
             mihomo0\t00000000\t00000000\t0001\t0\t0\t500\t{mask1}\t0\t0\t0\n",
            mask1 = hex_ip(128, 0, 0, 0),
        );
        assert_eq!(
            parse_proc_net_route_for_ipv4(&table_split_tun, target).as_deref(),
            Some("mihomo0")
        );
        assert!(is_linux_tun_iface_name("mihomo0"));

        // 3. More-specific /16 route beats /1 split-default route
        let table_specific = format!(
            "{table_split_tun}\
             tun0\t{net16}\t00000000\t0001\t0\t0\t900\t{mask16}\t0\t0\t0\n",
            net16 = hex_ip(104, 18, 0, 0),
            mask16 = hex_ip(255, 255, 0, 0),
        );
        assert_eq!(
            parse_proc_net_route_for_ipv4(&table_specific, target).as_deref(),
            Some("tun0")
        );
    }

    #[test]
    fn test_windows_pac_socks5_and_hostname_proxy_route_building_and_signatures() {
        let pac_env = NetEnv {
            sys_proxy: true,
            pac_url: Some("http://127.0.0.1:7890/pac".to_string()),
            proxy_bypass: "localhost;<local>".to_string(),
            ..Default::default()
        };
        assert_eq!(
            build_system_route_for_env(&pac_env),
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::WindowsPac {
                    pac_url: "http://127.0.0.1:7890/pac".to_string(),
                    fallback_proxy: None,
                    bypass: vec!["localhost".to_string(), "<local>".to_string()],
                }
            }
        );

        let pac_env_changed = NetEnv {
            pac_url: Some("http://127.0.0.1:7891/pac".to_string()),
            ..pac_env.clone()
        };
        assert_ne!(pac_env.signature(), pac_env_changed.signature());

        let socks_env = NetEnv {
            sys_proxy: true,
            upstream_proxy: parse_upstream_proxy("socks=127.0.0.1:1080"),
            raw_proxy_server: "socks=127.0.0.1:1080".to_string(),
            ..Default::default()
        };
        assert_eq!(
            build_system_route_for_env(&socks_env),
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::Proxy {
                    proxy: UpstreamProxy::socks5("127.0.0.1", 1080),
                    bypass: Vec::new(),
                }
            }
        );

        let hostname_env = NetEnv {
            sys_proxy: true,
            upstream_proxy: parse_upstream_proxy("proxy.corp.local:8080"),
            raw_proxy_server: "proxy.corp.local:8080".to_string(),
            ..Default::default()
        };
        assert_eq!(
            build_system_route_for_env(&hostname_env),
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::Proxy {
                    proxy: UpstreamProxy::http("proxy.corp.local", 8080),
                    bypass: Vec::new(),
                }
            }
        );

        let pac_with_fallback = NetEnv {
            sys_proxy: true,
            pac_url: Some("http://127.0.0.1:7890/pac".to_string()),
            upstream_proxy: parse_upstream_proxy("127.0.0.1:7890"),
            proxy_bypass: "localhost;<local>".to_string(),
            ..Default::default()
        };
        assert_eq!(
            build_system_route_for_env(&pac_with_fallback),
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::WindowsPac {
                    pac_url: "http://127.0.0.1:7890/pac".to_string(),
                    fallback_proxy: Some(UpstreamProxy::http("127.0.0.1", 7890)),
                    bypass: vec!["localhost".to_string(), "<local>".to_string()],
                }
            }
        );

        let broken_proxy_env = NetEnv {
            sys_proxy: true,
            raw_proxy_server: "ftp://alice:s3cr3t@unsupported.proxy:21".to_string(),
            ..Default::default()
        };
        let shown = broken_proxy_env.display_proxy();
        assert!(shown.contains("ftp://***@unsupported.proxy:21"));
        assert!(!shown.contains("s3cr3t"));
        assert!(!shown.contains("alice"));
        match build_system_route_for_env(&broken_proxy_env) {
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::Unresolvable(msg),
            } => {
                assert!(msg.contains("ftp://***@unsupported.proxy:21"));
                assert!(!msg.contains("s3cr3t"));
                assert!(!msg.contains("alice"));
            }
            other => panic!("expected Unresolvable route, got {other:?}"),
        }
    }

    #[test]
    fn test_windows_dns_canonicalization_is_sorted_and_updates_net_env_signature() {
        let entries_a = vec![
            ("v4:{BBBB}".to_string(), "".to_string(), "192.168.1.1".to_string()),
            ("v4:{empty}".to_string(), "  ".to_string(), "".to_string()),
            ("v4:{AAAA}".to_string(), "198.18.0.2".to_string(), "192.168.1.1".to_string()),
        ];
        let entries_b = vec![
            ("v4:{aaaa}".to_string(), "198.18.0.2".to_string(), "192.168.1.1".to_string()),
            ("v4:{bbbb}".to_string(), "".to_string(), "192.168.1.1".to_string()),
        ];
        let c1 = canonicalize_windows_dns_entries("", "", &entries_a);
        let c2 = canonicalize_windows_dns_entries("", "", &entries_b);
        assert_eq!(c1, c2);
        assert_eq!(c1, "v4:{aaaa}:198.18.0.2/192.168.1.1;v4:{bbbb}:/192.168.1.1");

        let changed = canonicalize_windows_dns_entries(
            "",
            "",
            &[("v4:{aaaa}".to_string(), "8.8.8.8".to_string(), "192.168.1.1".to_string())],
        );
        let env1 = NetEnv {
            local_ip: "192.168.1.15".to_string(),
            dns_configuration: c1,
            ..Default::default()
        };
        let env2 = NetEnv {
            local_ip: "192.168.1.15".to_string(),
            dns_configuration: changed,
            ..Default::default()
        };
        assert_ne!(env1.signature(), env2.signature());
        assert_ne!(env1.route_watch_signature(), env2.route_watch_signature());

        // Volatile ARP gateway_identity changes must NOT perturb route_watch_signature (prevents
        // phantom Windows NET/NetworkChanged storms every 5-15 minutes when ARP ages out).
        let env_arp_a = NetEnv {
            local_ip: "192.168.1.15".to_string(),
            network_identity: "7:[aa, bb, cc, dd, ee, ff]".to_string(),
            ..Default::default()
        };
        let env_arp_b = NetEnv {
            local_ip: "192.168.1.15".to_string(),
            network_identity: String::new(),
            ..Default::default()
        };
        assert_ne!(env_arp_a.signature(), env_arp_b.signature());
        assert_eq!(env_arp_a.route_watch_signature(), env_arp_b.route_watch_signature());

        // Windows TUN adapter detection covers Wintun/WireGuard/Tailscale/Sing-box/Clash/OpenVPN
        // without flagging standard Ethernet/Wi-Fi adapters.
        assert!(is_windows_tun_adapter_metadata(131, "Ethernet", "Tunnel"));
        assert!(is_windows_tun_adapter_metadata(53, "Meta", "Wintun Userspace Tunnel"));
        assert!(is_windows_tun_adapter_metadata(6, "WireGuard", "WireGuard Tunnel"));
        assert!(is_windows_tun_adapter_metadata(6, "Tailscale", "Tailscale Tunnel"));
        assert!(is_windows_tun_adapter_metadata(6, "sing-box", "singtun"));
        assert!(!is_windows_tun_adapter_metadata(6, "Ethernet", "Intel(R) Ethernet Controller I225-V"));
        assert!(!is_windows_tun_adapter_metadata(71, "WLAN", "Intel(R) Wi-Fi 6E AX211"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_macos_scdynamicstore_plist_digest_handles_binary_date_nan_and_long_payloads() {
        extern "C" {
            fn lindo_macos_test_dns_digest_safety() -> i32;
        }
        assert_eq!(unsafe { lindo_macos_test_dns_digest_safety() }, 0);
    }
}

#[cfg(all(test, target_os = "windows"))]
#[test]
#[ignore = "Run on an isolated Windows runner with scripts/windows-proxy-lab"]
fn windows_loopback_webview() {
    use std::process::Command;
    let lab = std::path::PathBuf::from(std::env::var_os("LINDO_WIN_LAB").unwrap());
    let env = NetEnv {
        sys_proxy: true,
        upstream_proxy: parse_upstream_proxy("127.0.0.1:10808"),
        proxy_bypass: "localhost;127.*;10.*;192.168.*;<local>".to_string(),
        ..Default::default()
    };
    let (cert, key) = lindo_ech::ca::generate_root_ca_pem().unwrap();
    let port = lindo_ech::start_gateway_with_mode(
        &cert, &key, 0, false, build_system_route_for_env(&env),
    ).unwrap();
    let mut failures = Vec::new();
    for mode in [EchRoutingMode::SmartAuto, EchRoutingMode::SystemDefault] {
        assert_eq!(decide_should_use_ech(mode, &env), (false, false));
        lindo_ech::set_gateway_route_mode(build_system_route_for_env(&env));
        let status = Command::new(lab.join("out/Lab.exe")).current_dir(&lab)
            .arg(port.to_string()).arg(mode.as_str()).status().unwrap();
        if !status.success() { failures.push(mode.as_str()); }
    }
    lindo_ech::stop_gateway();
    assert!(failures.is_empty(), "failed modes: {failures:?}");
}
