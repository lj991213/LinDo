package do_.linux.lindo.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import do_.linux.lindo.core.copy.GuestGateScenario
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.copy.TopicNotificationLevel
import do_.linux.lindo.core.copy.isSiteVerificationError
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicFilterTransition
import do_.linux.lindo.core.model.TopicMapInfo
import do_.linux.lindo.core.model.TopicMapLink
import do_.linux.lindo.core.model.TopicRepliesFilterMode
import do_.linux.lindo.core.model.TopicUser
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.render.DiscourseAstParser
import do_.linux.lindo.core.render.postPreviewText
import do_.linux.lindo.core.site.LinuxDoSiteRules
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.LocalRequestGuestLogin
import do_.linux.lindo.ui.components.SmartAvatar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Immersive Reader Mode typography & paper configuration (`LD-023`),
 * propagated cleanly via [LocalImmersiveReaderStyle] with minimal bytecode in `CommunityTopicReaderPane`.
 */
@Immutable
internal data class ImmersiveReaderStyle(
    val active: Boolean = false,
    val fontFamilyKey: String = "sans",
    val fontStep: Int = 0,
    val widthMode: String = "standard",
    val paperMode: String = "theme"
) {
    val resolvedFontFamily: FontFamily?
        get() = if (!active) null else when (fontFamilyKey) {
            "serif" -> FontFamily.Serif
            "mono" -> FontFamily.Monospace
            else -> FontFamily.SansSerif
        }

    val fontSizeDeltaSp: Float
        get() = if (!active) 0f else fontStep.coerceIn(-2, 6) * 1.25f

    val targetMaxWidth: Dp
        get() = when (widthMode) {
            "narrow" -> 660.dp
            "standard" -> 780.dp
            "wide" -> 940.dp
            else -> Dp.Unspecified
        }
}

internal val LocalImmersiveReaderStyle = compositionLocalOf { ImmersiveReaderStyle() }

/**
 * Keyboard shortcut bridge for `Ctrl+Alt+R` on Desktop Compose (`LD-023`).
 */
internal object ImmersiveReaderShortcutBridge {
    var onToggle: (() -> Unit)? = null

    fun isShortcut(event: KeyEvent): Boolean =
        event.type == KeyEventType.KeyDown &&
            event.isCtrlPressed &&
            event.isAltPressed &&
            !event.isMetaPressed &&
            !event.isShiftPressed &&
            event.key == Key.R

    fun dispatch(event: KeyEvent): Boolean {
        if (!isShortcut(event)) return false
        val handler = onToggle ?: return false
        handler()
        return true
    }
}

internal fun applyImmersivePaperPalette(
    base: LinDoThemePalette,
    style: ImmersiveReaderStyle
): LinDoThemePalette {
    if (!style.active) return base
    return when (style.paperMode) {
        "light" -> base.copy(
            isDark = false,
            canvas = Color(0xFFF3F4F6),
            groupedCanvas = Color(0xFFEEEFF2),
            cardSurface = Color(0xFFFAFAFA),
            feedSurface = Color(0xFFF3F4F6),
            elevatedCardSurface = Color(0xFFFFFFFF),
            subtleSurface = Color(0xFFEFEFF1),
            tonalPill = Color(0xFFE6E8EC),
            onTonalPill = Color(0xFF2C3034),
            inkPrimary = Color(0xFF2C3034),
            inkBody = Color(0xFF2C3034),
            inkSecondary = Color(0xFF5A6068),
            inkTertiary = Color(0xFF7B818A),
            hairline = Color(0x1E2C3034)
        )
        "sepia" -> base.copy(
            isDark = false,
            canvas = Color(0xFFECE6D4),
            groupedCanvas = Color(0xFFE7E0CC),
            cardSurface = Color(0xFFF5F1E4),
            feedSurface = Color(0xFFECE6D4),
            elevatedCardSurface = Color(0xFFFAF6EA),
            subtleSurface = Color(0xFFEAE3D0),
            tonalPill = Color(0xFFE2DAC4),
            onTonalPill = Color(0xFF3A352F),
            inkPrimary = Color(0xFF3A352F),
            inkBody = Color(0xFF3A352F),
            inkSecondary = Color(0xFF6A6258),
            inkTertiary = Color(0xFF887F73),
            hairline = Color(0x223A352F)
        )
        "dark" -> base.copy(
            isDark = true,
            canvas = Color(0xFF181A1C),
            groupedCanvas = Color(0xFF181A1C),
            cardSurface = Color(0xFF1E2022),
            feedSurface = Color(0xFF181A1C),
            elevatedCardSurface = Color(0xFF26292C),
            subtleSurface = Color(0xFF26292C),
            tonalPill = Color(0xFF2E3236),
            onTonalPill = Color(0xFFD5D8DC),
            inkPrimary = Color(0xFFD5D8DC),
            inkBody = Color(0xFFD5D8DC),
            inkSecondary = Color(0xFF9AA0A8),
            inkTertiary = Color(0xFF777E87),
            hairline = Color(0x24D5D8DC)
        )
        else -> base
    }
}

internal fun computeImmersiveHorizontalInset(
    availableWidth: Dp,
    baseInset: Dp,
    style: ImmersiveReaderStyle
): Dp {
    if (!style.active) return baseInset
    if (style.widthMode == "full") return 0.dp
    val maxW = style.targetMaxWidth
    if (maxW == Dp.Unspecified || availableWidth <= maxW) return baseInset.coerceAtMost(12.dp)
    return maxOf(baseInset, (availableWidth - maxW) / 2f)
}

internal fun formatTopicMapShortDate(rawIsoOrText: String?): String {
    val clean = rawIsoOrText?.trim().orEmpty()
    if (clean.isEmpty()) return "—"
    if (clean.length >= 10 && clean[4] == '-' && clean[7] == '-') {
        return clean.substring(0, 10)
    }
    return clean
}

private fun formatReaderMetric(value: Int): String = when {
    value >= 10_000 -> String.format("%.1fw", value / 10_000.0)
    value >= 1_000 -> String.format("%.1fk", value / 1_000.0)
    else -> value.toString()
}

/**
 * Compact status bar shown at the top of the reader when Immersive Reader Mode is active (`LD-023`).
 */
