import { CopyFeature } from "./FeatureControls";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { appServices, loadApps, savedApp, saveApps, wikiEntries, type SavedApp } from "../lib/communityTools";
import { useUiVisualMode } from "../lib/uiVisualMode";
import { LinDoIcons as I } from "./LinDoIcons";
import "./ChatWorkspace.css";
import "./MiniAppsPanel.css";

type Props = { username: string; onWeb: (url: string) => void };
const catalog = "https://linux.do/apps";
const tabs = ["广场", "最近使用", "收藏"] as const;
const serviceFor = (url: string) => appServices.find((s) => s.url === url);
const isMini = (item: SavedApp) => item.url.startsWith(catalog + "/");
const parseLink = (text: string) => text.trim().startsWith(catalog + "/") ? savedApp(text.trim()) : null;
const guideIcons: Record<string, typeof I.BookOpen> = {
  社区守则: I.ShieldCheck, 信任等级: I.AwardBadge, 管理者组: I.Users, 社区邮箱: I.AtSign,
  社区抽奖指南: I.Trophy, 社区元宇宙: I.Globe, VPS: I.CloudServer,
};

function useLibrary({ username, onWeb }: Props) {
  const [entries, setEntries] = useState(() => loadApps(username));
  const known = new Map(entries.map(item => [item.url, item]));
  const persist = (next: SavedApp[]) => setEntries(saveApps(username, next));
  const remove = (item: SavedApp) => persist(entries.filter(a => a.url !== item.url));
  const save = (item: SavedApp, launch = false) => {
    if (launch || !known.has(item.url)) persist([item, ...entries.filter(a => a.url !== item.url)]);
    else persist(entries.map(a => a.url === item.url ? item : a));
  };
  const open = (item: SavedApp) => {
    save({ ...item, opened: true }, true);
    onWeb(item.url);
  };
  const toggle = (item: SavedApp) => save({ ...item, favorite: !item.favorite });
  const resolve = (item: { title: string; url: string }) =>
    known.get(item.url) ?? { title: item.title, url: item.url, opened: false, favorite: false };
  return { entries, known, open, save, remove, toggle, resolve };
}

export function WikiDirectory(props: Props) {
  const [query, search] = useState("");
  const { open, toggle, resolve } = useLibrary(props);
  const guides = wikiEntries.filter(({ title, url }) => (title + url).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <input placeholder="搜索常用指南" aria-label="搜索常用指南" value={query} onChange={e => search(e.target.value)}/>
    <section>
      {!guides.length && <p>未找到指南</p>}
      {guides.map(resolve).map(item => <div className="community-actions" key={item.url}>
        <button className="community-row" onClick={() => open(item)}>{item.title}</button>
        <button onClick={() => toggle(item)}>{item.favorite ? "取消收藏" : "收藏"}</button>
      </div>)}
    </section>
  </>;
}

function AppDialog({ title, small, close, children }: {
  title: string; small?: boolean; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { lightweight } = useUiVisualMode();
  useEffect(() => {
    const el = ref.current!;
    if (el.showModal) el.showModal();
    else el.open = true;
    if (!small) el.focus();
    return () => el.close?.();
  }, [small]);
  return createPortal(
    <dialog className={"lindo-chat mini-apps" + (lightweight ? " lite" : "") + (small ? " mini-editor" : "")}
      aria-label={title} aria-modal="true" ref={ref} tabIndex={-1}
      onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }} onKeyDown={e => e.stopPropagation()}>
      {children}
    </dialog>, document.body);
}

