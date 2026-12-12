package do_.linux.lindo.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.PostReplyLandingMode
import do_.linux.lindo.core.model.ReaderScrollAnchor
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicFilterTransition
import do_.linux.lindo.core.model.TopicRepliesFilterMode
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.computeAlignItemBottomScrollOffset
import do_.linux.lindo.core.model.mergeFetchedTailPostsWithFallback
import do_.linux.lindo.core.model.mergeJumpWindowDetail
import do_.linux.lindo.core.model.mergeTopicPosts
import do_.linux.lindo.core.model.planPostReplyPublish
import do_.linux.lindo.core.model.readerPostsStartItemIndex
import do_.linux.lindo.core.model.resolveJumpPostIndex
import do_.linux.lindo.core.model.resolveOptimisticInlineCacheCount
import do_.linux.lindo.core.model.resolveReaderPostLazyIndex
import do_.linux.lindo.core.model.resolveRestoredAnchorScrollTarget
import do_.linux.lindo.core.model.selectBelowGapAnchor
import do_.linux.lindo.core.model.shouldFetchMiddleGapFromBelow
import do_.linux.lindo.core.model.shouldPreserveBelowGapAnchor
import do_.linux.lindo.core.model.shouldUseTailJumpWindow
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.site.TopicLastViewedFloorStore
import do_.linux.lindo.core.site.VisibleFloorSlice
import do_.linux.lindo.core.site.resolveAnchorVisibleFloor
import do_.linux.lindo.core.render.DiscourseAstParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

internal val FloorHighlightedKey = SemanticsPropertyKey<Boolean>("FloorHighlighted")
internal var SemanticsPropertyReceiver.floorHighlighted by FloorHighlightedKey

internal const val POST_REPLY_HIGHLIGHT_DURATION_MS = 2_400L

internal data class PostPublishJumpRequest(
    val nonce: Long,
    val targetPostId: Int,
    val targetPostNumber: Int,
    val parentPostIdForInline: Int? = null,
    val parentFloorForInline: Int? = null
)

@Stable
internal class PostReplyJumpState {
    var highlightedInlineReplyId by mutableStateOf<Int?>(null)
    var forceExpandInlineParentId by mutableStateOf<Int?>(null)
    var postPublishJump by mutableStateOf<PostPublishJumpRequest?>(null)
    private var nonceCounter: Long = 0L

    val hasActiveJump: Boolean
        get() = postPublishJump != null

    fun nextNonce(): Long {
        nonceCounter += 1L
        return nonceCounter
    }

    fun cancelActiveJump() {
        postPublishJump = null
    }
}

/**
 * Consolidated state holder for manual floor jumps (`末楼`, `首楼`, slider, floor input,
 * inline-reply jump, and return-floor pill), extracted out of `CommunityTopicReaderPane` to keep
 * reader bytecode comfortably below the JVM 64KB limit and give `TopicFloorJumpEffect` a stable
 * nonce key immune to concurrent `posts` mutations.
 */
@Stable
internal class TopicFloorJumpState {
    var pendingJumpFloor by mutableStateOf<Int?>(null)
    var pendingJumpNonce by mutableStateOf(0L)
    var fetchingJumpWindow by mutableStateOf(false)
    var jumpSettling by mutableStateOf(false)
    var navigationError by mutableStateOf<String?>(null)
    var pendingReturnFloor by mutableStateOf<Int?>(null)
    var replyReturnFloor by mutableStateOf<Int?>(null)
    var highlightedFloor by mutableStateOf<Int?>(null)
    var pendingJumpRequiresExact by mutableStateOf(false)

    val isJumpBusy: Boolean
        get() = pendingJumpFloor != null || fetchingJumpWindow || jumpSettling

    fun bumpJumpNonce(): Long {
        pendingJumpNonce += 1L
        return pendingJumpNonce
    }

    fun clearPendingNavigation() {
        navigationError = null
        pendingJumpFloor = null
        pendingReturnFloor = null
        replyReturnFloor = null
        jumpSettling = false
    }
}

