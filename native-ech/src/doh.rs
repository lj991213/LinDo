use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use boring2::ssl::{SslConnector, SslMethod, SslVerifyMode};
use boring2::x509::store::X509StoreBuilder;
use boring2::x509::X509;
use parking_lot::Mutex;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_boring2::SslStream;

use crate::net_bind;

pub const QTYPE_A: u16 = 1;
pub const QTYPE_HTTPS: u16 = 65;

const SVC_PARAM_IPV4HINT: u16 = 4;
const SVC_PARAM_ECH: u16 = 5;

/// Curated Cloudflare Anycast IPv4 addresses verified to serve `linux.do` / Cloudflare ECH
/// (excludes `104.16.132.229`/`104.16.133.229`, which return Enterprise error 1034 for `linux.do`).
/// Ordered across distinct `/16` prefixes so fast TCP races and rotations never bounce between
/// adjacent IPs in the same domestic-ISP-filtered subnet (e.g. `104.18.10.x` -> `104.18.11.x`).
pub const CURATED_CF_IPS: &[Ipv4Addr] = &[
    Ipv4Addr::new(172, 66, 166, 61),
    Ipv4Addr::new(104, 20, 16, 234),
    Ipv4Addr::new(104, 18, 10, 118),
    Ipv4Addr::new(172, 67, 150, 25),
    Ipv4Addr::new(104, 18, 32, 47),
    Ipv4Addr::new(104, 18, 11, 118),
];

pub const DEGRADED_STICKY_IP_TTL: Duration = Duration::from_secs(120);
pub const CHALLENGE_DEGRADED_STICKY_IP_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy)]
struct DohUpstream {
    ip: Ipv4Addr,
    sni: &'static str,
    path: &'static str,
}

const DOH_UPSTREAMS: &[DohUpstream] = &[
    DohUpstream {
        ip: Ipv4Addr::new(223, 5, 5, 5),
        sni: "dns.alidns.com",
        path: "/dns-query",
    },
    DohUpstream {
        ip: Ipv4Addr::new(223, 6, 6, 6),
        sni: "dns.alidns.com",
        path: "/dns-query",
    },
    DohUpstream {
        ip: Ipv4Addr::new(1, 12, 12, 12),
        sni: "doh.pub",
        path: "/dns-query",
    },
    DohUpstream {
        ip: Ipv4Addr::new(120, 53, 53, 53),
        sni: "doh.pub",
        path: "/dns-query",
    },
    DohUpstream {
        ip: Ipv4Addr::new(1, 1, 1, 1),
        sni: "cloudflare-dns.com",
        path: "/dns-query",
    },
    DohUpstream {
        ip: Ipv4Addr::new(1, 0, 0, 1),
        sni: "cloudflare-dns.com",
        path: "/dns-query",
    },
];

#[derive(Debug, Clone, Default)]
pub struct ParsedDnsResponse {
    pub ipv4: Vec<Ipv4Addr>,
    pub ech_configs: Vec<Vec<u8>>,
    pub ipv4_hints: Vec<Ipv4Addr>,
    pub min_ttl_secs: u32,
}

#[derive(Clone, Copy)]
enum DnsGoal {
    Ipv4,
    AddressHints,
    Ech,
}

#[derive(Clone)]
pub struct EchBootstrap {
    pub ech_config_list: Vec<u8>,
    pub sticky_ip: Ipv4Addr,
    pub candidates: Vec<Ipv4Addr>,
    pub network_gen: u64,
    pub fetched_at: Instant,
    pub ttl: Duration,
}

#[derive(Clone)]
struct HostCacheEntry {
    ips: Vec<Ipv4Addr>,
    network_gen: u64,
    expires_at: Instant,
}

struct BootstrapFailure {
    network_gen: u64,
    finished_at: Instant,
    error: String,
}

impl BootstrapFailure {
    fn covers(&self, network_gen: u64, requested_at: Instant) -> bool {
        self.network_gen == network_gen && requested_at < self.finished_at
    }
}

pub struct DohResolver {
    tls_connector: Arc<SslConnector>,
    bootstrap_flight: tokio::sync::Mutex<Option<BootstrapFailure>>,
    host_flights: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    ech_cache: Mutex<Option<EchBootstrap>>,
    host_cache: Mutex<HashMap<String, HostCacheEntry>>,
    last_sticky_ip: Mutex<Option<(u64, Ipv4Addr)>>,
    avoid_sticky_ip: Mutex<Option<Ipv4Addr>>,
    degraded_ips: Mutex<HashMap<Ipv4Addr, Instant>>,
}

impl DohResolver {
    pub fn new() -> Result<Arc<Self>, String> {
        let mut builder = SslConnector::builder(SslMethod::tls_client())
            .map_err(|e| format!("doh ssl builder: {e}"))?;
        builder.set_verify(SslVerifyMode::PEER);
        let mut store = X509StoreBuilder::new().map_err(|e| format!("doh store: {e}"))?;
        for der in webpki_root_certs::TLS_SERVER_ROOT_CERTS {
            if let Ok(cert) = X509::from_der(der) {
                let _ = store.add_cert(cert);
            }
        }
        builder
            .set_verify_cert_store(store.build())
            .map_err(|e| format!("doh set verify store: {e}"))?;
        let _ = builder.set_alpn_protos(b"\x08http/1.1");
        Ok(Arc::new(Self {
            tls_connector: Arc::new(builder.build()),
            bootstrap_flight: tokio::sync::Mutex::new(None),
            host_flights: Mutex::new(HashMap::new()),
            ech_cache: Mutex::new(None),
            host_cache: Mutex::new(HashMap::new()),
            last_sticky_ip: Mutex::new(None),
            avoid_sticky_ip: Mutex::new(None),
            degraded_ips: Mutex::new(HashMap::new()),
        }))
    }

