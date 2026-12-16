import { bareFeaturePattern, resolveFeature } from "./featureRoutes";
import DOMPurify from "dompurify";
import { registerDiagMemoryCollector } from "./diagnostics";
import {
  getCachedForumMediaBlobUrl,
  getCachedImageNaturalDimensions,
  needsSameOriginMediaBridge,
  TRANSPARENT_1PX_GIF,
} from "./forumMedia";
import { resolveForumAssetUrl } from "./palette";

const INLINE_SVG_ICON_PATHS: Record<string, { viewBox: string; body: string }> = {
  code: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m8 6-6 6 6 6M16 6l6 6-6 6M14 4l-4 16"/>',
  },
  tag: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><circle cx="7" cy="7" r="1.4" fill="currentColor"/>',
  },
  lock: {
    viewBox: "0 0 24 24",
    body: '<rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  },
  question: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.7"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/>',
  },
  checkSquare: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.5" y="3.5" width="17" height="17" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="m8 12.2 2.8 2.8L16.5 9"/>',
  },
  emptySquare: {
    viewBox: "0 0 24 24",
    body: '<rect x="3.5" y="3.5" width="17" height="17" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>',
  },
  link: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07"/>',
  },
  pin: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1Z"/>',
  },
  info: {
    viewBox: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor"/>',
  },
  warn: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M10.3 3.9 2.3 18a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 9.5v4.5"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/>',
  },
  dot: {
    viewBox: "0 0 16 16",
    body: '<circle cx="8" cy="8" r="4.5" fill="currentColor"/>',
  },
};

function resolveInlineSvgKey(token: string, hashtagType?: string | null): string | null {
  const t = token.toLowerCase();
  if (t.includes("code")) return "code";
  if (t.includes("question") || t.includes("help")) return "question";
  if (t.includes("check-square") || t.includes("square-check") || t.includes("circle-check")) {
    return "checkSquare";
  }
  if (t.includes("far-square") || t === "square") return "emptySquare";
  if (t.includes("lock")) return "lock";
  if (t.includes("thumbtack") || t.includes("pin")) return "pin";
  if (t.includes("tag")) return "tag";
  if (t.includes("link") || t.includes("external")) return "link";
  if (t.includes("triangle") || t.includes("exclamation") || t.includes("warn")) return "warn";
  if (t.includes("info") || t.includes("lightbulb")) return "info";
  if (hashtagType === "tag") return "tag";
  if (hashtagType === "category") return "dot";
  return null;
}

function normalizeCookedSvgIcons(doc: Document): void {
  // Strip Discourse heading hover anchor `#` links whose SVG sprite is absent in Tauri
  doc.querySelectorAll("h1 a.anchor, h2 a.anchor, h3 a.anchor, h4 a.anchor, h5 a.anchor, h6 a.anchor").forEach((a) => {
    if (!(a.textContent || "").trim()) {
      a.remove();
    }
  });

  doc.querySelectorAll("svg").forEach((svg) => {
    const className = typeof svg.getAttribute("class") === "string" ? svg.getAttribute("class")! : "";
    const hashtagAnchor = svg.closest<HTMLAnchorElement>("a.hashtag-cooked");
    const isIconSvg =
      /\b(d-icon|svg-icon|fa|octicon|hashtag-icon)\b/i.test(className) ||
      Boolean(hashtagAnchor) ||
      Boolean(svg.closest("a, aside.quote .title, .badge-category__wrapper, .hashtag-icon-placeholder, .quote-title__text-content, aside.onebox header, .chckbx-box"));

    if (!isIconSvg) {
      // Non-icon inline SVG diagram: guard against unbounded overflow
      svg.setAttribute("class", `${className} lindo-cooked-svg-graphic`.trim());
      return;
    }

    const useEl = svg.querySelector("use");
    const useHref = useEl ? (useEl.getAttribute("href") || useEl.getAttribute("xlink:href") || "") : "";
    const hasInlineShapes = Boolean(svg.querySelector("path, circle, rect, polygon, polyline, line, ellipse"));

    if (useEl && !hasInlineShapes) {
      // Discourse relies on a page-level `<svg id="svg-sprites">` that does not exist inside Tauri;
      // without replacement, `<svg><use href="#..."/></svg>` renders as a huge 300x150 blank void!
      const token = `${className} ${useHref.replace(/^#/, "")}`.trim();
      const hashtagType = hashtagAnchor?.getAttribute("data-type");
      const key = resolveInlineSvgKey(token, hashtagType);
      if (key && INLINE_SVG_ICON_PATHS[key]) {
        const spec = INLINE_SVG_ICON_PATHS[key];
        const replacement = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        replacement.setAttribute("viewBox", spec.viewBox);
        replacement.setAttribute("width", "13");
        replacement.setAttribute("height", "13");
        replacement.setAttribute("aria-hidden", "true");
        replacement.setAttribute("class", "lindo-cooked-icon");
        replacement.innerHTML = spec.body;
        svg.replaceWith(replacement);
      } else {
        svg.remove();
      }
      return;
    }

    // Inline vector icon (e.g. `</>` code badge inside `<aside class="quote">`): lock strictly to 1em inline!
    svg.removeAttribute("style");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", `${className} lindo-cooked-icon`.trim());
  });
}

const CALLOUT_TONE_SPECS: Record<
  string,
  { tone: "note" | "tip" | "success" | "warning" | "danger" | "example"; defaultTitle: string; iconSvg: string }
> = {
  note: {
    tone: "note",
    defaultTitle: "说明",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  },
  info: {
    tone: "note",
    defaultTitle: "信息",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor"/></svg>',
  },
  todo: {
    tone: "note",
    defaultTitle: "待办",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m8.5 12.3 2.4 2.4 4.8-5.1"/></svg>',
  },
  tip: {
    tone: "tip",
    defaultTitle: "提示",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M9 18h6M10 21h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.4 1 2.3h6c0-.9.3-1.7 1-2.3A7 7 0 0 0 12 2Z"/></svg>',
  },
  hint: {
    tone: "tip",
    defaultTitle: "提示",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M9 18h6M10 21h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.4 1 2.3h6c0-.9.3-1.7 1-2.3A7 7 0 0 0 12 2Z"/></svg>',
  },
  important: {
    tone: "tip",
    defaultTitle: "重要",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M12 2 14.9 8.6 22 9.3l-5.3 4.7 1.6 7L12 17.3 5.7 21l1.6-7L2 9.3l7.1-.7Z"/></svg>',
  },
  abstract: {
    tone: "tip",
    defaultTitle: "摘要",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M8 8h8M8 12h8M8 16h5"/></svg>',
  },
  summary: {
    tone: "tip",
    defaultTitle: "摘要",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M8 8h8M8 12h8M8 16h5"/></svg>',
  },
  tldr: {
    tone: "tip",
    defaultTitle: "TL;DR",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M8 8h8M8 12h8M8 16h5"/></svg>',
  },
  success: {
    tone: "success",
    defaultTitle: "成功",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m8.2 12.2 2.6 2.6 5-5.3"/></svg>',
  },
  check: {
    tone: "success",
    defaultTitle: "通过",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m8.2 12.2 2.6 2.6 5-5.3"/></svg>',
  },
  done: {
    tone: "success",
    defaultTitle: "完成",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m8.2 12.2 2.6 2.6 5-5.3"/></svg>',
  },
  warning: {
    tone: "warning",
    defaultTitle: "注意",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M10.3 3.9 2.3 18a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 9.5v4.5"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  caution: {
    tone: "warning",
    defaultTitle: "谨慎",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M10.3 3.9 2.3 18a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 9.5v4.5"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  attention: {
    tone: "warning",
    defaultTitle: "注意",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M10.3 3.9 2.3 18a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 9.5v4.5"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  question: {
    tone: "warning",
    defaultTitle: "疑问",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.7"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  help: {
    tone: "warning",
    defaultTitle: "帮助",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.7"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  faq: {
    tone: "warning",
    defaultTitle: "FAQ",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.7"/><circle cx="12" cy="17.2" r="1" fill="currentColor"/></svg>',
  },
  danger: {
    tone: "danger",
    defaultTitle: "危险",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M13 2 4 14h7l-1 8 9-12h-7Z"/></svg>',
  },
  error: {
    tone: "danger",
    defaultTitle: "错误",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="m9 9 6 6M15 9l-6 6"/></svg>',
  },
  failure: {
    tone: "danger",
    defaultTitle: "失败",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="m9 9 6 6M15 9l-6 6"/></svg>',
  },
  fail: {
    tone: "danger",
    defaultTitle: "失败",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="m9 9 6 6M15 9l-6 6"/></svg>',
  },
  bug: {
    tone: "danger",
    defaultTitle: "Bug",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 8v5"/><circle cx="12" cy="16.4" r="1" fill="currentColor"/></svg>',
  },
  example: {
    tone: "example",
    defaultTitle: "示例",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  },
  quote: {
    tone: "example",
    defaultTitle: "引用",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4.2-4 5M20 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4.2-4 5"/></svg>',
  },
  cite: {
    tone: "example",
    defaultTitle: "引用",
    iconSvg:
      '<svg class="lindo-callout-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4.2-4 5M20 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4.2-4 5"/></svg>',
  },
};

const CALLOUT_CHEVRON_SVG =
  '<svg class="lindo-callout-chevron" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6"/></svg>';

const QUOTE_EXPAND_CHEVRON_SVG =
  '<svg class="lindo-quote-expand-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6"/></svg>';