internal fun launchTopicFloorJump(
    number: Int,
    returnTo: Int?,
    exact: Boolean,
    isManualRetry: Boolean,
    summary: TopicSummary,
    totalFloorCount: Int,
    onlyOpFilter: Boolean,
    summaryFilter: Boolean,
    changingReaderFilter: Boolean,
    effectiveOpUsername: String,
    posts: List<PostItemModel>,
    streamIds: List<Int>,
    readerWindow: Any,
    currentReaderWindowProvider: () -> Any,
    latestDetailProvider: () -> TopicDetailModel?,
    floorJumpState: TopicFloorJumpState,
    replyJumpState: PostReplyJumpState,
    scope: CoroutineScope,
    onDetailUpdated: (TopicDetailModel) -> Unit
) {
    if (changingReaderFilter || floorJumpState.fetchingJumpWindow) return
    replyJumpState.cancelActiveJump()
    val retryingAfterNavError = isManualRetry || floorJumpState.navigationError != null
    floorJumpState.pendingJumpFloor = number
    floorJumpState.pendingReturnFloor = returnTo
    floorJumpState.pendingJumpRequiresExact = exact
    floorJumpState.navigationError = null
    floorJumpState.jumpSettling = false

    val useTail = shouldUseTailJumpWindow(
        targetNumber = number,
        totalFloorCount = totalFloorCount,
        exact = exact,
        returnTo = returnTo,
        streamIds = streamIds
    )
    val loadedTarget = if (useTail) {
        posts.find { it.id == streamIds.last() }
    } else {
        posts.find { it.postNumber == number }
    }
    if (loadedTarget != null) {
        floorJumpState.pendingJumpFloor = loadedTarget.postNumber
        floorJumpState.bumpJumpNonce()
        return
    }

    floorJumpState.fetchingJumpWindow = true
    scope.launch {
        try {
            if (retryingAfterNavError) {
                LinuxDoRepository.prepareForManualRecovery()
            }
            var fetchedWindow: TopicDetailModel? = null
            var fetched: List<PostItemModel> = if (useTail) {
                LinuxDoRepository.fetchMoreTopicPosts(summary.id, streamIds.takeLast(20))
            } else {
                val window = LinuxDoRepository.fetchTopicDetail(
                    summary.id,
                    summary,
                    trackVisit = false,
                    filterUsername = effectiveOpUsername.takeIf { onlyOpFilter },
                    filterSummary = summaryFilter,
                    targetPostNumber = number
                )
                if (window.loadError != null) {
                    floorJumpState.navigationError = window.loadError
                    return@launch
                }
                fetchedWindow = window
                window.posts
            }
            // If tail stream IDs were stale/deleted, fall back cleanly to fetchTopicDetail
            if (useTail && fetched.isEmpty()) {
                val window = LinuxDoRepository.fetchTopicDetail(
                    summary.id,
                    summary,
                    trackVisit = false,
                    filterUsername = effectiveOpUsername.takeIf { onlyOpFilter },
                    filterSummary = summaryFilter,
                    targetPostNumber = number
                )
                if (window.loadError != null) {
                    floorJumpState.navigationError = window.loadError
                    return@launch
                }
                fetchedWindow = window
                fetched = window.posts
            }
            if (readerWindow !== currentReaderWindowProvider()) return@launch
            val current = latestDetailProvider()?.takeIf { it.id == summary.id } ?: return@launch
            val isFiltered = onlyOpFilter || summaryFilter
            val allowedIds = if (isFiltered && streamIds.isNotEmpty()) streamIds.toHashSet() else null
            val candidates = fetched
                .filter { allowedIds == null || it.postNumber == 1 || it.id in allowedIds }
                .sortedBy { it.postNumber }
            val index = if (useTail) {
                candidates.lastIndex.takeIf { it >= 0 }
            } else {
                resolveJumpPostIndex(candidates, number, allowNearestFallback = !exact && returnTo == null)
            }
            if (index == null) {
                floorJumpState.navigationError = when {
                    onlyOpFilter -> LinDoReaderCopy.FLOOR_NOT_IN_OP_ONLY.text
                    summaryFilter -> LinDoReaderCopy.FLOOR_NOT_IN_SUMMARY.text
                    else -> LinDoReaderCopy.FLOOR_TEMPORARILY_HIDDEN.text
                }
            } else {
                val mergedDetail = mergeJumpWindowDetail(
                    current = current,
                    window = fetchedWindow,
                    candidates = candidates,
                    isFiltered = isFiltered
                )
                onDetailUpdated(mergedDetail)
                floorJumpState.pendingJumpFloor = candidates[index].postNumber
                floorJumpState.fetchingJumpWindow = false
                floorJumpState.bumpJumpNonce()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (err: Throwable) {
            floorJumpState.navigationError = err.message?.takeIf { it.isNotBlank() }
                ?: LinDoReaderCopy.FLOOR_LOAD_FAILED.text
        } finally {
            floorJumpState.fetchingJumpWindow = false
        }
    }
}

/**
 * Dedicated manual floor-jump scroll & highlight controller keyed ONLY on
 * `floorJumpState.pendingJumpNonce` (never on `posts`), so concurrent MessageBus refreshes or
 * middle-gap updates never cancel `animateScrollToItem` mid-flight.
 */
@Composable
internal fun TopicFloorJumpEffect(
    floorJumpState: TopicFloorJumpState,
    isLoading: Boolean,
    hasLoadError: Boolean,
    posts: List<PostItemModel>,
    readerListState: LazyListState
) {
    val latestPosts by rememberUpdatedState(posts)
    val latestIsLoading by rememberUpdatedState(isLoading)
    val latestHasLoadError by rememberUpdatedState(hasLoadError)
    val latestListState by rememberUpdatedState(readerListState)

    LaunchedEffect(floorJumpState.highlightedFloor) {
        val currentHighlight = floorJumpState.highlightedFloor
        if (currentHighlight != null) {
            delay(POST_REPLY_HIGHLIGHT_DURATION_MS)
            if (floorJumpState.highlightedFloor == currentHighlight) {
                floorJumpState.highlightedFloor = null
            }
        }
    }

    LaunchedEffect(floorJumpState.pendingJumpNonce) {
        val nonce = floorJumpState.pendingJumpNonce
        if (nonce <= 0L) return@LaunchedEffect
        var waitMs = 0L
        while (true) {
            if (floorJumpState.navigationError != null || floorJumpState.pendingJumpNonce != nonce) return@LaunchedEffect
            val targetFloor = floorJumpState.pendingJumpFloor ?: return@LaunchedEffect
            if (!floorJumpState.fetchingJumpWindow &&
                resolveJumpPostIndex(latestPosts, targetFloor, allowNearestFallback = false) != null
            ) {
                break
            }
            if (waitMs >= 4_000L) break
            delay(16L)
            waitMs += 16L
        }
        if (floorJumpState.fetchingJumpWindow || floorJumpState.navigationError != null ||
            floorJumpState.pendingJumpNonce != nonce
        ) return@LaunchedEffect

        val number = floorJumpState.pendingJumpFloor ?: return@LaunchedEffect
        val curPosts = latestPosts
        val index = resolveJumpPostIndex(curPosts, number, allowNearestFallback = false)
            ?: resolveJumpPostIndex(curPosts, number, allowNearestFallback = !floorJumpState.pendingJumpRequiresExact)
            ?: return@LaunchedEffect
        val startIdx = readerPostsStartItemIndex(
            isLoading = latestIsLoading,
            postsEmpty = curPosts.isEmpty(),
            hasLoadError = latestHasLoadError
        )
        val itemIndex = if (index == 0 && curPosts[index].postNumber == 1) 0 else startIdx + index

        floorJumpState.jumpSettling = true
        try {
            withFrameNanos { }
            if (kotlin.math.abs(itemIndex - latestListState.firstVisibleItemIndex) <= 4) {
                latestListState.animateScrollToItem(itemIndex)
            } else {
                latestListState.scrollToItem(itemIndex)
            }
            floorJumpState.replyReturnFloor = floorJumpState.pendingReturnFloor
            floorJumpState.highlightedFloor = curPosts[index].postNumber
            floorJumpState.pendingJumpFloor = null
            floorJumpState.pendingReturnFloor = null

            // Hold jumpSettling briefly so middle-gap nearGap never fires on the pre-scroll frame
            // while LazyColumn finishes laying out the target floor; abort immediately on user scroll.
            withFrameNanos { }
            var settleMs = 0L
            while (settleMs < 240L) {
                if (latestListState.isScrollInProgress) break
                delay(40L)
                settleMs += 40L
            }
        } finally {
            if (floorJumpState.pendingJumpNonce == nonce) {
                floorJumpState.jumpSettling = false
            }
        }
    }
}

/**
 * Extracted middle-gap row & auto-loader from `CommunityTopicReaderPane`.
 * Suppresses auto-fetch during any manual floor jump or post-reply jump, and derives `fromBelow`
 * from viewport geometry + center-of-viewport floor rather than just `item.bottom <= start + 160dp`.
 */
@Composable
internal fun TopicMiddleGapSlot(
    upperPost: PostItemModel,
    gapIds: List<Int>,
    failure: String?,
    readerListState: LazyListState,
    floorByPostId: Map<Int, Int>,
    isLoadingMorePosts: Boolean,
    isLoadingGapPosts: Boolean,
    isJumpSuppressed: Boolean,
    onRequestGap: (gapIds: List<Int>, fromBelow: Boolean, retry: Boolean) -> Unit
) {
    val palette = LocalPalette.current
    val margin = with(LocalDensity.current) { 160.dp.roundToPx() }
    val nearGap by remember(readerListState, upperPost.id, margin) {
        derivedStateOf {
            val layout = readerListState.layoutInfo
            val item = layout.visibleItemsInfo.firstOrNull { it.key == upperPost.id }
            item != null && item.offset + item.size in
                (layout.viewportStartOffset - margin)..(layout.viewportEndOffset + margin)
        }
    }
    fun dispatchGap(retry: Boolean = false) {
        val layout = readerListState.layoutInfo
        val item = layout.visibleItemsInfo.firstOrNull { it.key == upperPost.id }
        val topmostFloor = layout.visibleItemsInfo.firstNotNullOfOrNull { info ->
            floorByPostId[info.key as? Int]
        }
        val fromBelow = shouldFetchMiddleGapFromBelow(
            upperItemOffsetPx = item?.offset,
            upperItemSizePx = item?.size,
            viewportStartOffset = layout.viewportStartOffset,
            viewportEndOffset = layout.viewportEndOffset,
            topmostVisibleFloor = topmostFloor,
            upperPostNumber = upperPost.postNumber
        )
        onRequestGap(gapIds, fromBelow, retry)
    }
    LaunchedEffect(
        nearGap,
        gapIds.first(),
        gapIds.last(),
        failure,
        isLoadingMorePosts,
        isLoadingGapPosts,
        isJumpSuppressed
    ) {
        if (nearGap && failure == null && !isJumpSuppressed) {
            dispatchGap(retry = false)
        }
    }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (failure != null) Modifier.clickable { dispatchGap(retry = true) } else Modifier)
            .padding(vertical = 8.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically
        ) {
            LinDoMascot(
                state = if (failure == null) LinDoMascotState.Loading else LinDoMascotState.NetworkError,
                compact = true,
                size = 20.dp,
                animate = failure == null
            )
            Spacer(Modifier.width(7.dp))
            Text(
                text = if (failure == null) LinDoCommonCopy.LOADING.text else "$failure · 点击重试",
                fontSize = 12.sp,
                color = palette.inkSecondary
            )
        }
    }
}

