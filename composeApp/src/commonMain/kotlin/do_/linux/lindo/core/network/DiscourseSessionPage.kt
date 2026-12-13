package do_.linux.lindo.core.network

import do_.linux.lindo.core.site.LinuxDoEmojiCatalog
import kotlinx.serialization.json.*
import org.jsoup.Jsoup

/** Independent same-origin evidence before treating two failed session probes as a logout. */
internal sealed interface DiscourseSessionPage {
    data class Authenticated(val user: JsonObject) : DiscourseSessionPage
    data object Guest : DiscourseSessionPage
    data object Unknown : DiscourseSessionPage
}

private fun parsePreloadedJsonObject(raw: JsonElement?): JsonObject? = when (raw) {
    is JsonObject -> raw
    is JsonPrimitive -> if (raw.isString) runCatching { Json.parseToJsonElement(raw.content) as? JsonObject }.getOrNull() else null
    else -> null
}

internal fun syncEnabledReactionsFromPreloadedData(data: JsonObject) {
    val siteSettings = parsePreloadedJsonObject(data["siteSettings"]) ?: return
    val enabled = siteSettings["discourse_reactions_enabled_reactions"]?.jsonPrimitive?.contentOrNull
    val likeReaction = siteSettings["discourse_reactions_reaction_for_like"]?.jsonPrimitive?.contentOrNull
    if (!enabled.isNullOrBlank()) {
        LinuxDoEmojiCatalog.updateEnabledReactions(enabled, likeReaction)
    }
}

internal fun readDiscourseSessionPage(status: Int, body: String): DiscourseSessionPage {
    if (status != 200 || looksLikeCloudflareChallenge(body)) return DiscourseSessionPage.Unknown
    return runCatching {
        val doc = Jsoup.parse(body)
        val preload = doc.getElementById("data-preloaded") ?: return DiscourseSessionPage.Unknown
        val source = preload.data().ifBlank { preload.attr("data-preloaded") }
        val data = Json.parseToJsonElement(source).jsonObject
        syncEnabledReactionsFromPreloadedData(data)
        val raw = data["currentUser"]
        val user = parsePreloadedJsonObject(raw)
        val name = user?.get("username")?.jsonPrimitive?.contentOrNull
        if (user != null && (user["id"]?.jsonPrimitive?.intOrNull ?: 0) > 0 &&
            !name.isNullOrBlank() && name != "linuxdo_user") {
            DiscourseSessionPage.Authenticated(user)
        } else if ((raw == null || raw is JsonNull || (raw is JsonPrimitive && raw.content == "null")) &&
            // A settings fragment, challenge shell or contradictory signed-in page
            // cannot independently confirm that the browser session expired.
            data.isNotEmpty() && doc.selectFirst("html.logged-in, #current-user, #toggle-current-user, .d-header .header-dropdown-toggle.current-user") == null &&
            (doc.selectFirst("html.anon") != null ||
                (parsePreloadedJsonObject(data["site"]) != null &&
                    doc.selectFirst("meta[name=csrf-token][content], meta[name=discourse_current_homepage][content]") != null))) {
            DiscourseSessionPage.Guest
        } else DiscourseSessionPage.Unknown
    }.getOrDefault(DiscourseSessionPage.Unknown)
}
