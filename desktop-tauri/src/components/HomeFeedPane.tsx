import { BrandMarkIcon, MascotIllustration } from "./MascotIllustration";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  CategoryMeta,
  CustomTopDateRange,
  CustomTopOrder,
  FeedSort,
  TopPeriod,
  TopicSummary,
  UserProfile,
} from "../lib/types";
import {
  type BrowseTagSuggestion,
  handleTitlebarMouseDown,
  markManualRetryIntent,
  normalizeBrowseTagInput,
  searchBrowseTags,
  useServerWait,
} from "../lib/api";
import { isImeComposingEvent } from "../lib/imeGuard";
import { useImeSearchInput } from "../lib/imeSearch";
import { usePaneHeader } from "../lib/usePaneHeader";
import { forumRecoveryAction, shouldOfferManualVerifyEscape } from "../lib/verificationStatus";
import {
  formatCompactCount,
  formatRelativeTime,
  resolveCategoryVisual,
} from "../lib/palette";
import { resolveDiscourseTopicUnread } from "../lib/topicReadState";
import { formatPendingFeedBannerText } from "../lib/pendingFeedState";
import {
  LinDoCategoryBadge,
  LinDoIcons,
  LinDoTopicTagChip,
  resolveOfficialCategoryVisual,
  resolveOfficialTagVisual,
} from "./LinDoIcons";
import { AvatarWithFlair, PanelRightToggleIcon, SmoothRefreshIcon } from "./SecondaryScreens";

interface HomeFeedPaneProps {
  showHomeMotto?: boolean;
  openTopicBar?: React.ReactNode;
  topics: TopicSummary[];
  categories: CategoryMeta[];
  currentSort: FeedSort;
  topPeriod: TopPeriod;
  selectedCategoryId: number | null;
  selectedTag: string | null;
  selectedTopicId: number | null;
  isAuthorized: boolean;
  currentUser: UserProfile | null;
  unreadNotificationCount: number;
  pendingNewCount: number;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasMore: boolean;
  errorMessage: string | null;
  errorIsChallenge429?: boolean;
  retryAt?: number;
  loadMoreError: string | null;
  loadMoreErrorIsChallenge429?: boolean;
  loadMoreRetryAt?: number;
  cfAttentionNeeded?: boolean;
  isCompact: boolean;
  defaultSearchExpanded?: boolean;
  readFloors: Record<string, number>;
  onSelectSort: (sort: FeedSort) => void;
  onSelectTopPeriod: (period: TopPeriod) => void;
  onSelectCategory: (categoryId: number | null) => void;
  onSelectTag: (tag: string | null) => void;
  onSearchTags?: (query: string) => Promise<BrowseTagSuggestion[]>;
  onSelectTopic: (
    topic: TopicSummary,
    resumeFloor?: number | null,
    opts?: { newTab?: boolean }
  ) => void;
  onRefresh: () => void;
  onApplyPendingNew: () => void;
  onLoadMore: () => void;
  onToggleCompact: () => void;
  onOpenSearch?: () => void;
  onOpenNotifications: () => void;
  onOpenAuth: () => void;
  onTriggerVerify: () => void;
  networkSettings?: React.ReactNode;
  readerCollapsed?: boolean;
  winCaptionInset?: boolean;
  centeredFeedMaxWidthPx?: number;
  scrollToTopNonce?: number;
  onToggleReaderCollapse?: () => void;
  keepOpenTopics?: boolean;
  pendingFeedNewTopicsOnly?: boolean;
  customTopMode?: boolean;
  customTopAppliedRange?: CustomTopDateRange | null;
  onToggleCustomTopMode?: (active: boolean) => void;
  onApplyCustomTopRange?: (range: CustomTopDateRange) => void;
  onRequestCustomTopGuestLogin?: () => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  topHeaderCollapsed?: boolean;
  onToggleTopHeader?: () => void;
}

const POPULAR_BROWSE_TAGS: readonly string[] = [
  "人工智能",
  "OpenAI",
  "Claude",
  "Docker",
  "Linux",
  "开源项目",
  "Cursor",
  "DeepSeek",
  "VPS",
  "自建服务",
  "纯水",
  "福利",
  "抽奖",
];

const SORT_TABS: Array<{ key: FeedSort; label: string; title: string; authOnly?: boolean }> = [
  { key: "latest", label: "动态", title: "按最新回复与发布时间排序" },
  { key: "top", label: "热门", title: "按热度与互动排行" },
  { key: "new", label: "新帖", title: "近期新发布且尚未浏览的话题", authOnly: true },
  { key: "unread", label: "未读", title: "已跟踪或关注的话题新回复", authOnly: true },
  { key: "follow", label: "关注", title: "关注佬友的最新动态", authOnly: true },
];

const TOP_PERIODS: Array<{ key: TopPeriod; label: string }> = [
  { key: "daily", label: "今日" },
  { key: "weekly", label: "本周" },
  { key: "monthly", label: "本月" },
  { key: "quarterly", label: "本季" },
  { key: "yearly", label: "今年" },
  { key: "all", label: "全部" },
];

const CUSTOM_TOP_ORDERS: Array<{ key: CustomTopOrder; label: string }> = [
  { key: "likes", label: "按赞数" },
  { key: "views", label: "按浏览量" },
  { key: "posts", label: "按回复数" },
];

function defaultDateIsoOffset(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 10);
}

interface FeedTopicRowProps {
  topic: TopicSummary;
  selected: boolean;
  locatedFlash: boolean;
  hideBottomDivider: boolean;
  isCompact: boolean;
  isReadDimmed: boolean;
  isUnread: boolean;
  currentSort: FeedSort;
  keepOpenTopics?: boolean;
  onSelectTopic: (
    topic: TopicSummary,
    resumeFloor?: number | null,
    opts?: { newTab?: boolean }
  ) => void;
}

