package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.ui.components.LinDoIcons
import java.time.LocalDate
import java.time.format.DateTimeFormatter

internal enum class CustomTopSortOrder(val apiOrder: String, val label: String) {
    LIKES("likes", "按赞数"),
    VIEWS("views", "按浏览量"),
    POSTS("posts", "按回复数")
}

@Immutable
internal data class CustomTopRangeConfig(
    val afterDate: String,
    val beforeDate: String,
    val orderBy: CustomTopSortOrder = CustomTopSortOrder.LIKES
) {
    companion object {
        fun defaultLast30Days(today: LocalDate = LocalDate.now()): CustomTopRangeConfig {
            val fmt = DateTimeFormatter.ISO_LOCAL_DATE
            return CustomTopRangeConfig(
                afterDate = today.minusDays(30).format(fmt),
                beforeDate = today.format(fmt),
                orderBy = CustomTopSortOrder.LIKES
            )
        }
    }
}

private val customIsoDateRegex = Regex("""^\d{4}-\d{2}-\d{2}$""")

internal fun parseValidIsoLocalDate(raw: String): LocalDate? {
    val clean = raw.trim()
    if (!customIsoDateRegex.matches(clean)) return null
    return runCatching { LocalDate.parse(clean, DateTimeFormatter.ISO_LOCAL_DATE) }.getOrNull()
}

internal fun stepIsoDateString(raw: String, deltaDays: Long): String {
    val base = parseValidIsoLocalDate(raw) ?: LocalDate.now()
    return base.plusDays(deltaDays).format(DateTimeFormatter.ISO_LOCAL_DATE)
}

/**
 * Standalone Lindo Custom Date-Range & Sort Panel for `TopPeriodFilter.CUSTOM` (`LD-091` / `#19`).
 *
 * Fires **0 network requests** while editing dates, presets, or sort pills;
 * dispatches `onApply` strictly when the explicit `应用` button is tapped!
 */
