package do_.linux.lindo.core.update

import do_.linux.lindo.core.links.NativeFeature
import do_.linux.lindo.core.render.DiscourseAstParser
import do_.linux.lindo.core.render.PostBlockNode
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import com.sun.net.httpserver.HttpServer
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.AuthenticatedUserProfile
import do_.linux.lindo.ui.*
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.swing.SwingUtilities
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class BetaUpdateUiRegressionTest {

    private fun <T> edt(block: () -> T): T {
        if (SwingUtilities.isEventDispatchThread()) return block()
        var result: Result<T>? = null
        SwingUtilities.invokeAndWait { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun sampleUser() = AuthenticatedUserProfile(
        userId = 42,
        username = "alice",
        displayName = "Alice",
        avatarTemplate = "",
        trustLevel = 3
    )

    @Test
    fun copyAndFollowDiagnosticLinkWithoutHostClipboardOrWebNavigation() =
        runDesktopComposeUiTest(width = 380, height = 800) {
            val writes = mutableListOf<String>()
            val fake = object : androidx.compose.ui.platform.ClipboardManager {
                override fun getText(): AnnotatedString? = null
                override fun setText(annotatedString: AnnotatedString) { writes += annotatedString.text }
            }
            val opened = AtomicReference<NativeFeature>()
            val page = androidx.compose.runtime.mutableStateOf("")
            setContent {
                val palette = buildLinDoPalette(true, BrandThemeOption.OFFICIAL_GOLD)
                CompositionLocalProvider(LocalPalette provides palette, LocalClipboardManager provides fake,
                    LocalFeatureOpen provides { opened.set(it) }) {
                    if (page.value.isEmpty()) CopyFeatureLink(NativeFeature.DIAGNOSTICS)
                    else {
                        val post = DiscourseAstParser.parseCookedHtml(page.value).single() as PostBlockNode.Paragraph
                        RichPostText(post.rich, palette, { fail("Unexpected external navigation") })
                    }
                }
            }
            for (action in listOf("复制页面链接", "复制为 Markdown")) {
                edt { onNodeWithContentDescription("分享功能链接 · 我的 → 诊断日志").performClick() }
                waitForIdle()
                edt { onNodeWithText(action).performClick() }
                mainClock.advanceTimeBy(1200)
                waitForIdle()
            }
            assertEquals(listOf("lindo://go/diagnostics", "[LinDo · 我的 → 诊断日志](#lindo-go-diagnostics)"), writes)
            for (html in listOf("<p>${writes[0]}</p>", """<p><a href="#lindo-go-diagnostics">LinDo · 我的 → 诊断日志</a></p>""")) {
                opened.set(null)
                edt { page.value = html }
                waitForIdle()
                onNodeWithText("LinDo · 我的 → 诊断日志").performTouchInput { click(center) }
                waitForIdle()
                assertEquals(NativeFeature.DIAGNOSTICS, opened.get())
            }
        }

    @Test
    fun featurePickerAndGuestBetaLinkStayLocalUntilExplicitCheck() =
        runDesktopComposeUiTest(width = 380, height = 800) {
            val checks = AtomicInteger()
            val endpoint = AppUpdateManager.betaApiEndpointOverrideForTest
            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            server.createContext("/beta") { ex ->
                checks.incrementAndGet()
                ex.sendResponseHeaders(503, -1)
                ex.close()
            }
            server.start()
            try {
                AppUpdateManager.betaApiEndpointOverrideForTest = "http://127.0.0.1:${server.address.port}/beta"
                val target = androidx.compose.runtime.mutableStateOf<NativeFeature?>(null)
                val inserted = AtomicReference<String>()
                setContent {
                    val palette = buildLinDoPalette(true, BrandThemeOption.OFFICIAL_GOLD)
                    CompositionLocalProvider(LocalPalette provides palette, LocalLinDoAnimations provides false) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            val handler = featureUriHandler { target.value = it }
                            FeaturePicker("看看这里") { markdown ->
                                inserted.set(markdown)
                                handler.openUri(markdown.substringAfter("](").removeSuffix(")"))
                            }
                            FeatureOverlay(target.value, LinDoVisualStyle.entries.last(), { fail("Must not change theme") }) {
                                target.value = null
                            }
                        }
                    }
                }
                waitForIdle()
                edt { onNodeWithText("Beta 版本").performClick() }
                waitForIdle()
                assertEquals(NativeFeature.BETA.markdown("看看这里"), inserted.get())
                onNodeWithText("检查 Beta 版本").assertIsDisplayed()
                edt { onNodeWithText("取消").performClick() }
                waitForIdle()
                assertNull(target.value)
                assertEquals(0, checks.get())
                assertFalse(AppUpdateManager.betaDialogVisible)
            } finally {
                AppUpdateManager.betaApiEndpointOverrideForTest = endpoint
                server.stop(0)
            }
        }

    @Test
    fun betaRowPlacedUnderCheckUpdateShowsWarningDialogAndCancelDoesNothing() =
        runDesktopComposeUiTest(width = 420, height = 900) {
            val prevOverride = AppUpdateManager.betaApiEndpointOverrideForTest
            val prevPrompted = AppUpdateManager.lastPromptedRelease
            val hits = AtomicInteger(0)
            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            server.createContext("/releases") { ex ->
                hits.incrementAndGet()
                val body = "[]".toByteArray()
                ex.sendResponseHeaders(200, body.size.toLong())
                ex.responseBody.use { it.write(body) }
            }
            server.start()
            try {
                AppUpdateManager.betaApiEndpointOverrideForTest = "http://127.0.0.1:${server.address.port}/releases"
                AppUpdateManager.lastPromptedRelease = "stable-sentinel"

                setContent {
                    val palette = buildLinDoPalette(false, BrandThemeOption.OFFICIAL_GOLD)
                    CompositionLocalProvider(LocalPalette provides palette, LocalLinDoAnimations provides false) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityProfileScreen(
                                isDarkTheme = false,
                                fontScale = 1f,
                                enableAnimations = false,
                                isAuthorized = true,
                                currentUser = sampleUser(),
                                fullProfile = null,
                                onAutoRefreshProfile = {},
                                onToggleDark = {},
                                onChangeFontScale = {},
                                onToggleAnimations = {},
                                onOpenNotifications = {},
                                onOpenActivities = {},
                                onOpenBookmarks = {},
                                onOpenReadHistory = {},
                                onOpenCloudDrafts = {},
                                onOpenPrivateMessages = {},
                                onInspectBadge = {},
                                onOpenAuthSheet = {},
                                onOpenWebUrl = {},
                                onOpenDebugDiagnostics = {},
                                onOpenAboutSheet = {},
                                onRequestLogin = {},
                                onLogout = {}
                            )
                        }
                    }
                }

                waitForIdle()
                edt {
                    val list = onAllNodes(hasScrollToNodeAction()).onFirst()
                    list.performScrollToNode(hasText("关于 Lindo"))
                }
                waitForIdle()

                val checkTop = onNodeWithText("检查更新").fetchSemanticsNode().boundsInRoot.top
                val betaTop = onNodeWithText("Beta 版本").fetchSemanticsNode().boundsInRoot.top
                val aboutTop = onNodeWithText("关于 Lindo").fetchSemanticsNode().boundsInRoot.top
                assertTrue(checkTop < betaTop && betaTop < aboutTop, "Expected 检查更新 ($checkTop) < Beta 版本 ($betaTop) < 关于 Lindo ($aboutTop)")

                edt { onNodeWithTag("profile_beta_update_row").performClick() }
                waitForIdle()

                onNodeWithText("体验 Beta 测试版").assertIsDisplayed()
                onNodeWithText("不会触发全局更新弹窗提醒", substring = true).assertIsDisplayed()
                onNodeWithText("直接覆盖升级回正式版", substring = true).assertIsDisplayed()
                onNodeWithText("取消").assertIsDisplayed()
                onNodeWithText("检查 Beta 版本").assertIsDisplayed()

                edt { onNodeWithText("取消").performClick() }
                waitForIdle()

                onAllNodesWithText("体验 Beta 测试版").assertCountEquals(0)
                assertEquals(0, hits.get(), "Cancel must not trigger any network check")
                assertEquals("stable-sentinel", AppUpdateManager.lastPromptedRelease)
                assertFalse(AppUpdateManager.betaDialogVisible)
            } finally {
                server.stop(0)
                AppUpdateManager.betaApiEndpointOverrideForTest = prevOverride
                AppUpdateManager.lastPromptedRelease = prevPrompted
                AppUpdateManager.dismissDialog()
            }
        }

    @Test
    fun betaConfirmDownloadsVerifiesSha256InstallsAndIsolatesGlobalPromptState() =
        runDesktopComposeUiTest(width = 420, height = 900) {
            val prevOverride = AppUpdateManager.betaApiEndpointOverrideForTest
            val prevPrompted = AppUpdateManager.lastPromptedRelease
            val prevPersist = AppUpdateManager.persistPromptedRelease
            val prevInstaller = AppUpdateManager.apkInstaller
            val prevCache = AppUpdateManager.cacheDirProvider
            val stableBefore = AppUpdateManager.latestInfo
            val hadNoticeBefore = AppUpdateManager.hasPendingNotice
            val cache = Files.createTempDirectory("lindo-beta-ui-test").toFile()
            val bytes = ByteArray(120_000) { (it * 7).toByte() }
            val validDigest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            val installedFile = AtomicReference<File?>(null)
            val downloads = AtomicInteger(0)
            val persistedPrompts = mutableListOf<String>()
            var servedDigest = validDigest
            var releasesPayload = ""

            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            val base = "http://127.0.0.1:${server.address.port}"
            val betaBuild = LinDoDiagnosticLogger.APP_BUILD + 10
            releasesPayload = """
                [
                  {
                    "tag_name": "v9.9.9-beta.2",
                    "draft": false,
                    "prerelease": true,
                    "published_at": "2026-12-10T10:00:00Z",
                    "assets": [
                      {
                        "name": "lindo-9.9.9-beta.2-build${betaBuild - 5}.apk",
                        "size": ${bytes.size},
                        "digest": "sha256:$validDigest",
                        "browser_download_url": "$base/beta2.apk"
                      }
                    ]
                  },
                  {
                    "tag_name": "v9.9.9-beta.10",
                    "draft": false,
                    "prerelease": true,
                    "published_at": "2026-12-10T12:00:00Z",
                    "body": "- 抢先体验新版测试特性",
                    "assets": [
                      {
                        "name": "lindo-9.9.9-beta.10-build$betaBuild.apk",
                        "size": ${bytes.size},
                        "digest": "sha256:$servedDigest",
                        "browser_download_url": "$base/beta10.apk"
                      }
                    ]
                  }
                ]
            """.trimIndent()

            server.createContext("/releases") { ex ->
                val data = releasesPayload.toByteArray()
                ex.sendResponseHeaders(200, data.size.toLong())
                ex.responseBody.use { it.write(data) }
            }
            server.createContext("/beta10.apk") { ex ->
                downloads.incrementAndGet()
                ex.sendResponseHeaders(200, bytes.size.toLong())
                ex.responseBody.use { it.write(bytes) }
            }
            server.start()
            try {
                AppUpdateManager.betaApiEndpointOverrideForTest = "$base/releases"
                AppUpdateManager.cacheDirProvider = { cache }
                AppUpdateManager.lastPromptedRelease = "stable-1.0.0:100"
                AppUpdateManager.persistPromptedRelease = { persistedPrompts.add(it) }
                AppUpdateManager.apkInstaller = { file, sha ->
                    assertContentEquals(bytes, file.readBytes())
                    assertEquals(validDigest, sha)
                    installedFile.set(file)
                    Result.success(Unit)
                }

                setContent {
                    val palette = buildLinDoPalette(false, BrandThemeOption.OFFICIAL_GOLD)
                    CompositionLocalProvider(LocalPalette provides palette, LocalLinDoAnimations provides false) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            Box(Modifier.fillMaxSize()) {
                                CommunityProfileScreen(
                                    isDarkTheme = false,
                                    fontScale = 1f,
                                    enableAnimations = false,
                                    isAuthorized = true,
                                    currentUser = sampleUser(),
                                    fullProfile = null,
                                    onAutoRefreshProfile = {},
                                    onToggleDark = {},
                                    onChangeFontScale = {},
                                    onToggleAnimations = {},
                                    onOpenNotifications = {},
                                    onOpenActivities = {},
                                    onOpenBookmarks = {},
                                    onOpenReadHistory = {},
                                    onOpenCloudDrafts = {},
                                    onOpenPrivateMessages = {},
                                    onInspectBadge = {},
                                    onOpenAuthSheet = {},
                                    onOpenWebUrl = {},
                                    onOpenDebugDiagnostics = {},
                                    onOpenAboutSheet = {},
                                    onRequestLogin = {},
                                    onLogout = {}
                                )
                                val betaInfo = AppUpdateManager.betaUpdateInfo
                                if (AppUpdateManager.betaDialogVisible && betaInfo != null) {
                                    LindoAppUpdateDialog(info = betaInfo, onOpenExternalUrl = {})
                                }
                            }
                        }
                    }
                }

                waitForIdle()
                edt {
                    val list = onAllNodes(hasScrollToNodeAction()).onFirst()
                    list.performScrollToNode(hasText("关于 Lindo"))
                    onNodeWithTag("profile_beta_update_row").performClick()
                }
                waitForIdle()
                edt { onNodeWithText("检查 Beta 版本").performClick() }

                waitUntil(timeoutMillis = 5_000L) { AppUpdateManager.betaDialogVisible }
                waitForIdle()
                assertEquals(0, downloads.get(), "Checking alone must never start a download")
                edt { onNodeWithText("下载更新").performClick() }
                waitUntil(timeoutMillis = 8_000L) { installedFile.get() != null }
                waitForIdle()

                val apk = assertNotNull(installedFile.get())
                assertTrue(apk.name.contains("9.9.9-beta.10"), "Expected beta.10 APK filename, got ${apk.name}")
                assertEquals(1, downloads.get())
                assertFalse(AppUpdateManager.betaDialogVisible, "Dialog must close after launching installer")
                assertEquals("stable-1.0.0:100", AppUpdateManager.lastPromptedRelease, "Beta must never mutate stable prompt state")
                assertTrue(persistedPrompts.isEmpty(), "Beta must never persist to stable prompted release storage")
                assertEquals(stableBefore, AppUpdateManager.latestInfo, "Beta must never overwrite stable latestInfo")
                assertEquals(hadNoticeBefore, AppUpdateManager.hasPendingNotice, "Beta must never trigger global update notice")

                // 2. When no newer Beta exists (older prerelease), show friendly notice & never downgrade
                releasesPayload = """[{"tag_name":"v0.0.1-beta.1","draft":false,"prerelease":true,"assets":[{"name":"lindo-0.0.1-beta.1-build1.apk","size":120000,"digest":"sha256:$validDigest","browser_download_url":"$base/beta10.apk"}]}]"""
                edt { onNodeWithTag("profile_beta_update_row").performClick() }
                waitForIdle()
                edt { onNodeWithText("检查 Beta 版本").performClick() }
                waitUntil(timeoutMillis = 5_000L) {
                    edt { onAllNodesWithTag("profile_beta_feedback").fetchSemanticsNodes().isNotEmpty() }
                }
                val expectedOlderBetaCopy = if (LinDoDiagnosticLogger.APP_VERSION_NAME.contains('-')) {
                    "当前已是最新测试版"
                } else {
                    "当前暂无可用的新版 Beta 测试版"
                }
                onNodeWithText(expectedOlderBetaCopy).assertIsDisplayed()
                assertEquals(1, downloads.get(), "Older beta must never download or downgrade")

                // 2b. When GitHub has no prerelease at all, always show the empty-beta notice
                releasesPayload = "[]"
                edt { onNodeWithTag("profile_beta_update_row").performClick() }
                waitForIdle()
                edt { onNodeWithText("检查 Beta 版本").performClick() }
                waitUntil(timeoutMillis = 5_000L) {
                    edt { onAllNodesWithText("当前暂无可用的新版 Beta 测试版").fetchSemanticsNodes().isNotEmpty() }
                }
                assertEquals(1, downloads.get(), "Empty beta list must never download")

                // 3. Tampered SHA-256 must abort installation and surface error inside Beta dialog
                installedFile.set(null)
                servedDigest = "0".repeat(64)
                releasesPayload = """[{"tag_name":"v9.9.9-beta.11","draft":false,"prerelease":true,"assets":[{"name":"lindo-9.9.9-beta.11-build${betaBuild + 1}.apk","size":${bytes.size},"digest":"sha256:$servedDigest","browser_download_url":"$base/beta10.apk"}]}]"""
                edt { onNodeWithTag("profile_beta_update_row").performClick() }
                waitForIdle()
                edt { onNodeWithText("检查 Beta 版本").performClick() }
                waitUntil(timeoutMillis = 5_000L) { AppUpdateManager.betaDialogVisible }
                waitForIdle()
                assertEquals(1, downloads.get(), "Checking alone must never start a download")
                edt { onNodeWithText("下载更新").performClick() }
                waitUntil(timeoutMillis = 8_000L) {
                    edt { onAllNodesWithText("安装包完整性校验不一致", substring = true).fetchSemanticsNodes().isNotEmpty() }
                }
                assertNull(installedFile.get(), "Tampered SHA-256 APK must never invoke apkInstaller")
                assertTrue(AppUpdateManager.betaDialogVisible)
            } finally {
                server.stop(0)
                AppUpdateManager.dismissDialog()
                AppUpdateManager.betaApiEndpointOverrideForTest = prevOverride
                AppUpdateManager.lastPromptedRelease = prevPrompted
                AppUpdateManager.persistPromptedRelease = prevPersist
                AppUpdateManager.apkInstaller = prevInstaller
                AppUpdateManager.cacheDirProvider = prevCache
                cache.deleteRecursively()
            }
        }
}
