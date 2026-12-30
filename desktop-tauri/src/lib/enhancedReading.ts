/**
 * 增强阅读弹窗的纯数据与逻辑层：
 * - 解析站内嵌套树接口（/n/-）与标准话题 JSON，统一成回复树结构
 * - 提供楼层查找、更新、合并、目标楼层解析等树操作
 * - 校验投票可渲染性/截止时间/投票权限
 * - 统计可见楼层真实停留时长并批量上报阅读进度
 */
import { mapDiscoursePostModel } from "./mappers/discourseMappers";
import type { TimingBatchPayload, TimingSendOutcome } from "./screenTrack";
import type { PostItemModel, PostPollModel } from "./types";

/** 单楼层累计可见停留达到该毫秒数后，才计入一次有效阅读上报。 */
export const ENHANCED_READ_THRESHOLD_MS = 1500;
/** 阅读进度定时刷新的间隔（毫秒）：对齐 Discourse 官方 screen-track.js FLUSH_INTERVAL = 60000ms。 */
export const ENHANCED_READ_FLUSH_INTERVAL_MS = 60_000;
/** 超过 3 分钟无滚动/交互即暂停计时（对齐 Discourse 官方 PAUSE_UNLESS_SCROLLED = 180000ms）。 */
export const ENHANCED_READ_IDLE_PAUSE_MS = 3 * 60 * 1000;
/** 对齐 Discourse 官方 user-presence.js：仅在可见且 60s 内有交互时标记 isPresent=true。 */
const ENHANCED_READ_USER_PRESENCE_MS = 60_000;
/** 单次 tick 挂钟增量封顶，避免休眠唤醒产生大跳变。 */
const MAX_ENHANCED_TICK_DELTA_MS = 5_000;
/** 单个楼层最多累计 6 分钟停留，防止长时间挂机导致异常上报。 */
const MAX_TRACKED_DWELL_PER_POST_MS = 6 * 60 * 1000;
/** 单次失败批次最多重试 2 次后丢弃，不无限重放。 */
const ENHANCED_READ_MAX_RETRIES = 2;

/** 增强阅读弹窗中的嵌套回复节点（对应站内 `/n/-` 树形结构）。 */
export interface EnhancedReplyNode {
  post: PostItemModel;
  children: EnhancedReplyNode[];
  /** 服务端声明的直接回复总数（可能大于当前已加载的 children 数量）。 */
  directReplyCount: number;
}

/** 增强阅读弹窗展示所需的话题元信息。 */
export interface EnhancedTopicMeta {
  title: string;
  fancyTitle?: string;
  categoryId?: number;
  categoryName?: string;
  tags: string[];
  postsCount: number;
  highestPostNumber: number;
  views?: number;
  bookmarked: boolean;
  bookmarkId?: number | null;
  hasSummary?: boolean;
  summarizable?: boolean;
  validReactions: string[];
  opUsername?: string;
  lastReadPostNumber?: number | null;
}

/** `/n/-/{topicId}.json` 嵌套树接口的解析结果。 */
export interface ParsedNestedTopic {
  kind: "nested";
  meta: EnhancedTopicMeta;
  op: PostItemModel | null;
  roots: EnhancedReplyNode[];
  hasMoreRoots: boolean;
  page: number;
}

/** 标准 Discourse 话题 JSON 的降级解析结果（私信等不支持树形结构的话题）。 */
export interface ParsedFlatTopic {
  kind: "flat";
  meta: EnhancedTopicMeta;
  op: PostItemModel | null;
  posts: PostItemModel[];
  streamIds: number[];
}

/** 两种话题响应统一后的解析结果。 */
export type ParsedEnhancedTopic = ParsedNestedTopic | ParsedFlatTopic;

/** 将未知值安全转换为去首尾空白的字符串，非字符串返回空串。 */
function toTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 规范化话题标签列表：兼容字符串或 `{ name }` 对象，并去重。 */
function normalizeTagList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = typeof item === "string" ? item.trim() : toTrimmedString((item as any)?.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** 规范化表情回应 ID 列表：去掉包裹的冒号，按小写去重并保留首个原始写法。 */
function normalizeReactionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = typeof item === "string" ? item.trim().replace(/^:|:$/g, "") : "";
    if (!name) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(name);
  }
  return out;
}

