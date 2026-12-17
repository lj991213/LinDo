/**
 * 增强阅读弹窗：以弹层形式快速阅读整帖及其楼中楼回复。
 * 主要能力：
 * - 通过 `/n/-` 接口加载嵌套回复树，不支持时降级为标准话题 JSON
 * - 复用首页的楼层导航与右侧楼层滑轨，支持异步定位任意楼层
 * - 楼层可见性统计 + 真实停留时长上报，更新阅读进度
 * - 点赞/表情回应/Boost/投票/回复/上传附件/收藏等互动操作
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_ENABLED_REACTIONS,
  SiteError,
  canShowPostBoostAction,
  classifyBoostSubmitFailure,
  deletePostBoost,
  deletePostFloor,
  extractTauriErrorMessage,
  fetchAllNestedTopicChildren,
  fetchNestedTopicTree,
  fetchPostByNumber,
  fetchPostLocationById,
  fetchPostsByIds,
  fetchSiteCustomEmojis,
  fetchSiteEnabledReactions,
  fetchTopicDetail,
  isPostOwnedByCurrentUser,
  isPostReactionBlocked,
  publishReply,
  removePollVote,
  removeTopicBookmarks,
  sendPostBoost,
  sendTopicTimingsBatch,
  toggleCorePostLike,
  togglePostBookmark,
  togglePostReaction,
  uploadMediaToSite,
  voteInPoll,
} from "../lib/api";
import {
  buildUploadPlaceholder,
  fileToPreparedUpload,
  formatUploadedMarkdown,
  handleComposerTextareaPaste,
  hasUnfinishedUploadPlaceholder,
  type PreparedUploadFile,
} from "../lib/composerMedia";
import {
  isDirectImageAssetHref,
  parseInternalForumLink,
  prepareCookedHtml,
  prepareCookedHtmlCached,
} from "../lib/cooked";
import {
  attachEnhancedChildren,
  buildEnhancedTreeFromFlatPosts,
  canVoteInEnhancedPoll,
  computeEnhancedStreamGaps,
  createEnhancedReadTracker,
  enhancedLikeActed,
  enhancedLikeDisplayCount,
  enhancedPollBounds,
  findEnhancedNode,
  formatEnhancedTime,
  indexEnhancedTree,
  insertEnhancedReply,
  isEnhancedPollClosed,
  isEnhancedPollRenderable,
  isEnhancedPostDeleted,
  mergeCoveredStreamRanges,
  mergeEnhancedPost,
  mergeEnhancedPostsIntoTree,
  parseEnhancedNestedChildren,
  parseEnhancedTopicPayload,
  resolveEnhancedTargetFloor,
  updateEnhancedNodeInTree,
  updateEnhancedPostInTree,
  type EnhancedReadTracker,
  type EnhancedReplyNode,
  type EnhancedStreamRange,
  type EnhancedTopicMeta,
} from "../lib/enhancedReading";
import { shouldAnchorMiddleGapFromBelow } from "../lib/postReplyJump";
import { observeCookedForumImages } from "../lib/forumMedia";
import type { GuestTarget } from "../lib/guestAndLinks";
import { computeBoostStats } from "../lib/palette";
import { observeCookedRichContent } from "../lib/richDecorators";
import type {
  CategoryMeta,
  CustomEmojiItem,
  PostBoostItem,
  PostItemModel,
  PostPollModel,
  TopicDetailModel,
  UserProfile,
} from "../lib/types";
import { LinDoIcons } from "./LinDoIcons";
import { ReaderFloorNavigation, ReaderFloorScrubberRail } from "./ReaderEnhancements";
import { AvatarWithFlair } from "./SecondaryScreens";
import { SiteEmojiPicker } from "./SiteEmojiPicker";

/** 内置表情回应 ID 到中文无障碍标签的映射。 */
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

/** Boost 输入框的快捷表情与快捷短语。 */
const BOOST_QUICK_EMOJIS = ["🚀", "🎉", "👍", "❤️", "🔥", "👏", "😂", "🤣", "😮", "🤗", "✨", "💯"];
const BOOST_QUICK_PHRASES = ["✋ 俺也一样", "🚀 前排支持", "🎉 感谢分享", "🔥 太强了", "❤️ 学到了", "🫡 瑞思拜"];
/** 回复输入框的快捷表情。 */
const REPLY_QUICK_EMOJIS = ["😀", "😂", "👍", "❤️", "🎉", "🔥", "🙏", "🤔"];
/** 楼层跳转模式：精确楼层、最近可用楼层、末楼（由共用楼层导航传入）。 */
type EnhancedFloorJumpMode = "exact" | "nearest" | "last";
/** 楼层滚动到顶部时预留的垂直内边距（像素），避免贴边。 */
const ENHANCED_FLOOR_TOP_PADDING = 12;

/** 生成表情回应的兜底图片地址（优先自定义表情映射，其次 twemoji CDN）。 */
function resolveReactionFallbackImg(
  reactionId: string,
  customMap?: Record<string, string>
): string {
  const clean = reactionId.trim().replace(/^:|:$/g, "").toLowerCase();
  if (customMap && customMap[clean]) return customMap[clean];
  const normalized = ["+1", "thumbsup", "thumb_up"].includes(clean)
    ? "+1"
    : ["-1", "thumbsdown"].includes(clean)
      ? "-1"
      : clean;
  return `https://cdn.ldstatic.com/images/emoji/twemoji/${normalized}.png?v=12`;
}

/** 生成表情按钮的无障碍标签，例如「赞 12」或「鼓掌」。 */
function reactionAriaLabel(reactionId: string, count?: number): string {
  const label = REACTION_LABEL_MAP[reactionId] || reactionId;
  return count != null ? `${label} ${count}` : label;
}

/** 渲染单个表情回应图标（图片异步懒加载）。 */
function ReactionImage({
  id,
  customEmojiUrlMap,
  className = "h-4 w-4",
}: {
  id: string;
  customEmojiUrlMap: Record<string, string>;
  className?: string;
}) {
  return (
    <img
      src={resolveReactionFallbackImg(id, customEmojiUrlMap)}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      className={`${className} shrink-0 object-contain`}
    />
  );
}

/** 按楼层号升序排序回复节点，保持评论区顺序稳定。 */
function sortNodesByPostNumber(nodes: EnhancedReplyNode[]): EnhancedReplyNode[] {
  return [...nodes].sort((a, b) => a.post.postNumber - b.post.postNumber);
}

/** 用话题详情/已读信息补全 `/n/-` 响应中缺失的元信息（标题、分类、楼层数等）。 */
function supplementMeta(
  meta: EnhancedTopicMeta,
  detail?: TopicDetailModel | null
): EnhancedTopicMeta {
  if (!detail) return meta;
  const detailPostsCount = Math.max(1, Number(detail.postsCount) || 1);
  const detailHighest = Math.max(1, Number(detail.highestPostNumber) || detailPostsCount);
  return {
    ...meta,
    title: meta.title || detail.title || "",
    categoryId: meta.categoryId ?? detail.categoryId,
    categoryName: meta.categoryName || detail.categoryName,
    tags: meta.tags.length > 0 ? meta.tags : detail.tags ?? [],
    postsCount:
      meta.postsCount > 1
        ? Math.max(meta.postsCount, detailPostsCount)
        : detailPostsCount > 1
          ? detailPostsCount
          : meta.postsCount,
    highestPostNumber: Math.max(meta.highestPostNumber, detailHighest),
    views: meta.views ?? (detail.views > 0 ? detail.views : undefined),
    bookmarked: meta.bookmarked || detail.bookmarked,
    bookmarkId: meta.bookmarkId ?? detail.bookmarkId ?? null,
    opUsername: meta.opUsername || detail.opUsername,
    lastReadPostNumber: meta.lastReadPostNumber ?? detail.lastReadPostNumber ?? null,
  };
}

/** 乐观更新表情回应：本地先加减计数、切换当前回应，失败时由上层不提交或刷新修正。 */
function applyOptimisticReactionToggle(post: PostItemModel, reactionId: string): PostItemModel {
  const current = post.currentUserReaction;
  const reactions = post.reactions.map((item) => ({ ...item }));
  const adjust = (id: string, delta: number) => {
    const index = reactions.findIndex((item) => item.id === id);
    if (index >= 0) {
      const nextCount = reactions[index].count + delta;
      if (nextCount > 0) reactions[index] = { ...reactions[index], count: nextCount };
      else reactions.splice(index, 1);
    } else if (delta > 0) {
      reactions.push({ id, count: delta });
    }
  };
  let nextCurrent: string | null = null;
  if (current === reactionId) {
    adjust(reactionId, -1);
  } else {
    if (current) adjust(current, -1);
    adjust(reactionId, 1);
    nextCurrent = reactionId;
  }
  reactions.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const reactionTotal = reactions.reduce((sum, item) => sum + item.count, 0);
  return {
    ...post,
    reactions,
    currentUserReaction: nextCurrent,
    likeCount: reactionTotal || (nextCurrent ? post.likeCount : Math.max(0, post.likeCount - 1)),
  };
}

/** 根据投票前后选项集合，乐观计算各选项票数、参与人数与当前用户选择。 */
function buildOptimisticPollVote(
  poll: PostPollModel,
  previousVotes: readonly string[],
  nextVotes: readonly string[]
): PostPollModel {
  const previous = new Set(previousVotes);
  const next = new Set(nextVotes);
  let voters = Math.max(0, Number(poll.voters) || 0);
  if (previous.size > 0 && next.size === 0) voters = Math.max(0, voters - 1);
  else if (previous.size === 0 && next.size > 0) voters += 1;
  return {
    ...poll,
    myVotes: [...nextVotes],
    voters,
    options: poll.options.map((option) => {
      let delta = 0;
      if (next.has(option.id) && !previous.has(option.id)) delta += 1;
      if (previous.has(option.id) && !next.has(option.id)) delta -= 1;
      return { ...option, votes: Math.max(0, option.votes + delta) };
    }),
  };
}

/**
 * 楼层投票卡片：支持单选/多选、更新投票与撤销投票。
 * 投票成功优先使用服务端回执，否则本地乐观更新票数后通知父组件写回楼层数据。
 */
