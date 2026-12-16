package do_.linux.lindo.ui

import do_.linux.lindo.core.links.NativeFeature
import do_.linux.lindo.core.links.resolveFeature
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.network.EchRoutingPolicy
import do_.linux.lindo.core.update.AppUpdateManager
import do_.linux.lindo.ui.components.LinDoIcons
import kotlinx.coroutines.launch

@Composable
internal fun CopyFeatureLink(item: NativeFeature) {
    val clipboard = LocalClipboardManager.current
    val palette = LocalPalette.current
    var menu by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf("") }
    Box {
        val copied = result == "已复制"
        LaunchedEffect(copied) { if (copied) { kotlinx.coroutines.delay(1500); result = "" } }
        IconButton(onClick = { menu = true; result = "" },
            modifier = Modifier.semantics { if (copied) stateDescription = "已复制" }) {
            Icon(if (copied) LinDoIcons.Check else LinDoIcons.Link,
                "分享功能链接 · " + item.path, Modifier.size(18.dp),
                tint = if (copied) palette.activeChipText else palette.inkSecondary)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false },
            shape = if (palette.isLightweight) LinDoTokens.ShapeXS else LinDoTokens.ShapeS,
            containerColor = palette.elevatedCardSurface, tonalElevation = 0.dp) {
            if (result.isNotEmpty()) {
                SelectionContainer { Text(result, Modifier.padding(14.dp).widthIn(max = 260.dp), color = palette.inkPrimary) }
            } else {
                fun copy(text: String) {
                    result = runCatching { clipboard.setText(AnnotatedString(text)); "已复制" }.getOrElse { text }
                    if (result == "已复制") menu = false
                }
                DropdownMenuItem(text = { Text("复制页面链接", color = palette.inkPrimary, fontSize = LinDoTokens.Sub) },
                    leadingIcon = { Icon(LinDoIcons.Link, null, Modifier.size(18.dp), palette.inkSecondary) },
                    onClick = { copy(item.url) })
                DropdownMenuItem(text = { Text("复制为 Markdown", color = palette.inkPrimary, fontSize = LinDoTokens.Sub) },
                    leadingIcon = { Icon(LinDoIcons.Code, null, Modifier.size(18.dp), palette.inkSecondary) },
                    onClick = { copy(item.markdown()) })
            }
        }
    }
}

@Composable
internal fun FeaturePicker(selected: String, insert: (String) -> Unit) {
    val palette = LocalPalette.current
    var query by remember { mutableStateOf("") }
    val items = NativeFeature.entries.filter { (it.path + it.terms + it.slug).contains(query.trim(), true) }
    Column(Modifier.fillMaxWidth().heightIn(max = 360.dp).padding(horizontal = 12.dp)) {
        LinDoCompactField(query, { query = it }, "搜索功能", "feature-search", "搜索功能",
            modifier = Modifier.padding(bottom = 6.dp), search = true)
        Column(Modifier.verticalScroll(rememberScrollState())) {
            if (items.isEmpty()) Text("未找到对应功能", Modifier.padding(12.dp),
                fontSize = LinDoTokens.Sub, color = palette.inkSecondary)
            items.forEach { item ->
                val icon = when (item) {
                    NativeFeature.BETA -> LinDoIcons.Download
                    NativeFeature.NETWORK -> LinDoIcons.Globe
                    NativeFeature.DIAGNOSTICS -> LinDoIcons.FileText
                    NativeFeature.APPEARANCE -> LinDoIcons.Layers
                    NativeFeature.APPS -> LinDoIcons.AppsGrid
                    NativeFeature.SHORTCUTS -> LinDoIcons.Terminal
                }
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .clickable(role = Role.Button) { insert(item.markdown(selected)) }
                    .padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Icon(icon, null, Modifier.size(18.dp), palette.inkSecondary)
                    Text(item.path.substringAfter(" → "), Modifier.weight(1f), color = palette.inkPrimary,
                        fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    Text(item.path.substringBefore(" → "), color = palette.inkSecondary, fontSize = LinDoTokens.Meta)
                }
            }
        }
    }
}

@Composable
internal fun BetaCheckPrompt(close: () -> Unit, feedback: (String?) -> Unit) {
    val scope = rememberCoroutineScope()
    var checking by remember { mutableStateOf(false) }
    LinDoConfirmDialog(
        title = "体验 Beta 测试版",
        detail = "我的 → Beta 版本 · 当前 ${do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger.APP_VERSION_NAME}\n\nBeta 版本包含尚未正式发布的改进，可能不稳定。仅手动获取，不会触发全局更新弹窗提醒。正式版发布后可直接覆盖升级回正式版。检查后由你选择是否下载。",
        confirmLabel = "检查 Beta 版本", busy = checking,
        titleAction = { CopyFeatureLink(NativeFeature.BETA) },
        onDismiss = close,
        onConfirm = {
            if (!checking && !AppUpdateManager.downloading && !AppUpdateManager.betaChecking) {
                checking = true
                feedback(null)
                scope.launch {
                    try {
                        AppUpdateManager.checkBetaUpdate().onSuccess { info ->
                            when {
                                info.hasUpdate -> AppUpdateManager.openBetaDownloadDialog(info)
                                info.latestVersionName.isNotBlank() && do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger.APP_VERSION_NAME.contains('-') ->
                                    feedback("当前已是最新测试版")
                                else -> feedback("当前暂无可用的新版 Beta 测试版")
                            }
                        }.onFailure { feedback(AppUpdateManager.checkFailureLabel(it, "检查失败，请稍后重试")) }
                    } finally { checking = false; close() }
                }
            }
        }
    )
}

