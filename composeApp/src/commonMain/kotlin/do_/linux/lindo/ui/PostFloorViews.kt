package do_.linux.lindo.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.contentDescription
import do_.linux.lindo.core.copy.isVerificationRecoverableError
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.GuestGateScenario
import do_.linux.lindo.core.copy.LinDoComposerCopy
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.copy.SmallActionKind
import do_.linux.lindo.core.copy.isSiteVerificationError
import do_.linux.lindo.core.copy.shouldOfferChallenge429ManualVerifyAction
import do_.linux.lindo.core.model.BoostInputStats
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.mergeInlineReplyPosts
import do_.linux.lindo.core.network.ApiReadException
import do_.linux.lindo.ui.components.LocalOpenInAppWebUrl
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.render.postPreviewText
import do_.linux.lindo.core.render.inlineReplyPreview
import do_.linux.lindo.core.site.LinuxDoEmojiCatalog
import do_.linux.lindo.core.site.LinuxDoEmojiItem
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.LocalRequestGuestLogin
import do_.linux.lindo.ui.components.SmartAvatar
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Merges a MessageBus `/topic/{id}` refresh into the active `TopicDetailModel` without wiping
 * floors the user already scrolled/jumped to beyond page 1.
 */
internal fun mergeMessageBusTopicRefresh(
    current: TopicDetailModel,
    refreshed: TopicDetailModel,
    fetchedTailPosts: List<PostItemModel> = emptyList()
): TopicDetailModel {
    val validStreamSet = refreshed.streamIds.takeIf { it.isNotEmpty() }?.toHashSet()
    val mergedById = LinkedHashMap<Int, PostItemModel>()
    current.posts.forEach { p ->
        if (validStreamSet == null || p.id in validStreamSet) {
            mergedById[p.id] = p
        }
    }
    refreshed.posts.forEach { p -> mergedById[p.id] = p }
    fetchedTailPosts.forEach { p -> mergedById[p.id] = p }
    val mergedPosts = mergedById.values.sortedBy { it.postNumber }
    val mergedStreamIds = if (refreshed.streamIds.isNotEmpty()) refreshed.streamIds else current.streamIds
    return refreshed.copy(
        posts = mergedPosts,
        streamIds = mergedStreamIds
    )
}

internal fun Modifier.readerReplySurface(palette: LinDoThemePalette, shape: androidx.compose.ui.graphics.Shape = RoundedCornerShape(20.dp)): Modifier =
    clip(shape)
        .background(palette.subtleSurface.copy(alpha = .65f))
        .border(.5.dp, palette.hairline, shape)

private val postTimeFormat = java.time.format.DateTimeFormatter.ofPattern("uuuu/MM/dd HH:mm", java.util.Locale.ROOT)

internal fun formatPostTime(iso: String?, fallback: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String {
    if (iso.isNullOrBlank()) return fallback
    return try {
        java.time.OffsetDateTime.parse(iso.trim()).atZoneSameInstant(zone).format(postTimeFormat)
    } catch (_: java.time.DateTimeException) {
        fallback
    }
}

@Composable
internal fun PostItemModel.postTimeLabel(): String {
    if (!CommunityCustomization.preferences.showExactPostTime) return createdAtText
    val zone = java.time.ZoneId.systemDefault()
    return remember(createdAtIso, createdAtText, zone) { formatPostTime(createdAtIso, createdAtText, zone) }
}

/** The two children are the author and the trailing floor metadata, in that order. */
@Composable
internal fun PostHeaderLine(
    exactTime: Boolean,
    gap: Dp,
    alignByBaseline: Boolean = false,
    content: @Composable (Modifier, Modifier) -> Unit
) {
    if (!exactTime) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(gap),
            verticalAlignment = Alignment.CenterVertically
        ) {
            val alignment = if (alignByBaseline) Modifier.alignByBaseline() else Modifier
            content(Modifier.weight(1f).then(alignment), alignment)
        }
        return
    }
    // Measure the actual floor, timestamp and controls once. Keep at least ~7 glyphs for the author.
    Layout(modifier = Modifier.fillMaxWidth(), content = { content(Modifier.fillMaxWidth(), Modifier) }) { children, constraints ->
        val width = constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val meta = children[1].measure(loose)
        val remaining = width - meta.width - gap.roundToPx()
        val stacked = remaining < 108.sp.roundToPx()
        val author = children[0].measure(loose.copy(maxWidth = if (stacked) width else remaining))
        val height = if (stacked) author.height + 2.dp.roundToPx() + meta.height else maxOf(author.height, meta.height)
        layout(width, height) {
            author.placeRelative(0, if (stacked) 0 else (height - author.height) / 2)
            meta.placeRelative(width - meta.width, if (stacked) height - meta.height else (height - meta.height) / 2)
        }
    }
}

