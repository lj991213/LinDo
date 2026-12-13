import { expect, it, beforeEach } from "vitest";
import { pastedFeature, destinations, resolveFeature, featureMarkdown, readGuestChoice, writeGuestChoice, guestBoot } from "../lib/guestAndLinks";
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
it("only matches exact first party endpoints without URL normalization", () => {
  expect(destinations).toHaveLength(6);
  for (const item of destinations) {
    expect(resolveFeature(item.url)?.id).toBe(item.id);
    expect(resolveFeature(item.url.slice(0,-1))?.id).toBe(item.id);
    expect(resolveFeature("https://lucaslus.github.io/LinDo/go/"+item.id+"/")?.id).toBe(item.id);
    for (const url of [item.url+"?install=1", item.url+"#x", item.url.replace("https://","https://me@"),
      item.url.replace("https:","http:"),item.url.replace(item.id+"/","../"+item.id+"/"),
      item.url.replace(item.id+"/","%2f"+item.id+"/"), item.url.replace("org:", "org.evil:")]) {
      expect(resolveFeature(url)).toBeUndefined();
    }
    expect(featureMarkdown(item,"继续")).toBe("[继续]("+item.url+")");
    expect(featureMarkdown(item,"x](evil)")).not.toContain("](evil)");
  }
});
it("keeps the selection label and does not rewrite existing links, snippets or mixed text", () => {
  const item = destinations[0];
  expect(pastedFeature(item.url, "见", "。", "这里")).toBe(featureMarkdown(item,"这里"));
  expect(pastedFeature(item.url, "[链接](", ")")).toBeUndefined();
  expect(pastedFeature(item.url, "`", "`")).toBeUndefined();
  expect(pastedFeature(item.url + " 示例", "", "")).toBeUndefined();
});
