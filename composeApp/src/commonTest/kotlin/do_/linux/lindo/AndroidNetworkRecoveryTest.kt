package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.coroutines.*
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*

/** Exercise Android policy with its browser executor, without enabling Mac behavior. */
class AndroidNetworkRecoveryTest {
    @Test fun suspectSessionSnapshotRemainsBlockedUntilTheSameSessionConfirmsIt() {
        val guard = do_.linux.lindo.core.network.SessionReseedGuard()
        guard.noteSuspect("old-fixture", 1)
        assertFalse(guard.canRestore("old-fixture", 1))
        guard.noteConfirmed("old-fixture", 2)
        assertFalse(guard.canRestore("old-fixture", 1))
        assertTrue(guard.canRestore("new-fixture", 1))
        guard.noteConfirmed("old-fixture", 1)
        assertTrue(guard.canRestore("old-fixture", 1))
        guard.noteRevoked("old-fixture", 1)
        guard.noteConfirmed("old-fixture", 1)
        assertFalse(guard.canRestore("old-fixture", 1))
        assertTrue(guard.canRestore("old-fixture", 2))
    }

    @BeforeTest fun setup() {
        DesktopNetworkPolicy.enabled = false
        NetworkRecoveryPolicy.androidEnabled = true
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        NetworkRecoveryPolicy.reads.clear()
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
    }

    @AfterTest fun cleanup() {
        NetworkRecoveryPolicy.androidVerifying = false
        NetworkRecoveryPolicy.androidEnabled = false
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.webViewHttpExecutor = null
        NetworkRecoveryPolicy.reads.clear()
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
    }

    @Test fun onlyAServerSuppliedWaitIsShownToTheUser() {
        LinuxDoRepository.noteChallengeRateLimitHit(shortCooldownMs = 4_000L)
        LinuxDoRepository.noteRetryAfter("invalid")
        assertTrue(LinuxDoRepository.isRateLimitedNow())
        assertEquals(0L, LinuxDoRepository.serverRateLimitUntilMs.value)
        LinuxDoRepository.recordServerRateLimit(null, """{"errors":["slow down"],"extras":{"wait_seconds":60}}""")
        val remaining = LinuxDoRepository.serverRateLimitUntilMs.value - System.currentTimeMillis()
        assertTrue(remaining in 59_000L..60_000L)
        LinuxDoRepository.noteRetryAfter("2")
        assertTrue(LinuxDoRepository.serverRateLimitUntilMs.value - System.currentTimeMillis() in 59_000L..60_000L)
    }

    @Test fun serverWaitSurvivesChallengeRecoveryAndShorterResponses() = runBlocking {
        LinuxDoRepository.noteChallengeRateLimitHit("90", shortCooldownMs = 1_800L)
        LinuxDoRepository.noteRetryAfter("1")
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.prepareForManualRecovery()
        assertTrue(LinuxDoRepository.getTransientRateLimitRemainingMs() in 85_000L..90_000L)
    }

