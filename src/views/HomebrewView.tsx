import { useI18n } from "../i18n";
import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUpCircle,
  Download,
  ExternalLink,
  FileDown,
  Package,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Sparkles,
  Square,
  Stethoscope,
  Terminal,
  Trash2,
} from "lucide-react";
import { BrewLogEvent, BrewOverview, BrewSearchResult, BrewService } from "../types";
import { TerminalDrawer } from "../components/TerminalDrawer";
import { formatBytes } from "../utils/format";

export const HomebrewView: React.FC = () => {
  const { t, count } = useI18n();
  const [overview, setOverview] = useState<BrewOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState<"packages" | "services" | "search">("packages");
  const [filterMode, setFilterMode] = useState<"leaves" | "all" | "formulae" | "casks" | "outdated" | "pinned">("leaves");
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResult, setSearchResult] = useState<BrewSearchResult | null>(null);
  const [searching, setSearching] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ text: string; stream?: string }[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const data = await invoke<BrewOverview>("get_brew_overview");
      setOverview(data);
    } catch (e) {
      setToast(`${t("加载失败:")} ${e}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
    const unlistenPromise = listen<BrewLogEvent>("brew://log", (ev) => {
      const payload = ev.payload;
      setLogs((prev) => [...prev.slice(-400), { text: payload.line, stream: payload.stream }]);
      if (payload.done) {
        setBusyAction(null);
        loadOverview();
      }
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  const runTask = async (action: string, pkg?: string, isCask?: boolean) => {
    setBusyAction(pkg ? `${action}:${pkg}` : action);
    setDrawerOpen(true);
    try {
      await invoke("run_brew_task", {
        action,
        package: pkg ?? null,
        isCask: isCask ?? false,
      });
    } catch (e) {
      setLogs((prev) => [...prev, { text: `${t("错误:")} ${e}`, stream: "stderr" }]);
      setBusyAction(null);
    }
  };

  const handleService = async (name: string, action: "start" | "stop" | "restart") => {
    setBusyAction(`svc:${name}`);
    try {
      const updated = await invoke<BrewService[]>("control_brew_service", { name, action });
      setOverview((prev) => (prev ? { ...prev, services: updated } : prev));
      setToast(`${t("服务")} ${name} ${t("已执行")} ${action}`);
    } catch (e) {
      setToast(`${t("服务操作失败:")} ${e}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchTerm.trim()) return;
    setSearching(true);
    try {
      const res = await invoke<BrewSearchResult>("search_brew", { query: searchTerm });
      setSearchResult(res);
    } catch (err) {
      setToast(`${t("搜索失败:")} ${err}`);
    } finally {
      setSearching(false);
    }
  };

  const handleExportBrewfile = async () => {
    try {
      const content = await invoke<string>("export_brewfile", {
        savePath: "/Users/iwanlebron/github/my-mac/Brewfile",
      });
      const lines = content.split("\n").filter(Boolean).length;
      setToast(`${t("已导出 Brewfile")} (${count(lines, "项")}) ${t("至仓库根目录")}`);
    } catch (e) {
      setToast(`${t("导出失败:")} ${e}`);
    }
  };

  const installedNames = useMemo(() => {
    const s = new Set<string>();
    overview?.formulae.forEach((f) => s.add(f.name));
    overview?.casks.forEach((c) => s.add(c.token));
    return s;
  }, [overview]);

  const filteredItems = useMemo(() => {
    if (!overview) return [];
    const q = query.trim().toLowerCase();
    const list: Array<{
      id: string;
      name: string;
      desc: string;
      homepage: string;
      installed_version: string;
      latest_version: string;
      outdated: boolean;
      pinned: boolean;
      isCask: boolean;
      onRequest: boolean;
    }> = [];

    if (filterMode !== "casks") {
      for (const f of overview.formulae) {
        if (filterMode === "leaves" && !f.installed_on_request) continue;
        if (filterMode === "outdated" && !f.outdated) continue;
        if (filterMode === "pinned" && !f.pinned) continue;
        if (q && !f.name.toLowerCase().includes(q) && !f.desc.toLowerCase().includes(q)) continue;
        list.push({
          id: `f:${f.name}`,
          name: f.name,
          desc: f.desc,
          homepage: f.homepage,
          installed_version: f.installed_version,
          latest_version: f.latest_version,
          outdated: f.outdated,
          pinned: f.pinned,
          isCask: false,
          onRequest: f.installed_on_request,
        });
      }
    }

    if (filterMode === "all" || filterMode === "casks" || filterMode === "leaves" || filterMode === "outdated") {
      for (const c of overview.casks) {
        if (filterMode === "outdated" && !c.outdated) continue;
        if (q && !c.token.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q) && !c.desc.toLowerCase().includes(q)) continue;
        list.push({
          id: `c:${c.token}`,
          name: c.token,
          desc: c.desc || c.name,
          homepage: c.homepage,
          installed_version: c.installed_version,
          latest_version: c.latest_version,
          outdated: c.outdated,
          pinned: false,
          isCask: true,
          onRequest: true,
        });
      }
    }
    return list;
  }, [overview, filterMode, query]);

  const outdatedCount =
    (overview?.formulae.filter((f) => f.outdated).length ?? 0) +
    (overview?.casks.filter((c) => c.outdated).length ?? 0);
  const leavesCount =
    (overview?.formulae.filter((f) => f.installed_on_request).length ?? 0) + (overview?.casks.length ?? 0);

  return (
    <div className="space-y-4 pb-16">
      {/* Header stats & actions */}
      <div className="mac-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-5">
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">Formulae / Casks</div>
            <div className="text-lg font-semibold text-[var(--mac-text)] tabular-nums">
              {overview?.formulae.length ?? 0}{" "}
              <span className="text-[var(--mac-text-tertiary)] text-xs font-normal">
                / {overview?.casks.length ?? 0}
              </span>
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--mac-divider)]" />
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("可更新")}</div>
            <div
              className="text-lg font-semibold tabular-nums"
              style={{ color: outdatedCount > 0 ? "var(--mac-orange)" : "var(--mac-green)" }}
            >
              {outdatedCount}
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--mac-divider)]" />
          <div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("下载缓存体积")}</div>
            <div className="text-lg font-semibold text-[var(--mac-text)] tabular-nums">
              {formatBytes(overview?.cache_size_bytes ?? 0)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => runTask("update")}
            disabled={!!busyAction}
            className="mac-btn-secondary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === "update" ? "animate-spin" : ""}`} />
            {t("同步索引")}
          </button>
          <button
            onClick={() => runTask("upgrade_all")}
            disabled={!!busyAction}
            className="mac-btn-primary"
          >
            <ArrowUpCircle className="w-3.5 h-3.5" />
            {t("全部升级")}
          </button>
          <button
            onClick={() => runTask("cleanup")}
            disabled={!!busyAction}
            className="mac-btn-secondary"
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--mac-orange)" }} />
            {t("清理缓存")}
          </button>
          <button
            onClick={() => runTask("doctor")}
            disabled={!!busyAction}
            className="mac-btn-secondary"
          >
            <Stethoscope className="w-3.5 h-3.5" />
            {t("体检")}
          </button>
          <button onClick={handleExportBrewfile} className="mac-btn-secondary">
            <FileDown className="w-3.5 h-3.5" />
            {t("导出 Brewfile")}
          </button>
          <button
            onClick={() => setDrawerOpen((v) => !v)}
            className="mac-btn-secondary px-2"
            title={t("切换终端日志")}
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {toast && (
        <div
          className="flex items-center justify-between rounded-xl px-3.5 py-2 text-xs font-medium"
          style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
        >
          <span>{toast}</span>
          <button onClick={() => setToast(null)} className="hover:underline cursor-pointer">
            {t("关闭")}
          </button>
        </div>
      )}

      {/* Sub navigation */}
      <div className="flex items-center justify-between">
        <div className="mac-segmented">
          <button
            onClick={() => setSubTab("packages")}
            className={`mac-segment-btn inline-flex items-center gap-1.5 ${
              subTab === "packages" ? "mac-segment-btn-active" : ""
            }`}
          >
            <Package className="w-3.5 h-3.5" /> {t("已安装软件")}
          </button>
          <button
            onClick={() => setSubTab("services")}
            className={`mac-segment-btn inline-flex items-center gap-1.5 ${
              subTab === "services" ? "mac-segment-btn-active" : ""
            }`}
          >
            <Server className="w-3.5 h-3.5" /> {t("后台服务")} ({overview?.services.length ?? 0})
          </button>
          <button
            onClick={() => setSubTab("search")}
            className={`mac-segment-btn inline-flex items-center gap-1.5 ${
              subTab === "search" ? "mac-segment-btn-active" : ""
            }`}
          >
            <Download className="w-3.5 h-3.5" /> {t("搜索安装")}
          </button>
        </div>

        <button onClick={loadOverview} className="mac-btn-secondary">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {t("刷新")}
        </button>
      </div>

      {/* Packages tab */}
      {subTab === "packages" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="mac-segmented flex-wrap">
              {[
                { key: "leaves", label: `${t("主动安装")} (${leavesCount})` },
                { key: "all", label: `${t("全部")} (${(overview?.formulae.length ?? 0) + (overview?.casks.length ?? 0)})` },
                { key: "formulae", label: `Formulae (${overview?.formulae.length ?? 0})` },
                { key: "casks", label: `Casks (${overview?.casks.length ?? 0})` },
                { key: "outdated", label: `${t("可更新")} (${outdatedCount})` },
                { key: "pinned", label: t("已锁定") },
              ].map((f) => (
                <button
                  key={f.key}
                  onClick={() => setFilterMode(f.key as typeof filterMode)}
                  className={`mac-segment-btn text-[11px] ${
                    filterMode === f.key ? "mac-segment-btn-active" : ""
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="relative w-60">
              <Search className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("搜索包名或描述...")}
                className="mac-input w-full pl-8 pr-3 py-1.5"
              />
            </div>
          </div>

          <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
            {loading && !overview ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("正在读取 Homebrew 已安装列表...")}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--mac-text-tertiary)]">
                {t("没有匹配的软件包")}
              </div>
            ) : (
              filteredItems.slice(0, 120).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--mac-hover)] transition"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--mac-text)]">{item.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)] tabular-nums">
                        {item.installed_version}
                      </span>
                      {item.isCask && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                          style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                        >
                          Cask
                        </span>
                      )}
                      {item.outdated && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                          style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
                        >
                          → {item.latest_version}
                        </span>
                      )}
                      {item.pinned && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                          style={{ background: "var(--mac-purple-soft)", color: "var(--mac-purple)" }}
                        >
                          Pinned
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)] truncate mt-0.5">
                      {item.desc || t("无描述")}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {item.homepage && (
                      <button
                        onClick={() => invoke("open_external_url", { url: item.homepage })}
                        className="p-1.5 rounded-lg hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] cursor-pointer"
                        title={t("打开官网")}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {item.outdated && (
                      <button
                        onClick={() => runTask("upgrade", item.name, item.isCask)}
                        disabled={!!busyAction}
                        className="mac-btn-primary py-1 px-2.5 text-[11px]"
                      >
                        {t("升级")}
                      </button>
                    )}
                    {!item.isCask && (
                      <button
                        onClick={() => runTask(item.pinned ? "unpin" : "pin", item.name, false)}
                        disabled={!!busyAction}
                        className="p-1.5 rounded-lg hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] cursor-pointer"
                        title={item.pinned ? t("解除锁定") : t("锁定当前版本")}
                      >
                        {item.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    <button
                      onClick={() => runTask("uninstall", item.name, item.isCask)}
                      disabled={!!busyAction}
                      className="p-1.5 rounded-lg hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] cursor-pointer"
                      title={t("卸载")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Services tab */}
      {subTab === "services" && (
        <div className="grid grid-cols-2 gap-3">
          {(overview?.services ?? []).length === 0 ? (
            <div className="col-span-2 mac-card p-8 text-center text-xs text-[var(--mac-text-tertiary)]">
              {t("未检测到托管的 Homebrew Services")}
            </div>
          ) : (
            overview!.services.map((svc) => {
              const isRunning = svc.status === "started";
              return (
                <div key={svc.name} className="mac-card p-4 flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{
                          background: isRunning ? "var(--mac-green-bar)" : "var(--mac-text-tertiary)",
                        }}
                      />
                      <span className="text-[13px] font-semibold text-[var(--mac-text)]">{svc.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]">
                        {svc.status}
                      </span>
                    </div>
                    {svc.user && (
                      <div className="text-[11px] text-[var(--mac-text-tertiary)] mt-1">{t("用户:")} {svc.user}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!isRunning ? (
                      <button
                        onClick={() => handleService(svc.name, "start")}
                        disabled={!!busyAction}
                        className="mac-btn-primary py-1 px-2.5 text-[11px]"
                      >
                        <Play className="w-3 h-3 fill-current" /> {t("启动")}
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={() => handleService(svc.name, "restart")}
                          disabled={!!busyAction}
                          className="mac-btn-secondary p-1.5"
                          title={t("重启")}
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleService(svc.name, "stop")}
                          disabled={!!busyAction}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer"
                          style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                        >
                          <Square className="w-3 h-3 fill-current" /> {t("停止")}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Search & Install tab */}
      {subTab === "search" && (
        <div className="space-y-4">
          <form onSubmit={handleSearch} className="flex gap-2">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t("输入关键字搜索 Homebrew Formula / Cask，如 ripgrep、redis、raycast...")}
              className="mac-input flex-1 px-3 py-2"
            />
            <button type="submit" disabled={searching} className="mac-btn-primary px-4">
              {searching ? t("搜索中...") : t("搜索")}
            </button>
          </form>

          {searchResult && (
            <div className="grid grid-cols-2 gap-4">
              <div className="mac-card p-4">
                <h4 className="text-xs font-semibold text-[var(--mac-text-secondary)] mb-2">
                  Formulae ({searchResult.formulae.length})
                </h4>
                <div className="space-y-1.5 max-h-80 overflow-y-auto">
                  {searchResult.formulae.map((name) => {
                    const has = installedNames.has(name);
                    return (
                      <div key={name} className="mac-subcard flex items-center justify-between text-xs px-2.5 py-1.5">
                        <span className="text-[var(--mac-text)]">{name}</span>
                        {has ? (
                          <span className="text-[10px] font-medium" style={{ color: "var(--mac-green)" }}>
                            {t("已安装")}
                          </span>
                        ) : (
                          <button
                            onClick={() => runTask("install", name, false)}
                            disabled={!!busyAction}
                            className="mac-btn-primary py-0.5 px-2 text-[11px]"
                          >
                            {t("安装")}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="mac-card p-4">
                <h4 className="text-xs font-semibold text-[var(--mac-text-secondary)] mb-2">
                  Casks ({searchResult.casks.length})
                </h4>
                <div className="space-y-1.5 max-h-80 overflow-y-auto">
                  {searchResult.casks.map((name) => {
                    const has = installedNames.has(name);
                    return (
                      <div key={name} className="mac-subcard flex items-center justify-between text-xs px-2.5 py-1.5">
                        <span className="text-[var(--mac-text)]">{name}</span>
                        {has ? (
                          <span className="text-[10px] font-medium" style={{ color: "var(--mac-green)" }}>
                            {t("已安装")}
                          </span>
                        ) : (
                          <button
                            onClick={() => runTask("install", name, true)}
                            disabled={!!busyAction}
                            className="mac-btn-primary py-0.5 px-2 text-[11px]"
                          >
                            {t("安装 Cask")}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <TerminalDrawer
        title={t("Homebrew 任务控制台")}
        lines={logs}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onClear={() => setLogs([])}
      />
    </div>
  );
};
