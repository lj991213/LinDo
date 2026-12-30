import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { prepareCookedHtmlCached } from "../lib/cooked";
import { formatCompactCount, formatPostTime, formatRelativeTime } from "../lib/palette";
import {
  type TopicExportScope,
  buildTopicPrintHtml,
  formatExportFloorRangeSummary,
  printTopicDocument,
  resolvePostsForTopicExport,
  saveTopicMarkdownFile,
  selectLoadedPostsForScope,
} from "../lib/topicExporter";
import type {
  PostItemModel,
  ReaderFontFamily,
  ReaderPaperMode,
  ReaderWidthMode,
  TopicDetailModel,
  TopicMapInfo,
  TopicSummary,
} from "../lib/types";
import { LinDoIcons } from "./LinDoIcons";
import { useReaderDialogFocus } from "./reader/useReaderPanels";
import { AvatarWithFlair } from "../screens/sharedUi";

export const READER_FONT_OPTIONS: ReadonlyArray<{
  key: ReaderFontFamily;
  label: string;
}> = [
  { key: "sans", label: "无衬线" },
  { key: "serif", label: "衬线阅读" },
  { key: "mono", label: "等宽" },
];

export const READER_WIDTH_OPTIONS: ReadonlyArray<{
  key: ReaderWidthMode;
  label: string;
  maxWidth: string;
}> = [
  { key: "narrow", label: "专注窄版", maxWidth: "660px" },
  { key: "standard", label: "标准", maxWidth: "780px" },
  { key: "wide", label: "宽版", maxWidth: "940px" },
  { key: "full", label: "全宽", maxWidth: "100%" },
];

export const READER_PAPER_OPTIONS: ReadonlyArray<{
  key: ReaderPaperMode;
  label: string;
  swatchBg: string;
  swatchFg: string;
}> = [
  { key: "theme", label: "跟随主题", swatchBg: "var(--canvas)", swatchFg: "var(--ink-primary)" },
  { key: "light", label: "浅白纸", swatchBg: "#FAFAFA", swatchFg: "#2C3034" },
  { key: "sepia", label: "暖黄羊皮纸", swatchBg: "#F5F1E4", swatchFg: "#3A352F" },
  { key: "dark", label: "深灰夜间", swatchBg: "#1E2022", swatchFg: "#D5D8DC" },
];

export function clampReaderFontStep(step?: number | null): number {
  const numeric = typeof step === "number" ? step : Number(step ?? 0);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(-2, Math.min(6, Math.round(numeric)));
}

export function normalizeReaderFontFamily(raw?: string | null): ReaderFontFamily {
  if (raw === "serif" || raw === "mono") return raw;
  return "sans";
}

export function normalizeReaderWidthMode(raw?: string | null): ReaderWidthMode {
  if (raw === "narrow" || raw === "wide" || raw === "full") return raw;
  return "standard";
}

export function normalizeReaderPaperMode(raw?: string | null): ReaderPaperMode {
  if (raw === "light" || raw === "sepia" || raw === "dark") return raw;
  return "theme";
}

export function resolveImmersiveTrackMaxWidth(mode: ReaderWidthMode): string {
  return (
    READER_WIDTH_OPTIONS.find((opt) => opt.key === mode)?.maxWidth ?? "780px"
  );
}

