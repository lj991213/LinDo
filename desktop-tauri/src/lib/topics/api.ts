// @contract
// Owned state:    forum (ForumUnread badges), cardReads, enabledReactions/customEmoji caches
// Inputs/Events:  fetchTopicFeed, fetchTopicDetail, refreshCurrentUserSession, user profile/badge/bookmark queries
// Forbidden:      duplicating Discourse protocol logic outside LindoDiscourseClient
// Log tag:        [desktop.topics]
// Targeted test:  cd desktop-tauri && npx vitest run src/__tests__/feedResume.test.ts

import { CANONICAL_NAME_BY_ID, clearTopicDetailCache, findCategoryMeta, followFeedCursors, getCachedTopicDetail, lastTopicTrackVisitAtMs, MAX_FOLLOW_FEED_CURSORS, MAX_SHORT_FEED_CACHE, MAX_USER_AVATAR_MEMORY_CACHE, putCachedTopicDetail, registerLocalCacheCleaner, setBoundedMapEntry, setLastTopicTrackVisitAtMs, SHORT_LIST_CACHE_TTL_MS, shortFeedCache, userAvatarMemoryCache } from "../cache/topicDetailCache";
import { fetchPrivateMessages } from "../chat/api";
import { optionValues, type Options } from "../communityTools";
import {
recordDiagBreadcrumb
} from "../diagnostics";
import { DiscourseClientError, LindoDiscourseClient } from "../LindoDiscourseClient";
import { DEFAULT_ENABLED_REACTIONS, mapDiscourseBadge, mapDiscoursePostModel } from "../mappers/discourseMappers";
import { registerCustomSiteEmojis } from "../markdownPreview";
import { forumTotal, splitSessionUnread } from "../messageUnread";
import { ensureNotificationOwner, fetchNotificationsPage, invalidateNotificationShortCache, recordConfirmedTopicFloorForNotifications } from "../notifications/api";
import { forum, publishForumBadges } from "../notifications/forumBadges";
import { resolveAvatarUrl } from "../palette";
import { buildOwnerExpectedSession, forceNextRetryUntilMs, registerAccountCleanupListener, rethrowDiscourseAsSiteError, serverRetryDeadline, SiteError, updateCurrentUserInRust } from "../session/desktopSessionContext";
import { siteEmojiGroup } from "../siteEmojiPacks";
import type {
CustomEmojiItem,
CustomTopOrder,
FollowUserEntry,
GrantedBadge,
PendingPostItem,
PostItemModel,
PublicUserProfile,
TopicDetailModel,
TopicMapInfo,
TopicMapLink,
TopicMapParticipant,
TopicPoster,
TopicSummary,
UserAccountPreferencesSnapshot,
UserActivityItem,
UserProfile
} from "../types";

export function seedForumBadges(username: string | null, total: number) {
  ensureNotificationOwner(username);
  if (!forum.pageVersion) {
    forum.session({ notifications: total, privateMessages: 0 }, true, true);
    publishForumBadges("bootstrap", false);
  }
}

export async function refreshCurrentUserSession(stillCurrent: () => boolean = () => true): Promise<{ profile: UserProfile | null; unread: number }> {
  const owner = forum;
  const pageAtDispatch = owner.pageVersion;
  const pmAtDispatch = owner.pmVersion;
  let res: Awaited<ReturnType<typeof LindoDiscourseClient.fetchCurrentSession>>;
  try {
    res = await LindoDiscourseClient.fetchCurrentSession(true);
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "Session check deferred");
  }
  const cu = res?.authenticated ? res.currentUser : null;
  if (owner !== forum || !stillCurrent() || !cu?.username) {
    return { profile: null, unread: 0 };
  }
  const profile: UserProfile = {
    userId: Number(cu.id || 0),
    username: String(cu.username),
    displayName: String(cu.name || cu.username),
    avatarTemplate: String(cu.avatarTemplate || ""),
    animatedAvatar: cu.animatedAvatar ? String(cu.animatedAvatar) : null,
    trustLevel: Number(cu.trustLevel ?? 1),
    canUseTemplates: typeof cu.canUseTemplates === "boolean" ? cu.canUseTemplates : undefined,
    userTitle: cu.title ? String(cu.title) : null,
    admin: Boolean(cu.admin),
    moderator: Boolean(cu.moderator),
  };
  if (profile.avatarTemplate) {
    setBoundedMapEntry(userAvatarMemoryCache, profile.username.toLowerCase(), profile.avatarTemplate, MAX_USER_AVATAR_MEMORY_CACHE);
  }
  ensureNotificationOwner(profile.username);
  const summary = splitSessionUnread(cu);
  const current = forum;
  const active = () => current === forum && stillCurrent();
  const newerPage = owner === current && pageAtDispatch !== current.pageVersion;
  const conflict = current.pageVersion > 0 && summary.notifications > current.badges.notifications;
  const hasPm = cu.unreadPrivateMessages != null;
  const checkInbox = hasPm && current.pmVersion > 0 && summary.privateMessages !== current.badges.privateMessages;
  // A focus poll can finish after the user has opened Messages. Never let that
  // earlier summary overwrite a newer page or a read receipt. Later increases
  // are hints: verify the rows, including an actual new reply with the same count.
  if (Date.now() >= current.retryAt) {
    try {
      if (!newerPage && conflict) await fetchNotificationsPage(null, true, active);
      if (active() && checkInbox && pmAtDispatch === current.pmVersion) {
        await fetchPrivateMessages(profile.username, "inbox", 0, active);
      }
    } catch (error) {
      current.retryAt = Math.max(Date.now() + 30_000, serverRetryDeadline(error));
      recordDiagBreadcrumb("Unread", "background list deferred");
    }
  }
  if (!active()) return { profile: null, unread: 0 };
  const trustSummary = !conflict && (owner !== current || pageAtDispatch === current.pageVersion);
  if (trustSummary && summary.notifications < current.badges.notifications) invalidateNotificationShortCache();
  const trustPm = hasPm && !checkInbox && (owner !== current || pmAtDispatch === current.pmVersion);
  current.session(summary, trustSummary, trustPm);
  const source = newerPage ? "newer-list" : conflict || checkInbox ? "recheck" : "session";
  if (source !== "session" || forumTotal(current.badges) !== 0) {
    recordDiagBreadcrumb("Unread", `summary=${forumTotal(summary)} pm=${summary.privateMessages} decision=${source}`);
  }
  publishForumBadges(source);
  await updateCurrentUserInRust(profile);
  return active() ? { profile, unread: forumTotal(current.badges) } : { profile: null, unread: 0 };
}

/* ==================== 3. 首页话题流与关注动态流 ==================== */