@Composable
internal fun PostSmallActionTimelineStrip(
    post: PostItemModel,
    primaryName: String,
    onInspectUser: (String) -> Unit
) {
    val palette = LocalPalette.current
    val actionLabel = remember(post.actionCode, post.cookedHtml) {
        val code = post.actionCode.orEmpty().trim()
        val localized = if (code.isNotEmpty()) SmallActionKind.localize(code) else ""
        val bodyPlain = postPreviewText(post.cookedHtml).trim()
        when {
            localized.isNotEmpty() && bodyPlain.isNotEmpty() && !bodyPlain.equals(localized, ignoreCase = true) ->
                "$localized · $bodyPlain"
            localized.isNotEmpty() -> localized
            bodyPlain.isNotEmpty() -> bodyPlain
            else -> "系统记录"
        }
    }
    val actionIcon = remember(post.actionCode) {
        val code = post.actionCode.orEmpty().lowercase()
        when {
            code.contains("closed") || code.contains("archived") -> LinDoIcons.Lock
            code.contains("pinned") -> LinDoIcons.BookmarkFilled
            code.contains("invited") || code.contains("removed") -> LinDoIcons.Users
            else -> LinDoIcons.InfoCircle
        }
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("post_small_action_strip_${post.postNumber}")
            .background(palette.subtleSurface.copy(alpha = 0.55f))
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            imageVector = actionIcon,
            contentDescription = null,
            modifier = Modifier.size(13.5.dp),
            tint = palette.inkTertiary
        )
        SmartAvatar(
            username = post.username,
            avatarTemplate = post.avatarTemplate,
            animatedAvatar = null,
            primaryGroupName = post.primaryGroupName,
            flair = null,
            size = 18.dp,
            enableAnimations = false
        )
        Text(
            text = primaryName,
            fontSize = 11.8.sp,
            fontWeight = FontWeight.Medium,
            color = palette.inkSecondary,
            maxLines = 1,
            modifier = Modifier
                .clip(RoundedCornerShape(4.dp))
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { onInspectUser(post.username) }
        )
        Text(
            text = actionLabel,
            fontSize = 11.8.sp,
            color = palette.inkTertiary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        val time = post.postTimeLabel()
        if (time.isNotBlank()) {
            Text(
                text = time,
                fontSize = 11.sp,
                color = palette.inkTertiary,
                maxLines = 1,
                softWrap = false
            )
        }
    }
    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
}

@Composable
internal fun PostDeletedTombstoneRow(
    post: PostItemModel,
    primaryName: String,
    isOwnPost: Boolean,
    onInspectUser: (String) -> Unit,
    onEditPost: (PostItemModel) -> Unit
) {
    val palette = LocalPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.cardSurface)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .graphicsLayer { alpha = 0.55f }
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null
                ) { onInspectUser(post.username) }
        ) {
            SmartAvatar(
                username = post.username,
                avatarTemplate = post.avatarTemplate,
                animatedAvatar = null,
                primaryGroupName = post.primaryGroupName,
                flair = null,
                size = 20.dp,
                enableAnimations = false
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = primaryName,
            fontSize = 12.2.sp,
            fontWeight = FontWeight.Medium,
            color = palette.inkTertiary,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { onInspectUser(post.username) }
                .padding(horizontal = 3.dp, vertical = 1.dp)
        )
        Text(
            text = LinDoReaderCopy.POST_DELETED_BY_AUTHOR_SUFFIX.text,
            fontSize = 12.sp,
            color = palette.inkTertiary,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.weight(1f)
        )
        if (isOwnPost && post.canEdit) {
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable { onEditPost(post) },
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = LinDoIcons.Edit,
                    contentDescription = LinDoCommonCopy.EDIT.text,
                    modifier = Modifier.size(14.dp),
                    tint = palette.inkSecondary
                )
            }
            Spacer(modifier = Modifier.width(4.dp))
        }
        val time = post.postTimeLabel()
        Text(
            text = buildString {
                if (time.isNotBlank()) {
                    append(time)
                    append(" ")
                }
                if (post.postNumber > 1) {
                    append(post.postNumber)
                    append(LinDoReaderCopy.FLOOR_SUFFIX.text)
                }
            },
            fontSize = 11.2.sp,
            color = palette.inkTertiary,
            maxLines = 1,
            softWrap = false
        )
    }
    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
