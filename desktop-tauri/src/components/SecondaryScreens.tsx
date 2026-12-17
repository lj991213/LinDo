import { pastedFeature, type GuestTarget } from "../lib/guestAndLinks";
import { LINDO_AUTHOR_USERNAME, saveBinaryFileInRust } from "../lib/api";
import { DiagnosticExportButton, FeatureFrame, GuestWelcome, GuestPreference, CopyFeature, FeaturePicker } from "./FeatureControls";
import { BrandMarkIcon, MascotIllustration } from "./MascotIllustration";
import { normalizeThemeStyle, resolveUiVisualMode, useUiVisualMode } from "../lib/uiVisualMode";
import { isBackgroundMotionAllowed, subscribeBackgroundMotion } from "../lib/scrollActivity";
import {
  DiscoverSectionOrderSettings,
  NavigationOrderSettings,
} from "./NavigationOrderSettings";
import { KeyboardIcon, ShortcutGuide } from "./ShortcutGuide";
import { BookmarkReminderModal } from "./ReaderEnhancements";
import { ingestBookmarkNamesIntoHistory, parseBookmarkName } from "../lib/bookmarkTags";
import { discoverSectionOrder } from "../lib/customization";
import type { DiscoverSectionId, ProfileWorkbenchSection } from "../lib/types";
import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isImeComposingEvent, matchesShortcutCode } from "../lib/imeGuard";
import { readRecentSearches, saveRecentSearches, withRecentSearch } from "../lib/recentSearches";
import { SearchResultLruCache, useImeSearchInput } from "../lib/imeSearch";
import {
  LinDoCategoryBadge,
  LinDoIcons,
  resolveOfficialCategoryVisual,
  resolveOfficialTagVisual,
} from "./LinDoIcons";
import {
  classifyExternalUrl,
  parseInternalForumLink,
  prepareCookedHtml,
  sanitizeForumExcerpt,
  rememberTrustedExternalHost,
  type ExternalUrlAssessment,
} from "../lib/cooked";
import { renderDiscourseMarkdownPreview } from "../lib/markdownPreview";
import {
  fetchForumMediaBlobUrl,
  needsSameOriginMediaBridge,
  observeCookedForumImages,
  TRANSPARENT_1PX_GIF,
  useForumImageSrc,
  discardFailedBlob,
  reloadDirectImageCache,
} from "../lib/forumMedia";
import { observeCookedRichContent } from "../lib/richDecorators";
import {
  buildDiagReport,
  clearDiagEntries,
  DESKTOP_APP_VERSION,
  getEffectiveDesktopAppVersion,
  type DiagCategory,
  diagLog,
  fetchDiagRuntimeSnapshot,
  getDiagEntries,
  normalizeApiPathForDiag,
  subscribeDiagEntries,
} from "../lib/diagnostics";
import type {
  CategoryMeta,
  CloudDraftItem,
  CommunitySearchFilters,
  CommunitySearchTagHit,
  CommunitySearchUserHit,
  ComposerLaunchRequest,
  CustomEmojiItem,
  DesktopUpdateInfo,
  DiagRuntimeSnapshot,
  EchDesktopSnapshot,
  EchRoutingModePref,
  FlairInfo,
  FollowUserEntry,
  GrantedBadge,
  LocalDraftRecord,
  LocalHistoryItem,
  NotificationItem,
  PendingPostItem,
  PublicUserProfile,
  SavedAccountEntry,
  TopicSummary,
  UpdateProgressPayload,
  UserActivityItem,
  UserPreferences,
  UserProfile,
} from "../lib/types";
import {
  type CommunitySearchHit,
  archivePrivateMessage,
  clearLocalCachesInRust,
  clearLocalTopicHistory,
  clearReadHistoryInRust,
  deleteBookmarkById,
  deleteCloudDraft,
  deleteLocalDraftInRust,
  fetchBadgeDetailById,
  fetchCloudDrafts,
  fetchNotificationsPage,
  fetchPendingPosts,
  fetchPrivateMessages,
  type PrivateMailbox,
  type PrivateMessageSummary,
  fetchPublicUserProfile,
  getEchStatus,
  clearNetworkMemory,
  testForumConnection,
  markManualRetryIntent,
  useServerWait,
  serverRetryDeadline,
  fetchReadHistoryTopics,
  fetchRecentTopicsForLinkPicker,
  fetchSiteBadges,
  fetchSiteCustomEmojis,
  fetchTopicFeed,
  fetchUserActions,
  fetchUserActivityItems,
  fetchUserBadges,
  fetchUserBookmarks,
  fetchUserBookmarksPage,
  fetchUserFollowList,
  findCategoryMeta,
  generateQrLoginInRust,
  getLocalTopicHistory,
  getShortCachedUnreadCount,
  handleTitlebarMouseDown,
  importManualCredentialInRust,
  invalidateNotificationShortCache,
  mapSiteBadgeList,
  markAllNotificationsRead,
  markSingleNotificationRead,
  type QrLoginGrantDto,
  readClipboardMediaInRust,
  readDroppedFilesInRust,
  refreshCurrentUserSession,
  requestUserArchive,
  resolveAuthoritativeUnreadCount,
  searchCommunity,
  searchDirectoryUsers,
  searchTopicsForLinkPicker,
  sendPrivateMessage,
  SiteError,
  toggleFollowUser,
  updateUserProfileInfo,
  uploadMediaToSite,
} from "../lib/api";
import { forumRecoveryAction, shouldOfferManualVerifyEscape } from "../lib/verificationStatus";
import {
  buildUploadPlaceholder,
  extractSyncClipboardFiles,
  fileToPreparedUpload,
  formatUploadedMarkdown,
  handleComposerTextareaPaste,
  isImageMimeOrName,
  type PreparedUploadFile,
} from "../lib/composerMedia";
import {
  decodeQrFromBase64Image,
  decodeQrFromBlob,
  encodeQrSvg,
  isQrLoginUri,
  parseQrLoginPayload,
} from "../lib/qrLogin";
import {
  FONT_SCALE_PRESETS,
  nearestFontPreset,
} from "../lib/typographyScale";
import {
  buildSeenHistorySearchQuery,
  filterAndMergeHistoryItems,
  type SearchableHistoryItem,
} from "../lib/historySearch";
import {
  badgeTierMeta,
  BRAND_THEMES,
  formatCompactCount,
  formatRelativeTime,
  isHolographicTitle,
  isSquareAvatar,
  parseLetterAvatarMeta,
  resolveAvatarGlowClass,
  resolveAvatarUrl,
  resolveBadgeArtwork,
  resolveCategoryVisual,
  resolveEmojiShortcodeUrl,
  resolveFlairVisual,
  resolveOriginalLinuxDoAvatarUrl,
} from "../lib/palette";

function trustLevelLabel(level?: number): string {
  switch (level ?? 1) {
    case 0:
      return "Lv.0 新用户";
    case 1:
      return "Lv.1 基本用户";
    case 2:
      return "Lv.2 成员";
    case 3:
      return "Lv.3 活跃用户";
    case 4:
      return "Lv.4 领袖";
    default:
      return `Lv.${level}`;
  }
}

export type NotificationCategoryBucket = "REPLY" | "REACTION" | "MENTION" | "SYSTEM";

/**
 * Aligns 1:1 with Android `DiscourseNotificationKind` (`LinDoCopyContract.kt:132-275`):
 * - `3` (QUOTED) & `38` (FOLLOWING_REPLIED) & `11` (LINKED) belong to REPLY (NOT Boost/Reaction or Mention!)
 * - `17` (WATCHING_FIRST_POST), `37` (FOLLOWING_CREATED_TOPIC), `801` (PLUGIN_FOLLOW_TOPIC) belong to SYSTEM
 * - `5/19/25/39/40/43/803/900` belong to REACTION
 */
export function classifyNotificationCategory(
  n: Pick<NotificationItem, "notificationType" | "isConsolidatedReplies">
): NotificationCategoryBucket {
  if (n.isConsolidatedReplies || [2, 3, 9, 11, 38, 802].includes(n.notificationType)) {
    return "REPLY";
  }
  if ([5, 19, 25, 39, 40, 43, 803, 900].includes(n.notificationType)) {
    return "REACTION";
  }
  if ([1, 15, 29, 32, 33].includes(n.notificationType)) {
    return "MENTION";
  }
  return "SYSTEM";
}

export function notificationFallbackVerb(
  typeOrItem: number | Partial<NotificationItem>
): string {
  const hasCtx = typeof typeOrItem === "object" && typeOrItem !== null;
  const ctx = hasCtx ? typeOrItem : null;
  const type = hasCtx ? Number(typeOrItem.notificationType ?? 0) : Number(typeOrItem);

  if (ctx?.customActionLabel) {
    return ctx.customActionLabel;
  }

  switch (type) {
    case 1:
      return "提及了你";
    case 2:
      return "回复了你";
    case 9:
      return "回复了话题";
    case 3:
      return "引用了你";
    case 4:
      return "编辑了帖子";
    case 5:
    case 19:
      if (ctx) {
        return (ctx.postNumber ?? 0) > 1
          ? "赞了你的回复"
          : ctx.topicId
            ? "赞了你的主帖"
            : "赞同了你的帖子";
      }
      return "赞同了你的帖子";
    case 6:
      return "发来站内私信";
    case 7:
      return ctx ? "邀请你参与私信" : "发来站内私信";
    case 8:
      return "接受了你的邀请";
    case 10:
      return "移动了帖子";
    case 11:
      return "关联了你的帖子";
    case 12:
      return ctx?.badgeName ? `授予「${ctx.badgeName}」徽章` : "获得社区徽章";
    case 13:
      return "邀请你参与话题";
    case 14:
      return "社区互动提醒";
    case 15:
      return ctx?.groupName ? `提及了群组 @${ctx.groupName}` : "提及了你";
    case 16:
      if (ctx?.groupName) {
        return (ctx.count ?? 0) > 0
          ? `群组「${ctx.groupName}」有 ${ctx.count} 条新消息`
          : `群组「${ctx.groupName}」新消息`;
      }
      return "发来站内私信";
    case 17:
      return ctx ? "发布了关注分类的新话题" : "发布了新话题";
    case 18:
      return "话题定时提醒";
    case 20:
      return "你的帖子已通过审核";
    case 21:
      return "代码审查已通过";
    case 22:
      return ctx?.groupName
        ? `已通过加入群组「${ctx.groupName}」的申请`
        : "群组加入申请已通过";
    case 23:
      return ctx?.groupName
        ? (ctx.count ?? 0) > 1
          ? `收到 ${ctx.count} 条加入群组「${ctx.groupName}」的申请`
          : `收到加入群组「${ctx.groupName}」的申请`
        : "收到新的群组加入申请";
    case 24:
      return ctx ? "书签定时提醒" : "书签提醒";
    case 25:
      if (ctx) {
        return ctx.reactionIcon
          ? "给你的帖子加了表情回应"
          : (ctx.postNumber ?? 0) > 1
            ? "赞了你的回复"
            : "赞同了你的帖子";
      }
      return "赞同了你的帖子";
    case 26:
      return "投票额度已归还";
    case 27:
      return ctx ? "活动即将开始提醒" : "活动提醒";
    case 28:
      return "邀请你参加活动";
    case 29:
      return ctx ? "在聊天中提及了你" : "提及了你";
    case 30:
      return "发来新聊天消息";
    case 31:
      return "邀请你加入聊天频道";
    case 32:
      return ctx
        ? ctx.groupName
          ? `在聊天中提及了 @${ctx.groupName}`
          : "在聊天中提及了群组"
        : "提及了你";
    case 33:
      return ctx ? "在聊天中引用了你" : "引用了你";
    case 34:
      return ctx ? "指派了话题给你" : "分配了任务给你";
    case 35:
      return "评论了问答帖子";
    case 36:
      return ctx?.topicId ? "发布了关注分类/标签的新帖" : "关注了你";
    case 37:
      return ctx && !ctx.topicId ? "社区新功能通知" : "发布了新话题";
    case 38:
      return ctx && !ctx.topicId ? "站点管理提醒" : "发表了新回复";
    case 39:
      if (ctx) {
        return ctx.reactionIcon
          ? "给你的帖子加了表情回应"
          : ctx.topicId
            ? "关联了你的帖子"
            : "赞同了你的帖子";
      }
      return "赞同了你的帖子";
    case 40:
      return ctx?.chatChannelId ? "关注的聊天串有新消息" : "给你的帖子发了短评";
    case 41:
    case 42:
      return "站点功能更新提醒";
    case 43:
    case 803:
      return "给你的帖子发了短评";
    case 44:
      return "对你的帖子提出了修改建议";
    case 45:
      return "采纳了你的帖子修改建议";
    case 800:
      return "关注了你";
    case 801:
      return "发布了新话题";
    case 802:
      return "发表了新回复";
    case 900:
      return ctx ? "圈子有了新动态" : "赞同了你的帖子";
    case 1000:
      return "邀请你参与实时互动";
    default:
      return "系统消息提醒";
  }
}

export function notificationInlineActionLabel(n: Partial<NotificationItem>): string {
  if (n.customActionLabel) {
    if (n.customActionLabel.includes("采纳")) return "采纳了回答";
    if (n.customActionLabel.includes("指派")) return "指派了话题";
    return n.customActionLabel;
  }
  switch (n.notificationType) {
    case 1:
      return "提及了你";
    case 2:
      return "回复了你";
    case 9:
      return "回复了话题";
    case 3:
      return "引用了你";
    case 4:
      return "编辑了帖子";
    case 5:
    case 19:
      return (n.postNumber ?? 0) > 1 ? "赞了回复" : "赞了主帖";
    case 6:
      return "发来私信";
    case 7:
      return "私信邀请";
    case 8:
      return "接受了邀请";
    case 10:
      return "移动了帖子";
    case 11:
      return "关联了帖子";
    case 13:
      return "邀请参与话题";
    case 14:
      return "互动提醒";
    case 15:
      return n.groupName ? `提及 @${n.groupName}` : "群组提及";
    case 16:
      return "群组消息";
    case 17:
      return "关注分类新帖";
    case 18:
      return "话题提醒";
    case 21:
      return "代码审查通过";
    case 22:
    case 23:
      return "群组申请";
    case 24:
      return "书签提醒";
    case 25:
      return "加了表情";
    case 26:
      return "投票已归还";
    case 27:
      return "活动提醒";
    case 28:
      return "活动邀请";
    case 29:
    case 32:
      return "聊天提及";
    case 30:
      return "聊天消息";
    case 31:
      return "聊天邀请";
    case 33:
      return "聊天引用";
    case 34:
      return "指派了话题";
    case 35:
      return "评论了问答";
    case 36:
      return n.topicId ? "关注分类新帖" : "关注了你";
    case 37:
      return n.topicId ? "发布了新话题" : "新功能通知";
    case 38:
      return n.topicId ? "发表了新回复" : "站点提醒";
    case 39:
      return n.reactionIcon ? "加了表情" : "关联了帖子";
    case 40:
      return n.chatChannelId ? "关注聊天串" : "发了短评";
    case 41:
    case 42:
      return "功能更新";
    case 43:
    case 803:
      return "发了短评";
    case 44:
      return "提出修改建议";
    case 45:
      return "采纳修改建议";
    case 800:
      return "关注了你";
    case 801:
      return "发布了新话题";
    case 802:
      return "发表了新回复";
    case 900:
      return "圈子动态";
    case 1000:
      return "实时互动邀请";
    default:
      return "";
  }
}

export function isReactionOrBoostNotification(
  n: Pick<
    NotificationItem,
    "notificationType" | "reactionIcon" | "isConsolidatedReplies" | "badgeId" | "chatChannelId" | "topicId"
  >
): boolean {
  if (n.isConsolidatedReplies) return false;
  if (n.badgeId && n.badgeId > 0) return false;
  if (n.notificationType === 40 && n.chatChannelId) return false;
  if (n.notificationType === 39 && !n.reactionIcon && n.topicId) return false;
  const rx = (n.reactionIcon || "").toLowerCase();
  if (rx === "rocket" || [40, 43, 803].includes(n.notificationType)) return true;
  if ([5, 19, 25, 39, 900].includes(n.notificationType)) return true;
  return Boolean(rx);
}

export function resolveNotificationCornerIcon(n: NotificationItem): React.ReactNode {
  const rx = (n.reactionIcon || "").toLowerCase();
  if (n.notificationType === 40 && n.chatChannelId) {
    return <LinDoIcons.MessageCircle size={10.5} />;
  }
  if (rx === "rocket" || [40, 43, 803].includes(n.notificationType)) {
    return <LinDoIcons.BoostRocket size={10.5} />;
  }
  if (["+1", "thumbsup", "clap", "tieba_087"].includes(rx)) {
    return <LinDoIcons.ThumbUp size={10.5} />;
  }
  if (["fire", "flame"].includes(rx)) {
    return <LinDoIcons.FaFire size={10.5} />;
  }
  if (["tada", "confetti_ball", "sparkles"].includes(rx)) {
    return <LinDoIcons.Sparkles size={10.5} />;
  }
  if (["laughing", "joy", "open_mouth", "hugs", "distorted_face"].includes(rx)) {
    return <LinDoIcons.Smile size={10.5} />;
  }
  if (n.notificationType === 39 && !rx && n.topicId) {
    return <LinDoIcons.Link size={10.5} />;
  }
  if ([5, 19, 25, 39, 900].includes(n.notificationType)) {
    if (n.isConsolidatedReplies) return <LinDoIcons.Reply size={10.5} />;
    if (n.badgeId && n.badgeId > 0) return <LinDoIcons.Trophy size={10.5} />;
    return <LinDoIcons.HeartFilled size={10.5} />;
  }
  if (n.isConsolidatedReplies || [2, 9, 17, 37, 38, 801, 802, 35].includes(n.notificationType)) {
    return <LinDoIcons.Reply size={10.5} />;
  }
  if ([11].includes(n.notificationType)) {
    return <LinDoIcons.Link size={10.5} />;
  }
  if ([3, 33].includes(n.notificationType)) {
    return <LinDoIcons.Quote size={10.5} />;
  }
  if ([1, 15, 29, 32].includes(n.notificationType)) {
    return <LinDoIcons.AtSign size={10.5} />;
  }
  if ([6, 7, 16].includes(n.notificationType)) {
    return <LinDoIcons.Mail size={10.5} />;
  }
  if ([30, 31].includes(n.notificationType)) {
    return <LinDoIcons.MessageCircle size={10.5} />;
  }
  if (n.notificationType === 12 || Boolean(n.badgeId && n.badgeId > 0)) {
    return <LinDoIcons.Trophy size={10.5} />;
  }
  if (
    n.notificationType === 21 ||
    (n.notificationType === 14 && n.customActionLabel?.includes("采纳"))
  ) {
    return <LinDoIcons.CheckCircleFilled size={10.5} style={{ color: "#16A34A" }} />;
  }
  if (n.notificationType === 20) {
    return <LinDoIcons.ShieldCheck size={10.5} style={{ color: "#16A34A" }} />;
  }
  if ([4, 44, 45].includes(n.notificationType)) {
    return <LinDoIcons.Edit size={10.5} />;
  }
  if ([18, 24].includes(n.notificationType)) {
    return <LinDoIcons.Bookmark size={10.5} />;
  }
  if ([22, 23].includes(n.notificationType)) {
    return <LinDoIcons.Users size={10.5} />;
  }
  if ([27, 28].includes(n.notificationType)) {
    return <LinDoIcons.Calendar size={10.5} />;
  }
  if (n.notificationType === 800 || n.notificationType === 8 || (n.notificationType === 36 && !n.topicId)) {
    return <LinDoIcons.UserPlus size={10.5} />;
  }
  return <LinDoIcons.BellSelected size={10.5} />;
}

/* ==================== 100% 几何同心双弧刷新图标（1:1 共享移动端 LinDoIcons.Refresh） ==================== */
export const SmoothRefreshIcon: React.FC<{
  spinning?: boolean;
  failed?: boolean;
  showSuccessCheck?: boolean;
  doneDurationMs?: number;
  resetKey?: string | number;
  size?: number;
  className?: string;
}> = ({
  spinning = false,
  failed = false,
  showSuccessCheck = true,
  doneDurationMs = 1150,
  resetKey,
  size = 16,
  className = "",
}) => {
  const px = Math.round(size);
  const [showDone, setShowDone] = useState(false);
  const wasSpinningRef = useRef(false);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDoneTimer = useCallback(() => {
    if (doneTimerRef.current !== null) {
      clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearDoneTimer();
    wasSpinningRef.current = false;
    setShowDone(false);
  }, [resetKey, clearDoneTimer]);

  useEffect(() => {
    if (spinning) {
      clearDoneTimer();
      setShowDone(false);
      wasSpinningRef.current = true;
      return;
    }
    if (wasSpinningRef.current) {
      wasSpinningRef.current = false;
      if (showSuccessCheck && !failed) {
        clearDoneTimer();
        setShowDone(true);
        doneTimerRef.current = setTimeout(() => {
          doneTimerRef.current = null;
          setShowDone(false);
        }, doneDurationMs);
      } else {
        clearDoneTimer();
        setShowDone(false);
      }
    }
  }, [spinning, failed, showSuccessCheck, doneDurationMs, clearDoneTimer]);

  useEffect(() => clearDoneTimer, [clearDoneTimer]);

  if (spinning) {
    return (
      <svg
        width={px}
        height={px}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.1}
        strokeLinecap="round"
        data-refresh-state="spinning"
        className={`block shrink-0 lindo-spin-concentric ${className}`}
      >
        <circle cx="12" cy="12" r="8" strokeOpacity={0.22} />
        <path d="M12 4a8 8 0 0 1 8 8" />
      </svg>
    );
  }
  if (showDone) {
    return (
      <span
        data-refresh-state="done"
        data-refresh-done="1"
        className="lindo-refresh-done-pop inline-flex items-center justify-center"
        style={{ color: "var(--solved-fg)" }}
      >
        <LinDoIcons.Check size={px} className={`block shrink-0 ${className}`} />
      </span>
    );
  }
  return (
    <LinDoIcons.Refresh
      size={px}
      data-refresh-state="idle"
      className={`block shrink-0 ${className}`}
    />
  );
};

export const StatusEmojiIcon: React.FC<{
  emoji?: string | null;
  size?: number;
  className?: string;
}> = ({ emoji, size = 14, className = "" }) => {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [emoji]);

  if (!emoji) return null;
  const shortcodeUrl = resolveEmojiShortcodeUrl(emoji);
  if (!shortcodeUrl) {
    return (
      <span
        className={`inline-flex shrink-0 items-center leading-none ${className}`}
        style={{ fontSize: size }}
      >
        {emoji}
      </span>
    );
  }
  if (imgFailed) {
    return null;
  }
  return (
    <img
      src={shortcodeUrl}
      alt=""
      decoding="async"
      onError={() => setImgFailed(true)}
      style={{ width: size, height: size }}
      className={`inline-block shrink-0 object-contain align-[-2px] ${className}`}
    />
  );
};

/* ==================== 通用官方徽章图标 / 头像 Flair 角标 / 徽章详情弹窗 ==================== */
export const OfficialBadgeIcon: React.FC<{
  badge: {
    id?: number;
    name?: string;
    badgeTypeId?: number;
    badge_type_id?: number;
    icon?: string | null;
    imageUrl?: string | null;
    image_url?: string | null;
  };
  size?: number;
  title?: string;
  className?: string;
  onClick?: (e: React.MouseEvent) => void;
}> = ({ badge, size = 14, title, className = "", onClick }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const typeId = badge.badgeTypeId ?? badge.badge_type_id ?? 3;
  const tier = badgeTierMeta(typeId);
  const art = resolveBadgeArtwork({
    id: badge.id,
    name: badge.name,
    icon: badge.icon,
    imageUrl: badge.imageUrl ?? badge.image_url,
  });
  const customBadgeSrc = useForumImageSrc(art.isCustomImage ? art.url : null);

  const content =
    art.isCustomImage && !imgFailed ? (
      <img
        src={customBadgeSrc}
        alt={badge.name || ""}
        onError={() => setImgFailed(true)}
        style={{ width: size, height: size }}
        className="shrink-0 object-contain"
      />
    ) : (
      <span
        aria-label={badge.name || ""}
        className="inline-block shrink-0"
        style={{
          width: size,
          height: size,
          backgroundColor: tier.color,
          WebkitMaskImage: `url("${art.isCustomImage ? "/brand/badges/certificate.svg" : art.url}")`,
          maskImage: `url("${art.isCustomImage ? "/brand/badges/certificate.svg" : art.url}")`,
          WebkitMaskSize: "contain",
          maskSize: "contain",
          WebkitMaskRepeat: "no-repeat",
          maskRepeat: "no-repeat",
          WebkitMaskPosition: "center",
          maskPosition: "center",
        }}
      />
    );

  if (onClick) {
    return (
      <button
        type="button"
        title={title ?? badge.name}
        onClick={onClick}
        className={`inline-flex shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-80 cursor-pointer ${className}`}
      >
        {content}
      </button>
    );
  }

  return (
    <span title={title ?? badge.name} className={`inline-flex shrink-0 items-center ${className}`}>
      {content}
    </span>
  );
};

// Module-level cache of CDN-failed avatars -> bridged `blob:` URL or `null` (render crisp native Letter Avatar immediately)
const avatarOriginFallbackCache = new Map<string, string | null>();
const loggedAvatarFallbackUrls = new Set<string>();

// Single shared IntersectionObserver so offscreen animated GIF/WebP avatars & breathing halos
// cleanly unmount and release WebKit `org.webkit.ImageDecoder` threads when outside the viewport.
const avatarVisibilityCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let sharedAvatarVisibilityObserver: IntersectionObserver | null = null;
let sharedAvatarVisibilityObserverCtor: typeof IntersectionObserver | null = null;

function observeAvatarInViewport(el: Element, cb: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    cb(true);
    return () => {};
  }
  if (!sharedAvatarVisibilityObserver || sharedAvatarVisibilityObserverCtor !== IntersectionObserver) {
    sharedAvatarVisibilityObserver?.disconnect();
    sharedAvatarVisibilityObserverCtor = IntersectionObserver;
    sharedAvatarVisibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const handler = avatarVisibilityCallbacks.get(entry.target);
          if (handler) handler(Boolean(entry.isIntersecting));
        }
      },
      { rootMargin: "80px 0px" }
    );
  }
  avatarVisibilityCallbacks.set(el, cb);
  sharedAvatarVisibilityObserver.observe(el);
  return () => {
    avatarVisibilityCallbacks.delete(el);
    sharedAvatarVisibilityObserver?.unobserve(el);
  };
}

export const AvatarWithFlair: React.FC<{
  username: string;
  avatarTemplate?: string | null;
  animatedAvatar?: string | null;
  primaryGroupName?: string | null;
  flair?: FlairInfo | null;
  sizePx?: number;
  className?: string;
  allowOriginFallback?: boolean;
}> = React.memo(({
  username,
  avatarTemplate,
  animatedAvatar,
  primaryGroupName,
  flair,
  sizePx = 36,
  className = "",
  allowOriginFallback = true,
}) => {
  const { lightweight, enableAnimations } = useUiVisualMode();
  const flairVis = !lightweight && sizePx >= 28 ? resolveFlairVisual(flair) : null;
  // Unify <=48px CSS avatars onto Discourse's 96px bucket (~3KB, 2.6x Retina) so Feed, Notifications, and Topic floors hit 100% RAM cache!
  const targetBucket = sizePx <= 48 ? 96 : sizePx <= 96 ? 144 : 288;
  const hasTemplate = Boolean(avatarTemplate && avatarTemplate.trim());
  const staticAvatarSrc = hasTemplate ? resolveAvatarUrl(avatarTemplate, targetBucket) : "";
  const staticNeedsBridge = needsSameOriginMediaBridge(staticAvatarSrc);
  const bridgedPrimarySrc = useForumImageSrc(staticNeedsBridge ? staticAvatarSrc : null, "");
  const primaryResolvedSrc = staticNeedsBridge ? bridgedPrimarySrc : staticAvatarSrc;

  const [fallbackState, setFallbackState] = useState<{
    key: string;
    stage: "primary" | "bridged_origin" | "letter";
    bridgedUrl: string | null;
  }>(() => {
    if (!staticAvatarSrc) return { key: "", stage: "letter", bridgedUrl: null };
    if (avatarOriginFallbackCache.has(staticAvatarSrc)) {
      const hit = avatarOriginFallbackCache.get(staticAvatarSrc) ?? null;
      return hit
        ? { key: staticAvatarSrc, stage: "bridged_origin", bridgedUrl: hit }
        : { key: staticAvatarSrc, stage: "letter", bridgedUrl: null };
    }
    return { key: staticAvatarSrc, stage: "primary", bridgedUrl: null };
  });

  const activeFallback = useMemo(() => {
    if (!staticAvatarSrc) {
      return { key: "", stage: "letter" as const, bridgedUrl: null };
    }
    if (fallbackState.key === staticAvatarSrc) {
      return fallbackState;
    }
    if (avatarOriginFallbackCache.has(staticAvatarSrc)) {
      const hit = avatarOriginFallbackCache.get(staticAvatarSrc) ?? null;
      return hit
        ? { key: staticAvatarSrc, stage: "bridged_origin" as const, bridgedUrl: hit }
        : { key: staticAvatarSrc, stage: "letter" as const, bridgedUrl: null };
    }
    return { key: staticAvatarSrc, stage: "primary" as const, bridgedUrl: null };
  }, [staticAvatarSrc, fallbackState]);

  const latestKeyRef = useRef(staticAvatarSrc);
  latestKeyRef.current = staticAvatarSrc;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleStaticError = () => {
    const failedKey = staticAvatarSrc;
    if (!failedKey) return;
    if (!allowOriginFallback) {
      setFallbackState({ key: failedKey, stage: "letter", bridgedUrl: null });
      return;
    }
    if (loggedAvatarFallbackUrls.size < 20 && !loggedAvatarFallbackUrls.has(failedKey)) {
      loggedAvatarFallbackUrls.add(failedKey);
      diagLog(
        "INFO",
        "NETWORK",
        "AvatarFallback",
        "头像直连加载失败，已启用降级恢复",
        `path=${normalizeApiPathForDiag(failedKey)}`
      );
    }

    if (activeFallback.stage === "primary" && !staticNeedsBridge) {
      const originUrl = resolveOriginalLinuxDoAvatarUrl(avatarTemplate, targetBucket);
      if (originUrl && needsSameOriginMediaBridge(originUrl)) {
        setFallbackState({ key: failedKey, stage: "bridged_origin", bridgedUrl: null });
        void fetchForumMediaBlobUrl(originUrl).then((blobUrl) => {
          if (avatarOriginFallbackCache.size > 400) avatarOriginFallbackCache.clear();
          avatarOriginFallbackCache.set(failedKey, blobUrl);
          if (!mountedRef.current || latestKeyRef.current !== failedKey) return;
          if (blobUrl) {
            setFallbackState({ key: failedKey, stage: "bridged_origin", bridgedUrl: blobUrl });
          } else {
            setFallbackState({ key: failedKey, stage: "letter", bridgedUrl: null });
          }
        });
        return;
      }
    }

    if (avatarOriginFallbackCache.size > 400) avatarOriginFallbackCache.clear();
    avatarOriginFallbackCache.set(failedKey, null);
    setFallbackState({ key: failedKey, stage: "letter", bridgedUrl: null });
  };

  const displayImgSrc =
    activeFallback.stage === "letter"
      ? ""
      : activeFallback.stage === "bridged_origin"
        ? activeFallback.bridgedUrl || ""
        : primaryResolvedSrc;

  const shapeClass = isSquareAvatar(username, avatarTemplate) ? "lindo-avatar-square" : "rounded-full";
  const glowClass = resolveAvatarGlowClass(username, primaryGroupName, avatarTemplate);
  const shapeAndGlow = `h-full w-full ${shapeClass} ${glowClass} object-cover`.trim();
  const haloClass =
    !lightweight && sizePx >= 24
      ? glowClass === "lindo-glow-gold"
        ? "lindo-avatar-halo lindo-avatar-halo-gold"
        : glowClass === "lindo-glow-blue"
          ? "lindo-avatar-halo lindo-avatar-halo-blue"
          : ""
      : "";
  const hasAnimCandidate = Boolean(animatedAvatar && animatedAvatar !== avatarTemplate);
  // CSS frame limits do not throttle GIF/WebP decoders. Preview one avatar
  // on deliberate hover, and stop even when the pointer is parked on it.
  const previewable = enableAnimations && (hasAnimCandidate || Boolean(haloClass));
  const [previewing, setPreviewing] = useState(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopPreview = useCallback(() => {
    clearTimeout(previewTimer.current);
    setPreviewing(false);
  }, []);
  const startPreview = () => {
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      if (!isBackgroundMotionAllowed()) return;
      setPreviewing(true);
      previewTimer.current = setTimeout(stopPreview, 5000);
    }, 180);
  };
  useEffect(() => {
    stopPreview();
    return () => clearTimeout(previewTimer.current);
  }, [previewable, username, animatedAvatar, stopPreview]);
  const needsMotionGate = previewable && previewing;

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [inViewport, setInViewport] = useState<boolean>(
    () => typeof IntersectionObserver === "undefined"
  );
  const [motionAllowed, setMotionAllowed] = useState<boolean>(() => isBackgroundMotionAllowed());

  useEffect(() => {
    if (!needsMotionGate) {
      setInViewport(typeof IntersectionObserver === "undefined");
      return;
    }
    setMotionAllowed(isBackgroundMotionAllowed());
    const unsubMotion = subscribeBackgroundMotion(setMotionAllowed);
    const el = wrapRef.current;
    const unobserve = el ? observeAvatarInViewport(el, setInViewport) : () => {};
    return () => {
      unsubMotion();
      unobserve();
    };
  }, [needsMotionGate]);

  const canAnimateNow = needsMotionGate && inViewport && motionAllowed;
  const rawAnimUrl =
    hasAnimCandidate && canAnimateNow
      ? resolveAvatarUrl(animatedAvatar, targetBucket)
      : null;
  const animatedSrc = useForumImageSrc(rawAnimUrl, "");
  const flairImgSrc = useForumImageSrc(flairVis?.isImage ? flairVis.url : null);
  const badgeSize = sizePx >= 50 ? 21 : sizePx >= 38 ? 17 : 15;
  const innerSize = flairVis?.isImage
    ? flairVis.bg
      ? Math.round(badgeSize * 0.76)
      : badgeSize
    : flairVis?.bg
      ? Math.round(badgeSize * 0.66)
      : Math.round(badgeSize * 0.8);

  const letterMeta = useMemo(
    () => parseLetterAvatarMeta(avatarTemplate, username),
    [avatarTemplate, username]
  );
  const letterFontSize = Math.max(9, Math.round(sizePx * 0.46));

  return (
    <div
      ref={wrapRef}
      onMouseEnter={previewable ? startPreview : undefined}
      onMouseLeave={previewable ? stopPreview : undefined}
      className={`lindo-avatar-wrap relative inline-flex shrink-0 ${className}`}
      style={{ width: sizePx, height: sizePx }}
    >
      {/* Dedicated GPU-composited breathing halo behind avatar (mounted only when animations enabled, in viewport & window active) */}
      {haloClass && canAnimateNow && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-0 ${shapeClass} ${haloClass}`}
        />
      )}
      {/* Base layer: instant ~3KB static edge CDN avatar, or crisp Discourse Letter Avatar when CDN/origin fails (NEVER WebKit `[?]`) */}
      {displayImgSrc ? (
        <img
          src={displayImgSrc}
          alt={username}
          decoding="async"
          onError={handleStaticError}
          className={`relative z-[1] ${shapeAndGlow}`}
          style={{ backgroundColor: "var(--subtle-surface)" }}
        />
      ) : (
        <div
          aria-label={username}
          className={`relative z-[1] ${shapeAndGlow} flex items-center justify-center select-none font-semibold ${lightweight ? "" : "text-white"}`}
          style={{
            backgroundColor: lightweight
              ? "var(--subtle-surface)"
              : activeFallback.stage === "letter"
                ? letterMeta.bgColor
                : "var(--subtle-surface)",
            color: lightweight ? "var(--ink-primary)" : undefined,
            border: lightweight ? "1px solid var(--hairline)" : undefined,
            fontSize: letterFontSize,
            lineHeight: 1,
          }}
        >
          {activeFallback.stage === "letter" ? letterMeta.letter : null}
        </div>
      )}
      {/* Overlay layer: mounts animated GIF/WebP ONLY when animations enabled, in viewport & window focused so WebKit releases offscreen/background ImageDecoder threads */}
      {canAnimateNow && animatedSrc && animatedSrc !== displayImgSrc && (
        <img
          src={animatedSrc}
          alt=""
          decoding="async"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
          className={`lindo-avatar-anim absolute inset-0 z-[2] h-full w-full ${shapeClass} object-cover`}
        />
      )}
      {flairVis && (
        <span
          title={flairVis.name || primaryGroupName || undefined}
          className="lindo-avatar-flair pointer-events-none absolute -right-[3px] -bottom-[2px] z-[3] flex items-center justify-center rounded-full"
          style={{
            width: badgeSize,
            height: badgeSize,
            backgroundColor: flairVis.bg || "transparent",
          }}
        >
          {flairVis.isImage ? (
            <img
              src={flairImgSrc}
              alt={flairVis.name || ""}
              style={{ width: innerSize, height: innerSize }}
              className="object-contain"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <span
              className="inline-block"
              style={{
                width: innerSize,
                height: innerSize,
                backgroundColor: flairVis.fg || "var(--ink-primary)",
                WebkitMaskImage: `url("${flairVis.url}")`,
                maskImage: `url("${flairVis.url}")`,
                WebkitMaskSize: "contain",
                maskSize: "contain",
                WebkitMaskRepeat: "no-repeat",
                maskRepeat: "no-repeat",
                WebkitMaskPosition: "center",
                maskPosition: "center",
              }}
            />
          )}
        </span>
      )}
    </div>
  );
});

export const SafeForumExcerptHtml: React.FC<{
  html: string;
  as?: "div" | "span";
  className?: string;
  style?: React.CSSProperties;
  dataTestId?: string;
  onLinkClick?: (resolvedHref: string, anchor: HTMLAnchorElement) => void;
}> = React.memo(({ html, as = "div", className, style, dataTestId, onLinkClick }) => {
  const ref = useRef<HTMLElement | null>(null);
  const sanitized = useMemo(() => sanitizeForumExcerpt(html), [html]);
  const onLinkClickRef = useRef(onLinkClick);
  onLinkClickRef.current = onLinkClick;

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;

    const handleBrokenImg = (img: HTMLImageElement) => {
      if (img.dataset.lindoExcerptFallbackApplied === "1") return;
      if (
        img.hasAttribute("data-lindo-src") ||
        img.getAttribute("data-lindo-hydrating") === "1"
      ) {
        return;
      }
      const srcAttr = img.getAttribute("src") || "";
      if (srcAttr === TRANSPARENT_1PX_GIF) return;

      img.dataset.lindoExcerptFallbackApplied = "1";
      img.style.display = "none";

      const rawAlt = (img.getAttribute("alt") || img.getAttribute("title") || "").trim();
      const isUrlAlt = /^https?:\/\//i.test(rawAlt);
      const isEmojiCode = /^:[^:\s]+:$/.test(rawAlt);
      if (rawAlt && !isUrlAlt && !isEmojiCode && rawAlt.length <= 48) {
        const parentText = (img.parentElement?.textContent || "").trim();
        if (!parentText.includes(rawAlt)) {
          const badge = document.createElement("span");
          badge.className = "lindo-excerpt-img-fallback";
          badge.setAttribute("data-excerpt-img-fallback", "1");
          badge.textContent = rawAlt;
          img.insertAdjacentElement("afterend", badge);
        }
      }
    };

    const cleanupBridge = observeCookedForumImages(root);

    const isJsdom =
      typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "");
    const checkExisting = () => {
      root.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
        if (img.getAttribute("data-lindo-icon-error") === "1") {
          handleBrokenImg(img);
          return;
        }
        if (isJsdom) return;
        const srcAttr = img.getAttribute("src") || "";
        if (
          srcAttr &&
          srcAttr !== TRANSPARENT_1PX_GIF &&
          !img.hasAttribute("data-lindo-src") &&
          img.complete &&
          img.naturalWidth === 0
        ) {
          handleBrokenImg(img);
        }
      });
    };

    const onImgErrorCapture = (ev: Event) => {
      const target = ev.target;
      if (target instanceof HTMLImageElement && root.contains(target)) {
        handleBrokenImg(target);
      }
    };

    const attrObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver((records) => {
            for (const rec of records) {
              if (
                rec.type === "attributes" &&
                rec.target instanceof HTMLImageElement &&
                rec.target.getAttribute("data-lindo-icon-error") === "1"
              ) {
                handleBrokenImg(rec.target);
              }
            }
          })
        : null;
    attrObserver?.observe(root, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-lindo-icon-error"],
    });

    root.addEventListener("error", onImgErrorCapture, true);
    checkExisting();

    return () => {
      cleanupBridge();
      attrObserver?.disconnect();
      root.removeEventListener("error", onImgErrorCapture, true);
    };
  }, [sanitized]);

  const handleClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!onLinkClickRef.current) return;
    const anchor = (e.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
    const rawHref = (anchor?.getAttribute("href") || "").trim();
    if (!anchor || !rawHref) return;
    e.preventDefault();
    e.stopPropagation();
    const normalized = rawHref.startsWith("//")
      ? `https:${rawHref}`
      : rawHref.startsWith("/")
        ? `https://linux.do${rawHref}`
        : rawHref;
    onLinkClickRef.current(normalized, anchor);
  }, []);

  const Tag = as;
  return (
    <Tag
      ref={ref as any}
      data-testid={dataTestId}
      className={className}
      style={style}
      onClick={onLinkClick ? handleClick : undefined}
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
});

export const BadgeDetailModal: React.FC<{
  badge: GrantedBadge;
  isAuthorized?: boolean;
  currentUser?: UserProfile | null;
  onProfileUpdated?: () => void;
  onClose: () => void;
}> = ({ badge, isAuthorized = false, currentUser = null, onProfileUpdated, onClose }) => {
  const [detailBadge, setDetailBadge] = useState<GrantedBadge>(badge);
  const [equipping, setEquipping] = useState(false);
  const [equipFeedback, setEquipFeedback] = useState<string | null>(null);
  const [localEquippedTitle, setLocalEquippedTitle] = useState<string | null | undefined>(
    currentUser?.userTitle
  );

  useEffect(() => {
    setDetailBadge(badge);
    setEquipFeedback(null);
    setLocalEquippedTitle(currentUser?.userTitle);
  }, [badge, currentUser?.userTitle]);

  useEffect(() => {
    if (!badge.id || badge.id <= 0) return;
    let alive = true;
    fetchBadgeDetailById(badge.id)
      .then((fetched) => {
        if (!alive || !fetched) return;
        setDetailBadge((prev) => ({
          ...prev,
          ...fetched,
          longDescription: fetched.longDescription || prev.longDescription,
          description: fetched.description || prev.description,
          grantCount: fetched.grantCount || prev.grantCount,
          allowTitle: fetched.allowTitle ?? prev.allowTitle,
          imageUrl: fetched.imageUrl || prev.imageUrl,
          icon: fetched.icon || prev.icon,
          count: prev.count ?? fetched.count,
          grantedAt: prev.grantedAt || fetched.grantedAt,
          isFirstTimeGrant: prev.isFirstTimeGrant,
          isEarned: prev.isEarned,
        }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [badge.id]);

  const tier = badgeTierMeta(detailBadge.badgeTypeId);
  const descHtml =
    detailBadge.longDescription ||
    detailBadge.description ||
    "由 LINUX DO 社区颁发的荣誉徽章。";
  const canToggleTitle = Boolean(
    isAuthorized && currentUser && detailBadge.allowTitle && detailBadge.isEarned
  );
  const isEquipped =
    Boolean(localEquippedTitle) &&
    localEquippedTitle!.trim() === detailBadge.name.trim();

  const handleToggleTitle = async () => {
    if (!currentUser || equipping) return;
    setEquipping(true);
    setEquipFeedback(null);
    const nextTitle = isEquipped ? "" : detailBadge.name;
    try {
      await updateUserProfileInfo(currentUser.username, { title: nextTitle });
      await refreshCurrentUserSession().catch(() => {});
      setLocalEquippedTitle(nextTitle || null);
      onProfileUpdated?.();
      setEquipFeedback(nextTitle ? `已设为个人头衔「${detailBadge.name}」` : "已取消个人头衔");
    } catch (err: any) {
      setEquipFeedback(err?.message || "设置头衔失败，请稍后重试");
    } finally {
      setEquipping(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
      onClick={onClose}
    >
      <div
        className="w-[380px] max-w-full rounded-2xl p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold"
            style={{
              backgroundColor: `${tier.color}1C`,
              color: tier.color,
            }}
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tier.color }} />
            <span>{tier.label}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Close size={15} />
          </button>
        </div>

        <div className="mt-4 flex flex-col items-center text-center">
          <div
            className="flex h-16 w-16 items-center justify-center rounded-2xl"
            style={{
              backgroundColor: `${tier.color}16`,
              border: `0.5px solid ${tier.color}40`,
            }}
          >
            <OfficialBadgeIcon badge={detailBadge} size={34} />
          </div>

          <h3 className="mt-3 text-[17px] font-bold" style={{ color: "var(--ink-primary)" }}>
            {detailBadge.name}
          </h3>

          <SafeForumExcerptHtml
            html={descHtml}
            className="lindo-cooked lindo-excerpt-html mt-2 text-[13px] leading-relaxed"
            style={{ color: "var(--ink-secondary)" }}
            onLinkClick={(href) => openUrl(href)}
          />

          <div
            className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11.5px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {Boolean(detailBadge.grantCount && detailBadge.grantCount > 0) && (
              <span
                className="rounded-full px-2.5 py-0.5 tabular-nums"
                style={{ backgroundColor: "var(--subtle-surface)" }}
              >
                共 {formatCompactCount(detailBadge.grantCount)} 人获得
              </span>
            )}
            {detailBadge.isFirstTimeGrant && (
              <span
                className="rounded-full px-2.5 py-0.5 font-medium"
                style={{
                  backgroundColor: "var(--active-chip-bg)",
                  color: "var(--brand-gold)",
                }}
              >
                首次于此楼解锁
              </span>
            )}
            {detailBadge.count && detailBadge.count > 1 && (
              <span
                className="rounded-full px-2.5 py-0.5 font-semibold tabular-nums"
                style={{ backgroundColor: "var(--subtle-surface)", color: tier.color }}
              >
                已获 ×{detailBadge.count}
              </span>
            )}
          </div>

          {canToggleTitle && (
            <div className="mt-4 w-full">
              <button
                type="button"
                disabled={equipping}
                onClick={() => void handleToggleTitle()}
                className="w-full rounded-xl py-2 text-[13px] font-semibold cursor-pointer disabled:opacity-55"
                style={
                  isEquipped
                    ? {
                        backgroundColor: "var(--subtle-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-secondary)",
                      }
                    : {
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }
                }
              >
                {equipping ? "保存中..." : isEquipped ? "取消头衔" : "设为个人头衔"}
              </button>
              {equipFeedback && (
                <p className="mt-1.5 text-[11.8px]" style={{ color: "var(--ink-secondary)" }}>
                  {equipFeedback}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 0. 欢迎首屏 (LinDoWelcomeScreen 1:1 对齐) ==================== */
export const WelcomeLoginScreen: React.FC<{
  isDark: boolean;
  isMacos?: boolean;
  showHeader?: boolean;
  statusMessage?: string | null;
  hasSavedAccounts?: boolean;
  onPrimaryWebLogin: () => void;
  onBrowserOneClickAuth: () => void;
  onOpenQrLogin?: () => void;
  onOpenSavedAccounts?: () => void;
  onGuestBrowse?: (saved: boolean) => void;
  networkSettings?: React.ReactNode;
  onToggleDark?: () => void;
}> = ({
  isDark,
  isMacos = false,
  showHeader = true,
  statusMessage,
  hasSavedAccounts = false,
  onPrimaryWebLogin,
  onBrowserOneClickAuth,
  onOpenQrLogin,
  onOpenSavedAccounts,
  onGuestBrowse,
  networkSettings,
  onToggleDark,
}) => {
  const isWaitingBrowserCallback = Boolean(
    statusMessage && statusMessage.includes("浏览器")
  );
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-between select-none"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink-primary)" }}
    >
      {showHeader && (
        <header
          onMouseDown={handleTitlebarMouseDown}
          className={`flex h-12 w-full items-center justify-between ${
            isMacos ? "pl-[80px]" : "pl-5"
          }`}
          style={{ paddingRight: "calc(16px + var(--win-caption-width))" }}
        >
          <div className="flex items-center gap-2">
            <BrandMarkIcon sizePx={28} alt="Lindo" />
            <span className="text-[19px] font-extrabold tracking-tight">
              <span>Lin</span>
              <span style={{ color: "var(--logo-do)" }}>do</span>
            </span>
            <span className="ml-1 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
              真诚 · 友善 · 团结 · 专业
            </span>
          </div>
          {onToggleDark && (
            <button
              type="button"
              onClick={onToggleDark}
              title={isDark ? "切换至浅色模式" : "切换至深色模式"}
              className="lindo-no-drag lindo-interactive flex h-9 w-9 items-center justify-center rounded-full"
              style={{ color: "var(--ink-secondary)" }}
            >
              {isDark ? <LinDoIcons.Sun size={19} /> : <LinDoIcons.Moon size={19} />}
            </button>
          )}
        </header>
      )}

      <div className="flex w-full max-w-[440px] flex-1 flex-col justify-between px-6 py-5">
        <div className="flex flex-1 flex-col items-center justify-center py-4 text-center">
          <MascotIllustration pose="greeting" sizePx={144} alt="零度娘向你挥手" />
          <h1
            className="mt-4 text-[24px] font-semibold tracking-tight"
            style={{ color: "var(--ink-primary)" }}
          >
            登录 Lindo
          </h1>
          {statusMessage && (
            <p className="mt-3 text-[13px] leading-5" style={{ color: "var(--ink-secondary)" }}>
              {statusMessage}
            </p>
          )}
        </div>

        <div className="w-full space-y-2.5">
          <button
            type="button"
            onClick={onPrimaryWebLogin}
            className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl px-5 py-3.5 text-[15px] font-bold transition-opacity hover:opacity-92 cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            <span>使用 Linuxdo 登录</span>
            <LinDoIcons.ArrowRight size={18} />
          </button>

          <button
            type="button"
            onClick={onBrowserOneClickAuth}
            className="lindo-interactive flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl px-5 py-3 text-[14.5px] font-medium"
            style={{
              border: "0.5px solid var(--hairline)",
              color: "var(--ink-primary)",
            }}
          >
            <LinDoIcons.Globe size={17} style={{ color: "var(--ink-secondary)" }} />
            <span>
              {isWaitingBrowserCallback
                ? "重新打开浏览器授权"
                : "系统浏览器授权"}
            </span>
          </button>

          {onOpenQrLogin && (
            <button
              type="button"
              onClick={onOpenQrLogin}
              className="lindo-interactive flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl px-5 py-2.5 text-[14px] font-medium"
              style={{
                border: "0.5px solid var(--hairline)",
                color: "var(--ink-primary)",
              }}
            >
              <LinDoIcons.QrCode size={16} style={{ color: "var(--ink-secondary)" }} />
              <span>二维码 / 口令登录</span>
            </button>
          )}

          {hasSavedAccounts && onOpenSavedAccounts && (
            <button
              type="button"
              onClick={onOpenSavedAccounts}
              className="lindo-interactive flex min-h-[42px] w-full items-center justify-center rounded-xl text-[14px] font-medium"
              style={{ color: "var(--ink-secondary)" }}
            >
              切换账号
            </button>
          )}

          {onGuestBrowse && <GuestWelcome browse={onGuestBrowse} />}
          {networkSettings}

          {showHeader && (
            <div
              className="pt-2 text-center text-[10.5px] tracking-wider"
              style={{ color: "var(--ink-tertiary)" }}
            >
              LINUX DO 第三方客户端
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export type SubLoadErrorState = {
  message: string;
  needsVerify: boolean;
};

export function classifyVerifyRecoveryError(err: unknown, fallbackMessage: string): SubLoadErrorState {
  const message =
    err instanceof Error && err.message.trim()
      ? err.message.trim()
      : typeof (err as any)?.message === "string" && String((err as any).message).trim()
        ? String((err as any).message).trim()
        : fallbackMessage;
  const isSiteErr = err instanceof SiteError;
  const needsVerify =
    Boolean(forumRecoveryAction(message)) ||
    (isSiteErr && (err.isVerification || err.isChallenge429 || err.retryReadAfterVerification)) ||
    shouldOfferManualVerifyEscape({
      message,
      isChallenge429: isSiteErr ? err.isChallenge429 : undefined,
    });
  return { message, needsVerify };
}

export function resolveVerifyRecoveryLabel(err: SubLoadErrorState | null): string | null {
  if (!err) return null;
  return forumRecoveryAction(err.message) ?? (err.needsVerify ? "去验证" : null);
}

/* ==================== 1. 发现页 (CommunityDiscoverScreen 1:1 对齐) ==================== */
type HotPeriod = "daily" | "weekly";
type HotRanking = {
  topics: TopicSummary[];
  loading: boolean;
  error: SubLoadErrorState | null;
  verifiedAt: number | null;
};

// Owned by App for one account. Leaving Discover unmounts its UI, not the two
// rankings or their in-flight requests. No polling or persistent storage.
export function createDiscoverSession() {
  const rankings: Partial<Record<HotPeriod, HotRanking>> = {};
  const listeners = new Set<() => void>();
  function publish(period: HotPeriod, entry: HotRanking) {
    rankings[period] = entry;
    listeners.forEach(listener => listener());
  }
  return {
    period: "daily" as HotPeriod,
    scrollTop: 0,
    expandedParentId: null as number | null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: (period: HotPeriod) => rankings[period],
    async load(period: HotPeriod, verifiedAt: number | null, manual = false) {
      const previous = rankings[period];
      if (previous?.loading) return;
      const verifiedSinceFailure = previous?.error?.needsVerify && verifiedAt && verifiedAt !== previous.verifiedAt;
      if (previous && !manual && !verifiedSinceFailure) return;
      const topics = previous?.topics ?? [];
      publish(period, { topics, loading: true, error: null, verifiedAt });
      try {
        const res = await fetchTopicFeed({ sort: "top", topPeriod: period, background: true });
        publish(period, { topics: res.topics.filter(t => !t.pinned).slice(0, 10), loading: false, error: null, verifiedAt });
      } catch (err) {
        publish(period, { topics, loading: false, error: classifyVerifyRecoveryError(err, "热门话题加载失败，请重试"), verifiedAt });
      }
    },
  };
}

export const DiscoverView: React.FC<{
  session?: ReturnType<typeof createDiscoverSession>;
  readerCollapsed?: boolean;
  winCaptionInset?: boolean;
  onToggleReaderCollapse?: () => void;
  selectedTopicId?: number;
  categories: CategoryMeta[];
  isAuthorized: boolean;
  keepOpenTopics?: boolean;
  sectionOrder?: readonly string[];
  onSelectTopic: (
    topic: TopicSummary,
    resumeFloor?: number | null,
    opts?: { newTab?: boolean }
  ) => void;
  onSelectCategoryInHome: (categoryId: number) => void;
  onSelectTagInHome: (tag: string) => void;
  onOpenGlobalSearch: () => void;
  onOpenPortalUrl: (
    url: string,
    requiresAuth: boolean,
    guestTitle: string,
    guestSubtitle: string
  ) => void;
  lastVerifiedAtMs?: number | null;
  onTriggerVerify?: () => void;
  manualRefreshNonce?: number;
  onRefreshStateChange?: (state: { loading: boolean; failed: boolean }) => void;
}> = ({
  session,
  readerCollapsed = false,
  winCaptionInset = false,
  onToggleReaderCollapse,
  selectedTopicId,
  categories,
  isAuthorized,
  keepOpenTopics = false,
  sectionOrder,
  onSelectTopic,
  onSelectCategoryInHome,
  onSelectTagInHome,
  onOpenGlobalSearch,
  onOpenPortalUrl,
  lastVerifiedAtMs = null,
  onTriggerVerify,
  manualRefreshNonce = 0,
  onRefreshStateChange,
}) => {
  const cache = useMemo(() => session ?? createDiscoverSession(), [session]);
  const [hotPeriod, setHotPeriod] = useState(cache.period);
  const [expandedParentId, setExpandedParentId] = useState(cache.expandedParentId);
  const scroll = useRef<HTMLDivElement>(null);
  const ranking = React.useSyncExternalStore(cache.subscribe, () => cache.read(hotPeriod), () => undefined);
  const hotTopics = ranking?.topics ?? [];
  const loading = ranking?.loading ?? true;
  const hotError = ranking?.error;
  const loadHot = () => void cache.load(hotPeriod, lastVerifiedAtMs, true);

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = cache.scrollTop;
  }, [cache]);
  const lastHandledManualRefreshRef = useRef(manualRefreshNonce);
  useEffect(() => {
    const manual = manualRefreshNonce !== lastHandledManualRefreshRef.current;
    lastHandledManualRefreshRef.current = manualRefreshNonce;
    void cache.load(hotPeriod, lastVerifiedAtMs, manual);
  }, [cache, hotPeriod, lastVerifiedAtMs, manualRefreshNonce, hotError]);

  useEffect(() => {
    onRefreshStateChange?.({ loading, failed: Boolean(hotError) });
  }, [loading, hotError, onRefreshStateChange]);

  const popularTags = [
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
    "福利",
    "抽奖",
  ];

  const ecoPortals = [
    {
      title: "Connect 中心",
      sub: "保级 / 邮箱 / DeepLX",
      url: "https://connect.linux.do/",
      color: "#3B82F6",
      requiresAuth: true,
      guestTitle: "登录后访问 Connect 中心",
      guestSub: "查看信任等级进度、保级指标与专属社区权益",
      icon: <LinDoIcons.ShieldCheck size={19} />,
    },
    {
      title: "全站徽章墙",
      sub: "荣誉徽章与头衔规则",
      url: "https://linux.do/badges",
      color: "#EAB308",
      requiresAuth: false,
      guestTitle: "",
      guestSub: "",
      icon: <LinDoIcons.Trophy size={19} />,
    },
    {
      title: "Credit 积分",
      sub: "积分流转与服务认证",
      url: "https://credit.linux.do/",
      color: "#F59E0B",
      requiresAuth: true,
      guestTitle: "登录后访问 Credit 积分",
      guestSub: "积分流转与服务认证需通过 LINUX DO 账号授权",
      icon: <LinDoIcons.Coins size={19} />,
    },
    {
      title: "CDK 分发",
      sub: "社区福利领取与发布",
      url: "https://cdk.linux.do/",
      color: "#EC4899",
      requiresAuth: true,
      guestTitle: "登录后访问 CDK 分发",
      guestSub: "领取或发布社区福利需登录 LINUX DO 账号",
      icon: <LinDoIcons.Gift size={19} />,
    },
    {
      title: "LD Hub",
      sub: "生态 AI 与聚合中心",
      url: "https://hub.linux.do/",
      color: "#8B5CF6",
      requiresAuth: true,
      guestTitle: "登录后访问 LD Hub",
      guestSub: "访问生态 AI 与聚合中心需登录 LINUX DO 账号",
      icon: <LinDoIcons.Sparkles size={19} />,
    },
    {
      title: "应用广场",
      sub: "微应用与本地收藏",
      url: "https://linux.do/apps",
      color: "#D97706",
      requiresAuth: false,
      guestTitle: "",
      guestSub: "",
      icon: <LinDoIcons.AppsGrid size={19} />,
    },
    {
      title: "社区 Wiki",
      sub: "共建指南与文档库",
      url: "https://wiki.linux.do/",
      color: "#10B981",
      requiresAuth: false,
      guestTitle: "",
      guestSub: "",
      icon: <LinDoIcons.BookOpen size={19} />,
    },
    {
      title: "IDC Flare",
      sub: "官方云与主机生态站",
      url: "https://idcflare.com/",
      color: "#06B6D4",
      requiresAuth: false,
      guestTitle: "",
      guestSub: "",
      icon: <LinDoIcons.CloudServer size={19} />,
    },
    {
      title: "Lottery 抽奖",
      sub: "官方楼层开奖工具",
      url: "https://lottery.linux.do/",
      color: "#F97316",
      requiresAuth: true,
      guestTitle: "登录后访问 Lottery 抽奖",
      guestSub: "使用官方楼层开奖与抽奖工具需登录 LINUX DO 账号",
      icon: <LinDoIcons.AwardBadge size={19} />,
    },
  ];

  const parentCats = useMemo(() => categories.filter((c) => !c.parentId), [categories]);

  return (
    <div
      className="flex h-full w-full flex-col"
      style={{ backgroundColor: "var(--card-surface)" }}
    >
      <header
        onMouseDown={handleTitlebarMouseDown}
        className="lindo-hairline-b lindo-topbar-inset flex h-[50px] shrink-0 items-center justify-between pl-5"
        style={{
          paddingRight: winCaptionInset ? "calc(20px + var(--win-caption-width))" : "20px",
        }}
      >
        <h1
          className="text-[19px] font-bold tracking-tight"
          style={{ color: "var(--ink-primary)" }}
        >
          发现
        </h1>
        <button
          type="button"
          onClick={() => onOpenPortalUrl("https://linux.do/apps", false, "", "")}
          title="应用广场"
          className="lindo-no-drag lindo-interactive ml-auto mr-3 flex h-9 items-center gap-1.5 rounded-md px-1.5 text-[14px] font-medium"
          style={{ color: "var(--ink-primary)" }}
        >
          <LinDoIcons.AppsGrid size={18} />微应用
        </button>
        <button
          type="button"
          onClick={onOpenGlobalSearch}
          title="全站搜索"
          className="lindo-no-drag lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
          style={{ color: "var(--ink-primary)" }}
        >
          <LinDoIcons.Search size={18} />
        </button>
        {onToggleReaderCollapse && (
          <button
            type="button"
            onClick={onToggleReaderCollapse}
            title={readerCollapsed ? "展开右侧阅读栏" : "收起右侧阅读栏"}
            aria-label={readerCollapsed ? "展开右侧阅读栏" : "收起右侧阅读栏"}
            aria-pressed={readerCollapsed}
            className="lindo-no-drag lindo-interactive ml-1 flex h-8 w-8 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <PanelRightToggleIcon collapsed={readerCollapsed} size={16} />
          </button>
        )}
      </header>

      <div ref={scroll} data-discover-scroll="1" className="@container lindo-scroll flex-1 min-h-0"
           onScroll={e => { cache.scrollTop = e.currentTarget.scrollTop; }}>
        <div
          data-discover-container="1"
          className="mx-auto w-full max-w-5xl space-y-6 px-5 py-5 pb-12"
        >
        {(() => {
          const orderedSections = discoverSectionOrder(sectionOrder);
          const sectionNodes: Record<DiscoverSectionId, React.ReactNode> = {
            "hot-topics": (
              /* 1. 热门话题榜（默认置顶第一板块，支持 今日 / 本周 切换） */
              <section key="hot-topics" data-discover-section="hot-topics">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div
                className="flex items-center gap-1.5 text-[13px] font-semibold"
                style={{ color: "var(--ink-secondary)" }}
              >
                <LinDoIcons.Flame size={15} style={{ color: "#F59E0B" }} />
                <span>热门话题</span>
              </div>
              <div className="flex items-center gap-1">
                {([
                  { key: "daily", label: "今日" },
                  { key: "weekly", label: "本周" },
                ] as const).map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={hotPeriod === p.key}
                    onClick={() => { cache.period = p.key; setHotPeriod(p.key); }}
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        hotPeriod === p.key ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                      color:
                        hotPeriod === p.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={loadHot}
              className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
              style={{ color: "var(--ink-tertiary)" }}
              title="刷新热门" disabled={loading}
            >
              <SmoothRefreshIcon spinning={loading} failed={Boolean(hotError)} size={15} />
            </button>
          </div>
          <div
            className="divide-y rounded-2xl overflow-hidden"
            style={{
              backgroundColor: "var(--subtle-surface)",
              border: "0.5px solid var(--hairline)",
            }}
          >
            {loading && !hotTopics.length ? (
              <div className="space-y-3 p-4">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="lindo-shimmer h-5 rounded" />
                ))}
              </div>
            ) : hotError && hotTopics.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                  {hotError.message}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  {resolveVerifyRecoveryLabel(hotError) && onTriggerVerify && (
                    <button
                      type="button"
                      onClick={onTriggerVerify}
                      className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }}
                    >
                      {resolveVerifyRecoveryLabel(hotError)}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={loadHot}
                    className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                    style={
                      resolveVerifyRecoveryLabel(hotError) && onTriggerVerify
                        ? {
                            backgroundColor: "var(--card-surface)",
                            color: "var(--ink-primary)",
                            border: "0.5px solid var(--hairline)",
                          }
                        : {
                            backgroundColor: "var(--publish-btn-bg)",
                            color: "var(--publish-btn-fg)",
                          }
                    }
                  >
                    重试
                  </button>
                </div>
              </div>
            ) : (
              <>
                {hotError && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                    style={{ color: "var(--error-fg)" }}
                  >
                    <span>{hotError.message}</span>
                    <div className="flex items-center gap-2">
                      {resolveVerifyRecoveryLabel(hotError) && onTriggerVerify && (
                        <button
                          type="button"
                          onClick={onTriggerVerify}
                          className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: "var(--publish-btn-bg)",
                            color: "var(--publish-btn-fg)",
                          }}
                        >
                          {resolveVerifyRecoveryLabel(hotError)}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={loadHot}
                        className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        重试
                      </button>
                    </div>
                  </div>
                )}
                {hotTopics.map((t, idx) => (
                  <button
                    key={t.id}
                    type="button"
                    onMouseDown={(e) => {
                      if (e.button === 1 && keepOpenTopics) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        onSelectTopic(t, undefined, { newTab: true });
                      }
                    }}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) {
                        onSelectTopic(t, undefined, { newTab: true });
                      } else {
                        onSelectTopic(t);
                      }
                    }}
                    aria-current={selectedTopicId === t.id || undefined}
                    style={{ backgroundColor: selectedTopicId === t.id ? "var(--active-chip-bg)" : undefined }}
                    className="cursor-pointer flex w-full items-center gap-3 px-4 py-3 text-left"
                  >
                    <span
                      className="w-5 shrink-0 text-center text-[13px] font-extrabold tabular-nums"
                      style={{
                        color: idx < 3 ? "var(--brand-gold)" : "var(--ink-tertiary)",
                      }}
                    >
                      {idx + 1}
                    </span>
                    <span
                      className="min-w-0 flex-1 line-clamp-2 break-words text-[13.8px] font-medium @min-[500px]:line-clamp-1"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      {t.title}
                    </span>
                    <span
                      className="hidden shrink-0 text-[11.5px] tabular-nums @min-[500px]:block"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      {formatCompactCount(t.replyCount)} 回复 · {formatCompactCount(t.views)} 浏览
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
              </section>
            ),
            categories: (
              /* 2. 社区版块 */
              <section key="categories" data-discover-section="categories">
          <div
            className="mb-2.5 text-[13px] font-semibold"
            style={{ color: "var(--ink-secondary)" }}
          >
            社区版块
          </div>
          <div className="grid grid-cols-1 gap-2.5 @min-[480px]:grid-cols-2 @min-[700px]:grid-cols-3">
            {parentCats.map((cat) => {
              const vis = resolveCategoryVisual(cat.name, cat.colorHex);
              const offVis = resolveOfficialCategoryVisual(
                cat.name,
                vis.dotColor,
                undefined,
                cat.readRestricted
              );
              const CatIcon = offVis.Icon;
              const subs = categories.filter((s) => s.parentId === cat.id);
              const isExpanded = expandedParentId === cat.id;
              return (
                <div
                  key={cat.id}
                  className="rounded-xl overflow-hidden"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <div className="flex items-center justify-between px-3.5 py-3">
                    <button
                      type="button"
                      onClick={() => onSelectCategoryInHome(cat.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      <CatIcon size={14} style={{ color: offVis.color }} />
                      <span
                        className="truncate text-[13.8px] font-semibold"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {cat.name}
                      </span>
                      {cat.readRestricted && (
                        <LinDoIcons.FaLock size={11} style={{ color: "var(--ink-tertiary)" }} />
                      )}
                    </button>
                    {subs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          cache.expandedParentId = isExpanded ? null : cat.id;
                          setExpandedParentId(cache.expandedParentId);
                        }}
                        className="lindo-interactive ml-1 inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <span>{subs.length} 子项</span>
                        {isExpanded ? (
                          <LinDoIcons.ChevronUp size={11} />
                        ) : (
                          <LinDoIcons.ChevronDown size={11} />
                        )}
                      </button>
                    )}
                  </div>
                  {isExpanded && subs.length > 0 && (
                    <div
                      className="lindo-hairline-t flex flex-wrap gap-1.5 px-3 py-2"
                      style={{ backgroundColor: "var(--card-surface)" }}
                    >
                      {subs.map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => onSelectCategoryInHome(sub.id)}
                          className="lindo-interactive inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px]"
                          style={{
                            border: "0.5px solid var(--hairline)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {sub.readRestricted && <LinDoIcons.FaLock size={9.5} />}
                          <span>{sub.subLabel || sub.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
              </section>
            ),
            tags: (
              /* 3. 热门标签（1:1 对齐移动端官方矢量标签图标） */
              <section key="tags" data-discover-section="tags">
          <div
            className="mb-2.5 text-[13px] font-semibold"
            style={{ color: "var(--ink-secondary)" }}
          >
            热门标签
          </div>
          <div className="flex flex-wrap gap-2">
            {popularTags.map((tg) => {
              const tVis = resolveOfficialTagVisual(tg);
              const TagIcon = tVis ? tVis.Icon : LinDoIcons.FaTag;
              return (
                <button
                  key={tg}
                  type="button"
                  onClick={() => onSelectTagInHome(tg)}
                  className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.8px] font-medium"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <TagIcon
                    size={12}
                    style={{ color: tVis ? tVis.color : "var(--ink-tertiary)" }}
                  />
                  <span>{tg}</span>
                </button>
              );
            })}
          </div>
              </section>
            ),
            ecosystem: (
              /* 4. 官方生态 */
              <section key="ecosystem" data-discover-section="ecosystem">
          <div
            className="mb-2.5 text-[13px] font-semibold"
            style={{ color: "var(--ink-secondary)" }}
          >
            官方生态
          </div>
          <div className="grid grid-cols-2 gap-2.5 @min-[640px]:grid-cols-4">
            {ecoPortals.map((p) => (
              <button
                key={p.title}
                type="button"
                onClick={() =>
                  onOpenPortalUrl(p.url, p.requiresAuth, p.guestTitle, p.guestSub)
                }
                className="lindo-interactive flex flex-col items-start justify-between rounded-2xl p-3.5 text-left"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="mb-2.5 inline-flex rounded-xl p-2"
                  style={{
                    backgroundColor: `${p.color}1F`,
                    color: p.color,
                  }}
                >
                  {p.icon}
                </span>
                <div>
                  <div className="text-[13.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                    {p.title}
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>
                    {p.sub}
                  </div>
                </div>
              </button>
            ))}
          </div>
              </section>
            ),
          };
          return orderedSections.map((id) => sectionNodes[id]);
        })()}
        </div>
      </div>
    </div>
  );
};

export const PanelRightToggleIcon: React.FC<{ collapsed?: boolean; size?: number }> = ({
  collapsed = false,
  size = 16,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <path
      d={
        collapsed
          ? "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M15 4 V20 M10 15 L7 12 L10 9"
          : "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M15 4 V20 M8 9 L11 12 L8 15"
      }
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/* ==================== 2. 消息中心 (CommunityMessagesScreen 1:1 对齐) ==================== */
export const MessagesView: React.FC<{
  isAuthorized: boolean;
  isDark?: boolean;
  currentUser: UserProfile | null;
  selectedTopicId?: number | null;
  unreadCount?: number;
  pmRefreshNonce?: number;
  notifRefreshNonce?: number;
  tabActivateNonce?: number;
  jumpNonce?: number;
  manualRefreshNonce?: number;
  onRefreshStateChange?: (state: { loading: boolean; failed: boolean }) => void;
  initialComposeRecipient?: string | null;
  onConsumeInitialRecipient?: () => void;
  onOpenNotificationTopic: (
    topicId: number,
    title: string,
    postNumber?: number,
    opts?: { focusFooter?: boolean }
  ) => void;
  onUnreadCleared: () => void;
  onDecrementUnread?: () => void;
  onSyncUnreadCount?: (count: number) => void;
  onInspectUser?: (username: string) => void;
  onInspectBadge?: (badge: GrantedBadge) => void;
  onOpenAuth: () => void;
  chatUnread?: boolean;
  onOpenChat: (id?: number) => void;
  chat?: { list: React.ReactNode; loading?: boolean; failed?: boolean; onRefresh?: () => void; onWeb: () => void; onLeave: () => void };
  onTriggerVerify?: () => void;
  cfAttentionNeeded?: boolean;
  lastVerifiedAtMs?: number | null;
  readerCollapsed?: boolean;
  winCaptionInset?: boolean;
  centeredFeedMaxWidthPx?: number;
  onToggleReaderCollapse?: () => void;
}> = ({
  isAuthorized,
  isDark = true,
  currentUser,
  selectedTopicId,
  unreadCount = 0,
  pmRefreshNonce = 0,
  notifRefreshNonce = 0,
  tabActivateNonce = 0,
  jumpNonce = 0,
  manualRefreshNonce = 0,
  onRefreshStateChange,
  initialComposeRecipient,
  onConsumeInitialRecipient,
  onOpenNotificationTopic,
  onUnreadCleared,
  onDecrementUnread,
  onSyncUnreadCount,
  onInspectUser,
  onInspectBadge,
  onOpenAuth,
  chatUnread,
  onOpenChat,
  chat,
  onTriggerVerify,
  lastVerifiedAtMs = null,
  readerCollapsed = false,
  winCaptionInset = false,
  centeredFeedMaxWidthPx,
  onToggleReaderCollapse,
}) => {
  const [mailTab, setSubTab] = useState<"NOTIFICATIONS" | "PM" | "COMPOSE_PM">("NOTIFICATIONS");
  const subTab = chat ? "CHAT" : mailTab;
  const [catFilter, setCatFilter] = useState<
    "ALL" | "UNREAD" | "REPLY" | "REACTION" | "MENTION" | "SYSTEM"
  >("ALL");
  const [pmBox, setPmBox] = useState<PrivateMailbox>("inbox");

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [nextNotifsUrl, setNextNotifsUrl] = useState<string | null>(null);
  const [hasMoreNotifs, setHasMoreNotifs] = useState(false);
  const [loadingMoreNotifs, setLoadingMoreNotifs] = useState(false);
  const [notifsLoadMoreErr, setNotifsLoadMoreErr] = useState<string | null>(null);
  const [pmList, setPmList] = useState<PrivateMessageSummary[]>([]);
  // Reuse a loaded mailbox only when cancelling a composer opened from that mailbox.
  const pmResume = useRef<{ owner: string; box: PrivateMailbox; nonce: number; top: number } | null>(null);
  const [movingPm, setMovingPm] = useState<number | null>(null);
  const [pmPage, setPmPage] = useState(0);
  const [pmHasMore, setPmHasMore] = useState(false);
  const [loadingMorePms, setLoadingMorePms] = useState(false);
  const [pmLoadMoreErr, setPmLoadMoreErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadErrorChallenge429, setLoadErrorChallenge429] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const loadErrorWaitingVerifyRef = useRef(false);
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs);

  const [pmRecipient, setPmRecipient] = useState("");
  const [pmTitle, setPmTitle] = useState("");
  const [pmBody, setPmBody] = useState("");
  const [pmPreviewMode, setPmPreviewMode] = useState(false);
  const [pmEmojiOpen, setPmEmojiOpen] = useState(false);
  const [pmLinkOpen, setPmLinkOpen] = useState(false);
  const [pmLinkMode, setPmLinkMode] = useState<"TOPIC" | "URL" | "FEATURE">("TOPIC");
  const pmTopicQueryInput = useImeSearchInput("");
  const pmTopicQuery = pmTopicQueryInput.committedValue;
  const [pmTopicHits, setPmTopicHits] = useState<CommunitySearchHit[]>([]);
  const [pmRecentTopics, setPmRecentTopics] = useState<CommunitySearchHit[]>([]);
  const [pmTopicLoading, setPmTopicLoading] = useState(false);
  const [pmLinkUrl, setPmLinkUrl] = useState("");
  const [pmLinkText, setPmLinkText] = useState("");
  const [pmLinkErr, setPmLinkErr] = useState(false);
  const [pmCustomEmojis, setPmCustomEmojis] = useState<CustomEmojiItem[]>([]);
  const [pmPendingExitAction, setPmPendingExitAction] = useState<(() => void) | null>(null);
  const [pmAttempted, setPmAttempted] = useState(false);
  const [pmSending, setPmSending] = useState(false);
  const [pmUploading, setPmUploading] = useState(false);
  const [pmFeedback, setPmFeedback] = useState<string | null>(null);
  const [msgOffscreenDir, setMsgOffscreenDir] = useState<"above" | "below" | null>(null);
  const msgScrollRef = useRef<HTMLDivElement | null>(null);
  const pmTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pmPreviewRef = useRef<HTMLDivElement | null>(null);
  const pmImageInputRef = useRef<HTMLInputElement | null>(null);
  const pmFileInputRef = useRef<HTMLInputElement | null>(null);
  const pmBodyRef = useRef(pmBody);
  pmBodyRef.current = pmBody;
  const pmUploadSeqRef = useRef(0);

  const insertPmTextAtCursor = (text: string) => {
    if (!text) return;
    const el = pmTextareaRef.current;
    const cur = pmBodyRef.current;
    if (!el) {
      const next = `${cur}${text}`;
      pmBodyRef.current = next;
      setPmBody(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
    pmBodyRef.current = next;
    setPmBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + text.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const uploadPmFiles = async (files: PreparedUploadFile[]) => {
    if (files.length === 0) return;
    setPmFeedback(null);
    const entries = files.map((file) => {
      pmUploadSeqRef.current += 1;
      return {
        file,
        placeholder: buildUploadPlaceholder(file.filename, file.isImage, `uploading-${pmUploadSeqRef.current}`),
      };
    });
    const el = pmTextareaRef.current;
    const cur = pmBodyRef.current;
    const start = el ? (el.selectionStart ?? cur.length) : cur.length;
    const end = el ? (el.selectionEnd ?? cur.length) : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const needLeadNl = before.length > 0 && !before.endsWith("\n");
    const block = `${needLeadNl ? "\n" : ""}${entries.map((e) => e.placeholder).join("\n")}\n`;
    const nextWithPh = `${before}${block}${after}`;
    pmBodyRef.current = nextWithPh;
    setPmBody(nextWithPh);

    setPmUploading(true);
    try {
      for (const { file, placeholder } of entries) {
        try {
          const uploaded = await uploadMediaToSite(
            file.filename,
            file.mime || "application/octet-stream",
            file.dataBase64
          );
          const snippet = formatUploadedMarkdown(uploaded, file.isImage);
          setPmBody((prev) => {
            const next = prev.includes(placeholder)
              ? prev.replace(placeholder, snippet)
              : `${prev}\n${snippet}\n`;
            pmBodyRef.current = next;
            return next;
          });
        } catch (err: any) {
          setPmBody((prev) => {
            const next = prev
              .replace(`\n${placeholder}\n`, "\n")
              .replace(`${placeholder}\n`, "")
              .replace(placeholder, "");
            pmBodyRef.current = next;
            return next;
          });
          setPmFeedback(err?.message || "上传失败，请重试");
        } finally {
          if (file.localPreviewUrl) {
            try {
              URL.revokeObjectURL(file.localPreviewUrl);
            } catch {
              // ignore
            }
          }
        }
      }
    } finally {
      setPmUploading(false);
    }
  };

  const pickPmFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || pmUploading || pmSending) return;
    if (input === pmImageInputRef.current && files.some(f => !isImageMimeOrName(f.type, f.name))) {
      setPmFeedback("非图片文件请使用「上传附件」");
      return;
    }
    setPmPreviewMode(false);
    setPmUploading(true);
    try {
      const prepared = await Promise.all(files.map((file, idx) => fileToPreparedUpload(file, idx)));
      await uploadPmFiles(prepared);
    } catch {
      setPmFeedback("无法读取文件，请重新选择");
      setPmUploading(false);
    }
  };

  useEffect(() => {
    if (initialComposeRecipient) {
      setPmRecipient(initialComposeRecipient);
      setSubTab("COMPOSE_PM");
      onConsumeInitialRecipient?.();
    }
  }, [initialComposeRecipient, onConsumeInitialRecipient]);

  const messageListRequest = useRef(0);
  const hasLoadedNotifsOnceRef = useRef(false);
  const silentSyncFailedRef = useRef(false);
  const lastAutoSyncForUnreadRef = useRef<{ unread: number; nonce: number }>({ unread: -1, nonce: -1 });
  const loadNotifications = async (forceRefresh = false, silent = false) => {
    if (!isAuthorized) {
      hasLoadedNotifsOnceRef.current = false;
      silentSyncFailedRef.current = false;
      setItems([]);
      setNextNotifsUrl(null);
      setHasMoreNotifs(false);
      setNotifsLoadMoreErr(null);
      setLoadError(null);
      return;
    }
    const generation = ++messageListRequest.current;
    if (!silent) {
      setLoadingMorePms(false);
      setLoadingMoreNotifs(false);
      setNotifsLoadMoreErr(null);
      setLoading(true);
      setLoadError(null);
      setLoadErrorChallenge429(false);
      setRetryAt(0);
      loadErrorWaitingVerifyRef.current = false;
    }
    try {
      const page = await fetchNotificationsPage(null, forceRefresh);
      if (generation !== messageListRequest.current) return;
      hasLoadedNotifsOnceRef.current = true;
      silentSyncFailedRef.current = false;
      if (silent) {
        setItems((prev) => {
          if (prev.length === 0) return page.items;
          const freshIds = new Set(page.items.map((x) => x.id));
          return [...page.items, ...prev.filter((x) => !freshIds.has(x.id))];
        });
        if (page.nextPageUrl) {
          setNextNotifsUrl((prev) => prev ?? page.nextPageUrl);
          setHasMoreNotifs(true);
        }
      } else {
        setItems(page.items);
        setNextNotifsUrl(page.nextPageUrl);
        setHasMoreNotifs(Boolean(page.nextPageUrl));
      }
      const pageUnread = page.items.filter((x) => !x.read).length;
      if (page.items.length < 60 || pageUnread < page.items.length) {
        onSyncUnreadCount?.(resolveAuthoritativeUnreadCount(page.items, pageUnread, 60));
      }
    } catch (err: any) {
      if (generation !== messageListRequest.current) return;
      if (silent) {
        silentSyncFailedRef.current = true;
      } else {
        loadErrorWaitingVerifyRef.current = err instanceof SiteError && err.retryReadAfterVerification;
        setLoadErrorChallenge429(err instanceof SiteError && err.isChallenge429);
        setRetryAt(serverRetryDeadline(err));
        setLoadError(err?.message || "通知加载失败，请重试");
      }
    } finally {
      if (!silent && generation === messageListRequest.current) setLoading(false);
    }
  };

  const loadMoreNotifications = async () => {
    const cursorUrl = nextNotifsUrl;
    if (!isAuthorized || loadingMoreNotifs || !hasMoreNotifs || !cursorUrl) return;
    const generation = messageListRequest.current;
    setLoadingMoreNotifs(true);
    setNotifsLoadMoreErr(null);
    try {
      const page = await fetchNotificationsPage(cursorUrl, true);
      if (generation !== messageListRequest.current) return;
      const existingIds = new Set(items.map((x) => x.id));
      const newlyAdded = page.items.filter((x) => !existingIds.has(x.id));
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
      });
      const resolvedNext = page.nextPageUrl && page.nextPageUrl !== cursorUrl ? page.nextPageUrl : null;
      setNextNotifsUrl(resolvedNext);
      setHasMoreNotifs(Boolean(resolvedNext) && newlyAdded.length > 0);
    } catch (err: any) {
      if (generation !== messageListRequest.current) return;
      setNotifsLoadMoreErr(err?.message || "加载更早通知失败，请重试");
    } finally {
      if (generation === messageListRequest.current) setLoadingMoreNotifs(false);
    }
  };

  const selectMailbox = (box: PrivateMailbox) => {
    if (box === pmBox) return;
    setPmBox(box);
    setPmActionNotice(null);
    msgScrollRef.current?.scrollTo?.({ top: 0 });
  };

  const loadPms = async (box: PrivateMailbox = pmBox) => {
    if (!isAuthorized || !currentUser?.username) return;
    const generation = ++messageListRequest.current;
    setLoadingMorePms(false);
    setLoadingMoreNotifs(false);
    setLoading(true);
    setLoadError(null);
    setLoadErrorChallenge429(false);
    setRetryAt(0);
    setPmLoadMoreErr(null);
    loadErrorWaitingVerifyRef.current = false;
    try {
      const list = await fetchPrivateMessages(currentUser.username, box, 0);
      if (generation !== messageListRequest.current) return;
      setPmList(list);
      setPmPage(0);
      setPmHasMore(list.length >= 25);
    } catch (err: any) {
      if (generation !== messageListRequest.current) return;
      loadErrorWaitingVerifyRef.current = err instanceof SiteError && err.retryReadAfterVerification;
      setLoadErrorChallenge429(err instanceof SiteError && err.isChallenge429);
      setRetryAt(serverRetryDeadline(err));
      setLoadError(err?.message || "私信加载失败，请重试");
    } finally {
      if (generation === messageListRequest.current) setLoading(false);
    }
  };

  const loadMorePms = async () => {
    if (!isAuthorized || !currentUser?.username || loadingMorePms || !pmHasMore) return;
    const nextPage = pmPage + 1;
    const generation = messageListRequest.current;
    setLoadingMorePms(true);
    setPmLoadMoreErr(null);
    try {
      const more = await fetchPrivateMessages(currentUser.username, pmBox, nextPage);
      if (generation !== messageListRequest.current) return;
      setPmList((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...more.filter((x) => !seen.has(x.id))];
      });
      setPmPage(nextPage);
      setPmHasMore(more.length >= 25);
    } catch (err: any) {
      if (generation !== messageListRequest.current) return;
      setPmLoadMoreErr(err?.message || "加载更多私信失败，请重试");
    } finally {
      if (generation === messageListRequest.current) setLoadingMorePms(false);
    }
  };

  useEffect(() => {
    if (!pmEmojiOpen || pmCustomEmojis.length > 0) return;
    let alive = true;
    fetchSiteCustomEmojis()
      .then((list) => {
        if (alive) setPmCustomEmojis(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [pmEmojiOpen, pmCustomEmojis.length]);

  useEffect(() => {
    if (!pmLinkOpen || pmLinkMode !== "TOPIC") return;
    const q = pmTopicQuery.trim();
    let cancelled = false;
    if (!q) {
      setPmTopicHits([]);
      if (pmRecentTopics.length === 0) {
        setPmTopicLoading(true);
        fetchRecentTopicsForLinkPicker(15)
          .then((list) => {
            if (!cancelled) setPmRecentTopics(list);
          })
          .catch(() => {
            if (!cancelled) setPmRecentTopics([]);
          })
          .finally(() => {
            if (!cancelled) setPmTopicLoading(false);
          });
      }
      return () => {
        cancelled = true;
      };
    }
    if (!isValidSearchQuery(q)) {
      setPmTopicHits([]);
      return;
    }
    const timer = setTimeout(() => {
      setPmTopicLoading(true);
      searchTopicsForLinkPicker(q)
        .then((list) => {
          if (!cancelled) setPmTopicHits(list);
        })
        .catch(() => {
          if (!cancelled) setPmTopicHits([]);
        })
        .finally(() => {
          if (!cancelled) setPmTopicLoading(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pmLinkOpen, pmLinkMode, pmTopicQuery, pmRecentTopics.length]);

  const pmPreviewHtml = useMemo(() => {
    if (!pmPreviewMode || !pmBody.trim()) return "";
    return prepareCookedHtml(renderDiscourseMarkdownPreview(pmBody));
  }, [pmPreviewMode, pmBody]);

  useEffect(() => {
    if (!pmPreviewMode || !pmPreviewHtml) return;
    const cleanupImgs = observeCookedForumImages(pmPreviewRef.current);
    const cleanupRich = observeCookedRichContent(pmPreviewRef.current);
    return () => {
      cleanupImgs();
      cleanupRich();
    };
  }, [pmPreviewMode, pmPreviewHtml]);

  const hasUnsavedPmContent =
    subTab === "COMPOSE_PM" &&
    Boolean(pmRecipient.trim() || pmTitle.trim() || pmBody.trim());

  const guardPmExit = (action: () => void) => {
    if (pmSending || pmUploading) return;
    if (hasUnsavedPmContent) {
      setPmPendingExitAction(() => action);
    } else {
      action();
    }
  };

  const wrapPmSelection = (before: string, after = "", placeholder = "") => {
    const el = pmTextareaRef.current;
    const cur = pmBodyRef.current;
    if (!el) {
      const next = `${cur}${before}${placeholder}${after}`;
      pmBodyRef.current = next;
      setPmBody(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const selected = cur.slice(start, end) || placeholder;
    const next = `${cur.slice(0, start)}${before}${selected}${after}${cur.slice(end)}`;
    pmBodyRef.current = next;
    setPmBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + before.length + selected.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const [pmActionNotice, setPmActionNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!pmActionNotice) return;
    const timer = setTimeout(() => setPmActionNotice(null), 2200);
    return () => clearTimeout(timer);
  }, [pmActionNotice]);

  const messageRecoveryAction = forumRecoveryAction(loadError);
  const msgWait = useServerWait(loadError ? retryAt : 0);
  const showMessageVerifyEscape =
    Boolean(onTriggerVerify) &&
    shouldOfferManualVerifyEscape({
      message: loadError,
      isChallenge429: loadErrorChallenge429,
      retrySecs: msgWait.seconds,
      retryAt,
    });

  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (!loadErrorWaitingVerifyRef.current || loading) return;
    loadErrorWaitingVerifyRef.current = false;
    if (subTab === "PM") void loadPms(pmBox);
    else if (subTab === "NOTIFICATIONS") void loadNotifications(true);
  }, [lastVerifiedAtMs, loading, subTab, pmBox]);

  const lastHandledNotifNonceRef = useRef(notifRefreshNonce);
  const unreadCountLatestRef = useRef(unreadCount);
  unreadCountLatestRef.current = unreadCount;
  const visibleUnreadCount = useMemo(
    () => items.reduce((acc, item) => acc + (item.read ? 0 : 1), 0),
    [items]
  );

  useEffect(() => {
    if (subTab === "COMPOSE_PM" && isAuthorized) return;
    const resume = pmResume.current;
    pmResume.current = null;
    if (subTab === "PM") {
      if (isAuthorized && resume && resume.owner === currentUser?.username &&
          resume.box === pmBox && resume.nonce === pmRefreshNonce) {
        msgScrollRef.current?.scrollTo?.({ top: resume.top });
        return;
      }
      void loadPms(pmBox);
    } else if (subTab === "NOTIFICATIONS") {
      const pendingNonce = notifRefreshNonce !== lastHandledNotifNonceRef.current;
      if (pendingNonce) lastHandledNotifNonceRef.current = notifRefreshNonce;
      const cachedUnread = getShortCachedUnreadCount();
      const cacheMissingUnread =
        unreadCountLatestRef.current > 0 &&
        (cachedUnread === null || cachedUnread < unreadCountLatestRef.current);
      const shouldForceFresh = pendingNonce || cacheMissingUnread;
      if (shouldForceFresh) {
        lastAutoSyncForUnreadRef.current = {
          unread: unreadCountLatestRef.current,
          nonce: notifRefreshNonce,
        };
      }
      void loadNotifications(shouldForceFresh);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, subTab, pmBox, currentUser?.username, pmRefreshNonce]);

  useEffect(() => {
    if (notifRefreshNonce === lastHandledNotifNonceRef.current) return;
    if (!isAuthorized || subTab !== "NOTIFICATIONS") return;
    lastHandledNotifNonceRef.current = notifRefreshNonce;
    lastAutoSyncForUnreadRef.current = { unread: unreadCountLatestRef.current, nonce: notifRefreshNonce };
    void loadNotifications(true, hasLoadedNotifsOnceRef.current && items.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifRefreshNonce, isAuthorized, subTab]);

  // Self-heal when global unread badge exceeds visible unread items (e.g. boot session sync,
  // same-count 1->1 replacement, or unread arriving while MessagesView stayed mounted).
  useEffect(() => {
    if (!isAuthorized || subTab !== "NOTIFICATIONS" || loading || loadError) return;
    if (!hasLoadedNotifsOnceRef.current) return;
    if (unreadCount <= visibleUnreadCount) return;
    const last = lastAutoSyncForUnreadRef.current;
    if (last.unread === unreadCount && last.nonce === notifRefreshNonce) return;
    lastAutoSyncForUnreadRef.current = { unread: unreadCount, nonce: notifRefreshNonce };
    invalidateNotificationShortCache();
    void loadNotifications(true, items.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, subTab, loading, loadError, unreadCount, visibleUnreadCount, notifRefreshNonce]);

  const lastHandledTabActivateRef = useRef(tabActivateNonce);
  useEffect(() => {
    if (tabActivateNonce === lastHandledTabActivateRef.current) return;
    lastHandledTabActivateRef.current = tabActivateNonce;
    if (!isAuthorized || subTab !== "NOTIFICATIONS" || loading) return;
    if (unreadCount > visibleUnreadCount || silentSyncFailedRef.current) {
      lastAutoSyncForUnreadRef.current = { unread: unreadCount, nonce: notifRefreshNonce };
      silentSyncFailedRef.current = false;
      invalidateNotificationShortCache();
      void loadNotifications(true, items.length > 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabActivateNonce, isAuthorized, subTab, loading, unreadCount, visibleUnreadCount, notifRefreshNonce]);

  const lastHandledManualRefreshRef = useRef(manualRefreshNonce);
  useEffect(() => {
    if (manualRefreshNonce === lastHandledManualRefreshRef.current) return;
    lastHandledManualRefreshRef.current = manualRefreshNonce;
    if (!isAuthorized) return;
    if (subTab === "PM") {
      void loadPms(pmBox);
    } else if (subTab === "NOTIFICATIONS") {
      void loadNotifications(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualRefreshNonce, isAuthorized, subTab, pmBox]);

  useEffect(() => {
    onRefreshStateChange?.({ loading, failed: Boolean(loadError) });
  }, [loading, loadError, onRefreshStateChange]);

  const filteredItems = items.filter((n) => {
    if (catFilter === "ALL") return true;
    if (catFilter === "UNREAD") return !n.read;
    return classifyNotificationCategory(n) === catFilter;
  });

  const [scrolled, setScrolled] = useState(false);
  const unreadIndex = subTab === "PM"
    ? pmList.findIndex((pm) => pm.unseen || pm.unreadPosts > 0)
    : filteredItems.findIndex((n) => !n.read);
  const jumpToLatest = useCallback(() => {
    const root = msgScrollRef.current;
    if (!root) return;
    const unread = root.querySelector<HTMLElement>("[data-msg-latest-unread]");
    // Only scroll this pane. The adjacent reader and any draft keep their positions.
    root.scrollTop = unread
      ? Math.max(0, root.scrollTop + unread.getBoundingClientRect().top - root.getBoundingClientRect().top)
      : 0;
  }, []);
  const lastJump = useRef(jumpNonce);
  const pendingJump = useRef<string | null>(null);
  useLayoutEffect(() => {
    const list = [subTab, catFilter, pmBox, currentUser?.username].join("/");
    if (lastJump.current !== jumpNonce) {
      lastJump.current = jumpNonce;
      pendingJump.current = list;
    }
    if (pendingJump.current !== list || !isAuthorized || subTab === "COMPOSE_PM" || subTab === "CHAT" || loadError) {
      pendingJump.current = null;
    } else if (!loading) {
      pendingJump.current = null;
      jumpToLatest();
    }
  }, [jumpNonce, isAuthorized, subTab, catFilter, pmBox, currentUser?.username, loading, loadError, jumpToLatest]);

  const msgSelectedInList =
    selectedTopicId !== null &&
    subTab !== "COMPOSE_PM" && subTab !== "CHAT" &&
    (subTab === "PM"
      ? pmList.some((pm) => pm.id === selectedTopicId)
      : filteredItems.some((n) => n.topicId === selectedTopicId));

  useEffect(() => {
    const root = msgScrollRef.current;
    if (!root || !selectedTopicId || !msgSelectedInList || loading) {
      setMsgOffscreenDir(null);
      return;
    }
    const targetEl = root.querySelector<HTMLElement>(`[data-msg-topic-id="${selectedTopicId}"]`);
    if (!targetEl) {
      setMsgOffscreenDir(null);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting) {
          setMsgOffscreenDir(null);
        } else {
          const rootTop = entry.rootBounds?.top ?? root.getBoundingClientRect().top;
          setMsgOffscreenDir(entry.boundingClientRect.top < rootTop ? "above" : "below");
        }
      },
      { root, threshold: 0.15 }
    );
    observer.observe(targetEl);
    return () => observer.disconnect();
  }, [selectedTopicId, msgSelectedInList, loading, subTab, catFilter, pmBox, pmList.length, filteredItems.length]);

  const centeredTrackStyle = centeredFeedMaxWidthPx
    ? { maxWidth: `${centeredFeedMaxWidthPx}px` }
    : undefined;

  return (
    <div
      data-reader-collapsed={readerCollapsed ? "true" : "false"}
      className="lindo-pane-divider-r relative flex h-full w-full flex-col"
      style={{
        backgroundColor: "var(--feed-surface)",
        ...(centeredFeedMaxWidthPx ? { ["--centered-track-max" as string]: `${centeredFeedMaxWidthPx}px` } : {}),
      }}
    >
      <div
        onMouseDown={handleTitlebarMouseDown}
        className="lindo-hairline-b shrink-0"
      >
        <div className="lindo-feed-centered-track px-4 pt-3 pb-0" style={centeredTrackStyle}>
        <div
          className={`lindo-feed-topbar-row flex h-9 items-center justify-between${
            winCaptionInset ? " lindo-win-top-edge" : ""
          }`}
        >
          <h2
            className="text-[19px] font-bold tracking-tight"
            style={{ color: "var(--ink-primary)" }}
          >
            {isAuthorized && subTab === "PM" && pmBox === "archive" ? "已归档" : "消息"}
          </h2>
          {isAuthorized && subTab !== "COMPOSE_PM" && subTab !== "CHAT" && !loading && !loadError && (scrolled || unreadIndex > 0) && (
            <button
              type="button"
              onClick={jumpToLatest}
              className="lindo-no-drag lindo-interactive ml-2 mr-auto whitespace-nowrap rounded-lg px-2 py-1 text-[12px]"
              style={{ color: "var(--ink-secondary)" }}
            >
              {unreadIndex >= 0 ? "最新未读" : "回到顶部"}
            </button>
          )}
          <div className="lindo-no-drag flex items-center gap-1">
            {!isAuthorized ? (
              <button
                type="button"
                onClick={onOpenAuth}
                className="lindo-interactive rounded-lg px-2.5 py-1 text-[13.5px] font-semibold"
                style={{ color: "var(--active-chip-text)" }}
              >
                登录
              </button>
            ) : chat ? (
              <>
                <button
                  type="button"
                  onClick={chat.onWeb}
                  className="lindo-interactive flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  网页版聊天<LinDoIcons.ExternalLink size={14} />
                </button>
                {chat.onRefresh && (
                  <button
                    type="button"
                    onClick={chat.onRefresh}
                    title="刷新聊天"
                    aria-label="刷新聊天"
                    className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <SmoothRefreshIcon spinning={Boolean(chat.loading)} failed={Boolean(chat.failed)} size={15} />
                  </button>
                )}
              </>
            ) : subTab === "NOTIFICATIONS" ? (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await markAllNotificationsRead();
                      setItems((prev) => prev.map((x) => ({ ...x, read: true })));
                      onUnreadCleared();
                    } catch (err) {
                      setPmActionNotice(err instanceof Error ? err.message : "未能将通知标为已读");
                    }
                  }}
                  title="全部标为已读"
                  className="lindo-interactive flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <LinDoIcons.Check size={14} />
                  <span>全部标为已读</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    markManualRetryIntent();
                    void loadNotifications(true);
                  }}
                  title="刷新通知"
                  className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <SmoothRefreshIcon spinning={loading} failed={Boolean(loadError)} size={15} />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const switchSub = () => {
                    setPmAttempted(false);
                    setPmFeedback(null);
                    setPmPreviewMode(false);
                    setPmEmojiOpen(false);
                    if (subTab === "PM" && currentUser?.username && !loading && !loadError) {
                      pmResume.current = {
                        owner: currentUser.username, box: pmBox, nonce: pmRefreshNonce,
                        top: msgScrollRef.current?.scrollTop ?? 0,
                      };
                    }
                    setSubTab(subTab === "COMPOSE_PM" ? "PM" : "COMPOSE_PM");
                  };
                  if (subTab === "COMPOSE_PM") guardPmExit(switchSub);
                  else switchSub();
                }}
                title={subTab === "COMPOSE_PM" ? "返回私信箱" : "写私信"}
                aria-label={subTab === "COMPOSE_PM" ? "返回私信箱" : "写私信"}
                className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
                style={{ color: "var(--active-chip-text)" }}
              >
                {subTab === "COMPOSE_PM" ? <LinDoIcons.ArrowLeft size={19} /> : <LinDoIcons.Edit size={18} />}
              </button>
            )}
            {onToggleReaderCollapse && (() => {
              const isNonMacPlatform =
                (typeof document !== "undefined" &&
                  (document.documentElement.dataset.platform === "windows" ||
                    document.documentElement.dataset.platform === "linux")) ||
                (typeof document !== "undefined" &&
                  document.documentElement.dataset.platform !== "macos" &&
                  typeof navigator !== "undefined" &&
                  `${navigator.platform || ""} ${navigator.userAgent || ""}`
                    .toLowerCase()
                    .match(/win|linux/) !== null);
              const modKey = isNonMacPlatform ? "Ctrl+" : "⌘";
              return (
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
              );
            })()}
          </div>
        </div>

        {isAuthorized && (
          <div className="lindo-no-drag mt-2 flex select-none items-center gap-5 text-[13.5px]">
            {([
              { key: "NOTIFICATIONS", label: "通知" },
              { key: "PM", label: "私信" },
              { key: "CHAT", label: "聊天" },
            ] as const).map((t) => {
              const active =
                t.key === "PM" ? subTab === "PM" || subTab === "COMPOSE_PM" : subTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const go = () => {
                      if (t.key === "CHAT") onOpenChat();
                      else {
                        chat?.onLeave();
                        setSubTab(t.key);
                      }
                    };
                    if (subTab === "COMPOSE_PM") guardPmExit(go);
                    else go();
                  }}
                  className="relative pb-2 transition-colors cursor-pointer"
                  style={{
                    color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  <span className="lindo-tab-label" data-label={t.label}>
                    <span>{t.label}</span>
                  </span>
                  {t.key === "CHAT" && chatUnread && <span role="img" aria-label="有未读聊天" className="absolute -right-2.5 top-0 h-2 w-2 rounded-full bg-red-500" />}
                  {active && (
                    <span
                      className="absolute inset-x-0.5 bottom-0 h-[2.5px] rounded-full"
                      style={{ backgroundColor: "var(--tab-indicator)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
        </div>
      </div>

      {/* 通知筛选胶囊条：no-scrollbar 彻底消灭水平黑色滚动槽！ */}
      {isAuthorized && subTab === "NOTIFICATIONS" && (
        <div className="lindo-hairline-b shrink-0">
        <div className="lindo-feed-centered-track no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3.5 py-2" style={centeredTrackStyle}>
          {[
            { key: "ALL", label: "全部" },
            { key: "UNREAD", label: "未读" },
            { key: "REPLY", label: "回复" },
            { key: "REACTION", label: "表态" },
            { key: "MENTION", label: "提及" },
            { key: "SYSTEM", label: "系统" },
          ].map((f) => {
            const selected = catFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setCatFilter(f.key as any);
                  if (
                    f.key === "UNREAD" &&
                    isAuthorized &&
                    !loading &&
                    (unreadCount > visibleUnreadCount || silentSyncFailedRef.current)
                  ) {
                    lastAutoSyncForUnreadRef.current = { unread: unreadCount, nonce: notifRefreshNonce };
                    silentSyncFailedRef.current = false;
                    invalidateNotificationShortCache();
                    void loadNotifications(true, items.length > 0);
                  }
                }}
                className="shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: selected ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                  color: selected ? "var(--active-chip-text)" : "var(--ink-secondary)",
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        </div>
      )}

      {/* 私信箱切换 */}
      {isAuthorized && subTab === "PM" && (
        <div className="lindo-hairline-b shrink-0">
          <div className="lindo-feed-centered-track flex items-center gap-2 px-3.5 py-1.5" style={centeredTrackStyle}>
            <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
              {([
                { key: "inbox", label: "收件箱" },
                { key: "sent", label: "已发送" },
                { key: "new", label: "新消息" },
                { key: "unread", label: "未读" },
              ] as const).map((b) => {
                const selected = pmBox === b.key;
                return (
                  <button
                    key={b.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectMailbox(b.key)}
                    className="shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor: selected ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                      color: selected ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    }}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-label="已归档"
              title="已归档"
              aria-pressed={pmBox === "archive"}
              onClick={() => selectMailbox("archive")}
              className="lindo-interactive flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
              style={{
                backgroundColor: pmBox === "archive" ? "var(--active-chip-bg)" : undefined,
                color: pmBox === "archive" ? "var(--active-chip-text)" : "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.Archive size={18} />
            </button>
          </div>
        </div>
      )}

      {!isAuthorized ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div
            className="mb-3 flex h-11 w-11 items-center justify-center rounded-full"
            style={{ backgroundColor: "var(--subtle-surface)", color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Lock size={20} />
          </div>
          <p className="text-[13.5px]" style={{ color: "var(--ink-secondary)" }}>
            登录后查看社区通知与站内私信
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="mt-3.5 rounded-full px-5 py-1.5 text-[13px] font-semibold cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            去登录
          </button>
        </div>
      ) : chat ? chat.list : (
        <div
          ref={msgScrollRef}
          className="lindo-scroll flex-1 min-h-0"
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        >
          <div className="lindo-feed-centered-track" style={centeredTrackStyle}>
          {subTab === "COMPOSE_PM" ? (
            <div className="space-y-3 p-4">
              <div className="text-[14.5px] font-bold" style={{ color: "var(--ink-primary)" }}>
                站内私信
              </div>
              <div
                className="flex items-center gap-2 py-2"
                style={{
                  borderBottom:
                    pmAttempted && !pmRecipient.trim()
                      ? "0.5px solid var(--error-border)"
                      : "0.5px solid var(--hairline)",
                }}
              >
                <input
                  type="text"
                  value={pmRecipient}
                  onChange={(e) => setPmRecipient(e.target.value)}
                  placeholder="接收人（用户名，多人用逗号分隔）"
                  className="flex-1 bg-transparent text-[13.5px] outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
                {pmAttempted && !pmRecipient.trim() && (
                  <span className="text-[11.5px] font-medium" style={{ color: "var(--error-fg)" }}>
                    必填
                  </span>
                )}
              </div>

              <div
                className="flex items-center gap-2 py-2"
                style={{
                  borderBottom:
                    pmAttempted && !pmTitle.trim()
                      ? "0.5px solid var(--error-border)"
                      : "0.5px solid var(--hairline)",
                }}
              >
                <input
                  type="text"
                  value={pmTitle}
                  onChange={(e) => setPmTitle(e.target.value)}
                  placeholder="私信主题"
                  className="flex-1 bg-transparent text-[14px] font-semibold outline-none"
                  style={{ color: "var(--ink-primary)" }}
                />
                {pmAttempted && !pmTitle.trim() && (
                  <span className="text-[11.5px] font-medium" style={{ color: "var(--error-fg)" }}>
                    必填
                  </span>
                )}
              </div>

              {/* PM Markdown 工具栏 + 表情选择 + 编辑/预览切换 (`P1-7`) */}
              <div className="flex min-w-0 flex-col">
                <div role="group" aria-label="插入内容" className="lindo-composer-tools no-scrollbar">
                  <input ref={pmImageInputRef} aria-label="选择图片文件" type="file" className="hidden"
                    accept="image/*,.heic,.heif" multiple onChange={pickPmFiles} />
                  <input ref={pmFileInputRef} aria-label="选择附件文件" type="file" className="hidden"
                    multiple onChange={pickPmFiles} />
                  <button type="button" title="上传图片" aria-label="上传图片" disabled={pmSending || pmUploading}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-full"
                    style={{ color: "var(--ink-secondary)" }} onClick={() => pmImageInputRef.current?.click()}>
                    <LinDoIcons.Image size={17} />
                  </button>
                  <button type="button" title="上传附件" aria-label="上传附件" disabled={pmSending || pmUploading}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-full"
                    style={{ color: "var(--ink-secondary)" }} onClick={() => pmFileInputRef.current?.click()}>
                    <LinDoIcons.FileUpload size={17} />
                  </button>
                  <button
                    type="button"
                    title="插入表情"
                    onClick={() => setPmEmojiOpen((v) => !v)}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{
                      color: pmEmojiOpen ? "var(--brand-gold)" : "var(--ink-secondary)",
                    }}
                  >
                    <LinDoIcons.Smile size={17} />
                  </button>
                  <button
                    type="button"
                    title="引用社区帖子或插入链接"
                    onClick={() => {
                      setPmPreviewMode(false);
                      setPmEmojiOpen(false);
                      if (pmLinkOpen && pmLinkMode !== "FEATURE") {
                        setPmLinkOpen(false);
                      } else {
                        setPmLinkMode("TOPIC");
                        setPmLinkOpen(true);
                      }
                    }}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{ color: pmLinkOpen && pmLinkMode !== "FEATURE" ? "var(--brand-gold)" : "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Link size={17} />
                  </button>
                  <button type="button" title="插入功能链接" aria-label="插入功能链接"
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{color:pmLinkOpen && pmLinkMode==="FEATURE"?"var(--brand-gold)":"var(--ink-secondary)"}}
                    onClick={() => {
                      setPmPreviewMode(false);
                      setPmEmojiOpen(false);
                      setPmLinkOpen(!pmLinkOpen || pmLinkMode !== "FEATURE");
                      setPmLinkMode("FEATURE");
                    }}>
                    <LinDoIcons.AppsGrid size={17}/>
                  </button>
                </div>
                <div role="group" aria-label="设置格式" className="lindo-composer-tools no-scrollbar">
                  <button
                    type="button"
                    title="粗体"
                    onClick={() => {
                      setPmPreviewMode(false);
                      wrapPmSelection("**", "**", "粗体文字");
                    }}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Bold size={17} />
                  </button>
                  <button
                    type="button"
                    title="斜体"
                    onClick={() => {
                      setPmPreviewMode(false);
                      wrapPmSelection("*", "*", "斜体文字");
                    }}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Italic size={17} />
                  </button>
                  <button
                    type="button"
                    title="引用"
                    onClick={() => {
                      setPmPreviewMode(false);
                      wrapPmSelection("\n> ", "", "引用内容");
                    }}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Quote size={17} />
                  </button>
                  <button
                    type="button"
                    title="代码"
                    onClick={() => {
                      setPmPreviewMode(false);
                      wrapPmSelection("`", "`", "代码");
                    }}
                    className="lindo-interactive flex h-9 w-9 items-center justify-center rounded-md"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Code size={17} />
                  </button>

                  <div
                    className="flex shrink-0 items-center rounded-md p-0.5 text-[11.5px]"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setPmPreviewMode(false)}
                      className="rounded px-2 py-0.5 font-medium cursor-pointer"
                      style={{
                        backgroundColor: !pmPreviewMode ? "var(--card-surface)" : "transparent",
                        color: !pmPreviewMode ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => setPmPreviewMode(true)}
                      className="rounded px-2 py-0.5 font-medium cursor-pointer"
                      style={{
                        backgroundColor: pmPreviewMode ? "var(--card-surface)" : "transparent",
                        color: pmPreviewMode ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      }}
                    >
                      预览
                    </button>
                  </div>
                </div>
              </div>

              {pmLinkOpen && pmLinkMode === "FEATURE" && <FeaturePicker
                selected={() => {
                  const field = pmTextareaRef.current;
                  return field ? field.value.slice(field.selectionStart,field.selectionEnd) : "";
                }}
                select={text => { insertPmTextAtCursor(text); setPmLinkOpen(false); }}
              />}
              {pmLinkOpen && pmLinkMode !== "FEATURE" && (
                <div
                  className="space-y-2 rounded-xl p-2.5"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <div role="tablist" aria-label="私信链接模式" className="flex items-center gap-1.5 text-[11.5px]">
                    {[
                      { key: "TOPIC", label: "引用社区帖子" },
                      { key: "URL", label: "外部链接" },
                    ].map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        role="tab"
                        aria-selected={pmLinkMode === m.key}
                        onClick={() => setPmLinkMode(m.key as "TOPIC" | "URL")}
                        className="rounded-full px-2.5 py-0.5 font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            pmLinkMode === m.key ? "var(--active-chip-bg)" : "var(--card-surface)",
                          color:
                            pmLinkMode === m.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {pmLinkMode === "TOPIC" ? (
                    (() => {
                      const q = pmTopicQuery.trim();
                      const list = q ? pmTopicHits : pmRecentTopics;
                      return (
                        <div className="space-y-1.5">
                          <input
                            type="text"
                            autoFocus
                            {...pmTopicQueryInput.inputProps}
                            placeholder="搜索要引用的社区帖子（支持单字中文）..."
                            className="h-7 w-full rounded-lg px-2.5 text-[12px] outline-none"
                            style={{
                              backgroundColor: "var(--card-surface)",
                              border: "0.5px solid var(--hairline)",
                              color: "var(--ink-primary)",
                            }}
                          />
                          {pmTopicLoading ? (
                            <div className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                              {q ? "正在检索话题..." : "正在加载近期社区话题..."}
                            </div>
                          ) : list.length > 0 ? (
                            <div
                              className="max-h-[130px] overflow-y-auto rounded-lg divide-y lindo-scroll"
                              style={{
                                backgroundColor: "var(--card-surface)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              {list.map((hit) => (
                                <button
                                  key={hit.id}
                                  type="button"
                                  onClick={() => {
                                    const url =
                                      hit.postNumber > 1
                                        ? `https://linux.do/t/topic/${hit.topicId}/${hit.postNumber}`
                                        : `https://linux.do/t/topic/${hit.topicId}`;
                                    insertPmTextAtCursor(`[${hit.title}](${url}) `);
                                    pmTopicQueryInput.setDirect("");
                                    setPmLinkOpen(false);
                                  }}
                                  className="lindo-interactive flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[12px]"
                                >
                                  <span className="truncate font-medium" style={{ color: "var(--ink-primary)" }}>
                                    {hit.title}
                                  </span>
                                  <span className="shrink-0 text-[10.8px]" style={{ color: "var(--ink-tertiary)" }}>
                                    @{hit.username}
                                  </span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={pmLinkUrl}
                        onChange={(e) => {
                          setPmLinkUrl(e.target.value);
                          setPmLinkErr(false);
                        }}
                        placeholder="https://..."
                        className="h-7 flex-1 min-w-[140px] rounded-lg px-2 text-[12px] outline-none"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          border: pmLinkErr
                            ? "0.5px solid var(--error-border)"
                            : "0.5px solid var(--hairline)",
                          color: "var(--ink-primary)",
                        }}
                      />
                      <input
                        type="text"
                        value={pmLinkText}
                        onChange={(e) => setPmLinkText(e.target.value)}
                        placeholder="显示文本（选填）"
                        className="h-7 w-28 rounded-lg px-2 text-[12px] outline-none"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          border: "0.5px solid var(--hairline)",
                          color: "var(--ink-primary)",
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const addr = pmLinkUrl.trim();
                          const normalized =
                            addr && !/^https?:\/\//i.test(addr) ? `https://${addr}` : addr;
                          try {
                            const u = new URL(normalized);
                            if (!u.hostname) throw new Error("invalid");
                            const label = pmLinkText.trim() || normalized;
                            insertPmTextAtCursor(`[${label}](<${normalized}>) `);
                            setPmLinkUrl("");
                            setPmLinkText("");
                            setPmLinkOpen(false);
                          } catch {
                            setPmLinkErr(true);
                          }
                        }}
                        className="rounded-lg px-2.5 py-1 text-[11.8px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        插入链接
                      </button>
                    </div>
                  )}
                </div>
              )}

              {pmEmojiOpen && (
                <div
                  className="space-y-1.5 rounded-xl p-2"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <div className="flex flex-wrap gap-0.5">
                    {["😀", "😂", "👍", "🙏", "🎉", "🔥", "❤️", "🚀", "🤔", "🫡", "🤝", "✨"].map(
                      (em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => {
                            setPmPreviewMode(false);
                            insertPmTextAtCursor(em);
                          }}
                          className="lindo-interactive rounded p-1 text-[15px] cursor-pointer"
                        >
                          {em}
                        </button>
                      )
                    )}
                  </div>
                  {pmCustomEmojis.length > 0 && (
                    <div
                      className="flex flex-wrap gap-1 pt-1"
                      style={{ borderTop: "0.5px solid var(--hairline)" }}
                    >
                      {pmCustomEmojis.slice(0, 16).map((ce) => (
                        <button
                          key={ce.name}
                          type="button"
                          title={`:${ce.name}:`}
                          onClick={() => {
                            setPmPreviewMode(false);
                            insertPmTextAtCursor(` :${ce.name}: `);
                          }}
                          className="lindo-interactive inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
                          style={{
                            backgroundColor: "var(--card-surface)",
                            border: "0.5px solid var(--hairline)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <img src={ce.url} alt={`:${ce.name}:`} className="h-3.5 w-3.5 object-contain" />
                          <span>:{ce.name}:</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="relative">
                {pmPreviewMode ? (
                  <div
                    ref={pmPreviewRef}
                    className="lindo-cooked min-h-[144px] rounded-xl p-3 text-[13.5px] leading-relaxed"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                    dangerouslySetInnerHTML={{
                      __html: pmPreviewHtml || '<p style="opacity:0.55">暂无私信内容可预览</p>',
                    }}
                  />
                ) : (
                  <textarea
                    ref={pmTextareaRef}
                    value={pmBody}
                    onChange={(e) => setPmBody(e.target.value)}
                    onPaste={(e) => {
                      const field = e.currentTarget;
                      const markup = pastedFeature(e.clipboardData.getData("text/plain"), field.value.slice(0,field.selectionStart),
                        field.value.slice(field.selectionEnd), field.value.slice(field.selectionStart,field.selectionEnd));
                      if (markup && !e.clipboardData.files.length) {
                        e.preventDefault();
                        insertPmTextAtCursor(markup);
                        return;
                      }
                      handleComposerTextareaPaste(e, {
                        textarea: pmTextareaRef.current,
                        value: pmBodyRef.current,
                        onUploadFiles: (files) => {
                          void uploadPmFiles(files);
                        },
                        onInsertText: insertPmTextAtCursor,
                      });
                    }}
                    placeholder="写下私信内容（支持 Markdown 与直接粘贴图片）..."
                    rows={6}
                    className="w-full rounded-xl bg-transparent p-3 text-[13.5px] outline-none resize-none"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      border:
                        pmAttempted && !pmBody.trim()
                          ? "0.5px solid var(--error-border)"
                          : "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                  />
                )}
              </div>

              {pmFeedback && (
                <p className="text-[12.5px]" style={{ color: "var(--error-fg)" }}>
                  {pmFeedback}
                </p>
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={pmSending || pmUploading}
                  onClick={async () => {
                    if (!pmRecipient.trim() || !pmTitle.trim() || !pmBody.trim()) {
                      setPmAttempted(true);
                      return;
                    }
                    setPmSending(true);
                    setPmFeedback(null);
                    try {
                      const tid = await sendPrivateMessage({
                        recipients: pmRecipient,
                        title: pmTitle,
                        raw: pmBody,
                      });
                      setPmRecipient("");
                      setPmTitle("");
                      setPmBody("");
                      pmResume.current = null;
                      setSubTab("PM");
                      if (tid > 0) onOpenNotificationTopic(tid, pmTitle, 1);
                      else setPmActionNotice("私信已提交审核");
                    } catch (err: any) {
                      setPmFeedback(err?.message || "发送失败，内容已保留");
                    } finally {
                      setPmSending(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-[13px] font-bold cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  <LinDoIcons.Send size={15} />
                  <span>{pmSending ? "发送中..." : "发送私信"}</span>
                </button>
                {pmUploading && <span role="status" className="text-[12.5px]" style={{ color: "var(--brand-gold)" }}>
                  上传中…
                </span>}
              </div>
            </div>
          ) : loading ? (
            /* 温润线性流光骨架屏 + 0.5px 内缩细线 */
            <div>
              {Array.from({ length: 6 }).map((_, idx) => (
                <React.Fragment key={idx}>
                  <div className="flex items-start gap-3 px-4 py-3.5">
                    <div className="lindo-shimmer h-8 w-8 shrink-0 rounded-full" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="lindo-shimmer h-3.5 w-28 rounded" />
                      <div className="lindo-shimmer h-4 w-4/5 rounded" />
                    </div>
                  </div>
                  <div className="lindo-divider-inset" />
                </React.Fragment>
              ))}
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <MascotIllustration pose="retry" sizePx={54} className="mb-3" />
              <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                {msgWait.hint ?? loadError}
              </p>
              {(showMessageVerifyEscape || messageRecoveryAction === "去验证") && onTriggerVerify ? (
                <div className="mt-3 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={onTriggerVerify}
                    className="rounded-full px-4 py-1.5 text-[12px] font-semibold cursor-pointer"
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
                      if (subTab === "PM") void loadPms(pmBox);
                      else void loadNotifications(true);
                    }}
                    title="直接刷新重试（误判时无需验证）"
                    className="inline-flex items-center gap-1 rounded-full px-4 py-1.5 text-[12px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <LinDoIcons.Refresh size={12} />
                    <span>重试</span>
                  </button>
                </div>
              ) : (
                <button
                  disabled={msgWait.seconds > 0}
                  type="button"
                  onClick={() => {
                    if (messageRecoveryAction && onTriggerVerify) {
                      onTriggerVerify();
                    } else {
                      markManualRetryIntent();
                      if (subTab === "PM") void loadPms(pmBox);
                      else void loadNotifications(true);
                    }
                  }}
                  className="mt-3 rounded-full px-4 py-1.5 text-[12px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  {messageRecoveryAction ?? "重试"}
                </button>
              )}
            </div>
          ) : subTab === "PM" ? (
            pmList.length === 0 ? (
              <div className="p-12 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                {{ inbox: "暂无私信", sent: "暂无已发送私信", new: "暂无新私信", unread: "暂无未读私信", archive: "暂无已归档私信" }[pmBox]}
              </div>
            ) : (
              <div>
                {pmList.map((pm, index) => {
                const contact = pm.recipients[0] ?? pm.originalPoster;
                const selected = selectedTopicId === pm.id;
                const canArchiveToggle = pmBox === "inbox" || pmBox === "archive";
                return (
                  <React.Fragment key={pm.id}>
                    <div
                      data-msg-topic-id={pm.id}
                      data-msg-latest-unread={index === unreadIndex || undefined}
                      className="group relative flex w-full items-center"
                      style={{
                        backgroundColor: selected ? "var(--subtle-surface)" : "transparent",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onOpenNotificationTopic(pm.id, pm.title, pm.highestPostNumber)
                        }
                        className="cursor-pointer flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left"
                      >
                        <AvatarWithFlair
                          username={contact.username}
                          avatarTemplate={contact.avatarTemplate}
                          animatedAvatar={contact.animatedAvatar}
                          sizePx={36}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {(pm.unseen || pm.unreadPosts > 0) && (
                              <span className="h-[7px] w-[7px] shrink-0 rounded-full" role="img" aria-label="未读"
                                style={{ backgroundColor: "var(--brand-gold)" }} />
                            )}
                            <span
                              className={`line-clamp-2 break-words text-[14px] leading-5 ${pm.unseen || pm.unreadPosts > 0 ? "font-semibold" : "font-medium"}`}
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {pm.title}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                            <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
                              {contact.name || "@" + contact.username}
                              {pm.recipients.length > 1 && ` 等 ${pm.recipients.length} 人`}
                            </span>
                            <span className="shrink-0">
                              {pm.postsCount > 1 && `${pm.postsCount} 条 · `}{formatRelativeTime(pm.lastPostedAt)}
                            </span>
                          </div>
                        </div>
                      </button>

                      {canArchiveToggle && (
                        <button
                          type="button"
                          title={pmBox === "inbox" ? "归档私信" : "移回收件箱"}
                          aria-label={pmBox === "inbox" ? "归档私信" : "移回收件箱"}
                          disabled={movingPm !== null}
                          aria-busy={movingPm === pm.id}
                          onClick={async () => {
                            if (movingPm !== null) return;
                            const targetArchive = pmBox === "inbox";
                            const generation = messageListRequest.current;
                            setMovingPm(pm.id);
                            try {
                              await archivePrivateMessage(pm.id, targetArchive);
                              if (messageListRequest.current !== generation) return;
                              setPmList((cur) => cur.filter((x) => x.id !== pm.id));
                              setPmActionNotice(targetArchive ? "私信已归档" : "已移回收件箱");
                            } catch (err: unknown) {
                              if (messageListRequest.current === generation) {
                                setPmActionNotice(err instanceof Error ? err.message : "操作未成功");
                              }
                            } finally {
                              setMovingPm(null);
                            }
                          }}
                          className="lindo-interactive mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          {movingPm === pm.id ? (
                            <SmoothRefreshIcon spinning size={17} />
                          ) : pmBox === "inbox" ? (
                            <LinDoIcons.Archive size={17} />
                          ) : (
                            <LinDoIcons.Inbox size={18} />
                          )}
                        </button>
                      )}
                    </div>
                    <div className="lindo-divider-inset" />
                  </React.Fragment>
                );
              })}
                {pmHasMore && (
                  <div className="py-3 text-center">
                    {pmLoadMoreErr && (
                      <div className="mb-1 text-[11.5px]" style={{ color: "var(--error-fg)" }}>
                        {pmLoadMoreErr}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={loadingMorePms}
                      onClick={() => void loadMorePms()}
                      className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      {loadingMorePms
                        ? "正在加载更多..."
                        : pmLoadMoreErr
                          ? "重试加载更多私信"
                          : "加载更多私信"}
                    </button>
                  </div>
                )}
              </div>
            )
          ) : filteredItems.length === 0 ? (
            <div className="p-12 text-center">
              <div className="text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                {catFilter === "UNREAD" ? "太棒了，所有通知均已读" : "暂无该类别通知"}
              </div>
              {hasMoreNotifs && (
                <div className="mt-4">
                  {notifsLoadMoreErr && (
                    <div className="mb-1 text-[11.5px]" style={{ color: "var(--error-fg)" }}>
                      {notifsLoadMoreErr}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={loadingMoreNotifs}
                    onClick={loadMoreNotifications}
                    className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                    style={{ color: "var(--active-chip-text)" }}
                  >
                    {loadingMoreNotifs
                      ? "正在加载更多..."
                      : notifsLoadMoreErr
                        ? "重试加载更早通知"
                        : "加载更早通知"}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div>
              {filteredItems.map((n, index) => {
                const selected = Boolean(n.topicId && selectedTopicId === n.topicId);
                const useCommunityMark =
                  Boolean(n.isConsolidatedReplies) ||
                  n.actorUsername === "系统" ||
                  !n.actorAvatarTemplate;
                const cornerIcon = resolveNotificationCornerIcon(n);

                const primaryLine = n.isConsolidatedReplies
                  ? `${n.count && n.count > 1 ? n.count : 2} 个回复`
                  : n.notificationType === 12
                    ? "获得徽章"
                    : n.notificationType === 20
                      ? "帖子已通过审核"
                      : n.count && n.count > 1 && [5, 19].includes(n.notificationType)
                        ? `${n.actorUsername} 等 ${n.count} 人`
                        : n.actorUsername;

                const cleanTitle =
                  n.title && n.title !== "社区动态通知" && n.title !== "社区通知"
                    ? n.title.trim()
                    : "";
                const fallbackVerb = notificationFallbackVerb(n);
                const secondaryLine =
                  n.notificationType === 12
                    ? n.badgeName
                      ? `授予「${n.badgeName}」徽章`
                      : cleanTitle || "授予社区徽章"
                    : n.notificationType === 20
                      ? cleanTitle || n.excerpt || "你的帖子已通过审核，现已公开发布"
                      : !n.topicId && [36, 800].includes(n.notificationType) && !cleanTitle
                        ? "关注了你"
                        : cleanTitle || n.excerpt || fallbackVerb;
                const hasDistinctSubjectLine =
                  Boolean(cleanTitle) &&
                  !n.isConsolidatedReplies &&
                  n.notificationType !== 12 &&
                  n.notificationType !== 20 &&
                  secondaryLine !== fallbackVerb;
                const rawInlineAction = hasDistinctSubjectLine ? notificationInlineActionLabel(n) : "";
                const inlineActionTag =
                  rawInlineAction && rawInlineAction !== secondaryLine ? rawInlineAction : "";

                const rowBg = selected
                  ? !n.read
                    ? isDark
                      ? "rgba(14, 165, 233, 0.24)"
                      : "rgba(14, 165, 233, 0.14)"
                    : "var(--subtle-surface)"
                  : !n.read
                    ? isDark
                      ? "rgba(14, 116, 144, 0.22)"
                      : "rgba(14, 165, 233, 0.08)"
                    : "transparent";

                const cutoutRingColor = !n.read
                  ? isDark
                    ? "#122B35"
                    : "color-mix(in srgb, #0EA5E9 9%, var(--feed-surface))"
                  : selected
                    ? "var(--subtle-surface)"
                    : "var(--card-surface)";

                return (
                  <React.Fragment key={n.id}>
                    <button
                      type="button"
                      data-msg-topic-id={n.topicId || undefined}
                      data-msg-latest-unread={index === unreadIndex || undefined}
                      onClick={() => {
                        if (!n.read) {
                          setItems((prev) =>
                            prev.map((item) =>
                              item.id === n.id ? { ...item, read: true } : item
                            )
                          );
                          markSingleNotificationRead(n.id).catch(() => {});
                          onDecrementUnread?.();
                        }
                        if (n.topicId) {
                          const focusFooter = isReactionOrBoostNotification(n);
                          if (focusFooter) {
                            onOpenNotificationTopic(n.topicId, n.title, n.postNumber || 1, {
                              focusFooter: true,
                            });
                          } else {
                            onOpenNotificationTopic(n.topicId, n.title, n.postNumber);
                          }
                        } else if (n.badgeId && n.badgeId > 0 && onInspectBadge) {
                          onInspectBadge({
                            id: n.badgeId,
                            name: n.badgeName || cleanTitle || "社区徽章",
                            description: n.excerpt || "",
                            badgeTypeId: 3,
                            isEarned: true,
                          });
                        } else if (n.chatChannelId) {
                          onOpenChat(n.chatChannelId);
                        } else if ([6, 7, 16].includes(n.notificationType)) {
                          setSubTab("PM");
                        } else if (
                          n.actorUsername &&
                          n.actorUsername !== "系统" &&
                          !n.isConsolidatedReplies &&
                          onInspectUser
                        ) {
                          onInspectUser(n.actorUsername);
                        }
                      }}
                      className="cursor-pointer flex w-full items-start gap-3 px-4 py-3 text-left"
                      style={{ backgroundColor: rowBg }}
                    >
                      {/* 左侧 38px 圆形头像（或 Linux.do 三色圆标）+ 右上角镂空语义动作角标 */}
                      <div className="relative mt-0.5 h-[38px] w-[38px] shrink-0">
                        {useCommunityMark ? (
                          <img
                            src="/brand/linuxdo-mark.svg"
                            alt="LINUX DO"
                            className="h-[38px] w-[38px] rounded-full object-cover"
                            style={{ backgroundColor: "var(--subtle-surface)" }}
                          />
                        ) : (
                          <AvatarWithFlair
                            username={n.actorUsername}
                            avatarTemplate={n.actorAvatarTemplate}
                            sizePx={38}
                          />
                        )}
                        <span
                          className="pointer-events-none absolute -top-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full"
                          style={{
                            backgroundColor: !n.read ? "#0EA5E9" : cutoutRingColor,
                            color: !n.read
                              ? "#FFFFFF"
                              : isDark
                                ? "#E5E7EB"
                                : "#4B5563",
                            boxShadow: `0 0 0 1.5px ${cutoutRingColor}`,
                          }}
                        >
                          {cornerIcon}
                        </span>
                      </div>

                      {/* 右侧极简直观双层结构：第一行粗体发送者 + 轻量动作说明 + 时间；第二行双行标题/具体动作 */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex min-w-0 items-baseline gap-1.5">
                            <span
                              className="truncate text-[13.8px] font-bold leading-snug"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {primaryLine}
                            </span>
                            {inlineActionTag && (
                              <span
                                data-notif-action-tag="1"
                                className="shrink-0 whitespace-nowrap text-[11.8px] font-normal leading-snug"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                {inlineActionTag}
                              </span>
                            )}
                          </div>
                          <span
                            className="shrink-0 text-[11px] tabular-nums"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {formatRelativeTime(n.createdAt)}
                          </span>
                        </div>

                        <div
                          className="mt-0.5 line-clamp-2 text-[13.5px] leading-[1.42]"
                          style={{
                            color: !n.read ? "var(--ink-primary)" : "var(--ink-secondary)",
                            fontWeight: !n.read ? 500 : 400,
                          }}
                        >
                          {secondaryLine}
                        </div>
                      </div>
                    </button>
                    <div className="lindo-divider-inset" />
                  </React.Fragment>
                );
              })}

              {hasMoreNotifs && (
                <div className="py-3 text-center">
                  {notifsLoadMoreErr && (
                    <div className="mb-1 text-[11.5px]" style={{ color: "var(--error-fg)" }}>
                      {notifsLoadMoreErr}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={loadingMoreNotifs}
                    onClick={loadMoreNotifications}
                    className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                    style={{ color: "var(--active-chip-text)" }}
                  >
                    {loadingMoreNotifs
                      ? "正在加载更多..."
                      : notifsLoadMoreErr
                        ? "重试加载更早通知"
                        : "加载更早通知"}
                  </button>
                </div>
              )}
            </div>
          )}
          </div>
        </div>
      )}

      {msgSelectedInList && msgOffscreenDir && (
        <button
          type="button"
          onClick={() => {
            if (!selectedTopicId) return;
            msgScrollRef.current
              ?.querySelector<HTMLElement>(`[data-msg-topic-id="${selectedTopicId}"]`)
              ?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
          title="回到正在阅读的消息"
          aria-label="回到正在阅读的消息"
          className="lindo-interactive absolute right-3.5 bottom-3.5 z-20 flex h-8 w-8 items-center justify-center rounded-full shadow-lg"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none">
            {msgOffscreenDir === "above" ? (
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

      {pmActionNotice && (
        <div
          className="pointer-events-none fixed bottom-7 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-[12.5px] font-medium shadow-xl"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          {pmActionNotice}
        </div>
      )}

      {pmPendingExitAction && (
        <ConfirmDialog
          title="放弃未发送的私信？"
          detail="当前编写的私信内容尚未发送，离开后将不会保留。"
          confirmLabel="确认离开"
          destructive
          onCancel={() => setPmPendingExitAction(null)}
          onConfirm={() => {
            const act = pmPendingExitAction;
            setPmPendingExitAction(null);
            setPmRecipient("");
            setPmTitle("");
            setPmBody("");
            setPmPreviewMode(false);
            setPmEmojiOpen(false);
            act();
          }}
        />
      )}
    </div>
  );
};

export { LINDO_AUTHOR_USERNAME };

export type FeedbackCategoryKey = "bug" | "ux" | "feature" | "other";

const FEEDBACK_CATEGORIES: Array<{ key: FeedbackCategoryKey; label: string }> = [
  { key: "bug", label: "Bug 反馈" },
  { key: "ux", label: "体验建议" },
  { key: "feature", label: "功能需求" },
  { key: "other", label: "其他问题" },
];

export function buildAuthorFeedbackPayload(params: {
  category: FeedbackCategoryKey;
  title: string;
  body: string;
  version: string;
  platformLabel: string;
  includeEnv: boolean;
  diagLogSnippet?: string | null;
}): { title: string; raw: string } {
  const catLabel =
    FEEDBACK_CATEGORIES.find((c) => c.key === params.category)?.label || "反馈";
  const cleanTitle = params.title.trim();
  const prefixedTitle = cleanTitle.startsWith("[Lindo")
    ? cleanTitle
    : `[Lindo PC · ${catLabel}] ${cleanTitle}`;

  const sections: string[] = [params.body.trim()];
  if (params.includeEnv) {
    sections.push(
      `---\n**客户端版本**：Lindo Desktop v${params.version}\n**运行平台**：${params.platformLabel}`
    );
  }
  if (params.diagLogSnippet && params.diagLogSnippet.trim()) {
    const capped = params.diagLogSnippet.trim().slice(0, 8000);
    sections.push(
      `[details="诊断日志摘要（已脱敏）"]\n\`\`\`text\n${capped}\n\`\`\`\n[/details]`
    );
  }
  return {
    title: prefixedTitle,
    raw: sections.filter(Boolean).join("\n\n"),
  };
}

function desktopPlatformName() {
  const platform = typeof document !== "undefined" ? document.documentElement.dataset.platform : undefined;
  return platform === "windows" ? "Windows" : platform === "linux" ? "Linux" : "macOS";
}

const AuthorFeedbackModal: React.FC<{
  appVersion: string;
  currentUsername?: string | null;
  isAuthorized: boolean;
  onInspectAuthor: (username: string) => void;
  onSent: (topicId: number, title: string) => void;
  onClose: () => void;
}> = ({ appVersion, currentUsername, isAuthorized, onInspectAuthor, onSent, onClose }) => {
  const [category, setCategory] = useState<FeedbackCategoryKey>("bug");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [includeEnv, setIncludeEnv] = useState(true);
  const [includeDiag, setIncludeDiag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const uploadSeqRef = useRef(0);

  const platformLabel = desktopPlatformName();
  const isNonMac = platformLabel !== "macOS";
  const submitShortcut = isNonMac ? "Ctrl+Enter" : "⌘+Enter";
  const isAuthorSelf =
    Boolean(currentUsername) &&
    currentUsername!.toLowerCase() === LINDO_AUTHOR_USERNAME.toLowerCase();

  const handleSubmitRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter" && !e.defaultPrevented) {
        e.preventDefault();
        void handleSubmitRef.current();
        return;
      }
      if (e.key === "Escape" && !sending && !uploading) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sending, uploading, onClose]);

  const insertTextAtCursor = (text: string) => {
    if (!text) return;
    const el = textareaRef.current;
    const cur = bodyRef.current;
    if (!el) {
      const next = `${cur}${text}`;
      bodyRef.current = next;
      setBody(next);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
    bodyRef.current = next;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + text.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const uploadFiles = async (files: PreparedUploadFile[]) => {
    if (files.length === 0) return;
    setError(null);
    const entries = files.map((file) => {
      uploadSeqRef.current += 1;
      return {
        file,
        placeholder: buildUploadPlaceholder(
          file.filename,
          file.isImage,
          `feedback-up-${uploadSeqRef.current}`
        ),
      };
    });
    const el = textareaRef.current;
    const cur = bodyRef.current;
    const start = el ? (el.selectionStart ?? cur.length) : cur.length;
    const end = el ? (el.selectionEnd ?? cur.length) : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const needLeadNl = before.length > 0 && !before.endsWith("\n");
    const block = `${needLeadNl ? "\n" : ""}${entries.map((e) => e.placeholder).join("\n")}\n`;
    const nextWithPh = `${before}${block}${after}`;
    bodyRef.current = nextWithPh;
    setBody(nextWithPh);

    setUploading(true);
    try {
      for (const { file, placeholder } of entries) {
        try {
          const uploaded = await uploadMediaToSite(
            file.filename,
            file.mime || "application/octet-stream",
            file.dataBase64
          );
          const snippet = formatUploadedMarkdown(uploaded, file.isImage);
          setBody((prev) => {
            const next = prev.includes(placeholder)
              ? prev.replace(placeholder, snippet)
              : `${prev}\n${snippet}\n`;
            bodyRef.current = next;
            return next;
          });
        } catch (err: any) {
          setBody((prev) => {
            const next = prev
              .replace(`\n${placeholder}\n`, "\n")
              .replace(`${placeholder}\n`, "")
              .replace(placeholder, "");
            bodyRef.current = next;
            return next;
          });
          setError(err?.message || "截图上传失败，请重试");
        } finally {
          if (file.localPreviewUrl) {
            try {
              URL.revokeObjectURL(file.localPreviewUrl);
            } catch {
              // ignore
            }
          }
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const titleErr =
    title.trim().length === 0
      ? "请填写简要标题"
      : Array.from(title.trim()).length < 3
        ? "标题至少 3 个字"
        : null;
  const bodyErr =
    body.trim().length === 0
      ? "请填写反馈内容"
      : Array.from(body.trim()).length < 5
        ? "内容至少 5 个字"
        : null;

  const handleSubmit = async () => {
    if (sending || uploading) return;
    if (titleErr || bodyErr) {
      setAttempted(true);
      return;
    }
    setSending(true);
    setError(null);
    try {
      let diagSnippet: string | null = null;
      if (includeDiag) {
        const snap = await fetchDiagRuntimeSnapshot().catch(() => null);
        diagSnippet = buildDiagReport(
          appVersion,
          isAuthorized,
          "ERROR",
          snap,
          currentUsername ?? undefined
        );
      }
      const payload = buildAuthorFeedbackPayload({
        category,
        title,
        body,
        version: appVersion,
        platformLabel,
        includeEnv,
        diagLogSnippet: diagSnippet,
      });
      const topicId = await sendPrivateMessage({
        recipients: LINDO_AUTHOR_USERNAME,
        title: payload.title,
        raw: payload.raw,
      });
      onSent(topicId, payload.title);
    } catch (e: any) {
      setError(e?.message || "私信发送未成功，请稍后重试");
    } finally {
      setSending(false);
    }
  };
  handleSubmitRef.current = handleSubmit;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/58 p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !sending && !uploading) onClose();
      }}
    >
      <div
        className="flex h-[min(580px,84vh)] w-[min(640px,92vw)] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="lindo-hairline-b flex h-[50px] shrink-0 items-center justify-between gap-3 px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              disabled={sending || uploading}
              onClick={onClose}
              title="关闭"
              className="lindo-interactive flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.Close size={15.5} />
            </button>
            <span className="truncate text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
              私信作者反馈
            </span>
            <button
              type="button"
              onClick={() => onInspectAuthor(LINDO_AUTHOR_USERNAME)}
              className="rounded-full px-2 py-0.5 text-[11.5px] font-medium hover:underline cursor-pointer"
              style={{
                backgroundColor: "var(--subtle-surface)",
                color: "var(--active-chip-text)",
              }}
            >
              @{LINDO_AUTHOR_USERNAME}
            </button>
          </div>
          <button
            type="button"
            disabled={sending || uploading}
            onClick={() => void handleSubmit()}
            className="rounded-full px-4 py-1 text-[13px] font-semibold transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-45"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            {sending ? "发送中..." : "发送私信"}
          </button>
        </header>

        {/* 反馈类型选择条 */}
        <div className="lindo-hairline-b flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {FEEDBACK_CATEGORIES.map((item) => {
              const active = category === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setCategory(item.key)}
                  className="rounded-full px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                    color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          {isAuthorSelf && (
            <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
              当前为作者本人账号
            </span>
          )}
        </div>

        {/* 标题栏 */}
        <div
          className="flex shrink-0 items-center gap-2 px-5 py-2.5"
          style={{
            borderBottom:
              attempted && titleErr
                ? "0.5px solid var(--error-border)"
                : "0.5px solid var(--hairline)",
          }}
        >
          <input
            type="text"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSubmit();
              } else if (e.key === "Enter") {
                e.preventDefault();
                textareaRef.current?.focus();
              }
            }}
            placeholder="简要概括遇到的问题或建议..."
            className="flex-1 bg-transparent text-[15px] font-semibold outline-none"
            style={{ color: "var(--ink-primary)" }}
          />
          {attempted && titleErr && (
            <span className="shrink-0 text-[11.5px]" style={{ color: "var(--error-fg)" }}>
              {titleErr}
            </span>
          )}
        </div>

        {/* 错误提示 */}
        {error && (
          <div
            className="shrink-0 px-5 py-2 text-[12px]"
            style={{
              backgroundColor: "var(--error-bg)",
              borderBottom: "0.5px solid var(--error-border)",
              color: "var(--error-fg)",
            }}
          >
            {error}
          </div>
        )}

        {/* 正文编辑区（支持直接粘贴截图上传） */}
        <textarea
          ref={textareaRef}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onPaste={(e) =>
            handleComposerTextareaPaste(e, {
              textarea: textareaRef.current,
              value: bodyRef.current,
              onUploadFiles: (files) => void uploadFiles(files),
              onInsertText: insertTextAtCursor,
            })
          }
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={`详细描述复现步骤、现象或建议（支持直接 ${isNonMac ? "Ctrl+V" : "⌘+V"} 粘贴截图上传，${submitShortcut} 发送）`}
          className="lindo-scroll flex-1 min-h-0 resize-none bg-transparent px-5 py-3.5 text-[14px] leading-[1.68] outline-none select-text"
          style={{ color: "var(--ink-body)" }}
        />

        {/* 底部工具条（截图上传 / 附带环境 / 附带脱敏日志） */}
        <footer
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-[12px]"
          style={{
            borderTop:
              attempted && bodyErr
                ? "0.5px solid var(--error-border)"
                : "0.5px solid var(--hairline-soft)",
            color: "var(--ink-secondary)",
          }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,*/*"
              multiple
              className="hidden"
              onChange={async (e) => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                if (list.length === 0) return;
                const prepared = await Promise.all(
                  list.map((f, idx) => fileToPreparedUpload(f, idx))
                );
                void uploadFiles(prepared);
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px]"
              style={{ color: uploading ? "var(--active-chip-text)" : "var(--ink-secondary)" }}
            >
              <LinDoIcons.Image size={14.5} />
              <span>{uploading ? "上传中..." : "添加截图"}</span>
            </button>

            <label className="inline-flex items-center gap-1.5 text-[11.8px] select-none cursor-pointer">
              <input
                type="checkbox"
                checked={includeEnv}
                onChange={(e) => setIncludeEnv(e.target.checked)}
                className="accent-amber-400 cursor-pointer"
              />
              <span>附带版本环境</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11.8px] select-none cursor-pointer">
              <input
                type="checkbox"
                checked={includeDiag}
                onChange={(e) => setIncludeDiag(e.target.checked)}
                className="accent-amber-400 cursor-pointer"
              />
              <span>附带异常日志（脱敏）</span>
            </label>
          </div>

          <span className="shrink-0 text-[11.5px]" style={{ color: attempted && bodyErr ? "var(--error-fg)" : "var(--ink-tertiary)" }}>
            {attempted && bodyErr ? bodyErr : `通过站内私信直达 · ${submitShortcut}`}
          </span>
        </footer>
      </div>
    </div>
  );
};

export function formatSiteVerifyStatusLabel(params: {
  cfAttentionNeeded?: boolean;
  verifyActive?: boolean;
  connectionRecovering?: boolean;
  connectionPending?: boolean;
  lastVerifiedAtMs?: number | null;
  nowMs?: number;
}): string {
  if (params.connectionRecovering) return "网页验证已通过，正在读取论坛数据…";
  if (params.connectionPending) return "连接未恢复 · 重试连接";
  if (params.verifyActive) return "验证中…";
  if (params.cfAttentionNeeded) return "待验证";
  if (params.lastVerifiedAtMs != null) {
    const now = params.nowMs ?? Date.now();
    const elapsedMs = Math.max(0, now - params.lastVerifiedAtMs);
    if (elapsedMs < 60_000) return "刚刚已验证";
    if (elapsedMs < 3_600_000) {
      return `${Math.floor(elapsedMs / 60_000)} 分钟前已验证`;
    }
  }
  return "刷新验证票据";
}

/* ==================== 3. 个人中心与设置 (CommunityProfileScreen 1:1 对齐) ==================== */
export const ProfileSettingsView: React.FC<{
  isAuthorized: boolean;
  isDark: boolean;
  currentUser: UserProfile | null;
  savedAccounts: SavedAccountEntry[];
  preferences: UserPreferences;
  readFloors: Record<string, number>;
  drafts: Record<string, LocalDraftRecord>;
  knownTopics: TopicSummary[];
  onUpdatePreferences: (next: UserPreferences) => void;
  onToggleDark: () => void;
  onRequestLogin: () => void;
  onOpenAuthSheet: () => void;
  onOpenQrLoginSheet: () => void;
  onRequestGuestLogin: (title: string, subtitle: string) => void;
  onOpenInAppUrl: (url: string) => void;
  onDiagnosticChat?: (channel: number) => void;
  onRequestLogout: () => void;
  onOpenTopicById: (
    topicId: number,
    title: string,
    postNumber?: number,
    opts?: { newTab?: boolean }
  ) => void;
  onOpenWorkbench?: (
    section: ProfileWorkbenchSection,
    opts?: { activityFilter?: "1,4,5" | "4" | "5" | "1" | "pending" }
  ) => void;
  onResumeComposerDraft: (req: ComposerLaunchRequest) => void;
  onInspectUser: (username: string) => void;
  onInspectBadge?: (badge: GrantedBadge) => void;
  onHistoryCleared: () => void;
  onDraftsChanged: () => void;
  onProfileUpdated: () => void;
  updateInfo?: DesktopUpdateInfo | null;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
  checkingBetaUpdate?: boolean;
  installingBetaUpdate?: boolean;
  betaUpdateProgress?: UpdateProgressPayload | null;
  onConfirmBetaUpdate?: () => void;
  onOpenMessages?: () => void;
  onStartPm?: (recipient: string) => void;
  pinnedTopics?: Array<{
    topicId: number;
    title: string;
    slug?: string;
    categoryName?: string;
    pinnedAt: number;
  }>;
  onUnpinTopic?: (topicId: number) => void;
  onMovePinnedTopic?: (topicId: number, direction: "up" | "down") => void;
  openSheetRequest?: {
    sheet: "activity";
    activityFilter: "pending";
    nonce: number;
  } | null;
  onConsumeOpenSheetRequest?: () => void;
  cfAttentionNeeded?: boolean;
  verifyActive?: boolean;
  connectionRecovering?: boolean;
  connectionPending?: boolean;
  lastVerifiedAtMs?: number | null;
  onTriggerVerify?: () => void;
}> = ({
  isAuthorized,
  isDark,
  currentUser,
  savedAccounts,
  preferences,
  readFloors,
  drafts,
  knownTopics,
  onUpdatePreferences,
  onToggleDark,
  onRequestLogin,
  onOpenAuthSheet,
  onOpenQrLoginSheet,
  onRequestGuestLogin,
  onOpenInAppUrl,
  onDiagnosticChat,
  onRequestLogout,
  onOpenTopicById,
  onOpenWorkbench,
  onResumeComposerDraft,
  onInspectUser,
  onInspectBadge,
  onHistoryCleared,
  onDraftsChanged,
  onProfileUpdated,
  updateInfo,
  checkingUpdate = false,
  onCheckUpdate,
  checkingBetaUpdate = false,
  installingBetaUpdate = false,
  betaUpdateProgress = null,
  onConfirmBetaUpdate,
  onOpenMessages,
  onStartPm,
  pinnedTopics = [],
  onUnpinTopic,
  onMovePinnedTopic,
  openSheetRequest,
  onConsumeOpenSheetRequest,
  lastVerifiedAtMs = null,
  onTriggerVerify,
}) => {
  const platformName = desktopPlatformName();
  const [expandedRow, setExpandedRow] = useState<
    "appearance" | "themeStyle" | "theme" | "density" | "font" | "custom" | "shortcuts" | null
  >(null);
  const [subSheet, setSubSheet] = useState<
    | "bookmarks"
    | "history"
    | "drafts"
    | "activity"
    | "follows"
    | "badges"
    | "diagnostics"
    | "about"
    | null
  >(null);
  const [showAuthorFeedback, setShowAuthorFeedback] = useState(false);

  useEffect(() => {
    if (!showAuthorFeedback) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        setShowAuthorFeedback(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showAuthorFeedback]);
  const [showBetaConfirm, setShowBetaConfirm] = useState(false);
  const [diagFilter, setDiagFilter] = useState<DiagCategory | "ALL">("ALL");
  const diagQueryInput = useImeSearchInput("");
  const deferredDiagQuery = useDeferredValue(diagQueryInput.committedValue);
  const [diagSnapshot, setDiagSnapshot] = useState<DiagRuntimeSnapshot | null>(null);
  const [diagTick, setDiagTick] = useState(0);
  const [expandedDiagId, setExpandedDiagId] = useState<number | null>(null);

  useEffect(() => {
    if (subSheet !== "diagnostics") return;
    let alive = true;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshSnap = () => {
      fetchDiagRuntimeSnapshot().then((s) => {
        if (alive) setDiagSnapshot(s);
      });
    };
    refreshSnap();
    const unsub = subscribeDiagEntries(() => {
      if (throttleTimer !== null) return;
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        if (!alive) return;
        setDiagTick((n) => n + 1);
        refreshSnap();
      }, 180);
    });
    return () => {
      alive = false;
      if (throttleTimer !== null) clearTimeout(throttleTimer);
      unsub();
    };
  }, [subSheet]);

  const allDiagEntries = useMemo(
    () => (subSheet === "diagnostics" ? getDiagEntries("ALL") : []),
    [subSheet, diagTick]
  );
  const diagEntries = useMemo(() => {
    if (subSheet !== "diagnostics") return [];
    const list = getDiagEntries(diagFilter);
    const q = deferredDiagQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (e) =>
        e.summary.toLowerCase().includes(q) ||
        (e.path && e.path.toLowerCase().includes(q)) ||
        (e.note && e.note.toLowerCase().includes(q)) ||
        (e.detail && e.detail.toLowerCase().includes(q)) ||
        e.tag.toLowerCase().includes(q) ||
        (typeof e.status === "number" && String(e.status).includes(q))
    );
  }, [subSheet, diagFilter, deferredDiagQuery, diagTick]);
  const foldedDiagEntries = useMemo(() => {
    const out: Array<{ entry: (typeof diagEntries)[number]; repeatCount: number }> = [];
    for (const item of diagEntries) {
      const prev = out[out.length - 1];
      if (
        prev &&
        prev.entry.category === item.category &&
        prev.entry.level === item.level &&
        prev.entry.summary === item.summary &&
        (prev.entry.detail || "") === (item.detail || "")
      ) {
        prev.repeatCount += 1;
      } else {
        out.push({ entry: item, repeatCount: 1 });
      }
    }
    return out;
  }, [diagEntries]);
  const [showClearLogs, setShowClearLogs] = useState(false);
  const [showClearCacheConfirm, setShowClearCacheConfirm] = useState(false);
  const [cacheClearedNotice, setCacheClearedNotice] = useState<string | null>(null);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [archiveState, setArchiveState] = useState<"idle" | "pending" | "requested" | "quota">("idle");
  const [archiveError, setArchiveError] = useState<string | null>(null);

  useEffect(() => {
    setArchiveState("idle");
    setArchiveError(null);
    setShowArchiveConfirm(false);
  }, [currentUser?.username, isAuthorized]);

  const [bookmarks, setBookmarks] = useState<any[]>([]);
  const [bookmarksPage, setBookmarksPage] = useState(0);
  const [bookmarksHasMore, setBookmarksHasMore] = useState(false);
  const [loadingMoreBookmarks, setLoadingMoreBookmarks] = useState(false);
  const [bookmarksError, setBookmarksError] = useState<SubLoadErrorState | null>(null);
  const [historyTopics, setHistoryTopics] = useState<TopicSummary[]>([]);
  const [localHistory, setLocalHistory] = useState<LocalHistoryItem[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [historyError, setHistoryError] = useState<SubLoadErrorState | null>(null);
  const historySearchInput = useImeSearchInput("");
  const historySearchQuery = historySearchInput.committedValue;
  const deferredHistorySearchQuery = useDeferredValue(historySearchQuery);
  const readFloorsRef = useRef(readFloors);
  readFloorsRef.current = readFloors;
  const historySearchSeqRef = useRef(0);
  const [historyCloudHits, setHistoryCloudHits] = useState<SearchableHistoryItem[]>([]);
  const [historyCloudSearching, setHistoryCloudSearching] = useState(false);
  const [cloudDrafts, setCloudDrafts] = useState<CloudDraftItem[]>([]);
  const [draftsError, setDraftsError] = useState<SubLoadErrorState | null>(null);
  const [showClearAllDraftsConfirm, setShowClearAllDraftsConfirm] = useState(false);
  const [activityFilter, setActivityFilter] = useState<"1,4,5" | "4" | "5" | "1" | "pending">("1,4,5");
  const [activities, setActivities] = useState<any[]>([]);
  const [pendingPosts, setPendingPosts] = useState<PendingPostItem[]>([]);
  const [expandedPendingId, setExpandedPendingId] = useState<number | null>(null);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [loadingMoreActivity, setLoadingMoreActivity] = useState(false);
  const [activityError, setActivityError] = useState<SubLoadErrorState | null>(null);
  const [followTab, setFollowTab] = useState<"following" | "followers">("following");
  const [followUsers, setFollowUsers] = useState<FollowUserEntry[]>([]);
  const [followsError, setFollowsError] = useState<SubLoadErrorState | null>(null);
  const [badgeTab, setBadgeTab] = useState<"mine" | "site">("mine");
  const [badges, setBadges] = useState<any[]>([]);
  const [badgesError, setBadgesError] = useState<SubLoadErrorState | null>(null);
  const [earnedBadgeIds, setEarnedBadgeIds] = useState<Set<number>>(new Set());
  const badgeSearchInput = useImeSearchInput("");
  const deferredBadgeSearch = useDeferredValue(badgeSearchInput.committedValue);
  const [badgeTierFilter, setBadgeTierFilter] = useState<"ALL" | "GOLD" | "SILVER" | "BRONZE" | "EARNED">("ALL");

  const filteredBadges = useMemo(() => {
    if (subSheet !== "badges") return [];
    const bq = deferredBadgeSearch.trim().toLowerCase();
    return badges.filter((b: any) => {
      const bId = Number(b.id ?? 0);
      const bType = Number(b.badge_type_id ?? 3);
      const isEarned = badgeTab === "mine" || earnedBadgeIds.has(bId);
      if (badgeTierFilter === "GOLD" && bType !== 1) return false;
      if (badgeTierFilter === "SILVER" && bType !== 2) return false;
      if (badgeTierFilter === "BRONZE" && bType !== 3) return false;
      if (badgeTierFilter === "EARNED" && !isEarned) return false;
      if (bq) {
        const hay = `${String(b.name || "")} ${String(b.description || "")}`.toLowerCase();
        if (!hay.includes(bq)) return false;
      }
      return true;
    });
  }, [subSheet, badges, badgeTab, earnedBadgeIds, badgeTierFilter, deferredBadgeSearch]);
  const [subRetryNonce, setSubRetryNonce] = useState(0);
  const [subLoading, setSubLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [editingBookmarkRow, setEditingBookmarkRow] = useState<any | null>(null);
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs);

  useEffect(() => {
    if (!cacheClearedNotice) return;
    const t = setTimeout(() => setCacheClearedNotice(null), 2600);
    return () => clearTimeout(t);
  }, [cacheClearedNotice]);

  useEffect(() => {
    setPendingPosts([]);
    setExpandedPendingId(null);
  }, [currentUser?.username, isAuthorized]);

  useEffect(() => {
    if (!openSheetRequest) return;
    if (openSheetRequest.sheet === "activity") {
      if (onOpenWorkbench) {
        onOpenWorkbench("activity", { activityFilter: openSheetRequest.activityFilter });
      } else {
        setActivityFilter(openSheetRequest.activityFilter);
        setSubSheet("activity");
        setSubRetryNonce((n) => n + 1);
      }
    }
    onConsumeOpenSheetRequest?.();
  }, [openSheetRequest, onConsumeOpenSheetRequest, onOpenWorkbench]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!subSheet) {
      setSubLoading(false);
      return;
    }
    if (subSheet === "diagnostics" || subSheet === "about") {
      setSubLoading(false);
      return;
    }
    let cancelled = false;
    if (subSheet === "bookmarks" && isAuthorized && currentUser?.username) {
      setSubLoading(true);
      setBookmarksError(null);
      setBookmarksPage(0);
      fetchUserBookmarksPage(currentUser.username, 0)
        .then((res) => {
          if (cancelled) return;
          setBookmarks(res.bookmarks);
          setBookmarksHasMore(res.hasMore);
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
          if (!cancelled) setSubLoading(false);
        });
    } else if (subSheet === "history") {
      const localSnap = getLocalTopicHistory();
      setLocalHistory(localSnap);
      setHistoryPage(0);
      setHistoryError(null);
      historySearchInput.setDirect("");
      setHistoryCloudHits([]);
      setHistoryCloudSearching(false);
      if (isAuthorized) {
        setSubLoading(localSnap.length === 0);
        fetchReadHistoryTopics(0)
          .then((res) => {
            if (cancelled) return;
            setHistoryTopics(res.topics);
            setHistoryHasMore(res.hasMore);
            setHistoryError(null);
          })
          .catch((err: any) => {
            if (cancelled) return;
            setHistoryTopics([]);
            setHistoryHasMore(false);
            setHistoryError(classifyVerifyRecoveryError(err, "云端阅读历史加载失败，请重试"));
          })
          .finally(() => {
            if (!cancelled) setSubLoading(false);
          });
      } else {
        setHistoryTopics([]);
        setHistoryHasMore(false);
        setSubLoading(false);
      }
    } else if (subSheet === "drafts" && isAuthorized) {
      setSubLoading(true);
      setDraftsError(null);
      fetchCloudDrafts()
        .then((list) => {
          if (cancelled) return;
          setCloudDrafts(list);
          setDraftsError(null);
        })
        .catch((err: any) => {
          if (cancelled) return;
          setCloudDrafts([]);
          setDraftsError(classifyVerifyRecoveryError(err, "云端草稿加载失败，请重试"));
        })
        .finally(() => {
          if (!cancelled) setSubLoading(false);
        });
    } else if (subSheet === "activity" && isAuthorized && currentUser?.username) {
      setSubLoading(true);
      setActivityError(null);
      if (activityFilter === "pending") {
        setActivityHasMore(false);
        fetchPendingPosts(currentUser.username)
          .then((list) => {
            if (cancelled) return;
            setPendingPosts(list);
            setActivityError(null);
          })
          .catch((err: any) => {
            if (cancelled) return;
            setPendingPosts([]);
            setActivityError(classifyVerifyRecoveryError(err, "待审核列表加载失败，请重试"));
          })
          .finally(() => {
            if (!cancelled) setSubLoading(false);
          });
      } else {
        fetchUserActions(currentUser.username, activityFilter, 0)
          .then((list) => {
            if (cancelled) return;
            setActivities(list);
            setActivityHasMore(list.length >= 25);
          })
          .catch((err: any) => {
            if (cancelled) return;
            setActivityError(classifyVerifyRecoveryError(err, "动态加载失败，请重试"));
          })
          .finally(() => {
            if (!cancelled) setSubLoading(false);
          });
      }
    } else if (subSheet === "follows" && isAuthorized && currentUser?.username) {
      setSubLoading(true);
      setFollowsError(null);
      fetchUserFollowList(currentUser.username, followTab === "followers", currentUser.username)
        .then((list) => {
          if (cancelled) return;
          setFollowUsers(list);
          setFollowsError(null);
        })
        .catch((err: any) => {
          if (cancelled) return;
          setFollowUsers([]);
          setFollowsError(classifyVerifyRecoveryError(err, "关注列表加载失败，请重试"));
        })
        .finally(() => {
          if (!cancelled) setSubLoading(false);
        });
    } else if (subSheet === "badges") {
      setSubLoading(true);
      setBadgesError(null);
      const isMine = badgeTab === "mine" && isAuthorized && Boolean(currentUser?.username);
      const p = isMine
        ? fetchUserBadges(currentUser!.username)
        : Promise.all([
            fetchSiteBadges(),
            isAuthorized && currentUser?.username
              ? fetchUserBadges(currentUser.username).catch(() => [])
              : Promise.resolve([]),
          ]).then(([siteList, mineList]) => {
            if (!cancelled) {
              setEarnedBadgeIds(new Set(mineList.map((m: any) => Number(m.id ?? m.badge_id ?? 0)).filter(Boolean)));
            }
            return siteList;
          });
      p.then((list) => {
        if (cancelled) return;
        setBadges(list);
        setBadgesError(null);
        if (isMine) {
          setEarnedBadgeIds(new Set(list.map((m: any) => Number(m.id ?? m.badge_id ?? 0)).filter(Boolean)));
        }
      })
        .catch((err: any) => {
          if (cancelled) return;
          setBadgesError(classifyVerifyRecoveryError(err, "徽章数据加载失败，请重试"));
        })
        .finally(() => {
          if (!cancelled) setSubLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [subSheet, isAuthorized, currentUser?.username, activityFilter, followTab, badgeTab, subRetryNonce]);

  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (!subSheet || subSheet === "diagnostics" || subSheet === "about") return;
    const shouldRecover =
      (subSheet === "bookmarks" && Boolean(bookmarksError)) ||
      (subSheet === "history" && Boolean(historyError)) ||
      (subSheet === "drafts" && Boolean(draftsError)) ||
      (subSheet === "activity" && Boolean(activityError)) ||
      (subSheet === "follows" && Boolean(followsError)) ||
      (subSheet === "badges" && Boolean(badgesError));
    if (shouldRecover) {
      setSubRetryNonce((n) => n + 1);
    }
  }, [
    lastVerifiedAtMs,
    subSheet,
    bookmarksError,
    historyError,
    draftsError,
    activityError,
    followsError,
    badgesError,
  ]);

  // 阅读历史云端深度补查（已登录时防抖请求 Discourse `in:seen`，仅响应已上屏词 + 60s 缓存 + 竞态保护）
  useEffect(() => {
    if (subSheet !== "history" || !isAuthorized) {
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
  }, [subSheet, isAuthorized, historySearchQuery]);

  const currentThemeSpec =
    BRAND_THEMES.find((t) => t.key === preferences.themeOption) ?? BRAND_THEMES[0];
  const currentFontPreset = nearestFontPreset(preferences.fontScale);
  const appearanceLabel =
    preferences.appearance === "light"
      ? "浅色"
      : preferences.appearance === "dark"
        ? "深色"
        : "跟随系统";

  const localDraftList = Object.values(drafts);

  return (
    <div
      className="flex h-full w-full flex-col"
      style={{ backgroundColor: "var(--card-surface)" }}
    >
      {/* 顶栏：我的 + 昼夜切换 */}
      <header
        onMouseDown={handleTitlebarMouseDown}
        className="lindo-hairline-b lindo-topbar-inset flex h-[50px] shrink-0 items-center justify-between pl-5"
        style={{ paddingRight: "calc(20px + var(--win-caption-width))" }}
      >
        <h1
          className="text-[19px] font-bold tracking-tight"
          style={{ color: "var(--ink-primary)" }}
        >
          我的
        </h1>
        <button
          type="button"
          onClick={onToggleDark}
          title={isDark ? "切换浅色模式" : "切换深色模式"}
          className="lindo-no-drag lindo-interactive flex h-8.5 w-8.5 items-center justify-center rounded-full"
          style={{ color: "var(--ink-primary)" }}
        >
          {isDark ? <LinDoIcons.Sun size={18} /> : <LinDoIcons.Moon size={18} />}
        </button>
      </header>

      <div data-profile-scroll="1" className="lindo-scroll flex-1 min-h-0">
        <div data-profile-container="1" className="mx-auto w-full max-w-3xl pb-16">
          {/* 1. 个人信息 + 4 项线性图标快捷栏 */}
          <div className="@container lindo-hairline-b px-5 py-4">
            <div className={isAuthorized ? "grid items-center gap-3.5 @xl:grid-cols-[minmax(0,1fr)_auto]" : "grid gap-3.5"}>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  {isAuthorized && currentUser ? (
                    <AvatarWithFlair
                      username={currentUser.username}
                      avatarTemplate={currentUser.avatarTemplate}
                      animatedAvatar={currentUser.animatedAvatar}
                      sizePx={52}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        onRequestGuestLogin(
                          "登录 LINUX DO",
                          "同步个人资料、收藏与通知"
                        )
                      }
                      aria-label="登录 LINUX DO"
                      className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full cursor-pointer"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <LinDoIcons.User size={22} />
                    </button>
                  )}

                  <div className="min-w-0">
                    {isAuthorized && currentUser ? (
                      <>
                        <div className="flex items-center gap-2">
                          <span
                            className="truncate text-[18px] font-bold leading-tight"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            {currentUser.displayName || currentUser.username}
                          </span>
                          {Number.isFinite(currentUser.trustLevel) && (
                            <span
                              title={trustLevelLabel(currentUser.trustLevel)}
                              className="shrink-0 rounded-full bg-[var(--active-chip-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--active-chip-text)]"
                            >
                              Lv.{currentUser.trustLevel}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-secondary)]">
                          <span className="max-w-full truncate">@{currentUser.username}</span>
                          {currentUser.userTitle?.trim() && (
                            <span
                              className={
                                isHolographicTitle(currentUser.userTitle)
                                  ? "lindo-title-holo max-w-full truncate"
                                  : "max-w-full truncate"
                              }
                            >
                              {currentUser.userTitle}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-[18px] font-bold" style={{ color: "var(--ink-primary)" }}>
                          未登录游客
                        </div>
                        <div className="mt-0.5 text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
                          登录后同步个人资料、收藏与通知
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {!isAuthorized && (
                  <div className="flex items-center gap-1.5">
                    {savedAccounts.length > 0 && (
                      <button
                        type="button"
                        onClick={onOpenAuthSheet}
                        className="lindo-interactive rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        切换账号
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onRequestLogin}
                      className="lindo-interactive rounded-lg px-2.5 py-1.5 text-[14px] font-semibold"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      登录
                    </button>
                  </div>
                )}
              </div>

              {/* 顶部 4 项线性图标快捷栏：收藏 | 历史 | 草稿 | 活动 */}
              <div role="group" aria-label="快捷入口" className="grid grid-cols-4 rounded-xl bg-[var(--subtle-surface)] p-1">
                {[
                  {
                    key: "bookmarks",
                    label: "收藏",
                    icon: <LinDoIcons.Bookmark size={21} />,
                    guestTitle: "登录后使用我的收藏",
                    guestSub: "随时收藏干货好帖，跨端同步书签记录",
                  },
                  {
                    key: "history",
                    label: "历史",
                    icon: <LinDoIcons.HistoryClock size={21} />,
                    guestTitle: "",
                    guestSub: "",
                  },
                  {
                    key: "drafts",
                    label: "草稿",
                    icon: <LinDoIcons.FileText size={21} />,
                    guestTitle: "",
                    guestSub: "",
                  },
                  {
                    key: "activity",
                    label: "活动",
                    icon: <LinDoIcons.Calendar size={21} />,
                    guestTitle: "登录后查看个人动态",
                    guestSub: "登录 LINUX DO 账号后可查看发帖、回复与点赞记录",
                  },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      if ((item.key === "bookmarks" || item.key === "activity") && !isAuthorized) {
                        onRequestGuestLogin(item.guestTitle, item.guestSub);
                      } else if (onOpenWorkbench) {
                        onOpenWorkbench(item.key as ProfileWorkbenchSection);
                      } else {
                        setSubSheet(item.key as any);
                      }
                    }}
                    className="lindo-interactive flex min-h-11 flex-wrap items-center justify-center gap-x-1.5 rounded-lg px-1 @xl:px-2.5"
                  >
                    <span style={{ color: "var(--ink-primary)" }}>{item.icon}</span>
                    <span className="whitespace-nowrap text-[13px] font-medium" style={{ color: "var(--ink-secondary)" }}>
                      {item.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2. 社区与账号 */}
          <div className="lindo-hairline-b">
            <GroupHeader title="社区与账号" />
            <SettingRow
              icon={<LinDoIcons.Trophy size={19} />}
              title="社区徽章墙"
              onClick={() => {
                setBadgeTab(isAuthorized ? "mine" : "site");
                setSubSheet("badges");
              }}
            />
            <SettingRow
              icon={<LinDoIcons.Users size={19} />}
              title="关注与粉丝"
              onClick={() => {
                if (isAuthorized && currentUser) {
                  setSubSheet("follows");
                } else {
                  onRequestGuestLogin(
                    "登录后查看关注与粉丝",
                    "关注感兴趣的佬友，订阅他们的最新动态"
                  );
                }
              }}
            />
            <SettingRow
              icon={<LinDoIcons.Sparkles size={19} />}
              title="个人资料与站点偏好"
              onClick={() => isAuthorized ? onOpenInAppUrl("https://linux.do/my/preferences")
                : onRequestGuestLogin("登录后编辑资料", "登录后管理个人资料和通知偏好")}
            />
            <SettingRow
              icon={<LinDoIcons.Sparkles size={19} />}
              title="Connect 保级与成长"
              onClick={() => {
                if (isAuthorized) onOpenInAppUrl("https://connect.linux.do/");
                else
                  onRequestGuestLogin(
                    "登录后访问 Connect 中心",
                    "查看信任等级进度、保级指标与专属社区权益"
                  );
              }}
            />
            <SettingRow
              icon={<LinDoIcons.Globe size={19} />}
              title="账号管理"
              value={
                isAuthorized && currentUser
                  ? `@${currentUser.username}`
                  : savedAccounts.length > 0
                    ? `已保存 ${savedAccounts.length} 个账号`
                    : "登录 / 切换账号"
              }
              onClick={onOpenAuthSheet}
            />
            <SettingRow
              icon={<LinDoIcons.QrCode size={19} />}
              title="登录二维码"
              value={isAuthorized && currentUser ? "生成二维码与口令" : "二维码 / 口令登录"}
              hideDivider
              onClick={onOpenQrLoginSheet}
            />
          </div>

          {/* 3. 外观（1:1 对齐安卓端 ExpandableSetting + SettingsChoices + SettingsThemeChoices） */}
          <div className="lindo-hairline-b">
            <GroupHeader title="外观" />
            <ExpandableSetting
              icon={<LinDoIcons.Sun size={19} />}
              title="外观"
              value={appearanceLabel}
              valueVisual={<AppearancePreviewVisual mode={preferences.appearance} />}
              expanded={expandedRow === "appearance"}
              onToggle={() =>
                setExpandedRow(expandedRow === "appearance" ? null : "appearance")
              }
            >
              <SettingsSegmentedChoices
                options={[
                  {
                    key: "light" as const,
                    label: "浅色",
                    visual: <AppearancePreviewVisual mode="light" />,
                  },
                  {
                    key: "dark" as const,
                    label: "深色",
                    visual: <AppearancePreviewVisual mode="dark" />,
                  },
                  {
                    key: "system" as const,
                    label: "跟随系统",
                    visual: <AppearancePreviewVisual mode="system" />,
                  },
                ]}
                selected={preferences.appearance}
                onSelect={(next) =>
                  onUpdatePreferences({ ...preferences, appearance: next })
                }
              />
            </ExpandableSetting>

            <ExpandableSetting
              icon={<LinDoIcons.Layers size={19} />}
              title="界面主题"
              value={normalizeThemeStyle(preferences.themeStyle) === "lightweight" ? "轻量" : "标准"}
              expanded={expandedRow === "themeStyle"}
              onToggle={() =>
                setExpandedRow(expandedRow === "themeStyle" ? null : "themeStyle")
              }
            >
              <div className="space-y-2">
                <div className="flex justify-end"><CopyFeature id="appearance"/></div>
                <VisualStyleChoices value={preferences.themeStyle}
                  onSelect={themeStyle => onUpdatePreferences({ ...preferences, themeStyle })} />
                <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--ink-tertiary)" }}>
                  {normalizeThemeStyle(preferences.themeStyle) === "lightweight"
                    ? "保留主题色，关闭装饰动效并隐藏零度娘"
                    : "标准主题（默认）：保留完整毛玻璃质感、品牌主题色与社区视觉特效"}
                </p>
              </div>
            </ExpandableSetting>

            <ExpandableSetting
              icon={<LinDoIcons.Palette size={19} />}
              title="主题色"
              value={currentThemeSpec.label}
              valueVisual={
                <span
                  className="h-[18px] w-[18px] rounded-full"
                  style={{
                    backgroundColor: currentThemeSpec.swatchColor,
                    border: "0.5px solid var(--hairline)",
                  }}
                />
              }
              hideDivider
              expanded={expandedRow === "theme"}
              onToggle={() => setExpandedRow(expandedRow === "theme" ? null : "theme")}
            >
              <div className="space-y-1.5">
                <SettingsThemeSwatches
                  selectedKey={preferences.themeOption}
                  onSelect={(nextKey) =>
                    onUpdatePreferences({ ...preferences, themeOption: nextKey })
                  }
                />
              </div>
            </ExpandableSetting>
          </div>

          {/* 4. 阅读（1:1 对齐安卓端 SettingsChoices + SettingsFontSlider 无边框步进滑杆与实时预览） */}
          <div className="lindo-hairline-b">
            <GroupHeader title="阅读" />
            <ExpandableSetting
              icon={
                preferences.compactFeed ? (
                  <LinDoIcons.LayoutCompact size={19} />
                ) : (
                  <LinDoIcons.LayoutCards size={19} />
                )
              }
              title="首页列表视图"
              value={preferences.compactFeed ? "紧凑" : "宽松"}
              valueVisual={
                preferences.compactFeed ? (
                  <LinDoIcons.LayoutCompact size={16} />
                ) : (
                  <LinDoIcons.LayoutCards size={16} />
                )
              }
              expanded={expandedRow === "density"}
              onToggle={() => setExpandedRow(expandedRow === "density" ? null : "density")}
            >
              <SettingsSegmentedChoices
                options={[
                  {
                    key: "compact" as const,
                    label: "紧凑",
                    visual: <LinDoIcons.LayoutCompact size={15} />,
                  },
                  {
                    key: "loose" as const,
                    label: "宽松",
                    visual: <LinDoIcons.LayoutCards size={15} />,
                  },
                ]}
                selected={preferences.compactFeed ? "compact" : "loose"}
                onSelect={(next) =>
                  onUpdatePreferences({ ...preferences, compactFeed: next === "compact" })
                }
              />
            </ExpandableSetting>

            <ExpandableSetting
              icon={<LinDoIcons.Sliders size={19} />}
              title="阅读字号"
              value={currentFontPreset.label}
              valueVisual={
                <span
                  data-fixed-scale="1"
                  aria-hidden="true"
                  className="inline-flex min-w-[22px] items-center justify-center leading-none font-medium"
                  style={{
                    fontSize: `${Math.round(13.5 * currentFontPreset.scale * 10) / 10}px`,
                    color: "var(--ink-secondary)",
                  }}
                >
                  Aa
                </span>
              }
              expanded={expandedRow === "font"}
              onToggle={() => setExpandedRow(expandedRow === "font" ? null : "font")}
            >
              <SettingsFontSlider
                currentScale={preferences.fontScale}
                onSelectScale={(scale) =>
                  onUpdatePreferences({ ...preferences, fontScale: scale })
                }
              />
            </ExpandableSetting>
            <ToggleSettingRow
              icon={<LinDoIcons.Calendar size={19} />}
              title="显示完整回复时间"
              hint="按本地时间显示，精确到分钟"
              checked={preferences.showExactPostTime === true}
              onChange={showExactPostTime => onUpdatePreferences({ ...preferences, showExactPostTime })}
              hideDivider
            />
          </div>

          {/* 5. 定制 */}
          <div className="lindo-hairline-b">
            <GroupHeader title="定制" />
            <ExpandableSetting icon={<LinDoIcons.Wrench size={19} />} title="佬友定制" value="" fullWidth hideDivider
              expanded={expandedRow === "custom"} onToggle={() => setExpandedRow(expandedRow === "custom" ? null : "custom")}>
              <div className="lindo-custom-settings" role="group" aria-label="佬友定制选项">
                <ToggleSettingRow title="显示首页标语"
                  checked={preferences.showHomeMotto === true}
                  onChange={(showHomeMotto) => onUpdatePreferences({ ...preferences, showHomeMotto })} />
                <ToggleSettingRow title="自动打开首页第一帖"
                  checked={preferences.autoOpenFirstTopic === true}
                  onChange={(autoOpenFirstTopic) => onUpdatePreferences({ ...preferences, autoOpenFirstTopic })} />
                <ToggleSettingRow title="记住上次查看楼层"
                  checked={preferences.rememberReadingFloor !== false}
                  onChange={(rememberReadingFloor) => onUpdatePreferences({ ...preferences, rememberReadingFloor })} />
                <ToggleSettingRow title="保留多个打开的帖子"
                  checked={Boolean(preferences.keepOpenTopics)}
                  onChange={(keepOpenTopics) => onUpdatePreferences({ ...preferences, keepOpenTopics })} />
                <ToggleSettingRow
                  title="左键覆盖当前标签（中键 / ⌘+点击新开）"
                  hint={
                    preferences.keepOpenTopics
                      ? "左键在当前标签切换话题，中键或 ⌘/Ctrl+点击新开标签"
                      : "需先开启「保留多个打开的帖子」"
                  }
                  checked={Boolean(preferences.keepOpenTopics && preferences.multiTabBrowserClickMode)}
                  disabled={!preferences.keepOpenTopics}
                  onChange={(multiTabBrowserClickMode) =>
                    onUpdatePreferences({ ...preferences, multiTabBrowserClickMode })
                  }
                />
                <ToggleSettingRow
                  title="仅提示新建主题"
                  hint="首页「动态」流顶部更新提示条仅统计新发布话题，忽略旧帖新回复"
                  checked={preferences.pendingFeedNewTopicsOnly === true}
                  onChange={(pendingFeedNewTopicsOnly) =>
                    onUpdatePreferences({ ...preferences, pendingFeedNewTopicsOnly })
                  }
                />
                <ToggleSettingRow
                  title="原站顺序（平铺阅读）"
                  hint="按 #1 → #N 线性展示，支持按需原地展开上下文回复"
                  checked={preferences.flatPostStreamLayout === true}
                  onChange={(flatPostStreamLayout) =>
                    onUpdatePreferences({ ...preferences, flatPostStreamLayout })
                  }
                />
                <ToggleSettingRow
                  title="默认展开楼层关联回复"
                  hint={preferences.flatPostStreamLayout === true ? "平铺阅读模式下已隐藏楼层嵌套回复" : undefined}
                  checked={preferences.expandFloorRepliesByDefault === true && preferences.flatPostStreamLayout !== true}
                  disabled={preferences.flatPostStreamLayout === true}
                  onChange={(expandFloorRepliesByDefault) =>
                    onUpdatePreferences({ ...preferences, expandFloorRepliesByDefault })
                  }
                />
                <ToggleSettingRow
                  title="精简紧邻上一楼引用"
                  checked={preferences.compactAdjacentReplyQuote !== false}
                  onChange={(compactAdjacentReplyQuote) =>
                    onUpdatePreferences({ ...preferences, compactAdjacentReplyQuote })
                  }
                />
                <ToggleSettingRow
                  title="单击静默收藏"
                  hint="开启后点击收藏直接添加书签；关闭时点击直出备注与提醒编辑"
                  checked={preferences.quickSilentBookmark === true}
                  onChange={(quickSilentBookmark) =>
                    onUpdatePreferences({ ...preferences, quickSilentBookmark })
                  }
                />
                <ToggleSettingRow
                  title="显示帖子与回复个人签名"
                  hint="展示楼层底部的小尾巴签名"
                  checked={preferences.showPostSignatures !== false}
                  onChange={(showPostSignatures) =>
                    onUpdatePreferences({ ...preferences, showPostSignatures })
                  }
                />
                {preferences.showPostSignatures !== false && (() => {
                  const visualMode = resolveUiVisualMode(
                    preferences.themeStyle,
                    preferences.hideMascot,
                    preferences.enableAnimations
                  );
                  const forceStaticSig = visualMode.lightweight;
                  return (
                    <ToggleSettingRow
                      title="播放动态签名"
                      hint={forceStaticSig ? "轻量主题已自动静态展示" : "视口内按需 GPU 加速播放（离屏与滚动自动暂停）"}
                      checked={preferences.playAnimatedSignatures !== false && !forceStaticSig}
                      disabled={forceStaticSig}
                      onChange={(playAnimatedSignatures) =>
                        onUpdatePreferences({ ...preferences, playAnimatedSignatures })
                      }
                    />
                  );
                })()}
                <ToggleSettingRow
                  title="鼠标返回侧键收起/展开左侧列表"
                  hint="在宽屏双栏阅读时按鼠标侧键切换左侧列表折叠"
                  checked={preferences.mouseSideButtonToggleFeed === true}
                  onChange={(mouseSideButtonToggleFeed) =>
                    onUpdatePreferences({ ...preferences, mouseSideButtonToggleFeed })
                  }
                />
                <ToggleSettingRow
                  title="悬浮刷新按钮"
                  checked={preferences.floatingRefreshButton === true}
                  onChange={(floatingRefreshButton) =>
                    onUpdatePreferences({ ...preferences, floatingRefreshButton })
                  }
                />
                <ToggleSettingRow
                  title="隐藏左侧导航栏按钮"
                  hint="开启后在界面显示左侧导航栏收起/展开按钮"
                  checked={preferences.showSidebarToggleButton === true}
                  onChange={(showSidebarToggleButton) =>
                    onUpdatePreferences({ ...preferences, showSidebarToggleButton })
                  }
                />
                <ToggleSettingRow
                  title="隐藏顶部导航栏按钮"
                  hint="开启后可隐藏首页顶部栏并将右侧按钮移至排序栏"
                  checked={preferences.showTopHeaderToggleButton === true}
                  onChange={(showTopHeaderToggleButton) =>
                    onUpdatePreferences({ ...preferences, showTopHeaderToggleButton })
                  }
                />
                {/* 增强阅读开关：默认关闭，开启后列表页点击标题以弹窗速览整帖 */}
                <ToggleSettingRow
                  title="增强阅读"
                  hint="列表页点击标题弹窗速览整帖（楼中楼、点赞、回复、书签与阅读进度）"
                  checked={preferences.enhanceReading === true}
                  onChange={(enhanceReading) =>
                    onUpdatePreferences({ ...preferences, enhanceReading })
                  }
                />
                {(() => {
                  const visualMode = resolveUiVisualMode(
                    preferences.themeStyle,
                    preferences.hideMascot,
                    preferences.enableAnimations
                  );
                  return (
                    <ToggleSettingRow
                      title="隐藏零度娘元素"
                      hint={visualMode.lightweight ? "轻量主题已自动联动" : undefined}
                      checked={visualMode.hideMascot}
                      disabled={visualMode.lightweight}
                      onChange={(hideMascot) => onUpdatePreferences({ ...preferences, hideMascot })}
                    />
                  );
                })()}
                <NavigationOrderSettings saved={preferences.navOrder}
                  onChange={(navOrder) => onUpdatePreferences({ ...preferences, navOrder })} />
                <DiscoverSectionOrderSettings saved={preferences.discoverSectionOrder}
                  onChange={(discoverSectionOrder) =>
                    onUpdatePreferences({ ...preferences, discoverSectionOrder })
                  } />
              </div>
            </ExpandableSetting>
          </div>

          {/* 6. 通用 */}
          <div className="lindo-hairline-b">
            <GroupHeader title="通用" />
            {!isAuthorized && <GuestPreference/>}
            <NetworkRoutingSetting
              mode={preferences.echRoutingMode}
              onSelect={(echRoutingMode) => onUpdatePreferences({ ...preferences, echRoutingMode })}
            />
            {(() => {
              const isLite = normalizeThemeStyle(preferences.themeStyle) === "lightweight";
              return (
                <ToggleSettingRow
                  icon={<LinDoIcons.Sparkles size={19} />}
                  title="界面与头像动效"
                  hint={isLite ? "轻量主题已自动关闭" : "分栏与主题切换动画，悬停头像预览动图和光晕（最多 5 秒）"}
                  checked={isLite ? false : preferences.enableAnimations}
                  disabled={isLite}
                  onChange={(v) => onUpdatePreferences({ ...preferences, enableAnimations: v })}
                />
              );
            })()}
            <SettingRow
              icon={<LinDoIcons.Trash size={19} />}
              title="清理本地缓存"
              value={cacheClearedNotice ?? ""}
              onClick={() => setShowClearCacheConfirm(true)}
            />
            {isAuthorized && currentUser && (
              <>
                <SettingRow
                  icon={<LinDoIcons.FileText size={19} />}
                  title="导出我的数据"
                  value={
                    archiveState === "pending"
                      ? "正在申请…"
                      : archiveState === "requested"
                        ? "查看私信"
                        : archiveState === "quota"
                          ? "今日已申请 · 查看私信"
                          : ""
                  }
                  onClick={() => {
                    if (archiveState === "pending") return;
                    if (archiveState === "requested" || archiveState === "quota") {
                      onOpenMessages?.();
                      return;
                    }
                    setShowArchiveConfirm(true);
                  }}
                />
                {(archiveState === "requested" || archiveState === "quota" || archiveError) && (
                  <div
                    className="ml-[52px] mr-5 flex items-center justify-between gap-3 py-2 text-[12px]"
                    style={{
                      color: archiveError ? "#F59E0B" : "var(--ink-tertiary)",
                      borderBottom: "0.5px solid var(--hairline)",
                    }}
                  >
                    <span className="min-w-0 flex-1 leading-relaxed">
                      {archiveError
                        ? archiveError
                        : archiveState === "quota"
                          ? "今日已申请过个人数据导出（每 24 小时限 1 次），可前往站内私信查看下载链接。"
                          : "导出任务已提交，生成完成后将通过站内私信发送下载链接（含逐日访问记录）。"}
                    </span>
                    {onOpenMessages && (
                      <button
                        type="button"
                        onClick={onOpenMessages}
                        className="shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: "var(--active-chip-bg)",
                          color: "var(--active-chip-text)",
                        }}
                      >
                        查看私信
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
            <ExpandableSetting
              icon={<KeyboardIcon />}
              title="操作快捷键"
              value={platformName}
              fullWidth
              expanded={expandedRow === "shortcuts"}
              onToggle={() => setExpandedRow(expandedRow === "shortcuts" ? null : "shortcuts")}
            >
              <div className="flex justify-end"><CopyFeature id="shortcuts"/></div>
              <ShortcutGuide
                platform={platformName}
                keepOpenTopics={preferences.keepOpenTopics}
                mouseSideButtonToggleFeed={preferences.mouseSideButtonToggleFeed === true}
              />
            </ExpandableSetting>
            <SettingRow
              icon={<LinDoIcons.MessageCircle size={19} />}
              title="问题与建议反馈"
              value={`主贴 / @${LINDO_AUTHOR_USERNAME} / GitHub`}
              onClick={() => setShowAuthorFeedback(true)}
            />
            <SettingRow
              icon={<LinDoIcons.FileText size={19} />}
              title="诊断日志与导出"
              onClick={() => setSubSheet("diagnostics")}
            />
            <SettingRow
              icon={
                checkingUpdate ? (
                  <SmoothRefreshIcon spinning size={19} />
                ) : (
                  <LinDoIcons.Download size={19} />
                )
              }
              title="检查更新"
              dot={Boolean(updateInfo?.hasUpdate) && !checkingUpdate}
              highlightValue={Boolean(updateInfo?.hasUpdate) && !checkingUpdate}
              value={
                checkingUpdate
                  ? "检查中..."
                  : updateInfo?.hasUpdate
                    ? `v${updateInfo.latestVersion}`
                    : `v${updateInfo?.currentVersion || DESKTOP_APP_VERSION}`
              }
              onClick={() => {
                onCheckUpdate?.();
              }}
            />
            <SettingRow
              icon={
                checkingBetaUpdate || installingBetaUpdate ? (
                  <SmoothRefreshIcon spinning size={19} />
                ) : (
                  <LinDoIcons.Rocket size={19} />
                )
              }
              title="Beta 版本"
              value={
                checkingBetaUpdate
                  ? "检查中..."
                  : installingBetaUpdate
                    ? `更新中 ${Math.max(1, Math.min(100, betaUpdateProgress?.percent ?? 1))}%`
                    : "抢先体验测试版"
              }
              onClick={() => {
                if (checkingBetaUpdate || installingBetaUpdate) return;
                setShowBetaConfirm(true);
              }}
            />
            <SettingRow
              icon={<LinDoIcons.InfoCircle size={19} />}
              title="关于 Lindo"
              hideDivider
              onClick={() => setSubSheet("about")}
            />
          </div>

          {/* 6. 退出当前账号 */}
          {isAuthorized && (
            <button
              type="button"
              onClick={onRequestLogout}
              className="lindo-interactive lindo-hairline-b flex h-[48px] w-full items-center justify-center gap-2 text-[14.5px] font-medium"
              style={{ color: "#EF4444" }}
            >
              <LinDoIcons.LogOut size={16.5} />
              <span>退出当前账号</span>
            </button>
          )}
        </div>
      </div>

      {/* Beta 测试版体验确认框 */}
      {showBetaConfirm && (
        <BetaUpdateConfirmModal
          onCancel={() => setShowBetaConfirm(false)}
          onConfirm={() => {
            setShowBetaConfirm(false);
            onConfirmBetaUpdate?.();
          }}
        />
      )}

      {/* 清理缓存确认框 */}
      {showClearLogs && (
        <ConfirmDialog
          title="清空诊断日志？"
          detail="清空本地记录，不影响登录状态和草稿。"
          confirmLabel="清空"
          destructive
          onCancel={() => setShowClearLogs(false)}
          onConfirm={() => {
            setShowClearLogs(false);
            clearDiagEntries();
            setExpandedDiagId(null);
            setToast("已清空本地日志");
          }}
        />
      )}

      {showClearCacheConfirm && (
        <ConfirmDialog
          title="清理缓存？"
          detail="将清理本地图片、接口与解析缓存，不会退出已登录账号，也不会删除草稿与偏好设置。"
          confirmLabel="清理"
          onCancel={() => setShowClearCacheConfirm(false)}
          onConfirm={async () => {
            setShowClearCacheConfirm(false);
            const res = await clearLocalCachesInRust();
            const label =
              res.freedBytes >= 1024 * 1024
                ? `已清理 ${(res.freedBytes / (1024 * 1024)).toFixed(1)} MB`
                : res.freedBytes >= 1024
                  ? `已清理 ${Math.round(res.freedBytes / 1024)} KB`
                  : res.clearedEntries > 0
                    ? `已清理 ${res.clearedEntries} 项缓存`
                    : "已清理";
            setCacheClearedNotice(label);
            setToast(label);
          }}
        />
      )}

      {/* 清空全部草稿确认框 (`P1-4`) */}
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
              ...cloudDrafts.map((cd) => deleteCloudDraft(cd.draftKey, cd.sequence).catch(() => {})),
            ]);
            setCloudDrafts([]);
            onDraftsChanged();
            setToast("已清空全部草稿");
          }}
        />
      )}

      {/* 导出个人数据二次确认框 */}
      {showArchiveConfirm && (
        <ConfirmDialog
          title="确认导出个人数据？"
          detail={"社区将在后台打包你的个人数据归档（含发帖、互动、书签与逐日访问记录），生成完成后会通过「站内私信」发送下载链接给你。\n\n注：社区服务端限制每 24 小时仅可申请导出 1 次。"}
          confirmLabel="确认导出"
          onCancel={() => setShowArchiveConfirm(false)}
          onConfirm={async () => {
            setShowArchiveConfirm(false);
            setArchiveState("pending");
            setArchiveError(null);
            try {
              await requestUserArchive();
              setArchiveState("requested");
              setToast("导出申请已提交，完成后将发送至站内私信");
            } catch (e: any) {
              const msg = String(e?.message || "未能确认导出结果，请先查看私信");
              if (/每天只能导出一次|once per day|24/i.test(msg)) {
                setArchiveState("quota");
                setToast("今日已申请过数据导出，可前往站内私信查看");
              } else {
                setArchiveState("idle");
                setArchiveError(msg);
              }
            }
          }}
        />
      )}

      {/* 快捷子抽屉：收藏 / 历史 / 草稿 / 活动 / 关注与粉丝 / 徽章 / 诊断 / 关于 */}
      {subSheet && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
          onClick={() => setSubSheet(null)}
        >
          <div
            className={`flex flex-col rounded-2xl shadow-2xl overflow-hidden ${
              subSheet === "about"
                ? "w-[420px]"
                : subSheet === "diagnostics"
                  ? "h-[min(660px,84vh)] w-[680px] max-w-full"
                  : "h-[min(640px,82vh)] w-[640px] max-w-full"
            }`}
            style={{
              backgroundColor: "var(--card-surface)",
              border: "0.5px solid var(--hairline)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`flex shrink-0 items-center justify-between px-5 ${
                subSheet === "diagnostics"
                  ? "lindo-hairline-b flex-wrap gap-2 py-2.5"
                  : "h-[52px]"
              }`}
            >
              <div className="flex items-baseline gap-2.5">
                <span className="text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  {subSheet === "bookmarks"
                      ? "我的书签与收藏"
                      : subSheet === "history"
                        ? "阅读历史"
                        : subSheet === "drafts"
                          ? "草稿箱（云端 + 本地）"
                          : subSheet === "activity"
                            ? "我的社区活动"
                            : subSheet === "follows"
                              ? "关注与粉丝"
                              : subSheet === "badges"
                                ? "社区徽章墙"
                                : subSheet === "diagnostics"
                                  ? "运行日志"
                                  : "关于 Lindo"}
                </span>
                {subSheet === "diagnostics" && (
                  <span
                    className="text-[12px] tabular-nums"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    v{updateInfo?.currentVersion || DESKTOP_APP_VERSION} · {allDiagEntries.length} 条
                  </span>
                )}
              </div>

              <div className={subSheet === "diagnostics" ? "lindo-diagnostic-actions" : "flex items-center gap-0.5"}>
                {subSheet === "diagnostics" && (
                  <>
                    <CopyFeature id="diagnostics"/>
                    <DiagnosticExportButton key={isAuthorized ? currentUser?.username : ""}
                      user={currentUser?.username} authorized={isAuthorized} label="导出" notify={setToast}
                      version={updateInfo?.currentVersion} onChat={onDiagnosticChat && (id => {
                        setSubSheet(null);
                        onDiagnosticChat(id);
                      })}
                      className="lindo-settings-button"/>
                    {allDiagEntries.length > 0 && (
                      <button
                        type="button" aria-label="清空诊断日志" title="清空诊断日志"
                        onClick={() => setShowClearLogs(true)}
                        className="lindo-interactive grid size-9 place-items-center rounded-lg text-[var(--ink-secondary)]"
                      >
                        <LinDoIcons.Trash size={16}/>
                      </button>
                    )}
                  </>
                )}
                {subSheet === "drafts" && (localDraftList.length > 0 || cloudDrafts.length > 0) && (
                  <button
                    type="button"
                    onClick={() => setShowClearAllDraftsConfirm(true)}
                    className="lindo-interactive rounded-lg px-2.5 py-1 text-[12px]"
                    style={{ color: "#EF4444" }}
                  >
                    清空全部草稿
                  </button>
                )}
                {subSheet === "history" && localHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      clearLocalTopicHistory();
                      setLocalHistory([]);
                      await clearReadHistoryInRust().catch(() => {});
                      onHistoryCleared();
                      setToast("已清空本地阅读记录");
                    }}
                    className="lindo-interactive rounded-lg px-2.5 py-1 text-[12px]"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    清空本地记录
                  </button>
                )}
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setSubSheet(null)}
                  className="lindo-interactive rounded-full p-1"
                >
                  <LinDoIcons.Close size={16} />
                </button>
              </div>
            </div>

            {/* 二级切换标签栏 / 阅读历史搜索栏 */}
            {subSheet === "history" && (
              <div className="lindo-hairline-b shrink-0 px-4 pb-3 pt-1">
                <div
                  className="flex h-9 items-center gap-2 rounded-lg px-3"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <LinDoIcons.Search
                    size={14}
                    className="shrink-0"
                    style={{ color: "var(--ink-tertiary)" }}
                  />
                  <input
                    type="text"
                    {...historySearchInput.inputProps}
                    placeholder="搜索历史帖子标题、作者、版块或 #ID…"
                    aria-label="搜索阅读历史"
                    className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                  {historyCloudSearching && (
                    <span
                      aria-label="正在检索"
                      className="inline-flex shrink-0 items-center"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <SmoothRefreshIcon spinning size={13.5} />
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
                      <LinDoIcons.Close size={12.5} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {subSheet === "activity" && (
              <div className="lindo-hairline-b no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 py-2">
                {[
                  { key: "1,4,5", label: "全部动态" },
                  { key: "4", label: "发布主帖" },
                  { key: "5", label: "我的回复" },
                  { key: "1", label: "送出的赞" },
                  {
                    key: "pending",
                    label: pendingPosts.length > 0 ? `待审核 (${pendingPosts.length})` : "待审核",
                  },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActivityFilter(tab.key as any)}
                    className="shrink-0 rounded-full px-3 py-1 text-[12px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        activityFilter === tab.key
                          ? "var(--active-chip-bg)"
                          : "var(--subtle-surface)",
                      color:
                        activityFilter === tab.key
                          ? "var(--active-chip-text)"
                          : "var(--ink-secondary)",
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}

            {subSheet === "follows" && (
              <div className="lindo-hairline-b flex shrink-0 items-center gap-2 px-4 py-2">
                {[
                  { key: "following", label: "正在关注" },
                  { key: "followers", label: "我的粉丝" },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFollowTab(tab.key as any)}
                    className="rounded-full px-3.5 py-1 text-[12px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        followTab === tab.key ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                      color:
                        followTab === tab.key
                          ? "var(--active-chip-text)"
                          : "var(--ink-secondary)",
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}

            {subSheet === "badges" && (
              <div className="lindo-hairline-b shrink-0 space-y-2 px-4 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {isAuthorized && (
                    <div className="flex items-center gap-1.5">
                      {[
                        { key: "mine", label: "已获徽章" },
                        { key: "site", label: "全站徽章" },
                      ].map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => setBadgeTab(tab.key as any)}
                          className="rounded-full px-3 py-1 text-[12px] font-medium cursor-pointer"
                          style={{
                            backgroundColor:
                              badgeTab === tab.key ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                            color:
                              badgeTab === tab.key
                                ? "var(--active-chip-text)"
                                : "var(--ink-secondary)",
                          }}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div
                    className="flex h-7 min-w-[160px] flex-1 max-w-[240px] items-center gap-1.5 rounded-lg px-2.5"
                    style={{
                      backgroundColor: "var(--subtle-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <LinDoIcons.Search size={12.5} style={{ color: "var(--ink-tertiary)" }} />
                    <input
                      type="text"
                      {...badgeSearchInput.inputProps}
                      placeholder="搜索徽章..."
                      className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                      style={{ color: "var(--ink-primary)" }}
                    />
                  </div>
                </div>
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                  {(
                    [
                      { key: "ALL", label: "全部" },
                      { key: "GOLD", label: "金" },
                      { key: "SILVER", label: "银" },
                      { key: "BRONZE", label: "铜" },
                      { key: "EARNED", label: "已获得" },
                    ] as const
                  ).map((tierPill) => {
                    const active = badgeTierFilter === tierPill.key;
                    return (
                      <button
                        key={tierPill.key}
                        type="button"
                        onClick={() => setBadgeTierFilter(tierPill.key)}
                        className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: active
                            ? "var(--active-chip-bg)"
                            : "var(--subtle-surface)",
                          color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
                        }}
                      >
                        {tierPill.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div
              className={
                subSheet === "diagnostics"
                  ? "flex-1 min-h-0 overflow-hidden"
                  : "lindo-scroll flex-1 divide-y"
              }
            >
              {subLoading ? (
                subSheet === "badges" ? (
                  <div className="grid grid-cols-2 gap-2.5 p-4 border-b-0">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div
                        key={i}
                        className="rounded-xl p-3 space-y-2.5"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <div className="lindo-shimmer h-4 w-4 rounded-full" />
                            <div className="lindo-shimmer h-4 w-24 rounded" />
                          </div>
                          <div className="lindo-shimmer h-3.5 w-12 rounded" />
                        </div>
                        <div className="space-y-1.5">
                          <div className="lindo-shimmer h-3 w-full rounded" />
                          <div className="lindo-shimmer h-3 w-3/4 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div>
                    {Array.from({ length: 7 }).map((_, i) => (
                      <div key={i} className="flex items-center gap-3 px-4 py-3.5">
                        <div className="lindo-shimmer h-9 w-9 shrink-0 rounded-full" />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="lindo-shimmer h-4 w-3/4 rounded" />
                          <div className="lindo-shimmer h-3 w-2/5 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : subSheet === "bookmarks" ? (
                bookmarksError && bookmarks.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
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
                        onClick={() => setSubRetryNonce((n) => n + 1)}
                        className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={
                          resolveVerifyRecoveryLabel(bookmarksError) && onTriggerVerify
                            ? {
                                backgroundColor: "var(--subtle-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }
                            : {
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }
                        }
                      >
                        重试
                      </button>
                    </div>
                  </div>
                ) : bookmarks.length === 0 ? (
                  <div className="p-10 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                    暂无收藏的书签
                  </div>
                ) : (
                  <>
                    {bookmarks.map((bm: any) => {
                      const catId = bm.category_id ? Number(bm.category_id) : undefined;
                      const catMeta = catId ? findCategoryMeta(catId) : undefined;
                      const cv = catMeta ? resolveCategoryVisual(catMeta.name, catMeta.colorHex) : null;
                      const floorNum = Number(bm.linked_post_number || bm.post_number || 1);
                      const parsedBm = parseBookmarkName(String(bm.name || ""));
                      const bmTags = parsedBm.tags;
                      const bmNote = parsedBm.note;
                      const reminderIso = String(bm.reminder_at || "").trim();
                      const bmTime = String(bm.updated_at || bm.created_at || "").trim();
                      const excerptText = bm.excerpt
                        ? String(bm.excerpt).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
                        : "";
                      return (
                        <div
                          key={bm.id}
                          className="flex items-start justify-between gap-2 px-4 py-3"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSubSheet(null);
                              onOpenTopicById(
                                Number(bm.topic_id || bm.bookmarkable_id),
                                String(bm.title || bm.fancy_title || "收藏话题"),
                                floorNum
                              );
                            }}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="truncate text-[13.6px] font-semibold"
                                style={{ color: "var(--ink-primary)" }}
                              >
                                {bm.title || bm.fancy_title || "收藏话题"}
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
                              onClick={() => setEditingBookmarkRow(bm)}
                              className="lindo-interactive rounded-full p-1.5"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <LinDoIcons.Edit size={13.5} />
                            </button>
                            <button
                              type="button"
                              title="移除书签"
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
                    {bookmarksError && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--error-fg)",
                        }}
                      >
                        <span>{bookmarksError.message}</span>
                        <div className="flex items-center gap-2">
                          {resolveVerifyRecoveryLabel(bookmarksError) && onTriggerVerify && (
                            <button
                              type="button"
                              onClick={onTriggerVerify}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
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
                            onClick={() => setSubRetryNonce((n) => n + 1)}
                            className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: "var(--card-surface)",
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--hairline)",
                            }}
                          >
                            重试
                          </button>
                        </div>
                      </div>
                    )}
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
                              const res = await fetchUserBookmarksPage(currentUser.username, nextPage);
                              ingestBookmarkNamesIntoHistory(
                                currentUser.username,
                                res.bookmarks.map((b: any) => b?.name)
                              );
                              setBookmarks((prev) => {
                                const seen = new Set(prev.map((x) => x.id));
                                return [...prev, ...res.bookmarks.filter((x) => !seen.has(x.id))];
                              });
                              setBookmarksPage(nextPage);
                              setBookmarksHasMore(res.hasMore);
                            } catch (err: any) {
                              setBookmarksError(classifyVerifyRecoveryError(err, "加载更多书签失败，请重试"));
                            } finally {
                              setLoadingMoreBookmarks(false);
                            }
                          }}
                          className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                          style={{ color: "var(--active-chip-text)" }}
                        >
                          {loadingMoreBookmarks
                            ? "正在加载..."
                            : bookmarksError
                              ? "重试加载更多书签"
                              : "加载更多书签"}
                        </button>
                      </div>
                    )}
                    {editingBookmarkRow && (
                      <BookmarkReminderModal
                        postId={Number(editingBookmarkRow.bookmarkable_id || editingBookmarkRow.topic_id || 0)}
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
                        initialName={editingBookmarkRow.name ? String(editingBookmarkRow.name) : null}
                        initialReminderAt={
                          editingBookmarkRow.reminder_at ? String(editingBookmarkRow.reminder_at) : null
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
                  </>
                )
              ) : subSheet === "history" ? (
                (() => {
                  const mergedMap = new Map<number, SearchableHistoryItem>();

                  // 1. 优先展示本次/本地真实访问记录（含完整标题、作者、分类、时间）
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

                  // 2. 合并服务端跨设备 `/read.json` 完整阅读历史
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

                  // 3. 仅补全当前已知真实标题的条目（绝不展示无意义的「话题 #3187333」裸编号！）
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
                        <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                          <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                            {historyError.message}
                          </p>
                          <div className="mt-3 flex items-center gap-2">
                            {resolveVerifyRecoveryLabel(historyError) && onTriggerVerify && (
                              <button
                                type="button"
                                onClick={onTriggerVerify}
                                className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }}
                              >
                                {resolveVerifyRecoveryLabel(historyError)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSubRetryNonce((n) => n + 1)}
                              className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                              style={
                                resolveVerifyRecoveryLabel(historyError) && onTriggerVerify
                                  ? {
                                      backgroundColor: "var(--subtle-surface)",
                                      color: "var(--ink-primary)",
                                      border: "0.5px solid var(--hairline)",
                                    }
                                  : {
                                      backgroundColor: "var(--publish-btn-bg)",
                                      color: "var(--publish-btn-fg)",
                                    }
                              }
                            >
                              重试
                            </button>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div
                        className="flex h-full flex-col items-center justify-center gap-2 p-10 text-center text-[13px]"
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
                      {historyError && (
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                          style={{
                            backgroundColor: "var(--subtle-surface)",
                            color: "var(--error-fg)",
                          }}
                        >
                          <span>{historyError.message}</span>
                          <div className="flex items-center gap-2">
                            {resolveVerifyRecoveryLabel(historyError) && onTriggerVerify && (
                              <button
                                type="button"
                                onClick={onTriggerVerify}
                                className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }}
                              >
                                {resolveVerifyRecoveryLabel(historyError)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSubRetryNonce((n) => n + 1)}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: "var(--card-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              重试
                            </button>
                          </div>
                        </div>
                      )}
                      {displayHistory.map((h) => {
                        const cv = resolveCategoryVisual(
                          h.categoryName || "",
                          h.categoryColorHex
                        );
                        return (
                          <button
                            key={h.topicId}
                            type="button"
                            onClick={() => {
                              setSubSheet(null);
                              onOpenTopicById(h.topicId, h.title, h.resumeFloor);
                            }}
                            className="cursor-pointer flex w-full items-start gap-3 px-4 py-3 text-left"
                          >
                            <AvatarWithFlair
                              username={h.authorUsername}
                              avatarTemplate={h.authorAvatar}
                              sizePx={36}
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline justify-between gap-3">
                                <span
                                  className="line-clamp-1 text-[14.5px] font-semibold leading-snug"
                                  style={{ color: "var(--ink-primary)" }}
                                >
                                  {h.title}
                                </span>
                                {h.timeIso && (
                                  <span
                                    className="shrink-0 text-[11.5px] tabular-nums"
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
                                {h.fromCloudSearch && (
                                  <span
                                    className="rounded px-1.5 py-[0.5px] text-[10.5px] font-medium"
                                    style={{
                                      backgroundColor: "var(--subtle-surface)",
                                      color: "var(--ink-tertiary)",
                                    }}
                                  >
                                    更早记录
                                  </span>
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
                                setHistoryError(classifyVerifyRecoveryError(err, "加载更早浏览记录失败，请重试"));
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
                })()
              ) : subSheet === "drafts" ? (
                (() => {
                  const matchKey = (draft: LocalDraftRecord | CloudDraftItem, key: string) => {
                    if (draft.action === "REPLY" && draft.topicId) return `reply_${draft.topicId}_${draft.replyToPostNumber ?? 0}`;
                    if (draft.action === "EDIT" && draft.postId) return `edit_${draft.postId}`;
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
                    // Separate local drafts can now address the same floor after an in-place retarget.
                    const rowKey = mergedMap.has(ck) ? `local:${ld.key}` : ck;
                    mergedMap.set(rowKey, { canonicalKey: rowKey, local: ld });
                  }
                  for (const cd of cloudDrafts) {
                    const ck = matchKey(cd, cd.draftKey);
                    const prev = mergedMap.get(ck);
                    if (prev) {
                      prev.cloud = cd;
                    } else {
                      mergedMap.set(ck, { canonicalKey: ck, cloud: cd });
                    }
                  }
                  const mergedRows = Array.from(mergedMap.values());

                  if (mergedRows.length === 0) {
                    if (draftsError) {
                      return (
                        <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                          <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                            {draftsError.message}
                          </p>
                          <div className="mt-3 flex items-center gap-2">
                            {resolveVerifyRecoveryLabel(draftsError) && onTriggerVerify && (
                              <button
                                type="button"
                                onClick={onTriggerVerify}
                                className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }}
                              >
                                {resolveVerifyRecoveryLabel(draftsError)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSubRetryNonce((n) => n + 1)}
                              className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                              style={
                                resolveVerifyRecoveryLabel(draftsError) && onTriggerVerify
                                  ? {
                                      backgroundColor: "var(--subtle-surface)",
                                      color: "var(--ink-primary)",
                                      border: "0.5px solid var(--hairline)",
                                    }
                                  : {
                                      backgroundColor: "var(--publish-btn-bg)",
                                      color: "var(--publish-btn-fg)",
                                    }
                              }
                            >
                              重试
                            </button>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div className="p-10 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                        暂无草稿记录
                      </div>
                    );
                  }

                  return (
                    <>
                      {draftsError && (
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                          style={{
                            backgroundColor: "var(--subtle-surface)",
                            color: "var(--error-fg)",
                          }}
                        >
                          <span>{draftsError.message}</span>
                          <div className="flex items-center gap-2">
                            {resolveVerifyRecoveryLabel(draftsError) && onTriggerVerify && (
                              <button
                                type="button"
                                onClick={onTriggerVerify}
                                className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }}
                              >
                                {resolveVerifyRecoveryLabel(draftsError)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSubRetryNonce((n) => n + 1)}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: "var(--card-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              重试
                            </button>
                          </div>
                        </div>
                      )}
                      {mergedRows.map((row) => {
                        const isPm = row.cloud?.action === "PRIVATE_MESSAGE";
                        const primaryTitle =
                          row.local?.title ||
                          row.cloud?.title ||
                          (isPm
                            ? row.cloud?.recipients
                              ? `私信给 ${row.cloud.recipients}`
                              : "站内私信草稿"
                            : row.local?.topicId || row.cloud?.topicId
                              ? `回复话题 #${row.local?.topicId || row.cloud?.topicId}`
                              : "未命名新话题");
                        const primaryRaw = row.local?.raw || row.cloud?.raw || "";
                        const badgeText =
                          row.local && row.cloud
                            ? "本地 + 云端"
                            : row.local
                              ? "本地"
                              : "云端";
                        return (
                          <div
                            key={row.canonicalKey}
                            className="flex items-center justify-between gap-3 px-4 py-3"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSubSheet(null);
                                if (isPm && onOpenMessages) {
                                  onOpenMessages();
                                  return;
                                }
                                const src = row.local;
                                const csrc = row.cloud;
                                const action: "NEW_TOPIC" | "REPLY" | "EDIT" =
                                  src?.action ??
                                  (csrc?.action === "EDIT"
                                    ? "EDIT"
                                    : csrc?.action === "REPLY"
                                      ? "REPLY"
                                      : "NEW_TOPIC");
                                onResumeComposerDraft({
                                  action,
                                  topicId: src?.topicId ?? csrc?.topicId ?? undefined,
                                  postId: src?.postId ?? csrc?.postId ?? undefined,
                                  replyToPostNumber:
                                    src?.replyToPostNumber ?? csrc?.replyToPostNumber ?? undefined,
                                  initialCategoryId:
                                    src?.categoryId ?? csrc?.categoryId ?? undefined,
                                  initialTitle: src?.title ?? csrc?.title ?? "",
                                  initialRaw: src?.raw ?? csrc?.raw ?? "",
                                  initialTags: src?.tags ?? csrc?.tags ?? [],
                                  draftKeyOverride: src?.key ?? (action === "EDIT" ? csrc?.draftKey : undefined),
                                });
                              }}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-semibold"
                                  style={
                                    row.cloud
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
                            <button
                              type="button"
                              title="删除草稿"
                              onClick={async () => {
                                try {
                                  if (row.local) {
                                    await deleteLocalDraftInRust(row.local.key).catch(() => {});
                                    onDraftsChanged();
                                  }
                                  if (row.cloud) {
                                    await deleteCloudDraft(row.cloud.draftKey, row.cloud.sequence);
                                    setCloudDrafts((prev) =>
                                      prev.filter((x) => x.draftKey !== row.cloud!.draftKey)
                                    );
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
                        );
                      })}
                    </>
                  );
                })()
              ) : subSheet === "activity" ? (
                activityFilter === "pending" ? (
                  activityError && pendingPosts.length === 0 ? (
                    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                      <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                        {activityError.message}
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        {resolveVerifyRecoveryLabel(activityError) && onTriggerVerify && (
                          <button
                            type="button"
                            onClick={onTriggerVerify}
                            className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                            style={{
                              backgroundColor: "var(--publish-btn-bg)",
                              color: "var(--publish-btn-fg)",
                            }}
                          >
                            {resolveVerifyRecoveryLabel(activityError)}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setSubRetryNonce((n) => n + 1)}
                          className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                          style={
                            resolveVerifyRecoveryLabel(activityError) && onTriggerVerify
                              ? {
                                  backgroundColor: "var(--subtle-surface)",
                                  color: "var(--ink-primary)",
                                  border: "0.5px solid var(--hairline)",
                                }
                              : {
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }
                          }
                        >
                          重试
                        </button>
                      </div>
                    </div>
                  ) : pendingPosts.length === 0 ? (
                    <div className="p-10 text-center">
                      <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                        暂无待审核内容
                      </p>
                      <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                        提交需社区人工审核的主帖或回复后会显示在这里，审核通过后自动公开
                      </p>
                    </div>
                  ) : (
                    <>
                      {pendingPosts.map((item) => {
                        const catMeta = item.categoryId ? findCategoryMeta(item.categoryId) : undefined;
                        const cv = catMeta ? resolveCategoryVisual(catMeta.name, catMeta.colorHex) : null;
                        const isReplyPending = Boolean(item.topicId && item.topicId > 0);
                        const isExpanded = expandedPendingId === item.id;
                        return (
                          <button
                            key={`pending_${item.id}`}
                            type="button"
                            onClick={() => {
                              if (isReplyPending && item.topicId) {
                                setSubSheet(null);
                                onOpenTopicById(item.topicId, item.title || "待审核话题", 1);
                              } else {
                                setExpandedPendingId((prev) => (prev === item.id ? null : item.id));
                              }
                            }}
                            className="cursor-pointer flex w-full flex-col px-4 py-3 text-left transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-semibold"
                                  style={{
                                    backgroundColor: "color-mix(in srgb, var(--brand-gold) 18%, transparent)",
                                    color: "var(--brand-gold)",
                                  }}
                                >
                                  审核中
                                </span>
                                <span
                                  className="truncate text-[13.6px] font-semibold"
                                  style={{ color: "var(--ink-primary)" }}
                                >
                                  {item.title || (isReplyPending ? `回复话题 #${item.topicId}` : "待审核新话题")}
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
                              <span>{isReplyPending ? "回复待审核 · 点击查看原帖" : "新话题待审核 · 点击展开预览"}</span>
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
                ) : activityError && activities.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                    <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                      {activityError.message}
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      {resolveVerifyRecoveryLabel(activityError) && onTriggerVerify && (
                        <button
                          type="button"
                          onClick={onTriggerVerify}
                          className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: "var(--publish-btn-bg)",
                            color: "var(--publish-btn-fg)",
                          }}
                        >
                          {resolveVerifyRecoveryLabel(activityError)}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSubRetryNonce((n) => n + 1)}
                        className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={
                          resolveVerifyRecoveryLabel(activityError) && onTriggerVerify
                            ? {
                                backgroundColor: "var(--subtle-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }
                            : {
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }
                        }
                      >
                        重试
                      </button>
                    </div>
                  </div>
                ) : activities.length === 0 ? (
                  <div className="p-10 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                    暂无相关社区动态
                  </div>
                ) : (
                  <>
                    {activities.map((act: any, idx: number) => {
                      const catId = act.category_id ? Number(act.category_id) : undefined;
                      const catMeta = catId ? findCategoryMeta(catId) : undefined;
                      const cv = catMeta ? resolveCategoryVisual(catMeta.name, catMeta.colorHex) : null;
                      const postNum = Number(act.post_number || 1);
                      return (
                        <button
                          key={`${act.topic_id}_${act.post_number}_${idx}`}
                          type="button"
                          onClick={() => {
                            setSubSheet(null);
                            onOpenTopicById(
                              Number(act.topic_id),
                              String(act.title || "社区动态"),
                              postNum
                            );
                          }}
                          className="cursor-pointer flex w-full flex-col px-4 py-3 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="truncate text-[13.6px] font-semibold"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {act.title}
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
                    {activityError && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--error-fg)",
                        }}
                      >
                        <span>{activityError.message}</span>
                        <div className="flex items-center gap-2">
                          {resolveVerifyRecoveryLabel(activityError) && onTriggerVerify && (
                            <button
                              type="button"
                              onClick={onTriggerVerify}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                              style={{
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }}
                            >
                              {resolveVerifyRecoveryLabel(activityError)}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSubRetryNonce((n) => n + 1)}
                            className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: "var(--card-surface)",
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--hairline)",
                            }}
                          >
                            重试
                          </button>
                        </div>
                      </div>
                    )}
                    {activityHasMore && (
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
                                activities.length
                              );
                              setActivities((prev) => [...prev, ...more]);
                              setActivityHasMore(more.length >= 25);
                            } catch (err: any) {
                              setActivityError(classifyVerifyRecoveryError(err, "加载更多动态失败，请重试"));
                            } finally {
                              setLoadingMoreActivity(false);
                            }
                          }}
                          className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                          style={{ color: "var(--active-chip-text)" }}
                        >
                          {loadingMoreActivity
                            ? "正在加载..."
                            : activityError
                              ? "重试加载更多动态"
                              : "加载更多动态"}
                        </button>
                      </div>
                    )}
                  </>
                )
              ) : subSheet === "follows" ? (
                followsError && followUsers.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                    <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                      {followsError.message}
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      {resolveVerifyRecoveryLabel(followsError) && onTriggerVerify && (
                        <button
                          type="button"
                          onClick={onTriggerVerify}
                          className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: "var(--publish-btn-bg)",
                            color: "var(--publish-btn-fg)",
                          }}
                        >
                          {resolveVerifyRecoveryLabel(followsError)}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSubRetryNonce((n) => n + 1)}
                        className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={
                          resolveVerifyRecoveryLabel(followsError) && onTriggerVerify
                            ? {
                                backgroundColor: "var(--subtle-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }
                            : {
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }
                        }
                      >
                        重试
                      </button>
                    </div>
                  </div>
                ) : followUsers.length === 0 ? (
                  <div className="p-10 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                    {followTab === "following" ? "暂未关注任何社区成员" : "暂无粉丝记录"}
                  </div>
                ) : (
                  <>
                    {followsError && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--error-fg)",
                        }}
                      >
                        <span>{followsError.message}</span>
                        <div className="flex items-center gap-2">
                          {resolveVerifyRecoveryLabel(followsError) && onTriggerVerify && (
                            <button
                              type="button"
                              onClick={onTriggerVerify}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                              style={{
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }}
                            >
                              {resolveVerifyRecoveryLabel(followsError)}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSubRetryNonce((n) => n + 1)}
                            className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: "var(--card-surface)",
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--hairline)",
                            }}
                          >
                            重试
                          </button>
                        </div>
                      </div>
                    )}
                    {followUsers.map((fu) => (
                    <div
                      key={fu.username}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSubSheet(null);
                          onInspectUser(fu.username);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                      >
                        <AvatarWithFlair
                          username={fu.username}
                          avatarTemplate={fu.avatarTemplate}
                          animatedAvatar={fu.animatedAvatar}
                          sizePx={36}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            <span className="truncate">{fu.displayName}</span>
                            <span
                              className="text-[11.5px] font-normal"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              @{fu.username}
                            </span>
                            {fu.trustLevel != null && (
                              <span
                                className="rounded px-1.5 py-[0.5px] text-[10.2px] font-medium tabular-nums"
                                style={{
                                  backgroundColor: "var(--subtle-surface)",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--hairline)",
                                }}
                              >
                                Lv.{fu.trustLevel}
                              </span>
                            )}
                            {fu.title && (
                              <span
                                className="truncate rounded px-1.5 py-[0.5px] text-[10.2px] font-medium"
                                style={{
                                  backgroundColor: "var(--active-chip-bg)",
                                  color: "var(--brand-gold)",
                                }}
                              >
                                {fu.title}
                              </span>
                            )}
                          </div>
                          {fu.bio && (
                            <div
                              className="mt-0.5 truncate text-[11.5px]"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              {fu.bio}
                            </div>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const nextState = !fu.isFollowing;
                          try {
                            await toggleFollowUser(fu.username, nextState);
                            setFollowUsers((prev) =>
                              prev.map((x) =>
                                x.username === fu.username
                                  ? { ...x, isFollowing: nextState }
                                  : x
                              )
                            );
                          } catch {
                            setToast("关注状态更新失败");
                          }
                        }}
                        className="shrink-0 rounded-full px-3 py-1 text-[12px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: fu.isFollowing
                            ? "var(--subtle-surface)"
                            : "var(--publish-btn-bg)",
                          border: "0.5px solid var(--hairline)",
                          color: fu.isFollowing
                            ? "var(--ink-secondary)"
                            : "var(--publish-btn-fg)",
                        }}
                      >
                        {fu.isFollowing ? "已关注" : "回关"}
                      </button>
                    </div>
                    ))}
                  </>
                )
              ) : subSheet === "badges" ? (
                (() => {
                  if (badgesError && badges.length === 0) {
                    return (
                      <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                        <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                          {badgesError.message}
                        </p>
                        <div className="mt-3 flex items-center gap-2">
                          {resolveVerifyRecoveryLabel(badgesError) && onTriggerVerify && (
                            <button
                              type="button"
                              onClick={onTriggerVerify}
                              className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                              style={{
                                backgroundColor: "var(--publish-btn-bg)",
                                color: "var(--publish-btn-fg)",
                              }}
                            >
                              {resolveVerifyRecoveryLabel(badgesError)}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSubRetryNonce((n) => n + 1)}
                            className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                            style={
                              resolveVerifyRecoveryLabel(badgesError) && onTriggerVerify
                                ? {
                                    backgroundColor: "var(--subtle-surface)",
                                    color: "var(--ink-primary)",
                                    border: "0.5px solid var(--hairline)",
                                  }
                                : {
                                    backgroundColor: "var(--publish-btn-bg)",
                                    color: "var(--publish-btn-fg)",
                                  }
                            }
                          >
                            重试
                          </button>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <>
                      {badgesError && (
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                          style={{
                            backgroundColor: "var(--subtle-surface)",
                            color: "var(--error-fg)",
                          }}
                        >
                          <span>{badgesError.message}</span>
                          <div className="flex items-center gap-2">
                            {resolveVerifyRecoveryLabel(badgesError) && onTriggerVerify && (
                              <button
                                type="button"
                                onClick={onTriggerVerify}
                                className="rounded-full px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: "var(--publish-btn-bg)",
                                  color: "var(--publish-btn-fg)",
                                }}
                              >
                                {resolveVerifyRecoveryLabel(badgesError)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSubRetryNonce((n) => n + 1)}
                              className="rounded-full px-3 py-0.5 text-[11.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: "var(--card-surface)",
                                color: "var(--ink-primary)",
                                border: "0.5px solid var(--hairline)",
                              }}
                            >
                              重试
                            </button>
                          </div>
                        </div>
                      )}
                      {filteredBadges.length === 0 ? (
                        <div className="p-10 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                          暂无匹配的徽章数据
                        </div>
                      ) : (
                      <div className="grid grid-cols-2 gap-2.5 p-4 border-b-0">
                      {filteredBadges.map((b: any) => {
                        const isCurrentTitle =
                          Boolean(currentUser?.userTitle) && currentUser?.userTitle === b.name;
                        const isEarned = badgeTab === "mine" || earnedBadgeIds.has(Number(b.id ?? 0));
                        const canWearTitle = Boolean(isEarned && b.allow_title && currentUser);
                        const mappedBadge: GrantedBadge = {
                          id: Number(b.id ?? 0),
                          name: String(b.name || ""),
                          description: String(b.description || ""),
                          longDescription: b.long_description ? String(b.long_description) : undefined,
                          badgeTypeId: Number(b.badge_type_id ?? 3),
                          icon: b.icon ?? null,
                          imageUrl: b.image_url ?? b.image ?? null,
                          grantCount: Number(b.grant_count ?? 0),
                          allowTitle: Boolean(b.allow_title),
                          count: Number(b.count ?? 1),
                          isEarned,
                        };
                        return (
                          <div
                            key={`${b.id}_${b.user_badge_id || 0}`}
                            onClick={() => onInspectBadge?.(mappedBadge)}
                            className="lindo-interactive group flex flex-col justify-between rounded-xl p-3 cursor-pointer"
                            style={{
                              backgroundColor: "var(--subtle-surface)",
                              border: "0.5px solid var(--hairline)",
                            }}
                          >
                            {/* 顶栏：左侧徽章图标+名称，右侧紧凑「佩戴中 / 设为头衔」胶囊 + 获取人数（绝不撑高底栏！） */}
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-bold"
                                style={{ color: "var(--ink-primary)" }}
                              >
                                <OfficialBadgeIcon badge={mappedBadge} size={16} />
                                <span className="truncate">{b.name}</span>
                              </span>

                              <div className="flex shrink-0 items-center gap-1.5">
                                {canWearTitle && (
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      if (!currentUser) return;
                                      try {
                                        await updateUserProfileInfo(currentUser.username, {
                                          title: isCurrentTitle ? "" : String(b.name),
                                        });
                                        await refreshCurrentUserSession().catch(() => {});
                                        onProfileUpdated();
                                        setToast(
                                          isCurrentTitle ? "已取消佩戴头衔" : `已佩戴头衔「${b.name}」`
                                        );
                                      } catch {
                                        setToast("设置头衔失败");
                                      }
                                    }}
                                    className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold transition-opacity cursor-pointer"
                                    style={{
                                      backgroundColor: isCurrentTitle
                                        ? "var(--active-chip-bg)"
                                        : "var(--card-surface)",
                                      color: isCurrentTitle
                                        ? "var(--active-chip-text)"
                                        : "var(--ink-secondary)",
                                      border: "0.5px solid var(--hairline)",
                                    }}
                                  >
                                    {isCurrentTitle ? "佩戴中" : "佩戴头衔"}
                                  </button>
                                )}
                                {b.grant_count > 0 && (
                                  <span
                                    className="text-[10.5px] tabular-nums"
                                    style={{ color: "var(--ink-tertiary)" }}
                                  >
                                    {formatCompactCount(b.grant_count)} 人
                                  </span>
                                )}
                              </div>
                            </div>

                            <SafeForumExcerptHtml
                              html={b.description || "社区荣誉徽章"}
                              className="lindo-excerpt-html mt-1.5 line-clamp-2 min-h-[34px] text-[11.5px] leading-[1.45]"
                              style={{ color: "var(--ink-secondary)" }}
                            />
                          </div>
                        );
                      })}
                      </div>
                      )}
                    </>
                  );
                })()
              ) : subSheet === "diagnostics" ? (
                (() => {
                  const warnOrErrCount = allDiagEntries.filter(
                    (e) => e.level === "ERROR" || e.level === "WARN" || e.category === "ERROR"
                  ).length;
                  const countFor = (k: DiagCategory | "ALL") => {
                    if (k === "ALL") return allDiagEntries.length;
                    if (k === "ERROR") return warnOrErrCount;
                    return allDiagEntries.filter((e) => e.category === k).length;
                  };
                  const formatDuration = (ms?: number | null): string | null => {
                    if (typeof ms !== "number" || Number.isNaN(ms)) return null;
                    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
                  };
                  const parseEntryVisual = (entry: (typeof allDiagEntries)[number]) => {
                    if (entry.method && entry.path) {
                      const rawPath = entry.path;
                      const base = rawPath.split("?")[0] || "/";
                      const query = rawPath.includes("?") ? rawPath.slice(base.length + 1) : "";
                      const cleanPath =
                        !query || query === "no_definitions=true"
                          ? base
                          : rawPath.length > 62
                            ? `${base}?…`
                            : rawPath;
                      return {
                        isHttp: true,
                        method: entry.method,
                        cleanPath,
                        title: cleanPath,
                        statusCode: typeof entry.status === "number" ? entry.status : null,
                        latency: formatDuration(entry.durationMs),
                        subNote: entry.note || null,
                      };
                    }
                    const httpMatch = entry.summary
                      .trim()
                      .match(
                        /^(GET|POST|PUT|DELETE|PATCH|HEAD)\s+https?:\/\/linux\.do([^\s]*)\s+->\s+HTTP\s+(\d+)(?:\s*\(([^)]*)\))?$/i
                      );
                    if (httpMatch) {
                      const method = httpMatch[1].toUpperCase();
                      const fullPath = httpMatch[2] || "/";
                      const base = fullPath.split("?")[0] || "/";
                      const query = fullPath.includes("?") ? fullPath.slice(base.length + 1) : "";
                      const cleanPath =
                        query === "no_definitions=true" || !query
                          ? base
                          : fullPath.length > 62
                            ? `${base}?…`
                            : fullPath;
                      const statusCode = Number.parseInt(httpMatch[3], 10);
                      const paren = (httpMatch[4] || "").trim();
                      const msMatch = paren.match(/(\d+)ms$/i);
                      const latency = formatDuration(msMatch ? Number.parseInt(msMatch[1], 10) : null);
                      const notePart = paren.replace(/,?\s*\d+ms$/i, "").trim();
                      return {
                        isHttp: true,
                        method,
                        cleanPath,
                        title: cleanPath,
                        statusCode: Number.isNaN(statusCode) ? null : statusCode,
                        latency,
                        subNote: notePart || null,
                      };
                    }
                    const ipcErrMatch = entry.summary
                      .trim()
                      .match(
                        /^(GET|POST|PUT|DELETE|PATCH|HEAD)\s+https?:\/\/linux\.do([^\s]*)\s+调用异常\s*\((\d+)ms\)$/i
                      );
                    if (ipcErrMatch) {
                      return {
                        isHttp: true,
                        method: ipcErrMatch[1].toUpperCase(),
                        cleanPath: ipcErrMatch[2] || "/",
                        title: ipcErrMatch[2] || "/",
                        statusCode: null as number | null,
                        latency: formatDuration(Number.parseInt(ipcErrMatch[3], 10)),
                        subNote: entry.note || entry.detail?.split("\n")[0] || "网络调用异常",
                      };
                    }
                    return {
                      isHttp: false,
                      method: null as string | null,
                      cleanPath: null as string | null,
                      title: entry.summary.replace(/^https?:\/\/linux\.do/i, ""),
                      statusCode: null as number | null,
                      latency: formatDuration(entry.durationMs),
                      subNote: entry.note || null,
                    };
                  };

                  const cooldownSecs = diagSnapshot?.rateLimitRemainMs
                    ? Math.ceil(diagSnapshot.rateLimitRemainMs / 1000)
                    : 0;

                  return (
                    <div className="flex h-full flex-col">
                      {/* 1. 极简下划线标签栏 + 右侧无框快速检索（去胶囊堆砌，对齐 Lindo 冷静排版） */}
                      <div className="lindo-hairline-b flex h-[38px] shrink-0 items-center justify-between gap-3 px-5">
                        <div className="no-scrollbar flex h-full items-center gap-4 overflow-x-auto">
                          {(
                            [
                              ["ALL", "全部"],
                              ["NETWORK", "网络"],
                              ["AUTH", "验证"],
                              ["ERROR", "告警"],
                              ["SYSTEM", "系统"],
                            ] as const
                          ).map(([k, label]) => {
                            const active = diagFilter === k;
                            const cnt = countFor(k);
                            return (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setDiagFilter(k)}
                                className="relative flex h-full shrink-0 select-none items-center gap-1 text-[12.5px] transition-colors cursor-pointer"
                                style={{
                                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                                  fontWeight: active ? 600 : 400,
                                }}
                              >
                                <span className="lindo-tab-label" data-label={label}>
                                  <span>{label}</span>
                                </span>
                                {cnt > 0 && (
                                  <span className="text-[11px] tabular-nums opacity-65">{cnt}</span>
                                )}
                                {active && (
                                  <span
                                    className="absolute right-0 bottom-0 left-0 h-[1.5px] rounded-full"
                                    style={{ backgroundColor: "var(--ink-primary)" }}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex w-[164px] shrink-0 items-center gap-1.5">
                          <LinDoIcons.Search
                            size={12.5}
                            className="shrink-0 opacity-55"
                            style={{ color: "var(--ink-tertiary)" }}
                          />
                          <input
                            type="text"
                            {...diagQueryInput.inputProps}
                            placeholder="筛选路径或状态…"
                            className="w-full min-w-0 bg-transparent text-[12px] outline-none placeholder:opacity-55"
                            style={{ color: "var(--ink-primary)" }}
                          />
                          {diagQueryInput.inputValue && (
                            <button
                              type="button"
                              onClick={() => diagQueryInput.setDirect("")}
                              className="shrink-0 opacity-60 hover:opacity-100 cursor-pointer"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <LinDoIcons.Close size={11} />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 2. 极简排版日志流：零多余色块胶囊，点击任意行展开完整工程现场 */}
                      <div className="lindo-scroll flex-1 min-h-0">
                        {foldedDiagEntries.length === 0 ? (
                          <div
                            className="flex h-full flex-col items-center justify-center py-20 text-[12.5px]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <span>{diagQueryInput.inputValue ? "没有匹配的日志记录" : "暂无运行日志"}</span>
                          </div>
                        ) : (
                          <div>
                            {foldedDiagEntries.map(({ entry, repeatCount }, idx) => {
                              const isExpanded = expandedDiagId === entry.id;
                              const parsed = parseEntryVisual(entry);
                              const dotColor =
                                entry.level === "ERROR"
                                  ? "var(--error-fg)"
                                  : entry.level === "WARN"
                                    ? "#E5940A"
                                    : "color-mix(in srgb, var(--ink-tertiary) 45%, transparent)";
                              const statusColor =
                                parsed.statusCode !== null
                                  ? parsed.statusCode >= 500
                                    ? "var(--error-fg)"
                                    : parsed.statusCode >= 400
                                      ? "#E5940A"
                                      : "var(--ink-tertiary)"
                                  : "var(--ink-tertiary)";

                              let shortTime = entry.timestampIso;
                              let fullTime = entry.timestampIso;
                              try {
                                const d = new Date(entry.timestampIso);
                                if (!Number.isNaN(d.getTime())) {
                                  const pad = (n: number) => String(n).padStart(2, "0");
                                  shortTime = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(
                                    d.getSeconds()
                                  )}`;
                                  fullTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(
                                    d.getDate()
                                  )} ${shortTime}`;
                                }
                              } catch {}

                              return (
                                <React.Fragment key={entry.id}>
                                  <div
                                    onClick={() =>
                                      setExpandedDiagId((prev) =>
                                        prev === entry.id ? null : entry.id
                                      )
                                    }
                                    className="lindo-interactive px-5 py-2.5 transition-colors cursor-pointer"
                                  >
                                    <div className="flex items-start gap-2.5">
                                      <span
                                        className="mt-[7px] h-[5px] w-[5px] shrink-0 rounded-full"
                                        style={{ backgroundColor: dotColor }}
                                      />

                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-baseline justify-between gap-3">
                                          <div className="flex min-w-0 items-baseline gap-2">
                                            {parsed.isHttp && parsed.method ? (
                                              <>
                                                <span
                                                  className="w-[34px] shrink-0 text-[11px] font-semibold"
                                                  style={{
                                                    fontFamily: "var(--font-mono)",
                                                    color: "var(--ink-tertiary)",
                                                  }}
                                                >
                                                  {parsed.method}
                                                </span>
                                                <span
                                                  className="truncate text-[12.5px] leading-[1.45]"
                                                  style={{
                                                    fontFamily: "var(--font-mono)",
                                                    color: "var(--ink-primary)",
                                                  }}
                                                >
                                                  {parsed.cleanPath}
                                                </span>
                                              </>
                                            ) : (
                                              <span
                                                className="truncate text-[13px] leading-[1.45]"
                                                style={{ color: "var(--ink-primary)" }}
                                              >
                                                {parsed.title}
                                              </span>
                                            )}
                                            {repeatCount > 1 && (
                                              <span
                                                className="shrink-0 text-[11px] tabular-nums"
                                                style={{ color: "var(--ink-tertiary)" }}
                                              >
                                                ×{repeatCount}
                                              </span>
                                            )}
                                          </div>

                                          <div
                                            className="flex shrink-0 items-baseline gap-2.5 text-[11.5px] tabular-nums"
                                            style={{
                                              fontFamily: "var(--font-mono)",
                                              color: "var(--ink-tertiary)",
                                            }}
                                          >
                                            {parsed.statusCode !== null && (
                                              <span
                                                className="font-medium"
                                                style={{ color: statusColor }}
                                              >
                                                {parsed.statusCode}
                                              </span>
                                            )}
                                            {parsed.latency && <span>{parsed.latency}</span>}
                                            <span title={fullTime}>{shortTime}</span>
                                          </div>
                                        </div>

                                        {parsed.subNote && (
                                          <div
                                            className="mt-0.5 truncate text-[11.5px] leading-[1.4]"
                                            style={{
                                              color: "var(--ink-tertiary)",
                                              paddingLeft: parsed.isHttp && parsed.method ? "42px" : 0,
                                            }}
                                          >
                                            {parsed.subNote}
                                          </div>
                                        )}

                                        {isExpanded && (
                                          <div
                                            onClick={(e) => e.stopPropagation()}
                                            className="mt-2 rounded-lg px-3 py-2.5"
                                            style={{
                                              backgroundColor: "var(--subtle-surface)",
                                            }}
                                          >
                                            <div className="flex items-center justify-between gap-2 pb-1.5">
                                              <span
                                                className="text-[11px] tabular-nums"
                                                style={{
                                                  fontFamily: "var(--font-mono)",
                                                  color: "var(--ink-tertiary)",
                                                }}
                                              >
                                                {fullTime} · {entry.level} · {entry.category}/{entry.tag}
                                              </span>
                                            </div>
                                            <div
                                              className="lindo-selectable text-[11.5px] leading-[1.55] break-all"
                                              style={{
                                                fontFamily: "var(--font-mono)",
                                                color: "var(--ink-primary)",
                                              }}
                                            >
                                              {entry.summary}
                                            </div>
                                            {entry.detail && (
                                              <pre
                                                className="lindo-selectable mt-1.5 border-t pt-1.5 text-[11px] leading-[1.6] whitespace-pre-wrap break-all"
                                                style={{
                                                  fontFamily: "var(--font-mono)",
                                                  borderColor: "var(--hairline-soft)",
                                                  color: "var(--ink-secondary)",
                                                }}
                                              >
                                                {entry.detail}
                                              </pre>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                  {idx < foldedDiagEntries.length - 1 && (
                                    <div
                                      className="mx-5 h-[0.5px]"
                                      style={{ backgroundColor: "var(--hairline-soft)" }}
                                    />
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* 3. 克制底栏：实时运行态摘要 + 脱敏说明（纯文本，零胶囊） */}
                      <div
                        className="lindo-hairline-t flex h-[30px] shrink-0 items-center justify-between gap-3 px-5 text-[11px] tabular-nums"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <span className="truncate">
                          {isAuthorized && currentUser?.username
                            ? `@${currentUser.username}`
                            : isAuthorized
                              ? "已登录"
                              : "访客模式"}
                          {diagSnapshot && (
                            <>
                              {" · "}
                              {diagSnapshot.hasCookieT ? "_t" : "无_t"}
                              {" / "}
                              {diagSnapshot.hasCfClearance ? "cf" : "无cf"}
                              {diagSnapshot.mediaCacheEntries > 0
                                ? ` · 缓存 ${diagSnapshot.mediaCacheEntries}`
                                : ""}
                            </>
                          )}
                          {cooldownSecs > 0 && (
                            <span style={{ color: "#E5940A" }}> · 冷却 {cooldownSecs}s</span>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="space-y-3 p-6 text-center">
                  <BrandMarkIcon sizePx={56} alt="Lindo" className="mx-auto" />
                  <div className="text-[17px] font-bold" style={{ color: "var(--ink-primary)" }}>
                    Lindo Desktop v{updateInfo?.currentVersion || DESKTOP_APP_VERSION}
                  </div>
                  <p className="text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
                    LINUX DO 第三方原生桌面客户端 · 真诚 · 友善 · 团结 · 专业
                  </p>
                  <p
                    className="mx-auto max-w-[360px] text-[12px] leading-relaxed"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    问题与建议反馈：请站内搜索 @{LINDO_AUTHOR_USERNAME} 进行私信，或在 GitHub 提交 Issue
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => openUrl("https://github.com/lucaslus/LinDo")}
                      className="lindo-interactive rounded-full px-4 py-1.5 text-[12.5px]"
                      style={{
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      项目主页
                    </button>
                    <button
                      type="button"
                      onClick={() => openUrl("https://github.com/lucaslus/LinDo/issues")}
                      className="lindo-interactive rounded-full px-4 py-1.5 text-[12.5px]"
                      style={{
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      GitHub Issues
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showAuthorFeedback && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/62 p-4"
          onClick={() => setShowAuthorFeedback(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="lindo-feedback-dialog-title"
            className="w-full max-w-[420px] rounded-2xl p-5 shadow-2xl"
            style={{
              backgroundColor: "var(--card-surface)",
              border: "0.5px solid var(--hairline)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              id="lindo-feedback-dialog-title"
              className="text-[16px] font-bold"
              style={{ color: "var(--ink-primary)" }}
            >
              问题与建议反馈
            </div>
            <p
              className="mt-1.5 text-[12.8px] leading-relaxed"
              style={{ color: "var(--ink-secondary)" }}
            >
              欢迎通过以下方式查看更新日志、反馈问题或交流建议：
            </p>

            <div className="mt-4 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setShowAuthorFeedback(false);
                  onOpenTopicById(3328943, "Lindo 社区主贴与更新日志");
                }}
                className="lindo-interactive flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--brand-gold)",
                  }}
                >
                  <LinDoIcons.BookOpen size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-[13.8px] font-semibold leading-snug"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    社区主贴与更新日志
                  </span>
                  <span
                    className="mt-0.5 block text-[12px] leading-snug"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    应用内直接打开 Lindo 官方主贴，查看下载说明与留言反馈
                  </span>
                </span>
                <LinDoIcons.ChevronRight
                  size={15}
                  className="shrink-0"
                  style={{ color: "var(--ink-tertiary)" }}
                />
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAuthorFeedback(false);
                  if (onStartPm) {
                    onStartPm(LINDO_AUTHOR_USERNAME);
                  } else {
                    onInspectUser(LINDO_AUTHOR_USERNAME);
                  }
                }}
                className="lindo-interactive flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--brand-gold)",
                  }}
                >
                  <LinDoIcons.MessageCircle size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-[13.8px] font-semibold leading-snug"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    私信作者 @{LINDO_AUTHOR_USERNAME}
                  </span>
                  <span
                    className="mt-0.5 block text-[12px] leading-snug"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    站内原生私信直接沟通问题与建议
                  </span>
                </span>
                <LinDoIcons.ChevronRight
                  size={15}
                  className="shrink-0"
                  style={{ color: "var(--ink-tertiary)" }}
                />
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAuthorFeedback(false);
                  openUrl("https://github.com/lucaslus/LinDo/issues");
                }}
                className="lindo-interactive flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--brand-gold)",
                  }}
                >
                  <LinDoIcons.ExternalLink size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-[13.8px] font-semibold leading-snug"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    前往 GitHub Issues
                  </span>
                  <span
                    className="mt-0.5 block text-[12px] leading-snug"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    提交 Bug 复现步骤或功能建议
                  </span>
                </span>
                <LinDoIcons.ChevronRight
                  size={15}
                  className="shrink-0"
                  style={{ color: "var(--ink-tertiary)" }}
                />
              </button>
            </div>

            <div className="mt-4 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setShowAuthorFeedback(false)}
                className="lindo-interactive rounded-xl px-4 py-1.5 text-[13px] font-medium"
                style={{ color: "var(--ink-secondary)" }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className="pointer-events-none fixed bottom-8 left-1/2 z-[70] -translate-x-1/2 rounded-full px-4 py-1.5 text-[12.5px] font-medium shadow-xl"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
};

const GroupHeader: React.FC<{ title: string }> = ({ title }) => (
  <div
    className="px-5 pt-4 pb-1.5 text-[12px] font-medium"
    style={{ color: "var(--ink-tertiary)" }}
  >
    {title}
  </div>
);

function hexLuminance(hexColor: string): number {
  const clean = hexColor.replace("#", "").trim();
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** 1:1 对齐移动端 SettingsAppearanceVisual：浅色太阳、深色弯月、跟随系统左白右黑双拼圆环 */
const AppearancePreviewVisual: React.FC<{ mode: "light" | "dark" | "system" }> = ({ mode }) => {
  if (mode === "light") return <LinDoIcons.Sun size={15.5} />;
  if (mode === "dark") return <LinDoIcons.Moon size={15.5} />;
  return (
    <svg
      width={15.5}
      height={15.5}
      viewBox="0 0 16 16"
      className="inline-block shrink-0"
      aria-hidden="true"
    >
      <defs>
        <clipPath id="lindo-appearance-split-clip">
          <circle cx="8" cy="8" r="6.7" />
        </clipPath>
      </defs>
      <g clipPath="url(#lindo-appearance-split-clip)">
        <rect x="0" y="0" width="8" height="16" fill="#F5F5F5" />
        <rect x="8" y="0" width="8" height="16" fill="#17191E" />
      </g>
      <circle
        cx="8"
        cy="8"
        r="6.7"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.62"
        strokeWidth="1"
      />
    </svg>
  );
};

/** 1:1 对齐移动端 ExpandableSetting：展开时隐藏右侧折叠预览摘要，统一左对齐 52px 内缩细分割线 */
const ExpandableSetting: React.FC<{
  icon: React.ReactNode;
  title: string;
  value: string;
  extra?: React.ReactNode;
  valueVisual?: React.ReactNode;
  expanded: boolean;
  hideDivider?: boolean;
  fullWidth?: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}> = ({ icon, title, value, valueVisual, extra, expanded, hideDivider, fullWidth, onToggle, children }) => (
  <div className="relative">
    {extra && <div className="absolute right-11 top-0 z-10 flex h-12 items-center">{extra}</div>}
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="lindo-interactive flex min-h-[48px] w-full items-center justify-between px-5 py-3 text-left"
    >
      <span
        className="flex items-center gap-3.5 text-[14.5px] font-medium"
        style={{ color: "var(--ink-primary)" }}
      >
        <span className="inline-flex shrink-0" style={{ color: "var(--ink-secondary)" }}>
          {icon}
        </span>
        <span>{title}</span>
      </span>

      <span className="flex items-center gap-2 text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
        {!expanded && (
          <>
            {valueVisual ? (
              <span className="inline-flex items-center" style={{ color: "var(--ink-secondary)" }}>
                {valueVisual}
              </span>
            ) : null}
            <span className="max-w-[140px] truncate">{value}</span>
          </>
        )}
        {expanded ? <LinDoIcons.ChevronUp size={14} /> : <LinDoIcons.ChevronDown size={14} />}
      </span>
    </button>

    {expanded && <div className={`px-5 pt-1 pb-3.5 ${fullWidth ? "" : "max-w-[560px]"}`}>{children}</div>}

    {!hideDivider && (
      <div className="ml-[52px] mr-5 h-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />
    )}
  </div>
);

export function NetworkRoutingSetting({ mode, onSelect, initiallyOpen = false }: {
  initiallyOpen?: boolean;
  mode: UserPreferences["echRoutingMode"];
  onSelect: (mode: "smart_auto" | "system_default") => void;
}) {
  const { enableAnimations } = useUiVisualMode();
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [status, setStatus] = useState<EchDesktopSnapshot>();
  const [action, setAction] = useState<"idle" | "testing" | "ok" | "verify" | "limited" | "failed" | "confirm" | "clearing" | "cleared" | "clearFailed">("idle");
  const generation = useRef(0);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const selected = mode === "system_default" ? mode : "smart_auto";
  useLayoutEffect(() => {
    generation.current++;
    setAction("idle");
    return () => { generation.current++; };
  }, [selected, expanded]);
  useEffect(() => {
    if (action === "idle" || action === "testing" || action === "clearing") return;
    const timer = window.setTimeout(() => setAction("idle"), action === "confirm" ? 6000 : 3200);
    return () => window.clearTimeout(timer);
  }, [action]);
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    let updated = false;
    const unlisten = listen<EchDesktopSnapshot>("lindo://ech-updated", ({ payload }) => {
      updated = true;
      if (active) setStatus(payload);
    }).catch(() => undefined);
    void getEchStatus().then((next) => { if (active && !updated) setStatus(next); }).catch(() => {});
    return () => {
      active = false;
      void unlisten.then((remove) => remove?.());
    };
  }, [expanded]);
  async function runAction(clear: boolean) {
    if (busy.current || (!clear && status?.mode !== selected)) return;
    const request = ++generation.current;
    busy.current = true;
    setPending(true);
    setAction(clear ? "clearing" : "testing");
    try {
      if (clear) {
        await clearNetworkMemory();
        if (generation.current === request) setAction("cleared");
      } else {
        const result = await testForumConnection();
        if (generation.current !== request) return;
        setAction(result.challenge ? "verify" : result.deferred || result.status === 429 ? "limited" :
          result.status >= 200 && result.status < 300 ? "ok" : "failed");
      }
    } catch {
      if (generation.current === request) setAction(clear ? "clearFailed" : "failed");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const options = [
    { key: "smart_auto", label: "智能推荐" },
    { key: "system_default", label: "跟随系统网络" },
  ] as const satisfies ReadonlyArray<{ key: EchRoutingModePref; label: string }>;
  const labels = { idle:"测试连接", testing:"测试中", ok:"连接正常", verify:"需要验证", limited:"请求受限",
    failed:"未能连接", confirm:"取消", clearing:"清除中", cleared:"已清除记忆", clearFailed:"清除失败" };
  const success = action === "ok" || action === "cleared";
  const failure = action === "failed" || action === "clearFailed";
  const confirm = action === "confirm";
  const working = action === "testing" || action === "clearing";
  const Icon = success ? LinDoIcons.Check : confirm ? LinDoIcons.Close
    : failure || action === "verify" || action === "limited" ? LinDoIcons.AlertTriangle : LinDoIcons.WifiSpeed;
  const noSystemProxyDetected = status?.proxyOrVpnActive === false && status?.tunActive === false;
  const showNoProxySystemWarning = selected === "system_default" && noSystemProxyDetected;
  const controls = (
      <div className="lindo-route-controls">
        <SettingsSegmentedChoices options={[...options]} selected={selected} onSelect={key => { if (selected !== key) onSelect(key); }} />
        {showNoProxySystemWarning && (
          <div
            data-testid="no-proxy-system-mode-warning"
            className="mt-2 flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px]"
            style={{ background: "var(--subtle-surface)", color: "var(--ink-secondary)" }}
          >
            <span>未检测到系统代理或 VPN，关闭智能直连可能无法连接站点</span>
            <button
              type="button"
              onClick={() => onSelect("smart_auto")}
              className="lindo-interactive shrink-0 font-medium cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              切回智能推荐
            </button>
          </div>
        )}
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => confirm ? setAction("idle") : void runAction(false)}
            disabled={!confirm && (pending || status?.mode !== selected)}
            className="lindo-interactive lindo-route-test flex-1"
            style={{background: success ? "var(--solved-bg)" : "var(--subtle-surface)",
              color: success ? "var(--solved-fg)" : failure ? "var(--error-fg)" : confirm ? "var(--ink-secondary)" : "var(--accent)"}}>
            <span key={action} aria-hidden="true" className={!enableAnimations ? "inline-flex" : working ? "lindo-route-spin" : "lindo-route-icon"}>
              {(!working || !enableAnimations) && <Icon size={16}/>}
            </span>
            <span aria-live="polite">{labels[action]}</span>
          </button>
          <button type="button" disabled={pending} title="清除网络记忆" aria-label={confirm ? "确认清除网络记忆" : "清除网络记忆"}
            className="lindo-interactive lindo-route-clear" onClick={() => confirm ? void runAction(true) : setAction("confirm")}
            style={{color: confirm ? "var(--error-fg)" : "var(--ink-secondary)"}}>
            <LinDoIcons.Trash size={16}/>{confirm && "清除记忆"}
          </button>
        </div>
      </div>
  );
  if (initiallyOpen) return controls;
  return (
    <ExpandableSetting
      icon={<LinDoIcons.Globe size={19} />} title="网络设置"
      value={options.find(({ key }) => key === selected)?.label ?? ""}
      expanded={expanded} onToggle={() => setExpanded(open => !open)}
      extra={expanded && <CopyFeature id="network"/>}
    >
      {controls}
    </ExpandableSetting>
  );
}

export function VisualStyleChoices({value, onSelect}: {
  value: UserPreferences["themeStyle"];
  onSelect: (value: NonNullable<UserPreferences["themeStyle"]>) => void;
}) {
  return <SettingsSegmentedChoices
    options={[
      {key: "standard" as const, label: "标准", visual: <LinDoIcons.Sparkles size={15} />},
      {key: "lightweight" as const, label: "轻量", visual: <LinDoIcons.Layers size={15} />},
    ]}
    selected={normalizeThemeStyle(value)}
    onSelect={onSelect}
  />;
}

/** 1:1 对齐移动端 SettingsChoices：无硬描边等宽柔和圆角分段块 */
function SettingsSegmentedChoices<K extends string>({
  options,
  selected,
  onSelect,
}: {
  options: Array<{ key: K; label: string; visual?: React.ReactNode }>;
  selected: K;
  onSelect: (key: K) => void;
}) {
  const perColWidth = options.some((opt) => opt.label.length > 5) ? 144 : 124;
  return (
    <div
      role="radiogroup"
      className="grid gap-1.5"
      style={{
        gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
        maxWidth: `${options.length * perColWidth}px`,
      }}
    >
      {options.map((opt) => {
        const active = opt.key === selected;
        return (
          <button
            key={opt.key}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onSelect(opt.key)}
            className="lindo-interactive flex h-[36px] select-none items-center justify-center gap-1.5 rounded-[7px] px-2.5 text-[13px] font-medium whitespace-nowrap cursor-pointer"
            style={{
              backgroundColor: active
                ? "var(--active-chip-bg)"
                : "color-mix(in srgb, var(--subtle-surface) 68%, transparent)",
              color: active ? "var(--active-chip-text)" : "var(--ink-secondary)",
            }}
          >
            {opt.visual ? <span className="inline-flex items-center">{opt.visual}</span> : null}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 1:1 对齐移动端 SettingsThemeChoices：纯粹精致的双环圆色盘 + 亮度自适应对勾 */
const SettingsThemeSwatches: React.FC<{
  selectedKey: UserPreferences["themeOption"];
  onSelect: (key: UserPreferences["themeOption"]) => void;
}> = ({ selectedKey, onSelect }) => (
  <div role="radiogroup" className="flex flex-wrap items-center gap-1">
    {BRAND_THEMES.map((theme) => {
      const active = theme.key === selectedKey;
      const checkColor = hexLuminance(theme.swatchColor) > 0.4 ? "#101217" : "#FFFFFF";
      return (
        <button
          key={theme.key}
          type="button"
          role="radio"
          aria-checked={active}
          aria-label={theme.label}
          title={theme.label}
          onClick={() => onSelect(theme.key)}
          className="lindo-interactive group flex h-11 w-11 items-center justify-center rounded-full cursor-pointer"
        >
          <span
            className="flex h-[30px] w-[30px] items-center justify-center rounded-full transition-colors"
            style={{
              border: active ? "1.2px solid var(--active-chip-text)" : "1.2px solid transparent",
            }}
          >
            <span
              className="flex h-[22px] w-[22px] items-center justify-center rounded-full"
              style={{ backgroundColor: theme.swatchColor }}
            >
              {active && <LinDoIcons.Check size={13} style={{ color: checkColor }} />}
            </span>
          </span>
        </button>
      );
    })}
  </div>
);

/** 1:1 对齐移动端 SettingsFontSlider：最小/当前档位/最大 + 5 档步进金色滑杆 + 无边框实时字号预览句 */
const SettingsFontSlider: React.FC<{
  currentScale: number;
  onSelectScale: (scale: number) => void;
}> = ({ currentScale, onSelectScale }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const committedIdx = useMemo(() => {
    const preset = nearestFontPreset(currentScale);
    const idx = FONT_SCALE_PRESETS.findIndex((p) => p.label === preset.label);
    return idx >= 0 ? idx : 2;
  }, [currentScale]);

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const activeIdx = dragIdx ?? committedIdx;
  const previewPreset = FONT_SCALE_PRESETS[activeIdx] ?? FONT_SCALE_PRESETS[2];
  const lastIdx = FONT_SCALE_PRESETS.length - 1;
  const pct = (activeIdx / lastIdx) * 100;

  const resolveIndexFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return committedIdx;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return committedIdx;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * lastIdx);
  };

  return (
    <div className="w-full select-none">
      <div className="flex items-center justify-between">
        <span className="text-[12px]" style={{ color: "var(--ink-secondary)" }}>
          最小
        </span>
        <span className="text-[13px] font-medium" style={{ color: "var(--active-chip-text)" }}>
          {previewPreset.label}
        </span>
        <span className="text-[12px]" style={{ color: "var(--ink-secondary)" }}>
          最大
        </span>
      </div>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="阅读字号滑块"
        aria-valuemin={0}
        aria-valuemax={lastIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={previewPreset.label}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            const next = Math.max(0, committedIdx - 1);
            if (next !== committedIdx) onSelectScale(FONT_SCALE_PRESETS[next].scale);
          } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            const next = Math.min(lastIdx, committedIdx + 1);
            if (next !== committedIdx) onSelectScale(FONT_SCALE_PRESETS[next].scale);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const target = e.currentTarget;
          target.setPointerCapture(e.pointerId);
          let latest = resolveIndexFromClientX(e.clientX);
          setDragIdx(latest);

          const onMove = (ev: PointerEvent) => {
            latest = resolveIndexFromClientX(ev.clientX);
            setDragIdx(latest);
          };
          const onEnd = (ev: PointerEvent) => {
            if (target.hasPointerCapture(ev.pointerId)) {
              target.releasePointerCapture(ev.pointerId);
            }
            target.removeEventListener("pointermove", onMove);
            target.removeEventListener("pointerup", onEnd);
            target.removeEventListener("pointercancel", onEnd);
            setDragIdx(null);
            const chosen = FONT_SCALE_PRESETS[latest];
            if (chosen && Math.abs(chosen.scale - currentScale) > 0.001) {
              onSelectScale(chosen.scale);
            }
          };
          target.addEventListener("pointermove", onMove);
          target.addEventListener("pointerup", onEnd);
          target.addEventListener("pointercancel", onEnd);
        }}
        className="relative my-1 flex h-8 w-full items-center cursor-pointer outline-none"
      >
        <div
          className="relative h-[4px] w-full rounded-full"
          style={{ backgroundColor: "var(--hairline)" }}
        >
          <div
            className="absolute inset-y-0 left-0 rounded-full"
            style={{
              width: `${pct}%`,
              backgroundColor: "var(--brand-gold)",
            }}
          />
          {FONT_SCALE_PRESETS.map((p, idx) => {
            const stopPct = (idx / lastIdx) * 100;
            const passed = idx <= activeIdx;
            return (
              <span
                key={p.label}
                className="pointer-events-none absolute top-1/2 h-[6px] w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{
                  left: `${stopPct}%`,
                  backgroundColor: passed ? "var(--brand-gold)" : "var(--hairline)",
                }}
              />
            );
          })}
        </div>

        <span
          className="pointer-events-none absolute top-1/2 h-[18px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform duration-75"
          style={{
            left: `${pct}%`,
            backgroundColor: "var(--brand-gold)",
            boxShadow: "0 1px 4px rgba(0, 0, 0, 0.28)",
          }}
        />
      </div>

      <div
        data-fixed-scale="1"
        className="pt-0.5 transition-[font-size] duration-100"
        style={{
          fontSize: `${Math.round(15.5 * previewPreset.scale * 10) / 10}px`,
          lineHeight: `${Math.round(23.5 * previewPreset.scale * 10) / 10}px`,
          color: "var(--ink-secondary)",
        }}
      >
        恰好的字号，让阅读更舒服。
      </div>
    </div>
  );
};

const SettingRow: React.FC<{
  icon: React.ReactNode;
  title: string;
  value?: string;
  badgeText?: string;
  dot?: boolean;
  highlightValue?: boolean;
  valueColor?: string;
  hideDivider?: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = ({
  icon,
  title,
  value,
  badgeText,
  dot,
  highlightValue,
  valueColor,
  hideDivider,
  disabled,
  onClick,
}) => (
  <div>
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="lindo-interactive flex min-h-[46px] w-full items-center justify-between py-2.5 px-5 text-left"
    >
      <span
        className="flex items-center gap-3.5 text-[14.5px]"
        style={{ color: "var(--ink-primary)" }}
      >
        <span className="inline-flex shrink-0" style={{ color: "var(--ink-secondary)" }}>
          {icon}
        </span>
        <span>{title}</span>
      </span>
      <span
        className="flex items-center gap-1.5 text-[13px]"
        style={{ color: "var(--ink-tertiary)" }}
      >
        {dot && (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--brand-gold)" }}
          />
        )}
        {badgeText && (
          <span
            className="rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold"
            style={{
              backgroundColor: "var(--active-chip-bg)",
              color: "var(--active-chip-text)",
            }}
          >
            {badgeText}
          </span>
        )}
        {value && (
          <span
            className={highlightValue ? "font-medium" : undefined}
            style={
              valueColor
                ? { color: valueColor }
                : highlightValue
                  ? { color: "var(--ink-primary)" }
                  : undefined
            }
          >
            {value}
          </span>
        )}
        <LinDoIcons.ChevronRight size={14} />
      </span>
    </button>
    {!hideDivider && (
      <div className="ml-[52px] mr-5 h-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />
    )}
  </div>
);

const ToggleSettingRow: React.FC<{
  icon?: React.ReactNode;
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  hideDivider?: boolean;
  onChange: (next: boolean) => void;
}> = ({ icon, title, hint, checked, disabled = false, hideDivider, onChange }) => (
  <div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`${icon ? "lindo-interactive flex h-[46px] w-full items-center justify-between px-5 text-left" : "lindo-custom-row"} ${disabled ? "opacity-75 cursor-default" : ""}`}
    >
      <span
        className="flex min-w-0 items-center gap-3.5 text-[14.5px]"
        style={{ color: "var(--ink-primary)" }}
      >
        {icon && <span className="inline-flex shrink-0" style={{ color: "var(--ink-secondary)" }}>{icon}</span>}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span>{title}</span>
          {hint && (
            <span className="text-[11.5px] font-normal" style={{ color: "var(--ink-tertiary)" }}>
              {hint}
            </span>
          )}
        </span>
      </span>
      <span
        className="inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors"
        style={{
          backgroundColor: checked ? "var(--brand-gold)" : "var(--tonal-pill)",
        }}
      >
        <span
          className="h-5 w-5 rounded-full transition-transform"
          style={{
            backgroundColor: checked ? "var(--publish-btn-fg)" : "#FFFFFF",
            transform: checked ? "translateX(20px)" : "translateX(0)",
          }}
        />
      </span>
    </button>
    {!hideDivider && <div className={icon ? "ml-[52px] mr-5 h-[0.5px]" : "h-[0.5px]"} style={{ backgroundColor: "var(--hairline)" }} />}
  </div>
);

/* ==================== 4. 账号管理 / 切换账号 / 添加账号 ==================== */
export const AuthModal: React.FC<{
  isAuthorized: boolean;
  isDark: boolean;
  currentUser: UserProfile | null;
  savedAccounts: SavedAccountEntry[];
  statusHint?: string | null;
  initialAdding?: boolean;
  onWebLogin: () => void;
  onAddAccountWebLogin: () => void;
  onBrowserOneClick: () => void;
  onOpenQrLogin?: () => void;
  onOpenQrGenerate?: () => void;
  onRequestGuestLogin?: (title?: string, subtitle?: string) => void;
  onSwitchAccount: (username: string) => void;
  onRemoveAccount: (username: string) => void;
  onLogout: () => void;
  onClose: () => void;
}> = ({
  isAuthorized,
  isDark,
  currentUser,
  savedAccounts,
  statusHint,
  initialAdding,
  onWebLogin,
  onAddAccountWebLogin,
  onBrowserOneClick,
  onOpenQrLogin,
  onOpenQrGenerate,
  onRequestGuestLogin,
  onSwitchAccount,
  onRemoveAccount,
  onLogout,
  onClose,
}) => {
  const [managing, setManaging] = useState(false);
  const [adding, setAdding] = useState(Boolean(initialAdding));
  const [removingUsername, setRemovingUsername] = useState<string | null>(null);

  useEffect(() => {
    if (initialAdding) {
      setAdding(true);
      setManaging(false);
    }
  }, [initialAdding]);

  const effectiveAccounts = useMemo(() => {
    const list = [...savedAccounts];
    if (
      isAuthorized &&
      currentUser &&
      !list.some((a) => a.profile.username.toLowerCase() === currentUser.username.toLowerCase())
    ) {
      list.unshift({
        profile: currentUser,
        needsLogin: false,
      });
    }
    return list;
  }, [savedAccounts, isAuthorized, currentUser]);

  const showWelcomeBody = adding || (effectiveAccounts.length === 0 && !isAuthorized);
  const canReturnToAccountList = adding && (effectiveAccounts.length > 0 || isAuthorized);

  const handleBack = () => {
    if (canReturnToAccountList) {
      setAdding(false);
    } else if (managing) {
      setManaging(false);
    } else {
      onClose();
    }
  };

  // data-lindo-* 标记供增强阅读弹窗判断上层浮层优先级，避免 Esc 越级关闭增强阅读弹窗。
  return (
    <div
      data-lindo-auth-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[440px] flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-12 shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleBack}
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{ color: "var(--ink-primary)" }}
            >
              {canReturnToAccountList || managing ? (
                <LinDoIcons.ArrowLeft size={17} />
              ) : (
                <LinDoIcons.Close size={17} />
              )}
            </button>
            <span className="text-[16px] font-bold" style={{ color: "var(--ink-primary)" }}>
              {canReturnToAccountList
                ? "添加账号"
                : adding
                  ? "登录 LINUX DO"
                  : "账号管理"}
            </span>
          </div>

          {!showWelcomeBody && effectiveAccounts.length > 0 && (
            <button
              type="button"
              onClick={() => setManaging((v) => !v)}
              className="lindo-interactive rounded-lg px-2.5 py-1 text-[13px] font-medium"
              style={{ color: "var(--ink-secondary)" }}
            >
              {managing ? "完成" : "管理"}
            </button>
          )}
        </div>

        <div className="lindo-scroll flex-1 min-h-0">
          {showWelcomeBody ? (
            <div className="pb-5">
              <WelcomeLoginScreen
                isDark={isDark}
                showHeader={false}
                statusMessage={statusHint}
                onPrimaryWebLogin={() => {
                  onClose();
                  if (adding && isAuthorized) onAddAccountWebLogin();
                  else onWebLogin();
                }}
                onBrowserOneClickAuth={() => {
                  onBrowserOneClick();
                }}
                onOpenQrLogin={
                  onOpenQrLogin
                    ? () => {
                        onClose();
                        onOpenQrLogin();
                      }
                    : undefined
                }
              />
            </div>
          ) : (
            <div className="py-2">
              {effectiveAccounts.map((acc) => {
                const current =
                  isAuthorized &&
                  currentUser?.username.toLowerCase() === acc.profile.username.toLowerCase();
                return (
                  <div key={acc.profile.username}>
                    <div className="flex min-h-[72px] items-center px-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (acc.needsLogin) {
                            if (isAuthorized || !onRequestGuestLogin) {
                              setManaging(false);
                              setAdding(true);
                            } else {
                              onClose();
                              onRequestGuestLogin(
                                "重新登录 LINUX DO",
                                `@${acc.profile.username} 需要重新登录，请选择登录方式`
                              );
                            }
                          } else if (!current) {
                            onSwitchAccount(acc.profile.username);
                            onClose();
                          }
                        }}
                        className="lindo-interactive flex flex-1 items-center gap-3 rounded-xl px-2 py-2.5 text-left"
                      >
                        <AvatarWithFlair
                          username={acc.profile.username}
                          avatarTemplate={acc.profile.avatarTemplate}
                          animatedAvatar={acc.profile.animatedAvatar}
                          sizePx={40}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="truncate text-[15.5px]"
                            style={{
                              fontWeight: current ? 600 : 500,
                              color: current ? "var(--brand-gold)" : "var(--ink-primary)",
                            }}
                          >
                            {acc.profile.displayName || acc.profile.username}
                          </div>
                          <div className="text-[12px]" style={{ color: "var(--ink-secondary)" }}>
                            @{acc.profile.username}
                          </div>
                          {acc.needsLogin && (
                            <div className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                              需登录
                            </div>
                          )}
                        </div>
                        {current && (
                          <LinDoIcons.Check size={19} style={{ color: "var(--brand-gold)" }} />
                        )}
                      </button>

                      {!current && managing && (
                        <button
                          type="button"
                          onClick={() => setRemovingUsername(acc.profile.username)}
                          className="lindo-interactive ml-2 rounded-lg px-2.5 py-1.5 text-[12px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          移除
                        </button>
                      )}
                    </div>
                    <div className="mx-4 h-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />
                  </div>
                );
              })}

              {statusHint && (
                <p className="px-5 py-3 text-[13px]" style={{ color: "var(--ink-secondary)" }}>
                  {statusHint}
                </p>
              )}

              <button
                type="button"
                onClick={() => {
                  if (isAuthorized || !onRequestGuestLogin) {
                    setManaging(false);
                    setAdding(true);
                  } else {
                    onClose();
                    onRequestGuestLogin();
                  }
                }}
                className="lindo-interactive flex h-[48px] w-full items-center justify-between px-5 text-left text-[14px]"
                style={{ color: "var(--ink-primary)" }}
              >
                <span className="flex items-center gap-2.5">
                  <LinDoIcons.Plus size={16} style={{ color: "var(--ink-secondary)" }} />
                  <span>添加账号</span>
                </span>
                <LinDoIcons.ChevronRight size={14} style={{ color: "var(--ink-tertiary)" }} />
              </button>

              {isAuthorized && currentUser && onOpenQrGenerate && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenQrGenerate();
                  }}
                  className="lindo-interactive flex h-[48px] w-full items-center justify-between px-5 text-left text-[14px]"
                  style={{ color: "var(--ink-primary)" }}
                >
                  <span className="flex items-center gap-2.5">
                    <LinDoIcons.QrCode size={16} style={{ color: "var(--ink-secondary)" }} />
                    <span>登录二维码</span>
                  </span>
                  <span
                    className="flex items-center gap-1.5 text-[12px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <span>扫码或复制口令登录其他设备</span>
                    <LinDoIcons.ChevronRight size={14} />
                  </span>
                </button>
              )}

              {isAuthorized && (
                <>
                  <div className="my-2 h-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onLogout();
                    }}
                    className="lindo-interactive flex h-[48px] w-full items-center justify-between px-5 text-left text-[14px] font-medium"
                    style={{ color: "#EF4444" }}
                  >
                    <span>退出登录</span>
                    <LinDoIcons.LogOut size={16} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {removingUsername && (
        <ConfirmDialog
          title={`移除 @${removingUsername}？`}
          detail="仅移除此设备保存的账号，不会删除社区账号。"
          confirmLabel="移除"
          destructive
          onCancel={() => setRemovingUsername(null)}
          onConfirm={() => {
            onRemoveAccount(removingUsername);
            setRemovingUsername(null);
          }}
        />
      )}
    </div>
  );
};

/* ==================== 4B. 跨端登录二维码弹窗（生成登录码供手机扫码 / 识别手机二维码或口令） ==================== */
export const QrLoginModal: React.FC<{
  isAuthorized: boolean;
  isDark: boolean;
  currentUser: UserProfile | null;
  initialMode?: "generate" | "redeem";
  onImported: () => void;
  onClose: () => void;
}> = ({ isAuthorized, isDark, currentUser, initialMode, onImported, onClose }) => {
  const defaultMode: "generate" | "redeem" =
    initialMode ?? (isAuthorized && currentUser ? "generate" : "redeem");
  const [mode, setMode] = useState<"generate" | "redeem">(defaultMode);

  // Generate state (PC 已登录 -> 生成二维码供手机扫码)
  const [generating, setGenerating] = useState(false);
  const [grant, setGrant] = useState<QrLoginGrantDto | null>(null);
  const [qrSvg, setQrSvg] = useState<{ size: number; path: string } | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const genSeqRef = useRef(0);

  // Redeem state (手机已登录 -> 识别二维码图片或口令登录 PC)
  const [redeemTab, setRedeemTab] = useState<"token" | "image">("token");
  const [manualToken, setManualToken] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [decodingImage, setDecodingImage] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const redeemingRef = useRef(false);

  const generateQr = async () => {
    if (!isAuthorized) return;
    const seq = ++genSeqRef.current;
    setGenerating(true);
    setGenError(null);
    setCopiedToken(false);
    try {
      const dto = await generateQrLoginInRust();
      if (seq !== genSeqRef.current) return;
      const svg = encodeQrSvg(dto.uri, 2, "M");
      setGrant(dto);
      setQrSvg(svg);
    } catch (err: any) {
      if (seq !== genSeqRef.current) return;
      setGenError(String(err?.message || err || "生成登录二维码失败，请稍后重试"));
    } finally {
      if (seq === genSeqRef.current) {
        setGenerating(false);
      }
    }
  };

  useEffect(() => {
    if (mode === "generate" && isAuthorized && !qrSvg && !generating) {
      void generateQr();
    }
    return () => {
      genSeqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isAuthorized]);

  useEffect(() => {
    if (!copiedToken) return;
    const t = setTimeout(() => setCopiedToken(false), 2200);
    return () => clearTimeout(t);
  }, [copiedToken]);

  const submitQrPayload = async (raw: string) => {
    if (redeemingRef.current) return;
    const trimmed = raw.trim();
    const parsed = parseQrLoginPayload(trimmed);
    if (!parsed.valid) {
      setRedeemError(parsed.message);
      return;
    }
    redeemingRef.current = true;
    setRedeeming(true);
    setRedeemError(null);
    try {
      const ok = await importManualCredentialInRust(trimmed, isDark);
      if (ok) {
        onImported();
        onClose();
      } else {
        setRedeemError("登录码已失效或已使用，请重新生成");
      }
    } catch (err: any) {
      setRedeemError(String(err?.message || err || "登录失败，请重新生成后再试"));
    } finally {
      redeemingRef.current = false;
      setRedeeming(false);
    }
  };

  const handleImageFile = async (file: File) => {
    if (redeemingRef.current) return;
    setRedeemTab("image");
    setDecodingImage(true);
    setRedeemError(null);
    try {
      const decoded = await decodeQrFromBlob(file);
      if (!decoded) {
        setRedeemError("未能从图片中识别到二维码，请确认二维码清晰完整");
        return;
      }
      await submitQrPayload(decoded);
    } finally {
      setDecodingImage(false);
    }
  };

  // Native OS file drag-and-drop in redeem mode (works from either tab)
  useEffect(() => {
    if (mode !== "redeem") return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const webview = getCurrentWebview();
        const off = await webview.onDragDropEvent((event) => {
          if (!active) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setRedeemTab("image");
            setDragActive(true);
          } else if (payload.type === "leave") {
            setDragActive(false);
          } else if (payload.type === "drop") {
            setDragActive(false);
            const droppedPaths = payload.paths;
            if (droppedPaths && droppedPaths.length > 0) {
              setRedeemTab("image");
              void (async () => {
                setDecodingImage(true);
                setRedeemError(null);
                try {
                  const items = await readDroppedFilesInRust(droppedPaths);
                  const imgItem = items.find((it) => isImageMimeOrName(it.mime, it.filename));
                  if (!imgItem) {
                    setRedeemError("请拖入包含登录二维码的图片文件");
                    return;
                  }
                  const decoded = await decodeQrFromBase64Image(imgItem.dataBase64, imgItem.mime);
                  if (!decoded) {
                    setRedeemError("未能从图片中识别到二维码，请确认二维码清晰完整");
                    return;
                  }
                  await submitQrPayload(decoded);
                } finally {
                  if (active) setDecodingImage(false);
                }
              })();
            }
          }
        });
        if (active) unlisten = off;
        else off();
      } catch {
        // Ignore outside Tauri runtime (e.g. unit tests)
      }
    })();
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isDark]);

  // Global paste support (Ctrl+V / Cmd+V screenshot or QR URI) in redeem mode (works from either tab)
  useEffect(() => {
    if (mode !== "redeem") return;
    const onPaste = (e: ClipboardEvent) => {
      if (redeemingRef.current) return;
      const dt = e.clipboardData;
      if (!dt) return;
      const files = extractSyncClipboardFiles(dt).filter((f) => isImageMimeOrName(f.type, f.name));
      if (files.length > 0) {
        e.preventDefault();
        void handleImageFile(files[0]);
        return;
      }
      const plain = (dt.getData("text/plain") || "").trim();
      if (plain && isQrLoginUri(plain)) {
        const target = e.target as HTMLElement | null;
        if (!target || (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA")) {
          e.preventDefault();
          setRedeemTab("token");
          setManualToken(plain);
          void submitQrPayload(plain);
        }
        return;
      }
      if (!plain) {
        void readClipboardMediaInRust(false).then(async (res) => {
          const imgItem = res.items?.find((it) => isImageMimeOrName(it.mime, it.filename));
          if (!imgItem) return;
          setRedeemTab("image");
          setDecodingImage(true);
          setRedeemError(null);
          try {
            const decoded = await decodeQrFromBase64Image(imgItem.dataBase64, imgItem.mime);
            if (!decoded) {
              setRedeemError("未能从剪贴板图片中识别到二维码");
              return;
            }
            await submitQrPayload(decoded);
          } finally {
            setDecodingImage(false);
          }
        });
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isDark]);

  const handlePasteTokenButton = async () => {
    if (redeemingRef.current) return;
    setRedeemError(null);
    try {
      const clipText = (await navigator.clipboard.readText().catch(() => "")).trim();
      if (clipText && isQrLoginUri(clipText)) {
        setManualToken(clipText);
        await submitQrPayload(clipText);
        return;
      }
      const media = await readClipboardMediaInRust(false);
      const imgItem = media.items?.find((it) => isImageMimeOrName(it.mime, it.filename));
      if (imgItem) {
        setRedeemTab("image");
        setDecodingImage(true);
        try {
          const decoded = await decodeQrFromBase64Image(imgItem.dataBase64, imgItem.mime);
          if (decoded) {
            await submitQrPayload(decoded);
            return;
          }
          setRedeemError("未能从剪贴板图片中识别到有效登录二维码");
          return;
        } finally {
          setDecodingImage(false);
        }
      }
      if (clipText) {
        setManualToken(clipText);
        setRedeemError("剪贴板内容不是有效登录口令");
      } else {
        setRedeemError("剪贴板暂无登录口令");
      }
    } catch {
      setRedeemError("无法读取剪贴板，请在输入框按 Ctrl+V / ⌘V 粘贴");
    }
  };

  const handlePasteImageFromClipboardButton = async () => {
    if (redeemingRef.current) return;
    setRedeemError(null);
    try {
      const media = await readClipboardMediaInRust(false);
      const imgItem = media.items?.find((it) => isImageMimeOrName(it.mime, it.filename));
      if (imgItem) {
        setDecodingImage(true);
        try {
          const decoded = await decodeQrFromBase64Image(imgItem.dataBase64, imgItem.mime);
          if (decoded) {
            await submitQrPayload(decoded);
            return;
          }
          setRedeemError("未能从剪贴板图片中识别到有效登录二维码");
          return;
        } finally {
          setDecodingImage(false);
        }
      }
      const clipText = (await navigator.clipboard.readText().catch(() => "")).trim();
      if (clipText && isQrLoginUri(clipText)) {
        setRedeemTab("token");
        setManualToken(clipText);
        await submitQrPayload(clipText);
        return;
      }
      setRedeemError("剪贴板暂无二维码截图");
    } catch {
      setRedeemError("无法读取剪贴板，请拖入截图或点击上方选图");
    }
  };

  // 标记二维码登录浮层，供增强阅读弹窗在按 Esc 时优先让本浮层关闭。
  return (
    <div
      data-lindo-qr-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-[440px] flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="lindo-hairline-b flex h-12 shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭登录二维码"
              className="lindo-interactive flex h-8 w-8 items-center justify-center rounded-full"
              style={{ color: "var(--ink-primary)" }}
            >
              <LinDoIcons.Close size={17} />
            </button>
            <span className="text-[16px] font-bold" style={{ color: "var(--ink-primary)" }}>
              登录二维码
            </span>
          </div>

          {isAuthorized && currentUser && (
            <div
              className="flex items-center rounded-lg p-0.5 text-[12px]"
              style={{
                backgroundColor: "var(--subtle-surface)",
                border: "0.5px solid var(--hairline)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setRedeemError(null);
                  setMode("generate");
                }}
                className="rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: mode === "generate" ? "var(--card-surface)" : "transparent",
                  color: mode === "generate" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                生成登录码
              </button>
              <button
                type="button"
                onClick={() => {
                  setRedeemError(null);
                  setRedeemTab("token");
                  setMode("redeem");
                }}
                className="rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: mode === "redeem" ? "var(--card-surface)" : "transparent",
                  color: mode === "redeem" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                口令 / 识图
              </button>
            </div>
          )}
        </div>

        {/* 主体内容 */}
        <div className="lindo-scroll flex-1 min-h-0 px-6 py-5">
          {mode === "generate" && isAuthorized && currentUser ? (
            <div className="flex flex-col items-center text-center">
              <div className="flex items-center gap-2">
                <AvatarWithFlair
                  username={currentUser.username}
                  avatarTemplate={currentUser.avatarTemplate}
                  animatedAvatar={currentUser.animatedAvatar}
                  sizePx={24}
                />
                <span className="text-[14.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  @{grant?.username || currentUser.username}
                </span>
              </div>

              <p
                className="mt-2 max-w-[360px] text-[12.5px] leading-relaxed"
                style={{ color: "var(--ink-secondary)" }}
              >
                用另一台设备扫码，或复制口令登录。使用后自动失效，请勿分享给他人。
              </p>

              <div
                className="mt-5 flex h-[236px] w-[236px] items-center justify-center rounded-[20px] p-3.5 shadow-sm"
                style={{
                  backgroundColor: "#FFFFFF",
                  border: "1px solid var(--hairline)",
                }}
              >
                {qrSvg && !generating ? (
                  <svg
                    viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                    shapeRendering="crispEdges"
                    className="h-full w-full"
                    aria-label="Lindo 跨设备登录二维码"
                  >
                    <rect width={qrSvg.size} height={qrSvg.size} fill="#FFFFFF" />
                    <path d={qrSvg.path} fill="#111827" />
                  </svg>
                ) : generating ? (
                  <div className="flex flex-col items-center gap-2.5 text-[#4B5563]">
                    <SmoothRefreshIcon spinning size={24} />
                    <span className="text-[12.5px] font-medium">正在生成…</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 px-4 text-[#6B7280]">
                    <LinDoIcons.QrCode size={42} />
                    <span className="text-[12px]">点击下方生成登录码</span>
                  </div>
                )}
              </div>

              <div className="mt-3 flex h-[20px] max-w-[360px] items-center justify-center">
                {genError ? (
                  <p
                    className="truncate text-[12px] leading-5"
                    style={{ color: "#EF4444" }}
                    title={genError}
                  >
                    {genError}
                  </p>
                ) : qrSvg ? (
                  <p className="text-[12px] leading-5" style={{ color: "var(--ink-tertiary)" }}>
                    约 10 分钟内有效
                  </p>
                ) : null}
              </div>

              <div className="mt-5 flex w-full max-w-[340px] flex-col gap-2.5">
                {grant?.uri && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        .writeText(grant.uri)
                        .then(() => setCopiedToken(true))
                        .catch(() => {});
                    }}
                    className="lindo-interactive flex h-[44px] w-full items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium"
                    style={{
                      border: "0.5px solid var(--hairline)",
                      color: copiedToken ? "var(--brand-gold)" : "var(--ink-primary)",
                    }}
                  >
                    {copiedToken ? <LinDoIcons.Check size={15} /> : <LinDoIcons.Copy size={15} />}
                    <span>{copiedToken ? "已复制登录口令" : "复制登录口令"}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={generating}
                  onClick={() => void generateQr()}
                  className="flex h-[44px] w-full items-center justify-center gap-2 rounded-xl text-[13.5px] font-bold transition-opacity hover:opacity-92 cursor-pointer disabled:opacity-55"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  <SmoothRefreshIcon spinning={generating} size={15} />
                  <span>
                    {generating
                      ? "正在生成…"
                      : qrSvg
                        ? "重新生成"
                        : "生成登录码"}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div
              className="flex flex-col"
              onDragOver={(e) => {
                e.preventDefault();
                setRedeemTab("image");
                setDragActive(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target) setDragActive(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const files = extractSyncClipboardFiles(e.dataTransfer).filter((f) =>
                  isImageMimeOrName(f.type, f.name)
                );
                if (files.length > 0) {
                  void handleImageFile(files[0]);
                } else {
                  setRedeemTab("image");
                  setRedeemError("请拖入包含登录二维码的图片文件");
                }
              }}
            >
              <p
                className="text-center text-[12.5px] leading-relaxed"
                style={{ color: "var(--ink-secondary)" }}
              >
                在已登录设备的「我的 → 登录二维码」复制口令，或识别二维码图片登录。
              </p>

              {/* 精简 2-Tab 切换（默认「口令登录」，与「识图登录」共用同一主内容区，零冗余堆叠） */}
              <div
                role="tablist"
                aria-label="跨设备登录方式"
                className="mt-4 grid grid-cols-2 rounded-xl p-1 text-[13px]"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={redeemTab === "token"}
                  onClick={() => {
                    setRedeemTab("token");
                    setRedeemError(null);
                  }}
                  className="flex h-[34px] select-none items-center justify-center gap-1.5 rounded-lg font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: redeemTab === "token" ? "var(--card-surface)" : "transparent",
                    color: redeemTab === "token" ? "var(--ink-primary)" : "var(--ink-secondary)",
                    boxShadow:
                      redeemTab === "token" ? "0 1px 2px rgba(15, 23, 42, 0.08)" : "none",
                  }}
                >
                  <LinDoIcons.Copy size={14} />
                  <span>口令登录</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={redeemTab === "image"}
                  onClick={() => {
                    setRedeemTab("image");
                    setRedeemError(null);
                  }}
                  className="flex h-[34px] select-none items-center justify-center gap-1.5 rounded-lg font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: redeemTab === "image" ? "var(--card-surface)" : "transparent",
                    color: redeemTab === "image" ? "var(--ink-primary)" : "var(--ink-secondary)",
                    boxShadow:
                      redeemTab === "image" ? "0 1px 2px rgba(15, 23, 42, 0.08)" : "none",
                  }}
                >
                  <LinDoIcons.QrCode size={14} />
                  <span>识图登录</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void handleImageFile(file);
                }}
              />

              {/* 共用锁定高度主内容区（切换 Tab 与错误提示均保持 0px 高度抖动） */}
              <div
                role="tabpanel"
                aria-label={redeemTab === "token" ? "口令登录" : "识图登录"}
                className="mt-4 flex h-[264px] min-h-[264px] flex-col"
              >
                {redeemTab === "token" ? (
                  <div className="flex h-full flex-col justify-between">
                    <textarea
                      rows={4}
                      value={manualToken}
                      onChange={(e) => {
                        setManualToken(e.target.value);
                        if (redeemError) setRedeemError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          if (manualToken.trim() && !redeeming) {
                            void submitQrPayload(manualToken);
                          }
                        }
                      }}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="粘贴 lindo://qr-login?... 登录口令"
                      className="w-full flex-1 min-h-0 resize-none rounded-xl px-3.5 py-3 text-[13px] leading-relaxed break-all outline-none"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: redeemError
                          ? "0.5px solid var(--error-border)"
                          : "0.5px solid var(--hairline)",
                        color: "var(--ink-primary)",
                      }}
                    />

                    <div
                      role="alert"
                      aria-live="polite"
                      className="flex h-[24px] shrink-0 items-center justify-center px-1"
                    >
                      {redeemError && (
                        <p
                          className="truncate text-[12px] leading-5"
                          style={{ color: "#EF4444" }}
                          title={redeemError}
                        >
                          {redeemError}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col gap-2.5">
                      <button
                        type="button"
                        disabled={redeeming || decodingImage}
                        onClick={() => void handlePasteTokenButton()}
                        className="lindo-interactive flex h-[42px] w-full items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium disabled:opacity-55"
                        style={{
                          border: "0.5px solid var(--hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        <LinDoIcons.Copy size={15} style={{ color: "var(--ink-secondary)" }} />
                        <span>粘贴口令</span>
                      </button>

                      <button
                        type="button"
                        disabled={!manualToken.trim() || redeeming || decodingImage}
                        onClick={() => void submitQrPayload(manualToken)}
                        className="flex h-[44px] w-full items-center justify-center rounded-xl text-[13.5px] font-bold transition-opacity hover:opacity-92 cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        {redeeming ? "正在登录…" : "确认登录"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full flex-col justify-between">
                    <button
                      type="button"
                      disabled={redeeming || decodingImage}
                      onClick={() => fileInputRef.current?.click()}
                      className="lindo-interactive flex w-full flex-1 min-h-0 flex-col items-center justify-center rounded-2xl px-4 py-5 text-center transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: dragActive
                          ? "1.5px dashed var(--brand-gold)"
                          : "1px dashed var(--hairline)",
                      }}
                    >
                      {decodingImage || redeeming ? (
                        <>
                          <SmoothRefreshIcon spinning size={26} />
                          <span
                            className="mt-2.5 text-[13.5px] font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            {decodingImage ? "识别二维码中…" : "正在登录…"}
                          </span>
                        </>
                      ) : (
                        <>
                          <span style={{ color: "var(--brand-gold)" }}>
                            <LinDoIcons.QrCode size={32} />
                          </span>
                          <span
                            className="mt-2.5 text-[14px] font-semibold"
                            style={{ color: "var(--ink-primary)" }}
                          >
                            选择或拖入二维码截图
                          </span>
                          <span
                            className="mt-1 text-[12px]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            支持点击选图、拖入文件或按 Ctrl+V / ⌘V 粘贴
                          </span>
                        </>
                      )}
                    </button>

                    <div
                      role="alert"
                      aria-live="polite"
                      className="flex h-[24px] shrink-0 items-center justify-center px-1"
                    >
                      {redeemError && (
                        <p
                          className="truncate text-[12px] leading-5"
                          style={{ color: "#EF4444" }}
                          title={redeemError}
                        >
                          {redeemError}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={redeeming || decodingImage}
                      onClick={() => void handlePasteImageFromClipboardButton()}
                      className="lindo-interactive flex h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium disabled:opacity-55"
                      style={{
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      <LinDoIcons.Image size={15} style={{ color: "var(--ink-secondary)" }} />
                      <span>从剪贴板识图</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. 游客登录引导弹窗 ==================== */
export const GuestLoginGuideModal: React.FC<{
  title: string;
  subtitle: string;
  dismissLabel?: string;
  hasSavedAccounts?: boolean;
  onPrimaryWebLogin: () => void;
  onBrowserOneClickAuth: () => void;
  onOpenQrLogin: () => void;
  onOpenSavedAccounts?: () => void;
  onDismiss: () => void;
}> = ({
  title,
  subtitle,
  dismissLabel = "继续以游客浏览",
  hasSavedAccounts = false,
  onPrimaryWebLogin,
  onBrowserOneClickAuth,
  onOpenQrLogin,
  onOpenSavedAccounts,
  onDismiss,
}) => (
  // 标记游客登录引导浮层，供增强阅读弹窗判断 Esc 关闭优先级。
  <div
    data-lindo-guest-login="true"
    className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
    onClick={onDismiss}
  >
    <div
      className="w-[380px] max-w-full rounded-2xl p-6 text-center shadow-2xl"
      style={{
        backgroundColor: "var(--card-surface)",
        border: "0.5px solid var(--hairline)",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <MascotIllustration pose="greeting" sizePx={64} className="mx-auto block" />
      <h3
        className="mt-3.5 text-[18.5px] font-bold tracking-tight"
        style={{ color: "var(--ink-primary)" }}
      >
        {title}
      </h3>
      <p
        className="mt-1.5 text-[13.2px] leading-relaxed"
        style={{ color: "var(--ink-secondary)" }}
      >
        {subtitle}
      </p>

      <div className="mt-5 space-y-2.5">
        <button
          type="button"
          onClick={onPrimaryWebLogin}
          className="flex h-[46px] w-full items-center justify-center rounded-xl text-[14.5px] font-bold transition-opacity hover:opacity-92 cursor-pointer"
          style={{
            backgroundColor: "var(--publish-btn-bg)",
            color: "var(--publish-btn-fg)",
          }}
        >
          使用 Linuxdo 登录
        </button>

        <button
          type="button"
          onClick={onBrowserOneClickAuth}
          className="lindo-interactive flex h-[46px] w-full items-center justify-center gap-2 rounded-xl text-[14px] font-semibold"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          <LinDoIcons.Globe size={16} />
          <span>系统浏览器授权</span>
        </button>

        <button
          type="button"
          onClick={onOpenQrLogin}
          className="lindo-interactive flex h-[46px] w-full items-center justify-center gap-2 rounded-xl text-[14px] font-semibold"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
            color: "var(--ink-primary)",
          }}
        >
          <LinDoIcons.QrCode size={16} />
          <span>二维码 / 口令登录</span>
        </button>

        {hasSavedAccounts && onOpenSavedAccounts && (
          <div className="pt-0.5">
            <button
              type="button"
              onClick={onOpenSavedAccounts}
              className="lindo-interactive rounded-lg px-3 py-1 text-[13px] font-medium"
              style={{ color: "var(--active-chip-text)" }}
            >
              切换已保存账号
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onDismiss}
          className="lindo-interactive inline-flex rounded-lg px-4 py-1.5 text-[13px] font-medium"
          style={{ color: "var(--ink-tertiary)" }}
        >
          {dismissLabel}
        </button>
      </div>
    </div>
  </div>
);

/* ==================== 6. 通用确认对话框 ==================== */
export const ConfirmDialog: React.FC<{
  title: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  alternateLabel?: string;
  onAlternate?: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({
  title,
  detail,
  confirmLabel,
  cancelLabel = "取消",
  destructive,
  alternateLabel,
  onAlternate,
  onCancel,
  onConfirm,
}) => (
  <FeatureFrame compact title={title} close={onCancel}>
    {detail && <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">{detail}</p>}
    <div className="lindo-settings-actions">
      {alternateLabel && onAlternate && (
        <button type="button" onClick={onAlternate} className="lindo-settings-button col-span-2">
          {alternateLabel}
        </button>
      )}
      <button type="button" onClick={onCancel} className="lindo-settings-button">{cancelLabel}</button>
      <button type="button" onClick={onConfirm}
        className={destructive ? "lindo-settings-button is-danger" : "lindo-settings-button is-primary"}>
        {confirmLabel}
      </button>
    </div>
  </FeatureFrame>
);

/* ==================== 7. 全站搜索（支持高级筛选、用户/标签直达、相关性/最新/获赞/浏览排序与分页） ==================== */
export const historyCloudSearchCache = new SearchResultLruCache<SearchableHistoryItem[]>(24, 60_000);

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

export function isValidSearchQuery(raw: string): boolean {
  const q = raw.trim();
  if (!q) return false;
  if (CJK_CHAR_RE.test(q)) return q.length >= 1;
  return q.length >= 2;
}

export const HOT_SEARCH_KEYWORDS = [
  "Claude",
  "Cursor",
  "公益站",
  "Linux",
  "Docker",
  "API",
  "保级",
  "教程",
] as const;

export const GlobalSearchModal: React.FC<{
  visible?: boolean;
  historyOwner?: string;
  readFloors?: Record<string, number>;
  categories?: CategoryMeta[];
  keepOpenTopics?: boolean;
  lastVerifiedAtMs?: number | null;
  onTriggerVerify?: () => void;
  onSelectHit: (
    topicId: number,
    title: string,
    postNumber?: number,
    opts?: { newTab?: boolean }
  ) => void;
  onInspectUser?: (username: string) => void;
  onSelectTag?: (tag: string) => void;
  onClose: () => void;
}> = ({
  visible = true,
  historyOwner = "guest",
  readFloors = {},
  categories = [],
  keepOpenTopics = false,
  lastVerifiedAtMs,
  onTriggerVerify,
  onSelectHit,
  onInspectUser,
  onSelectTag,
  onClose,
}) => {
  const globalSearchCache = useMemo(() => new SearchResultLruCache<Awaited<ReturnType<typeof searchCommunity>>>(32, 60_000), [historyOwner]);
  const userDirectoryCache = useMemo(() => new SearchResultLruCache<CommunitySearchUserHit[]>(24, 60_000), [historyOwner]);
  const [recent, setRecent] = useState(() => readRecentSearches(historyOwner));
  const inputRef = useRef<HTMLInputElement>(null);
  const queryInput = useImeSearchInput("");
  const query = queryInput.inputValue;
  const [searchScope, setSearchScope] = useState<"all" | "users">("all");
  const [submitted, setSubmitted] = useState<{
    scope: "all" | "users";
    query: string;
    order: "" | "latest" | "likes" | "views";
    filters: CommunitySearchFilters;
  } | null>(null);
  const [immediateNonce, setImmediateNonce] = useState(0);
  const [order, setOrder] = useState<"" | "latest" | "likes" | "views">("");
  const [showFilters, setShowFilters] = useState(false);
  const [categorySlug, setCategorySlug] = useState("");
  const tagFilterInput = useImeSearchInput("");
  const authorFilterInput = useImeSearchInput("");
  const tagFilter = tagFilterInput.committedValue;
  const authorFilter = authorFilterInput.committedValue;
  const [authorSuggestions, setAuthorSuggestions] = useState<CommunitySearchUserHit[]>([]);
  const [authorSuggestOpen, setAuthorSuggestOpen] = useState(false);
  const authorSuggestSeqRef = useRef(0);
  const [inTitle, setInTitle] = useState(false);
  const [solvedOnly, setSolvedOnly] = useState(false);
  const [afterDays, setAfterDays] = useState<number>(0);

  const [hits, setHits] = useState<CommunitySearchHit[]>([]);
  const displayedSearch = useRef("");
  const [openedResults, setOpenedResults] = useState<ReadonlySet<string>>(() => new Set());
  const [userHits, setUserHits] = useState<CommunitySearchUserHit[]>([]);
  const [tagHits, setTagHits] = useState<CommunitySearchTagHit[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<SubLoadErrorState | null>(null);
  const [error, setError] = useState<SubLoadErrorState | null>(null);
  const searchSeqRef = useRef(0);
  const lastImmediateNonceRef = useRef(0);
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs ?? null);

  function updateRecent(next: string[]) {
    if (recent === next) return;
    setRecent(next);
    saveRecentSearches(historyOwner, next);
  }

  function recordTerm(raw: string) {
    if (isValidSearchQuery(raw)) updateRecent(withRecentSearch(recent, raw));
  }

  function canSubmitForScope(
    raw: string,
    scope: "all" | "users",
    filters: CommunitySearchFilters
  ): boolean {
    if (scope === "users") {
      return raw.trim().replace(/^[@＠]/, "").trim().length >= 1;
    }
    const fCount =
      (filters.categorySlug ? 1 : 0) +
      (filters.tag ? 1 : 0) +
      (filters.author ? 1 : 0) +
      (filters.inTitle ? 1 : 0) +
      (filters.solved ? 1 : 0) +
      (filters.afterDays && filters.afterDays > 0 ? 1 : 0);
    return isValidSearchQuery(raw) || fCount > 0;
  }

  function submitTerm(
    raw: string,
    overrides?: {
      scope?: "all" | "users";
      order?: "" | "latest" | "likes" | "views";
      filters?: CommunitySearchFilters;
      skipRecord?: boolean;
    }
  ) {
    const nextScope = overrides?.scope ?? searchScope;
    const nextOrder = overrides?.order ?? order;
    const nextFilters = overrides?.filters ?? activeFilters;
    if (!canSubmitForScope(raw, nextScope, nextFilters) || queryInput.isComposing) return;
    const cleanQuery = raw.trim();
    const next = {
      scope: nextScope,
      query: cleanQuery,
      order: nextScope === "all" ? nextOrder : "",
      filters: nextScope === "all" ? nextFilters : {},
    };
    if (!overrides?.skipRecord) recordTerm(raw);
    queryInput.setDirect(raw);
    setAuthorSuggestOpen(false);
    if (JSON.stringify(submitted) === JSON.stringify(next)) {
      if (!searching) setImmediateNonce(n => n + 1);
    } else {
      setSubmitted(next);
    }
  }

  useEffect(() => {
    if (visible) inputRef.current?.focus({ preventScroll: true });
  }, [visible]);

  const activeFilters: CommunitySearchFilters = useMemo(
    () => ({
      categorySlug: categorySlug || undefined,
      tag: tagFilter.trim() || undefined,
      author: authorFilter.trim() || undefined,
      inTitle: inTitle || undefined,
      solved: solvedOnly || undefined,
      afterDays: afterDays > 0 ? afterDays : undefined,
    }),
    [categorySlug, tagFilter, authorFilter, inTitle, solvedOnly, afterDays]
  );

  const activeFilterCount =
    (categorySlug ? 1 : 0) +
    (tagFilter.trim() ? 1 : 0) +
    (authorFilter.trim() ? 1 : 0) +
    (inTitle ? 1 : 0) +
    (solvedOnly ? 1 : 0) +
    (afterDays > 0 ? 1 : 0);

  const topCategories = useMemo(
    () => categories.filter((c) => !c.parentId && c.slug),
    [categories]
  );

  const applyDiscreteSearchUpdate = (next: {
    order?: "" | "latest" | "likes" | "views";
    filters?: CommunitySearchFilters;
  }) => {
    if (!submitted || submitted.scope !== "all" || searchScope !== "all") return;
    const nextOrder = next.order ?? order;
    const nextFilters = next.filters ?? activeFilters;
    const effectiveQuery = query.trim() || submitted.query;
    if (!canSubmitForScope(effectiveQuery, "all", nextFilters)) {
      setSubmitted(null);
      return;
    }
    const payload = {
      scope: "all" as const,
      query: effectiveQuery,
      order: nextOrder,
      filters: nextFilters,
    };
    if (JSON.stringify(submitted) !== JSON.stringify(payload)) {
      setSubmitted(payload);
    }
  };

  const switchSearchScope = (nextScope: "all" | "users") => {
    if (nextScope === searchScope) return;
    setSearchScope(nextScope);
    setAuthorSuggestOpen(false);
    if (nextScope === "users") {
      setShowFilters(false);
      const targetQ = query.trim() || submitted?.query || "";
      if (canSubmitForScope(targetQ, "users", {})) {
        setSubmitted({ scope: "users", query: targetQ, order: "", filters: {} });
      } else {
        setSubmitted(null);
      }
    } else {
      const targetQ = query.trim() || submitted?.query || "";
      if (canSubmitForScope(targetQ, "all", activeFilters)) {
        setSubmitted({ scope: "all", query: targetQ, order, filters: activeFilters });
      } else {
        setSubmitted(null);
      }
    }
  };

  const searchPostsByAuthor = (username: string) => {
    const clean = username.trim().replace(/^[@＠]/, "");
    if (!clean) return;
    const nextFilters: CommunitySearchFilters = {
      ...activeFilters,
      author: clean,
    };
    setSearchScope("all");
    setShowFilters(true);
    setAuthorSuggestOpen(false);
    queryInput.setDirect("");
    authorFilterInput.setDirect(clean);
    setSubmitted({
      scope: "all",
      query: "",
      order,
      filters: nextFilters,
    });
  };

  useEffect(() => {
    if (!showFilters || searchScope !== "all" || authorFilterInput.isComposing) {
      setAuthorSuggestions([]);
      return;
    }
    const clean = authorFilterInput.inputValue.trim().replace(/^[@＠]/, "").trim();
    if (!clean) {
      setAuthorSuggestions([]);
      return;
    }
    const seq = ++authorSuggestSeqRef.current;
    const timer = setTimeout(() => {
      searchDirectoryUsers(clean, 6)
        .then((users) => {
          if (authorSuggestSeqRef.current === seq) {
            setAuthorSuggestions(users);
          }
        })
        .catch(() => {
          if (authorSuggestSeqRef.current === seq) {
            setAuthorSuggestions([]);
          }
        });
    }, 240);
    return () => clearTimeout(timer);
  }, [showFilters, searchScope, authorFilterInput.inputValue, authorFilterInput.isComposing]);

  const draftChanged =
    !!submitted &&
    (submitted.scope !== searchScope ||
      submitted.query !== query.trim() ||
      (searchScope === "all" &&
        (submitted.order !== order ||
          JSON.stringify(submitted.filters) !== JSON.stringify(activeFilters))));

  useEffect(() => {
    const seq = ++searchSeqRef.current;
    setLoadingMore(false);
    setLoadMoreError(null);
    setError(null);
    setPage(1);
    setHasMore(false);
    const scope = JSON.stringify([submitted?.scope, submitted?.query, submitted?.filters]);
    if (displayedSearch.current !== scope) {
      displayedSearch.current = scope;
      setOpenedResults(new Set());
    }
    setHits([]);
    setUserHits([]);
    setTagHits([]);
    if (!submitted) {
      setSearching(false);
      return;
    }
    const cacheKey = JSON.stringify(submitted);
    const forceRefresh = lastImmediateNonceRef.current !== immediateNonce;
    lastImmediateNonceRef.current = immediateNonce;

    if (submitted.scope === "users") {
      const cachedUsers = !forceRefresh && userDirectoryCache.get(cacheKey);
      if (cachedUsers) {
        setUserHits(cachedUsers);
        setSearching(false);
        return;
      }
      let cancelled = false;
      setSearching(true);
      searchDirectoryUsers(submitted.query, 20)
        .then((users) => {
          if (cancelled || searchSeqRef.current !== seq) return;
          userDirectoryCache.set(cacheKey, users);
          setUserHits(users);
        })
        .catch((err) => {
          if (!cancelled) setError(classifyVerifyRecoveryError(err, "搜索用户失败，请稍后重试"));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
      return () => {
        cancelled = true;
      };
    }

    const cached = !forceRefresh && globalSearchCache.get(cacheKey);
    const show = (res: Awaited<ReturnType<typeof searchCommunity>>) => {
      setHits(res.posts);
      setUserHits(res.users);
      setTagHits(res.tags);
      setHasMore(res.hasMore);
    };
    if (cached) {
      show(cached);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    searchCommunity(submitted.query, 1, submitted.order || null, submitted.filters)
      .then(res => {
        if (cancelled || searchSeqRef.current !== seq) return;
        globalSearchCache.set(cacheKey, res);
        show(res);
      })
      .catch(err => {
        if (!cancelled) setError(classifyVerifyRecoveryError(err, "搜索失败，请稍后重试"));
      })
      .finally(() => { if (!cancelled) setSearching(false); });
    return () => { cancelled = true; };
  }, [submitted, immediateNonce, globalSearchCache, userDirectoryCache]);

  const handleLoadMore = async () => {
    if (!submitted || submitted.scope !== "all" || draftChanged || searching || loadingMore || !hasMore) return;
    const nextPage = page + 1;
    const seq = searchSeqRef.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const res = await searchCommunity(submitted.query, nextPage, submitted.order || null, submitted.filters);
      if (seq !== searchSeqRef.current) return;
      setHits((prev) => [...prev, ...res.posts]);
      setPage(nextPage);
      setHasMore(res.hasMore);
    } catch (err: any) {
      if (seq === searchSeqRef.current) {
        setLoadMoreError(classifyVerifyRecoveryError(err, "加载更多结果失败，请重试"));
      }
    } finally {
      if (seq === searchSeqRef.current) setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!visible || !lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (error) {
      setImmediateNonce((n) => n + 1);
    } else if (loadMoreError && hasMore) {
      void handleLoadMore();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, lastVerifiedAtMs, error, loadMoreError, hasMore]);

  const resetFilters = () => {
    setCategorySlug("");
    tagFilterInput.setDirect("");
    authorFilterInput.setDirect("");
    setAuthorSuggestions([]);
    setAuthorSuggestOpen(false);
    setInTitle(false);
    setSolvedOnly(false);
    setAfterDays(0);
    applyDiscreteSearchUpdate({ filters: {} });
  };

  return (
    <div
      role="dialog" aria-label="全站搜索"
      aria-modal={visible ? "true" : undefined}
      aria-hidden={visible ? undefined : true}
      style={visible ? undefined : { display: "none" }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/62 pt-12 px-4"
      onClick={onClose}
    >
      <div
        className="flex h-[min(620px,82vh)] w-[680px] max-w-full flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3">
          <LinDoIcons.Search size={17} style={{ color: "var(--brand-gold)" }} />
          <input
            type="text"
            ref={inputRef}
            {...queryInput.inputProps}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                submitTerm(query);
              }
            }}
            placeholder={
              searchScope === "users"
                ? "输入用户名或昵称查找佬友..."
                : "搜索话题、#标签 或 @用户..."
            }
            className="flex-1 bg-transparent text-[14.5px] outline-none"
            style={{ color: "var(--ink-primary)" }}
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索词"
              onClick={() => { setSubmitted(null); queryInput.setDirect(""); inputRef.current?.focus(); }}
              className="lindo-interactive rounded-full p-1"
            >
              <LinDoIcons.Close size={13.5} style={{ color: "var(--ink-tertiary)" }} />
            </button>
          )}
          <button
            type="button"
            disabled={queryInput.isComposing || !canSubmitForScope(query, searchScope, activeFilters)}
            onClick={() => submitTerm(query)}
            className="lindo-interactive rounded-lg px-2 py-1 text-sm font-semibold disabled:opacity-40"
            style={{ color: "var(--active-chip-text)" }}
          >
            搜索
          </button>
          <button
            type="button"
            aria-label="关闭搜索" onClick={onClose}
            className="lindo-interactive rounded-full p-1"
          >
            <LinDoIcons.Close size={15} />
          </button>
        </div>

        {/* 范围切换（综合 / 用户）+ 搜索排序切换条 + 高级筛选展开 */}
        <div className="lindo-hairline-b flex items-center justify-between gap-2 px-4 py-2">
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
            <div
              className="mr-1 inline-flex shrink-0 items-center rounded-full p-0.5"
              style={{
                backgroundColor: "var(--subtle-surface)",
                border: "0.5px solid var(--hairline)",
              }}
            >
              {(
                [
                  { key: "all", label: "综合" },
                  { key: "users", label: "用户" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  data-search-scope={tab.key}
                  onClick={() => switchSearchScope(tab.key)}
                  className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.8px] font-semibold cursor-pointer transition-colors"
                  style={{
                    backgroundColor:
                      searchScope === tab.key ? "var(--active-chip-bg)" : "transparent",
                    color:
                      searchScope === tab.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {searchScope === "all" ? (
              [
                { key: "", label: "相关性" },
                { key: "latest", label: "最新发帖" },
                { key: "likes", label: "最多获赞" },
                { key: "views", label: "最多浏览" },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    const nextOrder = opt.key as "" | "latest" | "likes" | "views";
                    setOrder(nextOrder);
                    applyDiscreteSearchUpdate({ order: nextOrder });
                  }}
                  className="shrink-0 rounded-full px-3 py-0.5 text-[11.8px] font-medium cursor-pointer"
                  style={{
                    backgroundColor:
                      order === opt.key ? "var(--active-chip-bg)" : "var(--subtle-surface)",
                    color:
                      order === opt.key ? "var(--active-chip-text)" : "var(--ink-secondary)",
                  }}
                >
                  {opt.label}
                </button>
              ))
            ) : (
              <span className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                按用户名或昵称直达主页与帖子
              </span>
            )}
          </div>

          {searchScope === "all" && (
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className="lindo-interactive flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.8px] font-medium"
              style={{
                backgroundColor:
                  showFilters || activeFilterCount > 0
                    ? "var(--active-chip-bg)"
                    : "var(--subtle-surface)",
                color:
                  showFilters || activeFilterCount > 0
                    ? "var(--active-chip-text)"
                    : "var(--ink-secondary)",
              }}
            >
              <span>高级筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
              {showFilters ? <LinDoIcons.ChevronUp size={11.5} /> : <LinDoIcons.ChevronDown size={11.5} />}
            </button>
          )}
        </div>

        {/* 高级过滤条件面板 */}
        {searchScope === "all" && showFilters && (
          <div
            className="lindo-hairline-b space-y-2.5 px-4 py-2.5 text-[12px]"
            style={{ backgroundColor: "var(--subtle-surface)" }}
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                value={categorySlug}
                onChange={(e) => {
                  const nextSlug = e.target.value;
                  setCategorySlug(nextSlug);
                  applyDiscreteSearchUpdate({
                    filters: { ...activeFilters, categorySlug: nextSlug || undefined },
                  });
                }}
                className="h-8 rounded-lg px-2.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <option value="">全部版块</option>
                {topCategories.map((c) => (
                  <option key={c.id} value={c.slug}>
                    {c.displayName}
                  </option>
                ))}
              </select>
              <input
                type="text"
                {...tagFilterInput.inputProps}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitTerm(query);
                  }
                }}
                placeholder="限定标签（如 Claude）"
                className="h-8 rounded-lg px-2.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--card-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              />
              <div className="relative">
                <input
                  type="text"
                  {...authorFilterInput.inputProps}
                  onFocus={() => setAuthorSuggestOpen(true)}
                  onBlur={() => setTimeout(() => setAuthorSuggestOpen(false), 160)}
                  onChange={(e) => {
                    authorFilterInput.inputProps.onChange(e);
                    setAuthorSuggestOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setAuthorSuggestOpen(false);
                      submitTerm(query);
                    } else if (e.key === "Escape") {
                      setAuthorSuggestOpen(false);
                    }
                  }}
                  placeholder="限定作者（@用户名）"
                  className="h-8 w-full rounded-lg px-2.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--card-surface)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                />
                {authorSuggestOpen && authorSuggestions.length > 0 && (
                  <div
                    data-author-suggestions="1"
                    className="absolute left-0 right-0 top-9 z-30 max-h-48 overflow-y-auto rounded-lg py-1 shadow-xl"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    {authorSuggestions.map((u) => (
                      <button
                        key={u.username}
                        type="button"
                        data-author-suggestion={u.username}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          authorFilterInput.setDirect(u.username);
                          setAuthorSuggestOpen(false);
                          applyDiscreteSearchUpdate({
                            filters: { ...activeFilters, author: u.username },
                          });
                        }}
                        className="lindo-interactive flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px]"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        <AvatarWithFlair
                          username={u.username}
                          avatarTemplate={u.avatarTemplate}
                          sizePx={18}
                        />
                        <span className="truncate font-medium">@{u.username}</span>
                        {u.name && u.name !== u.username && (
                          <span className="truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                            {u.name}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const nextVal = !inTitle;
                    setInTitle(nextVal);
                    applyDiscreteSearchUpdate({
                      filters: { ...activeFilters, inTitle: nextVal || undefined },
                    });
                  }}
                  className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: inTitle ? "var(--active-chip-bg)" : "var(--card-surface)",
                    color: inTitle ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  仅搜标题
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextVal = !solvedOnly;
                    setSolvedOnly(nextVal);
                    applyDiscreteSearchUpdate({
                      filters: { ...activeFilters, solved: nextVal || undefined },
                    });
                  }}
                  className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: solvedOnly ? "var(--active-chip-bg)" : "var(--card-surface)",
                    color: solvedOnly ? "var(--active-chip-text)" : "var(--ink-secondary)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  仅已解答
                </button>
                {(
                  [
                    { days: 7, label: "近 7 天" },
                    { days: 30, label: "近 30 天" },
                    { days: 365, label: "近一年" },
                  ] as const
                ).map((d) => (
                  <button
                    key={d.days}
                    type="button"
                    onClick={() => {
                      const nextDays = afterDays === d.days ? 0 : d.days;
                      setAfterDays(nextDays);
                      applyDiscreteSearchUpdate({
                        filters: { ...activeFilters, afterDays: nextDays > 0 ? nextDays : undefined },
                      });
                    }}
                    className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        afterDays === d.days ? "var(--active-chip-bg)" : "var(--card-surface)",
                      color:
                        afterDays === d.days ? "var(--active-chip-text)" : "var(--ink-secondary)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-[11.5px] hover:underline cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  清空筛选
                </button>
              )}
            </div>
          </div>
        )}

        <div className="lindo-scroll flex-1 divide-y">
          {!query.trim() && recent.length > 0 && (
            <section aria-label="搜索记录" className="space-y-2 px-6 pt-4 pb-3">
              <div className="flex items-center justify-between text-[12px]" style={{ color: "var(--ink-secondary)" }}>
                <span>搜索记录</span>
                <button type="button" onClick={() => updateRecent([])} className="lindo-interactive rounded px-2 py-1">清空记录</button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recent.map(term => (
                  <div key={term} className="inline-flex max-w-full items-center rounded-full text-[12px]" style={{ backgroundColor: "var(--subtle-surface)" }}>
                    <button type="button" className="min-w-0 truncate rounded-full pl-3 pr-1 py-1" onClick={() => submitTerm(term)}>{term}</button>
                    <button type="button" className="lindo-interactive shrink-0 rounded-full p-1.5" aria-label={`删除搜索记录：${term}`} onClick={() => updateRecent(recent.filter(t => t !== term))}>
                      <LinDoIcons.Close size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
          {draftChanged ? (
            <p className="p-6 text-center text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>点击搜索或按回车查看结果</p>
          ) : searching ? (
            <div>
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="flex items-start gap-3 px-4 py-3.5">
                  <div className="lindo-shimmer mt-0.5 h-8 w-8 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="lindo-shimmer h-4 w-3/4 rounded" />
                    <div className="lindo-shimmer h-3 w-full rounded" />
                    <div className="lindo-shimmer h-3 w-1/3 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center p-8 text-center">
              <p className="text-[12.5px]" style={{ color: "var(--error-fg)" }}>
                {error.message}
              </p>
              <div className="mt-3 flex items-center gap-2">
                {resolveVerifyRecoveryLabel(error) && onTriggerVerify && (
                  <button
                    type="button"
                    onClick={onTriggerVerify}
                    className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    {resolveVerifyRecoveryLabel(error)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImmediateNonce((n) => n + 1)}
                  className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                  style={
                    resolveVerifyRecoveryLabel(error) && onTriggerVerify
                      ? {
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--hairline)",
                        }
                      : {
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }
                  }
                >
                  重试
                </button>
              </div>
            </div>
          ) : hits.length === 0 && userHits.length === 0 && tagHits.length === 0 ? (
            !submitted ? (
              searchScope === "users" ? (
                <div className="p-8 text-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
                  输入用户名或昵称后按回车，快速查看佬友主页或 TA 发布的帖子
                </div>
              ) : (
                <div className="space-y-4 p-6">
                  <div className="text-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
                    输入关键词或选择版块后，点击搜索或按回车
                  </div>
                  <div className="space-y-2">
                    <div className="text-[11.5px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                      热门搜索
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {HOT_SEARCH_KEYWORDS.map((kw) => (
                        <button
                          key={kw}
                          type="button"
                          onClick={() => submitTerm(kw)}
                          className="lindo-interactive rounded-full px-3 py-1 text-[12px] font-medium"
                          style={{
                            backgroundColor: "var(--subtle-surface)",
                            border: "0.5px solid var(--hairline)",
                            color: "var(--ink-primary)",
                          }}
                        >
                          {kw}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )
            ) : (
              <div className="p-8 text-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
                {searchScope === "users"
                  ? "未找到匹配的佬友，试试检查用户名拼写"
                  : "未找到匹配结果，试试其他关键词或放宽筛选"}
              </div>
            )
          ) : searchScope === "users" ? (
            <div className="divide-y">
              {userHits.map((u) => (
                <div
                  key={u.username}
                  data-user-search-card={u.username}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (onInspectUser) {
                        onClose();
                        onInspectUser(u.username);
                      } else {
                        searchPostsByAuthor(u.username);
                      }
                    }}
                    className="lindo-interactive flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left"
                  >
                    <AvatarWithFlair
                      username={u.username}
                      avatarTemplate={u.avatarTemplate}
                      sizePx={36}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="truncate text-[13.8px] font-semibold"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {u.name && u.name !== u.username ? u.name : `@${u.username}`}
                        </span>
                        {typeof u.trustLevel === "number" && (
                          <span
                            className="shrink-0 rounded px-1.5 py-[1px] text-[10.5px] font-medium tabular-nums"
                            style={{
                              backgroundColor: "var(--subtle-surface)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            Lv{u.trustLevel}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[12px]" style={{ color: "var(--ink-secondary)" }}>
                        @{u.username}
                      </div>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onInspectUser && (
                      <button
                        type="button"
                        data-user-action-profile={u.username}
                        onClick={() => {
                          onClose();
                          onInspectUser(u.username);
                        }}
                        className="lindo-interactive rounded-full px-2.5 py-1 text-[11.5px] font-medium"
                        style={{
                          backgroundColor: "var(--subtle-surface)",
                          border: "0.5px solid var(--hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        看主页
                      </button>
                    )}
                    <button
                      type="button"
                      data-user-action-posts={u.username}
                      onClick={() => searchPostsByAuthor(u.username)}
                      className="lindo-interactive rounded-full px-2.5 py-1 text-[11.5px] font-medium"
                      style={{
                        backgroundColor: "var(--active-chip-bg)",
                        color: "var(--active-chip-text)",
                      }}
                    >
                      看他的帖子
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              {(userHits.length > 0 || tagHits.length > 0) && (
                <div className="space-y-2 px-4 py-2.5" style={{ backgroundColor: "color-mix(in srgb, var(--subtle-surface) 45%, transparent)" }}>
                  {userHits.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                        相关用户
                      </span>
                      {userHits.map((u) => (
                        <div
                          key={u.username}
                          data-inline-user-hit={u.username}
                          className="inline-flex items-center overflow-hidden rounded-full text-[11.8px]"
                          style={{
                            backgroundColor: "var(--card-surface)",
                            border: "0.5px solid var(--hairline)",
                            color: "var(--ink-primary)",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (onInspectUser) {
                                onClose();
                                onInspectUser(u.username);
                              } else {
                                searchPostsByAuthor(u.username);
                              }
                            }}
                            className="lindo-interactive inline-flex items-center gap-1.5 py-0.5 pl-1 pr-2"
                          >
                            <AvatarWithFlair
                              username={u.username}
                              avatarTemplate={u.avatarTemplate}
                              sizePx={16}
                            />
                            <span className="font-medium">@{u.username}</span>
                            {u.name && u.name !== u.username && (
                              <span className="max-w-[84px] truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                                {u.name}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            data-inline-user-posts={u.username}
                            title={`查看 @${u.username} 的帖子`}
                            onClick={() => searchPostsByAuthor(u.username)}
                            className="lindo-interactive border-l px-2 py-0.5 text-[11px] font-medium"
                            style={{
                              borderColor: "var(--hairline)",
                              color: "var(--active-chip-text)",
                            }}
                          >
                            看帖
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {tagHits.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                        标签
                      </span>
                      {tagHits.map((tg) => (
                        <button
                          key={tg.name}
                          type="button"
                          onClick={() => {
                            if (onSelectTag) {
                              onClose();
                              onSelectTag(tg.name);
                            }
                          }}
                          className="lindo-interactive inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px]"
                          style={{
                            backgroundColor: "var(--card-surface)",
                            border: "0.5px solid var(--hairline)",
                            color: "var(--active-chip-text)",
                          }}
                        >
                          <span>#{tg.name}</span>
                          {tg.topicCount > 0 && (
                            <span style={{ color: "var(--ink-tertiary)" }}>{tg.topicCount}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {hits.map((h) => {
                const cv = resolveCategoryVisual(h.categoryName || "", h.categoryColorHex);
                const resultKey = `${h.topicId}:${h.postNumber}`;
                const opened = openedResults.has(resultKey) || (readFloors[String(h.topicId)] ?? 0) > 0 || h.visited === true;
                return (
                  <button
                    key={h.id}
                    type="button"
                    onMouseDown={(e) => {
                      if (e.button === 1 && keepOpenTopics) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        setOpenedResults((previous) =>
                          previous.has(resultKey) ? previous : new Set(previous).add(resultKey)
                        );
                        onSelectHit(h.topicId, h.title, h.postNumber, { newTab: true });
                        onClose();
                      }
                    }}
                    onClick={(e) => {
                      setOpenedResults((previous) =>
                        previous.has(resultKey) ? previous : new Set(previous).add(resultKey)
                      );
                      if (e.metaKey || e.ctrlKey) {
                        onSelectHit(h.topicId, h.title, h.postNumber, { newTab: true });
                      } else {
                        onSelectHit(h.topicId, h.title, h.postNumber);
                      }
                      onClose();
                    }}
                    className="lindo-interactive flex w-full items-start gap-3 px-4 py-3 text-left"
                  >
                    <AvatarWithFlair
                      username={h.username}
                      avatarTemplate={h.avatarTemplate}
                      sizePx={32}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="min-w-0">
                        <div title={opened ? "已浏览" : undefined} className="text-[13.8px] font-semibold"
                          style={{ color: opened ? "var(--ink-secondary)" : "var(--ink-primary)" }}>
                          {h.title}
                          {h.postNumber > 1 && (
                            <span
                              className="ml-1.5 text-[11.5px]"
                              style={{ color: "var(--brand-gold)" }}
                            >
                              #{h.postNumber} 楼
                            </span>
                          )}
                        </div>
                      </div>
                      {h.blurb && (
                        <p
                          className="mt-0.5 line-clamp-2 text-[12px]"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          {h.blurb}
                        </p>
                      )}
                      <div
                        className="mt-1 flex flex-wrap items-center gap-2 text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {h.categoryName && (
                          <LinDoCategoryBadge
                            name={h.categoryName}
                            fallbackColor={cv.dotColor}
                            iconSize={10.5}
                            className="text-[11px]"
                          />
                        )}
                        <span>@{h.username}</span>
                        <span>·</span>
                        <span>{formatRelativeTime(h.createdAt)}</span>
                        {h.postsCount > 0 && <span>· {h.postsCount} 帖</span>}
                        {h.likeCount > 0 && <span>· {h.likeCount} 赞</span>}
                      </div>
                    </div>
                  </button>
                );
              })}

              {hasMore && (
                <div className="py-3 text-center">
                  {loadMoreError && (
                    <div
                      className="mb-1.5 flex items-center justify-center gap-2 text-[11.5px]"
                      style={{ color: "var(--error-fg)" }}
                    >
                      <span>{loadMoreError.message}</span>
                      {resolveVerifyRecoveryLabel(loadMoreError) && onTriggerVerify && (
                        <button
                          type="button"
                          onClick={onTriggerVerify}
                          className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: "var(--publish-btn-bg)",
                            color: "var(--publish-btn-fg)",
                          }}
                        >
                          {resolveVerifyRecoveryLabel(loadMoreError)}
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                    style={{ color: "var(--active-chip-text)" }}
                  >
                    {loadingMore
                      ? "加载中..."
                      : loadMoreError
                        ? "重试加载更多"
                        : "加载更多搜索结果"}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 8. 公开用户名片（完整资料、统计、4 分栏动态/徽章、关注与私信） ==================== */
function formatProfileReadTime(seconds: number): string {
  if (!seconds || seconds <= 0) return "0 分钟";
  const hours = Math.floor(seconds / 3600);
  if (hours > 0) return `${hours} 小时`;
  return `${Math.max(1, Math.floor(seconds / 60))} 分钟`;
}

function userActionTypeLabel(actionType: number): string {
  switch (actionType) {
    case 1:
      return "送出赞";
    case 2:
      return "获得赞";
    case 4:
      return "发表主题";
    case 5:
      return "发表回复";
    default:
      return "社区动态";
  }
}

export const PublicUserCardModal: React.FC<{
  username: string;
  isAuthorized: boolean;
  currentUsername?: string | null;
  lastVerifiedAtMs?: number | null;
  onTriggerVerify?: () => void;
  onStartPm: (recipientUsername: string) => void;
  onStartChat?: (recipientUsername: string) => Promise<void>;
  onOpenTopic: (topicId: number, title: string, postNumber?: number) => void;
  onInspectUser?: (username: string) => void;
  onInspectBadge?: (badge: GrantedBadge) => void;
  onOpenSiteBadges?: () => void;
  onOpenInAppUrl?: (url: string) => void;
  onRequestGuestLogin?: (title: string, subtitle: string, target?: GuestTarget) => void;
  onClose: () => void;
}> = ({
  username,
  isAuthorized,
  currentUsername,
  lastVerifiedAtMs,
  onTriggerVerify,
  onStartPm,
  onStartChat,
  onOpenTopic,
  onInspectUser,
  onInspectBadge,
  onOpenSiteBadges,
  onOpenInAppUrl,
  onRequestGuestLogin,
  onClose,
}) => {
  const [profile, setProfile] = useState<PublicUserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<SubLoadErrorState | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [following, setFollowing] = useState(false);
  const [togglingFollow, setTogglingFollow] = useState(false);
  const [startingChat, setStartingChat] = useState(false);
  const [followError, setFollowError] = useState<SubLoadErrorState | null>(null);

  const [showMoreStats, setShowMoreStats] = useState(false);
  const [activeTab, setActiveTab] = useState<"all" | "topics" | "replies" | "badges">("all");

  const [allActions, setAllActions] = useState<UserActivityItem[]>([]);
  const [topicActions, setTopicActions] = useState<UserActivityItem[] | null>(null);
  const [replyActions, setReplyActions] = useState<UserActivityItem[] | null>(null);
  const [hasMoreAll, setHasMoreAll] = useState(false);
  const [hasMoreTopics, setHasMoreTopics] = useState(false);
  const [hasMoreReplies, setHasMoreReplies] = useState(false);
  const [tabLoading, setTabLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<SubLoadErrorState | null>(null);

  const [allBadges, setAllBadges] = useState<GrantedBadge[] | null>(null);
  const [badgesLoading, setBadgesLoading] = useState(false);
  const [badgesError, setBadgesError] = useState<SubLoadErrorState | null>(null);
  const [badgesRetryNonce, setBadgesRetryNonce] = useState(0);
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs ?? null);

  const [pendingExternalLink, setPendingExternalLink] = useState<ExternalUrlAssessment | null>(
    null
  );
  const [blockedLinkNotice, setBlockedLinkNotice] = useState<string | null>(null);

  const isSelf =
    Boolean(currentUsername) && currentUsername!.toLowerCase() === username.toLowerCase();

  useEffect(() => {
    let alive = true;
    setProfile(null);
    setLoading(true);
    setLoadError(null);
    setFollowError(null);
    setShowMoreStats(false);
    setActiveTab("all");
    setAllActions([]);
    setTopicActions(null);
    setReplyActions(null);
    setAllBadges(null);
    setBadgesError(null);
    setLoadMoreError(null);

    void (async () => {
      try {
        const [loadedProfile, initialActions] = await Promise.all([
          fetchPublicUserProfile(username),
          fetchUserActivityItems(username, null, 0).catch(() => []),
        ]);
        if (!alive) return;
        setProfile(loadedProfile);
        setAllActions(initialActions);
        setHasMoreAll(initialActions.length >= 20);
        if (typeof loadedProfile.isFollowedHint === "boolean") {
          setFollowing(loadedProfile.isFollowedHint);
        }
      } catch (err: any) {
        if (!alive) return;
        setLoadError(classifyVerifyRecoveryError(err, "加载用户资料失败，请重试"));
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [username, reloadToken]);

  // Authoritative follow state via current user's following list (never rely solely on unreliable card flags)
  useEffect(() => {
    if (!isAuthorized || isSelf || !currentUsername) {
      setFollowing(false);
      return;
    }
    let alive = true;
    fetchUserFollowList(currentUsername, false)
      .then((list) => {
        if (!alive) return;
        setFollowing(list.some((u) => u.username.toLowerCase() === username.toLowerCase()));
      })
      .catch(() => {
        // retain profile.isFollowedHint fallback if following list call fails
      });
    return () => {
      alive = false;
    };
  }, [username, isAuthorized, isSelf, currentUsername]);

  // Lazy-load secondary tabs on selection
  useEffect(() => {
    if (!profile) return;
    let alive = true;
    setLoadMoreError(null);

    if (activeTab === "topics" && topicActions === null) {
      setTabLoading(true);
      fetchUserActivityItems(username, "4", 0)
        .then((items) => {
          if (!alive) return;
          setTopicActions(items);
          setHasMoreTopics(items.length >= 20);
        })
        .catch(() => {
          if (!alive) return;
          setTopicActions(allActions.filter((a) => a.actionType === 4));
          setHasMoreTopics(false);
        })
        .finally(() => {
          if (alive) setTabLoading(false);
        });
    } else if (activeTab === "replies" && replyActions === null) {
      setTabLoading(true);
      fetchUserActivityItems(username, "5", 0)
        .then((items) => {
          if (!alive) return;
          setReplyActions(items);
          setHasMoreReplies(items.length >= 20);
        })
        .catch(() => {
          if (!alive) return;
          setReplyActions(allActions.filter((a) => a.actionType === 5));
          setHasMoreReplies(false);
        })
        .finally(() => {
          if (alive) setTabLoading(false);
        });
    } else if (activeTab === "badges" && allBadges === null) {
      setBadgesLoading(true);
      setBadgesError(null);
      fetchUserBadges(username)
        .then((raw) => {
          if (!alive) return;
          setAllBadges(mapSiteBadgeList(raw, true));
        })
        .catch((err: any) => {
          if (!alive) return;
          setBadgesError(classifyVerifyRecoveryError(err, "加载徽章失败，请重试"));
        })
        .finally(() => {
          if (alive) setBadgesLoading(false);
        });
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, profile?.username, badgesRetryNonce]);

  useEffect(() => {
    if (!followError || resolveVerifyRecoveryLabel(followError)) return;
    const t = setTimeout(() => setFollowError(null), 3200);
    return () => clearTimeout(t);
  }, [followError]);

  useEffect(() => {
    if (!blockedLinkNotice) return;
    const t = setTimeout(() => setBlockedLinkNotice(null), 2800);
    return () => clearTimeout(t);
  }, [blockedLinkNotice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (pendingExternalLink) setPendingExternalLink(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pendingExternalLink]);

  const handleSmartUrlClick = (rawHref: string, anchorEl?: HTMLAnchorElement | null) => {
    const href = (rawHref || "").trim();
    if (!href) return;
    const internal = parseInternalForumLink(href, anchorEl);
    if (internal) {
      if (internal.kind === "topic") {
        onClose();
        onOpenTopic(internal.topicId, "社区话题", internal.postNumber);
        return;
      }
      if (internal.kind === "user" && onInspectUser) {
        onInspectUser(internal.username);
        return;
      }
    }
    const assessment = classifyExternalUrl(href, anchorEl?.textContent);
    if (assessment.tier === "BLOCKED") {
      setBlockedLinkNotice(assessment.riskReason || "已拦截不安全链接");
      return;
    }
    if (assessment.tier === "INTERNAL") {
      if (onOpenInAppUrl) onOpenInAppUrl(assessment.normalizedUrl);
      else openUrl(assessment.normalizedUrl);
      return;
    }
    if (assessment.tier === "TRUSTED") {
      openUrl(assessment.normalizedUrl);
      return;
    }
    setPendingExternalLink(assessment);
  };

  const handleFollowClick = async () => {
    if (!isAuthorized) {
      onRequestGuestLogin?.("登录后关注用户", `登录后即可关注 @${username}，订阅对方动态`);
      return;
    }
    if (togglingFollow || !profile) return;
    const prev = following;
    const next = !prev;
    setFollowing(next);
    setTogglingFollow(true);
    setFollowError(null);
    try {
      await toggleFollowUser(profile.username, next);
    } catch (err: any) {
      setFollowing(prev);
      setFollowError(
        classifyVerifyRecoveryError(
          err,
          next ? "关注失败，请稍后重试" : "取消关注失败，请稍后重试"
        )
      );
    } finally {
      setTogglingFollow(false);
    }
  };

  const handlePmClick = () => {
    if (!isAuthorized) {
      onRequestGuestLogin?.("登录后发送私信", `登录后即可向 @${username} 发送站内私信`, { kind:"pm", recipient:profile?.username || username });
      return;
    }
    onClose();
    onStartPm(profile?.username || username);
  };

  const handleChatClick = async () => {
    const recipient = profile?.username || username;
    if (!isAuthorized) {
      onRequestGuestLogin?.("登录后发起一对一聊天", `登录后即可与 @${recipient} 实时聊天`, { kind: "chat", recipient });
      return;
    }
    if (!onStartChat || startingChat) return;
    setStartingChat(true);
    setFollowError(null);
    try {
      await onStartChat(recipient);
      onClose();
    } catch (err: any) {
      setFollowError(
        classifyVerifyRecoveryError(err, err?.message || "无法向该用户发起聊天")
      );
    } finally {
      setStartingChat(false);
    }
  };

  const handleLoadMoreActions = async () => {
    if (loadingMore || activeTab === "badges") return;
    const curList =
      activeTab === "topics"
        ? topicActions ?? []
        : activeTab === "replies"
          ? replyActions ?? []
          : allActions;
    const filter = activeTab === "topics" ? "4" : activeTab === "replies" ? "5" : null;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const next = await fetchUserActivityItems(username, filter, curList.length);
      if (activeTab === "topics") {
        setTopicActions([...curList, ...next]);
        setHasMoreTopics(next.length >= 20);
      } else if (activeTab === "replies") {
        setReplyActions([...curList, ...next]);
        setHasMoreReplies(next.length >= 20);
      } else {
        setAllActions([...curList, ...next]);
        setHasMoreAll(next.length >= 20);
      }
    } catch (err: any) {
      setLoadMoreError(classifyVerifyRecoveryError(err, "加载更多失败，请重试"));
    } finally {
      setLoadingMore(false);
    }
  };

  const distinctBadgeCount =
    allBadges?.length ?? Math.max(profile?.badgeCount ?? 0, profile?.badges.length ?? 0);

  const activeActivityList =
    activeTab === "topics"
      ? topicActions ?? []
      : activeTab === "replies"
        ? replyActions ?? []
        : allActions;

  const activeHasMore =
    activeTab === "topics"
      ? hasMoreTopics
      : activeTab === "replies"
        ? hasMoreReplies
        : hasMoreAll;

  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (followError) {
      setFollowError(null);
    }
    if (loadError && !profile) {
      setReloadToken((n) => n + 1);
    } else if (activeTab === "badges" && badgesError) {
      setBadgesRetryNonce((n) => n + 1);
    } else if (loadMoreError && activeHasMore) {
      void handleLoadMoreActions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastVerifiedAtMs, followError, loadError, profile, activeTab, badgesError, loadMoreError, activeHasMore]);

  // 标记公开用户名片浮层，供增强阅读弹窗判断 Esc 关闭优先级。
  return (
    <div
      data-lindo-public-user-card="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[84vh] w-[540px] max-w-full flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏：标题 + 关注 / 发私信 + 关闭 */}
        <div className="lindo-hairline-b flex h-[48px] shrink-0 items-center justify-between gap-2 px-4">
          <span className="truncate text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
            用户主页
          </span>
          <div className="flex items-center gap-1.5">
            {!isSelf && (profile?.canFollow !== false) && (
              <button
                type="button"
                disabled={togglingFollow}
                onClick={() => void handleFollowClick()}
                className="rounded-full px-3 py-1 text-[12px] font-semibold cursor-pointer disabled:opacity-55"
                style={{
                  backgroundColor: following ? "var(--subtle-surface)" : "var(--publish-btn-bg)",
                  border: "0.5px solid var(--hairline)",
                  color: following ? "var(--ink-secondary)" : "var(--publish-btn-fg)",
                }}
              >
                {following ? "已关注" : "+ 关注"}
              </button>
            )}
            {!isSelf && (
              <button
                type="button"
                onClick={handlePmClick}
                className="lindo-interactive inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-medium"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <LinDoIcons.Mail size={13.5} />
                <span>发私信</span>
              </button>
            )}
            {!isSelf && onStartChat && profile?.canChatUser !== false && (
              <button
                type="button"
                disabled={startingChat}
                onClick={() => void handleChatClick()}
                className="lindo-interactive inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-medium disabled:opacity-55"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <LinDoIcons.MessageCircle size={13.5} />
                <span>{startingChat ? "打开中..." : "发起聊天"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭用户主页"
              className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.Close size={15.5} />
            </button>
          </div>
        </div>

        {(followError || blockedLinkNotice) && (
          <div
            role="alert"
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-1.5 text-[12px]"
            style={{
              backgroundColor: "rgba(239, 68, 68, 0.10)",
              color: "#EF4444",
              borderBottom: "0.5px solid rgba(239, 68, 68, 0.25)",
            }}
          >
            <span>{followError?.message || blockedLinkNotice}</span>
            {followError && resolveVerifyRecoveryLabel(followError) && onTriggerVerify && (
              <button
                type="button"
                onClick={onTriggerVerify}
                className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--publish-btn-bg)",
                  color: "var(--publish-btn-fg)",
                }}
              >
                {resolveVerifyRecoveryLabel(followError)}
              </button>
            )}
          </div>
        )}

        {loading && !profile ? (
          <div className="space-y-4 p-5">
            <div className="flex items-center gap-3.5">
              <div className="lindo-shimmer h-[58px] w-[58px] shrink-0 rounded-full" />
              <div className="flex-1 space-y-2">
                <div className="lindo-shimmer h-5 w-36 rounded" />
                <div className="lindo-shimmer h-3.5 w-48 rounded" />
              </div>
            </div>
            <div className="space-y-2">
              <div className="lindo-shimmer h-3.5 w-full rounded" />
              <div className="lindo-shimmer h-3.5 w-4/5 rounded" />
            </div>
            <div className="grid grid-cols-3 gap-3 pt-1">
              <div className="lindo-shimmer h-12 rounded-xl" />
              <div className="lindo-shimmer h-12 rounded-xl" />
              <div className="lindo-shimmer h-12 rounded-xl" />
            </div>
            <div className="space-y-2.5 pt-2">
              <div className="lindo-shimmer h-14 w-full rounded-xl" />
              <div className="lindo-shimmer h-14 w-full rounded-xl" />
            </div>
          </div>
        ) : loadError && !profile ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <MascotIllustration pose="retry" sizePx={48} className="mb-3" />
            <p className="text-[13px]" style={{ color: "var(--ink-secondary)" }}>
              {loadError.message}
            </p>
            <div className="mt-3.5 flex items-center gap-2">
              {resolveVerifyRecoveryLabel(loadError) && onTriggerVerify && (
                <button
                  type="button"
                  onClick={onTriggerVerify}
                  className="rounded-full px-5 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--publish-btn-bg)",
                    color: "var(--publish-btn-fg)",
                  }}
                >
                  {resolveVerifyRecoveryLabel(loadError)}
                </button>
              )}
              <button
                type="button"
                onClick={() => setReloadToken((n) => n + 1)}
                className="rounded-full px-5 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                style={
                  resolveVerifyRecoveryLabel(loadError) && onTriggerVerify
                    ? {
                        backgroundColor: "var(--subtle-surface)",
                        color: "var(--ink-primary)",
                        border: "0.5px solid var(--hairline)",
                      }
                    : {
                        backgroundColor: "var(--publish-btn-bg)",
                        color: "var(--publish-btn-fg)",
                      }
                }
              >
                重试
              </button>
            </div>
          </div>
        ) : profile ? (
          <div className="lindo-scroll flex-1 min-h-0">
            {/* 1. 身份头部 */}
            <div className="px-5 pt-4 pb-3">
              <div className="flex items-start gap-3.5">
                <AvatarWithFlair
                  username={profile.username}
                  avatarTemplate={profile.avatarTemplate}
                  animatedAvatar={profile.animatedAvatar}
                  primaryGroupName={profile.primaryGroupName}
                  flair={profile.flair}
                  sizePx={58}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="truncate text-[18px] font-bold leading-tight"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      {profile.displayName}
                    </span>
                    {(profile.moderator || profile.admin) && (
                      <span
                        title={profile.admin ? "社区管理员" : "社区版主"}
                        aria-label={profile.admin ? "管理员" : "版主"}
                        className="inline-flex shrink-0 items-center"
                        style={{ color: "var(--brand-gold)" }}
                      >
                        <LinDoIcons.ShieldCheck size={14.5} />
                      </span>
                    )}
                    <span className="text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
                      @{profile.username} · {trustLevelLabel(profile.trustLevel)}
                    </span>
                  </div>

                  {profile.title && (
                    <div className="mt-1">
                      <span
                        className={
                          isHolographicTitle(profile.title)
                            ? "lindo-title-holo inline-block text-[12px]"
                            : "inline-block rounded-full px-2 py-0.5 text-[11px] font-medium"
                        }
                        style={
                          isHolographicTitle(profile.title)
                            ? undefined
                            : {
                                backgroundColor: "var(--tonal-pill)",
                                color: "var(--brand-gold)",
                              }
                        }
                      >
                        {profile.title}
                      </span>
                    </div>
                  )}

                  {profile.status && (profile.status.emoji || profile.status.description) && (
                    <div
                      className="mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.8px]"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {profile.status.emoji && (
                        <span className="inline-flex shrink-0 items-center">
                          <StatusEmojiIcon emoji={profile.status.emoji} size={13.5} />
                        </span>
                      )}
                      {profile.status.description && (
                        <span className="truncate">{profile.status.description}</span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* 2. 个人简介（安全拦截 <a> 点击） */}
              {profile.bioExcerptHtml && (
                <SafeForumExcerptHtml
                  html={profile.bioExcerptHtml}
                  dataTestId="user-profile-bio-excerpt"
                  className="lindo-cooked lindo-excerpt-html lindo-scroll mt-3 max-h-[128px] overflow-y-auto pr-1 text-[13px] leading-relaxed"
                  style={{ color: "var(--ink-secondary)" }}
                  onLinkClick={(_resolvedHref, anchor) => {
                    const rawHref = anchor.getAttribute("href") || anchor.href;
                    handleSmartUrlClick(rawHref, anchor);
                  }}
                />
              )}

              {/* 3. 六项元数据条：加入于 / 最近活跃 / 主用户组 / 所在地 / 个人网站（可点击）/ 已解答数 */}
              {(profile.createdAtText ||
                profile.lastSeenText ||
                profile.primaryGroupName ||
                profile.location ||
                profile.websiteName ||
                profile.solvedCount > 0) && (
                <div
                  className="mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11.8px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {profile.createdAtText && <span>加入于 {profile.createdAtText}</span>}
                  {profile.lastSeenText && (
                    <span>最近活跃 {formatRelativeTime(profile.lastSeenText)}</span>
                  )}
                  {profile.primaryGroupName && <span>主用户组 {profile.primaryGroupName}</span>}
                  {profile.location && <span>所在地 {profile.location}</span>}
                  {profile.websiteName && (
                    <button
                      type="button"
                      onClick={() => handleSmartUrlClick(profile.websiteUrl || profile.websiteName)}
                      className="inline-flex max-w-[220px] items-center gap-1 truncate hover:underline cursor-pointer"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      <LinDoIcons.Globe size={11.5} />
                      <span className="truncate">{profile.websiteName}</span>
                    </button>
                  )}
                  {profile.solvedCount > 0 && (
                    <span className="font-semibold" style={{ color: "var(--brand-gold)" }}>
                      已解答 {formatCompactCount(profile.solvedCount)}
                    </span>
                  )}
                </div>
              )}

              {/* 4. 精选可点击徽章条 */}
              {profile.badges.length > 0 && (
                <div className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {profile.badges.slice(0, 8).map((cb) => (
                    <button
                      key={cb.id}
                      type="button"
                      onClick={() => onInspectBadge?.(cb)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
                      style={{
                        backgroundColor: "var(--subtle-surface)",
                        border: "0.5px solid var(--hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      <OfficialBadgeIcon badge={cb} size={13} />
                      <span>{cb.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* 5. 社区数据统计（顶部 3 项 + 展开 5 项，对齐安卓端 3+5 指标） */}
              <div
                className="mt-3.5 rounded-xl px-3.5 py-2.5"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: formatCompactCount(profile.likesReceived), label: "获赞" },
                    { value: String(profile.daysVisited), label: "访问天数" },
                    { value: formatProfileReadTime(profile.timeReadSeconds), label: "阅读时长" },
                  ].map((m) => (
                    <div key={m.label}>
                      <div
                        className="text-[15px] font-semibold tabular-nums"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {m.value}
                      </div>
                      <div className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                        {m.label}
                      </div>
                    </div>
                  ))}
                </div>

                {showMoreStats && (
                  <div
                    className="mt-2.5 grid grid-cols-3 gap-x-2 gap-y-2.5 pt-2.5"
                    style={{ borderTop: "0.5px solid var(--hairline)" }}
                  >
                    {[
                      { value: formatCompactCount(profile.topicsEntered), label: "浏览话题" },
                      { value: formatCompactCount(profile.postsReadCount), label: "阅读帖子" },
                      { value: formatCompactCount(profile.likesGiven), label: "送出赞" },
                      { value: formatCompactCount(profile.topicCount), label: "发表主题" },
                      { value: formatCompactCount(profile.postCount), label: "发表回复" },
                    ].map((m) => (
                      <div key={m.label}>
                        <div
                          className="text-[14px] font-semibold tabular-nums"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {m.value}
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                          {m.label}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowMoreStats((v) => !v)}
                  className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <span>{showMoreStats ? "收起社区数据" : "社区数据"}</span>
                  {showMoreStats ? (
                    <LinDoIcons.ChevronUp size={13} />
                  ) : (
                    <LinDoIcons.ChevronDown size={13} />
                  )}
                </button>
              </div>
            </div>

            {/* 6. 吸顶 4 分栏：全部动态 | 主题 (N) | 回复 (N) | 徽章 (N) */}
            <div
              role="tablist"
              aria-label="用户主页分栏"
              className="lindo-hairline-b lindo-hairline-t sticky top-0 z-10 flex items-center gap-5 px-5 text-[13px]"
              style={{ backgroundColor: "var(--card-surface)" }}
            >
              {(
                [
                  { key: "all", label: "全部动态" },
                  { key: "topics", label: `主题 (${profile.topicCount})` },
                  { key: "replies", label: `回复 (${profile.postCount})` },
                  { key: "badges", label: `徽章 (${distinctBadgeCount})` },
                ] as const
              ).map((tab) => {
                const selected = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(tab.key)}
                    className="relative select-none py-2.5 tabular-nums transition-colors cursor-pointer"
                    style={{
                      color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                      fontWeight: selected ? 600 : 400,
                    }}
                  >
                    <span className="lindo-tab-label" data-label={tab.label}>
                      <span>{tab.label}</span>
                    </span>
                    {selected && (
                      <span
                        className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full"
                        style={{ backgroundColor: "var(--tab-indicator)" }}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* 7. 分栏内容区 */}
            {activeTab === "badges" ? (
              badgesLoading && allBadges === null ? (
                <div className="space-y-2.5 p-5">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="lindo-shimmer h-14 w-full rounded-xl" />
                  ))}
                </div>
              ) : badgesError && allBadges === null ? (
                <div className="px-5 py-10 text-center">
                  <p className="text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
                    {badgesError.message}
                  </p>
                  <div className="mt-2.5 flex items-center justify-center gap-2">
                    {resolveVerifyRecoveryLabel(badgesError) && onTriggerVerify && (
                      <button
                        type="button"
                        onClick={onTriggerVerify}
                        className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }}
                      >
                        {resolveVerifyRecoveryLabel(badgesError)}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setBadgesRetryNonce((n) => n + 1)}
                      className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                      style={
                        resolveVerifyRecoveryLabel(badgesError) && onTriggerVerify
                          ? {
                              backgroundColor: "var(--subtle-surface)",
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--hairline)",
                            }
                          : {
                              backgroundColor: "var(--publish-btn-bg)",
                              color: "var(--publish-btn-fg)",
                            }
                      }
                    >
                      重试
                    </button>
                  </div>
                </div>
              ) : (allBadges ?? []).length === 0 ? (
                <div className="px-5 py-10 text-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
                  暂无已获徽章
                </div>
              ) : (
                <div className="divide-y divide-[var(--hairline)]">
                  {(allBadges ?? []).map((b) => {
                    const tier = badgeTierMeta(b.badgeTypeId);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onInspectBadge?.(b)}
                        className="lindo-interactive flex w-full items-center gap-3 px-5 py-3 text-left"
                      >
                        <span className="shrink-0">
                          <OfficialBadgeIcon badge={b} size={22} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="truncate text-[13.5px] font-semibold"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              {b.name}
                            </span>
                            {b.count && b.count > 1 && (
                              <span
                                className="shrink-0 text-[11px] font-bold tabular-nums"
                                style={{ color: tier.color }}
                              >
                                ×{b.count}
                              </span>
                            )}
                          </div>
                          {(b.description || b.longDescription) && (
                            <div
                              className="mt-0.5 line-clamp-2 text-[12px] leading-snug"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              {b.description || b.longDescription}
                            </div>
                          )}
                        </div>
                        {b.grantedAt && (
                          <span
                            className="shrink-0 text-[11px] tabular-nums"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            {b.grantedAt}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {onOpenSiteBadges && (
                    <div className="px-5 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenSiteBadges();
                        }}
                        className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium"
                        style={{ color: "var(--active-chip-text)" }}
                      >
                        查看全站徽章墙
                      </button>
                    </div>
                  )}
                </div>
              )
            ) : tabLoading && activeActivityList.length === 0 ? (
              <div className="space-y-2.5 p-5">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="lindo-shimmer h-14 w-full rounded-xl" />
                ))}
              </div>
            ) : activeActivityList.length === 0 ? (
              <div className="px-5 py-10 text-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
                暂无公开动态
              </div>
            ) : (
              <div className="divide-y divide-[var(--hairline)]">
                {activeActivityList.map((act, i) => {
                  const cv = act.categoryName
                    ? resolveCategoryVisual(act.categoryName, act.categoryColorHex)
                    : null;
                  return (
                    <button
                      key={`${act.topicId}_${act.postNumber}_${act.actionType}_${i}`}
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTopic(act.topicId, act.title, act.postNumber);
                      }}
                      className="lindo-interactive flex w-full flex-col gap-1 px-5 py-3 text-left"
                    >
                      <div
                        className="flex w-full items-center gap-1.5 text-[11.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        {act.categoryName && cv && (
                          <LinDoCategoryBadge
                            name={act.categoryName}
                            fallbackColor={cv.dotColor}
                            iconSize={11}
                            className="text-[11.5px]"
                          />
                        )}
                        {activeTab === "all" && (
                          <span>
                            {act.categoryName ? "· " : ""}
                            {userActionTypeLabel(act.actionType)}
                          </span>
                        )}
                        {act.postNumber > 1 && <span>· #{act.postNumber} 楼</span>}
                        <span className="ml-auto shrink-0 tabular-nums">
                          {act.createdAt ? formatRelativeTime(act.createdAt) : ""}
                        </span>
                      </div>
                      <div
                        className="line-clamp-2 text-[13.6px] font-semibold leading-snug"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {act.title}
                      </div>
                      {act.excerpt && act.excerpt !== act.title && (
                        <div
                          className="line-clamp-2 text-[12px] leading-relaxed"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          {act.excerpt}
                        </div>
                      )}
                    </button>
                  );
                })}

                {activeHasMore && (
                  <div className="py-3 text-center">
                    {loadMoreError && (
                      <div
                        className="mb-1.5 flex items-center justify-center gap-2 text-[11.5px]"
                        style={{ color: "#EF4444" }}
                      >
                        <span>{loadMoreError.message}</span>
                        {resolveVerifyRecoveryLabel(loadMoreError) && onTriggerVerify && (
                          <button
                            type="button"
                            onClick={onTriggerVerify}
                            className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                            style={{
                              backgroundColor: "var(--publish-btn-bg)",
                              color: "var(--publish-btn-fg)",
                            }}
                          >
                            {resolveVerifyRecoveryLabel(loadMoreError)}
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => void handleLoadMoreActions()}
                      className="lindo-interactive rounded-full px-4 py-1 text-[12px] font-medium disabled:opacity-55"
                      style={{ color: "var(--active-chip-text)" }}
                    >
                      {loadingMore ? "正在加载…" : loadMoreError ? "重试加载更多" : "加载更多"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {pendingExternalLink && (
        <ExternalLinkSafetyModal
          assessment={pendingExternalLink}
          onCancel={() => setPendingExternalLink(null)}
          onConfirm={(remember) => {
            const target = pendingExternalLink;
            setPendingExternalLink(null);
            if (remember && target.canRememberHost && target.hostname) {
              rememberTrustedExternalHost(target.hostname);
            }
            openUrl(target.normalizedUrl);
          }}
        />
      )}
    </div>
  );
};

/* ==================== 9. 增强型多图大图灯箱（支持左右切图 / 滚轮缩放 / 拖拽平移 / 复制图片 / 本地保存） ==================== */
export const ImageLightboxModal: React.FC<{
  src: string;
  images?: string[];
  initialIndex?: number;
  onClose: () => void;
}> = ({ src, images, initialIndex = 0, onClose }) => {
  const gallery = useMemo(() => {
    const list = images && images.length > 0 ? images : [src];
    return list;
  }, [images, src]);
  const [idx, setIdx] = useState(() =>
    Math.max(0, Math.min(gallery.length - 1, initialIndex))
  );
  const currentSrc = gallery[idx] || src;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [copiedMode, setCopiedMode] = useState<"none" | "image" | "link" | "saved">("none");
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; baseX: number; baseY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
  });
  const [failedImage, setFailedImage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const fail = useCallback(() => setFailedImage(currentSrc), [currentSrc]);
  const displaySrc = useForumImageSrc(currentSrc, "", attempt, fail);

  useEffect(() => {
    setFailedImage("");
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNaturalSize({ w: 0, h: 0 });
  }, [currentSrc]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0 && h > 0) {
        setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    const update = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => {
        if (rafId !== 0) cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }
    window.addEventListener("resize", update);
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", update);
    };
  }, []);

  const fittedBaseSize = useMemo(() => {
    if (naturalSize.w <= 0 || naturalSize.h <= 0 || stageSize.w <= 0 || stageSize.h <= 0) {
      return null;
    }
    const maxW = Math.max(120, stageSize.w - 16);
    const maxH = Math.max(120, stageSize.h - 16);
    const ratio = Math.min(maxW / naturalSize.w, maxH / naturalSize.h, 1);
    return {
      w: Math.max(1, naturalSize.w * ratio),
      h: Math.max(1, naturalSize.h * ratio),
    };
  }, [naturalSize, stageSize]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && gallery.length > 1) {
        e.preventDefault();
        setIdx((i) => (i - 1 + gallery.length) % gallery.length);
      } else if (e.key === "ArrowRight" && gallery.length > 1) {
        e.preventDefault();
        setIdx((i) => (i + 1) % gallery.length);
      } else if (matchesShortcutCode(e, ["+", "=", "＋", "＝"], ["Equal", "NumpadAdd"])) {
        e.preventDefault();
        setZoom((z) => Math.min(6, Number((z + 0.25).toFixed(2))));
      } else if (matchesShortcutCode(e, ["-", "－", "—"], ["Minus", "NumpadSubtract"])) {
        e.preventDefault();
        setZoom((z) => {
          const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (matchesShortcutCode(e, ["0", "０"], ["Digit0", "Numpad0"])) {
        e.preventDefault();
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gallery.length]);

  const handleCopyImage = async () => {
    try {
      if (!displaySrc || failedImage === currentSrc) return;
      const resp = await fetch(displaySrc);
      const blob = await resp.blob();
      let pngBlob = blob;
      if (blob.type !== "image/png" && typeof createImageBitmap === "function") {
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(bmp, 0, 0);
        const converted = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), "image/png")
        );
        if (converted) pngBlob = converted;
      }
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
        setCopiedMode("image");
        setTimeout(() => setCopiedMode("none"), 1600);
        return;
      }
    } catch {
      // fallback to URL copy below
    }
    await navigator.clipboard.writeText(currentSrc).catch(() => {});
    setCopiedMode("link");
    setTimeout(() => setCopiedMode("none"), 1600);
  };

  const handleSaveImage = async () => {
    try {
      if (!displaySrc || failedImage === currentSrc) return;
      const resp = await fetch(displaySrc);
      const blob = await resp.blob();
      const rawName = currentSrc.split("/").pop()?.split("?")[0] || `lindo-image-${Date.now()}.png`;
      const isTauri = typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        const savedPath = await saveBinaryFileInRust(rawName, btoa(binary));
        if (savedPath) {
          setCopiedMode("saved");
          setTimeout(() => setCopiedMode("none"), 1600);
        }
        return;
      }
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = rawName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);
      setCopiedMode("saved");
      setTimeout(() => setCopiedMode("none"), 1600);
    } catch {
      // Do not silently auto-open the image in an external browser on failure/cancel.
    }
  };

  // 标记图片灯箱浮层，供增强阅读弹窗判断 Esc 关闭优先级。
  return (
    <div
      data-lindo-lightbox="true"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/88 p-6 select-none"
      onClick={onClose}
      onWheel={(e) => {
        if (Math.abs(e.deltaY) < 1) return;
        e.stopPropagation();
        const step = e.deltaY < 0 ? 0.18 : -0.18;
        setZoom((z) => {
          const next = Math.max(0.5, Math.min(6, Number((z + step).toFixed(2))));
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      }}
      onMouseMove={(e) => {
        if (!dragRef.current.active) return;
        setPan({
          x: dragRef.current.baseX + (e.clientX - dragRef.current.startX),
          y: dragRef.current.baseY + (e.clientY - dragRef.current.startY),
        });
      }}
      onMouseUp={() => {
        dragRef.current.active = false;
      }}
    >
      {/* 左右切图按钮 */}
      {gallery.length > 1 && (
        <>
          <button
            type="button"
            title="上一张 (←)"
            onClick={(e) => {
              e.stopPropagation();
              setIdx((i) => (i - 1 + gallery.length) % gallery.length);
            }}
            className="fixed left-5 top-1/2 z-50 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 cursor-pointer"
            style={{ backgroundColor: "rgba(24, 27, 34, 0.72)", border: "0.5px solid rgba(255,255,255,0.14)" }}
          >
            <LinDoIcons.ChevronLeft size={18} />
          </button>
          <button
            type="button"
            title="下一张 (→)"
            onClick={(e) => {
              e.stopPropagation();
              setIdx((i) => (i + 1) % gallery.length);
            }}
            className="fixed right-5 top-1/2 z-50 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 cursor-pointer"
            style={{ backgroundColor: "rgba(24, 27, 34, 0.72)", border: "0.5px solid rgba(255,255,255,0.14)" }}
          >
            <LinDoIcons.ChevronRight size={18} />
          </button>
        </>
      )}

      <div
        ref={stageRef}
        className="flex flex-1 items-center justify-center overflow-hidden w-full"
        onClick={onClose}
      >
        {failedImage === currentSrc && <button className="lindo-retry-image" type="button"
          onClick={e => { e.stopPropagation(); discardFailedBlob(currentSrc, displaySrc); reloadDirectImageCache(displaySrc || currentSrc); setFailedImage(""); setAttempt(v => v + 1); }}>重试图片</button>}
        <img
          key={currentSrc + ":" + attempt}
          hidden={failedImage === currentSrc}
          onError={fail}
          src={displaySrc || undefined}
          alt=""
          draggable={false}
          onLoad={(e) => {
            const target = e.currentTarget;
            if (target.naturalWidth > 0 && target.naturalHeight > 0) {
              setNaturalSize({ w: target.naturalWidth, h: target.naturalHeight });
            }
          }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (zoom > 1.05) {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            } else {
              setZoom(2.5);
            }
          }}
          onMouseDown={(e) => {
            if (zoom <= 1) return;
            e.stopPropagation();
            e.preventDefault();
            dragRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              baseX: pan.x,
              baseY: pan.y,
            };
          }}
          style={
            fittedBaseSize
              ? {
                  width: `${Math.round(fittedBaseSize.w * zoom)}px`,
                  height: `${Math.round(fittedBaseSize.h * zoom)}px`,
                  maxWidth: "none",
                  maxHeight: "none",
                  flexShrink: 0,
                  transform: `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0)`,
                  transition: dragRef.current.active
                    ? "none"
                    : "width 120ms ease, height 120ms ease, transform 120ms ease",
                }
              : {
                  transform: `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0)`,
                }
          }
          className={
            fittedBaseSize
              ? "rounded-lg object-contain shadow-2xl"
              : "max-h-[84vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
          }
        />
      </div>

      <div
        className="mt-4 flex flex-wrap items-center justify-center gap-1.5 rounded-full px-4 py-1.5 shadow-2xl"
        style={{
          backgroundColor: "rgba(24, 27, 34, 0.92)",
          border: "0.5px solid rgba(255,255,255,0.14)",
          color: "#F3F4F6",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {gallery.length > 1 && (
          <>
            <span className="px-1.5 text-[12px] tabular-nums text-white/75">
              {idx + 1} / {gallery.length}
            </span>
            <span className="h-3.5 w-[0.5px] bg-white/20" />
          </>
        )}
        <button
          type="button"
          onClick={() =>
            setZoom((z) => {
              const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
              if (next <= 1) setPan({ x: 0, y: 0 });
              return next;
            })
          }
          className="rounded-full p-1 hover:bg-white/10 cursor-pointer"
          title="缩小 (-)"
        >
          <LinDoIcons.ZoomOut size={16} />
        </button>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          className="px-1.5 text-[12px] tabular-nums cursor-pointer"
          title="重置缩放 (0)"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(6, Number((z + 0.25).toFixed(2))))}
          className="rounded-full p-1 hover:bg-white/10 cursor-pointer"
          title="放大 (+)"
        >
          <LinDoIcons.ZoomIn size={16} />
        </button>
        <span className="h-3.5 w-[0.5px] bg-white/20" />
        <button
          type="button"
          disabled={!displaySrc || failedImage === currentSrc}
          onClick={() => void handleCopyImage()}
          title={copiedMode === "image" ? "已复制图片" : "复制图片"}
          aria-label="复制图片"
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer"
          style={copiedMode === "image" ? { color: "var(--brand-gold)" } : undefined}
        >
          {copiedMode === "image" ? <LinDoIcons.Check size={15} /> : <LinDoIcons.Copy size={15} />}
        </button>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(currentSrc);
            setCopiedMode("link");
            setTimeout(() => setCopiedMode("none"), 1500);
          }}
          title={copiedMode === "link" ? "已复制图片链接" : "复制图片链接"}
          aria-label="复制图片链接"
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer"
          style={copiedMode === "link" ? { color: "var(--brand-gold)" } : undefined}
        >
          {copiedMode === "link" ? <LinDoIcons.Check size={15} /> : <LinDoIcons.Link size={15} />}
        </button>
        <button
          type="button"
          disabled={!displaySrc || failedImage === currentSrc}
          onClick={() => void handleSaveImage()}
          title={copiedMode === "saved" ? "已保存图片" : "保存图片"}
          aria-label="保存图片"
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer"
          style={copiedMode === "saved" ? { color: "var(--brand-gold)" } : undefined}
        >
          {copiedMode === "saved" ? <LinDoIcons.Check size={15} /> : <LinDoIcons.Download size={15} />}
        </button>
        <button
          type="button"
          onClick={() => openUrl(currentSrc)}
          title="浏览器打开原图"
          aria-label="浏览器打开原图"
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer"
        >
          <LinDoIcons.ExternalLink size={15} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer"
          title="关闭 (Esc)"
          aria-label="关闭"
        >
          <LinDoIcons.Close size={16} />
        </button>
      </div>
    </div>
  );
};

/* ==================== 10. 客户端平滑检查与一键下载升级弹窗 ==================== */
function sanitizeDesktopUpdateNotes(rawNotes: string[]): string[] {
  const out: string[] = [];
  for (const raw of rawNotes) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("```") ||
      trimmed.startsWith("---") ||
      lower.includes("full changelog") ||
      lower.includes("what's changed") ||
      lower.includes("new contributors") ||
      lower.includes("made their first contribution")
    ) {
      continue;
    }
    const cleaned = trimmed
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, "$1")
      .replace(/\s+by\s+@\S+\s+in\s+https?:\/\/\S+/gi, "")
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/\*\*|__|`/g, "")
      .trim()
      .replace(/[:：\-·]+$/, "")
      .trim();
    if (!cleaned || /^chore\(release\)/i.test(cleaned)) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
      if (out.length >= 6) break;
    }
  }
  return out;
}

export function DesktopUpdateNotice({ version, onView, onLater }: {
  version: string;
  onView: () => void;
  onLater: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hovered || focused) return;
    const timer = window.setTimeout(onLater, 15_000);
    return () => window.clearTimeout(timer);
  }, [hovered, focused, onLater]);

  return (
    <aside aria-label="版本更新" onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={event => setFocused(event.currentTarget.contains(event.relatedTarget))}
      className="fixed bottom-5 left-1/2 z-30 flex w-max max-w-[calc(100%_-_1.5rem)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-[var(--hairline)] bg-[var(--card-surface)] px-3 py-1.5 shadow-lg sm:left-24 sm:translate-x-0">
      <span aria-hidden="true" className="text-[var(--active-chip-text)]"><LinDoIcons.Download size={17} /></span>
      <span role="status" className="text-[13px] font-semibold">发现新版本 v{version}</span>
      <button type="button" onClick={onView} className="lindo-interactive h-9 shrink-0 rounded-lg px-2 text-[13px] font-semibold text-[var(--active-chip-text)]">查看</button>
      <button type="button" onClick={onLater} className="lindo-interactive h-9 shrink-0 rounded-lg px-2 text-[13px] text-[var(--ink-secondary)]">稍后</button>
    </aside>
  );
}

export const BetaUpdateConfirmModal: React.FC<{
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ onCancel, onConfirm }) => (
  <div
    className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/58 p-4"
    onClick={onCancel}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="beta-update-confirm-title"
      className="w-[384px] max-w-full rounded-2xl p-5 shadow-2xl"
      style={{
        backgroundColor: "var(--card-surface)",
        border: "0.5px solid var(--hairline)",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: "var(--active-chip-bg)",
            color: "var(--brand-gold)",
          }}
        >
          <LinDoIcons.Rocket size={15} />
        </span>
        <div
          id="beta-update-confirm-title"
          className="text-[16px] font-semibold leading-snug"
          style={{ color: "var(--ink-primary)" }}
        >
          体验 Beta 测试版
          <div className="mt-0.5 text-xs font-normal text-[var(--ink-secondary)]">我的 → Beta 版本 · 当前 {getEffectiveDesktopAppVersion()}</div>
        </div>
        <CopyFeature id="beta"/>
      </div>

      <ul
        className="mt-3.5 space-y-2 text-[13px] leading-[1.58]"
        style={{ color: "var(--ink-secondary)" }}
      >
        <li className="flex items-start gap-2">
          <span
            className="mt-[8px] h-1 w-1 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--brand-gold)" }}
          />
          <span>
            Beta 版本包含尚未正式发布的新功能与问题修复，可能存在不稳定、闪退或界面调整等情况，建议按需体验。
          </span>
        </li>
        <li className="flex items-start gap-2">
          <span
            className="mt-[8px] h-1 w-1 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--ink-tertiary)" }}
          />
          <span>Beta 版本仅支持在此手动获取，不会触发全局更新弹窗提醒。</span>
        </li>
        <li className="flex items-start gap-2">
          <span
            className="mt-[8px] h-1 w-1 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--ink-tertiary)" }}
          />
          <span>
            正式版发布后，应用仍会照常推送正式版更新提示，并可直接覆盖升级回正式版，不影响现有数据。
          </span>
        </li>
      </ul>

      <div className="lindo-settings-actions">
        <button type="button" onClick={onCancel} className="lindo-settings-button">取消</button>
        <button type="button" onClick={onConfirm} className="lindo-settings-button is-primary">检查 Beta 版本</button>
      </div>
    </div>
  </div>
);

export const DesktopUpdateModal: React.FC<{
  info: DesktopUpdateInfo;
  isBeta?: boolean;
  installing: boolean;
  progress: UpdateProgressPayload | null;
  error: string | null;
  onStartInstall: () => void;
  onClose: () => void;
}> = ({ info, isBeta = false, installing, progress, error, onStartInstall, onClose }) => {
  const cleanNotes = useMemo(() => sanitizeDesktopUpdateNotes(info.notes || []), [info.notes]);
  const pct = Math.max(2, Math.min(100, progress?.percent ?? 2));

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/58 p-4"
      onClick={() => {
        if (!installing) onClose();
      }}
    >
      <div
        role="dialog" aria-modal="true" aria-labelledby="desktop-update-title"
        className="w-[360px] max-w-full rounded-2xl p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div id="desktop-update-title" className="flex items-center gap-2 text-[16px] font-semibold leading-snug" style={{ color: "var(--ink-primary)" }}>
          <span>{isBeta ? `Beta 测试版 v${info.latestVersion}` : `发现新版本 v${info.latestVersion}`}</span>
          {isBeta && (
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-none"
              style={{
                backgroundColor: "var(--active-chip-bg)",
                color: "var(--brand-gold)",
              }}
            >
              BETA
            </span>
          )}
        </div>
        <div className="mt-1 text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
          当前 v{info.currentVersion}
        </div>

        {cleanNotes.length > 0 && (
          <>
            <div className="my-3.5 h-[0.5px] w-full" style={{ backgroundColor: "var(--hairline)" }} />
            <div
              className="lindo-scroll max-h-[164px] space-y-1.5 text-[13px] leading-[19px]"
              style={{ color: "var(--ink-secondary)" }}
            >
              {cleanNotes.map((line, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <span
                    className="mt-[7px] h-1 w-1 shrink-0 rounded-full"
                    style={{ backgroundColor: "var(--ink-tertiary)" }}
                  />
                  <span>{line}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {installing && (
          <div className="mt-4 space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
                {pct >= 96
                  ? "正在校验与安装..."
                  : isBeta
                    ? "正在下载 Beta 测试版..."
                    : "正在下载更新..."}
              </span>
              <span className="ml-2 shrink-0 tabular-nums font-medium" style={{ color: "var(--ink-primary)" }}>
                {pct}%
              </span>
            </div>
            <div
              className="h-1 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--subtle-surface)" }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-150 ease-out"
                style={{
                  width: `${pct}%`,
                  backgroundColor: "var(--brand-gold)",
                }}
              />
            </div>
          </div>
        )}

        {error && (
          <div
            className="mt-3.5 rounded-lg px-3 py-2.5 text-[12px] leading-relaxed"
            style={{
              backgroundColor: "var(--error-bg)",
              color: "var(--error-fg)",
            }}
          >
            <div>{error}</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  openUrl(
                    info.dmgUrl ||
                      info.zipUrl ||
                      "https://github.com/lucaslus/LinDo/releases"
                  )
                }
                className="text-[12px] font-medium hover:underline cursor-pointer"
                style={{ color: "var(--brand-gold)" }}
              >
                使用浏览器下载安装包
              </button>
              <button
                type="button"
                onClick={() => {
                  const fallbackUrl =
                    info.dmgUrl ||
                    info.zipUrl ||
                    "https://github.com/lucaslus/LinDo/releases";
                  void navigator.clipboard?.writeText(fallbackUrl).catch(() => {});
                }}
                className="text-[12px] font-medium hover:underline cursor-pointer"
                style={{ color: "var(--ink-secondary)" }}
              >
                复制下载链接
              </button>
            </div>
          </div>
        )}

        <div className="mt-4.5 pt-0.5">
          {installing ? (
            <div
              className="flex h-9 w-full items-center justify-center rounded-lg text-[13px] font-medium whitespace-nowrap"
              style={{
                backgroundColor: "var(--subtle-surface)",
                color: "var(--ink-tertiary)",
              }}
            >
              正在更新...
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="lindo-interactive flex h-9 items-center justify-center rounded-lg text-[13px] font-medium whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  color: "var(--ink-secondary)",
                }}
              >
                稍后
              </button>
              <button
                type="button"
                onClick={onStartInstall}
                className="flex h-9 items-center justify-center rounded-lg text-[13px] font-semibold whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: "var(--publish-btn-bg)",
                  color: "var(--publish-btn-fg)",
                }}
              >
                {isBeta ? "下载 Beta" : "下载更新"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 外链安全风险分级确认弹窗（对齐官方 Web Theme #128） ==================== */
export const ExternalLinkSafetyModal: React.FC<{
  assessment: ExternalUrlAssessment;
  onConfirm: (rememberHost: boolean) => void;
  onCancel: () => void;
}> = ({ assessment, onConfirm, onCancel }) => {
  const [rememberHost, setRememberHost] = useState(false);
  const [copied, setCopied] = useState(false);
  const isRisky = assessment.tier === "RISKY";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/62 p-4"
      onClick={onCancel}
    >
      <div
        className="w-[440px] max-w-full rounded-2xl p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: isRisky
                  ? "rgba(245, 158, 11, 0.14)"
                  : "var(--subtle-surface)",
                color: isRisky ? "#F59E0B" : "var(--ink-primary)",
              }}
            >
              {isRisky ? <LinDoIcons.AlertTriangle size={19} /> : <LinDoIcons.Globe size={19} />}
            </div>
            <div>
              <div className="text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                {isRisky ? "注意外部链接风险" : "即将离开 LINUX DO"}
              </div>
              <div className="mt-0.5 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                目标域名：
                <span className="ml-1 font-semibold" style={{ color: "var(--ink-primary)" }}>
                  {assessment.hostname || "外部站点"}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            <LinDoIcons.Close size={15} />
          </button>
        </div>

        {isRisky && assessment.riskReason && (
          <div
            className="mt-3.5 rounded-xl px-3 py-2.5 text-[12.2px] leading-relaxed"
            style={{
              backgroundColor: "rgba(245, 158, 11, 0.10)",
              border: "0.5px solid rgba(245, 158, 11, 0.35)",
              color: "var(--ink-primary)",
            }}
          >
            {assessment.riskReason}
          </div>
        )}

        <div
          className="mt-3.5 flex items-start justify-between gap-2 rounded-xl px-3 py-2.5"
          style={{
            backgroundColor: "var(--subtle-surface)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <div
            className="lindo-selectable max-h-[76px] flex-1 overflow-y-auto break-all font-mono text-[11.8px] leading-relaxed"
            style={{ color: "var(--ink-secondary)" }}
          >
            {assessment.normalizedUrl}
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(assessment.normalizedUrl);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
            className="lindo-interactive flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px]"
            style={{ color: copied ? "var(--brand-gold)" : "var(--ink-secondary)" }}
          >
            {copied ? <LinDoIcons.Check size={12.5} /> : <LinDoIcons.Copy size={12.5} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>

        {assessment.canRememberHost && !isRisky && (
          <label
            className="mt-3.5 flex cursor-pointer items-center gap-2 text-[12.3px] select-none"
            style={{ color: "var(--ink-secondary)" }}
          >
            <input
              type="checkbox"
              checked={rememberHost}
              onChange={(e) => setRememberHost(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-amber-400 cursor-pointer"
            />
            <span>信任 {assessment.hostname}，下次直接打开</span>
          </label>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="lindo-interactive rounded-full px-4 py-1.5 text-[12.5px] font-medium"
            style={{ color: "var(--ink-secondary)" }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onConfirm(rememberHost)}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.8px] font-semibold cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            <span>继续访问</span>
            <LinDoIcons.ExternalLink size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};

/* ==================== 13. 原生全站徽章墙弹窗（发现页直开，不再跳 WebView） ==================== */
export const SiteBadgesModal: React.FC<{
  lastVerifiedAtMs?: number | null;
  onTriggerVerify?: () => void;
  onInspectBadge: (badge: GrantedBadge) => void;
  onClose: () => void;
}> = ({ lastVerifiedAtMs, onTriggerVerify, onInspectBadge, onClose }) => {
  const [badges, setBadges] = useState<GrantedBadge[]>([]);
  const queryInput = useImeSearchInput("");
  const query = useDeferredValue(queryInput.committedValue);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<SubLoadErrorState | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const lastHandledVerifyAtRef = useRef<number | null>(lastVerifiedAtMs ?? null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetchSiteBadges()
      .then((list) => {
        if (alive) setBadges(mapSiteBadgeList(list, false));
      })
      .catch((e: any) => {
        if (alive) setError(classifyVerifyRecoveryError(e, "加载全站徽章失败"));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [retryNonce]);

  useEffect(() => {
    if (!lastVerifiedAtMs || lastVerifiedAtMs === lastHandledVerifyAtRef.current) return;
    lastHandledVerifyAtRef.current = lastVerifiedAtMs;
    if (error) {
      setRetryNonce((n) => n + 1);
    }
  }, [lastVerifiedAtMs, error]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return badges;
    return badges.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        (b.description || "").toLowerCase().includes(q)
    );
  }, [badges, query]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/58 p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="flex h-[min(640px,84vh)] w-[min(820px,92vw)] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="lindo-hairline-b flex h-[50px] shrink-0 items-center justify-between gap-3 px-5">
          <div className="flex items-center gap-2">
            <LinDoIcons.Trophy size={16.5} style={{ color: "var(--brand-gold)" }} />
            <span className="text-[15px] font-semibold" style={{ color: "var(--ink-primary)" }}>
              全站徽章墙
            </span>
            {!loading && (
              <span className="text-[12px] tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
                {filtered.length} 枚
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div
              className="flex h-8 w-52 items-center gap-1.5 rounded-lg px-2.5"
              style={{
                backgroundColor: "var(--subtle-surface)",
                border: "0.5px solid var(--hairline)",
              }}
            >
              <LinDoIcons.Search size={13.5} style={{ color: "var(--ink-tertiary)" }} />
              <input
                type="text"
                {...queryInput.inputProps}
                placeholder="筛选徽章名称..."
                className="flex-1 bg-transparent text-[12.5px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
            </div>
            <button
              type="button"
              onClick={onClose}
              className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.Close size={15} />
            </button>
          </div>
        </header>

        <div className="lindo-scroll flex-1 min-h-0 p-5">
          {loading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="lindo-shimmer h-20 rounded-xl" />
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-[13px]" style={{ color: "var(--error-fg)" }}>
                {error.message}
              </p>
              <div className="mt-3 flex items-center gap-2">
                {resolveVerifyRecoveryLabel(error) && onTriggerVerify && (
                  <button
                    type="button"
                    onClick={onTriggerVerify}
                    className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    {resolveVerifyRecoveryLabel(error)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="rounded-full px-4 py-1 text-[12px] font-semibold cursor-pointer"
                  style={
                    resolveVerifyRecoveryLabel(error) && onTriggerVerify
                      ? {
                          backgroundColor: "var(--subtle-surface)",
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--hairline)",
                        }
                      : {
                          backgroundColor: "var(--publish-btn-bg)",
                          color: "var(--publish-btn-fg)",
                        }
                  }
                >
                  重试
                </button>
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
              未找到匹配的徽章
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {filtered.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onInspectBadge(b)}
                  className="lindo-interactive flex items-start gap-2.5 rounded-xl p-3 text-left"
                  style={{
                    backgroundColor: "var(--subtle-surface)",
                    border: "0.5px solid var(--hairline)",
                  }}
                >
                  <span className="mt-0.5 shrink-0">
                    <OfficialBadgeIcon badge={b} size={22} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {b.name}
                    </div>
                    {b.description && (
                      <div
                        className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        {b.description.replace(/<[^>]+>/g, "")}
                      </div>
                    )}
                    {b.grantCount != null && b.grantCount > 0 && (
                      <div className="mt-1 text-[10.8px] tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
                        {formatCompactCount(b.grantCount)} 人已获得
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
