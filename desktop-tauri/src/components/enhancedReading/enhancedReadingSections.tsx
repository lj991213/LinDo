// @contract
// Owned state:    local poll selection & middle-gap loader state
// Inputs/Events:  ReactionImage, EnhancedMiddleGapLoader
// Forbidden:      permanent transform/contain on modal root wrapper
// Log tag:        [desktop.enhanced_reading.sections]
// Targeted test:  cd desktop-tauri && npx vitest run src/__tests__/enhancedReading.test.ts

/**
 * 增强阅读弹窗：以弹层形式快速阅读整帖及其楼中楼回复。
 * 主要能力：
 * - 通过 `/n/-` 接口加载嵌套回复树，不支持时降级为标准话题 JSON
 * - 复用首页的楼层导航与右侧楼层滑轨，支持异步定位任意楼层
 * - 楼层可见性统计 + 真实停留时长上报，更新阅读进度
 * - 点赞/表情回应/Boost/投票/回复/上传附件/收藏等互动操作
 */
import React,{ useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { extractTauriErrorMessage } from "../../lib/session/desktopSessionContext";
import { fetchPostByNumber, fetchPostLocationById } from "../../lib/topics/api";
import { copyTextSafely } from "../../lib/clipboard";
import { removePollVote, voteInPoll } from "../../lib/posts/api";
import {
isDirectImageAssetHref,
parseInternalForumLink,
prepareCookedHtml,
prepareCookedHtmlCached,
} from "../../lib/cooked";
import {
canVoteInEnhancedPoll,
enhancedPollBounds,
isEnhancedPollClosed,
type EnhancedReplyNode,
type EnhancedTopicMeta
} from "../../lib/enhancedReading";
import { observeCookedForumImages } from "../../lib/forumMedia";
import type { GuestTarget } from "../../lib/guestAndLinks";
import { observeCookedRichContent } from "../../lib/richDecorators";
import { collectLightboxGalleryForTarget } from "../reader/readerMediaHelpers";
import type {
CategoryMeta,
PostItemModel,
PostPollModel,
TopicDetailModel,
UserProfile,
UserPreferences
} from "../../lib/types";


/** 内置表情回应 ID 到中文无障碍标签的映射。 */
export const REACTION_LABEL_MAP: Record<string, string> = {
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
export const BOOST_QUICK_EMOJIS = ["🚀", "🎉", "👍", "❤️", "🔥", "👏", "😂", "🤣", "😮", "🤗", "✨", "💯"];
export const BOOST_QUICK_PHRASES = ["✋ 俺也一样", "🚀 前排支持", "🎉 感谢分享", "🔥 太强了", "❤️ 学到了", "🫡 瑞思拜"];
/** 回复输入框的快捷表情。 */
export const REPLY_QUICK_EMOJIS = ["😀", "😂", "👍", "❤️", "🎉", "🔥", "🙏", "🤔"];
/** 楼层跳转模式：精确楼层、最近可用楼层、末楼（由共用楼层导航传入）。 */
export type EnhancedFloorJumpMode = "exact" | "nearest" | "last";
/** 楼层滚动到顶部时预留的垂直内边距（像素），避免贴边。 */
export const ENHANCED_FLOOR_TOP_PADDING = 12;

/** 生成表情回应的兜底图片地址（优先自定义表情映射，其次 twemoji CDN）。 */
export function resolveReactionFallbackImg(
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
export function reactionAriaLabel(reactionId: string, count?: number): string {
  const label = REACTION_LABEL_MAP[reactionId] || reactionId;
  return count != null ? `${label} ${count}` : label;
}

/** 渲染单个表情回应图标（图片异步懒加载）。 */
export function ReactionImage({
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
export function sortNodesByPostNumber(nodes: EnhancedReplyNode[]): EnhancedReplyNode[] {
  return [...nodes].sort((a, b) => a.post.postNumber - b.post.postNumber);
}

/** 用话题详情/已读信息补全 `/n/-` 响应中缺失的元信息（标题、分类、楼层数等）。 */
export function supplementMeta(
  meta: EnhancedTopicMeta,
  detail?: TopicDetailModel | null
): EnhancedTopicMeta {
  if (!detail) return meta;
  const detailPostsCount = Math.max(1, Number(detail.postsCount) || 1);
  const detailHighest = Math.max(1, Number(detail.highestPostNumber) || detailPostsCount);
  return {
    ...meta,
    title: meta.title || detail.title || "",
    fancyTitle: meta.fancyTitle || detail.fancyTitle,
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
    hasSummary: Boolean(meta.hasSummary || detail.hasSummary),
    summarizable: Boolean(meta.summarizable || detail.summarizable),
    opUsername: meta.opUsername || detail.opUsername,
    lastReadPostNumber: meta.lastReadPostNumber ?? detail.lastReadPostNumber ?? null,
  };
}

/** 乐观更新表情回应：本地先加减计数、切换当前回应，失败时由上层不提交或刷新修正。 */
export function applyOptimisticReactionToggle(post: PostItemModel, reactionId: string): PostItemModel {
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
export function buildOptimisticPollVote(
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
export const EnhancedPollCard = React.memo(function EnhancedPollCard({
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
export const EnhancedCookedBody = React.memo(function EnhancedCookedBody({
  rawHtml,
  topicId,
  postNumber,
  scrollRootRef,
  onOpenImageLightbox,
  onInspectUser,
  onOpenInAppUrl,
  onOpenTopic,
  onJumpToFloor,
  onJumpToAnchor,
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
  onJumpToAnchor: (target: HTMLElement) => void;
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
      const source = bodyRef.current;
      void fetchPostLocationById(parsed.postId).then((location) => {
        if (!source?.isConnected || bodyRef.current !== source) return;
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
      void copyTextSafely(codeText).then((copied) => {
        if (copied) {
          copyBtn.textContent = "已复制";
          window.setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.textContent = originalLabel;
          }, 1500);
        } else onToast("复制失败，请手动选择代码", "error");
      });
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
        const postScope = target.closest<HTMLElement>("[data-enhanced-floor]");
        const selection = collectLightboxGalleryForTarget(
          target,
          postScope,
          scrollRootRef.current,
          e.altKey
        );
        if (!selection) return;
        onOpenImageLightbox(
          selection.src,
          selection.images.length > 1
            ? { images: selection.images, index: selection.index }
            : undefined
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
        const innerImage =
          anchor.querySelector<HTMLImageElement>("img:not(.emoji):not(.avatar):not(.site-icon)") ||
          anchor
            .closest(".lightbox-wrapper")
            ?.querySelector<HTMLImageElement>("img:not(.emoji):not(.avatar):not(.site-icon)") ||
          null;
        if (innerImage) {
          const postScope = innerImage.closest<HTMLElement>("[data-enhanced-floor]");
          const selection = collectLightboxGalleryForTarget(
            innerImage,
            postScope,
            scrollRootRef.current,
            e.altKey
          );
          if (selection) {
            onOpenImageLightbox(
              selection.src,
              selection.images.length > 1
                ? { images: selection.images, index: selection.index }
                : undefined
            );
            return;
          }
        }
        const src = anchor.getAttribute("href") || "";
        if (src) onOpenImageLightbox(src);
        return;
      }
      if (rawHref.startsWith("#")) {
        let anchorId: string;
        try {
          anchorId = decodeURIComponent(rawHref.slice(1));
        } catch {
          return;
        }
        const floor = Number(/^post_(\d+)$/i.exec(anchorId)?.[1]);
        if (Number.isSafeInteger(floor) && floor > 0) {
          onJumpToFloor(floor);
          return;
        }
        const root = scrollRootRef.current;
        if (anchorId && root) {
          const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
              ? CSS.escape(anchorId)
              : anchorId.replace(/["\\]/g, "\\$&");
          const localTarget = root.querySelector<HTMLElement>(
            `#${escaped}, [name="${escaped}"]`
          );
          if (localTarget) onJumpToAnchor(localTarget);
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
        if (!navigateInternalTarget(href, null)) onOpenInAppUrl(href);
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

export type ReaderTypography = Pick<UserPreferences,
  "readerFontFamily" | "readerFontStep" | "readerWidthMode" | "readerPaperMode"
>;

/** 记录楼层相对视口的位置，在长主楼中也能返回到点击链接前的段落。 */
export interface EnhancedReadingPosition {
  floor: number;
  top?: number;
}

/** 只为当前弹窗保留轻量的返回信息，不持有已卸载话题的 DOM 或整棵回复树。 */
export interface EnhancedReadingSnapshot {
  topicId: number;
  title: string;
  position: EnhancedReadingPosition;
  links: EnhancedReadingPosition[];
  immersive: boolean;
  infoExpanded: boolean;
  replyDrafts: Record<number, string>;
  replyTarget: number | null;
  boostDraft: string;
  boostTarget: number | null;
}

export interface EnhancedReadingHandle {
  capture: () => EnhancedReadingSnapshot;
  followFloorLink: (floor: number) => void;
}

/** 增强阅读弹窗对外暴露的属性和回调集合。 */
export interface EnhancedReadingModalProps extends ReaderTypography {
  readerRef?: React.Ref<EnhancedReadingHandle>;
  restore?: EnhancedReadingSnapshot;
  onBack?: () => void;
  defaultImmersiveReader?: boolean;
  quickSilentBookmark?: boolean;
  onUpdateReaderTypography?: (patch: ReaderTypography) => void;
  isPinned?: boolean;
  onTogglePin?: (meta: EnhancedTopicMeta, op: PostItemModel) => void;
  /** 要阅读的话题 ID。 */
  topicId: number;
  /** 初始定位楼层：null 从头打开，0 表示按未读进度定位，正数表示指定楼层。 */
  initialPostNumber?: number | null;
  /** LD-225：来自统一 Rust floor_store 的上次阅读楼层记忆。 */
  rememberedFloor?: number | null;
  /** LD-225：滚动楼层回写到统一 Rust floor_store。 */
  onViewportFloor?: (topicId: number, floor: number, regular: boolean, explicit?: boolean) => void;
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
export function scrollElementIntoView(el: HTMLElement | null | undefined, block: ScrollLogicalPosition = "center") {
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
export function alignEnhancedFloorElement(
  container: HTMLElement,
  el: HTMLElement,
  behavior: ScrollBehavior = "instant" as ScrollBehavior,
  viewportTop = ENHANCED_FLOOR_TOP_PADDING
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
  const nextTop = Math.max(0, floorTopInContent - viewportTop);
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
export function attachEnhancedJumpSettleWatch(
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
export function EnhancedMiddleGapLoader({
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
