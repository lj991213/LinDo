package do_.linux.lindo.core.network

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import do_.linux.lindo.core.runUiSafeStateWrite
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.math.max
import kotlin.math.min

/**
 * 4 档单调渐进式过盾打扰等级（与 PC Rust `VerifyPresentation` 完全同构）：
 * `SILENT(0) < PILL(1) < BLOCKING(2) < MANUAL(3)` — 并发合流只能升舱、绝不降级。
 */
enum class VerifyPresentation(val level: Int) {
    /** 后台静默预热 / 临期无感续期：绝不展示任何 UI，遇人工验证主动放弃且不计失败。 */
    SILENT(0),
    /** 轻量非侵入进度胶囊：后台验证超过 2s 仍未结束时浮现，点击可主动升舱展开验证面板。 */
    PILL(1),
    /** 前台等待态：先同实例隐身加载 `/challenge`，仅当 Turnstile 触发 `interactiveBegin` 或超时才原位升舱弹窗。 */
    BLOCKING(2),
    /** 用户手动点击验证：绕过一切自动冷却，直接展开验证面板。 */
    MANUAL(3);

    fun allowsPillUi(): Boolean = level >= PILL.level
    fun allowsPanelUi(): Boolean = level >= BLOCKING.level

    companion object {
        fun fromLevel(level: Int): VerifyPresentation = entries.firstOrNull { it.level == level } ?: MANUAL
    }
}

data class VerifyOutcome(
    val passed: Boolean,
    val round: Long,
    val ineffectiveBlocked: Boolean = false,
    val cooldownRemainMs: Long = 0L
)

data class VerifyHealthSnapshot(
    val active: Boolean = false,
    val round: Long = 0L,
    val consecutiveFailures: Int = 0,
    val cooldownRemainMs: Long = 0L,
    val cooldownIsIneffective: Boolean = false,
    val silentBackoffRemainMs: Long = 0L,
    val lastPassedAgeSecs: Long? = null
)

sealed interface VerifyJoin {
    class Leader(
        val round: Long,
        private val presentationAtom: AtomicInteger,
        val onEscalated: MutableList<(VerifyPresentation) -> Unit> = mutableListOf()
    ) : VerifyJoin {
        fun currentPresentation(): VerifyPresentation = VerifyPresentation.fromLevel(presentationAtom.get())
    }

    class Follower(
        val round: Long,
        val deferred: CompletableDeferred<VerifyOutcome>
    ) : VerifyJoin

    data class RecentPass(val round: Long) : VerifyJoin

    data class BlockedByCooldown(
        val remainMs: Long,
        val ineffective: Boolean
    ) : VerifyJoin
}

/**
 * 权威单飞过盾协调器（对齐 PC Rust `VerifyCoordinator`）：
 * - 单飞合流 + 4 档单调升舱；
 * - 轮次号（round）去重记失败（并发 N 个请求同轮失败仅记 1 次）；
 * - 连续 3 轮失败进入 30s 冷却；
 * - 同一轮通过后重试仍被拦截，暂停自动验证 60s；
 * - 静默验证失败仅 45s 静默退避，绝不计入用户失败；
 * - `MANUAL` 手动点击绕过所有自动冷却。
 */
class VerifyCoordinator {
    companion object {
        const val MAX_FAILURES_BEFORE_COOLDOWN = 3
        const val FAILURE_COOLDOWN_MS = 30_000L
        const val INEFFECTIVE_COOLDOWN_MS = 60_000L
        const val SILENT_BACKOFF_MS = 45_000L
        const val RECENT_PASS_COALESCE_MS = 8_000L
        const val REPLY_PROMPT_QUIET_MS = 5L * 60_000L
        const val PILL_DELAY_MS = 2_000L
    }

    private class ActiveFlight(
        val round: Long,
        val presentation: AtomicInteger,
        val deferred: CompletableDeferred<VerifyOutcome>,
        val listeners: MutableList<(VerifyPresentation) -> Unit> = mutableListOf()
    )

    private var round: Long = 0L
    private var active: ActiveFlight? = null
    private var consecutiveFailures: Int = 0
    private var failureCountedRound: Long? = null
    private var cooldownUntilMs: Long = 0L
    private var cooldownIsIneffective: Boolean = false
    private var silentBackoffUntilMs: Long = 0L
    private var lastPassedRound: Long = 0L
    private var lastPassedAtMs: Long = 0L
    private var replyPromptQuietUntilMs: Long = 0L
    private var unresolvedIneffectiveClearance: Boolean = false

    @Synchronized
    fun isActive(): Boolean = active != null

    @Synchronized
    fun currentRound(): Long = round

    @Synchronized
    fun lastPassedRound(): Long = lastPassedRound

    /** Controls the automatic prompt only. The caller still returns the site's challenge to the composer. */
    @Synchronized
    fun recentPassRoundForReply(nowMs: Long = System.currentTimeMillis()): Long? =
        lastPassedRound.takeIf { it > 0L && nowMs < replyPromptQuietUntilMs }

    @Synchronized
    fun hasUnresolvedIneffectiveClearance(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (cooldownUntilMs > 0L && nowMs >= cooldownUntilMs) {
            cooldownUntilMs = 0L
            cooldownIsIneffective = false
            unresolvedIneffectiveClearance = false
            consecutiveFailures = 0
            failureCountedRound = null
        }
        return unresolvedIneffectiveClearance || (cooldownIsIneffective && cooldownUntilMs > nowMs)
    }

    @Synchronized
    fun isInCooldown(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (cooldownUntilMs > 0L && nowMs >= cooldownUntilMs) {
            cooldownUntilMs = 0L
            cooldownIsIneffective = false
            unresolvedIneffectiveClearance = false
            consecutiveFailures = 0
            failureCountedRound = null
            return false
        }
        return cooldownUntilMs > nowMs
    }

    /**
     * 用户主动触发手动验证：立即清除自动冷却与上次通过合并窗，确保随时可打开验证。
     */
    @Synchronized
    fun clearCooldownForManualVerify() {
        consecutiveFailures = 0
        failureCountedRound = null
        cooldownUntilMs = 0L
        cooldownIsIneffective = false
        silentBackoffUntilMs = 0L
        unresolvedIneffectiveClearance = false
        lastPassedAtMs = 0L
    }

    /**
     * 记录独立手动验证面板完成（非 `joinOrStart` 启动的场景）：
     * 使紧随其后的自动重刷请求若仍撞盾，能够识别刚完成过验证并直接转入 60s `INEFFECTIVE_COOLDOWN_MS`，杜绝关窗瞬间二次弹窗。
     */
    @Synchronized
    fun recordManualVerifyCompleted(nowMs: Long = System.currentTimeMillis()): Long {
        consecutiveFailures = 0
        failureCountedRound = null
        cooldownUntilMs = 0L
        cooldownIsIneffective = false
        silentBackoffUntilMs = 0L
        unresolvedIneffectiveClearance = false
        if (active == null) {
            round += 1L
            lastPassedRound = round
            lastPassedAtMs = nowMs
            replyPromptQuietUntilMs = nowMs + REPLY_PROMPT_QUIET_MS
        }
        return lastPassedRound
    }

    /**
     * 若当前已有验证轮次在进行中，
     * 前台业务请求在此排队等待本轮验证结束并自动升级展示等级，避免带着旧票据并发撞盾。
     */
    suspend fun awaitActiveFlightIfAny(upgradeTo: VerifyPresentation? = null): VerifyOutcome? {
        val deferred = synchronized(this) {
            val currentFlight = active ?: return null
            if (upgradeTo != null) {
                val prev = currentFlight.presentation.getAndAccumulate(upgradeTo.level) { a, b -> max(a, b) }
                if (upgradeTo.level > prev) {
                    val upgraded = VerifyPresentation.fromLevel(upgradeTo.level)
                    currentFlight.listeners.forEach { runCatching { it(upgraded) } }
                }
            }
            currentFlight.deferred
        }
        return runCatching { deferred.await() }.getOrNull()
    }

    @Synchronized
    fun joinOrStart(
        requested: VerifyPresentation,
        nowMs: Long = System.currentTimeMillis(),
        isPostPassReplay: Boolean = false
    ): VerifyJoin {
        val currentFlight = active
        if (currentFlight != null) {
            val prev = currentFlight.presentation.getAndAccumulate(requested.level) { a, b -> max(a, b) }
            if (requested.level > prev) {
                val upgraded = VerifyPresentation.fromLevel(requested.level)
                currentFlight.listeners.forEach { runCatching { it(upgraded) } }
            }
            return VerifyJoin.Follower(currentFlight.round, currentFlight.deferred)
        }

        if (cooldownUntilMs > 0L && nowMs >= cooldownUntilMs) {
            cooldownUntilMs = 0L
            cooldownIsIneffective = false
            unresolvedIneffectiveClearance = false
            consecutiveFailures = 0
            failureCountedRound = null
        }
        if (silentBackoffUntilMs > 0L && nowMs >= silentBackoffUntilMs) {
            silentBackoffUntilMs = 0L
        }

        if (requested != VerifyPresentation.MANUAL) {
            if (cooldownUntilMs > nowMs) {
                return VerifyJoin.BlockedByCooldown(
                    remainMs = cooldownUntilMs - nowMs,
                    ineffective = cooldownIsIneffective
                )
            }
            if (requested == VerifyPresentation.SILENT && silentBackoffUntilMs > nowMs) {
                return VerifyJoin.BlockedByCooldown(
                    remainMs = silentBackoffUntilMs - nowMs,
                    ineffective = false
                )
            }
            if (!isPostPassReplay && lastPassedAtMs > 0L && (nowMs - lastPassedAtMs) <= RECENT_PASS_COALESCE_MS) {
                return VerifyJoin.RecentPass(lastPassedRound)
            }
        }

        round += 1L
        val r = round
        val pres = AtomicInteger(requested.level)
        val deferred = CompletableDeferred<VerifyOutcome>()
        val flight = ActiveFlight(r, pres, deferred)
        active = flight
        return VerifyJoin.Leader(r, pres, flight.listeners)
    }

    @Synchronized
    fun finishFlight(
        round: Long,
        passed: Boolean,
        finalPresentation: VerifyPresentation,
        nowMs: Long = System.currentTimeMillis(),
        abandoned: Boolean = false
    ): VerifyOutcome {
        val flight = active?.takeIf { it.round == round } ?: return VerifyOutcome(false, round)
        active = null

        if (!passed && abandoned) {
            // 被动中止（App 切后台 / WebView 被系统回收 / 交棒给前台验证面板）不是一次真实失败：
            // 绝不计失败、也不进入 45s 静默退避，否则用户回到前台后的第一次真实挑战将无法静默续期。
        } else if (passed) {
            consecutiveFailures = 0
            failureCountedRound = null
            cooldownUntilMs = 0L
            cooldownIsIneffective = false
            silentBackoffUntilMs = 0L
            lastPassedRound = round
            lastPassedAtMs = nowMs
            replyPromptQuietUntilMs = nowMs + REPLY_PROMPT_QUIET_MS
        } else if (finalPresentation == VerifyPresentation.SILENT) {
            silentBackoffUntilMs = nowMs + SILENT_BACKOFF_MS
        } else {
            recordRoundFailureLocked(round, nowMs)
        }

        val remain = (cooldownUntilMs - nowMs).coerceAtLeast(0L)
        val outcome = VerifyOutcome(
            passed = passed,
            round = round,
            ineffectiveBlocked = cooldownIsIneffective && remain > 0L,
            cooldownRemainMs = remain
        )
        flight.deferred.complete(outcome)
        return outcome
    }

