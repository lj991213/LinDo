package do_.linux.lindo.core.network

import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * 智能防污染 DNS 解析器（内置运营商抢答识别与 DoH 自愈）：
 * 1. 当系统处于 VPN / Clash TUN / 显式代理环境时，100% 透传系统 DNS（完整保留 `198.18.0.0/15` Fake-IP 路由）；
 * 2. 当处于直连运营商 / 校园网环境时，优先走毫秒级系统 DNS，自动识别并剔除 DNS 抢答污染地址（`0.0.0.0`、`127.x`、无 VPN 下的残留 `198.18.x` 等）；
 * 3. 一旦系统 DNS 解析失败或返回污染结果，自动切换至纯 IP 直连的阿里云 (`223.5.5.5`) / DNSPod (`1.12.12.12`) HTTPS DoH，并按 TTL 内存缓存。
 */
object SmartDohDns : Dns {
    private data class CachedDnsEntry(
        val addresses: List<InetAddress>,
        val expiresAtMs: Long
    )

    private const val FAKE_IP_PROBE_CACHE_TTL_MS = 15_000L
    private const val FAKE_IP_PROBE_TIMEOUT_MS = 500
    private val cache = ConcurrentHashMap<String, CachedDnsEntry>()
    private val fakeIpReachabilityCache = ConcurrentHashMap<String, Pair<Boolean, Long>>()
    private val json = Json { ignoreUnknownKeys = true }

    private val dohEndpoints = listOf(
        "https://223.5.5.5/resolve",
        "https://1.12.12.12/resolve"
    )

    private val bootstrapClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .dns(Dns.SYSTEM)
            .connectTimeout(2500, TimeUnit.MILLISECONDS)
            .readTimeout(2500, TimeUnit.MILLISECONDS)
            .callTimeout(3500, TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }

    @Volatile
    var vpnOrProxyDetector: (() -> Boolean)? = null

    @Volatile
    var onFakeIpObserved: ((hostname: String, ip: String) -> Unit)? = null

    @Volatile
    internal var systemLookupOverride: ((String) -> List<InetAddress>)? = null

    @Volatile
    internal var fakeIpReachabilityProber: ((InetAddress) -> Boolean)? = null

    private fun isFakeIpReachable(addr: InetAddress): Boolean {
        val custom = fakeIpReachabilityProber
        if (custom != null) return runCatching { custom(addr) }.getOrDefault(false)
        val key = addr.hostAddress.orEmpty()
        val now = System.currentTimeMillis()
        fakeIpReachabilityCache[key]?.let { (reachable, expiresAt) ->
            if (expiresAt > now) return reachable
        }
        val reachable = runCatching {
            java.net.Socket().use { sock ->
                sock.connect(java.net.InetSocketAddress(addr, 443), FAKE_IP_PROBE_TIMEOUT_MS)
            }
            true
        }.getOrDefault(false)
        fakeIpReachabilityCache[key] = reachable to (now + FAKE_IP_PROBE_CACHE_TTL_MS)
        return reachable
    }

    @Volatile internal var proxyForHost: ((String) -> Boolean)? = null

    fun isProxyOrVpnActive(host: String = "linux.do"): Boolean {
        if (runCatching { vpnOrProxyDetector?.invoke() == true }.getOrDefault(false)) return true
        return runCatching { proxyForHost?.invoke(host) }.getOrNull() ?: ForumProxy.configured(host)
    }

    /**
     * Detects RFC 2544 / Clash / Mihomo / Sing-box Fake-IP (`198.18.0.0/15`).
     * Returned by OS DNS when the device sits behind an upstream transparent Fake-IP soft-router
     * (e.g., OpenWrt/Mihomo 旁路由) even when Android itself has no active local VPN interface.
     */
    internal fun isFakeIpV4(addr: InetAddress): Boolean {
        if (addr !is Inet4Address) return false
        val b = addr.address
        val o0 = b[0].toInt() and 0xFF
        val o1 = b[1].toInt() and 0xFF
        return o0 == 198 && (o1 == 18 || o1 == 19)
    }

    internal fun isPoisonedDirectIp(addr: InetAddress): Boolean {
        if (addr.isAnyLocalAddress || addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isMulticastAddress) {
            return true
        }
        if (addr is Inet4Address) {
            val b = addr.address
            val o0 = b[0].toInt() and 0xFF
            // RFC 2544 benchmark / Clash Fake-IP range (198.18.0.0/15) is invalid in public DoH answers
            if (isFakeIpV4(addr)) return true
            // Reserved documentation / 0.x / 240+ bogons
            if (o0 == 0 || o0 >= 240) return true
        }
        return false
    }

    private fun lookupSystem(hostname: String): List<InetAddress> =
        (systemLookupOverride ?: Dns.SYSTEM::lookup).invoke(hostname)

