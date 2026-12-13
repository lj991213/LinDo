package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.ui.Modifier
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import do_.linux.lindo.core.compose.ComposerAction
import do_.linux.lindo.core.compose.LocalComposerDrafts
import do_.linux.lindo.core.network.*
import do_.linux.lindo.core.model.PostItemModel
import javax.swing.SwingUtilities
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class ComposerFormValidationTest {

    @BeforeTest
    fun setUp() {
        resetState()
        CookieSentinel.ingestRawCookieString("_t=valid_test_token", domain = "linux.do", hostOnly = true)
        UserApiKeyAuthManager.onSessionAuthenticated(
            AuthenticatedUserProfile(
                userId = 1001,
                username = "tester",
                displayName = "Tester",
                avatarTemplate = "/user_avatar/linux.do/tester/{size}/1_2.png",
                trustLevel = 2
            )
        )
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            when {
                url.contains("/drafts/") -> 200 to """{"draft":null,"draft_sequence":1}"""
                url.contains("/tags/filter/search.json") -> {
                    if (url.contains("selected_tag_ids")) {
                        200 to """{"results":[{"id":42,"name":"快问快答","count":100}]}"""
                    } else {
                        200 to """{"results":[{"id":42,"name":"快问快答","count":100}],"required_tag_group":{"name":"类版块组"}}"""
                    }
                }
                else -> 200 to "{}"
            }
        }
    }

    @AfterTest
    fun tearDown() {
        resetState()
    }

    private fun resetState() {
        SavedAccounts.resetForTest()
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LocalComposerDrafts.clearAll()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
    }

    private fun <T> onEdt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var res: Result<T>? = null
        SwingUtilities.invokeAndWait { res = runCatching(block) }
        return res!!.getOrThrow()
    }

    @Test
    fun erasingWhileTheParentStillHasItsOriginalValueEmitsTheDeletion() = runDesktopComposeUiTest(width = 500, height = 680) {
        val edits = mutableListOf<String>()
        setContent {
            MaterialTheme {
                LinDoMarkdownWorkbench(rawValue = "", onRawValueChange = { edits += it }, placeholder = "回复")
            }
        }
        onEdt { onNode(hasSetTextAction()).performTextInput("临时输入") }
        waitForIdle()
        onEdt { onNode(hasSetTextAction()).performTextClearance() }
        assertEquals(listOf("临时输入", ""), edits)
    }

    @Test
    fun deletingRestoredReplyClosesWithoutPromptAndReopensEmpty() = runDesktopComposeUiTest(width = 650, height = 810) {
        val visible = mutableStateOf(true)
        val navigation = ComposerExitInterceptor()
        val previous = UserApiKeyAuthManager.webViewHttpExecutor!!
        val serverBody = java.util.concurrent.atomic.AtomicReference<String?>("要删掉的旧草稿")
        val deleted = java.util.concurrent.atomic.AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
            when {
                !url.contains("drafts/topic_42") -> previous(url, method, form, headers)
                method == "DELETE" -> {
                    assertTrue(url.endsWith("sequence=7"))
                    serverBody.set(null); deleted.incrementAndGet()
                    200 to """{"success":true}"""
                }
                else -> 200 to if (serverBody.get() != null) """{"draft_sequence":7,"draft":{"reply":"要删掉的旧草稿"}}"""
                    else """{"draft_sequence":7,"draft":null}"""
            }
        }
        setContent {
            if (visible.value) MaterialTheme {
                ComposerSheet(action = ComposerAction.REPLY, topicId = 42, topicTitle = "原帖标题",
                    exitInterceptor = navigation, onDismiss = { visible.value = false }, onPublished = { error("must not publish") })
            }
        }
        waitUntil(timeoutMillis = 5000L) { onEdt { onAllNodesWithText("要删掉的旧草稿").fetchSemanticsNodes().isNotEmpty() } }
        var navigated = false
        onEdt {
            onNode(hasSetTextAction()).performTextClearance()
            navigation.guardNavigation { navigated = true }
        }
        waitUntil(timeoutMillis = 5000L) { onEdt { navigated && !visible.value } }
        assertEquals(1, deleted.get())
        assertNull(LocalComposerDrafts.get("tester", "topic_42"))
        onEdt { visible.value = true }
        waitUntil(timeoutMillis = 5000L) { onEdt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() } }
        onEdt {
            onAllNodesWithText("要删掉的旧草稿").assertCountEquals(0)
            onAllNodesWithText("保存草稿？").assertCountEquals(0)
        }
    }

    @Test
    fun siteTemplateInsertsInCurrentDraftFromMoreToolsAndTracksOnlySelectedTemplate() = runDesktopComposeUiTest(width = 650, height = 870) {
        val previous = UserApiKeyAuthManager.webViewHttpExecutor!!
        val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
            when {
                url.endsWith("/discourse_templates") -> {
                    calls.add(method)
                    200 to """{"templates":[{"id":7,"title":"周报","content":"你好 %{my_username}","tags":["weekly"],"usages":2}]}"""
                }
                url.endsWith("/discourse_templates/7/use") -> { calls.add(method); 200 to "{}" }
                else -> previous(url, method, form, headers)
            }
        }
        setContent {
            MaterialTheme { ComposerSheet(action = ComposerAction.NEW_TOPIC, onDismiss = {}, onPublished = { error("must not publish") }) }
        }
        waitUntil(timeoutMillis = 5000L) { onEdt { onAllNodesWithContentDescription("更多工具").fetchSemanticsNodes().isNotEmpty() } }
        onEdt {
            val fields = onAllNodes(hasSetTextAction())
            fields.onFirst().performTextInput("我的标题")
            fields.onLast().performTextInput("开头结尾")
            fields.onLast().performTextInputSelection(androidx.compose.ui.text.TextRange(2))
            onNodeWithContentDescription("更多工具").performClick()
        }
        onEdt { onNodeWithText("插入模板").performScrollTo().performClick() }
        waitUntil(timeoutMillis = 5000L) { onEdt { onAllNodesWithText("周报").fetchSemanticsNodes().isNotEmpty() } }
        onEdt {
            onNodeWithText("搜索模板").performTextInput("weekly")
            onNodeWithText("周报").performClick()
        }
        waitUntil(timeoutMillis = 5000L) { calls.toList() == listOf("GET", "POST") }
        onEdt {
            onAllNodes(hasSetTextAction()).onFirst().assertTextContains("我的标题")
            onAllNodes(hasSetTextAction()).onLast().assertTextContains("开头\n\n你好 tester\n\n结尾")
        }
    }

    @Test
    fun newTopicDoesNotShowEagerValidationBannersUntilSubmitAttempted() = runDesktopComposeUiTest(
        width = 1100,
        height = 760
    ) {
        val palette = buildLinDoPalette(isDark = true, option = BrandThemeOption.OFFICIAL_GOLD)
        setContent {
            CompositionLocalProvider(
                LocalPalette provides palette,
                LocalLinDoDarkTheme provides true,
                LocalLinDoAnimations provides false
            ) {
                MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                    ComposerSheet(
                        action = ComposerAction.NEW_TOPIC,
                        initialCategoryId = 4,
                        onDismiss = {},
                        onPublished = {}
                    )
                }
            }
        }

        waitUntil(timeoutMillis = 5_000L) {
            onEdt { onAllNodesWithText("选择标签", substring = true).fetchSemanticsNodes().isNotEmpty() }
        }
        waitForIdle()

        // 1. On initial entry: must NOT show eager "需选标签：类版块组" or "请填写标题" or "还差"
        onEdt {
            onAllNodesWithText("需选标签：类版块组", substring = true).assertCountEquals(0)
            onAllNodesWithText("请填写标题", substring = true).assertCountEquals(0)
            onAllNodesWithText("还差", substring = true).assertCountEquals(0)
        }

        // 2. Typing 2 characters in title must NOT pop an eager "标题还差" row before clicking 发布
        onEdt {
            onAllNodes(hasSetTextAction()).onFirst().performTextInput("测试")
        }
        waitForIdle()
        onEdt {
            onAllNodesWithText("标题还差", substring = true).assertCountEquals(0)
            onAllNodesWithText("需选标签：类版块组", substring = true).assertCountEquals(0)
        }

        onEdt { onNodeWithContentDescription("预览").performClick() }
        onEdt { onNodeWithContentDescription("继续编辑").performClick() }
        onEdt { onAllNodes(hasSetTextAction()).onFirst().assertTextContains("测试") }

        // 3. Clicking 发布 triggers form-style inline validation highlights on the incomplete fields/chips
        waitUntil(timeoutMillis = 3_000L) {
            runCatching {
                onEdt { onNodeWithContentDescription("发布").assertIsEnabled() }
                true
            }.getOrDefault(false)
        }
        onEdt {
            onNodeWithContentDescription("发布").performClick()
        }
        waitUntil(timeoutMillis = 3_000L) {
            onEdt {
                onAllNodesWithText("需选标签：类版块组", substring = true).fetchSemanticsNodes().isNotEmpty() &&
                    onAllNodesWithText("标题还差", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
        }

        // 4. Completing the title clears the title error immediately without affecting other fields
        onEdt {
            onAllNodes(hasSetTextAction()).onFirst().performTextReplacement("测试一个完整合规的话题标题")
        }
        waitForIdle()
        onEdt {
            onAllNodesWithText("标题还差", substring = true).assertCountEquals(0)
        }
    }

    @Test
    fun attachmentButtonPreservesDraftAndUploadsOnce() = runDesktopComposeUiTest(width = 390, height = 680) {
        val oldPicker = PlatformMediaPicker.launchPicker
        val oldUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
        val uploads = java.util.concurrent.atomic.AtomicInteger()
        val response = kotlinx.coroutines.CompletableDeferred<Pair<Int, String>>()
        try {
            PlatformMediaPicker.launchPicker = { filter, picked ->
                assertEquals("*/*", filter)
                picked("log.zip", "application/zip", byteArrayOf(1, 2))
            }
            PlatformMediaPicker.webViewBinaryUploadExecutor = { name, mime, bytes ->
                assertEquals("log.zip", name)
                assertEquals("application/zip", mime)
                assertContentEquals(byteArrayOf(1, 2), bytes)
                uploads.incrementAndGet()
                response.await()
            }
            setContent {
                MaterialTheme {
                    ComposerSheet(action = ComposerAction.REPLY, topicId = 77383, topicTitle = "附件测试",
                        onDismiss = {}, onPublished = { error("Attachment selection must not publish") })
                }
            }
            waitUntil(timeoutMillis = 5000L) { onEdt { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() } }
            onEdt {
                onNode(hasSetTextAction()).performTextReplacement("保留正文")
                onNodeWithContentDescription("上传附件").performClick()
            }
            waitUntil(timeoutMillis = 5000L) { uploads.get() > 0 }
            onEdt {
                onNodeWithContentDescription("上传附件").assertIsNotEnabled()
                onNodeWithContentDescription("图片").assertIsNotEnabled()
                onNodeWithContentDescription("发送").assertIsNotEnabled()
            }
            response.complete(200 to """{"original_filename":"log.zip","short_url":"upload://test.zip","url":"/uploads/test.zip"}""")
            waitUntil(timeoutMillis = 5000L) { onEdt {
                onAllNodes(hasSetTextAction() and hasText("[log.zip|attachment](upload://test.zip)", substring = true))
                    .fetchSemanticsNodes().isNotEmpty()
            } }
            onEdt {
                onNode(hasSetTextAction()).assert(hasText("保留正文", substring = true))
                onNodeWithContentDescription("上传附件").assertIsEnabled()
                onNodeWithContentDescription("发送").assertIsEnabled()
            }
            assertEquals(1, uploads.get())
        } finally {
            response.cancel()
            PlatformMediaPicker.launchPicker = oldPicker
            PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
        }
    }

    @Test fun replyToolsOnNarrowScreen() = checkToolbar(ComposerAction.REPLY, 320, 472)
    @Test fun editToolsOnPhone() = checkToolbar(ComposerAction.EDIT, 390, 720)
    @Test fun directMessageTools() = checkToolbar(null, 320, 420)

    private fun checkToolbar(action: ComposerAction?, width: Int, height: Int) =
        runDesktopComposeUiTest(width = width, height = height) {
            val dark = action != ComposerAction.EDIT
            val palette = buildLinDoPalette(dark, BrandThemeOption.OFFICIAL_GOLD,
                if (dark) LinDoVisualStyle.STANDARD else LinDoVisualStyle.LIGHTWEIGHT)
            val filters = mutableListOf<String>()
            val oldPicker = PlatformMediaPicker.launchPicker
            val oldMultiPicker = PlatformRichMediaBridge.pickMultipleMedia
            try {
                PlatformMediaPicker.launchPicker = { mime, _ -> filters += mime }
                PlatformRichMediaBridge.pickMultipleMedia = { mime, _ -> filters += "multi:$mime" }
                setContent {
                    CompositionLocalProvider(LocalPalette provides palette, LocalLinDoDarkTheme provides dark,
                        LocalLinDoAnimations provides false) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            if (action == null) {
                                LinDoMarkdownWorkbench("私信草稿", {}, "正文", modifier = Modifier.background(palette.canvas))
                            } else {
                                ComposerSheet(action = action, topicId = 77384, topicTitle = "反馈与建议",
                                    post = if (action == ComposerAction.EDIT)
                                        PostItemModel(43, 2, 1001, "tester", topicId = 77384, raw = "编辑这条回复。")
                                    else null,
                                    initialRaw = "附件里是刚才的诊断日志。", onDismiss = {},
                                    onPublished = { error("Selecting a file must never submit the draft") })
                            }
                        }
                    }
                }
                waitUntil(timeoutMillis = 5000L) { onEdt {
                    onAllNodesWithTag("composer_toolbar_dock").fetchSemanticsNodes().isNotEmpty()
                } }
                waitForIdle()
                savePreview("composer-${action?.name ?: "PM"}-$width")
                onEdt {
                    val top = listOf("图片", "上传附件", "表情", "提及", "链接", "撤销", "重做")
                    val bottom = listOf("粗体", "引用块", "代码块", "更多工具", "预览") + when (action) {
                        ComposerAction.REPLY -> listOf("发送")
                        ComposerAction.EDIT -> listOf("保存")
                        else -> emptyList()
                    }
                    fun row(labels: List<String>) = labels.map {
                        onNodeWithContentDescription(it).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
                    }.also { boxes ->
                        assertTrue(boxes.zipWithNext().all { (left, right) -> left.right <= right.left &&
                            kotlin.math.abs(left.center.y - right.center.y) < 2f }, "Overlapping or wrapped row: $boxes")
                    }
                    assertTrue(row(top).last().bottom <= row(bottom).first().top)
                    onNodeWithContentDescription("上传附件").performClick()
                    onNodeWithContentDescription("图片").performClick()
                    assertEquals(listOf("*/*", "multi:image/*"), filters)
                }
            } finally {
                PlatformMediaPicker.launchPicker = oldPicker
                PlatformRichMediaBridge.pickMultipleMedia = oldMultiPicker
            }
        }

    @Test
    fun bottomComposerDockKeepsAllToolbarCapabilitiesAndAnchorsActionsInThumbZone() = runDesktopComposeUiTest(
        width = 430,
        height = 760
    ) {
        val palette = buildLinDoPalette(isDark = true, option = BrandThemeOption.OFFICIAL_GOLD)
        setContent {
            CompositionLocalProvider(
                LocalPalette provides palette,
                LocalLinDoDarkTheme provides true,
                LocalLinDoAnimations provides false
            ) {
                MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                    ComposerSheet(
                        action = ComposerAction.NEW_TOPIC,
                        initialCategoryId = 4,
                        onDismiss = {},
                        onPublished = {}
                    )
                }
            }
        }

        waitUntil(timeoutMillis = 5_000L) {
            onEdt { onAllNodesWithContentDescription("发布").fetchSemanticsNodes().isNotEmpty() }
        }
        waitForIdle()

        savePreview("composer-NEW_TOPIC-430")
        onEdt {
            // Every original Markdown tool must still exist (zero capabilities dropped)
            for (toolDesc in listOf("图片", "上传附件", "表情", "提及", "链接", "粗体", "代码块", "撤销", "重做", "更多工具")) {
                assertTrue(
                    onAllNodesWithContentDescription(toolDesc).fetchSemanticsNodes().isNotEmpty(),
                    "Expected toolbar capability '$toolDesc' to remain present in bottom dock"
                )
            }

            assertTrue(onNodeWithContentDescription("上传附件").fetchSemanticsNode().boundsInRoot.bottom <=
                onNodeWithContentDescription("粗体").fetchSemanticsNode().boundsInRoot.top)
            val backY = onNodeWithContentDescription("返回").fetchSemanticsNode().positionInRoot.y
            val bodyTopY = onAllNodes(hasSetTextAction()).onLast().fetchSemanticsNode().positionInRoot.y
            val moreToolsY = onNodeWithContentDescription("更多工具").fetchSemanticsNode().positionInRoot.y
            val previewY = onNodeWithContentDescription("预览").fetchSemanticsNode().positionInRoot.y
            val publishY = onNodeWithContentDescription("发布").fetchSemanticsNode().positionInRoot.y

            assertTrue(backY < 100f, "Back button must remain isolated at top-left to prevent accidental exit (y=$backY)")
            assertTrue(moreToolsY > bodyTopY, "Toolbar dock must sit below the body editor (moreToolsY=$moreToolsY, bodyTopY=$bodyTopY)")
            assertTrue(previewY > 640f, "Preview button must sit in bottom thumb zone (y=$previewY)")
            assertTrue(publishY > 640f, "Publish pill must sit in bottom thumb zone (y=$publishY)")

            // Preview mode keeps both 继续编辑 and 发布 anchored in the bottom thumb zone
            onNodeWithContentDescription("预览").performClick()
        }
        waitForIdle()
        onEdt {
            val continueEditY = onNodeWithContentDescription("继续编辑").fetchSemanticsNode().positionInRoot.y
            val previewPublishY = onNodeWithContentDescription("发布").fetchSemanticsNode().positionInRoot.y
            assertTrue(continueEditY > 640f, "Continue-edit pill must sit in bottom thumb zone in preview mode (y=$continueEditY)")
            assertTrue(previewPublishY > 640f, "Publish pill must sit in bottom thumb zone in preview mode (y=$previewPublishY)")
            onNodeWithContentDescription("继续编辑").performClick()
        }
    }
}
