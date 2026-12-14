package do_.linux.lindo.ui

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.runDesktopComposeUiTest
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.network.BrowseTagOption
import do_.linux.lindo.core.network.LinuxDoRepository
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import javax.swing.SwingUtilities
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class TagBrowsingUiTest {

    @BeforeTest
    fun setUp() {
        isAndroidRuntimeOverrideForTest = false
    }

    @AfterTest
    fun tearDown() {
        isAndroidRuntimeOverrideForTest = null
    }

    @Composable
    private fun TestTheme(
        isDark: Boolean = false,
        visualStyle: LinDoVisualStyle = LinDoVisualStyle.STANDARD,
        content: @Composable () -> Unit
    ) {
        val palette = buildLinDoPalette(
            isDark = isDark,
            option = BrandThemeOption.OFFICIAL_GOLD,
            visualStyle = visualStyle
        )
        CompositionLocalProvider(
            LocalPalette provides palette,
            LocalLinDoDarkTheme provides isDark,
            LocalLinDoAnimations provides false
        ) {
            MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette), content = content)
        }
    }

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun ComposeUiTest.waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        waitUntil(timeoutMillis = timeoutMillis) {
            edt { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        }
    }

    private fun sampleTopics(): List<TopicSummary> {
        val op = TopicUser(1, "alice", "Alice")
        return listOf(
            TopicSummary(id = 101, title = "Linux 内核调优", tags = listOf("Linux", "Docker"), originalPoster = op),
            TopicSummary(id = 102, title = "Kotlin 跨平台实践", tags = listOf("Kotlin", "Linux"), originalPoster = op)
        )
    }

    @Test
    fun clickingActiveTagBodyOpensEditorWithoutClearingAndOnlyClearButtonClears() =
        runDesktopComposeUiTest(width = 760, height = 820) {
            var selectedTag by mutableStateOf<String?>("Linux")
            val tagSelections = CopyOnWriteArrayList<String?>()
            val remoteSearchCalls = AtomicInteger(0)

            setContent {
                TestTheme {
                    CommunityHomeFeedPane(
                        topics = sampleTopics(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = null,
                        selectedTag = selectedTag,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = true,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = false,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = {},
                        onSelectTag = { next ->
                            tagSelections.add(next)
                            selectedTag = next
                        },
                        onSearchTags = {
                            remoteSearchCalls.incrementAndGet()
                            emptyList()
                        },
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }

            waitForTag("home_active_tag_edit_btn")
            edt {
                onNodeWithTag("home_active_tag_edit_btn").assertIsDisplayed().performClick()
            }
            waitForTag("home_tag_filter_panel")
            waitForIdle()

            // Clicking the tag body MUST NOT clear selectedTag and MUST prefill the input
            assertEquals("Linux", selectedTag)
            assertTrue(tagSelections.isEmpty())
            assertEquals(0, remoteSearchCalls.get())
            edt {
                onNodeWithTag("home_tag_filter_input").assertTextContains("Linux")
                // Clicking ONLY the X clear button clears selectedTag
                onNodeWithTag("home_active_tag_clear_btn").assertIsDisplayed().performClick()
            }
            waitForIdle()
            assertNull(selectedTag)
            assertEquals(listOf<String?>(null), tagSelections.toList())
        }

    @Test
    fun editingTagWithHashAndSpacesSubmitsNormalizedTagAndClosesPanel() =
        runDesktopComposeUiTest(width = 760, height = 820) {
            var selectedTag by mutableStateOf<String?>("Linux")
            val tagSelections = CopyOnWriteArrayList<String?>()

            setContent {
                TestTheme {
                    CommunityHomeFeedPane(
                        topics = sampleTopics(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = null,
                        selectedTag = selectedTag,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = true,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = false,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = {},
                        onSelectTag = { next ->
                            tagSelections.add(next)
                            selectedTag = next
                        },
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }

            waitForTag("home_active_tag_edit_btn")
            edt {
                onNodeWithTag("home_active_tag_edit_btn").performClick()
            }
            waitForTag("home_tag_filter_input")
            edt {
                onNodeWithTag("home_tag_filter_input").performTextClearance()
                onNodeWithTag("home_tag_filter_input").performTextInput("  #Rust  ")
                onNodeWithTag("home_tag_filter_submit_btn").performClick()
            }
            waitForIdle()

            assertEquals("Rust", selectedTag)
            assertEquals(listOf<String?>("Rust"), tagSelections.toList())
            edt {
                assertTrue(onAllNodesWithTag("home_tag_filter_panel").fetchSemanticsNodes().isEmpty())
            }
        }

    @Test
    fun directTagFilterButtonOpensSuggestionsMergesRemoteAndMutuallyExcludesCategoryBar() =
        runDesktopComposeUiTest(width = 390, height = 820) {
            var selectedTag by mutableStateOf<String?>(null)
            var useWide by mutableStateOf(false)
            val searchedQueries = CopyOnWriteArrayList<String>()

            setContent {
                TestTheme(visualStyle = LinDoVisualStyle.LIGHTWEIGHT) {
                    CommunityHomeFeedPane(
                        topics = sampleTopics(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = null,
                        selectedTag = selectedTag,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = useWide,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = false,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = {},
                        onSelectTag = { selectedTag = it },
                        onSearchTags = { q ->
                            searchedQueries.add(q)
                            listOf(BrowseTagOption("openwrt", 77))
                        },
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }

            // Icon-only controls keep the category and tag names in accessibility semantics.
            waitForTag("home_feed_category_filter_btn")
            savePreview("home-controls")
            edt {
                onAllNodesWithText("分类").assertCountEquals(0)
                onNodeWithContentDescription("展开分类筛选").assertIsDisplayed()
                onNodeWithContentDescription("按标签浏览").assertIsDisplayed()
                onNodeWithTag("home_feed_category_filter_btn").performClick()
            }
            waitUntil(timeoutMillis = 3_000L) {
                edt { onAllNodesWithText("全部").fetchSemanticsNodes().isNotEmpty() }
            }
            edt {
                onNodeWithTag("home_feed_tag_filter_btn").assertIsDisplayed().performClick()
            }
            waitForTag("home_tag_filter_panel")
            edt {
                // Category bar closed mutually exclusively
                assertTrue(onAllNodesWithText("全部").fetchSemanticsNodes().isEmpty())
                // Instant suggestions rendered from topics & curated list
                onNodeWithTag("home_tag_suggestion_Linux").assertIsDisplayed()
                onNodeWithTag("home_tag_suggestion_Kotlin").assertIsDisplayed()
            }

            // 2. Typing triggers debounced remote search and shows merged remote suggestion
            edt {
                onNodeWithTag("home_tag_filter_input").performTextInput("openw")
            }
            waitForTag("home_tag_suggestion_openwrt")
            assertEquals(listOf("openw"), searchedQueries.toList())
            edt {
                onNodeWithTag("home_tag_suggestion_openwrt").performClick()
            }
            waitForIdle()
            assertEquals("openwrt", selectedTag)
            edt {
                assertTrue(onAllNodesWithTag("home_tag_filter_panel").fetchSemanticsNodes().isEmpty())
            }

            // 3. Opening category bar closes tag panel cleanly; wide mode uses the same accessible icons
            useWide = true
            waitForIdle()
            edt {
                onAllNodesWithText("标签").assertCountEquals(0)
                onNodeWithContentDescription("按标签浏览").assertIsDisplayed()
                onNodeWithTag("home_feed_tag_filter_btn").performClick()
            }
            waitForTag("home_tag_filter_panel")
            edt {
                onNodeWithTag("home_tag_panel_clear_filter_btn").assertIsDisplayed()
                onNodeWithTag("home_feed_category_filter_btn").performClick()
            }
            waitForIdle()
            edt {
                assertTrue(onAllNodesWithTag("home_tag_filter_panel").fetchSemanticsNodes().isEmpty())
            }
        }

    @Test
    fun clickingActiveCategoryBodyOpensCategoryPickerAndOnlyClearButtonClears() =
        runDesktopComposeUiTest(width = 760, height = 820) {
            var selectedCategoryId by mutableStateOf<Int?>(4)
            var selectedTag by mutableStateOf<String?>("Linux")
            val categorySelections = CopyOnWriteArrayList<Int?>()

            setContent {
                TestTheme {
                    CommunityHomeFeedPane(
                        topics = sampleTopics(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = selectedCategoryId,
                        selectedTag = selectedTag,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = true,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = false,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = { next ->
                            categorySelections.add(next)
                            selectedCategoryId = next
                        },
                        onSelectTag = { selectedTag = it },
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }

            // 1. Clicking active category body toggles category picker open WITHOUT clearing selectedCategoryId
            waitForTag("home_active_category_switch_btn")
            edt {
                onNodeWithTag("home_active_category_switch_btn").assertIsDisplayed().performClick()
            }
            waitUntil(timeoutMillis = 3_000L) {
                edt { onAllNodesWithText("全部").fetchSemanticsNodes().isNotEmpty() }
            }
            assertEquals(4, selectedCategoryId)
            assertTrue(categorySelections.isEmpty())

            // 2. Clicking active tag body opens comprehensive panel with BOTH prefilled input AND full suggestions, then toggles closed
            edt {
                onNodeWithTag("home_active_tag_edit_btn").performClick()
            }
            waitForTag("home_tag_filter_panel")
            edt {
                onNodeWithTag("home_tag_filter_input").assertTextContains("Linux")
                onNodeWithTag("home_tag_suggestion_Kotlin").assertIsDisplayed()
                onNodeWithTag("home_active_tag_edit_btn").performClick()
            }
            waitForIdle()
            edt {
                assertTrue(onAllNodesWithTag("home_tag_filter_panel").fetchSemanticsNodes().isEmpty())
                // 3. Only clicking the × clear button clears selectedCategoryId
                onNodeWithTag("home_active_category_clear_btn").assertIsDisplayed().performClick()
            }
            waitForIdle()
            assertNull(selectedCategoryId)
            assertEquals(listOf<Int?>(null), categorySelections.toList())
        }

    @Test
    fun categoryAndTagPanelsWrapIntoMultipleRowsOnMobileWidth() =
        runDesktopComposeUiTest(width = 390, height = 844) {
            var selectedCategoryId by mutableStateOf<Int?>(null)
            var selectedTag by mutableStateOf<String?>(null)

            setContent {
                TestTheme(isDark = true) {
                    CommunityHomeFeedPane(
                        topics = sampleTopics(),
                        listState = rememberLazyListState(),
                        selectedTopicId = null,
                        selectedCategoryId = selectedCategoryId,
                        selectedTag = selectedTag,
                        currentSort = FeedSortFilter.LATEST,
                        searchQuery = "",
                        isLoading = false,
                        useWideFeedSurface = false,
                        errorMessage = null,
                        enableAnimations = false,
                        isAuthorized = true,
                        currentUser = null,
                        onRequestLogin = {},
                        onSearchChange = {},
                        onOpenGlobalSearch = {},
                        onOpenCreateTopic = {},
                        onOpenNotifications = {},
                        onSelectCategory = { selectedCategoryId = it },
                        onSelectTag = { selectedTag = it },
                        onSelectSort = {},
                        onRefresh = {},
                        onLoadMore = {},
                        onSelectTopic = {},
                        onAvatarClick = {}
                    )
                }
            }

            // 1. Expand mobile category panel -> FlowRow must wrap into multiple Y rows (not a single horizontal line)
            waitForTag("home_feed_category_filter_btn")
            edt {
                onNodeWithTag("home_feed_category_filter_btn").performClick()
            }
            waitForTag("home_category_filter_panel")
            savePreview("mobile-category-multirow")
            val categoryRowTops = edt {
                val allTop = onNodeWithTag("home_category_option_all").getBoundsInRoot().top.value.toInt()
                val catTops = LinuxDoRepository.categories.take(10).mapNotNull { cat ->
                    runCatching {
                        onNodeWithTag("home_category_option_${cat.id}").getBoundsInRoot().top.value.toInt()
                    }.getOrNull()
                }
                (listOf(allTop) + catTops).distinct()
            }
            assertTrue(
                categoryRowTops.size >= 3,
                "Expected mobile category panel to wrap into >=3 rows on 390dp width, got tops=$categoryRowTops"
            )

            // 2. Expand mobile tag panel -> shows section header and FlowRow wraps tag chips into multiple Y rows below search input
            edt {
                onNodeWithTag("home_feed_tag_filter_btn").performClick()
            }
            waitForTag("home_tag_filter_panel")
            savePreview("mobile-tag-multirow")
            val tagRowTops = edt {
                onNodeWithText("当前与热门标签").assertIsDisplayed()
                val sampleTags = listOf("Linux", "Docker", "Kotlin", "人工智能", "OpenAI", "Claude", "开源项目", "DeepSeek", "自建服务")
                sampleTags.mapNotNull { name ->
                    runCatching {
                        onNodeWithTag("home_tag_suggestion_$name").getBoundsInRoot().top.value.toInt()
                    }.getOrNull()
                }.distinct()
            }
            assertTrue(
                tagRowTops.size >= 2,
                "Expected mobile tag suggestion chips to wrap into >=2 rows on 390dp width, got tops=$tagRowTops"
            )
        }
}
