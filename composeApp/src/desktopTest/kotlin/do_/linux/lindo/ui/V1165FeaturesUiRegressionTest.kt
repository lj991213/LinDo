package do_.linux.lindo.ui

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import coil3.ImageLoader
import coil3.compose.AsyncImagePainter
import coil3.compose.AsyncImagePreviewHandler
import coil3.compose.LocalAsyncImagePreviewHandler
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.connect.UserPresenceService
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.export.PlatformTopicExporter
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicMapInfo
import do_.linux.lindo.core.model.TopicMapLink
import do_.linux.lindo.core.model.TopicMapParticipant
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.util.concurrent.CopyOnWriteArrayList
import javax.swing.SwingUtilities
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class V1165FeaturesUiRegressionTest {

    private var savedCustomization = CommunityCustomization.preferences
    private var savedOnPersist = CommunityCustomization.onPersist

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    @BeforeTest
    fun setUp() {
        savedCustomization = CommunityCustomization.preferences
        savedOnPersist = CommunityCustomization.onPersist
        resetEnv()
    }

    @AfterTest
    fun tearDown() {
        resetEnv()
        CommunityCustomization.onPersist = null
        CommunityCustomization.update(savedCustomization)
        CommunityCustomization.onPersist = savedOnPersist
    }

    private fun resetEnv() {
        CommunityCustomization.onPersist = null
        CommunityCustomization.restore(false, false, null)
        PlatformTopicExporter.saveMarkdown = null
        PlatformTopicExporter.exportPdfViaSystemPrint = null
        ImmersiveReaderShortcutBridge.onToggle = null
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        NetworkPolicyEngine.resetForTesting()
        ScreenTrackEngine.resetSessionState()
        UserPresenceService.setAppForeground(true)
        var safety = 0
        while (BackNavigationBridge.hasActiveInterceptors && safety++ < 20) {
            BackNavigationBridge.dispatchBack()
        }
    }

    @Composable
    private fun TestTheme(content: @Composable () -> Unit) {
        val palette = buildLinDoPalette(false, BrandThemeOption.WARM_ORANGE)
        CompositionLocalProvider(
            LocalPalette provides palette,
            LocalLinDoDarkTheme provides false,
            LocalLinDoAnimations provides false
        ) {
            MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette), content = content)
        }
    }

    @OptIn(coil3.annotation.ExperimentalCoilApi::class)
    @Test
    fun failedSignatureCollapsesUnlessTextRemainsAndLogsOnlyHostAndReason() =
        runDesktopComposeUiTest(width = 430, height = 320) {
            val failures = object : AsyncImagePreviewHandler {
                override suspend fun handle(imageLoader: ImageLoader, request: ImageRequest): AsyncImagePainter.State {
                    if (request.data.toString().endsWith("/good.png")) return fixturePortraits.handle(imageLoader, request)
                    val error = java.net.SocketTimeoutException(request.data.toString())
                    return AsyncImagePainter.State.Error(null, ErrorResult(null, request, error))
                }
            }
            val image = """<img src="https://sig.example.org/private.png?key=secret">"""
            var sig by mutableStateOf(image)
            setContent {
                TestTheme {
                    CompositionLocalProvider(LocalInspectionMode provides true, LocalAsyncImagePreviewHandler provides failures) {
                        val post = PostItemModel(11, 1, 1, "test", cookedHtml = "<p>正文</p>", userSignature = sig)
                        PostSignatureSection(post, false, {})
                    }
                }
            }
            waitForIdle()
            onNodeWithTag("post_signature_1").assertDoesNotExist()
            assertTrue(LinDoDiagnosticLogger.snapshotEntries().any {
                it.tag == "SignatureImage" && it.summary == "签名图片加载失败 · host=sig.example.org reason=timeout" && it.detail == null
            })
            runOnIdle { sig = "我的签名$image" }
            onNodeWithText("我的签名").assertExists()
            onNodeWithContentDescription("个人签名").assertDoesNotExist()
            runOnIdle { sig = """<img src="https://sig.example.org/good.png">""" }
            onNodeWithContentDescription("个人签名").assertExists()
        }

    @Test
    fun topicMapCardRendersBelowFirstPostAndRoutesExpandedLinkClicks() =
        runDesktopComposeUiTest(width = 430, height = 900) {
            val op = TopicUser(1, "neo", "Neo")
            val summary = TopicSummary(501, "话题概览卡回归测试", postsCount = 5, replyCount = 4, views = 1200, likeCount = 42, originalPoster = op)
            val detail = TopicDetailModel(
                id = 501,
                title = summary.title,
                categoryName = "开发调优",
                views = 1200,
                likeCount = 42,
                postsCount = 5,
                posts = listOf(
                    PostItemModel(1001, 1, 1, "neo", "Neo", cookedHtml = "<p>一楼正文内容</p>", createdAtIso = "2026-12-01T10:00:00Z"),
                    PostItemModel(1002, 2, 2, "alice", "Alice", cookedHtml = "<p>二楼回复内容</p>", createdAtIso = "2026-12-02T10:00:00Z")
                ),
                streamIds = listOf(1001, 1002),
                topicMap = TopicMapInfo(
                    createdAt = "2026-12-01T10:00:00Z",
                    lastPostedAt = "2026-12-15T18:00:00Z",
                    participantCount = 2,
                    participants = listOf(
                        TopicMapParticipant(1, "neo", "Neo", "", 3),
                        TopicMapParticipant(2, "alice", "Alice", "", 2)
                    ),
                    links = listOf(
                        TopicMapLink("https://github.com/linux-do/lindo", "Lindo GitHub 仓库", "github.com", clicks = 88, isInternal = false, isAttachment = false)
                    )
                )
            )
            var openedUrl: String? = null
            var inspectedUser: String? = null

            setContent {
                TestTheme {
                    CommunityTopicReaderPane(
                        summary = summary,
                        detail = detail,
                        isAuthorized = false,
                        isLoading = false,
                        enableAnimations = false,
                        showBackButton = false,
                        pauseLiveUpdates = true,
                        onBack = {},
                        onRefresh = {},
                        onDetailUpdated = {},
                        onInspectBadge = {},
                        onInspectUser = { inspectedUser = it },
                        onOpenWebUrl = { openedUrl = it },
                        onRequestLogin = {}
                    )
                }
            }
            waitForIdle()

            onNodeWithTag("lindo_topic_map_card").assertExists()
            onNodeWithText("2026-12-01").assertExists()
            onNodeWithText("2026-12-15").assertExists()
            onNodeWithTag("topic_map_participant_neo").assertExists()
            edt { onNodeWithTag("topic_map_participant_alice").performClick() }
            waitForIdle()
            assertEquals("alice", inspectedUser)

            // Expand popular links and tap link
            onNodeWithTag("topic_map_links_toggle").assertExists()
            edt { onNodeWithTag("topic_map_links_toggle").performClick() }
            waitForIdle()
            onNodeWithText("Lindo GitHub 仓库").assertExists()
            edt { onNodeWithText("Lindo GitHub 仓库").performClick() }
            waitForIdle()
            assertEquals("https://github.com/linux-do/lindo", openedUrl)
        }

    @Test
    fun linearModeSupportsInPlaceParentAndChildReplyExpansionPlusWideMiniTimeline() =
        runDesktopComposeUiTest(width = 980, height = 1100) {
            edt {
                CommunityCustomization.update(
                    CommunityCustomization.preferences.copy(
                        flatPostStreamLayout = true,
                        expandFloorRepliesByDefault = true // Must NOT auto-expand when flatPostStreamLayout is true!
                    )
                )
            }
            val postRequests = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
                if ("/posts/" in url || "/t/601/" in url) {
                    postRequests.add(url to headers)
                }
                when {
                    "/posts/2002/replies.json" in url -> {
                        200 to """[{"id":2003,"username":"bob","name":"Bob","avatar_template":"/user_avatar/linux.do/bob/{size}/3.png","created_at":"2026-12-03T08:00:00Z","cooked":"<p>三楼回复二楼</p>","post_number":3,"topic_id":601,"user_id":3}]"""
                    }
                    "/posts/by_number/601/9.json" in url -> {
                        200 to """{"id":2009,"username":"dave","name":"Dave","avatar_template":"/user_avatar/linux.do/dave/{size}/9.png","created_at":"2026-12-04T08:00:00Z","cooked":"<p>九楼未预载父楼内容</p>","post_number":9,"topic_id":601,"user_id":9}"""
                    }
                    else -> 200 to "[]"
                }
            }

            val op = TopicUser(1, "neo", "Neo", "/user_avatar/linux.do/neo/{size}/1.png")
            val summary = TopicSummary(601, "线性平铺双向原地展开测试", postsCount = 10, replyCount = 9, originalPoster = op)
            val p1 = PostItemModel(
                id = 2001,
                postNumber = 1,
                userId = 1,
                username = "neo",
                displayName = "Neo",
                avatarTemplate = "/user_avatar/linux.do/neo/{size}/1.png",
                cookedHtml = "<p>一楼主楼原文</p>",
                createdAtIso = "2026-12-01T08:00:00Z"
            )
            val p2 = PostItemModel(
                id = 2002,
                postNumber = 2,
                userId = 2,
                username = "alice",
                displayName = "Alice",
                avatarTemplate = "/user_avatar/linux.do/alice/{size}/2.png",
                cookedHtml = "<p>二楼独立观点</p>",
                replyCount = 1,
                topicId = 601,
                createdAtIso = "2026-12-02T08:00:00Z"
            )
            val p3 = PostItemModel(
                id = 2003,
                postNumber = 3,
                userId = 3,
                username = "bob",
                displayName = "Bob",
                avatarTemplate = "/user_avatar/linux.do/bob/{size}/3.png",
                cookedHtml = "<p>三楼回复二楼</p>",
                replyToPostNumber = 2,
                replyToUsername = "alice",
                replyToDisplayName = "Alice",
                topicId = 601,
                createdAtIso = "2026-12-03T08:00:00Z"
            )
            val p4 = PostItemModel(
                id = 2004,
                postNumber = 4,
                userId = 4,
                username = "erin",
                displayName = "Erin",
                avatarTemplate = "/user_avatar/linux.do/erin/{size}/4.png",
                cookedHtml = "<p>四楼回复未加载的九楼</p>",
                replyToPostNumber = 9,
                replyToUsername = "dave",
                replyToDisplayName = "Dave",
                topicId = 601,
                createdAtIso = "2026-12-05T08:00:00Z"
            )
            val detail = TopicDetailModel(
                id = 601,
                title = summary.title,
                categoryName = "技术讨论",
                postsCount = 10,
                posts = listOf(p1, p2, p3, p4),
                streamIds = listOf(2001, 2002, 2003, 2004)
            )

            setContent {
                TestTheme {
                    CommunityTopicReaderPane(
                        summary = summary,
                        detail = detail,
                        isAuthorized = false,
                        isLoading = false,
                        enableAnimations = false,
                        showBackButton = false,
                        pauseLiveUpdates = true,
                        onBack = {},
                        onRefresh = {},
                        onDetailUpdated = {},
                        onInspectBadge = {},
                        onInspectUser = {},
                        onRequestLogin = {}
                    )
                }
            }
            waitForIdle()

            // 1. Wide-screen (>= 820.dp) mini timeline pill renders alongside floor scrubber
            onNodeWithTag("reader_mini_timeline").assertExists()

            // 2. Child replies on #2 are NOT auto-expanded in linear mode, but collapsed toggle exists
            onAllNodesWithTag("post_child_replies_list_2").assertCountEquals(0)
            onNodeWithTag("post_child_replies_toggle_2").assertExists()

            // Tapping "1 条回复 ⌄" expands direct child replies in place on demand
            edt { onNodeWithTag("post_child_replies_toggle_2").performClick() }
            waitForIdle()
            onNodeWithTag("post_child_replies_list_2").assertExists()

            // 3. Upward in-place parent post expander on #3 ("↩ @alice #2") expands inline card directly above #3 with 0 parent-fetch requests
            postRequests.clear()
            onAllNodesWithTag("linear_parent_preview_card_3").assertCountEquals(0)
            edt { onNodeWithTag("linear_parent_reply_badge_3").performScrollTo() }
            waitForIdle()
            onNodeWithTag("linear_parent_reply_badge_3").assertExists()
            edt { onNodeWithTag("linear_parent_reply_badge_3").performClick() }
            waitForIdle()
            onNodeWithTag("linear_parent_preview_card_3").assertExists()
            onNodeWithTag("linear_parent_jump_btn_3").assertExists()
            assertEquals(
                0,
                postRequests.count { "/posts/by_number/" in it.first },
                "Loaded parent post must resolve in place with 0 network requests"
            )

            // Collapse #2 child replies & #3 parent preview first so #4 is composed in viewport
            edt {
                onNodeWithTag("post_child_replies_toggle_2").performClick()
                onNodeWithTag("linear_parent_reply_badge_3").performClick()
            }
            waitForIdle()

            // 4. Unloaded parent post on #4 ("↩ @dave #9") fetches single post once with Discourse-Background: true
            edt { onNodeWithTag("linear_parent_reply_badge_4").performScrollTo() }
            waitForIdle()
            onNodeWithTag("linear_parent_reply_badge_4").assertExists()
            edt { onNodeWithTag("linear_parent_reply_badge_4").performClick() }
            waitUntil(timeoutMillis = 3_000L) {
                postRequests.any { "/posts/by_number/601/9.json" in it.first }
            }
            waitForIdle()
            val unloadedFetch = postRequests.first { "/posts/by_number/601/9.json" in it.first }
            assertEquals("true", unloadedFetch.second["Discourse-Background"])
            onNodeWithTag("linear_parent_preview_card_4").assertExists()
            onNodeWithText("九楼未预载父楼内容", substring = true).assertExists()
        }

    @Test
    fun immersiveReaderControlsTopicExportSheetAndJumpToCommentsPillWorkCleanly() =
        runDesktopComposeUiTest(width = 960, height = 860) {
            var exportedFileName: String? = null
            var exportedMarkdown: String? = null
            PlatformTopicExporter.saveMarkdown = { name, md, cb ->
                exportedFileName = name
                exportedMarkdown = md
                cb(true, "已保存 $name")
            }

            val op = TopicUser(1, "neo", "Neo")
            val summary = TopicSummary(701, "沉浸阅读与导出测试", postsCount = 8, replyCount = 7, originalPoster = op)
            val posts = (1..8).map { floor ->
                PostItemModel(
                    id = 7000 + floor,
                    postNumber = floor,
                    userId = if (floor == 1) 1 else 2,
                    username = if (floor == 1) "neo" else "reader_$floor",
                    cookedHtml = "<p>第 $floor 楼详细正文段落，用于验证沉浸阅读、直达评论与本地导出。</p>".repeat(3),
                    userSignature = if (floor == 1) "<p>个人签名档小尾巴</p>" else null
                )
            }
            val detail = TopicDetailModel(
                id = 701,
                title = summary.title,
                categoryName = "开发调优",
                postsCount = 8,
                posts = posts,
                streamIds = posts.map { it.id }
            )

            setContent {
                TestTheme {
                    CommunityTopicReaderPane(
                        summary = summary,
                        detail = detail,
                        isAuthorized = false,
                        isLoading = false,
                        enableAnimations = false,
                        showBackButton = false,
                        pauseLiveUpdates = true,
                        onBack = {},
                        onRefresh = {},
                        onDetailUpdated = {},
                        onInspectBadge = {},
                        onInspectUser = {},
                        onRequestLogin = {}
                    )
                }
            }
            waitForIdle()

            // 1. Signature visible initially; "↓ 直达评论" pill visible on #1
            onNodeWithTag("post_signature_1").assertExists()
            onNodeWithTag("jump_to_first_comment_pill").assertExists()

            // 2. Toggle Immersive Reader via Ctrl+Alt+R bridge -> hides signature and shows active bar
            edt { ImmersiveReaderShortcutBridge.onToggle?.invoke() }
            waitForIdle()
            onNodeWithTag("immersive_reader_active_bar").assertExists()
            onAllNodesWithTag("post_signature_1").assertCountEquals(0)

            // 3. Open typography settings sheet and customize serif + A+ + narrow + sepia
            edt { onNodeWithTag("immersive_reader_settings_trigger").performClick() }
            waitForIdle()
            onNodeWithTag("immersive_reader_settings_sheet").assertExists()
            edt {
                onNodeWithTag("reader_font_family_serif").performClick()
                onNodeWithTag("reader_font_step_inc").performClick()
                onNodeWithTag("reader_width_narrow").performClick()
                onNodeWithTag("reader_paper_sepia").performClick()
            }
            waitForIdle()
            assertEquals("serif", CommunityCustomization.preferences.readerFontFamily)
            assertEquals(1, CommunityCustomization.preferences.readerFontStep)
            assertEquals("narrow", CommunityCustomization.preferences.readerWidthMode)
            assertEquals("sepia", CommunityCustomization.preferences.readerPaperMode)
            edt { onNodeWithText("完成").performClick() }
            waitForIdle()

            // Exit immersive mode -> signature returns
            edt { onNodeWithTag("immersive_reader_exit_btn").performClick() }
            waitForIdle()
            onNodeWithTag("post_signature_1").assertExists()

            // 4. Open top "⋯" strip -> tap "导出" -> select FIRST_POST_ONLY -> export .md
            edt { onNodeWithContentDescription(LinDoReaderCopy.MORE_ACTIONS_DESC.text).performClick() }
            waitForIdle()
            onNodeWithTag("immersive_reader_trigger").assertExists()
            onNodeWithTag("topic_export_trigger").assertExists()
            edt { onNodeWithTag("topic_export_trigger").performClick() }
            waitForIdle()

            onNodeWithTag("topic_export_sheet").assertExists()
            edt { onNodeWithTag("topic_export_scope_first_post_only").performClick() }
            waitForIdle()
            edt { onNodeWithTag("topic_export_confirm_btn").performClick() }
            waitForIdle()
            assertEquals("沉浸阅读与导出测试-701.md", exportedFileName)
            assertTrue(exportedMarkdown.orEmpty().contains("导出范围：当前已加载 1 层（#1–#1 / 全帖共 8 层）"))

            // 5. Tap "↓ 直达评论" pill -> jumps to #2 and exposes "返回 1 楼"
            edt { onNodeWithTag("jump_to_first_comment_pill").performClick() }
            waitUntil(timeoutMillis = 3_000L) {
                onAllNodesWithText(LinDoReaderCopy.RETURN_TO_FLOOR.format(1)).fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithText(LinDoReaderCopy.RETURN_TO_FLOOR.format(1)).assertExists()
        }

    @Test
    fun customTopRangeFiresZeroRequestsUntilApplyTappedAndSupportsQuarterlyAndGuestGuard() =
        runDesktopComposeUiTest(width = 460, height = 780) {
            val appliedConfigs = mutableListOf<CustomTopRangeConfig>()
            var selectedPeriod by mutableStateOf(TopPeriodFilter.DAILY)
            var authorized by mutableStateOf(true)
            var loginRequested = false

            setContent {
                TestTheme {
                    CommunityHomeFeedPane(
                        topics = listOf(TopicSummary(1, "示例热帖", originalPoster = TopicUser(1, "neo"))),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = null,
                        currentSort = FeedSortFilter.TOP,
                        currentTopPeriod = selectedPeriod,
                        customTopRangeConfig = appliedConfigs.lastOrNull(),
                        onApplyCustomTopRange = { appliedConfigs.add(it) },
                        searchQuery = "",
                        isLoading = false,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = authorized,
                        currentUser = null,
                        onRequestLogin = { loginRequested = true },
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = {},
                        onSelectSort = {},
                        onSelectTopPeriod = { selectedPeriod = it },
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }
            waitForIdle()

            // "本季" and "自定义" chips both render in TOP period strip
            onNodeWithTag("top_period_chip_quarterly").assertExists()
            onNodeWithTag("top_period_chip_custom").assertExists()

            // Selecting "自定义" opens CustomTopRangeBar with 0 requests dispatched
            edt { onNodeWithTag("top_period_chip_custom").performClick() }
            waitForIdle()
            onNodeWithTag("custom_top_range_panel").assertExists()
            assertEquals(0, appliedConfigs.size, "Opening custom range or editing controls must fire 0 requests before 应用")

            // Switching preset & sort pills still fires 0 requests until 应用 is tapped
            edt {
                onNodeWithTag("custom_top_preset_7d").performClick()
                onNodeWithTag("custom_top_sort_views").performClick()
            }
            waitForIdle()
            assertEquals(0, appliedConfigs.size)

            // Tapping 应用 dispatches exact config once
            edt { onNodeWithTag("custom_top_apply_btn").performClick() }
            waitForIdle()
            assertEquals(1, appliedConfigs.size)
            assertEquals(CustomTopSortOrder.VIEWS, appliedConfigs.single().orderBy)

            // Guest guard shows login button instead of range query form
            edt { authorized = false }
            waitForIdle()
            onNodeWithTag("custom_top_guest_login_btn").assertExists()
            edt { onNodeWithTag("custom_top_guest_login_btn").performClick() }
            waitForIdle()
            assertTrue(loginRequested)
        }

    @Test
    fun mobileIntegratedFloorCapsuleReachesTopAndBottomInOneTapAndRecoveryFooterHidesSystemSwitchWithoutVpn() =
        runDesktopComposeUiTest(width = 390, height = 780) {
            val prevRuntime = isAndroidRuntimeOverrideForTest
            try {
                isAndroidRuntimeOverrideForTest = true
                val op = TopicUser(1, "op_author", "楼主")
                val posts = (1..12).map { floor ->
                    PostItemModel(
                        id = 9000 + floor,
                        postNumber = floor,
                        userId = if (floor == 1) 1 else floor,
                        username = if (floor == 1) "op_author" else "user_$floor",
                        displayName = "用户 $floor",
                        createdAtText = "${floor}m",
                        cookedHtml = "<p>这是第 $floor 楼的测试内容段落，用于验证移动端 48dp 首末楼一体化胶囊一键直达。</p>".repeat(4)
                    )
                }
                val summary = TopicSummary(
                    id = 709,
                    title = "移动端首末楼胶囊测试",
                    postsCount = 12,
                    replyCount = 11,
                    originalPoster = op
                )
                val detail = TopicDetailModel(
                    id = 709,
                    title = summary.title,
                    categoryName = "开发调优",
                    categoryColorHex = "0E76BD",
                    views = 100,
                    likeCount = 10,
                    postsCount = 12,
                    streamIds = posts.map { it.id },
                    posts = posts
                )
                var vpnPresent by mutableStateOf(false)
                setContent {
                    TestTheme {
                        androidx.compose.foundation.layout.Column {
                            VerificationRecoveryFooter(
                                onReload = {},
                                echDirectActive = true,
                                vpnActive = vpnPresent,
                                onSwitchToSystemNetwork = {}
                            )
                            androidx.compose.foundation.layout.Box(modifier = androidx.compose.ui.Modifier.weight(1f)) {
                                CommunityTopicReaderPane(
                                    summary = summary,
                                    detail = detail,
                                    isAuthorized = false,
                                    isLoading = false,
                                    enableAnimations = false,
                                    showBackButton = false,
                                    pauseLiveUpdates = true,
                                    onBack = {},
                                    onRefresh = {},
                                    onDetailUpdated = {},
                                    onInspectBadge = {},
                                    onInspectUser = {},
                                    onRequestLogin = {}
                                )
                            }
                        }
                    }
                }
                waitForIdle()

                // 1. Without VPN/proxy, "切换系统网络" button is hidden so domestic direct users never blackhole themselves
                onAllNodesWithTag(VerificationModalTestTags.RECOVERY_SWITCH_NETWORK_BUTTON).assertCountEquals(0)
                edt { vpnPresent = true }
                waitForIdle()
                onNodeWithTag(VerificationModalTestTags.RECOVERY_SWITCH_NETWORK_BUTTON).assertExists()

                // 2. Integrated 3-segment mobile floor capsule renders without piling extra pills;
                // tapping right wing `⤓` jumps straight to last floor (#12), then tapping left wing `⤒` jumps straight back to #1
                onNodeWithTag("reader_floor_capsule").assertExists()
                onNodeWithTag("reader_quick_back_to_top_btn").assertExists()
                onNodeWithTag("reader_floor_counter_center").assertExists()
                onNodeWithTag("reader_quick_jump_to_bottom_btn").assertExists()

                edt { onNodeWithTag("reader_quick_jump_to_bottom_btn").performClick() }
                waitUntil(timeoutMillis = 3_000L) {
                    onAllNodesWithText("12 / 12 楼").fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithText("12 / 12 楼").assertExists()

                edt { onNodeWithTag("reader_quick_back_to_top_btn").performClick() }
                waitUntil(timeoutMillis = 3_000L) {
                    onAllNodesWithText("1 / 12 楼").fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithText("1 / 12 楼").assertExists()
            } finally {
                isAndroidRuntimeOverrideForTest = prevRuntime
            }
        }
}
