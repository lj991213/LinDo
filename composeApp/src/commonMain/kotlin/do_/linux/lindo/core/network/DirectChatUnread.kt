package do_.linux.lindo.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.*

internal data class ChatChannel(
    val id: Int, val title: String, val direct: Boolean, val unread: Int,
    val preview: String = "", val date: String = "", val muted: Boolean = false,
    val lastId: Long? = null, val peer: String? = null, val avatar: String? = null,
    val threadUnread: Int = 0, val cursor: Long? = null, val memberRead: Long? = null
)
internal data class ChatQuote(val id: Long, val author: String, val text: String)
private val chatImageExtensions = setOf("png", "jpg", "jpeg", "webp", "gif", "avif")

internal data class ChatAttachment(
    val id: Long,
    val name: String,
    val url: String,
    val thumbnailUrl: String? = null,
    val isImageHint: Boolean = false
) {
    val image: Boolean
        get() = isImageHint ||
            url.substringBefore('?').substringAfterLast('.', "").lowercase() in chatImageExtensions ||
            name.substringAfterLast('.', "").lowercase() in chatImageExtensions
    val previewUrl: String get() = thumbnailUrl ?: url
}

// Only load files from the forum upload namespace. Message text is never an image source.
private val chatUploadUrl = Regex("""https://(?:linux\.do|(?:[a-z0-9-]+\.)*ldstatic\.com)/(?:uploads|original|optimized|secure-uploads)/[^\s\\#]+""")

private fun normalizeChatUploadUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return null
    val url = when {
        trimmed.startsWith("upload://", ignoreCase = true) -> {
            val token = trimmed.substring("upload://".length).trimStart('/')
            if (token.isEmpty()) return null
            "https://linux.do/uploads/short-url/$token"
        }
        trimmed.startsWith("//") -> "https:$trimmed"
        trimmed.startsWith("/") -> "https://linux.do$trimmed"
        else -> trimmed
    }
    if (!chatUploadUrl.matches(url)) return null
    val path = runCatching { java.net.URI(url).path }.getOrNull() ?: return null
    if ('\\' in path || path.split('/').any { it == ".." || it == "." }) return null
    return url
}

internal fun chatAttachment(
    id: Long?,
    filename: String,
    rawUrl: String,
    thumbnailUrl: String? = null,
    extension: String? = null,
    width: Int = 0,
    height: Int = 0,
    isImageHint: Boolean = false
): ChatAttachment? {
    if (id == null || id <= 0) return null
    val url = normalizeChatUploadUrl(rawUrl) ?: return null
    val thumb = thumbnailUrl?.let(::normalizeChatUploadUrl)
    val extImage = extension?.trim()?.trimStart('.')?.lowercase() in chatImageExtensions
    val imageHint = isImageHint || extImage || (width > 0 && height > 0)
    return ChatAttachment(id, filename.take(160).ifBlank { "附件" }, url, thumb, imageHint)
}

private fun JsonObject.attachments() = (this["uploads"] as? JsonArray)?.mapNotNull { element ->
    val file = element as? JsonObject ?: return@mapNotNull null
    val rawUrl = file.string("url").ifBlank { file.string("short_path") }.ifBlank { file.string("short_url") }
    val thumb = (file["thumbnail"] as? JsonObject)?.string("url")
    val ext = file.string("extension")
    val width = (file["width"] as? JsonPrimitive)?.intOrNull ?: 0
    val height = (file["height"] as? JsonPrimitive)?.intOrNull ?: 0
    chatAttachment(
        id = file.string("id").toLongOrNull(),
        filename = file.string("original_filename"),
        rawUrl = rawUrl,
        thumbnailUrl = thumb,
        extension = ext,
        width = width,
        height = height
    )
}.orEmpty().distinctBy { it.id }

internal fun mergeChatArrival(existing: List<ChatMessage>, incoming: ChatMessage): List<ChatMessage>? {
    val index = existing.indexOfFirst { it.id == incoming.id }
    if (index >= 0) {
        return existing.toMutableList().apply { this[index] = incoming }
    }
    val oldest = existing.firstOrNull()?.id
    if (oldest != null && incoming.id < oldest) return null
    return (existing + incoming).sortedBy { it.id }
}

internal data class ChatMessage(
    val id: Long, val author: String, val text: String, val date: String,
    val avatar: String? = null, val quote: ChatQuote? = null,
    val attachments: List<ChatAttachment> = emptyList()
) {
    fun asQuote() = ChatQuote(id, author, text.take(180).ifBlank { attachments.firstOrNull()?.name ?: "附件" })
}

// Don't turn an untrusted message field into an arbitrary image request.
private val chatAvatarPath = Regex("""(?:(?:https:)?//(?:linux\.do|(?:[a-z0-9-]+\.)*ldstatic\.com))?/(?:user_avatar/linux\.do|letter_avatar|letter_avatar_proxy)/[^\\\s]+|https://avatars\.discourse-cdn\.com/[^\\\s]+""")
private fun JsonObject.avatar() = string("avatar_template").trim().takeIf(chatAvatarPath::matches)
internal data class DirectChatSnapshot(val unread: Boolean, val cursors: Map<String, Long>, val channels: List<ChatChannel>)

