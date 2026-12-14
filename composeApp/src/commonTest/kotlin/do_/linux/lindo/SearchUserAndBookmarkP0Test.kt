package do_.linux.lindo

import do_.linux.lindo.core.model.CommunitySearchUserHit
import do_.linux.lindo.core.network.CF_MITIGATED_CHALLENGE_PREFIX
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SearchUserAndBookmarkP0Test {

    @BeforeTest
    fun setUp() {
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearAllLocalCaches()
    }

    @AfterTest
    fun tearDown() {
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        NetworkPolicyEngine.resetForTesting()
        LinuxDoRepository.clearTransientRateLimit()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearAllLocalCaches()
    }

    @Test
    fun topicBookmarkUsesModernPostAndDeleteApiWithFallbackAndNeverCallsDeprecatedPutBookmark() = runBlocking {
        val requests = mutableListOf<Triple<String, String, Map<String, String>?>>()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, _ ->
            requests.add(Triple(method, url, form))
            when {
                url == "https://linux.do/t/9100/bookmark.json" && method == "PUT" ->
                    404 to """{"errors":["deprecated endpoint must not be called"]}"""
                url == "https://linux.do/bookmarks.json" && method == "POST" -> {
                    val bId = form?.get("bookmarkable_id")
                    val bType = form?.get("bookmarkable_type")
                    if (bType == "Post" && bId == "5501") {
                        200 to """{"id":9901,"bookmarkable_id":5501,"bookmarkable_type":"Post"}"""
                    } else if (bType == "Topic" && bId == "9100") {
                        200 to """{"id":9902,"bookmarkable_id":9100,"bookmarkable_type":"Topic"}"""
                    } else {
                        422 to """{"errors":["unexpected params"]}"""
                    }
                }
                url == "https://linux.do/bookmarks/9901.json" && method == "DELETE" ->
                    200 to """{"success":"OK"}"""
                url == "https://linux.do/t/9100/remove_bookmarks.json" && method == "PUT" ->
                    200 to """{"success":"OK"}"""
                else -> 404 to """{"errors":["unexpected $method $url"]}"""
            }
        }

        // 1. Bookmark via firstPostId -> POST /bookmarks.json (Post) -> caches 9901
        assertTrue(LinuxDoRepository.setTopicBookmark(topicId = 9100, bookmarked = true, firstPostId = 5501))
        assertEquals(9901, LinuxDoRepository.cachedTopicBookmarkId(9100))

        // 2. Unbookmark -> DELETE /bookmarks/9901.json -> clears cache
        assertTrue(LinuxDoRepository.setTopicBookmark(topicId = 9100, bookmarked = false))
        assertNull(LinuxDoRepository.cachedTopicBookmarkId(9100))

        // 3. Unbookmark with unknown bookmarkId -> fallback PUT /t/9100/remove_bookmarks.json
        assertTrue(LinuxDoRepository.setTopicBookmark(topicId = 9100, bookmarked = false))

        // 4. Verify deprecated PUT /t/9100/bookmark.json was NEVER called
        assertFalse(requests.any { (m, u, _) -> m == "PUT" && u.endsWith("/bookmark.json") })
        assertTrue(requests.any { (m, u, _) -> m == "POST" && u == "https://linux.do/bookmarks.json" })
        assertTrue(requests.any { (m, u, _) -> m == "DELETE" && u == "https://linux.do/bookmarks/9901.json" })
        assertTrue(requests.any { (m, u, _) -> m == "PUT" && u == "https://linux.do/t/9100/remove_bookmarks.json" })
    }

    @Test
    fun searchUserHelpersAndParallelDirectoryLookupWithGraceful429Fallback() = runBlocking {
        assertEquals("wpd", LinuxDoRepository.extractInlineUserSearchTerm("@wpd"))
        assertEquals("wpd", LinuxDoRepository.extractInlineUserSearchTerm("wpd"))
        assertEquals("猫", LinuxDoRepository.extractInlineUserSearchTerm("猫"))
        assertNull(LinuxDoRepository.extractInlineUserSearchTerm("a"))
        assertNull(LinuxDoRepository.extractInlineUserSearchTerm("kotlin in:title"))
        assertNull(LinuxDoRepository.extractInlineUserSearchTerm("#develop"))

        val merged = LinuxDoRepository.mergeSearchUserHits(
            primary = listOf(
                CommunitySearchUserHit(username = "wpd_dev", name = "Dev"),
                CommunitySearchUserHit(username = "wpd", name = "WPD", trustLevel = 3)
            ),
            secondary = listOf(CommunitySearchUserHit(username = "WPD")),
            term = "@wpd",
            limit = 6
        )
        assertEquals(listOf("wpd", "wpd_dev"), merged.map { it.username })

        var userEndpoint429 = false
        val userSearchBgHeaders = mutableListOf<String?>()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            when {
                url.contains("/u/search/users.json") -> {
                    userSearchBgHeaders += headers["Discourse-Background"]
                    if (userEndpoint429) {
                        429 to """{"errors":["too many requests"]}"""
                    } else {
                        200 to """{"users":[{"username":"wpd","name":"WPD 佬友","avatar_template":"/u/wpd/{size}.png","trust_level":3}]}"""
                    }
                }
                url.contains("/search.json") -> {
                    200 to """{"posts":[{"id":1,"topic_id":701,"post_number":1,"username":"wpd","blurb":"优化搜索"}],"topics":[{"id":701,"title":"搜索建议","posts_count":3}],"users":[]}"""
                }
                else -> 200 to "{}"
            }
        }

        // Parallel user lookup enriches /search.json as Discourse-Background: true so it never triggers foreground verify
        val page = LinuxDoRepository.searchCommunityPage("@wpd", page = 1)
        assertEquals(1, page.items.size)
        assertEquals(listOf("wpd"), page.users.map { it.username })
        assertEquals("true", userSearchBgHeaders.firstOrNull())

        // Dedicated directory lookup
        val dirUsers = LinuxDoRepository.searchDirectoryUsers("@wpd", limit = 15)
        assertEquals(listOf("wpd"), dirUsers.map { it.username })

        // 429 on /u/search/users.json gracefully degrades without breaking post results
        userEndpoint429 = true
        val degraded = LinuxDoRepository.searchCommunityPage("wpd", page = 1)
        assertEquals(1, degraded.items.size)
        assertTrue(degraded.users.isEmpty())
    }

    @Test
    fun allSearchAndAutocompleteEndpointsCarryBackgroundHeaderAndStaySilentOn403And429() = runBlocking {
        val captured = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
        var failMode: Int? = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            captured += url to headers
            val path = URI(url).path
            when (failMode) {
                403 -> 403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
                429 -> 429 to """{"errors":["rate limited"]}"""
                else -> when (path) {
                    "/search.json" ->
                        200 to """{"posts":[{"id":1,"topic_id":701,"post_number":1,"username":"alice","blurb":"hit"}],"topics":[{"id":701,"title":"T","posts_count":1}],"users":[]}"""
                    "/search/query.json" ->
                        200 to """{"posts":[{"id":2,"topic_id":702,"post_number":1,"username":"alice","blurb":"q"}],"topics":[{"id":702,"title":"Q","posts_count":1}]}"""
                    "/u/search/users.json" ->
                        200 to """{"users":[{"username":"alice","name":"Alice","avatar_template":"/a/{size}.png","trust_level":2}]}"""
                    "/tags/filter/search.json" ->
                        200 to """{"results":[{"id":1,"name":"kotlin","count":10}]}"""
                    else -> 200 to "{}"
                }
            }
        }

        try {
            LinuxDoRepository.searchCommunityPage("kotlin", page = 1)
            LinuxDoRepository.searchDirectoryUsers("alice", limit = 6)
            LinuxDoRepository.searchMentionCandidates("ali")
            LinuxDoRepository.searchTopicsForLinkPicker("kotlin")
            LinuxDoRepository.searchBrowseTags("kotlin")
            LinuxDoRepository.fetchCategoryAllowedTags(categoryId = 4, query = "kotlin")

            assertTrue(captured.size >= 6, "Expected all search/autocomplete endpoints to execute, got ${captured.size}")
            captured.forEach { (url, headers) ->
                assertEquals(
                    "true",
                    headers["Discourse-Background"],
                    "Endpoint $url MUST carry Discourse-Background: true so it never enters foreground verification"
                )
            }

            // Simulate CF 403 challenge and 429 on main search & author suggest: must NEVER trip foreground verifyAttentionNeeded
            failMode = 403
            runCatching { LinuxDoRepository.searchCommunityPage("blocked-term", page = 1) }
            runCatching { LinuxDoRepository.searchDirectoryUsers("blocked-user", limit = 6) }
            runCatching { LinuxDoRepository.searchMentionCandidates("blocked-mention") }
            assertFalse(
                NetworkPolicyEngine.verifyAttentionNeeded,
                "Background search/autocomplete 403 challenges must NOT trigger foreground verification banner"
            )

            failMode = 429
            runCatching { LinuxDoRepository.searchCommunityPage("ratelimited-term", page = 1) }
            runCatching { LinuxDoRepository.searchDirectoryUsers("ratelimited-user", limit = 6) }
            assertFalse(
                NetworkPolicyEngine.verifyAttentionNeeded,
                "Background search/autocomplete 429 must NOT trigger foreground verification banner"
            )
        } finally {
            NetworkPolicyEngine.resetForTesting()
        }
    }
}