    @Synchronized
    fun recordRoundFailure(round: Long?, nowMs: Long = System.currentTimeMillis()): Long {
        recordRoundFailureLocked(round, nowMs)
        return (cooldownUntilMs - nowMs).coerceAtLeast(0L)
    }

    private fun recordRoundFailureLocked(round: Long?, nowMs: Long) {
        if (round != null) {
            if (failureCountedRound == round) return
            failureCountedRound = round
        }
        consecutiveFailures += 1
        if (consecutiveFailures >= MAX_FAILURES_BEFORE_COOLDOWN) {
            cooldownUntilMs = nowMs + FAILURE_COOLDOWN_MS
            cooldownIsIneffective = false
        }
    }

    @Synchronized
    fun recordIneffectiveClearance(round: Long, nowMs: Long = System.currentTimeMillis()): Long {
        if (round == this.round && round == lastPassedRound && lastPassedAtMs > 0L) {
            unresolvedIneffectiveClearance = true
            failureCountedRound = round
            consecutiveFailures = MAX_FAILURES_BEFORE_COOLDOWN
            cooldownUntilMs = nowMs + INEFFECTIVE_COOLDOWN_MS
            cooldownIsIneffective = true
            lastPassedAtMs = 0L
        }
        return (cooldownUntilMs - nowMs).coerceAtLeast(0L)
    }

    @Synchronized
    fun resetOnHealthyResponse() {
        consecutiveFailures = 0
        failureCountedRound = null
        cooldownUntilMs = 0L
        cooldownIsIneffective = false
        silentBackoffUntilMs = 0L
        unresolvedIneffectiveClearance = false
    }

    @Synchronized
    fun resetOnSessionChange(otpStartPassedRound: Long? = null) {
        resetOnHealthyResponse()
        lastPassedAtMs = 0L
        // An OTP request can finish a verification immediately before it establishes this session.
        if (otpStartPassedRound == null || lastPassedRound <= otpStartPassedRound) replyPromptQuietUntilMs = 0L
    }

    @Synchronized
    fun resetForTesting() {
        active?.deferred?.cancel()
        active = null
        round = 0L
        lastPassedRound = 0L
        resetOnSessionChange()
    }

    @Synchronized
    fun snapshot(nowMs: Long = System.currentTimeMillis()): VerifyHealthSnapshot = VerifyHealthSnapshot(
        active = active != null,
        round = round,
        consecutiveFailures = consecutiveFailures,
        cooldownRemainMs = (cooldownUntilMs - nowMs).coerceAtLeast(0L),
        cooldownIsIneffective = cooldownIsIneffective && cooldownUntilMs > nowMs,
        silentBackoffRemainMs = (silentBackoffUntilMs - nowMs).coerceAtLeast(0L),
        lastPassedAgeSecs = if (lastPassedAtMs > 0L) ((nowMs - lastPassedAtMs).coerceAtLeast(0L)) / 1000L else null
    )
}

sealed interface ForegroundChallenge429Action {
    data object Ignore : ForegroundChallenge429Action
    data class Backoff(val remainingMs: Long) : ForegroundChallenge429Action
}

internal fun challengeReadKey(generation: Long, method: String, url: String): String {
    // Visit tracking is optional on refresh. Keep the actual topic, floor and filters.
    val target = if (url.startsWith("https://linux.do/t/") && "track_visit=" in url) {
        val query = url.substringAfter('?', "").split('&').filterNot { it.startsWith("track_visit=") }
        url.substringBefore('?') + if (query.isEmpty()) "" else query.joinToString("&", prefix = "?")
    } else url
    return java.security.MessageDigest.getInstance("SHA-256")
        .digest("$generation|${method.uppercase()}|$target".toByteArray(Charsets.UTF_8))
        .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
}

class Cf429AdaptiveClassifier {
    private var consecutiveHits = 0
    private var sessionHits = 0
    private var backoffUntilMs = 0L
    private var operation: String? = null
    private var manualUntil = 0L
    private var earlyRetryUsed = false

    @Synchronized
    fun markManualRetry(nowMs: Long = System.currentTimeMillis()) {
        if (operation != null) manualUntil = nowMs + 5_000L
    }

    @Synchronized
    fun consumeRetry(target: String?, nowMs: Long = System.currentTimeMillis()): Boolean {
        if (target == null || target != operation || nowMs >= manualUntil) return false
        if (nowMs < backoffUntilMs && earlyRetryUsed) return false
        earlyRetryUsed = nowMs < backoffUntilMs
        manualUntil = 0L
        return true
    }

    @Synchronized
    fun challengeBackoff(nowMs: Long, target: String? = "default", manual: Boolean = true): Long {
        // Track every real server challenge-429 in the current unverified round (including retries
        // inside an active backoff window or hits across different endpoints) so stale cf_clearance
        // tickets are marked challenged by hit #2 instead of looping forever at consecutiveHits=1.
        sessionHits++
        if (nowMs >= backoffUntilMs) {
            val repeat = manual && target != null && target == operation
            operation = target
            manualUntil = 0L
            earlyRetryUsed = false
            if (!repeat) consecutiveHits = 0
            val wait = if (repeat) REPEAT_BACKOFF_MS else FIRST_BACKOFF_MS
            backoffUntilMs = nowMs + wait
            consecutiveHits++
        }
        return backoffUntilMs - nowMs
    }

    @Synchronized
    fun currentConsecutiveHits(): Int = consecutiveHits

    @Synchronized
    fun totalHitsSinceReset(): Int = sessionHits

    @Synchronized
    fun backoffRemainingMs(nowMs: Long = System.currentTimeMillis()): Long =
        (backoffUntilMs - nowMs).coerceAtLeast(0L)

    @Synchronized
    fun isBackingOff(nowMs: Long = System.currentTimeMillis()): Boolean = nowMs < backoffUntilMs

    @Synchronized
    fun confirm(target: String?, nowMs: Long = System.currentTimeMillis(), manualRetry: Boolean = false): Boolean {
        if (operation != null && target != operation) return false
        if (nowMs < backoffUntilMs && !(manualRetry && target != null && target == operation)) return false
        reset()
        return true
    }

    @Synchronized
    fun hasPendingRead() = operation != null

    @Synchronized
    fun isPausedRead(target: String, nowMs: Long) = operation == target && nowMs < backoffUntilMs

    @Synchronized
    fun reset() {
        operation = null
        manualUntil = 0L
        earlyRetryUsed = false
        consecutiveHits = 0
        sessionHits = 0
        backoffUntilMs = 0L
    }

    private companion object {
        const val FIRST_BACKOFF_MS = 30_000L
        const val REPEAT_BACKOFF_MS = 60_000L
    }
}

/**
 * AIMD 自适应拥塞控制令牌桶（对齐 PC Rust `AdaptiveTokenBucket`）：
 * - 真 `429`：乘性降速 `×0.55` 并清空突发放行余额；
 * - 正常 `2xx`：加性恢复 `+0.12 req/s` 直至上限。
 */
class AdaptiveTokenBucket(
    private val initialRate: Double = 3.4,
    private val minRate: Double = 1.0,
    private val maxRate: Double = 4.2,
    private val maxBurst: Double = 4.5
) {
    private var rate: Double = initialRate.coerceIn(minRate, maxRate)
    private var tokens: Double = maxBurst
    private var lastRefillMs: Long = System.currentTimeMillis()
    private var total429Count: Int = 0

    @Synchronized
    fun currentRate(): Double = rate

    @Synchronized
    fun total429s(): Int = total429Count

    @Synchronized
    private fun effectiveBurst(): Double {
        if (total429Count == 0 || rate >= initialRate) return maxBurst
        val scaled = maxBurst * (rate / initialRate.coerceAtLeast(0.1))
        return max(2.0, min(maxBurst, scaled))
    }

    @Synchronized
    fun currentMaxBurst(): Double = effectiveBurst()

    @Synchronized
    fun reserveDelayMs(nowMs: Long = System.currentTimeMillis(), cost: Double = 1.0): Long {
        val elapsedSec = ((nowMs - lastRefillMs).coerceAtLeast(0L)) / 1000.0
        tokens = min(effectiveBurst(), tokens + elapsedSec * rate)
        lastRefillMs = nowMs
        tokens -= cost
        return if (tokens >= 0.0) {
            0L
        } else {
            val waitSec = (-tokens) / rate.coerceAtLeast(0.2)
            (waitSec * 1000.0).toLong().coerceIn(0L, 4_000L)
        }
    }

    @Synchronized
    fun onTrue429(nowMs: Long = System.currentTimeMillis()) {
        total429Count += 1
        rate = max(minRate, rate * 0.55)
        tokens = min(tokens, 0.0)
        lastRefillMs = nowMs
    }

    @Synchronized
    fun onSuccess2xx() {
        rate = min(maxRate, rate + 0.12)
    }

    @Synchronized
    fun reset() {
        rate = initialRate.coerceIn(minRate, maxRate)
        tokens = maxBurst
        lastRefillMs = System.currentTimeMillis()
        total429Count = 0
    }
}

/**
 * 精确滑动时间窗速率限制器（3s 滑窗最多 6 个请求）：
 * - 任意 3s 窗口内的前 6 个请求 0ms 零延迟直通，兼顾首屏/点帖秒开体感；
 * - 超出预算的请求按最早可用时间排队，避免等待结束后同时唤醒。
 */
class SlidingWindowPacer(
    private val maxPerWindow: Int = 6,
    private val windowMs: Long = 3_000L
) {
    private val scheduledDeparturesMs = ArrayDeque<Long>()
    private var nextQueuedSlotMs: Long? = null

    @Synchronized
    fun reserveDelayMs(nowMs: Long = System.currentTimeMillis()): Long {
        val cutoff = nowMs - windowMs
        while (scheduledDeparturesMs.isNotEmpty() && scheduledDeparturesMs.first() <= cutoff) {
            scheduledDeparturesMs.removeFirst()
        }
        val available = if (scheduledDeparturesMs.size >= maxPerWindow)
            scheduledDeparturesMs.removeFirst() + windowMs else nowMs
        // Equal timestamps expire together. Space only the queued tail, including
        // arrivals just as a delayed request wakes. Leave the idle burst intact.
        val departureAt = maxOf(nowMs, available, nextQueuedSlotMs ?: nowMs)
        nextQueuedSlotMs = if (departureAt > nowMs) departureAt + 100L else null
        scheduledDeparturesMs.addLast(departureAt)
        return departureAt - nowMs
    }

    @Synchronized
    fun reset() {
        scheduledDeparturesMs.clear()
        nextQueuedSlotMs = null
    }
}

/**
 * 无代理 `Native ECH` 直连专属平滑微节流器：
 * - 任意 6s 窗口内前 3 个请求 0ms 零延迟直通，保持首屏与正常看帖秒开体感；
 * - 连续快刷时从第 4 个请求起自动垫入至少 280ms 微间隔（封顶 1400ms），削平大陆直连打向单一 `-HKG` Anycast 边缘节点的瞬时毛刺；
 * - 代理 / VPN / `system_default`（`echActive == false`）下完全旁路（0ms）。
 */
