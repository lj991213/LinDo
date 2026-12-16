package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.runDesktopComposeUiTest
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@OptIn(ExperimentalTestApi::class)
class ChineseTextRenderingTest {
    @Test
    fun diagnosticLabelsRenderDistinctChineseGlyphs() {
        // A semantic text assertion still passes when every glyph renders as the same box.
        val label = "导出日志时间范围"
        val cell = 48
        runDesktopComposeUiTest(width = cell * label.length, height = cell) {
            setContent {
                CompositionLocalProvider(LocalDensity provides Density(1f)) {
                    Row(Modifier.background(Color.White)) {
                        label.forEach { character ->
                            Box(Modifier.size(cell.dp), contentAlignment = Alignment.Center) {
                                Text(character.toString(), color = Color.Black, fontSize = 24.sp)
                            }
                        }
                    }
                }
            }
            waitForIdle()
            captureVerificationScreenshot("diagnostics-chinese-glyphs")
            val pixels = runOnUiThread { captureToImage().toPixelMap() }
            val shapes = label.indices.map { index ->
                val ink = (0 until cell * cell).filter { point ->
                    pixels[index * cell + point % cell, point / cell].red < 0.5f
                }
                assertTrue(ink.isNotEmpty(), "Empty Chinese glyph at index $index")
                ink
            }
            assertEquals(label.length, shapes.distinct().size,
                "Chinese glyphs rendered identically. Check the CJK fonts on the screenshot runner.")
        }
    }
}
