// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { listen } from "@tauri-apps/api/event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import {
  SiteError,
  downloadAndOpenSiteAttachment,
  extractTauriErrorMessage,
  isSiteAttachmentUrl,
  normalizeSiteAttachmentUrl,
} from "../lib/api";
import type { DesktopUpdateInfo, UserPreferences } from "../lib/types";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULT_PREFS: UserPreferences = {
  appearance: "dark",
  themeOption: "WARM_ORANGE",
  compactFeed: false,
  fontScale: 1,
  enableAnimations: true,
  splitFraction: 0.39,
  defaultSearchExpanded: false,
  echRoutingMode: "smart_auto",
};

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function unmountActive(): void {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  if (activeContainer) {
    activeContainer.remove();
    activeContainer = null;
  }
}

function findButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find((b) =>
    (b.textContent || "").includes(text)
  );
}

function findExactButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find(
    (b) => (b.textContent || "").trim() === text
  );
}

function stubObservers(): void {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}

describe("Windows update error surfacing & authenticated PDF/site-attachment flow", () => {
  afterEach(() => {
    unmountActive();
    clearMocks();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("extractTauriErrorMessage extracts raw Rust Err(String), Error.message, object.error, and falls back cleanly", () => {
    expect(
      extractTauriErrorMessage(
        "启动 Windows 安装程序失败: Access is denied (os error 5)",
        "更新失败，请重试"
      )
    ).toBe("启动 Windows 安装程序失败: Access is denied (os error 5)");
    expect(extractTauriErrorMessage("  下载数据包中断: connection reset  ", "fallback")).toBe(
      "下载数据包中断: connection reset"
    );
    expect(extractTauriErrorMessage(new Error("安装包 SHA-256 完整性校验不一致"), "fallback")).toBe(
      "安装包 SHA-256 完整性校验不一致"
    );
    expect(extractTauriErrorMessage({ error: "无法创建更新缓存目录" }, "fallback")).toBe(
      "无法创建更新缓存目录"
    );
    expect(extractTauriErrorMessage("   ", "更新失败，请重试")).toBe("更新失败，请重试");
    expect(extractTauriErrorMessage(null, "更新失败，请重试")).toBe("更新失败，请重试");
    expect(extractTauriErrorMessage(undefined, "Beta 更新失败，请重试")).toBe("Beta 更新失败，请重试");
  });

  it("surfaces raw Rust string rejection messages in both stable and beta update modals", async () => {
    stubObservers();
    const stableRelease: DesktopUpdateInfo = {
      currentVersion: "1.1.58",
      latestVersion: "1.1.59",
      hasUpdate: true,
      arch: "windows-x64",
      zipUrl: "https://github.com/lucaslus/LinDo/releases/download/v1.1.59/Lindo-1.1.59-windows-x64-setup.exe",
      dmgUrl: "https://github.com/lucaslus/LinDo/releases/download/v1.1.59/Lindo-1.1.59-windows-x64-setup.exe",
      sha256: "a".repeat(64),
      updatedAt: "2026-12-11",
      notes: ["Windows 10 安装程序修复"],
    };
    const betaRelease: DesktopUpdateInfo = {
      ...stableRelease,
      latestVersion: "1.1.60-beta.1",
      notes: ["Beta 更新测试"],
    };

    mockWindows("main");
    mockIPC(
      (command, args: any) => {
        if (command === "bootstrap_state") {
          return {
            platform: "windows",
            isAuthorized: true,
            state: {
              currentUser: { username: "winuser", userId: 12 },
              preferences: DEFAULT_PREFS,
            },
          };
        }
        if (command === "check_app_update") return stableRelease;
        if (command === "check_beta_app_update") return betaRelease;
        if (command === "download_and_install_update") {
          if (args?.channel === "beta") {
            return Promise.reject("已取消管理员授权，未启动 Windows 安装程序");
          }
          return Promise.reject("启动 Windows 安装程序失败: 拒绝访问 (os error 5)");
        }
        if (command === "site_request") {
          return { status: 200, body: JSON.stringify({ topic_list: { topics: [] } }) };
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    await act(async () => {
      activeRoot!.render(React.createElement(App));
    });

    // Navigate to 我的 -> 检查更新 -> 下载更新 -> verify exact raw Rust string is surfaced!
    await act(async () => {
      findExactButton(activeContainer!, "我的")!.click();
    });
    await act(async () => {
      findButton(activeContainer!, "检查更新")!.click();
    });
    const stableDialog = activeContainer.querySelector('[role="dialog"]');
    expect(stableDialog).not.toBeNull();
    await act(async () => {
      findExactButton(stableDialog as HTMLElement, "下载更新")!.click();
    });
    expect(activeContainer.textContent).toContain(
      "启动 Windows 安装程序失败: 拒绝访问 (os error 5)"
    );
    expect(activeContainer.textContent).not.toContain("更新失败，请重试");

    await act(async () => {
      findExactButton(activeContainer!.querySelector('[role="dialog"]') as HTMLElement, "稍后")!.click();
    });

    // Now test Beta update raw Rust string rejection surfacing
    await act(async () => {
      findButton(activeContainer!, "Beta 版本")!.click();
    });
    await act(async () => {
      findExactButton(activeContainer!.querySelector('[role="dialog"]') as HTMLElement, "检查 Beta 版本")!.click();
    });
    expect(activeContainer.textContent).not.toContain("已取消管理员授权，未启动 Windows 安装程序");
    await act(async () => {
      findExactButton(activeContainer!, "下载 Beta")!.click();
    });
    expect(activeContainer.textContent).toContain("已取消管理员授权，未启动 Windows 安装程序");
    expect(activeContainer.textContent).not.toContain("Beta 更新失败，请重试");
  });

  it("classifies PDF/site attachments accurately without hijacking normal topics, chat, Connect, mini-apps, or images", () => {
    // Must match site attachments & upgrade http -> https cleanly
    expect(isSiteAttachmentUrl("https://linux.do/uploads/short-url/abc123XYZ.pdf")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/uploads/short-url/abc123XYZ.pdf?dl=1")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/uploads/short-url/abc123XYZ.zip")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/uploads/short-url/abc123XYZ")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/uploads/short-url/photo.png?dl=1")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/uploads/default/original/4X/a/b/c/spec.docx")).toBe(true);
    expect(isSiteAttachmentUrl("https://linux.do/secure-uploads/original/4X/a/b/c/private.pdf")).toBe(true);
    expect(isSiteAttachmentUrl("https://cdn3.ldstatic.com/original/4X/a/b/c/manual.pdf")).toBe(true);
    expect(normalizeSiteAttachmentUrl("http://linux.do/uploads/short-url/abc.pdf")).toBe(
      "https://linux.do/uploads/short-url/abc.pdf"
    );
    expect(normalizeSiteAttachmentUrl("/uploads/short-url/rel.pdf")).toBe(
      "https://linux.do/uploads/short-url/rel.pdf"
    );

    // Must NEVER hijack normal forum links, chat, Connect, red envelopes, CDK, mini-apps, images, or external URLs
    const nonAttachments = [
      "https://linux.do/t/topic/12345",
      "https://linux.do/t/pdf-discussion/9988/2",
      "https://linux.do/chat",
      "https://linux.do/chat/c/general/1",
      "https://connect.linux.do/",
      "https://credit.linux.do/redenvelope/abc123",
      "https://cdk.linux.do/receive/xyz",
      "https://linux.do/apps/demo-app",
      "https://linux.do/uploads/short-url/screenshot.png",
      "https://linux.do/uploads/default/original/4X/a/b/c/photo.jpeg",
      "https://cdn3.ldstatic.com/original/4X/a/b/c/banner.webp",
      "https://linux.do/uploads/lookup-urls",
      "https://linux.do/uploads/short-url/page.html",
      "https://evil.example/uploads/short-url/a.pdf",
      "https://linux.do.evil.com/uploads/short-url/a.pdf",
      "javascript:alert(1)",
    ];
    for (const url of nonAttachments) {
      expect(isSiteAttachmentUrl(url), `must not treat as attachment: ${url}`).toBe(false);
    }
  });

  it("maps structured Rust attachment outcomes to SiteError for challenge and auth-required recovery", async () => {
    let mockOutcome: any = {
      ok: true,
      status: 200,
      fileName: "架构白皮书.pdf",
      savedPath: "/Users/test/Downloads/架构白皮书.pdf",
      contentType: "application/pdf",
      bytes: 204800,
      opened: false,
    };
    mockIPC((command) => {
      if (command === "download_and_open_site_attachment") return mockOutcome;
      return {};
    });

    const ok = await downloadAndOpenSiteAttachment("https://linux.do/uploads/short-url/wp.pdf", "白皮书.pdf");
    expect(ok.fileName).toBe("架构白皮书.pdf");
    expect(ok.opened).toBe(false);

    mockOutcome = {
      ok: false,
      status: 0,
      errorKind: "cancelled",
      errorMessage: "已取消保存",
      bytes: 0,
      opened: false,
    };
    try {
      await downloadAndOpenSiteAttachment("https://linux.do/uploads/short-url/cancel.pdf");
      expect.unreachable("should throw SiteError on cancelled");
    } catch (err) {
      expect(err).toBeInstanceOf(SiteError);
      expect((err as SiteError).isCancelled).toBe(true);
    }

    mockOutcome = {
      ok: false,
      status: 403,
      errorKind: "challenge",
      errorMessage: "下载附件需要先完成站点安全验证",
      bytes: 0,
      opened: false,
    };
    try {
      await downloadAndOpenSiteAttachment("https://linux.do/uploads/short-url/cf.pdf");
      expect.unreachable("should throw SiteError on challenge");
    } catch (err) {
      expect(err).toBeInstanceOf(SiteError);
      expect((err as SiteError).isVerification).toBe(true);
      expect((err as SiteError).message).toContain("安全验证");
    }

    mockOutcome = {
      ok: false,
      status: 401,
      errorKind: "auth_required",
      errorMessage: "当前附件需要登录后才能下载",
      bytes: 0,
      opened: false,
    };
    try {
      await downloadAndOpenSiteAttachment("https://linux.do/uploads/short-url/private.pdf");
      expect.unreachable("should throw SiteError on auth_required");
    } catch (err) {
      expect(err).toBeInstanceOf(SiteError);
      expect((err as SiteError).isAuthRequired).toBe(true);
    }
  });

  it("routes clicked PDF attachment links in App to download_and_open_site_attachment and handles challenge recovery cleanly without opening broken forum panel", async () => {
    stubObservers();
    const ipcCalls: Array<{ cmd: string; args: any }> = [];
    let attachmentResponse: any = {
      ok: true,
      status: 200,
      fileName: "指南.pdf",
      savedPath: "C:\\Users\\demo\\Downloads\\指南.pdf",
      contentType: "application/pdf",
      bytes: 65536,
      opened: true,
    };

    const topicPayload = {
      id: 9001,
      title: "PDF 附件测试话题",
      slug: "pdf-attachment-test",
      posts_count: 1,
      highest_post_number: 1,
      views: 42,
      like_count: 3,
      category_id: 4,
      created_at: "2026-12-11T00:00:00Z",
      last_posted_at: "2026-12-11T00:00:00Z",
      post_stream: {
        stream: [90011],
        posts: [
          {
            id: 90011,
            post_number: 1,
            username: "author",
            name: "Author",
            avatar_template: "/user_avatar/linux.do/author/{size}/1.png",
            created_at: "2026-12-11T00:00:00Z",
            cooked:
              '<p><a class="attachment" href="/uploads/short-url/guide123.pdf">指南.pdf</a></p>' +
              '<p><a class="attachment" href="/uploads/short-url/archive123.zip">归档.zip</a></p>' +
              '<p><a href="https://credit.linux.do/redenvelope/r1">领取红包</a></p>',
            yours: false,
            actions_summary: [],
          },
        ],
      },
    };

    mockWindows("main");
    mockIPC(
      (command, args: any) => {
        ipcCalls.push({ cmd: command, args });
        if (command === "bootstrap_state") {
          return {
            platform: "windows",
            isAuthorized: true,
            state: {
              currentUser: { username: "reader", userId: 9 },
              preferences: DEFAULT_PREFS,
            },
          };
        }
        if (command === "site_request") {
          const url = String(args?.url || "");
          if (url.includes("/t/9001")) {
            return { status: 200, body: JSON.stringify(topicPayload) };
          }
          if (url.includes("/latest.json")) {
            return {
              status: 200,
              body: JSON.stringify({
                users: [{ id: 1, username: "author", avatar_template: "" }],
                topic_list: {
                  topics: [
                    {
                      id: 9001,
                      title: "PDF 附件测试话题",
                      slug: "pdf-attachment-test",
                      posts_count: 1,
                      views: 42,
                      like_count: 3,
                      category_id: 4,
                      created_at: "2026-12-11T00:00:00Z",
                      last_posted_at: "2026-12-11T00:00:00Z",
                      posters: [{ user_id: 1, description: "Original Poster" }],
                    },
                  ],
                },
              }),
            };
          }
          return { status: 200, body: JSON.stringify({}) };
        }
        if (command === "download_and_open_site_attachment") {
          return attachmentResponse;
        }
        if (command === "open_in_app_forum_panel") {
          return {};
        }
        if (command === "site_verify") {
          return true;
        }
        return {};
      },
      { shouldMockEvents: true }
    );

    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    await act(async () => {
      activeRoot!.render(React.createElement(App));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Click the topic row to load post 1 with the PDF attachment + red-envelope link
    const topicTitleEl = Array.from(activeContainer.querySelectorAll("h3, button, div")).find(
      (el) => (el.textContent || "").trim() === "PDF 附件测试话题"
    );
    expect(topicTitleEl).toBeDefined();
    await act(async () => {
      (topicTitleEl as HTMLElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const pdfLink = activeContainer.querySelector<HTMLAnchorElement>('a[href*="/uploads/short-url/guide123.pdf"]');
    expect(pdfLink).not.toBeNull();

    // 1. Clicking PDF attachment invokes download_and_open_site_attachment and NOT open_in_app_forum_panel
    await act(async () => {
      pdfLink!.click();
    });
    expect(
      ipcCalls.some(
        (c) =>
          c.cmd === "download_and_open_site_attachment" &&
          c.args?.url === "https://linux.do/uploads/short-url/guide123.pdf"
      )
    ).toBe(true);
    expect(
      ipcCalls.some(
        (c) =>
          c.cmd === "open_in_app_forum_panel" &&
          String(c.args?.url || "").includes("guide123.pdf")
      )
    ).toBe(false);
    expect(activeContainer.textContent).toContain("已保存并在文件夹中定位：指南.pdf");
    expect(activeContainer.textContent).not.toContain("并打开：指南.pdf");

    // 1b. Non-allowlisted file (e.g. .zip) returns opened=false (revealed in folder only, never auto-executed)
    attachmentResponse = {
      ok: true,
      status: 200,
      fileName: "归档.zip",
      savedPath: "C:\\Users\\demo\\Downloads\\归档.zip",
      contentType: "application/zip",
      bytes: 12000,
      opened: false,
    };
    const zipLink = activeContainer.querySelector<HTMLAnchorElement>(
      'a[href*="/uploads/short-url/archive123.zip"]'
    );
    expect(zipLink).not.toBeNull();
    await act(async () => {
      zipLink!.click();
    });
    expect(activeContainer.textContent).toContain("已保存并在文件夹中定位：归档.zip");
    expect(activeContainer.textContent).not.toContain("并打开：归档.zip");

    // 1c. Cancelling the native Save File dialog clears notice quietly and never falls back to webview
    attachmentResponse = {
      ok: false,
      status: 0,
      errorKind: "cancelled",
      errorMessage: "已取消保存",
      bytes: 0,
      opened: false,
    };
    await act(async () => {
      zipLink!.click();
    });
    expect(activeContainer.textContent).not.toContain("已取消保存");
    expect(activeContainer.textContent).not.toContain("附件下载失败");
    expect(
      ipcCalls.some(
        (c) =>
          c.cmd === "open_in_app_forum_panel" &&
          String(c.args?.url || "").includes("archive123.zip")
      )
    ).toBe(false);

    // 2. Challenge response triggers site_verify recovery instead of opening a broken webview
    attachmentResponse = {
      ok: false,
      status: 403,
      errorKind: "challenge",
      errorMessage: "下载附件需要先完成站点安全验证",
      bytes: 0,
      opened: false,
    };
    await act(async () => {
      pdfLink!.click();
    });
    expect(ipcCalls.some((c) => c.cmd === "site_verify")).toBe(true);
    expect(
      ipcCalls.some(
        (c) =>
          c.cmd === "open_in_app_forum_panel" &&
          String(c.args?.url || "").includes("guide123.pdf")
      )
    ).toBe(false);

    // 3. Normal special forum link (red envelope) STILL routes through open_in_app_forum_panel
    const redEnvLink = activeContainer.querySelector<HTMLAnchorElement>(
      'a[href*="credit.linux.do/redenvelope/r1"]'
    );
    expect(redEnvLink).not.toBeNull();
    await act(async () => {
      redEnvLink!.click();
    });
    expect(
      ipcCalls.some(
        (c) =>
          c.cmd === "open_in_app_forum_panel" &&
          c.args?.url === "https://credit.linux.do/redenvelope/r1"
      )
    ).toBe(true);
  });

  it("throttles global typing activity IPC (>= 1200ms) and skips redundant typing/IME IPC while ComposerModal is open", async () => {
    stubObservers();
    const emittedActivities: any[] = [];
    mockWindows("main");
    mockIPC(
      (command) => {
        if (command === "bootstrap_state") {
          return {
            platform: "windows",
            isAuthorized: true,
            state: {
              currentUser: { username: "writer", userId: 3 },
              preferences: DEFAULT_PREFS,
            },
          };
        }
        if (command === "site_request") {
          return { status: 200, body: JSON.stringify({ topic_list: { topics: [] } }) };
        }
        return {};
      },
      { shouldMockEvents: true }
    );
    const unlisten = await listen("lindo://ui-activity", (ev) => {
      emittedActivities.push(ev.payload);
    });

    activeContainer = document.createElement("div");
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    try {
      await act(async () => {
        activeRoot!.render(React.createElement(App));
      });

      emittedActivities.length = 0;

      // 1. Rapid keydown/input events outside ComposerModal throttle to at most 1 emit per 1200ms window
      const externalInput = document.createElement("input");
      activeContainer.appendChild(externalInput);
      await act(async () => {
        for (let i = 0; i < 10; i++) {
          externalInput.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
          externalInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      const typingEmits = emittedActivities.filter((p) => p?.typingActive === true);
      expect(typingEmits.length).toBe(1);

      // 2. Open ComposerModal (发布新话题) -> emits composerOpen: true, then typing/IME emits ZERO redundant IPCs
      const newTopicBtn = Array.from(activeContainer.querySelectorAll("button")).find((b) =>
        (b.getAttribute("title") || b.getAttribute("aria-label") || b.textContent || "").includes("发布")
      );
      expect(newTopicBtn).toBeDefined();
      await act(async () => {
        newTopicBtn!.click();
      });
      emittedActivities.length = 0;

      const composerTextarea = activeContainer.querySelector("textarea");
      expect(composerTextarea).not.toBeNull();
      await act(async () => {
        composerTextarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        composerTextarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
        composerTextarea!.dispatchEvent(new Event("input", { bubbles: true }));
        composerTextarea!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      });
      expect(emittedActivities.length).toBe(0);
    } finally {
      unlisten();
    }
  });
});
