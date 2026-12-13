import {useEffect, useRef, useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import {destinations, featureMarkdown, readGuestChoice, writeGuestChoice, type Destination} from "../lib/guestAndLinks";
import {DESKTOP_APP_VERSION, exportDiagLogToFile, getDiagEntries} from "../lib/diagnostics";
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

export function FeaturePicker({select,selected}:{select:(markup:string)=>void;selected:()=>string}) {
  const [query,setQuery]=useState("");
  const [cursor,setCursor]=useState(0);
  const items=destinations.filter(d=>(d.path+" "+d.terms+" "+d.id).toLowerCase().includes(query.trim().toLowerCase()));
  const pick=(item:Destination)=>select(featureMarkdown(item,selected()));
  const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{box.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({block:"nearest"});},[cursor]);
  return <div ref={box} className="max-h-[32vh] min-w-0 overflow-y-auto text-sm">
    <input autoFocus type="search" placeholder="搜索功能，如更新、网络、日志" aria-label="搜索功能" value={query}
      className="mb-1 w-full rounded-lg border border-[var(--hairline)] bg-[var(--card-surface)] px-3 py-2"
      onChange={e=>{setQuery(e.target.value);setCursor(0);}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing || !items.length)return;
        if(["ArrowDown","ArrowUp","Enter"].includes(e.key)){
          e.preventDefault();e.stopPropagation();
          if(e.key==="Enter")pick(items[cursor]);
          else setCursor((cursor+(e.key==="ArrowDown"?1:-1)+items.length)%items.length);
        }
      }}/>
    {items.map((item,i)=><button type="button" key={item.id} aria-current={i===cursor}
      className="lindo-interactive flex min-h-10 w-full items-center justify-between rounded-lg px-3 aria-current:bg-[var(--active-chip-bg)]"
      onMouseDown={e=>e.preventDefault()} onClick={()=>pick(item)}>{item.path.split(" → ")[1]}
      <small className="text-[var(--ink-secondary)]">{item.path.split(" → ")[0]}</small></button>)}
    {!items.length&&<p className="p-3">未找到对应功能</p>}
  </div>;
}

export function CopyFeature({id}:{id: Destination["id"]}) {
  const item=destinations.find(d=>d.id===id)!;
  const [menu,show]=useState(false);
  const [fallback,setFallback]=useState("");
  const [copied,setCopied]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(copied){const t=setTimeout(()=>setCopied(false),1600);return ()=>clearTimeout(t);}},[copied]);
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);setCopied(true);show(false);trigger.current?.focus();}
    catch{setFallback(text);}
  }
  return <>
    <button ref={trigger} type="button" title={"复制页面链接 · "+item.path+"（右键复制为 Markdown）"} aria-label={"复制页面链接 · "+item.path}
      className="lindo-interactive inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs text-[var(--ink-secondary)]"
      onClick={e=>{e.stopPropagation();void copy(item.url);}} onContextMenu={e=>{e.preventDefault();e.stopPropagation();setFallback("");show(true);}}>
      <I.Link size={17}/>{copied&&<span role="status">已复制</span>}
    </button>
    {(menu||fallback)&&<FeatureFrame title={item.path} close={()=>{show(false);setFallback("");}}>
      {fallback?<input className="w-full select-text" aria-label="手动复制" readOnly value={fallback} autoFocus onFocus={e=>e.target.select()}/>:
        <div className="flex flex-col gap-2"><button type="button" className="p-2" onClick={()=>copy(item.url)}>复制页面链接</button>
        <button type="button" className="p-2" onClick={()=>copy(featureMarkdown(item))}>复制为 Markdown</button></div>}
    </FeatureFrame>}
  </>;
}

export function FeatureFrame({title,close,children,id}:{title:string;close:()=>void;children:ReactNode;id?:Destination["id"]}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=dialog.current;
    node?.showModal?.();
    return ()=>node?.close?.();
  },[]);
  return createPortal(<dialog ref={dialog} aria-label={title} onCancel={e=>{e.preventDefault();close();}}
    onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)close();}}
    className="fixed m-auto max-h-[86vh] w-[460px] max-w-[94vw] overflow-y-auto rounded-2xl bg-[var(--card-surface)] text-[var(--ink-primary)] shadow-2xl backdrop:bg-black/50">
    <div className="p-4"><header className="mb-3 flex items-center gap-2">
      <strong className="grow text-base">{title}</strong>{id&&<CopyFeature id={id}/>}
      <button type="button" aria-label="关闭" className="lindo-interactive p-2" onClick={close}><I.Close size={17}/></button>
    </header>{children}</div>
  </dialog>,document.body);
}

export function DiagnosticEntry({authorized,user}:{authorized:boolean;user?:string}) {
  const [notice,setNotice]=useState("");
  return <div className="text-sm">
    <p>本机记录了 {getDiagEntries("ALL").length} 条诊断日志。导出前请确认内容，分享前检查个人信息。</p>
    <button className="mt-4 rounded-xl bg-[var(--active-chip-bg)] px-4 py-2 text-[var(--active-chip-text)]" onClick={async()=>{
      try{const path=await exportDiagLogToFile(DESKTOP_APP_VERSION,authorized,"ALL",user);setNotice("已导出 "+path.split(/[/\\]/).pop());}
      catch{setNotice("导出未完成");}
    }}>导出日志</button><p role="status">{notice}</p>
  </div>;
}
