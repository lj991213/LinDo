package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import do_.linux.lindo.core.export.PlatformTopicExporter
import do_.linux.lindo.core.export.TopicExportEngine
import do_.linux.lindo.core.export.TopicExportFormat
import do_.linux.lindo.core.export.TopicExportScope
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.ui.components.LinDoIcons
import kotlinx.coroutines.launch

/**
 * Zero-429 Topic Export Dialog/Sheet (`LD-025`):
 * Exports already-loaded floors to Markdown (`.md`) or standalone printable PDF (`.pdf`)
 * without crawling unloaded floors.
 */
@Composable
internal fun TopicExportSheet(
    detail: TopicDetailModel,
    opUsernameFallback: String,
    onDismiss: () -> Unit,
    onExportFeedback: (String) -> Unit
) {
    val palette = LocalPalette.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    var selectedScope by remember { mutableStateOf(TopicExportScope.ALL_LOADED_POSTS) }
    var selectedFormat by remember { mutableStateOf(TopicExportFormat.MARKDOWN) }
    var fetchedFirstPost by remember(detail.id) { mutableStateOf<PostItemModel?>(null) }
    var busy by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }

    val selectedPosts = remember(detail, selectedScope, fetchedFirstPost, opUsernameFallback) {
        TopicExportEngine.selectPostsForExport(
            detail = detail,
            scope = selectedScope,
            fallbackFirstPost = fetchedFirstPost,
            opUsernameFallback = opUsernameFallback
        )
    }
    val rangePreview = remember(detail, selectedScope, selectedPosts) {
        TopicExportEngine.buildExportRangeHeader(detail, selectedScope, selectedPosts)
    }
    val cardShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(16.dp)
    val itemShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(10.dp)

    suspend fun resolvePostsForCurrentScope(): List<PostItemModel> {
        if (selectedScope == TopicExportScope.FIRST_POST_ONLY &&
            detail.posts.none { it.postNumber == 1 } &&
            fetchedFirstPost == null
        ) {
            fetchedFirstPost = LinuxDoRepository.fetchSinglePostByNumber(
                topicId = detail.id,
                postNumber = 1,
                streamIds = detail.streamIds
            )
        }
        return TopicExportEngine.selectPostsForExport(
            detail = detail,
            scope = selectedScope,
            fallbackFirstPost = fetchedFirstPost,
            opUsernameFallback = opUsernameFallback
        )
    }

    Dialog(onDismissRequest = { if (!busy) onDismiss() }) {
        Column(
            modifier = Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth()
                .testTag("topic_export_sheet")
                .clip(cardShape)
                .background(palette.cardSurface)
                .border(0.7.dp, palette.hairline, cardShape)
                .padding(horizontal = 18.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = LinDoIcons.Download,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                    tint = palette.brandGold
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "导出话题（零限流本地生成）",
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.inkPrimary,
                    modifier = Modifier.weight(1f)
                )
                IconButton(
                    modifier = Modifier.size(28.dp),
                    enabled = !busy,
                    onClick = onDismiss
                ) {
                    Icon(LinDoIcons.Close, "关闭导出", Modifier.size(16.dp), tint = palette.inkSecondary)
                }
            }

            Text(
                text = detail.title,
                fontSize = 13.sp,
                color = palette.inkSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            Text(
                text = "导出格式",
                fontSize = 12.2.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.inkSecondary
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                TopicExportFormat.entries.forEach { fmt ->
                    val selected = selectedFormat == fmt
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .testTag("topic_export_format_${fmt.ext}")
                            .clip(itemShape)
                            .background(if (selected) palette.activeChipBg else palette.subtleSurface)
                            .border(
                                width = if (selected) 1.dp else 0.6.dp,
                                color = if (selected) palette.brandGold.copy(alpha = 0.65f) else palette.hairline,
                                shape = itemShape
                            )
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable(enabled = !busy) {
                                selectedFormat = fmt
                                statusText = null
                            }
                            .padding(horizontal = 10.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = fmt.label,
                            fontSize = 12.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                            color = if (selected) palette.activeChipText else palette.inkPrimary,
                            maxLines = 1
                        )
                    }
                }
            }

            Text(
                text = "导出楼层范围",
                fontSize = 12.2.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.inkSecondary
            )
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                TopicExportScope.entries.forEach { scopeOption ->
                    val selected = selectedScope == scopeOption
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("topic_export_scope_${scopeOption.name.lowercase()}")
                            .clip(itemShape)
                            .background(if (selected) palette.activeChipBg else palette.subtleSurface)
                            .border(
                                width = if (selected) 1.dp else 0.6.dp,
                                color = if (selected) palette.brandGold.copy(alpha = 0.65f) else palette.hairline,
                                shape = itemShape
                            )
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable(enabled = !busy) {
                                selectedScope = scopeOption
                                statusText = null
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = scopeOption.label,
                                fontSize = 13.sp,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                color = if (selected) palette.activeChipText else palette.inkPrimary
                            )
                            Text(
                                text = scopeOption.subtitle,
                                fontSize = 11.2.sp,
                                color = palette.inkTertiary
                            )
                        }
                        if (selected) {
                            Icon(
                                imageVector = LinDoIcons.Check,
                                contentDescription = null,
                                modifier = Modifier.size(15.dp),
                                tint = palette.brandGold
                            )
                        }
                    }
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("topic_export_range_summary")
                    .clip(itemShape)
                    .background(palette.subtleSurface.copy(alpha = 0.72f))
                    .border(0.5.dp, palette.hairline, itemShape)
                    .padding(horizontal = 11.dp, vertical = 8.dp)
            ) {
                Text(
                    text = rangePreview,
                    fontSize = 11.8.sp,
                    lineHeight = 16.5.sp,
                    color = palette.inkSecondary
                )
            }

            statusText?.let { msg ->
                Text(
                    text = msg,
                    fontSize = 12.sp,
                    color = palette.brandGold,
                    modifier = Modifier.testTag("topic_export_status_text")
                )
            }

            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.End
            ) {
                if (selectedFormat == TopicExportFormat.MARKDOWN) {
                    TextButton(
                        enabled = !busy,
                        modifier = Modifier.testTag("topic_export_copy_md_btn"),
                        onClick = {
                            busy = true
                            scope.launch {
                                try {
                                    val postsToExport = resolvePostsForCurrentScope()
                                    if (postsToExport.isEmpty()) {
                                        statusText = "当前所选范围暂无可导出的楼层"
                                    } else {
                                        val md = TopicExportEngine.buildTopicMarkdown(detail, selectedScope, postsToExport)
                                        clipboard.setText(AnnotatedString(md))
                                        onExportFeedback("已复制 Markdown 到剪贴板")
                                        onDismiss()
                                    }
                                } finally {
                                    busy = false
                                }
                            }
                        }
                    ) {
                        Text("复制 Markdown", fontSize = 12.8.sp, color = palette.inkSecondary)
                    }
                    Spacer(Modifier.width(6.dp))
                }
                TextButton(
                    enabled = !busy,
                    onClick = onDismiss
                ) {
                    Text("取消", fontSize = 12.8.sp, color = palette.inkTertiary)
                }
                Spacer(Modifier.width(6.dp))
                Box(
                    modifier = Modifier
                        .height(36.dp)
                        .testTag("topic_export_confirm_btn")
                        .clip(CircleShape)
                        .background(palette.publishBtnBg)
                        .pointerHoverIcon(PointerIcon.Hand)
                        .clickable(enabled = !busy) {
                            busy = true
                            statusText = null
                            scope.launch {
                                val postsToExport = resolvePostsForCurrentScope()
                                if (postsToExport.isEmpty()) {
                                    busy = false
                                    statusText = "当前所选范围暂无可导出的楼层"
                                    return@launch
                                }
                                if (selectedFormat == TopicExportFormat.MARKDOWN) {
                                    val fileName = TopicExportEngine.buildSafeExportFilename(detail.title, detail.id, "md")
                                    val md = TopicExportEngine.buildTopicMarkdown(detail, selectedScope, postsToExport)
                                    val saver = PlatformTopicExporter.saveMarkdown
                                    if (saver != null) {
                                        saver(fileName, md) { ok, msg ->
                                            busy = false
                                            if (ok) {
                                                onExportFeedback(msg)
                                                onDismiss()
                                            } else {
                                                statusText = msg
                                            }
                                        }
                                    } else {
                                        clipboard.setText(AnnotatedString(md))
                                        busy = false
                                        onExportFeedback("已生成并复制 Markdown ($fileName)")
                                        onDismiss()
                                    }
                                } else {
                                    val jobTitle = TopicExportEngine.buildSafeExportFilename(detail.title, detail.id, "pdf")
                                        .removeSuffix(".pdf")
                                    val html = TopicExportEngine.buildStandalonePrintHtml(detail, selectedScope, postsToExport)
                                    val printer = PlatformTopicExporter.exportPdfViaSystemPrint
                                    if (printer != null) {
                                        printer(jobTitle, html) { ok, msg ->
                                            busy = false
                                            if (ok) {
                                                onExportFeedback(msg)
                                                onDismiss()
                                            } else {
                                                statusText = msg
                                            }
                                        }
                                    } else {
                                        busy = false
                                        statusText = "当前环境未配置系统打印导出器"
                                    }
                                }
                            }
                        }
                        .padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = if (busy) "处理中…" else if (selectedFormat == TopicExportFormat.MARKDOWN) "保存 .md" else "打印 / 导出 PDF",
                        fontSize = 12.8.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.publishBtnContent
                    )
                }
            }
        }
    }
}
