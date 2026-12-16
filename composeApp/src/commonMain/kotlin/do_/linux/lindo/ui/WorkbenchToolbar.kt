package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoComposerCopy
import do_.linux.lindo.core.copy.LinDoCopyEntry
import do_.linux.lindo.ui.components.LinDoIcons

@Composable
internal fun WorkbenchToolbar(
    dockAtBottom: Boolean,
    enabled: Boolean,
    uploading: Boolean,
    activePanel: WorkbenchSubPanel,
    canUndo: Boolean,
    canRedo: Boolean,
    onPickImage: () -> Unit,
    onPickAttachment: () -> Unit,
    onOpenPanel: (WorkbenchSubPanel) -> Unit,
    onUndo: () -> Unit,
    onRedo: () -> Unit,
    onBold: () -> Unit,
    onItalic: () -> Unit,
    onQuote: () -> Unit,
    onList: () -> Unit,
    onPreview: (() -> Unit)?,
    trailingActions: (@Composable RowScope.() -> Unit)?
) {
    val palette = LocalPalette.current
    val moreActive = when (activePanel) {
        WorkbenchSubPanel.NONE, WorkbenchSubPanel.EMOJI, WorkbenchSubPanel.MENTION,
        WorkbenchSubPanel.LINK, WorkbenchSubPanel.CODE_LANG -> false
        else -> true
    }
    Column(
        modifier = Modifier.fillMaxWidth().testTag("composer_toolbar_dock")
            .background(if (dockAtBottom) palette.cardSurface else Color.Transparent)
            .padding(horizontal = if (dockAtBottom) 6.dp else 0.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        val row = Modifier.widthIn(max = 504.dp).fillMaxWidth()
        Row(row, verticalAlignment = Alignment.CenterVertically) {
            Tool(LinDoIcons.Image, LinDoComposerCopy.TOOLBAR_IMAGE, enabled && !uploading, onClick = onPickImage)
            Tool(LinDoIcons.Paperclip, LinDoComposerCopy.TOOL_UPLOAD_ATTACHMENT, enabled && !uploading, onClick = onPickAttachment)
            Tool(LinDoIcons.Smile, LinDoComposerCopy.TOOLBAR_EMOJI, enabled, activePanel == WorkbenchSubPanel.EMOJI) {
                onOpenPanel(WorkbenchSubPanel.EMOJI)
            }
            Tool(LinDoIcons.AtSign, LinDoComposerCopy.TOOLBAR_MENTION, enabled, activePanel == WorkbenchSubPanel.MENTION) {
                onOpenPanel(WorkbenchSubPanel.MENTION)
            }
            Tool(LinDoIcons.Link, LinDoComposerCopy.TOOLBAR_LINK, enabled, activePanel == WorkbenchSubPanel.LINK) {
                onOpenPanel(WorkbenchSubPanel.LINK)
            }
            Tool(LinDoIcons.Undo, LinDoComposerCopy.TOOLBAR_UNDO, enabled && canUndo, onClick = onUndo)
            Tool(LinDoIcons.Redo, LinDoComposerCopy.TOOLBAR_REDO, enabled && canRedo, onClick = onRedo)
        }
        Row(row, verticalAlignment = Alignment.CenterVertically) {
            Tool(LinDoIcons.Bold, LinDoComposerCopy.TOOLBAR_BOLD, enabled, onClick = onBold)
            if (trailingActions == null) {
                Tool(LinDoIcons.Italic, LinDoComposerCopy.TOOL_ITALIC, enabled, onClick = onItalic)
            }
            Tool(LinDoIcons.Quote, LinDoComposerCopy.TOOL_QUOTE_BLOCK, enabled, onClick = onQuote)
            Tool(LinDoIcons.Code, LinDoComposerCopy.TOOLBAR_CODE_BLOCK, enabled, activePanel == WorkbenchSubPanel.CODE_LANG) {
                onOpenPanel(WorkbenchSubPanel.CODE_LANG)
            }
            if (trailingActions == null) {
                Tool(LinDoIcons.ListBullet, LinDoComposerCopy.TOOL_BULLET_LIST, enabled, onClick = onList)
            }
            Tool(LinDoIcons.AppsGrid, LinDoComposerCopy.TOOLBAR_MORE_TOOLS, enabled, moreActive) {
                onOpenPanel(WorkbenchSubPanel.MORE_TOOLS)
            }
            if (trailingActions != null) {
                Box(Modifier.width(0.6.dp).height(18.dp).background(palette.hairline))
                trailingActions()
            } else if (onPreview != null) {
                Tool(LinDoIcons.Eye, LinDoCommonCopy.PREVIEW, enabled, onClick = onPreview)
            }
        }
    }
}

@Composable
private fun RowScope.Tool(
    icon: ImageVector,
    label: LinDoCopyEntry,
    enabled: Boolean,
    selected: Boolean = false,
    onClick: () -> Unit
) {
    val palette = LocalPalette.current
    val tint = when {
        !enabled -> palette.inkTertiary.copy(alpha = 0.4f)
        selected -> palette.brandGold
        else -> palette.inkSecondary
    }
    Box(
        modifier = Modifier.weight(1f).height(44.dp)
            .then(if (enabled) Modifier.pointerHoverIcon(PointerIcon.Hand) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, label.text, modifier = Modifier.size(18.dp), tint = tint)
    }
}