type Edit = { kind: "add"; pasted: SavedApp | null } | { kind: "edit" | "remove"; item: SavedApp };
function AppEditor({ edit, known, close, submit, confirm, remove }: {
  edit: Edit; known: Map<string, SavedApp>; close: () => void;
  submit: (item: SavedApp) => void; confirm: (item: SavedApp) => void; remove: (item: SavedApp) => void;
}) {
  const adding = edit.kind === "add";
  const [url, setUrl] = useState(adding ? edit.pasted?.url ?? "" : edit.item.url);
  const [typedName, rename] = useState<string>();
  if (edit.kind === "remove") {
    return <AppDialog small title="移除应用" close={close}>
      <h2>移除「{edit.item.title}」？</h2>
      <p>同时移除此账号在本机的使用记录和收藏。</p>
      <div className="mini-actions"><button onClick={close}>取消</button>
        <button className="danger" onClick={() => remove(edit.item)}>移除</button></div>
    </AppDialog>;
  }
  const parsed = adding ? parseLink(url) : edit.item;
  const found = parsed && known.get(parsed.url);
  const name = typedName ?? found?.title ?? "";
  const valid = !!parsed && (adding || !!name.trim());
  const title = adding ? "添加微应用" : "管理微应用";
  return <AppDialog small title={title} close={close}>
    <form onSubmit={e => {
      e.preventDefault();
      if (!parsed || !valid) return;
      const app = found ?? { ...parsed, opened: false };
      submit({ ...app, title: name.trim() || app.title, favorite: adding || app.favorite });
    }}>
      <h2>{title}</h2>
      {adding && <label>微应用链接
        <input aria-label="微应用链接" value={url} autoComplete="off" spellCheck={false}
          placeholder="https://linux.do/apps/…" onChange={e => setUrl(e.target.value)} />
        {url.trim() && !parsed && <span className="danger">请填写有效的 LINUX DO 微应用链接</span>}
      </label>}
      <label>本地名称
        <input aria-label="应用名称" placeholder="选填，默认使用应用 ID" maxLength={64}
          value={name} onChange={e => rename(e.target.value)} />
      </label>
      {!adding && <p>{url}</p>}
      <div className="mini-actions">
        {!adding && <button type="button" className="danger" onClick={() => confirm(edit.item)}><I.Trash size={15}/>移除</button>}
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="mini-submit" disabled={!valid}>{adding ? "添加到收藏" : "保存"}</button>
      </div>
    </form>
  </AppDialog>;
}

function AppEntry({ item, open, toggle, manage }: {
  item: SavedApp; open: () => void; toggle: () => void; manage?: () => void;
}) {
  const service = serviceFor(item.url);
  const guide = wikiEntries.find(g => g.url === item.url);
  const id = item.url.slice(catalog.length + 1);
  const caption = service?.detail ?? (isMini(item) ? (id === item.title || id.length > 24 ? "LINUX DO 微应用" : id) : "");
  const initial = isMini(item) && item.title.match(/^[\p{L}\p{N}]/u)?.[0].toUpperCase();
  const Icon = service ? I[service.icon] : guide ? guideIcons[guide.title] ?? I.BookOpen : I.AppsGrid;
  const Mark = item.favorite ? I.BookmarkFilled : I.Bookmark;
  const bookmark = (item.favorite ? "取消收藏 " : "收藏 ") + item.title;
  return <div className={"mini-row" + (guide ? " guide" : "")}>
    <button className="mini-open" aria-label={item.title} onClick={open}>
      <span className="mini-mark" style={{ "--mark-tint": service?.tint ?? (guide ? "#348d81" : undefined) } as CSSProperties}>
        {initial || <Icon size={guide ? 17 : 20}/>}
      </span>
      <span className="mini-caption"><strong>{item.title}</strong>{caption && <small>{caption}</small>}</span>
    </button>
    <button className="icon" aria-label={bookmark} title={bookmark} aria-pressed={item.favorite} onClick={toggle}>
      <Mark size={18}/>
    </button>
    {manage && <button className="icon" aria-label={"管理 " + item.title} title="管理应用" onClick={manage}>
      <I.MoreHoriz size={19}/>
    </button>}
  </div>;
}

