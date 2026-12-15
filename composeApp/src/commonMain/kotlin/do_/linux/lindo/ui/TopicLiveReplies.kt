package do_.linux.lindo.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import do_.linux.lindo.core.connect.UserPresenceService
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicTailRefresh
import do_.linux.lindo.core.network.ApiFailureKind
import do_.linux.lindo.core.network.ApiReadException
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.network.discourseMessageBus
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull

internal data class NewReplyNotice(val first: Int, val count: Int)
private const val quietInterval = 60_000L
private const val activeInterval = 30_000L

private class ReaderSyncClock {
    var checked = System.currentTimeMillis()
    var retryAt = 0L
    var failures = 0
    var activeUntil = 0L
    var idleEmptyPolls = 0
}

@Composable
internal fun rememberLiveTopicReplies(
    topicId: Int, detail: TopicDetailModel?, enabled: Boolean, atTail: (Int) -> Boolean,
    onNewPosts: ((Int, List<PostItemModel>) -> Unit)?, onTopicEdited: (suspend (Int) -> Unit)?
): MutableState<NewReplyNotice?> {
    val generation = UserApiKeyAuthManager.sessionGeneration
    val clock = remember(topicId, generation) { ReaderSyncClock() }
    val notice = remember(clock) { mutableStateOf<NewReplyNotice?>(null) }
    val currentDetail by rememberUpdatedState(detail)
    val atCurrentTail by rememberUpdatedState(atTail)
    val refreshEdited by rememberUpdatedState(onTopicEdited)
    val applyPosts by rememberUpdatedState(onNewPosts)
    val active = enabled && PlatformSessionRecovery.networkAvailable && UserPresenceService.isForegroundState
    LaunchedEffect(clock, active) {
        if (!active) return@LaunchedEffect
        val edited = AtomicBoolean(false)
        val signals = Channel<Unit>(Channel.CONFLATED)
        val unsubscribe = discourseMessageBus.subscribe("/topic/$topicId") { data, _ ->
            when (((data as? JsonObject)?.get("type") as? JsonPrimitive)?.content) {
                "created" -> signals.trySend(Unit)
                "revised", "destroyed" -> if (onTopicEdited != null) {
                    edited.set(true)
                    signals.trySend(Unit)
                }
            }
        }
        try {
            val elapsed = System.currentTimeMillis() - clock.checked
            var wait = if (elapsed >= activeInterval) 1200L else quietInterval - elapsed
            var reconcile = true
            while (isActive) {
                val signalled = withTimeoutOrNull(wait) { signals.receive(); true } == true
                if (signalled) {
                    delay(maxOf(1000L, clock.checked + 4500L - System.currentTimeMillis()))
                    signals.tryReceive()
                    reconcile = true
                }
                val now = System.currentTimeMillis()
                val fallbackIdleInterval = (quietInterval * (clock.idleEmptyPolls + 1).coerceAtMost(5)).coerceAtMost(300_000L)
                wait = if (now < clock.activeUntil) activeInterval else fallbackIdleInterval
                if (!reconcile && !discourseMessageBus.topicFallbackNeeded) continue
                val cooldown = maxOf(clock.retryAt - now, LinuxDoRepository.getTransientRateLimitRemainingMs())
                if (cooldown > 0) {
                    delay(cooldown)
                    wait = 1L
                    continue
                }
                if (LinuxDoRepository.shouldPauseForSiteVerification("https://linux.do/t/$topicId/posts.json") ||
                    NetworkPolicyEngine.verifyCoordinator.isActive()) continue
                val snapshot = currentDetail?.takeIf { it.id == topicId } ?: continue
                val after = TopicTailRefresh.liveTailFloor(snapshot)
                if (after <= 0) continue
                clock.checked = System.currentTimeMillis()
                try {
                    if (edited.getAndSet(false)) {
                        refreshEdited?.invoke(topicId)
                        continue
                    }
                    val page = LinuxDoRepository.fetchNewTopicReplies(
                        topicId, after, snapshot.posts.associate { it.userId to it.authorBadges }, snapshot.lastReadPostNumber
                    )
                    ensureActive()
                    if (UserApiKeyAuthManager.sessionGeneration != generation) return@LaunchedEffect
                    val current = currentDetail?.takeIf { it.id == topicId } ?: continue
                    val fresh = TopicTailRefresh.newLiveReplies(current, page, maxOf(after, TopicTailRefresh.liveTailFloor(current)))
                    reconcile = fresh.isNotEmpty()
                    if (fresh.isNotEmpty()) {
                        clock.idleEmptyPolls = 0
                        if (!atCurrentTail(after)) {
                            val old = notice.value
                            notice.value = NewReplyNotice(
                                first = old?.first ?: fresh.first().postNumber, count = (old?.count ?: 0) + fresh.size
                            )
                        } else {
                            clock.activeUntil = System.currentTimeMillis() + 2 * quietInterval
                            wait = activeInterval
                        }
                        applyPosts?.invoke(topicId, fresh)
                    } else if (discourseMessageBus.topicFallbackNeeded) {
                        clock.idleEmptyPolls = (clock.idleEmptyPolls + 1).coerceAtMost(4)
                        wait = (quietInterval * (clock.idleEmptyPolls + 1)).coerceAtMost(300_000L)
                    }
                    clock.failures = 0
                    clock.retryAt = 0
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: ApiReadException) {
                    if (error.kind in setOf(ApiFailureKind.Authentication, ApiFailureKind.PermissionDenied,
                            ApiFailureKind.Verification) || error.isChallenge429) return@LaunchedEffect
                    val backoff = (quietInterval * (1L shl clock.failures.coerceAtMost(3))).coerceAtMost(300_000L)
                    clock.failures++
                    wait = maxOf(backoff, LinuxDoRepository.getTransientRateLimitRemainingMs())
                    clock.retryAt = System.currentTimeMillis() + wait
                    reconcile = true
                }
            }
        } finally {
            unsubscribe()
            signals.close()
        }
    }
    return notice
}
