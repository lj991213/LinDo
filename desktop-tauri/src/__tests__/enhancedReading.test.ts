/**
 * 增强阅读功能回归测试：
 * - 数据层：嵌套/扁平话题解析、回复树操作、投票校验、阅读时长追踪
 * - 集成层：佬友定制开关默认关闭、首页进入弹窗、复用首页楼层导航与滑轨
 * - 交互层：拖动滑轨/滚轮打断异步跳楼后，过期响应不得再把视图拉回
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { App } from "../App";
import { EnhancedReadingModal } from "../components/EnhancedReadingModal";
import {
  clearTopicDetailCache,
  parsePostModel,
  resetNotificationReadState,
  toggleCorePostLike,
} from "../lib/api";
import {
  ENHANCED_READ_THRESHOLD_MS,
  attachEnhancedChildren,
  buildEnhancedTreeFromFlatPosts,
  canVoteInEnhancedPoll,
  computeEnhancedStreamGaps,
  createEnhancedReadTracker,
  enhancedPollBounds,
  isEnhancedPollClosed,
  isEnhancedPollRenderable,
  mergeCoveredStreamRanges,
  mergeEnhancedPost,
  mergeEnhancedPostsIntoTree,
  parseEnhancedNestedChildren,
  parseEnhancedTopicPayload,
  resolveEnhancedTargetFloor,
} from "../lib/enhancedReading";
import type { TimingBatchPayload, TimingSendOutcome } from "../lib/screenTrack";
import type { PostItemModel, PostPollModel } from "../lib/types";

/** 构造带有完整默认字段的楼层模型，测试中只需覆盖关心的字段。 */
function makePost(overrides: Partial<PostItemModel> = {}): PostItemModel {
  return {
    id: 100,
    topicId: 777,
    postNumber: 1,
    username: "jedilus",
    displayName: "Jedilus",
    avatarTemplate: "",
    trustLevel: 3,
    isModerator: false,
    isAdmin: false,
    createdAt: "2026-12-15T10:00:00.000Z",
    cookedHtml: "<p>正文</p>",
    replyCount: 0,
    likeCount: 0,
    liked: false,
    reactions: [],
    boosts: [],
    polls: [],
    bookmarked: false,
    canEdit: false,
    canDelete: false,
    acceptedAnswer: false,
    canAcceptAnswer: false,
    ...overrides,
  };
}

/** 构造 jsdom 中缺失的 DOMRect，用于模拟楼层滑轨等元素的几何尺寸。 */
function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    toJSON: () => ({}),
    ...overrides,
  } as DOMRect;
}

/** 构造 `/n/-` 嵌套树响应：主楼 + 7 条根评论，元信息声明共 12 楼（用于跳转未加载楼层）。 */
function makeEnhancedFloorTopicPayload() {
  return {
    op_post: {
      id: 101,
      topic_id: 777,
      post_number: 1,
      username: "jedilus",
      name: "Jedilus",
      cooked: "<p>主楼增强阅读内容</p>",
      created_at: "2026-12-15T10:00:00.000Z",
    },
    roots: [2, 3, 4, 5, 6, 7, 8].map((postNumber) => ({
      id: 100 + postNumber,
      topic_id: 777,
      post_number: postNumber,
      username: `user${postNumber}`,
      name: `用户${postNumber}`,
      cooked: `<p>第 ${postNumber} 楼内容</p>`,
      reply_to_post_number: 1,
      reply_count: 0,
      created_at: "2026-12-16T10:00:00.000Z",
    })),
    topic: {
      id: 777,
      title: "增强阅读测试话题",
      posts_count: 12,
      highest_post_number: 12,
      category_id: 4,
      category_name: "开发调优",
      tags: ["测试"],
      valid_reactions: ["heart"],
      bookmarked: false,
    },
    has_more_roots: false,
    page: 0,
  };
}