class EchDirectMicroPacer(
    private val freeBurst: Int = 3,
    private val windowMs: Long = 6_000L,
    private val stepSpacingMs: Long = 280L,
    private val maxWaitMs: Long = 1_400L
) {
    private val scheduledDeparturesMs = ArrayDeque<Long>()

    @Synchronized
    fun reserveDelayMs(echActive: Boolean, nowMs: Long = System.currentTimeMillis()): Long {
        if (!echActive) return 0L
        val cutoff = nowMs - windowMs
        while (scheduledDeparturesMs.isNotEmpty() && scheduledDeparturesMs.first() <= cutoff) {
            scheduledDeparturesMs.removeFirst()
        }
        if (scheduledDeparturesMs.size < freeBurst) {
            scheduledDeparturesMs.addLast(nowMs)
            return 0L
        }
        val lastDep = scheduledDeparturesMs.lastOrNull() ?: nowMs
        val departureAt = min(nowMs + maxWaitMs, max(nowMs, lastDep + stepSpacingMs))
        scheduledDeparturesMs.addLast(departureAt)
        return departureAt - nowMs
    }

    @Synchronized
    fun reset() {
        scheduledDeparturesMs.clear()
    }
}

enum class RequestPriority(val weight: Int) {
    LOW(0),
    NORMAL(1),
    HIGH(2)
}

/**
 * 3 级优先级并发门控（含 4s Aging 防饥饿 + 后台配额上限，对齐 PC Rust `PriorityGate`）。
 */
class PriorityGate(
    private val maxInflight: Int = 4,
    private val maxLowInflight: Int = 1,
    private val agingBoostAfterMs: Long = 4_000L
) {
    private class Waiter(
        val seq: Long,
        val priority: RequestPriority,
        val enqueuedAtMs: Long,
        val deferred: CompletableDeferred<Permit>
    )

    inner class Permit internal constructor(private val isLow: Boolean) {
        private var released = false
        fun release() {
            synchronized(lock) {
                if (released) return
                released = true
                releasePermitLocked(isLow)
            }
        }
    }

    private val lock = Any()
    private val seqGen = AtomicLong(0L)
    private var inflight = 0
    private var lowInflight = 0
    private val waiters = mutableListOf<Waiter>()

    suspend fun acquire(priority: RequestPriority, nowMs: Long = System.currentTimeMillis()): Permit {
        val waiter: Waiter = synchronized(lock) {
            val isLow = priority == RequestPriority.LOW
            // A queue of LOW requests at its own cap cannot use a free foreground slot.
            val canEnter = inflight < maxInflight && (!isLow || lowInflight < maxLowInflight) &&
                (waiters.isEmpty() || pickNextEligibleIndexLocked(nowMs) < 0)
            if (canEnter) {
                inflight += 1
                if (isLow) lowInflight += 1
                return Permit(isLow)
            }
            val w = Waiter(seqGen.incrementAndGet(), priority, nowMs, CompletableDeferred())
            waiters.add(w)
            w
        }
        return try {
            waiter.deferred.await()
        } catch (cancelled: Throwable) {
            synchronized(lock) { waiters.remove(waiter) }
            if (waiter.deferred.isCompleted && !waiter.deferred.isCancelled) {
                runCatching {
                    @OptIn(ExperimentalCoroutinesApi::class)
                    waiter.deferred.getCompleted().release()
                }
            }
            throw cancelled
        }
    }

    private fun releasePermitLocked(wasLow: Boolean) {
        inflight = (inflight - 1).coerceAtLeast(0)
        if (wasLow) lowInflight = (lowInflight - 1).coerceAtLeast(0)
        val nowMs = System.currentTimeMillis()
        while (inflight < maxInflight && waiters.isNotEmpty()) {
            val eligibleIdx = pickNextEligibleIndexLocked(nowMs)
            if (eligibleIdx < 0) break
            val next = waiters.removeAt(eligibleIdx)
            if (next.deferred.isCancelled) continue
            val isLow = next.priority == RequestPriority.LOW
            inflight += 1
            if (isLow) lowInflight += 1
            if (!next.deferred.complete(Permit(isLow))) {
                inflight = (inflight - 1).coerceAtLeast(0)
                if (isLow) lowInflight = (lowInflight - 1).coerceAtLeast(0)
            }
        }
    }

    fun resetForTesting() {
        val toCancel: List<Waiter>
        synchronized(lock) {
            toCancel = waiters.toList()
            waiters.clear()
            inflight = 0
            lowInflight = 0
        }
        toCancel.forEach { it.deferred.cancel() }
    }

    private fun pickNextEligibleIndexLocked(nowMs: Long): Int {
        var bestIdx = -1
        var bestScore = Int.MIN_VALUE
        var bestSeq = Long.MAX_VALUE
        for (i in waiters.indices) {
            val w = waiters[i]
            if (w.priority == RequestPriority.LOW && lowInflight >= maxLowInflight) continue
            val aged = if ((nowMs - w.enqueuedAtMs) >= agingBoostAfterMs) 1 else 0
            val score = (w.priority.weight + aged).coerceAtMost(RequestPriority.HIGH.weight)
            if (score > bestScore || (score == bestScore && w.seq < bestSeq)) {
                bestScore = score
                bestSeq = w.seq
                bestIdx = i
            }
        }
        return bestIdx
    }
}

/**
 * 结构性重试预算（对齐 PC Rust `AttemptBudget`）：
 * 5xx / 网络瞬断仅允许幂等方法（GET/HEAD/OPTIONS）退避重放，严禁自动重放 POST/PUT/DELETE 导致重复发帖。
 */
class AttemptBudget(
    method: String,
    private val maxTransientRetries: Int = 2,
    private val maxCfReplays: Int = 1
) {
    val isIdempotent: Boolean = method.uppercase() in setOf("GET", "HEAD", "OPTIONS")
    private var transientUsed: Int = 0
    private var cfUsed: Int = 0

    fun canRetryTransient(): Boolean = isIdempotent && transientUsed < maxTransientRetries

    fun consumeTransient(): Boolean {
        if (!canRetryTransient()) return false
        transientUsed += 1
        return true
    }

    fun consumeCfReplay(): Boolean {
        if (cfUsed >= maxCfReplays) return false
        cfUsed += 1
        return true
    }
}

/**
 * 端到端逻辑总时限（对齐 PC Rust `CallDeadline`）：
 * 支持在 Cloudflare 人工验证交互期 `pause()` / `resume()` 挂起计时，防止刚勾完框请求就被误杀。
 */
class CallDeadline(
    private val budgetMs: Long,
    private val startedAtMs: Long = System.currentTimeMillis()
) {
    private var pausedAtMs: Long? = null
    private var pausedTotalMs: Long = 0L

    @Synchronized
    fun pause(nowMs: Long = System.currentTimeMillis()) {
        if (pausedAtMs == null) pausedAtMs = nowMs
    }

    @Synchronized
    fun resume(nowMs: Long = System.currentTimeMillis()) {
        val p = pausedAtMs ?: return
        pausedTotalMs += (nowMs - p).coerceAtLeast(0L)
        pausedAtMs = null
    }

    @Synchronized
    fun elapsedActiveMs(nowMs: Long = System.currentTimeMillis()): Long {
        val wall = (nowMs - startedAtMs).coerceAtLeast(0L)
        val livePause = pausedAtMs?.let { (nowMs - it).coerceAtLeast(0L) } ?: 0L
        return (wall - pausedTotalMs - livePause).coerceAtLeast(0L)
    }

    @Synchronized
    fun remainingMs(nowMs: Long = System.currentTimeMillis()): Long =
        (budgetMs - elapsedActiveMs(nowMs)).coerceAtLeast(0L)

    @Synchronized
    fun isExpired(nowMs: Long = System.currentTimeMillis()): Boolean =
        elapsedActiveMs(nowMs) >= budgetMs

    companion object {
        fun forRequest(isRead: Boolean, isBackground: Boolean, nowMs: Long = System.currentTimeMillis()): CallDeadline {
            val budget = when {
                isBackground -> 14_000L
                isRead -> 28_000L
                else -> 35_000L
            }
            return CallDeadline(budget, nowMs)
        }
    }
}

/**
 * 协程上下文传递的当前请求 `CallDeadline`：
 * 使平台层 `silentRevalidateChallenge` / `verifyInteractiveChallengeSession` 在等待安全验证完成期间
 * 自动调用 `pause()` / `resume()` 冻结外层调用时限，杜绝人工勾框刚通过外层请求却因预算耗尽被误杀。
 */
class ActiveCallDeadlineContext(
    val deadline: CallDeadline,
    val manualRetryKey: String? = null
) : AbstractCoroutineContextElement(ActiveCallDeadlineContext) {
    companion object Key : CoroutineContext.Key<ActiveCallDeadlineContext>
}

class ActiveUploadTypeContext(
    val uploadType: String
) : AbstractCoroutineContextElement(ActiveUploadTypeContext) {
    companion object Key : CoroutineContext.Key<ActiveUploadTypeContext>
}

/**
 * 协程级单次桥接调用边缘与凭据诊断收集槽（零并发串扰、零 ThreadLocal 跨挂起点丢失）：
 * 供平台 WebView 桥接回填真实 `cf-ray`、`server`、`Retry-After`、短指纹 `cfTag`、`_rt` 与 CSRF 来源。
 */
class BridgeCallDiagSink : AbstractCoroutineContextElement(BridgeCallDiagSink) {
    companion object Key : CoroutineContext.Key<BridgeCallDiagSink>

    @Volatile var targetDispatched: Boolean? = null
    @Volatile var challengeHeader: Boolean = false
    @Volatile var requestTag: String? = null
    @Volatile var responseSource: String? = null
    @Volatile var rateLimitReset: String? = null
    @Volatile var queueWaitMs: Long? = null
    @Volatile var readyWaitMs: Long? = null
    @Volatile var cfRay: String? = null
    @Volatile var server: String? = null
    @Volatile var retryAfter: String? = null
    @Volatile var cfTag: String? = null
    @Volatile var tTag: String? = null
    @Volatile var hasRt: Boolean? = null
    @Volatile var rtTag: String? = null
    @Volatile var loggedOutHeader: Boolean = false
    @Volatile var csrfMode: String? = null
    @Volatile var refPath: String? = null
    @Volatile var isBackground: Boolean? = null

    // HTML heuristics can also trigger the local classifier. Only a captured
    // response header can be reported as evidence from the server.
    internal fun challengeEvidence(): String =
        if (challengeHeader) "cfMitigated=challenge" else "challengeSource=client"

    fun formatCompactMeta(): String = buildList {
        cfTag?.takeIf { it.isNotBlank() }?.let { add("cf=$it") }
        tTag?.takeIf { it.isNotBlank() }?.let { add("t=$it") }
        hasRt?.let { add("rt=$it") }
        rtTag?.takeIf { it.isNotBlank() && it != "rt#none" }?.let { add("rtTag=$it") }
        if (loggedOutHeader) add("loggedOutHdr=true")
        csrfMode?.takeIf { it.isNotBlank() }?.let { add("csrf=$it") }
        requestTag?.let { add("request=$it") }
        add("source=${responseSource ?: "unknown"}")
        queueWaitMs?.let { add("bridgeQueueMs=$it") }
        readyWaitMs?.let { add("bridgeReadyMs=$it") }
        refPath?.takeIf { it.isNotBlank() }?.let { add("ref=$it") }
        isBackground?.let { add("bg=$it") }
        targetDispatched?.let { add("targetDispatched=$it") }
    }.joinToString(" ")
}

data class BackgroundChallengeDecision(
    val invalidateClearance: Boolean,
    val requestPrewarm: Boolean,
    val streak: Int,
    val writeStreak: Int
)

/**
 * 后台请求挑战实测证伪追踪器：
 * - 第 1 次后台撞盾且持有在位 `cf_clearance`：不毒化票据、不触发预热（防止瞬时毛刺引发死循环）；
 * - 连续 >= 2 次后台撞盾（如 VPN 后台切出口 IP 后，`GET` 仍放行但 `POST /topics/timings`、`PUT /notifications/mark-read.json` 持续 403）：
 *   立即证伪旧 IP 残留票据并触发单飞零 UI 预热，彻底终结长达数小时的 `hasCf=true, prewarm=false` 静默死锁；
 * - 注意：普通 `GET 2xx` 仅清零纯读抖动计数，绝不掩盖持续失败的后台写挑战计数（`consecutiveWriteHits` 仅在真实写 `2xx` 或新票据过盾后清零）。
 */
