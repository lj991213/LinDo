package do_.linux.lindo.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import do_.linux.lindo.core.network.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private val chatRoute = Regex("""https://linux\.do/chat(?:/c/[^/]+/(\d+))?/?""")
private val appLink = Regex("""https://linux\.do/apps/([a-zA-Z0-9_-]{1,100})/?(?:[?#].*)?""")

@Serializable
internal data class SavedApp(
    val url: String, val title: String, val favorite: Boolean = false,
    // Legacy records were also the recent list. New bookmarks do not count as visits.
    val opened: Boolean = true
)

internal fun savedApp(url: String): SavedApp? {
    appServices[url]?.let { return SavedApp(url, it.first) }
    if (url.startsWith("https://wiki.linux.do/")) {
        val guide = wikiEntries.find { url == "https://wiki.linux.do/" + it.second } ?: return null
        return SavedApp(url, guide.first)
    }
    val id = appLink.matchEntire(url)?.groupValues?.get(1) ?: return null
    return SavedApp("https://linux.do/apps/$id", id)
}

internal object AppLibrary {
    var read: ((String) -> String?)? = null
    var write: ((String, String) -> Unit)? = null
    fun load(owner: String) = runCatching {
        Json.decodeFromString<List<SavedApp>>(read?.invoke(owner) ?: "[]")
            .filter { savedApp(it.url)?.url == it.url }.distinctBy { it.url }
    }.getOrDefault(emptyList())

    fun save(owner: String, entries: List<SavedApp>): List<SavedApp> {
        var recent = 0
        val kept = entries.distinctBy { it.url }.filter { it.favorite || (it.opened && recent++ < 30) }
        write?.invoke(owner, Json.encodeToString(kept))
        return kept
    }

    // Editing a name or bookmark must not change the order of recent launches.
    fun update(owner: String, entries: List<SavedApp>, item: SavedApp, launch: Boolean): List<SavedApp> {
        val next = if (launch || entries.none { it.url == item.url }) {
            listOf(item) + entries.filterNot { it.url == item.url }
        } else entries.map { if (it.url == item.url) item else it }
        return save(owner, next)
    }

    fun record(owner: String, url: String, title: String? = null) {
        val parsed = savedApp(url) ?: return
        val app = title?.trim()?.takeIf { it.isNotBlank() }?.let { parsed.copy(title = it.take(64)) } ?: parsed
        val existing = load(owner)
        val previous = existing.firstOrNull { it.url == app.url }
        val item = previous?.copy(opened = true,
            title = if (previous.title == parsed.title) app.title else previous.title) ?: app
        if (item == existing.firstOrNull()) return
        update(owner, existing, item, launch = true)
    }
}

internal enum class CommunityPage(val title: String, val web: String) {
    CHAT("社区聊天", "https://linux.do/chat"),
    APPS("应用广场", "https://linux.do/apps"),
    WIKI("社区 Wiki", "https://wiki.linux.do/")
}

internal data class EditProfileRequest(val snapshot: UserAccountPreferencesSnapshot? = null)

internal data class ChatArrival(val channel: Int, val previous: Long?, val seq: Long, val message: ChatMessage)

internal class CommunityPanelState(val owner: String) {
    var page by mutableStateOf<CommunityPage?>(null)
    var channel by mutableStateOf<Int?>(null)
    var channels by mutableStateOf<List<ChatChannel>?>(null)
    var listFailed by mutableStateOf(false)
    var lookingUp by mutableStateOf(false)
    var retryList by mutableStateOf<(suspend () -> Unit)?>(null)
    var search by mutableStateOf("")
    var filter by mutableStateOf("全部")
    private var lastSnapshot: DirectChatSnapshot? = null
    private var lastSnapshotAtMs: Long = 0L
    fun cachedFreshSnapshot(
        maxAgeMs: Long = CHAT_RESUME_AGE_MS,
        nowMs: Long = System.currentTimeMillis()
    ): DirectChatSnapshot? {
        val snap = lastSnapshot ?: return null
        if (listFailed) return null
        val age = nowMs - lastSnapshotAtMs
        return if (age in 0 until maxAgeMs) snap else null
    }
    val snapshotAgeMs: Long get() = System.currentTimeMillis() - lastSnapshotAtMs

