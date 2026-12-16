use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use boring2::ssl::{AlpnError, Ssl, SslAcceptor, SslMethod};
use bytes::Bytes;
use http::{Response, StatusCode};
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper::Request;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto;
use parking_lot::RwLock;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::timeout;
use tokio_boring2::SslStream;

use crate::ca::{normalize_host, CaAuthority};
use crate::doh::DohResolver;
use crate::net_bind;
use crate::tls_upstream::{BoxRespBody, UpstreamPool};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum UpstreamProxyScheme {
    Http,
    Socks5,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct UpstreamProxy {
    pub scheme: UpstreamProxyScheme,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

impl UpstreamProxy {
    pub fn http(host: impl Into<String>, port: u16) -> Self {
        Self {
            scheme: UpstreamProxyScheme::Http,
            host: host.into(),
            port,
            username: None,
            password: None,
        }
    }

    pub fn socks5(host: impl Into<String>, port: u16) -> Self {
        Self {
            scheme: UpstreamProxyScheme::Socks5,
            host: host.into(),
            port,
            username: None,
            password: None,
        }
    }

    pub fn from_socket_addr(addr: SocketAddr) -> Self {
        Self::http(addr.ip().to_string(), addr.port())
    }

    pub fn as_socket_addr(&self) -> Option<SocketAddr> {
        self.host
            .parse::<IpAddr>()
            .ok()
            .map(|ip| SocketAddr::new(ip, self.port))
    }

    pub fn display_redacted(&self) -> String {
        let prefix = match self.scheme {
            UpstreamProxyScheme::Http => "http",
            UpstreamProxyScheme::Socks5 => "socks5",
        };
        if self.host.contains(':') && !self.host.starts_with('[') {
            format!("{prefix}://[{}]:{}", self.host, self.port)
        } else {
            format!("{prefix}://{}:{}", self.host, self.port)
        }
    }
}

impl fmt::Display for UpstreamProxy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.display_redacted())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum SystemProxySpec {
    Direct,
    Proxy {
        proxy: UpstreamProxy,
        bypass: Vec<String>,
    },
    WindowsPac {
        pac_url: String,
        fallback_proxy: Option<UpstreamProxy>,
        bypass: Vec<String>,
    },
    Unresolvable(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PacCandidate {
    Direct,
    Proxy(UpstreamProxy),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GatewayRouteMode {
    EchDirect,
    /// Terminates local TLS for `should_mitm_host` and connects upstream via BoringSSL TLS 1.3 + HTTP/2
    /// over the host's normal routing table / TUN (including FakeIP) or explicit upstream `http_proxy`,
    /// without DoH ECH override or physical interface `SO_BINDTODEVICE`.
    SystemTlsBridge { http_proxy: Option<SocketAddr> },
    SystemPassThrough { http_proxy: Option<SocketAddr> },
    SystemPassThroughSpec { spec: SystemProxySpec },
}

impl GatewayRouteMode {
    pub fn uses_local_tls_mitm(&self) -> bool {
        matches!(self, Self::EchDirect | Self::SystemTlsBridge { .. })
    }
}

fn is_windows_per_scheme_proxy_list(trimmed: &str) -> bool {
    trimmed.split(';').any(|part| {
        let p = part.trim();
        let Some((k, rest)) = p.split_once('=') else {
            return false;
        };
        if rest.trim().is_empty() {
            return false;
        }
        // Key must be a pure scheme token before any `://` or `@` (so `http://u:a=b@host:80` returns false).
        let key = k.trim();
        !key.contains("://")
            && !key.contains('@')
            && matches!(
                key.to_ascii_lowercase().as_str(),
                "http" | "https" | "socks" | "socks5" | "socks5h" | "ftp"
            )
    })
}

/// Parses an upstream proxy specification from Windows Registry (`ProxyServer`),
/// macOS/Linux environment variables (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`),
/// or single proxy host strings. Supports IPv4, IPv6, `localhost`, arbitrary hostnames,
/// HTTP/HTTPS proxies, SOCKS5/SOCKS5h proxies, semicolon-separated per-protocol entries,
/// and optional `user:pass@` credentials.
pub fn parse_upstream_proxy(raw: &str) -> Option<UpstreamProxy> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if is_windows_per_scheme_proxy_list(trimmed) {
        let mut https_val: Option<(&str, UpstreamProxyScheme)> = None;
        let mut socks_val: Option<(&str, UpstreamProxyScheme)> = None;
        let mut http_val: Option<(&str, UpstreamProxyScheme)> = None;
        for part in trimmed.split(';') {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            if let Some((k, v)) = p.split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim();
                if val.is_empty() {
                    continue;
                }
                match key.as_str() {
                    "https" => https_val = Some((val, UpstreamProxyScheme::Http)),
                    "socks" | "socks5" | "socks5h" => {
                        socks_val = Some((val, UpstreamProxyScheme::Socks5))
                    }
                    "http" => http_val = Some((val, UpstreamProxyScheme::Http)),
                    _ => {}
                }
            }
        }
        let (selected, default_scheme) = https_val.or(socks_val).or(http_val)?;
        return parse_single_proxy_endpoint(selected, default_scheme);
    }

    parse_single_proxy_endpoint(trimmed, UpstreamProxyScheme::Http)
}

fn parse_single_proxy_endpoint(
    raw: &str,
    default_scheme: UpstreamProxyScheme,
) -> Option<UpstreamProxy> {
    let mut s = raw.trim();
    if s.is_empty() {
        return None;
    }

    let mut scheme = default_scheme;
    if let Some((proto, rest)) = s.split_once("://") {
        let p = proto.trim().to_ascii_lowercase();
        scheme = match p.as_str() {
            "http" | "https" => UpstreamProxyScheme::Http,
            "socks" | "socks5" | "socks5h" => UpstreamProxyScheme::Socks5,
            _ => return None,
        };
        s = rest.trim();
    }

    let authority = s.split('/').next().unwrap_or("").trim();
    if authority.is_empty() {
        return None;
    }

    let (username, password, host_port) = if let Some((creds, hp)) = authority.rsplit_once('@') {
        let (u, p) = match creds.split_once(':') {
            Some((u, p)) => (
                percent_decode_simple(u),
                Some(percent_decode_simple(p)),
            ),
            None => (percent_decode_simple(creds), None),
        };
        (
            if u.is_empty() { None } else { Some(u) },
            p,
            hp.trim(),
        )
    } else {
        (None, None, authority)
    };

    if host_port.is_empty() {
        return None;
    }

    if let Ok(addr) = host_port.parse::<SocketAddr>() {
        return Some(UpstreamProxy {
            scheme,
            host: addr.ip().to_string(),
            port: addr.port(),
            username,
            password,
        });
    }

    let (raw_host, port_str) = if host_port.starts_with('[') {
        let (h, p) = host_port.rsplit_once("]:")?;
        (h.trim_start_matches('['), p)
    } else {
        let (h, p) = host_port.rsplit_once(':')?;
        // Reject bare IPv6 without brackets (more than one colon)
        if h.contains(':') {
            return None;
        }
        (h, p)
    };

    let port = port_str.trim().parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    let clean_host = raw_host.trim().trim_end_matches('.');
    if clean_host.is_empty()
        || clean_host.chars().any(|c| c.is_whitespace() || c == '/' || c == '\\')
    {
        return None;
    }
    let normalized_host = if clean_host.eq_ignore_ascii_case("localhost") {
        "127.0.0.1".to_string()
    } else {
        clean_host.to_string()
    };

    Some(UpstreamProxy {
        scheme,
        host: normalized_host,
        port,
        username,
        password,
    })
}

fn percent_decode_simple(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(b) = u8::from_str_radix(hex, 16) {
                    out.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn redact_single_proxy_token(tok: &str) -> String {
    if !tok.contains('@') {
        return tok.to_string();
    }
    let (kv_prefix, value) = match tok.split_once('=') {
        Some((k, v)) if !k.is_empty() && !k.contains("://") && !k.contains('@') && !k.contains('/') => {
            (format!("{k}="), v)
        }
        _ => (String::new(), tok),
    };
    let (scheme_prefix, rest) = match value.split_once("://") {
        Some((scheme, after))
            if !scheme.is_empty()
                && !scheme.contains('@')
                && !scheme.contains('/')
                && !scheme.chars().any(char::is_whitespace) =>
        {
            (format!("{scheme}://"), after)
        }
        _ => (String::new(), value),
    };
    let authority_end = rest
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(authority_end);
    let clean_authority = match authority.rsplit_once('@') {
        Some((_, host_port)) => format!("***@{host_port}"),
        None => authority.to_string(),
    };
    format!("{kv_prefix}{scheme_prefix}{clean_authority}{tail}")
}

pub fn redact_proxy_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.contains('@') {
        return trimmed.to_string();
    }
    trimmed
        .split(';')
        .map(|segment| {
            let seg = segment.trim();
            if !seg.contains('@') {
                return seg.to_string();
            }
            seg.split_whitespace()
                .map(redact_single_proxy_token)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join(";")
}

pub fn parse_proxy_bypass_list(raw: &str) -> Vec<String> {
    raw.split(|c| c == ';' || c == ',' || c == ' ')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

pub fn host_matches_bypass(host: &str, port: u16, bypass: &[String]) -> bool {
    if bypass.is_empty() {
        return false;
    }
    let clean = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if clean.is_empty() {
        return false;
    }
    let is_loopback = clean == "localhost"
        || clean
            .parse::<IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false);
    let is_short_local = !clean.contains('.') && clean.parse::<IpAddr>().is_err();

    for rule in bypass {
        let r_owned = rule.trim().to_ascii_lowercase();
        let r = r_owned.as_str();
        if r.is_empty() {
            continue;
        }
        if r == "*" {
            return true;
        }
        if r == "<local>" {
            if is_short_local || is_loopback {
                return true;
            }
            continue;
        }
        if r == "<-loopback>" {
            continue;
        }
        // Strip optional scheme prefix like `http://` or `https://`
        let r_clean = r
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or(r)
            .trim_end_matches('/');

        // Optional `:port` suffix in bypass rule (preserving bracketed `[::1]` and bare IPv6 literals)
        let (raw_pattern, rule_port) = if let Some(rest) = r_clean.strip_prefix('[') {
            if let Some((bracket_host, after)) = rest.split_once(']') {
                let parsed_port = after
                    .strip_prefix(':')
                    .and_then(|p| p.parse::<u16>().ok());
                if after.is_empty() || parsed_port.is_some() {
                    (bracket_host, parsed_port)
                } else {
                    (r_clean, None)
                }
            } else {
                (r_clean, None)
            }
        } else if r_clean.parse::<IpAddr>().is_ok() {
            (r_clean, None)
        } else if let Some((h, p)) = r_clean.rsplit_once(':') {
            if !h.contains(':') {
                if let Ok(parsed_p) = p.parse::<u16>() {
                    (h, Some(parsed_p))
                } else {
                    (r_clean, None)
                }
            } else {
                (r_clean, None)
            }
        } else {
            (r_clean, None)
        };
        let pattern = raw_pattern.trim_end_matches('.');
        if let Some(rp) = rule_port {
            if rp != port {
                continue;
            }
        }
        if pattern == clean
            || matches!(
                (pattern.parse::<IpAddr>(), clean.parse::<IpAddr>()),
                (Ok(a), Ok(b)) if a == b
            )
        {
            return true;
        }
        if let Some(suffix) = pattern.strip_prefix("*.") {
            if clean == suffix || clean.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if let Some(suffix) = pattern.strip_prefix('.') {
            if clean == suffix || clean.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if let Some(prefix) = pattern.strip_suffix('*') {
            if !prefix.is_empty() && clean.starts_with(prefix) {
                return true;
            }
        }
    }
    false
}

/// Parses WinHTTP / PAC result strings such as:
/// - `"PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:1080; DIRECT"`
/// - `"127.0.0.1:7890 127.0.0.1:7891"` (WinHTTP space-delimited failover list)
/// - `"127.0.0.1:7890;socks=127.0.0.1:1080"`
/// - `"http=127.0.0.1:7890;https=127.0.0.1:7891"`
pub fn parse_pac_proxy_list(raw: &str) -> Vec<PacCandidate> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let push_unique = |out: &mut Vec<PacCandidate>, cand: PacCandidate| {
        if !out.contains(&cand) {
            out.push(cand);
        }
    };

    let parse_kv_or_endpoint = |token: &str| -> Option<PacCandidate> {
        if let Some((k, v)) = token.split_once('=') {
            let key = k.trim();
            if !key.contains("://") && !key.contains('@') {
                let val = v.trim();
                let default_scheme = match key.to_ascii_lowercase().as_str() {
                    "https" | "http" => UpstreamProxyScheme::Http,
                    "socks" | "socks5" | "socks5h" => UpstreamProxyScheme::Socks5,
                    _ => return None,
                };
                return parse_single_proxy_endpoint(val, default_scheme).map(PacCandidate::Proxy);
            }
        }
        parse_single_proxy_endpoint(token, UpstreamProxyScheme::Http).map(PacCandidate::Proxy)
    };

    let mut out = Vec::new();
    let mut deferred_http_fallback = Vec::new();
    for entry in trimmed.split(';') {
        let item = entry.trim();
        if item.is_empty() {
            continue;
        }
        let tokens: Vec<&str> = item.split_whitespace().collect();
        if tokens.is_empty() {
            continue;
        }
        let mut idx = 0usize;
        while idx < tokens.len() {
            let first = tokens[idx];
            match first.to_ascii_uppercase().as_str() {
                "DIRECT" => {
                    push_unique(&mut out, PacCandidate::Direct);
                    idx += 1;
                }
                "PROXY" | "HTTP" | "HTTPS" => {
                    if let Some(ep) = tokens.get(idx + 1) {
                        if let Some(p) = parse_single_proxy_endpoint(ep, UpstreamProxyScheme::Http) {
                            push_unique(&mut out, PacCandidate::Proxy(p));
                        }
                        idx += 2;
                    } else {
                        idx += 1;
                    }
                }
                "SOCKS" | "SOCKS5" | "SOCKS5H" => {
                    if let Some(ep) = tokens.get(idx + 1) {
                        if let Some(p) = parse_single_proxy_endpoint(ep, UpstreamProxyScheme::Socks5)
                        {
                            push_unique(&mut out, PacCandidate::Proxy(p));
                        }
                        idx += 2;
                    } else {
                        idx += 1;
                    }
                }
                _ => {
                    // Preserve `https=` priority ahead of `http=` when WinHTTP emits `http=...;https=...`
                    // while still keeping `http=` as a failover candidate!
                    let is_http_only_kv = first
                        .split_once('=')
                        .map(|(k, _)| k.trim().eq_ignore_ascii_case("http"))
                        .unwrap_or(false);
                    if let Some(cand) = parse_kv_or_endpoint(first) {
                        if is_http_only_kv && trimmed.to_ascii_lowercase().contains("https=") {
                            push_unique(&mut deferred_http_fallback, cand);
                        } else {
                            push_unique(&mut out, cand);
                        }
                    }
                    idx += 1;
                }
            }
        }
    }
    for cand in deferred_http_fallback {
        push_unique(&mut out, cand);
    }
    out
}

/// Returns `true` ONLY for forum/CDN origins where SNI ECH bypass is required.
/// Critically, `challenges.cloudflare.com` and third-party domains are NEVER MITM'd —
/// they use transparent physical-socket TCP tunneling so WebView Turnstile remains intact.
pub fn should_mitm_host(host: &str) -> bool {
    let h = normalize_host(host);
    h == "linux.do"
        || h.ends_with(".linux.do")
        || h == "ldstatic.com"
        || h.ends_with(".ldstatic.com")
        || h == "idcflare.com"
        || h.ends_with(".idcflare.com")
}

// A recent observation for the Windows forum tunnel. This is diagnostic only:
// never use it to change route, repeat a request or decide that a user is logged out.
#[cfg(any(windows, test))]
mod forum_tunnel {
    use super::*;
    use std::time::Instant;

    struct Observation {
        generation: u64,
        started: Instant,
        stage: &'static str,
    }

    static LAST: parking_lot::Mutex<Option<Observation>> = parking_lot::Mutex::new(None);

    pub(super) fn begin(mode: &GatewayRouteMode, host: &str, port: u16) -> Option<Instant> {
        let GatewayRouteMode::SystemPassThroughSpec {
            spec: SystemProxySpec::Proxy { proxy, bypass },
        } = mode else { return None };
        if port != 443 || !host.eq_ignore_ascii_case("linux.do")
            || proxy.scheme != UpstreamProxyScheme::Http
            || !proxy.as_socket_addr().is_some_and(|addr| addr.ip().is_loopback())
            || host_matches_bypass(host, port, bypass)
        {
            return None;
        }
        let mut last = LAST.lock();
        let started = Instant::now();
        *last = Some(Observation { generation: net_bind::network_gen(), started, stage: "connecting" });
        Some(started)
    }

    pub(super) fn update(attempt: Option<Instant>, stage: &'static str) {
        let Some(started) = attempt else { return };
        if let Some(last) = LAST.lock().as_mut().filter(|last| last.started == started) {
            last.stage = stage;
        }
    }

    pub(super) fn recent() -> Option<&'static str> {
        LAST.lock().as_ref().filter(|last| {
            last.generation == net_bind::network_gen() && last.started.elapsed() < Duration::from_secs(20)
        }).map(|last| last.stage)
    }
}

#[cfg(any(windows, test))]
pub fn recent_forum_proxy_stage() -> Option<&'static str> {
    forum_tunnel::recent()
}

// Cross-platform recent observation for Turnstile challenge tunnels (`challenges.cloudflare.com`).
// Diagnostic and stall-guidance only; valid across EchDirect and system proxy/TUN pass-through.
mod challenge_tunnel {
    use super::*;
    use std::time::Instant;

    struct Observation {
        generation: u64,
        started: Instant,
        stage: &'static str,
    }

    static LAST: parking_lot::Mutex<Option<Observation>> = parking_lot::Mutex::new(None);

    pub(super) fn is_challenge_host(host: &str) -> bool {
        let clean = crate::ca::normalize_host(host);
        clean == "challenges.cloudflare.com"
    }

    pub(super) fn begin(host: &str, port: u16) -> Option<Instant> {
        if port != 443 || !is_challenge_host(host) {
            return None;
        }
        let mut last = LAST.lock();
        let started = Instant::now();
        *last = Some(Observation {
            generation: net_bind::network_gen(),
            started,
            stage: "connecting",
        });
        Some(started)
    }

    pub(super) fn update(attempt: Option<Instant>, stage: &'static str) {
        let Some(started) = attempt else { return };
        if let Some(last) = LAST.lock().as_mut().filter(|last| last.started == started) {
            last.stage = stage;
        }
    }

    pub(super) fn recent() -> Option<&'static str> {
        LAST.lock()
            .as_ref()
            .filter(|last| {
                last.generation == net_bind::network_gen()
                    && last.started.elapsed() < Duration::from_secs(45)
            })
            .map(|last| last.stage)
    }

    #[cfg(test)]
    pub(super) fn clear_for_test() {
        *LAST.lock() = None;
    }
}

pub fn recent_challenge_tunnel_stage() -> Option<&'static str> {
    challenge_tunnel::recent()
}

pub struct GatewayServer {
    pub listen_port: u16,
    pub ca: Arc<CaAuthority>,
    pub doh: Arc<DohResolver>,
    route_mode: Arc<RwLock<GatewayRouteMode>>,
    route_epoch: Arc<tokio::sync::watch::Sender<u64>>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl GatewayServer {
    pub fn start_on_runtime(
        rt: &tokio::runtime::Handle,
        ca: Arc<CaAuthority>,
        doh: Arc<DohResolver>,
        upstream: Arc<UpstreamPool>,
    ) -> Result<Self, String> {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("bind 127.0.0.1:0: {e}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|e| format!("set_nonblocking: {e}"))?;
        let listen_port = std_listener
            .local_addr()
            .map_err(|e| format!("local_addr: {e}"))?
            .port();
        let _enter = rt.enter();
        let listener = TcpListener::from_std(std_listener)
            .map_err(|e| format!("TcpListener::from_std: {e}"))?;
        let (tx, mut rx) = oneshot::channel::<()>();
        let route_mode = Arc::new(RwLock::new(GatewayRouteMode::EchDirect));
        let (route_epoch_tx, _route_epoch_rx) = tokio::sync::watch::channel(0u64);
        let route_epoch = Arc::new(route_epoch_tx);

        let ca_clone = Arc::clone(&ca);
        let doh_clone = Arc::clone(&doh);
        let upstream_clone = Arc::clone(&upstream);
        let mode_clone = Arc::clone(&route_mode);
        let epoch_clone = Arc::clone(&route_epoch);

        rt.spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => {
                        break;
                    }
                    accept_res = listener.accept() => {
                        let Ok((client_stream, _peer)) = accept_res else {
                            continue;
                        };
                        let _ = client_stream.set_nodelay(true);
                        let ca_req = Arc::clone(&ca_clone);
                        let doh_req = Arc::clone(&doh_clone);
                        let up_req = Arc::clone(&upstream_clone);
                        let mode_req = Arc::clone(&mode_clone);
                        let route_rx = epoch_clone.subscribe();
                        tokio::spawn(async move {
                            let _ = handle_proxy_client(
                                client_stream,
                                ca_req,
                                doh_req,
                                up_req,
                                mode_req,
                                route_rx,
                                listen_port,
                            )
                            .await;
                        });
                    }
                }
            }
        });

        Ok(Self {
            listen_port,
            ca,
            doh,
            route_mode,
            route_epoch,
            shutdown_tx: Some(tx),
        })
    }

    pub async fn start(
        ca: Arc<CaAuthority>,
        doh: Arc<DohResolver>,
        upstream: Arc<UpstreamPool>,
    ) -> Result<Self, String> {
        Self::start_on_runtime(&tokio::runtime::Handle::current(), ca, doh, upstream)
    }

    pub fn set_route_mode(&self, mode: GatewayRouteMode) {
        let mut guard = self.route_mode.write();
        if *guard != mode {
            *guard = mode;
            self.route_epoch.send_modify(|epoch| *epoch = epoch.wrapping_add(1));
        }
    }

    pub fn abort_active_tunnels(&self) {
        self.route_epoch.send_modify(|epoch| *epoch = epoch.wrapping_add(1));
    }

    pub fn route_mode(&self) -> GatewayRouteMode {
        self.route_mode.read().clone()
    }

    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

const PROXY_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_PROXY_LINE_BYTES: usize = 8192;
const MAX_PROXY_HEADER_COUNT: usize = 128;
const MAX_PROXY_TOTAL_HEADER_BYTES: usize = 65_536;

#[derive(Debug, PartialEq, Eq)]
enum ProxyHeaderReadError {
    Timeout,
    LineTooLong,
    TooManyHeaders,
    BadRequest,
    Io(String),
}

async fn read_line_bounded<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, ProxyHeaderReadError> {
    let mut buf = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|e| ProxyHeaderReadError::Io(e.to_string()))?;
        if available.is_empty() {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Ok(Some(buf))
            };
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len() + take > max_bytes {
                return Err(ProxyHeaderReadError::LineTooLong);
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            return Ok(Some(buf));
        }
        let avail_len = available.len();
        if buf.len() + avail_len > max_bytes {
            return Err(ProxyHeaderReadError::LineTooLong);
        }
        buf.extend_from_slice(available);
        reader.consume(avail_len);
    }
}

