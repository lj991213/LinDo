import { it, expect, vi, afterEach } from "vitest";
import { prepareCookedHtml } from "../lib/cooked";
import { getDiagEntries } from "../lib/diagnostics";
import {
  clearUploadShortUrlCache,
  discardFailedBlob,
  getCachedUploadShortUrl,
  observeCookedForumImages,
  rememberUploadShortUrl,
} from "../lib/forumMedia";
import { resolveForumAssetUrl } from "../lib/palette";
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
it("collapses a stalled signature without a retry button and restores a late success", () => {
  vi.useFakeTimers();
  const { img, el } = mount("https://cards.example.com/slow.png");
  el.className = "lindo-post-signature";
  el.dataset.postSignature = "1";
  const stop = observeCookedForumImages(el);
  vi.advanceTimersByTime(13000);
  expect(el.hidden).toBe(true);
  expect(el.querySelector("button")).toBeNull();
  expect(getDiagEntries("NETWORK")[0]).toMatchObject({
    tag: "SignatureImage", summary: "签名图片暂不可用，已收起 · host=cards.example.com reason=timeout",
  });
  img.dispatchEvent(new Event("load"));
  expect(el.hidden).toBe(false);
  expect(img.dataset.lindoIconError).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
  stop();
});
it("logs only the host and reason for a failed signature, leaving its text intact", () => {
  const { el, img } = mount("https://cards.example.com/private.png?key=secret");
  el.className = "lindo-post-signature";
  el.dataset.postSignature = "1";
  el.append("签名文字");
  const stop = observeCookedForumImages(el);
  img.dispatchEvent(new Event("error"));
  expect(img.dataset.lindoIconError).toBe("1");
  expect(el.hidden).toBe(false);
  expect(el.textContent).toBe("签名文字");
  expect(getDiagEntries("NETWORK")[0]).toMatchObject({
    tag: "SignatureImage", summary: "签名图片暂不可用，已收起 · host=cards.example.com reason=error",
  });
  stop();
});
it("does not retry a denied signature via the forum bridge or leave an empty divider", async () => {
  const { el } = mount("https://linux.do/uploads/denied-signature.svg");
  el.className = "lindo-post-signature";
  el.dataset.postSignature = "1";
  invoke.mockResolvedValue({ status: 429 });
  const stop = observeCookedForumImages(el);
  await vi.waitFor(() => expect(el.hidden).toBe(true));
  window.dispatchEvent(new Event("online"));
  expect(el.querySelector("button")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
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
it("resolves upload:// short URLs and rejects tauri:// or unknown schemes instead of hitting /tauri://localhost", () => {
  expect(resolveForumAssetUrl("upload://abc123XYZ.png")).toBe(
    "https://linux.do/uploads/short-url/abc123XYZ.png"
  );
  expect(resolveForumAssetUrl("tauri://localhost/")).toBe("");
  expect(resolveForumAssetUrl("file:///etc/passwd")).toBe("");
  expect(resolveForumAssetUrl("javascript:alert(1)")).toBe("");
});
it("reloads Retina srcset candidates and evicts stale uploadShortUrlCache on manual image retry", () => {
  clearUploadShortUrlCache();
  rememberUploadShortUrl(
    "upload://stale777.png",
    "https://linuxdo-uploads.s3.ldstatic.com/original/4X/stale777.png"
  );
  expect(getCachedUploadShortUrl("https://linux.do/uploads/short-url/stale777.png")).toBe(
    "https://linuxdo-uploads.s3.ldstatic.com/original/4X/stale777.png"
  );
  discardFailedBlob(
    "https://linux.do/uploads/short-url/stale777.png",
    "https://linuxdo-uploads.s3.ldstatic.com/original/4X/stale777.png"
  );
  expect(getCachedUploadShortUrl("upload://stale777.png")).toBeNull();

  const fetchSpy = vi.fn(() => Promise.resolve(new Response()));
  vi.stubGlobal("fetch", fetchSpy);
  const el = document.body.appendChild(document.createElement("div"));
  el.innerHTML = prepareCookedHtml(
    '<img width="320" height="120" src="https://cdn3.ldstatic.com/optimized/1x.png" srcset="https://cdn3.ldstatic.com/optimized/1x.png, https://cdn3.ldstatic.com/optimized/2x.png 2x">'
  );
  const img = el.querySelector("img")!;
  const stop = observeCookedForumImages(el);
  img.dispatchEvent(new Event("error"));
  const retryBtn = el.querySelector<HTMLButtonElement>("button.lindo-retry-image")!;
  expect(retryBtn).toBeTruthy();
  retryBtn.click();
  expect(fetchSpy).toHaveBeenCalledWith(
    "https://cdn3.ldstatic.com/optimized/1x.png",
    expect.objectContaining({ cache: "reload", mode: "no-cors" })
  );
  expect(fetchSpy).toHaveBeenCalledWith(
    "https://cdn3.ldstatic.com/optimized/2x.png",
    expect.objectContaining({ cache: "reload", mode: "no-cors" })
  );
  expect(img.getAttribute("srcset")).toContain("2x.png 2x");
  stop();
});
