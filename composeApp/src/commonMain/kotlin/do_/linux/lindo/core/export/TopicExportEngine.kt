package do_.linux.lindo.core.export

import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.model.TopicDetailModel
import do_.linux.lindo.core.site.LinuxDoEmojiCatalog
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

enum class TopicExportScope(val label: String, val subtitle: String) {
    FIRST_POST_ONLY("仅主帖 (#1)", "仅导出 #1 楼主正文"),
    LOADED_OP_POSTS("当前已加载的楼主楼层", "导出已加载楼层中楼主的全部发言"),
    ALL_LOADED_POSTS("当前已加载的全部楼层", "导出当前内存中已加载的全部楼层（零后台抓取）")
}

enum class TopicExportFormat(val label: String, val ext: String) {
    MARKDOWN("Markdown (.md)", "md"),
    PDF("PDF / 系统打印 (.pdf)", "pdf")
}

/**
 * Platform bridge for exporting topic Markdown (SAF / FileDialog) and standalone printable PDF (`LD-025`).
 */
object PlatformTopicExporter {
    var saveMarkdown: ((fileName: String, markdown: String, onResult: (Boolean, String) -> Unit) -> Unit)? = null
    var exportPdfViaSystemPrint: ((jobTitle: String, printHtml: String, onResult: (Boolean, String) -> Unit) -> Unit)? = null
}

/**
 * Zero-429 Topic Export Engine (`LD-025`):
 * Converts already-loaded `PostItemModel.cookedHtml` into clean GFM Markdown or a self-contained
 * printable HTML document without crawling unloaded floors.
 */
object TopicExportEngine {
    const val DEFAULT_BASE_ORIGIN: String = "https://linux.do"

    private val unsafeFilenameChars = setOf('/', '\\', ':', '*', '?', '"', '<', '>', '|')
    private val langClassRegex = Regex("""(?:lang|language)-([a-zA-Z0-9_+#.-]+)""", RegexOption.IGNORE_CASE)
    private val lightboxMetaDimRegex = Regex("""\b\d+\s*[×xX]\s*\d+\b.*$""")

    fun selectPostsForExport(
        detail: TopicDetailModel,
        scope: TopicExportScope,
        fallbackFirstPost: PostItemModel? = null,
        opUsernameFallback: String? = null
    ): List<PostItemModel> {
        val sortedLoaded = detail.posts
            .filter { !it.isSmallAction && !isDeletedPostHtml(it.cookedHtml) }
            .sortedBy { it.postNumber }
        return when (scope) {
            TopicExportScope.FIRST_POST_ONLY -> {
                val first = sortedLoaded.firstOrNull { it.postNumber == 1 }
                    ?: fallbackFirstPost?.takeIf { !it.isSmallAction }
                listOfNotNull(first)
            }
            TopicExportScope.LOADED_OP_POSTS -> {
                val opName = detail.originalPosterUsername?.takeIf { it.isNotBlank() }
                    ?: sortedLoaded.firstOrNull { it.postNumber == 1 }?.username?.takeIf { it.isNotBlank() }
                    ?: opUsernameFallback.orEmpty()
                sortedLoaded.filter { post ->
                    post.isTopicOwner ||
                        post.postNumber == 1 ||
                        (opName.isNotBlank() && post.username.equals(opName, ignoreCase = true))
                }
            }
            TopicExportScope.ALL_LOADED_POSTS -> sortedLoaded
        }
    }

    fun buildExportRangeHeader(
        detail: TopicDetailModel,
        scope: TopicExportScope,
        posts: List<PostItemModel>
    ): String {
        val totalFloors = maxOf(
            1,
            detail.postsCount,
            detail.highestPostNumber ?: 0,
            detail.posts.maxOfOrNull { it.postNumber } ?: 0,
            posts.maxOfOrNull { it.postNumber } ?: 0
        )
        if (posts.isEmpty()) {
            return "导出范围：当前已加载 0 层（全帖共 $totalFloors 层） · ${scope.label}"
        }
        val minFloor = posts.minOf { it.postNumber }
        val maxFloor = posts.maxOf { it.postNumber }
        return "导出范围：当前已加载 ${posts.size} 层（#$minFloor–#$maxFloor / 全帖共 $totalFloors 层） · ${scope.label}"
    }