class BackgroundChallengeTracker(
    private val staleResetWindowMs: Long = 30L * 60L * 1000L,
    private val readWaveWindowMs: Long = 5_000L
) {
    private var readWaves: Int = 0
    private var lastReadWaveAtMs: Long = 0L
    private var consecutiveWriteHits: Int = 0
    private var telemetryHitsWithoutCf: Int = 0
    private var lastHitAtMs: Long = 0L

    @Synchronized
    fun onBackgroundChallenge(
        isWrite: Boolean,
        hasHealthyClearance: Boolean,
        nowMs: Long = System.currentTimeMillis(),
        isTelemetryPoll: Boolean = false
    ): BackgroundChallengeDecision {
        if (lastHitAtMs > 0L && (nowMs - lastHitAtMs) > staleResetWindowMs) {
            readWaves = 0
            lastReadWaveAtMs = 0L
            consecutiveWriteHits = 0
            telemetryHitsWithoutCf = 0
        }
        lastHitAtMs = nowMs
        // Telemetry polling (MessageBus / topic timings) fires automatically on a timer without user intent:
        // 1) Never poison an incumbent cf_clearance or inflate readWaves / consecutiveWriteHits;
        // 2) When cf_clearance is absent, trigger at most ONE prewarm per window (prevents 90s prewarm storms -> 429).
        if (isTelemetryPoll) {
            if (!hasHealthyClearance) {
                telemetryHitsWithoutCf += 1
            } else {
                telemetryHitsWithoutCf = 0
            }
            return BackgroundChallengeDecision(
                invalidateClearance = false,
                requestPrewarm = !hasHealthyClearance && telemetryHitsWithoutCf == 1,
                streak = readWaves + consecutiveWriteHits + telemetryHitsWithoutCf,
                writeStreak = consecutiveWriteHits
            )
        }
        if (isWrite) {
            consecutiveWriteHits += 1
        } else if (lastReadWaveAtMs <= 0L || (nowMs - lastReadWaveAtMs) >= readWaveWindowMs) {
            readWaves += 1
            lastReadWaveAtMs = nowMs
        }
        if (!hasHealthyClearance) {
            return BackgroundChallengeDecision(
                invalidateClearance = false,
                requestPrewarm = true,
                streak = readWaves + consecutiveWriteHits,
                writeStreak = consecutiveWriteHits
            )
        }
        val shouldEscalate = consecutiveWriteHits >= 2 || readWaves >= 3
        return BackgroundChallengeDecision(
            invalidateClearance = shouldEscalate,
            requestPrewarm = shouldEscalate,
            streak = readWaves + consecutiveWriteHits,
            writeStreak = consecutiveWriteHits
        )
    }

    @Synchronized
    fun noteHealthyResponse(isWrite: Boolean) {
        telemetryHitsWithoutCf = 0
        if (isWrite) {
            readWaves = 0
            lastReadWaveAtMs = 0L
            consecutiveWriteHits = 0
            lastHitAtMs = 0L
        } else {
            readWaves = 0
            lastReadWaveAtMs = 0L
            if (consecutiveWriteHits == 0) {
                lastHitAtMs = 0L
            }
        }
    }

    @Synchronized
    fun hasUnresolvedWriteChallenges(): Boolean = consecutiveWriteHits > 0

    @Synchronized
    fun reset() {
        readWaves = 0
        lastReadWaveAtMs = 0L
        consecutiveWriteHits = 0
        telemetryHitsWithoutCf = 0
        lastHitAtMs = 0L
    }
}

/**
 * 验证循环检测器（双端一致）：
 * - 15 分钟内验证通过 >= 2 次，且最近一次验证通过后 10 分钟内前台又收到 Cloudflare 挑战型 429，即判定为验证循环；
 * - 后台 429 仅保留在诊断计数里，不触发或延长面向用户的提示。
 * - 支持按网络签名 24h 免打扰（切换网络或过期后自动恢复提示）。
 */
enum class ChallengeLoopNetworkEnv {
    SIDE_ROUTER_FAKE_IP,
    LOCAL_VPN,
    SYSTEM_PROXY,
    DIRECT
}

class ChallengeLoopDetector(
    private val passWindowMs: Long = 15L * 60L * 1000L,
    private val postPass429WindowMs: Long = 10L * 60L * 1000L,
    private val recent429CountWindowMs: Long = 10L * 60L * 1000L,
    private val dismissTtlMs: Long = 24L * 3600L * 1000L
) {
    private val passTimesMs = ArrayDeque<Long>()
    private val challenge429TimesMs = ArrayDeque<Long>()
    private var lastPassAtMs: Long = 0L
    private var lastLoopHitMs: Long? = null
    private var lastStickyRotateAtMs: Long = 0L
    private var dismissedUntilMs: Long = 0L
    private var dismissedNetSig: String = ""

    companion object {
        const val SHORT_POST_PASS_ROTATE_WINDOW_MS: Long = 90_000L
        const val STICKY_ROTATE_COOLDOWN_MS: Long = 60_000L
    }

    private fun pruneLocked(nowMs: Long) {
        val passCutoff = nowMs - passWindowMs
        while (passTimesMs.isNotEmpty() && passTimesMs.first() < passCutoff) {
            passTimesMs.removeFirst()
        }
        val hitCutoff = nowMs - recent429CountWindowMs
        while (challenge429TimesMs.isNotEmpty() && challenge429TimesMs.first() < hitCutoff) {
            challenge429TimesMs.removeFirst()
        }
    }

    @Synchronized
    fun noteVerifyPassed(nowMs: Long = System.currentTimeMillis()) {
        pruneLocked(nowMs)
        passTimesMs.addLast(nowMs)
        lastPassAtMs = nowMs
    }

    @Synchronized
    fun noteChallenge429(nowMs: Long = System.currentTimeMillis(), background: Boolean = false): Boolean {
        pruneLocked(nowMs)
        challenge429TimesMs.addLast(nowMs)
        if (!background && passTimesMs.size >= 2 && lastPassAtMs > 0L && nowMs - lastPassAtMs in 0..postPass429WindowMs) {
            lastLoopHitMs = nowMs
        }
        return isLoopDetected(nowMs)
    }

    @Synchronized
    fun isLoopDetected(nowMs: Long = System.currentTimeMillis()): Boolean {
        pruneLocked(nowMs)
        val hit = lastLoopHitMs ?: return false
        if (passTimesMs.size < 2 || nowMs - hit > recent429CountWindowMs) {
            lastLoopHitMs = null
            return false
        }
        return true
    }

    @Synchronized
    fun shouldShowHint(networkSignature: String, nowMs: Long = System.currentTimeMillis()): Boolean {
        if (!isLoopDetected(nowMs)) return false
        val normSig = NetworkPolicyEngine.normalizeEffectiveNetworkSignature(networkSignature).ifBlank { "default" }
        if (dismissedUntilMs > nowMs && dismissedNetSig == normSig) return false
        return true
    }

    @Synchronized
    fun dismissHint(networkSignature: String, nowMs: Long = System.currentTimeMillis()) {
        dismissedNetSig = NetworkPolicyEngine.normalizeEffectiveNetworkSignature(networkSignature).ifBlank { "default" }
        dismissedUntilMs = nowMs + dismissTtlMs
    }

    @Synchronized
    fun recentChallenge429Count(nowMs: Long = System.currentTimeMillis()): Int {
        pruneLocked(nowMs)
        return challenge429TimesMs.size
    }

    @Synchronized
    fun lastPassAgeSecs(nowMs: Long = System.currentTimeMillis()): Long? {
        if (lastPassAtMs <= 0L) return null
        return ((nowMs - lastPassAtMs).coerceAtLeast(0L)) / 1000L
    }

    /**
     * 当 `Native ECH` 处于活跃直连态且不在验证窗口中时，若刚过完盾 `< 90s` 内又再次遭遇前台 `challenge-429`（或已进入验证循环），
     * 触发一次 60s 去抖的 `stickyIp` 轮换，切离当前对该住宅出口处于高频风控的 Cloudflare 边缘节点。
     */
    @Synchronized
    fun shouldRotateEchStickyIpOnChallenge429(
        echActive: Boolean,
        verifying: Boolean,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        if (!echActive || verifying) return false
        pruneLocked(nowMs)
        if (lastStickyRotateAtMs > 0L && nowMs - lastStickyRotateAtMs in 0L until STICKY_ROTATE_COOLDOWN_MS) {
            return false
        }
        val shortPostPassRepeat = lastPassAtMs > 0L &&
            nowMs >= lastPassAtMs &&
            (nowMs - lastPassAtMs) <= SHORT_POST_PASS_ROTATE_WINDOW_MS
        if (!shortPostPassRepeat && !isLoopDetected(nowMs)) {
            return false
        }
        lastStickyRotateAtMs = nowMs
        return true
    }

    @Synchronized
    fun reset(clearDismiss: Boolean = false) {
        passTimesMs.clear()
        challenge429TimesMs.clear()
        lastPassAtMs = 0L
        lastLoopHitMs = null
        lastStickyRotateAtMs = 0L
        if (clearDismiss) {
            dismissedUntilMs = 0L
            dismissedNetSig = ""
        }
    }
}

/**
 * 统一只读网络健康快照（P2：对齐 PC 端 `DiagRuntimeSnapshot`）。
 */
data class NetworkHealthSnapshot(
    val profileName: String,
    val webViewGeneration: Int,
    val networkSignature: String,
    val hasHealthyCfClearance: Boolean,
    val cfClearanceAgeSecs: Long?,
    val cfTotalRotations: Int,
    val verifyActive: Boolean,
    val verifyRound: Long,
    val verifyConsecutiveFailures: Int,
    val verifyCooldownRemainMs: Long,
    val verifyIneffectiveBreaker: Boolean,
    val apiRatePerSec: Double,
    val api429Total: Int,
    val mediaRatePerSec: Double,
    val media429Total: Int,
    val csrfInCooldown: Boolean,
    val recentChallenge429Count: Int = 0,
    val lastPassAgeSecs: Long? = null
) {
    fun toDiagnosticLine(): String {
        val lastPassStr = lastPassAgeSecs?.let { "${it}s" } ?: "none"
        return "profile=$profileName gen=$webViewGeneration net=$networkSignature cfHealthy=$hasHealthyCfClearance cfAge=${cfClearanceAgeSecs ?: -1}s cfRot=$cfTotalRotations verifyActive=$verifyActive round=$verifyRound fail=$verifyConsecutiveFailures cool=${verifyCooldownRemainMs}ms breaker=$verifyIneffectiveBreaker apiRate=${"%.2f".format(apiRatePerSec)} api429=$api429Total chl429=$recentChallenge429Count lastPassAge=$lastPassStr mediaRate=${"%.2f".format(mediaRatePerSec)} csrfCool=$csrfInCooldown"
    }
}

/**
 * 波次去重式连接池黑洞检测器（遵循熔断去重与 OkHttp 建连/读体阶段分离原则）：
 * 1. `http_fetch_body` / `*_body` 说明 TCP/TLS/QUIC 已建连且响应头已回传，绝不计入连接池黑洞；
 * 2. 同一时间窗（默认 4s）内并发超时的多条请求归并为「1 波」，杜绝单次点击并发 2 个 GET 瞬间误判黑洞；
 * 3. 仅在至少 2 个独立时间波次均发生建连阶段超时、且距上次 Profile 轮换超过 5 分钟冷却时，才允许作为最后逃生舱轮换 Profile。
 */
