package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import do_.linux.lindo.core.network.*
import coil3.asImage
import java.io.File
import javax.imageio.ImageIO
import javax.swing.SwingUtilities
import kotlin.test.*

// Exercise the real post avatar at both thumbnail sizes without touching the CDN.
@OptIn(coil3.annotation.ExperimentalCoilApi::class)
internal val fixturePortraits = coil3.compose.AsyncImagePreviewHandler { request ->
    val pose = when {
        "moon" in request.data.toString() -> "rest"
        "cloud" in request.data.toString() -> "reading"
        else -> "greeting"
    }
    val name = "src/commonMain/composeResources/drawable/lindo_mascot_$pose.png"
    val file = listOf(File(name), File("composeApp/$name")).first { it.exists() }
    val image = org.jetbrains.skia.Image.makeFromEncoded(file.readBytes())
    org.jetbrains.skia.Bitmap.makeFromImage(image).asImage()
}

@OptIn(ExperimentalTestApi::class)
internal fun ComposeUiTest.savePreview(name: String) {
    val dir = System.getenv("LINDO_PREVIEW_DIR") ?: return
    waitForIdle()
    val capture = Runnable {
        ImageIO.write(onAllNodes(isRoot())[0].captureToImage().toAwtImage(), "png", File(dir, "$name.png"))
    }
    if (SwingUtilities.isEventDispatchThread()) capture.run() else SwingUtilities.invokeAndWait(capture)
}

