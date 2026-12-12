import { expect, it } from "vitest";
it("renders chat uploads without fetching untrusted URLs", () => {
  const [message] = messageRows({messages:[{id:5,message:"",uploads:[
    {id:21,original_filename:"图片.png",url:"/uploads/default/original/1/abc.png"},
    {id:22,original_filename:"图片.png",url:"https://untrusted.invalid/pic.png"},
    {id:23,url:"https://linux.do/uploads/../session"}
  ]}]}, 7);
  expect(message.text).toBe("");
  expect(message.attachments).toEqual([{id:21,name:"图片.png",url:"https://linux.do/uploads/default/original/1/abc.png"}]);
});

import { channelRows, messageRows, optionValues, savedApp } from "../lib/communityTools";

it("uses the channel snapshot for identity and safe previews without loading history", () => {
  const rows = channelRows({
    direct_message_channels: [
      {id: 2, chatable: {users: [{username: "reader"}]}, last_message: {id: 12, excerpt: "hello", created_at: "2026-12-12T10:00:00Z"}},
      {id: 3, title: "Hidden", last_message: {excerpt: "deleted text", deleted_at: "today"}},
      {id: 4, title: "Other", last_message: {message: "wrong channel", chat_channel_id: 8}},
    ],
  });
  expect(rows[0]).toMatchObject({title: "reader", preview: "hello", date: "2026-12-12T10:00:00Z"});
  expect(rows[1].preview).toBeFalsy();
  expect(rows[2].preview).toBeFalsy();
});
it("uses only the other member's template and keeps watched threads and newer messages unread", async () => {
  const { remainingUnread } = await import("../lib/communityTools");
  const [row] = channelRows({
    direct_message_channels: [{id:7,chatable:{users:[{id:42,username:"self"},
      {id:4,username:"lin",avatar_template:"/user_avatar/linux.do/lin/{size}/12.png"}]},last_message:{id:15}}],
    tracking:{channel_tracking:{7:{unread_count:2,watched_threads_unread_count:1}}}
  }, 42);
  expect(row).toMatchObject({peer:"lin",avatar:"/user_avatar/linux.do/lin/{size}/12.png", unread:3});
  expect(remainingUnread(row,{row,through:15})).toBe(1);
  expect(remainingUnread({...row,lastId:16},{row,through:15})).toBe(3);
  const [message] = messageRows({messages:[{id:5,user:{avatar_template:"https://untrusted.invalid/foo"},
    in_reply_to:{id:3,excerpt:"hi",user:{username:"lin"}}}]},7);
  expect(message.avatar).toBeUndefined();
  expect(message.quote).toEqual({id:3,author:"lin",text:"hi"});
});

it("keeps muted chats in the list without setting their unread badges", () => {
  const rows = channelRows({
    direct_message_channels: [{ id: 1, title: "园丁", current_user_membership: { muted: true } }, { id: 2 }],
    public_channels: [{ id: 3, title: "闲聊" }],
    tracking: { channel_tracking: { 1: { unread_count: 2 }, 2: { unread_count: 3 } } },
  });
  expect(rows.map((r) => [r.id, r.unread, r.direct])).toEqual([
    [1, 0, true],
    [2, 3, true],
    [3, 0, false],
  ]);
});
it("doesn't leak deleted or cross-channel content into history", () => {
  const m = { id: 5, user: { username: "小林" }, message: "hello", chat_channel_id: 7 };
  const rows = messageRows(
    { messages: [m, m, { ...m, id: 6, deleted_at: "today" }, { ...m, id: 7, chat_channel_id: 8 }] },
    7,
  );
  expect(rows.map((r) => r.text)).toEqual(["hello"]);
  expect(() => messageRows({}, 7)).toThrow();
});
it("only offers known settings present on the account", () => {
  expect(
    optionValues({ email_level: 0, email_messages_level: -1, like_notification_frequency: 3, admin: true }),
  ).toEqual({ email_level: 0, like_notification_frequency: 3 });
});
it("includes only known service homepages and listed guide links", () => {
  expect(savedApp("https://hub.linux.do/")?.title).toBe("LD Hub");
  expect(savedApp("https://wiki.linux.do/LinuxDo/rules")?.title).toBe("社区守则");
  expect(savedApp("https://hub.linux.do/oauth/callback?code=x")).toBeNull();
  expect(savedApp("https://wiki.linux.do/unknown")).toBeNull();
});
it("ignores unrelated URLs and never persists query or fragments from mini apps", () => {
  expect(savedApp("https://linux.do/apps/tool?auth=secret#access")?.url).toEqual(
    "https://linux.do/apps/tool",
  );
  for (const url of [
    "https://linux.do.evil/apps/demo",
    "https://linux.do/apps",
    "https://linux.do/apps/demo/claim",
    "https://credit.linux.do/apps/demo",
  ])
    expect(savedApp(url)).toBeNull();
});
