import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface WindowsWindowControlsProps {
  enabled: boolean;
}

/**
 * Seamless Windows 10/11 caption controls (Minimize / Maximize-Restore / Close)
 * overlaid flush at top-right so the native Win32 titlebar ("大额头") can be removed
 * while keeping full window controls, Aero Snap, DWM rounded corners, and drop shadow.
 * Portaled to `document.body` so split-pane transitions never clip or re-contain it.
 */
export const WindowsWindowControls: React.FC<WindowsWindowControlsProps> = ({ enabled }) => {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    const syncMaximized = () => {
      try {
        const win = getCurrentWindow() as { isMaximized?: () => Promise<boolean> };
        if (typeof win?.isMaximized === "function") {
          void win
            .isMaximized()
            .then((next) => {
              if (alive) setMaximized(Boolean(next));
            })
            .catch(() => {});
        }
      } catch {
        // Non-Tauri / unit test environment
      }
    };
    syncMaximized();
    window.addEventListener("resize", syncMaximized);
    try {
      const win = getCurrentWindow() as {
        onResized?: (cb: () => void) => Promise<() => void>;
      };
      if (typeof win?.onResized === "function") {
        void win
          .onResized(syncMaximized)
          .then((off) => {
            if (!alive) {
              off();
            } else {
              unlisten = off;
            }
          })
          .catch(() => {});
      }
    } catch {
      // Non-Tauri / unit test environment
    }
    return () => {
      alive = false;
      window.removeEventListener("resize", syncMaximized);
      if (unlisten) {
        try {
          unlisten();
        } catch {
          // ignore
        }
      }
    };
  }, [enabled]);

  if (!enabled || typeof document === "undefined") return null;

  const handleMinimize = () => {
    try {
      const win = getCurrentWindow() as { minimize?: () => Promise<void> };
      win.minimize?.().catch(() => {});
    } catch {
      // ignore
    }
  };

  const handleToggleMaximize = () => {
    try {
      const win = getCurrentWindow() as {
        toggleMaximize?: () => Promise<void>;
        isMaximized?: () => Promise<boolean>;
      };
      const promise = win.toggleMaximize?.();
      if (promise) {
        void promise
          .then(() => win.isMaximized?.())
          .then((next) => {
            if (typeof next === "boolean") setMaximized(next);
          })
          .catch(() => {});
      }
    } catch {
      // ignore
    }
  };

  const handleClose = () => {
    try {
      const win = getCurrentWindow() as { close?: () => Promise<void> };
      win.close?.().catch(() => {});
    } catch {
      // ignore
    }
  };

  return createPortal(
    <div
      data-testid="win-window-controls"
      role="group"
      aria-label="窗口控制"
      className="lindo-no-drag lindo-win-caption-controls"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-win-control="minimize"
        aria-label="最小化"
        title="最小化"
        onClick={handleMinimize}
        className="lindo-win-caption-btn"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5H10" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
        </svg>
      </button>
      <button
        type="button"
        data-win-control="maximize"
        aria-label={maximized ? "还原窗口" : "最大化"}
        title={maximized ? "还原" : "最大化"}
        onClick={handleToggleMaximize}
        className="lindo-win-caption-btn"
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M2.5 2.5V0.5H9.5V7.5H7.5"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
            <rect
              x="0.5"
              y="2.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        data-win-control="close"
        aria-label="关闭窗口"
        title="关闭"
        onClick={handleClose}
        className="lindo-win-caption-btn lindo-win-caption-btn--close"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path
            d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5"
            stroke="currentColor"
            strokeWidth="1.05"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>,
    document.body
  );
};
