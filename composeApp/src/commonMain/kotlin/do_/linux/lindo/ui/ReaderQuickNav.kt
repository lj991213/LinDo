package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.ui.components.LinDoIcons
import kotlin.math.roundToInt

/**
 * 阅读器楼层胶囊（支持按住上下滑动单步快跳 + 轻点打开精确楼层输入面板）及离开首楼后的一键回顶按钮。
 * 独立文件抽取以保证 CommunityTopicReaderPane 字节码远低于 60 KB / 200 寄存器红线。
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
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val density = LocalDensity.current
    val currentFloor = visibleFloorProvider()
    val latestOnQuickJump by rememberUpdatedState(onQuickJumpFloor)
    val latestVisibleFloor by rememberUpdatedState(visibleFloorProvider)

    var scrubPreviewFloor by remember { mutableStateOf<Int?>(null) }
    var dragStartFloor by remember { mutableIntStateOf(1) }
    var dragAccumPx by remember { mutableFloatStateOf(0f) }

    val canScrub = enabled && !fetchingJumpWindow && totalFloorCount > 1 && onQuickJumpFloor != null
    val scrubTrackPx = with(density) { 210.dp.toPx().coerceAtLeast(80f) }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        if (onJumpToTop != null && currentFloor > 1 && scrubPreviewFloor == null) {
            Box(
                modifier = Modifier
                    .height(36.dp)
                    .testTag("reader_quick_back_to_top_btn")
                    .floatingGlass(palette, CircleShape)
                    .clip(CircleShape)
                    .clickable(enabled = enabled && !fetchingJumpWindow, role = Role.Button, onClick = onJumpToTop)
                    .padding(horizontal = 10.dp),
                contentAlignment = Alignment.Center
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    Icon(
                        imageVector = LinDoIcons.ChevronUp,
                        contentDescription = "回到首楼顶部",
                        modifier = Modifier.size(14.dp),
                        tint = palette.inkSecondary
                    )
                    Text(
                        text = "回顶",
                        fontSize = 11.8.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.inkPrimary,
                        maxLines = 1
                    )
                }
            }
        }

        val previewFloor = scrubPreviewFloor
        val scrubModifier = if (canScrub) {
            Modifier.pointerInput(totalFloorCount, scrubTrackPx) {
                detectVerticalDragGestures(
                    onDragStart = {
                        val base = latestVisibleFloor().coerceIn(1, totalFloorCount)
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
                    val span = (totalFloorCount - 1).coerceAtLeast(1)
                    val delta = ((dragAccumPx / scrubTrackPx) * span).roundToInt()
                    scrubPreviewFloor = (dragStartFloor + delta).coerceIn(1, totalFloorCount)
                }
            }
        } else {
            Modifier
        }

        TextButton(
            modifier = modifier
                .then(
                    if (previewFloor != null) {
                        Modifier.border(1.dp, palette.brandGold.copy(alpha = 0.7f), CircleShape)
                    } else {
                        Modifier
                    }
                )
                .then(scrubModifier),
            enabled = enabled,
            contentPadding = PaddingValues(horizontal = 10.dp),
            onClick = onClick
        ) {
            Text(
                text = when {
                    previewFloor != null -> "跳至 #$previewFloor / $totalFloorCount 楼"
                    fetchingJumpWindow -> LinDoReaderCopy.FLOOR_JUMPING.text
                    else -> LinDoReaderCopy.FLOOR_COUNTER.format(currentFloor, totalFloorCount)
                },
                fontSize = 12.sp,
                fontWeight = if (previewFloor != null) FontWeight.SemiBold else FontWeight.Normal,
                color = if (previewFloor != null) palette.brandGold else palette.inkSecondary,
                maxLines = 1
            )
            Icon(
                imageVector = LinDoIcons.ChevronUp,
                contentDescription = null,
                modifier = Modifier.size(15.dp),
                tint = if (previewFloor != null) palette.brandGold else palette.inkSecondary
            )
        }
    }
}
