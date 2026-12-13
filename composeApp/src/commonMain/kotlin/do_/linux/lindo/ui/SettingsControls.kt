package do_.linux.lindo.ui

import do_.linux.lindo.core.network.EchRoutingMode
import do_.linux.lindo.core.network.EchRoutingPolicy
import do_.linux.lindo.core.network.LinuxDoRepository
import kotlinx.coroutines.launch

import androidx.compose.animation.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.graphics.luminance
import do_.linux.lindo.ui.components.LinDoIcons
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.ReaderFontScalePreset
import kotlin.math.roundToInt

/** Inline choices start collapsed; presentation and motion are shared by every platform. */
@Composable
internal fun ExpandableSetting(
    icon: ImageVector,
    title: String,
    value: String,
    valueVisual: (@Composable () -> Unit)? = null,
    fullWidth: Boolean = false,
    initialExpanded: Boolean = false,
    share: NativeFeature? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val palette = LocalPalette.current
    val animations = LocalLinDoAnimations.current
    var expanded by remember { mutableStateOf(initialExpanded) }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = LinDoTokens.SettingRowHeight)
                .semantics { stateDescription = if (expanded) "已展开" else "已收起" }
                .pointerHoverIcon(PointerIcon.Hand)
                .rowClickable(role = Role.Button, onClickLabel = if (expanded) "收起" else "展开") { expanded = !expanded }
                .padding(horizontal = LinDoTokens.PageHorizontalPadding, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(icon, null, Modifier.size(20.dp), tint = palette.inkSecondary)
            Spacer(Modifier.width(14.dp))
            Text(title, modifier = Modifier.weight(1f), fontSize = 15.sp,
                fontWeight = FontWeight.Medium, color = palette.inkPrimary)
            if (!expanded) {
                Spacer(Modifier.width(12.dp))
                if (valueVisual != null) {
                    valueVisual()
                    Spacer(Modifier.width(7.dp))
                }
                Text(value, modifier = Modifier.widthIn(max = 120.dp), fontSize = 13.sp,
                    color = palette.inkTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(8.dp))
            if (expanded && share != null && !initialExpanded) CopyFeatureLink(share)
            Icon(if (expanded) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                null, Modifier.size(14.dp), tint = palette.inkTertiary)
        }
        AnimatedVisibility(
            visible = expanded,
            enter = if (animations) expandVertically(expandFrom = Alignment.Top) + fadeIn() else EnterTransition.None,
            exit = if (animations) shrinkVertically(shrinkTowards = Alignment.Top) + fadeOut() else ExitTransition.None
        ) {
            Column(
                Modifier.padding(horizontal = LinDoTokens.PageHorizontalPadding)
                    .padding(top = 4.dp, bottom = 12.dp)
                    .then(if (fullWidth) Modifier else Modifier.widthIn(max = 600.dp))
                    .fillMaxWidth(),
                content = content
            )
        }
        HorizontalDivider(Modifier.padding(start = 50.dp, end = LinDoTokens.PageHorizontalPadding),
            thickness = 0.5.dp, color = palette.hairline)
    }
}

