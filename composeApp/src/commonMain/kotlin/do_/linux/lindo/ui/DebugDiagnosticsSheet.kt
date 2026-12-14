package do_.linux.lindo.ui

import do_.linux.lindo.core.links.NativeFeature
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.core.copy.DiagnosticFilterTab
import do_.linux.lindo.core.copy.LinDoMessagesCopy
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.DiagnosticTimeRange
import do_.linux.lindo.core.diagnostics.DiagnosticLevel
import do_.linux.lindo.core.diagnostics.DiagnosticLogEntry
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.DiagnosticSendException
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.ui.components.LinDoIcons
import do_.linux.lindo.core.site.AuthorFeedbackSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun rememberDebugUnlockTapState(
    requiredTaps: Int = 7,
    tapWindowMs: Long = 2_400L,
    onUnlocked: () -> Unit
): Pair<String?, () -> Unit> {
    var tapCount by remember { mutableIntStateOf(0) }
    var lastTapAtMs by remember { mutableLongStateOf(0L) }
    var countdownHint by remember { mutableStateOf<String?>(null) }
    val latestOnUnlocked by rememberUpdatedState(onUnlocked)

    LaunchedEffect(tapCount) {
        if (tapCount in 4 until requiredTaps) {
            delay(tapWindowMs)
            countdownHint = null
            tapCount = 0
        }
    }

    val onTap: () -> Unit = {
        val now = System.currentTimeMillis()
        val nextCount = if (now - lastTapAtMs <= tapWindowMs) tapCount + 1 else 1
        lastTapAtMs = now
        if (nextCount >= requiredTaps) {
            tapCount = 0
            countdownHint = null
            LinDoDiagnosticLogger.info(
                DiagnosticCategory.SYSTEM,
                "DebugMode",
                "User unlocked DebugDiagnosticsSheet via consecutive version taps"
            )
            latestOnUnlocked()
        } else {
            tapCount = nextCount
            if (nextCount >= 4) {
                countdownHint = LinDoMessagesCopy.TAP_UNLOCK_DIAGNOSTICS_HINT.format(requiredTaps - nextCount)
            }
        }
    }
    return countdownHint to onTap
}

@Composable
internal fun ClearCacheOptionsDialog(onDismiss: () -> Unit, onClearCache: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LinDoConfirmDialog(
        title = "清理缓存？",
        confirmLabel = "清理",
        detail = "图片与临时数据将重新加载。\n账号和草稿会保留。",
        busy = busy,
        error = error,
        onDismiss = onDismiss,
        onConfirm = {
            if (!busy) {
                busy = true
                error = null
                scope.launch {
                    try {
                        onClearCache()
                        onDismiss()
                    } catch (cancelled: kotlinx.coroutines.CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        error = "清理未完成，请重试"
                    } finally {
                        busy = false
                    }
                }
            }
        }
    )
}

private data class ParsedDiagnosticSummary(
    val displayTitle: String,
    val badgeLabel: String? = null,
    val latencyLabel: String? = null
)

private val httpLogRegex = Regex(
    """^(GET|POST|PUT|DELETE|PATCH|HEAD)\s+https?://linux\.do([^\s]*)\s+->\s+([^\[\(]+?)(?:\s+\[([^\]]+)\])?\s+\((\d+ms),\s*([^)]+)\)$"""
)