export async function fetchTopicFeed(params: {
  sort: string;
  page?: number;
  categoryId?: number | null;
  tag?: string | null;
  topPeriod?: string;
  order?: "created";
  username?: string;
  background?: boolean;
  bypassShortCache?: boolean;
}): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  const page = Math.max(0, params.page ?? 0);
  const sort = params.sort || "latest";

  // `follow` stream uses unified Rust `fetch_topic_feed(sort="follow")`
  if (sort === "follow") {
    const uname = (params.username || "").trim();
    if (!uname) {
      throw new SiteError("请先登录账号查看关注动态", { isAuthRequired: true, status: 401 });
    }
    const cursorKeyPrefix = `${uname.toLowerCase()}:`;
    let createdBefore: string | null = null;
    if (page === 0) {
      if (!params.background) {
        for (const k of Array.from(followFeedCursors.keys())) {
          if (k.startsWith(cursorKeyPrefix)) followFeedCursors.delete(k);
        }
      }
    } else {
      const cursor = followFeedCursors.get(`${cursorKeyPrefix}${page}`);
      if (!cursor) return { topics: [], hasMore: false };
      createdBefore = cursor;
    }

    try {
      const res = await LindoDiscourseClient.fetchTopicFeed({
        sort: "follow",
        username: uname,
        page,
        createdBefore,
        background: Boolean(params.background),
        allowFollowFallbacks: false,
      });
      const hasMore = Boolean(res?.hasMore);
      const nextCursor = typeof res?.nextCursor === "string" ? res.nextCursor.trim() : "";
      if (!params.background && hasMore && nextCursor) {
        setBoundedMapEntry(followFeedCursors, `${cursorKeyPrefix}${page + 1}`, nextCursor, MAX_FOLLOW_FEED_CURSORS);
      }
      const seenTopics = new Set<number>();
      const mapped = (res?.topics ?? [])
        .map((t) => LindoDiscourseClient.toDesktopTopicSummary(t, findCategoryMeta))
        .filter((item) => {
          const catOk =
            !params.categoryId ||
            item.categoryId === params.categoryId ||
            findCategoryMeta(item.categoryId)?.parentId === params.categoryId;
          const tagOk =
            !params.tag ||
            item.tags.some((tg) => tg.toLowerCase() === params.tag!.trim().toLowerCase());
          if (!catOk || !tagOk || seenTopics.has(item.id)) return false;
          seenTopics.add(item.id);
          return true;
        });
      return { topics: mapped, hasMore };
    } catch (err) {
      rethrowDiscourseAsSiteError(err, "加载关注动态失败");
    }
  }

  const cat = params.categoryId ? findCategoryMeta(params.categoryId) : undefined;
  const categorySlug = cat ? cat.slug : null;
  const parentCategorySlug =
    cat && cat.hasServerParent && cat.parentSlug && !cat.slug.includes("/") ? cat.parentSlug : null;
  const cacheKey = JSON.stringify({
    sort,
    page,
    categoryId: params.categoryId ?? null,
    tag: params.tag?.trim() || null,
    topPeriod: sort === "top" ? params.topPeriod || "daily" : null,
    order: sort === "latest" && params.order === "created" ? "created" : null,
  });
  const canUseShortCache =
    page === 0 &&
    !params.background &&
    !params.bypassShortCache &&
    Date.now() >= forceNextRetryUntilMs;
  if (canUseShortCache) {
    const hit = shortFeedCache.get(cacheKey);
    if (hit && Date.now() - hit.ts <= SHORT_LIST_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  try {
    const res = await LindoDiscourseClient.fetchTopicFeed({
      sort,
      page,
      categoryId: params.categoryId ?? null,
      categorySlug,
      parentCategorySlug,
      tag: params.tag?.trim() || null,
      topPeriod: sort === "top" ? params.topPeriod || "daily" : null,
      order: sort === "latest" && params.order === "created" ? "created" : null,
      background: Boolean(params.background),
    });
    const topics = (res?.topics ?? []).map((t) =>
      LindoDiscourseClient.toDesktopTopicSummary(t, findCategoryMeta)
    );
    const result = { topics, hasMore: Boolean(res?.hasMore) };
    if (page === 0 && topics.length > 0) {
      const nowMs = Date.now();
      for (const [k, v] of shortFeedCache.entries()) {
        if (nowMs - v.ts > SHORT_LIST_CACHE_TTL_MS) shortFeedCache.delete(k);
      }
      setBoundedMapEntry(shortFeedCache, cacheKey, { ts: nowMs, data: result }, MAX_SHORT_FEED_CACHE);
    }
    return result;
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载话题列表失败");
  }
}

export function buildCustomRangeTopSearchQuery(params: {
  after?: string;
  before?: string;
  order?: CustomTopOrder;
  categorySlug?: string | null;
  categoryId?: number | null;
  tag?: string | null;
}): string {
  const parts: string[] = ["in:first"];
  const cleanAfter = (params.after || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanAfter)) {
    parts.push(`after:${cleanAfter}`);
  }
  const cleanBefore = (params.before || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanBefore)) {
    parts.push(`before:${cleanBefore}`);
  }
  let resolvedCatSlug = (params.categorySlug || "").trim().replace(/^#/, "");
  if (!resolvedCatSlug && params.categoryId) {
    const cat = findCategoryMeta(params.categoryId);
    if (cat) {
      resolvedCatSlug =
        cat.hasServerParent && cat.parentSlug && !cat.slug.includes("/")
          ? `${cat.parentSlug}:${cat.slug}`
          : cat.slug.replace("/", ":");
    }
  }
  if (resolvedCatSlug) {
    parts.push(`category:${resolvedCatSlug}`);
  }
  const cleanTag = (params.tag || "").trim().replace(/^#/, "");
  if (cleanTag) {
    parts.push(`tags:${cleanTag}`);
  }
  const order: CustomTopOrder =
    params.order === "views" || params.order === "posts" ? params.order : "likes";
  parts.push(`order:${order}`);
  return parts.join(" ");
}

export async function fetchCustomRangeTopTopics(params: {
  after?: string;
  before?: string;
  order?: CustomTopOrder;
  categorySlug?: string | null;
  categoryId?: number | null;
  tag?: string | null;
  page?: number;
  bypassShortCache?: boolean;
}): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  const safePage = Math.max(1, Math.floor(params.page ?? 1));
  let resolvedCatSlug = (params.categorySlug || "").trim().replace(/^#/, "");
  if (!resolvedCatSlug && params.categoryId) {
    const cat = findCategoryMeta(params.categoryId);
    if (cat) {
      resolvedCatSlug =
        cat.hasServerParent && cat.parentSlug && !cat.slug.includes("/")
          ? `${cat.parentSlug}:${cat.slug}`
          : cat.slug.replace("/", ":");
    }
  }
  const cacheKey = `custom_range:${buildCustomRangeTopSearchQuery(params)}:${safePage}`;

  const canUseShortCache =
    safePage === 1 &&
    !params.bypassShortCache &&
    Date.now() >= forceNextRetryUntilMs;
  if (canUseShortCache) {
    const hit = shortFeedCache.get(cacheKey);
    if (hit && Date.now() - hit.ts <= SHORT_LIST_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  try {
    const res = await LindoDiscourseClient.fetchCustomRangeTopTopics({
      afterDate: (params.after || "").trim(),
      beforeDate: (params.before || "").trim(),
      orderBy: params.order || "likes",
      categorySlug: resolvedCatSlug || null,
      tag: (params.tag || "").trim() || null,
      page: safePage,
      allowPartialDates: true,
    });
    const topics = (res?.topics ?? []).map((t) =>
      LindoDiscourseClient.toDesktopTopicSummary(t, findCategoryMeta)
    );
    const result = { topics, hasMore: Boolean(res?.hasMore) };
    if (safePage === 1 && topics.length > 0) {
      const nowMs = Date.now();
      for (const [k, v] of shortFeedCache.entries()) {
        if (nowMs - v.ts > SHORT_LIST_CACHE_TTL_MS) shortFeedCache.delete(k);
      }
      setBoundedMapEntry(shortFeedCache, cacheKey, { ts: nowMs, data: result }, MAX_SHORT_FEED_CACHE);
    }
    return result;
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载自定义时间排行失败");
  }
}

/* ==================== 4. 话题阅读器、投票、嵌套回复、小火箭助力与解答采纳 ==================== */


export async function fetchTopicDetail(
  topicId: number,
  opts: {
    targetPostNumber?: number | null;
    onlyOpUsername?: string | null;
    filterSummary?: boolean;
    trackVisit?: boolean;
    forceRefresh?: boolean;
    background?: boolean;
  } = {}
): Promise<TopicDetailModel> {
  const canUseCache =
    !opts.forceRefresh &&
    !opts.onlyOpUsername &&
    !opts.filterSummary &&
    (!opts.targetPostNumber || opts.targetPostNumber <= 1);
  if (canUseCache) {
    const cached = getCachedTopicDetail(topicId);
    if (cached) return cached;
  }

  const nowMs = Date.now();
  const shouldTrack =
    opts.trackVisit !== false &&
    (Boolean(opts.forceRefresh) || nowMs - lastTopicTrackVisitAtMs >= 1800);
  if (shouldTrack) {
    setLastTopicTrackVisitAtMs(nowMs);
  }

  let data: Record<string, any>;
  try {
    data = await LindoDiscourseClient.fetchTopicDetail({
      topicId,
      targetPostNumber: opts.targetPostNumber ?? null,
      onlyOpUsername: opts.onlyOpUsername ?? null,
      summaryFilter: Boolean(opts.filterSummary),
      trackVisit: shouldTrack,
      background: Boolean(opts.background),
      retryTransientWithoutTrack: false,
    });
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载话题详情失败");
  }

  const catId = data.categoryId != null ? Number(data.categoryId) : undefined;
  const catMeta = findCategoryMeta(catId);
  const lastReadPostNum =
    data.lastReadPostNumber != null ? Number(data.lastReadPostNumber) : null;
  const streamIds: number[] = Array.isArray(data.stream) ? data.stream.map((n: any) => Number(n)) : [];
  const rawPosts: Array<Record<string, any>> = Array.isArray(data.posts) ? data.posts : [];
  const posts = rawPosts.map((p) => mapDiscoursePostModel(p, topicId, undefined, lastReadPostNum));

  const createdByObj = (data.createdBy as Record<string, any> | null) ?? null;
  const rawOwnerPost = rawPosts.find((p) => Boolean(p?.topicOwner));
  const opFloorPost =
    posts.find((p) => p.postNumber === 1) ??
    (rawOwnerPost ? posts.find((p) => p.id === Number(rawOwnerPost.id)) : undefined);

  const opUsername = String(createdByObj?.username || opFloorPost?.username || "");
  const opDisplayName =
    String(createdByObj?.name || opFloorPost?.displayName || opUsername || "").trim() || undefined;
  const opAvatarTemplate = String(createdByObj?.avatarTemplate || opFloorPost?.avatarTemplate || "");
  const opAnimatedAvatar = createdByObj?.animatedAvatar
    ? String(createdByObj.animatedAvatar)
    : opFloorPost?.animatedAvatar ?? null;
  const tags: string[] = Array.isArray(data.tags) ? data.tags.map((tg: any) => String(tg)).filter(Boolean) : [];
  const acceptedNum =
    data.acceptedAnswerPostNumber != null
      ? Number(data.acceptedAnswerPostNumber)
      : posts.find((p) => p.acceptedAnswer)?.postNumber ?? null;

  const suggestedTopics: TopicSummary[] = Array.isArray(data.suggestedTopics)
    ? data.suggestedTopics.map((st: any) =>
        LindoDiscourseClient.toDesktopTopicSummary(st, (cid) => findCategoryMeta(cid ?? undefined))
      )
    : [];

  const allowedUsers: TopicPoster[] = Array.isArray(data.allowedUsers)
    ? data.allowedUsers
        .filter((u: any) => Boolean(u?.username))
        .map((u: any) => ({
          userId: Number(u.userId ?? u.id ?? 0),
          username: String(u.username || ""),
          name: u.name ? String(u.name) : undefined,
          avatarTemplate: String(u.avatarTemplate || ""),
          animatedAvatar: u.animatedAvatar ? String(u.animatedAvatar) : null,
          primaryGroupName: u.primaryGroupName ? String(u.primaryGroupName) : null,
        }))
    : [];

  const rawParticipants: any[] = Array.isArray(data.participants) ? data.participants : [];
  const participantUsernames: string[] = rawParticipants
    .filter((p: any) => Boolean(p?.username) && Number(p?.postCount ?? 1) > 0)
    .map((p: any) => String(p.username).trim().toLowerCase());
  const topicMapParticipants: TopicMapParticipant[] = rawParticipants
    .filter((p: any) => Boolean(p?.username) && Number(p?.postCount ?? 1) > 0)
    .map((p: any) => {
      const username = String(p.username).trim();
      const avatarTemplate = String(p.avatarTemplate || "");
      const flairRaw = p.flair && typeof p.flair === "object" ? p.flair : null;
      return {
        id: Number(p.userId ?? p.id ?? 0),
        username,
        name: String(p.name || username).trim() || username,
        avatarUrl: resolveAvatarUrl(avatarTemplate, 64),
        avatarTemplate,
        animatedAvatar: p.animatedAvatar ? String(p.animatedAvatar) : null,
        primaryGroupName: p.primaryGroupName ? String(p.primaryGroupName) : null,
        flair: flairRaw
          ? {
              url: flairRaw.url ? String(flairRaw.url) : null,
              name: flairRaw.name ? String(flairRaw.name) : null,
              bgColorHex: flairRaw.bgColorHex ? String(flairRaw.bgColorHex) : null,
              fgColorHex: flairRaw.fgColorHex ? String(flairRaw.fgColorHex) : null,
              groupId: flairRaw.groupId != null ? Number(flairRaw.groupId) : null,
            }
          : null,
        postCount: Math.max(1, Number(p.postCount ?? 1)),
      };
    });

  const topicMapLinks: TopicMapLink[] = Array.isArray(data.links)
    ? data.links.map((l: any): TopicMapLink => {
        const rawUrl = String(l.url || "").trim();
        const normalizedUrl = rawUrl.startsWith("/")
          ? `https://linux.do${rawUrl}`
          : rawUrl.startsWith("//")
            ? `https:${rawUrl}`
            : rawUrl;
        return {
          url: normalizedUrl,
          title: String(l.title || ""),
          domain: String(l.domain || ""),
          clicks: Math.max(0, Number(l.clicks || 0)),
          internal: Boolean(l.internal),
          attachment: Boolean(l.attachment),
        };
      })
    : [];

  const topicMap: TopicMapInfo = {
    createdAt: String(data.createdAt || opFloorPost?.createdAt || ""),
    lastPostedAt: String(
      data.lastPostedAt ||
        posts[posts.length - 1]?.createdAt ||
        data.createdAt ||
        opFloorPost?.createdAt ||
        ""
    ),
    participantCount: Math.max(Number(data.participantCount || 0), topicMapParticipants.length),
    participants: topicMapParticipants,
    links: topicMapLinks,
  };
  const replyCost = Number(data.replyCost || 0);
  const viewerParticipated = Boolean(data.posted) || posts.some((p) => Boolean(p.yours));

  const detail: TopicDetailModel = {
    id: Number(data.id || topicId),
    title: String(data.title || ""),
    fancyTitle: typeof data.fancyTitle === "string" && data.fancyTitle.trim() ? data.fancyTitle : undefined,
    archetype: String(data.archetype || "regular"),
    categoryId: catId,
    categoryName: catMeta?.displayName || (catId ? CANONICAL_NAME_BY_ID.get(catId) : undefined),
    categoryColorHex: catMeta?.colorHex,
    tags,
    views: Number(data.views || 0),
    postsCount: Number(data.postsCount || posts.length || 1),
    likeCount: Number(data.likeCount || 0),
    bookmarked: Boolean(data.bookmarked),
    bookmarkId: data.topicBookmarkId != null ? Number(data.topicBookmarkId) : null,
    bookmarkName: data.topicBookmarkName ? String(data.topicBookmarkName) : null,
    bookmarkReminderAt: data.topicBookmarkReminderAt ? String(data.topicBookmarkReminderAt) : null,
    bookmarkableId:
      data.topicBookmarkableId != null
        ? Number(data.topicBookmarkableId)
        : opFloorPost?.id || streamIds[0] || null,
    bookmarkableType:
      data.topicBookmarkableType === "Topic"
        ? "Topic"
        : data.topicBookmarkableType === "Post"
          ? "Post"
          : opFloorPost?.id || streamIds[0]
            ? "Post"
            : "Topic",
    closed: Boolean(data.closed),
    archived: Boolean(data.archived),
    notificationLevel: Number(data.notificationLevel ?? 1),
    acceptedAnswerPostNumber: acceptedNum,
    highestPostNumber: data.highestPostNumber != null ? Number(data.highestPostNumber) : null,
    lastReadPostNumber: lastReadPostNum,
    opUsername,
    lastPosterUsername: data.lastPosterUsername ? String(data.lastPosterUsername) : undefined,
    opDisplayName,
    opAvatarTemplate,
    opAnimatedAvatar,
    streamIds,
    posts,
    suggestedTopics,
    allowedUsers,
    canInviteTo: Boolean(data.canInviteTo),
    canRemoveAllowedUsers: Boolean(data.canRemoveAllowedUsers),
    canEditTopic: data.canEdit != null ? Boolean(data.canEdit) : undefined,
    hasSummary: Boolean(data.hasSummary),
    summarizable: Boolean(data.summarizable),
    replyCost,
    viewerParticipated,
    participantUsernames,
    topicMap,
  };
  if (lastReadPostNum != null && lastReadPostNum > 0) {
    recordConfirmedTopicFloorForNotifications(detail.id, lastReadPostNum);
  }
  if (
    (posts.length > 0 || streamIds.length > 0) &&
    !opts.onlyOpUsername &&
    !opts.filterSummary &&
    (!opts.targetPostNumber || opts.targetPostNumber <= 1)
  ) {
    putCachedTopicDetail(detail);
  }
  return detail;
}


/** Resolve Discourse `/p/{postId}` short permalink to `{ topicId, postNumber }` so it opens natively in Lindo PC */
export async function fetchPostLocationById(
  postId: number
): Promise<{ topicId: number; postNumber: number; title?: string } | null> {
  if (!postId || postId <= 0) return null;
  try {
    const loc = await LindoDiscourseClient.fetchPostLocationById(postId);
    if (loc && loc.topicId > 0) {
      return {
        topicId: loc.topicId,
        postNumber: loc.postNumber > 0 ? loc.postNumber : 1,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchPostsByIds(
  topicId: number,
  postIds: number[],
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>,
  lastReadPostNumber?: number | null,
  background = false
): Promise<PostItemModel[]> {
  if (postIds.length === 0) return [];
  try {
    const res = await LindoDiscourseClient.fetchPostsByIds({
      topicId,
      postIds: postIds.slice(0, 20),
      lastReadPostNumber: lastReadPostNumber ?? null,
      background,
    });
    return (res.posts ?? []).map((p) =>
      mapDiscoursePostModel(p, topicId, fallbackAuthorBadges, lastReadPostNumber)
    );
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载更多楼层失败");
  }
}

export async function fetchNewTopicReplies(
  topicId: number,
  afterFloor: number,
  badges?: Map<number, GrantedBadge[]>,
  lastRead?: number | null
): Promise<PostItemModel[]> {
  try {
    const res = await LindoDiscourseClient.fetchNewTopicReplies({
      topicId,
      afterPostNumber: afterFloor,
      lastReadPostNumber: lastRead ?? null,
      background: true,
    });
    return (res.posts ?? []).map((p) =>
      mapDiscoursePostModel(p, topicId, badges, lastRead)
    );
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载新回复失败");
  }
}

/**
 * 轻量尾部增量刷新：经统一 Rust `fetch_topic_tail_new_posts` 状态机探测新增 `post_ids` 并拉取未加载楼层。
 */
export async function fetchTopicTailNewPosts(
  topicId: number,
  afterPostNumber: number,
  loadedPosts: readonly PostItemModel[],
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>,
  lastReadPostNumber?: number | null
): Promise<{ incomingStreamIds: number[]; fetchedPosts: PostItemModel[] }> {
  try {
    const res = await LindoDiscourseClient.fetchTopicTailNewPosts({
      topicId,
      afterPostNumber: Math.max(1, Math.floor(afterPostNumber)),
      loadedPostIds: loadedPosts.map((p) => p.id),
      maxFetch: 20,
      lastReadPostNumber: lastReadPostNumber ?? null,
    });
    return {
      incomingStreamIds: Array.isArray(res.incomingStreamIds)
        ? res.incomingStreamIds.map((n) => Number(n))
        : [],
      fetchedPosts: (res.posts ?? [])
        .map((p) => mapDiscoursePostModel(p, topicId, fallbackAuthorBadges, lastReadPostNumber))
        .sort((a, b) => a.postNumber - b.postNumber),
    };
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "刷新最新回复失败");
  }
}

export async function fetchPostByNumber(
  topicId: number,
  postNumber: number,
  fallbackAuthorBadges?: Map<number, GrantedBadge[]>
): Promise<PostItemModel | null> {
  if (!topicId || postNumber <= 0) return null;
  try {
    const res = await LindoDiscourseClient.fetchPostByNumber({
      topicId,
      postNumber,
      background: true,
    });
    if (!res?.post) return null;
    return mapDiscoursePostModel(res.post, topicId, fallbackAuthorBadges);
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载引用楼层失败");
  }
}

export async function fetchPostReplies(
  postId: number,
  fallbackTopicId: number,
  opts?: { background?: boolean }
): Promise<PostItemModel[]> {
  try {
    const res = await LindoDiscourseClient.fetchPostReplies({
      postId,
      background: opts?.background ?? true,
    });
    return (res.replies ?? []).map((r) => mapDiscoursePostModel(r, fallbackTopicId));
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载回复列表失败");
  }
}

/**
 * 增强阅读：站内嵌套树接口（`/n/-/{topicId}.json`），直接消费 Rust 返回的类型化
 * `kind`/`meta`/`opPost`/`roots`/`posts`/`streamIds` DTO。
 */
export async function fetchNestedTopicTree(
  topicId: number,
  page = 0,
  opts?: { background?: boolean }
): Promise<any> {
  try {
    return await LindoDiscourseClient.fetchNestedTopicTree(
      topicId,
      page,
      Boolean(opts?.background)
    );
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载嵌套回复树失败");
  }
}

/** 读取指定楼层某一页的直接子回复（depth=1 只展开一层），直接消费 Rust 类型化 `children` DTO。 */
export async function fetchNestedTopicChildren(
  topicId: number,
  postNumber: number,
  page = 0,
  opts?: { background?: boolean }
): Promise<{ children: Array<Record<string, unknown>>; hasMore: boolean; page: number }> {
  try {
    return await LindoDiscourseClient.fetchNestedTopicChildren(
      topicId,
      postNumber,
      page,
      Boolean(opts?.background)
    );
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载子回复失败");
  }
}

/** 读取指定楼层的全部直接子回复分页（每条子回复可继续携带下级 children）。 */
export async function fetchAllNestedTopicChildren(
  topicId: number,
  postNumber: number,
  opts?: { background?: boolean }
): Promise<Array<Record<string, unknown>>> {
  // 按楼层 ID 去重并记录已取得页，循环分页直到 hasMore 为 false。
  const children: Array<Record<string, unknown>> = [];
  const seen = new Set<number>();
  let page = 0;
  // guard 为安全上限，避免服务端分页标记异常时陷入死循环。
  for (let guard = 0; guard < 100; guard++) {
    const response = await fetchNestedTopicChildren(topicId, postNumber, page, opts);
    const batch = Array.isArray(response?.children) ? response.children : [];
    let added = 0;
    for (const post of batch) {
      const id = Number(post?.id || 0);
      if (id > 0 && seen.has(id)) continue;
      if (id > 0) seen.add(id);
      children.push(post);
      added++;
    }
    if (!response?.hasMore) return children;
    // 分页没有新增任何楼层时直接报错，避免重复请求同一页。
    if (added === 0) throw new SiteError(`楼层 #${postNumber} 的子回复分页没有继续推进`);
    const responsePage = Number(response?.page);
    page = Number.isFinite(responsePage) ? responsePage + 1 : page + 1;
  }
  throw new SiteError(`楼层 #${postNumber} 的子回复分页超过安全上限`);
}

export async function fetchTopicAiSummary(topicId: number): Promise<string> {
  try {
    const first = await LindoDiscourseClient.fetchTopicAiSummary(topicId, true, false);
    if (first?.summary) return first.summary;
    if (!first?.pending) return "暂无可用总结，请稍后再试";

    // Poll briefly if server queued background generation
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 1100));
      const polled = await LindoDiscourseClient.fetchTopicAiSummary(topicId, false, true);
      if (polled?.summary) return polled.summary;
    }
    return "暂无可用总结，请稍后再试";
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载 AI 总结失败");
  }
}


export async function fetchPublicUserProfile(username: string): Promise<PublicUserProfile> {
  const clean = username.trim().replace(/^@/, "");
  let data: Record<string, any>;
  try {
    data = (await LindoDiscourseClient.fetchPublicUserProfile({
      username: clean,
      fallbackCardOnError: true,
      includeSummary: true,
    })) as Record<string, any>;
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "未能读取该用户的公开资料");
  }
  const resolvedUsername = String(data.username || clean);
  const avatarTemplate = String(data.avatarTemplate || "");
  if (avatarTemplate) {
    setBoundedMapEntry(userAvatarMemoryCache, resolvedUsername.toLowerCase(), avatarTemplate, MAX_USER_AVATAR_MEMORY_CACHE);
  }
  const badges: GrantedBadge[] = Array.isArray(data.badges)
    ? data.badges
        .map((b: any) => mapDiscourseBadge(b))
        .filter((b): b is GrantedBadge => Boolean(b))
    : [];
  const rawFlair = data.flair && typeof data.flair === "object" ? data.flair : null;
  const flair =
    rawFlair && (rawFlair.url || rawFlair.name)
      ? {
          url: rawFlair.url ? String(rawFlair.url) : undefined,
          name: rawFlair.name ? String(rawFlair.name) : undefined,
          bgColorHex: rawFlair.bgColorHex ? String(rawFlair.bgColorHex) : undefined,
          fgColorHex: rawFlair.fgColorHex ? String(rawFlair.fgColorHex) : undefined,
          groupId: rawFlair.groupId != null ? Number(rawFlair.groupId) : undefined,
        }
      : undefined;
  const rawStatus = data.status && typeof data.status === "object" ? data.status : null;
  const status =
    rawStatus && (rawStatus.emoji || rawStatus.description)
      ? {
          emoji: rawStatus.emoji ? String(rawStatus.emoji) : null,
          description: rawStatus.description ? String(rawStatus.description) : null,
        }
      : null;

  return {
    id: Number(data.id || 0),
    username: resolvedUsername,
    displayName: String(data.displayName || resolvedUsername),
    avatarTemplate,
    animatedAvatar: data.animatedAvatar ? String(data.animatedAvatar) : null,
    trustLevel: Number(data.trustLevel ?? 1),
    title: String(data.title || ""),
    bioExcerptHtml: String(data.bioExcerptHtml || ""),
    primaryGroupName: data.primaryGroupName ? String(data.primaryGroupName) : null,
    admin: Boolean(data.admin),
    moderator: Boolean(data.moderator),
    flair,
    status,
    createdAtText: String(data.createdAt || "").slice(0, 10),
    lastSeenText: String(data.lastSeenAt || ""),
    location: String(data.location || ""),
    websiteName: String(data.websiteName || ""),
    websiteUrl: String(data.websiteUrl || ""),
    solvedCount: Number(data.solvedCount ?? 0),
    daysVisited: Number(data.daysVisited ?? 0),
    timeReadSeconds: Number(data.timeReadSeconds ?? 0),
    topicsEntered: Number(data.topicsEntered ?? 0),
    postsReadCount: Number(data.postsReadCount ?? 0),
    likesReceived: Number(data.likesReceived ?? 0),
    likesGiven: Number(data.likesGiven ?? 0),
    topicCount: Number(data.topicCount ?? 0),
    postCount: Number(data.postCount ?? 0),
    badgeCount: Math.max(Number(data.badgeCount ?? 0), badges.length),
    badges,
    canFollow: data.canFollow !== false,
    canChatUser: data.canChatUser !== false,
    isFollowedHint: typeof data.isFollowedHint === "boolean" ? data.isFollowedHint : undefined,
    isFollowing:
      typeof data.isFollowing === "boolean"
        ? data.isFollowing
        : typeof data.isFollowedHint === "boolean"
          ? data.isFollowedHint
          : undefined,
  };
}


export async function fetchUserActivityItems(
  username: string,
  filter?: string | null,
  offset = 0
): Promise<UserActivityItem[]> {
  try {
    const res = await LindoDiscourseClient.fetchUserActions({
      username,
      filter: filter ?? "",
      offset: Math.max(0, offset),
    });
    return (res?.items ?? [])
      .map((item: Record<string, any>): UserActivityItem | null => {
        const topicId = Number(item?.topicId || 0);
        if (!topicId) return null;
        const postNumber = Number(item?.postNumber || 1);
        const categoryId = item?.categoryId != null ? Number(item.categoryId) : undefined;
        const catMeta = categoryId ? findCategoryMeta(categoryId) : undefined;
        return {
          id: Number(item?.id || topicId * 1000 + postNumber),
          topicId,
          postNumber,
          title: String(item?.title || `话题 #${topicId}`),
          excerpt: String(item?.excerpt || ""),
          actionType: Number(item?.actionType ?? 5),
          createdAt: String(item?.createdAt || ""),
          categoryId,
          categoryName:
            catMeta?.displayName ||
            catMeta?.name ||
            (typeof item?.categoryName === "string" && item.categoryName ? item.categoryName : undefined) ||
            (categoryId ? CANONICAL_NAME_BY_ID.get(categoryId) : undefined),
          categoryColorHex:
            catMeta?.colorHex ||
            (typeof item?.categoryColorHex === "string" && item.categoryColorHex ? item.categoryColorHex : undefined),
        };
      })
      .filter((x): x is UserActivityItem => Boolean(x));
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载用户动态失败");
  }
}


export async function toggleFollowUser(username: string, follow: boolean): Promise<void> {
  try {
    await LindoDiscourseClient.toggleFollowUser(username, follow);
    clearTopicDetailCache();
  } catch (err) {
    rethrowDiscourseAsSiteError(err, follow ? "关注用户失败" : "取消关注失败");
  }
}


let cachedEnabledReactions: string[] | null = null;
let inflightEnabledReactions: Promise<string[]> | null = null;
let nextEnabledReactionsRetryAt = 0;

export function getEnabledReactionsSync(): string[] {
  return cachedEnabledReactions ? [...cachedEnabledReactions] : [...DEFAULT_ENABLED_REACTIONS];
}

export async function fetchSiteEnabledReactions(forceRefresh = false): Promise<string[]> {
  if (!forceRefresh && cachedEnabledReactions && cachedEnabledReactions.length > 0) {
    return [...cachedEnabledReactions];
  }
  if (!forceRefresh && Date.now() < nextEnabledReactionsRetryAt) {
    return getEnabledReactionsSync();
  }
  if (inflightEnabledReactions) {
    return inflightEnabledReactions;
  }

  const run = (async (): Promise<string[]> => {
    try {
      const res = await LindoDiscourseClient.fetchSiteEnabledReactions();
      const parsed = Array.isArray(res?.reactions) ? res.reactions : null;
      if (parsed && parsed.length > 0) {
        cachedEnabledReactions = parsed;
        nextEnabledReactionsRetryAt = 0;
        return [...parsed];
      }
      nextEnabledReactionsRetryAt = Date.now() + 120_000;
    } catch {
      nextEnabledReactionsRetryAt = Date.now() + 120_000;
    } finally {
      inflightEnabledReactions = null;
    }
    return getEnabledReactionsSync();
  })();

  inflightEnabledReactions = run;
  return run;
}

const DEFAULT_SITE_CUSTOM_EMOJIS: CustomEmojiItem[] = [
  {
    name: "tieba_087",
    url: "https://linux.do/uploads/default/original/3X/2/e/2e092708f7b0a5e8f8a4b2520e3f452d62a3ef59.png",
    group: "社区常用",
  },
];

let nextEmojiRetryAt = 0;
export let cachedSiteCustomEmojis: CustomEmojiItem[] | null = null;
let inflightSiteCustomEmojis: Promise<CustomEmojiItem[]> | null = null;

function normalizeEmojiUrl(rawUrl: string): string {
  const u = (rawUrl || "").trim();
  if (!u) return "";
  if (u.startsWith("https://") || u.startsWith("http://")) return u;
  if (u.startsWith("//")) return `https:${u}`;
  if (u.startsWith("/")) return `https://linux.do${u}`;
  return `https://linux.do/${u}`;
}

export async function fetchSiteCustomEmojis(forceRefresh = false): Promise<CustomEmojiItem[]> {
  if (!forceRefresh && cachedSiteCustomEmojis && cachedSiteCustomEmojis.length > 0) {
    return cachedSiteCustomEmojis;
  }
  if (!forceRefresh && Date.now() < nextEmojiRetryAt) return DEFAULT_SITE_CUSTOM_EMOJIS;
  if (inflightSiteCustomEmojis) {
    return inflightSiteCustomEmojis;
  }

  const run = (async (): Promise<CustomEmojiItem[]> => {
    try {
      const res = await LindoDiscourseClient.fetchSiteEmojis(true);
      const out: CustomEmojiItem[] = [];
      const seen = new Set<string>();
      for (const raw of res?.entries ?? []) {
        const name = String(raw?.name || "").trim().replace(/^:|:$/g, "");
        const url = normalizeEmojiUrl(String(raw?.url || ""));
        if (!name || !url) continue;
        const lower = name.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push({
          name,
          url,
          group: siteEmojiGroup(name, String(raw?.group || "社区自定义")),
        });
      }
      if (out.length) {
        nextEmojiRetryAt = 0;
        cachedSiteCustomEmojis = out;
        registerCustomSiteEmojis(out);
        return out;
      }
      nextEmojiRetryAt = Date.now() + 60_000;
    } catch (error) {
      const waitMs =
        error instanceof DiscourseClientError
          ? error.rateLimitedMs ?? 0
          : error instanceof SiteError
            ? error.retryAfterMs
            : 0;
      nextEmojiRetryAt = Date.now() + Math.max(60_000, waitMs);
    } finally {
      inflightSiteCustomEmojis = null;
    }
    if (cachedSiteCustomEmojis) return cachedSiteCustomEmojis;
    registerCustomSiteEmojis(DEFAULT_SITE_CUSTOM_EMOJIS);
    return DEFAULT_SITE_CUSTOM_EMOJIS;
  })();

  inflightSiteCustomEmojis = run;
  return run;
}

export async function fetchUserFollowList(
  username: string,
  followers = false,
  viewerUsername?: string | null
): Promise<FollowUserEntry[]> {
  try {
    const effectiveViewer = viewerUsername === undefined ? username : viewerUsername;
    const res = await LindoDiscourseClient.fetchUserFollowList(username, followers, effectiveViewer);
    return (res?.users ?? []).map((u): FollowUserEntry => ({
      username: String(u.username || ""),
      displayName: String(u.displayName || u.name || u.username || ""),
      avatarTemplate: String(u.avatarTemplate || ""),
      animatedAvatar: u.animatedAvatar ? String(u.animatedAvatar) : null,
      bio: u.bio ? String(u.bio) : undefined,
      trustLevel: u.trustLevel != null ? Number(u.trustLevel) : undefined,
      title: u.title ? String(u.title) : undefined,
      isFollowing: Boolean(u.isFollowing),
    })).filter((u) => Boolean(u.username));
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载关注列表失败");
  }
}

export async function fetchUserBookmarksPage(
  username: string,
  page = 0
): Promise<{ bookmarks: any[]; hasMore: boolean }> {
  try {
    const res = await LindoDiscourseClient.fetchUserBookmarks({
      username,
      page,
      omitPageZero: true,
    });
    const bookmarks = (res?.bookmarks ?? []).map((bm: any) => ({
      id: Number(bm.id || 0),
      topic_id: Number(bm.topicId || 0),
      bookmarkable_id: bm.bookmarkableId != null ? Number(bm.bookmarkableId) : Number(bm.topicId || 0),
      bookmarkable_type: String(bm.bookmarkableType || "Topic"),
      post_number: Number(bm.postNumber || 1),
      linked_post_number: bm.linkedPostNumber != null ? Number(bm.linkedPostNumber) : Number(bm.postNumber || 1),
      title: String(bm.title || ""),
      fancy_title: bm.fancyTitle ? String(bm.fancyTitle) : undefined,
      excerpt: String(bm.excerpt || bm.excerptHtml || ""),
      created_at: String(bm.createdAt || ""),
      updated_at: String(bm.updatedAt || bm.createdAt || ""),
      category_id: bm.categoryId != null ? Number(bm.categoryId) : undefined,
      category_name: bm.categoryName ? String(bm.categoryName) : undefined,
      name: bm.name ? String(bm.name) : null,
      reminder_at: bm.reminderAt ? String(bm.reminderAt) : null,
      pinned: Boolean(bm.pinned),
      tags: Array.isArray(bm.tags) ? bm.tags : [],
      user: {
        username: String(bm.username || ""),
        avatar_template: String(bm.avatarTemplate || ""),
      },
    }));
    return {
      bookmarks,
      hasMore: Boolean(res?.hasMore),
    };
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载收藏书签失败");
  }
}

export async function fetchUserBookmarks(username: string): Promise<any[]> {
  const res = await fetchUserBookmarksPage(username, 0);
  return res.bookmarks;
}

export async function fetchBadgeDetailById(badgeId: number): Promise<GrantedBadge | null> {
  if (!badgeId || badgeId <= 0) return null;
  try {
    const res = await LindoDiscourseClient.fetchBadgeDetail(badgeId);
    return res?.badge ? mapDiscourseBadge(res.badge as Record<string, any>) : null;
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载徽章详情失败");
  }
}

export async function fetchUserActions(username: string, filter = "1,4,5", offset = 0): Promise<any[]> {
  try {
    const res = await LindoDiscourseClient.fetchUserActions({
      username,
      filter,
      offset: Math.max(0, offset),
    });
    return (res?.items ?? []).map((item: any) => ({
      id: Number(item.id || 0),
      post_id: Number(item.id || 0),
      topic_id: Number(item.topicId || 0),
      post_number: Number(item.postNumber || 1),
      title: String(item.title || ""),
      slug: String(item.slug || ""),
      excerpt: String(item.excerptHtml ?? item.excerpt ?? ""),
      action_type: Number(item.actionType || 5),
      created_at: String(item.createdAt || ""),
      category_id: item.categoryId != null ? Number(item.categoryId) : undefined,
      username: String(item.username || username),
      acting_username: item.actingUsername ? String(item.actingUsername) : String(item.username || username),
      target_username: item.targetUsername ? String(item.targetUsername) : undefined,
      avatar_template: String(item.avatarTemplate || ""),
      acting_avatar_template: item.actingAvatarTemplate ? String(item.actingAvatarTemplate) : String(item.avatarTemplate || ""),
    }));
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载用户动态失败");
  }
}

export async function fetchPendingPosts(username: string): Promise<PendingPostItem[]> {
  const cleanUser = username.trim();
  if (!cleanUser) return [];
  try {
    const res = await LindoDiscourseClient.fetchPendingPosts(cleanUser);
    return (res?.items ?? []).map((row) => ({
      id: Number(row.id || 0),
      title: String(row.title || "").trim(),
      rawText: String(row.rawText || "").trim(),
      categoryId: row.categoryId != null && Number(row.categoryId) > 0 ? Number(row.categoryId) : null,
      topicId: row.topicId != null && Number(row.topicId) > 0 ? Number(row.topicId) : null,
      topicUrl: row.topicUrl ? String(row.topicUrl) : null,
      username: String(row.username || cleanUser),
      createdAt: String(row.createdAt || ""),
    })).filter((item) => item.id > 0 || item.title.length > 0 || item.rawText.length > 0);
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载待审帖子失败");
  }
}

const USER_BADGE_CACHE_KEY_PREFIX = "lindo_user_badges_v1:";
const MAX_PERSISTED_BADGE_ACCOUNTS = 8;

export function readCachedUserBadges(username: string): GrantedBadge[] {
  const clean = String(username || "").trim().replace(/^@/, "").toLowerCase();
  if (!clean) return [];
  try {
    const raw = globalThis.localStorage?.getItem(`${USER_BADGE_CACHE_KEY_PREFIX}${clean}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GrantedBadge =>
        Boolean(item) && typeof item.id === "number" && typeof item.name === "string"
    );
  } catch {
    return [];
  }
}

export function clearCachedUserBadges(username?: string): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const clean = String(username || "").trim().replace(/^@/, "").toLowerCase();
    if (clean) {
      storage.removeItem(`${USER_BADGE_CACHE_KEY_PREFIX}${clean}`);
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(USER_BADGE_CACHE_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

registerAccountCleanupListener((username) => {
  clearCachedUserBadges(username);
});

function writeCachedUserBadges(username: string, badges: GrantedBadge[]): void {
  const clean = String(username || "").trim().replace(/^@/, "").toLowerCase();
  if (!clean || badges.length === 0) return;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const targetKey = `${USER_BADGE_CACHE_KEY_PREFIX}${clean}`;
    if (storage.getItem(targetKey) == null) {
      const existingKeys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k && k.startsWith(USER_BADGE_CACHE_KEY_PREFIX)) {
          existingKeys.push(k);
        }
      }
      while (existingKeys.length >= MAX_PERSISTED_BADGE_ACCOUNTS) {
        const evict = existingKeys.shift();
        if (evict) storage.removeItem(evict);
      }
    }
    const compact = badges.map(({ longDescription: _omit, ...rest }) => rest);
    storage.setItem(targetKey, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchUserBadges(
  username: string,
  background = false,
  persistToDisk = true
): Promise<GrantedBadge[]> {
  try {
    const res = await LindoDiscourseClient.fetchUserBadges({
      username,
      background,
      allowUnderscoreFallback: false,
      expectedSession: background ? buildOwnerExpectedSession(username) : undefined,
    });
    const seen = new Set<number>();
    const out: GrantedBadge[] = [];
    for (const raw of res?.badges ?? []) {
      const mapped = mapDiscourseBadge(raw, false, true);
      if (!mapped) continue;
      if (mapped.id > 0 && seen.has(mapped.id)) continue;
      if (mapped.id > 0) seen.add(mapped.id);
      out.push(mapped);
    }
    if (persistToDisk && out.length > 0) {
      writeCachedUserBadges(username, out);
    }
    return out;
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载用户徽章失败");
  }
}

export async function fetchSiteBadges(): Promise<GrantedBadge[]> {
  try {
    const res = await LindoDiscourseClient.fetchAllSiteBadges({
      background: false,
      filterListableEnabled: false,
    });
    return (res?.badges ?? [])
      .map((b) => mapDiscourseBadge(b, false, false))
      .filter((b): b is GrantedBadge => Boolean(b));
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载社区徽章图鉴失败");
  }
}

export async function fetchUserAccountPreferences(
  username: string
): Promise<UserAccountPreferencesSnapshot> {
  try {
    const data = (await LindoDiscourseClient.fetchUserPreferences({
      username,
      includeBadgeTitlesEndpoint: false,
      expectedSession: buildOwnerExpectedSession(username),
    })) as Record<string, any>;
    return {
      username: String(data.username || username),
      options: optionValues(data.options),
      canEditBio: Boolean(data.canEditBio),
      displayName: String(data.displayName || ""),
      email: String(data.email || ""),
      bioRaw: String(data.bioRaw || ""),
      title: String(data.title || ""),
      location: String(data.location || ""),
      website: String(data.website || ""),
      trustLevel: Number(data.trustLevel ?? 1),
      createdAtText: String(data.createdAtText || ""),
      twoFactorEnabled:
        typeof data.twoFactorEnabled === "boolean" ? data.twoFactorEnabled : null,
      hideProfileAndPresence: Boolean(data.hideProfileAndPresence),
      allowPrivateMessages: data.allowPrivateMessages !== false,
      activeDeviceCount:
        typeof data.activeDeviceCount === "number" ? data.activeDeviceCount : null,
      associatedAccounts: Array.isArray(data.associatedAccounts)
        ? data.associatedAccounts.map((x: any) => String(x))
        : [],
      availableTitles: Array.isArray(data.availableTitles)
        ? data.availableTitles.map((x: any) => String(x))
        : [],
    };
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "当前账号资料不可用");
  }
}

export async function updateUserProfileInfo(
  username: string,
  params: {
    displayName?: string;
    bioRaw?: string;
    title?: string;
    location?: string;
    website?: string;
    hidePresence?: boolean;
    allowPrivateMessages?: boolean;
    options?: Options;
  }
): Promise<void> {
  try {
    await LindoDiscourseClient.updateUserProfile({
      username,
      displayName: params.displayName,
      bioRaw: params.bioRaw,
      title: params.title,
      location: params.location,
      website: params.website,
      hidePresence: params.hidePresence,
      allowPrivateMessages: params.allowPrivateMessages,
      options: params.options ? (optionValues(params.options) as Record<string, number>) : undefined,
    });
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "保存个人资料失败");
  }
}

/* ==================== 6b. Connect 保级与成长原生解析引擎 (1:1 对齐 ConnectStatsParser) ==================== */


export async function fetchReadHistoryTopics(
  page = 0
): Promise<{ topics: TopicSummary[]; hasMore: boolean }> {
  try {
    const res = await LindoDiscourseClient.fetchReadHistoryTopics(page, false);
    const topics = (res?.topics ?? []).map((t) =>
      LindoDiscourseClient.toDesktopTopicSummary(t, findCategoryMeta)
    );
    return {
      topics,
      hasMore: Boolean(res?.hasMore),
    };
  } catch (err) {
    rethrowDiscourseAsSiteError(err, "加载阅读历史失败");
  }
}


registerLocalCacheCleaner(() => {
  cachedSiteCustomEmojis = null;
});
