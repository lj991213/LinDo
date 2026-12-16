package do_.linux.lindo

import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.model.CommunitySearchUserHit
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.update.AppUpdateManager
import do_.linux.lindo.ui.AnimatedSignatureSlotPool
import do_.linux.lindo.ui.BookmarkTagHistoryStore
import do_.linux.lindo.ui.MarkdownUploadController
import do_.linux.lindo.ui.SignatureRenderKind
import do_.linux.lindo.ui.TopicReaderBackStack
import do_.linux.lindo.ui.hasUnfinishedUploadPlaceholder
import do_.linux.lindo.ui.normalizeAndClassifySignature
import do_.linux.lindo.ui.parseBookmarkName
import do_.linux.lindo.ui.serializeBookmarkName
import do_.linux.lindo.ui.stripUnfinishedUploadPlaceholders
import kotlinx.coroutines.Job
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class V1164IssuesAndPolishRegressionTest {

    @AfterTest
    fun tearDown() {
        BookmarkTagHistoryStore.read = null
        BookmarkTagHistoryStore.write = null
        BookmarkTagHistoryStore.clearMemoryForTest()
        AnimatedSignatureSlotPool.resetForTest()
    }

    @Test
    fun uploadPlaceholdersBlockSubmitAndAbortControllerCancelsJobsAndStripsCleanly() {
        val rawWithPending = "先写一段正文\n![正在上传 demo.png...](uploading-1700001-0)\n末尾保留文字"
        assertTrue(hasUnfinishedUploadPlaceholder(rawWithPending))
        assertTrue(hasUnfinishedUploadPlaceholder("前文 [正在上传 report.pdf...](uploading://pending-abc_1) 后文"))
        assertTrue(hasUnfinishedUploadPlaceholder("![Uploading: shot.webp]()"))
        assertFalse(hasUnfinishedUploadPlaceholder("正常图片 ![ok](upload://abc123.png) 文字"))

        val stripped = stripUnfinishedUploadPlaceholders(rawWithPending)
        assertFalse(hasUnfinishedUploadPlaceholder(stripped))
        assertEquals("先写一段正文\n末尾保留文字", stripped)

        var stripTriggered = false
        val controller = MarkdownUploadController().apply {
            onStripAndReset = { stripTriggered = true }
        }
        val job1 = Job()
        val job2 = Job()
        controller.registerJob(job1)
        controller.registerJob(job2)
        val epochBefore = controller.currentEpoch()
        controller.abortAll()
        assertEquals(epochBefore + 1, controller.currentEpoch())
        assertTrue(job1.isCancelled)
        assertTrue(job2.isCancelled)
        assertTrue(stripTriggered)
    }

    @Test
    fun bookmarkTagsAndNoteRoundTripAndAccountHistorySuggestionsStayZeroNetwork() {
        val s1 = serializeBookmarkName(listOf("部署", "#AI", "部署"), "周末复现配置")
        assertEquals("#部署 #AI 周末复现配置", s1)
        val p1 = parseBookmarkName(s1)
        assertEquals(listOf("部署", "AI"), p1.tags)
        assertEquals("周末复现配置", p1.note)

        // Remark starting with `#` must not be misparsed as a tag on reload
        val sHashNote = serializeBookmarkName(emptyList(), "#3 楼有关键脚本")
        val pHashNote = parseBookmarkName(sHashNote)
        assertTrue(pHashNote.tags.isEmpty())
        assertEquals("#3 楼有关键脚本", pHashNote.note)

        val sBoth = serializeBookmarkName(listOf("运维"), "#12 楼命令")
        val pBoth = parseBookmarkName(sBoth)
        assertEquals(listOf("运维"), pBoth.tags)
        assertEquals("#12 楼命令", pBoth.note)

        // Per-account persistence & extraction without extra requests
        val backing = HashMap<String, String>()
        BookmarkTagHistoryStore.read = { backing[it] }
        BookmarkTagHistoryStore.write = { k, v -> backing[k] = v }

        BookmarkTagHistoryStore.recordTags("Alice", listOf("Rust", "Tauri"))
        BookmarkTagHistoryStore.recordTags("Bob", listOf("Compose"))
        BookmarkTagHistoryStore.clearMemoryForTest()

        val aliceSug = BookmarkTagHistoryStore.suggestTags(
            owner = "alice",
            extractedNames = listOf("#Cloudflare 过盾经验", "纯备注无标签"),
            selectedTags = listOf("Rust"),
            query = ""
        )
        assertEquals(listOf("Tauri", "Cloudflare"), aliceSug)

        val bobSug = BookmarkTagHistoryStore.suggestTags(owner = "bob")
        assertEquals(listOf("Compose"), bobSug)
    }

    @Test
    fun signatureClassifierSeparatesAnimatedSvgFromRasterAndStripsExecutableTags() {
        // Bare dynamic SVG URL
        val typingSvg = normalizeAndClassifySignature("https://readme-typing-svg.demolab.com?lines=Hello+LinuxDo")
        assertEquals(SignatureRenderKind.ANIMATED_SVG, typingSvg.kind)
        assertEquals("https://readme-typing-svg.demolab.com?lines=Hello+LinuxDo", typingSvg.singleImageUrl)

        // Inline SMIL animated SVG with malicious script/event attempt -> script stripped, classified ANIMATED_SVG
        val inlineSvg = normalizeAndClassifySignature(
            """<div><script>alert(1)</script><svg viewBox="0 0 100 20" onload="evil()"><circle cx="10" cy="10" r="5"><animate attributeName="cx" from="10" to="90" dur="2s" repeatCount="indefinite"/></circle></svg></div>"""
        )
        assertEquals(SignatureRenderKind.ANIMATED_SVG, inlineSvg.kind)
        assertFalse(inlineSvg.sanitizedHtml.contains("<script", ignoreCase = true))
        assertFalse(inlineSvg.sanitizedHtml.contains("onload", ignoreCase = true))

        // Static PNG / text signature -> STATIC_OR_RASTER
        val staticImg = normalizeAndClassifySignature("/uploads/default/original/3X/a/b/sig.png")
        assertEquals(SignatureRenderKind.STATIC_OR_RASTER, staticImg.kind)
        assertEquals("https://linux.do/uploads/default/original/3X/a/b/sig.png", staticImg.singleImageUrl)

        // Slot pool strictly caps concurrent animated SVG WebViews at 3
        val t1 = AnimatedSignatureSlotPool.tryAcquire()
        val t2 = AnimatedSignatureSlotPool.tryAcquire()
        val t3 = AnimatedSignatureSlotPool.tryAcquire()
        val t4 = AnimatedSignatureSlotPool.tryAcquire()
        assertNotNull(t1)
        assertNotNull(t2)
        assertNotNull(t3)
        assertNull(t4)
        AnimatedSignatureSlotPool.release(t2)
        val t5 = AnimatedSignatureSlotPool.tryAcquire()
        assertNotNull(t5)
    }

    @Test
    fun staticUpdateManifestAndSha256SumsSynthesisEnforceDigestVerification() {
        val nextBuild = LinDoDiagnosticLogger.APP_BUILD + 2
        val validSha = "a".repeat(64)
        val manifestJson = """
            {
              "schema_version": 1,
              "stable": {
                "tag_name": "v1.1.64",
                "prerelease": false,
                "published_at": "2026-12-15T12:00:00Z",
                "body": "- 修复全部 Open Issues",
                "assets": [
                  {
                    "name": "lindo-1.1.64-build$nextBuild.apk",
                    "size": 15200000,
                    "digest": "sha256:$validSha",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.64/lindo-1.1.64-build$nextBuild.apk"
                  }
                ]
              }
            }
        """.trimIndent()
        val parsed = AppUpdateManager.parseStaticManifestChannel(manifestJson, betaChannel = false)
        assertNotNull(parsed)
        assertTrue(parsed.hasUpdate)
        assertEquals("1.1.64", parsed.latestVersionName)
        assertEquals(nextBuild, parsed.latestVersionCode)
        assertEquals(validSha, parsed.sha256)

        val sumsRaw = "$validSha  lindo-1.1.64-build$nextBuild.apk\n"
        val synth = AppUpdateManager.synthesizeReleaseJsonFromSums("v1.1.64", sumsRaw)
        assertNotNull(synth)
        val fromSums = AppUpdateManager.parseGithubRelease(synth)
        assertTrue(fromSums.hasUpdate)
        assertEquals(validSha, fromSums.sha256)
    }

    @Test
    fun nullableTrustLevelAndTopicReaderBackStackFollowT2Contracts() {
        // LD-073: omitted trustLevel stays null instead of fabricating Lv1
        assertNull(TopicUser(id = 1, username = "u1").trustLevel)
        assertNull(CommunitySearchUserHit(username = "u2").trustLevel)
        assertNull(PostItemModel(id = 10, postNumber = 1, userId = 3, username = "u3").trustLevel)

        // LD-089: back stack caps at 10, deduplicates topic IDs, and pops LIFO
        val stack = TopicReaderBackStack<String>(maxDepth = 10)
        for (id in 1..12) {
            stack.push(
                TopicReaderBackStack.Entry(
                    summary = TopicSummary(
                        id = id,
                        title = "Topic $id",
                        originalPoster = TopicUser(id = 1, username = "u1")
                    ),
                    view = null,
                    floor = id * 2,
                    returnSheet = null
                )
            )
        }
        assertEquals(10, stack.entries.size)
        val top = stack.pop()
        assertNotNull(top)
        assertEquals(12, top.summary.id)
        assertEquals(24, top.floor)
        stack.clear()
        assertFalse(stack.isNotEmpty)
    }
}
