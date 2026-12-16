package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.connect.UserPresenceService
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
import java.util.concurrent.CopyOnWriteArrayList
import javax.swing.SwingUtilities
import kotlin.test.*
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Compose Desktop UI regression tests for unified post-reply navigation & jump behavior:
 * 1. Replying to floor `#2` on a paginated 80-post topic auto-expands `#2`'s inline replies
 *    (`post_child_replies_list_2`), renders & highlights `inline_reply_item_<newId>`, does NOT
 *    insert `#81` across a 60-post gap, and does NOT jump away to the wrong floor.
 * 2. Replying to the topic jumps cleanly to the newly appended tail floor without off-by-one or
 *    premature cancellation even when `posts` updates concurrently.
 * 3. Replying to a paginated 80-post topic fetches the real tail window (`#62..#81`) and lands on
 *    `#81` highlighted.
 * 4. Replying while `ONLY_OP` filter is active automatically resets back to `ALL` and lands cleanly
 *    on the newly published reply.
 */
@OptIn(ExperimentalTestApi::class)
class PostReplyJumpUiTest {

    private val requestedUrls = CopyOnWriteArrayList<String>()

    @BeforeTest
    fun setUp() {
        requestedUrls.clear()
        resetGlobals()
        CookieSentinel.ingestRawCookieString("_t=valid_reply_jump_session", domain = "linux.do", hostOnly = true)
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(
                userId = 88,
                username = "jedilus",
                displayName = "Jedilus",
                trustLevel = 3
            ),
            rawCookies = "_t=valid_reply_jump_session"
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
        UserApiKeyAuthManager.webViewBinaryFetcher = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.onAuthStateChanged = null
        UserApiKeyAuthManager.clearExpiredSessionNotice()
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        do_.linux.lindo.core.network.NetworkPolicyEngine.resetForTesting()
        do_.linux.lindo.core.network.DesktopNetworkPolicy.enabled = false
        do_.linux.lindo.core.network.DesktopNetworkPolicy.verifying = false
        do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidEnabled = false
        do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidVerifying = false
        ScreenTrackEngine.resetSessionState()
        UserPresenceService.setAppForeground(true)
        edt { BackNavigationBridge.resetForTest() }
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun makeSummary(topicId: Int, title: String, postsCount: Int): TopicSummary = TopicSummary(
        id = topicId,
        title = title,
        slug = "topic-$topicId",
        postsCount = postsCount,
        highestPostNumber = postsCount,
        replyCount = (postsCount - 1).coerceAtLeast(0),
        views = 120,
        likeCount = 10,
        categoryId = 4,
        categoryName = "开发调优",
        categoryColorHex = "#0088CC",
        originalPoster = TopicUser(id = 1, username = "alice", name = "Alice")
    )

    private fun makePost(
        topicId: Int,
        id: Int,
        postNumber: Int,
        username: String = if (postNumber == 1) "alice" else "bob_$postNumber",
        body: String = "第 $postNumber 楼的详细讨论内容，用于验证回复跳转和视口定位稳定性。",
        replyToPostNumber: Int? = null,
        replyCount: Int = 0
    ): PostItemModel = PostItemModel(
        id = id,
        topicId = topicId,
        postNumber = postNumber,
        userId = if (postNumber == 1) 1 else 100 + postNumber,
        username = username,
        displayName = username,
        isTopicOwner = postNumber == 1,
        cookedHtml = "<p>$body</p>",
        createdAtText = "1m",
        replyCount = replyCount,
        replyToPostNumber = replyToPostNumber
    )

    private fun buildCreatedPostJson(
        topicId: Int,
        postId: Int,
        postNumber: Int,
        raw: String,
        replyToPostNumber: Int?
    ): String = buildJsonObject {
        put("id", postId)
        put("topic_id", topicId)
        put("post_number", postNumber)
        put("user_id", 88)
        put("username", "jedilus")
        put("name", "Jedilus")
        put("avatar_template", "/user_avatar/linux.do/jedilus/{size}/1_2.png")
        put("cooked", "<p>$raw</p>")
        put("raw", raw)
        put("created_at", "2026-12-11T08:00:00.000Z")
        put("yours", true)
        put("can_edit", true)
        put("can_delete", true)
        if (replyToPostNumber != null) {
            put("reply_to_post_number", replyToPostNumber)
        }
    }.toString()

    private fun buildPostsBatchJson(
        topicId: Int,
        posts: List<Pair<Int, Pair<Int, String>>> // postId to (postNumber to body)
    ): String = buildJsonObject {
        put("id", topicId)
        putJsonObject("post_stream") {
            putJsonArray("posts") {
                posts.forEach { (pid, pair) ->
                    val (pnum, body) = pair
                    add(
                        buildJsonObject {
                            put("id", pid)
                            put("topic_id", topicId)
                            put("post_number", pnum)
                            put("user_id", if (pnum == 81) 88 else 200 + pnum)
                            put("username", if (pnum == 81) "jedilus" else "member_$pnum")
                            put("name", if (pnum == 81) "Jedilus" else "Member $pnum")
                            put("avatar_template", "/user_avatar/linux.do/member/{size}/1_2.png")
                            put("cooked", "<p>$body</p>")
                            put("created_at", "2026-12-11T08:00:00.000Z")
                            put("yours", pnum == 81)
                        }
                    )
                }
            }
        }
    }.toString()

    @Test
    fun replyingToFloorTwoExpandsInlineRepliesHighlightsNewItemAndAvoidsGapExplosionOnPaginatedTopic() {
        val topicId = 9101
        val summary = makeSummary(topicId, "分页长帖楼中楼回复定位验证", postsCount = 80)
        val initialPosts = (1..20).map { n ->
            makePost(topicId = topicId, id = 1000 + n, postNumber = n)
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 80,
            highestPostNumber = 80,
            posts = initialPosts,
            streamIds = (1..80).map { 1000 + it },
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    val raw = form?.get("raw").orEmpty()
                    val replyTo = form?.get("reply_to_post_number")?.toIntOrNull()
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 1081,
                        postNumber = 81,
                        raw = raw,
                        replyToPostNumber = replyTo
                    )
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 900) {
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

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("post_reply_btn_2").fetchSemanticsNodes().isNotEmpty() }
            }
            // Click reply on floor #2
            edt { onNodeWithTag("post_reply_btn_2").performClick() }

