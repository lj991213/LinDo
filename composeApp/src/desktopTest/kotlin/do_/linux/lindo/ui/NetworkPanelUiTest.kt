package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import do_.linux.lindo.core.network.*
import do_.linux.lindo.core.links.NativeFeature
import kotlinx.coroutines.CompletableDeferred
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class NetworkPanelUiTest {
    @BeforeTest fun prepare() {
        EchRoutingPolicy.resetForTest()
        EchRoutingPolicy.publishSnapshot(EchRuntimeSnapshot(supported = true))
    }
    @AfterTest fun reset() = EchRoutingPolicy.resetForTest()

    @Test fun singleProbeSuccessAndExplicitClear() = runDesktopComposeUiTest(width = 390, height = 184) {
        val p = buildLinDoPalette(true)
        var probes = 0
        val clears = java.util.concurrent.atomic.AtomicInteger()
        val response = CompletableDeferred<LinuxDoRepository.ForumProbeResult>()
        EchRoutingPolicy.clearNetworkMemory = { clears.incrementAndGet() == 1 }
        setContent {
            MaterialTheme {
                CompositionLocalProvider(LocalPalette provides p, LocalLinDoAnimations provides true) {
                    Column(Modifier.fillMaxSize().background(p.canvas).padding(top = 8.dp)) {
                        NetworkRoutingSetting(true) { probes++; response.await() }
                    }
                }
            }
        }
        onNodeWithText("测试连接").assertIsDisplayed()
        onNodeWithText("24 小时", substring = true).assertDoesNotExist()
        assertEquals(0,probes)
        savePreview("network-idle")
        onNodeWithText("测试连接").performClick()
        onNodeWithText("测试中").assertIsNotEnabled()
        onNodeWithContentDescription("清除网络记忆").assertIsNotEnabled()
        savePreview("network-working")
        response.complete(LinuxDoRepository.ForumProbeResult(200))
        waitUntil { onAllNodesWithText("连接正常").fetchSemanticsNodes().isNotEmpty() }
        savePreview("network-connected")
        onNodeWithContentDescription("清除网络记忆").performClick()
        onNodeWithText("取消").performClick()
        assertEquals(0,clears.get())
        onNodeWithContentDescription("清除网络记忆").performClick()
        savePreview("network-confirm")
        onNodeWithText("清除记忆").performClick()
        waitUntil { onAllNodesWithText("已清除记忆").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1,clears.get())
        assertEquals(1,probes)
        assertEquals(EchRoutingMode.SMART_AUTO,EchRoutingPolicy.mode)
    }

    @Test fun challengeOrFailureNeverShowsSuccess() = runDesktopComposeUiTest(width=320,height=214) {
        val answers = listOf(200 to true,429 to false,503 to false,0 to false)
        var index = 0
        setContent {
            CompositionLocalProvider(LocalLinDoAnimations provides false) {
                NetworkRoutingSetting(true) {
                    val (http,challenge) = answers[index++]
                    LinuxDoRepository.ForumProbeResult(http,challenge)
                }
            }
        }
        listOf("测试连接","需要验证","请求受限","未能连接").forEach {
            onNodeWithText(it).performClick()
            waitForIdle()
            onNodeWithText("连接正常").assertDoesNotExist()
        }
        assertEquals(answers.size,index)
    }

    @Test fun staleResultAfterSwitchIsDiscarded() = runDesktopComposeUiTest(width=360,height=210) {
        val answer = CompletableDeferred<LinuxDoRepository.ForumProbeResult>()
        setContent { NetworkRoutingSetting(true) { answer.await() } }
        onNodeWithText("测试连接").performClick()
        onNodeWithText("跟随系统网络").performClick()
        waitForIdle()
        answer.complete(LinuxDoRepository.ForumProbeResult(200))
        waitForIdle()
        onNodeWithText("连接正常").assertDoesNotExist()
        onNodeWithText("测试连接").assertIsNotEnabled()
    }

    @Test fun standardFeatureDialog() = featureRoute(LinDoVisualStyle.STANDARD)
    @Test fun lightFeatureDialog() = featureRoute(LinDoVisualStyle.LIGHTWEIGHT)
    private fun featureRoute(style: LinDoVisualStyle) = runDesktopComposeUiTest(width = 360, height = 660) {
        val palette = buildLinDoPalette(style == LinDoVisualStyle.STANDARD, visualStyle = style)
        val target = mutableStateOf<NativeFeature?>(NativeFeature.NETWORK)
        var clears = 0
        EchRoutingPolicy.clearNetworkMemory = { clears++; true }
        setContent {
            CompositionLocalProvider(LocalPalette provides palette, LocalLinDoAnimations provides false) {
                MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                    Box(Modifier.fillMaxSize().background(palette.canvas).padding(16.dp)) {
                        if (target.value == null) FeaturePicker("") { fail("Search must not select a link") }
                    }
                    FeatureOverlay(target.value, style, { fail("Do not change theme") }) { target.value = null }
                }
            }
        }
        waitForIdle()
        captureVerificationScreenshot("feature-network-$style")
        onAllNodesWithText("网络设置").assertCountEquals(1)
        onNodeWithText("智能推荐").assertIsDisplayed()
        onNodeWithText("测试连接").assertIsDisplayed()
        onNodeWithContentDescription("关闭").performClick()
        waitForIdle()
        assertEquals(null, target.value)
        assertEquals(0, clears)
        captureVerificationScreenshot("feature-picker-$style")
        onNodeWithContentDescription("搜索功能").performTextInput("日志")
        onNodeWithText("诊断日志").assertIsDisplayed()
        onNodeWithText("网络设置").assertDoesNotExist()
        onNodeWithContentDescription("清空搜索").performClick()
        onNodeWithText("网络设置").assertIsDisplayed()
    }

    @Test fun standardWelcome() = welcome(true,false)
    @Test fun lightWelcome() = welcome(false,true)
    @Test fun compactWelcome() = welcome(true,true,320,590)
    private fun welcome(dark:Boolean, lite:Boolean, width:Int = 390,height:Int = 820) =
        runDesktopComposeUiTest(width=width,height=height) {
            EchRoutingPolicy.clearNetworkMemory = { true }
            val p = buildLinDoPalette(dark,if (lite) BrandThemeOption.GEEK_BLUE else BrandThemeOption.WARM_ORANGE,
                if (lite) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD)
            setContent {
                MaterialTheme {
                    CompositionLocalProvider(LocalPalette provides p, LocalLinDoHideMascot provides lite,
                        LocalLinDoAnimations provides false) {
                        LinDoWelcomeScreen(dark,onPrimaryWebLogin={},onBrowserOneClickAuth={},onScanQrLogin={},
                            onGuestBrowse={},onToggleDark={},onOpenAppIcon={})
                    }
                }
            }
            onNodeWithText("网络设置").performScrollTo().performClick()
            onNodeWithText("测试连接").performScrollTo().assertIsDisplayed()
            savePreview("welcome-${if (lite) "lite" else "standard"}-$width")
            onNodeWithText("使用 Linuxdo 登录").performScrollTo().assertIsDisplayed()
        }
}
