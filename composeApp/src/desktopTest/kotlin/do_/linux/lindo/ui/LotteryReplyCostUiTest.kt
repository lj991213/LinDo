package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.runDesktopComposeUiTest
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.network.AuthenticatedUserProfile
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.SavedAccounts
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.net.URI
import java.util.concurrent.atomic.AtomicInteger
import javax.swing.SwingUtilities
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class LotteryReplyCostUiTest {

    @BeforeTest
    fun setUp() {
        resetGlobals()
        CookieSentinel.ingestRawCookieString("_t=valid_lottery_ui_session", domain = "linux.do", hostOnly = true)
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(userId = 88, username = "jedilus", displayName = "Jedilus", trustLevel = 3),
            rawCookies = "_t=valid_lottery_ui_session"
        )
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
    }

    @AfterTest
    fun tearDown() {
        resetGlobals()
    }

    private fun resetGlobals() {
        SavedAccounts.resetForTest()
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        edt { BackNavigationBridge.resetForTest() }
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    @Test
    fun paidLotteryTopicShowsReaderHintComposerBannerSecondaryConfirmAndPostPublishToast() =
        runDesktopComposeUiTest(width = 720, height = 840) {
            val postCalls = AtomicInteger(0)
            val topicId = 3341499
            val summary = TopicSummary(
                id = topicId,
                title = "Lindo 抽奖扣点测试帖",
                slug = "lottery-test",
                postsCount = 1,
                highestPostNumber = 1,
                views = 100,
                categoryName = "福利羊毛",
                tags = listOf("抽奖"),
                originalPoster = TopicUser(1, "neo", "Neo")
            )
            var detailState by mutableStateOf(
                TopicDetailModel(
                    id = topicId,
                    title = summary.title,
                    categoryName = summary.categoryName,
                    tags = listOf("抽奖"),
                    postsCount = 1,
                    highestPostNumber = 1,
                    replyCost = 24,
                    viewerParticipated = false,
                    posts = listOf(
                        PostItemModel(
                            id = 9001,
                            topicId = topicId,
                            postNumber = 1,
                            userId = 1,
                            username = "neo",
                            displayName = "Neo",
                            isTopicOwner = true,
                            cookedHtml = "<p>参与：回复即可，自动扣 24 社区点数</p>",
                            createdAtText = "1m"
                        )
                    ),
                    streamIds = listOf(9001)
                )
            )

            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
                val path = URI(url).path
                when {
                    url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                    method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                        postCalls.incrementAndGet()
                        val raw = form?.get("raw").orEmpty()
                        200 to """
                            {
                              "id": 9002,
                              "topic_id": $topicId,
                              "post_number": 2,
                              "user_id": 88,
                              "username": "jedilus",
                              "name": "Jedilus",
                              "cooked": "<p>$raw</p>",
                              "raw": "$raw",
                              "created_at": "2026-12-11T09:00:00.000Z",
                              "yours": true
                            }
                        """.trimIndent()
                    }
                    else -> 200 to "{}"
                }
            }

            setContent {
                val palette = buildLinDoPalette(isDark = false, option = BrandThemeOption.OFFICIAL_GOLD)
                CompositionLocalProvider(
                    LocalPalette provides palette,
                    LocalLinDoDarkTheme provides false,
                    LocalLinDoAnimations provides false,
                    LocalCurrentAccountUsername provides "jedilus"
                ) {
                    MaterialTheme {
                        CommunityTopicReaderPane(
                            summary = summary,
                            detail = detailState,
                            isLoading = false,
                            enableAnimations = false,
                            showBackButton = false,
                            onBack = {},
                            onRefresh = {},
                            onDetailUpdated = { detailState = it },
                            onInspectBadge = {},
                            onInspectUser = {},
                            onRequestLogin = {},
                            pauseLiveUpdates = true
                        )
                    }
                }
            }

            // 1. Reader bottom reply bar displays cost participation hint
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("回复参与 (-24 点)").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithTag("reader_bottom_reply_pill").performClick() }

            // 2. Reply Composer displays one-line lottery cost banner
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("composer_lottery_reply_banner").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("composer_lottery_reply_banner").assertIsDisplayed()
                onNodeWithText("🎁 回复本帖将自动消耗 24 社区点数").assertIsDisplayed()
            }

            // 3. Typing and clicking Send opens secondary confirm dialog BEFORE executing POST /posts.json
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("分母参与抽奖支持一下") }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("确认参与并回复？").fetchSemanticsNodes().isNotEmpty() }
            }
            assertEquals(0, postCalls.get(), "Must NOT publish before user confirms reply_cost deduction")
            edt {
                onNodeWithText("回复本话题将自动扣除 24 社区点数，回复成功即计入参与楼层。").assertIsDisplayed()
                onNodeWithText("确认并回复").performClick()
            }

            // 4. Confirming publishes reply, marks viewerParticipated = true, shows toast, and updates button label
            waitUntil(timeoutMillis = 6_000L) {
                postCalls.get() == 1 && detailState.viewerParticipated
            }
            assertTrue(detailState.viewerParticipated)
            waitUntil(timeoutMillis = 5_000L) {
                edt {
                    onAllNodesWithText("已回复参与（消耗 24 社区点数）").fetchSemanticsNodes().isNotEmpty() &&
                        onAllNodesWithText("✓ 已参与 · 继续回复 (-24 点)").fetchSemanticsNodes().isNotEmpty()
                }
            }
            waitForIdle()
        }
}
