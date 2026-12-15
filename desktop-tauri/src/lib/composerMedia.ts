import type React from "react";
import {
  type ClipboardMediaItem,
  readClipboardMediaInRust,
  readDroppedFilesInRust,
} from "./api";

export interface PreparedUploadFile {
  filename: string;
  mime: string;
  dataBase64: string;
  isImage: boolean;
  localPreviewUrl?: string;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic|heif)$/i;
const SINGLE_IMAGE_FILENAME_RE =
  /^[^\r\n/\\:*?"<>|]+\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic|heif)$/i;
const LOCAL_IMAGE_PATH_RE =
  /^(?:file:\/\/\/|\/|[A-Za-z]:\\)[^\r\n]+\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic|heif)$/i;
const STANDALONE_HTTP_URL_RE = /^https?:\/\/[^\s<>"{}|\\^`[\]]+$/i;

export function stripInvisibleClipboardChars(text: string): string {
  return text.replace(/[\uFFFC\u200B\u200C\u200D\uFEFF\s]+/g, "").trim();
}

function isLocalImagePath(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 1024 || /[\r\n]/.test(trimmed)) return false;
  return LOCAL_IMAGE_PATH_RE.test(trimmed);
}

export function isImageMimeOrName(mime: string, filename: string): boolean {
  return mime.toLowerCase().startsWith("image/") || IMAGE_EXT_RE.test(filename);
}

export function isStandaloneHttpUrl(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return false;
  return STANDALONE_HTTP_URL_RE.test(trimmed);
}

function isSingleImageFilename(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260 || /[\r\n]/.test(trimmed)) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  return SINGLE_IMAGE_FILENAME_RE.test(trimmed);
}

function formatPasteTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function extensionForMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower === "image/png") return "png";
  if (lower === "image/jpeg" || lower === "image/jpg") return "jpg";
  if (lower === "image/gif") return "gif";
  if (lower === "image/webp") return "webp";
  if (lower === "image/svg+xml") return "svg";
  if (lower === "image/avif") return "avif";
  if (lower === "application/pdf") return "pdf";
  return "bin";
}

function normalizeUploadFilename(rawName: string, mime: string, index: number): string {
  const trimmed = (rawName || "").trim();
  const generic =
    !trimmed ||
    trimmed === "image.png" ||
    trimmed === "image.jpg" ||
    trimmed === "image.jpeg" ||
    trimmed === "blob" ||
    trimmed === "clipboard.png";
  if (!generic) return trimmed;
  const ext = extensionForMime(mime);
  const suffix = index > 0 ? `-${index + 1}` : "";
  return `paste-${formatPasteTimestamp()}${suffix}.${ext}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

async function convertCanvasCompatibleImageToPng(
  blob: Blob
): Promise<{ blob: Blob; mime: string } | null> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") {
    return null;
  }
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bmp.close();
      return null;
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!pngBlob) return null;
    return { blob: pngBlob, mime: "image/png" };
  } catch {
    return null;
  }
}

export async function fileToPreparedUpload(
  file: File,
  index = 0
): Promise<PreparedUploadFile> {
  let blob: Blob = file;
  let mime = file.type || "application/octet-stream";
  let filename = normalizeUploadFilename(file.name, mime, index);

  if (
    mime === "image/tiff" ||
    mime === "image/bmp" ||
    /\.(tiff?|bmp)$/i.test(filename)
  ) {
    const converted = await convertCanvasCompatibleImageToPng(file);
    if (converted) {
      blob = converted.blob;
      mime = converted.mime;
      filename = filename.replace(/\.(tiff?|bmp)$/i, ".png");
      if (!filename.toLowerCase().endsWith(".png")) {
        filename = `${filename}.png`;
      }
    }
  }

  const buf = await blob.arrayBuffer();
  const dataBase64 = bytesToBase64(new Uint8Array(buf));
  const isImage = isImageMimeOrName(mime, filename);
  const localPreviewUrl = isImage ? URL.createObjectURL(blob) : undefined;
  return { filename, mime, dataBase64, isImage, localPreviewUrl };
}

function createPreviewBlobUrlFromBase64(dataBase64: string, mime: string): string | undefined {
  if (!dataBase64) return undefined;
  try {
    const bin = atob(dataBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime || "image/png" }));
  } catch {
    return undefined;
  }
}

export async function nativeItemToPreparedUpload(
  item: ClipboardMediaItem
): Promise<PreparedUploadFile> {
  const safeMime = item.mime || "application/octet-stream";
  const isImage = isImageMimeOrName(safeMime, item.filename);
  let localPreviewUrl: string | undefined;
  if (isImage && item.dataBase64) {
    try {
      const resp = await fetch(`data:${safeMime};base64,${item.dataBase64}`);
      const blob = await resp.blob();
      if (blob.size > 0) {
        localPreviewUrl = URL.createObjectURL(blob);
      }
    } catch {
      localPreviewUrl = undefined;
    }
    if (!localPreviewUrl) {
      localPreviewUrl = createPreviewBlobUrlFromBase64(item.dataBase64, safeMime);
    }
  }
  return {
    filename: item.filename,
    mime: safeMime,
    dataBase64: item.dataBase64,
    isImage,
    localPreviewUrl,
  };
}

function htmlHasStandaloneImage(dt: DataTransfer, cleanedPlainText: string): boolean {
  const html = dt.getData("text/html") || "";
  if (!html || !/<img\b/i.test(html)) return false;
  if (
    html.includes("<table") ||
    html.includes("office:excel") ||
    html.includes("office:word") ||
    html.includes("docs-internal-guid")
  ) {
    return false;
  }
  // Feishu / Lark / WeChat / Electron apps often wrap copied screenshots in HTML `<img ...>` with empty, replacement, or filename-only text.
  if (
    !cleanedPlainText ||
    isSingleImageFilename(cleanedPlainText) ||
    isLocalImagePath(cleanedPlainText)
  ) {
    return true;
  }
  // Strip HTML tags to see if there is real prose alongside the `<img>` (if not, it's a pure image paste!).
  const textOutsideTags = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ");
  return stripInvisibleClipboardChars(textOutsideTags).length === 0;
}

async function extractDataUrlImagesFromHtml(html: string): Promise<PreparedUploadFile[]> {
  if (!html || !html.includes("data:image/")) return [];
  const results: PreparedUploadFile[] = [];
  const re = /<img[^>]+src=["'](data:(image\/[a-z0-9.+-]+);base64,([^"']+))["']/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(html)) !== null && results.length < 10) {
    const mime = (match[2] || "image/png").toLowerCase();
    const b64 = (match[3] || "").replace(/\s+/g, "");
    if (!b64) continue;
    const ext = extensionForMime(mime);
    const filename = `paste-${formatPasteTimestamp()}${idx > 0 ? `-${idx + 1}` : ""}.${ext}`;
    idx += 1;
    results.push(
      await nativeItemToPreparedUpload({
        filename,
        mime,
        dataBase64: b64,
      })
    );
  }
  return results;
}

export async function prepareDroppedPaths(paths: string[]): Promise<PreparedUploadFile[]> {
  const rawItems = await readDroppedFilesInRust(paths);
  const prepared: PreparedUploadFile[] = [];
  for (const item of rawItems) {
    prepared.push(await nativeItemToPreparedUpload(item));
  }
  return prepared;
}

export function extractSyncClipboardFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const push = (f: File | null) => {
    if (!f || f.size === 0) return;
    const key = `${f.name}|${f.size}|${f.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(f);
  };
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file") {
        push(item.getAsFile());
      }
    }
  }
  if (dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      push(file);
    }
  }
  return out;
}