// ==================== 数据层单元测试 ====================
describe("enhancedReading parsing, tree building and poll helpers", () => {
  // 验证嵌套树响应中的主楼、子回复、元信息与投票字段都能被正确解析。
  it("parses nested /n/- topic payloads with metadata and child trees", () => {
    const parsed = parseEnhancedTopicPayload(
      {
        op_post: {
          id: 101,
          post_number: 1,
          username: "jedilus",
          cooked: "<p>主楼</p>",
        },
        roots: [
          {
            id: 202,
            post_number: 2,
            username: "bob",
            cooked: "<p>第一层</p>",
            direct_reply_count: 2,
            children: [
              {
                id: 203,
                post_number: 3,
                username: "carol",
                cooked: "<p>第二层</p>",
              },
            ],
          },
        ],
        topic: {
          id: 777,
          title: "增强阅读测试话题",
          posts_count: 4,
          highest_post_number: 4,
          category_id: 4,
          tags: ["测试", "增强阅读"],
          valid_reactions: ["heart", ":heart:", "+1"],
          bookmarked: true,
          bookmark_id: 88,
        },
        has_more_roots: true,
        page: 1,
      },
      777,
      "回退标题"
    );

    expect(parsed.kind).toBe("nested");
    if (parsed.kind !== "nested") throw new Error("expected nested payload");
    expect(parsed.op?.postNumber).toBe(1);
    expect(parsed.roots).toHaveLength(1);
    expect(parsed.roots[0].post.postNumber).toBe(2);
    expect(parsed.roots[0].children[0].post.postNumber).toBe(3);
    expect(parsed.roots[0].directReplyCount).toBe(2);
    expect(parsed.hasMoreRoots).toBe(true);
    expect(parsed.page).toBe(1);
    expect(parsed.meta).toMatchObject({
      title: "增强阅读测试话题",
      postsCount: 4,
      highestPostNumber: 4,
      categoryId: 4,
      tags: ["测试", "增强阅读"],
      validReactions: ["heart", "+1"],
      bookmarked: true,
      bookmarkId: 88,
      opUsername: "jedilus",
    });
  });

  // 验证私信等不支持树形接口的话题能降级为标准话题 JSON。
  it("falls back to flat standard topic payloads", () => {
    const parsed = parseEnhancedTopicPayload(
      {
        id: 8,
        title: "普通响应",
        posts_count: 2,
        post_stream: {
          stream: [11, 12],
          posts: [
            { id: 11, post_number: 1, username: "op", cooked: "<p>OP</p>" },
            {
              id: 12,
              post_number: 2,
              username: "replier",
              cooked: "<p>flat reply</p>",
            },
          ],
        },
      },
      8,
      "回退"
    );

    expect(parsed.kind).toBe("flat");
    if (parsed.kind !== "flat") throw new Error("expected flat payload");
    expect(parsed.op?.postNumber).toBe(1);
    expect(parsed.posts.map((post) => post.postNumber)).toEqual([2]);
    expect(parsed.streamIds).toEqual([11, 12]);
    expect(parsed.meta.title).toBe("普通响应");
  });

  // 验证服务端未提供 direct_reply_count 时不把回复数误判为 0。
  it("distinguishes missing/null/empty direct_reply_count from an explicit zero", () => {
    const nodes = parseEnhancedNestedChildren(
      [
        { id: 1, post_number: 2, username: "a", cooked: "<p>a</p>", reply_count: 5 },
        {
          id: 2,
          post_number: 3,
          username: "b",
          cooked: "<p>b</p>",
          direct_reply_count: null,
          reply_count: 3,
        },
        {
          id: 3,
          post_number: 4,
          username: "c",
          cooked: "<p>c</p>",
          direct_reply_count: "",
          reply_count: 2,
        },
        {
          id: 4,
          post_number: 5,
          username: "d",
          cooked: "<p>d</p>",
          direct_reply_count: 0,
          reply_count: 9,
          children: [
            { id: 5, post_number: 6, username: "e", cooked: "<p>e</p>" },
          ],
        },
      ],
      777
    );

    expect(nodes.map((node) => node.directReplyCount)).toEqual([5, 3, 2, 1]);
  });

  // 验证扁平楼层列表按 reply_to_post_number 组树，缺失父楼层的孤儿回复保留在根级。
  it("builds a reply tree from flat posts and keeps orphaned replies at root", () => {
    const tree = buildEnhancedTreeFromFlatPosts([
      makePost({ id: 21, postNumber: 2, replyToPostNumber: null }),
      makePost({ id: 22, postNumber: 3, replyToPostNumber: 2 }),
      makePost({ id: 23, postNumber: 4, replyToPostNumber: 3 }),
      makePost({ id: 24, postNumber: 5, replyToPostNumber: 999 }),
    ]);

    expect(tree.map((node) => node.post.postNumber)).toEqual([2, 5]);
    expect(tree[0].children[0].post.postNumber).toBe(3);
    expect(tree[0].children[0].children[0].post.postNumber).toBe(4);
    expect(tree[0].directReplyCount).toBe(1);
  });

  // 验证合并部分回执时保留 boosts/canBoost 等字段，并正确处理已删除占位楼层。
  it("preserves unrelated fields during partial updates and respects deleted tombstones", () => {
    const existing = makePost({
      postNumber: 2,
      cookedHtml: "<p>原始内容</p>",
      boosts: [
        {
          id: 1,
          username: "fan",
          avatarTemplate: "",
          cooked: "<p>加油</p>",
          canDelete: false,
        },
      ],
      canBoost: true,
      hasBoostsField: true,
      hasCanBoostField: true,
    });

    const partial = makePost({
      postNumber: 2,
      cookedHtml: "",
      hasBoostsField: false,
      hasCanBoostField: false,
    });
    const mergedPartial = mergeEnhancedPost(existing, partial);
    expect(mergedPartial.cookedHtml).toBe("<p>原始内容</p>");
    expect(mergedPartial.boosts).toEqual(existing.boosts);
    expect(mergedPartial.canBoost).toBe(true);
    expect(mergedPartial.hasBoostsField).toBe(true);
    expect(mergedPartial.hasCanBoostField).toBe(true);

    const deleted = makePost({
      postNumber: 2,
      cookedHtml: "",
      isDeletedTombstone: true,
      hasBoostsField: false,
      hasCanBoostField: false,
    });
    const mergedDeleted = mergeEnhancedPost(existing, deleted);
    expect(mergedDeleted.cookedHtml).toBe("");
    expect(mergedDeleted.isDeletedTombstone).toBe(true);
  });

  // 验证目标楼层不可见时：优先跳下一个可用楼层，否则回退到最后一个可用楼层。
  it("resolves target floors to the next available floor or the final floor", () => {
    expect(resolveEnhancedTargetFloor(7, [1, 5, 7, 9])).toBe(7);
    expect(resolveEnhancedTargetFloor(6, [1, 5, 7, 9])).toBe(7);
    expect(resolveEnhancedTargetFloor(20, [1, 5, 7, 9])).toBe(9);
    expect(resolveEnhancedTargetFloor(1, [1, 2])).toBe(1);
  });

  // 验证投票是否可渲染、选项上下限、截止时间以及 canVote=false 的禁投逻辑。
  it("validates poll renderability, bounds, closing time, and can_vote/canVote flags", () => {
    const basePoll: PostPollModel = {
      name: "poll",
      type: "regular",
      status: "open",
      results: "always",
      options: [
        { id: "a", html: "A", votes: 1 },
        { id: "b", html: "B", votes: 2 },
      ],
      voters: 3,
      min: 1,
      max: 2,
    };
    const now = Date.parse("2026-12-17T00:00:00.000Z");

    expect(isEnhancedPollRenderable(basePoll)).toBe(true);
    expect(isEnhancedPollRenderable({ ...basePoll, type: "number" })).toBe(false);
    expect(isEnhancedPollRenderable({ ...basePoll, options: [] })).toBe(false);
    expect(enhancedPollBounds(basePoll)).toEqual({ min: 1, max: 2 });

    expect(isEnhancedPollClosed(basePoll, now)).toBe(false);
    expect(isEnhancedPollClosed({ ...basePoll, status: "closed" }, now)).toBe(true);
    expect(
      isEnhancedPollClosed({ ...basePoll, close: "2026-12-16T00:00:00.000Z" }, now)
    ).toBe(true);
    expect(
      isEnhancedPollClosed({ ...basePoll, close: "2026-12-18T00:00:00.000Z" }, now)
    ).toBe(false);

    expect(canVoteInEnhancedPoll(basePoll, now)).toBe(true);
    expect(canVoteInEnhancedPoll({ ...basePoll, canVote: false }, now)).toBe(false);
    expect(
      canVoteInEnhancedPoll(
        { ...basePoll, close: "2026-12-16T00:00:00.000Z" },
        now
      )
    ).toBe(false);
  });

  // 验证 parsePostModel 同时兼容 snake_case 与 camelCase 的投票截止时间/权限字段。
  it("parses poll close and can_vote/canVote fields through parsePostModel", () => {
    const fromSnake = parsePostModel(
      {
        id: 9,
        post_number: 2,
        username: "pollmaker",
        cooked: "<p>poll</p>",
        polls: [
          {
            name: "pick",
            type: "regular",
            status: "open",
            close: "2026-12-31T00:00:00.000Z",
            can_vote: false,
            options: [{ id: "1", html: "A", votes: 1 }],
            voters: 1,
          },
        ],
        polls_votes: {},
      },
      777
    );
    const fromCamel = parsePostModel(
      {
        id: 10,
        post_number: 3,
        username: "pollmaker",
        cooked: "<p>poll</p>",
        polls: [
          {
            name: "pick",
            type: "regular",
            status: "open",
            canVote: true,
            options: [{ id: "1", html: "A", votes: 1 }],
            voters: 1,
          },
        ],
      },
      777
    );

    expect(fromSnake.polls[0].close).toBe("2026-12-31T00:00:00.000Z");
    expect(fromSnake.polls[0].canVote).toBe(false);
    expect(fromCamel.polls[0].canVote).toBe(true);
  });

  // 验证已覆盖区间合并、中间空洞/尾部空洞计算（不把已覆盖区间内的折叠楼中楼误判为空洞）。
  it("merges covered stream ranges and computes middle/tail gaps accurately", () => {
    expect(
      mergeCoveredStreamRanges(
        [
          [0, 199],
          [594, 613],
        ],
        [
          [574, 593],
          [614, 633],
        ]
      )
    ).toEqual([
      [0, 199],
      [574, 633],
    ]);

    const streamIds = Array.from({ length: 650 }, (_, i) => 1001 + i);
    const op = makePost({ id: 1001, postNumber: 1 });
    // 假设 #2..#200 由 /n/- 顺序加载，其中 #5 为 #2 的折叠未加载子回复（不在 roots 中，但在 [0, 199] 覆盖区间内）。
    const roots = [
      { post: makePost({ id: 1002, postNumber: 2 }), children: [], directReplyCount: 1 },
      { post: makePost({ id: 1006, postNumber: 6 }), children: [], directReplyCount: 0 },
      { post: makePost({ id: 1200, postNumber: 200 }), children: [], directReplyCount: 0 },
      { post: makePost({ id: 1595, postNumber: 595 }), children: [], directReplyCount: 0 },
      { post: makePost({ id: 1614, postNumber: 614 }), children: [], directReplyCount: 0 },
    ];
    const { middleGaps, tailGapIds } = computeEnhancedStreamGaps({
      streamIds,
      op,
      roots,
      coveredRanges: [
        [0, 199],
        [594, 613],
      ],
      unavailableIds: new Set([1300]),
    });

    // 已覆盖区间 [0, 199] 内未展开的折叠子回复绝不能误报为 #6 上方的空洞。
    expect(middleGaps.has(1006)).toBe(false);
    // #200 与 #595 之间的空洞挂在 #595（id=1595）上，且排除了不可用楼层 1300。
    const gapBefore595 = middleGaps.get(1595) ?? [];
    expect(gapBefore595[0]).toBe(1201);
    expect(gapBefore595[gapBefore595.length - 1]).toBe(1594);
    expect(gapBefore595).not.toContain(1300);
    expect(gapBefore595).toHaveLength(393);
    // #614 之后的剩余 ID 归入 tailGapIds。
    expect(tailGapIds[0]).toBe(1615);
    expect(tailGapIds[tailGapIds.length - 1]).toBe(1650);
    expect(tailGapIds).toHaveLength(36);
  });

  // 验证 mergeEnhancedPostsIntoTree 与 attachEnhancedChildren 去重、升序与孤儿归位。
  it("merges stream posts into reply tree without duplicates and adopts orphan roots", () => {
    // 跳楼先加载了 #596（回复 #580），此时 #580 未加载，因此 #596 暂居根级。
    const initial = mergeEnhancedPostsIntoTree(
      [{ post: makePost({ id: 1200, postNumber: 200 }), children: [], directReplyCount: 0 }],
      [
        makePost({ id: 1595, postNumber: 595, replyToPostNumber: null }),
        makePost({ id: 1596, postNumber: 596, replyToPostNumber: 580 }),
      ]
    );
    expect(initial.map((n) => n.post.postNumber)).toEqual([200, 595, 596]);

    // 向上滚动加载到 #580 后，#596 应自动归位到 #580 下，不再重复留在根级。
    const afterUp = mergeEnhancedPostsIntoTree(initial, [
      makePost({ id: 1580, postNumber: 580, replyToPostNumber: null, replyCount: 1 }),
      makePost({ id: 1595, postNumber: 595, cookedHtml: "<p>更新后的 595</p>" }),
    ]);
    expect(afterUp.map((n) => n.post.postNumber)).toEqual([200, 580, 595]);
    expect(afterUp[1].children.map((c) => c.post.postNumber)).toEqual([596]);
    expect(afterUp[2].post.cookedHtml).toBe("<p>更新后的 595</p>");

    // attachEnhancedChildren 挂载子回复时，同样会清理顶层同名孤儿节点。
    const withOrphan = [
      { post: makePost({ id: 1010, postNumber: 10 }), children: [], directReplyCount: 1 },
      { post: makePost({ id: 1011, postNumber: 11, replyToPostNumber: 10 }), children: [], directReplyCount: 0 },
    ];
    const attached = attachEnhancedChildren(withOrphan, 10, [
      { post: makePost({ id: 1011, postNumber: 11, replyToPostNumber: 10 }), children: [], directReplyCount: 0 },
    ]);
    expect(attached.map((n) => n.post.postNumber)).toEqual([10]);
    expect(attached[0].children.map((c) => c.post.postNumber)).toEqual([11]);
  });
});

