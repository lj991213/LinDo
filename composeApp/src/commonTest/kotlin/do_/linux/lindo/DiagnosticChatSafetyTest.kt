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

    @Test fun staleSessionAndAuthorAccountCannotSend() = runBlocking {
        assertFailsWith<IllegalStateException> { send(auth.sessionGeneration + 1) }
        auth.restorePersistedSession(AuthenticatedUserProfile(2, "Jedilus", "J"), null, "_t=author")
        assertNull(repo.diagnosticSender())
        assertFailsWith<IllegalStateException> { send() }
        assertEquals(0, uploads)
        assertTrue(requests.isEmpty())
    }

    @Test fun rejectsGroupsOtherPeersAndChallengeWithoutUploading() = runBlocking {
        for (response in listOf(
            200 to dm.replace("false", "true"),
            200 to dm.replace("jedilus", "stranger"),
            200 to dm.replace("DirectMessage", "Category"),
            200 to dm.replace("jedilus\"}", "jedilus\"},{\"username\":\"other\"}"),
            challenge
        )) {
            requests.clear()
            auth.webViewHttpExecutor = { url, _, _, _ -> requests.add(url); response }
            assertFails { send() }
            assertEquals(listOf("https://linux.do/chat/api/direct-message-channels"), requests)
            assertEquals(0, uploads)
        }
    }

    @Test fun challengedUploadNeverPostsTheMessage() = runBlocking {
        PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ -> uploads++; challenge }
        assertFails { send() }
        assertEquals(1, uploads)
        assertEquals(1, requests.size)
    }

    @Test fun challengedMessageIsNeverReplayed() = runBlocking {
        assertFails { send() }
        assertEquals(1, uploads)
        assertEquals(listOf("https://linux.do/chat/api/direct-message-channels", "https://linux.do/chat/44.json"), requests)
    }
}