    fn host_flight_lock(&self, clean_host: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut guard = self.host_flights.lock();
        if guard.len() > 32 {
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        Arc::clone(
            guard
                .entry(clean_host.to_string())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
        )
    }

    /// Returns cached `(ech_config_list, sticky_ip)` or resolves `cloudflare-ech.com`
    /// over direct-IP DoH (`223.5.5.5` / `1.12.12.12`) bound to the physical network and pins a
    /// fast reachable Cloudflare Anycast IP for the current `network_gen`.
    pub async fn get_ech_and_sticky_ip(&self) -> Result<(Vec<u8>, Ipv4Addr), String> {
        let cur_gen = net_bind::network_gen();
        if let Some(ref cached) = *self.ech_cache.lock() {
            if cached.network_gen == cur_gen
                && cached.fetched_at.elapsed() < cached.ttl
                && !cached.ech_config_list.is_empty()
            {
                return Ok((cached.ech_config_list.clone(), cached.sticky_ip));
            }
        }

        let requested_at = Instant::now();
        let mut flight = self.bootstrap_flight.lock().await;
        if net_bind::network_gen() != cur_gen {
            return Err("network changed while waiting for DoH bootstrap".into());
        }
        if let Some(ref cached) = *self.ech_cache.lock() {
            if cached.network_gen == cur_gen
                && cached.fetched_at.elapsed() < cached.ttl
                && !cached.ech_config_list.is_empty()
            {
                return Ok((cached.ech_config_list.clone(), cached.sticky_ip));
            }
        }

        // The successful result is already shared via ech_cache. Also share an
        // outage with callers that queued behind this lookup, but never suppress
        // a subsequent independent retry or carry a failure across networks.
        if let Some(failure) = flight.as_ref() {
            if failure.covers(cur_gen, requested_at) {
                return Err(failure.error.clone());
            }
        }
        let result = self.resolve_bootstrap(cur_gen).await;
        *flight = result.as_ref().err().map(|error| BootstrapFailure {
            network_gen: cur_gen,
            finished_at: Instant::now(),
            error: error.clone(),
        });
        result
    }

    async fn resolve_bootstrap(&self, cur_gen: u64) -> Result<(Vec<u8>, Ipv4Addr), String> {
        let (https_res, a_res) = tokio::join!(
            self.query_first("cloudflare-ech.com", DnsGoal::Ech),
            self.query_first("linux.do", DnsGoal::Ipv4)
        );
        if net_bind::network_gen() != cur_gen {
            return Err("network changed during DoH bootstrap".into());
        }
        let https = match https_res {
            Ok(response) => response,
            Err(_) => self.query_first("linux.do", DnsGoal::Ech).await?,
        };
        if net_bind::network_gen() != cur_gen {
            return Err("network changed during fallback DoH lookup".into());
        }
        let ech_list = https
            .ech_configs
            .into_iter()
            .next()
            .ok_or_else(|| "no valid ECHConfigList returned by DoH".to_string())?;

        let mut candidates: Vec<Ipv4Addr> = Vec::new();
        for ip in https.ipv4_hints {
            if is_cloudflare_for_linux_do(ip) && !candidates.contains(&ip) {
                candidates.push(ip);
            }
        }
        if let Ok(ref a) = a_res {
            for &ip in &a.ipv4 {
                if is_cloudflare_for_linux_do(ip) && !candidates.contains(&ip) {
                    candidates.push(ip);
                }
            }
        }
        for &ip in CURATED_CF_IPS {
            if !candidates.contains(&ip) {
                candidates.push(ip);
            }
        }
        let degraded_snapshot = self.snapshot_active_degraded_ips();
        let candidates = order_candidates_by_diversity(&candidates, &degraded_snapshot);
        let healthy_candidates: Vec<Ipv4Addr> = candidates
            .iter()
            .copied()
            .filter(|ip| !degraded_snapshot.contains_key(ip))
            .collect();
        let race_pool = if healthy_candidates.is_empty() {
            &candidates[..]
        } else {
            &healthy_candidates[..]
        };

        let sticky_ip = race_fastest_cf_ip(race_pool).await.unwrap_or(race_pool[0]);
        let ttl_secs = https.min_ttl_secs.clamp(60, 600);
        let mut guard = self.ech_cache.lock();
        if net_bind::network_gen() != cur_gen {
            return Err("network changed during DoH bootstrap".into());
        }
        *self.last_sticky_ip.lock() = Some((cur_gen, sticky_ip));
        *guard = Some(EchBootstrap {
            ech_config_list: ech_list.clone(),
            sticky_ip,
            candidates,
            network_gen: cur_gen,
            fetched_at: Instant::now(),
            ttl: Duration::from_secs(ttl_secs as u64),
        });
        Ok((ech_list, sticky_ip))
    }

    pub fn cached_sticky_ip_sync(&self) -> Option<Ipv4Addr> {
        let cur_gen = net_bind::network_gen();
        self.last_sticky_ip
            .lock()
            .filter(|(g, _)| *g == cur_gen)
            .map(|(_, ip)| ip)
    }

    pub async fn cached_sticky_ip(&self) -> Option<Ipv4Addr> {
        self.cached_sticky_ip_sync()
    }

    fn snapshot_active_degraded_ips(&self) -> HashMap<Ipv4Addr, Instant> {
        let now = Instant::now();
        let mut guard = self.degraded_ips.lock();
        guard.retain(|_, expires_at| *expires_at > now);
        let mut avoid_guard = self.avoid_sticky_ip.lock();
        if let Some(avoid) = *avoid_guard {
            if !guard.contains_key(&avoid) {
                *avoid_guard = None;
            }
        }
        guard.clone()
    }

    pub fn mark_sticky_ip_degraded(&self, ip: Ipv4Addr) {
        self.mark_sticky_ip_degraded_with_ttl(ip, DEGRADED_STICKY_IP_TTL);
    }

    pub fn mark_sticky_ip_degraded_with_ttl(&self, ip: Ipv4Addr, ttl: Duration) {
        *self.avoid_sticky_ip.lock() = Some(ip);
        let now = Instant::now();
        let expires_at = now + ttl;
        let mut guard = self.degraded_ips.lock();
        guard.retain(|_, existing_exp| *existing_exp > now);
        guard
            .entry(ip)
            .and_modify(|existing_exp| {
                if expires_at > *existing_exp {
                    *existing_exp = expires_at;
                }
            })
            .or_insert(expires_at);
    }

    pub fn clear_degraded_ips(&self) {
        *self.avoid_sticky_ip.lock() = None;
        self.degraded_ips.lock().clear();
    }

    /// Marks the currently active sticky IP (if any) as degraded so subsequent rotations or DoH
    /// races deprioritize it behind fresh candidates.
    pub fn note_degraded_current_sticky_ip(&self) -> Option<Ipv4Addr> {
        self.note_degraded_current_sticky_ip_with_ttl(DEGRADED_STICKY_IP_TTL)
    }

    pub fn note_degraded_current_sticky_ip_with_ttl(&self, ttl: Duration) -> Option<Ipv4Addr> {
        let prev = self.last_sticky_ip.lock().map(|(_, ip)| ip);
        if let Some(ip) = prev {
            self.mark_sticky_ip_degraded_with_ttl(ip, ttl);
        }
        prev
    }

    /// Synchronously advances cached sticky IP onto `new_gen` if a valid bootstrap cache exists,
    /// allowing immediate status inspection right after `nativeRotateStickyIp` / mode switches.
    pub fn try_advance_sticky_ip_for_gen_sync(&self, new_gen: u64) -> Option<Ipv4Addr> {
        self.try_advance_sticky_ip_for_gen_with_ttl_sync(new_gen, DEGRADED_STICKY_IP_TTL)
    }

    pub fn try_advance_sticky_ip_for_gen_with_ttl_sync(
        &self,
        new_gen: u64,
        ttl: Duration,
    ) -> Option<Ipv4Addr> {
        let mut guard = self.ech_cache.lock();
        let cached = guard.as_mut()?;
        if cached.ech_config_list.is_empty() || cached.fetched_at.elapsed() >= cached.ttl {
            return None;
        }
        let prev = cached.sticky_ip;
        self.mark_sticky_ip_degraded_with_ttl(prev, ttl);
        let degraded = self.snapshot_active_degraded_ips();
        let next = rotate_cached_sticky_ip(cached, &degraded)?;
        cached.network_gen = new_gen;
        *self.last_sticky_ip.lock() = Some((new_gen, next));
        Some(next)
    }

    /// Re-races candidate Cloudflare Anycast IPs (excluding degraded IPs whenever healthy
    /// candidates remain) or re-bootstraps DoH ECH config for the current `network_gen`.
    pub async fn refresh_sticky_ip_after_rotation(&self) {
        let target_gen = net_bind::network_gen();
        let degraded = self.snapshot_active_degraded_ips();
        let race_candidates = {
            let mut guard = self.ech_cache.lock();
            if let Some(ref mut cached) = *guard {
                if !cached.ech_config_list.is_empty() && cached.fetched_at.elapsed() < cached.ttl {
                    if cached.network_gen != target_gen {
                        let _ = rotate_cached_sticky_ip(cached, &degraded);
                        cached.network_gen = target_gen;
                        *self.last_sticky_ip.lock() = Some((target_gen, cached.sticky_ip));
                    }
                    let ordered = order_candidates_by_diversity(&cached.candidates, &degraded);
                    let healthy: Vec<Ipv4Addr> = ordered
                        .iter()
                        .copied()
                        .filter(|ip| !degraded.contains_key(ip))
                        .collect();
                    Some(if healthy.is_empty() { ordered } else { healthy })
                } else {
                    None
                }
            } else {
                None
            }
        };

        if let Some(ordered) = race_candidates {
            if let Some(fastest) = race_fastest_cf_ip(&ordered).await {
                let mut guard = self.ech_cache.lock();
                if let Some(ref mut cached) = *guard {
                    if cached.network_gen == target_gen && net_bind::network_gen() == target_gen {
                        cached.sticky_ip = fastest;
                        *self.last_sticky_ip.lock() = Some((target_gen, fastest));
                    }
                }
            }
        } else {
            let _ = self.get_ech_and_sticky_ip().await;
        }
    }

    /// Updates cached `ech_config_list` after an authenticated ECH retry-config response.
    /// Rejects empty or malformed byte sequences (including BoringSSL's 5-byte syntax-error placeholder)
    /// so `ech_cache` can never be poisoned.
    pub async fn update_ech_retry_configs(&self, retry_configs: Vec<u8>) {
        if !crate::tls_upstream::is_valid_ech_config_list(&retry_configs) {
            return;
        }
        let mut guard = self.ech_cache.lock();
        if let Some(ref mut cached) = *guard {
            cached.ech_config_list = retry_configs;
            cached.fetched_at = Instant::now();
        }
    }

    /// Returns a distinct backup Cloudflare Anycast IPv4 candidate (preferring non-degraded IPs
    /// in a different `/16` prefix) for hedged concurrent TLS handshakes when the primary IP stalls.
    pub async fn peek_alternate_sticky_ip(&self, primary_ip: Ipv4Addr) -> Option<Ipv4Addr> {
        let degraded = self.snapshot_active_degraded_ips();
        let guard = self.ech_cache.lock();
        let cached = guard.as_ref()?;
        cached
            .candidates
            .iter()
            .copied()
            .find(|&ip| {
                ip != primary_ip
                    && !degraded.contains_key(&ip)
                    && !same_cf_prefix16(ip, primary_ip)
            })
            .or_else(|| {
                cached
                    .candidates
                    .iter()
                    .copied()
                    .find(|&ip| ip != primary_ip && !degraded.contains_key(&ip))
            })
            .or_else(|| {
                cached
                    .candidates
                    .iter()
                    .copied()
                    .find(|&ip| ip != primary_ip)
            })
    }

    /// Promotes a faster backup Cloudflare Anycast IP to `sticky_ip` when a hedged backup handshake wins.
    pub async fn promote_sticky_ip(&self, winner_ip: Ipv4Addr) {
        let mut guard = self.ech_cache.lock();
        if let Some(ref mut cached) = *guard {
            let prev = cached.sticky_ip;
            if prev != winner_ip {
                self.mark_sticky_ip_degraded(prev);
                cached.sticky_ip = winner_ip;
                *self.last_sticky_ip.lock() = Some((cached.network_gen, winner_ip));
            }
        }
    }

    pub async fn rotate_sticky_ip(&self, failed_ip: Ipv4Addr) -> Option<Ipv4Addr> {
        self.mark_sticky_ip_degraded(failed_ip);
        let degraded = self.snapshot_active_degraded_ips();
        let mut guard = self.ech_cache.lock();
        let cached = guard.as_mut()?;
        if cached.sticky_ip != failed_ip && !degraded.contains_key(&cached.sticky_ip) {
            return Some(cached.sticky_ip);
        }
        let next = rotate_cached_sticky_ip(cached, &degraded)?;
        *self.last_sticky_ip.lock() = Some((cached.network_gen, next));
        Some(next)
    }

    pub async fn rotate_current_sticky_ip(&self) -> Option<Ipv4Addr> {
        let mut guard = self.ech_cache.lock();
        let cached = guard.as_mut()?;
        self.mark_sticky_ip_degraded(cached.sticky_ip);
        let degraded = self.snapshot_active_degraded_ips();
        let next = rotate_cached_sticky_ip(cached, &degraded)?;
        *self.last_sticky_ip.lock() = Some((cached.network_gen, next));
        Some(next)
    }

    pub fn try_rotate_current_sticky_ip_sync(&self) -> Option<Ipv4Addr> {
        let mut guard = self.ech_cache.lock();
        let cached = guard.as_mut()?;
        self.mark_sticky_ip_degraded(cached.sticky_ip);
        let degraded = self.snapshot_active_degraded_ips();
        let next = rotate_cached_sticky_ip(cached, &degraded)?;
        *self.last_sticky_ip.lock() = Some((cached.network_gen, next));
        Some(next)
    }

    /// Rotates a failed IPv4 address to the back of `host_cache` so subsequent transparent tunnel
    /// connections (e.g., `challenges.cloudflare.com`) immediately try a healthy candidate first.
    /// If only that single failed IP was cached, evict the entry so the next retry re-resolves cleanly
    /// instead of pinning a degraded edge for up to 600s.
    pub fn rotate_host_cache_ip(&self, host: &str, failed_ip: Ipv4Addr) {
        let clean = crate::ca::normalize_host(host);
        let mut guard = self.host_cache.lock();
        let evict_single = if let Some(entry) = guard.get_mut(&clean) {
            if entry.ips.len() > 1 && entry.ips.first() == Some(&failed_ip) {
                let first = entry.ips.remove(0);
                entry.ips.push(first);
                false
            } else {
                entry.ips.len() == 1 && entry.ips.first() == Some(&failed_ip)
            }
        } else {
            false
        };
        if evict_single {
            guard.remove(&clean);
        }
    }

    /// Clean DoH `A` + `HTTPS ipv4hint` resolution with per-host single-flight coalescing and
    /// concurrent fast-TLS/TCP candidate ordering for transparent pass-through hosts
    /// (such as `challenges.cloudflare.com`, never MITM'd).
    pub async fn resolve_clean_a(&self, host: &str) -> Result<Vec<Ipv4Addr>, String> {
        let clean = crate::ca::normalize_host(host);
        if clean.is_empty() {
            return Err("empty host".to_string());
        }
        if let Ok(ip) = clean.parse::<Ipv4Addr>() {
            if net_bind::bypass_vpn() && !ip.is_loopback() && !is_valid_public_ipv4(ip) {
                return Err(format!(
                    "refusing non-public IPv4 literal {ip} under bypass_vpn"
                ));
            }
            return Ok(vec![ip]);
        }
        let cur_gen = net_bind::network_gen();
        {
            let guard = self.host_cache.lock();
            if let Some(entry) = guard.get(&clean) {
                if entry.network_gen == cur_gen
                    && Instant::now() < entry.expires_at
                    && !entry.ips.is_empty()
                {
                    return Ok(entry.ips.clone());
                }
            }
        }

        // Single-flight coalescing prevents Turnstile opening 2–6 simultaneous CONNECT tunnels
        // from stampeding duplicate DoH lookups and duplicate TLS probes for the same host.
        let flight_lock = self.host_flight_lock(&clean);
        let _flight_guard = flight_lock.lock().await;
        if net_bind::network_gen() != cur_gen {
            return Err("network changed while waiting for address resolution".into());
        }
        {
            let guard = self.host_cache.lock();
            if let Some(entry) = guard.get(&clean) {
                if entry.network_gen == cur_gen
                    && Instant::now() < entry.expires_at
                    && !entry.ips.is_empty()
                {
                    return Ok(entry.ips.clone());
                }
            }
        }

        let cf_zone = is_cloudflare_zone_host(&clean);
        let (a_res, https_res) = tokio::join!(
            self.query_first(&clean, DnsGoal::Ipv4),
            self.query_first(&clean, DnsGoal::AddressHints)
        );
        if a_res.is_err() && https_res.is_err() {
            return Err(a_res.err().unwrap_or_else(|| format!("DoH failed for {clean}")));
        }

        let accept_ip = |ip: Ipv4Addr| -> bool {
            if cf_zone {
                is_cloudflare_anycast_ipv4(ip)
            } else {
                is_valid_public_ipv4(ip)
            }
        };

        let mut candidates: Vec<Ipv4Addr> = Vec::new();
        let mut min_ttl_secs: u32 = 180;
        if let Ok(ref parsed_a) = a_res {
            min_ttl_secs = min_ttl_secs.min(parsed_a.min_ttl_secs);
            for &ip in &parsed_a.ipv4 {
                if accept_ip(ip) && !candidates.contains(&ip) {
                    candidates.push(ip);
                }
            }
        }
        if let Ok(ref parsed_h) = https_res {
            min_ttl_secs = min_ttl_secs.min(parsed_h.min_ttl_secs);
            for &ip in &parsed_h.ipv4_hints {
                if accept_ip(ip) && !candidates.contains(&ip) {
                    candidates.push(ip);
                }
            }
            for &ip in &parsed_h.ipv4 {
                if accept_ip(ip) && !candidates.contains(&ip) {
                    candidates.push(ip);
                }
            }
        }

        // Supplement concurrently (capped at 2s total) ONLY when fewer than 2 candidates exist.
        // Authoritative Cloudflare zones like `challenges.cloudflare.com` legitimately return
        // 2 IPs in `104.16.x.x`; triggering supplemental queries on `all_share_same_prefix16`
        // previously stalled Turnstile for 5–11s waiting on blocked foreign DoH upstreams.
        if cf_zone && candidates.len() < 2 {
            let query = build_dns_query(&clean, QTYPE_A);
            let mut extra_set = JoinSet::new();
            for &upstream in DOH_UPSTREAMS.iter().skip(2) {
                let connector = Arc::clone(&self.tls_connector);
                let q = query.clone();
                extra_set.spawn(async move {
                    query_single_upstream_with_connector(&connector, upstream, &q).await
                });
            }
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match timeout(remaining, extra_set.join_next()).await {
                    Ok(Some(Ok(Ok(extra)))) => {
                        for ip in extra.ipv4 {
                            if accept_ip(ip) && !candidates.contains(&ip) {
                                candidates.push(ip);
                            }
                        }
                        if candidates.len() >= 2 {
                            break;
                        }
                    }
                    Ok(Some(_)) => {}
                    Ok(None) | Err(_) => break,
                }
            }
            extra_set.abort_all();
        }

        if candidates.is_empty() {
            return Err(format!("DoH A/HTTPS for {clean} yielded no clean public IPv4"));
        }

        let (ordered, ttl) = if cf_zone {
            let (verified_ips, verified_any) =
                order_candidates_by_verified_tls(&self.tls_connector, &clean, &candidates, 443)
                    .await;
            let cache_ttl = if verified_any {
                Duration::from_secs(min_ttl_secs.clamp(60, 600) as u64)
            } else {
                Duration::from_secs(15)
            };
            (verified_ips, cache_ttl)
        } else {
            (
                order_candidates_by_fast_tcp(&candidates, 443).await,
                Duration::from_secs(min_ttl_secs.clamp(60, 600) as u64),
            )
        };
        let mut cache = self.host_cache.lock();
        if net_bind::network_gen() != cur_gen {
            return Err("network changed during address resolution".into());
        }
        cache.insert(
            clean,
            HostCacheEntry {
                ips: ordered.clone(),
                network_gen: cur_gen,
                expires_at: Instant::now() + ttl,
            },
        );
        Ok(ordered)
    }

