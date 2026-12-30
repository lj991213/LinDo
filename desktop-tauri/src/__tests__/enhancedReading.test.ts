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
import { clearTopicDetailCache } from "../lib/cache/topicDetailCache";
import { mapDiscoursePostModel } from "../lib/mappers/discourseMappers";
import { resetNotificationReadState } from "../lib/notifications/api";
import { toggleCorePostLike } from "../lib/posts/api";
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

/** 构造 Rust `fetch_nested_topic_tree` 类型化嵌套树响应：主楼 + 7 条根评论，元信息声明共 12 楼。 */
function makeEnhancedFloorTopicPayload() {
  return {
    kind: "nested",
    opPost: {
      id: 101,
      topicId: 777,
      postNumber: 1,
      username: "jedilus",
      displayName: "Jedilus",
      cooked: "<p>主楼增强阅读内容</p>",
      createdAt: "2026-12-15T10:00:00.000Z",
    },
    roots: [2, 3, 4, 5, 6, 7, 8].map((postNumber) => ({
      id: 100 + postNumber,
      topicId: 777,
      postNumber,
      username: `user${postNumber}`,
      displayName: `用户${postNumber}`,
      cooked: `<p>第 ${postNumber} 楼内容</p>`,
      replyToPostNumber: 1,
      replyCount: 0,
      directReplyCount: 0,
      children: [],
      createdAt: "2026-12-16T10:00:00.000Z",
    })),
    meta: {
      title: "增强阅读测试话题",
      postsCount: 12,
      highestPostNumber: 12,
      categoryId: 4,
      categoryName: "开发调优",
      tags: ["测试"],
      validReactions: ["heart"],
      bookmarked: false,
      opUsername: "jedilus",
    },
    posts: [],
    streamIds: [],
    hasMoreRoots: false,
    page: 0,
  };
}

