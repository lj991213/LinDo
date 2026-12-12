package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoFeedCopy
import do_.linux.lindo.ui.components.LinDoIcons

@Composable
internal fun FeedToolbar(
    authorized: Boolean, wide: Boolean, currentSort: FeedSortFilter,
    categoryOpen: Boolean, categorySelected: Boolean, tagOpen: Boolean, tagSelected: Boolean,
    loading: Boolean, failed: Boolean, compact: Boolean,
    onSort: (FeedSortFilter) -> Unit, onCategory: () -> Unit, onTag: () -> Unit,
    onRefresh: () -> Unit, onLayout: () -> Unit
) {
    val palette = LocalPalette.current
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val tight = maxWidth < 345.dp
        val target = if (tight) 33.dp else if (wide) 40.dp else 36.dp
        val height = with(LocalDensity.current) { maxOf(38.dp, 22.sp.toDp() + 8.dp) }
        val actions = Modifier.size(target, height).clip(LinDoTokens.ShapeXS).pointerHoverIcon(PointerIcon.Hand)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val sorts = if (authorized) FeedSortFilter.entries else listOf(FeedSortFilter.LATEST, FeedSortFilter.TOP)
            Row(
                modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(if (tight) 8.dp else if (wide) 16.dp else 11.dp)
            ) {
                sorts.forEach { sort ->
                    val active = sort == currentSort
                    Box(
                        Modifier.height(height).pointerHoverIcon(PointerIcon.Hand)
                            .semantics { selected = active }
                            .clickable(role = Role.Tab) { onSort(sort) },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            sort.label, fontSize = LinDoTokens.CompactHeadline, lineHeight = 21.sp,
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (active) palette.inkPrimary else palette.inkSecondary,
                            maxLines = 1, softWrap = false
                        )
                        if (active) Box(
                            Modifier.align(Alignment.BottomCenter).padding(bottom = 2.dp)
                                .size(14.dp, 2.5.dp).background(palette.tabIndicatorColor, CircleShape)
                        )
                    }
                }
            }
            Spacer(Modifier.width(4.dp))
            FeedControl(
                actions.testTag("home_feed_category_filter_btn"), LinDoIcons.AppsGrid,
                if (categoryOpen) LinDoFeedCopy.COLLAPSE_CATEGORY_FILTER_DESC else LinDoFeedCopy.EXPAND_CATEGORY_FILTER_DESC,
                22, categoryOpen || categorySelected, onCategory
            )
            FeedControl(
                actions.testTag("home_feed_tag_filter_btn"), LinDoIcons.FaTag,
                if (tagOpen) LinDoFeedCopy.COLLAPSE_TAG_FILTER_DESC else LinDoFeedCopy.BROWSE_BY_TAG_DESC,
                17, tagOpen || tagSelected, onTag
            )
            Box(
                actions.testTag("home_feed_refresh_btn").clickable(enabled = !loading, role = Role.Button, onClick = onRefresh),
                contentAlignment = Alignment.Center
            ) {
                LinDoRefreshActionIcon(
                    isRefreshing = loading, contentDescription = LinDoFeedCopy.REFRESH_LIST_DESC.text,
                    size = 20.dp, tint = palette.inkSecondary, refreshingTint = palette.brandGold, failed = failed
                )
            }
            FeedControl(
                actions.testTag("home_feed_layout_btn"), if (compact) LinDoIcons.LayoutCompact else LinDoIcons.LayoutCards,
                LinDoFeedCopy.TOGGLE_FEED_LAYOUT_DESC, 19, false, onLayout
            )
        }
    }
}

@Composable
private fun FeedControl(
    modifier: Modifier, image: ImageVector, label: LinDoFeedCopy, size: Int,
    active: Boolean, onClick: () -> Unit
) {
    val palette = LocalPalette.current
    Box(
        modifier.semantics { if (active) selected = true }.clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(image, label.text, Modifier.size(size.dp), tint = if (active) palette.activeChipText else palette.inkSecondary)
    }
}