async fn read_bounded_proxy_request_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    header_timeout: Duration,
    max_line_bytes: usize,
    max_headers: usize,
    max_total_bytes: usize,
) -> Result<Option<String>, ProxyHeaderReadError> {
    timeout(header_timeout, async {
        let Some(first_line_bytes) = read_line_bounded(reader, max_line_bytes).await? else {
            return Ok(None);
        };
        if !first_line_bytes.ends_with(b"\n") {
            return Err(ProxyHeaderReadError::BadRequest);
        }
        let mut total_bytes = first_line_bytes.len();
        if total_bytes > max_total_bytes {
            return Err(ProxyHeaderReadError::LineTooLong);
        }
        let request_line =
            String::from_utf8(first_line_bytes).map_err(|_| ProxyHeaderReadError::BadRequest)?;
        let mut header_count = 0usize;
        loop {
            let Some(hdr_bytes) = read_line_bounded(reader, max_line_bytes).await? else {
                return Err(ProxyHeaderReadError::BadRequest);
            };
            if !hdr_bytes.ends_with(b"\n") {
                return Err(ProxyHeaderReadError::BadRequest);
            }
            total_bytes = total_bytes.saturating_add(hdr_bytes.len());
            if total_bytes > max_total_bytes {
                return Err(ProxyHeaderReadError::LineTooLong);
            }
            if hdr_bytes == b"\r\n" || hdr_bytes == b"\n" {
                break;
            }
            header_count += 1;
            if header_count > max_headers {
                return Err(ProxyHeaderReadError::TooManyHeaders);
            }
        }
        Ok(Some(request_line))
    })
    .await
    .map_err(|_| ProxyHeaderReadError::Timeout)?
}