class TimeoutBlackholeDetector(
    private val waveWindowMs: Long = 4_000L,
    private val requiredWaves: Int = 2,
    private val rotateCooldownMs: Long = 300_000L
) {
    private var waves: Int = 0
    private var lastWaveAtMs: Long = 0L
    private var lastRotatedAtMs: Long = 0L

    @Synchronized
    fun waveCount(): Int = waves

    @Synchronized
    fun noteHealthyResponse() {
        waves = 0
        lastWaveAtMs = 0L
    }

    @Synchronized
    fun markProfileRotated(nowMs: Long = System.currentTimeMillis()) {
        waves = 0
        lastWaveAtMs = 0L
        lastRotatedAtMs = nowMs
    }

    @Synchronized
    fun shouldRotateProfile(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (waves < requiredWaves) return false
        return lastRotatedAtMs <= 0L || (nowMs - lastRotatedAtMs) >= rotateCooldownMs
    }

    @Synchronized
    fun recordConnectTimeout(phase: String?, nowMs: Long = System.currentTimeMillis()): Boolean {
        val cleanPhase = phase?.trim()?.lowercase().orEmpty()
        // 响应头已到达、正在读正文 (http_fetch_body / csrf_fetch_body) 证明连接池健康，绝不判为黑洞
        if (cleanPhase.endsWith("_body")) {
            return false
        }
        if (lastWaveAtMs <= 0L || (nowMs - lastWaveAtMs) >= waveWindowMs) {
            waves += 1
            lastWaveAtMs = nowMs
        }
        return shouldRotateProfile(nowMs)
    }

    @Synchronized
    fun resetForTesting() {
        waves = 0
        lastWaveAtMs = 0L
        lastRotatedAtMs = 0L
    }
}

/**
 * 统一网络策略单例引擎（Android / KMP 共享，对齐 PC Rust `net_policy.rs`）。
 */
/**
 * 静默过盾触发来源：
 * - [FOREGROUND]：用户正在等的前台请求撞上挑战（可显示胶囊；确需人工时原位升舱弹出验证面板）；
 * - [PREWARM]：冷启动 / 登录完成 / 回前台 / 后台请求撞盾后的预热续期（全程零 UI，需人工时直接放弃）。
 */
enum class SilentVerifyTrigger { FOREGROUND, PREWARM }

/** 单次静默探测观察到的页面状态（由平台 WebView 探针映射而来）。 */
enum class SilentProbeSignal {
    /** 页面仍在加载 / 普通 Cloudflare 托管挑战页（含 Turnstile 组件但尚未要求交互）。 */
    PENDING,
    /** 新 `cf_clearance` 已签发，或页面已落到源站（`/challenge` 404 / Discourse 页面）。 */
    PASSED,
    /** Turnstile `interactiveBegin`：确实需要用户亲手点一下。 */
    INTERACTIVE_REQUIRED,
    /** WebView 已失效（渲染进程被杀 / 主框架加载错误）。 */
    GONE
}

sealed interface SilentVerifyStep {
    data object Continue : SilentVerifyStep
    data object Pass : SilentVerifyStep
    /** 用户正在连续打字（距上次输入 `< 2.5s`）：暂缓收起键盘弹模态窗，先展示右下角安全确认小提示框并保活 WebView */
    data object HoldForTyping : SilentVerifyStep
    /** 原位交棒同一 WebView 给前台验证面板（零二次加载）。 */
    data class Escalate(val reason: String) : SilentVerifyStep
    /** 放弃但不计失败（不进入静默退避）。 */
    data class Abandon(val reason: String) : SilentVerifyStep
    /** 真实失败（进入静默退避）。 */
    data class Fail(val reason: String) : SilentVerifyStep
}

/**
 * 静默过盾与前台主动优雅升舱策略：
 * - 非交互托管挑战自动放行：所有 Cloudflare Managed Challenge 均自带 `#challenge-stage` / `.cf-turnstile` DOM，
 *   绝不把 DOM 节点出现或挂载时长误判为人工交互，给足 8s 后台静默自动过盾预算（全程 0 弹窗）；
 * - 仅当收到 Turnstile 官方 `postMessage`（`interactiveBegin` / `interactiveTimeout`）或满 8s 预算仍未自动通过时才升舱：
 *   1. 若用户在 180s 点 `×` 免打扰期内：不自动硬弹大窗，保留右下角「需安全确认」小提示框；
 *   2. 若用户正在输入栏连续打字（`< 2.5s`）且尚未点击发送：暂不抢键盘，先展示右下角小提示框，停笔 `>= 2.5s` 或点击小提示框 / 发送立即弹出；
 *   3. 用户正在等待的前台操作可展开面板，后台预检只提示。
 */
object SilentVerifyPolicy {
    const val FOREGROUND_BUDGET_MS = 8_000L
    const val PREWARM_BUDGET_MS = 20_000L
    const val PILL_AFTER_MS = 2_000L
    const val USER_DISMISS_SNOOZE_MS = 180_000L
    const val ACTIVE_TYPING_GUARD_MS = 2_500L

    fun budgetMs(trigger: SilentVerifyTrigger): Long = when (trigger) {
        SilentVerifyTrigger.FOREGROUND -> FOREGROUND_BUDGET_MS
        SilentVerifyTrigger.PREWARM -> PREWARM_BUDGET_MS
    }

    @Suppress("UNUSED_PARAMETER")
    fun isInteractiveConfirmed(interactiveBegin: Boolean, widgetMountedDurationMs: Long = 0L): Boolean =
        interactiveBegin

    fun shouldShowPill(trigger: SilentVerifyTrigger, elapsedMs: Long): Boolean =
        trigger == SilentVerifyTrigger.FOREGROUND && elapsedMs >= PILL_AFTER_MS

    /**
     * 未登录（停留在欢迎登录页）时严禁由冷启动/后台静默预检主动拉起 `安全确认` 弹窗，
     * 避免用户尚未选择登录方式或点击「先逛逛」就被 Cloudflare 盾遮挡欢迎页；
     * 用户主动点击登录或进入游客浏览后的前台请求会由 `FOREGROUND` 通道按需处理。
     */
    fun shouldAllowProactivePrewarm(
        isAuthorized: Boolean,
        reason: String
    ): Boolean = isAuthorized && reason.isNotBlank()

    fun decide(
        trigger: SilentVerifyTrigger,
        signal: SilentProbeSignal,
        elapsedMs: Long,
        appForeground: Boolean,
        userRequestedPanel: Boolean = false,
        isForegroundWrite: Boolean = false,
        isUserDismissSnoozed: Boolean = false,
        isUserActivelyTyping: Boolean = false
    ): SilentVerifyStep {
        if (signal == SilentProbeSignal.PASSED) return SilentVerifyStep.Pass
        if (signal == SilentProbeSignal.GONE) return SilentVerifyStep.Fail("webview_gone")
        if (!appForeground) return SilentVerifyStep.Abandon("app_backgrounded")
        if (userRequestedPanel) {
            return SilentVerifyStep.Escalate("user_expanded_pill")
        }
        if (signal == SilentProbeSignal.INTERACTIVE_REQUIRED) {
            if (isUserDismissSnoozed) {
                return SilentVerifyStep.Abandon("snoozed_by_user_dismiss")
            }
            if (isForegroundWrite) {
                return SilentVerifyStep.Escalate("interactive_required")
            }
            if (trigger == SilentVerifyTrigger.PREWARM) return SilentVerifyStep.Abandon("background_requires_user")
            if (isUserActivelyTyping) return SilentVerifyStep.HoldForTyping
            return SilentVerifyStep.Escalate("interactive_required")
        }
        if (elapsedMs >= budgetMs(trigger)) {
            return if (trigger == SilentVerifyTrigger.FOREGROUND) {
                if (isUserDismissSnoozed) {
                    SilentVerifyStep.Abandon("snoozed_by_user_dismiss")
                } else if (!isForegroundWrite && isUserActivelyTyping) {
                    SilentVerifyStep.HoldForTyping
                } else {
                    SilentVerifyStep.Escalate("foreground_budget_exhausted")
                }
            } else {
                SilentVerifyStep.Abandon("prewarm_timeout")
            }
        }
        return SilentVerifyStep.Continue
    }

    /**
     * 后台请求（`Discourse-Background: true`，如 `/topics/timings`、通知轮询）撞到挑战时，
     * 绝不能拉起全局 12s 熔断、也不能把当前 `cf_clearance` 标记为失效——那会让用户下一次点开帖子
     * 不发请求直接被短路成「需要完成站点验证」。后台请求只负责触发一次零 UI 预热。
     */
    fun backgroundChallengeArmsGlobalPause(isBackgroundRequest: Boolean): Boolean = !isBackgroundRequest
}

/**
 * Outcome of evaluating a single-shot `forceRefresh` verification load on `/challenge`.
 * Guarantees ZERO infinite reload loops on both clean IPs (no cookie issued) and challenged IPs.
 */
enum class ForceRefreshEval {
    /** Turnstile challenge is active or page is still loading — wait for human completion. */
    WAIT_FOR_CHALLENGE,
    /** Origin reached without a brand-new `cf_clearance`; run ONE passive `/session/csrf.json` probe. */
    PROBE_CSRF_ONCE,
    /** Brand-new `cf_clearance` (not in `purgedStaleClearances`) observed + origin reached -> PASS. */
    PASS_NEW_TICKET,
    /** Clean IP returned non-challenge origin 404 with empty `cf_clearance` AND `/session/csrf.json` 200 OK -> PASS without looping. */
    PASS_CLEAN_IP_NO_COOKIE,
    /** Stale unchanged `cf_clearance` persisted in `purgedStaleClearances` -> REJECT cleanly (NEVER accept stale cookie, NEVER reload loop). */
    REJECT_STALE_UNCHANGED,
    /** Absent cookie AND `/session/csrf.json` failed or returned `cf-mitigated: challenge` -> stop & surface retryable error (NEVER auto-loop). */
    REJECT_CHALLENGED_OR_FAILED
}

enum class RotatedXhrProbeOutcome {
    /** `/session/csrf.json` returned 2xx without `cf-mitigated: challenge` -> fresh ticket confirmed! */
    CONFIRMED_PASS,
    /**
     * Brand-new rotated ticket already completed Turnstile submit redirect (`candidatePostChallengeNavs >= 1`),
     * and after 429 backoff retry `/session/csrf.json` is still rate-limited (`429`, NOT `403`):
     * adopt the brand-new ticket without blacklisting or exposing a 2nd/3rd Turnstile shield!
     */
    ADOPT_ROTATED_UNDER_RATE_LIMIT,
    /** Status <= 0 (navigation / network abort) or first 429/5xx backoff -> allow retry without blacklisting. */
    TRANSIENT_ABORT_RETRYABLE,
    /** Returned 403 (or non-429/non-5xx `cf-mitigated: challenge`) -> mark candidate challenged and never re-probe it. */
    REJECT_MARK_CHALLENGED,
    /** Returned non-2xx (e.g. 429/500) without 403 ticket falsification -> stop re-probing at current stage without poisoning CfClearanceAuthority. */
    REJECT_DO_NOT_REPOLL
}

