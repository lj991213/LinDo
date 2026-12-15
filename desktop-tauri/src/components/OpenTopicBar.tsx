import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { handleTitlebarMouseDown } from "../lib/api";
import { isImeComposingEvent } from "../lib/imeGuard";
import type { TopicSummary } from "../lib/types";
import { LinDoIcons } from "./LinDoIcons";

export function OpenTopicBar({ topics, activeId, onSelect, onRemove, blocked = false, topEdge = false }: {
  blocked?: boolean;
  topEdge?: boolean;
  topics: TopicSummary[];
  activeId?: number;
  onSelect: (topic: TopicSummary) => void;
  onRemove: (id: number) => void;
}) {
  const selected = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [edges, setEdges] = useState({ left: false, right: false });
  const hasTopics = topics.length > 0;
  const activeInBar = topics.some(topic => topic.id === activeId);

  useLayoutEffect(() => {
    const view = viewport.current, row = track.current, nav = shell.current;
    if (!view || !row || !nav) return;
    let scrollRafId = 0;
    const measure = () => {
      setOverflow(row.offsetWidth > nav.clientWidth + 1);
      const left = view.scrollLeft > 1;
      const right = view.scrollLeft + view.clientWidth < view.scrollWidth - 1;
      setEdges(old => old.left === left && old.right === right ? old : { left, right });
    };
    const onScroll = () => {
      if (scrollRafId !== 0) return;
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = 0;
        measure();
      });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    [view, row, nav].forEach(node => observer?.observe(node));
    view.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (scrollRafId !== 0) cancelAnimationFrame(scrollRafId);
      observer?.disconnect();
      view.removeEventListener("scroll", onScroll);
    };
  }, [hasTopics, overflow, topics]);

  useLayoutEffect(() => {
    if (!selected.current || !viewport.current) return;
    const tab = selected.current.getBoundingClientRect();
    const bar = viewport.current.getBoundingClientRect();
    if (tab.left < bar.left) viewport.current.scrollLeft += tab.left - bar.left - 4;
    else if (tab.right > bar.right) viewport.current.scrollLeft += tab.right - bar.right + 4;
  }, [activeId, activeInBar, overflow]);

  useEffect(() => {
    const view = viewport.current;
    if (!view || !overflow) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientWidth : 1;
      const before = view.scrollLeft;
      view.scrollLeft += event.deltaY * unit;
      if (view.scrollLeft !== before) event.preventDefault();
    };
    view.addEventListener("wheel", wheel, { passive: false });
    return () => view.removeEventListener("wheel", wheel);
  }, [overflow, hasTopics]);

  const mac = document.documentElement.dataset.platform === "macos";
  useLayoutEffect(() => {
    if (!activeInBar || activeId === undefined) return;
    const close = (e: Event) => {
      if (e.defaultPrevented) return;
      const key = e instanceof KeyboardEvent ? e : null;
      if (key && (key.key.toLowerCase() !== "w" || key.shiftKey || key.altKey ||
          (mac ? !key.metaKey || key.ctrlKey : !key.ctrlKey || key.metaKey))) return;
      e.preventDefault();
      const editable = 'input,textarea,select,[contenteditable="true"],[role="textbox"]';
      if (blocked || (key && (key.repeat || isImeComposingEvent(key))) ||
          (e.target instanceof Element && e.target.closest(editable)) ||
          document.activeElement?.closest(editable) ||
          document.querySelector('dialog[open],[aria-modal="true"]')) return;
      onRemove(activeId);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("lindo:close-tab", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("lindo:close-tab", close);
    };
  }, [activeId, activeInBar, onRemove, blocked, mac]);

  const page = (direction: number) => {
    const view = viewport.current;
    if (view) view.scrollBy({ left: direction * view.clientWidth * 0.8, behavior: "auto" });
  };
  if (!hasTopics) return null;
  return <nav
    ref={shell}
    aria-label="打开的帖子"
    onMouseDown={topEdge ? handleTitlebarMouseDown : undefined}
    className={`lindo-topic-tabs${topEdge ? " lindo-win-top-edge" : ""}`}
  >
    <div ref={viewport} className="lindo-tab-viewport no-scrollbar">
      <div ref={track} className="lindo-tab-track">
        {topics.map(topic => {
          const active = activeId === topic.id;
          return <div key={topic.id} ref={active ? selected : undefined} data-active={active} className="lindo-no-drag lindo-topic-tab lindo-glass-pill">
            <button type="button" aria-current={active ? "page" : undefined} title={topic.title}
              className="lindo-tab-title" onClick={() => { if (!active) onSelect(topic); }}>{topic.title}</button>
            <button type="button" aria-label={`关闭帖子：${topic.title}`} title={active ? `关闭帖子（${mac ? "⌘W" : "Ctrl+W"}）` : "关闭帖子"} className="lindo-tab-close"
              aria-keyshortcuts={active ? (mac ? "Meta+W" : "Control+W") : undefined}
              onClick={() => onRemove(topic.id)}><LinDoIcons.Close size={15} /></button>
          </div>;
        })}
      </div>
    </div>
    {overflow && <div className="lindo-no-drag lindo-tab-arrows">
      <button type="button" aria-label="向左滚动帖子" disabled={!edges.left} onClick={() => page(-1)}><LinDoIcons.ChevronLeft size={16} /></button>
      <button type="button" aria-label="向右滚动帖子" disabled={!edges.right} onClick={() => page(1)}><LinDoIcons.ChevronRight size={16} /></button>
    </div>}
  </nav>;
}