export function resolveImmersivePaperVariables(
  paperMode: ReaderPaperMode,
  fontFamily: ReaderFontFamily,
  fontStep: number
): React.CSSProperties {
  const safeStep = clampReaderFontStep(fontStep);
  const scaleMultiplier = Math.round((1 + safeStep * 0.0625) * 1000) / 1000;
  const resolvedFont =
    fontFamily === "serif"
      ? '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", Georgia, "Times New Roman", serif'
      : fontFamily === "mono"
        ? "var(--font-mono)"
        : "var(--font-sans)";

  const vars: Record<string, string | number> = {
    "--reader-immersive-scale": scaleMultiplier,
    "--reader-immersive-font": resolvedFont,
  };

  if (paperMode === "light") {
    Object.assign(vars, {
      "--canvas": "#FAFAFA",
      "--card-surface": "#FFFFFF",
      "--subtle-surface": "#F0F2F5",
      "--tonal-pill": "#E8ECEF",
      "--ink-primary": "#1A1D20",
      "--ink-body": "#2C3034",
      "--ink-secondary": "#5C636A",
      "--ink-tertiary": "#7D858E",
      "--hairline": "rgba(26, 29, 32, 0.09)",
      "--hairline-soft": "rgba(26, 29, 32, 0.06)",
      "--hover-overlay": "rgba(26, 29, 32, 0.045)",
      "--press-overlay": "rgba(26, 29, 32, 0.08)",
      backgroundColor: "#FAFAFA",
      color: "#2C3034",
    });
  } else if (paperMode === "sepia") {
    Object.assign(vars, {
      "--canvas": "#F5F1E4",
      "--card-surface": "#FAF6EB",
      "--subtle-surface": "#ECE6D5",
      "--tonal-pill": "#E4DEC9",
      "--ink-primary": "#26221D",
      "--ink-body": "#3A352F",
      "--ink-secondary": "#6E655B",
      "--ink-tertiary": "#8C8275",
      "--hairline": "rgba(58, 53, 47, 0.11)",
      "--hairline-soft": "rgba(58, 53, 47, 0.07)",
      "--hover-overlay": "rgba(58, 53, 47, 0.05)",
      "--press-overlay": "rgba(58, 53, 47, 0.09)",
      backgroundColor: "#F5F1E4",
      color: "#3A352F",
    });
  } else if (paperMode === "dark") {
    Object.assign(vars, {
      "--canvas": "#1E2022",
      "--card-surface": "#25282B",
      "--subtle-surface": "#2A2D31",
      "--tonal-pill": "#31353A",
      "--ink-primary": "#ECEFF2",
      "--ink-body": "#D5D8DC",
      "--ink-secondary": "#9AA1A9",
      "--ink-tertiary": "#777E87",
      "--hairline": "rgba(255, 255, 255, 0.075)",
      "--hairline-soft": "rgba(255, 255, 255, 0.05)",
      "--hover-overlay": "rgba(255, 255, 255, 0.05)",
      "--press-overlay": "rgba(255, 255, 255, 0.085)",
      backgroundColor: "#1E2022",
      color: "#D5D8DC",
    });
  } else {
    vars.backgroundColor = "var(--canvas)";
  }

  return vars as React.CSSProperties;
}

/* ==================== 1. TopicMapCard (#1 主帖下方话题概览条) ==================== */