async fn handle_proxy_client(
    stream: TcpStream,
    ca: Arc<CaAuthority>,
    doh: Arc<DohResolver>,
    upstream: Arc<UpstreamPool>,
    route_mode: Arc<RwLock<GatewayRouteMode>>,
    mut route_rx: tokio::sync::watch::Receiver<u64>,
    listen_port: u16,
) -> Result<(), String> {
    let mut reader = BufReader::new(stream);
    let request_line = match read_bounded_proxy_request_line(
        &mut reader,
        PROXY_HEADER_READ_TIMEOUT,
        MAX_PROXY_LINE_BYTES,
        MAX_PROXY_HEADER_COUNT,
        MAX_PROXY_TOTAL_HEADER_BYTES,
    )
    .await
    {
        Ok(Some(line)) => line,
        Ok(None) => return Ok(()),
        Err(ProxyHeaderReadError::LineTooLong | ProxyHeaderReadError::TooManyHeaders) => {
            let mut client_stream = reader.into_inner();
            let _ = client_stream
                .write_all(
                    b"HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n",
                )
                .await;
            return Ok(());
        }
        Err(ProxyHeaderReadError::BadRequest) => {
            let mut client_stream = reader.into_inner();
            let _ = client_stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        }
        Err(ProxyHeaderReadError::Timeout) => {
            let mut client_stream = reader.into_inner();
            let _ = client_stream
                .write_all(b"HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        }
        Err(ProxyHeaderReadError::Io(e)) => return Err(format!("read connect headers: {e}")),
    };

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let authority = parts.next().unwrap_or("");

    let mut client_stream = reader.into_inner();
    if !method.eq_ignore_ascii_case("CONNECT") {
        let _ = client_stream
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    }

    let (host, port) = split_authority(authority);
    if host.is_empty() {
        let _ = client_stream
            .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    }

    let mode_now = route_mode.read().clone();
    if mode_now.uses_local_tls_mitm() && port == 443 && should_mitm_host(&host) {
        let leaf = ca.leaf_for_host(&host)?;
        client_stream
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await
            .map_err(|e| format!("write connect ok: {e}"))?;
        let _ = client_stream.flush().await;

        let mut acceptor_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server())
            .map_err(|e| format!("acceptor builder: {e}"))?;
        acceptor_builder
            .set_certificate(&leaf.cert)
            .map_err(|e| format!("set leaf cert: {e}"))?;
        let _ = acceptor_builder.add_extra_chain_cert(ca.root_cert().clone());
        acceptor_builder
            .set_private_key(&leaf.key)
            .map_err(|e| format!("set leaf key: {e}"))?;
        acceptor_builder
            .check_private_key()
            .map_err(|e| format!("check key: {e}"))?;
        acceptor_builder.set_alpn_select_callback(|_ssl, client_protos| {
            // Prefer h2 when offered, fall back cleanly to http/1.1.
            let mut idx = 0usize;
            let mut offers_h2 = false;
            let mut offers_h1 = false;
            while idx < client_protos.len() {
                let len = client_protos[idx] as usize;
                idx += 1;
                if idx + len > client_protos.len() {
                    break;
                }
                let proto = &client_protos[idx..idx + len];
                if proto == b"h2" {
                    offers_h2 = true;
                } else if proto == b"http/1.1" {
                    offers_h1 = true;
                }
                idx += len;
            }
            if offers_h2 {
                // Find exact slice inside `client_protos` for "h2".
                let mut p = 0usize;
                while p < client_protos.len() {
                    let len = client_protos[p] as usize;
                    p += 1;
                    if p + len <= client_protos.len() && &client_protos[p..p + len] == b"h2" {
                        return Ok(&client_protos[p..p + len]);
                    }
                    p += len;
                }
            }
            if offers_h1 {
                let mut p = 0usize;
                while p < client_protos.len() {
                    let len = client_protos[p] as usize;
                    p += 1;
                    if p + len <= client_protos.len() && &client_protos[p..p + len] == b"http/1.1" {
                        return Ok(&client_protos[p..p + len]);
                    }
                    p += len;
                }
            }
            Err(AlpnError::NOACK)
        });
        let acceptor = acceptor_builder.build();
        let ssl = Ssl::new(acceptor.context()).map_err(|e| format!("server ssl new: {e}"))?;
        let mut tls = SslStream::new(ssl, client_stream).map_err(|e| format!("server wrap: {e}"))?;
        Pin::new(&mut tls)
            .accept()
            .await
            .map_err(|e| format!("local tls accept ({host}): {e}"))?;

        let host_arc: Arc<str> = Arc::from(host.as_str());
        let route_mode_for_service = Arc::clone(&route_mode);
        let service = service_fn(move |req: Request<Incoming>| {
            let host_inner = Arc::clone(&host_arc);
            let up_inner = Arc::clone(&upstream);
            let req_mode = route_mode_for_service.read().clone();
            async move {
                let send_res = match req_mode {
                    GatewayRouteMode::SystemTlsBridge { http_proxy }
                    | GatewayRouteMode::SystemPassThrough { http_proxy } => {
                        up_inner
                            .send_request_via_system(&host_inner, req, http_proxy, listen_port)
                            .await
                    }
                    GatewayRouteMode::SystemPassThroughSpec { spec } => {
                        up_inner
                            .send_request_via_system_spec(&host_inner, req, spec, listen_port)
                            .await
                    }
                    GatewayRouteMode::EchDirect => up_inner.send_request(&host_inner, req).await,
                };
                let res = match send_res {
                    Ok(resp) => resp,
                    Err(err_msg) => {
                        let body: BoxRespBody = Full::new(Bytes::from(err_msg))
                            .map_err(|never| match never {})
                            .boxed();
                        Response::builder()
                            .status(StatusCode::BAD_GATEWAY)
                            .header("content-type", "text/plain; charset=utf-8")
                            .body(body)
                            .unwrap_or_else(|_| Response::new(Full::new(Bytes::new()).map_err(|n| match n {}).boxed()))
                    }
                };
                Ok::<_, std::convert::Infallible>(res)
            }
        });

        let io = TokioIo::new(tls);
        let builder = auto::Builder::new(TokioExecutor::new());
        let conn = builder.serve_connection(io, service);
        tokio::pin!(conn);
        // MITM `service_fn` re-reads `route_mode` per request (so persistent local H2 sessions on
        // Linux `SystemTlsBridge <-> EchDirect` switch upstream routes seamlessly). Only close the
        // local MITM connection when switching away from local TLS MITM into `SystemPassThrough*`.
        loop {
            tokio::select! {
                _ = &mut conn => break,
                changed = route_rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    if !route_mode.read().uses_local_tls_mitm() {
                        conn.as_mut().graceful_shutdown();
                        let _ = timeout(Duration::from_millis(500), &mut conn).await;
                        break;
                    }
                }
            }
        }
        Ok(())
    } else {
        // Transparent tunnel pass-through: either Turnstile/third-party host or SystemPassThrough mode.
        #[cfg(any(windows, test))]
        let attempt = forum_tunnel::begin(&mode_now, &host, port);
        let challenge_attempt = challenge_tunnel::begin(&host, port);
        let is_ech_direct = matches!(mode_now, GatewayRouteMode::EchDirect);
        let remote = match mode_now {
            GatewayRouteMode::SystemPassThrough { http_proxy }
            | GatewayRouteMode::SystemTlsBridge { http_proxy } => {
                connect_passthrough_target(&host, port, http_proxy, listen_port).await
            }
            GatewayRouteMode::SystemPassThroughSpec { spec } => {
                connect_passthrough_with_spec(&host, port, &spec, listen_port).await
            }
            GatewayRouteMode::EchDirect => connect_tunnel_target(&doh, &host, port).await?,
        };
        let mut remote_stream = match remote {
            Ok(s) => s,
            Err(err_msg) => {
                let fail_stage = if err_msg.starts_with("upstream proxy rejected CONNECT:") {
                    "connect_rejected"
                } else if err_msg.contains("timeout") {
                    "connect_timeout"
                } else {
                    "connect_failed"
                };
                #[cfg(any(windows, test))]
                forum_tunnel::update(attempt, fail_stage);
                challenge_tunnel::update(challenge_attempt, fail_stage);
                let _ = client_stream
                    .write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
                    .await;
                return Err(err_msg);
            }
        };
        let peer_v4 = remote_stream
            .peer_addr()
            .ok()
            .and_then(|a| match a.ip() {
                IpAddr::V4(v4) => Some(v4),
                IpAddr::V6(_) => None,
            });
        client_stream
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await
            .map_err(|e| format!("write tunnel connect ok: {e}"))?;
        let _ = client_stream.flush().await;
        #[cfg(any(windows, test))]
        forum_tunnel::update(attempt, "established");
        challenge_tunnel::update(challenge_attempt, "established");
        let copy_outcome = tokio::select! {
            res = tokio::io::copy_bidirectional(&mut client_stream, &mut remote_stream) => Some(res),
            _ = route_rx.changed() => None,
        };
        let Some(_result) = copy_outcome else {
            let _ = client_stream.shutdown().await;
            let _ = remote_stream.shutdown().await;
            return Ok(());
        };
        let final_stage = match _result {
            Ok((0, _)) => "unused",
            Ok((_, 0)) => "closed_before_reply",
            Ok(_) => "exchanged",
            Err(_) => "io_error",
        };
        #[cfg(any(windows, test))]
        forum_tunnel::update(attempt, final_stage);
        challenge_tunnel::update(challenge_attempt, final_stage);
        // If an EchDirect transparent tunnel accepted TCP SYN-ACK but dropped/reset before replying
        // to the client's TLS ClientHello (down > 0, up == 0) or errored out, rotate that blackholed
        // Anycast IP to the back of host_cache so the next Turnstile retry picks a healthy edge.
        if is_ech_direct
            && matches!(final_stage, "closed_before_reply" | "io_error")
        {
            if let Some(failed_v4) = peer_v4 {
                doh.rotate_host_cache_ip(&host, failed_v4);
            }
        }
        Ok(())
    }
}

