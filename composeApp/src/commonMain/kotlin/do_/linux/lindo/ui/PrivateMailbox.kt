package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoMessagesCopy
import do_.linux.lindo.core.copy.PrivateMessagesViewMode
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.LocalAllowAvatarLookup
import do_.linux.lindo.ui.components.SmartAvatar

/** Only the already loaded inbox can seed the management sheet. Never reuse across accounts. */
internal data class PrivateMailboxStart(
    val owner: String,
    val mode: PrivateMessagesViewMode = PrivateMessagesViewMode.INBOX,
    val inbox: List<TopicSummary>? = null,
    val page: Int = 0,
    val hasMore: Boolean = false,
    val onMoved: (TopicSummary, Boolean) -> Unit = { _, _ -> }
)

@Composable
internal fun PrivateMessageActions(
    onWrite: () -> Unit,
    onManage: (() -> Unit)? = null,
    manageEnabled: Boolean = true
) {
    val palette = LocalPalette.current
    if (onManage != null) {
        IconButton(onClick = onManage, enabled = manageEnabled) {
            Icon(
                LinDoIcons.Inbox, LinDoMessagesCopy.MANAGE_PRIVATE_MESSAGES.text, Modifier.size(21.dp),
                if (manageEnabled) palette.inkSecondary else palette.inkTertiary
            )
        }
    }
    IconButton(onClick = onWrite) {
        Icon(LinDoIcons.Edit, LinDoMessagesCopy.PM_WRITE_ACTION.text, Modifier.size(20.dp), palette.activeChipText)
    }
}

@Composable
internal fun PrivateMailboxTabs(current: PrivateMessagesViewMode, onSelect: (PrivateMessagesViewMode) -> Unit) {
    val palette = LocalPalette.current
    val archive = PrivateMessagesViewMode.ARCHIVE
    val tabs = PrivateMessagesViewMode.mailboxTabs.filterNot { it == archive }
    val archived = current == archive
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        BoxWithConstraints(Modifier.weight(1f)) {
            val narrow = maxWidth < with(LocalDensity.current) { 206.sp.toDp() + 26.dp }
            LinDoSectionTabs(
                labels = tabs.map { it.tabLabel?.text.orEmpty() }, selectedIndex = tabs.indexOf(current),
                fontSize = 14.sp, spacing = if (narrow) 9.dp else 18.dp
            ) { onSelect(tabs[it]) }
        }
        Box(
            Modifier.size(48.dp).pointerHoverIcon(PointerIcon.Hand)
                .selectable(selected = archived, role = Role.Tab) { onSelect(archive) },
            contentAlignment = Alignment.Center
        ) {
            Icon(LinDoIcons.Archive, LinDoMessagesCopy.PM_TAB_ARCHIVE.text, Modifier.size(21.dp),
                if (archived) palette.activeChipText else palette.inkSecondary)
            if (archived) Box(Modifier.align(Alignment.BottomCenter).size(14.dp, 3.dp)
                .background(palette.tabIndicatorColor, CircleShape))
        }
    }
}

@Composable
internal fun PrivateMessageRow(
    message: TopicSummary,
    owner: String,
    onOpen: () -> Unit,
    archived: Boolean = false,
    onMove: (() -> Unit)? = null
) {
    val palette = LocalPalette.current
    val recipients = if (message.originalPoster.username.equals(owner, ignoreCase = true)) {
        message.participantAvatars.filterNot { it.username.equals(owner, ignoreCase = true) }.distinctBy { it.id }
    } else emptyList()
    val contact = recipients.firstOrNull() ?: message.originalPoster
    val contactName = contact.name?.takeIf { it.isNotBlank() } ?: "@${contact.username}"
    val unread = message.unseen || message.unreadPosts > 0
    Row(
        modifier = Modifier.fillMaxWidth().padding(end = if (onMove != null) 4.dp else 16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            Modifier.weight(1f).testTag("pm_open_${message.id}").pointerHoverIcon(PointerIcon.Hand)
                .semantics { if (unread) stateDescription = "未读" }
                .clickable(role = Role.Button, onClick = onOpen)
                .padding(start = 16.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(11.dp)
        ) {
            CompositionLocalProvider(LocalAllowAvatarLookup provides false) {
                SmartAvatar(
                    username = contact.username, avatarTemplate = contact.avatarTemplate,
                    animatedAvatar = contact.animatedAvatar, primaryGroupName = contact.primaryGroupName,
                    flair = contact.flair, size = 38.dp, enableAnimations = false
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (unread) Box(Modifier.size(7.dp).background(palette.brandGold, CircleShape))
                    Text(
                        message.title, Modifier.weight(1f), color = palette.inkPrimary,
                        fontSize = 15.sp, lineHeight = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        if (recipients.size > 1) "$contactName 等 ${recipients.size} 人" else contactName,
                        Modifier.weight(1f), color = palette.inkSecondary, fontSize = 12.5.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        listOfNotNull(message.postsCount.takeIf { it > 1 }?.let { "$it 条" },
                            message.lastPostedAt.takeIf { it.isNotBlank() }).joinToString(" · "),
                        color = palette.inkTertiary, fontSize = 12.sp, maxLines = 1
                    )
                }
            }
        }
        if (onMove != null) {
            IconButton(onClick = onMove, modifier = Modifier.testTag("pm_move_${message.id}")) {
                Icon(
                    if (archived) LinDoIcons.Inbox else LinDoIcons.Archive,
                    if (archived) "移回收件箱" else "归档私信",
                    Modifier.size(19.dp), palette.inkSecondary
                )
            }
        }
    }
}