    #[cfg(test)]
    pub fn seed_host_cache_for_test(&self, host: &str, ips: Vec<Ipv4Addr>) {
        let clean = crate::ca::normalize_host(host);
        let cur_gen = net_bind::network_gen();
        self.host_cache.lock().insert(
            clean,
            HostCacheEntry {
                ips,
                network_gen: cur_gen,
                expires_at: Instant::now() + Duration::from_secs(300),
            },
        );
    }

    #[cfg(test)]
    pub fn cached_host_ips_for_test(&self, host: &str) -> Option<Vec<Ipv4Addr>> {
        let clean = crate::ca::normalize_host(host);
        self.host_cache.lock().get(&clean).map(|e| e.ips.clone())
    }

    #[cfg(test)]
    pub async fn seed_ech_cache_for_test(
        &self,
        ech_config_list: Vec<u8>,
        candidates: Vec<Ipv4Addr>,
    ) {
        let mut guard = self.ech_cache.lock();
        let cur_gen = net_bind::network_gen();
        let sticky_ip = candidates[0];
        *self.avoid_sticky_ip.lock() = None;
        self.degraded_ips.lock().clear();
        *self.last_sticky_ip.lock() = Some((cur_gen, sticky_ip));
        *guard = Some(EchBootstrap {
            ech_config_list,
            sticky_ip,
            candidates,
            network_gen: cur_gen,
            fetched_at: Instant::now(),
            ttl: Duration::from_secs(300),
        });
    }

