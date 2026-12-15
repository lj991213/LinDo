package do_.linux.lindo.core.update

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.runUiSafeStateWrite
import do_.linux.lindo.core.network.NetworkPolicyEngine
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Release lookups have their own limits, unrelated to the forum session.
 * A plain 403 does not establish quota exhaustion. Only share a wait across
 * channels for a rate signal on the same origin. Never store response bodies. */
internal class ReleaseCheckBackoff {
    internal class Rejected(val status: Int, val waitMs: Long, source: String) :
        IllegalStateException("HTTP $status waitSource=$source waitMs=$waitMs")

    private data class Block(val status: Int, val until: Long)
    private val blocks = mutableMapOf<String, Block>()

    private fun origin(endpoint: String) = URI.create(endpoint).let { "${it.scheme}://${it.authority}" }

    @Synchronized
    fun check(endpoint: String, now: Long = System.currentTimeMillis()) {
        blocks.entries.removeAll { it.value.until <= now }
        val block = blocks[origin(endpoint)] ?: blocks[endpoint] ?: return
        throw Rejected(block.status, block.until - now, "local-cooldown")
    }

    @Synchronized
    fun reject(
        endpoint: String, status: Int, retry: String?, remaining: String?, reset: String?,
        now: Long = System.currentTimeMillis()
    ): Rejected {
        val exhausted = remaining?.trim() == "0"
        val retryMs = NetworkPolicyEngine.serverRetryAfterMillis(retryAfterHeader = retry, nowMs = now)
        val resetMs = if (exhausted)
            NetworkPolicyEngine.serverRetryAfterMillis(rateLimitResetHeader = reset, nowMs = now) else null
        val wait = maxOf(retryMs ?: 0L, resetMs ?: 0L).takeIf { it > 0L } ?: 60_000L
        val source = when (wait) {
            resetMs -> "quota-reset"
            retryMs -> "retry-after"
            else -> "local"
        }
        val key = if (status == 429 || exhausted || retryMs != null) origin(endpoint) else endpoint
        if ((blocks[key]?.until ?: 0L) < now + wait) blocks[key] = Block(status, now + wait)
        return Rejected(status, wait, source)
    }
}

data class MobileUpdateInfo(
    val hasUpdate: Boolean,
    val currentVersionName: String,
    val currentVersionCode: Int,
    val latestVersionName: String,
    val latestVersionCode: Int,
    val apkUrl: String,
    val sha256: String,
    val sizeBytes: Long,
    val notes: List<String>,
    val updatedAt: String,
    val isPrerelease: Boolean = false
)

data class UpdateDownloadProgress(
    val stage: String,
    val downloadedBytes: Long,
    val totalBytes: Long,
    val percent: Int,
    val message: String
)

/**
 * 纯 GitHub Releases 跨端检查更新与包体下载校验引擎 (`https://api.github.com/repos/lucaslus/LinDo/releases/latest`)：
 * 1. 全链路纯 HTTPS 直连 GitHub 官方接口与 Release Assets，绝不触碰社区会话；
 * 2. 当仓库尚未发布 Release (`HTTP 404`) 时平滑视为当前已是最新版本，零报错；
 * 3. 原生兼容两种发布形态：直接上传 `.apk` 到 GitHub Release（自动提取 `digest` SHA-256 与 Markdown 日志）或附带 `latest.json`；
 * 4. 支持已下载包秒级复用、SHA-256 完整性校验与调起系统 `FileProvider` PackageInstaller 覆盖升级。
 */
object AppUpdateManager {
    const val GITHUB_LATEST_RELEASE_API: String =
        "https://api.github.com/repos/lucaslus/LinDo/releases/latest"
    const val GITHUB_RELEASES_LIST_API: String =
        "https://api.github.com/repos/lucaslus/LinDo/releases?per_page=20"
    const val DOWNLOAD_PAGE_URL: String =
        "https://github.com/lucaslus/LinDo/releases"
    const val PAGES_STATIC_UPDATE_MANIFEST_URL: String =
        "https://lucaslus.github.io/LinDo/update-manifest.json"
    const val RELEASE_ASSET_STATIC_UPDATE_MANIFEST_URL: String =
        "https://github.com/lucaslus/LinDo/releases/latest/download/update-manifest.json"
    const val GITHUB_LATEST_RELEASE_REDIRECT_URL: String =
        "https://github.com/lucaslus/LinDo/releases/latest"

    private val json = Json { ignoreUnknownKeys = true }
    private val buildNumberRegex = Regex("""build[-_.]?(\d+)""", RegexOption.IGNORE_CASE)
    private val semverInNameRegex =
        Regex("""v?(\d+\.\d+\.\d+(?:-(?!build\d)[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)""", RegexOption.IGNORE_CASE)

    var latestInfo by mutableStateOf<MobileUpdateInfo?>(null)
        private set

    var checking by mutableStateOf(false)
        private set

    var downloading by mutableStateOf(false)
        private set

    var progress by mutableStateOf<UpdateDownloadProgress?>(null)
        private set

    var errorMessage by mutableStateOf<String?>(null)
        private set

    var dialogVisible by mutableStateOf(false)
        private set

    var betaChecking by mutableStateOf(false)
        private set

    var betaUpdateInfo by mutableStateOf<MobileUpdateInfo?>(null)
        private set

    var betaDialogVisible by mutableStateOf(false)
        private set

    @Volatile
    internal var betaApiEndpointOverrideForTest: String? = null

    internal var lastPromptedRelease by mutableStateOf("")
    internal var persistPromptedRelease: (String) -> Unit = {}

    var cachedApkReady by mutableStateOf(false)
        private set

    private data class CompletedCheck(val result: Result<MobileUpdateInfo>, val finishedAt: Long)
    private val checkMutex = Mutex()
    private val releaseChecks = ReleaseCheckBackoff()
    private val betaCheckMutex = Mutex()
    @Volatile private var completedCheck: CompletedCheck? = null
    @Volatile private var lastEndpointWasLoopback: Boolean = false
    private val etagBodyCache = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String>>()

    @Volatile
    var cacheDirProvider: (() -> File)? = null

    @Volatile
    var apkInstaller: ((File, String) -> Result<Unit>)? = null

    private val sha256Hex = Regex("[0-9A-Fa-f]{64}")