function isSafeCssColor(raw: string): boolean {
  const v = raw.trim();
  if (!v || v.length > 48) return false;
  if (/(url|expression|var\(|calc\(|;|\\|\/\*)/i.test(v)) return false;
  return /^(#[0-9a-f]{3,8}|[a-z]{3,24}|rgba?\([\d\s.,/%]+\)|hsla?\([\d\s.,/%deg]+\))$/i.test(v);
}

/**
 * Transforms Obsidian / Discourse Callout blockquotes (`> [!Note]+ title`, `> [!Warning]- title`, `> [!Tip]`)
 * into semantic, collapsible native callout cards matching Linux.do Web's `discourse-callouts` plugin.
 */
function transformObsidianCallouts(doc: Document): void {
  // Process inner-most blockquotes first so nested callouts transform cleanly
  const blockquotes = Array.from(doc.querySelectorAll("blockquote")).reverse();
  for (const bq of blockquotes) {
    if (bq.parentElement?.tagName === "ASIDE" && bq.parentElement.classList.contains("quote")) {
      continue;
    }
    const firstEl = bq.firstElementChild;
    if (!firstEl || firstEl.tagName !== "P") continue;
    const firstNode = firstEl.firstChild;
    if (!firstNode || firstNode.nodeType !== Node.TEXT_NODE) continue;

    const leadingText = firstNode.textContent || "";
    const match = leadingText.match(/^\s*\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+)?/);
    if (!match) continue;

    const rawType = match[1].toLowerCase();
    const fold = match[2] || "";
    const spec = CALLOUT_TONE_SPECS[rawType] || {
      tone: "note" as const,
      defaultTitle: match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase(),
      iconSvg: CALLOUT_TONE_SPECS.note.iconSvg,
    };

    // Strip `[!Type][+-]?` prefix from the leading text node
    firstNode.textContent = leadingText.slice(match[0].length);

    // Split `firstEl` (<p>) into title nodes (before first `<br>` or `\n`) and remainder body nodes
    const titleFrag = doc.createDocumentFragment();
    const restP = doc.createElement("p");
    let inBody = false;

    for (const child of Array.from(firstEl.childNodes)) {
      if (inBody) {
        restP.appendChild(child);
        continue;
      }
      if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName === "BR") {
        inBody = true;
        child.remove();
        continue;
      }
      if (child.nodeType === Node.TEXT_NODE) {
        const txt = child.textContent || "";
        const nlIdx = txt.indexOf("\n");
        if (nlIdx >= 0) {
          const beforeNl = txt.slice(0, nlIdx);
          const afterNl = txt.slice(nlIdx + 1);
          if (beforeNl) titleFrag.appendChild(doc.createTextNode(beforeNl));
          if (afterNl) restP.appendChild(doc.createTextNode(afterNl));
          child.remove();
          inBody = true;
          continue;
        }
      }
      titleFrag.appendChild(child);
    }

    const isCollapsible = fold === "+" || fold === "-";
    const container = doc.createElement(isCollapsible ? "details" : "div");
    container.className = `lindo-callout lindo-callout-${spec.tone}`;
    container.setAttribute("data-callout", rawType);
    if (fold === "+") {
      container.setAttribute("open", "");
    }

    const header = doc.createElement(isCollapsible ? "summary" : "div");
    header.className = "lindo-callout-title";
    header.innerHTML = spec.iconSvg;

    const titleTextSpan = doc.createElement("span");
    titleTextSpan.className = "lindo-callout-title-text";
    titleTextSpan.appendChild(titleFrag);
    if (!(titleTextSpan.textContent || "").trim() && !titleTextSpan.querySelector("img, svg, code")) {
      titleTextSpan.textContent = spec.defaultTitle;
    }
    header.appendChild(titleTextSpan);

    if (isCollapsible) {
      header.insertAdjacentHTML("beforeend", CALLOUT_CHEVRON_SVG);
    }
    container.appendChild(header);

    const bodyDiv = doc.createElement("div");
    bodyDiv.className = "lindo-callout-body";
    if ((restP.textContent || "").trim() || restP.querySelector("img, svg, code, a")) {
      bodyDiv.appendChild(restP);
    }
    let nextSibling = firstEl.nextSibling;
    while (nextSibling) {
      const following = nextSibling.nextSibling;
      bodyDiv.appendChild(nextSibling);
      nextSibling = following;
    }
    if (bodyDiv.childNodes.length > 0) {
      container.appendChild(bodyDiv);
    }

    bq.replaceWith(container);
  }
}

export type ForumSpecialEmbedKind = "redenvelope" | "cdk" | "mapp";

export interface ForumSpecialEmbedMeta {
  kind: ForumSpecialEmbedKind;
  host: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  compactPanel: boolean;
}

const RED_ENVELOPE_HINT_RE =
  /(?:红包|red[-_]?envelope|red[-_]?packet|hongbao|\bldc\b)/i;

function sanitizeSpecialHintTitle(raw?: string | null): string {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean) || /^\/\//.test(clean)) return "";
  if (/^(?:外部嵌入内容|嵌入内容|iframe|embed)$/i.test(clean)) return "";
  return clean.slice(0, 48);
}

/**
 * Classifies LINUX DO ecosystem interactive cards (LDC red envelopes, CDK giveaways,
 * and Discourse Mini Apps / MAPPs) so both link cards, iframes, and linked cover images
 * receive dedicated native styling and open in the compact in-app sheet/window.
 */
export function classifyForumSpecialEmbed(
  rawUrl: string,
  opts?: { fromIframe?: boolean; hintTitle?: string | null }
): ForumSpecialEmbedMeta | null {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;
  let u: URL;
  try {
    const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
    u = new URL(normalized, "https://linux.do");
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = u.pathname.replace(/\/{2,}/g, "/");
  const lowerPath = pathname.toLowerCase();
  const hint = sanitizeSpecialHintTitle(opts?.hintTitle);

  // 1. Official LINUX DO Credit Red Envelopes (`credit.linux.do/redenvelope/{id}`)
  if (host === "credit.linux.do" && /^\/red-?envelopes?(?:\/|$)/i.test(lowerPath)) {
    return {
      kind: "redenvelope",
      host,
      title: hint || "LDC 积分红包",
      subtitle: "点击拆开领取 · credit.linux.do",
      ctaLabel: "领取",
      compactPanel: true,
    };
  }

  // 2. Official LINUX DO CDK giveaways (`cdk.linux.do/receive/...` etc.; leave root `/` as full portal)
  if (host === "cdk.linux.do" && (opts?.fromIframe || (lowerPath !== "/" && lowerPath !== ""))) {
    return {
      kind: "cdk",
      host,
      title: hint || "CDK 福利分发",
      subtitle: "点击前往领取 · cdk.linux.do",
      ctaLabel: "领取",
      compactPanel: true,
    };
  }

  // 3. LINUX DO Discourse Mini Apps / MAPPs (`linux.do/apps/...`, `/apps-sandbox/...`, or embedded `linux.do` iframes)
  // The catalog needs the full browser. Only individual tools belong in a compact panel.
  if (host === "linux.do" && (lowerPath === "/apps" || lowerPath === "/apps/")) return null;
  const isForumAppHost = host === "linux.do" || host === "mapp.linux.do" || host === "app.linux.do";
  const isMiniAppPath = /^\/(?:apps(?:-sandbox)?|mapp|mini-?apps?)(?:\/|$)/i.test(lowerPath);
  const isNonAppForumAsset = /^\/(?:uploads|images|user_avatar|letter_avatar|t|c|u|users|p|tag|tags)\//i.test(lowerPath);
  if (isForumAppHost && (isMiniAppPath || (Boolean(opts?.fromIframe) && !isNonAppForumAsset))) {
    const combinedHint = `${hint} ${lowerPath} ${u.search.toLowerCase()}`;
    if (RED_ENVELOPE_HINT_RE.test(combinedHint)) {
      return {
        kind: "redenvelope",
        host,
        title: hint || "LDC 红包分发",
        subtitle: "LINUX DO 微应用 · 点击拆开领取",
        ctaLabel: "领取",
        compactPanel: true,
      };
    }
    return {
      kind: "mapp",
      host,
      title: hint || "LINUX DO 社区微应用",
      subtitle: "点击在浮窗中打开 · linux.do",
      ctaLabel: "打开",
      compactPanel: true,
    };
  }

  return null;
}

export function isCompactForumPanelUrl(rawUrl: string): boolean {
  return Boolean(classifyForumSpecialEmbed(rawUrl)?.compactPanel);
}

const SPECIAL_CARD_ICON_SVGS: Record<ForumSpecialEmbedKind, string> = {
  redenvelope:
    '<svg class="lindo-special-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="1.85"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M4.5 9.2c4.5 3.1 10.5 3.1 15 0"/><circle cx="12" cy="11.6" r="2.2" fill="currentColor"/></svg>',
  cdk:
    '<svg class="lindo-special-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3.5" y="8.5" width="17" height="4" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.85"/><path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" d="M5.5 12.5v7.2a1.3 1.3 0 0 0 1.3 1.3h10.4a1.3 1.3 0 0 0 1.3-1.3v-7.2M12 8.5V21"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M12 8.5H8.8a2.3 2.3 0 1 1 0-4.6C11 3.9 12 8.5 12 8.5Zm0 0h3.2a2.3 2.3 0 1 0 0-4.6C13 3.9 12 8.5 12 8.5Z"/></svg>',
  mapp:
    '<svg class="lindo-special-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.85"/><rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.85"/><rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.85"/><path fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" d="M16.9 13.7v6.4M13.7 16.9h6.4"/></svg>',
};

const SPECIAL_CARD_CHEVRON_SVG =
  '<svg class="lindo-special-chevron" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6"/></svg>';

function buildSpecialEmbedCard(doc: Document, href: string, spec: ForumSpecialEmbedMeta): HTMLDivElement {
  const card = doc.createElement("div");
  card.className = `lindo-embed-card lindo-embed-card--special lindo-embed-card--${spec.kind}`;
  card.setAttribute("data-special-kind", spec.kind);

  const link = doc.createElement("a");
  link.setAttribute("href", href);
  link.className = `lindo-embed-link lindo-special-card lindo-special-card--${spec.kind}`;
  link.setAttribute("data-special-kind", spec.kind);
  if (spec.compactPanel) {
    link.setAttribute("data-compact-panel", "1");
  }

  const iconWrap = doc.createElement("span");
  iconWrap.className = "lindo-special-icon";
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.innerHTML = SPECIAL_CARD_ICON_SVGS[spec.kind];

  const body = doc.createElement("span");
  body.className = "lindo-special-body";

  const title = doc.createElement("span");
  title.className = "lindo-embed-title";
  title.textContent = spec.title;

  const sub = doc.createElement("span");
  sub.className = "lindo-embed-url";
  sub.textContent = spec.subtitle;

  body.appendChild(title);
  body.appendChild(sub);

  const cta = doc.createElement("span");
  cta.className = "lindo-special-cta";
  cta.textContent = spec.ctaLabel;
  cta.insertAdjacentHTML("beforeend", SPECIAL_CARD_CHEVRON_SVG);

  link.appendChild(iconWrap);
  link.appendChild(body);
  link.appendChild(cta);
  card.appendChild(link);
  return card;
}

function enhanceSpecialForumEmbeds(doc: Document): void {
  // 1. Upgrade converted `<iframe>` cards for LINUX DO mini-apps / red envelopes / CDK
  doc.querySelectorAll<HTMLDivElement>('div.lindo-embed-card[data-lindo-iframe="1"]').forEach((card) => {
    const link = card.querySelector<HTMLAnchorElement>("a.lindo-embed-link[href]");
    const href = (link?.getAttribute("href") || "").trim();
    if (!href) return;
    const hintTitle = link?.getAttribute("data-iframe-title") || "";
    const spec = classifyForumSpecialEmbed(href, { fromIframe: true, hintTitle });
    if (spec) {
      card.replaceWith(buildSpecialEmbedCard(doc, href, spec));
    }
  });

  // 2. Upgrade standalone single-link paragraphs (`<p><a href="...">...</a></p>`) pointing to red envelopes / CDK / mini-apps
  doc.querySelectorAll<HTMLParagraphElement>("p").forEach((p) => {
    if (p.closest("aside.onebox, aside.quote, pre, code")) return;
    const meaningfulNodes = Array.from(p.childNodes).filter((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        return Boolean((node.textContent || "").trim());
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        return (node as Element).tagName !== "BR";
      }
      return false;
    });
    if (meaningfulNodes.length !== 1) return;
    const onlyNode = meaningfulNodes[0];
    if (!(onlyNode instanceof HTMLAnchorElement)) return;
    if (onlyNode.getAttribute("data-image-link") === "1" || onlyNode.querySelector("img")) return;
    const href = (onlyNode.getAttribute("href") || "").trim();
    const spec = classifyForumSpecialEmbed(href, { hintTitle: onlyNode.textContent });
    if (!spec) return;
    p.replaceWith(buildSpecialEmbedCard(doc, href, spec));
  });

  // 3. Tag image-wrapped links (`a[data-image-link="1"]`) & inline links for compact panel + clear affordance
  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    if (anchor.classList.contains("lindo-special-card")) return;
    const href = (anchor.getAttribute("href") || "").trim();
    const isImageLink = anchor.getAttribute("data-image-link") === "1";
    const imgAlt = isImageLink ? anchor.querySelector("img")?.getAttribute("alt") || "" : "";
    const spec = classifyForumSpecialEmbed(href, {
      hintTitle: isImageLink ? imgAlt : anchor.textContent,
    });
    if (spec) {
      anchor.setAttribute("data-special-kind", spec.kind);
      if (spec.compactPanel) {
        anchor.setAttribute("data-compact-panel", "1");
      }
      if (isImageLink) {
        const badgeLabel =
          spec.kind === "redenvelope"
            ? "LDC 红包 · 点击领取 ›"
            : spec.kind === "cdk"
              ? "CDK 福利 · 点击领取 ›"
              : "社区微应用 · 点击打开 ›";
        anchor.setAttribute("data-image-link-label", badgeLabel);
      }
    } else if (isImageLink) {
      try {
        const host = new URL(href, "https://linux.do").hostname.toLowerCase().replace(/^www\./, "");
        if (host) {
          anchor.setAttribute("data-image-link-label", `${host} ↗`);
        }
      } catch {
        // ignore unparseable href
      }
    }
  });
}