@Composable
internal fun LindoImmersiveReaderActiveBar(
    style: ImmersiveReaderStyle,
    inFloatingGlass: Boolean,
    onOpenSettings: () -> Unit,
    onExitImmersive: () -> Unit
) {
    val palette = LocalPalette.current
    val shape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(16.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("immersive_reader_active_bar")
            .then(
                if (inFloatingGlass) {
                    Modifier.floatingGlass(palette, shape = shape).clip(shape)
                } else {
                    Modifier.background(palette.subtleSurface)
                }
            )
            .padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(LinDoIcons.BookOpen, null, Modifier.size(14.dp), tint = palette.brandGold)
        Text(
            text = "沉浸阅读",
            fontSize = 12.2.sp,
            fontWeight = FontWeight.SemiBold,
            color = palette.inkPrimary,
            modifier = Modifier.weight(1f)
        )
        Row(
            modifier = Modifier
                .testTag("immersive_reader_settings_trigger")
                .clip(CircleShape)
                .background(palette.cardSurface)
                .border(0.6.dp, palette.hairline, CircleShape)
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable(role = Role.Button, onClick = onOpenSettings)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text("Aa 排版", fontSize = 11.8.sp, fontWeight = FontWeight.Medium, color = palette.inkPrimary)
        }
        Row(
            modifier = Modifier
                .testTag("immersive_reader_exit_btn")
                .clip(CircleShape)
                .background(palette.activeChipBg)
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable(role = Role.Button, onClick = onExitImmersive)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("退出", fontSize = 11.8.sp, fontWeight = FontWeight.SemiBold, color = palette.activeChipText)
        }
    }
}

/**
 * Typography & eye-care paper customization dialog for Immersive Reader Mode (`LD-023`).
 */
@Composable
internal fun LindoImmersiveTypographySheet(
    onDismiss: () -> Unit,
    onExitImmersive: () -> Unit
) {
    val palette = LocalPalette.current
    val prefs = CommunityCustomization.preferences
    val cardShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(16.dp)
    val chipShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(9.dp)

    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .widthIn(max = 430.dp)
                .fillMaxWidth()
                .testTag("immersive_reader_settings_sheet")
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
                Icon(LinDoIcons.BookOpen, null, Modifier.size(17.dp), tint = palette.brandGold)
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "沉浸阅读排版",
                    fontSize = 15.2.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.inkPrimary,
                    modifier = Modifier.weight(1f)
                )
                IconButton(modifier = Modifier.size(28.dp), onClick = onDismiss) {
                    Icon(LinDoIcons.Close, "关闭排版面板", Modifier.size(15.dp), tint = palette.inkSecondary)
                }
            }

            // 1. 字体
            Text("字体", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.inkSecondary)
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("sans" to "无衬线", "serif" to "衬线阅读", "mono" to "等宽").forEach { (key, label) ->
                    val selected = prefs.readerFontFamily == key
                    ImmersiveOptionPill(
                        label = label,
                        selected = selected,
                        shape = chipShape,
                        modifier = Modifier.weight(1f).testTag("reader_font_family_$key"),
                        onClick = { CommunityCustomization.update(prefs.copy(readerFontFamily = key)) }
                    )
                }
            }

            // 2. 字号 (-2..6)
            Text("字号", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.inkSecondary)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                ImmersiveOptionPill(
                    label = "A-",
                    selected = false,
                    enabled = prefs.readerFontStep > -2,
                    shape = chipShape,
                    modifier = Modifier.weight(1f).testTag("reader_font_step_dec"),
                    onClick = {
                        CommunityCustomization.update(prefs.copy(readerFontStep = (prefs.readerFontStep - 1).coerceIn(-2, 6)))
                    }
                )
                val stepLabel = when {
                    prefs.readerFontStep == 0 -> "标准 (0)"
                    prefs.readerFontStep > 0 -> "+${prefs.readerFontStep}"
                    else -> "${prefs.readerFontStep}"
                }
                Box(
                    modifier = Modifier
                        .weight(1.2f)
                        .testTag("reader_font_step_value")
                        .padding(vertical = 6.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = stepLabel,
                        fontSize = 12.8.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.inkPrimary
                    )
                }
                ImmersiveOptionPill(
                    label = "A+",
                    selected = false,
                    enabled = prefs.readerFontStep < 6,
                    shape = chipShape,
                    modifier = Modifier.weight(1f).testTag("reader_font_step_inc"),
                    onClick = {
                        CommunityCustomization.update(prefs.copy(readerFontStep = (prefs.readerFontStep + 1).coerceIn(-2, 6)))
                    }
                )
            }

            // 3. 版心宽度
            Text("版心宽度", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.inkSecondary)
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "narrow" to "专注窄版",
                    "standard" to "标准",
                    "wide" to "宽版",
                    "full" to "全宽"
                ).forEach { (key, label) ->
                    ImmersiveOptionPill(
                        label = label,
                        selected = prefs.readerWidthMode == key,
                        shape = chipShape,
                        modifier = Modifier.weight(1f).testTag("reader_width_$key"),
                        onClick = { CommunityCustomization.update(prefs.copy(readerWidthMode = key)) }
                    )
                }
            }

            // 4. 护眼纸色
            Text("护眼纸色", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.inkSecondary)
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "theme" to "跟随主题",
                    "light" to "浅白纸",
                    "sepia" to "暖黄羊皮纸",
                    "dark" to "深灰夜间"
                ).forEach { (key, label) ->
                    ImmersiveOptionPill(
                        label = label,
                        selected = prefs.readerPaperMode == key,
                        shape = chipShape,
                        modifier = Modifier.weight(1f).testTag("reader_paper_$key"),
                        onClick = { CommunityCustomization.update(prefs.copy(readerPaperMode = key)) }
                    )
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(
                    modifier = Modifier.testTag("reader_sheet_exit_immersive_btn"),
                    onClick = {
                        onDismiss()
                        onExitImmersive()
                    }
                ) {
                    Text("退出沉浸阅读", fontSize = 12.8.sp, color = palette.inkTertiary)
                }
                Spacer(Modifier.width(8.dp))
                TextButton(onClick = onDismiss) {
                    Text("完成", fontSize = 12.8.sp, fontWeight = FontWeight.SemiBold, color = palette.activeChipText)
                }
            }
        }
    }
}

