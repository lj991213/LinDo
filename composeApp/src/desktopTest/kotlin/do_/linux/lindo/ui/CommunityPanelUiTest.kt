package do_.linux.lindo.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import do_.linux.lindo.core.network.ChatChannel
import kotlin.test.*

@OptIn(ExperimentalTestApi::class)
class CommunityPanelUiTest {
    @Test fun routesAndLocalDirectory() = runDesktopComposeUiTest(width = 460, height = 700) {
        val state = CommunityPanelState("reader")
        assertFalse(state.open("https://connect.linux.do/"))
        assertFalse(state.open("https://linux.do/chat/c/-/4/t/5"))
        assertTrue(state.open("https://linux.do/chat/c/-/7"))
        assertEquals(7, state.channel)
        state.back()
        state.channels = listOf(ChatChannel(7, "园丁", true, 2))
        var opened = ""
        setContent {
            CompositionLocalProvider(LocalPalette provides buildLinDoPalette(false)) {
                CommunityPanel(state) { opened = it }
            }
        }
        onNodeWithText("园丁").assertExists()
        onNodeWithContentDescription("2 条未读").assertExists()
        onNodeWithText("网页版").performClick()
        assertEquals("https://linux.do/chat", opened)
        runOnIdle { state.open("https://wiki.linux.do/") }
        onNodeWithText("信任等级").performClick()
        assertEquals("https://wiki.linux.do/LinuxDo/trustlevel", opened)
        runOnIdle { state.open("https://linux.do/apps") }
        onNodeWithText("浏览全部微应用").performClick()
        assertEquals("https://linux.do/apps", opened)
        onNodeWithText("常用服务").assertExists()
        onNodeWithText("LD Hub").performClick()
        assertEquals("https://hub.linux.do/", opened)
    }
}