pub(crate) async fn connect_passthrough_target(
    host: &str,
    port: u16,
    http_proxy: Option<SocketAddr>,
    listen_port: u16,
) -> Result<TcpStream, String> {
    if let Some(proxy_addr) = http_proxy {
        if !(proxy_addr.ip().is_loopback() && proxy_addr.port() == listen_port) {
            return tunnel_via_upstream_http_proxy(proxy_addr, host, port, None).await;
        }
    }
    connect_direct_tcp(host, port).await
}

pub(crate) async fn connect_passthrough_with_spec(
    host: &str,
    port: u16,
    spec: &SystemProxySpec,
    listen_port: u16,
) -> Result<TcpStream, String> {
    match spec {
        SystemProxySpec::Direct => connect_direct_tcp(host, port).await,
        SystemProxySpec::Proxy { proxy, bypass } => {
            if host_matches_bypass(host, port, bypass) {
                return connect_direct_tcp(host, port).await;
            }
            tunnel_via_upstream_proxy_spec(proxy, host, port, listen_port).await
        }
        SystemProxySpec::WindowsPac {
            pac_url,
            fallback_proxy,
            bypass,
        } => {
            // Evaluate PAC FIRST: Windows `ProxyOverride` (`bypass`) applies only to manual `ProxyServer`
            // fallback, never ahead of `AutoConfigURL` PAC evaluation.
            match resolve_pac_candidates(pac_url, host, port).await {
                Ok(candidates) if !candidates.is_empty() => {
                    let mut last_err = format!("PAC candidates failed for {host}:{port}");
                    for candidate in candidates {
                        match candidate {
                            PacCandidate::Direct => {
                                match connect_direct_tcp(host, port).await {
                                    Ok(s) => return Ok(s),
                                    Err(e) => last_err = e,
                                }
                            }
                            PacCandidate::Proxy(p) => {
                                match tunnel_via_upstream_proxy_spec(&p, host, port, listen_port)
                                    .await
                                {
                                    Ok(s) => return Ok(s),
                                    Err(e) => last_err = e,
                                }
                            }
                        }
                    }
                    Err(last_err)
                }
                Ok(_) => {
                    if let Some(fb) = fallback_proxy {
                        if host_matches_bypass(host, port, bypass) {
                            return connect_direct_tcp(host, port).await;
                        }
                        tunnel_via_upstream_proxy_spec(fb, host, port, listen_port).await
                    } else {
                        Err(format!(
                            "PAC ({}) returned no usable proxy candidates for {host}:{port}",
                            redact_proxy_string(pac_url)
                        ))
                    }
                }
                Err(e) => {
                    if let Some(fb) = fallback_proxy {
                        if host_matches_bypass(host, port, bypass) {
                            return connect_direct_tcp(host, port).await;
                        }
                        tunnel_via_upstream_proxy_spec(fb, host, port, listen_port).await
                    } else {
                        Err(e)
                    }
                }
            }
        }
        SystemProxySpec::Unresolvable(reason) => Err(format!(
            "system proxy configured but unsupported/unresolvable ({reason}); refusing direct TCP bypass"
        )),
    }
}

async fn connect_direct_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    let resolved = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("passthrough dns failed for {host}:{port}: {e}"))?;
    // Happy Eyeballs: prefer IPv4 candidates first and stagger concurrent attempts by 250ms
    // so broken IPv6 routes on Windows/Linux never add 5–10s serial timeouts.
    let mut v4_addrs: Vec<SocketAddr> = Vec::new();
    let mut v6_addrs: Vec<SocketAddr> = Vec::new();
    for addr in resolved {
        if addr.is_ipv4() {
            if !v4_addrs.contains(&addr) {
                v4_addrs.push(addr);
            }
        } else if !v6_addrs.contains(&addr) {
            v6_addrs.push(addr);
        }
    }
    let mut ordered: Vec<SocketAddr> = Vec::with_capacity(4);
    for addr in v4_addrs.into_iter().chain(v6_addrs.into_iter()) {
        if ordered.len() >= 4 {
            break;
        }
        ordered.push(addr);
    }
    if ordered.is_empty() {
        return Err(format!("passthrough dns yielded no addresses for {host}:{port}"));
    }
    let mut set = tokio::task::JoinSet::new();
    let mut last_err = format!("passthrough connect failed for {host}:{port}");
    for (idx, addr) in ordered.into_iter().enumerate() {
        set.spawn(async move {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(250 * idx as u64)).await;
            }
            match timeout(Duration::from_millis(4000), TcpStream::connect(addr)).await {
                Ok(Ok(stream)) => {
                    let _ = stream.set_nodelay(true);
                    Ok(stream)
                }
                Ok(Err(e)) => Err(format!("passthrough connect {addr}: {e}")),
                Err(_) => Err(format!("passthrough connect timeout {addr}")),
            }
        });
    }
    while let Some(res) = set.join_next().await {
        match res {
            Ok(Ok(stream)) => {
                set.abort_all();
                return Ok(stream);
            }
            Ok(Err(e)) => last_err = e,
            Err(_) => {}
        }
    }
    Err(last_err)
}

async fn resolve_upstream_proxy_addrs(
    proxy: &UpstreamProxy,
    listen_port: u16,
) -> Result<(Vec<SocketAddr>, bool), String> {
    let mut skipped_self = false;
    let mut addrs = Vec::new();
    if let Ok(ip) = proxy.host.parse::<IpAddr>() {
        let addr = SocketAddr::new(ip, proxy.port);
        if ip.is_loopback() && proxy.port == listen_port {
            skipped_self = true;
        } else {
            addrs.push(addr);
        }
        return Ok((addrs, skipped_self));
    }
    let resolved = tokio::net::lookup_host((proxy.host.as_str(), proxy.port))
        .await
        .map_err(|e| format!("upstream proxy dns failed for {}: {e}", proxy.display_redacted()))?;
    for addr in resolved.take(4) {
        if addr.ip().is_loopback() && addr.port() == listen_port {
            skipped_self = true;
            continue;
        }
        if !addrs.contains(&addr) {
            addrs.push(addr);
        }
    }
    Ok((addrs, skipped_self))
}