function isRichTextWithSnapshotImage(dt: DataTransfer, plainText: string): boolean {
  if (!plainText.trim()) return false;
  const types = Array.from(dt.types || []);
  if (types.includes("Files")) return false;
  if (isSingleImageFilename(plainText) || isStandaloneHttpUrl(plainText)) return false;
  const html = dt.getData("text/html") || "";
  if (!html) return false;
  const isOfficeOrSheet =
    html.includes("<table") ||
    html.includes("office:excel") ||
    html.includes("office:word") ||
    html.includes("docs-internal-guid");
  if (isOfficeOrSheet) return true;
  if (html.includes("Apple-interchange-newline") && !html.includes("<img")) return true;
  return false;
}

export function formatUploadedMarkdown(
  uploaded: {
    shortUrl: string;
    width: number;
    height: number;
    originalFilename: string;
  },
  isImage: boolean
): string {
  const safeName = uploaded.originalFilename.replace(/[[\]|]/g, "_");
  if (isImage && uploaded.width > 0 && uploaded.height > 0) {
    return `![${safeName}|${uploaded.width}x${uploaded.height}](${uploaded.shortUrl})`;
  }
  if (isImage) {
    return `![${safeName}](${uploaded.shortUrl})`;
  }
  return `[${safeName}|attachment](${uploaded.shortUrl})`;
}

export function buildUploadPlaceholder(
  filename: string,
  isImage: boolean,
  uniqueTag: string
): string {
  const safe = filename.replace(/[[\]()]/g, "_");
  const prefix = isImage ? "!" : "";
  return `${prefix}[正在上传：${safe}…](${uniqueTag})`;
}

const UNFINISHED_UPLOAD_PLACEHOLDER_TEST_RE =
  /!?\[正在上传[^\]]*\]\((?:uploading-[a-z0-9_-]+|uploading:\/\/pending-[a-z0-9_-]+)\)|!?\[Uploading:\s*[^\]]+\]\(\)/i;

const UNFINISHED_UPLOAD_PLACEHOLDER_STRIP_LINE_RE =
  /\n?!?\[正在上传[^\]]*\]\((?:uploading-[a-z0-9_-]+|uploading:\/\/pending-[a-z0-9_-]+)\)\n?|\n?!?\[Uploading:\s*[^\]]+\]\(\)\n?/gi;

