package do_.linux.lindo.core.network

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import do_.linux.lindo.core.runUiSafeStateWrite
import java.net.InetAddress

enum class EchRoutingMode(
    val prefValue: String,
    val labelZh: String,
    val descZh: String
) {
    SMART_AUTO(
        prefValue = "smart_auto",
        labelZh = "智能推荐",
        descZh = "无代理时自动启用 ECH 免代理直连，开启代理或 VPN 时自动让行；切换实时生效，无需重启"
    ),
    SYSTEM_DEFAULT(
        prefValue = "system_default",
        labelZh = "跟随系统网络",
        descZh = "关闭内置 ECH 直连，完全沿用系统默认 DNS 与网络栈；切换实时生效，无需重启"
    );

    companion object {
        // Old direct-only preferences inherit the same proxy/VPN safeguards as smart mode.
        fun fromPref(raw: String?): EchRoutingMode = when (raw?.trim()?.lowercase()) {
            "system_default" -> SYSTEM_DEFAULT
            "ech_priority", "direct_only", "smart_bypass", "smart_auto" -> SMART_AUTO
            else -> SMART_AUTO
        }
    }
}

internal enum class SystemDnsClassification {
    FAKE_IP, PUBLIC, UNKNOWN;

    companion object {
        fun classify(addresses: List<InetAddress>): SystemDnsClassification {
            if (addresses.any { address ->
                    val octets = address.address
                    octets.size == 4 && (octets[0].toInt() and 0xff) == 198 &&
                        (octets[1].toInt() and 0xff) in 18..19
                }) return FAKE_IP
            return if (addresses.isNotEmpty() && addresses.all(::isPublic)) PUBLIC else UNKNOWN
        }

        private fun isPublic(address: InetAddress): Boolean {
            val octets = address.address.map { it.toInt() and 0xff }
            val (first, second, third) = octets
            if (octets.size == 16) {
                return first in 0x20..0x3f && !(first == 0x20 && second == 0x01 && third == 0x0d && octets[3] == 0xb8)
            }
            return first in 1..223 && first !in setOf(10, 127) &&
                !(first == 100 && second in 64..127) &&
                !(first == 169 && second == 254) &&
                !(first == 172 && second in 16..31) &&
                !(first == 192 && (second == 168 || (second == 0 && third in setOf(0, 2)) || (second == 88 && third == 99))) &&
                !(first == 198 && (second in 18..19 || (second == 51 && third == 100))) &&
                !(first == 203 && second == 0 && third == 113)
        }
    }
}

internal class FakeIpProbeHistory(private var provisional: Boolean = false) {
    var detected = provisional
        private set
    private var consecutivePublic = 0

    val confirmed get() = !provisional
    val awaitingSecondPublic get() = consecutivePublic > 0

    fun discardHint() {
        if (provisional) detected = false
        provisional = false
    }

    fun observe(result: SystemDnsClassification) {
        // A persisted hint may bridge an unknown startup only. A fresh public
        // answer overrides it. Two negatives are required after a live hit.
        if (result != SystemDnsClassification.UNKNOWN) discardHint()
        when (result) {
            SystemDnsClassification.FAKE_IP -> {
                detected = true
                consecutivePublic = 0
            }
            SystemDnsClassification.UNKNOWN -> consecutivePublic = 0
            SystemDnsClassification.PUBLIC -> if (detected && ++consecutivePublic >= 2) {
                detected = false
                consecutivePublic = 0
            }
        }
    }
}

data class EchRuntimeSnapshot(
    val supported: Boolean = false,
    val active: Boolean = false,
    val mode: EchRoutingMode = EchRoutingMode.SMART_AUTO,
    val listenPort: Int = 0,
    val okhttpBridgePort: Int = 0,
    val tlsBridgeOnly: Boolean = false,
    val stickyIp: String = "",
    val bypassVpnRequested: Boolean = false,
    val bypassVpnBound: Boolean = false,
    val physicalIface: String = "",
    val vpnActive: Boolean = false,
    val upstreamFakeIpDetected: Boolean = false,
    val vpnLockdownYielded: Boolean = false,
    val lastBindErrno: Int = 0,
    val echHandshakeCount: Long = 0L,
    val lastEchAccepted: Boolean = false,
    val lastError: String = "",
    val hasIpv4Route: Boolean = true,
    val privateDnsActive: Boolean = false
)