@Composable
internal fun <T> SettingsChoices(
    options: List<T>,
    selected: T,
    label: (T) -> String,
    optionVisual: (@Composable (T, Color) -> Unit)? = null,
    onSelect: (T) -> Unit
) {
    val palette = LocalPalette.current
    BoxWithConstraints(Modifier.widthIn(max = (options.size * 112 * LocalDensity.current.fontScale).dp)
        .fillMaxWidth().selectableGroup()) {
        // Keep five text sizes on one line when they fit; retain usable targets at larger system text sizes.
        val columns = if (options.size > 3 && maxWidth / options.size < (48 * LocalDensity.current.fontScale).dp) 3 else options.size
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            options.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                    row.forEach { option ->
                        val active = option == selected
                        // Keep a 48 dp hit target while the visible segment stays compact.
                        val interaction = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
                        Box(Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp)
                            .selectable(selected = active, interactionSource = interaction, indication = null,
                                role = Role.RadioButton, onClick = { onSelect(option) })
                            .padding(horizontal = 2.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
                            val tint = if (active) palette.activeChipText else palette.inkSecondary
                            val segShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(7.dp)
                            Row(Modifier.fillMaxSize().clip(segShape)
                                .background(if (active) palette.activeChipBg else palette.subtleSurface.copy(alpha = 0.65f))
                                .then(if (palette.isLightweight) Modifier.border(0.75.dp, if (active) palette.inkPrimary else palette.hairline, segShape) else Modifier)
                                .rowStateLayer(interaction, radius = if (palette.isLightweight) 0.dp else 7.dp)
                                .padding(horizontal = 6.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.Center) {
                                if (optionVisual != null) {
                                    optionVisual(option, tint)
                                    Spacer(Modifier.width(5.dp))
                                }
                                Text(label(option), fontSize = 13.sp, lineHeight = 18.sp,
                                    fontWeight = if (active) FontWeight.Medium else FontWeight.Normal,
                                    color = tint, textAlign = TextAlign.Center)
                            }
                        }
                    }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
internal fun SettingsThemeChoices(selected: BrandThemeOption, onSelect: (BrandThemeOption) -> Unit) {
    val palette = LocalPalette.current
    Row(Modifier.widthIn(max = 392.dp).fillMaxWidth()
        .horizontalScroll(rememberScrollState()).selectableGroup()) {
        BrandThemeOption.displayOrder.forEach { option ->
            val active = selected == option
            val swatchShape = if (palette.isLightweight) RectangleShape else CircleShape
            Box(Modifier.size(48.dp).clip(swatchShape)
                .semantics { contentDescription = option.label }
                .selectable(selected = active, role = Role.RadioButton, onClick = { onSelect(option) }),
                contentAlignment = Alignment.Center) {
                Box(Modifier.size(30.dp).border(if (active) 1.dp else 0.dp,
                    if (active) palette.activeChipText else Color.Transparent, swatchShape),
                    contentAlignment = Alignment.Center) {
                    Box(Modifier.size(22.dp).background(option.swatchColor, swatchShape), contentAlignment = Alignment.Center) {
                        if (active) Icon(LinDoIcons.Check, null, Modifier.size(13.dp),
                            tint = if (option.swatchColor.luminance() > 0.4f) Color(0xFF101217) else Color.White)
                    }
                }
            }
        }
    }
}

/** Small previews describe the choice rather than repeating the setting's leading icon. */
@Composable
internal fun SettingsAppearanceVisual(value: String, tint: Color) {
    if (value != "system") {
        Icon(if (value == "light") LinDoIcons.Sun else LinDoIcons.Moon, null,
            Modifier.size(16.dp), tint = tint)
    } else {
        val shape = CircleShape
        Canvas(Modifier.size(16.dp).clip(shape).border(0.8.dp, tint.copy(alpha = 0.6f), shape)) {
            drawRect(if (value == "dark") Color(0xFF17191E) else Color(0xFFF4F6F8))
            if (value == "system") drawRect(Color(0xFF17191E),
                topLeft = androidx.compose.ui.geometry.Offset(size.width / 2, 0f),
                size = androidx.compose.ui.geometry.Size(size.width / 2, size.height))
        }
    }
}

@Composable
internal fun SettingsThemeSwatch(theme: BrandThemeOption) {
    val palette = LocalPalette.current
    val shape = if (palette.isLightweight) RectangleShape else CircleShape
    Box(Modifier.size(18.dp).background(theme.swatchColor, shape)
        .border(0.5.dp, palette.hairline, shape))
}

@Composable
internal fun SettingsFontPreview(scale: Float, tint: Color) {
    Box(Modifier.widthIn(min = 24.dp).heightIn(min = 20.dp), contentAlignment = Alignment.Center) {
        Text("Aa", fontSize = (14 * scale).sp, lineHeight = 20.sp, color = tint,
            maxLines = 1, modifier = Modifier.clearAndSetSemantics {})
    }
}


@Composable
internal fun SettingsToggleRow(
    icon: ImageVector?,
    title: String,
    checked: Boolean,
    hint: String? = null,
    enabled: Boolean = true,
    onChange: (Boolean) -> Unit
) {
    val palette = LocalPalette.current
    val inset = if (icon == null) 0.dp else LinDoTokens.PageHorizontalPadding
    Row(Modifier.fillMaxWidth().heightIn(min = LinDoTokens.SettingRowHeight)
        .then(if (enabled) Modifier.pointerHoverIcon(PointerIcon.Hand).rowToggleable(value = checked, onValueChange = onChange) else Modifier)
        .padding(horizontal = inset),
        verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(20.dp), tint = palette.inkSecondary)
            Spacer(Modifier.width(14.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 15.sp, color = if (enabled) palette.inkPrimary else palette.inkSecondary)
            if (!hint.isNullOrBlank()) {
                Text(hint, fontSize = 11.5.sp, lineHeight = 15.sp, color = palette.inkTertiary)
            }
        }
        Spacer(Modifier.width(12.dp))
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = null,
            colors = SwitchDefaults.colors(
                checkedThumbColor = palette.onAccent,
                checkedTrackColor = palette.brandGold,
                disabledCheckedThumbColor = palette.onAccent.copy(alpha = 0.85f),
                disabledCheckedTrackColor = palette.brandGold.copy(alpha = 0.65f)
            )
        )
    }
    HorizontalDivider(Modifier.padding(start = if (icon == null) 0.dp else 50.dp, end = inset),
        thickness = 0.5.dp, color = palette.hairline)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsFontSlider(selected: ReaderFontScalePreset, onSelect: (ReaderFontScalePreset) -> Unit) {
    val palette = LocalPalette.current
    var position by remember(selected) { mutableFloatStateOf(selected.ordinal.toFloat()) }
    val preview = ReaderFontScalePreset.entries[position.roundToInt().coerceIn(ReaderFontScalePreset.entries.indices)]
    val sliderColors = SliderDefaults.colors(thumbColor = palette.brandGold, activeTrackColor = palette.brandGold,
        inactiveTrackColor = palette.hairline)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("最小", fontSize = 12.sp, color = palette.inkSecondary)
            Spacer(Modifier.weight(1f))
            Text(preview.labelCopy.text, fontSize = 13.sp, color = palette.activeChipText)
            Spacer(Modifier.weight(1f))
            Text("最大", fontSize = 12.sp, color = palette.inkSecondary)
        }
        Slider(
            value = position,
            onValueChange = { position = it },
            onValueChangeFinished = {
                val chosen = ReaderFontScalePreset.entries[position.roundToInt().coerceIn(ReaderFontScalePreset.entries.indices)]
                if (chosen != selected) onSelect(chosen)
            },
            valueRange = 0f..ReaderFontScalePreset.entries.lastIndex.toFloat(),
            steps = ReaderFontScalePreset.entries.size - 2,
            modifier = Modifier.fillMaxWidth().semantics {
                contentDescription = "阅读字号滑块"
                stateDescription = preview.labelCopy.text
                // Accessibility changes are complete actions, with no pointer-release event.
                setProgress { requested ->
                    if (!requested.isFinite()) false else {
                        val chosen = ReaderFontScalePreset.entries[requested.roundToInt().coerceIn(ReaderFontScalePreset.entries.indices)]
                        position = chosen.ordinal.toFloat()
                        if (chosen != selected) onSelect(chosen)
                        true
                    }
                }
            },
            colors = sliderColors,
            thumb = { Box(Modifier.size(18.dp).background(palette.brandGold, CircleShape)) },
            track = { state -> SliderDefaults.Track(sliderState = state, modifier = Modifier.height(4.dp),
                colors = sliderColors, thumbTrackGapSize = 0.dp, drawStopIndicator = null) }
        )
        // Preview locally while dragging; apply the global scale only when interaction finishes.
        // The surrounding density already includes the selected app scale.
        Text("恰好的字号，让阅读更舒服。", fontSize = (16 * preview.scale / selected.scale).sp,
            lineHeight = (24 * preview.scale / selected.scale).sp, color = palette.inkSecondary)
    }
}
@Composable
internal fun NetworkRoutingSetting(initialExpanded: Boolean = false) {
    if (!EchRoutingPolicy.snapshot.supported) return
    val selected = EchRoutingMode.fromSelectablePref(EchRoutingPolicy.mode.prefValue)
    val scope = rememberCoroutineScope()
    var probing by remember { mutableStateOf(false) }
    var result by remember(selected) { mutableStateOf<String?>(null) }
    ExpandableSetting(LinDoIcons.Globe, "网络设置", selected.labelZh, initialExpanded = initialExpanded, share = NativeFeature.NETWORK) {
        SettingsChoices(
            options = listOf(EchRoutingMode.SMART_AUTO, EchRoutingMode.SYSTEM_DEFAULT),
            selected = selected,
            label = { it.labelZh },
            onSelect = EchRoutingPolicy::selectMode
        )
        Text(EchRoutingPolicy.statusSubtitle(), color = LocalPalette.current.inkSecondary)
        TextButton(
            enabled = !probing && EchRoutingPolicy.snapshot.mode == selected,
            onClick = {
                probing = true
                scope.launch {
                    try {
                        result = LinuxDoRepository.testForumConnection()
                    } finally {
                        probing = false
                    }
                }
            }
        ) {
            Text(if (probing) "正在测试连接…" else "测试连接")
        }
        EchRoutingPolicy.clearNetworkMemory?.let { clear ->
            Text("智能模式仅在本机记住最近 24 小时的网络判定，最多 16 条。当前检测结果优先。", color = LocalPalette.current.inkSecondary)
            TextButton(enabled = !probing, onClick = {
                scope.launch {
                    val cleared = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { clear() }
                    result = if (cleared) "已清除网络记忆，保留当前模式" else "网络记忆清除失败，请重试"
                }
            }) { Text("清除网络记忆") }
        }
        result?.let { Text(it, color = LocalPalette.current.inkSecondary) }
    }
}