    // HTTPS records can contain just hints or just ECH. Only cancel the other
    // providers once the response is useful for this particular lookup.
    fn usable_response(&self, goal: DnsGoal, answer: &mut ParsedDnsResponse) -> bool {
        match goal {
            DnsGoal::Ipv4 => !answer.ipv4.is_empty(),
            DnsGoal::AddressHints => !answer.ipv4_hints.is_empty() || !answer.ipv4.is_empty(),
            DnsGoal::Ech => {
                answer.ech_configs.retain(|list| {
                    crate::tls_upstream::is_valid_ech_config_list(list)
                        && self
                            .tls_connector
                            .configure()
                            .and_then(|mut cfg| cfg.set_ech_config_list(list))
                            .is_ok()
                });
                !answer.ech_configs.is_empty()
            }
        }
    }

    async fn query_first(&self, domain: &str, goal: DnsGoal) -> Result<ParsedDnsResponse, String> {
        let qtype = match goal {
            DnsGoal::Ipv4 => QTYPE_A,
            DnsGoal::AddressHints | DnsGoal::Ech => QTYPE_HTTPS,
        };
        let query: Arc<[u8]> = Arc::from(build_dns_query(domain, qtype).into_boxed_slice());
        let waves: [&[DohUpstream]; 2] = [
            // Wave 1: race diverse primary resolvers (AliDNS + DNSPod + Cloudflare) concurrently
            &[DOH_UPSTREAMS[0], DOH_UPSTREAMS[2], DOH_UPSTREAMS[4]],
            // Wave 2: fallback secondary resolvers only if all primaries fail
            &[DOH_UPSTREAMS[1], DOH_UPSTREAMS[3], DOH_UPSTREAMS[5]],
        ];
        let mut last_err = String::from("no DoH upstream succeeded");
        for wave in waves {
            let mut set = JoinSet::new();
            for &upstream in wave {
                let tls_connector = Arc::clone(&self.tls_connector);
                let q = Arc::clone(&query);
                set.spawn(async move {
                    let res = query_single_upstream_with_connector(&tls_connector, upstream, &q).await;
                    (upstream, res)
                });
            }
            while let Some(joined) = set.join_next().await {
                let Ok((upstream, res)) = joined else {
                    continue;
                };
                match res {
                    Ok(mut parsed) => {
                        if self.usable_response(goal, &mut parsed) {
                            set.abort_all();
                            return Ok(parsed);
                        }
                        last_err = format!("{} returned no usable answers for {domain}", upstream.ip);
                    }
                    Err(err) => {
                        last_err = format!("{}: {err}", upstream.ip);
                    }
                }
            }
        }
        Err(last_err)
    }
}

