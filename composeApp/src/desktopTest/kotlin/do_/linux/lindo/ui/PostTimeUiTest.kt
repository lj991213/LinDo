package do_.linux.lindo.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.*
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.ui.components.LocalAllowAvatarLookup
import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.test.*

@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class PostTimeUiTest {
    @Test fun localTimeUsesPublicationInstantAndLeavesOldCacheIntact() {
        val stamp = "2026-11-10T17:07:49.654Z"
        assertEquals("2026/11/11 01:07", formatPostTime(stamp, "1h", ZoneId.of("Asia/Shanghai")))
        assertEquals("2026/11/10 17:07", formatPostTime("2026-11-11T01:07:49+08:00", "1h", ZoneId.of("UTC")))
        for (bad in listOf(null, "", "not an instant")) assertEquals("1h", formatPostTime(bad, "1h"))
    }

    @Test fun toggleChangesLoadedRowsInPlace() = preview(false)
    @Test fun narrowReaderWithLargeText() = preview(true)

    private fun preview(narrow: Boolean) = runDesktopComposeUiTest(width = if (narrow) 320 else 390, height = 440) {
        useTestImageLoader()
        val palette = buildLinDoPalette(narrow)
        val variant = if (narrow) "narrow" else "standard"
        val saved = CommunityCustomization.preferences
        val previous = CommunityCustomization.onPersist
        var jumpedTo = 0
        val changes = mutableListOf<CustomizationPreferences>()
        CommunityCustomization.restore(false, false, null)
        CommunityCustomization.onPersist = { changes.add(it) }
        val iso = LocalDateTime.of(2026,11,11,1,7).atZone(ZoneId.systemDefault()).toInstant().toString()
        val parent = PostItemModel(2, 2, 2, "lin", displayName = if (narrow) "小林今天又在看夕阳和晚霞" else "小林", createdAtText = "3h", createdAtIso = iso,
            cookedHtml = "<p>拍摄日落的地点在哪里呀？</p>", avatarTemplate = "/user_avatar/linux.do/lin/{size}/1.png", replyCount = 1)
        val child = PostItemModel(3, 3, 3, "moon", displayName = if (narrow) "Moonlight 很长的楼主昵称" else "Moonlight", createdAtText = "3h", createdAtIso = iso,
            cookedHtml = "<p>就在湖边的木栈道上。</p>", avatarTemplate = "/user_avatar/linux.do/moon/{size}/1.png", replyToPostNumber = 2)
        try {
            setContent {
                CompositionLocalProvider(LocalPalette provides palette, LocalDensity provides Density(1f, if (narrow) 1.18f else 1f),
                    androidx.compose.ui.platform.LocalInspectionMode provides true,
                    coil3.compose.LocalAsyncImagePreviewHandler provides fixturePortraits,
                    LocalAllowAvatarLookup provides false, LocalLinDoAnimations provides false) {
                    Column(Modifier.fillMaxSize().background(palette.cardSurface)) {
                        PostTimeSetting()
                        androidx.compose.material3.HorizontalDivider(color = palette.hairline)
                        CommunityPostFloor(
                            post = parent, childReplies = listOf(child), initiallyExpandInlineReplies = true,
                            includeRemoteReplies = false, opUsername = "moon", fontScale = 1f, enableAnimations = false,
                            onInspectBadge = {}, onInspectUser = {}, onReplyFloor = {}, onQuoteFloor = { _,_ -> },
                            onJumpToFloorNumber = { jumpedTo = it }, onRequestLogin = {}
                        )
                    }
                }
            }
            onAllNodesWithText("3h", substring = true).assertCountEquals(2)
            savePreview("post-time-$variant-relative")
            onNodeWithText("显示完整回复时间").performClick()
            onAllNodesWithText("2026/11/11 01:07", substring = true).assertCountEquals(2)
            savePreview("post-time-$variant-full")
            for (floor in listOf(2, 3)) {
                val meta = onNodeWithText("$floor 楼 · 2026/11/11 01:07", useUnmergedTree = true)
                meta.assertIsDisplayed()
                val bounds = meta.fetchSemanticsNode().boundsInRoot
                val right = onNodeWithTag("post_floor_card_2").fetchSemanticsNode().boundsInRoot.right
                assertTrue(bounds.right in (right - 55f)..right, "time should follow floor $floor at the right edge: $bounds")
                val layouts = mutableListOf<TextLayoutResult>()
                meta.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
                val info = layouts.single()
                // The semantics paragraph can span the whole row. Check the actual visible glyphs.
                assertEquals(1, info.lineCount)
                assertFalse(info.isLineEllipsized(0))
                assertEquals(info.layoutInput.text.length, info.getLineEnd(0, visibleEnd = true))
                assertTrue(info.getLineRight(0) - info.getLineLeft(0) <= bounds.width + 1f)
                val name = if (floor == 2) parent.displayName else child.displayName
                val author = onNodeWithText(requireNotNull(name), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
                if (narrow) assertTrue(bounds.top >= author.bottom, "full timestamp should wrap below a long author")
                else assertTrue(bounds.left > author.right && bounds.top < author.bottom, "full timestamp should stay on the first line")
                if (floor == 3) {
                    meta.performTouchInput { click(center) }
                    waitForIdle()
                    assertEquals(3, jumpedTo)
                }
            }
            assertTrue(changes.last().showExactPostTime)
            onNodeWithText("显示完整回复时间").performClick()
            onAllNodesWithText("3h", substring = true).assertCountEquals(2)
            assertFalse(changes.last().showExactPostTime)
        } finally {
            CommunityCustomization.onPersist = null
            CommunityCustomization.update(saved)
            CommunityCustomization.onPersist = previous
        }
    }
}
