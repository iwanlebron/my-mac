import { useI18n } from "../i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { TrayDisplayConfig, UpdateInfo, UpdateProgress } from "../types";
import { formatBytes } from "../utils/format";

type UpdateUiState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "up_to_date"; info: UpdateInfo }
  | { status: "available"; info: UpdateInfo; notice?: string }
  | { status: "working"; info: UpdateInfo; progress: UpdateProgress }
  | { status: "opened_dmg"; info: UpdateInfo; dmgPath: string; message: string }
  | { status: "error"; message: string; info?: UpdateInfo };

function summarizeReleaseNotes(raw: string): string[] {
  if (!raw.trim()) return [];
  const lines: string[] = [];
  for (const original of raw.split(/\r?\n/)) {
    const line = original.trim();
    if (!line) continue;
    // Stop before boilerplate install/checksum sections
    if (/^#{1,3}\s*(下载与安装|安装说明|Download|Installation)/i.test(line)) {
      break;
    }
    if (/^#{1,3}\s*MyMacPulse\s+v?\d/i.test(line)) {
      continue;
    }
    const cleaned = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*]\s+/, "• ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
    if (cleaned) {
      lines.push(cleaned);
    }
  }
  return lines.slice(0, 8);
}

function formatPublishedDate(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(ts));
  } catch {
    return null;
  }
}

