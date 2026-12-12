package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.coroutines.runBlocking
import kotlin.test.*

class CommunityActionsTest {
    private val fixture = AndroidNetworkRecoveryTest()
    private val auth = UserApiKeyAuthManager
    private val previous = auth.platformHandlesChallengeAndRateLimit

    @BeforeTest fun setup() {
        SavedAccounts.resetForTest()
        fixture.setup()
        auth.logout()
        auth.platformHandlesChallengeAndRateLimit = true
        val user = AuthenticatedUserProfile(userId = 1, username = "reader", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=fixture")
    }

    @AfterTest fun clean() {
        auth.logout()
        auth.platformHandlesChallengeAndRateLimit = previous
        fixture.cleanup()
    }

    @Test fun restoreCannotBypassVerificationOrServerWait() = runBlocking {
        val url = "https://linux.do/uploads/fixture.png"
        var requests = 0
        auth.webViewHttpExecutor = { _, _, _, _ -> requests++; 200 to "{}" }
        assertTrue(LinuxDoRepository.canResumePostImage(url))
        NetworkRecoveryPolicy.androidVerifying = true
        assertFalse(LinuxDoRepository.canResumePostImage(url))
        assertTrue(LinuxDoRepository.fetchProfileBadgeTitles("reader").isEmpty())
        assertEquals(0, requests, "Optional reads must not enter the browser while it is verifying")
        NetworkRecoveryPolicy.androidVerifying = false
        LinuxDoRepository.noteRetryAfter("60")
        assertFalse(LinuxDoRepository.canResumePostImage(url))
        assertTrue(LinuxDoRepository.fetchProfileBadgeTitles("reader").isEmpty())
        assertFailsWith<ApiReadException> { LinuxDoRepository.fetchChatHistory("reader", 7, null) }
        assertEquals(0, requests)
    }

    @Test fun chatUsesTheCurrentOwnerAndNeverReplays429() = runBlocking {
        var requests = 0
        auth.webViewHttpExecutor = { url, method, form, _ ->
            requests++
            assertEquals("https://linux.do/chat/7.json", url)
            assertEquals("POST", method)
            assertEquals(mapOf("message" to "draft"), form)
            429 to """{"errors":["slow down"]}"""
        }
        assertFailsWith<ApiReadException> { LinuxDoRepository.sendChatMessage("switched", 7, "draft") }
        assertEquals(0, requests)
        val rejected = assertFailsWith<ApiMutationException> { LinuxDoRepository.sendChatMessage("reader", 7, "draft") }
        assertEquals("slow down", rejected.message)
        assertEquals(1, requests)
    }

    @Test fun passiveReadRejectsRateLimitsEmptySuccessAndUnverifiedSessions() = runBlocking {
        var calls = 0
        auth.webViewHttpExecutor = { _, method, form, headers ->
            calls++
            assertEquals("true", headers["Discourse-Background"])
            assertEquals("PUT", method)
            assertEquals("2", form?.get("message_id"))
            if (calls == 1) 200 to "{}" else 429 to """{"errors":["slow down"]}"""
        }
        NetworkRecoveryPolicy.androidVerifying = true
        try {
            assertFailsWith<ApiReadException> { LinuxDoRepository.markChatRead("reader", 7, 2) }
            assertEquals(0, calls)
        } finally { NetworkRecoveryPolicy.androidVerifying = false }
        assertFailsWith<ApiReadException> { LinuxDoRepository.markChatRead("reader", 7, 2) }
        assertFailsWith<ApiMutationException> { LinuxDoRepository.markChatRead("reader", 7, 2) }
        assertEquals(2, calls)
    }

    @Test fun historyAndExplicitSendUseTheSameChannel() = runBlocking {
        val requests = mutableListOf<String>()
        auth.webViewHttpExecutor = { url, method, form, _ ->
            requests.add("$method ${url.substringAfter("linux.do")}")
            when (method) {
                "GET" -> 200 to """{"messages":[{"id":2,"message":"hi","chat_channel_id":7}]}"""
                "PUT" -> {
                    assertEquals(mapOf("message_id" to "2"), form)
                    200 to """{"success":true}"""
                }
                else -> 200 to """{"success":true,"message_id":3}"""
            }
        }
        val history = LinuxDoRepository.fetchChatHistory("reader", 7, 12)
        assertEquals(2L, history.single().id)
        LinuxDoRepository.markChatRead("reader", 7, history.single().id)
        assertEquals(3L, LinuxDoRepository.sendChatMessage("reader", 7, "Hello"))
        assertEquals(listOf(
            "GET /chat/api/channels/7/messages?page_size=30&direction=past&target_message_id=12",
            "PUT /chat/api/channels/7/read", "POST /chat/7.json"
        ), requests.toList())
    }

    @Test fun blockedProfileDoesNotFanOutToBadgeReads() = runBlocking {
        val urls = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            urls.add(url)
            429 to """{"errors":["slow down"]}"""
        }
        assertFailsWith<ApiReadException> { LinuxDoRepository.fetchUserAccountPreferences("reader") }
        assertEquals(listOf("https://linux.do/u/reader.json"), urls.toList())
    }

    @Test fun preferencesDoNotPrefetchEditorDataOrReadOtherAccounts() = runBlocking {
        val urls = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            urls.add(url)
            200 to """{"user":{"username":"reader"}}"""
        }
        assertFailsWith<ApiReadException> { LinuxDoRepository.fetchUserAccountPreferences("switched") }
        assertTrue(LinuxDoRepository.fetchProfileBadgeTitles("switched").isEmpty())
        assertNotNull(LinuxDoRepository.fetchUserAccountPreferences("reader", includeBadgeTitles = false))
        assertEquals(listOf("https://linux.do/u/reader.json"), urls.toList())
    }

    @Test fun optionalBadgeLookupIsBackgroundOnly() = runBlocking {
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            if (url.contains("/user-badges/")) {
                seen.add("badges:" + headers["Discourse-Background"])
                503 to "not available"
            } else {
                seen.add("profile")
                200 to """{"user":{"username":"reader","title":"Current"}}"""
            }
        }
        assertEquals("Current", LinuxDoRepository.fetchUserAccountPreferences("reader")?.title)
        assertEquals(listOf("profile", "badges:true"), seen.toList())
    }

    @Test fun profileMutationDoesNotStartAnotherSessionSync() = runBlocking {
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, method, _, _ ->
            seen.add("$method $url")
            200 to """{"success":true}"""
        }
        LinuxDoRepository.updateUserProfileInfoResult("reader", displayName = "Updated").getOrThrow()
        assertEquals(listOf("PUT https://linux.do/u/reader.json"), seen.toList())
    }

    @Test fun optionOnlySaveDoesNotOverwriteProfileOrReload() = runBlocking {
        val forms = mutableListOf<Map<String,String>?>()
        auth.webViewHttpExecutor = { url, method, form, _ ->
            assertEquals("https://linux.do/u/reader.json", url)
            assertEquals("PUT", method)
            forms.add(form)
            200 to """{"success":true}"""
        }
        LinuxDoRepository.updateUserProfileInfoResult("reader", options = mapOf("email_level" to 2)).getOrThrow()
        assertEquals(listOf(mapOf("email_level" to "2")), forms.toList())
    }
}