/** 规范化书签 ID：仅接受大于 0 的有限数字，否则返回 null。 */
function normalizeBookmarkId(raw: unknown): number | null {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 将 ISO 时间格式化为弹窗内的相对时间（刚刚/分钟前/小时前/天前），超过 30 天显示日期。 */
export function formatEnhancedTime(iso?: string | null): string {
  if (!iso) return "";
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return "";
  const diff = Math.max(0, Date.now() - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 判断楼层是否已删除或被清空（无可展示正文）。 */
export function isEnhancedPostDeleted(post: PostItemModel): boolean {
  if (post.isDeletedTombstone) return true;
  if (!post.username && !post.cookedHtml) return true;
  return !post.cookedHtml.trim();
}

/** 当前用户是否已对楼层表态（任意表情回应或核心点赞）。 */
export function enhancedLikeActed(post?: PostItemModel | null): boolean {
  if (!post) return false;
  return Boolean(post.currentUserReaction || post.liked);
}

/** 返回点赞按钮应显示的数字：优先当前表情的计数，否则回退核心点赞数。 */
export function enhancedLikeDisplayCount(post?: PostItemModel | null): number {
  if (!post) return 0;
  const current = post.currentUserReaction;
  if (current) {
    const hit = post.reactions.find((item) => item.id === current);
    if (hit) return Number(hit.count) || 0;
  }
  return Number(post.likeCount) || 0;
}

/**
 * 合并同一楼层的两份数据（例如接口刷新/回复更新后）：
 * 当新数据缺少 boosts/canBoost 字段时保留旧值，避免部分回执把已有状态清空。
 */
export function mergeEnhancedPost(
  existing: PostItemModel | undefined,
  next: PostItemModel
): PostItemModel {
  if (!existing) return next;
  const preserveBoosts = next.hasBoostsField === false;
  const preserveCanBoost = next.hasCanBoostField === false;
  return {
    ...next,
    topicId: next.topicId || existing.topicId,
    cookedHtml: next.isDeletedTombstone
      ? next.cookedHtml
      : next.cookedHtml || existing.cookedHtml,
    boosts: preserveBoosts ? existing.boosts : next.boosts,
    canBoost: preserveCanBoost ? existing.canBoost : next.canBoost,
    hasBoostsField: preserveBoosts ? existing.hasBoostsField : next.hasBoostsField,
    hasCanBoostField: preserveCanBoost ? existing.hasCanBoostField : next.hasCanBoostField,
    authorBadges:
      next.authorBadges && next.authorBadges.length > 0
        ? next.authorBadges
        : existing.authorBadges,
    badgesGranted:
      next.badgesGranted && next.badgesGranted.length > 0
        ? next.badgesGranted
        : existing.badgesGranted,
    userSignature: next.userSignature ?? existing.userSignature,
  };
}

/** 递归解析 `/n/-` 子回复数组，直接消费 Rust 类型化 `parse_nested_node` DTO。 */
export function parseEnhancedNestedChildren(
  rawPosts: unknown,
  topicId: number
): EnhancedReplyNode[] {
  if (!Array.isArray(rawPosts)) return [];
  return rawPosts
    .filter((raw) => raw && typeof raw === "object")
    .map((raw: any) => {
      const post = mapDiscoursePostModel(raw, topicId);
      const childRaws = Array.isArray(raw.children) ? raw.children : [];
      const children = parseEnhancedNestedChildren(childRaws, topicId);
      const explicitRaw = raw.directReplyCount ?? raw.direct_reply_count;
      const explicit = Number(explicitRaw);
      const hasExplicit =
        explicitRaw != null &&
        explicitRaw !== "" &&
        Number.isFinite(explicit) &&
        explicit >= 0;
      const fallbackCount = Math.max(children.length, Number(raw.replyCount ?? raw.reply_count) || 0);
      const directReplyCount = hasExplicit
        ? Math.max(explicit, children.length)
        : fallbackCount;
      return { post, children, directReplyCount };
    });
}

/** 从嵌套/标准话题响应中提取统一的增强阅读元信息（标题、分类、标签、楼层数等）。 */
function buildMeta(
  data: any,
  opPost: PostItemModel | null,
  fallbackTitle: string
): EnhancedTopicMeta {
  const m = data?.meta && typeof data.meta === "object" ? data.meta : null;
  const topic = data?.topic && typeof data.topic === "object" ? data.topic : null;
  const rawPostsCount = Number(
    m?.postsCount ?? topic?.posts_count ?? data?.posts_count ?? opPost?.replyCount ?? 1
  );
  const postsCount = Number.isFinite(rawPostsCount) && rawPostsCount > 0 ? rawPostsCount : 1;
  const rawHighest = Number(
    m?.highestPostNumber ?? topic?.highest_post_number ?? data?.highest_post_number ?? postsCount
  );
  const highestPostNumber =
    Number.isFinite(rawHighest) && rawHighest > 0 ? rawHighest : postsCount;
  const rawCategoryId = Number(m?.categoryId ?? topic?.category_id ?? data?.category_id);
  const categoryId =
    Number.isFinite(rawCategoryId) && rawCategoryId > 0 ? rawCategoryId : undefined;
  const rawViews = Number(m?.views ?? data?.views ?? topic?.views);
  const views = Number.isFinite(rawViews) && rawViews > 0 ? rawViews : undefined;
  const opUsername =
    toTrimmedString(opPost?.username) ||
    toTrimmedString(m?.opUsername) ||
    toTrimmedString(data?.details?.created_by?.username) ||
    toTrimmedString(data?.op_post?.username) ||
    undefined;
  const bookmarked = Boolean(
    m?.bookmarked ?? topic?.bookmarked ?? data?.bookmarked ?? opPost?.bookmarked
  );
  const bookmarkId =
    normalizeBookmarkId(m?.bookmarkId) ??
    normalizeBookmarkId(topic?.bookmark_id) ??
    normalizeBookmarkId(data?.bookmark_id) ??
    normalizeBookmarkId(opPost?.bookmarkId);
  const rawLastRead = Number(
    m?.lastReadPostNumber ?? topic?.last_read_post_number ?? data?.last_read_post_number
  );
  const lastReadPostNumber =
    (m?.lastReadPostNumber != null ||
      topic?.last_read_post_number != null ||
      data?.last_read_post_number != null) &&
    Number.isFinite(rawLastRead) &&
    rawLastRead >= 0
      ? rawLastRead
      : null;
  return {
    title:
      toTrimmedString(m?.title) ||
      toTrimmedString(topic?.title) ||
      toTrimmedString(data?.title) ||
      fallbackTitle,
    fancyTitle:
      toTrimmedString(m?.fancyTitle) ||
      toTrimmedString(topic?.fancy_title) ||
      toTrimmedString(data?.fancy_title) ||
      toTrimmedString(data?.fancyTitle) ||
      undefined,
    categoryId,
    categoryName:
      toTrimmedString(m?.categoryName) ||
      toTrimmedString(topic?.category_name) ||
      toTrimmedString(data?.category_name) ||
      undefined,
    tags: normalizeTagList(m?.tags ?? topic?.tags ?? data?.tags),
    postsCount,
    highestPostNumber,
    views,
    bookmarked,
    bookmarkId,
    hasSummary: Boolean(m?.hasSummary ?? topic?.has_summary ?? data?.has_summary ?? data?.hasSummary),
    summarizable: Boolean(m?.summarizable ?? topic?.summarizable ?? data?.summarizable),
    validReactions: normalizeReactionList(
      m?.validReactions ?? topic?.valid_reactions ?? data?.valid_reactions ?? opPost?.reactions?.map((r) => r.id)
    ),
    opUsername,
    lastReadPostNumber,
  };
}

/** 解析增强阅读话题响应：直接消费 Rust `fetch_nested_topic_tree` 类型化 DTO（嵌套树与扁平降级）。 */
export function parseEnhancedTopicPayload(
  data: any,
  topicId: number,
  fallbackTitle = ""
): ParsedEnhancedTopic {
  const isFlatEnvelope = data?.kind === "flat";
  const isNestedEnvelope =
    !isFlatEnvelope &&
    (data?.kind === "nested" ||
      (data?.opPost && typeof data.opPost === "object") ||
      (Array.isArray(data?.roots) && data.roots.length > 0) ||
      Array.isArray(data?.roots) ||
      (data?.op_post && typeof data.op_post === "object"));

  if (isNestedEnvelope) {
    const opSrc = data?.opPost ?? data?.op_post;
    const op = opSrc && typeof opSrc === "object" ? mapDiscoursePostModel(opSrc, topicId) : null;
    const roots = parseEnhancedNestedChildren(data?.roots, topicId);
    const meta = buildMeta(data, op, fallbackTitle);
    const rawPage = Number(data?.page);
    return {
      kind: "nested",
      meta,
      op,
      roots,
      hasMoreRoots: Boolean(data?.hasMoreRoots ?? data?.has_more_roots),
      page: Number.isFinite(rawPage) ? rawPage : 0,
    };
  }

  const rawOp = data?.opPost && typeof data.opPost === "object"
    ? mapDiscoursePostModel(data.opPost, topicId)
    : null;
  const rawPosts: any[] = Array.isArray(data?.posts)
    ? data.posts
    : Array.isArray(data?.post_stream?.posts)
      ? data.post_stream.posts
      : [];
  const parsed = rawPosts
    .filter((raw) => raw && typeof raw === "object")
    .map((raw) => mapDiscoursePostModel(raw, topicId))
    .sort((a, b) => a.postNumber - b.postNumber);
  const op = rawOp ?? parsed.find((post) => post.postNumber === 1) ?? null;
  const posts = parsed.filter((post) => post.postNumber !== 1);
  const streamIds: number[] = Array.isArray(data?.streamIds)
    ? data.streamIds.map((value: unknown) => Number(value)).filter((n: number) => n > 0)
    : Array.isArray(data?.post_stream?.stream)
      ? data.post_stream.stream.map((value: unknown) => Number(value)).filter((n: number) => n > 0)
      : [];
  const meta = buildMeta(data, op, fallbackTitle);
  return { kind: "flat", meta, op, posts, streamIds };
}

/** 深度优先查找指定楼层对应的回复节点，未找到返回 null。 */
export function findEnhancedNode(
  nodes: readonly EnhancedReplyNode[],
  postNumber: number
): EnhancedReplyNode | null {
  for (const node of nodes) {
    if (node.post.postNumber === postNumber) return node;
    if (node.children.length > 0) {
      const hit = findEnhancedNode(node.children, postNumber);
      if (hit) return hit;
    }
  }
  return null;
}

/** 将回复树展开为 `楼层号 -> 节点` 的索引表，便于 O(1) 查找。 */
export function indexEnhancedTree(
  nodes: readonly EnhancedReplyNode[],
  out = new Map<number, EnhancedReplyNode>()
): Map<number, EnhancedReplyNode> {
  for (const node of nodes) {
    out.set(node.post.postNumber, node);
    if (node.children.length > 0) indexEnhancedTree(node.children, out);
  }
  return out;
}

/** 递归统计回复树中的节点总数（包含所有层级）。 */
export function countEnhancedNodes(nodes: readonly EnhancedReplyNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1 + countEnhancedNodes(node.children);
  }
  return total;
}

/**
 * 不可变地更新指定楼层节点：命中时替换节点，未命中时仅在子树实际变化时重建父节点。
 * 无任何变化时返回原数组引用，减少 React 无效重渲染。
 */
export function updateEnhancedNodeInTree(
  nodes: readonly EnhancedReplyNode[],
  postNumber: number,
  updater: (node: EnhancedReplyNode) => EnhancedReplyNode
): EnhancedReplyNode[] {
  let anyChanged = false;
  const next = nodes.map((node) => {
    if (node.post.postNumber === postNumber) {
      anyChanged = true;
      return updater(node);
    }
    if (node.children.length === 0) return node;
    const nextChildren = updateEnhancedNodeInTree(node.children, postNumber, updater);
    if (nextChildren === (node.children as EnhancedReplyNode[])) return node;
    anyChanged = true;
    return { ...node, children: nextChildren };
  });
  return anyChanged ? next : (nodes as EnhancedReplyNode[]);
}

/** 不可变地更新指定楼层节点里的 `post` 对象。 */
export function updateEnhancedPostInTree(
  nodes: readonly EnhancedReplyNode[],
  postNumber: number,
  updater: (post: PostItemModel) => PostItemModel
): EnhancedReplyNode[] {
  return updateEnhancedNodeInTree(nodes, postNumber, (node) => {
    const nextPost = updater(node.post);
    return nextPost === node.post ? node : { ...node, post: nextPost };
  });
}

/** 收集子树中出现过的全部楼层号，用于去重与孤儿节点收敛。 */
export function collectEnhancedTreePostNumbers(
  nodes: readonly EnhancedReplyNode[],
  out = new Set<number>()
): Set<number> {
  for (const node of nodes) {
    out.add(node.post.postNumber);
    if (node.children.length > 0) collectEnhancedTreePostNumbers(node.children, out);
  }
  return out;
}

/** 为指定父楼层挂载完整的子回复列表，同步直接回复计数，并移除已被归位的顶层孤儿副本。 */
export function attachEnhancedChildren(
  nodes: readonly EnhancedReplyNode[],
  parentNumber: number,
  children: EnhancedReplyNode[],
  directReplyCount?: number
): EnhancedReplyNode[] {
  const childNumbers = collectEnhancedTreePostNumbers(children);
  childNumbers.delete(parentNumber);
  const pruned =
    childNumbers.size > 0
      ? nodes.filter((root) => !childNumbers.has(root.post.postNumber))
      : nodes;
  return updateEnhancedNodeInTree(pruned, parentNumber, (node) => ({
    ...node,
    children,
    directReplyCount: Math.max(
      children.length,
      directReplyCount ?? node.directReplyCount
    ),
  }));
}

/** 将新回复按楼层号升序插入目标楼层（主楼 <=1 时作为根评论），保持回复树顺序稳定。 */
export function insertEnhancedReply(
  roots: readonly EnhancedReplyNode[],
  parentNumber: number,
  child: EnhancedReplyNode
): EnhancedReplyNode[] {
  if (parentNumber <= 1) {
    const filtered = roots.filter((node) => node.post.postNumber !== child.post.postNumber);
    return [...filtered, child].sort((a, b) => a.post.postNumber - b.post.postNumber);
  }
  return updateEnhancedNodeInTree(roots, parentNumber, (node) => {
    const filtered = node.children.filter((item) => item.post.postNumber !== child.post.postNumber);
    const nextChildren = [...filtered, child].sort(
      (a, b) => a.post.postNumber - b.post.postNumber
    );
    return {
      ...node,
      children: nextChildren,
      directReplyCount: Math.max(node.directReplyCount + 1, nextChildren.length),
    };
  });
}

/** 递归校验节点子节点按楼层号升序排列，且直接回复数不小于已挂载子回复数。 */
function normalizeEnhancedNodeTree(node: EnhancedReplyNode): EnhancedReplyNode {
  if (node.children.length === 0) return node;
  const children = node.children
    .map(normalizeEnhancedNodeTree)
    .sort((a, b) => a.post.postNumber - b.post.postNumber);
  return {
    ...node,
    children,
    directReplyCount: Math.max(node.directReplyCount, children.length),
  };
}

/**
 * 将一批按楼层流拉取的帖子合并进现有嵌套回复树：
 * - 已存在的楼层原地 merge，绝不产生重复楼层
 * - 若新拉取的帖子正是既有顶层孤儿节点的父楼层，自动将孤儿归位为其子回复
 * - 新帖子之间及与现有树之间按 replyToPostNumber 建立嵌套关系，未找到父楼层的保留在根级
 * - 根级与每层 children 均保持按 postNumber 升序
 */
export function mergeEnhancedPostsIntoTree(
  roots: readonly EnhancedReplyNode[],
  incomingPosts: readonly PostItemModel[]
): EnhancedReplyNode[] {
  const deduped = new Map<number, PostItemModel>();
  for (const post of incomingPosts) {
    if (!post || !Number.isFinite(post.postNumber) || post.postNumber <= 1) continue;
    deduped.set(post.postNumber, mergeEnhancedPost(deduped.get(post.postNumber), post));
  }
  if (deduped.size === 0) return roots as EnhancedReplyNode[];

  const sortedIncoming = Array.from(deduped.values()).sort(
    (a, b) => a.postNumber - b.postNumber
  );
  const existingMap = indexEnhancedTree(roots);
  let nextRoots: EnhancedReplyNode[] = [...roots];
  const freshPosts: PostItemModel[] = [];

  for (const post of sortedIncoming) {
    if (existingMap.has(post.postNumber)) {
      nextRoots = updateEnhancedPostInTree(nextRoots, post.postNumber, (old) =>
        mergeEnhancedPost(old, post)
      );
    } else {
      freshPosts.push(post);
    }
  }
  if (freshPosts.length === 0) return nextRoots;

  const newNodes = new Map<number, EnhancedReplyNode>();
  for (const post of freshPosts) {
    newNodes.set(post.postNumber, {
      post,
      children: [],
      directReplyCount: Math.max(0, Number(post.replyCount) || 0),
    });
  }

  // 检查节点是否已在 candidate 的祖先链中，避免异常 replyTo 数据造成循环引用。
  const createsCycle = (childNum: number, parentNum: number): boolean => {
    let cursor: number | null | undefined = parentNum;
    const visited = new Set<number>([childNum]);
    while (cursor && cursor > 1) {
      if (visited.has(cursor)) return true;
      visited.add(cursor);
      cursor = newNodes.get(cursor)?.post.replyToPostNumber;
    }
    return false;
  };

  // 若先前跳楼时有回复因父楼层未加载而暂放根级，现在父楼层到达后自动归位。
  const adoptedRootNumbers = new Set<number>();
  for (const existingRoot of nextRoots) {
    const parentNum = existingRoot.post.replyToPostNumber;
    if (
      parentNum &&
      parentNum > 1 &&
      parentNum !== existingRoot.post.postNumber &&
      newNodes.has(parentNum) &&
      !createsCycle(existingRoot.post.postNumber, parentNum)
    ) {
      const parentNode = newNodes.get(parentNum)!;
      parentNode.children.push(existingRoot);
      parentNode.directReplyCount = Math.max(
        parentNode.directReplyCount,
        parentNode.children.length
      );
      adoptedRootNumbers.add(existingRoot.post.postNumber);
    }
  }
  if (adoptedRootNumbers.size > 0) {
    nextRoots = nextRoots.filter((node) => !adoptedRootNumbers.has(node.post.postNumber));
  }

  // 在本批次新节点内部建立父子嵌套。
  const attachedInternally = new Set<number>();
  for (const node of newNodes.values()) {
    const parentNum = node.post.replyToPostNumber;
    if (
      parentNum &&
      parentNum > 1 &&
      parentNum !== node.post.postNumber &&
      newNodes.has(parentNum) &&
      !createsCycle(node.post.postNumber, parentNum)
    ) {
      const parentNode = newNodes.get(parentNum)!;
      parentNode.children.push(node);
      parentNode.directReplyCount = Math.max(
        parentNode.directReplyCount,
        parentNode.children.length
      );
      attachedInternally.add(node.post.postNumber);
    }
  }

  // 将本批次的顶层节点挂到现有树的父楼层下，或直接并入根列表。
  const topLevelAdditions: EnhancedReplyNode[] = [];
  for (const node of newNodes.values()) {
    if (attachedInternally.has(node.post.postNumber)) continue;
    const normalized = normalizeEnhancedNodeTree(node);
    const parentNum = normalized.post.replyToPostNumber;
    if (parentNum && parentNum > 1 && findEnhancedNode(nextRoots, parentNum)) {
      nextRoots = updateEnhancedNodeInTree(nextRoots, parentNum, (parentNode) => {
        if (
          parentNode.children.some(
            (child) => child.post.postNumber === normalized.post.postNumber
          )
        ) {
          return parentNode;
        }
        const children = [...parentNode.children, normalized].sort(
          (a, b) => a.post.postNumber - b.post.postNumber
        );
        return {
          ...parentNode,
          children,
          directReplyCount: Math.max(parentNode.directReplyCount, children.length),
        };
      });
    } else {
      topLevelAdditions.push(normalized);
    }
  }

  if (topLevelAdditions.length > 0) {
    nextRoots = [...nextRoots, ...topLevelAdditions].sort(
      (a, b) => a.post.postNumber - b.post.postNumber
    );
  }
  return nextRoots;
}

/** 已覆盖的 post_stream 下标闭区间 `[startIdx, endIdx]`。 */
export type EnhancedStreamRange = readonly [number, number];

/** 合并并归一化已覆盖的 post_stream 下标区间（自动合并重叠与相邻区间）。 */
export function mergeCoveredStreamRanges(
  existing: readonly EnhancedStreamRange[],
  additions: readonly EnhancedStreamRange[]
): Array<[number, number]> {
  const valid: Array<[number, number]> = [];
  for (const range of [...existing, ...additions]) {
    const start = Math.floor(Number(range[0]));
    const end = Math.floor(Number(range[1]));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end < 0) continue;
    valid.push([Math.max(0, start), end]);
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    const current = valid[i];
    const last = merged[merged.length - 1];
    if (current[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], current[1]);
    } else {
      merged.push([current[0], current[1]]);
    }
  }
  return merged;
}

