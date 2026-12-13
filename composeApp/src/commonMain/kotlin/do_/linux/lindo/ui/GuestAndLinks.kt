package do_.linux.lindo.ui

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

internal fun resolveFeature(raw: String): NativeFeature? = NativeFeature.entries.firstOrNull { item ->
    val official = OFFICIAL_FEATURE_BASE + item.slug + "/"
    raw == item.url || raw == item.url.dropLast(1) || raw == official || raw == official.dropLast(1)
}

internal fun NativeFeature.markdown(label: String = ""): String {
    val title = label.map { if (it in "[]\\\r\n<>") ' ' else it }.joinToString("").trim().ifBlank { "LinDo · $path" }
    return "[$title]($url)"
}

/** No callbacks or executable commands are retained across the identity boundary. */
internal data class GuestReply(val topic: Int, val floor: Int?, val post: Int?, val quote: String = "")
internal class GuestReturn {
    var waiting: GuestReply? = null
    var ready by mutableStateOf<GuestReply?>(null)
    var newTopic = false
    var privateRecipient: String? = null
    fun resumeRecipient(username: String?, switching: Boolean): String? =
        privateRecipient?.takeIf { !switching && it.isNotBlank() && !it.equals(username, ignoreCase = true) }
    var restrictedCategory: Int? = null
    fun clear() {
        waiting = null
        ready = null
        newTopic = false
        privateRecipient = null
        restrictedCategory = null
    }
}
internal val LocalGuestReturn = staticCompositionLocalOf<GuestReturn?> { null }
internal val LocalFeatureOpen = staticCompositionLocalOf<(NativeFeature) -> Unit> { {} }

/** A single complete URL inserted at the current selection. Preserve code, links and mixed pastes. */
internal fun featurePaste(previous: androidx.compose.ui.text.input.TextFieldValue, next: androidx.compose.ui.text.input.TextFieldValue): androidx.compose.ui.text.input.TextFieldValue {
    if (next.composition != null) return next
    val from = previous.selection.min
    val suffix = previous.text.length - previous.selection.max
    val until = next.text.length - suffix
    if (until - from !in 34..140) return next
    val item = resolveFeature(next.text.substring(from, until)) ?: return next
    val left = previous.text.take(from)
    val right = previous.text.takeLast(suffix)
    if (!next.text.startsWith(left) || !next.text.endsWith(right) || left.lastOrNull() in listOf('(', '[', '`') ||
        right.firstOrNull() in listOf(')', ']', '`') || left.count { it == '`' } % 2 != 0 ||
        left.substringAfterLast('\n').let { it.startsWith("    ") || it.startsWith("\t") }) return next
    val text = item.markdown(previous.text.substring(from, previous.selection.max))
    return androidx.compose.ui.text.input.TextFieldValue(left + text + right, androidx.compose.ui.text.TextRange(from + text.length))
}
