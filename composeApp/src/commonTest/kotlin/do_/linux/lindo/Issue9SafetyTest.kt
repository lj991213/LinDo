package do_.linux.lindo

import do_.linux.lindo.core.compose.*
import do_.linux.lindo.core.network.*
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlin.test.*

class Issue9SafetyTest {
    private val auth = UserApiKeyAuthManager
    private val fixture = AndroidNetworkRecoveryTest()
    private val previousPlatform = auth.platformHandlesChallengeAndRateLimit

    @BeforeTest fun setup() {
        SavedAccounts.resetForTest()
        fixture.setup()
        auth.logout()
        auth.platformHandlesChallengeAndRateLimit = true
    }

    @AfterTest fun reset() {
        LocalComposerDrafts.onPersist = null
        SavedAccounts.resetForTest()
        auth.logout()
        auth.platformHandlesChallengeAndRateLimit = previousPlatform
        fixture.cleanup()
    }

    @Test fun loginOwnsBrowserCookiesUntilItsOwnWindowCloses() = runBlocking {
        val old = Any()
        val current = Any()
        NetworkRecoveryPolicy.beginAndroidLogin(old)
        NetworkRecoveryPolicy.beginAndroidLogin(current)
        NetworkRecoveryPolicy.endAndroidLogin(old)
        try {
            assertTrue(NetworkRecoveryPolicy.androidSigningIn)
            assertFalse(NetworkRecoveryPolicy.verifying)
            auth.restorePersistedSession(AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A"), null, "_t=stub")
            var calls = 0
            auth.webViewHttpExecutor = { _, _, _, _ -> calls++; 404 to "" }
            LinuxDoRepository.confirmHomeSession()
            assertEquals(0, calls)
        } finally {
            NetworkRecoveryPolicy.endAndroidLogin(current)
        }
        assertFalse(NetworkRecoveryPolicy.androidSigningIn)
    }

    @Test fun verificationStartingDuringNegativeProbeStopsGuestFallback() = runBlocking {
        auth.restorePersistedSession(AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A"), null, "_t=stub")
        var calls = 0
        auth.webViewHttpExecutor = { _, _, _, _ ->
            calls++
            NetworkRecoveryPolicy.androidVerifying = true
            404 to ""
        }
        try {
            LinuxDoRepository.fetchCurrentUserProfile()
            assertEquals(1, calls)
            assertTrue(auth.isAuthorized())
        } finally {
            NetworkRecoveryPolicy.androidVerifying = false
        }
    }

    @Test fun restoredHomeAndDelayedUnreadShareOneMissWithoutOpeningGuestPage() = runBlocking {
        auth.restorePersistedSession(AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A"), null, "_t=restored")
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url.substringAfter("linux.do").substringBefore('?'))
            if (url.contains("/notifications.json")) 403 to """{"error_type":"not_logged_in"}"""
            else 404 to ""
        }
        LinuxDoRepository.confirmHomeSession()
        LinuxDoRepository.refreshUnreadNotifications(background = true)
        LinuxDoRepository.confirmHomeSession()
        assertEquals(listOf("/session/current.json", "/notifications.json"), requests.toList())
        assertTrue(auth.isAuthorized())
    }

    @Test fun oneBackgroundDenialDoesNotImmediatelyFanOutOrExpireAccount() = runBlocking {
        auth.restorePersistedSession(AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A"), null, "_t=stub")
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        val checked = kotlinx.coroutines.CompletableDeferred<Unit>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            requests.add(url.substringAfter("linux.do") + ":" + headers["Discourse-Background"])
            when {
                url.contains("/notifications.json") -> 403 to """{"error_type":"not_logged_in"}"""
                url.endsWith("/session/current.json") -> { checked.complete(Unit); 404 to "" }
                else -> 200 to """<html class="anon"><script id="data-preloaded">{"site":{}}</script></html>"""
            }
        }
        LinuxDoRepository.refreshUnreadNotifications(background = true)
        kotlinx.coroutines.withTimeout(4000) { checked.await() }
        LinuxDoRepository.confirmHomeSession()
        assertEquals(listOf("/notifications.json?limit=60&silent=true:true", "/session/current.json:true"), requests.toList())
        assertTrue(auth.isAuthorized())
        // A foreground check still confirms a real expiration without a local lockout.
        LinuxDoRepository.fetchCurrentUserProfile()
        assertFalse(auth.isAuthorized())
    }

    @Test fun browserLoginNeedsNoHomeProbeButRealAuthFailureStillChecks() = runBlocking {
        val user = AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A", trustLevel = 1)
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url.substringAfter("linux.do"))
            200 to """{"current_user":{"id":1,"username":"alpha"}}"""
        }
        auth.onSessionAuthenticated(user, "_t=stub_login")
        LinuxDoRepository.confirmHomeSession()
        assertEquals(emptyList(), requests.toList())
        LinuxDoRepository.scheduleAuthVerificationIfNeeded()
        kotlinx.coroutines.withTimeout(4000) {
            while (requests.isEmpty()) kotlinx.coroutines.delay(10)
        }
        LinuxDoRepository.confirmHomeSession()
        assertEquals(listOf("/session/current.json"), requests.toList())
    }

    @Test fun restoredHomeChecksOnlySessionAndRotationRequiresAnotherCheck() = runBlocking {
        val user = AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_home")
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            requests.add(url.substringAfter("linux.do") + ":" + headers["Discourse-Background"])
            200 to """{"current_user":{"id":1,"username":"alpha"}}"""
        }
        repeat(2) { LinuxDoRepository.confirmHomeSession() }
        assertNull(auth.fullProfileCache)
        CookieSentinel.ingestRawCookieString("_t=stub_home2", domain = "linux.do", hostOnly = true)
        LinuxDoRepository.confirmHomeSession()
        assertEquals(List(2) { "/session/current.json:true" }, requests.toList())
    }

    @Test fun automaticProfileUsesRecentUnreadSnapshotButExplicitRefreshReadsAgain() = runBlocking {
        val user = AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_snapshot")
        val notifications = java.util.concurrent.atomic.AtomicInteger()
        val summaries = java.util.concurrent.atomic.AtomicInteger()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            when {
                url.contains("/notifications.json") -> { notifications.incrementAndGet(); 200 to """{"notifications":[]}""" }
                url.contains("/summary.json") -> { summaries.incrementAndGet(); 200 to "{}" }
                else -> 200 to """{"current_user":{"id":1,"username":"alpha"}}"""
            }
        }
        assertEquals(0, LinuxDoRepository.refreshUnreadNotifications())
        assertNotNull(LinuxDoRepository.fetchCurrentUserProfile(background = true))
        assertEquals(1, summaries.get())
        assertEquals(1, notifications.get())
        LinuxDoRepository.refreshUnreadNotifications(background = false)
        assertEquals(2, notifications.get())
    }

    @Test fun homeBackgroundReadsStaySpacedAfterForegroundQuietWindow() = runBlocking {
        val user = AuthenticatedUserProfile(userId = 1, username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_spacing")
        val starts = java.util.concurrent.CopyOnWriteArrayList<Long>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            if (headers["Discourse-Background"] == "true") starts.add(System.nanoTime())
            when {
                url.contains("notifications.json") -> 200 to """{"notifications":[]}"""
                url.endsWith("card.json") -> 200 to """{"user":{"username":"spacecard","id":91}}"""
                else -> 200 to """{"channels":[]}"""
            }
        }
        val avatar = async { LinuxDoRepository.resolveUserAvatarTemplate("spacecard") }
        val chat = async { LinuxDoRepository.fetchDirectChatSnapshot(1, "alpha") }
        LinuxDoRepository.refreshUnreadNotifications()
        avatar.await()
        chat.await()
        assertEquals(3, starts.size)
        val gapsMs = starts.sorted().zipWithNext { a, b -> (b - a) / 1_000_000 }
        assertTrue(gapsMs.all { it >= 200L }, "Background reads started together: $gapsMs")
    }

    @Test fun successfulCardWithoutAvatarDoesNotCauseAnotherImmediateLookup() = runBlocking {
        auth.restorePersistedSession(AuthenticatedUserProfile(username = "alpha", displayName = "A", trustLevel = 1), null, "_t=stub_card")
        val cards = java.util.concurrent.atomic.AtomicInteger()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            if (url.endsWith("/card.json")) cards.incrementAndGet()
            200 to """{"user":{"username":"blankpic","id":9}}"""
        }
        repeat(2) { assertNull(LinuxDoRepository.resolveUserAvatarTemplate("blankpic")) }
        assertEquals(1, cards.get())
    }

    @Test fun loginAndAuthFailureShareOneBackgroundConfirmationPerCredential() = runBlocking {
        val user = AuthenticatedUserProfile(username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_first")
        val probes = java.util.concurrent.atomic.AtomicInteger()
        val pages = java.util.concurrent.atomic.AtomicInteger()
        val pageRead = kotlinx.coroutines.CompletableDeferred<Unit>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            when (url) {
                "https://linux.do/session/current.json" -> {
                    probes.incrementAndGet()
                    404 to ""
                }
                "https://linux.do/" -> {
                    if (headers["Discourse-Background"] == "true") pages.incrementAndGet()
                    pageRead.complete(Unit)
                    200 to "<html>inconclusive</html>"
                }
                else -> 200 to "{}"
            }
        }
        LinuxDoRepository.scheduleAuthVerificationIfNeeded()
        kotlinx.coroutines.withTimeout(10_000) { pageRead.await() }
        // The home-ready profile sync arrives after the individual HTTP reads have finished.
        LinuxDoRepository.fetchCurrentUserProfile(background = true)
        assertEquals(2, probes.get(), "retain both confirmations, but do not run a second pair")
        assertEquals(1, pages.get())
        assertTrue(auth.isAuthorized())
        CookieSentinel.ingestRawCookieString("_t=stub_rotated", domain = "linux.do", hostOnly = true)
        LinuxDoRepository.fetchCurrentUserProfile(background = true)
        assertEquals(4, probes.get(), "credential rotation must invalidate the previous check")
        LinuxDoRepository.fetchCurrentUserProfile(background = false)
        assertEquals(6, probes.get(), "explicit foreground refresh must not reuse a background check")
    }

    @Test fun visitTrackingDoesNotChangeTheChallengeOwner() {
        val url = "https://linux.do/t/42.json"
        val key = challengeReadKey(7, "GET", url)
        assertEquals(key, challengeReadKey(7, "GET", "$url?track_visit=true"))
        assertNotEquals(key, challengeReadKey(8, "GET", url))
        assertNotEquals(key, challengeReadKey(7, "GET", "$url?filter=summary"))
    }

    @Test fun explicitReadCanRecoverImmediatelyWithoutWakingAutomaticReads() = runBlocking {
        val url = "https://linux.do/t/42.json"
        val key = challengeReadKey(auth.sessionGeneration, "GET", url)
        val classifier = NetworkPolicyEngine.cf429Classifier
        classifier.challengeBackoff(System.currentTimeMillis(), key, false)
        LinuxDoRepository.noteForegroundChallenge429Cooldown(30_000L)
        val dispatched = java.util.concurrent.atomic.AtomicInteger()
        auth.webViewHttpExecutor = { _, _, _, _ ->
            dispatched.incrementAndGet()
            kotlinx.coroutines.delay(80)
            200 to """{"id":42,"title":"ok","post_stream":{"posts":[{"id":52,"topic_id":42,"username":"tester","post_number":1,"cooked":"<p>ok</p>"}],"stream":[52]}}"""
        }
        LinuxDoRepository.prepareForManualRecovery()
        assertTrue(LinuxDoRepository.isRateLimitedNow(), "automatic reads remain paused")
        val results = List(4) { async { LinuxDoRepository.fetchTopicDetail(42, trackVisit = false) } }
        results.forEach { assertNull(it.await().loadError) }
        assertEquals(1, dispatched.get())
        assertFalse(classifier.hasPendingRead())
        assertFalse(LinuxDoRepository.isRateLimitedNow())
    }

    @Test fun manualReadNeverOverridesServerWaitOrGrantsAnotherReadPermission() = runBlocking {
        val key = challengeReadKey(auth.sessionGeneration, "GET", "https://linux.do/t/42.json")
        NetworkPolicyEngine.cf429Classifier.challengeBackoff(System.currentTimeMillis(), key, false)
        LinuxDoRepository.noteForegroundChallenge429Cooldown(30_000L)
        var dispatched = 0
        auth.webViewHttpExecutor = { _, _, _, _ -> dispatched++; 200 to "{}" }
        LinuxDoRepository.prepareForManualRecovery()
        LinuxDoRepository.fetchTopicDetail(43, trackVisit = false)
        assertEquals(0, dispatched)
        LinuxDoRepository.noteRetryAfter("75")
        LinuxDoRepository.prepareForManualRecovery()
        assertFalse(LinuxDoRepository.fetchTopicDetail(42, trackVisit = false).loadErrorIsChallenge429)
        assertEquals(0, dispatched)
    }

    @Test fun earlyTopicRetryPreservesOnlyTheChallengedReadWithoutDispatch() = runBlocking {
        var dispatched = 0
        auth.webViewHttpExecutor = { _, _, _, _ -> dispatched++; 200 to "{}" }
        val key = challengeReadKey(auth.sessionGeneration, "GET", "https://linux.do/t/42.json")
        NetworkPolicyEngine.cf429Classifier.challengeBackoff(System.currentTimeMillis(), key)
        LinuxDoRepository.noteForegroundChallenge429Cooldown(30_000L)
        fun checkCount() = assertEquals(0, dispatched)
        val detail = LinuxDoRepository.fetchTopicDetail(42, trackVisit = false)
        checkCount()
        assertTrue(detail.loadErrorIsChallenge429, "retry during challenge cooldown must keep the verification button")
        assertTrue(detail.loadError.orEmpty().contains("站点安全检查"))
        assertFalse(LinuxDoRepository.fetchTopicDetail(43, trackVisit = false).loadErrorIsChallenge429)
        LinuxDoRepository.noteRetryAfter("75")
        assertFalse(LinuxDoRepository.fetchTopicDetail(42, trackVisit = false).loadErrorIsChallenge429)
        checkCount()
    }

    @Test fun serverJsonCannotImpersonateALocallyPausedChallenge() {
        val response = 429 to """{"localCooldown":true,"challengeRead":true}"""
        val error = assertFailsWith<ApiReadException> { readApiObject(response) }
        assertFalse(error.isChallenge429)
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
    }

    @Test fun rendererLossAfterDispatchDoesNotResubmit() = runBlocking {
        var posts = 0
        auth.webViewHttpExecutor = { _, method, _, _ ->
            assertEquals("POST", method)
            posts++
            0 to "[BRIDGE_DIAG:rebuild_aborted] gen=2"
        }
        val result = runCatching { LinuxDoRepository.createPost(42, "draft") }
        assertEquals(1, posts)
        assertIs<PostSubmissionUnconfirmed>(result.exceptionOrNull())
        Unit
    }

    @Test fun editAndTopicRendererLossCannotResubmit() = runBlocking {
        val methods = mutableListOf<String>()
        auth.webViewHttpExecutor = { _, method, _, _ ->
            methods += method
            0 to "[BRIDGE_DIAG:rebuild_aborted] gen=2"
        }
        val edit = runCatching { LinuxDoRepository.updatePost(42, "edit") }
        assertIs<PostSubmissionUnconfirmed>(edit.exceptionOrNull())
        val topic = runCatching { LinuxDoRepository.createTopic("topic", "body", 1) }
        assertIs<PostSubmissionUnconfirmed>(topic.exceptionOrNull())
        assertEquals(listOf("PUT", "POST"), methods)
    }

    @Test fun serverWaitOnBackgroundChallengeSurvivesForegroundRecovery() = runBlocking {
        var calls = 0
        auth.webViewHttpExecutor = { _, _, _, _ ->
            calls++
            200 to "{}"
        }
        val start = System.currentTimeMillis()
        LinuxDoRepository.recordBackgroundReadRateLimit("75", null)
        LinuxDoRepository.clearBackgroundChallengeCooldown(force = true)
        LinuxDoRepository.prepareForManualRecovery()
        LinuxDoRepository.recordBackgroundReadRateLimit("1", null)
        LinuxDoRepository.fetchCurrentUserProfile(background = true)
        assertEquals(0, calls)
        assertTrue(LinuxDoRepository.isBackgroundReadWaiting(start + 31_000))
        assertTrue(LinuxDoRepository.isBackgroundReadWaiting(start + 74_000))
        assertFalse(LinuxDoRepository.isBackgroundReadWaiting(System.currentTimeMillis() + 75_000))
    }

    private fun expire(
        rotated: Boolean,
        fallback: Pair<Int, String> = 429 to (CF_MITIGATED_CHALLENGE_PREFIX + "<html>Just a moment...</html>"),
        preserved: Boolean = rotated
    ) = runBlocking {
        val user = AuthenticatedUserProfile(username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_old")
        if (rotated) CookieSentinel.ingestRawCookieString("_t=stub_rotated", domain = "linux.do", hostOnly = true)
        var accounts = ""
        var persisted: String? = null
        SavedAccounts.configure(null) { accounts = it }
        LocalComposerDrafts.onPersist = { persisted = it }
        val draft = ComposerDraft("alpha", "topic_42", ComposerAction.REPLY, "latest-local-text")
        LocalComposerDrafts.save(draft)
        LocalComposerDrafts.flushPendingPersist()
        assertTrue(persisted.orEmpty().contains(draft.raw))
        var probes = 0
        var fallbackWasSilent = false
        auth.webViewHttpExecutor = { url, _, _, headers ->
            when {
                url == "https://linux.do/" -> 200 to """<meta name="csrf-token" content="csrf"><script id="data-preloaded" type="application/json">{"site":{}}</script>"""
                ++probes <= 2 -> 404 to ""
                else -> {
                    fallbackWasSilent = headers["Discourse-Background"] == "true"
                    fallback
                }
            }
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(if (rotated) 3 else 2, probes)
        assertEquals(rotated, fallbackWasSilent)
        assertEquals(preserved, auth.isAuthorized())
        if (!preserved) {
            assertTrue(accounts.contains(draft.raw))
            assertTrue(SavedAccounts.accounts.single().needsLogin)
            auth.onSessionAuthenticated(user, "_t=stub_new")
        }
        assertEquals(draft, LocalComposerDrafts.get("alpha", draft.key))
        assertTrue(persisted.orEmpty().contains(draft.raw))
        assertNull(LocalComposerDrafts.get("beta", draft.key))
    }

    @Test fun verifiedFallbackCredentialStillRefreshesProfile() = runBlocking {
        val user = AuthenticatedUserProfile(username = "alpha", displayName = "A", trustLevel = 1)
        auth.restorePersistedSession(user, null, "_t=stub_working")
        CookieSentinel.ingestRawCookieString("_t=stub_rejected", domain = "linux.do", hostOnly = true)
        var probes = 0
        auth.webViewHttpExecutor = { url, _, _, _ ->
            when (url) {
                "https://linux.do/session/current.json" -> if (++probes <= 2) 404 to "" else {
                    200 to """{"current_user":{"id":1,"username":"alpha","name":"Restored"}}"""
                }
                "https://linux.do/" -> 200 to """<meta name="csrf-token" content="csrf"><script id="data-preloaded" type="application/json">{"site":{}}</script>"""
                else -> 200 to "{}"
            }
        }
        val restored = LinuxDoRepository.fetchCurrentUserProfile(background = true)
        assertEquals(3, probes)
        assertEquals("alpha", restored?.username)
    }

    @Test fun expirationKeepsLatestDraft() = expire(false)
    @Test fun fallbackChallengeCannotInvalidateSession() = expire(true)
    @Test fun fallbackServerFailureCannotInvalidateSession() = expire(true, 503 to "unavailable")
    @Test fun fallbackTimeoutCannotInvalidateSession() = expire(true, 0 to "[BRIDGE_DIAG:timeout]")
    @Test fun fallbackGuestCanConfirmExpiration() = expire(true, 404 to "", preserved = false)
}