internal fun PostInlineBoostComposerPanel(
    postId: Int,
    visible: Boolean,
    boostInputText: String,
    onBoostInputChange: (String) -> Unit,
    showBoostEmojiPicker: Boolean,
    onToggleEmojiPicker: () -> Unit,
    selectedBoostEmojiGroupKey: String,
    onSelectEmojiGroupKey: (String) -> Unit,
    isSubmittingBoost: Boolean,
    floorActionError: String?,
    onOpenWebUrl: (String) -> Unit,
    onSubmitBoost: (String) -> Unit,
    onClose: () -> Unit,
    onAppendEmoji: (String) -> Unit
) {
    val palette = LocalPalette.current
    AnimatedVisibility(visible = visible) {
        val boostStats = remember(boostInputText) { BoostInputStats.compute(boostInputText) }
        val boostBringIntoViewRequester = remember { BringIntoViewRequester() }
        val boostFocusRequester = remember { FocusRequester() }
        val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)

        LaunchedEffect(Unit) {
            if (!floorActionError.isSiteVerificationError() && !PlatformSessionRecovery.verifying) {
                delay(60L)
                runCatching { boostFocusRequester.requestFocus() }
                delay(100L)
                runCatching { boostBringIntoViewRequester.bringIntoView() }
            }
        }

        LaunchedEffect(imeBottomPx, showBoostEmojiPicker, floorActionError) {
            if (imeBottomPx > 0 || showBoostEmojiPicker || floorActionError != null) {
                runCatching { boostBringIntoViewRequester.bringIntoView() }
                delay(120L)
                runCatching { boostBringIntoViewRequester.bringIntoView() }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .bringIntoViewRequester(boostBringIntoViewRequester)
                .padding(bottom = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            val counterOverLimit = boostStats.exceedsLength || boostStats.exceedsEmojiLimit
            val canSendNow = boostStats.isValid && !isSubmittingBoost && !floorActionError.isSiteVerificationError() && !PlatformSessionRecovery.verifying
            if (counterOverLimit) {
                Text(
                    if (boostStats.exceedsEmojiLimit) {
                        LinDoReaderCopy.BOOST_LIMIT_EMOJIS_TAG.format(BoostInputStats.MAX_BOOST_EMOJI_COUNT)
                    } else {
                        LinDoReaderCopy.BOOST_LIMIT_CHARS_TAG.format(BoostInputStats.MAX_BOOST_VISIBLE_LENGTH)
                    },
                    color = MaterialTheme.colorScheme.error,
                    fontSize = 12.5.sp
                )
            }

            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleSurface)
                    .border(
                        0.6.dp,
                        if (counterOverLimit) Color(0xFFEF4444) else palette.hairline,
                        RoundedCornerShape(10.dp)
                    )
            ) {
                if (floorActionError.isSiteVerificationError()) {
                    VerificationInlineStatus(
                        onVerify = { onOpenWebUrl("https://linux.do/challenge#lindo-verify") },
                        modifier = Modifier.padding(horizontal = 12.dp)
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(40.dp)
                        .padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (showBoostEmojiPicker) palette.activeChipBg else Color.Transparent)
                            .clickable { onToggleEmojiPicker() },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = LinDoIcons.Smile,
                            contentDescription = LinDoReaderCopy.SELECT_EMOJI_DESC.text,
                            modifier = Modifier.size(17.5.dp),
                            tint = if (showBoostEmojiPicker) palette.brandGold else palette.inkSecondary
                        )
                    }

                    val boostInputStyle = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = palette.inkPrimary)
                    var boostFieldValue by remember(postId) {
                        mutableStateOf(TextFieldValue(boostInputText, TextRange(boostInputText.length)))
                    }
                    val syncedBoostFieldValue = if (boostFieldValue.text == boostInputText) {
                        boostFieldValue
                    } else {
                        TextFieldValue(boostInputText, TextRange(boostInputText.length))
                    }
                    BasicTextField(
                        value = syncedBoostFieldValue,
                        onValueChange = { next ->
                            do_.linux.lindo.core.network.NetworkPolicyEngine.noteUserTyping(
                                imeComposing = next.composition != null
                            )
                            val normalizedValue = ImeInputGuard.normalizeSingleLine(next)
                            boostFieldValue = normalizedValue
                            onBoostInputChange(normalizedValue.text)
                        },
                        singleLine = true,
                        textStyle = boostInputStyle,
                        cursorBrush = SolidColor(palette.brandGold),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(onSend = {
                            if (canSendNow && ImeInputGuard.canSubmitAction(syncedBoostFieldValue)) {
                                onSubmitBoost(boostInputText)
                            }
                        }),
                        modifier = Modifier
                            .weight(1f)
                            .padding(horizontal = 4.dp)
                            .focusRequester(boostFocusRequester),
                        decorationBox = { inner ->
                            LinDoInputDecoration(
                                boostInputText.isEmpty(),
                                LinDoReaderCopy.BOOST_INPUT_PLACEHOLDER.text,
                                boostInputStyle,
                                palette.inkSecondary,
                                modifier = Modifier.fillMaxWidth(),
                                innerTextField = inner
                            )
                        }
                    )

                    Text(
                        text = "${boostStats.visibleLength}/${BoostInputStats.MAX_BOOST_VISIBLE_LENGTH}",
                        fontSize = 12.sp,
                        fontWeight = if (counterOverLimit) FontWeight.Bold else FontWeight.Medium,
                        color = if (counterOverLimit) Color(0xFFEF4444) else palette.inkTertiary,
                        maxLines = 1
                    )

                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (canSendNow) palette.activeChipBg else Color.Transparent)
                            .clickable(enabled = canSendNow) { onSubmitBoost(boostInputText) },
                        contentAlignment = Alignment.Center
                    ) {
                        if (isSubmittingBoost) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(14.dp),
                                color = palette.brandGold,
                                strokeWidth = 1.8.dp
                            )
                        } else {
                            Icon(
                                imageVector = LinDoIcons.Send,
                                contentDescription = LinDoReaderCopy.SEND_ROCKET_DESC.text,
                                modifier = Modifier.size(16.dp),
                                tint = if (canSendNow) palette.brandGold else palette.inkTertiary.copy(alpha = 0.38f)
                            )
                        }
                    }

                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .clickable { onClose() },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = LinDoIcons.Close,
                            contentDescription = LinDoReaderCopy.COLLAPSE_ROCKET_DESC.text,
                            modifier = Modifier.size(14.dp),
                            tint = palette.inkTertiary
                        )
                    }
                }
            }

            if (boostInputText.contains(":")) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    modifier = Modifier.padding(horizontal = 6.dp)
                ) {
                    Text(
                        text = LinDoReaderCopy.PREVIEW_PREFIX.text,
                        fontSize = 12.sp,
                        color = palette.inkTertiary
                    )
                    BoostInlineContent(
                        plainText = boostInputText.trim(),
                        fontSize = 12.2.sp,
                        emojiSize = 15.dp,
                        textColor = palette.inkPrimary
                    )
                }
            }

            AnimatedVisibility(visible = showBoostEmojiPicker) {
                PostSiteEmojiPicker(selectedBoostEmojiGroupKey, onSelectEmojiGroupKey) { item ->
                    onAppendEmoji(item.unicode ?: item.markdownCode)
                }
            }
        }
    }
}

