package do_.linux.lindo.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicRepliesFilterMode
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import javax.swing.SwingUtilities
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class CommunityCustomizationTest {
    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    @Test fun mobileSettingsImmediatelyUpdateNavigationAndPersistOnDrop() =
        runDesktopComposeUiTest(width = 390, height = 900) {
            val original = CommunityCustomization.preferences
            val previousPersist = CommunityCustomization.onPersist
            val writes = mutableListOf<CustomizationPreferences>()
            var published = false
            try {
                assertFalse(CustomizationPreferences().showHomeMotto)
                CommunityCustomization.restore(false, false, null)
                CommunityCustomization.onPersist = { writes.add(it) }
                setContent {
                    Column {
                        CustomizationSetting()
                        GoogleM3NavigationBar(MainTab.HOME, onSelectTab = {}, onPublishClick = { published = true })
                    }
                }
                edt { onNodeWithText("佬友定制").performClick() }
                waitForIdle()
                edt {
                    onNodeWithText("自动打开首页第一帖").assertIsOff().performClick()
                    onNodeWithText("显示首页标语").assertIsOff().performClick()
                    onNodeWithText("保留多个打开的帖子").assertIsOff().performClick()
                }
                waitForIdle()
                assertTrue(CommunityCustomization.preferences.showHomeMotto)
                assertTrue(CommunityCustomization.preferences.autoOpenFirstTopic)
                assertTrue(CommunityCustomization.preferences.keepOpenTopics)
                onAllNodesWithContentDescription("拖动排序：发布", useUnmergedTree = true).assertCountEquals(0)
                edt { onNodeWithText("导航顺序").performClick() }
                waitForIdle()
                val handle = onNodeWithContentDescription("拖动排序：发布", useUnmergedTree = true)
                val neighbour = onNodeWithContentDescription("拖动排序：发现", useUnmergedTree = true)
                val originalTop = handle.fetchSemanticsNode().boundsInRoot.top
                edt {
                    handle.performTouchInput {
                        down(center)
                        moveBy(Offset(0f, -height.toFloat() * 1.25f))
                    }
                }
                waitForIdle()
                assertEquals(3, writes.size)
                assertTrue(handle.fetchSemanticsNode().boundsInRoot.top < originalTop)
                assertEquals(originalTop, neighbour.fetchSemanticsNode().boundsInRoot.top, 1f)
                edt { handle.performTouchInput { up() } }
                waitForIdle()
                val expected = listOf(NavigationItem.HOME, NavigationItem.PUBLISH, NavigationItem.DISCOVER,
                    NavigationItem.MESSAGES, NavigationItem.PROFILE)
                assertEquals(expected, writes.last().navOrder)
                edt { onNodeWithText("导航顺序").performClick() }
                onNodeWithText(expected.joinToString(" · ") { it.label }).assertExists()
                val dock = hasAnyAncestor(hasTestTag("main_navigation_bar"))
                edt {
                    val publish = onNode(hasText("发布") and dock)
                    assertTrue(publish.fetchSemanticsNode().boundsInRoot.left <
                        onNode(hasText("发现") and dock).fetchSemanticsNode().boundsInRoot.left)
                    publish.performClick()
                }
                assertTrue(published)
                val saved = writes.last()
                CommunityCustomization.restore(saved.showHomeMotto, saved.keepOpenTopics,
                    saved.navOrder.joinToString(",") { it.name }, saved.autoOpenFirstTopic)
                assertEquals(saved, CommunityCustomization.preferences)
            } finally {
                CommunityCustomization.onPersist = null
                CommunityCustomization.update(original)
                CommunityCustomization.onPersist = previousPersist
            }
        }

    @Test fun activeAndBackgroundTopicsHaveSeparateTouchSizedCloseButtons() =
        runDesktopComposeUiTest(width = 390, height = 180) {
            val tabs = OpenTopicTabs()
            val first = TopicSummary(1, "甲", originalPoster = TopicUser(1, "reader"))
            tabs.open(first)
            tabs.open(first.copy(id = 2, title = "乙"))
            val closed = mutableListOf<Int>()
            setContent {
                OpenTopicBar(tabs, activeId = 1, select = { fail("关闭按钮触发了切换") }, close = {
                    closed.add(it)
                    tabs.remove(it)
                })
            }
            listOf("乙", "甲").forEach { title ->
                val close = onNodeWithContentDescription("关闭帖子：" + title)
                edt { close.assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp).performClick() }
                waitForIdle()
                close.assertDoesNotExist()
            }
            assertEquals(listOf(2, 1), closed)
        }

    @Test fun switchingReaderTabsRestoresTheSameVisibleReplyAndOffset() =
        runDesktopComposeUiTest(width = 390, height = 700) {
            val tabs = OpenTopicTabs()
            val summaries = listOf(1, 2).map { TopicSummary(it, "帖子$it", originalPoster = TopicUser(9, "reader")) }
            val details = summaries.map { topic ->
                val posts = (1..30).map { floor ->
                    PostItemModel(topic.id * 100 + floor, floor, 9, "reader", cookedHtml = "<p>正文 $floor</p>")
                }
                TopicDetailModel(topic.id, topic.title, "", postsCount = posts.size, posts = posts,
                    streamIds = posts.map { it.id })
            }
            summaries.forEach(tabs::open)
            val active = mutableStateOf(0)
            val resume = mutableStateOf<OpenTopicView?>(null)
            setContent {
                val index = active.value
                CommunityTopicReaderPane(summaries[index], details[index], isAuthorized = false,
                    isLoading = false, enableAnimations = false, showBackButton = false, pauseLiveUpdates = true,
                    onBack = {}, onRefresh = {}, onDetailUpdated = {}, onInspectBadge = {}, onInspectUser = {},
                    onRequestLogin = {}, openTabs = tabs, resumedTabView = resume.value)
            }
            val list = onNode(hasScrollToIndexAction())
            edt { list.performScrollToIndex(12) }
            waitForIdle()
            edt { list.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 27f) } }
            waitForIdle()
            val saved = requireNotNull(tabs.view(1))
            assertTrue(saved.firstIndex > 2 && saved.offset > 0)
            val savedFloor = tabs.floor(1)
            savePreview("reader-before")
            edt { active.value = 1 }
            waitForIdle()
            assertEquals(0, tabs.view(2)?.firstIndex)
            savePreview("reader-detail")
            edt {
                resume.value = saved
                active.value = 0
            }
            waitForIdle()
            savePreview("reader-after")
            assertEquals(saved.firstIndex, tabs.view(1)?.firstIndex)
            assertEquals(saved.offset, tabs.view(1)?.offset)
            assertEquals(savedFloor, tabs.floor(1))
        }

    @Test fun openTopicViewsKeepLoadedPostsFilterAndOffsetsUntilClosed() {
        val tabs = OpenTopicTabs()
        val first = TopicSummary(1, "甲", originalPoster = TopicUser(1, "reader"))
        val second = first.copy(id = 2)
        val reply = PostItemModel(25, 25, 1, "reader")
        val detail = TopicDetailModel(1, "甲", "", posts = listOf(reply))
        tabs.open(first)
        tabs.rememberView(detail, TopicRepliesFilterMode.ONLY_OP)
        tabs.rememberPosition(1, 4, 137)
        tabs.open(second)
        tabs.rememberView(detail.copy(id = 2), TopicRepliesFilterMode.ALL)
        tabs.rememberPosition(2, 1, 29)
        val updated = detail.copy(posts = detail.posts + reply.copy(id = 26, postNumber = 26))
        tabs.rememberView(updated, TopicRepliesFilterMode.ONLY_OP)
        assertSame(updated, tabs.view(1)?.detail)
        assertEquals(OpenTopicView(updated, TopicRepliesFilterMode.ONLY_OP, 4, 137), tabs.view(1))
        tabs.remove(1)
        tabs.rememberView(updated, TopicRepliesFilterMode.ALL)
        assertNull(tabs.view(1))
        assertEquals(29, tabs.view(2)?.offset)
        tabs.rememberView(detail.copy(id = 2, unavailable = true), TopicRepliesFilterMode.ALL)
        assertNull(tabs.view(2))
    }

    @Test fun topicTabsRetainSeparateFloorsAndReopeningAClosedTabStartsFresh() {
        val tabs = OpenTopicTabs()
        val first = TopicSummary(1, "帖子甲", originalPoster = TopicUser(1, "reader"))
        val second = first.copy(id = 2, title = "帖子乙")
        tabs.open(first)
        tabs.rememberFloor(first.id, 12)
        tabs.open(second)
        tabs.rememberFloor(second.id, 8)
        tabs.open(first.copy(title = "新标题"))
        assertEquals(listOf("新标题", "帖子乙"), tabs.topics.map { it.title })
        assertEquals(12, tabs.floor(first.id))
        tabs.remove(first.id)
        tabs.open(first)
        assertNull(tabs.floor(first.id))
        assertEquals(8, tabs.floor(second.id))
        assertEquals(listOf(2, 1), tabs.topics.map { it.id })
    }

    @Test fun mobilePinnedTopicsCollapseByDefaultAndExpandToShowAllWithoutTruncatingAtTwo() =
        runDesktopComposeUiTest(width = 390, height = 900) {
            val user = TopicUser(1, "neo")
            val pinned1 = TopicSummary(101, "置顶公告一", postsCount = 12, replyCount = 11, pinned = true, originalPoster = user)
            val pinned2 = TopicSummary(102, "置顶公告二", postsCount = 24, replyCount = 23, pinned = true, originalPoster = user)
            val pinned3 = TopicSummary(103, "置顶公告三", postsCount = 36, replyCount = 35, pinned = true, originalPoster = user)
            val pinned4 = TopicSummary(104, "置顶公告四", postsCount = 48, replyCount = 47, pinned = true, originalPoster = user)
            val regular = TopicSummary(201, "普通话题正文", postsCount = 5, replyCount = 4, pinned = false, originalPoster = user)
            var selectedId: Int? = null
            setContent {
                CommunityHomeFeedPane(
                    topics = listOf(pinned1, pinned2, pinned3, pinned4, regular),
                    listState = rememberLazyListState(),
                    selectedTopicId = null,
                    selectedCategoryId = null,
                    currentSort = FeedSortFilter.LATEST,
                    searchQuery = "",
                    isLoading = false,
                    errorMessage = null,
                    enableAnimations = false,
                    isAuthorized = true,
                    currentUser = null,
                    onRequestLogin = {},
                    onSearchChange = {},
                    onOpenGlobalSearch = {},
                    onOpenCreateTopic = {},
                    onOpenNotifications = {},
                    onSelectCategory = {},
                    onSelectSort = {},
                    onRefresh = {},
                    onLoadMore = {},
                    onSelectTopic = { selectedId = it.id },
                    onAvatarClick = {}
                )
            }
            waitForIdle()
            // 1. Default collapsed: shows "4 置顶" + first pinned title; hides 2nd/3rd/4th
            onNodeWithTag("pinned_topics_collapsed_bar").assertExists()
            onNodeWithText("4 置顶").assertExists()
            onNodeWithText("置顶公告一").assertExists()
            onAllNodesWithText("置顶公告三").assertCountEquals(0)
            onAllNodesWithText("置顶公告四").assertCountEquals(0)

            // 2. Tap expand -> shows ALL 4 pinned topics (no .take(2) truncation!)
            edt { onNodeWithTag("pinned_topics_expand_btn").performClick() }
            waitForIdle()
            onNodeWithTag("pinned_topics_expanded_list").assertExists()
            onNodeWithText("置顶公告一").assertExists()
            onNodeWithText("置顶公告二").assertExists()
            onNodeWithText("置顶公告三").assertExists()
            onNodeWithText("置顶公告四").assertExists()
            onNodeWithText("47 回复").assertExists()

            // 3. Tapping the 4th pinned topic selects it
            edt { onNodeWithText("置顶公告四").performClick() }
            waitForIdle()
            assertEquals(104, selectedId)

            // 4. Tap collapse -> returns to collapsed single bar
            edt { onNodeWithTag("pinned_topics_collapse_btn").performClick() }
            waitForIdle()
            onNodeWithTag("pinned_topics_collapsed_bar").assertExists()
            onAllNodesWithText("置顶公告四").assertCountEquals(0)

            // 5. Tapping the "4 置顶" badge itself also expands all pinned topics
            edt { onNodeWithText("4 置顶").performClick() }
            waitForIdle()
            onNodeWithText("置顶公告四").assertExists()
        }

    @Test fun discoverSectionOrderCustomizesAndReordersPortraitAndWideDiscoverImmediately() {
        val original = CommunityCustomization.preferences
        val previousPersist = CommunityCustomization.onPersist
        val previousAndroidOverride = isAndroidRuntimeOverrideForTest
        val writes = mutableListOf<CustomizationPreferences>()
        val sampleHotTopics = listOf(
            TopicSummary(
                id = 701,
                title = "热榜第一测试话题",
                originalPoster = TopicUser(id = 1, username = "neo"),
                postsCount = 12,
                replyCount = 11,
                views = 420
            )
        )
        try {
            CommunityCustomization.restore(false, false, null)
            CommunityCustomization.onPersist = { writes.add(it) }

            // 1. Reorder in 「佬友定制」 via drag and verify live update on Portrait Discover (390x1400)
            runDesktopComposeUiTest(width = 390, height = 1400) {
                isAndroidRuntimeOverrideForTest = true
                var showDiscover by mutableStateOf(false)
                setContent {
                    if (!showDiscover) {
                        Column { CustomizationSetting() }
                    } else {
                        CommunityDiscoverScreen(
                            hotTopics = sampleHotTopics,
                            onSelectCategory = {},
                            onSelectTopic = {}
                        )
                    }
                }

                edt { onNodeWithText("佬友定制").performClick() }
                waitForIdle()
                onNodeWithTag("customization_discover_order_toggle").assertExists()
                onNodeWithText("热门话题 · 社区版块 · 热门标签 · 官方生态").assertExists()
                onAllNodesWithContentDescription("拖动排序：社区版块", useUnmergedTree = true).assertCountEquals(0)

                edt { onNodeWithTag("customization_discover_order_toggle").performClick() }
                waitForIdle()
                onAllNodesWithTag("discover_order_reset_btn").assertCountEquals(0)

                val categoriesHandle = onNodeWithContentDescription("拖动排序：社区版块", useUnmergedTree = true)
                edt {
                    categoriesHandle.performTouchInput {
                        down(center)
                        moveBy(Offset(0f, -height.toFloat() * 1.25f))
                        up()
                    }
                }
                waitForIdle()

                val reordered = listOf(
                    DiscoverSection.CATEGORIES,
                    DiscoverSection.HOT_TOPICS,
                    DiscoverSection.TAGS,
                    DiscoverSection.ECOSYSTEM
                )
                assertEquals(reordered, CommunityCustomization.preferences.discoverSectionOrder)
                assertEquals(reordered, writes.last().discoverSectionOrder)
                onNodeWithTag("discover_order_reset_btn").assertExists()

                // Collapse summary reflects new order
                edt { onNodeWithTag("customization_discover_order_toggle").performClick() }
                waitForIdle()
                onNodeWithText("社区版块 · 热门话题 · 热门标签 · 官方生态").assertExists()

                // Switch to Portrait Discover -> 社区版块 renders ABOVE 热门话题
                edt { showDiscover = true }
                waitForIdle()
                val portraitCatTop = onNodeWithTag("discover_categories_section").fetchSemanticsNode().boundsInRoot.top
                val portraitHotTop = onNodeWithTag("discover_hot_topics_section").fetchSemanticsNode().boundsInRoot.top
                assertTrue(
                    portraitCatTop < portraitHotTop,
                    "Expected portrait discover_categories_section ($portraitCatTop) above discover_hot_topics_section ($portraitHotTop)"
                )

                // Reset via 「恢复默认」 restores 热门话题 first
                edt { showDiscover = false }
                waitForIdle()
                edt { onNodeWithText("佬友定制").performClick() }
                waitForIdle()
                edt { onNodeWithTag("customization_discover_order_toggle").performClick() }
                waitForIdle()
                edt { onNodeWithTag("discover_order_reset_btn").performClick() }
                waitForIdle()
                assertEquals(DiscoverSection.entries.toList(), CommunityCustomization.preferences.discoverSectionOrder)

                edt { showDiscover = true }
                waitForIdle()
                val resetHotTop = onNodeWithTag("discover_hot_topics_section").fetchSemanticsNode().boundsInRoot.top
                val resetCatTop = onNodeWithTag("discover_categories_section").fetchSemanticsNode().boundsInRoot.top
                assertTrue(
                    resetHotTop < resetCatTop,
                    "After reset, expected portrait discover_hot_topics_section ($resetHotTop) above discover_categories_section ($resetCatTop)"
                )
            }

            // 2. Verify Wide-Screen Discover (1280x960) immediately honors reordered sections + restore round-trip
            val customWideOrder = listOf(
                DiscoverSection.TAGS,
                DiscoverSection.CATEGORIES,
                DiscoverSection.HOT_TOPICS,
                DiscoverSection.ECOSYSTEM
            )
            CommunityCustomization.restore(
                showMotto = false,
                keepTopics = false,
                order = null,
                autoOpenFirstTopic = false,
                rememberReadingFloor = true,
                discoverSectionOrder = DiscoverSection.serialize(customWideOrder)
            )
            assertEquals(customWideOrder, CommunityCustomization.preferences.discoverSectionOrder)

            runDesktopComposeUiTest(width = 1280, height = 1400) {
                isAndroidRuntimeOverrideForTest = false
                setContent {
                    CommunityDiscoverScreen(
                        hotTopics = sampleHotTopics,
                        onSelectCategory = {},
                        onSelectTopic = {}
                    )
                }
                waitForIdle()
                val tagsTop = onNodeWithTag("discover_tags_section").fetchSemanticsNode().boundsInRoot.top
                val catTop = onNodeWithTag("discover_categories_section").fetchSemanticsNode().boundsInRoot.top
                val hotTop = onNodeWithTag("discover_hot_topics_section").fetchSemanticsNode().boundsInRoot.top
                assertTrue(tagsTop < catTop, "Wide Discover: TAGS ($tagsTop) must render above CATEGORIES ($catTop)")
                assertTrue(catTop < hotTop, "Wide Discover: CATEGORIES ($catTop) must render above HOT_TOPICS ($hotTop)")
            }
        } finally {
            isAndroidRuntimeOverrideForTest = previousAndroidOverride
            CommunityCustomization.onPersist = null
            CommunityCustomization.update(original)
            CommunityCustomization.onPersist = previousPersist
        }
    }
}
