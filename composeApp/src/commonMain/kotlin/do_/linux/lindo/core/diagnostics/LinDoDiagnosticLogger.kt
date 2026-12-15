package do_.linux.lindo.core.diagnostics

import do_.linux.lindo.core.links.redactLegacyHost
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import do_.linux.lindo.core.copy.LinDoMessagesCopy
import do_.linux.lindo.core.copy.LinDoNetworkCopy
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.EchRuntimeSnapshot
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.runUiSafeStateWrite
import java.io.File
import java.io.FileOutputStream
import java.io.PrintWriter
import java.io.StringWriter
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

enum class DiagnosticLevel {
    INFO,
    WARN,
    ERROR,
    FATAL
}

enum class DiagnosticCategory(val labelZh: String) {
    NETWORK(LinDoMessagesCopy.DIAG_TAB_NETWORK.text),
    AUTH(LinDoMessagesCopy.DIAG_TAB_AUTH_SHORT.text),
    CRASH(LinDoMessagesCopy.DIAG_TAB_CRASH.text),
    SYSTEM(LinDoMessagesCopy.DIAG_TAB_SYSTEM.text)
}

enum class DiagnosticTimeRange(val hours: Int, val label: String) {
    ALL(0, "全部时间"), HOUR(1, "近 1 小时"), SIX_HOURS(6, "近 6 小时"),
    DAY(24, "近 24 小时"), WEEK(168, "近 7 天"), MONTH(720, "近 30 天");

    fun includes(timestampMs: Long, nowMs: Long): Boolean =
        this == ALL || timestampMs in (nowMs - hours * 3_600_000L)..nowMs
}

data class DiagnosticLogEntry(
    val id: Long,
    val timestampMs: Long,
    val timestampIso: String,
    val level: DiagnosticLevel,
    val category: DiagnosticCategory,
    val tag: String,
    val summary: String,
    val detail: String? = null
)

/**
 * 全端统一本地诊断与崩溃日志引擎（Android / macOS / Windows）：
 * 1. 记录所有非 2xx 网络请求、连接超时、Cloudflare 挑战（含 `cf-ray` / `cf-mitigated`）、JSON 解析异常与未捕获崩溃栈；
 * 2. 自动对 Cookie（`_t` / `_forum_session` / `cf_clearance`）、`User-Api-Key`、`X-CSRF-Token`、Bearer、OTP 与 RSA 载荷执行严格脱敏；
 * 3. 本地双文件滚动持久化（上限约 1.5 MB），支持跨重启保留上次崩溃现场，并支持一键导出 `.log` 或在清理缓存时一并清空。
 */
object LinDoDiagnosticLogger {
    const val DEFAULT_APP_VERSION_NAME: String = "1.1.64-beta.2"
    const val DEFAULT_APP_BUILD: Int = 192

    @Volatile
    var APP_VERSION_NAME: String = DEFAULT_APP_VERSION_NAME
        private set

    @Volatile
    var APP_BUILD: Int = DEFAULT_APP_BUILD
        private set

    val APP_VERSION_DISPLAY: String
        get() = "Lindo v$APP_VERSION_NAME · build $APP_BUILD"