@Composable
internal fun PostReactionPicker(
    myReactionId: String?,
    onClose: () -> Unit,
    onReact: (String, String) -> Unit
) {
    val palette = LocalPalette.current
    val catalogVersion = LinuxDoEmojiCatalog.catalogVersion
    val enabledReactions = remember(catalogVersion) { LinuxDoEmojiCatalog.activeReactions }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 10.dp)
            .height(42.dp)
            .clip(RoundedCornerShape(21.dp))
            .background(palette.subtleSurface)
            .border(0.6.dp, palette.hairline, RoundedCornerShape(21.dp))
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            enabledReactions.forEach { reactionItem ->
                val rId = reactionItem.shortcode
                val emo = reactionItem.unicode ?: reactionItem.markdownCode
                val isMine = myReactionId == rId
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .background(if (isMine) palette.activeChipBg else Color.Transparent)
                        .then(
                            if (isMine) Modifier.border(0.6.dp, palette.brandGold.copy(alpha = 0.45f), CircleShape)
                            else Modifier
                        )
                        .clickable { onReact(rId, emo) },
                    contentAlignment = Alignment.Center
                ) {
                    PostReactionGlyph(
                        reactionId = rId,
                        emojiFallback = emo,
                        isSelected = isMine,
                        size = 19.5.dp
                    )
                }
            }
        }
        Spacer(modifier = Modifier.width(6.dp))
        Box(
            modifier = Modifier
                .size(26.dp)
                .clip(CircleShape)
                .clickable { onClose() },
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = LinDoIcons.Close,
                contentDescription = LinDoReaderCopy.COLLAPSE_REACTIONS_DESC.text,
                modifier = Modifier.size(14.dp),
                tint = palette.inkTertiary
            )
        }
    }
}