    @Test fun androidConcurrentReadsWaitTwoSecondsAndRetryOnlyOnce() = runBlocking {
        val calls = AtomicInteger()
        val times = java.util.Collections.synchronizedList(mutableListOf<Long>())
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet(); times.add(System.nanoTime()); delay(50); 429 to "{}"
        }
        coroutineScope { List(8) { async { LinuxDoRepository.fetchCurrentUserProfile() } }.awaitAll() }
        assertEquals(2, calls.get())
        assertTrue((times[1] - times[0]) / 1_000_000 >= 2_000)
        LinuxDoRepository.prepareForManualRecovery()
        UserApiKeyAuthManager.notifyNetworkRestored()
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(2, calls.get(), "Refresh and connectivity callbacks must preserve the cooldown")
    }

    @Test fun androidHonorsServerCooldownWithoutStartingItsOldInnerRetryLoop() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet(); LinuxDoRepository.noteRetryAfter("60"); 429 to "{}"
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertTrue(LinuxDoRepository.isRateLimitedNow())
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(1, calls.get())
    }

    @Test fun androidBackgroundReadsDoNotQueueRetries() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ -> calls.incrementAndGet(); 429 to "{}" }
        repeat(8) { LinuxDoRepository.fetchCurrentUserProfile(background = true) }
        assertEquals(1, calls.get())
    }

    @Test fun androidChallenge429DoesNotEnterRateLimitRetry() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet(); 429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>challenge</html>"
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(1, calls.get())
    }

    @Test fun androidChallengePausesLaterRequestsAndManualRefreshCannotReopenThem() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet(); 403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>challenge</html>"
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        repeat(5) { LinuxDoRepository.fetchCurrentUserProfile() }
        LinuxDoRepository.prepareForManualRecovery()
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(1, calls.get())
        assertTrue(LinuxDoRepository.isChallengeCooldownActive())
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(2, calls.get())
    }

    @Test fun openVerificationPausesEvenAfterTheTimedCooldownExpires() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ -> calls.incrementAndGet(); 503 to "" }
        NetworkRecoveryPolicy.androidVerifying = true
        LinuxDoRepository.clearChallengeCooldown()
        repeat(5) { LinuxDoRepository.fetchCurrentUserProfile() }
        assertEquals(0, calls.get())
        assertTrue(LinuxDoRepository.shouldPauseForSiteVerification("https://linux.do/latest.json"))
        NetworkRecoveryPolicy.androidVerifying = false
        assertFalse(LinuxDoRepository.shouldPauseForSiteVerification("https://linux.do/latest.json"))
    }

    @Test fun androidInFlightSuccessCannotClearAnotherRequestsCooldown() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            started.complete(Unit); release.await()
            200 to """{"current_user":{"id":1,"username":"android_test","name":"Test","avatar_template":"","trust_level":1}}"""
        }
        val read = async { LinuxDoRepository.fetchCurrentUserProfile() }
        started.await(); LinuxDoRepository.noteRetryAfter("60"); release.complete(Unit)
        read.await()
        assertTrue(LinuxDoRepository.isRateLimitedNow())
    }

    @Test fun androidPreSendWriteFailureAutoRetriesOnceAndRecovers(): Unit = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            if (calls.incrementAndGet() == 1) {
                0 to "[BRIDGE_DIAG:csrf_timeout] phase=csrf_fetch jsMs=4010 err=AbortError: aborted"
            } else {
                200 to """{"id":999,"post_number":5,"username":"tester","cooked":"<p>ok</p>","created_at":"2026-11-19T12:00:00Z"}"""
            }
        }
        val submission = LinuxDoRepository.createPost(topicId = 3201681, raw = "hello world")
        assertTrue(submission is PostSubmission.Published)
        assertEquals(2, calls.get())
    }

    @Test fun androidPreSendWriteFailureExhaustedIsDistinguishedFromUnconfirmedPost(): Unit = runBlocking {
        val preCalls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            preCalls.incrementAndGet()
            0 to "[BRIDGE_DIAG:csrf_timeout] phase=csrf_fetch jsMs=4010 err=AbortError: aborted"
        }
        val preSendErr = assertFailsWith<ApiMutationException> {
            LinuxDoRepository.createPost(topicId = 3201681, raw = "hello world")
        }
        assertEquals(2, preCalls.get())
        assertTrue(preSendErr.message.orEmpty().contains("尚未发送"))

        val postCalls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            postCalls.incrementAndGet()
            0 to "[BRIDGE_DIAG:js_timeout] phase=http_fetch jsMs=15010 err=AbortError: aborted"
        }
        assertFailsWith<PostSubmissionUnconfirmed> {
            LinuxDoRepository.createPost(topicId = 3201681, raw = "hello world")
        }
        assertEquals(1, postCalls.get(), "Post-send timeout must NEVER auto-retry to prevent duplicate posts")
    }

    @Test fun unfinishedWindowSyncLeavesTheReplyUnsent(): Unit = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet()
            0 to "[BRIDGE_DIAG:reply_session_sync_timeout]"
        }
        val failure = assertFailsWith<ApiMutationException> { LinuxDoRepository.createPost(1003, "测试回复") }
        assertEquals("本地登录会话仍在同步，回复尚未发送，草稿已保留", failure.message)
        assertEquals(1, calls.get())
    }

    @Test fun activeVerificationLeavesTheReplyUnsentAndDoesNotRetry(): Unit = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet()
            0 to "[BRIDGE_DIAG:silent_blocked_during_verify]"
        }
        val failure = assertFailsWith<ApiMutationException> { LinuxDoRepository.createPost(1003, "测试回复") }
        assertEquals("正在进行站点验证，内容尚未发送，草稿已保留", failure.message)
        assertEquals(1, calls.get())
    }

    @Test fun androidAppPausedDiagnosticDoesNotAutoRetry() = runBlocking {
        val calls = AtomicInteger()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            calls.incrementAndGet()
            0 to "[BRIDGE_DIAG:app_paused] wallAge=1200ms"
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals(1, calls.get())
    }

    @Test fun loadingTheSameFailedTopicDoesNotRestartItsRetryBudget() = runBlocking {
        val topic = do_.linux.lindo.ui.RecoverableRead.TOPIC
        val failed = androidx.compose.runtime.mutableStateOf<do_.linux.lindo.ui.RecoverableRead?>(topic)
        val attempts = mutableListOf<Int>()
        val waits = mutableListOf<Long>()
        val observer = launch(start = CoroutineStart.UNDISPATCHED) {
            do_.linux.lindo.ui.observeReadRecovery({ failed.value }, { waits.add(it) }) { _, attempt ->
                attempts.add(attempt)
                failed.value = null
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
                yield()
                failed.value = topic
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
                true
            }
        }
        try {
            repeat(10) { yield() }
            assertEquals(listOf(1, 2, 3), attempts)
            assertEquals(listOf(4_000L, 8_000L, 16_000L), waits)
            failed.value = null
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            yield()
            failed.value = topic
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            repeat(10) { yield() }
            assertEquals(listOf(1, 2, 3, 1, 2, 3), attempts)
        } finally {
            observer.cancelAndJoin()
        }
    }

    @Test fun androidCanaryErrorClassifierNeverRetriesRateLimitOrCloudflare() {
        assertTrue(do_.linux.lindo.ui.isSafeCanaryRecoverableError("网络连接不稳定，请稍后重试"))
        assertTrue(do_.linux.lindo.ui.isSafeCanaryRecoverableError("加载失败，请重试"))
        assertFalse(do_.linux.lindo.ui.isSafeCanaryRecoverableError("请求较频繁，请稍后再试"))
        assertFalse(do_.linux.lindo.ui.isSafeCanaryRecoverableError("HTTP 429 限流中"))
        assertFalse(do_.linux.lindo.ui.isSafeCanaryRecoverableError("需要完成站点验证后重试"))
        assertFalse(do_.linux.lindo.ui.isSafeCanaryRecoverableError("登录状态已过期，请重新登录"))
    }

    @Test fun modalNavigationAllowsAllSubframesAndHttpsOrBlankMainFrameOnly() {
        // Subframes (Cloudflare Turnstile helper/sandbox iframes) must NEVER be blocked regardless of scheme.
        for (url in listOf(
            "about:blank",
            "about:srcdoc",
            "blob:https://challenges.cloudflare.com/1234",
            "data:text/html,<html></html>",
            "javascript:void(0)",
            "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/f/ov2/av0/rcv"
        )) {
            val scheme = url.substringBefore(':')
            assertTrue(
                AndroidVerificationEnginePolicy.shouldAllowModalNavigation(
                    isForMainFrame = false,
                    scheme = scheme,
                    fullUrl = url
                ),
                "Subframe navigation must be allowed: $url"
            )
        }
        // Main frame allows https and about:blank, and blocks external/insecure schemes.
        assertTrue(AndroidVerificationEnginePolicy.shouldAllowModalNavigation(true, "https", "https://linux.do/t/123"))
        assertTrue(AndroidVerificationEnginePolicy.shouldAllowModalNavigation(true, "about", "about:blank"))
        assertFalse(AndroidVerificationEnginePolicy.shouldAllowModalNavigation(true, "http", "http://linux.do/"))
        assertFalse(AndroidVerificationEnginePolicy.shouldAllowModalNavigation(true, "intent", "intent://scan/#Intent;end"))
        assertFalse(AndroidVerificationEnginePolicy.shouldAllowModalNavigation(true, "discourse", "discourse://auth_redirect"))
    }

    @Test fun verificationStartUrlLoadsRealForumPageAndNeverHardcodesChallenge() {
        assertEquals("https://linux.do/", AndroidVerificationEnginePolicy.resolveVerificationStartUrl(null))
        assertEquals("https://linux.do/", AndroidVerificationEnginePolicy.resolveVerificationStartUrl(""))
        assertEquals("https://linux.do/", AndroidVerificationEnginePolicy.resolveVerificationStartUrl("https://linux.do/challenge"))
        assertEquals("https://linux.do/", AndroidVerificationEnginePolicy.resolveVerificationStartUrl("https://linux.do/challenge#lindo-verify"))
        assertEquals("https://linux.do/", AndroidVerificationEnginePolicy.resolveVerificationStartUrl("https://evil.example/t/1"))
        assertEquals("https://linux.do/t/3298139", AndroidVerificationEnginePolicy.resolveVerificationStartUrl("https://linux.do/t/3298139#lindo-verify"))
        assertEquals("https://linux.do/latest", AndroidVerificationEnginePolicy.resolveVerificationStartUrl("https://linux.do/latest"))

        // Explicit manual verify target preserves canonical topic path and ignores generic /challenge or root.
        assertEquals("https://linux.do/t/3065931", AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://linux.do/t/topic/3065931#lindo-verify"))
        assertEquals("https://linux.do/t/3065931", AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://linux.do/t/topic/3065931/12#lindo-verify"))
        assertEquals("https://linux.do/t/3065931", AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://linux.do/t/3065931#lindo-verify"))
        assertEquals(null, AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://linux.do/challenge#lindo-verify"))
        assertEquals(null, AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://linux.do/#lindo-verify"))
        assertEquals(null, AndroidVerificationEnginePolicy.resolveExplicitVerifyPageUrl("https://evil.example/t/topic/1#lindo-verify"))
    }

    @Test fun subpathNonChallenge404FallsBackOnceToForumRootWithoutWeakeningEpochGate() {
        assertTrue(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 404,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 404,
                challenged = false,
                alreadyFallbackAttempted = true
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/",
                statusCode = 404,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )
        assertTrue(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 403,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )
        assertTrue(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 410,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/",
                statusCode = 403,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 403,
                challenged = true,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 429,
                challenged = true,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://linux.do/t/3304843",
                statusCode = 404,
                challenged = true,
                alreadyFallbackAttempted = false
            )
        )
        assertFalse(
            AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                url = "https://evil.example/t/3304843",
                statusCode = 404,
                challenged = false,
                alreadyFallbackAttempted = false
            )
        )

        // End-to-end epoch gate trace: /t/3304843 gets 429 challenge -> user solves Turnstile ->
        // origin returns non-challenge 404 on /t/3304843 -> fallback redirects to https://linux.do/ (200 OK) -> completes cleanly.
        val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        gate.onMainFrameHttpError("https://linux.do/t/3304843", statusCode = 429, challenged = true)
        val e1 = gate.onPageStarted("https://linux.do/t/3304843")
        gate.onMainFrameCommitted(e1)
        assertFalse(gate.canCompleteVerification(e1, isForumDocument = true, isChallengeDocument = false))
        gate.onMainFrameFinished(e1)

        // Post-Turnstile Discourse 404 on restricted topic /t/3304843 blocks completion on its own:
        gate.onMainFrameHttpError("https://linux.do/t/3304843", statusCode = 404, challenged = false)
        val e2 = gate.onPageStarted("https://linux.do/t/3304843")
        gate.onMainFrameCommitted(e2)
        assertTrue(gate.isEpochFailed(e2))
        assertFalse(gate.canCompleteVerification(e2, isForumDocument = true, isChallengeDocument = false))

        // Fallback navigation to forum root https://linux.do/ (200 OK) cleanly completes verification:
        val e3 = gate.onPageStarted("https://linux.do/")
        gate.onMainFrameCommitted(e3)
        assertFalse(gate.isEpochFailed(e3))
        assertTrue(gate.canCompleteVerification(e3, isForumDocument = true, isChallengeDocument = false))
    }

    @Test fun clearanceHygieneDetectsDuplicateOrChallengedTicketsWithoutTouchingAuthOrBotCookies() {
        CfClearanceAuthority.reset()
        try {
            // 1. Healthy single cf_clearance is preserved without purging.
            val healthy = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
                rawCookieHeader = "_t=secret_t_tok; cf_clearance=secret_cf_good; __cf_bm=bm_tok",
                rawCookieInfos = listOf(
                    "cf_clearance=secret_cf_good; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None; Partitioned"
                ),
                isChallenged = CfClearanceAuthority::isChallenged
            )
            assertFalse(healthy.hasDuplicates)
            assertFalse(healthy.hasChallenged)
            assertFalse(healthy.shouldPurgeStale)
            assertTrue(healthy.expirySpecs.isEmpty())
            assertFalse("secret_cf_good" in healthy.diagnosticSummary, "Diagnostic summary must never leak cookie values")
            assertFalse("secret_t_tok" in healthy.diagnosticSummary)

            // 2. Duplicate cf_clearance (e.g. legacy Partitioned + fresh unpartitioned) triggers purge of cf_clearance ONLY.
            val duplicate = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
                rawCookieHeader = "_t=secret_t_tok; cf_clearance=old_shadow; cf_clearance=new_rotated",
                rawCookieInfos = listOf(
                    "cf_clearance=old_shadow; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Expires=Wed, 01 Jan 2030 00:00:00 GMT",
                    "cf_clearance=new_rotated; Path=/; Secure; HttpOnly; SameSite=None"
                ),
                isChallenged = CfClearanceAuthority::isChallenged
            )
            assertTrue(duplicate.hasDuplicates)
            assertTrue(duplicate.shouldPurgeStale)
            assertTrue(duplicate.expirySpecs.isNotEmpty())
            assertTrue(duplicate.expirySpecs.all { (_, spec) -> spec.startsWith("cf_clearance=;") && "Max-Age=0" in spec })
            assertTrue(duplicate.expirySpecs.none { (_, spec) ->
                spec.startsWith("_t=") || spec.startsWith("_forum_session=") || spec.startsWith("__cf_bm=") || spec.startsWith("_cfuvid=")
            })
            assertTrue(duplicate.expirySpecs.any { (_, spec) -> "Partitioned" in spec && "Domain=.linux.do" in spec })
            assertFalse("old_shadow" in duplicate.diagnosticSummary)
            assertFalse("new_rotated" in duplicate.diagnosticSummary)

            // An API challenge preserves the browser's single clearance pending a real navigation.
            CfClearanceAuthority.noteChallenged("dead_cf_403")
            val challenged = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
                rawCookieHeader = "_t=secret_t_tok; cf_clearance=dead_cf_403",
                rawCookieInfos = emptyList(),
                isChallenged = CfClearanceAuthority::isChallenged
            )
            assertFalse(challenged.hasDuplicates)
            assertTrue(challenged.hasChallenged)
            assertFalse(challenged.shouldPurgeStale)
            assertTrue(challenged.expirySpecs.isEmpty())
        } finally {
            CfClearanceAuthority.reset()
        }
    }

    @Test fun verificationEpochGateHandlesBothCallbackOrderingsAndQueryRedirects() {
        // Case A: Standard Chromium Android WebView order — onReceivedHttpError arrives BEFORE onPageStarted
        // (both at initial epoch 0 AND across subsequent epoch N -> N+1 reloads/challenges).
        val chromiumGate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        chromiumGate.onMainFrameHttpError("https://linux.do/", statusCode = 403, challenged = true)
        val c1 = chromiumGate.onPageStarted("https://linux.do/")
        chromiumGate.onMainFrameCommitted(c1)
        assertTrue(chromiumGate.isEpochChallenged(c1))
        assertTrue(chromiumGate.isEpochFailed(c1))
        assertFalse(chromiumGate.shouldEvaluateCommittedForum(c1))
        assertFalse(chromiumGate.canCompleteVerification(c1, isForumDocument = true, isChallengeDocument = false))
        chromiumGate.onMainFrameFinished(c1)

        // Same-URL reload returns non-challenge 403 BEFORE onPageStarted (epoch 1 -> 2): must still block completion!
        chromiumGate.onMainFrameHttpError("https://linux.do", statusCode = 403, challenged = false)
        val c2 = chromiumGate.onPageStarted("https://linux.do/")
        chromiumGate.onMainFrameCommitted(c2)
        assertFalse(chromiumGate.isEpochChallenged(c2))
        assertTrue(chromiumGate.isEpochFailed(c2))
        assertFalse(chromiumGate.shouldEvaluateCommittedForum(c2))
        assertFalse(chromiumGate.canCompleteVerification(c2, isForumDocument = true, isChallengeDocument = false))
        chromiumGate.onMainFrameFinished(c2)

        // Next navigation: Turnstile submits to ?__cf_chl_tk=... -> 200 OK Discourse origin commits cleanly!
        val c3 = chromiumGate.onPageStarted("https://linux.do/?__cf_chl_tk=passed_tok")
        chromiumGate.onMainFrameCommitted(c3)
        assertFalse(chromiumGate.isEpochChallenged(c3))
        assertFalse(chromiumGate.isEpochFailed(c3))
        assertTrue(chromiumGate.shouldEvaluateCommittedForum(c3))
        assertTrue(chromiumGate.canCompleteVerification(c3, isForumDocument = true, isChallengeDocument = false))
        chromiumGate.onMainFrameFinished(c3)

        // Case B: Alternate order — onPageStarted arrives BEFORE onReceivedHttpError.
        val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        val e1 = gate.onPageStarted("https://linux.do/")
        gate.onMainFrameHttpError("https://linux.do/", statusCode = 403, challenged = true)
        gate.onMainFrameCommitted(e1)
        assertTrue(gate.isEpochChallenged(e1))
        assertFalse(gate.shouldEvaluateCommittedForum(e1))
        assertFalse(gate.canCompleteVerification(e1, isForumDocument = true, isChallengeDocument = false))
        gate.onMainFrameFinished(e1)

        // Same-URL clean 200 OK after finished 403 must NOT inherit stale pendingError!
        val e2 = gate.onPageStarted("https://linux.do/")
        gate.onMainFrameCommitted(e2)
        assertFalse(gate.isEpochChallenged(e2))
        assertFalse(gate.isEpochFailed(e2))
        assertTrue(gate.shouldEvaluateCommittedForum(e2))
        assertFalse(gate.canCompleteVerification(e1, isForumDocument = true, isChallengeDocument = false))
        assertFalse(gate.canCompleteVerification(e2, isForumDocument = false, isChallengeDocument = true))
        assertTrue(gate.canCompleteVerification(e2, isForumDocument = true, isChallengeDocument = false))

        // Case C: Alternate order where Turnstile redirects to the SAME URL with 200 OK BEFORE onPageFinished(e1) fires!
        val fastRedirectGate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        val f1 = fastRedirectGate.onPageStarted("https://linux.do/")
        fastRedirectGate.onMainFrameHttpError("https://linux.do/", statusCode = 403, challenged = true)
        fastRedirectGate.onMainFrameCommitted(f1)
        assertTrue(fastRedirectGate.isEpochChallenged(f1))
        assertTrue(fastRedirectGate.isEpochFailed(f1))
        assertFalse(fastRedirectGate.canCompleteVerification(f1, isForumDocument = true, isChallengeDocument = false))
        // No onMainFrameFinished(f1) — Turnstile submits and redirects back to https://linux.do/ (200 OK):
        val f2 = fastRedirectGate.onPageStarted("https://linux.do/")
        fastRedirectGate.onMainFrameCommitted(f2)
        assertFalse(fastRedirectGate.isEpochChallenged(f2), "Consumed epoch-1 error must NOT leak into epoch 2")
        assertFalse(fastRedirectGate.isEpochFailed(f2), "Consumed epoch-1 error must NOT leak into epoch 2")
        assertTrue(fastRedirectGate.shouldEvaluateCommittedForum(f2))
        assertTrue(fastRedirectGate.canCompleteVerification(f2, isForumDocument = true, isChallengeDocument = false))

        // Navigation 3: network error blocks completion.
        val e3 = gate.onPageStarted("https://linux.do/")
        gate.onMainFrameNetworkError(e3)
        gate.onMainFrameCommitted(e3)
        assertTrue(gate.isEpochFailed(e3))
        assertFalse(gate.canCompleteVerification(e3, isForumDocument = true, isChallengeDocument = false))
    }

    @Test fun androidForeground403MarksClearanceChallengedWithoutPoisoningRotatedTicketOr429() = runBlocking {
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        CfClearanceAuthority.reset()
        CookieSentinel.clearAll()
        try {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_fg; cf_clearance=cf_fg_stale", verified = true)
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())

            // 1. 429 challenge must NOT poison healthy cf_clearance.
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>rate limited</html>"
            }
            assertFailsWith<ApiReadException> {
                LinuxDoRepository.fetchTopics("latest.json", page = 0)
            }
            assertFalse(CfClearanceAuthority.isChallenged("cf_fg_stale"))

            // 2. Foreground 403 challenge MUST mark carried cf_clearance challenged in CfClearanceAuthority.
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
            }
            assertFailsWith<ApiReadException> {
                LinuxDoRepository.fetchTopics("latest.json", page = 0)
            }
            assertTrue(CfClearanceAuthority.isChallenged("cf_fg_stale"))

            // 3. Stale in-flight 403 returning AFTER verification rotated to a new ticket must NOT poison the new ticket.
            val started = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_fg; cf_clearance=cf_before_verify", verified = true)
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                started.complete(Unit)
                release.await()
                403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>late 403</html>"
            }
            val lateRead = async {
                runCatching { LinuxDoRepository.fetchTopics("latest.json", page = 0) }
            }
            started.await()
            NetworkPolicyEngine.verifyCoordinator.recordManualVerifyCompleted()
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_fg; cf_clearance=cf_after_verify", verified = true)
            release.complete(Unit)
            assertTrue(lateRead.await().exceptionOrNull() is ApiReadException)
            assertFalse(CfClearanceAuthority.isChallenged("cf_after_verify"))
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
        } finally {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }

    @Test fun cloudflareCookieSnapshotSummarizesTrackedCookiesWithoutLeakingSecrets() {
        val snapshot = AndroidVerificationEnginePolicy.inspectCloudflareCookieSnapshot(
            rawCookieHeader = "_t=super_secret_t; _forum_session=super_secret_fs; cf_clearance=secret_cf_1; __cf_bm=secret_bm_1; _cfuvid=secret_uv_1; cf_chl_rc_ni=secret_chl_1",
            rawCookieInfos = listOf(
                "cf_clearance=secret_cf_1; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None; Partitioned",
                "__cf_bm=secret_bm_1; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None",
                "_cfuvid=secret_uv_1; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None",
                "cf_chl_rc_ni=secret_chl_1; Domain=linux.do; Path=/; Secure"
            )
        )
        assertEquals(1, snapshot.clearanceCount)
        assertEquals(1, snapshot.bmCount)
        assertEquals(1, snapshot.cfuvidCount)
        assertEquals(1, snapshot.chlCount)
        assertNotNull(snapshot.clearanceTag)
        assertTrue(snapshot.clearanceTag!!.startsWith("cf#"))
        assertTrue("part=true" in snapshot.diagnosticSummary)
        assertTrue("cf=1[" in snapshot.diagnosticSummary)
        assertTrue("bm=1[" in snapshot.diagnosticSummary)
        assertTrue("cfuvid=1[" in snapshot.diagnosticSummary)
        assertTrue("chl=1[" in snapshot.diagnosticSummary)
        for (secret in listOf("super_secret_t", "super_secret_fs", "secret_cf_1", "secret_bm_1", "secret_uv_1", "secret_chl_1")) {
            assertFalse(secret in snapshot.diagnosticSummary, "Diagnostic summary must never leak raw secret: $secret")
        }

        // Header-only fallback when CookieManagerCompat.getCookieInfo is unavailable
        val fallback = AndroidVerificationEnginePolicy.inspectCloudflareCookieSnapshot(
            rawCookieHeader = "_t=secret_t; cf_clearance=fallback_cf_val",
            rawCookieInfos = emptyList()
        )
        assertEquals(1, fallback.clearanceCount)
        assertEquals(0, fallback.bmCount)
        assertNotNull(fallback.clearanceTag)
        assertFalse("fallback_cf_val" in fallback.diagnosticSummary)
    }

    @Test fun clearanceRejectionTrackerCircuitBreaksDirectlyWithoutDestructiveAutoReset() {
        val tracker = AndroidVerificationEnginePolicy.ClearanceRejectionTracker()
        tracker.seedInitialClearance("cf#pre_existing")

        // 1. Pre-existing unchanged ticket or absent ticket must NOT increment rejection counter.
        val sameAsSeed = tracker.onChallengedMainFrame("cf#pre_existing", inAutoResetCooldown = false)
        assertFalse(sameAsSeed.rejectedFreshTicket)
        assertEquals(0, sameAsSeed.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, sameAsSeed.action)

        val absent = tracker.onChallengedMainFrame(null, inAutoResetCooldown = false)
        assertFalse(absent.rejectedFreshTicket)
        assertEquals(0, absent.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, absent.action)

        // 2. First newly minted cf_clearance rejected -> count = 1, no action yet.
        val r1 = tracker.onChallengedMainFrame("cf#fresh_1", inAutoResetCooldown = false)
        assertTrue(r1.rejectedFreshTicket)
        assertEquals(1, r1.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, r1.action)

        // Duplicate observation of the same ticket (e.g. manual reload without new Turnstile solve) must NOT increment.
        val r1Dup = tracker.onChallengedMainFrame("cf#fresh_1", inAutoResetCooldown = false)
        assertFalse(r1Dup.rejectedFreshTicket)
        assertEquals(1, r1Dup.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, r1Dup.action)

        // 3. Second newly minted cf_clearance rejected -> CIRCUIT_BREAK directly without wiping cookies/WebStorage.
        val r2 = tracker.onChallengedMainFrame("cf#fresh_2", inAutoResetCooldown = false)
        assertTrue(r2.rejectedFreshTicket)
        assertEquals(2, r2.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.CIRCUIT_BREAK, r2.action)
        assertTrue(tracker.isCircuitBroken())

        // Sticky while circuit-broken.
        val sticky = tracker.onChallengedMainFrame("cf#post_3", inAutoResetCooldown = false)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.CIRCUIT_BREAK, sticky.action)

        // Reaching forum resets circuit break & phase counter.
        tracker.onForumReached()
        assertFalse(tracker.isCircuitBroken())
        val afterForum = tracker.onChallengedMainFrame("cf#later_1", inAutoResetCooldown = false)
        assertEquals(1, afterForum.freshRejectionsInPhase)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, afterForum.action)
    }

    @Test fun circuitBreakerRecoveryGuidanceAndManualReloadReset() {
        val echCopy = AndroidVerificationEnginePolicy.describeCircuitBreakerRecovery(echActive = true, vpnActive = false)
        assertTrue("跟随系统网络" in echCopy)
        val vpnCopy = AndroidVerificationEnginePolicy.describeCircuitBreakerRecovery(echActive = false, vpnActive = true)
        assertTrue("challenges.cloudflare.com" in vpnCopy)
        val plainCopy = AndroidVerificationEnginePolicy.describeCircuitBreakerRecovery(echActive = false, vpnActive = false)
        assertTrue("重新加载" in plainCopy)

        val tracker = AndroidVerificationEnginePolicy.ClearanceRejectionTracker()
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.NONE, tracker.onChallengedMainFrame("cf#reopen_1").action)
        assertEquals(AndroidVerificationEnginePolicy.ClearanceRejectionAction.CIRCUIT_BREAK, tracker.onChallengedMainFrame("cf#reopen_2").action)
        assertTrue(tracker.isCircuitBroken())

        // Manual reload clears circuit break for user retry.
        tracker.onManualReload()
        assertFalse(tracker.isCircuitBroken())
    }

    @Test fun singleProvenChallengedClearancePurgedOnlyWhenRequestedBeforeChallengeEscalation() {
        val reportDefault = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
            rawCookieHeader = "cf_clearance=dead_tok_1; __cf_bm=keep_bm; _t=keep_t",
            rawCookieInfos = emptyList(),
            isChallenged = { it == "dead_tok_1" },
            purgeIfOnlyChallenged = false
        )
        assertFalse(reportDefault.shouldPurgeStale)

        val reportEscalate = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
            rawCookieHeader = "cf_clearance=dead_tok_1; __cf_bm=keep_bm; _t=keep_t",
            rawCookieInfos = emptyList(),
            isChallenged = { it == "dead_tok_1" },
            purgeIfOnlyChallenged = true
        )
        assertTrue(reportEscalate.shouldPurgeStale)
        assertTrue(reportEscalate.expirySpecs.isNotEmpty())
        assertTrue(reportEscalate.expirySpecs.all { (_, spec) -> spec.startsWith("cf_clearance=;") })
    }

    @Test fun challengeFallbackUrlMatchingAndSubpathFallbackExclusionPreventLoops() {
        assertTrue(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/challenge"))
        assertTrue(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/challenge/"))
        assertTrue(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/challenge?__cf_chl_tk=tok_1"))
        assertTrue(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/challenge#lindo-verify"))
        assertFalse(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/"))
        assertFalse(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://linux.do/t/3304843"))
        assertFalse(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("http://linux.do/challenge"))
        assertFalse(AndroidVerificationEnginePolicy.isChallengeFallbackUrl("https://evil.example/challenge"))

        // Non-challenge 403/404/410 on /challenge must NEVER fall back to forum root (no / <-> /challenge loop).
        for (status in listOf(403, 404, 410)) {
            assertFalse(
                AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                    url = "https://linux.do/challenge",
                    statusCode = status,
                    challenged = false,
                    alreadyFallbackAttempted = false
                ),
                "/challenge HTTP $status must never bounce back to forum root"
            )
            assertFalse(
                AndroidVerificationEnginePolicy.shouldFallbackSubpathHttpErrorToForumRoot(
                    url = "https://linux.do/challenge?__cf_chl_tk=abc",
                    statusCode = status,
                    challenged = false,
                    alreadyFallbackAttempted = false
                )
            )
        }
    }

    @Test fun healthyUnchallengedClearanceCheckRespectsChallengedSetAndCookieInfos() {
        CfClearanceAuthority.reset()
        try {
            assertFalse(
                AndroidVerificationEnginePolicy.hasHealthyUnchallengedClearance(
                    rawCookieHeader = "_t=tok; _forum_session=sess",
                    rawCookieInfos = emptyList(),
                    isChallenged = CfClearanceAuthority::isChallenged
                )
            )
            CfClearanceAuthority.noteChallenged("stale_cf_ee86b4")
            assertFalse(
                AndroidVerificationEnginePolicy.hasHealthyUnchallengedClearance(
                    rawCookieHeader = "_t=tok; cf_clearance=stale_cf_ee86b4",
                    rawCookieInfos = listOf(
                        "cf_clearance=stale_cf_ee86b4; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None; Partitioned"
                    ),
                    isChallenged = CfClearanceAuthority::isChallenged
                )
            )
            assertTrue(
                AndroidVerificationEnginePolicy.hasHealthyUnchallengedClearance(
                    rawCookieHeader = "_t=tok; cf_clearance=fresh_cf_123",
                    rawCookieInfos = emptyList(),
                    isChallenged = CfClearanceAuthority::isChallenged
                )
            )
            assertTrue(
                AndroidVerificationEnginePolicy.hasHealthyUnchallengedClearance(
                    rawCookieHeader = "_t=tok",
                    rawCookieInfos = listOf(
                        "cf_clearance=fresh_partitioned_cf; Domain=.linux.do; Path=/; Secure; HttpOnly; SameSite=None; Partitioned"
                    ),
                    isChallenged = CfClearanceAuthority::isChallenged
                )
            )
        } finally {
            CfClearanceAuthority.reset()
        }
    }

    @Test fun vpnRead403ThenCellularForumRequiresApiEvidenceBeforeEscalating() {
        val policy = AndroidVerificationEnginePolicy
        val url = "https://linux.do/latest"
        val page = AndroidVerificationPage(7, url, AndroidVerificationPage.vpnState("cell,vpn|tun0|dns"))
        fun recheck(
            network: String = "cell|rmnet0|dns", account: Long = 7, target: String = url,
            write: Boolean = false, limited: Boolean = false
        ) = page.shouldRecheckRead(account, target, network, write, limited)
        assertTrue(recheck())
        assertFalse(recheck("vpn|tun0|other"))
        assertFalse(recheck("none"))
        assertFalse(recheck(account = 8))
        assertFalse(recheck(target = "https://linux.do/"))
        assertFalse(recheck(write = true))
        assertFalse(recheck(limited = true))
        assertFalse(AndroidVerificationPage(7, url).shouldRecheckRead(7, url, "cell|rmnet0|dns", false, false))
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            policy.evaluateForumDocumentCompletion(false, true, false, false, recheckReadAfterVpnChange = recheck())
        )
        assertEquals(
            AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.COMPLETE_AS_HEALTHY_API,
            policy.decideUnchallengedOriginProbeAction(200, false, true, false)
        )
        assertEquals(
            AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.ESCALATE_TO_CHALLENGE_ROUTE,
            policy.decideUnchallengedOriginProbeAction(403, true, false, false)
        )
        for (status in listOf(0, 200, 404, 429)) {
            assertEquals(
                AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
                policy.decideUnchallengedOriginProbeAction(status, false, false, false)
            )
        }
    }

    @Test fun unchallengedForumWithoutClearanceEscalatesOnceToChallengeAndCompletesOnPostTurnstile404() {
        // 1. Normal challenged path (95% case): once a challenge was observed, early-forum completes immediately.
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.COMPLETE,
            AndroidVerificationEnginePolicy.evaluateForumDocumentCompletion(
                challengeObserved = true,
                pageFinished = false,
                hasHealthyClearance = false,
                challengeFallbackAttempted = false
            )
        )

        // 2. Write-only CF challenge case (GET / returns 200 without challenge & cf_clearance is absent):
        val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        val e1 = gate.onPageStarted("https://linux.do/")
        gate.onMainFrameCommitted(e1)
        assertFalse(gate.isEpochFinished(e1))
        assertTrue(gate.canCompleteVerification(e1, isForumDocument = true, isChallengeDocument = false))
        // Before onPageFinished, wait instead of prematurely aborting with stopLoading().
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.WAIT_FOR_PAGE_FINISH,
            AndroidVerificationEnginePolicy.evaluateForumDocumentCompletion(
                challengeObserved = false,
                pageFinished = gate.isEpochFinished(e1),
                hasHealthyClearance = false,
                challengeFallbackAttempted = false
            )
        )

        // After onPageFinished on /, if still unchallenged & no healthy cf_clearance -> escalate strictly ONCE to /challenge.
        gate.onMainFrameFinished(e1)
        assertTrue(gate.isEpochFinished(e1))
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.ESCALATE_TO_CHALLENGE_ROUTE,
            AndroidVerificationEnginePolicy.evaluateForumDocumentCompletion(
                challengeObserved = false,
                pageFinished = gate.isEpochFinished(e1),
                hasHealthyClearance = false,
                challengeFallbackAttempted = false
            )
        )

        // Escalated /challenge hits 403 cf-mitigated=challenge -> IGNORE origin-completion until user solves Turnstile.
        gate.onMainFrameHttpError("https://linux.do/challenge", statusCode = 403, challenged = true)
        val e2 = gate.onPageStarted("https://linux.do/challenge")
        gate.onMainFrameCommitted(e2)
        assertTrue(gate.isEpochChallenged(e2))
        assertEquals(
            AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.IGNORE,
            AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
                url = "https://linux.do/challenge",
                statusCode = 403,
                challenged = true,
                challengeObserved = true,
                hasHealthyClearance = false
            )
        )

        // Build 185: the 404 and healthy cookie were observed while page 2 was still current.
        // onPageStarted(page 3) followed 11 ms after the decision. Only page 3 can finish.
        gate.onMainFrameFinished(e2)
        val target = "https://linux.do/challenge?__cf_chl_tk=passed_tok"
        gate.onMainFrameHttpError(target, statusCode = 404, challenged = false)
        assertNull(gate.claimChallengeRoute404())
        val e3 = gate.onPageStarted(target)
        assertEquals(e3, gate.claimChallengeRoute404())
        gate.onMainFrameFinished(e3)
        assertTrue(gate.isChallengeRoute404(e3))
        assertFalse(gate.shouldEvaluateCommittedForum(e3))
        assertNull(gate.claimChallengeRoute404())
        assertEquals(
            AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.COMPLETE,
            AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
                url = target,
                statusCode = 404,
                challenged = false,
                challengeObserved = true,
                hasHealthyClearance = true
            )
        )
    }

    @Test fun challenge404BeforeStartBelongsToNextEpochEvenIfPreviousPageFinishesLate() {
        val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
        val url = "https://linux.do/challenge"
        val challenged = gate.onPageStarted(url)
        gate.onMainFrameHttpError(url, 403, challenged = true)
        gate.onMainFrameHttpError(url, 404, challenged = false)
        assertNull(gate.claimChallengeRoute404())
        gate.onMainFrameFinished(challenged)
        val origin = gate.onPageStarted(url)
        assertEquals(origin, gate.claimChallengeRoute404())
        assertFalse(gate.isEpochChallenged(origin))
        gate.onMainFrameFinished(origin)
        assertTrue(gate.isChallengeRoute404(origin))
        assertNull(gate.claimChallengeRoute404())
        assertFalse(gate.shouldEvaluateCommittedForum(origin))
        gate.onPageStarted(url)
        assertFalse(gate.isChallengeRoute404(origin))
        assertNull(gate.claimChallengeRoute404())
    }

    @Test fun challenge404AfterStartIsConsumedOnceAndCancelledOnFailureOrNewNavigation() {
        val url = "https://linux.do/challenge?redirect=1"
        for (committed in listOf(false, true)) {
            val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
            val epoch = gate.onPageStarted(url)
            if (committed) gate.onMainFrameCommitted(epoch)
            gate.onMainFrameHttpError(url, 404, challenged = false)
            assertEquals(epoch, gate.claimChallengeRoute404())
            assertNull(gate.claimChallengeRoute404())
            gate.onMainFrameNetworkError(epoch)
            assertFalse(gate.isChallengeRoute404(epoch))
            gate.onPageStarted(url)
            assertNull(gate.claimChallengeRoute404())
        }
    }

    @Test fun challenge404DoesNotAcceptAnotherHostTopicOrChallengedResponse() {
        for (url in listOf("https://linux.do/t/777", "https://other.invalid/challenge", "https://linux.do/challenge")) {
            val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
            gate.onMainFrameHttpError(url, 404, challenged = url == "https://linux.do/challenge")
            gate.onPageStarted(url)
            assertNull(gate.claimChallengeRoute404())
        }
    }

    @Test fun challenge404WaitsForSlowCookieAndNeverAcceptsAChangingOrLateValueOnTimeout() {
        val budget = AndroidVerificationEnginePolicy.POST_CHALLENGE_SETTLE_404_BUDGET_MS
        fun observation() = AndroidVerificationEnginePolicy.ClearanceSettleTracker(
            setOf("old"), 0L, maxBudgetMs = budget
        )
        val slow = observation()
        assertFalse(slow.evaluate("old", 2_500L))
        assertFalse(slow.evaluateAll(listOf("old", "new"), 4_000L))
        assertFalse(slow.evaluate("new", 5_249L))
        assertTrue(slow.evaluate("new", 5_250L))
        assertEquals("new", slow.settledClearance)

        val changing = observation()
        assertFalse(changing.evaluate("first", budget - 1_000))
        assertTrue(changing.evaluate("second", budget))
        assertNull(changing.settledClearance)
        val stale = observation()
        assertTrue(stale.evaluate("old", budget))
        assertNull(stale.settledClearance)
    }

    @Test fun postChallenge404RequiresFreshUnchallengedEvidenceEvenAfterSettleTimeout() {
        val policy = AndroidVerificationEnginePolicy
        val initial = policy.clearanceValues("cf_clearance=old", listOf("cf_clearance=partitioned; Partitioned"))
        fun accepts(current: String, observed: Boolean = true): Boolean {
            val usable = policy.hasUsableClearance(listOf(current), initial) { it == "rejected" }
            return policy.evaluateChallengeRouteOriginResponse(
                policy.CHALLENGE_FALLBACK_URL, 404, false, observed, usable
            ) == AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.COMPLETE
        }
        val tracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(initial, 0L)
        assertTrue(tracker.evaluate("old", policy.POST_CHALLENGE_SETTLE_MAX_BUDGET_MS))
        for (value in listOf("", "old", "partitioned", "rejected")) assertFalse(accepts(value))
        assertFalse(accepts("fresh", observed = false))
        assertTrue(accepts("fresh"))
    }

    @Test fun unchallengedForumAndFallbackDoNotReportVerificationPassed() {
        // Already holding healthy cf_clearance on finished forum page -> return without touching /challenge.
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.evaluateForumDocumentCompletion(
                challengeObserved = false,
                pageFinished = true,
                hasHealthyClearance = true,
                challengeFallbackAttempted = false
            )
        )

        // If /challenge was already attempted and forum still shows without challenge or clearance -> hold modal, no loop.
        assertEquals(
            AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.evaluateForumDocumentCompletion(
                challengeObserved = false,
                pageFinished = true,
                hasHealthyClearance = false,
                challengeFallbackAttempted = true
            )
        )

        // If /challenge itself returns non-challenge 404/200 without ever challenging AND without healthy cf_clearance ->
        // hold modal with honest prompt (NEVER auto-close as "安全验证已刷新" and NEVER auto-loop).
        assertEquals(
            AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
                url = "https://linux.do/challenge",
                statusCode = 404,
                challenged = false,
                challengeObserved = false,
                hasHealthyClearance = false
            )
        )
        assertEquals(
            AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
                url = "https://linux.do/challenge",
                statusCode = 200,
                challenged = false,
                challengeObserved = false,
                hasHealthyClearance = false
            )
        )

        // An incumbent healthy clearance confirms neither a challenge nor a pass in this window.
        assertEquals(
            AndroidVerificationEnginePolicy.ChallengeRouteResponseDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
                url = "https://linux.do/challenge",
                statusCode = 404,
                challenged = false,
                challengeObserved = false,
                hasHealthyClearance = true
            )
        )
    }

    @Test fun serverWaitSurvivesVerificationAndAnEarlierSuccessfulRead() = runBlocking {
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        try {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            // 1. Long server wait (e.g. 1822s from pre-verify 429) arms banner deadline and cooldown.
            LinuxDoRepository.recordServerRateLimit("1822")
            assertTrue(LinuxDoRepository.serverRateLimitUntilMs.value - System.currentTimeMillis() > 1_800_000L)
            assertTrue(LinuxDoRepository.isRateLimitedNow())

            // 2. Background 200 OK must NOT prematurely clear a foreground server wait.
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                200 to """{"current_user":{"id":1,"username":"android_test","name":"Test","avatar_template":"","trust_level":1}}"""
            }
            LinuxDoRepository.fetchCurrentUserProfile(background = true)
            assertTrue(LinuxDoRepository.hasActiveServerRateLimitWait())

            // A visible verification can finish while the server still requires waiting.
            LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
            val postVerificationReads = AtomicInteger()
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                postVerificationReads.incrementAndGet()
                200 to """{"topic_list":{"topics":[]},"users":[]}"""
            }
            val paused = assertFailsWith<ApiReadException> {
                LinuxDoRepository.fetchTopics("latest.json", page = 0)
            }
            assertEquals(ApiFailureKind.RateLimited, paused.kind)
            assertEquals(0, postVerificationReads.get())
            assertTrue(LinuxDoRepository.hasActiveServerRateLimitWait())
            LinuxDoRepository.clearTransientRateLimit()

            // 4. Epoch race guard: a foreground read dispatched BEFORE a newer 429 must NOT clear the newer 429.
            val started = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                started.complete(Unit)
                release.await()
                200 to """{"topic_list":{"topics":[]},"users":[]}"""
            }
            val slowRead = async { LinuxDoRepository.fetchTopics("latest.json", page = 0) }
            started.await()
            LinuxDoRepository.recordServerRateLimit("90")
            release.complete(Unit)
            slowRead.await()
            assertTrue(LinuxDoRepository.serverRateLimitUntilMs.value - System.currentTimeMillis() in 85_000L..90_000L)
            assertTrue(LinuxDoRepository.isRateLimitedNow())
        } finally {
            LinuxDoRepository.clearTransientRateLimit()
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
        }
    }

    @Test fun actionOnlyWrite429AndBackground429DoNotPoisonGlobalServerWaitPolicy() {
        val actionJson429 = """{"errors":["您执行此操作的次数过多，请等待 30 分钟后再试。"],"error_type":"rate_limit","extras":{"wait_seconds":1800}}"""
        // Action-specific Discourse JSON write 429 must stay scoped to that action (never poison home feed).
        assertFalse(
            LinuxDoRepository.shouldRecordGlobalServerRateLimit(
                isRead = false,
                isBackground = false,
                isChallengeMitigated = false,
                body = actionJson429
            )
        )
        // Background 429s must never hijack the foreground home feed banner.
        assertFalse(
            LinuxDoRepository.shouldRecordGlobalServerRateLimit(
                isRead = true,
                isBackground = true,
                isChallengeMitigated = false,
                body = actionJson429
            )
        )
        assertFalse(
            LinuxDoRepository.shouldRecordGlobalServerRateLimit(
                isRead = false,
                isBackground = true,
                isChallengeMitigated = true,
                body = "<html>challenge</html>"
            )
        )
        // Foreground read 429 (JSON or CF edge) and foreground CF-mitigated write challenge-429 DO record wait (until cleared by 200 OK).
        assertTrue(
            LinuxDoRepository.shouldRecordGlobalServerRateLimit(
                isRead = true,
                isBackground = false,
                isChallengeMitigated = false,
                body = actionJson429
            )
        )
        assertTrue(
            LinuxDoRepository.shouldRecordGlobalServerRateLimit(
                isRead = false,
                isBackground = false,
                isChallengeMitigated = true,
                body = "<html>wait</html>"
            )
        )
    }

    @Test fun multiVariantChallengedClearanceSetDoesNotOverwriteAndClearsOnRotation() {
        CfClearanceAuthority.reset()
        try {
            CfClearanceAuthority.noteChallenged("stale_host_cf")
            CfClearanceAuthority.noteChallenged("stale_domain_cf")
            assertTrue(CfClearanceAuthority.isChallenged("stale_host_cf"))
            assertTrue(CfClearanceAuthority.isChallenged("stale_domain_cf"))
            assertNull(CfClearanceAuthority.selectWinner(listOf("stale_host_cf", "stale_domain_cf")))

            val rotated = CfClearanceAuthority.selectWinner(
                listOf("stale_host_cf", "stale_domain_cf", "fresh_rotated_cf"),
                verified = true
            )
            assertEquals("fresh_rotated_cf", rotated)
            assertFalse(CfClearanceAuthority.isChallenged("stale_host_cf"))
            assertFalse(CfClearanceAuthority.isChallenged("stale_domain_cf"))
            assertNull(CfClearanceAuthority.challenged)
        } finally {
            CfClearanceAuthority.reset()
        }
    }

    @Test fun headerlessNonChallenge429ArmsShortLocalCooldownWithoutServerCountdownBanner() = runBlocking {
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        try {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            LinuxDoRepository.clearTransientRateLimit()
            LinuxDoRepository.recordServerRateLimit(null, null)
            assertTrue(LinuxDoRepository.isRateLimitedNow(), "headerless 429 must arm a short local cooldown")
            assertFalse(
                LinuxDoRepository.hasActiveServerRateLimitWait(),
                "headerless 429 must not fabricate a long server countdown banner"
            )
        } finally {
            LinuxDoRepository.clearTransientRateLimit()
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
        }
    }

    @Test fun linkPickerSearchDoesNotCascadeToFullSearchAfter429() = runBlocking {
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val requestedUrls = mutableListOf<String>()
        try {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            LinuxDoRepository.clearTransientRateLimit()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                requestedUrls += url
                429 to """{"errors":["slow down"],"error_type":"rate_limit"}"""
            }
            val err = assertFailsWith<ApiReadException> {
                LinuxDoRepository.searchTopicsForLinkPicker("lindo429guard")
            }
            assertEquals(ApiFailureKind.RateLimited, err.kind)
            assertEquals(
                1,
                requestedUrls.size,
                "429 on /search/query.json must not cascade into /search.json: $requestedUrls"
            )
        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            LinuxDoRepository.clearTransientRateLimit()
        }
    }

    @Test fun missingBrowserSessionCredentialNeverCrashesBackgroundOrBooleanMutations() = runBlocking {
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val auth = UserApiKeyAuthManager
        val repo = LinuxDoRepository
        try {
            auth.restorePersistedSession(
                AuthenticatedUserProfile(42, "wind", "Wind"),
                null,
                "_t=saved_cookie_token; cf_clearance=fixture"
            )
            var executorCalls = 0
            auth.webViewHttpExecutor = { _, _, _, _ ->
                executorCalls++
                repo.requireBrowserWriteCredential(hasToken = false, hasApiKeyHeader = false)
                200 to "{}"
            }

            // 1. Background timings & MessageBus poll must degrade cleanly (no uncaught ApiMutationException on @main)
            val batch = do_.linux.lindo.core.connect.ConsolidatedTimingBatch(
                topicId = 3364890,
                topicTimeMs = 1_500,
                timingsMs = mutableMapOf(1 to 1_500)
            )
            assertNull(repo.sendTopicTimings(batch))
            assertNull(repo.pollMessageBus("cid-test", mapOf("/latest" to 1L)))

            // 2. Result-object & Boolean UI mutations must return failure cleanly instead of crashing UI coroutines
            val reaction = repo.togglePostReactionDetailed(100, "heart")
            assertFalse(reaction.ok)
            assertTrue(reaction.errorMessage.orEmpty().contains("浏览器登录状态已丢失"))

            val boost = repo.createPostBoost(100, "nice")
            assertFalse(boost.ok)
            assertTrue(boost.errorMessage.orEmpty().contains("浏览器登录状态已丢失"))

            val delBoost = repo.deletePostBoost(100, 1L)
            assertFalse(delBoost.ok)
            assertTrue(delBoost.errorMessage.orEmpty().contains("浏览器登录状态已丢失"))

            assertFalse(repo.setTopicNotificationLevel(3364890, 2))
            assertTrue(repo.lastMutationErrorOr("").contains("浏览器登录状态已丢失"))

            assertFalse(repo.toggleFollowUser("jedilus", follow = true))
            assertTrue(repo.lastMutationErrorOr("").contains("浏览器登录状态已丢失"))

            assertFalse(repo.markNotificationsRead())
            assertFalse(repo.markSingleNotificationRead(501))
            assertFalse(repo.deletePost(100))
            assertFalse(repo.deleteBookmark(10))
            assertFalse(repo.deleteBookmarkById(10))
            assertNull(repo.saveBookmarkWithReminder(100, "memo"))
            assertFalse(repo.acceptPostSolution(100))
            assertFalse(repo.unacceptPostSolution(100))
            assertFalse(repo.flagPost(100, 4, "spam"))
            assertFalse(repo.inviteUserToPm(10, "jedilus"))
            assertFalse(repo.removeUserFromPm(10, "jedilus"))
            assertFalse(repo.revokeUserApiKeySilently("temp-key"))

            // 3. Diagnostic report send surfaces an actionable login-state notice instead of opaque failure
            val diagErr = assertFailsWith<DiagnosticSendException> {
                repo.sendDiagnosticReport("wind", auth.sessionGeneration, "diag.log", "log body")
            }
            assertEquals("已导出，登录状态异常，请重新登录后再发送", diagErr.notice)
            assertTrue(executorCalls >= 15)

            // 4. Once SessionReseedGuard pauses a suspect token, sendTopicTimings skips before touching WebView
            val callsBeforeGuard = executorCalls
            repo.sessionReseedGuard.noteSuspect("saved_cookie_token", auth.sessionGeneration)
            assertNull(repo.sendTopicTimings(batch))
            assertEquals(callsBeforeGuard, executorCalls, "sendTopicTimings should skip locally while reseed is paused")
        } finally {
            auth.webViewHttpExecutor = prevExec
            auth.logout()
            CookieSentinel.clearAll()
        }
    }

    @Test fun postChallengeCommittedNavigationFastTracksAndSalvagesManualCloseWithFreshClearance() {
        CfClearanceAuthority.reset()
        try {
            val policy = AndroidVerificationEnginePolicy
            val preVerify = setOf("cf_stale_263fb9")
            CfClearanceAuthority.noteChallenged("cf_stale_263fb9")

            // Page 1: initial challenge page (429 cf-mitigated=challenge). Must NEVER fast-track or salvage dismiss!
            val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
            gate.onMainFrameHttpError("https://linux.do/t/3296532", statusCode = 429, challenged = true)
            val e1 = gate.onPageStarted("https://linux.do/t/3296532")
            gate.onMainFrameCommitted(e1)
            assertFalse(gate.canFastTrackCommittedPostChallenge(e1, isChallengeDocument = false))
            assertFalse(gate.canSalvagePostChallengeDismiss())

            // Page 2: Turnstile passes and redirects to main frame (state=waiting before #data-preloaded finishes).
            // Chromium CookieManager already received the brand-new unchallenged cf_clearance (`cf_fresh_b21855`).
            val e2 = gate.onPageStarted("https://linux.do/t/3296532")
            // Even 200ms after onPageStarted (before onPageCommitVisible), manual `×` close salvages the fresh clearance:
            assertTrue(gate.canSalvagePostChallengeDismiss())
            val hasFresh = policy.hasUsableClearance(
                values = listOf("cf_stale_263fb9", "cf_fresh_b21855"),
                excluding = preVerify,
                isChallenged = CfClearanceAuthority::isChallenged
            )
            assertTrue(hasFresh)
            assertTrue(
                policy.shouldSalvageManualDismissAsVerified(
                    verifying = true,
                    circuitBroken = false,
                    noChallengePrompted = false,
                    hasPageError = false,
                    sameAccountSession = true,
                    challengeObserved = true,
                    reloadedAfterChallenge = false,
                    host = "linux.do",
                    epochEligible = gate.canSalvagePostChallengeDismiss(),
                    freshClearanceRotated = hasFresh
                )
            )
            // Without a fresh unchallenged cf_clearance (e.g. only pre-verify or challenged cookie), dismiss is NOT salvaged:
            val onlyStale = policy.hasUsableClearance(
                values = listOf("cf_stale_263fb9"),
                excluding = preVerify,
                isChallenged = CfClearanceAuthority::isChallenged
            )
            assertFalse(onlyStale)
            assertFalse(
                policy.shouldSalvageManualDismissAsVerified(
                    verifying = true,
                    circuitBroken = false,
                    noChallengePrompted = false,
                    hasPageError = false,
                    sameAccountSession = true,
                    challengeObserved = true,
                    reloadedAfterChallenge = false,
                    host = "linux.do",
                    epochEligible = gate.canSalvagePostChallengeDismiss(),
                    freshClearanceRotated = onlyStale
                )
            )

            // Once onPageCommitVisible(page=2) fires while Discourse DOM is still streaming (isForum = false),
            // fast-track triggers immediately without waiting 8–10s for full Ember/HTML payload:
            gate.onMainFrameCommitted(e2)
            assertTrue(gate.canFastTrackCommittedPostChallenge(e2, isChallengeDocument = false))
            assertTrue(
                policy.canFastTrackPostChallengeClearance(
                    host = "linux.do",
                    challengeObserved = true,
                    reloadedAfterChallenge = false,
                    epochEligible = gate.canFastTrackCommittedPostChallenge(e2, isChallengeDocument = false),
                    freshClearanceRotated = hasFresh
                )
            )

            // Guardrails: if page=2 renders a JS challenge interstitial or hits a non-challenge 404 on a restricted
            // topic (before root fallback), neither fast-track nor dismiss salvage is permitted on that failed epoch:
            assertFalse(gate.canFastTrackCommittedPostChallenge(e2, isChallengeDocument = true))
            val jsChallengeGate = AndroidVerificationEnginePolicy.VerificationEpochGate().apply {
                onMainFrameHttpError("https://linux.do/", statusCode = 429, challenged = true)
                onPageStarted("https://linux.do/")
                val p2 = onPageStarted("https://linux.do/")
                onMainFrameCommitted(p2)
                onJsChallengeObserved(p2)
            }
            assertFalse(jsChallengeGate.canFastTrackCommittedPostChallenge(2L, isChallengeDocument = false))
            assertFalse(jsChallengeGate.canSalvagePostChallengeDismiss())

            val restrictedTopicGate = AndroidVerificationEnginePolicy.VerificationEpochGate().apply {
                onMainFrameHttpError("https://linux.do/t/9999999", statusCode = 429, challenged = true)
                val p1 = onPageStarted("https://linux.do/t/9999999")
                onMainFrameCommitted(p1)
                onMainFrameFinished(p1)
                onMainFrameHttpError("https://linux.do/t/9999999", statusCode = 404, challenged = false)
                val p2 = onPageStarted("https://linux.do/t/9999999")
                onMainFrameCommitted(p2)
            }
            assertFalse(restrictedTopicGate.canFastTrackCommittedPostChallenge(2L, isChallengeDocument = false))
            assertFalse(restrictedTopicGate.canSalvagePostChallengeDismiss())
        } finally {
            CfClearanceAuthority.reset()
        }
    }

    @Test
    fun unchallengedOriginProbeAndSingle404GuardAndInteractiveChatBypassQuietWindow() = kotlinx.coroutines.runBlocking {
        // 1. Unchallenged HTML origin probe resolves JSON 429 vs HTML 200 mismatch cleanly
        assertEquals(
            AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.COMPLETE_AS_HEALTHY_API,
            AndroidVerificationEnginePolicy.decideUnchallengedOriginProbeAction(
                probeStatus = 200,
                probeChallenged = false,
                probeHasCsrf = true,
                challengeFallbackAttempted = false
            )
        )
        assertEquals(
            AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.ESCALATE_TO_CHALLENGE_ROUTE,
            AndroidVerificationEnginePolicy.decideUnchallengedOriginProbeAction(
                probeStatus = 429,
                probeChallenged = true,
                probeHasCsrf = false,
                challengeFallbackAttempted = false
            )
        )
        assertEquals(
            AndroidVerificationEnginePolicy.UnchallengedOriginProbeDecision.ORIGIN_REACHED_WITHOUT_CHALLENGE,
            AndroidVerificationEnginePolicy.decideUnchallengedOriginProbeAction(
                probeStatus = 429,
                probeChallenged = true,
                probeHasCsrf = false,
                challengeFallbackAttempted = true
            )
        )

        // 2. Deleted/no-permission topic HTTP 404 never double-fires when browser `_t` cookie was already intact
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevCanRecover = UserApiKeyAuthManager.canRecoverMissingBrowserSession
        val prevUser = UserApiKeyAuthManager.currentUser
        CookieSentinel.clearAll()
        LinuxDoRepository.clearTransientRateLimit()
        try {
            CookieSentinel.ingestRawCookieString("_t=intact_session_token; cf_clearance=cf_ok", domain = "linux.do")
            UserApiKeyAuthManager.recordWebSessionLogin(
                username = "tester",
                displayName = "Tester",
                avatarUrl = "",
                trustLevel = 2,
                userId = 77
            )
            var topic404Calls = 0
            UserApiKeyAuthManager.canRecoverMissingBrowserSession = { false }
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                if (url.contains("/t/2709627.json")) {
                    topic404Calls++
                    404 to """{"errors":["找不到请求的 URL 或资源。"],"error_type":"not_found"}"""
                } else {
                    200 to "{}"
                }
            }
            val missing = LinuxDoRepository.fetchTopicDetail(2709627, trackVisit = false)
            assertEquals(1, topic404Calls, "Genuine 404 with intact _t must never fire a duplicate 404 request")
            assertTrue(missing.unavailable)

            // When `_t` WAS missing and restored (`canRecoverMissingBrowserSession = { true }`), replay still heals PMs
            var healedCalls = 0
            UserApiKeyAuthManager.canRecoverMissingBrowserSession = { true }
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                if (url.contains("/t/880001.json")) {
                    healedCalls++
                    if (healedCalls == 1) 404 to """{"error_type":"not_found"}"""
                    else 200 to """{"id":880001,"title":"恢复私信","archetype":"private_message","posts_count":1,"post_stream":{"stream":[1],"posts":[{"id":1,"post_number":1,"username":"tester","cooked":"<p>ok</p>"}]}}"""
                } else {
                    200 to "{}"
                }
            }
            val healed = LinuxDoRepository.fetchTopicDetail(880001, trackVisit = false)
            assertEquals(2, healedCalls)
            assertNull(healed.loadError)

            // 3. Post-verify 20s quiet window never marks CommunityPanelState.listFailed on background poll,
            // while interactive Chat open loads immediately via foreground lane!
            val panel = do_.linux.lindo.ui.CommunityPanelState("tester")
            var chatHttpCalls = 0
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
                if (url.contains("/chat/api/me/channels")) {
                    chatHttpCalls++
                    val bg = headers["Discourse-Background"] == "true"
                    assertFalse(bg, "Interactive chat read must bypass background quiet lane")
                    200 to """{"direct_message_channels":[{"id":9,"current_user_membership":{"muted":false}}],"tracking":{"channel_tracking":{"9":{"unread_count":1}}}}"""
                } else {
                    200 to "{}"
                }
            }
            LinuxDoRepository.armPostVerifyBackgroundQuietWindow(System.currentTimeMillis())
            assertNull(panel.readChannels(77, interactive = false))
            assertFalse(panel.listFailed, "Local post-verify deferral must NOT mark chat list as failed")
            assertEquals(0, chatHttpCalls)

            val snap = assertNotNull(panel.readChannels(77, interactive = true))
            assertFalse(panel.listFailed)
            assertEquals(1, snap.channels.size)
            assertEquals(1, chatHttpCalls)
        } finally {
            LinuxDoRepository.clearTransientRateLimit()
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.canRecoverMissingBrowserSession = prevCanRecover
            if (prevUser == null) UserApiKeyAuthManager.logout()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun cookieSentinelPurgesConsumedRtAndIsolatesSubresourceCookiesAndSpacesVpnSessionChecks() = kotlinx.coroutines.runBlocking {
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevBrowserOnly = UserApiKeyAuthManager.requireBrowserTransportOnly
        val prevEchSnap = do_.linux.lindo.core.network.EchRoutingPolicy.snapshot
        CookieSentinel.clearAll()
        try {
            UserApiKeyAuthManager.webViewHttpExecutor = null
            UserApiKeyAuthManager.requireBrowserTransportOnly = false

            // 1. Login snapshot carries `_t`, `_forum_session`, single-use `_rt`, and `cf_clearance`:
            CookieSentinel.syncFromAuthoritativeBrowserCookieString(
                "_t=tok_initial; _forum_session=fs_initial; _rt=rt_single_use; cf_clearance=cf_live",
                domain = "linux.do"
            )
            assertEquals("rt_single_use", CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["_rt"]?.value)
            // Persistence/default header (`buildCookieHeader`) must NEVER export ephemeral `_rt` to disk!
            val diskSnapshot = CookieSentinel.buildCookieHeader(targetHost = "linux.do", includeCloudflareCookies = true)
            assertTrue(diskSnapshot.contains("_t=tok_initial"))
            assertFalse(diskSnapshot.contains("_rt="), "Ephemeral _rt must never be exported to persisted raw_cookies")

            // Subresource cookie isolation:
            // - Public avatars/emojis carry ZERO account session cookies (`_t`, `_forum_session`, `_rt`):
            val avatarHeader = CookieSentinel.buildSubresourceCookieHeader(
                urlPath = "/user_avatar/linux.do/alice/144/123_2.png",
                targetHost = "linux.do",
                includeCloudflareCookies = true
            )
            assertFalse(avatarHeader.contains("_t="))
            assertFalse(avatarHeader.contains("_forum_session="))
            assertFalse(avatarHeader.contains("_rt="))
            assertTrue(avatarHeader.contains("cf_clearance=cf_live"))

            // - Protected origin uploads carry read-only `_t`, strictly stripping `_rt` and `_forum_session`:
            val uploadHeader = CookieSentinel.buildSubresourceCookieHeader(
                urlPath = "/uploads/default/original/4X/a/b/c/file.png",
                targetHost = "linux.do",
                includeCloudflareCookies = false
            )
            assertEquals("_t=tok_initial", uploadHeader)

            // 2. Browser consumes & deletes `_rt` on first API call (`GET /latest.json` -> `_rt` absent):
            // `CookieSentinel` must immediately purge the consumed `_rt` (zero zombie `_rt` retention!).
            CookieSentinel.syncFromAuthoritativeBrowserCookieString(
                "_t=tok_rotated; _forum_session=fs_rotated; cf_clearance=cf_live",
                domain = "linux.do"
            )
            assertNull(
                CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["_rt"],
                "Consumed _rt missing from authoritative browser snapshot must be purged immediately"
            )
            assertEquals("tok_rotated", CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["_t"]?.value)

            // 3. Redacted forensic `BridgeCallDiagSink` metadata carries `t=t#...`, `rtTag=rt#...`, `loggedOutHdr=true`
            val sink = do_.linux.lindo.core.network.BridgeCallDiagSink().apply {
                cfTag = "cf#b34952"
                tTag = "t#1a2b3c"
                hasRt = true
                rtTag = "rt#9f8e7d"
                loggedOutHeader = true
                csrfMode = "cached"
                requestTag = "2a7a90ea"
                responseSource = "target"
                targetDispatched = true
            }
            val meta = sink.formatCompactMeta()
            assertTrue(meta.contains("cf=cf#b34952 t=t#1a2b3c rt=true rtTag=rt#9f8e7d loggedOutHdr=true"))

            // 4. VPN mode (`echActive = false, vpnActive = true`) ALSO spaces background auth-failure session checks
            // so `403 -> /session/current.json -> confirm -> GET /` never bursts 4 requests within 2.1s!
            do_.linux.lindo.core.network.EchRoutingPolicy.publishSnapshot(
                prevEchSnap.copy(
                    mode = do_.linux.lindo.core.network.EchRoutingMode.SYSTEM_DEFAULT,
                    active = false,
                    vpnActive = true
                )
            )
            val user = AuthenticatedUserProfile(userId = 88, username = "huawei_vpn", displayName = "H", trustLevel = 2)
            UserApiKeyAuthManager.restorePersistedSession(user, null, "_t=vpn_tok")
            val timestamps = java.util.concurrent.CopyOnWriteArrayList<Long>()
            val homeReached = kotlinx.coroutines.CompletableDeferred<Unit>()
            val triggerAtMs = System.currentTimeMillis()
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                timestamps += System.currentTimeMillis()
                when (url) {
                    "https://linux.do/session/current.json" -> 404 to ""
                    "https://linux.do/" -> {
                        homeReached.complete(Unit)
                        200 to "<html>inconclusive</html>"
                    }
                    else -> 200 to "{}"
                }
            }
            LinuxDoRepository.scheduleAuthVerificationIfNeeded(passive = false)
            kotlinx.coroutines.withTimeout(10_000L) { homeReached.await() }
            assertEquals(3, timestamps.size)
            val firstGap = timestamps[0] - triggerAtMs
            val secondGap = timestamps[1] - timestamps[0]
            val thirdGap = timestamps[2] - timestamps[1]
            assertTrue(firstGap >= 1_000L, "VPN auth-denial first probe should wait ~1.2s, got ${firstGap}ms")
            assertTrue(secondGap >= 1_400L, "VPN confirm probe should wait ~1.6s, got ${secondGap}ms")
            assertTrue(thirdGap >= 1_600L, "VPN homepage confirmation should wait ~1.8s, got ${thirdGap}ms")
        } finally {
            do_.linux.lindo.core.network.EchRoutingPolicy.publishSnapshot(prevEchSnap)
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.requireBrowserTransportOnly = prevBrowserOnly
            UserApiKeyAuthManager.logout()
            CookieSentinel.clearAll()
        }
    }
}