@Composable
internal fun FeatureOverlay(
    item: NativeFeature?, style: LinDoVisualStyle, selectStyle: (LinDoVisualStyle) -> Unit,
    onDiagnosticChat: ((Int) -> Unit)? = null, close: () -> Unit
) {
    var feedback by remember { mutableStateOf<String?>(null) }
    feedback?.let { text ->
        SettingsPanel("Beta 版本", onDismiss = { feedback = null }) {
            Spacer(Modifier.height(12.dp))
            Text(text, color = LocalPalette.current.inkSecondary, fontSize = LinDoTokens.Sub)
            Spacer(Modifier.height(18.dp))
            SettingsAction("知道了", { feedback = null }, Modifier.fillMaxWidth(), primary = true)
        }
    }
    when (item) {
        null -> Unit
        NativeFeature.BETA -> BetaCheckPrompt(close) { feedback = it }
        NativeFeature.DIAGNOSTICS -> DebugDiagnosticsSheet(onChat = onDiagnosticChat, onDismiss = close)
        else -> SettingsPanel(
            title = item.path.substringAfter(" → "), onDismiss = close,
            titleAction = {
                CopyFeatureLink(item)
                IconButton(onClick = close) {
                    Icon(LinDoIcons.Close, "关闭", Modifier.size(18.dp), LocalPalette.current.inkSecondary)
                }
            }
        ) {
            Spacer(Modifier.height(8.dp))
            val palette = LocalPalette.current
            // In dark mode the default subtle and elevated surfaces have the same colour.
            val controls = if (palette.subtleSurface == palette.elevatedCardSurface) palette.copy(
                subtleSurface = palette.inkPrimary.copy(alpha = 0.07f).compositeOver(palette.elevatedCardSurface)
            ) else palette
            CompositionLocalProvider(LocalPalette provides controls) {
                when (item) {
                    NativeFeature.NETWORK -> if (EchRoutingPolicy.snapshot.supported) {
                        NetworkRoutingSetting(initialExpanded = true)
                    } else Text("当前平台不支持网络设置", fontSize = LinDoTokens.Sub, color = LocalPalette.current.inkSecondary)
                    NativeFeature.APPEARANCE -> SettingsChoices(
                        options = LinDoVisualStyle.entries, selected = style, label = { it.label }, fillRow = true,
                        optionVisual = { option, tint ->
                            Icon(if (option == LinDoVisualStyle.LIGHTWEIGHT) LinDoIcons.Layers else LinDoIcons.Sparkles,
                                null, Modifier.size(15.dp), tint)
                        }, onSelect = selectStyle
                    )
                    NativeFeature.SHORTCUTS -> Text("请在电脑端打开「我的 → 操作快捷键」。",
                        fontSize = LinDoTokens.Sub, color = LocalPalette.current.inkSecondary)
                    else -> Text(item.path)
                }
            }
        }
    }
}

@Composable
internal fun GuestWelcomeChoice(browse: () -> Unit) {
    val palette = LocalPalette.current
    var rememberChoice by remember { mutableStateOf(false) }
    if (GuestStartup.deferred) {
        Text("暂时无法读取账号，请解锁设备后返回重试。", color = palette.inkSecondary, fontSize = 13.sp)
        return
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).heightIn(min = 48.dp).clickable { rememberChoice = !rememberChoice },
            verticalAlignment = Alignment.CenterVertically) {
            Checkbox(rememberChoice, null, Modifier.padding(end = 8.dp))
            Text("下次打开直接看帖", color = palette.inkSecondary, fontSize = 13.sp)
        }
        TextButton(onClick = {
            if (GuestStartup.deferred || do_.linux.lindo.core.network.SavedAccounts.busy) return@TextButton
            GuestStartup.select(if (rememberChoice) GuestChoice.BROWSE else GuestChoice.WELCOME)
            browse()
        }, modifier = Modifier.heightIn(min = 48.dp)) {
            Text("先逛逛", color = palette.activeChipText, fontSize = 14.sp)
        }
    }
}

@Composable
internal fun GuestPreferenceRow() {
    SettingsToggleRow(LinDoIcons.User, "下次打开直接看帖", GuestStartup.choice == GuestChoice.BROWSE,
        hint = "仅在未登录时生效") {
        GuestStartup.select(if (it) GuestChoice.BROWSE else GuestChoice.WELCOME)
    }
}

@Composable
internal fun featureUriHandler(open: (NativeFeature) -> Unit): androidx.compose.ui.platform.UriHandler {
    val base = androidx.compose.ui.platform.LocalUriHandler.current
    val latest by rememberUpdatedState(open)
    return remember(base) {
        object : androidx.compose.ui.platform.UriHandler {
            override fun openUri(uri: String) {
                resolveFeature(uri)?.let { latest(it) } ?: base.openUri(uri)
            }
        }
    }
}

@Composable
internal fun rememberUpdatedFeatureOpen(open: (NativeFeature) -> Unit): (NativeFeature) -> Unit {
    val action by rememberUpdatedState(open)
    return remember { { item -> action(item) } }
}
