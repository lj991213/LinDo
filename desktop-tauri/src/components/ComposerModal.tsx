import { pastedFeature } from "../lib/guestAndLinks";
import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MentionSuggestions } from "./MentionSuggestions";
import { ForumComposerTools } from "./ForumComposerTools";
import { expandForumTemplate } from "../lib/composerTemplates";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isImeComposingEvent, matchesShortcutCode, matchesShortcutKey } from "../lib/imeGuard";
import { useImeSearchInput } from "../lib/imeSearch";
import { setModalMotionPaused } from "../lib/scrollActivity";
import {
  LinDoIcons,
  resolveOfficialCategoryVisual,
  resolveOfficialTagVisual,
} from "./LinDoIcons";
import type {
  CategoryMeta,
  CloudDraftItem,
  ComposerLaunchRequest,
  CustomEmojiItem,
  LocalDraftRecord,
  MentionUserCandidate,
  PostItemModel,
  TagChoiceOption,
  TagChoiceResult,
  UserProfile,
} from "../lib/types";
import {
  type CommunitySearchHit,
  deleteCloudDraft,
  deleteLocalDraftInRust,
  fetchCategoryAllowedTags,
  fetchPostRawMarkdown,
  recordForumTemplateUse,
  fetchRecentTopicsForLinkPicker,
  fetchSingleCloudDraft,
  fetchSiteCustomEmojis,
  fetchTopicDetail,
  getCachedTopicDetail,
  hasViewerParticipatedInTopic,
  isLotteryTopicTags,
  lookupUploadShortUrls,
  publishReply,
  publishTopic,
  saveCloudDraft,
  saveLocalDraftInRust,
  searchTopicsForLinkPicker,
  searchUsersForMention,
  SiteError,
  updateExistingPost,
  updateTopicMetadata,
  uploadMediaToSite,
  cancelSiteUploadInRust,
} from "../lib/api";
import { forumRecoveryAction } from "../lib/verificationStatus";
import {
  buildUploadPlaceholder,
  extractSyncClipboardFiles,
  fileToPreparedUpload,
  formatUploadedMarkdown,
  handleComposerTextareaPaste,
  hasUnfinishedUploadPlaceholder,
  isImageMimeOrName,
  prepareDroppedPaths,
  stripUploadPlaceholders,
  type PreparedUploadFile,
} from "../lib/composerMedia";
import { optimizePanguSpacing, prepareCookedHtml } from "../lib/cooked";
import { renderDiscourseMarkdownPreview } from "../lib/markdownPreview";
import { getCachedUploadShortUrl, observeCookedForumImages, useForumImageSrc } from "../lib/forumMedia";
import { observeCookedRichContent } from "../lib/richDecorators";
import { formatCompactCount, resolveCategoryVisual, resolveForumAssetUrl } from "../lib/palette";
import { AvatarWithFlair, ConfirmDialog, isValidSearchQuery } from "./SecondaryScreens";

interface ComposerModalProps {
  request: ComposerLaunchRequest;
  categories: CategoryMeta[];
  currentUser?: UserProfile | null;
  savedDraft?: LocalDraftRecord;
  localDraftKey?: string;
  presentation?: "modal" | "drawer";
  onTogglePresentation?: () => void;
  appendQuote?: { text: string; nonce: number } | null;
  exitGuardRef?: React.MutableRefObject<((proceed: () => void) => void) | null>;
  onClose: () => void;
  onTopicEdited: (topicId: number, changes: { title?: string; categoryId?: number; tags?: string[] }) => void;
  onPublished: (result: {
    topicId?: number;
    post?: PostItemModel | null;
    pendingReview?: boolean;
  }) => void;
  lastVerifiedAtMs?: number | null;
  onTriggerVerify: () => void;
}

function normalizeDraftText(text: string): string {
  return (text || "").replace(/\r\n?/g, "\n").trim();
}

function normalizeDraftTagsKey(tags: string[]): string {
  return [...tags]
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(",");
}

function matchesCloudDraft(remote: CloudDraftItem, request: ComposerLaunchRequest, value: Pick<LocalDraftRecord, "raw" | "title" | "tags" | "categoryId">) {
  if (remote.action !== request.action || normalizeDraftText(value.raw) !== normalizeDraftText(remote.raw)) return false;
  if (request.action === "REPLY") return (remote.replyToPostNumber ?? null) === (request.replyToPostNumber ?? null);
  return normalizeDraftText(value.title) === normalizeDraftText(remote.title) &&
    (remote.categoryId == null || remote.categoryId <= 0 || remote.categoryId === value.categoryId) &&
    normalizeDraftTagsKey(remote.tags) === normalizeDraftTagsKey(value.tags);
}

const DEFAULT_SHEET_HEIGHT_RATIO = 0.76;
const MIN_SHEET_HEIGHT_RATIO = 0.45;
const MAX_SHEET_HEIGHT_RATIO = 0.94;
const SHEET_HEIGHT_STORAGE_KEY = "lindo_composer_sheet_ratio";
const COMPOSER_VIEW_MODE_STORAGE_KEY = "lindo_composer_view_mode";
const RECENT_MENTIONS_STORAGE_KEY = "lindo.recent_mentions.v1";

function loadRecentMentionCandidates(): MentionUserCandidate[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(RECENT_MENTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((u): u is MentionUserCandidate => Boolean(u && typeof u.username === "string" && u.username.trim()))
      .slice(0, 8);
  } catch {
    return [];
  }
}

