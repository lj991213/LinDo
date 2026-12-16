package do_.linux.lindo.ui

import androidx.compose.ui.test.*
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.copy.LinDoAuthCopy
import do_.linux.lindo.core.copy.LinDoNetworkCopy
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.connect.UserPresenceService
import do_.linux.lindo.core.network.AuthenticatedUserProfile
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.QrLoginManager
import do_.linux.lindo.core.network.SavedAccounts
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.net.URI
import java.net.URLEncoder
import java.security.KeyFactory
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.swing.SwingUtilities
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * End-to-end UI regression tests for:
 * 1. Unified guest login flow (`GuestLoginGuideSheet` across Home / TopicReader / Messages / Profile / Expired session / Account Management with 0 saved accounts).
 * 2. Mobile <-> Desktop QR login parity (logged-in QR generation from Profile & Account Management, mode switching between Generate and Scan/Token, guest direct redeem mode).
 * 3. Android foldable wide-screen feed collapse (reader header toggle and back navigation restore).
 */
@OptIn(ExperimentalTestApi::class)
class LoginQrAndFoldableSplitRegressionTest {

    private val openedWebUrls = CopyOnWriteArrayList<String>()
    private var fixtureLength = 1

    @BeforeTest
    fun setUp() {
        resetGlobals()
        openedWebUrls.clear()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, formParams, _ ->
            handleHttp(url, method, formParams)
        }
        PlatformWebLoginHost.webLoginRenderer = { url, dismiss, _, _ ->
            androidx.compose.runtime.LaunchedEffect(url) { openedWebUrls.add(url) }
            androidx.compose.material3.TextButton(onClick = dismiss) {
                androidx.compose.material3.Text("测试关闭内嵌网页")
            }
        }
    }

    @AfterTest
    fun tearDown() {
        resetGlobals()
        openedWebUrls.clear()
    }

    private fun resetGlobals() {
        GuestStartup.persist = null
        GuestStartup.choice = GuestChoice.WELCOME
        GuestStartup.deferred = false
        isAndroidRuntimeOverrideForTest = null
        PlatformQrScanner.scannerContent = null
        PlatformQrScanner.pickImageAndDecodeQr = null
        SavedAccounts.resetForTest()
        QrLoginManager.resetForTest()
        PlatformWebLoginHost.webLoginRenderer = null
        // A previous test may have left an in-flight connection check or a retained verification.
        PlatformSessionRecovery.forumConnection.reset()
        PlatformSessionRecovery.checkForumConnection = null
        PlatformSessionRecovery.preferredVerifyPageUrl = null
        PlatformSessionRecovery.openEmbeddedVerifyModal = null
        PlatformSessionRecovery.onSilentVerifyPassed = null
        do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidEnabled = false
        do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidVerifying = false
        do_.linux.lindo.core.network.NetworkPolicyEngine.resetForTesting()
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
        UserApiKeyAuthManager.onPersistPendingKey = null
        UserApiKeyAuthManager.onPersistQrClientId = null
        UserApiKeyAuthManager.onPersistWideSplit = null
        UserApiKeyAuthManager.onPersistSplitFraction = null
        UserApiKeyAuthManager.uiWideSplitEnabled = true
        UserApiKeyAuthManager.uiSplitFraction = 0.5f
        UserApiKeyAuthManager.uiHomeSearchExpanded = false
        UserApiKeyAuthManager.uiDarkTheme = false
        UserApiKeyAuthManager.uiEnableAnimations = false
        UserApiKeyAuthManager.clearExpiredSessionNotice()
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        ScreenTrackEngine.resetSessionState()
        UserPresenceService.setAppForeground(true)

        var safety = 0
        while (BackNavigationBridge.hasActiveInterceptors && safety++ < 20) {
            BackNavigationBridge.dispatchBack()
        }
        BackNavigationBridge.canGoBack = false
        BackNavigationBridge.onBack = null
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun ComposeUiTest.waitForText(text: String, substring: Boolean = false, timeoutMillis: Long = 15_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }
        }
    }

    private fun ComposeUiTest.waitForTextGone(text: String, substring: Boolean = false, timeoutMillis: Long = 15_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isEmpty() }
        }
    }

    private fun ComposeUiTest.waitForContentDescription(description: String, timeoutMillis: Long = 15_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithContentDescription(description).fetchSemanticsNodes().isNotEmpty() }
        }
    }

    private fun ComposeUiTest.assertGuideSheetWithThreeOptionsAndDismiss() {
        waitForText("使用 Linuxdo 登录")
        edt {
            onAllNodesWithText("使用 Linuxdo 登录").onLast().assertIsDisplayed()
            onAllNodesWithText("应用内网页登录").assertCountEquals(0)
            onAllNodesWithText("浏览器授权").onLast().assertIsDisplayed()
            onAllNodesWithText("扫码 / 口令登录").onLast().assertIsDisplayed()
            onAllNodesWithText("Passkey", substring = true, ignoreCase = true).assertCountEquals(0)
            onAllNodesWithText("手动登录", substring = true).assertCountEquals(0)
            onAllNodesWithText("cURL", substring = true, ignoreCase = true).assertCountEquals(0)
        }
        assertTrue(openedWebUrls.isEmpty(), "Generic guest login trigger must open GuideSheet first, not WebView directly")
        edt { onAllNodesWithText("继续以游客浏览").onLast().performClick() }
        waitForTextGone("继续以游客浏览")
    }

    @Test
    fun rememberedGuestReentersOnceWithoutSessionChecks() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            val calls = CopyOnWriteArrayList<String>()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
                calls.add(url)
                handleHttp(url, method, form)
            }
            isAndroidRuntimeOverrideForTest = true
            val boot = androidx.compose.runtime.mutableIntStateOf(0)
            var stored = GuestChoice.WELCOME
            GuestStartup.persist = { stored = it }
            setContent { androidx.compose.runtime.key(boot.intValue) { LinDoApp(systemAnimationsEnabled = false) } }
            waitForText("先逛逛")
            edt {
                onNodeWithText("下次打开直接看帖").performClick()
                onNodeWithText("先逛逛").performClick()
            }
            waitForText("折叠屏沉浸阅读测试主帖")
            assertEquals(GuestChoice.BROWSE, stored)
            assertEquals(1, calls.count { it.contains("/latest.json") })
            calls.clear()
            edt { boot.intValue++ }
            waitForIdle()
            waitForText("折叠屏沉浸阅读测试主帖")
            edt {
                onAllNodesWithText("先逛逛").assertCountEquals(0)
                onNodeWithText("消息").performClick()
            }
            waitForText("去登录")
            assertTrue(calls.none { it.contains("/session/") || it.contains("/notifications") || it.contains("/chat/") }, calls.toString())
            assertTrue(calls.count { it.contains("/latest.json") } <= 1)
        }

    @Test
    fun guestDoesNotStartWhileCredentialsUnavailableOrTurn429IntoLogin() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            val calls = CopyOnWriteArrayList<String>()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                calls.add(url)
                429 to """{"errors":["busy"]}"""
            }
            GuestStartup.choice = GuestChoice.BROWSE
            GuestStartup.deferred = true
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("暂时无法读取账号", substring = true)
            assertTrue(calls.isEmpty(), calls.toString())
            edt { GuestStartup.deferred = false }
            waitUntil(timeoutMillis = 5000L) { calls.any { it.contains("/latest.json") } }
            waitForIdle()
            assertEquals(1, calls.count { it.contains("/latest.json") })
            assertTrue(calls.none { it.contains("/session/") || it.contains("/notifications") || it.contains("/chat/") })
            assertTrue(openedWebUrls.isEmpty())
            assertEquals(GuestChoice.BROWSE, GuestStartup.choice)
            edt { onAllNodesWithText("先逛逛").assertCountEquals(0) }
        }

    @Test
    fun guestFloorReplyReturnsToEditorOnlyAfterSignIn() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            GuestStartup.choice = GuestChoice.BROWSE
            val requests = CopyOnWriteArrayList<String>()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
                requests.add("$method $url")
                handleHttp(url, method, form)
            }
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt { onNodeWithText("折叠屏沉浸阅读测试主帖").performClick() }
            waitForContentDescription("登录后参与回复")
            assertTrue(requests.none { it.contains("track_visit=true") }, requests.toString())
            edt { onNodeWithTag("post_reply_btn_2").performScrollTo().performClick() }
            waitForText("登录后回复 2 楼")
            edt { onNodeWithText("继续以游客浏览").performClick() }
            waitForTextGone("登录后回复 2 楼")
            edt { onNodeWithTag("post_reply_btn_2").performClick() }
            waitForText("登录后回复 2 楼")
            edt { UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            ) }
            waitForContentDescription("发送")
            assertTrue(requests.none { it.startsWith("POST ") && it.contains("/posts") }, requests.toString())
            assertEquals(GuestChoice.WELCOME, GuestStartup.choice)
        }

    @Test
    fun allGenericGuestLoginEntriesOpenGuideSheetWhileQrShortcutOpensScanDirectly() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("使用 Linuxdo 登录")
            edt { onNodeWithText("先逛逛").performClick() }
            waitForText("折叠屏沉浸阅读测试主帖")

            // 1. Home top-bar "登录"
            edt { onNodeWithText("登录").performClick() }
            assertGuideSheetWithThreeOptionsAndDismiss()

            // 2. Floating topic reply button
            edt { onNodeWithText("折叠屏沉浸阅读测试主帖").performClick() }
            waitForContentDescription("登录后参与回复")
            edt {
                onAllNodesWithText("登录后参与回复").assertCountEquals(0)
                onNodeWithContentDescription("登录后参与回复").performClick()
            }
            assertGuideSheetWithThreeOptionsAndDismiss()
            edt { onNodeWithContentDescription("返回").performClick() }
            waitForText("消息")

            // 3. Messages tab "去登录"
            edt { onNodeWithText("消息").performClick() }
            waitForText("去登录")
            edt { onNodeWithText("去登录").performClick() }
            assertGuideSheetWithThreeOptionsAndDismiss()

            // 4. Profile top "登录"
            edt { onNodeWithText("我的").performClick() }
            waitForText("登录")
            edt { onNodeWithText("登录").performClick() }
            assertGuideSheetWithThreeOptionsAndDismiss()

            // 5. Profile "账号管理" with 0 saved accounts -> opens GuideSheet
            edt { onAllNodes(hasScrollToIndexAction()).onFirst().performScrollToIndex(1) }
            waitForText("账号管理")
            edt { onNodeWithText("账号管理").performScrollTo().performClick() }
            assertGuideSheetWithThreeOptionsAndDismiss()

            // 6. Explicit Profile QR shortcut ("登录二维码" / "扫码 / 口令登录") jumps directly to redeem mode
            waitForText("登录二维码")
            edt { onNodeWithText("登录二维码").performScrollTo().performClick() }
            waitForText("粘贴口令")
            edt {
                onNodeWithText("确认登录").assertIsDisplayed()
                onAllNodesWithText("生成登录码").assertCountEquals(0)
            }
            assertTrue(openedWebUrls.isEmpty())
            edt { onNodeWithContentDescription("返回").performClick() }
            waitForTextGone("确认登录")
        }

    @Test
    fun expiredSessionPromptOpensUnifiedLoginGuideSheet() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")

            edt { UserApiKeyAuthManager.handleServerAuthInvalidated() }
            waitForText("登录已过期")
            edt { onNodeWithText("重新登录").performClick() }
            waitForText("重新登录 LINUX DO")
            assertGuideSheetWithThreeOptionsAndDismiss()
        }

    @Test
    fun loggedInUserCanGenerateQrAndSwitchModesFromProfileAndAccountSettings() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")

            // Entry 1: Profile -> 登录二维码
            edt { onNodeWithText("我的").performClick() }
            waitForText("@lucas")
            edt { onAllNodes(hasScrollToIndexAction()).onFirst().performScrollToIndex(1) }
            waitForText("登录二维码")
            edt { onNodeWithText("登录二维码").performScrollTo().performClick() }

            waitForContentDescription("Lindo 跨设备登录二维码")
            edt {
                onAllNodesWithText("生成登录码").onLast().assertIsDisplayed()
                onNodeWithText("扫码 / 口令").assertIsDisplayed()
                onNodeWithText("复制登录口令").assertIsDisplayed()
                onNodeWithText("重新生成").assertIsDisplayed()
                onNodeWithText("复制登录口令").performClick()
            }
            waitForText("已复制口令")

            // Switch to Scan / Token mode inside unified sheet
            edt { onNodeWithText("扫码 / 口令").performClick() }
            waitForText("粘贴口令")
            edt { onNodeWithText("确认登录").assertIsDisplayed() }
            // Switch back to Generate mode cleanly
            edt { onAllNodesWithText("生成登录码").onLast().performClick() }
            waitForContentDescription("Lindo 跨设备登录二维码")
            edt { onNodeWithContentDescription("返回").performClick() }
            waitForTextGone("重新生成")

            // Entry 2: Account Management -> 登录二维码
            edt { onNodeWithText("账号管理").performScrollTo().performClick() }
            waitForText("添加账号")
            waitForText("扫码或复制口令登录其他设备")
            edt { onAllNodesWithText("登录二维码").onLast().performScrollTo().performClick() }
            waitForContentDescription("Lindo 跨设备登录二维码")
        }

    @Test
    fun qrGenerationOffersInPlaceVerificationAndKeepsThePageOnCancelOrSuccess() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            val attempts = java.util.concurrent.atomic.AtomicInteger()
            val allowGeneration = java.util.concurrent.atomic.AtomicBoolean(false)
            val baseExecutor = UserApiKeyAuthManager.webViewHttpExecutor!!
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, formParams, headers ->
                if (URI(url).path == "/user-api-key.json" && method == "POST") {
                    attempts.incrementAndGet()
                    if (!allowGeneration.get()) 403 to "<html><title>Just a moment...</title></html>"
                    else baseExecutor(url, method, formParams, headers)
                } else baseExecutor(url, method, formParams, headers)
            }
            PlatformWebLoginHost.webLoginRenderer = { url, _, onSuccess, _ ->
                androidx.compose.runtime.LaunchedEffect(url) { openedWebUrls.add(url) }
                androidx.compose.material3.TextButton(onClick = onSuccess) {
                    androidx.compose.material3.Text("测试完成站点验证")
                }
            }
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt { onNodeWithText("我的").performClick() }
            waitForText("@lucas")
            edt { onAllNodes(hasScrollToIndexAction()).onFirst().performScrollToIndex(1) }
            waitForText("登录二维码")
            edt { onNodeWithText("登录二维码").performScrollTo().performClick() }
            waitForText("需要先完成站点安全确认后才能生成登录二维码")
            val attemptsBeforeVerify = attempts.get()
            assertTrue(attemptsBeforeVerify > 0)
            assertTrue(openedWebUrls.isEmpty())

            edt { onAllNodesWithText("去验证").onLast().performScrollTo().performClick() }
            waitForText("测试完成站点验证")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForTextGone("测试完成站点验证")
            edt { onAllNodesWithText("去验证").onLast().performScrollTo().performClick() }
            waitForText("测试完成站点验证")
            allowGeneration.set(true)
            edt { onNodeWithText("测试完成站点验证").performClick() }
            waitForTextGone("需要先完成站点安全确认后才能生成登录二维码")
            assertEquals(List(2) { "https://linux.do/challenge#lindo-verify" }, openedWebUrls.toList())
            assertEquals(attemptsBeforeVerify, attempts.get())
            edt { onAllNodesWithText("生成登录码").onLast().performScrollTo().performClick() }
            waitForContentDescription("Lindo 跨设备登录二维码")
            assertEquals(attemptsBeforeVerify + 1, attempts.get())
        }

    @Test
    fun androidFoldableUsesOneHeaderToggleAndBackRestoresList() =
        runDesktopComposeUiTest(width = 760, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("先逛逛")
            edt { onNodeWithText("先逛逛").performClick() }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt { onNodeWithText("折叠屏沉浸阅读测试主帖").performClick() }
            waitForContentDescription("登录后参与回复")
            edt {
                onAllNodesWithContentDescription("收起侧边话题列表").assertCountEquals(0)
                onNodeWithContentDescription("收起话题列表").performClick()
            }
            waitForContentDescription("展开话题列表")
            edt { onNodeWithContentDescription("展开话题列表").performClick() }
            waitForContentDescription("收起话题列表")
            edt { onNodeWithContentDescription("收起话题列表").performClick() }
            waitForContentDescription("展开话题列表")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForContentDescription("收起话题列表")
        }

    @Test
    fun androidReaderPencilOpensReplyComposerAndFloorCounterOpensNavigator() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt { onNodeWithText("折叠屏沉浸阅读测试主帖").performClick() }
            waitForContentDescription("回复话题")
            edt {
                onAllNodesWithText("回复话题").assertCountEquals(0)
                onAllNodesWithTag("main_navigation_bar").assertCountEquals(0)
                onNodeWithText(" / 2 楼", substring = true).performClick()
            }
            waitForContentDescription("关闭楼层导航")
            edt {
                onNodeWithContentDescription("关闭楼层导航").performClick()
                onNodeWithContentDescription("回复话题").performClick()
            }
            waitForContentDescription("发送")
        }

    @Test
    fun phoneCanTapLastFeedTopicAndFinalFloor() = verifyEndOfLists(width = 390, height = 760, split = false)

    @Test
    fun unfoldedPhoneCanTapLastFeedTopicAndFinalFloor() = verifyEndOfLists(width = 700, height = 740, split = true)

    @Test
    fun tabletPinnedTopicsOpenFromFeedAndStayInLeftPane() = checkSplitPins(1150, 720, 0.40f)

    @Test
    fun foldablePinnedTopicsOpenFromFeedAndStayInLeftPane() = checkSplitPins(680, 760, 0.38f)

    private fun checkSplitPins(width: Int, height: Int, fraction: Float) =
        runDesktopComposeUiTest(width = width, height = height) {
            isAndroidRuntimeOverrideForTest = true
            UserApiKeyAuthManager.uiSplitFraction = fraction
            val pins = do_.linux.lindo.core.site.PinnedTopicsStore
            pins.resetForTest()
            try {
                UserApiKeyAuthManager.onSessionAuthenticated(
                    AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                    rawCookies = "_t=valid_session_cookie"
                )
                setContent { LinDoApp(systemAnimationsEnabled = false) }
                waitForText("折叠屏沉浸阅读测试主帖")
                edt {
                    onNodeWithTag("home_top_pinned_topics_btn").assertIsDisplayed()
                    onNodeWithTag("side_rail_pin_btn").assertDoesNotExist()
                    onAllNodesWithText("折叠屏沉浸阅读测试主帖").onFirst().performClick()
                }
                waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
                edt { onNodeWithTag("reader_pin_btn").assertIsDisplayed().performClick() }
                waitForIdle()
                edt {
                    onNodeWithTag("home_top_pinned_topics_dot").assertIsDisplayed()
                    onNodeWithTag("home_top_pinned_topics_btn").performTouchInput { click() }
                }
                waitForIdle()
                edt {
                    val feed = onNodeWithTag("wide_feed_pane_container").fetchSemanticsNode().boundsInRoot
                    val drawer = onNodeWithTag("pinned_topics_drawer").fetchSemanticsNode().boundsInRoot
                    assertEquals(feed.left, drawer.left, 1f)
                    assertEquals(feed.right, drawer.right, 1f)
                    onNodeWithTag("pinned_topic_row_901").assertIsDisplayed()
                }
                savePreview("android-split-pins-$width")
                edt { onNodeWithTag("pinned_topic_row_901").performClick() }
                waitForIdle()
                edt {
                    onNodeWithTag("pinned_topics_drawer").assertDoesNotExist()
                    onNodeWithTag("reader_pin_btn").assertContentDescriptionEquals("取消固定帖子")
                    onNodeWithTag("home_top_pinned_topics_btn").performClick()
                }
                waitForIdle()
                edt { onNodeWithTag("pinned_topic_unpin_901").performClick() }
                waitForIdle()
                edt {
                    onNodeWithTag("home_top_pinned_topics_dot").assertDoesNotExist()
                    onNodeWithTag("reader_pin_btn").assertContentDescriptionEquals("固定帖子")
                }
            } finally {
                pins.resetForTest()
            }
        }

    @Test
    fun tabletCanTapLastFeedTopicAndFinalFloor() = verifyEndOfLists(width = 1150, height = 720, split = true)

    private fun verifyEndOfLists(width: Int, height: Int, split: Boolean) =
        runDesktopComposeUiTest(width = width, height = height) {
            isAndroidRuntimeOverrideForTest = true
            fixtureLength = 17
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("列表话题 1")
            val feed = onAllNodes(hasScrollToIndexAction()).onFirst()
            edt { feed.performScrollToKey("load_more_footer") }
            waitForIdle()
            edt {
                val dock = onNodeWithTag("main_navigation_bar").fetchSemanticsNode().boundsInRoot
                val lastTopic = onNodeWithText("折叠屏沉浸阅读测试主帖")
                val footer = onAllNodesWithText("没有更多了").onFirst().fetchSemanticsNode().boundsInRoot
                assertTrue(lastTopic.fetchSemanticsNode().boundsInRoot.bottom <= dock.top)
                assertTrue(footer.bottom <= dock.top)
                lastTopic.performTouchInput { click() }
            }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            val reader = onAllNodes(hasScrollToIndexAction()).onLast()
            val readerBoundsBeforeNotice = edt { reader.fetchSemanticsNode().boundsInRoot }
            var noticeOpened = false
            edt {
                PlatformSessionRecovery.onExpandVerifyPill = { noticeOpened = true }
                PlatformSessionRecovery.verifyPillVisible = true
            }
            waitForContentDescription("展开安全校验")
            edt { reader.performScrollToKey("load_more_posts") }
            waitForIdle()
            edt {
                val readerBoundsAfterNotice = reader.fetchSemanticsNode().boundsInRoot
                assertEquals(
                    readerBoundsBeforeNotice,
                    readerBoundsAfterNotice,
                    "Floating verification pill must NEVER occupy layout space or shift reader bounds"
                )
                val pencil = onNodeWithContentDescription("回复话题").fetchSemanticsNode().boundsInRoot
                val floor = onNodeWithText(" / 2 楼", substring = true).fetchSemanticsNode().boundsInRoot
                val notice = onNodeWithContentDescription("展开安全校验").fetchSemanticsNode().boundsInRoot
                assertTrue(notice.top > readerBoundsAfterNotice.center.y, "Verification pill must float near bottom, never in top-right header")
                assertFalse(notice.overlaps(pencil), "Verification pill must not overlap reply button")
                assertFalse(notice.overlaps(floor), "Verification pill must not overlap floor counter")
                if (split) {
                    val dock = onNodeWithTag("main_navigation_bar").fetchSemanticsNode().boundsInRoot
                    assertEquals(dock.center.y, pencil.center.y, 1f)
                    assertTrue(dock.right < floor.left && floor.right <= pencil.left)
                    assertFalse(notice.overlaps(dock), "Verification pill must not overlap centered bottom navigation dock")
                }
                val refresh = onNodeWithContentDescription("刷新后续评论")
                val lastReply = onAllNodesWithContentDescription("回复本楼").onLast()
                assertTrue(refresh.fetchSemanticsNode().boundsInRoot.bottom <= pencil.top)
                assertTrue(lastReply.fetchSemanticsNode().boundsInRoot.bottom <= pencil.top)
                assertFalse(notice.overlaps(refresh.fetchSemanticsNode().boundsInRoot), "Verification pill must not overlap tail refresh button")
                assertFalse(notice.overlaps(lastReply.fetchSemanticsNode().boundsInRoot), "Verification pill must not overlap floor reply action")
                refresh.performTouchInput { click() }
            }
            waitForText("已是最新回复")
            edt { onAllNodesWithContentDescription("回复本楼").onLast().performTouchInput { click() } }
            waitForText("Alice · 2 楼", substring = true)
            edt { BackNavigationBridge.dispatchBack() }
            waitUntil { edt { onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isEmpty() } }
            edt { onNodeWithContentDescription("展开安全校验").performTouchInput { click() } }
            assertTrue(noticeOpened)
        }

    @Test
    fun androidMainTabsVerifyAttentionPillFloatsAboveDockWithZeroHeaderShiftAndClearsOnHealthyRead() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")

            val feed = onAllNodes(hasScrollToIndexAction()).onFirst()
            val feedBoundsBefore = edt { feed.fetchSemanticsNode().boundsInRoot }
            val dockBounds = edt { onNodeWithTag("main_navigation_bar").fetchSemanticsNode().boundsInRoot }

            edt {
                do_.linux.lindo.core.network.NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                PlatformSessionRecovery.verifyPillVisible = true
            }
            waitForText("需安全确认")
            edt {
                val feedBoundsDuring = feed.fetchSemanticsNode().boundsInRoot
                assertEquals(feedBoundsBefore, feedBoundsDuring, "Home feed bounds must NEVER shift when '需安全确认' pill appears")
                val pill = onNodeWithText("需安全确认").fetchSemanticsNode().boundsInRoot
                assertTrue(pill.top > feedBoundsDuring.height * 0.6f, "'需安全确认' pill must float near bottom, never in top-right header")
                assertTrue(pill.bottom <= dockBounds.top, "'需安全确认' pill on main tabs must float cleanly above bottom navigation bar")
            }

            // Healthy foreground read must clear BOTH verifyAttentionNeeded and verifyPillVisible automatically
            kotlinx.coroutines.runBlocking {
                LinuxDoRepository.fetchTopics(path = "/latest.json?no_definitions=true", background = false)
            }
            waitForTextGone("需安全确认")
            assertFalse(do_.linux.lindo.core.network.NetworkPolicyEngine.verifyAttentionNeeded)
            assertFalse(PlatformSessionRecovery.verifyPillVisible)
            edt {
                assertEquals(feedBoundsBefore, feed.fetchSemanticsNode().boundsInRoot, "Disappearing pill must cause zero layout shift")
            }
        }

    @Test
    fun androidTopBarsFloatAsTranslucentGlassOverScrollingHomeAndTopicReader() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            val prevAppearance = AppAppearance.appearance
            try {
            isAndroidRuntimeOverrideForTest = true
            AppAppearance.selectAppearance("light")
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt {
                val homeGlass = onNodeWithTag("home_top_glass_bar").fetchSemanticsNode().boundsInRoot
                val feed = onAllNodes(hasScrollToIndexAction()).onFirst().fetchSemanticsNode().boundsInRoot
                val firstTopic = onNodeWithText("折叠屏沉浸阅读测试主帖").fetchSemanticsNode().boundsInRoot
                assertEquals(0f, homeGlass.left, 0.5f, "Home top glass bar must be full-width (non-card) at left=0")
                assertEquals(390f, homeGlass.right, 0.5f, "Home top glass bar must be full-width (non-card) at right=390")
                assertEquals(0f, homeGlass.top, 0.5f, "Home top glass bar must start flush from y=0")
                assertTrue(feed.top <= homeGlass.top, "Home feed scroll container must extend behind floating glass top bar")
                assertTrue(firstTopic.top >= homeGlass.bottom - 2f, "Initial first topic must sit cleanly below floating glass top bar")

                // Light-mode glass purity check: blank margin column inside header must have uniform RGB (no white/gray shadow band)
                val img = onNodeWithTag("home_top_glass_bar").captureToImage()
                val buf = IntArray(img.width * img.height)
                img.readPixels(buf)
                val sampleX = 6
                fun redAt(y: Int): Int = (buf[y.coerceIn(0, img.height - 1) * img.width + sampleX] shr 16) and 0xFF
                val topR = redAt(4)
                val midR = redAt(img.height / 2)
                val lowR = redAt((img.height - 4).coerceAtLeast(0))
                assertTrue(
                    kotlin.math.abs(topR - midR) <= 2 && kotlin.math.abs(midR - lowR) <= 2,
                    "Light-mode Home glass header must be uniform without two-tone shadow/white band (top=$topR, mid=$midR, low=$lowR)"
                )
                onNodeWithText("折叠屏沉浸阅读测试主帖").performTouchInput { click() }
            }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            edt {
                val readerGlass = onNodeWithTag("topic_reader_top_glass_bar").fetchSemanticsNode().boundsInRoot
                val readerList = onAllNodes(hasScrollToIndexAction()).onLast().fetchSemanticsNode().boundsInRoot
                assertTrue(readerList.top <= readerGlass.top, "Topic reader scroll container must extend behind floating glass top bar")
                onNodeWithContentDescription(LinDoReaderCopy.MORE_ACTIONS_DESC.text).performClick()
            }
            waitForText(LinDoReaderCopy.OP_ONLY_MODE.text)
            edt {
                onNodeWithContentDescription("返回").performClick()
            }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt {
                onNodeWithTag("home_top_glass_bar").assertIsDisplayed()
            }
            } finally {
                AppAppearance.selectAppearance(prevAppearance)
            }
        }

    @Test
    fun phase3CopyCleanupHasNoPasskeyManualLoginOrAwkwardBoostWording() {
        val allAuthCopy = LinDoAuthCopy.entries.map { it.text }
        assertTrue(allAuthCopy.none { it.contains("Passkey", ignoreCase = true) }, "Passkey footnote must be removed from auth copy")
        assertTrue(allAuthCopy.none { it.contains("手动登录") || it.contains("cURL", ignoreCase = true) || it.contains("F12") }, "Manual login / cURL UI copy must be removed")
        assertEquals("使用 Linuxdo 登录", LinDoAuthCopy.IN_APP_WEB_LOGIN.text)
        assertTrue(allAuthCopy.none { it.contains("应用内网页登录") }, "Legacy '应用内网页登录' copy must be replaced with '使用 Linuxdo 登录'")

        assertEquals("说点什么…", LinDoReaderCopy.BOOST_INPUT_PLACEHOLDER.text)
        assertEquals("发短评", LinDoReaderCopy.ROCKET_BOOST_DESC.text)
        assertEquals("查看我的短评", LinDoReaderCopy.VIEW_MY_BOOST_DESC.text)
        assertEquals("发送短评", LinDoReaderCopy.SEND_ROCKET_DESC.text)
        assertEquals("收起短评", LinDoReaderCopy.COLLAPSE_ROCKET_DESC.text)
        assertEquals("删除这条短评？", LinDoReaderCopy.CONFIRM_DELETE_BOOST.text)
        assertEquals("删除短评失败", LinDoReaderCopy.BOOST_DELETE_FAILED_SHORT.text)
        assertEquals("登录后发短评", LinDoAuthCopy.GUEST_BOOST_TITLE.text)
        assertEquals("给帖子发一条简短回应", LinDoAuthCopy.GUEST_BOOST_SUBTITLE.text)
        assertEquals("给你的帖子发了短评", LinDoNetworkCopy.NOTIF_BOOSTED_POST.text)
        assertEquals("发送短评失败，请重试", LinDoNetworkCopy.BOOST_SEND_FAILED.text)
        assertEquals("删除短评失败，请重试", LinDoNetworkCopy.BOOST_DELETE_FAILED.text)

        val allReaderAndNetworkCopy = LinDoReaderCopy.entries.map { it.text } + LinDoNetworkCopy.entries.map { it.text }
        assertTrue(allReaderAndNetworkCopy.none { it.contains("助力") }, "Awkward '助力' wording must be removed from UI copy")
    }

    @Test
    fun qrRedeemThreeTabLayoutDefaultsToTokenWithoutActivatingCameraUntilSelected() =
        runDesktopComposeUiTest(width = 760, height = 840) {
            var scannerComposeCount = 0
            var scannerCurrentlyActive = false
            var pickerInvocations = 0

            PlatformQrScanner.scannerContent = { _, _ ->
                androidx.compose.runtime.DisposableEffect(Unit) {
                    scannerComposeCount++
                    scannerCurrentlyActive = true
                    onDispose {
                        scannerCurrentlyActive = false
                    }
                }
                androidx.compose.material3.Text("测试相机取景器")
            }
            PlatformQrScanner.pickImageAndDecodeQr = { onResult ->
                pickerInvocations++
                onResult(Result.failure(IllegalStateException("测试取消选图")))
            }

            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("使用 Linuxdo 登录")
            edt { onNodeWithText("扫码 / 口令").performClick() }

            // 1. Default tab MUST be 「口令登录」 with token input immediately visible, ZERO camera startup,
            //    and centered compact width on foldable/wide screens (widthIn before fillMaxWidth).
            waitForText("口令登录")
            val tokenCardBounds = edt {
                onNodeWithText("口令登录").assertIsDisplayed().assertIsSelected()
                onNodeWithText("从相册识图").assertIsDisplayed().assertIsNotSelected()
                onNodeWithText("扫码登录").assertIsDisplayed().assertIsNotSelected()
                onNodeWithText("粘贴口令").assertIsDisplayed()
                onNodeWithText("确认登录").assertIsDisplayed()
                onAllNodesWithText("测试相机取景器").assertCountEquals(0)
                val tokenTabBounds = onNodeWithText("口令登录").fetchSemanticsNode().boundsInRoot
                val scanTabBounds = onNodeWithText("扫码登录").fetchSemanticsNode().boundsInRoot
                val totalTabSpan = scanTabBounds.right - tokenTabBounds.left
                assertTrue(
                    totalTabSpan <= 390f,
                    "3-tab Redeem bar must stay capped near 380dp on wide foldable screens, got $totalTabSpan"
                )
                val card = onNodeWithTag("qr_redeem_content_card").fetchSemanticsNode().boundsInRoot
                assertTrue(card.width <= 385f, "Shared Redeem card width must stay capped at <=380dp, got ${card.width}")
                card
            }
            assertEquals(0, scannerComposeCount, "Camera must NEVER initialize when opening QR redeem sheet")
            assertFalse(scannerCurrentlyActive)

            // 2. Switch to 「从相册识图」 — shared content shows gallery picker card, camera STILL off, 0dp height jump
            edt { onNodeWithText("从相册识图").performClick() }
            waitForText("从相册选择二维码截图")
            val albumCardBounds = edt {
                onNodeWithText("从相册识图").assertIsSelected()
                onNodeWithText("选择二维码图片").assertIsDisplayed().performClick()
                onAllNodesWithText("粘贴口令").assertCountEquals(0)
                onAllNodesWithText("测试相机取景器").assertCountEquals(0)
                onNodeWithTag("qr_redeem_content_card").fetchSemanticsNode().boundsInRoot
            }
            assertTrue(
                kotlin.math.abs(albumCardBounds.height - tokenCardBounds.height) <= 1f,
                "Redeem card height must stay identical (0dp jump) between 口令登录 (${tokenCardBounds.height}) and 从相册识图 (${albumCardBounds.height})"
            )
            assertEquals(1, pickerInvocations)
            assertEquals(0, scannerComposeCount)
            assertFalse(scannerCurrentlyActive)

            // 3. Switch to 「扫码登录」 — ONLY NOW does camera compose and activate, 0dp height jump
            edt { onNodeWithText("扫码登录").performClick() }
            waitForText("测试相机取景器")
            val scanCardBounds = edt {
                onNodeWithText("扫码登录").assertIsSelected()
                onNodeWithText("将镜头对准已登录设备的登录二维码").assertIsDisplayed()
                onAllNodesWithText("从相册选择二维码截图").assertCountEquals(0)
                val previewBounds = onNodeWithText("测试相机取景器").fetchSemanticsNode().boundsInRoot
                assertTrue(
                    previewBounds.width <= 245f && previewBounds.height <= 245f,
                    "Camera viewfinder must stay capped at <=240dp on wide foldable screens, got $previewBounds"
                )
                onNodeWithTag("qr_redeem_content_card").fetchSemanticsNode().boundsInRoot
            }
            assertTrue(
                kotlin.math.abs(scanCardBounds.height - tokenCardBounds.height) <= 1f,
                "Redeem card height must stay identical (0dp jump) between 口令登录 (${tokenCardBounds.height}) and 扫码登录 (${scanCardBounds.height})"
            )
            assertEquals(1, scannerComposeCount)
            assertTrue(scannerCurrentlyActive, "Camera must be active only while on 扫码登录 tab")

            // 4. Switching back to 「口令登录」 MUST immediately dispose & release camera
            edt { onNodeWithText("口令登录").performClick() }
            waitForText("粘贴口令")
            waitUntil(timeoutMillis = 3_000L) { !scannerCurrentlyActive }
            edt {
                onNodeWithText("口令登录").assertIsSelected()
                onAllNodesWithText("测试相机取景器").assertCountEquals(0)
            }
            assertFalse(scannerCurrentlyActive, "Camera must be disposed immediately upon leaving 扫码登录 tab")
        }

    private fun assertReturnY(name: String, before: Float, after: Float) {
        if (System.getenv("LINDO_PREVIEW_DIR") != null) println("return-position $name $before $after")
        assertEquals(before, after, name)
    }

    @Test fun mobileReturnProfileAfterTabChange() = runDesktopComposeUiTest(width = 390, height = 840) {
        isAndroidRuntimeOverrideForTest = true
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(42, "lucas", "Lucas", trustLevel = 3), rawCookies = "_t=fixture"
        )
        setContent { LinDoApp(systemAnimationsEnabled = false) }
        waitForText("折叠屏沉浸阅读测试主帖")
        edt { onNodeWithText("我的").performClick() }
        waitForText("收藏")
        val marker = do_.linux.lindo.core.copy.LinDoMessagesCopy.DIAGNOSTICS_SHEET_TITLE.text
        edt { onAllNodes(hasScrollToNodeAction()).onFirst().performScrollToNode(hasText(marker)) }
        waitForText(marker)
        waitForIdle()
        fun y() = edt { onNodeWithText(marker).assertIsDisplayed().fetchSemanticsNode().positionInRoot.y }
        val before = y()
        savePreview("profile-before")
        edt { onNodeWithText("消息").performClick() }
        waitForText("来自消息页的通知回复主帖")
        savePreview("profile-detail")
        edt { onNodeWithText("我的").performClick() }
        waitForText(marker)
        waitForIdle()
        savePreview("profile-after")
        assertReturnY("profile", before, y())
    }

    @Test fun mobileReturnReadHistory() = checkListReturn(ReturnList.HISTORY)
    @Test fun mobileReturnMyReplies() = checkListReturn(ReturnList.ACTIVITY)
    @Test fun mobileReturnFollowFeed() = checkListReturn(ReturnList.FOLLOW)
    @Test fun mobileReturnPublicCard() = checkListReturn(ReturnList.CARD)
    @Test fun mobileReturnWeekly() = checkListReturn(ReturnList.WEEKLY)
    @Test fun mobileReturnPinnedDrawer() = checkListReturn(ReturnList.DRAWER)
    @Test fun mobileReturnExpandedPins() = checkListReturn(ReturnList.HOME)
    @Test fun mobileReturnCloudReplyDraft() = checkListReturn(ReturnList.DRAFT)
    @Test fun mobileReturnArchivedInbox() = checkListReturn(ReturnList.ARCHIVE)

    private enum class ReturnList(val label: String, val target: Int = 14) {
        HISTORY("历史记录"), ACTIVITY("我的回复"), FOLLOW("同好动态"), CARD("用户动态"),
        WEEKLY("本周热门", 8), DRAWER("置顶收藏"), HOME("置顶公告", 4),
        DRAFT("回复草稿"), ARCHIVE("归档私信")
    }

    private fun checkListReturn(screen: ReturnList) = runDesktopComposeUiTest(width = 390, height = 840) {
        isAndroidRuntimeOverrideForTest = true
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(42, "lucas", "Lucas", trustLevel = 3), rawCookies = "_t=fixture"
        )
        val base = checkNotNull(UserApiKeyAuthManager.webViewHttpExecutor)
        val reads = CopyOnWriteArrayList<String>()
        fun id(i: Int) = if (i == screen.target) 901 else 3000 + i
        fun title(i: Int) = "${screen.label}第${i}条"
        fun topics(count: Int, pinned: Boolean = false) = (1..count).joinToString(",") { i ->
            """{"id":${id(i)},"title":"${title(i)}","posts_count":2,"highest_post_number":2,"pinned":$pinned,"category_id":4}"""
        }
        val actions = (1..19).joinToString(",") { i ->
            """{"id":$i,"post_id":$i,"topic_id":${id(i)},"title":"${title(i)}","post_number":2,"action_type":5,"excerpt":"测试正文 $i"}"""
        }
        val drafts = (1..19).joinToString(",") { i ->
            """{"draft_key":"topic_${id(i)}","sequence":1,"topic_id":${id(i)},"title":"${title(i)}","data":{"action":"reply","reply":"第${i}条草稿内容"}}"""
        }
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
            val path = URI(url).path
            val body = when {
                path == "/read.json" || path.startsWith("/topics/private-messages-archive") ->
                    """{"topic_list":{"topics":[${topics(19)}]}}"""
                path == "/user_actions.json" -> """{"user_actions":[$actions]}"""
                path == "/follow/posts/lucas.json" -> """{"posts":[$actions]}"""
                path == "/u/lucas/follow/following.json" -> """{"users":[]}"""
                path == "/u/alice.json" -> """{"user":{"id":8,"username":"alice","name":"Alice","trust_level":2}}"""
                path == "/drafts.json" && method == "POST" -> """{"draft_sequence":2}"""
                path.startsWith("/drafts/") -> """{"draft_sequence":1,"draft":null}"""
                path == "/search.json" -> """{"topics":[],"posts":[]}"""
                path == "/drafts.json" && method == "GET" -> """{"drafts":[$drafts]}"""
                path == "/top.json" -> {
                    val rows = topics(10)
                    val period = if (url.contains("weekly")) rows else rows.replace("本周热门", "今日热门")
                    """{"topic_list":{"topics":[$period]}}"""
                }
                path == "/latest.json" && screen == ReturnList.HOME ->
                    """{"topic_list":{"topics":[${topics(4, pinned = true)},{"id":999,"title":"普通话题","posts_count":3}]}}"""
                else -> null
            }
            if (body == null) base(url, method, form, headers)
            else {
                reads.add(path)
                200 to body
            }
        }
        fun tap(text: String) {
            waitForText(text)
            edt { onNodeWithText(text).performClick() }
        }
        val name = screen.name.lowercase()
        val pinned = do_.linux.lindo.core.site.PinnedTopicsStore
        if (screen == ReturnList.DRAWER) pinned.resetForTest()
        try {
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText(if (screen == ReturnList.HOME) title(1) else "折叠屏沉浸阅读测试主帖")
            when (screen) {
                ReturnList.WEEKLY -> {
                    tap("发现")
                    waitForText("今日热门第1条")
                    tap("本周")
                    waitForText(title(1))
                    savePreview("weekly-period")
                }
                ReturnList.DRAWER -> {
                    edt {
                        for (i in 19 downTo 1) pinned.pin(id(i), title(i))
                        onNodeWithTag("home_top_pinned_topics_btn").performClick()
                    }
                }
                ReturnList.HOME -> {
                    savePreview("home-collapsed")
                    edt { onNodeWithTag("pinned_topics_expand_btn").performClick() }
                }
                ReturnList.CARD -> {
                    tap("消息")
                    waitForText("来自消息页的通知回复主帖")
                    edt {
                        onNode(SemanticsMatcher("notification avatar") {
                            it.config.getOrElseNullable(androidx.compose.ui.semantics.SemanticsActions.OnClick) { null }
                                ?.label == "查看 alice 的资料"
                        }).performClick()
                    }
                }
                ReturnList.ARCHIVE -> {
                    tap("消息")
                    tap("私信")
                    waitForText("私信测试会话主题")
                    edt { onNodeWithContentDescription("管理私信").performClick() }
                    waitForContentDescription("已归档")
                    edt { onNodeWithContentDescription("已归档").performClick() }
                }
                else -> {
                    tap("我的")
                    when (screen) {
                        ReturnList.HISTORY -> {
                            tap("历史")
                            waitForText(title(1))
                            edt { onNode(hasSetTextAction()).performTextInput("历史记录") }
                            mainClock.advanceTimeBy(500)
                            waitUntil(timeoutMillis = 5_000L) { "/search.json" in reads }
                        }
                        ReturnList.ACTIVITY -> { tap("活动"); tap("我的回复") }
                        ReturnList.FOLLOW -> { tap("关注与粉丝"); tap("同好动态") }
                        ReturnList.DRAFT -> tap("草稿")
                        else -> error("Unexpected profile entry")
                    }
                }
            }
            waitForText(title(1))
            val list = onAllNodes(hasScrollToIndexAction()).onLast()
            if (screen != ReturnList.HOME) {
                edt {
                    if (screen != ReturnList.WEEKLY) list.performScrollToIndex(11)
                    list.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.ScrollBy) {
                        it(0f, if (screen == ReturnList.WEEKLY) 131f else 19f)
                    }
                }
            }
            if (screen == ReturnList.WEEKLY) {
                edt { onAllNodesWithText("Lv1-3").onFirst().performClick() }
                waitForText("开发调优：")
            }
            val target = title(screen.target)
            waitForText(target)
            // Opening a pinned topic updates the saved title from its authoritative detail.
            val row = if (screen == ReturnList.DRAWER) onNodeWithTag("pinned_topic_row_901") else onNodeWithText(target)
            fun position() = edt { row.assertIsDisplayed().fetchSemanticsNode().positionInRoot.y }
            waitForIdle()
            val before = position()
            val requests = reads.toList()
            savePreview("$name-before")
            edt { row.performClick() }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            waitForIdle()
            savePreview("$name-detail")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            if (screen == ReturnList.DRAFT) {
                waitForText("保存草稿？")
                savePreview("draft-save")
                tap("保存")
                waitForTextGone("保存草稿？")
                waitForIdle()
                if (edt { onAllNodesWithText("草稿箱").fetchSemanticsNodes().isEmpty() }) {
                    assertTrue(edt { BackNavigationBridge.dispatchBack() })
                }
            }
            if (screen == ReturnList.DRAWER) waitForText(title(13)) else waitForText(target)
            if (screen == ReturnList.WEEKLY) waitForText("开发调优：")
            if (screen == ReturnList.HISTORY) edt { onNode(hasSetTextAction()).assertTextEquals("历史记录") }
            waitForIdle()
            savePreview("$name-after")
            assertReturnY(name, before, position())
            if (screen != ReturnList.DRAFT) assertEquals(requests, reads.toList(), "Unexpected list refresh: $screen")
        } finally {
            if (screen == ReturnList.DRAWER) pinned.resetForTest()
        }
    }

    @Test fun mobileDeepNotificationBackKeepsPageAndOffset() = checkMessageReturn(privateMail = false)
    @Test fun mobileDeepInboxBackKeepsPageAndOffset() = checkMessageReturn(privateMail = true)

    @Test fun mobileDeepUnreadBackKeepsNeighbourWhenReadItemDisappears() =
        checkMessageReturn(privateMail = false, unread = true)

    @Test fun mobileDeepAllReadBackCanJumpToTop() = checkMessageReturn(privateMail = false, allRead = true)

    private fun checkMessageReturn(privateMail: Boolean, unread: Boolean = false, allRead: Boolean = false) = runDesktopComposeUiTest(width = 390, height = 840) {
        isAndroidRuntimeOverrideForTest = true
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(42, "lucas", "Lucas", trustLevel = 3), rawCookies = "_t=fixture"
        )
        val base = UserApiKeyAuthManager.webViewHttpExecutor!!
        val requests = CopyOnWriteArrayList<String>()
        val label = if (privateMail) "私信" else "通知"
        var prepend = false
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
            val path = URI(url).path
            val mailbox = path.startsWith("/topics/private-messages")
            if (method == "GET" && (mailbox || path == "/notifications.json")) {
                val page = URI(url).query.orEmpty().substringAfter("page=", "0").substringBefore("&").toInt()
                if (mailbox == privateMail) requests.add("$label-$page")
                val start = if (prepend && page == 0) 0 else 1
                val rows = (start..20).joinToString(",") {
                    val i = page * 20 + it
                    val id = if (i == 28) 901 else 1000 + i
                    val read = allRead || (!unread && i in 1..2)
                    if (mailbox) """{"id":$id,"title":"私信第${i}条","unseen":${!read},"posts_count":2,"highest_post_number":2}"""
                    else """{"id":${9000 - i},"user_id":42,"notification_type":2,"read":$read,"topic_id":$id,
                        "post_number":2,"data":{"display_username":"alice","topic_title":"通知第${i}条"}}"""
                }
                val next = if (page < 2) ""","load_more_notifications":"/notifications.json?page=${page + 1}"""" else ""
                if (mailbox) 200 to """{"topic_list":{"topics":[$rows]}}"""
                else 200 to """{"notifications":[$rows]$next}"""
            } else base(url, method, form, headers)
        }
        setContent { LinDoApp(systemAnimationsEnabled = false) }
        waitForText("折叠屏沉浸阅读测试主帖")
        edt { onNodeWithText("消息").performClick() }
        waitForText("通知第1条")
        if (unread) edt { onNodeWithTag("messages_filter_pill_unread").performClick() }
        if (privateMail) {
            edt { onNodeWithText("私信").performClick() }
            waitForText("私信第1条")
        }
        waitForIdle()
        val firstRowY = edt { onNodeWithText("${label}第1条").fetchSemanticsNode().positionInRoot.y }
        val list = onAllNodes(hasScrollToIndexAction()).onFirst()
        edt { list.performScrollToIndex(19) }
        waitForText("${label}第21条")
        edt {
            list.performScrollToIndex(25)
            list.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.ScrollBy) { it(0f, 29f) }
        }
        val target = "${label}第28条"
        waitForText(target)
        waitForIdle()
        val anchor = if (unread) "通知第27条" else target
        fun position() = edt { onNodeWithText(anchor).assertIsDisplayed().fetchSemanticsNode().positionInRoot.y }
        val y = position()
        val unseen = SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.StateDescription, "未读")
        if (privateMail) edt { onNodeWithTag("pm_open_901").assert(unseen) }
        val scenario = if (allRead) "全部已读" else if (unread) "未读" else label
        savePreview("deep-$scenario-before")
        edt { onNodeWithText(target).performClick() }
        waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
        savePreview("deep-$scenario-detail")
        if (!privateMail && !unread) {
            // The same repository cache can advance in the background while the reader is open.
            prepend = true
            LinuxDoRepository.fetchUserNotificationsPage()
        }
        val before = requests.toList()
        if (privateMail) edt { onNodeWithContentDescription("返回").performClick() }
        else assertTrue(edt { BackNavigationBridge.dispatchBack() })
        waitForText(anchor)
        waitForIdle()
        savePreview("deep-$scenario-after")
        assertReturnY("deep-$scenario", y, position())
        if (privateMail) edt {
            onNodeWithTag("pm_open_901").assert(!unseen)
            onNodeWithTag("pm_open_1027").assert(unseen)
        }
        if (unread) edt { onNodeWithText(target).assertDoesNotExist() }
        assertEquals(before, requests.toList(), "Returning must not replace loaded pages with page one")

        edt { onNodeWithText(if (privateMail) "通知" else "私信").performClick() }
        waitForText(if (privateMail) "通知第1条" else "私信第1条")
        edt { onNodeWithText(label).performClick() }
        waitForText(anchor)
        waitForIdle()
        assertEquals(y, position())
        // Continue using the retained cursor rather than starting over from page zero.
        edt { list.performScrollToIndex(38) }
        waitForText("${label}第41条")
        savePreview("deep-$scenario-next")
        assertEquals(before + "$label-2", requests.toList())

        val jumpLabel = if (allRead) "回到顶部" else "最新未读"
        val latest = if (privateMail) "私信第3条" else if (unread) "通知第1条" else "通知第0条"
        val messages = onNode(hasText("消息") and hasClickAction())
        edt {
            onNodeWithText(jumpLabel).assertIsDisplayed()
            messages.performClick()
        }
        waitForIdle()
        edt { onNodeWithText("${label}第41条").assertIsDisplayed() }
        Thread.sleep(MAIN_TAB_DOUBLE_TAP_WINDOW_MS + 30L)
        edt {
            messages.performClick()
            messages.performClick()
        }
        waitForText(latest)
        waitForIdle()
        savePreview("deep-$scenario-jump")
        // The translucent header can keep earlier rows composed underneath it. Compare
        // the target with the original first row's actual position below the header.
        val jumpY = edt { onNodeWithText(latest).assertIsDisplayed().fetchSemanticsNode().positionInRoot.y }
        assertReturnY("jump-$scenario", firstRowY, jumpY)
        if (privateMail) edt { onNodeWithTag("pm_open_1003").assert(unseen) }
        edt { list.performScrollToIndex(25) }
        waitForText(anchor)
        edt { onNodeWithText(jumpLabel).performClick() }
        waitForText(latest)
        assertEquals(before + "$label-2", requests.toList(), "Jump must reuse all loaded pages")
        if (unread) {
            edt { onNodeWithTag("messages_filter_pill_all").performClick() }
            waitForText("通知第1条")
        } else if (!privateMail) {
            edt { list.performScrollToIndex(25) }
            waitForText(anchor)
            edt { onNodeWithContentDescription("刷新通知").performClick() }
            waitForText("通知第0条")
            assertTrue(requests.size > before.size)
        }
    }

    @Test fun mobileDeepBookmarksBackKeepsRowsButClosingSheetStartsFresh() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(42, "lucas", "Lucas", trustLevel = 3), rawCookies = "_t=fixture"
            )
            val base = UserApiKeyAuthManager.webViewHttpExecutor!!
            val pages = CopyOnWriteArrayList<Int>()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
                if (method == "GET" && URI(url).path.endsWith("/bookmarks.json")) {
                    val page = if (url.contains("page=1")) 1 else 0
                    pages.add(page)
                    val rows = (1..20).joinToString(",") {
                        val i = page * 20 + it
                        """{"id":$i,"topic_id":901,"title":"书签第${i}条","post_number":1}"""
                    }
                    200 to """{"bookmarks":[$rows]}"""
                } else base(url, method, form, headers)
            }
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")
            edt { onNodeWithText("我的").performClick() }
            waitForText("收藏")
            edt { onNodeWithText("收藏").performClick() }
            waitForText("书签第1条")
            val list = onAllNodes(hasScrollToIndexAction()).onLast()
            edt { list.performScrollToIndex(19) }
            waitForText("书签第21条")
            edt { list.performScrollToIndex(25) }
            waitForText("书签第28条")
            val row = onNodeWithText("书签第28条")
            val before = edt { row.fetchSemanticsNode().positionInRoot.y }
            savePreview("bookmarks-before")
            edt { row.performClick() }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            savePreview("bookmarks-detail")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForText("书签第28条")
            savePreview("bookmarks-after")
            assertReturnY("bookmarks", before, edt { row.fetchSemanticsNode().positionInRoot.y })
            assertEquals(listOf(0, 1), pages.toList())
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForTextGone("我的书签与收藏")
            edt { onNodeWithText("收藏").performClick() }
            waitForText("书签第1条")
            assertEquals(listOf(0, 1, 0), pages.toList())
        }

    @Test
    fun mobileMessagesTopicBackNavigationPreservesOriginAndHidesResetSettings() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            val reads = CopyOnWriteArrayList<String>()
            val base = UserApiKeyAuthManager.webViewHttpExecutor!!
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
                val path = URI(url).path.orEmpty()
                if (method == "GET" && path.startsWith("/topics/private-messages")) reads.add(path)
                base(url, method, form, headers)
            }
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )
            setContent { LinDoApp(systemAnimationsEnabled = false) }
            waitForText("折叠屏沉浸阅读测试主帖")

            savePreview("home-signed-in")

            // 1. Home -> Messages -> Notification topic -> Back returns to Messages (not Home!)
            edt { onNodeWithText("消息").performClick() }
            waitForText("来自消息页的通知回复主帖")
            edt { onNodeWithText("来自消息页的通知回复主帖").performClick() }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)

            // System back from topic detail MUST return to Messages tab, NOT Home
            assertTrue(edt { BackNavigationBridge.dispatchBack() }, "Back from topic detail must be handled")
            waitForText("来自消息页的通知回复主帖")
            edt {
                onAllNodesWithText("折叠屏沉浸阅读测试主帖").assertCountEquals(0)
            }

            // 2. Switch to 私信 sub-tab inside Messages -> open PM topic -> top-left Back returns to 私信 sub-tab
            edt { onNodeWithText("私信").performClick() }
            waitForText("私信测试会话主题")
            edt { onNodeWithText("私信测试会话主题").performClick() }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            edt { onNodeWithContentDescription("返回").performClick() }
            waitForText("私信测试会话主题")
            waitForContentDescription("管理私信")
            waitForContentDescription("写私信")
            edt { onAllNodesWithText("管理私信").assertCountEquals(0) }
            savePreview("private-inbox")

            val inboxReads = reads.size
            assertTrue(inboxReads > 0)
            edt { onNodeWithContentDescription("写私信").performClick() }
            waitForText("写私信")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForTextGone("写私信")
            assertEquals(inboxReads, reads.size, "Opening the writer must not refresh the inbox")

            // 3. Open 「管理私信」 sheet -> open PM topic -> Back restores sheet -> Back returns to Messages
            edt { onNodeWithContentDescription("管理私信").performClick() }
            waitForText(do_.linux.lindo.core.copy.LinDoMessagesCopy.PM_SHEET_TITLE.text)
            waitUntil(timeoutMillis = 5_000L) {
                edt { onAllNodesWithText("私信测试会话主题").fetchSemanticsNodes().size >= 2 }
            }
            waitForContentDescription("归档私信")
            savePreview("private-manage")
            assertEquals(inboxReads, reads.size, "Management should reuse the signed-in inbox")
            for ((box, suffix) in listOf("新消息" to "-new", "未读" to "-unread", "归档" to "-archive")) {
                val before = reads.size
                edt {
                    if (box == "归档") onNodeWithContentDescription("已归档").performClick()
                    else onNodeWithText(box).performClick()
                }
                waitUntil(timeoutMillis = 5_000L) {
                    edt { onAllNodesWithText("私信测试会话主题").fetchSemanticsNodes().size >= 2 }
                }
                assertEquals(listOf("/topics/private-messages$suffix/lucas.json"), reads.drop(before))
            }
            waitForContentDescription("移回收件箱")
            val beforeWrite = reads.size
            edt { onAllNodesWithContentDescription("写私信").onLast().performClick() }
            waitForText("写私信")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForContentDescription("移回收件箱")
            assertEquals(beforeWrite, reads.size, "Cancel should preserve the archive without a second GET")
            edt { onAllNodesWithText("私信测试会话主题").onLast().performClick() }
            waitForText("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForContentDescription("移回收件箱")
            assertEquals(beforeWrite, reads.size, "Returning from the reader should reuse the archive")
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForTextGone("已归档")
            waitForText("私信测试会话主题")

            // 4. Back from Messages tab returns to Home
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            waitForText("折叠屏沉浸阅读测试主帖")

            // 5. Profile Settings must NOT show the removed browser-environment reset rows
            edt { onNodeWithText("我的").performClick() }
            edt {
                onAllNodes(hasScrollToNodeAction()).onFirst()
                    .performScrollToNode(hasText(do_.linux.lindo.core.copy.LinDoMessagesCopy.DIAGNOSTICS_SHEET_TITLE.text))
            }
            waitForText(do_.linux.lindo.core.copy.LinDoMessagesCopy.DIAGNOSTICS_SHEET_TITLE.text)
            edt {
                onAllNodesWithText("重置网页环境（保留登录）").assertCountEquals(0)
                onAllNodesWithText("深度重置网页环境（需重启）").assertCountEquals(0)
            }
        }

    @Test
    fun mobileMessagesTopicAutoReloadsAfterChallenge429VerificationAndRecentPass() =
        runDesktopComposeUiTest(width = 390, height = 840) {
            isAndroidRuntimeOverrideForTest = true
            SavedAccounts.configure(null) {}
            UserApiKeyAuthManager.onSessionAuthenticated(
                AuthenticatedUserProfile(userId = 42, username = "lucas", displayName = "Lucas", trustLevel = 3),
                rawCookies = "_t=valid_session_cookie"
            )

            val topicFetchAttempts = java.util.concurrent.atomic.AtomicInteger(0)
            val blockTopicWithChallenge429 = java.util.concurrent.atomic.AtomicBoolean(true)
            val embeddedVerifyOpens = java.util.concurrent.atomic.AtomicInteger(0)
            val useRecentPassShortCircuit = java.util.concurrent.atomic.AtomicBoolean(false)
            val started = kotlin.time.TimeSource.Monotonic.markNow()
            fun awaitStage(text: String, substring: Boolean = false) {
                try {
                    waitForText(text, substring)
                    waitForIdle()
                    println("[message-recovery] ${started.elapsedNow().inWholeMilliseconds}ms · $text · reads=${topicFetchAttempts.get()}")
                } catch (error: ComposeTimeoutException) {
                    captureVerificationScreenshot("failed-message-recovery")
                    throw AssertionError("Missing '$text', reads=${topicFetchAttempts.get()}, " +
                        "windows=${embeddedVerifyOpens.get()}, recent=${useRecentPassShortCircuit.get()}, " +
                        "stage=${PlatformSessionRecovery.forumConnection.stage}, " +
                        "serverWait=${LinuxDoRepository.hasActiveServerRateLimitWait()}", error)
                }
            }
            val baseExecutor = UserApiKeyAuthManager.webViewHttpExecutor!!
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, formParams, headers ->
                val path = URI(url).path ?: "/"
                if (path.startsWith("/t/901")) {
                    topicFetchAttempts.incrementAndGet()
                    if (blockTopicWithChallenge429.get()) {
                        429 to "${do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX}<html><title>Just a moment...</title></html>"
                    } else {
                        baseExecutor(url, method, formParams, headers)
                    }
                } else {
                    baseExecutor(url, method, formParams, headers)
                }
            }

            val completeEmbeddedVerify = java.util.concurrent.atomic.AtomicReference<() -> Unit>()
            PlatformWebLoginHost.webLoginRenderer = { _, _, onSuccess, _ ->
                androidx.compose.runtime.LaunchedEffect(Unit) {
                    embeddedVerifyOpens.incrementAndGet()
                    completeEmbeddedVerify.set(onSuccess)
                }
                androidx.compose.material3.Text("EMBEDDED_VERIFY_WEBVIEW")
            }
            PlatformSessionRecovery.verifySession = {
                if (useRecentPassShortCircuit.get()) {
                    // Simulate VerifyJoin.RecentPass returning true without reopening activeWebLoginUrl.
                    true
                } else {
                    val done = kotlinx.coroutines.CompletableDeferred<Boolean>()
                    val detach = PlatformSessionRecovery.openEmbeddedVerifyModal?.invoke { res ->
                        done.complete(res == VerificationDialogResult.Passed)
                    }
                    try {
                        done.await()
                    } finally {
                        detach?.invoke()
                    }
                }
            }

            setContent { LinDoApp(systemAnimationsEnabled = false) }
            awaitStage("折叠屏沉浸阅读测试主帖")

            // 1. Open topic 901 from Messages tab so currentTab == MainTab.MESSAGES (not HOME).
            edt { onNodeWithText("消息").performClick() }
            awaitStage("来自消息页的通知回复主帖")
            edt { onNodeWithText("来自消息页的通知回复主帖").performClick() }
            awaitStage("站点安全检查返回 HTTP 429，可直接重试")
            val attemptsBeforeVerify = topicFetchAttempts.get()
            assertTrue(attemptsBeforeVerify >= 1)

            // 2. Tap 「去验证」 -> interactive WebView verify passes -> topic MUST auto-reload despite currentTab == MESSAGES!
            edt { onNodeWithText("去验证").performClick() }
            awaitStage("EMBEDDED_VERIFY_WEBVIEW")
            assertEquals(1, embeddedVerifyOpens.get())
            assertEquals(
                "https://linux.do/t/901",
                PlatformSessionRecovery.preferredVerifyPageUrl,
                "Manual [去验证] from a topic error card must preserve the canonical topic verification target"
            )
            blockTopicWithChallenge429.set(false)
            edt { checkNotNull(completeEmbeddedVerify.get()).invoke() }
            waitForTextGone("EMBEDDED_VERIFY_WEBVIEW")
            awaitStage("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            assertEquals(null, PlatformSessionRecovery.preferredVerifyPageUrl, "Preferred verify target must clear after verification completes")
            assertTrue(
                topicFetchAttempts.get() > attemptsBeforeVerify,
                "Passing verification while viewing a topic opened from Messages must immediately reload the topic"
            )

            val readsAfterVerify = topicFetchAttempts.get()
            // 3. Return to Messages, re-enter topic under challenge-429, and verify RecentPass (no WebView reopen) ALSO reloads!
            assertTrue(edt { BackNavigationBridge.dispatchBack() })
            awaitStage("来自消息页的通知回复主帖")
            blockTopicWithChallenge429.set(true)
            useRecentPassShortCircuit.set(true)
            edt { onNodeWithText("来自消息页的通知回复主帖").performClick() }
            awaitStage("站点安全检查返回 HTTP 429，可直接重试")
            val attemptsBeforeRecentPass = topicFetchAttempts.get()
            assertTrue(attemptsBeforeRecentPass > readsAfterVerify, "The second 429 must come from a new read")
            blockTopicWithChallenge429.set(false)
            edt { onNodeWithText("去验证").performClick() }
            awaitStage("这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。", substring = true)
            assertEquals(1, embeddedVerifyOpens.get(), "RecentPass path should not have reopened embedded WebView")
            assertTrue(
                topicFetchAttempts.get() > attemptsBeforeRecentPass,
                "RecentPass verification completion on Android must still increment restore version and reload the topic"
            )
        }

    private fun handleHttp(
        rawUrl: String,
        method: String,
        formParams: Map<String, String>?
    ): Pair<Int, String> {
        val path = URI(rawUrl).path ?: "/"
        val nowIso = "2026-11-25T10:00:00.000Z"
        return when {
            path == "/user-api-key.json" && method == "POST" -> {
                val pem = formParams?.get("public_key").orEmpty()
                val nonce = formParams?.get("nonce").orEmpty()
                val body = pem
                    .replace("-----BEGIN PUBLIC KEY-----", "")
                    .replace("-----END PUBLIC KEY-----", "")
                    .replace(Regex("\\s+"), "")
                val pubKey = KeyFactory.getInstance("RSA")
                    .generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(body)))
                fun encrypt(plain: String): String {
                    val cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding")
                    cipher.init(Cipher.ENCRYPT_MODE, pubKey)
                    return Base64.getEncoder().encodeToString(cipher.doFinal(plain.toByteArray(Charsets.UTF_8)))
                }
                val encPayload = encrypt("""{"key":"qr_test_key_01","nonce":"$nonce"}""")
                val encOtp = encrypt("qr_test_otp_01")
                val redirectUrl = "discourse://auth_redirect?payload=${
                    URLEncoder.encode(encPayload, "UTF-8")
                }&oneTimePassword=${URLEncoder.encode(encOtp, "UTF-8")}"
                200 to """{"redirect_url":"$redirectUrl"}"""
            }

            path == "/session/current.json" -> 200 to buildJsonObject {
                putJsonObject("current_user") {
                    put("id", 42)
                    put("username", "lucas")
                    put("name", "Lucas")
                    put("trust_level", 3)
                    put("unread_notifications", 0)
                }
            }.toString()

            path == "/categories.json" || path == "/site.json" -> 200 to buildJsonObject {
                putJsonObject("category_list") {
                    putJsonArray("categories") {
                        add(buildJsonObject {
                            put("id", 4)
                            put("name", "开发调优")
                            put("slug", "dev")
                            put("color", "2563EB")
                            put("read_restricted", false)
                        })
                    }
                }
            }.toString()

            path == "/notifications.json" -> 200 to buildJsonObject {
                putJsonArray("notifications") {
                    add(buildJsonObject {
                        put("id", 8101)
                        put("user_id", 42)
                        put("notification_type", 2)
                        put("read", false)
                        put("created_at", nowIso)
                        put("post_number", 2)
                        put("topic_id", 901)
                        put("slug", "foldable-split-topic")
                        putJsonObject("data") {
                            put("topic_title", "来自消息页的通知回复主帖")
                            put("original_post_id", 9002)
                            put("original_post_type", 1)
                            put("original_username", "alice")
                            put("display_username", "alice")
                            put("excerpt", "测试从消息进入帖子再返回消息页")
                        }
                    })
                }
            }.toString()

            path.startsWith("/topics/private-messages") -> 200 to buildJsonObject {
                putJsonArray("users") {
                    add(buildJsonObject {
                        put("id", 8)
                        put("username", "alice")
                        put("name", "Alice")
                        put("avatar_template", "/letter_avatar_proxy/v4/letter/a/3b82f6/{size}.png")
                    })
                }
                putJsonObject("topic_list") {
                    put("more_topics_url", JsonNull)
                    putJsonArray("topics") {
                        add(buildJsonObject {
                            put("id", 901)
                            put("title", "私信测试会话主题")
                            put("fancy_title", "私信测试会话主题")
                            put("category_id", 0)
                            put("posts_count", 2)
                            put("highest_post_number", 2)
                            put("reply_count", 1)
                            put("views", 12)
                            put("like_count", 0)
                            put("created_at", nowIso)
                            put("last_posted_at", nowIso)
                            putJsonArray("posters") {
                                add(buildJsonObject {
                                    put("extras", "latest")
                                    put("user_id", 8)
                                })
                            }
                        })
                    }
                }
            }.toString()

            path == "/latest.json" -> 200 to buildJsonObject {
                putJsonArray("users") {
                    add(buildJsonObject {
                        put("id", 7)
                        put("username", "neo")
                        put("name", "Neo")
                        put("avatar_template", "/letter_avatar_proxy/v4/letter/n/3b82f6/{size}.png")
                    })
                }
                putJsonObject("topic_list") {
                    put("more_topics_url", JsonNull)
                    putJsonArray("topics") {
                        for (index in 1 until fixtureLength) {
                            add(buildJsonObject {
                                put("id", 901 + index)
                                put("title", "列表话题 $index")
                                put("category_id", 4)
                                put("posts_count", 1)
                                put("created_at", nowIso)
                            })
                        }
                        add(buildJsonObject {
                            put("id", 901)
                            put("title", "折叠屏沉浸阅读测试主帖")
                            put("fancy_title", "折叠屏沉浸阅读测试主帖")
                            put("category_id", 4)
                            put("posts_count", 2)
                            put("highest_post_number", 2)
                            put("reply_count", 1)
                            put("views", 120)
                            put("like_count", 8)
                            put("created_at", nowIso)
                            put("last_posted_at", nowIso)
                            putJsonArray("posters") {
                                add(buildJsonObject {
                                    put("extras", "latest")
                                    put("user_id", 7)
                                })
                            }
                        })
                    }
                }
            }.toString()

            path.startsWith("/t/901") -> 200 to buildJsonObject {
                put("id", 901)
                put("title", "折叠屏沉浸阅读测试主帖")
                put("category_id", 4)
                put("posts_count", 2)
                put("highest_post_number", 2)
                put("views", 120)
                put("like_count", 8)
                putJsonObject("details") {
                    put("notification_level", 1)
                    putJsonObject("created_by") {
                        put("id", 7)
                        put("username", "neo")
                    }
                }
                putJsonObject("post_stream") {
                    putJsonArray("stream") {
                        add(JsonPrimitive(9001))
                        add(JsonPrimitive(9002))
                    }
                    putJsonArray("posts") {
                        add(buildJsonObject {
                            put("id", 9001)
                            put("topic_id", 901)
                            put("post_number", 1)
                            put("user_id", 7)
                            put("username", "neo")
                            put("name", "Neo")
                            put("cooked", "<p>这是用于验证宽屏分栏与沉浸阅读收折控制的正文内容。</p>".repeat(fixtureLength))
                            put("post_type", 1)
                            put("created_at", nowIso)
                        })
                        add(buildJsonObject {
                            put("id", 9002)
                            put("topic_id", 901)
                            put("post_number", 2)
                            put("user_id", 8)
                            put("username", "alice")
                            put("name", "Alice")
                            put("cooked", "<p>折叠屏展开后可以一键收起左侧列表专注看帖。</p>")
                            put("post_type", 1)
                            put("created_at", nowIso)
                        })
                    }
                }
            }.toString()

            else -> 200 to "{}"
        }
    }
}