@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class ChatPanelUiTest {
    @Test fun standardLight() = preview(false, false)
    @Test fun standardDark() = preview(true, false)
    @Test fun lightweightLight() = preview(false, true)
    @Test fun lightweightDarkNarrow() = preview(true, true, 320, 1.18f)

    private fun preview(dark: Boolean, light: Boolean, width: Int = 390, scale: Float = 1f) =
        runDesktopComposeUiTest(width = width, height = 800) {
            useTestImageLoader()
            val theme = if (light) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD
            val palette = buildLinDoPalette(dark, visualStyle = theme)
            val sample = (if (light) "lightweight" else "standard") + (if (dark) "-dark" else "-light")
            val state = CommunityPanelState("reader")
            state.open("https://linux.do/chat")
            val auth = UserApiKeyAuthManager
            val previous = auth.platformHandlesChallengeAndRateLimit
            val old = auth.requireBrowserTransportOnly
            val executor = auth.webViewHttpExecutor
            val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
            val oldPicker = PlatformMediaPicker.launchPicker
            val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
            val history = kotlinx.coroutines.CompletableDeferred<Unit>()
            try {
                auth.requireBrowserTransportOnly = true
                auth.platformHandlesChallengeAndRateLimit = true
                auth.restorePersistedSession(AuthenticatedUserProfile(userId = 1, username = "reader", displayName = "测试", trustLevel = 1), null, "_t=fixture")
                LinuxDoRepository.clearTransientRateLimit()
                LinuxDoRepository.clearChallengeCooldown()
                PlatformMediaPicker.launchPicker = { _, done -> done("日落.jpg","image/jpeg", byteArrayOf(1,2,3)) }
                PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                    requests.add("UPLOAD")
                    200 to """{"id":71,"original_filename":"日落.jpg","url":"/uploads/default/original/1/abc.jpg"}"""
                }
                auth.webViewHttpExecutor = { _, method, form, headers ->
                    requests.add(method)
                    if (method == "GET") {
                        history.await()
                        200 to """{"messages":[
                          {"id":1,"user":{"username":"lin","avatar_template":"/user_avatar/linux.do/lin/{size}/1.png"},"message":"昨天拍的照片整理好了吗？","created_at":"2026-12-11T09:01:00Z"},
                          {"id":2,"user":{"username":"reader"},"message":"刚整理好，挑了几张日落的。","created_at":"2026-12-11T09:04:00Z"},
                          {"id":3,"user":{"username":"lin","avatar_template":"/user_avatar/linux.do/lin/{size}/1.png"},"message":"好呀！湖边那张我很喜欢。","created_at":"2026-12-12T10:12:00Z"},
                          {"id":4,"user":{"username":"lin","avatar_template":"/user_avatar/linux.do/lin/{size}/1.png"},"message":"下周去山里看看吗？听说那里的银杏黄了。","created_at":"2026-12-12T10:13:00Z"},
                          {"id":5,"user":{"username":"reader"},"in_reply_to":{"id":4,"user":{"username":"lin"},"excerpt":"下周去山里看看吗？"},"message":"周六可以，我们坐早班车。","created_at":"2026-12-12T10:17:00Z"}
                        ]}"""
                    } else if (method == "PUT") {
                        assertEquals("true", headers["Discourse-Background"])
                        assertEquals("5", form?.get("message_id"))
                        200 to """{"success":"OK"}"""
                    } else {
                        assertEquals("3", form?.get("in_reply_to_id"))
                        assertEquals("71", form?.get("upload_ids[]"))
                        429 to """{"errors":["请求过于频繁"]}"""
                    }
                }
                setContent {
                    CompositionLocalProvider(LocalPalette provides palette, LocalLinDoAnimations provides false,
                        androidx.compose.ui.platform.LocalInspectionMode provides true,
                        coil3.compose.LocalAsyncImagePreviewHandler provides fixturePortraits,
                        LocalDensity provides Density(1f, scale)) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) { CommunityPanel(state) {} }
                    }
                }
                runOnIdle { state.channels = listOf(
                    ChatChannel(7, "小林", true, 2, "下周去山里看看吗？", "2026-12-12T10:13:00Z", lastId = 5, peer = "lin", avatar = "/user_avatar/linux.do/lin/{size}/1.png"),
                    ChatChannel(8, "Moonlight", true, 0, "收到，谢谢！", "2026-12-11T10:12:00Z", peer = "moon", avatar = "/user_avatar/linux.do/moon/{size}/1.png"),
                    ChatChannel(9, "云游四方", true, 0, "明天见", "2026-12-10T10:12:00Z", peer = "cloud", avatar = "/user_avatar/linux.do/cloud/{size}/1.png"),
                    ChatChannel(11, "开发调优", false, 3, "有人试过新的版本吗？", "2026-12-12T10:01:00Z"),
                    ChatChannel(12, "日常闲聊", false, 0, "周末大家都去哪儿玩？", "2026-12-11T10:00:00Z")
                ) }
                savePreview("chat-$sample-list")
                assertTrue(requests.isEmpty())
                onNodeWithText("小林").performClick()
                waitUntil(timeoutMillis = 6000) { requests.isNotEmpty() }
                onNodeWithContentDescription("正在加载聊天记录").assertExists()
                history.complete(Unit)
                waitUntil(timeoutMillis = 6000) { onAllNodesWithText("周六可以，我们坐早班车。").fetchSemanticsNodes().isNotEmpty() }
                waitForIdle()
                repeat(10) {
                    mainClock.advanceTimeBy(150)
                    waitForIdle()
                }
                waitUntil(timeoutMillis = 2500) { state.pendingReads[7] == null }
                assertEquals(5L, state.readThrough[7], "calls=$requests attempted=${state.attempted} pending=${state.pendingReads}")
                onNodeWithText("下周去山里看看吗？").performClick()
                onAllNodesWithContentDescription("lin").onFirst().performClick()
                onNodeWithText("复制用户名").performClick()
                onNodeWithText("复制用户名").assertDoesNotExist()
                mainClock.advanceTimeBy(1200)
                onNodeWithContentDescription("输入消息").performTextInput("早上八点出发？")
                savePreview("chat-$sample-detail")
                onNodeWithContentDescription("聊天工具").performClick()
                for (title in listOf("附加文件", "插入日期/时间", "插入模板", "富文本", "格式工具栏")) {
                    onNodeWithText(title).assertExists()
                }
                mainClock.advanceTimeBy(500)
                savePreview("tools-$sample")
                onNodeWithText("插入日期/时间").performClick()
                onNodeWithText("插入").performClick()
                runOnIdle {
                    assertTrue(state.drafts[7]!!.contains("[date="))
                    state.chatTemplates = listOf(do_.linux.lindo.core.compose.ForumTemplate(1, "问候", "你好 %{chat_channel_name}", emptyList(), 1))
                }
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("插入模板").performClick()
                waitUntil(timeoutMillis = 2500) { onAllNodesWithText("问候").fetchSemanticsNodes().isNotEmpty() }
                onNodeWithText("问候").performClick()
                runOnIdle { assertTrue(state.drafts[7]!!.endsWith("你好 小林")) }
                onNodeWithContentDescription("输入消息").performTextReplacement("早上八点出发？")
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("富文本").performClick()
                onNodeWithText("格式工具栏").performClick()
                onNodeWithContentDescription("关闭聊天工具").performClick()
                mainClock.advanceTimeBy(500)
                onNodeWithContentDescription("加粗").performClick()
                onNodeWithContentDescription("输入消息").performTextInput("集合")
                runOnIdle { assertEquals("早上八点出发？**集合**", state.drafts[7]) }
                savePreview("format-$sample")
                onNodeWithContentDescription("输入消息").performTextReplacement("早上八点出发？")
                onNodeWithText("好呀！湖边那张我很喜欢。").performTouchInput { longClick() }
                onNodeWithText("回复").performClick()
                onNodeWithContentDescription("取消回复").assertExists()
                runOnIdle { assertEquals(3L, state.replies[7]?.id) }
                mainClock.advanceTimeBy(500)
                onNodeWithText("复制").assertDoesNotExist()
                savePreview("chat-$sample-reply")
                onNodeWithContentDescription("取消回复").performClick()
                runOnIdle { assertNull(state.replies[7]) }
                onNodeWithText("好呀！湖边那张我很喜欢。").performTouchInput { swipeLeft() }
                onNodeWithContentDescription("取消回复").assertExists()
                runOnIdle {
                    state.receive(7, 40, ChatMessage(6, "lin", "收到新消息", "2026-12-12T10:20:00Z"))
                    state.receive(7, 41, ChatMessage(6, "lin", "收到新消息", "2026-12-12T10:20:00Z"))
                }
                waitUntil(timeoutMillis = 6000) { onAllNodesWithText("收到新消息").fetchSemanticsNodes().size == 1 }
                onNodeWithText("有新消息").assertDoesNotExist()
                runOnIdle { state.receive(7, 42, null) }
                onNodeWithText("有新消息").assertExists()
                assertEquals(listOf("GET", "PUT"), requests.toList())
                onNodeWithContentDescription("聊天工具").performClick()
                onNodeWithText("附加文件").performClick()
                waitUntil(timeoutMillis = 3000) { state.attachments[7]?.id == 71L }
                onNodeWithContentDescription("移除附件").assertExists()
                onNodeWithContentDescription("发送").performClick()
                waitUntil(timeoutMillis = 6000) { onAllNodesWithText("草稿已保留", substring = true).fetchSemanticsNodes().isNotEmpty() }
                assertEquals("早上八点出发？", state.drafts[7])
                assertEquals(3L, state.replies[7]?.id)
                assertEquals(71L, state.attachments[7]?.id)
                assertEquals(listOf("GET", "PUT", "UPLOAD", "POST"), requests.toList())
                runOnIdle { state.back() }
                onNodeWithContentDescription("2 条未读").assertDoesNotExist()
                onNodeWithContentDescription("3 条未读").assertExists()
                onNodeWithText("草稿 · 早上八点出发？").assertExists()
            } finally {
                history.complete(Unit)
                auth.logout()
                PlatformMediaPicker.launchPicker = oldPicker
                PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
                auth.webViewHttpExecutor = executor
                auth.platformHandlesChallengeAndRateLimit = previous
                auth.requireBrowserTransportOnly = old
                LinuxDoRepository.clearTransientRateLimit()
                LinuxDoRepository.clearChallengeCooldown()
            }
        }

    @Test fun attachmentOnlyEventAndTimezone() {
        val event = kotlinx.serialization.json.Json.parseToJsonElement("""{"type":"channel","channel_id":7,
            "message":{"id":5,"user":{"username":"a"},"message":"","created_at":"2026-12-12T10:12:00Z",
            "uploads":[{"id":91,"original_filename":"图.jpg","url":"/uploads/default/abc.jpg"},
            {"id":12,"url":"https://not-linux.invalid/pic.png"},{"id":34,"url":"/uploads/%2e%2E/settings"}]}}""")
        val message = assertNotNull(chatEventMessage(7, event))
        assertEquals(91L, message.attachments.single().id)
        assertTrue(message.attachments.single().image)
        assertEquals("图.jpg", message.asQuote().text)
        assertNull(chatEventMessage(9, event))
        assertEquals("见面 2026/11/11 01:07", chatDisplay("""**见面** [date=2026-11-10 time=17:07:00 timezone="UTC"]""",
            java.time.ZoneId.of("Asia/Shanghai")).text)
    }

    @Test fun onlyConfirmedReadsChangeBadgesAndThreadCountsAreSeparate() {
        val state = CommunityPanelState("reader")
        val first = ChatChannel(7, "A", true, 3, lastId = 8, threadUnread = 1)
        val second = ChatChannel(8, "B", true, 2, cursor = 4)
        state.channels = listOf(first, second)
        state.confirmRead(first, 7, 8)
        assertEquals(1, state.remaining(first))
        assertEquals(2, state.remaining(second))
        assertTrue(state.hasUnreadDirect)
        state.confirmRead(second, 8, 20)
        state.channels = listOf(second, ChatChannel(9, "Public", false, 4))
        assertFalse(state.hasUnreadDirect)
        assertEquals(2, state.remaining(second.copy(cursor = 5)))
        assertEquals(3, state.remaining(first.copy(lastId = 9)))
        state.confirmRead(first, 7, 5)
        assertEquals(8L, state.readThrough[7])
        assertEquals(3, CommunityPanelState("other").remaining(first))
    }

    @Test fun loadingDoesNotLookEmptyAndFiltersAreLocal() = runDesktopComposeUiTest(width = 390, height = 800) {
        val state = CommunityPanelState("reader")
        state.open("https://linux.do/chat")
        setContent {
            CompositionLocalProvider(LocalPalette provides buildLinDoPalette(false)) { CommunityPanel(state) {} }
        }
        onNodeWithText("暂时没有会话").assertDoesNotExist()
        onNodeWithContentDescription("正在加载会话").assertExists()
        runOnIdle { state.channels = listOf(ChatChannel(7, "园丁", true, 2), ChatChannel(8, "茶馆", false, 0)) }
        onNodeWithText("未读").performClick()
        onNodeWithText("茶馆").assertDoesNotExist()
        onNodeWithText("园丁").assertExists()
        onNodeWithText("全部").performClick()
        onNodeWithText("茶馆").assertExists()
        onNodeWithTag("chat-search").performTextInput("无匹配")
        onNodeWithText("没有匹配的会话").assertExists()
        onNodeWithContentDescription("清空搜索").performClick()
        onNodeWithText("园丁").assertExists()
    }
}