/**
 * 基于完整 `streamIds` 与已覆盖区间，计算所有未加载的中间空洞与尾部剩余楼层：
 * - 落在已覆盖区间内的折叠楼中楼不会误报为中间空洞
 * - 每个中间空洞挂在紧随其后的根楼层 ID 上，便于在 DOM 中原位渲染按需加载器
 * - 位于全部已加载根楼层之后的未加载 ID 归入 `tailGapIds`
 */
export function computeEnhancedStreamGaps(params: {
  streamIds: readonly number[];
  op: PostItemModel | null;
  roots: readonly EnhancedReplyNode[];
  coveredRanges: readonly EnhancedStreamRange[];
  unavailableIds?: ReadonlySet<number>;
}): {
  middleGaps: Map<number, number[]>;
  tailGapIds: number[];
} {
  const { streamIds, op, roots, coveredRanges, unavailableIds } = params;
  const middleGaps = new Map<number, number[]>();
  const tailGapIds: number[] = [];
  if (streamIds.length === 0) return { middleGaps, tailGapIds };

  const streamPos = new Map<number, number>();
  for (let i = 0; i < streamIds.length; i += 1) {
    streamPos.set(streamIds[i], i);
  }

  const loadedIds = new Set<number>();
  if (op?.id) loadedIds.add(op.id);
  const stack: EnhancedReplyNode[] = [...roots];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.post.id) loadedIds.add(node.post.id);
    for (const child of node.children) stack.push(child);
  }

  const rootPositions: Array<{ postId: number; streamIdx: number }> = [];
  for (const root of roots) {
    const streamIdx = streamPos.get(root.post.id);
    if (streamIdx !== undefined) {
      rootPositions.push({ postId: root.post.id, streamIdx });
    }
  }
  rootPositions.sort((a, b) => a.streamIdx - b.streamIdx);

  const normalizedCovered = mergeCoveredStreamRanges(coveredRanges, []);
  const uncoveredIntervals: Array<[number, number]> = [];
  let cursor = 0;
  for (const [start, end] of normalizedCovered) {
    if (start > cursor) {
      uncoveredIntervals.push([cursor, Math.min(start - 1, streamIds.length - 1)]);
    }
    cursor = Math.max(cursor, end + 1);
  }
  if (cursor <= streamIds.length - 1) {
    uncoveredIntervals.push([cursor, streamIds.length - 1]);
  }

  let rPtr = 0;
  for (const [uStart, uEnd] of uncoveredIntervals) {
    for (let idx = uStart; idx <= uEnd; idx += 1) {
      const id = streamIds[idx];
      if (!id || loadedIds.has(id) || unavailableIds?.has(id)) continue;
      while (rPtr < rootPositions.length && rootPositions[rPtr].streamIdx <= idx) {
        rPtr += 1;
      }
      if (rPtr < rootPositions.length) {
        const anchorPostId = rootPositions[rPtr].postId;
        let bucket = middleGaps.get(anchorPostId);
        if (!bucket) {
          bucket = [];
          middleGaps.set(anchorPostId, bucket);
        }
        bucket.push(id);
      } else {
        tailGapIds.push(id);
      }
    }
  }

  return { middleGaps, tailGapIds };
}