@Composable
private fun ImmersiveOptionPill(
    label: String,
    selected: Boolean,
    shape: androidx.compose.ui.graphics.Shape,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    val palette = LocalPalette.current
    Box(
        modifier = modifier
            .clip(shape)
            .background(if (selected) palette.activeChipBg else palette.subtleSurface)
            .border(
                width = if (selected) 1.dp else 0.5.dp,
                color = if (selected) palette.brandGold.copy(alpha = 0.65f) else palette.hairline,
                shape = shape
            )
            .then(if (enabled) Modifier.pointerHoverIcon(PointerIcon.Hand).clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 6.dp, vertical = 7.5.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            fontSize = 11.8.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = when {
                !enabled -> palette.inkTertiary.copy(alpha = 0.45f)
                selected -> palette.activeChipText
                else -> palette.inkPrimary
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

/**
 * `#1` 主帖下方话题概览卡 (`LindoTopicMapCard`, `LD-023`).
 * Zero extra HTTP requests — powered directly by `/t/{id}.json`'s `details.participants` & `details.links`.
 */
@Composable
internal fun LindoTopicMapCard(
    detail: TopicDetailModel,
    postCount: Int,
    enableAnimations: Boolean,
    onInspectUser: (String) -> Unit,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val topicMap: TopicMapInfo? = detail.topicMap
    val participants = topicMap?.participants.orEmpty()
    val links = topicMap?.links.orEmpty()
    if (postCount <= 1 && participants.isEmpty() && links.isEmpty()) return

    var linksExpanded by remember(detail.id) { mutableStateOf(false) }
    val cardShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(12.dp)
    val repliesCount = (postCount - 1).coerceAtLeast(0)
    val createdLabel = formatTopicMapShortDate(
        topicMap?.createdAt?.ifBlank { detail.posts.firstOrNull { it.postNumber == 1 }?.createdAtIso }
    )
    val lastReplyLabel = formatTopicMapShortDate(
        topicMap?.lastPostedAt?.ifBlank { detail.posts.lastOrNull()?.createdAtIso }
    )

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .testTag("lindo_topic_map_card")
            .clip(cardShape)
            .background(palette.subtleSurface.copy(alpha = if (palette.isDark) 0.62f else 0.72f))
            .border(0.6.dp, palette.hairline, cardShape)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        // 1. Key topic stats strip
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            TopicMapStatCell(label = "创建", value = createdLabel)
            TopicMapStatCell(label = "最后回复", value = lastReplyLabel)
            TopicMapStatCell(label = "回复", value = formatReaderMetric(repliesCount))
            TopicMapStatCell(label = "浏览", value = formatReaderMetric(detail.views))
            TopicMapStatCell(label = "获赞", value = formatReaderMetric(detail.likeCount))
            if ((topicMap?.participantCount ?: participants.size) > 0) {
                TopicMapStatCell(
                    label = "参与",
                    value = formatReaderMetric(maxOf(topicMap?.participantCount ?: 0, participants.size))
                )
            }
        }

        // 2. Top participant avatars with post-count badges
        if (participants.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                participants.take(12).forEach { p ->
                    Row(
                        modifier = Modifier
                            .testTag("topic_map_participant_${p.username}")
                            .clip(CircleShape)
                            .background(palette.cardSurface)
                            .border(0.5.dp, palette.hairline, CircleShape)
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable { onInspectUser(p.username) }
                            .padding(start = 3.dp, end = 7.dp, top = 2.5.dp, bottom = 2.5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        SmartAvatar(
                            username = p.username,
                            avatarTemplate = p.avatarUrl,
                            animatedAvatar = null,
                            size = 22.dp,
                            enableAnimations = enableAnimations
                        )
                        Text(
                            text = "${p.postCount}",
                            fontSize = 10.8.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = palette.inkSecondary,
                            maxLines = 1
                        )
                    }
                }
            }
        }

        // 3. Collapsible 热门链接 (N)
        if (links.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .testTag("topic_map_links_toggle")
                    .clip(RoundedCornerShape(6.dp))
                    .pointerHoverIcon(PointerIcon.Hand)
                    .clickable { linksExpanded = !linksExpanded }
                    .padding(vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Icon(LinDoIcons.Link, null, Modifier.size(12.5.dp), tint = palette.brandGold)
                Text(
                    text = "热门链接 (${links.size})",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.activeChipText
                )
                Icon(
                    imageVector = if (linksExpanded) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                    contentDescription = null,
                    modifier = Modifier.size(13.dp),
                    tint = palette.inkTertiary
                )
            }
            AnimatedVisibility(visible = linksExpanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("topic_map_links_list"),
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    links.take(15).forEach { link ->
                        TopicMapLinkRow(link = link, onOpenUrl = onOpenUrl)
                    }
                }
            }
        }
    }
}

@Composable
private fun TopicMapStatCell(label: String, value: String) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(text = value, fontSize = 12.2.sp, fontWeight = FontWeight.SemiBold, color = palette.inkPrimary, maxLines = 1)
        Text(text = label, fontSize = 10.6.sp, color = palette.inkTertiary, maxLines = 1)
    }
}

