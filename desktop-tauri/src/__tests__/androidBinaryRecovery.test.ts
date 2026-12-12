import { it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
const source = fs.readFileSync(
  "../composeApp/src/androidMain/kotlin/do_/linux/lindo/MainActivity.kt",
  "utf8",
);
const js = source.split('private val installBinaryBridgeHelperJs = """')[1].split('""".trimIndent()')[0];
const window: any = { location: { origin: "https://linux.do" } };
let invoke: () => Promise<void>, requests: ReturnType<typeof vi.fn>, result: ReturnType<typeof vi.fn>;
function start(mock: (...args: any[]) => Promise<any>) {
  requests = vi.fn(mock);
  result = vi.fn();
  window.LinDoJsBridge = { onBinaryResult: result };
  delete window.__lindoFetchBinary;
  new Function("window", "fetch", js)(window, requests);
  invoke = () =>
    window.__lindoFetchBinary("media", "https://linux.do/uploads/fixture.png", false, false, 15728640);
}
afterEach(() => {
  vi.useRealTimers();
});
it("Android HTTP 429 not retried", async () => {
  start(async () => ({ ok: false, status: 429 }));
  await invoke();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(result.mock.calls[0][1]).toBe(429);
});
it("Android HTTP 503 challenge should never issue a second request", async () => {
  start(async () => ({ ok: false, status: 503, headers: new Headers({ "cf-mitigated": "challenge" }) }));
  await invoke();
  expect(requests).toHaveBeenCalledTimes(1);
});
it.each([["Retry-After", "10"], ["Content-Type", "text/html"]])("never retries a 503 with %s", async (key, value) => {
  start(async () => ({ ok: false, status: 503, headers: new Headers({ [key]: value }) }));
  await invoke();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(result.mock.calls[0][1]).toBe(503);
});
it("Android header 200 HTML does not go into image payload", async () => {
  start(async () => ({ ok: true, status: 200, headers: new Headers({ "Content-Type": "text/html" }) }));
  await invoke();
  expect(result.mock.calls[0].slice(1)).toEqual([415, "text/html", ""]);
});
it("does not abort a healthy 7 s download or repeat its GET", async () => {
  vi.useFakeTimers();
  start((_url, opts) => new Promise((resolve, reject) => {
    opts.signal.addEventListener("abort", () => reject(Error("timeout")));
    setTimeout(() => resolve({
      ok: true, status: 200, headers: new Headers({ "Content-Type": "image/png" }),
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    }), 7000);
  }));
  const pending = invoke();
  await vi.advanceTimersByTimeAsync(12500);
  await pending;
  expect(requests).toHaveBeenCalledTimes(1);
  expect(result.mock.calls[0][1]).toBe(200);
});
it.each([
  { firstFailure: 5800, retryTime: 5000, status: 200 },
  { firstFailure: 0, retryTime: 3000, status: 200 },
  { firstFailure: 0, retryTime: 5000, status: 0 },
])("shares the Kotlin deadline across attempts ($firstFailure, $retryTime)", async ({ firstFailure, retryTime, status }) => {
  vi.useFakeTimers();
  let calls = 0;
  start(
    (url, opts) =>
      new Promise((resolve, reject) => {
        opts.signal.addEventListener("abort", () => reject(Error("timeout")));
        if (++calls === 1 && firstFailure) setTimeout(() => reject(Error("disconnect")), firstFailure);
        if (calls === 2)
          setTimeout(
            () =>
              resolve({
                ok: true,
                status: 200,
                headers: new Headers({ "Content-Type": "image/png" }),
                arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
              }),
            retryTime,
          );
      }),
  );
  const pending = invoke();
  await vi.advanceTimersByTimeAsync(12500);
  const count = result.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1200);
  await pending;

  expect(result.mock.calls[0][1]).toBe(status);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(count).toBe(1);
  expect(result).toHaveBeenCalledTimes(1);
});
