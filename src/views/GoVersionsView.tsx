import { useI18n } from "../i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  CloudDownload,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { createRead } from "../utils/read";
import { useRead } from "../utils/useRead";
import { formatBytes } from "../utils/format";
import { GoLogEvent, GoOverview, GoRemoteVersions, GoToolsUpdateInfo } from "../types";
import { TerminalDrawer, type TerminalHandle } from "../components/TerminalDrawer";

const goOverviewRead = createRead(() => invoke<GoOverview>("get_go_overview"), 15_000);

export const GoVersionsView: React.FC = () => {
  const { t } = useI18n();
  const [toast, setToast] = useState<string | null>(null);
  const { data: overview, loading, refresh: loadOverview, setData: setOverview } = useRead(
    goOverviewRead,
    (e) => setToast(`${t("加载失败:")} ${e}`),
  );

  const [subTab, setSubTab] = useState<"installed" | "remote">("installed");
  const [query, setQuery] = useState("");
  const [includeUnstable, setIncludeUnstable] = useState(false);
  const [remoteData, setRemoteData] = useState<GoRemoteVersions | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [confirmGotipClean, setConfirmGotipClean] = useState(false);
  const [gotipTarget, setGotipTarget] = useState("");
  const [toolUpdates, setToolUpdates] = useState<GoToolsUpdateInfo | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const terminal = useRef<TerminalHandle>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const unlistenPromise = listen<GoLogEvent>("go://log", (ev) => {
      const payload = ev.payload;
      terminal.current?.append(payload.line, payload.stream);
      if (payload.done) {
        setBusyAction(null);
        goOverviewRead.invalidate();
        loadOverview();
      }
    });
    return () => {
      unlistenPromise.then((off) => off()).catch(() => {});
    };
  }, []);

  const loadRemote = async (unstable: boolean) => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const res = await invoke<GoRemoteVersions>("get_go_remote_versions", {
        includeUnstable: unstable,
      });
      setRemoteData(res);
    } catch (e) {
      setRemoteError(String(e));
    } finally {
      setRemoteLoading(false);
    }
  };

  const checkToolsUpdates = async (gCurrent: string | null, gotipCurrent: string | null) => {
    if (!gCurrent && !gotipCurrent) {
      setToolUpdates(null);
      return;
    }
    try {
      const info = await invoke<GoToolsUpdateInfo>("check_go_tools_updates", {
        gCurrent,
        gotipCurrent,
      });
      setToolUpdates(info);
    } catch {
      // ignore background update check failures
    }
  };

  useEffect(() => {
    if (!overview) return;
    checkToolsUpdates(
      overview.installed ? overview.g_version : null,
      overview.gotip.installed ? overview.gotip.cli_version : null,
    );
  }, [overview?.installed, overview?.g_version, overview?.gotip.installed, overview?.gotip.cli_version]);

  useEffect(() => {
    if (subTab === "remote" && overview?.installed) {
      if (!remoteData || remoteData.include_unstable !== includeUnstable) {
        loadRemote(includeUnstable);
      }
    }
  }, [subTab, includeUnstable, overview?.installed]);

  const handleSwitch = async (version: string) => {
    setBusyAction(`set:${version}`);
    setToast(null);
    try {
      const updated = await invoke<GoOverview>("set_go_version", { version });
      goOverviewRead.invalidate();
      setOverview(updated);
      setToast(`${t("已切换当前 Go 版本至")} ${version}`);
    } catch (e) {
      setToast(`${t("切换版本失败:")} ${e}`);
    } finally {
      setBusyAction(null);
    }
  };

  const runTask = async (
    action:
      | "install"
      | "download"
      | "remove"
      | "prune"
      | "self_upgrade"
      | "gotip_install_cli"
      | "gotip_upgrade_cli"
      | "gotip_download"
      | "gotip_clean",
    version?: string,
  ) => {
    goOverviewRead.invalidate();
    setConfirmPrune(false);
    setConfirmGotipClean(false);
    setBusyAction(version ? `${action}:${version}` : action);
    setDrawerOpen(true);
    try {
      await invoke("run_go_task", {
        action,
        version: version ?? null,
      });
    } catch (e) {
      terminal.current?.append(`${t("错误:")} ${e}`, "stderr");
      setBusyAction(null);
    }
  };

  const installedSet = useMemo(
    () => new Set(overview?.versions.map((v) => v.version) ?? []),
    [overview],
  );

  const filteredRemote = useMemo(() => {
    const list = remoteData?.versions ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 80);
    return list.filter((v) => v.toLowerCase().includes(q)).slice(0, 120);
  }, [remoteData, query]);

  const removableCount = useMemo(
    () => (overview?.versions.filter((v) => !v.active).length ?? 0),
    [overview],
  );

  const copyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText("curl -sSL https://git.io/g-install | sh -s");
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const renderGotipCard = () => {
    if (!overview) return null;
    return (
      <div className="mac-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
              style={{
                background: overview.gotip.sdk_downloaded
                  ? "color-mix(in srgb, var(--mac-purple-bar) 16%, transparent)"
                  : "var(--mac-hover)",
                color: overview.gotip.sdk_downloaded
                  ? "var(--mac-purple-bar)"
                  : "var(--mac-text-secondary)",
              }}
            >
              <GitBranch className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-[var(--mac-text)] font-mono">
                  gotip
                </span>
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-[var(--mac-hover)] text-[var(--mac-text-secondary)]">
                  {t("Go 开发主干")}
                </span>
                {overview.gotip.installed && overview.gotip.sdk_downloaded && (
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                    style={{
                      background: "color-mix(in srgb, var(--mac-green) 14%, transparent)",
                      color: "var(--mac-green)",
                    }}
                  >
                    {t("已就绪")}
                  </span>
                )}
                {overview.gotip.installed && !overview.gotip.sdk_downloaded && (
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                    style={{
                      background: "color-mix(in srgb, var(--mac-orange) 14%, transparent)",
                      color: "var(--mac-orange)",
                    }}
                  >
                    {t("待下载编译")}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-1">
                {overview.gotip.version_output ? (
                  <code className="font-mono text-[var(--mac-text)]">
                    {overview.gotip.version_output}
                  </code>
                ) : overview.gotip.installed ? (
                  t("独立于全局 go，在终端使用 gotip 运行最新开发版 Go 工具链。")
                ) : (
                  t("尚未安装 gotip CLI，点击右侧按钮可通过当前 Go 一键安装。")
                )}
              </div>
              <div className="text-[11px] text-[var(--mac-text-tertiary)] font-mono mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5">
                {overview.gotip.binary_path && (
                  <span>
                    CLI: {overview.gotip.binary_path}
                    {overview.gotip.cli_version ? ` (${overview.gotip.cli_version})` : ""}
                  </span>
                )}
                <span>SDK: {overview.gotip.sdk_dir}</span>
                {overview.gotip.size_bytes > 0 && (
                  <span>{formatBytes(overview.gotip.size_bytes)}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!overview.gotip.installed ? (
              <button
                onClick={() => runTask("gotip_install_cli")}
                disabled={!!busyAction}
                className="mac-btn-primary py-1.5 px-3 text-xs"
              >
                <Download className="w-3.5 h-3.5" />
                {t("安装 gotip")}
              </button>
            ) : (
              <>
                {overview.gotip.size_bytes > 0 && (
                  <button
                    onClick={() =>
                      invoke("reveal_in_finder", {
                        path: overview.gotip.sdk_dir,
                      }).catch(() => {})
                    }
                    className="mac-btn-secondary py-1 px-2"
                    title={t("在访达中显示")}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                )}
                {toolUpdates?.gotip_cli_update_available && (
                  <button
                    onClick={() => runTask("gotip_upgrade_cli")}
                    disabled={!!busyAction}
                    className="mac-btn-secondary py-1.5 px-2.5 text-xs"
                    title={t("运行 go install golang.org/dl/gotip@latest 更新 gotip 工具本身")}
                  >
                    <ArrowUpCircle
                      className={`w-3.5 h-3.5 ${
                        busyAction === "gotip_upgrade_cli" ? "animate-pulse" : ""
                      }`}
                      style={{ color: "var(--mac-orange)" }}
                    />
                    {t("更新 gotip")}
                  </button>
                )}
                <button
                  onClick={() =>
                    runTask("gotip_download", gotipTarget.trim() || undefined)
                  }
                  disabled={!!busyAction}
                  className="mac-btn-primary py-1.5 px-3 text-xs"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      busyAction?.startsWith("gotip_download") ? "animate-spin" : ""
                    }`}
                  />
                  {overview.gotip.sdk_downloaded
                    ? t("更新并编译 SDK")
                    : t("下载并编译 SDK")}
                </button>
                {overview.gotip.size_bytes > 0 && (
                  <button
                    onClick={() => setConfirmGotipClean(true)}
                    disabled={!!busyAction}
                    className="mac-btn-secondary py-1.5 px-2.5 text-xs"
                    style={{ color: "var(--mac-red)" }}
                    title={t("清理 gotip SDK 目录")}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {overview.gotip.installed && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--mac-divider)]">
            <input
              type="text"
              value={gotipTarget}
              onChange={(e) => setGotipTarget(e.target.value)}
              placeholder={t("可选：指定分支或 CL 号（留空则拉取 master 最新主干）")}
              className="mac-input flex-1 min-w-[220px] px-2.5 py-1.5 text-xs font-mono"
            />
            <span className="text-[11px] text-[var(--mac-text-tertiary)]">
              {t("终端直接使用 gotip version / gotip test，不影响全局 go")}
            </span>
          </div>
        )}

        {confirmGotipClean && (
          <div
            className="mac-subcard p-3 flex flex-wrap items-center justify-between gap-3"
            style={{
              borderColor: "color-mix(in srgb, var(--mac-red) 35%, transparent)",
            }}
          >
            <span className="text-xs text-[var(--mac-text)]">
              {t("将删除 ~/sdk/gotip 工具链目录以释放空间（保留 gotip 命令，随时可重新编译）。确认继续？")}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setConfirmGotipClean(false)}
                className="mac-btn-secondary py-1 px-2.5 text-xs"
              >
                {t("取消")}
              </button>
              <button
                onClick={() => runTask("gotip_clean")}
                disabled={!!busyAction}
                className="mac-btn-primary py-1 px-2.5 text-xs"
              >
                {t("确认清理")}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!loading && overview && !overview.installed && !overview.gotip.installed) {
    return (
      <div className="space-y-4 pb-16">
        <div className="mac-card p-7 flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--mac-hover)] flex items-center justify-center text-[var(--mac-accent)]">
            <Code2 className="w-6 h-6" />
          </div>
          <h3 className="text-[15px] font-semibold text-[var(--mac-text)]">
            {t("未检测到 Go 版本管理工具（g / gotip）")}
          </h3>
          <p className="text-xs text-[var(--mac-text-secondary)] max-w-lg leading-relaxed">
            {t("本页面依赖 g（多版本 Go 切换）或 gotip（Go 开发主干工具链）。当前电脑尚未安装这两个工具，请先安装任意一个后点击刷新。")}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 w-full max-w-2xl mt-2 text-left">
            <div className="mac-subcard p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--mac-text)] flex items-center gap-1.5">
                  <Code2 className="w-3.5 h-3.5 text-[var(--mac-accent)]" />
                  <span>g (stefanmaric/g)</span>
                </div>
                <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                  {t("轻量级 Go 多版本管理工具，支持一键安装、切换与清理多个正式版 Go。")}
                </p>
                <div className="flex items-center gap-1.5 bg-[var(--mac-canvas)] border border-[var(--mac-border)] rounded-md px-2.5 py-1.5">
                  <code className="text-[11px] font-mono text-[var(--mac-text)] truncate flex-1">
                    curl -sSL https://git.io/g-install | sh -s
                  </code>
                  <button
                    onClick={copyInstallCmd}
                    className="text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] shrink-0 cursor-pointer"
                    title={t("复制安装命令")}
                  >
                    {copiedCmd ? (
                      <Check className="w-3.5 h-3.5 text-[var(--mac-green)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
              <button
                onClick={() =>
                  invoke("open_external_url", { url: "https://github.com/stefanmaric/g" })
                }
                className="mac-btn-secondary w-full justify-center text-xs"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {t("查看安装文档")}
              </button>
            </div>

            <div className="mac-subcard p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--mac-text)] flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5 text-[var(--mac-purple-bar)]" />
                  <span>gotip (golang.org/dl/gotip)</span>
                </div>
                <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                  {t("官方 Go 开发主干工具，可随时编译体验最新 master 分支或指定 CL。")}
                </p>
                <div className="bg-[var(--mac-canvas)] border border-[var(--mac-border)] rounded-md px-2.5 py-1.5">
                  <code className="text-[11px] font-mono text-[var(--mac-text)]">
                    go install golang.org/dl/gotip@latest
                  </code>
                </div>
              </div>
              <button
                onClick={() => runTask("gotip_install_cli")}
                disabled={!!busyAction}
                className="mac-btn-primary w-full justify-center text-xs"
              >
                <Download className="w-3.5 h-3.5" />
                {t("安装 gotip")}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 mt-2">
            <button
              onClick={() => {
                goOverviewRead.invalidate();
                loadOverview();
              }}
              className="mac-btn-secondary"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {t("刷新")}
            </button>
          </div>
        </div>

        <TerminalDrawer
          title={t("Go 任务控制台")}
          ref={terminal}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
        />
      </div>
    );
  }

  if (!loading && overview && !overview.installed && overview.gotip.installed) {
    return (
      <div className="space-y-4 pb-16">
        <div className="mac-card p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-[13px] font-semibold text-[var(--mac-text)]">
              {t("未检测到 g 多版本管理工具")}
            </div>
            <div className="text-xs text-[var(--mac-text-secondary)]">
              {t("当前仅检测到 gotip。如需管理多个正式版 Go，请安装 g（~/go/bin/g）后刷新。")}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={() =>
                invoke("open_external_url", { url: "https://github.com/stefanmaric/g" })
              }
              className="mac-btn-secondary text-xs"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {t("查看安装文档")}
            </button>
            <button
              onClick={() => setDrawerOpen((v) => !v)}
              className="mac-btn-secondary text-xs"
            >
              <Terminal className="w-3.5 h-3.5" />
              {t("终端输出")}
            </button>
            <button
              onClick={() => {
                goOverviewRead.invalidate();
                loadOverview();
              }}
              disabled={loading || !!busyAction}
              className="mac-btn-secondary text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {t("刷新")}
            </button>
          </div>
        </div>

        {renderGotipCard()}

        <TerminalDrawer
          title={t("Go 任务控制台")}
          ref={terminal}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-16">
      {/* Header stats & quick actions */}
      <div className="mac-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-5">
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("当前激活 Go")}</div>
            <div className="text-lg font-semibold text-[var(--mac-text)] tabular-nums flex items-center gap-2">
              <span>{overview?.active_version ?? "—"}</span>
              {overview?.active_version && (
                <span
                  className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                  style={{
                    background: "color-mix(in srgb, var(--mac-green) 14%, transparent)",
                    color: "var(--mac-green)",
                  }}
                >
                  {t("已激活")}
                </span>
              )}
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--mac-divider)]" />
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("已安装版本")}</div>
            <div className="text-lg font-semibold text-[var(--mac-text)] tabular-nums">
              {overview?.versions.length ?? 0}
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--mac-divider)]" />
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("工具链总占用")}</div>
            <div className="text-lg font-semibold text-[var(--mac-text)] tabular-nums">
              {formatBytes(overview?.total_size_bytes ?? 0)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => runTask("install", "latest")}
            disabled={!!busyAction}
            className="mac-btn-primary"
          >
            <Download className="w-3.5 h-3.5" />
            {t("安装最新版")}
          </button>
          <button
            onClick={() => setConfirmPrune(true)}
            disabled={!!busyAction || removableCount === 0}
            className="mac-btn-secondary"
            title={t("卸载除当前激活版本外的所有已安装版本")}
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--mac-orange)" }} />
            {t("清理旧版本")}
          </button>
          {toolUpdates?.g_update_available && (
            <button
              onClick={() => runTask("self_upgrade")}
              disabled={!!busyAction || !overview?.installed}
              className="mac-btn-secondary"
              title={t("运行 g self-upgrade 更新 g 工具本身")}
            >
              <ArrowUpCircle
                className={`w-3.5 h-3.5 ${busyAction === "self_upgrade" ? "animate-pulse" : ""}`}
                style={{ color: "var(--mac-orange)" }}
              />
              {t("更新 g")}
              {toolUpdates.g_latest_version ? ` (v${toolUpdates.g_latest_version})` : ""}
            </button>
          )}
          <button
            onClick={() => setDrawerOpen((v) => !v)}
            className="mac-btn-secondary"
          >
            <Terminal className="w-3.5 h-3.5" />
            {t("终端输出")}
          </button>
          <button
            onClick={() => {
              goOverviewRead.invalidate();
              loadOverview();
              if (overview) {
                checkToolsUpdates(
                  overview.installed ? overview.g_version : null,
                  overview.gotip.installed ? overview.gotip.cli_version : null,
                );
              }
              if (subTab === "remote") loadRemote(includeUnstable);
            }}
            disabled={loading || !!busyAction}
            className="mac-btn-secondary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {t("刷新")}
          </button>
        </div>
      </div>

      {/* Confirm prune banner */}
      {confirmPrune && (
        <div
          className="mac-card p-3.5 flex flex-wrap items-center justify-between gap-3"
          style={{ borderColor: "color-mix(in srgb, var(--mac-orange) 45%, transparent)" }}
        >
          <div className="text-xs text-[var(--mac-text)]">
            {t("将卸载除当前激活版本外的所有 Go 版本，释放磁盘空间。确认继续？")}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setConfirmPrune(false)} className="mac-btn-secondary">
              {t("取消")}
            </button>
            <button
              onClick={() => runTask("prune")}
              disabled={!!busyAction}
              className="mac-btn-primary"
            >
              {t("确认清理")}
            </button>
          </div>
        </div>
      )}

      {/* Environment info strip */}
      {overview && (
        <div className="mac-card px-4 py-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[var(--mac-text-secondary)]">
            <span>
              <span className="font-medium text-[var(--mac-text)]">g:</span>{" "}
              <code className="font-mono">{overview.g_path}</code>
              {overview.g_version ? ` (v${overview.g_version})` : ""}
            </span>
            <span>
              <span className="font-medium text-[var(--mac-text)]">GOROOT:</span>{" "}
              <code className="font-mono">{overview.go_root}</code>
            </span>
            <span>
              <span className="font-medium text-[var(--mac-text)]">GOPATH:</span>{" "}
              <code className="font-mono">{overview.go_path}</code>
            </span>
          </div>
          {overview.go_version_output && (
            <code className="font-mono text-[11px] text-[var(--mac-text-tertiary)]">
              {overview.go_version_output}
            </code>
          )}
        </div>
      )}

      {/* Toast feedback */}
      {toast && (
        <div className="mac-card px-4 py-2.5 flex items-center justify-between text-xs text-[var(--mac-text)]">
          <span>{toast}</span>
          <button
            onClick={() => setToast(null)}
            className="text-[var(--mac-text-tertiary)] hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("关闭")}
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex p-0.5 rounded-lg bg-[var(--mac-hover)] border border-[var(--mac-border)]">
          <button
            onClick={() => setSubTab("installed")}
            className={`px-3 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
              subTab === "installed"
                ? "bg-[var(--mac-card)] text-[var(--mac-text)] shadow-xs"
                : "text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)]"
            }`}
          >
            {t("已安装版本")} ({overview?.versions.length ?? 0})
          </button>
          <button
            onClick={() => setSubTab("remote")}
            className={`px-3 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
              subTab === "remote"
                ? "bg-[var(--mac-card)] text-[var(--mac-text)] shadow-xs"
                : "text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)]"
            }`}
          >
            {t("全部远程版本")}
            {remoteData ? ` (${remoteData.versions.length})` : ""}
          </button>
        </div>

        {subTab === "remote" && (
          <label className="flex items-center gap-2 text-xs text-[var(--mac-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeUnstable}
              onChange={(e) => setIncludeUnstable(e.target.checked)}
              className="rounded accent-[var(--mac-accent)]"
            />
            {t("包含测试版 (rc/beta)")}
          </label>
        )}
      </div>

      {/* Installed versions list */}
      {subTab === "installed" && (
        <div className="space-y-4">
          <div className="mac-card divide-y divide-[var(--mac-divider)]">
            {loading && !overview ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("正在读取本地 Go 版本...")}
              </div>
            ) : overview?.error ? (
              <div className="p-6 text-xs text-[var(--mac-red)]">{overview.error}</div>
            ) : !overview?.versions.length ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("尚未通过 g 安装任何 Go 版本，可点击上方“安装最新版”或切换到“全部远程版本”安装。")}
              </div>
            ) : (
              overview.versions.map((item) => {
                const switching = busyAction === `set:${item.version}`;
                const removing = busyAction === `remove:${item.version}`;
                return (
                  <div
                    key={item.version}
                    className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-[var(--mac-hover)]/50 transition"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{
                          background: item.active
                            ? "color-mix(in srgb, var(--mac-green) 14%, transparent)"
                            : "var(--mac-hover)",
                          color: item.active ? "var(--mac-green)" : "var(--mac-text-secondary)",
                        }}
                      >
                        {item.active ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <Code2 className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-[var(--mac-text)] font-mono">
                            go{item.version}
                          </span>
                          {item.active && (
                            <span
                              className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                              style={{
                                background: "color-mix(in srgb, var(--mac-green) 14%, transparent)",
                                color: "var(--mac-green)",
                              }}
                            >
                              {t("当前使用")}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--mac-text-tertiary)] truncate font-mono mt-0.5">
                          {item.binary_path}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-xs text-[var(--mac-text-secondary)] tabular-nums">
                        {formatBytes(item.size_bytes)}
                      </span>
                      <button
                        onClick={() =>
                          invoke("reveal_in_finder", {
                            path: item.binary_path.replace(/\/bin\/go$/, ""),
                          }).catch(() => {})
                        }
                        className="mac-btn-secondary py-1 px-2"
                        title={t("在访达中显示")}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      {item.active ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-md text-[var(--mac-green)]">
                          <Check className="w-3.5 h-3.5" />
                          {t("已激活")}
                        </span>
                      ) : (
                        <>
                          <button
                            onClick={() => handleSwitch(item.version)}
                            disabled={!!busyAction}
                            className="mac-btn-primary py-1 px-2.5 text-xs"
                          >
                            {switching ? t("切换中...") : t("切换使用")}
                          </button>
                          <button
                            onClick={() => runTask("remove", item.version)}
                            disabled={!!busyAction}
                            className="mac-btn-secondary py-1 px-2 text-xs"
                            style={{ color: "var(--mac-red)" }}
                            title={t("卸载此版本")}
                          >
                            <Trash2 className={`w-3.5 h-3.5 ${removing ? "animate-pulse" : ""}`} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* gotip (Go development tip) section */}
          {renderGotipCard()}
        </div>
      )}

      {/* Remote versions browser */}
      {subTab === "remote" && (
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("筛选 Go 版本号，例如 1.27、1.26.4...")}
              className="mac-input w-full pl-8 pr-3 py-2 text-xs"
            />
          </div>

          <div className="mac-card divide-y divide-[var(--mac-divider)]">
            {remoteLoading ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("正在拉取官方 Go 远程版本列表...")}
              </div>
            ) : remoteError ? (
              <div className="p-6 flex items-center justify-between gap-3">
                <span className="text-xs text-[var(--mac-red)]">{remoteError}</span>
                <button
                  onClick={() => loadRemote(includeUnstable)}
                  className="mac-btn-secondary text-xs"
                >
                  {t("重试")}
                </button>
              </div>
            ) : filteredRemote.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("没有匹配的 Go 版本")}
              </div>
            ) : (
              filteredRemote.map((ver) => {
                const isInstalled = installedSet.has(ver);
                const isActive = overview?.active_version === ver;
                const isLatest = remoteData?.latest === ver;
                return (
                  <div
                    key={ver}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--mac-hover)]/50 transition"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium font-mono text-[var(--mac-text)]">
                        go{ver}
                      </span>
                      {isLatest && (
                        <span
                          className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                          style={{
                            background: "color-mix(in srgb, var(--mac-accent) 14%, transparent)",
                            color: "var(--mac-accent)",
                          }}
                        >
                          latest
                        </span>
                      )}
                      {isActive && (
                        <span
                          className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                          style={{
                            background: "color-mix(in srgb, var(--mac-green) 14%, transparent)",
                            color: "var(--mac-green)",
                          }}
                        >
                          {t("当前使用")}
                        </span>
                      )}
                      {isInstalled && !isActive && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-[var(--mac-hover)] text-[var(--mac-text-secondary)]">
                          {t("已安装")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {isActive ? (
                        <span className="text-xs text-[var(--mac-green)] font-medium px-2">
                          {t("已激活")}
                        </span>
                      ) : isInstalled ? (
                        <button
                          onClick={() => handleSwitch(ver)}
                          disabled={!!busyAction}
                          className="mac-btn-primary py-1 px-2.5 text-xs"
                        >
                          {t("切换使用")}
                        </button>
                      ) : (
                        <>
                          <button
                            onClick={() => runTask("download", ver)}
                            disabled={!!busyAction}
                            className="mac-btn-secondary py-1 px-2.5 text-xs"
                          >
                            <CloudDownload className="w-3.5 h-3.5" />
                            {t("仅下载")}
                          </button>
                          <button
                            onClick={() => runTask("install", ver)}
                            disabled={!!busyAction}
                            className="mac-btn-primary py-1 px-2.5 text-xs"
                          >
                            <Download className="w-3.5 h-3.5" />
                            {t("安装并切换")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      <TerminalDrawer
        title={t("Go 任务控制台")}
        ref={terminal}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
};
