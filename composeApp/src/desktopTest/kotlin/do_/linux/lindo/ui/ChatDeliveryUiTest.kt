package do_.linux.lindo.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import coil3.compose.LocalAsyncImagePreviewHandler
import do_.linux.lindo.Issue9SafetyTest
import do_.linux.lindo.core.network.*
import do_.linux.lindo.ui.components.LocalSiteVerificationRestoreVersion
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Offline replay of chat delivery at the WebView boundary.
 * Set LINDO_PREVIEW_DIR to an existing directory for before/after screenshots.
 */
@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class ChatDeliveryUiTest {
    private enum class Scenario {
        SEND_CHALLENGE, UPLOAD_CHALLENGE, ATTACHED_SEND_CHALLENGE,
        LATE_MESSAGE, MISSING_UPLOAD, MATCHING_UPLOAD
    }

    @Test fun refreshAfterChallengeDoesNotReplayTheWrite() = replay(Scenario.SEND_CHALLENGE)
    @Test fun challengeAfterUploadRetainsDraftAndFile() = replay(Scenario.ATTACHED_SEND_CHALLENGE)
    @Test fun failedUploadDoesNotSubmitTheDraftAutomatically() = replay(Scenario.UPLOAD_CHALLENGE)
    @Test fun earlierAttachmentEventCanArriveAfterLocalEcho() = replay(Scenario.LATE_MESSAGE)
    @Test fun serverEchoWithoutUploadIsDistinctFromLocalPreview() = replay(Scenario.MISSING_UPLOAD)
    @Test fun confirmedAttachmentSurvivesHistoryRefresh() = replay(Scenario.MATCHING_UPLOAD)

    private val file = """{"id":71,"original_filename":"demo.txt","url":"/uploads/default/original/1/abc.txt"}"""
    private val first = """{"id":1,"message":"起始消息","user":{"username":"bob"},"created_at":"2026-01-01T01:00:00Z"}"""
    private val incoming = """{"id":2,"message":"较早的附件","user":{"username":"bob"},"created_at":"2026-01-01T01:00:01Z","uploads":[$file]}"""
    private val challenge = 403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"

    private fun replay(scenario: Scenario) = runImageComposeUiTest(width = 390, height = 728) {
        val fixture = Issue9SafetyTest()
        val auth = UserApiKeyAuthManager
        val oldPicker = PlatformMediaPicker.launchPicker
        val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
        val state = CommunityPanelState("alice")
        val calls = CopyOnWriteArrayList<String>()
        val openedUrls = CopyOnWriteArrayList<String>()
        val sendBlocked = scenario == Scenario.SEND_CHALLENGE || scenario == Scenario.ATTACHED_SEND_CHALLENGE
        val withFile = scenario != Scenario.SEND_CHALLENGE && scenario != Scenario.LATE_MESSAGE
        val late = scenario == Scenario.LATE_MESSAGE
        val uploads = if (scenario == Scenario.MATCHING_UPLOAD) file else ""
        val own = """{"id":3,"message":"示例","user":{"username":"alice"},"created_at":"2026-01-01T01:00:02Z","uploads":[$uploads]}"""

        fun visible(text: String) = onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        fun awaitText(text: String) = waitUntil(timeoutMillis = 6_000) { visible(text) }

        fixture.setup()
        try {
            auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
            PlatformMediaPicker.launchPicker = { _, done -> done("demo.txt", "text/plain", byteArrayOf(1)) }
            PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                calls.add("UPLOAD")
                if (scenario == Scenario.UPLOAD_CHALLENGE) {
                    NetworkPolicyEngine.noteForegroundWriteChallenge()
                    NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                    challenge
                } else {
                    200 to file
                }
            }
            auth.webViewHttpExecutor = { url, method, form, headers ->
                when (method) {
                    "GET" -> {
                        check("/chat/api/channels/7/messages" in url)
                        assertEquals("https://linux.do/chat/c/-/7", headers["Referer"])
                        calls.add("GET")
                        val sent = "POST" in calls && !sendBlocked
                        val history = buildList {
                            add(first)
                            if (sent && late) add(incoming)
                            if (sent) add(own)
                        }
                        200 to """{"messages":[${history.joinToString(",")}]}"""
                    }
                    "POST" -> {
                        check(url.endsWith("/chat/7.json"))
                        assertEquals("https://linux.do/chat/c/-/7", headers["Referer"])
                        calls.add("POST")
                        assertEquals("示例", form?.get("message"))
                        val expectedId = if (withFile && scenario != Scenario.UPLOAD_CHALLENGE) "71" else null
                        assertEquals(expectedId, form?.get("upload_ids[]"))
                        if (sendBlocked) {
                            NetworkPolicyEngine.noteForegroundWriteChallenge()
                            NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                            challenge
                        } else {
                            200 to """{"success":"OK","message_id":3}"""
                        }
                    }
                    else -> error("Unexpected chat method: $method")
                }
            }
            state.open("https://linux.do/chat/c/-/7")
            state.drafts[7] = "示例"
            val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
            setContent {
                CompositionLocalProvider(
                    LocalPalette provides palette, LocalLinDoAnimations provides false,
                    LocalInspectionMode provides true, LocalAsyncImagePreviewHandler provides fixturePortraits
                ) {
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                        CommunityPanel(state) { openedUrls.add(it) }
                    }
                }
            }
            awaitText("起始消息")
            if (withFile) {
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                if (scenario == Scenario.UPLOAD_CHALLENGE) {
                    awaitText("上传失败")
                    assertEquals(listOf("GET", "UPLOAD"), calls.toList())
                    assertEquals("示例", state.drafts[7])
                    assertNull(state.attachments[7])
                    savePreview("chat-upload-403")
                    val enabled = onAllNodes(hasContentDescription("发送") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                    assertFalse(enabled, "Send must stay disabled while an upload failure banner is active")
                    assertTrue(visible("去验证"), "Upload challenge must expose a 去验证 button inside chat")
                    onAllNodesWithText("去验证").onFirst().performClick()
                    waitForIdle()
                    assertTrue(openedUrls.contains("https://linux.do/challenge#lindo-verify"))
                    onNodeWithContentDescription("关闭上传提示").performClick()
                    waitForIdle()
                    assertTrue(
                        onAllNodes(hasContentDescription("发送") and isEnabled()).fetchSemanticsNodes().isNotEmpty(),
                        "Dismissing upload error must re-enable text-only sending"
                    )
                    println("chat-probe $scenario enabled=$enabled calls=$calls")
                    return@runImageComposeUiTest
                }
                waitUntil(timeoutMillis = 6_000) { state.attachments[7]?.id == 71L }
            }

            onNodeWithContentDescription("发送").performClick()
            if (sendBlocked) {
                awaitText("需要完成站点验证")
                assertEquals("示例", state.drafts[7])
                if (withFile) assertEquals(71L, state.attachments[7]?.id)
                savePreview("chat-$scenario")
                val canVerify = visible("去验证")
                assertTrue(canVerify, "Chat send 403 challenge must show 去验证 inside the chat notice bar")
                onAllNodesWithText("去验证").onFirst().performClick()
                waitForIdle()
                assertTrue(openedUrls.contains("https://linux.do/challenge#lindo-verify"))
                onNodeWithContentDescription("刷新聊天").performClick()
                waitUntil(timeoutMillis = 6_000) { calls.last() == "GET" }
                waitForIdle()
                assertEquals(1, calls.count { it == "POST" })
                assertEquals(if (withFile) 1 else 0, calls.count { it == "UPLOAD" })
                assertEquals("示例", state.drafts[7])
                if (withFile) assertEquals(71L, state.attachments[7]?.id)
                assertTrue(
                    NetworkPolicyEngine.verifyAttentionNeeded,
                    "Foreground GET 200 refresh must NOT wipe verifyAttentionNeeded while write 403 challenge is unresolved"
                )
                assertTrue(visible("去验证"), "Persistent verify entry must remain visible after GET 200 refresh")
                println("chat-probe $scenario canVerify=$canVerify calls=$calls")
                return@runImageComposeUiTest
            }

            waitUntil(timeoutMillis = 6_000) { state.drafts[7] == null && !state.writing }
            val event = if (late) incoming else own
            val data = Json.parseToJsonElement("""{"type":"channel","channel_id":7,"message":$event}""")
            runOnIdle { state.receive(7, 90, assertNotNull(chatEventMessage(7, data))) }
            waitForIdle()
            val before = visible("demo.txt")
            assertEquals(
                late || uploads.isNotEmpty(),
                before,
                "Live MessageBus arrival must reconcile late attachments and missing-upload echoes immediately before manual refresh"
            )
            savePreview("chat-$scenario-before")
            onNodeWithContentDescription("刷新聊天").performClick()
            waitUntil(timeoutMillis = 6_000) { calls.last() == "GET" && visible("demo.txt") == (late || uploads.isNotEmpty()) }
            assertEquals(1, calls.count { it == "POST" })
            assertEquals(if (withFile) 1 else 0, calls.count { it == "UPLOAD" })
            onAllNodesWithText("demo.txt").assertCountEquals(if (late || uploads.isNotEmpty()) 1 else 0)
            if (late) onAllNodesWithText("较早的附件").assertCountEquals(1)
            if (late || uploads.isNotEmpty()) {
                onNodeWithText("demo.txt").performClick()
                waitForIdle()
                assertTrue(
                    openedUrls.contains("https://linux.do/uploads/default/original/1/abc.txt"),
                    "Non-image attachment must open via in-app web callback, got $openedUrls"
                )
            }
            savePreview("chat-$scenario-after")
            println("chat-probe $scenario fileBefore=$before fileAfter=${visible("demo.txt")} calls=$calls")
        } finally {
            PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
            PlatformMediaPicker.launchPicker = oldPicker
            fixture.reset()
        }
    }

    @Test
    fun attachWaitsForBriefPausedTransitionAfterFilePicker() = runImageComposeUiTest(width = 390, height = 728) {
        val fixture = Issue9SafetyTest()
        val auth = UserApiKeyAuthManager
        val oldPicker = PlatformMediaPicker.launchPicker
        val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
        val state = CommunityPanelState("alice")
        var uploadCount = 0
        fixture.setup()
        try {
            auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
            PlatformMediaPicker.launchPicker = { _, done ->
                // Simulate Android ActivityResult arriving before Activity.onResume flips paused=false.
                state.paused = true
                done("demo.txt", "text/plain", byteArrayOf(1, 2, 3))
                CoroutineScope(Dispatchers.Default).launch {
                    delay(80)
                    state.paused = false
                }
            }
            PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                uploadCount++
                200 to file
            }
            auth.webViewHttpExecutor = { _, method, _, _ ->
                if (method == "GET") 200 to """{"messages":[$first]}""" else 200 to """{"success":"OK"}"""
            }
            state.open("https://linux.do/chat/c/-/7")
            val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
            setContent {
                CompositionLocalProvider(
                    LocalPalette provides palette, LocalLinDoAnimations provides false,
                    LocalInspectionMode provides true, LocalAsyncImagePreviewHandler provides fixturePortraits
                ) {
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) { CommunityPanel(state) {} }
                }
            }
            waitUntil(timeoutMillis = 6_000) {
                onAllNodesWithText("起始消息", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithContentDescription("聊天工具").performClick()
            onNodeWithText("附加文件").performClick()
            waitUntil(timeoutMillis = 6_000) { state.attachments[7]?.id == 71L }
            assertEquals(1, uploadCount)
            assertEquals("demo.txt", state.attachments[7]?.name)
        } finally {
            PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
            PlatformMediaPicker.launchPicker = oldPicker
            fixture.reset()
        }
    }

    @Test
    fun verificationRestoreAfterBlockedAttachedSendPreservesDraftAndReusesAttachmentOnManualRetry() =
        runImageComposeUiTest(width = 390, height = 728) {
            val fixture = Issue9SafetyTest()
            val auth = UserApiKeyAuthManager
            val oldPicker = PlatformMediaPicker.launchPicker
            val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
            val state = CommunityPanelState("alice")
            val calls = CopyOnWriteArrayList<String>()
            var blockNextSend = true
            var restoreVersion by mutableIntStateOf(0)
            fixture.setup()
            try {
                auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
                PlatformMediaPicker.launchPicker = { _, done -> done("demo.txt", "text/plain", byteArrayOf(1)) }
                PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                    calls.add("UPLOAD")
                    200 to file
                }
                auth.webViewHttpExecutor = { url, method, form, _ ->
                    when (method) {
                        "GET" -> {
                            calls.add("GET")
                            200 to """{"messages":[$first]}"""
                        }
                        "POST" -> {
                            check(url.endsWith("/chat/7.json"))
                            assertEquals("示例", form?.get("message"))
                            assertEquals("71", form?.get("upload_ids[]"))
                            calls.add("POST")
                            if (blockNextSend) {
                                NetworkPolicyEngine.noteForegroundWriteChallenge()
                                NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                                challenge
                            } else {
                                200 to """{"success":"OK","message_id":3}"""
                            }
                        }
                        else -> error("Unexpected chat method: $method")
                    }
                }
                state.open("https://linux.do/chat/c/-/7")
                state.drafts[7] = "示例"
                val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette,
                        LocalLinDoAnimations provides false,
                        LocalInspectionMode provides true,
                        LocalAsyncImagePreviewHandler provides fixturePortraits,
                        LocalSiteVerificationRestoreVersion provides restoreVersion
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) {}
                        }
                    }
                }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("起始消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                waitUntil(timeoutMillis = 6_000) { state.attachments[7]?.id == 71L }

                onNodeWithContentDescription("发送").performClick()
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("需要完成站点验证", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(1, calls.count { it == "UPLOAD" })
                assertEquals(1, calls.count { it == "POST" })
                assertEquals("示例", state.drafts[7])
                assertEquals(71L, state.attachments[7]?.id)

                // Complete verification: notice clears, draft & attachment stay intact, and POST is NEVER auto-replayed
                blockNextSend = false
                NetworkPolicyEngine.updateVerifyAttentionNeeded(false)
                runOnIdle { restoreVersion = 1 }
                waitForIdle()
                assertEquals(1, calls.count { it == "POST" }, "Verification completion must never auto-replay blocked chat POST")
                assertEquals(1, calls.count { it == "UPLOAD" })
                assertEquals("示例", state.drafts[7])
                assertEquals(71L, state.attachments[7]?.id)

                // Explicit manual resend reuses upload_ids[]=71 without uploading again
                onNodeWithContentDescription("发送").performClick()
                waitUntil(timeoutMillis = 6_000) { state.drafts[7] == null && !state.writing }
                assertEquals(2, calls.count { it == "POST" })
                assertEquals(1, calls.count { it == "UPLOAD" }, "Manual resend after verification must reuse existing attachment id")
                assertNull(state.attachments[7])
            } finally {
                PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
                PlatformMediaPicker.launchPicker = oldPicker
                fixture.reset()
            }
        }

    private fun withScrollableChat(
        block: ComposeUiTest.(CommunityPanelState, (Int) -> Unit, List<String>) -> Unit
    ) = runImageComposeUiTest(width = 390, height = 728) {
        val fixture = Issue9SafetyTest()
        val auth = UserApiKeyAuthManager
        val state = CommunityPanelState("alice")
        var keyboard by mutableIntStateOf(0)
        val sent = CopyOnWriteArrayList<String>()
        val history = (11..40).joinToString(",") { id ->
            val quote = if (id == 40) ""","in_reply_to":{"id":15,"excerpt":"定位第十五条"}""" else ""
            """{"id":$id,"message":"历史消息$id","user":{"username":"bob"},"created_at":"2026-02-01T01:00:00Z"$quote}"""
        }
        fixture.setup()
        try {
            auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
            auth.webViewHttpExecutor = { url, method, form, _ ->
                when (method) {
                    "GET" -> {
                        val page = if ("target_message_id=11" in url) first else history
                        200 to """{"messages":[$page]}"""
                    }
                    "POST" -> {
                        sent.add(checkNotNull(form?.get("message")))
                        200 to """{"success":"OK","message_id":${40 + sent.size}}"""
                    }
                    else -> error("Unexpected method: $method")
                }
            }
            state.open("https://linux.do/chat/c/-/7")
            val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
            setContent {
                CompositionLocalProvider(
                    LocalPalette provides palette, LocalLinDoAnimations provides false,
                    LocalInspectionMode provides true, LocalAsyncImagePreviewHandler provides fixturePortraits
                ) {
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                        // Apply the same bottom constraint as the full-screen page's animated IME inset.
                        Box(Modifier.padding(bottom = keyboard.dp)) { CommunityPanel(state) {} }
                    }
                }
            }
            waitUntil(timeoutMillis = 6_000) { onAllNodesWithText("历史消息40").fetchSemanticsNodes().isNotEmpty() }
            block(state, { height -> runOnIdle { keyboard = height } }, sent)
        } finally {
            fixture.reset()
        }
    }

    @Test
    fun sentMessageStaysAboveComposerAsKeyboardResizes() = withScrollableChat { state, resize, sent ->
        val input = onNodeWithContentDescription("输入消息")
        fun send(text: String) {
            input.performTextInput(text)
            onNodeWithContentDescription("发送").performClick()
            waitUntil(timeoutMillis = 6_000) { state.drafts[7] == null }
            waitForIdle()
        }
        fun checkBottom(text: String) {
            onNodeWithText("回到最新").assertDoesNotExist()
            onNodeWithText("有新消息").assertDoesNotExist()
            val bubble = onNodeWithText(text).assertIsDisplayed().fetchSemanticsNode()
            val bottom = bubble.positionInRoot.y + bubble.size.height
            val viewport = onNode(hasScrollToIndexAction()).fetchSemanticsNode().boundsInRoot
            assertTrue(bottom > viewport.top && bottom <= viewport.bottom, "bubble bottom=$bottom, list=$viewport")
            assertTrue(viewport.bottom <= input.fetchSemanticsNode().boundsInRoot.top)
        }
        send("第一条")
        checkBottom("第一条")
        val separator = onNodeWithText("今天").fetchSemanticsNode().boundsInRoot
        assertTrue(separator.bottom < onNodeWithText("第一条").fetchSemanticsNode().boundsInRoot.top)
        for (height in listOf(96, 224, 320)) {
            resize(height)
            waitForIdle()
            if (height == 96) savePreview("chat-keyboard")
            checkBottom("第一条")
        }
        val long = (1..20).joinToString("\n") { "第${it}行" }
        send(long)
        checkBottom(long)
        savePreview("chat-long-message")
        onNode(hasScrollToIndexAction()).performScrollToKey(20L)
        onNodeWithText("回到最新").assertIsDisplayed()
        send("连续发送")
        checkBottom("连续发送")
        assertEquals(listOf("第一条", long, "连续发送"), sent.toList())
    }

    @Test
    fun directoryKeepsPositionAcrossRoomAndResetsForNewFilter() = withScrollableChat { state, _, _ ->
        runOnIdle {
            state.channels = (1..40).map { ChatChannel(it, "会话第${it}条", direct = true, unread = 0, preview = "最近消息") }
            state.back()
        }
        onNode(hasScrollToIndexAction()).performScrollToKey(23)
        val row = onNodeWithText("会话第26条")
        val before = row.fetchSemanticsNode().positionInRoot.y
        savePreview("directory-before")
        row.performClick()
        waitUntil(timeoutMillis = 6_000) { onAllNodesWithText("历史消息40").fetchSemanticsNodes().isNotEmpty() }
        savePreview("directory-detail")
        runOnIdle { state.back() }
        savePreview("directory-after")
        val after = row.assertIsDisplayed().fetchSemanticsNode().positionInRoot.y
        if (System.getenv("LINDO_PREVIEW_DIR") != null) println("return-position directory $before $after")
        assertEquals(before, after)
        onNodeWithText("私聊").performClick()
        onNodeWithText("会话第1条").assertIsDisplayed()
    }

    @Test
    fun readingHistoryPreservesPositionUntilExplicitJump() = withScrollableChat { state, resize, _ ->
        resize(300)
        onNodeWithText("定位第十五条").performClick()
        onNodeWithText("历史消息15").assertIsDisplayed()
        onNodeWithText("回到最新").performClick()
        onNodeWithText("历史消息40").assertIsDisplayed()
        onNode(hasScrollToIndexAction()).performScrollToKey("older")
        val anchor = onNodeWithText("历史消息12")
        savePreview("hist-before")
        val before = anchor.fetchSemanticsNode().positionInRoot.y
        onNodeWithText("查看更早的消息").performClick()
        waitUntil(timeoutMillis = 6_000) { onAllNodesWithText("起始消息").fetchSemanticsNodes().isNotEmpty() }
        savePreview("hist-after")
        assertEquals(before, anchor.fetchSemanticsNode().positionInRoot.y)
        runOnIdle { state.receive(7, 90, ChatMessage(41, "bob", "对方的新消息", "2026-01-01T01:00:00Z")) }
        onNodeWithText("有新消息").assertIsDisplayed()
        assertEquals(before, anchor.fetchSemanticsNode().positionInRoot.y)
        onNodeWithText("对方的新消息").assertDoesNotExist()
    }

    @Test
    fun outOfWindowArrivalShowsRefreshPromptAndPausesAutoRead() =
        runImageComposeUiTest(width = 390, height = 728) {
            val fixture = Issue9SafetyTest()
            val auth = UserApiKeyAuthManager
            val state = CommunityPanelState("alice")
            val calls = CopyOnWriteArrayList<String>()
            var refreshed = false
            val msg5 = """{"id":5,"message":"窗口消息五","user":{"username":"bob"},"created_at":"2026-01-01T01:05:00Z"}"""
            val msg6 = """{"id":6,"message":"窗口消息六","user":{"username":"bob"},"created_at":"2026-01-01T01:06:00Z"}"""
            fixture.setup()
            try {
                auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
                auth.webViewHttpExecutor = { _, method, _, _ ->
                    calls.add(method)
                    when (method) {
                        "GET" -> {
                            val list = if (refreshed) listOf(incoming, msg5, msg6) else listOf(msg5, msg6)
                            200 to """{"messages":[${list.joinToString(",")}]}"""
                        }
                        "PUT" -> 200 to """{"success":"OK"}"""
                        else -> error("Unexpected method: $method")
                    }
                }
                state.channels = listOf(ChatChannel(7, "bob", direct = true, unread = 1, lastId = 6L))
                state.open("https://linux.do/chat/c/-/7")
                val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette,
                        LocalLinDoAnimations provides false,
                        LocalInspectionMode provides true,
                        LocalAsyncImagePreviewHandler provides fixturePortraits
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) {}
                        }
                    }
                }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("窗口消息六", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                // Deliver an arrival older than the loaded window (id=2 < oldest loaded id=5)
                val data = Json.parseToJsonElement("""{"type":"channel","channel_id":7,"message":$incoming}""")
                runOnIdle { state.receive(7, 90, assertNotNull(chatEventMessage(7, data))) }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("有新消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(0, calls.count { it == "PUT" }, "Auto-read must stay paused while an out-of-window gap is active")

                // Tapping "有新消息" refreshes the window and reconciles the missing message
                refreshed = true
                onNodeWithText("有新消息").performClick()
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("较早的附件", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertTrue(onAllNodesWithText("有新消息", substring = true).fetchSemanticsNodes().isEmpty())
            } finally {
                fixture.reset()
            }
        }

    @Test
    fun verificationRestoreAfterFailedUploadKeepsSendBlockedUntilRetriedOrAbandoned() =
        runImageComposeUiTest(width = 390, height = 728) {
            val fixture = Issue9SafetyTest()
            val auth = UserApiKeyAuthManager
            val oldPicker = PlatformMediaPicker.launchPicker
            val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
            val state = CommunityPanelState("alice")
            val calls = CopyOnWriteArrayList<String>()
            var blockUpload = true
            var restoreVersion by mutableIntStateOf(0)
            fixture.setup()
            try {
                auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
                PlatformMediaPicker.launchPicker = { _, done -> done("demo.txt", "text/plain", byteArrayOf(1, 2, 3)) }
                PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                    calls.add("UPLOAD")
                    if (blockUpload) {
                        NetworkPolicyEngine.noteForegroundWriteChallenge()
                        NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                        challenge
                    } else {
                        200 to file
                    }
                }
                auth.webViewHttpExecutor = { _, method, form, _ ->
                    calls.add(method)
                    when (method) {
                        "GET" -> 200 to """{"messages":[$first]}"""
                        "POST" -> {
                            assertEquals("71", form?.get("upload_ids[]"))
                            200 to """{"success":"OK","message_id":3}"""
                        }
                        else -> error("Unexpected method: $method")
                    }
                }
                state.open("https://linux.do/chat/c/-/7")
                state.drafts[7] = "示例"
                val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette,
                        LocalLinDoAnimations provides false,
                        LocalInspectionMode provides true,
                        LocalAsyncImagePreviewHandler provides fixturePortraits,
                        LocalSiteVerificationRestoreVersion provides restoreVersion
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) {}
                        }
                    }
                }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("起始消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("上传失败", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(1, calls.count { it == "UPLOAD" })
                assertEquals(0, calls.count { it == "POST" })

                // Complete site verification WITHOUT dismissing upload banner:
                // Send MUST remain disabled so user cannot accidentally send plain text without attachment!
                blockUpload = false
                NetworkPolicyEngine.updateVerifyAttentionNeeded(false)
                runOnIdle { restoreVersion = 1 }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("重试上传", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                val sendEnabledAfterVerify =
                    onAllNodes(hasContentDescription("发送") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                assertFalse(sendEnabledAfterVerify, "Send MUST stay disabled after verification until pending attachment succeeds or is abandoned")
                assertEquals(0, calls.count { it == "POST" })

                // Tapping 重试上传 uploads retained bytes and enables Send with upload_ids[]=71
                onNodeWithText("重试上传").performClick()
                waitUntil(timeoutMillis = 6_000) { state.attachments[7]?.id == 71L }
                assertEquals(2, calls.count { it == "UPLOAD" })
                assertTrue(
                    onAllNodes(hasContentDescription("发送") and isEnabled()).fetchSemanticsNodes().isNotEmpty(),
                    "Send must re-enable once pending upload succeeds"
                )
                onNodeWithContentDescription("发送").performClick()
                waitUntil(timeoutMillis = 6_000) { state.drafts[7] == null && !state.writing }
                assertEquals(1, calls.count { it == "POST" })
            } finally {
                PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
                PlatformMediaPicker.launchPicker = oldPicker
                fixture.reset()
            }
        }

    @Test
    fun unsupportedFileTypeAnd413UploadFailuresDisplayConcreteServerReason() =
        runImageComposeUiTest(width = 390, height = 728) {
            val fixture = Issue9SafetyTest()
            val auth = UserApiKeyAuthManager
            val oldPicker = PlatformMediaPicker.launchPicker
            val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
            val state = CommunityPanelState("alice")
            var uploadResp = 422 to """{"errors":["很抱歉，您尝试上传的文件不受支持（授权的扩展名：jpg, png, webp）。"]}"""
            fixture.setup()
            try {
                auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
                PlatformMediaPicker.launchPicker = { _, done -> done("bad.exe", "application/octet-stream", byteArrayOf(1)) }
                PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ -> uploadResp }
                auth.webViewHttpExecutor = { _, method, _, _ ->
                    if (method == "GET") 200 to """{"messages":[$first]}""" else 200 to """{"success":"OK"}"""
                }
                state.open("https://linux.do/chat/c/-/7")
                state.drafts[7] = "示例"
                val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette,
                        LocalLinDoAnimations provides false,
                        LocalInspectionMode provides true,
                        LocalAsyncImagePreviewHandler provides fixturePortraits
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) {}
                        }
                    }
                }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("起始消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("授权的扩展名：jpg, png, webp", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertFalse(onAllNodes(hasContentDescription("发送") and isEnabled()).fetchSemanticsNodes().isNotEmpty())
                onNodeWithContentDescription("关闭上传提示").performClick()
                waitForIdle()

                uploadResp = 413 to "<html>413 Request Entity Too Large</html>"
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("HTTP 413", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
            } finally {
                PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
                PlatformMediaPicker.launchPicker = oldPicker
                fixture.reset()
            }
        }

    @Test
    fun openChatRoomAutoSyncsNewMessagesWhenNotificationNudgeOrChannelLastIdAdvancesWithoutMessageBus() =
        runImageComposeUiTest(width = 390, height = 728) {
            val fixture = Issue9SafetyTest()
            val auth = UserApiKeyAuthManager
            val state = CommunityPanelState("alice")
            val backgroundHeaders = CopyOnWriteArrayList<Boolean>()
            var latestPayload = """{"messages":[$first]}"""
            fixture.setup()
            try {
                auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
                state.channels = listOf(
                    ChatChannel(
                        id = 7,
                        title = "Bob",
                        direct = true,
                        unread = 0,
                        preview = "起始消息",
                        lastId = 10L,
                        peer = "bob"
                    )
                )
                auth.webViewHttpExecutor = { _, method, _, headers ->
                    if (method == "GET") {
                        backgroundHeaders.add(headers["Discourse-Background"] == "true")
                        200 to latestPayload
                    } else {
                        200 to """{"success":"OK"}"""
                    }
                }
                state.open("https://linux.do/chat/c/-/7")
                val palette = buildLinDoPalette(true, visualStyle = LinDoVisualStyle.STANDARD)
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette,
                        LocalLinDoAnimations provides false,
                        LocalInspectionMode provides true,
                        LocalAsyncImagePreviewHandler provides fixturePortraits
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) {}
                        }
                    }
                }
                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("起始消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(listOf(false), backgroundHeaders.toList())

                val replyMsg = """{"id":19,"chat_channel_id":7,"message":"通知到达后的实时新消息","created_at":"2026-12-12T08:02:00Z","user":{"username":"bob"}}"""
                latestPayload = """{"messages":[$first,$replyMsg]}"""
                runOnIdle { state.nudgePoll() }

                waitUntil(timeoutMillis = 6_000) {
                    onAllNodesWithText("通知到达后的实时新消息", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(listOf(false, true), backgroundHeaders.toList())
                assertEquals(19L, state.channels?.firstOrNull()?.lastId)
                assertEquals("通知到达后的实时新消息", state.channels?.firstOrNull()?.preview)
            } finally {
                fixture.reset()
            }
        }
}
