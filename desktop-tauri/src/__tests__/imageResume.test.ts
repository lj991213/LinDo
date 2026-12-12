import { it, expect, vi, afterEach } from "vitest";
import { prepareCookedHtml } from "../lib/cooked";
import { observeCookedForumImages } from "../lib/forumMedia";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invoke.mockReset();
});
function mount(url: string) {
  const el = document.body.appendChild(document.createElement("div"));
  el.innerHTML = prepareCookedHtml('<img width="320" height="120" src="' + url + '">');
  const img = el.querySelector("img")!;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
    width: 320,
    height: 120,
    top: 50,
    bottom: 170,
    right: 320,
    left: 0,
  } as DOMRect);
  return { img, el };
}
it("does not replay a rejected bridge image after focus, online, or restored quote HTML", async () => {
  const { el } = mount("https://linux.do/uploads/rate-limited-fixture.png");
  invoke.mockResolvedValue({ status: 429 });
  const stop = observeCookedForumImages(el);
  await vi.waitFor(() => expect(el.querySelector("button.lindo-retry-image")).toBeTruthy());
  stop();
  el.innerHTML = el.innerHTML;
  const detach = observeCookedForumImages(el);
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(1);
  detach();
});
it("reconciles a missed CDN load on focus without a new request", () => {
  const { img, el } = mount("https://cdn3.ldstatic.com/a.png");
  const stop = observeCookedForumImages(el);
  Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 320 } });
  window.dispatchEvent(new Event("focus"));
  expect(img.classList.contains("lindo-img-loaded")).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  stop();
});
it("exposes an inline recovery action for a stalled visible image and accepts late success", () => {
  vi.useFakeTimers();
  const { img, el } = mount("https://cdn3.ldstatic.com/b.png");
  const stop = observeCookedForumImages(el);
  vi.advanceTimersByTime(30000);
  expect(el.querySelector("button")?.textContent).toContain("重试");
  img.dispatchEvent(new Event("load"));
  expect(el.querySelector("button")).toBeNull();
  stop();
});
it("keeps an inline retry owned by the current reader after a failure", () => {
  vi.useFakeTimers();
  const { img, el } = mount("https://cdn3.ldstatic.com/retry.png");
  const stop = observeCookedForumImages(el);
  img.dispatchEvent(new Event("error"));
  el.querySelector("button")!.click();
  expect(el.querySelector("img")?.classList.contains("lindo-img-loading")).toBe(true);
  stop();
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(20000);
  expect(el.querySelector("button")).toBeNull();
});
it("restores a working retry button after quote HTML is recreated", () => {
  const { img, el } = mount("https://cdn3.ldstatic.com/quote-error.png");
  const stop = observeCookedForumImages(el);
  img.dispatchEvent(new Event("error"));
  el.innerHTML = el.innerHTML;
  const second = observeCookedForumImages(el);
  el.querySelector("button")!.click();
  expect(el.querySelector("img")!.classList.contains("lindo-img-loading")).toBe(true);
  expect(el.querySelector("button")).toBeNull();
  second();
  stop();
});
it("rehydrates a revoked blob in a cached quote via the original bridge", async () => {
  const { img, el } = mount("https://linux.do/uploads/quote-evicted.png");
  img.removeAttribute("data-lindo-loading");
  img.removeAttribute("data-lindo-src");
  img.className = "lindo-img-loaded";
  img.src = "blob:expired";
  invoke.mockResolvedValueOnce({ status: 429 });
  const stop = observeCookedForumImages(el);
  await vi.waitFor(() => expect(el.querySelector("button")).toBeTruthy(), { timeout: 200 });
  expect(invoke).toHaveBeenCalledTimes(1);
  stop();
});
it("rejoins a pending request after expanding and collapsing the quote", async () => {
  const { el } = mount("https://linux.do/uploads/quoted.png");
  let finish!: (payload: any) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const stop = observeCookedForumImages(el);
  el.innerHTML = el.innerHTML;
  const cleanup = observeCookedForumImages(el);
  finish({ status: 404 });
  await vi.waitFor(() => expect(el.querySelector("img")?.classList.contains("lindo-img-error")).toBe(true));
  expect(invoke).toHaveBeenCalledTimes(1);
  cleanup();
  stop();
});
