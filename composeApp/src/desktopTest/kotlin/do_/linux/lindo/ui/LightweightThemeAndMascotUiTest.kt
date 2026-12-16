package do_.linux.lindo.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.runDesktopComposeUiTest
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class LightweightThemeAndMascotUiTest {

    @AfterTest
    fun tearDown() {
        CommunityCustomization.onPersist = null
        CommunityCustomization.restore(false, false, null, false, true, null, false)
        UserApiKeyAuthManager.onPersistThemeStyle = null
        UserApiKeyAuthManager.uiThemeStyle = "STANDARD"
    }

    @Test
    fun mascotAndReaderEmptyStateSwitchToStandardFallbacksWhenHideMascotOrLightweightEnabled() =
        runDesktopComposeUiTest(width = 720, height = 540) {
            // 1. Hide mascot enabled under standard theme -> standard fallbacks render
            setContent {
                val stdPalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(
                    LocalPalette provides stdPalette,
                    LocalLinDoHideMascot provides true,
                    LocalLinDoAnimations provides false
                ) {
                    LinDoMascot(state = LinDoMascotState.Loading)
                }
            }
            onNodeWithTag("standard_mascot_fallback_loading").assertIsDisplayed()
        }

    @Test
    fun readerEmptyStateSwitchesToStandardMinimalFallbackInLightweightAndHideMascotModes() =
        runDesktopComposeUiTest(width = 720, height = 540) {
            setContent {
                val litePalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.LIGHTWEIGHT)
                CompositionLocalProvider(
                    LocalPalette provides litePalette,
                    LocalLinDoHideMascot provides true
                ) {
                    ReaderEmptyState()
                }
            }
            onNodeWithTag("standard_reader_empty").assertIsDisplayed()
            onNodeWithText("选一篇帖子，开始阅读").assertIsDisplayed()
        }

    @Test
    fun customizationToggleAndLightweightLinkageWorkEndToEnd() =
        runDesktopComposeUiTest(width = 520, height = 760) {
            val savedPrefs = mutableListOf<CustomizationPreferences>()
            CommunityCustomization.onPersist = { savedPrefs.add(it) }

            setContent {
                val stdPalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(LocalPalette provides stdPalette) {
                    CustomizationSetting()
                }
            }

            onNodeWithText("佬友定制").performClick()
            waitForIdle()
            onNodeWithText("隐藏零度娘元素").assertIsDisplayed()
            assertFalse(CommunityCustomization.preferences.hideMascot)

            onNodeWithText("隐藏零度娘元素").performClick()
            waitForIdle()
            assertTrue(CommunityCustomization.preferences.hideMascot)
            assertTrue(savedPrefs.last().hideMascot)
        }

    @Test
    fun lightweightPaletteLinksHideMascotHintInCustomizationSetting() =
        runDesktopComposeUiTest(width = 520, height = 760) {
            setContent {
                val litePalette = buildLinDoPalette(isDark = true, visualStyle = LinDoVisualStyle.LIGHTWEIGHT)
                CompositionLocalProvider(
                    LocalPalette provides litePalette,
                    LocalLinDoHideMascot provides true
                ) {
                    CustomizationSetting()
                }
            }

            onNodeWithText("佬友定制").performClick()
            waitForIdle()
            onNodeWithText("隐藏零度娘元素").assertIsDisplayed()
            onNodeWithText("轻量主题已自动联动").assertIsDisplayed()
            // Clicking locked toggle under lightweight does not mutate user's independent standard preference
            onNodeWithText("隐藏零度娘元素").performClick()
            waitForIdle()
            assertFalse(CommunityCustomization.preferences.hideMascot)
        }

    @Test
    fun standardThemeDefaultLeavesStandardEmptyStateTagAbsent() =
        runDesktopComposeUiTest(width = 720, height = 540) {
            setContent {
                val stdPalette = buildLinDoPalette(isDark = true, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(
                    LocalPalette provides stdPalette,
                    LocalLinDoHideMascot provides false
                ) {
                    ReaderEmptyState()
                }
            }
            onAllNodesWithTag("standard_reader_empty").assertCountEquals(0)
            assertEquals("STANDARD", UserApiKeyAuthManager.uiThemeStyle)
        }

    @Test
    fun lightweightModeForcesZeroMotionAndHidesMascotInProfileSettings() =
        runDesktopComposeUiTest(width = 520, height = 1400) {
            setContent {
                val litePalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.LIGHTWEIGHT)
                CompositionLocalProvider(
                    LocalPalette provides litePalette,
                    LocalLinDoHideMascot provides true,
                    LocalLinDoAnimations provides false
                ) {
                    CommunityProfileScreen(
                        isDarkTheme = false,
                        themeStyle = LinDoVisualStyle.LIGHTWEIGHT,
                        fontScale = 1f,
                        enableAnimations = true,
                        isAuthorized = false,
                        currentUser = null,
                        fullProfile = null,
                        onAutoRefreshProfile = {},
                        onToggleDark = {},
                        onChangeFontScale = {},
                        onToggleAnimations = {},
                        onOpenNotifications = {},
                        onOpenActivities = {},
                        onOpenBookmarks = {},
                        onOpenPrivateMessages = {},
                        onInspectBadge = {},
                        onOpenAuthSheet = {},
                        onOpenWebUrl = {},
                        onRequestLogin = {},
                        onLogout = {}
                    )
                }
            }
            onNodeWithText("轻量主题已自动关闭").assertIsDisplayed()
            onNodeWithText(BrandThemeOption.WARM_ORANGE.label).assertIsDisplayed()
        }

    @Test
    fun earlierRepliesControlUsesMascotInStandardThemeAndMinimalFallbackInLightweightTheme() =
        runDesktopComposeUiTest(width = 520, height = 300) {
            setContent {
                val litePalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.LIGHTWEIGHT)
                CompositionLocalProvider(
                    LocalPalette provides litePalette,
                    LocalLinDoHideMascot provides true,
                    LocalLinDoAnimations provides false
                ) {
                    EarlierRepliesLoading()
                }
            }
            mainClock.advanceTimeBy(180L)
            onNodeWithTag("earlier_replies_control").assertIsDisplayed()
            onNodeWithTag("standard_mascot_fallback_loading", useUnmergedTree = true).assertIsDisplayed()
            onNodeWithText("加载中", useUnmergedTree = true).assertIsDisplayed()
        }

    @Test
    fun earlierRepliesControlUsesLingduMascotInStandardTheme() =
        runDesktopComposeUiTest(width = 520, height = 300) {
            setContent {
                val stdPalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(
                    LocalPalette provides stdPalette,
                    LocalLinDoHideMascot provides false,
                    LocalLinDoAnimations provides false
                ) {
                    EarlierRepliesLoading()
                }
            }
            mainClock.advanceTimeBy(180L)
            onNodeWithTag("earlier_replies_control").assertIsDisplayed()
            onAllNodesWithTag("standard_mascot_fallback_loading", useUnmergedTree = true).assertCountEquals(0)
            onNodeWithText("加载中", useUnmergedTree = true).assertIsDisplayed()
        }

    @Test
    fun expandFloorRepliesByDefaultToggleDefaultsOffAndPersistsInCustomizationSetting() =
        runDesktopComposeUiTest(width = 520, height = 900) {
            val savedPrefs = mutableListOf<CustomizationPreferences>()
            CommunityCustomization.onPersist = { savedPrefs.add(it) }

            setContent {
                val stdPalette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(LocalPalette provides stdPalette) {
                    CustomizationSetting()
                }
            }

            onNodeWithText("佬友定制").performClick()
            waitForIdle()
            onNodeWithText("默认展开楼层关联回复").assertIsDisplayed()
            assertFalse(CommunityCustomization.preferences.expandFloorRepliesByDefault)

            onNodeWithText("默认展开楼层关联回复").performClick()
            waitForIdle()
            assertTrue(CommunityCustomization.preferences.expandFloorRepliesByDefault)
            assertTrue(savedPrefs.last().expandFloorRepliesByDefault)

            onNodeWithText("精简紧邻上一楼引用").assertIsDisplayed()
            assertTrue(CommunityCustomization.preferences.compactAdjacentReplyQuote)
            onNodeWithText("精简紧邻上一楼引用").performClick()
            waitForIdle()
            assertFalse(CommunityCustomization.preferences.compactAdjacentReplyQuote)
            assertFalse(savedPrefs.last().compactAdjacentReplyQuote)
        }
}