async fn query_single_upstream_with_connector(
    tls_connector: &SslConnector,
    upstream: DohUpstream,
    dns_wire: &[u8],
) -> Result<ParsedDnsResponse, String> {
    let addr = SocketAddr::new(IpAddr::V4(upstream.ip), 443);
    let (tcp, _) = net_bind::connect_tcp(addr, Duration::from_millis(2500))
        .await
        .map_err(|e| format!("tcp connect: {e}"))?;

    let ssl = tls_connector
        .configure()
        .map_err(|e| format!("ssl configure: {e}"))?
        .into_ssl(upstream.sni)
        .map_err(|e| format!("ssl sni: {e}"))?;
    let mut tls = SslStream::new(ssl, tcp).map_err(|e| format!("ssl wrap: {e}"))?;
    timeout(Duration::from_millis(3000), Pin::new(&mut tls).connect())
        .await
        .map_err(|_| "doh tls timeout".to_string())?
        .map_err(|e| format!("doh tls handshake: {e}"))?;

    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nAccept: application/dns-message\r\nContent-Type: application/dns-message\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        upstream.path,
        upstream.sni,
        dns_wire.len()
    );
    tls.write_all(req.as_bytes())
        .await
        .map_err(|e| format!("doh write hdr: {e}"))?;
    tls.write_all(dns_wire)
        .await
        .map_err(|e| format!("doh write body: {e}"))?;
    tls.flush()
        .await
        .map_err(|e| format!("doh flush: {e}"))?;

    let mut buf = Vec::with_capacity(2048);
    let read_res = timeout(Duration::from_millis(3000), async {
        let mut tmp = [0u8; 2048];
        loop {
            match tls.read(&mut tmp).await {
                Ok(0) => break Ok(()),
                Ok(n) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if buf.len() > 65_536 {
                        break Ok(());
                    }
                }
                Err(e) => break Err(e),
            }
        }
    })
    .await
    .map_err(|_| "doh read timeout".to_string())?;
    if let Err(e) = read_res {
        if buf.is_empty() {
            return Err(format!("doh read error: {e}"));
        }
    }

    let decoded = extract_http1_body(&buf)?;
    parse_dns_response(&decoded)
}