    internal fun isAllowedUpdateDownloadUrl(url: String, allowLoopbackForTest: Boolean = false): Boolean {
        val uri = runCatching { URI.create(url.trim()) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        if (allowLoopbackForTest && scheme == "http" && (host == "127.0.0.1" || host == "localhost")) {
            return true
        }
        if (scheme != "https") return false
        return host == "github.com" || host.endsWith(".githubusercontent.com")
    }

    private fun isLoopbackEndpoint(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { URI.create(url.trim()) }.getOrNull() ?: return false
        val host = uri.host?.lowercase() ?: return false
        return uri.scheme?.lowercase() == "http" && (host == "127.0.0.1" || host == "localhost")
    }

    private fun expectedApkFileName(info: MobileUpdateInfo): String {
        val safeVersion = info.latestVersionName
            .replace(Regex("[^0-9A-Za-z._-]"), "_")
            .ifBlank { "unknown" }
        val channelSuffix = if (info.isPrerelease && !safeVersion.contains('-')) "-prerelease" else ""
        return "Lindo-v${safeVersion}-build${info.latestVersionCode}${channelSuffix}.apk"
    }

    /**
     * 启动时与检查更新后自动回收已过期的本地安装包缓存：
     * - 若当前已是最新版本（或缓存中的 build <= 当前已安装 build），立即删除回收存储空间；
     * - 若远端发布了更高版本（如 1.1.1 取代 1.1.0），立即淘汰旧的 1.1.0.apk，绝不锁定旧包。
     */
    fun cleanupObsoleteCache(keepLatest: MobileUpdateInfo? = latestInfo) {
        runCatching {
            val baseDir = cacheDirProvider?.invoke() ?: return
            if (!baseDir.exists()) {
                runUiSafeStateWrite { cachedApkReady = false }
                return
            }
            val keepFileName = keepLatest
                ?.takeIf { it.hasUpdate && it.latestVersionCode > LinDoDiagnosticLogger.APP_BUILD }
                ?.let(::expectedApkFileName)

            var ready = false
            baseDir.listFiles()?.forEach { f ->
                if (!f.name.endsWith(".apk") && !f.name.endsWith(".part")) return@forEach
                if (keepFileName != null && f.name == keepFileName && f.length() > 100_000L) {
                    val expectedSha = keepLatest.sha256.trim()
                    val valid = cachedFileMatches(f, expectedSha)
                    if (valid) {
                        ready = true
                    } else {
                        runCatching { f.delete() }
                    }
                } else {
                    runCatching { f.delete() }
                }
            }
            runUiSafeStateWrite { cachedApkReady = ready }
        }
    }

    internal fun checkFailureLabel(error: Throwable, fallback: String): String =
        if (error is ReleaseCheckBackoff.Rejected) "GitHub ${error.status}，稍后重试" else fallback

    const val CHECK_INTERVAL_MS = 30L * 60_000L

    internal fun timeUntilNextCheck(): Long {
        val last = completedCheck ?: return 0
        val interval = if (last.result.isSuccess) CHECK_INTERVAL_MS else 5 * 60_000L
        return (last.finishedAt + interval - System.currentTimeMillis()).coerceIn(0L, interval)
    }

    suspend fun refreshIfStale() {
        if (apkInstaller == null || downloading || dialogVisible || betaDialogVisible || timeUntilNextCheck() > 0) return
        checkForUpdates()
    }

    private val MobileUpdateInfo.releaseKey get() = "${latestVersionName}:${latestVersionCode}"

    val hasPendingNotice: Boolean
        get() = latestInfo?.let { it.hasUpdate && it.releaseKey != lastPromptedRelease } == true

    fun acknowledgeNotice(info: MobileUpdateInfo) {
        if (info.releaseKey == lastPromptedRelease || info != latestInfo) return
        lastPromptedRelease = info.releaseKey
        persistPromptedRelease(info.releaseKey)
    }

    fun openDialog() {
        val info = latestInfo?.takeIf { it.hasUpdate } ?: return
        acknowledgeNotice(info)
        runUiSafeStateWrite {
            errorMessage = null
            betaDialogVisible = false
            dialogVisible = true
        }
    }

    fun openBetaDownloadDialog(info: MobileUpdateInfo) {
        if (!info.hasUpdate || !info.isPrerelease) return
        runUiSafeStateWrite {
            betaUpdateInfo = info
            errorMessage = null
            dialogVisible = false
            betaDialogVisible = true
        }
    }

    fun dismissDialog() {
        if (downloading) return
        runUiSafeStateWrite {
            dialogVisible = false
            betaDialogVisible = false
            errorMessage = null
        }
    }

    /**
     * 仅在用户主动通过「我的 -> Beta 版本」确认后调用：
     * - 查询 `/releases?per_page=20` 过滤 `!draft && prerelease`，选出 SemVer 最高的测试版；
     * - 严格按 SemVer `beta > current` 判定是否有更新（永不降级）；
     * - 绝不写入 `latestInfo` / `lastPromptedRelease` / 全局更新提示状态。
     */
    suspend fun checkBetaUpdate(
        apiEndpointOverride: String? = betaApiEndpointOverrideForTest
    ): Result<MobileUpdateInfo> = betaCheckMutex.withLock {
        val allowLoopback = isLoopbackEndpoint(apiEndpointOverride)
        lastEndpointWasLoopback = allowLoopback
        runUiSafeStateWrite { betaChecking = true }
        try {
            val info = withContext(Dispatchers.IO) {
                if (apiEndpointOverride == null) {
                    tryFetchBetaViaStaticManifest()?.let { return@withContext it }
                }
                val baseEndpoint = apiEndpointOverride ?: GITHUB_RELEASES_LIST_API
                releaseChecks.check(baseEndpoint)
                val cachedPair = if (apiEndpointOverride == null) etagBodyCache[baseEndpoint] else null
                val sep = if (baseEndpoint.contains('?')) '&' else '?'
                val targetEndpoint = if (cachedPair != null) baseEndpoint else "$baseEndpoint${sep}_t=${System.currentTimeMillis()}"
                val conn = (URI.create(targetEndpoint).toURL().openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    instanceFollowRedirects = true
                    connectTimeout = 10000
                    readTimeout = 12000
                    useCaches = false
                    setRequestProperty("Accept", "application/vnd.github+json")
                    if (cachedPair != null) {
                        setRequestProperty("If-None-Match", cachedPair.first)
                    } else {
                        setRequestProperty("Cache-Control", "no-cache")
                    }
                    setRequestProperty("User-Agent", "Lindo-Android/${LinDoDiagnosticLogger.APP_VERSION_NAME}")
                }
                try {
                    val status = conn.responseCode
                    if (status == 403 || status == 429) {
                        throw releaseChecks.reject(
                            baseEndpoint, status, conn.getHeaderField("Retry-After"),
                            conn.getHeaderField("X-RateLimit-Remaining"), conn.getHeaderField("X-RateLimit-Reset")
                        )
                    }
                    if (status == 404) {
                        return@withContext emptyBetaResult()
                    }
                    if (status != 304 && status !in 200..299) {
                        throw IllegalStateException("GitHub Release 接口响应异常 (HTTP $status)")
                    }
                    val releasesRaw = if (status == 304 && cachedPair != null) {
                        cachedPair.second
                    } else {
                        val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                        val etag = conn.getHeaderField("ETag")?.trim()?.takeIf { it.isNotEmpty() }
                        if (apiEndpointOverride == null && etag != null) {
                            etagBodyCache[baseEndpoint] = etag to text
                        }
                        text
                    }
                    val selected = selectLatestBetaReleaseObject(
                        releasesRawJson = releasesRaw,
                        allowLoopbackAssetUrls = allowLoopback
                    ) ?: return@withContext emptyBetaResult()

                    val (releaseObj, initialParsed) = selected
                    val assetsArr = releaseObj["assets"]?.jsonArray
                        ?.mapNotNull { it as? JsonObject }
                        .orEmpty()
                    val manifestUrl = assetsArr
                        .firstOrNull {
                            it["name"]?.jsonPrimitive?.content.equals("latest.json", ignoreCase = true)
                        }
                        ?.get("browser_download_url")?.jsonPrimitive?.content
                        ?.takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopback) }
                    val manifestRaw = manifestUrl?.let { fetchOptionalText(it) }
                    var parsed = if (manifestRaw != null) {
                        parseGithubReleaseObject(
                            root = releaseObj,
                            manifestRawJson = manifestRaw,
                            allowPrerelease = true,
                            allowLoopbackAssetUrls = allowLoopback
                        )
                    } else {
                        initialParsed
                    }
                    if (parsed.apkUrl.isNotBlank() && parsed.sha256.isBlank()) {
                        val sumsUrl = assetsArr
                            .firstOrNull {
                                it["name"]?.jsonPrimitive?.content.equals("SHA256SUMS.txt", ignoreCase = true)
                            }
                            ?.get("browser_download_url")?.jsonPrimitive?.content
                            ?.takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopback) }
                        val sumsRaw = sumsUrl?.let { fetchOptionalText(it) }
                        if (!sumsRaw.isNullOrBlank()) {
                            parsed = parseGithubReleaseObject(
                                root = releaseObj,
                                manifestRawJson = manifestRaw,
                                sha256SumsRaw = sumsRaw,
                                allowPrerelease = true,
                                allowLoopbackAssetUrls = allowLoopback
                            )
                        }
                    }
                    parsed
                } finally {
                    conn.disconnect()
                }
            }
            Result.success(info)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            LinDoDiagnosticLogger.warn(
                category = DiagnosticCategory.SYSTEM,
                tag = "AppUpdate",
                message = "GitHub Beta Release 检查未成功: ${t.message ?: t::class.simpleName}"
            )
            Result.failure(t)
        } finally {
            runUiSafeStateWrite { betaChecking = false }
        }
    }

    private fun emptyBetaResult(
        currentVersionName: String = LinDoDiagnosticLogger.APP_VERSION_NAME,
        currentVersionCode: Int = LinDoDiagnosticLogger.APP_BUILD
    ): MobileUpdateInfo = MobileUpdateInfo(
        hasUpdate = false,
        currentVersionName = currentVersionName,
        currentVersionCode = currentVersionCode,
        latestVersionName = "",
        latestVersionCode = currentVersionCode,
        apkUrl = "",
        sha256 = "",
        sizeBytes = 0L,
        notes = emptyList(),
        updatedAt = "",
        isPrerelease = true
    )

    suspend fun checkForUpdates(
        openDialogWhenAvailable: Boolean = false,
        apiEndpointOverride: String? = null
    ): Result<MobileUpdateInfo> {
        val previous = completedCheck
        val result = checkMutex.withLock {
            val newest = completedCheck
            if (newest != null && newest !== previous) return@withLock newest.result
            fetchUpdate(apiEndpointOverride).also {
                completedCheck = CompletedCheck(it, System.currentTimeMillis())
            }
        }
        if (openDialogWhenAvailable) openDialog()
        return result
    }

    private suspend fun fetchUpdate(apiEndpointOverride: String?): Result<MobileUpdateInfo> {
        val allowLoopback = isLoopbackEndpoint(apiEndpointOverride)
        lastEndpointWasLoopback = allowLoopback
        runUiSafeStateWrite { checking = true }
        return try {
            val info = withContext(Dispatchers.IO) {
                if (apiEndpointOverride == null) {
                    tryFetchStableViaStaticManifestOrRedirect()?.let { return@withContext it }
                }
                val baseEndpoint = apiEndpointOverride ?: GITHUB_LATEST_RELEASE_API
                releaseChecks.check(baseEndpoint)
                val cachedPair = if (apiEndpointOverride == null) etagBodyCache[baseEndpoint] else null
                val sep = if (baseEndpoint.contains('?')) '&' else '?'
                val targetEndpoint = if (cachedPair != null) baseEndpoint else "$baseEndpoint${sep}_t=${System.currentTimeMillis()}"
                val conn = (URI.create(targetEndpoint).toURL().openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    instanceFollowRedirects = true
                    connectTimeout = 10000
                    readTimeout = 12000
                    useCaches = false
                    setRequestProperty("Accept", "application/vnd.github+json")
                    if (cachedPair != null) {
                        setRequestProperty("If-None-Match", cachedPair.first)
                    } else {
                        setRequestProperty("Cache-Control", "no-cache")
                    }
                    setRequestProperty("User-Agent", "Lindo-Android/${LinDoDiagnosticLogger.APP_VERSION_NAME}")
                }
                try {
                    val status = conn.responseCode
                    if (status == 403 || status == 429) {
                        throw releaseChecks.reject(
                            baseEndpoint, status, conn.getHeaderField("Retry-After"),
                            conn.getHeaderField("X-RateLimit-Remaining"), conn.getHeaderField("X-RateLimit-Reset")
                        )
                    }
                    // HTTP 404 on `/releases/latest` means GitHub has no published Release yet -> cleanly report up-to-date!
                    if (status == 404) {
                        return@withContext MobileUpdateInfo(
                            hasUpdate = false,
                            currentVersionName = LinDoDiagnosticLogger.APP_VERSION_NAME,
                            currentVersionCode = LinDoDiagnosticLogger.APP_BUILD,
                            latestVersionName = LinDoDiagnosticLogger.APP_VERSION_NAME,
                            latestVersionCode = LinDoDiagnosticLogger.APP_BUILD,
                            apkUrl = "",
                            sha256 = "",
                            sizeBytes = 0L,
                            notes = emptyList(),
                            updatedAt = ""
                        )
                    }
                    if (status != 304 && status !in 200..299) {
                        throw IllegalStateException("GitHub Release 接口响应异常 (HTTP $status)")
                    }
                    val releaseRaw = if (status == 304 && cachedPair != null) {
                        cachedPair.second
                    } else {
                        val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                        val etag = conn.getHeaderField("ETag")?.trim()?.takeIf { it.isNotEmpty() }
                        if (apiEndpointOverride == null && etag != null) {
                            etagBodyCache[baseEndpoint] = etag to text
                        }
                        text
                    }
                    val releaseObj = json.parseToJsonElement(releaseRaw).jsonObject

                    // Optional `latest.json` asset inside GitHub Release assets
                    val assetsArr = releaseObj["assets"]?.jsonArray
                        ?.mapNotNull { it as? JsonObject }
                        .orEmpty()

                    val manifestUrl = assetsArr
                        .firstOrNull {
                            it["name"]?.jsonPrimitive?.content.equals("latest.json", ignoreCase = true)
                        }
                        ?.get("browser_download_url")?.jsonPrimitive?.content
                        ?.takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopback) }

                    val manifestRaw = manifestUrl?.let { fetchOptionalText(it) }
                    var parsed = parseGithubRelease(
                        releaseRawJson = releaseRaw,
                        manifestRawJson = manifestRaw,
                        allowLoopbackAssetUrls = allowLoopback
                    )
                    if (parsed.apkUrl.isNotBlank() && parsed.sha256.isBlank()) {
                        val sumsUrl = assetsArr
                            .firstOrNull {
                                it["name"]?.jsonPrimitive?.content.equals("SHA256SUMS.txt", ignoreCase = true)
                            }
                            ?.get("browser_download_url")?.jsonPrimitive?.content
                            ?.takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopback) }
                        val sumsRaw = sumsUrl?.let { fetchOptionalText(it) }
                        if (!sumsRaw.isNullOrBlank()) {
                            parsed = parseGithubRelease(
                                releaseRawJson = releaseRaw,
                                manifestRawJson = manifestRaw,
                                sha256SumsRaw = sumsRaw,
                                allowLoopbackAssetUrls = allowLoopback
                            )
                        }
                    }
                    parsed
                } finally {
                    conn.disconnect()
                }
            }
            withContext(Dispatchers.IO) {
                cleanupObsoleteCache(keepLatest = info)
            }
            runUiSafeStateWrite {
                latestInfo = info
                if (!info.hasUpdate) dialogVisible = false
            }
            Result.success(info)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            LinDoDiagnosticLogger.warn(
                category = DiagnosticCategory.SYSTEM,
                tag = "AppUpdate",
                message = "GitHub Release 检查更新未成功: ${t.message ?: t::class.simpleName}"
            )
            Result.failure(t)
        } finally {
            runUiSafeStateWrite {
                checking = false
            }
        }
    }

    private fun fetchOptionalText(url: String): String? = runCatching {
        val c = (URI.create(url).toURL().openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = true
            connectTimeout = 8000
            readTimeout = 10000
            setRequestProperty("User-Agent", "Lindo-Android/${LinDoDiagnosticLogger.APP_VERSION_NAME}")
        }
        try {
            if (c.responseCode in 200..299) {
                c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else null
        } finally {
            c.disconnect()
        }
    }.getOrNull()

    /**
     * Tier 1 + Tier 2 anti-403 stable update resolution:
     * 1) Static `update-manifest.json` on GitHub Pages CDN or GitHub Releases direct static asset
     * 2) `github.com/.../releases/latest` 302 redirect Location tag + `SHA256SUMS.txt` + optional `latest.json`
     */
    internal fun parseStaticManifestChannel(
        manifestRawJson: String,
        betaChannel: Boolean
    ): MobileUpdateInfo? = runCatching {
        val root = json.parseToJsonElement(manifestRawJson).jsonObject
        val relObj = if (betaChannel) {
            (root["beta"] as? JsonObject)
                ?: root.takeIf { it["prerelease"]?.jsonPrimitive?.booleanOrNull == true && it["assets"] is JsonArray }
        } else {
            (root["stable"] as? JsonObject)
                ?: root.takeIf { it["prerelease"]?.jsonPrimitive?.booleanOrNull != true && it["assets"] is JsonArray }
        } ?: return null
        val parsed = parseGithubReleaseObject(
            root = relObj,
            manifestRawJson = null,
            sha256SumsRaw = null,
            allowPrerelease = betaChannel
        )
        if (parsed.latestVersionName.isBlank()) null
        else if (parsed.hasUpdate && (parsed.apkUrl.isBlank() || !sha256Hex.matches(parsed.sha256))) null
        else parsed
    }.getOrNull()

    internal fun synthesizeReleaseJsonFromSums(
        tag: String,
        sumsRaw: String,
        repo: String = "lucaslus/LinDo"
    ): String? {
        val cleanTag = tag.trim()
        if (cleanTag.isEmpty() || !cleanTag.all { it.isLetterOrDigit() || it in "._-" }) return null
        val lineRe = Regex("""^([0-9a-fA-F]{64})\s+\*?(.+)$""")
        val assets = buildJsonArray {
            for (line in sumsRaw.lineSequence()) {
                val m = lineRe.matchEntire(line.trim()) ?: continue
                val sha = m.groupValues[1].lowercase()
                val fname = m.groupValues[2].trim().substringAfterLast('/')
                if (fname.isEmpty() || !fname.all { it.isLetterOrDigit() || it in "._-" }) continue
                add(
                    buildJsonObject {
                        put("name", JsonPrimitive(fname))
                        put("size", JsonPrimitive(0))
                        put("browser_download_url", JsonPrimitive("https://github.com/$repo/releases/download/$cleanTag/$fname"))
                        put("digest", JsonPrimitive("sha256:$sha"))
                    }
                )
            }
        }
        if (assets.isEmpty()) return null
        val obj = buildJsonObject {
            put("tag_name", JsonPrimitive(cleanTag))
            put("prerelease", JsonPrimitive(cleanTag.removePrefix("v").contains('-')))
            put("draft", JsonPrimitive(false))
            put("assets", assets)
        }
        return obj.toString()
    }

    private fun resolveLatestTagVia302Redirect(): String? = runCatching {
        val c = (URI.create(GITHUB_LATEST_RELEASE_REDIRECT_URL).toURL().openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 8000
            readTimeout = 8000
            useCaches = false
            setRequestProperty("Accept", "text/html")
            setRequestProperty("User-Agent", "Lindo-Android/${LinDoDiagnosticLogger.APP_VERSION_NAME}")
        }
        try {
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location").orEmpty().trim()
                val marker = "/releases/tag/"
                val idx = loc.indexOf(marker)
                if (idx >= 0) {
                    loc.substring(idx + marker.length)
                        .substringBefore('?')
                        .substringBefore('#')
                        .trim('/')
                        .takeIf { it.isNotEmpty() }
                } else null
            } else null
        } finally {
            c.disconnect()
        }
    }.getOrNull()

    private fun tryFetchStableViaStaticManifestOrRedirect(): MobileUpdateInfo? {
        for (manifestUrl in listOf(PAGES_STATIC_UPDATE_MANIFEST_URL, RELEASE_ASSET_STATIC_UPDATE_MANIFEST_URL)) {
            val raw = fetchOptionalText(manifestUrl) ?: continue
            parseStaticManifestChannel(raw, betaChannel = false)?.let { return it }
        }
        val tag = resolveLatestTagVia302Redirect() ?: return null
        val remoteSemver = tag.removePrefix("v").removePrefix("V").trim()
        val currentSemver = LinDoDiagnosticLogger.APP_VERSION_NAME
        if (remoteSemver.isNotEmpty() && compareSemver(remoteSemver, currentSemver) <= 0) {
            return MobileUpdateInfo(
                hasUpdate = false,
                currentVersionName = currentSemver,
                currentVersionCode = LinDoDiagnosticLogger.APP_BUILD,
                latestVersionName = remoteSemver,
                latestVersionCode = LinDoDiagnosticLogger.APP_BUILD,
                apkUrl = "",
                sha256 = "",
                sizeBytes = 0L,
                notes = emptyList(),
                updatedAt = ""
            )
        }
        val sumsUrl = "https://github.com/lucaslus/LinDo/releases/download/$tag/SHA256SUMS.txt"
        val sumsRaw = fetchOptionalText(sumsUrl) ?: return null
        val synthJson = synthesizeReleaseJsonFromSums(tag, sumsRaw) ?: return null
        val latestMeta = fetchOptionalText("https://github.com/lucaslus/LinDo/releases/download/$tag/latest.json")
        val parsed = runCatching {
            parseGithubRelease(
                releaseRawJson = synthJson,
                manifestRawJson = latestMeta,
                sha256SumsRaw = sumsRaw
            )
        }.getOrNull() ?: return null
        return if (parsed.hasUpdate && (parsed.apkUrl.isBlank() || !sha256Hex.matches(parsed.sha256))) null else parsed
    }

    private fun tryFetchBetaViaStaticManifest(): MobileUpdateInfo? {
        val raw = fetchOptionalText(PAGES_STATIC_UPDATE_MANIFEST_URL) ?: return null
        return parseStaticManifestChannel(raw, betaChannel = true)
    }

    suspend fun downloadAndInstall(
        info: MobileUpdateInfo,
        onFallbackOpenBrowser: (String) -> Unit
    ) {
        if (downloading) return
        val installer = apkInstaller
        if (installer == null) {
            runUiSafeStateWrite { betaDialogVisible = false }
            onFallbackOpenBrowser(info.apkUrl.ifBlank { DOWNLOAD_PAGE_URL })
            return
        }
        if (info.apkUrl.isBlank()) {
            runUiSafeStateWrite { errorMessage = "未找到可用的安装包地址" }
            return
        }

        runUiSafeStateWrite {
            downloading = true
            errorMessage = null
            progress = UpdateDownloadProgress(
                stage = "downloading",
                downloadedBytes = 0L,
                totalBytes = info.sizeBytes,
                percent = 1,
                message = "正在连接 GitHub Release 下载节点..."
            )
        }

        try {
            LinDoDiagnosticLogger.info(
                category = DiagnosticCategory.SYSTEM,
                tag = "AppUpdate",
                message = "Update download started (target=v${info.latestVersionName}, code=${info.latestVersionCode}, size=${info.sizeBytes}, beta=${info.isPrerelease})"
            )
            val verifiedApk = downloadAndVerifyApkToCache(info)
            val installRes = withContext(Dispatchers.IO) {
                installer(verifiedApk, info.sha256.trim())
            }
            installRes.onFailure { err ->
                LinDoDiagnosticLogger.error(
                    category = DiagnosticCategory.SYSTEM,
                    tag = "AppUpdate",
                    message = "Update installer launch failed (${err::class.java.simpleName}: ${err.message?.take(180).orEmpty()})"
                )
                runUiSafeStateWrite {
                    errorMessage = err.message ?: "无法调起系统安装器，请点击左下角前往 GitHub 下载"
                }
            }
            if (installRes.isSuccess) {
                LinDoDiagnosticLogger.info(
                    category = DiagnosticCategory.SYSTEM,
                    tag = "AppUpdate",
                    message = "Update installer handoff succeeded (code=${info.latestVersionCode}, bytes=${verifiedApk.length()})"
                )
                runUiSafeStateWrite {
                    downloading = false
                    dialogVisible = false
                    betaDialogVisible = false
                }
                return
            }
        } catch (t: Throwable) {
            LinDoDiagnosticLogger.warn(
                category = DiagnosticCategory.SYSTEM,
                tag = "AppUpdate",
                message = "Update download/verify failed (${t::class.java.simpleName}: ${t.message?.take(180).orEmpty()})"
            )
            runUiSafeStateWrite {
                errorMessage = t.message ?: "下载更新失败，请稍后重试或前往 GitHub 下载"
            }
        } finally {
            runUiSafeStateWrite {
                downloading = false
            }
        }
    }

    internal suspend fun downloadAndVerifyApkToCache(info: MobileUpdateInfo): File =
        withContext(Dispatchers.IO) {
            if (!isAllowedUpdateDownloadUrl(info.apkUrl, allowLoopbackForTest = lastEndpointWasLoopback)) {
                error("安装包下载地址不在受信任的 GitHub Releases 域名内，已拦截下载")
            }
            val expectedSha = info.sha256.trim()
            if (!sha256Hex.matches(expectedSha)) {
                if (!info.isPrerelease) {
                    runUiSafeStateWrite { cachedApkReady = false }
                }
                error("更新包缺少有效的 SHA-256 校验值，请重新检查更新")
            }
            val baseDir = cacheDirProvider?.invoke()
                ?: File(System.getProperty("java.io.tmpdir"), "lindo_updates")
            if (!baseDir.exists()) baseDir.mkdirs()

            val fileName = expectedApkFileName(info)
            val targetFile = File(baseDir, fileName)

            val partName = "$fileName.part"
            baseDir.listFiles()?.forEach { f ->
                if (f.name != fileName && f.name != partName && (f.name.endsWith(".apk") || f.name.endsWith(".part"))) {
                    runCatching { f.delete() }
                }
            }

            if (targetFile.exists() && targetFile.length() > 100_000L) {
                val cachedValid = cachedFileMatches(targetFile, expectedSha)
                if (cachedValid) {
                    runUiSafeStateWrite {
                        cachedApkReady = true
                        progress = UpdateDownloadProgress(
                            stage = "installing",
                            downloadedBytes = targetFile.length(),
                            totalBytes = targetFile.length(),
                            percent = 100,
                            message = "安装包已就绪，正在打开系统安装器..."
                        )
                    }
                    return@withContext targetFile
                } else {
                    runCatching { targetFile.delete() }
                    runUiSafeStateWrite { cachedApkReady = false }
                }
            }

            val partFile = File(baseDir, partName)
            val maxAttempts = 3
            var finalTotal = info.sizeBytes
            var finalDownloaded = 0L
            var lastAttemptErr: Throwable? = null

            for (attempt in 1..maxAttempts) {
                val resumeFrom = if (partFile.exists() && partFile.length() > 0L) partFile.length() else 0L
                val conn = (URI.create(info.apkUrl).toURL().openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    instanceFollowRedirects = true
                    connectTimeout = 15000
                    readTimeout = 35000
                    useCaches = false
                    setRequestProperty("User-Agent", "Lindo-Android/${LinDoDiagnosticLogger.APP_VERSION_NAME}")
                    if (resumeFrom > 0L) {
                        setRequestProperty("Range", "bytes=$resumeFrom-")
                    }
                }
                try {
                    val status = conn.responseCode
                    if (status == 416 && resumeFrom > 0L) {
                        // Existing .part reached or exceeded full size; verify or reset
                        if (cachedFileMatches(partFile, expectedSha)) {
                            finalDownloaded = partFile.length()
                            finalTotal = maxOf(finalTotal, finalDownloaded)
                            lastAttemptErr = null
                            break
                        } else {
                            runCatching { partFile.delete() }
                            continue
                        }
                    }
                    if (status != 206 && status !in 200..299) {
                        LinDoDiagnosticLogger.warn(
                            category = DiagnosticCategory.SYSTEM,
                            tag = "AppUpdate",
                            message = "APK download HTTP $status (code=${info.latestVersionCode}, attempt=$attempt/$maxAttempts)"
                        )
                        throw IllegalStateException("下载安装包失败 (HTTP $status)")
                    }
                    val appending = status == 206 && resumeFrom > 0L
                    val contentLen = conn.contentLengthLong.takeIf { it > 0L } ?: 0L
                    val total = when {
                        appending && contentLen > 0L -> resumeFrom + contentLen
                        contentLen > 0L -> contentLen
                        else -> info.sizeBytes
                    }
                    var downloaded = if (appending) resumeFrom else 0L
                    var lastEmitMs = 0L
                    val buf = ByteArray(32 * 1024)

                    conn.inputStream.use { input ->
                        FileOutputStream(partFile, appending).use { output ->
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n)
                                downloaded += n
                                val now = System.currentTimeMillis()
                                if (now - lastEmitMs >= 90L) {
                                    lastEmitMs = now
                                    val pct = if (total > 0L) {
                                        ((downloaded.toDouble() / total.toDouble()) * 95.0).toInt().coerceIn(1, 95)
                                    } else {
                                        45
                                    }
                                    runUiSafeStateWrite {
                                        progress = UpdateDownloadProgress(
                                            stage = "downloading",
                                            downloadedBytes = downloaded,
                                            totalBytes = total,
                                            percent = pct,
                                            message = if (appending) "正在断点续传新版本安装包..." else "正在从 GitHub 下载新版本安装包..."
                                        )
                                    }
                                }
                            }
                            output.fd.sync()
                        }
                    }
                    finalDownloaded = downloaded
                    finalTotal = maxOf(total, downloaded)
                    lastAttemptErr = null
                    break
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (err: Throwable) {
                    lastAttemptErr = err
                    if (attempt < maxAttempts) {
                        kotlinx.coroutines.delay(700L * attempt)
                    }
                } finally {
                    conn.disconnect()
                }
            }
            if (lastAttemptErr != null) {
                throw lastAttemptErr
            }

            runUiSafeStateWrite {
                progress = UpdateDownloadProgress(
                    stage = "verifying",
                    downloadedBytes = finalDownloaded,
                    totalBytes = finalTotal,
                    percent = 97,
                    message = "正在校验安装包 SHA-256..."
                )
            }

            val digest = MessageDigest.getInstance("SHA-256")
            partFile.inputStream().use { verifyIn ->
                val verifyBuf = ByteArray(64 * 1024)
                while (true) {
                    val n = verifyIn.read(verifyBuf)
                    if (n <= 0) break
                    digest.update(verifyBuf, 0, n)
                }
            }
            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actualSha.equals(expectedSha, ignoreCase = true)) {
                LinDoDiagnosticLogger.error(
                    category = DiagnosticCategory.SYSTEM,
                    tag = "AppUpdate",
                    message = "APK SHA-256 mismatch (code=${info.latestVersionCode}, expected=${expectedSha.take(12)}, actual=${actualSha.take(12)}, bytes=$finalDownloaded)"
                )
                runCatching { partFile.delete() }
                throw IllegalStateException("安装包完整性校验不一致，请重试")
            }

            if (targetFile.exists()) targetFile.delete()
            if (!partFile.renameTo(targetFile)) {
                partFile.copyTo(targetFile, overwrite = true)
                partFile.delete()
            }

            runUiSafeStateWrite {
                if (!info.isPrerelease) {
                    cachedApkReady = true
                }
                progress = UpdateDownloadProgress(
                    stage = "installing",
                    downloadedBytes = targetFile.length(),
                    totalBytes = targetFile.length(),
                    percent = 100,
                    message = "校验通过，正在调起系统安装程序..."
                )
            }
            targetFile
        }

    internal fun parseBetaReleasesList(
        releasesRawJson: String,
        currentVersionName: String = LinDoDiagnosticLogger.APP_VERSION_NAME,
        currentVersionCode: Int = LinDoDiagnosticLogger.APP_BUILD,
        allowLoopbackAssetUrls: Boolean = false
    ): MobileUpdateInfo {
        return selectLatestBetaReleaseObject(
            releasesRawJson = releasesRawJson,
            currentVersionName = currentVersionName,
            currentVersionCode = currentVersionCode,
            allowLoopbackAssetUrls = allowLoopbackAssetUrls
        )?.second ?: emptyBetaResult(currentVersionName, currentVersionCode)
    }

    internal fun selectLatestBetaReleaseObject(
        releasesRawJson: String,
        currentVersionName: String = LinDoDiagnosticLogger.APP_VERSION_NAME,
        currentVersionCode: Int = LinDoDiagnosticLogger.APP_BUILD,
        allowLoopbackAssetUrls: Boolean = false
    ): Pair<JsonObject, MobileUpdateInfo>? {
        val list = json.parseToJsonElement(releasesRawJson).jsonArray
            .mapNotNull { it as? JsonObject }
        val candidates = list.mapNotNull { obj ->
            val isDraft = obj["draft"]?.jsonPrimitive?.content?.toBooleanStrictOrNull() == true
            val isPre = obj["prerelease"]?.jsonPrimitive?.content?.toBooleanStrictOrNull() == true
            if (isDraft || !isPre) return@mapNotNull null
            val parsed = parseGithubReleaseObject(
                root = obj,
                currentVersionName = currentVersionName,
                currentVersionCode = currentVersionCode,
                allowPrerelease = true,
                allowLoopbackAssetUrls = allowLoopbackAssetUrls
            )
            obj to parsed
        }
        if (candidates.isEmpty()) return null
        val withApk = candidates.filter { it.second.apkUrl.isNotBlank() }
        val pool = withApk.ifEmpty { candidates }
        return pool.maxWithOrNull { (_, a), (_, b) ->
            val semver = compareSemver(a.latestVersionName, b.latestVersionName)
            if (semver != 0) semver
            else {
                val code = a.latestVersionCode.compareTo(b.latestVersionCode)
                if (code != 0) code else a.updatedAt.compareTo(b.updatedAt)
            }
        }
    }

    internal fun parseGithubRelease(
        releaseRawJson: String,
        manifestRawJson: String? = null,
        sha256SumsRaw: String? = null,
        currentVersionName: String = LinDoDiagnosticLogger.APP_VERSION_NAME,
        currentVersionCode: Int = LinDoDiagnosticLogger.APP_BUILD,
        allowPrerelease: Boolean = false,
        allowLoopbackAssetUrls: Boolean = false
    ): MobileUpdateInfo {
        val root = json.parseToJsonElement(releaseRawJson).jsonObject
        return parseGithubReleaseObject(
            root = root,
            manifestRawJson = manifestRawJson,
            sha256SumsRaw = sha256SumsRaw,
            currentVersionName = currentVersionName,
            currentVersionCode = currentVersionCode,
            allowPrerelease = allowPrerelease,
            allowLoopbackAssetUrls = allowLoopbackAssetUrls
        )
    }

    private fun parseGithubReleaseObject(
        root: JsonObject,
        manifestRawJson: String? = null,
        sha256SumsRaw: String? = null,
        currentVersionName: String = LinDoDiagnosticLogger.APP_VERSION_NAME,
        currentVersionCode: Int = LinDoDiagnosticLogger.APP_BUILD,
        allowPrerelease: Boolean = false,
        allowLoopbackAssetUrls: Boolean = false
    ): MobileUpdateInfo {
        val tagName = root["tag_name"]?.jsonPrimitive?.content.orEmpty().trim()
        val isDraft = root["draft"]?.jsonPrimitive?.content?.toBooleanStrictOrNull() == true
        val rawPrerelease = root["prerelease"]?.jsonPrimitive?.content?.toBooleanStrictOrNull() == true
        val publishedAt = root["published_at"]?.jsonPrimitive?.content.orEmpty().take(10)
        val bodyMd = root["body"]?.jsonPrimitive?.content.orEmpty()

        val apkAsset = root["assets"]?.jsonArray
            ?.mapNotNull { it as? JsonObject }
            ?.firstOrNull {
                it["name"]?.jsonPrimitive?.content?.endsWith(".apk", ignoreCase = true) == true
            }

        val apkName = apkAsset?.get("name")?.jsonPrimitive?.content.orEmpty()
        var apkUrl = apkAsset?.get("browser_download_url")?.jsonPrimitive?.content.orEmpty()
            .takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopbackAssetUrls) }
            .orEmpty()
        var sizeBytes = apkAsset?.get("size")?.jsonPrimitive?.content?.toLongOrNull() ?: 0L
        var sha256 = apkAsset?.get("digest")?.jsonPrimitive?.content.orEmpty()
            .removePrefix("sha256:").trim().takeIf(sha256Hex::matches).orEmpty()

        val buildInAssetName = buildNumberRegex.find(apkName)?.groupValues?.getOrNull(1)?.toIntOrNull()
        val versionInAssetName = semverInNameRegex.find(apkName)?.groupValues?.getOrNull(1)
        val cleanTagVersion = tagName.trimStart('v', 'V')

        var latestVersionName = when {
            rawPrerelease && cleanTagVersion.contains('-') &&
                (versionInAssetName.isNullOrBlank() || !versionInAssetName.contains('-')) -> cleanTagVersion
            !versionInAssetName.isNullOrBlank() -> versionInAssetName
            else -> cleanTagVersion.ifBlank { currentVersionName }
        }
        var latestVersionCode = buildInAssetName ?: currentVersionCode
        var updatedAt = publishedAt
        var notes = extractNotesFromMarkdown(bodyMd)

        // If an optional `latest.json` asset is attached to the GitHub Release, merge its exact fields
        if (!manifestRawJson.isNullOrBlank()) {
            runCatching {
                val mRoot = json.parseToJsonElement(manifestRawJson).jsonObject
                mRoot["updatedAt"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }?.let {
                    updatedAt = it
                }
                val androidObj = mRoot["android"]?.jsonObject
                if (androidObj != null) {
                    androidObj["versionName"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }?.let {
                        latestVersionName = it
                    }
                    androidObj["versionCode"]?.jsonPrimitive?.content?.toIntOrNull()?.let {
                        latestVersionCode = it
                    }
                    if (apkUrl.isBlank()) {
                        androidObj["apkUrl"]?.jsonPrimitive?.content
                            ?.takeIf { isAllowedUpdateDownloadUrl(it, allowLoopbackForTest = allowLoopbackAssetUrls) }
                            ?.let { apkUrl = it }
                    }
                    androidObj["sha256"]?.jsonPrimitive?.content?.trim()?.takeIf(sha256Hex::matches)?.let {
                        sha256 = it.trim()
                    }
                    androidObj["sizeBytes"]?.jsonPrimitive?.content?.toLongOrNull()?.takeIf { it > 0L }?.let {
                        sizeBytes = it
                    }
                    val mNotes = androidObj["notes"]?.jsonArray
                        ?.mapNotNull { it.jsonPrimitive.content.trim().takeIf(String::isNotEmpty) }
                        .orEmpty()
                    if (mNotes.isNotEmpty()) notes = mNotes
                }
            }
        }

        if (sha256.isBlank() && apkName.isNotBlank() && !sha256SumsRaw.isNullOrBlank()) {
            sha256 = extractSha256FromSums(sha256SumsRaw, apkName)
        }

        val semverCmp = compareSemver(latestVersionName, currentVersionName)
        val hasUpdate = if (allowPrerelease) {
            val isNewerBeta = semverCmp > 0
            if (isNewerBeta && latestVersionCode <= currentVersionCode) {
                latestVersionCode = currentVersionCode + 1
            }
            !isDraft && rawPrerelease && apkUrl.isNotBlank() && isNewerBeta
        } else {
            val isNewerByCode = latestVersionCode > currentVersionCode
            val isBetaToStableUpgrade = currentVersionName.contains('-') &&
                semverCmp > 0 &&
                latestVersionCode >= currentVersionCode
            val isNewerBySemver = (buildInAssetName == null && manifestRawJson.isNullOrBlank() && semverCmp > 0) ||
                isBetaToStableUpgrade
            if (isNewerBySemver && latestVersionCode <= currentVersionCode) {
                latestVersionCode = currentVersionCode + 1
            }
            !isDraft && !rawPrerelease && apkUrl.isNotBlank() && (isNewerByCode || isNewerBySemver)
        }

        return MobileUpdateInfo(
            hasUpdate = hasUpdate,
            currentVersionName = currentVersionName,
            currentVersionCode = currentVersionCode,
            latestVersionName = latestVersionName,
            latestVersionCode = latestVersionCode,
            apkUrl = apkUrl,
            sha256 = sha256,
            sizeBytes = sizeBytes,
            notes = notes,
            updatedAt = updatedAt,
            isPrerelease = rawPrerelease
        )
    }

    internal fun extractSha256FromSums(sumsRaw: String, assetFileName: String): String {
        val target = assetFileName.trim().substringAfterLast('/')
        if (target.isEmpty()) return ""
        for (rawLine in sumsRaw.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty() || line.startsWith("#")) continue
            val wsIdx = line.indexOfFirst { it.isWhitespace() }
            if (wsIdx != 64) continue
            val hash = line.substring(0, 64)
            if (!hash.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) continue
            val fileToken = line.substring(wsIdx)
                .trim()
                .removePrefix("*")
                .removePrefix("./")
                .substringAfterLast('/')
            if (fileToken.equals(target, ignoreCase = true)) {
                return hash.lowercase()
            }
        }
        return ""
    }

    private val markdownLinkRegex = Regex("""\[([^\]]+)]\((https?://[^)\s]+)\)""")
    private val prAuthorSuffixRegex = Regex("""\s+by\s+@\S+\s+in\s+https?://\S+""", RegexOption.IGNORE_CASE)
    private val bareUrlRegex = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
    private val numberedBulletRegex = Regex("""^\d+\.\s+""")

    internal fun extractNotesFromMarkdown(body: String): List<String> =
        body.lineSequence()
            .map { it.trim() }
            .takeWhile { line ->
                !line.contains("Download based on your OS", ignoreCase = true) &&
                    !line.contains("按系统选择下载")
            }
            .filter { line ->
                line.isNotEmpty() &&
                    !line.startsWith("#") &&
                    !line.startsWith("|") &&
                    !line.startsWith("<") &&
                    !line.startsWith("![") &&
                    !line.startsWith("[![") &&
                    !line.startsWith("```") &&
                    !line.startsWith("---") &&
                    !line.startsWith("***") &&
                    !line.contains("Full Changelog", ignoreCase = true) &&
                    !line.contains("完整变更记录") &&
                    !line.contains("What's Changed", ignoreCase = true) &&
                    !line.contains("New Contributors", ignoreCase = true) &&
                    !line.contains("made their first contribution", ignoreCase = true)
            }
            .mapNotNull { raw ->
                val cleaned = raw
                    .removePrefix("- ")
                    .removePrefix("* ")
                    .removePrefix("• ")
                    .replace(numberedBulletRegex, "")
                    .replace(markdownLinkRegex, "$1")
                    .replace(prAuthorSuffixRegex, "")
                    .replace(bareUrlRegex, "")
                    .replace("**", "")
                    .replace("__", "")
                    .replace("`", "")
                    .trim()
                    .trimEnd(':', '：', '-', '·')
                    .trim()
                cleaned.takeIf {
                    it.isNotEmpty() && !it.startsWith("chore(release)", ignoreCase = true)
                }
            }
            .distinct()
            .take(6)
            .toList()

    internal fun compareSemver(a: String, b: String): Int {
        fun parse(s: String): Pair<List<Int>, List<String>?> {
            val trimmed = s.trim().trimStart('v', 'V')
            val withoutBuild = trimmed.substringBefore('+')
            val dashIdx = withoutBuild.indexOf('-')
            val coreStr = if (dashIdx >= 0) withoutBuild.substring(0, dashIdx) else withoutBuild
            val preStr = if (dashIdx >= 0) withoutBuild.substring(dashIdx + 1) else ""
            val core = coreStr.split('.').map { token ->
                token.takeWhile { it.isDigit() }.toIntOrNull() ?: 0
            }
            val pre = preStr.takeIf { it.isNotEmpty() }?.split('.')
            return core to pre
        }
        val (pa, preA) = parse(a)
        val (pb, preB) = parse(b)
        for (i in 0..2) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        if (preA == null && preB == null) return 0
        if (preA == null) return 1
        if (preB == null) return -1
        val count = minOf(preA.size, preB.size)
        for (i in 0 until count) {
            val ia = preA[i]
            val ib = preB[i]
            val na = ia.toLongOrNull()
            val nb = ib.toLongOrNull()
            val cmp = when {
                na != null && nb != null -> na.compareTo(nb)
                na != null -> -1
                nb != null -> 1
                else -> ia.compareTo(ib)
            }
            if (cmp != 0) return cmp
        }
        return preA.size.compareTo(preB.size)
    }

    internal fun cachedFileMatches(file: File, expected: String): Boolean =
        sha256Hex.matches(expected) && file.isFile && computeSha256(file).equals(expected, ignoreCase = true)

    private fun computeSha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(32 * 1024)
        FileInputStream(file).use { fis ->
            while (true) {
                val n = fis.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
