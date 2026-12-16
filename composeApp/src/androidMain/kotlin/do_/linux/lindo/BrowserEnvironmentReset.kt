package do_.linux.lindo

import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.AccountSessionGate
import do_.linux.lindo.core.network.AndroidVerificationEnginePolicy
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.SavedAccounts
import do_.linux.lindo.core.network.StartupClearance
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import kotlin.coroutines.resume

/**
 * Android WebView browser environment reset (W1) & Cloudflare cookie snapshot helper (W4).
 *
 * - Level 1 (in-place, no restart): wipes all WebView cookies, WebStorage, HTTP cache, and rotated
 *   profiles while backing up and restoring only `_t` and `_forum_session`, then clears in-memory CF
 *   state and rebuilds the persistent API bridge WebView.
 * - Level 2 (deep reset, API 28+, manual confirmation only): persists session to encrypted prefs,
 *   increments the WebView data directory suffix generation (`env<N>`), and restarts the app process
 *   so Chromium starts with a completely clean data directory (clearing Alt-Svc, HSTS, Reporting,
 *   Network Persistent State, etc.) while restoring `_t` / `_forum_session` on next launch.
 */
internal object BrowserEnvironmentReset {
    private const val ENV_PREF_NAME = "lindo_webview_env"
    private const val KEY_DATA_SUFFIX_GEN = "data_suffix_gen"
    private const val KEY_CLEARANCE_ENV = "last_clearance_env"
    private const val SUFFIX_PREFIX = "env"

    private val resetMutex = Mutex()
    private val startupClearance = StartupClearance()

