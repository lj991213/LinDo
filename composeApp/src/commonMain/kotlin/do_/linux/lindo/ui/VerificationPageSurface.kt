package do_.linux.lindo.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.network.WebPagePurpose
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.ui.components.LocalOpenInAppWebUrl
import do_.linux.lindo.ui.components.LocalRequestGuestLogin

internal const val VERIFICATION_CARD_MAX_WIDTH_DP = 460f
internal const val VERIFICATION_CARD_COMPACT_HEIGHT_DP = 460f
internal const val VERIFICATION_CARD_EXPANDED_MAX_HEIGHT_DP = 680f

internal object VerificationModalTestTags {
    const val SURFACE = "verify_modal_surface"
    const val CARD = "verify_modal_card"
    const val COMPACT_SHEET = "browse_modal_compact_sheet"
    const val TOP_BAR = "verify_modal_top_bar"
    const val PROGRESS = "verify_modal_progress"
    const val BACK_BUTTON = "verify_modal_back_button"
    const val EXTERNAL_BUTTON = "verify_modal_external_button"
    const val REFRESH_BUTTON = "verify_modal_refresh_button"
    const val CLOSE_BUTTON = "verify_modal_close_button"
    const val HIDE_KEYBOARD_BUTTON = "verify_modal_hide_keyboard_button"
    const val RECOVERY_FOOTER = "verify_modal_recovery_footer"
    const val RECOVERY_RELOAD_BUTTON = "verify_modal_recovery_reload_button"
    const val RECOVERY_SWITCH_NETWORK_BUTTON = "verify_modal_recovery_switch_network_button"
    const val ERROR_OVERLAY = "verify_modal_error_overlay"
    const val CIRCUIT_BREAKER_DEEP_RESET_DIALOG = "verify_modal_deep_reset_dialog"
}

/** Unified surface color shared by modal chrome and the native WebView backdrop to prevent white flash. */
internal fun verificationModalSurfaceColor(palette: LinDoThemePalette, verification: Boolean): Color =
    if (verification) palette.elevatedCardSurface else palette.cardSurface

internal fun computeVerificationCardHeightDp(maxHeightDp: Float, expanded: Boolean): Float {
    val available = maxHeightDp.coerceAtLeast(0f)
    val verticalMargin = if (expanded) 16f else 32f
    val ceiling = (available - verticalMargin).coerceAtLeast(0f)
    val target = if (expanded) VERIFICATION_CARD_EXPANDED_MAX_HEIGHT_DP else VERIFICATION_CARD_COMPACT_HEIGHT_DP
    return ceiling.coerceAtMost(target)
}

internal fun computeVerificationCardHorizontalInsetDp(maxWidthDp: Float): Float {
    val available = maxWidthDp.coerceAtLeast(0f)
    return ((available - 344f) / 2f).coerceIn(0f, 16f)
}

internal fun computeVerificationCardCornerRadiusDp(maxWidthDp: Float): Float {
    val inset = computeVerificationCardHorizontalInsetDp(maxWidthDp)
    return when {
        inset >= 8f -> 16f
        inset > 0f -> 12f
        else -> 0f
    }
}

