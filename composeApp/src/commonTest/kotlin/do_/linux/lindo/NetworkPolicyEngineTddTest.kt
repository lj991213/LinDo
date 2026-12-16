package do_.linux.lindo

import do_.linux.lindo.core.compose.toCloudItem
import do_.linux.lindo.core.network.AdaptiveTokenBucket
import do_.linux.lindo.core.network.AttemptBudget
import do_.linux.lindo.core.network.AuthenticatedUserProfile
import do_.linux.lindo.core.network.Cf429AdaptiveClassifier
import do_.linux.lindo.core.network.CfClearanceAuthority
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.PlatformMediaPicker
import do_.linux.lindo.core.network.PriorityGate
import do_.linux.lindo.core.network.RequestPriority
import do_.linux.lindo.core.network.TimeoutBlackholeDetector
import do_.linux.lindo.core.network.VerifyCoordinator
import do_.linux.lindo.core.network.VerifyJoin
import do_.linux.lindo.core.network.VerifyPresentation
import do_.linux.lindo.core.network.SilentProbeSignal
import do_.linux.lindo.core.network.SilentVerifyPolicy
import do_.linux.lindo.core.network.SilentVerifyStep
import do_.linux.lindo.core.network.SilentVerifyTrigger
import do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.ManualForceRefreshPolicy
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class NetworkPolicyEngineTddTest {

    @BeforeTest
    fun setUp() {
        CfClearanceAuthority.reset()
        NetworkPolicyEngine.resetForTesting()
    }

    @AfterTest
    fun tearDown() {
        CfClearanceAuthority.reset()
        NetworkPolicyEngine.resetForTesting()
    }

    @Test
    fun otpRetainsOnlyTheCurrentExchangesReplyPromptWindow() {
        val coordinator = VerifyCoordinator()
        val previous = coordinator.lastPassedRound()
        val pass = coordinator.recordManualVerifyCompleted(10_000L)
        coordinator.resetOnSessionChange(otpStartPassedRound = previous)
        assertEquals(pass, coordinator.recentPassRoundForReply(109_000L))
        assertEquals(null, coordinator.recentPassRoundForReply(10_000L + VerifyCoordinator.REPLY_PROMPT_QUIET_MS))
        coordinator.resetOnSessionChange(otpStartPassedRound = pass)
        assertEquals(null, coordinator.recentPassRoundForReply(109_000L))
        coordinator.recordManualVerifyCompleted(110_000L)
        coordinator.resetOnSessionChange()
        assertEquals(null, coordinator.recentPassRoundForReply(111_000L))
    }

    @Test
    fun t1_cfClearanceAuthorityV2_noPermanentBlacklist_and_11hNaturalRotation() {
        val t0 = 1_700_000_000_000L
        CfClearanceAuthority.confirmHealthy("cf_good", t0)
        assertTrue(CfClearanceAuthority.hasHealthyIncumbent())

        // Transient burst challenge replay:
        // cf_good briefly gets challenged once -> opens rotation, then cf_new takes over.
        CfClearanceAuthority.noteChallenged("cf_good")
        assertTrue(CfClearanceAuthority.isChallenged("cf_good"))
        assertEquals("cf_new", CfClearanceAuthority.selectWinner(listOf("cf_good", "cf_new"), verified = true, nowMs = t0 + 1_000L))
        // After verified rotation clears lastChallenged, cf_good must NOT be permanently blacklisted!
        assertFalse(CfClearanceAuthority.isChallenged("cf_good"))

        // Sticky incumbent within 11h stays locked even if another value appears first/last
        assertEquals("cf_new", CfClearanceAuthority.selectWinner(listOf("cf_other", "cf_new"), verified = false, nowMs = t0 + 3_600_000L))

        // After 11h natural rotation window, newer value can rotate cleanly
        val after11h = t0 + CfClearanceAuthority.CF_NATURAL_ROTATION_AGE_MS + 60_000L
        assertEquals("cf_fresh_11h", CfClearanceAuthority.selectWinner(listOf("cf_new", "cf_fresh_11h"), verified = false, nowMs = after11h))

        // Transient empty browser cookie read within 12h preserves healthy incumbent
        assertEquals("cf_fresh_11h", CfClearanceAuthority.selectWinner(emptyList(), verified = false, nowMs = after11h + 5_000L))
    }

    @Test
    fun t2_challengeBackoffCoalescesBurstHitsAndResetsOnHealthyResponse() {
        val classifier = Cf429AdaptiveClassifier()
        assertEquals(30_000L, classifier.challengeBackoff(10_000L))
        assertEquals(27_000L, classifier.challengeBackoff(13_000L))
        assertEquals(60_000L, classifier.challengeBackoff(40_000L))
        assertTrue(classifier.confirm("default", 110_000L))
        assertEquals(30_000L, classifier.challengeBackoff(110_000L))
    }

    @Test
    fun t3_verifyCoordinator_4TierMonotonic_roundDedup_and_60sIneffectiveBreaker() {
        val coord = VerifyCoordinator()
        val t0 = 100_000L

        val leader = coord.joinOrStart(VerifyPresentation.SILENT, nowMs = t0) as VerifyJoin.Leader
        assertEquals(VerifyPresentation.SILENT, leader.currentPresentation())

        // Escalate monotonically: SILENT -> PILL -> BLOCKING -> MANUAL (never downgrades!)
        val f1 = coord.joinOrStart(VerifyPresentation.PILL, nowMs = t0 + 100L)
        assertTrue(f1 is VerifyJoin.Follower)
        assertEquals(VerifyPresentation.PILL, leader.currentPresentation())

        coord.joinOrStart(VerifyPresentation.SILENT, nowMs = t0 + 150L)
        assertEquals(VerifyPresentation.PILL, leader.currentPresentation())

        coord.joinOrStart(VerifyPresentation.BLOCKING, nowMs = t0 + 200L)
        assertEquals(VerifyPresentation.BLOCKING, leader.currentPresentation())

        // Round-deduplicated failure counting: calling recordRoundFailure 5 times for round 1 counts ONCE!
        coord.finishFlight(leader.round, passed = false, finalPresentation = VerifyPresentation.BLOCKING, nowMs = t0 + 500L)
        repeat(4) { coord.recordRoundFailure(leader.round, nowMs = t0 + 600L) }
        assertEquals(1, coord.snapshot(t0 + 600L).consecutiveFailures)

        // Fail 2 more rounds -> 3 consecutive failures trigger 30s cooldown
        for (expectedRound in 2L..3L) {
            val l = coord.joinOrStart(VerifyPresentation.BLOCKING, nowMs = t0 + expectedRound * 1_000L) as VerifyJoin.Leader
            coord.finishFlight(l.round, passed = false, finalPresentation = VerifyPresentation.BLOCKING, nowMs = t0 + expectedRound * 1_000L + 200L)
        }
        val blocked = coord.joinOrStart(VerifyPresentation.BLOCKING, nowMs = t0 + 4_000L)
        assertTrue(blocked is VerifyJoin.BlockedByCooldown && !blocked.ineffective)

        // MANUAL bypasses cooldown cleanly
        val manual = coord.joinOrStart(VerifyPresentation.MANUAL, nowMs = t0 + 4_100L) as VerifyJoin.Leader
        coord.finishFlight(manual.round, passed = true, finalPresentation = VerifyPresentation.MANUAL, nowMs = t0 + 5_000L)

        // Post-pass immediate challenge -> 60s ineffective clearance breaker
        val remain = coord.recordIneffectiveClearance(manual.round, nowMs = t0 + 6_000L)
        assertTrue(remain >= 55_000L)
        val breakerHit = coord.joinOrStart(VerifyPresentation.BLOCKING, nowMs = t0 + 6_500L)
        assertTrue(breakerHit is VerifyJoin.BlockedByCooldown && breakerHit.ineffective)

        // Silent failure never counts as user failure
        coord.resetOnSessionChange()
        val silent = coord.joinOrStart(VerifyPresentation.SILENT, nowMs = t0 + 10_000L) as VerifyJoin.Leader
        coord.finishFlight(silent.round, passed = false, finalPresentation = VerifyPresentation.SILENT, nowMs = t0 + 10_500L)
        assertEquals(0, coord.snapshot(t0 + 10_600L).consecutiveFailures)
        assertTrue(coord.snapshot(t0 + 10_600L).silentBackoffRemainMs > 0L)
    }

    @Test
    fun t4_aimdTokenBucket_priorityGate_attemptBudget_and_4SourceRetryAfter() = runBlocking {
        // AIMD
        val bucket = AdaptiveTokenBucket(initialRate = 4.0, minRate = 0.8, maxRate = 6.0)
        val before = bucket.currentRate()
        bucket.onTrue429(nowMs = 1_000L)
        assertTrue(bucket.currentRate() < before * 0.65, "429 must multiplicatively reduce rate")
        val after429 = bucket.currentRate()
        bucket.onSuccess2xx()
        assertTrue(bucket.currentRate() > after429, "2xx must additively recover rate")

        // AttemptBudget: idempotent only for transient retries
        val getBudget = AttemptBudget(method = "GET")
        assertTrue(getBudget.canRetryTransient())
        assertTrue(getBudget.consumeTransient())
        val postBudget = AttemptBudget(method = "POST")
        assertFalse(postBudget.canRetryTransient())
        assertFalse(postBudget.consumeTransient())

        for ((value, expected) in listOf("5.43" to 6_000L, "6.67" to 7_000L, "0.01" to 1_000L, "\"8.8\"" to 9_000L)) {
            assertEquals(expected, NetworkPolicyEngine.serverRetryAfterMillis(bodyText = """{"extras":{"wait_seconds":$value}}"""))
        }
        // 4-source Retry-After parser
        assertEquals(12_000L, NetworkPolicyEngine.parseRetryAfterMillis("12", null, null, nowMs = 1_700_000_000_000L))
        assertEquals(18_000L, NetworkPolicyEngine.parseRetryAfterMillis(null, null, """{"errors":["操作频繁"],"extras":{"wait_seconds":18}}""", nowMs = 1_700_000_000_000L))
        assertEquals(25_000L, NetworkPolicyEngine.parseRetryAfterMillis(null, null, "请等待 25 秒后再试", nowMs = 1_700_000_000_000L))
        assertEquals(15_000L, NetworkPolicyEngine.parseRetryAfterMillis(null, null, "Please try again in 15 seconds", nowMs = 1_700_000_000_000L))
        assertEquals(9_000L, NetworkPolicyEngine.parseRetryAfterMillis(null, "9", null, nowMs = 1_700_000_000_000L))

        // PriorityGate: HIGH executes before LOW
        val gate = PriorityGate(maxInflight = 1, maxLowInflight = 1)
        val holder = gate.acquire(RequestPriority.NORMAL)
        val order = mutableListOf<String>()
        val lowJob = async {
            val p = gate.acquire(RequestPriority.LOW)
            order += "LOW"
            p.release()
        }
        val highJob = async {
            delay(15L)
            val p = gate.acquire(RequestPriority.HIGH)
            order += "HIGH"
            p.release()
        }
        delay(35L)
        holder.release()
        lowJob.await()
        highJob.await()
        assertEquals(listOf("HIGH", "LOW"), order)
        assertNotEquals(listOf("LOW", "HIGH"), order)
    }

    @Test
    fun t5_p1_callDeadline_csrfCooldown_logoutExemption_and_nearExpiryRefresh() {
        val dl = do_.linux.lindo.core.network.CallDeadline(budgetMs = 28_000L, startedAtMs = 1_000L)
        assertFalse(dl.isExpired(11_000L))
        assertEquals(18_000L, dl.remainingMs(11_000L))

        // Pause during CF checkbox interaction (25s) -> budget must NOT drain!
        dl.pause(11_000L)
        assertFalse(dl.isExpired(36_000L))
        dl.resume(36_000L)
        assertEquals(18_000L, dl.remainingMs(36_000L))
        assertTrue(dl.isExpired(55_000L))

        // CSRF 30s failure cooldown
        assertFalse(NetworkPolicyEngine.isCsrfInCooldown(1_000L))
        NetworkPolicyEngine.noteCsrfRefreshFailed(1_000L)
        assertTrue(NetworkPolicyEngine.isCsrfInCooldown(15_000L))
        assertFalse(NetworkPolicyEngine.isCsrfInCooldown(32_000L))
        NetworkPolicyEngine.noteCsrfRefreshFailed(40_000L)
        NetworkPolicyEngine.clearCsrfCooldown()
        assertFalse(NetworkPolicyEngine.isCsrfInCooldown(41_000L))

        // Logout exemption
        assertTrue(NetworkPolicyEngine.isLogoutExemptFromSessionRecovery("DELETE", "https://linux.do/session/alice"))
        assertFalse(NetworkPolicyEngine.isLogoutExemptFromSessionRecovery("GET", "https://linux.do/session/current.json"))

        // Near-expiry zero-resident silent refresh (>= 10.5h, idle)
        assertFalse(NetworkPolicyEngine.shouldTriggerNearExpirySilentRefresh(ageSecs = 36_000L, activeFgRequests = 0, isVerifying = false))
        assertFalse(NetworkPolicyEngine.shouldTriggerNearExpirySilentRefresh(ageSecs = 38_500L, activeFgRequests = 1, isVerifying = false))
        assertTrue(NetworkPolicyEngine.shouldTriggerNearExpirySilentRefresh(ageSecs = 38_500L, activeFgRequests = 0, isVerifying = false))
    }

    @Test
    fun t6_p2_unifiedNetworkHealthSnapshot_exposesFullDiagnosticState() {
        val t0 = 1_700_000_000_000L
        CfClearanceAuthority.confirmHealthy("cf_live_token", t0)
        NetworkPolicyEngine.apiTokenBucket.onTrue429(t0)
        val snap = NetworkPolicyEngine.buildHealthSnapshot(
            profileName = "lindo_net_1",
            webViewGeneration = 3,
            networkSignature = "wifi:10.0.0.1",
            nowMs = t0 + 120_000L
        )
        assertEquals("lindo_net_1", snap.profileName)
        assertEquals(3, snap.webViewGeneration)
        assertEquals("wifi:10.0.0.1", snap.networkSignature)
        assertTrue(snap.hasHealthyCfClearance)
        assertEquals(120L, snap.cfClearanceAgeSecs)
        assertEquals(1, snap.api429Total)
        assertTrue(snap.toDiagnosticLine().contains("profile=lindo_net_1"))
    }

    @Test
    fun t7_timeoutBlackholeDetector_ignoresBodySlowReads_coalescesSameWave_andEnforcesCooldown() {
        val detector = TimeoutBlackholeDetector(
            waveWindowMs = 4_000L,
            requiredWaves = 2,
            rotateCooldownMs = 300_000L
        )
        // Body read timeout proves socket is alive — must NEVER count as connect blackhole
        assertFalse(detector.recordConnectTimeout("http_fetch_body", nowMs = 10_000L))
        assertEquals(0, detector.waveCount())

        // Two concurrent profile-page GETs failing at the exact same millisecond = 1 wave only!
        assertFalse(detector.recordConnectTimeout("http_fetch", nowMs = 20_000L))
        assertFalse(detector.recordConnectTimeout("http_fetch", nowMs = 20_010L))
        assertEquals(1, detector.waveCount())
        assertFalse(detector.shouldRotateProfile(nowMs = 20_010L))

        // Second independent wave > 4s later confirms genuine connect blackhole
        assertTrue(detector.recordConnectTimeout("http_fetch", nowMs = 25_000L))
        assertEquals(2, detector.waveCount())
        assertTrue(detector.shouldRotateProfile(nowMs = 25_000L))

        // After rotation, 5-minute cooldown prevents back-to-back profile thrashing
        detector.markProfileRotated(nowMs = 25_000L)
        assertEquals(0, detector.waveCount())
        assertFalse(detector.recordConnectTimeout("http_fetch", nowMs = 60_000L))
        assertFalse(detector.recordConnectTimeout("http_fetch", nowMs = 66_000L))
        assertFalse(detector.shouldRotateProfile(nowMs = 66_000L))

        // After cooldown elapses and 2 independent waves occur, rotation is allowed again
        detector.noteHealthyResponse()
        assertEquals(0, detector.waveCount())
        assertFalse(detector.recordConnectTimeout("http_fetch", nowMs = 330_000L))
        assertTrue(detector.recordConnectTimeout("http_fetch", nowMs = 336_000L))
        assertTrue(detector.shouldRotateProfile(nowMs = 336_000L))
    }

    @Test
    fun t8_profileCookieMigrationPolicy_andVpnEffectiveSignature_preventCfCorruptionAndFlapStorms() {
        // Never forge/migrate Cloudflare CHIPS Partitioned cookies across profiles
        assertTrue(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("_t"))
        assertTrue(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("_forum_session"))
        assertTrue(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("authentication_data"))
        assertFalse(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("cf_clearance"))
        assertFalse(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("__cf_bm"))
        assertFalse(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("_cfuvid"))

        // Samsung VPN underlying wifi<->cell oscillations under identical tun0 + DNS collapse to same effective signature
        val wifiVpn = NetworkPolicyEngine.normalizeEffectiveNetworkSignature("wifi,vpn|tun0|198.18.0.2")
        val cellVpn = NetworkPolicyEngine.normalizeEffectiveNetworkSignature("cell,vpn|tun0|198.18.0.2")
        val directWifi = NetworkPolicyEngine.normalizeEffectiveNetworkSignature("wifi|wlan0|223.6.6.6")
        val changedDnsVpn = NetworkPolicyEngine.normalizeEffectiveNetworkSignature("wifi,vpn|tun0|198.18.0.5")
        assertEquals(wifiVpn, cellVpn)
        assertNotEquals(wifiVpn, directWifi)
        assertNotEquals(wifiVpn, changedDnsVpn)

        // Compact verification card height must fit full native Turnstile /challenge without clipping
        val compactH = do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 820f, expanded = false)
        assertTrue(compactH >= 380f, "Compact card height ($compactH) must accommodate native CF /challenge page")
        val crampedH = do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 360f, expanded = false)
        assertEquals(328f, crampedH)
    }

    /**
     * 回归：build 77 真机「删重装 + 网页授权 → 刷几下就弹验证」。
     * 根因 1：静默过盾看到 Turnstile 组件（所有托管挑战都有）550ms 就判“需人工”中止 → 静默几乎从不成功。
     */
    @Test
    fun t9_silentVerify_proactiveEscalation_typingGuard_and_180sUserDismissSnooze() {
        val fg = SilentVerifyTrigger.FOREGROUND
        val pre = SilentVerifyTrigger.PREWARM
        // 托管挑战页（尚未确认需人工）预算内一律静默继续等待（0 胶囊、0 弹窗）
        for (t in listOf(200L, 550L, 750L, 2_000L, 5_000L, SilentVerifyPolicy.FOREGROUND_BUDGET_MS - 1)) {
            assertEquals(SilentVerifyStep.Continue, SilentVerifyPolicy.decide(fg, SilentProbeSignal.PENDING, t, appForeground = true))
        }
        assertEquals(SilentVerifyStep.Pass, SilentVerifyPolicy.decide(fg, SilentProbeSignal.PASSED, 300L, appForeground = true))
        // 所有非交互 Cloudflare Managed Challenge 均渲染 #challenge-stage / .cf-turnstile DOM，
        // 挂载时长本身绝不能误判为人工交互（仅收到 Turnstile interactiveBegin/interactiveTimeout 才立即判人工）
        assertFalse(SilentVerifyPolicy.isInteractiveConfirmed(interactiveBegin = false, widgetMountedDurationMs = 3_499L))
        assertFalse(SilentVerifyPolicy.isInteractiveConfirmed(interactiveBegin = false, widgetMountedDurationMs = 6_000L))
        assertTrue(SilentVerifyPolicy.isInteractiveConfirmed(interactiveBegin = true, widgetMountedDurationMs = 0L))
        assertEquals(8_000L, SilentVerifyPolicy.FOREGROUND_BUDGET_MS)

        // 前台阻塞请求可展开面板，后台预检仅提示。
        assertEquals(SilentVerifyStep.Escalate("interactive_required"), SilentVerifyPolicy.decide(fg, SilentProbeSignal.INTERACTIVE_REQUIRED, 400L, appForeground = true))
        assertEquals(SilentVerifyStep.Abandon("background_requires_user"), SilentVerifyPolicy.decide(pre, SilentProbeSignal.INTERACTIVE_REQUIRED, 400L, appForeground = true))

        // 正在打字保护（< 2.5s）：暂缓收键盘弹大窗，返回 HoldForTyping；点击右下角提示框或主动发送写操作立即弹出
        assertEquals(
            SilentVerifyStep.Abandon("background_requires_user"),
            SilentVerifyPolicy.decide(pre, SilentProbeSignal.INTERACTIVE_REQUIRED, 600L, appForeground = true, isUserActivelyTyping = true)
        )
        assertEquals(
            SilentVerifyStep.Escalate("user_expanded_pill"),
            SilentVerifyPolicy.decide(pre, SilentProbeSignal.INTERACTIVE_REQUIRED, 600L, appForeground = true, userRequestedPanel = true, isUserActivelyTyping = true)
        )
        assertEquals(
            SilentVerifyStep.Escalate("interactive_required"),
            SilentVerifyPolicy.decide(fg, SilentProbeSignal.INTERACTIVE_REQUIRED, 600L, appForeground = true, isForegroundWrite = true, isUserActivelyTyping = true)
        )

        // 用户主动点 × 关闭后的 180s 免打扰期（绑定 networkSignature）：抑制自动弹窗并保留右下角「需安全确认」，切换网络或手动点「去验证」可重新打开
        NetworkPolicyEngine.recordUserDismissedVerify(networkSignature = "wifi,vpn|tun0|198.18.0.2", nowMs = 10_000L)
        assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
        assertTrue(NetworkPolicyEngine.isProactiveVerifySnoozed("cell,vpn|tun0|198.18.0.2", nowMs = 100_000L))
        assertEquals(
            SilentVerifyStep.Abandon("snoozed_by_user_dismiss"),
            SilentVerifyPolicy.decide(pre, SilentProbeSignal.INTERACTIVE_REQUIRED, 500L, appForeground = true, isUserDismissSnoozed = true)
        )
        assertEquals(
            SilentVerifyStep.Abandon("snoozed_by_user_dismiss"),
            SilentVerifyPolicy.decide(fg, SilentProbeSignal.INTERACTIVE_REQUIRED, 500L, appForeground = true, isForegroundWrite = true, isUserDismissSnoozed = true)
        )
        // 切网（关 VPN）立即自动解除免打扰期
        assertFalse(NetworkPolicyEngine.isProactiveVerifySnoozed("wifi|wlan0|223.5.5.5", nowMs = 100_000L))
        // 满 180s 自动解除免打扰期
        NetworkPolicyEngine.recordUserDismissedVerify(networkSignature = "wifi|wlan0|223.5.5.5", nowMs = 10_000L)
        assertTrue(NetworkPolicyEngine.isProactiveVerifySnoozed("wifi|wlan0|223.5.5.5", nowMs = 189_999L))
        assertFalse(NetworkPolicyEngine.isProactiveVerifySnoozed("wifi|wlan0|223.5.5.5", nowMs = 190_000L))
        NetworkPolicyEngine.clearVerifyAttentionAndSnooze()
        assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)

        // 打字计时器精度校验（< 2.5s 为活跃打字，>= 2.5s 停笔放行）
        NetworkPolicyEngine.noteUserTyping(nowMs = 50_000L)
        assertTrue(NetworkPolicyEngine.isUserActivelyTyping(nowMs = 52_499L))
        assertFalse(NetworkPolicyEngine.isUserActivelyTyping(nowMs = 52_500L))

        // 前台预算耗尽与后台切走保护
        assertEquals(SilentVerifyStep.Escalate("foreground_budget_exhausted"), SilentVerifyPolicy.decide(fg, SilentProbeSignal.PENDING, SilentVerifyPolicy.FOREGROUND_BUDGET_MS, appForeground = true))
        assertEquals(SilentVerifyStep.Continue, SilentVerifyPolicy.decide(pre, SilentProbeSignal.PENDING, 15_000L, appForeground = true))
        assertEquals(SilentVerifyStep.Abandon("prewarm_timeout"), SilentVerifyPolicy.decide(pre, SilentProbeSignal.PENDING, SilentVerifyPolicy.PREWARM_BUDGET_MS, appForeground = true))
        assertEquals(SilentVerifyStep.Abandon("app_backgrounded"), SilentVerifyPolicy.decide(fg, SilentProbeSignal.PENDING, 1_000L, appForeground = false))
        assertEquals(SilentVerifyStep.Fail("webview_gone"), SilentVerifyPolicy.decide(fg, SilentProbeSignal.GONE, 1_000L, appForeground = true))
        assertFalse(SilentVerifyPolicy.shouldShowPill(fg, 1_999L))
        assertTrue(SilentVerifyPolicy.shouldShowPill(fg, 2_000L))
        assertFalse(SilentVerifyPolicy.shouldShowPill(pre, 10_000L))
    }

    /** 根因 2：预热因切去浏览器授权而中止，却记了 45s 静默退避 → 回来后的第一次真实挑战无法静默续期。 */
    @Test
    fun t10_verifyCoordinator_abandonedFlightDoesNotArmSilentBackoff() {
        val c = VerifyCoordinator()
        val t0 = 1_000_000L
        val r1 = (c.joinOrStart(VerifyPresentation.SILENT, t0) as VerifyJoin.Leader).round
        c.finishFlight(r1, passed = false, finalPresentation = VerifyPresentation.SILENT, nowMs = t0 + 500L, abandoned = true)
        assertEquals(0L, c.snapshot(t0 + 600L).silentBackoffRemainMs)
        assertEquals(0, c.snapshot(t0 + 600L).consecutiveFailures)
        assertTrue(c.joinOrStart(VerifyPresentation.SILENT, t0 + 1_000L) is VerifyJoin.Leader)

        // 真实静默失败仍然退避，防止 /challenge 风暴
        val c2 = VerifyCoordinator()
        val r2 = (c2.joinOrStart(VerifyPresentation.SILENT, t0) as VerifyJoin.Leader).round
        c2.finishFlight(r2, passed = false, finalPresentation = VerifyPresentation.SILENT, nowMs = t0 + 500L)
        assertTrue(c2.joinOrStart(VerifyPresentation.SILENT, t0 + 1_000L) is VerifyJoin.BlockedByCooldown)
    }

    /**
     * 根因 3（日志里 0 条网络错误却直接显示「需要完成站点验证」）：
     * 回前台瞬间的后台请求（timings / 通知轮询）撞盾 → noteChallengeHit() 拉 12s 全局熔断 + 把票据标为失效，
     * 用户紧接着点开帖子被直接短路，连请求都没发。
     */
    @Test
    fun t11_backgroundChallenge_neverArmsGlobalPause_orPoisonsClearance_butRequestsPrewarm() = runBlocking {
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevPrewarm = UserApiKeyAuthManager.onRequestClearancePrewarm
        val prewarmReasons = mutableListOf<String>()
        try {
            LinuxDoRepository.clearChallengeCooldown()
            CookieSentinel.ingestRawCookieString("cf_clearance=cf_live_value", domain = "linux.do")
            CfClearanceAuthority.confirmHealthy("cf_live_value")
            UserApiKeyAuthManager.onRequestClearancePrewarm = { prewarmReasons += it }
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<!DOCTYPE html><title>Just a moment...</title>"
            }
            assertTrue(SilentVerifyPolicy.backgroundChallengeArmsGlobalPause(isBackgroundRequest = false))
            assertFalse(SilentVerifyPolicy.backgroundChallengeArmsGlobalPause(isBackgroundRequest = true))

            runCatching { LinuxDoRepository.fetchTopics(path = "latest.json", background = true) }
            assertFalse(LinuxDoRepository.isChallengeCooldownActive(), "background challenge must not pause foreground traffic")
            assertFalse(CfClearanceAuthority.isChallenged("cf_live_value"), "background challenge must not poison the clearance")
            assertTrue(prewarmReasons.isEmpty(), "healthy cf_clearance must suppress forced background prewarm loop")

            CookieSentinel.removeCookieByName("cf_clearance", domain = "linux.do")
            CfClearanceAuthority.reset()
            runCatching { LinuxDoRepository.fetchTopics(path = "latest.json", background = true) }
            assertTrue("background_challenge" in prewarmReasons)

            // 前台请求撞盾仍然正常进入熔断（交由静默过盾 / 面板处理）
            runCatching { LinuxDoRepository.fetchTopics(path = "latest.json", background = false) }
            assertTrue(LinuxDoRepository.isChallengeCooldownActive())
        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.onRequestClearancePrewarm = prevPrewarm
            LinuxDoRepository.clearChallengeCooldown()
            CookieSentinel.removeCookieByName("cf_clearance", domain = "linux.do")
        }
    }

    @Test
    fun t12_rejectedReplayStopsOnceAndReadSuccessPreservesWriteCooldown() = runBlocking {
        val coord = NetworkPolicyEngine.verifyCoordinator
        val t0 = System.currentTimeMillis()

        val r1 = (coord.joinOrStart(VerifyPresentation.BLOCKING, nowMs = t0) as VerifyJoin.Leader).round
        coord.finishFlight(r1, passed = true, finalPresentation = VerifyPresentation.BLOCKING, nowMs = t0 + 1_000L)

        assertEquals(60_000L, coord.recordIneffectiveClearance(r1, nowMs = t0 + 1_500L))
        assertEquals(58_000L, coord.recordIneffectiveClearance(r1, nowMs = t0 + 3_500L))
        assertFalse(coord.finishFlight(r1, true, VerifyPresentation.BLOCKING, nowMs = t0 + 3_600L).passed)
        assertTrue(coord.snapshot(t0 + 3_600L).cooldownIsIneffective)

        // Regression for LinDoNetworkStack.kt:3190: ordinary GET 200 MUST NOT wipe out write breaker!
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        try {
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.recordWebSessionLogin(
                username = "tester",
                displayName = "Tester",
                avatarUrl = "",
                trustLevel = 2,
                userId = 9
            )
            CookieSentinel.ingestRawCookieString("_t=valid_t_token", domain = "linux.do", hostOnly = true)
            UserApiKeyAuthManager.webViewHttpExecutor = { _, method, _, _ ->
                if (method.equals("GET", ignoreCase = true)) {
                    200 to """{"topic_list":{"topics":[]}}"""
                } else {
                    200 to """{"success":"OK"}"""
                }
            }
            LinuxDoRepository.fetchTopics(path = "/latest.json?no_definitions=true", background = false)
            assertTrue(
                coord.snapshot(t0 + 4_000L).cooldownIsIneffective,
                "Ordinary GET 200 must NEVER clear unresolved ineffective clearance breaker"
            )

            // Genuine write 200 OK proves clearance works for writes and clears the breaker cleanly
            assertTrue(LinuxDoRepository.markSingleNotificationRead(888))
            assertFalse(coord.snapshot(t0 + 4_500L).cooldownIsIneffective)
        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.requireBrowserTransportOnly = false
            UserApiKeyAuthManager.logout()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun t13_backgroundMessageBusAndTimingsNeverPoisonHealthyCfClearanceOrTriggerPrewarmLoop(): Unit = runBlocking {
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevPrewarm = UserApiKeyAuthManager.onRequestClearancePrewarm
        val prewarmReasons = mutableListOf<String>()
        try {
            NetworkPolicyEngine.resetForTesting()
            LinuxDoRepository.clearChallengeCooldown()
            CookieSentinel.ingestRawCookieString("_t=valid_t; cf_clearance=cf_healthy_after_verify", domain = "linux.do")
            CfClearanceAuthority.selectWinner(listOf("cf_healthy_after_verify"), verified = true)
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())

            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.onRequestClearancePrewarm = { prewarmReasons += it }
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<!DOCTYPE html><title>Just a moment...</title>"
            }

            // Simulate repeated MessageBus & timing POST challenges right after passing verification
            repeat(5) {
                LinuxDoRepository.pollMessageBus("lindo_test_cid", mapOf("/latest" to -1L))
            }
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent(), "MessageBus background 403 must NEVER poison healthy cf_clearance")
            assertEquals("cf_healthy_after_verify", CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["cf_clearance"]?.value)
            assertTrue(prewarmReasons.isEmpty(), "Healthy cf_clearance must suppress background prewarm loop on MessageBus 403")
            assertFalse(NetworkPolicyEngine.backgroundChallengeTracker.hasUnresolvedWriteChallenges(), "Telemetry polls must not count as unresolved user write challenges")

            // Even after repeated telemetry 403s, a single transient background GET 429 must NOT prematurely invalidate healthy cf_clearance
            val firstReadHit = NetworkPolicyEngine.backgroundChallengeTracker.onBackgroundChallenge(
                isWrite = false,
                hasHealthyClearance = true,
                nowMs = 10_000L,
                isTelemetryPoll = false
            )
            assertFalse(firstReadHit.invalidateClearance, "Telemetry polls must never inflate readWaves to poison cf_clearance on 1st real read hit")

            // When cf_clearance is absent, repeated 90s telemetry polls must request prewarm at most ONCE per window (no 90s prewarm storm)
            val trackerNoCf = do_.linux.lindo.core.network.BackgroundChallengeTracker()
            val firstNoCf = trackerNoCf.onBackgroundChallenge(isWrite = true, hasHealthyClearance = false, nowMs = 1_000L, isTelemetryPoll = true)
            val secondNoCf = trackerNoCf.onBackgroundChallenge(isWrite = true, hasHealthyClearance = false, nowMs = 91_000L, isTelemetryPoll = true)
            val thirdNoCf = trackerNoCf.onBackgroundChallenge(isWrite = true, hasHealthyClearance = false, nowMs = 181_000L, isTelemetryPoll = true)
            assertTrue(firstNoCf.requestPrewarm, "1st telemetry challenge without cf_clearance may trigger 1 prewarm")
            assertFalse(secondNoCf.requestPrewarm, "Subsequent 90s telemetry challenges must NOT storm prewarm")
            assertFalse(thirdNoCf.requestPrewarm, "Subsequent 90s telemetry challenges must NOT storm prewarm")

            // MessageBus client must also pause polling while verification coordinator is active
            var transportHits = 0
            val bus = do_.linux.lindo.core.network.DiscourseMessageBusClient(
                pollTransport = { _, _ ->
                    transportHits++
                    200 to "[]"
                },
                isForegroundProvider = { true },
                rateLimitRemainingMsProvider = { 0L },
                shouldPauseProvider = { NetworkPolicyEngine.verifyCoordinator.isActive() }
            )
            val unsub = bus.subscribe("/latest", -1L) { _, _ -> }
            bus.stop()
            val round = (NetworkPolicyEngine.verifyCoordinator.joinOrStart(VerifyPresentation.BLOCKING) as VerifyJoin.Leader).round
            assertEquals(18_000L, bus.pollOnceInternal())
            assertEquals(0, transportHits, "MessageBus must not hit network while verification is active")
            NetworkPolicyEngine.verifyCoordinator.finishFlight(round, passed = true, finalPresentation = VerifyPresentation.BLOCKING)
            assertEquals(12_000L, bus.pollOnceInternal())
            assertEquals(1, transportHits)
            unsub()
        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.onRequestClearancePrewarm = prevPrewarm
            UserApiKeyAuthManager.requireBrowserTransportOnly = false
            NetworkPolicyEngine.resetForTesting()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun simultaneousReservationsStaggerOnlyTheQueuedTail() {
        val pacer = do_.linux.lindo.core.network.SlidingWindowPacer(maxPerWindow = 6, windowMs = 3_000L)
        val departures = (0 until 15).map { pacer.reserveDelayMs(1_000L) }
        assertEquals(List(6) { 0L }, departures.take(6))
        assertEquals(listOf(3000L, 3100L, 3200L), departures.drop(6).take(3))
        assertTrue(departures.drop(6).zipWithNext().all { (a, b) -> b - a >= 100L })
        assertTrue(departures.windowed(7).all { it.last() - it.first() >= 3000L })
        pacer.reset()
        repeat(6) { assertEquals(0L, pacer.reserveDelayMs(1_000L)) }
        assertEquals(3000L, pacer.reserveDelayMs(1_000L))
        // Original six reservations expired, but the waiting seventh is just waking.
        assertEquals(100L, pacer.reserveDelayMs(4_000L))
        assertEquals(0L, pacer.reserveDelayMs(8_000L))
    }

    @Test
    fun t14_slidingWindowPacer_foregroundPacing_and_messageBus404Stop(): Unit = runBlocking {
        // 1. SlidingWindowPacer: first 6 requests in 3s wait 0ms; 7th & 8th stagger cleanly to enforce <= 6 req / 3s
        val pacer = do_.linux.lindo.core.network.SlidingWindowPacer(maxPerWindow = 6, windowMs = 3_000L)
        repeat(6) { idx ->
            assertEquals(0L, pacer.reserveDelayMs(nowMs = 1_000L + idx * 100L), "Request #${idx + 1} within 6/3s budget must pass with 0ms delay")
        }
        assertEquals(2_400L, pacer.reserveDelayMs(nowMs = 1_600L), "7th request at t=1600ms must wait until 1000+3000=4000ms")
        assertEquals(2_500L, pacer.reserveDelayMs(nowMs = 1_600L), "8th concurrent request at t=1600ms must stagger to 1100+3000=4100ms")
        assertEquals(0L, pacer.reserveDelayMs(nowMs = 7_500L), "After window drains, next request passes immediately")

        // 2. Foreground requests MUST also pass through SlidingWindowPacer even when platformHandlesChallengeAndRateLimit == true (v1.1.18 regression fix)
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        try {
            NetworkPolicyEngine.resetForTesting()
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ -> 200 to """{"topic_list":{"topics":[]}}""" }

            // Execute 6 real foreground repository reads (distinct query strings to bypass GET coalescing)
            repeat(6) { idx ->
                LinuxDoRepository.fetchTopics("/latest.json?page=$idx", background = false)
            }
            val probeWait = NetworkPolicyEngine.slidingWindowPacer.reserveDelayMs()
            assertTrue(probeWait > 0L, "7th foreground request must observe active 6/3s pacer window instead of bypassing rate limiter (got ${probeWait}ms)")

            // 3. DiscourseMessageBusClient: unmounted 404 on linux.do/message-bus/ stops polling permanently for session
            var pollCount404 = 0
            val bus404 = do_.linux.lindo.core.network.DiscourseMessageBusClient(
                pollTransport = { _, _ ->
                    pollCount404++
                    404 to "Not Found."
                },
                isForegroundProvider = { true },
                rateLimitRemainingMsProvider = { 0L },
                shouldPauseProvider = { false }
            )
            val unsub = bus404.subscribe("/latest", -1L) { _, _ -> }
            bus404.stop()
            bus404.pollOnceInternal()
            assertEquals(1, pollCount404)
            assertTrue(bus404.endpointUnsupported, "Plain 404 must mark MessageBus endpointUnsupported")
            assertFalse(bus404.isRunning)
            bus404.onForegroundResumed()
            assertFalse(bus404.isRunning, "App resume must NOT restart dead 404 MessageBus polling")
            unsub()
        } finally {
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.requireBrowserTransportOnly = false
            NetworkPolicyEngine.resetForTesting()
        }
    }

    @Test
    fun t15_v1122_discourseSessionBootstrap_deadCfNeverResurrected_and_readNoStore() {
        try {
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()

            // 2. Purging or evicting cf_clearance MUST preserve CfClearanceAuthority.challenged so dead cf_clearance is NEVER resurrected
            CfClearanceAuthority.selectWinner(listOf("cf_session3_dead"), verified = true, nowMs = 1_000L)
            CfClearanceAuthority.noteChallenged("cf_session3_dead")
            assertTrue(CfClearanceAuthority.isChallenged("cf_session3_dead"))
            CookieSentinel.ingestRawCookieString("_t=tok_live; _rt=rt_live", domain = "linux.do")
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_live; _rt=rt_live", domain = "linux.do")
            assertFalse(CfClearanceAuthority.hasHealthyIncumbent())
            assertTrue(
                CfClearanceAuthority.isChallenged("cf_session3_dead"),
                "Browser snapshot without cf_clearance must clear incumbent WITHOUT erasing challenged marker"
            )

            // 3. _rt whitelist, restore, diagnostic Auth Flags & logout cleanup
            assertFalse(NetworkPolicyEngine.isSessionCookieAllowedForProfileMigration("_rt"))
            val restoredHeader = do_.linux.lindo.core.network.sessionCookiesForRestore(
                browserCookies = "__cf_bm=bm_1",
                savedCookies = "_t=saved_tok; _forum_session=saved_fs; _rt=saved_rt"
            )
            assertFalse(restoredHeader.contains("_rt="))
            assertTrue(restoredHeader.contains("_t=saved_tok"))
            val report = do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger.buildExportReport()
            assertTrue(report.contains("cookie_rt=true"), "Diagnostic Auth Flags must expose cookie_rt status: $report")

            CookieSentinel.clearAuthCookiesOnly()
            assertEquals(null, CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["_rt"], "Logout must clear account-bound _rt")

            // 4. AndroidWebViewBridgeContract: all API GET/HEAD reads must use cache: 'no-store'
            val bridgeJs = do_.linux.lindo.core.network.AndroidWebViewBridgeContract.buildHttpBridgeScript(
                do_.linux.lindo.core.network.AndroidHttpBridgeConfig(
                    reqId = "r1",
                    url = "https://linux.do/latest.json",
                    method = "GET",
                    headers = emptyMap(),
                    formBodyEncoded = "",
                    preferredReferer = "https://linux.do/",
                    csrfOwnerTag = "o1",
                    initialCachedCsrf = "",
                    csrfInCooldown = false,
                    csrfFallbackErrorMsg = "err",
                    timeouts = do_.linux.lindo.core.network.AndroidWebViewBridgeContract.computeTimeouts(isRead = true, isBackground = false)
                )
            )
            assertTrue(bridgeJs.contains("cache: isRead ? 'no-store' : 'default'"))
        } finally {
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun writeReplyVerifyLoopAndClearancePreservationRegression() = runBlocking {
        NetworkPolicyEngine.resetForTesting()
        CfClearanceAuthority.reset()
        CookieSentinel.clearAll()
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        try {
            // 2. sanitizeJsHeaders strips all sec-* (including Sec-CH-UA*), proxy-*, and browser-managed headers
            val sanitized = do_.linux.lindo.core.network.AndroidWebViewBridgeContract.sanitizeJsHeaders(
                rawHeaders = mapOf(
                    "Accept" to "application/json",
                    "X-Requested-With" to "XMLHttpRequest",
                    "Discourse-Present" to "true",
                    "Discourse-Logged-In" to "true",
                    "Origin" to "https://linux.do",
                    "Referer" to "https://linux.do/t/123",
                    "Sec-Fetch-Dest" to "empty",
                    "Sec-Fetch-Mode" to "cors",
                    "Sec-Fetch-Site" to "same-origin",
                    "Sec-CH-UA" to "\"Android WebView\";v=\"135\"",
                    "Sec-CH-UA-Mobile" to "?1",
                    "Sec-CH-UA-Platform" to "\"Android\"",
                    "Upgrade-Insecure-Requests" to "1",
                    "Cookie" to "_t=x",
                    "User-Agent" to "Mozilla/5.0"
                ),
                hasBrowserSessionCookie = true
            )
            assertEquals(
                setOf("Accept", "X-Requested-With", "Discourse-Present", "Discourse-Logged-In"),
                sanitized.keys
            )

            // 3. Lenient read GET 200 OK MUST NOT falsely mark unverified/stale cf_clearance healthy when bootstrap/writes are failing
            CfClearanceAuthority.reset()
            CookieSentinel.ingestRawCookieString("_t=tok_reply; cf_clearance=ip_stale_cf", domain = "linux.do")
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
                200 to """{"topic_list":{"topics":[]}}"""
            }
            LinuxDoRepository.fetchTopics(page = 0)
            assertFalse(
                CfClearanceAuthority.hasHealthyIncumbent(),
                "Lenient GET /latest.json 200 OK must NOT whitewash stale cf_clearance after an unrelated read"
            )
        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun postChallengeMaskHold_cf429HealthyProtection_fastReplyZeroDraftDelete_and_androidBgChallengeRegression() = runBlocking {
        NetworkPolicyEngine.resetForTesting()
        CfClearanceAuthority.reset()
        CookieSentinel.clearAll()
        do_.linux.lindo.core.compose.LocalComposerDrafts.clearAll()
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val prevBrowserOnly = UserApiKeyAuthManager.requireBrowserTransportOnly
        try {
            // 1. Post-Turnstile confirmation mask hold (`shouldHoldPostChallengeConfirmMask`) prevents <50ms / 240ms / 800ms / 1200ms double-shield exposure
            assertFalse(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 0,
                    elapsedSincePostChallengeNavMs = 20L,
                    hasUnfailedRotatedCandidate = true,
                    isRotatedProbeInFlight = true
                ),
                "Initial challenge load (navs == 0) must never hold post-submit confirmation mask"
            )
            assertTrue(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 35L,
                    hasUnfailedRotatedCandidate = false,
                    isRotatedProbeInFlight = false
                ),
                "<650ms settle grace after Turnstile submit must hold mask against <50ms console DOM & 240ms poll"
            )
            assertTrue(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 1_300L,
                    hasUnfailedRotatedCandidate = true,
                    isRotatedProbeInFlight = false
                ),
                "800ms / 1200ms timers must keep mask while unfailed rotated cf_clearance awaits /session/csrf.json XHR"
            )
            assertTrue(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 2_100L,
                    hasUnfailedRotatedCandidate = false,
                    isRotatedProbeInFlight = true
                ),
                "In-flight /session/csrf.json XHR confirmation must hold mask until result arrives"
            )
            assertFalse(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 800L,
                    hasUnfailedRotatedCandidate = false,
                    isRotatedProbeInFlight = false
                ),
                "When no rotated cf_clearance was minted and settle grace elapsed, mask must lift so user can retry"
            )
            assertFalse(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 4_600L,
                    hasUnfailedRotatedCandidate = true,
                    isRotatedProbeInFlight = true
                ),
                "4.5s hard cap guarantees mask never stalls permanently if XHR hangs"
            )
            assertTrue(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 1_100L,
                    hasUnfailedRotatedCandidate = false,
                    isRotatedProbeInFlight = false,
                    documentReady = false,
                    elapsedSinceDocReadyMs = 0L
                ),
                "Slow VPN post-submit redirect still awaiting onPageCommitVisible must keep holding mask"
            )
            assertTrue(
                ManualForceRefreshPolicy.shouldHoldPostChallengeConfirmMask(
                    postChallengeNavCount = 1,
                    elapsedSincePostChallengeNavMs = 1_140L,
                    hasUnfailedRotatedCandidate = false,
                    isRotatedProbeInFlight = false,
                    documentReady = true,
                    elapsedSinceDocReadyMs = 40L
                ),
                "Immediate <50ms console DOM event after slow VPN commit must still get 650ms post-commit settle grace"
            )

            // 1b. Freshly rotated verification ticket protection for reactive "去验证" (<= 30s) without whitewashing challenged tickets
            CfClearanceAuthority.selectWinner(listOf("cf_cold_seed"), verified = true, nowMs = 10_000L)
            assertFalse(
                CfClearanceAuthority.isFreshlyRotatedWithin("cf_cold_seed", maxAgeMs = 30_000L, nowMs = 12_000L),
                "Cold-boot cookie seeding must NOT count as a live verification rotation"
            )
            CfClearanceAuthority.noteVerifyRotated("cf_live_rot", nowMs = 20_000L)
            assertTrue(
                CfClearanceAuthority.isFreshlyRotatedWithin("cf_live_rot", maxAgeMs = 30_000L, nowMs = 22_500L),
                "Live verification rotation within 30s must be protected on reactive 去验证 open"
            )
            assertFalse(
                CfClearanceAuthority.isFreshlyRotatedWithin("cf_live_rot", maxAgeMs = 30_000L, nowMs = 55_000L),
                "Rotation protection expires after 30s"
            )
            CfClearanceAuthority.noteChallenged("cf_live_rot")
            assertFalse(
                CfClearanceAuthority.isFreshlyRotatedWithin("cf_live_rot", maxAgeMs = 30_000L, nowMs = 23_000L),
                "Challenged ticket must immediately lose rotation protection"
            )

            // 2. Cf429AdaptiveClassifier protects freshly verified healthy cf_clearance at +54s and resets on 2xx
            CookieSentinel.syncFromAuthoritativeBrowserCookieString(
                "_t=tok_user; cf_clearance=cf_verified_1017",
                verified = true
            )
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
            assertEquals(30_000L, NetworkPolicyEngine.cf429Classifier.challengeBackoff(54_300L))
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())
            NetworkPolicyEngine.cf429Classifier.reset()
            assertEquals(30_000L, NetworkPolicyEngine.cf429Classifier.challengeBackoff(58_000L))
            assertEquals(28_000L, NetworkPolicyEngine.cf429Classifier.challengeBackoff(60_000L))

            // 3. Unchallenged backup restoration stays intact across subsequent verified=false syncs (zero self-deletion)
            CfClearanceAuthority.clearIncumbent()
            CfClearanceAuthority.confirmHealthy("cf_verified_1017", nowMs = 70_000L)
            CookieSentinel.ingestRawCookieString("_t=tok_user; cf_clearance=cf_verified_1017", domain = "linux.do")
            CookieSentinel.syncFromAuthoritativeBrowserCookieString(
                "_t=tok_user; cf_clearance=cf_verified_1017",
                verified = false
            )
            assertEquals(
                "cf_verified_1017",
                CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["cf_clearance"]?.value,
                "Restored unchallenged cf_clearance must not be self-deleted on subsequent CookieSentinel sync"
            )

            // 5. Fast reply without cloud auto-save emits ZERO redundant `DELETE /drafts/topic_X.json?sequence=0`
            UserApiKeyAuthManager.recordWebSessionLogin(
                username = "reply_tester",
                displayName = "Reply Tester",
                avatarUrl = "",
                trustLevel = 2,
                userId = 99
            )
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            val draftHttpLog = java.util.Collections.synchronizedList(mutableListOf<String>())
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
                draftHttpLog += "${method.uppercase()} $url"
                when {
                    method.equals("GET", true) && url.contains("/drafts/topic_3282537.json") ->
                        200 to """{"draft":null,"draft_sequence":0}"""
                    method.equals("POST", true) && url.endsWith("/posts.json") ->
                        200 to """{"id":9001,"topic_id":3282537,"post_number":5,"username":"reply_tester","cooked":"<p>ok</p>"}"""
                    method.equals("POST", true) && url.endsWith("/drafts.json") -> {
                        assertEquals("0", form?.get("sequence"))
                        200 to """{"draft_sequence":1}"""
                    }
                    method.equals("DELETE", true) && url.contains("/drafts/") ->
                        200 to """{"success":"OK"}"""
                    else -> 200 to "{}"
                }
            }
            val fastDraft = do_.linux.lindo.core.compose.ComposerDraft(
                owner = "reply_tester",
                key = "topic_3282537",
                action = do_.linux.lindo.core.compose.ComposerAction.REPLY,
                topicId = 3282537
            )
            val fastSession = do_.linux.lindo.core.compose.ComposerDraftSession(fastDraft)
            assertEquals(null, fastSession.prepareWithRemote())
            assertEquals(null, do_.linux.lindo.core.compose.LocalComposerDrafts.sequence("reply_tester", "topic_3282537"))
            fastSession.update(fastDraft.copy(raw = "快速回复不落云端草稿"))
            val pubOut = fastSession.publish {
                LinuxDoRepository.createPost(topicId = 3282537, raw = "快速回复不落云端草稿", draftKey = "topic_3282537")
            }
            assertTrue(pubOut != null)
            kotlinx.coroutines.delay(80L)
            assertTrue(
                draftHttpLog.none { it.startsWith("DELETE ") },
                "Fast reply without server draft must NEVER fire redundant DELETE /drafts/?sequence=0: $draftHttpLog"
            )

            // Conversely, if sync() DID save to cloud using cached empty sequence 0, publish() cleans it up without extra pre-sync GET
            draftHttpLog.clear()
            val syncedSession = do_.linux.lindo.core.compose.ComposerDraftSession(fastDraft)
            assertEquals(null, syncedSession.prepareWithRemote())
            syncedSession.update(fastDraft.copy(raw = "已同步云端的草稿"))
            assertTrue(syncedSession.sync())
            assertEquals(
                listOf("GET https://linux.do/drafts/topic_3282537.json", "POST https://linux.do/drafts.json"),
                draftHttpLog.toList(),
                "sync() after prepareWithRemote() must reuse knownEmptyServerSequence without duplicate GET"
            )

            // 5b. Typing while prepareWithRemote() is in flight and server returns draft=null must NOT stamp sequence=0 onto saved local draft
            draftHttpLog.clear()
            do_.linux.lindo.core.compose.LocalComposerDrafts.clearAll()
            val raceSession = do_.linux.lindo.core.compose.ComposerDraftSession(fastDraft)
            raceSession.update(fastDraft.copy(raw = "边加载边输入的回复"))
            assertEquals(null, raceSession.prepareWithRemote())
            assertEquals(null, raceSession.savedSequence)
            val persistedLocal = do_.linux.lindo.core.compose.LocalComposerDrafts.get("reply_tester", "topic_3282537")
            assertTrue(persistedLocal != null && persistedLocal.sequence == null)
            assertFalse(persistedLocal!!.toCloudItem().sequenceKnown)
            draftHttpLog.clear()
            val reopenedSession = do_.linux.lindo.core.compose.ComposerDraftSession(persistedLocal)
            assertFalse(reopenedSession.existsOnServer)
            val reopenedPub = reopenedSession.publish {
                LinuxDoRepository.createPost(topicId = 3282537, raw = persistedLocal.raw, draftKey = "topic_3282537")
            }
            assertTrue(reopenedPub != null)
            kotlinx.coroutines.delay(80L)
            assertTrue(
                draftHttpLog.none { it.startsWith("DELETE ") },
                "Reopened unsynced local draft must NEVER fire DELETE /drafts/?sequence=0: $draftHttpLog"
            )

            // 6. Android platformHandlesChallengeAndRateLimit=true still tracks background write challenges & pauses mark-read storm, plus createPostBoost Referer
            val capturedBoostHeaders = mutableMapOf<String, String>()
            var bgMarkReadHits = 0
            UserApiKeyAuthManager.webViewHttpExecutor = { url, method, _, headers ->
                when {
                    url.contains("/boosts.json") -> {
                        capturedBoostHeaders.putAll(headers)
                        200 to """{"boost":{"id":77,"raw":"赞"}}"""
                    }
                    url.contains("/notifications/mark-read.json") && method.equals("PUT", true) -> {
                        bgMarkReadHits += 1
                        403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html><title>Just a moment...</title></html>"
                    }
                    else -> 200 to "{}"
                }
            }
            val boostOk = LinuxDoRepository.createPostBoost(
                postId = 25561252,
                raw = "赞",
                refererUrl = "https://linux.do/t/topic/3284000/5"
            )
            assertTrue(boostOk.ok)
            assertEquals("https://linux.do/t/topic/3284000/5", capturedBoostHeaders["Referer"])

            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_user; cf_clearance=cf_bg_stale", verified = true)
            LinuxDoRepository.markSingleNotificationRead(501)
            assertFalse(CfClearanceAuthority.isChallenged("cf_bg_stale"))
            LinuxDoRepository.markSingleNotificationRead(502)
            assertTrue(
                CfClearanceAuthority.isChallenged("cf_bg_stale"),
                "Android platformHandlesChallengeAndRateLimit=true must still falsify stale clearance on 2nd background write 403"
            )
            val hitsBeforeDrain = bgMarkReadHits
            LinuxDoRepository.acknowledgeNotificationRead(503)
            LinuxDoRepository.drainPendingNotificationReadsAsync()
            kotlinx.coroutines.delay(80L)
            assertEquals(
                hitsBeforeDrain,
                bgMarkReadHits,
                "Pending notification mark-read drain must pause while background write challenge is unresolved"
            )

        } finally {
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            UserApiKeyAuthManager.requireBrowserTransportOnly = prevBrowserOnly
            UserApiKeyAuthManager.logout()
            do_.linux.lindo.core.compose.LocalComposerDrafts.clearAll()
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun t16_v1124_rotatedProbe429Adoption_snoozeUiClear_connectCacheFirst_and_cf429Backoff() = runBlocking {
        val classifier = Cf429AdaptiveClassifier()
        assertEquals(30_000L, classifier.challengeBackoff(10_000L))
        assertEquals(27_400L, classifier.challengeBackoff(12_600L))

        // 2. ManualForceRefreshPolicy.evaluateRotatedXhrProbe never blacklists 429 or 5xx (even with cf-mitigated: challenge)
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.TRANSIENT_ABORT_RETRYABLE,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 429,
                challenged = true,
                candidateRotated = true,
                candidatePostChallengeNavs = 1,
                transientRetryCount = 0,
                maxTransientRetries = 1
            )
        )
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.ADOPT_ROTATED_UNDER_RATE_LIMIT,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 429,
                challenged = true,
                candidateRotated = true,
                candidatePostChallengeNavs = 1,
                transientRetryCount = 1,
                maxTransientRetries = 1
            )
        )
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.REJECT_DO_NOT_REPOLL,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 429,
                challenged = true,
                candidateRotated = true,
                candidatePostChallengeNavs = 0,
                transientRetryCount = 1,
                maxTransientRetries = 1
            )
        )
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.TRANSIENT_ABORT_RETRYABLE,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 502,
                challenged = false,
                candidateRotated = true,
                candidatePostChallengeNavs = 1,
                transientRetryCount = 0,
                maxTransientRetries = 1
            )
        )
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.REJECT_DO_NOT_REPOLL,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 502,
                challenged = false,
                candidateRotated = true,
                candidatePostChallengeNavs = 1,
                transientRetryCount = 1,
                maxTransientRetries = 1
            )
        )
        assertEquals(
            do_.linux.lindo.core.network.RotatedXhrProbeOutcome.REJECT_MARK_CHALLENGED,
            ManualForceRefreshPolicy.evaluateRotatedXhrProbe(
                status = 403,
                challenged = true,
                candidateRotated = true,
                candidatePostChallengeNavs = 1,
                transientRetryCount = 0,
                maxTransientRetries = 1
            )
        )

        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevConnectFetcher = UserApiKeyAuthManager.webViewConnectHtmlFetcher
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val prevBrowserOnly = UserApiKeyAuthManager.requireBrowserTransportOnly
        try {
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.recordWebSessionLogin(
                username = "jedilus",
                displayName = "Jedilus",
                avatarUrl = "",
                trustLevel = 3,
                userId = 42
            )
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=tok_user; cf_clearance=cf_v1124_healthy", verified = true)
            LinuxDoRepository.updateCsrfToken("csrf_v1124")

            // 3. Background 429 rate-limit hits must NEVER falsify/poison healthy cf_clearance
            var httpCalls = 0
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                httpCalls += 1
                if (url.contains("/notifications/mark-read")) {
                    429 to "${CF_MITIGATED_CHALLENGE_PREFIX}<!doctype html><title>Just a moment...</title>"
                } else {
                    200 to """{"topic_list":{"topics":[]}}"""
                }
            }
            LinuxDoRepository.markSingleNotificationRead(701)
            LinuxDoRepository.markSingleNotificationRead(702)
            assertFalse(
                CfClearanceAuthority.isChallenged("cf_v1124_healthy"),
                "429 rate-limit must never blacklist a healthy incumbent cf_clearance"
            )
            assertTrue(CfClearanceAuthority.hasHealthyIncumbent())

            // 4. Foreground healthy 200 OK must clear verifyAttentionNeeded & verifyPillVisible even while snooze timer is active
            NetworkPolicyEngine.recordUserDismissedVerify()
            NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
            do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible = true
            assertTrue(NetworkPolicyEngine.isProactiveVerifySnoozed())
            assertTrue(NetworkPolicyEngine.verifyAttentionNeeded)
            assertTrue(do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible)

            LinuxDoRepository.fetchTopics("latest.json", page = 0)
            assertTrue(
                NetworkPolicyEngine.isProactiveVerifySnoozed(),
                "Snooze timer against automatic modal popups should remain intact"
            )
            assertFalse(
                NetworkPolicyEngine.verifyAttentionNeeded,
                "Healthy 200 OK foreground response must clear stale verifyAttentionNeeded"
            )
            assertFalse(
                do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible,
                "Healthy 200 OK foreground response must hide stuck 需安全确认 pill"
            )

            // 5. ConnectReportCache hit returns with 0 resolveProfileOnce() network requests when connect fetcher returns null
            val cachedReport = do_.linux.lindo.core.connect.ConnectTrustLevelReport(
                title = "信任等级 3 要求",
                subtitle = "过去 100 天内",
                statusBadgeText = "符合",
                isQualified = true,
                timePeriodDays = 100,
                daysVisited = 68,
                topicsEntered = 520,
                postsRead = 21000,
                topicsRepliedTo = 25,
                likesGiven = 45,
                likesReceived = 32,
                likesReceivedDays = 10,
                likesReceivedUsers = 8,
                metrics = listOf(
                    do_.linux.lindo.core.connect.ConnectMetricItem(
                        label = "访问天数",
                        currentValue = 68,
                        targetValue = 50,
                        displayCurrent = "68",
                        displayTarget = "50",
                        isMet = true,
                        kind = do_.linux.lindo.core.connect.ConnectMetricKind.RING
                    )
                ),
                isLiveConnectData = true
            )
            do_.linux.lindo.core.connect.ConnectReportCache.put("jedilus", cachedReport)
            UserApiKeyAuthManager.webViewConnectHtmlFetcher = { _: Boolean -> null }
            val callsBeforeConnect = httpCalls
            val report = LinuxDoRepository.fetchConnectTrustLevelReport(allowInteractiveEscalation = false)
            assertEquals(true, report.isLiveConnectData)
            assertEquals(68, report.daysVisited)
            assertEquals(
                callsBeforeConnect,
                httpCalls,
                "ConnectReportCache hit must return immediately with 0 resolveProfileOnce() HTTP requests"
            )
        } finally {
            do_.linux.lindo.core.connect.ConnectReportCache.clearAll()
            UserApiKeyAuthManager.webViewConnectHtmlFetcher = prevConnectFetcher
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            UserApiKeyAuthManager.requireBrowserTransportOnly = prevBrowserOnly
            UserApiKeyAuthManager.logout()
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }

    @Test
    fun t26_verificationModalSurface_responsiveMetricsAndThemeTokens() {
        // Phone portrait (compact default): spacious 460dp card fits Turnstile without clipping or manual expand
        assertEquals(460f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 820f, expanded = false))
        assertEquals(460f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 640f, expanded = false))
        // Short split-screen / landscape clamps cleanly with vertical breathing room and never goes negative
        assertEquals(328f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 360f, expanded = false))
        assertEquals(0f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 16f, expanded = false))
        // Expanded mode stays capped on large screens (foldables / tablets) instead of stretching to 1000dp+
        assertEquals(680f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 820f, expanded = true))
        assertEquals(680f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 1200f, expanded = true))
        assertEquals(344f, do_.linux.lindo.ui.computeVerificationCardHeightDp(maxHeightDp = 360f, expanded = true))

        // Horizontal insets & corner radius adapt across narrow phones (360dp), standard phones, split-screen, and tablets
        assertEquals(0f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(320f))
        assertEquals(0f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(320f))
        assertEquals(0f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(344f))
        assertEquals(0f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(344f))
        assertEquals(4f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(352f))
        assertEquals(12f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(352f))
        assertEquals(8f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(360f))
        assertEquals(16f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(360f))
        assertEquals(16f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(392f))
        assertEquals(16f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(392f))
        assertEquals(16f, do_.linux.lindo.ui.computeVerificationCardHorizontalInsetDp(840f))
        assertEquals(16f, do_.linux.lindo.ui.computeVerificationCardCornerRadiusDp(840f))
        assertEquals(460f, do_.linux.lindo.ui.VERIFICATION_CARD_MAX_WIDTH_DP)

        // Unified modal surface color uses elevatedCardSurface for verification so dark card contrasts with dark canvas
        val darkPalette = do_.linux.lindo.ui.buildLinDoPalette(isDark = true)
        val lightPalette = do_.linux.lindo.ui.buildLinDoPalette(isDark = false)
        assertEquals(darkPalette.elevatedCardSurface, do_.linux.lindo.ui.verificationModalSurfaceColor(darkPalette, verification = true))
        assertNotEquals(darkPalette.canvas, do_.linux.lindo.ui.verificationModalSurfaceColor(darkPalette, verification = true))
        assertEquals(darkPalette.cardSurface, do_.linux.lindo.ui.verificationModalSurfaceColor(darkPalette, verification = false))
        assertEquals(lightPalette.elevatedCardSurface, do_.linux.lindo.ui.verificationModalSurfaceColor(lightPalette, verification = true))
        assertEquals(lightPalette.cardSurface, do_.linux.lindo.ui.verificationModalSurfaceColor(lightPalette, verification = false))
    }

    @Test
    fun t27_tokenBucketShrinksBurstAfter429_and_writeChallengePreservesVerifyAcrossGet200_and_chatUploadType() = runBlocking {
        // 1. AdaptiveTokenBucket shrinks burst allowance proportionally after 429s so post-backoff bursts are paced
        val bucket = AdaptiveTokenBucket(initialRate = 2.0, minRate = 0.5, maxRate = 2.0, maxBurst = 6.0)
        assertEquals(6.0, bucket.currentMaxBurst())
        bucket.onTrue429(nowMs = 1_000L)
        assertTrue(bucket.currentMaxBurst() < 4.0, "1st 429 must shrink effective burst below 4, got ${bucket.currentMaxBurst()}")
        bucket.onTrue429(nowMs = 2_000L)
        assertEquals(2.0, bucket.currentMaxBurst(), "Repeated 429 must clamp effective burst down to 2.0")
        // After 60s idle refill, only 2 requests go through immediately and the 3rd must be paced (>0ms)
        assertEquals(0L, bucket.reserveDelayMs(nowMs = 62_000L))
        assertEquals(0L, bucket.reserveDelayMs(nowMs = 62_000L))
        assertTrue(bucket.reserveDelayMs(nowMs = 62_000L) > 0L, "3rd immediate burst request after 429s must be paced")

        // 2. Foreground GET 200 must NOT wipe verifyAttentionNeeded while a foreground write 403 challenge is unresolved
        val prevExec = UserApiKeyAuthManager.webViewHttpExecutor
        val prevUpload = PlatformMediaPicker.webViewBinaryUploadExecutor
        val prevPlatformHandles = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val prevBrowserOnly = UserApiKeyAuthManager.requireBrowserTransportOnly
        try {
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.restorePersistedSession(
                AuthenticatedUserProfile(userId = 1, username = "alice", displayName = "Alice"),
                null,
                "_t=valid_tok; cf_clearance=cf_expired_8h"
            )
            CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=valid_tok; cf_clearance=cf_expired_8h")
            CfClearanceAuthority.noteChallenged("cf_expired_8h")
            NetworkPolicyEngine.noteForegroundWriteChallenge()
            NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
            do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible = true

            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                if (url.contains("/chat/api/channels/")) {
                    200 to """{"messages":[]}"""
                } else {
                    200 to """{"success":"OK","message_id":9}"""
                }
            }
            LinuxDoRepository.fetchChatHistory("alice", 7, null)
            assertTrue(
                NetworkPolicyEngine.verifyAttentionNeeded,
                "GET 200 chat refresh must NOT clear verifyAttentionNeeded while cf_clearance is 403-challenged"
            )
            assertTrue(
                do_.linux.lindo.ui.PlatformSessionRecovery.verifyPillVisible,
                "GET 200 chat refresh must NOT hide verifyPillVisible while write 403 challenge is unresolved"
            )

            // 3. uploadChatFile propagates ActiveUploadTypeContext("chat-composer")
            var observedUploadType: String? = null
            PlatformMediaPicker.webViewBinaryUploadExecutor = { _, _, _ ->
                observedUploadType = kotlin.coroutines.coroutineContext[do_.linux.lindo.core.network.ActiveUploadTypeContext]?.uploadType
                200 to """{"id":88,"original_filename":"shot.png","short_path":"/uploads/short-url/xyz","width":100,"height":80}"""
            }
            val uploaded = LinuxDoRepository.uploadChatFile("alice", 7, "shot.png", "image/png", byteArrayOf(1, 2, 3))
            assertEquals("chat-composer", observedUploadType)
            assertEquals("https://linux.do/uploads/short-url/xyz", uploaded.url)
            assertTrue(uploaded.image)

            // 4. Completing verification (or a succeeding write) clears the pending write challenge and attention UI
            NetworkPolicyEngine.clearVerifyAttentionAndSnooze()
            assertFalse(NetworkPolicyEngine.hasUnresolvedForegroundWriteChallenge())
            assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
        } finally {
            PlatformMediaPicker.webViewBinaryUploadExecutor = prevUpload
            UserApiKeyAuthManager.webViewHttpExecutor = prevExec
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = prevPlatformHandles
            UserApiKeyAuthManager.requireBrowserTransportOnly = prevBrowserOnly
            UserApiKeyAuthManager.logout()
            NetworkPolicyEngine.resetForTesting()
            CfClearanceAuthority.reset()
            CookieSentinel.clearAll()
        }
    }
}