private fun JsonObject.string(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull.orEmpty()

private fun parseChatMessage(row: JsonObject, channel: Int): ChatMessage? {
    val id = row.string("id").toLongOrNull()?.takeIf { it > 0 } ?: return null
    if (row.string("deleted_at").isNotEmpty() ||
        (row.containsKey("chat_channel_id") && row.string("chat_channel_id").toIntOrNull() != channel)) return null
    val user = row["user"] as? JsonObject
    val quote = (row["in_reply_to"] as? JsonObject)?.let { original ->
        val target = original.string("id").toLongOrNull()?.takeIf { it in 1 until id } ?: return@let null
        if (original.string("deleted_at").isNotBlank() ||
            ("chat_channel_id" in original && original.string("chat_channel_id").toIntOrNull() != channel)) return@let null
        ChatQuote(target, (original["user"] as? JsonObject)?.string("username").orEmpty().ifBlank { "原消息" },
            original.string("excerpt").take(180).ifBlank { "查看原消息" })
    }
    val files = row.attachments()
    return ChatMessage(id, user?.string("username").orEmpty().ifBlank { "系统" },
        row.string("message").ifBlank { if (files.isEmpty()) "请在网页版查看附件或卡片" else "" },
        row.string("created_at"), user?.avatar(), quote, files)
}

internal fun parseChatMessages(root: JsonObject, channel: Int): List<ChatMessage> {
    val messages = root["messages"] as? JsonArray ?: throw ApiReadException(ApiFailureKind.InvalidPayload)
    return messages.mapNotNull { (it as? JsonObject)?.let { row -> parseChatMessage(row, channel) } }
        .distinctBy { it.id }.sortedBy { it.id }
}

internal val communityOptionLabels = mapOf(
    "email_level" to listOf("通知邮件", "始终", "仅离线时", "从不"),
    "email_messages_level" to listOf("私信邮件", "始终", "仅离线时", "从不"),
    "like_notification_frequency" to listOf("点赞通知", "每次", "首次和每日", "仅首次", "从不")
)

internal fun communityOptions(source: JsonObject?): Map<String, Int> = buildMap {
    communityOptionLabels.forEach { (key, labels) ->
        val n = (source?.get(key) as? JsonPrimitive)?.intOrNull
        if (n != null && n in 0 until labels.lastIndex) put(key, n)
    }
}

internal fun parseDirectChatSnapshot(root: JsonObject, userId: Int): DirectChatSnapshot? {
    val channels = root["direct_message_channels"] as? JsonArray ?: return null
    val tracking = (root["tracking"] as? JsonObject)?.get("channel_tracking") as? JsonObject ?: return null
    fun ids(obj: JsonObject?) = (obj?.get("meta") as? JsonObject)?.get("message_bus_last_ids") as? JsonObject
    fun cursor(obj: JsonObject?, name: String) =
        (obj?.get(name) as? JsonPrimitive)?.longOrNull?.takeIf { it >= 0 } ?: -1L
    val global = ids(root)
    val cursors = mutableMapOf(
        "/chat/new-channel" to cursor(global, "new_channel"),
        "/chat/user-tracking-state/$userId" to cursor(global, "user_tracking_state"),
        "/chat/bulk-user-tracking-state/$userId" to cursor(global, "bulk_user_tracking_state"),
        "/chat/user-channel-mute/$userId" to cursor(global, "user_channel_mute")
    )
    var unread = false
    for (item in channels) {
        val channel = item as? JsonObject ?: return null
        val id = (channel["id"] as? JsonPrimitive)?.intOrNull?.takeIf { it > 0 } ?: return null
        val membership = channel["current_user_membership"] as? JsonObject
        if ((membership?.get("muted") as? JsonPrimitive)?.booleanOrNull == true) continue
        val state = tracking[id.toString()] as? JsonObject ?: return null
        val count = (state["unread_count"] as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 } ?: return null
        val watched = (state["watched_threads_unread_count"] as? JsonPrimitive)?.intOrNull ?: 0
        if (count > 0 || watched > 0) unread = true
        cursors["/chat/$id/new-messages"] = cursor(ids(channel), "new_messages")
    }
    val rows = buildList {
        fun appendChannel(item: JsonElement, direct: Boolean) {
            val channel = item as? JsonObject ?: return
            val id = channel.string("id").toIntOrNull()?.takeIf { it > 0 } ?: return
            val membership = channel["current_user_membership"] as? JsonObject
            val muted = membership?.string("muted") == "true"
            val state = tracking[id.toString()] as? JsonObject
            val threads = state?.string("watched_threads_unread_count")?.toIntOrNull()?.coerceAtLeast(0) ?: 0
            val count = (state?.string("unread_count")?.toIntOrNull() ?: 0) + threads
            val people = ((channel["chatable"] as? JsonObject)?.get("users") as? JsonArray)
                .orEmpty().filterIsInstance<JsonObject>().filter { it.string("id").toIntOrNull() != userId }
            val peer = people.singleOrNull()?.takeIf { direct }
            val title = channel.string("title").trim().ifBlank {
                people.mapNotNull { it.string("username").takeIf(String::isNotBlank) }
                    .joinToString("、").ifBlank { "会话 $id" }
            }
            val last = (channel["last_message"] as? JsonObject)?.takeIf {
                it.string("deleted_at").isBlank() &&
                    ("chat_channel_id" !in it || it.string("chat_channel_id").toIntOrNull() == id)
            }
            val preview = last?.run { string("excerpt").ifBlank { string("message") } }.orEmpty()
                .take(160).replace('\n', ' ').trim()
            add(ChatChannel(id, title, direct, if (muted) 0 else count.coerceAtLeast(0),
                preview, last?.string("created_at").orEmpty(), muted, last?.string("id")?.toLongOrNull(),
                peer?.string("username")?.takeIf(String::isNotBlank), peer?.avatar(), if (muted) 0 else threads,
                cursor(ids(channel), "new_messages").takeIf { it >= 0 },
                membership?.string("last_read_message_id")?.toLongOrNull()))
        }
        channels.forEach { appendChannel(it, true) }
        (root["public_channels"] as? JsonArray)?.forEach { appendChannel(it, false) }
    }
    return DirectChatSnapshot(unread, cursors, rows.distinctBy { it.id })
}

// Only a complete channel event can be rendered without fetching history.
// Thread events and partial payloads remain "new messages" hints.
internal fun chatEventMessage(channel: Int, data: JsonElement?): ChatMessage? {
    val event = data as? JsonObject ?: return null
    if (event.string("type") != "channel" || event.string("channel_id").toIntOrNull() != channel) return null
    val message = event["message"] as? JsonObject ?: return null
    if ((((message["message"] as? JsonPrimitive)?.isString != true || message.string("message").isBlank()) && message.attachments().isEmpty()) ||
        message.string("created_at").isBlank() || (message["user"] as? JsonObject)?.string("username").isNullOrBlank()) return null
    return parseChatMessage(message, channel)
}

internal const val CHAT_SNAPSHOT_INTERVAL_MS = 60_000L
internal const val CHAT_RESUME_AGE_MS = 30_000L

internal fun directChatUnreadUpdates(
    fetch: suspend () -> DirectChatSnapshot?,
    bus: DiscourseMessageBusClient = discourseMessageBus,
    onMessage: (Int, Long, ChatMessage?) -> Unit = { _, _, _ -> },
    initialSnapshot: DirectChatSnapshot? = null,
    initialAgeMs: Long = 0L,
    locallyDeferred: () -> Boolean = { false },
    bindWake: ((() -> Unit)?) -> Unit = {}
) = flow {
    val changes = Channel<Unit>(Channel.CONFLATED)
    val subscriptions = mutableMapOf<String, () -> Unit>()
    bindWake { changes.trySend(Unit) }
    fun applySnapshot(snapshot: DirectChatSnapshot) {
        (subscriptions.keys - snapshot.cursors.keys).forEach { subscriptions.remove(it)?.invoke() }
        snapshot.cursors.forEach { (channel, cursor) ->
            subscriptions.getOrPut(channel) {
                val incoming = channel.endsWith("/new-messages")
                val id = if (incoming) channel.removePrefix("/chat/").substringBefore("/").toIntOrNull() else null
                bus.subscribe(channel, cursor) { data, seq ->
                    if (id != null) onMessage(id, seq, chatEventMessage(id, data))
                    // Counts and previews still change when another conversation is already unread.
                    changes.trySend(Unit)
                }
            }
        }
    }
    suspend fun awaitNext(ageMs: Long = 0L) {
        // The event coalescing window is part of the interval. Resuming the app
        // must not restart the entire clock on an already-aged snapshot.
        val age = ageMs.coerceIn(0, CHAT_SNAPSHOT_INTERVAL_MS)
        delay((8_000L - age).coerceAtLeast(0L))
        withTimeoutOrNull(CHAT_SNAPSHOT_INTERVAL_MS - maxOf(8_000L, age)) { changes.receive() }
    }
    try {
        if (initialSnapshot != null) {
            applySnapshot(initialSnapshot)
            emit(initialSnapshot.unread)
            awaitNext(initialAgeMs)
        } else {
            delay(1500)
        }
        var failures = 0
        while (true) {
            // A local post-verification hold is not a failed request. Recheck the
            // gate without sending HTTP or showing an error during the quiet window.
            if (locallyDeferred()) {
                delay(5_000L)
                continue
            }
            changes.tryReceive()
            val snapshot = try {
                fetch()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            if (snapshot != null) {
                failures = 0
                applySnapshot(snapshot)
                emit(snapshot.unread)
                awaitNext()
            } else {
                failures = (failures + 1).coerceAtMost(3)
                delay((60_000L shl (failures - 1)).coerceAtMost(180_000L))
            }
        }
    } finally {
        bindWake(null)
        subscriptions.values.forEach { it() }
        changes.close()
    }
}
