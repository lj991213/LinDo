package do_.linux.lindo.core.links

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.flow.MutableStateFlow
import java.net.URI
import java.net.URLDecoder

/**
 * Pure policy for Android incoming deep links (`LD-027`).
 *
 * Accepts ONLY:
 * - `lindo://go/...` in-app feature or content routes;
 * - `https://linux.do` and `https://www.linux.do` matching content paths
 *   `/t/`, `/p/`, `/c/`, `/tag/`, `/tags/`, `/u/`, `/badges`.
 *
 * Strictly rejects:
 * - OAuth / session / challenge paths (`/user-api-key`, `/login`, `/session`, `/challenge`, `/auth`);
 * - `?web=1` or `#lindo-verify` explicit browser/verification escapes;
 * - non-HTTPS URLs, userinfo tricks, custom ports, path traversal, or any third-party / subdomain host.
 */
object AndroidDeepLinkPolicy {
    private val allowedHosts = setOf("linux.do", "www.linux.do")
    private val blockedPrefixes = listOf(
        "/user-api-key",
        "/login",
        "/session",
        "/challenge",
        "/auth"
    )
    private val safeSlugRegex = Regex("^[a-zA-Z0-9_-]{1,48}$")

    fun extractInAppRouteUrl(rawUri: String?): String? {
        val trimmed = rawUri?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.length > 2048) return null
        if (trimmed.any { it.code < 32 || it.isWhitespace() }) return null

        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (uri.userInfo != null) return null

        if (hasWebOneQueryParam(uri.rawQuery) || uri.rawFragment?.equals("lindo-verify", ignoreCase = true) == true) {
            return null
        }

        if (scheme == "lindo") {
            val host = uri.host?.lowercase() ?: return null
            if (host != "go") return null
            if (uri.port != -1) return null
            val rawPath = uri.rawPath.orEmpty()
            if (isAllowedHttpsContentPath(rawPath, uri.path.orEmpty())) {
                return buildNormalizedHttpsUrl(rawPath, uri.rawQuery, uri.rawFragment)
            }
            val featureCandidate = "lindo://go/${rawPath.trim('/')}"
            resolveFeature(featureCandidate)?.let { return it.url }
            val slug = rawPath.trim('/')
            if (slug.isNotEmpty() && safeSlugRegex.matches(slug)) {
                return "lindo://go/$slug"
            }
            return null
        }

        if (scheme != "https") return null
        val host = uri.host?.lowercase() ?: return null
        if (host !in allowedHosts) return null
        if (uri.port != -1 && uri.port != 443) return null

        val rawPath = uri.rawPath.orEmpty()
        val decodedPath = runCatching { URLDecoder.decode(rawPath, "UTF-8") }.getOrDefault(uri.path.orEmpty())
        if (!isAllowedHttpsContentPath(rawPath, decodedPath)) return null

        return buildNormalizedHttpsUrl(rawPath, uri.rawQuery, uri.rawFragment)
    }

    private fun hasWebOneQueryParam(rawQuery: String?): Boolean {
        if (rawQuery.isNullOrBlank()) return false
        return rawQuery.split('&').any { pair ->
            val clean = pair.trim()
            clean.equals("web=1", ignoreCase = true) ||
                clean.substringBefore('=').equals("web", ignoreCase = true) &&
                clean.substringAfter('=', "").equals("1", ignoreCase = true)
        }
    }

    private fun isAllowedHttpsContentPath(rawPath: String, decodedPath: String): Boolean {
        if (rawPath.isEmpty() || !rawPath.startsWith('/')) return false
        if (rawPath.startsWith("//") || "//" in rawPath) return false
        val segments = decodedPath.split('/')
        if (segments.any { it == ".." || it == "." }) return false

        val lowerDecoded = decodedPath.lowercase()
        val lowerRaw = rawPath.lowercase()
        for (blocked in blockedPrefixes) {
            if (matchesPathSegmentPrefix(lowerDecoded, blocked) || matchesPathSegmentPrefix(lowerRaw, blocked)) {
                return false
            }
        }

        return when {
            hasNonEmptyTail(rawPath, "/t/") && hasNonEmptyTail(decodedPath, "/t/") -> true
            hasNonEmptyTail(rawPath, "/p/") && hasNonEmptyTail(decodedPath, "/p/") -> true
            hasNonEmptyTail(rawPath, "/c/") && hasNonEmptyTail(decodedPath, "/c/") -> true
            hasNonEmptyTail(rawPath, "/tag/") && hasNonEmptyTail(decodedPath, "/tag/") -> true
            hasNonEmptyTail(rawPath, "/tags/") && hasNonEmptyTail(decodedPath, "/tags/") -> true
            hasNonEmptyTail(rawPath, "/u/") && hasNonEmptyTail(decodedPath, "/u/") -> true
            matchesPathSegmentPrefix(lowerRaw, "/badges") && matchesPathSegmentPrefix(lowerDecoded, "/badges") -> true
            else -> false
        }
    }

    private fun hasNonEmptyTail(path: String, prefix: String): Boolean {
        if (!path.startsWith(prefix, ignoreCase = true)) return false
        return path.substring(prefix.length).trim('/').isNotEmpty()
    }

    private fun matchesPathSegmentPrefix(lowerPath: String, prefix: String): Boolean {
        if (!lowerPath.startsWith(prefix)) return false
        if (lowerPath.length == prefix.length) return true
        return lowerPath[prefix.length] == '/'
    }

    private fun buildNormalizedHttpsUrl(rawPath: String, rawQuery: String?, rawFragment: String?): String {
        return buildString {
            append("https://linux.do")
            append(rawPath)
            if (!rawQuery.isNullOrBlank()) {
                append('?')
                append(rawQuery)
            }
            if (!rawFragment.isNullOrBlank()) {
                append('#')
                append(rawFragment)
            }
        }
    }
}

/**
 * Cross-platform state holder for incoming OS deep links (`MainActivity.onCreate` / `onNewIntent`).
 */
object PlatformDeepLinkBridge {
    val pendingIncomingDeepLinkUrl = MutableStateFlow<String?>(null)

    fun publish(rawUri: String?): Boolean {
        val route = AndroidDeepLinkPolicy.extractInAppRouteUrl(rawUri) ?: return false
        pendingIncomingDeepLinkUrl.value = route
        return true
    }

    fun consume(expected: String? = null): String? {
        val current = pendingIncomingDeepLinkUrl.value ?: return null
        if (expected != null && current != expected) return null
        pendingIncomingDeepLinkUrl.compareAndSet(current, null)
        return current
    }
}

/**
 * Android 12+ (`SDK_INT >= 31`) "Open by default" domain verification status & launcher bridge (`LD-027`).
 */
object PlatformAndroidSystemSettings {
    var supportsAppLinkDefaultSetting by mutableStateOf(false)
    var isLinuxDoDefaultOpenEnabled by mutableStateOf(false)
    var openAppLinkDefaultSettings: (() -> Unit)? = null
}