function describeIframeHost(rawUrl: string): { host: string; label: string } {
  try {
    const normalized = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
    const u = new URL(normalized, "https://linux.do");
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const special = classifyForumSpecialEmbed(normalized, { fromIframe: true });
    if (special) {
      return { host: special.host, label: special.title };
    }
    if (host.includes("bilibili.com") || host.includes("b23.tv")) {
      return { host, label: "Bilibili 嵌入视频" };
    }
    if (host.includes("youtube.com") || host.includes("youtube-nocookie.com") || host === "youtu.be") {
      return { host, label: "YouTube 嵌入视频" };
    }
    if (host.includes("codepen.io")) return { host, label: "CodePen 交互示例" };
    if (host.includes("codesandbox.io")) return { host, label: "CodeSandbox 示例" };
    if (host.includes("stackblitz.com")) return { host, label: "StackBlitz 示例" };
    if (host.includes("music.163.com")) return { host, label: "网易云音乐外链" };
    if (host.includes("spotify.com")) return { host, label: "Spotify 音频嵌入" };
    if (host.includes("vimeo.com")) return { host, label: "Vimeo 嵌入视频" };
    return { host, label: `外部嵌入内容 (${host})` };
  } catch {
    return { host: "", label: "外部嵌入内容" };
  }
}