function rememberRecentMentionCandidate(user: MentionUserCandidate): void {
  if (!user.username.trim()) return;
  try {
    if (typeof localStorage === "undefined") return;
    const prev = loadRecentMentionCandidates().filter(
      (u) => u.username.toLowerCase() !== user.username.toLowerCase()
    );
    const next = [
      {
        username: user.username,
        name: user.name,
        avatarTemplate: user.avatarTemplate || "",
        isGroup: Boolean(user.isGroup),
      },
      ...prev,
    ].slice(0, 8);
    localStorage.setItem(RECENT_MENTIONS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

const QUICK_EMOJIS = [
  "😀", "😂", "🤣", "😊", "😍", "🤔", "😎", "🥳",
  "👍", "👏", "🙏", "🎉", "🔥", "❤️", "🚀", "💯",
  "😭", "😅", "🫡", "🤝", "✨", "💡", "⚠️", "✅",
  "🎉", "🙌", "💪", "🎯", "🧠", "⚡", "🐳", "🐧",
];

const SITE_SHORTCODE_EMOJIS: Array<{ code: string; label: string }> = [
  { code: ":tieba_087:", label: "滑稽赞" },
  { code: ":distorted_face:", label: "融化" },
  { code: ":tada:", label: "庆祝" },
  { code: ":rocket:", label: "火箭" },
  { code: ":fire:", label: "火热" },
  { code: ":eyes:", label: "围观" },
  { code: ":thinking:", label: "思考" },
  { code: ":saluting_face:", label: "致敬" },
  { code: ":partying_face:", label: "撒花" },
  { code: ":100:", label: "满分" },
  { code: ":heart:", label: "爱心" },
  { code: ":pray:", label: "感谢" },
];

export const COMPOSER_CODE_LANGUAGES = [
  "bash",
  "python",
  "typescript",
  "javascript",
  "rust",
  "kotlin",
  "java",
  "go",
  "cpp",
  "sql",
  "json",
  "yaml",
  "html",
  "css",
  "dockerfile",
  "diff",
] as const;

export const COMPOSER_CALLOUT_KINDS: Array<{
  kind: "note" | "tip" | "info" | "warning" | "danger";
  label: string;
  color: string;
}> = [
  { kind: "note", label: "笔记", color: "#3B82F6" },
  { kind: "tip", label: "技巧", color: "#10B981" },
  { kind: "info", label: "信息", color: "#0EA5E9" },
  { kind: "warning", label: "警告", color: "#F59E0B" },
  { kind: "danger", label: "危险", color: "#EF4444" },
];

export function buildMarkdownTableSnippet(rows: number, cols: number): string {
  const safeCols = Math.max(2, Math.min(6, cols));
  const safeRows = Math.max(2, Math.min(8, rows));
  const headers = Array.from({ length: safeCols }, (_, i) => `列 ${i + 1}`);
  const sep = Array.from({ length: safeCols }, () => "---");
  const bodyLines = Array.from({ length: safeRows - 1 }, (_, r) =>
    `| ${Array.from({ length: safeCols }, (_c, c) => `行${r + 1}列${c + 1}`).join(" | ")} |`
  );
  return `| ${headers.join(" | ")} |\n| ${sep.join(" | ")} |\n${bodyLines.join("\n")}`;
}

export function buildDiscoursePollSnippet(params: {
  type: "regular" | "multiple" | "number";
  results: "always" | "on_vote" | "on_close";
  publicVoters: boolean;
  options: string[];
  min?: number;
  max?: number;
}): string {
  const attrs: string[] = [
    `type=${params.type}`,
    `results=${params.results}`,
    `public=${params.publicVoters ? "true" : "false"}`,
    "chartType=bar",
  ];
  if (params.type === "multiple") {
    const cleanOpts = params.options.map((o) => o.trim()).filter(Boolean);
    const minVal = Math.max(1, params.min ?? 1);
    const maxVal = Math.max(minVal, Math.min(cleanOpts.length || 2, params.max ?? Math.max(2, cleanOpts.length)));
    attrs.push(`min=${minVal}`, `max=${maxVal}`);
  } else if (params.type === "number") {
    const minVal = params.min ?? 1;
    const maxVal = Math.max(minVal + 1, params.max ?? 10);
    attrs.push(`min=${minVal}`, `max=${maxVal}`, "step=1");
  }
  const openTag = `[poll ${attrs.join(" ")}]`;
  if (params.type === "number") {
    return `${openTag}\n[/poll]`;
  }
  const lines = params.options
    .map((o) => o.trim())
    .filter(Boolean)
    .map((o) => `* ${o}`);
  const finalLines = lines.length >= 2 ? lines : ["* 选项一", "* 选项二"];
  return `${openTag}\n${finalLines.join("\n")}\n[/poll]`;
}

const MIN_TITLE_LEN = 5;
const MIN_BODY_LEN = 5;
const MAX_TAGS = 5;
export const COMPOSER_PREVIEW_DEBOUNCE_MS = 240;
export const COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS = 450;
export const COMPOSER_UPLOAD_LOOKUP_SETTLE_MS = 100;
export const INLINE_TRIGGER_LOOKBACK_CHARS = 64;

export function computeComposerPreviewDebounceMs(textLength: number): number {
  if (textLength > 10_000) return 440;
  if (textLength > 2_500) return 340;
  return COMPOSER_PREVIEW_DEBOUNCE_MS;
}

const RE_WHITESPACE_CHAR = /\s/;
const RE_MENTION_PREV_BLOCK = /[A-Za-z0-9._%+-@＠]/;
const RE_MENTION_TERMINATOR = /[\s@＠,，。！？!?；;：:、()（）【】[\]「」『』"'<>`]/;
const RE_EMOJI_PREV_ALLOW = /[\s(（【]/;
const RE_EMOJI_QUERY = /^[a-z0-9_+-]{2,20}$/i;

function isTrimWhitespace(ch: string, code: number): boolean {
  if (code <= 32) return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
  if (code < 160) return false;
  return RE_WHITESPACE_CHAR.test(ch);
}

/** Zero-allocation code-point count over trimmed text (matches `Array.from(text.trim()).length`). */
export function countTrimmedCodePoints(text: string): number {
  let start = 0;
  let end = text.length;
  while (start < end && isTrimWhitespace(text[start], text.charCodeAt(start))) start += 1;
  while (end > start && isTrimWhitespace(text[end - 1], text.charCodeAt(end - 1))) end -= 1;
  let count = 0;
  for (let i = start; i < end; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

/** O(minCount) trimmed remaining code-point check; stops scanning as soon as `minCount` is reached. */
export function remainingTrimmedCodePoints(text: string, minCount: number): number {
  let start = 0;
  let end = text.length;
  while (start < end && isTrimWhitespace(text[start], text.charCodeAt(start))) start += 1;
  while (end > start && isTrimWhitespace(text[end - 1], text.charCodeAt(end - 1))) end -= 1;
  if (start === end) return minCount;
  // Fast path: every UTF-16 code point takes at most 2 code units
  if (end - start >= minCount * 2) return 0;
  let count = 0;
  for (let i = start; i < end && count < minCount; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return Math.max(0, minCount - count);
}

export type InlineTriggerMatch =
  | { kind: "MENTION"; query: string; startIdx: number; endIdx: number }
  | { kind: "EMOJI"; query: string; startIdx: number; endIdx: number }
  | null;

/**
 * O(1) bounded-window trigger detector for inline `@mention` and `:emoji:` suggestions.
 * Slices at most `INLINE_TRIGGER_LOOKBACK_CHARS` before the caret and short-circuits immediately
 * when no trigger glyph (`@`, `＠`, `:`) exists near the cursor.
 */
export function detectInlineComposerTrigger(val: string, caret: number): InlineTriggerMatch {
  const safeCaret = Math.max(0, Math.min(caret, val.length));
  if (safeCaret === 0) return null;
  const windowStart = Math.max(0, safeCaret - INLINE_TRIGGER_LOOKBACK_CHARS);
  const tail = val.slice(windowStart, safeCaret);

  const lastAt = Math.max(tail.lastIndexOf("@"), tail.lastIndexOf("＠"));
  if (lastAt >= 0 && tail.length - lastAt <= 25) {
    const boundaryOk =
      (lastAt === 0 && windowStart === 0) ||
      (lastAt > 0 && !RE_MENTION_PREV_BLOCK.test(tail[lastAt - 1]));
    if (boundaryOk) {
      const query = tail.slice(lastAt + 1);
      if (!RE_MENTION_TERMINATOR.test(query)) {
        return {
          kind: "MENTION",
          query,
          startIdx: windowStart + lastAt,
          endIdx: safeCaret,
        };
      }
    }
  }

  const lastColon = tail.lastIndexOf(":");
  if (lastColon >= 0) {
    const qLen = tail.length - lastColon - 1;
    if (qLen >= 2 && qLen <= 20) {
      const boundaryOk =
        (lastColon === 0 && windowStart === 0) ||
        (lastColon > 0 && RE_EMOJI_PREV_ALLOW.test(tail[lastColon - 1]));
      if (boundaryOk) {
        const q = tail.slice(lastColon + 1);
        if (RE_EMOJI_QUERY.test(q)) {
          return {
            kind: "EMOJI",
            query: q.toLowerCase(),
            startIdx: windowStart + lastColon,
            endIdx: safeCaret,
          };
        }
      }
    }
  }

  return null;
}

const PREVIEW_NODE_SIG_SYMBOL = Symbol.for("lindo.previewNodeSig");

function getStoredPreviewSignature(node: Node): string | undefined {
  return (node as unknown as Record<symbol, string | undefined>)[PREVIEW_NODE_SIG_SYMBOL];
}

function setStoredPreviewSignature(node: Node, sig: string): void {
  (node as unknown as Record<symbol, string | undefined>)[PREVIEW_NODE_SIG_SYMBOL] = sig;
}

export function transferPreviewNodeSignature(from: Node, to: Node): void {
  const sig = getStoredPreviewSignature(from);
  if (sig !== undefined) {
    setStoredPreviewSignature(to, sig);
  }
}

function getPreviewNodeHtmlSignature(node: Node): string {
  if (node.nodeType === Node.ELEMENT_NODE) {
    return (node as Element).outerHTML;
  }
  return `#text:${node.nodeValue ?? ""}`;
}

/**
 * Incrementally reconciles top-level children of the `.lindo-cooked` preview root using prefix/suffix
 * matching keyed by pre-decorated HTML signatures. Untouched paragraphs, decoded `<img>` elements,
 * highlighted `<pre><code>` blocks, KaTeX math, and Mermaid diagrams stay mounted with zero flicker.
 */
export function reconcileCookedPreviewChildren(container: HTMLElement, nextHtml: string): void {
  const tpl = document.createElement("template");
  tpl.innerHTML = nextHtml;
  const nextNodes = Array.from(tpl.content.childNodes);
  const nextSigs = nextNodes.map(getPreviewNodeHtmlSignature);

  const curNodes = Array.from(container.childNodes);
  const curSigs = curNodes.map((n) => getStoredPreviewSignature(n) ?? getPreviewNodeHtmlSignature(n));

  if (curNodes.length === nextNodes.length && curSigs.every((sig, i) => sig === nextSigs[i])) {
    return;
  }

  let prefix = 0;
  const minLen = Math.min(curNodes.length, nextNodes.length);
  while (prefix < minLen && curSigs[prefix] === nextSigs[prefix]) {
    prefix += 1;
  }

  let curEnd = curNodes.length - 1;
  let nextEnd = nextNodes.length - 1;
  while (curEnd >= prefix && nextEnd >= prefix && curSigs[curEnd] === nextSigs[nextEnd]) {
    curEnd -= 1;
    nextEnd -= 1;
  }

  for (let i = curEnd; i >= prefix; i -= 1) {
    container.removeChild(curNodes[i]);
  }

  const anchor = curEnd + 1 < curNodes.length ? curNodes[curEnd + 1] : null;
  const frag = document.createDocumentFragment();
  for (let i = prefix; i <= nextEnd; i += 1) {
    const node = nextNodes[i];
    setStoredPreviewSignature(node, nextSigs[i]);
    frag.appendChild(node);
  }
  container.insertBefore(frag, anchor);
}

const ComposerPreviewPane = React.memo<{
  previewHtml: string;
  viewMode: "SPLIT" | "PREVIEW";
  isDrawer: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
}>(function ComposerPreviewPane({ previewHtml, viewMode, isDrawer, containerRef }) {
  const cookedRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const cookedEl = cookedRef.current;
    if (!cookedEl || !previewHtml) return;
    reconcileCookedPreviewChildren(cookedEl, previewHtml);
  }, [previewHtml]);

  useEffect(() => {
    if (!previewHtml) return;
    const cleanupImgs = observeCookedForumImages(containerRef.current);
    const cleanupRich = observeCookedRichContent(containerRef.current);
    return () => {
      cleanupImgs();
      cleanupRich();
    };
  }, [previewHtml, containerRef]);

  return (
    <div
      ref={containerRef}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        const spoiled = target.closest<HTMLElement>(".spoiled");
        if (spoiled) {
          spoiled.classList.toggle("revealed");
          return;
        }
        if (target.closest("a")) {
          e.preventDefault();
        }
      }}
      className={`lindo-scroll h-full ${
        viewMode === "SPLIT" ? "w-1/2" : "w-full"
      } ${isDrawer ? "px-4 py-3 pb-10" : "px-6 py-5 pb-20"}`}
      style={
        viewMode === "SPLIT"
          ? {
              backgroundColor: "color-mix(in srgb, var(--subtle-surface) 38%, transparent)",
              contain: "layout style paint",
            }
          : { contain: "layout style paint" }
      }
    >
      {previewHtml ? (
        <div ref={cookedRef} className="lindo-cooked" />
      ) : (
        <p className="text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
          {viewMode === "SPLIT"
            ? "右侧将实时渲染 Markdown 预览..."
            : "暂无内容可预览"}
        </p>
      )}
    </div>
  );
});

const COMPOSER_VIEW_MODES = [
  { key: "SOURCE", label: "编辑", icon: LinDoIcons.Edit },
  { key: "SPLIT", label: "分栏", icon: LinDoIcons.ColumnsSplit },
  { key: "PREVIEW", label: "预览", icon: LinDoIcons.Eye },
] as const;

type ComposerPickerKind =
  | "NONE"
  | "CATEGORY"
  | "TAG"
  | "EMOJI"
  | "MENTION"
  | "LINK"
  | "HEADING"
  | "CODE"
  | "CALLOUT"
  | "TABLE"
  | "POLL"
  | "MORE"
  | "FORUM_TEMPLATE"
  | "FORUM_DATE";

const ComposerHeader = React.memo<{
  isDrawer: boolean;
  headerTitle: string;
  drawerSubtitle: string;
  thumbnail?: string;
  showDrawerAvatar: boolean;
  effectiveReplyUsername: string;
  effectiveAvatarTemplate: string;
  effectiveAnimatedAvatar: string | null;
  viewMode: "SOURCE" | "SPLIT" | "PREVIEW";
  sheetHeightRatio: number;
  submitting: boolean;
  publishDisabled: boolean;
  publishTitle: string;
  publishAriaBusy: boolean;
  actionLabel: string;
  requestAction: ComposerLaunchRequest["action"];
  onCloseClick: () => void;
  onSelectViewMode: (mode: "SOURCE" | "SPLIT" | "PREVIEW") => void;
  onToggleSheetExpanded: () => void;
  onTogglePresentation?: () => void;
  onPublishClick: () => void;
}>(function ComposerHeader({
  isDrawer,
  headerTitle,
  drawerSubtitle,
  thumbnail,
  showDrawerAvatar,
  effectiveReplyUsername,
  effectiveAvatarTemplate,
  effectiveAnimatedAvatar,
  viewMode,
  sheetHeightRatio,
  submitting,
  publishDisabled,
  publishTitle,
  publishAriaBusy,
  actionLabel,
  requestAction,
  onCloseClick,
  onSelectViewMode,
  onToggleSheetExpanded,
  onTogglePresentation,
  onPublishClick,
}) {
  return (
    <header
      className={`flex shrink-0 items-center justify-between gap-3 ${
        isDrawer ? "lindo-hairline-b h-[44px] px-4" : "h-[50px] px-5"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        {!isDrawer && (
          <button
            type="button"
            onClick={onCloseClick}
            disabled={submitting}
            title="关闭"
            className="lindo-interactive flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Close size={16} />
          </button>
        )}
        {showDrawerAvatar && (
          <AvatarWithFlair
            username={effectiveReplyUsername}
            avatarTemplate={effectiveAvatarTemplate}
            animatedAvatar={effectiveAnimatedAvatar}
            sizePx={18}
            className="shrink-0"
          />
        )}
        <span
          className={`truncate font-semibold ${isDrawer ? "text-[14px]" : "text-[15px]"}`}
          style={{ color: "var(--ink-primary)" }}
        >
          {headerTitle}
        </span>
        {isDrawer && thumbnail && <img src={thumbnail} className="size-7 shrink-0 rounded object-cover object-top" alt="原楼缩略图" />}
        {isDrawer && drawerSubtitle && (
          <span
            className="hidden sm:inline-block max-w-[260px] truncate text-[12px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            · {drawerSubtitle}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <div
          className="flex items-center rounded-lg p-0.5 text-[12px]"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          {COMPOSER_VIEW_MODES.map((mode) => {
            const active = viewMode === mode.key;
            return (
              <button
                key={mode.key}
                type="button"
                onClick={() => onSelectViewMode(mode.key)}
                title={mode.label}
                aria-label={mode.label}
                aria-pressed={active}
                className="flex h-7 w-8 items-center justify-center rounded-md transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--card-surface)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                <mode.icon size={16} aria-hidden="true" />
              </button>
            );
          })}
        </div>

        {!isDrawer && (
          <button
            type="button"
            onClick={onToggleSheetExpanded}
            title={sheetHeightRatio >= 0.88 ? "恢复 3/4 屏高度" : "展开至大屏编辑"}
            aria-label={sheetHeightRatio >= 0.88 ? "恢复 3/4 屏高度" : "展开至大屏编辑"}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            {sheetHeightRatio >= 0.88 ? <LinDoIcons.Minimize size={15} /> : <LinDoIcons.Maximize size={15} />}
          </button>
        )}

        {onTogglePresentation && (
          <button
            type="button"
            onClick={onTogglePresentation}
            title={isDrawer ? "展开为居中弹窗" : "停靠为底部半屏抽屉"}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            {isDrawer ? <LinDoIcons.Maximize size={15} /> : <LinDoIcons.Minimize size={15} />}
          </button>
        )}

        {isDrawer && (
          <button
            type="button"
            onClick={onCloseClick}
            disabled={submitting}
            title="收起并保留草稿"
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Close size={15} />
          </button>
        )}

        <button
          type="button"
          disabled={publishDisabled}
          onClick={onPublishClick}
          title={publishTitle}
          aria-label={submitting ? "提交中" : actionLabel}
          aria-busy={publishAriaBusy}
          className="ml-0.5 flex h-8 w-8 items-center justify-center rounded-full transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-45"
          style={{
            backgroundColor: "var(--publish-btn-bg)",
            color: "var(--publish-btn-fg)",
          }}
        >
          {submitting ? (
            <LinDoIcons.Refresh size={16} className="motion-safe:animate-spin" aria-hidden="true" />
          ) : requestAction === "EDIT" ? (
            <LinDoIcons.Check size={17} aria-hidden="true" />
          ) : (
            <LinDoIcons.Send size={16} aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
});

const ComposerReplyContext = React.memo<{
  action: ComposerLaunchRequest["action"];
  replyToPostNumber?: number;
  replyToSnippet?: string;
  thumbnail?: string;
  effectiveTopicTitle: string;
  effectiveReplyUsername: string;
  effectiveReplyDisplayName?: string;
  effectiveAvatarTemplate: string;
  effectiveAnimatedAvatar: string | null;
  expanded: boolean;
  onToggleExpand: () => void;
}>(function ComposerReplyContext({
  action,
  replyToPostNumber,
  replyToSnippet,
  thumbnail,
  effectiveTopicTitle,
  effectiveReplyUsername,
  effectiveReplyDisplayName,
  effectiveAvatarTemplate,
  effectiveAnimatedAvatar,
  expanded,
  onToggleExpand,
}) {
  const isFloorReply = action === "REPLY" && Boolean(replyToPostNumber);
  const replyDisplay =
    effectiveReplyDisplayName?.trim() ||
    (effectiveReplyUsername ? `@${effectiveReplyUsername}` : "");
  const hasTargetAvatar = Boolean(effectiveReplyUsername);
  const quoteText = isFloorReply
    ? (replyToSnippet || "").trim() || (thumbnail ? "" : effectiveTopicTitle)
    : effectiveTopicTitle;
  const canExpandQuote = quoteText.length > 68;

  return (
    <div className="lindo-hairline-b shrink-0 px-5 pb-3 pt-0.5">
      <div
        role={canExpandQuote ? "button" : undefined}
        tabIndex={canExpandQuote ? 0 : undefined}
        onClick={() => {
          if (canExpandQuote) onToggleExpand();
        }}
        onKeyDown={(e) => {
          if (canExpandQuote && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        aria-expanded={canExpandQuote ? expanded : undefined}
        className={`relative rounded-r-lg px-3 py-2.5 transition-colors before:pointer-events-none before:absolute before:start-0 before:top-2.5 before:h-6 before:w-0.5 before:bg-[var(--brand-gold)] ${
          canExpandQuote ? "cursor-pointer" : ""
        }`}
        style={{
          backgroundColor: "var(--subtle-surface)",
        }}
      >
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-1.5">
            {hasTargetAvatar && (
              <AvatarWithFlair
                username={effectiveReplyUsername}
                avatarTemplate={effectiveAvatarTemplate}
                animatedAvatar={effectiveAnimatedAvatar}
                sizePx={19}
                className="shrink-0"
              />
            )}
            {isFloorReply && effectiveReplyUsername ? (
              <>
                <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
                  回复
                </span>
                <span
                  className="truncate font-semibold"
                  style={{ color: "var(--ink-primary)" }}
                >
                  {replyDisplay}
                </span>
                <span
                  className="shrink-0 tabular-nums"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  · #{replyToPostNumber} 楼
                </span>
              </>
            ) : (
              <>
                <span
                  className="shrink-0 font-medium"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {action === "EDIT" ? "所属话题" : "回复话题"}
                </span>
                {replyDisplay && (
                  <>
                    <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
                      ·
                    </span>
                    <span
                      className="truncate font-semibold"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      {replyDisplay}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
          {thumbnail && <img src={thumbnail} className="size-9 shrink-0 rounded-md object-cover object-top" alt="原楼缩略图" />}
          {canExpandQuote && (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 text-[11px]"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {expanded ? <LinDoIcons.ChevronUp size={13} /> : <LinDoIcons.ChevronDown size={13} />}
            </span>
          )}
        </div>
        {quoteText && (
          <p
            className={`mt-1.5 ${hasTargetAvatar ? "pl-[25px]" : ""} text-[12.5px] leading-[1.52] ${
              expanded ? "line-clamp-6" : "line-clamp-2"
            }`}
            style={{ color: "var(--ink-secondary)" }}
          >
            {quoteText}
          </p>
        )}
      </div>
    </div>
  );
});

const ComposerToolbar = React.memo<{
  isDrawer: boolean;
  isNonMac: boolean;
  activePicker: ComposerPickerKind;
  moreToolsOpen: boolean;
  uploading: boolean;
  activeUploadKind: "image" | "attachment" | null;
  uploadProgressLabel: string;
  showBodyError: boolean;
  bodyErrorMsg: string | null;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  attachmentInputRef: React.RefObject<HTMLInputElement | null>;
  onImageFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onAttachmentFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onTogglePicker: (picker: ComposerPickerKind) => void;
  onOpenLinkPicker: () => void;
  onInsertAroundSelection: (before: string, after?: string, placeholder?: string) => void;
  onPrefixSelectedLines: (prefix: string, placeholder: string) => void;
  onInsertBlockSnippet: (block: string, selectToken?: string) => void;
  onOptimizePangu: () => void;
  onToggleMoreTools: () => void;
}>(function ComposerToolbar({
  isDrawer,
  isNonMac,
  activePicker,
  moreToolsOpen,
  uploading,
  activeUploadKind,
  uploadProgressLabel,
  showBodyError,
  bodyErrorMsg,
  imageInputRef,
  attachmentInputRef,
  onImageFileChange,
  onAttachmentFileChange,
  onTogglePicker,
  onOpenLinkPicker,
  onInsertAroundSelection,
  onPrefixSelectedLines,
  onInsertBlockSnippet,
  onOptimizePangu,
  onToggleMoreTools,
}) {
  return (
    <div
      className={`flex min-w-0 shrink-0 flex-col transition-colors ${
        isDrawer ? "px-3.5 py-1" : "px-4 py-1.5"
      }`}
      style={{
        borderBottom: showBodyError
          ? "0.5px solid var(--error-border)"
          : "0.5px solid var(--hairline)",
      }}
    >
      <div role="group" aria-label="插入内容" className="lindo-composer-tools no-scrollbar">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*,.heic,.heif"
          multiple
          aria-label="选择图片文件"
          className="hidden"
          onChange={onImageFileChange}
        />
        <input
          ref={attachmentInputRef}
          type="file"
          multiple
          aria-label="选择附件文件"
          className="hidden"
          onChange={onAttachmentFileChange}
        />
        <button
          type="button"
          disabled={uploading}
          title="上传图片（仅支持图片格式，支持粘贴 / 拖拽）"
          aria-label="上传图片"
          onClick={() => imageInputRef.current?.click()}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color:
              uploading && activeUploadKind === "image"
                ? "var(--brand-gold)"
                : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.Image size={17.5} />
        </button>
        <button
          type="button"
          disabled={uploading}
          title="上传附件（文档、压缩包、音视频等，支持拖拽）"
          aria-label="上传附件"
          onClick={() => attachmentInputRef.current?.click()}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color:
              uploading && activeUploadKind === "attachment"
                ? "var(--brand-gold)"
                : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.FileUpload size={17.5} />
        </button>
        <button
          type="button"
          title="插入表情与社区热梗"
          onClick={() => onTogglePicker("EMOJI")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: activePicker === "EMOJI" ? "var(--brand-gold)" : "var(--ink-secondary)" }}
        >
          <LinDoIcons.Smile size={17.5} />
        </button>
        <button
          type="button"
          title="搜索并提及 @用户"
          onClick={() => onTogglePicker("MENTION")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color: activePicker === "MENTION" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.AtSign size={17.5} />
        </button>
        <button
          type="button"
          title={isNonMac ? "引用社区帖子或插入链接 (Ctrl+K)" : "引用社区帖子或插入链接 (⌘+K)"}
          onClick={onOpenLinkPicker}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: activePicker === "LINK" ? "var(--brand-gold)" : "var(--ink-secondary)" }}
        >
          <LinDoIcons.Link size={17.5} />
        </button>
        <button
          type="button"
          title="可视化插入表格 (行 × 列)"
          onClick={() => onTogglePicker("TABLE")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color: activePicker === "TABLE" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.Table size={17.5} />
        </button>
        <button
          type="button"
          title="可视化投票构造器"
          onClick={() => onTogglePicker("POLL")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color: activePicker === "POLL" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.BarChartPoll size={17.5} />
        </button>
        <button
          type="button"
          title="折叠详情"
          onClick={() =>
            onInsertBlockSnippet('[details="摘要"]\n详细内容\n[/details]', "摘要")
          }
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.ChevronDown size={16.5} />
        </button>
        <button
          type="button"
          title="剧透模糊"
          onClick={() => onInsertAroundSelection("[spoiler]", "[/spoiler]", "剧透内容")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.EyeOff size={17.5} />
        </button>
        <button
          type="button"
          title="插入提示卡片 (5 种 Callout)"
          onClick={() => onTogglePicker("CALLOUT")}
          className="lindo-interactive flex h-9 shrink-0 items-center justify-center rounded-lg px-2 text-[12px] font-medium"
          style={{
            color: activePicker === "CALLOUT" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.InfoCircle size={17.5} />
          <span className="sr-only">提示框</span>
        </button>
      </div>
      <div role="group" aria-label="设置格式" className="lindo-composer-tools no-scrollbar">
        <button
          type="button"
          title={isNonMac ? "粗体 (Ctrl+B)" : "粗体 (⌘+B)"}
          onClick={() => onInsertAroundSelection("**", "**", "粗体文字")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.Bold size={17.5} />
        </button>
        <button
          type="button"
          title={isNonMac ? "斜体 (Ctrl+I)" : "斜体 (⌘+I)"}
          onClick={() => onInsertAroundSelection("*", "*", "斜体文字")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.Italic size={17.5} />
        </button>
        <button
          type="button"
          title="删除线"
          onClick={() => onInsertAroundSelection("~~", "~~", "删除文字")}
          className="lindo-interactive flex h-9 shrink-0 items-center justify-center rounded-lg px-2 text-[12.5px] font-medium line-through"
          style={{ color: "var(--ink-secondary)" }}
        >
          S
        </button>
        <button
          type="button"
          title="标题级别 (H1–H4)"
          onClick={() => onTogglePicker("HEADING")}
          className="lindo-interactive flex h-9 shrink-0 items-center justify-center rounded-lg px-2 text-[12px] font-semibold"
          style={{
            color: activePicker === "HEADING" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.Heading size={17.5} />
          <span className="sr-only">H1–4</span>
        </button>
        <button
          type="button"
          title={isNonMac ? "代码 / 16 语言代码块 (Ctrl+E)" : "代码 / 16 语言代码块 (⌘+E)"}
          onClick={() => onTogglePicker("CODE")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{
            color: activePicker === "CODE" ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.Code size={17.5} />
        </button>
        <button
          type="button"
          title="引用块"
          onClick={() => onPrefixSelectedLines("> ", "引用内容")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.Quote size={17.5} />
        </button>
        <button
          type="button"
          title="无序列表"
          onClick={() => onPrefixSelectedLines("- ", "列表项")}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.ListBullet size={17.5} />
        </button>
        <button
          type="button"
          title="有序列表"
          onClick={() => onPrefixSelectedLines("1. ", "步骤内容")}
          className="lindo-interactive flex h-9 shrink-0 items-center justify-center rounded-lg px-2 text-[12px] font-medium tabular-nums"
          style={{ color: "var(--ink-secondary)" }}
        >
          1.
        </button>
        <button
          type="button"
          title="任务清单"
          onClick={() => onPrefixSelectedLines("- [ ] ", "待办事项")}
          className="lindo-interactive flex h-9 shrink-0 items-center justify-center rounded-lg px-2 text-[12px] font-medium"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.CheckSquare size={17} />
          <span className="sr-only">任务清单</span>
        </button>
        <button
          type="button"
          title="盘古之白 · 自动优化中英数字空格"
          onClick={onOptimizePangu}
          className="lindo-interactive flex h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium"
          style={{ color: "var(--ink-secondary)" }}
        >
          <LinDoIcons.TypeAa size={16} />
          <span className="sr-only">中英空格</span>
        </button>
        <button
          type="button"
          title="更多创作工具"
          aria-label="更多创作工具"
          aria-expanded={moreToolsOpen}
          className="lindo-interactive flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          style={{ color: moreToolsOpen ? "var(--brand-gold)" : "var(--ink-secondary)" }}
          onClick={onToggleMoreTools}
        >
          <LinDoIcons.AppsGrid size={18} />
        </button>
      </div>
      {(uploading || showBodyError) && (
        <div role="status" className="flex flex-wrap items-center gap-x-2 px-2 pb-1 text-[12px]">
          {uploading && <span className="tabular-nums" style={{ color: "var(--brand-gold)" }}>
            {uploadProgressLabel || "正在上传..."}
          </span>}
          {showBodyError && <span className="font-medium" style={{ color: "var(--error-fg)" }}>
            {bodyErrorMsg}
          </span>}
        </div>
      )}
    </div>
  );
});

const ComposerMetaRow = React.memo<{
  activeCategory: CategoryMeta | undefined;
  catDotColor: string;
  tags: string[];
  showTagError: boolean;
  tagErrorMsg: string | null;
  onToggleCategoryPicker: () => void;
  onRemoveTag: (tag: string) => void;
  onToggleTagPicker: () => void;
}>(function ComposerMetaRow({
  activeCategory,
  catDotColor,
  tags,
  showTagError,
  tagErrorMsg,
  onToggleCategoryPicker,
  onRemoveTag,
  onToggleTagPicker,
}) {
  const activeOffVis = useMemo(
    () =>
      resolveOfficialCategoryVisual(
        activeCategory?.name || "",
        catDotColor,
        undefined,
        activeCategory?.readRestricted
      ),
    [activeCategory?.name, catDotColor, activeCategory?.readRestricted]
  );
  const ActiveCatIcon = activeOffVis.Icon;

  return (
    <div className="lindo-hairline-b flex shrink-0 flex-wrap items-center gap-2.5 px-5 py-2.5">
      <button
        type="button"
        onClick={onToggleCategoryPicker}
        className="lindo-interactive flex items-center gap-1.5 rounded-md px-2 py-1 text-[13.5px] font-semibold"
        style={{ color: "var(--ink-primary)" }}
      >
        <ActiveCatIcon size={13} style={{ color: activeOffVis.color }} />
        {activeCategory?.readRestricted && (
          <LinDoIcons.FaLock size={10.5} style={{ color: "var(--ink-secondary)" }} />
        )}
        <span>{activeCategory?.displayName || "选择版块"}</span>
        <LinDoIcons.ChevronDown size={12.5} style={{ color: "var(--ink-secondary)" }} />
      </button>

      <span className="h-3.5 w-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />

      {tags.map((tg) => {
        const tVis = resolveOfficialTagVisual(tg);
        const TagIcon = tVis ? tVis.Icon : LinDoIcons.FaTag;
        return (
          <button
            key={tg}
            type="button"
            onClick={() => onRemoveTag(tg)}
            className="lindo-interactive flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium"
            style={{
              backgroundColor: "var(--tonal-pill)",
              color: "var(--ink-primary)",
            }}
          >
            <TagIcon
              size={10.5}
              style={{ color: tVis ? tVis.color : "var(--ink-tertiary)" }}
            />
            <span>{tg}</span>
            <LinDoIcons.Close size={11} style={{ color: "var(--ink-tertiary)" }} />
          </button>
        );
      })}

      <button
        type="button"
        onClick={onToggleTagPicker}
        className="lindo-interactive flex items-center gap-1 rounded-md px-2.5 py-1 text-[13px] font-medium"
        style={{
          backgroundColor: showTagError ? "var(--error-bg)" : "transparent",
          border: showTagError ? "0.5px solid var(--error-border)" : "0.5px solid transparent",
          color: showTagError ? "var(--error-fg)" : "var(--ink-secondary)",
        }}
      >
        <LinDoIcons.Plus size={13} />
        <span>
          {showTagError
            ? tagErrorMsg
            : tags.length === 0
              ? "选择标签"
              : `管理标签 (${tags.length}/${MAX_TAGS})`}
        </span>
      </button>
    </div>
  );
});

const ComposerFooter = React.memo<{
  statusText: string;
  showDiscard: boolean;
  discardDisabled: boolean;
  charCount: number;
  submitShortcutLabel: string;
  actionLabel: string;
  onRequestDiscard: () => void;
}>(function ComposerFooter({
  statusText,
  showDiscard,
  discardDisabled,
  charCount,
  submitShortcutLabel,
  actionLabel,
  onRequestDiscard,
}) {
  return (
    <footer
      className="flex h-[36px] shrink-0 items-center justify-between gap-3 px-6 text-[11.5px] select-none"
      style={{
        borderTop: "0.5px solid var(--hairline-soft)",
        color: "var(--ink-tertiary)",
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="truncate">{statusText}</span>
        {showDiscard && (
          <button
            type="button"
            disabled={discardDisabled}
            onClick={onRequestDiscard}
            title="放弃草稿"
            aria-label="放弃草稿"
            className="lindo-interactive inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-colors hover:opacity-100 disabled:opacity-40"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Trash size={12.5} aria-hidden="true" />
            <span>放弃草稿</span>
          </button>
        )}
      </div>
      <span className="shrink-0 tabular-nums">
        {charCount} 字 · {submitShortcutLabel} {actionLabel}
      </span>
    </footer>
  );
});

export const ComposerModal: React.FC<ComposerModalProps> = ({
  request,
  categories,
  currentUser,
  savedDraft,
  localDraftKey,
  presentation = "modal",
  onTogglePresentation,
  appendQuote,
  exitGuardRef,
  onClose,
  onPublished,
  onTopicEdited,
  lastVerifiedAtMs = null,
  onTriggerVerify,
}) => {
  const isDrawer = presentation === "drawer";
  const isNonMac =
    typeof document !== "undefined" &&
    (document.documentElement.dataset.platform === "windows" ||
      document.documentElement.dataset.platform === "linux");
  const submitShortcutLabel = isNonMac ? "Ctrl+Enter" : "⌘+Enter";
  const isNewTopic = request.action === "NEW_TOPIC";
  const isEditingOp = request.action === "EDIT" && request.postNumber === 1;
  const hasMetaControls = isNewTopic || isEditingOp;

  const draftKey = useMemo(() => {
    if (localDraftKey) return localDraftKey;
    if (request.draftKeyOverride) return request.draftKeyOverride;
    if (request.action === "NEW_TOPIC") return "new_topic";
    if (request.action === "EDIT") return `edit_${request.postId || 0}`;
    return `reply_${request.topicId || 0}`;
  }, [request.action, request.topicId, request.postId, request.draftKeyOverride, localDraftKey]);

  // Filter strictly to postable categories (aligned 1:1 with ComposerPickers.kt!)
  const postableTopCategories = useMemo(() => {
    const tops = categories.filter((c) => !c.parentId && c.canCreateTopic !== false);
    return tops.length > 0 ? tops : categories.filter((c) => !c.parentId);
  }, [categories]);

  const getPostableSubsForParent = useCallback(
    (parentId: number) =>
      categories.filter((c) => c.parentId === parentId && c.canCreateTopic !== false),
    [categories]
  );

  const defaultCatId = useMemo(() => {
    const candidate = savedDraft?.categoryId ?? request.initialCategoryId;
    if (candidate) {
      if (isEditingOp) return candidate;
      const found = categories.find((c) => c.id === candidate && c.canCreateTopic !== false);
      if (found) return found.id;
    }
    return (
      postableTopCategories.find((c) => c.id === 4)?.id ??
      postableTopCategories.find((c) => !c.readRestricted)?.id ??
      postableTopCategories[0]?.id ??
      4
    );
  }, [savedDraft?.categoryId, request.initialCategoryId, categories, postableTopCategories, isEditingOp]);

  const [categoryId, setCategoryId] = useState<number>(defaultCatId);
  const [focusedParentId, setFocusedParentId] = useState<number>(() => {
    const cur = categories.find((c) => c.id === defaultCatId);
    return cur?.parentId ?? cur?.id ?? 4;
  });
  const [title, setTitle] = useState<string>(savedDraft?.title ?? request.initialTitle ?? "");
  const [raw, setRaw] = useState<string>(savedDraft?.raw ?? request.initialRaw ?? "");
  const [lastAppliedTemplate, setLastAppliedTemplate] = useState<string>("");
  const [tags, setTags] = useState<string[]>(savedDraft?.tags ?? request.initialTags ?? []);
  const [viewMode, setViewMode] = useState<"SOURCE" | "SPLIT" | "PREVIEW">(() => {
    try {
      const saved = localStorage.getItem(COMPOSER_VIEW_MODE_STORAGE_KEY);
      if (saved === "SOURCE" || saved === "SPLIT") return saved;
    } catch {
      // ignore
    }
    if (typeof window !== "undefined" && window.innerWidth >= 1120 && request.action === "NEW_TOPIC") {
      return "SPLIT";
    }
    return "SOURCE";
  });
  const [replyQuoteExpanded, setReplyQuoteExpanded] = useState(false);
  const [sheetHeightRatio, setSheetHeightRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(SHEET_HEIGHT_STORAGE_KEY) || 0);
      if (saved >= MIN_SHEET_HEIGHT_RATIO && saved <= MAX_SHEET_HEIGHT_RATIO) return saved;
    } catch {
      // ignore
    }
    return DEFAULT_SHEET_HEIGHT_RATIO;
  });
  const [isSheetResizing, setIsSheetResizing] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("lindo_composer_drawer_h") || 0);
      if (saved >= 220 && saved <= 760) return saved;
    } catch {
      // ignore
    }
    return 320;
  });
  const cloudDraftKey = useMemo(() => {
    if (request.action === "NEW_TOPIC") return "new_topic";
    if (request.topicId) return `topic_${request.topicId}`;
    return null;
  }, [request.action, request.topicId]);

  const [activePicker, setActivePicker] = useState<ComposerPickerKind>("NONE");

  const moreToolsOpen = activePicker === "MORE" || activePicker === "FORUM_TEMPLATE" || activePicker === "FORUM_DATE";

  // Cloud draft conflict state (`P1-4`)
  const [cloudDraftConflict, setCloudDraftConflict] = useState<CloudDraftItem | null>(null);

  // Server custom emojis & emoji picker state (`P1-6`)
  const [siteCustomEmojis, setSiteCustomEmojis] = useState<CustomEmojiItem[]>([]);
  const emojiSearchInput = useImeSearchInput("");
  const deferredEmojiSearch = useDeferredValue(emojiSearchInput.committedValue);
  const [emojiCategory, setEmojiCategory] = useState<string>("QUICK");

  // Interactive Table & Poll builder states (`P1-5`)
  const [tableHover, setTableHover] = useState<{ rows: number; cols: number }>({
    rows: 3,
    cols: 3,
  });
  const [pollType, setPollType] = useState<"regular" | "multiple" | "number">("regular");
  const [pollResults, setPollResults] = useState<"always" | "on_vote" | "on_close">("always");
  const [pollPublicVoters, setPollPublicVoters] = useState(true);
  const [pollOptions, setPollOptions] = useState<string[]>(["选项一", "选项二"]);
  const [pollNumberMin, setPollNumberMin] = useState(1);
  const [pollNumberMax, setPollNumberMax] = useState(10);

  // Tag picker state
  const tagQueryInput = useImeSearchInput("");
  const tagQuery = tagQueryInput.committedValue;
  const [tagChoices, setTagChoices] = useState<TagChoiceResult>({ options: [] });
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);
  const [tagsRetryNonce, setTagsRetryNonce] = useState(0);
  const [categoryHadRequiredGroup, setCategoryHadRequiredGroup] = useState(false);
  const tagIdMapRef = useRef<Record<string, number>>({});
  const tagReqGenRef = useRef(0);
  const tagsLoadingHintShownRef = useRef(false);

  // @Mention picker state
  const mentionQueryInput = useImeSearchInput("");
  const mentionQuery = mentionQueryInput.committedValue;
  const [mentionHits, setMentionHits] = useState<MentionUserCandidate[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);

  // Insert link / quote community topic state (default to `引用社区帖子`!)
  const [linkMode, setLinkMode] = useState<"URL" | "TOPIC">("TOPIC");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [linkAttemptedError, setLinkAttemptedError] = useState(false);
  const topicSearchInput = useImeSearchInput("");
  const topicSearchQuery = topicSearchInput.committedValue;
  const [topicSearchHits, setTopicSearchHits] = useState<CommunitySearchHit[]>([]);
  const [recentTopicHits, setRecentTopicHits] = useState<CommunitySearchHit[]>([]);
  const [topicSearchLoading, setTopicSearchLoading] = useState(false);

  // Lottery 20-point / reply_cost confirmation state
  const [showLotteryConfirm, setShowLotteryConfirm] = useState(false);
  const [showReplyCostConfirm, setShowReplyCostConfirm] = useState(false);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [showUploadExitConfirm, setShowUploadExitConfirm] = useState(false);
  const [showActiveUploadAbortConfirm, setShowActiveUploadAbortConfirm] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [originalEditRaw, setOriginalEditRaw] = useState<string>(request.initialRaw ?? "");
  const pendingProceedRef = useRef<(() => void) | null>(null);
  const uploadCancelEpochRef = useRef(0);
  const activeUploadIdsRef = useRef<Set<string>>(new Set());

  // Submit-time validation state
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const publishInFlight = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [blockedUploads, setBlockedUploads] = useState<PreparedUploadFile[]>([]);
  const uploadQueue = useRef<Promise<void>>(Promise.resolve());
  const uploadPaused = useRef(false);
  const verifiedAtUploadBlock = useRef<number | null>(null);
  const autoResumedUploadVerifyAt = useRef<number | null>(null);
  const currentVerification = useRef(lastVerifiedAtMs);
  currentVerification.current = lastVerifiedAtMs;
  const [uploadProgressLabel, setUploadProgressLabel] = useState<string>("");
  const [activeUploadKind, setActiveUploadKind] = useState<"image" | "attachment" | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [uploadedPreviewMap, setUploadedPreviewMap] = useState<Record<string, string>>({});
  const uploading = uploadingCount > 0;
  const [uploadedImg, setUploadedImg] = useState<{
    filename: string;
    shortUrl: string;
    width: number;
    height: number;
    snippet: string;
    scale: "100%" | "75%" | "50%";
  } | null>(null);
  const hasUnfinishedPlaceholder = useMemo(() => hasUnfinishedUploadPlaceholder(raw), [raw]);
  const cleanDraftRaw = useMemo(() => stripUploadPlaceholders(raw), [raw]);
  const draftContent = useMemo(() => ({
    key: draftKey, action: request.action, topicId: request.topicId ?? null, postId: request.postId ?? null,
    replyToPostNumber: request.replyToPostNumber ?? null, categoryId, title, raw: cleanDraftRaw, tags,
  }), [draftKey, request.action, request.topicId, request.postId, request.replyToPostNumber, categoryId, title, cleanDraftRaw, tags]);
  const draftContentRef = useRef(draftContent);
  draftContentRef.current = draftContent;
  const deferredRaw = useDeferredValue(raw);
  const [localSavedContent, setLocalSavedContent] = useState<typeof draftContent | null>(null);
  const [cloudSavedContent, setCloudSavedContent] = useState<typeof draftContent | null>(null);
  const cloudSavedContentRef = useRef<typeof draftContent | null>(cloudSavedContent);
  cloudSavedContentRef.current = cloudSavedContent;
  const [cloudReady, setCloudReady] = useState(false);
  const cloudSave = useRef<Promise<void>>(Promise.resolve());
  const cloudLookup = useRef<Promise<void>>(Promise.resolve());
  const checkedCloudAtOpen = useRef(false);
  const knownCloudSequence = useRef<number | null>(null);
  const localWrite = useRef<Promise<void>>(Promise.resolve());
  const localCopies = useRef(new Set(savedDraft ? [draftKey] : []));
  const closingDraft = useRef(false);
  const mounted = useRef(true);
  const [clearFailure, setClearFailure] = useState<"local" | "cloud" | null>(null);
  const [cloudSequence, setCloudSequence] = useState(savedDraft?.sequence ?? 0);
  const [submitNeedsVerification, setSubmitNeedsVerification] = useState(false);
  const [rawRetry, setRawRetry] = useState(0);
  const [rawReadFailed, setRawReadFailed] = useState(false);
  const cloudDraftSeqRef = useRef<number>(savedDraft?.sequence ?? 0);
  const originalMeta = useRef({ title: request.initialTitle ?? "", categoryId: request.initialCategoryId, tags: request.initialTags ?? [] });
  const [editReason, setEditReason] = useState<string>("");
  const [inlineSuggest, setInlineSuggest] = useState<
    | { kind: "MENTION"; query: string; startIdx: number; endIdx: number; items: MentionUserCandidate[]; active: number; loading: boolean }
    | { kind: "EMOJI"; query: string; startIdx: number; endIdx: number; items: Array<{ code: string; label: string }>; active: number }
    | null
  >(null);
  const inlineSuggestRef = useRef(inlineSuggest);
  inlineSuggestRef.current = inlineSuggest;
  const mentionListId = React.useId();
  const showMentions = inlineSuggest?.kind === "MENTION";
  const restoringEdit = request.action === "EDIT" && Boolean(request.draftKeyOverride || savedDraft);
  const needsOriginal = request.action === "EDIT" && (restoringEdit || !request.initialRaw);
  const [loadingRawEdit, setLoadingRawEdit] = useState(needsOriginal);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewRaw, setPreviewRaw] = useState<string>(() => savedDraft?.raw ?? request.initialRaw ?? "");
  const previewRawRef = useRef<string>(previewRaw);
  previewRawRef.current = previewRaw;
  const [isBodyComposing, setIsBodyComposing] = useState(false);
  const isBodyComposingRef = useRef(false);
  const prevPreviewViewModeRef = useRef<"SOURCE" | "SPLIT" | "PREVIEW">(viewMode);
  const scrollSyncRafRef = useRef<number>(0);
  const attemptedShortUrlsRef = useRef<Set<string>>(new Set());
  const rawRef = useRef<string>(raw);
  rawRef.current = raw;
  const liveMeta = useRef({ title, categoryId, tags });
  liveMeta.current = { title, categoryId, tags };
  const uploadSeqRef = useRef<number>(0);
  const createdBlobUrlsRef = useRef(new Set<string>());
  const lastAppendedNonceRef = useRef<number | null>(null);
  const pendingQuoteBody = useRef<string | null>(null);
  const composerOpenedAtRef = useRef<number>(Date.now());
  const firstTypedAtRef = useRef<number | null>(null);
  const openingDraft = useRef({ raw, title, categoryId, tags, floor: request.replyToPostNumber });
  const currentFloor = useRef(request.replyToPostNumber);
  currentFloor.current = request.replyToPostNumber;
  const editedText = useRef(false);
  const clearedBodyCategory = useRef<number | null>(null);
  const isUntouchedTemplate = isNewTopic && Boolean(lastAppliedTemplate) &&
    cleanDraftRaw.trim() === lastAppliedTemplate.trim() && !title.trim() && tags.length === 0;
  const hasDraftContent = !isUntouchedTemplate && Boolean(cleanDraftRaw.trim() || (isNewTopic && title.trim()));
  const hasDraftContentRef = useRef(hasDraftContent);
  hasDraftContentRef.current = hasDraftContent;
  const hadDraftContent = useRef(false);

  const writeLocal = useCallback((value: LocalDraftRecord | null) => {
    if (!value && !localCopies.current.has(draftKey)) return localWrite.current;
    if (value) localCopies.current.add(draftKey); else localCopies.current.delete(draftKey);
    const next = localWrite.current.catch(() => {}).then(() => {
      if (mounted.current) return value ? saveLocalDraftInRust(value) : deleteLocalDraftInRust(draftKey);
    });
    localWrite.current = next;
    void next.catch(() => { if (localWrite.current === next) localCopies.current.add(draftKey); });
    return next;
  }, [draftKey]);
  const lastSavedLocalRef = useRef<{ snap: typeof draftContent; seq: number } | null>(null);
  const saveCurrentLocal = useCallback(async () => {
    const snap = draftContentRef.current;
    const seq = cloudDraftSeqRef.current;
    const marker = { snap, seq };
    lastSavedLocalRef.current = marker;
    try {
      await writeLocal({ ...snap, sequence: seq, updatedAt: Date.now() });
      if (mounted.current && localCopies.current.has(snap.key)) setLocalSavedContent(snap);
    } catch (err) {
      if (lastSavedLocalRef.current === marker) lastSavedLocalRef.current = null;
      throw err;
    }
  }, [writeLocal]);
  const flushLocalDraftOnBlur = useCallback(() => {
    if (
      request.action === "EDIT" ||
      submitting ||
      clearFailure ||
      closingDraft.current ||
      isBodyComposingRef.current ||
      !editedText.current ||
      !hasDraftContentRef.current
    ) {
      return;
    }
    const snap = draftContentRef.current;
    const seq = cloudDraftSeqRef.current;
    if (lastSavedLocalRef.current?.snap === snap && lastSavedLocalRef.current?.seq === seq) return;
    void saveCurrentLocal().catch(() => {});
  }, [request.action, submitting, clearFailure, saveCurrentLocal]);

  // Pause background backdrop-filter blurs & infinite avatar animations on macOS WebKit
  // while the composer is open, and revoke locally created preview blob URLs on close.
  useEffect(() => {
    mounted.current = true;
    const rootEl = typeof document !== "undefined" ? document.documentElement : null;
    if (rootEl) {
      const count = Number(rootEl.dataset.lindoComposerCount || "0") + 1;
      rootEl.dataset.lindoComposerCount = String(count);
      rootEl.classList.add("lindo-composer-open");
    }
    setModalMotionPaused(true, "composer");
    return () => {
      mounted.current = false;
      if (rootEl) {
        const next = Math.max(0, Number(rootEl.dataset.lindoComposerCount || "1") - 1);
        if (next === 0) {
          delete rootEl.dataset.lindoComposerCount;
          rootEl.classList.remove("lindo-composer-open");
          setModalMotionPaused(false, "composer");
        } else {
          rootEl.dataset.lindoComposerCount = String(next);
        }
      } else {
        setModalMotionPaused(false, "composer");
      }
      if (scrollSyncRafRef.current !== 0) {
        cancelAnimationFrame(scrollSyncRafRef.current);
        scrollSyncRafRef.current = 0;
      }
      for (const url of createdBlobUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      createdBlobUrlsRef.current.clear();
    };
  }, []);

  // Keep uncontrolled-sync textarea DOM value aligned with programmatic `raw` mutations
  // (toolbar snippets, upload insertion, quote append, cloud draft hydrate) while never
  // touching `el.value` mid-IME composition.
  useLayoutEffect(() => {
    const el = bodyTextareaRef.current;
    if (!el || isBodyComposingRef.current) return;
    if (el.value !== raw) {
      el.value = raw;
    }
  }, [raw, viewMode, loadingRawEdit]);

  useLayoutEffect(() => {
    if (!appendQuote?.text || appendQuote.nonce === lastAppendedNonceRef.current) return;
    lastAppendedNonceRef.current = appendQuote.nonce;
    const draft = rawRef.current;
    const separator = !draft || draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n";
    const next = draft + separator + appendQuote.text;
    pendingQuoteBody.current = next;
    rawRef.current = next;
    setRaw(next);
    if (viewMode === "PREVIEW") setViewMode("SOURCE");
  }, [appendQuote, viewMode]);

  useLayoutEffect(() => {
    const el = bodyTextareaRef.current;
    if (!el || raw !== pendingQuoteBody.current) return;
    pendingQuoteBody.current = null;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = el.scrollHeight;
  }, [raw, viewMode]);

  // 120fps DOM-direct vertical resize handle for bottom half-screen reply drawer
  const startDrawerResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = drawerRef.current;
    if (!el) return;
    const startY = e.clientY;
    const startH = el.getBoundingClientRect().height;
    const maxH = Math.max(280, Math.round(window.innerHeight * 0.76));
    let latestH = startH;
    let rafId = 0;

    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      latestH = Math.round(Math.max(220, Math.min(maxH, startH + delta)));
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (drawerRef.current) {
            drawerRef.current.style.height = `${latestH}px`;
          }
        });
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      setDrawerHeight(latestH);
      try {
        localStorage.setItem("lindo_composer_drawer_h", String(latestH));
      } catch {
        // ignore
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // 120fps DOM-direct vertical resize handle for 3/4-screen bottom sheet composer
  const startSheetResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = sheetRef.current;
    if (!el) return;
    const viewportH = Math.max(480, window.innerHeight || 800);
    const startY = e.clientY;
    const startH = el.getBoundingClientRect().height;
    const minH = Math.max(420, Math.round(viewportH * MIN_SHEET_HEIGHT_RATIO));
    const maxH = Math.round(viewportH * MAX_SHEET_HEIGHT_RATIO);
    let latestRatio = Math.max(MIN_SHEET_HEIGHT_RATIO, Math.min(MAX_SHEET_HEIGHT_RATIO, startH / viewportH));
    let rafId = 0;
    setIsSheetResizing(true);

    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      const nextH = Math.max(minH, Math.min(maxH, startH + delta));
      latestRatio = Number((nextH / viewportH).toFixed(3));
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (sheetRef.current) {
            sheetRef.current.style.height = `${Math.round(nextH)}px`;
          }
        });
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      setIsSheetResizing(false);
      setSheetHeightRatio(latestRatio);
      if (sheetRef.current) {
        sheetRef.current.style.height = `${Math.round(latestRatio * 100)}vh`;
      }
      try {
        localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(latestRatio));
      } catch {
        // ignore
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const toggleSheetExpanded = useCallback(() => {
    setSheetHeightRatio((prev) => {
      const nextRatio = prev >= 0.88 ? DEFAULT_SHEET_HEIGHT_RATIO : 0.93;
      try {
        localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(nextRatio));
      } catch {
        // ignore
      }
      return nextRatio;
    });
  }, []);

  // Load raw markdown when editing a post
  useEffect(() => {
    if (needsOriginal && request.postId) {
      setSubmitError(null);
      setLoadingRawEdit(true);
      let alive = true;
      fetchPostRawMarkdown(request.postId)
        .then((loadedRaw) => {
          if (!alive) return;
          setRawReadFailed(false);
          setOriginalEditRaw(loadedRaw);
          if (!restoringEdit) setRaw(loadedRaw);
        })
        .catch((err: any) => {
          if (!alive) return;
          setRawReadFailed(true);
          setSubmitError(err?.message || "无法读取原帖内容，请重新打开编辑器");
        })
        .finally(() => { if (alive) setLoadingRawEdit(false); });
      return () => { alive = false; };
    }
  }, [needsOriginal, restoringEdit, request.postId, rawRetry]);

  // Apply category topic_template automatically when switching categories on a new topic if raw is blank or still equals previous template
  const categoryTemplate = useMemo(
    () => categories.find((c) => c.id === categoryId)?.topicTemplate?.trim(),
    [categories, categoryId]
  );
  useEffect(() => {
    if (!isNewTopic || !categoryTemplate) return;
    setRaw((prev) => {
      const trimmed = prev.trim();
      if (!trimmed && clearedBodyCategory.current === categoryId) return prev;
      if (!trimmed || (lastAppliedTemplate && trimmed === lastAppliedTemplate.trim())) {
        setLastAppliedTemplate(categoryTemplate);
        return categoryTemplate;
      }
      return prev;
    });
  }, [isNewTopic, categoryId, categoryTemplate, lastAppliedTemplate]);

  useEffect(() => {
    setSubmitAttempted(false);
    setCategoryHadRequiredGroup(false);
  }, [categoryId]);

  // Clear transient "checking tag rules" hint as soon as tag validation finishes
  useEffect(() => {
    if (!tagsLoading && tagsLoadingHintShownRef.current) {
      tagsLoadingHintShownRef.current = false;
      setSubmitError((prev) =>
        prev === "正在核验当前版块标签规则，请稍候再点发布" ? null : prev
      );
    }
  }, [tagsLoading]);

  // Fetch allowed tags & required_tag_group for current category.
  // Re-query on selected tags whenever a required_tag_group is active OR was active for this category
  // (so removing a required tag immediately re-validates).
  const requiredGroupSelectedKey =
    tagChoices.requiredGroup || categoryHadRequiredGroup ? tags.join(",") : "";
  useEffect(() => {
    if (!hasMetaControls || !categoryId) {
      setTagsLoading(false);
      return;
    }
    let cancelled = false;
    const reqGen = ++tagReqGenRef.current;
    const timer = setTimeout(
      () => {
        if (cancelled || reqGen !== tagReqGenRef.current) return;
        setTagsLoading(true);
        setTagsError(null);
        fetchCategoryAllowedTags(categoryId, tagQuery, tags, tagIdMapRef.current)
          .then((res) => {
            if (cancelled || reqGen !== tagReqGenRef.current) return;
            for (const opt of res.options) {
              if (typeof opt.id === "number" && Number.isInteger(opt.id) && opt.id > 0) {
                tagIdMapRef.current[opt.name] = opt.id;
                tagIdMapRef.current[opt.name.toLowerCase()] = opt.id;
              }
            }
            if (res.requiredGroup) setCategoryHadRequiredGroup(true);
            setTagChoices(res);
          })
          .catch((err: any) => {
            if (!cancelled && reqGen === tagReqGenRef.current) {
              setTagsError(err?.message || "标签加载失败，请重试");
            }
          })
          .finally(() => {
            if (reqGen === tagReqGenRef.current) {
              setTagsLoading(false);
            }
          });
      },
      tagQuery.trim() ? 220 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hasMetaControls, categoryId, tagQuery, requiredGroupSelectedKey, tagsRetryNonce]);

  // Live @mention search
  useEffect(() => {
    if (activePicker !== "MENTION") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setMentionLoading(true);
      searchUsersForMention(mentionQuery, request.topicId)
        .then((list) => {
          if (!cancelled) setMentionHits(list);
        })
        .catch(() => {
          if (!cancelled) setMentionHits([]);
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activePicker, mentionQuery, request.topicId]);

  // Pre-load recent ~15 community topics & live search (1-char CJK supported!) for link picker
  useEffect(() => {
    if (activePicker !== "LINK" || linkMode !== "TOPIC") return;
    const q = topicSearchQuery.trim();
    let cancelled = false;
    if (!q) {
      setTopicSearchHits([]);
      if (recentTopicHits.length === 0) {
        setTopicSearchLoading(true);
        fetchRecentTopicsForLinkPicker(15)
          .then((list) => {
            if (!cancelled) setRecentTopicHits(list);
          })
          .catch(() => {
            if (!cancelled) setRecentTopicHits([]);
          })
          .finally(() => {
            if (!cancelled) setTopicSearchLoading(false);
          });
      }
      return () => {
        cancelled = true;
      };
    }
    if (!isValidSearchQuery(q)) {
      setTopicSearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      setTopicSearchLoading(true);
      searchTopicsForLinkPicker(q)
        .then((list) => {
          if (!cancelled) setTopicSearchHits(list);
        })
        .catch(() => {
          if (!cancelled) setTopicSearchHits([]);
        })
        .finally(() => {
          if (!cancelled) setTopicSearchLoading(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activePicker, linkMode, topicSearchQuery, recentTopicHits.length]);

  // Sync server custom emojis (`/emojis.json`) once per composer session (`P1-6`)
  useEffect(() => {
    let alive = true;
    fetchSiteCustomEmojis()
      .then((list) => {
        if (alive) setSiteCustomEmojis(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Fetch remote cloud draft on open and detect conflicts vs local draft (`P1-4`)
  useEffect(() => {
    setCloudReady(false);
    setCloudDraftConflict(null);
    checkedCloudAtOpen.current = false;
    knownCloudSequence.current = null;
    if (!cloudDraftKey || request.action === "EDIT") return;
    let alive = true;
    cloudLookup.current = fetchSingleCloudDraft(cloudDraftKey)
      .then(({ draft: remote, sequence }) => {
        if (!alive) return;
        checkedCloudAtOpen.current = true;
        cloudDraftSeqRef.current = sequence;
        if (!remote) {
          setCloudReady(true);
          return;
        }
        if (remote.action !== request.action) return;
        if (request.action === "REPLY" && (remote.replyToPostNumber ?? null) !== (request.replyToPostNumber ?? null)) return;
        setCloudReady(true);
        const curRaw = rawRef.current.trim();
        const curTitle = liveMeta.current.title.trim();
        const remoteRaw = remote.raw.trim();
        const remoteTitle = remote.title.trim();
        if (!remoteRaw && !remoteTitle) return;

        const opened = openingDraft.current;
        const matchesOpening = opened.floor === request.replyToPostNumber &&
          Boolean(opened.raw.trim() || (isNewTopic && opened.title.trim())) && matchesCloudDraft(remote, request, opened);
        if (matchesOpening) knownCloudSequence.current = sequence;
        if (closingDraft.current) return;
        if (!curRaw && (!isNewTopic || !curTitle) && !liveMeta.current.tags.length && liveMeta.current.categoryId === defaultCatId &&
            !editedText.current && !hadDraftContent.current) {
          // Local is empty -> silently hydrate cloud draft & preserve real sequence
          knownCloudSequence.current = sequence;
          if (remote.title && isNewTopic) setTitle(remote.title);
          if (remote.raw) {
            rawRef.current = remote.raw;
            setRaw(remote.raw);
          }
          if (remote.categoryId && isNewTopic) setCategoryId(remote.categoryId);
          if (remote.tags.length > 0 && isNewTopic) setTags(remote.tags);
          return;
        }

        if (matchesCloudDraft(remote, request, { raw: rawRef.current, ...liveMeta.current })) {
          knownCloudSequence.current = sequence;
          cloudDraftSeqRef.current = Math.max(cloudDraftSeqRef.current, sequence);
          setCloudSequence(cloudDraftSeqRef.current);
        } else if (!matchesOpening) {
          const localBaseSeq = savedDraft?.sequence ?? 0;
          if (savedDraft && localBaseSeq > 0 && sequence <= localBaseSeq) {
            // Cloud draft has NOT advanced on another device (`remote.sequence <= savedDraft.sequence`):
            // local draft is simply a newer unsynced continuation from this device, so keep it silently
            // and let auto-sync push the newer revision without a false conflict banner!
            knownCloudSequence.current = sequence;
            cloudDraftSeqRef.current = Math.max(localBaseSeq, sequence);
            setCloudSequence(cloudDraftSeqRef.current);
          } else {
            setCloudDraftConflict(remote);
          }
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Run once on composer launch for this draft key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudDraftKey, request.replyToPostNumber]);

  // Persist local draft quietly on edit (preserving real server sequence, paused during IME composition!)
  useEffect(() => {
    if (request.action === "EDIT" || submitting || clearFailure || closingDraft.current) return;
    if (!hasDraftContent) {
      lastSavedLocalRef.current = null;
      if (localCopies.current.has(draftKey)) void writeLocal(null).catch(() => {});
      setLocalSavedContent(null);
      setCloudSavedContent(null);
      return;
    }
    hadDraftContent.current = true;
    if (isBodyComposing) return;
    if (
      lastSavedLocalRef.current?.snap === draftContent &&
      lastSavedLocalRef.current?.seq === cloudDraftSeqRef.current
    ) {
      return;
    }
    const timer = setTimeout(() => {
      if (closingDraft.current || isBodyComposingRef.current) return;
      if (
        lastSavedLocalRef.current?.snap === draftContentRef.current &&
        lastSavedLocalRef.current?.seq === cloudDraftSeqRef.current
      ) {
        return;
      }
      void saveCurrentLocal().catch(() => {});
    }, COMPOSER_LOCAL_DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [request.action, hasDraftContent, draftContent, isBodyComposing, saveCurrentLocal, writeLocal, submitting, clearFailure, cloudSequence, draftKey]);

  const buildCloudDraftPayload = useCallback(
    (snap: { raw: string; title: string; categoryId: number; tags: string[] }) =>
      request.action === "NEW_TOPIC"
        ? {
            reply: snap.raw,
            action: "createTopic",
            title: snap.title,
            categoryId: snap.categoryId,
            tags: snap.tags,
            archetypeId: "regular",
            metaData: null,
            composerTime: Date.now() - composerOpenedAtRef.current,
            typingTime: firstTypedAtRef.current ? Date.now() - firstTypedAtRef.current : 0,
          }
        : {
            reply: snap.raw,
            action: "reply",
            replyToPostNumber: request.replyToPostNumber ?? null,
            composerTime: Date.now() - composerOpenedAtRef.current,
            typingTime: firstTypedAtRef.current ? Date.now() - firstTypedAtRef.current : 0,
          },
    [request.action, request.replyToPostNumber]
  );

  // Best-effort bidirectional Discourse cloud draft sync (debounced 2.8s, strictly non-blocking)
  useEffect(() => {
    if (request.action === "EDIT") return;
    if (!hasDraftContent || clearFailure || closingDraft.current) return;
    if (!cloudDraftKey || !cloudReady || cloudDraftConflict || submitting || cloudSavedContent === draftContent) return;
    let active = true;
    const timer = setTimeout(() => {
      const payload = buildCloudDraftPayload({ raw, title, categoryId, tags });
      cloudSave.current = cloudSave.current.then(async () => {
        if (!active || closingDraft.current) return;
        const nextSeq = await saveCloudDraft({ draftKey: cloudDraftKey, sequence: cloudDraftSeqRef.current, data: payload });
        if (currentFloor.current === request.replyToPostNumber) {
          cloudDraftSeqRef.current = nextSeq;
          knownCloudSequence.current = nextSeq;
        }
        if (mounted.current && currentFloor.current === request.replyToPostNumber) {
          setCloudSequence(nextSeq);
          setCloudSavedContent(draftContent);
        }
      }).catch(() => {});
    }, 2800);
    return () => { active = false; clearTimeout(timer); };
  }, [cloudDraftKey, cloudReady, cloudDraftConflict, request, categoryId, title, raw, tags, submitting, hasDraftContent, clearFailure, draftContent, cloudSavedContent, buildCloudDraftPayload]);

  // Local instant mention candidates (current topic participants + recently mentioned users)
  const localMentionCandidates = useMemo(() => {
    const out: MentionUserCandidate[] = [];
    const seen = new Set<string>();
    const push = (u: MentionUserCandidate) => {
      const key = u.username.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      if (currentUser?.username && key === currentUser.username.toLowerCase()) return;
      seen.add(key);
      out.push(u);
    };
    if (request.replyToUsername) {
      push({
        username: request.replyToUsername,
        name: request.replyToDisplayName,
        avatarTemplate: request.replyToAvatarTemplate || "",
      });
    }
    const cachedTopic = request.topicId ? getCachedTopicDetail(request.topicId) : null;
    if (cachedTopic?.posts) {
      for (const p of cachedTopic.posts) {
        if (p.username) {
          push({
            username: p.username,
            name: p.displayName,
            avatarTemplate: p.avatarTemplate || "",
          });
        }
        if (out.length >= 6) break;
      }
    }
    for (const r of loadRecentMentionCandidates()) {
      push(r);
      if (out.length >= 8) break;
    }
    return out;
  }, [request.replyToUsername, request.replyToDisplayName, request.replyToAvatarTemplate, request.topicId, currentUser?.username]);

  const filterLocalMentionCandidates = useCallback(
    (q: string): MentionUserCandidate[] => {
      const needle = q.trim().toLowerCase();
      if (!needle) return localMentionCandidates.slice(0, 6);
      return localMentionCandidates
        .filter(
          (u) =>
            u.username.toLowerCase().includes(needle) ||
            (u.name ? u.name.toLowerCase().includes(needle) : false)
        )
        .slice(0, 6);
    },
    [localMentionCandidates]
  );

  // Live inline `@` mention fetch when user types `@` or `@term` directly in the editor
  useEffect(() => {
    if (!inlineSuggest || inlineSuggest.kind !== "MENTION") return;
    const q = inlineSuggest.query;
    let alive = true;
    const timer = setTimeout(() => {
      searchUsersForMention(q, request.topicId)
        .then((list) => {
          if (!alive) return;
          const merged: MentionUserCandidate[] = [];
          const seen = new Set<string>();
          for (const item of list) {
            const k = `${item.isGroup ? "g:" : "u:"}${item.username.toLowerCase()}`;
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(item);
            }
          }
          if (merged.length === 0) {
            for (const fallback of filterLocalMentionCandidates(q)) {
              const k = `${fallback.isGroup ? "g:" : "u:"}${fallback.username.toLowerCase()}`;
              if (!seen.has(k)) {
                seen.add(k);
                merged.push(fallback);
              }
            }
          }
          setInlineSuggest((prev) =>
            prev && prev.kind === "MENTION" && prev.query === q
              ? { ...prev, items: merged.slice(0, 8), active: 0, loading: false }
              : prev
          );
        })
        .catch(() => {
          if (!alive) return;
          setInlineSuggest((prev) =>
            prev && prev.kind === "MENTION" && prev.query === q
              ? { ...prev, loading: false }
              : prev
          );
        });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [inlineSuggest?.kind, inlineSuggest?.query, request.topicId, filterLocalMentionCandidates]);

  const activeCategory = useMemo(
    () => categories.find((c) => c.id === categoryId) ?? postableTopCategories[0],
    [categories, categoryId, postableTopCategories]
  );

  const focusedParent = useMemo(
    () =>
      postableTopCategories.find((c) => c.id === focusedParentId) ??
      postableTopCategories[0] ??
      null,
    [postableTopCategories, focusedParentId]
  );

  const focusedSubCategories = useMemo(
    () => (focusedParent ? getPostableSubsForParent(focusedParent.id) : []),
    [focusedParent, getPostableSubsForParent]
  );

  // Validation computations (displayed ONLY after submitAttempted === true)
  const titleRemaining = remainingTrimmedCodePoints(title, MIN_TITLE_LEN);
  const titleHasNonWs = titleRemaining < MIN_TITLE_LEN;
  const validateTitle = isNewTopic || (isEditingOp && title.trim() !== originalMeta.current.title.trim());
  const validateTags = isNewTopic || (isEditingOp && (
    categoryId !== originalMeta.current.categoryId || tags.join(",") !== originalMeta.current.tags.join(",")
  ));
  const titleErrorMsg = !validateTitle
    ? null
    : !titleHasNonWs
      ? "请填写标题"
      : titleRemaining > 0
        ? `标题还差 ${titleRemaining} 个字`
        : null;

  const tagErrorMsg =
    !validateTags || tagsLoading
      ? null
      : tagChoices.forbiddenMessage
        ? tagChoices.forbiddenMessage
        : tagChoices.requiredGroup
          ? `需选标签：${tagChoices.requiredGroup}`
          : null;

  const bodyRemaining = remainingTrimmedCodePoints(raw, MIN_BODY_LEN);
  const bodyHasNonWs = bodyRemaining < MIN_BODY_LEN;
  const bodyErrorMsg =
    request.action === "EDIT" && raw === originalEditRaw ? null : !bodyHasNonWs
      ? request.action === "REPLY"
        ? "请填写回复"
        : "请填写正文"
      : bodyRemaining > 0
        ? `还差 ${bodyRemaining} 个字`
        : null;

  const hasChanges = useMemo(() => {
    if (loadingRawEdit || isUntouchedTemplate) return false;
    if (request.action === "EDIT") {
      if (raw !== originalEditRaw) return true;
      if (isEditingOp) {
        if (title.trim() !== (request.initialTitle ?? "").trim()) return true;
        if (request.initialCategoryId && categoryId !== request.initialCategoryId) return true;
        if (tags.join(",") !== (request.initialTags ?? []).join(",")) return true;
      }
      return false;
    }
    return hasDraftContent;
  }, [
    loadingRawEdit,
    isUntouchedTemplate,
    hasDraftContent,
    request.action,
    request.initialTitle,
    request.initialCategoryId,
    request.initialTags,
    raw,
    originalEditRaw,
    isEditingOp,
    title,
    categoryId,
    tags,
  ]);

  const hasChangesRef = useRef(hasChanges);
  hasChangesRef.current = hasChanges;

  const finishExit = useCallback(() => {
    const after = pendingProceedRef.current;
    pendingProceedRef.current = null;
    onClose();
    after?.();
  }, [onClose]);

  const discardAndClose = useCallback(async () => {
    if (closingDraft.current) return;
    closingDraft.current = true;
    setSubmitting(true);
    setClearFailure(null);
    setShowExitConfirm(false);
    let step: "local" | "cloud" = "local";
    try {
      await writeLocal(null);
      step = "cloud";
      if (cloudDraftKey && request.action !== "EDIT") {
        // A restored draft can be cleared before its cloud lookup or its last write finishes.
        const opened = openingDraft.current;
        const openedWithContent = opened.floor === request.replyToPostNumber &&
          Boolean(opened.raw.trim() || (isNewTopic && opened.title.trim()));
        if (openedWithContent) await cloudLookup.current;
        await cloudSave.current;
        if (!mounted.current) return;
        if (openedWithContent && !checkedCloudAtOpen.current && knownCloudSequence.current === null) {
          const lookup = await fetchSingleCloudDraft(cloudDraftKey);
          if (lookup.draft && matchesCloudDraft(lookup.draft, request, opened)) knownCloudSequence.current = lookup.sequence;
          checkedCloudAtOpen.current = true;
        }
        if (mounted.current && knownCloudSequence.current !== null) {
          await deleteCloudDraft(cloudDraftKey, knownCloudSequence.current, true);
          knownCloudSequence.current = null;
        }
      }
      if (mounted.current) finishExit();
    } catch {
      setClearFailure(step);
    } finally {
      closingDraft.current = false;
      setSubmitting(false);
    }
  }, [cloudDraftKey, request, isNewTopic, writeLocal, finishExit]);

  const saveDraftAndCloseSilently = useCallback(async () => {
    if (closingDraft.current) return;
    closingDraft.current = true;
    setShowDiscardConfirm(false);
    setShowExitConfirm(false);
    try {
      if (cloudDraftConflict) {
        // Keep unresolved conflict untouched until user explicitly picks a version next open.
        finishExit();
        return;
      }
      const currentSnap = draftContentRef.current;
      const snapshot = { ...currentSnap };
      const baseSeq = cloudDraftSeqRef.current;
      await saveCurrentLocal();
      // Flush pending cloud sync in the background so closing within 2.8s never desyncs cloud vs local!
      if (
        cloudDraftKey &&
        request.action !== "EDIT" &&
        cloudReady &&
        cloudSavedContentRef.current !== currentSnap
      ) {
        const payload = buildCloudDraftPayload(snapshot);
        void cloudSave.current
          .catch(() => {})
          .then(async () => {
            const nextSeq = await saveCloudDraft({
              draftKey: cloudDraftKey,
              sequence: baseSeq,
              data: payload,
            });
            await saveLocalDraftInRust({
              ...snapshot,
              sequence: nextSeq,
              updatedAt: Date.now(),
            }).catch(() => {});
          })
          .catch(() => {});
      }
      if (mounted.current) finishExit();
    } catch {
      if (mounted.current) setSubmitError("草稿保存失败，请重试");
    } finally {
      closingDraft.current = false;
    }
  }, [
    cloudDraftConflict,
    saveCurrentLocal,
    cloudDraftKey,
    request.action,
    cloudReady,
    buildCloudDraftPayload,
    finishExit,
  ]);

  const requestClose = useCallback(
    (afterProceed?: () => void, confirmedAttachmentLoss = false, confirmedActiveUploadAbort = false) => {
      if (submitting || closingDraft.current || clearFailure) return;
      if (!afterProceed && activePicker !== "NONE") {
        setActivePicker("NONE");
        return;
      }
      pendingProceedRef.current = afterProceed ?? null;
      if (uploading && !confirmedActiveUploadAbort) {
        setShowActiveUploadAbortConfirm(true);
        return;
      }
      if (blockedUploads.length && !confirmedAttachmentLoss) {
        setShowUploadExitConfirm(true);
        return;
      }
      if (request.action === "EDIT") {
        if (hasChangesRef.current) {
          setShowExitConfirm(true);
        } else if (!loadingRawEdit && restoringEdit && editedText.current) {
          void discardAndClose();
        } else {
          finishExit();
        }
        return;
      }
      if (hasChangesRef.current) {
        // Official Discourse-style frictionless auto-save: silently persist local + flush cloud and close!
        void saveDraftAndCloseSilently();
      } else if (hadDraftContent.current || editedText.current || localCopies.current.has(draftKey)) {
        void discardAndClose();
      } else {
        finishExit();
      }
    },
    [
      submitting,
      uploading,
      blockedUploads.length,
      activePicker,
      discardAndClose,
      saveDraftAndCloseSilently,
      finishExit,
      clearFailure,
      request.action,
      loadingRawEdit,
      restoringEdit,
      draftKey,
    ]
  );

  const abortActiveUploadsAndClose = useCallback(() => {
    uploadCancelEpochRef.current += 1;
    for (const uid of activeUploadIdsRef.current) {
      void cancelSiteUploadInRust(uid);
    }
    activeUploadIdsRef.current.clear();
    setUploadingCount(0);
    setActiveUploadKind(null);
    setUploadProgressLabel("");
    setShowActiveUploadAbortConfirm(false);
    const cleaned = stripUploadPlaceholders(rawRef.current);
    rawRef.current = cleaned;
    setRaw(cleaned);
    const nextSnap = { ...draftContentRef.current, raw: cleaned };
    draftContentRef.current = nextSnap;
    if (request.action === "EDIT") {
      const editChanged =
        cleaned !== originalEditRaw ||
        (isEditingOp &&
          (liveMeta.current.title.trim() !== (request.initialTitle ?? "").trim() ||
            Boolean(request.initialCategoryId && liveMeta.current.categoryId !== request.initialCategoryId) ||
            liveMeta.current.tags.join(",") !== (request.initialTags ?? []).join(",")));
      if (editChanged) {
        void writeLocal({ ...nextSnap, sequence: cloudDraftSeqRef.current, updatedAt: Date.now() })
          .catch(() => {})
          .finally(() => {
            if (mounted.current) finishExit();
          });
      } else if (!loadingRawEdit && restoringEdit && editedText.current) {
        void discardAndClose();
      } else {
        finishExit();
      }
      return;
    }
    const stillHasDraft =
      !(isNewTopic && Boolean(lastAppliedTemplate) && cleaned.trim() === lastAppliedTemplate.trim() && !liveMeta.current.title.trim() && liveMeta.current.tags.length === 0) &&
      Boolean(cleaned.trim() || (isNewTopic && liveMeta.current.title.trim()));
    if (stillHasDraft) {
      void saveDraftAndCloseSilently();
    } else if (hadDraftContent.current || editedText.current || localCopies.current.has(draftKey)) {
      void discardAndClose();
    } else {
      finishExit();
    }
  }, [
    request.action,
    request.initialTitle,
    request.initialCategoryId,
    request.initialTags,
    originalEditRaw,
    isEditingOp,
    writeLocal,
    finishExit,
    loadingRawEdit,
    restoringEdit,
    discardAndClose,
    isNewTopic,
    lastAppliedTemplate,
    saveDraftAndCloseSilently,
    draftKey,
  ]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    if (isDrawer || showLotteryConfirm || showReplyCostConfirm || showExitConfirm || showDiscardConfirm || showUploadExitConfirm || showActiveUploadAbortConfirm) return;
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (inlineSuggestRef.current) {
          setInlineSuggest(null);
          return;
        }
        requestCloseRef.current();
      }
    };
    window.addEventListener("keydown", onWinKeyDown);
    return () => window.removeEventListener("keydown", onWinKeyDown);
  }, [isDrawer, showLotteryConfirm, showReplyCostConfirm, showExitConfirm, showDiscardConfirm, showUploadExitConfirm, showActiveUploadAbortConfirm]);

  useEffect(() => {
    if (!exitGuardRef) return;
    const handler = (proceed: () => void) => requestCloseRef.current(proceed);
    exitGuardRef.current = handler;
    return () => {
      if (exitGuardRef.current === handler) {
        exitGuardRef.current = null;
      }
    };
  }, [exitGuardRef]);

  const showTitleError = submitAttempted && Boolean(titleErrorMsg);
  const showTagError = submitAttempted && Boolean(tagErrorMsg);
  const showBodyError = submitAttempted && Boolean(bodyErrorMsg);

  // Auto-dismiss recent-upload scale bar immediately when the image markdown is deleted from the editor
  const activeUploadedImg = useMemo(() => {
    if (!uploadedImg) return null;
    if (raw.includes(uploadedImg.shortUrl) || raw.includes(uploadedImg.snippet)) {
      return uploadedImg;
    }
    return null;
  }, [uploadedImg, raw]);

  useEffect(() => {
    if (uploadedImg && !activeUploadedImg) {
      setUploadedImg(null);
    }
  }, [uploadedImg, activeUploadedImg]);

  const insertAroundSelection = useCallback((before: string, after = "", placeholder = "") => {
    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    if (!el) {
      const inner = placeholder || "";
      const next = `${cur}${before}${inner}${after}`;
      rawRef.current = next;
      setRaw(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const selected = cur.slice(start, end);
    const bodyText = selected || placeholder;
    const next = `${cur.slice(0, start)}${before}${bodyText}${after}${cur.slice(end)}`;
    rawRef.current = next;
    setRaw(next);
    requestAnimationFrame(() => {
      el.focus();
      if (!selected && placeholder) {
        el.setSelectionRange(start + before.length, start + before.length + placeholder.length);
      } else {
        const cursor = start + before.length + bodyText.length;
        el.setSelectionRange(cursor, cursor);
      }
    });
  }, []);

  const insertBlockSnippet = useCallback((block: string, selectToken?: string) => {
    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    const start = el ? (el.selectionStart ?? cur.length) : cur.length;
    const end = el ? (el.selectionEnd ?? cur.length) : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const lead =
      before.length === 0
        ? ""
        : before.endsWith("\n\n")
          ? ""
          : before.endsWith("\n")
            ? "\n"
            : "\n\n";
    const trail = after.length === 0 || after.startsWith("\n") ? "\n" : "\n\n";
    const inserted = `${lead}${block}${trail}`;
    const next = `${before}${inserted}${after}`;
    rawRef.current = next;
    setRaw(next);
    if (el) {
      requestAnimationFrame(() => {
        el.focus();
        if (selectToken) {
          const idx = inserted.indexOf(selectToken);
          if (idx >= 0) {
            el.setSelectionRange(start + idx, start + idx + selectToken.length);
            return;
          }
        }
        const cursor = start + inserted.length;
        el.setSelectionRange(cursor, cursor);
      });
    }
  }, []);

  const prefixSelectedLines = useCallback((prefix: string, placeholder: string) => {
    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    if (!el) {
      const lead = cur.length > 0 && !cur.endsWith("\n") ? "\n" : "";
      const next = `${cur}${lead}${prefix}${placeholder}`;
      rawRef.current = next;
      setRaw(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    if (end > start) {
      const lineStart = cur.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const selectedBlock = cur.slice(lineStart, end);
      const prefixed = selectedBlock
        .split("\n")
        .map((line) => `${prefix}${line}`)
        .join("\n");
      const next = `${cur.slice(0, lineStart)}${prefixed}${cur.slice(end)}`;
      rawRef.current = next;
      setRaw(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(lineStart + prefixed.length, lineStart + prefixed.length);
      });
      return;
    }
    const before = cur.slice(0, start);
    const needNewline = before.length > 0 && !before.endsWith("\n");
    const inserted = `${needNewline ? "\n" : ""}${prefix}${placeholder}`;
    const next = `${before}${inserted}${cur.slice(end)}`;
    rawRef.current = next;
    setRaw(next);
    requestAnimationFrame(() => {
      el.focus();
      const phStart = start + inserted.length - placeholder.length;
      el.setSelectionRange(phStart, phStart + placeholder.length);
    });
  }, []);

  const insertTextAtCursor = useCallback((text: string) => {
    if (!text) return;
    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    if (!el) {
      const next = `${cur}${text}`;
      rawRef.current = next;
      setRaw(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
    rawRef.current = next;
    setRaw(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + text.length;
      el.setSelectionRange(cursor, cursor);
    });
  }, []);

  const wrapSelectionWithUrl = useCallback((url: string): boolean => {
    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    if (!el) return false;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end <= start) return false;
    const selected = cur.slice(start, end);
    if (!selected.trim() || /^https?:\/\/\S+$/i.test(selected.trim()) || selected.includes("\n")) {
      return false;
    }
    const wrapped = `[${selected}](${url})`;
    const next = `${cur.slice(0, start)}${wrapped}${cur.slice(end)}`;
    rawRef.current = next;
    setRaw(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + wrapped.length;
      el.setSelectionRange(cursor, cursor);
    });
    return true;
  }, []);

  const uploadBatch = useCallback(async (files: PreparedUploadFile[]) => {
    if (!mounted.current) return;
    for (const file of files) {
      if (file.localPreviewUrl) createdBlobUrlsRef.current.add(file.localPreviewUrl);
    }
    if (uploadPaused.current) {
      setBlockedUploads(prev => [...prev, ...files]);
      return;
    }
    setSubmitError(null);

    // 1. Insert instant inline placeholders at the exact cursor position (official Discourse UX)
    const batchEpoch = uploadCancelEpochRef.current;
    const entries = files.map((file) => {
      uploadSeqRef.current += 1;
      const tag = `uploading-${uploadSeqRef.current}`;
      const uploadId = `up-${Date.now()}-${uploadSeqRef.current}`;
      const placeholder = buildUploadPlaceholder(file.filename, file.isImage, tag);
      return { file, placeholder, uploadId };
    });

    const el = bodyTextareaRef.current;
    const cur = rawRef.current;
    const start = el ? (el.selectionStart ?? cur.length) : cur.length;
    const end = el ? (el.selectionEnd ?? cur.length) : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const needLeadNl = before.length > 0 && !before.endsWith("\n");
    const needTrailNl = after.length > 0 && !after.startsWith("\n");
    const block = `${needLeadNl ? "\n" : ""}${entries.map((e) => e.placeholder).join("\n")}${needTrailNl ? "\n" : "\n"}`;
    const nextWithPlaceholders = `${before}${block}${after}`;
    rawRef.current = nextWithPlaceholders;
    setRaw(nextWithPlaceholders);

    if (el) {
      requestAnimationFrame(() => {
        el.focus();
        const cursor = start + block.length;
        el.setSelectionRange(cursor, cursor);
      });
    }

    const total = entries.length;
    let completed = 0;

    try {
      for (const { file, placeholder, uploadId } of entries) {
        if (!mounted.current || uploadCancelEpochRef.current !== batchEpoch) return;
        completed += 1;
        setUploadProgressLabel(
          total > 1 ? `正在上传 (${completed}/${total})...` : "正在上传..."
        );
        activeUploadIdsRef.current.add(uploadId);
        try {
          const uploaded = await uploadMediaToSite(
            file.filename,
            file.mime || "application/octet-stream",
            file.dataBase64,
            undefined,
            undefined,
            uploadId
          );
          activeUploadIdsRef.current.delete(uploadId);
          if (!mounted.current || uploadCancelEpochRef.current !== batchEpoch) return;
          const snippet = formatUploadedMarkdown(uploaded, file.isImage);
          const safeName = uploaded.originalFilename.replace(/[[\]|]/g, "_");
          const resolvedCdnUrl = resolveForumAssetUrl(uploaded.url);
          const previewUrl =
            file.localPreviewUrl ||
            (resolvedCdnUrl && !resolvedCdnUrl.includes("/uploads/short-url/")
              ? resolvedCdnUrl
              : undefined);
          if (file.isImage && previewUrl) {
            setUploadedPreviewMap((prev) => ({
              ...prev,
              [uploaded.shortUrl]: previewUrl,
              ...(uploaded.url ? { [uploaded.url]: previewUrl } : {}),
              ...(resolvedCdnUrl ? { [resolvedCdnUrl]: previewUrl } : {}),
            }));
          }
          setRaw((prev) => {
            const next = prev.includes(placeholder)
              ? prev.replace(placeholder, snippet)
              : `${prev}${prev.endsWith("\n") || !prev ? "" : "\n"}${snippet}\n`;
            rawRef.current = next;
            return next;
          });
          if (file.isImage && uploaded.width > 0) {
            setUploadedImg({
              filename: safeName,
              shortUrl: uploaded.shortUrl,
              width: uploaded.width,
              height: uploaded.height,
              snippet,
              scale: "100%",
            });
          }
        } catch (err: any) {
          activeUploadIdsRef.current.delete(uploadId);
          if (!mounted.current || uploadCancelEpochRef.current !== batchEpoch) return;
          const paused = err instanceof SiteError && err.retryReadAfterVerification;
          const pending = paused ? entries.slice(completed - 1) : [{ file, placeholder }];
          setRaw(prev => {
            let next = prev;
            for (const item of pending) {
              next = next.replace('\n' + item.placeholder + '\n', '\n')
                .replace(item.placeholder + '\n', '').replace('\n' + item.placeholder, '').replace(item.placeholder, '');
            }
            rawRef.current = next;
            return next;
          });
          if (paused) {
            uploadPaused.current = true;
            verifiedAtUploadBlock.current = currentVerification.current;
            setBlockedUploads(prev => [...prev, ...pending.map(item => item.file)]);
            break;
          }
          setSubmitError(err?.message || "上传失败，请重试");
        }
      }
    } finally {
      if (mounted.current && uploadCancelEpochRef.current === batchEpoch) setUploadProgressLabel("");
    }
  }, []);

  const uploadPreparedFiles = useCallback(
    (files: PreparedUploadFile[], kind?: "image" | "attachment") => {
      if (!files.length) return;
      const batchEpoch = uploadCancelEpochRef.current;
      const resolvedKind = kind ?? (files.every((f) => f.isImage) ? "image" : "attachment");
      setActiveUploadKind(resolvedKind);
      setUploadingCount(count => count + 1);
      const batch = uploadQueue.current.then(() => {
        if (uploadCancelEpochRef.current !== batchEpoch) return;
        return uploadBatch(files);
      }).catch(() => {
        if (mounted.current && uploadCancelEpochRef.current === batchEpoch) setSubmitError("上传失败，请重试");
      }).finally(() => {
        if (mounted.current && uploadCancelEpochRef.current === batchEpoch) {
          setUploadingCount(count => {
            const next = Math.max(0, count - 1);
            if (next === 0) setActiveUploadKind(null);
            return next;
          });
        }
      });
      uploadQueue.current = batch;
      return batch;
    },
    [uploadBatch]
  );

  // One-shot auto-resume for 403/429-challenged uploads once verification passes.
  // Safe because challenged uploads were rejected at Cloudflare edge before Discourse
  // received the file, and this NEVER auto-publishes the reply/topic itself.
  useEffect(() => {
    if (
      !lastVerifiedAtMs ||
      !blockedUploads.length ||
      !uploadPaused.current ||
      uploading ||
      lastVerifiedAtMs === verifiedAtUploadBlock.current ||
      autoResumedUploadVerifyAt.current === lastVerifiedAtMs
    ) {
      return;
    }
    autoResumedUploadVerifyAt.current = lastVerifiedAtMs;
    uploadPaused.current = false;
    const pendingFiles = blockedUploads;
    setBlockedUploads([]);
    void uploadPreparedFiles(pendingFiles);
  }, [lastVerifiedAtMs, blockedUploads, uploading, uploadPreparedFiles]);

  // Listen for native OS file drag-and-drop (Finder / Desktop / Explorer) via Tauri 2 webview dragDropEvent
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const webview = getCurrentWebview();
        const off = await webview.onDragDropEvent((event) => {
          if (!active) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setIsDragActive(true);
          } else if (payload.type === "leave") {
            setIsDragActive(false);
          } else if (payload.type === "drop") {
            setIsDragActive(false);
            if (payload.paths && payload.paths.length > 0) {
              void prepareDroppedPaths(payload.paths).then((prepared) => {
                if (active && prepared.length > 0) {
                  void uploadPreparedFiles(prepared);
                }
              });
            }
          }
        });
        if (active) {
          unlisten = off;
        } else {
          off();
        }
      } catch {
        // Non-Tauri environment fallback uses HTML5 onDrop
      }
    })();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [uploadPreparedFiles]);

  const handleImageFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (fileList.length === 0) return;
    const imageFiles = fileList.filter((f) => isImageMimeOrName(f.type || "", f.name || ""));
    if (imageFiles.length < fileList.length) {
      setSubmitError("图片上传仅支持图片格式，其他文件请点击旁边的「上传附件」按钮");
    }
    if (imageFiles.length === 0) return;
    const prepared = await Promise.all(imageFiles.map((f, idx) => fileToPreparedUpload(f, idx)));
    void uploadPreparedFiles(prepared, "image");
  }, [uploadPreparedFiles]);

  const handleAttachmentFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (fileList.length === 0) return;
    const prepared = await Promise.all(fileList.map((f, idx) => fileToPreparedUpload(f, idx)));
    void uploadPreparedFiles(prepared, "attachment");
  }, [uploadPreparedFiles]);

  const handleComposerDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isDragActive) setIsDragActive(true);
    }
  };

  const handleComposerDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDragActive(false);
    }
  };

  const handleComposerDrop = (e: React.DragEvent) => {
    const files = extractSyncClipboardFiles(e.dataTransfer);
    setIsDragActive(false);
    if (files.length === 0) return;
    e.preventDefault();
    void Promise.all(files.map((f, idx) => fileToPreparedUpload(f, idx))).then((prepared) => {
      if (prepared.length > 0) {
        void uploadPreparedFiles(prepared);
      }
    });
  };

  // Debounce live preview input in SPLIT mode + pause completely during IME composition.
  // Flush immediately (0ms) when switching into SPLIT/PREVIEW, clearing to empty, or hydrating initial/remote raw.
  useEffect(() => {
    const prevMode = prevPreviewViewModeRef.current;
    prevPreviewViewModeRef.current = viewMode;
    if (viewMode === "SOURCE") return;

    if (prevMode !== viewMode || !raw.trim() || !editedText.current) {
      if (previewRawRef.current !== raw) {
        previewRawRef.current = raw;
        setPreviewRaw(raw);
      }
      return;
    }

    if (isBodyComposing) return;
    if (previewRawRef.current === raw) return;

    const delayMs = computeComposerPreviewDebounceMs(raw.length);
    const timer = setTimeout(() => {
      if (isBodyComposingRef.current) return;
      previewRawRef.current = raw;
      setPreviewRaw(raw);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [raw, viewMode, isBodyComposing]);

  // Resolve any Discourse `upload://...` short URLs in markdown via official `POST /uploads/lookup-urls`
  // keyed to debounced `previewRaw` so typing never fires per-keystroke regex scans or partial-token lookups.
  useEffect(() => {
    if (viewMode === "SOURCE" || !previewRaw.includes("upload://")) return;
    const matches = previewRaw.match(/upload:\/\/[^\s)"'<>]+/g);
    if (!matches || matches.length === 0) return;

    const cachedHits: Record<string, string> = {};
    const missing: string[] = [];
    for (const token of new Set(matches)) {
      if (uploadedPreviewMap[token]) continue;
      const cached = getCachedUploadShortUrl(token);
      if (cached) {
        cachedHits[token] = cached;
      } else if (!attemptedShortUrlsRef.current.has(token)) {
        missing.push(token);
      }
    }
    if (Object.keys(cachedHits).length > 0) {
      setUploadedPreviewMap((prev) => ({ ...prev, ...cachedHits }));
    }
    if (missing.length === 0) return;

    let cancelled = false;
    const runLookup = () => {
      if (cancelled) return;
      missing.forEach((u) => attemptedShortUrlsRef.current.add(u));
      void lookupUploadShortUrls(missing).then((resolved) => {
        if (cancelled || Object.keys(resolved).length === 0) return;
        setUploadedPreviewMap((prev) => ({ ...prev, ...resolved }));
      });
    };

    if (!editedText.current) {
      runLookup();
      return () => {
        cancelled = true;
      };
    }

    const timer = setTimeout(runLookup, COMPOSER_UPLOAD_LOOKUP_SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [viewMode, previewRaw, uploadedPreviewMap]);

  const previewHtml = useMemo(() => {
    if (viewMode === "SOURCE" || !previewRaw.trim()) return "";
    return prepareCookedHtml(renderDiscourseMarkdownPreview(previewRaw, uploadedPreviewMap), {
      localPreviewUrls: Object.values(uploadedPreviewMap),
    });
  }, [viewMode, previewRaw, uploadedPreviewMap]);

  const mergedInlineEmojiPool = useMemo(() => {
    const seenCodes = new Set<string>();
    const pool: Array<{ code: string; label: string; codeLower: string; labelLower: string }> = [];
    for (const sc of SITE_SHORTCODE_EMOJIS) {
      const codeLower = sc.code.toLowerCase();
      seenCodes.add(codeLower);
      pool.push({ code: sc.code, label: sc.label, codeLower, labelLower: sc.label.toLowerCase() });
    }
    for (const ce of siteCustomEmojis) {
      const code = `:${ce.name}:`;
      const codeLower = code.toLowerCase();
      if (!seenCodes.has(codeLower)) {
        seenCodes.add(codeLower);
        const label = ce.group || ce.name;
        pool.push({ code, label, codeLower, labelLower: label.toLowerCase() });
      }
    }
    return pool;
  }, [siteCustomEmojis]);

  const customEmojiGroups = useMemo(
    () => Array.from(new Set(siteCustomEmojis.map((e) => e.group).filter(Boolean))),
    [siteCustomEmojis]
  );

  const normalizedEmojiQuery = deferredEmojiSearch.trim().toLowerCase();

  const filteredEmojiShortcodes = useMemo(
    () =>
      normalizedEmojiQuery
        ? SITE_SHORTCODE_EMOJIS.filter(
            (sc) =>
              sc.code.toLowerCase().includes(normalizedEmojiQuery) ||
              sc.label.toLowerCase().includes(normalizedEmojiQuery)
          )
        : SITE_SHORTCODE_EMOJIS,
    [normalizedEmojiQuery]
  );

  const filteredCustomEmojis = useMemo(
    () =>
      siteCustomEmojis.filter((e) => {
        if (normalizedEmojiQuery) {
          return (
            e.name.toLowerCase().includes(normalizedEmojiQuery) ||
            e.group.toLowerCase().includes(normalizedEmojiQuery)
          );
        }
        if (emojiCategory === "CUSTOM_ALL") return true;
        return e.group === emojiCategory;
      }),
    [siteCustomEmojis, normalizedEmojiQuery, emojiCategory]
  );

  const syncInlineSuggestForText = useCallback(
    (val: string, caret: number) => {
      const match = detectInlineComposerTrigger(val, caret);
      if (match?.kind === "MENTION") {
        const { query: q, startIdx, endIdx } = match;
        setInlineSuggest((prev) => {
          const sameQuery = prev?.kind === "MENTION" && prev.query === q;
          const sameToken = prev?.kind === "MENTION" && prev.startIdx === startIdx;
          const needle = q.trim().toLowerCase();
          const carriedItems = sameQuery
            ? prev.items
            : sameToken && prev.items.length > 0
              ? prev.items.filter(
                  (u) =>
                    !needle ||
                    u.username.toLowerCase().includes(needle) ||
                    (u.name ? u.name.toLowerCase().includes(needle) : false)
                )
              : filterLocalMentionCandidates(q);
          return {
            kind: "MENTION",
            query: q,
            startIdx,
            endIdx,
            items: carriedItems,
            active: 0,
            loading: sameQuery ? prev.loading : true,
          };
        });
        return;
      }
      if (match?.kind === "EMOJI") {
        const { query: q, startIdx, endIdx } = match;
        const matches: Array<{ code: string; label: string }> = [];
        for (let i = 0; i < mergedInlineEmojiPool.length; i += 1) {
          const sc = mergedInlineEmojiPool[i];
          if (sc.codeLower.includes(q) || sc.labelLower.includes(q)) {
            matches.push({ code: sc.code, label: sc.label });
            if (matches.length >= 8) break;
          }
        }
        if (matches.length > 0) {
          setInlineSuggest({
            kind: "EMOJI",
            query: q,
            startIdx,
            endIdx,
            items: matches,
            active: 0,
          });
          return;
        }
      }
      if (inlineSuggestRef.current !== null) {
        setInlineSuggest(null);
      }
    },
    [filterLocalMentionCandidates, mergedInlineEmojiPool]
  );

  const clearCloudDraftAfterPendingReview = useCallback(async () => {
    if (!cloudDraftKey) return;
    // Discourse backend clears cloud drafts automatically on immediate PostCreator#create,
    // but leaves them intact when NewPostManager#enqueue puts a post into pending review.
    // Match Discourse Web (`composer.js` destroyDraft) while never clobbering another floor's reply draft.
    await cloudLookup.current.catch(() => {});
    const canDelete =
      request.action === "NEW_TOPIC"
        ? knownCloudSequence.current !== null ||
          cloudSavedContent !== null ||
          Boolean(savedDraft) ||
          cloudDraftSeqRef.current > 0
        : knownCloudSequence.current !== null;
    if (!canDelete) return;
    const seq = knownCloudSequence.current ?? cloudDraftSeqRef.current;
    try {
      await deleteCloudDraft(cloudDraftKey, seq);
      knownCloudSequence.current = null;
    } catch {
      try {
        const latest = await fetchSingleCloudDraft(cloudDraftKey);
        if (
          latest.draft &&
          (request.action === "NEW_TOPIC" ||
            (latest.draft.replyToPostNumber ?? null) === (request.replyToPostNumber ?? null))
        ) {
          await deleteCloudDraft(cloudDraftKey, latest.sequence);
          knownCloudSequence.current = null;
        }
      } catch {
        // Best-effort: never block or fail an already-enqueued submission
      }
    }
  }, [cloudDraftKey, request.action, request.replyToPostNumber, cloudSavedContent, savedDraft]);

  const executePublish = async () => {
    if (publishInFlight.current) return;
    publishInFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);
    tagsLoadingHintShownRef.current = false;
    setSubmitNeedsVerification(false);
    const now = Date.now();
    const composerOpenDurationMs = Math.max(1000, now - composerOpenedAtRef.current);
    const typingDurationMs = firstTypedAtRef.current
      ? Math.max(800, Math.min(composerOpenDurationMs, now - firstTypedAtRef.current))
      : Math.max(800, Math.min(composerOpenDurationMs, raw.length * 45));
    try {
      // Persist even when Send beats the local debounce. Finish any earlier cloud write before publishing.
      if (request.action !== "EDIT" && localSavedContent !== draftContent) await saveCurrentLocal().catch(() => {});
      await cloudSave.current;
      if (!mounted.current) return;
      if (request.action === "NEW_TOPIC") {
        const res = await publishTopic({
          title,
          raw,
          categoryId,
          tags,
          typingDurationMs,
          composerOpenDurationMs,
        });
        closingDraft.current = true;
        await writeLocal(null).catch(() => {});
        if (res.pendingReview) {
          await clearCloudDraftAfterPendingReview();
        }
        onPublished({ topicId: res.topicId, pendingReview: res.pendingReview });
      } else if (request.action === "REPLY" && request.topicId) {
        const res = await publishReply({
          topicId: request.topicId,
          raw,
          replyToPostNumber: request.replyToPostNumber,
          typingDurationMs,
          composerOpenDurationMs,
        });
        closingDraft.current = true;
        await writeLocal(null).catch(() => {});
        if (res.pendingReview) {
          await clearCloudDraftAfterPendingReview();
        }
        onPublished({
          topicId: request.topicId,
          post: res.post,
          pendingReview: res.pendingReview,
        });
      } else if (request.action === "EDIT" && request.postId && request.topicId) {
        if (isEditingOp) {
          const before = originalMeta.current;
          const changes: { title?: string; categoryId?: number; tags?: string[] } = {};
          if (title.trim() !== before.title.trim()) changes.title = title.trim();
          if (categoryId !== before.categoryId && before.categoryId != null) changes.categoryId = categoryId;
          if (tags.join(",") !== before.tags.join(",")) changes.tags = tags;
          if (Object.keys(changes).length) {
            const serverTitle = await updateTopicMetadata(request.topicId, changes);
            if (serverTitle && changes.title !== undefined) {
              changes.title = serverTitle;
              setTitle(serverTitle);
            }
            originalMeta.current = { title: changes.title ?? title, categoryId, tags };
            onTopicEdited(request.topicId, changes);
          }
        }
        const updated = raw !== originalEditRaw ? await updateExistingPost({
          postId: request.postId,
          topicId: request.topicId,
          raw,
          editReason: editReason.trim() || undefined,
        }) : null;
        if (restoringEdit) await writeLocal(null).catch(() => {});
        onPublished({ topicId: request.topicId, post: updated });
      }
    } catch (err: any) {
      closingDraft.current = false;
      setSubmitNeedsVerification(err instanceof SiteError && err.retryReadAfterVerification);
      setSubmitError(err?.message || "提交未完成，编辑内容已保留");
    } finally {
      publishInFlight.current = false;
      setSubmitting(false);
    }
  };

  const contextFloor = request.replyToPostNumber ?? request.postNumber ?? 1;
  const [contextDetail, setContextDetail] = useState(() =>
    request.topicId ? getCachedTopicDetail(request.topicId) : null
  );
  useEffect(() => {
    const tid = request.topicId;
    if (!tid || request.action === "NEW_TOPIC") return;
    const cached = getCachedTopicDetail(tid);
    if (cached?.posts.some((p) => p.postNumber === contextFloor)) {
      setContextDetail(cached);
      return;
    }
    let cancelled = false;
    fetchTopicDetail(tid, { targetPostNumber: contextFloor, trackVisit: false })
      .then((detail) => { if (!cancelled) setContextDetail(detail); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [request.topicId, request.action, request.replyToUsername, request.replyToAvatarTemplate, request.topicTitle, contextFloor]);

  const detail = contextDetail?.id === request.topicId ? contextDetail : null;
  const effectiveReplyCost = Math.max(0, request.replyCost ?? detail?.replyCost ?? 0);
  const effectiveIsLotteryTopic = Boolean(
    request.isLotteryTopic ?? isLotteryTopicTags(detail?.tags)
  );
  const effectiveHasParticipated = Boolean(
    request.hasParticipated ?? hasViewerParticipatedInTopic(detail, currentUser)
  );
  const showReplyLotteryBanner =
    request.action === "REPLY" && (effectiveReplyCost > 0 || effectiveIsLotteryTopic);

  const handleAttemptSubmit = async () => {
    if (uploading || hasUnfinishedPlaceholder) {
      setSubmitError("附件仍在上传，请等待完成或取消上传后再发送");
      return;
    }
    if (cloudDraftConflict || submitting || blockedUploads.length > 0 || rawReadFailed || loadingRawEdit) return;
    if (validateTags && tagsLoading) {
      tagsLoadingHintShownRef.current = true;
      setSubmitError("正在核验当前版块标签规则，请稍候再点发布");
      return;
    }
    if (titleErrorMsg || tagErrorMsg || bodyErrorMsg) {
      setSubmitAttempted(true);
      if (titleErrorMsg) {
        titleInputRef.current?.focus();
      } else if (tagErrorMsg) {
        setActivePicker("TAG");
      } else if (bodyErrorMsg) {
        setViewMode("SOURCE");
        bodyTextareaRef.current?.focus();
      }
      return;
    }

    // Linux.do site rule: publishing a new topic with `抽奖` tag costs 20 community points
    if (
      isNewTopic &&
      tags.some((t) => t.trim().toLowerCase() === "抽奖") &&
      !showLotteryConfirm
    ) {
      setShowLotteryConfirm(true);
      return;
    }

    // Reply participation cost secondary confirmation (`reply_cost > 0`)
    if (
      request.action === "REPLY" &&
      effectiveReplyCost > 0 &&
      !showReplyCostConfirm
    ) {
      setShowReplyCostConfirm(true);
      return;
    }

    await executePublish();
  };

  // Tag options combined with selected tags + search filtering (1:1 aligned with ComposerTagPicker in ComposerPickers.kt)
  const cleanTagQuery = tagQuery.trim().replace(/^#/, "").trim();
  const mergedTagOptions: TagChoiceOption[] = useMemo(() => {
    const map = new Map<string, TagChoiceOption>();
    for (const name of tags) {
      const match = tagChoices.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
      map.set(name.toLowerCase(), match ?? { name, count: 0 });
    }
    for (const opt of tagChoices.options) {
      if (!map.has(opt.name.toLowerCase())) {
        map.set(opt.name.toLowerCase(), opt);
      }
    }
    const base = Array.from(map.values());
    if (!cleanTagQuery) return base;
    const qLower = cleanTagQuery.toLowerCase();
    return base
      .filter((o) => o.name.toLowerCase().includes(qLower))
      .sort((a, b) => {
        const exactA = a.name.toLowerCase() === qLower ? 1 : 0;
        const exactB = b.name.toLowerCase() === qLower ? 1 : 0;
        if (exactA !== exactB) return exactB - exactA;
        const startA = a.name.toLowerCase().startsWith(qLower) ? 1 : 0;
        const startB = b.name.toLowerCase().startsWith(qLower) ? 1 : 0;
        if (startA !== startB) return startB - startA;
        return b.count - a.count;
      });
  }, [tags, tagChoices.options, cleanTagQuery]);

  const canCreateNewTag =
    Boolean(tagChoices.canCreateTag) &&
    cleanTagQuery.length > 0 &&
    !mergedTagOptions.some((o) => o.name.toLowerCase() === cleanTagQuery.toLowerCase()) &&
    !tagChoices.forbiddenMessage &&
    !tagChoices.requiredGroup &&
    tags.length < MAX_TAGS;

  const categoryRows = useMemo(() => {
    const rows: CategoryMeta[][] = [];
    for (let i = 0; i < postableTopCategories.length; i += 3) {
      rows.push(postableTopCategories.slice(i, i + 3));
    }
    return rows;
  }, [postableTopCategories]);

  const tagRows = useMemo(() => {
    const rows: TagChoiceOption[][] = [];
    for (let i = 0; i < mergedTagOptions.length; i += 3) {
      rows.push(mergedTagOptions.slice(i, i + 3));
    }
    return rows;
  }, [mergedTagOptions]);

  const headerTitle =
    request.action === "NEW_TOPIC"
      ? "新话题"
      : isEditingOp
        ? "编辑话题"
        : request.action === "EDIT"
          ? `编辑回复 · #${request.postNumber || 1} 楼`
          : request.replyToPostNumber
            ? isDrawer
              ? `回复 ${request.replyToDisplayName || `@${request.replyToUsername || ""}`} · #${request.replyToPostNumber} 楼`
              : "回复"
            : "回复话题";

  const author = useMemo(
    () => detail?.posts.find((post) => post.postNumber === contextFloor),
    [detail?.posts, contextFloor]
  );
  const effectiveTopicTitle = request.topicTitle || detail?.title || "";
  const effectiveReplyUsername = request.replyToUsername || author?.username || "";
  const effectiveReplyDisplayName = request.replyToDisplayName || author?.displayName;
  const effectiveAvatarTemplate = request.replyToAvatarTemplate || author?.avatarTemplate || "";
  const effectiveAnimatedAvatar = request.replyToAnimatedAvatar ?? author?.animatedAvatar ?? null;

  const actionLabel =
    request.action === "NEW_TOPIC" ? "发布" : request.action === "EDIT" ? "保存" : "发送";

  const catVis = useMemo(
    () => resolveCategoryVisual(activeCategory?.name || "", activeCategory?.colorHex),
    [activeCategory?.name, activeCategory?.colorHex]
  );

  const handleAttemptSubmitRef = useRef(handleAttemptSubmit);
  handleAttemptSubmitRef.current = handleAttemptSubmit;
  useEffect(() => {
    if (showLotteryConfirm || showReplyCostConfirm || showExitConfirm || showDiscardConfirm || showUploadExitConfirm) return;
    const onSubmitKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter") {
        if (typeof document !== "undefined" && document.querySelector("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        void handleAttemptSubmitRef.current();
      }
    };
    window.addEventListener("keydown", onSubmitKeyDown);
    return () => window.removeEventListener("keydown", onSubmitKeyDown);
  }, [showLotteryConfirm, showReplyCostConfirm, showExitConfirm, showDiscardConfirm, showUploadExitConfirm]);
  const handleCloseClick = useCallback(() => {
    requestCloseRef.current();
  }, []);
  const handlePublishClick = useCallback(() => {
    void handleAttemptSubmitRef.current();
  }, []);
  const handleSelectViewMode = useCallback((mode: "SOURCE" | "SPLIT" | "PREVIEW") => {
    if (mode !== "SOURCE") {
      previewRawRef.current = rawRef.current;
      setPreviewRaw(rawRef.current);
    }
    setViewMode(mode);
    if (mode === "SOURCE" || mode === "SPLIT") {
      try {
        localStorage.setItem(COMPOSER_VIEW_MODE_STORAGE_KEY, mode);
      } catch {
        // ignore
      }
    }
  }, []);
  const handleToggleReplyQuoteExpanded = useCallback(() => {
    setReplyQuoteExpanded((v) => !v);
  }, []);
  const handleToggleCategoryPicker = useCallback(() => {
    setFocusedParentId(activeCategory?.parentId ?? activeCategory?.id ?? 4);
    setActivePicker((p) => (p === "CATEGORY" ? "NONE" : "CATEGORY"));
  }, [activeCategory?.parentId, activeCategory?.id]);
  const handleRemoveTag = useCallback((tg: string) => {
    setTags((prev) => prev.filter((x) => x !== tg));
  }, []);
  const handleToggleTagPicker = useCallback(() => {
    setActivePicker((p) => (p === "TAG" ? "NONE" : "TAG"));
  }, []);
  const handleTogglePicker = useCallback((picker: ComposerPickerKind) => {
    setActivePicker((p) => (p === picker ? "NONE" : picker));
  }, []);
  const handleOpenLinkPicker = useCallback(() => {
    setActivePicker((p) => {
      if (p === "LINK") return "NONE";
      setLinkMode("TOPIC");
      return "LINK";
    });
  }, []);
  const handleOptimizePangu = useCallback(() => {
    setRaw((prev) => {
      const next = optimizePanguSpacing(prev);
      rawRef.current = next;
      return next;
    });
  }, []);
  const handleToggleMoreTools = useCallback(() => {
    setActivePicker((p) =>
      p === "MORE" || p === "FORUM_TEMPLATE" || p === "FORUM_DATE" ? "NONE" : "MORE"
    );
  }, []);
  const handleRequestDiscard = useCallback(() => {
    setShowDiscardConfirm(true);
  }, []);

  const footerCharCount = useMemo(
    () => countTrimmedCodePoints(raw.length > 2000 ? deferredRaw : raw),
    [raw.length > 2000 ? deferredRaw : raw]
  );
  const footerStatusText = uploading
    ? uploadProgressLabel || "正在上传..."
    : cloudSavedContent === draftContent && localSavedContent === draftContent && request.action !== "EDIT"
      ? "草稿已同步至云端与本地 · 关闭自动保留"
      : localSavedContent === draftContent && request.action !== "EDIT"
        ? "草稿已自动保存 · 关闭自动保留"
        : "支持 Markdown、Callout、代码高亮、公式与粘贴/拖拽图片或附件";
  const showDiscardButton =
    request.action !== "EDIT" &&
    (hasDraftContent || localCopies.current.has(draftKey) || knownCloudSequence.current !== null || Boolean(cloudDraftConflict));
  const publishDisabled = Boolean(cloudDraftConflict) || submitting || uploading || hasUnfinishedPlaceholder || blockedUploads.length > 0 || rawReadFailed || loadingRawEdit;
  const publishTitle = submitting
    ? "提交中"
    : uploading || hasUnfinishedPlaceholder
      ? "附件仍在上传，请等待完成或取消上传后再发送"
      : validateTags && tagsLoading
        ? "正在核验版块标签规则，请稍候"
        : actionLabel;
  const publishAriaBusy = submitting || (validateTags && tagsLoading);
  const showDrawerAvatar = Boolean(
    isDrawer && effectiveReplyUsername && (request.action === "REPLY" || (request.action === "EDIT" && !isEditingOp))
  );
  const source = request.action === "REPLY" && request.replyToPostNumber ? request.replyToThumbnail : undefined;
  const safeSource = source && /^https:\/\/(?:linux\.do|(?:[a-z0-9-]+\.)*ldstatic\.com)(?::443)?\/[^?#]+\.(?:png|jpe?g|gif|webp|avif|bmp|heic)(?:[?#]|$)/i.test(source)
    ? source : undefined;
  const thumbnail = useForumImageSrc(safeSource, "");
  const replySnippet = safeSource && request.replyToSnippet === "[图片]" ? "" : request.replyToSnippet;
  const drawerSubtitle = isDrawer ? (replySnippet || (safeSource ? "" : effectiveTopicTitle) || "") : "";

  function applyInlineChoice(index: number) {
    if (!inlineSuggest) return;
    const field = bodyTextareaRef.current;
    if (!field || field.selectionStart !== inlineSuggest.endIdx || field.selectionEnd !== inlineSuggest.endIdx) {
      setInlineSuggest(null);
      return;
    }
    const item = inlineSuggest.items[index];
    if (!item) return;
    if ("username" in item) {
      rememberRecentMentionCandidate(item);
    }
    const replacement = ("username" in item ? "@" + item.username : item.code) + " ";
    const nextCaret = inlineSuggest.startIdx + replacement.length;
    const cur = rawRef.current;
    const next = cur.slice(0, inlineSuggest.startIdx) + replacement + cur.slice(inlineSuggest.endIdx);
    rawRef.current = next;
    setRaw(next);
    setInlineSuggest(null);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const editorCore = (
    <>
      {/* 抽屉模式顶部 120fps 可拖拽调节高度手柄（双击恢复默认高度） */}
      {isDrawer && (
        <div
          onMouseDown={startDrawerResize}
          onDoubleClick={() => {
            setDrawerHeight(320);
            if (drawerRef.current) drawerRef.current.style.height = "320px";
            try {
              localStorage.setItem("lindo_composer_drawer_h", "320");
            } catch {
              // ignore
            }
          }}
          title="上下拖拽调节回复区高度（双击恢复默认）"
          className="group absolute inset-x-0 -top-[3px] z-30 flex h-[7px] cursor-row-resize items-center justify-center"
        >
          <div
            className="h-[1px] w-full opacity-0 transition-opacity group-hover:opacity-100"
            style={{ backgroundColor: "var(--brand-gold)" }}
          />
          <div
            className="pointer-events-none absolute top-[2.5px] h-[3px] w-9 rounded-full opacity-55 transition-opacity group-hover:opacity-100"
            style={{ backgroundColor: "var(--ink-tertiary)" }}
          />
        </div>
      )}

      {/* 1. 顶部操作栏（弹窗与半屏抽屉统一清爽无红绿灯占位 — React.memo 隔绝正文输入重绘） */}
      <ComposerHeader
        isDrawer={isDrawer}
        headerTitle={headerTitle}
        drawerSubtitle={drawerSubtitle}
        thumbnail={isDrawer ? thumbnail : undefined}
        showDrawerAvatar={showDrawerAvatar}
        effectiveReplyUsername={effectiveReplyUsername}
        effectiveAvatarTemplate={effectiveAvatarTemplate}
        effectiveAnimatedAvatar={effectiveAnimatedAvatar}
        viewMode={viewMode}
        sheetHeightRatio={sheetHeightRatio}
        submitting={submitting}
        publishDisabled={publishDisabled}
        publishTitle={publishTitle}
        publishAriaBusy={publishAriaBusy}
        actionLabel={actionLabel}
        requestAction={request.action}
        onCloseClick={handleCloseClick}
        onSelectViewMode={handleSelectViewMode}
        onToggleSheetExpanded={toggleSheetExpanded}
        onTogglePresentation={onTogglePresentation}
        onPublishClick={handlePublishClick}
      />

      {/* 回复 / 编辑回复上下文条（React.memo 隔绝正文输入重绘） */}
      {!isDrawer &&
        (request.action === "REPLY" || (request.action === "EDIT" && !isEditingOp)) &&
        (request.replyToPostNumber || effectiveTopicTitle) && (
          <ComposerReplyContext
            action={request.action}
            replyToPostNumber={request.replyToPostNumber}
            replyToSnippet={replySnippet}
            thumbnail={thumbnail}
            effectiveTopicTitle={effectiveTopicTitle}
            effectiveReplyUsername={effectiveReplyUsername}
            effectiveReplyDisplayName={effectiveReplyDisplayName}
            effectiveAvatarTemplate={effectiveAvatarTemplate}
            effectiveAnimatedAvatar={effectiveAnimatedAvatar}
            expanded={replyQuoteExpanded}
            onToggleExpand={handleToggleReplyQuoteExpanded}
          />
        )}

      {/* 抽奖 / 扣点回复参与提示横幅 */}
      {showReplyLotteryBanner && (
        <div
          data-testid="composer-reply-lottery-banner"
          className="lindo-hairline-b flex shrink-0 items-center gap-1.5 px-5 py-1.5 text-[12px] font-medium"
          style={{
            backgroundColor: "color-mix(in srgb, var(--brand-gold) 10%, var(--subtle-surface))",
            color: "var(--ink-primary)",
          }}
        >
          <span>
            {effectiveReplyCost > 0
              ? `🎁 回复本帖将自动消耗 ${effectiveReplyCost} 社区点数${
                  effectiveHasParticipated ? " · 你已参与过本帖" : ""
                }`
              : `🎁 抽奖话题 · 回复即可参与楼层抽奖${
                  effectiveHasParticipated ? " · ✓ 已参与" : ""
                }`}
          </span>
        </div>
      )}

      {/* 2. 新建/编辑话题元数据单行栏 */}
      {hasMetaControls && (
        <>
          <ComposerMetaRow
            activeCategory={activeCategory}
            catDotColor={catVis.dotColor}
            tags={tags}
            showTagError={showTagError}
            tagErrorMsg={tagErrorMsg}
            onToggleCategoryPicker={handleToggleCategoryPicker}
            onRemoveTag={handleRemoveTag}
            onToggleTagPicker={handleToggleTagPicker}
          />

          {/* 展开版块 Bento 3 列选择面板（1:1 对齐 ComposerPickers.kt：官方矢量图标 + 中文正统名称 + 主版块/Lv1-Lv3 切换条） */}
          {activePicker === "CATEGORY" && (
            <div
              className="lindo-hairline-b shrink-0 px-5 py-3"
              style={{ backgroundColor: "var(--subtle-surface)" }}
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[14px] font-bold" style={{ color: "var(--ink-primary)" }}>
                  选择发布版块
                </span>
                <button
                  type="button"
                  onClick={() => setActivePicker("NONE")}
                  className="lindo-interactive rounded-full p-1"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <LinDoIcons.Close size={15} />
                </button>
              </div>

              <div className="lindo-divider" />

              {/* 二级子版块 / 信任等级单行内联选择条 */}
              {focusedParent && focusedSubCategories.length > 0 && (
                <>
                  <div className="no-scrollbar flex items-center gap-4 overflow-x-auto py-2">
                    <span
                      className="shrink-0 text-[12px] font-medium"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      {focusedParent.name}：
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (focusedParent.id !== categoryId) {
                          setCategoryId(focusedParent.id);
                          setTags([]);
                        }
                        setActivePicker("NONE");
                      }}
                      className="relative flex shrink-0 flex-col items-center px-1.5 py-0.5 cursor-pointer"
                    >
                      <span
                        className="flex items-center gap-1 text-[12.5px] font-medium"
                        style={{
                          color:
                            categoryId === focusedParent.id
                              ? "var(--active-chip-text)"
                              : "var(--ink-primary)",
                        }}
                      >
                        {focusedParent.readRestricted && <LinDoIcons.FaLock size={10} />}
                        <span>主版块</span>
                      </span>
                      <span
                        className="mt-0.5 h-[2px] w-3.5 rounded-full"
                        style={{
                          backgroundColor:
                            categoryId === focusedParent.id ? "var(--tab-indicator)" : "transparent",
                        }}
                      />
                    </button>

                    {focusedSubCategories.map((sub) => {
                      const subSelected = categoryId === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            if (sub.id !== categoryId) {
                              setCategoryId(sub.id);
                              setTags([]);
                            }
                            setActivePicker("NONE");
                          }}
                          className="relative flex shrink-0 flex-col items-center px-1.5 py-0.5 cursor-pointer"
                        >
                          <span
                            className="flex items-center gap-1 text-[12.5px] font-medium"
                            style={{
                              color: subSelected ? "var(--active-chip-text)" : "var(--ink-primary)",
                            }}
                          >
                            {(sub.readRestricted || sub.trustLevel != null) && (
                              <LinDoIcons.FaLock size={10} />
                            )}
                            <span>{sub.subLabel || sub.name}</span>
                          </span>
                          <span
                            className="mt-0.5 h-[2px] w-3.5 rounded-full"
                            style={{
                              backgroundColor: subSelected ? "var(--tab-indicator)" : "transparent",
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <div className="lindo-divider" />
                </>
              )}

              {/* 3 列 Bento 网格 + 0.5px 精细分隔线 */}
              <div
                className="mt-2 max-h-[248px] rounded-xl overflow-hidden lindo-scroll"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                {categoryRows.map((row, rowIdx) => (
                  <React.Fragment key={rowIdx}>
                    <div className="grid grid-cols-3">
                      {row.map((cat, colIdx) => {
                        const subs = getPostableSubsForParent(cat.id);
                        const activeSub = subs.find((s) => s.id === categoryId);
                        const selected = categoryId === cat.id || Boolean(activeSub);
                        const cv = resolveCategoryVisual(cat.name, cat.colorHex);
                        const offVis = resolveOfficialCategoryVisual(
                          cat.name,
                          cv.dotColor,
                          undefined,
                          cat.readRestricted
                        );
                        const CatIcon = offVis.Icon;
                        const lvs = subs
                          .map((s) => s.trustLevel)
                          .filter((n): n is number => typeof n === "number")
                          .sort((a, b) => a - b);
                        const subHint =
                          lvs.length >= 2
                            ? `Lv${lvs[0]}–Lv${lvs[lvs.length - 1]}`
                            : subs.length > 0
                              ? subs.map((s) => s.subLabel || s.name).join("/")
                              : null;

                        return (
                          <div key={cat.id} className="relative flex items-center">
                            <button
                              type="button"
                              onClick={() => {
                                if (subs.length > 0 && focusedParentId !== cat.id) {
                                  setFocusedParentId(cat.id);
                                  if (cat.id !== categoryId) {
                                    setCategoryId(cat.id);
                                    setTags([]);
                                  }
                                } else {
                                  if (cat.id !== categoryId) {
                                    setCategoryId(cat.id);
                                    setTags([]);
                                  }
                                  setActivePicker("NONE");
                                }
                              }}
                              className="lindo-interactive flex h-[44px] w-full items-center justify-between gap-2 px-3.5 text-left"
                              style={{
                                backgroundColor: selected
                                  ? "color-mix(in srgb, var(--brand-gold) 8%, transparent)"
                                  : "transparent",
                              }}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <CatIcon size={12.5} style={{ color: offVis.color }} />
                                {cat.readRestricted && (
                                  <LinDoIcons.FaLock
                                    size={10}
                                    style={{ color: "var(--ink-tertiary)" }}
                                  />
                                )}
                                <span
                                  className="truncate text-[13.5px] font-medium"
                                  style={{
                                    color: selected ? "var(--active-chip-text)" : "var(--ink-primary)",
                                  }}
                                >
                                  {cat.name}
                                </span>
                              </span>

                              {activeSub ? (
                                <span
                                  className="flex shrink-0 items-center gap-0.5 text-[11px] font-bold"
                                  style={{ color: "var(--active-chip-text)" }}
                                >
                                  {activeSub.readRestricted && <LinDoIcons.FaLock size={9} />}
                                  <span>{activeSub.subLabel || activeSub.name}</span>
                                </span>
                              ) : subHint ? (
                                <span
                                  className="shrink-0 text-[10.8px]"
                                  style={{
                                    color: selected ? "var(--active-chip-text)" : "var(--ink-tertiary)",
                                  }}
                                >
                                  {subHint}
                                </span>
                              ) : categoryId === cat.id ? (
                                <LinDoIcons.Check
                                  size={14}
                                  style={{ color: "var(--active-chip-text)" }}
                                />
                              ) : null}
                            </button>
                            {colIdx < 2 && (
                              <span
                                className="h-5 w-[0.5px] shrink-0"
                                style={{ backgroundColor: "var(--hairline)" }}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {rowIdx < categoryRows.length - 1 && <div className="lindo-divider" />}
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}

          {/* 展开标签 Bento 3 列选择面板（1:1 对齐 ComposerTagPicker） */}
          {activePicker === "TAG" && (
            <div
              className="lindo-hairline-b shrink-0 px-5 py-3 flex flex-col"
              style={{ backgroundColor: "var(--subtle-surface)" }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[13px]">
                  <span className="text-[14px] font-bold" style={{ color: "var(--ink-primary)" }}>
                    选择话题标签
                  </span>
                  <span style={{ color: "var(--ink-secondary)" }}>
                    已选 {tags.length}/{MAX_TAGS}
                  </span>
                  {(tagChoices.forbiddenMessage || tagChoices.requiredGroup) && (
                    <span className="truncate font-medium" style={{ color: "var(--brand-gold)" }}>
                      ·{" "}
                      {tagChoices.forbiddenMessage ||
                        `需选标签组：${tagChoices.requiredGroup}`}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setActivePicker("NONE")}
                  className="lindo-interactive rounded-full p-1"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <LinDoIcons.Close size={15} />
                </button>
              </div>

              <div
                className="mb-2.5 flex h-[36px] items-center gap-2 rounded-lg px-3"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <LinDoIcons.Search size={14.5} style={{ color: "var(--ink-tertiary)" }} />
                <input
                  type="text"
                  {...tagQueryInput.inputProps}
                  placeholder="搜索标签..."
                  className="flex-1 bg-transparent text-[13px] outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
                {tagQueryInput.inputValue && (
                  <button
                    type="button"
                    onClick={() => tagQueryInput.setDirect("")}
                    className="rounded-full p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <LinDoIcons.Close size={12.5} style={{ color: "var(--ink-tertiary)" }} />
                  </button>
                )}
              </div>

              <div
                className="max-h-[220px] rounded-xl overflow-hidden lindo-scroll"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                {tagsLoading ? (
                  <div
                    className="py-8 text-center text-[12.5px]"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    正在加载当前版块可用标签...
                  </div>
                ) : tagsError ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-7 text-center">
                    <span className="text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
                      {tagsError}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (forumRecoveryAction(tagsError)) onTriggerVerify();
                        else setTagsRetryNonce((n) => n + 1);
                      }}
                      className="inline-flex items-center gap-1 rounded-full px-3.5 py-1 text-[12px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }}
                    >
                      <LinDoIcons.Refresh size={12.5} />
                      <span>{forumRecoveryAction(tagsError) ?? "重试"}</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {canCreateNewTag && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const newTag = cleanTagQuery.slice(0, 20);
                            setTags((prev) => [...prev, newTag]);
                            tagQueryInput.setDirect("");
                          }}
                          className="lindo-interactive flex h-[42px] w-full items-center gap-2 px-3.5 text-left text-[13px] font-semibold"
                          style={{ color: "var(--brand-gold)" }}
                        >
                          <LinDoIcons.Plus size={14} />
                          <span>创建新标签「{cleanTagQuery.slice(0, 20)}」</span>
                        </button>
                        <div className="lindo-divider" />
                      </>
                    )}

                    {tagRows.length === 0 && !canCreateNewTag ? (
                      <div
                        className="py-8 text-center text-[12.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {cleanTagQuery
                          ? `未找到匹配「${cleanTagQuery}」的可选标签`
                          : "当前版块暂无可选标签"}
                      </div>
                    ) : (
                      tagRows.map((row, rIdx) => (
                        <React.Fragment key={rIdx}>
                          <div className="grid grid-cols-3">
                            {row.map((opt, cIdx) => {
                              const checked = tags.includes(opt.name);
                              const canClick =
                                checked || (!opt.disabled && tags.length < MAX_TAGS);
                              const tVis = resolveOfficialTagVisual(opt.name);
                              const TagIcon = tVis ? tVis.Icon : LinDoIcons.FaTag;
                              return (
                                <div key={opt.name} className="relative flex items-center">
                                  <button
                                    type="button"
                                    disabled={!canClick}
                                    title={opt.reason || opt.name}
                                    onClick={() => {
                                      if (checked) {
                                        setTags((prev) => prev.filter((x) => x !== opt.name));
                                      } else if (tags.length < MAX_TAGS) {
                                        setTags((prev) => [...prev, opt.name]);
                                      }
                                    }}
                                    className="lindo-interactive flex h-[42px] w-full items-center justify-between gap-2 px-3.5 text-left disabled:opacity-40"
                                    style={{
                                      backgroundColor: checked
                                        ? "color-mix(in srgb, var(--brand-gold) 10%, transparent)"
                                        : "transparent",
                                    }}
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <TagIcon
                                        size={11.5}
                                        style={{
                                          color: checked
                                            ? "var(--brand-gold)"
                                            : tVis
                                              ? tVis.color
                                              : "var(--ink-tertiary)",
                                        }}
                                      />
                                      <span
                                        className="truncate text-[13px] font-medium"
                                        style={{
                                          color: checked
                                            ? "var(--brand-gold)"
                                            : "var(--ink-primary)",
                                        }}
                                      >
                                        {opt.name}
                                      </span>
                                    </span>

                                    {checked ? (
                                      <LinDoIcons.Check
                                        size={14}
                                        style={{ color: "var(--brand-gold)" }}
                                      />
                                    ) : opt.count > 0 ? (
                                      <span
                                        className="shrink-0 text-[11px] tabular-nums"
                                        style={{ color: "var(--ink-tertiary)" }}
                                      >
                                        {formatCompactCount(opt.count)}
                                      </span>
                                    ) : null}
                                  </button>
                                  {cIdx < 2 && (
                                    <span
                                      className="h-5 w-[0.5px] shrink-0"
                                      style={{ backgroundColor: "var(--hairline)" }}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {rIdx < tagRows.length - 1 && <div className="lindo-divider" />}
                        </React.Fragment>
                      ))
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* 3. 无边框话题标题栏 */}
          <div
            className="flex shrink-0 items-center gap-3 px-6 py-3 transition-colors"
            style={{
              borderBottom: showTitleError
                ? "0.5px solid var(--error-border)"
                : "0.5px solid var(--hairline)",
            }}
          >
            <input
              ref={titleInputRef}
              type="text"
              value={title}
              onBlur={flushLocalDraftOnBlur}
              onChange={(e) => { editedText.current = true; setTitle(e.target.value); }}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) return;
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleAttemptSubmit();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (viewMode === "PREVIEW") setViewMode("SOURCE");
                  bodyTextareaRef.current?.focus();
                }
              }}
              placeholder="话题标题"
              autoFocus={isNewTopic}
              className="flex-1 bg-transparent text-[19px] font-bold tracking-[-0.01em] outline-none"
              style={{ color: "var(--ink-primary)" }}
            />
            {showTitleError && (
              <span className="shrink-0 text-[12px] font-medium" style={{ color: "var(--error-fg)" }}>
                {titleErrorMsg}
              </span>
            )}
          </div>
        </>
      )}

      {/* 4. Markdown 创作工具栏（React.memo 隔绝正文输入重绘，避免每键重建 22 个按钮与 SVG） */}
      {viewMode !== "PREVIEW" && (
        <ComposerToolbar
          isDrawer={isDrawer}
          isNonMac={isNonMac}
          activePicker={activePicker}
          moreToolsOpen={moreToolsOpen}
          uploading={uploading}
          activeUploadKind={activeUploadKind}
          uploadProgressLabel={uploadProgressLabel}
          showBodyError={showBodyError}
          bodyErrorMsg={showBodyError ? bodyErrorMsg : null}
          imageInputRef={imageInputRef}
          attachmentInputRef={attachmentInputRef}
          onImageFileChange={handleImageFileChange}
          onAttachmentFileChange={handleAttachmentFileChange}
          onTogglePicker={handleTogglePicker}
          onOpenLinkPicker={handleOpenLinkPicker}
          onInsertAroundSelection={insertAroundSelection}
          onPrefixSelectedLines={prefixSelectedLines}
          onInsertBlockSnippet={insertBlockSnippet}
          onOptimizePangu={handleOptimizePangu}
          onToggleMoreTools={handleToggleMoreTools}
        />
      )}

      {moreToolsOpen && <ForumComposerTools key={`${contextFloor}-${activePicker}`}
        initialPanel={activePicker === "FORUM_TEMPLATE" ? "templates" : activePicker === "FORUM_DATE" ? "date" : "menu"}
        owner={currentUser?.username ?? ""} canQuote={request.action === "REPLY" && !!request.topicId} canInsertToc={hasMetaControls}
        canUseTemplates={currentUser?.canUseTemplates !== false}
        selection={() => {
          const field = bodyTextareaRef.current;
          return field ? rawRef.current.slice(field.selectionStart, field.selectionEnd) : "";
        }}
        onExistingTool={setActivePicker}
        readQuote={async () => {
          const topic = request.topicId!;
          const post = author || (await fetchTopicDetail(topic, { targetPostNumber: contextFloor, trackVisit: false }))
            .posts.find(p => p.postNumber === contextFloor);
          if (!post) throw new Error("未找到要引用的楼层");
          const body = post.raw?.trim() ? post.raw : await fetchPostRawMarkdown(post.id);
          return `[quote="${post.username}, post:${post.postNumber}, topic:${topic}"]\n${body}\n[/quote]`;
        }}
        onInsert={(markup, inline) => {
          if (inline) insertTextAtCursor(markup);
          else insertBlockSnippet(markup);
          setActivePicker("NONE");
        }}
        onTemplate={template => {
          const replyTarget = request.action === "EDIT" || !!request.replyToPostNumber;
          const url = request.topicId ? `https://linux.do/t/${request.topicId}` : undefined;
          const variables = {
            my_username: currentUser?.username, my_name: currentUser?.displayName,
            context_title: effectiveTopicTitle, topic_title: effectiveTopicTitle, topic_url: url, context_url: url,
            original_poster_username: detail?.opUsername, original_poster_name: detail?.opDisplayName,
            reply_to_username: replyTarget ? effectiveReplyUsername : undefined,
            reply_to_name: replyTarget ? effectiveReplyDisplayName : undefined,
            last_poster_username: detail?.lastPosterUsername,
            reply_to_or_last_poster_username: (replyTarget && effectiveReplyUsername) || detail?.lastPosterUsername,
          };
          if (isNewTopic) setTitle(previous => previous.trim() ? previous : expandForumTemplate(template.title, variables));
          const content = expandForumTemplate(template.content, variables);
          if (content) insertBlockSnippet(content);
          setActivePicker("NONE");
          void recordForumTemplateUse(template.id).catch(() => { /* Usage is independent of the draft. */ });
        }}
      />}
      {/* 表情与社区热梗快捷面板（含搜索、分组与 `/emojis.json` 站点自定义表情） */}
      {activePicker === "EMOJI" && (
          <div
            className="lindo-hairline-b shrink-0 space-y-2 px-5 py-2.5"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex h-7 w-48 items-center gap-1.5 rounded-lg px-2"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <LinDoIcons.Search size={12.5} style={{ color: "var(--ink-tertiary)" }} />
                <input
                  type="text"
                  {...emojiSearchInput.inputProps}
                  placeholder="搜索表情短代码..."
                  className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
              </div>
              <div className="no-scrollbar flex flex-1 items-center gap-1 overflow-x-auto text-[11.5px]">
                {[
                  { key: "QUICK", label: "常用" },
                  { key: "SITE", label: "热梗" },
                  ...(siteCustomEmojis.length > 0
                    ? [
                        { key: "CUSTOM_ALL", label: `站内自定义 (${siteCustomEmojis.length})` },
                        ...customEmojiGroups.slice(0, 6).map((g) => ({ key: g, label: g })),
                      ]
                    : []),
                ].map((tab) => {
                  const active = !normalizedEmojiQuery && emojiCategory === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        emojiSearchInput.setDirect("");
                        setEmojiCategory(tab.key);
                      }}
                      className="shrink-0 rounded-full px-2.5 py-0.5 font-medium cursor-pointer"
                      style={{
                        backgroundColor: active ? "var(--active-chip-bg)" : "var(--card-surface)",
                        color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {normalizedEmojiQuery ? (
              <div className="max-h-[140px] space-y-2 overflow-y-auto lindo-scroll">
                {filteredCustomEmojis.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {filteredCustomEmojis.slice(0, 40).map((em) => (
                      <button
                        key={em.name}
                        type="button"
                        title={`:${em.name}:`}
                        onClick={() => {
                          insertAroundSelection(` :${em.name}: `);
                          setActivePicker("NONE");
                        }}
                        className="lindo-interactive inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px]"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          border: "0.5px solid var(--hairline)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <img
                          src={em.url}
                          alt={`:${em.name}:`}
                          className="h-4 w-4 object-contain"
                        />
                        <span>:{em.name}:</span>
                      </button>
                    ))}
                  </div>
                )}
                {filteredEmojiShortcodes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {filteredEmojiShortcodes.map((sc) => (
                      <button
                        key={sc.code}
                        type="button"
                        onClick={() => {
                          insertAroundSelection(` ${sc.code} `);
                          setActivePicker("NONE");
                        }}
                        className="lindo-interactive rounded-md px-2 py-1 text-[11.8px]"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          color: "var(--ink-secondary)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        {sc.label} <span style={{ color: "var(--ink-tertiary)" }}>{sc.code}</span>
                      </button>
                    ))}
                  </div>
                )}
                {filteredCustomEmojis.length === 0 && filteredEmojiShortcodes.length === 0 && (
                  <div className="py-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                    未找到匹配的表情
                  </div>
                )}
              </div>
            ) : emojiCategory === "QUICK" ? (
              <div className="flex flex-wrap gap-1">
                {QUICK_EMOJIS.map((em, idx) => (
                  <button
                    key={`${em}_${idx}`}
                    type="button"
                    onClick={() => {
                      insertAroundSelection(em);
                      setActivePicker("NONE");
                    }}
                    className="lindo-interactive rounded-lg p-1.5 text-[18px] cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            ) : emojiCategory === "SITE" ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {SITE_SHORTCODE_EMOJIS.map((sc) => (
                  <button
                    key={sc.code}
                    type="button"
                    onClick={() => {
                      insertAroundSelection(` ${sc.code} `);
                      setActivePicker("NONE");
                    }}
                    className="lindo-interactive rounded-md px-2 py-1 text-[11.8px]"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      color: "var(--ink-secondary)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    {sc.label} <span style={{ color: "var(--ink-tertiary)" }}>{sc.code}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="max-h-[140px] flex flex-wrap items-center gap-1.5 overflow-y-auto lindo-scroll">
                {filteredCustomEmojis.slice(0, 60).map((em) => (
                  <button
                    key={em.name}
                    type="button"
                    title={`:${em.name}:`}
                    onClick={() => {
                      insertAroundSelection(` :${em.name}: `);
                      setActivePicker("NONE");
                    }}
                    className="lindo-interactive inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px]"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <img
                      src={em.url}
                      alt={`:${em.name}:`}
                      className="h-4 w-4 object-contain"
                    />
                    <span>:{em.name}:</span>
                  </button>
                ))}
              </div>
            )}
          </div>
      )}

      {/* H1–H4 标题选择器 (`P1-5`) */}
      {activePicker === "HEADING" && (
        <div
          className="lindo-hairline-b flex shrink-0 items-center gap-2 px-5 py-2"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <span className="text-[12px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            插入标题
          </span>
          {[
            { level: 1, prefix: "# ", label: "H1 一级标题" },
            { level: 2, prefix: "## ", label: "H2 二级标题" },
            { level: 3, prefix: "### ", label: "H3 三级标题" },
            { level: 4, prefix: "#### ", label: "H4 四级标题" },
          ].map((h) => (
            <button
              key={h.level}
              type="button"
              onClick={() => {
                prefixSelectedLines(h.prefix, "小节标题");
                setActivePicker("NONE");
              }}
              className="lindo-interactive rounded-lg px-2.5 py-1 text-[12px] font-semibold"
              style={{
                backgroundColor: "var(--card-surface)",
                border: "0.5px solid var(--hairline)",
                color: "var(--ink-primary)",
              }}
            >
              {h.label}
            </button>
          ))}
        </div>
      )}

      {/* 16 语言代码块选择器 (`P1-5`) */}
      {activePicker === "CODE" && (
        <div
          className="lindo-hairline-b shrink-0 space-y-2 px-5 py-2.5"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
              插入代码 / 选择代码块语言
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  insertAroundSelection("`", "`", "行内代码");
                  setActivePicker("NONE");
                }}
                className="lindo-interactive rounded-md px-2.5 py-0.5 text-[11.8px]"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                行内代码
              </button>
              <button
                type="button"
                onClick={() => {
                  insertBlockSnippet("```\n代码内容\n```", "代码内容");
                  setActivePicker("NONE");
                }}
                className="lindo-interactive rounded-md px-2.5 py-0.5 text-[11.8px]"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                纯文本块
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {COMPOSER_CODE_LANGUAGES.map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => {
                  const el = bodyTextareaRef.current;
                  const sel =
                    el && el.selectionEnd > el.selectionStart
                      ? rawRef.current.slice(el.selectionStart, el.selectionEnd)
                      : "";
                  if (sel) {
                    insertBlockSnippet(`\`\`\`${lang}\n${sel}\n\`\`\``);
                  } else {
                    insertBlockSnippet(`\`\`\`${lang}\n代码内容\n\`\`\``, "代码内容");
                  }
                  setActivePicker("NONE");
                }}
                className="lindo-interactive rounded-md px-2.5 py-1 font-mono text-[11.8px]"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 5 种 Callout 提示框选择器 (`P1-5`) */}
      {activePicker === "CALLOUT" && (
        <div
          className="lindo-hairline-b flex shrink-0 flex-wrap items-center gap-2 px-5 py-2.5"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <span className="text-[12px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            选择提示框类型
          </span>
          {COMPOSER_CALLOUT_KINDS.map((c) => (
            <button
              key={c.kind}
              type="button"
              onClick={() => {
                insertBlockSnippet(`> [!${c.kind}]+ ${c.label}\n> 在此输入提示内容`, "在此输入提示内容");
                setActivePicker("NONE");
              }}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium"
              style={{
                backgroundColor: "var(--card-surface)",
                border: "0.5px solid var(--hairline)",
                color: "var(--ink-primary)",
              }}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c.color }} />
              <span>
                {c.label} ({c.kind})
              </span>
            </button>
          ))}
        </div>
      )}

      {/* 交互式表格 行 × 列 选择器 (2–8 行 × 2–6 列, `P1-5`) */}
      {activePicker === "TABLE" && (
        <div
          className="lindo-hairline-b shrink-0 space-y-2 px-5 py-2.5"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
              插入 Markdown 表格：{tableHover.rows} 行 × {tableHover.cols} 列
            </span>
            <span style={{ color: "var(--ink-tertiary)" }}>悬停预览尺寸，点击插入</span>
          </div>
          <div className="inline-flex flex-col gap-1">
            {Array.from({ length: 7 }, (_, rIdx) => {
              const rows = rIdx + 2;
              return (
                <div key={rows} className="flex items-center gap-1">
                  {Array.from({ length: 5 }, (_, cIdx) => {
                    const cols = cIdx + 2;
                    const active = rows <= tableHover.rows && cols <= tableHover.cols;
                    return (
                      <button
                        key={`${rows}x${cols}`}
                        type="button"
                        aria-label={`插入 ${rows} 行 ${cols} 列表格`}
                        onMouseEnter={() => setTableHover({ rows, cols })}
                        onFocus={() => setTableHover({ rows, cols })}
                        onClick={() => {
                          insertBlockSnippet(buildMarkdownTableSnippet(rows, cols), "列 1");
                          setActivePicker("NONE");
                        }}
                        className="h-5 w-7 rounded cursor-pointer transition-colors"
                        style={{
                          backgroundColor: active
                            ? "var(--active-chip-bg)"
                            : "var(--card-surface)",
                          border: active
                            ? "0.5px solid var(--brand-gold)"
                            : "0.5px solid var(--hairline)",
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 交互式投票构造器 (`P1-5`) */}
      {activePicker === "POLL" && (
        <div
          className="lindo-hairline-b shrink-0 space-y-2.5 px-5 py-3"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-bold" style={{ color: "var(--ink-primary)" }}>
              构造社区投票
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {(
                [
                  { key: "regular", label: "单选" },
                  { key: "multiple", label: "多选" },
                  { key: "number", label: "数字评分" },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setPollType(t.key)}
                  className="rounded-full px-2.5 py-0.5 font-medium cursor-pointer"
                  style={{
                    backgroundColor:
                      pollType === t.key ? "var(--active-chip-bg)" : "var(--card-surface)",
                    color: pollType === t.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {pollType === "number" ? (
            <div className="flex flex-wrap items-center gap-3 text-[12px]">
              <label className="flex items-center gap-1.5" style={{ color: "var(--ink-secondary)" }}>
                <span>最小值</span>
                <input
                  type="number"
                  value={pollNumberMin}
                  onChange={(e) => setPollNumberMin(Number(e.target.value) || 1)}
                  className="h-7 w-16 rounded-md px-2 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                />
              </label>
              <label className="flex items-center gap-1.5" style={{ color: "var(--ink-secondary)" }}>
                <span>最大值</span>
                <input
                  type="number"
                  value={pollNumberMax}
                  onChange={(e) => setPollNumberMax(Number(e.target.value) || 10)}
                  className="h-7 w-16 rounded-md px-2 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                />
              </label>
            </div>
          ) : (
            <div className="space-y-1.5">
              {pollOptions.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={opt}
                    onChange={(e) =>
                      setPollOptions((prev) =>
                        prev.map((item, i) => (i === idx ? e.target.value : item))
                      )
                    }
                    placeholder={`选项 ${idx + 1}`}
                    className="h-7 flex-1 rounded-md px-2.5 text-[12.5px] outline-none"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                  />
                  {pollOptions.length > 2 && (
                    <button
                      type="button"
                      aria-label={`删除选项 ${idx + 1}`}
                      onClick={() =>
                        setPollOptions((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-md"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <LinDoIcons.Close size={13} />
                    </button>
                  )}
                </div>
              ))}
              {pollOptions.length < 10 && (
                <button
                  type="button"
                  onClick={() =>
                    setPollOptions((prev) => [...prev, `选项 ${prev.length + 1}`])
                  }
                  className="lindo-interactive inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.8px] font-medium"
                  style={{ color: "var(--active-chip-text)" }}
                >
                  <LinDoIcons.Plus size={12} />
                  <span>添加选项</span>
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.8px]">
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ color: "var(--ink-tertiary)" }}>结果可见：</span>
              {(
                [
                  { key: "always", label: "始终可见" },
                  { key: "on_vote", label: "投票后" },
                  { key: "on_close", label: "结束后" },
                ] as const
              ).map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setPollResults(r.key)}
                  className="rounded-md px-2 py-0.5 cursor-pointer"
                  style={{
                    backgroundColor:
                      pollResults === r.key ? "var(--active-chip-bg)" : "var(--card-surface)",
                    color:
                      pollResults === r.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                  }}
                >
                  {r.label}
                </button>
              ))}
              <label
                className="ml-1 inline-flex items-center gap-1 cursor-pointer select-none"
                style={{ color: "var(--ink-secondary)" }}
              >
                <input
                  type="checkbox"
                  checked={pollPublicVoters}
                  onChange={(e) => setPollPublicVoters(e.target.checked)}
                  className="accent-amber-400 cursor-pointer"
                />
                <span>公开投票人</span>
              </label>
            </div>
            <button
              type="button"
              onClick={() => {
                const snippet = buildDiscoursePollSnippet({
                  type: pollType,
                  results: pollResults,
                  publicVoters: pollPublicVoters,
                  options: pollOptions,
                  min: pollNumberMin,
                  max: pollNumberMax,
                });
                insertBlockSnippet(snippet);
                setActivePicker("NONE");
              }}
              className="rounded-full px-3.5 py-1 text-[12px] font-semibold cursor-pointer"
              style={{
                backgroundColor: "var(--publish-btn-bg)",
                color: "var(--publish-btn-fg)",
              }}
            >
              插入投票
            </button>
          </div>
        </div>
      )}

      {/* @提及用户实时搜索面板 */}
      {activePicker === "MENTION" && (
        <div
          className="lindo-hairline-b shrink-0 space-y-2 px-5 py-2.5"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div
            className="flex h-[34px] max-w-sm items-center gap-2 rounded-lg px-2.5"
            style={{
              backgroundColor: "var(--card-surface)",
              border: "0.5px solid var(--hairline)",
            }}
          >
            <LinDoIcons.AtSign size={14} style={{ color: "var(--brand-gold)" }} />
            <input
              type="text"
              autoFocus
              {...mentionQueryInput.inputProps}
              placeholder="输入用户名或昵称搜索..."
              className="flex-1 bg-transparent text-[12.8px] outline-none"
              style={{ color: "var(--ink-primary)" }}
            />
          </div>
          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-0.5">
            {mentionLoading ? (
              <span className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                搜索用户中...
              </span>
            ) : mentionHits.length === 0 ? (
              <span className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                输入关键词查找要 @ 的社区成员
              </span>
            ) : (
              mentionHits.map((u) => (
                <button
                  key={u.username}
                  type="button"
                  onClick={() => {
                    rememberRecentMentionCandidate(u);
                    insertAroundSelection(`@${u.username} `);
                    mentionQueryInput.setDirect("");
                    setActivePicker("NONE");
                  }}
                  className="lindo-interactive flex shrink-0 items-center gap-2 rounded-full px-2.5 py-1 text-[12px]"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  {u.isGroup ? (
                    <LinDoIcons.Users size={14} style={{ color: "var(--brand-gold)" }} />
                  ) : (
                    <AvatarWithFlair
                      username={u.username}
                      avatarTemplate={u.avatarTemplate}
                      sizePx={18}
                    />
                  )}
                  <span className="font-semibold">@{u.username}</span>
                  {u.name && <span style={{ color: "var(--ink-tertiary)" }}>{u.name}</span>}
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* 引用社区帖子 / 插入外部链接双模式面板（默认选中「引用社区帖子」） */}
      {activePicker === "LINK" && (
        <div
          className="lindo-hairline-b shrink-0 space-y-2.5 px-5 py-2.5"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div role="tablist" aria-label="链接模式" className="flex items-center gap-2 text-[12px]">
            {[
              { key: "TOPIC", label: "引用社区帖子" },
              { key: "URL", label: "外部链接" },
            ].map((m) => (
              <button
                key={m.key}
                type="button"
                role="tab"
                aria-selected={linkMode === m.key}
                onClick={() => setLinkMode(m.key as any)}
                className="rounded-full px-3 py-0.5 font-medium cursor-pointer"
                style={{
                  backgroundColor:
                    linkMode === m.key ? "var(--active-chip-bg)" : "var(--card-surface)",
                  color:
                    linkMode === m.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          {linkMode === "TOPIC" ? (
            (() => {
              const q = topicSearchQuery.trim();
              const displayedTopics = q ? topicSearchHits : recentTopicHits;
              return (
                <div className="space-y-2">
                  <div
                    className="flex h-[34px] max-w-md items-center gap-2 rounded-lg px-2.5"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <LinDoIcons.Search size={14} style={{ color: "var(--ink-tertiary)" }} />
                    <input
                      type="text"
                      autoFocus
                      {...topicSearchInput.inputProps}
                      placeholder="搜索要引用的社区帖子（支持单字中文）..."
                      className="flex-1 bg-transparent text-[12.5px] outline-none"
                      style={{ color: "var(--ink-primary)" }}
                    />
                    {topicSearchInput.inputValue && (
                      <button
                        type="button"
                        onClick={() => topicSearchInput.setDirect("")}
                        className="rounded-full p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        <LinDoIcons.Close size={12} style={{ color: "var(--ink-tertiary)" }} />
                      </button>
                    )}
                  </div>
                  {topicSearchLoading ? (
                    <div className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                      {q ? "正在检索话题..." : "正在加载近期社区话题..."}
                    </div>
                  ) : displayedTopics.length > 0 ? (
                    <div
                      className="max-h-[168px] rounded-lg overflow-hidden lindo-scroll divide-y"
                      style={{
                        backgroundColor: "var(--card-surface)",
                        border: "0.5px solid var(--hairline)",
                      }}
                    >
                      {!q && (
                        <div
                          className="px-3 py-1 text-[11px] font-medium"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          近期社区话题
                        </div>
                      )}
                      {displayedTopics.map((hit) => (
                        <button
                          key={hit.id}
                          type="button"
                          onClick={() => {
                            const targetUrl =
                              hit.postNumber > 1
                                ? `https://linux.do/t/topic/${hit.topicId}/${hit.postNumber}`
                                : `https://linux.do/t/topic/${hit.topicId}`;
                            insertAroundSelection(`[${hit.title}](${targetUrl}) `);
                            topicSearchInput.setDirect("");
                            setActivePicker("NONE");
                          }}
                          className="lindo-interactive flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12.5px]"
                        >
                          <span className="truncate font-medium" style={{ color: "var(--ink-primary)" }}>
                            {hit.title}
                          </span>
                          <span className="shrink-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                            @{hit.username}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : q && isValidSearchQuery(q) ? (
                    <div className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                      未找到匹配的社区帖子
                    </div>
                  ) : null}
                </div>
              );
            })()
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                autoFocus
                value={linkUrl}
                onChange={(e) => {
                  setLinkUrl(e.target.value);
                  setLinkAttemptedError(false);
                }}
                placeholder="https://..."
                className="h-8 w-64 rounded-lg bg-transparent px-2.5 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: linkAttemptedError
                    ? "0.5px solid var(--error-border)"
                    : "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              />
              <input
                type="text"
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                placeholder="显示文本（选填）"
                className="h-8 w-44 rounded-lg bg-transparent px-2.5 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              />
              <button
                type="button"
                onClick={() => {
                  const addr = linkUrl.trim();
                  const normalized =
                    addr && !/^https?:\/\//i.test(addr) ? `https://${addr}` : addr;
                  try {
                    const u = new URL(normalized);
                    if (!u.hostname) throw new Error("invalid");
                    const label = linkText.trim() || normalized;
                    insertAroundSelection(`[${label}](<${normalized}>) `);
                    setLinkUrl("");
                    setLinkText("");
                    setActivePicker("NONE");
                  } catch {
                    setLinkAttemptedError(true);
                  }
                }}
                className="rounded-lg px-3 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--publish-btn-bg)",
                  color: "var(--publish-btn-fg)",
                }}
              >
                插入链接
              </button>
              {linkAttemptedError && (
                <span className="text-[12px]" style={{ color: "var(--error-fg)" }}>
                  请输入有效链接地址
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* 最近上传图片缩放快捷条 (100% / 75% / 50%) — 图片 markdown 被删除后自动立即隐藏 */}
      {activeUploadedImg && (
        <div
          className="lindo-hairline-b flex shrink-0 items-center justify-between px-5 py-1.5 text-[12px]"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <span className="flex min-w-0 items-center gap-1.5" style={{ color: "var(--ink-secondary)" }}>
            <LinDoIcons.Check size={13.5} className="shrink-0" style={{ color: "var(--brand-gold)" }} />
            <span className="truncate">已插入图片 {activeUploadedImg.filename}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {(["100%", "75%", "50%"] as const).map((pct) => {
              const isSelectedScale = activeUploadedImg.scale === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    const nextTag =
                      pct === "100%"
                        ? `![${activeUploadedImg.filename}|${activeUploadedImg.width}x${activeUploadedImg.height}](${activeUploadedImg.shortUrl})`
                        : `![${activeUploadedImg.filename}|${activeUploadedImg.width}x${activeUploadedImg.height}, ${pct}](${activeUploadedImg.shortUrl})`;
                    const escapedUrl = activeUploadedImg.shortUrl.replace(
                      /[.*+?^${}()|[\]\\]/g,
                      "\\$&"
                    );
                    const imgTagRe = new RegExp(`!\\[[^\\]]*\\]\\(${escapedUrl}\\)`);
                    setRaw((prev) => {
                      const next = prev.includes(activeUploadedImg.snippet)
                        ? prev.replace(activeUploadedImg.snippet, nextTag)
                        : prev.replace(imgTagRe, nextTag);
                      rawRef.current = next;
                      return next;
                    });
                    setUploadedImg({ ...activeUploadedImg, snippet: nextTag, scale: pct });
                  }}
                  className="lindo-interactive rounded px-2 py-0.5 font-medium cursor-pointer"
                  style={{
                    backgroundColor: isSelectedScale
                      ? "var(--active-chip-bg)"
                      : "var(--tonal-pill)",
                    color: isSelectedScale
                      ? "var(--active-chip-text)"
                      : "var(--ink-secondary)",
                  }}
                >
                  {pct}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setUploadedImg(null)}
              className="p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
            >
              <LinDoIcons.Close size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 云端草稿冲突提示条 (`P1-4`) */}
      {cloudDraftConflict && (
        <div
          className="lindo-hairline-b flex shrink-0 flex-wrap items-center justify-between gap-2 px-6 py-2 text-[12px]"
          style={{
            backgroundColor: "color-mix(in srgb, var(--brand-gold) 10%, var(--subtle-surface))",
          }}
        >
          <span style={{ color: "var(--ink-primary)" }}>
            检测到云端草稿与本地内容不同（其他设备有较新改动），请选择要保留的版本
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const nextTitle = isNewTopic ? cloudDraftConflict.title : title;
                const nextCat = cloudDraftConflict.categoryId && isNewTopic ? cloudDraftConflict.categoryId : categoryId;
                const nextTags = isNewTopic ? cloudDraftConflict.tags : tags;
                if (isNewTopic) setTitle(nextTitle);
                rawRef.current = cloudDraftConflict.raw;
                setRaw(cloudDraftConflict.raw);
                if (cloudDraftConflict.categoryId && isNewTopic) {
                  setCategoryId(nextCat);
                }
                if (isNewTopic) {
                  setTags(nextTags);
                }
                const nextSeq = Math.max(cloudDraftSeqRef.current, cloudDraftConflict.sequence);
                cloudDraftSeqRef.current = nextSeq;
                knownCloudSequence.current = cloudDraftConflict.sequence;
                setCloudSequence(nextSeq);
                const resolvedSnap = {
                  ...draftContent,
                  title: nextTitle,
                  raw: cloudDraftConflict.raw,
                  categoryId: nextCat,
                  tags: nextTags,
                };
                setCloudSavedContent(resolvedSnap);
                void writeLocal({ ...resolvedSnap, sequence: nextSeq, updatedAt: Date.now() }).catch(() => {});
                setCloudDraftConflict(null);
              }}
              className="rounded-full px-3 py-0.5 font-semibold cursor-pointer"
              style={{
                backgroundColor: "var(--publish-btn-bg)",
                color: "var(--publish-btn-fg)",
              }}
            >
              使用云端草稿
            </button>
            <button
              type="button"
              onClick={() => {
                // Advance base sequence to match remote so subsequent auto-sync overwrites cloud cleanly without 409 conflict loops!
                const nextSeq = Math.max(cloudDraftSeqRef.current, cloudDraftConflict.sequence);
                cloudDraftSeqRef.current = nextSeq;
                knownCloudSequence.current = cloudDraftConflict.sequence;
                setCloudSequence(nextSeq);
                setCloudSavedContent(null);
                setCloudDraftConflict(null);
                void writeLocal({ ...draftContent, sequence: nextSeq, updatedAt: Date.now() }).catch(() => {});
              }}
              className="lindo-interactive rounded-full px-2.5 py-0.5 font-medium"
              style={{
                backgroundColor: "var(--card-surface)",
                border: "0.5px solid var(--hairline)",
                color: "var(--ink-secondary)",
              }}
            >
              保留本地草稿
            </button>
          </div>
        </div>
      )}

      {blockedUploads.length > 0 && (() => {
        const waitingVerify = lastVerifiedAtMs === verifiedAtUploadBlock.current;
        return (
          <div
            className="lindo-hairline-b flex shrink-0 flex-wrap items-center justify-between gap-2.5 px-6 py-2 text-[12px]"
            role="status"
            style={{
              backgroundColor: waitingVerify
                ? "color-mix(in srgb, var(--brand-gold) 10%, var(--subtle-surface))"
                : "color-mix(in srgb, var(--accent) 10%, var(--subtle-surface))",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              {waitingVerify ? (
                <LinDoIcons.ShieldCheck
                  size={15}
                  className="shrink-0"
                  style={{ color: "var(--brand-gold)" }}
                />
              ) : (
                <LinDoIcons.CheckCircle
                  size={15}
                  className="shrink-0"
                  style={{ color: "var(--accent)" }}
                />
              )}
              <span className="font-medium" style={{ color: "var(--ink-primary)" }}>
                {waitingVerify ? "上传附件需要站点确认" : "站点确认已完成"}
              </span>
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor: "var(--tonal-pill)",
                  color: "var(--ink-secondary)",
                }}
              >
                {`${blockedUploads.length} 个附件待上传`}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {waitingVerify ? (
                <button
                  type="button"
                  onClick={onTriggerVerify}
                  className="lindo-interactive rounded-full px-3 py-1 font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  去验证
                </button>
              ) : (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => {
                    if (!uploadPaused.current) return;
                    uploadPaused.current = false;
                    setBlockedUploads([]);
                    void uploadPreparedFiles(blockedUploads);
                  }}
                  className="lindo-interactive rounded-full px-3 py-1 font-semibold cursor-pointer disabled:opacity-55"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  继续上传
                </button>
              )}
              <button
                type="button"
                onClick={() => { uploadPaused.current = false; setBlockedUploads([]); }}
                className="lindo-interactive rounded-full px-2.5 py-1 font-medium cursor-pointer"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                移除待传附件
              </button>
            </div>
          </div>
        );
      })()}

      {/* 提交错误反馈条 */}
      {submitError && (
        <div
          className="lindo-hairline-b flex shrink-0 flex-wrap items-center justify-between gap-2.5 px-6 py-2 text-[12px]"
          role="alert"
          style={{
            backgroundColor: "var(--error-bg)",
            color: "var(--error-fg)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <LinDoIcons.AlertTriangle size={14.5} className="shrink-0" />
            <span className="min-w-0 break-words font-medium">{submitError}</span>
          </div>
          {(rawReadFailed || submitNeedsVerification) && (
            <div className="flex shrink-0 items-center gap-1.5">
              {rawReadFailed && (
                <button
                  type="button"
                  onClick={() => setRawRetry((n) => n + 1)}
                  className="lindo-interactive rounded-full px-3 py-1 font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--error-border)",
                    color: "var(--error-fg)",
                  }}
                >
                  重新读取原帖
                </button>
              )}
              {submitNeedsVerification && (
                <button
                  type="button"
                  onClick={onTriggerVerify}
                  className="lindo-interactive rounded-full px-3 py-1 font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  {forumRecoveryAction(submitError) ?? "去验证"}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 5. 编辑画布 / 双栏实时对照预览 / 纯预览 */}
      <div
        className="relative flex flex-1 min-h-0"
        onDragOver={handleComposerDragOver}
        onDragLeave={handleComposerDragLeave}
        onDrop={handleComposerDrop}
      >
        {isDragActive && (
          <div
            className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-xl"
            style={{
              backgroundColor: "color-mix(in srgb, var(--card-surface) 90%, transparent)",
              border: "1.5px dashed var(--brand-gold)",
            }}
          >
            <LinDoIcons.Image size={24} style={{ color: "var(--brand-gold)" }} />
            <span className="text-[13px] font-medium" style={{ color: "var(--ink-primary)" }}>
              松开鼠标上传图片或附件
            </span>
          </div>
        )}
        {loadingRawEdit ? (
          <div
            className="flex h-full w-full items-center justify-center text-[13px]"
            style={{ color: "var(--ink-secondary)" }}
          >
            正在读取原帖源码...
          </div>
        ) : (
          <>
            {viewMode !== "PREVIEW" && (
              <textarea
                ref={bodyTextareaRef}
                aria-autocomplete="list"
                aria-controls={showMentions ? mentionListId : undefined}
                aria-activedescendant={showMentions && inlineSuggest.items.length > 0 ? mentionListId + "-" + inlineSuggest.active : undefined}
                onBlur={(e) => {
                  const wasComposing = isBodyComposingRef.current;
                  isBodyComposingRef.current = false;
                  if (wasComposing) {
                    const finalVal = e.currentTarget.value;
                    if (finalVal !== rawRef.current) {
                      rawRef.current = finalVal;
                      setRaw(finalVal);
                    }
                    setIsBodyComposing(false);
                  }
                  if (inlineSuggestRef.current !== null) setInlineSuggest(null);
                  flushLocalDraftOnBlur();
                }}
                onCompositionStart={() => {
                  // Track IME via ref only to avoid a full ComposerModal re-render at the start of every CJK word.
                  isBodyComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  const finalVal = e.currentTarget.value;
                  isBodyComposingRef.current = false;
                  editedText.current = true;
                  clearedBodyCategory.current = finalVal.trim() ? null : categoryId;
                  rawRef.current = finalVal;
                  setRaw(finalVal);
                  setIsBodyComposing((prev) => (prev ? false : prev));
                  syncInlineSuggestForText(finalVal, e.currentTarget.selectionStart ?? finalVal.length);
                }}
                onSelect={(event) => {
                  const prev = inlineSuggestRef.current;
                  if (!prev) return;
                  const { selectionStart, selectionEnd } = event.currentTarget;
                  if (selectionStart !== prev.endIdx || selectionEnd !== prev.endIdx) {
                    setInlineSuggest(null);
                  }
                }}
                readOnly={rawReadFailed || submitting}
                defaultValue={raw}
                onInput={(e) => {
                  if (firstTypedAtRef.current === null) {
                    firstTypedAtRef.current = Date.now();
                  }
                  const el = e.currentTarget;
                  const val = el.value;
                  editedText.current = true;
                  clearedBodyCategory.current = val.trim() ? null : categoryId;
                  rawRef.current = val;
                  if (isBodyComposingRef.current) {
                    return;
                  }
                  setRaw(val);
                  const caret = el.selectionStart ?? val.length;
                  syncInlineSuggestForText(val, caret);
                }}
                onScroll={() => {
                  if (viewMode !== "SPLIT" || scrollSyncRafRef.current !== 0) return;
                  scrollSyncRafRef.current = requestAnimationFrame(() => {
                    scrollSyncRafRef.current = 0;
                    const ta = bodyTextareaRef.current;
                    const pv = previewContainerRef.current;
                    if (!ta || !pv) return;
                    const taMax = ta.scrollHeight - ta.clientHeight;
                    const pvMax = pv.scrollHeight - pv.clientHeight;
                    if (taMax > 0 && pvMax > 0) {
                      pv.scrollTop = (ta.scrollTop / taMax) * pvMax;
                    }
                  });
                }}
                onPaste={(e) => {
                  const el = e.currentTarget;
                  const markup = pastedFeature(e.clipboardData.getData("text/plain"), el.value.slice(0, el.selectionStart),
                    el.value.slice(el.selectionEnd), el.value.slice(el.selectionStart, el.selectionEnd));
                  if (markup && !e.clipboardData.files.length) {
                    e.preventDefault();
                    insertTextAtCursor(markup);
                    return;
                  }
                  handleComposerTextareaPaste(e, {
                    textarea: bodyTextareaRef.current,
                    value: rawRef.current,
                    onUploadFiles: (files) => {
                      void uploadPreparedFiles(files);
                    },
                    onInsertText: insertTextAtCursor,
                    onWrapSelectionWithUrl: wrapSelectionWithUrl,
                  });
                }}
                placeholder={
                  request.action === "NEW_TOPIC"
                    ? `写下正文（支持粘贴或拖拽图片、键入 @提及 / :表情、Markdown 与 Discourse 语法，${submitShortcutLabel} 快速提交）`
                    : request.action === "EDIT"
                      ? `修改正文（支持粘贴或拖拽图片，${submitShortcutLabel} 快速保存）`
                      : `写下回复（支持粘贴或拖拽图片、键入 @提及 / :表情，${submitShortcutLabel} 快速发送）`
                }
                autoFocus={!isNewTopic}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (inlineSuggest && e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setInlineSuggest(null);
                    return;
                  }
                  if (inlineSuggest && inlineSuggest.items.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setInlineSuggest((prev) =>
                        prev ? { ...prev, active: (prev.active + 1) % prev.items.length } : null
                      );
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setInlineSuggest((prev) =>
                        prev
                          ? { ...prev, active: (prev.active - 1 + prev.items.length) % prev.items.length }
                          : null
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      applyInlineChoice(inlineSuggest.active);
                      return;
                    }
                  }
                  const mod = e.metaKey || e.ctrlKey;
                  if (mod && e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    handleAttemptSubmit();
                    return;
                  }
                  if (mod && !e.altKey) {
                    if (e.shiftKey && matchesShortcutKey(e, "i", "KeyI")) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (currentUser?.canUseTemplates !== false) setActivePicker("FORUM_TEMPLATE");
                      return;
                    }
                    if (e.shiftKey && matchesShortcutCode(e, [".", ">", "。", "》"], ["Period"])) {
                      e.preventDefault();
                      e.stopPropagation();
                      setActivePicker("FORUM_DATE");
                      return;
                    }
                    if (e.shiftKey && matchesShortcutKey(e, "c", "KeyC")) {
                      e.preventDefault();
                      e.stopPropagation();
                      insertAroundSelection("\n```\n", "\n```\n");
                      return;
                    }
                    if (!e.shiftKey && matchesShortcutKey(e, "b", "KeyB")) {
                      e.preventDefault();
                      e.stopPropagation();
                      insertAroundSelection("**", "**");
                      return;
                    }
                    if (!e.shiftKey && matchesShortcutKey(e, "i", "KeyI")) {
                      e.preventDefault();
                      e.stopPropagation();
                      insertAroundSelection("*", "*");
                      return;
                    }
                    if (!e.shiftKey && matchesShortcutKey(e, "k", "KeyK")) {
                      e.preventDefault();
                      e.stopPropagation();
                      const el = bodyTextareaRef.current;
                      const sel =
                        el && el.selectionEnd > el.selectionStart
                          ? rawRef.current.slice(el.selectionStart, el.selectionEnd)
                          : "";
                      if (sel && !sel.includes("\n")) {
                        setLinkText(sel);
                      }
                      setLinkMode("TOPIC");
                      setActivePicker("LINK");
                      return;
                    }
                    if (!e.shiftKey && matchesShortcutKey(e, "e", "KeyE")) {
                      e.preventDefault();
                      e.stopPropagation();
                      const el = bodyTextareaRef.current;
                      const sel =
                        el && el.selectionEnd > el.selectionStart
                          ? rawRef.current.slice(el.selectionStart, el.selectionEnd)
                          : "";
                      if (sel.includes("\n")) {
                        insertAroundSelection("\n```\n", "\n```\n");
                      } else {
                        insertAroundSelection("`", "`");
                      }
                      return;
                    }
                  }
                  if (e.key === "Tab") {
                    e.preventDefault();
                    const el = bodyTextareaRef.current;
                    if (!el) return;
                    const cur = rawRef.current;
                    const start = el.selectionStart ?? 0;
                    const end = el.selectionEnd ?? 0;
                    if (e.shiftKey) {
                      const lineStart = cur.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
                      const linePrefix = cur.slice(lineStart, lineStart + 2);
                      if (linePrefix === "  " || linePrefix.startsWith("\t")) {
                        const removeLen = linePrefix.startsWith("\t") ? 1 : 2;
                        const next = `${cur.slice(0, lineStart)}${cur.slice(lineStart + removeLen)}`;
                        rawRef.current = next;
                        setRaw(next);
                        requestAnimationFrame(() => {
                          const s = Math.max(lineStart, start - removeLen);
                          const en = Math.max(s, end - removeLen);
                          el.setSelectionRange(s, en);
                        });
                      }
                    } else {
                      insertTextAtCursor("  ");
                    }
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey && !mod && !e.altKey) {
                    const el = bodyTextareaRef.current;
                    if (el && el.selectionStart === el.selectionEnd) {
                      const pos = el.selectionStart ?? 0;
                      const cur = rawRef.current;
                      const lineStart = cur.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
                      const currentLine = cur.slice(lineStart, pos);
                      const ulMatch = currentLine.match(/^(\s*)([-*+])\s(.*)$/);
                      const olMatch = currentLine.match(/^(\s*)(\d+)\.\s(.*)$/);
                      if (ulMatch) {
                        e.preventDefault();
                        const [, indent, marker, rest] = ulMatch;
                        if (!rest.trim()) {
                          const next = `${cur.slice(0, lineStart)}${cur.slice(pos)}`;
                          rawRef.current = next;
                          setRaw(next);
                          requestAnimationFrame(() => el.setSelectionRange(lineStart, lineStart));
                        } else {
                          insertTextAtCursor(`\n${indent}${marker} `);
                        }
                        return;
                      }
                      if (olMatch) {
                        e.preventDefault();
                        const [, indent, numStr, rest] = olMatch;
                        if (!rest.trim()) {
                          const next = `${cur.slice(0, lineStart)}${cur.slice(pos)}`;
                          rawRef.current = next;
                          setRaw(next);
                          requestAnimationFrame(() => el.setSelectionRange(lineStart, lineStart));
                        } else {
                          insertTextAtCursor(`\n${indent}${Number(numStr) + 1}. `);
                        }
                        return;
                      }
                    }
                  }
                }}
                className={`lindo-scroll h-full resize-none bg-transparent text-[15px] leading-[1.78] outline-none select-text ${
                  viewMode === "SPLIT" ? "w-1/2 lindo-hairline-r" : "w-full"
                } ${isDrawer ? "px-4 py-3 pb-10" : "px-6 py-5 pb-20"}`}
                style={{
                  color: "var(--ink-body)",
                  contain: "layout style paint",
                  transform: "translateZ(0)",
                }}
              />
            )}

            {showMentions && viewMode !== "PREVIEW" && (
              <MentionSuggestions editor={bodyTextareaRef} id={mentionListId} start={inlineSuggest.startIdx}
                end={inlineSuggest.endIdx} items={inlineSuggest.items} active={inlineSuggest.active}
                loading={inlineSuggest.loading} query={inlineSuggest.query} onChoose={applyInlineChoice} />
            )}
            {viewMode !== "SOURCE" && (
              <ComposerPreviewPane
                previewHtml={previewHtml}
                viewMode={viewMode}
                isDrawer={isDrawer}
                containerRef={previewContainerRef}
              />
            )}
          </>
        )}
      </div>

      {/* 社区表情快捷补全 */}
      {inlineSuggest?.kind === "EMOJI" && inlineSuggest.items.length > 0 && (
        <div
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-5 py-1.5 no-scrollbar"
          style={{
            borderTop: "0.5px solid var(--hairline-soft)",
            backgroundColor: "var(--subtle-surface)",
          }}
        >
          <span className="shrink-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            社区表情
          </span>
          {inlineSuggest.items.map((item, idx) => {
            const active = idx === inlineSuggest.active;
            const sc = item;
            return (
              <button
                key={sc.code}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyInlineChoice(idx);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.8px] cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--active-chip-bg)" : "var(--card-surface)",
                  color: active ? "var(--active-chip-text)" : "var(--ink-primary)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span>{sc.label}</span>
                <span style={{ color: "var(--ink-tertiary)" }}>{sc.code}</span>
              </button>
            );
          })}
          <span className="ml-auto shrink-0 text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
            ↑↓ 选择 · Tab/Enter 补全
          </span>
        </div>
      )}

      {/* 编辑模式可选修改说明栏 */}
      {request.action === "EDIT" && (
        <div
          className="flex shrink-0 items-center gap-2 px-5 py-1.5"
          style={{
            borderTop: "0.5px solid var(--hairline-soft)",
            backgroundColor: "color-mix(in srgb, var(--subtle-surface) 45%, transparent)",
          }}
        >
          <span className="shrink-0 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
            修改说明
          </span>
          <input
            type="text"
            value={editReason}
            onChange={(e) => setEditReason(e.target.value)}
            placeholder="选填：简要记录本次修改原因（将展示在编辑历史中）"
            className="flex-1 bg-transparent text-[12px] outline-none"
            style={{ color: "var(--ink-primary)" }}
          />
        </div>
      )}

      {/* 底部极简状态栏（React.memo + 零分配码点计数） */}
      <ComposerFooter
        statusText={footerStatusText}
        showDiscard={showDiscardButton}
        discardDisabled={submitting || uploading}
        charCount={footerCharCount}
        submitShortcutLabel={submitShortcutLabel}
        actionLabel={actionLabel}
        onRequestDiscard={handleRequestDiscard}
      />

      {/* 抽奖话题扣除 20 积分官方规则二次确认 */}
      {showLotteryConfirm && (
        <ConfirmDialog
          title="确认发布抽奖话题？"
          detail="根据 LINUX DO 社区规则，发布带有「抽奖」标签的话题将自动消耗 20 社区积分。"
          confirmLabel="确认并发布"
          onCancel={() => setShowLotteryConfirm(false)}
          onConfirm={() => {
            setShowLotteryConfirm(false);
            executePublish();
          }}
        />
      )}

      {/* 回复抽奖/付费话题扣除社区点数二次确认 */}
      {showReplyCostConfirm && (
        <ConfirmDialog
          title="确认参与并回复？"
          detail={`回复本话题将自动扣除 ${effectiveReplyCost} 社区点数，回复成功即计入参与楼层。`}
          confirmLabel="确认并回复"
          onCancel={() => setShowReplyCostConfirm(false)}
          onConfirm={() => {
            setShowReplyCostConfirm(false);
            void executePublish();
          }}
        />
      )}

      {showActiveUploadAbortConfirm && (
        <ConfirmDialog
          title="中止正在上传的附件？"
          detail="图片/附件正在上传，返回将中止本次上传（已输入的文字草稿会保留）。"
          confirmLabel="中止上传并返回"
          cancelLabel="继续等待"
          destructive
          onCancel={() => {
            pendingProceedRef.current = null;
            setShowActiveUploadAbortConfirm(false);
          }}
          onConfirm={abortActiveUploadsAndClose}
        />
      )}

      {showUploadExitConfirm && (
        <ConfirmDialog
          title="还有附件未上传"
          detail={`关闭后将移除 ${blockedUploads.length} 个待传附件。`}
          confirmLabel="继续关闭"
          cancelLabel="继续编辑"
          destructive
          onCancel={() => {
            pendingProceedRef.current = null;
            setShowUploadExitConfirm(false);
          }}
          onConfirm={() => {
            setShowUploadExitConfirm(false);
            requestClose(pendingProceedRef.current ?? undefined, true);
          }}
        />
      )}

      {/* 显式放弃草稿二次确认（同时清除本机与云端草稿，对齐官方 Discourse 逻辑） */}
      {showDiscardConfirm && request.action !== "EDIT" && (
        <ConfirmDialog
          title="放弃当前草稿？"
          detail="将同时清除本机与云端草稿，此操作不可撤销。"
          confirmLabel="放弃草稿"
          cancelLabel="继续编辑"
          destructive
          onCancel={() => setShowDiscardConfirm(false)}
          onConfirm={() => {
            setShowDiscardConfirm(false);
            void discardAndClose();
          }}
        />
      )}

      {/* 编辑已发帖未保存修改退出确认 */}
      {showExitConfirm && request.action === "EDIT" && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          detail="当前编辑的内容尚未提交保存，关闭后修改将会丢失。"
          confirmLabel="放弃修改"
          destructive
          onCancel={() => {
            pendingProceedRef.current = null;
            setShowExitConfirm(false);
          }}
          onConfirm={() => {
            const after = pendingProceedRef.current;
            pendingProceedRef.current = null;
            setShowExitConfirm(false);
            onClose();
            after?.();
          }}
        />
      )}
      {clearFailure && <ConfirmDialog
        title={clearFailure === "cloud" ? "云端草稿未清除" : "本机草稿未清除"}
        detail="可以重试，也可以保留副本并退出。"
        confirmLabel="重试" alternateLabel="直接退出"
        onConfirm={() => void discardAndClose()}
        onAlternate={finishExit}
        onCancel={() => { pendingProceedRef.current = null; setClearFailure(null); }}
      />}
    </>
  );

  if (isDrawer) {
    return (
      <section
        ref={drawerRef}
        className="lindo-hairline-t relative z-30 flex shrink-0 flex-col shadow-[0_-10px_28px_rgba(0,0,0,0.3)]"
        style={{
          height: `${drawerHeight}px`,
          backgroundColor: "var(--card-surface)",
          contain: "style",
        }}
      >
        {editorCore}
      </section>
    );
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/52"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          requestClose();
        }
      }}
    >
      <div
        ref={sheetRef}
        data-composer-sheet="bottom"
        className={`relative flex w-full flex-col overflow-hidden rounded-t-2xl shadow-[0_-12px_32px_rgba(0,0,0,0.34)] ${
          isSheetResizing ? "" : "transition-[height] duration-150"
        }`}
        style={{
          height: `${Math.round(sheetHeightRatio * 100)}vh`,
          minHeight: "420px",
          maxHeight: "94vh",
          backgroundColor: "var(--card-surface)",
          borderTop: "0.5px solid var(--hairline)",
          contain: "style",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* 顶部 120fps 可拖拽调节高度手柄（双击恢复 3/4 屏默认高度） */}
        <div
          onMouseDown={startSheetResize}
          onDoubleClick={() => {
            setSheetHeightRatio(DEFAULT_SHEET_HEIGHT_RATIO);
            if (sheetRef.current) {
              sheetRef.current.style.height = `${Math.round(DEFAULT_SHEET_HEIGHT_RATIO * 100)}vh`;
            }
            try {
              localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(DEFAULT_SHEET_HEIGHT_RATIO));
            } catch {
              // ignore
            }
          }}
          title="上下拖拽调节编辑器高度（双击恢复 3/4 屏默认）"
          className="group flex h-[14px] w-full shrink-0 cursor-row-resize items-center justify-center"
        >
          <div
            className="h-[3.5px] w-11 rounded-full opacity-45 transition-[width,opacity] duration-150 group-hover:w-16 group-hover:opacity-95"
            style={{ backgroundColor: "var(--ink-tertiary)" }}
          />
        </div>

        {/* 最佳阅读/写作宽度的居中编辑区：单栏 900px 黄金行宽，双栏 1400px 对照预览 */}
        <div
          data-composer-editorial-container="1"
          className={`mx-auto flex min-h-0 w-full flex-1 flex-col transition-[max-width] duration-150 ${
            viewMode === "SPLIT" ? "max-w-[1400px]" : "max-w-[900px]"
          }`}
        >
          {editorCore}
        </div>
      </div>
    </div>
  );
};
