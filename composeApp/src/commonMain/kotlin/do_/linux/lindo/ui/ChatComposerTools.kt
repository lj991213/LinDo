package do_.linux.lindo.ui

import do_.linux.lindo.core.links.BARE_FEATURE
import do_.linux.lindo.core.links.resolveFeature
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import do_.linux.lindo.core.compose.expandForumTemplate
import do_.linux.lindo.core.network.*
import do_.linux.lindo.core.render.PostBlockNode
import do_.linux.lindo.ui.components.LinDoIcons
import kotlinx.coroutines.launch

internal fun TextFieldValue.chatInsert(text: String, end: String = "", placeholder: String = ""): TextFieldValue {
    val start = selection.min
    val stop = selection.max
    val content = if (end.isEmpty()) "" else this.text.substring(start, stop).ifEmpty { placeholder }
    if (end.isNotEmpty() && start >= text.length &&
        this.text.startsWith(text, start - text.length) && this.text.startsWith(end, stop)) {
        val from = start - text.length
        return TextFieldValue(this.text.replaceRange(from, stop + end.length, content), TextRange(from, from + content.length))
    }
    val index = start + text.length
    return TextFieldValue(this.text.replaceRange(start, stop, text + content + end), TextRange(index, index + content.length))
}

private val marks = Regex("""\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|(?<!\*)\*[^*\n]+\*(?!\*)|\[[^\]\n]+\]\((?:https?://|#lindo-go-|lindo://go/)[^\s()]+\)|$BARE_FEATURE""")

private val dateTag = Regex("""\[date=(\d{4}-\d\d-\d\d)(?: time=(\d\d:\d\d):00)? timezone="([^"]{1,80})"\]""")
internal fun chatDisplay(raw: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): AnnotatedString {
    val body = raw.replace(dateTag) { match ->
        val (date, time, source) = match.destructured
        runCatching {
            if (time.isEmpty()) java.time.LocalDate.parse(date).toString().replace('-', '/')
            else java.time.LocalDateTime.parse(date + "T" + time).atZone(java.time.ZoneId.of(source))
                .withZoneSameInstant(zone).format(java.time.format.DateTimeFormatter.ofPattern("uuuu/MM/dd HH:mm"))
        }.getOrDefault(match.value)
    }
    return ChatRichText.filter(AnnotatedString(body)).text
}

// Keep Markdown as the only draft. Map both directions, including hidden delimiters, for IME selection.
internal object ChatRichText : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        val forward = IntArray(raw.length + 1)
        val back = IntArray(raw.length + 1)
        val result = AnnotatedString.Builder()
        var cursor = 0
        fun consume(until: Int, visible: Boolean) {
            while (cursor < until) {
                if (visible) {
                    back[result.length] = cursor
                    result.append(raw[cursor])
                    back[result.length] = cursor + 1
                }
                cursor++
                forward[cursor] = result.length
            }
        }
        for (match in marks.findAll(raw)) {
            val token = match.value
            val bare = token.startsWith("lindo://go/")
            val href = when {
                bare -> token
                token.startsWith("[") -> token.substringAfter("](").dropLast(1)
                else -> null
            }
            val link = href?.let { resolveFeature(it)?.anchor ?: it.takeIf { value ->
                value.startsWith("https://") || value.startsWith("http://")
            } }
            if (href != null && link == null) continue
            val inset = when {
                bare -> 0
                token.startsWith("**") || token.startsWith("~~") -> 2
                else -> 1
            }
            val end = match.range.last + 1
            val style = when {
                token.startsWith("**") -> SpanStyle(fontWeight = FontWeight.Bold)
                token.startsWith("~~") -> SpanStyle(textDecoration = TextDecoration.LineThrough)
                token.startsWith("`") -> SpanStyle(fontFamily = FontFamily.Monospace)
                link != null -> SpanStyle(textDecoration = TextDecoration.Underline)
                else -> SpanStyle(fontStyle = FontStyle.Italic)
            }
            consume(match.range.first, true)
            consume(match.range.first + inset, false)
            if (link != null) result.pushLink(LinkAnnotation.Url(link))
            result.pushStyle(style)
            consume(if (token.startsWith("[")) match.range.first + token.indexOf(']') else end - inset, true)
            result.pop()
            if (link != null) result.pop()
            consume(end, false)
        }
        consume(raw.length, true)
        return TransformedText(result.toAnnotatedString(), object : OffsetMapping {
            override fun originalToTransformed(offset: Int) = forward[offset]
            override fun transformedToOriginal(offset: Int) = back[offset]
        })
    }
}