@Composable
internal fun PostSiteEmojiPicker(
    selectedGroupKey: String,
    onSelectGroup: (String) -> Unit,
    selectedReaction: String? = null,
    onSelectEmoji: (LinuxDoEmojiItem) -> Unit
) {
    val palette = LocalPalette.current
    val version = LinuxDoEmojiCatalog.catalogVersion
    val groups = remember(version) { LinuxDoEmojiCatalog.getPickerGroups() }
    val index = groups.indexOfFirst { it.iconKey == selectedGroupKey }.coerceAtLeast(0)
    val group = groups[index]
    var queryField by remember { mutableStateOf(TextFieldValue("")) }
    var committedQuery by remember { mutableStateOf("") }
    val debouncedQuery by rememberDebouncedValue(committedQuery, delayMs = 140L)
    val visible = remember(version, group, debouncedQuery) {
        if (debouncedQuery.isBlank()) group.items else LinuxDoEmojiCatalog.searchEmojis(debouncedQuery)
    }
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(palette.subtleSurface).padding(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        BasicTextField(
            value = queryField,
            onValueChange = { next ->
                do_.linux.lindo.core.network.NetworkPolicyEngine.noteUserTyping(
                    imeComposing = next.composition != null
                )
                val normalized = ImeInputGuard.normalizeSingleLine(next)
                queryField = normalized
                committedQuery = ImeInputGuard.resolveCommittedQuery(committedQuery, normalized)
            },
            singleLine = true,
            textStyle = TextStyle(color = palette.inkPrimary, fontSize = 13.sp),
            cursorBrush = SolidColor(palette.brandGold),
            modifier = Modifier.fillMaxWidth().background(palette.canvas, RoundedCornerShape(8.dp))
                .semantics { contentDescription = LinDoReaderCopy.SEARCH_SITE_EMOJIS.text }.padding(8.dp),
            decorationBox = { field ->
                Box {
                    if (queryField.text.isEmpty()) Text(LinDoReaderCopy.SEARCH_EMOJI_GROUP_PLACEHOLDER.text, fontSize = 13.sp, color = palette.inkTertiary)
                    field()
                }
            }
        )
        LinDoEmojiGroupTabs(groups, if (queryField.text.isBlank()) index else -1, fontSize = 12.sp) { idx ->
            queryField = TextFieldValue("")
            committedQuery = ""
            onSelectGroup(groups[idx].iconKey)
        }
        if (visible.isEmpty()) {
            Text(LinDoComposerCopy.NO_MATCHING_EMOJIS.text, fontSize = 12.sp, color = palette.inkSecondary)
        } else {
            key(group.iconKey, debouncedQuery.isNotBlank()) {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(40.dp),
                    modifier = Modifier.fillMaxWidth().heightIn(max = 200.dp)
                ) {
                    items(visible, key = { it.shortcode }) { item ->
                        val selected = item.shortcode == selectedReaction
                        Box(
                            modifier = Modifier.height(40.dp).clip(CircleShape)
                                .background(if (selected) palette.activeChipBg else Color.Transparent)
                                .clickable { onSelectEmoji(item) }
                                .semantics { contentDescription = item.markdownCode },
                            contentAlignment = Alignment.Center
                        ) {
                            PostReactionGlyph(item.shortcode, item.unicode ?: item.markdownCode, selected, 20.dp)
                        }
                    }
                }
            }
        }
    }
}

internal val InlineReplyHighlightedKey = SemanticsPropertyKey<Boolean>("InlineReplyHighlighted")
internal var SemanticsPropertyReceiver.inlineReplyHighlighted by InlineReplyHighlightedKey

internal data class InlineReplyResult(
    val count: Int,
    val posts: List<PostItemModel>,
    val error: String? = null,
    val isChallenge429: Boolean = false
)