            // Wait for ComposerSheet to open and submit reply
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isNotEmpty() }
            }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("楼中楼精准定位回复内容") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            // Composer closes and inline reply under #2 expands & highlights!
            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("inline_reply_item_1081").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("post_child_replies_list_2").assertIsDisplayed()
                onNodeWithTag("inline_reply_item_1081").assertIsDisplayed()
                onNodeWithTag("post_floor_card_2").assertIsDisplayed()
                val itemNode = onNodeWithTag("inline_reply_item_1081").fetchSemanticsNode()
                assertEquals(
                    true,
                    itemNode.config.getOrElseNullable(InlineReplyHighlightedKey) { null },
                    "Newly published inline reply #81 under floor #2 must be highlighted"
                )
            }

            // CRITICAL: No artificial #20 -> #81 gap inserted into detail.posts, and zero middle-gap fetches!
            assertEquals(20, detailState.posts.size, "Must keep #1..#20 without inserting #81 across 60-post gap")
            assertEquals(1, detailState.posts.first { it.postNumber == 2 }.replyCount)
            assertEquals(1081, detailState.streamIds.last())
            assertFalse(
                requestedUrls.any { it.contains("/t/$topicId/posts.json") },
                "Must NOT trigger middle-gap or tail fetch when landing inline under #2, requests=$requestedUrls"
            )
            assertFalse(
                requestedUrls.any { it.contains("/posts/1002/replies.json") },
                "Must NOT flicker-fetch remote replies when inline cache already synced count"
            )
        }
    }

    @Test
    fun replyingToTopicJumpsCleanlyToNewTailFloorWithoutCancellationOnConcurrentPostsUpdate() {
        val topicId = 9201
        val summary = makeSummary(topicId, "话题底部新回复跳转验证", postsCount = 15)
        val initialPosts = (1..15).map { n ->
            makePost(
                topicId = topicId,
                id = 2000 + n,
                postNumber = n,
                body = "第 $n 楼超长测试正文内容。".repeat(6)
            )
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 15,
            highestPostNumber = 15,
            posts = initialPosts,
            streamIds = (1..15).map { 2000 + it },
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    val raw = form?.get("raw").orEmpty()
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 2016,
                        postNumber = 16,
                        raw = raw,
                        replyToPostNumber = null
                    )
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 640) {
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
                            onDetailUpdated = { updated ->
                                detailState = updated
                                // Immediately simulate a concurrent posts mutation (like a live MessageBus
                                // like-count tick on #1) right as #16 is published to ensure PostPublishJumpEffect
                                // keyed on nonce is NEVER cancelled!
                                if (updated.posts.any { it.id == 2016 } && updated.posts.first().likeCount == 0) {
                                    detailState = updated.copy(
                                        posts = updated.posts.mapIndexed { idx, post ->
                                            if (idx == 0) post.copy(likeCount = 1) else post
                                        }
                                    )
                                }
                            },
                            onInspectBadge = {},
                            onInspectUser = {},
                            onRequestLogin = {},
                            pauseLiveUpdates = true
                        )
                    }
                }
            }

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("回复话题").fetchSemanticsNodes().isNotEmpty() }
            }
            // Confirm #15 is currently off-screen at the bottom before replying
            edt { onAllNodesWithTag("post_floor_card_15").assertCountEquals(0) }

            edt { onNodeWithText("回复话题").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("这是话题底部新回复内容") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            // Must land cleanly on newly appended tail floor #16 with highlight active!
            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("post_floor_card_16").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("post_floor_card_16").assertIsDisplayed()
                onNodeWithText("这是话题底部新回复内容", substring = true).assertIsDisplayed()
                val cardNode = onNodeWithTag("post_floor_card_16").fetchSemanticsNode()
                assertEquals(
                    true,
                    cardNode.config.getOrElseNullable(FloorHighlightedKey) { null },
                    "Newly published tail floor #16 must be highlighted"
                )
            }
            assertEquals(1, detailState.posts.first().likeCount, "Concurrent posts mutation must have occurred")
        }
    }

    @Test
    fun replyingToPaginatedTopicFetchesTailWindowAndLandsOnNewTailFloor() {
        val topicId = 9301
        val summary = makeSummary(topicId, "分页长帖底部回复拉取尾窗验证", postsCount = 80)
        val initialPosts = (1..20).map { n ->
            makePost(topicId = topicId, id = 3000 + n, postNumber = n)
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 80,
            highestPostNumber = 80,
            posts = initialPosts,
            streamIds = (1..80).map { 3000 + it },
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)
        var createdBody = ""

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    createdBody = form?.get("raw").orEmpty()
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 3081,
                        postNumber = 81,
                        raw = createdBody,
                        replyToPostNumber = null
                    )
                }
                method.equals("GET", ignoreCase = true) && path == "/t/$topicId/posts.json" -> {
                    val tailBatch = (62..81).map { n ->
                        val body = if (n == 81) createdBody else "尾窗第 $n 楼历史回复"
                        (3000 + n) to (n to body)
                    }
                    200 to buildPostsBatchJson(topicId, tailBatch)
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 680) {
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

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("回复话题").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithText("回复话题").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("长帖末尾第81楼全新回复") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("post_floor_card_81").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("post_floor_card_81").assertIsDisplayed()
                onNodeWithText("长帖末尾第81楼全新回复", substring = true).assertIsDisplayed()
                val cardNode = onNodeWithTag("post_floor_card_81").fetchSemanticsNode()
                assertEquals(
                    true,
                    cardNode.config.getOrElseNullable(FloorHighlightedKey) { null },
                    "Newly published tail floor #81 must be highlighted"
                )
            }
            assertTrue(
                requestedUrls.any { it.contains("/t/$topicId/posts.json") && it.contains("3081") },
                "Must fetch real tail window ending with 3081, actual requests: $requestedUrls"
            )
            assertTrue(
                detailState.posts.any { it.postNumber == 80 } && detailState.posts.any { it.postNumber == 81 },
                "Tail window #62..#81 must be merged cleanly alongside #81"
            )
        }
    }

    @Test
    fun replyingWhileOnlyOpFilterActiveResetsFilterToAllAndShowsNewReply() {
        val topicId = 9401
        val summary = makeSummary(topicId, "只看楼主模式下回复自动切回全部", postsCount = 5)
        val allPosts = (1..5).map { n ->
            makePost(
                topicId = topicId,
                id = 4000 + n,
                postNumber = n,
                username = if (n == 1) "alice" else "bob_$n"
            )
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 5,
            highestPostNumber = 5,
            posts = allPosts,
            streamIds = (1..5).map { 4000 + it },
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("GET", ignoreCase = true) && path == "/t/$topicId.json" && url.contains("username_filters=alice") -> {
                    200 to buildJsonObject {
                        put("id", topicId)
                        put("title", summary.title)
                        put("posts_count", 5)
                        put("highest_post_number", 5)
                        putJsonObject("post_stream") {
                            putJsonArray("stream") { add(kotlinx.serialization.json.JsonPrimitive(4001)) }
                            putJsonArray("posts") {
                                add(
                                    buildJsonObject {
                                        put("id", 4001)
                                        put("topic_id", topicId)
                                        put("post_number", 1)
                                        put("user_id", 1)
                                        put("username", "alice")
                                        put("name", "Alice")
                                        put("avatar_template", "/user_avatar/linux.do/alice/{size}/1_2.png")
                                        put("cooked", "<p>第 1 楼的详细讨论内容，用于验证回复跳转和视口定位稳定性。</p>")
                                        put("created_at", "2026-12-11T08:00:00.000Z")
                                    }
                                )
                            }
                        }
                    }.toString()
                }
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    val raw = form?.get("raw").orEmpty()
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 4006,
                        postNumber = 6,
                        raw = raw,
                        replyToPostNumber = null
                    )
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 840) {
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

            // Switch to "只看楼主" filter
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("只看楼主").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithText("只看楼主").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                detailState.posts.size == 1
            }

            // Publish a reply as non-OP user "jedilus" while in ONLY_OP filter mode
            edt { onNodeWithText("回复话题").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("只看楼主后发出的第6楼回复") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            // Filter must reset to ALL (all #1..#5 restored + #6 appended) and #6 must be displayed & highlighted!
            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("post_floor_card_6").fetchSemanticsNodes().isNotEmpty() }
            }
            assertEquals(
                listOf(1, 2, 3, 4, 5, 6),
                detailState.posts.map { it.postNumber },
                "Must restore ALL replies alongside newly published #6 after filter reset"
            )
            edt {
                onNodeWithTag("post_floor_card_6").assertIsDisplayed()
                onNodeWithText("只看楼主后发出的第6楼回复", substring = true).assertIsDisplayed()
                val cardNode = onNodeWithTag("post_floor_card_6").fetchSemanticsNode()
                assertEquals(
                    true,
                    cardNode.config.getOrElseNullable(FloorHighlightedKey) { null },
                    "Newly published floor #6 must be highlighted after resetting ONLY_OP filter"
                )
            }
        }
    }

    @Test
    fun replyingToUserCollapsedFloorForceExpandsInlineRepliesAndPreservesExistingChild() {
        val topicId = 9501
        val summary = makeSummary(topicId, "手动折叠楼中楼后再次回复自动展开验证", postsCount = 4)
        val initialPosts = listOf(
            makePost(topicId = topicId, id = 5001, postNumber = 1),
            makePost(topicId = topicId, id = 5002, postNumber = 2, replyCount = 1),
            makePost(topicId = topicId, id = 5003, postNumber = 3, replyToPostNumber = 2, body = "既有子回复内容"),
            makePost(topicId = topicId, id = 5004, postNumber = 4)
        )
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 4,
            highestPostNumber = 4,
            posts = initialPosts,
            streamIds = listOf(5001, 5002, 5003, 5004),
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    val raw = form?.get("raw").orEmpty()
                    val replyTo = form?.get("reply_to_post_number")?.toIntOrNull()
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 5005,
                        postNumber = 5,
                        raw = raw,
                        replyToPostNumber = replyTo
                    )
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 900) {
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

            // By default #2's inline list starts collapsed (expandFloorRepliesByDefault = false);
            // verify toggle can open/close it, then leave it collapsed before replying.
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("post_child_replies_toggle_2").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                assertTrue(onAllNodesWithTag("post_child_replies_list_2").fetchSemanticsNodes().isEmpty())
                onNodeWithTag("post_child_replies_toggle_2").performClick()
            }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("post_child_replies_list_2").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithTag("post_child_replies_toggle_2").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("post_child_replies_list_2").fetchSemanticsNodes().isEmpty() }
            }

            // Reply to collapsed floor #2
            edt { onNodeWithTag("post_reply_btn_2").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("折叠后再回复的第5楼子回复") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            // Must force-expand #2's inline list, preserve existing #3, AND highlight new #5!
            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("inline_reply_item_5005").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("post_child_replies_list_2").assertIsDisplayed()
                onNodeWithTag("inline_reply_item_5003").assertIsDisplayed()
                onNodeWithTag("inline_reply_item_5005").assertIsDisplayed()
                val newItemNode = onNodeWithTag("inline_reply_item_5005").fetchSemanticsNode()
                assertEquals(
                    true,
                    newItemNode.config.getOrElseNullable(InlineReplyHighlightedKey) { null }
                )
            }
            assertEquals(2, detailState.posts.first { it.postNumber == 2 }.replyCount)
        }
    }

    @Test
    fun jumpingToLastFloorFromMiddleWindowWithWhispersLandsOnTailWithoutMiddleGapYank() {
        val topicId = 9601
        val summary = makeSummary(topicId, "272楼含悄悄话跳转末楼稳定性验证", postsCount = 272)
        // 7 whispers/deleted posts removed from streamIds => streamIds.size (265) < postsCount (272)
        val skippedFloors = setOf(10, 20, 30, 40, 100, 150, 200)
        val streamIds = (1..272).filterNot { it in skippedFloors }.map { 6000 + it }
        assertEquals(265, streamIds.size)
        val initialPosts = (49..68).map { n ->
            makePost(
                topicId = topicId,
                id = 6000 + n,
                postNumber = n,
                body = "中间窗口第 $n 楼内容，用于测试跳转末楼时不会被中间断层反拉回原处。".repeat(3)
            )
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 272,
            highestPostNumber = 272,
            posts = initialPosts,
            streamIds = streamIds,
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, _, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                method.equals("GET", ignoreCase = true) && path == "/t/$topicId/posts.json" -> {
                    val requestedIds = Regex("post_ids(?:%5B%5D|\\[\\])=(\\d+)")
                        .findAll(url)
                        .map { it.groupValues[1].toInt() }
                        .toList()
                    val batch = requestedIds.map { pid ->
                        val pnum = pid - 6000
                        pid to (pnum to "末楼尾窗第 $pnum 楼内容")
                    }
                    200 to buildPostsBatchJson(topicId, batch)
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 680) {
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
                            targetPostNumber = 59,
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

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("/ 272 楼", substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            // Open floor navigator and click "末楼"
            edt { onNodeWithText("/ 272 楼", substring = true).performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("末楼").fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onNodeWithText("末楼").performClick() }

            // Must land on floor #272 and stay there (highlighted, with ZERO middle-gap yank for #69..#88!)
            waitUntil(timeoutMillis = 6_000L) {
                edt { onAllNodesWithTag("post_floor_card_272").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("post_floor_card_272").assertIsDisplayed()
                onNodeWithText("末楼尾窗第 272 楼内容", substring = true).assertIsDisplayed()
                val cardNode = onNodeWithTag("post_floor_card_272").fetchSemanticsNode()
                assertEquals(
                    true,
                    cardNode.config.getOrElseNullable(FloorHighlightedKey) { null },
                    "Landing on 末楼 #272 must highlight floor #272"
                )
            }
            assertTrue(
                requestedUrls.any { it.contains("/t/$topicId/posts.json") && it.contains("6272") },
                "Must use tail streamIds fetch even when streamIds.size < postsCount, requests=$requestedUrls"
            )
            assertFalse(
                requestedUrls.any { it.contains("/t/$topicId/posts.json") && it.contains("6069") },
                "Must NOT fire middle-gap fetch for #69..#88 while jumping to 末楼, requests=$requestedUrls"
            )
        }
    }

    @Test
    fun replyingToFloorWithUnloadedOlderRepliesBackfillsOlderRepliesWhilePreservingFreshReply() {
        val topicId = 9701
        val summary = makeSummary(topicId, "未加载历史楼中楼补拉与读副本防丢失验证", postsCount = 5)
        val initialPosts = (1..5).map { n ->
            makePost(
                topicId = topicId,
                id = 7000 + n,
                postNumber = n,
                replyCount = if (n == 2) 2 else 0
            )
        }
        val initialDetail = TopicDetailModel(
            id = topicId,
            title = summary.title,
            categoryName = summary.categoryName,
            postsCount = 20,
            highestPostNumber = 20,
            posts = initialPosts,
            streamIds = (1..20).map { 7000 + it },
            originalPosterUsername = "alice"
        )
        var detailState by mutableStateOf(initialDetail)
        var publishedReply21 = false

        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requestedUrls += "$method $url"
            val path = URI(url).path
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                method.equals("POST", ignoreCase = true) && path == "/posts.json" -> {
                    val raw = form?.get("raw").orEmpty()
                    val replyTo = form?.get("reply_to_post_number")?.toIntOrNull()
                    publishedReply21 = true
                    200 to buildCreatedPostJson(
                        topicId = topicId,
                        postId = 7021,
                        postNumber = 21,
                        raw = raw,
                        replyToPostNumber = replyTo
                    )
                }
                // Before publish: return transient error so inlineReplyCache[7002].posts stays empty.
                // After publish: simulate Discourse read-replica lag returning ONLY the 2 older
                // replies (#11 and #14) WITHOUT newly published #21 yet!
                method.equals("GET", ignoreCase = true) && path == "/posts/7002/replies.json" -> {
                    if (!publishedReply21) {
                        500 to """{"errors":["temporary error"]}"""
                    } else {
                        200 to buildJsonArray {
                            for ((pid, pnum, body) in listOf(
                                Triple(7011, 11, "既有历史子回复11楼"),
                                Triple(7014, 14, "既有历史子回复14楼")
                            )) {
                                add(
                                    buildJsonObject {
                                        put("id", pid)
                                        put("topic_id", topicId)
                                        put("post_number", pnum)
                                        put("user_id", 200 + pnum)
                                        put("username", "older_$pnum")
                                        put("name", "Older $pnum")
                                        put("avatar_template", "/user_avatar/linux.do/older/{size}/1_2.png")
                                        put("cooked", "<p>$body</p>")
                                        put("created_at", "2026-12-11T07:00:00.000Z")
                                        put("reply_to_post_number", 2)
                                    }
                                )
                            }
                        }.toString()
                    }
                }
                else -> 200 to "{}"
            }
        }

        runDesktopComposeUiTest(width = 720, height = 900) {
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

            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithTag("post_reply_btn_2").fetchSemanticsNodes().isNotEmpty() }
            }
            // Collapse #2 before replying so /posts/7002/replies.json has not yet run, or wait for reply directly
            edt { onNodeWithTag("post_reply_btn_2").performClick() }
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            }
            edt { onAllNodes(hasSetTextAction()).onLast().performTextInput("全新发表的第21楼子回复") }
            waitUntil(timeoutMillis = 5_000L) {
                runCatching {
                    edt { onAllNodesWithContentDescription("发送").onLast().assertIsEnabled() }
                    true
                }.getOrDefault(false)
            }
            LinuxDoRepository.clearTransientRateLimit()
            edt { onAllNodesWithContentDescription("发送").onLast().performClick() }

            // ALL THREE replies must be present & visible: older #11, older #14, AND fresh #21!
            waitUntil(timeoutMillis = 6_000L) {
                edt {
                    onAllNodesWithTag("inline_reply_item_7011").fetchSemanticsNodes().isNotEmpty() &&
                        onAllNodesWithTag("inline_reply_item_7014").fetchSemanticsNodes().isNotEmpty() &&
                        onAllNodesWithTag("inline_reply_item_7021").fetchSemanticsNodes().isNotEmpty()
                }
            }
            edt {
                onNodeWithTag("inline_reply_item_7011").assertIsDisplayed()
                onNodeWithTag("inline_reply_item_7014").assertIsDisplayed()
                onNodeWithTag("inline_reply_item_7021").assertIsDisplayed()
                val freshNode = onNodeWithTag("inline_reply_item_7021").fetchSemanticsNode()
                assertEquals(
                    true,
                    freshNode.config.getOrElseNullable(InlineReplyHighlightedKey) { null }
                )
            }
            assertEquals(3, detailState.posts.first { it.postNumber == 2 }.replyCount)
        }
    }
}
