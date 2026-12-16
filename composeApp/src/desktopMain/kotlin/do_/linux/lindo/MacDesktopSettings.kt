package do_.linux.lindo

import com.sun.jna.*
import do_.linux.lindo.ui.AppAppearance
import do_.linux.lindo.ui.CommunityCustomization
import do_.linux.lindo.ui.CustomizationPreferences
import do_.linux.lindo.ui.DiscoverSection
import do_.linux.lindo.ui.FLOATING_REFRESH_DEFAULT_Y_RATIO
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.awt.*
import java.awt.image.BufferedImage
import java.util.Properties
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.imageio.ImageIO
import javax.swing.SwingUtilities

internal object MacDesktopSettings {
    private interface CF : Library {
        fun CFStringCreateWithCString(allocator: Pointer?, value: String, encoding: Int): Pointer
        fun CFPreferencesCopyAppValue(key: Pointer, app: Pointer): Pointer?
        fun CFStringGetCString(value: Pointer, buffer: ByteArray, size: Long, encoding: Int): Boolean
        fun CFRelease(value: Pointer)
    }
    private val cf by lazy { Native.load("CoreFoundation", CF::class.java) }
    private fun systemDark(): Boolean = runCatching {
        val key = cf.CFStringCreateWithCString(null, "AppleInterfaceStyle", 0x08000100)
        val app = cf.CFStringCreateWithCString(null, "NSGlobalDomain", 0x08000100)
        try {
            val value = cf.CFPreferencesCopyAppValue(key, app) ?: return@runCatching false
            try { val bytes = ByteArray(32); cf.CFStringGetCString(value, bytes, bytes.size.toLong(), 0x08000100); String(bytes).trimEnd('\u0000').equals("Dark", true) }
            finally { cf.CFRelease(value) }
        } finally { cf.CFRelease(key); cf.CFRelease(app) }
    }.getOrDefault(false)
    fun install(props: Properties, persist: (Properties.() -> Unit) -> Unit) {

        do_.linux.lindo.core.network.DesktopNetworkPolicy.enabled = true
        AppAppearance.systemDark = systemDark()
        UserApiKeyAuthManager.uiDarkTheme = AppAppearance.dark
        AppAppearance.onPersist = {
            persist { setProperty("ui_appearance", AppAppearance.appearance); setProperty("ui_icon_appearance", AppAppearance.iconAppearance) }
            updateDock()
        }
        SwingUtilities.invokeLater { updateDock() }
        var lastDark = AppAppearance.systemDark
        val observer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "lindo-system-appearance").apply { isDaemon = true } }
        observer.scheduleWithFixedDelay({
            val dark = systemDark()
            if (dark != lastDark) {
                lastDark = dark
                SwingUtilities.invokeLater { AppAppearance.systemDark = dark; updateDock() }
            }
        }, 2, 2, TimeUnit.SECONDS)
    }
    private fun updateDock() = DesktopAppIconManager.refresh()

    fun restoreCustomization(props: Properties) {
        CommunityCustomization.restore(
            showMotto = props.getProperty("ui_show_home_motto")?.toBooleanStrictOrNull() ?: false,
            keepTopics = props.getProperty("ui_keep_open_topics")?.toBooleanStrictOrNull() ?: false,
            order = props.getProperty("ui_nav_order"),
            autoOpenFirstTopic = props.getProperty("ui_auto_open_first_topic")?.toBooleanStrictOrNull() ?: false,
            rememberReadingFloor = props.getProperty("ui_remember_reading_floor")?.toBooleanStrictOrNull() ?: true,
            discoverSectionOrder = props.getProperty("ui_discover_section_order"),
            hideMascot = props.getProperty("ui_hide_mascot")?.toBooleanStrictOrNull() ?: false,
            floatingRefreshButton = props.getProperty("ui_floating_refresh_button")?.toBooleanStrictOrNull() ?: false,
            floatingRefreshOnRight = props.getProperty("ui_floating_refresh_on_right")?.toBooleanStrictOrNull() ?: true,
            floatingRefreshYRatio = props.getProperty("ui_floating_refresh_y_ratio")?.toFloatOrNull() ?: FLOATING_REFRESH_DEFAULT_Y_RATIO,
            expandFloorRepliesByDefault = props.getProperty("ui_expand_floor_replies_by_default")?.toBooleanStrictOrNull() ?: false,
            compactAdjacentReplyQuote = props.getProperty("ui_compact_adjacent_reply_quote")?.toBooleanStrictOrNull() ?: true,
            showExactPostTime = props.getProperty("ui_show_exact_post_time")?.toBooleanStrictOrNull() ?: false,
            flatPostStreamLayout = props.getProperty("ui_flat_post_stream_layout")?.toBooleanStrictOrNull() ?: false,
            quickSilentBookmark = props.getProperty("ui_quick_silent_bookmark")?.toBooleanStrictOrNull() ?: false,
            showPostSignatures = props.getProperty("ui_show_post_signatures")?.toBooleanStrictOrNull() ?: true,
            playAnimatedSignatures = props.getProperty("ui_play_animated_signatures")?.toBooleanStrictOrNull() ?: true,
            readerFontFamily = props.getProperty("ui_reader_font_family") ?: "sans",
            readerFontStep = props.getProperty("ui_reader_font_step")?.toIntOrNull() ?: 0,
            readerWidthMode = props.getProperty("ui_reader_width_mode") ?: "standard",
            readerPaperMode = props.getProperty("ui_reader_paper_mode") ?: "theme",
            openExternalLinksInAppTab = props.getProperty("ui_open_external_links_in_app_tab")?.toBooleanStrictOrNull() ?: true,
            lockPhonePortrait = props.getProperty("ui_lock_phone_portrait")?.toBooleanStrictOrNull() ?: false,
            pendingFeedNewTopicsOnly = props.getProperty("ui_pending_feed_new_topics_only")?.toBooleanStrictOrNull() ?: false
        )
    }

    fun writeCustomization(props: Properties, custom: CustomizationPreferences) {
        props.setProperty("ui_show_home_motto", custom.showHomeMotto.toString())
        props.setProperty("ui_keep_open_topics", custom.keepOpenTopics.toString())
        props.setProperty("ui_auto_open_first_topic", custom.autoOpenFirstTopic.toString())
        props.setProperty("ui_remember_reading_floor", custom.rememberReadingFloor.toString())
        props.setProperty("ui_nav_order", custom.navOrder.joinToString(",") { it.name })
        props.setProperty("ui_discover_section_order", DiscoverSection.serialize(custom.discoverSectionOrder))
        props.setProperty("ui_hide_mascot", custom.hideMascot.toString())
        props.setProperty("ui_expand_floor_replies_by_default", custom.expandFloorRepliesByDefault.toString())
        props.setProperty("ui_show_exact_post_time", custom.showExactPostTime.toString())
        props.setProperty("ui_compact_adjacent_reply_quote", custom.compactAdjacentReplyQuote.toString())
        props.setProperty("ui_floating_refresh_button", custom.floatingRefreshButton.toString())
        props.setProperty("ui_floating_refresh_on_right", custom.floatingRefreshOnRight.toString())
        props.setProperty("ui_floating_refresh_y_ratio", custom.floatingRefreshYRatio.toString())
        props.setProperty("ui_flat_post_stream_layout", custom.flatPostStreamLayout.toString())
        props.setProperty("ui_quick_silent_bookmark", custom.quickSilentBookmark.toString())
        props.setProperty("ui_show_post_signatures", custom.showPostSignatures.toString())
        props.setProperty("ui_play_animated_signatures", custom.playAnimatedSignatures.toString())
        props.setProperty("ui_reader_font_family", custom.readerFontFamily)
        props.setProperty("ui_reader_font_step", custom.readerFontStep.toString())
        props.setProperty("ui_reader_width_mode", custom.readerWidthMode)
        props.setProperty("ui_reader_paper_mode", custom.readerPaperMode)
        props.setProperty("ui_open_external_links_in_app_tab", custom.openExternalLinksInAppTab.toString())
        props.setProperty("ui_lock_phone_portrait", custom.lockPhonePortrait.toString())
        props.setProperty("ui_pending_feed_new_topics_only", custom.pendingFeedNewTopicsOnly.toString())
    }
}
