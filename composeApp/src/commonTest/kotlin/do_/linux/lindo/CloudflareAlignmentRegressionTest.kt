package do_.linux.lindo

import do_.linux.lindo.core.network.AndroidVerificationEnginePolicy
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.ClientHints
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.DiscourseSessionPage
import do_.linux.lindo.core.network.SmartDohDns
import do_.linux.lindo.core.network.readDiscourseSessionPage
import do_.linux.lindo.core.network.sanitizeAndroidWebViewUserAgent
import do_.linux.lindo.core.site.LinuxDoEmojiCatalog
import java.net.InetAddress
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CloudflareAlignmentRegressionTest {

    @BeforeTest
    fun reset() {
        CookieSentinel.clearAll()
        CfClearanceAuthority.reset()
        SmartDohDns.vpnOrProxyDetector = null
        SmartDohDns.clearCache()
        LinuxDoEmojiCatalog.resetEnabledReactionsForTesting()
    }

    @AfterTest
    fun cleanup() {
        reset()
    }

    @Test
    fun cfAuthorityProtectsStickyIncumbentAndPromotesFreshClearanceAfterChallenge() {
        val nowMs = System.currentTimeMillis()
        CfClearanceAuthority.confirmHealthy("live_cf_v1", nowMs = nowMs)

        // Even when CookieManager returns a stray host-only cookie after the live incumbent, sticky incumbent wins
        CookieSentinel.syncFromAuthoritativeBrowserCookieString(
            "_t=tok1; cf_clearance=live_cf_v1; cf_clearance=stray_old_cf"
        )
        assertEquals(
            "live_cf_v1",
            CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["cf_clearance"]?.value
        )

        // Hitting a challenge immediately invalidates live_cf_v1 so it cannot win again
        CfClearanceAuthority.noteChallenged("live_cf_v1")
        assertNull(CfClearanceAuthority.incumbent)
        assertEquals("live_cf_v1", CfClearanceAuthority.challenged)

        // After user completes verification, even if live_cf_v1 lingers alongside fresh_cf_v2, fresh_cf_v2 wins!
        CookieSentinel.syncFromAuthoritativeBrowserCookieString(
            "_t=tok1; cf_clearance=live_cf_v1; cf_clearance=fresh_cf_v2",
            verified = true
        )
        assertEquals(
            "fresh_cf_v2",
            CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["cf_clearance"]?.value
        )
        assertNull(CfClearanceAuthority.challenged)
        assertEquals("fresh_cf_v2", CfClearanceAuthority.incumbent)

        // v2 Pure Incumbent Stickiness: verified rotation clears `challenged`
        // and NEVER permanently blacklists prior values, while active `noteChallenged("fresh_cf_v2")` still opens rotation!
        assertFalse(CfClearanceAuthority.isChallenged("live_cf_v1"))
        CfClearanceAuthority.noteChallenged("fresh_cf_v2")
        assertTrue(CfClearanceAuthority.isChallenged("fresh_cf_v2"))
        assertNull(CfClearanceAuthority.selectWinner(listOf("fresh_cf_v2")))

        // HTTP 429 with challenge prefix/body must classify as RateLimited, NEVER Verification
        val rateLimitErr = kotlin.test.assertFailsWith<do_.linux.lindo.core.network.ApiReadException> {
            do_.linux.lindo.core.network.readApiObject(
                429 to "${do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX}<html><title>Just a moment...</title></html>"
            )
        }
        assertEquals(do_.linux.lindo.core.network.ApiFailureKind.RateLimited, rateLimitErr.kind)
    }

    @Test
    fun clientHintsMatchChromiumGreaseAlgorithmAndOmitSafari() {
        val chromeAndroidUa =
            "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36"
        val ch = ClientHints.fromUserAgent(chromeAndroidUa)
        assertEquals("?1", ch["sec-ch-ua-mobile"])
        assertEquals("\"Android\"", ch["sec-ch-ua-platform"])
        val secChUa = ch["sec-ch-ua"].orEmpty()
        assertTrue(secChUa.contains("\"Chromium\";v=\"131\""))
        assertTrue(secChUa.contains("\"Google Chrome\";v=\"131\""))
        assertTrue(secChUa.contains("Brand\""))

        val webViewUa =
            "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36"
        val wvCh = ClientHints.fromUserAgent(webViewUa)
        assertTrue(wvCh["sec-ch-ua"].orEmpty().contains("\"Android WebView\";v=\"131\""))

        val safariMacUa =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15"
        assertTrue(ClientHints.fromUserAgent(safariMacUa).isEmpty())
    }

    @Test
    fun smartDohDetectsPoisonedIpsAndParsesCleanJsonAnswersWhileRespectingVpn() {
        assertTrue(SmartDohDns.isPoisonedDirectIp(InetAddress.getByName("127.0.0.1")))
        assertTrue(SmartDohDns.isPoisonedDirectIp(InetAddress.getByName("0.0.0.0")))
        assertTrue(SmartDohDns.isPoisonedDirectIp(InetAddress.getByName("198.18.0.12")))
        assertFalse(SmartDohDns.isPoisonedDirectIp(InetAddress.getByName("104.21.32.10")))

        SmartDohDns.vpnOrProxyDetector = { true }
        assertTrue(SmartDohDns.isProxyOrVpnActive())
        SmartDohDns.vpnOrProxyDetector = { false }

        val sampleDoh = """
            {
              "Status": 0,
              "Answer": [
                { "name": "cdn.ldstatic.com.", "type": 5, "TTL": 300, "data": "cdn.ldstatic.com.cdn.cloudflare.net." },
                { "name": "cdn.ldstatic.com.", "type": 1, "TTL": 180, "data": "104.21.32.10" },
                { "name": "cdn.ldstatic.com.", "type": 1, "TTL": 180, "data": "127.0.0.1" }
              ]
            }
        """.trimIndent()
        val (addrs, ttlMs) = SmartDohDns.parseDohJsonAnswers("cdn.ldstatic.com", sampleDoh)
        assertEquals(1, addrs.size)
        assertEquals("104.21.32.10", addrs.single().hostAddress)
        assertEquals(180_000L, ttlMs)
    }

    @Test
    fun androidWebViewUserAgentSanitizerStripsWvAndVersion4WhilePreservingBrandOverride() {
        val standardWebViewUa =
            "Mozilla/5.0 (Linux; Android 15; PKX110 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/158.0.8127.92 Mobile Safari/537.36"
        val cleaned = sanitizeAndroidWebViewUserAgent(standardWebViewUa)
        assertEquals(
            "Mozilla/5.0 (Linux; Android 15; PKX110 Build/AP3A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.92 Mobile Safari/537.36",
            cleaned
        )
        assertFalse(cleaned.contains("; wv"))
        assertFalse(cleaned.contains("Version/4.0"))
        // Idempotent on already-sanitized UA
        assertEquals(cleaned, sanitizeAndroidWebViewUserAgent(cleaned))

        val reducedAndroidUa =
            "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36"
        assertEquals(
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            sanitizeAndroidWebViewUserAgent(reducedAndroidUa)
        )

        val midParenWvUa =
            "Mozilla/5.0 (Linux; Android 14; wv; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36"
        assertFalse(sanitizeAndroidWebViewUserAgent(midParenWvUa).contains("wv"))

        // Device token containing "wv" outside semicolon delimiter must not be mangled
        val deviceWithWvUa =
            "Mozilla/5.0 (Linux; Android 14; Moto-wv Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36"
        assertEquals(
            "Mozilla/5.0 (Linux; Android 14; Moto-wv Build/AP3A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            sanitizeAndroidWebViewUserAgent(deviceWithWvUa)
        )

        // Non-Android UAs must remain untouched
        val safariMacUa =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15"
        assertEquals(safariMacUa, sanitizeAndroidWebViewUserAgent(safariMacUa))

        // ClientHints brandOverride keeps Android WebView brand even after "; wv" is removed from UA
        val overriddenHints = ClientHints.fromUserAgent(cleaned, productBrandOverride = "Android WebView")
        assertTrue(overriddenHints["sec-ch-ua"].orEmpty().contains("\"Android WebView\";v=\"158\""))
        assertTrue(overriddenHints["sec-ch-ua"].orEmpty().contains("\"Chromium\";v=\"158\""))
    }

    @Test
    fun postChallengeClearanceSettleTrackerWaitsForFreshStableTicketWithinBudget() {
        val tracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(
            initialClearance = "stale_cf_0",
            startedAtMs = 1_000L,
            settleWindowMs = 1_250L,
            maxBudgetMs = 2_500L
        )
        // Still seeing stale pre-verify clearance does NOT settle yet
        assertFalse(tracker.evaluate("stale_cf_0", nowMs = 1_250L))
        assertFalse(tracker.evaluate("stale_cf_0", nowMs = 1_500L))
        // Fresh clearance arrives at t=1750, rotates again at t=2000 -> resets settle timer
        assertFalse(tracker.evaluate("fresh_cf_1", nowMs = 1_750L))
        assertFalse(tracker.evaluate("fresh_cf_2", nowMs = 2_000L))
        assertFalse(tracker.evaluate("fresh_cf_2", nowMs = 3_000L))
        // Once fresh_cf_2 stays unchanged for >= 1250ms, settle succeeds
        assertTrue(tracker.evaluate("fresh_cf_2", nowMs = 3_250L))

        // Hard budget caps wait even when clearance keeps changing or never changes
        val cappedTracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(
            initialClearance = "stale_cf_0",
            startedAtMs = 10_000L,
            settleWindowMs = 1_250L,
            maxBudgetMs = 2_500L
        )
        assertFalse(cappedTracker.evaluate("stale_cf_0", nowMs = 12_250L))
        assertTrue(cappedTracker.evaluate("stale_cf_0", nowMs = 12_500L))

        // Undeletable stale CHIPS cookie lingering AFTER fresh cookie in getCookie() still settles on fresh value
        val chipsTracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(
            initialClearances = setOf("stale_chips_cf"),
            startedAtMs = 20_000L,
            settleWindowMs = 1_250L,
            maxBudgetMs = 2_500L
        )
        assertFalse(chipsTracker.evaluateAll(listOf("fresh_cf_9", "stale_chips_cf"), nowMs = 20_000L))
        assertTrue(chipsTracker.evaluateAll(listOf("fresh_cf_9", "stale_chips_cf"), nowMs = 21_250L))
    }

    @Test
    fun preloadedHtmlSyncsEnabledReactionsWhitelistAndExcludesPostOnlyEmojis() {
        assertFalse(LinuxDoEmojiCatalog.activeReactions.any { it.shortcode == "lark_016" })
        val html = """
            <!doctype html>
            <html><body>
            <script id="data-preloaded" type="application/json">
              {
                "siteSettings": "{\"discourse_reactions_reaction_for_like\":\"heart\",\"discourse_reactions_enabled_reactions\":\"+1|laughing|tieba_087|bili_057|+1\"}",
                "currentUser": "{\"id\":42,\"username\":\"jedilus\"}"
              }
            </script>
            </body></html>
        """.trimIndent()
        val parsed = readDiscourseSessionPage(200, html)
        assertTrue(parsed is DiscourseSessionPage.Authenticated)
        assertEquals(
            listOf("heart", "+1", "laughing", "tieba_087", "bili_057"),
            LinuxDoEmojiCatalog.activeReactions.map { it.shortcode }
        )
        assertEquals("👍", LinuxDoEmojiCatalog.activeReactions.first { it.shortcode == "+1" }.unicode)
        assertFalse(LinuxDoEmojiCatalog.activeReactions.any { it.shortcode == "lark_016" })
    }

    @Test
    fun smartDohPreservesReachableSoftRouterFakeIpAndHealsUnreachableStaleFakeIp() {
        SmartDohDns.clearCache()
        val prevProxyForHost = SmartDohDns.proxyForHost
        SmartDohDns.vpnOrProxyDetector = { false }
        SmartDohDns.proxyForHost = { false }
        val observed = mutableListOf<Pair<String, String>>()
        val fakeAddr = InetAddress.getByName("198.18.9.172")
        val cleanAddr = InetAddress.getByName("104.21.32.10")
        SmartDohDns.onFakeIpObserved = { host, ip -> observed += (host to ip) }
        try {
            assertTrue(SmartDohDns.isFakeIpV4(fakeAddr))
            // Public DoH validation still treats 198.18.0.0/15 as non-routable direct IP
            assertTrue(SmartDohDns.isPoisonedDirectIp(fakeAddr))

            // 1. Live reachable soft-router Fake-IP on forum/CDN host -> preserved & notifies EchGatewayManager
            SmartDohDns.fakeIpReachabilityProber = { true }
            SmartDohDns.systemLookupOverride = { listOf(fakeAddr) }
            val resolvedCdn = SmartDohDns.lookup("cdn.ldstatic.com")
            assertEquals(listOf(fakeAddr), resolvedCdn)
            assertEquals(listOf("cdn.ldstatic.com" to "198.18.9.172"), observed)

            // 2. Live reachable Fake-IP on third-party host -> preserved for that host, MUST NOT notify forum ECH
            val resolvedThirdParty = SmartDohDns.lookup("i.imgur.com")
            assertEquals(listOf(fakeAddr), resolvedThirdParty)
            assertEquals(1, observed.size, "Third-party Fake-IP must not tear down EchDirect for linux.do")

            // 3. Stale unreachable Clash Fake-IP cache -> filtered out instead of latching offline
            SmartDohDns.fakeIpReachabilityProber = { false }
            SmartDohDns.systemLookupOverride = { listOf(fakeAddr, cleanAddr) }
            val healed = SmartDohDns.lookup("cdn.ldstatic.com")
            assertEquals(listOf(cleanAddr), healed)
            assertEquals(1, observed.size, "Unreachable stale Fake-IP must not trigger Fake-IP observation")

            // 4. Configured system HTTP proxy for host bypasses DoH/Fake-IP filtering cleanly and restores host-proxy delegation
            SmartDohDns.clearCache()
            SmartDohDns.proxyForHost = { host -> host == "cdn.ldstatic.com" }
            SmartDohDns.systemLookupOverride = { listOf(fakeAddr) }
            val proxied = SmartDohDns.lookup("cdn.ldstatic.com")
            assertEquals(listOf(fakeAddr), proxied)
            assertEquals(1, observed.size, "Configured HTTP proxy path must delegate directly without firing Fake-IP heuristic")
        } finally {
            SmartDohDns.fakeIpReachabilityProber = null
            SmartDohDns.systemLookupOverride = null
            SmartDohDns.onFakeIpObserved = null
            SmartDohDns.vpnOrProxyDetector = null
            SmartDohDns.proxyForHost = prevProxyForHost
            SmartDohDns.clearCache()
        }
    }

    @Test
    fun defaultMessageBusClientStartsUnsupportedToAvoidColdStart404OnLinuxDo() {
        val freshProd = do_.linux.lindo.core.network.DiscourseMessageBusClient(
            pollTransport = { _, _ -> 200 to "[]" },
            initialEndpointUnsupported = true
        )
        assertTrue(freshProd.endpointUnsupported)
        assertTrue(freshProd.topicFallbackNeeded)
        val unsub = freshProd.subscribe("/latest") { _, _ -> }
        assertFalse(freshProd.isRunning, "Unsupported endpoint must not launch doomed cold-start 404 poll loop")
        unsub()
        freshProd.resetForTest()
        assertFalse(freshProd.endpointUnsupported)
    }
}
