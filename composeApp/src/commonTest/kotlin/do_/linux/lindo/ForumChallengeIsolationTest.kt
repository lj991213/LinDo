package do_.linux.lindo

import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlin.test.*

class ForumChallengeIsolationTest {
    private val fixture = Issue9SafetyTest()
    private val auth = UserApiKeyAuthManager
    private val repo = LinuxDoRepository
    private val oldGate = repo.postForegroundBgGateMs
    private val hit = 429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
    private val calls = mutableListOf<String>()

    @BeforeTest fun setup() {
        fixture.setup()
        CfClearanceAuthority.reset()
        repo.postForegroundBgGateMs = 0
        LinDoDiagnosticLogger.resetForTest()
        auth.restorePersistedSession(AuthenticatedUserProfile(1, "alpha", "A"), null, "_t=restored; cf_clearance=fixture")
        CfClearanceAuthority.confirmHealthy("fixture")
    }

    @AfterTest fun reset() {
        repo.postForegroundBgGateMs = oldGate
        fixture.reset()
        CfClearanceAuthority.reset()
        LinDoDiagnosticLogger.resetForTest()
    }

    @Test fun successfulPrivateReadMakesOnlyThePassiveHomeProbeRedundant() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url.substringAfter("linux.do").substringBefore('?')
            if (url.contains("/notifications.json")) 200 to """{"notifications":[]}""" else hit
        }
        assertEquals(0, repo.refreshUnreadNotifications())
        repo.confirmHomeSession()
        assertEquals(listOf("/notifications.json"), calls)
        CookieSentinel.ingestRawCookieString("_t=rotated", domain = "linux.do", hostOnly = true)
        repo.confirmHomeSession()
        assertEquals(listOf("/notifications.json", "/session/current.json"), calls)
        assertTrue(auth.isAuthorized())
    }

    @Test fun backgroundSession429AfterTwoPassesCannotCreateAUserFacingLoop() = runBlocking {
        val now = System.currentTimeMillis()
        NetworkPolicyEngine.noteVerifyPassedForLoop(now - 60_000)
        NetworkPolicyEngine.noteVerifyPassedForLoop(now - 10_000)
        auth.webViewHttpExecutor = { url, _, _, headers ->
            calls += url.substringAfter("linux.do") + ":" + headers["Discourse-Background"]
            if (url.contains("/session/current.json")) hit else 200 to "{}"
        }
        repo.confirmHomeSession()
        assertEquals(listOf("/session/current.json:true"), calls)
        assertTrue(repo.isBackgroundChallengeCooldownActive())
        assertTrue(auth.isAuthorized())
        assertFalse(CfClearanceAuthority.isChallenged("fixture"))
        assertFalse(repo.isRateLimitedNow())
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        assertFalse(NetworkPolicyEngine.challengeLoopDetector.isLoopDetected())
        assertEquals(1, NetworkPolicyEngine.challengeLoopDetector.recentChallenge429Count())
        NetworkPolicyEngine.handleForegroundChallenge429(429, hit.second)
        assertTrue(NetworkPolicyEngine.challengeLoopDetector.isLoopDetected())
        assertTrue(LinDoDiagnosticLogger.buildExportReport().contains("sessionCheck=home"))
    }

    @Test fun twoRoundsOfReadingWithARealForegroundChallengeDoNotPromoteLaterPreviewHits() = runBlocking {
        val policy = NetworkPolicyEngine
        var challengeNextOpen = false
        auth.webViewHttpExecutor = { url, method, _, headers ->
            val path = url.substringAfter("linux.do").substringBefore('?')
            calls += path
            when {
                path.startsWith("/posts/by_number/") -> {
                    assertEquals("true", headers["Discourse-Background"])
                    hit
                }
                challengeNextOpen -> {
                    challengeNextOpen = false
                    // Mirror the Android foreground bridge on a real challenge response.
                    val action = policy.handleForegroundChallenge429(
                        429, hit.second, operation = challengeReadKey(auth.sessionGeneration, method, url)
                    )
                    assertIs<ForegroundChallenge429Action.Backoff>(action)
                    repo.noteForegroundChallenge429Cooldown(action.remainingMs)
                    hit
                }
                else -> {
                    val id = path.removePrefix("/t/").substringBefore('.').toInt()
                    200 to """{"id":$id,"title":"topic","post_stream":{"stream":[1],"posts":[{"id":1,"post_number":1,"username":"reader","cooked":"<p>test</p>"}]}}"""
                }
            }
        }
        repeat(2) { round ->
            val base = 100 + round * 10
            repeat(4) { assertNull(repo.fetchTopicDetail(base + it).loadError) }
            challengeNextOpen = true
            assertTrue(repo.fetchTopicDetail(base + 4).loadErrorIsChallenge429)
            assertTrue(policy.verifyAttentionNeeded)
            // Simulate the existing success callback. No automatic retry of a write.
            policy.clearVerifyAttentionAndSnooze()
            policy.cf429Classifier.reset()
            policy.noteVerifyPassedForLoop()
            repo.clearChallengeCooldown()
            repo.clearLocalChallengeRateLimitCooldown()
            assertNull(repo.fetchTopicDetail(base + 4).loadError)
            repeat(5) { repo.fetchPostByNumber(base + 4, it + 1, background = true) }
            assertFalse(policy.verifyAttentionNeeded)
            assertFalse(policy.challengeLoopDetector.isLoopDetected())
            assertTrue(auth.isAuthorized())
            assertFalse(CfClearanceAuthority.isChallenged("fixture"))
        }
        assertEquals(12, calls.count { it.startsWith("/t/") })
        assertEquals(2, calls.count { it.startsWith("/posts/by_number/") })
    }

    @Test fun privateReadDoesNotSuppressExplicitProfileOrAuthRecovery() = runBlocking {
        val checked = kotlinx.coroutines.CompletableDeferred<Unit>()
        auth.webViewHttpExecutor = { url, _, _, headers ->
            if (url.contains("/notifications.json")) 200 to """{"notifications":[]}"""
            else if (url.contains("/session/current.json")) {
                calls += headers["Discourse-Background"] ?: "foreground"
                checked.complete(Unit)
                200 to """{"current_user":{"id":1,"username":"alpha"}}"""
            } else 200 to "{}"
        }
        assertEquals(0, repo.refreshUnreadNotifications())
        repo.scheduleAuthVerificationIfNeeded(passive = true)
        kotlinx.coroutines.withTimeout(4000) { checked.await() }
        repo.confirmHomeSession()
        repo.fetchCurrentUserProfile()
        assertEquals(listOf("true", "foreground"), calls)
        assertTrue(auth.isAuthorized())
    }

    @Test fun eachTransientRetryReservesAnotherSlotAndAppearsInTheTrafficTrail() = runBlocking {
        val window = NetworkPolicyEngine.slidingWindowPacer
        window.reset()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            if (calls.size == 1) 503 to "unavailable" else 200 to """{"id":42,"post_number":2,"username":"reader","cooked":"<p>ok</p>"}"""
        }
        assertNotNull(repo.fetchPostByNumber(42, 2))
        assertEquals(2, calls.size)
        val now = System.currentTimeMillis()
        repeat(4) { assertEquals(0L, window.reserveDelayMs(now)) }
        assertTrue(window.reserveDelayMs(now) > 0)
        LinDoDiagnosticLogger.recordHttpFailure(
            method = "GET", url = "https://linux.do/latest.json", statusCode = 429,
            transport = "Test", elapsedMs = 20L
        )
        val trail = LinDoDiagnosticLogger.snapshot().first { it.tag == "Test" }.detail.orEmpty()
        assertTrue(trail.contains("attempt=2,beforeBridgeMs="))
        assertTrue(trail.contains("paceMs="))
    }

    @Test fun aServerWaitLearnedDuringTransientFailureStopsItsRetry() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            repo.recordServerRateLimit("12", null)
            503 to "unavailable"
        }
        assertNull(repo.fetchPostByNumber(42, 2))
        assertEquals(1, calls.size)
        assertTrue(repo.hasActiveServerRateLimitWait())
    }

    @Test fun leavingTheReaderCancelsAQueuedSecondAttempt() = runBlocking {
        val first = kotlinx.coroutines.CompletableDeferred<Unit>()
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            first.complete(Unit)
            503 to "unavailable"
        }
        val read = launch { repo.fetchPostByNumber(42, 2) }
        kotlinx.coroutines.withTimeout(3_000) { first.await() }
        read.cancel()
        read.join()
        assertEquals(1, calls.size)
        assertFalse(repo.hasInFlightForegroundApi())
        assertTrue(NetworkRecoveryPolicy.reads.isEmpty())
    }

    @Test fun verificationOpeningBetweenAttemptsStopsRetryAndKeepsSession() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            NetworkRecoveryPolicy.androidVerifying = true
            503 to "unavailable"
        }
        assertNull(repo.fetchPostByNumber(42, 2))
        assertEquals(1, calls.size)
        assertTrue(auth.isAuthorized())
    }

    @Test fun successfulTimingsAppearInNextChallengeWithoutLoggingTheirContent() = runBlocking {
        auth.webViewHttpExecutor = { _, method, _, _ -> if (method == "POST") 200 to "{}" else hit }
        val batch = do_.linux.lindo.core.connect.ConsolidatedTimingBatch(42, 1057, mutableMapOf(1 to 1057))
        assertEquals(200, repo.sendTopicTimings(batch))
        repo.fetchPostByNumber(42, 2)
        val trail = LinDoDiagnosticLogger.snapshot().first { it.tag == "WebView" }.detail.orEmpty()
        assertTrue(trail.contains("POST /topics/timings->200"))
        assertTrue(trail.contains(",bg,bridgeStartAgoMs="))
        assertFalse(trail.contains("topic_time"))
    }

    @Test fun rapidTopicSwitchesKeepReadingReportsMergeableUntilQuiet() = runBlocking {
        repo.postForegroundBgGateMs = 3_000
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            200 to """{"id":42,"title":"topic","post_stream":{"stream":[],"posts":[]}}"""
        }
        val queue = ScreenTrackEngine
        queue.consolidateBatch(41, 1200, mapOf(1 to 1200))
        repo.fetchTopicDetail(42)
        val now = System.currentTimeMillis()
        assertNull(repo.pollReadingTimings(now))
        queue.consolidateBatch(41, 800, mapOf(1 to 800))
        queue.consolidateBatch(42, 1000, mapOf(2 to 1000))
        assertEquals(1, calls.size)
        val first = assertNotNull(repo.pollReadingTimings(now + 3000))
        assertEquals(41, first.topicId)
        assertEquals(2000, first.timingsMs[1])
        queue.onBatchSendResult(first, 200, now + 3010)
        assertNull(repo.pollReadingTimings(now + 5999))
        assertEquals(42, repo.pollReadingTimings(now + 6000)?.topicId)
        assertFalse(queue.hasPendingWork())
    }

    @Test fun verificationAndBackgroundWaitDoNotConsumeQueuedReportsOrBlockManualReads() = runBlocking {
        ScreenTrackEngine.consolidateBatch(41, 1500, mapOf(2 to 1500))
        NetworkRecoveryPolicy.androidVerifying = true
        assertNull(repo.pollReadingTimings())
        NetworkRecoveryPolicy.androidVerifying = false
        repo.recordBackgroundReadRateLimit("8", null)
        repeat(6) { assertNull(repo.pollReadingTimings()) }
        assertFalse(repo.isRateLimitedNow())
        auth.webViewHttpExecutor = { url, _, _, _ -> calls += url; 200 to "{}" }
        repo.fetchPostByNumber(41, 1)
        assertEquals(1, calls.size)
        assertEquals(41, repo.pollReadingTimings(System.currentTimeMillis() + 8000)?.topicId)
    }

    @Test fun deferredExcerptDoesNotPromoteABackgroundWaitToForeground() = runBlocking {
        repo.recordBackgroundReadRateLimit("8", null)
        auth.webViewHttpExecutor = { url, _, _, _ -> calls += url; 200 to "{}" }
        assertNull(repo.fetchTopicExcerpt(751351))
        assertTrue(calls.isEmpty())
        assertFalse(repo.isRateLimitedNow())
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
    }

    @Test fun liveEditsStayInBackgroundAndManualOpenKeepsVisitTracking() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, headers ->
            calls += listOf(headers["Discourse-Background"], headers["Discourse-Track-View"], url.contains("track_visit")).joinToString()
            if (url.contains("posts.json")) 200 to """{"post_stream":{"posts":[]}}""" else 404 to "{}"
        }
        repo.fetchTopicDetail(42, background = true)
        repo.fetchMoreTopicPosts(42, listOf(2), background = true)
        assertEquals(listOf("true, null, false", "true, null, false"), calls)
        repo.fetchTopicDetail(42)
        assertEquals("null, 1, true", calls[2])
        repo.fetchPostByNumber(42, 2)
        assertEquals("null, null, false", calls.last())
    }

    @Test fun backgroundHitCannotExtendAnOldForegroundHint() {
        val detector = ChallengeLoopDetector()
        detector.noteVerifyPassed(1000)
        detector.noteVerifyPassed(2000)
        assertTrue(detector.noteChallenge429(3000))
        assertFalse(detector.noteChallenge429(604_000, background = true))
        assertEquals(1, detector.recentChallenge429Count(604_000))
    }

    @Test fun automaticParentPreviewsBackOffWithoutConsumingForegroundRecovery() = runBlocking {
        auth.webViewHttpExecutor = { _, _, _, headers ->
            calls += headers["Discourse-Background"] ?: "foreground"
            hit
        }
        repeat(5) { repo.fetchPostByNumber(42, it + 1, background = true) }
        assertEquals(listOf("true"), calls)
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        assertFalse(repo.isRateLimitedNow())
    }

    @Test fun tailRefreshCannotTurnAChallengeOrRateLimitIntoAnotherTopicRequest() = runBlocking {
        for (response in listOf(hit, 403 to hit.second, 429 to """{"errors":["slow down"]}""")) {
            calls.clear()
            auth.webViewHttpExecutor = { url, _, _, _ -> calls += url; response }
            val failure = assertFailsWith<ApiReadException> { repo.fetchTopicTailNewPosts(42, 3, emptyList()) }
            assertEquals(if (response.first == 403) ApiFailureKind.Verification else ApiFailureKind.RateLimited, failure.kind)
            assertEquals(1, calls.size)
        }
    }

    @Test fun missingPostIdsRouteStillFallsBackToStream() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            if (url.contains("post_ids.json")) 404 to "{}" else 200 to """{"post_stream":{"stream":[]}}"""
        }
        assertTrue(repo.fetchTopicTailNewPosts(42, 3, emptyList()).first.isEmpty())
        assertEquals(2, calls.size)
    }

    @Test fun exportIncludesUnfilteredNetworkAndAuthContext() {
        LinDoDiagnosticLogger.info(DiagnosticCategory.AUTH, "Browser", "signed in")
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "WebView", "network-only sample")
        val full = LinDoDiagnosticLogger.buildExportReport()
        assertTrue(full.contains("scope=ALL"))
        assertTrue(full.contains("signed in"))
        assertTrue(full.contains("network-only sample"))
    }
}
