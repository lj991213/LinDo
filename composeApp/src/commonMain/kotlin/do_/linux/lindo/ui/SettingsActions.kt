package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import do_.linux.lindo.core.copy.LinDoCommonCopy

@Composable
internal fun SettingsAction(
    label: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    primary: Boolean = false, destructive: Boolean = false, busy: Boolean = false,
    enabled: Boolean = true, icon: ImageVector? = null
) {
    val p = LocalPalette.current
    val shape = if (p.isLightweight) RoundedCornerShape(4.dp) else LinDoTokens.ShapeS
    val surface = when {
        destructive -> if (p.isDark) Color(0xFFFFB4AA) else Color(0xFFB42318)
        primary -> p.publishBtnBg
        else -> if (p.isDark) p.inkPrimary.copy(alpha = 0.07f).compositeOver(p.elevatedCardSurface) else p.subtleSurface
    }
    val ink = when {
        destructive -> if (p.isDark) Color(0xFF540E08) else Color.White
        primary -> p.publishBtnContent
        else -> p.inkPrimary
    }
    Row(
        modifier.heightIn(min = 44.dp).clip(shape).background(surface)
            .then(if (primary) Modifier else Modifier.border(0.5.dp, p.hairline, shape))
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(enabled = enabled && !busy, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally)
    ) {
        if (busy) {
            LinDoBusyButtonLabel(true, LinDoCommonCopy.PROCESSING.text, label, ink)
        } else {
            icon?.let { Icon(it, null, Modifier.size(16.dp), tint = ink) }
            Text(label, fontSize = 14.sp, lineHeight = 19.sp, textAlign = TextAlign.Center,
                fontWeight = if (primary) FontWeight.SemiBold else FontWeight.Medium, color = ink)
        }
    }
}

@Composable
internal fun SettingsConfirmation(
    title: String, confirmLabel: String, onDismiss: () -> Unit, onConfirm: () -> Unit,
    dismissLabel: String = LinDoCommonCopy.CANCEL.text, destructive: Boolean = false,
    busy: Boolean = false, confirmModifier: Modifier = Modifier,
    titleAction: (@Composable () -> Unit)? = null,
    content: (@Composable () -> Unit)? = null
) {
    SettingsPanel(title, onDismiss, busy, if (busy) null else titleAction) {
        if (content != null) {
            Spacer(Modifier.height(10.dp))
            content()
        }
        Spacer(Modifier.height(18.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SettingsAction(dismissLabel, onDismiss, Modifier.weight(1f), enabled = !busy)
            SettingsAction(confirmLabel, onConfirm, confirmModifier.weight(1.25f),
                primary = true, destructive = destructive, busy = busy)
        }
    }
}

@Composable
internal fun SettingsPanel(
    title: String, onDismiss: () -> Unit, busy: Boolean = false,
    titleAction: (@Composable () -> Unit)? = null,
    body: @Composable ColumnScope.() -> Unit
) {
    val p = LocalPalette.current
    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        LinDoScaledPopupContent {
            Surface(
                modifier = Modifier.padding(20.dp).widthIn(max = 348.dp).fillMaxWidth(),
                color = p.elevatedCardSurface, contentColor = p.inkPrimary,
                shape = if (p.isLightweight) LinDoTokens.ShapeXS else RoundedCornerShape(18.dp)
            ) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { LinDoDialogTitle(title) }
                        titleAction?.invoke()
                    }
                    body()
                }
            }
        }
    }
}
