package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.site.LinuxDoSiteRules
import do_.linux.lindo.core.site.PinnedTopicEntry
import do_.linux.lindo.core.site.PinnedTopicsStore
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.SmartAvatar

/**
 * 标品「固定帖子」底部半屏抽屉（移动端底部半屏，宽屏锚定左侧列表底部半屏，零网络请求）：
 * - 展示当前账号固定的常用帖子（最多 20 条）
 * - 每条卡片统一展示作者头像、标题、官方分类图标与标签芯片
 * - 支持点击跳转、上下排序与一键取消固定
 */
@Composable
internal fun PinnedTopicsSheet(
    onDismiss: () -> Unit,
    onSelectTopic: (PinnedTopicEntry) -> Unit,
    isWideLayout: Boolean = false,
    macTitleBarInset: Dp = 0.dp,
    splitFraction: Float = 0.40f,
    isReaderPaneCollapsed: Boolean = false,
    knownTopics: List<TopicSummary> = emptyList(),
    listState: LazyListState = rememberLazyListState()
) {
    val palette = LocalPalette.current
    LaunchedEffect(Unit) {
        LinDoDiagnosticLogger.recordBreadcrumb("UI", "sheet=PinnedTopics")
    }
    val pinnedEntries = PinnedTopicsStore.entries
    val knownTopicsById = remember(knownTopics) {
        knownTopics.associateBy { it.id }
    }
    val categoriesByName = remember(LinuxDoRepository.categories) {
        buildMap {
            for (cat in LinuxDoRepository.categories) {
                if (cat.name.isNotBlank()) put(cat.name.trim().lowercase(), cat)
                if (cat.displayName.isNotBlank()) put(cat.displayName.trim().lowercase(), cat)
            }
        }
    }

    // Match the split container, including landscape cutouts. Android has no desktop rail.
    val mobileSplit = isWideLayout && isAndroidRuntime
    val bounds = if (mobileSplit) {
        Modifier.windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Horizontal))
    } else Modifier
    BoxWithConstraints(modifier = Modifier.fillMaxSize().then(bounds)) {
        val railOffset = when {
            !isWideLayout || mobileSplit -> 0.dp
            macTitleBarInset > 0.dp -> 76.dp
            maxWidth < 760.dp -> 64.dp
            else -> 72.dp
        }
        val pane = if (isWideLayout) computeWidePaneLayoutTargets(
            containerWidthDp = (maxWidth - railOffset).value,
            splitFraction = splitFraction,
            isFeedCollapsed = false,
            isReaderCollapsed = isReaderPaneCollapsed
        ) else null
        val drawerStartOffset = railOffset + (pane?.feedLeadingPadDp ?: 0f).dp
        val drawerWidth = pane?.feedWidthDp?.dp ?: maxWidth

        // 点击遮罩或右侧区域空白处关闭抽屉
        Box(
            modifier = Modifier
                .fillMaxSize()
                .testTag("pinned_topics_scrim")
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss
                )
        ) {
            // 仅在抽屉所在列（移动端全屏 / 宽屏左侧列表区）铺设轻柔暗化遮罩，不压暗右侧阅读区
            Box(
                modifier = Modifier
                    .padding(start = drawerStartOffset)
                    .width(drawerWidth)
                    .fillMaxHeight()
                    .background(Color.Black.copy(alpha = if (palette.isDark) 0.48f else 0.24f))
            )
        }

        val drawerShape = if (palette.isLightweight) {
            RectangleShape
        } else {
            RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
        }
        val drawerAlignment = if (isWideLayout) Alignment.BottomStart else Alignment.BottomCenter

        Surface(
            modifier = Modifier
                .align(drawerAlignment)
                .then(
                    if (isWideLayout) {
                        Modifier
                            .padding(start = drawerStartOffset)
                            .width(drawerWidth)
                    } else {
                        Modifier.fillMaxWidth()
                    }
                )
                .fillMaxHeight(0.55f)
                .heightIn(min = 280.dp, max = 560.dp)
                .testTag("pinned_topics_drawer")
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = {}
                ),
            shape = drawerShape,
            color = palette.cardSurface,
            shadowElevation = if (palette.isLightweight) 4.dp else 16.dp
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .border(0.5.dp, palette.hairline, drawerShape)
                    .navigationBarsPadding()
            ) {
                if (!palette.isLightweight) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp, bottom = 2.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Box(
                            modifier = Modifier
                                .width(36.dp)
                                .height(4.dp)
                                .clip(CircleShape)
                                .background(palette.hairline)
                        )
                    }
                }

                // 顶栏：📌 固定帖子 N/20 + 关闭按钮
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp)
                    ) {
                        Icon(
                            imageVector = LinDoIcons.PinFilled,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = palette.brandGold
                        )
                        Text(
                            text = "固定帖子",
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = palette.inkPrimary
                        )
                        Box(
                            modifier = Modifier
                                .clip(if (palette.isLightweight) RectangleShape else CircleShape)
                                .background(palette.tonalPill)
                                .padding(horizontal = 7.dp, vertical = 1.5.dp)
                        ) {
                            Text(
                                text = "${pinnedEntries.size}/${PinnedTopicsStore.MAX_ITEMS}",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Medium,
                                color = palette.inkSecondary
                            )
                        }
                    }
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .size(34.dp)
                            .testTag("pinned_topics_close_btn")
                    ) {
                        Icon(
                            imageVector = LinDoIcons.Close,
                            contentDescription = "收起固定帖子",
                            modifier = Modifier.size(18.dp),
                            tint = palette.inkSecondary
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

                if (pinnedEntries.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .padding(horizontal = 28.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(46.dp)
                                    .clip(if (palette.isLightweight) RectangleShape else CircleShape)
                                    .background(palette.subtleSurface),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    imageVector = LinDoIcons.Pin,
                                    contentDescription = null,
                                    modifier = Modifier.size(22.dp),
                                    tint = palette.inkTertiary
                                )
                            }
                            Text(
                                text = "暂无固定帖子",
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = palette.inkPrimary
                            )
                            Text(
                                text = "点击帖子右上角图钉即可固定常看话题",
                                fontSize = 12.8.sp,
                                color = palette.inkSecondary,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                } else {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        itemsIndexed(
                            items = pinnedEntries,
                            key = { _, item -> item.topicId },
                            contentType = { _, _ -> "pinned_topic" }
                        ) { index, entry ->
                            val live = knownTopicsById[entry.topicId]
                            val resolvedTitle = entry.title.ifBlank { live?.title.orEmpty() }
                                .ifBlank { "话题 #${entry.topicId}" }
                            val resolvedCategoryName = entry.categoryName.ifBlank { live?.categoryName.orEmpty() }
                            val matchedCat = resolvedCategoryName.takeIf { it.isNotBlank() }
                                ?.let { categoriesByName[it.trim().lowercase()] }
                            val resolvedColorHex = entry.categoryColorHex
                                .ifBlank { live?.categoryColorHex.orEmpty() }
                                .ifBlank { matchedCat?.colorHex.orEmpty() }
                                .ifBlank { "64748B" }
                            val resolvedTags = entry.tags.ifEmpty { live?.tags?.take(5).orEmpty() }
                            val resolvedAuthorUsername = entry.authorUsername
                                .ifBlank { live?.originalPoster?.username.orEmpty() }
                            val resolvedAvatarTemplate = entry.authorAvatarTemplate
                                .ifBlank { live?.originalPoster?.avatarTemplate.orEmpty() }

                            PinnedTopicDrawerRow(
                                entry = entry,
                                title = resolvedTitle,
                                categoryName = resolvedCategoryName,
                                categoryColorHex = resolvedColorHex,
                                tags = resolvedTags,
                                authorUsername = resolvedAuthorUsername,
                                authorAvatarTemplate = resolvedAvatarTemplate,
                                canMoveUp = index > 0,
                                canMoveDown = index < pinnedEntries.lastIndex,
                                showReorderControls = pinnedEntries.size > 1,
                                onSelect = { onSelectTopic(entry) },
                                onMoveUp = { PinnedTopicsStore.move(entry.topicId, moveUp = true) },
                                onMoveDown = { PinnedTopicsStore.move(entry.topicId, moveUp = false) },
                                onUnpin = { PinnedTopicsStore.unpin(entry.topicId) }
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PinnedTopicDrawerRow(
    entry: PinnedTopicEntry,
    title: String,
    categoryName: String,
    categoryColorHex: String,
    tags: List<String>,
    authorUsername: String,
    authorAvatarTemplate: String,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    showReorderControls: Boolean,
    onSelect: () -> Unit,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onUnpin: () -> Unit
) {
    val palette = LocalPalette.current
    val cardShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(12.dp)
    val tagShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(5.dp)
    val hasAuthor = authorUsername.isNotBlank() || authorAvatarTemplate.isNotBlank()
    val categoryColor = remember(categoryColorHex) { LinuxDoSiteRules.parseHexColor(categoryColorHex) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(cardShape)
            .background(palette.subtleSurface)
            .border(0.5.dp, palette.hairline, cardShape)
            .testTag("pinned_topic_row_${entry.topicId}")
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(onClick = onSelect)
            .padding(start = 11.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        if (hasAuthor) {
            SmartAvatar(
                username = authorUsername.ifBlank { "L" },
                avatarTemplate = authorAvatarTemplate.takeIf { it.isNotBlank() },
                animatedAvatar = null,
                size = 36.dp,
                enableAnimations = false
            )
        } else {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(if (palette.isLightweight) RectangleShape else CircleShape)
                    .background(palette.brandGold.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = LinDoIcons.PinFilled,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = palette.brandGold
                )
            }
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Text(
                text = title,
                fontSize = 14.sp,
                lineHeight = 19.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.inkPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            if (categoryName.isNotBlank() || tags.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    itemVerticalAlignment = Alignment.CenterVertically
                ) {
                    if (categoryName.isNotBlank()) {
                        LinDoCategoryLabel(
                            name = categoryName,
                            dotColor = categoryColor,
                            dotSize = 11.5.dp
                        )
                    }
                    tags.take(4).forEach { tag ->
                        val tagVisual = remember(tag) { resolveOfficialTagVisual(tag) }
                        Row(
                            modifier = Modifier
                                .clip(tagShape)
                                .background(palette.tonalPill)
                                .padding(horizontal = 5.5.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp)
                        ) {
                            Icon(
                                imageVector = tagVisual?.first ?: LinDoIcons.FaTag,
                                contentDescription = null,
                                modifier = Modifier.size(10.dp),
                                tint = tagVisual?.second ?: palette.inkTertiary
                            )
                            Text(
                                text = tag,
                                fontSize = 11.sp,
                                color = palette.inkSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(0.dp)
        ) {
            if (showReorderControls) {
                IconButton(
                    enabled = canMoveUp,
                    onClick = onMoveUp,
                    modifier = Modifier
                        .size(28.dp)
                        .testTag("pinned_topic_up_${entry.topicId}")
                ) {
                    Icon(
                        imageVector = LinDoIcons.ChevronUp,
                        contentDescription = "上移",
                        modifier = Modifier.size(15.dp),
                        tint = if (canMoveUp) palette.inkSecondary else palette.inkTertiary.copy(alpha = 0.35f)
                    )
                }
                IconButton(
                    enabled = canMoveDown,
                    onClick = onMoveDown,
                    modifier = Modifier
                        .size(28.dp)
                        .testTag("pinned_topic_down_${entry.topicId}")
                ) {
                    Icon(
                        imageVector = LinDoIcons.ChevronDown,
                        contentDescription = "下移",
                        modifier = Modifier.size(15.dp),
                        tint = if (canMoveDown) palette.inkSecondary else palette.inkTertiary.copy(alpha = 0.35f)
                    )
                }
            }
            IconButton(
                onClick = onUnpin,
                modifier = Modifier
                    .size(28.dp)
                    .testTag("pinned_topic_unpin_${entry.topicId}")
            ) {
                Icon(
                    imageVector = LinDoIcons.Close,
                    contentDescription = "取消固定",
                    modifier = Modifier.size(15.dp),
                    tint = palette.inkSecondary
                )
            }
        }
    }
}
