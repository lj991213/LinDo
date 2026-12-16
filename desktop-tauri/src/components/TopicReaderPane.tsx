import type { GuestTarget } from "../lib/guestAndLinks";
import { MascotIllustration } from "./MascotIllustration";
import { useUiVisualMode } from "../lib/uiVisualMode";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import readingMascot from "../assets/lindo_mascot_reading.png?url";
import { openUrl } from "@tauri-apps/plugin-opener";
import { usePaneHeader } from "../lib/usePaneHeader";
import { isImeComposingEvent, matchesShortcutKey } from "../lib/imeGuard";
import { resolveEffectiveViewedFloor } from "../lib/topicReadState";
import {
  LinDoCategoryBadge,
  LinDoIcons,
  LinDoTopicTagChip,
} from "./LinDoIcons";
import type {
  ComposerLaunchRequest,
  CustomEmojiItem,
  GrantedBadge,
  PostItemModel,
  PostPollModel,
  ReaderFontFamily,
  ReaderPaperMode,
  ReaderWidthMode,
  TopicDetailModel,
  TopicSummary,
  UserProfile,
} from "../lib/types";
import {
  acceptPostSolution,
  archivePrivateMessage,
  canShowPostBoostAction,
  classifyBoostSubmitFailure,
  isPostOwnedByCurrentUser,
  isPostReactionBlocked,
  deletePostBoost,
  deletePostFloor,
  desktopScreenTrack,
  fetchPollVoters,
  fetchPostByNumber,
  fetchPostLocationById,
  fetchPostReplies,
  fetchPostsByIds,
  fetchSiteCustomEmojis,
  fetchSiteEnabledReactions,
  fetchTopicAiSummary,
  fetchTopicDetail,
  fetchTopicTailNewPosts,
  flagPost,
  getEnabledReactionsSync,
  handleTitlebarMouseDown,
  hasViewerParticipatedInTopic,
  isLotteryTopicTags,
  markManualRetryIntent,
  removePollVote,
  removeTopicBookmarks,
  sendPostBoost,
  setTopicNotificationLevel,
  SiteError,
  togglePostBookmark,
  togglePostReaction,
  useServerWait,
  voteInPoll,
} from "../lib/api";
import { forumRecoveryAction, shouldOfferManualVerifyEscape } from "../lib/verificationStatus";
import {
  classifyExternalUrl,
  type ExternalUrlAssessment,
  extractPostReplyPreview,
  isCompactForumPanelUrl,
  isDirectImageAssetHref,
  parseInternalForumLink,
  prepareCookedHtml,
  prepareCookedHtmlCached,
  rememberTrustedExternalHost,
} from "../lib/cooked";
import { detachQuoteImages, observeCookedForumImages, useForumImageSrc } from "../lib/forumMedia";
import { observeCookedRichContent } from "../lib/richDecorators";
import {
  computeFilterScrollTarget,
  describeRepliesFilterBar,
} from "../lib/topicTransition";
import { mergeIncrementalTailPosts } from "../lib/topicTailRefresh";
import {
  BookmarkReminderModal,
  extractPostHeadings,
  InTopicFindBar,
  PmParticipantsBar,
  PostRevisionsModal,
  ReactionUsersModal,
  ReaderFloorScrubberRail,
  type TopicHeadingItem,
  TopicTocPopover,
} from "./ReaderEnhancements";
import {
  computeBoostStats,
  formatCompactCount,
  formatPostTime,
  isHolographicTitle,
  resolveAvatarUrl,
  resolveCategoryVisual,
} from "../lib/palette";
import {
  AvatarWithFlair,
  ConfirmDialog,
  ExternalLinkSafetyModal,
  OfficialBadgeIcon,
  SmoothRefreshIcon,
  StatusEmojiIcon,
} from "./SecondaryScreens";

import { SiteEmojiPicker } from "./SiteEmojiPicker";
import {
  ImmersiveReaderTypographyPopover,
  InlineParentFloorCard,
  TopicExportModal,
  TopicMapCard,
  clampReaderFontStep,
  normalizeReaderFontFamily,
  normalizeReaderPaperMode,
  normalizeReaderWidthMode,
  resolveImmersivePaperVariables,
  resolveImmersiveTrackMaxWidth,
} from "./ReaderModeFeatures";
import { useLiveTopicReplies } from "../lib/useLiveTopicReplies";
import {
  type InlineReplyJumpTarget,
  shouldAnchorMiddleGapFromBelow,
} from "../lib/postReplyJump";

interface TopicReaderPaneProps {
  expandFloorRepliesByDefault?: boolean;
  flatPostStreamLayout?: boolean;
  quickSilentBookmark?: boolean;
  showPostSignatures?: boolean;
  playAnimatedSignatures?: boolean;
  showExactPostTime?: boolean;
  compactAdjacentReplyQuote?: boolean;
  onViewportScroll?: (topicId: number, scrollTop: number) => void;
  resumeScrollTop?: number;
  onViewportFloor?: (topicId: number, floor: number, regular: boolean) => void;
  pauseLiveUpdates?: boolean;
  summary: TopicSummary | null;
  detail: TopicDetailModel | null;
  isLoading: boolean;
  isFilterSwitching?: boolean;
  filterSettledNonce?: number;
  errorMessage: string | null;
  errorIsChallenge429?: boolean;
  retryAt?: number;
  targetFloor: number | null;
  highlightTargetFloor?: boolean;
  focusTargetFooter?: boolean;
  targetJumpNonce: number;
  targetInlineReply?: InlineReplyJumpTarget | null;
  onlyOpFilter: boolean;
  summaryFilter?: boolean;
  isAuthorized: boolean;
  currentUser: UserProfile | null;
  confirmedReadFloor?: number;
  showBackButton: boolean;
  canGoBackHistory?: boolean;
  previousTopicTitle?: string | null;
  onGoBackHistory?: () => void;
  feedCollapsed?: boolean;
  onToggleFeedCollapse?: () => void;
  hideQuickReplyBar?: boolean;
  emptyPlaceholderText?: string;
  onBack: () => void;
  onCloseTopic?: () => void;
  onRefresh: (opts?: {
    currentFloor?: number;
    inPlace?: boolean;
  }) => Promise<{ addedReplies?: number; error?: string } | void> | void;
  onToggleOnlyOp: () => void;
  onToggleSummaryFilter?: () => void;
  onAppendPosts: (posts: PostItemModel[], position: "before" | "after" | "replace") => void;
  onUpdateDetail?: (updater: (prev: TopicDetailModel) => TopicDetailModel) => void;
  onRemovePost?: (postId: number) => void;
  onOpenComposer: (req: ComposerLaunchRequest) => void;
  onInspectUser: (username: string) => void;
  onInspectBadge?: (badge: GrantedBadge) => void;
  onOpenImageLightbox: (src: string, gallery?: { images: string[]; index: number }) => void;
  onNavigateTopicLink: (topicId: number, postNumber?: number, title?: string, fromFloor?: number) => void;
  onSelectCategory?: (categoryId?: number, slug?: string) => void;
  onSelectTag?: (tag: string) => void;
  onOpenInAppUrl?: (url: string, opts?: { compact?: boolean; appTitle?: string }) => void;
  onPmArchiveChanged?: () => void;
  onRequestGuestLogin: (title: string, subtitle: string, target?: GuestTarget) => void;
  onTriggerVerify: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  cfAttentionNeeded?: boolean;
  onDismissCfAttention?: () => void;
  onFloorSeen: (topicId: number, floor: number) => void;
  winCaptionInset?: boolean;
  allowFindShortcut?: boolean;
  isWideReader?: boolean;
  readerFontFamily?: ReaderFontFamily;
  readerFontStep?: number;
  readerWidthMode?: ReaderWidthMode;
  readerPaperMode?: ReaderPaperMode;
  onUpdateReaderTypography?: (patch: {
    readerFontFamily?: ReaderFontFamily;
    readerFontStep?: number;
    readerWidthMode?: ReaderWidthMode;
    readerPaperMode?: ReaderPaperMode;
  }) => void;
}

const REACTION_LABEL_MAP: Record<string, string> = {
  heart: "赞",
  "+1": "支持",
  laughing: "欢乐",
  open_mouth: "惊讶",
  clap: "鼓掌",
  confetti_ball: "庆祝",
  hugs: "抱抱",
  distorted_face: "融化",
};

const REACTION_EMOJI_MAP: Record<string, string> = {
  heart: "❤️",
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  laughing: "😆",
  joy: "😂",
  rofl: "🤣",
  open_mouth: "😮",
  clap: "👏",
  confetti_ball: "🎉",
  tada: "🎉",
  hugs: "🤗",
  distorted_face: "🫠",
  saluting_face: "🫡",
  rocket: "🚀",
  fire: "🔥",
  sparkles: "✨",
  "100": "💯",
  pray: "🙏",
  eyes: "👀",
  thinking: "🤔",
  sob: "😭",
};

const BOOST_QUICK_EMOJIS = [
  "🚀",
  "🎉",
  "👍",
  "❤️",
  "🔥",
  "👏",
  "😂",
  "🤣",
  "😮",
  "🤗",
  "🫠",
  "🫡",
  "✨",
  "💯",
  "🙏",
  "💡",
];

const BOOST_QUICK_PHRASES = [
  "✋ 俺也一样",
  "🚀 前排支持",
  "🎉 感谢分享",
  "🔥 太强了",
  "❤️ 学到了",
  "🫡 瑞思拜",
];

/** Missing IDs between loaded floors. Leading and trailing pages have their own loaders. */
export function middleGapsByNextPost(stream: number[], posts: PostItemModel[], omitted: Set<number>) {
  const positions = new Map(stream.map((id, index) => [id, index]));
  const gaps = new Map<number, number[]>();
  for (let i = 1; i < posts.length; i++) {
    const before = positions.get(posts[i - 1].id);
    const after = positions.get(posts[i].id);
    if (before === undefined || after === undefined || after <= before + 1) continue;
    const ids = stream.slice(before + 1, after).filter(id => !omitted.has(id));
    if (ids.length) gaps.set(posts[i].id, ids);
  }
  return gaps;
}

function mergeInlineReplies(local: PostItemModel[], fetched?: PostItemModel[]): PostItemModel[] {
  if (!fetched?.length) return local;
  const byId = new Map(local.map(reply => [reply.id, reply]));
  for (const reply of fetched) byId.set(reply.id, reply);
  return [...byId.values()].sort((a, b) => a.postNumber - b.postNumber);
}

/** Load when this part of the reader reaches the viewport. A failed read waits for a user retry. */
interface QueuedReplyTask {
  isActive: () => boolean;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export function createReplyFetchQueue() {
  let running = false;
  const queue: QueuedReplyTask[] = [];

  const pump = () => {
    if (running) return;
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (!next.isActive()) {
        next.resolve();
        continue;
      }
      running = true;
      void next
        .run()
        .then(next.resolve, next.reject)
        .finally(() => {
          running = false;
          pump();
        });
      return;
    }
  };

  return {
    enqueue(isActive: () => boolean, run: () => Promise<void>): Promise<void> {
      if (!isActive()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        queue.push({ isActive, run, resolve, reject });
        pump();
      });
    },
    cancelPending(): void {
      while (queue.length > 0) {
        const dropped = queue.shift()!;
        dropped.resolve();
      }
    },
  };
}

// Mount the indicator only for a visible wait. Fetches and intersection checks run immediately.
function ReaderLoadingHint({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 140);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <>{children}</> : null;
}

function LazyReaderLoad({ label, load, onScrollUp = false }: {
  label: string;
  load: (element: HTMLElement, isCurrent: () => boolean) => Promise<boolean | void>;
  onScrollUp?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const [state, setState] = useState<"waiting" | "loading" | "done" | "failed">("waiting");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [rearm, setRearm] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = element.closest<HTMLElement>(".lindo-reader-scroll");
    let current = true;
    let started = false;
    const start = () => {
      if (!current || started) return;
      started = true;
      setState("loading");
      void latestLoad.current(element, () => current).then(
        (result) => {
          if (!current) return;
          if (result === false) {
            setState("waiting");
            setRearm((n) => n + 1);
          } else {
            setState("done");
          }
        },
        reason => {
          if (!current) return;
          setError(reason instanceof Error && reason.message ? reason.message : label + "加载失败");
          setState("failed");
        }
      );
    };
    const check = () => {
      if (started || !root || !root.clientHeight) return;
      const bounds = root.getBoundingClientRect();
      const row = element.getBoundingClientRect();
      if (row.top < bounds.bottom + 160 && row.bottom > bounds.top - 160) start();
    };
    if (attempt > 0) {
      start();
      return () => { current = false; };
    }
    if (onScrollUp && root) {
      let previousTop = root.scrollTop;
      let touchY = 0;
      const scroll = () => {
        if (root.scrollTop < previousTop) check();
        previousTop = root.scrollTop;
      };
      // At the very top a wheel or touch gesture can arrive without a scroll event.
      const wheel = (e: WheelEvent) => { if (!e.ctrlKey && e.deltaY < 0) check(); };
      const touchStart = (e: TouchEvent) => { touchY = e.touches[0]?.clientY ?? 0; };
      const touchMove = (e: TouchEvent) => {
        const y = e.touches[0]?.clientY ?? touchY;
        if (e.touches.length === 1 && y > touchY) check();
        touchY = y;
      };
      root.addEventListener("scroll", scroll, { passive: true });
      root.addEventListener("wheel", wheel, { passive: true });
      root.addEventListener("touchstart", touchStart, { passive: true });
      root.addEventListener("touchmove", touchMove, { passive: true });
      return () => {
        current = false;
        root.removeEventListener("scroll", scroll);
        root.removeEventListener("wheel", wheel);
        root.removeEventListener("touchstart", touchStart);
        root.removeEventListener("touchmove", touchMove);
      };
    }
    if (typeof IntersectionObserver !== "undefined") {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          start();
        }
      }, { root, rootMargin: "160px 0px" });
      observer.observe(element);
      return () => { current = false; observer.disconnect(); };
    }
    check();
    root?.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      current = false;
      root?.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, [attempt, rearm, label, onScrollUp]);
  return (
    <div ref={ref} className={`relative text-center text-[12px] ${onScrollUp ? "min-h-px" : "min-h-11"}`} style={{ color: "var(--ink-secondary)" }}>
      {onScrollUp && state === "waiting" && <button type="button" className="sr-only focus:not-sr-only" onClick={() => setAttempt(n => n + 1)}>加载{label}</button>}
      {state === "loading" && (
        <ReaderLoadingHint>
          <span
            role="status"
            aria-label={`正在加载${label}`}
            data-lazy-reader-loading={label}
            className={`pointer-events-none absolute inset-x-0 flex items-center justify-center gap-1.5 whitespace-nowrap ${onScrollUp ? "bottom-0 py-1.5" : "inset-y-0"}`}
          >
            <MascotIllustration pose="waiting" sizePx={20} className="lindo-mascot-sway" />
            <span>加载中</span>
          </span>
        </ReaderLoadingHint>
      )}
      {state === "failed" && <button type="button" onClick={() => { setState("waiting"); setAttempt(n => n + 1); }}>{error} · 点击重试</button>}
    </div>
  );
}

function resolveReactionFallbackImg(
  reactionId: string,
  customMap?: Record<string, string>
): string {
  const clean = reactionId.trim().replace(/^:|:$/g, "").toLowerCase();
  if (customMap && customMap[clean]) {
    return customMap[clean];
  }
  const normalized = ["+1", "thumbsup", "thumb_up"].includes(clean)
    ? "+1"
    : ["-1", "thumbsdown"].includes(clean)
      ? "-1"
      : clean;
  return `https://cdn.ldstatic.com/images/emoji/twemoji/${normalized}.png?v=12`;
}

const NOTIFICATION_LEVELS: Array<{ level: number; label: string; desc: string }> = [
  { level: 3, label: "关注", desc: "每条新回复均通知" },
  { level: 2, label: "跟踪", desc: "显示新回复数量" },
  { level: 1, label: "常规", desc: "仅被 @ 或回复时通知" },
  { level: 0, label: "免扰", desc: "屏蔽此话题通知" },
];

const BoostInlineComposer = React.memo<{
  post: PostItemModel;
  topicId?: number;
  siteCustomEmojis: CustomEmojiItem[];
  onEnsureSiteEmojis: () => void;
  onAppendPosts: (posts: PostItemModel[], position: "before" | "after") => void;
  onRefresh: () => void;
  onShowToast: (msg: string) => void;
  onClose: () => void;
}>(function BoostInlineComposer({
  post,
  topicId,
  siteCustomEmojis,
  onEnsureSiteEmojis,
  onAppendPosts,
  onRefresh,
  onShowToast,
  onClose,
}) {
  const [draftText, setDraftText] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const boostStats = computeBoostStats(draftText);
  const counterOverLimit = boostStats.exceedsLength || boostStats.exceedsEmojiLimit;
  const canSendNow = boostStats.canSubmit && !submitting;

  const submitBoostNow = async (rawText: string) => {
    const stats = computeBoostStats(rawText);
    if (!stats.canSubmit || submitting) return;
    setSubmitting(true);
    try {
      const created = await sendPostBoost(
        post.id,
        rawText.trim(),
        topicId && topicId > 0 ? { topicId } : undefined
      );
      if (created) {
        onAppendPosts(
          [
            {
              ...post,
              boosts: [...post.boosts, created],
              canBoost: false,
              hasBoostsField: true,
              hasCanBoostField: true,
            },
          ],
          "after"
        );
      } else {
        onRefresh();
      }
      setDraftText("");
      setEmojiOpen(false);
      onClose();
    } catch (err: any) {
      if (err instanceof SiteError && err.isVerification) {
        // User dismissed the already-presented compact security card
      } else {
        const classified = classifyBoostSubmitFailure(err);
        if (classified.disableCanBoost) {
          onAppendPosts(
            [
              {
                ...post,
                canBoost: false,
                hasCanBoostField: true,
              },
            ],
            "after"
          );
          setEmojiOpen(false);
          onClose();
        }
        onShowToast(classified.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mt-2 space-y-1.5">
      {counterOverLimit && (
        <div className="px-1 text-[11.8px] font-medium" style={{ color: "#EF4444" }}>
          {boostStats.exceedsEmojiLimit
            ? `最多添加 ${boostStats.maxEmojiCount} 个表情`
            : `最多输入 ${boostStats.maxVisibleLength} 个字符`}
        </div>
      )}

      <div
        className="flex h-[38px] items-center gap-1.5 rounded-[10px] px-1.5"
        style={{
          backgroundColor: "var(--subtle-surface)",
          border: counterOverLimit
            ? "0.5px solid var(--error-border)"
            : "0.5px solid var(--hairline)",
        }}
      >
        <button
          type="button"
          title={emojiOpen ? "收起表情与快捷短语" : "选择表情或快捷短语"}
          onClick={() => {
            setEmojiOpen((v) => {
              const next = !v;
              if (next) onEnsureSiteEmojis();
              return next;
            });
          }}
          className="lindo-interactive flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: emojiOpen ? "var(--active-chip-bg)" : "transparent",
            color: emojiOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
          }}
        >
          <LinDoIcons.Smile size={17} />
        </button>

        <input
          type="text"
          autoFocus
          value={draftText}
          onChange={(e) => setDraftText(e.target.value.replace(/\n/g, " "))}
          placeholder="说点什么…"
          className="flex-1 bg-transparent px-1 text-[13px] outline-none"
          style={{ color: "var(--ink-primary)" }}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void submitBoostNow(draftText);
            } else if (e.key === "Escape") {
              setEmojiOpen(false);
              onClose();
            }
          }}
        />

        <span
          className="shrink-0 text-[11.8px] font-medium tabular-nums"
          style={{
            color: counterOverLimit ? "#EF4444" : "var(--ink-tertiary)",
          }}
        >
          {boostStats.visibleLength}/{boostStats.maxVisibleLength}
        </span>

        <button
          type="button"
          disabled={!canSendNow}
          onClick={() => void submitBoostNow(draftText)}
          title="发送短评"
          className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:cursor-default"
          style={{
            backgroundColor: canSendNow ? "var(--active-chip-bg)" : "transparent",
            color: canSendNow
              ? "var(--brand-gold)"
              : "color-mix(in srgb, var(--ink-tertiary) 45%, transparent)",
          }}
        >
          <LinDoIcons.Send size={15.5} />
        </button>

        <button
          type="button"
          title="收起短评"
          onClick={() => {
            setEmojiOpen(false);
            onClose();
          }}
          className="lindo-interactive flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
          style={{ color: "var(--ink-tertiary)" }}
        >
          <LinDoIcons.Close size={13.5} />
        </button>
      </div>

      {emojiOpen && (
        <div
          className="rounded-xl p-2.5 space-y-2"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline-soft)",
          }}
        >
          <div className="flex flex-wrap items-center gap-1">
            {BOOST_QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                type="button"
                onClick={() => setDraftText(phrase)}
                className="lindo-interactive rounded-full px-2.5 py-0.5 text-[11.2px] font-medium"
                style={{
                  backgroundColor: "var(--canvas)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                {phrase}
              </button>
            ))}
          </div>
          <SiteEmojiPicker
            items={siteCustomEmojis}
            disabled={!boostStats.canAddEmoji}
            onSelect={(item) => setDraftText((prev) => `${prev}:${item.name}: `)}
            quick={
              <div className="flex flex-wrap items-center gap-0.5">
                {BOOST_QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    disabled={!boostStats.canAddEmoji}
                    onClick={() => setDraftText((prev) => `${prev}${em}`)}
                    className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-lg text-[15px] disabled:opacity-35 cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            }
          />
        </div>
      )}
    </div>
  );
});

const ReplyThumbPreview = React.memo<{
  url: string;
  fullUrl: string;
  onOpenLightbox: (src: string) => void;
}>(({ url, fullUrl, onOpenLightbox }) => {
  const src = useForumImageSrc(url);
  if (!src) return null;
  return (
    <span
      role="button"
      tabIndex={0}
      title="点击预览原楼配图"
      onClick={(e) => {
        e.stopPropagation();
        onOpenLightbox(fullUrl);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onOpenLightbox(fullUrl);
        }
      }}
      className="ml-2 h-9 w-9 shrink-0 overflow-hidden rounded-lg transition-opacity hover:opacity-85 cursor-pointer"
      style={{
        backgroundColor: "var(--subtle-surface)",
        border: "0.5px solid var(--hairline)",
      }}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover"
      />
    </span>
  );
});

const expandedQuoteCleanup = new WeakMap<HTMLElement, () => void>();

function releaseQuote(quote: HTMLElement) {
  expandedQuoteCleanup.get(quote)?.();
  expandedQuoteCleanup.delete(quote);
  detachQuoteImages(quote);
}

function replaceQuote(quote: HTMLElement, html: string) {
  quote.querySelectorAll<HTMLElement>("blockquote").forEach(releaseQuote);
  releaseQuote(quote);
  quote.innerHTML = html;
  const images = observeCookedForumImages(quote);
  const rich = observeCookedRichContent(quote);
  expandedQuoteCleanup.set(quote, () => { images(); rich(); });
}

/**
 * Memoized post HTML body so scrolling, visible-floor updates, or quote popovers NEVER re-run
 * `prepareCookedHtml` or `dangerouslySetInnerHTML`, keeping native text selection 100% intact & 120fps smooth.
 */
const MemoizedCookedBody = React.memo<{
  rawHtml: string;
  inlineReply?: boolean;
  stripPolls: boolean;
  currentTopicId?: number;
  onCookedClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  className?: string;
  quotePostId?: number;
  quoteFloor?: number;
}>(
  ({
    rawHtml,
    inlineReply,
    stripPolls,
    currentTopicId,
    onCookedClick,
    className = "lindo-cooked mt-3",
    quotePostId,
    quoteFloor,
  }) => {
    const bodyRef = useRef<HTMLDivElement | null>(null);
    const sanitized = useMemo(
      () => prepareCookedHtml(rawHtml, { stripPolls, currentTopicId, inlineReply }),
      [rawHtml, stripPolls, currentTopicId, inlineReply]
    );
    useEffect(() => {
      const body = bodyRef.current;
      const cleanupImgs = observeCookedForumImages(body);
      const cleanupRich = observeCookedRichContent(body);
      return () => {
        body?.querySelectorAll<HTMLElement>("blockquote").forEach(releaseQuote);
        cleanupImgs();
        cleanupRich();
      };
    }, [sanitized]);
    return (
      <div
        ref={bodyRef}
        className={className}
        data-quote-post-id={quotePostId}
        data-quote-floor={quoteFloor}
        onClick={onCookedClick}
        dangerouslySetInnerHTML={{ __html: sanitized }}
      />
    );
  },
  (prev, next) =>
    prev.rawHtml === next.rawHtml &&
    prev.inlineReply === next.inlineReply &&
    prev.stripPolls === next.stripPolls &&
    prev.currentTopicId === next.currentTopicId &&
    prev.onCookedClick === next.onCookedClick &&
    prev.className === next.className &&
    prev.quotePostId === next.quotePostId &&
    prev.quoteFloor === next.quoteFloor
);

function ExactFloorTime({ floor, iso }: { floor: number; iso: string }) {
  return (
    <span className="min-w-0 text-right">
      #{floor} · <time dateTime={iso}>{formatPostTime(iso, true)}</time>
    </span>
  );
}

const BARE_SIGNATURE_URL_RE = /^(https?:\/\/\S+|\/\/\S+|\/uploads\/\S+)$/i;
const MD_SIGNATURE_IMG_RE = /^!\[[^\]]*\]\((https?:\/\/[^\s)]+|\/\/[^\s)]+|\/uploads\/[^\s)]+)\)$/i;

function escapeSignatureAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function resolveSignatureUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `https://linux.do${trimmed}`;
  return trimmed;
}

export function normalizeUserSignatureHtml(rawSignature?: string | null): string {
  const trimmed = String(rawSignature || "").trim();
  if (!trimmed) return "";
  if (!trimmed.includes("<") && BARE_SIGNATURE_URL_RE.test(trimmed)) {
    const resolved = resolveSignatureUrl(trimmed);
    return `<img class="lindo-signature-img" src="${escapeSignatureAttr(resolved)}" alt="signature" loading="lazy" decoding="async" />`;
  }
  const mdMatch = MD_SIGNATURE_IMG_RE.exec(trimmed);
  if (mdMatch?.[1]) {
    const resolved = resolveSignatureUrl(mdMatch[1]);
    return `<img class="lindo-signature-img" src="${escapeSignatureAttr(resolved)}" alt="signature" loading="lazy" decoding="async" />`;
  }
  return trimmed;
}

const MemoizedPostSignature = React.memo<{
  rawSignature: string;
  playAnimated: boolean;
  currentTopicId?: number;
  onCookedClick: (e: React.MouseEvent<HTMLDivElement>) => void;
}>(
  ({ rawSignature, playAnimated, currentTopicId, onCookedClick }) => {
    const sigRef = useRef<HTMLDivElement | null>(null);
    const [inViewport, setInViewport] = useState(true);
    const markup = useMemo(() => {
      const normalized = normalizeUserSignatureHtml(rawSignature);
      const html = normalized && prepareCookedHtml(normalized, { currentTopicId }).trim();
      return html ? { __html: html } : null;
    }, [rawSignature, currentTopicId]);

    // Changing playback/visibility must not recreate the image or retry a dead host.
    useEffect(() => {
      const el = sigRef.current;
      if (!el || !markup) return;
      return observeCookedForumImages(el);
    }, [markup]);

    useEffect(() => {
      const el = sigRef.current;
      if (!el || !markup || typeof IntersectionObserver === "undefined") return;
      const io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            setInViewport(entry.isIntersecting);
          }
        },
        { rootMargin: "96px 0px" }
      );
      io.observe(el);
      return () => io.disconnect();
    }, [markup]);

    useEffect(() => {
      const el = sigRef.current;
      if (!el || !markup) return;
      const syncSvgPlayback = () => {
        const docVisible = typeof document === "undefined" || !document.hidden;
        const shouldRun = playAnimated && inViewport && docVisible;
        el.querySelectorAll("svg").forEach((svg) => {
          try {
            const animSvg = svg as SVGSVGElement & {
              pauseAnimations?: () => void;
              unpauseAnimations?: () => void;
            };
            if (!shouldRun) {
              animSvg.pauseAnimations?.();
            } else {
              animSvg.unpauseAnimations?.();
            }
          } catch {
            // ignore SVG SMIL API absence in jsdom
          }
        });
      };
      syncSvgPlayback();
      document.addEventListener("visibilitychange", syncSvgPlayback);
      return () => {
        document.removeEventListener("visibilitychange", syncSvgPlayback);
      };
    }, [markup, playAnimated, inViewport]);

    if (!markup) return null;
    const effectivePlay = playAnimated && inViewport;
    return (
      <div
        ref={sigRef}
        data-post-signature="1"
        data-sig-offscreen={inViewport ? undefined : "1"}
        onClick={onCookedClick}
        className={`lindo-post-signature${effectivePlay ? "" : " lindo-post-signature--static"}`}
        dangerouslySetInnerHTML={markup}
      />
    );
  },
  (prev, next) =>
    prev.rawSignature === next.rawSignature &&
    prev.playAnimated === next.playAnimated &&
    prev.currentTopicId === next.currentTopicId &&
    prev.onCookedClick === next.onCookedClick
);

function ToolbarTopicTitle({ title }: { title: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      aria-expanded={expanded}
      title={title}
      onClick={() => setExpanded(!expanded)}
      className="min-w-0 max-w-full shrink text-left text-[13px] font-semibold leading-5 text-[var(--ink-primary)]"
    >
      <span className={expanded ? "line-clamp-6 whitespace-normal [overflow-wrap:anywhere] py-1" : "block truncate"}>
        {title}
      </span>
    </button>
  );
}

