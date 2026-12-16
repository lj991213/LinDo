package do_.linux.lindo.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import do_.linux.lindo.core.copy.LinDoFeedCopy
import do_.linux.lindo.core.links.PlatformAndroidSystemSettings
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.model.TopicRepliesFilterMode
import do_.linux.lindo.core.model.TopicSummary
import do_.linux.lindo.ui.components.LinDoIcons
import kotlin.math.roundToInt

internal enum class NavigationItem(val tab: MainTab?) {
    HOME(MainTab.HOME), DISCOVER(MainTab.DISCOVER), PUBLISH(null), MESSAGES(MainTab.MESSAGES), PROFILE(MainTab.PROFILE);

    val label: String get() = tab?.title ?: "发布"

    companion object {
        fun restore(raw: String?): List<NavigationItem> {
            val saved = raw.orEmpty().split(',').mapNotNull { id -> entries.find { it.name == id } }
            return (saved + entries).distinct()
        }
    }
}

internal enum class DiscoverSection(val key: String, val label: String) {
    HOT_TOPICS("hot-topics", "热门话题"),
    CATEGORIES("categories", LinDoFeedCopy.SECTION_COMMUNITY_CATEGORIES.text),
    TAGS("tags", LinDoFeedCopy.SECTION_POPULAR_TAGS.text),
    ECOSYSTEM("ecosystem", LinDoFeedCopy.SECTION_OFFICIAL_ECOSYSTEM.text);

    val icon: ImageVector
        get() = when (this) {
            HOT_TOPICS -> LinDoIcons.Flame
            CATEGORIES -> LinDoIcons.AppsGrid
            TAGS -> LinDoIcons.FaTag
            ECOSYSTEM -> LinDoIcons.Sparkles
        }

    companion object {
        fun restore(raw: String?): List<DiscoverSection> {
            val saved = raw.orEmpty()
                .split(',')
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .mapNotNull { id ->
                    entries.find {
                        it.name.equals(id, ignoreCase = true) || it.key.equals(id, ignoreCase = true)
                    }
                }
            return (saved + entries).distinct()
        }

        fun serialize(order: List<DiscoverSection>): String =
            (order + entries).distinct().joinToString(",") { it.name }
    }
}

internal fun normalizeReaderFontFamily(raw: String?): String = when (raw?.trim()?.lowercase()) {
    "serif" -> "serif"
    "mono" -> "mono"
    else -> "sans"
}

internal fun normalizeReaderFontStep(step: Int): Int = step.coerceIn(-2, 6)

internal fun normalizeReaderWidthMode(raw: String?): String = when (raw?.trim()?.lowercase()) {
    "narrow" -> "narrow"
    "wide" -> "wide"
    "full" -> "full"
    else -> "standard"
}

internal fun normalizeReaderPaperMode(raw: String?): String = when (raw?.trim()?.lowercase()) {
    "light" -> "light"
    "sepia" -> "sepia"
    "dark" -> "dark"
    else -> "theme"
}

internal data class CustomizationPreferences(
    val showHomeMotto: Boolean = false,
    val keepOpenTopics: Boolean = false,
    val navOrder: List<NavigationItem> = NavigationItem.entries.toList(),
    val autoOpenFirstTopic: Boolean = false,
    val rememberReadingFloor: Boolean = true,
    val discoverSectionOrder: List<DiscoverSection> = DiscoverSection.entries.toList(),
    val hideMascot: Boolean = false,
    val expandFloorRepliesByDefault: Boolean = false,
    val compactAdjacentReplyQuote: Boolean = true,
    val floatingRefreshButton: Boolean = false,
    val floatingRefreshOnRight: Boolean = true,
    val floatingRefreshYRatio: Float = FLOATING_REFRESH_DEFAULT_Y_RATIO,
    val showExactPostTime: Boolean = false,
    val flatPostStreamLayout: Boolean = false,
    val quickSilentBookmark: Boolean = false,
    val showPostSignatures: Boolean = true,
    val playAnimatedSignatures: Boolean = true,
    val readerFontFamily: String = "sans",
    val readerFontStep: Int = 0,
    val readerWidthMode: String = "standard",
    val readerPaperMode: String = "theme",
    val openExternalLinksInAppTab: Boolean = true,
    val lockPhonePortrait: Boolean = false,
    val pendingFeedNewTopicsOnly: Boolean = false
)

internal object CommunityCustomization {
    var preferences by mutableStateOf(CustomizationPreferences())
        private set
    var onPersist: ((CustomizationPreferences) -> Unit)? = null

