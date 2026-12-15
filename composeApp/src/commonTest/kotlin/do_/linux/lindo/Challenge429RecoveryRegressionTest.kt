package do_.linux.lindo

import do_.linux.lindo.core.copy.LinDoNetworkCopy
import do_.linux.lindo.core.copy.isChallenge429Error
import do_.linux.lindo.core.copy.isSiteVerificationError
import do_.linux.lindo.core.copy.isVerificationRecoverableError
import do_.linux.lindo.core.copy.shouldOfferChallenge429ManualVerifyAction
import do_.linux.lindo.core.network.ApiFailureKind
import do_.linux.lindo.core.network.ApiReadException
import do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.DesktopNetworkPolicy
import do_.linux.lindo.core.network.ForegroundChallenge429Action
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.NetworkRecoveryPolicy
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.network.checkedApiBody
import do_.linux.lindo.core.network.readApiObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class Challenge429RecoveryRegressionTest {

    private val cfChallengeHtml =
        "${CF_MITIGATED_CHALLENGE_PREFIX}<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={};</script></body></html>"

    private val discourseJson429WithWait =
        """{"errors":["您执行此操作的次数过多，请等待 30 秒后再试。"],"error_type":"rate_limit","extras":{"wait_seconds":30}}"""

    private val discourseJson429NoWait =
        """{"errors":["您执行此操作的次数过多，请稍后再试。"],"error_type":"rate_limit"}"""

    @BeforeTest
    fun setUp() {
        DesktopNetworkPolicy.enabled = false
        NetworkRecoveryPolicy.androidEnabled = true
        NetworkRecoveryPolicy.androidVerifying = false
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
        UserApiKeyAuthManager.webViewHttpExecutor = null
        NetworkRecoveryPolicy.reads.clear()
        NetworkPolicyEngine.resetForTesting()
        CfClearanceAuthority.reset()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
    }

    @AfterTest
    fun tearDown() {
        NetworkRecoveryPolicy.androidVerifying = false
        NetworkRecoveryPolicy.androidEnabled = false
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = false
        UserApiKeyAuthManager.webViewHttpExecutor = null
        NetworkRecoveryPolicy.reads.clear()
        NetworkPolicyEngine.resetForTesting()
        CfClearanceAuthority.reset()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
    }

    @Test
    fun challenge429BacksOffAndOffersExplicitVerificationWithoutDiscardingClearance() {
        CfClearanceAuthority.confirmHealthy("cf_healthy_incumbent", nowMs = 10_000L)

        fun handle(at: Long) =
            NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = at)

        assertEquals(ForegroundChallenge429Action.Backoff(30_000L), handle(20_000L))
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
        assertEquals(ForegroundChallenge429Action.Backoff(1_000L), handle(49_000L))
        assertEquals(1, NetworkPolicyEngine.cf429Classifier.currentConsecutiveHits())
        assertEquals(ForegroundChallenge429Action.Backoff(60_000L), handle(50_000L))
        assertEquals(2, NetworkPolicyEngine.cf429Classifier.currentConsecutiveHits())
        assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
        assertFalse(CfClearanceAuthority.isChallenged("cf_healthy_incumbent"))
        assertFalse(NetworkPolicyEngine.verifyCoordinator.isActive())

        NetworkPolicyEngine.cf429Classifier.reset()
        CfClearanceAuthority.reset()
        assertEquals(ForegroundChallenge429Action.Backoff(30_000L), handle(111_000L))
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
        assertFalse(NetworkPolicyEngine.verifyCoordinator.isActive())
    }

    @Test
    fun discourseJson429AndRetryAfter429StayPureRateLimitAndNeverRaiseVerifyAttention() {
        CfClearanceAuthority.reset() // Even without incumbent, genuine 429 must never raise verify attention

        // 1. Discourse JSON 429 with Retry-After header & wait_seconds
        repeat(3) { idx ->
            val action = NetworkPolicyEngine.handleForegroundChallenge429(
                status = 429,
                rawBody = discourseJson429WithWait,
                retryAfterHeader = "30",

                nowMs = 100_000L + idx * 1_000L
            )
            assertEquals(ForegroundChallenge429Action.Ignore, action)
        }
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        assertEquals(0, NetworkPolicyEngine.cf429Classifier.currentConsecutiveHits())

        // 2. Discourse JSON 429 without Retry-After header
        val jsonNoHeaderAction = NetworkPolicyEngine.handleForegroundChallenge429(
            status = 429,
            rawBody = discourseJson429NoWait,
            retryAfterHeader = null,

            nowMs = 105_000L
        )
        assertEquals(ForegroundChallenge429Action.Ignore, jsonNoHeaderAction)
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)

        // 3. Challenge-429 WITH explicit Retry-After > 0 stays pure rate-limit
        val challengeWithRetryAfter = NetworkPolicyEngine.handleForegroundChallenge429(
            status = 429,
            rawBody = cfChallengeHtml,
            retryAfterHeader = "45",

            nowMs = 106_000L
        )
        assertEquals(ForegroundChallenge429Action.Ignore, challengeWithRetryAfter)
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)

        // 4. ApiReadException marks isChallenge429 = false for Discourse JSON 429 and Retry-After 429
        val jsonErr = assertFailsWith<ApiReadException> {
            readApiObject(429 to discourseJson429WithWait, retryAfterHeader = "30")
        }
        assertEquals(ApiFailureKind.RateLimited, jsonErr.kind)
        assertFalse(jsonErr.isChallenge429)

        val retryAfterChallengeErr = assertFailsWith<ApiReadException> {
            checkedApiBody(429 to cfChallengeHtml, retryAfterHeader = "30")
        }
        assertEquals(ApiFailureKind.RateLimited, retryAfterChallengeErr.kind)
        assertFalse(retryAfterChallengeErr.isChallenge429)
    }

    @Test
    fun challenge429ApiExceptionAndUiRecoveryHelpersExposeDualVerifyAndPostVerifyReload() = runBlocking {
        // 1. checkedApiBody / readApiObject tags no-Retry-After HTML challenge-429 cleanly while preserving RateLimited kind
        val ex = assertFailsWith<ApiReadException> {
            readApiObject(429 to cfChallengeHtml)
        }
        assertEquals(ApiFailureKind.RateLimited, ex.kind)
        assertTrue(ex.isChallenge429)
        assertEquals(LinDoNetworkCopy.SITE_CHECK_READ_RETRY.text, ex.message)
        assertFalse(
            ex.message.isSiteVerificationError(),
            "isSiteVerificationError must stay false on 429 to preserve existing anti-loop invariants"
        )
        assertTrue(ex.message.isChallenge429Error())
        assertTrue(ex.message.isVerificationRecoverableError(ex.isChallenge429))

        // 2. fetchTopicDetail populates loadErrorIsChallenge429 = true and SITE_CHECK_READ_RETRY copy on 429 challenge
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url.contains("/t/3303051.json")) 429 to cfChallengeHtml else 200 to "{}"
        }
        val blockedDetail = LinuxDoRepository.fetchTopicDetail(3303051)
        assertEquals(LinDoNetworkCopy.SITE_CHECK_READ_RETRY.text, blockedDetail.loadError)
        assertTrue(blockedDetail.loadErrorIsChallenge429)
        assertTrue(blockedDetail.loadError.isVerificationRecoverableError(blockedDetail.loadErrorIsChallenge429))

        // 3. UI recovery helper exposes manual "去验证" escape hatch on challenge-429 (without active countdown)
        assertTrue(
            shouldOfferChallenge429ManualVerifyAction(
                message = ex.message,
                isChallenge429 = ex.isChallenge429,
                hasActiveRateLimitCountdown = false
            )
        )
        // A plain rate limit remains a retry even if another page requested attention.
        assertFalse(
            shouldOfferChallenge429ManualVerifyAction(
                message = LinDoNetworkCopy.RATE_LIMITED_RETRY.text,
                isChallenge429 = false,
                hasActiveRateLimitCountdown = false
            )
        )
        // Genuine Discourse JSON 429 with active server countdown -> NEVER offers verify
        assertFalse(
            shouldOfferChallenge429ManualVerifyAction(
                message = LinDoNetworkCopy.RATE_LIMITED_RETRY.text,
                isChallenge429 = false,
                hasActiveRateLimitCountdown = true
            )
        )
        assertFalse(
            shouldOfferChallenge429ManualVerifyAction(
                message = ex.message,
                isChallenge429 = true,
                hasActiveRateLimitCountdown = true
            )
        )
        // Plain Discourse rate-limit with no verifyAttentionNeeded -> retry only
        assertFalse(
            shouldOfferChallenge429ManualVerifyAction(
                message = LinDoNetworkCopy.RATE_LIMITED_RETRY.text,
                isChallenge429 = false,
                hasActiveRateLimitCountdown = false
            )
        )
        // Unrelated network error even when verifyAttentionNeeded = true -> retry only
        assertFalse(
            shouldOfferChallenge429ManualVerifyAction(
                message = LinDoNetworkCopy.CONNECTION_FAILED.text,
                isChallenge429 = false,
                hasActiveRateLimitCountdown = false
            )
        )
    }

    @Test
    fun concurrentPostRepliesFetchesAreStrictlySerializedMaxOneInFlightAndCancelCleanly() = runBlocking {
        val currentInFlight = AtomicInteger(0)
        val maxObservedInFlight = AtomicInteger(0)
        val dispatchedUrls = CopyOnWriteArrayList<String>()
        val sawBackgroundHeader = CopyOnWriteArrayList<Boolean>()

        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            val active = currentInFlight.incrementAndGet()
            maxObservedInFlight.accumulateAndGet(active, ::maxOf)
            dispatchedUrls.add(url)
            sawBackgroundHeader.add(headers["Discourse-Background"] == "true")
            try {
                delay(40L)
                200 to """[{"id":1001,"post_number":2,"username":"alice","cooked":"<p>reply</p>"}]"""
            } finally {
                currentInFlight.decrementAndGet()
            }
        }

        // 1. Firing 4 concurrent auto-expanded /posts/<id>/replies.json requests must never exceed 1 in-flight
        val postIds = listOf(25672540, 25672552, 25672565, 25672595)
        val results = postIds.map { pid ->
            async { LinuxDoRepository.fetchPostReplies(postId = pid, topicId = 3303051, background = true) }
        }.awaitAll()

        assertEquals(4, results.size)
        assertTrue(results.all { it.size == 1 })
        assertEquals(1, maxObservedInFlight.get(), "Auto-expanded /posts/<id>/replies.json must serialize to max 1 in-flight")
        assertEquals(4, dispatchedUrls.size)
        assertTrue(sawBackgroundHeader.all { it }, "Auto-expanded inline replies must use Discourse-Background: true lane")

        // 2. Cancelling stale queued requests (e.g. switching topics) aborts them before touching transport
        val firstEntered = CompletableDeferred<Unit>()
        val releaseFirst = CompletableDeferred<Unit>()
        val cancelTestDispatched = CopyOnWriteArrayList<String>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            cancelTestDispatched.add(url)
            if (url.contains("/posts/7001/replies.json")) {
                firstEntered.complete(Unit)
                releaseFirst.await()
            }
            200 to "[]"
        }

        val leader = launch { LinuxDoRepository.fetchPostReplies(postId = 7001, topicId = 10, background = true) }
        firstEntered.await()
        val queuedA = launch { LinuxDoRepository.fetchPostReplies(postId = 7002, topicId = 10, background = true) }
        val queuedB = launch { LinuxDoRepository.fetchPostReplies(postId = 7003, topicId = 10, background = true) }
        delay(25L)
        queuedA.cancel(CancellationException("topic switched"))
        queuedB.cancel(CancellationException("topic switched"))
        queuedA.join()
        queuedB.join()
        releaseFirst.complete(Unit)
        leader.join()

        assertEquals(
            listOf("https://linux.do/posts/7001/replies.json"),
            cancelTestDispatched.toList(),
            "Cancelled queued /posts/<id>/replies.json fetches must never dispatch over network"
        )
    }

    @Test
    fun passedVerificationClearsLocalChallenge429BackoffWhilePreservingServerWait() = runBlocking {
        // 1. Trigger a local 30s challenge-429 backoff without server Retry-After
        val hit = NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = 20_000L)
        assertEquals(ForegroundChallenge429Action.Backoff(30_000L), hit)
        LinuxDoRepository.noteForegroundChallenge429Cooldown(30_000L)
        assertTrue(LinuxDoRepository.isRateLimitedNow())
        assertFalse(LinuxDoRepository.hasActiveServerRateLimitWait())

        // 2. Completing a genuine Turnstile challenge clears local backoff so immediate post-verify reload succeeds
        NetworkPolicyEngine.cf429Classifier.reset()
        LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
        assertFalse(LinuxDoRepository.isRateLimitedNow())
        assertEquals(0, NetworkPolicyEngine.cf429Classifier.currentConsecutiveHits())

        var postVerifyCalls = 0
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            postVerifyCalls++
            200 to """{"topic_list":{"topics":[]},"users":[]}"""
        }
        assertEquals(emptyList(), LinuxDoRepository.fetchTopics("latest.json", page = 0))
        assertEquals(1, postVerifyCalls)

        // 3. When a genuine server Retry-After is active alongside a longer local challenge cooldown,
        // clearLocalChallengeRateLimitCooldown clamps to serverWaitDeadline rather than dropping server wait.
        LinuxDoRepository.recordServerRateLimit("25")
        val nowBeforeLocal = System.currentTimeMillis()
        val serverRemainingBefore = (LinuxDoRepository.serverRateLimitUntilMs.value - nowBeforeLocal).coerceAtLeast(0L)
        LinuxDoRepository.noteForegroundChallenge429Cooldown(60_000L)
        assertTrue(LinuxDoRepository.getTransientRateLimitRemainingMs(nowBeforeLocal) >= serverRemainingBefore + 20_000L)
        LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
        val checkNow = System.currentTimeMillis()
        assertTrue(LinuxDoRepository.hasActiveServerRateLimitWait(checkNow))
        val clampedDiff = kotlin.math.abs(
            LinuxDoRepository.getTransientRateLimitRemainingMs(checkNow) -
                (LinuxDoRepository.serverRateLimitUntilMs.value - checkNow).coerceAtLeast(0L)
        )
        assertTrue(clampedDiff <= 50L, "Expected transient rate limit to clamp to serverWaitDeadline, diff=$clampedDiff")
    }

    @Test
    fun challenge429SessionHitsIncrementAcrossRetriesAndEndpointsWhileLocalGuardLogsBlocksAndPausesBgTraffic() = runBlocking {
        do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger.resetForTest()
        val classifier = NetworkPolicyEngine.cf429Classifier
        // Hit #1 on /t/1.json
        assertEquals(ForegroundChallenge429Action.Backoff(30_000L),
            NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = 100_000L, operation = "op-topic-1", manualRetry = false))
        assertEquals(1, classifier.currentConsecutiveHits())
        assertEquals(1, classifier.totalHitsSinceReset())
        // Hit #2 inside active backoff window (retry 2s later) increments totalHitsSinceReset to 2 without breaking backoff counter
        assertEquals(ForegroundChallenge429Action.Backoff(28_000L),
            NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = 102_000L, operation = "op-topic-1", manualRetry = true))
        assertEquals(1, classifier.currentConsecutiveHits())
        assertEquals(2, classifier.totalHitsSinceReset())
        // Hit #3 after backoff expires on a DIFFERENT endpoint still increments sessionHits to 3
        assertEquals(ForegroundChallenge429Action.Backoff(30_000L),
            NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = 135_000L, operation = "op-chat-dm", manualRetry = false))
        assertEquals(3, classifier.totalHitsSinceReset())

        // Local guard logs foreground rejection during active challenge-429 cooldown
        val now = System.currentTimeMillis()
        classifier.reset()
        NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = now, operation = "op-top")
        LinuxDoRepository.noteForegroundChallenge429Cooldown(30_000L)
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ -> 200 to "{}" }
        val blocked = LinuxDoRepository.fetchTopicDetail(3328943, trackVisit = false)
        assertTrue(blocked.loadError != null)
        val guardEntries = do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger.snapshot()
            .filter { it.tag == "LocalGuard" }
        assertTrue(guardEntries.any { it.summary.contains("challenge429_other_op") && it.summary.contains("/t/:id.json") },
            "Expected LocalGuard entry for blocked foreground topic read, got ${guardEntries.map { it.summary }}")

        // Even after backoff expires, verifyAttentionNeeded pauses background timings until verified
        classifier.reset()
        LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
        CookieSentinel.ingestRawCookieString("_t=valid_tok; cf_clearance=stale", domain = "linux.do", hostOnly = true)
        var bgDispatched = 0
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ -> bgDispatched++; 200 to "{}" }
        val batch = do_.linux.lindo.core.connect.ConsolidatedTimingBatch(42, 1000, mutableMapOf(1 to 1000))
        val timingStatus = LinuxDoRepository.sendTopicTimings(batch)
        assertEquals(0, bgDispatched, "Background timings must stay paused while verifyAttentionNeeded is true")
        assertEquals(do_.linux.lindo.core.connect.ScreenTrackEngine.STATUS_SITE_VERIFICATION_REQUIRED, timingStatus)
    }

    @Test
    fun softChallenge429ClearanceRehabilitatesOnConfirmedExactReadRecoveryButNeverOnHard403() = runBlocking {
        CookieSentinel.ingestRawCookieString("_t=valid_tok; cf_clearance=cf_soft_429", domain = "linux.do", hostOnly = true)
        CfClearanceAuthority.confirmHealthy("cf_soft_429")

        val topicUrl = "https://linux.do/t/424242.json"
        val opKey = do_.linux.lindo.core.network.challengeReadKey(UserApiKeyAuthManager.sessionGeneration, "GET", topicUrl)
        val now = System.currentTimeMillis()
        NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = now - 35_000L, operation = opKey)
        NetworkPolicyEngine.handleForegroundChallenge429(429, cfChallengeHtml, nowMs = now - 34_000L, operation = opKey)
        CfClearanceAuthority.noteChallenged("cf_soft_429", soft429 = true)
        assertTrue(CfClearanceAuthority.isChallenged("cf_soft_429"))
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)

        // 1. An unrelated 200 read (different endpoint) must NOT rehabilitate the soft-challenged clearance or clear verifyAttentionNeeded
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            when {
                url.contains("/notifications.json") -> 200 to """{"notifications":[]}"""
                url.contains("/t/424242.json") -> 200 to """{"id":424242,"title":"recovered","post_stream":{"stream":[1],"posts":[{"id":1,"post_number":1,"username":"alice","cooked":"<p>ok</p>"}]}}"""
                url.contains("/topics/timings") -> 200 to "{}"
                else -> 200 to "{}"
            }
        }
        LinuxDoRepository.refreshUnreadNotifications()
        assertTrue(CfClearanceAuthority.isChallenged("cf_soft_429"))
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)

        // 2. Exact challenged read succeeding with 200 OK rehabilitates soft-429 clearance, clears pill, and resumes timings
        val detail = LinuxDoRepository.fetchTopicDetail(424242, trackVisit = false)
        assertEquals(null, detail.loadError)
        assertFalse(CfClearanceAuthority.isChallenged("cf_soft_429"))
        assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        val batch = do_.linux.lindo.core.connect.ConsolidatedTimingBatch(424242, 1000, mutableMapOf(1 to 1000))
        assertEquals(200, LinuxDoRepository.sendTopicTimings(batch))

        // 3. Hard 403 challenged clearance is NEVER rehabilitated by a 200 read
        CfClearanceAuthority.noteChallenged("cf_soft_429", soft429 = false)
        NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
        assertTrue(CfClearanceAuthority.isChallenged("cf_soft_4242").not())
        assertFalse(CfClearanceAuthority.rehabilitateSoft429IfConfirmed("cf_soft_429"))
        assertTrue(CfClearanceAuthority.isChallenged("cf_soft_429"))
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
    }
}
