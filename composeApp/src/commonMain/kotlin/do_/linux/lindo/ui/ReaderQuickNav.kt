package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.ui.components.LinDoIcons
import kotlin.math.roundToInt

private val QuickJumpToTopVector: ImageVector by lazy {
    ImageVector.Builder(
        name = "QuickJumpToTop",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f
    ).apply {
        path(
            fill = SolidColor(Color.Transparent),
            stroke = SolidColor(Color.White),
            strokeLineWidth = 2.0f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round
        ) {
            moveTo(5.5f, 4.75f)
            lineTo(18.5f, 4.75f)
            moveTo(12f, 8.75f)
            lineTo(12f, 19.5f)
            moveTo(7.5f, 13.25f)
            lineTo(12f, 8.75f)
            lineTo(16.5f, 13.25f)
        }
    }.build()
}

private val QuickJumpToBottomVector: ImageVector by lazy {
    ImageVector.Builder(
        name = "QuickJumpToBottom",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f
    ).apply {
        path(
            fill = SolidColor(Color.Transparent),
            stroke = SolidColor(Color.White),
            strokeLineWidth = 2.0f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round
        ) {
            moveTo(5.5f, 19.25f)
            lineTo(18.5f, 19.25f)
            moveTo(12f, 4.5f)
            lineTo(12f, 15.25f)
            moveTo(7.5f, 10.75f)
            lineTo(12f, 15.25f)
            lineTo(16.5f, 10.75f)
        }
    }.build()
}

/**
 * 一体化三段式阅读器首末楼与楼层导航胶囊 (`[ ⤒ | 当前 / 总楼 | ⤓ ]`)：
 * - 左翼一键回首楼顶部，右翼一键达末楼底部，中段轻点打开精确跳楼面板、按住上下拖拽单手快刷楼层；
 * - 移动端浮动态严格采用 `48.dp` 高度与右侧 `48.dp` 回复圆按钮对齐，单一胶囊收纳全部楼层动作，底部绝不堆叠多余按钮；
 * - 独立文件抽取以保证 `CommunityTopicReaderPane` 字节码远低于 60 KB / 200 寄存器红线。
 */
