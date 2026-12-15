package do_.linux.lindo.ui

import do_.linux.lindo.core.render.InlineReplyPreview

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.compose.*
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoComposerCopy
import do_.linux.lindo.core.copy.LinDoFeedCopy
import do_.linux.lindo.core.copy.LinDoNetworkCopy
import do_.linux.lindo.core.copy.LinDoReaderCopy
import do_.linux.lindo.core.copy.isSiteVerificationError
import do_.linux.lindo.core.copy.isVerificationRecoverableError
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.network.*
import do_.linux.lindo.core.site.LinuxDoSiteRules
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.LocalLinDoNetworkRestoreVersion
import do_.linux.lindo.ui.components.LocalOpenInAppWebUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

internal typealias TopicPost = PostItemModel

internal data class ComposerPublished(
    val topicId: Int? = null,
    val title: String? = null,
    val post: TopicPost? = null,
    val updatedCategoryId: Int? = null,
    val updatedTags: List<String>? = null
)

private const val COMPOSER_TAG_LIMIT = 5
private val titleNewlineRegex = Regex("[\\r\\n]+")

internal fun trimmedTextLength(text: String): Int {
    var start = 0
    var end = text.length - 1
    while (start <= end && text[start].isWhitespace()) start++
    if (start > end) return 0
    while (end >= start && text[end].isWhitespace()) end--
    return end - start + 1
}

private enum class ActiveComposerPicker {
    NONE,
    CATEGORY,
    TAG
}

internal val LocalCurrentAccountUsername = staticCompositionLocalOf<String?> { null }

