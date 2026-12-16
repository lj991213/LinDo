package do_.linux.lindo.ech

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.net.http.SslCertificate
import android.net.http.SslError
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.EchRoutingMode
import do_.linux.lindo.core.network.EchRoutingPolicy
import do_.linux.lindo.core.network.EchRuntimeSnapshot
import do_.linux.lindo.core.network.NetworkHistory
import do_.linux.lindo.core.network.ForumProxy
import do_.linux.lindo.core.network.FakeIpProbeHistory
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkRecoveryPolicy
import do_.linux.lindo.core.network.SystemDnsClassification
import do_.linux.lindo.core.network.decideEchGatewayRoute
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.File
import java.net.Inet4Address
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean

internal object NativeEchBridge {
    val loaded: Boolean
    val loadError: String

    init {
        var ok = false
        var errMsg = ""
        try {
            runCatching { System.loadLibrary("c++_shared") }
            System.loadLibrary("lindo_ech")
            ok = true
        } catch (t: Throwable) {
            errMsg = t.message ?: t::class.java.simpleName
        }
        loaded = ok
        loadError = errMsg
    }

    const val ROUTE_MODE_ECH_DIRECT = 0
    const val ROUTE_MODE_SYSTEM_TLS_BRIDGE = 1

    external fun nativeGenerateCaJson(): String
    external fun nativeStartGateway(certPem: String, keyPem: String, netHandle: Long, bypassVpn: Boolean): Int
    external fun nativeStartGatewayWithMode(
        certPem: String,
        keyPem: String,
        netHandle: Long,
        bypassVpn: Boolean,
        routeMode: Int,
        proxyHost: String,
        proxyPort: Int
    ): Int
    external fun nativeSetRouteMode(routeMode: Int, proxyHost: String, proxyPort: Int): Boolean
    external fun nativeStopGateway()
    external fun nativeUpdateNetwork(netHandle: Long, bypassVpn: Boolean)
    external fun nativeVerifyLeafDer(leafDer: ByteArray, host: String): Boolean
    external fun nativeRotateStickyIp()
    external fun nativeRotateStickyIpForChallenge()
    external fun nativeGetStatusJson(): String
}

object EchGatewayManager {
    private const val PREF_NAME = "lindo_auth_prefs"
    private const val PREF_KEY_MODE = "ech_routing_mode_v2"
    private const val NETWORK_DNS_TTL_MS = 15_000L
    private const val NETWORK_DNS_WAIT_MS = 250L
    private const val CA_DIR = "ech_ca"
    private const val CA_CERT_FILE = "ca_cert.pem"
    private const val CA_KEY_FILE = "ca_key.pem"

    private data class PhysicalNetInfo(
        val handle: Long,
        val rank: Int,
        val ifaceName: String
    )

    private data class DnsNetwork(
        val network: Network,
        val key: String,
        val hasIpv4Route: Boolean?,
        val privateDnsActive: Boolean,
        val stableIdentity: String?
    )

    private data class Tuple4<A, B, C, D>(
        val first: A,
        val second: B,
        val third: C,
        val fourth: D
    )