const FeedTopicRow: React.FC<FeedTopicRowProps> = React.memo(
  ({
    topic,
    selected,
    locatedFlash,
    hideBottomDivider,
    isCompact,
    isReadDimmed,
    isUnread,
    currentSort,
    keepOpenTopics = false,
    onSelectTopic,
  }) => {
    const catVis = resolveCategoryVisual(topic.categoryName || "", topic.categoryColorHex);
    const authorName = topic.originalPoster.name?.trim() || topic.originalPoster.username;
    const catLen = (topic.categoryName || "").length;
    const firstTwoTagsLen = (topic.tags[0]?.length ?? 0) + (topic.tags[1]?.length ?? 0);
    const maxLooseTags = catLen >= 7 || firstTwoTagsLen >= 8 ? 2 : 3;
    const visibleLooseTags = topic.tags.slice(0, maxLooseTags);
    const hiddenLooseTagCount = Math.max(0, topic.tags.length - visibleLooseTags.length);
    const solvedBadge = topic.hasAcceptedAnswer && (
      <span
        title="已采纳最佳解答"
        role="img"
        aria-label="已解答"
        className={`inline-flex shrink-0 align-[-0.18em] leading-none transition-opacity ${isCompact ? "" : "ml-1"} ${isReadDimmed && !selected ? "opacity-65" : "opacity-92"}`}
      >
        <LinDoIcons.CheckCircleFilled size="1.15em" style={{ color: "var(--solved-fg)" }} />
      </span>
    );

    return (
      <>
        <div
          data-topic-id={topic.id}
          data-selected={selected ? "true" : "false"}
          onMouseDown={(e) => {
            if (e.button === 1 && keepOpenTopics) {
              e.preventDefault();
            }
          }}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              onSelectTopic(topic, undefined, { newTab: true });
            }
          }}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) {
              onSelectTopic(topic, undefined, { newTab: true });
            } else {
              onSelectTopic(topic);
            }
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectTopic(topic);
            }
          }}
          className={`lindo-feed-card cursor-pointer select-none flex text-left ${
            isCompact
              ? "mx-2 my-[1px] items-center gap-2.5 rounded-lg px-2.5 py-2"
              : "mx-2.5 my-[2px] items-start gap-3 rounded-xl px-3 py-[13px]"
          }`}
          style={
            selected
              ? {
                  backgroundColor: locatedFlash
                    ? "color-mix(in srgb, var(--selected-card-bg) 84%, var(--brand-gold) 16%)"
                    : "var(--selected-card-bg)",
                }
              : undefined
          }
        >
          <AvatarWithFlair
            username={topic.originalPoster.username}
            avatarTemplate={topic.originalPoster.avatarTemplate}
            animatedAvatar={topic.originalPoster.animatedAvatar}
            primaryGroupName={topic.originalPoster.primaryGroupName}
            flair={topic.originalPoster.flair}
            sizePx={isCompact ? 36 : 38}
            className={isCompact ? "shrink-0" : "mt-0.5 shrink-0"}
          />

          {isCompact ? (
            /* 紧凑模式：大厂信息流主标题 15px SemiBold（消除标题小于正文的倒挂）+ 清晰 12px 元信息 */
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div
                  className="lindo-feed-title flex min-w-0 flex-1 items-center gap-1 text-[15px] font-semibold leading-[1.4]"
                  style={{
                    color:
                      isReadDimmed && !selected
                        ? "color-mix(in srgb, var(--ink-primary) 72%, var(--ink-tertiary))"
                        : "var(--ink-primary)",
                  }}
                >
                  {topic.closed && (
                    <LinDoIcons.Lock
                      size={12.5}
                      className="shrink-0"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                  )}
                  <span className="truncate">{topic.title}</span>
                  {solvedBadge}
                  {isUnread && (
                    <span
                      className="ml-0.5 h-[5.5px] w-[5.5px] shrink-0 rounded-full opacity-75"
                      style={{ backgroundColor: "var(--brand-gold)" }}
                    />
                  )}
                </div>
              </div>

              <div
                className="mt-1.5 flex items-center justify-between gap-2 text-[12px] tabular-nums leading-none"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                  {topic.categoryName && (
                    <LinDoCategoryBadge
                      name={topic.categoryName}
                      fallbackColor={catVis.dotColor}
                      iconSize={12}
                      className="text-[12px]"
                    />
                  )}
                  {topic.tags.slice(0, 2).map((tg) => (
                    <LinDoTopicTagChip key={tg} tag={tg} compact />
                  ))}
                  {topic.tags.length > 2 && (
                    <span className="shrink-0 text-[11.5px] font-medium">
                      +{topic.tags.length - 2}
                    </span>
                  )}
                </span>

                <span className="flex shrink-0 items-center gap-2">
                  <span className="inline-flex items-center gap-[3px]">
                    <LinDoIcons.MessageCircle size={13} />
                    <span>{formatCompactCount(topic.replyCount)}</span>
                  </span>
                  {topic.lastPostedAt && (
                    <span>{formatRelativeTime(topic.lastPostedAt)}</span>
                  )}
                </span>
              </div>
            </div>
          ) : (
            /* 宽松模式：大厂信息流主标题 16px SemiBold 高于正文一层，视觉扫读层级清晰 */
            <div className="min-w-0 flex-1">
              <div
                className="lindo-feed-title line-clamp-2 text-[16px] font-semibold leading-[1.45]"
                style={{
                  color:
                    isReadDimmed && !selected
                      ? "color-mix(in srgb, var(--ink-primary) 82%, var(--ink-secondary))"
                      : "var(--ink-primary)",
                }}
              >
                {topic.closed && (
                  <LinDoIcons.Lock
                    size={13}
                    className="mr-1 inline-block align-[-1.5px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  />
                )}
                <span>{topic.title}</span>
                {solvedBadge}
                {isUnread && (
                  <span
                    className="ml-1.5 inline-block h-[5.5px] w-[5.5px] rounded-full align-middle opacity-75"
                    style={{ backgroundColor: "var(--brand-gold)" }}
                  />
                )}
              </div>

              {(topic.categoryName || topic.tags.length > 0) && (
                <div className="mt-1.5 flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                  {topic.categoryName && (
                    <LinDoCategoryBadge
                      name={topic.categoryName}
                      fallbackColor={catVis.dotColor}
                      iconSize={12}
                      className="mr-0.5 shrink-0 text-[11.8px]"
                    />
                  )}
                  {visibleLooseTags.map((tg) => (
                    <LinDoTopicTagChip key={tg} tag={tg} />
                  ))}
                  {hiddenLooseTagCount > 0 && (
                    <span
                      className="shrink-0 text-[11px] font-medium tabular-nums"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      +{hiddenLooseTagCount}
                    </span>
                  )}
                </div>
              )}

              {currentSort === "follow" && topic.excerpt && (
                <p
                  className="mt-1.5 line-clamp-2 text-[12.8px] leading-relaxed"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  {topic.excerpt}
                </p>
              )}

              <div
                className="mt-2 flex items-center justify-between gap-2 text-[12px] tabular-nums"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <span className="truncate">
                  <span className="font-medium">{authorName}</span>
                  {topic.lastPostedAt ? ` · ${formatRelativeTime(topic.lastPostedAt)}` : ""}
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="inline-flex items-center gap-[3px]">
                    <LinDoIcons.Heart size={13.5} />
                    <span>{formatCompactCount(topic.likeCount)}</span>
                  </span>
                  <span className="inline-flex items-center gap-[3px]">
                    <LinDoIcons.MessageCircle size={13.5} />
                    <span>{formatCompactCount(topic.replyCount)}</span>
                  </span>
                  {topic.views > 0 && (
                    <span className="inline-flex items-center gap-[3px]">
                      <LinDoIcons.Eye size={13.5} />
                      <span>{formatCompactCount(topic.views)}</span>
                    </span>
                  )}
                </span>
              </div>
            </div>
          )}
        </div>
        <div
          className={isCompact ? "lindo-divider-feed-compact" : "lindo-divider-feed"}
          style={{ opacity: hideBottomDivider ? 0 : 1 }}
        />
      </>
    );
  }
);

