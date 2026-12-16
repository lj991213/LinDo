// @vitest-environment jsdom
import React, {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {beforeEach, afterEach, expect, it, vi} from "vitest";
import {DiagnosticEntry} from "../components/FeatureControls";
import {clearDiagEntries, diagLog, recordBreadcrumb} from "../lib/diagnostics";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({invoke}));
vi.mock("@tauri-apps/api/app", () => ({getVersion: async () => "1.1.62"}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const opened = vi.fn();
const chat = {id: 42, chatable_type: "DirectMessage", chatable: {group: false, users: [{username: "jedilus"}]}};
const ok = (data: unknown) => ({status: 200, body: JSON.stringify(data)});
const args = (name: string) => invoke.mock.calls.filter(call => call[0] === name).map(call => call[1]);
const render = (user = "alice") => act(() => root.render(React.createElement(DiagnosticEntry, {
  authorized: !!user, user, onChat: opened
})));
const click = async (label: string) => {
  const el = Array.from(document.querySelectorAll("button")).find(btn => btn.textContent === label);
  expect(el, label).toBeTruthy();
  await act(async () => el!.click());
};
const checkbox = () => document.querySelector<HTMLInputElement>('input[type=checkbox]');

beforeEach(() => {
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")!);
  opened.mockReset();
  clearDiagEntries();
  diagLog("WARN", "NETWORK", "Bridge", "HTTP 429 cf_clearance=do-not-share");
  invoke.mockReset().mockImplementation(async (cmd, payload) => {
    if (cmd === "get_diag_runtime_snapshot") return {sessionGeneration: 19};
    if (cmd === "export_diagnostic_log") return "some.log";
    if (cmd === "site_request") return ok(payload.url.endsWith("/direct-message-channels") ? {channel:chat} : {message_id:20});
    if (cmd === "site_upload") return ok({id:17, url:"https://linux.do/uploads/default/x.txt", original_filename:"log.txt"});
    throw new Error("Unexpected command");
  });
});
afterEach(() => act(() => root.unmount()));

it("preselects sharing, honours opt-out and hides sharing for guests and placeholder accounts", async () => {
  render();
  invoke.mockClear(); // clearDiagEntries also clears the native startup ring
  await click("导出日志");
  expect(checkbox()?.checked).toBe(true);
  expect(document.body.textContent).not.toContain("全部分类");
  expect(document.body.textContent).not.toContain("获得附件链接");
  // Clicking inside the compact card body/padding must never dismiss the dialog
  const body = document.querySelector<HTMLElement>(".lindo-settings-confirm-body")!;
  expect(body).toBeTruthy();
  await act(async () => body.click());
  expect(document.querySelector('dialog[aria-label="导出日志？"]')).toBeTruthy();
  await click("取消");
  expect(invoke).not.toHaveBeenCalled();
  await click("导出日志");
  expect(checkbox()?.checked).toBe(true);
  act(() => checkbox()!.click());
  expect(checkbox()?.checked).toBe(false);
  await click("导出");
  expect(args("export_diagnostic_log")).toHaveLength(1);
  for (const user of ["", "linuxdo_user"]) {
    render(user);
    await click("导出日志");
    expect(checkbox()).toBeNull();
    await click("取消");
  }
  expect(args("site_request")).toHaveLength(0);
});
it.each(["alice", "Jedilus"])("shares the redacted file only after confirmation from %s and opens the verified chat", async (user) => {
  render(user);
  await click("导出日志");
  expect(document.body.textContent).toContain("导出并发给 @jedilus");
  expect(checkbox()?.checked).toBe(true);
  await click("导出并发送");
  const report = args("export_diagnostic_log")[0].content;
  expect(report).toContain("HTTP 429");
  expect(report).not.toContain("do-not-share");
  expect(args("site_upload")).toHaveLength(1);
  expect(Buffer.from(args("site_upload")[0].dataBase64, "base64").toString()).toBe(report);
  expect(args("site_request").map(p => p.url)).toEqual([
    "https://linux.do/chat/api/direct-message-channels", "https://linux.do/chat/42.json"
  ]);
  expect(args("site_request")[0].form).toEqual({"target_usernames[]":"jedilus"});
  expect(args("site_request")[1].form["upload_ids[]"]).toBe("17");
  for (const p of [...args("site_request"), ...args("site_upload")]) {
    expect(p.expectedSession).toEqual({username:user, generation:19});
  }
  expect(opened).toHaveBeenCalledExactlyOnceWith(42);
});
it.each([
  [ok({channel:{...chat, chatable:{group:false, users:[]}}}), "已导出，未发送"],
  [ok({channel:{...chat, chatable_type:"Category"}}), "已导出，未发送"],
  [ok({channel:{...chat, chatable:{group:true, users:[{username:"jedilus"}]}}}), "已导出，未发送"],
  [ok({channel:{...chat, chatable:{group:false, users:[{username:"other"}]}}}), "已导出，未发送"],
  [{status:429, isChallenge:true, body:"Just a moment..."}, "已导出，需完成站点验证后再发送"]
])("does not upload to unverified chats or retry challenges and reports accurate status %#", async (response, expectedNotice) => {
  render();
  await click("导出日志");
  invoke.mockResolvedValueOnce({sessionGeneration:19}).mockResolvedValueOnce("file.log").mockResolvedValueOnce(response);
  await click("导出并发送");
  expect(args("site_request")).toHaveLength(1);
  expect(args("site_upload")).toHaveLength(0);
  expect(opened).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(expectedNotice);
  expect(document.body.textContent).not.toContain("请查看聊天");
});

it("distinguishes account switch, missing snapshot and unconfirmed message delivery", async () => {
  render();
  await click("导出日志");
  invoke.mockResolvedValueOnce({}).mockResolvedValueOnce("file.log");
  await click("导出并发送");
  expect(document.body.textContent).toContain("已导出，未发送");
  expect(document.body.textContent).not.toContain("账号已切换");
  expect(document.body.textContent).not.toContain("请查看聊天");

  await click("导出日志");
  invoke.mockResolvedValueOnce({sessionGeneration:19}).mockResolvedValueOnce("file.log")
    .mockRejectedValueOnce("账号已切换，发送已取消");
  await click("导出并发送");
  expect(document.body.textContent).toContain("已导出，账号已切换");
  expect(document.body.textContent).not.toContain("请查看聊天");

  await click("导出日志");
  invoke.mockResolvedValueOnce({sessionGeneration:19}).mockResolvedValueOnce("file.log")
    .mockResolvedValueOnce(ok({channel:chat}))
    .mockResolvedValueOnce(ok({id:17, url:"https://linux.do/uploads/default/x.txt"}))
    .mockResolvedValueOnce({status:502, body:"Bad Gateway"});
  await click("导出并发送");
  expect(document.body.textContent).toContain("已导出，发送未确认，请查看聊天");
});

it("never starts chat after a failed save", async () => {
  render();
  await click("导出日志");
  invoke.mockResolvedValueOnce({sessionGeneration:19}).mockRejectedValueOnce(new Error("disk full"));
  await click("导出并发送");
  expect(args("site_request")).toHaveLength(0);
  expect(args("site_upload")).toHaveLength(0);
  expect(opened).not.toHaveBeenCalled();
});
it("never retries a challenged write, even on a double click", async () => {
  render();
  await click("导出日志");
  invoke.mockResolvedValueOnce({sessionGeneration:19}).mockResolvedValueOnce("file.log")
    .mockResolvedValueOnce(ok({channel:chat})).mockResolvedValueOnce(ok({id:17, url:"https://linux.do/uploads/default/x.txt"}))
    .mockResolvedValueOnce({status:429, isChallenge:true, body:"Just a moment..."});
  const send = [...document.querySelectorAll("button")].find(el => el.textContent === "导出并发送")!;
  await act(async () => {send.click(); send.click();});
  expect(args("export_diagnostic_log")).toHaveLength(1);
  expect(args("site_upload")).toHaveLength(1);
  expect(args("site_request").filter(call => call.url.endsWith("/42.json"))).toHaveLength(1);
  expect(opened).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("已导出，需完成站点验证后再发送");
  expect(document.body.textContent).not.toContain("请查看聊天");
});

it("applies the same rolling range to saved and shared events, native startup, ring and breadcrumbs", async () => {
  const end = Date.now();
  const old = end - 3_600_001;
  const iso = (t: number) => new Date(t).toISOString();
  const clock = vi.spyOn(Date, "now").mockReturnValue(old);
  try {
    diagLog("INFO", "SYSTEM", "Session", "older-session");
    recordBreadcrumb("Nav", "older-step");
    clock.mockReturnValue(old + 1);
    diagLog("WARN", "NETWORK", "CF", "boundary-429");
    recordBreadcrumb("Nav", "current-step");
    clock.mockReturnValue(end);
    render();
    await click("导出日志");
    const rangeChips = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"][aria-label="时间范围"] [role="radio"]')];
    expect(rangeChips().map(b => b.textContent)).toEqual(["全部时间", "近 1 小时", "近 6 小时", "近 24 小时", "近 7 天", "近 30 天"]);
    expect(rangeChips().find(b => b.getAttribute("aria-checked") === "true")?.textContent).toBe("全部时间");
    act(() => { rangeChips().find(b => b.textContent === "近 1 小时")!.click(); });
    invoke.mockResolvedValueOnce({
      sessionGeneration: 19,
      startupLog: iso(old) + " pid=3 older-startup\n" + iso(end) + " pid=4 current-startup",
      nativeDiagRing: ["[" + iso(old) + "] [WARN] [NETWORK/CF] older-ring", "[" + iso(end) + "] [WARN] [NETWORK/CF] current-ring"]
    });
    await click("导出并发送");
    const report = args("export_diagnostic_log")[0].content;
    expect(report).not.toMatch(/older-(session|step|startup|ring)/);
    for (const text of ["boundary-429","current-step","current-startup","current-ring"]) expect(report).toContain(text);
    expect(Buffer.from(args("site_upload")[0].dataBase64, "base64").toString()).toBe(report);
    await click("导出日志");
    expect(rangeChips().find(b => b.getAttribute("aria-checked") === "true")?.textContent).toBe("全部时间");
  } finally {
    clock.mockRestore();
  }
});

it("closes quietly without error toast or sending when user cancels the native Save dialog", async () => {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_diag_runtime_snapshot") return { sessionGeneration: 7 };
    if (cmd === "export_diagnostic_log") throw new Error("CANCELLED");
    return {};
  });
  render();
  await click("导出日志");
  await click("导出并发送");
  expect(document.body.textContent).not.toContain("导出失败");
  expect(opened).not.toHaveBeenCalled();
  expect(args("site_upload")).toHaveLength(0);
});