async fn race_fastest_cf_ip(candidates: &[Ipv4Addr]) -> Option<Ipv4Addr> {
    if candidates.is_empty() {
        return None;
    }
    let mut set = JoinSet::new();
    for &ip in candidates.iter().take(4) {
        set.spawn(async move {
            let addr = SocketAddr::new(IpAddr::V4(ip), 443);
            match net_bind::connect_tcp(addr, Duration::from_millis(2000)).await {
                Ok(_) => Some(ip),
                Err(_) => None,
            }
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok(Some(ip)) = res {
            set.abort_all();
            return Some(ip);
        }
    }
    None
}

/// Concurrent TCP-connect preference ordering for transparent tunnel candidate addresses.
/// Probes up to 6 candidates in parallel over the active `net_bind` interface and moves the
/// fastest reachable candidate to position `0`, pushing early-failed candidates to the back.
pub async fn order_socket_addrs_by_fast_tcp(
    addrs: &[SocketAddr],
    probe_timeout: Duration,
) -> Vec<SocketAddr> {
    if addrs.len() <= 1 {
        return addrs.to_vec();
    }
    let probe_limit = addrs.len().min(6);
    let mut failed_early = vec![false; addrs.len()];
    let mut set = JoinSet::new();
    for (idx, &addr) in addrs.iter().enumerate().take(probe_limit) {
        set.spawn(async move {
            let ok = net_bind::connect_tcp(addr, probe_timeout).await.is_ok();
            (idx, addr, ok)
        });
    }

    let mut winner: Option<(usize, SocketAddr)> = None;
    while let Some(res) = set.join_next().await {
        if let Ok((idx, addr, ok)) = res {
            if ok {
                winner = Some((idx, addr));
                set.abort_all();
                break;
            } else {
                failed_early[idx] = true;
            }
        }
    }

    let Some((win_idx, win_addr)) = winner else {
        return addrs.to_vec();
    };

    let mut ordered = Vec::with_capacity(addrs.len());
    ordered.push(win_addr);
    for (idx, &addr) in addrs.iter().enumerate() {
        if idx != win_idx && !failed_early[idx] {
            ordered.push(addr);
        }
    }
    for (idx, &addr) in addrs.iter().enumerate() {
        if idx != win_idx && failed_early[idx] {
            ordered.push(addr);
        }
    }
    ordered
}

pub async fn order_candidates_by_fast_tcp(candidates: &[Ipv4Addr], port: u16) -> Vec<Ipv4Addr> {
    if candidates.len() <= 1 {
        return candidates.to_vec();
    }
    let sock_addrs: Vec<SocketAddr> = candidates
        .iter()
        .map(|&ip| SocketAddr::new(IpAddr::V4(ip), port))
        .collect();
    order_socket_addrs_by_fast_tcp(&sock_addrs, Duration::from_millis(1800))
        .await
        .into_iter()
        .filter_map(|sa| match sa.ip() {
            IpAddr::V4(v4) => Some(v4),
            IpAddr::V6(_) => None,
        })
        .collect()
}

/// Probes candidate transparent-tunnel endpoints with a real plain-SNI verified TLS handshake
/// matching what Chromium WebView / WebView2 sends over HTTP `CONNECT`.
///
/// Any candidate that accepts TCP `SYN-ACK` but drops or resets TLS `ClientHello` is excluded
/// whenever at least one TLS-verified candidate succeeds. Once the first verified candidate wins,
/// a brief grace window collects additional fast verified backups before aborting slow/dead probes.
pub async fn order_socket_addrs_by_verified_tls(
    tls_connector: &Arc<SslConnector>,
    sni_host: &str,
    addrs: &[SocketAddr],
    tcp_timeout: Duration,
    tls_timeout: Duration,
) -> (Vec<SocketAddr>, bool) {
    if addrs.is_empty() {
        return (Vec::new(), false);
    }
    let probe_limit = addrs.len().min(6);
    let mut set = JoinSet::new();
    for &addr in addrs.iter().take(probe_limit) {
        let connector = Arc::clone(tls_connector);
        let sni = sni_host.to_string();
        set.spawn(async move {
            let Ok((tcp, _)) = net_bind::connect_tcp(addr, tcp_timeout).await else {
                return (addr, false);
            };
            let Ok(cfg) = connector.configure() else {
                return (addr, false);
            };
            let Ok(ssl) = cfg.into_ssl(&sni) else {
                return (addr, false);
            };
            let Ok(mut tls) = SslStream::new(ssl, tcp) else {
                return (addr, false);
            };
            let ok = matches!(
                timeout(tls_timeout, Pin::new(&mut tls).connect()).await,
                Ok(Ok(()))
            );
            (addr, ok)
        });
    }

    let mut winners: Vec<SocketAddr> = Vec::new();
    let mut grace_deadline: Option<Instant> = None;

    loop {
        let joined = if let Some(deadline) = grace_deadline {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            match timeout(remaining, set.join_next()).await {
                Ok(Some(res)) => res,
                Ok(None) | Err(_) => break,
            }
        } else {
            match set.join_next().await {
                Some(res) => res,
                None => break,
            }
        };

        if let Ok((addr, true)) = joined {
            if !winners.contains(&addr) {
                winners.push(addr);
            }
            if grace_deadline.is_none() {
                // Allow a short 400ms grace window so a second verified Cloudflare Anycast IP can
                // also finish and stay in `host_cache` for instant failover if the primary degrades.
                grace_deadline = Some(Instant::now() + Duration::from_millis(400));
            }
            if winners.len() >= 2 && (winners.len() >= 3 || winners.len() >= probe_limit) {
                break;
            }
        }
    }
    set.abort_all();

    if !winners.is_empty() {
        return (winners, true);
    }
    (
        order_socket_addrs_by_fast_tcp(addrs, Duration::from_millis(1800)).await,
        false,
    )
}

pub async fn order_candidates_by_verified_tls(
    tls_connector: &Arc<SslConnector>,
    sni_host: &str,
    candidates: &[Ipv4Addr],
    port: u16,
) -> (Vec<Ipv4Addr>, bool) {
    if candidates.is_empty() {
        return (Vec::new(), false);
    }
    let sock_addrs: Vec<SocketAddr> = candidates
        .iter()
        .map(|&ip| SocketAddr::new(IpAddr::V4(ip), port))
        .collect();
    let (ordered_addrs, verified) = order_socket_addrs_by_verified_tls(
        tls_connector,
        sni_host,
        &sock_addrs,
        Duration::from_millis(1600),
        Duration::from_millis(2000),
    )
    .await;
    let ips = ordered_addrs
        .into_iter()
        .filter_map(|sa| match sa.ip() {
            IpAddr::V4(v4) => Some(v4),
            IpAddr::V6(_) => None,
        })
        .collect();
    (ips, verified)
}

fn is_cloudflare_zone_host(clean_host: &str) -> bool {
    clean_host == "challenges.cloudflare.com"
        || clean_host == "cloudflare.com"
        || clean_host.ends_with(".cloudflare.com")
        || clean_host == "cloudflareinsights.com"
        || clean_host.ends_with(".cloudflareinsights.com")
}

/// Validates that an IPv4 address belongs to any official Cloudflare public Anycast range
/// (including `104.16.0.0/15`, which legitimately serves `challenges.cloudflare.com`).
pub fn is_cloudflare_anycast_ipv4(ip: Ipv4Addr) -> bool {
    if !is_valid_public_ipv4(ip) {
        return false;
    }
    let v = u32::from(ip);
    in_cidr(v, 104, 16, 0, 0, 15)
        || in_cidr(v, 173, 245, 48, 0, 20)
        || in_cidr(v, 103, 21, 244, 0, 22)
        || in_cidr(v, 103, 22, 200, 0, 22)
        || in_cidr(v, 103, 31, 4, 0, 22)
        || in_cidr(v, 141, 101, 64, 0, 18)
        || in_cidr(v, 108, 162, 192, 0, 18)
        || in_cidr(v, 190, 93, 240, 0, 20)
        || in_cidr(v, 188, 114, 96, 0, 20)
        || in_cidr(v, 197, 234, 240, 0, 22)
        || in_cidr(v, 198, 41, 128, 0, 17)
        || in_cidr(v, 162, 158, 0, 0, 15)
        || in_cidr(v, 104, 18, 0, 0, 15)
        || in_cidr(v, 104, 20, 0, 0, 14)
        || in_cidr(v, 104, 24, 0, 0, 14)
        || in_cidr(v, 172, 64, 0, 0, 13)
        || in_cidr(v, 131, 0, 72, 0, 22)
}

pub fn is_valid_public_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    if ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
    {
        return false;
    }
    // 100.64.0.0/10 CGNAT
    if o[0] == 100 && (o[1] & 0xC0) == 64 {
        return false;
    }
    // 198.18.0.0/15 Clash / Sing-box FakeIP + benchmarking range
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    // Reserved 240.0.0.0/4
    if o[0] >= 240 {
        return false;
    }
    true
}

fn in_cidr(val: u32, a: u8, b: u8, c: u8, d: u8, prefix: u32) -> bool {
    let base = u32::from(Ipv4Addr::new(a, b, c, d));
    let mask = if prefix == 0 { 0 } else { !0u32 << (32 - prefix) };
    (val & mask) == (base & mask)
}

/// Validates that an IPv4 address belongs to Cloudflare's public Anycast ranges that serve
/// `linux.do` (filtering both GFW-poisoned Twitter/Facebook IPs returned by domestic DoH and
/// `104.16.0.0/15` Enterprise-only nodes that return HTTP 403 error code 1034).
pub fn is_cloudflare_for_linux_do(ip: Ipv4Addr) -> bool {
    if !is_valid_public_ipv4(ip) {
        return false;
    }
    let o = ip.octets();
    if o[0] == 104 && (o[1] == 16 || o[1] == 17) {
        return false;
    }
    let v = u32::from(ip);
    in_cidr(v, 173, 245, 48, 0, 20)
        || in_cidr(v, 103, 21, 244, 0, 22)
        || in_cidr(v, 103, 22, 200, 0, 22)
        || in_cidr(v, 103, 31, 4, 0, 22)
        || in_cidr(v, 141, 101, 64, 0, 18)
        || in_cidr(v, 108, 162, 192, 0, 18)
        || in_cidr(v, 190, 93, 240, 0, 20)
        || in_cidr(v, 188, 114, 96, 0, 20)
        || in_cidr(v, 197, 234, 240, 0, 22)
        || in_cidr(v, 198, 41, 128, 0, 17)
        || in_cidr(v, 162, 158, 0, 0, 15)
        || in_cidr(v, 104, 18, 0, 0, 15)
        || in_cidr(v, 104, 20, 0, 0, 14)
        || in_cidr(v, 104, 24, 0, 0, 14)
        || in_cidr(v, 172, 64, 0, 0, 13)
        || in_cidr(v, 131, 0, 72, 0, 22)
}

fn same_cf_prefix16(a: Ipv4Addr, b: Ipv4Addr) -> bool {
    let ao = a.octets();
    let bo = b.octets();
    ao[0] == bo[0] && ao[1] == bo[1]
}

#[cfg(test)]
fn all_share_same_prefix16(candidates: &[Ipv4Addr]) -> bool {
    let Some(&first) = candidates.first() else {
        return false;
    };
    candidates.len() >= 2 && candidates.iter().all(|&ip| same_cf_prefix16(first, ip))
}

/// Orders candidate IPs so healthy IPs from distinct `/16` Cloudflare prefixes lead the slice,
/// followed by additional healthy IPs, with recently degraded IPs pushed to the tail.
pub(crate) fn order_candidates_by_diversity(
    candidates: &[Ipv4Addr],
    degraded: &HashMap<Ipv4Addr, Instant>,
) -> Vec<Ipv4Addr> {
    let mut healthy_first_per_prefix: Vec<Ipv4Addr> = Vec::new();
    let mut healthy_same_prefix: Vec<Ipv4Addr> = Vec::new();
    let mut seen_prefixes: Vec<(u8, u8)> = Vec::new();
    let mut bad_tail: Vec<Ipv4Addr> = Vec::new();

    for &ip in candidates {
        if degraded.contains_key(&ip) {
            if !bad_tail.contains(&ip) {
                bad_tail.push(ip);
            }
            continue;
        }
        let o = ip.octets();
        let prefix = (o[0], o[1]);
        if !seen_prefixes.contains(&prefix) {
            seen_prefixes.push(prefix);
            healthy_first_per_prefix.push(ip);
        } else {
            healthy_same_prefix.push(ip);
        }
    }

    let mut ordered = Vec::with_capacity(candidates.len());
    ordered.extend(healthy_first_per_prefix);
    ordered.extend(healthy_same_prefix);
    ordered.extend(bad_tail);
    ordered
}

fn rotate_cached_sticky_ip(
    cached: &mut EchBootstrap,
    degraded: &HashMap<Ipv4Addr, Instant>,
) -> Option<Ipv4Addr> {
    if cached.candidates.len() <= 1 {
        return None;
    }
    let current = cached.sticky_ip;
    let len = cached.candidates.len();
    let pos = cached
        .candidates
        .iter()
        .position(|&ip| ip == current)
        .unwrap_or(0);

    // 1. Prefer a non-degraded candidate in a distinct `/16` prefix from the failed IP.
    for step in 1..len {
        let cand = cached.candidates[(pos + step) % len];
        if !degraded.contains_key(&cand) && !same_cf_prefix16(cand, current) {
            cached.sticky_ip = cand;
            return Some(cand);
        }
    }
    // 2. Fall back to any non-degraded candidate different from current.
    for step in 1..len {
        let cand = cached.candidates[(pos + step) % len];
        if !degraded.contains_key(&cand) {
            cached.sticky_ip = cand;
            return Some(cand);
        }
    }
    // 3. All candidates are degraded: still prefer a different `/16` prefix before circular next.
    for step in 1..len {
        let cand = cached.candidates[(pos + step) % len];
        if !same_cf_prefix16(cand, current) {
            cached.sticky_ip = cand;
            return Some(cand);
        }
    }
    let next = cached.candidates[(pos + 1) % len];
    cached.sticky_ip = next;
    Some(next)
}

fn extract_http1_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let Some(hdr_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("incomplete HTTP/1.1 DoH response".to_string());
    };
    let head = std::str::from_utf8(&raw[..hdr_end]).unwrap_or("");
    let status_line = head.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(format!("non-200 DoH status: {status_line}"));
    }
    let body = &raw[hdr_end + 4..];
    if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        return decode_chunked_body(body);
    }
    Ok(body.to_vec())
}