    fun refreshStaleChannels() {
        if (!lookingUp && !listFailed && lastSnapshot != null && snapshotAgeMs >= CHAT_RESUME_AGE_MS) {
            wakeUnreadPoll?.invoke()
        }
    }

    suspend fun readChannels(userId: Int, interactive: Boolean = false): DirectChatSnapshot? {
        if (lookingUp) return null
        if (!interactive && LinuxDoRepository.isDirectChatSnapshotLocallyDeferred()) {
            return null
        }
        lookingUp = true
        try {
            val result = LinuxDoRepository.fetchDirectChatSnapshot(userId, owner, interactive = interactive)
            if (result != null) {
                listFailed = false
                channels = result.channels
                lastSnapshot = result
                lastSnapshotAtMs = System.currentTimeMillis()
            } else if (interactive || !LinuxDoRepository.isDirectChatSnapshotLocallyDeferred()) {
                listFailed = true
            }
            return result
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            listFailed = true
            return null
        } finally {
            lookingUp = false
        }
    }
    val drafts = mutableStateMapOf<Int, String>()
    val attachments = mutableStateMapOf<Int, ChatAttachment>()
    var chatRich by mutableStateOf(false)
    var chatBar by mutableStateOf(false)
    var chatTemplates: List<do_.linux.lindo.core.compose.ForumTemplate>? = null
    val updates = mutableStateMapOf<Int, Long>()
    val replies = mutableStateMapOf<Int, ChatQuote>()
    val readThrough = mutableStateMapOf<Int, Long>()
    private val confirmedRows = mutableStateMapOf<Int, ChatChannel>()
    val pendingReads = mutableStateMapOf<Int, Long>()
    val attempted = mutableMapOf<Int, Long>()
    var readScope: kotlinx.coroutines.CoroutineScope? = null

    fun confirmRead(row: ChatChannel?, id: Int, through: Long) {
        if ((readThrough[id] ?: 0) > through) return
        readThrough[id] = through
        if (row != null) confirmedRows[id] = row
    }

    fun remaining(row: ChatChannel): Int {
        if (row.muted || row.unread == 0) return 0
        val through = maxOf(readThrough[row.id] ?: 0L, row.memberRead ?: 0L)
        // Older servers occasionally omit last_message. Only suppress that exact snapshot.
        val covered = row.lastId?.let { it <= through } ?: (confirmedRows[row.id] == row)
        return if (covered) row.threadUnread else row.unread
    }
    val directUnreadCount: Int get() = channels.orEmpty().sumOf {
        if (it.direct) remaining(it).toLong() else 0L
    }.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    val hasUnreadDirect: Boolean get() = directUnreadCount > 0
    val arrivals = kotlinx.coroutines.flow.MutableSharedFlow<ChatArrival>(extraBufferCapacity = 32)
    var paused by mutableStateOf(false)
    var busDelivered by mutableStateOf(false)
    var nudgeCount by mutableIntStateOf(0)
    private var wakeUnreadPoll: (() -> Unit)? = null

    fun bindWake(fn: (() -> Unit)?) {
        wakeUnreadPoll = fn
    }

    fun nudgePoll() {
        nudgeCount++
        wakeUnreadPoll?.invoke()
    }

    fun noteRoomLatest(channelId: Int, message: ChatMessage) {
        val list = channels ?: return
        val idx = list.indexOfFirst { it.id == channelId }
        if (idx < 0) return
        val cur = list[idx]
        if ((cur.lastId ?: 0L) >= message.id) return
        val wasCovered = remaining(cur) <= cur.threadUnread
        val previewText = (message.text.trim().ifEmpty { message.attachments.firstOrNull()?.name.orEmpty() })
            .ifEmpty { cur.preview }
            .take(160)
            .replace('\n', ' ')
            .trim()
        val updated = cur.copy(
            lastId = message.id,
            unread = if (wasCovered) cur.threadUnread else cur.unread,
            preview = previewText,
            date = message.date.ifBlank { cur.date }
        )
        channels = list.toMutableList().also { it[idx] = updated }
    }