@Composable
internal fun PostInlineChildRepliesSection(
    post: PostItemModel,
    childReplies: List<PostItemModel>,
    showInlineReplies: Boolean,
    cache: MutableMap<Int, InlineReplyResult>,
    includeRemoteReplies: Boolean,
    opUsername: String,
    isTopicArchived: Boolean = false,
    enableAnimations: Boolean,
    onJumpToFloorNumber: (Int) -> Unit,
    onInspectUser: (String) -> Unit,
    onReplyFloor: (PostItemModel) -> Unit,
    onRequestLogin: () -> Unit,
    highlightedInlineReplyId: Int? = null,
    forceExpandInlineReplies: Boolean = false
) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val requestGuestLogin = LocalRequestGuestLogin.current
    val openWeb = LocalOpenInAppWebUrl.current
    val hasActiveCountdown = rememberHasActiveRateLimitCountdown()
    val account = UserApiKeyAuthManager.currentUser
    val accountUsername = LocalCurrentAccountUsername.current ?: account?.username
    val accountId = account?.takeIf { it.username.equals(accountUsername, ignoreCase = true) }
        ?.userId?.takeIf { it > 0 }

    val effectiveShowInlineReplies = showInlineReplies || forceExpandInlineReplies
    val cached = if (includeRemoteReplies) cache[post.id] else null
    val needsMore = includeRemoteReplies && post.id > 0 && childReplies.size < post.replyCount
    val loadingRemoteReplies = effectiveShowInlineReplies && needsMore && cached?.count != post.replyCount
    val failure = cached?.takeIf { needsMore && it.count == post.replyCount }?.error
    val failureIsChallenge429 = cached?.takeIf { needsMore && it.count == post.replyCount }?.isChallenge429 == true
    var manualRetryRequested by remember(post.id) { mutableStateOf(false) }
    var inlineLikedChildOverrides by remember(post.id) { mutableStateOf<Map<Int, Boolean>>(emptyMap()) }
    var childActionError by remember(post.id) { mutableStateOf<String?>(null) }
    val siteVerifyVer = do_.linux.lindo.ui.components.LocalSiteVerificationRestoreVersion.current
    var baselineSiteVerifyVer by remember(post.id) { mutableIntStateOf(siteVerifyVer) }
    LaunchedEffect(siteVerifyVer) {
        if (siteVerifyVer != baselineSiteVerifyVer) {
            baselineSiteVerifyVer = siteVerifyVer
            if (childActionError.isVerificationRecoverableError()) {
                childActionError = null
            }
        }
    }
    LaunchedEffect(childActionError) {
        if (childActionError != null && !childActionError.isVerificationRecoverableError()) {
            kotlinx.coroutines.delay(4_200L)
            childActionError = null
        }
    }

    LaunchedEffect(post.id, post.replyCount, loadingRemoteReplies) {
        if (loadingRemoteReplies) {
            val useBackgroundLane = !manualRetryRequested
            manualRetryRequested = false
            cache[post.id] = try {
                val fetched = LinuxDoRepository.fetchPostReplies(
                    postId = post.id,
                    topicId = post.topicId,
                    background = useBackgroundLane
                )
                InlineReplyResult(
                    count = post.replyCount,
                    posts = mergeInlineReplyPosts(fetched, cache[post.id]?.posts.orEmpty())
                )
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                InlineReplyResult(
                    count = post.replyCount,
                    posts = cache[post.id]?.posts.orEmpty(),
                    error = error.message ?: "回复加载失败",
                    isChallenge429 = (error as? ApiReadException)?.isChallenge429 == true
                )
            }
        }
    }

    val mergedChildReplies = remember(childReplies, cached) {
        (childReplies + cached?.posts.orEmpty()).distinctBy { it.id }.sortedBy { it.postNumber }
    }

    val emptyResult = needsMore && cached?.count == post.replyCount && failure == null && mergedChildReplies.isEmpty()
    AnimatedVisibility(visible = effectiveShowInlineReplies && (mergedChildReplies.isNotEmpty() || loadingRemoteReplies || failure != null || emptyResult || childActionError != null)) {
        val threadLineColor = if (palette.isDark) {
            palette.hairline.copy(alpha = 0.95f)
        } else {
            palette.inkTertiary.copy(alpha = 0.24f)
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("post_child_replies_list_${post.postNumber}")
                .padding(top = 2.dp, bottom = 6.dp)
                .drawBehind {
                    val strokeW = 1.5.dp.toPx()
                    val x = 8.dp.toPx()
                    val topY = 2.dp.toPx()
                    val bottomY = (size.height - 2.dp.toPx()).coerceAtLeast(topY + strokeW)
                    drawRoundRect(
                        color = threadLineColor,
                        topLeft = Offset(x, topY),
                        size = androidx.compose.ui.geometry.Size(strokeW, bottomY - topY),
                        cornerRadius = androidx.compose.ui.geometry.CornerRadius(strokeW / 2f, strokeW / 2f)
                    )
                }
                .padding(start = 18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (loadingRemoteReplies && mergedChildReplies.isEmpty()) {
                Text("正在加载回复…", fontSize = 12.sp, color = palette.inkTertiary, modifier = Modifier.padding(vertical = 4.dp))
            }
            if (emptyResult) {
                Text("暂无可见回复", fontSize = 12.sp, color = palette.inkSecondary)
            }
            if (failure != null) {
                val offerVerify = openWeb != null && (failure.isSiteVerificationError() ||
                    shouldOfferChallenge429ManualVerifyAction(
                        message = failure,
                        isChallenge429 = failureIsChallenge429,
                        hasActiveRateLimitCountdown = hasActiveCountdown
                    ))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.padding(vertical = 4.dp)
                ) {
                    Text(
                        text = failure,
                        fontSize = 12.sp,
                        color = palette.inkSecondary,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (offerVerify) {
                        Text(
                            text = LinDoCommonCopy.GO_VERIFY.text,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = palette.activeChipText,
                            maxLines = 1,
                            softWrap = false,
                            modifier = Modifier.clickable {
                                val target = if (post.topicId > 0) "https://linux.do/t/topic/${post.topicId}#lindo-verify" else "https://linux.do/challenge#lindo-verify"
                                openWeb?.invoke(target)
                            }
                        )
                    }
                    Text(
                        text = LinDoCommonCopy.RETRY.text,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.inkSecondary,
                        maxLines = 1,
                        softWrap = false,
                        modifier = Modifier.clickable {
                            manualRetryRequested = true
                            cache.remove(post.id)
                        }
                    )
                }
            }
            childActionError?.let { actionErr ->
                LinDoFeedbackRow(
                    message = actionErr,
                    state = LinDoMascotState.NetworkError,
                    modifier = Modifier.padding(vertical = 2.dp)
                )
            }
            mergedChildReplies.forEachIndexed { cIdx, child ->
                if (cIdx > 0) {
                    HorizontalDivider(
                        modifier = Modifier.padding(start = 35.dp),
                        thickness = 0.5.dp,
                        color = palette.hairline.copy(alpha = 0.6f)
                    )
                }
                PostInlineChildReplyRow(
                    child = child,
                    opUsername = opUsername,
                    accountId = accountId,
                    accountUsername = accountUsername,
                    isTopicArchived = isTopicArchived,
                    enableAnimations = enableAnimations,
                    isHighlighted = highlightedInlineReplyId != null && child.id == highlightedInlineReplyId,
                    likedOverride = inlineLikedChildOverrides[child.id],
                    onToggleLike = { willLike, prevOverride ->
                        if (!UserApiKeyAuthManager.isAuthorized()) {
                            requestGuestLogin?.invoke(
                                GuestGateScenario.REACTION.titleCopy.text,
                                GuestGateScenario.REACTION.subtitleCopy.text
                            ) ?: onRequestLogin()
                        } else {
                            childActionError = null
                            inlineLikedChildOverrides = inlineLikedChildOverrides + (child.id to willLike)
                            scope.launch {
                                val res = runCatching {
                                    LinuxDoRepository.togglePostReactionDetailed(child.id, "heart")
                                }.getOrElse { err ->
                                    LinuxDoRepository.ReactionToggleResult(
                                        ok = false,
                                        errorMessage = err.message
                                    )
                                }
                                if (!res.ok) {
                                    inlineLikedChildOverrides = if (prevOverride == null) {
                                        inlineLikedChildOverrides - child.id
                                    } else {
                                        inlineLikedChildOverrides + (child.id to prevOverride)
                                    }
                                    childActionError = res.errorMessage
                                        ?: do_.linux.lindo.core.copy.LinDoNetworkCopy.REACTION_NOT_APPLIED.text
                                }
                            }
                        }
                    },
                    onJumpToFloorNumber = onJumpToFloorNumber,
                    onInspectUser = onInspectUser,
                    onReplyFloor = onReplyFloor
                )
            }
        }
    }
}

