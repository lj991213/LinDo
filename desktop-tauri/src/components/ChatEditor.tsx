import { bareFeaturePattern, resolveFeature } from "../lib/featureRoutes";
import { FeaturePicker } from "./FeatureControls";
import { pastedFeature } from "../lib/guestAndLinks";
import { useCallback, useEffect, useRef, useState, useLayoutEffect, type ClipboardEvent, type MutableRefObject, type RefObject, type KeyboardEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { downloadAndOpenSiteAttachment, fetchForumTemplates, isSiteAttachmentUrl, SiteError, uploadMediaToSite } from "../lib/api";
import { chatFile, isChatImageFile, type ChatFile } from "../lib/communityTools";
import { discardFailedBlob, reloadDirectImageCache, useForumImageSrc } from "../lib/forumMedia";
import { fileToPreparedUpload, handleComposerTextareaPaste, type PreparedUploadFile } from "../lib/composerMedia";
import { dateMarkup } from "../lib/forumComposerTools";
import { expandForumTemplate, type ForumTemplate } from "../lib/composerTemplates";
import { LinDoIcons as I } from "./LinDoIcons";

const styleOrLink = /\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\*[^*\n]+\*|\[[^\]\n]+\]\((?:https?:\/\/|#lindo-go-|lindo:\/\/go\/)[^\s()]+\)/;
const marks = new RegExp(styleOrLink.source + "|" + bareFeaturePattern.source, "g");
function formatted(raw: string, onWeb?: (url: string) => void) {
  const parts = [];
  let i = 0;
  for (const m of raw.matchAll(marks)) {
    parts.push(raw.slice(i, m.index));
    const s = m[0];
    if (s.startsWith("[") || s.startsWith("lindo://go/")) {
      const [label, href] = s.startsWith("[") ? s.slice(1,-1).split("](") : [s, s];
      const local = resolveFeature(href);
      if (local) parts.push(<a key={m.index} href={local.anchor} onClick={e => e.preventDefault()}>{label}</a>);
      else if (/^https?:\/\//.test(href)) parts.push(<a key={m.index} href={href} onClick={e => {
        e.preventDefault();
        if (onWeb && (isSiteAttachmentUrl(href) || /^https?:\/\/(?:www\.)?linux\.do(?:[/?#]|$)/i.test(href))) {
          onWeb(href);
        } else if (isSiteAttachmentUrl(href)) {
          void downloadAndOpenSiteAttachment(href, label).catch(() => {});
        } else {
          void openUrl(href);
        }
      }}>{label}</a>);
      else parts.push(s);
    } else if (s.startsWith("**")) parts.push(<b key={m.index}>{s.slice(2,-2)}</b>);
    else if (s.startsWith("~~")) parts.push(<s key={m.index}>{s.slice(2,-2)}</s>);
    else if (s.startsWith("`")) parts.push(<code key={m.index}>{s.slice(1,-1)}</code>);
    else parts.push(<i key={m.index}>{s.slice(1,-1)}</i>);
    i = m.index + s.length;
  }
  parts.push(raw.slice(i));
  return parts;
}

export function ChatBody({text, onWeb}: {text: string; onWeb?: (url: string) => void}) {
  const local = text.replace(/\[date=(\d{4}-\d\d-\d\d)(?: time=(\d\d:\d\d):00)? timezone="([^"]{1,80})"\]/g,
    (all, date, time, zone) => {
      if (!dateMarkup(date, time || "", zone)) return all;
      if (!time) return date.replaceAll("-", "/");
      const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return date.replaceAll("-", "/") + " " + time + (zone === localZone ? "" : " " + zone);
    });
  return <>{formatted(local, onWeb)}</>;
}

export function FileLink({
  file,
  onWeb,
  onVerify,
  onNotify,
}: {
  file: ChatFile;
  onWeb?: (url: string) => void;
  onVerify?: () => void;
  onNotify?: (text: string) => void;
}) {
  const isImage = isChatImageFile(file);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const handleFail = useCallback(() => setFailed(true), []);
  const rawPreviewUrl = isImage ? (file.thumbnailUrl || file.url) : null;
  const previewSrc = useForumImageSrc(rawPreviewUrl, "", attempt, handleFail);
  useEffect(() => { setFailed(false); setAttempt(0); }, [file.url, file.thumbnailUrl]);
  const openAttachment = () => {
    if (isImage && failed) {
      if (rawPreviewUrl) {
        discardFailedBlob(rawPreviewUrl, previewSrc || undefined);
        reloadDirectImageCache(previewSrc || rawPreviewUrl);
      }
      setFailed(false);
      setAttempt(n => n + 1);
      return;
    }
    if (isImage) {
      if (onWeb) onWeb(file.url);
      else void openUrl(file.url);
      return;
    }
    if (saving) return;
    setSaving(true);
    onNotify?.("正在准备下载附件…");
    void downloadAndOpenSiteAttachment(file.url, file.name)
      .then((res) => {
        onNotify?.(`已保存并在文件夹中定位：${res.fileName}`);
      })
      .catch((err: unknown) => {
        if (err instanceof SiteError && err.isCancelled) {
          onNotify?.("");
          return;
        }
        if (err instanceof SiteError && err.isVerification) {
          onNotify?.(err.message || "下载附件需要先完成站点安全验证");
          onVerify?.();
          return;
        }
        if (err instanceof SiteError && err.isAuthRequired) {
          onNotify?.(err.message || "登录后可下载社区附件");
          return;
        }
        onNotify?.(err instanceof Error && err.message ? err.message : "附件下载失败，请稍后重试");
      })
      .finally(() => {
        setSaving(false);
      });
  };
  return <button className="chat-file" disabled={saving} onClick={openAttachment} title={saving ? `正在准备保存 ${file.name}` : `另存为 ${file.name}`}>
    {isImage && (failed ? (
      <span className="chat-file-fallback"><I.Refresh size={14}/> 图片加载失败，点击重试</span>
    ) : previewSrc ? (
      <img key={`${rawPreviewUrl || file.url}:${attempt}`} width="180" loading="lazy" src={previewSrc} alt={file.name} onError={handleFail} />
    ) : (
      <span className="chat-file-fallback">正在加载图片…</span>
    ))}
    <span><I.Paperclip size={14}/> {saving ? `正在准备 ${file.name}…` : file.name}</span>
  </button>;
}

// Read only text and supported inline styles. Do not pass pasted HTML to the server.
function draftText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  const children = Array.from(node.childNodes);
  if (children.length === 1 && children[0].nodeName === "BR") return "";
  const text = children.map(draftText).join("");
  switch (node.nodeName) {
    case "B": case "STRONG": return "**" + text + "**";
    case "I": case "EM": return "*" + text + "*";
    case "STRIKE": case "S": return "~~" + text + "~~";
    case "CODE": return "`" + text + "`";
    case "A": return "[" + text + "](" + (node as HTMLElement).getAttribute("href") + ")";
    case "BR": return "\n";
    case "DIV": return (!(node as HTMLElement).hasAttribute("role") && node.previousSibling ? "\n" : "") + text;
    default: return text;
  }
}

type EditorProps = {
  owner: string; channel: string; id: number; peer?: string; draft: string;
  input: RefObject<HTMLTextAreaElement | null>; edit: (v:string) => void;
  disabled: boolean; paused: boolean; file?: ChatFile; attach: (file?: ChatFile) => void;
  uploading: boolean; setUploading: (v:boolean) => void;
  onUploadErrorChange?: (hasError: boolean) => void;
  onNotify?: (text: string) => void;
  uploadPreparedRef?: MutableRefObject<((items: PreparedUploadFile[]) => void) | null>;
  onVerify?: () => void; verifyNeeded?: boolean; lastVerifiedAtMs?: number | null;
  panel: boolean; setPanel: (v:boolean) => void; keyDown: (e: KeyboardEvent) => void;
};

export function ChatEditor({ owner, channel, id, peer, draft, input, edit, disabled, paused, file, attach,
  uploading, setUploading, onUploadErrorChange, onNotify, uploadPreparedRef, onVerify, verifyNeeded, lastVerifiedAtMs = null, panel, setPanel, keyDown }:EditorProps) {
  const [tool, setTool] = useState<"tools"|"date"|"templates"|"feature">("tools");
  const [rich, setRich] = useState(false);
  const [bar, setBar] = useState(false);
  const [date, setDate] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset()*60000).toISOString().slice(0,10));
  const [time, setTime] = useState("");
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [templates, setTemplates] = useState<ForumTemplate[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [uploadVerifyRequired, setUploadVerifyRequired] = useState(false);
  const [pendingRetry, setPendingRetry] = useState<PreparedUploadFile | null>(null);
  const [templateError, setTemplateError] = useState("");
  const [previewThumb, setPreviewThumb] = useState<{ url: string; fileId?: number } | null>(null);
  const mountedRef = useRef(true);
  const uploadGenRef = useRef(0);
  const previewThumbRef = useRef<{ url: string; fileId?: number } | null>(null);
  previewThumbRef.current = previewThumb;
  const setManagedPreview = useCallback((next: { url: string; fileId?: number } | null) => {
    const prev = previewThumbRef.current;
    if (prev && prev.url !== next?.url) {
      URL.revokeObjectURL(prev.url);
    }
    previewThumbRef.current = next;
    setPreviewThumb(next);
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      uploadGenRef.current += 1;
      if (previewThumbRef.current) {
        URL.revokeObjectURL(previewThumbRef.current.url);
        previewThumbRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    if (!uploading && !file && !pendingRetry && previewThumbRef.current) {
      setManagedPreview(null);
    } else if (!uploading && file && previewThumbRef.current?.fileId != null && previewThumbRef.current.fileId !== file.id) {
      setManagedPreview(null);
    }
  }, [uploading, file, pendingRetry, setManagedPreview]);
  const prevVerifyNeeded = useRef(Boolean(verifyNeeded));
  const prevVerifiedAtRef = useRef<number | null>(lastVerifiedAtMs ?? null);
  useEffect(() => { onUploadErrorChange?.(Boolean(error || pendingRetry)); }, [error, pendingRetry, onUploadErrorChange]);
  // Completing site verification does NOT upload the pending file.
  // Keep the error gate active until the user retries upload successfully OR explicitly abandons the attachment.
  useEffect(() => {
    const prevNeeded = prevVerifyNeeded.current;
    prevVerifyNeeded.current = Boolean(verifyNeeded);
    const verifiedJustNow = Boolean(lastVerifiedAtMs && lastVerifiedAtMs !== prevVerifiedAtRef.current);
    if (verifiedJustNow) prevVerifiedAtRef.current = lastVerifiedAtMs;
    if ((verifiedJustNow || (prevNeeded && !verifyNeeded)) && uploadVerifyRequired) {
      setUploadVerifyRequired(false);
      const nameLabel = pendingRetry?.filename ? `「${pendingRetry.filename}」` : "";
      setError(`验证已完成，待传附件${nameLabel}尚未上传，请点击重新上传或放弃附件`);
    }
  }, [verifyNeeded, lastVerifiedAtMs, uploadVerifyRequired, pendingRetry]);
  const fetching = useRef(false);
  const lock = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const markup = dateMarkup(date, time, zone.trim());
  const richSeed = useRef("");
  const selection = useRef<[number,number] | null>(null);
  const fitDraft = useCallback(() => {
    const field = input.current;
    if (!field || !field.clientWidth) return;
    field.style.height = "auto";
    field.style.height = Math.min(134, field.scrollHeight) + "px";
  }, [input]);
  useLayoutEffect(fitDraft, [draft, rich, fitDraft]);
  // Dragging the split or opening a collapsed pane can rewrap an unchanged draft.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    let width = field.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (width === field.clientWidth) return;
      width = field.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitDraft);
    });
    observer.observe(field);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [rich, input, fitDraft]);
  useLayoutEffect(() => {
    const pos = selection.current;
    if (!pos) return;
    if (input.current) {
      input.current.setSelectionRange(...pos);
      selection.current = null;
    } else if (box.current) {
      // Opening the menu must not move focus or dismiss it. Save the range for the next insertion.
      const root = box.current;
      const offset = (n: number) => {
        let plain = n;
        for (const m of richSeed.current.matchAll(marks)) {
          if (n <= m.index) break;
          const token = m[0], left = token.startsWith("**") || token.startsWith("~~") ? 2 : 1;
          const last = token.startsWith("[") ? token.indexOf("]") : token.length - left;
          plain -= Math.min(n - m.index, left) + Math.max(0, Math.min(n - m.index, token.length) - last);
        }
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const length = node.textContent?.length ?? 0;
          if (plain <= length) return [node, plain] as const;
          plain -= length;
        }
        return [root, root.childNodes.length] as const;
      };
      const selected = document.createRange();
      selected.setStart(...offset(pos[0]));
      selected.setEnd(...offset(pos[1]));
      range.current = selected;
    }
  }, [rich, input]);
  useLayoutEffect(() => {
    if (box.current && !draft) {
      box.current.replaceChildren();
      range.current = null;
    }
  }, [draft]);
  const insert = (before:string, after = "", placeholder = "") => {
    setPanel(false);
    if (disabled) return;
    const el = input.current;
    if (el) {
      const i = el.selectionStart, j = el.selectionEnd;
      const part = after ? draft.slice(i,j) || placeholder : "";
      edit(draft.slice(0,i) + before + part + after + draft.slice(j));
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(i + before.length, i + before.length + part.length);
      });
    } else if (box.current) {
      box.current.focus();
      const sel = window.getSelection();
      if (range.current && box.current.contains(range.current.commonAncestorContainer)) {
        sel?.removeAllRanges();
        sel?.addRange(range.current);
      }
      const style = after && (before === "**" ? "bold" : before === "*" ? "italic" : before === "~~" ? "strikeThrough" : "");
      if (style) document.execCommand(style);
      else document.execCommand("insertText", false, before + (after ? sel?.toString() || placeholder : "") + after);
      edit(draftText(box.current));
      range.current = null;
    }
  };
  const uploadPrepared = useCallback(async (items: PreparedUploadFile[]) => {
    const revokeAll = (list: PreparedUploadFile[]) => {
      for (const it of list) {
        if (it.localPreviewUrl) URL.revokeObjectURL(it.localPreviewUrl);
      }
    };
    if (!items.length) return;
    if (!mountedRef.current || disabled || lock.current || uploading) {
      revokeAll(items);
      return;
    }
    if (paused) {
      revokeAll(items);
      onNotify?.("站点连接恢复后再上传附件");
      return;
    }
    if (file) {
      revokeAll(items);
      onNotify?.("当前消息已有 1 个附件，请先移除现有附件后再粘贴或拖入新文件");
      return;
    }
    const [first, ...rest] = items;
    revokeAll(rest);
    if (rest.length > 0) {
      onNotify?.("单条聊天消息仅支持 1 个附件，已附加上传第一个文件");
    }
    const approxBytes = Math.floor((first.dataBase64.replace(/=+$/, "").length * 3) / 4);
    if (!first.dataBase64 || approxBytes <= 0 || approxBytes > 20 * 1024 * 1024) {
      if (first.localPreviewUrl) URL.revokeObjectURL(first.localPreviewUrl);
      setError("请选择不超过 20 MB 的非空文件");
      return;
    }
    const gen = ++uploadGenRef.current;
    lock.current = true;
    setError("");
    setUploadVerifyRequired(false);
    setPendingRetry(null);
    setUploading(true);
    if (first.isImage && first.localPreviewUrl) {
      setManagedPreview({ url: first.localPreviewUrl });
    } else if (first.localPreviewUrl) {
      URL.revokeObjectURL(first.localPreviewUrl);
    }
    try {
      const data = await uploadMediaToSite(first.filename, first.mime, first.dataBase64, undefined, "chat-composer");
      if (!mountedRef.current || gen !== uploadGenRef.current) return;
      const valid = chatFile(data.uploadId, data.originalFilename, data.url, {
        width: data.width,
        height: data.height,
        isImage: first.isImage || first.mime.startsWith("image/") || (data.width > 0 && data.height > 0),
      });
      if (!valid) throw Error("未取得有效的附件信息，请重新选择");
      if (previewThumbRef.current) {
        setManagedPreview({ url: previewThumbRef.current.url, fileId: valid.id });
      }
      setPendingRetry(null);
      attach(valid);
    } catch (e) {
      if (!mountedRef.current || gen !== uploadGenRef.current) return;
      const needsVerify = e instanceof SiteError && (e.isVerification || e.isChallenge429);
      const isRetriable =
        needsVerify ||
        (e instanceof SiteError && (e.status === 429 || (e.status != null && e.status >= 500)));
      if (isRetriable) {
        setPendingRetry({
          filename: first.filename,
          mime: first.mime,
          dataBase64: first.dataBase64,
          isImage: first.isImage,
        });
      } else {
        setManagedPreview(null);
        setPendingRetry(null);
      }
      setUploadVerifyRequired(needsVerify);
      const detail = e instanceof Error && e.message.trim() ? e.message.trim() : "";
      if (needsVerify) {
        setError(`附件「${first.filename}」上传失败，需要完成站点验证后重新上传或放弃附件`);
      } else if (detail) {
        setError(`附件「${first.filename}」上传失败：${detail}`);
      } else {
        setError(`附件「${first.filename}」上传失败，请重新选择`);
      }
    } finally {
      if (gen === uploadGenRef.current) {
        lock.current = false;
        if (mountedRef.current) setUploading(false);
      }
    }
  }, [attach, disabled, file, onNotify, paused, setManagedPreview, setUploading, uploading]);

  useEffect(() => {
    if (!uploadPreparedRef) return;
    uploadPreparedRef.current = (items: PreparedUploadFile[]) => {
      void uploadPrepared(items);
    };
    return () => {
      uploadPreparedRef.current = null;
    };
  }, [uploadPrepared, uploadPreparedRef]);

  async function upload(item: File) {
    if (disabled || paused || lock.current || file || uploading) return;
    if (!item.size || item.size > 20 * 1024 * 1024) {
      setError("请选择不超过 20 MB 的非空文件");
      return;
    }
    try {
      const f = await fileToPreparedUpload(item);
      await uploadPrepared([f]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败，请重新选择");
    }
  }

  const handleRichPlainPaste = (e: ClipboardEvent<HTMLDivElement>, raw: string) => {
    const sel = window.getSelection();
    const selected = sel?.toString() ?? "";
    let text = raw;
    if (sel?.rangeCount && e.currentTarget.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0);
      const before = r.cloneRange();
      before.selectNodeContents(e.currentTarget);
      before.setEnd(r.startContainer, r.startOffset);
      const after = r.cloneRange();
      after.selectNodeContents(e.currentTarget);
      after.setStart(r.endContainer, r.endOffset);
      text = pastedFeature(raw, before.toString(), after.toString(), selected) ?? raw;
    }
    document.execCommand("insertText", false, text);
  };
  async function loadTemplates() {
    setTool("templates");
    if (templates || fetching.current || paused) return;
    fetching.current = true;
    setTemplateError("");
    try { setTemplates(await fetchForumTemplates(owner)); }
    catch (e) { setTemplateError(e instanceof Error ? e.message : "模板加载失败"); }
    finally { fetching.current = false; }
  }
  const url = "https://linux.do/chat/c/-/" + id;
  const matches = templates?.filter(t => [t.title,t.content,...t.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    {(error || uploading || file || pendingRetry) && <div className={"chat-file-row" + (error ? " is-error" : "")} role="status">
      {previewThumb && !error ? (
        <img className="chat-file-thumb" src={previewThumb.url} alt={file?.name || "待上传图片"} />
      ) : (
        <I.Paperclip size={16}/>
      )}
      <span>{error || (uploading ? "正在上传…" : file?.name || pendingRetry?.filename)}</span>
      {!uploading && error && (uploadVerifyRequired || verifyNeeded) && onVerify && (
        <button type="button" className="chat-verify-btn" onClick={onVerify}>去验证</button>
      )}
      {!uploading && pendingRetry && !uploadVerifyRequired && !verifyNeeded && (
        <button type="button" className="chat-verify-btn" disabled={disabled || paused}
          onClick={() => void uploadPrepared([pendingRetry])}>重新上传</button>
      )}
      {!uploading && <button disabled={disabled} className="icon"
        aria-label={file ? "移除附件" : "关闭上传提示"}
        title={file ? "移除附件" : pendingRetry ? "放弃待传附件" : "关闭上传提示"}
        onClick={() => { uploadGenRef.current += 1; setError(""); setUploadVerifyRequired(false); setPendingRetry(null); setManagedPreview(null); attach(); }}><I.Close size={15}/></button>}
    </div>}
    {bar && <div className="chat-format" role="toolbar" aria-label="格式工具栏">
      {([["加粗",I.Bold,"**"],["斜体",I.Italic,"*"],["删除线",null,"~~"],["行内代码",I.Code,"`"],
        ["链接",I.Link,"[","](https://)","链接文字"],["引用",I.Quote,"> ","\n","引用内容"],
        ["无序列表",I.ListBullet,"- ","\n","列表项"]] as const).map(([label,Icon,start,end,hint]) =>
        <button key={label} aria-label={label} title={label} className="icon" disabled={disabled}
          onMouseDown={e => e.preventDefault()} onClick={() => insert(start,end ?? start,hint)}>{Icon ? <Icon size={17}/> : <s>S</s>}</button>)}
    </div>}
    <input ref={picker} type="file" hidden onChange={e => {
      const item = e.target.files?.[0]; e.target.value = "";
      if (item) void upload(item);
    }}/>
    <button className="icon chat-plus" aria-label="聊天工具" aria-expanded={panel} disabled={disabled}
      onClick={() => {setTool("tools"); setPanel(!panel);}}><I.Plus size={21}/></button>
    {panel && <div className="chat-tools" onKeyDown={e => { if(e.key === "Escape") {e.preventDefault(); setPanel(false);} }}>
      <header>{tool === "tools" ? "聊天工具" :
        <button className="icon" title="返回" onClick={() => setTool("tools")}><I.ArrowLeft size={17}/></button>}
        {tool === "date" ? "插入日期/时间" : tool === "templates" ? "插入模板" : tool === "feature" ? "插入功能链接" : ""}
        <button className="icon" aria-label="关闭聊天工具" onClick={() => setPanel(false)}><I.Close size={16}/></button>
      </header>
      {tool === "tools" ? <>
        <button disabled={paused || uploading || !!file} onClick={() => {setPanel(false); picker.current?.click();}}><I.Paperclip size={17}/>附加文件</button>
        <button onClick={() => setTool("date")}><I.Calendar size={17}/>插入日期/时间</button>
        <button onClick={()=>setTool("feature")}><I.Link size={17}/>插入功能链接</button>
        <button disabled={paused && !templates} onClick={loadTemplates}><I.FileText size={17}/>插入模板</button>
        <label><input type="checkbox" checked={rich} onChange={e => {
          if (input.current) {
            selection.current = [input.current.selectionStart, input.current.selectionEnd];
            richSeed.current = draft;
          } else if (draft !== richSeed.current || !selection.current) {
            selection.current = [draft.length, draft.length];
          }
          range.current = null;
          setRich(e.target.checked);
        }}/>富文本</label>
        <label><input type="checkbox" checked={bar} onChange={e => setBar(e.target.checked)}/>格式工具栏</label>
      </> : tool === "feature" ? <FeaturePicker
          selected={()=>input.current ? draft.slice(input.current.selectionStart,input.current.selectionEnd) : range.current?.toString() ?? ""}
          select={text=>insert(text)} /> : tool === "date" ? <>
        <label>日期<input type="date" value={date} onChange={e => setDate(e.target.value)}/></label>
        <label>时间<input type="time" value={time} onChange={e => setTime(e.target.value)}/></label>
        <label>时区<input value={zone} onChange={e => setZone(e.target.value)}/></label>
        <button disabled={!markup} onClick={() => markup && insert(markup)}>插入</button>
      </> : <>
        <input placeholder="搜索模板" value={query} onChange={e => setQuery(e.target.value)}/>
        {templateError ? <button disabled={paused} onClick={loadTemplates}>{templateError} · 重试</button> :
          !matches ? "正在加载模板…" : matches.length ? matches.map(t => <button key={t.id} onClick={() => insert(expandForumTemplate(t.content,
            {my_username:owner,context_title:channel,context_url:url,chat_channel_name:channel,chat_channel_url:url,
             reply_to_username:peer,reply_to_or_last_poster_username:peer}))}>{t.title}</button>) : "没有可用模板"}
      </>}
    </div>}
    <div className="chat-edit" onFocus={() => setPanel(false)}>
      {!draft && <I.Edit size={15}/>}
      {rich ? <div role="textbox" aria-label="输入消息" className="chat-rich" contentEditable={!disabled}
        suppressContentEditableWarning ref={box} onInput={e => edit(draftText(e.currentTarget))}
        onKeyDown={keyDown}
        onDrop={e => {
          if (!e.dataTransfer?.types?.includes("Files")) e.preventDefault();
        }}
        onPaste={e => {
          const raw = e.clipboardData.getData("text/plain");
          handleComposerTextareaPaste(e, {
            textarea: null,
            value: draft,
            onUploadFiles: (files) => { void uploadPrepared(files); },
            onInsertText: (text) => { insert(text); },
          });
          if (e.defaultPrevented) return;
          e.preventDefault();
          handleRichPlainPaste(e, raw);
        }}
        onBlur={() => {
          const selected = window.getSelection();
          if (selected?.rangeCount && box.current?.contains(selected.anchorNode)) {
            range.current = selected.getRangeAt(0).cloneRange();
          }
        }}>{formatted(richSeed.current)}</div> :
        <textarea ref={input} aria-label="输入消息" rows={1} placeholder="输入消息" value={draft} readOnly={disabled}
          onPaste={e => {
            const field = e.currentTarget;
            const raw = e.clipboardData.getData("text/plain");
            const featureText = pastedFeature(raw, draft.slice(0, field.selectionStart), draft.slice(field.selectionEnd), draft.slice(field.selectionStart, field.selectionEnd));
            if (featureText && !e.clipboardData.files.length) {
              e.preventDefault();
              insert(featureText);
              return;
            }
            handleComposerTextareaPaste(e, {
              textarea: field,
              value: draft,
              onUploadFiles: (files) => { void uploadPrepared(files); },
              onInsertText: (text) => { insert(text); },
            });
          }}
          onChange={e => edit(e.target.value)} onKeyDown={keyDown}/>}
    </div>
  </>;
}