/** 将扁平的楼层列表按 `replyToPostNumber` 组装成回复树，找不到父楼层的节点保留为根。 */
export function buildEnhancedTreeFromFlatPosts(
  posts: readonly PostItemModel[]
): EnhancedReplyNode[] {
  const sorted = [...posts].sort((a, b) => a.postNumber - b.postNumber);
  const byNumber = new Map<number, EnhancedReplyNode>();
  for (const post of sorted) {
    byNumber.set(post.postNumber, {
      post,
      children: [],
      directReplyCount: Math.max(0, Number(post.replyCount) || 0),
    });
  }
  const roots: EnhancedReplyNode[] = [];
  for (const node of byNumber.values()) {
    const parentNumber = node.post.replyToPostNumber;
    const parent = parentNumber && parentNumber > 1 ? byNumber.get(parentNumber) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  for (const node of byNumber.values()) {
    node.directReplyCount = Math.max(node.directReplyCount, node.children.length);
  }
  return roots;
}

/** 目标楼层不可见时，解析到下一个可用楼层；没有更后面的楼层则回退到最后一个可用楼层。 */
export function resolveEnhancedTargetFloor(
  targetPostNumber: number,
  availableNumbers: readonly number[]
): number {
  const target = Number(targetPostNumber);
  if (!Number.isFinite(target) || target <= 1) return targetPostNumber;
  const sorted = availableNumbers
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n >= 1)
    .sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.includes(target)) return target;
  return sorted.find((n) => n > target) ?? sorted[sorted.length - 1];
}

