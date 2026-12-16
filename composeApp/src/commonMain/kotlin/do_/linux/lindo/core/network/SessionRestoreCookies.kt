package do_.linux.lindo.core.network

import kotlinx.coroutines.Job

/** Only these cookies have a disk restore path. Keep live browser cookies in their original profile. */
internal fun accountCookieSnapshot(raw: String): String = raw.split(';')
    .map { it.trim() }
    .filter { (it.startsWith("_t=") || it.startsWith("_forum_session=")) && it.substringAfter('=').isNotBlank() }
    .joinToString("; ")

/** One attempt per process, shared by Activity recreation, the bridge and the login window. */
internal class StartupClearance {
    @Volatile private var cleanup: Job? = null

    // An APK update alone says nothing about a live browser ticket. A missing marker is
    // expected on first migration from 1.1.64. Only a known WebView UA change invalidates it.
    fun userAgentChanged(previous: String?, current: String): Boolean {
        val oldUa = previous?.substringAfter('|', "")?.trim()
        val newUa = current.substringAfter('|', "").trim()
        return !oldUa.isNullOrEmpty() && newUa.isNotEmpty() && oldUa != newUa
    }

    @Synchronized
    fun prepare(
        raw: String,
        previous: String?,
        current: String,
        readInfos: () -> List<String> = { emptyList() },
        start: () -> Job
    ): String {
        if (cleanup == null && userAgentChanged(previous, current)) {
            val stale = AndroidVerificationEnginePolicy.clearanceValues(raw, readInfos())
            stale.forEach { CfClearanceAuthority.noteChallenged(it) }
            CookieSentinel.purgeCfCookiesOnly()
            CfClearanceAuthority.clearIncumbent()
            cleanup = start()
            return ManualForceRefreshPolicy.stripRejectedStaleClearance(raw, stale)
        }
        val rejected = AndroidVerificationEnginePolicy.clearanceValues(raw, emptyList())
            .filterTo(mutableSetOf()) { cleanup?.isActive == true || CfClearanceAuthority.isChallenged(it) }
        return ManualForceRefreshPolicy.stripRejectedStaleClearance(raw, rejected)
    }

    suspend fun await() { cleanup?.join() }
}

/** Browser cookies win. Only missing account cookies may be restored from encrypted storage. */
internal fun sessionCookiesForRestore(browserCookies: String, savedCookies: String): String {
    fun pairs(raw: String) = raw.split(';').mapNotNull {
        val pair = it.trim(); val split = pair.indexOf('=')
        if (split <= 0) null else pair.substring(0, split) to pair.substring(split + 1)
    }.toMap()
    val live = pairs(browserCookies).toMutableMap()
    if (live["_t"].isNullOrBlank() || live["_t"] == "demo_session_token") {
        val saved = pairs(savedCookies)
        val token = saved["_t"]?.takeIf { it.isNotBlank() && it != "demo_session_token" }
        if (token != null) {
            live["_t"] = token
            if (live["_forum_session"].isNullOrBlank()) {
                saved["_forum_session"]?.takeIf { it.isNotBlank() }?.let { live["_forum_session"] = it }
            }
        }
    }
    return live.entries.joinToString("; ") { "${it.key}=${it.value}" }
}