fn decode_chunked_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let Some(rel_crlf) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            return Err("malformed chunked header".to_string());
        };
        let line = std::str::from_utf8(&raw[pos..pos + rel_crlf])
            .map_err(|_| "invalid chunked size line".to_string())?;
        let hex_len = line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_len, 16)
            .map_err(|_| format!("invalid chunk len '{hex_len}'"))?;
        pos += rel_crlf + 2;
        if chunk_len == 0 {
            return Ok(out);
        }
        let end = pos.checked_add(chunk_len).ok_or("chunk overflow")?;
        if end + 2 > raw.len() {
            return Err("truncated chunked body".to_string());
        }
        out.extend_from_slice(&raw[pos..end]);
        pos = end + 2;
    }
    Ok(out)
}

/// Encodes a standard RFC 1035 / RFC 8484 DNS query wire packet.
pub fn build_dns_query(domain: &str, qtype: u16) -> Vec<u8> {
    let mut buf = Vec::with_capacity(64);
    // Header: ID = 0 (recommended by RFC 8484), RD = 1, QDCOUNT = 1
    buf.extend_from_slice(&[
        0x00, 0x00, // ID
        0x01, 0x00, // Flags: standard query with RD
        0x00, 0x01, // QDCOUNT
        0x00, 0x00, // ANCOUNT
        0x00, 0x00, // NSCOUNT
        0x00, 0x00, // ARCOUNT
    ]);
    for label in domain.trim_end_matches('.').split('.') {
        let bytes = label.as_bytes();
        let len = bytes.len().min(63);
        buf.push(len as u8);
        buf.extend_from_slice(&bytes[..len]);
    }
    buf.push(0x00);
    buf.extend_from_slice(&qtype.to_be_bytes());
    buf.extend_from_slice(&1u16.to_be_bytes()); // QCLASS = IN
    buf
}

/// Parses an RFC 1035 / RFC 9460 DNS response wire packet for `A` (Type 1) and
/// `HTTPS` (Type 65) `EchConfigList` (SvcParam key=5) / `ipv4hint` (key=4) records.
pub fn parse_dns_response(pkt: &[u8]) -> Result<ParsedDnsResponse, String> {
    if pkt.len() < 12 {
        return Err("dns packet shorter than header".to_string());
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]) as usize;
    let ancount = u16::from_be_bytes([pkt[6], pkt[7]]) as usize;

    let mut off = 12usize;
    for _ in 0..qdcount {
        off = skip_dns_name(pkt, off)?;
        off = off.checked_add(4).ok_or("dns question truncated")?;
        if off > pkt.len() {
            return Err("dns question past packet end".to_string());
        }
    }

    let mut out = ParsedDnsResponse::default();
    let mut min_ttl = u32::MAX;

    for _ in 0..ancount {
        if off >= pkt.len() {
            break;
        }
        off = skip_dns_name(pkt, off)?;
        if off + 10 > pkt.len() {
            return Err("dns rr header truncated".to_string());
        }
        let rtype = u16::from_be_bytes([pkt[off], pkt[off + 1]]);
        let rclass = u16::from_be_bytes([pkt[off + 2], pkt[off + 3]]);
        let ttl = u32::from_be_bytes([pkt[off + 4], pkt[off + 5], pkt[off + 6], pkt[off + 7]]);
        let rdlength = u16::from_be_bytes([pkt[off + 8], pkt[off + 9]]) as usize;
        off += 10;
        let rdend = off.checked_add(rdlength).ok_or("dns rdata overflow")?;
        if rdend > pkt.len() {
            return Err("dns rdata truncated".to_string());
        }
        let rdata = &pkt[off..rdend];
        off = rdend;

        if rclass != 1 {
            continue;
        }
        min_ttl = min_ttl.min(ttl);

        match rtype {
            QTYPE_A if rdata.len() == 4 => {
                out.ipv4
                    .push(Ipv4Addr::new(rdata[0], rdata[1], rdata[2], rdata[3]));
            }
            QTYPE_HTTPS => {
                parse_https_svcb_rdata(rdata, &mut out);
            }
            _ => {}
        }
    }

    out.min_ttl_secs = if min_ttl == u32::MAX { 180 } else { min_ttl };
    Ok(out)
}

fn parse_https_svcb_rdata(rdata: &[u8], out: &mut ParsedDnsResponse) {
    if rdata.len() < 3 {
        return;
    }
    // 2 bytes SvcPriority + TargetName (uncompressed in SVCB per RFC 9460 §2.2, allow pointer gracefully)
    let priority = u16::from_be_bytes([rdata[0], rdata[1]]);
    if priority == 0 {
        return; // AliasMode carries no SvcParams
    }
    let Ok(mut pos) = skip_dns_name(rdata, 2) else {
        return;
    };
    while pos + 4 <= rdata.len() {
        let key = u16::from_be_bytes([rdata[pos], rdata[pos + 1]]);
        let val_len = u16::from_be_bytes([rdata[pos + 2], rdata[pos + 3]]) as usize;
        pos += 4;
        if pos + val_len > rdata.len() {
            break;
        }
        let val = &rdata[pos..pos + val_len];
        pos += val_len;
        if key == SVC_PARAM_ECH && !val.is_empty() {
            out.ech_configs.push(val.to_vec());
        } else if key == SVC_PARAM_IPV4HINT {
            for chunk in val.chunks_exact(4) {
                out.ipv4_hints
                    .push(Ipv4Addr::new(chunk[0], chunk[1], chunk[2], chunk[3]));
            }
        }
    }
}

fn skip_dns_name(pkt: &[u8], mut off: usize) -> Result<usize, String> {
    let mut jumped = 0usize;
    loop {
        if off >= pkt.len() {
            return Err("dns name out of bounds".to_string());
        }
        let len = pkt[off];
        if len == 0 {
            return Ok(off + 1);
        }
        if (len & 0xC0) == 0xC0 {
            if off + 1 >= pkt.len() {
                return Err("dns compression pointer truncated".to_string());
            }
            return Ok(off + 2);
        }
        if (len & 0xC0) != 0 {
            return Err("invalid dns label bits".to_string());
        }
        let step = 1usize + len as usize;
        off = off.checked_add(step).ok_or("dns name offset overflow")?;
        jumped += 1;
        if jumped > 128 {
            return Err("dns name too deep".to_string());
        }
    }
}

