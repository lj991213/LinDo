package do_.linux.lindo.ui

import do_.linux.lindo.core.links.NativeFeature
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import do_.linux.lindo.ui.components.LinDoIcons as I

// Exact homepages from Discover. No external icons, session URLs or background lookups.
internal val appServices = linkedMapOf(
    "https://hub.linux.do/" to ("LD Hub" to "AI 工具与服务"),
    "https://credit.linux.do/" to ("Credit 积分" to "积分余额与交易记录"),
    "https://cdk.linux.do/" to ("CDK 分发" to "发布与领取社区福利"),
    "https://lottery.linux.do/" to ("社区抽奖" to "发起或参与抽奖")
)
private val tabs = listOf("广场", "最近使用", "收藏")
private val appBase = CommunityPage.APPS.web + "/"
private val guides = wikiEntries.associate { (title, slug) -> CommunityPage.WIKI.web + slug to title }
private val SavedApp.mini get() = url.startsWith(appBase)
private fun parseMiniLink(text: String) = savedApp(text.trim())?.takeIf { it.mini }

@Composable
internal fun MiniAppsPanel(owner: String, back: () -> Unit, web: (String) -> Unit) {
    val palette = LocalPalette.current
    val focus = LocalFocusManager.current
    var entries by remember { mutableStateOf(AppLibrary.load(owner)) }
    var tab by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var adding by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<SavedApp?>(null) }
    var removing by remember { mutableStateOf<SavedApp?>(null) }
    val filter = query.trim()
    val pasted = parseMiniLink(filter)
    val index = remember(entries) { entries.associateBy { it.url } }
    val services = if (owner.isBlank()) emptyList() else appServices.keys.toList()
    val directory = (services + guides.keys).mapNotNull { url ->
        index[url] ?: savedApp(url)?.copy(opened = false)
    }
    val available = entries.filter { owner.isNotBlank() || it.url !in appServices }
    val candidates = when (tab) {
        1 -> available.filter { it.opened }
        2 -> available.filter { it.favorite }
        else -> (available.filter { it.mini } + directory)
    }
    val results = when {
        pasted != null -> listOf(index[pasted.url] ?: pasted.copy(opened = false))
        else -> candidates.filter { item ->
            listOf(item.title, item.url, appServices[item.url]?.second.orEmpty(), guides[item.url].orEmpty())
                .any { it.contains(filter, ignoreCase = true) }
        }
    }
    fun select(next: Int) {
        tab = next
        query = ""
        focus.clearFocus()
    }
    fun save(item: SavedApp, launch: Boolean = false) {
        entries = AppLibrary.update(owner, entries, item, launch)
    }
    fun open(item: SavedApp) {
        save(item.copy(opened = true), launch = true)
        focus.clearFocus()
        web(item.url)
    }
    fun favorite(item: SavedApp) {
        if (pasted != null && item.url !in index) {
            adding = true
        } else save(item.copy(favorite = !item.favorite))
    }
    val list = rememberLazyListState()
    LaunchedEffect(tab, filter) { list.scrollToItem(0) }
    LinDoFullScreenPage(onBack = back) {
        LinDoPageTopBar("应用广场", back) {
            CopyFeatureLink(NativeFeature.APPS)
            IconButton(onClick = { adding = true }) {
                Icon(I.Plus, "通过链接添加", Modifier.size(22.dp), palette.activeChipText)
            }
        }
        LinDoCompactField(query, { query = it }, "搜索本地或粘贴微应用链接", "app-search", "搜索微应用",
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp), search = true)
        Box(Modifier.padding(horizontal = 15.dp)) {
            LinDoSectionTabs(tabs, tab) { select(it) }
        }
        HorizontalDivider(thickness = .5.dp, color = palette.hairline)
        val visit = { focus.clearFocus(); web(CommunityPage.APPS.web) }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (results.isEmpty()) {
                val searching = filter.isNotBlank()
                val badLink = filter.contains("://")
                val action = when {
                    badLink -> "清空搜索词"
                    searching && tab != 0 -> "在广场搜索"
                    else -> "浏览全部微应用"
                }
                AppsEmpty(tab, searching, badLink, action) {
                    when {
                        badLink -> query = ""
                        searching && tab != 0 -> tab = 0
                        else -> visit()
                    }
                }
            } else {
                LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                    if (tab == 0 && filter.isEmpty()) item("catalog") { AppCatalogLink(visit) }
                    if (tab == 0 && filter.isEmpty()) {
                        val mine = results.filter { it.mini }.sortedByDescending { it.favorite }
                        if (mine.isNotEmpty()) {
                            item("mine") { AppHeading("我的微应用") }
                            items(mine, key = { it.url }) { item ->
                                AppEntry(item, ::open, ::favorite) { editing = item }
                            }
                        }
                        if (services.isNotEmpty()) item("services") { AppHeading("常用服务") }
                        items(directory.filter { it.url in appServices }, key = { it.url }) { item ->
                            AppEntry(item, ::open, ::favorite)
                        }
                        item("wiki") { AppHeading("社区指南") }
                        items(directory.filter { it.url in guides }, key = { it.url }) { item ->
                            AppEntry(item, ::open, ::favorite)
                        }
                    } else {
                        items(results, key = { it.url }) { item ->
                            AppEntry(item, ::open, ::favorite,
                                if (item.url in index) ({ editing = item }) else null)
                        }
                    }
                }
            }
        }
    }
    val selected = editing
    if (adding || selected != null) {
        AppEditor(selected, pasted, index, cancel = { adding = false; editing = null },
            remove = { removing = selected; editing = null },
            submit = { item ->
                save(item)
                if (adding) select(2)
                editing = null
                adding = false
            })
    }
    removing?.let { item ->
        LinDoConfirmDialog("移除「${item.title}」？", "移除", "同时移除此账号在本机的使用记录和收藏。",
            destructive = true, onDismiss = { removing = null }, onConfirm = {
                entries = AppLibrary.save(owner, entries.filterNot { it.url == item.url })
                removing = null
            })
    }
}