/** Shared presentation; verification uses a compact centered card, special mini-apps/red envelopes use a bottom sheet, while general web pages stay full-screen. */
@Composable
internal fun VerificationPageSurface(
    verification: Boolean,
    expanded: Boolean = false,
    compactSheet: Boolean = false,
    expandPending: (() -> Unit)? = null,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit
) {
    val palette = LocalPalette.current
    val surfaceBg = verificationModalSurfaceColor(palette, verification)
    if (!verification && !compactSheet) {
        Box(
            Modifier
                .fillMaxSize()
                .testTag(VerificationModalTestTags.SURFACE)
                .background(surfaceBg)
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            content()
        }
        return
    }

    if (!verification && compactSheet) {
        val scrimColor = Color.Black.copy(alpha = if (palette.isDark) 0.62f else 0.44f)
        val sheetBorder = if (palette.isDark) Color.White.copy(alpha = 0.09f) else palette.hairline
        val sheetShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .testTag(VerificationModalTestTags.SURFACE)
                .background(scrimColor)
                .windowInsetsPadding(WindowInsets.statusBars)
        ) {
            Box(
                Modifier
                    .matchParentSize()
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = onDismiss
                    )
            )
            val sheetHeight = (maxHeight * 0.88f).coerceAtLeast(420.dp.coerceAtMost(maxHeight))
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .widthIn(max = 520.dp)
                    .fillMaxWidth()
                    .height(sheetHeight)
                    .testTag(VerificationModalTestTags.COMPACT_SHEET)
                    .shadow(
                        elevation = if (palette.isDark) 24.dp else 14.dp,
                        shape = sheetShape,
                        clip = false,
                        ambientColor = Color.Black.copy(alpha = 0.45f),
                        spotColor = Color.Black.copy(alpha = 0.55f)
                    )
                    .clip(sheetShape)
                    .background(surfaceBg)
                    .border(0.5.dp, sheetBorder, sheetShape)
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
            ) {
                Box(
                    Modifier
                        .matchParentSize()
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null
                        ) {}
                        .clearAndSetSemantics {}
                )
                Column(Modifier.fillMaxSize()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp, bottom = 2.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Box(
                            Modifier
                                .width(36.dp)
                                .height(4.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(palette.inkTertiary.copy(alpha = 0.32f))
                        )
                    }
                    Box(Modifier.fillMaxWidth().weight(1f)) {
                        content()
                    }
                }
            }
        }
        return
    }

    val scrimColor = Color.Black.copy(alpha = if (palette.isDark) 0.60f else 0.42f)
    val cardBorder = if (palette.isDark) Color.White.copy(alpha = 0.08f) else palette.hairline
    val fontScale = LocalDensity.current.fontScale

    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .testTag(VerificationModalTestTags.SURFACE)
            .background(if (expandPending == null) scrimColor else Color.Transparent)
            // safeDrawing already includes statusBars, navigationBars, displayCutout, and ime.
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Box(
            Modifier
                .matchParentSize()
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss
                )
        )
        val horizontalInset = computeVerificationCardHorizontalInsetDp(maxWidth.value).dp
        val cornerRadius = computeVerificationCardCornerRadiusDp(maxWidth.value).dp
        val effectiveExpanded = expanded || fontScale > 1.3f
        val cardHeight = computeVerificationCardHeightDp(maxHeight.value, effectiveExpanded).dp
        val cardShape = RoundedCornerShape(cornerRadius)
        Box(
            Modifier
                .align(Alignment.Center)
                .padding(horizontal = horizontalInset)
                .widthIn(max = VERIFICATION_CARD_MAX_WIDTH_DP.dp)
                .fillMaxWidth()
                .height(cardHeight)
                // Use 0.01f instead of 0f so Android HWUI does not cull AwContents.onDraw
                // and stall Cloudflare Turnstile's WebGL/Canvas PoW during the first 1,200ms.
                .then(if (expandPending == null) Modifier.testTag(VerificationModalTestTags.CARD)
                      else Modifier.alpha(0.01f).clearAndSetSemantics {})
                .then(
                    if (cornerRadius > 0.dp) {
                        Modifier.shadow(
                            elevation = if (palette.isDark) 20.dp else 12.dp,
                            shape = cardShape,
                            clip = false,
                            ambientColor = Color.Black.copy(alpha = 0.45f),
                            spotColor = Color.Black.copy(alpha = 0.55f)
                        )
                    } else {
                        Modifier
                    }
                )
                .clip(cardShape)
                .background(surfaceBg)
                .then(if (cornerRadius > 0.dp) Modifier.border(0.5.dp, cardBorder, cardShape) else Modifier)
        ) {
            // Behind the native view: block outside-dismiss taps inside the card without consuming WebView gestures.
            Box(
                Modifier
                    .matchParentSize()
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null
                    ) {}
                    .clearAndSetSemantics {}
            )
            content()
        }
        // Keep the same measured native view through the first navigation. The
        // overlay owns input until the reader or the site expands the card.
        if (expandPending != null) {
            Box(Modifier.matchParentSize().clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null, onClick = expandPending
            ).clearAndSetSemantics {})
            Row(
                Modifier.align(Alignment.BottomCenter).padding(16.dp)
                    .shadow(6.dp, RoundedCornerShape(24.dp))
                    .background(surfaceBg, RoundedCornerShape(24.dp))
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(onClick = expandPending) { Text("正在连接站点 · 展开", color = palette.inkPrimary) }
                TextButton(onClick = onDismiss, modifier = Modifier.testTag(VerificationModalTestTags.CLOSE_BUTTON)) {
                    Text("关闭", color = palette.inkSecondary)
                }
            }
        }
    }
}

