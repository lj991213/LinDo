package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import coil3.compose.LocalAsyncImagePreviewHandler
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.model.TopicUser
import kotlin.test.*

@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class PrivateMailboxUiTest {
    @Test fun standardLight() = mailbox(dark = false, light = false)
    @Test fun standardDark() = mailbox(dark = true, light = false)
    @Test fun lightweightLight() = mailbox(dark = false, light = true)
    @Test fun lightweightDarkNarrow() = mailbox(dark = true, light = true, width = 320, scale = 1.18f)

    private fun mailbox(dark: Boolean, light: Boolean, width: Int = 390, scale: Float = 1f) =
        runDesktopComposeUiTest(width = width, height = 610) {
            useTestImageLoader()
            val style = if (light) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD
            val palette = buildLinDoPalette(dark, visualStyle = style)
            val sample = (if (light) "lightweight" else "standard") + (if (dark) "-dark" else "-light")
            val titles = listOf("上次说的折叠屏问题已经好了", "周末一起去看日落？",
                "请教一下标签筛选的操作，搜索之后还能不能继续修改当前选中的标签？", "反馈已收到")
            val names = listOf("小林", "Moonlight", "山里的风和山下的云", "Lucas")
            val mail = listOf("lin", "moon", "cloud", "lucas").mapIndexed { i, user ->
                TopicSummary(
                    id = i + 1, title = titles[i], postsCount = 2 + i,
                    unreadPosts = if (i == 0) 1 else 0, unseen = i == 1,
                    lastPostedAt = listOf("20m", "41m", "1h", "1h")[i],
                    originalPoster = if (i == 1) TopicUser(1, "reader", "我的名字")
                        else TopicUser(i + 10, user, names[i], "/user_avatar/linux.do/$user/{size}/1.png"),
                    participantAvatars = if (i == 1) listOf(
                        TopicUser(1, "Reader"), TopicUser(11, "moon", "Moonlight", "/user_avatar/linux.do/moon/{size}/1.png")
                    ) else emptyList()
                )
            }
            var opened = 0
            var moved = 0
            val entry = PrivateMailboxStart("reader", inbox = mail, onMoved = { _, _ -> moved++ })
            setContent {
                CompositionLocalProvider(
                    LocalPalette provides palette, LocalLinDoDarkTheme provides dark,
                    LocalLinDoAnimations provides false, LocalInspectionMode provides true,
                    LocalAsyncImagePreviewHandler provides fixturePortraits, LocalDensity provides Density(1f, scale)
                ) {
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                        UserPrivateMessagesSheet("reader", null, start = entry, onDismiss = {},
                            onSelectMessageTopic = { item, _ -> opened = item.id })
                    }
                }
            }
            waitForIdle()
            savePreview("mailbox-$sample")
            onAllNodesWithContentDescription("归档私信").assertCountEquals(4)
            onAllNodesWithText("管理私信").assertCountEquals(0)
            onNodeWithContentDescription("已归档").assertIsDisplayed()
            onAllNodesWithText("归档").assertCountEquals(0)
            onNodeWithText("未读").assertIsDisplayed()
            onNodeWithText("Moonlight").assertExists()
            onNodeWithText("我的名字").assertDoesNotExist()
            onNodeWithTag("pm_open_1").performClick()
            assertEquals(1, opened)
            onNodeWithTag("pm_move_3").performClick()
            onNodeWithText("要归档这段会话吗？").assertExists()
            assertEquals(1, opened, "An archive click must not also open the conversation")
            onNodeWithText("取消").performClick()
            onNodeWithTag("pm_open_3").assertExists()
            assertEquals(0, moved)
        }
}