/**
 * Pure single-shot `forceRefresh` policy for Settings -> `站点安全验证`.
 *
 * 5 anti-loop invariants:
 * 1. Strictly manual & non-sticky: ONLY allowed when explicitly triggered by Settings manual verify in foreground
 *    (silent, prewarm, reactive `去验证`, background, and unauthenticated Welcome prewarm ALWAYS clamp to `false`).
 * 2. Single pre-load purge ONLY: purge `CF_PURGEABLE_COOKIE_NAMES` at most ONCE before the single `/challenge` navigation;
 *    NEVER purge inside `onPageFinished` or polling loops; NEVER touch `_t` / `_forum_session` / `authentication_data`.
 * 3. Clean-IP zero-loop exit: clean IP returning non-challenge 404 with empty `cf_clearance` + `/session/csrf.json` 200 OK passes cleanly.
 * 4. Rejects stale unchanged `cf_clearance` as a new ticket rotation while preventing infinite reload loops.
 * 5. Safe user cancel (`×`) never auto-reopens and never drops login session cookies.
 */
object ManualForceRefreshPolicy {
    // Only clear stale `cf_clearance`; preserve Cloudflare bot-management & challenge state cookies
    // (`__cf_bm`, `_cfuvid`, `cf_chl_rc_*`) so Turnstile never flags the browser as cookie-stripping.
    val CF_PURGEABLE_COOKIE_NAMES: Set<String> = setOf(
        "cf_clearance"
    )

    fun allowForceRefresh(
        requestedForceRefresh: Boolean,
        presentation: VerifyPresentation,
        isExplicitSettingsTrigger: Boolean,
        appForeground: Boolean
    ): Boolean = requestedForceRefresh &&
        presentation == VerifyPresentation.MANUAL &&
        isExplicitSettingsTrigger &&
        appForeground

    fun shouldPurgeBeforeInitialLoad(
        forceRefresh: Boolean,
        alreadyPurgedInModal: Boolean,
        isVerificationFlow: Boolean
    ): Boolean = forceRefresh && isVerificationFlow && !alreadyPurgedInModal

    fun evaluateOutcome(
        forceRefresh: Boolean,
        freshClearance: String?,
        purgedStaleClearances: Set<String>,
        originReached: Boolean,
        hasChallengeOrWidget: Boolean,
        csrfProbeStatus: Int? = null,
        csrfProbeChallenged: Boolean = false
    ): ForceRefreshEval {
        if (!forceRefresh) {
            return if (originReached && !hasChallengeOrWidget) ForceRefreshEval.PASS_NEW_TICKET
            else ForceRefreshEval.WAIT_FOR_CHALLENGE
        }
        if (hasChallengeOrWidget || !originReached) {
            return ForceRefreshEval.WAIT_FOR_CHALLENGE
        }
        val cleanFresh = freshClearance?.trim().orEmpty()
        if (cleanFresh.isNotEmpty()) {
            return if (cleanFresh in purgedStaleClearances) {
                ForceRefreshEval.REJECT_STALE_UNCHANGED
            } else {
                ForceRefreshEval.PASS_NEW_TICKET
            }
        }
        if (csrfProbeChallenged || (csrfProbeStatus != null && csrfProbeStatus !in 200..299)) {
            return ForceRefreshEval.REJECT_CHALLENGED_OR_FAILED
        }
        // CF cookies were already purged before /challenge loaded; reaching Discourse origin without
        // challenge proves Cloudflare WAF allowed the request cleanly — pass immediately with zero secondary probe!
        return ForceRefreshEval.PASS_CLEAN_IP_NO_COOKIE
    }

    fun evaluateRotatedXhrProbe(
        status: Int,
        challenged: Boolean,
        candidateRotated: Boolean = false,
        candidatePostChallengeNavs: Int = 0,
        transientRetryCount: Int = 0,
        maxTransientRetries: Int = 0
    ): RotatedXhrProbeOutcome = when {
        status in 200..299 && !challenged -> RotatedXhrProbeOutcome.CONFIRMED_PASS
        status <= 0 -> RotatedXhrProbeOutcome.TRANSIENT_ABORT_RETRYABLE
        status == 429 -> when {
            transientRetryCount < maxTransientRetries -> RotatedXhrProbeOutcome.TRANSIENT_ABORT_RETRYABLE
            candidateRotated && candidatePostChallengeNavs >= 1 -> RotatedXhrProbeOutcome.ADOPT_ROTATED_UNDER_RATE_LIMIT
            else -> RotatedXhrProbeOutcome.REJECT_DO_NOT_REPOLL
        }
        status in 500..599 -> when {
            transientRetryCount < maxTransientRetries -> RotatedXhrProbeOutcome.TRANSIENT_ABORT_RETRYABLE
            else -> RotatedXhrProbeOutcome.REJECT_DO_NOT_REPOLL
        }
        status == 403 || challenged -> RotatedXhrProbeOutcome.REJECT_MARK_CHALLENGED
        else -> RotatedXhrProbeOutcome.REJECT_DO_NOT_REPOLL
    }

    /**
     * Prevents premature removal of the post-Turnstile "安全确认已完成，正在恢复…" mask when `/challenge`
     * re-renders a secondary challenge page after Turnstile form submission (`postChallengeNavCount >= 1`)
     * while `CookieManager` is flushing the rotated `cf_clearance` or `/session/csrf.json` XHR is in flight.
     *
     * - `postChallengeNavCount < 1`: initial load, never hold post-submit mask (`false`);
     * - `< settleGraceMs` (default 650ms): hold mask so `<50ms` console DOM events or `240ms` polls cannot
     *   flash a second Turnstile checkbox before `Set-Cookie: cf_clearance` surfaces in `CookieManager`;
     * - `settleGraceMs .. maxConfirmHoldMs` (default 4500ms): hold mask ONLY while an unfailed rotated
     *   `cf_clearance` candidate exists or its `/session/csrf.json` XHR confirmation is actively in flight;
     * - `>= maxConfirmHoldMs` or no candidate / candidate rejected: release mask (`false`) so genuine
     *   re-challenges never stall.
     */
    fun shouldHoldPostChallengeConfirmMask(
        postChallengeNavCount: Int,
        elapsedSincePostChallengeNavMs: Long,
        hasUnfailedRotatedCandidate: Boolean,
        isRotatedProbeInFlight: Boolean,
        documentReady: Boolean = true,
        elapsedSinceDocReadyMs: Long = elapsedSincePostChallengeNavMs,
        settleGraceMs: Long = 650L,
        maxConfirmHoldMs: Long = 4_500L
    ): Boolean {
        if (postChallengeNavCount < 1) return false
        val safeNavElapsed = elapsedSincePostChallengeNavMs.coerceAtLeast(0L)
        if (safeNavElapsed >= maxConfirmHoldMs) return false
        if (!documentReady) return true
        val safeDocElapsed = elapsedSinceDocReadyMs.coerceAtLeast(0L)
        if (safeDocElapsed < settleGraceMs) return true
        return isRotatedProbeInFlight || hasUnfailedRotatedCandidate
    }

    /**
     * When the user taps `×` on a verification modal AFTER Turnstile already rotated a fresh,
     * unchallenged `cf_clearance` during that modal session, route completion to connection verification
     * instead of falsely arming the 180s dismiss snooze & stuck `待验证` / `需安全确认` indicators.
     * Genuine cancellation before any ticket rotation returns `false`.
     */
    fun shouldCompleteVerifyOnUserDismiss(
        observedClearances: Collection<String>,
        initialClearances: Set<String>,
        purgedStaleClearances: Set<String> = emptySet(),
        probedFailedClearances: Set<String> = emptySet()
    ): Boolean = CfClearanceAuthority.selectRotatedVerifyCandidate(
        observedClearances = observedClearances,
        initialClearances = initialClearances,
        purgedStaleClearances = purgedStaleClearances,
        probedFailedClearances = probedFailedClearances
    ) != null

    /**
     * Strips any `cf_clearance` entry whose trimmed value is in [purgedStaleClearances]
     * from a browser `Cookie` header string, while strictly preserving all other cookies
     * (including `_t`, `_forum_session`, `authentication_data`, and any brand-new `cf_clearance`).
     */
    fun stripRejectedStaleClearance(
        rawCookies: String,
        purgedStaleClearances: Set<String>
    ): String {
        if (rawCookies.isBlank() || purgedStaleClearances.isEmpty()) return rawCookies
        val kept = rawCookies.split(';').mapNotNull { part ->
            val trimmed = part.trim()
            if (trimmed.isEmpty()) return@mapNotNull null
            val eqIdx = trimmed.indexOf('=')
            if (eqIdx <= 0) return@mapNotNull trimmed
            val name = trimmed.substring(0, eqIdx).trim()
            val value = trimmed.substring(eqIdx + 1).trim()
            if (name.equals("cf_clearance", ignoreCase = true) && value in purgedStaleClearances) {
                null
            } else {
                trimmed
            }
        }
        return kept.joinToString("; ")
    }

    /**
     * Builds an authoritative cookie-deletion `Set-Cookie` string from a Chromium `CookieManagerCompat.getCookieInfo`
     * attribute tail by stripping any original `Expires` / `Max-Age` attributes BEFORE appending the epoch expiry,
     * ensuring Chromium `ParsedCookie` (which lets later duplicate attributes win) never keeps a stale cookie alive.
     */
    fun buildExpiredSetCookieSpec(cookieName: String, rawAttrs: String): String {
        val cleanName = cookieName.trim()
        val preservedAttrs = rawAttrs
            .split(';')
            .map { it.trim() }
            .filter { segment ->
                if (segment.isEmpty()) return@filter false
                val attrName = segment.substringBefore('=').trim().lowercase()
                attrName != "expires" && attrName != "max-age"
            }
        val hasPath = preservedAttrs.any { it.substringBefore('=').trim().equals("path", ignoreCase = true) }
        val hasSecure = preservedAttrs.any { it.equals("secure", ignoreCase = true) }
        val normalizedAttrs = buildList {
            addAll(preservedAttrs)
            if (!hasPath) add("Path=/")
            if (!hasSecure) add("Secure")
            add("Max-Age=0")
            add("Expires=Thu, 01 Jan 1970 00:00:00 GMT")
        }
        return "$cleanName=; ${normalizedAttrs.joinToString("; ")}"
    }
}

object NetworkPolicyEngine {
    const val CF_NEAR_EXPIRY_SILENT_REFRESH_SECS: Long = 10L * 3600L + 1800L // 10.5h

    val verifyCoordinator = VerifyCoordinator()
    val cf429Classifier = Cf429AdaptiveClassifier()
    val slidingWindowPacer = SlidingWindowPacer(maxPerWindow = 6, windowMs = 3_000L)
    val echDirectMicroPacer = EchDirectMicroPacer()
    val apiTokenBucket = AdaptiveTokenBucket(initialRate = 2.0, minRate = 0.5, maxRate = 2.0, maxBurst = 6.0)
    val mediaTokenBucket = AdaptiveTokenBucket(initialRate = 2.0, minRate = 0.8, maxRate = 2.5, maxBurst = 3.0)
    private val mediaCooldownUntilMs = AtomicLong(0L)
    val priorityGate = PriorityGate(maxInflight = 3, maxLowInflight = 1)

    fun isMediaInCooldown(nowMs: Long = System.currentTimeMillis()): Boolean =
        nowMs < mediaCooldownUntilMs.get()

    fun noteMediaRateLimit(
        isChallenge: Boolean,
        retryAfterHeader: String? = null,
        nowMs: Long = System.currentTimeMillis()
    ): Long {
        mediaTokenBucket.onTrue429(nowMs)
        val defaultMs = if (isChallenge) 8_000L else 4_000L
        val hintedMs = serverRetryAfterMillis(retryAfterHeader = retryAfterHeader, nowMs = nowMs)
            ?.coerceIn(4_000L, 60_000L)
        val waitMs = maxOf(defaultMs, hintedMs ?: defaultMs)
        val until = nowMs + waitMs
        mediaCooldownUntilMs.updateAndGet { prev -> maxOf(prev, until) }
        return waitMs
    }

