import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommunityPanel } from "../components/CommunityPanel";
import { loadApps, recordApp } from "../lib/communityTools";

it("opens the catalog on demand, keeps favorites separate from usage, and isolates accounts", () => {
  const root = createRoot(document.createElement("div"));
  const show = vi.fn();
  const close = vi.fn();
  const render = (username: string) => act(() => {
    root.render(createElement(CommunityPanel, {
      username, channels: [], onClose: close, route: { page: "apps" }, onWeb: show,
    }));
  });
  const click = (name: string) => {
    const button = Array.from(document.querySelectorAll("dialog button")).find(b =>
      (b.getAttribute("aria-label") || b.textContent?.trim()) === name) as HTMLButtonElement;
    expect(button, name).toBeTruthy();
    act(() => button.click());
  };
  const input = (name: string, value: string) => {
    const el = document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    render("reader");
    expect(show).not.toHaveBeenCalled();
    click("通过链接添加");
    const editor = document.querySelector('dialog[aria-label="添加微应用"]')!;
    act(() => { editor.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(close).not.toHaveBeenCalled();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    click("浏览全部微应用");
    expect(show).toHaveBeenCalledWith("https://linux.do/apps");
    click("收藏 LD Hub");
    click("最近使用");
    expect(document.body.textContent).toContain("还没有使用记录");
    click("收藏");
    click("LD Hub");
    expect(show).toHaveBeenLastCalledWith("https://hub.linux.do/");
    click("通过链接添加");
    input("微应用链接", "https://linux.do/apps/clock?token=secret#x");
    input("应用名称", "专注时钟");
    click("添加到收藏");
    expect(localStorage.getItem("lindo.apps.reader")).not.toContain("secret");
    click("专注时钟");
    expect(show).toHaveBeenLastCalledWith("https://linux.do/apps/clock");
    click("管理 专注时钟");
    input("应用名称", "番茄计时");
    click("保存");
    click("最近使用");
    expect(document.body.textContent).toContain("番茄计时");
    click("管理 番茄计时");
    click("移除");
    click("取消");
    expect(document.body.textContent).toContain("番茄计时");
    input("搜索微应用", "unknown");
    expect(document.body.textContent).toContain("没有匹配的应用");
    click("在广场搜索");
    expect(document.body.textContent).toContain("可在官方广场查找更多微应用");
    expect(show).toHaveBeenCalledTimes(3);
    click("清空搜索");
    recordApp("reader", "https://linux.do/apps/clock?temporary=ignored", "原名");
    expect(loadApps("reader")[0].title).toBe("番茄计时");
    click("管理 番茄计时");
    click("移除");
    click("移除");
    expect(loadApps("reader").map(item => item.title)).toEqual(["LD Hub"]);
    input("搜索微应用", "https://linux.do.evil/apps/demo");
    expect(document.body.textContent).toContain("无法识别这个链接");
    input("搜索微应用", "https://linux.do/apps/zen?token=secret");
    click("收藏 zen");
    click("添加到收藏");
    expect(loadApps("reader")[0]).toEqual({
      url: "https://linux.do/apps/zen", title: "zen", favorite: true, opened: false,
    });
    render("");
    expect(document.body.textContent).not.toContain("LD Hub");
    click("收藏");
    expect(document.body.textContent).toContain("还没有收藏");
    expect(show).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem("lindo.apps.reader");
  }
});

it("keeps old bookmarks and aliases across restarts without consuming the 30 recent slots", () => {
  const key = "lindo.apps.legacy";
  const item = { url: "https://linux.do/apps/old", title: "原收藏", favorite: true };
  localStorage.setItem(key, JSON.stringify([item, item, { ...item, url: "https://example.org" }]));
  try {
    expect(loadApps("legacy")).toEqual([{ ...item, opened: true }]);
    for (let i = 0; i < 35; i++) recordApp("legacy", "https://linux.do/apps/" + i);
    expect(loadApps("legacy")).toHaveLength(31);
    recordApp("legacy", item.url, "另一个名字");
    expect(loadApps("legacy")[0]).toEqual({ ...item, opened: true });
    expect(loadApps("another")).toEqual([]);
  } finally {
    localStorage.removeItem(key);
  }
});
