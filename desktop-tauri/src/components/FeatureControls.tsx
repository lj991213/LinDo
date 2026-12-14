import { DiagnosticTimeRange } from "./DiagnosticTimeRange";
import { DiagnosticSendError, LINDO_AUTHOR_USERNAME, sendDiagnosticReport } from "../lib/api";
import {useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode} from "react";
import {createPortal} from "react-dom";
import {destinations, featureMarkdown, readGuestChoice, writeGuestChoice, type Destination} from "../lib/guestAndLinks";
import {type DiagnosticHours, DESKTOP_APP_VERSION, saveDiagnostics, getDiagEntries} from "../lib/diagnostics";
import {LinDoIcons as I} from "./LinDoIcons";

export function GuestWelcome({browse}:{browse:(saved:boolean)=>void}) {
  const [remember, setRemember] = useState(false);
  return <div className="flex w-full items-center justify-between gap-2 text-sm">
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[var(--ink-secondary)]">
      <input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>下次打开直接看帖
    </label>
    <button type="button" className="lindo-interactive min-h-11 px-2 text-[var(--active-chip-text)]"
      onClick={()=>{browse(writeGuestChoice(remember?"browse":"welcome"));}}>先逛逛</button>
  </div>;
}

export function GuestPreference() {
  const [on,setOn] = useState(()=>readGuestChoice()==="browse");
  const [error,setError] = useState(false);
  return <label className="lindo-hairline-b flex min-h-12 cursor-pointer items-center gap-3 px-5 py-2 text-sm">
    <I.User size={19}/><span className="grow">下次打开直接看帖
    <small className="block text-[var(--ink-secondary)]">{error?"保存失败，请重试":"仅在未登录时生效"}</small></span>
    <input type="checkbox" role="switch" checked={on} onChange={()=>{
      const ok=writeGuestChoice(on?"welcome":"browse");
      setError(!ok);
      if(ok)setOn(!on);
    }}/>
  </label>;
}

const featureIcons = {
  beta: I.Download, network: I.Globe, diagnostics: I.FileText,
  appearance: I.Layers, apps: I.AppsGrid, shortcuts: I.Terminal,
} satisfies Record<Destination["id"], typeof I.Download>;

export function FeaturePicker({select,selected}:{select:(markup:string)=>void;selected:()=>string}) {
  const [query,setQuery]=useState("");
  const [cursor,setCursor]=useState(0);
  const items=destinations.filter(d=>(d.path+" "+d.terms+" "+d.id).toLowerCase().includes(query.trim().toLowerCase()));
  const pick=(item:Destination)=>select(featureMarkdown(item,selected()));
  const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{box.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({block:"nearest"});},[cursor]);
  return <div ref={box} className="lindo-feature-picker">
    <div className="lindo-feature-search"><I.Search size={16}/>
    <input autoFocus type="search" placeholder="搜索功能" aria-label="搜索功能" value={query}
      onChange={e=>{setQuery(e.target.value);setCursor(0);}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing || !items.length)return;
        if(["ArrowDown","ArrowUp","Enter"].includes(e.key)){
          e.preventDefault();e.stopPropagation();
          if(e.key==="Enter")pick(items[cursor]);
          else setCursor((cursor+(e.key==="ArrowDown"?1:-1)+items.length)%items.length);
        }
      }}/>
    </div>
    {items.map((item,i) => {
      const Icon = featureIcons[item.id];
      return <button type="button" key={item.id} aria-current={i === cursor}
        className="lindo-feature-row" onMouseDown={e => e.preventDefault()} onClick={() => pick(item)}>
        <Icon size={17}/><span>{item.path.split(" → ")[1]}</span>
        <small>{item.path.split(" → ")[0]}</small>
      </button>;
    })}
    {!items.length&&<p className="p-3">未找到对应功能</p>}
  </div>;
}

export function CopyFeature({id}:{id: Destination["id"]}) {
  const item=destinations.find(d=>d.id===id)!;
  const [menu,show]=useState(false);
  const [fallback,setFallback]=useState("");
  const [copied,setCopied]=useState(0);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(copied){const t=setTimeout(()=>setCopied(0),1600);return ()=>clearTimeout(t);}},[copied]);
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);setCopied(count=>count+1);show(false);trigger.current?.focus();}
    catch{setFallback(text);}
  }
  return <>
    <button ref={trigger} type="button" title={"复制页面链接 · "+item.path+"（右键复制为 Markdown）"} aria-label={(copied ? "已复制 · " : "复制页面链接 · ")+item.path}
      className="lindo-interactive lindo-feature-icon" data-copied={copied > 0}
      onClick={e=>{e.stopPropagation();void copy(item.url);}} onContextMenu={e=>{e.preventDefault();e.stopPropagation();setFallback("");show(true);}}>
      {copied ? <I.Check size={17}/> : <I.Link size={17}/>}
    </button>
    {(menu||fallback)&&<FeatureFrame title={item.path} close={()=>{show(false);setFallback("");}}>
      {fallback?<input className="lindo-feature-fallback" aria-label="手动复制" readOnly value={fallback} autoFocus onFocus={e=>e.target.select()}/>:
        <div>
          <button type="button" className="lindo-feature-row" onClick={()=>copy(item.url)}><I.Link size={17}/>复制页面链接</button>
          <button type="button" className="lindo-feature-row" onClick={()=>copy(featureMarkdown(item))}><I.Code size={17}/>复制为 Markdown</button>
        </div>}
    </FeatureFrame>}
  </>;
}