    fun buildSafeExportFilename(title: String, topicId: Int, ext: String): String {
        val cleanExt = ext.trim().trimStart('.').lowercase().ifEmpty { "md" }
        val sanitizedTitle = buildString(title.length) {
            for (ch in title.trim()) {
                when {
                    ch.code < 32 || ch.code == 127 || ch in unsafeFilenameChars -> append('-')
                    ch.isWhitespace() -> append(' ')
                    else -> append(ch)
                }
            }
        }
            .replace(Regex("""\s+"""), " ")
            .replace(Regex("""\s*-\s*"""), "-")
            .replace(Regex("""-{2,}"""), "-")
            .trim(' ', '-', '.')
            .take(72)
            .trim(' ', '-', '.')

        val base = if (sanitizedTitle.isEmpty()) {
            "lindo-topic-$topicId"
        } else {
            "$sanitizedTitle-$topicId"
        }
        return "$base.$cleanExt"
    }

    fun normalizeExportUrl(rawUrl: String?, baseOrigin: String = DEFAULT_BASE_ORIGIN): String {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        val cleanBase = baseOrigin.trimEnd('/')
        return when {
            trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true) ||
                trimmed.startsWith("mailto:", ignoreCase = true) ||
                trimmed.startsWith("#") ||
                trimmed.startsWith("data:", ignoreCase = true) -> trimmed
            trimmed.startsWith("//") -> "https:$trimmed"
            trimmed.startsWith("/") -> "$cleanBase$trimmed"
            else -> "$cleanBase/$trimmed"
        }
    }

    fun cookedHtmlToMarkdown(html: String, baseOrigin: String = DEFAULT_BASE_ORIGIN): String {
        if (html.isBlank()) return ""
        val doc = Jsoup.parseBodyFragment(html, baseOrigin)
        doc.outputSettings().prettyPrint(false)
        val out = StringBuilder()
        renderChildrenMarkdown(doc.body(), out, baseOrigin, listIndent = "")
        return out.toString()
            .replace("\r\n", "\n")
            .lines()
            .joinToString("\n") { it.trimEnd() }
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()
    }

    fun buildTopicMarkdown(
        detail: TopicDetailModel,
        scope: TopicExportScope,
        posts: List<PostItemModel>,
        baseOrigin: String = DEFAULT_BASE_ORIGIN
    ): String {
        val cleanBase = baseOrigin.trimEnd('/')
        val rangeHeader = buildExportRangeHeader(detail, scope, posts)
        return buildString {
            append("# ").append(detail.title.trim().ifEmpty { "话题 #${detail.id}" }).append("\n\n")
            append("- 原帖链接：").append("$cleanBase/t/topic/${detail.id}").append('\n')
            if (detail.categoryName.isNotBlank()) {
                append("- 所属版块：").append(detail.categoryName)
                if (detail.tags.isNotEmpty()) {
                    append(" · 标签：").append(detail.tags.joinToString(", ") { "#$it" })
                }
                append('\n')
            } else if (detail.tags.isNotEmpty()) {
                append("- 标签：").append(detail.tags.joinToString(", ") { "#$it" }).append('\n')
            }
            append("- ").append(rangeHeader).append("\n\n")
            append("---\n\n")

            posts.forEachIndexed { index, post ->
                if (index > 0) {
                    append("\n\n---\n\n")
                }
                val authorLabel = post.displayName?.takeIf { it.isNotBlank() && it != post.username }
                    ?.let { "$it (@${post.username})" }
                    ?: "@${post.username}"
                val timeSuffix = (post.createdAtIso?.takeIf { it.isNotBlank() } ?: post.createdAtText)
                    .takeIf { it.isNotBlank() }
                    ?.let { " · $it" }
                    .orEmpty()
                append("## #${post.postNumber} $authorLabel$timeSuffix\n\n")
                val bodyMd = cookedHtmlToMarkdown(post.cookedHtml, cleanBase)
                if (bodyMd.isNotBlank()) {
                    append(bodyMd)
                } else {
                    append("_(无正文内容)_")
                }
            }
            append('\n')
        }
    }

    fun buildStandalonePrintHtml(
        detail: TopicDetailModel,
        scope: TopicExportScope,
        posts: List<PostItemModel>,
        baseOrigin: String = DEFAULT_BASE_ORIGIN
    ): String {
        val cleanBase = baseOrigin.trimEnd('/')
        val rangeHeader = buildExportRangeHeader(detail, scope, posts)
        val safeTitle = escapeHtml(detail.title.trim().ifEmpty { "话题 #${detail.id}" })
        val topicUrl = "$cleanBase/t/topic/${detail.id}"

        return buildString {
            append("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">")
            append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">")
            append("<title>").append(safeTitle).append("</title>")
            append(
                """
                <style>
                @page { margin: 16mm 14mm; }
                * { box-sizing: border-box; }
                body {
                    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
                    color: #1f2328;
                    background: #ffffff;
                    line-height: 1.68;
                    font-size: 14.5px;
                    max-width: 820px;
                    margin: 0 auto;
                    padding: 20px 16px 40px;
                    word-wrap: break-word;
                }
                header.topic-header {
                    border-bottom: 1.5px solid #d8dee4;
                    padding-bottom: 14px;
                    margin-bottom: 20px;
                }
                header.topic-header h1 {
                    font-size: 22px;
                    line-height: 1.38;
                    margin: 0 0 10px 0;
                    color: #111827;
                }
                .topic-meta {
                    font-size: 12.5px;
                    color: #57606a;
                    line-height: 1.6;
                }
                .topic-range {
                    display: inline-block;
                    margin-top: 6px;
                    padding: 3px 9px;
                    border-radius: 6px;
                    background: #f3f4f6;
                    color: #374151;
                    font-size: 12px;
                }
                article.post-floor {
                    padding: 14px 0 18px;
                    border-bottom: 1px solid #e5e7eb;
                }
                .floor-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: baseline;
                    margin-bottom: 10px;
                    font-size: 13px;
                    color: #4b5563;
                    page-break-after: avoid;
                }
                .floor-author { font-weight: 600; color: #111827; }
                .floor-num { font-weight: 600; color: #6b7280; }
                .floor-body img { max-width: 100%; height: auto; border-radius: 6px; }
                .floor-body img.emoji { width: 1.2em; height: 1.2em; vertical-align: -0.2em; border-radius: 0; }
                .floor-body pre {
                    background: #f6f8fa;
                    border: 1px solid #d0d7de;
                    border-radius: 8px;
                    padding: 11px 13px;
                    overflow-x: auto;
                    white-space: pre-wrap;
                    word-break: break-word;
                    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                    font-size: 12.5px;
                    page-break-inside: avoid;
                }
                .floor-body code {
                    background: #f3f4f6;
                    padding: 1.5px 4.5px;
                    border-radius: 4px;
                    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                    font-size: 0.92em;
                }
                .floor-body pre code { background: transparent; padding: 0; }
                .floor-body blockquote, .floor-body aside.quote {
                    margin: 10px 0;
                    padding: 8px 13px;
                    border-left: 3.5px solid #d0d7de;
                    background: #f8fafc;
                    color: #475569;
                    border-radius: 0 6px 6px 0;
                    page-break-inside: avoid;
                }
                .floor-body aside.quote .title {
                    font-size: 12.5px;
                    font-weight: 600;
                    color: #334155;
                    margin-bottom: 4px;
                }
                .floor-body table {
                    width: 100%;
                    border-collapse: collapse;
                    margin: 12px 0;
                    font-size: 13px;
                    page-break-inside: avoid;
                }
                .floor-body th, .floor-body td {
                    border: 1px solid #d0d7de;
                    padding: 6px 10px;
                    text-align: left;
                }
                .floor-body th { background: #f6f8fa; font-weight: 600; }
                .floor-body a { color: #0969da; text-decoration: none; }
                </style>
                """.trimIndent()
            )
            append("</head><body>")
            append("<header class=\"topic-header\">")
            append("<h1>").append(safeTitle).append("</h1>")
            append("<div class=\"topic-meta\">")
            append("<div>原帖链接：<a href=\"").append(escapeHtml(topicUrl)).append("\">")
                .append(escapeHtml(topicUrl)).append("</a></div>")
            if (detail.categoryName.isNotBlank() || detail.tags.isNotEmpty()) {
                append("<div>")
                if (detail.categoryName.isNotBlank()) {
                    append("版块：").append(escapeHtml(detail.categoryName))
                }
                if (detail.tags.isNotEmpty()) {
                    if (detail.categoryName.isNotBlank()) append(" · ")
                    append("标签：").append(escapeHtml(detail.tags.joinToString(" ") { "#$it" }))
                }
                append("</div>")
            }
            append("<div class=\"topic-range\">").append(escapeHtml(rangeHeader)).append("</div>")
            append("</div></header>")

            posts.forEach { post ->
                val authorLabel = post.displayName?.takeIf { it.isNotBlank() && it != post.username }
                    ?.let { "$it (@${post.username})" }
                    ?: "@${post.username}"
                val timeText = (post.createdAtIso?.takeIf { it.isNotBlank() } ?: post.createdAtText)
                append("<article class=\"post-floor\">")
                append("<div class=\"floor-header\">")
                append("<span class=\"floor-author\">").append(escapeHtml(authorLabel)).append("</span>")
                append("<span class=\"floor-num\">#").append(post.postNumber)
                if (timeText.isNotBlank()) {
                    append(" · ").append(escapeHtml(timeText))
                }
                append("</span></div>")
                append("<div class=\"floor-body\">")
                append(sanitizeCookedHtmlForPrint(post.cookedHtml, cleanBase))
                append("</div></article>")
            }
            append("</body></html>")
        }
    }

    private fun sanitizeCookedHtmlForPrint(html: String, baseOrigin: String): String {
        if (html.isBlank()) return ""
        val doc = Jsoup.parseBodyFragment(html, baseOrigin)
        doc.outputSettings().prettyPrint(false)
        doc.select("script, iframe, object, embed, form, input, button, textarea, style, link, meta, base").remove()
        doc.select(".lightbox-wrapper .meta").remove()
        doc.select("details").attr("open", "open")
        doc.body().allElements.forEach { el ->
            val attrsToRemove = el.attributes().mapNotNull { attr ->
                val key = attr.key.lowercase()
                when {
                    key.startsWith("on") -> attr.key
                    (key == "href" || key == "src" || key == "xlink:href") &&
                        attr.value.trim().startsWith("javascript:", ignoreCase = true) -> attr.key
                    else -> null
                }
            }
            attrsToRemove.forEach(el::removeAttr)
            if (el.hasAttr("src")) {
                el.attr("src", normalizeExportUrl(el.attr("src"), baseOrigin))
            }
            if (el.hasAttr("href")) {
                el.attr("href", normalizeExportUrl(el.attr("href"), baseOrigin))
            }
            el.removeAttr("srcset")
            el.removeAttr("sizes")
            el.removeAttr("data-srcset")
        }
        doc.select("picture source, source[srcset], source[data-srcset]").remove()
        return doc.body().html()
    }

    private fun renderChildrenMarkdown(
        parent: Element,
        out: StringBuilder,
        baseOrigin: String,
        listIndent: String
    ) {
        for (child in parent.childNodes()) {
            renderNodeMarkdown(child, out, baseOrigin, listIndent)
        }
    }

    private fun renderNodeMarkdown(
        node: Node,
        out: StringBuilder,
        baseOrigin: String,
        listIndent: String
    ) {
        when (node) {
            is TextNode -> {
                val raw = node.wholeText
                if (raw.isNotEmpty()) {
                    val normalized = raw.replace(Regex("[ \\t\\r\\n]+"), " ")
                    if (normalized == " " && (out.isEmpty() || out.last() == '\n' || out.last() == ' ')) {
                        return
                    }
                    out.append(normalized)
                }
            }
            is Element -> renderElementMarkdown(node, out, baseOrigin, listIndent)
        }
    }

    private fun renderElementMarkdown(
        el: Element,
        out: StringBuilder,
        baseOrigin: String,
        listIndent: String
    ) {
        val tag = el.tagName().lowercase()
        if (tag in setOf("script", "style", "svg") && !el.hasClass("fa")) {
            if (tag != "svg") return
        }
        if (el.hasClass("meta") && el.parent()?.hasClass("lightbox") == true) {
            return
        }

        // Discourse Math / KaTeX raw LaTeX blocks & inline spans
        if (el.hasClass("math")) {
            val tex = extractMathTex(el)
            if (tex.isNotBlank()) {
                if (tag == "div" || el.hasClass("math-container") || '\n' in tex) {
                    ensureBlankLine(out)
                    out.append("$$\n").append(tex.trim()).append("\n$$\n\n")
                } else {
                    out.append('$').append(tex.trim()).append('$')
                }
                return
            }
        }

        // Discourse Lightbox wrapper (`<div class="lightbox-wrapper"><a class="lightbox" href="...">`)
        if (el.hasClass("lightbox-wrapper")) {
            val anchor = el.selectFirst("a.lightbox")
            if (anchor != null) {
                renderLightboxAnchor(anchor, out, baseOrigin)
                return
            }
        }
        if (tag == "a" && el.hasClass("lightbox")) {
            renderLightboxAnchor(el, out, baseOrigin)
            return
        }

        // Discourse Quote (`<aside class="quote" data-username="..." data-post="...">`)
        if (tag == "aside" && el.hasClass("quote")) {
            ensureBlankLine(out)
            val qUser = el.attr("data-username").trim()
            val qPost = el.attr("data-post").trim()
            val bodyEl = el.selectFirst("blockquote") ?: el
            val bodyMd = buildInlineBlockMarkdown(bodyEl, baseOrigin)
            val lines = mutableListOf<String>()
            if (qUser.isNotEmpty()) {
                val floorPart = if (qPost.isNotEmpty()) " (#$qPost)" else ""
                lines.add("**@$qUser$floorPart:**")
            }
            if (bodyMd.isNotBlank()) {
                lines.addAll(bodyMd.lines())
            }
            lines.forEach { line ->
                if (line.isBlank()) out.append(">\n") else out.append("> ").append(line).append('\n')
            }
            out.append('\n')
            return
        }

        when (tag) {
            "h1", "h2", "h3", "h4", "h5", "h6" -> {
                val level = tag.drop(1).toIntOrNull()?.coerceIn(1, 6) ?: 2
                val headingText = collectInlineMarkdown(el, baseOrigin).replace("\n", " ").trim()
                if (headingText.isNotEmpty()) {
                    ensureBlankLine(out)
                    out.append("#".repeat(level)).append(' ').append(headingText).append("\n\n")
                }
            }
            "p" -> {
                val content = collectInlineMarkdown(el, baseOrigin).trim()
                if (content.isNotEmpty()) {
                    ensureBlankLine(out)
                    out.append(content).append("\n\n")
                }
            }
            "br" -> out.append('\n')
            "hr" -> {
                ensureBlankLine(out)
                out.append("---\n\n")
            }
            "strong", "b" -> {
                val inner = collectInlineMarkdown(el, baseOrigin).trim()
                if (inner.isNotEmpty()) out.append("**").append(inner).append("**")
            }
            "em", "i" -> {
                val inner = collectInlineMarkdown(el, baseOrigin).trim()
                if (inner.isNotEmpty()) out.append('*').append(inner).append('*')
            }
            "del", "s", "strike" -> {
                val inner = collectInlineMarkdown(el, baseOrigin).trim()
                if (inner.isNotEmpty()) out.append("~~").append(inner).append("~~")
            }
            "code" -> {
                val codeText = el.wholeText()
                out.append(wrapInlineCode(codeText))
            }
            "pre" -> {
                ensureBlankLine(out)
                val codeEl = el.selectFirst("code")
                val lang = extractCodeLanguage(codeEl ?: el)
                val rawCode = (codeEl ?: el).wholeText().trimEnd('\r', '\n')
                val fence = chooseCodeFence(rawCode)
                out.append(fence).append(lang).append('\n')
                out.append(rawCode).append('\n')
                out.append(fence).append("\n\n")
            }
            "blockquote" -> {
                val inner = buildInlineBlockMarkdown(el, baseOrigin)
                if (inner.isNotBlank()) {
                    ensureBlankLine(out)
                    inner.lines().forEach { line ->
                        if (line.isBlank()) out.append(">\n") else out.append("> ").append(line).append('\n')
                    }
                    out.append('\n')
                }
            }
            "ul", "ol" -> {
                if (listIndent.isEmpty()) ensureBlankLine(out) else ensureNewLine(out)
                val ordered = tag == "ol"
                val startNum = el.attr("start").toIntOrNull() ?: 1
                var index = 0
                for (li in el.children()) {
                    if (!li.tagName().equals("li", ignoreCase = true)) continue
                    val prefix = if (ordered) "${startNum + index}. " else "- "
                    index++
                    renderListItemMarkdown(li, out, baseOrigin, listIndent, prefix)
                }
                if (listIndent.isEmpty()) out.append('\n')
            }
            "table" -> {
                val tableMd = renderGfmTable(el, baseOrigin)
                if (tableMd.isNotBlank()) {
                    ensureBlankLine(out)
                    out.append(tableMd).append("\n\n")
                }
            }
            "details" -> {
                ensureBlankLine(out)
                val summaryEl = el.children().firstOrNull { it.tagName().equals("summary", ignoreCase = true) }
                val summaryText = summaryEl?.let { collectInlineMarkdown(it, baseOrigin).trim() }
                    .orEmpty()
                    .ifEmpty { "详情" }
                val clone = el.clone()
                clone.children().firstOrNull { it.tagName().equals("summary", ignoreCase = true) }?.remove()
                val bodyMd = buildInlineBlockMarkdown(clone, baseOrigin)
                out.append("<details>\n<summary>").append(summaryText).append("</summary>\n\n")
                if (bodyMd.isNotBlank()) {
                    out.append(bodyMd).append("\n\n")
                }
                out.append("</details>\n\n")
            }
            "img" -> renderImageMarkdown(el, out, baseOrigin)
            "a" -> {
                val href = normalizeExportUrl(el.attr("href"), baseOrigin)
                val label = collectInlineMarkdown(el, baseOrigin).trim().ifEmpty { href }
                if (href.isEmpty()) {
                    out.append(label)
                } else {
                    out.append('[').append(label).append("](").append(href).append(')')
                }
            }
            "div", "section", "article", "header", "footer" -> {
                val beforeLen = out.length
                renderChildrenMarkdown(el, out, baseOrigin, listIndent)
                if (out.length > beforeLen && !out.endsWith("\n")) {
                    out.append("\n")
                }
            }
            else -> renderChildrenMarkdown(el, out, baseOrigin, listIndent)
        }
    }

    private fun renderListItemMarkdown(
        li: Element,
        out: StringBuilder,
        baseOrigin: String,
        listIndent: String,
        prefix: String
    ) {
        val clone = li.clone()
        val checkbox = clone.selectFirst("input[type=checkbox]")
        val taskMarker = if (checkbox != null) {
            val checked = checkbox.hasAttr("checked") ||
                checkbox.attr("checked").equals("true", ignoreCase = true)
            checkbox.remove()
            if (checked) "[x] " else "[ ] "
        } else if (li.hasClass("task-list-item")) {
            ""
        } else {
            ""
        }
        val nestedLists = clone.children().filter {
            val t = it.tagName().lowercase()
            t == "ul" || t == "ol"
        }
        nestedLists.forEach { it.remove() }
        val itemText = buildInlineBlockMarkdown(clone, baseOrigin)
            .lines()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .joinToString("\n$listIndent  ")
        out.append(listIndent).append(prefix).append(taskMarker).append(itemText).append('\n')
        for (nested in nestedLists) {
            renderElementMarkdown(nested, out, baseOrigin, "$listIndent  ")
        }
    }

    private fun renderGfmTable(table: Element, baseOrigin: String): String {
        val rows = table.select("tr").mapNotNull { tr ->
            val cells = tr.children().filter {
                val t = it.tagName().lowercase()
                t == "th" || t == "td"
            }
            if (cells.isEmpty()) null else cells.map { cell ->
                collectInlineMarkdown(cell, baseOrigin)
                    .replace("\r\n", "\n")
                    .lines()
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .joinToString("<br>")
                    .replace("|", "\\|")
            }
        }
        if (rows.isEmpty()) return ""
        val colCount = rows.maxOf { it.size }.coerceAtLeast(1)
        fun formatRow(cells: List<String>): String {
            val padded = (0 until colCount).map { idx -> cells.getOrNull(idx).orEmpty() }
            return "| " + padded.joinToString(" | ") + " |"
        }
        return buildString {
            append(formatRow(rows.first())).append('\n')
            append("| ").append((0 until colCount).joinToString(" | ") { "---" }).append(" |")
            for (row in rows.drop(1)) {
                append('\n').append(formatRow(row))
            }
        }
    }

    private fun renderLightboxAnchor(anchor: Element, out: StringBuilder, baseOrigin: String) {
        val img = anchor.selectFirst("img")
        val rawUrl = anchor.attr("href").trim().ifEmpty { img?.attr("src").orEmpty() }
        val resolvedUrl = normalizeExportUrl(rawUrl, baseOrigin)
        if (resolvedUrl.isEmpty()) return
        val rawAlt = img?.attr("alt")?.trim()?.takeIf { it.isNotEmpty() }
            ?: anchor.attr("title").trim().takeIf { it.isNotEmpty() }
            ?: anchor.selectFirst(".meta .filename")?.text()?.trim().orEmpty()
        val cleanAlt = rawAlt.replace(lightboxMetaDimRegex, "").trim().replace("]", "\\]")
        out.append("![").append(cleanAlt).append("](").append(resolvedUrl).append(')')
    }

    private fun renderImageMarkdown(img: Element, out: StringBuilder, baseOrigin: String) {
        val alt = img.attr("alt").trim().ifEmpty { img.attr("title").trim() }
        val isEmoji = img.hasClass("emoji") || (alt.startsWith(":") && alt.endsWith(":") && alt.length <= 40)
        if (isEmoji && alt.isNotEmpty()) {
            val resolvedEmoji = if (alt.startsWith(":") && alt.endsWith(":")) {
                LinuxDoEmojiCatalog.shortcodeToUnicode(alt) ?: alt
            } else {
                alt
            }
            out.append(resolvedEmoji)
            return
        }
        val src = normalizeExportUrl(
            img.attr("data-orig-src").trim().ifEmpty { img.attr("src") },
            baseOrigin
        )
        if (src.isEmpty()) return
        val cleanAlt = alt.replace(lightboxMetaDimRegex, "").trim().replace("]", "\\]")
        out.append("![").append(cleanAlt).append("](").append(src).append(')')
    }

    private fun extractMathTex(el: Element): String {
        val dataTex = el.attr("data-math").trim().ifEmpty { el.attr("data-tex").trim() }
        if (dataTex.isNotEmpty()) return dataTex
        val annotation = el.selectFirst("annotation[encoding*=tex]")
        if (annotation != null && annotation.wholeText().isNotBlank()) {
            return annotation.wholeText().trim()
        }
        return el.wholeText().trim()
    }

    private fun extractCodeLanguage(el: Element): String {
        val dataLang = el.attr("data-code-wrap").trim()
        if (dataLang.isNotEmpty()) return dataLang
        val match = langClassRegex.find(el.className()) ?: return ""
        val lang = match.groupValues[1].lowercase()
        return if (lang == "auto" || lang == "plaintext" || lang == "text") "" else lang
    }

    private fun wrapInlineCode(text: String): String {
        if (text.isEmpty()) return "``"
        var maxTicks = 0
        var cur = 0
        for (c in text) {
            if (c == '`') {
                cur++
                if (cur > maxTicks) maxTicks = cur
            } else {
                cur = 0
            }
        }
        val fence = "`".repeat(maxTicks + 1)
        val pad = if (text.startsWith('`') || text.endsWith('`')) " " else ""
        return "$fence$pad$text$pad$fence"
    }

    private fun chooseCodeFence(code: String): String {
        var maxTicks = 2
        var cur = 0
        for (c in code) {
            if (c == '`') {
                cur++
                if (cur > maxTicks) maxTicks = cur
            } else {
                cur = 0
            }
        }
        return "`".repeat((maxTicks + 1).coerceAtLeast(3))
    }

    private fun collectInlineMarkdown(el: Element, baseOrigin: String): String {
        val sb = StringBuilder()
        renderChildrenMarkdown(el, sb, baseOrigin, listIndent = "")
        return sb.toString()
    }

    private fun buildInlineBlockMarkdown(el: Element, baseOrigin: String): String {
        val sb = StringBuilder()
        renderChildrenMarkdown(el, sb, baseOrigin, listIndent = "")
        return sb.toString()
            .replace("\r\n", "\n")
            .lines()
            .joinToString("\n") { it.trimEnd() }
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()
    }

    private fun ensureNewLine(out: StringBuilder) {
        if (out.isNotEmpty() && out.last() != '\n') {
            out.append('\n')
        }
    }

    private fun ensureBlankLine(out: StringBuilder) {
        while (out.endsWith(" ") || out.endsWith("\t")) {
            out.setLength(out.length - 1)
        }
        when {
            out.isEmpty() -> Unit
            out.endsWith("\n\n") -> Unit
            out.endsWith("\n") -> out.append('\n')
            else -> out.append("\n\n")
        }
    }

    private fun isDeletedPostHtml(html: String): Boolean =
        html.contains("帖子已被作者删除") || html.contains("(post deleted by author)", ignoreCase = true)

    private fun escapeHtml(raw: String): String = buildString(raw.length + 12) {
        for (ch in raw) {
            when (ch) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                '\'' -> append("&#39;")
                else -> append(ch)
            }
        }
    }
}
