package do_.linux.lindo.core.network

/**
 * Pure coalescing policy for Android persistent `apiWebView` transport recycles.
 * Prevents the 3x cascade observed during VPN switch + long-sleep resume where:
 *  1) `routeChangedListener` rebuilds `apiWebView` (`gen=1 -> 2`)
 *  2) `onResume(pausedMs >= 300s)` arrives ~270ms later and blindly arms a 2nd rebuild (`gen=2 -> 3`)
 *  3) `trailingNetworkRestoreJob` fires ~2.1s later with `force = true` and tears down an already-fresh
 *     `apiWebView` (`gen=3 -> 4`) even though the ECH proxy port & network signature did not change.
 */
internal object ApiWebViewRecyclePolicy {
    const val LONG_PAUSE_RECYCLE_THRESHOLD_MS: Long = 300_000L
    const val SAME_ROUTE_RECYCLE_COALESCE_WINDOW_MS: Long = 5_000L

    fun buildRouteSignature(
        echActive: Boolean,
        echListenPort: Int,
        echBridgePort: Int,
        networkSignature: String
    ): String = "ech=$echActive:port=$echListenPort:bridge=$echBridgePort:net=${networkSignature.trim()}"

    fun shouldArmLongResumeRecycle(
        pausedAtMs: Long,
        pausedMs: Long,
        lastRebuildAtMs: Long,
        nowMs: Long
    ): Boolean {
        if (pausedMs < LONG_PAUSE_RECYCLE_THRESHOLD_MS) return false
        if (lastRebuildAtMs > 0L) {
            if (pausedAtMs > 0L && lastRebuildAtMs >= pausedAtMs) return false
            if (nowMs - lastRebuildAtMs < SAME_ROUTE_RECYCLE_COALESCE_WINDOW_MS) return false
        }
        return true
    }

    fun shouldSkipRedundantNetworkRecycle(
        reason: String,
        hasReadyHealthyWebView: Boolean,
        currentRouteSignature: String,
        lastBuiltRouteSignature: String,
        lastRebuildAtMs: Long,
        nowMs: Long
    ): Boolean {
        if (reason != "network_changed_recycle" && reason != "long_resume_recycle") return false
        if (!hasReadyHealthyWebView) return false
        if (currentRouteSignature.isBlank() || currentRouteSignature != lastBuiltRouteSignature) return false
        return lastRebuildAtMs > 0L && (nowMs - lastRebuildAtMs) < SAME_ROUTE_RECYCLE_COALESCE_WINDOW_MS
    }
}