    fun clearMediaCooldown() {
        mediaCooldownUntilMs.set(0L)
    }
    val timeoutBlackholeDetector = TimeoutBlackholeDetector()
    val backgroundChallengeTracker = BackgroundChallengeTracker()
    val challengeLoopDetector = ChallengeLoopDetector()

    /** Compose 可观察的验证循环提示状态（由 ChallengeLoopDetector 驱动） */
    var challengeLoopHintVisible by mutableStateOf(false)
        private set

    fun refreshChallengeLoopHintState(nowMs: Long = System.currentTimeMillis()) {
        val visible = challengeLoopDetector.shouldShowHint(currentEffectiveNetworkSignature(), nowMs)
        runUiSafeStateWrite { challengeLoopHintVisible = visible }
    }

    fun noteVerifyPassedForLoop(nowMs: Long = System.currentTimeMillis()) {
        challengeLoopDetector.noteVerifyPassed(nowMs)
        refreshChallengeLoopHintState(nowMs)
    }

    fun noteChallenge429ForLoop(nowMs: Long = System.currentTimeMillis(), background: Boolean = false): Boolean {
        val detected = challengeLoopDetector.noteChallenge429(nowMs, background)
        refreshChallengeLoopHintState(nowMs)
        return detected
    }

    fun dismissChallengeLoopHint(nowMs: Long = System.currentTimeMillis()) {
        challengeLoopDetector.dismissHint(currentEffectiveNetworkSignature(), nowMs)
        runUiSafeStateWrite { challengeLoopHintVisible = false }
    }

    fun currentChallengeLoopNetworkEnv(): ChallengeLoopNetworkEnv {
        val ech = EchRoutingPolicy.snapshot
        val hasSystemHttpProxy = !ech.upstreamFakeIpDetected &&
            ech.vpnActive &&
            !currentEffectiveNetworkSignature().startsWith("vpn|")
        return when {
            ech.upstreamFakeIpDetected -> ChallengeLoopNetworkEnv.SIDE_ROUTER_FAKE_IP
            hasSystemHttpProxy -> ChallengeLoopNetworkEnv.SYSTEM_PROXY
            ech.vpnActive -> ChallengeLoopNetworkEnv.LOCAL_VPN
            else -> ChallengeLoopNetworkEnv.DIRECT
        }
    }

    /** 由平台层（如 MainActivity）挂载的只读实时运行态元数据提供器：(profileName, webViewGen, netSignature) */
    @Volatile
    var liveRuntimeMetaProvider: (() -> Triple<String, Int, String>)? = null

    /** 由平台层挂载的只读一次性预验证临时 cf_clearance 备份读取器（供诊断导出计算不可逆短指纹） */
    @Volatile
    var tempCfBackupProvider: (() -> String?)? = null

    /** 右下角常驻轻量提醒（「需安全确认」）：在打字保护期或用户点 `×` 关闭后的免打扰期展示，点击立即打开验证面板 */
    var verifyAttentionNeeded by mutableStateOf(false)
        private set

    private val snoozeLock = Any()
    private var userDismissedUntilMs: Long = 0L
    private var userDismissedNetSig: String = ""

    @Volatile
    private var lastUserTypingAtMs: Long = 0L
    @Volatile
    private var imeComposingActive: Boolean = false
    @Volatile
    private var activeComposerOpenedAtMs: Long = 0L
    @Volatile
    var pendingInteractiveVerifyFromBackground: Boolean = false

    @Volatile
    var onClearVerifyUiIndicators: (() -> Unit)? = null

    @Volatile
    var onClearStaleConnectionStage: (() -> Unit)? = null

    fun updateVerifyAttentionNeeded(needed: Boolean) {
        runUiSafeStateWrite {
            verifyAttentionNeeded = needed
        }
    }

    /**
     * 仅当 HTTP 429 为 Cloudflare 托管挑战 HTML（非 JSON 源站限流体、非本地合成暂停体）且无服务端 `Retry-After` /
     * `X-RateLimit-Reset` 等待时长时返回 `true`。真实 Discourse JSON 429 或携带有效 `Retry-After` 的 429 一律返回 `false`。
     */
    fun isNoRetryAfterChallenge429(
        status: Int,
        rawBody: String?,
        retryAfterHeader: String? = null,
        rateLimitResetHeader: String? = null,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        if (status != 429 || rawBody.isNullOrBlank()) return false
        if (LinuxDoRepository.isLocalPausedVerificationResponse(rawBody)) return false
        val stripped = rawBody.removePrefix(CF_MITIGATED_CHALLENGE_PREFIX).trimStart()
        if (stripped.startsWith("{") || stripped.startsWith("[")) return false
        if (!looksLikeCloudflareChallenge(rawBody)) return false
        val serverWaitMs = serverRetryAfterMillis(
            retryAfterHeader = retryAfterHeader,
            rateLimitResetHeader = rateLimitResetHeader,
            bodyText = null,
            nowMs = nowMs
        )
        return serverWaitMs == null || serverWaitMs <= 0L
    }

    /** Back off an API challenge and expose an explicit verification action. */
    fun handleForegroundChallenge429(
        status: Int,
        rawBody: String?,
        retryAfterHeader: String? = null,
        rateLimitResetHeader: String? = null,
        nowMs: Long = System.currentTimeMillis(),
        operation: String? = "default",
        manualRetry: Boolean = true
    ): ForegroundChallenge429Action {
        if (!isNoRetryAfterChallenge429(status, rawBody, retryAfterHeader, rateLimitResetHeader, nowMs)) {
            return ForegroundChallenge429Action.Ignore
        }
        noteChallenge429ForLoop(nowMs)
        updateVerifyAttentionNeeded(true)
        return ForegroundChallenge429Action.Backoff(cf429Classifier.challengeBackoff(nowMs, operation, manualRetry))
    }

    fun currentEffectiveNetworkSignature(): String =
        normalizeEffectiveNetworkSignature(liveRuntimeMetaProvider?.invoke()?.third.orEmpty()).ifBlank { "default" }

    fun recordUserDismissedVerify(
        networkSignature: String = currentEffectiveNetworkSignature(),
        nowMs: Long = System.currentTimeMillis()
    ) {
        val normSig = normalizeEffectiveNetworkSignature(networkSignature).ifBlank { "default" }
        synchronized(snoozeLock) {
            userDismissedUntilMs = nowMs + SilentVerifyPolicy.USER_DISMISS_SNOOZE_MS
            userDismissedNetSig = normSig
        }
        updateVerifyAttentionNeeded(true)
    }

    fun isProactiveVerifySnoozed(
        networkSignature: String = currentEffectiveNetworkSignature(),
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        val normSig = normalizeEffectiveNetworkSignature(networkSignature).ifBlank { "default" }
        synchronized(snoozeLock) {
            if (userDismissedUntilMs <= 0L) return false
            if (nowMs >= userDismissedUntilMs || normSig != userDismissedNetSig) {
                userDismissedUntilMs = 0L
                userDismissedNetSig = ""
                return false
            }
            return true
        }
    }

    fun proactiveVerifySnoozeRemainMs(
        networkSignature: String = currentEffectiveNetworkSignature(),
        nowMs: Long = System.currentTimeMillis()
    ): Long {
        val normSig = normalizeEffectiveNetworkSignature(networkSignature).ifBlank { "default" }
        synchronized(snoozeLock) {
            if (userDismissedUntilMs <= 0L || nowMs >= userDismissedUntilMs || normSig != userDismissedNetSig) {
                return 0L
            }
            return (userDismissedUntilMs - nowMs).coerceAtLeast(0L)
        }
    }

    fun clearUserDismissedVerify() {
        synchronized(snoozeLock) {
            userDismissedUntilMs = 0L
            userDismissedNetSig = ""
        }
    }

    @Volatile
    private var foregroundWriteChallengePending: Boolean = false

    fun noteForegroundWriteChallenge() {
        foregroundWriteChallengePending = true
    }

    fun hasUnresolvedForegroundWriteChallenge(): Boolean = foregroundWriteChallengePending

    fun clearVerifyAttentionAndSnooze() {
        val hadAttentionOrSnooze = verifyAttentionNeeded ||
            synchronized(snoozeLock) { userDismissedUntilMs > 0L } ||
            pendingInteractiveVerifyFromBackground ||
            foregroundWriteChallengePending
        clearUserDismissedVerify()
        pendingInteractiveVerifyFromBackground = false
        foregroundWriteChallengePending = false
        updateVerifyAttentionNeeded(false)
        if (!verifyCoordinator.isActive()) {
            if (hadAttentionOrSnooze) {
                onClearVerifyUiIndicators?.invoke()
            } else {
                onClearStaleConnectionStage?.invoke()
            }
        }
    }

    /**
     * Clears visible "需安全确认" pill / attention UI indicators as soon as a real foreground
     * business request succeeds with healthy 2xx, while preserving any active `userDismissedUntilMs`
     * auto-popup snooze timer so non-write auto-popups remain suppressed for the remainder of the snooze.
     */
    fun clearVerifyAttentionUiPreservingSnooze() {
        val hadAttention = verifyAttentionNeeded || pendingInteractiveVerifyFromBackground
        pendingInteractiveVerifyFromBackground = false
        updateVerifyAttentionNeeded(false)
        if (!verifyCoordinator.isActive()) {
            onClearVerifyUiIndicators?.invoke()
            if (!hadAttention) {
                onClearStaleConnectionStage?.invoke()
            }
        }
    }

    fun noteUserTyping(nowMs: Long = System.currentTimeMillis(), imeComposing: Boolean = false) {
        lastUserTypingAtMs = nowMs
        imeComposingActive = imeComposing
    }

    fun setComposerOpenState(open: Boolean, nowMs: Long = System.currentTimeMillis()) {
        if (open) {
            if (activeComposerOpenedAtMs <= 0L) activeComposerOpenedAtMs = nowMs
        } else {
            activeComposerOpenedAtMs = 0L
            imeComposingActive = false
        }
    }

    fun isUserActivelyTyping(
        nowMs: Long = System.currentTimeMillis(),
        latestDraftUpdatedAtMs: Long = 0L
    ): Boolean {
        val lastDirect = lastUserTypingAtMs
        if (lastDirect > 0L && (nowMs - lastDirect).coerceAtLeast(0L) < SilentVerifyPolicy.ACTIVE_TYPING_GUARD_MS) {
            return true
        }
        if (imeComposingActive && lastDirect > 0L && (nowMs - lastDirect).coerceAtLeast(0L) < 8_000L) {
            return true
        }
        val openedAt = activeComposerOpenedAtMs
        if (openedAt > 0L &&
            latestDraftUpdatedAtMs > openedAt + 250L &&
            (nowMs - latestDraftUpdatedAtMs).coerceAtLeast(0L) < SilentVerifyPolicy.ACTIVE_TYPING_GUARD_MS
        ) {
            return true
        }
        return false
    }

    fun consumePendingInteractiveVerify(): Boolean {
        val had = pendingInteractiveVerifyFromBackground
        pendingInteractiveVerifyFromBackground = false
        return had
    }

    private val profileMigratedSessionCookies = setOf("_t", "_forum_session", "authentication_data")

