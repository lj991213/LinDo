package do_.linux.lindo.ui

import do_.linux.lindo.core.links.NativeFeature
import do_.linux.lindo.core.links.resolveFeature
import do_.linux.lindo.core.links.redactLegacyHost
import androidx.compose.runtime.*

internal enum class GuestChoice { WELCOME, BROWSE, EXPIRED }
internal fun guestBoot(choice: GuestChoice, authorized: Boolean, recovering: Boolean) =
    !authorized && !recovering && choice != GuestChoice.WELCOME

/** Device preference only. Never infer guest consent from a failed request. */
internal object GuestStartup {
    var choice by mutableStateOf(GuestChoice.WELCOME)
    var deferred by mutableStateOf(false)
    var persist: ((GuestChoice) -> Unit)? = null
    fun select(value: GuestChoice) {
        if (choice == value) return
        choice = value
        persist?.invoke(value)
    }
}

internal fun NativeFeature.markdown(label: String = ""): String {
    val safeLabel = label.takeIf { redactLegacyHost(it) == it }.orEmpty()
    val title = safeLabel.map { if (it in "[]\\\r\n<>") ' ' else it }.joinToString("").trim().ifBlank { "LinDo · $path" }
    return "[$title]($anchor)"
}

/** No callbacks or executable commands are retained across the identity boundary. */
internal data class GuestReply(val topic: Int, val floor: Int?, val post: Int?, val quote: String = "")
internal class GuestReturn {
    var waiting: GuestReply? = null
    var ready by mutableStateOf<GuestReply?>(null)
    var newTopic = false
    var privateRecipient: String? = null
    var directChatRecipient: String? = null
    fun resumeRecipient(username: String?, switching: Boolean): String? =
        privateRecipient?.takeIf { !switching && it.isNotBlank() && !it.equals(username, ignoreCase = true) }
    fun resumeDirectChatRecipient(username: String?, switching: Boolean): String? =
        directChatRecipient?.takeIf { !switching && it.isNotBlank() && !it.equals(username, ignoreCase = true) }
    var restrictedCategory: Int? = null
    fun clear() {
        waiting = null
        ready = null
        newTopic = false
        privateRecipient = null
        directChatRecipient = null
        restrictedCategory = null
    }
}
internal val LocalGuestReturn = staticCompositionLocalOf<GuestReturn?> { null }
internal val LocalFeatureOpen = staticCompositionLocalOf<(NativeFeature) -> Unit> { {} }

private val oldMarkdown = Regex("""\[([^\]\r\n]+)\]\((https://[^\s()]+)\)""")

/** Convert a single shared link, including old Markdown. Leave code and mixed pastes alone. */
internal fun featurePaste(previous: androidx.compose.ui.text.input.TextFieldValue, next: androidx.compose.ui.text.input.TextFieldValue): androidx.compose.ui.text.input.TextFieldValue {
    if (next.composition != null) return next
    val from = previous.selection.min
    val suffix = previous.text.length - previous.selection.max
    val until = next.text.length - suffix
    if (until - from !in 12..512) return next
    val raw = next.text.substring(from, until)
    val old = oldMarkdown.matchEntire(raw)
    val item = resolveFeature(old?.groupValues?.get(2) ?: raw) ?: return next
    val left = previous.text.take(from)
    val right = previous.text.takeLast(suffix)
    if (!next.text.startsWith(left) || !next.text.endsWith(right) || left.lastOrNull() in listOf('(', '[', '`') ||
        right.firstOrNull() in listOf(')', ']', '`') || left.count { it == '`' } % 2 != 0 ||
        left.substringAfterLast('\n').let { it.startsWith("    ") || it.startsWith("\t") }) return next
    val text = item.markdown(old?.groupValues?.get(1) ?: previous.text.substring(from, previous.selection.max))
    return androidx.compose.ui.text.input.TextFieldValue(left + text + right, androidx.compose.ui.text.TextRange(from + text.length))
}