@Composable
internal fun LinDoCompactField(
    text: String, change: (String) -> Unit, hint: String, tag: String, label: String,
    modifier: Modifier = Modifier, search: Boolean = false
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(if (p.isLightweight) 4.dp else if (search) 22.dp else 11.dp)
    Row(modifier.fillMaxWidth().background(p.subtleSurface, shape).padding(start = 13.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (search) Icon(I.Search, null, Modifier.size(16.dp), p.inkTertiary)
        BasicTextField(text, change, singleLine = true, cursorBrush = SolidColor(p.accent),
            textStyle = TextStyle(fontSize = 14.sp, color = p.inkPrimary),
            modifier = Modifier.weight(1f).heightIn(min = 40.dp).padding(start = if (search) 9.dp else 0.dp)
                .testTag(tag).semantics { contentDescription = label },
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (text.isEmpty()) Text(hint, fontSize = 14.sp, color = p.inkTertiary,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    field()
                }
            })
        if (text.isNotEmpty()) IconButton(onClick = { change("") }, modifier = Modifier.size(40.dp)) {
            Icon(I.Close, if (search) "清空搜索" else "清空$label", Modifier.size(16.dp), p.inkSecondary)
        }
    }
}

@Composable
private fun AppCatalogLink(visit: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().pointerHoverIcon(PointerIcon.Hand).clickable(role = Role.Button, onClick = visit)
        .padding(horizontal = 16.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(46.dp).background(p.activeChipBg, RoundedCornerShape(if (p.isLightweight) 5.dp else 14.dp)),
            contentAlignment = Alignment.Center) {
            Icon(I.AppsGrid, null, Modifier.size(26.dp), p.activeChipText)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text("浏览全部微应用", color = p.inkPrimary, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            Text("LINUX DO 官方应用广场", color = p.inkSecondary, fontSize = 12.5.sp)
        }
        Icon(I.ExternalLink, null, Modifier.size(18.dp), p.inkSecondary)
    }
    HorizontalDivider(Modifier.padding(horizontal = 16.dp), thickness = .5.dp, color = p.hairline)
}

