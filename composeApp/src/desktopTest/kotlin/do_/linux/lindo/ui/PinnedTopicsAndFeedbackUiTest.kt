package do_.linux.lindo.ui

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onChild
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.runDesktopComposeUiTest
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.connect.UserPresenceService
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.QrLoginManager
import do_.linux.lindo.core.network.SavedAccounts
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.site.AuthorFeedbackSpec
import do_.linux.lindo.core.site.PinnedTopicEntry
import do_.linux.lindo.core.site.PinnedTopicsStore
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import javax.swing.SwingUtilities
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class PinnedTopicsAndFeedbackUiTest {

    @BeforeTest
    fun setUp() {
        resetGlobals()
    }

    @AfterTest
    fun tearDown() {
        resetGlobals()
    }

    private fun resetGlobals() {
        isAndroidRuntimeOverrideForTest = null
        PinnedTopicsStore.resetForTest()
        SavedAccounts.resetForTest()
        QrLoginManager.resetForTest()
        PlatformWebLoginHost.webLoginRenderer = null
        PlatformSessionRecovery.loginSession = null
        PlatformSessionRecovery.verifySession = null
        PlatformSessionRecovery.verificationMessage = null
        PlatformSessionRecovery.verifying = false
        PlatformSessionRecovery.verifyPillVisible = false
        PlatformSessionRecovery.onExpandVerifyPill = null
        PlatformSessionRecovery.cancelVerification = null
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.webViewJsonFetcher = null
        UserApiKeyAuthManager.webViewBinaryFetcher = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.openExternalUrlLauncher = null
        UserApiKeyAuthManager.onAuthStateChanged = null
        UserApiKeyAuthManager.onPersistSession = null
        UserApiKeyAuthManager.onPersistWideSplit = null
        UserApiKeyAuthManager.onPersistSplitFraction = null
        UserApiKeyAuthManager.uiDarkTheme = false
        UserApiKeyAuthManager.uiEnableAnimations = false
        UserApiKeyAuthManager.clearExpiredSessionNotice()
        UserApiKeyAuthManager.logout()
        SavedAccounts.configure(null) {}
        do_.linux.lindo.core.network.NetworkPolicyEngine.resetForTesting()
        CookieSentinel.clearAll()
        LocalComposerDrafts.onPersist = null
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        ScreenTrackEngine.resetSessionState()
        UserPresenceService.setAppForeground(true)

        var safety = 0
        while (BackNavigationBridge.hasActiveInterceptors && safety++ < 20) {
            BackNavigationBridge.dispatchBack()
        }
        BackNavigationBridge.canGoBack = false
        BackNavigationBridge.onBack = null
        SplitPaneShortcutBridge.onDirectionShortcut = null
    }

    @Composable
    private fun TestTheme(
        visualStyle: LinDoVisualStyle = LinDoVisualStyle.STANDARD,
        content: @Composable () -> Unit
    ) {
        val palette = buildLinDoPalette(
            isDark = false,
            option = BrandThemeOption.OFFICIAL_GOLD,
            visualStyle = visualStyle
        )
        CompositionLocalProvider(
            LocalPalette provides palette,
            LocalLinDoDarkTheme provides false,
            LocalLinDoAnimations provides false
        ) {
            MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette), content = content)
        }
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun ComposeUiTest.waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        }
    }

    private fun ComposeUiTest.waitForText(text: String, substring: Boolean = false, timeoutMillis: Long = 5_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }
        }
    }

    @Test
    fun readerPinButtonTogglesStoreInWideAndMobileLayoutsWithZeroNetworkCalls() =
        runDesktopComposeUiTest(width = 760, height = 820) {
            val networkCalls = AtomicInteger(0)
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                networkCalls.incrementAndGet()
                200 to "{}"
            }

            val summary = TopicSummary(
                id = LINDO_FEEDBACK_TOPIC_ID,
                title = "Lindo 社区主贴与更新日志",
                slug = "lindo-feedback",
                postsCount = 2,
                views = 512,
                categoryName = "搞七捻三",
                tags = listOf("纯水", "开源项目"),
                originalPoster = TopicUser(1, AuthorFeedbackSpec.AUTHOR_USERNAME, "Jedilus", avatarTemplate = "/user_avatar/linux.do/jedilus/{size}/1.png")
            )
            var detailState by mutableStateOf(
                TopicDetailModel(
                    id = summary.id,
                    title = summary.title,
                    categoryName = "搞七捻三",
                    tags = listOf("纯水", "开源项目"),
                    postsCount = 2,
                    views = 512,
                    posts = listOf(
                        PostItemModel(
                            id = 1001,
                            postNumber = 1,
                            userId = 1,
                            username = AuthorFeedbackSpec.AUTHOR_USERNAME,
                            displayName = "Jedilus",
                            avatarTemplate = "/user_avatar/linux.do/jedilus/{size}/1.png",
                            cookedHtml = "<p>欢迎使用 Lindo</p>",
                            isTopicOwner = true
                        )
                    ),
                    streamIds = listOf(1001)
                )
            )
            var mobileGlassMode by mutableStateOf(false)

            setContent {
                isAndroidRuntimeOverrideForTest = mobileGlassMode
                TestTheme {
                    CommunityTopicReaderPane(
                        summary = summary,
                        detail = detailState,
                        isLoading = false,
                        enableAnimations = false,
                        isAuthorized = false,
                        showBackButton = true,
                        onBack = {},
                        onUnavailable = {},
                        onRefresh = {},
                        onDetailUpdated = { detailState = it },
                        onInspectBadge = {},
                        onInspectUser = {},
                        onSelectTag = {},
                        onRequestLogin = {}
                    )
                }
            }

            // 1. Wide top bar Pin button (snapshot baseline calls after initial reader mount)
            waitForTag("reader_pin_btn")
            waitForIdle()
            val callsBeforePin = networkCalls.get()
            edt {
                onNodeWithTag("reader_pin_btn")
                    .assertIsDisplayed()
                    .assertContentDescriptionEquals("固定帖子")
                    .performClick()
            }
            waitForIdle()
            assertTrue(PinnedTopicsStore.isPinned(LINDO_FEEDBACK_TOPIC_ID))
            val pinned = PinnedTopicsStore.entries.single()
            assertEquals("Lindo 社区主贴与更新日志", pinned.title)
            assertEquals("搞七捻三", pinned.categoryName)
            assertEquals(listOf("纯水", "开源项目"), pinned.tags)
            assertEquals(AuthorFeedbackSpec.AUTHOR_USERNAME, pinned.authorUsername)
            assertEquals("/user_avatar/linux.do/jedilus/{size}/1.png", pinned.authorAvatarTemplate)
            edt {
                onNodeWithTag("reader_pin_btn").assertContentDescriptionEquals("取消固定帖子")
            }

            // 2. Mobile floating-glass top capsule Pin button unpins cleanly
            mobileGlassMode = true
            waitForIdle()
            waitForTag("reader_pin_btn")
            edt {
                onNodeWithTag("reader_pin_btn")
                    .assertIsDisplayed()
                    .assertContentDescriptionEquals("取消固定帖子")
                    .performClick()
            }
            waitForIdle()
            assertFalse(PinnedTopicsStore.isPinned(LINDO_FEEDBACK_TOPIC_ID))
            assertEquals(callsBeforePin, networkCalls.get(), "Pinning/unpinning must perform zero extra network requests")
        }

    @Test
    fun desktopSideRailShowsLivePinBadgeAndOpensSheet() =
        runDesktopComposeUiTest(width = 120, height = 640) {
            val openCount = AtomicInteger(0)

            setContent {
                TestTheme {
                    DesktopSideRail(
                        currentTab = MainTab.HOME,
                        isDarkTheme = false,
                        onSelectTab = {},
                        onOpenPinnedTopics = { openCount.incrementAndGet() },
                        onToggleTheme = {}
                    )
                }
            }

            waitForTag("side_rail_pin_btn")
            edt {
                assertTrue(onAllNodesWithTag("side_rail_pin_badge").fetchSemanticsNodes().isEmpty())
            }

            PinnedTopicsStore.pin(101, "话题 A")
            PinnedTopicsStore.pin(102, "话题 B")
            waitForTag("side_rail_pin_badge")
            edt {
                onNodeWithTag("side_rail_pin_badge").onChild().assertTextEquals("2")
                onNodeWithTag("side_rail_pin_btn").performClick()
            }
            assertEquals(1, openCount.get())
        }

    @Test
    fun pinnedTopicsDrawerRendersHalfScreenRichCardsWithoutPasteLinkAndSupportsReorderOpenUnpinDismiss() =
        runDesktopComposeUiTest(width = 560, height = 820) {
            val openedTopics = CopyOnWriteArrayList<PinnedTopicEntry>()
            val dismissedCount = AtomicInteger(0)

            setContent {
                TestTheme {
                    PinnedTopicsSheet(
                        onDismiss = { dismissedCount.incrementAndGet() },
                        onSelectTopic = { openedTopics.add(it) }
                    )
                }
            }

            waitForTag("pinned_topics_drawer")
            waitForText("点击帖子右上角图钉即可固定常看话题")
            // Paste-link UI MUST be removed
            edt {
                assertTrue(onAllNodesWithTag("pinned_topics_toggle_add_btn").fetchSemanticsNodes().isEmpty())
                assertTrue(onAllNodesWithTag("pinned_topics_add_input").fetchSemanticsNodes().isEmpty())
            }

            // Pin two rich topics -> order [8888, 3328943]
            PinnedTopicsStore.pin(
                topicId = 3328943,
                title = "陶哲轩说话靠谱么",
                categoryName = "搞七捻三",
                tags = listOf("纯水", "人工智能"),
                authorUsername = "trader",
                authorAvatarTemplate = "/user_avatar/linux.do/trader/{size}/1.png"
            )
            PinnedTopicsStore.pin(
                topicId = 8888,
                title = "实用工具合集",
                categoryName = "开发调优",
                tags = listOf("开源项目"),
                authorUsername = "neo"
            )
            waitForTag("pinned_topic_row_8888")
            waitForTag("pinned_topic_row_3328943")
            // Rich metadata (title, category, tags) rendered inside drawer cards
            waitForText("陶哲轩说话靠谱么")
            waitForText("搞七捻三")
            waitForText("纯水")
            waitForText("人工智能")
            waitForText("开发调优")
            waitForText("开源项目")
            assertEquals(listOf(8888, 3328943), PinnedTopicsStore.entries.map { it.topicId })

            // Move down & up
            edt {
                onNodeWithTag("pinned_topic_down_8888").performClick()
            }
            waitForIdle()
            assertEquals(listOf(3328943, 8888), PinnedTopicsStore.entries.map { it.topicId })

            edt {
                onNodeWithTag("pinned_topic_up_8888").performClick()
            }
            waitForIdle()
            assertEquals(listOf(8888, 3328943), PinnedTopicsStore.entries.map { it.topicId })

            // Clicking a row selects that topic
            edt {
                onNodeWithTag("pinned_topic_row_3328943").performClick()
            }
            assertEquals(listOf(3328943), openedTopics.map { it.topicId })

            // Unpin removes item immediately
            edt {
                onNodeWithTag("pinned_topic_unpin_8888").performClick()
            }
            waitForIdle()
            assertEquals(listOf(3328943), PinnedTopicsStore.entries.map { it.topicId })

            // Close button dismisses drawer
            edt {
                onNodeWithTag("pinned_topics_close_btn").performClick()
            }
            assertEquals(1, dismissedCount.get())
        }

    @Test
    fun profileShowsBuiltInPinnedTopicsAndUpgradedThreeRowFeedbackDialog() =
        runDesktopComposeUiTest(width = 520, height = 2000) {
            PinnedTopicsStore.pin(LINDO_FEEDBACK_TOPIC_ID, "Lindo 社区主贴")
            var pinnedOpenedCount = 0
            var feedbackTopicOpenedCount = 0
            var messageAuthorCount = 0
            val openedUrls = mutableListOf<String>()

            setContent {
                TestTheme {
                    CommunityProfileScreen(
                        isDarkTheme = false,
                        fontScale = 1f,
                        enableAnimations = false,
                        isAuthorized = true,
                        currentUser = null,
                        fullProfile = null,
                        onAutoRefreshProfile = {},
                        onToggleDark = {},
                        onChangeFontScale = {},
                        onToggleAnimations = {},
                        onOpenNotifications = {},
                        onOpenActivities = {},
                        onOpenBookmarks = {},
                        onOpenPinnedTopics = { pinnedOpenedCount++ },
                        onOpenFeedbackTopic = { feedbackTopicOpenedCount++ },
                        onMessageAuthor = { messageAuthorCount++ },
                        onOpenPrivateMessages = {},
                        onInspectBadge = {},
                        onOpenAuthSheet = {},
                        onOpenWebUrl = { openedUrls += it },
                        onRequestLogin = {},
                        onLogout = {}
                    )
                }
            }

            // 「固定帖子」已从「我的 -> 社区与账号」移除（桌面走侧栏，移动端走首页顶栏）
            waitForTag("profile_feedback_row")
            edt {
                assertTrue(onAllNodesWithTag("profile_pinned_topics_row").fetchSemanticsNodes().isEmpty())
                assertTrue(onAllNodesWithText("固定帖子").fetchSemanticsNodes().isEmpty())
                // Must NOT add 「我的发帖」
                assertTrue(onAllNodesWithText("我的发帖").fetchSemanticsNodes().isEmpty())
            }
            assertEquals(0, pinnedOpenedCount)

            // Open upgraded 3-row FeedbackGuideDialog
            edt {
                onNodeWithTag("profile_feedback_row").assertIsDisplayed().performClick()
            }
            waitForTag("feedback_row_community_topic")
            edt {
                onNodeWithTag("feedback_row_community_topic").assertIsDisplayed()
                onNodeWithTag("feedback_row_pm_author").assertIsDisplayed()
                onNodeWithTag("feedback_row_github_issues").assertIsDisplayed()
                onNodeWithTag("feedback_row_community_topic").performClick()
            }
            waitForIdle()
            assertEquals(1, feedbackTopicOpenedCount)

            // Re-open -> click PM author @jedilus
            edt {
                onNodeWithTag("profile_feedback_row").performClick()
            }
            waitForTag("feedback_row_pm_author")
            edt {
                onNodeWithTag("feedback_row_pm_author").performClick()
            }
            waitForIdle()
            assertEquals(1, messageAuthorCount)

            // Re-open -> click GitHub Issues
            edt {
                onNodeWithTag("profile_feedback_row").performClick()
            }
            waitForTag("feedback_row_github_issues")
            edt {
                onNodeWithTag("feedback_row_github_issues").performClick()
            }
            waitForIdle()
            assertEquals(listOf(LINDO_GITHUB_ISSUES_URL), openedUrls)
        }

    @Test
    fun feedbackGuideDialogRendersAndDismissesCleanlyInLightweightTheme() =
        runDesktopComposeUiTest(width = 520, height = 760) {
            var visible by mutableStateOf(true)
            var dismissed = 0
            var openedTopic = 0

            setContent {
                TestTheme(visualStyle = LinDoVisualStyle.LIGHTWEIGHT) {
                    if (visible) {
                        FeedbackGuideDialog(
                            onDismiss = {
                                dismissed++
                                visible = false
                            },
                            onOpenFeedbackTopic = { openedTopic++ },
                            onMessageAuthor = {},
                            onOpenGitHubIssues = {}
                        )
                    }
                }
            }

            waitForTag("feedback_row_community_topic")
            edt {
                onNodeWithText("问题与建议反馈").assertIsDisplayed()
                onNodeWithTag("feedback_row_community_topic").assertIsDisplayed()
                onNodeWithTag("feedback_row_pm_author").assertIsDisplayed()
                onNodeWithTag("feedback_row_github_issues").assertIsDisplayed()
                onNodeWithText("关闭").assertIsDisplayed().performClick()
            }
            waitForIdle()
            assertEquals(1, dismissed)
            assertEquals(0, openedTopic)
            assertFalse(visible)
        }

    @Test
    fun homeHeaderShowsPinnedTopicsButtonUnlessDesktopRailProvidesIt() =
        runDesktopComposeUiTest(width = 430, height = 760) {
            val openCount = AtomicInteger(0)
            var wideMode by mutableStateOf(false)

            setContent {
                TestTheme {
                    CommunityHomeFeedPane(
                        topics = emptyList(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = null,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = wideMode,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = false,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = {},
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onOpenPinnedTopics = { openCount.incrementAndGet() },
                        onAvatarClick = {}
                    )
                }
            }

            waitForTag("home_top_pinned_topics_btn")
            edt {
                onNodeWithTag("home_top_pinned_topics_btn")
                    .assertIsDisplayed()
                    .assertContentDescriptionEquals("固定帖子")
                assertTrue(onAllNodesWithTag("home_top_pinned_topics_dot").fetchSemanticsNodes().isEmpty())
            }

            PinnedTopicsStore.pin(3328943, "Lindo 社区主贴")
            waitForTag("home_top_pinned_topics_dot")
            edt {
                onNodeWithTag("home_top_pinned_topics_dot").assertIsDisplayed()
                onNodeWithTag("home_top_pinned_topics_btn").performClick()
            }
            assertEquals(1, openCount.get())

            wideMode = true
            waitForIdle()
            edt {
                assertTrue(onAllNodesWithTag("home_top_pinned_topics_btn").fetchSemanticsNodes().isEmpty())
            }
        }
}