@Composable
internal fun ChatFormatBar(value: TextFieldValue, enabled: Boolean, edit: (TextFieldValue) -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
        @Composable fun tool(label: String, icon: ImageVector?, start: String, end: String = start, hint: String = "") {
            IconButton(enabled = enabled, modifier = Modifier.size(42.dp), onClick = {
                val result = value.chatInsert(start, end, hint)
                edit(result)
            }) {
                if (icon != null) Icon(icon, label, Modifier.size(18.dp), p.inkSecondary)
                else Text("S", textDecoration = TextDecoration.LineThrough, color = p.inkSecondary,
                    modifier = Modifier.semantics { contentDescription = label })
            }
        }
        tool("加粗", LinDoIcons.Bold, "**")
        tool("斜体", LinDoIcons.Italic, "*")
        tool("删除线", null, "~~")
        tool("行内代码", LinDoIcons.Code, "`")
        tool("链接", LinDoIcons.Link, "[", "](https://)", "链接文字")
        tool("引用", LinDoIcons.Quote, if (value.selection.min == 0) "> " else "\n> ", "\n", "引用内容")
        tool("无序列表", LinDoIcons.ListBullet, if (value.selection.min == 0) "- " else "\n- ", "\n", "列表项")
    }
}

internal enum class ChatTool { MENU, DATE, TEMPLATE, FEATURE }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatToolSheet(timeline: ChatTimeline, tool: ChatTool, selected: String = "", pick: () -> Unit, insert: (String) -> Unit) {
    val state = timeline.state
    val p = LocalPalette.current
    val id = timeline.id
    val channel = state.channels?.find { it.id == id }
    val context = ForumComposerContext(topicTitle = channel?.title.orEmpty(), replyUsername = state.replies[id]?.author ?: channel?.peer)
    val close = { timeline.tool = null }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = p.cardSurface, contentColor = p.inkPrimary) {
        Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (tool != ChatTool.MENU) IconButton(onClick = { timeline.tool = ChatTool.MENU }) {
                Icon(LinDoIcons.ArrowLeft, "返回工具", Modifier.size(18.dp))
            }
            Text(when (tool) {
                ChatTool.MENU -> "聊天工具"
                ChatTool.DATE -> "插入日期/时间"
                ChatTool.FEATURE -> "插入功能链接"
                ChatTool.TEMPLATE -> "插入模板"
            }, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            IconButton(onClick = close) { Icon(LinDoIcons.Close, "关闭聊天工具", Modifier.size(18.dp)) }
        }
        when (tool) {
            ChatTool.MENU -> Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
                @Composable fun entry(title: String, icon: ImageVector, enabled: Boolean = true, action: () -> Unit) {
                    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = action)
                        .heightIn(min = 50.dp).padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                        val ink = if (enabled) p.inkPrimary else p.inkTertiary
                        Icon(icon, null, Modifier.size(19.dp), ink)
                        Text(title, Modifier.padding(start = 14.dp), color = ink, fontSize = 15.sp)
                    }
                }
                entry("附加文件", LinDoIcons.Paperclip, !state.paused && !timeline.uploading && state.attachments[id] == null) { close(); pick() }
                entry("插入日期/时间", LinDoIcons.Calendar) { timeline.tool = ChatTool.DATE }
                entry("插入功能链接", LinDoIcons.Link) { timeline.tool = ChatTool.FEATURE }
                entry("插入模板", LinDoIcons.FileText, !state.paused || state.chatTemplates != null) { timeline.tool = ChatTool.TEMPLATE }
                HorizontalDivider(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), .5.dp, p.hairline)
                SettingsToggleRow(LinDoIcons.Edit, "富文本", state.chatRich) { state.chatRich = it }
                SettingsToggleRow(LinDoIcons.Sliders, "格式工具栏", state.chatBar) { state.chatBar = it }
            }
            ChatTool.FEATURE -> FeaturePicker(selected, insert)
            ChatTool.DATE -> Column(Modifier.padding(horizontal = 18.dp, vertical = 10.dp)) {
                ForumInsertionPanel(WorkbenchSubPanel.DATE_TIME, "", context, {}, { date, _ -> insert(date) })
            }
            ChatTool.TEMPLATE -> Column(Modifier.padding(horizontal = 18.dp, vertical = 10.dp).imePadding()) {
                ForumTemplatePicker(onInsert = { template ->
                    val url = "https://linux.do/chat/c/-/$id"
                    val vars = context.variables() + mapOf("my_username" to state.owner, "chat_channel_name" to channel?.title,
                        "chat_channel_url" to url, "context_url" to url)
                    insert(expandForumTemplate(template.content, vars))
                }, load = {
                    state.chatTemplates ?: run {
                        check(!state.paused) { "网络恢复后再试" }
                        LinuxDoRepository.chatTemplates(state.owner, id).also { state.chatTemplates = it }
                    }
                })
            }
        }
    }
}