export const TopicReaderPane: React.FC<TopicReaderPaneProps> = ({
  expandFloorRepliesByDefault = false,
  flatPostStreamLayout = false,
  quickSilentBookmark = false,
  showPostSignatures = true,
  playAnimatedSignatures = true,
  showExactPostTime = false,
  compactAdjacentReplyQuote = true,
  onViewportFloor,
  onViewportScroll,
  resumeScrollTop,
  pauseLiveUpdates = false,
  summary,
  detail,
  isLoading,
  isFilterSwitching = false,
  filterSettledNonce = 0,
  errorMessage,
  errorIsChallenge429 = false,
  retryAt = 0,
  targetFloor,
  highlightTargetFloor = false,
  focusTargetFooter = false,
  targetJumpNonce,
  targetInlineReply = null,
  onlyOpFilter,
  summaryFilter = false,
  isAuthorized,
  currentUser,
  confirmedReadFloor = 0,
  showBackButton,
  canGoBackHistory = false,
  previousTopicTitle = null,
  onGoBackHistory,
  feedCollapsed = false,
  onToggleFeedCollapse,
  hideQuickReplyBar = false,
  emptyPlaceholderText = "选一篇帖子，开始阅读",
  onBack,
  onCloseTopic,
  onRefresh,
  onToggleOnlyOp,
  onToggleSummaryFilter,
  onAppendPosts,
  onUpdateDetail,
  onRemovePost,
  onOpenComposer: rawOnOpenComposer,
  onInspectUser,
  onInspectBadge,
  onOpenImageLightbox,
  onNavigateTopicLink,
  onSelectCategory,
  onSelectTag,
  onOpenInAppUrl,
  onPmArchiveChanged,
  onRequestGuestLogin,
  onTriggerVerify,
  isPinned = false,
  onTogglePin,
  cfAttentionNeeded = false,
  onDismissCfAttention,
  onFloorSeen,
  winCaptionInset = true,
  allowFindShortcut = true,
  isWideReader,
  readerFontFamily,
  readerFontStep,
  readerWidthMode,
  readerPaperMode,
  onUpdateReaderTypography,
}) => {
  const { hideMascot } = useUiVisualMode();
  const onOpenComposer = useCallback(
    (req: ComposerLaunchRequest) => {
      if (req.action === "REPLY" && detail) {
        const effTags = detail.tags?.length ? detail.tags : summary?.tags;
        rawOnOpenComposer({
          replyCost: Math.max(0, detail.replyCost ?? 0),
          isLotteryTopic: isLotteryTopicTags(effTags),
          hasParticipated: hasViewerParticipatedInTopic(detail, currentUser),
          ...req,
        });
        return;
      }
      rawOnOpenComposer(req);
    },
    [rawOnOpenComposer, detail, summary?.tags, currentUser]
  );
  const isNonMacPlatform = (() => {
    if (typeof document !== "undefined") {
      const dp = document.documentElement.dataset.platform;
      if (dp === "windows" || dp === "linux") return true;
      if (dp === "macos") return false;
    }
    if (typeof navigator !== "undefined") {
      const plat = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
      if (plat.includes("win") || plat.includes("linux")) return true;
      if (plat.includes("mac")) return false;
    }
    return false;
  })();
  const modKey = isNonMacPlatform ? "Ctrl+" : "⌘";
  const header = usePaneHeader();
  const headerHeightRef = header.heightRef;
  const replyFetchQueue = useMemo(() => createReplyFetchQueue(), [detail?.id]);
  useEffect(() => () => replyFetchQueue.cancelPending(), [replyFetchQueue]);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // On WebView2 the offscreen estimates can change again after the visible floor
  // updates. During a tail append that can make Chromium move a stationary reader.
  const previousPage = useRef<{ topic: number; last: number; count: number } | null>(null);
  const lastPostId = detail?.posts.at(-1)?.id;
  useLayoutEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || document.documentElement.dataset.platform !== "windows") return;
    const previous = previousPage.current;
    previousPage.current = detail && lastPostId != null
      ? { topic: detail.id, last: lastPostId, count: detail.posts.length }
      : null;
    // Keep normal anchoring for earlier pages, gaps, topic switches and replacements.
    if (!previous || !detail || previous.topic !== detail.id ||
        previous.count >= detail.posts.length || detail.posts[previous.count - 1]?.id !== previous.last) return;
    const saved = root.style.overflowAnchor;
    root.style.overflowAnchor = "none";
    let height = -1, stableFrames = 0, frames = 0;
    const restore = () => { root.style.overflowAnchor = saved; };
    const measure = () => {
      const next = root.scrollHeight;
      stableFrames = next === height ? stableFrames + 1 : 0;
      height = next;
      // Stop after two unchanged frames, bounded even if media keeps resizing.
      if (stableFrames >= 2 || ++frames >= 8) restore();
      else frame = requestAnimationFrame(measure);
    };
    let frame = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(frame);
      restore();
    };
  }, [detail?.id, lastPostId, detail?.posts.length]);

  const headlineRef = useRef<HTMLHeadingElement | null>(null);
  const [headlineAboveToolbar, setHeadlineAboveToolbar] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [notifMenuOpen, setNotifMenuOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [aiSummaryOpen, setAiSummaryOpen] = useState(false);
  const [aiSummaryText, setAiSummaryText] = useState<string | null>(null);
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [flashTarget, setFlashTarget] = useState<{ topicId: number; floor: number } | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flashInlineReply, setFlashInlineReply] = useState<{ topicId: number; postId: number } | null>(null);
  const flashInlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpSettlingUntilRef = useRef(0);
  const activeJumpTargetFloorRef = useRef<number | null>(targetFloor);
  const activeJumpWatchCleanupRef = useRef<(() => void) | null>(null);
  const lastHandledInlineJumpNonceRef = useRef(0);
  const targetFloorRef = useRef<number | null>(targetFloor);
  targetFloorRef.current = targetFloor;
  const [currentVisibleFloor, setCurrentVisibleFloor] = useState(1);

  const cancelActiveJumpWatch = useCallback(() => {
    const cleanup = activeJumpWatchCleanupRef.current;
    activeJumpWatchCleanupRef.current = null;
    if (cleanup) cleanup();
  }, []);

  const alignFloorElement = useCallback(
    (
      container: HTMLElement,
      el: HTMLElement,
      options?: {
        focusFooter?: boolean;
        highlight?: boolean;
        mode?: "exact" | "nearest" | "last" | "resume";
        behavior?: ScrollBehavior;
      }
    ) => {
      const focusFooter = Boolean(options?.focusFooter);
      const mode = options?.mode ?? "exact";
      const behavior = options?.behavior ?? ("instant" as ScrollBehavior);
      const containerRect = container.getBoundingClientRect();
      const floorRect = el.getBoundingClientRect();
      const hasMeasuredLayout = container.clientHeight > 0 && floorRect.height > 0;

      if (focusFooter) {
        const footerEl = el.querySelector<HTMLElement>('[data-floor-actions="1"]') ?? el;
        const footerRect = footerEl.getBoundingClientRect();
        if (!hasMeasuredLayout) {
          footerEl.scrollIntoView({ block: "end", behavior });
          return;
        }
        const topPadding = Math.max(headerHeightRef.current, 56) + 12;
        const bottomPadding = 72;
        const floorTopInContent = container.scrollTop + (floorRect.top - containerRect.top);
        const footerBottomInContent =
          container.scrollTop + (footerRect.bottom - containerRect.top);
        const nextTop =
          footerBottomInContent - floorTopInContent <=
          container.clientHeight - topPadding - bottomPadding
            ? Math.max(0, floorTopInContent - topPadding)
            : Math.max(0, footerBottomInContent - (container.clientHeight - bottomPadding));
        if (behavior === "smooth" && typeof container.scrollTo === "function") {
          container.scrollTo({ top: nextTop, behavior: "smooth" });
        } else {
          container.scrollTop = nextTop;
        }
        return;
      }

      if (!hasMeasuredLayout) {
        el.scrollIntoView({
          block: options?.highlight ? "center" : "start",
          behavior,
        });
        return;
      }

      // Use the same reading line as collectVisibleFloors. A gap here slowly
      // walks the saved position back one reply on each close and reopen.
      const topPadding = mode === "resume" ? headerHeightRef.current : Math.max(headerHeightRef.current, 56) + 12;
      const bottomPadding = 72;
      const floorTopInContent = container.scrollTop + (floorRect.top - containerRect.top);
      const available = container.clientHeight - topPadding - bottomPadding;

      let nextTop: number;
      if (mode === "last") {
        const floorBottomInContent = container.scrollTop + (floorRect.bottom - containerRect.top);
        if (floorRect.height <= available) {
          nextTop = Math.max(
            0,
            Math.min(
              floorTopInContent - topPadding,
              Math.max(0, floorBottomInContent - (container.clientHeight - bottomPadding))
            )
          );
        } else {
          nextTop = Math.max(0, floorTopInContent - topPadding);
        }
      } else if (options?.highlight && floorRect.height <= available) {
        nextTop = Math.max(
          0,
          floorTopInContent - Math.max(topPadding, (container.clientHeight - floorRect.height) * 0.35)
        );
      } else {
        nextTop = Math.max(0, floorTopInContent - topPadding);
      }

      if (behavior === "smooth" && typeof container.scrollTo === "function") {
        container.scrollTo({ top: nextTop, behavior: "smooth" });
      } else {
        container.scrollTop = nextTop;
      }
    },
    [headerHeightRef]
  );

  const attachJumpSettleWatch = useCallback(
    (
      container: HTMLElement,
      observeEls: HTMLElement[],
      onAlign: () => void,
      durationMs: number
    ): (() => void) => {
      cancelActiveJumpWatch();
      let stopped = false;
      let observer: ResizeObserver | null = null;
      let stopTimer: ReturnType<typeof setTimeout> | null = null;
      const stopWatching = () => {
        if (stopped) return;
        stopped = true;
        jumpSettlingUntilRef.current = 0;
        if (activeJumpWatchCleanupRef.current === stopWatching) {
          activeJumpWatchCleanupRef.current = null;
        }
        observer?.disconnect();
        observer = null;
        if (stopTimer) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        container.removeEventListener("wheel", stopWatching);
        container.removeEventListener("pointerdown", stopWatching);
        container.removeEventListener("touchstart", stopWatching);
        container.removeEventListener("keydown", stopWatching);
      };
      if (typeof ResizeObserver !== "undefined" && observeEls.length > 0) {
        observer = new ResizeObserver(() => {
          if (!stopped) onAlign();
        });
        for (const node of observeEls) observer.observe(node);
        container.addEventListener("wheel", stopWatching, { passive: true });
        container.addEventListener("pointerdown", stopWatching, { passive: true });
        container.addEventListener("touchstart", stopWatching, { passive: true });
        container.addEventListener("keydown", stopWatching, { passive: true });
        stopTimer = setTimeout(stopWatching, durationMs);
        activeJumpWatchCleanupRef.current = stopWatching;
      }
      return stopWatching;
    },
    [cancelActiveJumpWatch]
  );

  useEffect(() => cancelActiveJumpWatch, [cancelActiveJumpWatch]);

  const opFloorPost = useMemo(
    () => detail?.posts.find((p) => p.postNumber === 1) ?? null,
    [detail?.posts]
  );
  const resolvedTopicOp = useMemo(() => {
    const summaryOp = summary?.originalPoster;
    const summaryHasRealOp = Boolean(
      summaryOp?.username && (summaryOp.username !== "linuxdo" || summaryOp.avatarTemplate)
    );
    const username =
      opFloorPost?.username ||
      detail?.opUsername ||
      (summaryHasRealOp ? summaryOp?.username : "") ||
      "";
    const displayName =
      opFloorPost?.displayName ||
      detail?.opDisplayName ||
      (summaryHasRealOp ? summaryOp?.name : undefined) ||
      username;
    const avatarTemplate =
      opFloorPost?.avatarTemplate ||
      detail?.opAvatarTemplate ||
      (summaryHasRealOp ? summaryOp?.avatarTemplate : "") ||
      "";
    const animatedAvatar =
      opFloorPost?.animatedAvatar ??
      detail?.opAnimatedAvatar ??
      (summaryHasRealOp ? summaryOp?.animatedAvatar : null) ??
      null;
    return { username, displayName, avatarTemplate, animatedAvatar };
  }, [opFloorPost, detail?.opUsername, detail?.opDisplayName, detail?.opAvatarTemplate, detail?.opAnimatedAvatar, summary?.originalPoster]);

  const clearFloorFlash = useCallback(() => {
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setFlashTarget(null);
  }, []);

  const triggerFloorFlash = useCallback((topicId: number, floor: number) => {
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setFlashTarget({ topicId, floor });
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlashTarget(null);
    }, 1450);
  }, []);

  const clearInlineReplyFlash = useCallback(() => {
    if (flashInlineTimerRef.current) {
      clearTimeout(flashInlineTimerRef.current);
      flashInlineTimerRef.current = null;
    }
    setFlashInlineReply(null);
  }, []);

  const triggerInlineReplyFlash = useCallback((topicId: number, postId: number) => {
    if (flashInlineTimerRef.current) {
      clearTimeout(flashInlineTimerRef.current);
      flashInlineTimerRef.current = null;
    }
    setFlashInlineReply({ topicId, postId });
    flashInlineTimerRef.current = setTimeout(() => {
      flashInlineTimerRef.current = null;
      setFlashInlineReply(null);
    }, 1800);
  }, []);

  useEffect(() => clearFloorFlash, [clearFloorFlash]);
  useEffect(() => clearInlineReplyFlash, [clearInlineReplyFlash]);
  const [floorNavOpen, setFloorNavOpen] = useState(false);
  const floorNavButtonRef = useRef<HTMLButtonElement>(null);
  const [floorInputVal, setFloorInputVal] = useState("1");
  const postCount = Math.max(1, detail?.postsCount ?? summary?.postsCount ?? 1);
  const lastFloor = useMemo(() => (detail?.posts ?? []).reduce(
    (highest, post) => Math.max(highest, post.postNumber),
    Math.max(postCount, detail?.highestPostNumber ?? 0, summary?.highestPostNumber ?? 0)
  ), [postCount, detail?.posts, detail?.highestPostNumber, summary?.highestPostNumber]);
  const lastFloorRef = useRef(lastFloor);
  lastFloorRef.current = lastFloor;
  const jumpSequence = useRef(0);
  const [pendingScroll, setPendingScroll] = useState<{
    floor: number;
    sequence: number;
    mode: "exact" | "nearest" | "last";
  } | null>(null);
  const pendingScrollRef = useRef(pendingScroll);
  pendingScrollRef.current = pendingScroll;
  useLayoutEffect(() => () => {
    jumpSequence.current++;
    cancelActiveJumpWatch();
  }, [
    summary?.id, detail?.id, onlyOpFilter, summaryFilter, targetJumpNonce, cancelActiveJumpWatch,
  ]);
  const [loadingMoreBottom, setLoadingMoreBottom] = useState(false);
  const [refreshingTail, setRefreshingTail] = useState(false);
  const [readerManualRefreshing, setReaderManualRefreshing] = useState(false);
  const [readerRefreshFailed, setReaderRefreshFailed] = useState(false);
  useEffect(() => {
    setReaderManualRefreshing(false);
    setReaderRefreshFailed(false);
  }, [summary?.id]);
  const [tailFeedback, setTailFeedback] = useState<{ text: string; pose: "success" | "retry" } | null>(null);
  const tailFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [unavailableGapPosts, setUnavailableGapPosts] = useState<Set<number>>(() => new Set());
  const middleGaps = useMemo(() =>
    detail && !onlyOpFilter && !summaryFilter && !isFilterSwitching
      ? middleGapsByNextPost(detail.streamIds, detail.posts, unavailableGapPosts) : new Map<number, number[]>(),
    [detail?.posts, detail?.streamIds, onlyOpFilter, summaryFilter, isFilterSwitching, unavailableGapPosts]);
  const gapAnchor = useRef<{ topic: number; floor: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = gapAnchor.current;
    gapAnchor.current = null;
    const root = scrollContainerRef.current;
    if (!root || !anchor || detail?.id !== anchor.topic) return;
    const row = root.querySelector<HTMLElement>(`[data-floor="${anchor.floor}"]`);
    if (row) root.scrollTop += row.getBoundingClientRect().top - anchor.top;
  }, [detail?.id, detail?.posts, onlyOpFilter, summaryFilter]);
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !pendingScroll || !detail || pendingScroll.sequence !== jumpSequence.current) return;
    const row = container.querySelector<HTMLElement>(`[data-floor="${pendingScroll.floor}"]`);
    if (!row) return;
    cancelActiveJumpWatch();
    activeJumpTargetFloorRef.current = pendingScroll.floor;
    jumpSettlingUntilRef.current = performance.now() + 700;
    const align = () =>
      alignFloorElement(container, row, {
        mode: pendingScroll.mode,
        behavior: "instant" as ScrollBehavior,
      });
    align();
    attachJumpSettleWatch(container, [row], align, 650);
    visibleFloorRef.current = pendingScroll.floor;
    setCurrentVisibleFloor(pendingScroll.floor);
    if (floorBadgeTextRef.current) {
      const clamped = Math.min(Math.max(1, pendingScroll.floor), lastFloor);
      floorBadgeTextRef.current.textContent = `${clamped} / ${lastFloor} 楼`;
    }
    triggerFloorFlash(detail.id, pendingScroll.floor);
    pendingScrollRef.current = null;
    setPendingScroll(null);
  }, [
    detail,
    pendingScroll,
    lastFloor,
    alignFloorElement,
    attachJumpSettleWatch,
    cancelActiveJumpWatch,
    triggerFloorFlash,
  ]);
  const [activeReactionPickerPostId, setActiveReactionPickerPostId] = useState<number | null>(null);
  const [activeFloorMorePostId, setActiveFloorMorePostId] = useState<number | null>(null);
  const pendingReactionPostsRef = useRef<Set<number>>(new Set());
  const [pendingReactionPostIds, setPendingReactionPostIds] = useState<Set<number>>(() => new Set());
  const [activeBoostComposerPostId, setActiveBoostComposerPostId] = useState<number | null>(null);
  const [expandedLinkPostIds, setExpandedLinkPostIds] = useState<Set<number>>(() => new Set());
  const [siteCustomEmojis, setSiteCustomEmojis] = useState<CustomEmojiItem[]>([]);
  const siteCustomEmojisLoadedRef = useRef(false);
  const ensureSiteCustomEmojis = useCallback(() => {
    if (siteCustomEmojisLoadedRef.current) return;
    siteCustomEmojisLoadedRef.current = true;
    fetchSiteCustomEmojis()
      .then((list) => {
        setSiteCustomEmojis(list);
      })
      .catch(() => {
        siteCustomEmojisLoadedRef.current = false;
      });
  }, []);
  const handleCloseBoostComposer = useCallback(() => {
    setActiveBoostComposerPostId(null);
  }, []);
  const [enabledReactions, setEnabledReactions] = useState<string[]>(() =>
    getEnabledReactionsSync()
  );
  const [failedReactionImgUrls, setFailedReactionImgUrls] = useState<Set<string>>(() => new Set());
  const customEmojiUrlMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of siteCustomEmojis) {
      map[item.name.toLowerCase()] = item.url;
    }
    return map;
  }, [siteCustomEmojis]);

  useEffect(() => {
    if (activeReactionPickerPostId === null) return;
    let alive = true;
    fetchSiteCustomEmojis()
      .then((list) => {
        if (alive) {
          siteCustomEmojisLoadedRef.current = true;
          setSiteCustomEmojis(list);
        }
      })
      .catch(() => {});
    fetchSiteEnabledReactions()
      .then((list) => {
        if (alive && list.length > 0) setEnabledReactions(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activeReactionPickerPostId]);
  const [expandedBoostId, setExpandedBoostId] = useState<number | null>(null);
  const [expandedStatusPostId, setExpandedStatusPostId] = useState<number | null>(null);
  const [copiedFloorId, setCopiedFloorId] = useState<number | null>(null);
  const [deletingPost, setDeletingPost] = useState<PostItemModel | null>(null);
  const [loadingOpEdit, setLoadingOpEdit] = useState(false);
  const activeTopicIdRef = useRef<number>(summary?.id ?? 0);
  activeTopicIdRef.current = summary?.id ?? 0;
  const [flaggingPost, setFlaggingPost] = useState<PostItemModel | null>(null);
  const [pendingExternalLink, setPendingExternalLink] =
    useState<ExternalUrlAssessment | null>(null);
  const [expandedRepliesMap, setExpandedRepliesMap] = useState<Record<number, PostItemModel[]>>({});
  const expandedRepliesMapRef = useRef(expandedRepliesMap);
  expandedRepliesMapRef.current = expandedRepliesMap;
  const [replyExpansion, setReplyExpansion] = useState<Record<number, boolean>>({});
  const prevExpandFloorRepliesRef = useRef(expandFloorRepliesByDefault);
  useEffect(() => {
    if (prevExpandFloorRepliesRef.current === expandFloorRepliesByDefault) return;
    prevExpandFloorRepliesRef.current = expandFloorRepliesByDefault;
    setReplyExpansion({});
  }, [expandFloorRepliesByDefault]);
  const [fetchedReplyCounts, setFetchedReplyCounts] = useState<Record<number, number>>({});
  const [resolvedParentMap, setResolvedParentMap] = useState<Record<number, PostItemModel>>({});
  const [loadingParentFloors, setLoadingParentFloors] = useState<Set<number>>(() => new Set());
  const [returnFloor, setReturnFloor] = useState<number | null>(null);
  const attemptedParentFloorsRef = useRef<Set<number>>(new Set());
  const jumpToFloorRef = useRef<(floorNum: number, returnFromFloor?: number, clearReturn?: boolean) => void>(
    () => {}
  );
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [locallyViewedFloors, setLocallyViewedFloors] = useState<Set<number>>(() => new Set());
  const locallyViewedRef = useRef<Set<number>>(new Set());
  const confirmedReadFloorRef = useRef(confirmedReadFloor);
  confirmedReadFloorRef.current = confirmedReadFloor;
  // Lock initial read baseline per opened topic so `onFloorSeen` updating `confirmedReadFloor` in the parent
  // NEVER unmounts the unread dot `<span>` before its 700ms GPU opacity/scale fade-out completes!
  const sessionBaselineReadRef = useRef<{ topicId: number; floor: number }>({
    topicId: 0,
    floor: 0,
  });
  if (detail && sessionBaselineReadRef.current.topicId !== detail.id) {
    sessionBaselineReadRef.current = {
      topicId: detail.id,
      floor: Math.max(detail.lastReadPostNumber ?? 0, confirmedReadFloor),
    };
  }
  const baselineReadFloor =
    detail && sessionBaselineReadRef.current.topicId === detail.id
      ? sessionBaselineReadRef.current.floor
      : confirmedReadFloor;

  const knownAuthorBadges = useMemo(() => {
    const map = new Map<number, GrantedBadge[]>();
    for (const p of detail?.posts ?? []) {
      if (p.userId && p.authorBadges && p.authorBadges.length > 0 && !map.has(p.userId)) {
        map.set(p.userId, p.authorBadges);
      }
    }
    return map;
  }, [detail?.posts]);

  const postsByFloor = useMemo(() => {
    const map = new Map<number, PostItemModel>();
    for (const [fStr, p] of Object.entries(resolvedParentMap)) {
      const f = Number(fStr);
      if (f > 0 && p) map.set(f, p);
    }
    for (const p of detail?.posts ?? []) {
      if (p.postNumber > 0) map.set(p.postNumber, p);
    }
    return map;
  }, [detail?.posts, resolvedParentMap]);

  const directChildRepliesByFloor = useMemo(() => {
    const map = new Map<number, PostItemModel[]>();
    for (const p of detail?.posts ?? []) {
      if (p.replyToPostNumber && p.replyToPostNumber > 0 && !p.isDeletedTombstone && !p.isSmallAction) {
        const arr = map.get(p.replyToPostNumber) ?? [];
        arr.push(p);
        map.set(p.replyToPostNumber, arr);
      }
    }
    return map;
  }, [detail?.posts]);

  // Automatically resolve any unloaded parent `replyToPostNumber` floors in a single background batch
  // so every reply floor on PC always shows the parent floor's core content snippet!
  useEffect(() => {
    if (!detail || detail.posts.length === 0) return;
    const loadedSet = new Set<number>();
    for (const p of detail.posts) loadedSet.add(p.postNumber);
    for (const k of Object.keys(resolvedParentMap)) loadedSet.add(Number(k));

    const missingFloors: number[] = [];
    for (const p of detail.posts) {
      const rf = p.replyToPostNumber;
      if (
        rf &&
        rf > 0 &&
        !loadedSet.has(rf) &&
        !attemptedParentFloorsRef.current.has(rf)
      ) {
        missingFloors.push(rf);
      }
    }
    if (missingFloors.length === 0) return;

    const candidateIds = Array.from(
      new Set(
        missingFloors
          .map((f) => detail.streamIds[f - 1])
          .filter((id): id is number => Boolean(id && id > 0))
      )
    ).slice(0, 20);
    if (candidateIds.length === 0) return;

    let cancelled = false;
    // Debounce parent-floor preview batch by 480ms so skimming topics fires ZERO extra requests,
    // and perform at most ONE batch `posts.json` fetch (never `Promise.all` single-floor bursts).
    const debounceTimer = setTimeout(() => {
      if (cancelled) return;
      missingFloors.forEach((f) => attemptedParentFloorsRef.current.add(f));
      setLoadingParentFloors((prev) => {
        const next = new Set(prev);
        missingFloors.forEach((f) => next.add(f));
        return next;
      });

      (async () => {
        const resolvedBatch = new Map<number, PostItemModel>();
        try {
          const fetched = await fetchPostsByIds(
            detail.id,
            candidateIds,
            knownAuthorBadges,
            detail.lastReadPostNumber,
            true
          );
          for (const item of fetched) {
            if (item.postNumber > 0) resolvedBatch.set(item.postNumber, item);
          }
        } catch {
          // ignore background parent preview errors
        } finally {
          if (cancelled) return;
          if (resolvedBatch.size > 0) {
            setResolvedParentMap((prev) => {
              const next = { ...prev };
              resolvedBatch.forEach((val, floor) => {
                next[floor] = val;
              });
              return next;
            });
          }
          setLoadingParentFloors((prev) => {
            const next = new Set(prev);
            missingFloors.forEach((f) => next.delete(f));
            return next;
          });
        }
      })();
    }, 480);

    return () => {
      cancelled = true;
      clearTimeout(debounceTimer);
    };
  }, [detail?.id, detail?.posts, detail?.streamIds, knownAuthorBadges, resolvedParentMap]);

  // Floating selection "引用并回复" state
  const [selectionQuote, setSelectionQuote] = useState<{
    text: string;
    post: PostItemModel;
    x: number;
    y: number;
  } | null>(null);
  const [revisionModal, setRevisionModal] = useState<{ postId: number; postNumber: number } | null>(null);
  const [reactionUsersModal, setReactionUsersModal] = useState<{
    postId: number;
    initialReactionId?: string | null;
  } | null>(null);
  const [bookmarkModalTarget, setBookmarkModalTarget] = useState<{
    postId: number;
    postNumber: number;
    bookmarkableType: "Post" | "Topic";
    isTopicLevel?: boolean;
    isCurrentlyBookmarked?: boolean;
    existingBookmarkId?: number | null;
    initialName?: string | null;
    initialReminderAt?: string | null;
    postSnapshot?: PostItemModel | null;
  } | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [immersivePopoverOpen, setImmersivePopoverOpen] = useState(false);
  const [immersiveAnchorRect, setImmersiveAnchorRect] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const immersiveTypographyBtnRef = useRef<HTMLButtonElement | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [expandedParentByPostId, setExpandedParentByPostId] = useState<Record<number, boolean>>({});
  const [localReaderPrefs, setLocalReaderPrefs] = useState<{
    readerFontFamily: ReaderFontFamily;
    readerFontStep: number;
    readerWidthMode: ReaderWidthMode;
    readerPaperMode: ReaderPaperMode;
  }>({
    readerFontFamily: "sans",
    readerFontStep: 0,
    readerWidthMode: "standard",
    readerPaperMode: "theme",
  });

  const effectiveReaderFontFamily = normalizeReaderFontFamily(
    readerFontFamily ?? localReaderPrefs.readerFontFamily
  );
  const effectiveReaderFontStep = clampReaderFontStep(
    readerFontStep ?? localReaderPrefs.readerFontStep
  );
  const effectiveReaderWidthMode = normalizeReaderWidthMode(
    readerWidthMode ?? localReaderPrefs.readerWidthMode
  );
  const effectiveReaderPaperMode = normalizeReaderPaperMode(
    readerPaperMode ?? localReaderPrefs.readerPaperMode
  );

  const handleUpdateReaderTypography = useCallback(
    (patch: {
      readerFontFamily?: ReaderFontFamily;
      readerFontStep?: number;
      readerWidthMode?: ReaderWidthMode;
      readerPaperMode?: ReaderPaperMode;
    }) => {
      setLocalReaderPrefs((prev) => ({
        readerFontFamily:
          patch.readerFontFamily !== undefined
            ? normalizeReaderFontFamily(patch.readerFontFamily)
            : prev.readerFontFamily,
        readerFontStep:
          patch.readerFontStep !== undefined
            ? clampReaderFontStep(patch.readerFontStep)
            : prev.readerFontStep,
        readerWidthMode:
          patch.readerWidthMode !== undefined
            ? normalizeReaderWidthMode(patch.readerWidthMode)
            : prev.readerWidthMode,
        readerPaperMode:
          patch.readerPaperMode !== undefined
            ? normalizeReaderPaperMode(patch.readerPaperMode)
            : prev.readerPaperMode,
      }));
      onUpdateReaderTypography?.(patch);
    },
    [onUpdateReaderTypography]
  );

  const openImmersiveTypographyPopover = useCallback((btnEl?: HTMLElement | null) => {
    const node = btnEl ?? immersiveTypographyBtnRef.current;
    if (node && typeof window !== "undefined") {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        setImmersiveAnchorRect({
          top: rect.bottom + 8,
          right: Math.max(12, window.innerWidth - rect.right),
        });
      }
    }
    setImmersivePopoverOpen((v) => !v);
  }, []);

  const [footnotePopover, setFootnotePopover] = useState<{
    html: string;
    targetId: string;
  } | null>(null);

  const post1Headings = useMemo<TopicHeadingItem[]>(() => {
    const p1 = detail?.posts.find((p) => p.postNumber === 1);
    return p1 ? extractPostHeadings(p1.cookedHtml) : [];
  }, [detail?.posts]);

  useEffect(() => {
    const onReaderKey = (e: KeyboardEvent) => {
      if (!summary?.id || !allowFindShortcut) return;
      if (isImeComposingEvent(e)) return;
      if (
        e.ctrlKey &&
        e.altKey &&
        !e.metaKey &&
        !e.shiftKey &&
        matchesShortcutKey(e, "r", "KeyR")
      ) {
        if (typeof document !== "undefined" && document.querySelector("dialog[open]")) return;
        const activeEl = document.activeElement as HTMLElement | null;
        const activeTag = (activeEl?.tagName || "").toUpperCase();
        if (activeTag === "TEXTAREA" || activeTag === "INPUT" || activeEl?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setImmersiveMode((prev) => {
          const next = !prev;
          if (!next) setImmersivePopoverOpen(false);
          return next;
        });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && matchesShortcutKey(e, "f", "KeyF")) {
        if (typeof document !== "undefined" && document.querySelector("dialog[open]")) return;
        // Don't hijack Find inside an open ComposerModal / input overlay
        const activeEl = document.activeElement as HTMLElement | null;
        const activeTag = (activeEl?.tagName || "").toUpperCase();
        if (activeTag === "TEXTAREA" || activeEl?.isContentEditable) return;
        if (activeTag === "INPUT" && !activeEl?.closest("[data-in-topic-find='1']")) return;
        e.preventDefault();
        setFindOpen(true);
        if (activeEl?.closest("[data-in-topic-find='1']") && activeEl instanceof HTMLInputElement) {
          activeEl.select();
        }
      }
    };
    window.addEventListener("keydown", onReaderKey);
    return () => window.removeEventListener("keydown", onReaderKey);
  }, [summary?.id, allowFindShortcut]);

  const visibleFloorRef = useRef(1);
  const viewportFloorCallback = useRef(onViewportFloor);
  viewportFloorCallback.current = onViewportFloor;
  const floorBadgeTextRef = useRef<HTMLSpanElement | null>(null);
  const floorScrubberThumbRef = useRef<HTMLDivElement | null>(null);
  const selectionQuoteRef = useRef(selectionQuote);
  selectionQuoteRef.current = selectionQuote;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const loadingMoreBottomRef = useRef(false);
  loadingMoreBottomRef.current = loadingMoreBottom;
  const knownAuthorBadgesRef = useRef(knownAuthorBadges);
  knownAuthorBadgesRef.current = knownAuthorBadges;
  const liveView = !onlyOpFilter && !summaryFilter;
  const { notice: liveNotice, dismiss: dismissLiveNotice } = useLiveTopicReplies(
    liveView ? summary?.id : undefined, currentUser?.userId ?? 0,
    !pauseLiveUpdates && !isLoading && !isFilterSwitching && !refreshingTail &&
      !loadingMoreBottom && !loadingEarlier && !errorMessage && detail?.id === summary?.id && !!detail?.posts.length,
    { detail, badges: knownAuthorBadges, update: onUpdateDetail, atTail: floor => {
      const root = scrollContainerRef.current;
      const row = root?.querySelector<HTMLElement>(`[data-floor="${floor}"]`);
      if (!root || !row) return false;
      const bottom = row.getBoundingClientRect().bottom;
      return bottom >= root.getBoundingClientRect().top && bottom <= root.getBoundingClientRect().bottom + 24;
    } }
  );
  useEffect(() => {
    if (liveNotice && currentVisibleFloor >= liveNotice.first) dismissLiveNotice();
  }, [liveNotice, currentVisibleFloor]);


  useEffect(() => {
    setRefreshingTail(false);
    setTailFeedback(null);
    if (tailFeedbackTimerRef.current) {
      clearTimeout(tailFeedbackTimerRef.current);
      tailFeedbackTimerRef.current = null;
    }
  }, [detail?.id, onlyOpFilter, summaryFilter]);

  useEffect(() => {
    return () => {
      if (tailFeedbackTimerRef.current) clearTimeout(tailFeedbackTimerRef.current);
    };
  }, []);

  const showTransientTailFeedback = useCallback((text: string, pose: "success" | "retry") => {
    if (tailFeedbackTimerRef.current) clearTimeout(tailFeedbackTimerRef.current);
    setTailFeedback({ text, pose });
    tailFeedbackTimerRef.current = setTimeout(() => {
      tailFeedbackTimerRef.current = null;
      setTailFeedback(null);
    }, 2400);
  }, []);

  const handleTailIncrementalRefresh = useCallback(async () => {
    if (!detail || refreshingTail || loadingMoreBottom || isLoading) return;
    setRefreshingTail(true);
    setTailFeedback(null);
    markManualRetryIntent();
    try {
      if (summaryFilter) {
        const res = await onRefresh({
          currentFloor: visibleFloorRef.current,
          inPlace: true,
        });
        if (res && typeof res === "object" && typeof res.addedReplies === "number" && res.addedReplies > 0) {
          showTransientTailFeedback(`已加载 ${res.addedReplies} 条新回复`, "success");
        } else if (res && typeof res === "object" && res.error) {
          showTransientTailFeedback(res.error, "retry");
        } else {
          showTransientTailFeedback("已是最新精选回复", "success");
        }
        return;
      }

      const lastPost = detail.posts[detail.posts.length - 1];
      const anchorFloor = lastPost?.postNumber || 1;
      const { incomingStreamIds, fetchedPosts } = await fetchTopicTailNewPosts(
        detail.id,
        anchorFloor,
        detail.posts,
        knownAuthorBadgesRef.current,
        detail.lastReadPostNumber
      );

      let addedCount = 0;
      if (onUpdateDetail) {
        onUpdateDetail((prev) => {
          const merged = mergeIncrementalTailPosts(prev, incomingStreamIds, fetchedPosts, {
            onlyOpFilter,
          });
          addedCount = merged.addedCount;
          return merged.detail;
        });
      } else {
        const merged = mergeIncrementalTailPosts(detail, incomingStreamIds, fetchedPosts, {
          onlyOpFilter,
        });
        addedCount = merged.addedCount;
        if (merged.addedCount > 0) {
          const newOnly = merged.detail.posts.filter(
            (p) => !detail.posts.some((existing) => existing.id === p.id)
          );
          if (newOnly.length > 0) onAppendPosts(newOnly, "after");
        }
      }

      if (addedCount > 0) {
        showTransientTailFeedback(`已加载 ${addedCount} 条新回复`, "success");
      } else {
        showTransientTailFeedback("已是最新回复", "success");
      }
    } catch (err) {
      showTransientTailFeedback(err instanceof Error ? err.message : "刷新失败，请重试", "retry");
    } finally {
      setRefreshingTail(false);
    }
  }, [
    detail,
    isLoading,
    loadingMoreBottom,
    onAppendPosts,
    onRefresh,
    onUpdateDetail,
    onlyOpFilter,
    refreshingTail,
    showTransientTailFeedback,
    summaryFilter,
  ]);

  const cookedClickCallbacksRef = useRef({
    onOpenImageLightbox,
    onInspectUser,
    onNavigateTopicLink,
    onSelectCategory,
    onSelectTag,
    onOpenInAppUrl,
  });
  cookedClickCallbacksRef.current = {
    onOpenImageLightbox,
    onInspectUser,
    onNavigateTopicLink,
    onSelectCategory,
    onSelectTag,
    onOpenInAppUrl,
  };

  const handleCookedClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const {
        onOpenImageLightbox: openLightbox,
        onInspectUser: inspectUser,
        onNavigateTopicLink: navigateTopicLink,
        onSelectCategory: selectCategory,
        onSelectTag: selectTag,
        onOpenInAppUrl: openInAppUrl,
      } = cookedClickCallbacksRef.current;
      const target = e.target as HTMLElement;
      const currentArticle = target.closest<HTMLElement>("[data-floor]");
      const fromFloor = Number(currentArticle?.getAttribute("data-floor") || 0) || visibleFloorRef.current || undefined;

      const navigateInternalTarget = (
        href: string,
        anchorEl?: HTMLAnchorElement | null,
        hintTitle?: string
      ): boolean => {
        const parsed = parseInternalForumLink(href, anchorEl);
        if (!parsed) return false;
        const cleanTitle = (hintTitle || anchorEl?.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120);
        if (parsed.kind === "topic") {
          if (parsed.topicId === summary?.id && parsed.postNumber && parsed.postNumber > 0) {
            jumpToFloorRef.current(parsed.postNumber, fromFloor);
          } else {
            navigateTopicLink(
              parsed.topicId,
              parsed.postNumber,
              cleanTitle && !/^https?:\/\//i.test(cleanTitle) ? cleanTitle : undefined,
              fromFloor
            );
          }
          return true;
        }
        if (parsed.kind === "post") {
          void fetchPostLocationById(parsed.postId).then((loc) => {
            if (loc) {
              if (loc.topicId === summary?.id && loc.postNumber > 0) {
                jumpToFloorRef.current(loc.postNumber, fromFloor);
              } else {
                navigateTopicLink(
                  loc.topicId,
                  loc.postNumber,
                  cleanTitle && !/^https?:\/\//i.test(cleanTitle) ? cleanTitle : loc.title,
                  fromFloor
                );
              }
            } else if (openInAppUrl) {
              openInAppUrl(href);
            } else {
              openUrl(href);
            }
          });
          return true;
        }
        if (parsed.kind === "user") {
          inspectUser(parsed.username);
          return true;
        }
        if (parsed.kind === "category" && selectCategory) {
          selectCategory(parsed.categoryId, parsed.slug);
          return true;
        }
        if (parsed.kind === "tag" && selectTag) {
          selectTag(parsed.tag);
          return true;
        }
        return false;
      };

      const quoteExpandBtn = target.closest<HTMLButtonElement>("[data-quote-expand]");
      if (quoteExpandBtn) {
        e.preventDefault();
        e.stopPropagation();
        const aside = quoteExpandBtn.closest<HTMLElement>("aside.quote");
        const bq = aside?.querySelector<HTMLElement>("blockquote");
        if (!aside || !bq) return;

        const isExpanded = quoteExpandBtn.getAttribute("aria-expanded") === "true";
        if (isExpanded) {
          const orig = bq.dataset.lindoQuoteExcerptHtml;
          if (orig !== undefined) {
            replaceQuote(bq, orig);
          }
          quoteExpandBtn.setAttribute("aria-expanded", "false");
          quoteExpandBtn.setAttribute("title", "展开完整引用");
          return;
        }

        const cachedFull = bq.dataset.lindoQuoteFullHtml;
        if (cachedFull !== undefined) {
          if (bq.dataset.lindoQuoteExcerptHtml === undefined) {
            bq.dataset.lindoQuoteExcerptHtml = bq.innerHTML;
          }
          replaceQuote(bq, cachedFull);
          quoteExpandBtn.setAttribute("aria-expanded", "true");
          quoteExpandBtn.setAttribute("title", "收起完整引用");
          return;
        }

        const qTopicId = Number(quoteExpandBtn.getAttribute("data-quote-topic") || 0);
        const qPostNum = Number(quoteExpandBtn.getAttribute("data-quote-post") || 0);
        if (qTopicId <= 0 || qPostNum <= 0 || quoteExpandBtn.dataset.loading === "1") return;

        quoteExpandBtn.dataset.loading = "1";
        quoteExpandBtn.style.opacity = "0.45";
        void fetchPostByNumber(qTopicId, qPostNum)
          .then((loadedPost) => {
            if (!loadedPost?.cookedHtml || !bq.isConnected) {
              setToastMsg("无法加载完整引用内容");
              return;
            }
            if (bq.dataset.lindoQuoteExcerptHtml === undefined) {
              bq.dataset.lindoQuoteExcerptHtml = bq.innerHTML;
            }
            const fullPrepared = prepareCookedHtml(loadedPost.cookedHtml, {
              stripPolls: false,
              currentTopicId: qTopicId,
            });
            bq.dataset.lindoQuoteFullHtml = fullPrepared;
            replaceQuote(bq, fullPrepared);
            quoteExpandBtn.setAttribute("aria-expanded", "true");
            quoteExpandBtn.setAttribute("title", "收起完整引用");
          })
          .catch(() => {
            setToastMsg("无法加载完整引用内容");
          })
          .finally(() => {
            delete quoteExpandBtn.dataset.loading;
            quoteExpandBtn.style.opacity = "";
          });
        return;
      }

      const quoteJumpBtn = target.closest<HTMLButtonElement>("[data-quote-jump-floor]");
      if (quoteJumpBtn) {
        e.preventDefault();
        const targetPostNum = Number(quoteJumpBtn.getAttribute("data-quote-jump-floor") || 0);
        const quoteTopicId = Number(quoteJumpBtn.getAttribute("data-quote-jump-topic") || 0);
        const quoteTitle = quoteJumpBtn.getAttribute("data-quote-jump-title") || undefined;
        if (targetPostNum > 0) {
          if (quoteTopicId > 0 && summary?.id && quoteTopicId !== summary.id) {
            navigateTopicLink(quoteTopicId, targetPostNum, quoteTitle, fromFloor);
          } else {
            jumpToFloorRef.current(targetPostNum, fromFloor);
          }
        }
        return;
      }
      const copyBtn = target.closest<HTMLButtonElement>("[data-copy-code]");
      if (copyBtn) {
        e.preventDefault();
        const origLabel = copyBtn.textContent || "复制";
        const codeText = copyBtn.parentElement?.querySelector("code")?.textContent || "";
        navigator.clipboard.writeText(codeText);
        copyBtn.textContent = "已复制";
        setTimeout(() => {
          copyBtn.textContent = origLabel;
        }, 1500);
        return;
      }
      if (
        target instanceof HTMLImageElement &&
        !target.classList.contains("emoji") &&
        !target.classList.contains("avatar") &&
        !target.classList.contains("site-icon")
      ) {
        const isSignatureImg = Boolean(target.closest("[data-post-signature]"));
        const wrappingAnchor = target.closest<HTMLAnchorElement>("a[href]");
        const wrappingHref = (wrappingAnchor?.getAttribute("href") || "").trim();
        const isWebpageImageLink = Boolean(
          wrappingAnchor &&
            !wrappingAnchor.classList.contains("lightbox") &&
            !wrappingAnchor.closest(".lightbox-wrapper") &&
            (wrappingAnchor.getAttribute("data-image-link") === "1" ||
              (wrappingHref && !isDirectImageAssetHref(wrappingHref)))
        );
        // Official Discourse `discourse-signatures` never opens post image lightboxes on signatures:
        // unlinked signature images are inert on click, while webpage-linked signature badges fall through to `<a>` routing.
        if (isSignatureImg) {
          if (!isWebpageImageLink) {
            return;
          }
        } else {
          const wrappingOnebox = target.closest<HTMLElement>("aside.onebox");
          const isOneboxThumbnail = Boolean(
            wrappingOnebox &&
              (wrappingOnebox.hasAttribute("data-internal-onebox-href") ||
                wrappingOnebox.hasAttribute("data-onebox-href"))
          );

          // Webpage-linked images (e.g. red-envelope cover posters `[![](img)](url)`) and
          // Onebox thumbnails must navigate to their link rather than hijacking into the image lightbox.
          // Holding Alt/Option still lets power users inspect the raw image in the lightbox.
          if (e.altKey || (!isWebpageImageLink && !isOneboxThumbnail)) {
            e.preventDefault();
            const fullSrc =
              target.getAttribute("data-full-src") ||
              target.getAttribute("data-canonical-src") ||
              target.src;
            if (fullSrc) {
              // Collect all gallery images from the current post (or entire loaded topic if post has only 1 image)
              const postScope = target.closest<HTMLElement>("[data-floor]") || scrollContainerRef.current;
              const collectFrom = (scope: HTMLElement | null) => {
                if (!scope) return [] as string[];
                const list: string[] = [];
                scope
                  .querySelectorAll<HTMLImageElement>(
                    ".lindo-cooked img:not(.emoji):not(.avatar):not(.site-icon)"
                  )
                  .forEach((im) => {
                    if (im !== target && im.closest('a[data-image-link="1"], aside.onebox')) return;
                    const s =
                      im.getAttribute("data-full-src") ||
                      im.getAttribute("data-canonical-src") ||
                      im.src;
                    if (s && !list.includes(s)) list.push(s);
                  });
                return list;
              };
              let galleryImages = collectFrom(postScope);
              if (galleryImages.length <= 1 && scrollContainerRef.current) {
                const topicImages = collectFrom(scrollContainerRef.current);
                if (topicImages.length > galleryImages.length) {
                  galleryImages = topicImages;
                }
              }
              const foundIdx = galleryImages.indexOf(fullSrc);
              if (foundIdx === -1) {
                galleryImages = [fullSrc];
              }
              const idx = foundIdx >= 0 ? foundIdx : 0;
              openLightbox(
                fullSrc,
                galleryImages.length > 1 ? { images: galleryImages, index: idx } : undefined
              );
            }
            return;
          }
        }
      }
      if (target.classList.contains("spoiled")) {
        target.classList.toggle("revealed");
        return;
      }
      const routeExternalOrInternalUrl = (
        rawHref: string,
        displayText: string | null | undefined,
        wantsCompact: boolean
      ) => {
        const assessment = classifyExternalUrl(rawHref, displayText);
        if (assessment.tier === "BLOCKED") {
          setToastMsg(assessment.riskReason || "已拦截不安全的跳转链接");
          return;
        }
        if (assessment.tier === "INTERNAL") {
          if (assessment.hostname === "mailto") {
            openUrl(assessment.normalizedUrl);
          } else if (openInAppUrl) {
            if (wantsCompact) {
              const card = target.closest('[data-special-kind="mapp"]');
              const title = card?.querySelector(".lindo-embed-title")?.textContent?.trim();
              openInAppUrl(assessment.normalizedUrl, title ? { compact: true, appTitle: title } : { compact: true });
            } else {
              openInAppUrl(assessment.normalizedUrl);
            }
          } else {
            openUrl(assessment.normalizedUrl);
          }
          return;
        }
        if (assessment.tier === "TRUSTED") {
          openUrl(assessment.normalizedUrl);
          return;
        }
        setPendingExternalLink(assessment);
      };

      const anchor = target.closest("a");
      if (anchor && (anchor.getAttribute("href") || anchor.href)) {
        e.preventDefault();
        if (anchor.classList.contains("lightbox") || anchor.closest(".lightbox-wrapper")) {
          return;
        }
        // Only swallow clicks on blank layout continuation space beside an image-only anchor;
        // direct clicks on the linked `<img>` itself (or a tagged `data-image-link="1"`) navigate normally.
        if (
          !(target instanceof HTMLImageElement) &&
          anchor.getAttribute("data-image-link") !== "1" &&
          !anchor.textContent?.trim() &&
          anchor.querySelector("img:not(.emoji):not(.avatar):not(.site-icon)")
        ) {
          return;
        }
        if (anchor.classList.contains("mention") && anchor.textContent?.startsWith("@")) {
          inspectUser(anchor.textContent.slice(1).trim());
          return;
        }
        const rawHref = (anchor.getAttribute("href") || anchor.href || "").trim();

        // In-page footnote & heading anchor handling (NEVER open a WebView window for `#...` anchors!)
        if (rawHref.startsWith("#")) {
          const anchorId = decodeURIComponent(rawHref.slice(1));
          const container = scrollContainerRef.current;
          if (anchorId && container) {
            const escapedId =
              typeof CSS !== "undefined" && typeof CSS.escape === "function"
                ? CSS.escape(anchorId)
                : anchorId.replace(/["\\]/g, "\\$&");
            const localTarget =
              currentArticle?.querySelector<HTMLElement>(`#${escapedId}, [name="${escapedId}"]`) ||
              container.querySelector<HTMLElement>(`#${escapedId}, [name="${escapedId}"]`);
            if (localTarget) {
              const isFootnoteRef =
                anchor.classList.contains("footnote-ref") ||
                Boolean(anchor.closest("sup.footnote-ref")) ||
                /^footnote-\d+/i.test(anchorId);
              if (isFootnoteRef && localTarget.tagName === "LI") {
                const clone = localTarget.cloneNode(true) as HTMLElement;
                clone.querySelectorAll("a.footnote-backref").forEach((b) => b.remove());
                setFootnotePopover({
                  html: clone.innerHTML,
                  targetId: anchorId,
                });
              } else {
                localTarget.scrollIntoView({ behavior: "smooth", block: "center" });
              }
            }
          }
          return;
        }

        if (navigateInternalTarget(rawHref, anchor)) {
          return;
        }

        const wantsCompact =
          anchor.getAttribute("data-compact-panel") === "1" || isCompactForumPanelUrl(rawHref);
        routeExternalOrInternalUrl(rawHref, anchor.textContent, wantsCompact);
        return;
      }

      // Clicking anywhere on an internal linux.do topic/post Onebox card (when not selecting text) opens natively in Lindo PC
      const internalOnebox = target.closest<HTMLElement>("[data-internal-onebox-href]");
      if (internalOnebox) {
        const sel = window.getSelection()?.toString() || "";
        if (!sel.trim()) {
          const obHref = internalOnebox.getAttribute("data-internal-onebox-href") || "";
          const obTitle =
            internalOnebox.querySelector("h3, h4")?.textContent?.trim() || undefined;
          if (obHref && navigateInternalTarget(obHref, null, obTitle)) {
            e.preventDefault();
            return;
          }
        }
      }

      // Clicking anywhere on a non-topic Onebox card (e.g. credit.linux.do red envelope / cdk.linux.do / mini-app)
      const genericOnebox = target.closest<HTMLElement>("[data-onebox-href]");
      if (genericOnebox) {
        const sel = window.getSelection()?.toString() || "";
        if (!sel.trim()) {
          const obHref = genericOnebox.getAttribute("data-onebox-href") || "";
          if (obHref) {
            e.preventDefault();
            const wantsCompact =
              genericOnebox.getAttribute("data-compact-panel") === "1" ||
              isCompactForumPanelUrl(obHref);
            const obTitle = genericOnebox.querySelector("h3, h4")?.textContent?.trim();
            routeExternalOrInternalUrl(obHref, obTitle, wantsCompact);
            return;
          }
        }
      }
    },
    [summary?.id]
  );

  const prevTopicResetIdRef = useRef<number | undefined>(summary?.id);
  useLayoutEffect(() => {
    if (prevTopicResetIdRef.current === summary?.id) return;
    prevTopicResetIdRef.current = summary?.id;
    setMoreMenuOpen(false);
    setNotifMenuOpen(false);
    setAiSummaryOpen(false);
    setAiSummaryText(null);
    setFloorNavOpen(false);
    setSelectionQuote(null);
    setActiveReactionPickerPostId(null);
    setActiveFloorMorePostId(null);
    setActiveBoostComposerPostId(null);
    setExpandedRepliesMap({});
    setFetchedReplyCounts({});
    setReplyExpansion({});
    setUnavailableGapPosts(new Set());
    setExpandedLinkPostIds(new Set());
    setResolvedParentMap({});
    setLoadingParentFloors(new Set());
    setReturnFloor(null);
    setTocOpen(false);
    setFindOpen(false);
    setImmersivePopoverOpen(false);
    setExportModalOpen(false);
    setExpandedParentByPostId({});
    setFootnotePopover(null);
    setRevisionModal(null);
    setReactionUsersModal(null);
    setBookmarkModalTarget(null);
    visibleFloorRef.current = 1;
    setCurrentVisibleFloor(1);
    activeJumpTargetFloorRef.current = targetFloorRef.current;
    lastHandledInlineJumpNonceRef.current = 0;
    cancelActiveJumpWatch();
    attemptedParentFloorsRef.current = new Set();
    locallyViewedRef.current = new Set();
    setLocallyViewedFloors(new Set());
  }, [summary?.id, cancelActiveJumpWatch]);

  useEffect(() => {
    if (activeFloorMorePostId === null && activeReactionPickerPostId === null && !aiSummaryOpen && !floorNavOpen) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (floorNavOpen && !target?.closest("[data-floor-navigation]")) setFloorNavOpen(false);
      if (target?.closest("[data-floor-popover]")) return;
      if (target?.closest("[data-ai-summary-popover]")) return;
      setActiveFloorMorePostId(null);
      setActiveReactionPickerPostId(null);
      setAiSummaryOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        if (floorNavOpen) {
          setFloorNavOpen(false);
          floorNavButtonRef.current?.focus();
        }
        setActiveFloorMorePostId(null);
        setActiveReactionPickerPostId(null);
        setAiSummaryOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeFloorMorePostId, activeReactionPickerPostId, aiSummaryOpen, floorNavOpen]);

  const executeToggleReaction = useCallback(
    async (postId: number, reactionId: string, fallbackErrMsg: string) => {
      const targetPost = detail?.posts.find((item) => item.id === postId);
      if (
        targetPost &&
        isPostReactionBlocked({
          post: targetPost,
          currentUser,
          topicArchived: Boolean(detail?.archived ?? summary?.archived),
        })
      ) {
        return;
      }
      if (pendingReactionPostsRef.current.has(postId)) return;
      pendingReactionPostsRef.current.add(postId);
      setPendingReactionPostIds(new Set(pendingReactionPostsRef.current));
      setActiveReactionPickerPostId(null);
      try {
        const updated = await togglePostReaction(postId, reactionId);
        if (updated) onAppendPosts([updated], "after");
      } catch (err: any) {
        if (!(err instanceof SiteError && err.isVerification)) {
          setToastMsg(err?.message || fallbackErrMsg);
        }
      } finally {
        pendingReactionPostsRef.current.delete(postId);
        setPendingReactionPostIds(new Set(pendingReactionPostsRef.current));
      }
    },
    [onAppendPosts, detail?.posts, detail?.archived, summary?.archived, currentUser]
  );

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(t);
  }, [toastMsg]);

  // Zero-flash synchronous layout jump BEFORE browser paint when opening a specific floor!
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !detail || detail.posts.length === 0) return;
    if (resumeScrollTop !== undefined) {
      container.scrollTop = resumeScrollTop;
      clearFloorFlash();
      // Offscreen rows in WebView2 start with estimated heights. Preserve the
      // pixel offset within a long reply, but realign if it is a different floor.
      const row = targetFloor && container.querySelector<HTMLElement>(`[data-floor="${targetFloor}"]`);
      if (row) {
        const correct = () => {
          const top = container.getBoundingClientRect().top + headerHeightRef.current;
          const rect = row.getBoundingClientRect();
          if (rect.top > top + 2 || rect.bottom < top) {
            alignFloorElement(container, row, { behavior: "instant", mode: "resume" });
          }
        };
        correct();
        return attachJumpSettleWatch(container, [row, row.parentElement ?? row], correct, 650);
      }
      return;
    }
    if (targetFloor && (targetFloor > 1 || focusTargetFooter)) {
      let resolvedFloor = targetFloor;
      let el = container.querySelector<HTMLElement>(`[data-floor="${resolvedFloor}"]`);
      if (!el && targetFloor >= (detail.highestPostNumber ?? 0)) {
        const tailPost = detail.posts[detail.posts.length - 1];
        if (tailPost) {
          resolvedFloor = tailPost.postNumber;
          el = container.querySelector<HTMLElement>(`[data-floor="${resolvedFloor}"]`);
        }
      }
      if (el) {
        cancelActiveJumpWatch();
        activeJumpTargetFloorRef.current = resolvedFloor;
        jumpSettlingUntilRef.current = performance.now() + 750;
        let cleanupWatch: (() => void) | undefined;
        const targetEl = el;
        const alignTarget = () =>
          alignFloorElement(container, targetEl, {
            focusFooter: focusTargetFooter,
            highlight: highlightTargetFloor && !focusTargetFooter,
            mode: highlightTargetFloor ? "exact" : "resume",
            behavior: "instant" as ScrollBehavior,
          });
        alignTarget();
        if (focusTargetFooter || highlightTargetFloor || targetFloor > 1) {
          cleanupWatch = attachJumpSettleWatch(
            container,
            [targetEl, targetEl.parentElement ?? targetEl],
            alignTarget,
            focusTargetFooter ? 1500 : 650
          );
        }
        visibleFloorRef.current = resolvedFloor;
        setCurrentVisibleFloor(resolvedFloor);
        if (floorBadgeTextRef.current) {
          const totalFloors = lastFloorRef.current;
          const clamped = Math.min(Math.max(1, resolvedFloor), totalFloors);
          floorBadgeTextRef.current.textContent = `${clamped} / ${totalFloors} 楼`;
        }
        if (highlightTargetFloor) {
          triggerFloorFlash(detail.id, resolvedFloor);
        } else {
          clearFloorFlash();
        }
        return cleanupWatch;
      }
    } else if (!targetFloor) {
      cancelActiveJumpWatch();
      activeJumpTargetFloorRef.current = null;
      clearFloorFlash();
      container.scrollTop = 0;
      const initialFloor = detail.posts[0]?.postNumber ?? 1;
      visibleFloorRef.current = initialFloor;
      setCurrentVisibleFloor(initialFloor);
    }
  // Do NOT include `lastFloor` in these deps: live replies, tail refreshes, and
  // background feed updates increment `lastFloor` while the user is reading, which
  // would otherwise re-run this initial-position effect and yank scrollTop back to #1.
  }, [
    detail?.id,
    targetFloor,
    highlightTargetFloor,
    focusTargetFooter,
    targetJumpNonce,
    resumeScrollTop,
    alignFloorElement,
    attachJumpSettleWatch,
    cancelActiveJumpWatch,
    triggerFloorFlash,
    clearFloorFlash,
  ]);

  // Direct inline reply jump under floor #K (auto-expands #K, caches reply, scrolls cleanly below sticky header & flashes)
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (
      !container ||
      !detail ||
      !targetInlineReply ||
      flatPostStreamLayout ||
      onlyOpFilter ||
      summaryFilter ||
      targetInlineReply.topicId !== detail.id ||
      targetInlineReply.nonce === lastHandledInlineJumpNonceRef.current
    ) {
      return;
    }

    const { parentPostId, parentFloor, replyPost, nonce } = targetInlineReply;
    const parentPost = detail.posts.find((p) => p.id === parentPostId);
    const existingReplies = expandedRepliesMapRef.current[parentPostId] ?? [];
    const mergedReplies = mergeInlineReplies(existingReplies, [replyPost]);
    setReplyExpansion((prev) => (prev[parentPostId] === true ? prev : { ...prev, [parentPostId]: true }));
    setExpandedRepliesMap((prev) => {
      const merged = mergeInlineReplies(prev[parentPostId] ?? [], [replyPost]);
      return { ...prev, [parentPostId]: merged };
    });
    if (parentPost && mergedReplies.length >= parentPost.replyCount) {
      setFetchedReplyCounts((counts) =>
        counts[parentPostId] === parentPost.replyCount
          ? counts
          : { ...counts, [parentPostId]: parentPost.replyCount }
      );
    }

    const el = container.querySelector<HTMLElement>(
      `[data-inline-reply-id="${replyPost.id}"]`
    );
    if (!el) return;

    lastHandledInlineJumpNonceRef.current = nonce;
    cancelActiveJumpWatch();
    activeJumpTargetFloorRef.current = parentFloor;
    jumpSettlingUntilRef.current = performance.now() + 700;

    const alignInline = () => {
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const hasMeasuredLayout = container.clientHeight > 0 && elRect.height > 0;
      if (!hasMeasuredLayout) {
        el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
        return;
      }
      const topPadding = Math.max(headerHeightRef.current, 56) + 16;
      const bottomPadding = 76;
      const elTopInContent = container.scrollTop + (elRect.top - containerRect.top);
      const available = container.clientHeight - topPadding - bottomPadding;
      if (elRect.height <= available) {
        container.scrollTop = Math.max(
          0,
          elTopInContent - Math.max(topPadding, (container.clientHeight - elRect.height) * 0.42)
        );
      } else {
        container.scrollTop = Math.max(0, elTopInContent - topPadding);
      }
    };

    alignInline();
    visibleFloorRef.current = parentFloor;
    setCurrentVisibleFloor(parentFloor);
    clearFloorFlash();
    triggerInlineReplyFlash(detail.id, replyPost.id);

    const parentEl = container.querySelector<HTMLElement>(`[data-floor="${parentFloor}"]`);
    const observeTargets = parentEl && parentEl !== el ? [el, parentEl] : [el];
    return attachJumpSettleWatch(container, observeTargets, alignInline, 700);
  }, [
    detail,
    targetInlineReply,
    onlyOpFilter,
    summaryFilter,
    attachJumpSettleWatch,
    cancelActiveJumpWatch,
    clearFloorFlash,
    triggerInlineReplyFlash,
  ]);

  useLayoutEffect(() => {
    const root = scrollContainerRef.current;
    const headline = headlineRef.current;
    const titleBlock = headline?.parentElement;
    if (!root || !headline || !titleBlock) return;
    let threshold = 0;
    let previous: boolean | undefined;
    const sync = () => {
      const above = threshold > 0 && root.scrollTop >= threshold;
      if (above !== previous) {
        previous = above;
        setHeadlineAboveToolbar(above);
      }
    };
    const measure = () => {
      // The body starts immediately below the sticky toolbar, even when its title expands.
      threshold = headline.getBoundingClientRect().bottom - titleBlock.getBoundingClientRect().top;
      sync();
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(titleBlock);
    observer?.observe(headline);
    root.addEventListener("scroll", sync, { passive: true });
    return () => {
      observer?.disconnect();
      root.removeEventListener("scroll", sync);
    };
  }, [summary?.id]);

  // Smooth in-place scroll alignment when toggling 全部 / 热门回复 / 只看楼主 (NEVER resets scrollTop to 0!)
  useEffect(() => {
    if (!filterSettledNonce) return;
    const container = scrollContainerRef.current;
    if (!container || !detail?.id) return;
    const dividerEl = container.querySelector<HTMLElement>('[data-replies-divider="1"]');
    if (!dividerEl) return;
    const decision = computeFilterScrollTarget({
      scrollTop: container.scrollTop,
      clientHeight: container.clientHeight - headerHeightRef.current,
      dividerOffsetTop: dividerEl.offsetTop - headerHeightRef.current,
    });
    if (decision.shouldScroll) {
      container.scrollTo({
        top: decision.targetScrollTop,
        behavior: decision.behavior,
      });
    }
  }, [filterSettledNonce, detail?.id]);

  // Keep imperative 144Hz floor badge text strictly synchronized with topic switches, jumps & refreshes
  useLayoutEffect(() => {
    const cur = Math.min(Math.max(1, visibleFloorRef.current || currentVisibleFloor || 1), lastFloor);
    if (floorBadgeTextRef.current) {
      floorBadgeTextRef.current.textContent = `${cur} / ${lastFloor} 楼`;
    }
    if (floorScrubberThumbRef.current) {
      const ratio = lastFloor > 1 ? (cur - 1) / (lastFloor - 1) : 0;
      floorScrubberThumbRef.current.style.top = `${Math.min(100, Math.max(0, ratio * 100))}%`;
    }
  }, [currentVisibleFloor, lastFloor, detail?.id, summary?.id]);

  // Keep scroll-effect callback props in refs so unrelated parent re-renders (`setReadFloors`, etc.)
  // NEVER tear down and re-run `querySelectorAll("[data-floor]")` + forced layout measurements.
  const onAppendPostsRef = useRef(onAppendPosts);
  onAppendPostsRef.current = onAppendPosts;
  const onFloorSeenRef = useRef(onFloorSeen);
  onFloorSeenRef.current = onFloorSeen;
  const onViewportScrollRef = useRef(onViewportScroll);
  onViewportScrollRef.current = onViewportScroll;

  // Windows replaces estimated offscreen heights when the active floor changes.
  // If the user was at the edge, keep that same edge until the next batch arrives.
  const waitingAtEdge = useRef<{ posts: PostItemModel[]; scrollTop: number; floor: number; jump: number } | null>(null);
  useLayoutEffect(() => {
    const edge = waitingAtEdge.current;
    waitingAtEdge.current = null;
    const root = scrollContainerRef.current;
    if (!root || !edge || edge.posts !== detail?.posts || edge.floor !== currentVisibleFloor ||
        edge.jump !== jumpSequence.current || Math.abs(root.scrollTop - edge.scrollTop) > 1) return;
    if (root.scrollHeight - root.clientHeight - root.scrollTop > 1) root.scrollTop = root.scrollHeight;
  }, [currentVisibleFloor, detail?.posts]);

  // 144Hz zero-jank scroll tracking: ZERO React re-renders during active scrolling (updates floor badge via direct DOM ref, settles React state & unread dwell only on scroll idle!)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !detail?.id) return;
    let rafId = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let dwellTimer: ReturnType<typeof setTimeout> | null = null;
    let lastMeasureMs = 0;
    let lastSettleArmMs = 0;
    const topicEnteredAtMs = performance.now();
    const pendingDwell = new Set<number>();
    const seenServerBatch = new Set<number>();

    // Cache floor elements once per post-list mutation so we NEVER run querySelectorAll during 144Hz scroll frames!
    const floorNodes = Array.from(container.querySelectorAll<HTMLElement>("[data-floor]"));
    const floorNumbers = floorNodes.map((n) => Number(n.dataset.floor || 1));

    const computeEffectiveFloor = (curDetail: TopicDetailModel, rawMaxFloor: number) =>
      resolveEffectiveViewedFloor({
        rawMaxFloor,
        posts: curDetail.posts,
        streamIds: curDetail.streamIds,
        onlyOpFilter,
        summaryFilter,
        topicHighestPostNumber: summary?.highestPostNumber,
        detailHighestPostNumber: curDetail.highestPostNumber,
        detailPostsCount: curDetail.postsCount,
      });

    const scheduleDwellFlush = () => {
      if (dwellTimer) clearTimeout(dwellTimer);
      dwellTimer = setTimeout(() => {
        const curDetail = detailRef.current;
        if (curDetail?.id !== detail.id || pendingDwell.size === 0) return;

        let mutated = false;
        let maxFloor = visibleFloorRef.current;
        pendingDwell.forEach((f) => {
          if (f > maxFloor) maxFloor = f;
          if (!locallyViewedRef.current.has(f)) {
            locallyViewedRef.current.add(f);
            mutated = true;
          }
          seenServerBatch.add(f);
        });
        pendingDwell.clear();

        if (mutated) {
          setLocallyViewedFloors(new Set(locallyViewedRef.current));
        }
        onFloorSeenRef.current(curDetail.id, computeEffectiveFloor(curDetail, maxFloor));
      }, 1000);
    };

    const collectVisibleFloors = (commitReactState: boolean) => {
      const curDetail = detailRef.current;
      if (curDetail?.id !== detail.id) return;

      const inset = headerHeightRef.current;
      const viewTop = container.scrollTop + inset;
      const viewHeight = container.clientHeight - inset;
      // The row aligned just below the sticky toolbar is the current floor after a jump.
      const readingLine = viewTop + 2;
      const viewBottom = viewTop + viewHeight;

      let bestFloor = floorNumbers[0] ?? 1;
      const visibleNow: number[] = [];
      for (let i = 0; i < floorNodes.length; i++) {
        const node = floorNodes[i];
        const top = node.offsetTop;
        const f = floorNumbers[i];
        if (top <= readingLine) {
          bestFloor = f;
        }
        const bottom = top + node.offsetHeight;
        if (top < viewBottom - 16 && bottom > viewTop + 16) {
          visibleNow.push(f);
          if (commitReactState) {
            pendingDwell.add(f);
          }
        }
      }
      const distBottom = container.scrollHeight - viewBottom;
      const atEdge = container.scrollTop > 0 && distBottom <= 2 && visibleNow.length > 0;
      if (atEdge) bestFloor = visibleNow[visibleNow.length - 1];
      if (isAuthorized && visibleNow.length > 0) {
        desktopScreenTrack.updateVisiblePosts(visibleNow, confirmedReadFloorRef.current);
      }

      if (visibleNow.length && bestFloor > 0 && container.clientHeight > 0) {
        viewportFloorCallback.current?.(curDetail.id, bestFloor,
          !onlyOpFilter && !summaryFilter && curDetail.archetype !== "private_message");
      }
      if (bestFloor !== visibleFloorRef.current) {
        visibleFloorRef.current = bestFloor;
        if (floorBadgeTextRef.current) {
          floorBadgeTextRef.current.textContent = `${bestFloor} / ${lastFloor} 楼`;
        }
        if (floorScrubberThumbRef.current) {
          const ratio = lastFloor > 1 ? (bestFloor - 1) / (lastFloor - 1) : 0;
          floorScrubberThumbRef.current.style.top = `${Math.min(100, Math.max(0, ratio * 100))}%`;
        }
      }

      if (commitReactState) {
        waitingAtEdge.current = atEdge && document.documentElement.dataset.platform === "windows" &&
          !pendingScrollRef.current && performance.now() >= jumpSettlingUntilRef.current
          ? { posts: curDetail.posts, scrollTop: container.scrollTop, floor: bestFloor, jump: jumpSequence.current }
          : null;
        setCurrentVisibleFloor((prev) =>
          prev === visibleFloorRef.current ? prev : visibleFloorRef.current
        );
        if (pendingDwell.size > 0) {
          scheduleDwellFlush();
        }
      }

      // Auto-load next post stream chunk near bottom
      if (distBottom < 460 && !loadingMoreBottomRef.current && !onlyOpFilter) {
        const loadedIds = new Set(curDetail.posts.map((p) => p.id));
        const lastPost = curDetail.posts[curDetail.posts.length - 1];
        if (lastPost) {
          const lastIdx = curDetail.streamIds.indexOf(lastPost.id);
          if (lastIdx >= 0 && lastIdx < curDetail.streamIds.length - 1) {
            const nextIds = curDetail.streamIds
              .slice(lastIdx + 1, lastIdx + 21)
              .filter((id) => !loadedIds.has(id));
            if (nextIds.length > 0) {
              loadingMoreBottomRef.current = true;
              setLoadingMoreBottom(true);
              const effLastRead = Math.max(
                curDetail.lastReadPostNumber ?? 0,
                confirmedReadFloorRef.current
              );
              fetchPostsByIds(
                curDetail.id,
                nextIds,
                knownAuthorBadgesRef.current,
                effLastRead > 0 ? effLastRead : curDetail.lastReadPostNumber
              )
                .then((more) => {
                  if (more.length > 0) onAppendPostsRef.current(more, "after");
                })
                .catch(() => {})
                .finally(() => {
                  loadingMoreBottomRef.current = false;
                  setLoadingMoreBottom(false);
                });
            }
          }
        }
      }
    };

    const handleScroll = () => {
      onViewportScrollRef.current?.(detail.id, container.scrollTop);
      if (isAuthorized) {
        desktopScreenTrack.markUserActivity();
      }
      if (selectionQuoteRef.current !== null) {
        setSelectionQuote(null);
      }
      const now = performance.now();
      // Low-frequency DOM-only floor label & prefetch check (at most ~7 times/sec, ZERO React state updates!)
      if (now - lastMeasureMs >= 135 && rafId === 0) {
        lastMeasureMs = now;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          collectVisibleFloors(false);
        });
      }
      // Settle React state + unread-dot dwell timer only after scrolling pauses
      if (now - lastSettleArmMs >= 55) {
        lastSettleArmMs = now;
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          settleTimer = null;
          collectVisibleFloors(true);
        }, 160);
      }
    };

    // Immediately inspect initial viewport so visible unread dots fade out smoothly even without scrolling!
    const initRaf = requestAnimationFrame(() => {
      if (targetFloor && targetFloor > 0 && floorNumbers.includes(targetFloor)) {
        pendingDwell.add(targetFloor);
      }
      collectVisibleFloors(true);
    });

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      cancelAnimationFrame(initRaf);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      if (settleTimer) clearTimeout(settleTimer);
      if (dwellTimer) clearTimeout(dwellTimer);
      if (pendingDwell.size > 0 && detailRef.current?.id === detail.id && performance.now() - topicEnteredAtMs >= 450) {
        const curDetail = detailRef.current;
        let maxFloor = visibleFloorRef.current;
        pendingDwell.forEach((f) => {
          if (f > maxFloor) maxFloor = f;
          locallyViewedRef.current.add(f);
          seenServerBatch.add(f);
        });
        pendingDwell.clear();
        onFloorSeenRef.current(curDetail.id, computeEffectiveFloor(curDetail, maxFloor));
      }
      if (isAuthorized && seenServerBatch.size > 0 && detailRef.current) {
        seenServerBatch.clear();
      }
    };
  }, [detail?.id, detail?.posts.length, isAuthorized, onlyOpFilter, summaryFilter, summary?.highestPostNumber, lastFloor]);

  // Real 1s dwell-time ScreenTrack lifecycle (`P1-2`): pauses timer when hidden, pauses dwell on idle (>3m), flushes on leave/hide
  useEffect(() => {
    const topicId = detail?.id;
    if (!isAuthorized || !topicId) return;
    const initialFloor = targetFloor && targetFloor > 0 ? targetFloor : detail?.posts[0]?.postNumber ?? 1;
    desktopScreenTrack.onTopicEntered(
      topicId,
      [initialFloor],
      Math.max(detail?.lastReadPostNumber ?? 0, confirmedReadFloorRef.current)
    );
    const initiallyVisible = typeof document === "undefined" ? true : !document.hidden;
    desktopScreenTrack.setDocumentVisible(initiallyVisible);

    let tickId: ReturnType<typeof setInterval> | null = null;
    const stopTick = () => {
      if (tickId !== null) {
        clearInterval(tickId);
        tickId = null;
      }
    };
    const startTick = () => {
      if (tickId !== null || (typeof document !== "undefined" && document.hidden)) return;
      tickId = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) {
          stopTick();
          return;
        }
        desktopScreenTrack.tick();
      }, 1000);
    };

    const onVisibility = () => {
      const visible = !document.hidden;
      desktopScreenTrack.setDocumentVisible(visible);
      if (visible) startTick();
      else stopTick();
    };
    const onUserActivity = () => {
      desktopScreenTrack.markUserActivity();
    };
    if (initiallyVisible) {
      startTick();
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onUserActivity, { passive: true });
    window.addEventListener("keydown", onUserActivity, { passive: true });
    return () => {
      stopTick();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onUserActivity);
      window.removeEventListener("keydown", onUserActivity);
      void desktopScreenTrack.onTopicExited(topicId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, isAuthorized]);

  // Passive, zero-interference text selection quote (`引用并回复`): never runs while pointer is dragging!
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !summary?.id) return;

    let pointerDown = false;
    let quoteTimer: ReturnType<typeof setTimeout> | null = null;

    const onPointerDown = (ev: PointerEvent) => {
      pointerDown = true;
      if (quoteTimer) {
        clearTimeout(quoteTimer);
        quoteTimer = null;
      }
      const target = ev.target as HTMLElement | null;
      if (selectionQuoteRef.current && !target?.closest("[data-selection-quote-popover]")) {
        setSelectionQuote(null);
      }
    };

    const onPointerUp = () => {
      pointerDown = false;
      if (quoteTimer) clearTimeout(quoteTimer);
      quoteTimer = setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          if (selectionQuoteRef.current) setSelectionQuote(null);
          return;
        }
        const text = sel.toString().trim();
        if (text.length < 2 || text.length > 1200) {
          if (selectionQuoteRef.current) setSelectionQuote(null);
          return;
        }
        const range = sel.getRangeAt(0);
        const toElement = (node: Node | null): HTMLElement | null =>
          node instanceof HTMLElement ? node : node?.parentElement ?? null;
        const anchorEl = toElement(sel.anchorNode);
        const focusEl = toElement(sel.focusNode);
        const commonEl = toElement(range.commonAncestorContainer);
        const anchorCooked =
          anchorEl?.closest<HTMLElement>(".lindo-cooked[data-quote-post-id]") ?? null;
        const focusCooked =
          focusEl?.closest<HTMLElement>(".lindo-cooked[data-quote-post-id]") ?? null;
        const commonCooked =
          commonEl?.closest<HTMLElement>(".lindo-cooked[data-quote-post-id]") ?? null;
        if (
          !anchorEl ||
          !focusEl ||
          !commonEl ||
          !container.contains(anchorEl) ||
          !container.contains(focusEl) ||
          !anchorCooked ||
          !focusCooked ||
          !commonCooked ||
          anchorCooked !== focusCooked ||
          anchorCooked !== commonCooked
        ) {
          if (selectionQuoteRef.current) setSelectionQuote(null);
          return;
        }
        const quotePostId = Number(anchorCooked.dataset.quotePostId || 0);
        const quoteFloor = Number(anchorCooked.dataset.quoteFloor || 0);
        let matchedPost: PostItemModel | undefined =
          quotePostId > 0
            ? detailRef.current?.posts.find((p) => p.id === quotePostId)
            : undefined;
        if (!matchedPost && quotePostId > 0) {
          for (const replies of Object.values(expandedRepliesMapRef.current)) {
            const hit = replies.find((rep) => rep.id === quotePostId);
            if (hit) {
              matchedPost = hit;
              break;
            }
          }
        }
        if (!matchedPost && quoteFloor > 0) {
          matchedPost = detailRef.current?.posts.find((p) => p.postNumber === quoteFloor);
        }
        if (!matchedPost) {
          if (selectionQuoteRef.current) setSelectionQuote(null);
          return;
        }

        const rect = range.getBoundingClientRect();
        if (rect && rect.width > 0) {
          const containerTop = container.getBoundingClientRect().top;
          const minVisibleTop = containerTop + Math.max(headerHeightRef.current, 56) + 8;
          const pillHeight = 36;
          const preferredAbove = rect.top - pillHeight - 6;
          const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
          const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200;
          const y =
            preferredAbove >= minVisibleTop
              ? preferredAbove
              : Math.min(viewportHeight - pillHeight - 12, Math.max(minVisibleTop, rect.bottom + 8));
          const x = Math.max(88, Math.min(viewportWidth - 88, rect.left + rect.width / 2));
          setSelectionQuote({
            text,
            post: matchedPost,
            x,
            y,
          });
        }
      }, 75);
    };

    const onSelectionChange = () => {
      if (pointerDown || !selectionQuoteRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionQuote(null);
      }
    };

    container.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange, { passive: true });

    return () => {
      container.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      if (quoteTimer) clearTimeout(quoteTimer);
    };
  }, [summary?.id]);

  const jumpToFloor = async (
    floorNum: number,
    returnFromFloor?: number,
    clearReturn = false,
    mode: "exact" | "nearest" | "last" = "exact"
  ) => {
    if (!detail || isFilterSwitching) return;
    const sequence = ++jumpSequence.current;
    cancelActiveJumpWatch();
    gapAnchor.current = null;
    pendingScrollRef.current = null;
    setPendingScroll(null);
    if (clearReturn) {
      setReturnFloor(null);
    } else if (returnFromFloor && returnFromFloor > 0 && returnFromFloor !== floorNum) {
      setReturnFloor(returnFromFloor);
    }
    // Stream entries are post IDs in reading order (may be shorter than postsCount due to whispers/deletions).
    const tailId = mode === "last" && detail.streamIds.length > 0
      ? detail.streamIds.at(-1)
      : undefined;
    const knownFloor = tailId == null ? floorNum : detail.posts.find(p => p.id === tailId)?.postNumber;
    const root = scrollContainerRef.current;
    const row = knownFloor == null ? null : root?.querySelector<HTMLElement>(`[data-floor="${knownFloor}"]`);
    if (root && row && knownFloor != null) {
      activeJumpTargetFloorRef.current = knownFloor;
      jumpSettlingUntilRef.current = performance.now() + 700;
      const distance = row.getBoundingClientRect().top - root.getBoundingClientRect().top - headerHeightRef.current;
      const isFar = Math.abs(distance) > root.clientHeight;
      const behavior: ScrollBehavior = isFar ? ("instant" as ScrollBehavior) : "smooth";
      alignFloorElement(root, row, { mode, behavior });
      if (isFar) {
        attachJumpSettleWatch(
          root,
          [row],
          () => alignFloorElement(root, row, { mode, behavior: "instant" as ScrollBehavior }),
          650
        );
      }
      visibleFloorRef.current = knownFloor;
      setCurrentVisibleFloor(knownFloor);
      if (floorBadgeTextRef.current) {
        const clamped = Math.min(Math.max(1, knownFloor), lastFloor);
        floorBadgeTextRef.current.textContent = `${clamped} / ${lastFloor} 楼`;
      }
      triggerFloorFlash(detail.id, knownFloor);
      return;
    }
    const unavailable = onlyOpFilter || summaryFilter ? "该楼层不在当前筛选范围内" : `#${floorNum} 楼暂不可见`;
    activeJumpTargetFloorRef.current = knownFloor ?? floorNum;
    jumpSettlingUntilRef.current = performance.now() + 900;
    try {
      let fetchedDetail: TopicDetailModel | null = null;
      let posts: PostItemModel[];
      if (tailId != null) {
        posts = await fetchPostsByIds(
          detail.id,
          detail.streamIds.slice(-20),
          knownAuthorBadges,
          Math.max(detail.lastReadPostNumber ?? 0, confirmedReadFloor) || null
        );
        if (posts.length === 0) {
          fetchedDetail = await fetchTopicDetail(detail.id, {
            targetPostNumber: floorNum,
            trackVisit: false,
            onlyOpUsername: onlyOpFilter ? resolvedTopicOp.username : null,
            filterSummary: summaryFilter,
          });
          posts = fetchedDetail.posts;
        }
      } else {
        try {
          fetchedDetail = await fetchTopicDetail(detail.id, {
            targetPostNumber: floorNum,
            trackVisit: false,
            onlyOpUsername: onlyOpFilter ? resolvedTopicOp.username : null,
            filterSummary: summaryFilter,
          });
          posts = fetchedDetail.posts;
        } catch (err) {
          if (
            (mode === "last" || mode === "nearest") &&
            err instanceof SiteError &&
            (err.status === 404 || err.status === 410) &&
            detail.streamIds.length > 0
          ) {
            posts = await fetchPostsByIds(
              detail.id,
              detail.streamIds.slice(-20),
              knownAuthorBadges,
              Math.max(detail.lastReadPostNumber ?? 0, confirmedReadFloor) || null
            );
          } else {
            throw err;
          }
        }
      }
      if (sequence !== jumpSequence.current) return;
      const effectiveStreamIds =
        fetchedDetail && fetchedDetail.streamIds.length >= detail.streamIds.length
          ? fetchedDetail.streamIds
          : detail.streamIds;
      const filteredIds = (onlyOpFilter || summaryFilter) && effectiveStreamIds.length
        ? new Set(effectiveStreamIds)
        : null;
      const candidates = posts.filter(p => !filteredIds || p.postNumber === 1 || filteredIds.has(p.id))
        .sort((a, b) => a.postNumber - b.postNumber);
      const destination = tailId != null
        ? candidates.at(-1)
        : candidates.find(p => p.postNumber === floorNum)
          ?? (mode === "exact" ? undefined : candidates.find(p => p.postNumber >= floorNum) ?? candidates.at(-1));
      if (!destination) {
        jumpSettlingUntilRef.current = 0;
        setToastMsg(unavailable);
        return;
      }
      if (fetchedDetail && onUpdateDetail) {
        const nextStreamIds =
          fetchedDetail.streamIds.length >= detail.streamIds.length
            ? fetchedDetail.streamIds
            : detail.streamIds;
        const nextPostsCount = Math.max(detail.postsCount, fetchedDetail.postsCount);
        const nextHighest = Math.max(
          detail.highestPostNumber ?? 0,
          fetchedDetail.highestPostNumber ?? 0,
          destination.postNumber
        );
        if (
          nextStreamIds !== detail.streamIds ||
          nextPostsCount !== detail.postsCount ||
          nextHighest !== (detail.highestPostNumber ?? 0)
        ) {
          onUpdateDetail((prev) =>
            prev.id !== detail.id
              ? prev
              : {
                  ...prev,
                  streamIds:
                    nextStreamIds.length >= prev.streamIds.length ? nextStreamIds : prev.streamIds,
                  postsCount: Math.max(prev.postsCount, nextPostsCount),
                  highestPostNumber: Math.max(prev.highestPostNumber ?? 0, nextHighest),
                }
          );
        }
      }
      onAppendPosts(candidates, "after");
      activeJumpTargetFloorRef.current = destination.postNumber;
      const nextPending = { floor: destination.postNumber, sequence, mode };
      pendingScrollRef.current = nextPending;
      setPendingScroll(nextPending);
    } catch (e) {
      if (sequence !== jumpSequence.current) return;
      jumpSettlingUntilRef.current = 0;
      setToastMsg(e instanceof SiteError && (e.status === 404 || e.status === 410)
        ? unavailable : e instanceof Error ? e.message : "楼层加载失败");
    }
  };
  jumpToFloorRef.current = jumpToFloor;

  const missingEarlierIds = useMemo(() => {
    if (!detail || detail.id !== summary?.id || detail.posts.length === 0 || onlyOpFilter || isFilterSwitching) return [];
    const firstId = detail.posts[0].id;
    const idx = detail.streamIds.indexOf(firstId);
    if (idx <= 0) return [];
    return detail.streamIds.slice(0, idx).filter(id => !unavailableGapPosts.has(id)).slice(-20);
  }, [detail, summary?.id, onlyOpFilter, isFilterSwitching, unavailableGapPosts]);

  const earlierRequest = useRef(0);
  const handleLoadEarlier = async (_marker: HTMLElement, isCurrent: () => boolean) => {
    if (!detail || missingEarlierIds.length === 0) return;
    const request = ++earlierRequest.current;
    const jumpAtLoad = jumpSequence.current;
    setLoadingEarlier(true);
    try {
      const effLastRead = Math.max(detail.lastReadPostNumber ?? 0, confirmedReadFloor);
      const earlier = await fetchPostsByIds(
        detail.id,
        missingEarlierIds,
        knownAuthorBadges,
        effLastRead > 0 ? effLastRead : detail.lastReadPostNumber
      );
      if (!isCurrent()) return;
      const returned = new Set(earlier.map(p => p.id));
      const omitted = missingEarlierIds.filter(id => !returned.has(id));
      if (omitted.length) setUnavailableGapPosts(prev => new Set([...prev, ...omitted]));
      if (earlier.length > 0) {
        const firstFloor = detail.posts[0].postNumber;
        const row = scrollContainerRef.current?.querySelector<HTMLElement>(`[data-floor="${firstFloor}"]`);
        if (row && jumpAtLoad === jumpSequence.current) {
          gapAnchor.current = { topic: detail.id, floor: firstFloor, top: row.getBoundingClientRect().top };
        }
        onAppendPosts(earlier, "before");
      }
    } finally {
      if (request === earlierRequest.current) setLoadingEarlier(false);
    }
  };

  const readerRecoveryAction = forumRecoveryAction(errorMessage);
  const readerWait = useServerWait(errorMessage ? retryAt : 0);
  const showReaderVerifyEscape = shouldOfferManualVerifyEscape({
    message: errorMessage,
    isChallenge429: errorIsChallenge429,
    retrySecs: readerWait.seconds,
    retryAt,
  });

  const handleOpenTopicMapLink = useCallback(
    (rawHref: string, hintTitle?: string) => {
      const {
        onInspectUser: inspectUser,
        onNavigateTopicLink: navigateTopicLink,
        onSelectCategory: selectCategory,
        onSelectTag: selectTag,
        onOpenInAppUrl: openInAppUrl,
      } = cookedClickCallbacksRef.current;
      const parsed = parseInternalForumLink(rawHref, null);
      const cleanTitle = (hintTitle || "").replace(/\s+/g, " ").trim().slice(0, 120);
      if (parsed) {
        if (parsed.kind === "topic") {
          if (parsed.topicId === summary?.id && parsed.postNumber && parsed.postNumber > 0) {
            jumpToFloorRef.current(parsed.postNumber, 1);
          } else {
            navigateTopicLink(
              parsed.topicId,
              parsed.postNumber,
              cleanTitle && !/^https?:\/\//i.test(cleanTitle) ? cleanTitle : undefined,
              1
            );
          }
          return;
        }
        if (parsed.kind === "post") {
          void fetchPostLocationById(parsed.postId).then((loc) => {
            if (loc) {
              if (loc.topicId === summary?.id && loc.postNumber > 0) {
                jumpToFloorRef.current(loc.postNumber, 1);
              } else {
                navigateTopicLink(
                  loc.topicId,
                  loc.postNumber,
                  cleanTitle && !/^https?:\/\//i.test(cleanTitle) ? cleanTitle : loc.title,
                  1
                );
              }
            } else if (openInAppUrl) {
              openInAppUrl(rawHref);
            } else {
              openUrl(rawHref);
            }
          });
          return;
        }
        if (parsed.kind === "user") {
          inspectUser(parsed.username);
          return;
        }
        if (parsed.kind === "category" && selectCategory) {
          selectCategory(parsed.categoryId, parsed.slug);
          return;
        }
        if (parsed.kind === "tag" && selectTag) {
          selectTag(parsed.tag);
          return;
        }
      }
      const assessment = classifyExternalUrl(rawHref, hintTitle);
      if (assessment.tier === "BLOCKED") {
        setToastMsg(assessment.riskReason || "已拦截不安全的跳转链接");
        return;
      }
      if (assessment.tier === "INTERNAL") {
        if (assessment.hostname === "mailto") {
          openUrl(assessment.normalizedUrl);
        } else if (openInAppUrl) {
          const compact = isCompactForumPanelUrl(assessment.normalizedUrl);
          openInAppUrl(assessment.normalizedUrl, compact ? { compact: true } : undefined);
        } else {
          openUrl(assessment.normalizedUrl);
        }
        return;
      }
      if (assessment.tier === "TRUSTED") {
        openUrl(assessment.normalizedUrl);
        return;
      }
      setPendingExternalLink(assessment);
    },
    [summary?.id]
  );

  const handleToggleFlatParentPreview = useCallback(
    (postId: number, targetFloor: number) => {
      const topicId = detailRef.current?.id ?? summary?.id ?? 0;
      const willOpen = !expandedParentByPostId[postId];
      setExpandedParentByPostId((prev) => ({
        ...prev,
        [postId]: willOpen,
      }));
      if (!willOpen || !topicId || targetFloor <= 0) return;
      if (postsByFloor.has(targetFloor)) return;
      setLoadingParentFloors((prev) => {
        if (prev.has(targetFloor)) return prev;
        const next = new Set(prev);
        next.add(targetFloor);
        return next;
      });
      void fetchPostByNumber(topicId, targetFloor, knownAuthorBadgesRef.current)
        .then((fetched) => {
          if (!fetched || activeTopicIdRef.current !== topicId) return;
          setResolvedParentMap((prev) =>
            prev[targetFloor] ? prev : { ...prev, [targetFloor]: fetched }
          );
        })
        .catch(() => {})
        .finally(() => {
          setLoadingParentFloors((prev) => {
            if (!prev.has(targetFloor)) return prev;
            const next = new Set(prev);
            next.delete(targetFloor);
            return next;
          });
        });
    },
    [expandedParentByPostId, postsByFloor, summary?.id]
  );

  if (!summary) {
    return (
      <main
        className="relative flex h-full flex-1 flex-col select-none"
        style={{ backgroundColor: "var(--canvas)" }}
      >
        <div
          onMouseDown={handleTitlebarMouseDown}
          className="h-[48px] w-full shrink-0"
        />
        {cfAttentionNeeded && (readerRecoveryAction === "去验证" || showReaderVerifyEscape) && (
          <div
            className="lindo-no-drag flex h-[32px] shrink-0 items-center justify-between px-6"
            style={{
              backgroundColor: "var(--canvas)",
              borderTop: "0.5px solid var(--hairline-soft)",
              borderBottom: "0.5px solid var(--hairline-soft)",
            }}
          >
            <div className="flex items-center gap-1.5">
              <LinDoIcons.ShieldCheck size={14} style={{ color: "var(--brand-gold)" }} />
              <span className="text-[12.2px] font-normal" style={{ color: "var(--ink-secondary)" }}>
                连接需安全确认
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onTriggerVerify}
                className="inline-flex items-center gap-0.5 text-[12px] font-medium hover:opacity-85 cursor-pointer"
                style={{ color: "var(--brand-gold)" }}
              >
                <span>去验证</span>
                <span className="text-[13px] leading-none">›</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  markManualRetryIntent();
                  onRefresh();
                }}
                aria-label="直接刷新重试"
                title="直接刷新重试（误判时无需验证）"
                className="inline-flex items-center gap-1 text-[12px] font-medium hover:opacity-85 cursor-pointer"
                style={{ color: "var(--ink-secondary)" }}
              >
                <LinDoIcons.Refresh size={12} />
                <span>刷新</span>
              </button>
              {onDismissCfAttention && (
                <button
                  type="button"
                  onClick={onDismissCfAttention}
                  className="flex h-5 w-5 items-center justify-center rounded hover:opacity-80 cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <LinDoIcons.Close size={11.5} />
                </button>
              )}
            </div>
          </div>
        )}
        <div className={`lindo-reader-empty ${hideMascot ? "lindo-reader-empty-minimal" : ""}`}>
          <div className="lindo-reader-still-life">
            {hideMascot ? (
              <div
                data-standard-reader-empty="1"
                aria-hidden="true"
                className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <LinDoIcons.BookOpen size={26} />
              </div>
            ) : (
              <div className="lindo-reader-pages" aria-hidden="true">
                <span className="lindo-reader-sheet" /><span className="lindo-reader-sheet" />
                <img src={readingMascot} alt="" draggable={false} />
              </div>
            )}
            <p>{emptyPlaceholderText}</p>
          </div>
        </div>
      </main>
    );
  }

  function selectFloor(floor: number, mode: "exact" | "nearest" | "last" = "exact") {
    if (!Number.isSafeInteger(floor) || floor < 1) return;
    setFloorNavOpen(false);
    floorNavButtonRef.current?.focus({ preventScroll: true });
    void jumpToFloor(floor, undefined, false, mode);
  }
  const archived = detail?.archived ?? summary.archived;
  const closed = detail?.closed ?? summary.closed;
  const isReplyLocked = (archived || closed) && !(currentUser?.admin || currentUser?.moderator);
  const effectiveTopicTags = detail?.tags?.length ? detail.tags : summary.tags;
  const isLotteryTopic = isLotteryTopicTags(effectiveTopicTags);
  const topicReplyCost = Math.max(0, detail?.replyCost ?? 0);
  const viewerParticipated = hasViewerParticipatedInTopic(detail, currentUser);
  const showLotteryQuickReplyPill = !isReplyLocked && (isLotteryTopic || topicReplyCost > 0);
  const lotteryQuickReplyBadge = viewerParticipated
    ? topicReplyCost > 0
      ? `✓ 已参与 · -${topicReplyCost} 点`
      : "✓ 已参与"
    : topicReplyCost > 0
      ? `回复参与 (-${topicReplyCost} 点)`
      : "回复参与抽奖";
  const replyLabel = isReplyLocked
    ? archived
      ? "话题已归档，无法回复"
      : "话题已关闭回复"
    : showLotteryQuickReplyPill
      ? !isAuthorized
        ? topicReplyCost > 0
          ? `登录后回复参与 (-${topicReplyCost} 点)`
          : "登录后回复参与抽奖"
        : viewerParticipated
          ? topicReplyCost > 0
            ? `已参与抽奖 · 继续回复 (-${topicReplyCost} 点)`
            : "已参与抽奖 · 继续回复"
          : lotteryQuickReplyBadge
      : isAuthorized
        ? "回复话题"
        : "登录后回复话题";
  const catVis = resolveCategoryVisual(
    detail?.categoryName || summary.categoryName || "",
    detail?.categoryColorHex || summary.categoryColorHex
  );
  const firstPost = detail?.posts.find((p) => p.postNumber === 1) ?? null;
  const resolvedTopPostId = firstPost?.id ?? detail?.streamIds?.[0] ?? 0;
  const resolvedTopBookmarkId = firstPost?.bookmarkId ?? detail?.bookmarkId ?? null;
  const isTopTopicBookmarked = Boolean(
    firstPost?.bookmarked || detail?.bookmarked || (resolvedTopBookmarkId && resolvedTopBookmarkId > 0)
  );
  const opAuthorUsername = (
    opFloorPost?.username ||
    detail?.opUsername ||
    resolvedTopicOp.username ||
    ""
  )
    .trim()
    .toLowerCase();
  const isCurrentUserTopicOp = Boolean(
    isAuthorized &&
      currentUser?.username &&
      opAuthorUsername &&
      currentUser.username.toLowerCase() === opAuthorUsername
  );
  const canQuickEditMainPost = Boolean(
    detail &&
      !archived &&
      isCurrentUserTopicOp &&
      (opFloorPost
        ? opFloorPost.canEdit
        : detail.canEditTopic !== false &&
          ((detail.streamIds[0] ?? 0) > 0 || (detail.postsCount ?? 0) >= 1))
  );
  const handleQuickEditMainPost = async () => {
    if (!detail || loadingOpEdit) return;
    if (opFloorPost) {
      if (!opFloorPost.canEdit) {
        setToastMsg("主贴暂不可编辑");
        return;
      }
      onOpenComposer({
        action: "EDIT",
        topicId: summary.id,
        topicTitle: detail.title || summary.title,
        postId: opFloorPost.id,
        postNumber: 1,
        initialCategoryId: detail.categoryId ?? summary.categoryId,
        initialTitle: detail.title || summary.title,
        initialTags: detail.tags || summary.tags,
      });
      return;
    }
    const capturedTopicId = summary.id;
    setLoadingOpEdit(true);
    try {
      const fetched = await fetchTopicDetail(capturedTopicId, {
        targetPostNumber: 1,
        trackVisit: false,
      });
      if (activeTopicIdRef.current !== capturedTopicId) return;
      const loadedOp = fetched.posts.find((p) => p.postNumber === 1);
      if (!loadedOp) {
        setToastMsg("未能获取主贴内容，请稍后再试");
        return;
      }
      if (!loadedOp.canEdit) {
        setToastMsg("主贴暂不可编辑");
        return;
      }
      onOpenComposer({
        action: "EDIT",
        topicId: summary.id,
        topicTitle: fetched.title || detail.title || summary.title,
        postId: loadedOp.id,
        postNumber: 1,
        initialCategoryId: fetched.categoryId ?? detail.categoryId ?? summary.categoryId,
        initialTitle: fetched.title || detail.title || summary.title,
        initialTags: fetched.tags || detail.tags || summary.tags,
      });
    } catch (e: any) {
      if (!(e instanceof SiteError && e.isVerification)) {
        setToastMsg(e?.message || "加载主贴失败，请稍后重试");
      }
    } finally {
      setLoadingOpEdit(false);
    }
  };
  const currentNotifLabel =
    NOTIFICATION_LEVELS.find((l) => l.level === (detail?.notificationLevel ?? 1))?.label ?? "常规";
  const topicTitle = detail?.title || summary.title;
  const isPrivateMessage = detail?.archetype === "private_message";
  const readerLabel = isPrivateMessage ? "私信" : summaryFilter ? "热门回复" : "话题";

  const handleQuickJumpToTop = () => {
    setReturnFloor(null);
    if (detail?.posts.some((p) => p.postNumber === 1) && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      void jumpToFloor(1, undefined, true);
    }
  };

  const topBar = (
    <div
      ref={header.ref}
      onMouseDown={handleTitlebarMouseDown}
      className={`lindo-reader-top-scrim ${winCaptionInset ? "lindo-win-reader-header " : ""}sticky top-0 z-20`}
    >
      <header
        className="lindo-reader-header-track flex items-center justify-between gap-2 px-3 py-1.5"
        style={{ maxWidth: "940px" }}
      >
        <div className={`lindo-glass-pill flex min-h-9 min-w-0 ${onCloseTopic || headlineAboveToolbar ? "flex-1 " : "max-w-full "}items-center gap-2 px-3`} style={{ borderRadius: 18 }}>
          {onToggleFeedCollapse && (
            <button
              type="button"
              onClick={onToggleFeedCollapse}
              title={feedCollapsed ? `展开左侧列表 (${modKey}→)` : `收起左侧列表，居中阅读 (${modKey}←)`}
              aria-label={feedCollapsed ? "展开左侧列表" : "收起左侧列表"}
              aria-pressed={feedCollapsed}
              className="lindo-no-drag lindo-reader-close -ml-1 flex h-8 w-8 shrink-0 items-center justify-center"
            >
              {feedCollapsed ? (
                <LinDoIcons.PanelLeftOpen size={16} />
              ) : (
                <LinDoIcons.PanelLeftClose size={16} />
              )}
            </button>
          )}
          {canGoBackHistory && onGoBackHistory ? (
            <button
              type="button"
              onClick={onGoBackHistory}
              title={previousTopicTitle ? `返回：${previousTopicTitle} (${modKey}[)` : `返回上一话题 (${modKey}[)`}
              className="lindo-no-drag lindo-interactive -ml-1.5 inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium cursor-pointer"
              style={{
                backgroundColor: "var(--subtle-surface)",
                color: "var(--ink-primary)",
              }}
            >
              <LinDoIcons.ArrowLeft size={14} />
              <span>返回</span>
            </button>
          ) : showBackButton ? (
            <button
              type="button"
              aria-label="返回列表"
              onClick={onBack}
              className="lindo-no-drag lindo-interactive -ml-1.5 flex h-8 w-8 items-center justify-center rounded-full"
              style={{ color: "var(--ink-primary)" }}
            >
              <LinDoIcons.ArrowLeft size={18} />
            </button>
          ) : null}

          <div
            data-reader-title-region="1"
            className={`no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto whitespace-nowrap${onCloseTopic || headlineAboveToolbar ? " pr-1" : ""}`}
          >
            {headlineAboveToolbar && topicTitle && topicTitle !== `话题 #${summary.id}` ? (
              <ToolbarTopicTitle key={summary.id} title={topicTitle} />
            ) : !onlyOpFilter && !(summaryFilter && onToggleSummaryFilter) && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
                {isPrivateMessage && <LinDoIcons.Mail size={13.5} />}
                {readerLabel}
              </span>
            )}

            {onlyOpFilter && (
              <button
                type="button"
                onClick={onToggleOnlyOp}
                className="lindo-no-drag ml-1 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--active-chip-bg)",
                  color: "var(--active-chip-text)",
                }}
              >
                只看楼主 ×
              </button>
            )}
            {summaryFilter && onToggleSummaryFilter && (
              <button
                type="button"
                onClick={onToggleSummaryFilter}
                className="lindo-no-drag ml-1 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--active-chip-bg)",
                  color: "var(--active-chip-text)",
                }}
              >
                热门回复 ×
              </button>
            )}
            {detail?.acceptedAnswerPostNumber && (
              <button
                type="button"
                onClick={() => jumpToFloor(detail.acceptedAnswerPostNumber!)}
                title={`跳转到最佳解答 #${detail.acceptedAnswerPostNumber}`}
                className="lindo-no-drag ml-1 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums transition-opacity hover:opacity-85 cursor-pointer"
                style={{
                  backgroundColor: "var(--solved-bg)",
                  color: "var(--solved-fg)",
                }}
              >
                <LinDoIcons.CheckCircleFilled size={11.5} />
                <span>已解答 · #{detail.acceptedAnswerPostNumber}</span>
                <span className="text-[10px] leading-none opacity-70" aria-hidden="true">
                  ↓
                </span>
              </button>
            )}
          </div>

          {headlineAboveToolbar && (
            <button
              type="button"
              data-testid="reader-top-pill-back-to-top"
              aria-label="回到顶部"
              title="回到首楼顶部 (#1)"
              onClick={handleQuickJumpToTop}
              className="lindo-no-drag lindo-interactive inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap w-max cursor-pointer"
              style={{
                backgroundColor: "var(--subtle-surface)",
                color: "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.ChevronUp size={12} />
              <span>回顶</span>
            </button>
          )}

          {onCloseTopic && (
            <button
              type="button"
              aria-label="关闭当前帖子"
              title="关闭当前帖子"
              onClick={onCloseTopic}
              className="lindo-no-drag lindo-reader-close -mr-1 flex h-8 w-8 shrink-0 items-center justify-center"
            >
              <LinDoIcons.Close size={16} />
            </button>
          )}
        </div>

        <div className="lindo-glass-pill lindo-no-drag flex h-9 shrink-0 items-center gap-0.5 px-1" data-ai-summary-popover="1">
          {post1Headings.length >= 3 && (
            <button
              type="button"
              onClick={() => {
                setAiSummaryOpen(false);
                setTocOpen((v) => !v);
              }}
              title="正文目录"
              aria-label="正文目录"
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{
                color: tocOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.ListBullet size={16} />
            </button>
          )}
          <button
            type="button"
            data-testid="reader-immersive-toggle"
            aria-label="沉浸阅读"
            aria-pressed={immersiveMode}
            title="沉浸阅读 (Ctrl+Alt+R)"
            onClick={(e) => {
              const next = !immersiveMode;
              setImmersiveMode(next);
              if (!next) {
                setImmersivePopoverOpen(false);
              } else {
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width > 0 || rect.height > 0) {
                  setImmersiveAnchorRect({
                    top: rect.bottom + 8,
                    right: Math.max(12, window.innerWidth - rect.right),
                  });
                }
              }
            }}
            className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
            style={{
              color: immersiveMode ? "var(--brand-gold)" : "var(--ink-secondary)",
            }}
          >
            <LinDoIcons.BookOpen size={15.5} />
          </button>
          {immersiveMode && (
            <button
              ref={immersiveTypographyBtnRef}
              type="button"
              data-testid="reader-immersive-typography-btn"
              aria-label="沉浸阅读排版设置"
              aria-expanded={immersivePopoverOpen}
              title="排版与护眼纸色设置"
              onClick={(e) => openImmersiveTypographyPopover(e.currentTarget)}
              className="lindo-interactive flex h-7 items-center justify-center rounded-full px-2 text-[11.5px] font-semibold whitespace-nowrap w-max"
              style={{
                backgroundColor: immersivePopoverOpen ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                color: immersivePopoverOpen ? "var(--active-chip-text)" : "var(--ink-primary)",
              }}
            >
              Aa
            </button>
          )}
          <button
            type="button"
            onClick={() => setFindOpen((v) => !v)}
            title={`帖内查找 (${modKey}F)`}
            aria-label="帖内查找"
            className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
            style={{
              color: findOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
            }}
          >
            <LinDoIcons.Search size={15.5} />
          </button>
          {(detail?.summarizable || detail?.hasSummary) && (
            <button
              type="button"
              onClick={async () => {
                const next = !aiSummaryOpen;
                setAiSummaryOpen(next);
                if (next && !aiSummaryText && !aiSummaryLoading) {
                  setAiSummaryLoading(true);
                  try {
                    const txt = await fetchTopicAiSummary(summary.id);
                    setAiSummaryText(txt);
                  } catch (e: any) {
                    setAiSummaryText(e?.message || "总结暂时不可用");
                  } finally {
                    setAiSummaryLoading(false);
                  }
                }
              }}
              title="AI 话题总结"
              aria-label="AI 话题总结"
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{
                color: aiSummaryOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.Sparkles
                size={16}
                style={{ color: "var(--brand-gold)", opacity: aiSummaryOpen ? 1 : 0.85 }}
              />
            </button>
          )}

          <button
            type="button"
            disabled={isLoading || readerManualRefreshing}
            onClick={async () => {
              if (isLoading || readerManualRefreshing) return;
              setReaderRefreshFailed(false);
              setReaderManualRefreshing(true);
              try {
                const res = await onRefresh({
                  currentFloor: visibleFloorRef.current,
                  inPlace: true,
                });
                if (res && typeof res === "object") {
                  if (res.error) {
                    setReaderRefreshFailed(true);
                    setToastMsg(res.error);
                  } else if (res.addedReplies && res.addedReplies > 0) {
                    setToastMsg(`已更新，新增 ${res.addedReplies} 条回复`);
                  }
                }
              } catch (err: any) {
                setReaderRefreshFailed(true);
                setToastMsg(err?.message || "刷新失败，请稍后重试");
              } finally {
                setReaderManualRefreshing(false);
              }
            }}
            title="刷新当前话题"
            className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full disabled:opacity-70"
            style={{
              color: isLoading || readerManualRefreshing ? "var(--brand-gold)" : "var(--ink-secondary)",
            }}
          >
            <SmoothRefreshIcon
              spinning={isLoading || readerManualRefreshing}
              failed={Boolean(errorMessage || readerRefreshFailed)}
              resetKey={summary.id}
              size={16.5}
            />
          </button>

          {onTogglePin && (
            <button
              type="button"
              onClick={onTogglePin}
              title={isPinned ? "取消固定" : "固定到侧边栏"}
              aria-label={isPinned ? "取消固定帖子" : "固定帖子到侧边栏"}
              aria-pressed={Boolean(isPinned)}
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{
                color: isPinned ? "var(--brand-gold)" : "var(--ink-secondary)",
              }}
            >
              {isPinned ? (
                <LinDoIcons.PinFilled size={16.5} />
              ) : (
                <LinDoIcons.Pin size={16.5} />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              if (!isAuthorized) {
                onRequestGuestLogin("登录后收藏话题", "收藏后可在「我的 · 收藏」随时回看");
                return;
              }
              if (!summary) return;
              const usePostTarget = resolvedTopPostId > 0;
              const targetId = usePostTarget ? resolvedTopPostId : summary.id;
              const targetType: "Post" | "Topic" = usePostTarget ? "Post" : "Topic";
              if (!quickSilentBookmark) {
                setBookmarkModalTarget({
                  postId: targetId,
                  postNumber: 1,
                  bookmarkableType: targetType,
                  isTopicLevel: true,
                  isCurrentlyBookmarked: isTopTopicBookmarked,
                  existingBookmarkId: resolvedTopBookmarkId,
                  initialName: firstPost?.bookmarkName ?? detail?.bookmarkName ?? null,
                  initialReminderAt:
                    firstPost?.bookmarkReminderAt ?? detail?.bookmarkReminderAt ?? null,
                  postSnapshot: firstPost,
                });
                return;
              }
              try {
                if (isTopTopicBookmarked && !resolvedTopBookmarkId) {
                  await removeTopicBookmarks(summary.id);
                  if (firstPost) {
                    onAppendPosts(
                      [
                        {
                          ...firstPost,
                          bookmarked: false,
                          bookmarkId: null,
                          bookmarkName: null,
                          bookmarkReminderAt: null,
                        },
                      ],
                      "after"
                    );
                  }
                  onUpdateDetail?.((prev) => ({
                    ...prev,
                    bookmarked: false,
                    bookmarkId: null,
                    bookmarkName: null,
                    bookmarkReminderAt: null,
                  }));
                  setToastMsg("已移除书签");
                  return;
                }
                if (!usePostTarget) {
                  setBookmarkModalTarget({
                    postId: summary.id,
                    postNumber: 1,
                    bookmarkableType: "Topic",
                    isTopicLevel: true,
                    isCurrentlyBookmarked: isTopTopicBookmarked,
                    existingBookmarkId: resolvedTopBookmarkId,
                    initialName: detail?.bookmarkName ?? null,
                    initialReminderAt: detail?.bookmarkReminderAt ?? null,
                    postSnapshot: null,
                  });
                  return;
                }
                const nextId = await togglePostBookmark(resolvedTopPostId, resolvedTopBookmarkId);
                if (firstPost) {
                  onAppendPosts(
                    [
                      {
                        ...firstPost,
                        bookmarked: Boolean(nextId),
                        bookmarkId: nextId,
                        ...(nextId ? {} : { bookmarkName: null, bookmarkReminderAt: null }),
                      },
                    ],
                    "after"
                  );
                }
                onUpdateDetail?.((prev) => ({
                  ...prev,
                  bookmarked: Boolean(nextId),
                  bookmarkId: nextId,
                  ...(nextId ? {} : { bookmarkName: null, bookmarkReminderAt: null }),
                }));
                setToastMsg(nextId ? "已加入书签" : "已移除书签");
              } catch (e: any) {
                setToastMsg(e?.message || "操作未成功");
              }
            }}
            title={isTopTopicBookmarked ? "编辑主帖书签" : "收藏主帖"}
            className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
            style={{
              color: isTopTopicBookmarked ? "var(--brand-gold)" : "var(--ink-secondary)",
            }}
          >
            {isTopTopicBookmarked ? (
              <LinDoIcons.BookmarkFilled size={17.5} />
            ) : (
              <LinDoIcons.Bookmark size={17.5} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            title="更多操作"
            className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
            style={{
              color: moreMenuOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
            }}
          >
            <LinDoIcons.MoreHoriz size={18.5} />
          </button>
        </div>
      </header>

      {/* 极简后台安全确认细条（无背景色渲染、无多余解释文案、自然下推正文 32px） */}
      {cfAttentionNeeded && (readerRecoveryAction === "去验证" || showReaderVerifyEscape) && (
        <div
          className="lindo-no-drag flex h-[32px] shrink-0 items-center justify-between px-6"
          style={{
            backgroundColor: "var(--canvas)",
            borderBottom: "0.5px solid var(--hairline-soft)",
          }}
        >
          <div className="flex items-center gap-1.5">
            <LinDoIcons.ShieldCheck size={14} style={{ color: "var(--brand-gold)" }} />
            <span className="text-[12.2px] font-normal" style={{ color: "var(--ink-secondary)" }}>
              连接需安全确认
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onTriggerVerify}
              className="inline-flex items-center gap-0.5 text-[12px] font-medium hover:opacity-85 cursor-pointer"
              style={{ color: "var(--brand-gold)" }}
            >
              <span>去验证</span>
              <span className="text-[13px] leading-none">›</span>
            </button>
            <button
              type="button"
              onClick={() => {
                markManualRetryIntent();
                onRefresh();
              }}
              aria-label="直接刷新重试"
              title="直接刷新重试（误判时无需验证）"
              className="inline-flex items-center gap-1 text-[12px] font-medium hover:opacity-85 cursor-pointer"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.Refresh size={12} />
              <span>刷新</span>
            </button>
            {onDismissCfAttention && (
              <button
                type="button"
                onClick={onDismissCfAttention}
                className="flex h-5 w-5 items-center justify-center rounded hover:opacity-80 cursor-pointer"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <LinDoIcons.Close size={11.5} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 帖内查找悬浮条 (⌘F) */}
      {findOpen && (
        <InTopicFindBar
          containerRef={scrollContainerRef}
          onClose={() => setFindOpen(false)}
        />
      )}

      {/* 长文目录大纲悬浮面板 */}
      {tocOpen && post1Headings.length >= 3 && (
        <TopicTocPopover
          headings={post1Headings}
          onSelect={(item) => {
            const container = scrollContainerRef.current;
            if (!container) return;
            const post1El = container.querySelector<HTMLElement>('[data-floor="1"] .lindo-cooked');
            if (!post1El) return;
            let targetHeading: HTMLElement | null = null;
            if (item.id) {
              const esc =
                typeof CSS !== "undefined" && typeof CSS.escape === "function"
                  ? CSS.escape(item.id)
                  : item.id;
              targetHeading = post1El.querySelector<HTMLElement>(`#${esc}`);
            }
            if (!targetHeading) {
              const all = Array.from(post1El.querySelectorAll<HTMLElement>("h1, h2, h3")).filter(
                (el) => !el.closest("aside.quote, aside.onebox")
              );
              targetHeading = all[item.index] ?? null;
            }
            targetHeading?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          onClose={() => setTocOpen(false)}
        />
      )}

      {/* 右上角紧贴弹出的 AI 话题总结浮层（无论在第 1 楼还是第 1280 楼均可即点即看，无 header 分割线） */}
      {aiSummaryOpen && (
        <div
          data-ai-summary-popover="1"
          className="lindo-no-drag lindo-selectable absolute right-5 top-[52px] z-30 flex w-[388px] max-w-[calc(100%-32px)] flex-col rounded-2xl p-4 shadow-2xl select-text"
          style={{
            backgroundColor: "var(--card-surface)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <div
              className="flex items-center gap-1.5 text-[13px] font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              <LinDoIcons.Sparkles size={14} style={{ color: "var(--brand-gold)" }} />
              <span>AI 话题总结</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="重新获取总结"
                disabled={aiSummaryLoading}
                onClick={async () => {
                  setAiSummaryLoading(true);
                  try {
                    const txt = await fetchTopicAiSummary(summary.id);
                    setAiSummaryText(txt);
                  } catch (e: any) {
                    setAiSummaryText(e?.message || "总结暂时不可用");
                  } finally {
                    setAiSummaryLoading(false);
                  }
                }}
                className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <SmoothRefreshIcon spinning={aiSummaryLoading} size={13} />
              </button>
              <button
                type="button"
                onClick={() => setAiSummaryOpen(false)}
                className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <LinDoIcons.Close size={13.5} />
              </button>
            </div>
          </div>
          <div
            className="lindo-scroll max-h-[min(360px,62vh)] overflow-y-auto text-[13.2px] leading-[1.68] whitespace-pre-wrap"
            style={{ color: aiSummaryLoading ? "var(--ink-secondary)" : "var(--ink-body)" }}
          >
            {aiSummaryLoading ? "正在生成话题摘要…" : aiSummaryText || "暂无可用总结"}
          </div>
        </div>
      )}

      {/* 二级更多操作条（no-scrollbar 绝无水平黑滚动槽！） */}
      {moreMenuOpen && (
        <div
          className="lindo-hairline-b no-scrollbar shrink-0 overflow-x-auto text-[12.2px] font-medium"
          style={{ backgroundColor: "var(--subtle-surface)" }}
        >
          <div
            className="lindo-reader-header-track flex items-center gap-3 px-4 py-2"
            style={{ maxWidth: "940px" }}
          >
          {canQuickEditMainPost && (
            <button
              type="button"
              disabled={loadingOpEdit}
              onClick={() => {
                setMoreMenuOpen(false);
                void handleQuickEditMainPost();
              }}
              className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 disabled:opacity-60"
              style={{ color: "var(--brand-gold)" }}
            >
              <LinDoIcons.Edit size={14} />
              <span>{loadingOpEdit ? "加载主贴…" : "编辑主贴"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              onToggleOnlyOp();
            }}
            className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
            style={{ color: onlyOpFilter ? "var(--brand-gold)" : "var(--ink-primary)" }}
          >
            <LinDoIcons.User size={14} />
            <span>{onlyOpFilter ? "查看全部楼层" : "只看楼主"}</span>
          </button>

          {/* 4 级通知订阅状态切换 */}
          <div className="relative flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => {
                if (!isAuthorized) {
                  setMoreMenuOpen(false);
                  onRequestGuestLogin(
                    "登录后设置话题订阅状态",
                    "跟踪或关注话题可第一时间收到新回复通知"
                  );
                  return;
                }
                setNotifMenuOpen((v) => !v);
              }}
              className="lindo-interactive flex items-center gap-1.5 rounded-md px-2 py-1"
              style={{
                color:
                  (detail?.notificationLevel ?? 1) >= 2
                    ? "var(--brand-gold)"
                    : "var(--ink-primary)",
              }}
            >
              <LinDoIcons.Bell size={14} />
              <span>订阅：{currentNotifLabel}</span>
              <LinDoIcons.ChevronDown size={11.5} />
            </button>
          </div>

          {notifMenuOpen && detail && (
            <div className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5" style={{ backgroundColor: "var(--card-surface)" }}>
              {NOTIFICATION_LEVELS.map((nl) => {
                const active = detail.notificationLevel === nl.level;
                return (
                  <button
                    key={nl.level}
                    type="button"
                    title={nl.desc}
                    onClick={async () => {
                      setNotifMenuOpen(false);
                      try {
                        await setTopicNotificationLevel(detail.id, nl.level);
                        setToastMsg(`已切换为「${nl.label}」`);
                        onRefresh();
                      } catch (e: any) {
                        setToastMsg(e?.message || "更新失败");
                      }
                    }}
                    className="rounded-full px-2 py-0.5 text-[11.5px] cursor-pointer"
                    style={{
                      backgroundColor: active ? "var(--active-chip-bg)" : "transparent",
                      color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    {nl.label}
                  </button>
                );
              })}
            </div>
          )}

          {detail?.archetype === "private_message" && isAuthorized && (
            <button
              type="button"
              onClick={async () => {
                setMoreMenuOpen(false);
                const nextArchived = !detail.archived;
                try {
                  await archivePrivateMessage(detail.id, nextArchived);
                  setToastMsg(nextArchived ? "私信已归档" : "已移回收件箱");
                  onPmArchiveChanged?.();
                  onRefresh();
                } catch (e: any) {
                  if (!(e instanceof SiteError && e.isVerification)) {
                    setToastMsg(e?.message || "操作失败");
                  }
                }
              }}
              className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
              style={{ color: "var(--ink-primary)" }}
            >
              {detail.archived ? <LinDoIcons.Inbox size={16} /> : <LinDoIcons.Archive size={16} />}
              <span>{detail.archived ? "移回收件箱" : "归档私信"}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="reader-more-immersive-btn"
            aria-pressed={immersiveMode}
            onClick={(e) => {
              const next = !immersiveMode;
              setImmersiveMode(next);
              setMoreMenuOpen(false);
              if (!next) {
                setImmersivePopoverOpen(false);
              } else {
                openImmersiveTypographyPopover(e.currentTarget);
              }
            }}
            className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
            style={{ color: immersiveMode ? "var(--brand-gold)" : "var(--ink-primary)" }}
          >
            <LinDoIcons.BookOpen size={14} />
            <span>{immersiveMode ? "退出沉浸阅读" : "沉浸阅读"}</span>
          </button>

          <button
            type="button"
            data-testid="reader-more-export-btn"
            onClick={() => {
              setMoreMenuOpen(false);
              setExportModalOpen(true);
            }}
            className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
            style={{ color: "var(--ink-primary)" }}
          >
            <LinDoIcons.Download size={14} />
            <span>导出帖子</span>
          </button>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(`https://linux.do/t/topic/${summary.id}`);
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1800);
            }}
            className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
            style={{ color: copiedLink ? "var(--brand-gold)" : "var(--ink-primary)" }}
          >
            {copiedLink ? <LinDoIcons.Check size={14} /> : <LinDoIcons.Link size={14} />}
            <span>{copiedLink ? "已复制链接" : "复制链接"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              openUrl(`https://linux.do/t/topic/${summary.id}`);
            }}
            className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
            style={{ color: "var(--ink-primary)" }}
          >
            <LinDoIcons.ExternalLink size={14} />
            <span>浏览器打开</span>
          </button>

          {onToggleFeedCollapse && (
            <button
              type="button"
              onClick={() => {
                setMoreMenuOpen(false);
                onToggleFeedCollapse();
              }}
              title={feedCollapsed ? `展开左侧列表 (${modKey}→)` : `收起左侧列表，居中阅读 (${modKey}←)`}
              className="lindo-interactive flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
              style={{ color: feedCollapsed ? "var(--brand-gold)" : "var(--ink-primary)" }}
            >
              {feedCollapsed ? (
                <LinDoIcons.PanelLeftOpen size={14} />
              ) : (
                <LinDoIcons.PanelLeftClose size={14} />
              )}
              <span>{feedCollapsed ? "展开左侧栏" : "收起左侧栏"}</span>
            </button>
          )}
          </div>
        </div>
      )}
    </div>
  );

  const immersiveMainStyle: React.CSSProperties = immersiveMode
    ? resolveImmersivePaperVariables(
        effectiveReaderPaperMode,
        effectiveReaderFontFamily,
        effectiveReaderFontStep
      )
    : { backgroundColor: "var(--canvas)" };

  const readerTrackMaxWidth = immersiveMode
    ? resolveImmersiveTrackMaxWidth(effectiveReaderWidthMode)
    : "900px";

  const effectiveWideReader =
    isWideReader ?? (typeof window !== "undefined" ? window.innerWidth >= 860 : true);

  const firstReplyFloor =
    detail?.posts.find((p) => p.postNumber > 1 && !p.isDeletedTombstone)?.postNumber ?? 2;

  const showJumpToCommentsPill = Boolean(
    returnFloor === null &&
      (currentVisibleFloor === 1 ||
        ((scrollContainerRef.current?.scrollTop ?? 0) <= 24 &&
          detail?.posts[0]?.postNumber === 1)) &&
      !isLoading &&
      !errorMessage &&
      detail &&
      (detail.posts.length >= 2 || (!onlyOpFilter && !summaryFilter && postCount >= 2))
  );

  return (
    <main
      data-immersive-reader={immersiveMode ? "true" : "false"}
      data-reader-paper={immersiveMode ? effectiveReaderPaperMode : undefined}
      data-reader-font={immersiveMode ? effectiveReaderFontFamily : undefined}
      data-reader-width={immersiveMode ? effectiveReaderWidthMode : undefined}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
      style={immersiveMainStyle}
    >
      <div
        ref={scrollContainerRef}
        className="lindo-scroll lindo-reader-scroll relative flex-1 min-h-0"
        style={{ scrollPaddingTop: header.height }}
      >
        {topBar}
        <div
          data-testid="reader-content-track"
          className="isolate mx-auto w-full px-5"
          style={{ maxWidth: readerTrackMaxWidth }}
        >
        {/* 话题大标题与元数据区 */}
        <div
          className="pt-3.5 pb-3"
          style={{ borderBottom: "0.5px solid var(--hairline)" }}
        >
          <h1
            ref={headlineRef}
            className="lindo-selectable lindo-topic-headline select-text text-[21px] font-semibold leading-[1.38]"
            style={{ color: "var(--ink-primary)" }}
          >
            {((detail?.closed ?? summary.closed) || (detail?.archived ?? summary.archived)) && (
              <LinDoIcons.Lock
                size={15.5}
                className="mr-1.5 inline-block align-[-2px]"
                style={{ color: "var(--ink-tertiary)" }}
              />
            )}
            {topicTitle}
          </h1>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {(detail?.categoryName || summary.categoryName) &&
                (onSelectCategory && (detail?.categoryId || summary.categoryId) ? (
                  <button
                    type="button"
                    onClick={() => onSelectCategory(detail?.categoryId ?? summary.categoryId)}
                    title={`浏览「${detail?.categoryName || summary.categoryName}」版块`}
                    className="inline-flex items-center hover:opacity-80 transition-opacity cursor-pointer"
                  >
                    <LinDoCategoryBadge
                      name={detail?.categoryName || summary.categoryName}
                      fallbackColor={catVis.dotColor}
                      iconSize={12.5}
                      className="mr-0.5 text-[12.2px]"
                    />
                  </button>
                ) : (
                  <LinDoCategoryBadge
                    name={detail?.categoryName || summary.categoryName}
                    fallbackColor={catVis.dotColor}
                    iconSize={12.5}
                    className="mr-0.5 text-[12.2px]"
                  />
                ))}
              {(detail?.tags ?? summary.tags).map((tg) =>
                onSelectTag ? (
                  <button
                    key={tg}
                    type="button"
                    onClick={() => onSelectTag(tg)}
                    title={`筛选标签 #${tg}`}
                    className="inline-flex items-center hover:opacity-80 transition-opacity cursor-pointer"
                  >
                    <LinDoTopicTagChip tag={tg} />
                  </button>
                ) : (
                  <LinDoTopicTagChip key={tg} tag={tg} />
                )
              )}
            </div>

            <div
              className="flex shrink-0 items-center gap-1.5 text-[12px] tabular-nums"
              style={{ color: "var(--ink-tertiary)" }}
            >
              <span>{formatCompactCount(detail?.views ?? summary.views)} 次浏览</span>
              <span>·</span>
              <span>{Math.max(0, postCount - 1)} 条回复</span>
              {(detail?.likeCount ?? summary.likeCount) > 0 && (
                <>
                  <span>·</span>
                  <span>{formatCompactCount(detail?.likeCount ?? summary.likeCount)} 次赞</span>
                </>
              )}
            </div>
          </div>

          {detail?.archetype === "private_message" && (
            <PmParticipantsBar
              topicId={detail.id}
              participants={detail.allowedUsers ?? []}
              currentUsername={currentUser?.username}
              canInvite={Boolean(detail.canInviteTo && isAuthorized)}
              canRemove={Boolean(detail.canRemoveAllowedUsers && isAuthorized)}
              onInspectUser={onInspectUser}
              onChanged={() => void onRefresh({ inPlace: true })}
              onNotice={(msg) => setToastMsg(msg)}
            />
          )}
        </div>

        {/* 加载态 / 错误态 / 楼层流 */}
        {isLoading && (!detail || detail.posts.length === 0) ? (
          <div className="space-y-6 py-6">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="lindo-shimmer h-9 w-9 rounded-full" />
                  <div className="lindo-shimmer h-4 w-32 rounded" />
                </div>
                <div className="lindo-shimmer h-4 w-full rounded" />
                <div className="lindo-shimmer h-4 w-4/5 rounded" />
              </div>
            ))}
          </div>
        ) : errorMessage && (!detail || detail.posts.length === 0) ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <MascotIllustration pose="retry" sizePx={58} className="mb-3" />
            <p className="text-[13.5px]" style={{ color: "var(--ink-secondary)" }}>
              {readerWait.hint ?? errorMessage}
            </p>
            {showReaderVerifyEscape || readerRecoveryAction === "去验证" ? (
              <div className="mt-3.5 flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onTriggerVerify}
                  className="rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  去验证
                </button>
                <button
                  type="button"
                  onClick={() => {
                    markManualRetryIntent();
                    onRefresh();
                  }}
                  title="直接刷新重试（误判时无需验证）"
                  className="inline-flex items-center gap-1 rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    color: "var(--ink-primary)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <LinDoIcons.Refresh size={12.5} />
                  <span>重试</span>
                </button>
              </div>
            ) : (
              <button
                disabled={readerWait.seconds > 0}
                type="button"
                onClick={() => {
                  if (readerRecoveryAction) {
                    onTriggerVerify();
                  } else if (!isAuthorized && errorMessage.includes("登录")) {
                    onRequestGuestLogin(
                      "该话题需要登录后查看",
                      "登录 LINUX DO 账号后即可访问专属或受限话题"
                    );
                  } else {
                    markManualRetryIntent();
                    onRefresh();
                  }
                }}
                className="mt-3.5 rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--publish-btn-bg)",
                  color: "var(--publish-btn-fg)",
                }}
              >
                {readerRecoveryAction ?? (!isAuthorized && errorMessage.includes("登录") ? "去登录" : "重试")}
              </button>
            )}
          </div>
        ) : (
          <div>
            {missingEarlierIds.length > 0 && (
              <LazyReaderLoad key={`earlier-${detail?.id}-${targetJumpNonce}-${summaryFilter}-${missingEarlierIds.join(",")}`}
                label="更早楼层" onScrollUp load={handleLoadEarlier} />
            )}

            {detail?.posts.map((post, postIdx) => {
              const middleGapIds = middleGaps.get(post.id) ?? [];
              const middleGapKey = `${detail.id}_${middleGapIds[0]}_${middleGapIds[middleGapIds.length - 1]}`;
              const middleGapBanner =
                middleGapIds.length > 0 ? (
                  <LazyReaderLoad key={middleGapKey} label="中间楼层" load={async (marker, isCurrent) => {
                    const waitDeadline = performance.now() + 1200;
                    while (
                      (pendingScrollRef.current !== null || jumpSettlingUntilRef.current > performance.now()) &&
                      performance.now() < waitDeadline
                    ) {
                      const remaining = Math.max(
                        40,
                        Math.min(
                          200,
                          jumpSettlingUntilRef.current > performance.now()
                            ? jumpSettlingUntilRef.current - performance.now()
                            : 80
                        )
                      );
                      await new Promise((r) => setTimeout(r, remaining));
                      if (!isCurrent()) return;
                    }
                    const rootNow = scrollContainerRef.current;
                    if (rootNow && rootNow.clientHeight > 0) {
                      const bounds = rootNow.getBoundingClientRect();
                      const markerRect = marker.getBoundingClientRect();
                      if (markerRect.top >= bounds.bottom + 160 || markerRect.bottom <= bounds.top - 160) {
                        return false;
                      }
                    }
                    const jumpAtLoad = jumpSequence.current;
                    const computeFromBelow = () => {
                      const root = scrollContainerRef.current;
                      const rootRect = root?.getBoundingClientRect();
                      const lower = root?.querySelector<HTMLElement>(`[data-floor="${post.postNumber}"]`) ?? null;
                      const activeAnchorFloor =
                        pendingScrollRef.current?.floor ??
                        (jumpSettlingUntilRef.current > performance.now()
                          ? (activeJumpTargetFloorRef.current ?? visibleFloorRef.current)
                          : visibleFloorRef.current);
                      return {
                        root,
                        lower,
                        fromBelow: shouldAnchorMiddleGapFromBelow({
                          markerTop: marker.getBoundingClientRect().top,
                          rootTop: rootRect?.top ?? 0,
                          headerHeight: headerHeightRef.current,
                          lowerFloorNumber: post.postNumber,
                          activeAnchorFloor,
                        }),
                      };
                    };
                    const initialPos = computeFromBelow();
                    const batch = initialPos.fromBelow ? middleGapIds.slice(-20) : middleGapIds.slice(0, 20);
                    const loaded = await fetchPostsByIds(detail.id, batch, knownAuthorBadges,
                      Math.max(detail.lastReadPostNumber ?? 0, confirmedReadFloor) || null);
                    if (!isCurrent()) return;
                    const returned = new Set(loaded.map(p => p.id));
                    const omitted = batch.filter(id => !returned.has(id));
                    if (omitted.length) setUnavailableGapPosts(prev => new Set([...prev, ...omitted]));
                    if (loaded.length) {
                      const afterPos = computeFromBelow();
                      if (
                        jumpAtLoad === jumpSequence.current &&
                        pendingScrollRef.current === null &&
                        afterPos.lower &&
                        afterPos.root &&
                        (initialPos.fromBelow || afterPos.fromBelow)
                      ) {
                        gapAnchor.current = {
                          topic: detail.id,
                          floor: post.postNumber,
                          top: afterPos.lower.getBoundingClientRect().top,
                        };
                      }
                      onAppendPosts(loaded, "after");
                    }
                  }} />
                ) : null;

              if (post.isDeletedTombstone) {
                return (
                  <React.Fragment key={post.id}>
                    {middleGapBanner}
                    <div
                      data-floor={post.postNumber}
                      className="flex items-center justify-between gap-3 py-2 text-[12.2px]"
                      style={{
                        color: "var(--ink-tertiary)",
                        borderBottom: "0.5px solid var(--hairline-soft)",
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <AvatarWithFlair
                          username={post.username}
                          avatarTemplate={post.avatarTemplate}
                          sizePx={20}
                        />
                        <span className="truncate font-medium">
                          {post.displayName || post.username}
                        </span>
                        <span>（帖子已被作者删除）</span>
                      </div>
                      <span className="shrink-0 tabular-nums">
                        {formatPostTime(post.createdAt, showExactPostTime)} · #{post.postNumber}
                      </span>
                    </div>
                  </React.Fragment>
                );
              }

              if (post.isSmallAction) {
                const actCode = (post.actionCode || "").toLowerCase();
                const smallIcon = actCode.includes("close") || actCode.includes("open") ? (
                  <LinDoIcons.Lock size={13} />
                ) : actCode.includes("pin") || actCode.includes("banner") ? (
                  <LinDoIcons.Pin size={13} />
                ) : actCode.includes("archive") ? (
                  <LinDoIcons.Archive size={13} />
                ) : (
                  <LinDoIcons.Bell size={13} />
                );
                return (
                  <React.Fragment key={post.id}>
                    {middleGapBanner}
                    <div
                      data-floor={post.postNumber}
                      className="my-0.5 flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-[12.2px]"
                      style={{
                        backgroundColor: "color-mix(in srgb, var(--subtle-surface) 45%, transparent)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span style={{ color: "var(--ink-tertiary)" }}>{smallIcon}</span>
                        <AvatarWithFlair
                          username={post.username}
                          avatarTemplate={post.avatarTemplate}
                          sizePx={20}
                        />
                        <button
                          type="button"
                          onClick={() => onInspectUser(post.username)}
                          className="shrink-0 font-semibold hover:underline cursor-pointer"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {post.displayName || post.username}
                        </button>
                        <span
                          className="lindo-cooked truncate"
                          dangerouslySetInnerHTML={{
                            __html: prepareCookedHtmlCached(post.cookedHtml || post.actionCode || ""),
                          }}
                        />
                      </div>
                      <span
                        className="shrink-0 text-[11.5px] tabular-nums"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {formatPostTime(post.createdAt, showExactPostTime)}
                      </span>
                    </div>
                  </React.Fragment>
                );
              }

              const isOp = post.username.toLowerCase() === detail.opUsername.toLowerCase();
              const hasPolls = Boolean(post.polls && post.polls.length > 0);
              const holoTitle = isHolographicTitle(post.userTitle);
              const isMerchantGroup = post.primaryGroupName === "g-merchant";
              const showDistinctHandle =
                Boolean(post.displayName) &&
                post.displayName.trim().toLowerCase() !== post.username.trim().toLowerCase();
              const firstTimeBadges = (post.badgesGranted ?? []).filter(
                (b) => b.isFirstTimeGrant !== false
              );
              const hasSubMetaRow =
                showDistinctHandle ||
                Boolean(post.userTitle) ||
                Boolean(post.iosDeviceName) ||
                firstTimeBadges.length > 0 ||
                Boolean(post.isTodayBirthday) ||
                Boolean(post.isTodayCakeday);
              const canDeleteThisFloor =
                post.postNumber > 1 &&
                (post.canDelete ||
                  Boolean(
                    currentUser &&
                      post.username.toLowerCase() === currentUser.username.toLowerCase() &&
                      post.canDelete
                  ));
              const localChildReplies = directChildRepliesByFloor.get(post.postNumber) ?? [];
              const includeRemoteReplies = !onlyOpFilter && !summaryFilter;
              const forcedInlineReply =
                !flatPostStreamLayout &&
                includeRemoteReplies &&
                targetInlineReply &&
                detail &&
                targetInlineReply.topicId === detail.id &&
                targetInlineReply.parentPostId === post.id &&
                targetInlineReply.nonce !== lastHandledInlineJumpNonceRef.current
                  ? targetInlineReply.replyPost
                  : null;
              const repliesOpen = flatPostStreamLayout
                ? Boolean(replyExpansion[post.id])
                : forcedInlineReply
                  ? true
                  : (replyExpansion[post.id] ?? expandFloorRepliesByDefault);
              const remoteReplies = includeRemoteReplies
                ? forcedInlineReply
                  ? mergeInlineReplies(expandedRepliesMap[post.id] ?? [], [forcedInlineReply])
                  : expandedRepliesMap[post.id]
                : undefined;
              const inlineReplies = repliesOpen ? mergeInlineReplies(localChildReplies, remoteReplies) : [];
              const effectiveReplyCount = includeRemoteReplies
                ? Math.max(post.replyCount, localChildReplies.length, inlineReplies.length)
                : Math.max(localChildReplies.length, inlineReplies.length);
              const targetReplyFloor =
                post.replyToPostNumber && post.replyToPostNumber > 0 ? post.replyToPostNumber : null;
              const prevVisiblePost = postIdx > 0 ? detail?.posts[postIdx - 1] : undefined;
              const prevHasMiddleGap = Boolean(
                prevVisiblePost && (middleGaps.get(prevVisiblePost.id)?.length ?? 0) > 0
              );
              const isCompactAdjacentReplyHint = Boolean(
                compactAdjacentReplyQuote &&
                  targetReplyFloor &&
                  prevVisiblePost &&
                  prevVisiblePost.postNumber === targetReplyFloor &&
                  !prevVisiblePost.isDeletedTombstone &&
                  !prevVisiblePost.isSmallAction &&
                  !prevHasMiddleGap
              );
              const repliedPost = targetReplyFloor ? postsByFloor.get(targetReplyFloor) : undefined;
              const selfPreviewMeta = targetReplyFloor
                ? extractPostReplyPreview(post.id, post.cookedHtml)
                : null;
              const alreadyQuotedSameFloor = Boolean(
                targetReplyFloor &&
                  selfPreviewMeta?.leadingQuotedFloor === targetReplyFloor &&
                  (!selfPreviewMeta.leadingQuotedTopicId ||
                    selfPreviewMeta.leadingQuotedTopicId === summary.id)
              );
              const parentPreviewMeta = repliedPost
                ? extractPostReplyPreview(repliedPost.id, repliedPost.cookedHtml)
                : null;
              const parentText = parentPreviewMeta?.firstImageUrl && parentPreviewMeta.snippet === "[图片]"
                ? "" : parentPreviewMeta?.snippet;
              const isParentPreviewLoading = Boolean(
                targetReplyFloor && !repliedPost && loadingParentFloors.has(targetReplyFloor)
              );
              const targetReplyUsername =
                repliedPost?.username || post.replyToUsername || "";
              const targetReplyDisplayName =
                repliedPost?.displayName?.trim() ||
                post.replyToDisplayName?.trim() ||
                targetReplyUsername;
              const targetReplyAvatar =
                repliedPost?.avatarTemplate || post.replyToAvatarTemplate || "";
              const targetReplyIsOp = Boolean(
                targetReplyUsername &&
                  detail.opUsername &&
                  targetReplyUsername.toLowerCase() === detail.opUsername.toLowerCase()
              );
              const isOwnPost = isPostOwnedByCurrentUser(post, currentUser);
              const myBoost = currentUser?.username
                ? post.boosts.find(
                    (b) => b.username.toLowerCase() === currentUser.username.toLowerCase()
                  )
                : undefined;
              const isTopicArchived = Boolean(detail?.archived ?? summary.archived);
              const isReactionBlocked = isPostReactionBlocked({
                post,
                currentUser,
                topicArchived: isTopicArchived,
              });
              const canComposeBoost =
                !immersiveMode &&
                canShowPostBoostAction({
                  isAuthorized,
                  isOwnPost,
                  isDeletedTombstone: post.isDeletedTombstone,
                  isSmallAction: post.isSmallAction,
                  topicArchived: isTopicArchived,
                  canBoost: post.canBoost,
                  hasMyBoost: Boolean(myBoost),
                });

              const isReplyFloor = post.postNumber > 1;
              const isLastRenderedPost = postIdx === (detail?.posts.length ?? 1) - 1;

              const authorAvatarButton = (
                <button
                  type="button"
                  onClick={() => onInspectUser(post.username)}
                  className="lindo-immersive-avatar mt-0.5 shrink-0 cursor-pointer transition-opacity hover:opacity-85"
                >
                  <AvatarWithFlair
                    username={post.username}
                    avatarTemplate={post.avatarTemplate}
                    animatedAvatar={post.animatedAvatar}
                    primaryGroupName={post.primaryGroupName}
                    flair={post.flair}
                    sizePx={isReplyFloor ? 34 : 38}
                  />
                </button>
              );

              const exactTime = showExactPostTime && post.createdAt;
              const authorHeaderMeta = (
                <>
                  {/* 第一行：昵称 + 管理盾牌 + 作者荣誉徽章 + 状态 Emoji + 楼主 + 最佳解答 | 右侧楼层时间 */}
                  <div className={exactTime ? "flex flex-wrap items-center gap-x-2 gap-y-0.5" : "flex items-center justify-between gap-2"}>
                    <div className={`flex min-w-0 flex-wrap items-center gap-1.5${exactTime ? " grow basis-[6rem]" : ""}`}>
                      <button
                        type="button"
                        onClick={() => onInspectUser(post.username)}
                        className="truncate text-[13.8px] font-semibold leading-snug hover:underline cursor-pointer"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {post.displayName || post.username}
                      </button>

                      {(post.isAdmin || post.isModerator || post.isGroupModerator) && (
                        <span title={post.isAdmin ? "管理员" : "版主"}>
                          <LinDoIcons.FaShieldHalved
                            size={12.5}
                            style={{
                              color:
                                post.isAdmin || post.isModerator
                                  ? "var(--brand-gold)"
                                  : "var(--ink-secondary)",
                            }}
                          />
                        </span>
                      )}

                      {(post.authorBadges ?? []).map((ab) => (
                        <OfficialBadgeIcon
                          key={`ab_${post.id}_${ab.id}`}
                          badge={ab}
                          size={13}
                          title={`${ab.name}（点击查看徽章详情）`}
                          onClick={() => onInspectBadge?.(ab)}
                        />
                      ))}

                      {post.userStatus?.emoji && (
                        <button
                          type="button"
                          title={post.userStatus.description || "查看个人状态"}
                          onClick={() =>
                            setExpandedStatusPostId((prev) =>
                              prev === post.id ? null : post.id
                            )
                          }
                          className="lindo-interactive inline-flex items-center rounded px-0.5 leading-none cursor-pointer"
                        >
                          <StatusEmojiIcon emoji={post.userStatus.emoji} size={13.5} />
                        </button>
                      )}

                      {isOp && (
                        <span
                          className="rounded px-1.5 py-[0.5px] text-[10.5px] font-semibold"
                          style={{
                            backgroundColor: "var(--active-chip-bg)",
                            color: "var(--brand-gold)",
                          }}
                        >
                          楼主
                        </span>
                      )}

                      {post.acceptedAnswer && (
                        <span
                          className="inline-flex items-center gap-1 text-[11.5px] font-semibold leading-none"
                          style={{ color: "var(--solved-fg)" }}
                        >
                          <LinDoIcons.CheckCircleFilled size={11.5} />
                          <span>最佳解答</span>
                        </span>
                      )}
                    </div>

                    <div
                      className="ml-auto flex max-w-full shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      {isAuthorized &&
                        post.isRead === false &&
                        post.postNumber > baselineReadFloor && (
                          <span
                            title="未读新楼层"
                            className="h-[5px] w-[5px] rounded-full pointer-events-none"
                            style={{
                              backgroundColor:
                                "color-mix(in srgb, var(--brand-gold) 76%, var(--ink-secondary))",
                              opacity:
                                locallyViewedFloors.has(post.postNumber) ||
                                post.postNumber <= confirmedReadFloor
                                  ? 0
                                  : 0.58,
                              transition: "opacity 2600ms cubic-bezier(0.42, 0, 0.2, 1)",
                            }}
                          />
                        )}
                      {(post.version ?? 1) > 1 && post.canViewEditHistory !== false && (
                        <button
                          type="button"
                          onClick={() =>
                            setRevisionModal({ postId: post.id, postNumber: post.postNumber })
                          }
                          title={`查看编辑历史（已编辑 ${(post.version ?? 2) - 1} 次）`}
                          className="lindo-interactive inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <LinDoIcons.Edit size={11} />
                          <span>{(post.version ?? 2) - 1}</span>
                        </button>
                      )}
                      {exactTime ? (
                        <ExactFloorTime floor={post.postNumber} iso={exactTime} />
                      ) : (
                        <>
                          <span>{formatPostTime(post.createdAt, false)}</span>
                          <span>#{post.postNumber}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 第二行：@handle + 社区头衔 +  Apple 设备机型 + 本楼首次解锁徽章 + 生辰/纪念日 */}
                  {hasSubMetaRow && (
                    <div className="lindo-immersive-soft-meta mt-[1px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-tight">
                      {showDistinctHandle && (
                        <span
                          className="truncate"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          @{post.username}
                        </span>
                      )}

                      {post.userTitle && (
                        <span
                          className={`text-[11.5px] ${
                            holoTitle ? "lindo-title-holo" : "font-medium"
                          }`}
                          style={
                            holoTitle
                              ? undefined
                              : {
                                  color: isMerchantGroup
                                    ? "#F5BF03"
                                    : "var(--ink-secondary)",
                                }
                          }
                        >
                          {post.userTitle}
                        </span>
                      )}

                      {post.iosDeviceName && (
                        <span
                          title={`发自 ${post.iosDeviceName}`}
                          className="inline-flex items-center gap-0.5 font-medium"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {(showDistinctHandle || post.userTitle) && (
                            <span className="mr-0.5 opacity-60">·</span>
                          )}
                          <LinDoIcons.AppleLogo size={12} className="shrink-0" />
                          <span>{post.iosDeviceName}</span>
                        </span>
                      )}

                      {firstTimeBadges.map((gb) => (
                        <button
                          key={`gb_${post.id}_${gb.id}`}
                          type="button"
                          title={`首次获得徽章：${gb.name}`}
                          onClick={() => onInspectBadge?.(gb)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-[1px] text-[10.8px] font-medium transition-opacity hover:opacity-85 cursor-pointer"
                          style={{
                            backgroundColor: "var(--subtle-surface)",
                            border: "0.5px solid var(--hairline)",
                            color: "var(--ink-primary)",
                          }}
                        >
                          <OfficialBadgeIcon badge={gb} size={12} />
                          <span>{gb.name}</span>
                        </button>
                      ))}

                      {post.isTodayBirthday && (
                        <span title="今天是作者生日！" className="text-[11.5px]">
                          🎂
                        </span>
                      )}
                      {post.isTodayCakeday && (
                        <span title="今天是作者入站纪念日！" className="text-[11.5px]">
                          🍰
                        </span>
                      )}
                    </div>
                  )}

                  {expandedStatusPostId === post.id && post.userStatus?.description && (
                    <div
                      className="mt-1 inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[11.5px]"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <StatusEmojiIcon emoji={post.userStatus.emoji} size={13} />
                      <span>{post.userStatus.description}</span>
                    </div>
                  )}
                </>
              );

              const isFlatParentExpanded = Boolean(
                flatPostStreamLayout && targetReplyFloor && expandedParentByPostId[post.id]
              );

              const floorContentBody = (
                <>
                  {/* 回复目标楼层上下文预览卡片（平铺模式下点击原地向上展开/收起原楼卡片，绝不强跳滚动条；常规模式下紧邻精简或点击跳转） */}
                  {flatPostStreamLayout && targetReplyFloor ? (
                    <>
                      <div className="mt-1">
                        <button
                          type="button"
                          data-testid={`flat-parent-toggle-${post.postNumber}`}
                          aria-expanded={isFlatParentExpanded}
                          onClick={() => handleToggleFlatParentPreview(post.id, targetReplyFloor)}
                          title={
                            isFlatParentExpanded
                              ? `收起 #${targetReplyFloor} 楼内容`
                              : `原地查看 #${targetReplyFloor} 楼内容`
                          }
                          className="lindo-interactive inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11.8px] cursor-pointer"
                          style={{
                            backgroundColor: isFlatParentExpanded
                              ? "var(--active-chip-bg)"
                              : "color-mix(in srgb, var(--subtle-surface) 75%, transparent)",
                            border: "0.5px solid var(--hairline)",
                            color: isFlatParentExpanded
                              ? "var(--active-chip-text)"
                              : "var(--ink-secondary)",
                          }}
                        >
                          <span aria-hidden="true" className="shrink-0 opacity-85">
                            ↩
                          </span>
                          <span className="truncate font-medium">
                            @{targetReplyUsername || targetReplyDisplayName || "原楼"}
                          </span>
                          <span className="shrink-0 tabular-nums opacity-80">
                            #{targetReplyFloor}
                          </span>
                          {isFlatParentExpanded ? (
                            <LinDoIcons.ChevronUp size={11} className="shrink-0" />
                          ) : (
                            <LinDoIcons.ChevronDown size={11} className="shrink-0" />
                          )}
                        </button>
                      </div>
                      {isFlatParentExpanded && (
                        <InlineParentFloorCard
                          targetFloor={targetReplyFloor}
                          parentPost={repliedPost}
                          fallbackUsername={targetReplyUsername}
                          fallbackDisplayName={targetReplyDisplayName}
                          fallbackAvatarTemplate={targetReplyAvatar}
                          isOp={targetReplyIsOp}
                          isLoading={isParentPreviewLoading}
                          showExactPostTime={showExactPostTime}
                          currentTopicId={summary.id}
                          onInspectUser={onInspectUser}
                          onCookedClick={handleCookedClick}
                          onJumpToFloor={() => void jumpToFloor(targetReplyFloor, post.postNumber)}
                          onCollapse={() => handleToggleFlatParentPreview(post.id, targetReplyFloor)}
                        />
                      )}
                    </>
                  ) : (
                    targetReplyFloor && !alreadyQuotedSameFloor && (
                    isCompactAdjacentReplyHint ? (
                      <button
                        type="button"
                        data-compact-reply-hint={targetReplyFloor}
                        onClick={() => {
                          void jumpToFloor(targetReplyFloor, post.postNumber);
                        }}
                        title={`定位至 #${targetReplyFloor} 楼`}
                        className="lindo-interactive mt-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[11.8px] cursor-pointer"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <LinDoIcons.Reply size={12} className="shrink-0 opacity-75" />
                        <span className="shrink-0">回复</span>
                        <span className="truncate font-medium" style={{ color: "var(--ink-secondary)" }}>
                          {targetReplyDisplayName}
                        </span>
                        <span className="shrink-0 tabular-nums">· #{targetReplyFloor} 楼</span>
                      </button>
                    ) : (
                    <div
                      data-full-reply-card={targetReplyFloor}
                      onClick={() => {
                        void jumpToFloor(targetReplyFloor, post.postNumber);
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void jumpToFloor(targetReplyFloor, post.postNumber);
                        }
                      }}
                      className="lindo-interactive mt-1.5 cursor-pointer rounded-r-lg border-l-2 pl-2.5 pr-2 py-1.5"
                      style={{
                        borderLeftColor: "color-mix(in srgb, var(--brand-gold) 65%, var(--hairline))",
                        backgroundColor: "color-mix(in srgb, var(--subtle-surface) 64%, transparent)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11.8px]">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <AvatarWithFlair
                            username={targetReplyUsername || "linuxdo"}
                            avatarTemplate={targetReplyAvatar}
                            animatedAvatar={repliedPost?.animatedAvatar}
                            primaryGroupName={repliedPost?.primaryGroupName}
                            flair={repliedPost?.flair}
                            sizePx={18}
                            className="shrink-0"
                          />
                          <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
                            回复
                          </span>
                          <span
                            className="truncate font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            {targetReplyDisplayName}
                          </span>
                          {targetReplyIsOp && (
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
                          <span
                            className="shrink-0 tabular-nums"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            · #{targetReplyFloor} 楼
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void jumpToFloor(targetReplyFloor, post.postNumber);
                            }}
                            title={`定位至 #${targetReplyFloor} 楼`}
                            aria-label={`定位至 #${targetReplyFloor} 楼`}
                            className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <LinDoIcons.ChevronRight size={13.5} />
                          </button>
                        </div>
                      </div>

                      {(parentPreviewMeta?.snippet ||
                        parentPreviewMeta?.firstImageUrl ||
                        isParentPreviewLoading) && (
                        <div className="mt-0.5 flex items-center justify-between gap-2 pl-[24px]">
                          {(isParentPreviewLoading || parentText) && <p
                            className="min-w-0 flex-1 line-clamp-2 text-[12.5px] leading-[1.48]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            {isParentPreviewLoading
                              ? "正在加载原楼内容…"
                              : parentText}
                          </p>}
                          {parentPreviewMeta?.firstImageUrl && (
                            <ReplyThumbPreview
                              url={parentPreviewMeta.firstImageUrl}
                              fullUrl={parentPreviewMeta.firstImageFullUrl || parentPreviewMeta.firstImageUrl}
                              onOpenLightbox={onOpenImageLightbox}
                            />
                          )}
                        </div>
                      )}
                    </div>
                    )
                  ))}

                  {/* 正文富文本渲染（独立 Memo 隔离，零楼层悬浮重绘，紧凑清晰阅读节奏） */}
                  <MemoizedCookedBody
                    rawHtml={post.cookedHtml}
                    stripPolls={hasPolls}
                    currentTopicId={summary.id}
                    onCookedClick={handleCookedClick}
                    quotePostId={post.id}
                    quoteFloor={post.postNumber}
                    className={
                      isReplyFloor
                        ? "lindo-cooked lindo-cooked-reply mt-1.5"
                        : "lindo-cooked mt-2.5"
                    }
                  />

                  {/* 原生可交互投票卡片 (Polls) */}
                  {hasPolls && (
                    <div className="mt-2.5 space-y-2">
                      {post.polls.map((poll) => (
                        <InteractivePollCard
                          key={poll.name}
                          postId={post.id}
                          poll={poll}
                          isAuthorized={isAuthorized}
                          onRequestLogin={() =>
                            onRequestGuestLogin("登录后参与投票", "登录后即可参与社区话题投票")
                          }
                          onInspectUser={onInspectUser}
                          onPollUpdated={(updatedPoll) => {
                            onAppendPosts(
                              [
                                {
                                  ...post,
                                  polls: post.polls.map((pl) =>
                                    pl.name === updatedPoll.name ? updatedPoll : pl
                                  ),
                                },
                              ],
                              "after"
                            );
                          }}
                          onError={(msg) => setToastMsg(msg)}
                        />
                      ))}
                    </div>
                  )}

                  {!immersiveMode &&
                    showPostSignatures &&
                    Boolean(post.userSignature?.trim()) &&
                    !post.isDeletedTombstone &&
                    !post.isSmallAction && (
                      <MemoizedPostSignature
                        rawSignature={post.userSignature!}
                        playAnimated={playAnimatedSignatures}
                        currentTopicId={summary.id}
                        onCookedClick={handleCookedClick}
                      />
                    )}

                  {/* 短评 (Boosts) 展示胶囊区（点击展开作者账号与删除入口，对齐移动端；沉浸阅读下自动隐藏防干扰） */}
                  {!immersiveMode && post.boosts.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {post.boosts.map((boost) => {
                        const isBoostExpanded = expandedBoostId === boost.id;
                        const canRemoveBoost =
                          Boolean(boost.canDelete) ||
                          Boolean(
                            currentUser?.username &&
                              boost.username.toLowerCase() === currentUser.username.toLowerCase()
                          );
                        return (
                          <div
                            key={boost.id}
                            onClick={() =>
                              setExpandedBoostId((prev) => (prev === boost.id ? null : boost.id))
                            }
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setExpandedBoostId((prev) =>
                                  prev === boost.id ? null : boost.id
                                );
                              }
                            }}
                            className="lindo-interactive inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] select-none"
                            style={{
                              backgroundColor: "var(--subtle-surface)",
                              border: "0.5px solid var(--hairline)",
                            }}
                          >
                            <AvatarWithFlair
                              username={boost.username}
                              avatarTemplate={boost.avatarTemplate}
                              sizePx={16}
                            />
                            <span
                              className="lindo-cooked text-[12px] leading-none"
                              dangerouslySetInnerHTML={{ __html: prepareCookedHtmlCached(boost.cooked) }}
                            />
                            {isBoostExpanded && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onInspectUser(boost.username);
                                }}
                                className="ml-0.5 text-[11px] font-medium hover:underline cursor-pointer"
                                style={{ color: "var(--ink-secondary)" }}
                              >
                                @{boost.username}
                              </button>
                            )}
                            {canRemoveBoost && (
                              <button
                                type="button"
                                title="删除短评"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  try {
                                    await deletePostBoost(boost.id);
                                    const isDeletingOwnBoost = Boolean(
                                      currentUser?.username &&
                                        boost.username.toLowerCase() ===
                                          currentUser.username.toLowerCase()
                                    );
                                    onAppendPosts(
                                      [
                                        {
                                          ...post,
                                          boosts: post.boosts.filter((b) => b.id !== boost.id),
                                          canBoost: isDeletingOwnBoost
                                            ? !isOwnPost &&
                                              !post.isDeletedTombstone &&
                                              !post.isSmallAction &&
                                              !isTopicArchived
                                            : post.canBoost,
                                          hasBoostsField: true,
                                          hasCanBoostField: true,
                                        },
                                      ],
                                      "after"
                                    );
                                  } catch (err: any) {
                                    setToastMsg(err?.message || "删除短评失败");
                                  }
                                }}
                                className="ml-0.5 inline-flex items-center gap-0.5 rounded-full px-1 py-0.5 text-[10.5px] opacity-75 hover:opacity-100 cursor-pointer"
                                style={{ color: "#EF4444" }}
                              >
                                <LinDoIcons.Trash size={11.5} />
                                {isBoostExpanded && <span>删除</span>}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 独立极简「小火箭 Boost」单行输入条（独立 React.memo 组件，键入零全帖重渲染） */}
                  {canComposeBoost && activeBoostComposerPostId === post.id && (
                    <BoostInlineComposer
                      key={post.id}
                      post={post}
                      topicId={detail?.id ?? summary?.id}
                      siteCustomEmojis={siteCustomEmojis}
                      onEnsureSiteEmojis={ensureSiteCustomEmojis}
                      onAppendPosts={onAppendPosts}
                      onRefresh={onRefresh}
                      onShowToast={setToastMsg}
                      onClose={handleCloseBoostComposer}
                    />
                  )}

                  {/* 底部操作栏：固定基线高度（0 表态与 >=1 表态高度 0px 跳动）+ 表情胶囊 + 展开子回复 + 点赞/表情/小火箭/更多/回复 */}
                  <div
                    data-floor-actions="1"
                    className={`relative flex min-h-[28px] flex-wrap items-center justify-between gap-2 select-none ${
                      isReplyFloor ? "mt-1.5" : "mt-2.5"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {post.reactions.map((r) => {
                        const mine = post.currentUserReaction === r.id;
                        const mappedEmoji = REACTION_EMOJI_MAP[r.id];
                        const chipBusy = pendingReactionPostIds.has(post.id);
                        const chipDisabled = isReactionBlocked || chipBusy;
                        return (
                          <button
                            key={r.id}
                            type="button"
                            disabled={chipDisabled}
                            aria-disabled={chipDisabled}
                            data-post-reaction-chip={`${post.postNumber}:${r.id}`}
                            title={
                              isOwnPost
                                ? "不能给自己的帖子点赞或表态"
                                : isReactionBlocked
                                  ? "当前帖子暂不可表态"
                                  : `:${r.id}:`
                            }
                            onClick={async () => {
                              if (chipDisabled) return;
                              if (!isAuthorized) {
                                onRequestGuestLogin(
                                  "登录后参与互动",
                                  "登录后即可为帖子点赞或发送表情回应"
                                );
                                return;
                              }
                              await executeToggleReaction(post.id, r.id, "操作失败");
                            }}
                            className={`box-border inline-flex h-[24px] items-center gap-1 rounded-full px-2 text-[11.2px] leading-none tabular-nums transition-colors select-none ${
                              isReactionBlocked
                                ? "cursor-default opacity-65"
                                : "cursor-pointer"
                            }`}
                            style={{
                              backgroundColor: mine
                                ? "var(--active-chip-bg)"
                                : "var(--subtle-surface)",
                              border: "0.5px solid var(--hairline)",
                              color: mine ? "var(--active-chip-text)" : "var(--ink-secondary)",
                            }}
                          >
                            {mappedEmoji ? (
                              <span className="inline-flex items-center justify-center text-[12.5px] leading-none">
                                {mappedEmoji}
                              </span>
                            ) : (() => {
                              const chipImgSrc = resolveReactionFallbackImg(r.id, customEmojiUrlMap);
                              return (
                                <img
                                  key={chipImgSrc}
                                  src={chipImgSrc}
                                  alt={r.id}
                                  className="h-3.5 w-3.5 object-contain"
                                  onError={(e) => {
                                    (e.currentTarget as HTMLImageElement).style.display = "none";
                                  }}
                                />
                              );
                            })()}
                            <span>{r.count}</span>
                          </button>
                        );
                      })}

                      {/* 展开 N 条关联回复按钮（1:1 对齐移动端柔和无框设计，锁定 24px 高度零撑高） */}
                      {effectiveReplyCount > 0 && (
                        <button
                          type="button"
                          aria-expanded={repliesOpen}
                          onClick={() => setReplyExpansion(prev => ({ ...prev, [post.id]: !repliesOpen }))}
                          className="lindo-interactive inline-flex h-[24px] items-center gap-1 rounded-md px-1.5 text-[11.8px] font-medium leading-none"
                          style={{
                            color: repliesOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
                          }}
                        >
                          <span className="tabular-nums">
                            {effectiveReplyCount} 条回复
                          </span>
                          {repliesOpen ? (
                            <LinDoIcons.ChevronUp size={12} />
                          ) : (
                            <LinDoIcons.ChevronDown size={12} />
                          )}
                        </button>
                      )}
                    </div>

                    {/* 右侧：克制紧凑 4 键簇（♡ 点赞 · 🚀 小火箭[仅可发短评时展示] · ⋯ 更多 · ↩ 回复；零悬浮透明空洞、零父级重绘） */}
                    {(() => {
                      const activeReactionId =
                        post.currentUserReaction || (post.liked ? "heart" : null);
                      const showReactionBar =
                        !isReactionBlocked && activeReactionPickerPostId === post.id;
                      const isReactionBusy = pendingReactionPostIds.has(post.id);
                      const isMoreOpen = activeFloorMorePostId === post.id;
                      const btnHCls = isReplyFloor ? "h-[26px]" : "h-[28px]";
                      const btnSqCls = isReplyFloor ? "h-[26px] w-[26px]" : "h-[28px] w-[28px]";
                      const mutedIdleCls = "opacity-75 hover:opacity-100 focus-visible:opacity-100";

                      const quoteThisFloor = () => {
                        if (!isAuthorized) {
                          onRequestGuestLogin("登录后引用并回复", "登录后回到原楼层", {kind:"reply", topic:summary.id, floor:post.postNumber, post:post.id,
                            quote: selectionQuote?.post.id === post.id ? selectionQuote.text : extractPostReplyPreview(post.id,post.cookedHtml).snippet.slice(0,180)});
                          return;
                        }
                        const capturedSel =
                          selectionQuote?.post.id === post.id ? selectionQuote.text : null;
                        if (capturedSel) {
                          setSelectionQuote(null);
                          window.getSelection()?.removeAllRanges();
                        }
                        const plain =
                          capturedSel ||
                          extractPostReplyPreview(post.id, post.cookedHtml).snippet.slice(0, 180) ||
                          post.cookedHtml
                            .replace(/<[^>]+>/g, " ")
                            .replace(/\s+/g, " ")
                            .trim()
                            .slice(0, 180);
                        onOpenComposer({
                          action: "REPLY",
                          topicId: summary.id,
                          topicTitle: detail?.title || summary.title,
                          replyToPostNumber: post.postNumber,
                          replyToUsername: post.username,
                          replyToDisplayName: post.displayName,
                          replyToAvatarTemplate: post.avatarTemplate,
                          replyToAnimatedAvatar: post.animatedAvatar,
                          replyToSnippet: plain,
                          replyQuote: `[quote="${post.username}, post:${post.postNumber}, topic:${summary.id}"]\n${plain}\n[/quote]\n`,
                        });
                      };

                      const openFloorBookmarkEditor = () => {
                        setBookmarkModalTarget({
                          postId: post.id,
                          postNumber: post.postNumber,
                          bookmarkableType: "Post",
                          isTopicLevel: post.postNumber === 1,
                          isCurrentlyBookmarked: Boolean(post.bookmarked),
                          existingBookmarkId: post.bookmarkId,
                          initialName: post.bookmarkName,
                          initialReminderAt: post.bookmarkReminderAt,
                          postSnapshot: post,
                        });
                      };

                      const toggleBookmarkFloor = async () => {
                        if (!isAuthorized) {
                          onRequestGuestLogin("登录后收藏回复", "可在我的书签随时直达该楼层");
                          return;
                        }
                        if (!quickSilentBookmark) {
                          openFloorBookmarkEditor();
                          return;
                        }
                        try {
                          const nextId = await togglePostBookmark(post.id, post.bookmarkId);
                          onAppendPosts(
                            [
                              {
                                ...post,
                                bookmarked: Boolean(nextId),
                                bookmarkId: nextId,
                                ...(nextId ? {} : { bookmarkName: null, bookmarkReminderAt: null }),
                              },
                            ],
                            "after"
                          );
                          if (post.postNumber === 1) {
                            onUpdateDetail?.((prev) => ({
                              ...prev,
                              bookmarked: Boolean(nextId),
                              bookmarkId: nextId,
                              ...(nextId ? {} : { bookmarkName: null, bookmarkReminderAt: null }),
                            }));
                          }
                          setToastMsg(nextId ? "已收藏该楼层" : "已移除书签");
                        } catch (e: any) {
                          setToastMsg(e?.message || "书签操作失败");
                        }
                      };

                      return (
                        <div
                          className="flex items-center gap-0.5"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {/* 1. 点赞（纯心心按钮，仅点赞/取消赞）+ 独立表情选择入口按钮 */}
                          <div
                            data-floor-popover="true"
                            className="relative flex items-center gap-0.5"
                          >
                            {(() => {
                              const isHeartActive =
                                activeReactionId === "heart" || (!activeReactionId && post.liked);
                              const customReactionId =
                                activeReactionId && activeReactionId !== "heart"
                                  ? activeReactionId
                                  : null;
                              return (
                                <>
                                  <button
                                    type="button"
                                    disabled={isReactionBlocked || isReactionBusy}
                                    aria-disabled={isReactionBlocked || isReactionBusy}
                                    data-post-like-btn={post.postNumber}
                                    title={
                                      isOwnPost
                                        ? "不能给自己的帖子点赞"
                                        : isReactionBlocked
                                          ? "当前帖子暂不可点赞"
                                          : isHeartActive
                                            ? "取消赞"
                                            : "点赞"
                                    }
                                    onClick={async () => {
                                      if (isReactionBlocked || isReactionBusy) return;
                                      if (!isAuthorized) {
                                        onRequestGuestLogin(
                                          "登录后点赞",
                                          "登录后可为喜欢的回复送出赞同"
                                        );
                                        return;
                                      }
                                      await executeToggleReaction(post.id, "heart", "点赞未完成");
                                    }}
                                    className={`flex ${btnHCls} ${
                                      post.likeCount > 0 && post.reactions.length === 0
                                        ? "px-1.5"
                                        : isReplyFloor
                                          ? "w-[26px]"
                                          : "w-[28px]"
                                    } items-center justify-center gap-1 rounded-full text-[11.5px] leading-none tabular-nums ${
                                      isReactionBlocked
                                        ? "cursor-default opacity-35"
                                        : `lindo-interactive cursor-pointer ${
                                            isReactionBusy
                                              ? "opacity-55"
                                              : isHeartActive
                                                ? ""
                                                : mutedIdleCls
                                          }`
                                    }`}
                                    style={{
                                      color:
                                        isHeartActive && !isReactionBlocked
                                          ? "#E11D48"
                                          : "var(--ink-tertiary)",
                                    }}
                                  >
                                    <span className="inline-flex items-center justify-center">
                                      {isHeartActive ? (
                                        <LinDoIcons.HeartFilled size={15} />
                                      ) : (
                                        <LinDoIcons.Heart size={15} />
                                      )}
                                    </span>
                                    {post.likeCount > 0 && post.reactions.length === 0 && (
                                      <span>{post.likeCount}</span>
                                    )}
                                  </button>

                                  {!isReactionBlocked && (
                                    <button
                                      type="button"
                                      disabled={isReactionBusy}
                                      title={customReactionId ? "切换或取消表情回应" : "选择表情回应"}
                                      onClick={() => {
                                        if (!isAuthorized) {
                                          onRequestGuestLogin(
                                            "登录后表情回应",
                                            "登录后可为喜欢的回复送出表情回应"
                                          );
                                          return;
                                        }
                                        setActiveFloorMorePostId(null);
                                        setActiveReactionPickerPostId((prev) =>
                                          prev === post.id ? null : post.id
                                        );
                                      }}
                                      className={`lindo-interactive flex ${btnSqCls} items-center justify-center rounded-full ${
                                        showReactionBar || customReactionId ? "" : mutedIdleCls
                                      } cursor-pointer`}
                                      style={{
                                        color: showReactionBar
                                          ? "var(--brand-gold)"
                                          : "var(--ink-tertiary)",
                                      }}
                                    >
                                      {customReactionId && REACTION_EMOJI_MAP[customReactionId] ? (
                                        <span className="text-[14px] leading-none">{REACTION_EMOJI_MAP[customReactionId]}</span>
                                      ) : customReactionId && customEmojiUrlMap[customReactionId.toLowerCase()] ? (
                                        <img
                                          src={customEmojiUrlMap[customReactionId.toLowerCase()]}
                                          alt={customReactionId}
                                          className="h-4 w-4 object-contain"
                                        />
                                      ) : (
                                        <LinDoIcons.Smile size={15} />
                                      )}
                                    </button>
                                  )}
                                </>
                              );
                            })()}

                            {showReactionBar && (
                              <div
                                className="absolute bottom-9 right-0 z-30 w-max max-w-[300px] rounded-2xl p-2 shadow-xl"
                                style={{
                                  backgroundColor: "var(--subtle-surface)",
                                  border: "0.5px solid var(--hairline)",
                                }}
                              >
                                <div className="flex flex-wrap items-center gap-1">
                                  {enabledReactions.map((reactionId) => {
                                    const isSelected = activeReactionId === reactionId;
                                    const mappedEmoji = REACTION_EMOJI_MAP[reactionId];
                                    const customImgUrl = customEmojiUrlMap[reactionId.toLowerCase()];
                                    const imgSrc = mappedEmoji
                                      ? null
                                      : customImgUrl || resolveReactionFallbackImg(reactionId, customEmojiUrlMap);
                                    const label = mappedEmoji
                                      ? REACTION_LABEL_MAP[reactionId] ?? `:${reactionId}:`
                                      : `:${reactionId}:`;
                                    return (
                                      <button
                                        key={reactionId}
                                        type="button"
                                        disabled={isReactionBusy}
                                        title={label}
                                        onClick={() => {
                                          void executeToggleReaction(post.id, reactionId, "回应未成功");
                                        }}
                                        className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full text-[15px] leading-none cursor-pointer"
                                        style={
                                          isSelected
                                            ? {
                                                backgroundColor: "var(--active-chip-bg)",
                                              }
                                            : undefined
                                        }
                                      >
                                        {mappedEmoji ? (
                                          mappedEmoji
                                        ) : imgSrc && !failedReactionImgUrls.has(imgSrc) ? (
                                          <img
                                            key={imgSrc}
                                            src={imgSrc}
                                            alt={reactionId}
                                            className="h-[18px] w-[18px] object-contain"
                                            onError={() => {
                                              setFailedReactionImgUrls((prev) => {
                                                if (prev.has(imgSrc)) return prev;
                                                const next = new Set(prev);
                                                next.add(imgSrc);
                                                return next;
                                              });
                                            }}
                                          />
                                        ) : (
                                          <span className="text-[12px] leading-none">✨</span>
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>

                          {/* 2. 短评按钮（仅当服务端允许且当前可正常发送时展示；达上限/已发过/本人/归档/访客一律隐藏） */}
                          {canComposeBoost && (
                            <button
                              type="button"
                              title="发短评"
                              onClick={() => {
                                setActiveBoostComposerPostId((prev) =>
                                  prev === post.id ? null : post.id
                                );
                              }}
                              className={`lindo-interactive flex ${btnSqCls} items-center justify-center rounded-full ${
                                activeBoostComposerPostId === post.id ? "" : mutedIdleCls
                              }`}
                              style={{
                                color:
                                  activeBoostComposerPostId === post.id
                                    ? "var(--brand-gold)"
                                    : "var(--ink-tertiary)",
                              }}
                            >
                              <LinDoIcons.BoostRocket size={15} />
                            </button>
                          )}

                          {/* 已收藏楼层显性金色书签标识（未收藏时收纳进 ⋯ 菜单，保持 99% 楼层极简清爽） */}
                          {post.bookmarked && post.postNumber > 1 && (
                            <button
                              type="button"
                              title={
                                quickSilentBookmark
                                  ? "已收藏本楼（点击取消收藏）"
                                  : "已收藏本楼（点击编辑书签）"
                              }
                              onClick={() => void toggleBookmarkFloor()}
                              className={`lindo-interactive flex ${btnSqCls} items-center justify-center rounded-full`}
                              style={{ color: "var(--brand-gold)" }}
                            >
                              <LinDoIcons.BookmarkFilled size={14} />
                            </button>
                          )}

                          {/* 3. 更多操作 (`⋯`)：收纳表情回应、引用、收藏、复制链接、采纳、编辑、举报与删除 */}
                          <div data-floor-popover="true" className="relative">
                            <button
                              type="button"
                              title="更多楼层操作"
                              onClick={() => {
                                setActiveReactionPickerPostId(null);
                                setActiveFloorMorePostId((prev) =>
                                  prev === post.id ? null : post.id
                                );
                              }}
                              className={`lindo-interactive flex ${btnSqCls} items-center justify-center rounded-full ${
                                isMoreOpen || copiedFloorId === post.id ? "" : mutedIdleCls
                              }`}
                              style={{
                                color:
                                  isMoreOpen || copiedFloorId === post.id
                                    ? "var(--brand-gold)"
                                    : "var(--ink-tertiary)",
                              }}
                            >
                              {copiedFloorId === post.id ? (
                                <LinDoIcons.Check size={14.5} />
                              ) : (
                                <LinDoIcons.MoreHoriz size={15.5} />
                              )}
                            </button>

                            {isMoreOpen && (
                              <div
                                className="absolute bottom-8 right-0 z-30 w-[164px] rounded-xl p-1.5 shadow-2xl"
                                style={{
                                  backgroundColor: "var(--card-surface)",
                                  border: "0.5px solid var(--hairline)",
                                }}
                              >
                                {!isOwnPost && !post.isDeletedTombstone && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFloorMorePostId(null);
                                      if (!isAuthorized) {
                                        onRequestGuestLogin(
                                          "登录后发送表情回应",
                                          "登录后可使用全部社区表情回应"
                                        );
                                        return;
                                      }
                                      setActiveReactionPickerPostId(post.id);
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{ color: "var(--ink-primary)" }}
                                  >
                                    <LinDoIcons.Smile
                                      size={15}
                                      style={{ color: "var(--ink-secondary)" }}
                                    />
                                    <span>表情回应</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveFloorMorePostId(null);
                                    quoteThisFloor();
                                  }}
                                  className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                  style={{ color: "var(--ink-primary)" }}
                                >
                                  <LinDoIcons.Quote
                                    size={15}
                                    style={{ color: "var(--ink-secondary)" }}
                                  />
                                  <span>引用本楼</span>
                                </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFloorMorePostId(null);
                                      if (!isAuthorized) {
                                        onRequestGuestLogin(
                                          "登录后收藏回复",
                                          "可在我的书签随时直达该楼层并设置提醒"
                                        );
                                        return;
                                      }
                                        openFloorBookmarkEditor();
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{ color: "var(--ink-primary)" }}
                                  >
                                    {post.bookmarked ? (
                                      <LinDoIcons.BookmarkFilled
                                        size={15}
                                        style={{ color: "var(--brand-gold)" }}
                                      />
                                    ) : (
                                      <LinDoIcons.Bookmark
                                        size={15}
                                        style={{ color: "var(--ink-secondary)" }}
                                      />
                                    )}
                                    <span>{post.bookmarked ? "编辑书签提醒" : "收藏并设提醒"}</span>
                                  </button>

                                  {(post.reactions.length > 0 || post.likeCount > 0) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActiveFloorMorePostId(null);
                                        setReactionUsersModal({
                                          postId: post.id,
                                          initialReactionId: post.reactions[0]?.id ?? "heart",
                                        });
                                      }}
                                      className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                      style={{ color: "var(--ink-primary)" }}
                                    >
                                      <LinDoIcons.Users
                                        size={15}
                                        style={{ color: "var(--ink-secondary)" }}
                                      />
                                      <span>查看表态成员</span>
                                    </button>
                                  )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveFloorMorePostId(null);
                                    navigator.clipboard.writeText(
                                      `https://linux.do/t/topic/${summary.id}/${post.postNumber}`
                                    );
                                    setCopiedFloorId(post.id);
                                    setTimeout(() => setCopiedFloorId(null), 1500);
                                  }}
                                  className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                  style={{ color: "var(--ink-primary)" }}
                                >
                                  <LinDoIcons.Link
                                    size={15}
                                    style={{ color: "var(--ink-secondary)" }}
                                  />
                                  <span>复制链接</span>
                                </button>

                                {post.canAcceptAnswer && post.postNumber > 1 && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      setActiveFloorMorePostId(null);
                                      try {
                                        await acceptPostSolution(post.id, !post.acceptedAnswer);
                                        setToastMsg(
                                          post.acceptedAnswer
                                            ? "已取消采纳"
                                            : "已采纳为最佳解答"
                                        );
                                        onRefresh();
                                      } catch (e: any) {
                                        setToastMsg(e?.message || "操作失败");
                                      }
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{
                                      color: post.acceptedAnswer
                                        ? "var(--solved-fg)"
                                        : "var(--ink-primary)",
                                    }}
                                  >
                                    {post.acceptedAnswer ? (
                                      <LinDoIcons.CheckCircleFilled
                                        size={15}
                                        style={{ color: "var(--solved-fg)" }}
                                      />
                                    ) : (
                                      <LinDoIcons.CheckCircle
                                        size={15}
                                        style={{ color: "var(--ink-secondary)" }}
                                      />
                                    )}
                                    <span>
                                      {post.acceptedAnswer ? "取消采纳解答" : "采纳最佳解答"}
                                    </span>
                                  </button>
                                )}

                                {(post.canEdit || isOwnPost) && post.canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFloorMorePostId(null);
                                      onOpenComposer({
                                        action: "EDIT",
                                        topicId: summary.id,
                                        topicTitle: detail?.title || summary.title,
                                        postId: post.id,
                                        postNumber: post.postNumber,
                                        initialCategoryId:
                                          detail?.categoryId ?? summary.categoryId,
                                        initialTitle:
                                          post.postNumber === 1
                                            ? detail?.title || summary.title
                                            : undefined,
                                        initialTags:
                                          post.postNumber === 1
                                            ? detail?.tags || summary.tags
                                            : undefined,
                                      });
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{ color: "var(--ink-primary)" }}
                                  >
                                    <LinDoIcons.Edit
                                      size={15}
                                      style={{ color: "var(--ink-secondary)" }}
                                    />
                                    <span>{post.postNumber === 1 ? "编辑话题" : "编辑回复"}</span>
                                  </button>
                                )}

                                {!isOwnPost && !post.isDeletedTombstone && !post.isSmallAction && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFloorMorePostId(null);
                                      if (!isAuthorized) {
                                        onRequestGuestLogin(
                                          "登录后举报违规发言",
                                          "登录后可向社区版主反馈垃圾广告或不当内容"
                                        );
                                        return;
                                      }
                                      setFlaggingPost(post);
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{ color: "var(--ink-primary)" }}
                                  >
                                    <LinDoIcons.Flag
                                      size={15}
                                      style={{ color: "var(--ink-secondary)" }}
                                    />
                                    <span>举报此楼</span>
                                  </button>
                                )}

                                {canDeleteThisFloor && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFloorMorePostId(null);
                                      setDeletingPost(post);
                                    }}
                                    className="lindo-interactive flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.8px]"
                                    style={{ color: "#EF4444" }}
                                  >
                                    <LinDoIcons.Trash size={15} style={{ color: "#EF4444" }} />
                                    <span>删除回复</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* 4. 回复本楼 (`↩` 纯图标，选中正文时自动带引用回复，1:1 对齐移动端) */}
                          <button
                            type="button"
                            title={
                              selectionQuote?.post.id === post.id
                                ? "引用所选内容并回复"
                                : `回复 #${post.postNumber} 楼`
                            }
                            onClick={() => {
                              if (selectionQuote?.post.id === post.id) {
                                quoteThisFloor();
                                return;
                              }
                              if (!isAuthorized) {
                                onRequestGuestLogin(`登录后回复 ${post.postNumber} 楼`, `登录后回到这里，继续回复 @${post.username}。`,
                                        { kind:"reply", topic:summary.id, floor:post.postNumber, post:post.id });
                                return;
                              }
                              onOpenComposer({
                                action: "REPLY",
                                topicId: summary.id,
                                topicTitle: detail?.title || summary.title,
                                replyToPostNumber:
                                  post.postNumber > 1 ? post.postNumber : undefined,
                                replyToUsername: post.username,
                                replyToDisplayName: post.displayName,
                                replyToAvatarTemplate: post.avatarTemplate,
                                replyToAnimatedAvatar: post.animatedAvatar,
                                replyToSnippet: extractPostReplyPreview(
                                  post.id,
                                  post.cookedHtml
                                ).snippet.slice(0, 180),
                              });
                            }}
                            className={`lindo-interactive flex ${btnSqCls} items-center justify-center rounded-full ${mutedIdleCls}`}
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <LinDoIcons.Reply size={15} />
                          </button>
                        </div>
                      );
                    })()}
                  </div>

                  {/* 内联展开的本楼下属回复线程（左侧竖向导引线 + AvatarWithFlair + 紧凑间距） */}
                  {repliesOpen && includeRemoteReplies && !isFilterSwitching && inlineReplies.length < post.replyCount &&
                    fetchedReplyCounts[post.id] !== post.replyCount && (
                      <LazyReaderLoad key={`replies_${post.id}_${post.replyCount}`} label="回复" load={async (_, isCurrent) => {
                        await replyFetchQueue.enqueue(isCurrent, async () => {
                          const replies = await fetchPostReplies(post.id, detail.id, { background: true });
                          if (!isCurrent()) return;
                          setExpandedRepliesMap(prev => ({ ...prev, [post.id]: mergeInlineReplies(prev[post.id] ?? [], replies) }));
                          setFetchedReplyCounts(prev => ({ ...prev, [post.id]: post.replyCount }));
                        });
                      }} />
                    )}
                  {repliesOpen && includeRemoteReplies && effectiveReplyCount > 0 && !inlineReplies.length &&
                    fetchedReplyCounts[post.id] === post.replyCount && (
                      <div className="py-1 text-[12px]" style={{ color: "var(--ink-secondary)" }}>暂无可见回复</div>
                    )}
                  {inlineReplies.length > 0 && (
                    <div
                      className="mt-2.5 ml-2 border-l-[1.5px] pl-3.5 space-y-2.5"
                      style={{
                        borderColor: "color-mix(in srgb, var(--ink-tertiary) 28%, var(--hairline))",
                      }}
                    >
                      {inlineReplies.map((rep, rIdx) => {
                        const replyTime = showExactPostTime && rep.createdAt;
                        const repIsOp =
                          Boolean(detail.opUsername) &&
                          rep.username.toLowerCase() === detail.opUsername.toLowerCase();
                        const isFlashedInline =
                          flashInlineReply !== null &&
                          flashInlineReply.topicId === detail.id &&
                          flashInlineReply.postId === rep.id;
                        return (
                          <div
                            key={rep.id}
                            data-inline-reply-id={rep.id}
                            data-inline-reply-floor={rep.postNumber}
                            className={`${rIdx > 0 ? "lindo-hairline-t pt-2.5" : ""}${
                              isFlashedInline ? " lindo-inline-reply-flash -mx-1.5 rounded-lg px-1.5 py-1" : ""
                            }`}
                          >
                            <div className="flex items-start gap-2.5">
                              <button
                                type="button"
                                onClick={() => onInspectUser(rep.username)}
                                className="mt-0.5 shrink-0 cursor-pointer transition-opacity hover:opacity-85"
                              >
                                <AvatarWithFlair
                                  username={rep.username}
                                  avatarTemplate={rep.avatarTemplate}
                                  animatedAvatar={rep.animatedAvatar}
                                  primaryGroupName={rep.primaryGroupName}
                                  flair={rep.flair}
                                  sizePx={24}
                                />
                              </button>

                              <div className="min-w-0 flex-1">
                                <div className={replyTime ? "flex flex-wrap items-center gap-x-2 gap-y-0.5" : "flex items-center justify-between gap-2"}>
                                  <div className={`flex min-w-0 items-center gap-1.5${replyTime ? " grow basis-[6rem]" : ""}`}>
                                    <button
                                      type="button"
                                      onClick={() => onInspectUser(rep.username)}
                                      className="truncate text-[12.8px] font-semibold hover:underline cursor-pointer"
                                      style={{ color: "var(--ink-primary)" }}
                                    >
                                      {rep.displayName || rep.username}
                                    </button>
                                    {repIsOp && (
                                      <span
                                        className="shrink-0 rounded px-1.5 py-[0.5px] text-[10px] font-semibold"
                                        style={{
                                          backgroundColor: "var(--active-chip-bg)",
                                          color: "var(--brand-gold)",
                                        }}
                                      >
                                        楼主
                                      </span>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void jumpToFloor(rep.postNumber, post.postNumber)}
                                    title={`定位至 #${rep.postNumber} 楼`}
                                    className="lindo-interactive ml-auto inline-flex max-w-full shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px] tabular-nums cursor-pointer"
                                    style={{ color: "var(--ink-tertiary)" }}
                                  >
                                    {replyTime ? (
                                      <ExactFloorTime floor={rep.postNumber} iso={replyTime} />
                                    ) : (
                                      <span>{rep.createdAt && formatPostTime(rep.createdAt, false) + " · "}#{rep.postNumber}</span>
                                    )}
                                    <LinDoIcons.ChevronRight size={11.5} className="opacity-70" />
                                  </button>
                                </div>

                                <MemoizedCookedBody
                                  rawHtml={rep.cookedHtml}
                                  inlineReply
                                  stripPolls={false}
                                  currentTopicId={summary.id}
                                  onCookedClick={handleCookedClick}
                                  quotePostId={rep.id}
                                  quoteFloor={rep.postNumber}
                                  className="lindo-cooked lindo-cooked-reply lindo-cooked-inline mt-1 text-[13.5px]"
                                />

                                <div className="mt-1.5 flex items-center justify-end gap-2">
                                  {(() => {
                                    const repIsOwn = isPostOwnedByCurrentUser(rep, currentUser);
                                    const repReactionBlocked = isPostReactionBlocked({
                                      post: rep,
                                      currentUser,
                                      topicArchived: isTopicArchived,
                                    });
                                    const repDisabled =
                                      repReactionBlocked || pendingReactionPostIds.has(rep.id);
                                    return (
                                      <button
                                        type="button"
                                        data-reply-like-btn={rep.id}
                                        title={
                                          repIsOwn
                                            ? "不能给自己的回复点赞"
                                            : repReactionBlocked
                                              ? "当前回复暂不可点赞"
                                              : rep.liked
                                                ? "取消赞"
                                                : "赞"
                                        }
                                        disabled={repDisabled}
                                        aria-disabled={repDisabled}
                                        onClick={async () => {
                                          if (repReactionBlocked) return;
                                          if (!isAuthorized) {
                                            onRequestGuestLogin("登录后表达喜欢", "登录后即可为回复点赞");
                                            return;
                                          }
                                          if (pendingReactionPostsRef.current.has(rep.id)) return;
                                          pendingReactionPostsRef.current.add(rep.id);
                                          setPendingReactionPostIds((prev) => new Set(prev).add(rep.id));
                                          const prevLiked = rep.liked;
                                          const nextLiked = !prevLiked;
                                          const delta = nextLiked ? 1 : -1;
                                          setExpandedRepliesMap((prev) => ({
                                            ...prev,
                                            [post.id]: mergeInlineReplies(localChildReplies, prev[post.id]).map((item) =>
                                              item.id === rep.id
                                                ? {
                                                    ...item,
                                                    liked: nextLiked,
                                                    likeCount: Math.max(0, item.likeCount + delta),
                                                  }
                                                : item
                                            ),
                                          }));
                                          try {
                                            const updated = await togglePostReaction(rep.id, "heart");
                                            if (updated) {
                                              onAppendPosts([updated], "after");
                                              setExpandedRepliesMap((prev) => ({
                                                ...prev,
                                                [post.id]: mergeInlineReplies(localChildReplies, prev[post.id]).map((item) =>
                                                  item.id === rep.id ? updated : item
                                                ),
                                              }));
                                            }
                                          } catch (err) {
                                            setExpandedRepliesMap((prev) => ({
                                              ...prev,
                                              [post.id]: mergeInlineReplies(localChildReplies, prev[post.id]).map((item) =>
                                                item.id === rep.id
                                                  ? {
                                                      ...item,
                                                      liked: prevLiked,
                                                      likeCount: Math.max(0, item.likeCount - delta),
                                                    }
                                                  : item
                                              ),
                                            }));
                                            setToastMsg(
                                              err instanceof Error ? err.message : "操作失败，请稍后重试"
                                            );
                                          } finally {
                                            pendingReactionPostsRef.current.delete(rep.id);
                                            setPendingReactionPostIds((prev) => {
                                              const next = new Set(prev);
                                              next.delete(rep.id);
                                              return next;
                                            });
                                          }
                                        }}
                                        className={`inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[11.5px] tabular-nums ${
                                          repReactionBlocked
                                            ? "cursor-default opacity-35"
                                            : "lindo-interactive cursor-pointer"
                                        }`}
                                        style={{
                                          color:
                                            rep.liked && !repReactionBlocked
                                              ? "#F43F5E"
                                              : "var(--ink-tertiary)",
                                        }}
                                      >
                                        {rep.liked ? (
                                          <LinDoIcons.HeartFilled size={13} />
                                        ) : (
                                          <LinDoIcons.Heart size={13} />
                                        )}
                                        {rep.likeCount > 0 && <span>{rep.likeCount}</span>}
                                      </button>
                                    );
                                  })()}

                                  <button
                                    type="button"
                                    title={`回复 ${rep.displayName || rep.username} · #${rep.postNumber} 楼`}
                                    onClick={() => {
                                      if (!isAuthorized) {
                                        onRequestGuestLogin(`登录后回复 ${rep.postNumber} 楼`, `登录后回到这里，继续回复 @${rep.username}。`,
                                        { kind:"reply", topic:summary.id, floor:rep.postNumber, post:rep.id });
                                        return;
                                      }
                                      const repMeta = extractPostReplyPreview(rep.id, rep.cookedHtml);
                                      onOpenComposer({
                                        action: "REPLY",
                                        topicId: summary.id,
                                        topicTitle: detail?.title || summary.title,
                                        replyToPostNumber: rep.postNumber,
                                        replyToUsername: rep.username,
                                        replyToDisplayName: rep.displayName,
                                        replyToAvatarTemplate: rep.avatarTemplate,
                                        replyToAnimatedAvatar: rep.animatedAvatar,
                                        replyToSnippet: repMeta.snippet.slice(0, 180),
                                        replyToThumbnail: repMeta.firstImageUrl || undefined,
                                      });
                                    }}
                                    className="lindo-interactive inline-flex h-6 w-6 items-center justify-center rounded-full cursor-pointer"
                                    style={{ color: "var(--ink-tertiary)" }}
                                  >
                                    <LinDoIcons.Reply size={13.5} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 站内引用 / 反向关联话题列表（对齐 Web 端 post.link_counts，点击直接在客户端内打开话题） */}
                  {(() => {
                    const reflectionLinks = (post.linkCounts ?? []).filter(
                      (l) => l.internal && l.reflection && l.title && l.topicId && l.topicId !== detail?.id
                    );
                    if (reflectionLinks.length === 0) return null;
                    const isLinksExpanded = expandedLinkPostIds.has(post.id);
                    const visibleLinks = isLinksExpanded
                      ? reflectionLinks
                      : reflectionLinks.slice(0, 5);
                    const hiddenCount = reflectionLinks.length - visibleLinks.length;
                    return (
                      <div
                        className="mt-2.5 pt-2 space-y-1"
                        style={{ borderTop: "0.5px solid var(--hairline-soft)" }}
                      >
                        {visibleLinks.map((link) => (
                          <button
                            key={`${link.topicId}:${link.postNumber ?? 1}`}
                            type="button"
                            onClick={() =>
                              onNavigateTopicLink(
                                link.topicId!,
                                link.postNumber,
                                link.title,
                                post.postNumber
                              )
                            }
                            className="lindo-interactive group flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[12.5px] transition-colors cursor-pointer"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            <LinDoIcons.Link
                              size={12.5}
                              className="shrink-0 opacity-60 group-hover:opacity-100"
                              style={{ color: "var(--ink-tertiary)" }}
                            />
                            <span className="min-w-0 truncate group-hover:text-[var(--active-chip-text)]">
                              {link.title}
                            </span>
                            {link.clicks > 0 && (
                              <span
                                className="shrink-0 rounded-full px-1.5 py-[0.5px] text-[10.8px] tabular-nums"
                                style={{
                                  backgroundColor: "var(--subtle-surface)",
                                  color: "var(--ink-tertiary)",
                                }}
                              >
                                {formatCompactCount(link.clicks)}
                              </span>
                            )}
                          </button>
                        ))}
                        {reflectionLinks.length > 5 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedLinkPostIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(post.id)) next.delete(post.id);
                                else next.add(post.id);
                                return next;
                              })
                            }
                            className="px-1.5 py-0.5 text-[11.8px] font-medium hover:underline cursor-pointer"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {isLinksExpanded
                              ? "收起关联话题"
                              : `展开其余 ${hiddenCount} 个关联话题`}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </>
              );

              return (
                <React.Fragment key={post.id}>
                  {middleGapBanner}
                  <article
                    data-floor={post.postNumber}
                    data-accepted-answer={post.acceptedAnswer ? "true" : undefined}
                    className={`${isReplyFloor ? "py-2.5 transition-opacity duration-150" : "py-3.5"}${
                      post.acceptedAnswer ? " lindo-accepted-floor" : ""
                    }${
                      Math.abs(post.postNumber - currentVisibleFloor) > 3
                        ? " lindo-offscreen-floor"
                        : ""
                    }${
                      flashTarget !== null &&
                      flashTarget.topicId === detail?.id &&
                      flashTarget.floor === post.postNumber
                        ? " lindo-floor-flash -mx-2 rounded-lg px-2"
                        : ""
                    }`}
                    style={
                      isReplyFloor && isFilterSwitching
                        ? { opacity: 0.45, pointerEvents: "none" }
                        : undefined
                    }
                  >
                    {isReplyFloor ? (
                      <div className="flex items-start gap-3">
                        {authorAvatarButton}
                        <div className="min-w-0 flex-1">
                          {authorHeaderMeta}
                          {floorContentBody}
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start gap-3">
                          {authorAvatarButton}
                          <div className="min-w-0 flex-1">{authorHeaderMeta}</div>
                        </div>
                        {floorContentBody}
                      </>
                    )}
                  </article>

                  {isReplyFloor && !isLastRenderedPost && (
                    <div
                      className="ml-[46px] h-[0.5px]"
                      style={{ backgroundColor: "var(--hairline-soft)" }}
                    />
                  )}

                  {post.postNumber === 1 &&
                    !immersiveMode &&
                    detail.archetype !== "private_message" && (
                      <TopicMapCard
                        topicMap={detail.topicMap}
                        postsCount={postCount}
                        views={detail.views ?? summary.views}
                        likeCount={detail.likeCount ?? summary.likeCount}
                        fallbackCreatedAt={post.createdAt || summary.createdAt}
                        fallbackLastPostedAt={
                          detail.posts[detail.posts.length - 1]?.createdAt || summary.lastPostedAt
                        }
                        onInspectUser={onInspectUser}
                        onOpenLink={handleOpenTopicMapLink}
                      />
                    )}

                  {post.postNumber === 1 && (postCount > 1 || onlyOpFilter || summaryFilter) ? (
                    <div
                      data-replies-divider="1"
                      className="flex items-center justify-between py-2"
                      style={{
                        borderTop: "0.5px solid var(--hairline)",
                        borderBottom: "0.5px solid var(--hairline-soft)",
                      }}
                    >
                    <div className="flex items-center gap-2">
                      <span
                        className="text-[13px] font-semibold tabular-nums"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        {describeRepliesFilterBar(detail, {
                          onlyOp: onlyOpFilter,
                          summary: summaryFilter,
                        }).label}
                      </span>
                      {isFilterSwitching && (
                        <span
                          className="inline-flex items-center gap-1 text-[11.2px] font-medium"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <SmoothRefreshIcon spinning={true} size={11.5} />
                          <span>切换中…</span>
                        </span>
                      )}
                    </div>
                    <div
                      className="inline-flex select-none items-center rounded-lg p-[2px] text-[11.5px]"
                      style={{ backgroundColor: "var(--subtle-surface)" }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (onlyOpFilter) onToggleOnlyOp();
                          else if (summaryFilter && onToggleSummaryFilter) onToggleSummaryFilter();
                        }}
                        className="rounded-[6px] px-2.5 py-0.5 transition-colors cursor-pointer"
                        style={{
                          backgroundColor:
                            !onlyOpFilter && !summaryFilter ? "var(--canvas)" : "transparent",
                          color:
                            !onlyOpFilter && !summaryFilter
                              ? "var(--ink-primary)"
                              : "var(--ink-tertiary)",
                          fontWeight: !onlyOpFilter && !summaryFilter ? 600 : 400,
                        }}
                      >
                        <span className="lindo-tab-label" data-label="全部">
                          <span>全部</span>
                        </span>
                      </button>
                      {onToggleSummaryFilter && (detail.hasSummary || summaryFilter) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!summaryFilter) onToggleSummaryFilter();
                          }}
                          className="rounded-[6px] px-2.5 py-0.5 transition-colors cursor-pointer"
                          style={{
                            backgroundColor: summaryFilter ? "var(--canvas)" : "transparent",
                            color: summaryFilter ? "var(--active-chip-text)" : "var(--ink-tertiary)",
                            fontWeight: summaryFilter ? 600 : 400,
                          }}
                        >
                          <span className="lindo-tab-label" data-label="热门回复">
                            <span>热门回复</span>
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (!onlyOpFilter) onToggleOnlyOp();
                        }}
                        className="rounded-[6px] px-2.5 py-0.5 transition-colors cursor-pointer"
                        style={{
                          backgroundColor: onlyOpFilter ? "var(--canvas)" : "transparent",
                          color: onlyOpFilter ? "var(--active-chip-text)" : "var(--ink-tertiary)",
                          fontWeight: onlyOpFilter ? 600 : 400,
                        }}
                      >
                        <span className="lindo-tab-label" data-label="只看楼主">
                          <span>只看楼主</span>
                        </span>
                      </button>
                    </div>
                  </div>
                  ) : post.postNumber === 1 ? (
                    <div
                      className="h-[0.5px] w-full"
                      style={{ backgroundColor: "var(--hairline)" }}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}

            {!isLoading &&
              !isFilterSwitching &&
              !loadingMoreBottom &&
              !errorMessage &&
              detail &&
              detail.posts.length === 1 &&
              detail.posts[0].postNumber === 1 &&
              (postCount <= 1 || onlyOpFilter || summaryFilter) && (
                <div
                  className="flex items-center justify-center gap-2 py-12 text-[12.5px] select-none"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {onlyOpFilter ? (
                    <>
                      <MascotIllustration
                        pose="rest"
                        sizePx={20}
                        className="opacity-80"
                      />
                      <span>楼主暂无更多发言</span>
                      <span className="opacity-45">·</span>
                      <button
                        type="button"
                        onClick={onToggleOnlyOp}
                        className="font-medium opacity-90 transition-opacity hover:opacity-100 hover:underline cursor-pointer"
                        style={{ color: "var(--active-chip-text)" }}
                      >
                        查看全部
                      </button>
                    </>
                  ) : summaryFilter && onToggleSummaryFilter ? (
                    <>
                      <MascotIllustration
                        pose="rest"
                        sizePx={20}
                        className="opacity-80"
                      />
                      <span>暂无精选热门回复</span>
                      <span className="opacity-45">·</span>
                      <button
                        type="button"
                        onClick={onToggleSummaryFilter}
                        className="font-medium opacity-90 transition-opacity hover:opacity-100 hover:underline cursor-pointer"
                        style={{ color: "var(--active-chip-text)" }}
                      >
                        查看全部
                      </button>
                    </>
                  ) : detail.closed || detail.archived ? (
                    <>
                      <MascotIllustration
                        pose="rest"
                        sizePx={20}
                        className="opacity-75"
                      />
                      <span>暂无回复 · 话题已关闭</span>
                    </>
                  ) : (
                    <>
                      <MascotIllustration
                        pose="greeting"
                        sizePx={20}
                        className="opacity-80"
                      />
                      <span>暂无回复</span>
                      <span className="opacity-45">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!isAuthorized) {
                            onRequestGuestLogin("登录后回复话题", "登录后回到原帖", {kind:"reply",topic:summary.id});
                            return;
                          }
                          onOpenComposer({
                            action: "REPLY",
                            topicId: summary.id,
                            topicTitle: detail.title || summary.title,
                            replyToUsername: resolvedTopicOp.username || undefined,
                            replyToDisplayName: resolvedTopicOp.displayName || undefined,
                            replyToAvatarTemplate: resolvedTopicOp.avatarTemplate || undefined,
                            replyToAnimatedAvatar: resolvedTopicOp.animatedAvatar,
                          });
                        }}
                        className="font-medium opacity-90 transition-opacity hover:opacity-100 hover:underline cursor-pointer"
                        style={{ color: "var(--active-chip-text)" }}
                      >
                        写下第一条回复
                      </button>
                    </>
                  )}
                </div>
              )}

            {loadingMoreBottom && (
              <ReaderLoadingHint>
                {/* Use the reader's bottom padding. Removing the indicator must not shrink scrollHeight. */}
                <div className="relative h-0">
                  <div
                    role="status"
                    aria-label="加载后续楼层"
                    data-reader-loading-bottom="1"
                    className="pointer-events-none absolute inset-x-0 top-0 flex h-11 items-center justify-center gap-1.5 whitespace-nowrap text-[12px]"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <MascotIllustration pose="waiting" sizePx={22} className="lindo-mascot-sway" />
                    <span>加载中</span>
                  </div>
                </div>
              </ReaderLoadingHint>
            )}

            {/* 底部零度娘「没有更多了」收尾提示 + 原地增量续拉评论刷新图标（绝不整页重载或跳位） */}
            {!isLoading &&
              !isFilterSwitching &&
              !loadingMoreBottom &&
              !errorMessage &&
              detail &&
              (detail.posts.length > 1 || (postCount > 1 && !onlyOpFilter && !summaryFilter)) &&
              (() => {
                const lastPost = detail.posts[detail.posts.length - 1];
                const lastIdx = lastPost ? detail.streamIds.indexOf(lastPost.id) : -1;
                const atEnd =
                  detail.streamIds.length === 0 ||
                  (lastIdx >= 0 && lastIdx >= detail.streamIds.length - 1);
                if (!atEnd) return null;
                return (
                  <div
                    className="flex items-center justify-center gap-2.5 py-7 text-[12.5px] select-none"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <span
                      className="h-[0.5px] w-7 shrink-0"
                      style={{ backgroundColor: "var(--hairline)" }}
                    />
                    <MascotIllustration
                      pose={refreshingTail ? "waiting" : (tailFeedback?.pose ?? "rest")}
                      sizePx={22}
                      className="shrink-0 opacity-85"
                    />
                    <span>
                      {refreshingTail
                        ? "正在检查新回复…"
                        : tailFeedback?.text || "没有更多了"}
                    </span>
                    <button
                      type="button"
                      disabled={refreshingTail}
                      onClick={() => void handleTailIncrementalRefresh()}
                      title="检查并加载最新回复（不刷新整页）"
                      aria-label="检查并加载最新回复"
                      className="lindo-interactive inline-flex h-6 w-6 items-center justify-center rounded-full cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        color: refreshingTail ? "var(--brand-gold)" : "var(--ink-secondary)",
                      }}
                    >
                      <LinDoIcons.Refresh
                        size={12.5}
                        className={refreshingTail ? "animate-spin" : ""}
                      />
                    </button>
                    <span
                      className="h-[0.5px] w-7 shrink-0"
                      style={{ backgroundColor: "var(--hairline)" }}
                    />
                  </div>
                );
              })()}

            {/* 底部相关推荐话题（所有回复加载完成后展示，点击直接在客户端内阅读） */}
            {!isLoading &&
              !loadingMoreBottom &&
              !onlyOpFilter &&
              detail &&
              detail.archetype !== "private_message" &&
              detail.suggestedTopics &&
              detail.suggestedTopics.length > 0 &&
              (() => {
                const lastPost = detail.posts[detail.posts.length - 1];
                const lastIdx = lastPost ? detail.streamIds.indexOf(lastPost.id) : -1;
                const atEnd =
                  detail.streamIds.length === 0 ||
                  (lastIdx >= 0 && lastIdx >= detail.streamIds.length - 1);
                if (!atEnd) return null;
                return (
                  <div
                    className="mt-6 pt-4 pb-2"
                    style={{ borderTop: "0.5px solid var(--hairline)" }}
                  >
                    <div
                      className="mb-2.5 text-[12.2px] font-semibold"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      相关话题
                    </div>
                    <div className="space-y-1">
                      {detail.suggestedTopics.map((st) => {
                        const sCat = resolveCategoryVisual(
                          st.categoryName || "",
                          st.categoryColorHex
                        );
                        return (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() =>
                              onNavigateTopicLink(st.id, 1, st.title, visibleFloorRef.current)
                            }
                            className="lindo-interactive flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left cursor-pointer"
                          >
                            <div className="shrink-0">
                              <AvatarWithFlair
                                username={st.originalPoster.username}
                                avatarTemplate={st.originalPoster.avatarTemplate}
                                animatedAvatar={st.originalPoster.animatedAvatar}
                                primaryGroupName={st.originalPoster.primaryGroupName}
                                flair={st.originalPoster.flair}
                                sizePx={28}
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div
                                className="truncate text-[13.2px] font-medium"
                                style={{ color: "var(--ink-primary)" }}
                              >
                                {st.title}
                              </div>
                              <div className="mt-0.5 flex items-center gap-2 text-[11.2px]">
                                {st.categoryName && (
                                  <LinDoCategoryBadge
                                    name={st.categoryName}
                                    fallbackColor={sCat.dotColor}
                                    iconSize={11}
                                    className="text-[11px]"
                                  />
                                )}
                                <span
                                  className="tabular-nums"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  {st.replyCount} 回复 · {formatCompactCount(st.views)} 浏览
                                </span>
                              </div>
                            </div>
                            <LinDoIcons.ChevronRight
                              size={13}
                              className="shrink-0 opacity-50"
                              style={{ color: "var(--ink-tertiary)" }}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
          </div>
        )}
        </div>
      </div>

      {/* 划词悬浮「引用并回复」胶囊（Portal 至 document.body 避免被 split-pane transform/backdrop 裁切） */}
      {selectionQuote &&
        (() => {
          const pill = (
            <div
              data-selection-quote-popover="true"
              className="fixed z-50 w-max -translate-x-1/2 whitespace-nowrap rounded-full px-3 py-1.5 shadow-xl"
              style={{
                left: selectionQuote.x,
                top: selectionQuote.y,
                backgroundColor: "#1E222B",
                border: "0.5px solid rgba(255,255,255,0.15)",
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const captured = selectionQuote;
                  setSelectionQuote(null);
                  window.getSelection()?.removeAllRanges();
                  if (!isAuthorized) {
                    onRequestGuestLogin("登录后引用并回复", "登录后回到原楼层", {kind:"reply",topic:summary.id,floor:captured.post.postNumber,post:captured.post.id,quote:captured.text});
                    return;
                  }
                  onOpenComposer({
                    action: "REPLY",
                    topicId: summary.id,
                    topicTitle: detail?.title || summary.title,
                    replyToPostNumber: captured.post.postNumber,
                    replyToUsername: captured.post.username,
                    replyToDisplayName: captured.post.displayName,
                    replyToAvatarTemplate: captured.post.avatarTemplate,
                    replyToAnimatedAvatar: captured.post.animatedAvatar,
                    replyToSnippet: captured.text.slice(0, 180),
                    replyQuote: `[quote="${captured.post.username}, post:${captured.post.postNumber}, topic:${summary.id}"]\n${captured.text}\n[/quote]\n`,
                  });
                }}
                className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-white cursor-pointer"
              >
                <LinDoIcons.Quote size={13.5} className="shrink-0" style={{ color: "#FCD34D" }} />
                <span className="whitespace-nowrap">引用并回复</span>
              </button>
            </div>
          );
          return typeof document !== "undefined" ? createPortal(pill, document.body) : pill;
        })()}

      <ReaderFloorScrubberRail
        lastFloor={lastFloor}
        thumbRef={floorScrubberThumbRef}
        onSelectFloor={(target, mode) => selectFloor(target, mode)}
        persistentTimeline={
          flatPostStreamLayout && effectiveWideReader && !immersiveMode
            ? {
                currentFloor: currentVisibleFloor,
                createdAt:
                  detail?.topicMap?.createdAt || opFloorPost?.createdAt || summary.createdAt,
                lastPostedAt:
                  detail?.topicMap?.lastPostedAt ||
                  detail?.posts[detail.posts.length - 1]?.createdAt ||
                  summary.lastPostedAt,
              }
            : null
        }
      />

      <div className="pointer-events-none absolute inset-x-4 bottom-3 z-20 mx-auto flex max-w-[900px] items-center justify-end gap-2">
        {liveNotice && !pauseLiveUpdates && (
          <button type="button" className="lindo-reader-glass pointer-events-auto gap-1 px-3 text-[12px] font-medium whitespace-nowrap w-max"
            onClick={() => void jumpToFloor(liveNotice.first, undefined, false, "nearest")}>
            ↓ {liveNotice.count} 条新回复
          </button>
        )}
        {showJumpToCommentsPill && (
          <button
            type="button"
            data-testid="reader-jump-to-comments-pill"
            onClick={() => void jumpToFloor(firstReplyFloor, 1, false, "nearest")}
            className="lindo-reader-glass gap-1 px-3 text-[12px] font-medium whitespace-nowrap w-max"
          >
            <span>↓ 直达评论</span>
          </button>
        )}
        {returnFloor !== null && returnFloor !== currentVisibleFloor && (
          <button
            type="button"
            onClick={() => void jumpToFloor(returnFloor, undefined, true)}
            className="lindo-reader-glass gap-1 px-3 text-[12px] font-medium tabular-nums whitespace-nowrap w-max"
          >
            <LinDoIcons.Reply size={12.5} />
            <span>返回 #{returnFloor} 楼</span>
          </button>
        )}
        {canQuickEditMainPost && !hideQuickReplyBar && (
          <button
            type="button"
            disabled={loadingOpEdit}
            onClick={() => void handleQuickEditMainPost()}
            title="编辑主贴"
            aria-label="编辑主贴"
            className="lindo-reader-glass gap-1 px-3 text-[12px] font-medium disabled:opacity-60"
          >
            <LinDoIcons.Edit size={13.5} />
            <span>{loadingOpEdit ? "加载主贴…" : "编辑主贴"}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            const cur = visibleFloorRef.current;
            setCurrentVisibleFloor(cur);
            setFloorInputVal(String(cur));
            setFloorNavOpen((v) => !v);
          }}
          ref={floorNavButtonRef}
          data-floor-navigation=""
          title="楼层导航"
          aria-expanded={floorNavOpen}
          className="lindo-reader-glass gap-1 px-3 text-[12px] font-medium tabular-nums"
        >
          <span className="sr-only">楼层导航，</span>
          <span ref={floorBadgeTextRef} />
          <LinDoIcons.ChevronUp size={12} className={floorNavOpen ? "rotate-180" : undefined} />
        </button>

        {floorNavOpen && (
          <div
            data-floor-navigation=""
            className="pointer-events-auto absolute bottom-[calc(100%+8px)] right-0 z-30 w-[280px] max-w-full rounded-2xl p-3.5 shadow-2xl"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
            }}
          >
            <div
              className="flex items-center justify-between text-[12px] font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              <span>跳转楼层</span>
              <span className="tabular-nums" style={{ color: "var(--brand-gold)" }}>
                #{floorInputVal} / {lastFloor}
              </span>
            </div>
            <input
              type="range"
              aria-label="选择楼层"
              min={1}
              max={lastFloor}
              value={Number(floorInputVal) || 1}
              onChange={(e) => setFloorInputVal(e.target.value)}
              onPointerUp={(e) => selectFloor(e.currentTarget.valueAsNumber, "nearest")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  selectFloor(e.currentTarget.valueAsNumber, "nearest");
                }
              }}
              className="mt-2.5 w-full accent-amber-400 cursor-pointer"
            />
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => selectFloor(1)}
                className="lindo-interactive rounded-lg px-2.5 py-1 text-[11.5px]"
                style={{
                  backgroundColor: "var(--tonal-pill)",
                  color: "var(--ink-secondary)",
                }}
              >
                首楼
              </button>
              <input
                type="number"
                aria-label="楼层号"
                min={1}
                value={floorInputVal}
                onChange={(e) => setFloorInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    selectFloor(e.currentTarget.valueAsNumber);
                  }
                }}
                className="min-w-0 flex-1 rounded-lg bg-transparent px-2 py-1 text-center text-[12px] tabular-nums outline-none"
                style={{
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              />
              <button
                type="button"
                onClick={() => selectFloor(Number(floorInputVal))}
                disabled={!Number.isSafeInteger(Number(floorInputVal)) || Number(floorInputVal) < 1}
                className="lindo-interactive rounded-lg px-2 py-1 text-[11.5px] disabled:opacity-50"
                style={{ color: "var(--active-chip-text)" }}
              >
                跳转
              </button>
              <button
                type="button"
                onClick={() => selectFloor(lastFloor, "last")}
                className="lindo-interactive ml-auto rounded-lg px-2.5 py-1 text-[11.5px]"
                style={{
                  backgroundColor: "var(--tonal-pill)",
                  color: "var(--ink-secondary)",
                }}
              >
                末楼
              </button>
            </div>
          </div>
        )}
        {!hideQuickReplyBar && (
          <button
            type="button"
            data-testid="reader-quick-reply-btn"
            disabled={isReplyLocked}
            onClick={() => {
              if (!isAuthorized) {
                onRequestGuestLogin("登录后回复话题", "登录后回到原帖", {kind:"reply",topic:summary.id});
                return;
              }
              onOpenComposer({
                action: "REPLY",
                topicId: summary.id,
                topicTitle: detail?.title || summary.title,
                replyToUsername: resolvedTopicOp.username || undefined,
                replyToDisplayName: resolvedTopicOp.displayName || undefined,
                replyToAvatarTemplate: resolvedTopicOp.avatarTemplate || undefined,
                replyToAnimatedAvatar: resolvedTopicOp.animatedAvatar,
              });
            }}
            title={replyLabel}
            aria-label={replyLabel}
            className={
              showLotteryQuickReplyPill
                ? "lindo-reader-glass gap-1.5 px-3 text-[12px] font-medium whitespace-nowrap"
                : "lindo-reader-glass aspect-square"
            }
          >
            {isReplyLocked ? (
              <LinDoIcons.Lock size={16} />
            ) : showLotteryQuickReplyPill ? (
              <>
                <LinDoIcons.Edit size={15} />
                <span>{lotteryQuickReplyBadge}</span>
              </>
            ) : (
              <LinDoIcons.Edit size={18} />
            )}
          </button>
        )}
      </div>

      {/* 删除回复二次确认 */}
      {deletingPost &&
        (() => {
          const dialog = (
            <ConfirmDialog
              title={`删除 #${deletingPost.postNumber} 楼回复？`}
              detail="删除后将无法恢复该楼层内容。"
              confirmLabel="删除"
              destructive
              onCancel={() => setDeletingPost(null)}
              onConfirm={async () => {
                const target = deletingPost;
                setDeletingPost(null);
                try {
                  await deletePostFloor(target.id);
                  onRemovePost?.(target.id);
                  setToastMsg("已删除该楼层");
                } catch (e: any) {
                  setToastMsg(e?.message || "删除失败");
                }
              }}
            />
          );
          return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
        })()}

      {/* 外链安全风险分级确认弹窗 */}
      {pendingExternalLink &&
        (() => {
          const modal = (
            <ExternalLinkSafetyModal
              assessment={pendingExternalLink}
              onCancel={() => setPendingExternalLink(null)}
              onConfirm={(rememberHost) => {
                const target = pendingExternalLink;
                setPendingExternalLink(null);
                if (rememberHost && target.canRememberHost && target.hostname) {
                  rememberTrustedExternalHost(target.hostname);
                }
                openUrl(target.normalizedUrl);
              }}
            />
          );
          return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
        })()}

      {/* 举报楼层原因选择弹窗 */}
      {flaggingPost &&
        (() => {
          const modal = (
            <FlagPostModal
              post={flaggingPost}
              onClose={() => setFlaggingPost(null)}
              onSubmitted={() => {
                setFlaggingPost(null);
                setToastMsg("感谢反馈，举报已提交社区版主处理");
              }}
              onTriggerVerify={onTriggerVerify}
            />
          );
          return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
        })()}

      {/* 脚注内联浮层（点击正文中 [1] 脚注引用时直接展示，绝不跳 WebView） */}
      {footnotePopover &&
        (() => {
          const popover = (
            <div
              className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-6 sm:items-center"
              onMouseDown={() => setFootnotePopover(null)}
            >
              <div
                className="w-[min(480px,92vw)] rounded-2xl p-4 shadow-2xl"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    脚注说明
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const id = footnotePopover.targetId;
                        setFootnotePopover(null);
                        const esc =
                          typeof CSS !== "undefined" && typeof CSS.escape === "function"
                            ? CSS.escape(id)
                            : id;
                        scrollContainerRef.current
                          ?.querySelector<HTMLElement>(`#${esc}`)
                          ?.scrollIntoView({ behavior: "smooth", block: "center" });
                      }}
                      className="text-[11.5px] font-medium hover:underline cursor-pointer"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      定位至文末
                    </button>
                    <button
                      type="button"
                      onClick={() => setFootnotePopover(null)}
                      className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <LinDoIcons.Close size={13} />
                    </button>
                  </div>
                </div>
                <div
                  className="lindo-cooked text-[13.5px]"
                  onClick={handleCookedClick}
                  dangerouslySetInnerHTML={{ __html: footnotePopover.html }}
                />
              </div>
            </div>
          );
          return typeof document !== "undefined" ? createPortal(popover, document.body) : popover;
        })()}

      {/* 帖子编辑历史弹窗 */}
      {revisionModal &&
        (() => {
          const modal = (
            <PostRevisionsModal
              postId={revisionModal.postId}
              postNumber={revisionModal.postNumber}
              onInspectUser={onInspectUser}
              onClose={() => setRevisionModal(null)}
            />
          );
          return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
        })()}

      {/* 点赞与表态成员弹窗 */}
      {reactionUsersModal &&
        (() => {
          const modal = (
            <ReactionUsersModal
              postId={reactionUsersModal.postId}
              initialReactionId={reactionUsersModal.initialReactionId}
              onInspectUser={onInspectUser}
              onClose={() => setReactionUsersModal(null)}
            />
          );
          return typeof document !== "undefined" ? createPortal(modal, document.body) : modal;
        })()}

      {/* 书签备注、标签与定时提醒弹窗（Portal 到 document.body） */}
      {bookmarkModalTarget && (
        <BookmarkReminderModal
          postId={bookmarkModalTarget.postId}
          postNumber={bookmarkModalTarget.postNumber}
          bookmarkableType={bookmarkModalTarget.bookmarkableType}
          topicId={bookmarkModalTarget.isTopicLevel ? summary?.id ?? null : null}
          isCurrentlyBookmarked={bookmarkModalTarget.isCurrentlyBookmarked}
          existingBookmarkId={bookmarkModalTarget.existingBookmarkId}
          initialName={bookmarkModalTarget.initialName}
          initialReminderAt={bookmarkModalTarget.initialReminderAt}
          accountUsername={currentUser?.username ?? null}
          knownBookmarkNames={(detail?.posts ?? [])
            .map((p) => p.bookmarkName)
            .concat(detail?.bookmarkName ? [detail.bookmarkName] : [])}
          onSaved={({ id, name, reminderAt }) => {
            const snap =
              bookmarkModalTarget.postSnapshot ??
              (bookmarkModalTarget.bookmarkableType === "Post"
                ? detail?.posts.find((p) => p.id === bookmarkModalTarget.postId) ?? null
                : firstPost);
            if (snap) {
              onAppendPosts(
                [
                  {
                    ...snap,
                    bookmarked: Boolean(id),
                    bookmarkId: id,
                    bookmarkName: name,
                    bookmarkReminderAt: reminderAt,
                  },
                ],
                "after"
              );
            }
            if (bookmarkModalTarget.isTopicLevel || bookmarkModalTarget.postNumber === 1) {
              onUpdateDetail?.((prev) => ({
                ...prev,
                bookmarked: Boolean(id),
                bookmarkId: id,
                bookmarkName: name,
                bookmarkReminderAt: reminderAt,
              }));
            }
            setToastMsg(id ? (reminderAt ? "已保存书签并设置提醒" : "已保存书签") : "已移除书签");
          }}
          onClose={() => setBookmarkModalTarget(null)}
        />
      )}

      {immersiveMode && immersivePopoverOpen && (
        <ImmersiveReaderTypographyPopover
          anchorRect={immersiveAnchorRect}
          fontFamily={effectiveReaderFontFamily}
          fontStep={effectiveReaderFontStep}
          widthMode={effectiveReaderWidthMode}
          paperMode={effectiveReaderPaperMode}
          onChange={handleUpdateReaderTypography}
          onExitImmersive={() => {
            setImmersivePopoverOpen(false);
            setImmersiveMode(false);
          }}
          onClose={() => setImmersivePopoverOpen(false)}
        />
      )}

      {exportModalOpen && (
        <TopicExportModal
          summary={summary}
          detail={detail}
          opUsername={resolvedTopicOp.username}
          onNotice={(msg) => setToastMsg(msg)}
          onClose={() => setExportModalOpen(false)}
        />
      )}

      {/* 轻提示 Toast */}
      {toastMsg && (
        <div
          className="pointer-events-none absolute bottom-16 left-1/2 z-40 -translate-x-1/2 rounded-full px-4 py-1.5 text-[12.5px] font-medium shadow-xl"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          {toastMsg}
        </div>
      )}
    </main>
  );
};