export function isDirectImageAssetHref(href: string): boolean {
  const clean = href.trim();
  if (!clean) return false;
  return (
    /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)(?:[?#]|$)/i.test(clean) ||
    /\/uploads\/(?:default|short-url)\//i.test(clean) ||
    /(?:^|\/\/)(?:[^/]+\.)?ldstatic\.com\/(?:original|optimized)\//i.test(clean)
  );
}

/** Discourse provides either width or density descriptors within a srcset. Their order is not significant. */
function largestSrcsetUrl(srcset: string): string {
  let bestUrl = "";
  let bestSize = 0;
  // The URL itself may contain commas (for example a CDN resize query).
  for (const [, url, descriptor] of srcset.trim().matchAll(/(?:^|,\s*)(\S+?)(?:\s+(\d*\.?\d+)[wx]\s*(?=,|$)|(?=,\s|$))/g)) {
    const size = Number(descriptor ?? 1);
    if (size > bestSize) {
      bestSize = size;
      bestUrl = url;
    }
  }
  return bestUrl;
}

function httpImageLink(raw: string | null | undefined): string {
  const href = raw?.trim();
  if (!href || href.startsWith("#")) return "";
  try {
    const url = new URL(href, "https://linux.do/");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

function postImageSources(img: HTMLImageElement): { preview: string; full: string } {
  const anchor = img.closest("a");
  const href = httpImageLink(anchor?.getAttribute("href"));
  const isLightbox = anchor?.matches("a.lightbox, .lightbox-wrapper > a");
  const linked = isLightbox || isDirectImageAssetHref(href) ? href : "";
  const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
  const originalSrc = /\/original\//i.test(src.split(/[?#]/, 1)[0]) ? src : "";
  // A lightbox can link to a resized image and expose the original separately for download.
  const full = (!/\/optimized\//i.test(linked.split(/[?#]/, 1)[0]) && linked) ||
    (isLightbox && httpImageLink(anchor?.getAttribute("data-download-href"))) ||
    img.getAttribute("data-orig-src") ||
    img.getAttribute("data-full-src") ||
    originalSrc ||
    linked ||
    img.getAttribute("data-large-src") ||
    largestSrcsetUrl(img.getAttribute("srcset") || "") ||
    src;
  const preview = src || img.getAttribute("data-small-upload") || full;
  return { preview: resolveForumAssetUrl(preview), full: resolveForumAssetUrl(full || preview) };
}

function hasVisibleAnchorText(anchor: HTMLAnchorElement): boolean {
  if (!anchor.querySelector(".meta")) {
    return Boolean((anchor.textContent || "").trim());
  }
  const clone = anchor.cloneNode(true) as HTMLAnchorElement;
  clone.querySelectorAll(".meta").forEach((m) => m.remove());
  return Boolean((clone.textContent || "").trim());
}

/**
 * Unwraps image-only anchors so inline `<a>` continuation boxes beside block images
 * never create full-width invisible hitboxes, while tagging genuine webpage-link images.
 */
function normalizeImageAnchors(doc: Document): void {
  doc.querySelectorAll<HTMLAnchorElement>("a.lightbox, .lightbox-wrapper > a").forEach((anchor) => {
    const img =
      anchor.querySelector<HTMLImageElement>("img:not(.emoji):not(.avatar):not(.site-icon)") ||
      anchor.querySelector<HTMLImageElement>("img");
    if (img) {
      anchor.querySelectorAll(".meta").forEach((m) => m.remove());
      const picture = img.closest("picture");
      anchor.replaceWith(picture && anchor.contains(picture) ? picture : img);
    } else if (!hasVisibleAnchorText(anchor)) {
      anchor.remove();
    }
  });

  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    const contentImgs = anchor.querySelectorAll<HTMLImageElement>(
      "img:not(.emoji):not(.avatar):not(.site-icon)"
    );
    if (contentImgs.length !== 1 || hasVisibleAnchorText(anchor)) {
      return;
    }
    const img = contentImgs[0];
    const href = (anchor.getAttribute("href") || "").trim();
    const imgCanonical = img.getAttribute("data-canonical-src") || img.getAttribute("src") || "";
    if (isDirectImageAssetHref(href) || (href && resolveForumAssetUrl(href) === imgCanonical)) {
      anchor.querySelectorAll(".meta").forEach((m) => m.remove());
      const picture = img.closest("picture");
      anchor.replaceWith(picture && anchor.contains(picture) ? picture : img);
    } else {
      anchor.setAttribute("data-image-link", "1");
    }
  });
}

/**
 * Sanitizes Discourse `cooked` HTML and normalizes relative `linux.do` asset/link URLs
 * so native WebKit DOM renders emojis, uploads, tables, quotes, callouts, videos, embeds,
 * hashtags, spoilers, and code blocks cleanly.
 */
function parsePositiveImgDimension(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const m = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed);
  if (!m) return null;
  const n = Math.round(Number(m[1]));
  return Number.isFinite(n) && n > 0 && n <= 20000 ? n : null;
}

function parseDimsFromInlineStyle(styleText: string): { width: number; height: number } | null {
  if (!styleText) return null;
  const wMatch = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px\b/i.exec(styleText);
  const hMatch = /(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px\b/i.exec(styleText);
  if (!wMatch || !hMatch) return null;
  const w = parsePositiveImgDimension(wMatch[1]);
  const h = parsePositiveImgDimension(hMatch[1]);
  return w && h ? { width: w, height: h } : null;
}

export function parseDimsFromDiscourseImageUrl(
  urlOrSrcset: string
): { width: number; height: number } | null {
  if (!urlOrSrcset) return null;
  // Matches Discourse optimized upload URLs such as `.../optimized/.../hash_2_690x388.jpeg`
  const m = /[_-](\d{2,5})x(\d{2,5})\.(?:png|jpe?g|webp|gif|avif)(?:[?#\s,]|$)/i.exec(urlOrSrcset);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w >= 48 && h >= 48 && w <= 20000 && h <= 20000) {
    return { width: w, height: h };
  }
  return null;
}

function extractImageDimensions(
  el: HTMLImageElement,
  resolvedUrl: string
): { width: number; height: number } | null {
  // 1. Explicit HTML width / height attributes (Discourse's intended CSS layout size, incl. 50%/75% scaling)
  const attrW = parsePositiveImgDimension(el.getAttribute("width"));
  const attrH = parsePositiveImgDimension(el.getAttribute("height"));
  if (attrW && attrH) {
    return { width: attrW, height: attrH };
  }
  // 2. Inline pixel style or Discourse data-thumbnail-* / data-width/height attributes
  const styleDims = parseDimsFromInlineStyle(el.getAttribute("style") || "");
  if (styleDims) return styleDims;
  const dataW = parsePositiveImgDimension(
    el.getAttribute("data-thumbnail-width") || el.getAttribute("data-width")
  );
  const dataH = parsePositiveImgDimension(
    el.getAttribute("data-thumbnail-height") || el.getAttribute("data-height")
  );
  if (dataW && dataH) {
    return { width: dataW, height: dataH };
  }
  // 3. Previously decoded natural dimensions cached in this session (exact size for external images on revisit)
  const cachedDims = getCachedImageNaturalDimensions(resolvedUrl);
  if (cachedDims) return cachedDims;
  // 4. Discourse optimized URL suffix `_2_690x388.jpeg` in src or srcset
  const urlDims =
    parseDimsFromDiscourseImageUrl(resolvedUrl) ||
    parseDimsFromDiscourseImageUrl(el.getAttribute("srcset") || "");
  if (urlDims) return urlDims;
  // 5. Lightbox wrapper `.meta .informations` (`1920×1080 245 KB`)
  const wrapper = el.closest(".lightbox-wrapper");
  const infoText = wrapper?.querySelector(".meta .informations")?.textContent || "";
  const match = /(\d{2,5})\s*[×xX]\s*(\d{2,5})/.exec(infoText);
  if (match) {
    const w = Number(match[1]);
    const h = Number(match[2]);
    if (w > 0 && h > 0 && w <= 20000 && h <= 20000) {
      return { width: w, height: h };
    }
  }
  return null;
}

export function isContentImageForSkeleton(el: HTMLImageElement, resolvedUrl: string): boolean {
  if (!resolvedUrl || /^data:/i.test(resolvedUrl)) return false;
  const cls = el.classList;
  if (
    cls.contains("emoji") ||
    cls.contains("avatar") ||
    cls.contains("site-icon") ||
    cls.contains("badge-icon") ||
    cls.contains("user-flair") ||
    cls.contains("flair-icon") ||
    cls.contains("favicon") ||
    cls.contains("d-icon") ||
    cls.contains("onebox-avatar") ||
    (cls.contains("thumbnail") && Boolean(el.closest("aside.onebox")))
  ) {
    return false;
  }
  if (
    el.closest(
      ".avatar, aside.quote .title, .badge-category__wrapper, .hashtag-cooked, aside.onebox header.source"
    )
  ) {
    return false;
  }
  if (/\/images\/emoji\/|\/user_avatar\/|\/letter_avatar|\/emoji\//i.test(resolvedUrl)) {
    return false;
  }
  const attrW = parsePositiveImgDimension(el.getAttribute("width"));
  const attrH = parsePositiveImgDimension(el.getAttribute("height"));
  if (attrW !== null && attrW <= 48 && (attrH === null || attrH <= 48)) return false;
  if (attrH !== null && attrH <= 48 && (attrW === null || attrW <= 48)) return false;
  return true;
}

function appendInlineStyle(el: Element, cssFragment: string): void {
  const existing = (el.getAttribute("style") || "").trim();
  const sep = existing && !existing.endsWith(";") ? ";" : "";
  el.setAttribute("style", `${existing}${sep}${cssFragment}`);
}

export function sanitizeForumExcerpt(html: string): string {
  if (!html) return "";
  const sanitized = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "a",
      "img",
      "span",
      "code",
      "ul",
      "ol",
      "li",
      "blockquote",
      "del",
      "small",
    ],
    ALLOWED_ATTR: ["href", "src", "alt", "title", "class", "width", "height"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });

  if (typeof DOMParser === "undefined") return sanitized;
  const doc = new DOMParser().parseFromString(sanitized, "text/html");

  // Strip `class`, `width`, and `height` from all non-<img> elements so arbitrary classes cannot leak.
  doc.body.querySelectorAll("*").forEach((el) => {
    if (el.tagName !== "IMG") {
      el.removeAttribute("class");
      el.removeAttribute("width");
      el.removeAttribute("height");
    }
  });

  // Normalize protocol-relative `//...` anchors while preserving root-relative `/u/...` hrefs.
  doc.body.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    const rawHref = (anchor.getAttribute("href") || "").trim();
    if (rawHref.startsWith("//")) {
      anchor.setAttribute("href", `https:${rawHref}`);
    }
  });

  // Rewrite relative `/...` & `//...` image URLs, preserve emoji vs badge classes & numeric dimensions,
  // and route Cloudflare-protected `linux.do` images through the authenticated same-origin media bridge.
  doc.body.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
    const rawSrc = (img.getAttribute("src") || "").trim();
    if (!rawSrc) {
      img.remove();
      return;
    }
    const resolvedSrc = rawSrc.startsWith("//")
      ? `https:${rawSrc}`
      : rawSrc.startsWith("/")
        ? `https://linux.do${rawSrc}`
        : /^http:\/\//i.test(rawSrc)
          ? rawSrc.replace(/^http:\/\//i, "https://")
          : rawSrc;
    if (!/^(?:https?:\/\/|data:image\/|blob:)/i.test(resolvedSrc)) {
      img.remove();
      return;
    }

    const origClasses = (img.getAttribute("class") || "")
      .split(/\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    const isEmoji =
      origClasses.includes("emoji") ||
      origClasses.includes("only-emoji") ||
      /\/images\/emoji\/|\/emoji\//i.test(resolvedSrc);
    if (isEmoji) {
      img.setAttribute(
        "class",
        origClasses.includes("only-emoji") ? "emoji only-emoji" : "emoji"
      );
    } else {
      img.setAttribute("class", "lindo-excerpt-img");
    }

    const cleanW = parsePositiveImgDimension(img.getAttribute("width"));
    const cleanH = parsePositiveImgDimension(img.getAttribute("height"));
    if (cleanW !== null) img.setAttribute("width", String(cleanW));
    else img.removeAttribute("width");
    if (cleanH !== null) img.setAttribute("height", String(cleanH));
    else img.removeAttribute("height");

    if (needsSameOriginMediaBridge(resolvedSrc)) {
      const cachedBlob = getCachedForumMediaBlobUrl(resolvedSrc);
      if (cachedBlob) {
        img.setAttribute("src", cachedBlob);
      } else {
        img.setAttribute("src", TRANSPARENT_1PX_GIF);
        img.setAttribute("data-lindo-src", resolvedSrc);
      }
    } else {
      img.setAttribute("src", resolvedSrc);
    }
  });

  return doc.body.innerHTML;
}

// Map only known presentation links to in-document anchors before sanitizing.
// A bare URI pasted through another client can survive Discourse as plain text.
function localizeFeatureLinks(doc: Document, raw: string) {
  if (!raw.includes("lindo://go/") && !raw.includes("lindo-go") && !raw.includes("/LinDo/go/")) return;
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href")!;
    const target = resolveFeature(href);
    if (!target) continue;
    a.setAttribute("href", target.anchor);
    if (a.textContent?.trim() === href && !a.children.length) a.textContent = "LinDo · " + target.path;
  }
  if (!raw.includes("lindo://go/")) return;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes("lindo://go/") && !node.parentElement?.closest("a,code,pre,kbd,script,style,textarea,svg,math"))
      nodes.push(node);
  }
  for (const node of nodes) {
    const fragment = doc.createDocumentFragment();
    let start = 0;
    for (const match of node.data.matchAll(bareFeaturePattern)) {
      const target = resolveFeature(match[0]);
      if (!target) continue;
      const link = doc.createElement("a");
      link.setAttribute("href", target.anchor);
      link.textContent = "LinDo · " + target.path;
      fragment.append(node.data.slice(start, match.index), link);
      start = match.index + match[0].length;
    }
    if (start) {
      fragment.append(node.data.slice(start));
      node.replaceWith(fragment);
    }
  }
}

