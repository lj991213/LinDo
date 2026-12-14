package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import coil3.compose.LocalAsyncImagePreviewHandler
import do_.linux.lindo.Issue9SafetyTest
import do_.linux.lindo.core.network.*
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * Offline replay of chat delivery at the WebView boundary. Assert the safety invariants,
 * but record transient UI symptoms instead of requiring a known bug for the test to pass.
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
                if (scenario == Scenario.UPLOAD_CHALLENGE) challenge else 200 to file
            }
            auth.webViewHttpExecutor = { url, method, form, _ ->
                when (method) {
                    "GET" -> {
                        check("/chat/api/channels/7/messages" in url)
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
                        calls.add("POST")
                        assertEquals("示例", form?.get("message"))
                        val expectedId = if (withFile && scenario != Scenario.UPLOAD_CHALLENGE) "71" else null
                        assertEquals(expectedId, form?.get("upload_ids[]"))
                        if (sendBlocked) {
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
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) { CommunityPanel(state) {} }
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
                    if (enabled) {
                        onNodeWithContentDescription("发送").performClick()
                        waitForIdle()
                        savePreview("chat-upload-403-after-click")
                    }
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
                onNodeWithContentDescription("刷新聊天").performClick()
                waitUntil(timeoutMillis = 6_000) { calls.last() == "GET" }
                waitForIdle()
                assertEquals(1, calls.count { it == "POST" })
                assertEquals(if (withFile) 1 else 0, calls.count { it == "UPLOAD" })
                assertEquals("示例", state.drafts[7])
                if (withFile) assertEquals(71L, state.attachments[7]?.id)
                println("chat-probe $scenario canVerify=$canVerify calls=$calls")
                return@runImageComposeUiTest
            }

            waitUntil(timeoutMillis = 6_000) { state.drafts[7] == null && !state.writing }
            val event = if (late) incoming else own
            val data = Json.parseToJsonElement("""{"type":"channel","channel_id":7,"message":$event}""")
            runOnIdle { state.receive(7, 90, assertNotNull(chatEventMessage(7, data))) }
            waitForIdle()
            val before = visible("demo.txt")
            savePreview("chat-$scenario-before")
            onNodeWithContentDescription("刷新聊天").performClick()
            waitUntil(timeoutMillis = 6_000) { calls.last() == "GET" && visible("demo.txt") == (late || uploads.isNotEmpty()) }
            assertEquals(1, calls.count { it == "POST" })
            assertEquals(if (withFile) 1 else 0, calls.count { it == "UPLOAD" })
            onAllNodesWithText("demo.txt").assertCountEquals(if (late || uploads.isNotEmpty()) 1 else 0)
            if (late) onAllNodesWithText("较早的附件").assertCountEquals(1)
            savePreview("chat-$scenario-after")
            println("chat-probe $scenario fileBefore=$before fileAfter=${visible("demo.txt")} calls=$calls")
        } finally {
            PlatformMediaPicker.webViewBinaryUploadExecutor = oldUpload
            PlatformMediaPicker.launchPicker = oldPicker
            fixture.reset()
        }
    }
}