@Composable
private fun TopicMapLinkRow(link: TopicMapLink, onOpenUrl: (String) -> Unit) {
    val palette = LocalPalette.current
    val resolvedUrl = remember(link.url) { LinuxDoSiteRules.resolveUrl(link.url) }
    val displayTitle = link.title.ifBlank { link.url }
    val itemShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(7.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(itemShape)
            .background(palette.cardSurface)
            .border(0.5.dp, palette.hairline, itemShape)
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable { onOpenUrl(resolvedUrl) }
            .padding(horizontal = 9.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)
    ) {
        Icon(LinDoIcons.ExternalLink, null, Modifier.size(12.dp), tint = palette.inkTertiary)
        Column(Modifier.weight(1f)) {
            Text(
                text = displayTitle,
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = palette.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (link.domain.isNotBlank()) {
                Text(
                    text = link.domain,
                    fontSize = 10.6.sp,
                    color = palette.inkTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (link.clicks > 0) {
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(palette.subtleSurface)
                    .padding(horizontal = 6.5.dp, vertical = 1.5.dp)
            ) {
                Text(
                    text = formatReaderMetric(link.clicks),
                    fontSize = 10.8.sp,
                    color = palette.inkSecondary,
                    maxLines = 1
                )
            }
        }
    }
}

/**
 * Upward In-Place Parent Post Expander (`↩ @username #N`) for Linear Reply Stream (`flatPostStreamLayout == true`).
 *
 * Resolves from loaded `detail.posts` (`repliedPost`) with **0 HTTP requests** first;
 * if unloaded, fetches on demand via `LinuxDoRepository.fetchSinglePostByNumber` (`Discourse-Background: true`)
 * and renders an inline parent preview card directly ABOVE the current floor without jumping scroll position!
 */
@Composable
internal fun LinearParentPostExpanderSection(
    topicId: Int,
    currentPostNumber: Int,
    targetReplyFloorNum: Int,
    targetReplyUsername: String?,
    targetReplyDisplayName: String?,
    targetReplyAvatarTemplate: String,
    targetReplyAnimatedAvatar: String?,
    loadedParentPost: PostItemModel?,
    streamIds: List<Int>,
    enableAnimations: Boolean,
    onJumpToFloorNumber: (Int) -> Unit,
    onOpenWebUrl: (String) -> Unit
) {
    val palette = LocalPalette.current
    var expanded by remember(topicId, currentPostNumber, targetReplyFloorNum) { mutableStateOf(false) }
    var fetchedParent by remember(topicId, targetReplyFloorNum, loadedParentPost) {
        mutableStateOf(loadedParentPost)
    }
    var loadingRemote by remember(topicId, targetReplyFloorNum) { mutableStateOf(false) }

    LaunchedEffect(loadedParentPost) {
        if (loadedParentPost != null) {
            fetchedParent = loadedParentPost
        }
    }

    LaunchedEffect(expanded, topicId, targetReplyFloorNum, loadedParentPost) {
        if (expanded && fetchedParent == null && topicId > 0) {
            loadingRemote = true
            fetchedParent = LinuxDoRepository.fetchSinglePostByNumber(
                topicId = topicId,
                postNumber = targetReplyFloorNum,
                streamIds = streamIds
            )
            loadingRemote = false
        }
    }

    val effectiveParent = loadedParentPost ?: fetchedParent
    val badgeHandle = targetReplyUsername?.takeIf { it.isNotBlank() }
        ?: effectiveParent?.username?.takeIf { it.isNotBlank() }
        ?: targetReplyDisplayName?.takeIf { it.isNotBlank() }
        ?: "楼层"
    val cardShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(10.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Row(
            modifier = Modifier
                .testTag("linear_parent_reply_badge_$currentPostNumber")
                .clip(CircleShape)
                .background(if (expanded) palette.activeChipBg else palette.subtleSurface)
                .border(
                    width = 0.6.dp,
                    color = if (expanded) palette.brandGold.copy(alpha = 0.55f) else palette.hairline,
                    shape = CircleShape
                )
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { expanded = !expanded }
                .padding(horizontal = 9.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.5.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Reply,
                contentDescription = null,
                modifier = Modifier.size(12.dp),
                tint = if (expanded) palette.brandGold else palette.inkTertiary
            )
            Text(
                text = "↩ @$badgeHandle #$targetReplyFloorNum",
                fontSize = 11.8.sp,
                fontWeight = FontWeight.Medium,
                color = if (expanded) palette.activeChipText else palette.inkSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Icon(
                imageVector = if (expanded) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                contentDescription = if (expanded) "收起父楼预览" else "展开父楼预览",
                modifier = Modifier.size(12.5.dp),
                tint = if (expanded) palette.brandGold else palette.inkTertiary
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("linear_parent_preview_card_$currentPostNumber")
                    .clip(cardShape)
                    .background(palette.subtleSurface.copy(alpha = if (palette.isDark) 0.72f else 0.85f))
                    .border(0.7.dp, palette.hairline, cardShape)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                val pUsername = effectiveParent?.username?.takeIf { it.isNotBlank() } ?: badgeHandle
                val pDisplay = effectiveParent?.displayName?.takeIf { it.isNotBlank() }
                    ?: targetReplyDisplayName?.takeIf { it.isNotBlank() }
                    ?: pUsername
                val pAvatar = effectiveParent?.avatarTemplate?.takeIf { it.isNotBlank() }
                    ?: targetReplyAvatarTemplate
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    SmartAvatar(
                        username = pUsername,
                        avatarTemplate = pAvatar,
                        animatedAvatar = effectiveParent?.animatedAvatar ?: targetReplyAnimatedAvatar,
                        size = 24.dp,
                        enableAnimations = enableAnimations
                    )
                    Text(
                        text = "$pDisplay · #$targetReplyFloorNum",
                        fontSize = 12.4.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.inkPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Row(
                        modifier = Modifier
                            .testTag("linear_parent_jump_btn_$currentPostNumber")
                            .clip(CircleShape)
                            .background(palette.cardSurface)
                            .border(0.5.dp, palette.hairline, CircleShape)
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable { onJumpToFloorNumber(targetReplyFloorNum) }
                            .padding(horizontal = 8.5.dp, vertical = 3.5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Text(
                            text = "定位至 #$targetReplyFloorNum 楼",
                            fontSize = 11.2.sp,
                            fontWeight = FontWeight.Medium,
                            color = palette.activeChipText,
                            maxLines = 1
                        )
                    }
                }

                when {
                    loadingRemote && effectiveParent == null -> {
                        Text("正在加载父楼内容…", fontSize = 12.5.sp, color = palette.inkTertiary)
                    }
                    effectiveParent != null && effectiveParent.cookedHtml.isNotBlank() -> {
                        val astNodes by produceState(
                            initialValue = DiscourseAstParser.getCached(effectiveParent.id, effectiveParent.cookedHtml).orEmpty(),
                            key1 = effectiveParent.id,
                            key2 = effectiveParent.cookedHtml
                        ) {
                            if (value.isEmpty()) {
                                value = withContext(Dispatchers.Default) {
                                    DiscourseAstParser.parseOrGetCached(effectiveParent.id, effectiveParent.cookedHtml)
                                }
                            }
                        }
                        PostRichContent(
                            nodes = astNodes,
                            palette = palette,
                            onOpenLink = onOpenWebUrl,
                            originalUrl = "https://linux.do/t/topic/$topicId/$targetReplyFloorNum",
                            postId = effectiveParent.id,
                            onJumpToFloorNumber = onJumpToFloorNumber
                        )
                    }
                    else -> {
                        Text("暂无法获取 #$targetReplyFloorNum 楼详情，可点击右上角直接跳转", fontSize = 12.2.sp, color = palette.inkTertiary)
                    }
                }
            }
        }
    }
}

/**
 * Wide-Screen Mini Timeline indicator (`>= 820.dp`) alongside floor scrubber when `flatPostStreamLayout` is enabled (`LD-023`).
 */
@Composable
internal fun LindoReaderMiniTimelinePill(
    createdAtText: String,
    currentFloor: Int,
    totalFloorCount: Int,
    lastPostedAtText: String,
    inFloatingGlass: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val startLabel = formatTopicMapShortDate(createdAtText)
    val endLabel = formatTopicMapShortDate(lastPostedAtText)
    Row(
        modifier = modifier
            .height(34.dp)
            .testTag("reader_mini_timeline")
            .then(
                if (inFloatingGlass) {
                    Modifier.floatingGlass(palette, CircleShape)
                } else {
                    Modifier
                        .background(palette.subtleSurface, CircleShape)
                        .border(0.5.dp, palette.hairline, CircleShape)
                }
            )
            .clip(CircleShape)
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Text(text = startLabel, fontSize = 11.sp, color = palette.inkTertiary, maxLines = 1, softWrap = false)
        Text(text = "—", fontSize = 10.5.sp, color = palette.inkTertiary.copy(alpha = 0.65f), maxLines = 1)
        Text(
            text = "$currentFloor/$totalFloorCount",
            fontSize = 11.2.sp,
            fontWeight = FontWeight.SemiBold,
            color = palette.inkSecondary,
            maxLines = 1,
            softWrap = false
        )
        Text(text = "—", fontSize = 10.5.sp, color = palette.inkTertiary.copy(alpha = 0.65f), maxLines = 1)
        Text(text = endLabel, fontSize = 11.sp, color = palette.inkTertiary, maxLines = 1, softWrap = false)
    }
}

/**
 * Standalone compact pill `↓ 直达评论` (`LD-072`) shown when viewing `#1` on a multi-post topic.
 */
@Composable
internal fun JumpToFirstCommentPill(
    enabled: Boolean,
    inFloatingGlass: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    Row(
        modifier = modifier
            .height(34.dp)
            .testTag("jump_to_first_comment_pill")
            .then(
                if (inFloatingGlass) {
                    Modifier.floatingGlass(palette, CircleShape)
                } else {
                    Modifier
                        .background(palette.subtleSurface, CircleShape)
                        .border(0.6.dp, palette.hairline, CircleShape)
                }
            )
            .clip(CircleShape)
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Text(
            text = "↓ 直达评论",
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = palette.activeChipText,
            maxLines = 1,
            softWrap = false
        )
    }
}

/**
 * Extracted secondary strips for `CommunityTopicReaderPane` (top `⋯` strip including `沉浸阅读` & `导出`,
 * immersive active bar, in-topic find bar, and inline status banners) to reduce `CommunityTopicReaderPane`
 * bytecode well below `57,000 B`!
 */
@Composable
internal fun TopicReaderSecondaryStripsSection(
    topicId: Int,
    inFloatingGlass: Boolean,
    openTopicsBar: (@Composable (Int?) -> Unit)?,
    showTopMoreMenu: Boolean,
    onDismissTopMoreMenu: () -> Unit,
    canQuickEditMainPost: Boolean,
    loadingOpEdit: Boolean,
    onQuickEditMainPost: () -> Unit,
    isPrivateMessage: Boolean,
    isPrivateMessageArchived: Boolean,
    isAuthorized: Boolean,
    pmArchiveBusy: Boolean,
    onToggleArchivePm: () -> Unit,
    onlyOpFilter: Boolean,
    onToggleOnlyOpMode: () -> Unit,
    notificationLevel: TopicNotificationLevel,
    onOpenNotificationLevel: () -> Unit,
    copiedShareLink: Boolean,
    onCopyShareLink: () -> Unit,
    onOpenOriginalWeb: () -> Unit,
    firstPostHtml: String,
    onOpenTopicToc: () -> Unit,
    showInTopicFind: Boolean,
    onToggleInTopicFind: () -> Unit,
    immersiveStyle: ImmersiveReaderStyle,
    onToggleImmersiveReader: () -> Unit,
    onOpenImmersiveSettings: () -> Unit,
    canExportTopic: Boolean,
    onOpenExportSheet: () -> Unit,
    posts: List<PostItemModel>,
    inTopicFindField: TextFieldValue,
    onInTopicFindFieldChange: (TextFieldValue) -> Unit,
    debouncedInTopicFindQuery: String,
    onCloseInTopicFind: () -> Unit,
    onJumpToFloor: (Int) -> Unit,
    readerNeedsSiteVerify: Boolean,
    onOpenSiteVerify: () -> Unit,
    showRemoveBookmark: Boolean,
    bookmarkError: String?,
    readerActionNotice: String?,
    navigationError: String?,
    onRetryFloorJump: () -> Unit,
    filterError: String?,
    onRetryReaderFilter: () -> Unit
) {
    val palette = LocalPalette.current
    val requestGuestLogin = LocalRequestGuestLogin.current
    openTopicsBar?.invoke(topicId)
    val stripGlassShape = RoundedCornerShape(18.dp)

    if (immersiveStyle.active) {
        LindoImmersiveReaderActiveBar(
            style = immersiveStyle,
            inFloatingGlass = inFloatingGlass,
            onOpenSettings = onOpenImmersiveSettings,
            onExitImmersive = onToggleImmersiveReader
        )
    }

    AnimatedVisibility(visible = showTopMoreMenu) {
        TopicReaderMoreMenuRow(
            inFloatingGlass = inFloatingGlass,
            stripGlassShape = stripGlassShape,
            canQuickEditMainPost = canQuickEditMainPost,
            loadingOpEdit = loadingOpEdit,
            onQuickEditMainPost = {
                onDismissTopMoreMenu()
                onQuickEditMainPost()
            },
            isPrivateMessage = isPrivateMessage,
            isPrivateMessageArchived = isPrivateMessageArchived,
            isAuthorized = isAuthorized,
            pmArchiveBusy = pmArchiveBusy,
            onToggleArchivePm = {
                onDismissTopMoreMenu()
                onToggleArchivePm()
            },
            onlyOpFilter = onlyOpFilter,
            onToggleOnlyOpMode = {
                onDismissTopMoreMenu()
                onToggleOnlyOpMode()
            },
            notificationLevel = notificationLevel,
            onOpenNotificationLevel = {
                onDismissTopMoreMenu()
                if (!UserApiKeyAuthManager.isAuthorized()) {
                    requestGuestLogin?.invoke(
                        GuestGateScenario.SUBSCRIBE_TOPIC.titleCopy.text,
                        GuestGateScenario.SUBSCRIBE_TOPIC.subtitleCopy.text
                    )
                } else {
                    onOpenNotificationLevel()
                }
            },
            copiedShareLink = copiedShareLink,
            onCopyShareLink = onCopyShareLink,
            onOpenOriginalWeb = {
                onDismissTopMoreMenu()
                onOpenOriginalWeb()
            },
            firstPostHtml = firstPostHtml,
            onOpenTopicToc = {
                onDismissTopMoreMenu()
                onOpenTopicToc()
            },
            showInTopicFind = showInTopicFind,
            onToggleInTopicFind = {
                onDismissTopMoreMenu()
                onToggleInTopicFind()
            },
            immersiveActive = immersiveStyle.active,
            onToggleImmersiveReader = {
                onDismissTopMoreMenu()
                onToggleImmersiveReader()
            },
            canExportTopic = canExportTopic,
            onOpenExportSheet = {
                onDismissTopMoreMenu()
                onOpenExportSheet()
            }
        )
    }

    AnimatedVisibility(visible = showInTopicFind) {
        TopicReaderInTopicFindRow(
            inFloatingGlass = inFloatingGlass,
            stripGlassShape = stripGlassShape,
            posts = posts,
            showInTopicFind = showInTopicFind,
            inTopicFindField = inTopicFindField,
            onInTopicFindFieldChange = onInTopicFindFieldChange,
            debouncedInTopicFindQuery = debouncedInTopicFindQuery,
            onJumpToFloor = onJumpToFloor,
            onClose = onCloseInTopicFind
        )
    }

    if (!inFloatingGlass) {
        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
    }

    if (readerNeedsSiteVerify) {
        VerificationInlineStatus(
            onVerify = onOpenSiteVerify,
            forSubmission = false,
            modifier = if (inFloatingGlass) {
                Modifier
                    .fillMaxWidth()
                    .floatingGlass(palette, shape = stripGlassShape)
                    .clip(stripGlassShape)
                    .padding(horizontal = 14.dp)
            } else {
                Modifier
                    .background(palette.cardSurface)
                    .padding(horizontal = 16.dp)
            }
        )
        if (!inFloatingGlass) {
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
        }
    }

    if (!showRemoveBookmark) bookmarkError?.let { msg ->
        if (inFloatingGlass) {
            Box(Modifier.fillMaxWidth().floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)) {
                LinDoFeedbackRow(msg, LinDoMascotState.NetworkError)
            }
        } else {
            LinDoFeedbackRow(msg, LinDoMascotState.NetworkError)
        }
    }

    AnimatedVisibility(visible = readerActionNotice != null) {
        val solvedGreen = if (palette.isDark) Color(0xFF34D399) else Color(0xFF059669)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    if (inFloatingGlass) {
                        Modifier.floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)
                    } else {
                        Modifier.background(solvedGreen.copy(alpha = if (palette.isDark) 0.14f else 0.09f))
                    }
                )
                .padding(horizontal = 16.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(LinDoIcons.Check, null, Modifier.size(14.dp), tint = solvedGreen)
            Text(
                text = readerActionNotice.orEmpty(),
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = solvedGreen
            )
        }
    }

    navigationError?.let { message ->
        if (inFloatingGlass) {
            Box(Modifier.fillMaxWidth().floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)) {
                LinDoLoadFailure(message, onRetryFloorJump)
            }
        } else {
            LinDoLoadFailure(message, onRetryFloorJump)
        }
    }

    filterError?.let { message ->
        if (inFloatingGlass) {
            Box(Modifier.fillMaxWidth().floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)) {
                LinDoLoadFailure(message, onRetryReaderFilter)
            }
        } else {
            LinDoLoadFailure(message, onRetryReaderFilter)
        }
    }
}

