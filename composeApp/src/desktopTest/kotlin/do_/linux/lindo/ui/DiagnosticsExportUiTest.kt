package do_.linux.lindo.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.*
import do_.linux.lindo.ui.components.LocalOpenInAppWebUrl
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class DiagnosticsExportUiTest {
    private val log = LinDoDiagnosticLogger

    @BeforeTest fun setup() = log.resetForTest()
    @AfterTest fun cleanup() = log.resetForTest()

    @Test fun challengedAttachmentShowsAnInlineActionWithoutSendingOrReplaying() =
        runDesktopComposeUiTest(width = 410, height = 720) {
            val picker = PlatformMediaPicker.launchPicker
            val upload = PlatformMediaPicker.webViewBinaryUploadExecutor
            val text = mutableStateOf("私信草稿")
            val attempts = java.util.concurrent.atomic.AtomicInteger()
            val opened = mutableListOf<String>()
            try {
                PlatformMediaPicker.launchPicker = { _, picked -> picked("report.txt", "text/plain", byteArrayOf(1)) }
                PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                    attempts.incrementAndGet()
                    403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
                }
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides buildLinDoPalette(isDark = false),
                        LocalOpenInAppWebUrl provides { url -> opened.add(url); Unit }
                    ) {
                        LinDoMarkdownWorkbench(text.value, { text.value = it }, "正文")
                    }
                }
                onNodeWithContentDescription("上传附件").performClick()
                waitUntil(timeoutMillis = 5000L) { onAllNodesWithText("需要完成站点验证").fetchSemanticsNodes().isNotEmpty() }
                captureVerificationScreenshot("forum-upload-verification")
                assertEquals(1, attempts.get())
                assertTrue(opened.isEmpty())
                assertEquals("私信草稿", text.value.trim())
                onNodeWithText("去验证").performClick()
                assertEquals(1, opened.size)
                assertEquals(1, attempts.get())
            } finally {
                PlatformMediaPicker.launchPicker = picker
                PlatformMediaPicker.webViewBinaryUploadExecutor = upload
            }
        }

    @Test fun categoryOnlyAffectsTheListAndExportDefaultsToAllTime() = runDesktopComposeUiTest(width = 390, height = 800) {
        val reports = mutableListOf<String>()
        log.info(DiagnosticCategory.AUTH, "Session", "auth-only")
        log.warn(DiagnosticCategory.NETWORK, "WebView", "HTTP 429 cfMitigated=challenge cf_clearance=private-test")
        log.info(DiagnosticCategory.NETWORK, "SiteVerify", "verify ended")
        log.recordBreadcrumb("Nav", "openTopic")
        log.exportSaveHandler = { _, content, done -> reports.add(content); done(true, "已导出") }
        setContent {
            CompositionLocalProvider(LocalPalette provides buildLinDoPalette(isDark = false)) {
                DebugDiagnosticsSheet {}
            }
        }
        for (tab in listOf("认证", "网络", "系统", "崩溃", "全部")) {
            onNodeWithText(tab).performClick()
            if (tab == "认证") captureVerificationScreenshot("forum-diagnostics-auth")
            onNodeWithTag("debug_copy_logs_btn").assertDoesNotExist()
            reports.clear()
            onNodeWithTag("debug_export_logs_btn").performClick()
            onNodeWithText("导出日志？").assertExists()
            assertTrue(reports.isEmpty())
            onNodeWithTag("diagnostic_export_confirm").performClick()
            reports.single().let { report ->
                assertTrue(report.contains("auth-only"))
                assertTrue(report.contains("HTTP 429 cfMitigated=challenge"))
                assertTrue(report.contains("verify ended"))
                assertTrue(report.contains("openTopic"))
                assertFalse(report.contains("private-test"))
            }
        }
    }

    @Test fun timeRangeLimitsBothLogsAndBreadcrumbsAndResetsOnReopen() =
        runDesktopComposeUiTest(width = 360, height = 700) {
            val end = 1_800_000_000_000L
            var clock = end - 3_600_001
            log.clockMsProvider = { clock }
            log.info(DiagnosticCategory.AUTH, "Session", "older-session")
            log.recordBreadcrumb("Nav", "older-step")
            clock++
            log.warn(DiagnosticCategory.NETWORK, "CF", "boundary-429")
            log.recordBreadcrumb("Nav", "current-step")
            clock = end
            log.info(DiagnosticCategory.AUTH, "Session", "current-session")
            var report = ""
            log.exportSaveHandler = { _, content, done -> report = content; done(true, "已导出") }
            setContent { DebugDiagnosticsSheet {} }
            onNodeWithText("认证").performClick()
            onNodeWithTag("debug_export_logs_btn").performClick()
            onNodeWithText("全部时间").performClick()
            for (label in listOf("近 1 小时", "近 6 小时", "近 24 小时", "近 7 天", "近 30 天")) {
                onNodeWithText(label).assertExists()
            }
            captureVerificationScreenshot("diagnostics-range")
            onNodeWithText("近 1 小时").performClick()
            onNodeWithTag("diagnostic_export_confirm").performClick()
            waitUntil(timeoutMillis = 3000L) { report.isNotBlank() }
            assertFalse("older-session" in report || "older-step" in report)
            assertTrue("current-session" in report && "current-step" in report && "boundary-429" in report)
            onNodeWithTag("debug_export_logs_btn").performClick()
            onNodeWithText("全部时间").assertExists()
            onNodeWithTag("diagnostic_export_confirm").performClick()
            waitUntil(timeoutMillis = 3000L) { "older-session" in report && "older-step" in report }
        }

    @Test fun shareIsPreselectedButOnlySentAfterConfirmationAndSuccessfulSave() = runDesktopComposeUiTest(width = 390, height = 780) {
        val auth = UserApiKeyAuthManager
        val fixture = do_.linux.lindo.Issue9SafetyTest()
        val previous = PlatformMediaPicker.webViewBinaryUploadExecutor
        val steps = java.util.concurrent.CopyOnWriteArrayList<String>()
        val community = CommunityPanelState("alice")
        var saved = ""
        var uploaded = ""
        var savedOk = false
        fixture.setup()
        try {
            auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "A"), null, "_t=test; cf_clearance=fixture")
            log.warn(DiagnosticCategory.NETWORK, "test", "HTTP 429 cf_clearance=private-test")
            log.exportSaveHandler = { _, content, done ->
                steps.add("save")
                saved = content
                done(savedOk, if (savedOk) "已导出" else "取消")
            }
            auth.webViewHttpExecutor = { url, method, form, _ ->
                assertEquals("POST", method)
                when (url) {
                    "https://linux.do/chat/api/direct-message-channels" -> {
                        assertEquals(mapOf("target_usernames[]" to "jedilus"), form)
                        steps.add("dm")
                        200 to """{"channel":{"id":78,"chatable_type":"DirectMessage","chatable":{"group":false,"users":[{"username":"jedilus"}]}}}"""
                    }
                    "https://linux.do/chat/78.json" -> {
                        assertEquals("37", form?.get("upload_ids[]"))
                        steps.add("send")
                        200 to """{"message_id":5}"""
                    }
                    else -> error("Unexpected request")
                }
            }
            PlatformMediaPicker.webViewBinaryUploadExecutor = { name, mime, data ->
                steps.add("upload")
                assertTrue(name.endsWith(".txt"))
                assertEquals("text/plain", mime)
                uploaded = data.decodeToString()
                200 to """{"id":37,"url":"https://linux.do/uploads/default/original/1X/log.txt","original_filename":"log.txt"}"""
            }
            val lite = mutableStateOf(false)
            setContent {
                val style = if (lite.value) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD
                CompositionLocalProvider(LocalPalette provides buildLinDoPalette(isDark = !lite.value, visualStyle = style)) {
                    DebugDiagnosticsSheet(onChat = { community.open("https://linux.do/chat/c/-/$it") }) {}
                }
            }
            fun open() {
                onNodeWithTag("debug_export_logs_btn").performClick()
                onNodeWithText("导出并发给 @jedilus").assertIsOn()
                onNodeWithText("导出并发送").assertIsDisplayed()
                onNodeWithText("全部分类 · 已脱敏").assertDoesNotExist()
                onNodeWithText("获得附件链接", substring = true).assertDoesNotExist()
            }
            captureVerificationScreenshot("diagnostics-dark")
            open()
            captureVerificationScreenshot("diagnostics-send-confirm")
            onNodeWithText("取消").performClick()
            assertTrue(steps.isEmpty())
            open()
            onNodeWithTag("diagnostic_export_confirm").performClick()
            waitForIdle()
            assertEquals(listOf("save"), steps.toList())
            onNodeWithTag("diagnostic_status_info").assertIsDisplayed()
            onNodeWithTag("diagnostic_status_success").assertDoesNotExist()
            savedOk = true
            lite.value = true
            open()
            onNodeWithTag("diagnostic_status_info").assertDoesNotExist()
            captureVerificationScreenshot("diagnostics-send-lightweight")
            onNodeWithText("导出并发给 @jedilus").performClick()
            onNodeWithText("导出并发给 @jedilus").assertIsOff()
            onNodeWithText("导出").assertIsDisplayed()
            onNodeWithTag("diagnostic_export_confirm").performClick()
            waitForIdle()
            assertEquals(listOf("save", "save"), steps.toList())
            onNodeWithTag("diagnostic_status_success").assertIsDisplayed()
            open()
            onNodeWithTag("diagnostic_status_success").assertDoesNotExist()
            onNodeWithTag("diagnostic_export_confirm").performClick()
            waitUntil(timeoutMillis = 6000L) { community.channel != null }
            assertEquals(listOf("save", "save", "save", "dm", "upload", "send"), steps.toList())
            assertEquals(saved, uploaded)
            assertTrue(uploaded.contains("HTTP 429"))
            assertFalse(uploaded.contains("private-test"))
            assertEquals(CommunityPage.CHAT, community.page)
            assertEquals(78, community.channel)
        } finally {
            PlatformMediaPicker.webViewBinaryUploadExecutor = previous
            fixture.reset()
        }
    }
}