export function FeatureFrame({title,heading,subtitle,close,children,id,compact=false}:{compact?:boolean;title:string;heading?:string;subtitle?:string;close:()=>void;children:ReactNode;id?:Destination["id"]}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const backdropDown=useRef(false);
  useEffect(()=>{
    const node=dialog.current;
    node?.showModal?.();
    node?.focus?.();
    return ()=>node?.close?.();
  },[]);
  const isBackdropHit=(e:ReactMouseEvent<HTMLDialogElement>)=>{
    if(e.target!==e.currentTarget)return false;
    const rect=e.currentTarget.getBoundingClientRect();
    if(rect.width>0&&rect.height>0){
      return e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom;
    }
    return true;
  };
  const visibleTitle = heading ?? (id ? title.split(" → ").at(-1) : title);
  return createPortal(<dialog ref={dialog} tabIndex={-1} aria-label={title} onCancel={e=>{e.preventDefault();close();}}
    onMouseDown={e=>{backdropDown.current=isBackdropHit(e);}}
    onClick={e=>{
      e.stopPropagation();
      const fromBackdrop=backdropDown.current;
      backdropDown.current=false;
      if(!isBackdropHit(e))return;
      const rect=e.currentTarget.getBoundingClientRect();
      if((rect.width===0&&rect.height===0)||fromBackdrop)close();
    }}
    className={"lindo-settings-confirm" + (id === "shortcuts" ? " lindo-feature-wide" : "")}>
    <div className="lindo-settings-confirm-body"><header className={subtitle ? "mb-3.5" : "mb-3 flex items-center gap-1"}>
      <div className="flex items-center gap-1">
        <strong className="min-w-0 grow text-[15.5px] font-semibold">{visibleTitle}</strong>
        {id && <CopyFeature id={id}/>}
        {!compact && <button type="button" aria-label="关闭" className="lindo-interactive lindo-feature-icon" onClick={close}><I.Close size={17}/></button>}
      </div>
      {subtitle && <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--ink-tertiary)" }}>{subtitle}</p>}
    </header>{children}</div>
  </dialog>,document.body);
}

type ExportProps = {
  authorized: boolean;
  user?: string;
  onChat?: (channel: number) => void;
};

export function DiagnosticExportButton({authorized, user, onChat, notify, label, className, version}:
  ExportProps & {notify:(text:string)=>void; label:string; className:string; version?:string}) {
  const [show, setShow] = useState(false);
  const [hours, setHours] = useState<DiagnosticHours>(0);
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const canSend = Boolean(onChat && authorized && user && user !== "linuxdo_user" &&
    user.toLowerCase() !== LINDO_AUTHOR_USERNAME);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const close = () => { if (!running.current) { setShare(false); setShow(false); } };
  const confirm = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    let saved = false;
    try {
      const report = await saveDiagnostics(version || DESKTOP_APP_VERSION, authorized, user, hours);
      if (!report.path) throw new Error("未保存");
      saved = true;
      if (canSend && share && user && onChat) {
        const id = await sendDiagnosticReport(user, report);
        if (mounted.current) onChat(id);
      } else if (mounted.current) {
        notify("已导出 " + report.path.split(/[/\\]/).pop());
      }
    } catch (err) {
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err || "");
      if (!saved && msg.trim().toUpperCase() === "CANCELLED") {
        // User dismissed native Save File dialog; close cleanly without error toast or sending.
      } else if (mounted.current) {
        notify(!saved ? "导出失败" : err instanceof DiagnosticSendError ? err.notice : "已导出，未发送");
      }
    } finally {
      running.current = false;
      if (mounted.current) { setBusy(false); close(); }
    }
  };
  return <>
    <button type="button" className={className} disabled={busy} onClick={() => {
      setHours(0);
      setShare(canSend);
      setShow(true);
    }}><I.Download size={16}/>{label}</button>
    {show && <FeatureFrame title="导出日志？" heading="导出诊断日志" subtitle="已自动过滤 Cookie、Token 与隐私字段" compact close={close}>
      <DiagnosticTimeRange hours={hours} onChange={setHours} disabled={busy}/>
      {canSend && <label className="lindo-settings-check">
        <input type="checkbox" checked={share} disabled={busy} onChange={e => setShare(e.target.checked)}/>
        导出并发给 @{LINDO_AUTHOR_USERNAME}
      </label>}
      <div className="lindo-settings-actions">
        <button type="button" className="lindo-settings-button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="lindo-settings-button is-primary" disabled={busy} onClick={confirm}>
          {busy ? "处理中…" : canSend && share ? "导出并发送" : "导出"}
        </button>
      </div>
    </FeatureFrame>}
  </>;
}

export function DiagnosticEntry(props: ExportProps) {
  const [notice,setNotice]=useState("");
  return <div className="text-sm">
    <p>本机记录了 {getDiagEntries("ALL").length} 条诊断日志。</p>
    <DiagnosticExportButton key={props.authorized ? props.user : ""} {...props} notify={setNotice} label="导出日志"
      className="lindo-settings-button is-primary mt-4"/>
    <p role="status">{notice}</p>
  </div>;
}