/* ==================== 原生可交互投票卡片组件 ==================== */
const InteractivePollCard: React.FC<{
  postId: number;
  poll: PostPollModel;
  isAuthorized: boolean;
  onRequestLogin: () => void;
  onInspectUser: (username: string) => void;
  onPollUpdated: (next: PostPollModel) => void;
  onError: (msg: string) => void;
}> = ({ postId, poll, isAuthorized, onRequestLogin, onInspectUser, onPollUpdated, onError }) => {
  const isMulti = poll.type === "multiple";
  const hasVoted = (poll.myVotes?.length ?? 0) > 0;
  const isClosed = poll.status === "closed";
  const [selectedIds, setSelectedIds] = useState<string[]>(poll.myVotes ?? []);
  const [showResults, setShowResults] = useState(
    hasVoted || isClosed || poll.results === "always"
  );
  const [busy, setBusy] = useState(false);
  const [votersByOpt, setVotersByOpt] = useState<
    Record<string, Array<{ username: string; name?: string; avatarTemplate: string }>>
  >({});
  const [loadingVotersOpt, setLoadingVotersOpt] = useState<string | null>(null);
  const [expandedVotersOpt, setExpandedVotersOpt] = useState<string | null>(null);

  const toggleOptionVoters = async (optId: string) => {
    if (expandedVotersOpt === optId) {
      setExpandedVotersOpt(null);
      return;
    }
    setExpandedVotersOpt(optId);
    if (votersByOpt[optId]) return;
    setLoadingVotersOpt(optId);
    try {
      const list = await fetchPollVoters(postId, poll.name, optId, 1);
      setVotersByOpt((prev) => ({ ...prev, [optId]: list }));
    } catch {
      setVotersByOpt((prev) => ({ ...prev, [optId]: [] }));
    } finally {
      setLoadingVotersOpt(null);
    }
  };

  useEffect(() => {
    setSelectedIds(poll.myVotes ?? []);
    if ((poll.myVotes?.length ?? 0) > 0 || poll.status === "closed") {
      setShowResults(true);
    }
  }, [poll.myVotes, poll.status]);

  const totalVotes = Math.max(
    1,
    poll.voters || poll.options.reduce((acc, o) => acc + o.votes, 0)
  );

  const toggleOption = (id: string) => {
    if (isClosed || busy) return;
    if (isMulti) {
      setSelectedIds((prev) =>
        prev.includes(id)
          ? prev.filter((x) => x !== id)
          : poll.max && prev.length >= poll.max
            ? prev
            : [...prev, id]
      );
    } else {
      setSelectedIds([id]);
    }
  };

  return (
    <div
      className="rounded-xl p-3.5"
      style={{
        backgroundColor: "var(--subtle-surface)",
        border: "0.5px solid var(--hairline)",
      }}
    >
      <div className="mb-2.5 flex items-center justify-between text-[12.5px]">
        <span
          className="flex items-center gap-1.5 font-semibold"
          style={{ color: "var(--ink-primary)" }}
        >
          <LinDoIcons.BarChartPoll size={15} style={{ color: "var(--brand-gold)" }} />
          <span>{poll.title || (isMulti ? "多选投票" : "单选投票")}</span>
        </span>
        <span className="text-[11.5px] tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
          {poll.voters} 人参与 {isClosed ? "· 已截止" : ""}
        </span>
      </div>

      <div className="space-y-2">
        {poll.options.map((opt) => {
          const checked = selectedIds.includes(opt.id);
          const pct = Math.min(100, Math.round((opt.votes / totalVotes) * 100));
          const isVotersExpanded = expandedVotersOpt === opt.id;
          const optVoters = votersByOpt[opt.id] || [];
          return (
            <div key={opt.id} className="space-y-1">
              <button
                type="button"
                disabled={isClosed || busy}
                onClick={() => toggleOption(opt.id)}
                className="relative flex w-full items-center justify-between overflow-hidden rounded-lg px-3 py-2 text-left text-[13px] transition-colors cursor-pointer disabled:cursor-default"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                {showResults && (
                  <div
                    className="pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-300"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: checked
                        ? "color-mix(in srgb, var(--brand-gold) 18%, transparent)"
                        : "color-mix(in srgb, var(--ink-tertiary) 12%, transparent)",
                    }}
                  />
                )}
                <span
                  className="relative z-10 flex items-center gap-2 font-medium"
                  style={{ color: "var(--ink-primary)" }}
                >
                  {checked && (
                    <LinDoIcons.Check size={13.5} style={{ color: "var(--brand-gold)" }} />
                  )}
                  <span dangerouslySetInnerHTML={{ __html: prepareCookedHtmlCached(opt.html) }} />
                </span>
                {showResults && (
                  <span
                    className="relative z-10 ml-2 shrink-0 text-[11.5px] font-semibold tabular-nums"
                    style={{ color: checked ? "var(--brand-gold)" : "var(--ink-secondary)" }}
                  >
                    {pct}% ({opt.votes})
                  </span>
                )}
              </button>
              {showResults && poll.isPublic && opt.votes > 0 && (
                <div className="px-1">
                  <button
                    type="button"
                    onClick={() => void toggleOptionVoters(opt.id)}
                    className="text-[11px] tabular-nums hover:underline cursor-pointer"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {isVotersExpanded ? "收起投票名单" : `查看 ${opt.votes} 位投票成员`}
                  </button>
                  {isVotersExpanded && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 pb-1">
                      {loadingVotersOpt === opt.id ? (
                        <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                          加载中...
                        </span>
                      ) : optVoters.length === 0 ? (
                        <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                          暂无公开投票名单
                        </span>
                      ) : (
                        optVoters.map((v) => (
                          <button
                            key={v.username}
                            type="button"
                            onClick={() => onInspectUser(v.username)}
                            className="inline-flex items-center gap-1 rounded-full py-0.5 pl-1 pr-2 text-[11px] hover:underline cursor-pointer"
                            style={{
                              backgroundColor: "var(--card-surface)",
                              border: "0.5px solid var(--hairline)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <AvatarWithFlair
                              username={v.username}
                              avatarTemplate={v.avatarTemplate}
                              sizePx={15}
                            />
                            <span>{v.username}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {!isClosed && (
            <button
              type="button"
              disabled={busy || selectedIds.length === 0}
              onClick={async () => {
                if (!isAuthorized) {
                  onRequestLogin();
                  return;
                }
                setBusy(true);
                try {
                  const res = await voteInPoll(postId, poll.name, selectedIds);
                  if (res.poll) onPollUpdated(res.poll);
                  setShowResults(true);
                } catch (e: any) {
                  onError(e?.message || "投票失败");
                } finally {
                  setBusy(false);
                }
              }}
              className="rounded-full px-3.5 py-1 text-[12px] font-bold cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: "var(--publish-btn-bg)",
                color: "var(--publish-btn-fg)",
              }}
            >
              {busy ? "提交中..." : hasVoted ? "更新投票" : "提交投票"}
            </button>
          )}
          {!isClosed && hasVoted && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const next = await removePollVote(postId, poll.name);
                  if (next) onPollUpdated(next);
                  setSelectedIds([]);
                } catch (e: any) {
                  onError(e?.message || "撤回投票失败");
                } finally {
                  setBusy(false);
                }
              }}
              className="lindo-interactive rounded-full px-2.5 py-1 text-[12px]"
              style={{ color: "var(--ink-secondary)" }}
            >
              撤回投票
            </button>
          )}
        </div>

        {poll.results === "always" && !isClosed && (
          <button
            type="button"
            onClick={() => setShowResults((v) => !v)}
            className="text-[11.8px] hover:underline cursor-pointer"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {showResults ? "隐藏结果" : "查看结果"}
          </button>
        )}
      </div>
    </div>
  );
};

/* ==================== 原生楼层举报弹窗（对齐官方 Discourse POST /post_actions.json） ==================== */
const FLAG_REASON_OPTIONS: Array<{
  id: 8 | 4 | 3 | 7;
  title: string;
  desc: string;
}> = [
  {
    id: 8,
    title: "垃圾广告",
    desc: "商业硬广、推广引流、无意义刷屏或疑似机器人账号",
  },
  {
    id: 4,
    title: "不当内容",
    desc: "不友善言论、人身攻击、恶意引战或违反社区准则",
  },
  {
    id: 3,
    title: "偏离主题",
    desc: "与当前话题讨论主旨无关或灌水偏楼",
  },
  {
    id: 7,
    title: "其他问题（上报版主）",
    desc: "需要社区版主介入审核的其他违规情况（请填写简要说明）",
  },
];

const FlagPostModal: React.FC<{
  post: PostItemModel;
  onClose: () => void;
  onSubmitted: () => void;
  onTriggerVerify: () => void;
}> = ({ post, onClose, onSubmitted, onTriggerVerify }) => {
  const [selectedType, setSelectedType] = useState<8 | 4 | 3 | 7>(4);
  const [customMessage, setCustomMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const needsDetail = selectedType === 7;
  const canSubmit = !submitting && (!needsDetail || customMessage.trim().length >= 10);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await flagPost(
        post.id,
        selectedType,
        needsDetail ? customMessage.trim() : undefined
      );
      onSubmitted();
    } catch (err: any) {
      if (err instanceof SiteError && err.isVerification) {
        return;
      }
      setErrorMsg(err?.message || "举报提交未成功，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-[430px] max-w-full rounded-2xl p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
              举报 #{post.postNumber} 楼
            </div>
            <div className="mt-0.5 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
              发言人 @{post.username} · 举报将匿名提交至社区版主队列
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Close size={15} />
          </button>
        </div>

        <div className="mt-3.5 space-y-2">
          {FLAG_REASON_OPTIONS.map((opt) => {
            const active = selectedType === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedType(opt.id);
                  setErrorMsg(null);
                }}
                className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="mt-1 box-border flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full transition-colors"
                  style={{
                    border: active
                      ? "1.5px solid var(--brand-gold)"
                      : "1.5px solid var(--ink-tertiary)",
                  }}
                >
                  {active && (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: "var(--brand-gold)" }}
                    />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className="text-[13px] font-semibold"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    {opt.title}
                  </div>
                  <div
                    className="mt-0.5 text-[11.5px] leading-snug"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    {opt.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {needsDetail && (
          <div className="mt-3">
            <textarea
              rows={3}
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              placeholder="请补充具体原因（至少 10 个字，方便版主快速核实）..."
              className="w-full resize-none rounded-xl bg-transparent px-3 py-2 text-[12.5px] outline-none"
              style={{
                backgroundColor: "var(--subtle-surface)",
                border: "0.5px solid var(--hairline)",
                color: "var(--ink-primary)",
              }}
            />
            <div className="mt-1 text-right text-[11px] tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
              {customMessage.trim().length} / 至少 10 字
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            className="mt-3 rounded-xl px-3 py-2 text-[12px]"
            style={{
              backgroundColor: "var(--error-bg)",
              border: "0.5px solid var(--error-border)",
              color: "var(--error-fg)",
            }}
          >
            {errorMsg}
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="lindo-interactive rounded-full px-4 py-1.5 text-[12.5px] font-medium"
            style={{ color: "var(--ink-secondary)" }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={handleSubmit}
            className="rounded-full px-4 py-1.5 text-[12.8px] font-semibold cursor-pointer disabled:opacity-45"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            {submitting ? "提交中..." : "提交举报"}
          </button>
        </div>
      </div>
    </div>
  );
};