export const SettingsView: React.FC = () => {
  const { locale, t } = useI18n();
  const [config, setConfig] = useState<TrayDisplayConfig>({
    language: "system",
    mode: "icon_only",
    close_to_tray: true,
  });
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [updateState, setUpdateState] = useState<UpdateUiState>({ status: "idle" });

  const updateStateRef = useRef<UpdateUiState>(updateState);
  updateStateRef.current = updateState;
  const tRef = useRef(t);
  tRef.current = t;

  const checkUpdates = useCallback(async () => {
    const cur = updateStateRef.current;
    if (cur.status === "checking" || cur.status === "working") return;
    setUpdateState({ status: "checking" });
    try {
      const info = await invoke<UpdateInfo>("check_for_updates");
      setAppVersion(info.current_version);
      if (info.has_update) {
        setUpdateState({ status: "available", info });
      } else {
        setUpdateState({ status: "up_to_date", info });
      }
    } catch (err) {
      setUpdateState({
        status: "error",
        message: `${tRef.current("检查更新失败:")} ${String(err)}`,
      });
    }
  }, []);

  const startInstall = useCallback(async (info: UpdateInfo) => {
    if (!info.asset_url) {
      invoke("open_external_url", { url: info.release_url }).catch(() => {});
      return;
    }
    setUpdateState({
      status: "working",
      info,
      progress: {
        phase: "downloading",
        downloaded_bytes: 0,
        total_bytes: info.asset_size,
      },
    });
    try {
      await invoke("install_update", { expectedTag: info.tag_name });
    } catch (err) {
      setUpdateState({
        status: "error",
        info,
        message: `${tRef.current("更新失败:")} ${String(err)}`,
      });
    }
  }, []);

  const cancelInstall = useCallback(async () => {
    try {
      await invoke("cancel_update");
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const syncConfig = async () => {
      try {
        const [cfg, auto, ver] = await Promise.all([
          invoke<TrayDisplayConfig>("get_tray_config"),
          invoke<boolean>("get_autostart_enabled"),
          invoke<string>("get_app_version"),
        ]);
        setConfig(cfg);
        setAutostart(auto);
        setAppVersion(ver);
      } catch {
        // ignore
      }
    };

    syncConfig().finally(() => {
      requestAnimationFrame(() => {
        invoke("reveal_settings_window").catch(() => {});
      });
    });

    const params = new URLSearchParams(window.location.search);
    if (params.get("checkUpdates") === "1") {
      params.delete("checkUpdates");
      const nextSearch = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`,
      );
      checkUpdates();
    }

    const unlistenRefresh = listen("settings://refresh", () => {
      syncConfig();
    });

    const unlistenCheck = listen("settings://check-updates", () => {
      checkUpdates();
    });

    const unlistenProgress = listen<UpdateProgress>("updater://progress", ({ payload }) => {
      setUpdateState((prev) => {
        const info = "info" in prev ? prev.info : undefined;
        if (!info) return prev;
        if (payload.phase === "opened_dmg") {
          return {
            status: "opened_dmg",
            info,
            dmgPath: payload.dmg_path,
            message: payload.message,
          };
        }
        if (payload.phase === "cancelled") {
          return {
            status: "available",
            info,
            notice: tRef.current("已取消更新"),
          };
        }
        if (payload.phase === "error") {
          return {
            status: "error",
            info,
            message: `${tRef.current("更新失败:")} ${payload.error}`,
          };
        }
        return {
          status: "working",
          info,
          progress: payload,
        };
      });
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w")) {
        e.preventDefault();
        getCurrentWebviewWindow().hide().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlistenRefresh.then((u) => u());
      unlistenCheck.then((u) => u());
      unlistenProgress.then((u) => u());
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [checkUpdates]);

  const updateConfig = async (patch: Partial<TrayDisplayConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    setSaveFailed(false);
    try {
      await invoke("set_tray_config", { config: next });
    } catch {
      setConfig(config);
      setSaveFailed(true);
    }
  };

  const toggleAutostart = async () => {
    if (autostartBusy) return;
    const next = !autostart;
    setAutostart(next);
    setAutostartBusy(true);
    setSaveFailed(false);
    try {
      const actual = await invoke<boolean>("set_autostart_enabled", { enabled: next });
      setAutostart(actual);
    } catch {
      setAutostart(!next);
      setSaveFailed(true);
    } finally {
      setAutostartBusy(false);
    }
  };

  const activeInfo = "info" in updateState ? updateState.info : undefined;
  const noteLines = activeInfo?.has_update ? summarizeReleaseNotes(activeInfo.release_notes) : [];
  const publishedDate = activeInfo?.has_update
    ? formatPublishedDate(activeInfo.published_at, locale)
    : null;

  const isWorking = updateState.status === "working";
  const canCancel =
    isWorking &&
    (updateState.progress.phase === "downloading" ||
      updateState.progress.phase === "verifying" ||
      updateState.progress.phase === "mounting");

  const progressSummary = (() => {
    if (!isWorking) return null;
    const p = updateState.progress;
    switch (p.phase) {
      case "downloading": {
        const pct =
          p.total_bytes && p.total_bytes > 0
            ? Math.min(100, Math.round((p.downloaded_bytes / p.total_bytes) * 100))
            : null;
        const detail = p.total_bytes
          ? `${formatBytes(p.downloaded_bytes)} / ${formatBytes(p.total_bytes)}${pct !== null ? ` · ${pct}%` : ""}`
          : formatBytes(p.downloaded_bytes);
        return { label: t("正在下载安装包…"), detail, pct };
      }
      case "verifying":
        return { label: t("正在校验 SHA-256…"), detail: "", pct: 100 };
      case "mounting":
        return { label: t("正在挂载安装包…"), detail: "", pct: 100 };
      case "installing":
        return { label: t("正在替换应用…"), detail: "", pct: 100 };
      case "restarting":
        return { label: t("更新完成，正在重启…"), detail: "", pct: 100 };
      default:
        return { label: t("正在检查 GitHub 最新版本…"), detail: "", pct: null };
    }
  })();

  return (
    <div className="h-screen w-screen bg-[var(--mac-canvas)] text-[var(--mac-text)] p-5 flex flex-col justify-between select-none overflow-hidden">
      <div className="space-y-3.5 overflow-y-auto pr-0.5 flex-1 min-h-0">
        <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
          <label className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-[13px] font-medium">{t("语言")}</span>
            <span className="relative shrink-0 w-44">
              <select
                value={config.language}
                onChange={(e) =>
                  updateConfig({ language: e.target.value as TrayDisplayConfig["language"] })
                }
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="system">{t("跟随系统")}</option>
                <option value="zh-CN" lang="zh-CN">
                  简体中文
                </option>
                <option value="en" lang="en">
                  English
                </option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </span>
          </label>

          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">
                {t("顶部菜单栏显示")}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("选择在 macOS 屏幕顶部状态栏显示的图标样式")}
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.mode}
                onChange={(e) => updateConfig({ mode: e.target.value })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="icon_only">{t("仅图标（下拉列表）")}</option>
                <option value="net">{t("图标 + 实时网速")}</option>
                <option value="cpu">{t("图标 + CPU 占用")}</option>
                <option value="mem">{t("图标 + 内存占用")}</option>
                <option value="gpu">{t("图标 + GPU 占用")}</option>
                <option value="temp">{t("图标 + 芯片温度")}</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">
                {t("关闭主窗口时")}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("点击左上角红色关闭按钮时的行为")}
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.close_to_tray ? "tray" : "quit"}
                onChange={(e) => updateConfig({ close_to_tray: e.target.value === "tray" })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="tray">{t("退居菜单栏常驻")}</option>
                <option value="quit">{t("直接退出应用")}</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">
                {t("开机自动启动")}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("登录 macOS 时静默常驻顶部菜单栏")}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autostart}
              disabled={autostartBusy}
              onClick={toggleAutostart}
              className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                autostart ? "bg-[var(--mac-accent)]" : "bg-[var(--mac-track)]"
              }`}
            >
              <span
                className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-150 ${
                  autostart ? "translate-x-[18px]" : "translate-x-[2px]"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Software Update Card */}
        <div className="mac-card px-4 py-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-[var(--mac-text)]">
                  {t("软件更新")}
                </span>
                {activeInfo?.has_update && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] tabular-nums">
                    v{activeInfo.latest_version}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 flex items-center gap-1.5">
                {updateState.status === "idle" && (
                  <span>
                    {t("当前版本")} {appVersion ? `v${appVersion}` : "…"}
                  </span>
                )}
                {updateState.status === "checking" && (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin text-[var(--mac-accent)] shrink-0" />
                    <span>{t("正在检查 GitHub 最新版本…")}</span>
                  </>
                )}
                {updateState.status === "up_to_date" && (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--mac-green)] shrink-0" />
                    <span>
                      {t("已是最新版本")} (v{updateState.info.current_version})
                    </span>
                  </>
                )}
                {(updateState.status === "available" ||
                  updateState.status === "working" ||
                  updateState.status === "opened_dmg") && (
                  <span className="tabular-nums">
                    {t("发现新版本")} v{updateState.info.latest_version}
                    {publishedDate ? ` · ${publishedDate}` : ""}
                    {updateState.info.asset_size
                      ? ` · ${formatBytes(updateState.info.asset_size)}`
                      : ""}
                  </span>
                )}
                {updateState.status === "error" && (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-[var(--mac-red)] shrink-0" />
                    <span className="text-[var(--mac-red)] truncate" title={updateState.message}>
                      {updateState.message}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(updateState.status === "idle" ||
                updateState.status === "up_to_date" ||
                (updateState.status === "error" && !updateState.info)) && (
                <button
                  type="button"
                  onClick={checkUpdates}
                  className="mac-btn-secondary"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t("检查更新")}</span>
                </button>
              )}

              {updateState.status === "checking" && (
                <button type="button" disabled className="mac-btn-secondary">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t("检查中…")}</span>
                </button>
              )}

              {(updateState.status === "available" ||
                (updateState.status === "error" && updateState.info?.has_update)) &&
                activeInfo && (
                  <>
                    <button
                      type="button"
                      onClick={checkUpdates}
                      title={t("重新检查")}
                      className="mac-btn-secondary !px-2"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    {activeInfo.asset_url ? (
                      <button
                        type="button"
                        onClick={() => startInstall(activeInfo)}
                        className="mac-btn-primary"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          {activeInfo.can_install_in_place ? t("立即更新") : t("下载安装包")}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          invoke("open_external_url", { url: activeInfo.release_url }).catch(
                            () => {},
                          )
                        }
                        className="mac-btn-primary"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t("前往下载")}</span>
                      </button>
                    )}
                  </>
                )}

              {isWorking && canCancel && (
                <button type="button" onClick={cancelInstall} className="mac-btn-secondary">
                  <span>{t("取消")}</span>
                </button>
              )}

              {updateState.status === "opened_dmg" && (
                <button
                  type="button"
                  onClick={() => invoke("open_downloaded_dmg").catch(() => {})}
                  className="mac-btn-secondary"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t("重新打开 DMG")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Progress Bar */}
          {progressSummary && (
            <div className="space-y-1.5 pt-0.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--mac-accent)]" />
                  {progressSummary.label}
                </span>
                {progressSummary.detail && (
                  <span className="tabular-nums text-[var(--mac-text-tertiary)]">
                    {progressSummary.detail}
                  </span>
                )}
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
                <div
                  className={`h-full rounded-full bg-[var(--mac-accent)] transition-all duration-150 ${
                    progressSummary.pct === null ? "w-1/3 animate-pulse" : ""
                  }`}
                  style={
                    progressSummary.pct !== null ? { width: `${progressSummary.pct}%` } : undefined
                  }
                />
              </div>
            </div>
          )}

          {/* Opened DMG guidance */}
          {updateState.status === "opened_dmg" && (
            <div className="rounded-lg bg-[var(--mac-green-soft)] px-3 py-2 text-[11px] text-[var(--mac-green)] leading-relaxed">
              {updateState.message}
            </div>
          )}

          {/* Cancelled notice */}
          {updateState.status === "available" && updateState.notice && (
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{updateState.notice}</div>
          )}

          {/* Fallback / missing asset hint */}
          {updateState.status === "available" && activeInfo && !activeInfo.asset_url && (
            <div className="text-[11px] text-[var(--mac-orange)] leading-relaxed">
              {t("该版本暂无可用的 macOS 安装包，请前往 GitHub 页面手动下载。")}
            </div>
          )}

          {updateState.status === "available" &&
            activeInfo &&
            activeInfo.asset_url &&
            !activeInfo.can_install_in_place &&
            activeInfo.fallback_reason && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                {activeInfo.fallback_reason}
              </div>
            )}

          {/* Compact Release Notes */}
          {activeInfo?.has_update && (noteLines.length > 0 || activeInfo.release_url) && (
            <div className="mac-subcard px-3 py-2 space-y-1.5">
              {noteLines.length > 0 && (
                <div className="max-h-20 overflow-y-auto space-y-0.5 text-[11px] text-[var(--mac-text-secondary)] leading-relaxed select-text">
                  {noteLines.map((line, idx) => (
                    <div key={idx}>{line}</div>
                  ))}
                </div>
              )}
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() =>
                    invoke("open_external_url", { url: activeInfo.release_url }).catch(() => {})
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mac-accent)] hover:underline cursor-pointer"
                >
                  <span>{t("在 GitHub 查看")}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="pt-2.5 text-center text-[11px] text-[var(--mac-text-tertiary)] shrink-0">
        {saveFailed
          ? t("无法保存设置")
          : `MyMacPulse${appVersion ? ` v${appVersion}` : ""} · ${t("自动跟随 macOS 系统外观")}`}
      </div>
    </div>
  );
};