/** 判断投票数据结构是否完整且可渲染（仅支持 regular/multiple 且选项有效）。 */
export function isEnhancedPollRenderable(poll?: PostPollModel | null): boolean {
  if (!poll) return false;
  if (poll.type !== "regular" && poll.type !== "multiple") return false;
  if (!Array.isArray(poll.options) || poll.options.length === 0) return false;
  return poll.options.every(
    (option) => option && String(option.id) !== "" && typeof option.html === "string"
  );
}

/** 计算投票允许选择的最少/最多项数，并将上限收敛到实际选项数量。 */
export function enhancedPollBounds(poll: PostPollModel): { min: number; max: number } {
  const optionCount = poll.options.length;
  const minValue = Number(poll.min);
  const maxValue = Number(poll.max);
  const min = Number.isFinite(minValue) && minValue > 0 ? Math.floor(minValue) : 1;
  const max =
    Number.isFinite(maxValue) && maxValue > 0
      ? Math.min(Math.floor(maxValue), optionCount)
      : optionCount;
  return { min, max };
}

/** 判断投票是否已关闭（服务端状态为 closed 或 `close` 截止时间已到）。 */
export function isEnhancedPollClosed(
  poll?: PostPollModel | null,
  nowMs = Date.now()
): boolean {
  if (!poll) return true;
  if (poll.status === "closed") return true;
  const closeMs = poll.close ? Date.parse(poll.close) : NaN;
  return Number.isFinite(closeMs) && closeMs <= nowMs;
}

