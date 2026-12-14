package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.coroutines.runBlocking
import kotlin.test.*

class DiagnosticChatSafetyTest {
    private val fixture = Issue9SafetyTest()
    private val auth = UserApiKeyAuthManager
    private val repo = LinuxDoRepository
    private val previousUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
    private val dm = """{"channel":{"id":44,"chatable_type":"DirectMessage","chatable":{"group":false,"users":[{"username":"jedilus"}]}}}"""
    private val requests = mutableListOf<String>()
    private val challenge = 429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
    private var uploads = 0

    @BeforeTest fun prepare() {
        fixture.setup()
        auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "A"), null, "_t=test; cf_clearance=fixture")
        PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
            uploads++
            200 to """{"id":37,"url":"/uploads/default/x.txt","original_filename":"report.txt"}"""
        }
        auth.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url)
            if (url.endsWith("direct-message-channels")) 200 to dm else challenge
        }
    }
    @AfterTest fun cleanup() {
        PlatformMediaPicker.webViewBinaryUploadExecutor = previousUpload
        fixture.reset()
    }

    private suspend fun send(generation: Long = auth.sessionGeneration) =
        repo.sendDiagnosticReport("alice", generation, "file.log", "data")

    @Test fun staleSessionAndPreviousOwnerCannotSend() = runBlocking {
        val stale = assertFailsWith<DiagnosticSendException> { send(auth.sessionGeneration + 1) }
        assertEquals("已导出，账号已切换", stale.notice)
        auth.restorePersistedSession(AuthenticatedUserProfile(2, "Jedilus", "J"), null, "_t=author")
        assertEquals("Jedilus", repo.diagnosticSender())
        val authorErr = assertFailsWith<DiagnosticSendException> { send() }
        assertEquals("已导出，账号已切换", authorErr.notice)
        assertEquals(0, uploads)
        assertTrue(requests.isEmpty())
    }

    @Test fun authorCanSendOnlyToAnExplicitSelfDm() = runBlocking {
        auth.restorePersistedSession(AuthenticatedUserProfile(2, "Jedilus", "J"), null, "_t=author; cf_clearance=fixture")
        suspend fun share() = repo.sendDiagnosticReport("Jedilus", auth.sessionGeneration, "file.log", "data")
        auth.webViewHttpExecutor = { _, _, _, _ -> 200 to dm.replace("jedilus", "other") }
        assertFailsWith<DiagnosticSendException> { share() }
        assertEquals(0, uploads)
        auth.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url)
            if (url.endsWith("direct-message-channels")) 200 to dm else 200 to """{"message_id":18}"""
        }
        assertEquals(44, share())
        assertEquals(1, uploads)
        assertEquals(listOf("https://linux.do/chat/api/direct-message-channels", "https://linux.do/chat/44.json"), requests)
    }

    @Test fun rejectsGroupsOtherPeersAndChallengeWithoutUploading() = runBlocking {
        for ((response, expectedNotice) in listOf(
            (200 to dm.replace("false", "true")) to "已导出，未发送",
            (200 to dm.replace("jedilus", "stranger")) to "已导出，未发送",
            (200 to dm.replace("DirectMessage", "Category")) to "已导出，未发送",
            (200 to dm.replace("jedilus\"}", "jedilus\"},{\"username\":\"other\"}")) to "已导出，未发送",
            challenge to "已导出，需完成站点验证后再发送"
        )) {
            requests.clear()
            auth.webViewHttpExecutor = { url, _, _, _ -> requests.add(url); response }
            val err = assertFailsWith<DiagnosticSendException> { send() }
            assertEquals(expectedNotice, err.notice)
            assertEquals(listOf("https://linux.do/chat/api/direct-message-channels"), requests)
            assertEquals(0, uploads)
        }
    }

    @Test fun challengedUploadNeverPostsTheMessage() = runBlocking {
        PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ -> uploads++; challenge }
        val err = assertFailsWith<DiagnosticSendException> { send() }
        assertEquals("已导出，需完成站点验证后再发送", err.notice)
        assertEquals(1, uploads)
        assertEquals(1, requests.size)
    }

    @Test fun challengedMessageIsNeverReplayedAndDistinguishesUnconfirmedDelivery() = runBlocking {
        val challenged = assertFailsWith<DiagnosticSendException> { send() }
        assertEquals("已导出，需完成站点验证后再发送", challenged.notice)
        assertEquals(1, uploads)
        assertEquals(listOf("https://linux.do/chat/api/direct-message-channels", "https://linux.do/chat/44.json"), requests)

        // Only a post-dispatch 5xx / missing message_id reports unconfirmed delivery
        requests.clear()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url)
            if (url.endsWith("direct-message-channels")) 200 to dm else 502 to "Bad Gateway"
        }
        val ambiguous = assertFailsWith<DiagnosticSendException> { send() }
        assertEquals("已导出，发送未确认，请查看聊天", ambiguous.notice)
    }
}