    // Independent of account persistence: saving a new user_agent during onPause must
    // not acknowledge an interrupted WebView cleanup. Only expire the forum clearance.
    fun prepareStartupCookies(
        context: Context, raw: String, userAgent: String, legacyUserAgent: String?, readInfos: () -> List<String>
    ): String {
        if (userAgent.isBlank()) return raw
        val env = context.getSharedPreferences(ENV_PREF_NAME, Context.MODE_PRIVATE)
        val current = "${LinDoDiagnosticLogger.APP_BUILD}|$userAgent"
        val stored = env.getString(KEY_CLEARANCE_ENV, null)
        val previous = stored ?: legacyUserAgent?.let { "legacy|$it" }
        // Preserve the old UA until a real UA migration is confirmed, even if onPause saves the new one.
        val baseline = if (startupClearance.userAgentChanged(previous, current)) previous else current
        if (stored != baseline) env.edit().putString(KEY_CLEARANCE_ENV, baseline).apply()
        return startupClearance.prepare(raw, previous, current, readInfos) {
            CoroutineScope(MainActivity.cookieIoDispatcher).launch {
                val completed = runCatching {
                    MainActivity.sanitizeStaleClearanceCookiesBeforeVerify(upgrading = true)
                    MainActivity.currentWebViewCookieManager().flush()
                    MainActivity.readCurrentClearanceValues(strict = true).isEmpty() &&
                        env.edit().putString(KEY_CLEARANCE_ENV, current).commit()
                }.getOrDefault(false)
                if (completed) {
                    LinDoDiagnosticLogger.info(DiagnosticCategory.NETWORK, "BrowserEnv", "Startup clearance refresh complete")
                } else {
                    LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "BrowserEnv", "Clearance refresh incomplete, retrying next launch")
                }
            }
        }
    }

    suspend fun awaitStartupCookies() = startupClearance.await()

    @Volatile
    var activeDataDirectorySuffix: String = "default"
        private set

    @Volatile
    var activeDataSuffixGen: Int = 0
        private set

    @Volatile
    var suffixApplyFailed: Boolean = false
        private set

    fun isDeepResetSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P

    /**
     * MUST be called from [LinDoApplication.onCreate] BEFORE any Activity, WebView, CookieManager,
     * or `WebSettings.getDefaultUserAgent` touches Chromium in this process.
     */
    fun applyDataDirectorySuffixOnAppStart(app: Application) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val prefs = runCatching { app.getSharedPreferences(ENV_PREF_NAME, Context.MODE_PRIVATE) }.getOrNull() ?: return
        val gen = prefs.getInt(KEY_DATA_SUFFIX_GEN, 0).coerceAtLeast(0)
        activeDataSuffixGen = gen
        if (gen <= 0) {
            activeDataDirectorySuffix = "default"
            return
        }
        val suffix = "$SUFFIX_PREFIX$gen"
        try {
            WebView.setDataDirectorySuffix(suffix)
            activeDataDirectorySuffix = suffix
            suffixApplyFailed = false
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.SYSTEM,
                "BrowserEnv",
                "Applied WebView data directory suffix (suffix=$suffix, gen=$gen)"
            )
            scheduleObsoleteWebViewDirCleanup(app, activeSuffix = suffix)
        } catch (err: Throwable) {
            suffixApplyFailed = true
            activeDataDirectorySuffix = "default"
            LinDoDiagnosticLogger.warn(
                DiagnosticCategory.SYSTEM,
                "BrowserEnv",
                "Could not apply WebView data directory suffix (suffix=$suffix, err=${err.javaClass.simpleName}: ${err.message})"
            )
        }
    }

    private fun scheduleObsoleteWebViewDirCleanup(app: Application, activeSuffix: String) {
        Thread({
            runCatching {
                val activeDataDirName = "app_webview_$activeSuffix"
                val activeCacheSuffix = "_$activeSuffix"
                val cleanedNames = mutableListOf<String>()
                var freedBytes = 0L

                fun dirSizeBytes(file: File): Long {
                    if (!file.exists()) return 0L
                    if (file.isFile) return file.length()
                    return file.listFiles()?.sumOf(::dirSizeBytes) ?: 0L
                }

                val dataDir = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) app.dataDir else app.filesDir.parentFile
                dataDir?.listFiles()?.forEach { child ->
                    val name = child.name
                    val isObsoleteDataDir = child.isDirectory &&
                        name != activeDataDirName &&
                        (name == "app_webview" || name.startsWith("app_webview_$SUFFIX_PREFIX"))
                    if (isObsoleteDataDir) {
                        val size = dirSizeBytes(child)
                        if (child.deleteRecursively()) {
                            cleanedNames += name
                            freedBytes += size
                        }
                    }
                }

                app.cacheDir?.listFiles()?.forEach { child ->
                    val name = child.name
                    val lower = name.lowercase()
                    val isObsoleteCacheDir = child.isDirectory &&
                        !name.endsWith(activeCacheSuffix) &&
                        (lower == "webview" || lower.startsWith("webview_$SUFFIX_PREFIX"))
                    if (isObsoleteCacheDir) {
                        val size = dirSizeBytes(child)
                        if (child.deleteRecursively()) {
                            cleanedNames += "cache/$name"
                            freedBytes += size
                        }
                    }
                }

                if (cleanedNames.isNotEmpty()) {
                    LinDoDiagnosticLogger.info(
                        DiagnosticCategory.SYSTEM,
                        "BrowserEnv",
                        "Cleaned obsolete WebView directories (active=$activeDataDirName, removed=${cleanedNames.joinToString(",")}, freedBytes=$freedBytes)"
                    )
                }
            }
        }, "lindo-webview-env-gc").apply {
            isDaemon = true
            start()
        }
    }

    /**
     * Reads a secret-free Cloudflare cookie snapshot (`cf_clearance`, `__cf_bm`, `_cfuvid`, `cf_chl_*`)
     * on `MainActivity.cookieIoDispatcher`.
     */
    suspend fun readCloudflareCookieSnapshot(
        cm: CookieManager = MainActivity.currentWebViewCookieManager()
    ): AndroidVerificationEnginePolicy.CloudflareCookieSnapshot = MainActivity.runOnCookieIo {
        readCloudflareCookieSnapshotLocked(cm)
    }

    private fun readCloudflareCookieSnapshotLocked(
        cm: CookieManager
    ): AndroidVerificationEnginePolicy.CloudflareCookieSnapshot {
        val rawHeader = runCatching { cm.getCookie("https://linux.do").orEmpty() }.getOrDefault("")
        val rawInfos = if (androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.GET_COOKIE_INFO)) {
            runCatching {
                androidx.webkit.CookieManagerCompat.getCookieInfo(cm, "https://linux.do")
            }.getOrDefault(emptyList())
        } else {
            emptyList()
        }
        return AndroidVerificationEnginePolicy.inspectCloudflareCookieSnapshot(
            rawCookieHeader = rawHeader,
            rawCookieInfos = rawInfos
        )
    }

    private fun extractCookieValue(rawCookieHeader: String?, targetName: String): String? {
        if (rawCookieHeader.isNullOrBlank()) return null
        var found: String? = null
        rawCookieHeader.split(';').forEach { segment ->
            val trimmed = segment.trim()
            val eq = trimmed.indexOf('=')
            if (eq > 0 && trimmed.substring(0, eq).trim() == targetName) {
                trimmed.substring(eq + 1).trim().takeIf { it.isNotEmpty() }?.let { found = it }
            }
        }
        return found
    }

    /**
     * Level-1 in-place reset (no restart): preserves `_t` and `_forum_session` while clearing all
     * cookies, WebStorage, HTTP cache, rotated Chromium profiles, and in-memory CF guard state.
     *
     * IMPORTANT: Callers running inside the verification flow MUST pass `useAccountGate = false`
     * because in-flight reply/read callers hold `AccountSessionGate.read` while awaiting verification;
     * acquiring `AccountSessionGate.replace` there would deadlock for up to 30 seconds.
     */
    suspend fun resetInPlace(
        activity: MainActivity,
        reason: String,
        manual: Boolean,
        useAccountGate: Boolean = manual
    ): Boolean {
        val nowMs = System.currentTimeMillis()
        if (!manual && AndroidVerificationEnginePolicy.isInAutoResetCooldown(nowMs)) {
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.NETWORK,
                "BrowserEnv",
                "Skipped auto Level-1 reset due to 10-minute cooldown (reason=$reason)"
            )
            return false
        }
        if (SavedAccounts.busy || SavedAccounts.adding || UserApiKeyAuthManager.pendingOtpToken != null) {
            LinDoDiagnosticLogger.warn(
                DiagnosticCategory.NETWORK,
                "BrowserEnv",
                "Refused Level-1 reset during account switch or pending OTP (reason=$reason, manual=$manual)"
            )
            return false
        }
        if (activity.isFinishing || activity.isDestroyed) return false

        suspend fun executeLocked(): Boolean = resetMutex.withLock {
            val lockedNow = System.currentTimeMillis()
            if (!manual && AndroidVerificationEnginePolicy.isInAutoResetCooldown(lockedNow)) {
                return@withLock false
            }
            if (SavedAccounts.busy || SavedAccounts.adding || UserApiKeyAuthManager.pendingOtpToken != null) {
                return@withLock false
            }
            if (activity.isFinishing || activity.isDestroyed) return@withLock false

            val startMs = SystemClock.elapsedRealtime()
            // 1. Persist latest session snapshot to encrypted prefs as a recovery fallback.
            activity.persistSessionToDiskForReset()

            // 2. Capture pre-reset CF snapshot and back up auth cookies (`_t`, `_forum_session`).
            val (beforeSnapshot, savedT, savedForumSession) = MainActivity.runOnCookieIo {
                val activeCm = MainActivity.currentWebViewCookieManager()
                val snap = readCloudflareCookieSnapshotLocked(activeCm)
                val rawHeader = runCatching { activeCm.getCookie("https://linux.do").orEmpty() }.getOrDefault("")
                val sentinelCookies = CookieSentinel.resolveWinningCookies(targetHost = "linux.do")
                val tokenT = extractCookieValue(rawHeader, "_t")
                    ?.takeUnless { it == "demo_session_token" }
                    ?: sentinelCookies["_t"]?.value?.takeIf { it.isNotBlank() && it != "demo_session_token" }
                val forumSession = extractCookieValue(rawHeader, "_forum_session")
                    ?: sentinelCookies["_forum_session"]?.value?.takeIf { it.isNotBlank() }
                Triple(snap, tokenT, forumSession)
            }
            val hadAuthBefore = UserApiKeyAuthManager.isAuthorized() && !savedT.isNullOrBlank()

            // Once destructive wipe starts, run under NonCancellable so modal dismissal cannot leave `_t` missing.
            withContext(NonCancellable) {
                // 3. Tear down handoff view and abort in-flight bridge work on Main thread.
                withContext(Dispatchers.Main) {
                    MainActivity.discardHandoffVerifyWebView()
                    activity.abortAllInFlightBridgeWorkForReset("env_reset")
                }

                // 4. Wipe cookies in active + default CookieManagers on LindoCookieIo.
                MainActivity.runOnCookieIo {
                    val activeCm = MainActivity.currentWebViewCookieManager()
                    val defaultCm = CookieManager.getInstance()
                    val managers = if (activeCm !== defaultCm) listOf(activeCm, defaultCm) else listOf(defaultCm)
                    for (mgr in managers) {
                        withTimeoutOrNull(3_000L) {
                            suspendCancellableCoroutine<Unit> { cont ->
                                runCatching {
                                    mgr.removeAllCookies {
                                        if (cont.isActive) cont.resume(Unit)
                                    }
                                }.onFailure {
                                    if (cont.isActive) cont.resume(Unit)
                                }
                            }
                        }
                        runCatching { mgr.flush() }
                    }
                }

                // 5. Clear WebStorage, WebView cache, and delete rotated profiles -> return to Default profile.
                withContext(Dispatchers.Main) {
                    if (MainActivity.isMultiProfileSupported()) {
                        runCatching {
                            val store = androidx.webkit.ProfileStore.getInstance()
                            val rotated = store.allProfileNames.filter { it.startsWith("lindo_net_") }
                            for (name in rotated) {
                                runCatching {
                                    store.getProfile(name)?.webStorage?.deleteAllData()
                                }
                                runCatching { store.deleteProfile(name) }
                            }
                        }
                    }
                    MainActivity.resetActiveProfileToDefault()
                    runCatching { WebStorage.getInstance().deleteAllData() }
                    runCatching { activity.apiWebView?.clearCache(true) }
                    runCatching { MainActivity.activeModalWebView?.clearCache(true) }
                }

                // 6. Restore canonical `_t` and `_forum_session` into Default CookieManager and verify.
                val (afterSnapshot, tRestored) = MainActivity.runOnCookieIo {
                    val defaultCm = CookieManager.getInstance()
                    defaultCm.setAcceptCookie(true)
                    var tWriteAccepted = !hadAuthBefore
                    if (hadAuthBefore && !savedT.isNullOrBlank()) {
                        tWriteAccepted = withTimeoutOrNull(3_000L) {
                            suspendCancellableCoroutine<Boolean> { cont ->
                                defaultCm.setCookie(
                                    "https://linux.do",
                                    "_t=$savedT; Path=/; Max-Age=5184000; Secure; HttpOnly; SameSite=Lax"
                                ) { accepted ->
                                    if (cont.isActive) cont.resume(accepted)
                                }
                            }
                        } == true
                        if (!savedForumSession.isNullOrBlank()) {
                            withTimeoutOrNull(3_000L) {
                                suspendCancellableCoroutine<Unit> { cont ->
                                    defaultCm.setCookie(
                                        "https://linux.do",
                                        "_forum_session=$savedForumSession; Path=/; Secure; HttpOnly; SameSite=Lax"
                                    ) {
                                        if (cont.isActive) cont.resume(Unit)
                                    }
                                }
                            }
                        }
                        runCatching { defaultCm.flush() }
                    }
                    val afterHeader = runCatching { defaultCm.getCookie("https://linux.do").orEmpty() }.getOrDefault("")
                    val verifiedT = !hadAuthBefore || (tWriteAccepted && !extractCookieValue(afterHeader, "_t").isNullOrBlank())
                    readCloudflareCookieSnapshotLocked(defaultCm) to verifiedT
                }

                // 7. Clear in-memory CF & guard state.
                CookieSentinel.purgeCfCookiesOnly(domain = "linux.do")
                CfClearanceAuthority.reset()
                activity.clearTempPreVerifyCfBackup()
                LinuxDoRepository.updateCsrfToken(null)
                LinuxDoRepository.clearChallengeCooldown()
                LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
                NetworkPolicyEngine.cf429Classifier.reset()
                NetworkPolicyEngine.backgroundChallengeTracker.reset()
                activity.clearPassedWebSessionForReset()
                if (!manual) {
                    AndroidVerificationEnginePolicy.recordAutoReset(System.currentTimeMillis())
                }

                // 8. Rebuild persistent API WebView so JS-side CSRF / state starts clean.
                val rebuilt = activity.rebuildApiWebViewForReset("env_reset")
                val elapsedMs = (SystemClock.elapsedRealtime() - startMs).coerceAtLeast(0L)
                LinDoDiagnosticLogger.info(
                    DiagnosticCategory.NETWORK,
                    "BrowserEnv",
                    "Level-1 in-place reset completed (reason=$reason, manual=$manual, suffix=$activeDataDirectorySuffix, tRestored=$tRestored, apiRebuilt=$rebuilt, elapsedMs=$elapsedMs, before=[${beforeSnapshot.diagnosticSummary}], after=[${afterSnapshot.diagnosticSummary}])"
                )
                tRestored
            }
        }

        return if (useAccountGate) {
            // Abort in-flight requests BEFORE entering AccountSessionGate.replace so hung readers drain immediately.
            withContext(Dispatchers.Main) {
                activity.abortAllInFlightBridgeWorkForReset("env_reset_pre_gate")
            }
            AccountSessionGate.replace { executeLocked() }
        } else {
            executeLocked()
        }
    }

    /**
     * Level-2 deep reset (API 28+, manual confirmation only): switches WebView's data directory suffix
     * to a brand-new directory and restarts the app process while preserving encrypted login session.
     */
    suspend fun triggerDeepResetAndRestart(
        activity: MainActivity,
        reason: String
    ): Boolean {
        if (!isDeepResetSupported()) {
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.NETWORK,
                "BrowserEnv",
                "Deep reset unsupported on SDK ${Build.VERSION.SDK_INT}; falling back to Level-1 in-place reset (reason=$reason)"
            )
            return resetInPlace(activity, reason = "${reason}_sdk_fallback", manual = true, useAccountGate = false)
        }
        if (SavedAccounts.busy || SavedAccounts.adding || UserApiKeyAuthManager.pendingOtpToken != null) {
            LinDoDiagnosticLogger.warn(
                DiagnosticCategory.NETWORK,
                "BrowserEnv",
                "Refused Level-2 deep reset during account switch or pending OTP (reason=$reason)"
            )
            return false
        }
        if (activity.isFinishing || activity.isDestroyed) return false

        return resetMutex.withLock {
            if (SavedAccounts.busy || SavedAccounts.adding || UserApiKeyAuthManager.pendingOtpToken != null) {
                return@withLock false
            }
            if (activity.isFinishing || activity.isDestroyed) return@withLock false

            // Persist latest session (`_t`, `_forum_session`, profile) synchronously before process exit.
            activity.persistSessionToDiskForReset()
            val prefs = activity.applicationContext.getSharedPreferences(ENV_PREF_NAME, Context.MODE_PRIVATE)
            val prevGen = prefs.getInt(KEY_DATA_SUFFIX_GEN, 0).coerceAtLeast(0)
            val nextGen = prevGen + 1
            val committed = prefs.edit().putInt(KEY_DATA_SUFFIX_GEN, nextGen).commit()
            if (!committed) {
                LinDoDiagnosticLogger.warn(
                    DiagnosticCategory.NETWORK,
                    "BrowserEnv",
                    "Failed to commit Level-2 data directory suffix generation (reason=$reason, prevGen=$prevGen)"
                )
                return@withLock false
            }

            LinDoDiagnosticLogger.warn(
                DiagnosticCategory.NETWORK,
                "BrowserEnv",
                "Initiating Level-2 deep WebView reset and process restart (reason=$reason, prevGen=$prevGen, nextSuffix=$SUFFIX_PREFIX$nextGen)"
            )

            withContext(Dispatchers.Main) {
                val launchIntent = activity.packageManager.getLaunchIntentForPackage(activity.packageName)
                val component = launchIntent?.component
                if (component != null) {
                    val restartIntent = Intent.makeRestartActivityTask(component)
                    activity.startActivity(restartIntent)
                }
                activity.finishAffinity()
                Runtime.getRuntime().exit(0)
            }
            true
        }
    }
}