@Composable
private fun PostInlineChildReplyRow(
    child: PostItemModel,
    opUsername: String,
    accountId: Int?,
    accountUsername: String?,
    isTopicArchived: Boolean,
    enableAnimations: Boolean,
    isHighlighted: Boolean,
    likedOverride: Boolean?,
    onToggleLike: (willLike: Boolean, prevOverride: Boolean?) -> Unit,
    onJumpToFloorNumber: (Int) -> Unit,
    onInspectUser: (String) -> Unit,
    onReplyFloor: (PostItemModel) -> Unit
) {
    val palette = LocalPalette.current
    val preview = remember(child.cookedHtml) { inlineReplyPreview(child.cookedHtml) }
    val childIsOp = child.isTopicOwner || child.username.equals(opUsername, ignoreCase = true)
    val childTime = child.postTimeLabel()
    val childFloorMeta = remember(child.postNumber, childTime) {
        listOfNotNull(
            child.postNumber.takeIf { it > 0 }?.let { LinDoReaderCopy.FLOOR_LABEL.format(it) },
            childTime.takeIf { it.isNotBlank() }
        ).joinToString(" · ")
    }
    val childLiked = likedOverride ?: child.likedByMe
    val childDeleted = remember(child.cookedHtml) {
        child.cookedHtml.contains("帖子已被作者删除") ||
            child.cookedHtml.contains("(post deleted by author)", ignoreCase = true)
    }
    val childReactionBlocked = isPostReactionBlocked(
        post = child,
        accountId = accountId,
        accountUsername = accountUsername,
        isDeletedPost = childDeleted,
        isTopicArchived = isTopicArchived,
        hasMyReaction = childLiked
    )
    val likesDelta = when {
        childLiked && !child.likedByMe -> 1
        !childLiked && child.likedByMe -> -1
        else -> 0
    }
    val displayLikes = (child.likeCount + likesDelta).coerceAtLeast(0)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("inline_reply_item_${child.id}")
            .semantics { inlineReplyHighlighted = isHighlighted }
            .clip(RoundedCornerShape(8.dp))
            .then(
                if (isHighlighted) {
                    Modifier
                        .background(palette.accent.copy(alpha = 0.13f))
                        .border(
                            width = 1.dp,
                            color = palette.accent.copy(alpha = 0.38f),
                            shape = RoundedCornerShape(8.dp)
                        )
                } else {
                    Modifier
                }
            )
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(
                onClickLabel = LinDoReaderCopy.JUMP_TO_FLOOR_LABEL.format(child.postNumber),
                onClick = { onJumpToFloorNumber(child.postNumber) }
            )
            .padding(horizontal = 6.dp, vertical = 4.dp),
        verticalAlignment = Alignment.Top
    ) {
        Box(
            modifier = Modifier
                .padding(top = 1.5.dp)
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null
                ) { onInspectUser(child.username) }
        ) {
            SmartAvatar(
                username = child.username,
                avatarTemplate = child.avatarTemplate,
                animatedAvatar = child.animatedAvatar,
                primaryGroupName = child.primaryGroupName,
                flair = child.flair,
                size = 28.dp,
                enableAnimations = enableAnimations
            )
        }
        Spacer(modifier = Modifier.width(9.dp))
        Column(modifier = Modifier.weight(1f)) {
            PostInlineChildReplyHeader(
                displayName = child.displayName?.takeIf { it.isNotBlank() } ?: child.username,
                isOp = childIsOp,
                floorMeta = childFloorMeta,
                exactTime = childTime != child.createdAtText
            )
            if (preview.text.isNotBlank()) {
                Spacer(modifier = Modifier.height(3.dp))
                Text(
                    text = preview.text,
                    fontSize = 13.8.sp,
                    lineHeight = 20.5.sp,
                    color = palette.inkPrimary.copy(alpha = 0.88f),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (preview.media.isNotEmpty()) InlineReplyMedia(preview, child.id)
            PostInlineChildReplyActions(
                child = child,
                childLiked = childLiked,
                childReactionBlocked = childReactionBlocked,
                displayLikes = displayLikes,
                onLikeClick = { onToggleLike(!childLiked, likedOverride) },
                onReplyFloor = onReplyFloor
            )
        }
    }
}

