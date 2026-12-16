package do_.linux.lindo

import do_.linux.lindo.core.network.ActiveCallDeadlineContext
import do_.linux.lindo.core.network.AndroidBridgeTimeoutBudget
import do_.linux.lindo.core.network.AndroidWebViewBridgeContract
import do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX
import do_.linux.lindo.core.network.CallDeadline
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.network.VerifyTicketOutcome
import io.ktor.http.Headers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AndroidBridgeConvergenceRegressionTest {

    @Test
    fun bridgeResetDeadlineIsConvertedOnceAndPreservesExplicitRetryAfter() {
        val now = 1_900_000_000_000L
        fun header(reset: String, retry: String = "", status: Int = 429) =
            AndroidWebViewBridgeContract.effectiveRetryAfter(status, retry, reset, now)
        assertEquals("17", header("1900000017"))
        assertEquals("17", header("17"))
        assertEquals("21", header("17", "21"))
        assertEquals("17", header("17", "invalid"))
        assertEquals("", header("1899999999"))
        assertEquals("", header("17", status = 403))
        assertEquals("604800", header("9999999999"))
    }

    @Test
    fun zeroRetryDoesNotMaskTheResetWindowOrTriggerNoWaitChallengeRecovery() {
        val now = 1_900_000_000_000L
        val html = CF_MITIGATED_CHALLENGE_PREFIX + "<html>Just a moment...</html>"
        val body = """{"extras":{"wait_seconds":12}}"""
        for (retry in listOf("0", "Wed, 21 Oct 2015 07:28:00 GMT", "2015-10-21T07:28:00Z")) {
            assertEquals(8_000L, NetworkPolicyEngine.serverRetryAfterMillis(retry, "8", body, now))
            assertEquals("8", AndroidWebViewBridgeContract.effectiveRetryAfter(429, retry, "1900000008", now))
            assertFalse(NetworkPolicyEngine.isNoRetryAfterChallenge429(429, html, retry, "8", now))
            assertEquals(12_000L, NetworkPolicyEngine.serverRetryAfterMillis(retry, "0", body, now))
            assertEquals(null, NetworkPolicyEngine.serverRetryAfterMillis(retry, nowMs = now))
        }
        assertTrue(NetworkPolicyEngine.isNoRetryAfterChallenge429(429, html, "0", null, now))
        assertEquals(2_000L, NetworkPolicyEngine.serverRetryAfterMillis("2", "8", body, now))
    }

    @Test
    fun backgroundQueueHonoursResetWhenRetryAfterIsZero() {
        val retry = AndroidWebViewBridgeContract.effectiveRetryAfter(429, "0", "8")
        val before = System.currentTimeMillis()
        LinuxDoRepository.recordBackgroundReadRateLimit(retry, null)
        assertTrue(LinuxDoRepository.isBackgroundReadWaiting(before + 7_999))
        assertFalse(LinuxDoRepository.isBackgroundReadWaiting(System.currentTimeMillis() + 8_000))
    }

    @Test
    fun fallbackHttpUsesResetForReadsAndChallengesWithoutBlockingOtherActions() {
        for (reset in listOf("X-RateLimit-Reset", "RateLimit-Reset", "X-Rate-Limit-Reset")) {
            for (challenge in listOf(false, true)) {
                LinuxDoRepository.clearTransientRateLimit()
                val headers = Headers.build {
                    append("Retry-After", "0")
                    append(reset, "8")
                    if (challenge) append("cf-mitigated", "challenge")
                }
                val body = if (challenge) "<html>Just a moment...</html>" else """{"extras":{"wait_seconds":12}}"""
                if (!challenge) {
                    LinuxDoRepository.recordHttpRateLimit(headers, body, isRead = false, isBackground = false)
                    LinuxDoRepository.recordHttpRateLimit(headers, body, isRead = true, isBackground = true)
                    assertTrue(LinuxDoRepository.isBackgroundReadWaiting(System.currentTimeMillis()))
                    assertFalse(LinuxDoRepository.hasActiveServerRateLimitWait())
                }
                val before = System.currentTimeMillis()
                LinuxDoRepository.recordHttpRateLimit(headers, body, isRead = true, isBackground = false)
                assertTrue(LinuxDoRepository.hasActiveServerRateLimitWait(before + 7_999))
                assertFalse(LinuxDoRepository.hasActiveServerRateLimitWait(System.currentTimeMillis() + 8_000))
            }
        }
    }

    @BeforeTest
    fun setUp() {
        CookieSentinel.clearAll()
        CfClearanceAuthority.reset()
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        UserApiKeyAuthManager.logout()
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.onRequestClearancePrewarm = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
    }

    @AfterTest
    fun tearDown() = setUp()

    @Test
    fun bridgeTimeoutMatrixGuaranteesKotlinTimeoutStrictlyExceedsJsHardCapAcrossAllLanes() {
        for (isRead in listOf(true, false)) {
            for (isBg in listOf(true, false)) {
                val budget = AndroidWebViewBridgeContract.computeTimeouts(isRead = isRead, isBackground = isBg)
                assertTrue(
                    budget.kotlinTimeoutMs >= budget.jsHardCapMs + AndroidBridgeTimeoutBudget.MIN_KOTLIN_GUARD_MARGIN_MS,
                    "Expected >=5s guard margin for isRead=$isRead isBg=$isBg, got $budget"
                )
                val singleStageSum = budget.headerTimeoutMs + budget.bodyTimeoutMs
                assertTrue(
                    budget.jsHardCapMs >= singleStageSum,
                    "jsHardCapMs (${budget.jsHardCapMs}) must cover single fetch stage ($singleStageSum)"
                )
            }
        }
        // Regression for 11-23T20:17:26 background PUT /notifications/mark-read.json 14s false kotlin_timeout
        val bgWrite = AndroidWebViewBridgeContract.computeTimeouts(isRead = false, isBackground = true)
        assertTrue(bgWrite.kotlinTimeoutMs >= 20_000L)

        // Inverted budget must fail fast at construction time
        assertFailsWith<IllegalArgumentException> {
            AndroidBridgeTimeoutBudget(
                csrfHeaderTimeoutMs = 4_000L,
                csrfBodyTimeoutMs = 4_000L,
                csrfMaxAttempts = 2,
                headerTimeoutMs = 7_500L,
                bodyTimeoutMs = 5_000L,
                jsHardCapMs = 16_000L,
                kotlinTimeoutMs = 14_000L
            )
        }
    }

    @Test
    fun validLinuxDoDocumentGuardRejectsChromeErrorAndBlankPages() {
        assertTrue(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("https://linux.do"))
        assertTrue(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("https://linux.do/about"))
        assertTrue(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("https://LINUX.DO/challenge"))

        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl(null))
        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl(""))
        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("about:blank"))
        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("chrome-error://chromewebdata/"))
        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("http://linux.do/about"))
        assertFalse(AndroidWebViewBridgeContract.isValidLinuxDoDocumentUrl("https://evil-linux.do/about"))
    }

    @Test
    fun evaluateVerifyOutcomePreventsWashingFalsifiedClearanceOnUnchallengedOrigin404() {
        // 1. Genuine rotation promotes fresh ticket
        assertEquals(
            VerifyTicketOutcome.ROTATED,
            CfClearanceAuthority.evaluateVerifyOutcome(
                freshClearance = "cf_rotated_new",
                previousClearance = "cf_old_rejected",
                previousWasChallenged = true
            )
        )
        // 2. Unchanged ticket during proactive prewarm (not challenged) stays valid
        assertEquals(
            VerifyTicketOutcome.EXISTING_VALID,
            CfClearanceAuthority.evaluateVerifyOutcome(
                freshClearance = "cf_healthy",
                previousClearance = "cf_healthy",
                previousWasChallenged = false
            )
        )
        // 3. Regression for 11-22T22:51:21: unchanged ticket that WAS just rejected by 403 MUST NOT be washed clean
        assertEquals(
            VerifyTicketOutcome.STALE_UNCHALLENGED_404,
            CfClearanceAuthority.evaluateVerifyOutcome(
                freshClearance = "cf_rejected_by_403",
                previousClearance = "cf_rejected_by_403",
                previousWasChallenged = true
            )
        )
        // 4. Absent clearance
        assertEquals(
            VerifyTicketOutcome.ABSENT,
            CfClearanceAuthority.evaluateVerifyOutcome(
                freshClearance = null,
                previousClearance = "cf_rejected_by_403",
                previousWasChallenged = true
            )
        )
    }

    @Test
    fun consecutiveBackgroundWriteChallengesBreakDeadlockEvenWhenGetsSucceed() = runTest {
        // Regression for 11-23 12:32~20:17 8-hour zombie loop:
        // GET /latest.json returns 200 OK while background PUT /notifications/mark-read.json repeatedly gets 403 challenge.
        val staleIpTicket = "cf_bound_to_yesterday_vpn_ip"
        CookieSentinel.syncFromAuthoritativeBrowserCookieString(
            "_t=valid_session_t; cf_clearance=$staleIpTicket",
            verified = true
        )
        UserApiKeyAuthManager.recordWebSessionLogin(
            username = "tester",
            displayName = "Tester",
            avatarUrl = "",
            trustLevel = 2,
            userId = 7
        )
        UserApiKeyAuthManager.requireBrowserTransportOnly = true

        val prewarmReasons = mutableListOf<String>()
        UserApiKeyAuthManager.onRequestClearancePrewarm = { prewarmReasons += it }
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, _, _ ->
            if (method.equals("GET", ignoreCase = true)) {
                200 to """{"topic_list":{"topics":[]}}"""
            } else {
                403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html><title>Just a moment...</title></html>"
            }
        }

        // 1st background write 403: conservative (no immediate poison or prewarm)
        LinuxDoRepository.markSingleNotificationRead(101)
        assertTrue(prewarmReasons.isEmpty(), "1st transient background hit should not immediately prewarm")
        assertFalse(CfClearanceAuthority.isChallenged(staleIpTicket))

        // Interleaved successful GET 200 MUST NOT wipe out consecutiveWriteHits!
        LinuxDoRepository.fetchTopics(path = "/latest.json?no_definitions=true", background = false)
        assertTrue(prewarmReasons.isEmpty())

        // 2nd background write 403: falsifies stale IP ticket and triggers zero-UI prewarm without arming global pause!
        LinuxDoRepository.markSingleNotificationRead(102)
        assertFalse(LinuxDoRepository.isChallengeCooldownActive(), "Background challenge must never block foreground clicks")
        assertTrue(CfClearanceAuthority.isChallenged(staleIpTicket), "2nd consecutive write challenge must falsify stale ticket")
        assertEquals(listOf("background_challenge"), prewarmReasons)
    }

    @Test
    fun physicalTransportExtractorDetectsWifiToCellularUnderStableVpnTunnel() {
        val wifiVpn = "wifi,vpn|tun0|198.18.0.2"
        val cellVpn = "cell,vpn|tun0|198.18.0.2"
        // Tunnel signature stays stable against 77ms multipathing flaps
        assertEquals(
            NetworkPolicyEngine.normalizeEffectiveNetworkSignature(wifiVpn),
            NetworkPolicyEngine.normalizeEffectiveNetworkSignature(cellVpn)
        )
        // Physical transport set distinguishes Wi-Fi vs Cellular for 2.0s sustained handoff recycle
        assertEquals("wifi", NetworkPolicyEngine.extractPhysicalTransportSet(wifiVpn))
        assertEquals("cell", NetworkPolicyEngine.extractPhysicalTransportSet(cellVpn))
        assertEquals("cell,wifi", NetworkPolicyEngine.extractPhysicalTransportSet("cell,wifi,vpn|tun0|198.18.0.2"))
        assertEquals("", NetworkPolicyEngine.extractPhysicalTransportSet("vpn|tun0|198.18.0.2"))
    }

    @Test
    fun activeCallDeadlineContextFreezesRequestBudgetDuringVerificationPause() = runTest {
        val deadline = CallDeadline(budgetMs = 28_000L, startedAtMs = 1_000L)
        withContext(ActiveCallDeadlineContext(deadline)) {
            val ctxDeadline = kotlin.coroutines.coroutineContext[ActiveCallDeadlineContext]?.deadline
            requireNotNull(ctxDeadline)
            ctxDeadline.pause(nowMs = 5_000L)
            // Simulate 36s user interactive Turnstile verification (11-21T14:42:30 elapsed=36214ms)
            assertFalse(ctxDeadline.isExpired(nowMs = 41_214L))
            ctxDeadline.resume(nowMs = 41_214L)
        }
        // Only 4s of active network time was consumed; 24s budget remains for replay!
        assertEquals(24_000L, deadline.remainingMs(nowMs = 41_214L))
    }

    @Test
    fun explicitForegroundWriteReachesBridgeDuringSnoozePauseWhileReadsStayPaused() = runTest {
        do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidEnabled = true
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        try {
            var getCalls = 0
            var postCalls = 0
            UserApiKeyAuthManager.webViewHttpExecutor = { _, method, _, _ ->
                if (method.equals("GET", ignoreCase = true)) {
                    getCalls += 1
                    403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>challenge</html>"
                } else {
                    postCalls += 1
                    200 to """{"id":1001,"post_number":2,"username":"tester","cooked":"<p>sent</p>","created_at":"2026-11-25T01:00:00Z"}"""
                }
            }
            // Foreground GET hits challenge -> arms 12s challenge pause
            runCatching { LinuxDoRepository.fetchTopics(path = "/latest.json", background = false) }
            assertEquals(1, getCalls)
            assertTrue(LinuxDoRepository.isChallengeCooldownActive())

            // Subsequent GET stays paused
            runCatching { LinuxDoRepository.fetchTopics(path = "/latest.json", background = false) }
            assertEquals(1, getCalls)

            // Explicit foreground POST (user clicked Publish/Reply during snooze) reaches bridge executor!
            val pub = LinuxDoRepository.createPost(topicId = 42, raw = "test reply during snooze")
            assertTrue(pub is do_.linux.lindo.core.network.PostSubmission.Published)
            assertEquals(1, postCalls)
        } finally {
            do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidEnabled = false
            do_.linux.lindo.core.network.NetworkRecoveryPolicy.androidVerifying = false
        }
    }

    @Test
    fun messageBusPollBridgeScriptSkipsPreflightCsrfFetchWhenUncached() {
        val script = AndroidWebViewBridgeContract.buildHttpBridgeScript(
            do_.linux.lindo.core.network.AndroidHttpBridgeConfig(
                reqId = "mb-1",
                url = "https://linux.do/message-bus/lindo_abc/poll?dlp=t",
                method = "POST",
                headers = mapOf("Discourse-Background" to "true", "X-Silence-Logger" to "true"),
                formBodyEncoded = "%2Flatest=-1",
                preferredReferer = "https://linux.do/",
                csrfOwnerTag = "u1",
                initialCachedCsrf = "",
                csrfInCooldown = false,
                csrfFallbackErrorMsg = "CSRF unavailable",
                timeouts = AndroidWebViewBridgeContract.computeTimeouts(isRead = false, isBackground = true)
            )
        )
        assertTrue(script.contains("const isMessageBusPoll = targetUrl.indexOf('/message-bus/') !== -1 && targetUrl.indexOf('/poll') !== -1;"))
        assertTrue(script.contains("isMessageBusPoll ? null : (await refreshCsrfToken(isOtpExchange))"))
        assertTrue(script.contains("if (!token && !isMessageBusPoll)"))
    }
}
