package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.UserActivityItem
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.ui.components.LinDoIcons
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.TemporalAdjusters
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

internal data class ParsedBookmarkName(
    val tags: List<String>,
    val note: String
)

private const val MAX_BOOKMARK_NAME_LENGTH = 100
private const val MAX_BOOKMARK_TAGS = 8
private const val MAX_SINGLE_TAG_LENGTH = 24
private const val MAX_TAG_HISTORY_PER_OWNER = 40
private val LEADING_BOOKMARK_TAG_REGEX = Regex("""^#([^\s#,，]{1,24})(?:\s+|$)""")
private val TAG_SPLIT_REGEX = Regex("""[\s,，]+""")

internal fun normalizeBookmarkTag(raw: String): String {
    return raw
        .trim()
        .trimStart('#', '＃')
        .replace(Regex("""[\s#,，]+"""), "")
        .take(MAX_SINGLE_TAG_LENGTH)
}

internal fun parseBookmarkName(raw: String?): ParsedBookmarkName {
    var rest = raw?.trim().orEmpty()
    if (rest.isEmpty()) return ParsedBookmarkName(emptyList(), "")
    val tags = ArrayList<String>()
    val seenLower = HashSet<String>()
    while (rest.startsWith("#") && tags.size < MAX_BOOKMARK_TAGS) {
        val match = LEADING_BOOKMARK_TAG_REGEX.find(rest) ?: break
        val tag = normalizeBookmarkTag(match.groupValues[1])
        if (tag.isNotEmpty() && seenLower.add(tag.lowercase())) {
            tags.add(tag)
        }
        rest = rest.substring(match.value.length).trimStart()
    }
    if (rest.startsWith("· #")) {
        rest = rest.removePrefix("· ")
    }
    return ParsedBookmarkName(tags, rest.trim())
}

internal fun serializeBookmarkName(tags: List<String>, note: String): String {
    val uniqueTags = ArrayList<String>()
    val seenLower = HashSet<String>()
    for (raw in tags) {
        val tag = normalizeBookmarkTag(raw)
        if (tag.isNotEmpty() && seenLower.add(tag.lowercase())) {
            uniqueTags.add(tag)
            if (uniqueTags.size >= MAX_BOOKMARK_TAGS) break
        }
    }
    var cleanNote = note.trim().replace(Regex("""\s+"""), " ")
    if (cleanNote.startsWith("#")) {
        cleanNote = "· $cleanNote"
    }
    val prefix = uniqueTags.joinToString(" ") { "#$it" }
    val combined = when {
        prefix.isNotEmpty() && cleanNote.isNotEmpty() -> "$prefix $cleanNote"
        prefix.isNotEmpty() -> prefix
        else -> cleanNote
    }
    return if (combined.length <= MAX_BOOKMARK_NAME_LENGTH) {
        combined
    } else {
        combined.take(MAX_BOOKMARK_NAME_LENGTH).trimEnd()
    }
}

internal object BookmarkTagHistoryStore {
    private val json = Json { ignoreUnknownKeys = true }
    private val lock = Any()
    private val cacheByOwner = HashMap<String, List<String>>()

    @Volatile
    var read: ((String) -> String?)? = null

    @Volatile
    var write: ((String, String) -> Unit)? = null

    private fun ownerKey(owner: String?): String =
        owner?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: "default"

    fun load(owner: String?): List<String> {
        val key = ownerKey(owner)
        synchronized(lock) {
            cacheByOwner[key]?.let { return it }
        }
        val persisted = runCatching {
            val raw = read?.invoke(key) ?: return@runCatching emptyList()
            json.decodeFromString<List<String>>(raw)
        }.getOrDefault(emptyList())
        val cleaned = mergeDistinct(persisted)
        synchronized(lock) {
            cacheByOwner[key] = cleaned
        }
        return cleaned
    }

    private fun mergeDistinct(items: Iterable<String>): List<String> {
        val out = ArrayList<String>()
        val seen = HashSet<String>()
        for (raw in items) {
            val tag = normalizeBookmarkTag(raw)
            if (tag.isNotEmpty() && seen.add(tag.lowercase())) {
                out.add(tag)
                if (out.size >= MAX_TAG_HISTORY_PER_OWNER) break
            }
        }
        return out
    }

    private fun saveList(owner: String?, next: List<String>): List<String> {
        val key = ownerKey(owner)
        val cleaned = mergeDistinct(next)
        synchronized(lock) {
            cacheByOwner[key] = cleaned
        }
        runCatching {
            write?.invoke(key, json.encodeToString(cleaned))
        }
        return cleaned
    }