/**
 * Cohesive modal chrome for embedded verification, login, and in-app web pages.
 * Keeps header height stable, reserves a 2dp hairline progress slot (never shifting or obscuring Turnstile),
 * and places any stalled-verification recovery action in a subtle bottom footer.
 */
@Composable
internal fun VerificationModalScaffold(
    purpose: WebPagePurpose,
    host: String,
    toolbarTitle: String = if (purpose == WebPagePurpose.VERIFICATION) "安全确认" else host,
    progress: Int = 100,
    isLoading: Boolean = false,
    expanded: Boolean = false,
    compactSheet: Boolean = false,
    canGoBack: Boolean = false,
    onGoBack: (() -> Unit)? = null,
    onOpenExternal: (() -> Unit)? = null,
    expandPending: (() -> Unit)? = null,
    showRecoveryHint: Boolean = false,
    echDirectActive: Boolean = false,
    vpnActive: Boolean = false,
    onSwitchToSystemNetwork: (() -> Unit)? = null,
    errorMessage: String? = null,
    errorPrimaryLabel: String = "重新加载",
    onErrorPrimaryAction: (() -> Unit)? = null,
    errorSecondaryLabel: String? = null,
    onErrorSecondaryAction: (() -> Unit)? = null,
    onReload: () -> Unit,
    onDismiss: () -> Unit,
    reloadEnabled: Boolean = true,
    topBarAction: (@Composable RowScope.() -> Unit)? = null,
    headerExtraContent: (@Composable ColumnScope.() -> Unit)? = null,
    content: @Composable () -> Unit
) {
    val palette = LocalPalette.current
    val verifying = purpose == WebPagePurpose.VERIFICATION
    val surfaceBg = verificationModalSurfaceColor(palette, verifying)
    val animations = LocalLinDoAnimations.current

    VerificationPageSurface(
        verification = verifying,
        expanded = expanded,
        compactSheet = compactSheet && !verifying,
        expandPending = expandPending,
        onDismiss = onDismiss
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .background(surfaceBg)
        ) {
            WebModalTopBar(
                verifying = verifying,
                title = toolbarTitle,
                host = host,
                surfaceBg = surfaceBg,
                canGoBack = canGoBack,
                onGoBack = onGoBack,
                onOpenExternal = onOpenExternal,
                onReload = onReload,
                onDismiss = onDismiss,
                reloadEnabled = reloadEnabled,
                extraAction = topBarAction
            )
            if (!verifying) {
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
            }

            // Reserved 2dp hairline slot: shows progress without shifting WebView or covering Turnstile.
            val showProgress = errorMessage.isNullOrBlank() && (isLoading || progress in 1..99)
            Box(Modifier.fillMaxWidth().height(2.dp)) {
                if (showProgress) {
                    if (progress in 1..99) {
                        LinearProgressIndicator(
                            progress = { progress.coerceIn(0, 100) / 100f },
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag(VerificationModalTestTags.PROGRESS),
                            color = palette.brandGold,
                            trackColor = Color.Transparent
                        )
                    } else {
                        LinearProgressIndicator(
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag(VerificationModalTestTags.PROGRESS),
                            color = palette.brandGold,
                            trackColor = Color.Transparent
                        )
                    }
                }
            }

            headerExtraContent?.invoke(this)

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .clipToBounds()
            ) {
                content()
                if (!errorMessage.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag(VerificationModalTestTags.ERROR_OVERLAY)
                            .background(surfaceBg)
                            .clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null
                            ) {},
                        contentAlignment = Alignment.Center
                    ) {
                        CompositionLocalProvider(
                            LocalOpenInAppWebUrl provides null,
                            LocalRequestGuestLogin provides null
                        ) {
                            LinDoStatePanel(
                                state = LinDoMascotState.NetworkError,
                                detail = errorMessage,
                                onRetry = onErrorPrimaryAction ?: onReload,
                                actionLabel = errorPrimaryLabel,
                                iconOverride = LinDoIcons.InfoCircle,
                                showActionIcon = onErrorPrimaryAction == null,
                                emphasizeAction = true,
                                secondaryActionLabel = errorSecondaryLabel,
                                onSecondaryAction = onErrorSecondaryAction
                            )
                        }
                    }
                }
            }

            AnimatedVisibility(
                visible = verifying && showRecoveryHint && errorMessage.isNullOrBlank(),
                enter = if (animations) expandVertically(expandFrom = Alignment.Bottom) + fadeIn() else EnterTransition.None,
                exit = if (animations) shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut() else ExitTransition.None
            ) {
                VerificationRecoveryFooter(
                    onReload = onReload,
                    echDirectActive = echDirectActive,
                    vpnActive = vpnActive,
                    onSwitchToSystemNetwork = onSwitchToSystemNetwork
                )
            }
        }
    }
}