export function MiniAppsPanel(props: Props & { onClose: () => void }) {
  const { entries, known, save, open, toggle, remove, resolve } = useLibrary(props);
  const [tab, select] = useState<typeof tabs[number]>("广场");
  const [query, search] = useState("");
  const [edit, setEdit] = useState<Edit>();
  const list = useRef<HTMLDivElement>(null);
  const filter = query.trim().toLowerCase();
  const pasted = parseLink(query);
  const landing = tab === "广场" && !filter;
  const directory = props.username ? appServices.map(resolve) : [];
  const guides = wikiEntries.map(resolve);
  const visible = entries.filter(a => props.username || !serviceFor(a.url));
  const mine = visible.filter(isMini).sort((a, b) => Number(b.favorite) - Number(a.favorite));
  const candidates = tab === "广场" ? [...mine, ...directory, ...guides] :
    visible.filter(a => tab === "最近使用" ? a.opened : a.favorite);
  const results = pasted ? [resolve(pasted)] : candidates.filter(a =>
    [a.title, a.url, serviceFor(a.url)?.detail, wikiEntries.find(g => g.url === a.url)?.title]
      .some(text => text?.toLowerCase().includes(filter)));
  const change = (value: typeof tab) => { select(value); search(""); };
  const browse = () => props.onWeb(catalog);
  const add = () => setEdit({ kind: "add", pasted });
  const closeEditor = () => setEdit(undefined);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [tab, filter]);
  const row = (item: SavedApp) => <AppEntry key={item.url} item={item} open={() => open(item)}
    toggle={pasted && !known.has(item.url) ? add : () => toggle(item)}
    manage={known.has(item.url) && (!landing || isMini(item)) ? () => setEdit({ kind: "edit", item }) : undefined}/>;
  const badLink = filter.includes("://");
  const EmptyIcon = filter ? I.Search : tab === "最近使用" ? I.HistoryClock : I.Bookmark;
  const emptyAction = badLink ? { label: "清空搜索词", click: () => search("") } :
    filter && tab !== "广场" ? { label: "在广场搜索", click: () => select("广场") } :
      { label: "浏览全部微应用", click: browse };
  const searchHint = tab === "广场" ? "可在官方广场查找更多微应用" : "换个关键词，或在广场中查找";
  return <AppDialog title="应用广场" close={props.onClose}>
    <header className="chat-top">
      <h2>应用广场</h2><CopyFeature id="apps"/>
      <button className="icon" title="通过链接添加" aria-label="通过链接添加" onClick={add}><I.Plus size={20}/></button>
      <button className="icon" title="关闭" aria-label="关闭应用广场" onClick={props.onClose}><I.Close size={18}/></button>
    </header>
    <div className="chat-search">
      <I.Search size={16}/>
      <input aria-label="搜索微应用" placeholder="搜索本地或粘贴微应用链接" autoComplete="off"
        value={query} onChange={e => search(e.target.value)}/>
      {query && <button aria-label="清空搜索" onClick={() => search("")}><I.Close size={14}/></button>}
    </div>
    <nav aria-label="应用分类" className="chat-filters">
      {tabs.map(name => <button key={name} aria-pressed={tab === name} onClick={() => change(name)}>{name}</button>)}
    </nav>
    <div className="chat-channels" ref={list}>
      {landing ? <>
        <button className="mini-open mini-catalog" aria-label="浏览全部微应用" onClick={browse}>
          <span className="mini-mark"><I.AppsGrid size={23}/></span>
          <span className="mini-caption"><strong>浏览全部微应用</strong><small>LINUX DO 官方应用广场</small></span>
          <I.ExternalLink size={17}/>
        </button>
        {!!mine.length && <><h3>我的微应用</h3>{mine.map(row)}</>}
        {!!directory.length && <><h3>常用服务</h3>{directory.map(row)}</>}
        <h3>社区指南</h3>{guides.map(row)}
      </> : results.length ? results.map(row) : <div className="chat-empty" role="status">
        <EmptyIcon size={35}/>
        <strong>{badLink ? "无法识别这个链接" : filter ? "没有匹配的应用" : tab === "最近使用" ? "还没有使用记录" : "还没有收藏"}</strong>
        <span>{badLink ? "请使用 https://linux.do/apps/ 开头的微应用链接" : filter ? searchHint :
          tab === "最近使用" ? "从帖子或广场打开的应用会显示在这里" : "点应用右侧的书签，或通过链接添加"}</span>
        <button onClick={emptyAction.click}>{emptyAction.label}</button>
      </div>}
    </div>
    {edit && <AppEditor edit={edit} known={known} close={closeEditor}
      confirm={item => setEdit({ kind: "remove", item })} remove={item => { remove(item); closeEditor(); }}
      submit={item => { save(item); if (edit.kind === "add") change("收藏"); closeEditor(); }}/>}
  </AppDialog>;
}