    private val initialized = AtomicBoolean(false)
    private val lastStickyRotateAtMs = java.util.concurrent.atomic.AtomicLong(0L)
    private const val STICKY_ROTATE_COOLDOWN_MS = 4_000L
    private val reconcileExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "lindo-ech-ctrl").apply { isDaemon = true }
    }
    private val dnsProbeExecutor = Executors.newFixedThreadPool(2) { r ->
        Thread(r, "lindo-ech-dns-probe").apply { isDaemon = true }
    }
    private val mainHandler = Handler(Looper.getMainLooper())
    private val stateLock = Any()
    private val reconcileLock = Any()

    private lateinit var appContext: Context
    private var connectivityManager: ConnectivityManager? = null
    private var physicalCallback: ConnectivityManager.NetworkCallback? = null
    private var defaultCallback: ConnectivityManager.NetworkCallback? = null
    private var vpnCallback: ConnectivityManager.NetworkCallback? = null
    @Volatile
    private var routeChangedListener: (() -> Unit)? = null

    private val physicalNetworks = LinkedHashMap<Long, PhysicalNetInfo>()
    @Volatile
    internal var testForceSystemDefault: Boolean = false
    private var currentMode: EchRoutingMode = EchRoutingMode.SMART_AUTO
    private var lastAppliedMode: EchRoutingMode? = null
    private var vpnActive: Boolean = false
    private var upstreamFakeIpDetected: Boolean = false
    private var lastFakeIpProbeAtMs: Long = 0L
    private var dnsNetworkKey: String? = null
    private var dnsGeneration = 0L
    private var dnsProbe: FutureTask<Boolean>? = null
    private var waitedForDnsStartup = false
    private var fakeIpHistory = FakeIpProbeHistory()
    private var historyKey: String? = null
    private val history by lazy {
        val file = android.util.AtomicFile(java.io.File(appContext.noBackupFilesDir, "routing-history-v1.json"))
        val encoded = runCatching {
            file.openRead().use { stream ->
                if (stream.channel.size() !in 1..16_384L) null else stream.bufferedReader().readText()
            }
        }.getOrNull()
        NetworkHistory(encoded, System.currentTimeMillis(), LinDoDiagnosticLogger.APP_BUILD) { data ->
            if (data.isEmpty()) {
                file.delete()
                check(!file.baseFile.exists())
            } else {
                val out = file.startWrite()
                try {
                    out.write(data.toByteArray(Charsets.UTF_8))
                    file.finishWrite(out)
                } catch (failure: Exception) {
                    file.failWrite(out)
                    throw failure
                }
            }
        }
    }

    private fun clearNetworkMemory(): Boolean {
        val cleared = synchronized(stateLock) {
            historyKey = null
            val previous = fakeIpHistory.detected
            fakeIpHistory.discardHint()
            if (previous != fakeIpHistory.detected) pendingDnsAdjustment = true
            runCatching { history.clear() }.isSuccess
        }
        reconcileAsyncIfChanged()
        return cleared
    }

    internal fun routeTicket(): Pair<Long, Boolean>? = synchronized(stateLock) {
        if (historyKey == null || currentMode != EchRoutingMode.SMART_AUTO || vpnActive) null
        else dnsGeneration to (activeGatewayPort > 0)
    }

    internal fun noteSuccessfulRead(ticket: Pair<Long, Boolean>?) {
        if (ticket == null) return
        reconcileExecutor.execute {
            synchronized(stateLock) {
                val key = historyKey ?: return@synchronized
                if (ticket.first == dnsGeneration && currentMode == EchRoutingMode.SMART_AUTO &&
                    !vpnActive && fakeIpHistory.confirmed && ticket.second != fakeIpHistory.detected
                ) history.success(key, ticket.second, System.currentTimeMillis())
            }
        }
    }
    private var pendingDnsAdjustment = false
    private var activeGatewayPort: Int = 0
    private var activeOkHttpBridgePort: Int = 0
    private var lastAppliedBridgeProxyKey: String = ""
    private var lastAppliedBridgeNetSig: String = ""
    private var lastAppliedPort: Int = 0
    private var lastAppliedHandle: Long = -1L
    private var lastAppliedBypass: Boolean = false
    private var lastAppliedVpn: Boolean = false
    @Volatile
    private var proxyOverrideActive: Boolean = false
    private val initialReconcileDone = AtomicBoolean(false)
    private val routeStackFlipped = AtomicBoolean(false)
    private val notifyRouteOnProxyComplete = AtomicBoolean(false)
    @Volatile
    private var pendingProxyDeferred: CompletableDeferred<Unit>? = null
    private var cachedCertPem: String = ""
    private var cachedKeyPem: String = ""

    fun clearRouteChangedListener() {
        routeChangedListener = null
    }

    fun initialize(context: Context, onRouteChanged: (() -> Unit)? = null) {
        if (!initialized.compareAndSet(false, true)) {
            routeChangedListener = onRouteChanged
            refreshStatusAsync()
            return
        }
        appContext = context.applicationContext
        routeChangedListener = onRouteChanged

        if (!NativeEchBridge.loaded) {
            LinDoDiagnosticLogger.error(
                DiagnosticCategory.SYSTEM,
                "EchGateway",
                "Failed to load liblindo_ech.so: ${NativeEchBridge.loadError}"
            )
            EchRoutingPolicy.publishSnapshot(
                EchRuntimeSnapshot(
                    supported = true,
                    active = false,
                    mode = EchRoutingMode.SYSTEM_DEFAULT,
                    lastError = NativeEchBridge.loadError.ifBlank { "native library load failed" }
                )
            )
            return
        }

        currentMode = if (testForceSystemDefault) {
            EchRoutingMode.SYSTEM_DEFAULT
        } else {
            val prefs = appContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            EchRoutingMode.fromPref(runCatching { prefs.getString(PREF_KEY_MODE, null) }.getOrNull())
        }

        EchRoutingPolicy.leafVerifier = { der, host ->
            NativeEchBridge.loaded && NativeEchBridge.nativeVerifyLeafDer(der, host)
        }
        EchRoutingPolicy.clearNetworkMemory = ::clearNetworkMemory
        EchRoutingPolicy.onSelectMode = { nextMode ->
            onModeSelected(nextMode)
        }

        connectivityManager = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        seedInitialNetworkSnapshot()

        // Ensure native gateway & WebView ProxyController are reconciled synchronously before callbacks or WebView init.
        reconcileSync()
        initialReconcileDone.set(true)
        registerNetworkCallbacks()
        scheduleDelayedStatusRefresh()
    }

    fun refreshStatusAsync() {
        if (!initialized.get() || !NativeEchBridge.loaded) return
        reconcileExecutor.execute {
            runCatching {
                seedInitialNetworkSnapshot()
                reconcileInternal()
            }
        }
    }

    fun rotateStickyIpAsync() {
        rotateStickyIpInternalAsync(forChallenge = false)
    }

    fun rotateStickyIpForChallengeAsync() {
        rotateStickyIpInternalAsync(forChallenge = true)
    }

    private fun rotateStickyIpInternalAsync(forChallenge: Boolean) {
        if (!initialized.get() || !NativeEchBridge.loaded) return
        val now = System.currentTimeMillis()
        val prev = lastStickyRotateAtMs.get()
        if (prev > 0L && now - prev < STICKY_ROTATE_COOLDOWN_MS) return
        if (!lastStickyRotateAtMs.compareAndSet(prev, now)) return
        reconcileExecutor.execute {
            runCatching {
                if (forChallenge) {
                    try {
                        NativeEchBridge.nativeRotateStickyIpForChallenge()
                    } catch (_: UnsatisfiedLinkError) {
                        NativeEchBridge.nativeRotateStickyIp()
                    }
                } else {
                    NativeEchBridge.nativeRotateStickyIp()
                }
                publishStatusFromNative()
            }
        }
    }

    fun isUpstreamFakeIpDetected(): Boolean = synchronized(stateLock) { upstreamFakeIpDetected }

    /**
     * Called when `SmartDohDns` observes a live TCP-reachable RFC 2544 Fake-IP (`198.18.0.0/15`) for
     * a forum/CDN host before our periodic probe settles. Invalidates the probe cache and schedules
     * an authoritative `linux.do` OS DNS probe + reconcile rather than blindly latching from a
     * non-forum host.
     */
    fun notifyExternalFakeIpObserved(hostname: String, sampleIp: String) {
        if (!initialized.get() || !NativeEchBridge.loaded) return
        if (!EchRoutingPolicy.shouldMitmHost(hostname)) return
        val shouldTriggerReprobe = synchronized(stateLock) {
            currentMode == EchRoutingMode.SMART_AUTO && !vpnActive && !upstreamFakeIpDetected &&
                android.os.SystemClock.elapsedRealtime() - lastFakeIpProbeAtMs >= NETWORK_DNS_TTL_MS
        }
        if (shouldTriggerReprobe) {
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.NETWORK,
                "EchGateway",
                "Observed reachable Fake-IP via SmartDohDns ($hostname -> $sampleIp); triggering authoritative linux.do probe"
            )
            reconcileAsyncIfChanged()
        }
    }

    fun noteProxyTunnelUnreachable(): Boolean = false

    fun consumeRouteStackFlip(): Boolean = routeStackFlipped.getAndSet(false)

    fun hasPendingProxyOverride(): Boolean = pendingProxyDeferred?.isCompleted == false

    suspend fun awaitPendingProxyOverride(timeoutMs: Long = 1_500L) {
        if (pendingProxyDeferred == null) return
        withTimeoutOrNull(timeoutMs) {
            while (true) {
                val pending = pendingProxyDeferred ?: break
                if (pending.isCompleted) break
                pending.await()
            }
        }
    }

    suspend fun awaitReconcileAndProxyReady(timeoutMs: Long = 3_500L) {
        if (!initialized.get() || !NativeEchBridge.loaded) return
        withTimeoutOrNull(timeoutMs) {
            val reconcileDone = CompletableDeferred<Unit>()
            reconcileExecutor.execute {
                try {
                    seedInitialNetworkSnapshot()
                    reconcileInternal()
                } catch (_: Throwable) {
                } finally {
                    reconcileDone.complete(Unit)
                }
            }
            reconcileDone.await()
            while (true) {
                val pending = pendingProxyDeferred ?: break
                if (pending.isCompleted) break
                pending.await()
            }
        }
    }

    fun verifyWebViewSslError(error: SslError?, urlHost: String?): Boolean {
        if (error == null || !NativeEchBridge.loaded) {
            return false
        }
        val activeNow = EchRoutingPolicy.snapshot.active
        val candidateHost = urlHost?.trim()?.takeIf { it.isNotEmpty() }
            ?: error.url?.let { runCatching { Uri.parse(it).host }.getOrNull() }.orEmpty()
        val mitmMatch = EchRoutingPolicy.shouldMitmHost(candidateHost)
        val derBytes = extractDerBytes(error.certificate)
        val verified = activeNow && mitmMatch && derBytes != null &&
            EchRoutingPolicy.verifyGatewayLeaf(derBytes, candidateHost)
        if (!verified) {
            LinDoDiagnosticLogger.warn(
                DiagnosticCategory.NETWORK,
                "EchSslVerify",
                "Rejected WebView SslError host=$candidateHost active=$activeNow mitm=$mitmMatch derLen=${derBytes?.size ?: -1} primaryErr=${error.primaryError} url=${LinDoDiagnosticLogger.sanitizeUrl(error.url.orEmpty())}"
            )
        }
        return verified
    }

    private fun extractDerBytes(cert: SslCertificate?): ByteArray? {
        if (cert == null) return null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            cert.x509Certificate?.let { x509 ->
                runCatching { x509.encoded }.getOrNull()?.let { return it }
            }
        }
        return runCatching {
            val saved = SslCertificate.saveState(cert)
            saved?.getByteArray("x509-certificate")
        }.getOrNull()
    }

    private fun onModeSelected(nextMode: EchRoutingMode) {
        if (!initialized.get()) return
        appContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_KEY_MODE, nextMode.prefValue)
            .apply()
        val changed = synchronized(stateLock) {
            if (currentMode == nextMode) {
                false
            } else {
                currentMode = nextMode
                resetDnsProbeLocked(null)
                true
            }
        }
        if (changed) {
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.NETWORK,
                "EchGateway",
                "User switched ECH routing mode -> ${nextMode.prefValue}"
            )
            reconcileExecutor.execute {
                runCatching {
                    seedInitialNetworkSnapshot()
                    reconcileInternal(forceModeRefresh = true)
                }
            }
            scheduleDelayedStatusRefresh()
        }
    }

    private fun reconcileSync() {
        runCatching {
            reconcileInternal()
        }.onFailure { err ->
            LinDoDiagnosticLogger.error(
                DiagnosticCategory.SYSTEM,
                "EchGateway",
                "Initial ECH gateway setup failed: ${err.message ?: err::class.java.simpleName}"
            )
        }
    }

    private fun scheduleDelayedStatusRefresh() {
        for (delayMs in longArrayOf(650L, 2200L, 5500L)) {
            mainHandler.postDelayed({
                if (initialized.get() && NativeEchBridge.loaded) {
                    reconcileExecutor.execute { runCatching { publishStatusFromNative() } }
                }
            }, delayMs)
        }
    }

    private fun registerNetworkCallbacks() {
        val cm = connectivityManager ?: return
        val physReq = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()

        val pCb = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                val iface = runCatching { cm.getLinkProperties(network)?.interfaceName.orEmpty() }.getOrDefault("")
                recordPhysicalNetwork(network, caps, iface)
                reconcileAsyncIfChanged()
            }

            override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) {
                val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull() ?: return
                recordPhysicalNetwork(network, caps, lp.interfaceName.orEmpty())
                reconcileAsyncIfChanged()
            }

            override fun onLost(network: Network) {
                synchronized(stateLock) {
                    physicalNetworks.remove(network.networkHandle)
                }
                reconcileAsyncIfChanged()
            }
        }
        physicalCallback = pCb
        runCatching { cm.registerNetworkCallback(physReq, pCb) }

        val dCb = object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) {
                reconcileAsyncIfChanged()
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                val isVpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || detectVpnForApp(cm)
                synchronized(stateLock) {
                    vpnActive = isVpn
                }
                reconcileAsyncIfChanged()
            }

            override fun onLost(network: Network) {
                reconcileExecutor.execute {
                    runCatching {
                        seedInitialNetworkSnapshot()
                        reconcileInternal()
                    }
                }
            }
        }
        defaultCallback = dCb
        runCatching { cm.registerDefaultNetworkCallback(dCb) }

        val vpnReq = NetworkRequest.Builder()
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .addTransportType(NetworkCapabilities.TRANSPORT_VPN)
            .build()
        val vCb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val activeVpn = detectVpnForApp(cm)
                synchronized(stateLock) {
                    vpnActive = activeVpn
                }
                reconcileAsyncIfChanged()
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                val activeVpn = detectVpnForApp(cm)
                synchronized(stateLock) {
                    vpnActive = activeVpn
                }
                reconcileAsyncIfChanged()
            }

            override fun onLost(network: Network) {
                val stillVpn = detectVpnForApp(cm)
                synchronized(stateLock) {
                    vpnActive = stillVpn
                }
                reconcileAsyncIfChanged()
            }
        }
        vpnCallback = vCb
        runCatching { cm.registerNetworkCallback(vpnReq, vCb) }
    }

    @Suppress("DEPRECATION")
    private fun detectVpnForApp(cm: ConnectivityManager): Boolean {
        val active = runCatching { cm.activeNetwork }.getOrNull()
        if (active != null) {
            return runCatching {
                cm.getNetworkCapabilities(active)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
            }.getOrDefault(false)
        }
        return runCatching {
            cm.allNetworks.any { net ->
                val caps = cm.getNetworkCapabilities(net)
                caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true &&
                    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            }
        }.getOrDefault(false)
    }

    @Suppress("DEPRECATION")
    private fun seedInitialNetworkSnapshot() {
        val cm = connectivityManager ?: return
        val isVpn = detectVpnForApp(cm)
        val existingSnapshot = synchronized(stateLock) { LinkedHashMap(physicalNetworks) }
        val candidates = LinkedHashMap<Long, Network>()
        for (net in runCatching { cm.allNetworks }.getOrNull().orEmpty()) {
            candidates[net.networkHandle] = net
        }
        // Android 12+ / Samsung One UI under VPN may omit underlying NOT_VPN networks from allNetworks
        // or transiently return null from getNetworkCapabilities(net) while physicalCallback is still live;
        // preserve live physicalCallback entries unless explicitly disqualified or lost via pCb.onLost.
        for (handle in existingSnapshot.keys) {
            if (handle !in candidates) {
                runCatching { Network.fromNetworkHandle(handle) }.getOrNull()?.let { candidates[handle] = it }
            }
        }
        val refreshed = LinkedHashMap<Long, PhysicalNetInfo>()
        for ((handle, net) in candidates) {
            val caps = runCatching { cm.getNetworkCapabilities(net) }.getOrNull()
            if (caps == null) {
                existingSnapshot[handle]?.let { refreshed[handle] = it }
                continue
            }
            val iface = runCatching { cm.getLinkProperties(net)?.interfaceName.orEmpty() }.getOrDefault("")
                .ifBlank { existingSnapshot[handle]?.ifaceName.orEmpty() }
            buildPhysicalNetInfo(handle, caps, iface)?.let { refreshed[handle] = it }
        }
        synchronized(stateLock) {
            vpnActive = isVpn
            physicalNetworks.clear()
            physicalNetworks.putAll(refreshed)
        }
    }

    private fun buildPhysicalNetInfo(
        handle: Long,
        caps: NetworkCapabilities,
        iface: String
    ): PhysicalNetInfo? {
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
            !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        ) {
            return null
        }
        val rank = when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> 3
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> 2
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> 1
            else -> 0
        }
        return if (rank > 0) PhysicalNetInfo(handle = handle, rank = rank, ifaceName = iface) else null
    }

    private fun recordPhysicalNetwork(network: Network, caps: NetworkCapabilities, iface: String) {
        val handle = network.networkHandle
        val info = buildPhysicalNetInfo(handle, caps, iface)
        synchronized(stateLock) {
            if (info == null) {
                physicalNetworks.remove(handle)
            } else {
                physicalNetworks[handle] = info
            }
        }
    }

    private fun bestPhysicalLocked(): PhysicalNetInfo? =
        physicalNetworks.values.maxWithOrNull(compareBy<PhysicalNetInfo> { it.rank }.thenBy { it.ifaceName.isNotBlank() })

    private fun reconcileAsyncIfChanged() {
        reconcileExecutor.execute {
            runCatching { reconcileInternal() }
        }
    }

    private fun activeProxy() = runCatching { connectivityManager?.defaultProxy }.getOrNull()

    internal fun isSystemHttpProxySet(host: String = "linux.do"): Boolean {
        val proxy = activeProxy()
        return ForumProxy.configured(
            host, !proxy?.host.isNullOrBlank(), !proxy?.pacFileUrl?.toString().isNullOrBlank(),
            proxy?.exclusionList?.joinToString("|").orEmpty()
        )
    }

    private fun isIpv4Literal(host: String): Boolean {
        val parts = host.split('.')
        if (parts.size != 4) return false
        return parts.all { part -> part.isNotEmpty() && part.all(Char::isDigit) && part.toIntOrNull()?.let { it in 0..255 } == true }
    }

    private fun isStrictNumericIp(host: String): Boolean {
        if (host.isEmpty()) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return android.net.InetAddresses.isNumericAddress(host)
        }
        if (isIpv4Literal(host)) return true
        if (!host.contains(':') || host.contains(":::")) return false
        val doubleColons = host.split("::")
        if (doubleColons.size > 2) return false
        val groups = doubleColons.flatMap { part ->
            if (part.isEmpty()) emptyList() else part.split(':')
        }
        if (groups.size > 8) return false
        if (doubleColons.size == 1 && groups.size != 8) return false
        return groups.all { g -> g.length in 1..4 && g.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' } }
    }

    private fun nonProxyHostsBypassesForumTargets(): Boolean {
        val raw = System.getProperty("http.nonProxyHosts")?.trim().orEmpty()
        if (raw.isEmpty()) return false
        val targets = listOf("linux.do", "cdn.ldstatic.com", "ldstatic.com")
        val patterns = raw.split('|').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        for (pattern in patterns) {
            for (target in targets) {
                val matched = when {
                    pattern == "*" -> true
                    pattern.startsWith("*.") -> target == pattern.removePrefix("*.") || target.endsWith(pattern.removePrefix("*"))
                    pattern.startsWith("*") -> target.endsWith(pattern.removePrefix("*"))
                    pattern.endsWith("*") -> target.startsWith(pattern.removeSuffix("*"))
                    else -> target == pattern
                }
                if (matched) return true
            }
        }
        return false
    }

    /**
     * Resolves an explicit Android system HTTP proxy (`https.proxyHost:https.proxyPort`, falling back
     * as a paired tuple to `http.proxyHost:http.proxyPort`) when it is a strict numeric IP or `localhost`
     * without proxy credentials or forum-target bypass rules.
     */
    private fun resolveSystemHttpProxyEndpoint(): Pair<String, Int>? {
        if (!System.getProperty("https.proxyUser").isNullOrBlank() ||
            !System.getProperty("http.proxyUser").isNullOrBlank()
        ) {
            return null
        }
        val proxy = activeProxy()
        if (!proxy?.pacFileUrl?.toString().isNullOrBlank() || !proxy?.exclusionList.isNullOrEmpty() ||
            !System.getProperty("socksProxyHost").isNullOrBlank() || nonProxyHostsBypassesForumTargets()) {
            return null
        }
        val httpsHost = System.getProperty("https.proxyHost")?.trim()?.takeIf { it.isNotEmpty() }
        val (rawHost, rawPort) = if (httpsHost != null) {
            httpsHost to System.getProperty("https.proxyPort")?.trim()?.toIntOrNull()
        } else {
            val httpHost = System.getProperty("http.proxyHost")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            httpHost to System.getProperty("http.proxyPort")?.trim()?.toIntOrNull()
        }
        if (rawPort == null || rawPort !in 1..65535) return null
        val cleanHost = rawHost.removePrefix("[").removeSuffix("]")
        val selfPorts = synchronized(stateLock) { setOf(activeGatewayPort, activeOkHttpBridgePort) }
        val isLoopback = cleanHost.equals("localhost", ignoreCase = true) ||
            cleanHost == "127.0.0.1" ||
            cleanHost == "::1"
        if (isLoopback && rawPort in selfPorts) {
            return null
        }
        val supportedHost = cleanHost.equals("localhost", ignoreCase = true) || isStrictNumericIp(cleanHost)
        if (!supportedHost) return null
        return cleanHost to rawPort
    }

    private fun buildNetworkProbeSignatureLocked(vpnNow: Boolean, hasSysProxy: Boolean): String {
        val physSig = physicalNetworks.entries
            .sortedBy { it.key }
            .joinToString(",") { "${it.key}:${it.value.ifaceName}:${it.value.rank}" }
        return "$vpnNow|$hasSysProxy|$physSig"
    }

    private fun readDnsNetwork(): DnsNetwork? = runCatching {
        val cm = connectivityManager ?: return null
        val network = cm.activeNetwork ?: return null
        val links = cm.getLinkProperties(network)
        val privateDns = Build.VERSION.SDK_INT >= 28 && links?.isPrivateDnsActive == true
        val hasIpv4 = links?.takeIf { it.routes.any { route -> route.isDefaultRoute } }?.let {
            it.routes.any { route -> route.isDefaultRoute && route.destination.address is Inet4Address }
        }
        // The handle alone doesn't change if a router renews DNS or Android enables Private DNS.
        val privateDnsServer = if (Build.VERSION.SDK_INT >= 28) links?.privateDnsServerName else null
        val stable = links?.let { networkIdentity(cm, network, it, privateDns, privateDnsServer) }
        val key = "${network.networkHandle}|${links?.interfaceName}|${links?.routes}|${links?.dnsServers}|$privateDns|$privateDnsServer|$stable"
        DnsNetwork(network, key, hasIpv4, privateDns, stable)
    }.getOrNull()

    @Suppress("DEPRECATION")
    private fun networkIdentity(cm: ConnectivityManager, network: Network, links: LinkProperties,
                                privateDns: Boolean, privateServer: String?): String? = runCatching {
        val caps = cm.getNetworkCapabilities(network) ?: return null
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || links.dnsServers.isEmpty()) return null
        val wifi = if (Build.VERSION.SDK_INT >= 29) caps.transportInfo as? android.net.wifi.WifiInfo else null
        // Do not ask for location access. Redacted Wi-Fi and cellular can only
        // reuse the same continuous connection within a single device boot.
        val bssid = wifi?.bssid?.takeUnless { it.isBlank() || it == "02:00:00:00:00:00" || it == "00:00:00:00:00:00" }
        val wifiId = if (bssid != null && wifi.networkId >= 0) "${wifi.networkId}:$bssid" else null
        val boot = if (wifiId == null) android.provider.Settings.Global.getInt(
            appContext.contentResolver, android.provider.Settings.Global.BOOT_COUNT, -1
        ) else null
        NetworkHistory.identity(
            wifiId, boot, network.networkHandle, links.interfaceName,
            links.routes.filter { it.isDefaultRoute }.mapNotNull { it.gateway?.hostAddress },
            links.dnsServers.mapNotNull { it.hostAddress }, privateDns, privateServer
        )
    }.getOrNull()

    private fun resetDnsProbeLocked(nextKey: String?) {
        historyKey = null
        dnsGeneration++
        dnsNetworkKey = nextKey
        dnsProbe = null
        waitedForDnsStartup = false
        fakeIpHistory = FakeIpProbeHistory()
        lastFakeIpProbeAtMs = 0L
        pendingDnsAdjustment = false
    }

    private fun probeUpstreamFakeIp(network: DnsNetwork): Boolean {
        val (future, shouldWait) = synchronized(stateLock) {
            if (network.key != dnsNetworkKey) {
                resetDnsProbeLocked(network.key)
                historyKey = network.stableIdentity?.let { identity -> runCatching { history.key(identity) }.getOrNull() }
                fakeIpHistory = FakeIpProbeHistory(historyKey?.let { history.hint(it, System.currentTimeMillis()) } == true)
            }
            if (!fakeIpHistory.confirmed && historyKey?.let { history.hint(it, System.currentTimeMillis()) } != true) {
                fakeIpHistory.discardHint()
                pendingDnsAdjustment = true
            }
            val now = android.os.SystemClock.elapsedRealtime()
            if (lastFakeIpProbeAtMs != 0L && now - lastFakeIpProbeAtMs < NETWORK_DNS_TTL_MS) {
                return fakeIpHistory.detected
            }
            val generation = dnsGeneration
            val task = dnsProbe ?: FutureTask {
                val current = synchronized(stateLock) { generation == dnsGeneration }
                current && runDnsProbe(network, dnsGenerationAtStart = generation)
            }.also { task ->
                dnsProbe = task
                dnsProbeExecutor.execute(task)
            }
            val shouldWait = !waitedForDnsStartup
            waitedForDnsStartup = true
            task to shouldWait
        }
        if (!shouldWait) return synchronized(stateLock) { fakeIpHistory.detected }
        return try {
            future.get(NETWORK_DNS_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            synchronized(stateLock) { fakeIpHistory.detected }
        } catch (_: java.util.concurrent.ExecutionException) {
            synchronized(stateLock) { fakeIpHistory.detected }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            synchronized(stateLock) { fakeIpHistory.detected }
        }
    }

    private fun runDnsProbe(network: DnsNetwork, dnsGenerationAtStart: Long): Boolean {
        val answer = runCatching { network.network.getAllByName("linux.do").toList() }.getOrNull().orEmpty()
        val classification = SystemDnsClassification.classify(answer)
        val isCurrentNetwork = readDnsNetwork()?.key == network.key && !isSystemHttpProxySet()
        val (detected, changed) = synchronized(stateLock) {
            if (dnsGenerationAtStart != dnsGeneration || dnsNetworkKey != network.key) return false
            dnsProbe = null
            if (!isCurrentNetwork || currentMode != EchRoutingMode.SMART_AUTO || vpnActive) return false
            val wasDetected = fakeIpHistory.detected
            fakeIpHistory.observe(classification)
            if (classification != SystemDnsClassification.UNKNOWN && !fakeIpHistory.awaitingSecondPublic) {
                historyKey?.let { history.record(it, fakeIpHistory.detected, System.currentTimeMillis()) }
            }
            lastFakeIpProbeAtMs = android.os.SystemClock.elapsedRealtime()
            val changed = wasDetected != fakeIpHistory.detected
            if (changed) pendingDnsAdjustment = true
            fakeIpHistory.detected to changed
        }
        LinDoDiagnosticLogger.info(
            DiagnosticCategory.NETWORK,
            "EchGateway",
            "System DNS classified (result=${classification.name}, fakeIp=$detected, privateDns=${network.privateDnsActive})"
        )
        if (changed) reconcileAsyncIfChanged()
        // A single negative or unresolved startup hint needs a fresh DNS round even on an idle link.
        val needsFollowUp = synchronized(stateLock) { fakeIpHistory.awaitingSecondPublic || !fakeIpHistory.confirmed }
        if (needsFollowUp) mainHandler.postDelayed({
            if (synchronized(stateLock) { dnsGenerationAtStart == dnsGeneration }) reconcileAsyncIfChanged()
        }, NETWORK_DNS_TTL_MS + 50L)
        return detected
    }

    private fun reconcileInternal(forceModeRefresh: Boolean = false) = synchronized(reconcileLock) {
        val hasSysProxy = isSystemHttpProxySet()
        val (mode, vpnNow, bestPhys, netSig) = synchronized(stateLock) {
            val sig = buildNetworkProbeSignatureLocked(vpnActive, hasSysProxy)
            arrayOf(currentMode, vpnActive, bestPhysicalLocked(), sig)
        }.let { arr ->
            @Suppress("UNCHECKED_CAST")
            Tuple4(
                arr[0] as EchRoutingMode,
                arr[1] as Boolean,
                arr[2] as PhysicalNetInfo?,
                arr[3] as String
            )
        }
        val network = readDnsNetwork()
        val probeAllowed = mode == EchRoutingMode.SMART_AUTO && !vpnNow && !hasSysProxy &&
            network != null && network.hasIpv4Route != false
        val observedFakeIp = if (probeAllowed) {
            probeUpstreamFakeIp(network)
        } else {
            synchronized(stateLock) { if (dnsNetworkKey != null) resetDnsProbeLocked(null) }
            false
        }
        if (synchronized(stateLock) { currentMode != mode || vpnActive != vpnNow } ||
            (probeAllowed && (readDnsNetwork()?.key != network?.key || isSystemHttpProxySet()))) {
            reconcileAsyncIfChanged()
            return@synchronized
        }
        val fakeIpDetected = synchronized(stateLock) {
            if (initialReconcileDone.get() && pendingDnsAdjustment && upstreamFakeIpDetected != observedFakeIp &&
                (NetworkRecoveryPolicy.androidVerifying || LinuxDoRepository.inFlightForegroundCount() > 0)) {
                mainHandler.postDelayed(::reconcileAsyncIfChanged, NETWORK_DNS_WAIT_MS)
                upstreamFakeIpDetected
            } else {
                pendingDnsAdjustment = false
                upstreamFakeIpDetected = observedFakeIp
                observedFakeIp
            }
        }
        val physHandle = bestPhys?.handle ?: 0L
        val routeDecision = decideEchGatewayRoute(
            mode = mode,
            vpnNow = vpnNow,
            hasSysProxy = hasSysProxy,
            upstreamFakeIpDetected = fakeIpDetected,
            hasIpv4Route = network?.hasIpv4Route != false
        )
        val shouldRun = routeDecision.shouldRun
        val bypassVpn = routeDecision.bypassVpn
        val prevMode = synchronized(stateLock) {
            val previous = lastAppliedMode
            lastAppliedMode = mode
            previous
        }
        val initDone = initialReconcileDone.get()
        val modeChanged = forceModeRefresh || (initDone && prevMode != null && prevMode != mode)

        if (shouldRun) {
            val (certPem, keyPem) = ensureCaMaterial()
            val (existingEchPort, existingBridgePort) = synchronized(stateLock) {
                activeGatewayPort to activeOkHttpBridgePort
            }
            if (existingEchPort <= 0 && existingBridgePort > 0) {
                // Bind target physical NIC & bypass flag FIRST while still in SystemTlsBridge (which
                // skips DoH warm-up), so promoting to EchDirect spawns exactly one DoH warm-up on the
                // correct interface without leaking through VPN or hitting a stale handle.
                NativeEchBridge.nativeUpdateNetwork(physHandle, bypassVpn)
                val switched = NativeEchBridge.nativeSetRouteMode(
                    NativeEchBridge.ROUTE_MODE_ECH_DIRECT,
                    "",
                    0
                )
                if (switched) {
                    synchronized(stateLock) {
                        activeGatewayPort = existingBridgePort
                        activeOkHttpBridgePort = 0
                        lastAppliedBridgeProxyKey = ""
                        lastAppliedBridgeNetSig = ""
                        lastAppliedHandle = physHandle
                        lastAppliedBypass = bypassVpn
                        lastAppliedVpn = vpnNow
                    }
                    publishStatusFromNative()
                    applyWebViewProxyOverride(existingBridgePort, notifyRouteChanged = initDone)
                    LinDoDiagnosticLogger.info(
                        DiagnosticCategory.NETWORK,
                        "EchGateway",
                        "Promoted BoringSSL gateway to ECH direct on 127.0.0.1:$existingBridgePort (mode=${mode.prefValue}, vpn=$vpnNow, bypass=$bypassVpn, iface=${bestPhys?.ifaceName.orEmpty().ifBlank { "default" }})"
                    )
                    scheduleDelayedStatusRefresh()
                } else {
                    NativeEchBridge.nativeStopGateway()
                    synchronized(stateLock) {
                        activeOkHttpBridgePort = 0
                        lastAppliedBridgeProxyKey = ""
                        lastAppliedBridgeNetSig = ""
                    }
                    val port = NativeEchBridge.nativeStartGatewayWithMode(
                        certPem,
                        keyPem,
                        physHandle,
                        bypassVpn,
                        NativeEchBridge.ROUTE_MODE_ECH_DIRECT,
                        "",
                        0
                    )
                    if (port > 0) {
                        synchronized(stateLock) {
                            activeGatewayPort = port
                            lastAppliedHandle = physHandle
                            lastAppliedBypass = bypassVpn
                            lastAppliedVpn = vpnNow
                        }
                        publishStatusFromNative()
                        applyWebViewProxyOverride(port, notifyRouteChanged = initDone)
                        LinDoDiagnosticLogger.info(
                            DiagnosticCategory.NETWORK,
                            "EchGateway",
                            "Started BoringSSL ECH gateway on 127.0.0.1:$port (mode=${mode.prefValue}, vpn=$vpnNow, bypass=$bypassVpn, iface=${bestPhys?.ifaceName.orEmpty().ifBlank { "default" }})"
                        )
                        scheduleDelayedStatusRefresh()
                    } else {
                        publishStatusFromNative()
                        if (initDone && modeChanged) {
                            dispatchRouteChangedWhenProxySettled()
                        }
                    }
                }
            } else if (existingEchPort <= 0) {
                val port = NativeEchBridge.nativeStartGatewayWithMode(
                    certPem,
                    keyPem,
                    physHandle,
                    bypassVpn,
                    NativeEchBridge.ROUTE_MODE_ECH_DIRECT,
                    "",
                    0
                )
                if (port > 0) {
                    synchronized(stateLock) {
                        activeGatewayPort = port
                        activeOkHttpBridgePort = 0
                        lastAppliedBridgeProxyKey = ""
                        lastAppliedBridgeNetSig = ""
                        lastAppliedHandle = physHandle
                        lastAppliedBypass = bypassVpn
                        lastAppliedVpn = vpnNow
                    }
                    publishStatusFromNative()
                    applyWebViewProxyOverride(port, notifyRouteChanged = initDone)
                    LinDoDiagnosticLogger.info(
                        DiagnosticCategory.NETWORK,
                        "EchGateway",
                        "Started BoringSSL ECH gateway on 127.0.0.1:$port (mode=${mode.prefValue}, vpn=$vpnNow, bypass=$bypassVpn, iface=${bestPhys?.ifaceName.orEmpty().ifBlank { "default" }})"
                    )
                    scheduleDelayedStatusRefresh()
                } else {
                    publishStatusFromNative()
                    if (initDone && modeChanged) {
                        dispatchRouteChangedWhenProxySettled()
                    }
                }
            } else {
                val (needNetUpdate, bypassChanged) = synchronized(stateLock) {
                    val bChanged = lastAppliedBypass != bypassVpn
                    if (lastAppliedHandle != physHandle ||
                        bChanged ||
                        lastAppliedVpn != vpnNow
                    ) {
                        lastAppliedHandle = physHandle
                        lastAppliedBypass = bypassVpn
                        lastAppliedVpn = vpnNow
                        true to bChanged
                    } else {
                        false to false
                    }
                }
                if (bypassChanged) {
                    routeStackFlipped.set(true)
                }
                if (needNetUpdate) {
                    NativeEchBridge.nativeUpdateNetwork(physHandle, bypassVpn)
                }
                if (modeChanged) {
                    NativeEchBridge.nativeRotateStickyIp()
                }
                publishStatusFromNative()
                val portNow = synchronized(stateLock) { activeGatewayPort }
                if (portNow > 0 && !proxyOverrideActive) {
                    applyWebViewProxyOverride(portNow, notifyRouteChanged = initDone)
                } else if (initDone && (bypassChanged || modeChanged)) {
                    dispatchRouteChangedWhenProxySettled()
                }
                if (needNetUpdate || modeChanged) {
                    if (modeChanged) {
                        LinDoDiagnosticLogger.info(
                            DiagnosticCategory.NETWORK,
                            "EchGateway",
                            "Refreshed BoringSSL ECH gateway on 127.0.0.1:$portNow (mode=${mode.prefValue}, vpn=$vpnNow, bypass=$bypassVpn, iface=${bestPhys?.ifaceName.orEmpty().ifBlank { "default" }})"
                        )
                    }
                    scheduleDelayedStatusRefresh()
                }
            }
        } else {
            val sysProxyEndpoint = if (hasSysProxy) resolveSystemHttpProxyEndpoint() else null
            val sysProxySupportedForBridge = !hasSysProxy || sysProxyEndpoint != null
            val wantTlsBridge = mode != EchRoutingMode.SYSTEM_DEFAULT &&
                (vpnNow || fakeIpDetected || hasSysProxy) &&
                sysProxySupportedForBridge

            if (wantTlsBridge) {
                val bridgeHost = sysProxyEndpoint?.first.orEmpty()
                val bridgePortArg = sysProxyEndpoint?.second ?: 0
                val bridgeProxyKey = "$bridgeHost:$bridgePortArg"
                val (prevEchPort, prevBridgePort, prevBridgeKey, prevBridgeNetSig) = synchronized(stateLock) {
                    Tuple4(activeGatewayPort, activeOkHttpBridgePort, lastAppliedBridgeProxyKey, lastAppliedBridgeNetSig)
                }
                val prevVpn = synchronized(stateLock) { lastAppliedVpn }
                when {
                    prevEchPort > 0 -> {
                        val switched = NativeEchBridge.nativeSetRouteMode(
                            NativeEchBridge.ROUTE_MODE_SYSTEM_TLS_BRIDGE,
                            bridgeHost,
                            bridgePortArg
                        )
                        if (switched) {
                            // Reset stale physical handle/bypass state in Rust so future EchDirect
                            // promotion never inherits a dead NIC binding or bypass flag.
                            NativeEchBridge.nativeUpdateNetwork(0L, false)
                            synchronized(stateLock) {
                                activeGatewayPort = 0
                                activeOkHttpBridgePort = prevEchPort
                                lastAppliedBridgeProxyKey = bridgeProxyKey
                                lastAppliedBridgeNetSig = netSig
                                lastAppliedHandle = -1L
                                lastAppliedBypass = false
                                lastAppliedVpn = vpnNow
                            }
                            publishStatusFromNative()
                            if (proxyOverrideActive) {
                                clearWebViewProxyOverride(
                                    stopGatewayAfterClear = false,
                                    notifyRouteChanged = initDone
                                )
                            } else if (initDone) {
                                dispatchRouteChangedWhenProxySettled()
                            }
                            LinDoDiagnosticLogger.info(
                                DiagnosticCategory.NETWORK,
                                "EchGateway",
                                "Switched BoringSSL gateway to OkHttp-only SystemTlsBridge on 127.0.0.1:$prevEchPort (mode=${mode.prefValue}, vpn=$vpnNow, fakeIp=$fakeIpDetected, sysProxy=${bridgeHost.ifBlank { "none" }})"
                            )
                        } else {
                            synchronized(stateLock) {
                                activeGatewayPort = 0
                                activeOkHttpBridgePort = 0
                                lastAppliedBridgeProxyKey = ""
                                lastAppliedBridgeNetSig = ""
                                lastAppliedHandle = -1L
                                lastAppliedBypass = false
                                lastAppliedVpn = vpnNow
                            }
                            if (proxyOverrideActive) {
                                publishStatusFromNative()
                                clearWebViewProxyOverride(
                                    stopGatewayAfterClear = true,
                                    notifyRouteChanged = initDone
                                )
                            } else {
                                NativeEchBridge.nativeStopGateway()
                                publishStatusFromNative()
                                if (initDone) {
                                    dispatchRouteChangedWhenProxySettled()
                                }
                            }
                        }
                    }
                    prevBridgePort <= 0 -> {
                        val (certPem, keyPem) = ensureCaMaterial()
                        val port = NativeEchBridge.nativeStartGatewayWithMode(
                            certPem,
                            keyPem,
                            0L,
                            false,
                            NativeEchBridge.ROUTE_MODE_SYSTEM_TLS_BRIDGE,
                            bridgeHost,
                            bridgePortArg
                        )
                        synchronized(stateLock) {
                            activeGatewayPort = 0
                            activeOkHttpBridgePort = if (port > 0) port else 0
                            lastAppliedBridgeProxyKey = if (port > 0) bridgeProxyKey else ""
                            lastAppliedBridgeNetSig = if (port > 0) netSig else ""
                            lastAppliedHandle = -1L
                            lastAppliedBypass = false
                            lastAppliedVpn = vpnNow
                        }
                        val hadProxyOverride = proxyOverrideActive
                        if (hadProxyOverride) {
                            clearWebViewProxyOverride(
                                stopGatewayAfterClear = false,
                                notifyRouteChanged = initDone
                            )
                        }
                        publishStatusFromNative()
                        if (port > 0) {
                            LinDoDiagnosticLogger.info(
                                DiagnosticCategory.NETWORK,
                                "EchGateway",
                                "Started OkHttp-only BoringSSL TLS bridge on 127.0.0.1:$port (mode=${mode.prefValue}, vpn=$vpnNow, fakeIp=$fakeIpDetected, sysProxy=${bridgeHost.ifBlank { "none" }})"
                            )
                        }
                        if (!hadProxyOverride && initDone && modeChanged) {
                            dispatchRouteChangedWhenProxySettled()
                        }
                    }
                    else -> {
                        val bridgeConfigChanged = prevBridgeKey != bridgeProxyKey ||
                            prevBridgeNetSig != netSig ||
                            prevVpn != vpnNow ||
                            modeChanged
                        if (bridgeConfigChanged) {
                            if (prevBridgeKey != bridgeProxyKey) {
                                NativeEchBridge.nativeSetRouteMode(
                                    NativeEchBridge.ROUTE_MODE_SYSTEM_TLS_BRIDGE,
                                    bridgeHost,
                                    bridgePortArg
                                )
                            }
                            NativeEchBridge.nativeUpdateNetwork(0L, false)
                            synchronized(stateLock) {
                                lastAppliedBridgeProxyKey = bridgeProxyKey
                                lastAppliedBridgeNetSig = netSig
                                lastAppliedVpn = vpnNow
                            }
                            publishStatusFromNative()
                        }
                        if (proxyOverrideActive) {
                            clearWebViewProxyOverride(
                                stopGatewayAfterClear = false,
                                notifyRouteChanged = initDone
                            )
                        } else if (initDone && modeChanged) {
                            dispatchRouteChangedWhenProxySettled()
                        }
                    }
                }
            } else {
                val (wasEchRunning, wasBridgeRunning) = synchronized(stateLock) {
                    val ech = activeGatewayPort > 0
                    val bridge = activeOkHttpBridgePort > 0
                    activeGatewayPort = 0
                    activeOkHttpBridgePort = 0
                    lastAppliedBridgeProxyKey = ""
                    lastAppliedBridgeNetSig = ""
                    lastAppliedHandle = -1L
                    lastAppliedBypass = false
                    lastAppliedVpn = vpnNow
                    ech to bridge
                }
                val wasAnyRunning = wasEchRunning || wasBridgeRunning
                if (wasEchRunning || modeChanged) {
                    NativeEchBridge.nativeRotateStickyIp()
                }
                if (wasAnyRunning) {
                    LinDoDiagnosticLogger.info(
                        DiagnosticCategory.NETWORK,
                        "EchGateway",
                        "Stopped BoringSSL ECH gateway (mode=${mode.prefValue}, vpn=$vpnNow)"
                    )
                }
                if (proxyOverrideActive) {
                    publishStatusFromNative()
                    clearWebViewProxyOverride(
                        stopGatewayAfterClear = wasAnyRunning,
                        notifyRouteChanged = initDone
                    )
                } else {
                    if (wasAnyRunning) {
                        NativeEchBridge.nativeStopGateway()
                    }
                    publishStatusFromNative()
                    if (initDone && (wasEchRunning || modeChanged)) {
                        dispatchRouteChangedWhenProxySettled()
                    }
                }
            }
        }
    }

    private fun ensureCaMaterial(): Pair<String, String> {
        synchronized(stateLock) {
            if (cachedCertPem.isNotBlank() && cachedKeyPem.isNotBlank()) {
                return cachedCertPem to cachedKeyPem
            }
        }
        val dir = File(appContext.filesDir, CA_DIR).apply { mkdirs() }
        val certFile = File(dir, CA_CERT_FILE)
        val keyFile = File(dir, CA_KEY_FILE)
        if (certFile.isFile && keyFile.isFile) {
            val existingCert = runCatching { certFile.readText(Charsets.UTF_8) }.getOrDefault("")
            val existingKey = runCatching { keyFile.readText(Charsets.UTF_8) }.getOrDefault("")
            if (existingCert.contains("BEGIN CERTIFICATE") && existingKey.contains("PRIVATE KEY")) {
                synchronized(stateLock) {
                    cachedCertPem = existingCert
                    cachedKeyPem = existingKey
                }
                return existingCert to existingKey
            }
        }
        val rawJson = NativeEchBridge.nativeGenerateCaJson()
        val parsed = JSONObject(rawJson)
        val certPem = parsed.getString("certPem")
        val keyPem = parsed.getString("keyPem")
        certFile.writeText(certPem, Charsets.UTF_8)
        keyFile.writeText(keyPem, Charsets.UTF_8)
        runCatching {
            keyFile.setReadable(false, false)
            keyFile.setReadable(true, true)
            keyFile.setWritable(false, false)
            keyFile.setWritable(true, true)
        }
        synchronized(stateLock) {
            cachedCertPem = certPem
            cachedKeyPem = keyPem
        }
        return certPem to keyPem
    }

    private fun runOnMainSyncOrPost(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainHandler.post(block)
        }
    }

    private fun dispatchRouteChangedWhenProxySettled() {
        val pending = pendingProxyDeferred
        if (pending != null && !pending.isCompleted) {
            notifyRouteOnProxyComplete.set(true)
            if (pending.isCompleted && notifyRouteOnProxyComplete.getAndSet(false)) {
                routeChangedListener?.invoke()
            }
        } else {
            routeChangedListener?.invoke()
        }
    }

    private fun applyWebViewProxyOverride(port: Int, notifyRouteChanged: Boolean = false) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            if (notifyRouteChanged) {
                dispatchRouteChangedWhenProxySettled()
            }
            return
        }
        if (lastAppliedPort == port && proxyOverrideActive) {
            if (notifyRouteChanged) {
                dispatchRouteChangedWhenProxySettled()
            }
            return
        }
        if (!proxyOverrideActive) {
            routeStackFlipped.set(true)
        }
        lastAppliedPort = port
        proxyOverrideActive = true
        if (notifyRouteChanged) {
            notifyRouteOnProxyComplete.set(true)
        }
        val prevDeferred = pendingProxyDeferred
        val deferred = CompletableDeferred<Unit>()
        pendingProxyDeferred = deferred
        val executor = ContextCompat.getMainExecutor(appContext)
        runOnMainSyncOrPost {
            runCatching {
                val cfg = ProxyConfig.Builder()
                    .addProxyRule("http://127.0.0.1:$port")
                    .addDirect()
                    .build()
                ProxyController.getInstance().setProxyOverride(cfg, executor) {
                    deferred.complete(Unit)
                    prevDeferred?.complete(Unit)
                    if (pendingProxyDeferred === deferred && notifyRouteOnProxyComplete.getAndSet(false)) {
                        routeChangedListener?.invoke()
                    }
                }
            }.onFailure { err ->
                proxyOverrideActive = false
                deferred.complete(Unit)
                prevDeferred?.complete(Unit)
                LinDoDiagnosticLogger.warn(
                    DiagnosticCategory.NETWORK,
                    "EchGateway",
                    "WebView ProxyController.setProxyOverride failed: ${err.message ?: err::class.java.simpleName}"
                )
                if (pendingProxyDeferred === deferred && notifyRouteOnProxyComplete.getAndSet(false)) {
                    routeChangedListener?.invoke()
                }
            }
        }
    }

    private fun clearWebViewProxyOverride(
        stopGatewayAfterClear: Boolean = false,
        notifyRouteChanged: Boolean = false
    ) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            if (stopGatewayAfterClear) {
                NativeEchBridge.nativeStopGateway()
                publishStatusFromNative()
            }
            if (notifyRouteChanged) {
                dispatchRouteChangedWhenProxySettled()
            }
            return
        }
        if (proxyOverrideActive) {
            routeStackFlipped.set(true)
        }
        proxyOverrideActive = false
        lastAppliedPort = 0
        if (notifyRouteChanged) {
            notifyRouteOnProxyComplete.set(true)
        }
        val prevDeferred = pendingProxyDeferred
        val deferred = CompletableDeferred<Unit>()
        pendingProxyDeferred = deferred
        val executor = ContextCompat.getMainExecutor(appContext)
        runOnMainSyncOrPost {
            runCatching {
                ProxyController.getInstance().clearProxyOverride(executor) {
                    deferred.complete(Unit)
                    prevDeferred?.complete(Unit)
                    if (pendingProxyDeferred === deferred && notifyRouteOnProxyComplete.getAndSet(false)) {
                        routeChangedListener?.invoke()
                    }
                    if (stopGatewayAfterClear) {
                        mainHandler.postDelayed({
                            reconcileExecutor.execute {
                                if (synchronized(stateLock) { activeGatewayPort == 0 && activeOkHttpBridgePort == 0 }) {
                                    NativeEchBridge.nativeStopGateway()
                                    publishStatusFromNative()
                                }
                            }
                        }, 350L)
                    }
                }
            }.onFailure {
                deferred.complete(Unit)
                prevDeferred?.complete(Unit)
                if (pendingProxyDeferred === deferred && notifyRouteOnProxyComplete.getAndSet(false)) {
                    routeChangedListener?.invoke()
                }
                if (stopGatewayAfterClear) {
                    reconcileExecutor.execute {
                        if (synchronized(stateLock) { activeGatewayPort == 0 && activeOkHttpBridgePort == 0 }) {
                            NativeEchBridge.nativeStopGateway()
                            publishStatusFromNative()
                        }
                    }
                }
            }
        }
    }

    fun proxyOverrideDiagnosticTag(): String {
        val port = lastAppliedPort
        return if (proxyOverrideActive && port > 0) "active:$port" else "cleared"
    }

    private fun publishStatusFromNative() {
        val raw = if (NativeEchBridge.loaded) NativeEchBridge.nativeGetStatusJson() else "{}"
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: JSONObject()
        val (mode, vpnNow, phys) = synchronized(stateLock) {
            Triple(currentMode, vpnActive, bestPhysicalLocked())
        }
        val fakeIpNow = synchronized(stateLock) { upstreamFakeIpDetected }
        val (desiredActive, desiredBridgePort) = synchronized(stateLock) {
            (activeGatewayPort > 0) to activeOkHttpBridgePort
        }
        val dnsNet = readDnsNetwork()
        val nativeRunning = json.optBoolean("active", false)
        val nativeListenPort = json.optInt("listenPort", 0)
        val nativeActive = desiredActive && nativeRunning && nativeListenPort > 0
        val bridgeOnlyActive = !nativeActive && desiredBridgePort > 0 && nativeRunning && nativeListenPort > 0
        val snap = EchRuntimeSnapshot(
            supported = true,
            active = nativeActive,
            mode = mode,
            listenPort = if (nativeActive) nativeListenPort else 0,
            okhttpBridgePort = if (bridgeOnlyActive) nativeListenPort else 0,
            tlsBridgeOnly = bridgeOnlyActive,
            stickyIp = if (nativeActive) json.optString("stickyIp", "") else "",
            bypassVpnRequested = nativeActive && json.optBoolean("bypassVpnRequested", false),
            bypassVpnBound = nativeActive && json.optBoolean("bypassVpnBound", false),
            physicalIface = phys?.ifaceName.orEmpty(),
            vpnActive = vpnNow || isSystemHttpProxySet() || fakeIpNow,
            upstreamFakeIpDetected = fakeIpNow,
            lastBindErrno = json.optInt("lastBindErrno", 0),
            echHandshakeCount = json.optLong("echHandshakeCount", 0L),
            lastEchAccepted = json.optBoolean("lastEchAccepted", false),
            lastError = json.optString("lastError", NativeEchBridge.loadError),
            hasIpv4Route = dnsNet?.hasIpv4Route != false,
            privateDnsActive = dnsNet?.privateDnsActive == true
        )
        val prevActiveCount = if (EchRoutingPolicy.snapshot.active) EchRoutingPolicy.snapshot.echHandshakeCount else 0L
        EchRoutingPolicy.publishSnapshot(snap)
        if (snap.active && snap.stickyIp.isNotBlank() && prevActiveCount == 0L && snap.echHandshakeCount > 0L) {
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.NETWORK,
                "EchGateway",
                "Live ECH active: ${EchRoutingPolicy.toDiagnosticLine()}"
            )
        }
    }
}