    fun recordTags(owner: String?, tags: List<String>): List<String> {
        if (tags.isEmpty()) return load(owner)
        val existing = load(owner)
        return saveList(owner, tags + existing)
    }

    fun ingestBookmarkNames(owner: String?, names: Iterable<String?>): List<String> {
        val extracted = ArrayList<String>()
        for (name in names) {
            if (name.isNullOrBlank()) continue
            extracted.addAll(parseBookmarkName(name).tags)
        }
        if (extracted.isEmpty()) return load(owner)
        val existing = load(owner)
        return saveList(owner, existing + extracted)
    }

    fun suggestTags(
        owner: String?,
        extractedNames: Iterable<String?> = emptyList(),
        selectedTags: List<String> = emptyList(),
        query: String = "",
        limit: Int = 10
    ): List<String> {
        val selectedLower = selectedTags.mapNotNull {
            normalizeBookmarkTag(it).lowercase().takeIf(String::isNotEmpty)
        }.toHashSet()
        val q = normalizeBookmarkTag(query).lowercase()
        val maxOut = limit.coerceAtLeast(1)
        val out = ArrayList<String>()
        val seen = HashSet<String>()

        fun offer(raw: String) {
            if (out.size >= maxOut) return
            val tag = normalizeBookmarkTag(raw)
            if (tag.isEmpty()) return
            val lower = tag.lowercase()
            if (lower in selectedLower || !seen.add(lower)) return
            if (q.isNotEmpty() && !lower.contains(q)) return
            out.add(tag)
        }

        for (tag in load(owner)) offer(tag)
        for (rawName in extractedNames) {
            if (rawName.isNullOrBlank()) continue
            for (tag in parseBookmarkName(rawName).tags) offer(tag)
        }
        return out
    }

    fun clearMemoryForTest() {
        synchronized(lock) {
            cacheByOwner.clear()
        }
    }
}

internal data class BookmarkEditorTarget(
    val bookmarkableId: Int,
    val bookmarkableType: String = "Post",
    val postNumber: Int = 1,
    val topicId: Int? = null,
    val isTopicLevel: Boolean = false,
    val isCurrentlyBookmarked: Boolean = false,
    val existingBookmarkId: Int? = null,
    val initialName: String? = null,
    val initialReminderAt: String? = null
) {
    companion object {
        fun fromPost(post: PostItemModel, topicId: Int? = null): BookmarkEditorTarget =
            BookmarkEditorTarget(
                bookmarkableId = post.id,
                bookmarkableType = "Post",
                postNumber = post.postNumber,
                topicId = topicId,
                isTopicLevel = post.postNumber == 1,
                isCurrentlyBookmarked = post.bookmarkedByMe || (post.bookmarkId ?: 0) > 0,
                existingBookmarkId = post.bookmarkId,
                initialName = post.bookmarkName,
                initialReminderAt = post.bookmarkReminderAt
            )

        fun fromTopicHeader(
            topicId: Int,
            detail: TopicDetailModel?,
            isBookmarked: Boolean,
            existingBookmarkId: Int?,
            fallbackName: String? = null,
            fallbackReminderAt: String? = null
        ): BookmarkEditorTarget {
            val opPost = detail?.posts?.firstOrNull { it.postNumber == 1 }
            val resolvedPostId = opPost?.id ?: detail?.streamIds?.firstOrNull() ?: 0
            val usePost = resolvedPostId > 0
            return BookmarkEditorTarget(
                bookmarkableId = if (usePost) resolvedPostId else topicId,
                bookmarkableType = if (usePost) "Post" else "Topic",
                postNumber = 1,
                topicId = topicId,
                isTopicLevel = true,
                isCurrentlyBookmarked = isBookmarked || (existingBookmarkId ?: 0) > 0 || opPost?.bookmarkedByMe == true,
                existingBookmarkId = existingBookmarkId ?: opPost?.bookmarkId ?: detail?.bookmarkId,
                initialName = opPost?.bookmarkName ?: detail?.bookmarkName ?: fallbackName,
                initialReminderAt = opPost?.bookmarkReminderAt ?: detail?.bookmarkReminderAt ?: fallbackReminderAt
            )
        }

        fun fromActivityItem(item: UserActivityItem): BookmarkEditorTarget {
            val resolvedType = if (item.bookmarkableType.equals("Topic", ignoreCase = true)) "Topic" else "Post"
            val resolvedTargetId = item.bookmarkableId?.takeIf { it > 0 } ?: item.topicId
            return BookmarkEditorTarget(
                bookmarkableId = resolvedTargetId,
                bookmarkableType = resolvedType,
                postNumber = item.postNumber ?: 1,
                topicId = item.topicId.takeIf { it > 0 },
                isTopicLevel = resolvedType == "Topic" || (item.postNumber ?: 1) <= 1,
                isCurrentlyBookmarked = true,
                existingBookmarkId = item.id.takeIf { it > 0 },
                initialName = item.bookmarkName,
                initialReminderAt = item.bookmarkReminderAt
            )
        }
    }
}

