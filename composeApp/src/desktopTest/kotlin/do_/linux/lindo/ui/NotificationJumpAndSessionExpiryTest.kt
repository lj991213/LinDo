package do_.linux.lindo.ui

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.connect.UserPresenceService
import do_.linux.lindo.core.network.*
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.swing.SwingUtilities
import kotlin.test.*
import kotlinx.serialization.json.*

@OptIn(ExperimentalTestApi::class)
class NotificationJumpAndSessionExpiryTest {

    private val includeOpBoost = AtomicBoolean(false)
    private val topicFetchCount = AtomicInteger(0)

    @BeforeTest
    fun setUp() {
        resetGlobals()
        includeOpBoost.set(false)
        topicFetchCount.set(0)
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ -> handleHttp(url) }
    }

    @AfterTest
    fun tearDown() {
        resetGlobals()
    }

    private fun resetGlobals() {
        SavedAccounts.resetForTest()
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.webViewBinaryFetcher = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.onAuthStateChanged = null
        UserApiKeyAuthManager.clearExpiredSessionNotice()
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        ScreenTrackEngine.resetSessionState()
        UserPresenceService.setAppForeground(true)
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var res: Result<T>? = null
        SwingUtilities.invokeAndWait { res = runCatching(block) }
        return res!!.getOrThrow()
    }

    @Test fun phoneShowsChatDotInNavigationAndMessagesEvenWithNoForumNotifications() {
        val originalPlatform = isAndroidRuntimeOverrideForTest
        try {
            isAndroidRuntimeOverrideForTest = true
            runDesktopComposeUiTest(width = 390, height = 800) {
                UserApiKeyAuthManager.onSessionAuthenticated(
                    AuthenticatedUserProfile(userId = 88, username = "jedilus", displayName = "Jedilus", trustLevel = 3),
                    rawCookies = "_t=valid_test_session"
                )
                UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                    when (URI(url).path) {
                        "/chat/api/me/channels" -> 200 to """{"direct_message_channels":[{"id":7}],"tracking":{"channel_tracking":{"7":{"unread_count":1}}}}"""
                        "/notifications.json" -> 200 to """{"notifications":[]}"""
                        "/session/current.json" -> 200 to """{"current_user":{"id":88,"username":"jedilus","unread_notifications":0}}"""
                        else -> handleHttp(url)
                    }
                }
                setContent { LinDoApp(systemAnimationsEnabled = false) }
                waitUntil(timeoutMillis = 10_000L) {
                    edt { onAllNodesWithContentDescription("有未读聊天", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
                }
                edt { onNodeWithText("消息").performClick() }
                waitUntil(timeoutMillis = 10_000L) {
                    edt { onAllNodesWithContentDescription("有未读聊天", useUnmergedTree = true).fetchSemanticsNodes().size == 2 }
                }
                captureVerificationScreenshot("phone-messages-chat-unread")
            }
        } finally {
            isAndroidRuntimeOverrideForTest = originalPlatform
        }
    }

    @Test
    fun notificationClickRefreshesAlreadyOpenTopicAndShowsNewBoostAndSessionExpiryShowsBanner() =
        runDesktopComposeUiTest(width = 1100, height = 780) {
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 88, username = "jedilus", displayName = "Jedilus", trustLevel = 3),
                rawCookies = "_t=valid_test_session"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("喜提新车，在L站跟大家分享", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithText("喜提新车，在L站跟大家分享").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("喜提新车发个大红包", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            val initialFetches = topicFetchCount.get()
            assertTrue(initialFetches >= 1)

            // Make posts tall enough that Floor #5 is below the fold unless jumped to directly
            // OP now boosts user's reply (#5), and user switches to Messages -> clicks notification
            includeOpBoost.set(true)
            edt { onAllNodesWithText("消息").onFirst().performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("喜提新车，在L站跟大家分享", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodesWithText("喜提新车，在L站跟大家分享", substring = true).onFirst().performClick() }

            // Notification click must re-fetch Topic 501, land directly on Floor #5, and display OP's new boost phrase
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("感谢老哥沾喜气", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodesWithText("恭喜提车大吉", substring = true).onFirst().assertIsDisplayed() }
            assertTrue(topicFetchCount.get() > initialFetches, "Notification jump must refresh topic detail")

            // Passive session expiry preserves reading context and shows the unified reminder bar
            edt { UserApiKeyAuthManager.handleServerAuthInvalidated() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("登录已过期").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithText("重新登录").assertIsDisplayed()
                // Public topic title remains visible instead of wiping back to welcome screen
                onAllNodesWithText("喜提新车，在L站跟大家分享", substring = true).onFirst().assertIsDisplayed()
            }
        }

    @Test
    fun sparseFloorNavigatorLoadsTheRequestedNumberWhenOnlyTheSummaryKnowsTheLastFloor() =
        runDesktopComposeUiTest(width = 960, height = 700) {
            val summary = TopicSummary(501, "长话题", postsCount = 3873, highestPostNumber = 30001,
                originalPoster = TopicUser(10, "car_owner"))
            val details = mutableStateOf(TopicDetailModel(501, summary.title, "讨论", postsCount = 3873,
                posts = listOf(PostItemModel(5001, 1, 10, "car_owner", cookedHtml = "<p>第一页</p>"))))
            val anchoredReads = AtomicInteger(0)
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                if (URI(url).path == "/t/501/28124.json") {
                    anchoredReads.incrementAndGet()
                    200 to """{"id":501,"posts_count":3873,"post_stream":{"stream":[5001,8181],"posts":[
                        {"id":8181,"post_number":28124,"username":"reader","cooked":"<p>远处的可见回复</p>"}
                    ]}}"""
                } else 200 to "{}"
            }
            setContent {
                CommunityTopicReaderPane(summary, details.value, isAuthorized = false, isLoading = false,
                    enableAnimations = false, showBackButton = false, onBack = {}, onRefresh = {},
                    onDetailUpdated = { details.value = it }, onInspectBadge = {}, onInspectUser = {}, onRequestLogin = {})
            }
            edt { onNodeWithText("1 / 30001 楼").performClick() }
            edt { onNodeWithContentDescription("输入楼号").performClick() }
            edt { onNodeWithContentDescription("楼号").performTextReplacement("28124") }
            edt { onNodeWithText("前往").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("远处的可见回复", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodesWithText("远处的可见回复", substring = true).onFirst().assertIsDisplayed() }
            assertEquals(1, anchoredReads.get())
            assertEquals(listOf(1, 28124), details.value.posts.map { it.postNumber })
        }

    @Test
    fun boostAndReactionNotificationOnLongOpPostScrollsDirectlyToPostFooter() =
        runDesktopComposeUiTest(width = 430, height = 720) {
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.BOOST.focusesPostFooterOnJump)
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.BOOST_LEGACY.focusesPostFooterOnJump)
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.PLUGIN_BOOST.focusesPostFooterOnJump)
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.LIKED.focusesPostFooterOnJump)
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.LIKED_CONSOLIDATED.focusesPostFooterOnJump)
            assertTrue(do_.linux.lindo.core.copy.DiscourseNotificationKind.REACTION.focusesPostFooterOnJump)
            assertFalse(do_.linux.lindo.core.copy.DiscourseNotificationKind.REPLIED.focusesPostFooterOnJump)

            val longBody = (1..36).joinToString("") { idx ->
                "<p>第 $idx 段超长主贴内容用于把底部的点赞与 Boost 区域挤出首屏视口外。</p>"
            }
            val op = PostItemModel(
                id = 6001,
                topicId = 601,
                postNumber = 1,
                userId = 88,
                username = "jedilus",
                cookedHtml = longBody,
                likeCount = 15,
                boosts = listOf(
                    do_.linux.lindo.core.model.PostBoostItem(
                        id = 99001L,
                        cookedHtml = "<p>火箭助力太顶了</p>",
                        plainText = "火箭助力太顶了",
                        userId = 2,
                        username = "wangdachui2068",
                        avatarTemplate = ""
                    )
                )
            )
            val summary = TopicSummary(
                id = 601,
                title = "开源推广 Lindo 超长主贴",
                postsCount = 2,
                highestPostNumber = 2,
                originalPoster = TopicUser(88, "jedilus")
            )
            val detail = TopicDetailModel(
                id = 601,
                title = summary.title,
                categoryName = "开发调优",
                postsCount = 2,
                posts = listOf(
                    op,
                    PostItemModel(
                        id = 6002,
                        topicId = 601,
                        postNumber = 2,
                        userId = 10,
                        username = "reply_user",
                        cookedHtml = "<p>二楼回复</p>"
                    )
                ),
                streamIds = listOf(6001, 6002),
                highestPostNumber = 2
            )
            setContent {
                CommunityTopicReaderPane(
                    summary = summary,
                    detail = detail,
                    targetPostNumber = 1,
                    targetPostFooter = true,
                    targetFloorJumpNonce = 1,
                    isAuthorized = true,
                    isLoading = false,
                    enableAnimations = false,
                    showBackButton = true,
                    onBack = {},
                    onRefresh = {},
                    onDetailUpdated = {},
                    onInspectBadge = {},
                    onInspectUser = {},
                    onRequestLogin = {}
                )
            }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("火箭助力太顶了", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodesWithText("火箭助力太顶了", substring = true).onFirst().assertIsDisplayed() }
        }

    @Test
    fun opQuickEditMainPostShortcutShowsOnlyForOpAndFetchesPost1FromDeepFloor() =
        runDesktopComposeUiTest(width = 430, height = 760) {
            val summary = TopicSummary(
                id = 701,
                title = "开源推广 Lindo",
                postsCount = 188,
                highestPostNumber = 188,
                originalPoster = TopicUser(88, "jedilus")
            )
            val deepFloorDetail = TopicDetailModel(
                id = 701,
                title = summary.title,
                categoryName = "开发调优",
                postsCount = 188,
                posts = listOf(
                    PostItemModel(
                        id = 7180,
                        topicId = 701,
                        postNumber = 180,
                        userId = 99,
                        username = "bjt",
                        cookedHtml = "<p>第 180 楼回复</p>",
                        canEdit = false
                    )
                ),
                streamIds = listOf(7001, 7180),
                highestPostNumber = 188,
                originalPosterUsername = "jedilus",
                canEditTopic = true
            )

            // 1. Non-OP logged-in user does NOT see the OP quick-edit shortcut
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 99, username = "bjt", displayName = "bjt", trustLevel = 2),
                rawCookies = "_t=valid_non_op"
            )
            val isOpState = mutableStateOf(false)
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                when (URI(url).path) {
                    "/t/701.json" -> 200 to """{"id":701,"title":"开源推广 Lindo","posts_count":188,"details":{"created_by":{"id":88,"username":"jedilus"},"can_edit":true},"post_stream":{"stream":[7001,7180],"posts":[{"id":7001,"post_number":1,"user_id":88,"username":"jedilus","cooked":"<p>主贴正文</p>","raw":"主贴原始 Markdown","can_edit":true,"yours":true}]}}"""
                    "/posts/7001.json" -> 200 to """{"id":7001,"post_number":1,"raw":"主贴原始 Markdown","can_edit":true}"""
                    else -> 200 to "{}"
                }
            }
            setContent {
                androidx.compose.runtime.key(isOpState.value) {
                    CommunityTopicReaderPane(
                        summary = summary,
                        detail = deepFloorDetail,
                        isAuthorized = true,
                        isLoading = false,
                        enableAnimations = false,
                        showBackButton = true,
                        onBack = {},
                        onRefresh = {},
                        onDetailUpdated = {},
                        onInspectBadge = {},
                        onInspectUser = {},
                        onRequestLogin = {}
                    )
                }
            }
            edt {
                assertTrue(
                    onAllNodesWithTag("op_quick_edit_topic_button").fetchSemanticsNodes().isEmpty(),
                    "Non-OP reader must not see OP quick-edit shortcut"
                )
            }

            // 2. Switch to OP user: shortcut appears immediately even when Floor #1 is off-window, and opens Edit composer
            edt {
                UserApiKeyAuthManager.onSessionAuthenticated(
                    AuthenticatedUserProfile(userId = 88, username = "jedilus", displayName = "Jedilus", trustLevel = 3),
                    rawCookies = "_t=valid_op"
                )
                isOpState.value = true
            }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("op_quick_edit_topic_button").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithTag("op_quick_edit_topic_button").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("主贴原始 Markdown", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
        }

    private fun handleHttp(rawUrl: String): Pair<Int, String> {
        val path = URI(rawUrl).path ?: "/"
        val nowIso = "2026-11-16T07:30:00.000Z"
        return when {
            path == "/session/current.json" -> 200 to buildJsonObject {
                putJsonObject("current_user") {
                    put("id", 88); put("username", "jedilus"); put("name", "Jedilus")
                    put("trust_level", 3); put("unread_notifications", 1)
                }
            }.toString()

            path == "/categories.json" || path == "/site.json" -> 200 to buildJsonObject {
                putJsonObject("category_list") {
                    putJsonArray("categories") {
                        add(buildJsonObject { put("id", 11); put("name", "搞七捻三"); put("slug", "gossip"); put("color", "22C55E"); put("read_restricted", false) })
                    }
                }
            }.toString()

            path == "/notifications.json" -> 200 to buildJsonObject {
                putJsonArray("notifications") {
                    add(buildJsonObject {
                        put("id", 9001)
                        put("notification_type", 6)
                        put("read", false)
                        put("created_at", nowIso)
                        put("topic_id", 501)
                        put("post_number", 5)
                        put("fancy_title", "喜提新车，在L站跟大家分享")
                        putJsonObject("data") {
                            put("topic_title", "喜提新车，在L站跟大家分享")
                            put("display_username", "car_owner")
                        }
                    })
                }
            }.toString()

            path == "/latest.json" -> 200 to buildJsonObject {
                putJsonArray("users") {
                    add(buildJsonObject { put("id", 10); put("username", "car_owner"); put("name", "车主楼主"); put("avatar_template", "/letter_avatar_proxy/v4/letter/c/3b82f6/{size}.png") })
                }
                putJsonObject("topic_list") {
                    putJsonArray("topics") {
                        add(buildJsonObject {
                            put("id", 501); put("title", "喜提新车，在L站跟大家分享"); put("fancy_title", "喜提新车，在L站跟大家分享")
                            put("category_id", 11); put("posts_count", 5); put("highest_post_number", 5); put("reply_count", 4)
                            put("views", 680); put("like_count", 45); put("created_at", nowIso); put("last_posted_at", nowIso)
                            putJsonArray("posters") { add(buildJsonObject { put("extras", "latest"); put("user_id", 10) }) }
                        })
                    }
                }
            }.toString()

            path.startsWith("/t/501") -> {
                topicFetchCount.incrementAndGet()
                200 to buildJsonObject {
                    put("id", 501); put("title", "喜提新车，在L站跟大家分享"); put("category_id", 11)
                    put("posts_count", 5); put("highest_post_number", 5); put("views", 680); put("like_count", 45)
                    putJsonObject("details") {
                        put("notification_level", 1)
                        putJsonObject("created_by") { put("id", 10); put("username", "car_owner") }
                    }
                    putJsonObject("post_stream") {
                        putJsonArray("stream") { for (i in 1..5) add(JsonPrimitive(5000 + i)) }
                        putJsonArray("posts") {
                            add(buildJsonObject {
                                put("id", 5001); put("topic_id", 501); put("post_number", 1); put("user_id", 10)
                                put("username", "car_owner"); put("name", "车主楼主")
                                put("cooked", "<p>🧧 喜提新车发个大红包沾沾喜气！</p>")
                                put("post_type", 1); put("created_at", nowIso)
                            })
                            for (p in 2..4) {
                                add(buildJsonObject {
                                    put("id", 5000 + p); put("topic_id", 501); put("post_number", p); put("user_id", 10 + p)
                                    put("username", "user_$p"); put("name", "User $p")
                                    put("cooked", "<p>前排恭喜第 $p 楼！</p>")
                                    put("post_type", 1); put("created_at", nowIso)
                                })
                            }
                            add(buildJsonObject {
                                put("id", 5005); put("topic_id", 501); put("post_number", 5); put("user_id", 88)
                                put("username", "jedilus"); put("name", "Jedilus"); put("yours", true)
                                put("cooked", "<p>恭喜提车大吉，一路平安！</p>")
                                put("post_type", 1); put("created_at", nowIso)
                                putJsonArray("boosts") {
                                    if (includeOpBoost.get()) {
                                        add(buildJsonObject {
                                            put("id", 77701L)
                                            put("cooked", "<p>感谢老哥沾喜气</p>")
                                            putJsonObject("user") {
                                                put("id", 10); put("username", "car_owner"); put("name", "车主楼主")
                                            }
                                        })
                                    }
                                }
                            })
                        }
                    }
                }.toString()
            }

            else -> 200 to "{}"
        }
    }
}
