package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import kotlin.test.*

@OptIn(ExperimentalCoroutinesApi::class)
class DirectChatUnreadTest {
    private fun snapshot(unread: Int, muted: Boolean = false) = parseDirectChatSnapshot(Json.parseToJsonElement("""
        {"public_channels":[{"id":1}],"direct_message_channels":[{"id":7,
        "current_user_membership":{"muted":$muted},"meta":{"message_bus_last_ids":{"new_messages":5}}}],
        "tracking":{"channel_tracking":{"1":{"unread_count":9},"7":{"unread_count":$unread}}},
        "meta":{"message_bus_last_ids":{"user_tracking_state":3}}}
    """).jsonObject, 42)!!

    @Test fun peerTemplatesAndThreadCountsSurviveParsing() {
        val direct = parseDirectChatSnapshot(Json.parseToJsonElement("""
            {"direct_message_channels":[{"id":7,"chatable":{"users":[{"id":42,"username":"me"},
            {"id":5,"username":"lin","avatar_template":"/user_avatar/linux.do/lin/{size}/2.png"}]}}],
            "tracking":{"channel_tracking":{"7":{"unread_count":2,"watched_threads_unread_count":3}}}}
        """).jsonObject, 42)!!.channels.single()
        assertEquals("lin", direct.peer)
        assertEquals("/user_avatar/linux.do/lin/{size}/2.png", direct.avatar)
        assertEquals(5, direct.unread)
        assertEquals(3, direct.threadUnread)
        val msg = parseChatMessages(Json.parseToJsonElement("""
            {"messages":[{"id":2,"message":"test","user":{"avatar_template":"https://untrusted.invalid/test"},
            "in_reply_to":{"id":1,"excerpt":"hello","user":{"username":"lin"}}}]}
        """).jsonObject, 7).single()
        assertNull(msg.avatar)
        assertEquals(ChatQuote(1,"lin","hello"), msg.quote)
    }

    @Test fun ignoresPublicAndMutedChannelsAndRejectsIncompleteResponses() {
        assertFalse(snapshot(0).unread)
        assertFalse(snapshot(12, muted = true).unread)
        assertFalse(snapshot(12, muted = true).cursors.containsKey("/chat/7/new-messages"))
        assertTrue(snapshot(1).unread)
        assertNull(parseDirectChatSnapshot(JsonObject(emptyMap()), 42))
    }

    @Test fun incomingAndCrossDeviceReadEventsReconcileOneServerSnapshotPerBurst() = runTest {
        var payload = "[]"
        val bus = DiscourseMessageBusClient(
            pollTransport = { _, _ -> 200 to payload }, isForegroundProvider = { true },
            shouldPauseProvider = { false }, rateLimitRemainingMsProvider = { 0 },
            initialDelayMs = 300_000, scope = backgroundScope
        )
        var report: DirectChatSnapshot? = snapshot(0)
        var reads = 0
        val values = mutableListOf<Boolean>()
        val job = launch {
            directChatUnreadUpdates(fetch = { reads++; report }, bus = bus).collect { values.add(it) }
        }
        advanceTimeBy(1501)
        assertEquals(listOf(false), values)
        assertEquals(5L, bus.cursorFor("/chat/7/new-messages"))
        fun event(channel: String, seq: Int) =
            """{"channel":"$channel","message_id":$seq,"data":{}}"""
        report = snapshot(2)
        payload = "[" + listOf(6, 7).joinToString(",") { event("/chat/7/new-messages", it) } + "]"
        bus.pollOnceInternal()
        advanceTimeBy(8001)
        assertEquals(listOf(false, true), values)
        assertEquals(2, reads)
        report = null
        payload = "[" + event("/chat/user-tracking-state/42", 4) + "]"
        bus.pollOnceInternal()
        advanceTimeBy(8001)
        assertEquals(3, reads)
        assertEquals(true, values.last())
        report = snapshot(0)
        payload = "[" + event("/chat/bulk-user-tracking-state/42", 5) + "]"
        bus.pollOnceInternal()
        advanceTimeBy(60_001)
        assertEquals(listOf(false, true, false), values)
        job.cancelAndJoin()
        assertTrue(bus.activeChannels().isEmpty())
    }