export function prepareCookedHtml(
  rawHtml: string,
  opts?: { stripPolls?: boolean; currentTopicId?: number; localPreviewUrls?: string[]; inlineReply?: boolean }
): string {
  if (!rawHtml) return "";
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  // Convert valid HTTP(S) `<iframe>` players & LINUX DO mini-apps into native clickable cards
  // BEFORE removing executable/embedded tags so users never see an unexplained blank void.
  doc.querySelectorAll<HTMLIFrameElement>("iframe").forEach((iframe) => {
    const rawSrc = (iframe.getAttribute("src") || "").trim();
    const normalized = rawSrc.startsWith("//")
      ? `https:${rawSrc}`
      : rawSrc.startsWith("/")
        ? `https://linux.do${rawSrc}`
        : rawSrc;
    if (/^https?:\/\//i.test(normalized)) {
      const iframeTitle = (
        iframe.getAttribute("title") ||
        iframe.getAttribute("aria-label") ||
        iframe.getAttribute("data-app-name") ||
        ""
      ).trim();
      const { label, host } = describeIframeHost(normalized);
      const card = doc.createElement("div");
      card.className = "lindo-embed-card";
      card.setAttribute("data-lindo-iframe", "1");
      const link = doc.createElement("a");
      link.setAttribute("href", normalized);
      link.className = "lindo-embed-link";
      if (iframeTitle) {
        link.setAttribute("data-iframe-title", iframeTitle);
      }
      const title = doc.createElement("span");
      title.className = "lindo-embed-title";
      title.textContent = label;
      const meta = doc.createElement("span");
      meta.className = "lindo-embed-url";
      meta.textContent = host || normalized;
      link.appendChild(title);
      link.appendChild(meta);
      card.appendChild(link);
      iframe.replaceWith(card);
    } else {
      iframe.remove();
    }
  });

  // An editor preview can contain object URLs for files selected in this app.
  // Retain only image sources explicitly supplied by the editor.
  const localImages = new Map<HTMLImageElement, string>();
  if (opts?.localPreviewUrls?.length) {
    const allowed = new Set(opts.localPreviewUrls);
    for (const image of doc.querySelectorAll("img")) {
      const src = image.getAttribute("src") ?? "";
      if (src.startsWith("blob:") && allowed.has(src)) localImages.set(image, src);
    }
  }
  localizeFeatureLinks(doc, rawHtml);
  normalizeCookedSvgIcons(doc);
  DOMPurify.sanitize(doc.body, {
    IN_PLACE: true,
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: ["style", "form", "iframe", "object", "embed", "base", "link", "meta"],
  });

  for (const [image, src] of localImages) image.setAttribute("src", src);

  // Strip raw static .poll blocks when interactive PollCard is rendered below cooked body
  if (opts?.stripPolls) {
    doc.querySelectorAll("div.poll").forEach((el) => el.remove());
  }

  doc.querySelectorAll("*").forEach((el) => {
    // Strip inline event handlers & javascript: URIs
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if ((name === "href" || name === "src" || name === "poster") && /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }

    // Preserve explicit BBCode / inline colors so nested `<strong>` inherits the author's highlight color
    const bbColor = el.getAttribute("data-bbcode-color") || (el.tagName === "FONT" ? el.getAttribute("color") : null);
    const bbBg = el.getAttribute("data-bbcode-bgcolor");
    const existingStyle = el.getAttribute("style") || "";
    if (bbColor && isSafeCssColor(bbColor)) {
      el.setAttribute("style", `${existingStyle}${existingStyle && !existingStyle.trim().endsWith(";") ? ";" : ""}color:${bbColor.trim()};`);
      el.setAttribute("data-has-custom-color", "1");
    } else if (/(?:^|;)\s*color\s*:/i.test(existingStyle)) {
      el.setAttribute("data-has-custom-color", "1");
    }
    if (bbBg && isSafeCssColor(bbBg)) {
      const curStyle = el.getAttribute("style") || "";
      el.setAttribute(
        "style",
        `${curStyle}${curStyle && !curStyle.trim().endsWith(";") ? ";" : ""}background-color:${bbBg.trim()};padding:0 3px;border-radius:3px;`
      );
    }

    if (el instanceof HTMLImageElement) {
      const rawSrcset = (el.getAttribute("srcset") || "").trim();
      const { preview, full } = postImageSources(el);
      if (full) el.setAttribute("data-full-src", full);
      let resolvedImmediateCache = false;
      let stripCrossOriginSrcset = false;
      if (preview) {
        el.setAttribute("data-canonical-src", preview);
        if (needsSameOriginMediaBridge(preview)) {
          stripCrossOriginSrcset = true;
          const cachedBlob = getCachedForumMediaBlobUrl(preview);
          if (cachedBlob) {
            el.setAttribute("src", cachedBlob);
            resolvedImmediateCache = true;
          } else {
            el.setAttribute("src", TRANSPARENT_1PX_GIF);
            el.setAttribute("data-lindo-src", preview);
          }
        } else {
          el.setAttribute("src", preview);
        }
      }
      el.setAttribute("loading", "lazy");
      el.setAttribute("decoding", "async");

      if (isContentImageForSkeleton(el, preview)) {
        const dims = extractImageDimensions(el, preview);
        const rawWidthAttr = (el.getAttribute("width") || "").trim();
        const curStyle = el.getAttribute("style") || "";
        const hasPercentageWidth =
          rawWidthAttr.endsWith("%") || /(?:^|;)\s*width\s*:\s*[^;]*%/i.test(curStyle);
        if (dims) {
          const ar = Number((dims.width / dims.height).toFixed(4));
          if (hasPercentageWidth) {
            appendInlineStyle(el, `max-width:min(100%, calc(440px * ${ar}));`);
            if (!resolvedImmediateCache) {
              appendInlineStyle(el, `aspect-ratio:${dims.width} / ${dims.height};`);
            }
          } else {
            el.classList.add("lindo-img-sized");
            appendInlineStyle(
              el,
              resolvedImmediateCache
                ? `--lindo-img-w:${dims.width}px;--lindo-img-ar:${ar};`
                : `--lindo-img-w:${dims.width}px;--lindo-img-ar:${ar};aspect-ratio:${dims.width} / ${dims.height};`
            );
          }
        }
        if (!resolvedImmediateCache) {
          el.classList.add("lindo-img-loading");
          el.setAttribute("data-lindo-loading", "1");
          if (!dims) {
            el.classList.add("lindo-img-loading-fallback");
          }
        }
      }
      if (stripCrossOriginSrcset && rawSrcset) {
        el.removeAttribute("srcset");
      }
    }

    // Normalize uploaded `<video>`, `<audio>`, and `<source>` elements so native playback works with auth cookies
    if (el.tagName === "VIDEO" || el.tagName === "AUDIO") {
      el.setAttribute("controls", "");
      el.setAttribute("preload", opts?.inlineReply ? "none" : "metadata");
      if (opts?.inlineReply) el.removeAttribute("autoplay");
      if (el.tagName === "VIDEO") {
        el.setAttribute("playsinline", "");
        const rawPoster = (el.getAttribute("poster") || "").trim();
        if (rawPoster) {
          const resolvedPoster = resolveForumAssetUrl(rawPoster);
          if (needsSameOriginMediaBridge(resolvedPoster)) {
            const cachedPoster = getCachedForumMediaBlobUrl(resolvedPoster);
            if (cachedPoster) {
              el.setAttribute("poster", cachedPoster);
            } else {
              el.removeAttribute("poster");
              el.setAttribute("data-lindo-poster-src", resolvedPoster);
            }
          } else {
            el.setAttribute("poster", resolvedPoster);
          }
        }
      }
      const rawSrc = (el.getAttribute("src") || "").trim();
      if (rawSrc) {
        const resolved = resolveForumAssetUrl(rawSrc);
        if (needsSameOriginMediaBridge(resolved)) {
          const cachedBlob = getCachedForumMediaBlobUrl(resolved);
          if (cachedBlob) {
            el.setAttribute("src", cachedBlob);
          } else {
            el.removeAttribute("src");
            el.setAttribute("data-lindo-media-src", resolved);
          }
        } else {
          el.setAttribute("src", resolved);
        }
      }
    }
    if (el.tagName === "SOURCE") {
      const rawSrc = (el.getAttribute("src") || "").trim();
      if (rawSrc) {
        const resolved = resolveForumAssetUrl(rawSrc);
        if (needsSameOriginMediaBridge(resolved)) {
          const cachedBlob = getCachedForumMediaBlobUrl(resolved);
          if (cachedBlob) {
            el.setAttribute("src", cachedBlob);
          } else {
            el.removeAttribute("src");
            el.setAttribute("data-lindo-media-src", resolved);
          }
        } else {
          el.setAttribute("src", resolved);
        }
      }
      const rawSrcset = (el.getAttribute("srcset") || "").trim();
      if (rawSrcset && el.parentElement?.tagName === "PICTURE") {
        const candidates: Array<{ url: string; descriptor: string }> = [];
        for (const [, candUrl, desc] of rawSrcset.matchAll(
          /(?:^|,\s*)(\S+?)(?:\s+(\d*\.?\d+[wx])\s*(?=,|$)|(?=,\s|$))/g
        )) {
          if (candUrl) {
            candidates.push({
              url: resolveForumAssetUrl(candUrl),
              descriptor: desc ? ` ${desc}` : "",
            });
          }
        }
        if (candidates.length > 0) {
          const requiresBridge = candidates.some((c) => needsSameOriginMediaBridge(c.url));
          if (requiresBridge) {
            const hasMediaQuery = Boolean((el.getAttribute("media") || "").trim());
            if (hasMediaQuery) {
              const best = resolveForumAssetUrl(largestSrcsetUrl(rawSrcset) || candidates[0].url);
              const cachedBlob = getCachedForumMediaBlobUrl(best);
              if (cachedBlob) {
                el.setAttribute("srcset", cachedBlob);
              } else {
                el.removeAttribute("srcset");
                el.setAttribute("data-lindo-srcset", best);
              }
            } else {
              // Plain responsive density `<source>` on protected `linux.do` origin: sibling `<img>` bridges cleanly.
              el.removeAttribute("srcset");
            }
          } else {
            el.setAttribute(
              "srcset",
              candidates.map((c) => `${c.url}${c.descriptor}`).join(", ")
            );
          }
        }
      }
    }

    if (el instanceof HTMLAnchorElement) {
      const href = (el.getAttribute("href") || "").trim();
      if (href.startsWith("#")) {
        // Keep in-page footnote/heading anchors strictly relative so click handler scrolls/popovers in-app
        el.setAttribute("href", href);
      } else if (href.startsWith("//")) {
        // CRITICAL: Discourse cross-topic quote links use protocol-relative `//linux.do/t/...`!
        // Must prepend `https:` BEFORE checking single leading `/` so we never mangle into `https://linux.do//linux.do/...`!
        el.setAttribute("href", `https:${href}`);
      } else if (href.startsWith("/")) {
        el.setAttribute("href", `https://linux.do${href}`);
      }
    }
  });

  // Transform Obsidian / Discourse Callouts (`> [!Note]+ title`, `> [!Warning]- title`, etc.)
  transformObsidianCallouts(doc);

  // Normalize inline Discourse SVG icons & missing `<use href="#...">` sprites so icons never explode to 250px or blank gaps

  // Wrap bare `<table>` elements in a horizontal-scroll wrapper so wide multi-column tables never clip or crush
  doc.querySelectorAll("table").forEach((table) => {
    const parent = table.parentElement;
    if (parent && (parent.classList.contains("md-table") || parent.classList.contains("lindo-table-wrap"))) {
      return;
    }
    const wrap = doc.createElement("div");
    wrap.className = "lindo-table-wrap";
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });

  // Unwrap Discourse lightbox & image-only anchors and tag webpage-linked images
  normalizeImageAnchors(doc);

  // Upgrade LINUX DO red envelopes, CDK giveaways, and mini-app embeds/links into native interactive cards
  enhanceSpecialForumEmbeds(doc);

  // Mark internal `linux.do` topic/post oneboxes for native jump and tag all other oneboxes (incl. red envelopes / CDK)
  // so clicking anywhere on the card (including its thumbnail) navigates cleanly instead of opening the image lightbox.
  doc.querySelectorAll<HTMLElement>("aside.onebox").forEach((onebox) => {
    const rawSrc =
      onebox.getAttribute("data-onebox-src") ||
      onebox.querySelector<HTMLAnchorElement>("header a[href], h3 a[href], h4 a[href], a[href]")?.getAttribute("href") ||
      "";
    if (!rawSrc) return;
    const parsed = parseInternalForumLink(rawSrc);
    if (parsed && (parsed.kind === "topic" || parsed.kind === "post")) {
      onebox.setAttribute("data-internal-onebox-href", rawSrc);
      return;
    }
    onebox.setAttribute("data-onebox-href", rawSrc);
    const titleHint = onebox.querySelector("h3, h4")?.textContent || "";
    const spec = classifyForumSpecialEmbed(rawSrc, { hintTitle: titleHint });
    if (spec) {
      // Upgrade thumbnail-less special oneboxes (e.g. cdk.linux.do / credit.linux.do / mini-apps)
      // into our native interactive card (matching Mobile PostRichContent) so missing favicons
      // or sparse Discourse onebox markup never render as awkward oversized blocks.
      const hasCoverThumb = Boolean(
        onebox.querySelector(".onebox-body img:not(.site-icon):not(.emoji):not(.avatar):not(.favicon)")
      );
      if (!hasCoverThumb) {
        const rawDesc = (onebox.querySelector(".onebox-body p")?.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        const effectiveSpec =
          rawDesc && rawDesc.length <= 64 ? { ...spec, subtitle: rawDesc } : spec;
        onebox.replaceWith(buildSpecialEmbedCard(doc, rawSrc, effectiveSpec));
        return;
      }
      onebox.setAttribute("data-special-kind", spec.kind);
      if (spec.compactPanel) {
        onebox.setAttribute("data-compact-panel", "1");
      }
    }
  });

  // Enhance Discourse `<aside class="quote" data-post="N" data-topic="T">` headers:
  // - Cross-topic quotes: clicking the title link already jumps natively; omit redundant `查看原帖 ›` and show clean inline expand `v`!
  // - Same-topic floor quotes: keep compact `#N 楼 ›` jump + inline expand `v` when truncated!
  doc.querySelectorAll("aside.quote").forEach((aside) => {
    const postNum = aside.getAttribute("data-post");
    const topicAttr = aside.getAttribute("data-topic") || "";
    const quoteTopicId = Number(topicAttr || 0);
    const isFullQuote = aside.getAttribute("data-full") === "true";
    const isCrossTopic =
      quoteTopicId > 0 &&
      Boolean(opts?.currentTopicId) &&
      quoteTopicId !== opts?.currentTopicId;
    if (isCrossTopic) {
      aside.setAttribute("data-cross-topic", "1");
    }

    const titleEl = aside.querySelector(".title");
    if (titleEl) {
      titleEl.querySelectorAll(".quote-controls").forEach((c) => c.remove());
      for (const child of Array.from(titleEl.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          const cleaned = (child.textContent || "").trim().replace(/[:：]\s*$/, "").trim();
          if (cleaned) {
            child.textContent = cleaned;
          } else {
            child.remove();
          }
        }
      }
      const primaryTitleLink = titleEl.querySelector<HTMLAnchorElement>(
        "a:not(.hashtag-cooked):not(.badge-category__wrapper)"
      );
      const quoteTitleText = (primaryTitleLink?.textContent || "").trim();
      if (isCrossTopic && primaryTitleLink) {
        const curHref = primaryTitleLink.getAttribute("href") || "";
        if (!parseInternalTopicLink(curHref)) {
          primaryTitleLink.setAttribute(
            "href",
            `https://linux.do/t/topic/${quoteTopicId}${postNum && Number(postNum) > 1 ? `/${postNum}` : ""}`
          );
        }
      }

      const actionsWrap = doc.createElement("span");
      actionsWrap.className = "lindo-quote-actions";

      // Show compact `#N 楼 ›` ONLY for same-topic quotes (or cross-topic quotes lacking a clickable title link)
      if (
        postNum &&
        Number(postNum) > 0 &&
        (!isCrossTopic || !primaryTitleLink) &&
        !titleEl.querySelector("[data-quote-jump-floor]")
      ) {
        const jumpBtn = doc.createElement("button");
        jumpBtn.setAttribute("type", "button");
        jumpBtn.setAttribute("data-quote-jump-floor", postNum);
        if (topicAttr) {
          jumpBtn.setAttribute("data-quote-jump-topic", topicAttr);
        }
        if (quoteTitleText) {
          jumpBtn.setAttribute("data-quote-jump-title", quoteTitleText);
        }
        jumpBtn.textContent = `#${postNum} 楼 ›`;
        actionsWrap.appendChild(jumpBtn);
      }

      // Add Web-style quiet `v` expand/collapse chevron to fetch & expand the full quoted post inline!
      const effectiveTopicId = quoteTopicId > 0 ? quoteTopicId : opts?.currentTopicId || 0;
      if (!isFullQuote && postNum && Number(postNum) > 0 && effectiveTopicId > 0) {
        const expandBtn = doc.createElement("button");
        expandBtn.setAttribute("type", "button");
        expandBtn.setAttribute("data-quote-expand", "1");
        expandBtn.setAttribute("data-quote-topic", String(effectiveTopicId));
        expandBtn.setAttribute("data-quote-post", postNum);
        expandBtn.setAttribute("aria-expanded", "false");
        expandBtn.setAttribute("title", "展开完整引用");
        expandBtn.className = "lindo-quote-expand-btn";
        expandBtn.innerHTML = QUOTE_EXPAND_CHEVRON_SVG;
        actionsWrap.appendChild(expandBtn);
      }

      if (actionsWrap.childNodes.length > 0) {
        titleEl.appendChild(actionsWrap);
      }
    }
  });

  // Add one-click copy button (and language badge if present) to every non-mermaid <pre> code block
  doc.querySelectorAll("pre").forEach((pre) => {
    const codeEl = pre.querySelector("code");
    const isMermaid =
      pre.classList.contains("mermaid") ||
      Boolean(codeEl?.className.match(/(?:^|\s)(?:lang|language)-mermaid\b/i));
    if (isMermaid) return;

    const langMatch = codeEl?.className.match(/(?:lang|language)-([a-zA-Z0-9_+#-]+)/);
    const lang = langMatch?.[1] && langMatch[1] !== "auto" ? langMatch[1] : "";

    const btn = doc.createElement("button");
    btn.setAttribute("type", "button");
    btn.setAttribute("data-copy-code", "1");
    btn.textContent = lang ? `${lang} · 复制` : "复制";
    btn.setAttribute(
      "style",
      "position:absolute;top:8px;right:8px;padding:2px 8px;font-size:11px;border-radius:6px;background:var(--tonal-pill);color:var(--ink-secondary);border:0.5px solid var(--hairline);cursor:pointer;opacity:0.88;"
    );
    pre.appendChild(btn);
  });

  return doc.body.innerHTML;
}

const shortCookedCache = new Map<string, string>();
const MAX_SHORT_COOKED_CACHE = 300;
const MAX_SHORT_COOKED_ENTRY_CHARS = 16_000;

/** Compact dual-32-bit FNV-1a fingerprint so cache Maps never pin multi-KB raw HTML strings as keys. */
function hashHtmlCacheKey(rawHtml: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < rawHtml.length; i += 1) {
    const ch = rawHtml.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ ((ch + i) & 0xffff), 0x85ebca6b);
  }
  return `${rawHtml.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/**
 * Memoized `prepareCookedHtml` for high-frequency short snippets (Boosts, Poll options, small actions)
 * so re-renders on Boost-heavy topics (e.g. 40+ Boosts) incur ZERO `DOMParser` work!
 */
export function prepareCookedHtmlCached(
  rawHtml: string,
  opts?: { stripPolls?: boolean; currentTopicId?: number }
): string {
  if (!rawHtml) return "";
  if (rawHtml.length > MAX_SHORT_COOKED_ENTRY_CHARS) {
    return prepareCookedHtml(rawHtml, opts);
  }
  const key = `${opts?.stripPolls ? 1 : 0}:${opts?.currentTopicId || 0}:${hashHtmlCacheKey(rawHtml)}`;
  const hit = shortCookedCache.get(key);
  if (hit !== undefined) {
    shortCookedCache.delete(key);
    shortCookedCache.set(key, hit);
    return hit;
  }
  const out = prepareCookedHtml(rawHtml, opts);
  if (out.includes('src="blob:')) return out;
  if (shortCookedCache.size >= MAX_SHORT_COOKED_CACHE) {
    const oldest = shortCookedCache.keys().next().value;
    if (oldest !== undefined) shortCookedCache.delete(oldest);
  }
  shortCookedCache.set(key, out);
  return out;
}

export interface PostReplyPreviewMeta {
  snippet: string;
  hasCode: boolean;
  hasPoll: boolean;
  hasTable: boolean;
  imageCount: number;
  firstImageUrl: string | null;
  firstImageFullUrl: string | null;
  isLongOrRich: boolean;
  leadingQuotedFloor: number | null;
  leadingQuotedTopicId: number | null;
}

const MAX_REPLY_PREVIEW_CACHE = 320;
const replyPreviewCache = new Map<string, PostReplyPreviewMeta>();

export function clearCookedMemoryCaches(): void {
  shortCookedCache.clear();
  replyPreviewCache.clear();
}

export function getCookedCacheStats(): { shortCooked: number; replyPreview: number } {
  return {
    shortCooked: shortCookedCache.size,
    replyPreview: replyPreviewCache.size,
  };
}

registerDiagMemoryCollector("cookedCache", () => getCookedCacheStats());

/**
 * Extracts a clean, human-readable core content preview from a Discourse `cooked` HTML post
 * (aligned with Mobile `CommunityPostContent` + enriched for Desktop wide-screen reading).
 * Cached in-memory by post ID and compact HTML fingerprint for O(1) zero-reflow 144Hz scrolling!
 */
export function extractPostReplyPreview(postId: number, rawHtml: string): PostReplyPreviewMeta {
  if (!rawHtml) {
    return {
      snippet: "",
      hasCode: false,
      hasPoll: false,
      hasTable: false,
      imageCount: 0,
      firstImageUrl: null,
      firstImageFullUrl: null,
      isLongOrRich: false,
      leadingQuotedFloor: null,
      leadingQuotedTopicId: null,
    };
  }
  const cacheKey = `${postId}:${hashHtmlCacheKey(rawHtml)}`;
  const hit = replyPreviewCache.get(cacheKey);
  if (hit) {
    replyPreviewCache.delete(cacheKey);
    replyPreviewCache.set(cacheKey, hit);
    return hit;
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  // Check if the post's very first visible block is a Discourse `<aside class="quote" data-post="N">` with a title header
  let leadingQuotedFloor: number | null = null;
  let leadingQuotedTopicId: number | null = null;
  let firstEl: Element | null = doc.body.firstElementChild;
  while (
    firstEl &&
    firstEl.tagName === "P" &&
    !(firstEl.textContent || "").trim() &&
    !firstEl.querySelector("img")
  ) {
    firstEl = firstEl.nextElementSibling;
  }
  if (
    firstEl &&
    firstEl.tagName === "ASIDE" &&
    firstEl.classList.contains("quote") &&
    firstEl.querySelector(".title")
  ) {
    const dp = Number(firstEl.getAttribute("data-post") || 0);
    const dt = Number(firstEl.getAttribute("data-topic") || 0);
    if (dp > 0) leadingQuotedFloor = dp;
    if (dt > 0) leadingQuotedTopicId = dt;
  }

  // Work on body without nested quotes first so we preview what the target floor ITSELF wrote
  const clone = doc.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("script, style, .meta, .quote-controls").forEach((el) => el.remove());

  clone.querySelectorAll("[hidden], .spoiler, .spoilered, [data-spoiler], details").forEach(el => {
    el.replaceWith(doc.createTextNode(el.hasAttribute("hidden") ? "" : "［折叠内容］"));
  });
  const cloneWithoutQuotes = clone.cloneNode(true) as HTMLElement;
  cloneWithoutQuotes.querySelectorAll("aside.quote").forEach((q) => q.remove());

  const targetRoot =
    (cloneWithoutQuotes.textContent || "").trim().length > 0 ||
    cloneWithoutQuotes.querySelectorAll("img:not(.emoji):not(.avatar), pre, .poll, table, video, audio, [data-video-src], iframe, embed, object").length > 0
      ? cloneWithoutQuotes
      : clone;

  const mediaTags = new Set<string>();
  targetRoot.querySelectorAll("video, audio, iframe, object, embed, [data-video-src]").forEach(el => {
    if (!targetRoot.contains(el)) return;
    mediaTags.add(el.matches("video, [data-video-src]") ? "视频" : el.matches("audio") ? "音频" : "嵌入内容");
    el.remove();
  });
  targetRoot.querySelectorAll("a.attachment, a[download]").forEach(el => {
    if (!el.textContent?.trim()) mediaTags.add("附件");
  });
  let imageCount = 0;
  let firstImageUrl: string | null = null;
  let firstImageFullUrl: string | null = null;
  targetRoot.querySelectorAll("img").forEach((img) => {
    if (img.classList.contains("avatar")) {
      img.remove();
      return;
    }
    if (img.classList.contains("emoji")) {
      const alt = img.getAttribute("alt") || img.getAttribute("title") || "";
      img.replaceWith(doc.createTextNode(alt));
      return;
    }
    const { preview, full } = postImageSources(img);
    if (preview) {
      imageCount += 1;
      if (!firstImageUrl) {
        firstImageUrl = preview;
        firstImageFullUrl = full;
      }
    }
    img.remove();
  });

  const hasPoll = Boolean(targetRoot.querySelector("div.poll"));
  targetRoot.querySelectorAll("div.poll").forEach((p) => p.remove());

  const hasTable = Boolean(targetRoot.querySelector("table"));
  const hasCode = Boolean(targetRoot.querySelector("pre"));
  targetRoot.querySelectorAll("pre").forEach((pre) => {
    const firstLine = (pre.textContent || "")
      .trim()
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    pre.replaceWith(doc.createTextNode(firstLine ? ` \`${firstLine.slice(0, 48)}\` ` : " "));
  });

  // Insert spaces around block boundaries so adjacent paragraphs don't glue together
  targetRoot.querySelectorAll("p, br, li, div, h1, h2, h3, h4, blockquote, tr").forEach((b) => {
    b.appendChild(doc.createTextNode(" "));
  });

  const cleanText = (targetRoot.textContent || "").replace(/\s+/g, " ").trim();
  const tags = [...mediaTags].map(label => "[" + label + "]");
  if (hasPoll) tags.push("[投票]");
  if (hasCode) tags.push("[代码块]");
  if (hasTable) tags.push("[表格]");
  if (imageCount > 1) tags.push(`[${imageCount}张图片]`);
  else if (imageCount === 1 && !cleanText) tags.push("[图片]");

  const prefix = tags.length > 0 ? `${tags.join(" ")} ` : "";
  const combined = `${prefix}${cleanText}`.trim();
  const snippet = combined.slice(0, 240);
  const isLongOrRich =
    cleanText.length > 108 || mediaTags.size > 0 || imageCount > 0 || hasCode || hasPoll || hasTable;

  const meta: PostReplyPreviewMeta = {
    snippet,
    hasCode,
    hasPoll,
    hasTable,
    imageCount,
    firstImageUrl,
    firstImageFullUrl,
    isLongOrRich,
    leadingQuotedFloor,
    leadingQuotedTopicId,
  };

  if (replyPreviewCache.size >= MAX_REPLY_PREVIEW_CACHE) {
    const oldest = replyPreviewCache.keys().next().value;
    if (oldest) replyPreviewCache.delete(oldest);
  }
  replyPreviewCache.set(cacheKey, meta);
  return meta;
}

