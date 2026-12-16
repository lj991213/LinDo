package do_.linux.lindo

import android.content.SharedPreferences
import do_.linux.lindo.ui.CommunityCustomization
import do_.linux.lindo.ui.CustomizationPreferences
import do_.linux.lindo.ui.DiscoverSection
import do_.linux.lindo.ui.NavigationItem
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals

class AndroidCommunityCustomizationPersistenceTest {

    private class InMemorySharedPreferences : SharedPreferences {
        val values = linkedMapOf<String, Any?>()

        override fun getAll(): MutableMap<String, *> = values.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? =
            if (key != null && values.containsKey(key)) values[key] as? String else defValue
        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            if (key != null && values.containsKey(key)) values[key] as? MutableSet<String> else defValues
        override fun getInt(key: String?, defValue: Int): Int = (values[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (values[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (values[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (values[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = key != null && values.containsKey(key)

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val staged = linkedMapOf<String, Any?>()
            private val removed = linkedSetOf<String>()
            private var cleared = false

            override fun putString(key: String?, value: String?) = apply { if (key != null) staged[key] = value }
            override fun putStringSet(key: String?, value: MutableSet<String>?) = apply { if (key != null) staged[key] = value }
            override fun putInt(key: String?, value: Int) = apply { if (key != null) staged[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) staged[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) staged[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) staged[key] = value }
            override fun remove(key: String?) = apply { if (key != null) removed.add(key) }
            override fun clear() = apply { cleared = true }

            private fun flush() {
                if (cleared) values.clear()
                removed.forEach { values.remove(it) }
                values.putAll(staged)
            }

            override fun commit(): Boolean {
                flush()
                return true
            }

            override fun apply() {
                flush()
            }
        }

        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
    }

    @AfterTest
    fun resetCommunityCustomization() {
        CommunityCustomization.onPersist = null
        CommunityCustomization.restore(
            showMotto = false,
            keepTopics = false,
            order = null,
            autoOpenFirstTopic = false,
            rememberReadingFloor = true,
            discoverSectionOrder = null
        )
    }

    @Test
    fun legacyPrefsWithoutDiscoverOrderRestoreDefaultHotTopicsFirst() {
        val prefs = InMemorySharedPreferences()
        prefs.values["ui_nav_order"] = "DISCOVER,HOME,PUBLISH,MESSAGES,PROFILE"

        restoreAndroidCommunityCustomization(prefs)

        assertEquals(
            listOf(
                DiscoverSection.HOT_TOPICS,
                DiscoverSection.CATEGORIES,
                DiscoverSection.TAGS,
                DiscoverSection.ECOSYSTEM
            ),
            CommunityCustomization.preferences.discoverSectionOrder
        )
        assertEquals(
            listOf(
                NavigationItem.DISCOVER,
                NavigationItem.HOME,
                NavigationItem.PUBLISH,
                NavigationItem.MESSAGES,
                NavigationItem.PROFILE
            ),
            CommunityCustomization.preferences.navOrder
        )
    }

    @Test
    fun persistAndRestoreRoundTripsDiscoverSectionOrderAndAllCustomizationFields() {
        val prefs = InMemorySharedPreferences()
        val customOrder = listOf(
            DiscoverSection.ECOSYSTEM,
            DiscoverSection.TAGS,
            DiscoverSection.HOT_TOPICS,
            DiscoverSection.CATEGORIES
        )
        val customNav = listOf(
            NavigationItem.PROFILE,
            NavigationItem.HOME,
            NavigationItem.DISCOVER,
            NavigationItem.PUBLISH,
            NavigationItem.MESSAGES
        )
        val persistedInput = CustomizationPreferences(
            showHomeMotto = true,
            keepOpenTopics = true,
            navOrder = customNav,
            autoOpenFirstTopic = true,
            rememberReadingFloor = false,
            discoverSectionOrder = customOrder,
            hideMascot = true,
            expandFloorRepliesByDefault = true,
            showExactPostTime = true,
            compactAdjacentReplyQuote = false,
            flatPostStreamLayout = true,
            quickSilentBookmark = true,
            showPostSignatures = false,
            playAnimatedSignatures = false,
            readerFontFamily = "serif",
            readerFontStep = 3,
            readerWidthMode = "narrow",
            readerPaperMode = "sepia",
            openExternalLinksInAppTab = false,
            lockPhonePortrait = true,
            pendingFeedNewTopicsOnly = true
        )

        persistAndroidCommunityCustomization(prefs, persistedInput)

        assertEquals("ECOSYSTEM,TAGS,HOT_TOPICS,CATEGORIES", prefs.getString("ui_discover_section_order", null))
        assertEquals("PROFILE,HOME,DISCOVER,PUBLISH,MESSAGES", prefs.getString("ui_nav_order", null))
        assertEquals(true, prefs.getBoolean("ui_hide_mascot", false))
        assertEquals(true, prefs.getBoolean("ui_expand_floor_replies_by_default", false))
        assertEquals(true, prefs.getBoolean("ui_show_exact_post_time", false))
        assertEquals(false, prefs.getBoolean("ui_compact_adjacent_reply_quote", true))
        assertEquals(true, prefs.getBoolean("ui_flat_post_stream_layout", false))
        assertEquals(true, prefs.getBoolean("ui_quick_silent_bookmark", false))
        assertEquals(false, prefs.getBoolean("ui_show_post_signatures", true))
        assertEquals(false, prefs.getBoolean("ui_play_animated_signatures", true))
        assertEquals("serif", prefs.getString("ui_reader_font_family", null))
        assertEquals(3, prefs.getInt("ui_reader_font_step", 0))
        assertEquals("narrow", prefs.getString("ui_reader_width_mode", null))
        assertEquals("sepia", prefs.getString("ui_reader_paper_mode", null))
        assertEquals(false, prefs.getBoolean("ui_open_external_links_in_app_tab", true))
        assertEquals(true, prefs.getBoolean("ui_lock_phone_portrait", false))
        assertEquals(true, prefs.getBoolean("ui_pending_feed_new_topics_only", false))

        // Reset in-memory state to defaults, then verify restore normalizes mobile keepOpenTopics to false
        CommunityCustomization.restore(false, false, null, false, true, null, false)
        restoreAndroidCommunityCustomization(prefs)

        assertEquals(persistedInput.copy(keepOpenTopics = false), CommunityCustomization.preferences)
    }

    @Test
    fun partialOrMalformedStoredDiscoverOrderNormalizesWithoutDroppingSections() {
        val prefs = InMemorySharedPreferences()
        prefs.values["ui_discover_section_order"] = "tags, unknown_key, TAGS"

        restoreAndroidCommunityCustomization(prefs)

        assertEquals(
            listOf(
                DiscoverSection.TAGS,
                DiscoverSection.HOT_TOPICS,
                DiscoverSection.CATEGORIES,
                DiscoverSection.ECOSYSTEM
            ),
            CommunityCustomization.preferences.discoverSectionOrder
        )
    }
}