data class EchRouteDecision(
    val shouldRun: Boolean,
    val bypassVpn: Boolean,
    val yielded: Boolean
)

/**
 * Detects RFC 2544 / Clash / Mihomo / Sing-box Fake-IP & TUN ranges (`198.18.0.0/15` and `172.19.0.0/16`)
 * returned by OS DNS when the device sits behind an upstream transparent Fake-IP TUN/router
 * (e.g., macOS/Windows Clash TUN hosting an Android emulator, or an OpenWrt/Mihomo bypass gateway).
 * Mirrors Desktop's `is_fake_or_tun_ip` in `desktop-tauri/src-tauri/src/ech_desktop.rs`.
 */
fun isFakeOrTunIpv4Bytes(bytes: ByteArray?): Boolean {
    if (bytes == null || bytes.size != 4) return false
    val o0 = bytes[0].toInt() and 0xFF
    val o1 = bytes[1].toInt() and 0xFF
    return (o0 == 198 && (o1 == 18 || o1 == 19)) || (o0 == 172 && o1 == 19)
}

fun isFakeOrTunIpv4String(ip: String?): Boolean {
    val parts = ip?.trim()?.split('.') ?: return false
    if (parts.size != 4) return false
    val o0 = parts[0].toIntOrNull() ?: return false
    val o1 = parts[1].toIntOrNull() ?: return false
    val o2 = parts[2].toIntOrNull() ?: return false
    val o3 = parts[3].toIntOrNull() ?: return false
    if (o0 !in 0..255 || o1 !in 0..255 || o2 !in 0..255 || o3 !in 0..255) return false
    return (o0 == 198 && (o1 == 18 || o1 == 19)) || (o0 == 172 && o1 == 19)
}

/** Only smart mode on an unproxied IPv4 route may start the direct ECH gateway. */
fun decideEchGatewayRoute(
    mode: EchRoutingMode,
    vpnNow: Boolean,
    hasSysProxy: Boolean,
    upstreamFakeIpDetected: Boolean = false,
    hasIpv4Route: Boolean = true
): EchRouteDecision = EchRouteDecision(
    shouldRun = mode == EchRoutingMode.SMART_AUTO && hasIpv4Route &&
        !vpnNow && !hasSysProxy && !upstreamFakeIpDetected,
    bypassVpn = false,
    yielded = false
)

object EchRoutingPolicy {
    var mode by mutableStateOf(EchRoutingMode.SMART_AUTO)
        private set

    var snapshot by mutableStateOf(EchRuntimeSnapshot())
        private set

    @Volatile
    var onSelectMode: ((EchRoutingMode) -> Unit)? = null

    @Volatile var clearNetworkMemory: (() -> Boolean)? = null

    @Volatile
    var leafVerifier: ((derBytes: ByteArray, expectedHost: String) -> Boolean)? = null

    fun selectMode(next: EchRoutingMode) {
        runUiSafeStateWrite {
            mode = next
        }
        onSelectMode?.invoke(next)
    }

    fun publishSnapshot(next: EchRuntimeSnapshot) {
        runUiSafeStateWrite {
            mode = next.mode
            snapshot = next
        }
    }

    fun resetForTest() {
        onSelectMode = null
        clearNetworkMemory = null
        leafVerifier = null
        runUiSafeStateWrite {
            mode = EchRoutingMode.SMART_AUTO
            snapshot = EchRuntimeSnapshot()
        }
    }

    /**
     * Matches exact hosts routed through the local BoringSSL ECH terminator.
     * `challenges.cloudflare.com` and third-party domains intentionally return `false`
     * so Turnstile always runs end-to-end without TLS termination.
     */
    fun shouldMitmHost(host: String?): Boolean {
        val clean = host?.trim()?.trimEnd('.')?.lowercase().orEmpty()
        if (clean.isEmpty()) return false
        return clean == "linux.do" ||
            clean.endsWith(".linux.do") ||
            clean == "ldstatic.com" ||
            clean.endsWith(".ldstatic.com") ||
            clean == "idcflare.com" ||
            clean.endsWith(".idcflare.com")
    }