/** Normalize protocol-relative or accidentally double-prefixed linux.do hrefs */
function normalizeInternalForumUrl(rawHref: string): URL | null {
  try {
    let clean = (rawHref || "").trim();
    if (!clean) return null;
    if (clean.startsWith("//")) {
      clean = `https:${clean}`;
    } else if (/^https?:\/\/linux\.do\/\/linux\.do\//i.test(clean)) {
      clean = clean.replace(/^https?:\/\/linux\.do\/\/linux\.do\//i, "https://linux.do/");
    }
    const u = new URL(clean, "https://linux.do");
    const host = u.hostname.toLowerCase();
    if (host !== "linux.do" && host !== "www.linux.do") return null;
    return u;
  } catch {
    return null;
  }
}

/** Parse internal linux.do topic links like https://linux.do/t/slug/12345/6, //linux.do/t/topic/12345, /t/12345/6 */
export function parseInternalTopicLink(href: string): { topicId: number; postNumber?: number } | null {
  const u = normalizeInternalForumUrl(href);
  if (!u) return null;
  const pathname = u.pathname.replace(/\/{2,}/g, "/");
  // Match bare numeric `/t/{topicId}` or `/t/{topicId}/{postNumber}` FIRST so greedy slug never swallows `topicId`!
  const m =
    pathname.match(/^\/t\/(\d+)(?:\/(\d+))?\/?$/) ||
    pathname.match(/^\/t\/[^/]+\/(\d+)(?:\/(\d+))?\/?$/);
  if (!m) return null;
  const topicId = Number(m[1]);
  if (!topicId || topicId <= 0) return null;
  let postNumber = m[2] ? Number(m[2]) : undefined;
  if (!postNumber && u.hash) {
    const hm = u.hash.match(/^#post_(\d+)$/i);
    if (hm) postNumber = Number(hm[1]);
  }
  return { topicId, postNumber };
}

export type InternalForumLinkTarget =
  | { kind: "topic"; topicId: number; postNumber?: number }
  | { kind: "post"; postId: number }
  | { kind: "user"; username: string }
  | { kind: "category"; categoryId?: number; slug?: string }
  | { kind: "tag"; tag: string };

/** Parse all natively supported internal linux.do links so topics, posts, profiles, categories, and tags stay inside Lindo PC */
export function parseInternalForumLink(
  href: string,
  anchorEl?: HTMLAnchorElement | null
): InternalForumLinkTarget | null {
  const topicHit = parseInternalTopicLink(href);
  if (topicHit) {
    return { kind: "topic", topicId: topicHit.topicId, postNumber: topicHit.postNumber };
  }

  // Discourse `<a class="hashtag-cooked" data-type="category|tag" data-id="..." data-slug="...">`
  if (anchorEl?.classList.contains("hashtag-cooked")) {
    const hType = (anchorEl.getAttribute("data-type") || "").toLowerCase();
    const hSlug = (anchorEl.getAttribute("data-slug") || "").trim();
    const hId = Number(anchorEl.getAttribute("data-id") || 0);
    if (hType === "category" && (hId > 0 || hSlug)) {
      return { kind: "category", categoryId: hId > 0 ? hId : undefined, slug: hSlug || undefined };
    }
    if (hType === "tag" && hSlug) {
      return { kind: "tag", tag: hSlug };
    }
  }

  const u = normalizeInternalForumUrl(href);
  if (!u) return null;
  const pathname = u.pathname.replace(/\/{2,}/g, "/");

  // Discourse post permalink `/p/{postId}`
  const pm = pathname.match(/^\/p\/(\d+)(?:\/)?$/i);
  if (pm && Number(pm[1]) > 0) {
    return { kind: "post", postId: Number(pm[1]) };
  }

  // User profile `/u/{username}` or `/users/{username}`
  const um = pathname.match(/^\/(?:u|users)\/([^/?#]+)(?:\/summary|\/activity)?\/?$/i);
  if (um && um[1] && um[1].toLowerCase() !== "account-created") {
    return { kind: "user", username: decodeURIComponent(um[1]) };
  }

  // Category `/c/{slug}/{id}` or `/c/{parent}/{sub}/{id}` or `/c/{slug}`
  const cm = pathname.match(/^\/c\/(.+?)\/?$/i);
  if (cm && cm[1]) {
    const segs = cm[1].split("/").filter(Boolean);
    const lastSeg = segs[segs.length - 1] || "";
    if (/^\d+$/.test(lastSeg)) {
      const prevSlug = segs.length >= 2 ? decodeURIComponent(segs[segs.length - 2]) : undefined;
      return { kind: "category", categoryId: Number(lastSeg), slug: prevSlug };
    }
    if (segs.length >= 1) {
      return { kind: "category", slug: decodeURIComponent(lastSeg) };
    }
  }

  // Tag `/tag/{slug}` or `/tags/{slug}` or `/tags/c/.../{slug}`
  const tm = pathname.match(/^\/tags?(?:\/c\/[^/]+(?:\/[^/]+)*)?\/([^/?#]+)\/?$/i);
  if (tm && tm[1] && !/^(intersection|latest|top|new)$/i.test(tm[1])) {
    return { kind: "tag", tag: decodeURIComponent(tm[1]) };
  }

  return null;
}

/* ==================== 外链安全风险分级与白名单记忆（对齐官方 Web Theme #128） ==================== */

export type ExternalUrlSafetyTier =
  | "INTERNAL"
  | "TRUSTED"
  | "STANDARD"
  | "RISKY"
  | "BLOCKED";

export interface ExternalUrlAssessment {
  tier: ExternalUrlSafetyTier;
  normalizedUrl: string;
  hostname: string;
  canRememberHost: boolean;
  riskReason?: string;
}

const TRUSTED_EXT_HOSTS_STORAGE_KEY = "lindo.trusted_external_hosts.v1";

const SHORT_LINK_DOMAINS = new Set([
  "bit.ly",
  "t.cn",
  "tinyurl.com",
  "dwz.cn",
  "url.cn",
  "is.gd",
  "cutt.ly",
  "rb.gy",
  "reurl.cc",
  "suo.im",
  "shorturl.at",
  "goo.gl",
  "ow.ly",
  "v.gd",
  "tiny.cc",
  "t.co",
  "b23.tv",
]);

const TYPOSQUAT_BLOCKED_DOMAINS = new Set([
  "linuxdo.com",
  "linux-do.com",
  "linuxdo.org",
  "linux-do.org",
  "linuxdo.net",
  "linux-do.net",
  "1inux.do",
  "llnux.do",
  "Iinux.do".toLowerCase(),
  "linux.d0",
]);

export function getTrustedExternalHosts(): Set<string> {
  try {
    const raw = localStorage.getItem(TRUSTED_EXT_HOSTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .map((s) => String(s || "").trim().toLowerCase())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

export function isTrustedExternalHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (!clean) return false;
  return getTrustedExternalHosts().has(clean);
}

export function rememberTrustedExternalHost(hostname: string): void {
  const clean = hostname.trim().toLowerCase();
  if (!clean || SHORT_LINK_DOMAINS.has(clean)) return;
  try {
    const set = getTrustedExternalHosts();
    set.add(clean);
    localStorage.setItem(
      TRUSTED_EXT_HOSTS_STORAGE_KEY,
      JSON.stringify(Array.from(set).slice(-200))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function classifyExternalUrl(
  rawUrl: string,
  anchorDisplayText?: string | null
): ExternalUrlAssessment {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) {
    return {
      tier: "BLOCKED",
      normalizedUrl: "",
      hostname: "",
      canRememberHost: false,
      riskReason: "无效的空链接",
    };
  }

  if (/^(javascript|vbscript|data|file|blob):/i.test(trimmed)) {
    return {
      tier: "BLOCKED",
      normalizedUrl: trimmed,
      hostname: "",
      canRememberHost: false,
      riskReason: "已拦截不安全的脚本或本地协议链接",
    };
  }

  if (/^mailto:/i.test(trimmed)) {
    return {
      tier: "INTERNAL",
      normalizedUrl: trimmed,
      hostname: "mailto",
      canRememberHost: false,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://linux.do");
  } catch {
    return {
      tier: "BLOCKED",
      normalizedUrl: trimmed,
      hostname: "",
      canRememberHost: false,
      riskReason: "链接地址格式异常，无法安全解析",
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    return {
      tier: "BLOCKED",
      normalizedUrl: parsed.href,
      hostname: parsed.hostname.toLowerCase(),
      canRememberHost: false,
      riskReason: `不支持打开非网页协议 (${protocol.replace(":", "")})`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isOfficialInternal =
    host === "linux.do" ||
    host.endsWith(".linux.do") ||
    host === "ldstatic.com" ||
    host.endsWith(".ldstatic.com");

  if (isOfficialInternal) {
    return {
      tier: "INTERNAL",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
    };
  }

  const bareHost = host.replace(/^www\./, "");
  if (TYPOSQUAT_BLOCKED_DOMAINS.has(host) || TYPOSQUAT_BLOCKED_DOMAINS.has(bareHost)) {
    return {
      tier: "BLOCKED",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
      riskReason: "检测到疑似仿冒 LINUX DO 社区的混淆域名，已为您拦截访问",
    };
  }

  // Disguised anchor text check: e.g. `[https://github.com/foo](https://phishing.xyz)`
  const cleanAnchor = (anchorDisplayText || "").trim();
  const anchorUrlMatch = cleanAnchor.match(/^https?:\/\/([a-z0-9.-]+)(?:[/:?#]|$)/i);
  if (anchorUrlMatch) {
    const shownHost = anchorUrlMatch[1].toLowerCase().replace(/^www\./, "");
    if (shownHost && shownHost !== bareHost && !bareHost.endsWith(`.${shownHost}`)) {
      return {
        tier: "RISKY",
        normalizedUrl: parsed.href,
        hostname: host,
        canRememberHost: false,
        riskReason: `链接文字显示为 ${shownHost}，但实际指向 ${host}，请警惕伪装钓鱼链接`,
      };
    }
  }

  if (SHORT_LINK_DOMAINS.has(host) || SHORT_LINK_DOMAINS.has(bareHost)) {
    return {
      tier: "RISKY",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
      riskReason: "短链接跳转服务隐藏了最终目标站点，打开前请确认发帖人可信",
    };
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) {
    return {
      tier: "RISKY",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
      riskReason: "该链接直接指向裸 IP 地址而非经过认证的域名，请注意甄别",
    };
  }

  if (host.includes("xn--")) {
    return {
      tier: "RISKY",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
      riskReason: "检测到国际化编码域名 (Punycode)，请核对域名拼写以防同形异义字符仿冒",
    };
  }

  if (protocol === "http:") {
    return {
      tier: "RISKY",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: false,
      riskReason: "该链接使用未加密的 HTTP 协议，请勿在目标页面输入任何账号或密码",
    };
  }

  if (isTrustedExternalHost(host)) {
    return {
      tier: "TRUSTED",
      normalizedUrl: parsed.href,
      hostname: host,
      canRememberHost: true,
    };
  }

  return {
    tier: "STANDARD",
    normalizedUrl: parsed.href,
    hostname: host,
    canRememberHost: true,
  };
}

/** Pangu spacing optimizer for CJK + ASCII/numbers (preserving fenced code, inline code, links & @mentions) */
export function optimizePanguSpacing(input: string): string {
  if (!input.trim()) return input;
  const placeholders: string[] = [];
  const mask = (s: string) =>
    s.replace(/```[\s\S]*?```|`[^`\n]+`|!\[[^\]]*\]\([^)]*\)|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|@[\w-]+/g, (m) => {
      const idx = placeholders.push(m) - 1;
      return `\uE000${idx}\uE001`;
    });

  let masked = mask(input);
  masked = masked
    .replace(/([\u4e00-\u9fff\u3040-\u30ff])([A-Za-z0-9])/g, "$1 $2")
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff\u3040-\u30ff])/g, "$1 $2");

  return masked.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? "");
}