async fn tunnel_via_upstream_proxy_spec(
    proxy: &UpstreamProxy,
    host: &str,
    port: u16,
    listen_port: u16,
) -> Result<TcpStream, String> {
    let (addrs, skipped_self) = resolve_upstream_proxy_addrs(proxy, listen_port).await?;
    if addrs.is_empty() {
        if skipped_self {
            return connect_direct_tcp(host, port).await;
        }
        return Err(format!(
            "upstream proxy {} resolved to no addresses",
            proxy.display_redacted()
        ));
    }
    let creds = proxy
        .username
        .as_deref()
        .map(|u| (u, proxy.password.as_deref().unwrap_or("")));
    let mut last_err = format!("upstream proxy {} connect failed", proxy.display_redacted());
    for addr in addrs {
        let res = match proxy.scheme {
            UpstreamProxyScheme::Http => {
                tunnel_via_upstream_http_proxy(addr, host, port, creds).await
            }
            UpstreamProxyScheme::Socks5 => {
                tunnel_via_upstream_socks5_proxy(addr, host, port, creds).await
            }
        };
        match res {
            Ok(stream) => return Ok(stream),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn tunnel_via_upstream_http_proxy(
    proxy_addr: SocketAddr,
    host: &str,
    port: u16,
    creds: Option<(&str, &str)>,
) -> Result<TcpStream, String> {
    // Keep the old per-read limit on other transports. A Windows loopback HTTP
    // proxy can defer 200 until its upstream is connected. Bound the *whole*
    // handshake, well inside the existing 12s document window. Never retry it.
    let deadline = (cfg!(windows) && proxy_addr.ip().is_loopback())
        .then(|| tokio::time::Instant::now() + WINDOWS_CONNECT_BUDGET);
    tunnel_http_with_deadline(proxy_addr, host, port, creds, deadline).await
}

const WINDOWS_CONNECT_BUDGET: Duration = Duration::from_secs(9);

async fn tunnel_http_with_deadline(
    proxy_addr: SocketAddr,
    host: &str,
    port: u16,
    creds: Option<(&str, &str)>,
    deadline: Option<tokio::time::Instant>,
) -> Result<TcpStream, String> {
    let mut stream = timeout(Duration::from_millis(2500), TcpStream::connect(proxy_addr))
        .await
        .map_err(|_| format!("upstream proxy {proxy_addr} timeout"))?
        .map_err(|e| format!("upstream proxy {proxy_addr} connect: {e}"))?;
    let _ = stream.set_nodelay(true);
    let authority = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let auth_header = if let Some((user, pass)) = creds {
        let token = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
        format!("Proxy-Authorization: Basic {token}\r\n")
    } else {
        String::new()
    };
    let req = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n{auth_header}Proxy-Connection: keep-alive\r\n\r\n"
    );
    timeout(Duration::from_millis(2500), stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| "upstream proxy write timeout".to_string())?
        .map_err(|e| format!("upstream proxy write: {e}"))?;
    let _ = stream.flush().await;

    let mut hdr_buf = Vec::with_capacity(256);
    let mut one = [0u8; 1];
    let mut found_end = false;
    while hdr_buf.len() < 4096 {
        let until = deadline.unwrap_or_else(|| tokio::time::Instant::now() + Duration::from_secs(6));
        let n = tokio::time::timeout_at(until, stream.read(&mut one))
            .await
            .map_err(|_| "upstream proxy header timeout".to_string())?
            .map_err(|e| format!("upstream proxy read: {e}"))?;
        if n == 0 {
            return Err("upstream proxy EOF before CONNECT response".to_string());
        }
        hdr_buf.push(one[0]);
        if hdr_buf.ends_with(b"\r\n\r\n") || hdr_buf.ends_with(b"\n\n") {
            found_end = true;
            break;
        }
    }
    if !found_end {
        return Err("upstream proxy CONNECT response headers exceeded 4096 bytes".to_string());
    }
    let head = String::from_utf8_lossy(&hdr_buf);
    let first_line = head.lines().next().unwrap_or("");
    let status_ok = first_line
        .split_whitespace()
        .nth(1)
        .map(|code| code == "200")
        .unwrap_or(false);
    if status_ok {
        Ok(stream)
    } else {
        Err(format!("upstream proxy rejected CONNECT: {first_line}"))
    }
}

async fn tunnel_via_upstream_socks5_proxy(
    proxy_addr: SocketAddr,
    host: &str,
    port: u16,
    creds: Option<(&str, &str)>,
) -> Result<TcpStream, String> {
    let mut stream = timeout(Duration::from_millis(2500), TcpStream::connect(proxy_addr))
        .await
        .map_err(|_| format!("socks5 proxy {proxy_addr} timeout"))?
        .map_err(|e| format!("socks5 proxy {proxy_addr} connect: {e}"))?;
    let _ = stream.set_nodelay(true);

    // 1. Greeting: offer NO AUTH (0x00), and USERNAME/PASSWORD (0x02) if credentials exist.
    let greeting: Vec<u8> = if creds.is_some() {
        vec![0x05, 0x02, 0x00, 0x02]
    } else {
        vec![0x05, 0x01, 0x00]
    };
    timeout(Duration::from_millis(2500), stream.write_all(&greeting))
        .await
        .map_err(|_| "socks5 greeting write timeout".to_string())?
        .map_err(|e| format!("socks5 greeting write: {e}"))?;

    let mut method_resp = [0u8; 2];
    timeout(Duration::from_millis(2500), stream.read_exact(&mut method_resp))
        .await
        .map_err(|_| "socks5 greeting read timeout".to_string())?
        .map_err(|e| format!("socks5 greeting read: {e}"))?;
    if method_resp[0] != 0x05 {
        return Err(format!("socks5 invalid version: {}", method_resp[0]));
    }
    match method_resp[1] {
        0x00 => {}
        0x02 => {
            let (user, pass) = creds
                .ok_or_else(|| "socks5 proxy requested auth without credentials".to_string())?;
            let u = user.as_bytes();
            let p = pass.as_bytes();
            if u.len() > 255 || p.len() > 255 {
                return Err("socks5 credentials exceed 255 bytes".to_string());
            }
            let mut auth_req = Vec::with_capacity(3 + u.len() + p.len());
            auth_req.push(0x01);
            auth_req.push(u.len() as u8);
            auth_req.extend_from_slice(u);
            auth_req.push(p.len() as u8);
            auth_req.extend_from_slice(p);
            timeout(Duration::from_millis(2500), stream.write_all(&auth_req))
                .await
                .map_err(|_| "socks5 auth write timeout".to_string())?
                .map_err(|e| format!("socks5 auth write: {e}"))?;
            let mut auth_resp = [0u8; 2];
            timeout(Duration::from_millis(2500), stream.read_exact(&mut auth_resp))
                .await
                .map_err(|_| "socks5 auth read timeout".to_string())?
                .map_err(|e| format!("socks5 auth read: {e}"))?;
            if auth_resp[0] != 0x01 || auth_resp[1] != 0x00 {
                return Err("socks5 authentication failed".to_string());
            }
        }
        other => {
            return Err(format!("socks5 proxy rejected auth methods (0x{other:02x})"));
        }
    }

    // 2. CONNECT request (remote DNS via ATYP=0x03 for hostnames to avoid local DNS leak).
    let mut req = Vec::with_capacity(6 + host.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00]);
    if let Ok(ip) = host.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                req.push(0x01);
                req.extend_from_slice(&v4.octets());
            }
            IpAddr::V6(v6) => {
                req.push(0x04);
                req.extend_from_slice(&v6.octets());
            }
        }
    } else {
        let hb = host.as_bytes();
        if hb.is_empty() || hb.len() > 255 {
            return Err(format!("socks5 invalid target hostname: {host}"));
        }
        req.push(0x03);
        req.push(hb.len() as u8);
        req.extend_from_slice(hb);
    }
    req.extend_from_slice(&port.to_be_bytes());

    timeout(Duration::from_millis(2500), stream.write_all(&req))
        .await
        .map_err(|_| "socks5 connect write timeout".to_string())?
        .map_err(|e| format!("socks5 connect write: {e}"))?;

    // 3. Read CONNECT reply header: VER, REP, RSV, ATYP
    let mut hdr = [0u8; 4];
    timeout(Duration::from_millis(6000), stream.read_exact(&mut hdr))
        .await
        .map_err(|_| "socks5 connect reply timeout".to_string())?
        .map_err(|e| format!("socks5 connect reply: {e}"))?;
    if hdr[0] != 0x05 {
        return Err(format!("socks5 invalid reply version: {}", hdr[0]));
    }
    if hdr[1] != 0x00 {
        return Err(format!("socks5 CONNECT failed with code 0x{:02x}", hdr[1]));
    }
    // Drain BND.ADDR + BND.PORT
    match hdr[3] {
        0x01 => {
            let mut skip = [0u8; 6];
            timeout(Duration::from_millis(2500), stream.read_exact(&mut skip))
                .await
                .map_err(|_| "socks5 reply addr timeout".to_string())?
                .map_err(|e| format!("socks5 reply addr: {e}"))?;
        }
        0x04 => {
            let mut skip = [0u8; 18];
            timeout(Duration::from_millis(2500), stream.read_exact(&mut skip))
                .await
                .map_err(|_| "socks5 reply addr timeout".to_string())?
                .map_err(|e| format!("socks5 reply addr: {e}"))?;
        }
        0x03 => {
            let mut len_b = [0u8; 1];
            timeout(Duration::from_millis(2500), stream.read_exact(&mut len_b))
                .await
                .map_err(|_| "socks5 reply domain len timeout".to_string())?
                .map_err(|e| format!("socks5 reply domain len: {e}"))?;
            let mut skip = vec![0u8; (len_b[0] as usize) + 2];
            timeout(Duration::from_millis(2500), stream.read_exact(&mut skip))
                .await
                .map_err(|_| "socks5 reply domain timeout".to_string())?
                .map_err(|e| format!("socks5 reply domain: {e}"))?;
        }
        atyp => {
            return Err(format!("socks5 unsupported reply atyp 0x{atyp:02x}"));
        }
    }
    Ok(stream)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct PacResolveCache {
    positive: parking_lot::Mutex<
        std::collections::HashMap<(u64, String, String, u16), (std::time::Instant, Vec<PacCandidate>)>,
    >,
    negative: parking_lot::Mutex<
        std::collections::HashMap<(u64, String), (std::time::Instant, String)>,
    >,
    inflight_locks: parking_lot::Mutex<
        std::collections::HashMap<(u64, String), Arc<tokio::sync::Mutex<()>>>,
    >,
    positive_ttl: Duration,
    negative_ttl: Duration,
    resolve_timeout: Duration,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl PacResolveCache {
    fn new(positive_ttl: Duration, negative_ttl: Duration, resolve_timeout: Duration) -> Self {
        Self {
            positive: parking_lot::Mutex::new(std::collections::HashMap::new()),
            negative: parking_lot::Mutex::new(std::collections::HashMap::new()),
            inflight_locks: parking_lot::Mutex::new(std::collections::HashMap::new()),
            positive_ttl,
            negative_ttl,
            resolve_timeout,
        }
    }

    fn check_cached(
        &self,
        net_gen: u64,
        pos_key: &(u64, String, String, u16),
        neg_key: &(u64, String),
    ) -> Option<Result<Vec<PacCandidate>, String>> {
        let now = std::time::Instant::now();
        {
            let mut pos = self.positive.lock();
            if let Some((ts, cached)) = pos.get(pos_key) {
                if now.duration_since(*ts) < self.positive_ttl {
                    return Some(Ok(cached.clone()));
                }
            }
            pos.retain(|(g, _, _, _), (ts, _)| {
                *g >= net_gen && now.duration_since(*ts) < self.positive_ttl
            });
        }
        {
            let mut neg = self.negative.lock();
            if let Some((ts, cached_err)) = neg.get(neg_key) {
                if now.duration_since(*ts) < self.negative_ttl {
                    return Some(Err(cached_err.clone()));
                }
            }
            neg.retain(|(g, _), (ts, _)| {
                *g >= net_gen && now.duration_since(*ts) < self.negative_ttl
            });
        }
        None
    }

    fn pac_mutex(&self, net_gen: u64, neg_key: &(u64, String)) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.inflight_locks.lock();
        if locks.len() >= 32 {
            locks.retain(|(g, _), lock| *g == net_gen && Arc::strong_count(lock) > 1);
        }
        Arc::clone(
            locks
                .entry(neg_key.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
        )
    }

    async fn resolve_with<F, Fut>(
        &self,
        net_gen: u64,
        pac_url: &str,
        host: &str,
        port: u16,
        resolver: F,
    ) -> Result<Vec<PacCandidate>, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<PacCandidate>, String>>,
    {
        let clean_host = normalize_host(host);
        let pos_key = (net_gen, pac_url.to_string(), clean_host, port);
        let neg_key = (net_gen, pac_url.to_string());
        if let Some(hit) = self.check_cached(net_gen, &pos_key, &neg_key) {
            return hit;
        }

        // Coalesce concurrent requests per `(net_gen, pac_url)` so a slow/broken PAC
        // never stampedes Tokio's blocking pool or launches duplicate WinHTTP calls.
        let lock = self.pac_mutex(net_gen, &neg_key);
        let _guard = lock.lock().await;

        if let Some(hit) = self.check_cached(net_gen, &pos_key, &neg_key) {
            return hit;
        }

        let outcome = match timeout(self.resolve_timeout, resolver()).await {
            Ok(res) => res,
            Err(_) => Err(format!(
                "WinHTTP PAC resolution timed out after {}ms for {}",
                self.resolve_timeout.as_millis(),
                redact_proxy_string(pac_url)
            )),
        };

        let now = std::time::Instant::now();
        match outcome {
            Ok(resolved) => {
                let mut pos = self.positive.lock();
                if pos.len() >= 128 {
                    pos.clear();
                }
                pos.insert(pos_key, (now, resolved.clone()));
                self.negative.lock().remove(&neg_key);
                Ok(resolved)
            }
            Err(err) => {
                let mut neg = self.negative.lock();
                if neg.len() >= 64 {
                    neg.clear();
                }
                neg.insert(neg_key, (now, err.clone()));
                Err(err)
            }
        }
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
unsafe fn decode_wide_ptr_bounded(ptr: *const u16, max_len: usize) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while len < max_len && *ptr.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
}

#[cfg(target_os = "windows")]
struct WinHttpSessionHandle(*mut std::ffi::c_void);

#[cfg(target_os = "windows")]
unsafe impl Send for WinHttpSessionHandle {}

#[cfg(target_os = "windows")]
static WINDOWS_PAC_CACHE: std::sync::OnceLock<PacResolveCache> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
static WINDOWS_PAC_SESSION: std::sync::OnceLock<
    parking_lot::Mutex<Option<(u64, WinHttpSessionHandle)>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
async fn resolve_pac_candidates(
    pac_url: &str,
    host: &str,
    port: u16,
) -> Result<Vec<PacCandidate>, String> {
    let net_gen = net_bind::network_gen();
    let clean_host = normalize_host(host);
    let cache = WINDOWS_PAC_CACHE.get_or_init(|| {
        PacResolveCache::new(
            Duration::from_secs(20),
            Duration::from_secs(10),
            Duration::from_secs(5),
        )
    });
    let pac = pac_url.to_string();
    let url_host = if clean_host.contains(':') && !clean_host.starts_with('[') {
        format!("[{clean_host}]")
    } else {
        clean_host
    };
    let target_url = if port == 80 {
        format!("http://{url_host}/")
    } else if port == 443 {
        format!("https://{url_host}/")
    } else {
        format!("https://{url_host}:{port}/")
    };
    cache
        .resolve_with(net_gen, pac_url, host, port, move || async move {
            tokio::task::spawn_blocking(move || winhttp_resolve_pac_sync(net_gen, &pac, &target_url))
                .await
                .map_err(|e| format!("WinHTTP PAC worker panicked: {e}"))?
        })
        .await
}

#[cfg(not(target_os = "windows"))]
async fn resolve_pac_candidates(
    pac_url: &str,
    _host: &str,
    _port: u16,
) -> Result<Vec<PacCandidate>, String> {
    Err(format!(
        "PAC resolution ({}) is only supported natively on Windows",
        redact_proxy_string(pac_url)
    ))
}

#[cfg(target_os = "windows")]
fn winhttp_resolve_pac_sync(
    net_gen: u64,
    pac_url: &str,
    target_url: &str,
) -> Result<Vec<PacCandidate>, String> {
    use std::ffi::c_void;
    use std::ptr;

    const WINHTTP_ACCESS_TYPE_NO_PROXY: u32 = 1;
    const WINHTTP_ACCESS_TYPE_NAMED_PROXY: u32 = 3;
    const WINHTTP_AUTOPROXY_CONFIG_URL: u32 = 0x0000_0002;

    #[repr(C)]
    struct WinHttpAutoProxyOptions {
        dw_flags: u32,
        dw_auto_detect_flags: u32,
        lpsz_auto_config_url: *const u16,
        lpv_reserved: *mut c_void,
        dw_reserved: u32,
        f_auto_logon_if_challenged: i32,
    }

    #[repr(C)]
    struct WinHttpProxyInfo {
        dw_access_type: u32,
        lpsz_proxy: *mut u16,
        lpsz_proxy_bypass: *mut u16,
    }

    #[link(name = "winhttp")]
    extern "system" {
        fn WinHttpOpen(
            psz_agent_w: *const u16,
            dw_access_type: u32,
            psz_proxy_w: *const u16,
            psz_proxy_bypass_w: *const u16,
            dw_flags: u32,
        ) -> *mut c_void;
        fn WinHttpSetTimeouts(
            h_internet: *mut c_void,
            n_resolve_timeout: i32,
            n_connect_timeout: i32,
            n_send_timeout: i32,
            n_receive_timeout: i32,
        ) -> i32;
        fn WinHttpGetProxyForUrl(
            h_session: *mut c_void,
            lpcwsz_url: *const u16,
            p_auto_proxy_options: *const WinHttpAutoProxyOptions,
            p_proxy_info: *mut WinHttpProxyInfo,
        ) -> i32;
        fn WinHttpCloseHandle(h_internet: *mut c_void) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
        fn GetLastError() -> u32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn from_wide_ptr(ptr: *const u16) -> String {
        decode_wide_ptr_bounded(ptr, 8192)
    }

    let agent_w = to_wide("Lindo-ECH/1.0");
    let pac_w = to_wide(pac_url);
    let url_w = to_wide(target_url);

    unsafe {
        let session_slot = WINDOWS_PAC_SESSION.get_or_init(|| parking_lot::Mutex::new(None));
        let cached_session = {
            let mut slot = session_slot.lock();
            match slot.take() {
                Some((g, h)) if g == net_gen => Some(h.0),
                Some((_, stale)) => {
                    WinHttpCloseHandle(stale.0);
                    None
                }
                None => None,
            }
        };
        let session = match cached_session {
            Some(h) => h,
            None => {
                let h = WinHttpOpen(
                    agent_w.as_ptr(),
                    WINHTTP_ACCESS_TYPE_NO_PROXY,
                    ptr::null(),
                    ptr::null(),
                    0,
                );
                if h.is_null() {
                    let code = GetLastError();
                    return Err(format!("WinHttpOpen failed (err={code})"));
                }
                // Bound DNS/connect/send/receive timeouts inside WinHTTP so PAC downloads
                // terminate promptly near the 5s Tokio timeout and well within the 10s negative TTL.
                let _ = WinHttpSetTimeouts(h, 1500, 1500, 1000, 1500);
                h
            }
        };

        let opts = WinHttpAutoProxyOptions {
            dw_flags: WINHTTP_AUTOPROXY_CONFIG_URL,
            dw_auto_detect_flags: 0,
            lpsz_auto_config_url: pac_w.as_ptr(),
            lpv_reserved: ptr::null_mut(),
            dw_reserved: 0,
            f_auto_logon_if_challenged: 1,
        };
        let mut info = WinHttpProxyInfo {
            dw_access_type: 0,
            lpsz_proxy: ptr::null_mut(),
            lpsz_proxy_bypass: ptr::null_mut(),
        };

        let ok = WinHttpGetProxyForUrl(session, url_w.as_ptr(), &opts, &mut info);
        let err_code = if ok == 0 { GetLastError() } else { 0 };
        if ok != 0 && net_bind::network_gen() == net_gen {
            let mut slot = session_slot.lock();
            if let Some((_, prev)) = slot.replace((net_gen, WinHttpSessionHandle(session))) {
                WinHttpCloseHandle(prev.0);
            }
        } else {
            WinHttpCloseHandle(session);
        }

        if ok == 0 {
            if !info.lpsz_proxy.is_null() {
                GlobalFree(info.lpsz_proxy as *mut c_void);
            }
            if !info.lpsz_proxy_bypass.is_null() {
                GlobalFree(info.lpsz_proxy_bypass as *mut c_void);
            }
            return Err(format!(
                "WinHttpGetProxyForUrl failed for {target_url} (err={err_code})"
            ));
        }

        let proxy_str = from_wide_ptr(info.lpsz_proxy);
        if !info.lpsz_proxy.is_null() {
            GlobalFree(info.lpsz_proxy as *mut c_void);
        }
        if !info.lpsz_proxy_bypass.is_null() {
            GlobalFree(info.lpsz_proxy_bypass as *mut c_void);
        }

        if info.dw_access_type == WINHTTP_ACCESS_TYPE_NO_PROXY || proxy_str.trim().is_empty() {
            return Ok(vec![PacCandidate::Direct]);
        }
        if info.dw_access_type == WINHTTP_ACCESS_TYPE_NAMED_PROXY {
            let parsed = parse_pac_proxy_list(&proxy_str);
            if !parsed.is_empty() {
                return Ok(parsed);
            }
        }
        Err(format!(
            "WinHttpGetProxyForUrl returned unparseable proxy string: {}",
            redact_proxy_string(&proxy_str)
        ))
    }
}

async fn connect_tunnel_target(
    doh: &DohResolver,
    host: &str,
    port: u16,
) -> Result<Result<TcpStream, String>, String> {
    let bypass = net_bind::bypass_vpn();
    if let Ok(ip) = host.parse::<IpAddr>() {
        if bypass && !ip.is_loopback() {
            if let IpAddr::V4(v4) = ip {
                if !crate::doh::is_valid_public_ipv4(v4) {
                    return Ok(Err(format!(
                        "refusing non-public tunnel target {ip}:{port} under bypass_vpn"
                    )));
                }
            }
        }
        let addr = SocketAddr::new(ip, port);
        return Ok(net_bind::connect_tcp(addr, Duration::from_millis(3500))
            .await
            .map(|(s, _)| s)
            .map_err(|e| format!("tunnel connect {addr}: {e}")));
    }

    let mut addrs: Vec<SocketAddr> = Vec::new();
    if let Ok(clean_ips) = doh.resolve_clean_a(host).await {
        for ip in clean_ips {
            addrs.push(SocketAddr::new(IpAddr::V4(ip), port));
        }
    }
    // When bypass_vpn is enabled, NEVER fall back to OS DNS (which yields Clash 198.18.x.x FakeIPs
    // or VPN-polluted routes, causing physical-interface blackholes and cross-NIC IP split).
    if addrs.is_empty() && !bypass {
        if let Ok(resolved) = tokio::net::lookup_host((host, port)).await {
            let mut v4_fallback: Vec<SocketAddr> = Vec::new();
            let mut v6_fallback: Vec<SocketAddr> = Vec::new();
            for a in resolved {
                match a.ip() {
                    IpAddr::V4(v4) if v4.is_loopback() || crate::doh::is_valid_public_ipv4(v4) => {
                        if !v4_fallback.contains(&a) {
                            v4_fallback.push(a);
                        }
                    }
                    IpAddr::V6(v6) if !v6.is_unspecified() => {
                        if !v6_fallback.contains(&a) {
                            v6_fallback.push(a);
                        }
                    }
                    _ => {}
                }
            }
            // Prefer IPv4 when available so Turnstile tunnels match ECH's IPv4 egress IP
            // instead of splitting across IPv6/IPv4 Dual-Stack Cloudflare sessions.
            if !v4_fallback.is_empty() {
                addrs.extend(v4_fallback);
            } else {
                addrs.extend(v6_fallback);
            }
        }
    }
    if addrs.is_empty() {
        return Ok(Err(if bypass {
            format!(
                "DoH resolution failed for tunnel {host}:{port} (OS DNS fallback disabled under bypass_vpn)"
            )
        } else {
            format!("dns resolution failed for tunnel {host}:{port}")
        }));
    }

    let mut last_err = String::from("tunnel connect failed");
    for addr in addrs.into_iter().take(4) {
        match net_bind::connect_tcp(addr, Duration::from_millis(3000)).await {
            Ok((stream, _)) => return Ok(Ok(stream)),
            Err(e) => {
                if let IpAddr::V4(failed_v4) = addr.ip() {
                    doh.rotate_host_cache_ip(host, failed_v4);
                }
                last_err = format!("tunnel connect {addr}: {e}");
            }
        }
    }
    Ok(Err(last_err))
}

fn split_authority(authority: &str) -> (String, u16) {
    let trimmed = authority.trim();
    if trimmed.starts_with('[') {
        if let Some((host_part, port_part)) = trimmed.rsplit_once("]:") {
            let h = host_part.trim_start_matches('[').to_string();
            let p = port_part.parse::<u16>().unwrap_or(443);
            return (h, p);
        }
        return (trimmed.trim_matches(|c| c == '[' || c == ']').to_string(), 443);
    }
    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if !h.contains(':') {
            if let Ok(port) = p.parse::<u16>() {
                return (h.to_string(), port);
            }
        }
    }
    (trimmed.to_string(), 443)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn test_host_matches_bypass_handles_ipv6_literals_and_brackets() {
        let rules = parse_proxy_bypass_list("[::1];[::1]:8080;2001:db8::8080;fe80::*;example.com:443");

        // Bracketed [::1] without port matches any port and expanded IPv6 form
        assert!(host_matches_bypass("::1", 443, &rules));
        assert!(host_matches_bypass("[::1]", 8443, &rules));
        assert!(host_matches_bypass("0:0:0:0:0:0:0:1", 443, &rules));

        // Bracketed [::1]:8080 alone only matches port 8080
        let port_only = parse_proxy_bypass_list("[::1]:8080");
        assert!(host_matches_bypass("::1", 8080, &port_only));
        assert!(host_matches_bypass("[::1]", 8080, &port_only));
        assert!(!host_matches_bypass("::1", 443, &port_only));

        // Bare IPv6 literal with decimal last hextet MUST NOT be split as :port
        let bare_v6 = parse_proxy_bypass_list("2001:db8::8080");
        assert!(host_matches_bypass("2001:db8::8080", 443, &bare_v6));
        assert!(host_matches_bypass("[2001:db8::8080]", 9000, &bare_v6));
        assert!(!host_matches_bypass("2001:db8::1", 8080, &bare_v6));

        // IPv6 prefix wildcard
        assert!(host_matches_bypass("fe80::1", 443, &rules));

        // Standard hostname with port
        assert!(host_matches_bypass("example.com", 443, &rules));
        assert!(!host_matches_bypass("example.com", 80, &rules));

        // Direct uppercase rules passed without parse_proxy_bypass_list must still match
        let raw_upper = vec![
            "LOCALHOST".to_string(),
            "*.LINUX.DO".to_string(),
            "FE80::*".to_string(),
            "<LOCAL>".to_string(),
        ];
        assert!(host_matches_bypass("localhost", 443, &raw_upper));
        assert!(host_matches_bypass("meta.linux.do", 443, &raw_upper));
        assert!(host_matches_bypass("fe80::1", 443, &raw_upper));
        assert!(host_matches_bypass("intranet", 80, &raw_upper));
    }

    #[test]
    fn test_redact_proxy_string_strips_credentials() {
        assert_eq!(
            redact_proxy_string("ftp://alice:s3cr3t@proxy.corp:21/path"),
            "ftp://***@proxy.corp:21/path"
        );
        assert_eq!(
            redact_proxy_string("http://alice:p@ss=1@proxy.corp:badport"),
            "http://***@proxy.corp:badport"
        );
        assert_eq!(
            redact_proxy_string("http=alice:pw@127.0.0.1:bad;https=bob:pw2@proxy.local:bad"),
            "http=***@127.0.0.1:bad;https=***@proxy.local:bad"
        );
        assert_eq!(
            redact_proxy_string("http://alice:secret@bad1 http://bob:topsecret@bad2"),
            "http://***@bad1 http://***@bad2"
        );
        assert_eq!(
            redact_proxy_string("PROXY alice:secret@bad1 http://bob:pw@bad2"),
            "PROXY ***@bad1 http://***@bad2"
        );
        assert_eq!(
            redact_proxy_string("http=alice:pw@bad1/foo https=bob:pw2@bad2"),
            "http=***@bad1/foo https=***@bad2"
        );
        assert_eq!(
            redact_proxy_string("http://proxy.corp:8080/path/@user"),
            "http://proxy.corp:8080/path/@user"
        );
        assert_eq!(
            redact_proxy_string("ftp://unsupported.proxy"),
            "ftp://unsupported.proxy"
        );
    }

    #[test]
    fn test_decode_wide_ptr_bounded_checks_bounds_before_dereference() {
        // Exact-length buffer WITHOUT trailing NUL: old bug `*ptr.add(len) != 0 && len < max`
        // would read 1 element past the allocation.
        let unterminated: Vec<u16> = "PROXY 127.0.0.1:7890".encode_utf16().collect();
        let decoded = unsafe { decode_wide_ptr_bounded(unterminated.as_ptr(), unterminated.len()) };
        assert_eq!(decoded, "PROXY 127.0.0.1:7890");

        let terminated: Vec<u16> = "DIRECT\0EXTRA".encode_utf16().collect();
        let decoded_nul = unsafe { decode_wide_ptr_bounded(terminated.as_ptr(), 8192) };
        assert_eq!(decoded_nul, "DIRECT");

        let decoded_null = unsafe { decode_wide_ptr_bounded(std::ptr::null(), 8192) };
        assert!(decoded_null.is_empty());
    }

    #[test]
    fn forum_tunnel_does_not_observe_direct_bypass_pac_or_unrelated_targets() {
        let local = |bypass| GatewayRouteMode::SystemPassThroughSpec {
            spec: SystemProxySpec::Proxy { proxy: UpstreamProxy::http("127.0.0.1", 10808), bypass },
        };
        for mode in [
            GatewayRouteMode::EchDirect,
            GatewayRouteMode::SystemPassThrough { http_proxy: None },
            local(vec!["linux.do".into()]),
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::WindowsPac {
                    pac_url: "https://example.invalid/pac".into(),
                    fallback_proxy: None, bypass: vec![],
                },
            },
            GatewayRouteMode::SystemPassThroughSpec {
                spec: SystemProxySpec::Proxy { proxy: UpstreamProxy::socks5("127.0.0.1", 10808), bypass: vec![] },
            },
        ] {
            assert!(forum_tunnel::begin(&mode, "linux.do", 443).is_none());
        }
        assert!(forum_tunnel::begin(&local(vec![]), "challenges.cloudflare.com", 443).is_none());
        assert!(forum_tunnel::begin(&local(vec![]), "linux.do", 80).is_none());
    }

    // A loopback proxy may wait for its upstream before acknowledging CONNECT.
    // Use a real socket: completing the tunnel must not send a second CONNECT or
    // consume the first tunneled bytes along with the response headers.
    #[tokio::test]
    async fn loopback_connect_accepts_a_slow_first_byte_within_the_document_budget() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let peer = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            assert!(request.starts_with(b"CONNECT forum.test:443 HTTP/1.1"));
            tokio::time::sleep(Duration::from_millis(6800)).await;
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\nfirst").await.unwrap();
        });
        let deadline = tokio::time::Instant::now() + WINDOWS_CONNECT_BUDGET;
        let mut stream = tunnel_http_with_deadline(addr, "forum.test", 443, None, Some(deadline))
            .await.expect("a slow but successful CONNECT was cut off by the local gateway");
        let mut bytes = [0; 5];
        stream.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"first");
        peer.await.unwrap();
    }

    #[tokio::test]
    async fn loopback_connect_drip_feed_does_not_restart_the_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let peer = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            for byte in b"HTTP/1.1 200 OK\r\n\r\n" {
                if stream.write_all(&[*byte]).await.is_err() { break; }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        });
        let deadline = tokio::time::Instant::now() + Duration::from_millis(150);
        let err = tunnel_http_with_deadline(addr, "forum.test", 443, None, Some(deadline))
            .await.unwrap_err();
        assert_eq!(err, "upstream proxy header timeout");
        peer.abort();
    }

    #[tokio::test]
    async fn test_read_bounded_proxy_request_line_enforces_limits_and_timeout() {
        // Valid CONNECT with headers
        let valid = b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\nUser-Agent: test\r\n\r\n";
        let mut r = BufReader::new(&valid[..]);
        let line = read_bounded_proxy_request_line(&mut r, Duration::from_secs(1), 256, 8, 4096)
            .await
            .unwrap();
        assert_eq!(line.as_deref(), Some("CONNECT linux.do:443 HTTP/1.1\r\n"));

        // Truncated headers (EOF before terminating blank line) must fail with BadRequest
        let truncated = b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n";
        let mut r_trunc = BufReader::new(&truncated[..]);
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_trunc, Duration::from_secs(1), 256, 8, 4096)
                .await,
            Err(ProxyHeaderReadError::BadRequest)
        );

        // Oversized request line
        let huge_req = format!("CONNECT {}.linux.do:443 HTTP/1.1\r\n\r\n", "a".repeat(300));
        let mut r_huge = BufReader::new(huge_req.as_bytes());
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_huge, Duration::from_secs(1), 128, 8, 4096)
                .await,
            Err(ProxyHeaderReadError::LineTooLong)
        );

        // Oversized header line
        let huge_hdr = format!("CONNECT linux.do:443 HTTP/1.1\r\nX-Huge: {}\r\n\r\n", "b".repeat(300));
        let mut r_hdr = BufReader::new(huge_hdr.as_bytes());
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_hdr, Duration::from_secs(1), 128, 8, 4096).await,
            Err(ProxyHeaderReadError::LineTooLong)
        );

        // Total header bytes cap exceeded across multiple normal lines
        let mut big_total = String::from("CONNECT linux.do:443 HTTP/1.1\r\n");
        for i in 0..5 {
            big_total.push_str(&format!("X-Pad-{i}: {}\r\n", "c".repeat(60)));
        }
        big_total.push_str("\r\n");
        let mut r_total = BufReader::new(big_total.as_bytes());
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_total, Duration::from_secs(1), 256, 32, 200)
                .await,
            Err(ProxyHeaderReadError::LineTooLong)
        );

        // Too many headers
        let mut many = String::from("CONNECT linux.do:443 HTTP/1.1\r\n");
        for i in 0..10 {
            many.push_str(&format!("X-H-{i}: val\r\n"));
        }
        many.push_str("\r\n");
        let mut r_many = BufReader::new(many.as_bytes());
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_many, Duration::from_secs(1), 256, 8, 4096)
                .await,
            Err(ProxyHeaderReadError::TooManyHeaders)
        );

        // Timeout on stalled client
        let (mut writer, reader_half) = tokio::io::duplex(64);
        writer.write_all(b"CONNECT linux.do:443 HTTP/1.1\r\n").await.unwrap();
        let mut r_slow = BufReader::new(reader_half);
        assert_eq!(
            read_bounded_proxy_request_line(&mut r_slow, Duration::from_millis(40), 256, 8, 4096)
                .await,
            Err(ProxyHeaderReadError::Timeout)
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_non_windows_pac_error_redacts_credentials() {
        let err = resolve_pac_candidates("http://alice:s3cr3t@pac.corp/proxy.pac", "linux.do", 443)
            .await
            .unwrap_err();
        assert!(err.contains("http://***@pac.corp/proxy.pac"));
        assert!(!err.contains("s3cr3t"));
        assert!(!err.contains("alice"));
    }

    #[tokio::test]
    async fn test_pac_resolve_cache_negative_cache_timeout_and_coalescing() {
        let cache = Arc::new(PacResolveCache::new(
            Duration::from_secs(20),
            Duration::from_secs(5),
            Duration::from_millis(80),
        ));

        // 1. Concurrent callers on a failing PAC coalesce into 1 resolver call and populate negative cache
        let calls = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for i in 0..5 {
            let c = Arc::clone(&cache);
            let cnt = Arc::clone(&calls);
            tasks.push(tokio::spawn(async move {
                c.resolve_with(1, "http://pac.local/broken.pac", &format!("h{i}.linux.do"), 443, move || async move {
                    cnt.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    Err("pac unreachable".to_string())
                })
                .await
            }));
        }
        for t in tasks {
            let res = t.await.unwrap();
            assert!(res.is_err());
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1, "concurrent waiters must coalesce and hit negative cache");

        // 2. Subsequent call within negative TTL fails fast without invoking resolver
        let hit_neg = cache
            .resolve_with(1, "http://pac.local/broken.pac", "other.linux.do", 443, || async {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(vec![PacCandidate::Direct])
            })
            .await;
        assert!(hit_neg.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 3. Network generation bump invalidates negative cache
        let recovered = cache
            .resolve_with(2, "http://pac.local/broken.pac", "linux.do", 443, || async {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(vec![PacCandidate::Direct])
            })
            .await
            .unwrap();
        assert_eq!(recovered, vec![PacCandidate::Direct]);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // 4. Outer timeout triggers negative cache and redacts PAC credentials
        let timed_out = cache
            .resolve_with(2, "http://user:secret@pac.slow/proxy.pac", "linux.do", 443, || async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                Ok(vec![PacCandidate::Direct])
            })
            .await
            .unwrap_err();
        assert!(timed_out.contains("timed out"));
        assert!(!timed_out.contains("secret"));
    }

    #[test]
    fn challenge_tunnel_tracker_records_transitions_and_ignores_other_hosts() {
        challenge_tunnel::clear_for_test();
        assert_eq!(recent_challenge_tunnel_stage(), None);

        assert!(challenge_tunnel::begin("linux.do", 443).is_none());
        assert!(challenge_tunnel::begin("challenges.cloudflare.com", 80).is_none());
        assert_eq!(recent_challenge_tunnel_stage(), None);

        let a1 = challenge_tunnel::begin("Challenges.Cloudflare.com.", 443).expect("should track challenge host");
        assert_eq!(recent_challenge_tunnel_stage(), Some("connecting"));
        challenge_tunnel::update(Some(a1), "connect_failed");
        assert_eq!(recent_challenge_tunnel_stage(), Some("connect_failed"));

        let a2 = challenge_tunnel::begin("challenges.cloudflare.com", 443).expect("should track new attempt");
        challenge_tunnel::update(Some(a2), "established");
        assert_eq!(recent_challenge_tunnel_stage(), Some("established"));
        // Stale update from older attempt must not overwrite newer attempt's stage.
        challenge_tunnel::update(Some(a1), "connect_timeout");
        assert_eq!(recent_challenge_tunnel_stage(), Some("established"));
        challenge_tunnel::update(Some(a2), "closed_before_reply");
        assert_eq!(recent_challenge_tunnel_stage(), Some("closed_before_reply"));
        challenge_tunnel::update(Some(a2), "exchanged");
        assert_eq!(recent_challenge_tunnel_stage(), Some("exchanged"));

        challenge_tunnel::clear_for_test();
    }

    #[tokio::test]
    async fn ech_direct_tunnel_rotates_host_cache_on_closed_before_reply() {
        use std::net::Ipv4Addr;
        use tokio::io::AsyncWriteExt;

        let doh = DohResolver::new().unwrap();
        let bad_ip = Ipv4Addr::new(104, 16, 123, 96);
        let good_ip = Ipv4Addr::new(172, 66, 166, 61);
        doh.seed_host_cache_for_test("challenges.cloudflare.com", vec![bad_ip, good_ip]);
        assert_eq!(
            doh.cached_host_ips_for_test("challenges.cloudflare.com"),
            Some(vec![bad_ip, good_ip])
        );

        // Simulate closed_before_reply rotation (down > 0, up == 0 on bad_ip)
        let (mut client_a, mut client_b) = tokio::io::duplex(128);
        let (mut remote_a, remote_b) = tokio::io::duplex(128);
        drop(remote_b);
        client_a.write_all(b"\x16\x03\x01\x00\x05hello").await.unwrap();
        drop(client_a);
        let res = tokio::io::copy_bidirectional(&mut client_b, &mut remote_a).await;
        let stage = match res {
            Ok((0, _)) => "unused",
            Ok((_, 0)) => "closed_before_reply",
            Ok(_) => "exchanged",
            Err(_) => "io_error",
        };
        assert!(matches!(stage, "closed_before_reply" | "io_error"));
        doh.rotate_host_cache_ip("challenges.cloudflare.com", bad_ip);
        assert_eq!(
            doh.cached_host_ips_for_test("challenges.cloudflare.com"),
            Some(vec![good_ip, bad_ip])
        );

        // Single-IP host_cache entry must be evicted on failure so the next attempt re-resolves
        // instead of pinning a degraded edge for up to 600s.
        doh.seed_host_cache_for_test("challenges.cloudflare.com", vec![bad_ip]);
        doh.rotate_host_cache_ip("challenges.cloudflare.com", bad_ip);
        assert_eq!(
            doh.cached_host_ips_for_test("challenges.cloudflare.com"),
            None
        );
    }

    #[tokio::test]
    async fn live_route_mode_switch_terminates_active_transparent_tunnel() {
        use std::net::Ipv4Addr;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (ca_pem, ca_key) = crate::ca::generate_root_ca_pem().unwrap();
        let ca = crate::ca::CaAuthority::from_pem(&ca_pem, &ca_key).unwrap();
        let doh = DohResolver::new().unwrap();
        let upstream = crate::tls_upstream::UpstreamPool::new(Arc::clone(&doh)).unwrap();
        let mut server = GatewayServer::start(ca, doh, upstream).await.unwrap();

        // Mock upstream proxy that accepts CONNECT and keeps the tunnel open indefinitely.
        let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let upstream_task = tokio::spawn(async move {
            if let Ok((mut sock, _)) = upstream_listener.accept().await {
                let mut buf = [0u8; 256];
                let _ = sock.read(&mut buf).await;
                let _ = sock
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .await;
                let mut sink = [0u8; 64];
                loop {
                    match sock.read(&mut sink).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                }
            }
        });

        server.set_route_mode(GatewayRouteMode::SystemPassThrough {
            http_proxy: Some(upstream_addr),
        });
        let proxy_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), server.listen_port);
        let mut cli = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
        cli.write_all(b"CONNECT linux.do:443 HTTP/1.1\r\nHost: linux.do:443\r\n\r\n")
            .await
            .unwrap();
        let mut hdr = [0u8; 64];
        let n = cli.read(&mut hdr).await.unwrap();
        assert!(std::str::from_utf8(&hdr[..n]).unwrap().contains("200 Connection Established"));

        // Switching route mode live must tear down the active old-route tunnel immediately.
        server.set_route_mode(GatewayRouteMode::EchDirect);
        let mut eof_buf = [0u8; 16];
        let eof_res = timeout(Duration::from_secs(2), cli.read(&mut eof_buf)).await;
        assert!(
            matches!(eof_res, Ok(Ok(0)) | Ok(Err(_))),
            "expected live route switch to close active old-route tunnel, got: {eof_res:?}"
        );

        server.stop();
        upstream_task.abort();
    }
}