export function hasUnfinishedUploadPlaceholder(raw: string): boolean {
  if (!raw) return false;
  return UNFINISHED_UPLOAD_PLACEHOLDER_TEST_RE.test(raw);
}

export function stripUploadPlaceholders(raw: string): string {
  if (!raw || !hasUnfinishedUploadPlaceholder(raw)) return raw;
  return raw
    .replace(UNFINISHED_UPLOAD_PLACEHOLDER_STRIP_LINE_RE, (match) =>
      match.startsWith("\n") && match.endsWith("\n") ? "\n" : ""
    )
    .replace(/\n{3,}/g, "\n\n");
}

export interface HandlePasteOptions {
  textarea: HTMLTextAreaElement | null;
  value: string;
  onUploadFiles: (files: PreparedUploadFile[]) => void;
  onInsertText: (text: string) => void;
  onWrapSelectionWithUrl?: (url: string) => boolean;
}

/**
 * Handles image/file paste (browser clipboard + macOS native NSPasteboard fallback for Finder files / TIFF / HEIC)
 * and official Discourse smart-URL wrapping onto selected text, while never interfering with normal text paste.
 */
export function handleComposerTextareaPaste(
  e: React.ClipboardEvent<HTMLElement>,
  opts: HandlePasteOptions
): void {
  const dt = e.clipboardData;
  if (!dt) return;

  const plainText = dt.getData("text/plain") || "";
  const cleanedPlain = stripInvisibleClipboardChars(plainText);
  const htmlData = dt.getData("text/html") || "";
  const types = Array.from(dt.types || []);
  const syncFiles = extractSyncClipboardFiles(dt);
  const hasAnyFileItem = Array.from(dt.items || []).some((it) => it.kind === "file");

  // 1. Direct WebKit/Chromium clipboard files (screenshots, copied browser images, dragged/copied files)
  if (syncFiles.length > 0 && !isRichTextWithSnapshotImage(dt, cleanedPlain)) {
    const hasImage = syncFiles.some((f) => isImageMimeOrName(f.type, f.name));
    if (hasImage || !cleanedPlain || types.includes("Files")) {
      e.preventDefault();
      void Promise.all(syncFiles.map((f, idx) => fileToPreparedUpload(f, idx))).then(
        (prepared) => {
          if (prepared.length > 0) {
            opts.onUploadFiles(prepared);
          } else if (plainText) {
            opts.onInsertText(plainText);
          }
        }
      );
      return;
    }
  }

  // 2. Official Discourse smart URL paste: pasting a URL over selected text wraps it as `[selection](url)`
  if (
    syncFiles.length === 0 &&
    !hasAnyFileItem &&
    opts.onWrapSelectionWithUrl &&
    isStandaloneHttpUrl(plainText)
  ) {
    if (opts.onWrapSelectionWithUrl(plainText.trim())) {
      e.preventDefault();
      return;
    }
  }

  // 3. macOS Native NSPasteboard + HTML data-URI fallback:
  //    - Empty or replacement-only text (`\uFFFC` / whitespace): Feishu/WeChat/macOS screenshots (PNG/TIFF/NSImage)
  //    - Zero-byte promised file items in WKWebView (common when Feishu copies screenshots directly to clipboard)
  //    - Finder / Feishu file copies (bare filename, `file://` path, `Files` type, or standalone `<img ...>` HTML wrapper)
  if (syncFiles.length === 0) {
    const noMeaningfulText = cleanedPlain.length === 0;
    const standaloneHtmlImage = htmlHasStandaloneImage(dt, cleanedPlain);
    const maybeMediaPaste =
      noMeaningfulText ||
      hasAnyFileItem ||
      types.includes("Files") ||
      types.some((t) => t.toLowerCase().startsWith("image/")) ||
      isSingleImageFilename(cleanedPlain) ||
      isLocalImagePath(cleanedPlain) ||
      standaloneHtmlImage;
    if (maybeMediaPaste) {
      e.preventDefault();
      // Always allow both file URLs AND native image data (`onlyFileUrls = false`):
      // Feishu frequently puts filename/HTML metadata alongside raw PNG/TIFF bytes without a `file://` URL.
      void readClipboardMediaInRust(false).then(async (res) => {
        if (res.items && res.items.length > 0) {
          const prepared: PreparedUploadFile[] = [];
          for (const item of res.items) {
            prepared.push(await nativeItemToPreparedUpload(item));
          }
          if (prepared.length > 0) {
            opts.onUploadFiles(prepared);
            return;
          }
        }
        const htmlDataImages = await extractDataUrlImagesFromHtml(htmlData);
        if (htmlDataImages.length > 0) {
          opts.onUploadFiles(htmlDataImages);
          return;
        }
        if (plainText && cleanedPlain.length > 0) {
          opts.onInsertText(plainText);
        }
      });
    }
  }
}