// ==================== 阅读进度追踪器单元测试 ====================
describe("EnhancedReadTracker", () => {
  // 验证页面隐藏期间不计时，只有可见且达到 50% 可见的楼层才累计停留时长。
  it("ignores hidden document time and only counts visible dwell", async () => {
    let now = 0;
    let visible = false;
    const batches: TimingBatchPayload[] = [];
    const tracker = createEnhancedReadTracker({
      topicId: 777,
      thresholdMs: ENHANCED_READ_THRESHOLD_MS,
      flushIntervalMs: 3_600_000,
      now: () => now,
      isDocumentVisible: () => visible,
      sendBatch: async (batch) => {
        batches.push(batch);
        return "ok";
      },
    });
    tracker.start();
    try {
      tracker.setVisible(2, true);
      now = 5_000;
      tracker.tick(now);
      expect(tracker.getDwellSnapshot()[2] ?? 0).toBe(0);

      visible = true;
      document.dispatchEvent(new Event("visibilitychange"));
      now = 7_000;
      tracker.tick(now);
      expect(tracker.getDwellSnapshot()[2]).toBe(2_000);

      visible = false;
      document.dispatchEvent(new Event("visibilitychange"));
      now = 20_000;
      tracker.tick(now);
      now = 25_000;
      tracker.tick(now);
      expect(tracker.getDwellSnapshot()[2]).toBe(2_000);

      await tracker.flush(25_000);
      expect(batches).toHaveLength(1);
      expect(batches[0]).toEqual({
        topicId: 777,
        topicTimeMs: 2_000,
        timings: { 2: 2_000 },
        isPresent: false,
      });
    } finally {
      await tracker.stop();
    }
  });

  // 验证上报失败可重试、成功后只上报增量、被丢弃（drop）时不推进已上报基准。
  it("retries after retryable, reports incremental deltas after ok, and skips onReported after drop", async () => {
    let now = 0;
    let outcome: TimingSendOutcome = "retryable";
    const batches: TimingBatchPayload[] = [];
    const reportedFloors: number[] = [];
    const tracker = createEnhancedReadTracker({
      topicId: 777,
      thresholdMs: ENHANCED_READ_THRESHOLD_MS,
      flushIntervalMs: 3_600_000,
      now: () => now,
      isDocumentVisible: () => true,
      onReported: (_topicId, floors) => {
        reportedFloors.push(...floors);
      },
      sendBatch: async (batch) => {
        batches.push(batch);
        return outcome;
      },
    });
    tracker.start();
    try {
      tracker.setVisible(2, true);
      tracker.setVisible(3, true);

      now = 2_000;
      await tracker.flush(now);
      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({
        topicTimeMs: 4_000,
        timings: { 2: 2_000, 3: 2_000 },
        isPresent: true,
      });
      expect(reportedFloors).toEqual([]);

      outcome = "ok";
      now = 2_500;
      await tracker.flush(now);
      expect(batches).toHaveLength(2);
      expect(batches[1].timings).toEqual({ 2: 2_500, 3: 2_500 });
      expect(batches[1].topicTimeMs).toBe(5_000);
      expect(reportedFloors).toEqual([2, 3]);

      tracker.setVisible(3, false);
      now = 7_500;
      await tracker.flush(now);
      expect(batches).toHaveLength(3);
      expect(batches[2].timings).toEqual({ 2: 5_000 });
      expect(reportedFloors).toEqual([2, 3, 2]);

      outcome = "drop";
      tracker.setVisible(3, true);
      now = 10_000;
      await tracker.flush(now);
      expect(batches).toHaveLength(4);
      expect(batches[3].timings).toEqual({ 2: 2_500, 3: 2_500 });
      expect(reportedFloors).toEqual([2, 3, 2]);

      await tracker.flush(now);
      expect(batches).toHaveLength(4);
    } finally {
      await tracker.stop();
    }
  });

  // 验证关闭弹窗调用 stop() 时会补发尚未上报的停留时长。
  it("flushes pending dwell on stop", async () => {
    let now = 0;
    const batches: TimingBatchPayload[] = [];
    const reportedFloors: number[] = [];
    const tracker = createEnhancedReadTracker({
      topicId: 777,
      thresholdMs: ENHANCED_READ_THRESHOLD_MS,
      flushIntervalMs: 3_600_000,
      now: () => now,
      isDocumentVisible: () => true,
      onReported: (_topicId, floors) => {
        reportedFloors.push(...floors);
      },
      sendBatch: async (batch) => {
        batches.push(batch);
        return "ok";
      },
    });
    tracker.start();
    tracker.setVisible(4, true);
    now = 1_800;
    await tracker.stop();

    expect(batches).toHaveLength(1);
    expect(batches[0].timings).toEqual({ 4: 1_800 });
    expect(reportedFloors).toEqual([4]);
  });
});

