package do_.linux.lindo
import do_.linux.lindo.ui.*
import kotlin.test.*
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
    @Test fun strictMatchingAndSafeSelection() {
        assertEquals(6, NativeFeature.entries.size)
        for (item in NativeFeature.entries) {
            assertEquals(item, resolveFeature(item.url))
            assertEquals(item, resolveFeature(item.url.dropLast(1)))
            assertEquals(item, resolveFeature("https://lucaslus.github.io/LinDo/go/"+item.slug+"/"))
            for (url in listOf(item.url+"?install=1", item.url+"#", item.url.replace("https://","https://me@"),
                item.url.replace("https:","http:"),item.url.replace(item.slug+"/","../"+item.slug+"/"),
                item.url.replace(item.slug+"/","%2f"+item.slug+"/"),item.url.replace("org:","org.evil:"))) {
                assertNull(resolveFeature(url))
            }
            assertEquals("[继续]("+item.url+")", item.markdown("继续"))
            assertFalse(item.markdown("x](evil)").contains("](evil)"))
        }
    }
    @Test fun pasteRespectsSelectedLabelsAndCode() {
        val item = NativeFeature.BETA
        val url = item.url
        fun insert(left: String, selection: String, right: String, raw: String = url): String =
            featurePaste(TextFieldValue(left + selection + right, TextRange(left.length, left.length + selection.length)),
                         TextFieldValue(left + raw + right, TextRange(left.length + raw.length))).text
        assertEquals("见" + item.markdown("这里") + "。", insert("见", "这里", "。"))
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