@Composable
internal fun TopicFloorCounterButton(
    enabled: Boolean,
    fetchingJumpWindow: Boolean,
    visibleFloorProvider: () -> Int,
    totalFloorCount: Int,
    onClick: () -> Unit,
    onQuickJumpFloor: ((Int) -> Unit)? = null,
    onJumpToTop: (() -> Unit)? = null,
    onJumpToBottom: (() -> Unit)? = null,
    floatingGlassStyle: Boolean = false,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val density = LocalDensity.current
    val currentFloor = visibleFloorProvider().coerceAtLeast(1)
    val safeTotal = totalFloorCount.coerceAtLeast(1)
    val latestOnQuickJump by rememberUpdatedState(onQuickJumpFloor)
    val latestVisibleFloor by rememberUpdatedState(visibleFloorProvider)

    var scrubPreviewFloor by remember { mutableStateOf<Int?>(null) }
    var dragStartFloor by remember { mutableIntStateOf(1) }
    var dragAccumPx by remember { mutableFloatStateOf(0f) }

    val canScrub = enabled && !fetchingJumpWindow && safeTotal > 1 && onQuickJumpFloor != null
    val scrubTrackPx = with(density) { 210.dp.toPx().coerceAtLeast(80f) }
    val previewFloor = scrubPreviewFloor

    val scrubModifier = if (canScrub) {
        Modifier.pointerInput(safeTotal, scrubTrackPx) {
            detectVerticalDragGestures(
                onDragStart = {
                    val base = latestVisibleFloor().coerceIn(1, safeTotal)
                    dragStartFloor = base
                    dragAccumPx = 0f
                    scrubPreviewFloor = base
                },
                onDragCancel = {
                    scrubPreviewFloor = null
                    dragAccumPx = 0f
                },
                onDragEnd = {
                    val target = scrubPreviewFloor
                    scrubPreviewFloor = null
                    dragAccumPx = 0f
                    if (target != null) {
                        latestOnQuickJump?.invoke(target)
                    }
                }
            ) { change, dragAmount ->
                change.consume()
                dragAccumPx += dragAmount
                val span = (safeTotal - 1).coerceAtLeast(1)
                val delta = ((dragAccumPx / scrubTrackPx) * span).roundToInt()
                scrubPreviewFloor = (dragStartFloor + delta).coerceIn(1, safeTotal)
            }
        }
    } else {
        Modifier
    }

    val capsuleHeight = if (floatingGlassStyle) 48.dp else 36.dp
    val wingWidth = if (floatingGlassStyle) 40.dp else 32.dp
    val wingIconSize = if (floatingGlassStyle) 16.dp else 14.5.dp
    val showQuickWings = safeTotal > 1 && previewFloor == null && (onJumpToTop != null || onJumpToBottom != null)
    val canJumpTop = enabled && !fetchingJumpWindow && currentFloor > 1 && onJumpToTop != null
    val canJumpBottom = enabled && !fetchingJumpWindow && currentFloor < safeTotal && onJumpToBottom != null
    val dividerColor = palette.hairline.copy(alpha = if (palette.isDark) 0.72f else 0.85f)

    val baseContainerModifier = if (!floatingGlassStyle && showQuickWings) {
        modifier
            .background(palette.subtleSurface.copy(alpha = 0.72f), CircleShape)
            .border(0.5.dp, palette.hairline, CircleShape)
    } else {
        modifier
    }

    Row(
        modifier = baseContainerModifier
            .height(capsuleHeight)
            .testTag("reader_floor_capsule")
            .then(
                if (previewFloor != null) {
                    Modifier.border(1.dp, palette.brandGold.copy(alpha = 0.75f), CircleShape)
                } else {
                    Modifier
                }
            )
            .clip(CircleShape),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (showQuickWings && onJumpToTop != null) {
            Box(
                modifier = Modifier
                    .width(wingWidth)
                    .fillMaxHeight()
                    .testTag("reader_quick_back_to_top_btn")
                    .semantics { contentDescription = "回到首楼顶部" }
                    .clickable(
                        enabled = canJumpTop,
                        role = Role.Button,
                        onClick = onJumpToTop
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = QuickJumpToTopVector,
                    contentDescription = null,
                    modifier = Modifier.size(wingIconSize),
                    tint = if (canJumpTop) palette.inkPrimary else palette.inkTertiary.copy(alpha = 0.36f)
                )
            }
            Box(
                modifier = Modifier
                    .width(0.5.dp)
                    .height(if (floatingGlassStyle) 18.dp else 14.dp)
                    .background(dividerColor)
            )
        }

        Row(
            modifier = Modifier
                .fillMaxHeight()
                .testTag("reader_floor_counter_center")
                .then(scrubModifier)
                .clickable(
                    enabled = enabled,
                    role = Role.Button,
                    onClick = onClick
                )
                .padding(
                    horizontal = when {
                        previewFloor != null -> 14.dp
                        showQuickWings -> if (floatingGlassStyle) 11.dp else 9.dp
                        else -> if (floatingGlassStyle) 14.dp else 10.dp
                    }
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Text(
                text = when {
                    previewFloor != null -> "跳至 #$previewFloor / $safeTotal 楼"
                    fetchingJumpWindow -> LinDoReaderCopy.FLOOR_JUMPING.text
                    else -> LinDoReaderCopy.FLOOR_COUNTER.format(currentFloor, safeTotal)
                },
                fontSize = if (floatingGlassStyle) 12.6.sp else 12.sp,
                fontWeight = if (previewFloor != null || floatingGlassStyle) FontWeight.Medium else FontWeight.Normal,
                color = when {
                    previewFloor != null -> palette.brandGold
                    !enabled -> palette.inkTertiary
                    floatingGlassStyle -> palette.inkPrimary
                    else -> palette.inkSecondary
                },
                maxLines = 1
            )
            if (!showQuickWings && previewFloor == null) {
                Icon(
                    imageVector = LinDoIcons.ChevronUp,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = if (enabled) palette.inkSecondary else palette.inkTertiary
                )
            }
        }

        if (showQuickWings && onJumpToBottom != null) {
            Box(
                modifier = Modifier
                    .width(0.5.dp)
                    .height(if (floatingGlassStyle) 18.dp else 14.dp)
                    .background(dividerColor)
            )
            Box(
                modifier = Modifier
                    .width(wingWidth)
                    .fillMaxHeight()
                    .testTag("reader_quick_jump_to_bottom_btn")
                    .semantics { contentDescription = "直达末楼底部" }
                    .clickable(
                        enabled = canJumpBottom,
                        role = Role.Button,
                        onClick = onJumpToBottom
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = QuickJumpToBottomVector,
                    contentDescription = null,
                    modifier = Modifier.size(wingIconSize),
                    tint = if (canJumpBottom) palette.inkPrimary else palette.inkTertiary.copy(alpha = 0.36f)
                )
            }
        }
    }
}