/** 综合截止时间与服务端 `canVote` 字段，判断当前用户是否还能投票。 */
export function canVoteInEnhancedPoll(
  poll?: PostPollModel | null,
  nowMs = Date.now()
): boolean {
  return Boolean(poll && !isEnhancedPollClosed(poll, nowMs) && poll.canVote !== false);
}

/** 创建阅读进度追踪器时的依赖注入选项（便于测试替换时钟与可见性判断）。 */
export interface EnhancedReadTrackerOptions {
  topicId: number;
  sendBatch: (batch: TimingBatchPayload) => Promise<TimingSendOutcome>;
  onReported?: (topicId: number, floors: number[]) => void;
  thresholdMs?: number;
  flushIntervalMs?: number;
  now?: () => number;
  isDocumentVisible?: () => boolean;
}

/** 弹窗使用的阅读进度追踪器对外接口。 */
export interface EnhancedReadTracker {
  /** 设置某个楼层当前是否至少有 50% 可见。 */
  setVisible(postNumber: number, visible: boolean): void;
  /** 清空全部可见楼层（例如关闭弹窗或重新挂载时）。 */
  clearVisible(): void;
  /** 记录一次真实用户滚动/键鼠交互，刷新 3 分钟空闲停表与 60s 在岗窗口。 */
  markUserActivity(nowMs?: number): void;
  /** 启动定时累计与定时上报。 */
  start(): void;
  /** 停止计时、取消监听，并尽量完成最后一次上报。 */
  stop(): Promise<void>;
  /** 推进一次停留时长结算（默认使用当前时间）。 */
  tick(nowMs?: number): void;
  /** 立即触发一次上报（同一时刻只允许一个请求在途）。 */
  flush(nowMs?: number): Promise<void>;
  /** 返回各楼层当前累计停留毫秒快照（测试/诊断用）。 */
  getDwellSnapshot(): Record<number, number>;
  /** 返回已成功上报过的楼层号列表（测试/诊断用）。 */
  getReportedFloors(): number[];
}