    fun receive(id: Int, seq: Long, message: ChatMessage?) {
        busDelivered = true
        val previous = updates[id]
        if (previous != null && previous >= seq) return
        updates[id] = seq
        if (id == channel && message != null && (previous == null || previous + 1 == seq)) {
            arrivals.tryEmit(ChatArrival(id, previous, seq, message))
        }
    }
    var writing by mutableStateOf(false)
    fun back() {
        if (writing) return
        if (channel != null) channel = null else page = null
    }

    fun openDirectChannel(row: ChatChannel) {
        val existing = channels.orEmpty()
        channels = listOf(row) + existing.filterNot { it.id == row.id }
        channel = row.id
        page = CommunityPage.CHAT
    }

    fun open(url: String): Boolean {
        val chat = chatRoute.matchEntire(url)
        val target = when {
            owner.isNotBlank() && chat != null -> CommunityPage.CHAT
            url == CommunityPage.APPS.web || url == CommunityPage.APPS.web + "/" -> CommunityPage.APPS
            url == CommunityPage.WIKI.web -> CommunityPage.WIKI
            else -> return false
        }
        channel = chat?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it > 0 }
        page = target
        return true
    }
}

@Composable
internal fun CommunityPanel(state: CommunityPanelState, web: (String) -> Unit) {
    val page = state.page ?: return
    if (page == CommunityPage.CHAT) {
        key(state.owner) { ChatPanel(state, web) }
        return
    }
    if (page == CommunityPage.APPS) {
        key(state.owner) { MiniAppsPanel(state.owner, state::back, web) }
        return
    }
    LinDoFullScreenPage(onBack = state::back) {
        LinDoPageTopBar(title = page.title, onBack = state::back) {
            TextButton(onClick = { web(page.web) }) { Text("网页版") }
        }
        key(state.owner, page) { WikiDirectory(state, page, web) }
    }
}

internal val wikiEntries = listOf(
    "社区文化" to "LinuxDo/culture", "社区守则" to "LinuxDo/rules",
    "信任等级" to "LinuxDo/trustlevel", "管理者组" to "LinuxDo/administrator",
    "社区邮箱" to "Community/LinuxDoWebMail", "社区抽奖指南" to "Community/LinuxDoLottery",
    "社区元宇宙" to "Community/LinuxDoMetaverse", "VPS" to "Encyclopedia/Cant/VPS"
)

@Composable
private fun WikiDirectory(state: CommunityPanelState, page: CommunityPage, web: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    OutlinedTextField(query, { query = it }, singleLine = true, placeholder = { Text("搜索常用指南") },
        modifier = Modifier.padding(16.dp).fillMaxWidth())
    val filter = query.trim()
    var library by remember { mutableStateOf(AppLibrary.load(state.owner)) }
    val guides = wikiEntries.filter { (it.first + it.second).contains(filter, true) }
    LazyColumn {
        if (guides.isEmpty()) item { AccountDetailRow("未找到指南") }
        items(guides) { (title, slug) ->
            val url = page.web + slug
            val saved = library.find { it.url == url } ?: SavedApp(url, title, opened = false)
            fun update(guide: SavedApp, launch: Boolean = false) {
                library = AppLibrary.update(state.owner, library, guide, launch)
            }
            Row(Modifier.fillMaxWidth().padding(end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    AccountDetailRow(title, web = true) { update(saved.copy(opened = true), launch = true); web(url) }
                }
                TextButton(onClick = { update(saved.copy(favorite = !saved.favorite)) }) {
                    Text(if (saved.favorite) "取消收藏" else "收藏")
                }
            }
        }
    }
}