private enum class BookmarkReminderPreset(val label: String) {
    NONE("不提醒"),
    TWO_HOURS("2 小时后"),
    TOMORROW_MORNING("明天 09:00"),
    THREE_DAYS("3 天后"),
    NEXT_MONDAY("下周一 09:00"),
    CUSTOM("自定义时间")
}

private val REMINDER_DISPLAY_FMT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm")

private fun parseIsoToZoned(iso: String?, zone: ZoneId = ZoneId.systemDefault()): ZonedDateTime? {
    val clean = iso?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return runCatching { Instant.parse(clean).atZone(zone) }
        .recoverCatching { ZonedDateTime.parse(clean).withZoneSameInstant(zone) }
        .getOrNull()
}

private fun computePresetReminder(
    preset: BookmarkReminderPreset,
    now: ZonedDateTime = ZonedDateTime.now()
): ZonedDateTime? = when (preset) {
    BookmarkReminderPreset.NONE -> null
    BookmarkReminderPreset.TWO_HOURS -> now.plusHours(2).withSecond(0).withNano(0)
    BookmarkReminderPreset.TOMORROW_MORNING ->
        now.plusDays(1).withHour(9).withMinute(0).withSecond(0).withNano(0)
    BookmarkReminderPreset.THREE_DAYS ->
        now.plusDays(3).withHour(9).withMinute(0).withSecond(0).withNano(0)
    BookmarkReminderPreset.NEXT_MONDAY ->
        now.with(TemporalAdjusters.next(DayOfWeek.MONDAY))
            .withHour(9).withMinute(0).withSecond(0).withNano(0)
    BookmarkReminderPreset.CUSTOM ->
        now.plusHours(4).withMinute(0).withSecond(0).withNano(0)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BookmarkEditorDialog(
    target: BookmarkEditorTarget,
    accountUsername: String?,
    knownBookmarkNames: List<String?> = emptyList(),
    onDismiss: () -> Unit,
    onSaved: (bookmarkId: Int?, name: String?, reminderAt: String?) -> Unit
) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val parsedInitial = remember(target) { parseBookmarkName(target.initialName) }
    var tags by remember(target) { mutableStateOf(parsedInitial.tags) }
    var tagDraft by remember(target) { mutableStateOf("") }
    var note by remember(target) { mutableStateOf(parsedInitial.note) }
    val initialZoned = remember(target) { parseIsoToZoned(target.initialReminderAt) }
    var selectedPreset by remember(target) {
        mutableStateOf(
            if (initialZoned != null) BookmarkReminderPreset.CUSTOM else BookmarkReminderPreset.NONE
        )
    }
    var reminderTarget by remember(target) { mutableStateOf<ZonedDateTime?>(initialZoned) }
    var showCustomPicker by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    val suggestions = remember(accountUsername, knownBookmarkNames, tags, tagDraft) {
        BookmarkTagHistoryStore.suggestTags(
            owner = accountUsername,
            extractedNames = knownBookmarkNames,
            selectedTags = tags,
            query = tagDraft,
            limit = 10
        )
    }

    fun commitTagTokens(raw: String) {
        val parts = raw.split(TAG_SPLIT_REGEX).map(::normalizeBookmarkTag).filter { it.isNotEmpty() }
        if (parts.isEmpty()) {
            tagDraft = ""
            return
        }
        val next = ArrayList(tags)
        val seen = next.map { it.lowercase() }.toHashSet()
        for (part in parts) {
            if (next.size >= MAX_BOOKMARK_TAGS) break
            if (seen.add(part.lowercase())) next.add(part)
        }
        tags = next
        tagDraft = ""
    }

    val canRemove = (target.existingBookmarkId ?: 0) > 0 ||
        (target.isCurrentlyBookmarked && (target.topicId ?: 0) > 0)
    val dialogTitle = when {
        canRemove && (target.isTopicLevel || target.postNumber <= 1) -> "编辑书签"
        canRemove -> "编辑 #${target.postNumber} 楼书签"
        target.isTopicLevel || target.postNumber <= 1 -> "添加书签"
        else -> "收藏 #${target.postNumber} 楼"
    }

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth(0.92f)
                .clip(RoundedCornerShape(16.dp))
                .background(palette.cardSurface)
                .border(0.5.dp, palette.hairline, RoundedCornerShape(16.dp))
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = dialogTitle,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.inkPrimary,
                    modifier = Modifier.weight(1f)
                )
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(CircleShape)
                        .clickable(enabled = !busy, onClick = onDismiss),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = LinDoIcons.Close,
                        contentDescription = "关闭",
                        modifier = Modifier.size(16.dp),
                        tint = palette.inkSecondary
                    )
                }
            }

            BookmarkTagInputSection(
                tags = tags,
                tagDraft = tagDraft,
                suggestions = suggestions,
                busy = busy,
                onTagDraftChange = { input ->
                    if (input.endsWith(" ") || input.endsWith(",") || input.endsWith("，") || input.endsWith("\n")) {
                        commitTagTokens(input)
                    } else {
                        tagDraft = input
                    }
                },
                onAddTag = ::commitTagTokens,
                onRemoveTag = { removed -> tags = tags.filterNot { it == removed } }
            )

            OutlinedTextField(
                value = note,
                onValueChange = { note = it },
                enabled = !busy,
                singleLine = true,
                label = { Text("备注（选填）", fontSize = 12.5.sp) },
                placeholder = { Text("例如：周末复现配置、等作者更新…", fontSize = 13.sp) },
                modifier = Modifier.fillMaxWidth().testTag("bookmark_editor_note_input")
            )

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("提醒时间", fontSize = 12.5.sp, fontWeight = FontWeight.Medium, color = palette.inkSecondary)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    BookmarkReminderPreset.entries.forEach { preset ->
                        val selected = if (preset == BookmarkReminderPreset.NONE) {
                            reminderTarget == null
                        } else {
                            selectedPreset == preset && reminderTarget != null
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(16.dp))
                                .background(if (selected) palette.activeChipBg else palette.subtleSurface)
                                .border(0.5.dp, palette.hairline, RoundedCornerShape(16.dp))
                                .clickable(enabled = !busy) {
                                    selectedPreset = preset
                                    if (preset == BookmarkReminderPreset.NONE) {
                                        reminderTarget = null
                                    } else if (preset == BookmarkReminderPreset.CUSTOM) {
                                        if (reminderTarget == null) {
                                            reminderTarget = computePresetReminder(preset)
                                        }
                                        showCustomPicker = true
                                    } else {
                                        reminderTarget = computePresetReminder(preset)
                                    }
                                }
                                .padding(horizontal = 10.dp, vertical = 6.dp)
                        ) {
                            Text(
                                text = preset.label,
                                fontSize = 12.sp,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (selected) palette.activeChipText else palette.inkSecondary
                            )
                        }
                    }
                }
                reminderTarget?.let { zdt ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.subtleSurface)
                            .border(0.5.dp, palette.hairline, RoundedCornerShape(10.dp))
                            .clickable(enabled = !busy) {
                                selectedPreset = BookmarkReminderPreset.CUSTOM
                                showCustomPicker = true
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = LinDoIcons.HistoryClock,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = palette.brandGold
                        )
                        Text(
                            text = "将于 ${zdt.format(REMINDER_DISPLAY_FMT)} 提醒",
                            fontSize = 12.5.sp,
                            color = palette.inkPrimary,
                            modifier = Modifier.weight(1f)
                        )
                        Text(
                            text = "修改",
                            fontSize = 12.sp,
                            color = palette.brandGold,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }

            if (errorMsg != null) {
                Text(errorMsg.orEmpty(), fontSize = 12.sp, color = Color(0xFFEF4444))
            }

            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (canRemove) {
                    TextButton(
                        enabled = !busy,
                        onClick = {
                            busy = true
                            errorMsg = null
                            scope.launch {
                                val ok = runCatching {
                                    val bmId = target.existingBookmarkId
                                    if (bmId != null && bmId > 0) {
                                        LinuxDoRepository.deleteBookmarkById(bmId)
                                    } else if (target.topicId != null && target.topicId > 0) {
                                        LinuxDoRepository.setTopicBookmark(
                                            topicId = target.topicId,
                                            bookmarked = false
                                        )
                                    } else {
                                        false
                                    }
                                }.getOrDefault(false)
                                busy = false
                                if (ok) {
                                    onSaved(null, null, null)
                                    onDismiss()
                                } else {
                                    errorMsg = LinuxDoRepository.lastMutationErrorOr("移除书签失败")
                                }
                            }
                        }
                    ) {
                        Text("移除书签", color = Color(0xFFEF4444))
                    }
                }
                Spacer(Modifier.weight(1f))
                TextButton(enabled = !busy, onClick = onDismiss) {
                    Text("取消", color = palette.inkSecondary)
                }
                Button(
                    enabled = !busy,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.brandGold,
                        contentColor = palette.onAccent
                    ),
                    onClick = {
                        busy = true
                        errorMsg = null
                        val pendingTags = tagDraft.split(TAG_SPLIT_REGEX)
                            .map(::normalizeBookmarkTag)
                            .filter { it.isNotEmpty() }
                        val mergedTags = ArrayList(tags)
                        val seen = mergedTags.map { it.lowercase() }.toHashSet()
                        for (pt in pendingTags) {
                            if (mergedTags.size >= MAX_BOOKMARK_TAGS) break
                            if (seen.add(pt.lowercase())) mergedTags.add(pt)
                        }
                        val fullName = serializeBookmarkName(mergedTags, note).takeIf { it.isNotEmpty() }
                        val reminderIso = reminderTarget?.toInstant()?.toString()
                        scope.launch {
                            val savedId = runCatching {
                                LinuxDoRepository.saveBookmarkWithReminder(
                                    postId = target.bookmarkableId,
                                    name = fullName,
                                    reminderAtIso = reminderIso,
                                    existingBookmarkId = target.existingBookmarkId,
                                    bookmarkableType = target.bookmarkableType,
                                    topicIdForCache = target.topicId.takeIf { target.isTopicLevel }
                                )
                            }.getOrNull()
                            busy = false
                            if (savedId != null) {
                                if (mergedTags.isNotEmpty()) {
                                    BookmarkTagHistoryStore.recordTags(accountUsername, mergedTags)
                                }
                                onSaved(savedId, fullName, reminderIso)
                                onDismiss()
                            } else {
                                errorMsg = LinuxDoRepository.lastMutationErrorOr("保存书签失败，请稍后重试")
                            }
                        }
                    }
                ) {
                    Text(if (busy) "保存中…" else "保存书签")
                }
            }
        }
    }

    if (showCustomPicker) {
        BookmarkCustomDateTimePickerDialog(
            initial = reminderTarget ?: computePresetReminder(BookmarkReminderPreset.CUSTOM) ?: ZonedDateTime.now().plusHours(4),
            onDismiss = { showCustomPicker = false },
            onConfirm = { picked ->
                reminderTarget = picked
                selectedPreset = BookmarkReminderPreset.CUSTOM
                showCustomPicker = false
            }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BookmarkTagInputSection(
    tags: List<String>,
    tagDraft: String,
    suggestions: List<String>,
    busy: Boolean,
    onTagDraftChange: (String) -> Unit,
    onAddTag: (String) -> Unit,
    onRemoveTag: (String) -> Unit
) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (tags.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                tags.forEach { tag ->
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(palette.activeChipBg)
                            .clickable(enabled = !busy) { onRemoveTag(tag) }
                            .padding(horizontal = 9.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text("#$tag", fontSize = 11.8.sp, fontWeight = FontWeight.Medium, color = palette.activeChipText)
                        Text("×", fontSize = 12.sp, color = palette.activeChipText.copy(alpha = 0.78f))
                    }
                }
            }
        }
        OutlinedTextField(
            value = tagDraft,
            onValueChange = onTagDraftChange,
            enabled = !busy && tags.size < MAX_BOOKMARK_TAGS,
            singleLine = true,
            label = { Text("标签（选填，空格或逗号分隔）", fontSize = 12.5.sp) },
            placeholder = { Text("如：配置 教程 待跟进", fontSize = 13.sp) },
            trailingIcon = if (tagDraft.isNotBlank()) {
                {
                    TextButton(enabled = !busy, onClick = { onAddTag(tagDraft) }) {
                        Text("添加", fontSize = 12.sp, color = palette.brandGold)
                    }
                }
            } else null,
            modifier = Modifier.fillMaxWidth().testTag("bookmark_editor_tag_input")
        )
        if (suggestions.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    text = "常用：",
                    fontSize = 11.5.sp,
                    color = palette.inkTertiary,
                    modifier = Modifier.padding(top = 3.dp)
                )
                suggestions.forEach { sug ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(palette.subtleSurface)
                            .border(0.5.dp, palette.hairline, RoundedCornerShape(12.dp))
                            .clickable(enabled = !busy) { onAddTag(sug) }
                            .padding(horizontal = 8.dp, vertical = 3.dp)
                    ) {
                        Text("#$sug", fontSize = 11.5.sp, color = palette.inkSecondary)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BookmarkCustomDateTimePickerDialog(
    initial: ZonedDateTime,
    onDismiss: () -> Unit,
    onConfirm: (ZonedDateTime) -> Unit
) {
    val palette = LocalPalette.current
    val zone = remember { ZoneId.systemDefault() }
    var step by remember { mutableIntStateOf(0) } // 0 = date, 1 = time
    val initialUtcMidnightMs = remember(initial) {
        initial.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
    }
    val datePickerState = rememberDatePickerState(initialSelectedDateMillis = initialUtcMidnightMs)
    val timePickerState = rememberTimePickerState(
        initialHour = initial.hour,
        initialMinute = initial.minute,
        is24Hour = true
    )

    if (step == 0) {
        DatePickerDialog(
            onDismissRequest = onDismiss,
            confirmButton = {
                TextButton(onClick = { step = 1 }) {
                    Text("下一步：选时间", color = palette.brandGold, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = onDismiss) {
                    Text("取消", color = palette.inkSecondary)
                }
            }
        ) {
            DatePicker(state = datePickerState)
        }
    } else {
        AlertDialog(
            onDismissRequest = onDismiss,
            containerColor = palette.cardSurface,
            titleContentColor = palette.inkPrimary,
            title = { Text("选择提醒时间", fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TimeInput(state = timePickerState)
                }
            },
            dismissButton = {
                TextButton(onClick = { step = 0 }) {
                    Text("上一步", color = palette.inkSecondary)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val utcMillis = datePickerState.selectedDateMillis ?: initialUtcMidnightMs
                        val pickedDate: LocalDate = Instant.ofEpochMilli(utcMillis)
                            .atZone(ZoneOffset.UTC)
                            .toLocalDate()
                        val pickedTime = LocalTime.of(timePickerState.hour, timePickerState.minute)
                        onConfirm(ZonedDateTime.of(pickedDate, pickedTime, zone))
                    }
                ) {
                    Text("确定", color = palette.brandGold, fontWeight = FontWeight.SemiBold)
                }
            }
        )
    }
}

@Composable
internal fun BookmarkParsedMetaBadges(
    rawBookmarkName: String,
    rawReminderIso: String
) {
    val palette = LocalPalette.current
    val parsed = remember(rawBookmarkName) { parseBookmarkName(rawBookmarkName) }
    parsed.tags.forEach { tag ->
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .background(palette.activeChipBg)
                .padding(horizontal = 7.dp, vertical = 2.dp)
                .testTag("bookmark_tag_badge"),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "#$tag",
                color = palette.activeChipText,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
    if (parsed.note.isNotEmpty() || (parsed.tags.isEmpty() && rawBookmarkName.isNotEmpty())) {
        val displayNote = parsed.note.ifEmpty { rawBookmarkName }
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .background(palette.brandGold.copy(alpha = 0.12f))
                .padding(horizontal = 7.dp, vertical = 2.dp)
                .testTag("bookmark_name_badge"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Bookmark,
                contentDescription = null,
                modifier = Modifier.size(11.dp),
                tint = palette.brandGold
            )
            Text(
                text = displayNote,
                color = palette.brandGold,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
    if (rawReminderIso.isNotEmpty()) {
        val reminderDisplay = remember(rawReminderIso) {
            parseIsoToZoned(rawReminderIso)?.format(REMINDER_DISPLAY_FMT)
                ?: rawReminderIso.replace('T', ' ').substringBefore('.').substringBefore('Z').take(16)
        }
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .background(palette.subtleSurface)
                .border(0.5.dp, palette.hairline, RoundedCornerShape(6.dp))
                .padding(horizontal = 7.dp, vertical = 2.dp)
                .testTag("bookmark_reminder_badge"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.HistoryClock,
                contentDescription = null,
                modifier = Modifier.size(11.dp),
                tint = palette.inkSecondary
            )
            Text(
                text = "提醒 $reminderDisplay",
                color = palette.inkSecondary,
                fontSize = 11.sp,
                maxLines = 1
            )
        }
    }
}
