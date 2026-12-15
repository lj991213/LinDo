import { useCallback, useEffect, useRef, useState } from "react";
import { checkAppUpdateInRust } from "./api";
import { diagLog } from "./diagnostics";
import type { DesktopUpdateInfo } from "./types";

const CHECK_INTERVAL_MS = 30 * 60_000;
const RETRY_INTERVAL_MS = 5 * 60_000;
const PROMPTED_RELEASE_KEY = "lindo_last_prompted_release";

export function useUpdatePrompt(ready: boolean, canPrompt: boolean, notify: (message: string) => void) {
  const [info, setInfo] = useState<DesktopUpdateInfo | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(() => localStorage.getItem(PROMPTED_RELEASE_KEY));
  const [checking, setChecking] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const [focused, setFocused] = useState(document.hasFocus());
  const pending = useRef<Promise<DesktopUpdateInfo> | null>(null);
  const nextCheckAt = useRef(0);

  const check = useCallback(() => {
    if (!pending.current) {
      setChecking(true);
      pending.current = checkAppUpdateInRust().then(result => {
        setInfo(result);
        nextCheckAt.current = Date.now() + CHECK_INTERVAL_MS;
        return result;
      }).catch(error => {
        nextCheckAt.current = Date.now() + RETRY_INTERVAL_MS;
        throw error;
      }).finally(() => {
        pending.current = null;
        setChecking(false);
      });
    }
    return pending.current;
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      setVisible(!document.hidden);
      setFocused(document.hasFocus());
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    window.addEventListener("blur", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
      window.removeEventListener("blur", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!ready || !visible || detailsOpen) return;
    let cancelled = false;
    const checkIfDue = async () => {
      if (Date.now() >= nextCheckAt.current) await check().catch(() => {});
      if (!cancelled) timer = window.setTimeout(checkIfDue, Math.max(1, nextCheckAt.current - Date.now()));
    };
    let timer = window.setTimeout(checkIfDue, 4000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [ready, visible, detailsOpen, check]);

  const acknowledge = useCallback((release: DesktopUpdateInfo) => {
    localStorage.setItem(PROMPTED_RELEASE_KEY, release.latestVersion);
    setAcknowledged(release.latestVersion);
  }, []);
  const viewDetails = useCallback((release: DesktopUpdateInfo) => {
    acknowledge(release);
    setDetailsOpen(true);
  }, [acknowledge]);
  const dismissNotice = useCallback(() => {
    if (info) acknowledge(info);
  }, [info, acknowledge]);
  const close = useCallback(() => setDetailsOpen(false), []);

  const checkManually = async () => {
    try {
      const release = await check();
      if (release.hasUpdate) viewDetails(release);
      else notify("已是最新版本");
    } catch (error) {
      diagLog("WARN", "SYSTEM", "GitHubUpdate", "检查更新失败", String(error));
      if (info?.hasUpdate) viewDetails(info);
      else notify("直连检查更新暂时受限，可稍后重试或前往官网/GitHub Releases 下载");
    }
  };

  const showNotice = ready && visible && focused && canPrompt && !detailsOpen &&
    info?.hasUpdate && acknowledged !== info.latestVersion;
  return { info, checking, showNotice, detailsOpen, viewDetails, dismissNotice, checkManually, close };
}
