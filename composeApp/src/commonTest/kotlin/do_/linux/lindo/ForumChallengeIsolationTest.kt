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
        assertNull(repo.pollReadingTimings(now + 17_999))
        assertEquals(42, repo.pollReadingTimings(now + 18_000)?.topicId)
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

    @Test fun rejectedReplyThenChallengedHomeStopsDraftBurstWithoutLoggingOutOrResending() = runBlocking {
        val sent = java.util.concurrent.CopyOnWriteArrayList<String>()
        auth.webViewHttpExecutor = { url, method, _, _ ->
            val path = url.substringAfter("linux.do").substringBefore('?')
            sent += "$method $path"
            when (path) {
                "/posts.json" -> 403 to """{"error_type":"not_logged_in","errors":["login required"]}"""
                "/session/current.json" -> 404 to ""
                else -> hit
            }
        }
        assertFails { repo.createPost(1, "fixture") }
        kotlinx.coroutines.withTimeout(8000L) {
            while (!repo.isBackgroundChallengeCooldownActive()) kotlinx.coroutines.delay(20)
        }
        repeat(3) { assertFails { repo.saveCloudDraft("topic_1", 0, "fixture", topicId = 1) } }
        assertEquals(listOf("POST /posts.json", "GET /session/current.json", "GET /session/current.json", "GET /"), sent.toList())
        assertTrue(auth.isAuthorized())
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        // Reaching the forum proves connectivity only. A private session is a separate fact.
        repo.clearLocalChallengeRateLimitCooldown()
        assertFailsWith<ApiMutationException> { repo.createPost(1, "fixture") }
        assertFails { repo.saveCloudDraft("topic_1", 0, "fixture", topicId = 1) }
        assertEquals(4, sent.size)
        CookieSentinel.ingestRawCookieString("_t=rotated", domain = "linux.do", hostOnly = true)
        auth.webViewHttpExecutor = { _, method, _, _ -> sent += "$method /drafts.json"; 200 to """{"draft_sequence":1}""" }
        repo.saveCloudDraft("topic_1", 0, "fixture", topicId = 1)
        assertEquals(5, sent.size)
        assertTrue(LinDoDiagnosticLogger.buildExportReport().contains("sent=false reason=challenge"))
    }

    @Test fun backgroundChallengeStopsWritesEvenWithoutPriorAuthDenial() = runBlocking {
        auth.webViewHttpExecutor = { url, _, _, _ -> calls += url; hit }
        repo.confirmHomeSession()
        repeat(3) { assertFails { repo.saveCloudDraft("topic_1", 0, "draft", topicId = 1) } }
        assertEquals(1, calls.size)
        assertNull(repo.backgroundDispatchPause("DELETE", "https://linux.do/session/alpha"))
        assertFalse(repo.isRateLimitedNow())
    }

    @Test fun automaticRecoveryCannotSpendManualReadRetryOrRearmItWithinOnePause() = runBlocking {
        val classifier = NetworkPolicyEngine.cf429Classifier
        val key = challengeReadKey(auth.sessionGeneration, "GET", "https://linux.do/read.json")
        classifier.challengeBackoff(System.currentTimeMillis(), key, false)
        repo.noteForegroundChallenge429Cooldown(30_000L)
        repo.prepareForManualRecovery(explicitRetry = false)
        assertFalse(classifier.consumeRetry(key))
        repo.prepareForManualRecovery()
        assertTrue(classifier.consumeRetry(key))
        repo.prepareForManualRecovery()
        assertFalse(classifier.consumeRetry(key))
    }

    @Test fun reloadAfterChallengeRequiresStableNewClearanceAndDoesNotWaitForPageFinished() {
        val policy = AndroidVerificationEnginePolicy
        assertEquals(AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.COMPLETE,
            policy.evaluateForumDocumentCompletion(false, false, false, false, reloadedAfterChallenge = true))
        val tracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(setOf("old"), 0, 1250, 8000)
        assertFalse(tracker.evaluate("old", 2000))
        assertFalse(tracker.evaluate("new", 3100))
        assertTrue(tracker.evaluate("new", 4500))
        assertEquals("new", tracker.settledClearance)
        assertTrue(tracker.evaluate("old", 8000))
        assertNull(tracker.settledClearance)
        assertEquals(AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.WAIT_FOR_PAGE_FINISH,
            policy.evaluateForumDocumentCompletion(false, false, true, false))
    }

    @Test fun silentlyRotatedClearanceCompletesAndSlowCdnSubresourceDoesNotStallForumCompletion() {
        val policy = AndroidVerificationEnginePolicy
        // Silent cf_clearance rotation completes cleanly even without an observed 403/429 challenge or onPageFinished.
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.COMPLETE,
            policy.evaluateForumDocumentCompletion(
                challengeObserved = false,
                pageFinished = false,
                hasHealthyClearance = false,
                challengeFallbackAttempted = false,
                reloadedAfterChallenge = false,
                freshClearanceRotated = true
            )
        )
        // Committed Discourse DOM settles after 2.5s even if a slow CDN script delays onPageFinished for 70s.
        assertFalse(policy.isForumDomSettledForCompletion(pageFinished = false, forumObservedDurationMs = 1_500L))
        assertTrue(
            policy.isForumDomSettledForCompletion(
                pageFinished = false,
                forumObservedDurationMs = AndroidVerificationEnginePolicy.FORUM_DOM_SETTLE_WITHOUT_PAGE_FINISH_MS
            )
        )
        assertTrue(policy.isForumDomSettledForCompletion(pageFinished = true, forumObservedDurationMs = 0L))
    }

    @Test fun cachedAccountCannotSubmitWithoutBrowserCredentialsButApiKeyRemainsUsable() {
        assertFailsWith<ApiMutationException> { repo.requireBrowserWriteCredential(false, false) }
        repo.requireBrowserWriteCredential(false, true)
        repo.requireBrowserWriteCredential(true, false)
        assertTrue(auth.isAuthorized())
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
    }

    @Test fun postVerifyQuietWindowMediaCooldownAndEchStickyRotationProtectRapidTopicSkimming() = runBlocking {
        // 1. Media 429 & challenge cooldowns clamp properly and clear on verify reset
        assertFalse(NetworkPolicyEngine.isMediaInCooldown(1_000L))
        assertEquals(8_000L, NetworkPolicyEngine.noteMediaRateLimit(isChallenge = true, nowMs = 1_000L))
        assertTrue(NetworkPolicyEngine.isMediaInCooldown(8_999L))
        assertFalse(NetworkPolicyEngine.isMediaInCooldown(9_000L))
        assertEquals(1.1, NetworkPolicyEngine.mediaTokenBucket.currentRate(), 0.01)

        // 2. 20s post-verify quiet window defers passive background polls & timings while keeping foreground reads 100% live
        val now = System.currentTimeMillis()
        repo.armPostVerifyBackgroundQuietWindow(now)
        ScreenTrackEngine.consolidateBatch(77, 1_500, mapOf(1 to 1_500))
        assertNull(repo.pollReadingTimings(now + 5_000L))
        val pausedBg = repo.backgroundDispatchPause("GET", "https://linux.do/chat/api/me/channels")
        assertNotNull(pausedBg)
        assertEquals(429, pausedBg.first)
        // Explicit user-initiated notification mark-read is NOT a passive poll and must not be blocked
        assertNull(repo.backgroundDispatchPause("PUT", "https://linux.do/notifications/mark-read.json"))
        auth.webViewHttpExecutor = { url, _, _, _ ->
            calls += url
            200 to """{"id":77,"title":"ok","post_stream":{"stream":[],"posts":[]}}"""
        }
        repo.fetchTopicDetail(77, background = false)
        assertEquals(1, calls.size)
        // After 20s quiet window elapses, queued reading timings drain without losing dwell ms
        val drained = assertNotNull(repo.pollReadingTimings(now + 20_500L))
        assertEquals(77, drained.topicId)
        assertEquals(1_500, drained.timingsMs[1])

        // 3. ECH sticky IP rotation triggers once per 60s when challenge-429 repeats < 90s after verify pass
        val det = ChallengeLoopDetector()
        val t0 = 500_000L
        det.noteVerifyPassed(t0)
        det.noteChallenge429(t0 + 13_000L)
        assertFalse(det.shouldRotateEchStickyIpOnChallenge429(echActive = false, verifying = false, nowMs = t0 + 13_000L))
        assertFalse(det.shouldRotateEchStickyIpOnChallenge429(echActive = true, verifying = true, nowMs = t0 + 13_000L))
        assertTrue(det.shouldRotateEchStickyIpOnChallenge429(echActive = true, verifying = false, nowMs = t0 + 13_000L))
        // Debounced within 60s cooldown so a retry 2s later does not double-rotate
        assertFalse(det.shouldRotateEchStickyIpOnChallenge429(echActive = true, verifying = false, nowMs = t0 + 15_000L))
        // Allowed again once 60s cooldown passes if still inside loop / short window
        assertTrue(det.shouldRotateEchStickyIpOnChallenge429(echActive = true, verifying = false, nowMs = t0 + 75_000L))

        // 4. ECH direct micro-pacer lets first 3 requests in 6s pass at 0ms, then gently pads 280ms only when echActive=true
        val micro = do_.linux.lindo.core.network.EchDirectMicroPacer()
        val m0 = 900_000L
        repeat(6) { assertEquals(0L, micro.reserveDelayMs(echActive = false, nowMs = m0)) }
        repeat(3) { assertEquals(0L, micro.reserveDelayMs(echActive = true, nowMs = m0)) }
        assertEquals(280L, micro.reserveDelayMs(echActive = true, nowMs = m0))
        assertEquals(560L, micro.reserveDelayMs(echActive = true, nowMs = m0))
        assertEquals(0L, micro.reserveDelayMs(echActive = true, nowMs = m0 + 6_600L))
    }
}
