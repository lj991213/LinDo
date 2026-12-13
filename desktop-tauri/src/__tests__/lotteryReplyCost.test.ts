/**
 * @vitest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostItemModel, TopicDetailModel, TopicSummary } from "../lib/types";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async () => () => {}),
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    isMaximized: vi.fn(async () => false),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    onResized: vi.fn(async () => () => {}),
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import {
  extractLotteryReplyCostFromOpHtml,
  fetchTopicDetail,
  hasViewerParticipatedInTopic,
  isLotteryTopicTags,
  resolveTopicReplyCost,
} from "../lib/api";
import { TopicReaderPane } from "../components/TopicReaderPane";
import { ComposerModal } from "../components/ComposerModal";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}

const mounted: Array<{ root: Root; el: HTMLDivElement }> = [];

function mountEl(node: React.ReactElement): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(node);
  });
  mounted.push({ root, el });
  return el;
}

function makePost(id: number, postNumber: number, extra: Partial<PostItemModel> = {}): PostItemModel {
  return {
    id,
    topicId: 3341499,
    postNumber,
    username: postNumber === 1 ? "neo" : `user_${postNumber}`,
    displayName: postNumber === 1 ? "Neo" : `User ${postNumber}`,
    trustLevel: 3,
    isModerator: false,
    isAdmin: false,
    avatarTemplate: "",
    createdAt: "2026-04-12T10:00:00Z",
    cookedHtml: extra.cookedHtml ?? `<p>Post #${postNumber}</p>`,
    likeCount: 0,
    liked: false,
    canEdit: false,
    canDelete: false,
    bookmarked: false,
    acceptedAnswer: false,
    canAcceptAnswer: false,
    replyCount: 0,
    reactions: [],
    boosts: [],
    polls: [],
    ...extra,
  };
}

function makeLotterySummary(overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: 3341499,
    title: "【抽奖】送 10 份周边福利",
    slug: "lottery-topic",
    postsCount: 50,
    highestPostNumber: 50,
    replyCount: 49,
    views: 1200,
    likeCount: 88,
    categoryId: 4,
    categoryName: "福利羊毛",
    categoryColorHex: "F59E0B",
    tags: ["抽奖"],
    pinned: false,
    closed: false,
    archived: false,
    unreadPosts: 0,
    unseen: false,
    bookmarked: false,
    lastReadPostNumber: 1,
    lastPostedAt: "2026-04-12T10:00:00Z",
    createdAt: "2026-04-12T08:00:00Z",
    originalPoster: { userId: 1, username: "neo", name: "Neo", avatarTemplate: "" },
    ...overrides,
  };
}

function makeLotteryDetail(overrides: Partial<TopicDetailModel> = {}): TopicDetailModel {
  const op = makePost(9001, 1, {
    cookedHtml: "<p>参与：回复即可，自动扣 24 社区点数</p>",
  });
  return {
    id: 3341499,
    title: "【抽奖】送 10 份周边福利",
    postsCount: 50,
    highestPostNumber: 50,
    views: 1200,
    likeCount: 88,
    categoryId: 4,
    categoryName: "福利羊毛",
    categoryColorHex: "F59E0B",
    tags: ["抽奖"],
    closed: false,
    archived: false,
    bookmarked: false,
    hasSummary: false,
    opUsername: "neo",
    opDisplayName: "Neo",
    opAvatarTemplate: "",
    posts: [op],
    streamIds: [op.id],
    lastReadPostNumber: 1,
    notificationLevel: 1,
    replyCost: 24,
    viewerParticipated: false,
    participantUsernames: [],
    ...overrides,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ status: 200, body: "{}" });
});

afterEach(() => {
  while (mounted.length > 0) {
    const { root, el } = mounted.pop()!;
    act(() => root.unmount());
    el.remove();
  }
});

describe("Lottery & reply_cost participation hints, confirm dialog, and toast (#171)", () => {
  it("parses reply_cost from API JSON, falls back to Post #1 HTML only on lottery tags, and detects viewer participation", async () => {
    expect(isLotteryTopicTags(["抽奖"])).toBe(true);
    expect(isLotteryTopicTags(["Lottery", "福利"])).toBe(true);
    expect(isLotteryTopicTags(["技术"])).toBe(false);

    // Direct reply_cost wins
    expect(resolveTopicReplyCost(24, ["抽奖"], "<p>免费回复</p>")).toBe(24);

    // Fallback from OP HTML only when lottery tag is present
    expect(
      resolveTopicReplyCost(0, ["抽奖"], "<p>参与：回复即可，自动扣 24 社区点数。</p>")
    ).toBe(24);
    expect(
      extractLotteryReplyCostFromOpHtml("<p>说明：回复后自动扣除 15 社区积分</p>")
    ).toBe(15);
    // Non-lottery topic mentioning points must return 0!
    expect(
      resolveTopicReplyCost(0, ["开发调优"], "<p>参与：回复即可，自动扣 24 社区点数</p>")
    ).toBe(0);

    // End-to-end fetchTopicDetail JSON parsing
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "site_request" && String(args?.url).includes("/t/3341499")) {
        return {
          status: 200,
          body: JSON.stringify({
            id: 3341499,
            title: "Neo 的抽奖帖",
            reply_cost: 24,
            tags: [{ name: "抽奖" }],
            posts_count: 10,
            highest_post_number: 10,
            post_stream: {
              stream: [9001],
              posts: [
                {
                  id: 9001,
                  post_number: 1,
                  username: "neo",
                  cooked: "<p>参与：回复即可，自动扣 24 社区点数</p>",
                },
              ],
            },
            details: {
              participants: [
                { username: "neo", post_count: 1 },
                { username: "LuckyTester", post_count: 1 },
              ],
            },
          }),
        };
      }
      return { status: 200, body: "{}" };
    });

    const parsed = await fetchTopicDetail(3341499, { forceRefresh: true, trackVisit: false });
    expect(parsed.replyCost).toBe(24);
    expect(parsed.participantUsernames).toContain("luckytester");
    expect(
      hasViewerParticipatedInTopic(parsed, { userId: 77, username: "luckytester" })
    ).toBe(true);
    expect(
      hasViewerParticipatedInTopic(parsed, { userId: 88, username: "newcomer" })
    ).toBe(false);
  });

  it("renders Reader quick-reply participation pill states and passes lottery metadata to onOpenComposer", () => {
    const onOpenComposer = vi.fn();
    const baseProps = {
      summary: makeLotterySummary(),
      isLoading: false,
      errorMessage: null,
      targetFloor: null,
      targetJumpNonce: 0,
      onlyOpFilter: false,
      summaryFilter: false,
      isAuthorized: true,
      currentUser: {
        userId: 88,
        username: "tester",
        displayName: "Tester",
        avatarTemplate: "",
        trustLevel: 2,
        unreadNotifications: 0,
        unreadHighPriorityNotifications: 0,
      },
      showBackButton: false,
      onBack: vi.fn(),
      onRefresh: vi.fn(async () => ({})),
      onToggleOnlyOp: vi.fn(),
      onAppendPosts: vi.fn(),
      onOpenComposer,
      onInspectUser: vi.fn(),
      onOpenImageLightbox: vi.fn(),
      onNavigateTopicLink: vi.fn(),
      onRequestGuestLogin: vi.fn(),
      onTriggerVerify: vi.fn(),
      onFloorSeen: vi.fn(),
    };

    // 1. Unparticipated with replyCost = 24
    const el = mountEl(
      React.createElement(TopicReaderPane, {
        ...baseProps,
        detail: makeLotteryDetail({ replyCost: 24, viewerParticipated: false }),
      })
    );
    const quickBtn = el.querySelector<HTMLButtonElement>('[data-testid="reader-quick-reply-btn"]')!;
    expect(quickBtn.textContent).toContain("回复参与 (-24 点)");
    act(() => quickBtn.click());
    expect(onOpenComposer).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "REPLY",
        topicId: 3341499,
        replyCost: 24,
        isLotteryTopic: true,
        hasParticipated: false,
      })
    );

    // 2. Participated with replyCost = 24
    const elParticipated = mountEl(
      React.createElement(TopicReaderPane, {
        ...baseProps,
        detail: makeLotteryDetail({ replyCost: 24, viewerParticipated: true }),
      })
    );
    expect(
      elParticipated.querySelector('[data-testid="reader-quick-reply-btn"]')!.textContent
    ).toContain("✓ 已参与 · -24 点");

    // 3. Free lottery topic (replyCost = 0, tags = ["抽奖"])
    const elFreeLottery = mountEl(
      React.createElement(TopicReaderPane, {
        ...baseProps,
        detail: makeLotteryDetail({ replyCost: 0, viewerParticipated: false }),
      })
    );
    expect(
      elFreeLottery.querySelector('[data-testid="reader-quick-reply-btn"]')!.textContent
    ).toContain("回复参与抽奖");
  });

  it("renders ComposerModal reply lottery banner and gates reply_cost > 0 behind secondary ConfirmDialog", async () => {
    let publishCalls = 0;
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "site_request" && args?.method === "POST" && String(args?.url).endsWith("/posts.json")) {
        publishCalls += 1;
        return {
          status: 200,
          body: JSON.stringify({
            id: 9555,
            topic_id: 3341499,
            post_number: 51,
            username: "tester",
            cooked: "<p>来参与抽奖啦！感谢佬友！</p>",
          }),
        };
      }
      return { status: 200, body: "{}" };
    });

    const onPublished = vi.fn();
    const el = mountEl(
      React.createElement(ComposerModal, {
        request: {
          action: "REPLY",
          topicId: 3341499,
          topicTitle: "【抽奖】送 10 份周边福利",
          replyCost: 24,
          isLotteryTopic: true,
          hasParticipated: false,
        },
        categories: [],
        currentUser: {
          userId: 88,
          username: "tester",
          displayName: "Tester",
          avatarTemplate: "",
          trustLevel: 2,
        },
        onClose: vi.fn(),
        onTopicEdited: vi.fn(),
        onPublished,
        onTriggerVerify: vi.fn(),
      })
    );

    const banner = el.querySelector('[data-testid="composer-reply-lottery-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("🎁 回复本帖将自动消耗 24 社区点数");

    // Type a valid reply (>= 5 chars)
    const textarea = el.querySelector("textarea")!;
    const setTextareaVal = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setTextareaVal.call(textarea, "来参与抽奖啦！感谢佬友！");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Click 发送 -> must open secondary ConfirmDialog instead of publishing immediately!
    const sendBtn = el.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn.click();
    });
    expect(publishCalls).toBe(0);
    const confirmation = document.querySelector<HTMLDialogElement>('dialog[aria-label="确认参与并回复？"]')!;
    expect(confirmation.textContent).toContain("确认参与并回复？");
    expect(confirmation.textContent).toContain("回复本话题将自动扣除 24 社区点数，回复成功即计入参与楼层。");

    // Click 确认并回复 -> executes publishReply!
    const confirmBtn = Array.from(confirmation.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "确认并回复"
    )!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(publishCalls).toBe(1);
    expect(onPublished).toHaveBeenCalledOnce();

    // Verify App.tsx post-publish toast strings
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    expect(appSrc).toContain("`已回复参与（消耗 ${publishedReplyCost} 社区点数）`");
    expect(appSrc).toContain('"已回复参与抽奖"');
  });
});