    fun restore(
        showMotto: Boolean,
        keepTopics: Boolean,
        order: String?,
        autoOpenFirstTopic: Boolean = false,
        rememberReadingFloor: Boolean = true,
        discoverSectionOrder: String? = null,
        hideMascot: Boolean = false,
        floatingRefreshButton: Boolean = false,
        floatingRefreshOnRight: Boolean = true,
        floatingRefreshYRatio: Float = FLOATING_REFRESH_DEFAULT_Y_RATIO,
        expandFloorRepliesByDefault: Boolean = false,
        compactAdjacentReplyQuote: Boolean = true,
        showExactPostTime: Boolean = false,
        flatPostStreamLayout: Boolean = false,
        quickSilentBookmark: Boolean = false,
        showPostSignatures: Boolean = true,
        playAnimatedSignatures: Boolean = true,
        readerFontFamily: String = "sans",
        readerFontStep: Int = 0,
        readerWidthMode: String = "standard",
        readerPaperMode: String = "theme",
        openExternalLinksInAppTab: Boolean = true,
        lockPhonePortrait: Boolean = false,
        pendingFeedNewTopicsOnly: Boolean = false
    ) {
        preferences = CustomizationPreferences(
            showHomeMotto = showMotto,
            keepOpenTopics = false,
            navOrder = NavigationItem.restore(order),
            autoOpenFirstTopic = autoOpenFirstTopic,
            rememberReadingFloor = rememberReadingFloor,
            discoverSectionOrder = DiscoverSection.restore(discoverSectionOrder),
            hideMascot = hideMascot,
            showExactPostTime = showExactPostTime,
            expandFloorRepliesByDefault = expandFloorRepliesByDefault,
            compactAdjacentReplyQuote = compactAdjacentReplyQuote,
            floatingRefreshButton = floatingRefreshButton,
            floatingRefreshOnRight = floatingRefreshOnRight,
            floatingRefreshYRatio = clampFloatingRefreshYRatio(floatingRefreshYRatio),
            flatPostStreamLayout = flatPostStreamLayout,
            quickSilentBookmark = quickSilentBookmark,
            showPostSignatures = showPostSignatures,
            playAnimatedSignatures = playAnimatedSignatures,
            readerFontFamily = normalizeReaderFontFamily(readerFontFamily),
            readerFontStep = normalizeReaderFontStep(readerFontStep),
            readerWidthMode = normalizeReaderWidthMode(readerWidthMode),
            readerPaperMode = normalizeReaderPaperMode(readerPaperMode),
            openExternalLinksInAppTab = openExternalLinksInAppTab,
            lockPhonePortrait = lockPhonePortrait,
            pendingFeedNewTopicsOnly = pendingFeedNewTopicsOnly
        )
    }

    fun update(next: CustomizationPreferences) {
        val sanitized = next.copy(
            keepOpenTopics = false,
            readerFontFamily = normalizeReaderFontFamily(next.readerFontFamily),
            readerFontStep = normalizeReaderFontStep(next.readerFontStep),
            readerWidthMode = normalizeReaderWidthMode(next.readerWidthMode),
            readerPaperMode = normalizeReaderPaperMode(next.readerPaperMode)
        )
        preferences = sanitized
        onPersist?.invoke(sanitized)
    }
}

@Composable
internal fun PostTimeSetting() {
    SettingsToggleRow(
        icon = LinDoIcons.Calendar,
        title = "显示完整回复时间",
        checked = CommunityCustomization.preferences.showExactPostTime,
        hint = "按本地时间显示，精确到分钟"
    ) { enabled ->
        CommunityCustomization.update(CommunityCustomization.preferences.copy(showExactPostTime = enabled))
    }
}