export const TopicMapCard: React.FC<{
  topicMap?: TopicMapInfo;
  postsCount: number;
  views: number;
  likeCount: number;
  fallbackCreatedAt?: string;
  fallbackLastPostedAt?: string;
  onInspectUser: (username: string) => void;
  onOpenLink: (url: string, title?: string) => void;
}> = React.memo(
  ({
    topicMap,
    postsCount,
    views,
    likeCount,
    fallbackCreatedAt,
    fallbackLastPostedAt,
    onInspectUser,
    onOpenLink,
  }) => {
    const [linksExpanded, setLinksExpanded] = useState(false);

    const participants = topicMap?.participants ?? [];
    const links = topicMap?.links ?? [];
    if (postsCount <= 1 && participants.length === 0 && links.length === 0) {
      return null;
    }

    const createdAt = topicMap?.createdAt || fallbackCreatedAt || "";
    const lastPostedAt = topicMap?.lastPostedAt || fallbackLastPostedAt || "";
    const replyCount = Math.max(0, postsCount - 1);
    const visibleParticipants = participants.slice(0, 12);
    const extraParticipants = Math.max(
      0,
      Math.max(topicMap?.participantCount ?? 0, participants.length) - visibleParticipants.length
    );

    return (
      <section
        data-testid="reader-topic-map-card"
        aria-label="话题概览"
        className="my-2.5 rounded-xl px-3.5 py-2.5 select-none"
        style={{
          height: "auto",
          backgroundColor: "color-mix(in srgb, var(--subtle-surface) 64%, transparent)",
          border: "0.5px solid var(--hairline)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* 紧凑统计指标 */}
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.8px] tabular-nums">
            {createdAt && (
              <span style={{ color: "var(--ink-secondary)" }}>
                <span style={{ color: "var(--ink-tertiary)" }}>创建于 </span>
                <span className="font-medium" style={{ color: "var(--ink-primary)" }}>
                  {formatRelativeTime(createdAt)}
                </span>
              </span>
            )}
            {lastPostedAt && (
              <span style={{ color: "var(--ink-secondary)" }}>
                <span style={{ color: "var(--ink-tertiary)" }}>最后回复 </span>
                <span className="font-medium" style={{ color: "var(--ink-primary)" }}>
                  {formatRelativeTime(lastPostedAt)}
                </span>
              </span>
            )}
            <span style={{ color: "var(--ink-secondary)" }}>
              <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                {formatCompactCount(replyCount)}
              </span>
              <span style={{ color: "var(--ink-tertiary)" }}> 回复</span>
            </span>
            <span style={{ color: "var(--ink-secondary)" }}>
              <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                {formatCompactCount(views)}
              </span>
              <span style={{ color: "var(--ink-tertiary)" }}> 浏览</span>
            </span>
            {likeCount > 0 && (
              <span style={{ color: "var(--ink-secondary)" }}>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                  {formatCompactCount(likeCount)}
                </span>
                <span style={{ color: "var(--ink-tertiary)" }}> 赞</span>
              </span>
            )}
          </div>

          {/* 热门链接折叠开关 */}
          {links.length > 0 && (
            <button
              type="button"
              data-testid="topic-map-links-toggle"
              aria-expanded={linksExpanded}
              onClick={() => setLinksExpanded((v) => !v)}
              className="lindo-interactive inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap w-max cursor-pointer"
              style={{
                backgroundColor: linksExpanded ? "var(--active-chip-bg)" : "var(--card-surface)",
                border: "0.5px solid var(--hairline)",
                color: linksExpanded ? "var(--active-chip-text)" : "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.Link size={11.5} />
              <span>热门链接 ({links.length})</span>
              {linksExpanded ? (
                <LinDoIcons.ChevronUp size={11} />
              ) : (
                <LinDoIcons.ChevronDown size={11} />
              )}
            </button>
          )}
        </div>

        {/* 活跃参与者头像列（带发言数角标） */}
        {visibleParticipants.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {visibleParticipants.map((p) => (
              <button
                key={p.username}
                type="button"
                data-testid={`topic-map-participant-${p.username}`}
                title={`${p.name || p.username} (@${p.username}) · ${p.postCount} 条发言`}
                onClick={() => onInspectUser(p.username)}
                className="lindo-interactive relative inline-flex items-center rounded-full p-0.5 transition-opacity hover:opacity-90 cursor-pointer"
              >
                <AvatarWithFlair
                  username={p.username}
                  avatarTemplate={p.avatarTemplate || p.avatarUrl}
                  animatedAvatar={p.animatedAvatar}
                  primaryGroupName={p.primaryGroupName}
                  flair={p.flair}
                  sizePx={24}
                />
                {p.postCount > 1 && (
                  <span
                    className="ml-1 mr-1 rounded-full px-1 py-[0.5px] text-[10px] font-semibold leading-tight tabular-nums"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {p.postCount}
                  </span>
                )}
              </button>
            ))}
            {extraParticipants > 0 && (
              <span
                className="ml-0.5 rounded-full px-2 py-0.5 text-[10.8px] font-medium tabular-nums"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-tertiary)",
                }}
              >
                +{extraParticipants}
              </span>
            )}
          </div>
        )}

        {/* 可折叠热门链接列表 */}
        {linksExpanded && links.length > 0 && (
          <div
            data-testid="topic-map-links-list"
            className="mt-2.5 space-y-1 pt-2"
            style={{
              height: "auto",
              borderTop: "0.5px solid var(--hairline-soft)",
            }}
          >
            {links.slice(0, 15).map((link, idx) => {
              const displayLabel = link.title || link.url;
              return (
                <button
                  key={`${link.url}_${idx}`}
                  type="button"
                  onClick={() => onOpenLink(link.url, link.title || undefined)}
                  className="lindo-interactive group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px] cursor-pointer"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <LinDoIcons.Link
                      size={12}
                      className="shrink-0 opacity-65 group-hover:opacity-100"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                    <span
                      className="truncate font-medium group-hover:underline"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      {displayLabel}
                    </span>
                    {link.domain && (
                      <span
                        className="shrink-0 text-[10.8px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {link.domain}
                      </span>
                    )}
                  </div>
                  {link.clicks > 0 && (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-[0.5px] text-[10.8px] font-medium tabular-nums"
                      style={{
                        backgroundColor: "var(--card-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {formatCompactCount(link.clicks)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>
    );
  }
);

/* ==================== 2. InlineParentFloorCard (平铺流原地向上展开原楼卡片) ==================== */

export const InlineParentFloorCard: React.FC<{
  targetFloor: number;
  parentPost?: PostItemModel;
  fallbackUsername?: string;
  fallbackDisplayName?: string;
  fallbackAvatarTemplate?: string;
  isOp?: boolean;
  isLoading: boolean;
  showExactPostTime?: boolean;
  currentTopicId: number;
  onInspectUser: (username: string) => void;
  onCookedClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  onJumpToFloor: () => void;
  onCollapse: () => void;
}> = ({
  targetFloor,
  parentPost,
  fallbackUsername = "",
  fallbackDisplayName = "",
  fallbackAvatarTemplate = "",
  isOp = false,
  isLoading,
  showExactPostTime = false,
  currentTopicId,
  onInspectUser,
  onCookedClick,
  onJumpToFloor,
  onCollapse,
}) => {
  const username = parentPost?.username || fallbackUsername || "linuxdo";
  const displayName =
    parentPost?.displayName || fallbackDisplayName || username;
  const avatarTemplate = parentPost?.avatarTemplate || fallbackAvatarTemplate;
  const preparedHtml = useMemo(
    () =>
      parentPost?.cookedHtml
        ? prepareCookedHtmlCached(parentPost.cookedHtml, {
            stripPolls: false,
            currentTopicId,
          })
        : "",
    [parentPost?.cookedHtml, currentTopicId]
  );

  return (
    <div
      data-testid={`flat-inline-parent-card-${targetFloor}`}
      className="mt-1.5 mb-2 rounded-xl px-3 py-2.5"
      style={{
        height: "auto",
        backgroundColor: "color-mix(in srgb, var(--subtle-surface) 74%, transparent)",
        border: "0.5px solid var(--hairline)",
        borderLeft: "2.5px solid color-mix(in srgb, var(--brand-gold) 72%, var(--hairline))",
      }}
    >
      <div className="flex items-center justify-between gap-2 text-[11.8px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onInspectUser(username)}
            className="shrink-0 cursor-pointer transition-opacity hover:opacity-85"
          >
            <AvatarWithFlair
              username={username}
              avatarTemplate={avatarTemplate}
              animatedAvatar={parentPost?.animatedAvatar}
              primaryGroupName={parentPost?.primaryGroupName}
              flair={parentPost?.flair}
              sizePx={20}
            />
          </button>
          <button
            type="button"
            onClick={() => onInspectUser(username)}
            className="truncate font-semibold hover:underline cursor-pointer"
            style={{ color: "var(--ink-primary)" }}
          >
            {displayName}
          </button>
          {isOp && (
            <span
              className="shrink-0 rounded px-1 py-[0.5px] text-[10px] font-semibold"
              style={{
                backgroundColor: "var(--active-chip-bg)",
                color: "var(--brand-gold)",
              }}
            >
              楼主
            </span>
          )}
          <span className="shrink-0 tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
            · #{targetFloor} 楼
            {parentPost?.createdAt
              ? ` · ${formatPostTime(parentPost.createdAt, showExactPostTime)}`
              : ""}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onJumpToFloor}
            className="lindo-interactive inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.2px] font-medium whitespace-nowrap w-max cursor-pointer"
            style={{
              backgroundColor: "var(--card-surface)",
              border: "0.5px solid var(--hairline)",
              color: "var(--active-chip-text)",
            }}
          >
            <span>定位至 #{targetFloor} 楼</span>
            <LinDoIcons.ChevronRight size={11} />
          </button>
          <button
            type="button"
            aria-label="收起原楼预览"
            title="收起原楼预览"
            onClick={onCollapse}
            className="lindo-interactive flex h-5 w-5 items-center justify-center rounded-full cursor-pointer"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <LinDoIcons.ChevronUp size={12} />
          </button>
        </div>
      </div>

      <div className="mt-1.5 pl-0.5">
        {isLoading && !parentPost ? (
          <div className="py-1.5 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
            正在加载 #{targetFloor} 楼完整内容…
          </div>
        ) : preparedHtml ? (
          <div
            onClick={onCookedClick}
            className="lindo-cooked lindo-cooked-reply text-[13.5px]"
            dangerouslySetInnerHTML={{ __html: preparedHtml }}
          />
        ) : (
          <div className="py-1 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
            原楼内容不可用
          </div>
        )}
      </div>
    </div>
  );
};

/* ==================== 3. ImmersiveReaderTypographyPopover (沉浸阅读排版与纸色浮层) ==================== */

export const ImmersiveReaderTypographyPopover: React.FC<{
  anchorRect: { top: number; right: number } | null;
  fontFamily: ReaderFontFamily;
  fontStep: number;
  widthMode: ReaderWidthMode;
  paperMode: ReaderPaperMode;
  onChange: (patch: {
    readerFontFamily?: ReaderFontFamily;
    readerFontStep?: number;
    readerWidthMode?: ReaderWidthMode;
    readerPaperMode?: ReaderPaperMode;
  }) => void;
  onExitImmersive: () => void;
  onClose: () => void;
}> = ({
  anchorRect,
  fontFamily,
  fontStep,
  widthMode,
  paperMode,
  onChange,
  onExitImmersive,
  onClose,
}) => {
  const dialogRef = useReaderDialogFocus();
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const safeStep = clampReaderFontStep(fontStep);
  const stepLabel = safeStep === 0 ? "标准" : safeStep > 0 ? `+${safeStep}` : String(safeStep);
  const topPx = anchorRect ? Math.max(48, Math.round(anchorRect.top)) : 56;
  const rightPx = anchorRect ? Math.max(12, Math.round(anchorRect.right)) : 20;

  const content = (
    <div
      className="fixed inset-0 z-50"
      data-testid="immersive-typography-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        data-reader-popover="typography"
        role="dialog"
        aria-modal="true"
        aria-label="沉浸阅读排版设置"
        data-testid="immersive-typography-popover"
        onMouseDown={(e) => e.stopPropagation()}
        className="fixed z-50 w-[308px] max-w-[calc(100vw-24px)] rounded-2xl p-3.5 shadow-2xl select-none"
        style={{
          top: `${topPx}px`,
          right: `min(${rightPx}px, max(12px, 100vw - 320px))`,
          maxHeight: `calc(100vh - ${topPx + 12}px)`,
          overflowY: "auto",
          height: "auto",
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
          color: "var(--ink-primary)",
        }}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold">
            <LinDoIcons.BookOpen size={14} style={{ color: "var(--brand-gold)" }} />
            <span>沉浸阅读排版</span>
          </div>
          <button
            type="button"
            autoFocus
            aria-label="关闭排版设置"
            onClick={onClose}
            className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full cursor-pointer"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <LinDoIcons.Close size={13} />
          </button>
        </div>

        {/* 1. 字体 */}
        <div className="mb-2.5">
          <div className="mb-1 text-[11.2px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            字体
          </div>
          <div
            className="grid grid-cols-3 gap-1 rounded-xl p-1"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            {READER_FONT_OPTIONS.map((opt) => {
              const active = fontFamily === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ readerFontFamily: opt.key })}
                  className="rounded-lg py-1.5 text-[12px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--card-surface)" : "transparent",
                    color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    boxShadow: active ? "0 1px 3px rgba(0,0,0,0.12)" : undefined,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. 字号 (-2..6) */}
        <div className="mb-2.5">
          <div className="mb-1 text-[11.2px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            字号
          </div>
          <div
            className="flex items-center justify-between gap-2 rounded-xl p-1"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            <button
              type="button"
              aria-label="减小字号"
              disabled={safeStep <= -2}
              onClick={() => onChange({ readerFontStep: clampReaderFontStep(safeStep - 1) })}
              className="lindo-interactive flex h-7 w-16 items-center justify-center rounded-lg text-[12.5px] font-semibold disabled:opacity-40 cursor-pointer"
              style={{
                backgroundColor: "var(--card-surface)",
                color: "var(--ink-primary)",
              }}
            >
              A-
            </button>
            <span
              data-testid="immersive-font-step-label"
              className="text-[12px] font-semibold tabular-nums"
              style={{ color: "var(--ink-primary)" }}
            >
              {stepLabel}
            </span>
            <button
              type="button"
              aria-label="增大字号"
              disabled={safeStep >= 6}
              onClick={() => onChange({ readerFontStep: clampReaderFontStep(safeStep + 1) })}
              className="lindo-interactive flex h-7 w-16 items-center justify-center rounded-lg text-[13.5px] font-semibold disabled:opacity-40 cursor-pointer"
              style={{
                backgroundColor: "var(--card-surface)",
                color: "var(--ink-primary)",
              }}
            >
              A+
            </button>
          </div>
        </div>

        {/* 3. 版心宽度 */}
        <div className="mb-2.5">
          <div className="mb-1 text-[11.2px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            版心宽度
          </div>
          <div
            className="grid grid-cols-4 gap-1 rounded-xl p-1"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            {READER_WIDTH_OPTIONS.map((opt) => {
              const active = widthMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ readerWidthMode: opt.key })}
                  className="rounded-lg py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--card-surface)" : "transparent",
                    color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    boxShadow: active ? "0 1px 3px rgba(0,0,0,0.12)" : undefined,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. 护眼纸色 */}
        <div className="mb-3">
          <div className="mb-1 text-[11.2px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
            护眼纸色
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {READER_PAPER_OPTIONS.map((opt) => {
              const active = paperMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ readerPaperMode: opt.key })}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                    border: active
                      ? "1px solid var(--brand-gold)"
                      : "0.5px solid var(--hairline)",
                    color: active ? "var(--active-chip-text)" : "var(--ink-primary)",
                  }}
                >
                  <span
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold"
                    style={{
                      backgroundColor: opt.swatchBg,
                      color: opt.swatchFg,
                      border: "0.5px solid rgba(128,128,128,0.35)",
                    }}
                  >
                    文
                  </span>
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="flex items-center justify-between pt-2 text-[11.5px]"
          style={{ borderTop: "0.5px solid var(--hairline)" }}
        >
          <span style={{ color: "var(--ink-tertiary)" }}>快捷键 Ctrl + Alt + R</span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onExitImmersive();
            }}
            className="lindo-interactive rounded-lg px-2 py-1 font-medium cursor-pointer"
            style={{ color: "var(--ink-secondary)" }}
          >
            退出沉浸阅读
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
};

/* ==================== 4. TopicExportModal (LD-025 零 429 导出 Markdown / PDF 弹窗) ==================== */

export const TopicExportModal: React.FC<{
  summary: TopicSummary;
  detail: TopicDetailModel | null;
  opUsername: string;
  onNotice: (msg: string) => void;
  onClose: () => void;
}> = ({ summary, detail, opUsername, onNotice, onClose }) => {
  const [scope, setScope] = useState<TopicExportScope>("first");
  const [busyMode, setBusyMode] = useState<"md" | "pdf" | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyMode) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busyMode, onClose]);

  const loadedPosts = useMemo(
    () =>
      (detail?.posts ?? []).filter(
        (p) => !p.isDeletedTombstone && !p.isSmallAction
      ),
    [detail?.posts]
  );
  const totalCount = Math.max(
    detail?.postsCount ?? summary.postsCount ?? 1,
    loadedPosts.length,
    1
  );
  const opLoadedPosts = useMemo(
    () => selectLoadedPostsForScope(loadedPosts, opUsername, "op_loaded"),
    [loadedPosts, opUsername]
  );
  const allLoadedPosts = useMemo(
    () => selectLoadedPostsForScope(loadedPosts, opUsername, "all_loaded"),
    [loadedPosts, opUsername]
  );
  const previewPosts = useMemo(() => {
    if (scope === "first") {
      const first = selectLoadedPostsForScope(loadedPosts, opUsername, "first");
      return first.length > 0 ? first : [{ postNumber: 1 }];
    }
    return scope === "op_loaded" ? opLoadedPosts : allLoadedPosts;
  }, [scope, loadedPosts, opUsername, opLoadedPosts, allLoadedPosts]);

  const rangeSummary = formatExportFloorRangeSummary(
    previewPosts,
    Math.max(loadedPosts.length, scope === "first" ? 1 : 0),
    totalCount
  );

  const scopeOptions: Array<{
    key: TopicExportScope;
    title: string;
    desc: string;
    disabled?: boolean;
  }> = [
    {
      key: "first",
      title: "仅主帖 (#1)",
      desc: "适合归档长文教程、技术笔记或分享主贴",
    },
    {
      key: "op_loaded",
      title: `当前已加载的楼主楼层（${opLoadedPosts.length} 层）`,
      desc: "导出内存中已加载的楼主发言，零后台翻页请求",
      disabled: opLoadedPosts.length === 0,
    },
    {
      key: "all_loaded",
      title: `当前已加载的全部楼层（${allLoadedPosts.length} 层）`,
      desc: "导出当前已浏览加载的全部楼层讨论",
      disabled: allLoadedPosts.length === 0,
    },
  ];

  const handleExportMarkdown = async () => {
    if (busyMode) return;
    setBusyMode("md");
    try {
      const res = await saveTopicMarkdownFile({
        summary,
        detail,
        opUsername,
        scope,
      });
      if (res.savedPath) {
        onNotice(`已导出 Markdown（${res.exportedCount} 层）`);
        onClose();
      }
    } catch (err: any) {
      onNotice(err?.message || "导出 Markdown 失败，请稍后重试");
    } finally {
      setBusyMode(null);
    }
  };

  const handlePrintPdf = async () => {
    if (busyMode) return;
    setBusyMode("pdf");
    try {
      const topicId = detail?.id ?? summary.id;
      const title = detail?.title || summary.title;
      const posts = await resolvePostsForTopicExport({
        topicId,
        detail,
        opUsername,
        scope,
      });
      if (posts.length === 0) {
        onNotice("当前范围内暂无可导出的楼层");
        setBusyMode(null);
        return;
      }
      const printHtml = buildTopicPrintHtml({
        topicId,
        title,
        categoryName: detail?.categoryName || summary.categoryName,
        tags: detail?.tags?.length ? detail.tags : summary.tags,
        posts,
        loadedPostsCount: Math.max(loadedPosts.length, posts.length),
        totalPostsCount: totalCount,
      });
      onClose();
      await printTopicDocument(printHtml);
    } catch (err: any) {
      onNotice(err?.message || "调起打印面板失败，请稍后重试");
      setBusyMode(null);
    }
  };

  const dialog = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      data-testid="topic-export-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busyMode) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导出帖子"
        data-testid="topic-export-modal"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[440px] max-w-full rounded-2xl p-5 shadow-2xl select-none"
        style={{
          height: "auto",
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
          color: "var(--ink-primary)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <LinDoIcons.Download size={17} style={{ color: "var(--brand-gold)" }} />
            <h2 className="text-[15.5px] font-semibold">导出帖子</h2>
          </div>
          <button
            type="button"
            aria-label="关闭导出弹窗"
            disabled={Boolean(busyMode)}
            onClick={onClose}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <LinDoIcons.Close size={15} />
          </button>
        </div>

        <p
          className="mt-1 truncate text-[12.5px]"
          style={{ color: "var(--ink-secondary)" }}
        >
          {detail?.title || summary.title}
        </p>

        <div className="mt-3.5 space-y-2">
          {scopeOptions.map((opt) => {
            const active = scope === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                disabled={opt.disabled || Boolean(busyMode)}
                aria-pressed={active}
                data-testid={`export-scope-${opt.key}`}
                onClick={() => setScope(opt.key)}
                className="flex w-full items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-left transition-colors disabled:opacity-45 cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                  border: active
                    ? "1px solid var(--brand-gold)"
                    : "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                  style={{
                    border: active
                      ? "4.5px solid var(--brand-gold)"
                      : "1.5px solid var(--ink-tertiary)",
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-[13px] font-semibold"
                    style={{
                      color: active ? "var(--active-chip-text)" : "var(--ink-primary)",
                    }}
                  >
                    {opt.title}
                  </span>
                  <span
                    className="mt-0.5 block text-[11.5px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {opt.desc}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div
          data-testid="export-floor-range-summary"
          className="mt-3 rounded-xl px-3 py-2 text-[11.8px] leading-relaxed"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <div className="font-medium" style={{ color: "var(--ink-primary)" }}>
            {rangeSummary}
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            仅使用当前已加载内容（绝不后台抓取未加载楼层，保护账号免触发 429 限流）
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={Boolean(busyMode)}
            data-testid="export-markdown-btn"
            onClick={() => void handleExportMarkdown()}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl px-3 text-[12.8px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-55 cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            <LinDoIcons.FileText size={14} />
            <span>{busyMode === "md" ? "正在导出…" : "导出 Markdown (.md)"}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyMode)}
            data-testid="export-pdf-btn"
            onClick={() => void handlePrintPdf()}
            className="lindo-interactive inline-flex h-9 items-center justify-center gap-1.5 rounded-xl px-3 text-[12.8px] font-semibold disabled:opacity-55 cursor-pointer"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
              color: "var(--ink-primary)",
            }}
          >
            <LinDoIcons.Download size={14} />
            <span>{busyMode === "pdf" ? "正在准备…" : "打印 / 导出 PDF"}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
};

/* ==================== GitHub #29 可选右侧纵向楼层滑块 ==================== */

export function verticalScrubberFractionForFloor(floor: number, totalFloors: number): number {
  if (!Number.isFinite(totalFloors) || totalFloors <= 1) return 0;
  const raw = (floor - 1) / (totalFloors - 1);
  return Math.max(0, Math.min(1, raw));
}

export function floorForVerticalScrubberFraction(fraction: number, totalFloors: number): number {
  if (!Number.isFinite(totalFloors) || totalFloors <= 1) return 1;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const floor = 1 + Math.round(clamped * (totalFloors - 1));
  return Math.max(1, Math.min(totalFloors, floor));
}

export const VerticalFloorScrubber: React.FC<{
  enabled: boolean;
  currentFloor: number;
  totalFloors: number;
  onJump: (floor: number) => void;
}> = ({ enabled, currentFloor, totalFloors, onJump }) => {
  const dragRef = useRef<{ active: boolean; preview: number | null }>({
    active: false,
    preview: null,
  });
  const [previewFloor, setPreviewFloor] = useState<number | null>(null);
  // LD-200: Hold thumb & bubble at target floor after release until async jump settles
  // (or safety timeout elapses) so releasing never flashes back to #1.
  const [pendingJumpFloor, setPendingJumpFloor] = useState<number | null>(null);
  const jumpOriginFloorRef = useRef<number>(currentFloor);

  useEffect(() => {
    if (pendingJumpFloor === null) return;
    const clampedCurrent = Math.max(1, Math.min(totalFloors, currentFloor || 1));
    if (
      Math.abs(clampedCurrent - pendingJumpFloor) <= 1 ||
      (clampedCurrent !== jumpOriginFloorRef.current &&
        Math.abs(clampedCurrent - pendingJumpFloor) < Math.abs(jumpOriginFloorRef.current - pendingJumpFloor))
    ) {
      setPendingJumpFloor(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setPendingJumpFloor(null);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [currentFloor, pendingJumpFloor, totalFloors]);

  if (!enabled || totalFloors <= 1) return null;

  const activeFloor = previewFloor ?? pendingJumpFloor;
  const displayFloor = activeFloor ?? Math.max(1, Math.min(totalFloors, currentFloor || 1));
  const fraction = verticalScrubberFractionForFloor(displayFloor, totalFloors);
  const trackHeight = 172;
  const thumbHeight = 22;
  const thumbTop = Math.round(fraction * (trackHeight - thumbHeight));

  // Align pointer Y with thumb center across usable track range `(trackHeight - thumbHeight)`.
  const floorFromClientY = (el: HTMLElement, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.height - thumbHeight);
    const ratio = (clientY - rect.top - thumbHeight / 2) / usable;
    return floorForVerticalScrubberFraction(ratio, totalFloors);
  };

  return (
    <div
      className="pointer-events-none absolute right-2.5 top-1/2 z-20 flex -translate-y-1/2 items-center gap-2 select-none"
      aria-label="右侧纵向楼层滑块"
    >
      {activeFloor !== null && (
        <div
          data-testid="vertical-floor-scrubber-bubble"
          className="whitespace-nowrap w-max rounded-full px-2.5 py-1 text-[12px] font-semibold tabular-nums shadow-lg"
          style={{
            backgroundColor: "color-mix(in srgb, var(--card-surface) 96%, transparent)",
            border: "0.5px solid color-mix(in srgb, var(--brand-gold) 55%, var(--hairline))",
            color: "var(--brand-gold)",
          }}
        >
          #{activeFloor} / {totalFloors}
        </div>
      )}
      <div
        role="slider"
        tabIndex={0}
        aria-label="拖动快速切换楼层"
        aria-valuemin={1}
        aria-valuemax={totalFloors}
        aria-valuenow={displayFloor}
        data-testid="vertical-floor-scrubber"
        onPointerDown={(e) => {
          const target = floorFromClientY(e.currentTarget, e.clientY);
          dragRef.current = { active: true, preview: target };
          setPendingJumpFloor(null);
          setPreviewFloor(target);
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // ignore in synthetic/jsdom environments
          }
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return;
          const target = floorFromClientY(e.currentTarget, e.clientY);
          dragRef.current.preview = target;
          setPreviewFloor(target);
        }}
        onPointerUp={(e) => {
          if (!dragRef.current.active) return;
          const target = dragRef.current.preview ?? floorFromClientY(e.currentTarget, e.clientY);
          dragRef.current = { active: false, preview: null };
          jumpOriginFloorRef.current = Math.max(1, Math.min(totalFloors, currentFloor || 1));
          setPendingJumpFloor(target);
          setPreviewFloor(null);
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            // ignore
          }
          onJump(target);
        }}
        onPointerCancel={() => {
          dragRef.current = { active: false, preview: null };
          setPreviewFloor(null);
        }}
        className="pointer-events-auto relative flex w-6 cursor-ns-resize justify-center touch-none"
        style={{ height: `${trackHeight}px` }}
      >
        <div
          className="h-full w-1 rounded-full transition-colors"
          style={{
            backgroundColor:
              activeFloor !== null
                ? "color-mix(in srgb, var(--ink-tertiary) 32%, transparent)"
                : "color-mix(in srgb, var(--ink-tertiary) 18%, transparent)",
          }}
        />
        <div
          className="absolute left-1/2 w-2.5 -translate-x-1/2 rounded-full transition-colors"
          style={{
            top: `${thumbTop}px`,
            height: `${thumbHeight}px`,
            backgroundColor:
              activeFloor !== null
                ? "var(--brand-gold)"
                : "color-mix(in srgb, var(--ink-secondary) 62%, transparent)",
            border: "0.5px solid color-mix(in srgb, var(--card-surface) 70%, transparent)",
          }}
        />
      </div>
    </div>
  );
};
