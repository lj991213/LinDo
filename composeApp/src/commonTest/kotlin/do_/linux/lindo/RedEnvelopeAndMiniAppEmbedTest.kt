package do_.linux.lindo

import do_.linux.lindo.core.network.isCompactBrowseWebUrl
import do_.linux.lindo.core.network.webPageToolbarLabel
import do_.linux.lindo.core.render.DiscourseAstParser
import do_.linux.lindo.core.render.ForumSpecialEmbedKind
import do_.linux.lindo.core.render.PostBlockNode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class RedEnvelopeAndMiniAppEmbedTest {
    @Test
    fun classifiesRedEnvelopesCdkAndMiniAppsWhileKeepingPortalRootsFullScreen() {
        val creditSpec = DiscourseAstParser.classifyForumSpecialEmbed(
            "https://credit.linux.do/redenvelope/123456"
        )
        assertNotNull(creditSpec)
        assertEquals(ForumSpecialEmbedKind.RED_ENVELOPE, creditSpec.kind)
        assertEquals("LDC 积分红包", creditSpec.title)
        assertTrue(creditSpec.compactSheet)

        val cdkSpec = DiscourseAstParser.classifyForumSpecialEmbed(
            "https://cdk.linux.do/receive/gift-1"
        )
        assertNotNull(cdkSpec)
        assertEquals(ForumSpecialEmbedKind.CDK, cdkSpec.kind)
        assertTrue(cdkSpec.compactSheet)

        val mappRedSpec = DiscourseAstParser.classifyForumSpecialEmbed(
            rawUrl = "https://linux.do/apps/019a2a58-0000-7000-8000-000000000001",
            fromIframe = true,
            hintTitle = "❄LDC红包分发"
        )
        assertNotNull(mappRedSpec)
        assertEquals(ForumSpecialEmbedKind.RED_ENVELOPE, mappRedSpec.kind)
        assertEquals("❄LDC红包分发", mappRedSpec.title)

        val genericMappSpec = DiscourseAstParser.classifyForumSpecialEmbed(
            rawUrl = "https://linux.do/apps/019a2a58-0000-7000-8000-000000000002",
            fromIframe = true
        )
        assertNotNull(genericMappSpec)
        assertEquals(ForumSpecialEmbedKind.MINI_APP, genericMappSpec.kind)
        assertEquals("LINUX DO 社区微应用", genericMappSpec.title)

        assertTrue(isCompactBrowseWebUrl("https://credit.linux.do/redenvelope/123456"))
        assertTrue(isCompactBrowseWebUrl("https://cdk.linux.do/receive/gift-1"))
        assertFalse(isCompactBrowseWebUrl("https://linux.do/apps"))
        assertFalse(isCompactBrowseWebUrl("https://linux.do/apps/?sort=top"))
        assertTrue(isCompactBrowseWebUrl("https://linux.do/apps/019a"))
        assertFalse(isCompactBrowseWebUrl("https://credit.linux.do/"))
        assertFalse(isCompactBrowseWebUrl("https://cdk.linux.do/"))
        assertFalse(isCompactBrowseWebUrl("https://linux.do/login"))
        assertFalse(isCompactBrowseWebUrl("https://linux.do/challenge#lindo-verify"))
    }

    @Test
    fun parsesMiniAppIframeTitleAndLinkedRedEnvelopeCoverImage() {
        val html = """
            <iframe src="https://linux.do/apps/019a" title="❄LDC红包分发"></iframe>
            <p><a href="https://credit.linux.do/redenvelope/999"><img src="https://cdn.example.com/rp.png" alt="抢红包"></a></p>
        """.trimIndent()

        val blocks = DiscourseAstParser.parseCookedHtml(html)
        val media = blocks.filterIsInstance<PostBlockNode.Media>().firstOrNull()
        assertNotNull(media)
        assertEquals("iframe", media.kind)
        assertEquals("❄LDC红包分发", media.label)

        val gallery = blocks.filterIsInstance<PostBlockNode.ImageGallery>().firstOrNull()
        assertNotNull(gallery)
        assertEquals("https://credit.linux.do/redenvelope/999", gallery.linkUrls.firstOrNull())
    }

    @Test
    fun browseToolbarPrefersLivePageTitleAndFriendlySpecialFallback() {
        assertEquals(
            "❄LDC红包分发 - LINUX DO",
            webPageToolbarLabel(
                initialUrl = "https://linux.do/apps/019a",
                currentUrl = "https://linux.do/apps/019a",
                pageTitle = "❄LDC红包分发 - LINUX DO"
            )
        )
        assertEquals(
            "LDC 积分红包",
            webPageToolbarLabel(
                initialUrl = "https://credit.linux.do/redenvelope/123",
                currentUrl = "https://credit.linux.do/redenvelope/123",
                pageTitle = null
            )
        )
    }

    @Test
    fun oneboxExtractsCoverPreviewImageAndIgnoresSiteIcon() {
        val withCover = DiscourseAstParser.parseCookedHtml(
            """
            <aside class="onebox allowlistedgeneric" data-onebox-src="https://fm.example.com/">
              <header class="source">
                <img src="https://fm.example.com/favicon.ico" class="site-icon" width="32" height="32">
                <a href="https://fm.example.com/">李志 FM</a>
              </header>
              <article class="onebox-body">
                <div class="aspect-image-full-size"><img src="https://fm.example.com/og-cover.jpg" class="thumbnail"></div>
                <h3><a href="https://fm.example.com/">李志 FM</a></h3>
                <p>李志 黑胶在线播放器</p>
              </article>
            </aside>
            """.trimIndent()
        )
        val cardWithCover = withCover.filterIsInstance<do_.linux.lindo.core.render.PostBlockNode.OneboxCard>().single()
        assertEquals("https://fm.example.com/og-cover.jpg", cardWithCover.imageUrl)

        val faviconOnly = DiscourseAstParser.parseCookedHtml(
            """
            <aside class="onebox allowlistedgeneric" data-onebox-src="https://example.com/article">
              <header class="source">
                <img src="https://example.com/favicon.ico" class="site-icon" width="32" height="32">
                <a href="https://example.com/article">example.com</a>
              </header>
              <article class="onebox-body">
                <img src="https://example.com/small-icon.png" class="site-icon">
                <h3><a href="https://example.com/article">仅文字卡片</a></h3>
                <p>没有 OG 大图</p>
              </article>
            </aside>
            """.trimIndent()
        )
        val cardNoCover = faviconOnly.filterIsInstance<do_.linux.lindo.core.render.PostBlockNode.OneboxCard>().single()
        kotlin.test.assertNull(cardNoCover.imageUrl)
    }
}