@Composable
internal fun ChatUploadStrip(timeline: ChatTimeline, onVerify: () -> Unit = {}) {
    val file = timeline.state.attachments[timeline.id]
    val problem = timeline.uploadError
    val pending = timeline.pendingUpload
    if (!timeline.uploading && file == null && problem == null && pending == null) return
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    val needsVerify = timeline.uploadVerifyRequired || NetworkPolicyEngine.verifyAttentionNeeded
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (timeline.uploading) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp, color = p.brandGold)
        else Icon(LinDoIcons.Paperclip, null, Modifier.size(17.dp), p.inkSecondary)
        Text(problem ?: file?.name ?: pending?.name ?: "正在上传…", modifier = Modifier.weight(1f).padding(vertical = 10.dp),
            color = p.inkSecondary, fontSize = 13.sp, maxLines = if (problem != null) 4 else 1, overflow = TextOverflow.Ellipsis)
        if (!timeline.uploading && problem != null && needsVerify) {
            TextButton(onClick = onVerify) {
                Text("去验证", color = p.accent, fontWeight = FontWeight.SemiBold)
            }
        }
        if (!timeline.uploading && pending != null && !needsVerify) {
            TextButton(
                enabled = !timeline.state.paused && !timeline.state.writing,
                onClick = { scope.launch { timeline.retryPendingUpload() } }
            ) {
                Text("重试上传", color = p.accent, fontWeight = FontWeight.SemiBold)
            }
        }
        if (!timeline.uploading) IconButton(enabled = !timeline.state.writing, onClick = {
            timeline.uploadError = null
            timeline.uploadVerifyRequired = false
            timeline.pendingUpload = null
            timeline.state.attachments.remove(timeline.id)
        }) { Icon(LinDoIcons.Close, if (file != null) "移除附件" else "关闭上传提示", Modifier.size(16.dp), p.inkSecondary) }
    }
}

@Composable
internal fun ChatFile(file: ChatAttachment, openUrl: (String) -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(if (p.isLightweight) 4.dp else 8.dp)
    var show by remember(file) { mutableStateOf(false) }
    if (file.image) {
        ChatImageAttachment(file, shape, onPreview = { show = true })
    } else {
        Row(
            modifier = Modifier
                .clip(shape)
                .background(p.inkPrimary.copy(alpha = .05f))
                .border(0.5.dp, p.hairline, shape)
                .clickable(onClickLabel = "打开附件 ${file.name}") { openUrl(file.url) }
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(LinDoIcons.Paperclip, null, Modifier.size(15.dp), p.accent)
            Text(file.name, color = p.inkPrimary, maxLines = 1, fontSize = 13.sp, overflow = TextOverflow.Ellipsis)
        }
    }
    if (show) PostImageLightboxDialog(PostBlockNode.ImageGallery(listOf(file.url)), 0, openUrl) { show = false }
}

@Composable
private fun ChatImageAttachment(file: ChatAttachment, shape: RoundedCornerShape, onPreview: () -> Unit) {
    val p = LocalPalette.current
    var loaded by remember(file.previewUrl) { mutableStateOf(false) }
    var failed by remember(file.previewUrl) { mutableStateOf(false) }
    var retryTick by remember(file.previewUrl) { mutableIntStateOf(0) }
    Column(
        modifier = Modifier
            .clip(shape)
            .background(p.subtleSurface)
            .border(0.5.dp, p.hairline, shape)
            .clickable(onClickLabel = if (failed) "重试加载图片" else "预览图片") {
                if (failed) {
                    failed = false
                    loaded = false
                    retryTick++
                } else {
                    onPreview()
                }
            }
    ) {
        Box(
            modifier = Modifier.widthIn(min = 128.dp, max = 216.dp).heightIn(min = 96.dp, max = 188.dp),
            contentAlignment = Alignment.Center
        ) {
            if (!loaded && !failed && !LocalInspectionMode.current) {
                Icon(LinDoIcons.Paperclip, null, Modifier.size(20.dp), p.inkTertiary)
            }
            if (!failed) {
                val context = coil3.compose.LocalPlatformContext.current
                val previewRequest = remember(context, file.previewUrl, retryTick) {
                    coil3.request.ImageRequest.Builder(context)
                        .data(do_.linux.lindo.core.site.LinuxDoSiteRules.withImageRetryParam(file.previewUrl, retryTick))
                        .apply {
                            if (retryTick > 0) {
                                memoryCacheKey(file.previewUrl)
                                diskCacheKey(file.previewUrl)
                                memoryCachePolicy(coil3.request.CachePolicy.WRITE_ONLY)
                                diskCachePolicy(coil3.request.CachePolicy.WRITE_ONLY)
                            }
                        }
                        .build()
                }
                key(retryTick) {
                    AsyncImage(
                        model = previewRequest,
                        contentDescription = "预览图片",
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.widthIn(min = 128.dp, max = 216.dp).heightIn(min = 96.dp, max = 188.dp),
                        onSuccess = { loaded = true; failed = false },
                        onError = { failed = true }
                    )
                }
            } else {
                Column(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(LinDoIcons.Refresh, null, Modifier.size(18.dp), p.inkSecondary)
                    Text("图片加载失败，点击重试", color = p.inkSecondary, fontSize = 12.sp)
                }
            }
        }
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Icon(LinDoIcons.Paperclip, null, Modifier.size(13.dp), p.inkSecondary)
            Text(file.name, color = p.inkSecondary, maxLines = 1, fontSize = 12.sp, overflow = TextOverflow.Ellipsis)
        }
    }
}