@Composable
private fun PostInlineChildReplyHeader(
    displayName: String,
    isOp: Boolean,
    floorMeta: String,
    exactTime: Boolean
) {
    val palette = LocalPalette.current
    PostHeaderLine(exactTime, gap = 6.dp) { author, meta ->
        Row(
            modifier = author,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.5.dp)
        ) {
            Text(
                text = displayName,
                fontSize = 13.sp,
                lineHeight = 16.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (isOp) {
                Text(
                    text = LinDoReaderCopy.OP_BADGE.text,
                    fontSize = 10.5.sp,
                    lineHeight = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.brandGold,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
        Row(
            modifier = meta,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            if (floorMeta.isNotEmpty()) {
                Text(
                    text = floorMeta,
                    modifier = if (exactTime) Modifier.weight(1f, fill = false) else Modifier,
                    fontSize = if (exactTime) 11.sp else 12.sp,
                    lineHeight = 14.sp,
                    color = palette.inkTertiary,
                    textAlign = TextAlign.End,
                    softWrap = exactTime
                )
            }
            Icon(
                imageVector = LinDoIcons.ChevronRight,
                contentDescription = null,
                modifier = Modifier.size(12.5.dp),
                tint = palette.inkTertiary
            )
        }
    }
}

@Composable
private fun PostInlineChildReplyActions(
    child: PostItemModel,
    childLiked: Boolean,
    childReactionBlocked: Boolean,
    displayLikes: Int,
    onLikeClick: () -> Unit,
    onReplyFloor: (PostItemModel) -> Unit
) {
    val palette = LocalPalette.current
    Row(
        modifier = Modifier.padding(top = 5.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .testTag("child_reply_like_btn_${child.id}")
                .clip(RoundedCornerShape(6.dp))
                .then(if (!childReactionBlocked) Modifier.pointerHoverIcon(PointerIcon.Hand) else Modifier)
                .clickable(enabled = !childReactionBlocked) {
                    if (!childReactionBlocked) onLikeClick()
                }
                .padding(horizontal = 3.dp, vertical = 1.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            val childLikeTint = when {
                childReactionBlocked -> palette.inkTertiary.copy(alpha = 0.36f)
                childLiked -> Color(0xFFE11D48)
                else -> palette.inkTertiary
            }
            Icon(
                imageVector = if (childLiked) LinDoIcons.HeartFilled else LinDoIcons.Heart,
                contentDescription = if (childReactionBlocked) LinDoReaderCopy.CANNOT_REACT_OWN_POST.text else "点赞回复",
                modifier = Modifier.size(13.dp),
                tint = childLikeTint
            )
            Text(
                text = if (displayLikes > 0) "$displayLikes" else "赞",
                fontSize = 11.5.sp,
                color = childLikeTint
            )
        }
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .pointerHoverIcon(PointerIcon.Hand)
                .clickable { onReplyFloor(child) }
                .padding(horizontal = 3.dp, vertical = 1.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Reply,
                contentDescription = "回复",
                modifier = Modifier.size(12.5.dp),
                tint = palette.inkTertiary
            )
            Text("回复", fontSize = 11.5.sp, color = palette.inkTertiary)
        }
    }
}

@Composable
internal fun CompactAdjacentReplyHint(
    targetReplyFloorNum: Int,
    targetReplyDisplayName: String,
    loadingReplyTarget: Boolean,
    onJumpToFloorNumber: (Int) -> Unit
) {
    val palette = LocalPalette.current
    Row(
        modifier = Modifier
            .padding(top = 4.dp)
            .clip(RoundedCornerShape(6.dp))
            .testTag("compact_adjacent_reply_hint_$targetReplyFloorNum")
            .pointerHoverIcon(PointerIcon.Hand)
            .clickable(
                enabled = !loadingReplyTarget,
                onClickLabel = LinDoReaderCopy.JUMP_TO_FLOOR_LABEL.format(targetReplyFloorNum),
                onClick = { onJumpToFloorNumber(targetReplyFloorNum) }
            )
            .padding(horizontal = 4.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Icon(
            imageVector = LinDoIcons.Reply,
            contentDescription = null,
            modifier = Modifier.size(12.dp),
            tint = palette.inkTertiary
        )
        Text("回复", fontSize = 12.sp, color = palette.inkTertiary, maxLines = 1)
        Text(
            text = targetReplyDisplayName,
            fontSize = 12.sp,
            color = palette.inkSecondary,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false)
        )
        Text(
            text = "· ${LinDoReaderCopy.FLOOR_LABEL.format(targetReplyFloorNum)}",
            fontSize = 12.sp,
            color = palette.inkTertiary,
            maxLines = 1
        )
    }
}
