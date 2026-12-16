package do_.linux.lindo

import do_.linux.lindo.core.network.FakeIpProbeHistory
import do_.linux.lindo.core.network.SystemDnsClassification
import java.net.InetAddress

import do_.linux.lindo.core.connect.ScreenTrackEngine
import do_.linux.lindo.core.copy.LinDoNetworkCopy
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.ApiFailureKind
import do_.linux.lindo.core.network.ApiReadException
import do_.linux.lindo.core.network.BridgeCallDiagSink
import do_.linux.lindo.core.network.checkedApiBody
import do_.linux.lindo.core.network.tagWebViewChallengeBody
import do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.EchRouteDecision
import do_.linux.lindo.core.network.EchRoutingMode
import do_.linux.lindo.core.network.EchRoutingPolicy
import do_.linux.lindo.core.network.EchRuntimeSnapshot
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.NetworkRecoveryPolicy
import do_.linux.lindo.core.network.PriorityGate
import do_.linux.lindo.core.network.RequestPriority
import do_.linux.lindo.core.network.SilentVerifyPolicy
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.network.decideEchGatewayRoute
import do_.linux.lindo.core.network.isFakeOrTunIpv4Bytes
import do_.linux.lindo.core.network.isFakeOrTunIpv4String
import do_.linux.lindo.core.network.looksLikeCloudflareChallenge
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class EchRoutingAndVerifyFixTest {

    @BeforeTest
    fun reset() {
        EchRoutingPolicy.resetForTest()
        do_.linux.lindo.core.network.DesktopNetworkPolicy.enabled = false
        do_.linux.lindo.core.network.DesktopNetworkPolicy.verifying = false
        NetworkRecoveryPolicy.androidEnabled = false
        NetworkRecoveryPolicy.androidVerifying = false
        CookieSentinel.clearAll()
        CfClearanceAuthority.reset()
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        UserApiKeyAuthManager.logout()
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.onRequestClearancePrewarm = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        LinDoDiagnosticLogger.resetForTest()
    }

    @AfterTest
    fun tearDown() = reset()

    @AfterTest
    fun teardown() = reset()

    @Test
    fun echMitmPolicyTargetsForumAndCdnWhileExcludingTurnstileAndThirdParty() {
        assertTrue(EchRoutingPolicy.shouldMitmHost("linux.do"))
        assertTrue(EchRoutingPolicy.shouldMitmHost("LINUX.DO."))
        assertTrue(EchRoutingPolicy.shouldMitmHost("connect.linux.do"))
        assertTrue(EchRoutingPolicy.shouldMitmHost("cdn.ldstatic.com"))
        assertTrue(EchRoutingPolicy.shouldMitmHost("ldstatic.com"))
        assertTrue(EchRoutingPolicy.shouldMitmHost("idcflare.com"))

        assertFalse(EchRoutingPolicy.shouldMitmHost("challenges.cloudflare.com"))
        assertFalse(EchRoutingPolicy.shouldMitmHost("static.cloudflareinsights.com"))
        assertFalse(EchRoutingPolicy.shouldMitmHost("github.com"))
        assertFalse(EchRoutingPolicy.shouldMitmHost(""))
        assertFalse(EchRoutingPolicy.shouldMitmHost(null))
    }

    @Test
    fun echGatewayLeafVerificationIsStrictAndRequiresActiveGatewayAndMatchingMitmHost() {
        var verifierCalls = 0
        EchRoutingPolicy.leafVerifier = { der, host ->
            verifierCalls += 1
            der.contentEquals(byteArrayOf(1, 2, 3)) && host == "linux.do"
        }

        // Inactive gateway rejects even with matching host and bytes
        assertFalse(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "linux.do"))
        assertEquals(0, verifierCalls)

        EchRoutingPolicy.publishSnapshot(
            EchRuntimeSnapshot(
                supported = true,
                active = true,
                mode = EchRoutingMode.SMART_AUTO,
                listenPort = 18443,
                stickyIp = "104.16.132.229",
                bypassVpnRequested = false,
                bypassVpnBound = false,
                physicalIface = "wlan0",
                vpnActive = false,
                echHandshakeCount = 4L,
                lastEchAccepted = true
            )
        )

        // Never delegates non-MITM or empty certs
        assertFalse(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(), "linux.do"))
        assertFalse(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "challenges.cloudflare.com"))
        assertEquals(0, verifierCalls)

        // Valid normalized host passes through to cryptographic verifier
        assertTrue(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "LINUX.DO."))
        assertEquals(1, verifierCalls)

        val diag = LinDoDiagnosticLogger.buildExportReport()
        assertTrue(diag.contains("Version: ${LinDoDiagnosticLogger.APP_VERSION_DISPLAY}"))
        assertTrue(diag.contains("ECH State    : mode=smart_auto active=true port=18443 stickyIp=104.16.132.229"))
        assertTrue(EchRoutingPolicy.statusSubtitle().contains("104.16.132.229"))
    }

    @Test
    fun echSelectModeUpdatesObservableStateAndNotifiesManagerHook() {
        var captured: EchRoutingMode? = null
        EchRoutingPolicy.onSelectMode = { captured = it }

        EchRoutingPolicy.selectMode(EchRoutingMode.SYSTEM_DEFAULT)
        assertEquals(EchRoutingMode.SYSTEM_DEFAULT, EchRoutingPolicy.mode)
        assertEquals(EchRoutingMode.SYSTEM_DEFAULT, captured)

        assertEquals(EchRoutingMode.SMART_AUTO, EchRoutingMode.fromPref(null))
        assertEquals(EchRoutingMode.SMART_AUTO, EchRoutingMode.fromPref("smart_bypass"))
        assertEquals(EchRoutingMode.SMART_AUTO, EchRoutingMode.fromPref("direct_only"))
        assertEquals(EchRoutingMode.SYSTEM_DEFAULT, EchRoutingMode.fromPref("system_default"))

        assertTrue(EchRoutingMode.SMART_AUTO.labelZh in setOf("智能推荐", "智能模式（推荐）"))
        assertEquals(listOf("smart_auto", "system_default"), EchRoutingMode.entries.map { it.prefValue })
        assertEquals("跟随系统网络", EchRoutingMode.SYSTEM_DEFAULT.labelZh)
    }

    @Test
    fun networkChangeResetsClearanceAuthorityWithoutWashingChallengedTicketAndHealthyClearanceSuppressesNoise() = runTest {
        val incumbent = "cf_incumbent_healthy_123"
        CookieSentinel.syncFromAuthoritativeBrowserCookieString("cf_clearance=$incumbent", verified = true)
        assertTrue(CfClearanceAuthority.hasHealthyIncumbent())

        val prewarmReasons = mutableListOf<String>()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.onRequestClearancePrewarm = { reason ->
            prewarmReasons += reason
        }
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            403 to "<html><title>Just a moment...</title><div id=\"challenge-running\"></div></html>"
        }

        // Single background excerpt challenge MUST NOT fire prewarm when healthy cf_clearance exists
        LinuxDoRepository.fetchTopicExcerpt(999111)
        assertTrue(prewarmReasons.isEmpty(), "Expected no prewarm on 1st hit when cf_clearance exists, got $prewarmReasons")

        // Network/route/profile change MUST call CfClearanceAuthority.reset() rather than washing stale incumbent clean
        CfClearanceAuthority.noteChallenged(incumbent)
        assertTrue(CfClearanceAuthority.isChallenged(incumbent))
        NetworkPolicyEngine.resetOnNetworkChange()
        assertFalse(CfClearanceAuthority.hasHealthyIncumbent(), "Network reset must never resurrect stale incumbent")

        // Browser cookie snapshot carrying _t without cf_clearance also resets CfClearanceAuthority.incumbent
        CfClearanceAuthority.confirmHealthy("ghost_from_previous_profile")
        CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=valid_session_token_abc")
        assertFalse(CfClearanceAuthority.hasHealthyIncumbent(), "Missing cf_clearance in authoritative _t snapshot must clear incumbent")

        // When cf_clearance is genuinely absent, background challenge triggers prewarm immediately
        CookieSentinel.clearAll()
        LinuxDoRepository.fetchTopicExcerpt(999112)
        assertTrue(prewarmReasons.isNotEmpty() && prewarmReasons.all { it == "background_challenge" })
    }

    @Test
    fun echStatusSubtitleReportsLockedVpnAutoYieldAndErrno() {
        EchRoutingPolicy.publishSnapshot(
            EchRuntimeSnapshot(
                supported = true,
                active = false,
                mode = EchRoutingMode.SMART_AUTO,
                physicalIface = "wlan0",
                vpnActive = true
            )
        )
        assertEquals(
            "检测到代理/VPN · 已自动使用代理通道（关闭代理后自动启用直连）",
            EchRoutingPolicy.statusSubtitle()
        )

        EchRoutingPolicy.publishSnapshot(
            EchRuntimeSnapshot(
                supported = true,
                active = false,
                mode = EchRoutingMode.SYSTEM_DEFAULT,
                physicalIface = "wlan0",
                vpnActive = true,
                lastBindErrno = 1
            )
        )
        assertEquals(
            "已关闭 · 使用系统默认网络",
            EchRoutingPolicy.statusSubtitle()
        )
        val diag = EchRoutingPolicy.toDiagnosticLine()
        assertTrue(diag.contains("vpnYield=false"), "Missing vpnYield in $diag")
        assertTrue(diag.contains("bindErrno=1"), "Missing bindErrno in $diag")

        EchRoutingPolicy.publishSnapshot(
            EchRuntimeSnapshot(
                supported = true,
                active = false,
                mode = EchRoutingMode.SMART_AUTO,
                physicalIface = "rmnet_data0",
                hasIpv4Route = false,
                privateDnsActive = true
            )
        )
        assertEquals(
            "当前没有 IPv4 出站路由 · 跟随系统网络",
            EchRoutingPolicy.statusSubtitle()
        )
        val ipv6OnlyDiag = EchRoutingPolicy.toDiagnosticLine()
        assertTrue(ipv6OnlyDiag.contains("ipv4=false"), "Missing ipv4=false in $ipv6OnlyDiag")
        assertTrue(ipv6OnlyDiag.contains("privateDns=true"), "Missing privateDns=true in $ipv6OnlyDiag")
    }



    @Test
    fun escalatedChallenge429MarkerIsRecognizedAsCloudflareChallenge() {
        val prefixed = "${CF_MITIGATED_CHALLENGE_PREFIX}<html><head><title>Just a moment...</title></head></html>"
        assertTrue(looksLikeCloudflareChallenge(prefixed))
    }

    @Test
    fun gatewayErrorWithoutAChallengeHeaderRemainsAServerFailure() = runTest {
        val gatewayError = "<html><head><title>Something went wrong</title></head><body id='cf-error-details'>Bad gateway</body></html>"
        assertFalse(looksLikeCloudflareChallenge(gatewayError))
        val error = assertFailsWith<ApiReadException> {
            checkedApiBody(502 to tagWebViewChallengeBody(502, gatewayError, ""))
        }
        assertEquals(ApiFailureKind.Server, error.kind)
        val explicitChallenge = tagWebViewChallengeBody(502, gatewayError, "challenge")
        assertEquals(ApiFailureKind.Verification, assertFailsWith<ApiReadException> {
            checkedApiBody(502 to explicitChallenge)
        }.kind)

        val ticket = "fixture-healthy-ticket"
        CookieSentinel.syncFromAuthoritativeBrowserCookieString("cf_clearance=$ticket", verified = true)
        var fetchedFloor = false
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if ("/t/3328943/38.json" in url) fetchedFloor = true
            502 to gatewayError
        }
        val detail = LinuxDoRepository.fetchTopicDetail(3328943, targetPostNumber = 38, trackVisit = false)
        assertTrue(fetchedFloor)
        assertEquals(LinDoNetworkCopy.SERVER_UNAVAILABLE_SHORT.text, detail.loadError)
        assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
        assertFalse(CfClearanceAuthority.isChallenged(ticket))
    }

    @Test
    fun smartAutoStrictlyUsesSystemVpnWhenVpnActiveAndEchWhenDirect() {
        for (mode in EchRoutingMode.entries) {
            for (vpn in listOf(false, true)) for (proxy in listOf(false, true)) {
                for (ipv4 in listOf(false, true)) {
                    val expected = mode == EchRoutingMode.SMART_AUTO && !vpn && !proxy && ipv4
                    assertEquals(
                        EchRouteDecision(shouldRun = expected, bypassVpn = false, yielded = false),
                        decideEchGatewayRoute(mode, vpn, proxy, hasIpv4Route = ipv4),
                        "mode=$mode vpn=$vpn proxy=$proxy ipv4=$ipv4"
                    )
                }
            }
        }
    }

    @Test
    fun legacyDirectModesUseSmartRoutingEvenWhenVpnOrProxyIsActive() {
        for (pref in listOf("ech_priority", "direct_only", " ECH_PRIORITY ")) {
            val mode = EchRoutingMode.fromPref(pref)
            assertEquals(EchRoutingMode.SMART_AUTO, mode)
            assertTrue(decideEchGatewayRoute(mode, false, false).shouldRun)
            for (decision in listOf(
                decideEchGatewayRoute(mode, true, false),
                decideEchGatewayRoute(mode, false, true),
                decideEchGatewayRoute(mode, false, false, upstreamFakeIpDetected = true),
                decideEchGatewayRoute(mode, false, false, hasIpv4Route = false)
            )) {
                assertFalse(decision.shouldRun)
                assertFalse(decision.bypassVpn)
            }
        }
    }

    @Test
    fun smartAutoYieldsWhenUpstreamFakeIpDetected() {
        // 1. Fake-IP classification (RFC 2544 198.18.0.0/15 Clash/Mihomo/Sing-box TUN range)
        assertTrue(isFakeOrTunIpv4Bytes(byteArrayOf(198.toByte(), 18, 1, 183.toByte())))
        assertTrue(isFakeOrTunIpv4Bytes(byteArrayOf(198.toByte(), 19, 255.toByte(), 254.toByte())))
        assertFalse(isFakeOrTunIpv4Bytes(byteArrayOf(198.toByte(), 17, 0, 1)))
        assertFalse(isFakeOrTunIpv4Bytes(byteArrayOf(198.toByte(), 20, 0, 1)))
        assertFalse(isFakeOrTunIpv4Bytes(byteArrayOf(104, 18, 10, 118)))
        assertFalse(isFakeOrTunIpv4Bytes(byteArrayOf(10, 0, 2, 15)))
        assertFalse(isFakeOrTunIpv4Bytes(null))
        assertFalse(isFakeOrTunIpv4Bytes(byteArrayOf(198.toByte(), 18, 1)))

        assertTrue(isFakeOrTunIpv4String("198.18.1.183"))
        assertTrue(isFakeOrTunIpv4String("198.19.0.1"))
        assertFalse(isFakeOrTunIpv4String("198.17.1.1"))
        assertFalse(isFakeOrTunIpv4String("104.18.10.118"))
        assertFalse(isFakeOrTunIpv4String("not-an-ip"))

        assertFalse(decideEchGatewayRoute(EchRoutingMode.SMART_AUTO, false, false, upstreamFakeIpDetected = true).shouldRun)
        assertTrue(decideEchGatewayRoute(EchRoutingMode.SMART_AUTO, false, false, upstreamFakeIpDetected = false).shouldRun)

        // Status subtitle & diagnostic line accurately reflect upstream Fake-IP proxy yield
        EchRoutingPolicy.publishSnapshot(
            EchRuntimeSnapshot(
                supported = true,
                active = false,
                mode = EchRoutingMode.SMART_AUTO,
                physicalIface = "wlan0",
                vpnActive = true,
                upstreamFakeIpDetected = true
            )
        )
        assertEquals(
            "检测到代理/VPN · 已自动使用代理通道（关闭代理后自动启用直连）",
            EchRoutingPolicy.statusSubtitle()
        )
        assertTrue(EchRoutingPolicy.toDiagnosticLine().contains("fakeIp=true"))
    }

    @Test
    fun unauthenticatedWelcomeScreenNeverAllowsProactiveColdStartPrewarm() {
        assertFalse(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = false, reason = "cold_start"))
        assertFalse(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = false, reason = "resume"))
        assertFalse(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = false, reason = "route_changed"))
        assertFalse(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = false, reason = "background_challenge"))
        assertFalse(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = true, reason = ""))

        assertTrue(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = true, reason = "cold_start"))
        assertTrue(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = true, reason = "resume"))
        assertTrue(SilentVerifyPolicy.shouldAllowProactivePrewarm(isAuthorized = true, reason = "route_changed"))
    }

    @Test
    fun fiveUnreadFloorsConsolidateWithoutLosingReadingTime() {
        ScreenTrackEngine.resetForTest()
        try {
            val start = 10_000L
            ScreenTrackEngine.onTopicEntered(42, initialVisiblePosts = setOf(1), nowMs = start)
            val batches = (1..5).mapNotNull { floor ->
                ScreenTrackEngine.updateVisiblePosts(setOf(floor))
                ScreenTrackEngine.tick(nowMs = start + floor * 1_000L)
            }.toMutableList()
            assertEquals(1, batches.size)
            ScreenTrackEngine.onTopicExited(42, start + 5_000L)
            batches.add(kotlin.test.assertNotNull(ScreenTrackEngine.popNextSendableBatch(start + 5_000L)))
            assertFalse(ScreenTrackEngine.hasPendingWork())
            assertEquals(5_000, batches.sumOf { it.topicTimeMs })
            assertEquals((1..5).associateWith { 1_000 }, batches.flatMap { it.timingsMs.toList() }.toMap())
        } finally {
            ScreenTrackEngine.resetForTest()
        }
    }

    @Test
    fun challengeEvidenceRequiresTheActualHeaderEvenIfCloudflareProxiedTheRequest() {
        val sink = BridgeCallDiagSink().apply { server = "cloudflare"; cfRay = "ray" }
        assertEquals("challengeSource=client", sink.challengeEvidence())
        sink.challengeHeader = true
        assertEquals("cfMitigated=challenge", sink.challengeEvidence())
    }

    @Test
    fun screenTrackEngineKeeps1sUnreadRushWhilePacingSteadyStateFlushesTo60s() {
        ScreenTrackEngine.resetForTest()
        try {
            val t0 = 10_000L
            ScreenTrackEngine.onTopicEntered(topicId = 77001, initialVisiblePosts = setOf(1, 2), nowMs = t0)
            // First unread floors flush immediately at 1.2s via hasUnreadRush
            val rushBatch = ScreenTrackEngine.tick(nowMs = t0 + 1_200L)
            kotlin.test.assertNotNull(rushBatch, "Unread floors must still flush at ~1s via hasUnreadRush")

            // Continued dwell on ALREADY-read floors must NOT flush at 15s or 45s (aligned to 60s official interval)
            var now = t0 + 1_200L
            for (sec in 1..45) {
                now += 1_000L
                ScreenTrackEngine.onUserScrolled(now)
                kotlin.test.assertNull(
                    ScreenTrackEngine.tick(nowMs = now),
                    "Steady-state dwell on already-seen floors should not flush at ${sec}s (< 60s)"
                )
            }
            // At 60s total accumulated dwell, steady-state batch flushes cleanly
            var flushedAt60s = false
            for (sec in 46..61) {
                now += 1_000L
                ScreenTrackEngine.onUserScrolled(now)
                if (ScreenTrackEngine.tick(nowMs = now) != null) {
                    flushedAt60s = true
                    break
                }
            }
            assertTrue(flushedAt60s, "Steady-state dwell must flush once 60s interval is reached")
        } finally {
            ScreenTrackEngine.resetForTest()
        }
    }

    @Test
    fun cookieSentinelPreservesPreviousRotatedTTokenForOneShotFallbackAndProtectsWebViewUa() {
        val gen = UserApiKeyAuthManager.sessionGeneration
        CookieSentinel.ingestRawCookieString("_t=token_v1_good", domain = "linux.do", hostOnly = true)
        CookieSentinel.ingestRawCookieString("_t=token_v2_half_rotated", domain = "linux.do", hostOnly = true)

        assertEquals(
            "token_v1_good",
            CookieSentinel.consumeFallbackTToken(expectedGeneration = gen, failedCurrentT = "token_v2_half_rotated")
        )
        // Single-shot consumption prevents infinite fallback loops
        kotlin.test.assertNull(
            CookieSentinel.consumeFallbackTToken(expectedGeneration = gen, failedCurrentT = "token_v2_half_rotated")
        )

        // Explicit logout / clearAuthCookiesOnly wipes any fallback token
        CookieSentinel.ingestRawCookieString("_t=token_a", domain = "linux.do", hostOnly = true)
        CookieSentinel.ingestRawCookieString("_t=token_b", domain = "linux.do", hostOnly = true)
        CookieSentinel.clearAuthCookiesOnly()
        kotlin.test.assertNull(
            CookieSentinel.consumeFallbackTToken(expectedGeneration = gen, failedCurrentT = "token_b")
        )

        // Native WebView UA must not be overwritten by pasted desktop cURL UA
        val nativeWebViewUa = "Mozilla/5.0 (Linux; Android 16; SM-S9380 Build/BP2A; wv) AppleWebKit/537.36 Chrome/157.0.8103.50 Mobile Safari/537.36"
        UserApiKeyAuthManager.customUserAgent = nativeWebViewUa
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        val imported = LinuxDoRepository.importCloudflareClearanceInput(
            "curl 'https://linux.do/' -H 'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' -H 'cookie: cf_clearance=test_cf_123'"
        )
        assertTrue(imported)
        assertEquals(nativeWebViewUa, UserApiKeyAuthManager.customUserAgent)
    }

    @Test
    fun challengeLoopNetworkEnvClassifiesDirectVpnSystemProxyAndSideRouter() {
        val prevProvider = NetworkPolicyEngine.liveRuntimeMetaProvider
        try {
            NetworkPolicyEngine.liveRuntimeMetaProvider = { Triple("Default", 1, "wifi|wlan0|192.168.0.2") }
            EchRoutingPolicy.publishSnapshot(EchRuntimeSnapshot(supported = true, vpnActive = false, upstreamFakeIpDetected = false))
            assertEquals(
                do_.linux.lindo.core.network.ChallengeLoopNetworkEnv.DIRECT,
                NetworkPolicyEngine.currentChallengeLoopNetworkEnv()
            )

            EchRoutingPolicy.publishSnapshot(EchRuntimeSnapshot(supported = true, vpnActive = true, upstreamFakeIpDetected = true))
            assertEquals(
                do_.linux.lindo.core.network.ChallengeLoopNetworkEnv.SIDE_ROUTER_FAKE_IP,
                NetworkPolicyEngine.currentChallengeLoopNetworkEnv()
            )

            EchRoutingPolicy.publishSnapshot(EchRuntimeSnapshot(supported = true, vpnActive = true, upstreamFakeIpDetected = false))
            assertEquals(
                do_.linux.lindo.core.network.ChallengeLoopNetworkEnv.SYSTEM_PROXY,
                NetworkPolicyEngine.currentChallengeLoopNetworkEnv()
            )

            NetworkPolicyEngine.liveRuntimeMetaProvider = { Triple("Default", 1, "wifi,vpn|tun0|198.18.0.2") }
            assertEquals(
                do_.linux.lindo.core.network.ChallengeLoopNetworkEnv.LOCAL_VPN,
                NetworkPolicyEngine.currentChallengeLoopNetworkEnv()
            )
        } finally {
            NetworkPolicyEngine.liveRuntimeMetaProvider = prevProvider
            EchRoutingPolicy.resetForTest()
        }
    }

    @Test
    fun challengeLoopDetectorReplaysDiagnosticTimelineAndRespectsPerNetworkDismiss() {
        val detector = do_.linux.lindo.core.network.ChallengeLoopDetector()
        val t0 = 1_765_324_734_000L // 23:58:54
        // Verify #1 passed at 23:58:54
        detector.noteVerifyPassed(t0)
        // 44s later challenge 429 -> only 1 pass so far, not yet a loop
        assertFalse(detector.noteChallenge429(t0 + 44_000L))
        // Verify #2 passed at 00:00:03 (+69s)
        detector.noteVerifyPassed(t0 + 69_000L)
        assertFalse(detector.isLoopDetected(t0 + 70_000L))
        // 00:08:17 (+563s, within 10min of pass #2 and 15min of pass #1) -> loop detected!
        assertTrue(detector.noteChallenge429(t0 + 563_000L))
        assertTrue(detector.shouldShowHint("wifi|wlan0|192.168.0.2", t0 + 564_000L))
        assertEquals(2, detector.recentChallenge429Count(t0 + 564_000L))
        assertEquals(495L, detector.lastPassAgeSecs(t0 + 564_000L))

        // Dismiss suppresses hint on same network for 24h, but re-enables on a different network
        detector.dismissHint("wifi|wlan0|192.168.0.2", t0 + 565_000L)
        assertFalse(detector.shouldShowHint("wifi|wlan0|192.168.0.2", t0 + 566_000L))
        assertTrue(detector.shouldShowHint("cellular|rmnet0|10.0.0.1", t0 + 566_000L))
    }

    @Test
    fun queuedBackgroundWorkDoesNotBlockAvailableForegroundSlots() = runTest {
        val gate = PriorityGate(maxInflight = 3, maxLowInflight = 1)
        val low = gate.acquire(RequestPriority.LOW)
        fun request(priority: RequestPriority) = async(start = CoroutineStart.UNDISPATCHED) {
            gate.acquire(priority)
        }
        val waiting = request(RequestPriority.LOW)
        val read = request(RequestPriority.NORMAL)
        val write = request(RequestPriority.HIGH)
        val extra = request(RequestPriority.NORMAL)
        try {
            assertTrue(read.isCompleted && write.isCompleted, "Both foreground slots must be available")
            assertFalse(waiting.isCompleted)
            assertFalse(extra.isCompleted)
            read.await().release()
            extra.await().release()
            write.await().release()
            assertFalse(waiting.isCompleted, "Background cap must still hold")
        } finally {
            low.release()
        }
        waiting.await().release()
    }

    @Test
    fun backgroundChallengeCooldownBlocksOnlyBackgroundReadsAndClearsOnForeground2xxOrVerifyPass() = runTest {
        NetworkRecoveryPolicy.androidEnabled = true
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
        var networkCalls = 0
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, headers ->
            networkCalls++
            if (headers["Discourse-Background"] == "true") {
                429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html><head><title>Just a moment...</title></head></html>"
            } else {
                200 to """{"topic_list":{"topics":[]},"users":[]}"""
            }
        }
        try {
            // 1. Background challenge-429 triggers background challenge cooldown
            assertFailsWith<ApiReadException> {
                LinuxDoRepository.fetchTopics(background = true)
            }
            assertEquals(1, networkCalls)
            assertTrue(LinuxDoRepository.isBackgroundChallengeCooldownActive())

            // 2. Subsequent background GET, queued concurrent background read, silent timings POST, and MessageBus poll
            //    all short-circuit locally without hitting the network during cooldown
            assertFailsWith<ApiReadException> {
                LinuxDoRepository.fetchTopics(background = true)
            }
            CookieSentinel.ingestRawCookieString("_t=valid_tok", domain = "linux.do", hostOnly = true)
            val timingsCode = LinuxDoRepository.sendTopicTimings(
                do_.linux.lindo.core.connect.ConsolidatedTimingBatch(
                    topicId = 3328943,
                    topicTimeMs = 4_000,
                    timingsMs = mutableMapOf(1 to 4_000)
                )
            )
            assertEquals(do_.linux.lindo.core.connect.ScreenTrackEngine.STATUS_SITE_VERIFICATION_REQUIRED, timingsCode)
            val mb = LinuxDoRepository.pollMessageBus("client1", mapOf("/latest" to 1L))
            assertEquals(403, mb?.first)
            assertEquals(1, networkCalls, "Background reads and silent timings must stay paused during background challenge cooldown")

            // Rejected work (including the timings POST) must not spend the foreground burst budget.
            // The first background call above used one of six slots.
            val now = System.currentTimeMillis()
            repeat(5) { assertEquals(0L, NetworkPolicyEngine.slidingWindowPacer.reserveDelayMs(now)) }
            assertTrue(NetworkPolicyEngine.slidingWindowPacer.reserveDelayMs(now) > 0L)
            NetworkPolicyEngine.slidingWindowPacer.reset()

            // 3. Foreground request is NEVER blocked, and its healthy 2xx clears the cooldown immediately
            val fgTopics = LinuxDoRepository.fetchTopics(background = false)
            assertEquals(emptyList(), fgTopics)
            assertEquals(2, networkCalls)
            assertFalse(LinuxDoRepository.isBackgroundChallengeCooldownActive())

            // 4. Re-arm cooldown and verify clearLocalChallengeRateLimitCooldown (verify pass) clears it too
            LinuxDoRepository.noteBackgroundChallengeCooldown(isWrite = false)
            assertTrue(LinuxDoRepository.isBackgroundChallengeCooldownActive())
            LinuxDoRepository.clearLocalChallengeRateLimitCooldown()
            assertFalse(LinuxDoRepository.isBackgroundChallengeCooldownActive())
        } finally {
            NetworkRecoveryPolicy.androidEnabled = false
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = false
            LinuxDoRepository.clearTransientRateLimit()
        }
    }

    @Test
    fun fetchTopicsRecognizesBothPinnedAndPinnedGloballyFlags() = runTest {
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            200 to """
                {
                  "users": [{"id": 1, "username": "neo", "avatar_template": "/a/{size}.png"}],
                  "topic_list": {
                    "topics": [
                      {"id": 101, "title": "本地置顶", "posts_count": 10, "reply_count": 9, "pinned": true, "pinned_globally": false, "posters": [{"user_id": 1, "description": "Original Poster"}]},
                      {"id": 102, "title": "全局已读置顶", "posts_count": 20, "reply_count": 19, "pinned": false, "pinned_globally": true, "posters": [{"user_id": 1, "description": "Original Poster"}]},
                      {"id": 103, "title": "普通话题", "posts_count": 3, "reply_count": 2, "pinned": false, "pinned_globally": false, "posters": [{"user_id": 1, "description": "Original Poster"}]}
                    ]
                  }
                }
            """.trimIndent()
        }
        val topics = LinuxDoRepository.fetchTopics(background = false)
        assertEquals(3, topics.size)
        assertTrue(topics.first { it.id == 101 }.pinned)
        assertTrue(topics.first { it.id == 102 }.pinned, "pinned_globally=true must be recognized as pinned even after Discourse auto-unpins")
        assertFalse(topics.first { it.id == 103 }.pinned)
    }

    @Test
    fun okHttpTlsBridgeModeRoutesForumAndLdStaticWithoutActivatingWebViewEch() {
        EchRoutingPolicy.resetForTest()
        try {
            EchRoutingPolicy.leafVerifier = { der, host ->
                der.isNotEmpty() && (host == "cdn.ldstatic.com" || host == "cdn3.ldstatic.com" || host == "linux.do")
            }
            EchRoutingPolicy.publishSnapshot(
                EchRuntimeSnapshot(
                    supported = true,
                    active = false,
                    mode = EchRoutingMode.SMART_AUTO,
                    listenPort = 0,
                    okhttpBridgePort = 19443,
                    tlsBridgeOnly = true,
                    vpnActive = true,
                    upstreamFakeIpDetected = true
                )
            )
            assertEquals(19443, EchRoutingPolicy.activeOkHttpGatewayPort())
            assertFalse(EchRoutingPolicy.snapshot.active, "WebView ECH proxy must stay disabled in tlsBridgeOnly mode")
            assertTrue(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "cdn.ldstatic.com"))
            assertTrue(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "cdn3.ldstatic.com"))
            assertTrue(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "linux.do"))
            assertFalse(EchRoutingPolicy.verifyGatewayLeaf(byteArrayOf(1, 2, 3), "challenges.cloudflare.com"))

            val cdnProxy = LinuxDoRepository.echProxySelector.select(java.net.URI("https://cdn.ldstatic.com/a.png"))
            assertEquals(1, cdnProxy.size)
            assertEquals(java.net.Proxy.Type.HTTP, cdnProxy.first().type())
            val addr = cdnProxy.first().address() as java.net.InetSocketAddress
            assertEquals("127.0.0.1", addr.hostString)
            assertEquals(19443, addr.port)

            val cdn3Proxy = LinuxDoRepository.echProxySelector.select(java.net.URI("https://cdn3.ldstatic.com/b.webp"))
            assertEquals(java.net.Proxy.Type.HTTP, cdn3Proxy.first().type())
            assertEquals(19443, (cdn3Proxy.first().address() as java.net.InetSocketAddress).port)

            val turnstileProxy = LinuxDoRepository.echProxySelector.select(java.net.URI("https://challenges.cloudflare.com/cdn-cgi/challenge-platform"))
            assertTrue(
                turnstileProxy.none { (it.address() as? java.net.InetSocketAddress)?.port == 19443 },
                "Turnstile must never route through local MITM bridge"
            )

            val plainHttpProxy = LinuxDoRepository.echProxySelector.select(java.net.URI("http://cdn.ldstatic.com/a.png"))
            assertTrue(
                plainHttpProxy.none { (it.address() as? java.net.InetSocketAddress)?.port == 19443 },
                "Plain HTTP must not route through CONNECT-only TLS bridge"
            )

            val diag = EchRoutingPolicy.toDiagnosticLine()
            assertTrue(diag.contains("active=false"), "diag=$diag")
            assertTrue(diag.contains("tlsBridge=true"), "diag=$diag")
            assertTrue(diag.contains("bridgePort=19443"), "diag=$diag")
        } finally {
            EchRoutingPolicy.resetForTest()
        }
    }

    @Test
    fun screenTrackEngineSkipsAlreadyReadFloorsAndDebouncesConsecutiveUnreadRushes() {
        ScreenTrackEngine.resetForTest()
        try {
            val t0 = 50_000L
            ScreenTrackEngine.onTopicEntered(
                topicId = 99001,
                initialVisiblePosts = setOf(1, 2, 3),
                nowMs = t0,
                initialReadPosts = setOf(4),
                initialLastReadPostNumber = 3
            )
            // Floors 1..3 are <= initialLastReadPostNumber: must NOT fire unread rush
            kotlin.test.assertNull(
                ScreenTrackEngine.tick(nowMs = t0 + 1_200L),
                "Already-read floors must not trigger hasUnreadRush"
            )
            ScreenTrackEngine.updateVisiblePosts(setOf(4), nowMs = t0 + 2_000L)
            kotlin.test.assertNull(
                ScreenTrackEngine.tick(nowMs = t0 + 3_200L),
                "Floor in initialReadPosts must not trigger hasUnreadRush"
            )

            // Async-loaded post 5 marked already read via markAlreadyReadPosts must also suppress rush
            ScreenTrackEngine.markAlreadyReadPosts(topicId = 99001, postNumbers = listOf(5))
            ScreenTrackEngine.updateVisiblePosts(setOf(5), nowMs = t0 + 4_000L)
            kotlin.test.assertNull(
                ScreenTrackEngine.tick(nowMs = t0 + 5_200L),
                "Async-registered read floor must not trigger hasUnreadRush"
            )

            // First genuinely unread floor (6) rushes after 1s
            ScreenTrackEngine.updateVisiblePosts(setOf(6), nowMs = t0 + 6_000L)
            val firstRush = ScreenTrackEngine.tick(nowMs = t0 + 7_200L)
            kotlin.test.assertNotNull(firstRush, "Genuinely unread floor 6 should flush via rush")

            // Scrolling quickly to unread floor 7 only 2s later must wait for MIN_RUSH_FLUSH_GAP_MS (6s)
            ScreenTrackEngine.updateVisiblePosts(setOf(7), nowMs = t0 + 8_000L)
            kotlin.test.assertNull(
                ScreenTrackEngine.tick(nowMs = t0 + 9_200L),
                "Second unread rush within 6s of prior flush must be debounced"
            )
            // Once >= 6s after t0 + 7_200L (i.e. >= t0 + 13_200L), unread floor 7 flushes cleanly
            ScreenTrackEngine.onUserScrolled(t0 + 12_500L)
            ScreenTrackEngine.tick(nowMs = t0 + 12_500L)
            val secondRush = ScreenTrackEngine.tick(nowMs = t0 + 13_500L)
            kotlin.test.assertNotNull(secondRush, "Unread floor 7 should flush once 6s rush debounce elapses")
        } finally {
            ScreenTrackEngine.resetForTest()
        }
    }

    @Test
    fun postForegroundBackgroundGateDelaysBackgroundReadsWithoutBlockingForeground() = runTest {
        NetworkRecoveryPolicy.androidEnabled = true
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
        val prevGateMs = LinuxDoRepository.postForegroundBgGateMs
        LinuxDoRepository.postForegroundBgGateMs = 350L
        LinuxDoRepository.clearTransientRateLimit()
        val callTimes = java.util.concurrent.CopyOnWriteArrayList<Pair<Boolean, Long>>()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, headers ->
            val isBg = headers["Discourse-Background"] == "true"
            callTimes.add(isBg to System.currentTimeMillis())
            200 to """{"topic_list":{"topics":[]},"users":[]}"""
        }
        try {
            // 1. Foreground call completes and arms the post-foreground quiet window
            LinuxDoRepository.fetchTopics(background = false)
            val fgFinishedMs = callTimes.last().second

            // 2. Immediate second foreground call is NOT gated by the background quiet window
            LinuxDoRepository.fetchTopics(background = false)
            val secondFgMs = callTimes.last().second
            assertTrue(
                secondFgMs - fgFinishedMs < 250L,
                "Foreground requests must not wait on BackgroundGate (delta=${secondFgMs - fgFinishedMs}ms)"
            )

            // 3. Background call immediately following foreground waits for the quiet window
            LinuxDoRepository.fetchTopics(background = true)
            val bgExecutedMs = callTimes.last().second
            assertTrue(
                bgExecutedMs - secondFgMs >= 280L,
                "Background read must yield behind recent foreground request (delta=${bgExecutedMs - secondFgMs}ms)"
            )

            // 4. Cancelling a foreground request while suspended in priorityGate.acquire() MUST NOT leak inFlightForegroundApiCount
            assertFalse(LinuxDoRepository.hasInFlightForegroundApi())
            val heldPermits = buildList {
                repeat(3) { add(NetworkPolicyEngine.priorityGate.acquire(RequestPriority.NORMAL)) }
            }
            try {
                val cancelledJob = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                    runCatching { LinuxDoRepository.fetchTopics(background = false) }
                }
                val waitStart = System.currentTimeMillis()
                while (!LinuxDoRepository.hasInFlightForegroundApi() && System.currentTimeMillis() - waitStart < 1_000L) {
                    Thread.sleep(10L)
                }
                assertTrue(LinuxDoRepository.hasInFlightForegroundApi(), "Queued foreground request should register in-flight")
                cancelledJob.cancel()
                cancelledJob.join()
            } finally {
                heldPermits.forEach { it.release() }
            }
            assertFalse(
                LinuxDoRepository.hasInFlightForegroundApi(),
                "Cancelling a foreground request while waiting on priorityGate must decrement inFlightForegroundApiCount"
            )
        } finally {
            LinuxDoRepository.postForegroundBgGateMs = prevGateMs
            NetworkRecoveryPolicy.androidEnabled = false
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = false
            LinuxDoRepository.clearTransientRateLimit()
        }
    }

    @Test
    fun challengeWidgetSplitTunnelAndSystemDefaultSmartEchRecoveryPolicies() {
        val policy = do_.linux.lindo.core.network.AndroidVerificationEnginePolicy
        assertTrue(
            policy.isCriticalChallengeWidgetSubresourceFailure(
                host = "brunhild.challenges.cloudflare.com",
                description = "net::ERR_CONNECTION_CLOSED"
            )
        )
        assertTrue(
            policy.isCriticalChallengeWidgetSubresourceFailure(
                host = "challenges.cloudflare.com.",
                description = "net::ERR_TIMED_OUT"
            )
        )
        assertFalse(
            policy.isCriticalChallengeWidgetSubresourceFailure(
                host = "static.cloudflareinsights.com",
                description = "net::ERR_BLOCKED_BY_CLIENT"
            ),
            "Analytics subresource blocks must not trigger split-tunnel challenge warnings"
        )
        assertFalse(
            policy.isCriticalChallengeWidgetSubresourceFailure(
                host = "brunhild.challenges.cloudflare.com",
                description = "net::ERR_ABORTED"
            ),
            "Navigation cancellation ERR_ABORTED must not trigger split-tunnel challenge warnings"
        )

        assertTrue(
            policy.isChallengeFramePageLoopingConsoleMessage(
                "Unsafe attempt to initiate navigation for frame with URL 'https://linux.do/login' from frame with URL 'https://linux.do/cdn-cgi/challenge-platform/h/g/fr/page/zh-cn/light/page-looping#host-origin=https://linux.do'"
            )
        )
        assertFalse(policy.isChallengeFramePageLoopingConsoleMessage("Uncaught ReferenceError: foo is not defined"))

        val recoverableSnap = EchRuntimeSnapshot(
            supported = true,
            active = false,
            mode = EchRoutingMode.SYSTEM_DEFAULT,
            vpnActive = false,
            upstreamFakeIpDetected = false,
            hasIpv4Route = true
        )
        assertTrue(policy.canOfferSmartAutoRecovery(recoverableSnap))
        assertFalse(policy.canOfferSmartAutoRecovery(recoverableSnap.copy(vpnActive = true)))
        assertFalse(policy.canOfferSmartAutoRecovery(recoverableSnap.copy(upstreamFakeIpDetected = true)))
        assertFalse(policy.canOfferSmartAutoRecovery(recoverableSnap.copy(hasIpv4Route = false)))
        assertFalse(policy.canOfferSmartAutoRecovery(recoverableSnap.copy(lastError = "native library load failed")))
        assertFalse(policy.canOfferSmartAutoRecovery(recoverableSnap.copy(mode = EchRoutingMode.SMART_AUTO)))

        assertTrue(
            policy.describeChallengeWidgetSubresourceBlocked(vpnOrProxyActive = true, canEnableSmartEch = false)
                .contains("challenges.cloudflare.com")
        )
        assertTrue(
            policy.describeDirectFailedWithEchDisabled().contains("智能推荐")
        )
    }
}
class Issue9RoutingPolicyTest {
    @Test
    fun mixedAddressesYieldInEitherOrderAndPrivateAnswersAreUnknown() {
        fun classify(vararg addresses: String) =
            SystemDnsClassification.classify(addresses.map(InetAddress::getByName))

        assertEquals(SystemDnsClassification.FAKE_IP, classify("198.18.0.43", "2606:4700::1"))
        assertEquals(SystemDnsClassification.FAKE_IP, classify("2606:4700::1", "198.19.255.255"))
        assertEquals(SystemDnsClassification.PUBLIC, classify("1.1.1.1", "2606:4700::1"))
        assertEquals(SystemDnsClassification.UNKNOWN, classify("172.19.1.10", "2606:4700::1"))
        assertEquals(SystemDnsClassification.UNKNOWN, classify("192.0.2.10"))
        assertEquals(SystemDnsClassification.UNKNOWN, classify())
    }

    @Test
    fun twoIndependentPublicAnswersClearFakeIpAndUnknownInterruptsTheStreak() {
        val history = FakeIpProbeHistory()
        assertFalse(history.detected)
        history.observe(SystemDnsClassification.FAKE_IP)
        history.observe(SystemDnsClassification.PUBLIC)
        assertTrue(history.detected)
        history.observe(SystemDnsClassification.UNKNOWN)
        history.observe(SystemDnsClassification.PUBLIC)
        assertTrue(history.detected)
        history.observe(SystemDnsClassification.PUBLIC)
        assertFalse(history.detected)
    }

    @Test
    fun ipv6OnlySmartRoutingUsesTheSystemAndStoredModesDoNotReviveLegacyOverrides() {
        assertFalse(decideEchGatewayRoute(EchRoutingMode.SMART_AUTO, false, false, false, hasIpv4Route = false).shouldRun)
        assertEquals(EchRoutingMode.SYSTEM_DEFAULT, EchRoutingMode.fromPref("system_default"))
        assertEquals(EchRoutingMode.SMART_AUTO, EchRoutingMode.fromPref("direct_only"))
        assertEquals(EchRoutingMode.SMART_AUTO, EchRoutingMode.fromPref(null))
    }
}