// ==================== 桌面端集成测试 ====================
describe("Desktop enhanced reading integration", () => {
  // 每个用例独立挂载 React 根节点与宿主容器，便于统一清理。
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  // 用例结束后卸载 React、移除宿主、清空缓存与 mock，避免跨用例污染。
  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
    resetNotificationReadState();
    clearTopicDetailCache();
    clearMocks();
    vi.unstubAllGlobals();
    try {
      localStorage.clear();
    } catch {
      // 忽略测试环境下 localStorage 清理异常。
    }
  });

  // 验证核心点赞接口：未点赞发 POST /post_actions.json，已点赞发 DELETE 并带 type_id=2。
  it("toggleCorePostLike sends POST when unliked and DELETE when already liked", async () => {
    const requests: any[] = [];
    mockIPC((cmd, args) => {
      if (cmd === "site_request") {
        requests.push(args);
        return {
          status: 200,
          body: JSON.stringify({
            post: {
              id: 999,
              post_number: 2,
              topic_id: 777,
              username: "bob",
              cooked: "<p>ok</p>",
            },
          }),
        };
      }
      return {};
    });

    await toggleCorePostLike(999, false);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url).toBe("https://linux.do/post_actions.json");
    expect(requests[0].form).toEqual({
      id: "999",
      post_action_type_id: "2",
      flag_topic: "false",
    });

    requests.length = 0;
    await toggleCorePostLike(999, true);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("DELETE");
    expect(requests[0].url).toBe(
      "https://linux.do/post_actions/999.json?post_action_type_id=2"
    );
  });

  // 验证「佬友定制」中增强阅读默认关闭，开启后首页点击话题进入弹窗，并支持关闭按钮与 Esc 关闭。
  it("defaults off in 佬友定制, enables via switch, opens the enhanced modal from home, and supports close/Escape", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    mockWindows("main");

    // 记录偏好保存请求，用于断言开关值确实持久化为 enhanceReading=true。
    const savedPrefsLog: any[] = [];
    const topicSummary = {
      id: 777,
      title: "增强阅读测试话题",
      posts_count: 3,
      highest_post_number: 3,
      category_id: 4,
      views: 120,
      tags: ["测试"],
      created_at: "2026-12-15T10:00:00.000Z",
      last_posted_at: "2026-12-16T10:00:00.000Z",
    };
    const topicDetail = {
      id: 777,
      title: "增强阅读测试话题",
      posts_count: 3,
      highest_post_number: 3,
      last_read_post_number: 0,
      category_id: 4,
      tags: ["测试"],
      post_stream: {
        stream: [101, 202],
        posts: [
          {
            id: 101,
            topic_id: 777,
            post_number: 1,
            username: "jedilus",
            name: "Jedilus",
            cooked: "<p>主楼增强阅读内容</p>",
            created_at: "2026-12-15T10:00:00.000Z",
          },
          {
            id: 202,
            topic_id: 777,
            post_number: 2,
            username: "bob",
            name: "Bob",
            cooked: "<p>第一条评论内容</p>",
            reply_to_post_number: 1,
            created_at: "2026-12-16T10:00:00.000Z",
          },
        ],
      },
    };
    const nestedTree = {
      op_post: {
        id: 101,
        topic_id: 777,
        post_number: 1,
        username: "jedilus",
        name: "Jedilus",
        cooked: "<p>主楼增强阅读内容</p>",
        created_at: "2026-12-15T10:00:00.000Z",
      },
      roots: [
        {
          id: 202,
          topic_id: 777,
          post_number: 2,
          username: "bob",
          name: "Bob",
          cooked: "<p>第一条评论内容</p>",
          reply_to_post_number: 1,
          reply_count: 0,
          created_at: "2026-12-16T10:00:00.000Z",
        },
      ],
      topic: {
        id: 777,
        title: "增强阅读测试话题",
        posts_count: 3,
        highest_post_number: 3,
        category_id: 4,
        category_name: "开发调优",
        tags: ["测试"],
        valid_reactions: ["heart", "+1"],
        bookmarked: false,
      },
      has_more_roots: false,
      page: 0,
    };

    mockIPC(
      async (cmd, args: any) => {
        if (cmd === "bootstrap_state") {
          return {
            platform: "macos",
            isAuthorized: true,
            state: {
              currentUser: {
                userId: 42,
                username: "jedilus",
                displayName: "Jedilus",
                trustLevel: 3,
              },
              preferences: { autoOpenFirstTopic: false, enhanceReading: false },
            },
          };
        }
        if (cmd === "save_preferences") {
          savedPrefsLog.push(args?.preferences);
          return {};
        }
        if (cmd !== "site_request") return {};
        const url = new URL(args.url);
        if (url.pathname === "/latest.json" || url.pathname === "/top.json") {
          return {
            status: 200,
            body: JSON.stringify({
              users: [],
              topic_list: { topics: [topicSummary] },
            }),
          };
        }
        if (url.pathname === "/session/current.json") {
          return {
            status: 200,
            body: JSON.stringify({
              current_user: {
                id: 42,
                username: "jedilus",
                name: "Jedilus",
                trust_level: 3,
              },
            }),
          };
        }
        if (url.pathname === "/t/777.json") {
          return { status: 200, body: JSON.stringify(topicDetail) };
        }
        if (url.pathname === "/n/-/777.json") {
          return { status: 200, body: JSON.stringify(nestedTree) };
        }
        return { status: 200, body: "{}" };
      },
      { shouldMockEvents: true }
    );

    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const click = async (el: Element | null) => {
      expect(el).toBeTruthy();
      await act(async () => {
        (el as HTMLElement).click();
        await wait(40);
      });
    };
    const findRailBtn = (label: string) =>
      Array.from(host!.querySelectorAll<HTMLButtonElement>("aside button")).find(
        (button) => button.textContent?.includes(label)
      ) ?? null;
    const topicRow = () => host!.querySelector<HTMLElement>('[data-topic-id="777"]');

    await act(async () => {
      root!.render(React.createElement(App));
      await wait(80);
    });

    expect(topicRow()).toBeTruthy();
    await click(topicRow());
    await act(async () => {
      await wait(120);
    });
    expect(document.body.querySelector('[data-enhanced-reading-modal="true"]')).toBeNull();

    await click(findRailBtn("我的"));
    const customToggle =
      Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
        button.textContent?.includes("佬友定制")
      ) ?? null;
    await click(customToggle);

    const enhancedSwitch =
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
        (button) => button.textContent?.includes("增强阅读")
      ) ?? null;
    expect(enhancedSwitch).toBeTruthy();
    expect(enhancedSwitch!.getAttribute("aria-checked")).toBe("false");

    await click(enhancedSwitch);
    await act(async () => {
      await wait(60);
    });
    expect(savedPrefsLog.some((preferences) => preferences?.enhanceReading === true)).toBe(
      true
    );

    await click(findRailBtn("首页"));
    await act(async () => {
      await wait(80);
    });
    await click(topicRow());
    await act(async () => {
      await wait(180);
    });

    const modal = document.body.querySelector<HTMLElement>(
      '[data-enhanced-reading-modal="true"]'
    );
    expect(modal).toBeTruthy();
    expect(modal!.textContent).toContain("增强阅读测试话题");
    expect(modal!.textContent).toContain("主楼增强阅读内容");
    expect(modal!.textContent).toContain("第一条评论内容");
    expect(topicRow()).toBeTruthy();

    await click(modal!.querySelector('[aria-label="关闭增强阅读"]'));
    expect(document.body.querySelector('[data-enhanced-reading-modal="true"]')).toBeNull();

    await click(topicRow());
    await act(async () => {
      await wait(180);
    });
    expect(document.body.querySelector('[data-enhanced-reading-modal="true"]')).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await wait(60);
    });
    expect(document.body.querySelector('[data-enhanced-reading-modal="true"]')).toBeNull();
  });

  // 验证弹窗复用首页楼层导航与右侧滑轨：拖动滑轨松手跳楼、打开弹层、Esc 只关弹层、输入楼层跳转。
  it("uses the homepage floor navigation and scrubber rail inside the enhanced modal", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    mockWindows("main");

    const payload = makeEnhancedFloorTopicPayload();
    mockIPC(
      async (cmd, args: any) => {
        if (cmd !== "site_request") return {};
        const url = new URL(args.url);
        if (url.pathname === "/n/-/777.json") {
          return { status: 200, body: JSON.stringify(payload) };
        }
        return { status: 200, body: "{}" };
      },
      { shouldMockEvents: true }
    );

    // 记录 scrollIntoView 调用到的楼层号，用于验证实际跳转目标与取消行为。
    const scrolled: string[] = [];
    const previousScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      scrolled.push(this.dataset.enhancedFloor ?? "");
    };
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    try {
      host = document.body.appendChild(document.createElement("div"));
      root = createRoot(host);
      await act(async () => {
        root!.render(
          React.createElement(EnhancedReadingModal, {
            topicId: 777,
            fallbackTitle: "增强阅读测试话题",
            isAuthorized: false,
            onClose: vi.fn(),
            onOpenImageLightbox: vi.fn(),
            onInspectUser: vi.fn(),
            onOpenInAppUrl: vi.fn(),
          })
        );
        await wait(120);
      });

      const dialog = document.body.querySelector<HTMLElement>(
        '[data-enhanced-reading-dialog="true"]'
      );
      expect(dialog).toBeTruthy();
      expect(dialog!.querySelector("[data-enhanced-floor-slider]")).toBeNull();

      const navButton = dialog!.querySelector<HTMLButtonElement>('[title="楼层导航"]');
      expect(navButton).toBeTruthy();
      expect(navButton!.textContent).toContain("1 / 12 楼");

      const rail = dialog!.querySelector<HTMLElement>(
        '[data-testid="reader-floor-scrubber-rail"]'
      );
      expect(rail).toBeTruthy();
      vi.spyOn(rail!, "getBoundingClientRect").mockReturnValue(
        makeRect({ top: 0, height: 110, width: 16, right: 16, bottom: 110 })
      );
      rail!.setPointerCapture = vi.fn();
      rail!.hasPointerCapture = vi.fn(() => false);
      rail!.releasePointerCapture = vi.fn();

      const pointer = async (type: string, clientY: number) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientY,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        await act(async () => {
          rail!.dispatchEvent(event);
          await wait(20);
        });
      };
      await pointer("pointerdown", 5);
      await pointer("pointermove", 50);
      await pointer("pointerup", 50);

      expect(scrolled.at(-1)).toBe("6");
      expect(navButton!.textContent).toContain("6 / 12 楼");
      const thumb = rail!.querySelector<HTMLElement>(
        '[data-testid="reader-floor-scrubber-thumb"]'
      );
      expect(thumb).toBeTruthy();
      expect(parseFloat(thumb!.style.top)).toBeCloseTo(45.45, 1);

      await act(async () => {
        navButton!.click();
        await wait(20);
      });
      expect(dialog!.textContent).toContain("跳转楼层");
      const range = dialog!.querySelector<HTMLInputElement>('[aria-label="选择楼层"]');
      const numberInput = dialog!.querySelector<HTMLInputElement>('[aria-label="楼层号"]');
      expect(range).toBeTruthy();
      expect(range!.max).toBe("12");
      expect(numberInput).toBeTruthy();
      expect(numberInput!.value).toBe("6");

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
        await wait(20);
      });
      expect(dialog!.querySelector('[aria-label="选择楼层"]')).toBeNull();
      expect(document.body.querySelector('[data-enhanced-reading-dialog="true"]')).toBeTruthy();

      await act(async () => {
        navButton!.click();
        await wait(20);
      });
      const floorInput = dialog!.querySelector<HTMLInputElement>('[aria-label="楼层号"]');
      expect(floorInput).toBeTruthy();
      await act(async () => {
        floorInput!.value = "3";
        floorInput!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          })
        );
        await wait(40);
      });
      expect(scrolled.at(-1)).toBe("3");
      expect(navButton!.textContent).toContain("3 / 12 楼");
      expect(dialog!.querySelector('[aria-label="选择楼层"]')).toBeNull();
    } finally {
      if (previousScrollIntoView) {
        HTMLElement.prototype.scrollIntoView = previousScrollIntoView;
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  // 验证异步定位 #10/#11 期间拖动滑轨或滚动鼠标滚轮后，过期响应既不能写入 DOM 也不能回滚滚动位置。
  it("cancels stale async floor jumps when dragging the scrubber or scrolling", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    mockWindows("main");

    const payload = makeEnhancedFloorTopicPayload();
    // 手动控制 #10/#11 的接口响应时机，模拟慢请求被用户操作打断的场景。
    let resolveFloor10: ((value: any) => void) | null = null;
    let resolveFloor11: ((value: any) => void) | null = null;
    const floor10Request = new Promise<any>((resolve) => {
      resolveFloor10 = resolve;
    });
    const floor11Request = new Promise<any>((resolve) => {
      resolveFloor11 = resolve;
    });
    const postBody = (postNumber: number) =>
      JSON.stringify({
        id: 200 + postNumber,
        topic_id: 777,
        post_number: postNumber,
        username: `user${postNumber}`,
        name: `用户${postNumber}`,
        cooked: `<p>第 ${postNumber} 楼内容</p>`,
        reply_to_post_number: 1,
        created_at: "2026-12-17T01:00:00.000Z",
      });

    mockIPC(
      async (cmd, args: any) => {
        if (cmd !== "site_request") return {};
        const url = new URL(args.url);
        if (url.pathname === "/n/-/777.json") {
          return { status: 200, body: JSON.stringify(payload) };
        }
        if (url.pathname === "/posts/by_number/777/10.json") {
          return floor10Request;
        }
        if (url.pathname === "/posts/by_number/777/11.json") {
          return floor11Request;
        }
        return { status: 200, body: "{}" };
      },
      { shouldMockEvents: true }
    );

    const scrolled: string[] = [];
    const previousScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      scrolled.push(this.dataset.enhancedFloor ?? "");
    };
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    try {
      host = document.body.appendChild(document.createElement("div"));
      root = createRoot(host);
      await act(async () => {
        root!.render(
          React.createElement(EnhancedReadingModal, {
            topicId: 777,
            fallbackTitle: "增强阅读测试话题",
            isAuthorized: false,
            onClose: vi.fn(),
            onOpenImageLightbox: vi.fn(),
            onInspectUser: vi.fn(),
            onOpenInAppUrl: vi.fn(),
          })
        );
        await wait(120);
      });

      const dialog = document.body.querySelector<HTMLElement>(
        '[data-enhanced-reading-dialog="true"]'
      );
      expect(dialog).toBeTruthy();
      const navButton = dialog!.querySelector<HTMLButtonElement>('[title="楼层导航"]')!;
      const scrollEl = dialog!.querySelector<HTMLElement>(
        '[data-enhanced-reading-scroll="true"]'
      )!;
      const rail = dialog!.querySelector<HTMLElement>(
        '[data-testid="reader-floor-scrubber-rail"]'
      )!;
      expect(rail).toBeTruthy();
      vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(
        makeRect({ top: 0, height: 110, width: 16, right: 16, bottom: 110 })
      );
      rail.setPointerCapture = vi.fn();
      rail.hasPointerCapture = vi.fn(() => false);
      rail.releasePointerCapture = vi.fn();

      const submitFloor = async (floor: number) => {
        await act(async () => {
          navButton.click();
          await wait(20);
        });
        const input = dialog!.querySelector<HTMLInputElement>('[aria-label="楼层号"]')!;
        await act(async () => {
          input.value = String(floor);
          input.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
            })
          );
          await wait(30);
        });
      };

      await submitFloor(10);
      expect(dialog!.textContent).toContain("正在定位 #10");

      const pointer = async (type: string, clientY: number) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientY,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        await act(async () => {
          rail.dispatchEvent(event);
          await wait(20);
        });
      };
      await pointer("pointerdown", 5);
      await pointer("pointermove", 50);
      await pointer("pointerup", 50);
      expect(scrolled.at(-1)).toBe("6");
      expect(navButton.textContent).toContain("6 / 12 楼");

      await act(async () => {
        resolveFloor10!({ status: 200, body: postBody(10) });
        await floor10Request;
        await wait(80);
      });
      expect(dialog!.querySelector('[data-enhanced-floor="10"]')).toBeNull();
      expect(scrolled).not.toContain("10");
      expect(navButton.textContent).toContain("6 / 12 楼");

      await submitFloor(11);
      expect(dialog!.textContent).toContain("正在定位 #11");
      await act(async () => {
        scrollEl.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
        await wait(20);
      });
      expect(dialog!.textContent).not.toContain("正在定位 #11");

      await act(async () => {
        resolveFloor11!({ status: 200, body: postBody(11) });
        await floor11Request;
        await wait(80);
      });
      expect(dialog!.querySelector('[data-enhanced-floor="11"]')).toBeNull();
      expect(scrolled).not.toContain("11");
      expect(navButton.textContent).toContain("6 / 12 楼");
    } finally {
      if (previousScrollIntoView) {
        HTMLElement.prototype.scrollIntoView = previousScrollIntoView;
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  // 回归测试：从第 200 层跳转到第 600 层后，向上滚动必须按需从下往上分批加载中间空洞（594..575、574..555），
  // 而不是直接跳回第 200 层；且在底部继续向下加载时应沿 615+ 尾部续载而非把 201+ 错序拼在 600 后方。
  it("loads middle gap floors bottom-up when scrolling up after jumping from floor 200 to 600", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    mockWindows("main");

    const totalFloors = 650;
    const stream = Array.from({ length: totalFloors }, (_, idx) => 1001 + idx);
    const makeRawPost = (postNumber: number) => ({
      id: 1000 + postNumber,
      topic_id: 777,
      post_number: postNumber,
      username: `user${postNumber}`,
      name: `用户${postNumber}`,
      cooked: `<p>第 ${postNumber} 楼内容</p>`,
      reply_to_post_number: postNumber === 1 ? null : 1,
      reply_count: 0,
      created_at: "2026-12-16T10:00:00.000Z",
    });

    const nestedPage0 = {
      op_post: makeRawPost(1),
      // 模拟已浏览到第 200 层（为加快测试仅放关键代表楼层含边界 #200）。
      roots: [2, 198, 199, 200].map(makeRawPost),
      topic: {
        id: 777,
        title: "超长贴跳楼回滚测试",
        posts_count: totalFloors,
        highest_post_number: totalFloors,
        category_id: 4,
        category_name: "开发调优",
        tags: ["测试"],
        valid_reactions: ["heart"],
        bookmarked: false,
      },
      has_more_roots: true,
      page: 0,
    };

    const fetchedPostBatches: number[][] = [];
    const nestedPagesRequested: number[] = [];

    mockIPC(
      async (cmd, args: any) => {
        if (cmd !== "site_request") return {};
        const url = new URL(args.url);
        if (url.pathname === "/n/-/777.json") {
          const page = Number(url.searchParams.get("page") || 0);
          nestedPagesRequested.push(page);
          return { status: 200, body: JSON.stringify(nestedPage0) };
        }
        if (url.pathname === "/t/777/600.json") {
          // 模拟 Discourse 锚点响应：返回完整 stream 与 #595..#614 窗口。
          const posts = Array.from({ length: 20 }, (_, i) => makeRawPost(595 + i));
          return {
            status: 200,
            body: JSON.stringify({
              id: 777,
              title: "超长贴跳楼回滚测试",
              posts_count: totalFloors,
              highest_post_number: totalFloors,
              post_stream: { stream, posts },
            }),
          };
        }
        if (url.pathname === "/t/777/posts.json") {
          const ids = url.searchParams
            .getAll("post_ids[]")
            .map((v) => Number(v))
            .filter((n) => n > 0);
          fetchedPostBatches.push(ids);
          const posts = ids.map((id) => makeRawPost(id - 1000));
          return {
            status: 200,
            body: JSON.stringify({ post_stream: { posts } }),
          };
        }
        return { status: 200, body: "{}" };
      },
      { shouldMockEvents: true }
    );

    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);

    await act(async () => {
      root!.render(
        React.createElement(EnhancedReadingModal, {
          topicId: 777,
          fallbackTitle: "超长贴跳楼回滚测试",
          isAuthorized: false,
          onClose: vi.fn(),
          onOpenImageLightbox: vi.fn(),
          onInspectUser: vi.fn(),
          onOpenInAppUrl: vi.fn(),
        })
      );
      await wait(120);
    });

    const dialog = document.body.querySelector<HTMLElement>(
      '[data-enhanced-reading-dialog="true"]'
    )!;
    const scrollEl = dialog.querySelector<HTMLElement>(
      '[data-enhanced-reading-scroll="true"]'
    )!;
    const navButton = dialog.querySelector<HTMLButtonElement>('[title="楼层导航"]')!;

    // 通过楼层导航跳转到 #600。
    await act(async () => {
      navButton.click();
      await wait(20);
    });
    const floorInput = dialog.querySelector<HTMLInputElement>('[aria-label="楼层号"]')!;
    await act(async () => {
      floorInput.value = "600";
      floorInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      await wait(120);
    });

    // 跳楼后应渲染 #595..#614，并在 #595 上方展示 394 层的中间空洞加载器。
    expect(dialog.querySelector('[data-enhanced-floor="600"]')).toBeTruthy();
    expect(dialog.querySelector('[data-enhanced-floor="595"]')).toBeTruthy();
    expect(dialog.querySelector('[data-enhanced-floor="614"]')).toBeTruthy();
    const gapEl = dialog.querySelector<HTMLElement>('[data-enhanced-middle-gap="595"]');
    expect(gapEl).toBeTruthy();
    expect(gapEl!.dataset.enhancedGapCount).toBe("394");

    // 模拟用户在 #600 附近向上滚动：设置视口几何使空洞位于视口顶部附近并触发向上滚轮。
    Object.defineProperty(scrollEl, "clientHeight", { value: 600, configurable: true });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(
      makeRect({ top: 0, bottom: 600, height: 600, width: 800, right: 800 })
    );
    vi.spyOn(gapEl!, "getBoundingClientRect").mockReturnValue(
      makeRect({ top: 10, bottom: 44, height: 34, width: 760, right: 760 })
    );

    await act(async () => {
      scrollEl.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, bubbles: true })
      );
      await wait(160);
    });

    // 必须从下往上切片拉取 #575..#594（id 1575..1594），绝不能拉取 #201..#220！
    expect(fetchedPostBatches).toHaveLength(1);
    expect(fetchedPostBatches[0][0]).toBe(1575);
    expect(fetchedPostBatches[0][fetchedPostBatches[0].length - 1]).toBe(1594);
    expect(dialog.querySelector('[data-enhanced-floor="594"]')).toBeTruthy();
    expect(dialog.querySelector('[data-enhanced-floor="575"]')).toBeTruthy();
    // 空洞应上移到 #575 之前，剩余层数缩减为 374。
    const nextGapEl = dialog.querySelector<HTMLElement>('[data-enhanced-middle-gap="575"]');
    expect(nextGapEl).toBeTruthy();
    expect(nextGapEl!.dataset.enhancedGapCount).toBe("374");

    // 校验 DOM 中根楼层严格按楼层号升序排列（200 -> 575..594 -> 595..614）。
    const floorOrder = Array.from(
      dialog.querySelectorAll<HTMLElement>(".lindo-enhanced-comments > [data-enhanced-floor]")
    ).map((el) => Number(el.dataset.enhancedFloor));
    expect(floorOrder.indexOf(200)).toBeLessThan(floorOrder.indexOf(575));
    expect(floorOrder.indexOf(575)).toBeLessThan(floorOrder.indexOf(594));
    expect(floorOrder.indexOf(594)).toBeLessThan(floorOrder.indexOf(595));
    expect(floorOrder.indexOf(595)).toBeLessThan(floorOrder.indexOf(600));

    // 点击底部「加载更多评论 ↓」应继续向后拉取 #615..#634，而不是请求 /n/- page=1。
    const loadMoreBtn = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("button")
    ).find((btn) => btn.textContent?.includes("加载更多评论"))!;
    expect(loadMoreBtn).toBeTruthy();
    await act(async () => {
      loadMoreBtn.click();
      await wait(120);
    });

    expect(fetchedPostBatches).toHaveLength(2);
    expect(fetchedPostBatches[1][0]).toBe(1615);
    expect(fetchedPostBatches[1][fetchedPostBatches[1].length - 1]).toBe(1634);
    expect(dialog.querySelector('[data-enhanced-floor="634"]')).toBeTruthy();
    expect(nestedPagesRequested).toEqual([0]);
  });
});