/**
 * Bookmark toggle extracted out of `CommunityTopicReaderPane` that applies updates against
 * `latestDetailProvider()` rather than a stale pre-suspend snapshot so concurrent pagination or
 * new replies are never overwritten.
 */
internal fun launchTopicBookmarkToggle(
    topicId: Int,
    value: Boolean,
    currentDetailSnapshot: TopicDetailModel?,
    existingBookmarkId: Int?,
    latestDetailProvider: () -> TopicDetailModel?,
    scope: CoroutineScope,
    onBusyChanged: (Boolean) -> Unit,
    onErrorChanged: (String?) -> Unit,
    onBookmarkedChanged: (Boolean, Int?) -> Unit,
    onDetailUpdated: (TopicDetailModel) -> Unit,
    onDismissRemoveDialog: () -> Unit
) {
    onBusyChanged(true)
    onErrorChanged(null)
    val opPostId = currentDetailSnapshot?.posts?.firstOrNull { it.postNumber == 1 }?.id
        ?: currentDetailSnapshot?.streamIds?.firstOrNull()
    scope.launch {
        try {
            if (
                LinuxDoRepository.setTopicBookmark(
                    topicId = topicId,
                    bookmarked = value,
                    firstPostId = opPostId,
                    existingBookmarkId = existingBookmarkId
                )
            ) {
                val nextBookmarkId = if (value) LinuxDoRepository.cachedTopicBookmarkId(topicId) else null
                onBookmarkedChanged(value, nextBookmarkId)
                val targetDetail = latestDetailProvider()?.takeIf { it.id == topicId } ?: currentDetailSnapshot
                targetDetail?.let { cur ->
                    val updatedPosts = if (opPostId != null) {
                        cur.posts.map { p ->
                            if (p.id == opPostId) p.copy(bookmarkedByMe = value, bookmarkId = nextBookmarkId)
                            else p
                        }
                    } else {
                        cur.posts
                    }
                    onDetailUpdated(
                        cur.copy(
                            bookmarked = value,
                            bookmarkId = nextBookmarkId,
                            posts = updatedPosts
                        )
                    )
                }
                onDismissRemoveDialog()
            } else {
                onErrorChanged(LinuxDoRepository.lastMutationErrorOr(LinDoReaderCopy.BOOKMARK_FAILED.text))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            onErrorChanged(error.message ?: LinDoReaderCopy.BOOKMARK_FAILED.text)
        } finally {
            onBusyChanged(false)
        }
    }
}

/**
 * Unified post-publish handler extracted out of `CommunityTopicReaderPane` (to keep reader method
 * bytecode well below the JVM 64KB limit) that implements both Case 1 (inline reply under loaded
 * floor `#K`, `K >= 2`) and Case 2 (tail floor `#N` with real tail-window fetch on paginated topics),
 * plus automatic filter reset (`ONLY_OP` / `SUMMARY` -> `ALL`) and `cachedAllDetail` sync.
 */
internal fun handleTopicReplyPublished(
    topicId: Int,
    summary: TopicSummary,
    newPost: PostItemModel,
    requestedReplyToPostNumber: Int?,
    latestDetailProvider: () -> TopicDetailModel?,
    filterMode: TopicRepliesFilterMode,
    cachedAllDetail: TopicDetailModel?,
    inlineReplyCache: MutableMap<Int, InlineReplyResult>,
    jumpState: PostReplyJumpState,
    scope: CoroutineScope,
    onResetFilterToAll: (TopicDetailModel?) -> Unit,
    onDetailUpdated: (TopicDetailModel) -> Unit,
    onRefreshFallback: () -> Unit
) {
    val currentDetail = latestDetailProvider()
    if (currentDetail == null) {
        onRefreshFallback()
        return
    }

    val wasFiltered = filterMode != TopicRepliesFilterMode.ALL
    val hasCachedAll = wasFiltered && cachedAllDetail != null && cachedAllDetail.id == topicId
    val baseDetail = if (hasCachedAll) {
        TopicFilterTransition.applyFilterResult(currentDetail, cachedAllDetail!!)
    } else {
        currentDetail
    }

    val plan = planPostReplyPublish(
        currentDetail = baseDetail,
        newPost = newPost,
        requestedReplyToPostNumber = requestedReplyToPostNumber,
        existingInlineCachedPostsProvider = { parentId -> inlineReplyCache[parentId]?.posts.orEmpty() }
    )

    if (plan.mode == PostReplyLandingMode.INLINE_UNDER_PARENT &&
        plan.parentPostId != null &&
        plan.updatedInlineReplyCount != null
    ) {
        val cacheCount = resolveOptimisticInlineCacheCount(
            updatedReplyCount = plan.updatedInlineReplyCount,
            mergedInlineCount = plan.mergedInlineReplies.size
        )
        inlineReplyCache[plan.parentPostId] = InlineReplyResult(
            count = cacheCount,
            posts = plan.mergedInlineReplies,
            error = null,
            isChallenge429 = false
        )
    }

    if (wasFiltered) {
        onResetFilterToAll(plan.updatedDetail)
    }
    onDetailUpdated(plan.updatedDetail)

    jumpState.postPublishJump = PostPublishJumpRequest(
        nonce = jumpState.nextNonce(),
        targetPostId = plan.effectivePublishedPost.id,
        targetPostNumber = plan.effectivePublishedPost.postNumber,
        parentPostIdForInline = plan.parentPostId,
        parentFloorForInline = plan.parentPostNumber
    )

    if (plan.needsTailFetch && plan.tailFetchIds.isNotEmpty()) {
        scope.launch {
            val fetchedTail = try {
                val knownAuthorBadges = plan.updatedDetail.posts.associate { it.userId to it.authorBadges }
                LinuxDoRepository.fetchMoreTopicPosts(topicId, plan.tailFetchIds, knownAuthorBadges)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                emptyList()
            }
            val latest = latestDetailProvider()
            if (latest == null || latest.id != topicId) return@launch
            val mergedPosts = mergeFetchedTailPostsWithFallback(
                existingPosts = latest.posts,
                fetchedTailPosts = fetchedTail,
                publishedPost = plan.effectivePublishedPost
            )
            val mergedDetail = latest.copy(posts = mergedPosts)
            if (wasFiltered) {
                onResetFilterToAll(mergedDetail)
            }
            onDetailUpdated(mergedDetail)
        }
    } else if (wasFiltered && !hasCachedAll) {
        scope.launch {
            val refreshed = try {
                LinuxDoRepository.fetchTopicDetail(
                    topicId = topicId,
                    summaryFallback = summary,
                    trackVisit = false,
                    targetPostNumber = plan.effectivePublishedPost.postNumber
                )
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                return@launch
            }
            if (refreshed.loadError != null) return@launch
            val latest = latestDetailProvider()
            if (latest == null || latest.id != topicId) return@launch
            val mergedPosts = mergeFetchedTailPostsWithFallback(
                existingPosts = refreshed.posts,
                fetchedTailPosts = emptyList(),
                publishedPost = plan.effectivePublishedPost
            )
            val mergedDetail = refreshed.copy(posts = mergedPosts)
            onResetFilterToAll(mergedDetail)
            onDetailUpdated(mergedDetail)
            // Re-bump jump nonce so PostPublishJumpEffect re-aligns cleanly to the full ALL-mode list index.
            jumpState.postPublishJump = PostPublishJumpRequest(
                nonce = jumpState.nextNonce(),
                targetPostId = plan.effectivePublishedPost.id,
                targetPostNumber = plan.effectivePublishedPost.postNumber,
                parentPostIdForInline = plan.parentPostId,
                parentFloorForInline = plan.parentPostNumber
            )
        }
    }
}

/** Prepare only the incoming edge. Otherwise the first measure sees empty text and
 * enlarges the preceding row after the visible floor has already been positioned. */
internal suspend fun prepareReaderPageEdge(posts: List<PostItemModel>, earlier: Boolean) {
    if (posts.isEmpty()) return
    withContext(Dispatchers.Default) {
        val ordered = posts.sortedBy { it.postNumber }
        val edge = if (earlier) ordered.takeLast(6) else ordered.take(6)
        for (post in edge) {
            ensureActive()
            if (post.cookedHtml.length <= 32_000) {
                DiscourseAstParser.parseOrGetCached(post.id, post.cookedHtml)
            }
        }
    }
}

/**
 * A pagination callback can run a measure before LazyColumn receives the new items.
 * Keep the target with its exact batch and consume it in the composition's SideEffect.
 * A request against the old item count can otherwise jump to the old last floor.
 */
internal class ReaderPageAnchor {
    private var pending: Pair<List<PostItemModel>, ReaderScrollAnchor>? = null

    fun capture(posts: List<PostItemModel>, anchor: ReaderScrollAnchor) {
        pending = posts to anchor
    }

    fun applyIfReady(list: LazyListState, posts: List<PostItemModel>, loading: Boolean, hasError: Boolean) {
        val (batch, anchor) = pending ?: return
        if (posts !== batch) return
        pending = null
        // When the first item is the target, stable keys already preserve its position and fling.
        val leading = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == list.firstVisibleItemIndex }
        if (leading?.key == anchor.postId) return
        val start = readerPostsStartItemIndex(loading, posts.isEmpty(), hasError)
        resolveRestoredAnchorScrollTarget(posts, anchor, start)?.let {
            list.requestScrollToItem(it.itemIndex, it.scrollOffsetPx)
        }
    }
}

