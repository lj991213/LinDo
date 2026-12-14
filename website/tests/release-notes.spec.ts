import { expect, test } from "@playwright/test";
import { mergeReleaseNotes } from "../lib/release-notes";

const curated = [{ date: "2026-12-14", version: "v1.1.62", items: ["正式版详单"] }];
const release = {
  tag_name: "1.1.63", published_at: "2026-12-14T18:30:00Z", draft: false, prerelease: false,
  body: "### 更新内容\r\n\r\n- 阅读\r\n- 聊天\r\n\r\n![Downloads](image)\r\n- 不应显示",
};

test("merge release notes in local time, keeping the curated version and only one copy of each tag", () => {
  expect(mergeReleaseNotes(curated, [release, { ...release, tag_name: "v1.1.63" }, { ...release, tag_name: "1.1.62" }]))
    .toEqual([{ date: "2026-12-15", version: "v1.1.63", items: ["阅读", "聊天"] }, ...curated]);
});

test("drafts, previews, unrelated release bodies and missing data never replace the offline list", () => {
  for (const change of [
    { draft: true }, { prerelease: true }, { tag_name: "v1.1.63-beta.1" }, { published_at: null },
    { body: "### 下载\n- APK" }, { body: null }, { published_at: "invalid" },
  ]) {
    expect(mergeReleaseNotes(curated, [{ ...release, ...change }])).toEqual(curated);
  }
  expect(mergeReleaseNotes(curated, [])).toEqual(curated);
});