    @Test fun initialSnapshotResumesSubscriptionsWithoutImmediateHttpBurst() = runTest {
        var payload = "[]"
        val bus = DiscourseMessageBusClient(
            pollTransport = { _, _ -> 200 to payload }, isForegroundProvider = { true },
            shouldPauseProvider = { false }, rateLimitRemainingMsProvider = { 0 },
            initialDelayMs = 300_000, scope = backgroundScope
        )
        val cached = snapshot(0)
        var reads = 0
        val values = mutableListOf<Boolean>()
        val job = launch {
            directChatUnreadUpdates(
                fetch = { reads++; snapshot(1) },
                bus = bus,
                initialSnapshot = cached
            ).collect { values.add(it) }
        }
        advanceTimeBy(10_000)
        assertEquals(0, reads, "Fresh cached snapshot must avoid firing GET /chat/api/me/channels on short resume")
        assertEquals(listOf(false), values)
        assertEquals(5L, bus.cursorFor("/chat/7/new-messages"))

        payload = """[{"channel":"/chat/7/new-messages","message_id":6,"data":{}}]"""
        bus.pollOnceInternal()
        advanceTimeBy(8_001)
        assertEquals(1, reads, "Incoming MessageBus event must still reconcile via HTTP")
        assertEquals(listOf(false, true), values)
        job.cancelAndJoin()
    }

    @Test fun chatAttachmentSupportsSubdomainsShortPathUploadSchemeAndImageHeuristics() {
        val subdomain = chatAttachment(10L, "pic.webp", "https://assets.ldstatic.com/original/4X/a/b/c.webp")
        assertNotNull(subdomain)
        assertTrue(subdomain.image)

        val shortUrl = chatAttachment(11L, "photo.png", "upload://hash123.png")
        assertNotNull(shortUrl)
        assertEquals("https://linux.do/uploads/short-url/hash123.png", shortUrl.url)
        assertTrue(shortUrl.image)

        val parsed = parseChatMessages(Json.parseToJsonElement("""
            {"messages":[{"id":5,"message":"","user":{"username":"bob"},"created_at":"2026-01-01T00:00:00Z","uploads":[
                {"id":21,"original_filename":"screen.png","short_path":"/uploads/short-url/abcNoExt","width":640,"height":480,"thumbnail":{"url":"https://img.ldstatic.com/optimized/1/thumb.webp"}},
                {"id":22,"original_filename":"bad.png","url":"https://evil.example/uploads/a.png"},
                {"id":23,"original_filename":"trav.txt","url":"https://linux.do/uploads/../secret.txt"}
            ]}]}
        """).jsonObject, 7).single()
        val only = parsed.attachments.single()
        assertEquals(21L, only.id)
        assertEquals("https://linux.do/uploads/short-url/abcNoExt", only.url)
        assertEquals("https://img.ldstatic.com/optimized/1/thumb.webp", only.previewUrl)
        assertTrue(only.image, "Extensionless short_path with image filename/dimensions must be recognized as image")
    }

    @Test fun mergeChatArrivalHandlesLateMessagesAndServerEchoReconciliation() {
        val file = ChatAttachment(71L, "demo.txt", "https://linux.do/uploads/default/original/1/demo.txt")
        val m1 = ChatMessage(1L, "bob", "first", "2026-01-01T00:00:00Z")
        val m3Local = ChatMessage(3L, "alice", "hello", "2026-01-01T00:00:02Z", attachments = listOf(file))
        val m2Late = ChatMessage(2L, "bob", "late", "2026-01-01T00:00:01Z", attachments = listOf(file))
        val m3ServerNoUpload = ChatMessage(3L, "alice", "hello", "2026-01-01T00:00:02Z", attachments = emptyList())

        val withLate = assertNotNull(mergeChatArrival(listOf(m1, m3Local), m2Late))
        assertEquals(listOf(1L, 2L, 3L), withLate.map { it.id })

        val dedupedLate = assertNotNull(mergeChatArrival(withLate, m2Late))
        assertEquals(listOf(1L, 2L, 3L), dedupedLate.map { it.id })

        val reconciled = assertNotNull(mergeChatArrival(dedupedLate, m3ServerNoUpload))
        assertEquals(listOf(1L, 2L, 3L), reconciled.map { it.id })
        assertTrue(reconciled.last().attachments.isEmpty(), "Server echo without upload must replace local optimistic preview")

        val tooOld = mergeChatArrival(listOf(m2Late, m3ServerNoUpload), m1)
        assertNull(tooOld, "Message older than loaded window must not be spliced before earliest loaded message")
    }
}