@Composable
internal fun CustomizationSetting() {
    val prefs = CommunityCustomization.preferences
    val palette = LocalPalette.current
    ExpandableSetting(LinDoIcons.Wrench, "佬友定制", "", fullWidth = true) {
        Column(Modifier.fillMaxWidth().padding(start = 34.dp)) {
            SettingsToggleRow(null, "显示首页标语", prefs.showHomeMotto) {
                CommunityCustomization.update(prefs.copy(showHomeMotto = it))
            }
            SettingsToggleRow(null, "自动打开首页第一帖", prefs.autoOpenFirstTopic) {
                CommunityCustomization.update(prefs.copy(autoOpenFirstTopic = it))
            }
            SettingsToggleRow(null, "记住上次查看楼层", prefs.rememberReadingFloor) {
                CommunityCustomization.update(prefs.copy(rememberReadingFloor = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "原站顺序（平铺阅读）",
                checked = prefs.flatPostStreamLayout,
                hint = "按 #1 → #N 线性展示，可按需原地展开父楼与子回复"
            ) {
                CommunityCustomization.update(prefs.copy(flatPostStreamLayout = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "默认展开楼层关联回复",
                checked = prefs.expandFloorRepliesByDefault && !prefs.flatPostStreamLayout,
                hint = if (prefs.flatPostStreamLayout) "平铺阅读模式下默认收起关联回复，避免重复阅读" else null,
                enabled = !prefs.flatPostStreamLayout
            ) {
                CommunityCustomization.update(prefs.copy(expandFloorRepliesByDefault = it))
            }
            SettingsToggleRow(null, "精简紧邻上一楼引用", prefs.compactAdjacentReplyQuote) {
                CommunityCustomization.update(prefs.copy(compactAdjacentReplyQuote = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "单击静默收藏",
                checked = prefs.quickSilentBookmark,
                hint = "开启后点击收藏直接添加书签；关闭时点击直出备注与提醒编辑"
            ) {
                CommunityCustomization.update(prefs.copy(quickSilentBookmark = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "显示帖子与回复个人签名",
                checked = prefs.showPostSignatures,
                hint = "展示楼层底部的小尾巴签名"
            ) {
                CommunityCustomization.update(prefs.copy(showPostSignatures = it))
            }
            if (prefs.showPostSignatures) {
                val forceStaticSig = palette.isLightweight || !do_.linux.lindo.core.network.UserApiKeyAuthManager.uiEnableAnimations
                SettingsToggleRow(
                    icon = null,
                    title = "播放动态签名",
                    checked = prefs.playAnimatedSignatures && !forceStaticSig,
                    hint = if (forceStaticSig) "轻量主题或关闭动效时已自动静态展示" else "视口内按需播放动态签名",
                    enabled = !forceStaticSig
                ) {
                    CommunityCustomization.update(prefs.copy(playAnimatedSignatures = it))
                }
            }
            SettingsToggleRow(null, "悬浮刷新按钮", prefs.floatingRefreshButton) {
                CommunityCustomization.update(prefs.copy(floatingRefreshButton = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "隐藏零度娘元素",
                checked = prefs.hideMascot || palette.isLightweight,
                hint = if (palette.isLightweight) "轻量主题已自动联动" else null,
                enabled = !palette.isLightweight
            ) {
                CommunityCustomization.update(prefs.copy(hideMascot = it))
            }
            SettingsToggleRow(
                icon = null,
                title = "仅提示新建主题",
                checked = prefs.pendingFeedNewTopicsOnly,
                hint = "首页「动态」流仅在出现全新话题时提示，忽略旧帖回帖顶起"
            ) {
                CommunityCustomization.update(prefs.copy(pendingFeedNewTopicsOnly = it))
            }
            if (isAndroidRuntime) {
                SettingsToggleRow(
                    icon = null,
                    title = "应用内打开外部链接",
                    checked = prefs.openExternalLinksInAppTab,
                    hint = "使用系统安全隔离标签页打开外链，不共享客户端登录凭据"
                ) {
                    CommunityCustomization.update(prefs.copy(openExternalLinksInAppTab = it))
                }
                SettingsToggleRow(
                    icon = null,
                    title = "手机端锁定竖屏",
                    checked = prefs.lockPhonePortrait,
                    hint = "避免侧躺刷帖时自动横屏；平板与折叠屏展开态自动豁免"
                ) {
                    CommunityCustomization.update(prefs.copy(lockPhonePortrait = it))
                }
                if (PlatformAndroidSystemSettings.supportsAppLinkDefaultSetting) {
                    val defaultOpenEnabled = PlatformAndroidSystemSettings.isLinuxDoDefaultOpenEnabled
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .testTag("customization_default_open_links_row")
                            .clickable(role = Role.Button) {
                                PlatformAndroidSystemSettings.openAppLinkDefaultSettings?.invoke()
                            }
                            .heightIn(min = 48.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("默认打开站内链接", fontSize = 15.sp, color = palette.inkPrimary)
                            Text(
                                "在系统设置中勾选 linux.do 域名，点击分享链接直接进入 Lindo",
                                fontSize = 11.5.sp,
                                lineHeight = 15.sp,
                                color = palette.inkTertiary
                            )
                        }
                        Text(
                            text = if (defaultOpenEnabled) "已开启" else "去系统设置开启",
                            fontSize = 13.sp,
                            fontWeight = if (defaultOpenEnabled) FontWeight.SemiBold else FontWeight.Medium,
                            color = if (defaultOpenEnabled) palette.brandGold else palette.activeChipText
                        )
                        Icon(
                            LinDoIcons.ChevronRight,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = palette.inkSecondary
                        )
                    }
                    androidx.compose.material3.HorizontalDivider(
                        thickness = 0.5.dp,
                        color = palette.hairline
                    )
                }
            }
            var editingOrder by remember { mutableStateOf(false) }
            Row(
                Modifier.fillMaxWidth()
                    .semantics { stateDescription = if (editingOrder) "已展开" else "已收起" }
                    .clickable(role = Role.Button) { editingOrder = !editingOrder }
                    .heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("导航顺序", fontSize = 15.sp, color = palette.inkPrimary)
                Text(
                    if (editingOrder) "拖动排序" else prefs.navOrder.joinToString(" · ") { it.label },
                    Modifier.weight(1f), fontSize = 13.sp, maxLines = 1, textAlign = TextAlign.End,
                    overflow = TextOverflow.Ellipsis, color = palette.inkTertiary
                )
                Icon(if (editingOrder) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                    null, Modifier.size(14.dp), tint = palette.inkSecondary)
            }
            if (editingOrder) {
                ReorderableListEditor(
                    order = prefs.navOrder,
                    defaultOrder = NavigationItem.entries.toList(),
                    labelOf = { it.label },
                    iconOf = { it.tab?.unselectedIcon ?: LinDoIcons.Plus },
                    resetTag = "nav_order_reset_btn",
                    onOrderChanged = { next ->
                        CommunityCustomization.update(prefs.copy(navOrder = next))
                    }
                )
            }
            var editingDiscoverOrder by remember { mutableStateOf(false) }
            Row(
                Modifier.fillMaxWidth()
                    .testTag("customization_discover_order_toggle")
                    .semantics { stateDescription = if (editingDiscoverOrder) "已展开" else "已收起" }
                    .clickable(role = Role.Button) { editingDiscoverOrder = !editingDiscoverOrder }
                    .heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("发现页板块顺序", fontSize = 15.sp, color = palette.inkPrimary)
                Text(
                    if (editingDiscoverOrder) "拖动排序" else prefs.discoverSectionOrder.joinToString(" · ") { it.label },
                    Modifier.weight(1f), fontSize = 13.sp, maxLines = 1, textAlign = TextAlign.End,
                    overflow = TextOverflow.Ellipsis, color = palette.inkTertiary
                )
                Icon(if (editingDiscoverOrder) LinDoIcons.ChevronUp else LinDoIcons.ChevronDown,
                    null, Modifier.size(14.dp), tint = palette.inkSecondary)
            }
            if (editingDiscoverOrder) {
                ReorderableListEditor(
                    order = prefs.discoverSectionOrder,
                    defaultOrder = DiscoverSection.entries.toList(),
                    labelOf = { it.label },
                    iconOf = { it.icon },
                    resetTag = "discover_order_reset_btn",
                    onOrderChanged = { next ->
                        CommunityCustomization.update(prefs.copy(discoverSectionOrder = next))
                    }
                )
            }
        }
    }
}

@Composable
private fun <T : Any> ReorderableListEditor(
    order: List<T>,
    defaultOrder: List<T>,
    labelOf: (T) -> String,
    iconOf: (T) -> ImageVector,
    resetTag: String,
    onOrderChanged: (List<T>) -> Unit
) {
    val palette = LocalPalette.current
    fun move(from: Int, to: Int): Boolean {
        if (to !in order.indices || from == to) return false
        val next = order.toMutableList().apply { add(to, removeAt(from)) }
        onOrderChanged(next)
        return true
    }
    val rowHeight = 48.dp
    val heightPx = with(LocalDensity.current) { rowHeight.toPx() }
    val animations = LocalLinDoAnimations.current
    var held by remember(order) { mutableStateOf<T?>(null) }
    var dy by remember(order) { mutableFloatStateOf(0f) }
    val from = order.indexOf(held)
    val dest = (from + (dy / heightPx).roundToInt()).coerceIn(order.indices)
    val slots = if (from < 0) order else order.toMutableList().apply { add(dest, removeAt(from)) }

    Column(Modifier.fillMaxWidth()) {
        val listShape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(10.dp)
        Box(Modifier.fillMaxWidth().background(palette.subtleSurface, listShape).height(rowHeight * order.size)) {
            order.forEachIndexed { index, item -> key(item) {
                val dragging = held == item
                val target = if (dragging) index * heightPx + dy else slots.indexOf(item) * heightPx
                val position by animateFloatAsState(target,
                    animationSpec = if (dragging || !animations) snap() else tween(155))
                val shape = listShape
                val itemLabel = labelOf(item)
                Row(
                    Modifier.fillMaxWidth().height(rowHeight)
                        .offset { IntOffset(0, position.roundToInt()) }
                        .zIndex(if (dragging) 1f else 0f)
                        .graphicsLayer {
                            shadowElevation = if (dragging) 5.dp.toPx() else 0f
                            this.shape = shape
                        }
                        .background(if (dragging) palette.cardSurface else Color.Transparent, shape)
                        .then(if (dragging) Modifier.border(1.dp, palette.brandGold.copy(alpha = .65f), shape) else Modifier)
                        .semantics {
                            customActions = buildList {
                                if (index > 0) add(CustomAccessibilityAction("上移") { move(index, index - 1) })
                                if (index < order.lastIndex) add(CustomAccessibilityAction("下移") { move(index, index + 1) })
                            }
                        }.padding(start = 14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(iconOf(item), null, Modifier.size(16.dp), tint = palette.inkSecondary)
                    Spacer(Modifier.width(10.dp))
                    Text(itemLabel, Modifier.weight(1f), color = palette.inkPrimary, fontSize = 14.sp)
                    Box(Modifier.size(rowHeight).semantics { contentDescription = "拖动排序：" + itemLabel }.pointerInput(order) {
                        detectVerticalDragGestures(
                            onDragStart = { held = item; dy = 0f },
                            onDragCancel = { held = null; dy = 0f },
                            onDragEnd = {
                                val to = index + (dy / heightPx).roundToInt()
                                held = null
                                dy = 0f
                                move(index, to)
                            }
                        ) { change, distance ->
                            change.consume()
                            dy = (dy + distance).coerceIn(-index * heightPx, (order.lastIndex - index) * heightPx)
                        }
                    }, contentAlignment = Alignment.Center) {
                        val gripColor = if (dragging) palette.brandGold else palette.inkSecondary
                        Canvas(Modifier.size(10.dp, 15.dp)) {
                            val step = 5.dp.toPx()
                            for (x in 0..1) for (y in 0..2) {
                                drawCircle(gripColor, 1.3.dp.toPx(), Offset((x + .5f) * step, (y + .5f) * step))
                            }
                        }
                    }
                }
            } }
        }
        if (order != defaultOrder) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 6.dp, bottom = 2.dp),
                horizontalArrangement = Arrangement.End
            ) {
                Row(
                    modifier = Modifier
                        .testTag(resetTag)
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(role = Role.Button) { onOrderChanged(defaultOrder) }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(LinDoIcons.Refresh, null, Modifier.size(13.dp), tint = palette.inkSecondary)
                    Text("恢复默认", fontSize = 12.5.sp, color = palette.inkSecondary)
                }
            }
        }
    }
}

internal data class OpenTopicView(
    val detail: TopicDetailModel,
    val filter: TopicRepliesFilterMode,
    val firstIndex: Int = 0,
    val offset: Int = 0
)

/** Background tabs retain data and position. Only the foreground reader collects live updates. */
internal class OpenTopicTabs {
    val topics = mutableStateListOf<TopicSummary>()
    private val views = mutableMapOf<Int, OpenTopicView>()
    private val floors = mutableMapOf<Int, Int>()

    fun open(topic: TopicSummary) {
        val index = topics.indexOfFirst { it.id == topic.id }
        if (index < 0) topics.add(topic)
        else if (topics[index].title != topic.title) topics[index] = topic
    }

    fun rememberView(detail: TopicDetailModel, filter: TopicRepliesFilterMode) {
        if (topics.none { it.id == detail.id }) return
        if (detail.unavailable || detail.loadError != null) {
            views.remove(detail.id)
        } else if (detail.posts.isNotEmpty()) {
            val old = views[detail.id]
            if (old?.detail === detail && old.filter == filter) return
            views[detail.id] = OpenTopicView(detail, filter, old?.firstIndex ?: 0, old?.offset ?: 0)
        }
    }

    fun rememberPosition(id: Int, index: Int, offset: Int) {
        val view = views[id] ?: return
        views[id] = view.copy(firstIndex = index, offset = offset)
    }

    fun view(id: Int): OpenTopicView? = views[id]

    fun rememberFloor(id: Int, floor: Int) { if (floor > 0) floors[id] = floor }
    fun floor(id: Int): Int? = floors[id]
    fun remove(id: Int) {
        topics.removeAll { it.id == id }
        floors.remove(id)
        views.remove(id)
    }

    fun clearAll() {
        topics.clear()
        floors.clear()
        views.clear()
    }

    fun retainOnly(keepIds: Set<Int>) {
        topics.removeAll { it.id !in keepIds }
        floors.keys.retainAll(keepIds)
        views.keys.retainAll(keepIds)
    }
}

internal class TopicReaderBackStack<R>(private val maxDepth: Int = 10) {
    data class Entry<R>(
        val summary: TopicSummary,
        val view: OpenTopicView?,
        val floor: Int?,
        val returnSheet: R?
    )

    val entries = mutableStateListOf<Entry<R>>()
    val isNotEmpty: Boolean get() = entries.isNotEmpty()

    fun push(entry: Entry<R>) {
        entries.removeAll { it.summary.id == entry.summary.id }
        while (entries.size >= maxDepth) {
            entries.removeAt(0)
        }
        entries.add(entry)
    }

    fun pop(): Entry<R>? = if (entries.isEmpty()) null else entries.removeAt(entries.lastIndex)

    fun clear() {
        entries.clear()
    }

    fun removeTopic(topicId: Int) {
        entries.removeAll { it.summary.id == topicId }
    }

    fun topicIds(): Set<Int> = entries.mapTo(linkedSetOf()) { it.summary.id }
}

@Composable
internal fun OpenTopicBar(
    tabs: OpenTopicTabs,
    activeId: Int?,
    select: (TopicSummary) -> Unit,
    close: (Int) -> Unit,
    closeAll: (() -> Unit)? = null
) {
    if (tabs.topics.isEmpty()) return
    val palette = LocalPalette.current
    val listState = rememberLazyListState()
    val animations = LocalLinDoAnimations.current
    val index = tabs.topics.indexOfFirst { it.id == activeId }
    LaunchedEffect(activeId, index) {
        val layout = listState.layoutInfo
        if (index < 0 || layout.visibleItemsInfo.any {
            it.index == index && it.offset >= layout.viewportStartOffset && it.offset + it.size <= layout.viewportEndOffset
        }) return@LaunchedEffect
        if (animations) listState.animateScrollToItem(index) else listState.scrollToItem(index)
    }
    val shape = RoundedCornerShape(50)
    LazyRow(state = listState, horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
        items(tabs.topics, key = { it.id }) { topic ->
            val active = activeId == topic.id
            val highlight = if (active) palette.brandGold else palette.inkPrimary
            Row(Modifier.floatingGlass(palette, shape, elevation = 2.dp).clip(shape)
                .background(Brush.verticalGradient(listOf(highlight.copy(alpha = if (active) .13f else .06f), Color.Transparent)))
                .then(if (active) Modifier.border(1.dp, highlight.copy(alpha = .55f), shape) else Modifier),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.widthIn(max = 164.dp).heightIn(min = 48.dp).clickable(enabled = !active) { select(topic) }
                    .padding(start = 12.dp, end = 2.dp), contentAlignment = Alignment.CenterStart) {
                    Text(topic.title, color = if (active) palette.brandGold else palette.inkPrimary,
                        fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                IconButton(onClick = { close(topic.id) }, modifier = Modifier.size(48.dp)) {
                    Icon(LinDoIcons.Close, "关闭帖子：" + topic.title, Modifier.size(17.dp), tint = palette.inkSecondary)
                }
            }
        }
        if (closeAll != null && tabs.topics.size >= 2) {
            item(key = "__close_all_tabs__") {
                Box(
                    Modifier
                        .heightIn(min = 48.dp)
                        .testTag("open_topics_close_all_btn")
                        .floatingGlass(palette, shape, elevation = 2.dp)
                        .clip(shape)
                        .clickable(role = Role.Button, onClick = closeAll)
                        .padding(horizontal = 13.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = "关闭全部",
                        color = palette.inkSecondary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1
                    )
                }
            }
        }
    }
}