private fun parseCleanDiagnosticSummary(entry: DiagnosticLogEntry): ParsedDiagnosticSummary {
    val raw = entry.summary.trim()
    val match = httpLogRegex.matchEntire(raw)
    if (match != null) {
        val method = match.groupValues[1]
        val rawPath = match.groupValues[2].ifBlank { "/" }
        val cleanPath = if (rawPath.length > 56) {
            val base = rawPath.substringBefore('?')
            val query = rawPath.substringAfter('?', "")
            if (query.isNotEmpty() && base.length < 44) "$base?…" else rawPath.take(54) + "…"
        } else {
            rawPath
        }
        val rawStatus = match.groupValues[3].trim()
        val status = when {
            rawStatus == "IO_ERR(js_timeout)" -> "请求超时"
            rawStatus == "IO_ERR(csrf_timeout)" -> "CSRF 获取超时"
            rawStatus == "IO_ERR(csrf_net_err)" -> "CSRF 网络异常"
            rawStatus == "IO_ERR(csrf_failed)" -> "CSRF 获取失败"
            rawStatus == "IO_ERR(js_fetch_err)" -> "网络请求失败"
            rawStatus == "IO_ERR(kotlin_timeout)" -> "桥接无响应超时"
            rawStatus == "IO_ERR(rebuild_aborted)" -> "WebView 重建中断"
            rawStatus == "IO_ERR(webview_not_ready)" || rawStatus == "IO_ERR(webview_not_ready_pre)" -> "WebView 初始化超时"
            rawStatus == "IO_ERR(webview_null)" || rawStatus == "IO_ERR(webview_null_pre)" -> "WebView 未就绪"
            rawStatus == "IO_ERR(kotlin_cancelled)" -> "请求已取消"
            rawStatus == "IO_ERR(app_paused)" -> "切后台取消"
            rawStatus == "IO_ERR(stale_after_pause)" -> "切回前台已清理超时请求"
            rawStatus.startsWith("IO_ERR(") -> "连接中断 " + rawStatus.removePrefix("IO_ERR")
            else -> rawStatus.replace("IO_ERR", "连接中断")
        }
        val flags = match.groupValues[4]
        val rawMs = match.groupValues[5].removeSuffix("ms").toLongOrNull()
        val latency = when {
            rawMs == null -> match.groupValues[5]
            rawMs >= 1_000L -> String.format(java.util.Locale.US, "%.1fs", rawMs / 1000.0)
            else -> "${rawMs}ms"
        }
        val badge = when {
            status.contains("429") -> "限流"
            flags.contains("challenge", ignoreCase = true) -> "CF 验证"
            else -> null
        }
        return ParsedDiagnosticSummary(
            displayTitle = "$method $cleanPath  ·  $status",
            badgeLabel = badge,
            latencyLabel = latency
        )
    }
    val localized = when (raw) {
        "User unlocked DebugDiagnosticsSheet via consecutive version taps" -> "连续点击版本号进入诊断面板"
        "Session authenticated via in-app WebView" -> "网页登录会话已确认"
        "Cloudflare verification completed" -> "站点安全验证已完成并恢复通行"
        else -> raw
            .replace("Callback accepted; OTP present=true", "系统浏览器一键授权回调成功")
            .replace("Callback accepted; OTP present=false", "系统浏览器授权回调已接收")
            .replace("https://linux.do/", "/")
    }
    return ParsedDiagnosticSummary(displayTitle = localized)
}

private fun formatCompactTimestamp(iso: String): String {
    // 2026-11-17T02:17:51.208+08:00 -> 11-17 02:17:51
    val datePart = iso.substringBefore('T')
    val monthDay = if (datePart.length >= 10) datePart.substring(5, 10) else ""
    val timePart = iso.substringAfter('T', "")
        .substringBefore('+')
        .substringBefore('Z')
        .substringBefore('.')
    return if (monthDay.isNotEmpty() && timePart.isNotEmpty()) "$monthDay $timePart" else timePart.ifEmpty { iso }
}

private fun levelLabelZh(level: DiagnosticLevel): String = when (level) {
    DiagnosticLevel.INFO -> "正常"
    DiagnosticLevel.WARN -> "警告"
    DiagnosticLevel.ERROR -> "异常"
    DiagnosticLevel.FATAL -> "崩溃"
}

private data class CollapsedDiagnosticItem(
    val entry: DiagnosticLogEntry,
    val repeatCount: Int
)

private fun collapseConsecutiveDiagnosticEntries(items: List<DiagnosticLogEntry>): List<CollapsedDiagnosticItem> {
    if (items.isEmpty()) return emptyList()
    val out = ArrayList<CollapsedDiagnosticItem>(items.size)
    for (item in items) {
        val prev = out.lastOrNull()
        val prevKey = prev?.let { parseCleanDiagnosticSummary(it.entry).displayTitle }
        val curKey = parseCleanDiagnosticSummary(item).displayTitle
        if (prev != null &&
            prev.entry.category == item.category &&
            prev.entry.level == item.level &&
            prev.entry.tag == item.tag &&
            prevKey == curKey
        ) {
            out[out.lastIndex] = prev.copy(repeatCount = prev.repeatCount + 1)
        } else {
            out.add(CollapsedDiagnosticItem(entry = item, repeatCount = 1))
        }
    }
    return out
}

