package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalTestApi::class)
class ChatUnreadDotUiTest {
    @Test
    fun lastTabShowsEntireUnreadDot() =
        checkChatTab(LinDoVisualStyle.STANDARD, width = 616, fontScale = 1f)

    @Test
    fun lastTabShowsEntireUnreadDotAfterScrollingWithLargeText() =
        checkChatTab(LinDoVisualStyle.LIGHTWEIGHT, width = 320, fontScale = 1.4f)

    private fun checkChatTab(style: LinDoVisualStyle, width: Int, fontScale: Float) =
        runDesktopComposeUiTest(width = width, height = 112) {
            val unread = mutableStateOf(true)
            val palette = buildLinDoPalette(isDark = true, visualStyle = style)
            setContent {
                CompositionLocalProvider(LocalPalette provides palette, LocalDensity provides Density(2f, fontScale)) {
                    Box(Modifier.fillMaxSize().background(palette.canvas).padding(horizontal = 14.dp)) {
                        LinDoSectionTabs(
                            labels = listOf("通知", "私信", "聊天"),
                            selectedIndex = 0,
                            unreadTabIndex = 2,
                            showUnreadDot = unread.value
                        ) { if (it == 2) unread.value = false }
                    }
                }
            }
            onNodeWithText("聊天").performScrollTo()
            captureVerificationScreenshot("chat-unread-${style.key}")
            val dot = onNodeWithContentDescription("有未读聊天", useUnmergedTree = true)
            val bounds = dot.fetchSemanticsNode().boundsInRoot
            // Check the rendered row, since a clipped node can still report its full measured size.
            val pixels = runOnUiThread { captureToImage().toPixelMap() }
            val y = bounds.center.y.roundToInt()
            val redWidth = (0 until pixels.width).count { x ->
                val color = pixels[x, y]
                color.red - color.green > 0.35f && color.red - color.blue > 0.35f
            }
            assertEquals(16, redWidth, "The full 8dp unread dot should be visible at 2x density")
            val label = onNodeWithText("聊天", useUnmergedTree = true)
            val before = label.fetchSemanticsNode().positionInRoot
            onNodeWithText("聊天").performClick()
            dot.assertDoesNotExist()
            assertEquals(before, label.fetchSemanticsNode().positionInRoot)
        }
}