@Composable
internal fun WebModalTopBar(
    verifying: Boolean,
    title: String,
    host: String,
    surfaceBg: Color,
    canGoBack: Boolean = false,
    onGoBack: (() -> Unit)? = null,
    onOpenExternal: (() -> Unit)? = null,
    onReload: () -> Unit,
    onDismiss: () -> Unit,
    reloadEnabled: Boolean = true,
    extraAction: (@Composable RowScope.() -> Unit)? = null
) {
    val palette = LocalPalette.current
    val resolvedTitle = title.trim().ifBlank { if (verifying) "安全确认" else host.trim() }
    val normalizedHost = host.trim()
    if (verifying) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag(VerificationModalTestTags.TOP_BAR)
                .background(surfaceBg)
                .padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = LinDoIcons.ShieldCheck,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = palette.brandGold
            )
            Spacer(Modifier.width(8.dp))
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = resolvedTitle,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (normalizedHost.isNotBlank() && !normalizedHost.equals(resolvedTitle, ignoreCase = true)) {
                    Text(
                        text = "· $normalizedHost",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Normal,
                        color = palette.inkTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .padding(start = 6.dp)
                            .weight(1f, fill = false)
                    )
                }
            }
            IconButton(
                onClick = onReload,
                enabled = reloadEnabled,
                modifier = Modifier
                    .size(44.dp)
                    .testTag(VerificationModalTestTags.REFRESH_BUTTON)
            ) {
                Icon(
                    imageVector = LinDoIcons.Refresh,
                    contentDescription = "重新加载",
                    modifier = Modifier.size(17.dp),
                    tint = if (reloadEnabled) palette.inkSecondary else palette.inkSecondary.copy(alpha = .38f)
                )
            }
            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .size(44.dp)
                    .testTag(VerificationModalTestTags.CLOSE_BUTTON)
            ) {
                Icon(
                    imageVector = LinDoIcons.Close,
                    contentDescription = LinDoCommonCopy.CLOSE.text,
                    modifier = Modifier.size(17.5.dp),
                    tint = palette.inkSecondary
                )
            }
        }
    } else {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag(VerificationModalTestTags.TOP_BAR)
                .background(surfaceBg)
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .size(44.dp)
                    .testTag(VerificationModalTestTags.CLOSE_BUTTON)
            ) {
                Icon(
                    imageVector = LinDoIcons.Close,
                    contentDescription = LinDoCommonCopy.CLOSE.text,
                    modifier = Modifier.size(18.dp),
                    tint = palette.inkPrimary
                )
            }
            if (canGoBack && onGoBack != null) {
                IconButton(
                    onClick = onGoBack,
                    modifier = Modifier
                        .size(40.dp)
                        .testTag(VerificationModalTestTags.BACK_BUTTON)
                ) {
                    Icon(
                        imageVector = LinDoIcons.ArrowLeft,
                        contentDescription = "返回上一页",
                        modifier = Modifier.size(17.dp),
                        tint = palette.inkPrimary
                    )
                }
            }
            Text(
                text = resolvedTitle,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Medium,
                color = palette.inkSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 4.dp)
            )
            extraAction?.invoke(this)
            IconButton(
                onClick = onReload,
                modifier = Modifier
                    .size(42.dp)
                    .testTag(VerificationModalTestTags.REFRESH_BUTTON)
            ) {
                Icon(
                    imageVector = LinDoIcons.Refresh,
                    contentDescription = "重新加载",
                    modifier = Modifier.size(17.dp),
                    tint = palette.inkSecondary
                )
            }
            if (onOpenExternal != null) {
                IconButton(
                    onClick = onOpenExternal,
                    modifier = Modifier
                        .size(42.dp)
                        .testTag(VerificationModalTestTags.EXTERNAL_BUTTON)
                ) {
                    Icon(
                        imageVector = LinDoIcons.ExternalLink,
                        contentDescription = "在系统浏览器中打开",
                        modifier = Modifier.size(16.5.dp),
                        tint = palette.inkSecondary
                    )
                }
            }
        }
    }
}

