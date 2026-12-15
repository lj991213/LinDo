import type React from "react";

const WEBKIT_POST_COMPOSITION_GRACE_MS = 80;

type KeyEventLike =
  | KeyboardEvent
  | Pick<React.KeyboardEvent<unknown>, "key" | "code" | "keyCode" | "metaKey" | "ctrlKey" | "nativeEvent" | "target">;

function unwrapNativeKeyEvent(e: KeyEventLike): KeyboardEvent {
  if ("nativeEvent" in e && e.nativeEvent) {
    return e.nativeEvent as KeyboardEvent;
  }
  return e as KeyboardEvent;
}

export interface ImeCompositionGuard {
  onCompositionStart(target?: EventTarget | null): void;
  onCompositionEnd(target?: EventTarget | null, now?: number): void;
  onCompositionCancel(target?: EventTarget | null): void;
  onFocusOut(target?: EventTarget | null): void;
  isComposingEvent(e: KeyEventLike, now?: number): boolean;
  reset(): void;
}

/**
 * 跨平台 IME 组合态守卫（macOS WKWebView / Safari / Windows WebView2 / Chromium）。
 *
 * 重点解决三个真实场景：
 * 1. 标准组合态：`e.isComposing === true` / `keyCode === 229` / `key === "Process" | "Dead"`。
 * 2. macOS WebKit Bug #165004：拼音输入法输入英文（如 `gemini`）并按 Enter 上屏或按 Esc 取消候选框时，
 *    WKWebView 会先派发 `compositionend`，几毫秒后再派发同一个物理按键的 `keydown(Enter/Escape, isComposing=false)`。
 *    通过一次性消费的 80ms post-compositionend 窗口 + `WeakSet<Event>` 绑定单次事件对象，
 *    既能让同一次事件在 input 冒泡到 window 全部被安全拦截，又绝不误吞紧随其后的第二次真实回车。
 * 3. 失焦/卸载自愈：当正在拼音输入的 `<input>` 被 React 卸载、隐藏或失焦而 WebKit 未补发 `compositionend` 时，
 *    自动清除陈旧 `composing` 状态，绝不导致全站快捷键永久锁死。
 */
export function createImeCompositionGuard(): ImeCompositionGuard {
  let composing = false;
  let composingTarget: EventTarget | null = null;
  let pendingPostCommitUntil = 0;
  let pendingTarget: EventTarget | null = null;
  const absorbedEvents = new WeakSet<object>();

  return {
    onCompositionStart(target?: EventTarget | null) {
      composing = true;
      composingTarget = target ?? null;
      pendingPostCommitUntil = 0;
      pendingTarget = target ?? null;
    },

    onCompositionEnd(target?: EventTarget | null, now: number = performance.now()) {
      composing = false;
      composingTarget = null;
      pendingPostCommitUntil = now + WEBKIT_POST_COMPOSITION_GRACE_MS;
      pendingTarget = target ?? null;
    },

    onCompositionCancel(target?: EventTarget | null) {
      if (!target || !composingTarget || target === composingTarget) {
        composing = false;
        composingTarget = null;
      }
    },

    onFocusOut(target?: EventTarget | null) {
      if (composing && (!target || !composingTarget || target === composingTarget)) {
        composing = false;
        composingTarget = null;
      }
    },

    isComposingEvent(e: KeyEventLike, now: number = performance.now()): boolean {
      const native = unwrapNativeKeyEvent(e);
      if (absorbedEvents.has(native)) {
        return true;
      }

      const key = native.key ?? e.key;
      const keyCode = native.keyCode ?? native.which ?? e.keyCode ?? 0;

      if (
        native.isComposing === true ||
        keyCode === 229 ||
        key === "Process" ||
        key === "Dead"
      ) {
        return true;
      }

      if (composing) {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        const targetDetached =
          composingTarget instanceof Node && !composingTarget.isConnected;
        const targetHiddenOrUnfocused =
          composingTarget instanceof Element &&
          ((active !== null &&
            active !== composingTarget &&
            !composingTarget.contains(active)) ||
            (composingTarget as HTMLElement).style?.display === "none");
        if (targetDetached || targetHiddenOrUnfocused) {
          composing = false;
          composingTarget = null;
        } else if (native.metaKey || native.ctrlKey || e.metaKey || e.ctrlKey) {
          // Command/Ctrl shortcuts with native.isComposing=false and non-229 keyCode
          // are never IME candidate commits; never let a latched flag kill global shortcuts.
          return false;
        } else {
          return true;
        }
      }

      if ((key === "Enter" || key === "Escape") && pendingPostCommitUntil > 0) {
        if (now <= pendingPostCommitUntil) {
          const evTarget = native.target ?? e.target ?? null;
          if (!pendingTarget || !evTarget || pendingTarget === evTarget) {
            pendingPostCommitUntil = 0;
            absorbedEvents.add(native);
            return true;
          }
        } else {
          pendingPostCommitUntil = 0;
        }
      }

      return false;
    },

    reset() {
      composing = false;
      composingTarget = null;
      pendingPostCommitUntil = 0;
      pendingTarget = null;
    },
  };
}

const globalImeGuard = createImeCompositionGuard();
let globalListenersAttached = false;

export function ensureGlobalImeTracking(): void {
  if (globalListenersAttached || typeof window === "undefined") return;
  globalListenersAttached = true;
  window.addEventListener(
    "compositionstart",
    (ev) => globalImeGuard.onCompositionStart(ev.target),
    true
  );
  window.addEventListener(
    "compositionend",
    (ev) => globalImeGuard.onCompositionEnd(ev.target),
    true
  );
  window.addEventListener(
    "compositioncancel",
    (ev) => globalImeGuard.onCompositionCancel(ev.target),
    true
  );
  window.addEventListener(
    "focusout",
    (ev) => globalImeGuard.onFocusOut(ev.target),
    true
  );
  window.addEventListener("blur", () => globalImeGuard.reset());
}

/**
 * 匹配字母快捷键（尊重 QWERTY/AZERTY/Dvorak 键盘布局，同时在中文/非拉丁输入法返回非 ASCII 或 Process 时用物理 `e.code` 兜底）。
 */
export function matchesShortcutKey(
  e: Pick<KeyboardEvent, "key" | "code">,
  letter: string,
  code: string
): boolean {
  const k = e.key || "";
  if (k.toLowerCase() === letter) return true;
  if (e.code === code) {
    return (
      !k ||
      k === "Process" ||
      k === "Unidentified" ||
      (k.length === 1 && k.charCodeAt(0) > 127)
    );
  }
  return false;
}

/**
 * 匹配标点/符号快捷键（如 `[`、`\`、`.`、`=`、`-`、`0`）：
 * 中文输入法下 `e.key` 会变成全角 `【`、`、`、`｜`、`》` 等，通过物理 `e.code` 保证所有输入法下 100% 生效。
 */
export function matchesShortcutCode(
  e: Pick<KeyboardEvent, "key" | "code">,
  keys: readonly string[],
  codes: readonly string[]
): boolean {
  return keys.includes(e.key) || (Boolean(e.code) && codes.includes(e.code));
}

/**
 * 在所有输入框 / 弹窗 / 快捷键 `onKeyDown` 处理器顶部调用：
 * 返回 `true` 说明该按键属于中文/日文/韩文输入法上屏或取消候选框操作，业务逻辑必须忽略。
 */
export function isImeComposingEvent(e: KeyEventLike): boolean {
  ensureGlobalImeTracking();
  return globalImeGuard.isComposingEvent(e);
}
