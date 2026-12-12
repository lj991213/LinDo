package do_.linux.lindo

import do_.linux.lindo.core.network.*
import do_.linux.lindo.ui.savedApp
import kotlinx.serialization.json.*
import kotlin.test.*

class CommunityToolsTest {
    @Test fun chatSnapshotAndMessages() {
        val root = Json.parseToJsonElement("""{"direct_message_channels":[{"id":7,"title":"园丁","current_user_membership":{"muted":true}}],"public_channels":[{"id":9}],"tracking":{"channel_tracking":{"7":{"unread_count":2}}}}""").jsonObject
        assertEquals(listOf(7, 9), parseDirectChatSnapshot(root, 1)?.channels?.map { it.id })
        assertEquals(0, parseDirectChatSnapshot(root, 1)?.channels?.first()?.unread)
        val data = Json.parseToJsonElement("""{"messages":[{"id":1,"message":"Hi"},{"id":1,"message":"Hi"},{"id":2,"message":"x","deleted_at":"today"},{"id":3,"chat_channel_id":9,"message":"private"}]}""").jsonObject
        assertEquals(listOf("Hi"), parseChatMessages(data, 7).map { it.text })
        assertFails { parseChatMessages(root, 7) }
    }
    @Test fun chatEventsMustBelongToTheOpenChannelAndHaveDisplayableText() {
        val data = Json.parseToJsonElement("""{"type":"channel","channel_id":7,"message":{"id":81,"chat_channel_id":7,"created_at":"2026-12-12T10:00:00Z","user":{"username":"Lin"},"message":"Hello"}}""").jsonObject
        assertEquals("Hello", chatEventMessage(7, data)?.text)
        assertNull(chatEventMessage(8, data))
        assertNull(chatEventMessage(7, JsonObject(data + ("type" to JsonPrimitive("thread")))))
        val row = data.getValue("message").jsonObject
        for (field in listOf("deleted_at" to JsonPrimitive("today"), "chat_channel_id" to JsonPrimitive(8), "message" to JsonPrimitive(""))) {
            assertNull(chatEventMessage(7, JsonObject(data + ("message" to JsonObject(row + field)))))
        }
    }

    @Test fun pinnedAppsAreIsolatedAndExcludedFromRecentLimit() {
        val library = do_.linux.lindo.ui.AppLibrary
        val data = mutableMapOf<String, String>()
        library.write = { owner, value -> data[owner] = value }
        library.read = { data[it] }
        try {
            val favorite = savedApp("https://linux.do/apps/demo")!!.copy(favorite = true)
            data["legacy"] = """[{"url":"https://linux.do/apps/demo","title":"旧名称","favorite":true}]"""
            assertEquals(favorite.copy(title = "旧名称"), library.load("legacy").single())
            val pending = favorite.copy(opened = false, title = "自己的名字")
            library.save("reader", listOf(pending, pending))
            assertEquals(pending, library.load("reader").single())
            library.record("reader", favorite.url + "?token=abc", "官方名称")
            assertEquals(pending.copy(opened = true), library.load("reader").single())
            library.save("reader", listOf(favorite))
            repeat(35) { library.record("reader", "https://linux.do/apps/$it") }
            assertEquals(31, library.load("reader").size)
            assertTrue(favorite in library.load("reader"))
            assertTrue(library.load("other").isEmpty())
        } finally {
            library.read = null
            library.write = null
        }
    }
    @Test fun savedUrlsAndOptions() {
        assertEquals("LD Hub", savedApp("https://hub.linux.do/")?.title)
        assertEquals("社区守则", savedApp("https://wiki.linux.do/LinuxDo/rules")?.title)
        assertNull(savedApp("https://hub.linux.do/oauth/callback?code=x"))
        assertNull(savedApp("https://linux.do.evil/apps/tool"))
        assertNull(savedApp("https://linux.do/apps/tool/claim"))
        assertEquals("https://linux.do/apps/tool", savedApp("https://linux.do/apps/tool?token=x#secret")?.url)
        assertEquals(mapOf("email_level" to 0), communityOptions(Json.parseToJsonElement("""{"email_level":0,"email_messages_level":-1,"admin":true}""").jsonObject))
    }
}