@Composable
internal fun LinDoDialogTitle(title: String) {
    Text(title, color = LocalPalette.current.inkPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
}

@Composable
internal fun LinDoConfirmDialog(
    title: String,
    confirmLabel: String,
    detail: String? = null,
    busy: Boolean = false,
    error: String? = null,
    destructive: Boolean = false,
    dismissLabel: String = LinDoCommonCopy.CANCEL.text,
    alternateAction: (@Composable () -> Unit)? = null,
    titleAction: (@Composable () -> Unit)? = null,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit
) {
    val palette = LocalPalette.current
    if (do_.linux.lindo.ui.components.LocalIsWebModalActive.current) return
    val openWebUrl = LocalOpenInAppWebUrl.current
    val errorColor = MaterialTheme.colorScheme.error
    val visibleError = error?.takeIf { !busy && it.isNotBlank() }
    val needsVerify = visibleError.isSiteVerificationError() && openWebUrl != null
    val body: (@Composable () -> Unit)? = if (detail == null && visibleError == null) null else {
        {
            LinDoScaledPopupContent {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    detail?.let { Text(it, color = palette.inkSecondary, fontSize = 14.sp, lineHeight = 20.sp) }
                    visibleError?.let {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                it,
                                Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite },
                                color = errorColor,
                                fontSize = 13.sp,
                                lineHeight = 18.sp
                            )
                            if (needsVerify) {
                                TextButton(
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                    onClick = { openWebUrl?.invoke("https://linux.do/challenge#lindo-verify") }
                                ) {
                                    Text(LinDoCommonCopy.GO_VERIFY.text, color = palette.activeChipText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (alternateAction == null) {
        SettingsConfirmation(
            title, confirmLabel, onDismiss, onConfirm, dismissLabel, destructive, busy,
            titleAction = titleAction, content = body
        )
        return
    }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        containerColor = palette.cardSurface,
        title = { LinDoScaledPopupContent { LinDoDialogTitle(title) } },
        text = body,
        confirmButton = {
            LinDoScaledPopupContent {
                TextButton(
                    enabled = !busy,
                    onClick = onConfirm,
                    colors = ButtonDefaults.textButtonColors(
                        contentColor = if (destructive) errorColor else palette.activeChipText,
                        disabledContentColor = palette.inkSecondary
                    )
                ) {
                    if (busy) LinDoBusyButtonLabel(true, LinDoCommonCopy.PROCESSING.text, confirmLabel, LocalContentColor.current)
                    else Text(confirmLabel, fontWeight = FontWeight.SemiBold)
                }
            }
        },
        dismissButton = {
            LinDoScaledPopupContent {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!busy) alternateAction?.invoke()
                    TextButton(
                        enabled = !busy,
                        onClick = onDismiss,
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.inkSecondary)
                    ) { Text(dismissLabel) }
                }
            }
        }
    )
}

/**
 * 编辑器外部切帖 / 切 Tab 防误触拦截器：
 * 当大屏双栏右侧正处于「回复 / 编辑」状态时，若用户点击左侧列表切换话题或切换主导航 Tab：
 * - 若有未发送的修改 (`hasChanges`)，收起软键盘并弹出与点 `←` 完全一致的「保存草稿 / 不保存 / 取消」弹窗；
 * - 若无修改，静默关闭编辑器并直接放行跳转。
 */
internal class ComposerExitInterceptor {
    internal var tryExitHandler: (((() -> Unit)) -> Unit)? = null

    fun guardNavigation(onProceed: () -> Unit) {
        val handler = tryExitHandler
        if (handler != null) {
            handler(onProceed)
        } else {
            onProceed()
        }
    }
}

@Immutable
private data class ComposerSheetLaunchConfig(
    val action: ComposerAction,
    val topicId: Int?,
    val topicTitle: String,
    val topicDetail: TopicDetailModel?,
    val replyToPostNumber: Int?,
    val replyToUsername: String?,
    val replyToDisplayName: String?,
    val replyToAvatarUrl: String?,
    val replyToAnimatedAvatar: String?,
    val replyToPreview: InlineReplyPreview?,
    val post: PostItemModel?,
    val accountUsername: String?,
    val initialRaw: String,
    val initialCategoryId: Int,
    val initialDraft: CloudDraftItem?,
    val initialTags: List<String>,
    val canEditTopicMeta: Boolean,
    val exitInterceptor: ComposerExitInterceptor?
)

private fun buildHydratedComposerDraft(
    config: ComposerSheetLaunchConfig,
    key: String,
    owner: String,
    sourceRaw: String,
    resolvedPostNumber: Int?
): ComposerDraft {
    val action = config.action
    val initialDraft = config.initialDraft
    val post = config.post
    val editingId = post?.id ?: initialDraft?.postId
    val seed = ComposerDraft(
        owner = owner,
        key = key,
        action = action,
        raw = initialDraft?.raw ?: if (action == ComposerAction.EDIT) sourceRaw else config.initialRaw,
        title = if (action == ComposerAction.NEW_TOPIC) {
            val untitledTopic = LinDoNetworkCopy.DRAFT_UNTITLED_TOPIC.text
            val untitledNewTopic = LinDoNetworkCopy.DRAFT_UNTITLED_NEW_TOPIC.text
            initialDraft?.title?.takeUnless {
                it == untitledTopic || it == untitledNewTopic
            }.orEmpty()
        } else {
            val editDraftSuffix = LinDoNetworkCopy.DRAFT_FLOOR_EDIT.format("").trimStart()
            initialDraft?.title?.takeUnless {
                it.isBlank() || it == LinDoNetworkCopy.DRAFT_POST_EDIT.text ||
                    (editDraftSuffix.isNotEmpty() && it.endsWith(editDraftSuffix))
            } ?: config.topicTitle
        },
        categoryId = initialDraft?.categoryId ?: config.initialCategoryId,
        tags = if (initialDraft != null) initialDraft.tags else config.initialTags,
        topicId = config.topicId?.takeIf { it > 0 }
            ?: post?.topicId?.takeIf { it > 0 }
            ?: initialDraft?.topicId?.takeIf { it > 0 },
        postId = editingId,
        postNumber = resolvedPostNumber,
        replyToPostNumber = initialDraft?.replyToPostNumber ?: config.replyToPostNumber,
        replyToUsername = config.replyToUsername,
        sequence = initialDraft?.sequence?.takeIf { initialDraft.sequenceKnown },
        recipients = initialDraft?.recipients.orEmpty()
    )
    val local = LocalComposerDrafts.get(owner, key)
    val chosenBase = if (
        local != null &&
        initialDraft != null &&
        initialDraft.sequenceKnown &&
        local.sequence != null &&
        (initialDraft.sequence > local.sequence ||
            (initialDraft.sequence == local.sequence && initialDraft.raw.trim() != local.raw.trim()))
    ) {
        LocalComposerDrafts.remove(owner, key)
        seed
    } else {
        local ?: seed
    }
    return chosenBase.let { base ->
        when (action) {
            ComposerAction.REPLY -> {
                val quote = config.initialRaw.trimEnd()
                val mergedRaw = when {
                    quote.isBlank() -> base.raw
                    base.raw.trimEnd().endsWith(quote) -> base.raw.trimEnd() + "\n\n"
                    quote in base.raw -> base.raw
                    base.raw.isBlank() -> config.initialRaw
                    else -> base.raw.trimEnd('\n') + "\n\n" + config.initialRaw
                }
                val restoreTarget = initialDraft != null || (local != null && base.raw.isNotBlank())
                val targetNum = if (restoreTarget) base.replyToPostNumber else config.replyToPostNumber
                val targetUser = if (restoreTarget) base.replyToUsername else config.replyToUsername
                base.copy(raw = mergedRaw, replyToPostNumber = targetNum, replyToUsername = targetUser)
            }
            ComposerAction.EDIT -> base.copy(postNumber = seed.postNumber ?: base.postNumber)
            else -> base
        }
    }
}

@Stable
private class ComposerCategoryTagState(initialLoading: Boolean) {
    var tagChoices by mutableStateOf(ComposerTagChoices(emptyList()))
    var accumulatedTagOptions by mutableStateOf<List<ComposerTagOption>>(emptyList())
    var tagIds by mutableStateOf<Map<String, Int>>(emptyMap())
    var tagQuery by mutableStateOf("")
    var tagsLoading by mutableStateOf(initialLoading)
    var tagsError by mutableStateOf<String?>(null)
    var tagRetry by mutableIntStateOf(0)
}

@Stable
private class ComposerSheetState(
    initialConfig: ComposerSheetLaunchConfig,
    val key: String,
    val stateKey: String,
    initialInstantPair: Pair<ComposerDraft, ComposerDraftSession>?
) {
    var config by mutableStateOf(initialConfig)

    private val initialDraftSeed = initialInstantPair?.first ?: ComposerDraft("", key, initialConfig.action)

    // 将正文与标题状态从元信息草稿中解耦，并通过非内联宿主组件隔离读取，保证连续打字时 ComposerSheet 零整页重组
    var draftMeta by mutableStateOf(initialDraftSeed.copy(raw = "", title = ""))
    val titleState: MutableState<String> = mutableStateOf(initialDraftSeed.title)
    val bodyRawState: MutableState<String> = mutableStateOf(initialDraftSeed.raw)
    var externalBodyRaw by mutableStateOf(initialDraftSeed.raw)
    var externalBodySyncVersion by mutableIntStateOf(0)
    var draftSyncVersion by mutableIntStateOf(0)
    val editReasonState: MutableState<String> = mutableStateOf("")
    var session by mutableStateOf<ComposerDraftSession?>(initialInstantPair?.second)
    var originalRaw by mutableStateOf(if (initialConfig.action == ComposerAction.EDIT) initialConfig.post?.raw.orEmpty() else "")
    var originalTitle by mutableStateOf(initialConfig.topicTitle)
    var originalCategoryId by mutableStateOf<Int?>(initialConfig.initialCategoryId)
    var originalTags by mutableStateOf(initialConfig.initialTags)
    var checkingRemoteDraft by mutableStateOf(true)
    var conflictRemoteDraft by mutableStateOf<CloudDraftItem?>(null)
    var prepared by mutableStateOf(initialInstantPair != null)
    var prepareError by mutableStateOf<String?>(null)
    var prepareRetry by mutableIntStateOf(0)
    var submitting by mutableStateOf(false)
    var uploading by mutableStateOf(false)
    var draftSyncFailed by mutableStateOf(false)
    var draftSyncErrorMsg by mutableStateOf<String?>(null)
    var draftSyncBlockedByVerification by mutableStateOf(false)
    var submitError by mutableStateOf<String?>(null)
    var pendingReview by mutableStateOf(false)
    var unconfirmedDraft by mutableStateOf<ComposerDraft?>(null)
    var confirmResubmit by mutableStateOf(false)
    var showExit by mutableStateOf(false)
    var showUploadAbortConfirm by mutableStateOf(false)
    val uploadController = MarkdownUploadController()
    var pendingAfterExit by mutableStateOf<(() -> Unit)?>(null)
    var discardError by mutableStateOf<String?>(null)
    var clearDraftFailed by mutableStateOf(false)
    var showCost by mutableStateOf(false)
    var syncRetry by mutableIntStateOf(0)
    var appliedTemplate by mutableStateOf<String?>(null)
    var bodyEditRevision by mutableIntStateOf(0)
    var replyContextExpanded by mutableStateOf(false)
    var viewMode by mutableStateOf(WorkbenchViewMode.SOURCE)
    var keyboardBeforePreview by mutableStateOf(false)
    var activePicker by mutableStateOf(ActiveComposerPicker.NONE)
    var submitAttempted by mutableStateOf(false)
    var lastAppliedReplySeed by mutableStateOf(initialConfig.replyToPostNumber to initialConfig.initialRaw)

    val busy: Boolean
        get() = submitting || uploading || pendingReview

    val isEditingTopicOp: Boolean
        get() = config.action == ComposerAction.EDIT &&
            (draftMeta.postNumber ?: config.post?.postNumber) == 1 &&
            config.canEditTopicMeta &&
            (draftMeta.topicId ?: config.topicId ?: 0) > 0

    val hasTopicMetaControls: Boolean
        get() = config.action == ComposerAction.NEW_TOPIC || isEditingTopicOp

    val isUntouchedTemplateState: State<Boolean> = derivedStateOf {
        val tpl = appliedTemplate
        config.action == ComposerAction.NEW_TOPIC &&
            tpl != null &&
            draftMeta.tags.isEmpty() &&
            titleState.value.isBlank() &&
            bodyRawState.value.trim() == tpl.trim()
    }

    val hasChangesState: State<Boolean> = derivedStateOf {
        val cfg = config
        if (!prepared || isUntouchedTemplateState.value) {
            false
        } else if (cfg.action == ComposerAction.EDIT) {
            val editingOpNow = (draftMeta.postNumber ?: cfg.post?.postNumber) == 1 &&
                cfg.canEditTopicMeta &&
                (draftMeta.topicId ?: cfg.topicId ?: 0) > 0
            bodyRawState.value != originalRaw || (
                editingOpNow && (
                    titleState.value.trim() != originalTitle.trim() ||
                        draftMeta.categoryId != originalCategoryId ||
                        draftMeta.tags != originalTags
                    )
                )
        } else {
            bodyRawState.value.isNotBlank() ||
                (cfg.action == ComposerAction.NEW_TOPIC && (titleState.value.isNotBlank() || draftMeta.recipients.isNotBlank()))
        }
    }

    val visibleTitleErrorState: State<String?> = derivedStateOf {
        if (!submitAttempted) null else computeTitleValidation()
    }

    val visibleBodyErrorState: State<String?> = derivedStateOf {
        if (!submitAttempted) null else computeBodyValidation()
    }

    fun snapshotDraft(updatedAt: Long = System.currentTimeMillis()): ComposerDraft = draftMeta.copy(
        raw = bodyRawState.value,
        title = titleState.value,
        updatedAt = updatedAt
    )

    fun applyFullDraft(next: ComposerDraft, syncBodyToWorkbench: Boolean = true) {
        draftMeta = next.copy(raw = "", title = "")
        titleState.value = next.title
        bodyRawState.value = next.raw
        if (syncBodyToWorkbench) {
            externalBodyRaw = next.raw
            externalBodySyncVersion++
        }
        draftSyncVersion++
    }

    fun isDefaultTemplate(value: ComposerDraft): Boolean =
        config.action == ComposerAction.NEW_TOPIC &&
            appliedTemplate != null &&
            value.title.isBlank() &&
            value.tags.isEmpty() &&
            value.raw.trim() == appliedTemplate!!.trim()

    fun hasDraftChanges(value: ComposerDraft): Boolean =
        prepared && !isDefaultTemplate(value) &&
            if (config.action == ComposerAction.EDIT) {
                value.raw != originalRaw || (
                    isEditingTopicOp && (
                        value.title.trim() != originalTitle.trim() ||
                            value.categoryId != originalCategoryId ||
                            value.tags != originalTags
                        )
                    )
            } else {
                value.hasContent
            }

    fun clearTransientErrorsAfterEdit() {
        if (!draftSyncBlockedByVerification) {
            if (draftSyncFailed) draftSyncFailed = false
            if (draftSyncErrorMsg != null) draftSyncErrorMsg = null
        }
        if (submitError != null) submitError = null
    }

    fun updateBodyRaw(nextRaw: String) {
        if (submitting || !prepared || nextRaw == bodyRawState.value) return
        bodyEditRevision++
        bodyRawState.value = nextRaw
        draftSyncVersion++
        val snap = snapshotDraft().let { it.copy(raw = stripUnfinishedUploadPlaceholders(it.raw)) }
        session?.update(snap, keepLocal = hasDraftChanges(snap))
        clearTransientErrorsAfterEdit()
    }

    fun updateTitle(nextTitle: String) {
        if (submitting || !prepared || nextTitle == titleState.value) return
        titleState.value = nextTitle
        draftSyncVersion++
        val snap = snapshotDraft()
        session?.update(snap, keepLocal = hasDraftChanges(snap))
        clearTransientErrorsAfterEdit()
    }

    fun updateMeta(transform: (ComposerDraft) -> ComposerDraft) {
        if (submitting || !prepared) return
        val next = transform(snapshotDraft()).copy(updatedAt = System.currentTimeMillis())
        if (next.raw != bodyRawState.value) {
            bodyEditRevision++
            bodyRawState.value = next.raw
            externalBodyRaw = next.raw
            externalBodySyncVersion++
        }
        if (next.title != titleState.value) {
            titleState.value = next.title
        }
        draftMeta = next.copy(raw = "", title = "")
        draftSyncVersion++
        session?.update(next, keepLocal = hasDraftChanges(next))
        clearTransientErrorsAfterEdit()
    }

    fun computeTitleValidation(): String? {
        val cfg = config
        val currentTitle = titleState.value
        val titleLen = trimmedTextLength(currentTitle)
        val editingOpNow = cfg.action == ComposerAction.EDIT &&
            (draftMeta.postNumber ?: cfg.post?.postNumber) == 1 &&
            cfg.canEditTopicMeta &&
            (draftMeta.topicId ?: cfg.topicId ?: 0) > 0
        val validateTitle = cfg.action == ComposerAction.NEW_TOPIC ||
            (editingOpNow && currentTitle.trim() != originalTitle.trim())
        if (!prepared || !validateTitle) return null
        val titleRemaining = LinuxDoSiteRules.MIN_TOPIC_TITLE_LENGTH - titleLen
        return when {
            titleLen == 0 -> LinDoComposerCopy.REQUIRED_TITLE_HINT.text
            titleRemaining > 0 -> LinDoComposerCopy.TITLE_CHARS_REMAINING.format(titleRemaining)
            else -> null
        }
    }

    fun computeBodyValidation(): String? {
        val currentRaw = bodyRawState.value
        if (uploading || hasUnfinishedUploadPlaceholder(currentRaw)) {
            return UPLOAD_IN_PROGRESS_SUBMIT_BLOCK_HINT
        }
        if (!prepared || (config.action == ComposerAction.EDIT && currentRaw == originalRaw)) return null
        val rawLen = trimmedTextLength(currentRaw)
        val bodyRemaining = LinuxDoSiteRules.MIN_POST_RAW_LENGTH - rawLen
        return when {
            rawLen == 0 -> if (config.action == ComposerAction.REPLY) {
                LinDoComposerCopy.REQUIRED_REPLY_HINT.text
            } else {
                LinDoComposerCopy.REQUIRED_BODY_HINT.text
            }
            bodyRemaining > 0 -> LinDoComposerCopy.BODY_CHARS_REMAINING.format(bodyRemaining)
            else -> null
        }
    }
}

private suspend fun publishComposerDraft(
    state: ComposerSheetState,
    snapshot: ComposerDraft
): PostSubmission<ComposerPublished>? {
    val cfg = state.config
    val activeSession = state.session ?: return null
    return activeSession.publish {
        when (cfg.action) {
            ComposerAction.NEW_TOPIC -> when (val submission = LinuxDoRepository.createTopic(
                snapshot.title, snapshot.raw, snapshot.categoryId ?: cfg.initialCategoryId, snapshot.tags, snapshot.key
            )) {
                is PostSubmission.Published -> PostSubmission.Published(
                    ComposerPublished(
                        topicId = submission.value,
                        title = snapshot.title.trim(),
                        updatedCategoryId = snapshot.categoryId ?: cfg.initialCategoryId,
                        updatedTags = snapshot.tags
                    )
                )
                PostSubmission.PendingReview -> PostSubmission.PendingReview
            }
            ComposerAction.REPLY -> when (val submission = LinuxDoRepository.createPost(
                snapshot.topicId ?: throw ApiMutationException(LinDoComposerCopy.TOPIC_META_INCOMPLETE.text),
                snapshot.raw, snapshot.replyToPostNumber, snapshot.key
            )) {
                is PostSubmission.Published -> PostSubmission.Published(
                    ComposerPublished(
                        topicId = snapshot.topicId,
                        post = submission.value.copy(raw = snapshot.raw)
                    )
                )
                PostSubmission.PendingReview -> PostSubmission.PendingReview
            }
            ComposerAction.EDIT -> {
                val resolvedTopicId = snapshot.topicId ?: cfg.topicId
                val editingOp = state.isEditingTopicOp && (resolvedTopicId ?: 0) > 0
                val metaChanged = editingOp && (
                    snapshot.title.trim() != state.originalTitle.trim() ||
                        snapshot.categoryId != state.originalCategoryId ||
                        snapshot.tags != state.originalTags
                    )
                if (metaChanged) {
                    val metaOk = LinuxDoRepository.updateTopicMetadata(
                        resolvedTopicId!!,
                        snapshot.title.trim(),
                        snapshot.categoryId,
                        snapshot.tags
                    )
                    if (!metaOk) {
                        throw ApiMutationException(LinDoComposerCopy.TOPIC_META_UPDATE_FAILED.text)
                    }
                    state.originalTitle = snapshot.title.trim()
                    state.originalCategoryId = snapshot.categoryId
                    state.originalTags = snapshot.tags
                }
                if (!editingOp || snapshot.raw != state.originalRaw) {
                    val updatedPost = LinuxDoRepository.updatePost(
                        snapshot.postId ?: throw ApiMutationException(LinDoComposerCopy.POST_META_INCOMPLETE.text),
                        snapshot.raw,
                        editReason = state.editReasonState.value.trim()
                    ) ?: throw PostSubmissionUnconfirmed()
                    PostSubmission.Published(
                        ComposerPublished(
                            topicId = resolvedTopicId,
                            title = if (editingOp) snapshot.title.trim() else null,
                            post = updatedPost.copy(raw = snapshot.raw, topicId = resolvedTopicId ?: 0),
                            updatedCategoryId = if (editingOp) snapshot.categoryId else null,
                            updatedTags = if (editingOp) snapshot.tags else null
                        )
                    )
                } else {
                    PostSubmission.Published(
                        ComposerPublished(
                            topicId = resolvedTopicId,
                            title = snapshot.title.trim(),
                            post = cfg.post,
                            updatedCategoryId = snapshot.categoryId,
                            updatedTags = snapshot.tags
                        )
                    )
                }
            }
        }
    }
}

/**
 * 全新设计的旗舰级移动端创作工作台 (`ComposerSheet`)：
 * 1. 顶栏一体化：左侧关闭 + 标题/上下文副标题 + 右侧「编辑 | 预览」胶囊切换 + 醒目「发布」主按钮；
 * 2. 新建话题元数据精简为单行胶囊栏（`● 版块 ▾` + `#标签`），按需展开网格选择器，告别多行杂乱堆叠；
 * 3. 中部 `Modifier.weight(1f)` 无边框全画布沉浸式书写区，随软键盘弹性伸缩；
 * 4. 底部工具栏常驻吸附在软键盘上方，绝不因外层滚动而消失。
 *
 * 注：入口函数仅做不可变配置打包并委托至 [ComposerSheetImpl]，确保所有函数 DEX 寄存器数量远低于 256，
 * 避免 AGP D8 8-bit 寄存器截断引发 ART `VerifyError`。
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ComposerSheet(
    action: ComposerAction,
    topicId: Int? = null,
    topicTitle: String = "",
    topicDetail: TopicDetailModel? = null,
    replyToPostNumber: Int? = null,
    replyToUsername: String? = null,
    replyToDisplayName: String? = null,
    replyToAvatarUrl: String? = null,
    replyToAnimatedAvatar: String? = null,
    replyToPreview: InlineReplyPreview? = null,
    post: PostItemModel? = null,
    accountUsername: String? = null,
    initialRaw: String = "",
    initialCategoryId: Int = 4,
    initialDraft: CloudDraftItem? = null,
    initialTags: List<String> = emptyList(),
    canEditTopicMeta: Boolean = false,
    exitInterceptor: ComposerExitInterceptor? = null,
    onDismiss: () -> Unit,
    onOpenPendingReview: (() -> Unit)? = null,
    onPublished: (ComposerPublished) -> Unit
) {
    val config = ComposerSheetLaunchConfig(
        action = action,
        topicId = topicId,
        topicTitle = topicTitle,
        topicDetail = topicDetail,
        replyToPostNumber = replyToPostNumber,
        replyToUsername = replyToUsername,
        replyToDisplayName = replyToDisplayName,
        replyToAvatarUrl = replyToAvatarUrl,
        replyToAnimatedAvatar = replyToAnimatedAvatar,
        replyToPreview = replyToPreview,
        post = post,
        accountUsername = accountUsername,
        initialRaw = initialRaw,
        initialCategoryId = initialCategoryId,
        initialDraft = initialDraft,
        initialTags = initialTags,
        canEditTopicMeta = canEditTopicMeta,
        exitInterceptor = exitInterceptor
    )
    ComposerSheetImpl(
        config = config,
        onDismiss = onDismiss,
        onOpenPendingReview = onOpenPendingReview,
        onPublished = onPublished
    )
}

@Composable
private fun ComposerSheetImpl(
    config: ComposerSheetLaunchConfig,
    onDismiss: () -> Unit,
    onOpenPendingReview: (() -> Unit)?,
    onPublished: (ComposerPublished) -> Unit
) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val openWebUrl = LocalOpenInAppWebUrl.current
    val ownerScopeKey = config.accountUsername ?: UserApiKeyAuthManager.currentUser?.username.orEmpty()
    val key = when (config.action) {
        ComposerAction.NEW_TOPIC -> "new_topic"
        ComposerAction.REPLY -> "topic_${config.topicId}"
        ComposerAction.EDIT -> config.initialDraft?.draftKey ?: "edit_post_${config.post?.id}"
    }
    val stateKey = "$ownerScopeKey:$key"
    val immediateOwner = remember(config.accountUsername, ownerScopeKey) {
        config.accountUsername?.takeIf { it.isNotBlank() }
            ?: UserApiKeyAuthManager.currentUser?.username?.takeIf { it.isNotBlank() && it != "linuxdo_user" }
    }
    val state = remember(stateKey) {
        val instantPair = if (immediateOwner != null && (config.action != ComposerAction.EDIT || config.post?.raw != null)) {
            val initSourceRaw = config.post?.raw.orEmpty()
            val initDraft = buildHydratedComposerDraft(
                config = config,
                key = key,
                owner = immediateOwner,
                sourceRaw = initSourceRaw,
                resolvedPostNumber = config.post?.postNumber
            )
            val initSession = ComposerDraftSession(
                initDraft,
                initialExistsOnServer = config.initialDraft?.sequenceKnown == true
            )
            if (initDraft.hasContent && (config.action != ComposerAction.EDIT || initDraft.raw != initSourceRaw)) {
                initSession.update(initDraft, fromUserEdit = false)
            }
            initDraft to initSession
        } else {
            null
        }
        ComposerSheetState(config, key, stateKey, instantPair)
    }
    if (state.config != config) {
        state.config = config
    }

    val tagState = remember(stateKey, state.draftMeta.categoryId) {
        ComposerCategoryTagState(
            initialLoading = config.action == ComposerAction.NEW_TOPIC || config.canEditTopicMeta
        )
    }
    val imeVisible by rememberImeVisibleState()
    val titleFocusRequester = remember { androidx.compose.ui.focus.FocusRequester() }
    val bodyFocusRequester = remember { androidx.compose.ui.focus.FocusRequester() }

    val finishExit: () -> Unit = {
        val after = state.pendingAfterExit
        state.pendingAfterExit = null
        onDismiss()
        after?.invoke()
    }
    val exitEditor: ((() -> Unit)?) -> Unit = { after ->
        if (state.uploading) {
            keyboard?.hide()
            state.pendingAfterExit = after
            state.showUploadAbortConfirm = true
        } else if (!state.busy) {
            keyboard?.hide()
            state.pendingAfterExit = after
            if (state.hasDraftChanges(state.snapshotDraft())) {
                state.showExit = true
            } else {
                val active = state.session
                if (active == null || (!active.userModifiedInSession && !(config.action == ComposerAction.EDIT && active.existsOnServer))) {
                    finishExit()
                } else {
                    state.submitting = true
                    scope.launch {
                        try {
                            active.closeClearedDraft()
                            finishExit()
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            state.clearDraftFailed = true
                        } finally {
                            state.submitting = false
                        }
                    }
                }
            }
        }
    }
    val requestClose: () -> Unit = {
        if (state.uploading) {
            if (state.activePicker != ActiveComposerPicker.NONE) {
                state.activePicker = ActiveComposerPicker.NONE
            } else {
                exitEditor(null)
            }
        } else if (!state.busy) {
            when {
                state.activePicker != ActiveComposerPicker.NONE -> state.activePicker = ActiveComposerPicker.NONE
                state.viewMode == WorkbenchViewMode.PREVIEW -> state.viewMode = WorkbenchViewMode.SOURCE
                else -> exitEditor(null)
            }
        }
    }

    ComposerSheetEffects(
        state = state,
        tagState = tagState,
        onExitEditor = exitEditor
    )

    val validateTags = config.action == ComposerAction.NEW_TOPIC || (state.isEditingTopicOp && (
        state.draftMeta.categoryId != state.originalCategoryId || state.draftMeta.tags != state.originalTags
        ))
    val tagValidationOk = !validateTags || (
        !tagState.tagsLoading &&
            tagState.tagChoices.requiredGroup == null &&
            tagState.tagChoices.forbiddenMessage == null
        )
    val needsVerification = state.submitError.isSiteVerificationError()
    val hasChanges by state.hasChangesState
    val hasUnfinishedUploadInRaw = hasUnfinishedUploadPlaceholder(state.bodyRawState.value)
    val canClickSubmit = state.prepared && state.conflictRemoteDraft == null && !state.busy &&
        !hasUnfinishedUploadInRaw &&
        !needsVerification && !PlatformSessionRecovery.verifying &&
        !(validateTags && tagState.tagsLoading) &&
        (config.action != ComposerAction.EDIT || hasChanges)

    val submit: (Boolean) -> Unit = { allowResubmit ->
        val canSubmitNow = canClickSubmit &&
            state.computeTitleValidation() == null &&
            state.computeBodyValidation() == null &&
            tagValidationOk
        if (canSubmitNow && !state.submitting) {
            val snapshot = state.snapshotDraft()
            val previous = state.unconfirmedDraft
            if (!allowResubmit && previous != null && previous.raw == snapshot.raw && previous.title == snapshot.title &&
                previous.categoryId == snapshot.categoryId && previous.tags == snapshot.tags
            ) {
                state.confirmResubmit = true
            } else {
                state.submitting = true
                state.submitError = null
                scope.launch {
                    try {
                        when (val result = publishComposerDraft(state, snapshot)) {
                            is PostSubmission.Published -> {
                                focusManager.clearFocus(force = true)
                                keyboard?.hide()
                                onPublished(result.value)
                            }
                            PostSubmission.PendingReview -> {
                                focusManager.clearFocus(force = true)
                                keyboard?.hide()
                                state.pendingReview = true
                            }
                            null -> throw PostSubmissionUnconfirmed()
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        if (error is PostSubmissionUnconfirmed) state.unconfirmedDraft = snapshot
                        val errMsg = error.message ?: LinDoComposerCopy.SUBMIT_FAILED_KEPT.text
                        state.submitError = errMsg
                        LinDoDiagnosticLogger.warn(
                            category = DiagnosticCategory.SYSTEM,
                            tag = "ComposerSubmit",
                            message = "Publish failed (action=${config.action.name}, unconfirmed=${error is PostSubmissionUnconfirmed}, err=${error::class.java.simpleName}: ${errMsg.take(140)})"
                        )
                        if (errMsg.isSiteVerificationError()) {
                            focusManager.clearFocus(force = true)
                            keyboard?.hide()
                            if (!NetworkRecoveryPolicy.enabled && openWebUrl != null && !PlatformSessionRecovery.verifying) {
                                openWebUrl.invoke("https://linux.do/challenge#lindo-verify")
                            }
                        }
                    } finally {
                        state.submitting = false
                    }
                }
            }
        }
    }

    val handleSubmitClick: () -> Unit = {
        if (canClickSubmit && !state.submitting && !(state.hasTopicMetaControls && tagState.tagsLoading)) {
            val missingTitle = state.hasTopicMetaControls && state.computeTitleValidation() != null
            val missingTag = state.hasTopicMetaControls && !tagValidationOk
            val missingBody = state.computeBodyValidation() != null
            if (missingTitle || missingTag || missingBody) {
                state.submitAttempted = true
                if (state.viewMode == WorkbenchViewMode.PREVIEW) {
                    state.viewMode = WorkbenchViewMode.SOURCE
                }
                when {
                    missingTitle -> runCatching { titleFocusRequester.requestFocus() }
                    missingTag -> {
                        keyboard?.hide()
                        state.activePicker = ActiveComposerPicker.TAG
                    }
                    missingBody -> runCatching { bodyFocusRequester.requestFocus() }
                }
            } else if (
                (config.action == ComposerAction.NEW_TOPIC && LinuxDoSiteRules.requiresTopicCostConfirmation(state.draftMeta.tags)) ||
                (config.action == ComposerAction.REPLY && (config.topicDetail?.replyCost ?: 0) > 0)
            ) {
                state.showCost = true
            } else {
                submit(false)
            }
        }
    }

    val actionLabel = when (config.action) {
        ComposerAction.NEW_TOPIC -> LinDoCommonCopy.PUBLISH.text
        ComposerAction.REPLY -> LinDoCommonCopy.SEND.text
        ComposerAction.EDIT -> LinDoCommonCopy.SAVE.text
    }

    LinDoFullScreenPage(
        onBack = requestClose,
        containerColor = palette.cardSurface
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            ComposerSheetHeader(
                state = state,
                hasChanges = hasChanges,
                onBack = requestClose
            )
            HorizontalDivider(color = palette.hairline, thickness = 0.5.dp)

            when {
                state.prepareError != null -> {
                    val prepNeedsVerify = state.prepareError.isSiteVerificationError() && openWebUrl != null
                    Box(Modifier.weight(1f).fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                        LinDoLoadFailure(
                            message = state.prepareError!!,
                            onRetry = {
                                if (prepNeedsVerify) {
                                    openWebUrl?.invoke("https://linux.do/")
                                } else {
                                    state.prepareRetry++
                                }
                            }
                        )
                    }
                }
                !state.prepared -> {
                    Box(Modifier.weight(1f).fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                        LinDoLoadingIndicator(label = LinDoCommonCopy.LOADING.text)
                    }
                }
                else -> {
                    if (config.action == ComposerAction.REPLY) {
                        ComposerReplyContextCard(state = state)
                        ComposerLotteryReplyNoticeBanner(topicDetail = config.topicDetail)
                    }
                    if (state.hasTopicMetaControls) {
                        ComposerTopicMetaSection(
                            state = state,
                            tagState = tagState,
                            imeVisible = imeVisible,
                            titleFocusRequester = titleFocusRequester,
                            onHideKeyboard = { keyboard?.hide() }
                        )
                    }
                    state.conflictRemoteDraft?.let { remote ->
                        ComposerCloudConflictBanner(state = state, remote = remote)
                    }
                    if (needsVerification && openWebUrl != null) {
                        VerificationInlineStatus(
                            onVerify = { openWebUrl.invoke("https://linux.do/") },
                            modifier = Modifier.padding(horizontal = 14.dp)
                        )
                    }
                    val currentSubmitError = state.submitError
                    if (currentSubmitError != null && !currentSubmitError.isSiteVerificationError()) {
                        Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) {
                            LinDoFeedbackRow(currentSubmitError, LinDoMascotState.NetworkError)
                        }
                    }
                    if (config.action == ComposerAction.EDIT) {
                        ComposerEditReasonFieldSlot(
                            editReasonState = state.editReasonState,
                            enabled = !state.submitting
                        )
                    }
                    ComposerWorkbenchSection(
                        state = state,
                        actionLabel = actionLabel,
                        canClickSubmit = canClickSubmit,
                        imeVisible = imeVisible,
                        bodyFocusRequester = bodyFocusRequester,
                        onHideKeyboard = { keyboard?.hide() },
                        onSubmitClick = handleSubmitClick,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }
    }

    ComposerSheetDialogs(
        state = state,
        scope = scope,
        onHideKeyboard = { keyboard?.hide() },
        onDismiss = onDismiss,
        onFinishExit = finishExit,
        onExitEditor = exitEditor,
        onOpenPendingReview = onOpenPendingReview,
        onSubmit = submit
    )
}

@Composable
private fun ComposerSheetEffects(
    state: ComposerSheetState,
    tagState: ComposerCategoryTagState,
    onExitEditor: ((() -> Unit)?) -> Unit
) {
    val config = state.config
    val stateKey = state.stateKey
    LaunchedEffect(stateKey) {
        LinDoDiagnosticLogger.recordBreadcrumb("UI", "composer=${config.action.name}")
    }
    val categoryCatalogVer = LinuxDoRepository.categoryCatalogVersion
    val netRestoreVer = LocalLinDoNetworkRestoreVersion.current
    var baselineNetRestoreVer by remember(stateKey) { mutableIntStateOf(netRestoreVer) }
    LaunchedEffect(netRestoreVer) {
        if (netRestoreVer == baselineNetRestoreVer) return@LaunchedEffect
        baselineNetRestoreVer = netRestoreVer
        if (state.prepareError != null && !state.prepareError.isSiteVerificationError()) {
            state.prepareRetry++
        }
        if (state.draftSyncFailed && !state.draftSyncBlockedByVerification) {
            state.draftSyncErrorMsg = null
            state.draftSyncFailed = false
            state.syncRetry++
        }
        if (tagState.tagsError != null && !tagState.tagsError.isSiteVerificationError()) {
            tagState.tagRetry++
        }
    }

    val siteVerifyVer = do_.linux.lindo.ui.components.LocalSiteVerificationRestoreVersion.current
    var baselineSiteVerifyVer by remember(stateKey) { mutableIntStateOf(siteVerifyVer) }
    LaunchedEffect(siteVerifyVer) {
        if (siteVerifyVer == baselineSiteVerifyVer) return@LaunchedEffect
        baselineSiteVerifyVer = siteVerifyVer
        if (state.prepareError != null) state.prepareRetry++
        if (state.submitError.isVerificationRecoverableError()) state.submitError = null
        if (state.discardError.isVerificationRecoverableError()) state.discardError = null
        if (state.draftSyncFailed || state.draftSyncBlockedByVerification) {
            state.draftSyncBlockedByVerification = false
            state.draftSyncErrorMsg = null
            state.draftSyncFailed = false
            state.syncRetry++
        }
        if (tagState.tagsError != null) tagState.tagRetry++
    }

    val latestExternalExitHandler by rememberUpdatedState<(() -> Unit) -> Unit> { proceed ->
        onExitEditor(proceed)
    }
    DisposableEffect(config.exitInterceptor) {
        val currentHandler: (() -> Unit) -> Unit = { proceed -> latestExternalExitHandler(proceed) }
        config.exitInterceptor?.tryExitHandler = currentHandler
        onDispose {
            if (config.exitInterceptor?.tryExitHandler === currentHandler) {
                config.exitInterceptor.tryExitHandler = null
            }
        }
    }

    val hasChanges by state.hasChangesState
    val latestHasChangesForDispose by rememberUpdatedState(
        hasChanges && !state.checkingRemoteDraft && state.conflictRemoteDraft == null
    )
    val latestSessionForDispose by rememberUpdatedState(state.session)
    DisposableEffect(stateKey) {
        onDispose {
            val s = latestSessionForDispose
            if (latestHasChangesForDispose && s != null && s.userModifiedInSession) {
                s.syncInBackground()
            }
        }
    }

    LaunchedEffect(config.replyToPostNumber, config.initialRaw) {
        val nextSeed = config.replyToPostNumber to config.initialRaw
        if (nextSeed == state.lastAppliedReplySeed) return@LaunchedEffect
        state.lastAppliedReplySeed = nextSeed
        if (state.prepared && config.action == ComposerAction.REPLY) {
            val currentRaw = state.bodyRawState.value
            val quote = config.initialRaw.trimEnd()
            val mergedRaw = when {
                quote.isBlank() -> currentRaw
                currentRaw.trimEnd().endsWith(quote) -> currentRaw.trimEnd() + "\n\n"
                quote in currentRaw -> currentRaw
                currentRaw.isBlank() -> config.initialRaw
                else -> currentRaw.trimEnd('\n') + "\n\n" + config.initialRaw
            }
            val updated = state.snapshotDraft().copy(
                raw = mergedRaw,
                replyToPostNumber = config.replyToPostNumber,
                replyToUsername = config.replyToUsername,
                updatedAt = System.currentTimeMillis()
            )
            state.applyFullDraft(updated, syncBodyToWorkbench = true)
            state.session?.update(updated, fromUserEdit = false)
        }
    }

    LaunchedEffect(stateKey, state.prepareRetry) {
        val cfg = state.config
        state.checkingRemoteDraft = true
        val alreadyPreparedInstantly = state.prepared && state.session != null && state.prepareError == null
        if (!alreadyPreparedInstantly) {
            state.prepared = false
        }
        state.prepareError = null
        try {
            val activeSession: ComposerDraftSession = if (alreadyPreparedInstantly && state.session != null) {
                state.session!!
            } else {
                val owner = cfg.accountUsername ?: UserApiKeyAuthManager.currentUser?.username
                    ?: LinuxDoRepository.fetchCurrentUserProfile()?.username
                    ?: throw ApiMutationException(LinDoComposerCopy.CANNOT_READ_ACCOUNT_RETRY.text)
                val editingId = cfg.post?.id ?: cfg.initialDraft?.postId
                val sourcePost = if (cfg.action == ComposerAction.EDIT) {
                    cfg.post?.takeIf { it.raw != null } ?: editingId?.let { LinuxDoRepository.fetchPostForEditing(it) }
                        ?: throw ApiMutationException(LinDoComposerCopy.CANNOT_READ_RAW_POST_RETRY.text)
                } else null
                state.originalRaw = sourcePost?.raw ?: ""
                state.originalTitle = cfg.topicTitle
                state.originalCategoryId = cfg.initialCategoryId
                state.originalTags = cfg.initialTags
                val hydratedLocal = buildHydratedComposerDraft(
                    config = cfg,
                    key = state.key,
                    owner = owner,
                    sourceRaw = state.originalRaw,
                    resolvedPostNumber = cfg.post?.postNumber ?: sourcePost?.postNumber
                ).let { d ->
                    if (d.topicId == null && sourcePost?.topicId != null && sourcePost.topicId > 0) {
                        d.copy(topicId = sourcePost.topicId)
                    } else d
                }
                state.applyFullDraft(hydratedLocal, syncBodyToWorkbench = true)
                val created = ComposerDraftSession(
                    hydratedLocal,
                    initialExistsOnServer = cfg.initialDraft?.sequenceKnown == true
                )
                state.session = created
                state.prepared = true
                created
            }

            if ((cfg.initialDraft == null || !cfg.initialDraft.sequenceKnown) &&
                !LinuxDoRepository.isChallengeCooldownActive() &&
                !LinuxDoRepository.isRateLimitedNow()
            ) {
                val remoteConflict = runCatching {
                    activeSession.prepareWithRemote(
                        untouchedBaselineRaw = if (cfg.action == ComposerAction.EDIT) state.originalRaw else state.appliedTemplate
                    )
                }.getOrNull()
                if (!activeSession.userModifiedInSession && remoteConflict == null && activeSession.existsOnServer) {
                    if (state.appliedTemplate != null && activeSession.current.raw.trim() != state.appliedTemplate!!.trim()) {
                        state.appliedTemplate = null
                    }
                    state.applyFullDraft(activeSession.current, syncBodyToWorkbench = true)
                } else if (activeSession.savedSequence != null && state.draftMeta.sequence != activeSession.savedSequence) {
                    state.draftMeta = state.draftMeta.copy(sequence = activeSession.savedSequence)
                }
                state.conflictRemoteDraft = remoteConflict
            } else {
                state.conflictRemoteDraft = null
            }
            state.prepared = true
            val currentOnOpen = state.snapshotDraft()
            val isUntouchedOnOpen = cfg.action == ComposerAction.NEW_TOPIC &&
                state.appliedTemplate != null &&
                currentOnOpen.raw.trim() == state.appliedTemplate!!.trim() &&
                currentOnOpen.title.isBlank() &&
                currentOnOpen.tags.isEmpty()
            val editMetaChangedOnOpen = cfg.action == ComposerAction.EDIT &&
                (currentOnOpen.postNumber ?: cfg.post?.postNumber) == 1 &&
                cfg.canEditTopicMeta &&
                (currentOnOpen.topicId ?: cfg.topicId ?: 0) > 0 &&
                (currentOnOpen.title.trim() != state.originalTitle.trim() ||
                    currentOnOpen.categoryId != state.originalCategoryId ||
                    currentOnOpen.tags != state.originalTags)
            if (
                state.conflictRemoteDraft == null &&
                !isUntouchedOnOpen &&
                currentOnOpen.hasContent &&
                !activeSession.userModifiedInSession &&
                (cfg.action != ComposerAction.EDIT || currentOnOpen.raw != state.originalRaw || editMetaChangedOnOpen)
            ) {
                activeSession.update(currentOnOpen, fromUserEdit = false)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!state.prepared) {
                state.prepareError = error.message ?: LinDoComposerCopy.CANNOT_OPEN_COMPOSER_RETRY.text
            }
        } finally {
            state.checkingRemoteDraft = false
        }
    }

    LaunchedEffect(state.prepared, state.draftMeta.categoryId, categoryCatalogVer) {
        if (!state.prepared || config.action != ComposerAction.NEW_TOPIC) return@LaunchedEffect
        if (LinuxDoRepository.findCategoryById(state.draftMeta.categoryId) == null) {
            val fallback = LinuxDoRepository.categories.firstOrNull {
                it.id > 0 && (it.isVerifiedFromServer || !it.readRestricted)
            } ?: LinuxDoRepository.categories.firstOrNull()
            if (fallback != null && state.draftMeta.categoryId != fallback.id) {
                state.draftMeta = state.draftMeta.copy(categoryId = fallback.id)
                val snap = state.snapshotDraft()
                if (snap.hasContent && !state.isUntouchedTemplateState.value && state.conflictRemoteDraft == null) {
                    state.session?.update(snap)
                }
            }
        }
    }

    LaunchedEffect(
        stateKey,
        state.prepared,
        state.syncRetry,
        state.checkingRemoteDraft,
        state.conflictRemoteDraft,
        state.draftSyncBlockedByVerification
    ) {
        if (state.checkingRemoteDraft || !state.prepared || state.conflictRemoteDraft != null || state.draftSyncBlockedByVerification) {
            return@LaunchedEffect
        }
        androidx.compose.runtime.snapshotFlow { state.draftSyncVersion }
            .collectLatest {
                if (!state.hasChangesState.value || state.isUntouchedTemplateState.value) return@collectLatest
                if (trimmedTextLength(state.bodyRawState.value) < 5) return@collectLatest
                delay(8_000L)
                if (!state.hasChangesState.value || state.isUntouchedTemplateState.value ||
                    state.conflictRemoteDraft != null || state.draftSyncBlockedByVerification
                ) return@collectLatest
                if (LinuxDoRepository.isChallengeCooldownActive() || LinuxDoRepository.isRateLimitedNow()) return@collectLatest
                try {
                    val ok = state.session?.sync() == true
                    state.draftSyncFailed = !ok
                    if (ok) {
                        state.draftSyncBlockedByVerification = false
                        state.draftSyncErrorMsg = null
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    state.draftSyncFailed = true
                    val needsSiteVerify = (error is ApiReadException && error.kind == ApiFailureKind.Verification) ||
                        error.message.isSiteVerificationError()
                    state.draftSyncBlockedByVerification = needsSiteVerify
                    state.draftSyncErrorMsg = null
                }
            }
    }

    val requiredGroupSelectedTagsKey = if (tagState.tagChoices.requiredGroup != null) state.draftMeta.tags else emptyList()
    LaunchedEffect(
        state.draftMeta.categoryId,
        requiredGroupSelectedTagsKey,
        tagState.tagQuery,
        tagState.tagRetry,
        state.prepared,
        state.hasTopicMetaControls
    ) {
        if (!state.prepared || !state.hasTopicMetaControls) return@LaunchedEffect
        val hadExistingOptions = tagState.accumulatedTagOptions.isNotEmpty()
        if (!hadExistingOptions) tagState.tagsLoading = true
        tagState.tagsError = null
        try {
            val cleanQuery = tagState.tagQuery.trim()
            if (cleanQuery.isNotEmpty()) delay(220)
            val selected = state.draftMeta.tags.associateWith { tagState.tagIds[it] }
            val fetched = kotlinx.coroutines.withTimeoutOrNull(6_500L) {
                LinuxDoRepository.fetchCategoryAllowedTags(
                    state.draftMeta.categoryId ?: config.initialCategoryId,
                    cleanQuery,
                    selected
                )
            } ?: throw ApiMutationException(LinDoComposerCopy.TAGS_TEMP_UNAVAILABLE.text)
            val mergedMap = linkedMapOf<String, ComposerTagOption>()
            tagState.accumulatedTagOptions.forEach { mergedMap[it.name] = it }
            fetched.options.forEach { mergedMap[it.name] = it }
            val mergedOptions = mergedMap.values.toList()
            tagState.accumulatedTagOptions = mergedOptions
            val displayOptions = if (cleanQuery.isEmpty()) {
                mergedOptions
            } else {
                val queryMap = linkedMapOf<String, ComposerTagOption>()
                fetched.options.forEach { queryMap[it.name] = it }
                mergedOptions.forEach { opt ->
                    if (opt.name.contains(cleanQuery, ignoreCase = true) && !queryMap.containsKey(opt.name)) {
                        queryMap[opt.name] = opt
                    }
                }
                queryMap.values.toList()
            }
            tagState.tagChoices = fetched.copy(options = displayOptions)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!hadExistingOptions) {
                tagState.tagsError = error.message ?: LinDoComposerCopy.TAGS_LOAD_FAILED.text
            }
        } finally {
            tagState.tagsLoading = false
        }
    }

    LaunchedEffect(state.draftMeta.categoryId, state.prepared) {
        if (!state.prepared || config.action != ComposerAction.NEW_TOPIC) return@LaunchedEffect
        val category = state.draftMeta.categoryId ?: return@LaunchedEffect
        val currentRaw = state.bodyRawState.value
        val canReplaceWithTemplate = currentRaw.isBlank() ||
            (state.appliedTemplate != null && currentRaw.trim() == state.appliedTemplate!!.trim())
        if (!canReplaceWithTemplate) return@LaunchedEffect
        val beforeLookup = state.bodyEditRevision
        val template = runCatching { LinuxDoRepository.fetchCategoryTopicTemplate(category) }.getOrNull().orEmpty()
        val latestRaw = state.bodyRawState.value
        if (state.draftMeta.categoryId == category &&
            state.bodyEditRevision == beforeLookup &&
            (latestRaw.isBlank() || (state.appliedTemplate != null && latestRaw.trim() == state.appliedTemplate!!.trim()))
        ) {
            state.appliedTemplate = template.takeIf { it.isNotBlank() }
            state.bodyRawState.value = template
            state.externalBodyRaw = template
            state.externalBodySyncVersion++
        }
    }

    LaunchedEffect(state.draftMeta.categoryId) {
        state.submitAttempted = false
    }
}

@Composable
private fun ComposerSheetHeader(
    state: ComposerSheetState,
    hasChanges: Boolean,
    onBack: () -> Unit
) {
    val palette = LocalPalette.current
    val action = state.config.action
    val headerTitle = when {
        action == ComposerAction.NEW_TOPIC -> LinDoComposerCopy.HEADER_NEW_TOPIC.text
        state.isEditingTopicOp -> LinDoComposerCopy.HEADER_EDIT_TOPIC.text
        action == ComposerAction.EDIT -> state.draftMeta.postNumber?.takeIf { it > 1 }
            ?.let { LinDoComposerCopy.HEADER_EDIT_REPLY_FLOOR.format(it) } ?: LinDoComposerCopy.HEADER_EDIT_POST.text
        else -> if (state.draftMeta.replyToPostNumber == null) {
            LinDoComposerCopy.HEADER_REPLY_TOPIC.text
        } else {
            LinDoComposerCopy.HEADER_REPLY.text
        }
    }
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(end = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(enabled = !state.submitting && !state.pendingReview, onClick = onBack) {
            Icon(LinDoIcons.ArrowLeft, LinDoCommonCopy.BACK.text, tint = palette.inkPrimary, modifier = Modifier.size(20.dp))
        }
        Text(
            headerTitle,
            color = palette.inkPrimary,
            fontSize = 16.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (state.prepared && state.prepareError == null) {
            if (state.draftSyncFailed && !state.draftSyncBlockedByVerification) {
                Text(
                    text = "草稿同步重试",
                    color = MaterialTheme.colorScheme.error,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier
                        .clip(CircleShape)
                        .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand)
                        .clickable(enabled = !state.busy) {
                            state.draftSyncFailed = false
                            state.draftSyncErrorMsg = null
                            state.syncRetry++
                        }
                        .padding(horizontal = 8.dp, vertical = 4.dp)
                )
            } else if (hasChanges) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(palette.brandGold)
                    )
                    Text(
                        text = if (action == ComposerAction.EDIT) "有未保存修改" else "草稿已暂存",
                        color = palette.inkTertiary,
                        fontSize = 11.5.sp,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@Composable
private fun ComposerReplyContextCard(state: ComposerSheetState) {
    val palette = LocalPalette.current
    val config = state.config
    val floor = state.draftMeta.replyToPostNumber
    val sameFloor = floor == config.replyToPostNumber
    if (!sameFloor && config.initialDraft == null) {
        TextButton(enabled = !state.busy, onClick = {
            state.draftMeta = state.draftMeta.copy(
                replyToPostNumber = config.replyToPostNumber,
                replyToUsername = config.replyToUsername
            )
            state.session?.update(state.snapshotDraft())
        }) {
            Text(config.replyToPostNumber?.let { "将当前草稿改为回复第 ${it} 楼" } ?: "将当前草稿改为回复话题")
        }
    }
    val name = config.replyToDisplayName?.takeIf { sameFloor && it.isNotBlank() }
        ?: state.draftMeta.replyToUsername?.takeIf { it.isNotBlank() }
    val preview = config.replyToPreview.takeIf { floor != null && sameFloor }
    val snippet = if (floor == null) config.topicTitle else preview?.referenceText.orEmpty()
    if (floor != null || snippet.isNotBlank()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(topEnd = 10.dp, bottomEnd = 10.dp))
                    .background(palette.subtleSurface)
                    .then(
                        if (snippet.isNotBlank()) {
                            Modifier
                                .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand)
                                .clickable { state.replyContextExpanded = !state.replyContextExpanded }
                        } else {
                            Modifier
                        }
                    ),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Spacer(
                    Modifier.align(Alignment.Top)
                        .padding(top = 9.dp)
                        .size(width = 2.dp, height = 24.dp)
                        .background(palette.brandGold)
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 11.dp, vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        if (name != null) {
                            GoogleAccountRingAvatar(
                                letter = name,
                                username = state.draftMeta.replyToUsername ?: name,
                                avatarUrl = config.replyToAvatarUrl.takeIf { sameFloor },
                                animatedAvatar = config.replyToAnimatedAvatar.takeIf { sameFloor },
                                avatarSize = 19.dp,
                                strokeWidth = 0.dp
                            )
                        }
                        Text(
                            text = when {
                                floor != null && name != null -> LinDoReaderCopy.REPLY_TARGET_USER_FLOOR.format(name, floor)
                                floor == 1 -> LinDoComposerCopy.REPLY_OP.text
                                floor != null -> LinDoComposerCopy.REPLY_FLOOR_NUMBER.format(floor)
                                name != null -> "${LinDoComposerCopy.HEADER_REPLY_TOPIC.text} · $name"
                                else -> LinDoComposerCopy.HEADER_REPLY_TOPIC.text
                            },
                            color = palette.inkSecondary,
                            fontWeight = FontWeight.Medium,
                            fontSize = 12.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        preview?.media?.firstOrNull()?.let { ReplyPreviewMark(it) }
                        if (snippet.isNotBlank()) {
                            Icon(
                                imageVector = if (state.replyContextExpanded) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                                contentDescription = if (state.replyContextExpanded) {
                                    LinDoComposerCopy.COLLAPSE_ORIGINAL_DESC.text
                                } else {
                                    LinDoComposerCopy.EXPAND_ORIGINAL_DESC.text
                                },
                                tint = palette.inkTertiary,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                    }
                    if (snippet.isNotBlank()) {
                        Text(
                            text = snippet,
                            color = palette.inkPrimary.copy(alpha = 0.84f),
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
                            maxLines = if (state.replyContextExpanded) 6 else 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(start = if (name != null) 25.dp else 0.dp)
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = palette.hairline, thickness = 0.5.dp)
    }
}

@Composable
private fun ComposerTopicMetaSection(
    state: ComposerSheetState,
    tagState: ComposerCategoryTagState,
    imeVisible: Boolean,
    titleFocusRequester: androidx.compose.ui.focus.FocusRequester,
    onHideKeyboard: () -> Unit
) {
    val palette = LocalPalette.current
    val categoryCatalogVer = LinuxDoRepository.categoryCatalogVersion
    val activeCat = remember(state.draftMeta.categoryId, categoryCatalogVer) {
        LinuxDoRepository.findCategoryById(state.draftMeta.categoryId)
            ?: LinuxDoRepository.categories.firstOrNull {
                it.id > 0 && (it.isVerifiedFromServer || !it.readRestricted)
            }
            ?: LinuxDoRepository.categories.firstOrNull()
    }
    val catFallbackColor = remember(activeCat?.colorHex) {
        LinuxDoSiteRules.parseHexColor(activeCat?.colorHex ?: "0E76BD")
    }
    val (catIcon, catColor, isCatRestricted) = remember(
        activeCat?.id,
        activeCat?.name,
        activeCat?.icon,
        activeCat?.readRestricted,
        catFallbackColor
    ) {
        if (activeCat != null) {
            resolveOfficialCategoryVisual(
                categoryName = activeCat.name,
                fallbackColor = catFallbackColor,
                iconNameOverride = activeCat.icon,
                restrictedOverride = activeCat.readRestricted
            )
        } else {
            Triple(LinDoIcons.FaCode, catFallbackColor, false)
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier
                .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand)
                .clickable(enabled = !state.busy) {
                    onHideKeyboard()
                    state.activePicker = ActiveComposerPicker.CATEGORY
                }
                .padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Icon(imageVector = catIcon, contentDescription = null, modifier = Modifier.size(14.dp), tint = catColor)
            if (isCatRestricted) {
                Icon(
                    imageVector = LinDoIcons.FaLock,
                    contentDescription = LinDoFeedCopy.RESTRICTED_CATEGORY_DESC.text,
                    modifier = Modifier.size(11.dp),
                    tint = palette.inkSecondary
                )
            }
            Text(
                text = activeCat?.displayName ?: LinDoComposerCopy.SELECT_CATEGORY.text,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.inkPrimary
            )
            Icon(
                imageVector = LinDoIcons.ChevronDown,
                contentDescription = LinDoComposerCopy.OPEN_CATEGORY_DRAWER_DESC.text,
                modifier = Modifier.size(13.dp),
                tint = palette.inkSecondary
            )
        }

        Box(modifier = Modifier.width(0.5.dp).height(15.dp).background(palette.hairline))

        state.draftMeta.tags.forEach { tag ->
            val tagVisual = remember(tag) { resolveOfficialTagVisual(tag) }
            Row(
                modifier = Modifier
                    .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand)
                    .clickable(enabled = !state.busy) {
                        state.updateMeta { it.copy(tags = it.tags - tag) }
                    }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                if (tagVisual != null) {
                    Icon(tagVisual.first, null, Modifier.size(12.dp), tint = tagVisual.second)
                } else {
                    Icon(LinDoIcons.FaTag, null, Modifier.size(10.5.dp), tint = palette.brandGold)
                }
                Text(text = tag, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = palette.inkPrimary)
                Icon(
                    imageVector = LinDoIcons.Close,
                    contentDescription = LinDoComposerCopy.REMOVE_TAG_DESC.text,
                    modifier = Modifier.size(11.5.dp),
                    tint = palette.inkTertiary
                )
            }
        }

        val tagRequiredErrorMsg = if (state.submitAttempted && !tagState.tagsLoading) {
            tagState.tagChoices.forbiddenMessage
                ?: tagState.tagChoices.requiredGroup?.let { LinDoComposerCopy.REQUIRED_TAG_GROUP_HINT.format(it) }
        } else null
        val tagHighlightActive = tagRequiredErrorMsg != null
        val tagHighlightColor = MaterialTheme.colorScheme.error
        val tagChipShape = RoundedCornerShape(7.dp)
        Row(
            modifier = Modifier
                .then(
                    if (tagHighlightActive) {
                        Modifier
                            .background(tagHighlightColor.copy(alpha = 0.11f), tagChipShape)
                            .border(0.8.dp, tagHighlightColor.copy(alpha = 0.68f), tagChipShape)
                    } else Modifier
                )
                .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand)
                .clickable(enabled = !state.busy) {
                    onHideKeyboard()
                    if (tagState.tagsError != null) tagState.tagRetry++
                    state.activePicker = ActiveComposerPicker.TAG
                }
                .padding(horizontal = if (tagHighlightActive) 8.dp else 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Icon(
                imageVector = LinDoIcons.Plus,
                contentDescription = LinDoComposerCopy.OPEN_TAG_DRAWER_DESC.text,
                modifier = Modifier.size(13.dp),
                tint = if (tagHighlightActive) tagHighlightColor else palette.inkSecondary
            )
            Text(
                text = tagRequiredErrorMsg
                    ?: if (state.draftMeta.tags.isEmpty()) LinDoComposerCopy.SELECT_TAGS.text
                    else LinDoComposerCopy.MANAGE_TAGS_COUNT.format(state.draftMeta.tags.size, COMPOSER_TAG_LIMIT),
                fontSize = 13.sp,
                fontWeight = if (tagHighlightActive) FontWeight.SemiBold else FontWeight.Medium,
                color = if (tagHighlightActive) tagHighlightColor else palette.inkSecondary,
                maxLines = 1
            )
        }
    }

    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

    when (state.activePicker) {
        ActiveComposerPicker.NONE -> Unit
        ActiveComposerPicker.CATEGORY -> ComposerCategoryPicker(
            categories = LinuxDoRepository.categories,
            selectedId = activeCat?.id,
            enabled = !state.busy,
            onSelect = { category ->
                if (state.draftMeta.categoryId != category.id) {
                    if (state.isUntouchedTemplateState.value) {
                        state.draftMeta = state.draftMeta.copy(categoryId = category.id, tags = emptyList())
                    } else {
                        state.updateMeta { it.copy(categoryId = category.id, tags = emptyList()) }
                    }
                }
                state.activePicker = ActiveComposerPicker.NONE
            },
            onFocusSelectParent = { category ->
                if (state.draftMeta.categoryId != category.id) {
                    if (state.isUntouchedTemplateState.value) {
                        state.draftMeta = state.draftMeta.copy(categoryId = category.id, tags = emptyList())
                    } else {
                        state.updateMeta { it.copy(categoryId = category.id, tags = emptyList()) }
                    }
                }
            },
            onDismiss = { state.activePicker = ActiveComposerPicker.NONE }
        )
        ActiveComposerPicker.TAG -> ComposerTagPicker(
            query = tagState.tagQuery,
            onQueryChange = { tagState.tagQuery = it },
            selected = state.draftMeta.tags,
            choices = tagState.tagChoices,
            limit = COMPOSER_TAG_LIMIT,
            canCreateTag = LinuxDoRepository.canCreateTag,
            loading = tagState.tagsLoading,
            error = tagState.tagsError,
            enabled = !state.busy,
            imeVisible = imeVisible,
            onToggle = { option ->
                if (option.name in state.draftMeta.tags) {
                    state.updateMeta { it.copy(tags = it.tags - option.name) }
                } else if (state.draftMeta.tags.size < COMPOSER_TAG_LIMIT && !option.disabled) {
                    option.id?.let { tagState.tagIds = tagState.tagIds + (option.name to it) }
                    state.updateMeta { it.copy(tags = it.tags + option.name) }
                }
            },
            onRetry = { tagState.tagRetry++ },
            onDismiss = {
                onHideKeyboard()
                tagState.tagQuery = ""
                state.activePicker = ActiveComposerPicker.NONE
            }
        )
    }

    val focusBodyInitially = remember(state.stateKey, state.prepared) {
        !state.hasTopicMetaControls || state.titleState.value.isNotBlank()
    }
    ComposerTitleFieldSlot(
        titleState = state.titleState,
        errorHintState = state.visibleTitleErrorState,
        onChange = state::updateTitle,
        placeholder = LinDoComposerCopy.TOPIC_TITLE_PLACEHOLDER.text,
        enabled = !state.busy,
        autofocus = !focusBodyInitially,
        focusRequester = titleFocusRequester
    )
}

@Composable
private fun ComposerCloudConflictBanner(
    state: ComposerSheetState,
    remote: CloudDraftItem
) {
    val palette = LocalPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.subtleSurface)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text(
            text = if (state.config.action == ComposerAction.REPLY && state.draftMeta.replyToPostNumber != remote.replyToPostNumber) {
                remote.replyToPostNumber?.let { "云端草稿回复第 ${it} 楼" } ?: "云端草稿回复整个话题"
            } else LinDoComposerCopy.CLOUD_CONFLICT_DETECTED.text,
            modifier = Modifier.weight(1f),
            color = palette.inkPrimary,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        TextButton(
            enabled = !state.busy,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            onClick = {
                state.session?.let { active ->
                    state.applyFullDraft(active.acceptRemoteDraft(remote), syncBodyToWorkbench = true)
                }
                state.conflictRemoteDraft = null
            }
        ) {
            Text(LinDoComposerCopy.USE_CLOUD_DRAFT.text, color = palette.activeChipText, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
        }
        TextButton(
            enabled = !state.busy,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            onClick = {
                state.session?.let { active ->
                    active.update(state.snapshotDraft())
                    state.draftMeta = active.keepLocalOverRemote(remote.sequence).copy(raw = "", title = "")
                }
                state.conflictRemoteDraft = null
            }
        ) {
            Text(LinDoComposerCopy.KEEP_LOCAL_DRAFT.text, color = palette.inkSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
        }
    }
    HorizontalDivider(color = palette.hairline, thickness = 0.5.dp)
}

@Composable
private fun ComposerSubmitPillButton(
    action: ComposerAction,
    actionLabel: String,
    canClickSubmit: Boolean,
    submitting: Boolean,
    prominent: Boolean,
    onClick: () -> Unit
) {
    val palette = LocalPalette.current
    val active = canClickSubmit && !submitting
    val pillBg = if (active || submitting) palette.publishBtnBg else palette.subtleSurface
    val pillFg = if (active || submitting) palette.publishBtnContent else palette.inkTertiary.copy(alpha = 0.55f)
    val semanticsLabel = if (submitting) LinDoCommonCopy.SUBMITTING.text else actionLabel
    Row(
        modifier = Modifier
            .height(if (prominent) 38.dp else 34.dp)
            .clip(CircleShape)
            .background(pillBg)
            .then(if (active) Modifier.pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand) else Modifier)
            .semantics(mergeDescendants = true) {
                contentDescription = semanticsLabel
            }
            .clickable(enabled = canClickSubmit, onClick = onClick)
            .padding(horizontal = if (prominent) 16.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        if (submitting) {
            LinDoMascot(state = LinDoMascotState.Loading, compact = true, size = 16.dp)
        } else {
            Icon(
                imageVector = if (action == ComposerAction.EDIT) LinDoIcons.Check else LinDoIcons.Send,
                contentDescription = null,
                tint = pillFg,
                modifier = Modifier.size(14.5.dp)
            )
        }
        Text(
            text = if (submitting) LinDoCommonCopy.SUBMITTING.text else actionLabel,
            color = pillFg,
            fontSize = if (prominent) 13.5.sp else 12.5.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1
        )
    }
}

@Composable
private fun ComposerWorkbenchSection(
    state: ComposerSheetState,
    actionLabel: String,
    canClickSubmit: Boolean,
    imeVisible: Boolean,
    bodyFocusRequester: androidx.compose.ui.focus.FocusRequester,
    onHideKeyboard: () -> Unit,
    onSubmitClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val config = state.config
    val visibleBodyError by state.visibleBodyErrorState
    val showBodyError = visibleBodyError != null
    val focusBodyInitially = remember(state.stateKey, state.prepared) {
        !state.hasTopicMetaControls || state.titleState.value.isNotBlank()
    }
    val floor = state.draftMeta.replyToPostNumber
    val target = remember(config.action, config.post, config.topicDetail, floor) {
        if (config.action == ComposerAction.EDIT) config.post else config.topicDetail?.posts?.find { it.postNumber == floor }
    }
    val workbenchForumContext = remember(
        config.topicDetail,
        config.topicId,
        config.topicTitle,
        config.action,
        floor,
        target,
        state.draftMeta.replyToUsername,
        config.replyToDisplayName,
        config.replyToPostNumber,
        state.draftMeta.postNumber,
        config.post?.postNumber
    ) {
        ForumComposerContext(
            detail = config.topicDetail,
            topicId = config.topicId,
            topicTitle = config.topicTitle,
            quoteFloor = if (config.action == ComposerAction.REPLY && config.topicId != null) floor ?: 1 else null,
            replyUsername = target?.username ?: state.draftMeta.replyToUsername?.takeIf { floor != null },
            replyName = target?.displayName ?: config.replyToDisplayName?.takeIf { floor != null && floor == config.replyToPostNumber },
            firstPost = config.action == ComposerAction.NEW_TOPIC ||
                (config.action == ComposerAction.EDIT && (state.draftMeta.postNumber ?: config.post?.postNumber) == 1)
        )
    }
    key(state.stateKey) {
        LinDoMarkdownWorkbench(
            forumContext = workbenchForumContext,
            onTemplateTitle = {
                if (config.action == ComposerAction.NEW_TOPIC && state.titleState.value.isBlank()) {
                    state.updateTitle(it)
                }
            },
            rawValue = state.externalBodyRaw,
            externalRawSyncVersion = state.externalBodySyncVersion,
            onRawValueChange = state::updateBodyRaw,
            placeholder = when (config.action) {
                ComposerAction.NEW_TOPIC -> LinDoComposerCopy.PLACEHOLDER_WRITE_BODY.text
                ComposerAction.EDIT -> LinDoComposerCopy.PLACEHOLDER_EDIT_BODY.text
                ComposerAction.REPLY -> LinDoComposerCopy.PLACEHOLDER_WRITE_REPLY.text
            },
            enabled = !state.submitting,
            autofocus = focusBodyInitially,
            onUploadingChange = { state.uploading = it },
            uploadController = state.uploadController,
            externalViewMode = state.viewMode,
            restoreKeyboardFromPreview = state.keyboardBeforePreview,
            validationHint = visibleBodyError,
            validationError = showBodyError,
            externalFocusRequester = bodyFocusRequester,
            fillAvailableHeight = true,
            dockAtBottom = true,
            bottomDockTrailingActions = {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(44.dp)
                        .then(if (!state.busy) Modifier.pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand) else Modifier)
                        .clickable(enabled = !state.busy) {
                            state.keyboardBeforePreview = imeVisible
                            onHideKeyboard()
                            state.viewMode = WorkbenchViewMode.PREVIEW
                        },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = LinDoIcons.Eye,
                        contentDescription = LinDoCommonCopy.PREVIEW.text,
                        tint = if (!state.busy) palette.inkSecondary else palette.inkTertiary.copy(alpha = 0.4f),
                        modifier = Modifier.size(18.5.dp)
                    )
                }
                Box(Modifier.weight(2f), contentAlignment = Alignment.Center) {
                    ComposerSubmitPillButton(
                        action = config.action,
                        actionLabel = actionLabel,
                        canClickSubmit = canClickSubmit,
                        submitting = state.submitting,
                        prominent = false,
                        onClick = onSubmitClick
                    )
                }
            },
            previewBottomDockBar = {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 54.dp)
                        .background(palette.cardSurface)
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        modifier = Modifier
                            .height(36.dp)
                            .clip(CircleShape)
                            .background(palette.subtleSurface)
                            .border(0.6.dp, palette.hairline, CircleShape)
                            .then(if (!state.busy) Modifier.pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand) else Modifier)
                            .semantics(mergeDescendants = true) {
                                contentDescription = LinDoCommonCopy.CONTINUE_EDIT.text
                            }
                            .clickable(enabled = !state.busy) {
                                state.viewMode = WorkbenchViewMode.SOURCE
                            }
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = LinDoIcons.Edit,
                            contentDescription = null,
                            tint = palette.inkPrimary,
                            modifier = Modifier.size(15.dp)
                        )
                        Text(
                            text = LinDoCommonCopy.CONTINUE_EDIT.text,
                            color = palette.inkPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1
                        )
                    }
                    ComposerSubmitPillButton(
                        action = config.action,
                        actionLabel = actionLabel,
                        canClickSubmit = canClickSubmit,
                        submitting = state.submitting,
                        prominent = true,
                        onClick = onSubmitClick
                    )
                }
            },
            modifier = modifier
        )
    }
}

@Composable
private fun ComposerSheetDialogs(
    state: ComposerSheetState,
    scope: kotlinx.coroutines.CoroutineScope,
    onHideKeyboard: () -> Unit,
    onDismiss: () -> Unit,
    onFinishExit: () -> Unit,
    onExitEditor: ((() -> Unit)?) -> Unit,
    onOpenPendingReview: (() -> Unit)?,
    onSubmit: (Boolean) -> Unit
) {
    val palette = LocalPalette.current
    if (state.pendingReview && !do_.linux.lindo.ui.components.LocalIsWebModalActive.current) {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { LinDoScaledPopupContent { LinDoDialogTitle(LinDoComposerCopy.SUBMITTED_FOR_REVIEW.text) } },
            text = {
                LinDoScaledPopupContent {
                    Text(
                        text = LinDoComposerCopy.SUBMITTED_FOR_REVIEW_DETAIL.text,
                        color = palette.inkSecondary,
                        fontSize = 13.5.sp,
                        lineHeight = 20.sp
                    )
                }
            },
            dismissButton = if (onOpenPendingReview != null) {
                {
                    LinDoScaledPopupContent {
                        TextButton(onClick = onDismiss) { Text(LinDoCommonCopy.DONE.text, color = palette.inkSecondary) }
                    }
                }
            } else null,
            confirmButton = {
                LinDoScaledPopupContent {
                    if (onOpenPendingReview != null) {
                        TextButton(onClick = {
                            onDismiss()
                            onOpenPendingReview()
                        }) {
                            Text(
                                LinDoComposerCopy.VIEW_PENDING_REVIEW.text,
                                color = palette.activeChipText,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    } else {
                        TextButton(onClick = onDismiss) { Text(LinDoCommonCopy.DONE.text, color = palette.activeChipText) }
                    }
                }
            },
            containerColor = palette.cardSurface
        )
    }
    if (state.confirmResubmit) LinDoConfirmDialog(
        title = LinDoComposerCopy.CONFIRM_RESUBMIT_TITLE.text,
        confirmLabel = LinDoComposerCopy.RESUBMIT_ACTION.text,
        onDismiss = { state.confirmResubmit = false },
        onConfirm = { state.confirmResubmit = false; onSubmit(true) }
    )
    if (state.showUploadAbortConfirm) LinDoConfirmDialog(
        title = UPLOAD_ABORT_CONFIRM_TITLE,
        detail = UPLOAD_ABORT_CONFIRM_DETAIL,
        confirmLabel = UPLOAD_ABORT_CONFIRM_BUTTON,
        dismissLabel = UPLOAD_ABORT_WAIT_BUTTON,
        destructive = true,
        onDismiss = {
            state.showUploadAbortConfirm = false
            state.pendingAfterExit = null
        },
        onConfirm = {
            state.showUploadAbortConfirm = false
            onHideKeyboard()
            state.uploadController.abortAll()
            val cleanedRaw = stripUnfinishedUploadPlaceholders(state.bodyRawState.value)
            if (cleanedRaw != state.bodyRawState.value) {
                state.bodyRawState.value = cleanedRaw
                state.externalBodyRaw = cleanedRaw
                state.externalBodySyncVersion++
            }
            val cleanSnap = state.snapshotDraft().copy(raw = cleanedRaw)
            if (state.hasDraftChanges(cleanSnap)) {
                state.session?.update(cleanSnap, keepLocal = true)
                state.session?.syncInBackground()
                onFinishExit()
            } else {
                val active = state.session
                if (active == null || (!active.userModifiedInSession && !(state.config.action == ComposerAction.EDIT && active.existsOnServer))) {
                    onFinishExit()
                } else {
                    state.submitting = true
                    scope.launch {
                        try {
                            active.closeClearedDraft()
                            onFinishExit()
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            state.clearDraftFailed = true
                        } finally {
                            state.submitting = false
                        }
                    }
                }
            }
        }
    )
    if (state.showExit) LinDoConfirmDialog(
        title = LinDoComposerCopy.SAVE_DRAFT_PROMPT.text,
        confirmLabel = LinDoCommonCopy.SAVE.text,
        dismissLabel = LinDoCommonCopy.CANCEL.text,
        busy = state.submitting,
        error = state.discardError,
        alternateAction = {
            TextButton(
                onClick = {
                    if (state.submitting) return@TextButton
                    state.discardError = null
                    state.submitting = true
                    scope.launch {
                        try {
                            if (state.session?.discard() == true) {
                                val after = state.pendingAfterExit
                                state.pendingAfterExit = null
                                onHideKeyboard()
                                state.showExit = false
                                onDismiss()
                                after?.invoke()
                            } else {
                                state.discardError = LinDoComposerCopy.DRAFT_UPDATED_REOPEN_CHECK.text
                            }
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (error: Exception) {
                            state.discardError = error.message ?: LinDoComposerCopy.DISCARD_DRAFT_FAILED.text
                        } finally {
                            state.submitting = false
                        }
                    }
                }
            ) {
                Text(LinDoCommonCopy.DONT_SAVE.text, color = MaterialTheme.colorScheme.error)
            }
        },
        onDismiss = {
            if (!state.submitting) {
                state.showExit = false
                state.discardError = null
                state.pendingAfterExit = null
            }
        },
        onConfirm = {
            val after = state.pendingAfterExit
            state.pendingAfterExit = null
            onHideKeyboard()
            state.session?.update(state.snapshotDraft())
            state.session?.syncInBackground()
            state.showExit = false
            onDismiss()
            after?.invoke()
        }
    )
    if (state.clearDraftFailed) LinDoConfirmDialog(
        title = "云端草稿未清除",
        detail = "可以重试，也可以保留云端副本并退出。",
        confirmLabel = "重试",
        alternateAction = {
            TextButton(onClick = { state.clearDraftFailed = false; onFinishExit() }) { Text("直接退出") }
        },
        onDismiss = { state.clearDraftFailed = false; state.pendingAfterExit = null },
        onConfirm = { state.clearDraftFailed = false; onExitEditor(state.pendingAfterExit) }
    )
    if (state.showCost) {
        val replyCost = state.config.topicDetail?.replyCost ?: 0
        val isReplyCostConfirm = state.config.action == ComposerAction.REPLY && replyCost > 0
        LinDoConfirmDialog(
            title = if (isReplyCostConfirm) "确认参与并回复？" else LinDoComposerCopy.CONFIRM_LOTTERY_TOPIC_TITLE.text,
            confirmLabel = if (isReplyCostConfirm) "确认并回复" else LinDoCommonCopy.PUBLISH.text,
            detail = if (isReplyCostConfirm) {
                "回复本话题将自动扣除 $replyCost 社区点数，回复成功即计入参与楼层。"
            } else {
                LinDoComposerCopy.LOTTERY_COST_DETAIL.format(LinuxDoSiteRules.LOTTERY_TOPIC_COST_POINTS)
            },
            onDismiss = { state.showCost = false },
            onConfirm = { state.showCost = false; onSubmit(false) }
        )
    }
}

@Composable
private fun ComposerLotteryReplyNoticeBanner(topicDetail: TopicDetailModel?) {
    if (topicDetail == null) return
    val bannerText = remember(topicDetail.tags, topicDetail.replyCost, topicDetail.viewerParticipated) {
        do_.linux.lindo.core.model.resolveLotteryReplyBannerText(
            tags = topicDetail.tags,
            replyCost = topicDetail.replyCost,
            viewerParticipated = topicDetail.viewerParticipated
        )
    } ?: return
    val palette = LocalPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 4.dp)
            .testTag("composer_lottery_reply_banner")
            .clip(RoundedCornerShape(10.dp))
            .background(palette.brandGold.copy(alpha = if (palette.isDark) 0.15f else 0.11f))
            .border(0.6.dp, palette.brandGold.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
            .padding(horizontal = 11.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = bannerText,
            fontSize = 12.2.sp,
            lineHeight = 17.sp,
            fontWeight = FontWeight.Medium,
            color = if (palette.isDark) palette.brandGold else palette.inkPrimary,
            maxLines = 2
        )
    }
}

@Composable
private fun ComposerTitleFieldSlot(
    titleState: State<String>,
    errorHintState: State<String?>,
    onChange: (String) -> Unit,
    placeholder: String,
    enabled: Boolean,
    autofocus: Boolean,
    focusRequester: androidx.compose.ui.focus.FocusRequester
) {
    val palette = LocalPalette.current
    val errorHint = errorHintState.value
    val showTitleError = errorHint != null
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)
    ) {
        ComposerTextInput(
            value = titleState.value,
            onChange = onChange,
            placeholder = placeholder,
            enabled = enabled,
            title = true,
            autofocus = autofocus,
            focusRequester = focusRequester,
            errorHint = errorHint
        )
    }
    HorizontalDivider(
        color = if (showTitleError) MaterialTheme.colorScheme.error.copy(alpha = 0.72f) else palette.hairline,
        thickness = if (showTitleError) 0.9.dp else 0.5.dp
    )
}

@Composable
private fun ComposerEditReasonFieldSlot(
    editReasonState: MutableState<String>,
    enabled: Boolean
) {
    val palette = LocalPalette.current
    val editReason = editReasonState.value
    val reasonTextStyle = remember(palette.inkPrimary) {
        TextStyle(
            color = palette.inkPrimary,
            fontSize = 12.5.sp
        )
    }
    val reasonCursorBrush = remember(palette.brandGold) { SolidColor(palette.brandGold) }
    BasicTextField(
        value = editReason,
        onValueChange = { if (it.length <= 120) editReasonState.value = it },
        enabled = enabled,
        singleLine = true,
        textStyle = reasonTextStyle,
        cursorBrush = reasonCursorBrush,
        decorationBox = { inner ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "编辑原因：",
                    color = palette.inkTertiary,
                    fontSize = 12.sp
                )
                Box(Modifier.weight(1f)) {
                    if (editReason.isEmpty()) {
                        Text(
                            text = "选填（例如：修正错别字 / 补充配置说明）",
                            color = palette.inkTertiary.copy(alpha = 0.7f),
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    inner()
                }
            }
        }
    )
    HorizontalDivider(color = palette.hairline, thickness = 0.5.dp)
}

@Composable
internal fun ComposerTextInput(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    enabled: Boolean,
    title: Boolean = false,
    autofocus: Boolean = false,
    focusRequester: androidx.compose.ui.focus.FocusRequester? = null,
    errorHint: String? = null
) {
    val palette = LocalPalette.current
    val focus = focusRequester ?: remember { androidx.compose.ui.focus.FocusRequester() }
    val errorColor = MaterialTheme.colorScheme.error
    LaunchedEffect(autofocus) {
        if (autofocus) {
            delay(120)
            runCatching { focus.requestFocus() }
        }
    }
    val style = remember(palette.inkPrimary, title) {
        TextStyle(
            color = palette.inkPrimary,
            fontSize = if (title) 17.5.sp else 13.sp,
            lineHeight = if (title) 24.sp else 18.sp,
            fontWeight = if (title) FontWeight.Bold else FontWeight.Normal
        )
    }
    val cursorBrush = remember(errorHint != null, errorColor, palette.brandGold) {
        SolidColor(if (errorHint != null) errorColor else palette.brandGold)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = if (title) 44.dp else 38.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        BasicTextField(
            value = value,
            onValueChange = { next ->
                val sanitized = if (title && (next.contains('\n') || next.contains('\r'))) {
                    next.replace(titleNewlineRegex, " ")
                } else {
                    next
                }
                onChange(sanitized)
            },
            enabled = enabled,
            singleLine = !title,
            maxLines = if (title) 3 else 1,
            textStyle = style,
            cursorBrush = cursorBrush,
            modifier = Modifier
                .weight(1f)
                .focusRequester(focus),
            decorationBox = { inner ->
                LinDoInputDecoration(
                    empty = value.isEmpty(),
                    placeholder = placeholder,
                    textStyle = style,
                    placeholderColor = if (errorHint != null && value.isEmpty()) errorColor.copy(alpha = 0.78f) else palette.inkSecondary,
                    modifier = Modifier.fillMaxWidth().padding(vertical = if (title) 8.dp else 6.dp),
                    alignment = Alignment.TopStart,
                    innerTextField = inner
                )
            }
        )
        if (errorHint != null) {
            Text(
                text = errorHint,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
                color = errorColor,
                maxLines = 1
            )
        }
    }
}