@Composable
private fun AppHeading(title: String) {
    Text(title, modifier = Modifier.padding(start = 16.dp, top = 17.dp, bottom = 5.dp),
        color = LocalPalette.current.inkSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun AppMark(item: SavedApp) {
    val p = LocalPalette.current
    val (symbol, tone) = when (item.url) {
        "https://hub.linux.do/" -> I.Sparkles to Color(0xff9067db)
        "https://credit.linux.do/" -> I.Coins to Color(0xffd38a16)
        "https://cdk.linux.do/" -> I.Gift to Color(0xffda5586)
        "https://lottery.linux.do/" -> I.Trophy to Color(0xffe67532)
        else -> if (item.mini) I.AppsGrid to p.activeChipText else when (guides[item.url]) {
            "社区守则" -> I.ShieldCheck
            "信任等级" -> I.AwardBadge
            "管理者组" -> I.Users
            "社区邮箱" -> I.AtSign
            "社区抽奖指南" -> I.Trophy
            "社区元宇宙" -> I.Globe
            "VPS" -> I.CloudServer
            else -> I.BookOpen
        } to Color(0xff348d81)
    }
    val tint = if (p.isLightweight) p.inkSecondary else tone
    Box(Modifier.size(if (item.url in guides) 34.dp else 38.dp).background(
        if (p.isLightweight) p.subtleSurface else tint.copy(alpha = if (p.isDark) .17f else .11f),
        RoundedCornerShape(if (p.isLightweight) 5.dp else 12.dp)), contentAlignment = Alignment.Center) {
        val initial = item.title.firstOrNull()?.takeIf { item.mini && it.isLetterOrDigit() }
        if (initial != null) Text(initial.uppercase(), color = tint, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        else Icon(symbol, null, Modifier.size(if (item.url in guides) 17.dp else 20.dp), tint)
    }
}

@Composable
private fun AppEntry(item: SavedApp, open: (SavedApp) -> Unit, favorite: (SavedApp) -> Unit, manage: (() -> Unit)? = null) {
    val p = LocalPalette.current
    val subtitle = appServices[item.url]?.second ?: if (item.mini) {
        val id = item.url.removePrefix(appBase)
        if (item.title == id || id.length > 24) "LINUX DO 微应用" else id
    } else null
    Row(Modifier.fillMaxWidth().padding(end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).pointerHoverIcon(PointerIcon.Hand).clickable(role = Role.Button) { open(item) }
            .padding(start = 16.dp, top = if (p.isLightweight) 9.dp else 11.dp, bottom = if (p.isLightweight) 9.dp else 11.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AppMark(item)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(item.title, fontSize = 15.sp, color = p.inkPrimary, fontWeight = FontWeight.Medium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (subtitle != null) Text(subtitle, color = p.inkSecondary, fontSize = 12.5.sp,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        IconButton(onClick = { favorite(item) }) {
            Icon(if (item.favorite) I.BookmarkFilled else I.Bookmark, (if (item.favorite) "取消收藏 " else "收藏 ") + item.title,
                Modifier.size(19.dp), if (item.favorite) p.activeChipText else p.inkTertiary)
        }
        if (manage != null) IconButton(onClick = manage) {
            Icon(I.MoreHoriz, "管理 ${item.title}", Modifier.size(20.dp), p.inkSecondary)
        }
    }
    HorizontalDivider(Modifier.padding(start = if (item.url in guides) 62.dp else 66.dp, end = 16.dp),
        thickness = .5.dp, color = p.hairline)
}

@Composable
private fun AppsEmpty(tab: Int, searching: Boolean, badLink: Boolean, action: String, click: () -> Unit) {
    val p = LocalPalette.current
    val (title, hint) = when {
        badLink -> "无法识别这个链接" to "请使用 https://linux.do/apps/ 开头的微应用链接"
        searching -> "没有匹配的应用" to if (tab == 0) "可在官方广场查找更多微应用" else "换个关键词，或在广场中查找"
        tab == 1 -> "还没有使用记录" to "从帖子或广场打开的应用会显示在这里"
        else -> "还没有收藏" to "点应用右侧的书签，或通过链接添加"
    }
    Box(Modifier.fillMaxSize().padding(horizontal = 24.dp), contentAlignment = Alignment.Center) {
        Column(Modifier.verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(if (searching) I.Search else if (tab == 1) I.HistoryClock else I.Bookmark,
                null, Modifier.size(35.dp), p.inkTertiary)
            Spacer(Modifier.height(14.dp))
            Text(title, color = p.inkPrimary, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(6.dp))
            Text(hint, color = p.inkSecondary, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            TextButton(onClick = click) { Text(action, color = p.activeChipText) }
        }
    }
}

@Composable
private fun AppEditor(
    current: SavedApp?, pasted: SavedApp?, index: Map<String, SavedApp>,
    cancel: () -> Unit, remove: () -> Unit, submit: (SavedApp) -> Unit
) {
    val p = LocalPalette.current
    var url by remember { mutableStateOf(current?.url ?: pasted?.url.orEmpty()) }
    val parsed = current ?: parseMiniLink(url)
    val found = parsed?.let { index[it.url] }
    var typedName by remember { mutableStateOf<String?>(null) }
    val name = typedName ?: found?.title.orEmpty()
    val valid = parsed != null && (current == null || name.isNotBlank())
    AlertDialog(onDismissRequest = cancel, containerColor = p.cardSurface,
        shape = RoundedCornerShape(if (p.isLightweight) 10.dp else 22.dp),
        title = { LinDoDialogTitle(if (current == null) "添加微应用" else "管理微应用") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (current == null) {
                    Text("微应用链接", color = p.inkSecondary, fontSize = 13.sp)
                    LinDoCompactField(url, { url = it }, "https://linux.do/apps/…", "app-url", "微应用链接")
                    if (url.isNotBlank() && parsed == null) Text("请填写有效的 LINUX DO 微应用链接",
                        color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                }
                Text("本地名称", color = p.inkSecondary, fontSize = 13.sp)
                LinDoCompactField(name, { typedName = it.take(64) }, "选填，默认使用应用 ID", "app-name", "应用名称")
                if (current != null) {
                    Text(current.url, color = p.inkTertiary, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    TextButton(onClick = remove) {
                        Icon(I.Trash, null, Modifier.size(16.dp), MaterialTheme.colorScheme.error)
                        Spacer(Modifier.width(5.dp))
                        Text("移除", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = valid, onClick = {
                val app = found ?: parsed?.copy(opened = false) ?: return@TextButton
                submit(app.copy(title = name.trim().ifEmpty { app.title }, favorite = current?.favorite ?: true))
            }) { Text(if (current == null) "添加到收藏" else "保存", color = if (valid) p.activeChipText else p.inkTertiary) }
        },
        dismissButton = { TextButton(onClick = cancel) { Text("取消", color = p.inkSecondary) } }
    )
}