    override fun lookup(hostname: String): List<InetAddress> {
        val cleanHost = hostname.trim().lowercase()
        if (cleanHost.isEmpty()) throw UnknownHostException("Empty hostname")
        if (EchRoutingPolicy.mode == EchRoutingMode.SYSTEM_DEFAULT) return lookupSystem(hostname)

        // IP literals & localhost never need DoH
        if (cleanHost == "localhost" || cleanHost.endsWith(".local")) {
            return lookupSystem(hostname)
        }

        // Preserve Fake-IP & TUN DNS strictly when VPN or proxy is active
        if (isProxyOrVpnActive(cleanHost)) {
            return lookupSystem(hostname)
        }

        val now = System.currentTimeMillis()
        cache[cleanHost]?.let { cached ->
            if (cached.expiresAtMs > now && cached.addresses.isNotEmpty()) {
                return cached.addresses
            }
        }

        val systemResolved = runCatching { lookupSystem(hostname) }.getOrNull()
        // If OS DNS returns an RFC 2544 Fake-IP (198.18.0.0/15) before EchGatewayManager's async
        // Fake-IP probe settles (soft-router/旁路由 cold start), verify TCP :443 reachability first:
        // - Live soft-router Fake-IP SYN-ACKs in ~1–5ms -> preserve it (no split China DoH egress)
        //   and notify EchGatewayManager ONLY for first-party/CDN hosts (`shouldMitmHost`);
        // - Stale leftover Clash/Mihomo DNS cache after VPN off is unreachable -> fall through to
        //   filter + DoH self-healing so direct users never get locked offline.
        val observedFakeIp = systemResolved?.firstOrNull(::isFakeIpV4)
        if (observedFakeIp != null && isFakeIpReachable(observedFakeIp)) {
            if (EchRoutingPolicy.shouldMitmHost(cleanHost)) {
                runCatching { onFakeIpObserved?.invoke(cleanHost, observedFakeIp.hostAddress.orEmpty()) }
            }
            return systemResolved
        }
        val cleanSystemIps = systemResolved?.filterNot(::isPoisonedDirectIp).orEmpty()
        if (cleanSystemIps.isNotEmpty()) {
            return cleanSystemIps
        }

        // System DNS failed or returned poisoned sinkhole IPs -> resolve via IP-literal HTTPS DoH
        val dohResolved = resolveViaDoh(cleanHost)
        if (dohResolved.isNotEmpty()) {
            return dohResolved
        }

        if (!systemResolved.isNullOrEmpty()) {
            return systemResolved
        }
        throw UnknownHostException("Unable to resolve host $hostname via system DNS or DoH")
    }

    internal fun parseDohJsonAnswers(hostname: String, rawJson: String): Pair<List<InetAddress>, Long> {
        val root = runCatching { json.parseToJsonElement(rawJson).jsonObject }.getOrNull()
            ?: return emptyList<InetAddress>() to 120_000L
        val status = root["Status"]?.jsonPrimitive?.intOrNull ?: 0
        if (status != 0) return emptyList<InetAddress>() to 60_000L

        val answers = root["Answer"]?.let { runCatching { it.jsonArray }.getOrNull() }
            ?: return emptyList<InetAddress>() to 60_000L

        val out = ArrayList<InetAddress>()
        var minTtlSec = 300L
        for (el in answers) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val type = obj["type"]?.jsonPrimitive?.intOrNull ?: continue
            val data = obj["data"]?.jsonPrimitive?.content?.trim().orEmpty()
            val ttl = obj["TTL"]?.jsonPrimitive?.intOrNull?.toLong() ?: 300L
            if (type == 1 || type == 28) {
                runCatching {
                    val parsedIp = InetAddress.getByName(data)
                    if (!isPoisonedDirectIp(parsedIp) &&
                        ((type == 1 && parsedIp is Inet4Address) || (type == 28 && parsedIp is Inet6Address))
                    ) {
                        out += InetAddress.getByAddress(hostname, parsedIp.address)
                        minTtlSec = minOf(minTtlSec, ttl.coerceIn(60L, 900L))
                    }
                }
            }
        }
        return out to (minTtlSec * 1000L)
    }

    private fun resolveViaDoh(hostname: String): List<InetAddress> {
        // Separate resolver failures from forum HTTP telemetry. Never log the
        // queried hostname, resolver URL or the response body.
        val outcomes = mutableListOf<String>()
        for ((index, endpoint) in dohEndpoints.withIndex()) {
            val url = "$endpoint?name=$hostname&type=1"
            val req = Request.Builder()
                .url(url)
                .header("Accept", "application/dns-json")
                .build()
            var status = 0
            val body = runCatching {
                bootstrapClient.newCall(req).execute().use { resp ->
                    status = resp.code
                    if (resp.isSuccessful) resp.body?.string() else null
                }
            }.getOrNull()
            val label = "resolver${index + 1}"
            if (!body.isNullOrBlank()) {
                val (addrs, ttlMs) = parseDohJsonAnswers(hostname, body)
                if (addrs.isNotEmpty()) {
                    cache[hostname] = CachedDnsEntry(
                        addresses = addrs,
                        expiresAtMs = System.currentTimeMillis() + ttlMs
                    )
                    if (outcomes.isNotEmpty()) logResolverFailure(outcomes, recovered = true)
                    return addrs
                }
            }
            outcomes += when {
                status == 0 -> "$label=transport_error"
                status in 200..299 -> "$label=no_usable_address"
                else -> "$label=http_$status"
            }
        }
        logResolverFailure(outcomes, recovered = false)
        return emptyList()
    }

    private var lastFailure: String? = null
    private var lastFailureNs = 0L
    private var suppressedFailures = 0

    @Synchronized
    internal fun logResolverFailure(outcomes: List<String>, recovered: Boolean) {
        val summary = "layer=dns transport=doh-json type=A ${outcomes.joinToString(" ")} fallbackSucceeded=$recovered"
        val now = System.nanoTime()
        if (lastFailure == summary && now - lastFailureNs < TimeUnit.SECONDS.toNanos(30)) {
            suppressedFailures++
            return
        }
        val previous = suppressedFailures
        lastFailure = summary
        lastFailureNs = now
        suppressedFailures = 0
        LinDoDiagnosticLogger.warn(
            DiagnosticCategory.NETWORK, "DnsResolver",
            "$summary priorSuppressed=$previous"
        )
    }

    @Synchronized
    fun clearCache() {
        lastFailure = null
        suppressedFailures = 0
        cache.clear()
        fakeIpReachabilityCache.clear()
    }
}