const EnhancedPollCard = React.memo(function EnhancedPollCard({
  poll,
  postId,
  postNumber,
  topicId,
  isAuthorized,
  onRequestGuestLogin,
  onUpdated,
}: {
  poll: PostPollModel;
  postId: number;
  postNumber: number;
  topicId: number;
  isAuthorized: boolean;
  onRequestGuestLogin?: (title: string, subtitle: string, target?: GuestTarget) => void;
  onUpdated: (postNumber: number, pollName: string, nextPoll: PostPollModel, myVotes: string[]) => void;
}) {
  // 已保存的投票集合及其序列化键，用于监听服务端投票变化并重置本地选择。
  const savedVotes = poll.myVotes ?? [];
  const savedKey = savedVotes.join("\u0001");
  // 本地选中的选项（多选时先勾选，点击「投票」再提交）。
  const [selected, setSelected] = useState<string[]>(() => [...savedVotes]);
  const [busy, setBusy] = useState(false);
  // 同步互斥标记，避免快速连点绕过 React 状态更新时序。
  const busyRef = useRef(false);
  const [status, setStatus] = useState("");
  const [statusIsError, setStatusIsError] = useState(false);

  useEffect(() => {
    setSelected([...savedVotes]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey, poll.name]);

  // 派生展示状态：是否关闭/可投票、选项数上下限、参与人数、票数是否完整。
  const closed = isEnhancedPollClosed(poll);
  const canVote = canVoteInEnhancedPoll(poll);
  const bounds = enhancedPollBounds(poll);
  const voters = Math.max(0, Number(poll.voters) || 0);
  const allVotesFinite = poll.options.every((option) => Number.isFinite(option.votes));
  const selectedSet = new Set(selected);
  const savedSet = new Set(savedVotes);

  /** 未登录用户尝试投票时，提示登录引导。 */
  const promptGuest = () => {
    if (onRequestGuestLogin) {
      onRequestGuestLogin("登录后参与投票", "登录 LINUX DO 账号后即可参与投票");
    }
  };

  /** 提交指定选项集合：服务端回执优先，失败则保留原选择并显示错误。 */
  const submitVote = async (optionIds: string[]) => {
    if (!canVote || busyRef.current || !postId) return;
    if (!isAuthorized) {
      promptGuest();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setStatus("投票中…");
    setStatusIsError(false);
    try {
      const result = await voteInPoll(postId, poll.name, optionIds);
      const nextVotes = result.myVotes.length ? result.myVotes : optionIds;
      const nextPoll = result.poll
        ? { ...result.poll, myVotes: nextVotes }
        : buildOptimisticPollVote(poll, savedVotes, nextVotes);
      onUpdated(postNumber, poll.name, nextPoll, nextVotes);
      setSelected([...nextVotes]);
      setStatus("");
    } catch (err) {
      setStatusIsError(true);
      setStatus(`投票失败：${extractTauriErrorMessage(err, "请稍后重试")}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** 撤销当前用户在此投票中的选择。 */
  const removeVote = async () => {
    if (!canVote || busyRef.current || !postId) return;
    if (!isAuthorized) {
      promptGuest();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setStatus("取消投票中…");
    setStatusIsError(false);
    try {
      const nextPollRaw = await removePollVote(postId, poll.name);
      const nextPoll = nextPollRaw
        ? { ...nextPollRaw, myVotes: [] }
        : buildOptimisticPollVote(poll, savedVotes, []);
      onUpdated(postNumber, poll.name, nextPoll, []);
      setSelected([]);
      setStatus("");
    } catch (err) {
      setStatusIsError(true);
      setStatus(`取消投票失败：${extractTauriErrorMessage(err, "请稍后重试")}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** 处理选项点击：多选切换勾选（校验上限），单选则直接投票或撤销。 */
  const handleOptionClick = (optionId: string) => {
    if (!canVote || busy) return;
    if (!isAuthorized) {
      promptGuest();
      return;
    }
    if (poll.type === "multiple") {
      const alreadySelected = selectedSet.has(optionId);
      if (!alreadySelected && selected.length >= bounds.max) {
        setStatusIsError(false);
        setStatus(`最多可选 ${bounds.max} 项`);
        return;
      }
      setSelected((previous) =>
        alreadySelected ? previous.filter((id) => id !== optionId) : [...previous, optionId]
      );
      setStatus("");
      return;
    }
    if (savedSet.has(optionId)) void removeVote();
    else void submitVote([optionId]);
  };

  // 顶部元信息片段：多选规则、关闭状态、参与人数。
  const metaParts: string[] = [];
  if (poll.type === "multiple") metaParts.push(`多选（可选 ${bounds.min}-${bounds.max} 项）`);
  if (closed) metaParts.push("已关闭");
  if (allVotesFinite && Number.isFinite(Number(poll.voters))) metaParts.push(`${voters} 人投票`);
  else if (savedVotes.length > 0) metaParts.push("已选择");

  // 投票标题 HTML 经统一清理后渲染。
  const titleHtml = poll.title
    ? prepareCookedHtmlCached(poll.title, { stripPolls: true, currentTopicId: topicId })
    : "";

  return (
    <div
      className="lindo-enhanced-poll mt-3 rounded-xl p-3"
      data-enhanced-poll={poll.name}
      data-loading={busy ? "true" : undefined}
      style={{
        backgroundColor: "var(--subtle-surface)",
        border: "0.5px solid var(--hairline)",
      }}
    >
      {titleHtml && (
        <div
          className="lindo-cooked lindo-enhanced-poll-html mb-1 text-[14px] font-semibold"
          style={{ color: "var(--ink-primary)" }}
          dangerouslySetInnerHTML={{ __html: titleHtml }}
        />
      )}
      {metaParts.length > 0 && (
        <div className="mb-2 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
          {metaParts.join(" · ")}
        </div>
      )}
      <div className="grid gap-1.5">
        {poll.options.map((option) => {
          const optionId = String(option.id);
          const isSelected =
            poll.type === "multiple" ? selectedSet.has(optionId) : savedSet.has(optionId);
          // 票数均有效时才计算百分比并显示进度条，避免未知票数显示误导信息。
          const percent =
            allVotesFinite && voters > 0
              ? Math.max(0, Math.min(100, Math.round((option.votes / voters) * 100)))
              : 0;
          const optionHtml = prepareCookedHtmlCached(option.html, {
            stripPolls: true,
            currentTopicId: topicId,
          });
          return (
            <button
              key={optionId}
              type="button"
              disabled={!canVote || busy}
              aria-pressed={isSelected}
              data-enhanced-poll-option={optionId}
              onClick={() => handleOptionClick(optionId)}
              className="relative w-full overflow-hidden rounded-lg px-2.5 py-2 text-left transition-colors disabled:cursor-default disabled:opacity-65"
              style={{
                backgroundColor: isSelected
                  ? "var(--active-chip-bg)"
                  : "var(--card-surface)",
                border: `0.5px solid ${isSelected ? "color-mix(in srgb, var(--brand-gold) 48%, transparent)" : "var(--hairline)"}`,
                color: "var(--ink-primary)",
              }}
            >
              <span className="relative z-[1] flex items-baseline justify-between gap-3">
                <span
                  className="lindo-cooked lindo-enhanced-poll-html min-w-0 flex-1"
                  dangerouslySetInnerHTML={{ __html: optionHtml }}
                />
                {allVotesFinite && (
                  <span
                    className="shrink-0 text-[11.5px] tabular-nums"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {option.votes} 票 · {percent}%
                  </span>
                )}
              </span>
              {allVotesFinite && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 h-[3px]"
                  style={{
                    width: `${percent}%`,
                    backgroundColor: "var(--brand-gold)",
                    opacity: 0.78,
                  }}
                />
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {poll.type === "multiple" && (
          <>
            <button
              type="button"
              disabled={
                !canVote ||
                busy ||
                selected.length < bounds.min ||
                selected.length > bounds.max
              }
              onClick={() => void submitVote(selected)}
              className="lindo-interactive rounded-lg px-3 py-1 text-[12px] font-medium disabled:cursor-default disabled:opacity-45"
              style={{
                backgroundColor: "var(--publish-btn-bg)",
                color: "var(--publish-btn-fg)",
              }}
            >
              {savedVotes.length > 0 ? "更新投票" : "投票"}
            </button>
            <span className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
              已选 {selected.length}/{bounds.max} 项
            </span>
          </>
        )}
        {savedVotes.length > 0 && !closed && (
          <button
            type="button"
            disabled={!canVote || busy}
            onClick={() => void removeVote()}
            className="lindo-interactive rounded-lg px-2.5 py-1 text-[12px] disabled:cursor-default disabled:opacity-45"
            style={{
              backgroundColor: "var(--tonal-pill)",
              color: "var(--ink-secondary)",
            }}
          >
            撤销投票
          </button>
        )}
      </div>
      <div
        role={statusIsError ? "alert" : "status"}
        className="mt-1 min-h-[18px] text-[11.5px]"
        style={{ color: statusIsError ? "var(--error-fg)" : "var(--ink-tertiary)" }}
      >
        {status}
      </div>
    </div>
  );
});

/**
 * 楼层正文渲染器：清理并注入服务端 HTML，接管引用展开/跳转、代码复制、
 * 视频播放、剧透、图片灯箱、站内链接跳转与 Onebox 点击等交互。
 */
const EnhancedCookedBody = React.memo(function EnhancedCookedBody({
  rawHtml,
  topicId,
  postNumber,
  scrollRootRef,
  onOpenImageLightbox,
  onInspectUser,
  onOpenInAppUrl,
  onOpenTopic,
  onJumpToFloor,
  onToast,
}: {
  rawHtml: string;
  topicId: number;
  postNumber: number;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  onOpenImageLightbox: (src: string, gallery?: { images: string[]; index: number }) => void;
  onInspectUser: (username: string) => void;
  onOpenInAppUrl: (url: string) => void;
  onOpenTopic?: (topicId: number, title: string, postNumber?: number | null) => void;
  onJumpToFloor: (floor: number) => void;
  onToast: (message: string, kind?: "success" | "error") => void;
}) {
  // 正文容器引用，以及图片懒加载/富内容装饰器返回的清理函数。
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  // 统一清理后的正文 HTML；只在原文或话题变化时重新计算。
  const sanitized = useMemo(
    () => prepareCookedHtml(rawHtml, { stripPolls: true, currentTopicId: topicId }),
    [rawHtml, topicId]
  );

  /** 重新挂载图片观察器与富内容装饰器（引用展开后 HTML 被替换时需要重新绑定）。 */
  const hydrate = useCallback(() => {
    cleanupRef.current?.();
    const body = bodyRef.current;
    if (!body) return;
    const cleanupImages = observeCookedForumImages(body);
    const cleanupRich = observeCookedRichContent(body);
    cleanupRef.current = () => {
      cleanupImages();
      cleanupRich();
    };
  }, []);

  // 正文变化时重新 hydrate，卸载时释放观察器。
  useEffect(() => {
    hydrate();
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [sanitized, hydrate]);

  /**
   * 解析站内链接并按链接类型分发：
   * 同话题楼层直接弹窗内跳楼，其他话题交给增强阅读重新打开，用户/分类等交给外部处理器。
   */
  const navigateInternalTarget = (
    rawHref: string,
    anchorEl: HTMLAnchorElement | null,
    hintTitle?: string
  ): boolean => {
    const parsed = parseInternalForumLink(rawHref, anchorEl);
    if (!parsed) return false;
    const cleanTitle = (hintTitle || anchorEl?.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    const title = cleanTitle && !/^https?:\/\//i.test(cleanTitle) ? cleanTitle : undefined;

    if (parsed.kind === "topic") {
      if (parsed.topicId === topicId) {
        onJumpToFloor(parsed.postNumber && parsed.postNumber > 0 ? parsed.postNumber : 1);
      } else if (onOpenTopic) {
        onOpenTopic(
          parsed.topicId,
          title || `话题 #${parsed.topicId}`,
          parsed.postNumber ?? null
        );
      } else {
        onOpenInAppUrl(
          `https://linux.do/t/topic/${parsed.topicId}${parsed.postNumber ? `/${parsed.postNumber}` : ""}`
        );
      }
      return true;
    }
    if (parsed.kind === "post") {
      void fetchPostLocationById(parsed.postId).then((location) => {
        if (!location) {
          onOpenInAppUrl(`https://linux.do/p/${parsed.postId}`);
          return;
        }
        if (location.topicId === topicId) {
          onJumpToFloor(location.postNumber);
        } else if (onOpenTopic) {
          onOpenTopic(
            location.topicId,
            title || location.title || `话题 #${location.topicId}`,
            location.postNumber
          );
        } else {
          onOpenInAppUrl(
            `https://linux.do/t/topic/${location.topicId}/${location.postNumber}`
          );
        }
      });
      return true;
    }
    if (parsed.kind === "user") {
      onInspectUser(parsed.username);
      return true;
    }
    if (parsed.kind === "category" || parsed.kind === "tag") {
      onOpenInAppUrl(rawHref);
      return true;
    }
    return false;
  };

  /**
   * 正文区域事件委托：按 DOM 特征依次处理引用展开、引用跳楼、代码复制、
   * 视频占位播放、剧透、图片灯箱、锚点、@用户与 Onebox 卡片。
   */
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // 1. 引用块「展开完整引用」：本地折叠/展开，首次展开时按需拉取完整楼层内容。
    const quoteExpandBtn = target.closest<HTMLButtonElement>("[data-quote-expand]");
    if (quoteExpandBtn) {
      e.preventDefault();
      e.stopPropagation();
      const aside = quoteExpandBtn.closest<HTMLElement>("aside.quote");
      const blockquote = aside?.querySelector<HTMLElement>("blockquote");
      if (!aside || !blockquote) return;
      const expanded = quoteExpandBtn.getAttribute("aria-expanded") === "true";
      if (expanded) {
        const excerpt = blockquote.dataset.lindoQuoteExcerptHtml;
        if (excerpt !== undefined) {
          blockquote.innerHTML = excerpt;
          hydrate();
        }
        quoteExpandBtn.setAttribute("aria-expanded", "false");
        quoteExpandBtn.setAttribute("title", "展开完整引用");
        return;
      }
      const cachedFull = blockquote.dataset.lindoQuoteFullHtml;
      if (cachedFull !== undefined) {
        if (blockquote.dataset.lindoQuoteExcerptHtml === undefined) {
          blockquote.dataset.lindoQuoteExcerptHtml = blockquote.innerHTML;
        }
        blockquote.innerHTML = cachedFull;
        hydrate();
        quoteExpandBtn.setAttribute("aria-expanded", "true");
        quoteExpandBtn.setAttribute("title", "收起完整引用");
        return;
      }
      const quotedTopicId =
        Number(quoteExpandBtn.getAttribute("data-quote-topic") || 0) || topicId;
      const quotedPostNumber = Number(quoteExpandBtn.getAttribute("data-quote-post") || 0);
      if (quotedTopicId <= 0 || quotedPostNumber <= 0 || quoteExpandBtn.dataset.loading === "1") {
        return;
      }
      quoteExpandBtn.dataset.loading = "1";
      quoteExpandBtn.style.opacity = "0.45";
      void fetchPostByNumber(quotedTopicId, quotedPostNumber)
        .then((loaded) => {
          if (!loaded?.cookedHtml || !blockquote.isConnected) {
            onToast("无法加载完整引用内容", "error");
            return;
          }
          if (blockquote.dataset.lindoQuoteExcerptHtml === undefined) {
            blockquote.dataset.lindoQuoteExcerptHtml = blockquote.innerHTML;
          }
          const fullHtml = prepareCookedHtml(loaded.cookedHtml, {
            stripPolls: false,
            currentTopicId: quotedTopicId,
          });
          blockquote.dataset.lindoQuoteFullHtml = fullHtml;
          blockquote.innerHTML = fullHtml;
          hydrate();
          quoteExpandBtn.setAttribute("aria-expanded", "true");
          quoteExpandBtn.setAttribute("title", "收起完整引用");
        })
        .catch(() => onToast("无法加载完整引用内容", "error"))
        .finally(() => {
          delete quoteExpandBtn.dataset.loading;
          quoteExpandBtn.style.opacity = "";
        });
      return;
    }

    // 2. 引用块「跳转到原楼层」：同话题内直接跳楼，跨话题交给增强阅读继续打开。
    const quoteJumpBtn = target.closest<HTMLButtonElement>("[data-quote-jump-floor]");
    if (quoteJumpBtn) {
      e.preventDefault();
      e.stopPropagation();
      const floor = Number(quoteJumpBtn.getAttribute("data-quote-jump-floor") || 0);
      const quoteTopicId = Number(quoteJumpBtn.getAttribute("data-quote-jump-topic") || 0);
      const quoteTitle = quoteJumpBtn.getAttribute("data-quote-jump-title") || undefined;
      if (floor > 0) {
        if (quoteTopicId > 0 && quoteTopicId !== topicId) {
          if (onOpenTopic) {
            onOpenTopic(quoteTopicId, quoteTitle || `话题 #${quoteTopicId}`, floor);
          } else {
            onOpenInAppUrl(`https://linux.do/t/topic/${quoteTopicId}/${floor}`);
          }
        } else {
          onJumpToFloor(floor);
        }
      }
      return;
    }

    // 3. 代码块复制按钮。
    const copyBtn = target.closest<HTMLButtonElement>("[data-copy-code]");
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      const codeText = copyBtn.parentElement?.querySelector("code")?.textContent || "";
      const originalLabel = copyBtn.textContent || "复制";
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard?.writeText) {
        onToast("复制失败，请手动选择代码", "error");
        return;
      }
      void clipboard
        .writeText(codeText)
        .then(() => {
          copyBtn.textContent = "已复制";
          window.setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.textContent = originalLabel;
          }, 1500);
        })
        .catch(() => onToast("复制失败，请手动选择代码", "error"));
      return;
    }

    // 4. 视频占位符点击后用原生 <video> 替换并自动播放。
    const videoPlaceholder = target.closest<HTMLElement>(
      ".video-placeholder-container[data-video-src]"
    );
    if (videoPlaceholder && !videoPlaceholder.querySelector("video")) {
      const videoSrc = videoPlaceholder.dataset.videoSrc || "";
      if (videoSrc) {
        e.preventDefault();
        e.stopPropagation();
        const video = document.createElement("video");
        video.src = videoSrc;
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        video.setAttribute("playsinline", "");
        videoPlaceholder.replaceChildren(video);
        videoPlaceholder.classList.add("lindo-video-ready");
        const playPromise = video.play?.();
        if (playPromise?.catch) playPromise.catch(() => {});
        return;
      }
    }

    // 5. 剧透内容点击切换显示/隐藏。
    const spoiled = target.closest<HTMLElement>(".spoiled, span.spoiler");
    if (spoiled) {
      e.preventDefault();
      spoiled.classList.toggle("revealed");
      return;
    }

    // 6. 正文图片点击打开灯箱（按住 Alt 或普通图片链接直接看图，网页图片链接保留跳转）。
    if (
      target instanceof HTMLImageElement &&
      !target.classList.contains("emoji") &&
      !target.classList.contains("avatar") &&
      !target.classList.contains("site-icon")
    ) {
      const wrappingAnchor = target.closest<HTMLAnchorElement>("a[href]");
      const wrappingHref = (wrappingAnchor?.getAttribute("href") || "").trim();
      const isWebpageImageLink = Boolean(
        wrappingAnchor &&
          !wrappingAnchor.classList.contains("lightbox") &&
          !wrappingAnchor.closest(".lightbox-wrapper") &&
          (wrappingAnchor.getAttribute("data-image-link") === "1" ||
            (wrappingHref && !isDirectImageAssetHref(wrappingHref)))
      );
      const wrappingOnebox = target.closest<HTMLElement>("aside.onebox");
      const isOneboxThumbnail = Boolean(
        wrappingOnebox &&
          (wrappingOnebox.hasAttribute("data-internal-onebox-href") ||
            wrappingOnebox.hasAttribute("data-onebox-href"))
      );
      if (e.altKey || (!isWebpageImageLink && !isOneboxThumbnail)) {
        e.preventDefault();
        e.stopPropagation();
        const fullSrc =
          target.getAttribute("data-full-src") ||
          target.getAttribute("data-canonical-src") ||
          target.currentSrc ||
          target.getAttribute("src") ||
          "";
        if (!fullSrc) return;
        // 收集同一楼层（不足时扩展到整帖）的可浏览图片，组成灯箱画廊。
        const collectFrom = (scope: HTMLElement | null): string[] => {
          if (!scope) return [];
          const list: string[] = [];
          scope
            .querySelectorAll<HTMLImageElement>(
              ".lindo-cooked img:not(.emoji):not(.avatar):not(.site-icon)"
            )
            .forEach((image) => {
              if (image !== target && image.closest('a[data-image-link="1"], aside.onebox')) {
                return;
              }
              if (image !== target && !e.altKey) {
                const anchor = image.closest<HTMLAnchorElement>("a[href]");
                const href = (anchor?.getAttribute("href") || "").trim();
                if (
                  anchor &&
                  !anchor.classList.contains("lightbox") &&
                  !anchor.closest(".lightbox-wrapper") &&
                  href &&
                  !isDirectImageAssetHref(href)
                ) {
                  return;
                }
              }
              const src =
                image.getAttribute("data-full-src") ||
                image.getAttribute("data-canonical-src") ||
                image.currentSrc ||
                image.getAttribute("src") ||
                "";
              if (src && !list.includes(src)) list.push(src);
            });
          return list;
        };
        const postScope = target.closest<HTMLElement>("[data-enhanced-floor]");
        let gallery = collectFrom(postScope);
        if (gallery.length <= 1 && scrollRootRef.current) {
          const topicGallery = collectFrom(scrollRootRef.current);
          if (topicGallery.length > gallery.length) gallery = topicGallery;
        }
        if (!gallery.includes(fullSrc)) gallery = [fullSrc, ...gallery];
        const index = Math.max(0, gallery.indexOf(fullSrc));
        onOpenImageLightbox(
          fullSrc,
          gallery.length > 1 ? { images: gallery, index } : undefined
        );
        return;
      }
    }

    // 7. 普通锚点：图片灯箱链接、页内锚点、@提及、站内链接、站外链接。
    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (!rawHref) return;
      e.preventDefault();
      if (anchor.classList.contains("lightbox") || anchor.closest(".lightbox-wrapper")) {
        const innerImage = anchor.querySelector<HTMLImageElement>("img");
        const src =
          anchor.getAttribute("href") ||
          innerImage?.getAttribute("data-full-src") ||
          innerImage?.getAttribute("src") ||
          "";
        if (src) onOpenImageLightbox(src);
        return;
      }
      if (rawHref.startsWith("#")) {
        const anchorId = decodeURIComponent(rawHref.slice(1));
        const root = scrollRootRef.current;
        if (anchorId && root) {
          const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
              ? CSS.escape(anchorId)
              : anchorId.replace(/["\\]/g, "\\$&");
          const localTarget = root.querySelector<HTMLElement>(
            `#${escaped}, [name="${escaped}"]`
          );
          localTarget?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        }
        return;
      }
      if (anchor.classList.contains("mention") && anchor.textContent?.startsWith("@")) {
        onInspectUser(anchor.textContent.slice(1).trim());
        return;
      }
      if (navigateInternalTarget(rawHref, anchor)) return;
      onOpenInAppUrl(anchor.href || rawHref);
      return;
    }

    // 8. 站内 Onebox 卡片与通用 Onebox 卡片（未选中文本时整卡可点击）。
    const internalOnebox = target.closest<HTMLElement>("[data-internal-onebox-href]");
    if (internalOnebox && !window.getSelection()?.toString().trim()) {
      const href = internalOnebox.getAttribute("data-internal-onebox-href") || "";
      const title = internalOnebox.querySelector("h3, h4")?.textContent?.trim() || undefined;
      if (href && navigateInternalTarget(href, null, title)) {
        e.preventDefault();
        return;
      }
    }
    const genericOnebox = target.closest<HTMLElement>("[data-onebox-href]");
    if (genericOnebox && !window.getSelection()?.toString().trim()) {
      const href = genericOnebox.getAttribute("data-onebox-href") || "";
      if (href) {
        e.preventDefault();
        onOpenInAppUrl(href);
      }
    }
  };

  return (
    <div
      ref={bodyRef}
      data-enhanced-cooked="true"
      data-enhanced-cooked-floor={postNumber}
      className="lindo-cooked lindo-enhanced-cooked mt-2"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
});

/** 增强阅读弹窗对外暴露的属性和回调集合。 */
export interface EnhancedReadingModalProps {
  /** 要阅读的话题 ID。 */
  topicId: number;
  /** 初始定位楼层：null 从头打开，0 表示按未读进度定位，正数表示指定楼层。 */
  initialPostNumber?: number | null;
  /** 话题标题兜底（接口尚未返回或缺少标题时使用）。 */
  fallbackTitle?: string;
  /** 当前登录用户信息（用于判断本人楼层、Boost 权限等）。 */
  currentUser?: UserProfile | null;
  /** 是否已登录（未登录时互动操作会走登录引导）。 */
  isAuthorized: boolean;
  /** 分类列表，用于把分类 ID 映射为展示名称。 */
  categories?: CategoryMeta[];
  /** 关闭弹窗。 */
  onClose: () => void;
  /** 打开大图灯箱。 */
  onOpenImageLightbox: (src: string, gallery?: { images: string[]; index: number }) => void;
  /** 查看用户资料卡。 */
  onInspectUser: (username: string) => void;
  /** 在应用内打开站外链接或兜底地址。 */
  onOpenInAppUrl: (url: string) => void;
  /** 在增强阅读弹窗中打开另一个话题（保持弹窗形态）。 */
  onOpenEnhancedTopic?: (
    topicId: number,
    title: string,
    postNumber?: number | null
  ) => void;
  /** 关闭增强阅读并回到首页原生话题阅读器。 */
  onOpenNativeTopic?: (
    topicId: number,
    title: string,
    postNumber?: number | null
  ) => void;
  /** 阅读进度成功上报后通知外层更新已读楼层。 */
  onFloorSeen?: (topicId: number, floor: number) => void;
  /** 未登录用户触发互动时请求展示登录引导。 */
  onRequestGuestLogin?: (title: string, subtitle: string, target?: GuestTarget) => void;
}

/** 将元素平滑滚动到视口中间（用于回复框、Boost 输入框等聚焦场景）。 */
function scrollElementIntoView(el: HTMLElement | null | undefined, block: ScrollLogicalPosition = "center") {
  if (!el) return;
  try {
    el.scrollIntoView?.({ behavior: "smooth", block });
  } catch {
    el.scrollIntoView?.();
  }
}

/**
 * 把楼层对齐到滚动容器顶部并保留 `ENHANCED_FLOOR_TOP_PADDING` 间距。
 * 返回是否确实发生了滚动；没有布局尺寸时（如 jsdom）回退到原生 scrollIntoView。
 */
function alignEnhancedFloorElement(
  container: HTMLElement,
  el: HTMLElement,
  behavior: ScrollBehavior = "instant" as ScrollBehavior
): boolean {
  const containerRect = container.getBoundingClientRect();
  const floorRect = el.getBoundingClientRect();
  const hasMeasuredLayout = container.clientHeight > 0 && floorRect.height > 0;
  if (!hasMeasuredLayout) {
    try {
      el.scrollIntoView({ block: "start", behavior });
    } catch {
      el.scrollIntoView?.();
    }
    return true;
  }
  const floorTopInContent = container.scrollTop + (floorRect.top - containerRect.top);
  const nextTop = Math.max(0, floorTopInContent - ENHANCED_FLOOR_TOP_PADDING);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const targetTop = Math.min(nextTop, maxScroll);
  const willMove = Math.abs(container.scrollTop - targetTop) > 1;
  if (behavior === "smooth" && typeof container.scrollTo === "function") {
    container.scrollTo({ top: nextTop, behavior: "smooth" });
    return willMove;
  }
  container.scrollTop = nextTop;
  return willMove;
}

/**
 * 瞬时跳楼后的短暂布局校准器：图片/嵌套回复异步撑开高度时把目标楼层重新贴顶。
 * 仅在 650ms 内且该跳转序列仍然有效时生效，用户一滚动或发起新跳转就会取消。
 */
function attachEnhancedJumpSettleWatch(
  observeEls: HTMLElement[],
  onAlign: () => void,
  durationMs: number,
  isCurrent: () => boolean
): () => void {
  if (typeof ResizeObserver === "undefined" || observeEls.length === 0) {
    return () => {};
  }
  let stopped = false;
  let observer: ResizeObserver | null = null;
  let stopTimer: number | null = null;
  /** 断开观察器并清除定时器，重复调用安全。 */
  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer?.disconnect();
    observer = null;
    if (stopTimer != null) {
      window.clearTimeout(stopTimer);
      stopTimer = null;
    }
  };
  // 观察目标楼层及其父容器的高度变化，由调用方判断序列是否已过期。
  observer = new ResizeObserver(() => {
    if (!stopped && isCurrent()) onAlign();
  });
  for (const el of observeEls) observer.observe(el);
  stopTimer = window.setTimeout(stop, durationMs);
  return stop;
}

/**
 * 中间空洞楼层按需加载器：
 * - 跳楼后在两个已加载楼层区间之间占位，并在接近视口时自动按滚动方向分批拉取
 * - 向上滚动时从空洞底部倒序切片（从下往上渲染）并锚定下方楼层，向下滚动时从顶部顺序切片
 * - 同时监听 IntersectionObserver 与滚动/滚轮事件，兼容无布局测试环境与快速滚轮场景
 */
function EnhancedMiddleGapLoader({
  gapCount,
  lowerFloor,
  scrollRootRef,
  load,
}: {
  gapCount: number;
  lowerFloor: number;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  load: (element: HTMLElement, isCurrent: () => boolean) => Promise<boolean | void>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const latestLoadRef = useRef(load);
  latestLoadRef.current = load;
  const [state, setState] = useState<"waiting" | "loading" | "done" | "failed">("waiting");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [rearm, setRearm] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root =
      scrollRootRef.current ??
      element.closest<HTMLElement>('[data-enhanced-reading-scroll="true"]');
    let current = true;
    let started = false;

    const start = () => {
      if (!current || started) return;
      started = true;
      setState("loading");
      void latestLoadRef.current(element, () => current).then(
        (result) => {
          if (!current) return;
          if (result === false) {
            setState("waiting");
            setRearm((n) => n + 1);
          } else {
            setState("done");
          }
        },
        (reason) => {
          if (!current) return;
          setError(extractTauriErrorMessage(reason, "中间楼层加载失败"));
          setState("failed");
        }
      );
    };

    const check = () => {
      if (started || !root || root.clientHeight <= 0) return;
      const bounds = root.getBoundingClientRect();
      const row = element.getBoundingClientRect();
      if (row.top < bounds.bottom + 320 && row.bottom > bounds.top - 320) {
        start();
      }
    };

    if (attempt > 0) {
      start();
      return () => {
        current = false;
      };
    }

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer?.disconnect();
            start();
          }
        },
        { root, rootMargin: "320px 0px" }
      );
      observer.observe(element);
    }

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) check();
    };
    root?.addEventListener("scroll", check, { passive: true });
    root?.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      current = false;
      observer?.disconnect();
      root?.removeEventListener("scroll", check);
      root?.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", check);
    };
  }, [attempt, rearm, scrollRootRef]);

  return (
    <div
      ref={ref}
      data-enhanced-middle-gap={lowerFloor}
      data-enhanced-gap-count={gapCount}
      className="my-1.5 flex min-h-[34px] items-center justify-center rounded-xl px-3 py-1.5 text-center text-[11.5px]"
      style={{
        backgroundColor: "var(--subtle-surface)",
        color: "var(--ink-tertiary)",
      }}
    >
      {state === "loading" ? (
        <span role="status">正在加载中间楼层（剩余 {gapCount} 层）…</span>
      ) : state === "failed" ? (
        <button
          type="button"
          onClick={() => {
            setState("waiting");
            setAttempt((n) => n + 1);
          }}
          className="lindo-interactive font-medium hover:underline"
          style={{ color: "var(--error-fg)" }}
        >
          {error || "中间楼层加载失败"} · 点击重试
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="lindo-interactive hover:underline"
          style={{ color: "var(--ink-secondary)" }}
        >
          中间还有 {gapCount} 层未加载 · 滚动自动加载或点击加载
        </button>
      )}
    </div>
  );
}

/**
 * 增强阅读弹窗主组件。
 * 内部维护三层状态：话题数据（meta/op/roots）、楼层跳转序列（防异步回跳）、
 * 互动与回复草稿；所有网络/计时副作用都会在卸载时统一清理。
 */