@Composable
private fun ExportRangeSelector(range: DiagnosticTimeRange, onSelect: (DiagnosticTimeRange) -> Unit) {
    val p = LocalPalette.current
    var expanded by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("时间范围", Modifier.weight(1f), fontSize = 14.sp, color = p.inkPrimary)
        Box {
            Row(
                Modifier.heightIn(min = 44.dp).clip(LinDoTokens.ShapeXS)
                    .clickable(role = Role.Button) { expanded = true }
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(range.label, color = p.inkPrimary, fontSize = 14.sp)
                Icon(LinDoIcons.ChevronDown, null, Modifier.size(15.dp), tint = p.inkSecondary)
            }
            DropdownMenu(
                expanded = expanded, onDismissRequest = { expanded = false },
                containerColor = p.elevatedCardSurface, shape = LinDoTokens.ShapeS
            ) {
                DiagnosticTimeRange.entries.forEach { option ->
                    DropdownMenuItem(
                        text = { Text(option.label, color = p.inkPrimary, fontSize = 14.sp) },
                        trailingIcon = {
                            if (range == option) Icon(LinDoIcons.Check, null, Modifier.size(16.dp), tint = p.inkPrimary)
                        },
                        onClick = { onSelect(option); expanded = false }
                    )
                }
            }
        }
    }
}

@Composable
private fun ConfirmLogExport(
    canSend: Boolean, dismiss: () -> Unit, confirm: (Boolean, DiagnosticTimeRange) -> Unit
) {
    val palette = LocalPalette.current
    var send by remember(canSend) { mutableStateOf(canSend) }
    var range by remember { mutableStateOf(DiagnosticTimeRange.ALL) }
    SettingsConfirmation(
        title = "导出日志？",
        confirmLabel = if (send && canSend) "导出并发送" else "导出",
        onDismiss = dismiss,
        onConfirm = { confirm(send && canSend, range) },
        confirmModifier = Modifier.testTag("diagnostic_export_confirm")
    ) {
        ExportRangeSelector(range) { range = it }
        if (canSend) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).clip(LinDoTokens.ShapeXS)
                    .toggleable(send, role = Role.Checkbox) { send = it },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                Checkbox(send, onCheckedChange = null, colors = CheckboxDefaults.colors(
                    checkedColor = palette.publishBtnBg, checkmarkColor = palette.publishBtnContent,
                    uncheckedColor = palette.inkSecondary
                ))
                Text("导出并发给 @${AuthorFeedbackSpec.AUTHOR_USERNAME}", color = palette.inkPrimary, fontSize = 14.sp)
            }
        }
    }
}

private suspend fun saveDiagnosticFile(fileName: String, report: String): Pair<Boolean, String>? =
    suspendCancellableCoroutine { pending ->
        val handled = LinDoDiagnosticLogger.requestExport(fileName, report) { saved, message ->
            if (pending.isActive) pending.resume(saved to message)
        }
        if (!handled && pending.isActive) pending.resume(null)
    }

private data class DiagnosticNotice(val message: String, val success: Boolean = false)