export const HomeFeedPane: React.FC<HomeFeedPaneProps> = ({
  showHomeMotto = false,
  openTopicBar,
  topics,
  categories,
  currentSort,
  topPeriod,
  selectedCategoryId,
  selectedTag,
  selectedTopicId,
  isAuthorized,
  pendingNewCount,
  isLoading,
  isLoadingMore,
  hasMore,
  errorMessage,
  errorIsChallenge429 = false,
  retryAt = 0,
  loadMoreError,
  loadMoreErrorIsChallenge429 = false,
  loadMoreRetryAt = 0,
  isCompact,
  readFloors,
  onSelectSort,
  onSelectTopPeriod,
  onSelectCategory,
  onSelectTag,
  onSearchTags = searchBrowseTags,
  onSelectTopic,
  onRefresh,
  onApplyPendingNew,
  onLoadMore,
  onToggleCompact,
  onOpenAuth,
  onTriggerVerify,
  networkSettings,
  readerCollapsed = false,
  winCaptionInset = false,
  centeredFeedMaxWidthPx,
  scrollToTopNonce = 0,
  onToggleReaderCollapse,
  keepOpenTopics = false,
  pendingFeedNewTopicsOnly = false,
  customTopMode,
  customTopAppliedRange = null,
  onToggleCustomTopMode,
  onApplyCustomTopRange,
  onRequestCustomTopGuestLogin,
  sidebarCollapsed = false,
  onToggleSidebar,
  topHeaderCollapsed = false,
  onToggleTopHeader,
}) => {
  const [localCustomTopMode, setLocalCustomTopMode] = useState(false);
  const effectiveCustomTopMode = customTopMode ?? localCustomTopMode;
  const [customAfterDraft, setCustomAfterDraft] = useState<string>(
    () => customTopAppliedRange?.after || defaultDateIsoOffset(30)
  );
  const [customBeforeDraft, setCustomBeforeDraft] = useState<string>(
    () => customTopAppliedRange?.before || defaultDateIsoOffset(0)
  );
  const [customOrderDraft, setCustomOrderDraft] = useState<CustomTopOrder>(
    () => customTopAppliedRange?.order || "likes"
  );
  useEffect(() => {
    if (!customTopAppliedRange) return;
    if (customTopAppliedRange.after) setCustomAfterDraft(customTopAppliedRange.after);
    if (customTopAppliedRange.before) setCustomBeforeDraft(customTopAppliedRange.before);
    if (customTopAppliedRange.order) setCustomOrderDraft(customTopAppliedRange.order);
  }, [customTopAppliedRange]);
  const [catDrawerOpen, setCatDrawerOpen] = useState(false);
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);
  const [tagDraftEditedSinceOpen, setTagDraftEditedSinceOpen] = useState(false);
  const tagSearchInput = useImeSearchInput("");
  const tagDraft = tagSearchInput.inputValue;
  const [remoteTagSuggestions, setRemoteTagSuggestions] = useState<BrowseTagSuggestion[]>([]);
  const [tagSearchLoading, setTagSearchLoading] = useState(false);
  const [focusedParentCatId, setFocusedParentCatId] = useState<number | null>(null);
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [selectedOffscreenDir, setSelectedOffscreenDir] = useState<"above" | "below" | null>(null);
  const [locatedFlashId, setLocatedFlashId] = useState<number | null>(null);
  const locateFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const tagInputSelectOnOpenRef = useRef(false);
  const tagSearchSeqRef = useRef(0);
  const onSearchTagsRef = useRef(onSearchTags);
  onSearchTagsRef.current = onSearchTags;
  const header = usePaneHeader();
  const sentinelRef = useRef<HTMLDivElement | null>(null);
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

  const cleanTagQuery = useMemo(() => normalizeBrowseTagInput(tagDraft), [tagDraft]);
  const cleanCommittedTagQuery = useMemo(
    () => normalizeBrowseTagInput(tagSearchInput.committedValue),
    [tagSearchInput.committedValue]
  );
  const cleanSelectedTag = useMemo(
    () => (selectedTag ? normalizeBrowseTagInput(selectedTag) : ""),
    [selectedTag]
  );
  const effectiveTagSearchQuery = useMemo(() => {
    if (
      !tagDraftEditedSinceOpen &&
      cleanSelectedTag &&
      cleanCommittedTagQuery.toLowerCase() === cleanSelectedTag.toLowerCase()
    ) {
      return "";
    }
    return cleanCommittedTagQuery;
  }, [tagDraftEditedSinceOpen, cleanSelectedTag, cleanCommittedTagQuery]);

  const localTagSuggestions = useMemo<string[]>(() => {
    const counts = new Map<string, { name: string; freq: number; order: number }>();
    let order = 0;
    for (const topic of topics) {
      for (const rawTag of topic.tags) {
        const clean = normalizeBrowseTagInput(rawTag);
        if (!clean) continue;
        const key = clean.toLowerCase();
        const existing = counts.get(key);
        if (existing) {
          existing.freq += 1;
        } else {
          counts.set(key, { name: clean, freq: 1, order: order++ });
        }
      }
    }
    const sortedTopicTags = Array.from(counts.values())
      .sort((a, b) => (b.freq !== a.freq ? b.freq - a.freq : a.order - b.order))
      .map((entry) => entry.name);

    const seen = new Set(sortedTopicTags.map((t) => t.toLowerCase()));
    const combined = [...sortedTopicTags];
    for (const popular of POPULAR_BROWSE_TAGS) {
      const key = popular.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(popular);
      }
    }
    return combined;
  }, [topics]);

  const mergedTagSuggestions = useMemo<BrowseTagSuggestion[]>(() => {
    const qLower = effectiveTagSearchQuery.toLowerCase();
    const matchedLocal = qLower
      ? localTagSuggestions
          .filter((name) => name.toLowerCase().includes(qLower))
          .sort((a, b) => {
            const aPrefix = a.toLowerCase().startsWith(qLower) ? 0 : 1;
            const bPrefix = b.toLowerCase().startsWith(qLower) ? 0 : 1;
            return aPrefix - bPrefix;
          })
      : localTagSuggestions.slice(0, 16);

    const remoteByKey = new Map<string, BrowseTagSuggestion>();
    for (const item of remoteTagSuggestions) {
      const clean = normalizeBrowseTagInput(item.name);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!remoteByKey.has(key)) {
        remoteByKey.set(key, { name: clean, count: item.count > 0 ? item.count : 0 });
      }
    }

    const out: BrowseTagSuggestion[] = [];
    const seen = new Set<string>();
    for (const localName of matchedLocal) {
      const key = localName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const remoteMatch = remoteByKey.get(key);
      out.push(remoteMatch ?? { name: localName, count: 0 });
    }
    if (qLower) {
      for (const [key, item] of remoteByKey.entries()) {
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    return out.slice(0, 20);
  }, [effectiveTagSearchQuery, localTagSuggestions, remoteTagSuggestions]);

  useEffect(() => {
    if (!tagDrawerOpen) return;
    const input = tagInputRef.current;
    if (!input) return;
    input.focus();
    if (tagInputSelectOnOpenRef.current) {
      input.select();
      tagInputSelectOnOpenRef.current = false;
    }
  }, [tagDrawerOpen]);

  useEffect(() => {
    if (!tagDrawerOpen || !effectiveTagSearchQuery) {
      tagSearchSeqRef.current += 1;
      setRemoteTagSuggestions([]);
      setTagSearchLoading(false);
      return;
    }
    const seq = ++tagSearchSeqRef.current;
    setTagSearchLoading(true);
    const timer = setTimeout(() => {
      Promise.resolve(onSearchTagsRef.current(effectiveTagSearchQuery))
        .then((res) => {
          if (tagSearchSeqRef.current !== seq) return;
          setRemoteTagSuggestions(Array.isArray(res) ? res : []);
          setTagSearchLoading(false);
        })
        .catch(() => {
          if (tagSearchSeqRef.current !== seq) return;
          setRemoteTagSuggestions([]);
          setTagSearchLoading(false);
        });
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [tagDrawerOpen, effectiveTagSearchQuery]);

  const openTagDrawer = (prefill: string, selectAll: boolean) => {
    setCatDrawerOpen(false);
    setTagDraftEditedSinceOpen(false);
    tagSearchInput.setDirect(prefill);
    tagInputSelectOnOpenRef.current = selectAll;
    if (tagDrawerOpen) {
      const input = tagInputRef.current;
      if (input) {
        input.focus();
        if (selectAll) {
          queueMicrotask(() => input.select());
        }
      }
    } else {
      setTagDrawerOpen(true);
    }
  };

  const submitTagSelection = (rawTag: string) => {
    const nextTag = normalizeBrowseTagInput(rawTag);
    if (!nextTag) return;
    const currentClean = selectedTag ? normalizeBrowseTagInput(selectedTag) : null;
    setTagDrawerOpen(false);
    if (currentClean !== nextTag) {
      const el = scrollRef.current;
      if (el) {
        if (typeof el.scrollTo === "function") {
          el.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          el.scrollTop = 0;
        }
      }
      onSelectTag(nextTag);
    }
  };

  useEffect(() => {
    if (!scrollToTopNonce) return;
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      el.scrollTop = 0;
    }
  }, [scrollToTopNonce]);

  // Infinite scroll sentinel
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || !topics.length || !hasMore || isLoading || isLoadingMore || loadMoreError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMore();
        }
      },
      { root, rootMargin: "260px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, isLoading, isLoadingMore, loadMoreError, onLoadMore, topics.length]);

  const visibleSorts = useMemo(
    () => SORT_TABS.filter((s) => !s.authOnly || isAuthorized),
    [isAuthorized]
  );

  const parentCategories = useMemo(() => {
    const seenNames = new Set<string>();
    const deduped: typeof categories = [];
    for (const c of categories) {
      if (c.parentId) continue;
      const key = c.name.trim();
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      deduped.push(c);
    }
    return deduped;
  }, [categories]);

  const activeCategory = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) ?? null,
    [categories, selectedCategoryId]
  );

  const effectiveParentId =
    focusedParentCatId ?? activeCategory?.parentId ?? activeCategory?.id ?? null;

  const subCategories = useMemo(
    () => (effectiveParentId ? categories.filter((c) => c.parentId === effectiveParentId) : []),
    [categories, effectiveParentId]
  );

  const { pinnedTopics, regularTopics } = useMemo(() => {
    const pinned: TopicSummary[] = [];
    const regular: TopicSummary[] = [];
    for (const t of topics) {
      if (t.pinned && !selectedCategoryId && !selectedTag && currentSort === "latest") {
        pinned.push(t);
      } else {
        regular.push(t);
      }
    }
    return { pinnedTopics: pinned, regularTopics: regular };
  }, [topics, selectedCategoryId, selectedTag, currentSort]);

  const selectedInList = useMemo(
    () => selectedTopicId !== null && topics.some((t) => t.id === selectedTopicId),
    [topics, selectedTopicId]
  );

  // Zero-jank IntersectionObserver: tracks ONLY whether the single selected topic row is visible in the viewport (0 scroll listeners!)
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !selectedTopicId || !selectedInList || isLoading) {
      setSelectedOffscreenDir(null);
      return;
    }
    const isCollapsedPinned =
      !pinnedExpanded && pinnedTopics.some((p) => p.id === selectedTopicId);
    const targetEl = isCollapsedPinned
      ? root.querySelector<HTMLElement>('[data-pinned-bar="1"]')
      : root.querySelector<HTMLElement>(`[data-topic-id="${selectedTopicId}"]`);
    if (!targetEl) {
      setSelectedOffscreenDir(null);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting) {
          setSelectedOffscreenDir(null);
        } else {
          const rootTop = entry.rootBounds?.top ?? root.getBoundingClientRect().top;
          setSelectedOffscreenDir(entry.boundingClientRect.top < rootTop ? "above" : "below");
        }
      },
      { root, rootMargin: `-${header.height}px 0px 0px`, threshold: 0.15 }
    );
    observer.observe(targetEl);
    return () => observer.disconnect();
  }, [selectedTopicId, selectedInList, isLoading, isCompact, pinnedExpanded, pinnedTopics, regularTopics.length, header.height]);

  useEffect(() => {
    return () => {
      if (locateFlashTimerRef.current) clearTimeout(locateFlashTimerRef.current);
    };
  }, []);

  const handleLocateSelectedTopic = () => {
    const root = scrollRef.current;
    if (!root || !selectedTopicId) return;

    const triggerFlash = () => {
      setLocatedFlashId(selectedTopicId);
      if (locateFlashTimerRef.current) clearTimeout(locateFlashTimerRef.current);
      locateFlashTimerRef.current = setTimeout(() => {
        setLocatedFlashId((cur) => (cur === selectedTopicId ? null : cur));
      }, 950);
    };

    const inPinned = pinnedTopics.some((p) => p.id === selectedTopicId);
    if (inPinned && !pinnedExpanded) {
      if (pinnedTopics[0]?.id !== selectedTopicId) {
        setPinnedExpanded(true);
        requestAnimationFrame(() => {
          root
            .querySelector<HTMLElement>(`[data-topic-id="${selectedTopicId}"]`)
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
          triggerFlash();
        });
      } else {
        root.scrollTo({ top: 0, behavior: "smooth" });
        triggerFlash();
      }
      return;
    }

    const el = root.querySelector<HTMLElement>(`[data-topic-id="${selectedTopicId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      triggerFlash();
    }
  };

  const feedRecoveryAction = forumRecoveryAction(errorMessage);
  const moreRecoveryAction = forumRecoveryAction(loadMoreError);

  const feedWait = useServerWait(errorMessage ? retryAt : 0);
  const moreWait = useServerWait(loadMoreError ? loadMoreRetryAt : 0);
  const showFeedVerifyEscape = shouldOfferManualVerifyEscape({
    message: errorMessage,
    isChallenge429: errorIsChallenge429,
    retrySecs: feedWait.seconds,
    retryAt,
  });
  const showMoreVerifyEscape = shouldOfferManualVerifyEscape({
    message: loadMoreError,
    isChallenge429: loadMoreErrorIsChallenge429,
    retrySecs: moreWait.seconds,
    retryAt: loadMoreRetryAt,
  });

  const centeredTrackStyle = centeredFeedMaxWidthPx
    ? { maxWidth: `${centeredFeedMaxWidthPx}px` }
    : undefined;

  const headerActionButtons = (
    <>
      {!isAuthorized && (
        <button
          type="button"
          onClick={onOpenAuth}
          className="lindo-interactive mr-1 rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold"
          style={{ color: "var(--active-chip-text)" }}
        >
          登录
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
          onRefresh();
        }}
        title={`刷新列表 (${modKey}R)`}
        className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
        style={{ color: "var(--ink-secondary)" }}
      >
        <SmoothRefreshIcon spinning={isLoading} failed={Boolean(errorMessage)} size={19} />
      </button>

      <button
        type="button"
        onClick={onToggleCompact}
        title={isCompact ? "切换宽松列表视图" : "切换紧凑列表视图"}
        className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
        style={{ color: "var(--ink-secondary)" }}
      >
        {isCompact ? (
          <LinDoIcons.LayoutCards size={18} />
        ) : (
          <LinDoIcons.LayoutCompact size={18} />
        )}
      </button>

      {onToggleReaderCollapse && (
        <button
          type="button"
          onClick={onToggleReaderCollapse}
          title={readerCollapsed ? `展开右侧阅读栏 (${modKey}←)` : `收起右侧阅读栏，居中浏览 (${modKey}→)`}
          aria-label={readerCollapsed ? "展开右侧阅读栏" : "收起右侧阅读栏"}
          aria-pressed={readerCollapsed}
          className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
          style={{ color: "var(--ink-secondary)" }}
        >
          <PanelRightToggleIcon collapsed={readerCollapsed} size={16} />
        </button>
      )}
    </>
  );

  const topBar = (
    <div ref={header.ref} className="pointer-events-none sticky top-0 z-20 flex shrink-0 flex-col">
      <div
        onMouseDown={handleTitlebarMouseDown}
        className="lindo-feed-header lindo-hairline-b pointer-events-auto select-none"
      >
        <div className="lindo-feed-centered-track px-4 pt-3 pb-2" style={centeredTrackStyle}>
        {!topHeaderCollapsed && (
        <div
          data-testid="home-top-header-row"
          className={`lindo-feed-topbar-row flex items-center justify-between gap-2${
            winCaptionInset ? " lindo-win-top-edge" : ""
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <BrandMarkIcon sizePx={30} alt="Lindo" className="shrink-0" />
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="text-[18.5px] font-extrabold tracking-tight leading-none">
                <span style={{ color: "var(--ink-primary)" }}>Lin</span>
                <span style={{ color: "var(--logo-do)" }}>do</span>
              </span>
              {showHomeMotto && <span
                className="truncate text-[11px] font-normal tracking-[0.03em]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                真诚 · 友善 · 团结 · 专业
              </span>}
            </div>
          </div>

          <div className="lindo-no-drag flex shrink-0 items-center gap-0.5">
            {headerActionButtons}
          </div>
        </div>
        )}

        {/* 2. 排序标签栏（完整展示「动态 · 热门 · 新帖 · 未读 · 关注」，绝不截断）与分类切换 */}
        <div
          data-testid="home-sort-row"
          className={`${
            topHeaderCollapsed
              ? `lindo-feed-topbar-row${winCaptionInset ? " lindo-win-top-edge" : ""}`
              : "lindo-no-drag mt-2.5"
          } flex items-center justify-between gap-2`}
        >
          <div className={`${topHeaderCollapsed ? "" : "lindo-no-drag "}no-scrollbar flex flex-1 items-center gap-4 overflow-x-auto`}>
            {onToggleSidebar && (
              <button
                type="button"
                data-testid="sidebar-toggle-btn"
                onClick={onToggleSidebar}
                title={sidebarCollapsed ? "显示左侧导航栏" : "隐藏左侧导航栏"}
                aria-label={sidebarCollapsed ? "显示左侧导航栏" : "隐藏左侧导航栏"}
                aria-expanded={!sidebarCollapsed}
                aria-controls="lindo-side-rail"
                className="lindo-no-drag lindo-interactive -ml-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] cursor-pointer select-none"
                style={{
                  color: sidebarCollapsed ? "var(--ink-secondary)" : "var(--ink-primary)",
                }}
              >
                <LinDoIcons.Sidebar size={17} />
              </button>
            )}
            {visibleSorts.map((tab) => {
              const selected = currentSort === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  title={tab.title}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => {
                    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                    onSelectSort(tab.key);
                  }}
                  className="relative flex h-8 shrink-0 items-center justify-center text-[13px] cursor-pointer transition-colors select-none"
                  style={{
                    color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                    fontWeight: selected ? 600 : 400,
                  }}
                >
                  <span className="lindo-tab-label hover:opacity-90" data-label={tab.label}>
                    <span>{tab.label}</span>
                  </span>
                  {selected && (
                    <span
                      className="absolute bottom-0 h-[2.5px] w-[14px] rounded-full"
                      style={{ backgroundColor: "var(--tab-indicator)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div
            data-testid="home-sort-row-actions"
            className="lindo-no-drag flex shrink-0 items-center gap-0.5"
          >
            {topHeaderCollapsed && headerActionButtons}
            {onToggleTopHeader && (
              <button
                type="button"
                data-testid="home-top-header-toggle-btn"
                onClick={onToggleTopHeader}
                title={topHeaderCollapsed ? "显示顶部导航栏" : "隐藏顶部导航栏"}
                aria-label={topHeaderCollapsed ? "显示顶部导航栏" : "隐藏顶部导航栏"}
                aria-expanded={!topHeaderCollapsed}
                className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full cursor-pointer select-none"
                style={{
                  color: topHeaderCollapsed ? "var(--brand-gold)" : "var(--ink-secondary)",
                }}
              >
                <LinDoIcons.PanelTop size={17} />
              </button>
            )}
            <button
              type="button"
              data-testid="home-category-filter-btn"
              aria-label={catDrawerOpen ? "收起分类筛选" : "展开分类筛选"}
              aria-expanded={catDrawerOpen}
              title={activeCategory ? `当前分类：${activeCategory.displayName}` : "按分类浏览"}
              onClick={() => {
                setFocusedParentCatId(activeCategory?.parentId ?? activeCategory?.id ?? null);
                setTagDrawerOpen(false);
                setCatDrawerOpen((v) => !v);
              }}
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{ color: catDrawerOpen || selectedCategoryId ? "var(--active-chip-text)" : "var(--ink-secondary)" }}
            >
              <LinDoIcons.AppsGrid size={20} />
            </button>
            <button
              type="button"
              data-testid="home-tag-filter-btn"
              title={selectedTag ? `当前标签：#${normalizeBrowseTagInput(selectedTag)}` : "按标签浏览"}
              aria-label={tagDrawerOpen ? "收起标签筛选" : "按标签浏览"}
              aria-expanded={tagDrawerOpen}
              onClick={() => {
                if (tagDrawerOpen) setTagDrawerOpen(false);
                else openTagDrawer("", false);
              }}
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{ color: tagDrawerOpen || selectedTag ? "var(--active-chip-text)" : "var(--ink-secondary)" }}
            >
              <LinDoIcons.FaTag size={16} />
            </button>
          </div>
        </div>

        {/* 热门二级周期胶囊（含「本季」与「自定义」日期区间排行） */}
        {currentSort === "top" && (
          <>
            <div className="lindo-no-drag no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto pt-0.5">
              {TOP_PERIODS.map((p) => {
                const active = !effectiveCustomTopMode && topPeriod === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    data-testid={`top-period-${p.key}`}
                    aria-pressed={active}
                    onClick={() => {
                      if (effectiveCustomTopMode) {
                        setLocalCustomTopMode(false);
                        onToggleCustomTopMode?.(false);
                      }
                      onSelectTopPeriod(p.key);
                    }}
                    className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                      color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
              <button
                type="button"
                data-testid="top-period-custom-pill"
                aria-pressed={effectiveCustomTopMode}
                onClick={() => {
                  if (!isAuthorized) {
                    (onRequestCustomTopGuestLogin ?? onOpenAuth)();
                    return;
                  }
                  const next = !effectiveCustomTopMode;
                  setLocalCustomTopMode(next);
                  onToggleCustomTopMode?.(next);
                }}
                className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: effectiveCustomTopMode
                    ? "var(--active-chip-bg)"
                    : "var(--subtle-surface)",
                  color: effectiveCustomTopMode
                    ? "var(--active-chip-text)"
                    : "var(--ink-secondary)",
                }}
              >
                自定义
              </button>
            </div>

            {effectiveCustomTopMode && (
              <div
                data-testid="top-custom-range-bar"
                className="lindo-no-drag mt-2 space-y-2 rounded-xl p-2.5"
                style={{
                  height: "auto",
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11.8px]">
                  <input
                    type="date"
                    aria-label="开始日期"
                    data-testid="top-custom-after-input"
                    value={customAfterDraft}
                    onChange={(e) => setCustomAfterDraft(e.target.value)}
                    className="h-[28px] min-w-[122px] flex-1 rounded-lg px-2 text-[11.8px] tabular-nums outline-none"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                  />
                  <span style={{ color: "var(--ink-tertiary)" }}>至</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    data-testid="top-custom-before-input"
                    value={customBeforeDraft}
                    onChange={(e) => setCustomBeforeDraft(e.target.value)}
                    className="h-[28px] min-w-[122px] flex-1 rounded-lg px-2 text-[11.8px] tabular-nums outline-none"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {CUSTOM_TOP_ORDERS.map((ord) => {
                      const active = customOrderDraft === ord.key;
                      return (
                        <button
                          key={ord.key}
                          type="button"
                          data-testid={`top-custom-order-${ord.key}`}
                          aria-pressed={active}
                          onClick={() => setCustomOrderDraft(ord.key)}
                          className="rounded-full px-2.5 py-0.5 text-[11.2px] font-medium transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active ? "var(--active-chip-bg)" : "var(--card-surface)",
                            color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                            border: "0.5px solid var(--hairline)",
                          }}
                        >
                          {ord.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    data-testid="top-custom-apply-btn"
                    disabled={!customAfterDraft && !customBeforeDraft}
                    onClick={() => {
                      if (!isAuthorized) {
                        (onRequestCustomTopGuestLogin ?? onOpenAuth)();
                        return;
                      }
                      let after = customAfterDraft.trim();
                      let before = customBeforeDraft.trim();
                      if (after && before && after > before) {
                        const tmp = after;
                        after = before;
                        before = tmp;
                        setCustomAfterDraft(after);
                        setCustomBeforeDraft(before);
                      }
                      scrollRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
                      onApplyCustomTopRange?.({
                        after,
                        before,
                        order: customOrderDraft,
                      });
                    }}
                    className="h-[26px] shrink-0 rounded-full px-3 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    应用
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* 当前激活的分类 / 标签筛选条 */}
        {(activeCategory || selectedTag) && !catDrawerOpen && (
          <div className="lindo-no-drag mt-2 flex flex-wrap items-center gap-1.5">
            {activeCategory && (() => {
              const activeVis = resolveOfficialCategoryVisual(
                activeCategory.name,
                `#${activeCategory.colorHex.replace("#", "")}`,
                undefined,
                activeCategory.readRestricted
              );
              const ActiveCatIcon = activeVis.Icon;
              return (
                <span
                  className="inline-flex items-center overflow-hidden rounded-full text-[11.5px] font-medium"
                  style={{
                    backgroundColor: "var(--active-chip-bg)",
                    color: "var(--active-chip-text)",
                  }}
                >
                  <button
                    type="button"
                    data-testid="home-active-category-switch-btn"
                    title="点击切换分类"
                    onClick={() => {
                      setFocusedParentCatId(activeCategory.parentId ?? activeCategory.id);
                      setTagDrawerOpen(false);
                      setCatDrawerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 py-0.5 pl-2.5 pr-1 hover:opacity-80 cursor-pointer transition-opacity"
                  >
                    <ActiveCatIcon size={11.5} style={{ color: activeVis.color }} />
                    <span>{activeCategory.displayName}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="home-active-category-clear-btn"
                    aria-label="清除分类筛选"
                    title="清除分类筛选"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCatDrawerOpen(false);
                      onSelectCategory(null);
                    }}
                    className="inline-flex items-center justify-center rounded-full py-0.5 pl-0.5 pr-2 hover:opacity-75 cursor-pointer transition-opacity"
                  >
                    <LinDoIcons.Close size={11} />
                  </button>
                </span>
              );
            })()}
            {selectedTag && (() => {
              const cleanActiveTag = normalizeBrowseTagInput(selectedTag);
              const activeTagVis = resolveOfficialTagVisual(cleanActiveTag);
              const ActiveTagIcon = activeTagVis ? activeTagVis.Icon : LinDoIcons.FaTag;
              return (
                <span
                  className="inline-flex items-center overflow-hidden rounded-full text-[11.5px] font-medium"
                  style={{
                    backgroundColor: "var(--tonal-pill)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <button
                    type="button"
                    data-testid="home-active-tag-edit-btn"
                    title="点击浏览、搜索或切换标签"
                    onClick={() => {
                      if (tagDrawerOpen) {
                        setTagDrawerOpen(false);
                      } else {
                        openTagDrawer(cleanActiveTag, true);
                      }
                    }}
                    className="inline-flex items-center gap-1 py-0.5 pl-2.5 pr-1 hover:opacity-80 cursor-pointer transition-opacity"
                  >
                    <ActiveTagIcon
                      size={10.5}
                      className="lindo-tag-icon"
                      style={{ color: activeTagVis ? activeTagVis.color : "var(--ink-tertiary)" }}
                    />
                    <span>{cleanActiveTag}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="home-active-tag-clear-btn"
                    aria-label="清除标签筛选"
                    title="清除标签筛选"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTagDrawerOpen(false);
                      onSelectTag(null);
                    }}
                    className="inline-flex items-center justify-center rounded-full py-0.5 pl-0.5 pr-2 hover:opacity-75 cursor-pointer transition-opacity"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Close size={11} />
                  </button>
                </span>
              );
            })()}
          </div>
        )}

        {/* 可展开分类 Bento 面板（支持一级主版块 + Lv1–Lv3 / 网盘二级切换） */}
        {catDrawerOpen && (
          <div
            className="lindo-no-drag mt-2.5 rounded-xl p-2.5"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
            }}
          >
            <div className="flex flex-wrap gap-1.5 max-h-[196px] lindo-scroll">
              <button
                type="button"
                onClick={() => {
                  setFocusedParentCatId(null);
                  onSelectCategory(null);
                  setCatDrawerOpen(false);
                }}
                className="rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    selectedCategoryId === null ? "var(--active-chip-bg)" : "var(--card-surface)",
                  color:
                    selectedCategoryId === null ? "var(--active-chip-text)" : "var(--ink-secondary)",
                }}
              >
                全部分类
              </button>
              {parentCategories.map((cat) => {
                const selected = effectiveParentId === cat.id;
                const vis = resolveCategoryVisual(cat.name, cat.colorHex);
                const offVis = resolveOfficialCategoryVisual(
                  cat.name,
                  vis.dotColor,
                  undefined,
                  cat.readRestricted
                );
                const CatIcon = offVis.Icon;
                const hasSubs = categories.some((s) => s.parentId === cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      if (cat.readRestricted && !isAuthorized) {
                        onSelectCategory(cat.id);
                        return;
                      }
                      setFocusedParentCatId(cat.id);
                      onSelectCategory(cat.id);
                      if (!hasSubs) setCatDrawerOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor: selected ? "var(--active-chip-bg)" : "var(--card-surface)",
                      color: selected ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    <CatIcon size={11.5} style={{ color: offVis.color }} />
                    {cat.readRestricted && (
                      <LinDoIcons.FaLock size={9.5} style={{ color: "var(--ink-tertiary)" }} />
                    )}
                    <span>{cat.name}</span>
                  </button>
                );
              })}
            </div>

            {subCategories.length > 0 && effectiveParentId && (
              <div className="no-scrollbar mt-2 flex items-center gap-2 overflow-x-auto pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onSelectCategory(effectiveParentId);
                    setCatDrawerOpen(false);
                  }}
                  className="shrink-0 rounded-md px-2 py-0.5 text-[11.8px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      selectedCategoryId === effectiveParentId ? "var(--active-chip-bg)" : "transparent",
                    color:
                      selectedCategoryId === effectiveParentId
                        ? "var(--active-chip-text)"
                        : "var(--ink-secondary)",
                  }}
                >
                  主版块
                </button>
                {subCategories.map((sub) => {
                  const selected = selectedCategoryId === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        onSelectCategory(sub.id);
                        if (!sub.readRestricted || isAuthorized) {
                          setCatDrawerOpen(false);
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11.8px] font-medium transition-colors cursor-pointer"
                      style={{
                        backgroundColor: selected ? "var(--active-chip-bg)" : "transparent",
                        color: selected ? "var(--active-chip-text)" : "var(--ink-secondary)",
                      }}
                    >
                      {sub.readRestricted && <LinDoIcons.FaLock size={9.5} />}
                      <span>{sub.subLabel || sub.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 可展开标签直达 / 修改切换面板 (GitHub Issue #8) */}
        {tagDrawerOpen && (
          <div
            data-testid="home-tag-filter-drawer"
            className="lindo-no-drag mt-2.5 rounded-xl p-2.5"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
            }}
          >
            <div className="flex items-center gap-1.5">
              <div
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2.5 h-[30px]"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <LinDoIcons.FaTag
                  size={11}
                  className="lindo-tag-icon shrink-0"
                  style={{ color: "var(--ink-tertiary)" }}
                />
                <input
                  ref={tagInputRef}
                  type="text"
                  data-testid="home-tag-filter-input"
                  {...tagSearchInput.inputProps}
                  onChange={(e) => {
                    setTagDraftEditedSinceOpen(true);
                    tagSearchInput.inputProps.onChange(e);
                  }}
                  onKeyDown={(e) => {
                    if (
                      tagSearchInput.isComposing ||
                      isImeComposingEvent(e) ||
                      e.nativeEvent.isComposing ||
                      e.keyCode === 229
                    ) {
                      return;
                    }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitTagSelection(tagDraft);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setTagDrawerOpen(false);
                    }
                  }}
                  placeholder="输入或搜索标签名，回车直达"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
                {tagDraft.length > 0 && (
                  <button
                    type="button"
                    aria-label="清空输入"
                    title="清空输入"
                    onClick={() => {
                      setTagDraftEditedSinceOpen(true);
                      tagSearchInput.setDirect("");
                      tagInputRef.current?.focus();
                    }}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:opacity-75 cursor-pointer"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <LinDoIcons.Close size={11} />
                  </button>
                )}
              </div>

              <button
                type="button"
                data-testid="home-tag-filter-submit"
                disabled={!cleanTagQuery}
                onClick={() => submitTagSelection(tagDraft)}
                className="h-[30px] shrink-0 rounded-lg px-3 text-[12px] font-medium transition-opacity cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: cleanTagQuery ? "var(--active-chip-bg)" : "var(--card-surface)",
                  color: cleanTagQuery ? "var(--active-chip-text)" : "var(--ink-tertiary)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                浏览
              </button>
            </div>

            <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
              <span style={{ color: "var(--ink-tertiary)" }}>
                {effectiveTagSearchQuery
                  ? tagSearchLoading
                    ? "正在匹配社区标签…"
                    : "匹配标签"
                  : "当前与热门标签"}
              </span>
              {selectedTag && (
                <button
                  type="button"
                  data-testid="home-tag-drawer-clear-btn"
                  onClick={() => {
                    setTagDrawerOpen(false);
                    onSelectTag(null);
                  }}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium hover:opacity-80 cursor-pointer"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <LinDoIcons.Close size={10} />
                  <span>清除标签筛选</span>
                </button>
              )}
            </div>

            {mergedTagSuggestions.length > 0 ? (
              <div className="mt-1.5 flex max-h-[168px] flex-wrap gap-1.5 lindo-scroll">
                {mergedTagSuggestions.map((item) => {
                  const isActive =
                    Boolean(selectedTag) &&
                    normalizeBrowseTagInput(selectedTag!).toLowerCase() === item.name.toLowerCase();
                  const tagVis = resolveOfficialTagVisual(item.name);
                  const TagIcon = tagVis ? tagVis.Icon : LinDoIcons.FaTag;
                  return (
                    <button
                      key={item.name.toLowerCase()}
                      type="button"
                      data-testid={`home-tag-suggestion-${item.name}`}
                      onClick={() => submitTagSelection(item.name)}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                      style={{
                        backgroundColor: isActive ? "var(--active-chip-bg)" : "var(--card-surface)",
                        color: isActive ? "var(--active-chip-text)" : "var(--ink-secondary)",
                      }}
                    >
                      <TagIcon
                        size={11}
                        className="lindo-tag-icon shrink-0"
                        style={{
                          color: isActive
                            ? "var(--active-chip-text)"
                            : tagVis
                              ? tagVis.color
                              : "var(--ink-tertiary)",
                        }}
                      />
                      <span>{item.name}</span>
                      {item.count > 0 && (
                        <span className="text-[10.5px] opacity-65 tabular-nums">
                          {formatCompactCount(item.count)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              cleanTagQuery &&
              !tagSearchLoading && (
                <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                  未找到预设匹配，按回车或点击「浏览」直达 #{cleanTagQuery}
                </div>
              )
            )}
          </div>
        )}
        </div>
      </div>

      {pendingNewCount > 0 && !isLoading && (
        <button
          type="button"
          data-pending-feed-pill="1"
          onClick={() => {
            scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
            onApplyPendingNew();
          }}
          className="lindo-glass-pill lindo-updates-pill pointer-events-auto absolute top-full left-1/2 mt-1.5 inline-flex h-[30px] w-max -translate-x-1/2 items-center gap-1.5 whitespace-nowrap px-3.5 text-xs font-medium tabular-nums"
        >
          <SmoothRefreshIcon spinning={false} size={13} />
          <span>
            {formatPendingFeedBannerText(currentSort, pendingNewCount, {
              newTopicsOnly: pendingFeedNewTopicsOnly,
            })}
          </span>
        </button>
      )}
    </div>
  );

  return (
    <section
      data-reader-collapsed={readerCollapsed ? "true" : "false"}
      className="lindo-pane-divider-r relative flex h-full w-full flex-col"
      style={{ backgroundColor: "var(--feed-surface)" }}
    >
      <div ref={scrollRef} className="lindo-scroll flex min-h-0 flex-1 flex-col" style={{ scrollPaddingTop: header.height }}>
        {topBar}
        {openTopicBar}
        <div className="lindo-feed-centered-track flex grow shrink-0 flex-col" style={centeredTrackStyle}>
          {isLoading && topics.length === 0 ? (
            /* 无缝 GPU 流光骨架屏（适配宽松双行 / 紧凑单行双模式，循环首尾 100% 无跳帧） */
            <div>
              {Array.from({ length: isCompact ? 11 : 8 }).map((_, idx) => (
                <React.Fragment key={idx}>
                  <div className={`flex ${isCompact ? "gap-2.5 px-4 py-2.5" : "gap-3 px-4 py-3.5"}`}>
                    <div
                      className={`lindo-shimmer mt-0.5 shrink-0 rounded-full ${
                        isCompact ? "h-[36px] w-[36px]" : "h-[38px] w-[38px]"
                      }`}
                    />
                    <div className={`min-w-0 flex-1 ${isCompact ? "space-y-1.5" : "space-y-2"}`}>
                      <div
                        className={`lindo-shimmer rounded-md ${isCompact ? "h-[14px]" : "h-[15px]"}`}
                        style={{ width: idx % 2 === 0 ? "82%" : "68%" }}
                      />
                      {!isCompact && idx % 3 !== 2 && (
                        <div className="lindo-shimmer h-[13px] w-[48%] rounded-md" />
                      )}
                      <div className="flex items-center justify-between pt-0.5">
                        <div className="flex items-center gap-1.5">
                          <div className="lindo-shimmer h-[13px] w-14 rounded" />
                          {!isCompact && <div className="lindo-shimmer h-[13px] w-11 rounded" />}
                        </div>
                        <div className="lindo-shimmer h-[12px] w-20 rounded" />
                      </div>
                    </div>
                  </div>
                  <div className="lindo-divider-inset" />
                </React.Fragment>
              ))}
            </div>
          ) : errorMessage && topics.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <MascotIllustration pose="retry" sizePx={58} className="mb-3 opacity-95" />
              <p className="text-[13.5px]" style={{ color: "var(--ink-secondary)" }}>
                {feedWait.hint ?? errorMessage}
              </p>
              {showFeedVerifyEscape || feedRecoveryAction === "去验证" ? (
                <div className="mt-3.5 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={onTriggerVerify}
                    className="rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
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
                    className="inline-flex items-center gap-1 rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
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
                  disabled={feedWait.seconds > 0}
                  type="button"
                  onClick={() => {
                    if (feedRecoveryAction) {
                      onTriggerVerify();
                    } else if (!isAuthorized && errorMessage.includes("登录")) {
                      onOpenAuth();
                    } else {
                      markManualRetryIntent();
                      onRefresh();
                    }
                  }}
                  className="mt-3.5 rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  {feedRecoveryAction ?? (!isAuthorized && errorMessage.includes("登录") ? "去登录" : "重试")}
                </button>
              )}
              <div className="mt-3 w-full max-w-xs text-left">{networkSettings}</div>
            </div>
          ) : (
            <div className="shrink-0 py-1">
              {/* 刷新失败但已有缓存帖子时：顶部展示非破坏性内联错误与重试条 (`P1-10`) */}
              {errorMessage && topics.length > 0 && (
                <div
                  role="alert"
                  className="mx-3 mb-1.5 mt-1 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: "var(--error-bg)",
                    border: "0.5px solid var(--error-border)",
                    color: "var(--error-fg)",
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {feedWait.hint ?? errorMessage}
                  </span>
                  {showFeedVerifyEscape || feedRecoveryAction === "去验证" ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={onTriggerVerify}
                        className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold cursor-pointer"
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
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        <LinDoIcons.Refresh size={11} />
                        <span>重试</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      disabled={feedWait.seconds > 0}
                      type="button"
                      onClick={() => {
                        if (feedRecoveryAction) {
                          onTriggerVerify();
                        } else if (!isAuthorized && errorMessage.includes("登录")) {
                          onOpenAuth();
                        } else {
                          markManualRetryIntent();
                          onRefresh();
                        }
                      }}
                      className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }}
                    >
                      {feedRecoveryAction ?? (!isAuthorized && errorMessage.includes("登录") ? "去登录" : "重试")}
                    </button>
                  )}
                </div>
              )}

              {/* 置顶单行静默收纳条（低对比中性细描边，避免高亮金底抢占视觉焦点） */}
              {pinnedTopics.length > 0 && (
                <div>
                  {!pinnedExpanded ? (
                    <div
                      data-pinned-bar="1"
                      className="flex items-center gap-2 px-4 py-2"
                    >
                      <button
                        type="button"
                        data-pinned-badge="1"
                        onClick={() =>
                          pinnedTopics.length > 1
                            ? setPinnedExpanded(true)
                            : onSelectTopic(pinnedTopics[0])
                        }
                        className="lindo-interactive inline-flex shrink-0 items-center gap-1 rounded-[5px] px-1.5 py-[1.5px] text-[10.8px] font-medium tabular-nums cursor-pointer"
                        style={{
                          backgroundColor: "color-mix(in srgb, var(--subtle-surface) 55%, transparent)",
                          border: "0.5px solid var(--hairline)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <LinDoIcons.Pin size={10} style={{ color: "var(--ink-tertiary)" }} />
                        <span>
                          {pinnedTopics.length > 1 ? `${pinnedTopics.length} 置顶` : "置顶"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onMouseDown={(e) => {
                          if (e.button === 1 && keepOpenTopics) e.preventDefault();
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            onSelectTopic(pinnedTopics[0], undefined, { newTab: true });
                          }
                        }}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey) {
                            onSelectTopic(pinnedTopics[0], undefined, { newTab: true });
                          } else {
                            onSelectTopic(pinnedTopics[0]);
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] font-medium transition-colors hover:opacity-85 cursor-pointer"
                        style={{
                          color:
                            selectedTopicId === pinnedTopics[0].id
                              ? "var(--ink-primary)"
                              : "var(--ink-secondary)",
                        }}
                      >
                        <span className="truncate">{pinnedTopics[0].title}</span>
                        {resolveDiscourseTopicUnread({
                          unseen: pinnedTopics[0].unseen,
                          unreadPosts: pinnedTopics[0].unreadPosts,
                          highestPostNumber: pinnedTopics[0].highestPostNumber,
                          postsCount: pinnedTopics[0].postsCount,
                          lastReadPostNumber: pinnedTopics[0].lastReadPostNumber,
                          localReadFloor: readFloors[String(pinnedTopics[0].id)] ?? 0,
                        }).isUnread && (
                          <span
                            className="h-[5.5px] w-[5.5px] shrink-0 rounded-full opacity-75"
                            style={{ backgroundColor: "var(--brand-gold)" }}
                          />
                        )}
                      </button>

                      {pinnedTopics.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setPinnedExpanded(true)}
                          title="展开全部置顶"
                          aria-label="展开全部置顶"
                          className="lindo-interactive flex h-6 w-6 shrink-0 items-center justify-center rounded-full cursor-pointer"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <LinDoIcons.ChevronDown size={13} />
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="py-0.5">
                      {pinnedTopics.map((pinned, pIdx) => {
                        const selected = selectedTopicId === pinned.id;
                        const pinnedUnread = resolveDiscourseTopicUnread({
                          unseen: pinned.unseen,
                          unreadPosts: pinned.unreadPosts,
                          highestPostNumber: pinned.highestPostNumber,
                          postsCount: pinned.postsCount,
                          lastReadPostNumber: pinned.lastReadPostNumber,
                          localReadFloor: readFloors[String(pinned.id)] ?? 0,
                        }).isUnread;
                        return (
                          <React.Fragment key={pinned.id}>
                            {pIdx > 0 && (
                              <div
                                className="mx-4 h-[0.5px]"
                                style={{ backgroundColor: "var(--hairline-soft)" }}
                              />
                            )}
                            <button
                              type="button"
                              data-topic-id={pinned.id}
                              onMouseDown={(e) => {
                                if (e.button === 1 && keepOpenTopics) e.preventDefault();
                              }}
                              onAuxClick={(e) => {
                                if (e.button === 1) {
                                  e.preventDefault();
                                  onSelectTopic(pinned, undefined, { newTab: true });
                                }
                              }}
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey) {
                                  onSelectTopic(pinned, undefined, { newTab: true });
                                } else {
                                  onSelectTopic(pinned);
                                }
                              }}
                              className={`cursor-pointer flex w-full items-center gap-2 px-4 py-2 text-left transition-colors ${
                                selected ? "" : "lindo-interactive"
                              }`}
                              style={{
                                backgroundColor: selected
                                  ? "var(--selected-card-bg)"
                                  : "transparent",
                              }}
                            >
                              <span
                                data-pinned-badge="1"
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-[5px] px-1.5 py-[1px] text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: "color-mix(in srgb, var(--subtle-surface) 55%, transparent)",
                                  border: "0.5px solid var(--hairline)",
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                <LinDoIcons.Pin size={10} style={{ color: "var(--ink-tertiary)" }} />
                                <span>置顶</span>
                              </span>
                              <span
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-[13.5px] font-medium"
                                style={{
                                  color: "var(--ink-primary)",
                                }}
                              >
                                <span className="truncate">{pinned.title}</span>
                                {pinnedUnread && (
                                  <span
                                    className="h-[5.5px] w-[5.5px] shrink-0 rounded-full opacity-75"
                                    style={{ backgroundColor: "var(--brand-gold)" }}
                                  />
                                )}
                              </span>
                              <span
                                className="shrink-0 text-[11.5px] tabular-nums"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                {formatCompactCount(pinned.replyCount)} 回复
                              </span>
                            </button>
                          </React.Fragment>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => setPinnedExpanded(false)}
                        title="收起置顶"
                        aria-label="收起置顶"
                        className="lindo-interactive flex w-full items-center justify-center py-1.5 cursor-pointer"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <LinDoIcons.ChevronUp size={13.5} />
                      </button>
                    </div>
                  )}
                  <div
                    className="mx-4 h-[0.5px]"
                    style={{ backgroundColor: "var(--hairline-soft)" }}
                  />
                </div>
              )}

              {/* 主话题流列表（单行 React.memo 隔离：悬浮圆角选中卡 + 72px 文本对齐细分割线） */}
              {regularTopics.map((topic, idx) => {
                const selected = topic.id === selectedTopicId;
                const nextTopic = regularTopics[idx + 1];
                const nextSelected = Boolean(nextTopic && nextTopic.id === selectedTopicId);
                const hideBottomDivider =
                  selected || nextSelected || idx === regularTopics.length - 1;
                const readRes = resolveDiscourseTopicUnread({
                  unseen: topic.unseen,
                  unreadPosts: topic.unreadPosts,
                  highestPostNumber: topic.highestPostNumber,
                  postsCount: topic.postsCount,
                  lastReadPostNumber: topic.lastReadPostNumber,
                  localReadFloor: readFloors[String(topic.id)] ?? 0,
                });
                const isReadDimmed = readRes.isReadDimmed;
                const isUnread = readRes.isUnread;
                return (
                  <FeedTopicRow
                    key={topic.id}
                    topic={topic}
                    selected={selected}
                    locatedFlash={locatedFlashId === topic.id}
                    hideBottomDivider={hideBottomDivider}
                    isCompact={isCompact}
                    isReadDimmed={isReadDimmed}
                    isUnread={isUnread}
                    currentSort={currentSort}
                    keepOpenTopics={keepOpenTopics}
                    onSelectTopic={onSelectTopic}
                  />
                );
              })}

              {/* 底部触底加载栏 / 错误与站点验证恢复栏 */}
              <div ref={sentinelRef} className="flex min-h-[52px] items-center justify-center px-4 py-3">
                {loadMoreError ? (
                  showMoreVerifyEscape || moreRecoveryAction === "去验证" ? (
                    <div className="flex flex-wrap items-center justify-center gap-2 rounded-full px-3 py-1.5 text-[12px]">
                      <MascotIllustration pose="retry" sizePx={22} />
                      <span style={{ color: "var(--ink-secondary)" }}>{moreWait.hint ?? loadMoreError}</span>
                      <button
                        type="button"
                        onClick={onTriggerVerify}
                        className="rounded-full px-2.5 py-0.5 font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        去验证
                      </button>
                      <button
                        type="button"
                        onClick={() => { markManualRetryIntent(); onLoadMore(); }}
                        title="直接刷新重试（误判时无需验证）"
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        <LinDoIcons.Refresh size={11} />
                        <span>重试</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      disabled={moreWait.seconds > 0}
                      type="button"
                      onClick={moreRecoveryAction ? onTriggerVerify : onLoadMore}
                      className="lindo-interactive flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px]"
                    >
                      <MascotIllustration pose="retry" sizePx={22} />
                      <span style={{ color: "var(--ink-secondary)" }}>{moreWait.hint ?? loadMoreError}</span>
                      <span className="font-semibold" style={{ color: "var(--active-chip-text)" }}>
                        {moreRecoveryAction ?? "重试"}
                      </span>
                    </button>
                  )
                ) : isLoadingMore ? (
                  <span className="flex items-center gap-2 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
                    <MascotIllustration pose="waiting" sizePx={22} className="animate-bounce" />
                    <span>加载更多...</span>
                  </span>
                ) : topics.length === 0 ? (
                  <div className="flex items-center gap-3 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
                    <span>{hasMore ? "这一页没有符合条件的话题" : "暂无话题"}</span>
                    {hasMore && <button type="button" onClick={onLoadMore} className="lindo-interactive underline">继续加载</button>}
                  </div>
                ) : !hasMore && regularTopics.length > 0 ? (
                  <span className="flex items-center gap-2 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                    <span className="h-[0.5px] w-6" style={{ backgroundColor: "var(--hairline)" }} />
                    <MascotIllustration pose="rest" sizePx={18} className="opacity-85" />
                    <span>没有更多了</span>
                    <span className="h-[0.5px] w-6" style={{ backgroundColor: "var(--hairline)" }} />
                  </span>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 右下角极简方向箭头：回到正在阅读的话题（仅当已选帖子滑出视口时自动浮现） */}
      {selectedInList && selectedOffscreenDir && (
        <button
          type="button"
          onClick={handleLocateSelectedTopic}
          title="回到正在阅读的话题"
          aria-label="回到正在阅读的话题"
          className="lindo-interactive absolute right-3.5 bottom-3.5 z-20 flex h-8 w-8 items-center justify-center rounded-full shadow-lg"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none">
            {selectedOffscreenDir === "above" ? (
              <path
                d="M12 18.5V5.5M12 5.5L6.5 11M12 5.5L17.5 11"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <path
                d="M12 5.5V18.5M12 18.5L6.5 13M12 18.5L17.5 13"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
      )}
    </section>
  );
};
