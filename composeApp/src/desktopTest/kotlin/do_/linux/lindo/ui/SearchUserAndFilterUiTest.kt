package do_.linux.lindo.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.InternalTestApi
import androidx.compose.ui.test.runInternalSkikoComposeUiTest
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class SearchUserAndFilterUiTest {

    @BeforeTest
    fun setUp() {
        resetGlobals()
    }

    @AfterTest
    fun tearDown() {
        resetGlobals()
    }

    private fun resetGlobals() {
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        RecentSearches.restore(null)
    }

    @Test
    @OptIn(InternalTestApi::class, androidx.compose.ui.InternalComposeUiApi::class)
    fun searchSupportsUserScopeAutoRefreshOnSortAndFilterAndAuthorAutocomplete() =
        // The default unconfined dispatcher can resume a search result on the IO
        // thread during LazyColumn measurement. Schedule UI updates on test frames.
        runInternalSkikoComposeUiTest(
            width = 520, height = 820, coroutineDispatcher = StandardTestDispatcher()
        ) {
            val searchUrls = CopyOnWriteArrayList<String>()
            val userUrls = CopyOnWriteArrayList<String>()
            UserApiKeyAuthManager.requireBrowserTransportOnly = true
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
                when {
                    url.contains("/u/search/users.json") -> {
                        userUrls.add(url)
                        200 to """{"users":[
                            {"username":"wpd","name":"WPD 佬友","avatar_template":"/u/wpd/{size}.png","trust_level":3},
                            {"username":"wpd_dev","name":"WPD Dev","avatar_template":"/u/wpd_dev/{size}.png","trust_level":2}
                        ]}"""
                    }
                    url.contains("/search.json") -> {
                        searchUrls.add(url)
                        200 to """{"posts":[{"id":41,"topic_id":801,"post_number":1,"username":"wpd","blurb":"搜索体验优化"}],"topics":[{"id":801,"title":"搜用户重构记录","posts_count":6}],"users":[]}"""
                    }
                    else -> 200 to "{}"
                }
            }

            val inspectedUsers = CopyOnWriteArrayList<String>()
            setContent {
                val palette = buildLinDoPalette(isDark = false, visualStyle = LinDoVisualStyle.STANDARD)
                CompositionLocalProvider(
                    LocalPalette provides palette,
                    LocalLinDoAnimations provides false
                ) {
                    GlobalSearchModalSheet(
                        initialQuery = "",
                        historyOwner = "test:p0-search-ux",
                        onDismiss = {},
                        onSelectResult = { _, _, _ -> },
                        onInspectUser = { inspectedUsers.add(it) }
                    )
                }
            }

            // 1. Search "@wpd" in All scope -> inline user chip appears from /u/search/users.json
            onNode(hasSetTextAction()).performTextInput("@wpd")
            onNode(hasSetTextAction()).performImeAction()
            // Query from the test thread so Compose can hand frames back to the EDT
            // while async search results are pending. Do not wrap idle waits in invokeAndWait.
            fun waitForVisible(tag: String) {
                waitUntil(timeoutMillis = 5000) {
                    try {
                        onNodeWithTag(tag).assertIsDisplayed()
                        true
                    } catch (_: AssertionError) {
                        false // The result may not have arrived yet.
                    }
                }
            }
            waitForVisible("search_user_hit_wpd")

            // 2. Click sort tab "最多浏览" -> auto-refreshes without clearing to prompt text
            val beforeSortCount = searchUrls.size
            onNodeWithText("最多浏览").performClick()
            waitUntil(timeoutMillis = 5000) { searchUrls.size > beforeSortCount }
            assertTrue(searchUrls.last().contains("order%3Aviews"))
            onNodeWithText("点击搜索或按回车查看结果").assertDoesNotExist()

            // 3. Click discrete filter "仅搜标题" -> auto-refreshes immediately
            val beforeFilterCount = searchUrls.size
            onNodeWithText("仅搜标题").performClick()
            waitUntil(timeoutMillis = 5000) { searchUrls.size > beforeFilterCount }
            assertTrue(searchUrls.last().contains("in%3Atitle"))
            onNodeWithText("点击搜索或按回车查看结果").assertDoesNotExist()

            // 4. Switch to Users scope -> displays user cards with "看主页" & "看他的帖子"
            onNodeWithTag("search_scope_users").performClick()
            waitForVisible("search_user_card_wpd")
            onNodeWithTag("search_user_profile_wpd").performClick()
            assertEquals(listOf("wpd"), inspectedUsers.toList())

            // 5. Tap "看他的帖子" -> switches back to All scope and searches @wpd posts
            val beforeAuthorPosts = searchUrls.size
            onNodeWithTag("search_user_posts_wpd").performClick()
            waitUntil(timeoutMillis = 5000) { searchUrls.size > beforeAuthorPosts }
            assertTrue(searchUrls.last().contains("%40wpd"))

            // 6. Author filter autocomplete inside expanded advanced panel
            onNodeWithTag("search_filter_author").performTextInput("_d")
            mainClock.advanceTimeBy(350L)
            waitForVisible("search_author_suggestion_wpd_dev")
            val beforePickAuthor = searchUrls.size
            onNodeWithTag("search_author_suggestion_wpd_dev").performClick()
            waitUntil(timeoutMillis = 5000) { searchUrls.size > beforePickAuthor }
            assertTrue(searchUrls.last().contains("%40wpd_dev"))
            assertTrue(userUrls.isNotEmpty())
        }
}
