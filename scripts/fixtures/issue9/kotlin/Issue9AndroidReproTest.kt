package do_.linux.lindo

import do_.linux.lindo.core.network.AndroidVerificationEnginePolicy
import do_.linux.lindo.core.network.EchRoutingMode
import do_.linux.lindo.core.network.EchRoutingPolicy
import do_.linux.lindo.core.network.SmartDohDns
import do_.linux.lindo.core.network.decideEchGatewayRoute
import java.net.InetAddress
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class Issue9AndroidReproTest {
    @Test
    fun stableRoutingSignalsCoverBothUserModes() {
        val flags = listOf(false, true)
        for (vpn in flags) {
            for (systemProxy in flags) {
                for (routerFakeIp in flags) {
                    for (mode in listOf(EchRoutingMode.SMART_AUTO, EchRoutingMode.SYSTEM_DEFAULT)) {
                        val route = decideEchGatewayRoute(
                            mode = mode, vpnNow = vpn, hasSysProxy = systemProxy,
                            upstreamFakeIpDetected = routerFakeIp
                        )
                        val direct = mode == EchRoutingMode.SMART_AUTO && !vpn && !systemProxy && !routerFakeIp
                        val scenario = "$mode vpn=$vpn systemProxy=$systemProxy routerFakeIp=$routerFakeIp"
                        assertEquals(direct, route.shouldRun, scenario)
                        assertFalse(route.bypassVpn, scenario)
                    }
                }
            }
        }
    }

    @Test
    fun systemModeReturnsRouterAnswerWithoutTestingItsTcpPort() {
        val host = "cdn.ldstatic.com"
        val routerAnswer = listOf(InetAddress.getByAddress(byteArrayOf(198.toByte(), 18, 0, 43)))
        var systemLookups = 0
        var tcpProbes = 0
        val previousMode = EchRoutingPolicy.mode
        val previousLookup = SmartDohDns.systemLookupOverride
        val previousProber = SmartDohDns.fakeIpReachabilityProber
        val previousDetector = SmartDohDns.vpnOrProxyDetector
        try {
            EchRoutingPolicy.selectMode(EchRoutingMode.SYSTEM_DEFAULT)
            assertEquals(EchRoutingMode.SYSTEM_DEFAULT, EchRoutingPolicy.mode)
            SmartDohDns.clearCache()
            SmartDohDns.vpnOrProxyDetector = { false }
            assertFalse(SmartDohDns.isProxyOrVpnActive(), "Fixture requires a JVM without proxy properties")
            SmartDohDns.systemLookupOverride = { name ->
                assertEquals(host, name)
                systemLookups++
                routerAnswer
            }
            SmartDohDns.fakeIpReachabilityProber = {
                tcpProbes++
                true
            }

            assertEquals(routerAnswer, SmartDohDns.lookup(host))
            assertEquals(1, systemLookups)
            assertEquals(0, tcpProbes, "System mode must leave the router's DNS answer untouched")
        } finally {
            SmartDohDns.vpnOrProxyDetector = previousDetector
            SmartDohDns.fakeIpReachabilityProber = previousProber
            SmartDohDns.systemLookupOverride = previousLookup
            SmartDohDns.clearCache()
            EchRoutingPolicy.selectMode(previousMode)
        }
    }

    @Test
    fun anApiChallengeAlonePreservesTheSingleCookieBeforeOpeningThePage() {
        val report = AndroidVerificationEnginePolicy.inspectClearanceCookieHygiene(
            rawCookieHeader = "cf_clearance=fixture",
            rawCookieInfos = emptyList(),
            isChallenged = { it == "fixture" }
        )
        assertFalse(report.hasDuplicates)
        assertFalse(report.shouldPurgeStale, "Only the API request observed a challenge")
    }

    @Test
    fun origin404WithoutChallengeNeedsItsOwnTerminalOutcome() {
        val decision = AndroidVerificationEnginePolicy.evaluateChallengeRouteOriginResponse(
            url = "https://linux.do/challenge",
            statusCode = 404,
            challenged = false,
            challengeObserved = false,
            hasHealthyClearance = false
        )
        // A name assertion lets the same fixture compile against the pre-fix enum.
        assertEquals("ORIGIN_REACHED_WITHOUT_CHALLENGE", decision.name,
            "End this round and return to the reader without reporting a successful verification")
    }
}
