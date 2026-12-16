package do_.linux.lindo.core.network

import java.security.MessageDigest
import java.security.SecureRandom
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** The platform serializes access and writes the blob atomically to device-only storage. */
internal class NetworkHistory(raw: String?, now: Long, private val appBuild: Int, private val persist: (String) -> Unit) {
    companion object {
        // A Wi-Fi AP identifier is used only when already available to LinDo. Android
        // may redact it. A network handle alone can be reused after a device reboot.
        fun identity(
            wifi: String?, boot: Int?, handle: Long, iface: String?, gateways: List<String>,
            dns: List<String>, privateDns: Boolean, privateServer: String?
        ): String? {
            if (dns.isEmpty() || iface.isNullOrBlank()) return null
            val anchor = when {
                !wifi.isNullOrBlank() -> "wifi:$wifi"
                boot != null && boot >= 0 && handle != 0L -> "connection:$boot:$handle"
                else -> return null
            }
            return "$anchor|$iface|${gateways.sorted()}|$dns|$privateDns|$privateServer"
        }
    }

    @Serializable private data class Record(val key: String, val fake: Boolean, val observed: Long, val echSuccess: Boolean? = null) {
        fun fresh(at: Long) = observed > 0 && at >= observed && at - observed < 86_400_000L
    }
    // Required: legacy files and hints from a different build cannot steer startup.
    @Serializable private data class Store(val appBuild: Int, val salt: String, val entries: List<Record>)

    private fun ByteArray.hex() = joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
    private fun emptyStore() = Store(appBuild, ByteArray(32).also { SecureRandom().nextBytes(it) }.hex(), emptyList())
    private val hashPattern = Regex("[0-9a-f]{64}")
    private var store = raw?.takeIf { it.length < 16_384 }?.let {
        runCatching { Json.decodeFromString<Store>(it) }.getOrNull()
    }?.takeIf { it.appBuild == appBuild && hashPattern.matches(it.salt) && it.entries.size <= 16 }?.let { state ->
        state.copy(entries = state.entries.filter { hashPattern.matches(it.key) && it.fresh(now) })
    } ?: emptyStore()

    fun key(identity: String): String = MessageDigest.getInstance("SHA-256")
        .digest((store.salt + identity).toByteArray(Charsets.UTF_8)).hex()

    fun hint(key: String, at: Long) = store.entries.any { it.key == key && it.fake && it.fresh(at) }
    fun lastSuccess(key: String) = store.entries.firstOrNull { it.key == key }?.echSuccess

    fun record(key: String, fake: Boolean, at: Long) {
        val previous = store.entries.firstOrNull { it.key == key && it.fake == fake && it.fresh(at) }
        if (previous != null && at - previous.observed < 60_000L) return
        val rest = store.entries.filter { it.key != key && it.fresh(at) }.take(15)
        save(store.copy(entries = listOf(Record(key, fake, at, previous?.echSuccess)) + rest))
    }

    fun success(key: String, ech: Boolean, at: Long) {
        val entry = store.entries.firstOrNull { it.key == key && it.fresh(at) } ?: return
        if (entry.echSuccess == ech) return
        // HTTP success must not prolong an old DNS observation.
        save(store.copy(entries = store.entries.map { if (it == entry) it.copy(echSuccess = ech) else it }))
    }

    private fun save(next: Store) {
        store = next
        runCatching { persist(Json.encodeToString(next)) }
    }

    fun clear() {
        store = emptyStore()
        persist("")
    }
}

internal object ForumProxy {
    fun applies(host: String, http: Boolean, socks: Boolean, pac: Boolean, bypass: String): Boolean {
        if (!http && !socks && !pac) return false
        val target = host.lowercase().trimEnd('.')
        return bypass.split('|', ',').none { raw ->
            val pattern = raw.trim().lowercase()
            when {
                pattern.isBlank() -> false
                pattern == "*" -> true
                pattern.startsWith("*.") -> target.endsWith(pattern.drop(1)) || target == pattern.drop(2)
                pattern.startsWith("*") -> target.endsWith(pattern.drop(1))
                pattern.endsWith("*") -> target.startsWith(pattern.dropLast(1))
                else -> target == pattern
            }
        }
    }

    fun configured(host: String, platformHttp: Boolean = false, pac: Boolean = false, exclusions: String = ""): Boolean =
        applies(host,
            platformHttp || !System.getProperty("https.proxyHost").isNullOrBlank() || !System.getProperty("http.proxyHost").isNullOrBlank(),
            !System.getProperty("socksProxyHost").isNullOrBlank(), pac,
            listOfNotNull(exclusions, System.getProperty("http.nonProxyHosts"), System.getProperty("https.nonProxyHosts")).joinToString("|"))
}