/**
 * 弹窗专用阅读进度追踪器：严格对齐官方 Discourse `screen-track.js`——
 * 仅对可见 ≥50% 的楼层累计真实停留时长，单挂钟计算 `topicTimeMs`（绝不按可见楼层数叠加注水），
 * 窗口隐藏或超过 3 分钟无交互自动暂停计时，每 60 秒批量上报 `/topics/timings`，
 * 遇 403/429/挑战直接丢弃、瞬时失败最多重试 2 次后丢弃。
 */
export function createEnhancedReadTracker(
  opts: EnhancedReadTrackerOptions
): EnhancedReadTracker {
  // 每个楼层累计达到阈值后才上报；刷新间隔至少 1 秒，默认 60s 对齐官方 screen-track.js。
  const thresholdMs = Math.max(0, opts.thresholdMs ?? ENHANCED_READ_THRESHOLD_MS);
  const flushIntervalMs = Math.max(
    1000,
    opts.flushIntervalMs ?? ENHANCED_READ_FLUSH_INTERVAL_MS
  );
  // 注入时钟与页面可见性判断，默认使用真实浏览器环境。
  const now = opts.now ?? (() => Date.now());
  const isDocumentVisible =
    opts.isDocumentVisible ??
    (() => (typeof document === "undefined" ? true : document.visibilityState !== "hidden"));
  // 当前可见楼层集合、累计停留时长、已上报基准、单挂钟 topicTime、最近一次结算与交互时间。
  const visible = new Set<number>();
  const dwell = new Map<number, number>();
  const reported = new Map<number, number>();
  let pendingTopicTimeMs = 0;
  let lastTick = now();
  let lastActivityAtMs = lastTick;
  let consecutiveRetries = 0;
  let blockedUntilMs = 0;
  // 1 秒累计定时器、定时上报定时器、进行中的上报 Promise。
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  // 停止标记与上一次可见性快照，用于避免后台/隐藏期间错误计时。
  let stopped = false;
  let wasVisible = isDocumentVisible();

  const markUserActivity = (nowMs = now()) => {
    lastActivityAtMs = nowMs;
  };

  // 将距上次结算的可见时间累加到所有可见楼层（单楼层封顶 6 分钟），并按单挂钟推进 topicTime。
  const advanceDwell = (nowMs: number) => {
    const rawDelta = Math.max(0, nowMs - lastTick);
    lastTick = nowMs;
    if (rawDelta <= 0 || visible.size === 0) return;
    // 超过 3 分钟无滚动或交互自动停表（对齐 Discourse PAUSE_UNLESS_SCROLLED_MS）
    if (nowMs - lastActivityAtMs > ENHANCED_READ_IDLE_PAUSE_MS) return;
    const delta = Math.min(rawDelta, MAX_ENHANCED_TICK_DELTA_MS);
    let accruedAny = false;
    for (const postNumber of visible) {
      const current = dwell.get(postNumber) ?? 0;
      if (current >= MAX_TRACKED_DWELL_PER_POST_MS) continue;
      const next = Math.min(MAX_TRACKED_DWELL_PER_POST_MS, current + delta);
      if (next > current) {
        dwell.set(postNumber, next);
        accruedAny = true;
      }
    }
    if (accruedAny) {
      pendingTopicTimeMs = Math.min(
        MAX_TRACKED_DWELL_PER_POST_MS,
        pendingTopicTimeMs + delta
      );
    }
  };

  // 每次 tick 先结算上一段可见时间，再更新当前可见性状态。
  const tick = (nowMs = now()) => {
    const nextVisible = isDocumentVisible();
    if (wasVisible) advanceDwell(nowMs);
    else lastTick = nowMs;
    wasVisible = nextVisible;
  };

  // 页面从可见切到隐藏（或反向）时立即结算，避免把不可见时间算进阅读时长。
  const onVisibilityChange = () => {
    const nowMs = now();
    if (wasVisible) advanceDwell(nowMs);
    else lastTick = nowMs;
    wasVisible = isDocumentVisible();
    if (wasVisible) {
      lastActivityAtMs = nowMs;
    }
    lastTick = nowMs;
  };

  const onWindowActivity = () => {
    markUserActivity();
  };

  // 汇总达到阈值的楼层增量，发送 `/topics/timings`；按单挂钟 topicTimeMs 上报，
  // 失败最多重试 2 次后丢弃，被丢弃（drop）时不推进 onReported 回调。
  const runFlush = async (nowMs: number, isTimerFlush = false) => {
    tick(nowMs);
    if (isTimerFlush && nowMs < blockedUntilMs) return;
    const timings: Record<number, number> = {};
    const pendingFloors: Array<{ postNumber: number; incrementMs: number }> = [];
    let maxIncrementMs = 0;
    for (const [postNumber, ms] of dwell.entries()) {
      if (ms < thresholdMs) continue;
      const inc = Math.round(ms - (reported.get(postNumber) ?? 0));
      if (inc <= 0) continue;
      timings[postNumber] = inc;
      pendingFloors.push({ postNumber, incrementMs: inc });
      if (inc > maxIncrementMs) maxIncrementMs = inc;
    }
    if (pendingFloors.length === 0) return;
    // 单挂钟 topicTimeMs：绝不把多个可见楼层的停留时间相加注水
    const topicTimeMs = Math.max(
      100,
      Math.min(
        MAX_TRACKED_DWELL_PER_POST_MS,
        Math.round(Math.max(maxIncrementMs, pendingTopicTimeMs))
      )
    );
    const isPresent =
      isDocumentVisible() && nowMs - lastActivityAtMs < ENHANCED_READ_USER_PRESENCE_MS;
    const outcome = await opts.sendBatch({
      topicId: opts.topicId,
      topicTimeMs,
      timings,
      isPresent,
    }).catch((): TimingSendOutcome => "retryable");
    if (typeof outcome === "object") {
      blockedUntilMs = Math.max(blockedUntilMs, now() + Math.max(5_000, outcome.deferMs));
      consecutiveRetries += 1;
      if (outcome.local && consecutiveRetries <= ENHANCED_READ_MAX_RETRIES) {
        return;
      }
      consecutiveRetries = 0;
      pendingTopicTimeMs = 0;
      for (const item of pendingFloors) {
        reported.set(item.postNumber, (reported.get(item.postNumber) ?? 0) + item.incrementMs);
      }
      return;
    }
    if (outcome === "retryable") {
      consecutiveRetries += 1;
      if (consecutiveRetries <= ENHANCED_READ_MAX_RETRIES) {
        return;
      }
      consecutiveRetries = 0;
      pendingTopicTimeMs = 0;
      for (const item of pendingFloors) {
        reported.set(item.postNumber, (reported.get(item.postNumber) ?? 0) + item.incrementMs);
      }
      return;
    }
    consecutiveRetries = 0;
    pendingTopicTimeMs = 0;
    for (const item of pendingFloors) {
      reported.set(
        item.postNumber,
        (reported.get(item.postNumber) ?? 0) + item.incrementMs
      );
    }
    if (outcome === "ok") {
      opts.onReported?.(
        opts.topicId,
        pendingFloors.map((item) => item.postNumber).sort((a, b) => a - b)
      );
    }
  };

  // 串行化上报：已有请求在途时复用同一个 Promise，防止重复提交相同增量。
  const flush = (nowMs = now(), isTimerFlush = false): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = runFlush(nowMs, isTimerFlush).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  return {
    // 记录/移除当前可见楼层的可见状态。
    setVisible(postNumber: number, isVisible: boolean) {
      if (!Number.isFinite(postNumber) || postNumber <= 0) return;
      if (isVisible) visible.add(postNumber);
      else visible.delete(postNumber);
    },
    clearVisible() {
      visible.clear();
    },
    markUserActivity,
    // 启动累计、可见性监听与定时上报（幂等，重复调用不会创建多个定时器）。
    start() {
      if (tickTimer || flushTimer) return;
      stopped = false;
      lastTick = now();
      lastActivityAtMs = lastTick;
      wasVisible = isDocumentVisible();
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.addEventListener("pointerdown", onWindowActivity, { passive: true });
        window.addEventListener("keydown", onWindowActivity, { passive: true });
        window.addEventListener("wheel", onWindowActivity, { passive: true });
        window.addEventListener("touchstart", onWindowActivity, { passive: true });
      }
      tickTimer = setInterval(() => tick(), 1000);
      flushTimer = setInterval(() => {
        if (!stopped) void flush(now(), true);
      }, flushIntervalMs);
    },
    // 停止全部定时器与监听，等待在途上报结束后再补一次 flush。
    async stop() {
      stopped = true;
      if (tickTimer) clearInterval(tickTimer);
      if (flushTimer) clearInterval(flushTimer);
      tickTimer = null;
      flushTimer = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pointerdown", onWindowActivity);
        window.removeEventListener("keydown", onWindowActivity);
        window.removeEventListener("wheel", onWindowActivity);
        window.removeEventListener("touchstart", onWindowActivity);
      }
      if (inFlight) await inFlight.catch(() => {});
      await flush();
    },
    tick,
    flush: (nowMs = now()) => flush(nowMs, false),
    // 导出当前累计停留时长快照（毫秒，四舍五入）。
    getDwellSnapshot() {
      const out: Record<number, number> = {};
      for (const [postNumber, ms] of dwell.entries()) out[postNumber] = Math.round(ms);
      return out;
    },
    // 导出已成功上报的楼层集合，按楼层号升序返回。
    getReportedFloors() {
      return Array.from(reported.keys()).sort((a, b) => a - b);
    },
  };
}

/**
 * LD-215 + LD-226 hard invariant:
 * In both pure v1 Classic Nested Replies (`flatPostStreamLayout = false`) and Flat Timeline
 * (`flatPostStreamLayout = true`), top-level floors are NEVER removed or hidden from the main
 * post stream after inline reply expansion or async `/posts/{id}/replies.json` hydration.
 * Inline replies under a parent floor act purely as non-destructive previews so the user's
 * active floor (especially the last leaf reply) can never disappear mid-read.
 */
export function shouldHideInlinedChildFloor(_params: {
  post: Pick<PostItemModel, "id" | "postNumber" | "replyToPostNumber" | "replyCount" | "isDeletedTombstone" | "isSmallAction">;
  flatPostStreamLayout: boolean;
  filtered: boolean;
  loadedParentPostByFloor: ReadonlyMap<number, Pick<PostItemModel, "id" | "postNumber">>;
  expandedParentPostIds: ReadonlySet<number>;
  localChildCountByFloor: ReadonlyMap<number, number>;
  renderedInlineReplyIdsByParent: ReadonlyMap<number, ReadonlySet<number>>;
  activeJumpFloors: ReadonlySet<number>;
}): boolean {
  return false;
}
