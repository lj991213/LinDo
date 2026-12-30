import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isImeComposingEvent } from "../../lib/imeGuard";

type ReaderPanel = "find" | "toc" | "summary" | "more" | "bookmark" | "typography";

const overlays = [
  '[aria-modal="true"]', 'dialog[open]', '[data-lindo-lightbox="true"]',
  '[data-lindo-public-user-card="true"]', '[data-lindo-guest-login="true"]',
  '[data-lindo-auth-modal="true"]', '[data-lindo-qr-modal="true"]', '[data-composer-sheet]',
].join(",");

function visible(node: HTMLElement) {
  if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

export function hasHigherReaderOverlay(root: HTMLElement) {
  return Array.from(document.querySelectorAll<HTMLElement>(overlays)).some((node) => {
    if (node === root) return false;
    // The bookmark and typography dialogs are portaled above the enhanced reader.
    if (root.hasAttribute("data-reader-popover") && node.hasAttribute("data-enhanced-reading-dialog")) return false;
    return visible(node);
  });
}

const controls = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"], video[controls], audio[controls]';

// Resolve the ends on demand. Posts, loading states and open panels change the tab order.
function edgeControl(root: HTMLElement, last = false) {
  const items = root.querySelectorAll<HTMLElement>(controls);
  for (let i = 0; i < items.length; i++) {
    const item = items[last ? items.length - 1 - i : i];
    if (item.tabIndex < 0 || item.matches(':disabled, input[type="hidden"]') || !visible(item)) continue;
    return item;
  }
}

export function useReaderDialogFocus() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onTab = (event: KeyboardEvent) => {
      const root = ref.current;
      if (!root || event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey ||
          event.defaultPrevented || isImeComposingEvent(event) || hasHigherReaderOverlay(root)) return;
      const active = document.activeElement;
      if (root.contains(active) && active !== root && active !== edgeControl(root, !event.shiftKey)) return;
      event.preventDefault();
      (edgeControl(root, event.shiftKey) ?? root).focus();
    };
    window.addEventListener("keydown", onTab);
    return () => window.removeEventListener("keydown", onTab);
  }, []);
  return ref;
}

/** Only one toolbar panel belongs to each reader. Keep the background reader dormant. */
export function useReaderPanels(rootRef: RefObject<HTMLElement | null>, topicId?: number, compactWidth = 600) {
  const [panel, setPanel] = useState<ReaderPanel | null>(null);
  const previous = useRef<ReaderPanel | null>(null);
  const pointerTargetRef = useRef<Element | null>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setCompact((root.clientWidth || window.innerWidth) < compactWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [rootRef, topicId, compactWidth]);

  useLayoutEffect(() => {
    const closed = previous.current;
    const pointerTarget = pointerTargetRef.current;
    previous.current = panel;
    pointerTargetRef.current = null;
    const root = rootRef.current;
    if (!root || hasHigherReaderOverlay(root)) return;
    if (panel) {
      const popover = root.querySelector<HTMLElement>(`[data-reader-popover="${panel}"]`);
      if (popover) edgeControl(popover)?.focus({ preventScroll: true });
    } else if (closed) {
      // A compact menu item unmounts when chosen. Return to the persistent More button.
      const trigger = root.querySelector<HTMLElement>(`[data-reader-trigger="${closed}"]`)
        ?? root.querySelector<HTMLElement>('[data-reader-trigger="more"]');
      trigger?.focus({ preventScroll: true });
      if (pointerTarget) {
        // Real browsers run mousedown's default focus action after pointerdown, shifting focus to tabIndex=-1 root.
        const timer = window.setTimeout(() => {
          if (!root.isConnected || hasHigherReaderOverlay(root)) return;
          if (document.activeElement === root || document.activeElement === document.body) {
            trigger?.focus({ preventScroll: true });
          }
        }, 0);
        return () => window.clearTimeout(timer);
      }
    }
  }, [panel, rootRef]);

  useEffect(() => {
    if (!panel || panel === "typography" || panel === "bookmark") return;
    const onDown = (event: PointerEvent) => {
      const root = rootRef.current;
      const target = event.target;
      if (!root || hasHigherReaderOverlay(root)) return;
      // Let the current trigger toggle on click, without a pointerdown close + click reopen.
      if (target instanceof Element && root.contains(target) &&
          target.closest(`[data-reader-popover="${panel}"], [data-reader-trigger="${panel}"]`)) return;
      pointerTargetRef.current = target instanceof Element ? target : null;
      setPanel(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposingEvent(event) ||
          !rootRef.current || hasHigherReaderOverlay(rootRef.current)) return;
      event.preventDefault();
      setPanel(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [panel, rootRef]);

  return { panel, setPanel, compact };
}
