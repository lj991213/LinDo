package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class MiniAppsUiTest {
    @Test fun standardDark() = library(true, false)
    @Test fun standardLight() = library(false, false)
    @Test fun lightweightLight() = library(false, true)
    @Test fun lightweightDarkNarrow() = library(true, true, 320, 1.16f)

    private fun library(dark: Boolean, lite: Boolean, width: Int = 390, scale: Float = 1f) =
        runDesktopComposeUiTest(width = width, height = 810) {
            val oldRead = AppLibrary.read
            val oldWrite = AppLibrary.write
            val store = mutableMapOf<String, String>()
            val opens = mutableListOf<String>()
            val style = if (lite) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD
            val palette = buildLinDoPalette(dark, visualStyle = style)
            val sample = (if (lite) "lite" else "standard") + if (dark) "-dark" else "-light"
            val base = "https://linux.do/apps"
            var state by mutableStateOf(CommunityPanelState("reader").apply { open(base) })
            try {
                AppLibrary.read = { store[it] }
                AppLibrary.write = { owner, data -> store[owner] = data }
                setContent {
                    CompositionLocalProvider(
                        LocalPalette provides palette, LocalLinDoDarkTheme provides dark,
                        LocalLinDoAnimations provides false, LocalDensity provides Density(1f, scale)
                    ) {
                        MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                            CommunityPanel(state) { opens.add(it) }
                        }
                    }
                }
                onNodeWithText("浏览全部微应用").assertIsDisplayed()
                onNodeWithText("LD Hub").assertIsDisplayed()
                onNodeWithText("暂无应用").assertDoesNotExist()
                assertTrue(opens.isEmpty())
                savePreview("apps-$sample")
                onNodeWithText("浏览全部微应用").performClick()
                assertEquals(listOf(base), opens)
                onNodeWithContentDescription("收藏 LD Hub").performClick()
                onNodeWithText("最近使用").performClick()
                onNodeWithText("还没有使用记录").assertExists()
                onNodeWithText("收藏").performClick()
                onNodeWithText("LD Hub").assertExists()
                onNodeWithText("LD Hub").performClick()
                assertEquals("https://hub.linux.do/", opens.last())
                onNodeWithContentDescription("通过链接添加").performClick()
                onNodeWithTag("app-url").performTextInput("https://linux.do.evil/apps/x")
                onNodeWithText("添加到收藏").assertIsNotEnabled()
                onNodeWithTag("app-name").performTextInput("专注时钟")
                onNodeWithTag("app-url").performTextReplacement("$base/clock")
                onNodeWithText("专注时钟").assertExists()
                savePreview("add-$sample")
                onNodeWithTag("app-url").performTextReplacement("$base/clock?token=secret#private")
                onNodeWithText("添加到收藏").performClick()
                onNodeWithText("专注时钟").assertExists()
                assertFalse(store.getValue("reader").contains("secret"))
                assertEquals(2, opens.size)
                savePreview("favorites-$sample")
                onNodeWithText("专注时钟").performClick()
                assertEquals("$base/clock", opens.last())
                onNodeWithText("最近使用").performClick()
                onNodeWithContentDescription("管理 专注时钟").performClick()
                onNodeWithTag("app-name").performTextReplacement("番茄计时")
                onNodeWithText("保存").performClick()
                onNodeWithText("番茄计时").assertExists()
                onNodeWithContentDescription("管理 番茄计时").performClick()
                onNodeWithText("移除").performClick()
                onNodeWithText("取消").performClick()
                onNodeWithText("番茄计时").assertExists()
                onNodeWithTag("app-search").performTextInput("不存在的工具")
                onNodeWithText("没有匹配的应用").assertExists()
                onNodeWithText("在广场搜索").performClick()
                onNodeWithText("浏览全部微应用").assertExists()
                assertEquals(3, opens.size)
                onNodeWithContentDescription("清空搜索").performClick()
                onNodeWithText("番茄计时").assertExists()
                onNodeWithContentDescription("管理 番茄计时").performClick()
                onNodeWithText("移除").performClick()
                onNodeWithText("移除").performClick()
                onNodeWithText("番茄计时").assertDoesNotExist()
                assertFalse(store.getValue("reader").contains("clock"))
                onNodeWithTag("app-search").performTextInput("$base/zen?token=secret")
                onNodeWithContentDescription("收藏 zen").performClick()
                onNodeWithText("添加到收藏").performClick()
                onNodeWithText("zen").assertExists()
                assertFalse(store.getValue("reader").contains("secret"))
                runOnIdle { state = CommunityPanelState("").apply { open(base) } }
                onNodeWithText("浏览全部微应用").assertIsDisplayed()
                onNodeWithText("LD Hub").assertDoesNotExist()
                onNodeWithText("收藏").performClick()
                onNodeWithText("zen").assertDoesNotExist()
                onNodeWithText("还没有收藏").assertExists()
                assertEquals(3, opens.size)
            } finally {
                AppLibrary.read = oldRead
                AppLibrary.write = oldWrite
            }
        }
}
