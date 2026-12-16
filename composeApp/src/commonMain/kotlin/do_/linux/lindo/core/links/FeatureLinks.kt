package do_.linux.lindo.core.links

// Old shares are input only. Keep a fingerprint of the retired host, never ship its name.
// FNV-1a is used for recognition only, never to grant permissions or allow network access.
private fun legacyHost(host: String): Boolean = host.length == 24 &&
    host.fold(0xcbf29ce484222325uL) { h, c -> (h xor c.code.toULong()) * 1099511628211uL } == 0x1ce1003d48c6cef1uL

private val legacyUrl = Regex("""https://([a-z0-9.-]{24}):18443/dl/assets/lindo-go/([a-z]+)/?""")
private val legacyName = Regex("""\b[a-zA-Z0-9.-]{24}\b""")
internal fun redactLegacyHost(value: String): String =
    if (value.length < 24 || !value.contains(".org", ignoreCase = true)) value else legacyName.replace(value) {
        if (legacyHost(it.value.lowercase())) "<REDACTED_HOST>" else it.value
    }

private val topicFragment = Regex("""(?:https://linux\.do)?/t/(?:[^/?#\s]+/)?[0-9]+(?:/[0-9]+)?/?(#lindo-go-[a-z]+)""")
private const val OLD_GUIDE = "https://lucaslus.github.io/LinDo/go/"

// Compare raw input. Never follow redirects, parse arbitrary schemes, or treat a query as an action.
internal fun resolveFeature(raw: String): NativeFeature? {
    if (raw.length !in 12..180) return null
    val key = when {
        raw.startsWith("lindo://go/") || raw.startsWith("#lindo-go-") -> raw
        raw.startsWith(OLD_GUIDE) -> "lindo://go/" + raw.removePrefix(OLD_GUIDE).removeSuffix("/")
        "#lindo-go-" in raw -> topicFragment.matchEntire(raw)?.groupValues?.get(1) ?: return null
        "/dl/assets/lindo-go/" in raw -> {
            val match = legacyUrl.matchEntire(raw) ?: return null
            if (!legacyHost(match.groupValues[1])) return null
            "lindo://go/" + match.groupValues[2]
        }
        else -> return null
    }
    return NativeFeature.entries.firstOrNull { key == it.url || key == it.anchor }
}

// Other clients may post the bare clipboard URI as text, without a Discourse anchor.
internal const val BARE_FEATURE = """(?<![A-Za-z0-9:/._?&=%-])lindo://go/[a-z]+(?=$|[\s。，！？、；：）】」,;!)\]]|\.(?=\s|$))"""
internal val bareFeaturePattern = Regex(BARE_FEATURE)
