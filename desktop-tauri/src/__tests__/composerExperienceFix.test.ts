import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryMeta, LocalDraftRecord } from "../lib/types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

import { ComposerModal } from "../components/ComposerModal";
import { handleComposerTextareaPaste } from "../lib/composerMedia";
import {
  clearForumMediaBlobCache,
  clearUploadShortUrlCache,
  fetchForumMediaBlobUrl,
  getCachedUploadShortUrl,
  rememberUploadShortUrl,
} from "../lib/forumMedia";
import { lookupUploadShortUrls } from "../lib/api";
import { renderDiscourseMarkdownPreview } from "../lib/markdownPreview";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: any, status = 200) {
  return {
    status,
    body: JSON.stringify(body),
    isChallenge: false,
    isUnauthenticated: false,
  };
}

const CATEGORIES: CategoryMeta[] = [
  {
    id: 4,
    name: "扬帆起航",
    displayName: "扬帆起航",
    slug: "launch",
    colorHex: "F59E0B",
    description: "",
    topicCount: 100,
    readRestricted: false,
    canCreateTopic: true,
  },
];

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(node: React.ReactElement): HTMLDivElement {
  unmount();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

function unmount(): void {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
}

async function flush(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  localStorage.clear();
  clearForumMediaBlobCache();
  clearUploadShortUrlCache();
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
});

describe("Feishu clipboard paste & upload:// live preview", () => {
  it("invokes native pasteboard reader with onlyFileUrls=false for Feishu screenshots carrying replacement chars or standalone img HTML", async () => {
    const tinyPngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "read_clipboard_media") {
        expect(args).toEqual({ onlyFileUrls: false });
        return {
          source: "image-data",
          items: [{ filename: "paste-20261208-204000.png", mime: "image/png", dataBase64: tinyPngB64 }],
        };
      }
      return {};
    });

    const uploaded: any[] = [];
    const inserted: string[] = [];
    let prevented = false;

    const fakeEvent = {
      preventDefault: () => {
        prevented = true;
      },
      clipboardData: {
        types: ["text/plain", "text/html"],
        items: [{ kind: "file", type: "image/png", getAsFile: () => new File([], "image.png", { type: "image/png" }) }],
        files: [],
        getData: (mime: string) => {
          if (mime === "text/plain") return "\uFFFC";
          if (mime === "text/html") return '<meta charset="utf-8"><img src="file:///Users/test/LarkShell/shot.png">';
          return "";
        },
      },
    } as unknown as React.ClipboardEvent<HTMLTextAreaElement>;

    handleComposerTextareaPaste(fakeEvent, {
      textarea: null,
      value: "",
      onUploadFiles: (files) => uploaded.push(...files),
      onInsertText: (text) => inserted.push(text),
    });

    await flush(8);
    expect(prevented).toBe(true);
    expect(inserted).toEqual([]);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].isImage).toBe(true);
    expect(uploaded[0].mime).toBe("image/png");
    expect(uploaded[0].localPreviewUrl).toBeTruthy();
  });

  it("falls back to extracting inline data:image HTML when native pasteboard returns empty", async () => {
    const tinyPngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    invokeMock.mockResolvedValue({ source: "none", items: [] });

    const uploaded: any[] = [];
    const fakeEvent = {
      preventDefault: vi.fn(),
      clipboardData: {
        types: ["text/html"],
        items: [],
        files: [],
        getData: (mime: string) =>
          mime === "text/html" ? `<img src="data:image/png;base64,${tinyPngB64}" />` : "",
      },
    } as unknown as React.ClipboardEvent<HTMLTextAreaElement>;

    handleComposerTextareaPaste(fakeEvent, {
      textarea: null,
      value: "",
      onUploadFiles: (files) => uploaded.push(...files),
      onInsertText: vi.fn(),
    });

    await flush(8);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].dataBase64).toBe(tinyPngB64);
    expect(uploaded[0].isImage).toBe(true);
  });

  it("resolves upload:// short URLs via POST /uploads/lookup-urls and bypasses cross-origin 302 CORS MediaBridge failures", async () => {
    const shortUrl = "upload://bYY1pnnffq5i73U6CGeZCe0KLuY.jpeg";
    const cdnUrl = "https://cdn3.ldstatic.com/original/4X/b/y/y/bYY1pnnffq5i73U6CGeZCe0KLuY.jpeg";

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && args.url === "https://linux.do/uploads/lookup-urls") {
        expect(args.method).toBe("POST");
        expect(args.form).toEqual({ "short_urls[0]": shortUrl });
        return jsonResponse([{ short_url: shortUrl, url: cdnUrl }]);
      }
      if (cmd === "site_fetch_media") {
        throw new Error("should not call site_fetch_media for CDN-resolved short-url");
      }
      return jsonResponse({});
    });

    const mapped = await lookupUploadShortUrls([shortUrl]);
    expect(mapped[shortUrl]).toBe(cdnUrl);
    expect(getCachedUploadShortUrl(shortUrl)).toBe(cdnUrl);

    // Markdown preview uses cached CDN URL + emits explicit width/height attributes for zero-CLS aspect ratio
    const html = renderDiscourseMarkdownPreview(`![shot.jpg|1080x2340](${shortUrl})`);
    expect(html).toContain(cdnUrl);
    expect(html).toContain('width="1080"');
    expect(html).toContain('height="2340"');

    // forumMedia also resolves /uploads/short-url/... directly to the CDN URL without hitting MediaBridge
    const direct = await fetchForumMediaBlobUrl("https://linux.do/uploads/short-url/bYY1pnnffq5i73U6CGeZCe0KLuY.jpeg");
    expect(direct).toBe(cdnUrl);
  });

  it("hydrates upload:// preview images automatically inside ComposerModal split preview", async () => {
    const shortUrl = "upload://icqC1OCzIJLQ9TYnO76mDCXeWwq.png";
    const cdnUrl = "https://cdn3.ldstatic.com/original/4X/i/c/q/icqC1OCzIJLQ9TYnO76mDCXeWwq.png";
    rememberUploadShortUrl("upload://cached123.png", "https://cdn3.ldstatic.com/original/4X/cached123.png");

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && args.url === "https://linux.do/uploads/lookup-urls") {
        return jsonResponse([{ short_url: shortUrl, url: cdnUrl }]);
      }
      if (cmd === "site_request" && String(args.url).includes("/drafts/")) {
        return jsonResponse({ draft: null, draft_sequence: 0 });
      }
      return jsonResponse({ results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: {
          action: "NEW_TOPIC",
          initialTitle: "开源推广测试标题",
          initialRaw: `![img|1080x2340](${shortUrl})\n![cached|800x600](upload://cached123.png)`,
        },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );

    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="分栏"]')!.click();
    });
    await flush(8);

    const imgs = Array.from(el.querySelectorAll<HTMLImageElement>(".lindo-cooked img"));
    expect(imgs.map((img) => img.getAttribute("src"))).toEqual([
      cdnUrl,
      "https://cdn3.ldstatic.com/original/4X/cached123.png",
    ]);
  });
});