#[cfg(test)]
mod resolver_tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn bootstrap_failure_is_limited_to_overlapping_lookups_on_the_same_network() {
        let request = Instant::now();
        let failure = BootstrapFailure {
            network_gen: 2,
            finished_at: request + Duration::from_millis(50),
            error: "fixture offline".into(),
        };
        assert!(failure.covers(2, request));
        assert!(!failure.covers(3, request));
        assert!(!failure.covers(2, failure.finished_at));
        assert!(!failure.covers(2, failure.finished_at + Duration::from_millis(1)));
    }

    #[test]
    fn hints_alone_cannot_win_an_ech_race() {
        let resolver = DohResolver::new().unwrap();
        let mut response = ParsedDnsResponse {
            ipv4_hints: vec![CURATED_CF_IPS[0]],
            ..Default::default()
        };
        assert!(resolver.usable_response(DnsGoal::AddressHints, &mut response));
        assert!(!resolver.usable_response(DnsGoal::Ech, &mut response));
        assert!(!resolver.usable_response(DnsGoal::Ipv4, &mut response));
    }

    #[test]
    fn malformed_configs_are_removed_before_selecting_or_caching_an_answer() {
        let resolver = DohResolver::new().unwrap();
        let mut response = ParsedDnsResponse {
            ech_configs: vec![vec![0xfe, 13, 255, 255, 255], vec![0, 5, 0xfe, 13, 0, 1, 0]],
            ..Default::default()
        };
        assert!(!resolver.usable_response(DnsGoal::Ech, &mut response));
        let valid = base64::engine::general_purpose::STANDARD
            .decode("AD7+DQA6AAAgACC7Lynj4wV+BBnVL8X0QRh3b422HOpP33YHm5NgbFpiSAAIAAEAAQABAAMAB2VjaC5jb20AAA==")
            .unwrap();
        response.ech_configs = vec![vec![0], valid.clone()];
        assert!(resolver.usable_response(DnsGoal::Ech, &mut response));
        assert_eq!(response.ech_configs, vec![valid]);
    }

    #[test]
    fn all_share_same_prefix16_detects_single_subnet_clusters() {
        assert!(!all_share_same_prefix16(&[]));
        assert!(!all_share_same_prefix16(&[Ipv4Addr::new(104, 16, 123, 96)]));
        assert!(all_share_same_prefix16(&[
            Ipv4Addr::new(104, 16, 123, 96),
            Ipv4Addr::new(104, 16, 124, 96),
        ]));
        assert!(!all_share_same_prefix16(&[
            Ipv4Addr::new(104, 16, 123, 96),
            Ipv4Addr::new(172, 66, 166, 61),
        ]));
    }

    #[tokio::test]
    async fn order_socket_addrs_by_verified_tls_excludes_tcp_open_tls_blackhole() {
        use boring2::ssl::SslAcceptor;
        use tokio::net::TcpListener;

        let (ca_cert_pem, ca_key_pem) = crate::ca::generate_root_ca_pem().unwrap();
        let ca = crate::ca::CaAuthority::from_pem(&ca_cert_pem, &ca_key_pem).unwrap();
        let leaf = ca.leaf_for_host("challenges.cloudflare.com").unwrap();
        let mut acceptor_builder = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
        acceptor_builder.set_certificate(&leaf.cert).unwrap();
        let _ = acceptor_builder.add_extra_chain_cert(ca.root_cert().clone());
        acceptor_builder.set_private_key(&leaf.key).unwrap();
        acceptor_builder.check_private_key().unwrap();
        let leaf_acceptor: SslAcceptor = acceptor_builder.build();

        let mut builder = SslConnector::builder(SslMethod::tls_client()).unwrap();
        builder.set_verify(SslVerifyMode::PEER);
        let mut store = X509StoreBuilder::new().unwrap();
        store
            .add_cert(X509::from_pem(ca_cert_pem.as_bytes()).unwrap())
            .unwrap();
        builder.set_cert_store(store.build());
        let connector = Arc::new(builder.build());

        // Blackhole 1: accepts TCP immediately and drops the socket before TLS ServerHello.
        let blackhole_drop = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let drop_addr = blackhole_drop.local_addr().unwrap();
        let drop_task = tokio::spawn(async move {
            if let Ok((stream, _)) = blackhole_drop.accept().await {
                drop(stream);
            }
        });

        // Blackhole 2: accepts TCP immediately and silently stalls without replying.
        let blackhole_stall = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stall_addr = blackhole_stall.local_addr().unwrap();
        let stall_task = tokio::spawn(async move {
            if let Ok((_stream, _)) = blackhole_stall.accept().await {
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });

        // Healthy TLS server: slightly delayed, completes verified TLS for challenges.cloudflare.com.
        let healthy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_addr = healthy.local_addr().unwrap();
        let healthy_task = tokio::spawn(async move {
            if let Ok((stream, _)) = healthy.accept().await {
                tokio::time::sleep(Duration::from_millis(40)).await;
                let ssl = boring2::ssl::Ssl::new(leaf_acceptor.context()).unwrap();
                let mut tls = SslStream::new(ssl, stream).unwrap();
                let _ = Pin::new(&mut tls).accept().await;
            }
        });

        let (ordered, verified) = order_socket_addrs_by_verified_tls(
            &connector,
            "challenges.cloudflare.com",
            &[drop_addr, stall_addr, healthy_addr],
            Duration::from_millis(400),
            Duration::from_millis(500),
        )
        .await;

        assert!(verified, "healthy TLS candidate must verify cleanly");
        assert_eq!(
            ordered,
            vec![healthy_addr],
            "TCP-open/TLS-blackholed candidates must be excluded from verified winners"
        );

        drop_task.abort();
        stall_task.abort();
        healthy_task.abort();

        // When ZERO candidates speak valid TLS, fallback returns TCP-ordered candidates with verified = false.
        let tcp_only = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tcp_only_addr = tcp_only.local_addr().unwrap();
        let tcp_only_task = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((stream, _)) = tcp_only.accept().await {
                    drop(stream);
                }
            }
        });

        let (fallback, fallback_verified) = order_socket_addrs_by_verified_tls(
            &connector,
            "challenges.cloudflare.com",
            &[tcp_only_addr],
            Duration::from_millis(300),
            Duration::from_millis(300),
        )
        .await;
        assert!(!fallback_verified);
        assert_eq!(fallback, vec![tcp_only_addr]);
        tcp_only_task.abort();
    }

    #[test]
    fn challenge_penalty_ttl_outlives_transport_ttl_and_is_never_shortened() {
        let resolver = DohResolver::new().unwrap();
        let bad_ip = Ipv4Addr::new(104, 18, 10, 118);
        resolver.mark_sticky_ip_degraded_with_ttl(bad_ip, CHALLENGE_DEGRADED_STICKY_IP_TTL);
        let long_exp = *resolver.snapshot_active_degraded_ips().get(&bad_ip).unwrap();
        // A subsequent shorter 120s transport mark must NEVER shorten the 30-minute challenge penalty
        resolver.mark_sticky_ip_degraded(bad_ip);
        let after_short_exp = *resolver.snapshot_active_degraded_ips().get(&bad_ip).unwrap();
        assert!(after_short_exp >= long_exp);
        assert!(
            after_short_exp.saturating_duration_since(Instant::now())
                > Duration::from_secs(25 * 60)
        );
    }
}
