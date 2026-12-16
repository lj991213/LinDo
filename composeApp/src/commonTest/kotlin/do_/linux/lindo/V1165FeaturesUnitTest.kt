package do_.linux.lindo

import do_.linux.lindo.core.export.TopicExportEngine
import do_.linux.lindo.core.export.TopicExportScope
import do_.linux.lindo.core.links.AndroidDeepLinkPolicy
import do_.linux.lindo.core.links.PlatformDeepLinkBridge
import do_.linux.lindo.core.model.PendingFeedSnapshot
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.model.countEffectivePendingTopics
import do_.linux.lindo.core.model.evaluatePendingFeedPoll
import do_.linux.lindo.core.network.ApiFailureKind
import do_.linux.lindo.core.network.ApiReadException
import do_.linux.lindo.core.network.AuthenticatedUserProfile
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.NetworkPolicyEngine
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.site.AndroidOrientationPolicy
import do_.linux.lindo.ui.FeedSortFilter
import do_.linux.lindo.ui.SignatureRenderKind
import do_.linux.lindo.ui.TopPeriodFilter
import do_.linux.lindo.ui.buildSignatureWebViewDocument
import do_.linux.lindo.ui.isAllowedSignatureWebViewRequestUrl
import do_.linux.lindo.ui.normalizeAndClassifySignature
import kotlinx.coroutines.test.runTest
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class V1165FeaturesUnitTest {

    @BeforeTest
    fun setUp() {
        resetNetwork()
    }

    @AfterTest
    fun tearDown() {
        resetNetwork()
    }

    private fun resetNetwork() {
        PlatformDeepLinkBridge.pendingIncomingDeepLinkUrl.value = null
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.webViewJsonFetcher = null
        UserApiKeyAuthManager.webViewBinaryFetcher = null
        UserApiKeyAuthManager.requireBrowserTransportOnly = false
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearUserSessionCaches()
        LinuxDoRepository.clearAllLocalCaches()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        NetworkPolicyEngine.resetForTesting()
    }

    private fun authorizeTestSession() {
        UserApiKeyAuthManager.restorePersistedSession(
            profile = AuthenticatedUserProfile(
                userId = 101,
                username = "lindo_tester",
                displayName = "Lindo Tester",
                avatarTemplate = "/user_avatar/linux.do/lindo_tester/{size}/1_2.png",
                trustLevel = 3
            ),
            apiKey = "test_user_api_key_v1165",
            rawCookies = "_t=valid_cookie"
        )
    }

    @Test
    fun topicMapInfoParsesParticipantsAndOutboundLinksWithZeroExtraRequests() = runTest {
        val requests = CopyOnWriteArrayList<String>()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            requests.add(url)
            200 to """
                {
                  "id": 8801,
                  "title": "Lindo 阅读模式融合架构",
                  "category_id": 4,
                  "views": 3280,
                  "like_count": 96,
                  "posts_count": 12,
                  "participant_count": 5,
                  "created_at": "2026-12-01T08:30:00.000Z",
                  "last_posted_at": "2026-12-15T19:45:00.000Z",
                  "post_stream": {
                    "posts": [
                      {
                        "id": 91001,
                        "post_number": 1,
                        "user_id": 1,
                        "username": "neo",
                        "name": "Neo",
                        "avatar_template": "/user_avatar/linux.do/neo/{size}/1_2.png",
                        "cooked": "<p>主帖内容</p>",
                        "created_at": "2026-12-01T08:30:00.000Z"
                      }
                    ],
                    "stream": [91001]
                  },
                  "details": {
                    "participants": [
                      {
                        "id": 1,
                        "username": "neo",
                        "name": "Neo",
                        "avatar_template": "/user_avatar/linux.do/neo/{size}/1_2.png",
                        "post_count": 4
                      },
                      {
                        "id": 2,
                        "username": "alice",
                        "name": "Alice",
                        "avatar_template": "/user_avatar/linux.do/alice/{size}/2_2.png",
                        "post_count": 2
                      }
                    ],
                    "links": [
                      {
                        "url": "https://github.com/discourse/discourse",
                        "title": "Discourse &amp; Official Repo",
                        "internal": false,
                        "attachment": false,
                        "reflection": false,
                        "clicks": 18,
                        "domain": "github.com"
                      },
                      {
                        "url": "/t/topic/7777",
                        "title": "站内架构参考",
                        "internal": true,
                        "attachment": false,
                        "reflection": false,
                        "clicks": 45,
                        "domain": "linux.do"
                      },
                      {
                        "url": "https://linux.do/t/other-incoming/6666",
                        "title": "反向引用不应混入热门链接",
                        "internal": true,
                        "reflection": true,
                        "clicks": 999
                      }
                    ]
                  }
                }
            """.trimIndent()
        }

        val detail = LinuxDoRepository.fetchTopicDetail(8801, trackVisit = false)
        assertEquals(1, requests.size, "TopicMapInfo must be parsed directly from /t/{id}.json with 0 extra HTTP requests")
        val map = assertNotNull(detail.topicMap)
        assertEquals("2026-12-01T08:30:00.000Z", map.createdAt)
        assertEquals("2026-12-15T19:45:00.000Z", map.lastPostedAt)
        assertEquals(5, map.participantCount)
        assertEquals(2, map.participants.size)
        assertEquals("neo", map.participants[0].username)
        assertEquals(4, map.participants[0].postCount)
        assertTrue(map.participants[0].avatarUrl.contains("/144/"), "Participant avatar should normalize to 144px CDN slot")

        // Reflection link excluded; remaining links sorted by clicks descending
        assertEquals(2, map.links.size)
        assertEquals("/t/topic/7777", map.links[0].url)
        assertEquals(45, map.links[0].clicks)
        assertTrue(map.links[0].isInternal)
        assertEquals("Discourse & Official Repo", map.links[1].title)
        assertEquals("github.com", map.links[1].domain)
        assertFalse(map.links[1].isInternal)
    }

    @Test
    fun fetchSinglePostByNumberUsesBackgroundHeaderCachesPerTopicAndFailsSilentlyOn429() = runTest {
        val requests = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
        var statusToReturn = 200
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            requests.add(url to headers)
            if (statusToReturn == 429) {
                429 to """{"errors":["Too Many Requests"]}"""
            } else {
                200 to """
                    {
                      "id": 50003,
                      "post_number": 3,
                      "user_id": 8,
                      "username": "bob",
                      "name": "Bob",
                      "cooked": "<p>第三楼父帖原文</p>",
                      "created_at": "2026-12-10T10:00:00.000Z"
                    }
                """.trimIndent()
            }
        }

        // 1. 429 -> silent null, never cached
        statusToReturn = 429
        assertNull(LinuxDoRepository.fetchSinglePostByNumber(900, 3))
        assertEquals(1, requests.size)
        assertEquals("true", requests[0].second["Discourse-Background"])

        // 2. 200 -> parsed and cached per topic
        statusToReturn = 200
        val fetched = assertNotNull(LinuxDoRepository.fetchSinglePostByNumber(900, 3))
        assertEquals(3, fetched.postNumber)
        assertEquals("bob", fetched.username)
        assertEquals(2, requests.size)
        assertEquals("true", requests[1].second["Discourse-Background"])

        // 3. Second lookup for same (topicId, postNumber) -> 0 extra requests
        val cached = assertNotNull(LinuxDoRepository.fetchSinglePostByNumber(900, 3))
        assertEquals(fetched.id, cached.id)
        assertEquals(2, requests.size)
    }

    @Test
    fun topicExportEngineConvertsCookedHtmlToMarkdownSafeCjkFilenameAndPrintHtml() {
        val sampleHtml = """
            <h2>一、核心特性</h2>
            <p>支持 <strong>加粗</strong>、<em>斜体</em>、<s>删除线</s> 与 <code>inline_code()</code>。</p>
            <pre><code class="lang-kotlin">fun greet(): String = "Hello Lindo"</code></pre>
            <table>
              <thead><tr><th>模块</th><th>请求数</th></tr></thead>
              <tbody><tr><td>概览卡 | 导出</td><td>0</td></tr></tbody>
            </table>
            <ul>
              <li><input type="checkbox" checked> 已完成 Markdown 导出</li>
              <li><input type="checkbox"> 待验证 PDF 打印</li>
            </ul>
            <aside class="quote" data-username="neo" data-post="1" data-topic="42">
              <div class="title">neo:</div>
              <blockquote><p>保持零 429 后台风暴</p></blockquote>
            </aside>
            <div class="lightbox-wrapper">
              <a class="lightbox" href="/uploads/default/original/3X/a/b/demo.png" title="架构图">
                <img src="/uploads/default/optimized/3X/a/b/demo_2_690x388.png" alt="架构图 1380×776 84 KB">
                <div class="meta"><span class="filename">架构图</span><span>1380×776 84 KB</span></div>
              </a>
            </div>
            <details><summary>展开补充说明</summary><p>隐藏折叠段落</p></details>
            <p>公式示例：<span class="math">E = mc^2</span></p>
            <div class="math">\int_0^1 x^2 dx = \frac{1}{3}</div>
        """.trimIndent()

        val md = TopicExportEngine.cookedHtmlToMarkdown(sampleHtml, "https://linux.do")
        assertTrue(md.contains("## 一、核心特性"), "Expected H2 markdown heading:\n$md")
        assertTrue(md.contains("**加粗**") && md.contains("*斜体*") && md.contains("~~删除线~~") && md.contains("`inline_code()`"))
        assertTrue(md.contains("```kotlin\nfun greet(): String = \"Hello Lindo\"\n```"))
        assertTrue(md.contains("| 模块 | 请求数 |") && md.contains("| 概览卡 \\| 导出 | 0 |"))
        assertTrue(md.contains("- [x] 已完成 Markdown 导出") && md.contains("- [ ] 待验证 PDF 打印"))
        assertTrue(md.contains("> **@neo (#1):**") && md.contains("> 保持零 429 后台风暴"))
        assertTrue(md.contains("![架构图](https://linux.do/uploads/default/original/3X/a/b/demo.png)"), "Uploads must normalize to full https://linux.do URL:\n$md")
        assertTrue(md.contains("<details>\n<summary>展开补充说明</summary>"))
        assertTrue(md.contains("\$E = mc^2\$") && md.contains("\$\$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n\$\$"))

        // Safe CJK filename preserving Chinese characters while replacing '/', ':', '*', '?', '"', '<', '>', '|'
        val fileName = TopicExportEngine.buildSafeExportFilename(
            title = "【教程】Linux.do / Tauri: 跨端架构? *最佳实践* <v1.1.65>|\"终章\"",
            topicId = 12345,
            ext = ".md"
        )
        assertEquals("【教程】Linux.do-Tauri-跨端架构-最佳实践-v1.1.65-终章-12345.md", fileName)
        assertFalse(fileName.any { it in "/\\:*?\"<>|" })

        // Scopes & explicit range header + print HTML script stripping
        val posts = listOf(
            PostItemModel(101, 1, 1, "neo", isTopicOwner = true, cookedHtml = "<p>主楼</p><script>alert(1)</script><img src=\"/uploads/a.png\">"),
            PostItemModel(102, 2, 2, "alice", isTopicOwner = false, cookedHtml = "<p>二楼评论</p>"),
            PostItemModel(105, 5, 1, "neo", isTopicOwner = true, cookedHtml = "<p>楼主五楼补充</p>")
        )
        val detail = TopicDetailModel(
            id = 12345,
            title = "导出测试帖",
            categoryName = "开发调优",
            tags = listOf("Kotlin", "Compose"),
            postsCount = 28,
            originalPosterUsername = "neo",
            posts = posts
        )
        val opOnly = TopicExportEngine.selectPostsForExport(detail, TopicExportScope.LOADED_OP_POSTS)
        assertEquals(listOf(1, 5), opOnly.map { it.postNumber })
        val fullMd = TopicExportEngine.buildTopicMarkdown(detail, TopicExportScope.ALL_LOADED_POSTS, posts)
        assertTrue(fullMd.contains("导出范围：当前已加载 3 层（#1–#5 / 全帖共 28 层）"))

        val printHtml = TopicExportEngine.buildStandalonePrintHtml(detail, TopicExportScope.ALL_LOADED_POSTS, posts)
        assertTrue(printHtml.contains("<!DOCTYPE html>"))
        assertTrue(printHtml.contains("导出范围：当前已加载 3 层（#1–#5 / 全帖共 28 层）"))
        assertFalse(printHtml.contains("<script"), "Standalone print HTML must strip script tags")
        assertTrue(printHtml.contains("https://linux.do/uploads/a.png"), "Standalone print HTML must normalize relative /uploads/")
    }

    @Test
    fun customRangeTopListQueryQuarterlyEnumBackgroundHeaderCacheAndGuestGuard() = runTest {
        // 1. Verify TopPeriodFilter order includes QUARTERLY between MONTHLY and YEARLY, plus CUSTOM
        val periods = TopPeriodFilter.entries.map { it.apiPeriod }
        assertEquals(listOf("daily", "weekly", "monthly", "quarterly", "yearly", "all", "custom"), periods)
        assertEquals("本季", TopPeriodFilter.QUARTERLY.label)
        assertEquals("自定义", TopPeriodFilter.CUSTOM.label)

        // 2. Pure query builder
        assertEquals(
            "in:first after:2026-11-01 before:2026-12-01 order:likes category:develop tags:rust",
            LinuxDoRepository.buildCustomRangeTopSearchQuery(
                afterDate = "2026-11-01",
                beforeDate = "2026-12-01",
                orderBy = "likes",
                categorySlug = "develop",
                tag = "#rust"
            )
        )
        // Reversed dates auto-normalize cleanly
        assertEquals(
            "in:first after:2026-10-01 before:2026-12-01 order:views",
            LinuxDoRepository.buildCustomRangeTopSearchQuery("2026-12-01", "2026-10-01", "views")
        )

        // 3. Guest guard: 0 HTTP requests when unauthenticated
        val capturedRequests = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            capturedRequests.add(url to headers)
            200 to """
                {
                  "posts": [
                    {
                      "id": 701,
                      "topic_id": 3301,
                      "post_number": 1,
                      "username": "neo",
                      "name": "Neo",
                      "avatar_template": "/user_avatar/linux.do/neo/{size}/1.png",
                      "blurb": "自定义区间榜首摘要",
                      "like_count": 128,
                      "created_at": "2026-11-15T12:00:00.000Z"
                    }
                  ],
                  "topics": [
                    {
                      "id": 3301,
                      "title": "自定义季度高赞技术帖",
                      "slug": "custom-top-topic",
                      "posts_count": 32,
                      "reply_count": 31,
                      "views": 6400,
                      "like_count": 210,
                      "category_id": 4,
                      "tags": ["精华"],
                      "created_at": "2026-11-15T12:00:00.000Z",
                      "last_posted_at": "2026-11-20T09:00:00.000Z"
                    }
                  ],
                  "grouped_search_result": {
                    "more_full_page_results": true
                  }
                }
            """.trimIndent()
        }

        val guestErr = assertFailsWith<ApiReadException> {
            LinuxDoRepository.fetchCustomRangeTopTopics("2026-11-01", "2026-12-01", "likes")
        }
        assertEquals(ApiFailureKind.Authentication, guestErr.kind)
        assertEquals(0, capturedRequests.size, "Guest guard must prevent firing /search.json")

        // 4. Authenticated request sends Discourse-Background: true, maps TopicFeedPage, and caches
        authorizeTestSession()
        val t0 = 500_000L
        val page = LinuxDoRepository.fetchCustomRangeTopTopics(
            afterDate = "2026-11-01",
            beforeDate = "2026-12-01",
            orderBy = "likes",
            categorySlug = "develop",
            tag = "精华",
            page = 1,
            nowMs = t0
        )
        assertEquals(1, capturedRequests.size)
        val (url, headers) = capturedRequests.single()
        assertTrue(url.startsWith("https://linux.do/search.json?q="))
        assertTrue(url.contains("in%3Afirst+after%3A2026-11-01+before%3A2026-12-01+order%3Alikes+category%3Adevelop+tags%3A"))
        assertEquals("true", headers["Discourse-Background"], "Custom top search MUST carry Discourse-Background: true")
        assertTrue(page.hasMore)
        assertEquals(1, page.topics.size)
        assertEquals(3301, page.topics[0].id)
        assertEquals("自定义季度高赞技术帖", page.topics[0].title)
        assertEquals(210, page.topics[0].likeCount)
        assertEquals("neo", page.topics[0].originalPoster.username)

        // Cached within TTL -> 0 extra requests
        val cachedPage = LinuxDoRepository.fetchCustomRangeTopTopics(
            afterDate = "2026-11-01",
            beforeDate = "2026-12-01",
            orderBy = "likes",
            categorySlug = "develop",
            tag = "精华",
            page = 1,
            nowMs = t0 + 60_000L
        )
        assertEquals(page.topics, cachedPage.topics)
        assertEquals(1, capturedRequests.size)
    }

    @Test
    fun androidDeepLinkPolicyWhitelistsContentRoutesAndRejectsAuthWebOneAndExternalDomains() {
        // Accepted routes
        assertEquals(
            "https://linux.do/t/topic-slug/12345/18",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/t/topic-slug/12345/18")
        )
        assertEquals(
            "https://linux.do/t/12345?u=neo",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://www.linux.do/t/12345?u=neo")
        )
        assertEquals(
            "https://linux.do/p/987654",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/p/987654")
        )
        assertEquals(
            "https://linux.do/c/develop/4",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/c/develop/4")
        )
        assertEquals(
            "https://linux.do/tag/rust",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/tag/rust")
        )
        assertEquals(
            "https://linux.do/tags/c/develop/4/rust",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://www.linux.do/tags/c/develop/4/rust")
        )
        assertEquals(
            "https://linux.do/u/neo/summary",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/u/neo/summary")
        )
        assertEquals(
            "https://linux.do/badges",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/badges")
        )
        assertEquals(
            "https://linux.do/badges/101/reader",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/badges/101/reader")
        )
        assertEquals(
            "lindo://go/connect",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("lindo://go/connect")
        )
        assertEquals(
            "https://linux.do/t/5566",
            AndroidDeepLinkPolicy.extractInAppRouteUrl("lindo://go/t/5566")
        )

        // Strictly rejected routes (OAuth, login, session, challenge, ?web=1, root, subdomains, external domains)
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/user-api-key/new?client_id=abc"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/login"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/session/sso"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/challenge"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/t/topic/12345?web=1"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/t/topic/12345?u=neo&web=1"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/t/topic/12345#lindo-verify"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://linux.do/t/..%2Fuser-api-key/new"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("http://linux.do/t/12345"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://connect.linux.do/t/12345"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://evil-linux.do/t/12345"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("https://example.com/t/12345"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("lindo://auth_redirect?payload=xyz"))
        assertNull(AndroidDeepLinkPolicy.extractInAppRouteUrl("discourse://auth_redirect?payload=xyz"))
    }

    @Test
    fun androidOrientationPolicyLocksPhonesAndExemptsTabletsAndUnfoldedFoldables() {
        assertFalse(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = false, smallestScreenWidthDp = 360))
        assertFalse(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = false, smallestScreenWidthDp = 720))

        // Phone / folded foldable outer screen (< 600dp) -> locked to portrait
        assertTrue(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 360))
        assertTrue(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 411))
        assertTrue(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 599))

        // Unfolded foldable inner screen & tablets (>= 600dp) -> exempt (unspecified)
        assertFalse(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 600))
        assertFalse(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 673))
        assertFalse(AndroidOrientationPolicy.shouldLockPortrait(lockPhonePortrait = true, smallestScreenWidthDp = 840))
    }

    @Test
    fun pendingFeedNewTopicsOnlyTracksBaselineMaxTopicIdAndIgnoresBumpedOldTopics() {
        val op = TopicUser(1, "alice")
        fun topic(id: Int, postsCount: Int = 2) = TopicSummary(
            id = id,
            title = "Topic $id",
            postsCount = postsCount,
            highestPostNumber = postsCount,
            replyCount = (postsCount - 1).coerceAtLeast(0),
            originalPoster = op
        )

        val currentTopics = listOf(topic(100, 3), topic(99, 2), topic(98, 4))

        // Poll 1: Old topic #99 gets new reply + older topic #60 bumped from page 2 into page 0 (no topic.id > 100)
        val pollOnlyBumps = listOf(topic(99, 8), topic(60, 15), topic(100, 3), topic(98, 4))
        var snap = evaluatePendingFeedPoll(
            prev = PendingFeedSnapshot(),
            currentTopics = currentTopics,
            freshPage0 = pollOnlyBumps,
            nowMs = 60_000L,
            newTopicsOnly = true
        )
        assertEquals(100, snap.baselineMaxTopicId)
        assertTrue(snap.newTopicsOnly)
        assertEquals(0, countEffectivePendingTopics(snap, currentTopics), "Bumped old topics must be ignored when newTopicsOnly=true")

        // Poll 2: Two genuinely new topics #102 and #101 appear alongside bumped #60
        val pollWithNewTopics = listOf(topic(102, 1), topic(101, 1), topic(60, 16), topic(100, 3))
        snap = evaluatePendingFeedPoll(
            prev = snap,
            currentTopics = currentTopics,
            freshPage0 = pollWithNewTopics,
            nowMs = 120_000L,
            newTopicsOnly = true
        )
        assertEquals(100, snap.baselineMaxTopicId)
        assertEquals(2, countEffectivePendingTopics(snap, currentTopics))
        assertEquals("2 篇新主题", FeedSortFilter.LATEST.formatPendingBanner(2, newTopicsOnly = true))
        assertEquals("2 条新动态", FeedSortFilter.LATEST.formatPendingBanner(2, newTopicsOnly = false))
    }

    @Test
    fun signatureWebViewUrlPolicyAllowsMainFrameDataHtmlAndBlocksDirectOriginOrLoopback() {
        // Main frame of `loadDataWithBaseURL` uses `data:text/html`: blocking it caused Frame-2 `网页无法打开`!
        assertTrue(isAllowedSignatureWebViewRequestUrl("data:text/html;charset=utf-8;base64,PGh0bWw+PC9odG1sPg==", isForMainFrame = true))
        assertTrue(isAllowedSignatureWebViewRequestUrl("about:blank", isForMainFrame = true))
        assertTrue(isAllowedSignatureWebViewRequestUrl("about:srcdoc", isForMainFrame = true))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://evil.example.com/", isForMainFrame = true))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://linux.do/", isForMainFrame = true))

        // Subresources: allow public HTTPS SVG/badge hosts & `data:image/`, block loopback, cleartext HTTP, and direct `linux.do` origin
        assertTrue(isAllowedSignatureWebViewRequestUrl("https://readme-typing-svg.demolab.com/?lines=hello", isForMainFrame = false))
        assertTrue(isAllowedSignatureWebViewRequestUrl("https://cdn3.ldstatic.com/optimized/sig.svg", isForMainFrame = false))
        assertTrue(isAllowedSignatureWebViewRequestUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", isForMainFrame = false))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://linux.do/uploads/default/original/1X/sig.svg", isForMainFrame = false))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://sub.linux.do/a.svg", isForMainFrame = false))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://localhost:8080/a.svg", isForMainFrame = false))
        assertFalse(isAllowedSignatureWebViewRequestUrl("https://127.0.0.1/a.svg", isForMainFrame = false))
        assertFalse(isAllowedSignatureWebViewRequestUrl("http://img.shields.io/badge/test-ok-green.svg", isForMainFrame = false))

        // First-party `linux.do` upload URLs stay on STATIC_OR_RASTER (Coil single-flight bridge) instead of spawning an aux WebView
        val originSig = normalizeAndClassifySignature("""<img src="https://linux.do/uploads/default/original/1X/sig.svg" />""")
        assertEquals(SignatureRenderKind.STATIC_OR_RASTER, originSig.kind)
        val publicSvgSig = normalizeAndClassifySignature("""<img src="https://readme-typing-svg.demolab.com/?lines=Lindo" />""")
        assertEquals(SignatureRenderKind.ANIMATED_SVG, publicSvgSig.kind)
        val darkWebDoc = buildSignatureWebViewDocument(publicSvgSig.sanitizedHtml, isDark = true)
        assertTrue(darkWebDoc.contains("""name="referrer" content="no-referrer""""))
        assertTrue(darkWebDoc.contains("""name="color-scheme" content="dark""""))
        assertTrue(darkWebDoc.contains("color-scheme: dark;"))

        val pictureSig = normalizeAndClassifySignature(
            """<picture><source media="(prefers-color-scheme: dark)" srcset="//cards.example.com/sig-dark.svg"><img src="https://cards.example.com/sig-light.svg" alt="sig"></picture>"""
        )
        assertEquals(SignatureRenderKind.ANIMATED_SVG, pictureSig.kind)
        assertEquals("https://cards.example.com/sig-dark.svg", pictureSig.resolveStaticImageUrl(isDark = true))
        assertEquals("https://cards.example.com/sig-light.svg", pictureSig.resolveStaticImageUrl(isDark = false))
        val pinnedDarkDoc = buildSignatureWebViewDocument(pictureSig.sanitizedHtml, isDark = true)
        assertTrue(pinnedDarkDoc.contains("""media="all""""))
        val pinnedLightDoc = buildSignatureWebViewDocument(pictureSig.sanitizedHtml, isDark = false)
        assertTrue(pinnedLightDoc.contains("""media="not all""""))
        assertTrue(pinnedLightDoc.contains("""name="color-scheme" content="light""""))

        // Self-image / lightbox anchors on image-only signatures must stay inert (null primaryLinkUrl),
        // while genuine webpage links remain clickable.
        val selfLinkedImgSig = normalizeAndClassifySignature(
            """<a class="lightbox" href="https://cards.example.com/bodada.svg"><img src="https://cards.example.com/bodada.svg" /></a>"""
        )
        assertNull(selfLinkedImgSig.primaryLinkUrl)
        val webpageLinkedSig = normalizeAndClassifySignature(
            """<a href="https://github.com/lucaslus"><img src="https://cards.example.com/bodada.svg" /></a>"""
        )
        assertEquals("https://github.com/lucaslus", webpageLinkedSig.primaryLinkUrl)

        // Print HTML export strips responsive `srcset`, `sizes`, `data-srcset`, and `<picture><source>` elements
        val posts = listOf(
            PostItemModel(
                1001,
                1,
                1,
                "alice",
                isTopicOwner = true,
                cookedHtml = """<picture><source srcset="https://linux.do/uploads/example@2x.png 2x"><img src="https://cdn3.ldstatic.com/optimized/example.png" srcset="https://linux.do/uploads/example@2x.png 2x" sizes="100vw" data-srcset="https://linux.do/uploads/example@3x.png 3x"></picture>"""
            )
        )
        val detail = TopicDetailModel(
            id = 42,
            title = "导出响应式图片清理测试",
            categoryName = "开发调优",
            tags = emptyList(),
            postsCount = 1,
            originalPosterUsername = "alice",
            posts = posts
        )
        val printHtml = TopicExportEngine.buildStandalonePrintHtml(detail, TopicExportScope.ALL_LOADED_POSTS, posts)
        assertFalse(printHtml.contains("srcset=", ignoreCase = true))
        assertFalse(printHtml.contains("sizes=", ignoreCase = true))
        assertFalse(printHtml.contains("<source", ignoreCase = true))
        assertTrue(printHtml.contains("https://cdn3.ldstatic.com/optimized/example.png"))
    }

    @Test
    fun uploadShortUrlResolutionImageRetryParamAndMutationSessionGuardsStayCrashSafe() = runTest {
        // 1. LinuxDoSiteRules resolves upload://, preserves data:/blob:, and blocks unknown schemes
        assertEquals(
            "https://linux.do/uploads/short-url/abc123XYZ.png",
            do_.linux.lindo.core.site.LinuxDoSiteRules.resolveUrl("upload://abc123XYZ.png")
        )
        assertEquals(
            "data:image/png;base64,AAAA",
            do_.linux.lindo.core.site.LinuxDoSiteRules.resolveUrl("data:image/png;base64,AAAA")
        )
        assertEquals(
            "",
            do_.linux.lindo.core.site.LinuxDoSiteRules.resolveUrl("tauri://localhost/")
        )
        assertEquals(
            "https://cdn3.ldstatic.com/a.png?v=1&_r=2#top",
            do_.linux.lindo.core.site.LinuxDoSiteRules.withImageRetryParam("https://cdn3.ldstatic.com/a.png?v=1#top", 2)
        )

        // 2. resolveUploadShortUrlSingleFlight caches lookup-urls with Discourse-Background: true and refreshes on manual retry
        authorizeTestSession()
        var lookupCalls = 0
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
        UserApiKeyAuthManager.webViewHttpExecutor = { url, method, form, headers ->
            if (url == "https://linux.do/uploads/lookup-urls" && method == "POST") {
                lookupCalls++
                assertEquals("true", headers["Discourse-Background"])
                assertEquals("upload://demoShort99.png", form?.get("short_urls[0]"))
                200 to """[{"short_url":"upload://demoShort99.png","url":"https://linuxdo-uploads.s3.ldstatic.com/original/4X/demoShort99_v$lookupCalls.png"}]"""
            } else {
                404 to "{}"
            }
        }
        assertEquals(
            "upload://demoShort99.png",
            LinuxDoRepository.normalizeShortUploadKey("https://linux.do/uploads/short-url/demoShort99.png")
        )
        assertEquals(
            "https://linuxdo-uploads.s3.ldstatic.com/original/4X/demoShort99_v1.png",
            LinuxDoRepository.resolveUploadShortUrlSingleFlight("upload://demoShort99.png", bypassCache = false)
        )
        assertEquals(
            "https://linuxdo-uploads.s3.ldstatic.com/original/4X/demoShort99_v1.png",
            LinuxDoRepository.resolveUploadShortUrlSingleFlight("upload://demoShort99.png", bypassCache = false)
        )
        assertEquals(1, lookupCalls)
        assertEquals(
            "https://linuxdo-uploads.s3.ldstatic.com/original/4X/demoShort99_v2.png",
            LinuxDoRepository.resolveUploadShortUrlSingleFlight("upload://demoShort99.png", bypassCache = true)
        )
        assertEquals(2, lookupCalls)

        // 3. Boolean/nullable repository mutators catch ApiMutationException cleanly instead of crashing Main thread
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            throw do_.linux.lindo.core.network.ApiMutationException("浏览器登录状态已丢失，本次操作未发送。请重新登录后重试")
        }
        assertFalse(LinuxDoRepository.setTopicBookmark(topicId = 1001, bookmarked = true))
        assertTrue(LinuxDoRepository.lastMutationErrorOr("").contains("浏览器登录状态已丢失"))
        assertFalse(LinuxDoRepository.voteInPoll(postId = 77, pollName = "poll", options = listOf("a")))
        assertNull(LinuxDoRepository.removePollVote(postId = 77, pollName = "poll"))
        LinuxDoRepository.recordForumTemplateUse(12)
    }
}