@Composable
internal fun DebugDiagnosticsSheet(
    onChat: ((Int) -> Unit)? = null,
    onDismiss: () -> Unit
) {
    val palette = LocalPalette.current
    val logVer = LinDoDiagnosticLogger.logVersion
    var selectedTab by remember { mutableStateOf(DiagnosticFilterTab.ALL) }
    var statusBanner by remember { mutableStateOf<DiagnosticNotice?>(null) }
    var showClearConfirm by remember { mutableStateOf(false) }

    val scope = rememberCoroutineScope()
    var sheetActive by remember { mutableStateOf(true) }
    DisposableEffect(Unit) { onDispose { sheetActive = false } }
    val currentDismiss by rememberUpdatedState(onDismiss)
    val currentChat by rememberUpdatedState(onChat)

    var exportDialog by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    val requestDismiss = { if (!sending) onDismiss() }

    if (exportDialog) {
        val owner = remember { LinuxDoRepository.diagnosticSender() }
        val generation = remember { UserApiKeyAuthManager.sessionGeneration }
        ConfirmLogExport(owner != null && onChat != null, dismiss = { exportDialog = false }) { share, range ->
            if (exporting || !exportDialog) return@ConfirmLogExport
            exportDialog = false
            exporting = true
            statusBanner = null
            scope.launch {
                var saved = false
                try {
                    val report = LinDoDiagnosticLogger.buildExportReport(range)
                    val name = LinDoDiagnosticLogger.defaultExportFileName()
                    val result = saveDiagnosticFile(name, report)
                    if (result == null) {
                        if (sheetActive) statusBanner = DiagnosticNotice(if (share) "导出失败，未发送" else "导出失败")
                        return@launch
                    }
                    saved = result.first
                    if (!saved || !share || owner == null || currentChat == null) {
                        if (sheetActive) statusBanner = DiagnosticNotice(result.second, success = saved)
                        return@launch
                    }
                    sending = true
                    if (sheetActive) statusBanner = DiagnosticNotice("正在发送…")
                    val channel = withContext(NonCancellable) {
                        LinuxDoRepository.sendDiagnosticReport(owner, generation, name, report)
                    }
                    if (!sheetActive) return@launch
                    ensureActive()
                    if (generation != UserApiKeyAuthManager.sessionGeneration || owner != LinuxDoRepository.diagnosticSender()) {
                        statusBanner = DiagnosticNotice("已导出并发送，账号已切换")
                        return@launch
                    }
                    statusBanner = DiagnosticNotice("已发送", success = true)
                    currentDismiss()
                    currentChat?.invoke(channel)
                } catch (e: DiagnosticSendException) {
                    if (sheetActive) statusBanner = DiagnosticNotice(e.notice)
                } catch (cancelled: CancellationException) {
                    ensureActive()
                    if (sheetActive) statusBanner = DiagnosticNotice(if (saved) "已导出，账号已切换" else "操作已取消")
                } catch (_: Exception) {
                    if (sheetActive) statusBanner = DiagnosticNotice(if (saved) "已导出，未发送" else "导出失败")
                } finally {
                    sending = false
                    exporting = false
                }
            }
        }
    }

    LaunchedEffect(statusBanner) {
        if (statusBanner != null) {
            delay(2_600L)
            statusBanner = null
        }
    }

    val allEntries = remember(logVer) { LinDoDiagnosticLogger.snapshotEntries(null) }
    val entries = remember(allEntries, selectedTab) {
        val cat = selectedTab.category
        if (cat == null) allEntries else allEntries.filter { it.category == cat }
    }
    val collapsedEntries = remember(entries) { collapseConsecutiveDiagnosticEntries(entries) }
    val categoryCounts = remember(allEntries) {
        allEntries.groupingBy { it.category }.eachCount()
    }
    val diskSizeBytes = remember(logVer) { LinDoDiagnosticLogger.persistedFileSizeBytes() }

    val statusSnapshot = remember(logVer) {
        val cookies = runCatching { CookieSentinel.resolveWinningCookies(targetHost = "linux.do") }.getOrDefault(emptyMap())
        val hasT = cookies["_t"]?.value?.let { it.isNotBlank() && it != "demo_session_token" } == true
        val hasCf = cookies["cf_clearance"]?.value?.isNotBlank() == true
        val isAuth = UserApiKeyAuthManager.isAuthorized()
        val cfCooldown = LinuxDoRepository.isChallengeCooldownActive()
        val rateLimited = LinuxDoRepository.isRateLimitedNow()
        Triple(isAuth && hasT, hasCf, cfCooldown || rateLimited)
    }

    LinDoFullScreenPage(onBack = requestDismiss) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .testTag("debug_diagnostics_sheet")
                .background(palette.cardSurface)
        ) {
            LinDoPageTopBar(title = LinDoMessagesCopy.DIAGNOSTICS_SHEET_TITLE.text, onBack = requestDismiss) {
                CopyFeatureLink(NativeFeature.DIAGNOSTICS)
                IconButton(
                    onClick = {
                        statusBanner = null
                        exportDialog = true
                    },
                    enabled = !exporting,
                    modifier = Modifier.size(44.dp).testTag("debug_export_logs_btn")
                ) {
                    if (exporting) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp, color = palette.inkSecondary)
                    else Icon(LinDoIcons.Download, "导出日志", Modifier.size(19.dp), tint = palette.inkPrimary)
                }
                if (allEntries.isNotEmpty()) {
                    IconButton(
                        onClick = { showClearConfirm = true }, enabled = !exporting,
                        modifier = Modifier.size(44.dp).testTag("debug_clear_logs_btn")
                    ) {
                        Icon(LinDoIcons.Trash, LinDoMessagesCopy.CLEAR_LOGS_ACTION.text,
                            Modifier.size(18.dp), tint = palette.inkSecondary)
                    }
                }
            }

            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                val (sessionHealthy, hasCfClearance, guardCooling) = statusSnapshot
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(LinDoDiagnosticLogger.APP_VERSION_DISPLAY, fontSize = 12.sp, color = palette.inkSecondary,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    val count = "${allEntries.size} 条"
                    val size = if (diskSizeBytes > 0) String.format(java.util.Locale.US, " · %.1f KB", diskSizeBytes / 1024.0) else ""
                    Text(count + size, color = palette.inkSecondary, fontSize = 12.sp)
                }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    DiagnosticStatus(
                        dotColor = if (sessionHealthy) Color(0xFF10B981) else palette.inkTertiary,
                        label = if (sessionHealthy) "已登录" else "访客模式"
                    )
                    DiagnosticStatus(
                        dotColor = when {
                            guardCooling -> Color(0xFFF59E0B)
                            hasCfClearance -> Color(0xFF10B981)
                            else -> palette.inkTertiary
                        },
                        label = when {
                            guardCooling -> "保护冷却中"
                            hasCfClearance -> "已有 CF 凭证"
                            else -> "通道就绪"
                        }
                    )
                    val echSnap = do_.linux.lindo.core.network.EchRoutingPolicy.snapshot
                    if (echSnap.supported) {
                        DiagnosticStatus(
                            dotColor = if (echSnap.active) Color(0xFF10B981) else palette.inkTertiary,
                            label = if (echSnap.active) "ECH 已开启" else "ECH 默认"
                        )
                    }
                }

                AnimatedVisibility(visible = statusBanner != null) {
                    statusBanner?.let { notice ->
                        val shape = RoundedCornerShape(if (palette.isLightweight) 4.dp else 8.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .semantics { liveRegion = LiveRegionMode.Polite }
                                .clip(shape)
                                .background(palette.subtleSurface)
                                .border(0.5.dp, palette.hairline, shape)
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(
                                if (notice.success) LinDoIcons.Check else LinDoIcons.InfoCircle,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp).testTag(
                                    if (notice.success) "diagnostic_status_success" else "diagnostic_status_info"
                                ),
                                tint = if (notice.success) palette.activeChipText else palette.inkSecondary
                            )
                            Text(
                                text = notice.message,
                                fontSize = 12.sp,
                                color = palette.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(18.dp)
                ) {
                    DiagnosticFilterTab.entries.forEach { tab ->
                        val active = selectedTab == tab
                        val count = tab.category?.let { categoryCounts[it] ?: 0 } ?: allEntries.size
                        Box(
                            Modifier.heightIn(min = 40.dp).pointerHoverIcon(PointerIcon.Hand)
                                .selectable(active, role = Role.Tab) { selectedTab = tab },
                            contentAlignment = Alignment.Center
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(tab.labelCopy.text, fontSize = 14.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (active) palette.inkPrimary else palette.inkSecondary)
                                if (count > 0) Text(count.toString(), fontSize = 11.sp, color = palette.inkSecondary)
                            }
                            if (active) Box(Modifier.align(Alignment.BottomCenter).size(16.dp, 3.dp)
                                .background(palette.tabIndicatorColor, CircleShape))
                        }
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            // 4. 扁平化 0.5dp 内缩分割线列表（彻底告别厚重粗糙的方框堆叠）
            if (entries.isEmpty()) {
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    LinDoEmptyState(message = LinDoMessagesCopy.NO_MATCHING_DIAGNOSTIC_LOGS.text)
                }
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(vertical = 2.dp)
                ) {
                    itemsIndexed(collapsedEntries, key = { _, it -> it.entry.id }) { index, collapsed ->
                        val entry = collapsed.entry
                        val repeatCount = collapsed.repeatCount
                        var expanded by remember(entry.id) { mutableStateOf(entry.category == DiagnosticCategory.CRASH) }
                        val parsed = remember(entry.id, entry.summary) { parseCleanDiagnosticSummary(entry) }
                        val compactTime = remember(entry.id, entry.timestampIso) { formatCompactTimestamp(entry.timestampIso) }
                        val dotColor = when (entry.level) {
                            DiagnosticLevel.FATAL, DiagnosticLevel.ERROR -> Color(0xFFEF4444)
                            DiagnosticLevel.WARN -> Color(0xFFF59E0B)
                            DiagnosticLevel.INFO -> if (entry.category == DiagnosticCategory.AUTH) Color(0xFF10B981) else Color(0xFF3B82F6)
                        }

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .pointerHoverIcon(PointerIcon.Hand)
                                .clickable { expanded = !expanded }
                                .padding(horizontal = 16.dp, vertical = 11.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .padding(top = 6.dp)
                                        .size(6.5.dp)
                                        .clip(CircleShape)
                                        .background(dotColor)
                                )

                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Text(
                                            text = "${entry.category.labelZh} · ${levelLabelZh(entry.level)}",
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = dotColor
                                        )
                                        if (entry.tag.isNotBlank() && entry.tag != "App") {
                                            Text(
                                                text = entry.tag,
                                                fontSize = 11.5.sp,
                                                color = palette.inkTertiary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                        parsed.badgeLabel?.let { badge ->
                                            Box(
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(4.dp))
                                                    .background(dotColor.copy(alpha = 0.12f))
                                                    .padding(horizontal = 5.dp, vertical = 1.dp)
                                            ) {
                                                Text(
                                                    text = badge,
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    color = dotColor
                                                )
                                            }
                                        }
                                        if (repeatCount > 1) {
                                            Box(
                                                modifier = Modifier
                                                    .clip(CircleShape)
                                                    .background(palette.subtleSurface)
                                                    .border(0.5.dp, palette.hairline, CircleShape)
                                                    .padding(horizontal = 5.5.dp, vertical = 0.5.dp)
                                            ) {
                                                Text(
                                                    text = "×$repeatCount",
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = palette.inkSecondary
                                                )
                                            }
                                        }
                                        Spacer(Modifier.weight(1f))
                                        parsed.latencyLabel?.let { lat ->
                                            Text(
                                                text = lat,
                                                fontSize = 11.sp,
                                                color = palette.inkTertiary
                                            )
                                        }
                                        Text(
                                            text = compactTime,
                                            fontSize = 11.sp,
                                            color = palette.inkTertiary
                                        )
                                    }

                                    Text(
                                        text = parsed.displayTitle,
                                        fontSize = 13.2.sp,
                                        lineHeight = 19.sp,
                                        color = palette.inkPrimary,
                                        maxLines = if (expanded) 6 else 2,
                                        overflow = TextOverflow.Ellipsis
                                    )

                                    AnimatedVisibility(visible = expanded) {
                                        Column(
                                            modifier = Modifier
                                                .padding(top = 6.dp)
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(palette.subtleSurface)
                                                .border(0.5.dp, palette.hairline, RoundedCornerShape(8.dp))
                                                .padding(10.dp),
                                            verticalArrangement = Arrangement.spacedBy(6.dp)
                                        ) {
                                            Text(
                                                text = entry.timestampIso,
                                                fontSize = 10.5.sp,
                                                fontFamily = FontFamily.Monospace,
                                                color = palette.inkTertiary
                                            )
                                            SelectionContainer {
                                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                    Text(
                                                        text = entry.summary,
                                                        fontSize = 11.5.sp,
                                                        lineHeight = 16.5.sp,
                                                        fontFamily = FontFamily.Monospace,
                                                        color = palette.inkPrimary
                                                    )
                                                    if (!entry.detail.isNullOrBlank()) {
                                                        HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                                                        Text(
                                                            text = entry.detail,
                                                            fontSize = 11.sp,
                                                            lineHeight = 16.sp,
                                                            fontFamily = FontFamily.Monospace,
                                                            color = palette.inkSecondary
                                                        )
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }

                                Icon(
                                    imageVector = if (expanded) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                                    contentDescription = null,
                                    modifier = Modifier
                                        .padding(top = 4.dp)
                                        .size(14.dp),
                                    tint = palette.inkTertiary.copy(alpha = 0.7f)
                                )
                            }
                        }

                        if (index < collapsedEntries.lastIndex) {
                            HorizontalDivider(
                                thickness = 0.5.dp,
                                color = palette.hairline,
                                modifier = Modifier.padding(start = 32.dp, end = 16.dp)
                            )
                        }
                    }
                }
            }
        }
    }

    if (showClearConfirm) {
        LinDoConfirmDialog(
            title = "清空诊断日志？",
            confirmLabel = LinDoMessagesCopy.CLEAR_LOGS_ACTION.text,
            detail = "本地保存的网络与异常诊断记录将被清空，不影响登录状态与草稿。",
            destructive = true,
            onDismiss = { showClearConfirm = false },
            onConfirm = {
                showClearConfirm = false
                LinDoDiagnosticLogger.clearAllLogs()
                statusBanner = DiagnosticNotice(LinDoMessagesCopy.CLEARED_ALL_DIAGNOSTIC_LOGS.text, success = true)
            }
        )
    }
}

@Composable
private fun DiagnosticStatus(
    dotColor: Color,
    label: String
) {
    val palette = LocalPalette.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Box(
            modifier = Modifier
                .size(5.5.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = label,
            fontSize = 11.sp,
            color = palette.inkSecondary,
            maxLines = 1
        )
    }
}
