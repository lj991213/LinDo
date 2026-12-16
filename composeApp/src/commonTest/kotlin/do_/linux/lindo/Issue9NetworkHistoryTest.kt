package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.*

class Issue9NetworkHistoryTest {
    @Test fun reloadIsSaltedBoundedAndExpiresWithoutSuccessfulRefresh() {
        var raw = ""
        val now = 1_000_000L
        val identity = "fixture-gateway|dns-fixture"
        fun restart() = NetworkHistory(raw, now, 1) { raw = it }
        val history = restart()
        val key = history.key(identity)
        history.record(key, true, now)
        history.success(key, false, now + 1)
        assertFalse(raw.contains("fixture"))
        assertNotEquals(key, NetworkHistory(null, now, 1) {}.key(identity))
        val restored = restart()
        assertEquals(key, restored.key(identity))
        assertTrue(restored.hint(key, now + 2))
        assertFalse(restored.hint(restored.key("other-router"), now + 2))
        assertFalse(restored.hint(restored.key("fixture-gateway|new-dns"), now + 2))
        assertFalse(restored.hint(key, now - 1))
        assertFalse(restored.hint(key, now + 86_400_000L))
        assertEquals(false, restored.lastSuccess(key))
        restored.record(key, false, now + 2)
        assertFalse(restored.hint(key, now + 2))
        repeat(17) { restored.record(restored.key("other-$it"), true, now + 3) }
        val current = NetworkHistory(raw, now + 4, 1) { raw = it }
        assertFalse(current.hint(current.key("other-0"), now + 4))
        assertTrue(current.hint(current.key("other-1"), now + 4))
        current.clear()
        assertFalse(NetworkHistory(raw, now + 4, 1) {}.hint(current.key("other-1"), now + 4))
        assertFalse(NetworkHistory("{broken", now, 1) {}.hint(key, now))
    }

    @Test fun upgradeIgnoresOldAndUnversionedHintsBeforeFirstDnsResult() {
        var raw = ""
        val first = NetworkHistory(null, 100, 1) { raw = it }
        val key = first.key("network")
        first.record(key, true, 100)
        first.success(key, true, 101)
        val legacy = JsonObject(Json.parseToJsonElement(raw).jsonObject - "appBuild").toString()
        for (old in listOf(raw, legacy)) {
            val upgraded = NetworkHistory(old, 102, 2) { raw = it }
            assertFalse(upgraded.hint(key, 102))
            assertNull(upgraded.lastSuccess(key))
            upgraded.record(upgraded.key("network"), true, 103)
            val restarted = NetworkHistory(raw, 104, 2) {}
            assertTrue(restarted.hint(restarted.key("network"), 104))
            assertNull(restarted.lastSuccess(restarted.key("network")))
        }
    }

    @Test fun connectionIdentityMustBeSpecificAndFailClosedWithoutPermissions() {
        fun id(wifi: String? = null, boot: Int? = 2, handle: Long = 10, dns: String = "dnsA") =
            NetworkHistory.identity(wifi, boot, handle, "wlan0", listOf("router"), listOf(dns), false, null)
        assertNotNull(id())
        assertEquals(id(), id())
        assertNull(id(boot = null))
        assertNotEquals(id(), id(boot = 3))
        assertNotEquals(id(), id(handle = 11))
        assertNotEquals(id(), id(dns = "dnsB"))
        assertEquals(id("known-ap"), id("known-ap", null, 11))
        assertNotEquals(id("home"), id("office"))
        assertNotEquals(id("home"), id("home", dns = "dnsB"))
    }

    @Test fun onlyConfirmedLiveFakeNeedsTwoPublicAnswers() {
        val probe = FakeIpProbeHistory(provisional = true)
        probe.observe(SystemDnsClassification.UNKNOWN)
        assertTrue(probe.detected)
        probe.observe(SystemDnsClassification.PUBLIC)
        assertFalse(probe.detected)
        probe.observe(SystemDnsClassification.FAKE_IP)
        probe.observe(SystemDnsClassification.PUBLIC)
        assertTrue(probe.detected)
        probe.observe(SystemDnsClassification.UNKNOWN)
        probe.observe(SystemDnsClassification.PUBLIC)
        assertTrue(probe.detected)
        probe.observe(SystemDnsClassification.PUBLIC)
        assertFalse(probe.detected)
    }

    @Test fun scopedChallengeResetsOnlyAfterTheOriginalReadSucceeds() {
        val classifier = Cf429AdaptiveClassifier()
        assertEquals(30_000L, classifier.challengeBackoff(1_000L, "1/feed", false))
        assertFalse(classifier.confirm("1/feed", 1_100L))
        assertFalse(classifier.confirm("1/profile", 31_000L))
        assertEquals(60_000L, classifier.challengeBackoff(31_000L, "1/feed", true))
        assertEquals(30_000L, classifier.challengeBackoff(91_000L, "2/feed", true))
        assertEquals(30_000L, classifier.challengeBackoff(121_000L, "2/feed", false))
        assertTrue(classifier.confirm("2/feed", 151_000L))
        assertEquals(30_000L, classifier.challengeBackoff(151_000L, "2/feed", true))
    }

    @Test fun onlyExplicitRetryOfSameSessionAndReadConsumesManualIntent() {
        val target = challengeReadKey(3, "GET", "https://linux.do/search.json?q=fixture-query")
        assertFalse(target.contains("fixture-query"))
        val classifier = Cf429AdaptiveClassifier()
        classifier.challengeBackoff(1000, target, false)
        classifier.markManualRetry(2000)
        assertFalse(classifier.consumeRetry(target, 31000))
        classifier.markManualRetry(31000)
        assertFalse(classifier.consumeRetry("other", 31001))
        assertFalse(classifier.consumeRetry(null, 31002))
        assertTrue(classifier.consumeRetry(target, 31003))
        assertFalse(classifier.consumeRetry(target, 31004))
    }

    @Test fun targetProxyIncludesSocksAndPacButHonorsBypass() {
        assertTrue(ForumProxy.applies("linux.do", false, true, false, ""))
        assertTrue(ForumProxy.applies("linux.do", false, false, true, ""))
        assertFalse(ForumProxy.applies("linux.do", true, false, false, "localhost|linux.do"))
        assertTrue(ForumProxy.applies("linux.do", true, false, false, "*.ldstatic.com"))
        assertFalse(ForumProxy.applies("cdn.ldstatic.com", true, false, false, "*.ldstatic.com"))
    }
}