    /**
     * 跨 Profile 迁移 Cookie 白名单：仅允许迁移 Discourse 账号会话 Cookie，
     * 严禁手工合成或回写 `cf_clearance` / `__cf_bm` / `_cfuvid`（避免丢弃 CHIPS `Partitioned` 属性造出非分区假副本导致持续 403）。
     */
    fun isSessionCookieAllowedForProfileMigration(cookieName: String): Boolean =
        cookieName.trim() in profileMigratedSessionCookies

    /**
     * 规范化有效网络签名：当活跃 VPN 隧道接口（如 `tun0`）与 DNS 均未变化时，
     * 将底层 `wifi,vpn|tun0|198.18.0.2` 与 `cell,vpn|tun0|198.18.0.2` 折叠为同一有效签名 `vpn|tun0|198.18.0.2`，
     * 避免 Android/三星双通道在 VPN 下 77ms 内连发十余次无意义切网抖动风暴。
     */
    fun normalizeEffectiveNetworkSignature(rawSig: String): String {
        val clean = rawSig.trim()
        if (clean.isEmpty()) return ""
        val parts = clean.split('|')
        if (parts.size == 3) {
            val transports = parts[0].split(',').map { it.trim() }.filter { it.isNotEmpty() }
            val iface = parts[1].trim()
            val dns = parts[2].trim()
            if ("vpn" in transports && iface.isNotEmpty() && dns.isNotEmpty()) {
                return "vpn|$iface|$dns"
            }
        }
        return clean
    }

    /**
     * 提取非 VPN 的底层物理网络承载集合（如 `"wifi"`、`"cell"`、`"eth"`）：
     * 用于在 VPN 隧道接口保持不断开（`vpn|tun0|198.18.0.2`）时，经 2.0s 稳态去抖精准识别真实的「Wi-Fi ↔ 蜂窝 5G」物理链路迁移，
     * 既完全免疫 77ms 双通道瞬态抖动，又能在真切网后及时回收挂死的 H2 连接池并放开 `cf_clearance` 轮换窗口。
     */
    fun extractPhysicalTransportSet(rawSig: String): String {
        val clean = rawSig.trim()
        if (clean.isEmpty()) return ""
        val transportPart = clean.substringBefore('|')
        return transportPart
            .split(',')
            .map { it.trim().lowercase() }
            .filter { it == "wifi" || it == "cell" || it == "eth" }
            .distinct()
            .sorted()
            .joinToString(",")
    }

    /** CSRF 刷新失败冷却截止时间（P1 统一收口，30s 冷却避免 403/429 风暴） */
    @Volatile
    private var csrfCooldownUntilMs: Long = 0L

    private val cnWaitRegex = Regex("""(?:等待|请稍候|再试|间隔)\s*(\d+)\s*(秒|分钟|分|小时|天)|(\d+)\s*(秒|分钟|分|小时|天)\s*(?:后|之后)?(?:再试|重试)""")
    private val enWaitRegex = Regex("""(?:wait|try again in|retry in|again in)\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)""", RegexOption.IGNORE_CASE)

    fun isCsrfInCooldown(nowMs: Long = System.currentTimeMillis()): Boolean = nowMs < csrfCooldownUntilMs

    fun noteCsrfRefreshFailed(nowMs: Long = System.currentTimeMillis(), cooldownMs: Long = 30_000L) {
        csrfCooldownUntilMs = nowMs + cooldownMs
    }

    fun clearCsrfCooldown() {
        csrfCooldownUntilMs = 0L
    }

    fun isLogoutExemptFromSessionRecovery(method: String, url: String): Boolean =
        (method.equals("DELETE", ignoreCase = true) && url.contains("/session/", ignoreCase = true)) ||
            (method.equals("POST", ignoreCase = true) && url.contains("/user-api-key/revoke", ignoreCase = true))

    fun shouldTriggerNearExpirySilentRefresh(
        ageSecs: Long?,
        activeFgRequests: Int,
        isVerifying: Boolean
    ): Boolean {
        if (activeFgRequests > 0 || isVerifying) return false
        return ageSecs != null && ageSecs >= CF_NEAR_EXPIRY_SILENT_REFRESH_SECS
    }

    fun buildHealthSnapshot(
        profileName: String = "default",
        webViewGeneration: Int = 0,
        networkSignature: String = "unknown",
        nowMs: Long = System.currentTimeMillis()
    ): NetworkHealthSnapshot {
        val vSnap = verifyCoordinator.snapshot(nowMs)
        return NetworkHealthSnapshot(
            profileName = profileName,
            webViewGeneration = webViewGeneration,
            networkSignature = networkSignature,
            hasHealthyCfClearance = CfClearanceAuthority.hasHealthyIncumbent(),
            cfClearanceAgeSecs = CfClearanceAuthority.ageSecs(nowMs),
            cfTotalRotations = CfClearanceAuthority.totalRotations,
            verifyActive = vSnap.active,
            verifyRound = vSnap.round,
            verifyConsecutiveFailures = vSnap.consecutiveFailures,
            verifyCooldownRemainMs = vSnap.cooldownRemainMs,
            verifyIneffectiveBreaker = vSnap.cooldownIsIneffective,
            apiRatePerSec = apiTokenBucket.currentRate(),
            api429Total = apiTokenBucket.total429s(),
            mediaRatePerSec = mediaTokenBucket.currentRate(),
            media429Total = mediaTokenBucket.total429s(),
            csrfInCooldown = isCsrfInCooldown(nowMs),
            recentChallenge429Count = challengeLoopDetector.recentChallenge429Count(nowMs),
            lastPassAgeSecs = challengeLoopDetector.lastPassAgeSecs(nowMs)
        )
    }

    /**
     * 按与桌面端相同的优先级选择首个正等待时长。
     * 1. `Retry-After` 响应头（秒数或 RFC-7231 HTTP-Date）；
     * 2. `X-RateLimit-Reset` 响应头（Unix epoch 秒或相对秒数）；
     * 3. Discourse JSON `extras.wait_seconds` / `extras.time_left`；
     * 4. 中英文错误提示文本（如 `"请等待 2 分钟"` / `"try again in 15 seconds"`）。
     */
    fun parseRetryAfterMillis(
        retryAfterHeader: String? = null,
        rateLimitResetHeader: String? = null,
        bodyText: String? = null,
        nowMs: Long = System.currentTimeMillis()
    ): Long = serverRetryAfterMillis(retryAfterHeader, rateLimitResetHeader, bodyText, nowMs) ?: 2_000L


    // Consumers with a single Retry-After slot must never treat a reset epoch as a duration.
    // Keep the raw pair separately for diagnostics.
    internal fun effectiveRetryAfter(
        status: Int,
        retryAfter: String,
        rateLimitReset: String,
        nowMs: Long = System.currentTimeMillis()
    ): String {
        if (status != 429) return retryAfter
        val wait = serverRetryAfterMillis(retryAfter, rateLimitReset, nowMs = nowMs) ?: return ""
        return (wait / 1000L).toString()
    }

    /** Returns null when the response gives no usable wait duration. */
    fun serverRetryAfterMillis(
        retryAfterHeader: String? = null,
        rateLimitResetHeader: String? = null,
        bodyText: String? = null,
        nowMs: Long = System.currentTimeMillis()
    ): Long? {
        val nowSec = nowMs / 1000L

        // 1. Retry-After header (seconds, RFC-7231 HTTP-Date, or RFC 3339 timestamp)
        val ra = retryAfterHeader?.trim().orEmpty()
        if (ra.isNotEmpty()) {
            // Match Rust's whole-second clock. A zero or expired hint must not mask a
            // positive reset window or Discourse wait_seconds in the same response.
            val seconds = ra.toLongOrNull() ?: run {
                val target = runCatching {
                    ZonedDateTime.parse(ra, DateTimeFormatter.RFC_1123_DATE_TIME).toEpochSecond()
                }.getOrNull() ?: runCatching { OffsetDateTime.parse(ra).toEpochSecond() }.getOrNull()
                    ?: runCatching { Instant.parse(ra).epochSecond }.getOrNull()
                target?.minus(nowSec)
            }
            if (seconds != null && seconds > 0L) return seconds.coerceAtMost(604_800L) * 1000L
        }

        // 2. X-RateLimit-Reset header (Unix epoch or delta seconds)
        val rl = rateLimitResetHeader?.trim().orEmpty()
        if (rl.isNotEmpty()) {
            rl.toLongOrNull()?.let { raw ->
                val secs = if (raw > 1_000_000_000L) (raw - nowSec) else raw
                if (secs > 0L) return secs.coerceIn(1L, 604_800L) * 1000L
            }
        }

        // 3. JSON extras.wait_seconds / extras.time_left
        val body = bodyText.orEmpty()
        if (body.isNotBlank()) {
            if (body.trimStart().startsWith("{")) {
                val json = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull()
                val extras = json?.get("extras") as? JsonObject ?: json
                for (key in listOf("wait_seconds", "time_left")) {
                    val seconds = (extras?.get(key) as? JsonPrimitive)?.content?.trim()?.toDoubleOrNull()
                    if (seconds != null && seconds.isFinite() && seconds > 0) {
                        return kotlin.math.ceil(seconds.coerceAtMost(604_800.0)).toLong() * 1000L
                    }
                }
            }
            // 4. CN / EN text hints (秒/分/小时/天, seconds/minutes/hours/days)
            cnWaitRegex.find(body)?.let { m ->
                val n = (m.groupValues[1].ifEmpty { m.groupValues[3] }).toLongOrNull() ?: 0L
                val unit = m.groupValues[2].ifEmpty { m.groupValues[4] }
                if (n > 0L) {
                    val secs = when {
                        unit == "天" -> n * 86_400L
                        unit == "小时" -> n * 3_600L
                        unit.startsWith("分") -> n * 60L
                        else -> n
                    }
                    return secs.coerceIn(1L, 604_800L) * 1000L
                }
            }
            enWaitRegex.find(body)?.let { m ->
                val n = m.groupValues[1].toLongOrNull() ?: 0L
                val unit = m.groupValues[2].lowercase()
                if (n > 0L) {
                    val secs = when {
                        unit.startsWith("day") -> n * 86_400L
                        unit.startsWith("hour") || unit.startsWith("hr") -> n * 3_600L
                        unit.startsWith("min") -> n * 60L
                        else -> n
                    }
                    return secs.coerceIn(1L, 604_800L) * 1000L
                }
            }
        }

        return null
    }

    fun resetOnNetworkChange() {
        verifyCoordinator.resetOnHealthyResponse()
        timeoutBlackholeDetector.noteHealthyResponse()
        backgroundChallengeTracker.reset()
        challengeLoopDetector.reset(clearDismiss = false)
        runUiSafeStateWrite { challengeLoopHintVisible = false }
        echDirectMicroPacer.reset()
        clearCsrfCooldown()
        clearMediaCooldown()
        // The existing snooze checks the effective network signature when next consulted.
        CfClearanceAuthority.reset()
    }

    fun resetForTesting() {
        verifyCoordinator.resetForTesting()
        cf429Classifier.reset()
        slidingWindowPacer.reset()
        echDirectMicroPacer.reset()
        apiTokenBucket.reset()
        mediaTokenBucket.reset()
        priorityGate.resetForTesting()
        timeoutBlackholeDetector.resetForTesting()
        backgroundChallengeTracker.reset()
        challengeLoopDetector.reset(clearDismiss = true)
        runUiSafeStateWrite { challengeLoopHintVisible = false }
        echDirectMicroPacer.reset()
        clearCsrfCooldown()
        clearMediaCooldown()
        clearVerifyAttentionAndSnooze()
        lastUserTypingAtMs = 0L
        imeComposingActive = false
        activeComposerOpenedAtMs = 0L
        pendingInteractiveVerifyFromBackground = false
    }
}