@Composable
private fun TopicReaderMoreMenuRow(
    inFloatingGlass: Boolean,
    stripGlassShape: RoundedCornerShape,
    canQuickEditMainPost: Boolean,
    loadingOpEdit: Boolean,
    onQuickEditMainPost: () -> Unit,
    isPrivateMessage: Boolean,
    isPrivateMessageArchived: Boolean,
    isAuthorized: Boolean,
    pmArchiveBusy: Boolean,
    onToggleArchivePm: () -> Unit,
    onlyOpFilter: Boolean,
    onToggleOnlyOpMode: () -> Unit,
    notificationLevel: TopicNotificationLevel,
    onOpenNotificationLevel: () -> Unit,
    copiedShareLink: Boolean,
    onCopyShareLink: () -> Unit,
    onOpenOriginalWeb: () -> Unit,
    firstPostHtml: String,
    onOpenTopicToc: () -> Unit,
    showInTopicFind: Boolean,
    onToggleInTopicFind: () -> Unit,
    immersiveActive: Boolean,
    onToggleImmersiveReader: () -> Unit,
    canExportTopic: Boolean,
    onOpenExportSheet: () -> Unit
) {
    val palette = LocalPalette.current
    val moreActionChipMod = Modifier.pointerHoverIcon(PointerIcon.Hand)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (inFloatingGlass) {
                    Modifier.floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)
                } else {
                    Modifier.background(palette.subtleSurface)
                }
            )
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(18.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (canQuickEditMainPost) {
            Row(
                modifier = moreActionChipMod
                    .testTag("op_quick_edit_menu_action")
                    .clickable(enabled = !loadingOpEdit, onClick = onQuickEditMainPost)
                    .padding(horizontal = 5.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(LinDoIcons.Edit, null, Modifier.size(14.dp), tint = palette.brandGold)
                Text(
                    text = if (loadingOpEdit) "加载主贴…" else "编辑主贴",
                    fontSize = 12.2.sp,
                    fontWeight = FontWeight.Medium,
                    color = palette.brandGold
                )
            }
        }
        if (isPrivateMessage && isAuthorized) {
            Row(
                modifier = moreActionChipMod
                    .testTag("pm_archive_toggle_action")
                    .clickable(enabled = !pmArchiveBusy, onClick = onToggleArchivePm)
                    .padding(horizontal = 5.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(
                    imageVector = if (isPrivateMessageArchived) LinDoIcons.Inbox else LinDoIcons.Archive,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = if (isPrivateMessageArchived) palette.brandGold else palette.inkSecondary
                )
                Text(
                    text = if (isPrivateMessageArchived) "移回收件箱" else "归档私信",
                    fontSize = 12.2.sp,
                    fontWeight = FontWeight.Medium,
                    color = if (isPrivateMessageArchived) palette.brandGold else palette.inkPrimary
                )
            }
        }

        // LD-023: 沉浸阅读
        Row(
            modifier = moreActionChipMod
                .testTag("immersive_reader_trigger")
                .clickable(onClick = onToggleImmersiveReader)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.BookOpen,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (immersiveActive) palette.brandGold else palette.inkSecondary
            )
            Text(
                text = if (immersiveActive) "退出沉浸" else "沉浸阅读",
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = if (immersiveActive) palette.brandGold else palette.inkPrimary
            )
        }

        // LD-025: 导出 (Markdown / PDF)
        if (canExportTopic) {
            Row(
                modifier = moreActionChipMod
                    .testTag("topic_export_trigger")
                    .clickable(onClick = onOpenExportSheet)
                    .padding(horizontal = 5.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(
                    imageVector = LinDoIcons.Download,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = palette.inkSecondary
                )
                Text(
                    text = "导出",
                    fontSize = 12.2.sp,
                    fontWeight = FontWeight.Medium,
                    color = palette.inkPrimary
                )
            }
        }

        Row(
            modifier = moreActionChipMod
                .clickable(onClick = onToggleOnlyOpMode)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.User,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (onlyOpFilter) palette.brandGold else palette.inkSecondary
            )
            Text(
                text = if (onlyOpFilter) LinDoReaderCopy.VIEW_ALL_FLOORS.text else LinDoReaderCopy.OP_ONLY_MODE.text,
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = if (onlyOpFilter) palette.brandGold else palette.inkPrimary
            )
        }

        Row(
            modifier = moreActionChipMod
                .testTag("topic_notification_level_trigger")
                .clickable(onClick = onOpenNotificationLevel)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            val isElevated = notificationLevel == TopicNotificationLevel.WATCHING ||
                notificationLevel == TopicNotificationLevel.TRACKING
            Icon(
                imageVector = if (notificationLevel == TopicNotificationLevel.WATCHING) LinDoIcons.BellSelected else LinDoIcons.Bell,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (isElevated) palette.brandGold else palette.inkSecondary
            )
            Text(
                text = notificationLevel.menuLabel.text,
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = if (isElevated) palette.brandGold else palette.inkPrimary
            )
        }

        Row(
            modifier = moreActionChipMod
                .clickable(onClick = onCopyShareLink)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Link,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (copiedShareLink) palette.brandGold else palette.inkSecondary
            )
            Text(
                text = if (copiedShareLink) LinDoReaderCopy.LINK_COPIED.text else LinDoReaderCopy.COPY_LINK.text,
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = if (copiedShareLink) palette.brandGold else palette.inkPrimary
            )
        }

        Row(
            modifier = moreActionChipMod
                .clickable(onClick = onOpenOriginalWeb)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(LinDoIcons.Globe, null, Modifier.size(14.dp), tint = palette.inkSecondary)
            Text(
                text = LinDoReaderCopy.ORIGINAL_WEB_POST.text,
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = palette.inkPrimary
            )
        }

        val firstPostTocHeadings = remember(firstPostHtml) {
            extractTopicTocHeadings(firstPostHtml)
        }
        if (firstPostTocHeadings.size >= 3) {
            Row(
                modifier = moreActionChipMod
                    .testTag("topic_toc_trigger")
                    .clickable(onClick = onOpenTopicToc)
                    .padding(horizontal = 5.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(LinDoIcons.FileText, null, Modifier.size(14.dp), tint = palette.inkSecondary)
                Text("目录", fontSize = 12.2.sp, fontWeight = FontWeight.Medium, color = palette.inkPrimary)
            }
        }

        Row(
            modifier = moreActionChipMod
                .testTag("in_topic_find_trigger")
                .clickable(onClick = onToggleInTopicFind)
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Search,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (showInTopicFind) palette.brandGold else palette.inkSecondary
            )
            Text(
                text = "帖内搜索",
                fontSize = 12.2.sp,
                fontWeight = FontWeight.Medium,
                color = if (showInTopicFind) palette.brandGold else palette.inkPrimary
            )
        }
    }
}

