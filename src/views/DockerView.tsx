import { useI18n } from "../i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRead } from "../utils/read";
import { useRead } from "../utils/useRead";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Box,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Layers,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  ScrollText,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { DockerDiskUsage, DockerLogEvent, DockerOverview, DockerStats } from "../types";
import { TerminalDrawer, type TerminalHandle } from "../components/TerminalDrawer";
import { groupDockerImages } from "../utils/dockerImages";
import { extractLocalhostPort } from "../utils/format";

const overviewRead = createRead(() => invoke<DockerOverview>("get_docker_overview"));

export const DockerView: React.FC = () => {
  const { t, count } = useI18n();
  const [toast, setToast] = useState<string | null>(null);
  const { data: overview, loading, refresh: loadOverview } = useRead(
    overviewRead, (e) => setToast(`${t("获取 Docker 状态失败:")} ${e}`),
  );
  const images = useMemo(() => groupDockerImages(overview?.images ?? []), [overview?.images]);
  const [choosingTag, setChoosingTag] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<"containers" | "images" | "volumes">("containers");
  const [busy, setBusy] = useState<string | null>(null);
  const [pullName, setPullName] = useState("");
  const [confirmDeepPrune, setConfirmDeepPrune] = useState(false);

  const [logSource, setLogSource] = useState<{ type: "容器日志:" | "拉取镜像:"; name: string } | null>(null);
  const terminal = useRef<TerminalHandle>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [stats, setStats] = useState<Map<string, DockerStats> | null>(null);
  const [diskUsage, setDiskUsage] = useState<DockerDiskUsage[] | null>(null);

  useEffect(() => {
    setChoosingTag(null);
    if (!overview?.running) return;

    let active = true;
    setDiskUsage(null);
    setStats(null);
    invoke<DockerDiskUsage[]>("get_docker_disk_usage")
      .then((usage) => { if (active) setDiskUsage(usage); })
      .catch(() => { if (active) setDiskUsage([]); });

    if (overview.containers.some((c) => c.state === "running" || c.state === "paused")) {
      invoke<DockerStats[]>("get_docker_stats").then((rows) => {
        if (!active) return;
        const byContainer = new Map<string, DockerStats>();
        for (const row of rows) {
          if (row.id) byContainer.set(row.id, row);
          if (row.name) byContainer.set(row.name, row);
        }
        setStats(byContainer);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [overview]);

  useEffect(() => {
    const u1 = listen<DockerLogEvent>("docker://log", (ev) => {
      terminal.current?.append(ev.payload.line);
    });
    const u2 = listen<DockerLogEvent>("docker://pull-log", (ev) => {
      terminal.current?.append(ev.payload.line);
      if (ev.payload.done) {
        setBusy(null);
        loadOverview();
      }
    });
    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
      invoke("stop_docker_logs").catch(() => {});
    };
  }, []);

  const handleEngine = async (action: "start" | "stop") => {
    setBusy(`engine:${action}`);
    try {
      const msg = await invoke<string>("control_docker_engine", { action });
      setToast(msg);
      setTimeout(loadOverview, 1500);
    } catch (e) {
      setToast(`${t("引擎操作失败:")} ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const handleContainer = async (id: string, action: string) => {
    setBusy(`c:${id}:${action}`);
    try {
      await invoke("control_docker_container", { id, action });
      await loadOverview();
    } catch (e) {
      setToast(`${t("容器操作失败:")} ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const handleCompose = async (project: string, action: string) => {
    setBusy(`compose:${project}:${action}`);
    try {
      const msg = await invoke<string>("control_compose_project", { project, action });
      setToast(msg);
      await loadOverview();
    } catch (e) {
      setToast(`${t("Compose 操作失败:")} ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const handleOpenLogs = async (container: string) => {
    setLogSource({ type: "容器日志:", name: container });
    terminal.current?.reset(`${t("正在连接")} ${container} ${t("实时日志流...")}`);
    setDrawerOpen(true);
    try {
      await invoke("start_docker_logs", { container });
    } catch (e) {
      terminal.current?.append(`${t("错误:")} ${e}`, "stderr");
    }
  };

  const handleCloseDrawer = () => {
    setDrawerOpen(false);
    invoke("stop_docker_logs").catch(() => {});
  };

  const handlePull = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pullName.trim()) return;
    setBusy("pull");
    setLogSource({ type: "拉取镜像:", name: pullName.trim() });
    terminal.current?.reset(`$ docker pull ${pullName.trim()}`);
    setDrawerOpen(true);
    try {
      await invoke("pull_docker_image", { image: pullName.trim() });
      setPullName("");
    } catch (err) {
      setToast(`${t("拉取失败:")} ${err}`);
      setBusy(null);
    }
  };

  const removeImage = async (reference: string) => {
    setBusy("remove-image");
    setChoosingTag(null);
    try {
      await invoke("remove_docker_image", { id: reference, force: false });
      await loadOverview();
    } catch (e) {
      setToast(`${t("删除镜像失败:")} ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const handlePrune = async (scope: "build_cache" | "unused_containers_images" | "system_deep") => {
    setBusy(`prune:${scope}`);
    setConfirmDeepPrune(false);
    try {
      const out = await invoke<string>("prune_docker", { scope });
      setToast(out ? `${t("清理完成：")}${out.split("\n").pop()}` : t("清理完成"));
      await loadOverview();
    } catch (e) {
      setToast(`${t("清理失败:")} ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const runningCount = overview?.containers.filter((c) => c.state === "running").length ?? 0;

  return (
    <div className="space-y-4 pb-16">
      {/* Engine Status Bar */}
      <div className="mac-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <div
            className="w-2.5 h-2.5 rounded-full"
            style={{
              background: overview?.running ? "var(--mac-green-bar)" : "var(--mac-text-tertiary)",
            }}
          />
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[14px] font-semibold text-[var(--mac-text)]">
                {overview?.engine_name ?? "Docker / OrbStack"}
              </span>
              {overview?.server_version && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded font-medium tabular-nums"
                  style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                >
                  v{overview.server_version}
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
              {!overview && loading ? t("正在检测容器引擎...") : overview?.running
                ? `${t("运行中容器")} ${runningCount} / ${overview.containers.length} · ${t("镜像")} ${images.length} · ${t("数据卷")} ${overview.volumes.length}`
                : t("容器引擎当前未启动")}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {overview?.running ? (
            <button
              onClick={() => handleEngine("stop")}
              disabled={!!busy}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer"
              style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
            >
              <Power className="w-3.5 h-3.5" /> {t("停止引擎")}
            </button>
          ) : (
            <button onClick={() => handleEngine("start")} disabled={!!busy || loading} className="mac-btn-primary">
              <Play className="w-3.5 h-3.5 fill-current" /> {t("启动")} {overview?.has_orbstack ? "OrbStack" : "Docker"}
            </button>
          )}
          <button onClick={loadOverview} disabled={loading} className="mac-btn-secondary">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {t("刷新")}
          </button>
        </div>
      </div>

      {toast && (
        <div
          className="flex items-center justify-between rounded-xl px-3.5 py-2 text-xs font-medium"
          style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
        >
          <span className="truncate">{toast}</span>
          <button onClick={() => setToast(null)} className="hover:underline shrink-0 ml-2 cursor-pointer">
            {t("关闭")}
          </button>
        </div>
      )}

      {/* Disk Usage & Safe Prune Strip */}
      {overview?.running && !diskUsage && (
        <div className="mac-card h-40 flex items-center justify-center text-xs text-[var(--mac-text-secondary)]">
          {t("正在读取 Docker 磁盘用量...")}
        </div>
      )}
      {overview?.running && diskUsage && diskUsage.length > 0 && (
        <div className="mac-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--mac-text)]">
              <HardDrive className="w-4 h-4" style={{ color: "var(--mac-orange)" }} />
              {t("Docker 磁盘空间分析与安全瘦身")}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => handlePrune("build_cache")}
                disabled={!!busy}
                className="mac-btn-primary"
              >
                <Sparkles className="w-3.5 h-3.5" /> {t("清理构建缓存")}
              </button>
              <button
                onClick={() => handlePrune("unused_containers_images")}
                disabled={!!busy}
                className="mac-btn-secondary"
              >
                {t("清理悬空镜像/停用容器")}
              </button>
              <button
                onClick={() => setConfirmDeepPrune(true)}
                disabled={!!busy}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer"
                style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
              >
                {t("深度清理")}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-3">
            {diskUsage.map((df) => (
              <div key={df.kind} className="mac-subcard p-3">
                <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
                  <span>{df.kind}</span>
                  <span className="tabular-nums">{count(df.total_count, "项")}</span>
                </div>
                <div className="mt-1 text-base font-semibold text-[var(--mac-text)] tabular-nums">{df.size}</div>
                <div className="mt-0.5 text-[11px] font-medium tabular-nums" style={{ color: "var(--mac-orange)" }}>
                  {t("可回收")} {df.reclaimable}
                </div>
              </div>
            ))}
          </div>

          {confirmDeepPrune && (
            <div
              className="mt-3 flex items-center justify-between rounded-xl px-3.5 py-2.5 text-xs"
              style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
            >
              <span>
                {t("深度清理将删除所有未运行容器、未被容器使用的镜像及构建缓存（保留数据卷 Volumes 以防误删数据库）。确认继续？")}
              </span>
              <div className="flex items-center gap-2 shrink-0 ml-3">
                <button onClick={() => setConfirmDeepPrune(false)} className="mac-btn-secondary py-1">
                  {t("取消")}
                </button>
                <button
                  onClick={() => handlePrune("system_deep")}
                  className="px-2.5 py-1 rounded-lg text-white font-medium cursor-pointer"
                  style={{ background: "var(--mac-red-bar)" }}
                >
                  {t("确认深度清理")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub tabs */}
      {overview?.running && (
        <>
          <div className="mac-segmented">
            <button
              onClick={() => setSubTab("containers")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                subTab === "containers" ? "mac-segment-btn-active" : ""
              }`}
            >
              <Box className="w-3.5 h-3.5" /> {t("容器 & Compose")} ({overview.containers.length})
            </button>
            <button
              onClick={() => setSubTab("images")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                subTab === "images" ? "mac-segment-btn-active" : ""
              }`}
            >
              <Layers className="w-3.5 h-3.5" /> {t("镜像")} ({images.length})
            </button>
            <button
              onClick={() => setSubTab("volumes")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                subTab === "volumes" ? "mac-segment-btn-active" : ""
              }`}
            >
              <Database className="w-3.5 h-3.5" /> {t("数据卷")} ({overview.volumes.length})
            </button>
          </div>

          {subTab === "containers" && (
            <div className="space-y-3">
              {overview.compose_projects.length > 0 && (
                <div className="mac-card p-4 space-y-2">
                  <div className="text-xs font-semibold text-[var(--mac-text-secondary)]">{t("Compose 项目栈")}</div>
                  {overview.compose_projects.map((p) => (
                    <div
                      key={p.name}
                      className="mac-subcard flex items-center justify-between px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-[var(--mac-text)]">{p.name}</span>
                        <span className="ml-2 text-[var(--mac-text-secondary)]">{p.status}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button onClick={() => handleCompose(p.name, "start")} className="mac-btn-primary py-1 px-2 text-[11px]">
                          {t("启动")}
                        </button>
                        <button onClick={() => handleCompose(p.name, "restart")} className="mac-btn-secondary py-1 px-2 text-[11px]">
                          {t("重启")}
                        </button>
                        <button
                          onClick={() => handleCompose(p.name, "stop")}
                          className="px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer"
                          style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                        >
                          {t("停止")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
                {overview.containers.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[var(--mac-text-tertiary)]">{t("当前没有本地容器")}</div>
                ) : (
                  overview.containers.map((c) => {
                    const isUp = c.state === "running";
                    const usage = stats?.get(c.id) ?? stats?.get(c.name);
                    const port = extractLocalhostPort(c.ports);
                    return (
                      <div key={c.id} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--mac-hover)]">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ background: isUp ? "var(--mac-green-bar)" : "var(--mac-text-tertiary)" }}
                            />
                            <span className="text-[13px] font-semibold text-[var(--mac-text)] truncate">{c.name}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)] truncate max-w-48">
                              {c.image}
                            </span>
                            {c.compose_project && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                                style={{ background: "var(--mac-purple-soft)", color: "var(--mac-purple)" }}
                              >
                                {c.compose_project}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                            <span>{c.status}</span>
                            {usage?.cpu_perc && <span style={{ color: "var(--mac-green)" }}>CPU {usage.cpu_perc}</span>}
                            {usage?.mem_usage && <span style={{ color: "var(--mac-accent)" }}>MEM {usage.mem_usage}</span>}
                            {port && (
                              <button
                                onClick={() => invoke("open_external_url", { url: `http://localhost:${port}` })}
                                className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                                style={{ color: "var(--mac-accent)" }}
                              >
                                localhost:{port} <ExternalLink className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isUp ? (
                            <button
                              onClick={() => handleContainer(c.id, "start")}
                              disabled={!!busy}
                              className="mac-btn-primary p-1.5"
                              title={t("启动")}
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => invoke("open_docker_shell", { container: c.name })}
                                className="mac-btn-secondary p-1.5"
                                title={t("在终端进入容器 Shell")}
                              >
                                <Terminal className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleContainer(c.id, "restart")}
                                disabled={!!busy}
                                className="mac-btn-secondary p-1.5"
                                title={t("重启")}
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleContainer(c.id, "stop")}
                                disabled={!!busy}
                                className="p-1.5 rounded-lg cursor-pointer"
                                style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
                                title={t("停止")}
                              >
                                <Square className="w-3.5 h-3.5 fill-current" />
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => handleOpenLogs(c.name)}
                            className="p-1.5 rounded-lg hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] cursor-pointer"
                            title={t("实时日志")}
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleContainer(c.id, isUp ? "remove_force" : "remove")}
                            disabled={!!busy}
                            className="p-1.5 rounded-lg hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] cursor-pointer"
                            title={t("删除容器")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {subTab === "images" && (
            <div className="space-y-3">
              <form onSubmit={handlePull} className="flex gap-2">
                <input
                  type="text"
                  value={pullName}
                  onChange={(e) => setPullName(e.target.value)}
                  placeholder={t("拉取新镜像，例如 redis:7-alpine、postgres:16...")}
                  className="mac-input flex-1 px-3 py-2"
                />
                <button type="submit" disabled={!!busy} className="mac-btn-primary px-4">
                  <Download className="w-3.5 h-3.5" /> {t("拉取镜像")}
                </button>
              </form>

              <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
                {images.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[var(--mac-text-tertiary)]">{t("暂无本地镜像")}</div>
                ) : (
                  images.map((img) => {
                    const { id, repository, references } = img;
                    const multiple = references.length > 1;
                    const singleRepo = references.every((ref) => ref.startsWith(`${repository}:`));
                    const choosing = multiple && choosingTag === id;
                    return (
                      <div key={id} className="px-4 py-2.5 text-xs hover:bg-[var(--mac-hover)]">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            {singleRepo && (
                              <span className="font-semibold break-all">
                                {repository && repository !== "<none>" ? repository : t("无标签镜像")}
                              </span>
                            )}
                            {references.map((ref) => (
                              <span
                                key={ref}
                                title={ref}
                                className="break-all px-1.5 py-0.5 rounded text-[10px] font-medium"
                                style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                              >
                                {singleRepo ? ref.slice(repository.length + 1) : ref}
                              </span>
                            ))}
                            <span className="text-[var(--mac-text-tertiary)] font-mono text-[10px]" title={id}>
                              {id.replace(/^sha256:/, "").slice(0, 12)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-4 tabular-nums">
                            <span className="text-[var(--mac-text-secondary)]">{img.created_since}</span>
                            <span className="font-medium w-16 text-right">{img.size}</span>
                            <button
                              disabled={!!busy || loading}
                              onClick={() => {
                                if (multiple) setChoosingTag(choosing ? null : id);
                                else removeImage(references[0] ?? id);
                              }}
                              className="p-1.5 rounded-lg hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] cursor-pointer disabled:opacity-50"
                              title={multiple ? t("移除标签") : t("删除镜像")}
                              aria-expanded={multiple ? choosing : undefined}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {choosing && (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span>{t("选择要移除的标签")}</span>
                            {references.map((ref) => (
                              <button
                                key={ref}
                                disabled={!!busy || loading}
                                onClick={() => removeImage(ref)}
                                className="mac-btn-secondary break-all"
                              >
                                {ref}
                              </button>
                            ))}
                            <button className="mac-btn-secondary" onClick={() => setChoosingTag(null)}>
                              {t("取消")}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {subTab === "volumes" && (
            <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
              {overview.volumes.length === 0 ? (
                <div className="p-8 text-center text-xs text-[var(--mac-text-tertiary)]">{t("暂无本地数据卷")}</div>
              ) : (
                overview.volumes.map((v) => (
                  <div key={v.name} className="flex items-center justify-between px-4 py-2.5 text-xs hover:bg-[var(--mac-hover)]">
                    <div className="min-w-0">
                      <div className="font-semibold text-[var(--mac-text)] truncate">{v.name}</div>
                      <div className="text-[11px] text-[var(--mac-text-tertiary)] truncate">
                        {v.driver} · {v.mountpoint}
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        try {
                          await invoke("remove_docker_volume", { name: v.name });
                          loadOverview();
                        } catch (e) {
                          setToast(`${t("删除卷失败:")} ${e}`);
                        }
                      }}
                      className="p-1.5 rounded-lg hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] cursor-pointer"
                      title={t("删除卷")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}

      <TerminalDrawer
        title={logSource ? `${t(logSource.type)} ${logSource.name}` : t("Docker 日志")}
        ref={terminal}
        open={drawerOpen}
        onClose={handleCloseDrawer}
      />
    </div>
  );
};