@Composable
internal fun VerificationRecoveryFooter(
    onReload: () -> Unit,
    modifier: Modifier = Modifier,
    echDirectActive: Boolean = false,
    vpnActive: Boolean = false,
    onSwitchToSystemNetwork: (() -> Unit)? = null
) {
    val palette = LocalPalette.current
    val footerBg = if (palette.isDark) palette.tonalPill.copy(alpha = 0.55f) else palette.subtleSurface
    // Only expose "切换系统网络" when a VPN or upstream Fake-IP/proxy tunnel is actually present;
    // without a tunnel, switching to system_default shuts down ECH+DoH and blackholes domestic users.
    val canSwitchSystem = echDirectActive && vpnActive && onSwitchToSystemNetwork != null
    val hintText = when {
        canSwitchSystem -> "加载较慢？可切换系统网络或重试"
        vpnActive -> "验证无响应？请确认 linux.do 与 challenges.cloudflare.com 走同一节点"
        else -> "加载较慢？可重试验证"
    }
    Column(modifier = modifier.fillMaxWidth()) {
        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 42.dp)
                .testTag(VerificationModalTestTags.RECOVERY_FOOTER)
                .background(footerBg)
                .padding(start = 16.dp, end = 6.dp, top = 2.dp, bottom = 2.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = hintText,
                fontSize = 12.sp,
                color = palette.inkSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            if (canSwitchSystem) {
                TextButton(
                    onClick = onSwitchToSystemNetwork!!,
                    modifier = Modifier
                        .heightIn(min = 38.dp)
                        .testTag(VerificationModalTestTags.RECOVERY_SWITCH_NETWORK_BUTTON),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = "切换系统网络",
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.brandGold,
                        maxLines = 1
                    )
                }
            }
            TextButton(
                onClick = onReload,
                modifier = Modifier
                    .heightIn(min = 38.dp)
                    .testTag(VerificationModalTestTags.RECOVERY_RELOAD_BUTTON),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
            ) {
                Text(
                    text = "重新加载",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = palette.brandGold,
                    maxLines = 1
                )
            }
        }
    }
}

/** Styled inline status strip for non-verification modals (e.g. login session retry hints). */
@Composable
internal fun WebModalInlineBanner(
    message: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val palette = LocalPalette.current
    val bannerBg = if (palette.isDark) palette.tonalPill.copy(alpha = 0.55f) else palette.subtleSurface
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(bannerBg)
                .padding(
                    start = 16.dp,
                    end = if (!actionLabel.isNullOrBlank() && onAction != null) 6.dp else 16.dp,
                    top = 6.dp,
                    bottom = 6.dp
                ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = message,
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
                color = palette.inkSecondary,
                modifier = Modifier.weight(1f)
            )
            if (!actionLabel.isNullOrBlank() && onAction != null) {
                TextButton(
                    onClick = onAction,
                    modifier = Modifier.heightIn(min = 38.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = actionLabel,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.brandGold,
                        maxLines = 1
                    )
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
    }
}