// ==================== 数据层单元测试 ====================
describe("enhancedReading parsing, tree building and poll helpers", () => {
  // 验证嵌套树响应中的主楼、子回复、元信息与投票字段都能被正确解析。
  it("parses nested /n/- topic payloads with metadata and child trees", () => {
    const parsed = parseEnhancedTopicPayload(
      {
        kind: "nested",
        opPost: {
          id: 101,
          postNumber: 1,
          username: "jedilus",
          cooked: "<p>主楼</p>",
        },
        roots: [
          {
            id: 202,
            postNumber: 2,
            username: "bob",
            cooked: "<p>第一层</p>",
            directReplyCount: 2,
            children: [
              {
                id: 203,
                postNumber: 3,
                username: "carol",
                cooked: "<p>第二层</p>",
                children: [],
              },
            ],
          },
        ],
        meta: {
          title: "增强阅读测试话题",
          postsCount: 4,
          highestPostNumber: 4,
          categoryId: 4,
          tags: ["测试", "增强阅读"],
          validReactions: ["heart", ":heart:", "+1"],
          bookmarked: true,
          bookmarkId: 88,
          opUsername: "jedilus",
        },
        hasMoreRoots: true,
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

  // 验证私信等不支持树形接口的话题能降级为标准话题 DTO。
  it("falls back to flat standard topic payloads", () => {
    const parsed = parseEnhancedTopicPayload(
      {
        kind: "flat",
        meta: {
          title: "普通响应",
          postsCount: 2,
          highestPostNumber: 2,
          tags: [],
          bookmarked: false,
          validReactions: [],
        },
        opPost: { id: 11, postNumber: 1, username: "op", cooked: "<p>OP</p>" },
        posts: [
          {
            id: 12,
            postNumber: 2,
            username: "replier",
            cooked: "<p>flat reply</p>",
          },
        ],
        streamIds: [11, 12],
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

  // 验证服务端未提供 directReplyCount 时不把回复数误判为 0。
  it("distinguishes missing/null/empty directReplyCount from an explicit zero", () => {
    const nodes = parseEnhancedNestedChildren(
      [
        { id: 1, postNumber: 2, username: "a", cooked: "<p>a</p>", replyCount: 5 },
        {
          id: 2,
          postNumber: 3,
          username: "b",
          cooked: "<p>b</p>",
          directReplyCount: null,
          replyCount: 3,
        },
        {
          id: 3,
          postNumber: 4,
          username: "c",
          cooked: "<p>c</p>",
          directReplyCount: "",
          replyCount: 2,
        },
        {
          id: 4,
          postNumber: 5,
          username: "d",
          cooked: "<p>d</p>",
          directReplyCount: 0,
          replyCount: 9,
          children: [
            { id: 5, postNumber: 6, username: "e", cooked: "<p>e</p>" },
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

  // 验证 mapDiscoursePostModel 正确解析投票截止时间与权限字段。
  it("parses poll close and canVote fields through mapDiscoursePostModel", () => {
    const fromClosed = mapDiscoursePostModel(
      {
        id: 9,
        postNumber: 2,
        username: "pollmaker",
        cooked: "<p>poll</p>",
        polls: [
          {
            name: "pick",
            type: "regular",
            status: "open",
            close: "2026-12-31T00:00:00.000Z",
            canVote: false,
            options: [{ id: "1", html: "A", votes: 1 }],
            voters: 1,
          },
        ],
      },
      777
    );
    const fromOpen = mapDiscoursePostModel(
      {
        id: 10,
        postNumber: 3,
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

    expect(fromClosed.polls[0].close).toBe("2026-12-31T00:00:00.000Z");
    expect(fromClosed.polls[0].canVote).toBe(false);
    expect(fromOpen.polls[0].canVote).toBe(true);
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

  // 验证单挂钟 topicTimeMs（绝不按可见楼层数叠加注水）、重试上限、成功推进与 drop 不回调 onReported。
  it("reports single wall-clock topicTimeMs, retries up to limit, and skips onReported after drop", async () => {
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
      // 2 个楼层同时可见 2 秒：挂钟 topicTimeMs 严格为 2_000（绝非 4_000）
      expect(batches[0]).toMatchObject({
        topicTimeMs: 2_000,
        timings: { 2: 2_000, 3: 2_000 },
        isPresent: true,
      });
      expect(reportedFloors).toEqual([]);

      outcome = "ok";
      now = 2_500;
      await tracker.flush(now);
      expect(batches).toHaveLength(2);
      expect(batches[1].timings).toEqual({ 2: 2_500, 3: 2_500 });
      expect(batches[1].topicTimeMs).toBe(2_500);
      expect(reportedFloors).toEqual([2, 3]);

      tracker.setVisible(3, false);
      now = 7_500;
      await tracker.flush(now);
      expect(batches).toHaveLength(3);
      expect(batches[2].timings).toEqual({ 2: 5_000 });
      expect(batches[2].topicTimeMs).toBe(5_000);
      expect(reportedFloors).toEqual([2, 3, 2]);

      outcome = "drop";
      tracker.setVisible(3, true);
      now = 10_000;
      await tracker.flush(now);
      expect(batches).toHaveLength(4);
      expect(batches[3].timings).toEqual({ 2: 2_500, 3: 2_500 });
      expect(batches[3].topicTimeMs).toBe(2_500);
      expect(reportedFloors).toEqual([2, 3, 2]);

      await tracker.flush(now);
      expect(batches).toHaveLength(4);
    } finally {
      await tracker.stop();
    }
  });

  // 验证对齐官方 Discourse screen-track.js：超过 3 分钟无滚动/交互自动暂停计时，且 60s 后 isPresent 降为 false。
  it("pauses dwell after 3 minutes of inactivity and drops after max retries", async () => {
    let now = 0;
    const batches: TimingBatchPayload[] = [];
    const tracker = createEnhancedReadTracker({
      topicId: 888,
      thresholdMs: ENHANCED_READ_THRESHOLD_MS,
      flushIntervalMs: 3_600_000,
      now: () => now,
      isDocumentVisible: () => true,
      sendBatch: async (batch) => {
        batches.push(batch);
        return "retryable";
      },
    });
    tracker.start();
    try {
      tracker.setVisible(5, true);
      now = 2_000;
      tracker.tick(now);
      expect(tracker.getDwellSnapshot()[5]).toBe(2_000);

      // 空闲超过 3 分钟后不继续累计停留时长
      now = 185_000;
      tracker.tick(now);
      expect(tracker.getDwellSnapshot()[5]).toBe(2_000);

      // 连续 3 次 retryable（首次 + 2 次重试）后自动丢弃，不再无限重放
      await tracker.flush(now);
      expect(batches[0].isPresent).toBe(false);
      await tracker.flush(now);
      await tracker.flush(now);
      expect(batches).toHaveLength(3);
      await tracker.flush(now);
      expect(batches).toHaveLength(3);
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

  // 验证核心点赞接口：未点赞与已点赞均通过 discourse_call(toggle_core_post_like) 传递 currentlyLiked 状态并映射返回楼层。
  it("toggleCorePostLike sends POST when unliked and DELETE when already liked", async () => {
    const requests: any[] = [];
    mockIPC((cmd, args: any) => {
      if (cmd === "discourse_call" && args?.op === "toggle_core_post_like") {
        requests.push(args);
        return {
          ok: true,
          reacted: !args.params?.currentlyLiked,
          post: {
            id: 999,
            postNumber: 2,
            topicId: 777,
            username: "bob",
            cooked: "<p>ok</p>",
          },
        };
      }
      return {};
    });

    const likedPost = await toggleCorePostLike(999, false);
    expect(requests).toHaveLength(1);
    expect(requests[0].op).toBe("toggle_core_post_like");
    expect(requests[0].params).toMatchObject({
      scope: "desktop",
      postId: 999,
      currentlyLiked: false,
    });
    expect(likedPost).toMatchObject({ id: 999, postNumber: 2, topicId: 777, username: "bob", cookedHtml: "<p>ok</p>" });

    requests.length = 0;
    const unlikedPost = await toggleCorePostLike(999, true);
    expect(requests).toHaveLength(1);
    expect(requests[0].op).toBe("toggle_core_post_like");
    expect(requests[0].params).toMatchObject({
      scope: "desktop",
      postId: 999,
      currentlyLiked: true,
    });
    expect(unlikedPost).toMatchObject({ id: 999, postNumber: 2, topicId: 777, username: "bob", cookedHtml: "<p>ok</p>" });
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
    const savedPins: any[][] = [];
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
      kind: "nested",
      opPost: {
        id: 101,
        topicId: 777,
        postNumber: 1,
        username: "jedilus",
        displayName: "Jedilus",
        cooked: "<p>主楼增强阅读内容</p>",
        createdAt: "2026-12-15T10:00:00.000Z",
      },
      roots: [
        {
          id: 202,
          topicId: 777,
          postNumber: 2,
          username: "bob",
          displayName: "Bob",
          cooked: "<p>第一条评论内容</p>",
          replyToPostNumber: 1,
          replyCount: 0,
          directReplyCount: 0,
          children: [],
          createdAt: "2026-12-16T10:00:00.000Z",
        },
      ],
      meta: {
        title: "增强阅读测试话题",
        postsCount: 3,
        highestPostNumber: 3,
        categoryId: 4,
        categoryName: "开发调优",
        tags: ["测试"],
        validReactions: ["heart", "+1"],
        bookmarked: false,
        opUsername: "jedilus",
      },
      posts: [],
      streamIds: [],
      hasMoreRoots: false,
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
        if (cmd === "save_pinned_topics") {
          savedPins.push(args.topics);
          return {};
        }
        if (cmd === "save_preferences") {
          savedPrefsLog.push(args?.preferences);
          return {};
        }
        if (cmd === "discourse_call") {
          const op = String(args?.op || "");
          if (op === "fetch_topic_feed") {
            return {
              topics: [{
                id: topicSummary.id,
                title: topicSummary.title,
                slug: "enhanced-777",
                postsCount: topicSummary.posts_count,
                highestPostNumber: topicSummary.highest_post_number,
                categoryId: topicSummary.category_id,
                views: topicSummary.views,
                tags: topicSummary.tags,
                createdAt: topicSummary.created_at,
                lastPostedAt: topicSummary.last_posted_at,
                originalPoster: { userId: 42, username: "jedilus", name: "Jedilus", avatarTemplate: "" },
              }],
              hasMore: false,
            };
          }
          if (op === "fetch_topic_detail" && args?.params?.topicId === 777) {
            return {
              id: topicDetail.id,
              title: topicDetail.title,
              postsCount: topicDetail.posts_count,
              highestPostNumber: topicDetail.highest_post_number,
              lastReadPostNumber: topicDetail.last_read_post_number,
              categoryId: topicDetail.category_id,
              tags: topicDetail.tags,
              stream: topicDetail.post_stream.stream,
              posts: topicDetail.post_stream.posts.map((p: any) => ({
                id: p.id,
                topicId: p.topic_id,
                postNumber: p.post_number,
                username: p.username,
                name: p.name,
                cooked: p.cooked,
                replyToPostNumber: p.reply_to_post_number ?? null,
                createdAt: p.created_at,
              })),
            };
          }
          if (op === "fetch_nested_topic_tree" && args?.params?.topicId === 777) {
            return nestedTree;
          }
          if (op === "fetch_current_session") {
            return {
              authenticated: true,
              currentUser: {
                id: 42,
                username: "jedilus",
                name: "Jedilus",
                avatarTemplate: "",
                trustLevel: 3,
              },
            };
          }
          if (op === "fetch_site_categories") return { source: "site", canCreateTag: null, categories: [], rawRoot: {} };
          if (op === "fetch_notifications_page") return { items: [], nextPageUrl: null, avatarWarmups: [] };
          if (op === "fetch_chat_channels") return { rawRoot: { direct_message_channels: [], public_channels: [], tracking: { channel_tracking: {} } } };
          return {};
        }
        if (cmd !== "site_request") return {};
        const url = new URL(args.url);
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
    const readingGroupToggle =
      host.querySelector<HTMLButtonElement>('[data-testid="settings-group-toggle-reading"]') ?? null;
    expect(readingGroupToggle).toBeTruthy();
    await click(readingGroupToggle);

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

    const toolbar = modal!.querySelector<HTMLElement>('header [role="toolbar"]')!;
    await click(toolbar.querySelector('[title="固定到侧边栏"]'));
    expect(savedPins.at(-1)).toMatchObject([{
      topicId: 777, title: topicSummary.title, categoryName: "开发调优", tags: ["测试"],
      authorUsername: nestedTree.opPost.username,
    }]);
    await click(toolbar.querySelector('[title="取消固定"]'));
    expect(savedPins.at(-1)).toEqual([]);
    await click(toolbar.querySelector('[title="更多操作"]'));
    expect(modal!.textContent).toContain("复制链接");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(modal!.isConnected).toBe(true);
    expect(modal!.textContent).not.toContain("复制链接");
    await click(toolbar.querySelector('[title="收藏主帖"]'));
    expect(document.querySelector('[aria-label="添加书签"]')).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[aria-label="添加书签"]')).toBeNull();
    expect(modal!.isConnected).toBe(true);
    await click(modal!.querySelector('[data-enhanced-footer="bookmark"]'));
    expect(document.querySelector('[aria-label="添加书签"]')).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[aria-label="添加书签"]')).toBeNull();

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

  it("preserves rememberedFloor on bare linked topics and goes back through linked topics and floors", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    mockWindows("main");
    const currentUser = { userId: 42, id: 42, username: "reader", displayName: "Reader", trustLevel: 3 };
    const visits: number[] = [];
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    const scrolled: string[] = [];
    HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.dataset.enhancedFloor ?? ""); };
    mockIPC((cmd, args: any) => {
      if (cmd === "bootstrap_state") return {
        platform: "macos", isAuthorized: true,
        state: {
          currentUser,
          preferences: { autoOpenFirstTopic: false, enhanceReading: true, rememberReadingFloor: true },
          lastViewedFloorsByOwner: { reader: "3426280:4" },
        },
      };
      if (cmd !== "discourse_call") return {};
      const { op, params } = args;
      if (op === "fetch_current_session") return { authenticated: true, currentUser };
      if (op === "fetch_site_categories") return { source: "site", categories: [], rawRoot: {} };
      if (op === "fetch_topic_feed") return {
        topics: [{
          id: 3426279, title: "话题 3426279", slug: "topic-3426279", postsCount: 12, replyCount: 11,
          views: 120, likeCount: 8, highestPostNumber: 12, categoryId: 4, tags: ["测试"],
          createdAt: "2026-12-20T05:00:00.000Z", lastPostedAt: "2026-12-20T06:00:00.000Z",
          originalPoster: { userId: 42, username: "reader", name: "Reader", avatarTemplate: "" },
        }],
        hasMore: false,
      };
      if (op === "fetch_notifications_page") return { items: [] };
      if (op === "fetch_chat_channels") return { rawRoot: { direct_message_channels: [], public_channels: [] } };
      if (op === "fetch_nested_topic_tree" || op === "fetch_topic_detail") {
        const id = params.topicId;
        const data = makeEnhancedFloorTopicPayload();
        data.meta.title = "话题 " + id;
        data.opPost.topicId = id;
        data.opPost.cooked = '<p><a href="https://linux.do/t/' + id + '/3">跳到三楼</a></p>';
        data.roots.forEach((post) => { post.topicId = id; });
        data.roots[1].cooked = '<p><a href="/t/topic/' + (id + 1) + '">查看下一篇无显式楼层</a></p>';
        data.roots[2].cooked = '<p><a href="/t/topic/' + (id + 1) + '/3">查看再下一篇指定三楼</a></p>';
        if (op === "fetch_topic_detail") return {
          ...data.meta,
          id,
          fancyTitle: "话题 " + id + " :rocket:",
          hasSummary: true,
          stream: [101, ...data.roots.map((p) => p.id)],
          posts: [data.opPost, ...data.roots],
        };
        visits.push(id);
        return data;
      }
      return {};
    }, { shouldMockEvents: true });
    const dialog = () => document.querySelector<HTMLElement>("[data-enhanced-reading-dialog]")!;
    const click = async (selector: string) => {
      const control = dialog().querySelector<HTMLElement>(selector);
      expect(control, selector).toBeTruthy();
      await act(async () => { control!.click(); });
    };
    const settle = async () => act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    try {
      host = document.body.appendChild(document.createElement("div"));
      root = createRoot(host);
      await act(async () => { root!.render(React.createElement(App)); });
      await settle();
      const feedRow = document.querySelector<HTMLElement>('[data-topic-id="3426279"]');
      expect(feedRow).toBeTruthy();
      await act(async () => { feedRow!.click(); });
      await settle();
      expect(dialog().querySelector("h2")?.classList.contains("lindo-topic-headline")).toBe(false);
      expect(dialog().querySelector("h2")?.textContent).toContain("话题 3426279");
      expect(dialog().querySelector('[aria-label="AI 话题总结"]')).toBeTruthy();
      expect(dialog().querySelector('[aria-label="返回上一话题"]')).toBeNull();
      await click('[data-enhanced-floor="1"] a');
      expect(scrolled.at(-1)).toBe("3");
      await click('[data-enhanced-footer="reply"]');
      const draft = dialog().querySelector<HTMLTextAreaElement>("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "返回后继续写");
        draft.dispatchEvent(new Event("input", { bubbles: true }));
      });
      // Bare topic link without explicit floor restores topic 3426280's rememberedFloor (#4) instead of forcing #1.
      await click('[data-enhanced-floor="3"] a');
      await settle();
      expect(dialog().querySelector("h2")?.textContent).toContain("话题 3426280");
      expect(scrolled.at(-1)).toBe("4");
      await click('[data-enhanced-floor="4"] a');
      await settle();
      expect(dialog().querySelector("h2")?.textContent).toContain("话题 3426281");
      expect(scrolled.at(-1)).toBe("3");
      await click('[aria-label="返回上一话题"]');
      await settle();
      expect(dialog().querySelector("h2")?.textContent).toContain("话题 3426280");
      await click('[aria-label="返回上一话题"]');
      await settle();
      expect(dialog().querySelector("h2")?.textContent).toContain("话题 3426279");
      expect(scrolled.at(-1)).toBe("3");
      expect(dialog().querySelector("textarea")?.value).toBe("返回后继续写");
      await click('[aria-label="返回上一位置"]');
      expect(scrolled.at(-1)).toBe("1");
      expect(dialog().querySelector('[aria-label^="返回上一"]')).toBeNull();
      expect(visits).toEqual([3426279, 3426280, 3426281, 3426280, 3426279]);
      await click('[aria-label="关闭增强阅读"]');
      expect(dialog()).toBeNull();
    } finally {
      if (previousScroll) HTMLElement.prototype.scrollIntoView = previousScroll;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  async function openReader(overrides: Partial<React.ComponentProps<typeof EnhancedReadingModal>> = {}) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    const props = {
      topicId: 777, isAuthorized: true, onClose: vi.fn(), onOpenImageLightbox: vi.fn(),
      onInspectUser: vi.fn(), onOpenInAppUrl: vi.fn(), onRequestGuestLogin: vi.fn(),
      onOpenNativeTopic: vi.fn(), onUpdateReaderTypography: vi.fn(), ...overrides,
    };
    await act(async () => { root!.render(React.createElement(EnhancedReadingModal, props)); });
    const dialog = document.querySelector<HTMLElement>('[data-enhanced-reading-dialog]')!;
    const button = (label: string) => Array.from(dialog.querySelectorAll<HTMLButtonElement>("header button"))
      .find((el) => el.title === label || el.getAttribute("aria-label") === label)!;
    const click = async (el: HTMLElement) => act(async () => { el.click(); });
    const byText = (scope: Element, label: string) => Array.from(scope.querySelectorAll("button"))
      .find((el) => el.textContent?.trim() === label)!;
    return { props, dialog, button, click, byText };
  }

  const pointerDown = (target: Element) => act(async () => {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
  });

  it("wraps Tab in both directions and yields keyboard focus to a higher dialog", async () => {
    mockIPC((cmd, args: any) => cmd === "discourse_call" && args.op === "fetch_nested_topic_tree" ? makeEnhancedFloorTopicPayload() : {});
    const { dialog, button } = await openReader({ onBack: vi.fn() });
    const first = button("返回上一话题");
    const last = dialog.querySelector<HTMLButtonElement>('[aria-label="打开原贴"]')!;
    const tab = (shiftKey = false) => {
      const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    last.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(last);

    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    try {
      const input = overlay.appendChild(document.createElement("input"));
      input.focus();
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(input);
    } finally {
      overlay.remove();
    }
    first.focus();
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("focuses the outline, keeps inside presses open and restores focus on outside press or toggle", async () => {
    const data = makeEnhancedFloorTopicPayload();
    data.opPost.cooked = "<h2>概览</h2><h2>开始</h2><h2>进阶</h2>";
    mockIPC((cmd, args: any) => cmd === "discourse_call" && args.op === "fetch_nested_topic_tree" ? data : {});
    const { dialog, button, click } = await openReader();
    const trigger = button("正文目录");
    await click(trigger);
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="关闭正文目录"]')!;
    expect(document.activeElement).toBe(close);
    await pointerDown(close);
    expect(close.isConnected).toBe(true);
    await pointerDown(dialog.querySelector('[data-enhanced-floor="1"]')!);
    expect(close.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
    await click(trigger);
    await pointerDown(trigger);
    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("clears find highlights and the query on outside press and returns focus to Find", async () => {
    mockIPC((cmd, args: any) => cmd === "discourse_call" && args.op === "fetch_nested_topic_tree" ? makeEnhancedFloorTopicPayload() : {});
    const { dialog, button, click } = await openReader();
    const trigger = button("帖内查找");
    const input = () => dialog.querySelector<HTMLInputElement>('input[aria-label="在当前话题内查找"]')!;
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      await click(trigger);
      expect(document.activeElement).toBe(input());
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "楼内容");
        input().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
      const next = dialog.querySelector<HTMLButtonElement>('[aria-label="下一个匹配项"]')!;
      await pointerDown(next);
      await click(next);
      expect(dialog.querySelector('[data-enhanced-floor="3"] mark.is-active')).not.toBeNull();
      await click(dialog.querySelector<HTMLButtonElement>('[aria-label="上一个匹配项"]')!);
      await pointerDown(dialog.querySelector('[data-enhanced-floor="2"] mark.is-active')!);
      expect(dialog.querySelector("mark.lindo-find-hit")).toBeNull();
      expect(document.activeElement).toBe(trigger);
      await click(trigger);
      expect(input().value).toBe("");
      await click(dialog.querySelector<HTMLButtonElement>('[aria-label="关闭帖内查找"]')!);
      expect(document.activeElement).toBe(trigger);
    } finally {
      if (previousScroll) HTMLElement.prototype.scrollIntoView = previousScroll;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("returns from a heading and a #post link via keyboard without dismissing the dialog", async () => {
    const data = makeEnhancedFloorTopicPayload();
    data.opPost.cooked = '<p><a href="#end">末节</a><a href="#post_5">五楼</a></p><h2 id="end">结语</h2>';
    mockIPC((cmd, args: any) => cmd === "discourse_call" && args.op === "fetch_nested_topic_tree" ? data : {});
    const { dialog, click, props } = await openReader();
    const scrolled: string[] = [];
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.dataset.enhancedFloor || this.id); };
    try {
      for (const href of ["#end", "#post_5"]) {
        await click(dialog.querySelector<HTMLElement>('a[href="' + href + '"]')!);
        expect(dialog.querySelector('[aria-label="返回上一位置"]')).toBeTruthy();
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", code: "BracketLeft", ctrlKey: true }));
        });
        expect(dialog.querySelector('[aria-label="返回上一位置"]')).toBeNull();
      }
      expect(scrolled).toEqual(["end", "1", "5", "1"]);
      expect(props.onClose).not.toHaveBeenCalled();
    } finally {
      if (previousScroll) HTMLElement.prototype.scrollIntoView = previousScroll;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("uses the current enhanced topic for links and login, and scopes immersive mode, find and Escape to the dialog", async () => {
    mockWindows("main");
    const openUrl = vi.fn();
    mockIPC((cmd, args: any) => {
      if (cmd === "plugin:opener|open_url") openUrl(args.url);
      if (cmd === "discourse_call" && args.op === "fetch_nested_topic_tree") return makeEnhancedFloorTopicPayload();
      return {};
    }, { shouldMockEvents: true });
    const { dialog, button, click, byText, props } = await openReader({ isAuthorized: false });
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const key = (init: KeyboardEventInit) => act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });
    try {
      await click(button("沉浸阅读"));
      expect(dialog.dataset.immersiveReader).toBe("true");
      expect(dialog.querySelector("footer")).toBeNull();
      await click(button("沉浸阅读排版设置"));
      const typography = document.querySelector('[data-testid="immersive-typography-popover"]')!;
      await click(byText(typography, "衬线阅读"));
      await click(byText(typography, "A+"));
      expect(props.onUpdateReaderTypography).toHaveBeenCalledWith({ readerFontStep: 1 });
      expect(dialog.dataset.readerFont).toBe("serif");
      await key({ key: "Escape" });
      expect(typography.isConnected).toBe(false);
      await key({ key: "r", code: "KeyR", ctrlKey: true, altKey: true });
      expect(dialog.dataset.immersiveReader).toBe("false");
      await key({ key: "f", code: "KeyF", metaKey: true });
      const input = dialog.querySelector<HTMLInputElement>("[data-in-topic-find] input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "第 3 楼内容");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
      expect(dialog.querySelector('[data-enhanced-floor="3"] mark.is-active')?.textContent).toBe("第 3 楼内容");
      await key({ key: "Escape" });
      expect(dialog.querySelector("mark.is-active")).toBeNull();
      expect(props.onClose).not.toHaveBeenCalled();
      await click(button("收藏主帖"));
      expect(props.onRequestGuestLogin).toHaveBeenCalledWith("登录后收藏话题", expect.any(String));
      await click(button("更多操作"));
      const more = () => dialog.querySelector('[data-testid="enhanced-reader-more-toolbar"]')!;
      await click(byText(more(), "复制链接"));
      expect(writeText).toHaveBeenCalledWith("https://linux.do/t/topic/777");
      await click(byText(more(), "浏览器打开"));
      expect(openUrl).toHaveBeenCalledWith("https://linux.do/t/topic/777");
      await click(button("更多操作"));
      await click(byText(more(), "打开原贴"));
      expect(props.onOpenNativeTopic).toHaveBeenCalledWith(777, "增强阅读测试话题", 1);
    } finally {
      if (previousScroll) HTMLElement.prototype.scrollIntoView = previousScroll;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("saves the main post bookmark, keeps both buttons in sync and preserves drafts across refresh and retry", async () => {
    mockWindows("main");
    let requests = 0;
    const saves = vi.fn();
    const deletes = vi.fn();
    mockIPC((cmd, args: any) => {
      if (cmd !== "discourse_call") return {};
      if (args.op === "fetch_nested_topic_tree") {
        const data = makeEnhancedFloorTopicPayload();
        requests++;
        if (requests === 2) throw new Error("暂时离线");
        if (requests === 3) data.opPost.cooked = "<p>主楼更新成功</p>";
        return data;
      }
      if (args.op === "save_bookmark") { saves(args.params); return { id: 908 }; }
      if (args.op === "delete_bookmark") deletes(args.params);
      return {};
    }, { shouldMockEvents: true });
    const { dialog, button, click, byText } = await openReader();
    await click(button("收藏主帖"));
    await click(byText(document.body, "保存书签"));
    expect(saves).toHaveBeenCalledWith(expect.objectContaining({ bookmarkableId: 101, bookmarkableType: "Post" }));
    expect(button("编辑主帖书签").getAttribute("aria-pressed")).toBe("true");
    const footer = dialog.querySelector<HTMLButtonElement>('[data-enhanced-footer="bookmark"]')!;
    expect(footer.getAttribute("aria-pressed")).toBe("true");
    expect(footer.getAttribute("aria-label")).toBe("编辑主帖书签");
    await click(footer);
    await click(byText(document.body, "移除书签"));
    expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ bookmarkId: 908 }));
    expect(button("收藏主帖").getAttribute("aria-pressed")).toBe("false");
    await click(dialog.querySelector<HTMLButtonElement>('[data-enhanced-footer="reply"]')!);
    const draft = () => dialog.querySelector<HTMLTextAreaElement>("[data-enhanced-reply-composer] textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft(), "保留我的回复");
      draft().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("刷新当前话题"));
    expect(dialog.textContent).toContain("刷新当前话题失败");
    expect(dialog.textContent).toContain("主楼增强阅读内容");
    expect(draft().value).toBe("保留我的回复");
    await click(button("刷新当前话题"));
    expect(requests).toBe(3);
    expect(dialog.textContent).toContain("主楼更新成功");
    expect(draft().value).toBe("保留我的回复");
  });

  it("keeps the active reply on refresh and uses quick bookmark on the first post even when reading a reply", async () => {
    mockWindows("main");
    const payload = makeEnhancedFloorTopicPayload();
    const targets: number[] = [];
    const saved: number[] = [];
    const removed: number[] = [];
    mockIPC((cmd, args: any) => {
      if (cmd !== "discourse_call") return {};
      if (args.op === "fetch_nested_topic_tree") return payload;
      if (args.op === "fetch_topic_detail") {
        targets.push(args.params.targetPostNumber);
        return {
          id: 777, title: payload.meta.title, postsCount: 12, highestPostNumber: 12,
          stream: [101, ...payload.roots.map((post) => post.id)], posts: [payload.roots[3]],
          hasSummary: true,
        };
      }
      if (args.op === "fetch_topic_ai_summary") return { summary: "摘要内容" };
      if (args.op === "save_bookmark") {
        saved.push(args.params.bookmarkableId);
        return { id: 990 };
      }
      if (args.op === "delete_bookmark") removed.push(args.params.bookmarkId);
      return {};
    }, { shouldMockEvents: true });
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    const scrolled: string[] = [];
    HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.dataset.enhancedFloor ?? ""); };
    try {
      const { dialog, button, click } = await openReader({ quickSilentBookmark: true, defaultImmersiveReader: true });
      expect(dialog.dataset.immersiveReader).toBe("true");
      // Opening directly from floor 1 immediately discovers AI summary capability via background detail metadata.
      expect(button("AI 话题总结")).toBeTruthy();
      expect(targets).toEqual([null]);
      await click(dialog.querySelector<HTMLButtonElement>('[title="楼层导航"]')!);
      const floor = dialog.querySelector<HTMLInputElement>('[aria-label="楼层号"]')!;
      await act(async () => {
        floor.value = "5";
        floor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      expect(scrolled.at(-1)).toBe("5");
      scrolled.length = 0;
      await click(button("刷新当前话题"));
      expect(targets).toEqual([null, 5]);
      expect(scrolled.at(-1)).toBe("5");
      expect(dialog.querySelector('[title="楼层导航"]')?.textContent).toContain("5 / 12 楼");
      await click(button("收藏主帖"));
      expect(saved).toEqual([101]);
      await click(button("取消收藏主帖"));
      expect(removed).toEqual([990]);
      await click(button("AI 话题总结"));
      expect(dialog.textContent).toContain("摘要内容");
      const close = dialog.querySelector<HTMLButtonElement>('[aria-label="关闭 AI 话题总结"]')!;
      await pointerDown(close);
      expect(close.isConnected).toBe(true);
      await pointerDown(dialog.querySelector('[data-enhanced-floor="5"]')!);
      expect(close.isConnected).toBe(false);
      expect(document.activeElement).toBe(button("AI 话题总结"));
      await click(button("AI 话题总结"));
      expect(document.activeElement).toBe(dialog.querySelector('[title="重新获取总结"]'));
      await click(dialog.querySelector<HTMLButtonElement>('[aria-label="关闭 AI 话题总结"]')!);
      expect(document.activeElement).toBe(button("AI 话题总结"));
    } finally {
      if (previousScroll) HTMLElement.prototype.scrollIntoView = previousScroll;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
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
        if (cmd === "discourse_call" && args?.op === "fetch_nested_topic_tree" && args?.params?.topicId === 777) {
          return payload;
        }
        return {};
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
    const postDto = (postNumber: number) => ({
      post: {
        id: 200 + postNumber,
        topicId: 777,
        postNumber,
        username: `user${postNumber}`,
        name: `用户${postNumber}`,
        cooked: `<p>第 ${postNumber} 楼内容</p>`,
        replyToPostNumber: 1,
        createdAt: "2026-12-17T01:00:00.000Z",
      },
    });

    mockIPC(
      async (cmd, args: any) => {
        if (cmd !== "discourse_call") return {};
        const op = String(args?.op || "");
        if (op === "fetch_nested_topic_tree" && args?.params?.topicId === 777) {
          return payload;
        }
        if (op === "fetch_topic_detail" && args?.params?.topicId === 777) {
          return {
            id: 777,
            title: "增强阅读测试话题",
            postsCount: 12,
            highestPostNumber: 12,
            stream: [],
            posts: [],
          };
        }
        if (op === "fetch_post_by_number" && args?.params?.topicId === 777 && args?.params?.postNumber === 10) {
          return floor10Request;
        }
        if (op === "fetch_post_by_number" && args?.params?.topicId === 777 && args?.params?.postNumber === 11) {
          return floor11Request;
        }
        return {};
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
        resolveFloor10!(postDto(10));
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
        resolveFloor11!(postDto(11));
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
    const makeCanonicalPost = (postNumber: number) => ({
      id: 1000 + postNumber,
      topicId: 777,
      postNumber,
      username: `user${postNumber}`,
      name: `用户${postNumber}`,
      cooked: `<p>第 ${postNumber} 楼内容</p>`,
      replyToPostNumber: postNumber === 1 ? null : 1,
      replyCount: 0,
      directReplyCount: 0,
      children: [],
      createdAt: "2026-12-16T10:00:00.000Z",
    });

    const nestedPage0 = {
      kind: "nested",
      opPost: makeCanonicalPost(1),
      // 模拟已浏览到第 200 层（为加快测试仅放关键代表楼层含边界 #200）。
      roots: [2, 198, 199, 200].map(makeCanonicalPost),
      meta: {
        title: "超长贴跳楼回滚测试",
        postsCount: totalFloors,
        highestPostNumber: totalFloors,
        categoryId: 4,
        categoryName: "开发调优",
        tags: ["测试"],
        validReactions: ["heart"],
        bookmarked: false,
      },
      posts: [],
      streamIds: [],
      hasMoreRoots: true,
      page: 0,
    };

    const fetchedPostBatches: number[][] = [];
    const nestedPagesRequested: number[] = [];

    mockIPC(
      async (cmd, args: any) => {
        if (cmd !== "discourse_call") return {};
        const op = String(args?.op || "");
        if (op === "fetch_nested_topic_tree" && args?.params?.topicId === 777) {
          const page = Number(args?.params?.page ?? 0);
          nestedPagesRequested.push(page);
          return nestedPage0;
        }
        if (op === "fetch_topic_detail" && args?.params?.topicId === 777 && args?.params?.targetPostNumber === 600) {
          // 模拟 Discourse 锚点响应：返回完整 stream 与 #595..#614 窗口。
          const posts = Array.from({ length: 20 }, (_, i) => makeCanonicalPost(595 + i));
          return {
            id: 777,
            title: "超长贴跳楼回滚测试",
            postsCount: totalFloors,
            highestPostNumber: totalFloors,
            stream,
            posts,
          };
        }
        if (op === "fetch_posts_by_ids" && args?.params?.topicId === 777) {
          const ids = (Array.isArray(args?.params?.postIds) ? args.params.postIds : [])
            .map((v: any) => Number(v))
            .filter((n: number) => n > 0);
          fetchedPostBatches.push(ids);
          const posts = ids.map((id: number) => makeCanonicalPost(id - 1000));
          return { posts };
        }
        return {};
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
