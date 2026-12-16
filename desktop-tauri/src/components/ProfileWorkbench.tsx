import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  clearLocalTopicHistory,
  clearReadHistoryInRust,
  deleteBookmarkById,
  deleteCloudDraft,
  deleteLocalDraftInRust,
  fetchCloudDrafts,
  fetchPendingPosts,
  fetchReadHistoryTopics,
  fetchUserActions,
  fetchUserBookmarksPage,
  findCategoryMeta,
  getLocalTopicHistory,
  handleTitlebarMouseDown,
  searchCommunity,
} from "../lib/api";
import { ingestBookmarkNamesIntoHistory, parseBookmarkName } from "../lib/bookmarkTags";
import {
  buildSeenHistorySearchQuery,
  filterAndMergeHistoryItems,
  type SearchableHistoryItem,
} from "../lib/historySearch";
import { useImeSearchInput } from "../lib/imeSearch";
import {
  formatCompactCount,
  formatRelativeTime,
  resolveCategoryVisual,
} from "../lib/palette";
import type {
  CloudDraftItem,
  ComposerLaunchRequest,
  LocalDraftRecord,
  LocalHistoryItem,
  PendingPostItem,
  ProfileWorkbenchSection,
  TopicSummary,
  UserProfile,
} from "../lib/types";
import { LinDoCategoryBadge, LinDoIcons, LinDoTopicTagChip } from "./LinDoIcons";
import { MascotIllustration } from "./MascotIllustration";
import { BookmarkReminderModal } from "./ReaderEnhancements";
import {
  AvatarWithFlair,
  classifyVerifyRecoveryError,
  ConfirmDialog,
  historyCloudSearchCache,
  PanelRightToggleIcon,
  resolveVerifyRecoveryLabel,
  SafeForumExcerptHtml,
  SmoothRefreshIcon,
  type SubLoadErrorState,
} from "./SecondaryScreens";

export type ActivitySubFilter = "1,4,5" | "4" | "5" | "1" | "pending";

export interface ProfileDraftPreviewItem {
  canonicalKey: string;
  badgeText: string;
  title: string;
  raw: string;
  action: "NEW_TOPIC" | "REPLY" | "EDIT";
  topicId?: number;
  postId?: number;
  replyToPostNumber?: number;
  categoryId?: number;
  tags: string[];
  localKey?: string;
  cloudDraftKey?: string;
  cloudSequence?: number;
}

const WORKBENCH_TABS: ReadonlyArray<{
  key: ProfileWorkbenchSection;
  label: string;
  authOnly: boolean;
  guestTitle: string;
  guestSub: string;
}> = [
  {
    key: "bookmarks",
    label: "收藏",
    authOnly: true,
    guestTitle: "登录后使用我的收藏",
    guestSub: "随时收藏干货好帖，跨端同步书签记录",
  },
  {
    key: "history",
    label: "历史",
    authOnly: false,
    guestTitle: "",
    guestSub: "",
  },
  {
    key: "drafts",
    label: "草稿",
    authOnly: false,
    guestTitle: "",
    guestSub: "",
  },
  {
    key: "activity",
    label: "活动",
    authOnly: true,
    guestTitle: "登录后查看个人动态",
    guestSub: "登录 LINUX DO 账号后可查看发帖、回复与点赞记录",
  },
];

/* ==================== 右栏独立新话题草稿预览卡 (LD-024) ==================== */

export const ProfileDraftPreviewPane: React.FC<{
  draft: ProfileDraftPreviewItem;
  showBackButton?: boolean;
  winCaptionInset?: boolean;
  onBack?: () => void;
  onContinueEdit: (req: ComposerLaunchRequest) => void;
  onDeleteDraft: (draft: ProfileDraftPreviewItem) => Promise<void> | void;
}> = ({
  draft,
  showBackButton = false,
  winCaptionInset = false,
  onBack,
  onContinueEdit,
  onDeleteDraft,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const catMeta = draft.categoryId ? findCategoryMeta(draft.categoryId) : undefined;
  const catVis = catMeta
    ? resolveCategoryVisual(catMeta.name, catMeta.colorHex)
    : null;

  return (
    <main
      data-testid="profile-draft-preview-pane"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: "var(--canvas)" }}
    >
      <header
        onMouseDown={handleTitlebarMouseDown}
        className={`lindo-hairline-b lindo-right-pane-topbar-inset flex h-[50px] shrink-0 items-center justify-between px-4 select-none${
          winCaptionInset ? " lindo-win-reader-header" : ""
        }`}
        style={{ backgroundColor: "var(--canvas)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {showBackButton && onBack && (
            <button
              type="button"
              aria-label="返回列表"
              onClick={onBack}
              className="lindo-no-drag lindo-interactive -ml-1.5 inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium cursor-pointer"
              style={{ color: "var(--ink-primary)" }}
            >
              <LinDoIcons.ArrowLeft size={15} />
              <span>返回草稿</span>
            </button>
          )}
          <span
            className="truncate text-[13.5px] font-semibold"
            style={{ color: "var(--ink-primary)" }}
          >
            新话题草稿预览
          </span>
        </div>

        <div className="lindo-no-drag flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={deleting}
            data-testid="draft-preview-delete-btn"
            onClick={() => setConfirmDelete(true)}
            className="lindo-interactive inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium cursor-pointer"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
              color: "#EF4444",
            }}
          >
            <LinDoIcons.Trash size={13} />
            <span>删除草稿</span>
          </button>
          <button
            type="button"
            disabled={deleting}
            data-testid="draft-preview-edit-btn"
            onClick={() =>
              onContinueEdit({
                action: draft.action,
                topicId: draft.topicId,
                postId: draft.postId,
                replyToPostNumber: draft.replyToPostNumber,
                initialCategoryId: draft.categoryId,
                initialTitle: draft.title,
                initialRaw: draft.raw,
                initialTags: draft.tags,
                draftKeyOverride:
                  draft.localKey ??
                  (draft.action === "EDIT" ? draft.cloudDraftKey : undefined),
              })
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold transition-opacity hover:opacity-90 cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            <LinDoIcons.Edit size={13.5} />
            <span>继续编辑</span>
          </button>
        </div>
      </header>

      <div className="lindo-scroll flex-1 min-h-0 px-6 py-6">
        <div
          className="mx-auto max-w-[780px] rounded-2xl p-6"
          style={{
            height: "auto",
            backgroundColor: "var(--card-surface)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: "var(--active-chip-bg)",
                color: "var(--brand-gold)",
              }}
            >
              {draft.badgeText}
            </span>
            {catMeta && catVis && (
              <LinDoCategoryBadge
                name={catMeta.displayName || catMeta.name}
                fallbackColor={catVis.dotColor}
                iconSize={12}
                className="text-[12px]"
              />
            )}
            {draft.tags.map((tg) => (
              <LinDoTopicTagChip key={tg} tag={tg} />
            ))}
          </div>

          <h2
            className="lindo-selectable mt-3 text-[20px] font-semibold leading-snug select-text"
            style={{ color: "var(--ink-primary)" }}
          >
            {draft.title?.trim() || "未命名新话题"}
          </h2>

          <div
            className="my-3.5 h-[0.5px]"
            style={{ backgroundColor: "var(--hairline)" }}
          />

          {draft.raw?.trim() ? (
            <pre
              className="lindo-selectable whitespace-pre-wrap break-words font-sans text-[14.2px] leading-[1.72] select-text"
              style={{ color: "var(--ink-body)" }}
            >
              {draft.raw}
            </pre>
          ) : (
            <p className="text-[13.5px]" style={{ color: "var(--ink-tertiary)" }}>
              （该草稿暂未填写正文内容）
            </p>
          )}
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title="删除这篇草稿？"
          detail="将永久删除该草稿的本地与云端记录，此操作不可撤销。"
          confirmLabel="删除草稿"
          destructive
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            setConfirmDelete(false);
            setDeleting(true);
            try {
              await onDeleteDraft(draft);
            } finally {
              setDeleting(false);
            }
          }}
        />
      )}
    </main>
  );
};