    /**
     * Returns the local BoringSSL gateway port to use for OkHttp requests to `shouldMitmHost` targets:
     * - Full ECH direct mode (`active == true`, `listenPort > 0`), or
     * - OkHttp-only `SystemTlsBridge` mode (`tlsBridgeOnly == true`, `okhttpBridgePort > 0`) when VPN /
     *   soft-router Fake-IP / system HTTP proxy is active, keeping WebView `ProxyController` untouched while
     *   eliminating raw Java Conscrypt TLS traffic to Cloudflare (`*.ldstatic.com` & `linux.do`).
     */
    fun activeOkHttpGatewayPort(snap: EchRuntimeSnapshot = snapshot): Int = when {
        snap.active && snap.listenPort > 0 -> snap.listenPort
        snap.tlsBridgeOnly && snap.okhttpBridgePort > 0 -> snap.okhttpBridgePort
        else -> 0
    }

    fun verifyGatewayLeaf(derBytes: ByteArray, expectedHost: String?): Boolean {
        val clean = expectedHost?.trim()?.trimEnd('.')?.lowercase().orEmpty()
        val gatewayAcceptsMitm = snapshot.active || (snapshot.tlsBridgeOnly && snapshot.okhttpBridgePort > 0)
        if (!gatewayAcceptsMitm || !shouldMitmHost(clean) || derBytes.isEmpty()) {
            return false
        }
        return leafVerifier?.invoke(derBytes, clean) == true
    }

    fun statusSubtitle(): String {
        val snap = snapshot
        if (!snap.supported) return "当前平台不适用"
        if (snap.lastError.isNotBlank() && !snap.active) {
            return "网关异常：${snap.lastError.take(48)}"
        }
        if (snap.mode == EchRoutingMode.SYSTEM_DEFAULT) {
            return "已关闭 · 使用系统默认网络"
        }
        if (snap.mode == EchRoutingMode.SMART_AUTO &&
            (snap.vpnActive || snap.upstreamFakeIpDetected || snap.vpnLockdownYielded) &&
            !snap.active
        ) {
            return "检测到代理/VPN · 已自动使用代理通道（关闭代理后自动启用直连）"
        }
        if (snap.mode == EchRoutingMode.SMART_AUTO && !snap.hasIpv4Route && !snap.active) {
            return "当前没有 IPv4 出站路由 · 跟随系统网络"
        }
        if (!snap.active) {
            return "正在初始化 ECH 通道…"
        }
        val netPart = when {
            snap.bypassVpnRequested && snap.vpnActive && snap.physicalIface.isNotBlank() ->
                "穿透 ${snap.physicalIface}"
            snap.physicalIface.isNotBlank() -> snap.physicalIface
            else -> "直连"
        }
        val ipPart = if (snap.stickyIp.isNotBlank()) " · 固定边缘 ${snap.stickyIp}" else ""
        return "已开启直连 ($netPart$ipPart)"
    }

    fun toDiagnosticLine(): String {
        val s = snapshot
        if (!s.supported) return "unsupported"
        return "mode=${s.mode.prefValue} active=${s.active} port=${s.listenPort} " +
            "stickyIp=${s.stickyIp.ifBlank { "pending" }} vpn=${s.vpnActive} " +
            "bypassReq=${s.bypassVpnRequested} bypassBound=${s.bypassVpnBound} " +
            "vpnYield=${s.vpnLockdownYielded} bindErrno=${s.lastBindErrno} " +
            "iface=${s.physicalIface.ifBlank { "none" }} echCount=${s.echHandshakeCount} " +
            "lastEch=${s.lastEchAccepted}" +
            (if (s.upstreamFakeIpDetected) " fakeIp=true" else "") +
            (if (!s.hasIpv4Route) " ipv4=false" else "") +
            (if (s.privateDnsActive) " privateDns=true" else "") +
            (if (s.tlsBridgeOnly && s.okhttpBridgePort > 0) " tlsBridge=true bridgePort=${s.okhttpBridgePort}" else "") +
            if (s.lastError.isNotBlank()) " err=${s.lastError}" else ""
    }
}