@Composable
private fun TopicReaderInTopicFindRow(
    inFloatingGlass: Boolean,
    stripGlassShape: RoundedCornerShape,
    posts: List<PostItemModel>,
    showInTopicFind: Boolean,
    inTopicFindField: TextFieldValue,
    onInTopicFindFieldChange: (TextFieldValue) -> Unit,
    debouncedInTopicFindQuery: String,
    onJumpToFloor: (Int) -> Unit,
    onClose: () -> Unit
) {
    val palette = LocalPalette.current
    val plainPostsByNumber by produceState<List<Pair<Int, String>>>(
        initialValue = emptyList(),
        key1 = posts,
        key2 = showInTopicFind
    ) {
        value = if (!showInTopicFind) {
            emptyList()
        } else {
            withContext(Dispatchers.Default) {
                posts.map { p ->
                    p.postNumber to "${postPreviewText(p.cookedHtml)} ${p.username} ${p.displayName.orEmpty()}"
                }
            }
        }
    }
    val activeFindQuery = debouncedInTopicFindQuery.trim()
    val matchedFloors = remember(activeFindQuery, plainPostsByNumber) {
        if (activeFindQuery.isEmpty()) emptyList()
        else plainPostsByNumber.filter { (_, plain) ->
            plain.contains(activeFindQuery, ignoreCase = true)
        }.map { it.first }
    }
    var matchCursor by remember(activeFindQuery, matchedFloors.size) { mutableIntStateOf(0) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (inFloatingGlass) {
                    Modifier.floatingGlass(palette, shape = stripGlassShape).clip(stripGlassShape)
                } else {
                    Modifier.background(palette.subtleSurface)
                }
            )
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Icon(LinDoIcons.Search, null, Modifier.size(14.dp), tint = palette.inkTertiary)
        BasicTextField(
            value = inTopicFindField,
            onValueChange = onInTopicFindFieldChange,
            singleLine = true,
            textStyle = TextStyle(color = palette.inkPrimary, fontSize = 13.sp),
            cursorBrush = SolidColor(palette.brandGold),
            modifier = Modifier.weight(1f).testTag("in_topic_find_input"),
            decorationBox = { inner ->
                if (inTopicFindField.text.isEmpty()) {
                    Text("在当前已加载楼层中搜索关键词…", color = palette.inkTertiary, fontSize = 12.5.sp)
                }
                inner()
            }
        )
        if (activeFindQuery.isNotEmpty()) {
            Text(
                text = if (matchedFloors.isEmpty()) "0" else "${matchCursor + 1}/${matchedFloors.size}",
                fontSize = 11.5.sp,
                color = palette.inkTertiary,
                modifier = Modifier.testTag("in_topic_find_counter")
            )
            if (matchedFloors.isNotEmpty()) {
                TextButton(
                    modifier = Modifier.testTag("in_topic_find_prev"),
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                    onClick = {
                        val prevIdx = if (matchCursor - 1 < 0) matchedFloors.lastIndex else matchCursor - 1
                        matchCursor = prevIdx
                        onJumpToFloor(matchedFloors[prevIdx])
                    }
                ) { Text("上一处", fontSize = 12.sp, color = palette.activeChipText) }
                TextButton(
                    modifier = Modifier.testTag("in_topic_find_next"),
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                    onClick = {
                        val nextIdx = (matchCursor + 1) % matchedFloors.size
                        matchCursor = nextIdx
                        onJumpToFloor(matchedFloors[nextIdx])
                    }
                ) { Text("下一处", fontSize = 12.sp, color = palette.activeChipText) }
            }
        }
        IconButton(modifier = Modifier.size(28.dp), onClick = onClose) {
            Icon(LinDoIcons.Close, "关闭帖内搜索", Modifier.size(15.dp), tint = palette.inkSecondary)
        }
    }
}