@Composable
internal fun CustomTopRangeBar(
    committedConfig: CustomTopRangeConfig?,
    isAuthorized: Boolean,
    isLoading: Boolean,
    onApply: (CustomTopRangeConfig) -> Unit,
    onRequireLogin: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val initial = remember { committedConfig ?: CustomTopRangeConfig.defaultLast30Days() }

    var draftAfter by remember(committedConfig) { mutableStateOf(committedConfig?.afterDate ?: initial.afterDate) }
    var draftBefore by remember(committedConfig) { mutableStateOf(committedConfig?.beforeDate ?: initial.beforeDate) }
    var draftOrder by remember(committedConfig) { mutableStateOf(committedConfig?.orderBy ?: initial.orderBy) }
    var validationError by remember { mutableStateOf<String?>(null) }

    val panelShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(12.dp)
    val chipShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(7.dp)

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("custom_top_range_panel")
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(panelShape)
            .background(palette.subtleSurface)
            .border(0.6.dp, palette.hairline, panelShape)
            .padding(horizontal = 11.dp, vertical = 9.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (!isAuthorized) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(LinDoIcons.Lock, null, Modifier.size(14.dp), tint = palette.inkTertiary)
                Text(
                    text = "自定义日期区间热榜需登录社区账号后查询",
                    fontSize = 12.2.sp,
                    color = palette.inkSecondary,
                    modifier = Modifier.weight(1f)
                )
                Box(
                    modifier = Modifier
                        .testTag("custom_top_guest_login_btn")
                        .clip(CircleShape)
                        .background(palette.publishBtnBg)
                        .pointerHoverIcon(PointerIcon.Hand)
                        .clickable(onClick = onRequireLogin)
                        .padding(horizontal = 12.dp, vertical = 5.dp)
                ) {
                    Text(
                        text = "去登录",
                        fontSize = 11.8.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.publishBtnContent
                    )
                }
            }
            return@Column
        }

        // Row 1: Date range inputs + quick presets (0 requests until 应用!)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(LinDoIcons.Calendar, null, Modifier.size(13.5.dp), tint = palette.inkSecondary)
            CustomIsoDateInputChip(
                label = "起",
                value = draftAfter,
                inputTag = "custom_top_after_input",
                decTag = "custom_top_after_dec",
                incTag = "custom_top_after_inc",
                onValueChange = {
                    draftAfter = it
                    validationError = null
                }
            )
            Text("—", fontSize = 11.5.sp, color = palette.inkTertiary)
            CustomIsoDateInputChip(
                label = "止",
                value = draftBefore,
                inputTag = "custom_top_before_input",
                decTag = "custom_top_before_dec",
                incTag = "custom_top_before_inc",
                onValueChange = {
                    draftBefore = it
                    validationError = null
                }
            )

            listOf(7L to "近7天", 30L to "近30天", 90L to "近90天").forEach { (days, presetLabel) ->
                Box(
                    modifier = Modifier
                        .testTag("custom_top_preset_${days}d")
                        .clip(chipShape)
                        .background(palette.cardSurface)
                        .border(0.5.dp, palette.hairline, chipShape)
                        .pointerHoverIcon(PointerIcon.Hand)
                        .clickable {
                            val today = LocalDate.now()
                            val fmt = DateTimeFormatter.ISO_LOCAL_DATE
                            draftAfter = today.minusDays(days).format(fmt)
                            draftBefore = today.format(fmt)
                            validationError = null
                        }
                        .padding(horizontal = 7.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = presetLabel,
                        fontSize = 11.2.sp,
                        color = palette.inkSecondary,
                        maxLines = 1
                    )
                }
            }
        }

        // Row 2: 3 sort pills (likes / views / posts) + explicit 应用 button
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                CustomTopSortOrder.entries.forEach { order ->
                    val selected = draftOrder == order
                    Box(
                        modifier = Modifier
                            .testTag("custom_top_sort_${order.apiOrder}")
                            .clip(chipShape)
                            .background(if (selected) palette.activeChipBg else palette.cardSurface)
                            .border(
                                width = if (selected) 0.9.dp else 0.5.dp,
                                color = if (selected) palette.brandGold.copy(alpha = 0.6f) else palette.hairline,
                                shape = chipShape
                            )
                            .pointerHoverIcon(PointerIcon.Hand)
                            .clickable { draftOrder = order }
                            .padding(horizontal = 9.dp, vertical = 4.5.dp)
                    ) {
                        Text(
                            text = order.label,
                            fontSize = 11.8.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (selected) palette.activeChipText else palette.inkSecondary,
                            maxLines = 1
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .testTag("custom_top_apply_btn")
                    .clip(CircleShape)
                    .background(palette.publishBtnBg)
                    .pointerHoverIcon(PointerIcon.Hand)
                    .clickable(enabled = !isLoading) {
                        val parsedAfter = parseValidIsoLocalDate(draftAfter)
                        val parsedBefore = parseValidIsoLocalDate(draftBefore)
                        if (parsedAfter == null || parsedBefore == null) {
                            validationError = "请输入有效日期（格式 YYYY-MM-DD）"
                            return@clickable
                        }
                        val fmt = DateTimeFormatter.ISO_LOCAL_DATE
                        val (normAfter, normBefore) = if (!parsedAfter.isAfter(parsedBefore)) {
                            parsedAfter.format(fmt) to parsedBefore.format(fmt)
                        } else {
                            parsedBefore.format(fmt) to parsedAfter.format(fmt)
                        }
                        draftAfter = normAfter
                        draftBefore = normBefore
                        validationError = null
                        onApply(
                            CustomTopRangeConfig(
                                afterDate = normAfter,
                                beforeDate = normBefore,
                                orderBy = draftOrder
                            )
                        )
                    }
                    .padding(horizontal = 13.dp, vertical = 5.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = if (isLoading) "查询中…" else "应用",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.publishBtnContent,
                    maxLines = 1
                )
            }
        }

        validationError?.let { err ->
            Text(
                text = err,
                fontSize = 11.5.sp,
                color = palette.brandGold,
                modifier = Modifier.testTag("custom_top_validation_error")
            )
        }
    }
}

@Composable
private fun CustomIsoDateInputChip(
    label: String,
    value: String,
    inputTag: String,
    decTag: String,
    incTag: String,
    onValueChange: (String) -> Unit
) {
    val palette = LocalPalette.current
    val shape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(7.dp)
    Row(
        modifier = Modifier
            .clip(shape)
            .background(palette.cardSurface)
            .border(0.5.dp, palette.hairline, shape)
            .padding(horizontal = 6.dp, vertical = 3.5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        Text(text = label, fontSize = 11.sp, color = palette.inkTertiary)
        Box(
            modifier = Modifier
                .size(18.dp)
                .testTag(decTag)
                .clip(CircleShape)
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { onValueChange(stepIsoDateString(value, -1L)) },
            contentAlignment = Alignment.Center
        ) {
            Icon(LinDoIcons.Minus, "前一天", Modifier.size(11.dp), tint = palette.inkSecondary)
        }
        BasicTextField(
            value = value,
            onValueChange = { next ->
                val filtered = next.filter { it.isDigit() || it == '-' }.take(10)
                onValueChange(filtered)
            },
            singleLine = true,
            textStyle = TextStyle(
                color = palette.inkPrimary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium
            ),
            cursorBrush = SolidColor(palette.brandGold),
            modifier = Modifier
                .width(82.dp)
                .testTag(inputTag)
        )
        Box(
            modifier = Modifier
                .size(18.dp)
                .testTag(incTag)
                .clip(CircleShape)
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { onValueChange(stepIsoDateString(value, 1L)) },
            contentAlignment = Alignment.Center
        ) {
            Icon(LinDoIcons.Plus, "后一天", Modifier.size(11.dp), tint = palette.inkSecondary)
        }
    }
}
