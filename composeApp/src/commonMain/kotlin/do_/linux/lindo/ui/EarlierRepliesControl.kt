package do_.linux.lindo.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.ui.components.LinDoIcons
import kotlinx.coroutines.delay

/** Presentation only. The request runs immediately, fast responses never flash a pill. */
@Composable
internal fun EarlierRepliesLoading() {
    var visible by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(140L)
        visible = true
    }
    if (!visible) return
    val palette = LocalPalette.current
    Row(
        modifier = Modifier
            .testTag("earlier_replies_control")
            .semantics { liveRegion = LiveRegionMode.Polite }
            .floatingGlass(palette)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        LinDoMascot(state = LinDoMascotState.Loading, compact = true, size = 20.dp, animate = true)
        Spacer(Modifier.width(6.dp))
        Text(LinDoCommonCopy.LOADING.text, color = palette.inkSecondary, fontSize = 12.sp, maxLines = 1)
    }
}

/** Keep recovery actions in the list so they remain reachable after scrolling back. */
@Composable
internal fun EarlierRepliesControl(enabled: Boolean, needsVerification: Boolean, onClick: () -> Unit) {
    val palette = LocalPalette.current
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), contentAlignment = Alignment.Center) {
        TextButton(
            onClick = onClick,
            enabled = enabled,
            modifier = Modifier
                .heightIn(min = 44.dp)
                .testTag("earlier_replies_control")
                .semantics { liveRegion = LiveRegionMode.Polite },
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
        ) {
            Icon(LinDoIcons.ChevronUp, null, Modifier.size(16.dp), tint = palette.inkSecondary)
            Spacer(Modifier.width(7.dp))
            Text(
                text = if (needsVerification) "验证后继续" else "点击重试",
                color = palette.inkSecondary,
                fontSize = 13.sp
            )
        }
    }
}
