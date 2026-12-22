import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  FolderSearch,
  HardDrive,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { CleanSummary, DevCacheItem, ProjectArtifactItem } from "../types";
import { formatBytes } from "../utils/format";

export const CleanerView: React.FC = () => {
  const [tab, setTab] = useState<"caches" | "artifacts">("caches");
  const [caches, setCaches] = useState<DevCacheItem[]>([]);
  const [artifacts, setArtifacts] = useState<ProjectArtifactItem[]>([]);
  const [selectedCaches, setSelectedCaches] = useState<Set<string>>(new Set());
  const [selectedArtifacts, setSelectedArtifacts] = useState<Set<string>>(new Set());
  const [customRoot, setCustomRoot] = useState("");

  const [scanningCaches, setScanningCaches] = useState(true);
  const [scanningArtifacts, setScanningArtifacts] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const loadCaches = async () => {
    setScanningCaches(true);
    try {
      const list = await invoke<DevCacheItem[]>("scan_dev_caches");
      setCaches(list);
      // Pre-select large safe download caches (> 50MB) excluding pnpm_store by default
      const defaults = new Set(
        list
          .filter((c) => c.exists && c.size_bytes >= 50 * 1024 * 1024 && c.id !== "pnpm_store")
          .map((c) => c.id),
      );
      setSelectedCaches(defaults);
    } catch (e) {
      setToast(`扫描开发缓存失败: ${e}`);
    } finally {
      setScanningCaches(false);
    }
  };

  const loadArtifacts = async () => {
    setScanningArtifacts(true);
    try {
      const list = await invoke<ProjectArtifactItem[]>("scan_project_artifacts", {
        customRoot: customRoot.trim() ? customRoot.trim() : null,
      });
      setArtifacts(list);
      setSelectedArtifacts(new Set());
    } catch (e) {
      setToast(`扫描项目构建产物失败: ${e}`);
    } finally {
      setScanningArtifacts(false);
    }
  };

  useEffect(() => {
    loadCaches();
    loadArtifacts();
  }, []);

  const totalCacheBytes = caches.reduce((sum, c) => sum + c.size_bytes, 0);
  const totalArtifactBytes = artifacts.reduce((sum, a) => sum + a.size_bytes, 0);

  const selectedBytes =
    tab === "caches"
      ? caches.filter((c) => selectedCaches.has(c.id)).reduce((s, c) => s + c.size_bytes, 0)
      : artifacts.filter((a) => selectedArtifacts.has(a.path)).reduce((s, a) => s + a.size_bytes, 0);

  const selectedCount = tab === "caches" ? selectedCaches.size : selectedArtifacts.size;

  const handleClean = async () => {
    setConfirmOpen(false);
    setCleaning(true);
    try {
      let summary: CleanSummary;
      if (tab === "caches") {
        summary = await invoke<CleanSummary>("clean_dev_caches", {
          ids: Array.from(selectedCaches),
        });
        await loadCaches();
      } else {
        summary = await invoke<CleanSummary>("clean_project_artifacts", {
          paths: Array.from(selectedArtifacts),
        });
        await loadArtifacts();
      }
      setToast(`清理完成！共处理 ${summary.cleaned_count} 项，释放 ${formatBytes(summary.freed_bytes)} 空间。`);
    } catch (e) {
      setToast(`清理失败: ${e}`);
    } finally {
      setCleaning(false);
    }
  };

  const toggleCache = (id: string) => {
    setSelectedCaches((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleArtifact = (path: string) => {
    setSelectedArtifacts((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Top Overview Banner */}
      <div className="mac-card flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-3">
            <div
              className="p-2 rounded-xl"
              style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
            >
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] text-[var(--mac-text-secondary)]">已发现可安全清理总空间</div>
              <div className="text-xl font-semibold text-[var(--mac-text)] tabular-nums">
                {formatBytes(totalCacheBytes + totalArtifactBytes)}
              </div>
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--mac-divider)]" />
          <div className="text-xs space-y-0.5 tabular-nums">
            <div className="text-[var(--mac-text-secondary)]">
              工具链缓存 <strong className="text-[var(--mac-text)]">{formatBytes(totalCacheBytes)}</strong>
            </div>
            <div className="text-[var(--mac-text-secondary)]">
              项目构建产物 <strong className="text-[var(--mac-text)]">{formatBytes(totalArtifactBytes)}</strong>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              loadCaches();
              loadArtifacts();
            }}
            disabled={scanningCaches || scanningArtifacts || cleaning}
            className="mac-btn-secondary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanningCaches || scanningArtifacts ? "animate-spin" : ""}`} />
            重新扫描
          </button>
          <button
            onClick={() => setConfirmOpen(true)}
            disabled={selectedCount === 0 || cleaning}
            className="mac-btn-primary"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {cleaning ? "正在清理..." : `清理已选 (${formatBytes(selectedBytes)})`}
          </button>
        </div>
      </div>

      {confirmOpen && (
        <div
          className="flex items-center justify-between rounded-xl px-4 py-2.5 text-xs"
          style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
        >
          <span>
            即将清理选中的 <strong>{selectedCount}</strong> 项（约 <strong>{formatBytes(selectedBytes)}</strong>），所有项目均为可自动重建的缓存或构建产物，不会删除源代码。确认执行？
          </span>
          <div className="flex items-center gap-2 shrink-0 ml-3">
            <button onClick={() => setConfirmOpen(false)} className="mac-btn-secondary py-1">
              取消
            </button>
            <button onClick={handleClean} className="mac-btn-primary py-1">
              确认释放空间
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div
          className="flex items-center justify-between rounded-xl px-3.5 py-2 text-xs font-medium"
          style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" /> {toast}
          </span>
          <button onClick={() => setToast(null)} className="hover:underline cursor-pointer">
            关闭
          </button>
        </div>
      )}

      {/* Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="mac-segmented">
          <button
            onClick={() => setTab("caches")}
            className={`mac-segment-btn ${tab === "caches" ? "mac-segment-btn-active" : ""}`}
          >
            全局工具链缓存 ({formatBytes(totalCacheBytes)})
          </button>
          <button
            onClick={() => setTab("artifacts")}
            className={`mac-segment-btn ${tab === "artifacts" ? "mac-segment-btn-active" : ""}`}
          >
            项目构建产物 ({artifacts.length} 项 · {formatBytes(totalArtifactBytes)})
          </button>
        </div>

        {tab === "artifacts" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadArtifacts();
            }}
            className="flex items-center gap-2"
          >
            <div className="relative w-60">
              <FolderSearch className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={customRoot}
                onChange={(e) => setCustomRoot(e.target.value)}
                placeholder="自定义目录，留空默认扫 ~/github 等"
                className="mac-input w-full pl-8 pr-2.5 py-1.5"
              />
            </div>
            <button type="submit" disabled={scanningArtifacts} className="mac-btn-secondary">
              扫描
            </button>
          </form>
        )}
      </div>

      {/* Global Toolchain Caches List */}
      {tab === "caches" ? (
        <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
          {scanningCaches && caches.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
              正在统计 Go / npm / pnpm / Bun / Cargo / Python 缓存体积...
            </div>
          ) : (
            caches.map((c) => {
              const checked = selectedCaches.has(c.id);
              const disabled = !c.exists || c.size_bytes === 0;
              return (
                <label
                  key={c.id}
                  className={`flex items-center justify-between gap-4 px-4 py-3 transition ${
                    disabled ? "opacity-50" : "hover:bg-[var(--mac-hover)] cursor-pointer"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleCache(c.id)}
                      className="accent-[var(--mac-accent)] w-4 h-4 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[var(--mac-text)]">{c.name}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]">
                          {c.category}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">{c.safe_note}</div>
                      <div className="text-[10px] text-[var(--mac-text-tertiary)] font-mono truncate mt-0.5">
                        {c.path}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div
                      className="text-sm font-semibold"
                      style={{
                        color:
                          c.size_bytes >= 1_073_741_824
                            ? "var(--mac-orange)"
                            : c.size_bytes > 0
                              ? "var(--mac-text)"
                              : "var(--mac-text-tertiary)",
                      }}
                    >
                      {c.exists ? formatBytes(c.size_bytes) : "未安装"}
                    </div>
                  </div>
                </label>
              );
            })
          )}
        </div>
      ) : (
        /* Project Build Artifacts List */
        <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
          {scanningArtifacts && artifacts.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--mac-text-secondary)]">
              正在扫描代码仓库中的大型 target / node_modules / .next 目录...
            </div>
          ) : artifacts.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--mac-text-tertiary)]">
              未发现大于 20 MB 的可清理项目构建产物
            </div>
          ) : (
            artifacts.map((a) => {
              const checked = selectedArtifacts.has(a.path);
              return (
                <label
                  key={a.path}
                  className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-[var(--mac-hover)] cursor-pointer transition"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleArtifact(a.path)}
                      className="accent-[var(--mac-accent)] w-4 h-4 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[var(--mac-text)]">{a.project_name}</span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                          style={
                            a.kind.includes("Rust")
                              ? { background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }
                              : { background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }
                          }
                        >
                          {a.kind}
                        </span>
                        <span className="text-[10px] text-[var(--mac-text-tertiary)]">
                          {a.days_inactive === 0 ? "今日活跃" : `${a.days_inactive} 天未修改`}
                        </span>
                      </div>
                      <div className="text-[10px] text-[var(--mac-text-tertiary)] font-mono truncate mt-0.5">
                        {a.path}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 tabular-nums">
                    <span className="text-sm font-semibold text-[var(--mac-text)]">
                      {formatBytes(a.size_bytes)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        setSelectedArtifacts(new Set([a.path]));
                        setConfirmOpen(true);
                      }}
                      className="p-1.5 rounded-lg hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] cursor-pointer"
                      title="仅清理此目录"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </label>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
