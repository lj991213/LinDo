package do_.linux.lindo
import do_.linux.lindo.core.links.NativeFeature
import do_.linux.lindo.core.links.resolveFeature
import do_.linux.lindo.ui.*
import kotlin.test.*
import do_.linux.lindo.core.render.DiscourseAstParser
import do_.linux.lindo.core.render.PostBlockNode
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue

class GuestAndLinksTest {
    @Test fun explicitGuestCannotOverrideSessionOrPendingAuth() {
        assertFalse(guestBoot(GuestChoice.WELCOME, false, false))
        assertTrue(guestBoot(GuestChoice.BROWSE, false, false))
        assertFalse(guestBoot(GuestChoice.BROWSE, true, false))
        assertFalse(guestBoot(GuestChoice.BROWSE, false, true))
        assertFalse(guestBoot(GuestChoice.EXPIRED, true, false))
    }
    @Test fun onlyAllowLocalDestinationsAndReadOnlyLegacyAliases() {
        assertEquals(6, NativeFeature.entries.size)
        for (item in NativeFeature.entries) {
            val url = "lindo://go/" + item.slug
            val anchor = "#lindo-go-" + item.slug
            val official = "https://lucaslus.github.io/LinDo/go/" + item.slug + "/"
            assertEquals(url, item.url)
            assertEquals("[LinDo · ${item.path}]($anchor)", item.markdown())
            assertEquals("[继续]($anchor)", item.markdown("继续"))
            assertFalse(item.markdown("x](evil)").contains("](evil)"))
            for (link in listOf(url, anchor, official, official.dropLast(1), "https://linux.do/t/topic/123" + anchor)) {
                assertEquals(item, resolveFeature(link), link)
                for (suffix in listOf("?install=1", "#x", "/../beta", "%2f")) assertNull(resolveFeature(link + suffix))
            }
            for (link in listOf(url.replace("go/", "user@go/"), "lindo://auth_redirect", "lindo://qr-login",
                "https://example.org/" + anchor, "https://evil.invalid:18443/dl/assets/lindo-go/${item.slug}/",
                url.replace("go/", "go/../"), url.replace("go/", "go/%2f"))) assertNull(resolveFeature(link))
        }
    }
    @Test fun cookedPostsAndChatKeepLocalTargetsButLeaveExamplesAndFootnotesAlone() {
        val html = """<p>见 lindo://go/diagnostics。<a href="#lindo-go-beta">更新</a>
            <a href="lindo://go/network">网络</a><code>lindo://go/apps</code>
            <a href="#fn1">脚注</a> lindo://go/apps?bad</p>"""
        val runs = (DiscourseAstParser.parseCookedHtml(html).single() as PostBlockNode.Paragraph).rich.runs
        assertEquals(listOf("#lindo-go-diagnostics", "#lindo-go-beta", "#lindo-go-network", "#fn1"),
            runs.mapNotNull { it.href })
        val chat = chatDisplay("看 [这里](#lindo-go-beta) 或 lindo://go/network。 `lindo://go/apps`")
        assertEquals(2, chat.getLinkAnnotations(0, chat.length).size)
    }
    @Test fun pasteRespectsSelectedLabelsAndCode() {
        val item = NativeFeature.BETA
        val url = item.url
        fun insert(left: String, selection: String, right: String, raw: String = url): String =
            featurePaste(TextFieldValue(left + selection + right, TextRange(left.length, left.length + selection.length)),
                         TextFieldValue(left + raw + right, TextRange(left.length + raw.length))).text
        assertEquals("见" + item.markdown("这里") + "。", insert("见", "这里", "。"))
        assertEquals(item.markdown(), insert("", "", "", "https://lucaslus.github.io/LinDo/go/beta/"))
        val oldMd = "[这里](https://lucaslus.github.io/LinDo/go/beta/)"
        assertEquals(item.markdown("这里"), insert("", "", "", oldMd))
        assertEquals("`$oldMd`", insert("`", "", "`", oldMd))
        assertEquals("`" + url + "`", insert("`", "", "`"))
        assertEquals("[链接](" + url + ")", insert("[链接](", "", ")"))
        assertEquals(url + " 示例", insert("", "", "", url + " 示例"))
    }
    @Test fun privateRecipientNeverSurvivesCancellationOrAccountSwitch() {
        val target = GuestReturn()
        target.privateRecipient = "alice"
        assertNull(target.resumeRecipient("Alice", false))
        assertNull(target.resumeRecipient("bob", true))
        assertEquals("alice", target.resumeRecipient("bob", false))
        target.clear()
        assertNull(target.resumeRecipient("bob", false))
    }
}