/* ==================== 左栏双栏工作台列表 (收藏 | 历史 | 草稿 | 活动) ==================== */

export const ProfileWorkbenchPane: React.FC<{
  section: ProfileWorkbenchSection;
  initialActivityFilter?: ActivitySubFilter;
  activityRequestNonce?: number;
  isAuthorized: boolean;
  currentUser: UserProfile | null;
  readFloors: Record<string, number>;
  drafts: Record<string, LocalDraftRecord>;
  knownTopics: TopicSummary[];
  selectedTopicId: number | null;
  selectedDraftKey?: string | null;
  keepOpenTopics?: boolean;
  readerCollapsed?: boolean;
  winCaptionInset?: boolean;
  centeredFeedMaxWidthPx?: number;
  lastVerifiedAtMs?: number | null;
  onSelectSection: (section: ProfileWorkbenchSection) => void;
  onBackToProfile: () => void;
  onOpenTopicById: (
    topicId: number,
    title: string,
    postNumber?: number,
    opts?: { newTab?: boolean }
  ) => void;
  onSelectStandaloneDraft: (draft: ProfileDraftPreviewItem | null) => void;
  onResumeComposerDraft: (req: ComposerLaunchRequest) => void;
  onOpenMessages?: () => void;
  onRequestGuestLogin: (title: string, subtitle: string) => void;
  onHistoryCleared: () => void;
  onDraftsChanged: () => void;
  onTriggerVerify?: () => void;
  onToggleReaderCollapse?: () => void;
  externalDeletedDraftNonce?: { key: string; nonce: number } | null;
}> = ({
  section,
  initialActivityFilter,
  activityRequestNonce = 0,
  isAuthorized,
  currentUser,
  readFloors,
  drafts,
  knownTopics,
  selectedTopicId,
  selectedDraftKey = null,
  keepOpenTopics = false,
  readerCollapsed = false,
  winCaptionInset = false,
  centeredFeedMaxWidthPx,
  lastVerifiedAtMs = null,
  onSelectSection,
  onBackToProfile,
  onOpenTopicById,
  onSelectStandaloneDraft,
  onResumeComposerDraft,
  onOpenMessages,
  onRequestGuestLogin,
  onHistoryCleared,
  onDraftsChanged,
  onTriggerVerify,
  onToggleReaderCollapse,
  externalDeletedDraftNonce,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTopBySectionRef = useRef<Record<ProfileWorkbenchSection, number>>({
    bookmarks: 0,
    history: 0,
    drafts: 0,
    activity: 0,
  });

  // Preserve & restore per-tab scrollTop when switching between 收藏 | 历史 | 草稿 | 活动
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = scrollTopBySectionRef.current[section] ?? 0;
  }, [section]);

  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // 1. Bookmarks state (preserved across item clicks & tab switches!)
  const [bookmarks, setBookmarks] = useState<any[]>([]);
  const [bookmarksLoadedOwner, setBookmarksLoadedOwner] = useState<string | null>(null);
  const [bookmarksLoading, setBookmarksLoading] = useState(false);
  const [bookmarksPage, setBookmarksPage] = useState(0);
  const [bookmarksHasMore, setBookmarksHasMore] = useState(false);
  const [loadingMoreBookmarks, setLoadingMoreBookmarks] = useState(false);
  const [bookmarksError, setBookmarksError] = useState<SubLoadErrorState | null>(null);
  const [bookmarkTagFilter, setBookmarkTagFilter] = useState<string | null>(null);
  const [editingBookmarkRow, setEditingBookmarkRow] = useState<any | null>(null);
  const [bookmarksRetryNonce, setBookmarksRetryNonce] = useState(0);

  // 2. History state (preserved across item clicks & tab switches!)
  const [localHistory, setLocalHistory] = useState<LocalHistoryItem[]>(() =>
    getLocalTopicHistory()
  );
  const [historyTopics, setHistoryTopics] = useState<TopicSummary[]>([]);
  const [historyLoadedOwner, setHistoryLoadedOwner] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [historyError, setHistoryError] = useState<SubLoadErrorState | null>(null);
  const [historyRetryNonce, setHistoryRetryNonce] = useState(0);
  const historySearchInput = useImeSearchInput("");
  const historySearchQuery = historySearchInput.committedValue;
  const deferredHistorySearchQuery = useDeferredValue(historySearchQuery);
  const readFloorsRef = useRef(readFloors);
  readFloorsRef.current = readFloors;
  const historySearchSeqRef = useRef(0);
  const [historyCloudHits, setHistoryCloudHits] = useState<SearchableHistoryItem[]>([]);
  const [historyCloudSearching, setHistoryCloudSearching] = useState(false);

  // 3. Drafts state
  const [cloudDrafts, setCloudDrafts] = useState<CloudDraftItem[]>([]);
  const [draftsLoadedOwner, setDraftsLoadedOwner] = useState<string | null>(null);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<SubLoadErrorState | null>(null);
  const [draftsRetryNonce, setDraftsRetryNonce] = useState(0);
  const [showClearAllDraftsConfirm, setShowClearAllDraftsConfirm] = useState(false);

  useEffect(() => {
    if (!externalDeletedDraftNonce) return;
    setCloudDrafts((prev) =>
      prev.filter((cd) => cd.draftKey !== externalDeletedDraftNonce.key)
    );
  }, [externalDeletedDraftNonce]);

  // 4. Activity state
  const [activityFilter, setActivityFilter] = useState<ActivitySubFilter>(
    initialActivityFilter ?? "1,4,5"
  );
  useEffect(() => {
    if (initialActivityFilter) {
      setActivityFilter(initialActivityFilter);
    }
  }, [initialActivityFilter, activityRequestNonce]);

  const [activitiesByFilter, setActivitiesByFilter] = useState<Record<string, any[]>>({});
  const [activityHasMoreByFilter, setActivityHasMoreByFilter] = useState<Record<string, boolean>>({});
  const [pendingPosts, setPendingPosts] = useState<PendingPostItem[]>([]);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [expandedPendingId, setExpandedPendingId] = useState<number | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [loadingMoreActivity, setLoadingMoreActivity] = useState(false);
  const [activityError, setActivityError] = useState<SubLoadErrorState | null>(null);
  const [activityRetryNonce, setActivityRetryNonce] = useState(0);

  const ownerKey = isAuthorized && currentUser?.username ? currentUser.username : "__guest__";

  // Reset account-scoped caches if user switches account
  const prevOwnerRef = useRef(ownerKey);
  useEffect(() => {
    if (prevOwnerRef.current === ownerKey) return;
    prevOwnerRef.current = ownerKey;
    setBookmarks([]);
    setBookmarksLoadedOwner(null);
    setBookmarkTagFilter(null);
    setHistoryTopics([]);
    setHistoryLoadedOwner(null);
    setCloudDrafts([]);
    setDraftsLoadedOwner(null);
    setActivitiesByFilter({});
    setActivityHasMoreByFilter({});
    setPendingPosts([]);
    setPendingLoaded(false);
  }, [ownerKey]);

  // Keep local history list fresh when new topics are visited without resetting scroll or search!
  useEffect(() => {
    if (section === "history") {
      setLocalHistory(getLocalTopicHistory());
    }
  }, [section, selectedTopicId]);

  // Load Bookmarks once per session (or on explicit retry)
  useEffect(() => {
    if (section !== "bookmarks" || !isAuthorized || !currentUser?.username) return;
    if (bookmarksLoadedOwner === ownerKey && bookmarksRetryNonce === 0) return;
    let cancelled = false;
    setBookmarksLoading(bookmarks.length === 0);
    setBookmarksError(null);
    setBookmarksPage(0);
    fetchUserBookmarksPage(currentUser.username, 0)
      .then((res) => {
        if (cancelled) return;
        setBookmarks(res.bookmarks);
        setBookmarksHasMore(res.hasMore);
        setBookmarksLoadedOwner(ownerKey);
        ingestBookmarkNamesIntoHistory(
          currentUser.username,
          res.bookmarks.map((b: any) => b?.name)
        );
      })
      .catch((err: any) => {
        if (cancelled) return;
        setBookmarksError(classifyVerifyRecoveryError(err, "书签加载失败，请重试"));
      })
      .finally(() => {
        if (!cancelled) setBookmarksLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, isAuthorized, currentUser?.username, ownerKey, bookmarksRetryNonce]);

  // Load Cloud History once per session (or on explicit retry)
  useEffect(() => {
    if (section !== "history") return;
    const localSnap = getLocalTopicHistory();
    setLocalHistory(localSnap);
    if (!isAuthorized) {
      setHistoryTopics([]);
      setHistoryHasMore(false);
      setHistoryLoading(false);
      return;
    }
    if (historyLoadedOwner === ownerKey && historyRetryNonce === 0) return;
    let cancelled = false;
    setHistoryLoading(localSnap.length === 0 && historyTopics.length === 0);
    setHistoryError(null);
    setHistoryPage(0);
    fetchReadHistoryTopics(0)
      .then((res) => {
        if (cancelled) return;
        setHistoryTopics(res.topics);
        setHistoryHasMore(res.hasMore);
        setHistoryLoadedOwner(ownerKey);
        setHistoryError(null);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setHistoryError(classifyVerifyRecoveryError(err, "云端阅读历史加载失败，请重试"));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, isAuthorized, ownerKey, historyRetryNonce]);

  // History cloud `in:seen` search
  useEffect(() => {
    if (section !== "history" || !isAuthorized) {
      historySearchSeqRef.current += 1;
      setHistoryCloudHits([]);
      setHistoryCloudSearching(false);
      return;
    }
    const seenQuery = buildSeenHistorySearchQuery(historySearchQuery);
    if (!seenQuery) {
      historySearchSeqRef.current += 1;
      setHistoryCloudHits([]);
      setHistoryCloudSearching(false);
      return;
    }
    const cached = historyCloudSearchCache.get(seenQuery);
    if (cached) {
      historySearchSeqRef.current += 1;
      setHistoryCloudHits(cached);
      setHistoryCloudSearching(false);
      return;
    }
    const seq = ++historySearchSeqRef.current;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled || seq !== historySearchSeqRef.current) return;
      setHistoryCloudSearching(true);
      searchCommunity(seenQuery, 1)
        .then((res) => {
          if (cancelled || seq !== historySearchSeqRef.current) return;
          const mapped: SearchableHistoryItem[] = [];
          const seenTopicIds = new Set<number>();
          const floors = readFloorsRef.current;
          for (const hit of res.posts) {
            if (!hit.topicId || seenTopicIds.has(hit.topicId)) continue;
            seenTopicIds.add(hit.topicId);
            mapped.push({
              topicId: hit.topicId,
              title: hit.title,
              categoryName: hit.categoryName,
              categoryColorHex: hit.categoryColorHex,
              authorUsername: hit.username,
              authorAvatar: hit.avatarTemplate,
              replyCount: Math.max(0, (hit.postsCount || 1) - 1),
              timeIso: hit.createdAt,
              resumeFloor: floors[String(hit.topicId)] || hit.postNumber || undefined,
              fromCloudSearch: true,
            });
          }
          historyCloudSearchCache.set(seenQuery, mapped);
          setHistoryCloudHits(mapped);
        })
        .catch(() => {
          if (!cancelled && seq === historySearchSeqRef.current) setHistoryCloudHits([]);
        })
        .finally(() => {
          if (!cancelled && seq === historySearchSeqRef.current) setHistoryCloudSearching(false);
        });
    }, 360);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [section, isAuthorized, historySearchQuery]);

  // Load Cloud Drafts once per session (or on explicit retry)
  useEffect(() => {
    if (section !== "drafts" || !isAuthorized) return;
    if (draftsLoadedOwner === ownerKey && draftsRetryNonce === 0) return;
    let cancelled = false;
    setDraftsLoading(cloudDrafts.length === 0 && Object.keys(drafts).length === 0);
    setDraftsError(null);
    fetchCloudDrafts()
      .then((list) => {
        if (cancelled) return;
        setCloudDrafts(list);
        setDraftsLoadedOwner(ownerKey);
        setDraftsError(null);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setDraftsError(classifyVerifyRecoveryError(err, "云端草稿加载失败，请重试"));
      })
      .finally(() => {
        if (!cancelled) setDraftsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, isAuthorized, ownerKey, draftsRetryNonce]);

  // Load Activity per sub-filter (preserving already-loaded pages when switching sub-tabs or clicking items!)
  useEffect(() => {
    if (section !== "activity" || !isAuthorized || !currentUser?.username) return;
    const isPending = activityFilter === "pending";
    const alreadyLoaded = isPending
      ? pendingLoaded
      : Array.isArray(activitiesByFilter[activityFilter]);
    if (alreadyLoaded && activityRetryNonce === 0) return;

    let cancelled = false;
    setActivityLoading(!alreadyLoaded);
    setActivityError(null);
    if (isPending) {
      fetchPendingPosts(currentUser.username)
        .then((list) => {
          if (cancelled) return;
          setPendingPosts(list);
          setPendingLoaded(true);
          setActivityError(null);
        })
        .catch((err: any) => {
          if (cancelled) return;
          setActivityError(classifyVerifyRecoveryError(err, "待审核列表加载失败，请重试"));
        })
        .finally(() => {
          if (!cancelled) setActivityLoading(false);
        });
    } else {
      fetchUserActions(currentUser.username, activityFilter, 0)
        .then((list) => {
          if (cancelled) return;
          setActivitiesByFilter((prev) => ({ ...prev, [activityFilter]: list }));
          setActivityHasMoreByFilter((prev) => ({
            ...prev,
            [activityFilter]: list.length >= 25,
          }));
          setActivityError(null);
        })
        .catch((err: any) => {
          if (cancelled) return;
          setActivityError(classifyVerifyRecoveryError(err, "动态加载失败，请重试"));
        })
        .finally(() => {
          if (!cancelled) setActivityLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [section, isAuthorized, currentUser?.username, activityFilter, activityRetryNonce]);

  // Recover automatically after Cloudflare verification succeeds
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs);
  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (section === "bookmarks" && bookmarksError) setBookmarksRetryNonce((n) => n + 1);
    else if (section === "history" && historyError) setHistoryRetryNonce((n) => n + 1);
    else if (section === "drafts" && draftsError) setDraftsRetryNonce((n) => n + 1);
    else if (section === "activity" && activityError) setActivityRetryNonce((n) => n + 1);
  }, [lastVerifiedAtMs, section, bookmarksError, historyError, draftsError, activityError]);

  const localDraftList = useMemo(() => Object.values(drafts), [drafts]);

  const availableBookmarkTags = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const bm of bookmarks) {
      const parsed = parseBookmarkName(String(bm?.name || ""));
      for (const tg of parsed.tags) {
        const key = tg.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(tg);
        }
      }
    }
    return out;
  }, [bookmarks]);

  const filteredBookmarks = useMemo(() => {
    if (!bookmarkTagFilter) return bookmarks;
    const target = bookmarkTagFilter.toLowerCase();
    return bookmarks.filter((bm) =>
      parseBookmarkName(String(bm?.name || "")).tags.some(
        (t) => t.toLowerCase() === target
      )
    );
  }, [bookmarks, bookmarkTagFilter]);

  const centeredTrackStyle = centeredFeedMaxWidthPx
    ? { maxWidth: `${centeredFeedMaxWidthPx}px` }
    : undefined;

  const triggerTopicClick = (
    e: React.MouseEvent,
    topicId: number,
    title: string,
    floor?: number
  ) => {
    onSelectStandaloneDraft(null);
    if (e.metaKey || e.ctrlKey) {
      onOpenTopicById(topicId, title, floor, { newTab: true });
    } else {
      onOpenTopicById(topicId, title, floor);
    }
  };

  const triggerTopicAuxClick = (
    e: React.MouseEvent,
    topicId: number,
    title: string,
    floor?: number
  ) => {
    if (e.button === 1) {
      e.preventDefault();
      onSelectStandaloneDraft(null);
      onOpenTopicById(topicId, title, floor, { newTab: true });
    }
  };

  const currentActivities = activitiesByFilter[activityFilter] ?? [];
  const currentActivityHasMore = Boolean(activityHasMoreByFilter[activityFilter]);

  return (
    <section
      data-testid="profile-workbench-pane"
      data-reader-collapsed={readerCollapsed ? "true" : "false"}
      className="lindo-pane-divider-r relative flex h-full w-full flex-col"
      style={{ backgroundColor: "var(--feed-surface)" }}
    >
      {/* 顶栏：← 返回我的 + 收藏 | 历史 | 草稿 | 活动 快捷切换条 */}
      <div
        onMouseDown={handleTitlebarMouseDown}
        className="lindo-feed-header lindo-hairline-b shrink-0 select-none"
      >
        <div
          className="lindo-feed-centered-track px-4 pt-3 pb-2.5"
          style={centeredTrackStyle}
        >
          <div
            className={`lindo-feed-topbar-row flex items-center justify-between gap-2${
              winCaptionInset ? " lindo-win-top-edge" : ""
            }`}
          >
            <button
              type="button"
              data-testid="profile-workbench-back-btn"
              onClick={onBackToProfile}
              className="lindo-no-drag lindo-interactive -ml-1.5 inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-semibold cursor-pointer"
              style={{ color: "var(--ink-primary)" }}
            >
              <LinDoIcons.ArrowLeft size={15.5} />
              <span>返回我的</span>
            </button>

            <div className="lindo-no-drag flex shrink-0 items-center gap-1">
              {section === "drafts" &&
                (localDraftList.length > 0 || cloudDrafts.length > 0) && (
                  <button
                    type="button"
                    onClick={() => setShowClearAllDraftsConfirm(true)}
                    className="lindo-interactive rounded-full px-2.5 py-1 text-[11.8px] font-medium cursor-pointer"
                    style={{ color: "#EF4444" }}
                  >
                    清空全部草稿
                  </button>
                )}
              {section === "history" && localHistory.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    clearLocalTopicHistory();
                    setLocalHistory([]);
                    await clearReadHistoryInRust().catch(() => {});
                    onHistoryCleared();
                    setToast("已清空本地阅读记录");
                  }}
                  className="lindo-interactive rounded-full px-2.5 py-1 text-[11.8px] font-medium cursor-pointer"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  清空本地记录
                </button>
              )}
              {onToggleReaderCollapse && (
                <button
                  type="button"
                  onClick={onToggleReaderCollapse}
                  title={readerCollapsed ? "展开右侧阅读栏" : "收起右侧阅读栏"}
                  aria-label={readerCollapsed ? "展开右侧阅读栏" : "收起右侧阅读栏"}
                  aria-pressed={readerCollapsed}
                  className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <PanelRightToggleIcon collapsed={readerCollapsed} size={16} />
                </button>
              )}
            </div>
          </div>

          {/* 快捷切换胶囊：收藏 | 历史 | 草稿 | 活动 */}
          <div
            role="tablist"
            aria-label="我的内容切换"
            className="lindo-no-drag mt-2 grid grid-cols-4 gap-1 rounded-xl p-1"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            {WORKBENCH_TABS.map((tab) => {
              const active = section === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`profile-workbench-tab-${tab.key}`}
                  onClick={() => {
                    if (tab.authOnly && !isAuthorized) {
                      onRequestGuestLogin(tab.guestTitle, tab.guestSub);
                      return;
                    }
                    if (scrollRef.current) {
                      scrollTopBySectionRef.current[section] = scrollRef.current.scrollTop;
                    }
                    onSelectSection(tab.key);
                  }}
                  className="rounded-lg py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--card-surface)" : "transparent",
                    color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* 收藏书签 #标签 筛选栏 */}
          {section === "bookmarks" && availableBookmarkTags.length > 0 && (
            <div
              data-testid="profile-bookmark-tag-filter"
              className="lindo-no-drag no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto pt-0.5"
            >
              <button
                type="button"
                aria-pressed={bookmarkTagFilter === null}
                onClick={() => setBookmarkTagFilter(null)}
                className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor:
                    bookmarkTagFilter === null
                      ? "var(--active-chip-bg)"
                      : "var(--subtle-surface)",
                  color:
                    bookmarkTagFilter === null
                      ? "var(--active-chip-text)"
                      : "var(--ink-secondary)",
                }}
              >
                全部 ({bookmarks.length})
              </button>
              {availableBookmarkTags.map((tg) => {
                const active =
                  bookmarkTagFilter !== null &&
                  bookmarkTagFilter.toLowerCase() === tg.toLowerCase();
                return (
                  <button
                    key={tg.toLowerCase()}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBookmarkTagFilter(active ? null : tg)}
                    className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: active
                        ? "var(--active-chip-bg)"
                        : "var(--subtle-surface)",
                      color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    #{tg}
                  </button>
                );
              })}
            </div>
          )}

          {/* 阅读历史搜索框 */}
          {section === "history" && (
            <div className="lindo-no-drag mt-2">
              <div
                className="flex h-8.5 items-center gap-2 rounded-xl px-3"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <LinDoIcons.Search
                  size={13.5}
                  className="shrink-0"
                  style={{ color: "var(--ink-tertiary)" }}
                />
                <input
                  type="text"
                  {...historySearchInput.inputProps}
                  placeholder="搜索历史帖子标题、作者、版块或 #ID…"
                  aria-label="搜索阅读历史"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
                {historyCloudSearching && (
                  <span
                    aria-label="正在检索"
                    className="inline-flex shrink-0 items-center"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <SmoothRefreshIcon spinning size={13} />
                  </span>
                )}
                {historySearchInput.inputValue && (
                  <button
                    type="button"
                    onClick={() => historySearchInput.setDirect("")}
                    aria-label="清空历史搜索"
                    className="lindo-interactive flex h-5 w-5 shrink-0 items-center justify-center rounded-full cursor-pointer"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <LinDoIcons.Close size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 活动二级筛选胶囊 */}
          {section === "activity" && (
            <div className="lindo-no-drag no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto pt-0.5">
              {(
                [
                  { key: "1,4,5", label: "全部动态" },
                  { key: "4", label: "发布主帖" },
                  { key: "5", label: "我的回复" },
                  { key: "1", label: "送出的赞" },
                  {
                    key: "pending",
                    label:
                      pendingPosts.length > 0
                        ? `待审核 (${pendingPosts.length})`
                        : "待审核",
                  },
                ] as const
              ).map((tab) => {
                const active = activityFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActivityFilter(tab.key)}
                    className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: active
                        ? "var(--active-chip-bg)"
                        : "var(--subtle-surface)",
                      color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 可滚动列表区（保留 scrollTop、筛选词与分页缓存） */}
      <div
        ref={scrollRef}
        data-testid="profile-workbench-scroll"
        onScroll={(e) => {
          scrollTopBySectionRef.current[section] = e.currentTarget.scrollTop;
        }}
        className="lindo-scroll flex-1 min-h-0"
      >
        <div
          className="lindo-feed-centered-track divide-y py-1"
          style={centeredTrackStyle}
        >
          {/* ==================== 1. 收藏 ==================== */}
          {section === "bookmarks" &&
            (bookmarksLoading ? (
              <div>
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-3.5">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="lindo-shimmer h-4 w-3/4 rounded" />
                      <div className="lindo-shimmer h-3 w-2/5 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : bookmarksError && bookmarks.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                  {bookmarksError.message}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  {resolveVerifyRecoveryLabel(bookmarksError) && onTriggerVerify && (
                    <button
                      type="button"
                      onClick={onTriggerVerify}
                      className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }}
                    >
                      {resolveVerifyRecoveryLabel(bookmarksError)}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setBookmarksRetryNonce((n) => n + 1)}
                    className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    重试
                  </button>
                </div>
              </div>
            ) : filteredBookmarks.length === 0 ? (
              <div
                className="p-12 text-center text-[13px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                {bookmarkTagFilter
                  ? `暂无带 #${bookmarkTagFilter} 标签的书签`
                  : "暂无收藏的书签"}
              </div>
            ) : (
              <>
                {filteredBookmarks.map((bm: any) => {
                  const bmTopicId = Number(bm.topic_id || bm.bookmarkable_id || 0);
                  const selected = selectedTopicId !== null && selectedTopicId === bmTopicId;
                  const catId = bm.category_id ? Number(bm.category_id) : undefined;
                  const catMeta = catId ? findCategoryMeta(catId) : undefined;
                  const cv = catMeta
                    ? resolveCategoryVisual(catMeta.name, catMeta.colorHex)
                    : null;
                  const floorNum = Number(bm.linked_post_number || bm.post_number || 1);
                  const parsedBm = parseBookmarkName(String(bm.name || ""));
                  const bmTags = parsedBm.tags;
                  const bmNote = parsedBm.note;
                  const reminderIso = String(bm.reminder_at || "").trim();
                  const bmTime = String(bm.updated_at || bm.created_at || "").trim();
                  const bmTitle = String(bm.title || bm.fancy_title || "收藏话题");
                  const excerptText = bm.excerpt
                    ? String(bm.excerpt)
                        .replace(/<[^>]+>/g, " ")
                        .replace(/\s+/g, " ")
                        .trim()
                    : "";
                  return (
                    <div
                      key={bm.id}
                      data-bookmark-topic-id={bmTopicId}
                      className="flex items-start justify-between gap-2 px-4 py-3 transition-colors"
                      style={
                        selected
                          ? { backgroundColor: "var(--selected-card-bg)" }
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          if (e.button === 1 && keepOpenTopics) e.preventDefault();
                        }}
                        onAuxClick={(e) =>
                          triggerTopicAuxClick(e, bmTopicId, bmTitle, floorNum)
                        }
                        onClick={(e) =>
                          triggerTopicClick(e, bmTopicId, bmTitle, floorNum)
                        }
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="truncate text-[13.8px] font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            {bmTitle}
                          </span>
                          {bmTime && (
                            <span
                              className="shrink-0 text-[11px] tabular-nums"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              {formatRelativeTime(bmTime)}
                            </span>
                          )}
                        </div>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {catMeta && cv && (
                            <LinDoCategoryBadge
                              name={catMeta.displayName || catMeta.name}
                              fallbackColor={cv.dotColor}
                              iconSize={10.5}
                              className="text-[11px]"
                            />
                          )}
                          <span>#{floorNum} 楼</span>
                          {bmTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full px-1.5 py-[0.5px] text-[10.8px] font-medium"
                              style={{
                                backgroundColor: "var(--active-chip-bg)",
                                color: "var(--active-chip-text)",
                              }}
                            >
                              #{tag}
                            </span>
                          ))}
                          {bmNote && (
                            <span
                              className="rounded px-1.5 py-[0.5px] text-[10.8px] font-medium"
                              style={{
                                backgroundColor: "var(--subtle-surface)",
                                color: "var(--ink-secondary)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              备注：{bmNote}
                            </span>
                          )}
                          {reminderIso && (
                            <span
                              className="rounded px-1.5 py-[0.5px] text-[10.8px] font-medium tabular-nums"
                              style={{
                                backgroundColor: "var(--subtle-surface)",
                                color: "var(--brand-gold)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              提醒：{reminderIso.slice(0, 16).replace("T", " ")}
                            </span>
                          )}
                        </div>
                        {excerptText && (
                          <p
                            className="mt-1 line-clamp-2 text-[12px] leading-relaxed"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            {excerptText}
                          </p>
                        )}
                      </button>

                      <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          title="编辑书签"
                          aria-label="编辑书签"
                          onClick={() => setEditingBookmarkRow(bm)}
                          className="lindo-interactive rounded-full p-1.5"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <LinDoIcons.Edit size={13.5} />
                        </button>
                        <button
                          type="button"
                          title="移除书签"
                          aria-label="移除书签"
                          onClick={async () => {
                            try {
                              await deleteBookmarkById(Number(bm.id));
                              setBookmarks((prev) => prev.filter((x) => x.id !== bm.id));
                              setToast("已移除书签");
                            } catch {
                              setToast("移除失败");
                            }
                          }}
                          className="lindo-interactive rounded-full p-1.5"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <LinDoIcons.Trash size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}

                {bookmarksHasMore && (
                  <div className="py-3 text-center">
                    <button
                      type="button"
                      disabled={loadingMoreBookmarks}
                      onClick={async () => {
                        if (!currentUser?.username || loadingMoreBookmarks) return;
                        const nextPage = bookmarksPage + 1;
                        setLoadingMoreBookmarks(true);
                        setBookmarksError(null);
                        try {
                          const res = await fetchUserBookmarksPage(
                            currentUser.username,
                            nextPage
                          );
                          ingestBookmarkNamesIntoHistory(
                            currentUser.username,
                            res.bookmarks.map((b: any) => b?.name)
                          );
                          setBookmarks((prev) => {
                            const seen = new Set(prev.map((x) => x.id));
                            return [
                              ...prev,
                              ...res.bookmarks.filter((x) => !seen.has(x.id)),
                            ];
                          });
                          setBookmarksPage(nextPage);
                          setBookmarksHasMore(res.hasMore);
                        } catch (err: any) {
                          setBookmarksError(
                            classifyVerifyRecoveryError(err, "加载更多书签失败，请重试")
                          );
                        } finally {
                          setLoadingMoreBookmarks(false);
                        }
                      }}
                      className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      {loadingMoreBookmarks ? "正在加载..." : "加载更多书签"}
                    </button>
                  </div>
                )}
              </>
            ))}

          {/* ==================== 2. 历史 ==================== */}
          {section === "history" &&
            (() => {
              if (historyLoading) {
                return (
                  <div>
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="flex items-center gap-3 px-4 py-3.5">
                        <div className="lindo-shimmer h-9 w-9 shrink-0 rounded-full" />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="lindo-shimmer h-4 w-3/4 rounded" />
                          <div className="lindo-shimmer h-3 w-2/5 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                );
              }
              const mergedMap = new Map<number, SearchableHistoryItem>();
              for (const loc of localHistory) {
                mergedMap.set(loc.topicId, {
                  topicId: loc.topicId,
                  title: loc.title,
                  categoryName: loc.categoryName,
                  categoryColorHex: loc.categoryColorHex,
                  authorUsername: loc.authorUsername,
                  authorName: loc.authorName,
                  authorAvatar: loc.authorAvatar,
                  replyCount: loc.replyCount,
                  timeIso: loc.visitedAt,
                  resumeFloor: readFloors[String(loc.topicId)] || undefined,
                });
              }
              for (const st of historyTopics) {
                if (!mergedMap.has(st.id)) {
                  mergedMap.set(st.id, {
                    topicId: st.id,
                    title: st.title,
                    categoryName: st.categoryName,
                    categoryColorHex: st.categoryColorHex,
                    authorUsername: st.originalPoster.username,
                    authorName: st.originalPoster.name,
                    authorAvatar:
                      st.originalPoster.animatedAvatar || st.originalPoster.avatarTemplate,
                    replyCount: st.replyCount,
                    timeIso: st.lastPostedAt || st.createdAt,
                    tags: st.tags,
                    resumeFloor:
                      readFloors[String(st.id)] || st.lastReadPostNumber || undefined,
                  });
                }
              }
              for (const [tidStr, floor] of Object.entries(readFloors).reverse()) {
                const tid = Number(tidStr);
                if (!tid || mergedMap.has(tid)) continue;
                const matched = knownTopics.find((t) => t.id === tid);
                if (matched && matched.title && !/^话题\s*#\d+$/.test(matched.title)) {
                  mergedMap.set(tid, {
                    topicId: tid,
                    title: matched.title,
                    categoryName: matched.categoryName,
                    categoryColorHex: matched.categoryColorHex,
                    authorUsername: matched.originalPoster.username,
                    authorName: matched.originalPoster.name,
                    authorAvatar:
                      matched.originalPoster.animatedAvatar ||
                      matched.originalPoster.avatarTemplate,
                    replyCount: matched.replyCount,
                    timeIso: matched.lastPostedAt || matched.createdAt,
                    tags: matched.tags,
                    resumeFloor: floor,
                  });
                }
              }

              const allHistory = Array.from(mergedMap.values());
              const hasSearchQuery = deferredHistorySearchQuery.trim().length > 0;
              const displayHistory = filterAndMergeHistoryItems(
                allHistory,
                historyCloudHits,
                deferredHistorySearchQuery
              );

              if (displayHistory.length === 0) {
                if (historyError && !hasSearchQuery) {
                  return (
                    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                      <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                        {historyError.message}
                      </p>
                      <button
                        type="button"
                        onClick={() => setHistoryRetryNonce((n) => n + 1)}
                        className="mt-3 rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        重试
                      </button>
                    </div>
                  );
                }
                return (
                  <div
                    className="flex flex-col items-center justify-center gap-2 p-12 text-center text-[13px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <MascotIllustration
                      pose={historyCloudSearching ? "waiting" : "rest"}
                      sizePx={28}
                      className="opacity-80"
                    />
                    <span>
                      {hasSearchQuery
                        ? historyCloudSearching
                          ? `正在检索「${historySearchQuery.trim()}」的阅读记录…`
                          : `未找到包含「${historySearchQuery.trim()}」的历史帖子`
                        : "暂无浏览记录"}
                    </span>
                  </div>
                );
              }

              return (
                <>
                  {displayHistory.map((h) => {
                    const selected =
                      selectedTopicId !== null && selectedTopicId === h.topicId;
                    const cv = resolveCategoryVisual(
                      h.categoryName || "",
                      h.categoryColorHex
                    );
                    return (
                      <button
                        key={h.topicId}
                        type="button"
                        data-history-topic-id={h.topicId}
                        onMouseDown={(e) => {
                          if (e.button === 1 && keepOpenTopics) e.preventDefault();
                        }}
                        onAuxClick={(e) =>
                          triggerTopicAuxClick(e, h.topicId, h.title, h.resumeFloor)
                        }
                        onClick={(e) =>
                          triggerTopicClick(e, h.topicId, h.title, h.resumeFloor)
                        }
                        className="cursor-pointer flex w-full items-start gap-3 px-4 py-3 text-left transition-colors"
                        style={
                          selected
                            ? { backgroundColor: "var(--selected-card-bg)" }
                            : undefined
                        }
                      >
                        <AvatarWithFlair
                          username={h.authorUsername}
                          avatarTemplate={h.authorAvatar}
                          sizePx={36}
                          className="mt-0.5 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-3">
                            <span
                              className="line-clamp-1 text-[14.2px] font-semibold leading-snug"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {h.title}
                            </span>
                            {h.timeIso && (
                              <span
                                className="shrink-0 text-[11.2px] tabular-nums"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                {formatRelativeTime(h.timeIso)}
                              </span>
                            )}
                          </div>
                          <div
                            className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            {h.categoryName && (
                              <>
                                <LinDoCategoryBadge
                                  name={h.categoryName}
                                  fallbackColor={cv.dotColor}
                                  iconSize={11.5}
                                  className="text-[12px]"
                                />
                                <span style={{ color: "var(--ink-tertiary)" }}>·</span>
                              </>
                            )}
                            <span>{h.authorName || `@${h.authorUsername}`}</span>
                            {h.replyCount > 0 && (
                              <>
                                <span style={{ color: "var(--ink-tertiary)" }}>·</span>
                                <span style={{ color: "var(--ink-tertiary)" }}>
                                  {formatCompactCount(h.replyCount)} 条回复
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}

                  {!hasSearchQuery && isAuthorized && historyHasMore && (
                    <div className="py-3 text-center">
                      <button
                        type="button"
                        disabled={loadingMoreHistory}
                        onClick={async () => {
                          if (loadingMoreHistory) return;
                          const nextP = historyPage + 1;
                          setLoadingMoreHistory(true);
                          try {
                            const more = await fetchReadHistoryTopics(nextP);
                            setHistoryTopics((prev) => {
                              const seen = new Set(prev.map((x) => x.id));
                              return [
                                ...prev,
                                ...more.topics.filter((x) => !seen.has(x.id)),
                              ];
                            });
                            setHistoryPage(nextP);
                            setHistoryHasMore(more.hasMore);
                            setHistoryError(null);
                          } catch (err: any) {
                            setHistoryError(
                              classifyVerifyRecoveryError(
                                err,
                                "加载更早浏览记录失败，请重试"
                              )
                            );
                          } finally {
                            setLoadingMoreHistory(false);
                          }
                        }}
                        className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                        style={{ color: "var(--active-chip-text)" }}
                      >
                        {loadingMoreHistory ? "正在加载..." : "加载更早浏览记录"}
                      </button>
                    </div>
                  )}
                </>
              );
            })()}

          {/* ==================== 3. 草稿 ==================== */}
          {section === "drafts" &&
            (() => {
              if (draftsLoading) {
                return (
                  <div>
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="space-y-2 px-4 py-3.5">
                        <div className="lindo-shimmer h-4 w-2/3 rounded" />
                        <div className="lindo-shimmer h-3 w-1/2 rounded" />
                      </div>
                    ))}
                  </div>
                );
              }
              const matchKey = (draft: LocalDraftRecord | CloudDraftItem, key: string) => {
                if (draft.action === "REPLY" && draft.topicId)
                  return `reply_${draft.topicId}_${draft.replyToPostNumber ?? 0}`;
                if (draft.action === "EDIT" && draft.postId)
                  return `edit_${draft.postId}`;
                return key;
              };

              type MergedDraftRow = {
                canonicalKey: string;
                local?: LocalDraftRecord;
                cloud?: CloudDraftItem;
              };
              const mergedMap = new Map<string, MergedDraftRow>();
              for (const ld of localDraftList) {
                const ck = matchKey(ld, ld.key);
                const rowKey = mergedMap.has(ck) ? `local:${ld.key}` : ck;
                mergedMap.set(rowKey, { canonicalKey: rowKey, local: ld });
              }
              for (const cd of cloudDrafts) {
                const ck = matchKey(cd, cd.draftKey);
                const prev = mergedMap.get(ck);
                if (prev) prev.cloud = cd;
                else mergedMap.set(ck, { canonicalKey: ck, cloud: cd });
              }
              const mergedRows = Array.from(mergedMap.values());

              if (mergedRows.length === 0) {
                if (draftsError) {
                  return (
                    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                      <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                        {draftsError.message}
                      </p>
                      <button
                        type="button"
                        onClick={() => setDraftsRetryNonce((n) => n + 1)}
                        className="mt-3 rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        重试
                      </button>
                    </div>
                  );
                }
                return (
                  <div
                    className="p-12 text-center text-[13px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    暂无草稿记录
                  </div>
                );
              }

              return (
                <>
                  {mergedRows.map((row) => {
                    const src = row.local;
                    const csrc = row.cloud;
                    const isPm = csrc?.action === "PRIVATE_MESSAGE";
                    const draftTopicId = Number(src?.topicId ?? csrc?.topicId ?? 0) || undefined;
                    const replyFloor =
                      Number(src?.replyToPostNumber ?? csrc?.replyToPostNumber ?? 0) || 1;
                    const action: "NEW_TOPIC" | "REPLY" | "EDIT" =
                      src?.action ??
                      (csrc?.action === "EDIT"
                        ? "EDIT"
                        : csrc?.action === "REPLY"
                          ? "REPLY"
                          : "NEW_TOPIC");
                    const primaryTitle =
                      src?.title ||
                      csrc?.title ||
                      (isPm
                        ? csrc?.recipients
                          ? `私信给 ${csrc.recipients}`
                          : "站内私信草稿"
                        : draftTopicId
                          ? `回复话题 #${draftTopicId}`
                          : "未命名新话题");
                    const primaryRaw = src?.raw || csrc?.raw || "";
                    const badgeText =
                      src && csrc ? "本地 + 云端" : src ? "本地" : "云端";
                    const selected =
                      (selectedDraftKey && selectedDraftKey === row.canonicalKey) ||
                      (draftTopicId && selectedTopicId === draftTopicId);

                    const buildComposerReq = (): ComposerLaunchRequest => ({
                      action,
                      topicId: draftTopicId,
                      postId: src?.postId ?? csrc?.postId ?? undefined,
                      replyToPostNumber:
                        src?.replyToPostNumber ?? csrc?.replyToPostNumber ?? undefined,
                      initialCategoryId:
                        src?.categoryId ?? csrc?.categoryId ?? undefined,
                      initialTitle: src?.title ?? csrc?.title ?? "",
                      initialRaw: primaryRaw,
                      initialTags: src?.tags ?? csrc?.tags ?? [],
                      draftKeyOverride:
                        src?.key ?? (action === "EDIT" ? csrc?.draftKey : undefined),
                    });

                    const buildPreviewItem = (): ProfileDraftPreviewItem => ({
                      canonicalKey: row.canonicalKey,
                      badgeText,
                      title: src?.title ?? csrc?.title ?? "",
                      raw: primaryRaw,
                      action,
                      topicId: draftTopicId,
                      postId: src?.postId ?? csrc?.postId ?? undefined,
                      replyToPostNumber:
                        src?.replyToPostNumber ?? csrc?.replyToPostNumber ?? undefined,
                      categoryId: src?.categoryId ?? csrc?.categoryId ?? undefined,
                      tags: src?.tags ?? csrc?.tags ?? [],
                      localKey: src?.key,
                      cloudDraftKey: csrc?.draftKey,
                      cloudSequence: csrc?.sequence,
                    });

                    return (
                      <div
                        key={row.canonicalKey}
                        data-draft-key={row.canonicalKey}
                        className="flex items-center justify-between gap-2 px-4 py-3 transition-colors"
                        style={
                          selected
                            ? { backgroundColor: "var(--selected-card-bg)" }
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            if (e.button === 1 && keepOpenTopics && draftTopicId) {
                              e.preventDefault();
                            }
                          }}
                          onAuxClick={(e) => {
                            if (draftTopicId) {
                              triggerTopicAuxClick(e, draftTopicId, primaryTitle, replyFloor);
                            }
                          }}
                          onClick={(e) => {
                            if (isPm && onOpenMessages) {
                              onOpenMessages();
                              return;
                            }
                            if (draftTopicId) {
                              triggerTopicClick(e, draftTopicId, primaryTitle, replyFloor);
                              return;
                            }
                            onSelectStandaloneDraft(buildPreviewItem());
                          }}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-semibold"
                              style={
                                csrc
                                  ? {
                                      backgroundColor: "var(--active-chip-bg)",
                                      color: "var(--brand-gold)",
                                    }
                                  : {
                                      backgroundColor: "var(--tonal-pill)",
                                      color: "var(--ink-secondary)",
                                    }
                              }
                            >
                              {badgeText}
                            </span>
                            {isPm && (
                              <span
                                className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-semibold"
                                style={{
                                  backgroundColor: "var(--subtle-surface)",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--hairline)",
                                }}
                              >
                                私信
                              </span>
                            )}
                            <span
                              className="truncate text-[13.5px] font-semibold"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {primaryTitle}
                            </span>
                          </div>
                          {primaryRaw && (
                            <p
                              className="mt-1 line-clamp-2 text-[12px]"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              {primaryRaw}
                            </p>
                          )}
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          {!isPm && (
                            <button
                              type="button"
                              title="继续编辑"
                              aria-label="继续编辑"
                              onClick={() => onResumeComposerDraft(buildComposerReq())}
                              className="lindo-interactive rounded-full p-1.5"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              <LinDoIcons.Edit size={13.5} />
                            </button>
                          )}
                          <button
                            type="button"
                            title="删除草稿"
                            aria-label="删除草稿"
                            onClick={async () => {
                              try {
                                if (src) {
                                  await deleteLocalDraftInRust(src.key).catch(() => {});
                                  onDraftsChanged();
                                }
                                if (csrc) {
                                  await deleteCloudDraft(csrc.draftKey, csrc.sequence);
                                  setCloudDrafts((prev) =>
                                    prev.filter((x) => x.draftKey !== csrc.draftKey)
                                  );
                                }
                                if (selectedDraftKey === row.canonicalKey) {
                                  onSelectStandaloneDraft(null);
                                }
                              } catch {
                                setToast("删除云端草稿失败");
                              }
                            }}
                            className="lindo-interactive rounded-full p-1.5"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <LinDoIcons.Trash size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              );
            })()}

          {/* ==================== 4. 活动 ==================== */}
          {section === "activity" &&
            (activityLoading ? (
              <div>
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="space-y-2 px-4 py-3.5">
                    <div className="lindo-shimmer h-4 w-3/4 rounded" />
                    <div className="lindo-shimmer h-3 w-2/5 rounded" />
                  </div>
                ))}
              </div>
            ) : activityFilter === "pending" ? (
              activityError && pendingPosts.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                  <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                    {activityError.message}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActivityRetryNonce((n) => n + 1)}
                    className="mt-3 rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    重试
                  </button>
                </div>
              ) : pendingPosts.length === 0 ? (
                <div className="p-12 text-center">
                  <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                    暂无待审核内容
                  </p>
                </div>
              ) : (
                <>
                  {pendingPosts.map((item) => {
                    const catMeta = item.categoryId
                      ? findCategoryMeta(item.categoryId)
                      : undefined;
                    const cv = catMeta
                      ? resolveCategoryVisual(catMeta.name, catMeta.colorHex)
                      : null;
                    const isReplyPending = Boolean(item.topicId && item.topicId > 0);
                    const isExpanded = expandedPendingId === item.id;
                    const selected =
                      isReplyPending &&
                      selectedTopicId !== null &&
                      selectedTopicId === item.topicId;
                    return (
                      <button
                        key={`pending_${item.id}`}
                        type="button"
                        onMouseDown={(e) => {
                          if (e.button === 1 && keepOpenTopics && isReplyPending) {
                            e.preventDefault();
                          }
                        }}
                        onAuxClick={(e) => {
                          if (isReplyPending && item.topicId) {
                            triggerTopicAuxClick(
                              e,
                              item.topicId,
                              item.title || "待审核话题",
                              1
                            );
                          }
                        }}
                        onClick={(e) => {
                          if (isReplyPending && item.topicId) {
                            triggerTopicClick(
                              e,
                              item.topicId,
                              item.title || "待审核话题",
                              1
                            );
                          } else {
                            setExpandedPendingId((prev) =>
                              prev === item.id ? null : item.id
                            );
                          }
                        }}
                        className="cursor-pointer flex w-full flex-col px-4 py-3 text-left transition-colors"
                        style={
                          selected
                            ? { backgroundColor: "var(--selected-card-bg)" }
                            : undefined
                        }
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-semibold"
                              style={{
                                backgroundColor:
                                  "color-mix(in srgb, var(--brand-gold) 18%, transparent)",
                                color: "var(--brand-gold)",
                              }}
                            >
                              审核中
                            </span>
                            <span
                              className="truncate text-[13.6px] font-semibold"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {item.title ||
                                (isReplyPending
                                  ? `回复话题 #${item.topicId}`
                                  : "待审核新话题")}
                            </span>
                          </div>
                          <span
                            className="shrink-0 text-[11px] tabular-nums"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {formatRelativeTime(item.createdAt)}
                          </span>
                        </div>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {catMeta && cv && (
                            <LinDoCategoryBadge
                              name={catMeta.displayName || catMeta.name}
                              fallbackColor={cv.dotColor}
                              iconSize={10.5}
                              className="text-[11px]"
                            />
                          )}
                          <span>
                            {isReplyPending
                              ? "回复待审核 · 点击查看原帖"
                              : "新话题待审核 · 点击展开预览"}
                          </span>
                        </div>
                        {item.rawText && (
                          <p
                            className={`mt-1.5 whitespace-pre-wrap break-words text-[12px] ${
                              isExpanded ? "" : "line-clamp-2"
                            }`}
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            {item.rawText}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </>
              )
            ) : activityError && currentActivities.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                  {activityError.message}
                </p>
                <button
                  type="button"
                  onClick={() => setActivityRetryNonce((n) => n + 1)}
                  className="mt-3 rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  重试
                </button>
              </div>
            ) : currentActivities.length === 0 ? (
              <div
                className="p-12 text-center text-[13px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                暂无相关社区动态
              </div>
            ) : (
              <>
                {currentActivities.map((act: any, idx: number) => {
                  const actTopicId = Number(act.topic_id || 0);
                  const selected =
                    selectedTopicId !== null && selectedTopicId === actTopicId;
                  const catId = act.category_id ? Number(act.category_id) : undefined;
                  const catMeta = catId ? findCategoryMeta(catId) : undefined;
                  const cv = catMeta
                    ? resolveCategoryVisual(catMeta.name, catMeta.colorHex)
                    : null;
                  const postNum = Number(act.post_number || 1);
                  const actTitle = String(act.title || "社区动态");
                  return (
                    <button
                      key={`${actTopicId}_${postNum}_${idx}`}
                      type="button"
                      data-activity-topic-id={actTopicId}
                      onMouseDown={(e) => {
                        if (e.button === 1 && keepOpenTopics) e.preventDefault();
                      }}
                      onAuxClick={(e) =>
                        triggerTopicAuxClick(e, actTopicId, actTitle, postNum)
                      }
                      onClick={(e) =>
                        triggerTopicClick(e, actTopicId, actTitle, postNum)
                      }
                      className="cursor-pointer flex w-full flex-col px-4 py-3 text-left transition-colors"
                      style={
                        selected
                          ? { backgroundColor: "var(--selected-card-bg)" }
                          : undefined
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="truncate text-[13.6px] font-semibold"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {actTitle}
                        </span>
                        <span
                          className="shrink-0 text-[11px] tabular-nums"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          {formatRelativeTime(act.created_at)}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {catMeta && cv && (
                          <LinDoCategoryBadge
                            name={catMeta.displayName || catMeta.name}
                            fallbackColor={cv.dotColor}
                            iconSize={10.5}
                            className="text-[11px]"
                          />
                        )}
                        <span>#{postNum} 楼</span>
                      </div>
                      {act.excerpt && (
                        <SafeForumExcerptHtml
                          as="span"
                          html={act.excerpt}
                          className="lindo-excerpt-html mt-1 line-clamp-2 text-[12px]"
                          style={{ color: "var(--ink-secondary)" }}
                        />
                      )}
                    </button>
                  );
                })}

                {currentActivityHasMore && (
                  <div className="py-3 text-center">
                    <button
                      type="button"
                      disabled={loadingMoreActivity}
                      onClick={async () => {
                        if (!currentUser?.username || loadingMoreActivity) return;
                        setLoadingMoreActivity(true);
                        setActivityError(null);
                        try {
                          const more = await fetchUserActions(
                            currentUser.username,
                            activityFilter,
                            currentActivities.length
                          );
                          setActivitiesByFilter((prev) => ({
                            ...prev,
                            [activityFilter]: [...(prev[activityFilter] ?? []), ...more],
                          }));
                          setActivityHasMoreByFilter((prev) => ({
                            ...prev,
                            [activityFilter]: more.length >= 25,
                          }));
                        } catch (err: any) {
                          setActivityError(
                            classifyVerifyRecoveryError(err, "加载更多动态失败，请重试")
                          );
                        } finally {
                          setLoadingMoreActivity(false);
                        }
                      }}
                      className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      {loadingMoreActivity ? "正在加载..." : "加载更多动态"}
                    </button>
                  </div>
                )}
              </>
            ))}
        </div>
      </div>

      {/* 书签备注/标签/提醒编辑弹窗（已 Portal 到 document.body） */}
      {editingBookmarkRow && (
        <BookmarkReminderModal
          postId={Number(
            editingBookmarkRow.bookmarkable_id || editingBookmarkRow.topic_id || 0
          )}
          postNumber={Number(
            editingBookmarkRow.linked_post_number || editingBookmarkRow.post_number || 1
          )}
          bookmarkableType={
            String(editingBookmarkRow.bookmarkable_type || "Post") === "Topic"
              ? "Topic"
              : "Post"
          }
          topicId={Number(editingBookmarkRow.topic_id || 0) || null}
          isCurrentlyBookmarked={true}
          existingBookmarkId={Number(editingBookmarkRow.id)}
          initialName={
            editingBookmarkRow.name ? String(editingBookmarkRow.name) : null
          }
          initialReminderAt={
            editingBookmarkRow.reminder_at
              ? String(editingBookmarkRow.reminder_at)
              : null
          }
          accountUsername={currentUser?.username ?? null}
          knownBookmarkNames={bookmarks.map((b: any) => b?.name)}
          onSaved={({ id, name, reminderAt }) => {
            if (!id) {
              setBookmarks((prev) =>
                prev.filter((x) => Number(x.id) !== Number(editingBookmarkRow.id))
              );
              setToast("已移除书签");
            } else {
              setBookmarks((prev) =>
                prev.map((x) =>
                  Number(x.id) === Number(editingBookmarkRow.id)
                    ? {
                        ...x,
                        id,
                        name: name ?? "",
                        reminder_at: reminderAt ?? null,
                      }
                    : x
                )
              );
              setToast("已更新书签");
            }
          }}
          onClose={() => setEditingBookmarkRow(null)}
        />
      )}

      {/* 清空全部草稿二次确认框（已 Portal 到 document.body） */}
      {showClearAllDraftsConfirm && (
        <ConfirmDialog
          title="清空全部草稿？"
          detail="将永久删除所有本地与云端未发送草稿，此操作不可撤销。"
          confirmLabel="全部清空"
          destructive
          onCancel={() => setShowClearAllDraftsConfirm(false)}
          onConfirm={async () => {
            setShowClearAllDraftsConfirm(false);
            await Promise.all([
              ...localDraftList.map((d) => deleteLocalDraftInRust(d.key).catch(() => {})),
              ...cloudDrafts.map((cd) =>
                deleteCloudDraft(cd.draftKey, cd.sequence).catch(() => {})
              ),
            ]);
            setCloudDrafts([]);
            onSelectStandaloneDraft(null);
            onDraftsChanged();
            setToast("已清空全部草稿");
          }}
        />
      )}

      {toast && (
        <div
          className="pointer-events-none fixed bottom-8 left-1/2 z-[70] -translate-x-1/2 rounded-full px-4 py-1.5 text-[12.5px] font-medium shadow-xl whitespace-nowrap w-max"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          {toast}
        </div>
      )}
    </section>
  );
};
