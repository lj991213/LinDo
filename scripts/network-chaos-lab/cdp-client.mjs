/**
 * Zero-dependency Chrome DevTools Protocol (CDP) helper using Node 24's built-in WebSocket.
 * Shared across Lindo's Network Chaos Lab matrix runner and Desktop E2E suite.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error("No Chrome/Chromium/Edge binary found. Set CHROME_BIN=/path/to/chrome.");
}

export class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) fn(msg.params);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }

  async eval(expression, { awaitPromise = true } = {}) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "JS evaluation exception";
      throw new Error(text);
    }
    return res.result?.value;
  }

  async waitFor(expression, { timeoutMs = 10_000, intervalMs = 80, label = expression } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(expression);
      if (val) return val;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
  }

  async screenshot(filePath) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, "base64"));
    return filePath;
  }

  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export async function launchChrome({
  headless = true,
  userDataDir,
  windowSize = "1320,840",
  extraArgs = [],
  startUrl = "about:blank",
} = {}) {
  const chromeBin = findChromeBinary();
  const isTempDir = !userDataDir;
  const profileDir = userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), "lindo-cdp-"));
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    ...(headless ? ["--headless=new"] : []),
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-default-apps",
    "--disable-sync",
    `--window-size=${windowSize}`,
    `--user-data-dir=${profileDir}`,
    ...extraArgs,
    startUrl,
  ];

  const proc = spawn(chromeBin, args, { stdio: ["ignore", "pipe", "pipe"] });

  const browserWsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools websocket.\n${stderr}`));
    }, 20_000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}).\n${stderr}`));
    });
  });

  const debugOrigin = new URL(browserWsUrl).origin.replace(/^ws:/, "http:");
  let target = null;
  for (let i = 0; i < 30; i++) {
    const listRes = await fetch(`${debugOrigin}/json/list`);
    const targets = await listRes.json();
    target = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (target) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!target) throw new Error("No Chrome page target found");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CdpSession(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");

  return {
    cdp,
    proc,
    profileDir,
    async close() {
      await cdp.close();
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        proc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
      if (isTempDir) {
        try {
          fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
        } catch {
          // ignore lingering macOS Chrome helper cleanup race on /tmp profile
        }
      }
    },
  };
}
