import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Braces,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Copy,
  File,
  Film,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Search,
  Trash2,
} from "lucide-react";
import { useI18n } from "../i18n";
import { ClipboardEntry } from "../types";
import { detectConverterHint } from "../utils/converter";
import { formatBytes } from "../utils/format";

interface ClipboardViewProps {
  onSendToConverter?: (mode: "json" | "timestamp", content: string) => void;
}

function formatRelativeTime(ms: number, locale: "zh-CN" | "en", nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 10) return locale === "zh-CN" ? "刚刚" : "Just now";
  if (diffSec < 60) return locale === "zh-CN" ? `${diffSec} 秒前` : `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "zh-CN" ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === "zh-CN" ? `${diffHr} 小时前` : `${diffHr}h ago`;
  const date = new Date(ms);
  return date.toLocaleString(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getFileCategoryMeta(category: string | null | undefined, t: (k: any) => string) {
  switch (category) {
    case "video":
      return {
        label: t("视频"),
        icon: <Film className="w-4 h-4" />,
        bg: "var(--mac-purple-soft)",
        color: "var(--mac-purple)",
      };
    case "image":
      return {
        label: t("图片"),
        icon: <ImageIcon className="w-4 h-4" />,
        bg: "var(--mac-green-soft)",
        color: "var(--mac-green)",
      };
    case "audio":
      return {
        label: t("音频"),
        icon: <Music className="w-4 h-4" />,
        bg: "var(--mac-accent-soft)",
        color: "var(--mac-accent)",
      };
    case "folder":
      return {
        label: t("文件夹"),
        icon: <Folder className="w-4 h-4" />,
        bg: "var(--mac-accent-soft)",
        color: "var(--mac-accent)",
      };
    default:
      return {
        label: t("文件"),
        icon: <File className="w-4 h-4" />,
        bg: "var(--mac-orange-soft)",
        color: "var(--mac-orange)",
      };
  }
}

export const ClipboardView: React.FC<ClipboardViewProps> = ({ onSendToConverter }) => {
  const { t, locale } = useI18n();
  const [entries, setEntries] = useState<ClipboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    invoke<ClipboardEntry[]>("get_clipboard_history")
      .then((list) => {
        if (active) setEntries(list);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });

    const unlisten = listen<ClipboardEntry[]>("clipboard://updated", (ev) => {
      if (active) {
        setEntries(ev.payload);
        setNowMs(Date.now());
      }
    });

    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);

    return () => {
      active = false;
      window.clearInterval(timer);
      unlisten.then((off) => off()).catch(() => {});
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((item) => {
      if (item.content.toLowerCase().includes(q)) return true;
      return (item.file_paths ?? []).some((p) => p.toLowerCase().includes(q));
    });
  }, [entries, query]);

  const showError = (msg: string) => {
    setErrorToast(msg);
    window.setTimeout(() => {
      setErrorToast((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const handleCopy = async (entry: ClipboardEntry) => {
    try {
      const updated = await invoke<ClipboardEntry[]>("copy_clipboard_entry", { id: entry.id });
      setEntries(updated);
      setCopiedId(entry.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 1500);
    } catch (err) {
      if (entry.kind === "files") {
        showError(String(err));
        return;
      }
      try {
        await navigator.clipboard.writeText(entry.content);
        setCopiedId(entry.id);
        window.setTimeout(() => {
          setCopiedId((prev) => (prev === entry.id ? null : prev));
        }, 1500);
      } catch {
        showError(String(err));
      }
    }
  };

  const handleReveal = async (path: string) => {
    try {
      await invoke("reveal_in_finder", { path });
    } catch (err) {
      showError(String(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const updated = await invoke<ClipboardEntry[]>("delete_clipboard_entry", { id });
      setEntries(updated);
    } catch {
      // ignore
    }
  };

  const handleClear = async () => {
    try {
      const updated = await invoke<ClipboardEntry[]>("clear_clipboard_history");
      setEntries(updated);
    } catch {
      // ignore
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Top Toolbar Card */}
      <div className="mac-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="p-2 rounded-lg shrink-0"
              style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
            >
              <ClipboardList className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[13.5px] font-semibold text-[var(--mac-text)]">
                  {t("剪贴板历史")}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]">
                  {entries.length} / 10
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("自动记录系统最近 10 条文本与文件/视频复制记录，重启后仍保留")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("搜索剪贴板记录…")}
                className="mac-input pl-8 pr-3 py-1.5 w-52"
              />
            </div>
            <button
              onClick={handleClear}
              disabled={entries.length === 0}
              className="mac-btn-secondary text-[var(--mac-red)] disabled:text-[var(--mac-text-tertiary)]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t("清空历史")}</span>
            </button>
          </div>
        </div>

        {errorToast && (
          <div
            className="mt-3 px-3 py-2 rounded-lg text-[12px]"
            style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
          >
            {errorToast}
          </div>
        )}
      </div>

      {/* History List */}
      {loading ? (
        <div className="mac-card p-10 text-center text-[12.5px] text-[var(--mac-text-secondary)]">
          {t("正在加载剪贴板历史…")}
        </div>
      ) : entries.length === 0 ? (
        <div className="mac-card p-12 flex flex-col items-center justify-center text-center">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center mb-3"
            style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
          >
            <ClipboardList className="w-5 h-5" />
          </div>
          <div className="text-[13.5px] font-semibold text-[var(--mac-text)]">
            {t("暂无剪贴板记录")}
          </div>
          <p className="text-[12px] text-[var(--mac-text-secondary)] mt-1 max-w-sm">
            {t("在任意应用中复制文本、视频或文件后，系统会自动记录到这里，最多保留最近 10 条")}
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mac-card p-10 text-center text-[12.5px] text-[var(--mac-text-secondary)]">
          {t("没有匹配的剪贴板记录")}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((entry, idx) => {
            const isCopied = copiedId === entry.id;
            const isFiles = entry.kind === "files";
            const filePaths = entry.file_paths ?? [];
            const isExpanded = Boolean(expandedIds[entry.id]);
            const isLong = !isFiles && (entry.line_count > 4 || entry.char_count > 260);
            const converterHint = !isFiles ? detectConverterHint(entry.content) : null;
            const fileMeta = isFiles ? getFileCategoryMeta(entry.file_category, t) : null;

            return (
              <div
                key={entry.id}
                className="mac-card p-3.5 transition hover:ring-1 hover:ring-[var(--mac-border)]"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                    <span
                      className="px-1.5 py-0.5 rounded font-semibold"
                      style={
                        idx === 0 && !query.trim()
                          ? { background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }
                          : { background: "var(--mac-grouped)", color: "var(--mac-text-secondary)" }
                      }
                    >
                      #{idx + 1}
                    </span>
                    {fileMeta && (
                      <span
                        className="px-1.5 py-0.5 rounded font-medium"
                        style={{ background: fileMeta.bg, color: fileMeta.color }}
                      >
                        {fileMeta.label}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-[var(--mac-text-tertiary)]" />
                      {formatRelativeTime(entry.created_at_ms, locale, nowMs)}
                    </span>
                    <span className="text-[var(--mac-text-tertiary)]">·</span>
                    {isFiles ? (
                      <>
                        <span>
                          {filePaths.length} {t("项")}
                        </span>
                        {(entry.total_size_bytes ?? 0) > 0 && (
                          <>
                            <span className="text-[var(--mac-text-tertiary)]">·</span>
                            <span>{formatBytes(entry.total_size_bytes ?? 0)}</span>
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <span>
                          {entry.char_count} {t("字符")}
                        </span>
                        {entry.line_count > 1 && (
                          <>
                            <span className="text-[var(--mac-text-tertiary)]">·</span>
                            <span>
                              {entry.line_count} {t("行")}
                            </span>
                          </>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isFiles && filePaths[0] && (
                      <button
                        onClick={() => handleReveal(filePaths[0])}
                        className="mac-btn-secondary py-1 px-2 text-[11px]"
                        title={t("在 Finder 中显示")}
                      >
                        <FolderOpen className="w-3 h-3 text-[var(--mac-accent)]" />
                        <span>Finder</span>
                      </button>
                    )}

                    {converterHint && onSendToConverter && (
                      <button
                        onClick={() => onSendToConverter(converterHint, entry.content)}
                        className="mac-btn-secondary py-1 px-2 text-[11px]"
                        title={
                          converterHint === "json"
                            ? t("发送到 JSON 格式化")
                            : t("发送到时间戳转换")
                        }
                      >
                        {converterHint === "json" ? (
                          <Braces className="w-3 h-3 text-[var(--mac-teal)]" />
                        ) : (
                          <Clock className="w-3 h-3 text-[var(--mac-accent)]" />
                        )}
                        <span>{converterHint === "json" ? "JSON" : t("时间戳")}</span>
                      </button>
                    )}

                    <button
                      onClick={() => handleCopy(entry)}
                      className={
                        isCopied
                          ? "mac-btn-primary py-1 px-2.5 text-[11.5px]"
                          : "mac-btn-secondary py-1 px-2.5 text-[11.5px]"
                      }
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>{t("已复制")}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>{isFiles ? t("复制文件") : t("复制")}</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={() => handleDelete(entry.id)}
                      title={t("删除")}
                      className="p-1.5 rounded-md text-[var(--mac-text-tertiary)] hover:text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isFiles && fileMeta ? (
                  <div className="mac-subcard px-3 py-2.5 flex items-start gap-3">
                    <div
                      className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                      style={{ background: fileMeta.bg, color: fileMeta.color }}
                    >
                      {fileMeta.icon}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      {filePaths.slice(0, isExpanded ? filePaths.length : 3).map((p) => {
                        const name = p.split("/").pop() || p;
                        return (
                          <div key={p} className="min-w-0">
                            <div className="text-[12.5px] font-medium text-[var(--mac-text)] truncate select-text">
                              {name}
                            </div>
                            <div className="text-[11px] font-mono text-[var(--mac-text-tertiary)] truncate select-text">
                              {p}
                            </div>
                          </div>
                        );
                      })}
                      {filePaths.length > 3 && (
                        <button
                          onClick={() => toggleExpand(entry.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mac-accent)] hover:underline cursor-pointer pt-0.5"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" />
                              <span>{t("收起列表")}</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              <span>
                                {t("展开全部")} ({filePaths.length})
                              </span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <pre
                      className={`mac-subcard px-3 py-2.5 text-[12px] leading-relaxed font-mono text-[var(--mac-text)] whitespace-pre-wrap break-all select-text overflow-x-auto ${
                        !isExpanded && isLong ? "max-h-24 overflow-hidden" : "max-h-80 overflow-y-auto"
                      }`}
                    >
                      {entry.content}
                    </pre>

                    {isLong && (
                      <button
                        onClick={() => toggleExpand(entry.id)}
                        className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mac-accent)] hover:underline cursor-pointer"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="w-3.5 h-3.5" />
                            <span>{t("收起全文")}</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-3.5 h-3.5" />
                            <span>{t("展开全文")}</span>
                          </>
                        )}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