/**
 * Extracted `#1` floor extras (`LindoTopicMapCard` + Private Message participants + Replies filter bar)
 * to keep `CommunityTopicReaderPane`'s JVM bytecode lean.
 */
@Composable
internal fun TopicReaderFirstFloorExtrasSection(
    detail: TopicDetailModel?,
    postCount: Int,
    isAuthorized: Boolean,
    enableAnimations: Boolean,
    filterMode: TopicRepliesFilterMode,
    changingReaderFilter: Boolean,
    fetchingJumpWindow: Boolean,
    isLoadingMorePosts: Boolean,
    onInspectUser: (String) -> Unit,
    onOpenUrl: (String) -> Unit,
    onRemovePmUser: (TopicUser) -> Unit,
    onInvitePmUser: () -> Unit,
    onSelectFilterMode: (TopicRepliesFilterMode) -> Unit
) {
    val palette = LocalPalette.current
    val onlyOpFilter = filterMode == TopicRepliesFilterMode.ONLY_OP
    val summaryFilter = filterMode == TopicRepliesFilterMode.SUMMARY

    if (detail != null && detail.archetype != "private_message") {
        LindoTopicMapCard(
            detail = detail,
            postCount = postCount,
            enableAnimations = enableAnimations,
            onInspectUser = onInspectUser,
            onOpenUrl = onOpenUrl
        )
    }

    if (detail?.archetype == "private_message" &&
        (detail.allowedUsers.isNotEmpty() || (detail.canInviteTo && isAuthorized))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text("参与者：", fontSize = 11.5.sp, color = palette.inkTertiary)
            detail.allowedUsers.forEach { member ->
                val canRemoveThisMember = detail.canRemoveAllowedUsers && isAuthorized && detail.allowedUsers.size > 1
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(palette.subtleSurface)
                        .border(0.5.dp, palette.hairline, CircleShape)
                        .padding(start = 8.dp, end = if (canRemoveThisMember) 4.dp else 8.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable { onInspectUser(member.username) },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        SmartAvatar(username = member.username, avatarTemplate = member.avatarTemplate, animatedAvatar = member.animatedAvatar, size = 16.dp, enableAnimations = false)
                        Text(member.name?.takeIf { it.isNotBlank() } ?: member.username, fontSize = 11.5.sp, color = palette.inkSecondary)
                    }
                    if (canRemoveThisMember) {
                        Box(
                            modifier = Modifier
                                .size(18.dp)
                                .clip(CircleShape)
                                .testTag("pm_remove_user_${member.username}")
                                .pointerHoverIcon(PointerIcon.Hand)
                                .clickable(onClickLabel = "移除 @${member.username}") { onRemovePmUser(member) },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(LinDoIcons.Close, "移除 @${member.username}", Modifier.size(11.dp), tint = palette.inkTertiary)
                        }
                    }
                }
            }
            if (detail.canInviteTo && isAuthorized) {
                Row(
                    modifier = Modifier
                        .testTag("pm_invite_button")
                        .clip(CircleShape)
                        .background(palette.activeChipBg)
                        .border(0.6.dp, palette.activeChipText.copy(alpha = 0.25f), CircleShape)
                        .pointerHoverIcon(PointerIcon.Hand)
                        .clickable(onClick = onInvitePmUser)
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(LinDoIcons.Plus, null, Modifier.size(12.dp), tint = palette.activeChipText)
                    Text("邀请", fontSize = 11.5.sp, fontWeight = FontWeight.Medium, color = palette.activeChipText)
                }
            }
        }
    }

    if (postCount > 1 || onlyOpFilter || summaryFilter) {
        val filterBarInfo = remember(detail, filterMode, postCount) {
            TopicFilterTransition.describeFilterBar(detail, filterMode, postCount)
        }
        val showSummaryBtn = detail?.hasSummary == true || summaryFilter
        val switchEnabled = !changingReaderFilter && !fetchingJumpWindow && !isLoadingMorePosts
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(filterBarInfo.label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = palette.inkPrimary)
                if (changingReaderFilter) {
                    Text(LinDoCommonCopy.SWITCHING.text, fontSize = 11.5.sp, color = palette.inkTertiary)
                }
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(palette.subtleSurface)
                    .padding(2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                ReaderFilterTabChip(
                    label = LinDoReaderCopy.ALL_REPLIES_TAB.text,
                    selected = filterMode == TopicRepliesFilterMode.ALL,
                    enabled = switchEnabled,
                    onClick = { onSelectFilterMode(TopicRepliesFilterMode.ALL) }
                )
                if (showSummaryBtn) {
                    ReaderFilterTabChip(
                        label = LinDoReaderCopy.HOT_REPLIES_MODE.text,
                        selected = filterMode == TopicRepliesFilterMode.SUMMARY,
                        enabled = switchEnabled,
                        onClick = { onSelectFilterMode(TopicRepliesFilterMode.SUMMARY) }
                    )
                }
                ReaderFilterTabChip(
                    label = LinDoReaderCopy.OP_ONLY_MODE.text,
                    selected = filterMode == TopicRepliesFilterMode.ONLY_OP,
                    enabled = switchEnabled,
                    onClick = { onSelectFilterMode(TopicRepliesFilterMode.ONLY_OP) }
                )
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
    } else {
        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
    }
}

@Composable
private fun ReaderFilterTabChip(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit
) {
    val palette = LocalPalette.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(if (selected) palette.canvas else Color.Transparent)
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 9.dp, vertical = 4.dp)
    ) {
        Text(
            text = label,
            fontSize = 11.8.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) palette.activeChipText else palette.inkTertiary
        )
    }
}
