// @contract
// Owned state:    per-mount pinned topic callbacks & OP metadata backfill effects (zero module singletons)
// Inputs/Events:  usePinnedTopics(options) -> persistPinnedTopics, togglePinTopic, unpinTopic, movePinnedTopic, getPinnedDrawerAnchorRect
// Forbidden:      module-level mutable state, DOM contain/transform side effects
// Log tag:        [desktop.pinned_topics]
// Targeted test:  scripts/fast-verify.sh --desktop-ts-only

import { useCallback, useEffect, useRef } from "react";
import type React from "react";
import { savePinnedTopicsInRust } from "../lib/bootstrap";
import type {
  CategoryMeta,
  FeedSort,
  PinnedTopicRecord,
  TopicDetailModel,
  TopicSummary,
} from "../lib/types";

export interface UsePinnedTopicsOptions {
  pinnedTopicsRef: React.MutableRefObject<PinnedTopicRecord[]>;
  setPinnedTopics: React.Dispatch<React.SetStateAction<PinnedTopicRecord[]>>;
  normalizePinnedTopicList: (list: PinnedTopicRecord[]) => PinnedTopicRecord[];
  maxPinnedTopics: number;
  setGlobalNotice: (msg: string) => void;
  categories: CategoryMeta[];
  currentSort: FeedSort;
  topics: TopicSummary[];
  activeDetail: TopicDetailModel | null;
  msgDetail: TopicDetailModel | null;
  sidebarCollapsed: boolean;
  platform: string;
  getLeftPaneElement: () => HTMLDivElement | null;
  splitWorkspace: boolean;
  feedCollapsed: boolean;
  readerCollapsed: boolean;
  isWideLayout: boolean;
}