    fun bindInstalledVersion(versionName: String?, versionCode: Int) {
        val cleanName = versionName?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanName != null) {
            APP_VERSION_NAME = cleanName
        }
        if (versionCode > 0) {
            APP_BUILD = versionCode
        }
    }

    const val MAX_MEMORY_ENTRIES = 1_500
    const val MAX_SINGLE_LOG_FILE_BYTES = 1536L * 1024L
    const val MESSAGE_BUS_404_FOLD_WINDOW_MS = 60_000L
    const val SLOW_HTTP_WARN_MS = 4_000L
    private const val MAX_TRAFFIC_SAMPLES = 120
    private const val MAX_MEDIA_SAMPLES = 160
    private const val MAX_BREADCRUMBS = 40
    private val safeTelemetryQueryKeys = setOf("page", "period", "filter", "order")
    private val safeTelemetryQueryValueRegex = Regex("^[a-zA-Z0-9_-]{1,24}$")
    private const val LOG_RECORD_HEADER_PREFIX = "=== LINDO_LOG_V2 |"
    private const val SECRET_TAG_DOMAIN_PREFIX = "lindo-diag:"

    private data class MessageBusFoldBucket(
        var windowStartMs: Long,
        var anchorEntryId: Long,
        var baseSummary: String,
        var suppressedCount: Int
    )

    /** Elapsed from repository entry to bridge invocation. This is not a wire timestamp. */
    data class DispatchTiming(val attempt: Int, val beforeBridgeMs: Long, val paceMs: Long)

    private data class HttpTrafficSample(
        val timestampMs: Long,
        val method: String,
        val normPath: String,
        val statusCode: Int,
        val elapsedMs: Long,
        val transport: String,
        val isChallenge: Boolean,
        val background: Boolean,
        val dispatch: DispatchTiming?
    )

    private data class MediaTrafficSample(
        val timestampMs: Long,
        val statusCode: Int,
        val elapsedMs: Long,
        val route: String
    )

    private data class BreadcrumbEntry(
        val timestampMs: Long,
        val timestampIso: String,
        val tag: String,
        val action: String
    )

    private val lock = Any()
    private val diskIoLock = Any()
    private val diskIoExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "lindo-diag-io").apply { isDaemon = true }
    }
    private val clearGeneration = AtomicLong(0L)
    private val nextId = AtomicLong(1L)
    private val crashHandlerInstalled = AtomicBoolean(false)
    private val entries = ArrayDeque<DiagnosticLogEntry>(MAX_MEMORY_ENTRIES)
    private val trafficRing = ArrayDeque<HttpTrafficSample>(MAX_TRAFFIC_SAMPLES)
    private val mediaRing = ArrayDeque<MediaTrafficSample>(MAX_MEDIA_SAMPLES)
    private val breadcrumbs = ArrayDeque<BreadcrumbEntry>(MAX_BREADCRUMBS)
    private val messageBus404FoldMap = LinkedHashMap<String, MessageBusFoldBucket>()

    /**
     * Optional platform hook (e.g. Android `LinDoApplication`) supplying privacy-safe runtime lines
     * such as WebView package/version, screen metrics, heap/system RAM, and prior process exit reason.
     */
    @Volatile
    var runtimeEnvironmentProvider: (() -> List<String>)? = null

    /**
     * Optional UI state snapshot hook supplying a single privacy-safe line of active appearance/layout
     * flags (themeStyle, darkMode, animations, compactFeed, hideMascot, floatingRefresh, splitFraction, pinnedCount).
     */
    @Volatile
    var uiStateSnapshotProvider: (() -> String)? = null

    @Volatile
    internal var clockMsProvider: () -> Long = { System.currentTimeMillis() }

    @Volatile
    private var logDir: File? = null

    @Volatile
    private var cachedPersistedSizeBytes: Long = 0L

    @Volatile
    private var platformSummary: String = buildDefaultPlatformSummary()

    var logVersion by mutableIntStateOf(0)
        private set

    @Volatile
    var exportSaveHandler: ((suggestedFileName: String, content: String, onResult: (Boolean, String) -> Unit) -> Unit)? = null

    private val isoFormatter: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSXXX").withZone(ZoneId.systemDefault())

    private val fileNameTimeFormatter: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneId.systemDefault())

    private val sensitiveQueryParamRegex = Regex(
        """(?i)([?&](?:payload|oneTimePassword|one_time_password|public_key|nonce|api_key|user_api_key|token|csrf|password|secret|k|o|q|term|search|query|email|login|username)=)([^&#\s"']+)"""
    )
    private val otpPathRegex = Regex("""(?i)(/session/otp/)([^/?#\s"']+)""")
    private val sensitiveCookiePairRegex = Regex(
        """(?i)\b(_t|_rt|_forum_session|authentication_data|cf_clearance|__cf_bm|_cfuvid|cf_chl_rc_i|cf_chl_rc_ni|cf_chl_rc_m)\s*=\s*([^;\r\n"'\s&]+)"""
    )
    private val sensitiveHeaderInlineRegex = Regex(
        """(?i)\b(User-Api-Key|X-CSRF-Token|Authorization|Set-Cookie|Cookie)\s*:\s*([^;\r\n]+)"""
    )
    private val bearerTokenRegex = Regex("""(?i)\b(Bearer)\s+([A-Za-z0-9._\-+/=]+)""")
    private val jwtTokenRegex = Regex("""\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b""")
    private val emailAddressRegex = Regex("""(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b""")
    private val messageBusPollPathRegex = Regex("""(?i)/message-bus/(?:([^/?#\s"']+)/)?poll\b""")
    private val topicSlugPathRegex = Regex("""(?i)^/t/[^/]+/(\d+)(?:/(\d+))?(\.json)?$""")
    private val topicDirectPathRegex = Regex("""(?i)^/t/(\d+)(?:/(\d+))?(\.json)?$""")
    private val userProfilePathRegex = Regex("""(?i)^/(u|users)/[^/]+(.*)$""")
    private val numericSegmentRegex = Regex("""/\d+(?=[/.]|$)""")
    private val turnstileConsoleProbeRegex = Regex("""%c%[do]\b""", RegexOption.IGNORE_CASE)
    private val foldableFrameworkPrefixes = listOf(
        "androidx.compose.",
        "android.view.",
        "android.os.",
        "android.app.",
        "com.android.internal.",
        "java.lang.reflect.",
        "kotlinx.coroutines."
    )

    internal fun isNoisyWebViewConsoleError(sourceHost: String, message: String): Boolean {
        val host = sourceHost.trim().lowercase()
        val msg = message.trim()
        if (msg.isEmpty()) return true
        // Cloudflare / Discourse CSP report-only console warnings are non-blocking telemetry noise
        // that previously spammed 12 identical entries on every forum verification pass.
        if (msg.startsWith("[Report Only]", ignoreCase = true)) return true
        val isCfOrInline = host == "challenges.cloudflare.com" ||
            host.endsWith(".cloudflare.com") ||
            host == "inline"
        if (isCfOrInline && (
                msg.contains("font-size:0", ignoreCase = true) ||
                    msg.contains("color:transparent", ignoreCase = true) ||
                    turnstileConsoleProbeRegex.containsMatchIn(msg)
                )
        ) {
            return true
        }
        if (msg.contains("cdn-cgi/challenge-platform", ignoreCase = true) &&
            (msg.contains("font-size:0", ignoreCase = true) || turnstileConsoleProbeRegex.containsMatchIn(msg))
        ) {
            return true
        }
        return false
    }

    internal fun isBenignModalHttpError(
        host: String,
        path: String,
        statusCode: Int,
        isMainFrame: Boolean
    ): Boolean {
        if (isMainFrame) return false
        val cleanHost = host.trim().lowercase()
        val cleanPath = path.trim().lowercase()
        if (statusCode == 401 &&
            (cleanHost == "challenges.cloudflare.com" || cleanHost.endsWith(".cloudflare.com")) &&
            cleanPath.contains("/pat/")
        ) {
            return true
        }
        if (statusCode == 404 &&
            (cleanPath.endsWith("/favicon.ico") || cleanPath == "favicon.ico" || cleanPath.endsWith(".map"))
        ) {
            return true
        }
        return false
    }

    internal fun formatCrashStackTrace(throwable: Throwable, maxChars: Int = 12_000): String {
        val chain = ArrayList<Throwable>(4)
        var cur: Throwable? = throwable
        while (cur != null && chain.size < 12 && chain.none { it === cur }) {
            chain.add(cur)
            cur = cur.cause
        }

        fun isFrameworkFrame(frame: StackTraceElement): Boolean {
            val cls = frame.className
            return foldableFrameworkPrefixes.any { cls.startsWith(it) }
        }

        fun formatSingleThrowable(t: Throwable, isRoot: Boolean, maxKeptFrames: Int): String {
            val sb = StringBuilder(512)
            if (!isRoot) sb.append("Caused by: ")
            sb.append(t::class.java.name)
            t.message?.takeIf { it.isNotBlank() }?.let {
                sb.append(": ").append(it)
            }
            val frames = t.stackTrace
            if (frames.isEmpty()) return sb.toString()

            val headUnfolded = if (isRoot) 6 else 4
            var kept = 0
            var i = 0
            while (i < frames.size && kept < maxKeptFrames) {
                if (i >= headUnfolded && isFrameworkFrame(frames[i])) {
                    var runEnd = i + 1
                    while (runEnd < frames.size && isFrameworkFrame(frames[runEnd])) {
                        runEnd++
                    }
                    val runLen = runEnd - i
                    if (runLen >= 4) {
                        sb.append("\n\tat ").append(frames[i])
                        sb.append("\n\t... ").append(runLen - 1).append(" framework frames folded ...")
                        kept += 2
                        i = runEnd
                        continue
                    }
                }
                sb.append("\n\tat ").append(frames[i])
                kept++
                i++
            }
            val remaining = frames.size - i
            if (remaining > 0) {
                sb.append("\n\t... ").append(remaining).append(" more frames")
            }
            return sb.toString()
        }

        val sections = chain.mapIndexed { idx, t ->
            formatSingleThrowable(t, isRoot = idx == 0, maxKeptFrames = if (idx == 0) 36 else 16)
        }
        val combined = sections.joinToString("\n")
        if (combined.length <= maxChars) return combined

        // Preserve every `Caused by:` section first so root causes are never truncated away
        val causeSections = sections.drop(1)
        val causeText = if (causeSections.isEmpty()) "" else "\n" + causeSections.joinToString("\n")
        val reservedForCauses = causeText.length.coerceAtMost((maxChars * 2) / 3)
        val primaryBudget = (maxChars - reservedForCauses - 32).coerceAtLeast(256)
        val trimmedPrimary = if (sections[0].length <= primaryBudget) {
            sections[0]
        } else {
            sections[0].take(primaryBudget).substringBeforeLast('\n', sections[0].take(primaryBudget)) +
                "\n\t... (primary frames truncated)"
        }
        val trimmedCauses = if (causeText.length <= maxChars - trimmedPrimary.length) {
            causeText
        } else {
            // Keep all Caused by headers even under extreme budget pressure
            val headerOnly = chain.drop(1).joinToString("\n") { c ->
                val m = c.message?.takeIf { it.isNotBlank() }?.let { ": $it" }.orEmpty()
                "Caused by: ${c::class.java.name}$m"
            }
            val budget = (maxChars - trimmedPrimary.length - 1).coerceAtLeast(0)
            if (budget == 0) "" else "\n" + headerOnly.take(budget)
        }
        return (trimmedPrimary + trimmedCauses).take(maxChars)
    }

    private fun buildDefaultPlatformSummary(): String {
        val osName = System.getProperty("os.name").orEmpty()
        val osVer = System.getProperty("os.version").orEmpty()
        val osArch = System.getProperty("os.arch").orEmpty()
        val javaVer = System.getProperty("java.version").orEmpty()
        return "$osName $osVer ($osArch) · JVM $javaVer".trim()
    }

    private fun bumpVersion() {
        runUiSafeStateWrite {
            logVersion++
        }
    }

    /**
     * 不可逆单向短摘要（SHA-256("lindo-diag:" + secret) 前 6 位小写十六进制）：
     * - 空值返回 `"none"`；
     * - 非空返回 `"<prefix>#<6hex>"`（如 `cf#8f3a1c`、`rt#b29e04`、`csrf#41d0c2`），绝不暴露明文凭据。
     */
    fun secretTag(prefix: String, rawSecret: String?): String {
        val clean = rawSecret?.trim().orEmpty()
        if (clean.isEmpty()) return "none"
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest((SECRET_TAG_DOMAIN_PREFIX + clean).toByteArray(Charsets.UTF_8))
        val hex6 = "%02x%02x%02x".format(digest[0], digest[1], digest[2])
        val cleanPrefix = prefix.trim()
        return if (cleanPrefix.isEmpty()) hex6 else "$cleanPrefix#$hex6"
    }

    fun secretTagList(prefix: String, rawSecrets: Collection<String>): String {
        val tags = rawSecrets
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .map { secretTag(prefix, it) }
        return if (tags.isEmpty()) "none" else tags.joinToString(",")
    }

    fun sanitizeUrl(rawUrl: String): String {
        if (rawUrl.isBlank()) return ""
        return redactLegacyHost(rawUrl.trim())
            .replace(otpPathRegex) { "${it.groupValues[1]}<REDACTED_OTP>" }
            .replace(sensitiveQueryParamRegex) { "${it.groupValues[1]}<REDACTED>" }
            .take(420)
    }

    fun redactSecrets(raw: String): String {
        if (raw.isEmpty()) return ""
        return redactLegacyHost(raw)
            .replace(otpPathRegex) { "${it.groupValues[1]}<REDACTED_OTP>" }
            .replace(sensitiveQueryParamRegex) { "${it.groupValues[1]}<REDACTED>" }
            .replace(sensitiveCookiePairRegex) { "${it.groupValues[1]}=<REDACTED>" }
            .replace(bearerTokenRegex) { "${it.groupValues[1]} <REDACTED>" }
            .replace(sensitiveHeaderInlineRegex) { "${it.groupValues[1]}: <REDACTED>" }
            .replace(jwtTokenRegex, "<REDACTED_JWT>")
            .replace(emailAddressRegex, "<REDACTED_EMAIL>")
    }

    /**
     * Converts a raw URL into a privacy-safe route template for traffic profiling and breadcrumbs:
     * removes query strings, fragments, usernames, topic slugs, and numeric entity IDs.
     */
    fun normalizePathForTelemetry(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return "/"
        val parsed = runCatching { java.net.URI(trimmed) }.getOrNull()
        val host = parsed?.host?.lowercase().orEmpty()
        var path = (parsed?.rawPath ?: trimmed.substringBefore('?').substringBefore('#'))
            .ifBlank { "/" }
        path = when {
            path.contains("/message-bus/", ignoreCase = true) -> "/message-bus/:cid/poll"
            path.contains("/session/otp/", ignoreCase = true) -> "/session/otp/:otp"
            topicSlugPathRegex.matches(path) -> {
                val m = topicSlugPathRegex.matchEntire(path)!!
                val floor = if (m.groupValues[2].isNotEmpty()) "/:floor" else ""
                val ext = m.groupValues[3]
                "/t/:id$floor$ext"
            }
            topicDirectPathRegex.matches(path) -> {
                val m = topicDirectPathRegex.matchEntire(path)!!
                val floor = if (m.groupValues[2].isNotEmpty()) "/:floor" else ""
                val ext = m.groupValues[3]
                "/t/:id$floor$ext"
            }
            userProfilePathRegex.matches(path) -> {
                val m = userProfilePathRegex.matchEntire(path)!!
                "/${m.groupValues[1].lowercase()}/:user${m.groupValues[2]}"
            }
            else -> path
        }
        path = path.replace(numericSegmentRegex, "/:id")
        val safeQuery = parsed?.rawQuery
            ?.takeIf { it.isNotBlank() }
            ?.split('&')
            ?.mapNotNull { pair ->
                val eq = pair.indexOf('=')
                if (eq <= 0) return@mapNotNull null
                val k = pair.substring(0, eq).trim().lowercase()
                val v = pair.substring(eq + 1).trim()
                if (k in safeTelemetryQueryKeys && safeTelemetryQueryValueRegex.matches(v)) "$k=$v" else null
            }
            ?.take(3)
            ?.takeIf { it.isNotEmpty() }
            ?.joinToString("&", prefix = "?")
            .orEmpty()
        val prefix = if (host.isNotEmpty() && host != "linux.do" && host != "www.linux.do") "$host" else ""
        return (prefix + path + safeQuery).take(96)
    }

    /**
     * Records a lightweight, privacy-safe UI/system breadcrumb (kept in memory only; exported as a
     * compact section in diagnostic reports to reconstruct the user journey before an incident).
     */
    fun recordBreadcrumb(tag: String, action: String) {
        val cleanTag = tag.replace('|', '/').trim().ifBlank { "UI" }.take(28)
        val cleanAction = redactSecrets(action).replace('\n', ' ').replace('\r', ' ').trim().take(160)
        if (cleanAction.isEmpty()) return
        val now = clockMsProvider()
        val iso = runCatching { isoFormatter.format(Instant.ofEpochMilli(now)) }.getOrDefault(now.toString())
        synchronized(lock) {
            val prev = breadcrumbs.lastOrNull()
            if (prev != null && prev.tag == cleanTag && prev.action == cleanAction && now - prev.timestampMs < 500L) {
                return
            }
            while (breadcrumbs.size >= MAX_BREADCRUMBS) {
                breadcrumbs.removeFirst()
            }
            breadcrumbs.addLast(BreadcrumbEntry(now, iso, cleanTag, cleanAction))
        }
    }

    /**
     * Records a completed HTTP request into the in-memory traffic ring (zero PII, zero disk writes).
     * Emits a `SlowHttp` warning if a successful request exceeded [SLOW_HTTP_WARN_MS].
     */
    fun recordHttpObservation(
        method: String,
        url: String,
        statusCode: Int,
        elapsedMs: Long,
        transport: String,
        isChallenge: Boolean = false,
        background: Boolean = false,
        dispatch: DispatchTiming? = null
    ) {
        val now = clockMsProvider()
        val normPath = normalizePathForTelemetry(url)
        val cleanMethod = method.uppercase().take(12)
        val cleanTransport = transport.replace('|', '/').trim().ifBlank { "HTTP" }.take(28)
        val clampedMs = elapsedMs.coerceAtLeast(0L)
        synchronized(lock) {
            appendTrafficSampleLocked(
                HttpTrafficSample(
                    timestampMs = now,
                    method = cleanMethod,
                    normPath = normPath,
                    statusCode = statusCode,
                    elapsedMs = clampedMs,
                    transport = cleanTransport,
                    isChallenge = isChallenge,
                    dispatch = dispatch,
                    background = background
                )
            )
        }
        if (statusCode in 200..299 && clampedMs >= SLOW_HTTP_WARN_MS) {
            warn(
                category = DiagnosticCategory.NETWORK,
                tag = "SlowHttp",
                message = "$cleanMethod $normPath -> HTTP $statusCode (${clampedMs}ms, $cleanTransport, bg=$background)"
            )
        }
    }

    fun recordMediaObservation(
        statusCode: Int,
        elapsedMs: Long,
        route: String
    ) {
        val now = clockMsProvider()
        val cleanRoute = route.replace('|', '/').trim().ifBlank { "media" }.take(24)
        synchronized(lock) {
            while (mediaRing.size >= MAX_MEDIA_SAMPLES) {
                mediaRing.removeFirst()
            }
            mediaRing.addLast(
                MediaTrafficSample(
                    timestampMs = now,
                    statusCode = statusCode,
                    elapsedMs = elapsedMs.coerceAtLeast(0L),
                    route = cleanRoute
                )
            )
        }
    }

    private fun summarizeRecentMediaLocked(nowMs: Long, windowMs: Long = 60_000L): String? {
        val recent = mediaRing.filter { nowMs - it.timestampMs in 0..windowMs }
        if (recent.isEmpty()) return null
        val ok2xx = recent.count { it.statusCode in 200..299 }
        val r429 = recent.count { it.statusCode == 429 }
        val r403 = recent.count { it.statusCode == 403 }
        val err = recent.count { it.statusCode <= 0 || it.statusCode >= 500 }
        val avgMs = recent.map { it.elapsedMs }.average().toLong()
        val routes = recent.groupingBy { it.route }.eachCount()
            .entries.sortedByDescending { it.value }.take(3)
            .joinToString(",") { "${it.key}x${it.value}" }
        return "total=${recent.size} (2xx=$ok2xx, 429=$r429, 403=$r403, err=$err, avg=${avgMs}ms) routes=[$routes]"
    }

    private fun appendTrafficSampleLocked(sample: HttpTrafficSample) {
        while (trafficRing.size >= MAX_TRAFFIC_SAMPLES) {
            trafficRing.removeFirst()
        }
        trafficRing.addLast(sample)
    }

    private fun summarizeRecentTrafficLocked(nowMs: Long, windowMs: Long = 60_000L): String? {
        val recent = trafficRing.filter { nowMs - it.timestampMs in 0..windowMs }
        if (recent.isEmpty()) return null
        val ok2xx = recent.count { it.statusCode in 200..299 && !it.isChallenge }
        val r429 = recent.count { it.statusCode == 429 }
        val chl = recent.count { it.isChallenge }
        val r5xx = recent.count { it.statusCode in 500..599 }
        val ioErr = recent.count { it.statusCode <= 0 }
        val bgCount = recent.count { it.background }
        val avgMs = recent.map { it.elapsedMs }.average().toLong()
        val maxMs = recent.maxOf { it.elapsedMs }
        val topPaths = recent
            .groupingBy { "${it.method} ${it.normPath}" }
            .eachCount()
            .entries
            .sortedByDescending { it.value }
            .take(5)
            .joinToString(", ") { "${it.key}x${it.value}" }
        return "total=${recent.size} (2xx=$ok2xx, 429=$r429, chl=$chl, 5xx=$r5xx, err=$ioErr, bg=$bgCount, avg=${avgMs}ms, max=${maxMs}ms) top=[$topPaths]"
    }

    private fun formatLast10sTrafficLocked(nowMs: Long, windowMs: Long = 10_000L, maxItems: Int = 12): String? {
        val recent = trafficRing.filter { nowMs - it.timestampMs in 0..windowMs }.takeLast(maxItems)
        if (recent.isEmpty()) return null
        return recent.joinToString("; ") { s ->
            val ageSec = ((nowMs - s.timestampMs).coerceAtLeast(0L) / 100.0).toInt() / 10.0
            val flag = buildString {
                if (s.isChallenge) append(",chl")
                if (s.background) append(",bg")
                s.dispatch?.let {
                    val startAgo = (nowMs - s.timestampMs).coerceAtLeast(0L) + s.elapsedMs
                    append(",bridgeStartAgoMs=$startAgo,attempt=${it.attempt},beforeBridgeMs=${it.beforeBridgeMs},paceMs=${it.paceMs}")
                }
            }
            "-${ageSec}s ${s.method} ${s.normPath}->${s.statusCode}(${s.elapsedMs}ms$flag)"
        }
    }

    private fun extractMessageBus404ChannelKey(summary: String): String? {
        if (!summary.contains("HTTP 404")) return null
        if (summary.contains("cfMitigated=", ignoreCase = true)) return null
        val match = messageBusPollPathRegex.find(summary) ?: return null
        val channelId = match.groupValues.getOrNull(1)?.trim()?.lowercase().orEmpty().ifEmpty { "default" }
        return channelId
    }

    private fun drainDiskIo(timeoutMs: Long = 2_000L) {
        runCatching {
            diskIoExecutor.submit {}.get(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)
        }
    }

    internal fun flushPendingDiskWritesForTest() {
        drainDiskIo()
    }

    private fun computePersistedDirBytesLocked(dir: File): Long {
        val f1 = activeLogFileLocked(dir).takeIf { it.isFile }?.length() ?: 0L
        val f2 = backupLogFileLocked(dir).takeIf { it.isFile }?.length() ?: 0L
        return f1 + f2
    }

    fun configurePersistence(directory: File, platformInfo: String? = null, loadAsync: Boolean = false) {
        if (!loadAsync) {
            drainDiskIo()
        }
        val loadTask: Runnable
        synchronized(lock) {
            messageBus404FoldMap.clear()
            if (!platformInfo.isNullOrBlank()) {
                platformSummary = platformInfo.trim()
            }
            logDir = directory
            cachedPersistedSizeBytes = 0L
            val gen = clearGeneration.get()
            loadTask = Runnable {
                val loadedAndSize = synchronized(diskIoLock) {
                    if (clearGeneration.get() != gen || logDir != directory) return@synchronized null
                    runCatching {
                        if (!directory.exists()) directory.mkdirs()
                        val loaded = readPersistedEntriesFromDiskLocked(directory)
                        val bytes = computePersistedDirBytesLocked(directory)
                        loaded to bytes
                    }.getOrNull()
                } ?: return@Runnable
                val (loaded, bytes) = loadedAndSize
                synchronized(lock) {
                    if (clearGeneration.get() != gen || logDir != directory) return@synchronized
                    if (loaded.isNotEmpty()) {
                        val existing = entries.toList()
                        entries.clear()
                        val combined = ArrayList<DiagnosticLogEntry>(loaded.size + existing.size)
                        combined.addAll(loaded)
                        combined.addAll(existing)
                        val tail = if (combined.size > MAX_MEMORY_ENTRIES) {
                            combined.takeLast(MAX_MEMORY_ENTRIES)
                        } else {
                            combined
                        }
                        entries.addAll(tail)
                    }
                    cachedPersistedSizeBytes = bytes
                }
                bumpVersion()
            }
            if (loadAsync) {
                runCatching { diskIoExecutor.execute(loadTask) }
            }
        }
        if (!loadAsync) {
            loadTask.run()
        }
    }

    fun installUncaughtExceptionHandler() {
        if (!crashHandlerInstalled.compareAndSet(false, true)) return
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                recordUncaughtCrash(thread, throwable)
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    fun recordUncaughtCrash(thread: Thread?, throwable: Throwable, contextNote: String? = null) {
        val threadName = thread?.name ?: "unknown-thread"
        val title = buildString {
            append(
                LinDoNetworkCopy.DIAGNOSTIC_UNCAUGHT_CRASH.format(
                    throwable::class.java.simpleName.ifBlank { "Throwable" },
                    threadName
                )
            )
            if (!contextNote.isNullOrBlank()) {
                append(" · ")
                append(contextNote.trim())
            }
        }
        val recentCrumbs = synchronized(lock) {
            breadcrumbs.takeLast(15)
        }
        val stackText = formatCrashStackTrace(throwable, maxChars = 12_000)
        val fullDetail = buildString(stackText.length + 512) {
            append(stackText)
            if (recentCrumbs.isNotEmpty()) {
                appendLine()
                appendLine("recent_breadcrumbs (last ${recentCrumbs.size}):")
                for (bc in recentCrumbs) {
                    append("  [")
                    append(bc.timestampIso)
                    append("] [")
                    append(bc.tag)
                    append("] ")
                    appendLine(bc.action)
                }
            }
        }.trimEnd()
        appendEntryInternal(
            level = DiagnosticLevel.FATAL,
            category = DiagnosticCategory.CRASH,
            tag = "UncaughtException",
            summary = redactSecrets(title).take(260),
            detail = redactSecrets(fullDetail).take(14_500),
            forceSyncDisk = true
        )
    }

    fun info(
        category: DiagnosticCategory,
        tag: String,
        message: String,
        detail: String? = null
    ) {
        appendEntryInternal(
            level = DiagnosticLevel.INFO,
            category = category,
            tag = tag,
            summary = redactSecrets(message).take(300),
            detail = detail?.let { redactSecrets(it).take(3_200) },
            forceSyncDisk = false
        )
    }

    fun warn(
        category: DiagnosticCategory,
        tag: String,
        message: String,
        detail: String? = null,
        throwable: Throwable? = null
    ) {
        val fullDetail = buildThrowableDetail(detail, throwable)
        appendEntryInternal(
            level = DiagnosticLevel.WARN,
            category = category,
            tag = tag,
            summary = redactSecrets(message).take(300),
            detail = fullDetail?.let { redactSecrets(it).take(3_200) },
            forceSyncDisk = false
        )
    }

    fun error(
        category: DiagnosticCategory,
        tag: String,
        message: String,
        detail: String? = null,
        throwable: Throwable? = null
    ) {
        val fullDetail = buildThrowableDetail(detail, throwable)
        appendEntryInternal(
            level = DiagnosticLevel.ERROR,
            category = category,
            tag = tag,
            summary = redactSecrets(message).take(300),
            detail = fullDetail?.let { redactSecrets(it).take(4_000) },
            forceSyncDisk = false
        )
    }

    private fun buildThrowableDetail(detail: String?, throwable: Throwable?): String? {
        if (detail.isNullOrBlank() && throwable == null) return null
        return buildString {
            if (!detail.isNullOrBlank()) {
                appendLine(detail.trim())
            }
            if (throwable != null) {
                val sw = StringWriter(512)
                PrintWriter(sw).use { pw -> throwable.printStackTrace(pw) }
                append(sw.toString().trimEnd())
            }
        }.trim().takeIf { it.isNotEmpty() }
    }

    // Capture only coarse, observable routing signals. A running gateway does
    // not establish that this particular request negotiated ECH or used a given IP.
    internal fun routeContext(snapshot: EchRuntimeSnapshot): String = with(snapshot) {
        if (!supported) return "unavailable"
        "mode=${mode.prefValue},gateway=$active,proxyOrVpn=$vpnActive,fakeIp=$upstreamFakeIpDetected," +
            "ipv4=$hasIpv4Route,privateDns=$privateDnsActive"
    }

    /** Browser error callbacks expose headers, not the document body or a negotiated route. */
    internal fun modalHttpEvidence(headers: Map<String, String>): String {
        fun header(name: String) = headers.entries.firstOrNull { it.key.equals(name, true) }
            ?.value?.trim()?.takeIf { it.isNotEmpty() }
        val challenge = header("cf-mitigated").equals("challenge", ignoreCase = true)
        val reset = header("X-RateLimit-Reset") ?: header("RateLimit-Reset") ?: header("X-Rate-Limit-Reset")
        val wait = waitEvidence(header("Retry-After"), reset, null, challenge)
        val route = routeContext(do_.linux.lindo.core.network.EchRoutingPolicy.snapshot)
        return "challengeHeader=$challenge $wait routeAtResponse=[$route]"
    }

    private fun waitEvidence(retry: String?, reset: String?, body: String?, challenge: Boolean): String {
        fun hint(source: String, ms: Long) = "waitSource=$source waitHintMs=$ms"
        NetworkPolicyEngine.serverRetryAfterMillis(retryAfterHeader = retry)?.let { return hint("retry-after", it) }
        NetworkPolicyEngine.serverRetryAfterMillis(rateLimitResetHeader = reset)?.let { return hint("rate-limit-reset", it) }
        if (!challenge) {
            NetworkPolicyEngine.serverRetryAfterMillis(bodyText = body)?.let { return hint("body", it) }
        }
        return "waitSource=none"
    }

    fun recordHttpFailure(
        method: String,
        url: String,
        statusCode: Int,
        transport: String,
        elapsedMs: Long,
        cfMitigated: String? = null,
        cfRay: String? = null,
        responseSnippet: String? = null,
        error: Throwable? = null,
        failureReason: String? = null,
        diagnosticMeta: String? = null,
        retryAfter: String? = null,
        server: String? = null,
        inferredChallenge: Boolean = false,
        rateLimitReset: String? = null,
        routeAtStart: EchRuntimeSnapshot? = null,
        dispatch: DispatchTiming? = null
    ) {
        val headerChallenge = cfMitigated?.trim().equals("challenge", ignoreCase = true)
        val isChallengeEvent = headerChallenge || inferredChallenge
        val sensitive = isChallengeEvent || statusCode == 403 || statusCode == 429 || statusCode == 401 ||
            url.contains("/session/") || url.contains("/uploads")
        val pathOnly = url.substringBefore('?').substringBefore('#')
        val path = pathOnly.removePrefix("https://linux.do")
        val safeUrl = if (userProfilePathRegex.matches(path) || (sensitive && !topicDirectPathRegex.matches(path))) {
            normalizePathForTelemetry(url)
        } else sanitizeUrl(pathOnly)
        val statusLabel = when {
            statusCode > 0 -> "HTTP $statusCode"
            !failureReason.isNullOrBlank() -> "IO_ERR(${failureReason.trim()})"
            else -> "IO_ERR"
        }
        val cfFlags = buildList {
            if (headerChallenge) add("cfMitigated=challenge")
            if (isChallengeEvent) add(if (headerChallenge) "challengeSource=header" else "challengeSource=client")
            if (!cfRay.isNullOrBlank()) add("cfRay=${cfRay.trim().take(64)}")
            if (!retryAfter.isNullOrBlank()) add("retryAfter=${retryAfter.trim().take(64)}")
            if (!rateLimitReset.isNullOrBlank()) add("rateLimitReset=${rateLimitReset.trim().take(40)}")
            if (!server.isNullOrBlank()) add("server=${server.trim().take(48)}")
        }.joinToString(", ")
        val summary = buildString {
            append(method.uppercase())
            append(' ')
            append(safeUrl)
            append(" -> ")
            append(statusLabel)
            if (cfFlags.isNotEmpty()) {
                append(" [")
                append(cfFlags)
                append(']')
            }
            append(" (")
            append(elapsedMs.coerceAtLeast(0L))
            append("ms, ")
            append(transport)
            append(')')
        }
        val nowMs = clockMsProvider()
        val isBackgroundReq = diagnosticMeta?.contains("bg=true", ignoreCase = true) == true
        val recentWindowTrail = synchronized(lock) {
            appendTrafficSampleLocked(
                HttpTrafficSample(
                    timestampMs = nowMs,
                    method = method.uppercase().take(12),
                    normPath = normalizePathForTelemetry(url),
                    statusCode = statusCode,
                    elapsedMs = elapsedMs.coerceAtLeast(0L),
                    transport = transport.replace('|', '/').trim().ifBlank { "HTTP" }.take(28),
                    isChallenge = isChallengeEvent,
                    dispatch = dispatch,
                    background = isBackgroundReq
                )
            )
            if (statusCode == 429 || statusCode == 403 || statusCode == 502 || statusCode <= 0 || isChallengeEvent) {
                formatLast10sTrafficLocked(nowMs)
            } else {
                null
            }
        }
        val detail = buildString {
            if (!diagnosticMeta.isNullOrBlank()) {
                appendLine("diag: ${diagnosticMeta.trim()}")
            }
            if (statusCode == 429) {
                appendLine(waitEvidence(retryAfter, rateLimitReset, responseSnippet, isChallengeEvent))
            }
            if (routeAtStart != null) {
                val start = routeContext(routeAtStart)
                val end = routeContext(do_.linux.lindo.core.network.EchRoutingPolicy.snapshot)
                appendLine("routeStart: $start")
                if (end != start) appendLine("routeEnd: $end")
            }
            if (!recentWindowTrail.isNullOrBlank()) {
                appendLine("last10s_requests: $recentWindowTrail")
            }
            if (error != null) {
                appendLine("exception: ${error::class.java.name}: ${error.message.orEmpty()}")
            }
            val cleanBody = responseSnippet?.takeUnless { sensitive }
                ?.replace("\r", " ")
                ?.replace("\n", " ")
                ?.replace(Regex("\\s+"), " ")
                ?.trim()
                .orEmpty()
            if (cleanBody.isNotEmpty()) {
                append("body: ")
                append(cleanBody.take(420))
            }
        }.trim().takeIf { it.isNotEmpty() }
        val level = if (statusCode in 500..599 || statusCode <= 0) DiagnosticLevel.ERROR else DiagnosticLevel.WARN
        appendEntryInternal(
            level = level,
            category = DiagnosticCategory.NETWORK,
            tag = transport,
            summary = redactSecrets(summary).take(340),
            detail = detail?.let { redactSecrets(it).take(2_400) },
            forceSyncDisk = false
        )
    }

    fun recordHttpFailure(
        method: String,
        rawUrl: String,
        statusCode: Int,
        transport: String,
        durationMs: Long,
        isChallenge: Boolean = false,
        cfRay: String? = null,
        bodyPreview: String? = null,
        throwable: Throwable? = null
    ) {
        recordHttpFailure(
            method = method,
            url = rawUrl,
            statusCode = statusCode,
            transport = transport,
            elapsedMs = durationMs,
            inferredChallenge = isChallenge,
            cfRay = cfRay,
            responseSnippet = bodyPreview,
            error = throwable
        )
    }

    private fun appendEntryInternal(
        level: DiagnosticLevel,
        category: DiagnosticCategory,
        tag: String,
        summary: String,
        detail: String?,
        forceSyncDisk: Boolean
    ) {
        val now = clockMsProvider()
        val iso = runCatching { isoFormatter.format(Instant.ofEpochMilli(now)) }
            .getOrDefault(now.toString())
        val cleanTag = tag.replace('|', '/').trim().ifBlank { "App" }
        val mbChannelKey = extractMessageBus404ChannelKey(summary)
        val entryToPersist: DiagnosticLogEntry
        val targetDir: File?
        val targetGen: Long
        synchronized(lock) {
            var effectiveSummary = summary
            if (mbChannelKey != null) {
                val existingBucket = messageBus404FoldMap[mbChannelKey]
                if (existingBucket != null &&
                    now >= existingBucket.windowStartMs &&
                    (now - existingBucket.windowStartMs) < MESSAGE_BUS_404_FOLD_WINDOW_MS
                ) {
                    existingBucket.suppressedCount += 1
                    val updatedSummary = (existingBucket.baseSummary + " [folded +${existingBucket.suppressedCount} in 60s]").take(340)
                    val idx = entries.indexOfLast { it.id == existingBucket.anchorEntryId }
                    if (idx >= 0) {
                        entries[idx] = entries[idx].copy(summary = updatedSummary)
                    }
                    bumpVersion()
                    return
                }
                if (existingBucket != null && existingBucket.suppressedCount > 0) {
                    effectiveSummary = (summary + " [prevSuppressed=${existingBucket.suppressedCount}]").take(340)
                }
            }
            val entry = DiagnosticLogEntry(
                id = nextId.getAndIncrement(),
                timestampMs = now,
                timestampIso = iso,
                level = level,
                category = category,
                tag = cleanTag,
                summary = effectiveSummary,
                detail = detail?.takeIf { it.isNotBlank() }
            )
            if (mbChannelKey != null) {
                while (messageBus404FoldMap.size >= 32 && !messageBus404FoldMap.containsKey(mbChannelKey)) {
                    val oldestKey = messageBus404FoldMap.keys.firstOrNull() ?: break
                    messageBus404FoldMap.remove(oldestKey)
                }
                messageBus404FoldMap[mbChannelKey] = MessageBusFoldBucket(
                    windowStartMs = now,
                    anchorEntryId = entry.id,
                    baseSummary = effectiveSummary,
                    suppressedCount = 0
                )
            }
            while (entries.size >= MAX_MEMORY_ENTRIES) {
                entries.removeFirst()
            }
            entries.addLast(entry)
            entryToPersist = entry
            targetDir = logDir
            targetGen = clearGeneration.get()
            if (targetDir != null && !forceSyncDisk) {
                runCatching {
                    diskIoExecutor.execute {
                        persistEntryToDisk(targetDir, targetGen, entryToPersist, forceSyncDisk = false)
                    }
                }
            }
        }
        if (targetDir != null && forceSyncDisk) {
            drainDiskIo(timeoutMs = 800L)
            persistEntryToDisk(targetDir, targetGen, entryToPersist, forceSyncDisk = true)
        }
        bumpVersion()
    }

    private fun activeLogFileLocked(dir: File): File = File(dir, "lindo_diagnostic.log")
    private fun backupLogFileLocked(dir: File): File = File(dir, "lindo_diagnostic.log.1")

    private fun persistEntryToDisk(
        dir: File,
        expectedGen: Long,
        entry: DiagnosticLogEntry,
        forceSyncDisk: Boolean
    ) {
        synchronized(diskIoLock) {
            if (clearGeneration.get() != expectedGen || logDir != dir) return
            runCatching {
                if (!dir.exists()) dir.mkdirs()
                val primary = activeLogFileLocked(dir)
                if (primary.isFile && primary.length() >= MAX_SINGLE_LOG_FILE_BYTES) {
                    val backup = backupLogFileLocked(dir)
                    runCatching { if (backup.exists()) backup.delete() }
                    runCatching { primary.renameTo(backup) }
                }
                val serialized = buildString {
                    append(LOG_RECORD_HEADER_PREFIX)
                    append(' ')
                    append(entry.timestampMs)
                    append(" | ")
                    append(entry.timestampIso)
                    append(" | ")
                    append(entry.level.name)
                    append(" | ")
                    append(entry.category.name)
                    append(" | ")
                    append(entry.tag)
                    append(" | ")
                    appendLine(entry.summary.replace('\n', ' ').replace('\r', ' '))
                    if (!entry.detail.isNullOrBlank()) {
                        appendLine(entry.detail.trimEnd())
                    }
                }
                FileOutputStream(primary, true).use { fos ->
                    fos.write(serialized.toByteArray(Charsets.UTF_8))
                    fos.flush()
                    if (forceSyncDisk) {
                        runCatching { fos.fd.sync() }
                    }
                }
                if (clearGeneration.get() == expectedGen && logDir == dir) {
                    cachedPersistedSizeBytes = computePersistedDirBytesLocked(dir)
                }
            }
        }
    }

    private fun readPersistedEntriesFromDiskLocked(dir: File): List<DiagnosticLogEntry> {
        val files = listOf(backupLogFileLocked(dir), activeLogFileLocked(dir)).filter { it.isFile }
        if (files.isEmpty()) return emptyList()
        val loaded = ArrayList<DiagnosticLogEntry>(MAX_MEMORY_ENTRIES)
        for (file in files) {
            val lines = runCatching { file.readLines(Charsets.UTF_8) }.getOrNull() ?: continue
            var curTs = 0L
            var curIso = ""
            var curLevel = DiagnosticLevel.INFO
            var curCat = DiagnosticCategory.SYSTEM
            var curTag = "App"
            var curSummary: String? = null
            val detailBuf = StringBuilder()

            fun flushCurrent() {
                val sum = curSummary ?: return
                loaded.add(
                    DiagnosticLogEntry(
                        id = nextId.getAndIncrement(),
                        timestampMs = curTs,
                        timestampIso = curIso,
                        level = curLevel,
                        category = curCat,
                        tag = curTag,
                        summary = sum,
                        detail = detailBuf.toString().trimEnd().takeIf { it.isNotEmpty() }
                    )
                )
                curSummary = null
                detailBuf.setLength(0)
            }

            for (line in lines) {
                if (line.startsWith(LOG_RECORD_HEADER_PREFIX)) {
                    flushCurrent()
                    val parts = line.removePrefix(LOG_RECORD_HEADER_PREFIX).split('|', limit = 6)
                    if (parts.size == 6) {
                        curTs = parts[0].trim().toLongOrNull() ?: System.currentTimeMillis()
                        curIso = parts[1].trim()
                        curLevel = runCatching { DiagnosticLevel.valueOf(parts[2].trim()) }
                            .getOrDefault(DiagnosticLevel.INFO)
                        curCat = runCatching { DiagnosticCategory.valueOf(parts[3].trim()) }
                            .getOrDefault(DiagnosticCategory.SYSTEM)
                        curTag = parts[4].trim().ifBlank { "App" }
                        curSummary = parts[5].trim()
                    }
                } else if (curSummary != null) {
                    if (detailBuf.isNotEmpty()) detailBuf.append('\n')
                    detailBuf.append(line)
                }
            }
            flushCurrent()
        }
        return if (loaded.size > MAX_MEMORY_ENTRIES) loaded.takeLast(MAX_MEMORY_ENTRIES) else loaded
    }

    fun snapshotEntries(categoryFilter: DiagnosticCategory? = null): List<DiagnosticLogEntry> {
        @Suppress("UNUSED_VARIABLE")
        val observed = logVersion
        synchronized(lock) {
            val list = if (categoryFilter == null) {
                entries.toList()
            } else {
                entries.filter { it.category == categoryFilter }
            }
            return list.asReversed()
        }
    }

    fun snapshot(categoryFilter: DiagnosticCategory? = null): List<DiagnosticLogEntry> =
        snapshotEntries(categoryFilter)

    fun entryCount(): Int {
        @Suppress("UNUSED_VARIABLE")
        val observed = logVersion
        synchronized(lock) {
            return entries.size
        }
    }

    fun persistedFileSizeBytes(): Long {
        @Suppress("UNUSED_VARIABLE")
        val observed = logVersion
        return cachedPersistedSizeBytes
    }

    fun persistedFilePath(): String? {
        @Suppress("UNUSED_VARIABLE")
        val observed = logVersion
        synchronized(lock) {
            val dir = logDir ?: return null
            return activeLogFileLocked(dir).absolutePath
        }
    }

    fun clearAllLogs() {
        synchronized(lock) {
            entries.clear()
            trafficRing.clear()
            mediaRing.clear()
            breadcrumbs.clear()
            messageBus404FoldMap.clear()
            val clearGen = clearGeneration.incrementAndGet()
            cachedPersistedSizeBytes = 0L
            val dir = logDir
            if (dir != null) {
                runCatching {
                    diskIoExecutor.execute {
                        synchronized(diskIoLock) {
                            if (clearGeneration.get() != clearGen) return@synchronized
                            runCatching { activeLogFileLocked(dir).delete() }
                            runCatching { backupLogFileLocked(dir).delete() }
                            if (clearGeneration.get() == clearGen) {
                                cachedPersistedSizeBytes = 0L
                            }
                        }
                    }
                }
            }
        }
        bumpVersion()
    }

    fun resetForTest() {
        clearGeneration.incrementAndGet()
        drainDiskIo()
        synchronized(lock) {
            entries.clear()
            trafficRing.clear()
            mediaRing.clear()
            breadcrumbs.clear()
            messageBus404FoldMap.clear()
            logDir = null
            cachedPersistedSizeBytes = 0L
            exportSaveHandler = null
            runtimeEnvironmentProvider = null
            uiStateSnapshotProvider = null
            clockMsProvider = { System.currentTimeMillis() }
        }
        bumpVersion()
    }

    fun defaultExportFileName(nowMs: Long = System.currentTimeMillis()): String {
        val ts = runCatching { fileNameTimeFormatter.format(Instant.ofEpochMilli(nowMs)) }
            .getOrDefault(nowMs.toString())
        return "lindo-diagnostics-$ts.log"
    }

    fun requestExport(
        fileName: String,
        content: String,
        onResult: (Boolean, String) -> Unit = { _, _ -> }
    ): Boolean {
        val handler = exportSaveHandler ?: return false
        handler(fileName, content, onResult)
        return true
    }

    fun buildExportReport(range: DiagnosticTimeRange = DiagnosticTimeRange.ALL): String {
        val nowMs = clockMsProvider()
        var recentMediaLine: String? = null
        val (snap, recentTrafficLine, breadcrumbSnap) = synchronized(lock) {
            recentMediaLine = summarizeRecentMediaLocked(nowMs)
            Triple(
                entries.filter { range.includes(it.timestampMs, nowMs) },
                summarizeRecentTrafficLocked(nowMs),
                breadcrumbs.filter { range.includes(it.timestampMs, nowMs) }
            )
        }
        val winningCookies = runCatching { CookieSentinel.resolveWinningCookies(targetHost = "linux.do") }.getOrDefault(emptyMap())
        val hasT = winningCookies["_t"]?.value?.let { it.isNotBlank() && it != "demo_session_token" } == true
        val hasForumSession = winningCookies["_forum_session"]?.value?.isNotBlank() == true
        val hasRt = winningCookies["_rt"]?.value?.isNotBlank() == true
        val currentCfVal = winningCookies["cf_clearance"]?.value?.takeIf { it.isNotBlank() }
            ?: do_.linux.lindo.core.network.CfClearanceAuthority.incumbent
        val hasCfClearance = !currentCfVal.isNullOrBlank()
        val cfTag = secretTag("cf", currentCfVal)
        val challengedCfTag = secretTag("cf", do_.linux.lindo.core.network.CfClearanceAuthority.challenged)
        val freshRotAge = do_.linux.lindo.core.network.CfClearanceAuthority.freshVerifyRotatedAgeSecs(nowMs)?.let { "${it}s" } ?: "none"
        val snoozeRemain = "${do_.linux.lindo.core.network.NetworkPolicyEngine.proactiveVerifySnoozeRemainMs(nowMs = nowMs)}ms"
        val pillVisible = runCatching {
            do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible ||
                do_.linux.lindo.core.network.NetworkPolicyEngine.verifyAttentionNeeded
        }.getOrDefault(false)
        val cachedCsrf = runCatching { LinuxDoRepository.getCachedCsrfToken() }.getOrNull()
        val csrfCached = !cachedCsrf.isNullOrBlank()
        val tempCfBackup = secretTag(
            "cf",
            runCatching { do_.linux.lindo.core.network.NetworkPolicyEngine.tempCfBackupProvider?.invoke() }.getOrNull()
        )
        val hasApiKey = !UserApiKeyAuthManager.getApiKey().isNullOrBlank()
        val transportMode = if (UserApiKeyAuthManager.webViewHttpExecutor != null) "webview_bridge" else "okhttp_direct"
        val nowIso = runCatching { isoFormatter.format(Instant.ofEpochMilli(nowMs)) }.getOrDefault("")

        return buildString(4096) {
            appendLine("============================================================")
            appendLine("Lindo Diagnostic & Crash Log Report")
            appendLine("Version: $APP_VERSION_DISPLAY")
            appendLine("Generated At : $nowIso")
            appendLine("Time range   : " + if (range == DiagnosticTimeRange.ALL) "all retained" else "last ${range.hours}h")
            appendLine("Platform     : $platformSummary")
            appendLine("Transport    : $transportMode (browserOnly=${UserApiKeyAuthManager.requireBrowserTransportOnly})")
            appendLine(
                "Auth Flags   : authorized=${UserApiKeyAuthManager.isAuthorized()}, " +
                    "cookie_t=$hasT, forum_session=$hasForumSession, cookie_rt=$hasRt, cf_clearance=$hasCfClearance, " +
                    "cfTag=$cfTag, challengedCfTag=$challengedCfTag, csrfCached=$csrfCached, " +
                    "tempCfBackup=$tempCfBackup, api_key=$hasApiKey"
            )
            val cf429Cls = do_.linux.lindo.core.network.NetworkPolicyEngine.cf429Classifier
            appendLine(
                "Guard State  : rateLimited=${LinuxDoRepository.isRateLimitedNow()}" +
                    "(remain=${LinuxDoRepository.getTransientRateLimitRemainingMs(nowMs)}ms, " +
                    "serverWait=${LinuxDoRepository.getServerWaitRemainingMs(nowMs)}ms), " +
                    "cfCooldown=${LinuxDoRepository.isChallengeCooldownActive()}, " +
                    "bgChlRemain=${LinuxDoRepository.getBackgroundChallengeRemainingMs(nowMs)}ms, " +
                    "cf429Backoff=${cf429Cls.backoffRemainingMs(nowMs)}ms, " +
                    "cf429Hits=${cf429Cls.currentConsecutiveHits()}/${cf429Cls.totalHitsSinceReset()}, " +
                    "verifyAttention=${do_.linux.lindo.core.network.NetworkPolicyEngine.verifyAttentionNeeded}"
            )
            val meta = runCatching { do_.linux.lindo.core.network.NetworkPolicyEngine.liveRuntimeMetaProvider?.invoke() }.getOrNull()
            val healthSnap = runCatching {
                do_.linux.lindo.core.network.NetworkPolicyEngine.buildHealthSnapshot(
                    profileName = meta?.first ?: "default",
                    webViewGeneration = meta?.second ?: 0,
                    networkSignature = meta?.third ?: "unknown",
                    nowMs = nowMs
                ).toDiagnosticLine()
            }.getOrNull()
            if (!healthSnap.isNullOrBlank()) {
                appendLine("Health Snap  : $healthSnap freshRotAge=$freshRotAge snoozeRemain=$snoozeRemain pillVisible=$pillVisible")
            } else {
                appendLine("Health Snap  : freshRotAge=$freshRotAge snoozeRemain=$snoozeRemain pillVisible=$pillVisible")
            }
            if (do_.linux.lindo.core.network.EchRoutingPolicy.snapshot.supported) {
                appendLine("ECH State    : ${do_.linux.lindo.core.network.EchRoutingPolicy.toDiagnosticLine()}")
            }
            val envLines = runCatching { runtimeEnvironmentProvider?.invoke().orEmpty() }.getOrDefault(emptyList())
            for (line in envLines) {
                if (line.isNotBlank()) {
                    appendLine(redactSecrets(line.trim()))
                }
            }
            val uiStateLine = runCatching { uiStateSnapshotProvider?.invoke()?.trim() }.getOrNull()
            if (!uiStateLine.isNullOrBlank()) {
                appendLine("UiState      : ${redactSecrets(uiStateLine)}")
            }
            if (!recentTrafficLine.isNullOrBlank()) {
                appendLine("Traffic(60s) : $recentTrafficLine")
            }
            if (!recentMediaLine.isNullOrBlank()) {
                appendLine("Media(60s)   : $recentMediaLine")
            }
            appendLine("Log Entries  : ${snap.size} scope=ALL (All tokens, cookies, emails & search queries redacted)")
            appendLine("============================================================")
            appendLine()
            if (breadcrumbSnap.isNotEmpty()) {
                appendLine("--- Recent Breadcrumbs (last ${breadcrumbSnap.size}) ---")
                for (bc in breadcrumbSnap) {
                    append('[')
                    append(bc.timestampIso)
                    append("] [")
                    append(bc.tag)
                    append("] ")
                    appendLine(bc.action)
                }
                appendLine()
            }
            if (snap.isEmpty()) {
                appendLine("(No diagnostic or crash events recorded.)")
            } else {
                var idx = 0
                while (idx < snap.size) {
                    val item = snap[idx]
                    var runCount = 1
                    if (item.level != DiagnosticLevel.FATAL) {
                        while (idx + runCount < snap.size) {
                            val next = snap[idx + runCount]
                            if (next.level == item.level &&
                                next.category == item.category &&
                                next.tag == item.tag &&
                                next.summary == item.summary &&
                                next.detail == item.detail
                            ) {
                                runCount++
                            } else {
                                break
                            }
                        }
                    }
                    append('[')
                    append(item.timestampIso)
                    append("] [")
                    append(item.level.name)
                    append("] [")
                    append(item.category.name)
                    append("] [")
                    append(item.tag)
                    append("] ")
                    append(item.summary)
                    if (runCount > 1) {
                        append(" (×")
                        append(runCount)
                        append(')')
                    }
                    appendLine()
                    if (!item.detail.isNullOrBlank()) {
                        item.detail.lines().forEach { dLine ->
                            append("    ")
                            appendLine(dLine)
                        }
                    }
                    idx += runCount
                }
            }
        }.let(::redactLegacyHost)
    }
}
