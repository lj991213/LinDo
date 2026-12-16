import { expect, it, beforeEach } from "vitest";
import { pastedFeature, destinations, resolveFeature, featureMarkdown, readGuestChoice, writeGuestChoice, guestBoot } from "../lib/guestAndLinks";
import { prepareCookedHtml } from "../lib/cooked";
import { renderDiscourseMarkdownPreview } from "../lib/markdownPreview";
beforeEach(() => localStorage.clear());
it("remembers explicit guest choice only without an account, recovery or authorization", () => {
  expect(readGuestChoice()).toBe("welcome");
  writeGuestChoice("browse");
  expect(guestBoot(readGuestChoice(),false,false)).toBe(true);
  expect(guestBoot(readGuestChoice(),true,false)).toBe(false);
  expect(guestBoot(readGuestChoice(),false,true)).toBe(false);
  writeGuestChoice("expired");
  expect(readGuestChoice()).toBe("expired");
  writeGuestChoice("welcome");
  expect(guestBoot(readGuestChoice(),false,false)).toBe(false);
});
it("copies only local routes and accepts exact read-only aliases", () => {
  expect(destinations).toHaveLength(6);
  for (const item of destinations) {
    const url = "lindo://go/" + item.id, anchor = "#lindo-go-" + item.id;
    const official = "https://lucaslus.github.io/LinDo/go/" + item.id + "/";
    expect(item.url).toBe(url);
    expect(featureMarkdown(item)).toBe("[LinDo · " + item.path + "](" + anchor + ")");
    expect(featureMarkdown(item, "继续")).toBe("[继续](" + anchor + ")");
    expect(featureMarkdown(item, "x](evil)")).not.toContain("](evil)");
    for (const link of [url, anchor, official, official.slice(0,-1), "https://linux.do/t/topic/123" + anchor]) {
      expect(resolveFeature(link)).toBe(item);
      for (const suffix of ["?install=1", "#x", "/../beta", "%2f"]) expect(resolveFeature(link + suffix)).toBeUndefined();
    }
    for (const link of [url.replace("go/", "user@go/"), "lindo://auth_redirect", "lindo://qr-login",
      "https://example.org/" + anchor, "https://evil.invalid:18443/dl/assets/lindo-go/"+item.id+"/",
      url.replace("go/", "go/../"),url.replace("go/", "go/%2f")]) expect(resolveFeature(link)).toBeUndefined();
    expect(pastedFeature(official, "", "")).toBe(featureMarkdown(item));
    const oldMd = "[这里](" + official + ")";
    expect(pastedFeature(oldMd, "", "")).toBe(featureMarkdown(item, "这里"));
    expect(pastedFeature(oldMd, "`", "`")).toBeUndefined();
  }
});
it("keeps cooked posts and previews local without linkifying code or relaxing sanitization", () => {
  const html = '<p>见 lindo://go/diagnostics。<a href="#lindo-go-beta">更新</a>' +
    '<a href="lindo://go/network">网络</a><code>lindo://go/apps</code>' +
    '<a href="#fn1">脚注</a> lindo://go/apps?bad <a href="lindo://auth_redirect">auth</a></p>';
  const el = document.createElement("div");
  el.innerHTML = prepareCookedHtml(html);
  expect([...el.querySelectorAll("a[href]")].map(a => a.getAttribute("href")))
    .toEqual(["#lindo-go-diagnostics", "#lindo-go-beta", "#lindo-go-network", "#fn1"]);
  el.innerHTML = prepareCookedHtml(renderDiscourseMarkdownPreview(featureMarkdown(destinations[0])));
  expect(el.querySelector("a")?.getAttribute("href")).toBe("#lindo-go-beta");
});
it("keeps the selection label and does not rewrite existing links, snippets or mixed text", () => {
  const item = destinations[0];
  expect(pastedFeature(item.url, "见", "。", "这里")).toBe(featureMarkdown(item,"这里"));
  expect(pastedFeature(item.url, "[链接](", ")")).toBeUndefined();
  expect(pastedFeature(item.url, "`", "`")).toBeUndefined();
  expect(pastedFeature(item.url + " 示例", "", "")).toBeUndefined();
});
