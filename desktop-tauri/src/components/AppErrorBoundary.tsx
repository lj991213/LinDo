import { DiagnosticTimeRange } from "./DiagnosticTimeRange";
import React from "react";
import {
  buildDiagReport,
  type DiagnosticHours,
  DESKTOP_APP_VERSION,
  exportDiagLogToFile,
  fetchDiagRuntimeSnapshot,
  getEffectiveDesktopAppVersion,
  recordErrorBoundaryCrash,
  redactDiagText,
} from "../lib/diagnostics";

interface AppErrorBoundaryProps {
  children?: React.ReactNode;
  onReload?: () => void;
  onExportDiag?: (hours: DiagnosticHours) => Promise<string>;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  exportStatus: string | null;
  exportBusy: boolean;
  hours: DiagnosticHours;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
      exportStatus: null,
      exportBusy: false,
      hours: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    const safeMsg = redactDiagText(error?.message || "未知渲染异常").slice(0, 240);
    return {
      hasError: true,
      errorMessage: safeMsg,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    recordErrorBoundaryCrash(error, errorInfo?.componentStack);
  }

  private handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  private readonly exportDialog = React.createRef<HTMLDialogElement>();

  private handleExportDiag = async (): Promise<void> => {
    if (this.state.exportBusy) return;
    this.setState({ exportBusy: true, exportStatus: null });
    try {
      const version = getEffectiveDesktopAppVersion(DESKTOP_APP_VERSION);
      const savedPath = this.props.onExportDiag
        ? await this.props.onExportDiag(this.state.hours)
        : await exportDiagLogToFile(version, false, "ALL", undefined, this.state.hours);
      this.setState({
        exportBusy: false,
        exportStatus: savedPath ? `已导出诊断日志：${savedPath}` : "已导出诊断日志",
      });
    } catch {
      try {
        const version = getEffectiveDesktopAppVersion(DESKTOP_APP_VERSION);
        const snapshot = await fetchDiagRuntimeSnapshot();
        const report = buildDiagReport(version, false, "ALL", snapshot, undefined, this.state.hours);
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(report);
          this.setState({
            exportBusy: false,
            exportStatus: "导出文件失败，已将所选时间范围的诊断报告复制到剪贴板",
          });
          return;
        }
      } catch {
        // ignore clipboard failure
      }
      this.setState({
        exportBusy: false,
        exportStatus: "导出失败，请重新加载后在「设置 → 诊断日志」中导出",
      });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="flex h-screen w-screen items-center justify-center p-6 select-none"
        style={{
          backgroundColor: "var(--canvas, #12151C)",
          color: "var(--ink-primary, #E5E7EB)",
        }}
      >
        <div
          className="w-full max-w-[440px] rounded-2xl p-6"
          style={{
            backgroundColor: "var(--card-surface, #1A1F2B)",
            border: "0.5px solid var(--hairline, rgba(255,255,255,0.12))",
          }}
        >
          <div className="text-[17px] font-semibold">界面遇到意外错误</div>
          <p
            className="mt-2 text-[13px] leading-relaxed"
            style={{ color: "var(--ink-secondary, #9CA3AF)" }}
          >
            诊断信息与崩溃前操作记录已自动保存。你可以直接导出诊断日志反馈问题，或重新加载界面恢复使用。
          </p>
          {this.state.errorMessage && (
            <pre
              data-testid="app-error-boundary-message"
              className="mt-3 max-h-24 overflow-auto rounded-lg px-3 py-2 text-[11.5px] whitespace-pre-wrap break-all select-text"
              style={{
                backgroundColor: "var(--subtle-surface, rgba(255,255,255,0.06))",
                color: "var(--ink-secondary, #D1D5DB)",
              }}
            >
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              data-testid="app-error-boundary-reload"
              onClick={this.handleReload}
              className="flex-1 rounded-xl px-4 py-2 text-[13px] font-semibold cursor-pointer"
              style={{
                backgroundColor: "var(--publish-btn-bg, #F59E0B)",
                color: "var(--publish-btn-fg, #111827)",
              }}
            >
              重新加载
            </button>
            <button
              type="button"
              data-testid="app-error-boundary-export"
              disabled={this.state.exportBusy}
              onClick={() => this.setState({hours: 0}, () => this.exportDialog.current?.showModal?.())}
              className="flex-1 rounded-xl px-4 py-2 text-[13px] font-medium cursor-pointer disabled:opacity-55"
              style={{
                backgroundColor: "var(--subtle-surface, rgba(255,255,255,0.08))",
                color: "var(--ink-primary, #E5E7EB)",
                border: "0.5px solid var(--hairline, rgba(255,255,255,0.12))",
              }}
            >
              {this.state.exportBusy ? "正在导出…" : "导出诊断日志"}
            </button>
          </div>
          <dialog ref={this.exportDialog} aria-label="导出日志？"
            className="lindo-settings-confirm">
            <div className="lindo-settings-confirm-body">
              <strong>导出日志？</strong>
              <DiagnosticTimeRange hours={this.state.hours} onChange={hours => this.setState({hours})}/>
              <div className="lindo-settings-actions">
                <button type="button" className="lindo-settings-button" onClick={() => this.exportDialog.current?.close?.()}>取消</button>
                <button type="button" data-testid="crash-export-confirm" className="lindo-settings-button is-primary"
                  onClick={() => { this.exportDialog.current?.close?.(); void this.handleExportDiag(); }}>导出</button>
              </div>
            </div>
          </dialog>
          {this.state.exportStatus && (
            <p
              data-testid="app-error-boundary-status"
              className="mt-3 text-[12px] break-all"
              style={{ color: "var(--ink-secondary, #9CA3AF)" }}
            >
              {this.state.exportStatus}
            </p>
          )}
        </div>
      </div>
    );
  }
}