export function usePinnedTopics(opts: UsePinnedTopicsOptions) {
  const {
    pinnedTopicsRef,
    setPinnedTopics,
    normalizePinnedTopicList,
    maxPinnedTopics,
    setGlobalNotice,
    categories,
    currentSort,
    topics,
    activeDetail,
    msgDetail,
    sidebarCollapsed,
    platform,
    getLeftPaneElement,
    splitWorkspace,
    feedCollapsed,
    readerCollapsed,
    isWideLayout,
  } = opts;

  const persistPinnedTopics = useCallback((next: PinnedTopicRecord[]) => {
    const normalized = normalizePinnedTopicList(next);
    pinnedTopicsRef.current = normalized;
    setPinnedTopics(normalized);
    savePinnedTopicsInRust(normalized).catch(() => {});
  }, [normalizePinnedTopicList, pinnedTopicsRef, setPinnedTopics]);

  const togglePinTopic = useCallback(
    (
      summary: Pick<TopicSummary, "id" | "title" | "tags" | "categoryId" | "categoryName" | "categoryColorHex"> &
        Partial<Pick<TopicSummary, "slug" | "originalPoster">>,
      detail?: Pick<TopicDetailModel, "title" | "categoryId" | "categoryName" | "categoryColorHex" |
        "tags" | "opUsername" | "opAvatarTemplate" | "posts"> | null
    ) => {
      if (!summary?.id || summary.id <= 0) return;
      const current = pinnedTopicsRef.current;
      if (current.some((item) => item.topicId === summary.id)) {
        const next = current.filter((item) => item.topicId !== summary.id);
        persistPinnedTopics(next);
        setGlobalNotice("已取消固定");
        return;
      }
      if (current.length >= maxPinnedTopics) {
        setGlobalNotice(`最多可固定 ${maxPinnedTopics} 篇话题，请先取消部分固定`);
        return;
      }
      const matchedCat =
        categories.find((c) => c.id === (detail?.categoryId ?? summary.categoryId)) ??
        categories.find(
          (c) =>
            c.name === (detail?.categoryName || summary.categoryName) ||
            c.displayName === (detail?.categoryName || summary.categoryName)
        );
      const categoryName =
        detail?.categoryName || summary.categoryName || matchedCat?.name || "";
      const categoryColorHex =
        detail?.categoryColorHex || summary.categoryColorHex || matchedCat?.colorHex || "";
      const categoryRestricted = Boolean(matchedCat?.readRestricted);
      const tags =
        detail?.tags && detail.tags.length > 0
          ? detail.tags
          : summary.tags && summary.tags.length > 0
            ? summary.tags
            : [];
      const firstPost = detail?.posts?.find((p) => p.postNumber === 1);
      const detailOpUsername = (detail?.opUsername || firstPost?.username || "").trim();
      const firstPostMatchesDetailOp =
        !detailOpUsername ||
        firstPost?.username?.toLowerCase() === detailOpUsername.toLowerCase();
      const detailOpAvatar = (
        detail?.opAvatarTemplate ||
        (firstPostMatchesDetailOp ? firstPost?.avatarTemplate : "") ||
        ""
      ).trim();
      const feedTopic =
        currentSort !== "follow" ? topics.find((t) => t.id === summary.id) : undefined;
      const feedOpUsername =
        feedTopic?.originalPoster?.username && feedTopic.originalPoster.username !== "linuxdo"
          ? feedTopic.originalPoster.username.trim()
          : "";
      const feedOpAvatar = feedOpUsername
        ? (feedTopic?.originalPoster?.avatarTemplate || "").trim()
        : "";
      const summaryOpUsername =
        summary.originalPoster?.username && summary.originalPoster.username !== "linuxdo"
          ? summary.originalPoster.username.trim()
          : "";
      const summaryOpAvatar = summaryOpUsername
        ? (summary.originalPoster?.avatarTemplate || "").trim()
        : "";
      const authorUsername = detailOpUsername || feedOpUsername || summaryOpUsername || "";
      const authorAvatarTemplate = detailOpUsername
        ? detailOpAvatar ||
          (feedOpUsername.toLowerCase() === detailOpUsername.toLowerCase() ? feedOpAvatar : "") ||
          (summaryOpUsername.toLowerCase() === detailOpUsername.toLowerCase() ? summaryOpAvatar : "")
        : feedOpUsername
          ? feedOpAvatar
          : summaryOpAvatar;
      const opVerified = Boolean(
        (detailOpUsername && authorAvatarTemplate) || (feedOpUsername && feedOpAvatar)
      );
      const record: PinnedTopicRecord = {
        topicId: summary.id,
        title: (detail?.title || summary.title || "").trim() || `话题 #${summary.id}`,
        ...(summary.slug ? { slug: summary.slug } : {}),
        ...(categoryName ? { categoryName } : {}),
        ...(categoryColorHex ? { categoryColorHex } : {}),
        ...(categoryRestricted ? { categoryRestricted: true } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(authorUsername ? { authorUsername } : {}),
        ...(authorAvatarTemplate ? { authorAvatarTemplate } : {}),
        ...(opVerified ? { opVerified: true } : {}),
        pinnedAt: Date.now(),
      };
      persistPinnedTopics([record, ...current]);
      setGlobalNotice("已固定到侧边栏");
    },
    [categories, currentSort, maxPinnedTopics, persistPinnedTopics, pinnedTopicsRef, setGlobalNotice, topics]
  );

  useEffect(() => {
    const details = [activeDetail, msgDetail].filter((d): d is TopicDetailModel => Boolean(d?.id));
    if (details.length === 0 || pinnedTopicsRef.current.length === 0) return;
    let changed = false;
    const next = pinnedTopicsRef.current.map((item) => {
      const detail = details.find((d) => d.id === item.topicId);
      if (!detail) return item;
      const matchedCat =
        categories.find((c) => c.id === detail.categoryId) ??
        categories.find((c) => c.name === detail.categoryName || c.displayName === detail.categoryName);
      const firstPost = detail.posts.find((p) => p.postNumber === 1);
      const detailOpUsername = (detail.opUsername || firstPost?.username || "").trim();
      const firstPostMatchesOp =
        !detailOpUsername ||
        firstPost?.username?.toLowerCase() === detailOpUsername.toLowerCase();
      const detailOpAvatar = (
        detail.opAvatarTemplate ||
        (firstPostMatchesOp ? firstPost?.avatarTemplate : "") ||
        ""
      ).trim();
      const nextTitle = detail.title?.trim() || item.title;
      const nextCat = detail.categoryName || item.categoryName || matchedCat?.name || "";
      const nextColor = detail.categoryColorHex || item.categoryColorHex || matchedCat?.colorHex || "";
      const nextRestricted = Boolean(item.categoryRestricted || matchedCat?.readRestricted);
      const nextTags = detail.tags && detail.tags.length > 0 ? detail.tags.slice(0, 5) : item.tags;
      const prevAuthor = item.authorUsername || "";
      const nextAuthor = detailOpUsername || prevAuthor;
      const authorChanged =
        Boolean(detailOpUsername) &&
        Boolean(prevAuthor) &&
        detailOpUsername.toLowerCase() !== prevAuthor.toLowerCase();
      const nextAvatar =
        detailOpAvatar || (authorChanged ? "" : item.authorAvatarTemplate || "");
      const nextOpVerified = Boolean(
        (detailOpUsername && nextAvatar) || (!authorChanged && item.opVerified)
      );
      const tagsSame =
        (nextTags?.length ?? 0) === (item.tags?.length ?? 0) &&
        (nextTags ?? []).every((t, i) => t === item.tags?.[i]);
      if (
        nextTitle === item.title &&
        nextCat === (item.categoryName || "") &&
        nextColor === (item.categoryColorHex || "") &&
        nextRestricted === Boolean(item.categoryRestricted) &&
        tagsSame &&
        nextAuthor === (item.authorUsername || "") &&
        nextAvatar === (item.authorAvatarTemplate || "") &&
        nextOpVerified === Boolean(item.opVerified)
      ) {
        return item;
      }
      changed = true;
      return {
        ...item,
        title: nextTitle,
        ...(nextCat ? { categoryName: nextCat } : {}),
        ...(nextColor ? { categoryColorHex: nextColor } : {}),
        ...(nextRestricted ? { categoryRestricted: true } : {}),
        ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
        ...(nextAuthor ? { authorUsername: nextAuthor } : {}),
        authorAvatarTemplate: nextAvatar || undefined,
        opVerified: nextOpVerified ? true : undefined,
      };
    });
    if (changed) {
      persistPinnedTopics(next);
    }
  }, [activeDetail, msgDetail, categories, persistPinnedTopics, pinnedTopicsRef]);

  useEffect(() => {
    if (currentSort === "follow" || topics.length === 0 || pinnedTopicsRef.current.length === 0) {
      return;
    }
    let changed = false;
    const next = pinnedTopicsRef.current.map((item) => {
      if (item.opVerified) return item;
      const live = topics.find((t) => t.id === item.topicId);
      const liveOpUser = live?.originalPoster?.username?.trim() || "";
      const liveOpAvatar = live?.originalPoster?.avatarTemplate?.trim() || "";
      if (!live || !liveOpUser || liveOpUser === "linuxdo" || !liveOpAvatar) return item;
      if (
        item.authorUsername === liveOpUser &&
        item.authorAvatarTemplate === liveOpAvatar &&
        item.opVerified
      ) {
        return item;
      }
      changed = true;
      return {
        ...item,
        authorUsername: liveOpUser,
        authorAvatarTemplate: liveOpAvatar,
        opVerified: true,
      };
    });
    if (changed) {
      persistPinnedTopics(next);
    }
  }, [topics, currentSort, persistPinnedTopics, pinnedTopicsRef]);

  const getLeftPaneElRef = useRef(getLeftPaneElement);
  getLeftPaneElRef.current = getLeftPaneElement;

  const getPinnedDrawerAnchorRect = useCallback(() => {
    if (typeof window === "undefined") return null;
    const railW = sidebarCollapsed ? 0 : platform === "macos" ? 76 : 72;
    const vw = window.innerWidth || 1080;
    const el = getLeftPaneElRef.current();
    if (el && splitWorkspace && !feedCollapsed) {
      const r = el.getBoundingClientRect();
      if (r.width > 120) {
        if (readerCollapsed && r.width > 820) {
          const w = 820;
          return { left: Math.round(r.left + (r.width - w) / 2), width: w };
        }
        return { left: Math.round(r.left), width: Math.round(r.width) };
      }
    }
    const avail = Math.max(300, vw - railW);
    if (!isWideLayout) {
      return { left: railW, width: avail };
    }
    return { left: railW, width: Math.min(440, avail) };
  }, [platform, sidebarCollapsed, isWideLayout, splitWorkspace, feedCollapsed, readerCollapsed]);

  const unpinTopic = useCallback(
    (topicId: number) => {
      const current = pinnedTopicsRef.current;
      const next = current.filter((item) => item.topicId !== topicId);
      if (next.length === current.length) return;
      persistPinnedTopics(next);
    },
    [persistPinnedTopics, pinnedTopicsRef]
  );

  const movePinnedTopic = useCallback(
    (topicId: number, direction: "up" | "down") => {
      const current = pinnedTopicsRef.current;
      const idx = current.findIndex((item) => item.topicId === topicId);
      if (idx < 0) return;
      const targetIdx = direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= current.length) return;
      const next = current.slice();
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      persistPinnedTopics(next);
    },
    [persistPinnedTopics, pinnedTopicsRef]
  );

  return {
    persistPinnedTopics,
    togglePinTopic,
    getPinnedDrawerAnchorRect,
    unpinTopic,
    movePinnedTopic,
  };
}