export function EnhancedReadingModal({
  topicId,
  initialPostNumber,
  fallbackTitle,
  currentUser,
  isAuthorized,
  categories,
  onClose,
  onOpenImageLightbox,
  onInspectUser,
  onOpenInAppUrl,
  onOpenEnhancedTopic,
  onOpenNativeTopic,
  onFloorSeen,
  onRequestGuestLogin,
}: EnhancedReadingModalProps) {
  const titleId = `enhanced-reading-title-${topicId}`;
  // ==================== 基础加载状态 ====================
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState("");
  // 点击「重试」时自增，驱动初始加载副作用重新执行。
  const [reloadNonce, setReloadNonce] = useState(0);
  // ==================== 话题与回复树数据 ====================
  const [meta, setMeta] = useState<EnhancedTopicMeta | null>(null);
  const [op, setOp] = useState<PostItemModel | null>(null);
  const [roots, setRoots] = useState<EnhancedReplyNode[]>([]);
  const [hasMoreRoots, setHasMoreRoots] = useState(false);
  const [rootsPage, setRootsPage] = useState(0);
  const [loadingMoreRoots, setLoadingMoreRoots] = useState(false);
  // 完整帖子流与已覆盖下标区间：用于跳楼后识别中间空洞与尾部剩余楼层，并按需从下往上/从上往下补齐。
  const [streamIds, setStreamIds] = useState<number[]>([]);
  const [coveredRanges, setCoveredRanges] = useState<Array<[number, number]>>([]);
  const [unavailablePostIds, setUnavailablePostIds] = useState<Set<number>>(() => new Set());
  const [hasLoadedPastSequential, setHasLoadedPastSequential] = useState(false);
  // 正在拉取完整楼中楼的楼层号集合。
  const [loadingChildren, setLoadingChildren] = useState<Set<number>>(() => new Set());
  // ==================== 楼层定位与跳转状态 ====================
  const [currentFloor, setCurrentFloor] = useState(1);
  // 异步定位中的目标楼层（null 表示空闲），用于在底部显示「正在定位 #N…」。
  const [locatingFloor, setLocatingFloor] = useState<number | null>(null);
  // 刚跳转到的楼层，短暂高亮提示用户当前位置。
  const [flashingFloor, setFlashingFloor] = useState<number | null>(null);
  // 待滚动到位的目标楼层，携带跳转序列号以丢弃被用户操作打断的旧请求。
  const [pendingJump, setPendingJump] = useState<{
    postNumber: number;
    sequence: number;
    mode: EnhancedFloorJumpMode;
  } | null>(null);
  // ==================== 互动、Boost、回复与提示状态 ====================
  const [enabledReactions, setEnabledReactions] = useState<string[]>([
    ...DEFAULT_ENABLED_REACTIONS,
  ]);
  const [customEmojis, setCustomEmojis] = useState<CustomEmojiItem[]>([]);
  const [reactionPickerPostNumber, setReactionPickerPostNumber] = useState<number | null>(null);
  const [boostTargetPostNumber, setBoostTargetPostNumber] = useState<number | null>(null);
  const [boostDraft, setBoostDraft] = useState("");
  const [boostEmojiOpen, setBoostEmojiOpen] = useState(false);
  const [replyTargetPostNumber, setReplyTargetPostNumber] = useState<number | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyInsertMenuOpen, setReplyInsertMenuOpen] = useState(false);
  const [replyEmojiOpen, setReplyEmojiOpen] = useState(false);
  const [replyUploadingCount, setReplyUploadingCount] = useState(0);
  const [replySending, setReplySending] = useState(false);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [toast, setToast] = useState<{
    id: number;
    text: string;
    kind: "success" | "error";
  } | null>(null);

  // ==================== DOM 与生命周期引用 ====================
  // 组件是否仍挂载；所有异步回调在写状态前都应检查它。
  const aliveRef = useRef(true);
  // 弹窗滚动容器与对话框根节点。
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // 与 React 状态同步的最新值引用，供异步回调和事件委托读取，避免闭包拿到旧值。
  const rootsRef = useRef<EnhancedReplyNode[]>(roots);
  rootsRef.current = roots;
  const opRef = useRef<PostItemModel | null>(op);
  opRef.current = op;
  const metaRef = useRef<EnhancedTopicMeta | null>(meta);
  metaRef.current = meta;
  const hasMoreRootsRef = useRef(hasMoreRoots);
  hasMoreRootsRef.current = hasMoreRoots;
  const rootsPageRef = useRef(rootsPage);
  rootsPageRef.current = rootsPage;
  const streamIdsRef = useRef<number[]>(streamIds);
  streamIdsRef.current = streamIds;
  const coveredRangesRef = useRef<Array<[number, number]>>(coveredRanges);
  coveredRangesRef.current = coveredRanges;
  const hasLoadedPastSequentialRef = useRef(hasLoadedPastSequential);
  hasLoadedPastSequentialRef.current = hasLoadedPastSequential;
  // 当前话题是否支持 `/n/-` 嵌套树接口，以及顺序分页已覆盖到的最高根评论 ID。
  const nestedSupportedRef = useRef(true);
  const sequentialFrontierPostIdRef = useRef<number | null>(null);
  // 向上加载中间空洞时的下方锚点，用于在插入楼层后保持视口不跳动。
  const gapAnchorRef = useRef<{ topicId: number; floor: number; top: number } | null>(null);
  // 滚动方向与上次 scrollTop，用于判断用户是向上还是向下接近空洞。
  const lastScrollTopRef = useRef(0);
  const scrollDirectionRef = useRef<"up" | "down" | null>(null);
  // 待跳转与跳楼稳定窗口，防止跳楼刚落点时中间空洞误判方向。
  const pendingJumpRef = useRef(pendingJump);
  pendingJumpRef.current = pendingJump;
  const jumpSettlingUntilRef = useRef(0);
  const activeJumpFloorRef = useRef<number | null>(null);
  // 分页/子回复加载互斥标记与自动加载失败缓存（失败后不再随滚动重复请求）。
  const loadingMoreRef = useRef(false);
  const loadingChildrenRef = useRef<Set<number>>(new Set());
  const autoLoadFailedRef = useRef<Set<number>>(new Set());
  // 初始（或未读）目标楼层，等基础视图挂载后再执行定位。
  const initialTargetRef = useRef<number | null>(null);
  // 滚动测量、Toast、表情面板延迟关闭等定时器句柄。
  const scrollRafRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  const reactionCloseTimerRef = useRef<number | null>(null);
  // 互动操作互斥键、回复草稿、回复输入框/文件选择器及打开/开始输入时间。
  const busyKeysRef = useRef<Set<string>>(new Set());
  const replyDraftsRef = useRef<Record<number, string>>({});
  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const replyFileInputRef = useRef<HTMLInputElement | null>(null);
  const replyOpenAtRef = useRef(0);
  const replyTypingStartRef = useRef(0);
  // 右侧楼层滑轨滑块、当前楼层最新值、用于取消过期跳转的序列号。
  const floorScrubberThumbRef = useRef<HTMLDivElement | null>(null);
  const currentFloorRef = useRef(1);
  const jumpSequenceRef = useRef(0);
  // 跳楼后的布局校准清理函数与程序化滚动目标位置（用户滚动偏离后取消校准）。
  const activeJumpWatchCleanupRef = useRef<(() => void) | null>(null);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  // 楼层可见性 IntersectionObserver 与已观察节点集合，以及阅读进度追踪器。
  const floorObserverRef = useRef<IntersectionObserver | null>(null);
  const observedFloorElsRef = useRef<Set<Element>>(new Set());
  const trackerRef = useRef<EnhancedReadTracker | null>(null);
  // 回调 props 的最新引用，避免副作用因外层重渲染而频繁重建。
  const onFloorSeenRef = useRef(onFloorSeen);
  onFloorSeenRef.current = onFloorSeen;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 话题最高楼层：综合元信息、主楼与已加载回复树，保证未加载到的楼层也能被跳转/展示。
  const highestFloor = useMemo(() => {
    let max = Math.max(
      1,
      meta?.highestPostNumber || 1,
      meta?.postsCount || 1,
      op?.postNumber || 1
    );
    const stack = [...roots];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      max = Math.max(max, node.post.postNumber || 0);
      for (const child of node.children) stack.push(child);
    }
    return max;
  }, [meta?.highestPostNumber, meta?.postsCount, op?.postNumber, roots]);
  const highestFloorRef = useRef(highestFloor);
  highestFloorRef.current = highestFloor;

  // 基于完整 post_stream 与已覆盖区间，计算中间空洞（按下方根楼层 ID 挂载）及尾部未加载 ID。
  const { middleGaps, tailGapIds } = useMemo(
    () =>
      computeEnhancedStreamGaps({
        streamIds,
        op,
        roots,
        coveredRanges,
        unavailableIds: unavailablePostIds,
      }),
    [streamIds, op, roots, coveredRanges, unavailablePostIds]
  );
  const tailGapIdsRef = useRef<number[]>(tailGapIds);
  tailGapIdsRef.current = tailGapIds;
  const middleGapsSizeRef = useRef(middleGaps.size);
  middleGapsSizeRef.current = middleGaps.size;

  // 向上加载中间空洞后，在浏览器绘制前将下方锚点楼层恢复到原视口位置，避免画面下坠。
  useLayoutEffect(() => {
    const anchor = gapAnchorRef.current;
    gapAnchorRef.current = null;
    const root = scrollRef.current;
    if (!root || !anchor || anchor.topicId !== topicId) return;
    const row = root.querySelector<HTMLElement>(
      `[data-enhanced-floor="${anchor.floor}"]`
    );
    if (!row) return;
    const delta = row.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) {
      root.scrollTop += delta;
      lastScrollTopRef.current = root.scrollTop;
    }
  }, [topicId, roots]);

  /** 计算 `/n/-` 顺序分页当前已覆盖的 stream 前缀闭区间。 */
  const resolveSequentialPrefixRange = useCallback(
    (
      nextStreamIds: readonly number[],
      currentRoots: readonly EnhancedReplyNode[],
      currentHasMore: boolean
    ): EnhancedStreamRange | null => {
      if (nextStreamIds.length === 0) return null;
      if (!currentHasMore && nestedSupportedRef.current && !hasLoadedPastSequentialRef.current) {
        return [0, nextStreamIds.length - 1];
      }
      const frontierId = sequentialFrontierPostIdRef.current;
      if (frontierId) {
        const idx = nextStreamIds.indexOf(frontierId);
        if (idx >= 0) return [0, idx];
      }
      if (currentRoots.length > 0 && !hasLoadedPastSequentialRef.current) {
        let maxIdx = -1;
        for (const root of currentRoots) {
          const idx = nextStreamIds.indexOf(root.post.id);
          if (idx > maxIdx) maxIdx = idx;
        }
        if (maxIdx >= 0) return [0, maxIdx];
      }
      return [0, 0];
    },
    []
  );

  /** 将一批连续拉取的楼层（不含主楼 #1）换算为 stream 下标闭区间。 */
  const computePostsStreamRanges = useCallback(
    (
      nextStreamIds: readonly number[],
      posts: readonly PostItemModel[]
    ): EnhancedStreamRange[] => {
      if (nextStreamIds.length === 0 || posts.length === 0) return [];
      const out: EnhancedStreamRange[] = [];
      let minNonOp = Infinity;
      let maxNonOp = -1;
      for (const post of posts) {
        const idx = nextStreamIds.indexOf(post.id);
        if (idx < 0) continue;
        if (post.postNumber <= 1) {
          out.push([idx, idx]);
        } else {
          if (idx < minNonOp) minNonOp = idx;
          if (idx > maxNonOp) maxNonOp = idx;
        }
      }
      if (maxNonOp >= minNonOp) out.push([minNonOp, maxNonOp]);
      return out;
    },
    []
  );

  /** 取消当前跳楼后的布局校准观察器，并清空程序化滚动目标。 */
  const cancelActiveJumpWatch = useCallback(() => {
    const cleanup = activeJumpWatchCleanupRef.current;
    activeJumpWatchCleanupRef.current = null;
    programmaticScrollTargetRef.current = null;
    jumpSettlingUntilRef.current = 0;
    if (cleanup) cleanup();
  }, []);

  /** 取消已排队的滚动位置测量 rAF/定时器。 */
  const cancelScheduledScrollMeasure = useCallback(() => {
    if (scrollRafRef.current == null) return;
    if (typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(scrollRafRef.current);
    } else {
      window.clearTimeout(scrollRafRef.current);
    }
    scrollRafRef.current = null;
  }, []);

  /** 作废当前所有在途跳楼请求：递增序列号并清理待执行跳转、定位状态与滚动观察器。 */
  const invalidateJump = useCallback(() => {
    jumpSequenceRef.current += 1;
    cancelActiveJumpWatch();
    cancelScheduledScrollMeasure();
    pendingJumpRef.current = null;
    activeJumpFloorRef.current = null;
    setPendingJump(null);
    setLocatingFloor(null);
  }, [cancelActiveJumpWatch, cancelScheduledScrollMeasure]);

  /** 根据当前楼层与最高楼层，更新右侧滑轨滑块的位置百分比。 */
  const updateFloorScrubberThumb = useCallback((floor: number) => {
    const thumb = floorScrubberThumbRef.current;
    if (!thumb) return;
    const max = Math.max(1, highestFloorRef.current);
    const clamped = Math.min(max, Math.max(1, Math.floor(Number(floor) || 1)));
    const ratio = max > 1 ? (clamped - 1) / (max - 1) : 0;
    thumb.style.top = `${Math.min(100, Math.max(0, ratio * 100))}%`;
  }, []);

  /** 统一更新当前楼层：同步 ref、React 状态以及滑轨滑块位置。 */
  const applyCurrentFloor = useCallback(
    (floor: number) => {
      const max = Math.max(1, highestFloorRef.current);
      const clamped = Math.min(max, Math.max(1, Math.floor(Number(floor) || 1)));
      if (currentFloorRef.current !== clamped) {
        currentFloorRef.current = clamped;
        setCurrentFloor(clamped);
      }
      updateFloorScrubberThumb(clamped);
    },
    [updateFloorScrubberThumb]
  );

  /**
   * 将目标楼层滚动到位；远距离或强制瞬时跳转时额外挂载 650ms 布局校准观察器，
   * 但仅当跳转序列仍有效时才会校准，用户拖动/滚动后不会把视图拉回。
   */
  const alignAndWatchFloor = useCallback(
    (
      root: HTMLElement,
      el: HTMLElement,
      sequence: number,
      forceInstant: boolean
    ): { behavior: ScrollBehavior; willMove: boolean } => {
      const rootRect = root.getBoundingClientRect();
      const floorRect = el.getBoundingClientRect();
      const distance = floorRect.top - rootRect.top - ENHANCED_FLOOR_TOP_PADDING;
      const isFar = Math.abs(distance) > Math.max(1, root.clientHeight);
      const behavior: ScrollBehavior =
        forceInstant || isFar ? ("instant" as ScrollBehavior) : "smooth";
      const willMove = alignEnhancedFloorElement(root, el, behavior);
      const targetFloorNum = Number(el.dataset.enhancedFloor || 0);
      if (targetFloorNum > 0) activeJumpFloorRef.current = targetFloorNum;
      scrollDirectionRef.current = null;
      lastScrollTopRef.current = root.scrollTop;
      if (behavior !== "smooth") {
        cancelActiveJumpWatch();
        programmaticScrollTargetRef.current = root.scrollTop;
        jumpSettlingUntilRef.current = performance.now() + 700;
        activeJumpWatchCleanupRef.current = attachEnhancedJumpSettleWatch(
          [el, el.parentElement ?? el],
          () => {
            alignEnhancedFloorElement(root, el, "instant" as ScrollBehavior);
            programmaticScrollTargetRef.current = root.scrollTop;
            lastScrollTopRef.current = root.scrollTop;
          },
          650,
          () => sequence === jumpSequenceRef.current && aliveRef.current
        );
      }
      return { behavior, willMove };
    },
    [cancelActiveJumpWatch]
  );

  // 当前楼层或总楼层变化时，布局阶段同步滑块位置，避免视觉延迟。
  useLayoutEffect(() => {
    updateFloorScrubberThumb(currentFloor);
  }, [currentFloor, highestFloor, updateFloorScrubberThumb]);

  // 监听滚动容器上的用户滚动意图（滚轮/触摸/点击/键盘），立即作废未完成的异步定位与回正。
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const onUserScrollIntent = () => invalidateJump();
    const onWheelIntent = (event: WheelEvent) => {
      if (!event.ctrlKey) {
        if (event.deltaY < 0) scrollDirectionRef.current = "up";
        else if (event.deltaY > 0) scrollDirectionRef.current = "down";
      }
      invalidateJump();
    };
    const onKeyIntent = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable)
      ) {
        return;
      }
      invalidateJump();
    };
    root.addEventListener("wheel", onWheelIntent, { passive: true });
    root.addEventListener("touchstart", onUserScrollIntent, { passive: true });
    root.addEventListener("pointerdown", onUserScrollIntent, { passive: true });
    root.addEventListener("keydown", onKeyIntent);
    return () => {
      root.removeEventListener("wheel", onWheelIntent);
      root.removeEventListener("touchstart", onUserScrollIntent);
      root.removeEventListener("pointerdown", onUserScrollIntent);
      root.removeEventListener("keydown", onKeyIntent);
    };
  }, [invalidateJump]);

  // 组件卸载时确保停止布局校准观察器。
  useEffect(() => cancelActiveJumpWatch, [cancelActiveJumpWatch]);

  /** 用户开始拖动右侧滑轨时立即取消旧跳转，并尝试打断正在进行的平滑滚动。 */
  const handleScrubberStart = useCallback(() => {
    invalidateJump();
    const root = scrollRef.current;
    if (!root) return;
    if (typeof root.scrollTo === "function") {
      try {
        root.scrollTo({ top: root.scrollTop, behavior: "instant" as ScrollBehavior });
      } catch {
        root.scrollTop = root.scrollTop;
      }
    }
  }, [invalidateJump]);

  /** 显示自动消失的轻提示；错误提示停留时间更长。 */
  const showToast = useCallback(
    (text: string, kind: "success" | "error" = "success") => {
      const clean = String(text || "").trim();
      if (!clean) return;
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
      const id = ++toastIdRef.current;
      setToast({ id, text: clean, kind });
      toastTimerRef.current = window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev));
        toastTimerRef.current = null;
      }, kind === "error" ? 3800 : 2200);
    },
    []
  );

  /** 未登录时请求外层展示登录引导，没有注入回调则退化为 Toast 提示。 */
  const promptGuest = useCallback(
    (title: string, subtitle: string) => {
      if (onRequestGuestLogin) onRequestGuestLogin(title, subtitle);
      else showToast("请先登录账号", "error");
    },
    [onRequestGuestLogin, showToast]
  );

  /** 统一处理接口错误：登录态失效走登录引导，其余错误以 Toast 展示。 */
  const handleApiError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof SiteError && err.isAuthRequired) {
        if (!isAuthorized) {
          promptGuest("登录后继续操作", "登录 LINUX DO 账号后即可点赞、回复、收藏与投票");
        } else {
          showToast(err.message || "登录状态已过期，请重新登录", "error");
        }
        return;
      }
      showToast(extractTauriErrorMessage(err, fallback), "error");
    },
    [isAuthorized, promptGuest, showToast]
  );

  /** 按楼层号不可变更新主楼或回复树中的对应帖子。 */
  const updatePostByNumber = useCallback(
    (postNumber: number, updater: (post: PostItemModel) => PostItemModel) => {
      if (postNumber === 1) {
        setOp((prev) => (prev ? updater(prev) : prev));
      } else {
        setRoots((prev) => updateEnhancedPostInTree(prev, postNumber, updater));
      }
    },
    []
  );

  /** 从最新引用中同步读取指定楼层数据（主楼或回复树）。 */
  const getPostByNumber = useCallback((postNumber: number): PostItemModel | null => {
    if (opRef.current?.postNumber === postNumber) return opRef.current;
    return findEnhancedNode(rootsRef.current, postNumber)?.post ?? null;
  }, []);

  /** 以 busyKey 串行化同一资源的异步操作，防止重复点击触发并发请求。 */
  const runBusy = useCallback(async (key: string, task: () => Promise<void>) => {
    if (busyKeysRef.current.has(key)) return;
    const nextBusy = new Set(busyKeysRef.current);
    nextBusy.add(key);
    busyKeysRef.current = nextBusy;
    setBusyKeys(new Set(nextBusy));
    try {
      await task();
    } finally {
      const remaining = new Set(busyKeysRef.current);
      remaining.delete(key);
      busyKeysRef.current = remaining;
      if (aliveRef.current) setBusyKeys(new Set(remaining));
    }
  }, []);

  /** 取消表情面板的延迟关闭定时器。 */
  const cancelReactionClose = useCallback(() => {
    if (reactionCloseTimerRef.current != null) {
      window.clearTimeout(reactionCloseTimerRef.current);
      reactionCloseTimerRef.current = null;
    }
  }, []);

  /** 鼠标离开表情面板/触发按钮后延迟关闭，给用户移入面板留出时间。 */
  const scheduleReactionClose = useCallback(() => {
    cancelReactionClose();
    reactionCloseTimerRef.current = window.setTimeout(() => {
      setReactionPickerPostNumber(null);
      reactionCloseTimerRef.current = null;
    }, 220);
  }, [cancelReactionClose]);

  /** 打开指定楼层的表情回应面板。 */
  const openReactionPicker = useCallback(
    (postNumber: number) => {
      cancelReactionClose();
      setReactionPickerPostNumber(postNumber);
    },
    [cancelReactionClose]
  );

  /** 同步回复草稿到 ref 与 React 状态，保证异步上传回调总能拿到最新文本。 */
  const commitReplyDraft = useCallback((postNumber: number, next: string) => {
    replyDraftsRef.current = { ...replyDraftsRef.current, [postNumber]: next };
    setReplyDrafts(replyDraftsRef.current);
  }, []);

  /** 分页加载更多根评论：兼容嵌套树响应与扁平降级响应，按楼层号去重并保持升序。 */
  const loadMoreRoots = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRootsRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMoreRoots(true);
    try {
      const nextPage = rootsPageRef.current + 1;
      const response = await fetchNestedTopicTree(topicId, nextPage, { background: true });
      if (!aliveRef.current) return;
      const parsed = parseEnhancedTopicPayload(
        response,
        topicId,
        metaRef.current?.title || fallbackTitle || ""
      );
      if (parsed.kind === "nested") {
        const incoming = parsed.roots;
        // 按楼层号去重并保持升序，防止跳楼后再分页导致楼层乱序。
        setRoots((prev) => {
          const existing = indexEnhancedTree(prev);
          const fresh = incoming.filter((node) => !existing.has(node.post.postNumber));
          return fresh.length > 0 ? sortNodesByPostNumber([...prev, ...fresh]) : prev;
        });
        const maxIncomingRoot = incoming.reduce<EnhancedReplyNode | null>(
          (best, node) =>
            !best || node.post.postNumber > best.post.postNumber ? node : best,
          null
        );
        if (maxIncomingRoot?.post.id) {
          sequentialFrontierPostIdRef.current = maxIncomingRoot.post.id;
        }
        const nextHasMore = Boolean(parsed.hasMoreRoots) && incoming.length > 0;
        const currentStream = streamIdsRef.current;
        if (currentStream.length > 0) {
          const additions: EnhancedStreamRange[] = [];
          if (!nextHasMore) {
            additions.push([0, currentStream.length - 1]);
          } else if (maxIncomingRoot?.post.id) {
            const idx = currentStream.indexOf(maxIncomingRoot.post.id);
            if (idx >= 0) additions.push([0, idx]);
          }
          if (additions.length > 0) {
            setCoveredRanges((prev) => mergeCoveredStreamRanges(prev, additions));
          }
        }
        setMeta((prev) =>
          prev
            ? {
                ...prev,
                postsCount: Math.max(prev.postsCount, parsed.meta.postsCount || 0),
                highestPostNumber: Math.max(
                  prev.highestPostNumber,
                  parsed.meta.highestPostNumber || 0
                ),
              }
            : prev
        );
        setHasMoreRoots(nextHasMore);
        setRootsPage(Number.isFinite(parsed.page) ? parsed.page : nextPage);
      } else {
        // 标准话题响应降级为扁平列表，按楼层流合并进树并同步 streamIds。
        nestedSupportedRef.current = false;
        setRoots((prev) => mergeEnhancedPostsIntoTree(prev, parsed.posts));
        if (parsed.streamIds.length > 0) {
          setStreamIds((prev) =>
            parsed.streamIds.length >= prev.length ? parsed.streamIds : prev
          );
          const ranges = computePostsStreamRanges(parsed.streamIds, parsed.posts);
          if (ranges.length > 0) {
            setCoveredRanges((prev) => mergeCoveredStreamRanges(prev, ranges));
          }
        }
        setHasMoreRoots(false);
        setRootsPage(nextPage);
      }
    } catch (err) {
      if (aliveRef.current) {
        showToast(extractTauriErrorMessage(err, "加载更多评论失败"), "error");
      }
    } finally {
      loadingMoreRef.current = false;
      if (aliveRef.current) setLoadingMoreRoots(false);
    }
  }, [computePostsStreamRanges, fallbackTitle, showToast, topicId]);

  /** 按 post_stream 尾部剩余 ID 继续向下加载评论（跳楼后或扁平模式下使用）。 */
  const loadMoreTailPosts = useCallback(async () => {
    if (loadingMoreRef.current) return;
    const currentTail = tailGapIdsRef.current;
    if (currentTail.length === 0) return;
    loadingMoreRef.current = true;
    setLoadingMoreRoots(true);
    try {
      const batch = currentTail.slice(0, 20);
      const loaded = await fetchPostsByIds(
        topicId,
        batch,
        undefined,
        metaRef.current?.lastReadPostNumber ?? null,
        true
      );
      if (!aliveRef.current) return;
      const returnedIds = new Set(loaded.map((post) => post.id));
      const omitted = batch.filter((id) => !returnedIds.has(id));
      if (omitted.length > 0) {
        setUnavailablePostIds((prev) => {
          const next = new Set(prev);
          for (const id of omitted) next.add(id);
          return next;
        });
      }
      const currentStream = streamIdsRef.current;
      const batchIndices = batch
        .map((id) => currentStream.indexOf(id))
        .filter((idx) => idx >= 0);
      if (batchIndices.length > 0) {
        setCoveredRanges((prev) =>
          mergeCoveredStreamRanges(prev, [
            [Math.min(...batchIndices), Math.max(...batchIndices)],
          ])
        );
      }
      if (loaded.length > 0) {
        setRoots((prev) => mergeEnhancedPostsIntoTree(prev, loaded));
        const maxLoadedFloor = loaded.reduce(
          (max, post) => Math.max(max, post.postNumber),
          0
        );
        if (maxLoadedFloor > 0) {
          setMeta((prev) =>
            prev && maxLoadedFloor > prev.highestPostNumber
              ? { ...prev, highestPostNumber: maxLoadedFloor }
              : prev
          );
        }
      }
    } catch (err) {
      if (aliveRef.current) {
        showToast(extractTauriErrorMessage(err, "加载更多评论失败"), "error");
      }
    } finally {
      loadingMoreRef.current = false;
      if (aliveRef.current) setLoadingMoreRoots(false);
    }
  }, [showToast, topicId]);

  /** 统一底部加载入口：跳楼跨越前沿或扁平模式时沿尾部 stream 续载，否则沿 `/n/-` 分页续载。 */
  const loadMoreBottom = useCallback(async () => {
    const useTailStream =
      hasLoadedPastSequentialRef.current ||
      !nestedSupportedRef.current ||
      middleGapsSizeRef.current > 0;
    if (useTailStream) {
      if (tailGapIdsRef.current.length > 0) {
        await loadMoreTailPosts();
      }
      return;
    }
    if (hasMoreRootsRef.current) {
      await loadMoreRoots();
    } else if (tailGapIdsRef.current.length > 0) {
      await loadMoreTailPosts();
    }
  }, [loadMoreRoots, loadMoreTailPosts]);

  /**
   * 按需加载中间空洞楼层：
   * - 等待跳楼落点稳定，防止跳楼刚插入 DOM 时误按旧视口位置触发
   * - 向上滚动（处于空洞下方）时从空洞末尾切片（从下往上加载）并锚定下方楼层位置，避免视口跳动
   * - 向下滚动（处于空洞上方）时从空洞开头切片（从上往下加载）
   */
  const loadMiddleGap = useCallback(
    async (
      gapIds: number[],
      lowerFloor: number,
      marker: HTMLElement,
      isCurrent: () => boolean
    ): Promise<boolean | void> => {
      const waitDeadline = performance.now() + 1200;
      while (
        (pendingJumpRef.current !== null ||
          jumpSettlingUntilRef.current > performance.now()) &&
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
        await new Promise((resolve) => window.setTimeout(resolve, remaining));
        if (!isCurrent() || !aliveRef.current) return;
      }

      const rootNow = scrollRef.current;
      if (rootNow && rootNow.clientHeight > 0) {
        const bounds = rootNow.getBoundingClientRect();
        const markerRect = marker.getBoundingClientRect();
        if (
          markerRect.top >= bounds.bottom + 320 ||
          markerRect.bottom <= bounds.top - 320
        ) {
          return false;
        }
      }

      const jumpAtLoad = jumpSequenceRef.current;
      const computeFromBelow = () => {
        const root = scrollRef.current;
        const rootRect = root?.getBoundingClientRect();
        const markerRect = marker.getBoundingClientRect();
        const lower =
          root?.querySelector<HTMLElement>(`[data-enhanced-floor="${lowerFloor}"]`) ?? null;
        const activeAnchorFloor =
          pendingJumpRef.current?.postNumber ??
          (jumpSettlingUntilRef.current > performance.now()
            ? (activeJumpFloorRef.current ?? currentFloorRef.current)
            : currentFloorRef.current);
        const baseFromBelow = shouldAnchorMiddleGapFromBelow({
          markerTop: markerRect.top,
          rootTop: rootRect?.top ?? 0,
          headerHeight: 0,
          lowerFloorNumber: lowerFloor,
          activeAnchorFloor,
        });
        const scrollingUpTowardGap = Boolean(
          rootRect &&
            scrollDirectionRef.current === "up" &&
            markerRect.top < rootRect.bottom - 40
        );
        return {
          root,
          rootRect,
          markerRect,
          lower,
          fromBelow: baseFromBelow || scrollingUpTowardGap,
        };
      };

      const initialPos = computeFromBelow();
      const batch = initialPos.fromBelow ? gapIds.slice(-20) : gapIds.slice(0, 20);
      if (batch.length === 0) return;

      const loaded = await fetchPostsByIds(
        topicId,
        batch,
        undefined,
        metaRef.current?.lastReadPostNumber ?? null,
        true
      );
      if (!isCurrent() || !aliveRef.current) return;

      const returnedIds = new Set(loaded.map((post) => post.id));
      const omitted = batch.filter((id) => !returnedIds.has(id));
      if (omitted.length > 0) {
        setUnavailablePostIds((prev) => {
          const next = new Set(prev);
          for (const id of omitted) next.add(id);
          return next;
        });
      }

      const currentStream = streamIdsRef.current;
      const batchIndices = batch
        .map((id) => currentStream.indexOf(id))
        .filter((idx) => idx >= 0);
      if (batchIndices.length > 0) {
        setCoveredRanges((prev) =>
          mergeCoveredStreamRanges(prev, [
            [Math.min(...batchIndices), Math.max(...batchIndices)],
          ])
        );
      }

      if (loaded.length > 0) {
        const afterPos = computeFromBelow();
        const loadedNumbers = new Set(loaded.map((post) => post.postNumber));
        // 若 lowerFloor 的父楼层恰好在本批中到达导致其被归位，顺延锚定下方首个保持根级的楼层。
        let anchorFloor = lowerFloor;
        const candidateRoots = rootsRef.current.filter(
          (node) => node.post.postNumber >= lowerFloor
        );
        const stableRoot = candidateRoots.find(
          (node) =>
            !node.post.replyToPostNumber ||
            !loadedNumbers.has(node.post.replyToPostNumber)
        );
        if (stableRoot) anchorFloor = stableRoot.post.postNumber;
        const anchorEl =
          afterPos.root?.querySelector<HTMLElement>(
            `[data-enhanced-floor="${anchorFloor}"]`
          ) ?? afterPos.lower;
        const markerStillRelevant = Boolean(
          !afterPos.rootRect ||
            afterPos.rootRect.height <= 0 ||
            afterPos.markerRect.top <= afterPos.rootRect.bottom + 80
        );
        if (
          jumpAtLoad === jumpSequenceRef.current &&
          pendingJumpRef.current === null &&
          anchorEl &&
          afterPos.root &&
          (initialPos.fromBelow || afterPos.fromBelow) &&
          markerStillRelevant
        ) {
          gapAnchorRef.current = {
            topicId,
            floor: anchorFloor,
            top: anchorEl.getBoundingClientRect().top,
          };
        }
        setRoots((prev) => mergeEnhancedPostsIntoTree(prev, loaded));
        const maxLoadedFloor = loaded.reduce(
          (max, post) => Math.max(max, post.postNumber),
          0
        );
        if (maxLoadedFloor > 0) {
          setMeta((prev) =>
            prev && maxLoadedFloor > prev.highestPostNumber
              ? { ...prev, highestPostNumber: maxLoadedFloor }
              : prev
          );
        }
      }
    },
    [topicId]
  );

  /** 拉取指定楼层的全部直接子回复（含更下层 children）并挂载到回复树。 */
  const loadAllChildren = useCallback(
    async (postNumber: number, silent: boolean) => {
      if (loadingChildrenRef.current.has(postNumber)) return;
      loadingChildrenRef.current.add(postNumber);
      setLoadingChildren(new Set(loadingChildrenRef.current));
      try {
        const rawChildren = await fetchAllNestedTopicChildren(topicId, postNumber, {
          background: silent,
        });
        if (!aliveRef.current) return;
        const children = parseEnhancedNestedChildren(rawChildren, topicId);
        setRoots((prev) => attachEnhancedChildren(prev, postNumber, children, children.length));
        autoLoadFailedRef.current.delete(postNumber);
      } catch (err) {
        autoLoadFailedRef.current.add(postNumber);
        if (!silent && aliveRef.current) {
          showToast(extractTauriErrorMessage(err, "加载楼中楼失败"), "error");
        }
      } finally {
        loadingChildrenRef.current.delete(postNumber);
        if (aliveRef.current) setLoadingChildren(new Set(loadingChildrenRef.current));
      }
    },
    [showToast, topicId]
  );

  /** 滚动时检查视口附近仍标记「还有更多回复」的楼层，静默触发楼中楼预加载（限制并发防 429）。 */
  const checkAutoLoadVisible = useCallback(() => {
    if (!nestedSupportedRef.current) return;
    const root = scrollRef.current;
    if (!root || root.clientHeight <= 0) return;
    const MAX_AUTO_CHILD_CONCURRENCY = 2;
    let activeCount = loadingChildrenRef.current.size;
    if (activeCount >= MAX_AUTO_CHILD_CONCURRENCY) return;
    const rootRect = root.getBoundingClientRect();
    const candidates = Array.from(
      root.querySelectorAll<HTMLElement>("[data-enhanced-remaining]")
    );
    for (const el of candidates) {
      if (activeCount >= MAX_AUTO_CHILD_CONCURRENCY) break;
      const postNumber = Number(el.dataset.enhancedRemaining || 0);
      if (!postNumber) continue;
      if (
        loadingChildrenRef.current.has(postNumber) ||
        autoLoadFailedRef.current.has(postNumber)
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.top <= rootRect.bottom + 260 && rect.bottom >= rootRect.top - 260) {
        activeCount += 1;
        void loadAllChildren(postNumber, true);
      }
    }
  }, [loadAllChildren]);

  /** 同步楼层可见性观察列表：移除已卸载节点，并把新渲染的楼层加入观察。 */
  const syncObservedFloors = useCallback(() => {
    const observer = floorObserverRef.current;
    const tracker = trackerRef.current;
    const root = scrollRef.current;
    if (!observer || !tracker || !root) return;
    const observed = observedFloorElsRef.current;
    for (const el of Array.from(observed)) {
      if (el.isConnected) continue;
      const floor = Number((el as HTMLElement).dataset.enhancedFloor || 0);
      if (floor > 0) tracker.setVisible(floor, false);
      observer.unobserve(el);
      observed.delete(el);
    }
    root.querySelectorAll<HTMLElement>("[data-enhanced-floor]").forEach((el) => {
      if (observed.has(el)) return;
      observed.add(el);
      observer.observe(el);
    });
  }, []);

  /**
   * 异步定位楼层：
   * 1. 目标未加载时优先拉取带目标锚点的话题详情（同时获取完整 streamIds 与目标前后约 20 层上下文），
   *    接口无楼层时回退到单楼层接口 `fetchPostByNumber`
   * 2. 向上补齐 replyTo 祖先链及路径子回复，保证嵌套树上下文完整
   * 3. 更新 streamIds / coveredRanges 与回复树，使跳楼后的中间空洞可按需从下往上加载
   * 每个 await 后都校验跳转序列号，已过期则直接丢弃结果，避免用户拖动后被旧定位拉回。
   */
  const locateFloor = useCallback(
    async (
      requestedRaw: number,
      opts?: {
        silent?: boolean;
        mode?: EnhancedFloorJumpMode;
        sequence?: number;
      }
    ): Promise<boolean> => {
      const requested = Math.max(1, Math.floor(Number(requestedRaw) || 1));
      const mode = opts?.mode ?? "exact";
      const sequence = opts?.sequence ?? ++jumpSequenceRef.current;
      const isCurrent = () => aliveRef.current && sequence === jumpSequenceRef.current;
      if (!isCurrent()) return false;
      if (requested <= 1) {
        setPendingJump({ postNumber: 1, sequence, mode });
        return true;
      }
      setLocatingFloor(requested);
      // 最终实际定位到的楼层（请求楼层不可见时可能被调整为相邻可用楼层）。
      let targetFloor = requested;
      try {
        const existingNode = findEnhancedNode(rootsRef.current, requested);
        if (existingNode) {
          if (!isCurrent()) return false;
          setPendingJump({ postNumber: requested, sequence, mode });
          return true;
        }

        let targetPost: PostItemModel | null = null;
        let anchorDetail: TopicDetailModel | null = null;
        let anchorPosts: PostItemModel[] = [];
        try {
          anchorDetail = await fetchTopicDetail(topicId, {
            targetPostNumber: requested,
            trackVisit: false,
            forceRefresh: true,
          });
        } catch {
          anchorDetail = null;
        }
        if (!isCurrent()) return false;

        anchorPosts = anchorDetail?.posts ?? [];
        if (anchorPosts.length > 0) {
          const available = anchorPosts
            .map((post) => post.postNumber)
            .filter((postNumber) => postNumber >= 1);
          targetFloor = resolveEnhancedTargetFloor(requested, available);
          targetPost =
            anchorPosts.find((post) => post.postNumber === targetFloor) ??
            anchorPosts.find((post) => post.postNumber > 1) ??
            null;
          if (targetPost) targetFloor = targetPost.postNumber;
          if (targetFloor !== requested && !opts?.silent) {
            showToast(`#${requested} 不可见，已定位到 #${targetFloor}`, "success");
          }
        }

        // 锚点详情未返回楼层时，回退到单楼层接口（兼容仅提供单楼层响应的场景）。
        if (!targetPost) {
          try {
            targetPost = await fetchPostByNumber(topicId, requested);
            if (targetPost) targetFloor = targetPost.postNumber;
          } catch {
            targetPost = null;
          }
          if (!isCurrent()) return false;
        }

        if (!targetPost) throw new Error(`未找到目标楼层 #${requested}`);

        // 从目标楼层沿 replyToPostNumber 向上回溯，构建需要补全的祖先链。
        const chain: PostItemModel[] = [targetPost];
        const seen = new Set<number>([targetPost.postNumber]);
        let cursor = targetPost;
        while (cursor.replyToPostNumber && cursor.replyToPostNumber > 1) {
          const parentNumber = cursor.replyToPostNumber;
          if (seen.has(parentNumber)) break;
          seen.add(parentNumber);
          let parent: PostItemModel | null =
            findEnhancedNode(rootsRef.current, parentNumber)?.post ??
            anchorPosts.find((post) => post.postNumber === parentNumber) ??
            null;
          if (!parent) {
            try {
              parent = await fetchPostByNumber(topicId, parentNumber);
            } catch {
              parent = null;
            }
          }
          if (!isCurrent()) return false;
          if (!parent) break;
          chain.unshift(parent);
          cursor = parent;
        }

        // 记录祖先链上每层父楼层的完整子回复，避免跳转到楼中楼时丢失兄弟分支。
        const childSets = new Map<number, EnhancedReplyNode[]>();
        if (nestedSupportedRef.current) {
          for (let i = 0; i < chain.length - 1; i += 1) {
            const parent = chain[i];
            const pathChild = chain[i + 1];
            let children: EnhancedReplyNode[] = [];
            try {
              const rawChildren = await fetchAllNestedTopicChildren(
                topicId,
                parent.postNumber,
                { background: true }
              );
              children = parseEnhancedNestedChildren(rawChildren, topicId);
            } catch {
              children = [];
            }
            if (!isCurrent()) return false;
            if (!children.some((node) => node.post.postNumber === pathChild.postNumber)) {
              children.push({
                post: pathChild,
                children: [],
                directReplyCount: Math.max(0, pathChild.replyCount || 0),
              });
            }
            childSets.set(parent.postNumber, children);
          }
        }

        if (!isCurrent()) return false;

        // 同步完整 streamIds 与已覆盖区间，使跳楼前后空洞能够按需从下往上/从上往下补齐。
        const incomingStreamIds = anchorDetail?.streamIds ?? [];
        const effectiveStreamIds =
          incomingStreamIds.length >= streamIdsRef.current.length &&
          incomingStreamIds.length > 0
            ? incomingStreamIds
            : streamIdsRef.current;

        if (effectiveStreamIds.length > 0) {
          const rangeAdditions: EnhancedStreamRange[] = [];
          const prefixRange =
            coveredRangesRef.current.length === 0
              ? resolveSequentialPrefixRange(
                  effectiveStreamIds,
                  rootsRef.current,
                  hasMoreRootsRef.current
                )
              : null;
          if (prefixRange) rangeAdditions.push(prefixRange);
          const anchorRanges = computePostsStreamRanges(effectiveStreamIds, anchorPosts);
          rangeAdditions.push(...anchorRanges);
          for (const post of chain) {
            const idx = effectiveStreamIds.indexOf(post.id);
            if (idx >= 0) rangeAdditions.push([idx, idx]);
          }
          const frontierEnd = prefixRange
            ? prefixRange[1]
            : sequentialFrontierPostIdRef.current
              ? effectiveStreamIds.indexOf(sequentialFrontierPostIdRef.current)
              : -1;
          const maxAddedEnd = rangeAdditions.reduce(
            (max, range) => Math.max(max, range[1]),
            -1
          );
          if (frontierEnd >= 0 && maxAddedEnd > frontierEnd) {
            hasLoadedPastSequentialRef.current = true;
            setHasLoadedPastSequential(true);
          }
          if (effectiveStreamIds !== streamIdsRef.current) {
            setStreamIds(effectiveStreamIds);
          }
          if (rangeAdditions.length > 0) {
            setCoveredRanges((prev) => mergeCoveredStreamRanges(prev, rangeAdditions));
          }
        }

        if (anchorDetail) {
          setMeta((prev) => (prev ? supplementMeta(prev, anchorDetail) : prev));
        }

        // 将锚点上下文窗口、祖先链及已拉取的完整子回复统一合并进回复树（无重复、保持升序）。
        setRoots((prev) => {
          const batchToMerge = [...anchorPosts, ...chain].filter(
            (post) => post.postNumber > 1
          );
          let next = mergeEnhancedPostsIntoTree(prev, batchToMerge);
          for (const [parentNumber, kids] of childSets.entries()) {
            next = attachEnhancedChildren(next, parentNumber, kids, kids.length);
          }
          return next;
        });

        if (!isCurrent()) return false;
        setPendingJump({ postNumber: targetFloor, sequence, mode });
        return true;
      } catch (err) {
        if (isCurrent() && !opts?.silent) {
          showToast(extractTauriErrorMessage(err, `无法定位到 #${requested}`), "error");
        }
        return false;
      } finally {
        if (aliveRef.current && sequence === jumpSequenceRef.current) {
          setLocatingFloor(null);
        }
      }
    },
    [computePostsStreamRanges, resolveSequentialPrefixRange, showToast, topicId]
  );

  /**
   * 楼层跳转统一入口（楼层导航弹层与右侧滑轨共用）：
   * - 目标楼层已在 DOM 中：直接对齐并短暂高亮
   * - 目标楼层尚未加载：交给 `locateFloor` 异步补齐
   * 每次跳转先递增序列号并取消上一次未完成的观察器/滚动调度。
   */
  const jumpToFloor = useCallback(
    (floor: number, mode: EnhancedFloorJumpMode = "exact") => {
      const maxFloor = Math.max(
        1,
        highestFloorRef.current,
        metaRef.current?.highestPostNumber || 1,
        metaRef.current?.postsCount || 1
      );
      // 将请求楼层收敛到 [1, 最高楼层]，并开启新的跳转序列。
      const clamped = Math.max(1, Math.min(maxFloor, Math.floor(Number(floor) || 1)));
      const sequence = ++jumpSequenceRef.current;
      cancelActiveJumpWatch();
      cancelScheduledScrollMeasure();
      setPendingJump(null);
      setLocatingFloor(null);
      const root = scrollRef.current;
      const el = root?.querySelector<HTMLElement>(`[data-enhanced-floor="${clamped}"]`);
      if (root && el) {
        const { behavior, willMove } = alignAndWatchFloor(root, el, sequence, false);
        if (behavior !== "smooth" || !willMove) {
          applyCurrentFloor(clamped);
        }
        setFlashingFloor(clamped);
        return;
      }
      // 首楼特殊处理：无需异步加载，直接回到顶部。
      if (clamped <= 1) {
        if (root) {
          const behavior: ScrollBehavior =
            root.scrollTop > root.clientHeight ? ("instant" as ScrollBehavior) : "smooth";
          if (
            behavior === "smooth" &&
            typeof root.scrollTo === "function"
          ) {
            try {
              root.scrollTo({ top: 0, behavior: "smooth" });
            } catch {
              root.scrollTop = 0;
            }
          } else {
            root.scrollTop = 0;
          }
        }
        applyCurrentFloor(1);
        setFlashingFloor(1);
        return;
      }
      void locateFloor(clamped, { mode, sequence });
    },
    [
      alignAndWatchFloor,
      applyCurrentFloor,
      cancelActiveJumpWatch,
      cancelScheduledScrollMeasure,
      locateFloor,
    ]
  );

  /** 切换指定楼层的某个表情回应：优先用服务端返回值，否则本地乐观更新。 */
  const handleToggleReaction = useCallback(
    async (postNumber: number, reactionId: string) => {
      const post = getPostByNumber(postNumber);
      if (!post || !post.id) return;
      if (!isAuthorized) {
        promptGuest("登录后添加表情回应", "登录 LINUX DO 账号后即可为楼层点赞或添加表情回应");
        return;
      }
      if (
        isPostReactionBlocked({
          post,
          currentUser,
          topicArchived: false,
        })
      ) {
        return;
      }
      await runBusy(`reaction:${post.id}:${reactionId}`, async () => {
        try {
          const updated = await togglePostReaction(post.id, reactionId);
          if (!aliveRef.current) return;
          if (updated) {
            updatePostByNumber(postNumber, (existing) => mergeEnhancedPost(existing, updated));
          } else {
            updatePostByNumber(postNumber, (existing) =>
              applyOptimisticReactionToggle(existing, reactionId)
            );
          }
        } catch (err) {
          handleApiError(err, "表情回应操作失败");
        }
      });
    },
    [
      currentUser,
      getPostByNumber,
      handleApiError,
      isAuthorized,
      promptGuest,
      runBusy,
      updatePostByNumber,
    ]
  );

  /** 点赞/取消点赞：已有点踩外表情时走 discourse-reactions，否则走核心 post_actions。 */
  const handleToggleLike = useCallback(
    async (postNumber: number) => {
      const post = getPostByNumber(postNumber);
      if (!post || !post.id) return;
      if (!isAuthorized) {
        promptGuest("登录后点赞", "登录 LINUX DO 账号后即可为楼层点赞或添加表情回应");
        return;
      }
      if (
        isPostReactionBlocked({
          post,
          currentUser,
          topicArchived: false,
        })
      ) {
        return;
      }
      const currentReaction = post.currentUserReaction;
      if (currentReaction) {
        await handleToggleReaction(postNumber, currentReaction);
        return;
      }
      const wasLiked = Boolean(post.liked);
      await runBusy(`like:${post.id}`, async () => {
        try {
          const updated = await toggleCorePostLike(post.id, wasLiked);
          if (!aliveRef.current) return;
          if (updated) {
            updatePostByNumber(postNumber, (existing) => mergeEnhancedPost(existing, updated));
          } else {
            updatePostByNumber(postNumber, (existing) => ({
              ...existing,
              liked: !wasLiked,
              likeCount: Math.max(0, existing.likeCount + (wasLiked ? -1 : 1)),
            }));
          }
        } catch (err) {
          handleApiError(err, "点赞操作失败");
        }
      });
    },
    [
      currentUser,
      getPostByNumber,
      handleApiError,
      handleToggleReaction,
      isAuthorized,
      promptGuest,
      runBusy,
      updatePostByNumber,
    ]
  );

  /** 删除自己的楼层（仅非主楼），成功后原地标记为已删除占位。 */
  const handleDeletePost = useCallback(
    async (post: PostItemModel) => {
      if (!post.id || post.postNumber === 1) return;
      await runBusy(`delete:${post.id}`, async () => {
        try {
          await deletePostFloor(post.id);
          if (!aliveRef.current) return;
          updatePostByNumber(post.postNumber, (existing) => ({
            ...existing,
            isDeletedTombstone: true,
            cookedHtml: "",
            boosts: [],
            reactions: [],
            polls: [],
            canBoost: false,
            likeCount: 0,
            liked: false,
            currentUserReaction: null,
          }));
          showToast("帖子已删除", "success");
        } catch (err) {
          handleApiError(err, "删除失败");
        }
      });
    },
    [handleApiError, runBusy, showToast, updatePostByNumber]
  );

  /** 删除指定楼层上的一条 Boost 短评，并恢复可再次 Boost 的状态。 */
  const handleDeleteBoost = useCallback(
    async (postNumber: number, boost: PostBoostItem) => {
      if (!boost.id) return;
      await runBusy(`boost-delete:${boost.id}`, async () => {
        try {
          await deletePostBoost(boost.id);
          if (!aliveRef.current) return;
          updatePostByNumber(postNumber, (existing) => ({
            ...existing,
            boosts: existing.boosts.filter((item) => item.id !== boost.id),
            canBoost: true,
            hasCanBoostField: true,
          }));
          showToast("已删除小火箭短评", "success");
        } catch (err) {
          handleApiError(err, "删除小火箭短评失败");
        }
      });
    },
    [handleApiError, runBusy, showToast, updatePostByNumber]
  );

  /** 发送 Boost 短评：先校验可见长度/表情数量，成功后更新楼层或回源刷新。 */
  const handleBoostSubmit = useCallback(
    async (postNumber: number) => {
      const post = getPostByNumber(postNumber);
      if (!post || !post.id) return;
      if (!isAuthorized) {
        promptGuest("登录后发送小火箭", "登录 LINUX DO 账号后即可给佬友发送 Boost 短评");
        return;
      }
      const raw = boostDraft.trim();
      const stats = computeBoostStats(raw);
      if (!raw) return;
      if (stats.exceedsLength) {
        showToast(`Boost 内容不能超过 ${stats.maxVisibleLength} 个字符`, "error");
        return;
      }
      if (stats.exceedsEmojiLimit) {
        showToast(`Boost 最多可包含 ${stats.maxEmojiCount} 个表情`, "error");
        return;
      }
      await runBusy(`boost:${post.id}`, async () => {
        try {
          const created = await sendPostBoost(post.id, raw, { topicId });
          if (!aliveRef.current) return;
          if (created) {
            updatePostByNumber(postNumber, (existing) => ({
              ...existing,
              boosts: [...existing.boosts, created],
              canBoost: false,
              hasCanBoostField: true,
            }));
          } else {
            const refreshed = await fetchPostByNumber(topicId, postNumber).catch(() => null);
            if (!aliveRef.current) return;
            updatePostByNumber(postNumber, (existing) =>
              refreshed
                ? mergeEnhancedPost(existing, refreshed)
                : { ...existing, canBoost: false, hasCanBoostField: true }
            );
          }
          setBoostDraft("");
          setBoostTargetPostNumber(null);
          setBoostEmojiOpen(false);
          showToast("小火箭短评已发送", "success");
        } catch (err) {
          const info = classifyBoostSubmitFailure(err);
          if (aliveRef.current && info.disableCanBoost) {
            updatePostByNumber(postNumber, (existing) => ({
              ...existing,
              canBoost: false,
              hasCanBoostField: true,
            }));
          }
          if (aliveRef.current) {
            showToast(info.message || "发送小火箭短评失败", "error");
          }
        }
      });
    },
    [
      boostDraft,
      getPostByNumber,
      isAuthorized,
      promptGuest,
      runBusy,
      showToast,
      topicId,
      updatePostByNumber,
    ]
  );

  const isBookmarked = Boolean(meta?.bookmarked || op?.bookmarked);
  /** 收藏/取消收藏当前话题，兼容书架 ID 与话题级取消收藏两种接口。 */
  const toggleBookmark = useCallback(async () => {
    const currentMeta = metaRef.current;
    const opPost = opRef.current;
    if (!currentMeta) return;
    if (!isAuthorized) {
      promptGuest("登录后收藏话题", "登录 LINUX DO 账号后即可将话题加入书签，随时回看");
      return;
    }
    const bookmarked = Boolean(currentMeta.bookmarked || opPost?.bookmarked);
    const bookmarkId = currentMeta.bookmarkId ?? opPost?.bookmarkId ?? null;
    await runBusy("bookmark:topic", async () => {
      try {
        if (bookmarked) {
          if (bookmarkId && bookmarkId > 0) {
            await togglePostBookmark(opPost?.id ?? 0, bookmarkId);
          } else {
            await removeTopicBookmarks(topicId);
          }
          if (!aliveRef.current) return;
          setMeta((prev) =>
            prev ? { ...prev, bookmarked: false, bookmarkId: null } : prev
          );
          if (opPost) {
            updatePostByNumber(1, (existing) => ({
              ...existing,
              bookmarked: false,
              bookmarkId: null,
            }));
          }
          showToast("已取消书签", "success");
        } else {
          if (!opPost?.id) throw new Error("主楼数据尚未加载");
          const createdId = await togglePostBookmark(opPost.id, null);
          if (!aliveRef.current) return;
          setMeta((prev) =>
            prev ? { ...prev, bookmarked: true, bookmarkId: createdId } : prev
          );
          updatePostByNumber(1, (existing) => ({
            ...existing,
            bookmarked: true,
            bookmarkId: createdId,
          }));
          showToast("已加入书签", "success");
        }
      } catch (err) {
        handleApiError(err, "收藏操作失败");
      }
    });
  }, [
    handleApiError,
    isAuthorized,
    promptGuest,
    runBusy,
    showToast,
    topicId,
    updatePostByNumber,
  ]);

  /** 投票成功后把最新投票对象写回对应楼层。 */
  const handlePollUpdated = useCallback(
    (postNumber: number, pollName: string, nextPoll: PostPollModel, myVotes: string[]) => {
      updatePostByNumber(postNumber, (post) => ({
        ...post,
        polls: post.polls.map((poll) =>
          poll.name === pollName ? { ...nextPoll, myVotes } : poll
        ),
      }));
    },
    [updatePostByNumber]
  );

  /** 打开/关闭指定楼层的回复框，滚动到输入框并聚焦；切换时关闭其他互动面板。 */
  const handleOpenReply = useCallback(
    (postNumber: number) => {
      const post = getPostByNumber(postNumber);
      if (!post) return;
      if (!isAuthorized) {
        promptGuest("登录后回复", `登录 LINUX DO 账号后即可回复 @${post.username || "佬友"}`);
        return;
      }
      if (replyTargetPostNumber === postNumber) {
        setReplyTargetPostNumber(null);
        setReplyEmojiOpen(false);
        setReplyInsertMenuOpen(false);
        return;
      }
      setReactionPickerPostNumber(null);
      setBoostTargetPostNumber(null);
      setBoostEmojiOpen(false);
      setReplyTargetPostNumber(postNumber);
      setReplyEmojiOpen(false);
      setReplyInsertMenuOpen(false);
      invalidateJump();
      replyOpenAtRef.current = Date.now();
      replyTypingStartRef.current = 0;
      window.setTimeout(() => {
        if (!aliveRef.current) return;
        const ta = replyTextareaRef.current;
        if (ta) {
          ta.focus();
          scrollElementIntoView(
            ta.closest<HTMLElement>("[data-enhanced-reply-composer]") ?? ta
          );
        }
      }, 0);
    },
    [getPostByNumber, invalidateJump, isAuthorized, promptGuest, replyTargetPostNumber]
  );

  /** 打开/关闭指定楼层的 Boost 输入框，先校验 Boost 权限，再自动聚焦。 */
  const handleOpenBoost = useCallback(
    (postNumber: number) => {
      const post = getPostByNumber(postNumber);
      if (!post || isEnhancedPostDeleted(post)) return;
      if (!isAuthorized) {
        promptGuest("登录后发送小火箭", "登录 LINUX DO 账号后即可给佬友发送 Boost 短评");
        return;
      }
      const viewerUsername = (currentUser?.username || "").trim().toLowerCase();
      const hasMyBoost = Boolean(
        viewerUsername &&
          post.boosts.some(
            (boost) =>
              boost.username &&
              boost.username.toLowerCase() === viewerUsername
          )
      );
      if (
        !canShowPostBoostAction({
          isAuthorized,
          isOwnPost: isPostOwnedByCurrentUser(post, currentUser),
          isDeletedTombstone: isEnhancedPostDeleted(post),
          isSmallAction: post.isSmallAction,
          topicArchived: false,
          canBoost: post.canBoost,
          hasMyBoost,
        })
      ) {
        showToast("当前楼层暂不支持发送小火箭短评", "error");
        return;
      }
      const nextOpen = boostTargetPostNumber !== postNumber;
      setBoostTargetPostNumber(nextOpen ? postNumber : null);
      setBoostDraft("");
      setBoostEmojiOpen(false);
      setReactionPickerPostNumber(null);
      if (nextOpen) {
        invalidateJump();
        window.setTimeout(() => {
          if (!aliveRef.current) return;
          const input = scrollRef.current?.querySelector<HTMLInputElement>(
            `[data-enhanced-boost-input="${postNumber}"]`
          );
          if (input) {
            input.focus();
            scrollElementIntoView(input);
          }
        }, 0);
      }
    },
    [
      boostTargetPostNumber,
      currentUser,
      getPostByNumber,
      invalidateJump,
      isAuthorized,
      promptGuest,
      showToast,
    ]
  );

  /** 在回复草稿当前光标/选区位置插入文本（快捷表情、模板等），并恢复光标位置。 */
  const insertReplyText = useCallback(
    (text: string) => {
      const target = replyTargetPostNumber;
      if (!target) return;
      const current = replyDraftsRef.current[target] ?? "";
      const textarea = replyTextareaRef.current;
      const rawStart = textarea?.selectionStart ?? current.length;
      const rawEnd = textarea?.selectionEnd ?? current.length;
      const start = Math.max(0, Math.min(current.length, rawStart));
      const end = Math.max(start, Math.min(current.length, rawEnd));
      const next = current.slice(0, start) + text + current.slice(end);
      if (text && !replyTypingStartRef.current) replyTypingStartRef.current = Date.now();
      commitReplyDraft(target, next);
      const restoreSelection = () => {
        const active = replyTextareaRef.current;
        if (!active) return;
        active.focus();
        const pos = start + text.length;
        active.setSelectionRange(pos, pos);
      };
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(restoreSelection);
      } else {
        window.setTimeout(restoreSelection, 0);
      }
    },
    [commitReplyDraft, replyTargetPostNumber]
  );

  /** 文件上传完成后，把草稿中的上传占位符替换成最终 Markdown。 */
  const replaceReplyPlaceholder = useCallback(
    (postNumber: number, placeholder: string, replacement: string) => {
      const current = replyDraftsRef.current[postNumber] ?? "";
      if (!current.includes(placeholder)) return;
      commitReplyDraft(postNumber, current.replace(placeholder, replacement));
    },
    [commitReplyDraft]
  );

  /** 异步上传回复附件：先插入占位符，成功后替换为 Markdown，失败则就地标记错误。 */
  const uploadReplyFiles = useCallback(
    (postNumber: number, files: PreparedUploadFile[]) => {
      if (!files.length) return;
      const stamp = Date.now();
      setReplyUploadingCount((count) => count + files.length);
      files.forEach((file, index) => {
        const uniqueTag = `uploading-${stamp}-${index}-${Math.random().toString(36).slice(2, 8)}`;
        const placeholder = buildUploadPlaceholder(file.filename, file.isImage, uniqueTag);
        const activeDraft = replyDraftsRef.current[postNumber] ?? "";
        replyDraftsRef.current = {
          ...replyDraftsRef.current,
          [postNumber]: `${activeDraft}${activeDraft && !activeDraft.endsWith("\n") ? "\n" : ""}${placeholder}`,
        };
        setReplyDrafts(replyDraftsRef.current);
        void uploadMediaToSite(file.filename, file.mime, file.dataBase64)
          .then((uploaded) => {
            if (!aliveRef.current) return;
            const markdown = formatUploadedMarkdown(
              {
                shortUrl: uploaded.shortUrl || uploaded.url || "",
                width: uploaded.width,
                height: uploaded.height,
                originalFilename: uploaded.originalFilename || file.filename,
              },
              file.isImage
            );
            if (!markdown.trim()) throw new Error("上传返回数据异常");
            replaceReplyPlaceholder(postNumber, placeholder, markdown);
          })
          .catch((err) => {
            if (!aliveRef.current) return;
            const message = extractTauriErrorMessage(err, "请重试");
            replaceReplyPlaceholder(
              postNumber,
              placeholder,
              `[文件上传失败: ${message}]`
            );
            showToast(`文件上传失败：${message}`, "error");
          })
          .finally(() => {
            if (file.localPreviewUrl) {
              try {
                URL.revokeObjectURL(file.localPreviewUrl);
              } catch {
                // 忽略本地预览地址已失效时释放失败的情况。
              }
            }
            if (aliveRef.current) {
              setReplyUploadingCount((count) => Math.max(0, count - 1));
            }
          });
      });
    },
    [replaceReplyPlaceholder, showToast]
  );

  /** 处理回复框粘贴：复用输入框粘贴逻辑，支持图片/文件上传与选中文本包裹链接。 */
  const handleReplyPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>, postNumber: number) => {
      const current = replyDraftsRef.current[postNumber] ?? "";
      handleComposerTextareaPaste(e, {
        textarea: e.currentTarget,
        value: current,
        onInsertText: (text) => insertReplyText(text),
        onUploadFiles: (files) => uploadReplyFiles(postNumber, files),
        onWrapSelectionWithUrl: (url) => {
          const textarea = e.currentTarget;
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          if (start == null || end == null || start === end) return false;
          const selected = current.slice(start, end);
          const wrapped = `[${selected}](${url})`;
          const next = current.slice(0, start) + wrapped + current.slice(end);
          commitReplyDraft(postNumber, next);
          const restoreSelection = () => {
            const active = replyTextareaRef.current;
            if (!active) return;
            active.focus();
            active.setSelectionRange(start + wrapped.length, start + wrapped.length);
          };
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(restoreSelection);
          } else {
            window.setTimeout(restoreSelection, 0);
          }
          return true;
        },
      });
    },
    [commitReplyDraft, insertReplyText, uploadReplyFiles]
  );

  /** 发送回复：提交审核时提示审核，成功后把新楼层插入回复树并定位高亮。 */
  const sendReply = useCallback(
    async (postNumber: number) => {
      if (replySending) return;
      if (!isAuthorized) {
        promptGuest("登录后回复", "登录 LINUX DO 账号后即可参与回复");
        return;
      }
      const draft = (replyDraftsRef.current[postNumber] ?? "").trim();
      if (!draft) return;
      if (replyUploadingCount > 0 || hasUnfinishedUploadPlaceholder(draft)) {
        showToast("请等待文件上传完成后再发送", "error");
        return;
      }
      const parent = getPostByNumber(postNumber);
      if (!parent) return;
      const sentAt = Date.now();
      const openedAt = replyOpenAtRef.current || sentAt;
      const typingStart = replyTypingStartRef.current || openedAt;
      setReplySending(true);
      try {
        const result = await publishReply({
          topicId,
          raw: draft,
          replyToPostNumber: postNumber,
          composerOpenDurationMs: sentAt - openedAt,
          typingDurationMs: sentAt - typingStart,
        });
        if (!aliveRef.current) return;
        if (result.pendingReview) {
          commitReplyDraft(postNumber, "");
          setReplyTargetPostNumber(null);
          setReplyEmojiOpen(false);
          setReplyInsertMenuOpen(false);
          showToast("回复已提交审核", "success");
          return;
        }
        const created = result.post;
        if (!created) throw new Error("未收到回复回执");
        const newPost: PostItemModel = {
          ...created,
          topicId,
          replyToPostNumber: postNumber,
          replyCount: created.replyCount || 0,
          boosts: created.boosts ?? [],
          polls: created.polls ?? [],
        };
        const newNode: EnhancedReplyNode = {
          post: newPost,
          children: [],
          directReplyCount: 0,
        };
        setRoots((prev) => insertEnhancedReply(prev, postNumber, newNode));
        if (newPost.id > 0 && streamIdsRef.current.length > 0) {
          const alreadyInStream = streamIdsRef.current.includes(newPost.id);
          const nextStream = alreadyInStream
            ? streamIdsRef.current
            : [...streamIdsRef.current, newPost.id];
          const newIdx = nextStream.indexOf(newPost.id);
          if (!alreadyInStream) setStreamIds(nextStream);
          if (newIdx >= 0) {
            setCoveredRanges((prev) =>
              mergeCoveredStreamRanges(prev, [[newIdx, newIdx]])
            );
          }
        }
        // 回复主楼时把视图滚动到刚发送的新楼层；回复楼中楼则原地高亮。
        if (postNumber === 1) {
          updatePostByNumber(1, (existing) => ({
            ...existing,
            replyCount: (existing.replyCount || 0) + 1,
          }));
        }
        setMeta((prev) =>
          prev
            ? {
                ...prev,
                postsCount: prev.postsCount + 1,
                highestPostNumber: Math.max(
                  prev.highestPostNumber,
                  newPost.postNumber || 0
                ),
              }
            : prev
        );
        commitReplyDraft(postNumber, "");
        setReplyTargetPostNumber(null);
        setReplyEmojiOpen(false);
        setReplyInsertMenuOpen(false);
        if (postNumber === 1) {
          invalidateJump();
          setPendingJump({
            postNumber: newPost.postNumber,
            sequence: jumpSequenceRef.current,
            mode: "exact",
          });
        } else {
          setFlashingFloor(newPost.postNumber);
        }
        showToast("回复已发送", "success");
      } catch (err) {
        handleApiError(err, "回复失败");
      } finally {
        if (aliveRef.current) setReplySending(false);
      }
    },
    [
      commitReplyDraft,
      getPostByNumber,
      handleApiError,
      invalidateJump,
      isAuthorized,
      promptGuest,
      replySending,
      replyUploadingCount,
      showToast,
      topicId,
      updatePostByNumber,
    ]
  );

  /** 正文内点击站内话题链接时的分发：优先继续在增强阅读弹窗中打开。 */
  const handleSelectTopicFromBody = useCallback(
    (tid: number, title: string, floor?: number | null) => {
      if (onOpenEnhancedTopic) {
        onOpenEnhancedTopic(tid, title, floor ?? 0);
      } else if (onOpenNativeTopic) {
        onOpenNativeTopic(tid, title, floor ?? null);
      } else {
        onOpenInAppUrl(
          `https://linux.do/t/topic/${tid}${floor && floor > 1 ? `/${floor}` : ""}`
        );
      }
    },
    [onOpenEnhancedTopic, onOpenInAppUrl, onOpenNativeTopic]
  );

  /** 更新 Boost 输入草稿。 */
  const handleBoostDraftChange = useCallback((next: string) => {
    setBoostDraft(next);
  }, []);

  /** 在 Boost 草稿末尾追加快捷表情（自动补空格且受表情上限约束）。 */
  const appendBoostEmoji = useCallback(
    (emoji: string) => {
      setBoostDraft((prev) => {
        const stats = computeBoostStats(prev);
        if (!stats.canAddEmoji) return prev;
        const needsSpace =
          prev.length > 0 && !/\s$/.test(prev) && !/[：:（(]$/.test(prev);
        return `${prev}${needsSpace ? " " : ""}${emoji}`;
      });
    },
    []
  );

  /** 在 Boost 草稿末尾追加站内自定义表情，并收起表情选择器。 */
  const appendBoostCustomEmoji = useCallback((item: CustomEmojiItem) => {
    setBoostDraft((prev) => {
      const stats = computeBoostStats(prev);
      if (!stats.canAddEmoji) return prev;
      const needsSpace = prev.length > 0 && !/\s$/.test(prev);
      return `${prev}${needsSpace ? " " : ""}:${item.name}:`;
    });
    setBoostEmojiOpen(false);
  }, []);

  // 初始加载：拉取整帖数据，并按 initialPostNumber / 未读进度解析初始目标楼层。
  useEffect(() => {
    let cancelled = false;
    aliveRef.current = true;
    // 统一判断本次异步加载是否仍有效（组件未卸载且副作用未因重载而取消）。
    const isAlive = () => !cancelled && aliveRef.current;

    const run = async () => {
      // 重置上一次加载遗留的数据、弹层、草稿与分页标记。
      setPhase("loading");
      setErrorMessage("");
      setMeta(null);
      setOp(null);
      setRoots([]);
      setHasMoreRoots(false);
      setRootsPage(0);
      setStreamIds([]);
      setCoveredRanges([]);
      setUnavailablePostIds(new Set());
      setHasLoadedPastSequential(false);
      hasLoadedPastSequentialRef.current = false;
      nestedSupportedRef.current = true;
      sequentialFrontierPostIdRef.current = null;
      gapAnchorRef.current = null;
      lastScrollTopRef.current = 0;
      scrollDirectionRef.current = null;
      setCurrentFloor(1);
      currentFloorRef.current = 1;
      invalidateJump();
      setFlashingFloor(null);
      setReactionPickerPostNumber(null);
      setBoostTargetPostNumber(null);
      setBoostDraft("");
      setBoostEmojiOpen(false);
      setReplyTargetPostNumber(null);
      setReplyDrafts({});
      replyDraftsRef.current = {};
      setReplyEmojiOpen(false);
      setReplyInsertMenuOpen(false);
      setToast(null);
      initialTargetRef.current = null;
      loadingMoreRef.current = false;
      loadingChildrenRef.current.clear();
      setLoadingChildren(new Set());
      autoLoadFailedRef.current.clear();

      // initialPostNumber 为 0 表示「按未读进度打开」，需要先拉取话题详情计算下一未读楼层。
      let resolvedTarget: number | null =
        initialPostNumber == null ? null : Number(initialPostNumber);
      if (!Number.isFinite(resolvedTarget)) resolvedTarget = null;
      let unreadDetail: TopicDetailModel | null = null;

      if (resolvedTarget === 0) {
        resolvedTarget = null;
        try {
          unreadDetail = await fetchTopicDetail(topicId, {
            trackVisit: true,
            forceRefresh: true,
          });
          if (!isAlive()) return;
          const lastRead = Number(unreadDetail.lastReadPostNumber ?? 0);
          const highest = Number(
            unreadDetail.highestPostNumber ?? unreadDetail.postsCount ?? 1
          );
          if (lastRead > 0 && lastRead < highest) resolvedTarget = lastRead + 1;
        } catch {
          // 获取已读进度失败时从头加载
        }
      }
      if (resolvedTarget != null && resolvedTarget <= 1) resolvedTarget = null;

      // 并行请求嵌套树与目标楼层锚点详情，减少首屏等待。
      let anchorDetail: TopicDetailModel | null = null;
      let nestedRaw: any = null;
      try {
        const nestedPromise = fetchNestedTopicTree(topicId, 0);
        const anchorPromise =
          resolvedTarget && resolvedTarget > 1
            ? fetchTopicDetail(topicId, {
                targetPostNumber: resolvedTarget,
                trackVisit: false,
                forceRefresh: true,
              }).catch(() => null)
            : Promise.resolve(null);
        const [raw, anchor] = await Promise.all([nestedPromise, anchorPromise]);
        if (!isAlive()) return;
        nestedRaw = raw;
        anchorDetail = anchor;
      } catch (err) {
        if (!isAlive()) return;
        setErrorMessage(extractTauriErrorMessage(err, "加载话题失败"));
        setPhase("error");
        return;
      }

      // 解析嵌套树；私信等不支持树形结构的话题会降级成扁平帖子列表。
      const parsed = parseEnhancedTopicPayload(
        nestedRaw,
        topicId,
        fallbackTitle || unreadDetail?.title || anchorDetail?.title || ""
      );
      let nextMeta = supplementMeta(parsed.meta, anchorDetail);
      nextMeta = supplementMeta(nextMeta, unreadDetail);
      let nextOp = parsed.op;
      let nextRoots =
        parsed.kind === "nested"
          ? parsed.roots
          : buildEnhancedTreeFromFlatPosts(parsed.posts);
      const nextHasMore = parsed.kind === "nested" ? parsed.hasMoreRoots : false;
      const nextPage = parsed.kind === "nested" ? parsed.page : 0;
      const nextNestedSupported = parsed.kind === "nested";
      let nextStreamIds: number[] =
        anchorDetail?.streamIds && anchorDetail.streamIds.length > 0
          ? anchorDetail.streamIds
          : unreadDetail?.streamIds && unreadDetail.streamIds.length > 0
            ? unreadDetail.streamIds
            : parsed.kind === "flat"
              ? parsed.streamIds
              : [];

      // 嵌套接口偶尔不返回主楼，依次用锚点详情、未读详情、按楼层号接口补齐。
      if (!nextOp) {
        nextOp =
          anchorDetail?.posts.find((post) => post.postNumber === 1) ??
          unreadDetail?.posts.find((post) => post.postNumber === 1) ??
          null;
        if (!nextOp) {
          try {
            nextOp = await fetchPostByNumber(topicId, 1);
          } catch {
            nextOp = null;
          }
          if (!isAlive()) return;
        }
      }
      // 扁平响应也没有主楼时，再兜底请求一次标准话题详情。
      if (!nextOp && parsed.kind === "flat" && parsed.posts.length === 0) {
        try {
          const detail = await fetchTopicDetail(topicId, {
            trackVisit: false,
            forceRefresh: false,
          });
          if (!isAlive()) return;
          nextOp = detail.posts.find((post) => post.postNumber === 1) ?? null;
          nextRoots = buildEnhancedTreeFromFlatPosts(
            detail.posts.filter((post) => post.postNumber > 1)
          );
          nextMeta = supplementMeta(nextMeta, detail);
          if (detail.streamIds.length > nextStreamIds.length) {
            nextStreamIds = detail.streamIds;
          }
        } catch {
          // 仍未取到主楼时继续走到下方错误分支。
        }
      }
      if (!nextOp) {
        if (!isAlive()) return;
        setErrorMessage("话题主楼数据缺失，无法显示");
        setPhase("error");
        return;
      }
      if (!nextMeta.title) {
        nextMeta = { ...nextMeta, title: fallbackTitle || `话题 #${topicId}` };
      }
      if (!nextMeta.opUsername) {
        nextMeta = { ...nextMeta, opUsername: nextOp.username };
      }

      // 记录 `/n/-` 顺序分页的初始前沿，并同步初始化已覆盖区间与锚点上下文窗口。
      const initialFrontierRoot = nextRoots.reduce<EnhancedReplyNode | null>(
        (best, node) =>
          !best || node.post.postNumber > best.post.postNumber ? node : best,
        null
      );
      const initialFrontierId = initialFrontierRoot?.post.id ?? null;
      let initialCoveredRanges: Array<[number, number]> = [];
      let initialPastSequential = false;
      if (nextStreamIds.length > 0) {
        const rangeAdditions: EnhancedStreamRange[] = [];
        let frontierIdx = 0;
        if (nextNestedSupported && !nextHasMore) {
          frontierIdx = nextStreamIds.length - 1;
          rangeAdditions.push([0, frontierIdx]);
        } else if (initialFrontierId) {
          const idx = nextStreamIds.indexOf(initialFrontierId);
          if (idx >= 0) {
            frontierIdx = idx;
            rangeAdditions.push([0, idx]);
          } else {
            rangeAdditions.push([0, 0]);
          }
        } else {
          rangeAdditions.push([0, 0]);
        }
        if (anchorDetail?.posts && anchorDetail.posts.length > 0) {
          const anchorNonOp = anchorDetail.posts.filter((post) => post.postNumber > 1);
          if (anchorNonOp.length > 0) {
            nextRoots = mergeEnhancedPostsIntoTree(nextRoots, anchorNonOp);
            const anchorRanges = computePostsStreamRanges(nextStreamIds, anchorDetail.posts);
            rangeAdditions.push(...anchorRanges);
            const maxAnchorEnd = anchorRanges.reduce(
              (max, range) => Math.max(max, range[1]),
              -1
            );
            if (maxAnchorEnd > frontierIdx) initialPastSequential = true;
          }
        }
        initialCoveredRanges = mergeCoveredStreamRanges([], rangeAdditions);
      }

      // 如果目标楼层在锚点响应中不可见，则调整到最近可见楼层并提示用户。
      let targetFloor: number | null = null;
      if (resolvedTarget && resolvedTarget > 1) {
        targetFloor = resolvedTarget;
        const anchorNumbers = (anchorDetail?.posts ?? [])
          .map((post) => post.postNumber)
          .filter((postNumber) => postNumber >= 1);
        if (anchorNumbers.length > 0) {
          const adjusted = resolveEnhancedTargetFloor(resolvedTarget, anchorNumbers);
          if (adjusted > 0) targetFloor = adjusted;
          if (adjusted !== resolvedTarget) {
            showToast(`#${resolvedTarget} 不可见，已定位到 #${adjusted}`, "success");
          }
        }
        targetFloor = Math.min(targetFloor, Math.max(1, nextMeta.highestPostNumber));
      }

      if (!isAlive()) return;
      nestedSupportedRef.current = nextNestedSupported;
      sequentialFrontierPostIdRef.current = initialFrontierId;
      hasLoadedPastSequentialRef.current = initialPastSequential;
      setHasLoadedPastSequential(initialPastSequential);
      setStreamIds(nextStreamIds);
      setCoveredRanges(initialCoveredRanges);
      setMeta(nextMeta);
      setOp(nextOp);
      setRoots(nextRoots);
      setHasMoreRoots(nextHasMore);
      setRootsPage(nextPage);
      setPhase("ready");
      // 写入 ready 状态后，由下一个 effect 执行目标楼层滚动/异步定位。
      if (targetFloor && targetFloor > 1) initialTargetRef.current = targetFloor;
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    computePostsStreamRanges,
    fallbackTitle,
    initialPostNumber,
    invalidateJump,
    reloadNonce,
    showToast,
    topicId,
  ]);

  // 基础视图挂载完成后，跳转到初始目标楼层（未加载时异步补齐嵌套祖先）。
  useEffect(() => {
    if (phase !== "ready") return;
    const target = initialTargetRef.current;
    if (!target) return;
    initialTargetRef.current = null;
    const sequence = ++jumpSequenceRef.current;
    cancelActiveJumpWatch();
    cancelScheduledScrollMeasure();
    setPendingJump(null);
    setLocatingFloor(null);
    const root = scrollRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-enhanced-floor="${target}"]`);
    if (el) {
      setPendingJump({ postNumber: target, sequence, mode: "exact" });
    } else {
      void locateFloor(target, { silent: true, sequence, mode: "exact" });
    }
  }, [phase, locateFloor, cancelActiveJumpWatch, cancelScheduledScrollMeasure]);

  // 后台加载站内可用表情与自定义表情（api.ts 内缓存且 429 安全，不阻塞正文）。
  useEffect(() => {
    let cancelled = false;
    void fetchSiteEnabledReactions()
      .then((list) => {
        if (!cancelled && list.length > 0) setEnabledReactions(list);
      })
      .catch(() => {});
    void fetchSiteCustomEmojis()
      .then((list) => {
        if (!cancelled && list.length > 0) setCustomEmojis(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 挂载级副作用：锁定页面滚动、聚焦弹窗；卸载时恢复滚动/焦点并清理全部定时器与观察器。
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => {
      if (surfaceRef.current) {
        try {
          surfaceRef.current.focus({ preventScroll: true });
        } catch {
          surfaceRef.current.focus();
        }
      }
    }, 0);
    return () => {
      aliveRef.current = false;
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
      if (reactionCloseTimerRef.current != null) {
        window.clearTimeout(reactionCloseTimerRef.current);
      }
      if (scrollRafRef.current != null) {
        if (typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(scrollRafRef.current);
        } else {
          window.clearTimeout(scrollRafRef.current);
        }
        scrollRafRef.current = null;
      }
      activeJumpWatchCleanupRef.current?.();
      activeJumpWatchCleanupRef.current = null;
      if (previousFocus?.isConnected) {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch {
          previousFocus.focus();
        }
      }
    };
  }, []);

  // Esc 关闭增强阅读弹窗，但若上层还有灯箱/用户卡/登录/搜索等浮层，则让上层先关闭。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const higherOverlay = document.querySelector(
        [
          '[aria-modal="true"]:not([data-enhanced-reading-dialog="true"]):not([aria-hidden="true"])',
          "dialog[open]",
          '[data-lindo-lightbox="true"]',
          '[data-lindo-public-user-card="true"]',
          '[data-lindo-guest-login="true"]',
          '[data-lindo-auth-modal="true"]',
          '[data-lindo-qr-modal="true"]',
        ].join(", ")
      );
      if (higherOverlay) return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 点击表情面板与触发按钮之外的区域时关闭行内表情面板。
  useEffect(() => {
    if (reactionPickerPostNumber == null) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (
        target?.closest(
          "[data-enhanced-reaction-panel], [data-enhanced-reaction-trigger], [data-enhanced-like]"
        )
      ) {
        return;
      }
      setReactionPickerPostNumber(null);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [reactionPickerPostNumber]);

  // 点击外部关闭回复框的模板菜单与表情选择器。
  useEffect(() => {
    if (!replyInsertMenuOpen && !replyEmojiOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (replyInsertMenuOpen) {
        if (
          !target?.closest(
            "[data-enhanced-insert-menu], [data-enhanced-insert-trigger]"
          )
        ) {
          setReplyInsertMenuOpen(false);
        }
      }
      if (replyEmojiOpen) {
        if (
          !target?.closest(
            "[data-enhanced-reply-emoji-picker], [data-enhanced-reply-emoji-trigger]"
          )
        ) {
          setReplyEmojiOpen(false);
        }
      }
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [replyInsertMenuOpen, replyEmojiOpen]);

  // 阅读进度统计：观察到楼层至少 50% 可见才计时，达到阈值后批量上报 topics/timings。
  useEffect(() => {
    if (phase !== "ready") return;
    const scrollRoot = scrollRef.current;
    if (!scrollRoot) return;
    const tracker = createEnhancedReadTracker({
      topicId,
      sendBatch: sendTopicTimingsBatch,
      onReported: (_reportedTopicId, floors) => {
        for (const floor of floors) {
          onFloorSeenRef.current?.(topicId, floor);
        }
      },
    });
    trackerRef.current = tracker;
    tracker.start();
    const observed = observedFloorElsRef.current;
    observed.clear();
    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const floor = Number(
                  (entry.target as HTMLElement).dataset.enhancedFloor || 0
                );
                if (floor > 0) {
                  tracker.setVisible(
                    floor,
                    entry.isIntersecting && entry.intersectionRatio >= 0.5
                  );
                }
              }
            },
            { root: scrollRoot, threshold: [0, 0.5, 1] }
          )
        : null;
    floorObserverRef.current = observer;
    syncObservedFloors();
    return () => {
      observer?.disconnect();
      floorObserverRef.current = null;
      observed.clear();
      tracker.clearVisible();
      trackerRef.current = null;
      void tracker.stop();
    };
  }, [phase, syncObservedFloors, topicId]);

  useEffect(() => {
    if (phase !== "ready") return;
    const timer = window.setTimeout(() => {
      if (!aliveRef.current) return;
      syncObservedFloors();
      checkAutoLoadVisible();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [checkAutoLoadVisible, op, phase, roots, syncObservedFloors]);

  // 待跳转楼层已提交到 DOM 后在布局阶段立即执行滚动对齐；嵌套回复可能异步展开，因此短暂重试。
  useLayoutEffect(() => {
    if (!pendingJump || phase !== "ready") return;
    if (pendingJump.sequence !== jumpSequenceRef.current) return;
    let cancelled = false;
    let attempts = 0;
    let retryTimer: number | null = null;
    const clearPending = () => {
      pendingJumpRef.current = null;
      setPendingJump((prev) =>
        prev?.sequence === pendingJump.sequence ? null : prev
      );
    };
    /** 尝试定位目标楼层节点；未渲染时最多重试 8 次（每次 60ms）。 */
    const tryScroll = () => {
      retryTimer = null;
      if (cancelled || pendingJump.sequence !== jumpSequenceRef.current) return;
      const root = scrollRef.current;
      if (!root) return;
      const el = root.querySelector<HTMLElement>(
        `[data-enhanced-floor="${pendingJump.postNumber}"]`
      );
      if (el) {
        // 先做瞬时对齐并挂载布局校准观察器，再更新当前楼层与高亮。
        alignAndWatchFloor(root, el, pendingJump.sequence, true);
        applyCurrentFloor(pendingJump.postNumber);
        setFlashingFloor(pendingJump.postNumber);
        clearPending();
        return;
      }
      // 首楼直接回到顶部。
      if (pendingJump.postNumber <= 1) {
        root.scrollTop = 0;
        lastScrollTopRef.current = 0;
        applyCurrentFloor(1);
        setFlashingFloor(1);
        clearPending();
        return;
      }
      attempts += 1;
      if (attempts < 8) {
        retryTimer = window.setTimeout(tryScroll, 60);
      } else {
        clearPending();
      }
    };
    tryScroll();
    return () => {
      cancelled = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [pendingJump, phase, alignAndWatchFloor, applyCurrentFloor]);

  // 楼层高亮短暂显示后自动清除。
  useEffect(() => {
    if (flashingFloor == null) return;
    const timer = window.setTimeout(() => {
      setFlashingFloor((current) => (current === flashingFloor ? null : current));
    }, 1700);
    return () => window.clearTimeout(timer);
  }, [flashingFloor]);

  /**
   * 滚动监听（rAF 节流）：
   * - 若用户把滚动位置从程序化目标拉走，立即取消跳楼后的布局校准，防止自动跳回
   * - 根据楼层头部位置计算当前可见楼层并同步滑轨/徽章
   * - 接近底部时自动加载更多评论与可见楼层的楼中楼
   */
  const handleScroll = useCallback(() => {
    const immediateRoot = scrollRef.current;
    if (immediateRoot) {
      const nextTop = immediateRoot.scrollTop;
      const prevTop = lastScrollTopRef.current;
      if (nextTop < prevTop - 1) scrollDirectionRef.current = "up";
      else if (nextTop > prevTop + 1) scrollDirectionRef.current = "down";
      lastScrollTopRef.current = nextTop;
    }
    if (scrollRafRef.current != null) return;
    /** 实际在下一帧执行的滚动测量逻辑。 */
    const run = () => {
      scrollRafRef.current = null;
      const root = scrollRef.current;
      if (!root) return;
      // 程序化滚动目标被用户滚动改变时，说明用户接管了滚动，立刻停止校准。
      if (
        activeJumpWatchCleanupRef.current &&
        programmaticScrollTargetRef.current != null &&
        Math.abs(root.scrollTop - programmaticScrollTargetRef.current) > 2
      ) {
        cancelActiveJumpWatch();
      }
      // 贴近顶部时直接认定为第 1 楼；否则取顶部阅读线以上最后一个楼层头。
      if (root.scrollTop <= 2) {
        applyCurrentFloor(1);
      } else {
        const rootRect = root.getBoundingClientRect();
        const probeOffset = Math.max(
          ENHANCED_FLOOR_TOP_PADDING + 20,
          Math.min(36, rootRect.height * 0.2)
        );
        const probeY = rootRect.top + probeOffset;
        const heads = Array.from(
          root.querySelectorAll<HTMLElement>("[data-enhanced-floor-head]")
        )
          .map((head) => {
            const wrapper = head.closest<HTMLElement>("[data-enhanced-floor]");
            return {
              top: head.getBoundingClientRect().top,
              floor: Number(wrapper?.dataset.enhancedFloor || 0),
            };
          })
          .filter((item) => item.floor > 0)
          .sort((a, b) => a.top - b.top);
        let floor = 1;
        for (const item of heads) {
          if (item.top <= probeY) floor = item.floor;
        }
        // 滚到底部时，当前楼层应为最后一个可见楼层，而不是顶部阅读线对应的楼层。
        const atBottom =
          root.scrollTop > 0 &&
          root.scrollHeight - root.scrollTop - root.clientHeight <= 2;
        if (atBottom) {
          const visible = heads.filter((item) => item.top < rootRect.bottom - 8);
          if (visible.length > 0) {
            floor = visible[visible.length - 1].floor;
          }
        }
        applyCurrentFloor(floor);
      }
      // 距离底部不足 420px 时自动续载底部评论（跨越前沿后沿尾部 stream 续载，避免乱序）。
      const useTailStream =
        hasLoadedPastSequentialRef.current ||
        !nestedSupportedRef.current ||
        middleGapsSizeRef.current > 0;
      const canLoadMore = useTailStream
        ? tailGapIdsRef.current.length > 0
        : hasMoreRootsRef.current || tailGapIdsRef.current.length > 0;
      if (
        canLoadMore &&
        !loadingMoreRef.current &&
        root.scrollHeight - root.scrollTop - root.clientHeight < 420
      ) {
        void loadMoreBottom();
      }
      // 预加载视口附近楼层的折叠楼中楼。
      checkAutoLoadVisible();
    };
    if (typeof window.requestAnimationFrame === "function") {
      scrollRafRef.current = window.requestAnimationFrame(run);
    } else {
      scrollRafRef.current = window.setTimeout(run, 16) as unknown as number;
    }
  }, [applyCurrentFloor, cancelActiveJumpWatch, checkAutoLoadVisible, loadMoreBottom]);

  // ==================== 渲染派生数据 ====================
  // 分类展示名：优先使用话题响应自带名称，其次按分类 ID 从分类列表查找。
  const categoryLabel = useMemo(() => {
    const id = meta?.categoryId;
    const fromList = id ? categories?.find((item) => item.id === id) : undefined;
    return (
      meta?.categoryName ||
      fromList?.displayName ||
      fromList?.name ||
      ""
    );
  }, [categories, meta?.categoryId, meta?.categoryName]);

  const tags = meta?.tags ?? [];
  // 用于判断 OP / ME 徽章与 Boost 归属的用户名小写形式。
  const opUsernameLower = (op?.username || meta?.opUsername || "").trim().toLowerCase();
  const currentUsernameLower = (currentUser?.username || "").trim().toLowerCase();

  // 可使用的表情回应列表：优先话题声明的 valid_reactions，否则回退站内可用列表。
  const pickableReactions = useMemo(() => {
    const source =
      meta?.validReactions && meta.validReactions.length > 0
        ? meta.validReactions
        : enabledReactions;
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of source) {
      const clean = String(raw || "").trim().replace(/^:|:$/g, "");
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(clean);
    }
    return result.length > 0 ? result : [...DEFAULT_ENABLED_REACTIONS];
  }, [enabledReactions, meta?.validReactions]);

  // 自定义表情名称（小写）到图片地址的映射，供回应图标与 Boost 渲染使用。
  const customEmojiUrlMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of customEmojis) {
      map[item.name.toLowerCase()] = item.url;
    }
    return map;
  }, [customEmojis]);

  // 评论总数（总帖数减主楼），用于评论区标题与底部回复按钮计数。
  const totalReplyCount = Math.max(0, (meta?.postsCount ?? 1) - 1);
  // Boost 草稿的可见长度与表情数量统计，用于输入提示与提交按钮禁用。
  const boostStats = computeBoostStats(boostDraft);

  /**
   * 递归渲染单个楼层（主楼或回复树节点）：
   * 包括作者栏、正文、投票、表情回应、点赞、Boost 气泡/输入框、回复框、子回复与折叠加载按钮。
   */
  const renderPostNode = (
    node: EnhancedReplyNode,
    depth: number,
    isOp = false
  ): React.ReactNode => {
    const post = node.post;
    const postNumber = post.postNumber;
    // 当前楼层的删除/归属/身份状态。
    const deleted = isEnhancedPostDeleted(post);
    const isOwnPost = isPostOwnedByCurrentUser(post, currentUser);
    const isMe = Boolean(
      isAuthorized &&
        currentUser?.username &&
        post.username &&
        currentUser.username.toLowerCase() === post.username.toLowerCase()
    );
    const isTopicOp = Boolean(
      postNumber !== 1 &&
        opUsernameLower &&
        post.username &&
        post.username.toLowerCase() === opUsernameLower
    );
    // 服务端声明但尚未加载的直接子回复数量，用于「展示更多回复」按钮。
    const remaining = Math.max(
      0,
      (node.directReplyCount || 0) - node.children.length
    );
    const time = formatEnhancedTime(post.createdAt);
    // 是否被限制表情回应、当前点赞状态与实际展示计数。
    const reactionBlocked = isPostReactionBlocked({
      post,
      currentUser,
      topicArchived: false,
    });
    const likeActed = enhancedLikeActed(post);
    const likeCount = enhancedLikeDisplayCount(post);
    // 按数量降序排列已有表情回应，数量相同按 ID 稳定排序。
    const sortedReactions = [...post.reactions]
      .filter((item) => item && item.id && Number(item.count) > 0)
      .sort(
        (a, b) => Number(b.count) - Number(a.count) || a.id.localeCompare(b.id)
      );
    const boosterNames = post.boosts ?? [];
    // 当前用户是否已在此楼层发过 Boost（决定是否还能再次发送）。
    const hasMyBoost = Boolean(
      currentUsernameLower &&
        boosterNames.some(
          (boost) => boost.username && boost.username.toLowerCase() === currentUsernameLower
        )
    );
    const canBoost = isAuthorized
      ? canShowPostBoostAction({
          isAuthorized,
          isOwnPost,
          isDeletedTombstone: deleted,
          isSmallAction: post.isSmallAction,
          topicArchived: false,
          canBoost: post.canBoost,
          hasMyBoost,
        })
      : Boolean(
          !deleted &&
            !post.isSmallAction &&
            post.canBoost === true
        );
    const canDeletePost =
      !deleted &&
      postNumber !== 1 &&
      isAuthorized &&
      (isOwnPost || post.canDelete === true);
    // 当前楼层的回复/Boost 面板是否展开，以及可渲染的投票列表。
    const replyDraft = replyDrafts[postNumber] ?? "";
    const replyComposerOpen = replyTargetPostNumber === postNumber && !deleted;
    const boostComposerOpen = boostTargetPostNumber === postNumber && !deleted;
    const renderablePolls = deleted
      ? []
      : (post.polls ?? []).filter((poll) => isEnhancedPollRenderable(poll));
    // 当前楼层的表情选择面板是否展开，以及是否处于跳楼高亮状态。
    const reactionPickerOpen =
      reactionPickerPostNumber === postNumber &&
      isAuthorized &&
      !reactionBlocked &&
      pickableReactions.length > 0;
    const postFlash = flashingFloor === postNumber;

    return (
      <article
        key={`enhanced-floor-${postNumber}`}
        data-enhanced-floor={postNumber}
        data-enhanced-post-id={post.id}
        data-enhanced-remaining={remaining > 0 ? postNumber : undefined}
        className={`lindo-enhanced-post ${isOp ? "lindo-enhanced-op" : ""} ${
          postFlash ? "lindo-enhanced-flash" : ""
        } ${isOp ? "pb-2 pt-1" : "py-3"}`}
      >
        {/* 作者信息行：头像、用户名、等级、OP/ME 标记、时间与楼层号 */}
        <div
          className={`flex items-center gap-2 flex-wrap ${
            isOp ? "mb-1" : "mb-0.5"
          }`}
          data-enhanced-floor-head="true"
        >
          {post.username ? (
            <button
              type="button"
              onClick={() => onInspectUser(post.username)}
              className="group flex min-w-0 max-w-full items-center gap-2 text-left"
              title={`查看 @${post.username} 的个人资料`}
            >
              <AvatarWithFlair
                username={post.username}
                avatarTemplate={post.avatarTemplate}
                animatedAvatar={post.animatedAvatar}
                primaryGroupName={post.primaryGroupName}
                flair={post.flair}
                sizePx={isOp ? 32 : 26}
              />
              <span
                className="truncate text-[13px] font-semibold group-hover:underline"
                style={{ color: "var(--ink-primary)" }}
              >
                {post.displayName || post.username}
              </span>
              <span
                className="truncate text-[11.5px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                @{post.username}
              </span>
            </button>
          ) : (
            <span className="text-[13px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
              已删除用户
            </span>
          )}
          {post.trustLevel != null && (
            <span
              className="rounded px-1.5 py-[1px] text-[10.5px] font-medium"
              style={{
                backgroundColor: "var(--tonal-pill)",
                color: "var(--ink-secondary)",
              }}
            >
              Lv.{post.trustLevel}
            </span>
          )}
          {isTopicOp && (
            <span
              className="rounded px-1.5 py-[1px] text-[10.5px] font-semibold"
              style={{
                backgroundColor: "var(--active-chip-bg)",
                color: "var(--active-chip-text)",
              }}
            >
              OP
            </span>
          )}
          {isMe && (
            <span
              className="rounded px-1.5 py-[1px] text-[10.5px] font-semibold"
              style={{
                backgroundColor: "var(--solved-bg)",
                color: "var(--solved-fg)",
              }}
            >
              ME
            </span>
          )}
          {time && (
            <span
              className="text-[11.5px]"
              style={{ color: "var(--ink-tertiary)" }}
              title={post.createdAt}
            >
              · {time}
            </span>
          )}
          <span
            className="ml-auto shrink-0 pl-2 text-[11.5px] tabular-nums"
            style={{ color: "var(--ink-tertiary)" }}
          >
            #{postNumber}
          </span>
        </div>

        {/* 正文或已删除占位 */}
        {deleted ? (
          <p className="lindo-cooked my-1 text-[13px]" style={{ color: "var(--ink-secondary)" }}>
            （帖子已被作者删除）
          </p>
        ) : (
          <EnhancedCookedBody
            rawHtml={post.cookedHtml || ""}
            topicId={topicId}
            postNumber={postNumber}
            scrollRootRef={scrollRef}
            onOpenImageLightbox={onOpenImageLightbox}
            onInspectUser={onInspectUser}
            onOpenInAppUrl={onOpenInAppUrl}
            onOpenTopic={handleSelectTopicFromBody}
            onJumpToFloor={jumpToFloor}
            onToast={showToast}
          />
        )}

        {/* 楼层投票 */}
        {renderablePolls.map((poll) => (
          <EnhancedPollCard
            key={`${post.id}:${poll.name}`}
            poll={poll}
            postId={post.id}
            postNumber={postNumber}
            topicId={topicId}
            isAuthorized={isAuthorized}
            onRequestGuestLogin={onRequestGuestLogin}
            onUpdated={handlePollUpdated}
          />
        ))}

        {/* 互动区：表情回应、点赞、回复、Boost、删除与对应展开面板 */}
        {!deleted && (
          <div
            className="mt-2"
            onMouseEnter={cancelReactionClose}
            onMouseLeave={scheduleReactionClose}
          >
            {/* 已有点赞/表情回应徽章 */}
            {sortedReactions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {sortedReactions.map((reaction) => {
                  const mine = post.currentUserReaction === reaction.id;
                  const busy = busyKeys.has(`reaction:${post.id}:${reaction.id}`);
                  return (
                    <button
                      key={reaction.id}
                      type="button"
                      data-enhanced-reaction={reaction.id}
                      aria-pressed={mine}
                      aria-label={reactionAriaLabel(reaction.id, reaction.count)}
                      title={`:${reaction.id}: ${reaction.count}`}
                      disabled={Boolean(isAuthorized && (reactionBlocked || busy))}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleReaction(postNumber, reaction.id);
                      }}
                      className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11.5px] leading-none transition-opacity disabled:cursor-default disabled:opacity-55"
                      style={
                        mine
                          ? {
                              backgroundColor: "var(--active-chip-bg)",
                              color: "var(--active-chip-text)",
                              boxShadow:
                                "inset 0 0 0 1px color-mix(in srgb, var(--brand-gold) 45%, transparent)",
                            }
                          : {
                              backgroundColor: "var(--tonal-pill)",
                              color: "var(--ink-secondary)",
                            }
                      }
                    >
                      <ReactionImage
                        id={reaction.id}
                        customEmojiUrlMap={customEmojiUrlMap}
                      />
                      <span className="tabular-nums">{reaction.count}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {!isOp && (
              <div
                className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11.5px]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <button
                  type="button"
                  data-enhanced-like={postNumber}
                  aria-label={likeActed ? "取消点赞" : "点赞"}
                  aria-pressed={likeActed}
                  disabled={Boolean(
                    isAuthorized && (reactionBlocked || busyKeys.has(`like:${post.id}`))
                  )}
                  title="点赞"
                  onMouseEnter={() => {
                    if (isAuthorized && !reactionBlocked) {
                      openReactionPicker(postNumber);
                    }
                  }}
                  onClick={() => void handleToggleLike(postNumber)}
                  className="lindo-interactive inline-flex items-center gap-1 rounded-md px-1 py-0.5 disabled:cursor-default disabled:opacity-45"
                  style={
                    likeActed
                      ? { color: "var(--brand-gold)" }
                      : { color: "var(--ink-secondary)" }
                  }
                >
                  {post.currentUserReaction ? (
                    <ReactionImage
                      id={post.currentUserReaction}
                      customEmojiUrlMap={customEmojiUrlMap}
                    />
                  ) : likeActed ? (
                    <LinDoIcons.HeartFilled size={14} />
                  ) : (
                    <LinDoIcons.Heart size={14} />
                  )}
                  <span className="tabular-nums">{likeCount}</span>
                </button>
                <button
                  type="button"
                  data-enhanced-reaction-trigger={postNumber}
                  aria-label="添加表情回应"
                  title="选择表情回应"
                  disabled={Boolean(isAuthorized && reactionBlocked)}
                  onMouseEnter={() => {
                    if (isAuthorized && !reactionBlocked) {
                      openReactionPicker(postNumber);
                    }
                  }}
                  onClick={() => {
                    if (!isAuthorized) {
                      promptGuest(
                        "登录后添加表情回应",
                        "登录 LINUX DO 账号后即可为楼层点赞或添加表情回应"
                      );
                      return;
                    }
                    if (reactionBlocked) return;
                    setReactionPickerPostNumber((prev) =>
                      prev === postNumber ? null : postNumber
                    );
                  }}
                  className="lindo-interactive inline-flex items-center gap-1 rounded-md px-1 py-0.5 disabled:cursor-default disabled:opacity-45"
                >
                  <LinDoIcons.Smile size={14} />
                </button>
                <button
                  type="button"
                  aria-label="回复"
                  title="回复"
                  onClick={() => handleOpenReply(postNumber)}
                  className="lindo-interactive inline-flex items-center gap-1 rounded-md px-1 py-0.5"
                >
                  <LinDoIcons.Reply size={14} />
                  <span>回复</span>
                </button>
                {!isOwnPost && !post.isSmallAction && (
                  <button
                    type="button"
                    aria-label="小火箭短评"
                    title="Boost"
                    disabled={Boolean(
                      isAuthorized && (!canBoost || busyKeys.has(`boost:${post.id}`))
                    )}
                    onClick={() => handleOpenBoost(postNumber)}
                    className="lindo-interactive inline-flex items-center gap-1 rounded-md px-1 py-0.5 disabled:cursor-default disabled:opacity-35"
                  >
                    <LinDoIcons.BoostRocket size={14} />
                    <span>Boost</span>
                  </button>
                )}
                {canDeletePost && (
                  <button
                    type="button"
                    aria-label="删除帖子"
                    title="删除"
                    disabled={busyKeys.has(`delete:${post.id}`)}
                    onClick={() => void handleDeletePost(post)}
                    className="lindo-interactive inline-flex items-center gap-1 rounded-md px-1 py-0.5 disabled:cursor-default disabled:opacity-40"
                    style={{ color: "var(--error-fg)" }}
                  >
                    <LinDoIcons.Trash size={14} />
                  </button>
                )}
              </div>
            )}

            {/* 行内表情选择面板 */}
            {reactionPickerOpen && (
              <div
                data-enhanced-reaction-panel="true"
                className="mt-1.5 flex max-w-full flex-wrap gap-1 rounded-xl p-1.5"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
                onMouseEnter={cancelReactionClose}
                onMouseLeave={scheduleReactionClose}
              >
                {pickableReactions.map((reactionId) => {
                  const count =
                    post.reactions.find((item) => item.id === reactionId)?.count ?? 0;
                  const mine = post.currentUserReaction === reactionId;
                  const busy = busyKeys.has(`reaction:${post.id}:${reactionId}`);
                  return (
                    <button
                      key={reactionId}
                      type="button"
                      data-enhanced-reaction-option={reactionId}
                      aria-pressed={mine}
                      aria-label={reactionAriaLabel(reactionId, count || undefined)}
                      title={`:${reactionId}:${count ? ` ${count}` : ""}`}
                      disabled={busy}
                      onClick={() => void handleToggleReaction(postNumber, reactionId)}
                      className="lindo-interactive inline-flex items-center gap-1 rounded-full px-1.5 py-1 text-[11px] disabled:cursor-default disabled:opacity-45"
                      style={
                        mine
                          ? {
                              backgroundColor: "var(--active-chip-bg)",
                              color: "var(--active-chip-text)",
                              boxShadow:
                                "inset 0 0 0 1px color-mix(in srgb, var(--brand-gold) 46%, transparent)",
                            }
                          : { color: "var(--ink-secondary)" }
                      }
                    >
                      <ReactionImage
                        id={reactionId}
                        customEmojiUrlMap={customEmojiUrlMap}
                        className="h-[18px] w-[18px]"
                      />
                      {count > 0 && <span className="tabular-nums">{count}</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 楼层上的 Boost 短语气泡 */}
            {post.boosts && post.boosts.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {post.boosts.map((boost) => {
                  const canDeleteBoost = Boolean(
                    boost.canDelete ||
                      (isAuthorized &&
                        currentUsernameLower &&
                        boost.username &&
                        boost.username.toLowerCase() === currentUsernameLower)
                  );
                  const boostHtml = prepareCookedHtmlCached(boost.cooked || "", {
                    stripPolls: true,
                    currentTopicId: topicId,
                  });
                  return (
                    <span
                      key={boost.id}
                      className="lindo-enhanced-boost-bubble inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pl-1 pr-1.5 text-[12px]"
                      data-enhanced-boost={boost.id}
                      style={{
                        backgroundColor: "var(--tonal-pill)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      {boost.username && (
                        <button
                          type="button"
                          onClick={() => onInspectUser(boost.username)}
                          title={
                            boost.displayName
                              ? `${boost.displayName} (@${boost.username})`
                              : `@${boost.username}`
                          }
                          className="shrink-0 rounded-full"
                        >
                          <AvatarWithFlair
                            username={boost.username}
                            avatarTemplate={boost.avatarTemplate}
                            sizePx={18}
                          />
                        </button>
                      )}
                      <span
                        className="lindo-cooked lindo-enhanced-boost-html min-w-0"
                        style={{ color: "var(--ink-primary)" }}
                        dangerouslySetInnerHTML={{ __html: boostHtml }}
                      />
                      {canDeleteBoost && (
                        <button
                          type="button"
                          aria-label="删除此 Boost"
                          title="删除此 Boost"
                          disabled={busyKeys.has(`boost-delete:${boost.id}`)}
                          onClick={() =>
                            void handleDeleteBoost(postNumber, boost)
                          }
                          className="shrink-0 rounded-full px-1 leading-none disabled:opacity-40"
                          style={{ color: "var(--error-fg)" }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}

            {/* Boost 编辑框：快捷表情/短语、自定义表情与发送 */}
            {boostComposerOpen && (
              <div
                className="mt-2 rounded-xl p-2"
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-enhanced-boost-input={postNumber}
                    value={boostDraft}
                    maxLength={50}
                    disabled={busyKeys.has(`boost:${post.id}`)}
                    onChange={(e) => handleBoostDraftChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if (boostStats.canSubmit) void handleBoostSubmit(postNumber);
                      }
                    }}
                    placeholder={`Boost ${post.username || "佬友"}…（最多16字符）`}
                    aria-label={`给 @${post.username || "佬友"} 发送 Boost`}
                    className="min-w-0 flex-1 rounded-lg px-2 py-1.5 text-[12.5px] outline-none"
                    style={{
                      backgroundColor: "var(--canvas)",
                      border: "0.5px solid var(--hairline)",
                      color: "var(--ink-primary)",
                    }}
                  />
                  {boostDraft && (
                    <span
                      className="shrink-0 text-[11px] tabular-nums"
                      style={{
                        color:
                          boostStats.exceedsLength || boostStats.exceedsEmojiLimit
                            ? "var(--error-fg)"
                            : "var(--ink-tertiary)",
                      }}
                    >
                      {boostStats.visibleLength}/{boostStats.maxVisibleLength}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label="Boost 表情"
                    title="表情"
                    disabled={!boostStats.canAddEmoji}
                    onClick={() => setBoostEmojiOpen((open) => !open)}
                    className="lindo-interactive inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
                    style={{ backgroundColor: "var(--tonal-pill)", color: "var(--ink-secondary)" }}
                  >
                    <LinDoIcons.Smile size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="发送 Boost"
                    title="发送"
                    disabled={
                      !boostStats.canSubmit || busyKeys.has(`boost:${post.id}`)
                    }
                    onClick={() => void handleBoostSubmit(postNumber)}
                    className="lindo-interactive inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
                    style={{
                      backgroundColor: "var(--solved-bg)",
                      color: "var(--solved-fg)",
                    }}
                  >
                    <LinDoIcons.Check size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="取消 Boost"
                    title="取消"
                    onClick={() => {
                      setBoostTargetPostNumber(null);
                      setBoostDraft("");
                      setBoostEmojiOpen(false);
                    }}
                    className="lindo-interactive inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                    style={{
                      backgroundColor: "var(--error-bg)",
                      color: "var(--error-fg)",
                    }}
                  >
                    <LinDoIcons.Close size={13} />
                  </button>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {BOOST_QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      disabled={!boostStats.canAddEmoji}
                      onClick={() => appendBoostEmoji(emoji)}
                      className="lindo-interactive rounded-md px-1.5 py-0.5 text-[14px] leading-none disabled:opacity-35"
                      style={{ backgroundColor: "var(--tonal-pill)" }}
                    >
                      {emoji}
                    </button>
                  ))}
                  {BOOST_QUICK_PHRASES.map((phrase) => (
                    <button
                      key={phrase}
                      type="button"
                      onClick={() => setBoostDraft(phrase)}
                      className="lindo-interactive rounded-full px-2 py-0.5 text-[11px]"
                      style={{
                        backgroundColor: "var(--tonal-pill)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {phrase}
                    </button>
                  ))}
                </div>
                {boostEmojiOpen && (
                  <div
                    className="mt-1.5 rounded-xl p-2"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <SiteEmojiPicker
                      items={customEmojis}
                      onSelect={appendBoostCustomEmoji}
                      disabled={!boostStats.canAddEmoji}
                    />
                  </div>
                )}
              </div>
            )}

            {/* 行内回复框：模板、表情、附件上传与发送 */}
            {replyComposerOpen && (
              <div
                className="mt-2.5 rounded-xl p-2.5"
                data-enhanced-reply-composer={postNumber}
                style={{
                  backgroundColor: "var(--subtle-surface)",
                  border: "0.5px solid var(--hairline)",
                }}
              >
                <textarea
                  ref={replyTextareaRef}
                  autoFocus
                  rows={3}
                  value={replyDraft}
                  onChange={(e) => {
                    if (e.target.value && !replyTypingStartRef.current) {
                      replyTypingStartRef.current = Date.now();
                    }
                    commitReplyDraft(postNumber, e.target.value);
                  }}
                  onPaste={(e) => handleReplyPaste(e, postNumber)}
                  placeholder={`回复 @${post.username || "佬友"} …`}
                  aria-label={`回复 @${post.username || "佬友"}`}
                  className="w-full resize-y rounded-lg px-2.5 py-2 text-[13px] leading-relaxed outline-none"
                  style={{
                    backgroundColor: "var(--canvas)",
                    border: "0.5px solid var(--hairline)",
                    color: "var(--ink-primary)",
                  }}
                />
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <div className="relative">
                    <button
                      type="button"
                      data-enhanced-insert-trigger="true"
                      aria-label="插入模板"
                      aria-expanded={replyInsertMenuOpen}
                      title="插入模板"
                      onClick={() => setReplyInsertMenuOpen((open) => !open)}
                      className="lindo-interactive inline-flex h-7 w-7 items-center justify-center rounded-full"
                      style={{
                        backgroundColor: "var(--tonal-pill)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <LinDoIcons.Code size={14} />
                    </button>
                    {replyInsertMenuOpen && (
                      <div
                        data-enhanced-insert-menu="true"
                        className="absolute bottom-full left-0 z-30 mb-1 min-w-[156px] rounded-xl p-1 shadow-xl"
                        style={{
                          backgroundColor: "var(--card-surface)",
                          border: "0.5px solid var(--hairline)",
                        }}
                      >
                        <button
                          type="button"
                          className="lindo-interactive flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                          style={{ color: "var(--ink-primary)" }}
                          onClick={() => {
                            insertReplyText(
                              '[details="总结"]\n此文本将被隐藏\n[/details]'
                            );
                            setReplyInsertMenuOpen(false);
                          }}
                        >
                          隐藏详细信息
                        </button>
                        <button
                          type="button"
                          className="lindo-interactive flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                          style={{ color: "var(--ink-primary)" }}
                          onClick={() => {
                            insertReplyText(
                              "[spoiler]此文本将被模糊处理[/spoiler]"
                            );
                            setReplyInsertMenuOpen(false);
                          }}
                        >
                          模糊剧透
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    data-enhanced-reply-emoji-trigger="true"
                    aria-label="插入表情"
                    title="表情"
                    onClick={() => setReplyEmojiOpen((open) => !open)}
                    className="lindo-interactive inline-flex h-7 w-7 items-center justify-center rounded-full"
                    style={{
                      backgroundColor: "var(--tonal-pill)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <LinDoIcons.Smile size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="上传图片或附件"
                    title="上传图片或附件"
                    disabled={replyUploadingCount > 0 || replySending}
                    onClick={() => replyFileInputRef.current?.click()}
                    className="lindo-interactive inline-flex h-7 w-7 items-center justify-center rounded-full disabled:opacity-40"
                    style={{
                      backgroundColor: "var(--tonal-pill)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <LinDoIcons.Image size={14} />
                  </button>
                  <input
                    ref={replyFileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? []);
                      e.target.value = "";
                      if (!picked.length) return;
                      void Promise.all(
                        picked.map((file, index) => fileToPreparedUpload(file, index))
                      )
                        .then((prepared) => uploadReplyFiles(postNumber, prepared))
                        .catch((err) => {
                          showToast(
                            extractTauriErrorMessage(err, "读取上传文件失败"),
                            "error"
                          );
                        });
                    }}
                  />
                  {replyUploadingCount > 0 && (
                    <span
                      role="status"
                      className="text-[11.5px]"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      上传中…
                    </span>
                  )}
                  <span className="ml-auto" />
                  <button
                    type="button"
                    onClick={() => {
                      setReplyTargetPostNumber(null);
                      setReplyEmojiOpen(false);
                      setReplyInsertMenuOpen(false);
                    }}
                    className="lindo-interactive rounded-lg px-2.5 py-1 text-[12px]"
                    style={{
                      backgroundColor: "var(--tonal-pill)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-enhanced-send-reply={postNumber}
                    disabled={
                      !replyDraft.trim() ||
                      replySending ||
                      replyUploadingCount > 0 ||
                      hasUnfinishedUploadPlaceholder(replyDraft)
                    }
                    onClick={() => void sendReply(postNumber)}
                    className="lindo-interactive inline-flex items-center gap-1 rounded-lg px-3 py-1 text-[12px] font-semibold disabled:cursor-default disabled:opacity-45"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    <LinDoIcons.Send size={13} />
                    <span>{replySending ? "发送中…" : "发送"}</span>
                  </button>
                </div>
                {replyEmojiOpen && (
                  <div
                    data-enhanced-reply-emoji-picker="true"
                    className="mt-1.5 rounded-xl p-2"
                    style={{
                      backgroundColor: "var(--card-surface)",
                      border: "0.5px solid var(--hairline)",
                    }}
                  >
                    <div className="mb-1.5 flex flex-wrap gap-1">
                      {REPLY_QUICK_EMOJIS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => insertReplyText(emoji)}
                          className="lindo-interactive rounded-md px-1.5 py-0.5 text-[14px] leading-none"
                          style={{ backgroundColor: "var(--tonal-pill)" }}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                    <SiteEmojiPicker
                      items={customEmojis}
                      onSelect={(item) => insertReplyText(`:${item.name}: `)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 递归渲染下级回复；层级较深时使用更紧凑的缩进样式 */}
        {node.children.length > 0 && (
          <div
            className={
              depth >= 3
                ? "lindo-enhanced-children lindo-enhanced-children-deep"
                : "lindo-enhanced-children"
            }
          >
            {node.children.map((child) => renderPostNode(child, depth + 1, false))}
          </div>
        )}

        {/* 服务端还有未加载的直接回复时，提供加载按钮 */}
        {remaining > 0 && !deleted && (
          <div className="mt-1.5 pl-0.5">
            {loadingChildren.has(postNumber) ? (
              <span
                role="status"
                className="text-[11.5px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                加载楼中楼中…
              </span>
            ) : (
              <button
                type="button"
                data-enhanced-load-more={postNumber}
                onClick={() => void loadAllChildren(postNumber, false)}
                className="lindo-interactive text-[12px] font-medium hover:underline"
                style={{ color: "var(--brand-gold)" }}
              >
                展示更多回复（还剩 {remaining} 条） ↓
              </button>
            )}
          </div>
        )}
      </article>
    );
  };

  // 主楼底部操作栏与标题区所需派生状态。
  const opPostDeleted = op ? isEnhancedPostDeleted(op) : true;
  const opReactionBlocked = op
    ? isPostReactionBlocked({ post: op, currentUser, topicArchived: false })
    : true;
  const opHasMyBoost = Boolean(
    currentUsernameLower &&
      op?.boosts?.some(
        (boost) => boost.username && boost.username.toLowerCase() === currentUsernameLower
      )
  );
  const opLikeActed = enhancedLikeActed(op);
  const opLikeCount = enhancedLikeDisplayCount(op);
  const opOwnedByCurrentUser = op ? isPostOwnedByCurrentUser(op, currentUser) : false;
  const opCanBoost = Boolean(
    op &&
      canShowPostBoostAction({
        isAuthorized: true,
        isOwnPost: opOwnedByCurrentUser,
        isDeletedTombstone: opPostDeleted,
        isSmallAction: op.isSmallAction,
        topicArchived: false,
        canBoost: op.canBoost,
        hasMyBoost: opHasMyBoost,
      })
  );
  const footerReplyCount = totalReplyCount;
  const modalTitle = meta?.title || fallbackTitle || `话题 #${topicId}`;
  const useTailStreamBottom =
    hasLoadedPastSequential || !nestedSupportedRef.current || middleGaps.size > 0;
  const canLoadMoreBottom = useTailStreamBottom
    ? tailGapIds.length > 0
    : hasMoreRoots || tailGapIds.length > 0;

  // 通过 portal 固定挂载到 document.body，避免被首页分栏/变换容器裁剪。
  return createPortal(
    <div
      className="fixed inset-0 z-[48] flex items-center justify-center bg-black/58 p-2.5 sm:p-5"
      data-enhanced-reading-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={surfaceRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-enhanced-reading-dialog="true"
        className="lindo-enhanced-modal relative flex h-[92vh] max-h-[920px] w-[96vw] max-w-[1040px] flex-col overflow-hidden rounded-2xl shadow-2xl outline-none"
        style={{
          backgroundColor: "var(--card-surface)",
          border: "0.5px solid var(--hairline)",
          color: "var(--ink-primary)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* 弹窗头部：标题、分类/标签、楼层统计与关闭按钮 */}
        <header
          className="flex shrink-0 items-start gap-3 px-4 py-3.5 sm:px-5"
          style={{ borderBottom: "0.5px solid var(--hairline)" }}
        >
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="m-0 text-[16.5px] font-bold leading-snug tracking-tight"
              style={{ color: "var(--ink-primary)" }}
            >
              {modalTitle}
            </h2>
            {phase === "loading" && !meta ? (
              <div className="mt-2 flex items-center gap-2">
                <span className="lindo-shimmer h-3 w-20 rounded-full" />
                <span className="lindo-shimmer h-3 w-28 rounded-full" />
              </div>
            ) : (
              <>
                {(categoryLabel || tags.length > 0) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {categoryLabel && (
                      <span
                        className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: "var(--active-chip-bg)",
                          color: "var(--active-chip-text)",
                        }}
                      >
                        {categoryLabel}
                      </span>
                    )}
                    {tags.map((tag) => (
                      <span
                        key={tag}
                        className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[11px]"
                        style={{
                          backgroundColor: "var(--tonal-pill)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
                <div
                  className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <span>{meta?.postsCount ?? 1} 帖</span>
                  {meta?.views ? <span>· {meta.views} 浏览</span> : null}
                  <span>· 楼主 @{op?.username || meta?.opUsername || "?"}</span>
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="关闭增强阅读"
            title="关闭"
            onClick={onClose}
            className="lindo-interactive inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{
              backgroundColor: "var(--tonal-pill)",
              color: "var(--ink-secondary)",
            }}
          >
            <LinDoIcons.Close size={16} />
          </button>
        </header>

        {/* 弹窗主体：可滚动内容区 + 悬浮楼层导航/滑轨 */}
        <div className="relative flex min-h-0 flex-1">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-enhanced-reading-scroll="true"
            className="lindo-enhanced-scroll lindo-scroll min-w-0 flex-1 overflow-y-auto pb-16 pl-4 pr-9 sm:pl-5 sm:pr-10"
          >
            {/* 加载骨架屏 */}
            {phase === "loading" && (
              <div className="py-6" data-enhanced-loading="true" aria-busy="true">
                <div className="flex items-center gap-3">
                  <span className="lindo-shimmer h-9 w-9 shrink-0 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <span className="lindo-shimmer block h-3 w-40 max-w-[48%] rounded-full" />
                    <span className="lindo-shimmer block h-2.5 w-24 rounded-full" />
                  </div>
                </div>
                <div className="mt-4 space-y-2">
                  <span className="lindo-shimmer block h-3 w-full rounded-full" />
                  <span className="lindo-shimmer block h-3 w-[92%] rounded-full" />
                  <span className="lindo-shimmer block h-3 w-[84%] rounded-full" />
                  <span className="lindo-shimmer block h-3 w-[66%] rounded-full" />
                </div>
                <div className="my-5 h-[0.5px]" style={{ backgroundColor: "var(--hairline)" }} />
                <div className="flex items-start gap-3">
                  <span className="lindo-shimmer h-8 w-8 shrink-0 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <span className="lindo-shimmer block h-2.5 w-28 rounded-full" />
                    <span className="lindo-shimmer block h-3 w-[90%] rounded-full" />
                    <span className="lindo-shimmer block h-3 w-[62%] rounded-full" />
                  </div>
                </div>
                <div className="mt-5 text-center text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                  正在加载话题…
                </div>
              </div>
            )}

            {/* 加载失败与重试 */}
            {phase === "error" && (
              <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 px-6 text-center">
                <LinDoIcons.AlertTriangle size={26} style={{ color: "var(--error-fg)" }} />
                <div className="text-[14px] font-medium" style={{ color: "var(--ink-primary)" }}>
                  加载失败
                </div>
                <p className="max-w-[420px] text-[12.5px] leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
                  {errorMessage || "无法加载该话题，请稍后重试"}
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    className="lindo-interactive rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold"
                    style={{
                      backgroundColor: "var(--publish-btn-bg)",
                      color: "var(--publish-btn-fg)",
                    }}
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="lindo-interactive rounded-lg px-3.5 py-1.5 text-[12.5px]"
                    style={{
                      backgroundColor: "var(--tonal-pill)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    关闭
                  </button>
                </div>
              </div>
            )}

            {/* 主楼与评论区 */}
            {phase === "ready" && op && meta && (
              <>
                <section className="lindo-enhanced-topic pt-1" aria-label="主楼">
                  {renderPostNode(
                    { post: op, children: [], directReplyCount: 0 },
                    0,
                    true
                  )}
                </section>

                <div
                  className="mt-1 flex items-center gap-1.5 border-t pt-3 text-[14px] font-semibold"
                  style={{
                    borderColor:
                      "color-mix(in srgb, var(--ink-primary) 12%, transparent)",
                    color: "var(--ink-primary)",
                  }}
                  data-enhanced-comments-header="true"
                >
                  <span aria-hidden="true">💬</span>
                  <span>评论</span>
                  {totalReplyCount > 0 && (
                    <span
                      className="text-[12px] font-normal"
                      style={{ color: "var(--ink-secondary)" }}
                      data-enhanced-comments-count={totalReplyCount}
                    >
                      （{totalReplyCount}）
                    </span>
                  )}
                </div>

                {/* 根评论列表为空时的占位提示 */}
                {roots.length === 0 ? (
                  <div
                    className="py-7 text-center text-[13px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {totalReplyCount > 0 ? "暂未加载到评论" : "暂无评论"}
                  </div>
                ) : (
                  <div className="lindo-enhanced-comments mt-1">
                    {roots.map((node) => {
                      const gapIds = middleGaps.get(node.post.id) ?? [];
                      const gapKey =
                        gapIds.length > 0
                          ? `gap_${topicId}_${gapIds[0]}_${gapIds[gapIds.length - 1]}`
                          : "";
                      return (
                        <React.Fragment key={`enhanced-root-${node.post.postNumber}`}>
                          {gapIds.length > 0 && (
                            <EnhancedMiddleGapLoader
                              key={gapKey}
                              gapCount={gapIds.length}
                              lowerFloor={node.post.postNumber}
                              scrollRootRef={scrollRef}
                              load={(marker, isCurrent) =>
                                loadMiddleGap(
                                  gapIds,
                                  node.post.postNumber,
                                  marker,
                                  isCurrent
                                )
                              }
                            />
                          )}
                          {renderPostNode(node, 0, false)}
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}

                {/* 底部定位中/分页加载状态与「加载更多评论」入口 */}
                <div className="flex flex-col items-center gap-2 py-4 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
                  {locatingFloor != null && (
                    <span role="status">正在定位 #{locatingFloor}…</span>
                  )}
                  {loadingMoreRoots ? (
                    <span role="status">正在加载评论…</span>
                  ) : canLoadMoreBottom ? (
                    <button
                      type="button"
                      onClick={() => void loadMoreBottom()}
                      className="lindo-interactive rounded-full px-3 py-1"
                      style={{
                        backgroundColor: "var(--tonal-pill)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      加载更多评论 ↓
                    </button>
                  ) : (
                    roots.length > 0 && (
                      <span>
                        {middleGaps.size > 0 ? "已到达末楼" : "已加载全部评论"}
                      </span>
                    )
                  )}
                </div>
              </>
            )}
          </div>

          {/* 右侧楼层滑轨：复用首页 ReaderFloorScrubberRail */}
          {phase === "ready" && (
            <ReaderFloorScrubberRail
              lastFloor={highestFloor}
              thumbRef={floorScrubberThumbRef}
              onSelectFloor={jumpToFloor}
              onScrubStart={handleScrubberStart}
            />
          )}
          {/* 右下角「楼层导航」弹层：复用首页 ReaderFloorNavigation */}
          {phase === "ready" && (
            <div className="pointer-events-none absolute bottom-3 right-4 z-20 flex w-[280px] max-w-[calc(100%-2rem)] items-center justify-end">
              <ReaderFloorNavigation
                currentFloor={currentFloor}
                lastFloor={highestFloor}
                resetKey={topicId}
                getCurrentFloor={() => currentFloorRef.current}
                onSelectFloor={jumpToFloor}
              />
            </div>
          )}
        </div>

        {/* 底部固定操作栏：主楼点赞、表情、回复、Boost、收藏与打开原贴 */}
        {phase === "ready" && op && meta && (
          <footer
            className="flex shrink-0 flex-wrap items-center justify-around gap-1 px-3 py-2 sm:px-5"
            style={{
              borderTop: "0.5px solid var(--hairline)",
              backgroundColor: "var(--card-surface)",
            }}
          >
            <button
              type="button"
              data-enhanced-footer="like"
              aria-label="点赞主楼"
              aria-pressed={opLikeActed}
              disabled={Boolean(
                opPostDeleted ||
                  !op.id ||
                  (isAuthorized &&
                    (opReactionBlocked || busyKeys.has(`like:${op.id}`)))
              )}
              title="点赞"
              onMouseEnter={() => {
                if (isAuthorized && !opReactionBlocked && !opPostDeleted) {
                  openReactionPicker(1);
                }
              }}
              onClick={() => void handleToggleLike(1)}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium disabled:cursor-default disabled:opacity-45"
              style={
                opLikeActed
                  ? { color: "var(--brand-gold)" }
                  : { color: "var(--ink-secondary)" }
              }
            >
              {op?.currentUserReaction ? (
                <ReactionImage
                  id={op.currentUserReaction}
                  customEmojiUrlMap={customEmojiUrlMap}
                  className="h-[17px] w-[17px]"
                />
              ) : opLikeActed ? (
                <LinDoIcons.HeartFilled size={17} />
              ) : (
                <LinDoIcons.Heart size={17} />
              )}
              <span className="tabular-nums">{opLikeCount}</span>
            </button>
            <button
              type="button"
              data-enhanced-footer="reaction"
              aria-label="选择主楼表情回应"
              title="表情回应"
              disabled={
                opPostDeleted ||
                (isAuthorized && opReactionBlocked)
              }
              onClick={() => {
                if (!isAuthorized) {
                  promptGuest(
                    "登录后添加表情回应",
                    "登录 LINUX DO 账号后即可为楼层点赞或添加表情回应"
                  );
                  return;
                }
                if (opReactionBlocked) return;
                setReactionPickerPostNumber((prev) => {
                  const next = prev === 1 ? null : 1;
                  if (next === 1) {
                    invalidateJump();
                    window.setTimeout(() => {
                      const target = scrollRef.current?.querySelector<HTMLElement>(
                        '[data-enhanced-floor="1"] [data-enhanced-reaction-panel="true"], [data-enhanced-floor="1"]'
                      );
                      scrollElementIntoView(target);
                    }, 0);
                  }
                  return next;
                });
              }}
              className="lindo-interactive inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 disabled:cursor-default disabled:opacity-45"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.Smile size={17} />
            </button>
            <button
              type="button"
              data-enhanced-footer="reply"
              aria-label="回复主楼"
              title="回复帖子"
              disabled={opPostDeleted}
              onClick={() => handleOpenReply(1)}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium disabled:cursor-default disabled:opacity-45"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.MessageCircle size={17} />
              <span className="tabular-nums">{footerReplyCount}</span>
            </button>
            <button
              type="button"
              data-enhanced-footer="boost"
              aria-label="给楼主发送 Boost"
              title="给楼主发送 Boost"
              disabled={
                opPostDeleted ||
                (isAuthorized && !opCanBoost) ||
                busyKeys.has(`boost:${op?.id || 0}`)
              }
              onClick={() => handleOpenBoost(1)}
              className="lindo-interactive inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 disabled:cursor-default disabled:opacity-35"
              style={{
                color: boostTargetPostNumber === 1 ? "var(--brand-gold)" : "var(--ink-secondary)",
              }}
            >
              <LinDoIcons.BoostRocket size={17} />
            </button>
            <button
              type="button"
              data-enhanced-footer="bookmark"
              aria-label={isBookmarked ? "取消书签" : "加入书签"}
              aria-pressed={isBookmarked}
              title={isBookmarked ? "取消书签" : "加入书签"}
              disabled={busyKeys.has("bookmark:topic")}
              onClick={() => void toggleBookmark()}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium disabled:cursor-default disabled:opacity-45"
              style={
                isBookmarked
                  ? { color: "var(--brand-gold)" }
                  : { color: "var(--ink-secondary)" }
              }
            >
              {isBookmarked ? (
                <LinDoIcons.BookmarkFilled size={17} />
              ) : (
                <LinDoIcons.Bookmark size={17} />
              )}
              <span>{isBookmarked ? "已收藏" : "书签"}</span>
            </button>
            <button
              type="button"
              data-enhanced-footer="open-original"
              aria-label="打开原贴"
              title="打开原贴"
              onClick={() => {
                if (onOpenNativeTopic) {
                  onOpenNativeTopic(topicId, modalTitle, currentFloorRef.current || 1);
                } else {
                  onOpenInAppUrl(`https://linux.do/t/topic/${topicId}`);
                }
              }}
              className="lindo-interactive inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium"
              style={{ color: "var(--ink-secondary)" }}
            >
              <LinDoIcons.ExternalLink size={16} />
              <span>打开原贴</span>
            </button>
          </footer>
        )}

        {/* 轻提示（Toast） */}
        {toast && (
          <div
            key={toast.id}
            className="pointer-events-none absolute inset-x-0 bottom-[58px] z-30 flex justify-center px-4"
          >
            <div
              role={toast.kind === "error" ? "alert" : "status"}
              className="max-w-full truncate rounded-full px-3.5 py-1.5 text-[12px] font-medium shadow-xl"
              style={{
                backgroundColor:
                  toast.kind === "error" ? "var(--error-bg)" : "var(--subtle-surface)",
                border: "0.5px solid var(--hairline)",
                color:
                  toast.kind === "error" ? "var(--error-fg)" : "var(--ink-primary)",
              }}
            >
              {toast.text}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
