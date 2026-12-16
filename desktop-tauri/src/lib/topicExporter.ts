import { fetchPostByNumber, printMainWebviewInRust, saveBinaryFileInRust } from "./api";
import {
  getCachedForumMediaBlobUrl,
  getCachedUploadShortUrl,
  needsSameOriginMediaBridge,
} from "./forumMedia";
import type { PostItemModel, TopicDetailModel, TopicSummary } from "./types";

export type TopicExportScope = "first" | "op_loaded" | "all_loaded";

const DEFAULT_BASE_ORIGIN = "https://linux.do";

export function normalizeExportUrl(rawUrl: string, baseOrigin = DEFAULT_BASE_ORIGIN): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  if (/^(https?:|mailto:|tel:|data:|blob:)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  const origin = baseOrigin.replace(/\/+$/, "");
  if (trimmed.startsWith("#")) return trimmed;
  if (trimmed.startsWith("/")) return `${origin}${trimmed}`;
  return `${origin}/${trimmed}`;
}

export function buildExportFilename(
  title: string,
  topicId: number,
  ext: "md" | "pdf" | "html" = "md"
): string {
  const sanitizedTitle = (title || "")
    .replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    .trim()
    .slice(0, 80)
    .replace(/[\s.-]+$/g, "");
  const safeBase = sanitizedTitle || `话题-${topicId}`;
  const cleanExt = ext.replace(/^\./, "");
  return `${safeBase}-${topicId}.${cleanExt}`;
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function selectLoadedPostsForScope(
  posts: readonly PostItemModel[],
  opUsername: string,
  scope: TopicExportScope
): PostItemModel[] {
  const valid = posts
    .filter((p) => !p.isDeletedTombstone && !p.isSmallAction)
    .slice()
    .sort((a, b) => a.postNumber - b.postNumber);
  if (scope === "first") {
    const first = valid.find((p) => p.postNumber === 1);
    return first ? [first] : [];
  }
  if (scope === "op_loaded") {
    const normalizedOp = (opUsername || "").trim().toLowerCase();
    if (!normalizedOp) {
      const first = valid.find((p) => p.postNumber === 1);
      return first ? [first] : valid.slice(0, 1);
    }
    return valid.filter((p) => p.username.trim().toLowerCase() === normalizedOp);
  }
  return valid;
}

export function formatExportFloorRangeSummary(
  exportedPosts: readonly Pick<PostItemModel, "postNumber">[],
  loadedPostsCount: number,
  totalPostsCount: number
): string {
  const safeLoaded = Math.max(exportedPosts.length, loadedPostsCount);
  const safeTotal = Math.max(safeLoaded, totalPostsCount, 1);
  if (exportedPosts.length === 0) {
    return `已导出楼层：无（当前已加载 ${safeLoaded} 层 / 全帖共 ${safeTotal} 层）`;
  }
  const floors = exportedPosts.map((p) => p.postNumber).sort((a, b) => a - b);
  const minFloor = floors[0];
  const maxFloor = floors[floors.length - 1];
  const rangeLabel = minFloor === maxFloor ? `#${minFloor}` : `#${minFloor}–#${maxFloor}`;
  return `已导出楼层：${rangeLabel}（当前已加载 ${safeLoaded} 层 / 全帖共 ${safeTotal} 层）`;
}

/**
 * Resolves posts for export WITHOUT crawling unloaded floors in background (0-429 guarantee).
 * Only fetches `#1` once via `fetchPostByNumber` (`Discourse-Background: true`) if scope is `"first"`
 * and `#1` is not currently in memory because the user jumped deep into `#500`.
 */
export async function resolvePostsForTopicExport(params: {
  topicId: number;
  detail: TopicDetailModel | null;
  opUsername: string;
  scope: TopicExportScope;
}): Promise<PostItemModel[]> {
  const loadedPosts = params.detail?.posts ?? [];
  const selected = selectLoadedPostsForScope(loadedPosts, params.opUsername, params.scope);
  if (params.scope === "first" && selected.length === 0 && params.topicId > 0) {
    const fetchedFirst = await fetchPostByNumber(params.topicId, 1);
    if (fetchedFirst) return [fetchedFirst];
  }
  return selected;
}

interface WalkContext {
  baseOrigin: string;
  listIndent: string;
  inTable: boolean;
}

function wrapInlineMarker(content: string, marker: string): string {
  if (!content) return "";
  const leading = content.match(/^\s+/)?.[0] ?? "";
  const trailing = content.match(/\s+$/)?.[0] ?? "";
  const inner = content.trim();
  if (!inner) return content;
  return `${leading}${marker}${inner}${marker}${trailing}`;
}

function formatInlineCode(raw: string): string {
  const clean = raw.replace(/\r?\n/g, " ");
  if (!clean) return "";
  const backtickRuns = clean.match(/`+/g) ?? [];
  const maxRun = backtickRuns.reduce((m, s) => Math.max(m, s.length), 0);
  const fence = "`".repeat(maxRun + 1);
  const pad = clean.startsWith("`") || clean.endsWith("`") ? " " : "";
  return `${fence}${pad}${clean}${pad}${fence}`;
}

function extractCodeLanguage(codeEl: Element | null, preEl: Element): string {
  const wrapAttr = preEl.getAttribute("data-code-wrap")?.trim();
  if (wrapAttr && wrapAttr.toLowerCase() !== "auto") return wrapAttr;
  const cls = `${codeEl?.getAttribute("class") || ""} ${preEl.getAttribute("class") || ""}`;
  for (const token of cls.split(/\s+/)) {
    const m = token.match(/^(?:lang|language)-([a-zA-Z0-9_+#.-]+)$/);
    if (m && m[1].toLowerCase() !== "auto") {
      return m[1];
    }
  }
  return "";
}

function extractMathTex(el: Element): string {
  const attrTex = el.getAttribute("data-math") || el.getAttribute("data-tex");
  if (attrTex && attrTex.trim()) return attrTex.trim();
  const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
  if (annotation?.textContent?.trim()) return annotation.textContent.trim();
  const raw = (el.textContent || "").trim();
  if (raw.startsWith("$$") && raw.endsWith("$$") && raw.length > 4) {
    return raw.slice(2, -2).trim();
  }
  if (raw.startsWith("$") && raw.endsWith("$") && raw.length > 2) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

function prefixBlockquoteLines(body: string): string {
  const trimmed = body.replace(/^\n+|\n+$/g, "");
  if (!trimmed) return "";
  return trimmed
    .split("\n")
    .map((line) => (line.trim().length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

function convertTableToGfm(tableEl: HTMLTableElement, ctx: WalkContext): string {
  const rows = Array.from(tableEl.querySelectorAll("tr")).filter(
    (tr) => tr.closest("table") === tableEl
  );
  if (rows.length === 0) return "";

  const cellCtx: WalkContext = { ...ctx, inTable: true };
  const serializeCell = (cell: Element): string => {
    const raw = serializeChildren(cell, cellCtx)
      .replace(/\r?\n+/g, "<br>")
      .replace(/\s+/g, " ")
      .trim();
    return raw.replace(/\|/g, "\\|");
  };

  const detectAlign = (cell: Element): string => {
    const alignAttr = (cell.getAttribute("align") || "").toLowerCase();
    const styleAttr = (cell.getAttribute("style") || "").toLowerCase();
    const align =
      alignAttr ||
      (styleAttr.includes("text-align")
        ? (styleAttr.match(/text-align\s*:\s*(left|center|right)/)?.[1] ?? "")
        : "");
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    if (align === "left") return ":---";
    return "---";
  };

  const matrix = rows.map((tr) =>
    Array.from(tr.children).filter(
      (c) => c.tagName === "TH" || c.tagName === "TD"
    )
  );
  const colCount = matrix.reduce((m, r) => Math.max(m, r.length), 0);
  if (colCount === 0) return "";

  const headerCells = matrix[0];
  const headerTexts = Array.from({ length: colCount }, (_, idx) =>
    headerCells[idx] ? serializeCell(headerCells[idx]) : ""
  );
  const alignRow = Array.from({ length: colCount }, (_, idx) =>
    headerCells[idx] ? detectAlign(headerCells[idx]) : "---"
  );

  const lines: string[] = [
    `| ${headerTexts.join(" | ")} |`,
    `| ${alignRow.join(" | ")} |`,
  ];

  for (let r = 1; r < matrix.length; r++) {
    const rowCells = matrix[r];
    const values = Array.from({ length: colCount }, (_, idx) =>
      rowCells[idx] ? serializeCell(rowCells[idx]) : ""
    );
    lines.push(`| ${values.join(" | ")} |`);
  }

  return `\n\n${lines.join("\n")}\n\n`;
}

function detectTaskListPrefix(li: Element): { prefix: string; consumedNode: Element | null } | null {
  for (const child of Array.from(li.querySelectorAll("input, span"))) {
    if (child.closest("li") !== li) continue;
    if (
      child.tagName === "INPUT" &&
      (child.getAttribute("type") || "").toLowerCase() === "checkbox"
    ) {
      const checked =
        child.hasAttribute("checked") || (child as HTMLInputElement).checked;
      return { prefix: checked ? "[x] " : "[ ] ", consumedNode: child };
    }
    if (child.classList.contains("chcklst-box")) {
      const cls = child.className.toLowerCase();
      const checked =
        cls.includes("checked") ||
        cls.includes("fa-check") ||
        Boolean(child.querySelector(".fa-check, .d-icon-check-square, .d-icon-square-check"));
      return { prefix: checked ? "[x] " : "[ ] ", consumedNode: child };
    }
    break;
  }
  return null;
}

function serializeList(listEl: Element, ordered: boolean, ctx: WalkContext): string {
  const startAttr = ordered ? Number(listEl.getAttribute("start") || 1) : 1;
  const baseNum = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
  const items = Array.from(listEl.children).filter((c) => c.tagName === "LI");
  if (items.length === 0) return "";

  const lines: string[] = [];
  items.forEach((li, idx) => {
    const marker = ordered ? `${baseNum + idx}. ` : "- ";
    const task = detectTaskListPrefix(li);
    const childIndent = `${ctx.listIndent}${ordered ? "   " : "  "}`;
    const itemParts: string[] = [];

    for (const node of Array.from(li.childNodes)) {
      if (task?.consumedNode && node === task.consumedNode) continue;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (task?.consumedNode && el.contains(task.consumedNode) && el.tagName === "P") {
          const clone = el.cloneNode(true) as Element;
          clone
            .querySelectorAll('input[type="checkbox"], span.chcklst-box')
            .forEach((n) => n.remove());
          itemParts.push(serializeChildren(clone, { ...ctx, listIndent: childIndent }).trim());
          continue;
        }
        if (el.tagName === "UL" || el.tagName === "OL") {
          const nested = serializeList(el, el.tagName === "OL", {
            ...ctx,
            listIndent: childIndent,
          }).replace(/^\n+|\n+$/g, "");
          if (nested) {
            itemParts.push(`\n${nested}`);
          }
          continue;
        }
      }
      itemParts.push(serializeNode(node, { ...ctx, listIndent: childIndent }));
    }

    const joined = itemParts
      .join("")
      .replace(/^\s+/, "")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd();
    const formattedLines = joined.split("\n");
    const firstLine = `${ctx.listIndent}${marker}${task ? task.prefix : ""}${formattedLines[0] || ""}`;
    const restLines = formattedLines.slice(1).map((line) => {
      if (!line.trim()) return "";
      if (line.startsWith(childIndent)) return line;
      return `${childIndent}${line}`;
    });
    lines.push([firstLine, ...restLines].join("\n"));
  });

  return ctx.listIndent ? `\n${lines.join("\n")}\n` : `\n\n${lines.join("\n")}\n\n`;
}

function serializeLightboxAnchor(anchor: Element, ctx: WalkContext): string {
  const img = anchor.querySelector("img");
  const rawHref =
    anchor.getAttribute("href") ||
    img?.getAttribute("data-full-src") ||
    img?.getAttribute("data-canonical-src") ||
    img?.getAttribute("src") ||
    "";
  const fullUrl = normalizeExportUrl(rawHref, ctx.baseOrigin);
  if (!fullUrl) return "";
  const rawAlt = (
    img?.getAttribute("alt") ||
    anchor.getAttribute("title") ||
    "image"
  )
    .replace(/\r?\n+/g, " ")
    .trim();
  const safeAlt = (rawAlt || "image").replace(/[\[\]]/g, "");
  return `![${safeAlt}](${fullUrl})`;
}

function serializeChildren(parent: Node, ctx: WalkContext): string {
  let out = "";
  for (const child of Array.from(parent.childNodes)) {
    out += serializeNode(child, ctx);
  }
  return out;
}

function serializeNode(node: Node, ctx: WalkContext): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const val = node.nodeValue ?? "";
    return ctx.inTable ? val.replace(/\s+/g, " ") : val.replace(/[ \t\r\n]+/g, " ");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return "";
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toUpperCase();

  if (
    tag === "SCRIPT" ||
    tag === "STYLE" ||
    tag === "NOSCRIPT" ||
    el.hasAttribute("data-copy-code") ||
    el.classList.contains("cooked-selection-barrier")
  ) {
    return "";
  }

  // Math / KaTeX blocks & inline spans
  if (el.classList.contains("math") || el.hasAttribute("data-math")) {
    const tex = extractMathTex(el);
    if (!tex) return "";
    if (tag === "DIV" || el.classList.contains("math-container") || el.classList.contains("block-math")) {
      return `\n\n$$\n${tex}\n$$\n\n`;
    }
    return `$${tex}$`;
  }
  if (el.classList.contains("katex-display")) {
    const tex = extractMathTex(el);
    return tex ? `\n\n$$\n${tex}\n$$\n\n` : "";
  }
  if (el.classList.contains("katex")) {
    const tex = extractMathTex(el);
    return tex ? `$${tex}$` : "";
  }

  // Discourse Lightbox wrapper
  if (el.classList.contains("lightbox-wrapper")) {
    const lbAnchor = el.querySelector("a.lightbox") || el.querySelector("a[href]");
    if (lbAnchor) {
      const md = serializeLightboxAnchor(lbAnchor, ctx);
      return ctx.inTable ? md : `\n\n${md}\n\n`;
    }
  }
  if (el.classList.contains("meta") && el.closest(".lightbox-wrapper, a.lightbox")) {
    return "";
  }

  // Headings h1-h6
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    const text = serializeChildren(el, ctx).replace(/\s+/g, " ").trim();
    if (!text) return "";
    return `\n\n${"#".repeat(level)} ${text}\n\n`;
  }

  if (tag === "P") {
    const text = serializeChildren(el, ctx).trim();
    if (!text) return "";
    return ctx.inTable ? text : `\n\n${text}\n\n`;
  }

  if (tag === "BR") {
    return ctx.inTable ? "<br>" : "  \n";
  }

  if (tag === "HR") {
    return "\n\n---\n\n";
  }

  if (tag === "STRONG" || tag === "B") {
    return wrapInlineMarker(serializeChildren(el, ctx), "**");
  }

  if (tag === "EM" || tag === "I") {
    return wrapInlineMarker(serializeChildren(el, ctx), "*");
  }

  if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
    return wrapInlineMarker(serializeChildren(el, ctx), "~~");
  }

  if (tag === "CODE" && el.parentElement?.tagName.toUpperCase() !== "PRE") {
    return formatInlineCode(el.textContent ?? "");
  }

  if (tag === "PRE") {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("button, [data-copy-code]").forEach((b) => b.remove());
    const codeEl = clone.querySelector("code");
    const lang = extractCodeLanguage(codeEl, el);
    const rawCode = (codeEl ? codeEl.textContent : clone.textContent) ?? "";
    const cleanedCode = rawCode.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    const fenceRuns = cleanedCode.match(/`{3,}/g) ?? [];
    const fenceLen = Math.max(3, ...fenceRuns.map((s) => s.length + 1));
    const fence = "`".repeat(fenceLen);
    return `\n\n${fence}${lang}\n${cleanedCode}\n${fence}\n\n`;
  }

  if (tag === "TABLE") {
    return convertTableToGfm(el as HTMLTableElement, ctx);
  }

  if (tag === "UL" || tag === "OL") {
    return serializeList(el, tag === "OL", ctx);
  }

  // Discourse <aside class="quote"> or <aside class="onebox">
  if (tag === "ASIDE") {
    if (el.classList.contains("quote")) {
      const rawUser =
        (el.getAttribute("data-username") || "").trim() ||
        (el.querySelector(".title")?.textContent || "").replace(/:\s*$/, "").trim();
      const postNum = (el.getAttribute("data-post") || "").trim();
      const bq = el.querySelector("blockquote");
      const bodyMd = bq ? serializeChildren(bq, ctx).trim() : "";
      const headerLine = rawUser
        ? postNum
          ? `> **@${rawUser}** (#${postNum}):`
          : `> **@${rawUser}**:`
        : postNum
          ? `> **#${postNum}**:`
          : "";
      const bodyQuoted = prefixBlockquoteLines(bodyMd);
      const combined = [headerLine, bodyQuoted].filter(Boolean).join("\n");
      return combined ? `\n\n${combined}\n\n` : "";
    }
    if (el.classList.contains("onebox")) {
      const obHref =
        el.getAttribute("data-internal-onebox-href") ||
        el.getAttribute("data-onebox-href") ||
        el.querySelector("header a[href], h3 a[href], h4 a[href], a[href]")?.getAttribute("href") ||
        "";
      const obTitle = (
        el.querySelector("h3, h4")?.textContent ||
        el.querySelector("header a")?.textContent ||
        obHref
      )
        .replace(/\s+/g, " ")
        .trim();
      if (obHref) {
        const full = normalizeExportUrl(obHref, ctx.baseOrigin);
        return `\n\n> [${obTitle || full}](${full})\n\n`;
      }
    }
  }

  if (tag === "BLOCKQUOTE") {
    const inner = serializeChildren(el, ctx).trim();
    const quoted = prefixBlockquoteLines(inner);
    return quoted ? `\n\n${quoted}\n\n` : "";
  }

  if (tag === "DETAILS") {
    const summaryEl = Array.from(el.children).find((c) => c.tagName === "SUMMARY");
    const summaryText = summaryEl
      ? serializeChildren(summaryEl, ctx).replace(/\s+/g, " ").trim()
      : "展开详情";
    let bodyOut = "";
    for (const child of Array.from(el.childNodes)) {
      if (child === summaryEl) continue;
      bodyOut += serializeNode(child, ctx);
    }
    const cleanBody = bodyOut.trim();
    return `\n\n<details>\n<summary>${summaryText}</summary>\n\n${cleanBody}\n</details>\n\n`;
  }

  if (tag === "A") {
    if (el.classList.contains("anchor") && !(el.textContent || "").trim()) {
      return "";
    }
    if (el.classList.contains("lightbox")) {
      return serializeLightboxAnchor(el, ctx);
    }
    const textTrim = (el.textContent || "").trim();
    if (
      (el.classList.contains("mention") || el.classList.contains("mention-group")) &&
      textTrim.startsWith("@")
    ) {
      return textTrim;
    }
    const rawHref = (el.getAttribute("href") || "").trim();
    if (!rawHref) return serializeChildren(el, ctx);
    const fullUrl = normalizeExportUrl(rawHref, ctx.baseOrigin);
    const innerMd = serializeChildren(el, ctx).trim();
    const label = innerMd || fullUrl;
    return `[${label}](${fullUrl})`;
  }

  if (tag === "IMG") {
    if (el.classList.contains("emoji")) {
      return el.getAttribute("alt") || el.getAttribute("title") || "";
    }
    if (el.classList.contains("avatar") && el.closest("aside.quote .title")) {
      return "";
    }
    const rawSrc =
      el.getAttribute("data-full-src") ||
      el.getAttribute("data-canonical-src") ||
      el.getAttribute("src") ||
      "";
    const fullSrc = normalizeExportUrl(rawSrc, ctx.baseOrigin);
    if (!fullSrc) return "";
    const alt = (el.getAttribute("alt") || el.getAttribute("title") || "image")
      .replace(/\r?\n+/g, " ")
      .replace(/[\[\]]/g, "")
      .trim();
    return `![${alt || "image"}](${fullSrc})`;
  }

  if (tag === "DIV" || tag === "SECTION" || tag === "ARTICLE") {
    const inner = serializeChildren(el, ctx).trim();
    if (!inner) return "";
    return ctx.inTable ? inner : `\n\n${inner}\n\n`;
  }

  return serializeChildren(el, ctx);
}

export function cookedHtmlToMarkdown(
  html: string,
  baseOrigin = DEFAULT_BASE_ORIGIN
): string {
  const raw = (html || "").trim();
  if (!raw) return "";
  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, "text/html");
  const converted = serializeChildren(doc.body, {
    baseOrigin,
    listIndent: "",
    inTable: false,
  });
  return converted
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function escapeHtmlText(value: string): string {
  return (value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildTopicMarkdownDocument(params: {
  topicId: number;
  title: string;
  categoryName?: string;
  tags?: string[];
  opUsername?: string;
  scope: TopicExportScope;
  posts: readonly PostItemModel[];
  loadedPostsCount: number;
  totalPostsCount: number;
  baseOrigin?: string;
  exportedAtIso?: string;
}): string {
  const baseOrigin = (params.baseOrigin || DEFAULT_BASE_ORIGIN).replace(/\/+$/, "");
  const topicUrl = `${baseOrigin}/t/topic/${params.topicId}`;
  const rangeSummary = formatExportFloorRangeSummary(
    params.posts,
    params.loadedPostsCount,
    params.totalPostsCount
  );
  const exportedAt = params.exportedAtIso || new Date().toISOString();
  const tags = params.tags ?? [];

  const yamlLines = [
    "---",
    `title: "${escapeYamlDoubleQuoted(params.title)}"`,
    `topic_id: ${params.topicId}`,
    `url: "${topicUrl}"`,
    ...(params.categoryName ? [`category: "${escapeYamlDoubleQuoted(params.categoryName)}"`] : []),
    ...(tags.length > 0
      ? [`tags: [${tags.map((t) => `"${escapeYamlDoubleQuoted(t)}"`).join(", ")}]`]
      : []),
    ...(params.opUsername ? [`author: "@${escapeYamlDoubleQuoted(params.opUsername)}"`] : []),
    `export_scope: "${params.scope}"`,
    `floor_range: "${escapeYamlDoubleQuoted(rangeSummary)}"`,
    `exported_at: "${exportedAt}"`,
    "---",
  ];

  const metaItems: string[] = [`原帖链接：[${topicUrl}](${topicUrl})`];
  if (params.categoryName) metaItems.push(`版块：${params.categoryName}`);
  if (tags.length > 0) metaItems.push(`标签：${tags.map((t) => `#${t}`).join(" ")}`);

  const sections: string[] = [
    yamlLines.join("\n"),
    `# ${params.title}`,
    `> ${rangeSummary}\n> ${metaItems.join(" · ")}`,
  ];

  for (const post of params.posts) {
    const authorLabel =
      post.displayName && post.displayName.toLowerCase() !== post.username.toLowerCase()
        ? `${post.displayName} (@${post.username})`
        : `@${post.username}`;
    const timeLabel = post.createdAt
      ? post.createdAt.slice(0, 16).replace("T", " ")
      : "";
    const heading = [
      `#${post.postNumber}`,
      authorLabel,
      timeLabel,
    ]
      .filter(Boolean)
      .join(" · ");
    const bodyMd = cookedHtmlToMarkdown(post.cookedHtml, baseOrigin);
    sections.push(`---\n\n## ${heading}\n\n${bodyMd || "_（无正文内容）_"}`);
  }

  return `${sections.join("\n\n")}\n`;
}

function normalizePrintFragmentHtml(rawHtml: string, baseOrigin: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml || "", "text/html");
  doc.querySelectorAll("script, style, button[data-copy-code], [data-copy-code]").forEach((n) =>
    n.remove()
  );
  // Strip responsive `<picture><source>` candidates so HiDPI / Retina print engines cannot pick
  // raw `https://linux.do/...` URLs from `<source srcset>` over the sanitized `<img src>`.
  doc.querySelectorAll("picture source, source[srcset], source[data-srcset]").forEach((s) =>
    s.remove()
  );
  doc.querySelectorAll("a.lightbox").forEach((lb) => {
    const meta = lb.querySelector(".meta");
    if (meta) meta.remove();
  });
  doc.querySelectorAll("img").forEach((img) => {
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.removeAttribute("data-srcset");
    const src =
      img.getAttribute("data-full-src") ||
      img.getAttribute("data-canonical-src") ||
      img.getAttribute("src") ||
      "";
    if (!src) return;
    const normalized = normalizeExportUrl(src, baseOrigin);
    const shortResolved = getCachedUploadShortUrl(normalized) || normalized;
    const cachedBlob =
      getCachedForumMediaBlobUrl(shortResolved) ||
      getCachedForumMediaBlobUrl(normalized);
    const finalSrc = cachedBlob || shortResolved;
    if (needsSameOriginMediaBridge(finalSrc)) {
      // Never leave a raw `https://linux.do/...` subresource `<img>` in the `tauri://localhost`
      // print portal: cross-site WebView subresource fetches lack `_t` / ITP cookies and can
      // trigger unpaced 403/429 hits against `linux.do` origin. Replace unhydrated origin images
      // with a clean printable caption while keeping all `*.ldstatic.com` CDN & cached `blob:` images.
      const alt = (img.getAttribute("alt") || img.getAttribute("title") || "").trim();
      const placeholder = doc.createElement("span");
      placeholder.className = "lindo-print-img-placeholder";
      placeholder.textContent = alt ? `[图片：${alt} (${shortResolved})]` : `[图片：${shortResolved}]`;
      img.replaceWith(placeholder);
      return;
    }
    img.setAttribute("src", finalSrc);
  });
  doc.querySelectorAll("video[poster]").forEach((video) => {
    const poster = video.getAttribute("poster") || "";
    if (!poster) return;
    const normalizedPoster = normalizeExportUrl(poster, baseOrigin);
    const shortPoster = getCachedUploadShortUrl(normalizedPoster) || normalizedPoster;
    const cachedPoster =
      getCachedForumMediaBlobUrl(shortPoster) || getCachedForumMediaBlobUrl(normalizedPoster);
    const finalPoster = cachedPoster || shortPoster;
    if (needsSameOriginMediaBridge(finalPoster)) {
      video.removeAttribute("poster");
    } else {
      video.setAttribute("poster", finalPoster);
    }
  });
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (href && !href.startsWith("#")) {
      a.setAttribute("href", normalizeExportUrl(href, baseOrigin));
    }
  });
  return doc.body.innerHTML;
}

export function buildTopicPrintHtml(params: {
  topicId: number;
  title: string;
  categoryName?: string;
  tags?: string[];
  posts: readonly PostItemModel[];
  loadedPostsCount: number;
  totalPostsCount: number;
  baseOrigin?: string;
}): string {
  const baseOrigin = (params.baseOrigin || DEFAULT_BASE_ORIGIN).replace(/\/+$/, "");
  const topicUrl = `${baseOrigin}/t/topic/${params.topicId}`;
  const rangeSummary = formatExportFloorRangeSummary(
    params.posts,
    params.loadedPostsCount,
    params.totalPostsCount
  );
  const tags = params.tags ?? [];
  const metaPills: string[] = [];
  if (params.categoryName) metaPills.push(escapeHtmlText(params.categoryName));
  for (const tg of tags) metaPills.push(`#${escapeHtmlText(tg)}`);

  const floorsHtml = params.posts
    .map((post) => {
      const authorLabel =
        post.displayName && post.displayName.toLowerCase() !== post.username.toLowerCase()
          ? `${escapeHtmlText(post.displayName)} (@${escapeHtmlText(post.username)})`
          : `@${escapeHtmlText(post.username)}`;
      const timeLabel = post.createdAt
        ? escapeHtmlText(post.createdAt.slice(0, 16).replace("T", " "))
        : "";
      const bodyHtml = normalizePrintFragmentHtml(post.cookedHtml, baseOrigin);
      return `
        <article class="lindo-print-floor" data-print-floor="${post.postNumber}">
          <header class="lindo-print-floor-header">
            <span class="lindo-print-floor-author">${authorLabel}</span>
            <span class="lindo-print-floor-meta">${timeLabel ? `${timeLabel} · ` : ""}#${post.postNumber}</span>
          </header>
          <div class="lindo-print-floor-body">${bodyHtml}</div>
        </article>
      `;
    })
    .join("\n");

  return `
    <div class="lindo-print-article">
      <header class="lindo-print-header">
        <h1 class="lindo-print-title">${escapeHtmlText(params.title)}</h1>
        ${
          metaPills.length > 0
            ? `<div class="lindo-print-tags">${metaPills
                .map((p) => `<span class="lindo-print-tag">${p}</span>`)
                .join("")}</div>`
            : ""
        }
        <div class="lindo-print-range">${escapeHtmlText(rangeSummary)}</div>
        <div class="lindo-print-source">${escapeHtmlText(topicUrl)}</div>
      </header>
      <section class="lindo-print-stream">
        ${floorsHtml}
      </section>
    </div>
  `;
}

const PRINT_STYLE_ID = "lindo-print-portal-style";
const PRINT_CONTAINER_ID = "lindo-print-document";

const PRINT_PORTAL_CSS = `
@media screen {
  #${PRINT_CONTAINER_ID} {
    display: none !important;
  }
}
@media print {
  html, body {
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
    color: #111827 !important;
    margin: 0 !important;
    padding: 0 !important;
  }
  body.lindo-printing > *:not(#${PRINT_CONTAINER_ID}) {
    display: none !important;
  }
  body.lindo-printing > #${PRINT_CONTAINER_ID} {
    display: block !important;
    padding: 18pt 20pt;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 11pt;
    line-height: 1.65;
    color: #111827;
    background: #ffffff;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-header {
    border-bottom: 1px solid #d1d5db;
    padding-bottom: 10pt;
    margin-bottom: 14pt;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-title {
    font-size: 17pt;
    font-weight: 700;
    line-height: 1.35;
    margin: 0 0 6pt 0;
    color: #111827;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5pt;
    margin-bottom: 5pt;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-tag {
    font-size: 9pt;
    padding: 1pt 6pt;
    border-radius: 999px;
    border: 1px solid #d1d5db;
    color: #374151;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-range,
  #${PRINT_CONTAINER_ID} .lindo-print-source {
    font-size: 9pt;
    color: #6b7280;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-floor {
    padding: 10pt 0;
    border-bottom: 0.5pt solid #e5e7eb;
    break-inside: auto;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-floor-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 6pt;
    font-size: 9.5pt;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-floor-author {
    font-weight: 600;
    color: #111827;
  }
  #${PRINT_CONTAINER_ID} .lindo-print-floor-meta {
    color: #6b7280;
  }
  #${PRINT_CONTAINER_ID} pre {
    white-space: pre-wrap;
    word-break: break-word;
    background: #f3f4f6;
    border: 0.5pt solid #d1d5db;
    border-radius: 6pt;
    padding: 8pt;
    font-size: 9.5pt;
  }
  #${PRINT_CONTAINER_ID} code {
    font-family: "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
    font-size: 9.5pt;
  }
  #${PRINT_CONTAINER_ID} blockquote,
  #${PRINT_CONTAINER_ID} aside.quote {
    margin: 6pt 0;
    padding: 4pt 10pt;
    border-left: 2.5pt solid #9ca3af;
    background: #f9fafb;
    color: #374151;
  }
  #${PRINT_CONTAINER_ID} table {
    width: 100%;
    border-collapse: collapse;
    margin: 8pt 0;
    font-size: 9.5pt;
  }
  #${PRINT_CONTAINER_ID} th,
  #${PRINT_CONTAINER_ID} td {
    border: 0.5pt solid #d1d5db;
    padding: 4pt 6pt;
    text-align: left;
  }
  #${PRINT_CONTAINER_ID} img {
    max-width: 100% !important;
    height: auto !important;
    page-break-inside: avoid;
  }
  #${PRINT_CONTAINER_ID} img.emoji {
    width: 1.2em !important;
    height: 1.2em !important;
    vertical-align: -0.2em;
  }
}
`;

let activePrintCleanupTimer: ReturnType<typeof setTimeout> | null = null;

export function cleanupTopicPrintPortal(): void {
  if (activePrintCleanupTimer) {
    clearTimeout(activePrintCleanupTimer);
    activePrintCleanupTimer = null;
  }
  if (typeof document === "undefined") return;
  document.body.classList.remove("lindo-printing");
  document.getElementById(PRINT_CONTAINER_ID)?.remove();
}

export async function printTopicDocument(
  html: string,
  options?: { autoCleanupDelayMs?: number }
): Promise<void> {
  if (typeof document === "undefined") return;
  cleanupTopicPrintPortal();

  let styleEl = document.getElementById(PRINT_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = PRINT_STYLE_ID;
    styleEl.textContent = PRINT_PORTAL_CSS;
    document.head.appendChild(styleEl);
  }

  const container = document.createElement("div");
  container.id = PRINT_CONTAINER_ID;
  container.innerHTML = html;
  document.body.appendChild(container);
  document.body.classList.add("lindo-printing");

  const onAfterPrint = () => {
    window.removeEventListener("afterprint", onAfterPrint);
    cleanupTopicPrintPortal();
  };
  window.addEventListener("afterprint", onAfterPrint, { once: true });

  try {
    await printMainWebviewInRust();
  } catch {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  }

  const delayMs = options?.autoCleanupDelayMs ?? 1500;
  if (delayMs >= 0) {
    activePrintCleanupTimer = setTimeout(() => {
      window.removeEventListener("afterprint", onAfterPrint);
      cleanupTopicPrintPortal();
    }, delayMs);
  }
}

export async function saveTopicMarkdownFile(params: {
  summary: TopicSummary;
  detail: TopicDetailModel | null;
  opUsername: string;
  scope: TopicExportScope;
}): Promise<{ savedPath: string | null; exportedCount: number; rangeSummary: string }> {
  const topicId = params.detail?.id ?? params.summary.id;
  const title = params.detail?.title || params.summary.title;
  const posts = await resolvePostsForTopicExport({
    topicId,
    detail: params.detail,
    opUsername: params.opUsername,
    scope: params.scope,
  });
  const loadedCount = params.detail?.posts.filter(
    (p) => !p.isDeletedTombstone && !p.isSmallAction
  ).length ?? posts.length;
  const totalCount = Math.max(
    params.detail?.postsCount ?? params.summary.postsCount ?? 1,
    loadedCount
  );
  const rangeSummary = formatExportFloorRangeSummary(posts, loadedCount, totalCount);
  const markdown = buildTopicMarkdownDocument({
    topicId,
    title,
    categoryName: params.detail?.categoryName || params.summary.categoryName,
    tags: params.detail?.tags?.length ? params.detail.tags : params.summary.tags,
    opUsername: params.opUsername,
    scope: params.scope,
    posts,
    loadedPostsCount: loadedCount,
    totalPostsCount: totalCount,
  });
  const fileName = buildExportFilename(title, topicId, "md");
  const savedPath = await saveBinaryFileInRust(fileName, encodeUtf8ToBase64(markdown));
  return { savedPath, exportedCount: posts.length, rangeSummary };
}