/**
 * Loads a middle-gap batch of posts and preserves the visible below-gap floor's exact pixel anchor
 * whenever [fromBelow] is true OR the user's topmost visible floor is already strictly below the
 * newly inserted batch (e.g., after jumping to `末楼` while a prior gap fetch was still in flight).
 */
internal fun launchMiddleGapBatchLoad(
    current: TopicDetailModel,
    gapIds: List<Int>,
    fromBelow: Boolean,
    batch: List<Int>,
    readerWindow: Any,
    currentReaderWindowProvider: () -> Any,
    readerListState: LazyListState,
    currentReaderListStateProvider: () -> LazyListState,
    latestDetailProvider: () -> TopicDetailModel?,
    pageAnchor: ReaderPageAnchor,
    scope: CoroutineScope,
    failedGaps: MutableMap<Int, String>,
    onAppliedGapBatch: (List<Int>) -> Unit,
    onDetailUpdated: (TopicDetailModel) -> Unit,
    onLoadingChanged: (Boolean) -> Unit
) {
    onLoadingChanged(true)
    failedGaps.remove(gapIds.first())
    scope.launch {
        try {
            val badges = current.posts.associate { it.userId to it.authorBadges }
            val more = LinuxDoRepository.fetchMoreTopicPosts(current.id, batch, badges)
            prepareReaderPageEdge(more, earlier = fromBelow)
            val latest = latestDetailProvider() ?: return@launch
            if (readerWindow !== currentReaderWindowProvider() ||
                readerListState !== currentReaderListStateProvider() ||
                latest.id != current.id
            ) {
                return@launch
            }
            val missing = batch.toSet() - more.map { it.id }.toSet() - latest.posts.map { it.id }.toSet()
            val prevPosts = latest.posts
            val anchor = if (more.isNotEmpty()) {
                val visibleAnchors = readerListState.layoutInfo.visibleItemsInfo.mapNotNull { info ->
                    val pid = info.key as? Int ?: return@mapNotNull null
                    ReaderScrollAnchor(postId = pid, scrollOffsetPx = info.offset)
                }
                if (shouldPreserveBelowGapAnchor(fromBelow, prevPosts, more, visibleAnchors)) {
                    selectBelowGapAnchor(
                        prevPosts = prevPosts,
                        insertedPosts = more,
                        visiblePostOffsets = visibleAnchors
                    )
                } else {
                    null
                }
            } else {
                null
            }
            val merged = mergeTopicPosts(prevPosts, more)
            onAppliedGapBatch(batch)
            if (anchor != null && merged.size > prevPosts.size) pageAnchor.capture(merged, anchor)
            onDetailUpdated(
                latest.copy(
                    posts = merged,
                    streamIds = if (missing.isEmpty()) latest.streamIds else latest.streamIds.filterNot { it in missing }
                )
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            failedGaps[gapIds.first()] = error.message ?: LinDoReaderCopy.FLOOR_LOAD_FAILED.text
        } finally {
            onLoadingChanged(false)
        }
    }
}

/**
 * Extracted from `CommunityTopicReaderPane` to keep its JVM bytecode comfortably below 64KB:
 * handles initial target-floor landing (including Boost/reaction footer alignment), resume banner
 * dismissal, and persistent last-viewed reading floor tracking (GitHub #3).
 */
@Composable
internal fun TopicReaderTargetAndHistoryEffects(
    topicId: Int,
    detail: TopicDetailModel?,
    filterMode: TopicRepliesFilterMode,
    changingReaderFilter: Boolean,
    targetPostNumber: Int?,
    targetPostFooter: Boolean,
    resumedFromHistory: Boolean,
    targetFloorJumpNonce: Int,
    posts: List<PostItemModel>,
    floorByPostId: Map<Int, Int>,
    readerListState: LazyListState,
    jumpedToTargetFloor: Boolean,
    onJumpedToTargetFloor: () -> Unit,
    resumedFloorBanner: Int?,
    onResumedFloorBannerChange: (Int?) -> Unit,
    onHighlightFloor: (Int?) -> Unit
) {
    val readerDensity = LocalDensity.current

    LaunchedEffect(topicId, targetPostNumber, targetPostFooter, resumedFromHistory, targetFloorJumpNonce, posts.size) {
        val targetFloor = targetPostNumber
        if (!jumpedToTargetFloor && targetFloor != null && (targetFloor > 1 || targetPostFooter) && posts.isNotEmpty()) {
            val targetIdx = resolveJumpPostIndex(posts, targetFloor, allowNearestFallback = true)
            if (targetIdx != null) {
                onJumpedToTargetFloor()
                val targetPost = posts[targetIdx]
                onHighlightFloor(targetPost.postNumber)
                if (targetPostFooter) {
                    val targetPostKey = targetPost.id
                    val targetPostItemIndex = targetIdx + 1
                    val footerBreathingPx = with(readerDensity) { 84.dp.roundToPx() }
                    if (readerListState.layoutInfo.visibleItemsInfo.none { it.key == targetPostKey }) {
                        readerListState.scrollToItem(targetPostItemIndex, 0)
                    }
                    suspend fun alignPostFooterOnce(): Int? {
                        val layout = readerListState.layoutInfo
                        val itemInfo = layout.visibleItemsInfo.firstOrNull { it.key == targetPostKey }
                            ?: return null
                        val viewportHeight = (layout.viewportEndOffset - layout.viewportStartOffset).coerceAtLeast(1)
                        if (targetIdx == 0 && itemInfo.size <= viewportHeight - footerBreathingPx) {
                            val headerSize = layout.visibleItemsInfo.firstOrNull { it.index == 0 }?.size ?: 0
                            if (headerSize > 0 && headerSize + itemInfo.size <= viewportHeight - footerBreathingPx) {
                                if (readerListState.firstVisibleItemIndex != 0 || readerListState.firstVisibleItemScrollOffset != 0) {
                                    readerListState.scrollToItem(0, 0)
                                }
                            } else if (readerListState.firstVisibleItemIndex != itemInfo.index || readerListState.firstVisibleItemScrollOffset != 0) {
                                readerListState.scrollToItem(itemInfo.index, 0)
                            }
                            return itemInfo.size
                        }
                        val desiredOffset = (itemInfo.size - viewportHeight + footerBreathingPx).coerceAtLeast(0)
                        if (readerListState.firstVisibleItemIndex != itemInfo.index ||
                            kotlin.math.abs(readerListState.firstVisibleItemScrollOffset - desiredOffset) > 12
                        ) {
                            readerListState.scrollToItem(itemInfo.index, desiredOffset)
                        }
                        return itemInfo.size
                    }
                    withFrameNanos { }
                    var lastMeasuredSize = alignPostFooterOnce() ?: -1
                    val followStartMs = System.currentTimeMillis()
                    while (System.currentTimeMillis() - followStartMs < 1_200L) {
                        if (readerListState.isScrollInProgress) break
                        delay(120L)
                        if (readerListState.isScrollInProgress) break
                        val curSize = readerListState.layoutInfo.visibleItemsInfo
                            .firstOrNull { it.key == targetPostKey }?.size
                        if (curSize != null && curSize != lastMeasuredSize) {
                            lastMeasuredSize = alignPostFooterOnce() ?: curSize
                        }
                    }
                } else {
                    val expectedItemIndex = if (targetIdx == 0) 0 else targetIdx + 1
                    if (readerListState.firstVisibleItemIndex != expectedItemIndex) {
                        readerListState.scrollToItem(expectedItemIndex)
                    }
                }
                if (resumedFromHistory && !targetPostFooter && targetPost.postNumber > 1) {
                    onResumedFloorBannerChange(targetPost.postNumber)
                }
            }
        }
    }
    LaunchedEffect(resumedFloorBanner) {
        if (resumedFloorBanner != null) {
            delay(4_200L)
            onResumedFloorBannerChange(null)
        }
    }
    LaunchedEffect(readerListState, resumedFloorBanner) {
        if (resumedFloorBanner == null) return@LaunchedEffect
        snapshotFlow { readerListState.isScrollInProgress }
            .collect { scrolling ->
                if (scrolling) onResumedFloorBannerChange(null)
            }
    }

    val canPersistReadingFloor = detail?.id == topicId &&
        detail.loadError == null &&
        !detail.unavailable &&
        filterMode == TopicRepliesFilterMode.ALL &&
        !changingReaderFilter &&
        posts.isNotEmpty() &&
        (targetPostNumber == null || (targetPostNumber <= 1 && !targetPostFooter) || jumpedToTargetFloor)
    LaunchedEffect(topicId, canPersistReadingFloor, readerListState, floorByPostId, posts.firstOrNull()?.postNumber) {
        if (!canPersistReadingFloor) return@LaunchedEffect
        val firstLoadedFloor = posts.firstOrNull()?.postNumber
        snapshotFlow {
            val layout = readerListState.layoutInfo
            val slices = layout.visibleItemsInfo.mapNotNull { info ->
                val floorNum = floorByPostId[info.key as? Int] ?: return@mapNotNull null
                VisibleFloorSlice(
                    floor = floorNum,
                    offsetPx = info.offset,
                    sizePx = info.size
                )
            }
            resolveAnchorVisibleFloor(
                firstVisibleItemIndex = readerListState.firstVisibleItemIndex,
                firstVisibleItemScrollOffset = readerListState.firstVisibleItemScrollOffset,
                firstLoadedFloor = firstLoadedFloor,
                visiblePostSlices = slices,
                viewportStartOffset = 0
            )
        }.collectLatest { anchorFloor ->
            if (anchorFloor != null && anchorFloor > 0) {
                TopicLastViewedFloorStore.record(topicId, anchorFloor)
                delay(450L)
                TopicLastViewedFloorStore.flushPendingPersist()
            }
        }
    }
    DisposableEffect(topicId) {
        onDispose {
            TopicLastViewedFloorStore.flushPendingPersist()
        }
    }
}

/**
 * Dedicated post-publish scroll & highlight controller keyed ONLY on `jumpState.postPublishJump?.nonce`
 * (never on `posts`), so concurrent MessageBus refreshes or layout updates never cancel a
 * post-reply jump mid-flight. Waits cleanly for sheet dismissal, target item arrival, Compose
 * frame commit, and IME collapse / viewport stabilization, aborting immediately on user drag.
 */
@Composable
internal fun PostPublishJumpEffect(
    jumpState: PostReplyJumpState,
    showReplySheet: Boolean,
    isTopicImeVisible: Boolean,
    isLoading: Boolean,
    hasLoadError: Boolean,
    posts: List<PostItemModel>,
    readerListState: LazyListState,
    onHighlightFloor: (Int?) -> Unit
) {
    val request = jumpState.postPublishJump
    val highlightedInlineReplyId = jumpState.highlightedInlineReplyId
    val latestShowReplySheet by rememberUpdatedState(showReplySheet)
    val latestImeVisible by rememberUpdatedState(isTopicImeVisible)
    val latestIsLoading by rememberUpdatedState(isLoading)
    val latestHasLoadError by rememberUpdatedState(hasLoadError)
    val latestPosts by rememberUpdatedState(posts)
    val latestListState by rememberUpdatedState(readerListState)
    val density = LocalDensity.current

    LaunchedEffect(highlightedInlineReplyId) {
        if (highlightedInlineReplyId != null) {
            delay(POST_REPLY_HIGHLIGHT_DURATION_MS)
            if (jumpState.highlightedInlineReplyId == highlightedInlineReplyId) {
                jumpState.highlightedInlineReplyId = null
            }
        }
    }

    LaunchedEffect(request?.nonce) {
        val active = request ?: return@LaunchedEffect
        val isInlineMode = active.parentPostIdForInline != null
        val anchorPostId = active.parentPostIdForInline ?: active.targetPostId
        try {
            var waitMs = 0L
            while (latestShowReplySheet || latestPosts.none { it.id == anchorPostId }) {
                if (waitMs >= 8_000L) return@LaunchedEffect
                delay(24L)
                waitMs += 24L
            }

            val parentId = active.parentPostIdForInline
            if (parentId != null) {
                jumpState.forceExpandInlineParentId = parentId
                jumpState.highlightedInlineReplyId = active.targetPostId
                onHighlightFloor(null)
            } else {
                onHighlightFloor(active.targetPostNumber)
                jumpState.highlightedInlineReplyId = null
            }

            withFrameNanos { }

            var imeSettleMs = 0L
            var lastViewportEnd = latestListState.layoutInfo.viewportEndOffset
            var stableTicks = 0
            while (imeSettleMs < 360L) {
                if (latestListState.isScrollInProgress) return@LaunchedEffect
                val curViewportEnd = latestListState.layoutInfo.viewportEndOffset
                if (!latestImeVisible && curViewportEnd == lastViewportEnd) {
                    stableTicks++
                    if (stableTicks >= 2) break
                } else {
                    stableTicks = 0
                    lastViewportEnd = curViewportEnd
                }
                delay(24L)
                imeSettleMs += 24L
            }
            if (latestListState.isScrollInProgress) return@LaunchedEffect
            withFrameNanos { }
            if (latestListState.isScrollInProgress) return@LaunchedEffect

            fun currentTargetLazyIndex(): Int? {
                val curPosts = latestPosts
                val layout = latestListState.layoutInfo
                val visibleMap = layout.visibleItemsInfo.associate { it.key to it.index }
                val startIdx = readerPostsStartItemIndex(
                    isLoading = latestIsLoading,
                    postsEmpty = curPosts.isEmpty(),
                    hasLoadError = latestHasLoadError
                )
                return resolveReaderPostLazyIndex(
                    posts = curPosts,
                    targetPostId = anchorPostId,
                    postsStartIndex = startIdx,
                    visibleItemIndexByKey = visibleMap
                )
            }

            val bottomBreathingPx = with(density) { 96.dp.roundToPx() }
            val initialIdx = currentTargetLazyIndex() ?: return@LaunchedEffect

            if (isInlineMode) {
                if (latestListState.layoutInfo.visibleItemsInfo.none { it.key == anchorPostId }) {
                    latestListState.scrollToItem(initialIdx, 0)
                    withFrameNanos { }
                }

                suspend fun alignInlineReplyBottomOnce(): Int? {
                    if (latestListState.isScrollInProgress) return null
                    val layout = latestListState.layoutInfo
                    val itemInfo = layout.visibleItemsInfo.firstOrNull { it.key == anchorPostId }
                        ?: return null
                    val viewportHeight = (layout.viewportEndOffset - layout.viewportStartOffset).coerceAtLeast(1)
                    val safeBottomLimit = layout.viewportEndOffset - bottomBreathingPx
                    val itemTop = itemInfo.offset
                    val itemBottom = itemInfo.offset + itemInfo.size
                    if (itemTop >= layout.viewportStartOffset && itemBottom <= safeBottomLimit) {
                        return itemInfo.size
                    }
                    val desiredOffset = computeAlignItemBottomScrollOffset(
                        itemSizePx = itemInfo.size,
                        viewportHeightPx = viewportHeight,
                        bottomBreathingPx = bottomBreathingPx
                    )
                    if (latestListState.firstVisibleItemIndex != itemInfo.index ||
                        kotlin.math.abs(latestListState.firstVisibleItemScrollOffset - desiredOffset) > 12
                    ) {
                        if (kotlin.math.abs(itemInfo.index - latestListState.firstVisibleItemIndex) <= 3) {
                            latestListState.animateScrollToItem(itemInfo.index, desiredOffset)
                        } else {
                            latestListState.scrollToItem(itemInfo.index, desiredOffset)
                        }
                    }
                    return itemInfo.size
                }

                var lastMeasuredSize = alignInlineReplyBottomOnce() ?: -1
                var followMs = 0L
                while (followMs < 432L) {
                    if (latestListState.isScrollInProgress) break
                    delay(48L)
                    followMs += 48L
                    if (latestListState.isScrollInProgress) break
                    val layout = latestListState.layoutInfo
                    val curInfo = layout.visibleItemsInfo.firstOrNull { it.key == anchorPostId }
                    val curSize = curInfo?.size
                    val sizeChanged = curSize != null && curSize != lastMeasuredSize
                    val bottomClipped = curInfo != null &&
                        curInfo.offset + curInfo.size > layout.viewportEndOffset - bottomBreathingPx / 2 &&
                        latestListState.canScrollForward
                    if (sizeChanged || bottomClipped) {
                        lastMeasuredSize = alignInlineReplyBottomOnce() ?: (curSize ?: lastMeasuredSize)
                    }
                }
            } else {
                val targetIdx = currentTargetLazyIndex() ?: return@LaunchedEffect
                val distance = kotlin.math.abs(targetIdx - latestListState.firstVisibleItemIndex)
                if (distance <= 6) {
                    latestListState.animateScrollToItem(targetIdx, 0)
                } else {
                    latestListState.scrollToItem(targetIdx, 0)
                }
                withFrameNanos { }

                var settleMs = 0L
                var prevViewportEnd = latestListState.layoutInfo.viewportEndOffset
                while (settleMs < 288L) {
                    if (latestListState.isScrollInProgress) break
                    delay(48L)
                    settleMs += 48L
                    if (latestListState.isScrollInProgress) break
                    val layout = latestListState.layoutInfo
                    val targetInfo = layout.visibleItemsInfo.firstOrNull { it.key == anchorPostId }
                    val viewportChanged = layout.viewportEndOffset != prevViewportEnd
                    prevViewportEnd = layout.viewportEndOffset
                    val needsRescroll = targetInfo == null ||
                        viewportChanged ||
                        (targetInfo.offset > layout.viewportEndOffset - bottomBreathingPx && latestListState.canScrollForward)
                    if (needsRescroll) {
                        val idxNow = currentTargetLazyIndex() ?: break
                        latestListState.scrollToItem(idxNow, 0)
                    }
                }
            }
        } finally {
            if (isInlineMode) {
                jumpState.forceExpandInlineParentId = null
            }
            if (jumpState.postPublishJump?.nonce == active.nonce) {
                jumpState.postPublishJump = null
            }
        }
    }
}