describe("Draft sync reconciliation & 3/4-screen bottom sheet composer", () => {
  it("silently keeps newer single-device local draft when remote sequence has not advanced (no false conflict)", async () => {
    const savedDraft: LocalDraftRecord = {
      key: "new_topic",
      action: "NEW_TOPIC",
      categoryId: 4,
      title: "本地更新后的标题",
      raw: "本地刚刚粘贴完三张图的最新正文",
      tags: ["开源推广", "LINUX-DO"],
      sequence: 12,
      updatedAt: Date.now(),
    };

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_request" && String(args.url).includes("/drafts/new_topic.json")) {
        return jsonResponse({
          draft: JSON.stringify({
            action: "createTopic",
            title: "本地更新后的标题",
            reply: "旧版云端正文（3秒前）",
            categoryId: 4,
            tags: ["LINUX-DO", "开源推广"],
          }),
          draft_sequence: 12,
        });
      }
      return jsonResponse({ results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        savedDraft,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );

    await flush(8);
    expect(el.textContent).not.toContain("检测到云端草稿与本地内容不同");
    expect(el.querySelector("textarea")!.value).toBe("本地刚刚粘贴完三张图的最新正文");
  });

  it("flushes both local and cloud draft silently on close and advances sequence when choosing 保留本地草稿", async () => {
    let savedCloudPayloads: any[] = [];
    const savedLocalCalls: any[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "save_local_draft") {
        savedLocalCalls.push(args.draft);
        return {};
      }
      if (cmd === "site_request" && args.method === "GET" && String(args.url).includes("/drafts/new_topic.json")) {
        return jsonResponse({
          draft: JSON.stringify({
            action: "createTopic",
            title: "另一台设备的云端草稿",
            reply: "云端更新的正文",
            categoryId: 4,
            tags: ["开源推广"],
          }),
          draft_sequence: 9,
        });
      }
      if (cmd === "site_request" && args.method === "POST" && String(args.url).endsWith("/drafts.json")) {
        savedCloudPayloads.push(args.form);
        return jsonResponse({ draft_sequence: 10 });
      }
      return jsonResponse({ results: [] });
    });

    const onClose = vi.fn();
    const savedDraft: LocalDraftRecord = {
      key: "new_topic",
      action: "NEW_TOPIC",
      categoryId: 4,
      title: "本机标题",
      raw: "本机编辑的正文内容",
      tags: ["开源推广"],
      sequence: 4,
      updatedAt: Date.now(),
    };

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        savedDraft,
        onClose,
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );

    await flush(8);
    expect(el.textContent).toContain("检测到云端草稿与本地内容不同");

    // Pick 保留本地草稿 -> sequence advances to 9, then closing immediately flushes cloud with sequence=9!
    const keepLocalBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("保留本地草稿")
    )!;
    act(() => keepLocalBtn.click());
    await flush(4);
    expect(el.textContent).not.toContain("检测到云端草稿与本地内容不同");

    act(() => {
      el.querySelector<HTMLButtonElement>('button[title="关闭"]')!.click();
    });
    await flush(8);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(el.textContent).not.toContain("保存草稿？");
    expect(savedCloudPayloads.some((f) => f.sequence === "9" && String(f.data).includes("本机编辑的正文内容"))).toBe(true);
    expect(savedLocalCalls.some((d) => d?.sequence === 10)).toBe(true);
  });

  it("renders a full-width 3/4-screen bottom sheet container with centered editorial max-width and height expand toggle", async () => {
    invokeMock.mockResolvedValue(jsonResponse({ draft: null, draft_sequence: 0 }));

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flush(4);

    const sheet = el.querySelector<HTMLDivElement>('[data-composer-sheet="bottom"]')!;
    expect(sheet).toBeTruthy();
    expect(sheet.className).toContain("w-full");
    expect(sheet.className).toContain("rounded-t-2xl");
    expect(sheet.style.height).toBe("76vh");

    const editorial = el.querySelector<HTMLDivElement>('[data-composer-editorial-container="1"]')!;
    expect(editorial.className).toContain("max-w-[900px]");

    // Switching to SPLIT expands centered editorial container to 1400px for generous side-by-side writing
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="分栏"]')!.click();
    });
    expect(editorial.className).toContain("max-w-[1400px]");

    // Clicking expand toggle switches smoothly between 76vh (3/4 screen) and 93vh (immersive)
    const expandBtn = el.querySelector<HTMLButtonElement>('button[aria-label="展开至大屏编辑"]')!;
    act(() => expandBtn.click());
    expect(sheet.style.height).toBe("93vh");
    const restoreBtn = el.querySelector<HTMLButtonElement>('button[aria-label="恢复 3/4 屏高度"]')!;
    act(() => restoreBtn.click());
    expect(sheet.style.height).toBe("76vh");
  });

  it("opens @mention picker immediately on bare '@', supports CJK prefix without space, and ignores email addresses", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
      const searchUrls: string[] = [];
      invokeMock.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "site_request") {
          const url = String(args?.url || "");
          if (url.includes("/u/search/users.json")) {
            searchUrls.push(url);
            if (url.includes("term=neo")) {
              return jsonResponse({
                users: [{ username: "Neo", name: "始皇", avatar_template: "/a.png" }],
                groups: [],
              });
            }
            return jsonResponse({
              users: [{ username: "alice", name: "Alice", avatar_template: "/b.png" }],
              groups: [],
            });
          }
        }
        return jsonResponse({ draft: null, draft_sequence: 0, results: [] });
      });

      const el = mount(
        React.createElement(ComposerModal, {
          request: { action: "NEW_TOPIC" },
          categories: CATEGORIES,
          onClose: vi.fn(),
          onPublished: vi.fn(),
          onTopicEdited: vi.fn(),
          onTriggerVerify: vi.fn(),
        })
      );
      await flush(4);

      const ta = el.querySelector("textarea")!;
      const type = (value: string) => {
        act(() => {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ta), "value")!.set!.call(ta, value);
          ta.setSelectionRange(value.length, value.length);
          ta.dispatchEvent(new Event("input", { bubbles: true }));
        });
      };

      // 1. Typing bare '@' immediately opens the mention popover!
      type("@");
      expect(el.querySelector('[role="listbox"][aria-label="提及成员"]')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(185);
      });
      expect(searchUrls.some((u) => u.includes("term=&") && u.includes("include_mentionable_groups=true"))).toBe(true);
      expect(el.textContent).toContain("@alice");

      // 2. Typing Chinese immediately followed by '@neo' (no space) triggers mention search and inserts cleanly
      type("感谢@neo");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(185);
      });
      expect(el.textContent).toContain("@Neo");
      const neoOption = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((b) =>
        b.textContent?.includes("@Neo")
      )!;
      act(() => neoOption.click());
      expect(ta.value).toBe("感谢@Neo ");
      expect(el.querySelector('[role="listbox"][aria-label="提及成员"]')).toBeNull();

      // 3. Email addresses must NOT open the mention popup
      type("联系邮箱 test@gmail.com");
      expect(el.querySelector('[role="listbox"][aria-label="提及成员"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("provides separate image-only and attachment upload buttons with distinct icons next to each other", async () => {
    const uploadedCalls: Array<{ filename: string; mime: string }> = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "site_upload") {
        uploadedCalls.push({ filename: args.filename, mime: args.mime });
        return jsonResponse({
          short_url: `upload://${args.filename}`,
          url: `https://linux.do/uploads/default/original/1X/${args.filename}`,
          original_filename: args.filename,
          width: args.mime.startsWith("image/") ? 320 : 0,
          height: args.mime.startsWith("image/") ? 200 : 0,
        });
      }
      return jsonResponse({ draft: null, draft_sequence: 0, results: [] });
    });

    const el = mount(
      React.createElement(ComposerModal, {
        request: { action: "NEW_TOPIC" },
        categories: CATEGORIES,
        onClose: vi.fn(),
        onPublished: vi.fn(),
        onTopicEdited: vi.fn(),
        onTriggerVerify: vi.fn(),
      })
    );
    await flush(4);

    const imgBtn = el.querySelector<HTMLButtonElement>('button[aria-label="上传图片"]')!;
    const attBtn = el.querySelector<HTMLButtonElement>('button[aria-label="上传附件"]')!;
    const linkBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.title.includes("引用社区帖子或插入链接")
    )!;
    expect(imgBtn).toBeTruthy();
    expect(attBtn).toBeTruthy();
    expect(linkBtn).toBeTruthy();

    // Attachment button sits directly adjacent to Image button
    expect(imgBtn.nextElementSibling).toBe(attBtn);
    const insert = el.querySelector('[role="group"][aria-label="插入内容"]');
    const format = el.querySelector('[role="group"][aria-label="设置格式"]');
    expect(insert?.contains(attBtn)).toBe(true);
    expect(insert?.contains(linkBtn)).toBe(true);
    expect(format?.querySelector('button[title^="粗体"]')).toBeTruthy();
    expect(format?.querySelector('button[title="引用块"]')).toBeTruthy();
    expect(format?.querySelector('button[aria-label="更多创作工具"]')).toBeTruthy();

    // Image, Attachment (FileUpload), and Link icons must have strictly distinct SVG paths
    const imgSvg = imgBtn.querySelector("path")?.getAttribute("d");
    const attSvg = attBtn.querySelector("path")?.getAttribute("d");
    const linkSvg = linkBtn.querySelector("path")?.getAttribute("d");
    expect(attSvg).toBeTruthy();
    expect(attSvg).not.toBe(imgSvg);
    expect(attSvg).not.toBe(linkSvg);

    const imgInput = el.querySelector<HTMLInputElement>('input[aria-label="选择图片文件"]')!;
    const attInput = el.querySelector<HTMLInputElement>('input[aria-label="选择附件文件"]')!;
    expect(imgInput.accept).toBe("image/*,.heic,.heif");
    expect(attInput.getAttribute("accept")).toBeNull();

    // Selecting a non-image file via the image input must reject it and point user to the attachment button
    const zipFile = new File([new Uint8Array([80, 75, 3, 4])], "logs.zip", { type: "application/zip" });
    Object.defineProperty(imgInput, "files", { value: [zipFile], configurable: true });
    act(() => {
      imgInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(6);
    expect(uploadedCalls).toHaveLength(0);
    expect(el.textContent).toContain("图片上传仅支持图片格式");

    // Selecting the same archive via the attachment input uploads it as Discourse attachment markdown
    Object.defineProperty(attInput, "files", { value: [zipFile], configurable: true });
    act(() => {
      attInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(8);
    expect(uploadedCalls).toEqual([{ filename: "logs.zip", mime: "application/zip" }]);
    expect(el.querySelector("textarea")!.value).toContain("[logs.zip|attachment](upload://logs.zip)");
  });
});
