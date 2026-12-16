import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../lib/api";
import { discourseMessageBus } from "../lib/messageBus";
import { resolveEffectiveViewedFloor } from "../lib/topicReadState";
import { liveTailFloor } from "../lib/topicTailRefresh";
import { useLiveTopicReplies } from "../lib/useLiveTopicReplies";
import type { PostItemModel, TopicDetailModel } from "../lib/types";

const post = (id: number, postNumber: number) => ({ id, postNumber, topicId: 42 }) as PostItemModel;
let detail: TopicDetailModel;
let event: ((data: { type: string }, id: number) => void) | undefined;
let root: Root;
let host: HTMLDivElement;
let atEnd = false;
const subscribe = () => vi.spyOn(discourseMessageBus, "subscribe").mockImplementation((_channel, callback) => {
  event = callback;
  return () => { event = undefined; };
});
const read = () => vi.spyOn(api, "fetchNewTopicReplies").mockResolvedValue([]);
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
function Reader({ enabled, topicId }: { enabled: boolean; topicId: number }) {
  const { notice } = useLiveTopicReplies(topicId, 7, enabled, {
    detail, badges: new Map(), atTail: () => atEnd, update: apply => { detail = apply(detail); },
  });
  return React.createElement("span", null, notice && `${notice.count} 条新回复 → #${notice.first}`);
}
const render = async (enabled = true, topicId = 42) => {
  await act(async () => root.render(React.createElement(Reader, { enabled, topicId })));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  detail = { id: 42, posts: [post(11, 1)], streamIds: [11, 12], postsCount: 3873,
    highestPostNumber: 23689 } as TopicDetailModel;
  atEnd = false;
  subscribe();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("does not poll five briefly opened topics and reconciles only the one still visible", async () => {
  const readPage = read();
  for (let id = 42; id <= 46; id++) {
    detail = { ...detail, id };
    await render(true, id);
    await advance(2_000);
  }
  expect(readPage).not.toHaveBeenCalled();
  await advance(58_000);
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls[0][0]).toBe(46);
});

it("coalesces event bursts, keeps an earlier pagination window intact and identifies the first new reply", async () => {
  vi.spyOn(discourseMessageBus, "topicFallbackNeeded", "get").mockReturnValue(false);
  const readPage = read().mockResolvedValueOnce([post(13, 23692), post(13, 23692), post(14, 23710)]);
  const originalPosts = detail.posts;
  await render();
  for (let i = 0; i < 8; i++) event!({ type: "created" }, i);
  await advance(5000);
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(readPage).toHaveBeenCalledWith(42, 23689, expect.any(Map), undefined);
  expect(detail.posts).toBe(originalPosts);
  expect(detail.streamIds).toEqual([11, 12]);
  expect(detail.postsCount).toBe(3875);
  expect(host.textContent).toBe("2 条新回复 → #23692");
  await advance(190_000);
  expect(readPage).toHaveBeenCalledTimes(2); // one catch-up, then the healthy subscription is sufficient
});

it("polls only the visible reader, catches up after a pause and slows down after an active tail", async () => {
  vi.spyOn(discourseMessageBus, "topicFallbackNeeded", "get").mockReturnValue(true);
  const old = post(12, 23689);
  detail.posts.push(old);
  atEnd = true;
  const readPage = read().mockResolvedValueOnce([post(13, 23700)]);
  await render();
  await advance(59_999);
  expect(readPage).not.toHaveBeenCalled();
  await advance(1);
  expect(detail.posts.at(-2)).toBe(old);
  expect(detail.posts.at(-1)?.postNumber).toBe(23700);
  expect(host.textContent).toBe("");
  await advance(30_000);
  expect(readPage).toHaveBeenCalledTimes(2);
  await render(false);
  await advance(180_000);
  expect(event).toBeUndefined();
  expect(readPage).toHaveBeenCalledTimes(2);
  await render();
  await advance(1200);
  expect(readPage).toHaveBeenCalledTimes(3);
  await advance(59_999);
  expect(readPage).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(readPage).toHaveBeenCalledTimes(4);
});

it("stops in a hidden or offline window and coalesces visibility and online recovery into one read", async () => {
  let hidden = false;
  let online = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  const readPage = read();
  await render();
  await act(async () => { hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
  await advance(180_000);
  expect(event).toBeUndefined();
  await act(async () => {
    online = false;
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advance(180_000);
  expect(readPage).not.toHaveBeenCalled();
  await act(async () => {
    online = true;
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advance(1200);
  expect(readPage).toHaveBeenCalledTimes(1);
});

it("honors the server cooldown despite new events, then stops on verification", async () => {
  const readPage = read().mockRejectedValueOnce(new api.SiteError("限流", { status: 429, retryAfterMs: 180_000 }))
    .mockRejectedValueOnce(new api.SiteError("需要验证", { isVerification: true }));
  await render();
  event!({ type: "created" }, 1);
  await advance(4500);
  event!({ type: "created" }, 2);
  await advance(179_999);
  expect(readPage).toHaveBeenCalledTimes(1);
  await advance(1);
  event!({ type: "created" }, 3);
  await advance(600_000);
  expect(readPage).toHaveBeenCalledTimes(2);
});

it("discards the late response after switching topics and never guesses a sparse tail from reply count", async () => {
  const partial = { ...detail, highestPostNumber: null, streamIds: [11] };
  expect(liveTailFloor(partial)).toBe(0);
  expect(resolveEffectiveViewedFloor({
    rawMaxFloor: 1, posts: partial.posts, streamIds: partial.streamIds,
    detailPostsCount: 3873, detailHighestPostNumber: 23689,
  })).toBe(1);
  let finish!: (posts: PostItemModel[]) => void;
  read().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render();
  event!({ type: "created" }, 1);
  await advance(5000);
  detail = { ...detail, id: 51 };
  await render(true, 51);
  await act(async () => finish([post(13, 24000)]));
  expect(host.textContent).toBe("");
  expect(detail.streamIds).toEqual([11, 12]);
});
