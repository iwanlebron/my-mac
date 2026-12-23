import { useI18n } from "../i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRead } from "../utils/read";
import { useRead } from "../utils/useRead";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Bot, Clock, Link2, RefreshCw, Sparkles, Zap } from "lucide-react";
import { AiQuotasResponse, AiTokenAnalytics } from "../types";
import {
  formatCountdownFromEpoch,
  formatCountdownFromIso,
  formatTokens,
} from "../utils/format";

const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

function mergeProvider<T extends { available: boolean; source: string; fetched_at_ms: number; error: string | null }>(
  prev: T | null | undefined,
  next: T | null | undefined,
): T | null {
  if (!next) return prev ?? null;
  if (
    prev?.available &&
    next.available &&
    next.source === "cache" &&
    !next.error &&
    (prev.fetched_at_ms > next.fetched_at_ms ||
      (prev.fetched_at_ms === next.fetched_at_ms && prev.source !== "cache"))
  ) {
    return prev;
  }
  return next;
}

function mergeQuotas(
  prev: AiQuotasResponse | null,
  next: AiQuotasResponse | null,
): AiQuotasResponse | null {
  if (!next) return prev;
  return {
    agy: mergeProvider(prev?.agy, next.agy),
    gpt: mergeProvider(prev?.gpt, next.gpt),
  };
}

function QuotaStatus({ quota, loading, label }: {
  quota: AiQuotasResponse[keyof AiQuotasResponse];
  loading: boolean;
  label: string;
}) {
  const { t, locale } = useI18n();
  if (!quota?.available) return label;
  const time = new Date(quota.fetched_at_ms).toLocaleString(locale, {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const isCached = quota.source === "cache";
  if (!loading && !isCached) {
    return (
      <span>
        {t("更新于")} {time}
      </span>
    );
  }
  return (
    <span style={{ color: "var(--mac-orange)" }} title={quota.error ?? undefined}>
      {loading ? t("刷新中 ·") + " " : quota.error ? t("刷新失败 ·") + " " : ""}
      {isCached ? t("缓存于") : t("更新于")} {time}
    </span>
  );
}

const analyticsRead = createRead(() => invoke<AiTokenAnalytics>("get_ai_token_analytics"), 30_000);

export const AiUsageView: React.FC = () => {
  const { t, locale, count } = useI18n();
  const [quotas, setQuotas] = useState<AiQuotasResponse | null>(null);
  const [loadingQuotas, setLoadingQuotas] = useState(true);
  const [period, setPeriod] = useState<"today" | "7d" | "30d" | "all">("7d");
  const [toast, setToast] = useState<string | null>(null);
  const [, setClockTick] = useState(0);

  const mountedRef = useRef(true);
  const tRef = useRef(t);
  tRef.current = t;
  const lastAnalyticsAtRef = useRef(Date.now());
  const analyticsStaleRef = useRef(false);

  const loadQuotas = useCallback(async (force = false) => {
    setLoadingQuotas(true);
    try {
      const q = await invoke<AiQuotasResponse>("get_ai_quotas", { forceRefresh: force });
      if (mountedRef.current) {
        setQuotas((prev) => mergeQuotas(prev, q));
      }
    } catch (e) {
      if (mountedRef.current) {
        setToast(`${tRef.current("拉取 AI 配额失败:")} ${e}`);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingQuotas(false);
      }
    }
  }, []);

  const { data: analytics, loading: loadingAnalytics, refresh: loadAnalytics } = useRead(
    analyticsRead, (e) => setToast(`${t("读取本地 Token 统计失败:")} ${e}`),
  );

  const loadAnalyticsRef = useRef(loadAnalytics);
  loadAnalyticsRef.current = loadAnalytics;

  const refreshAnalyticsIfDue = useCallback((minGapMs: number) => {
    const now = Date.now();
    if (now - lastAnalyticsAtRef.current < minGapMs) return;
    lastAnalyticsAtRef.current = now;
    analyticsStaleRef.current = false;
    loadAnalyticsRef.current();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;

    invoke<AiQuotasResponse>("get_cached_ai_quotas")
      .catch(() => null)
      .then((cached) => {
        if (!active) return;
        setQuotas((prev) => mergeQuotas(prev, cached));
        loadQuotas();
      });

    const unlistenUpdated = listen<AiQuotasResponse>("ai://quotas-updated", ({ payload }) => {
      if (!active) return;
      setQuotas((prev) => mergeQuotas(prev, payload));
      if (document.hidden) {
        analyticsStaleRef.current = true;
      } else {
        refreshAnalyticsIfDue(15_000);
      }
    });

    const unlistenRefreshing = listen<boolean>("ai://quotas-refreshing", ({ payload }) => {
      if (!active) return;
      setLoadingQuotas(payload);
    });

    // Keep reset countdowns fresh every minute while the view is open
    const clockId = setInterval(() => {
      if (active && !document.hidden) {
        setClockTick((v) => v + 1);
      }
    }, 60_000);

    const handleResume = () => {
      if (!active || document.hidden) return;
      setClockTick((v) => v + 1);
      if (analyticsStaleRef.current) {
        refreshAnalyticsIfDue(15_000);
      } else {
        refreshAnalyticsIfDue(AUTO_REFRESH_INTERVAL_MS);
      }
    };

    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("focus", handleResume);

    return () => {
      active = false;
      mountedRef.current = false;
      clearInterval(clockId);
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("focus", handleResume);
      unlistenUpdated.then((off) => off()).catch(() => {});
      unlistenRefreshing.then((off) => off()).catch(() => {});
    };
  }, [loadQuotas, refreshAnalyticsIfDue]);

  const handleLinkCodex = async () => {
    try {
      const msg = await invoke<string>("link_codex_cli_to_path");
      setToast(msg);
      loadQuotas(true);
    } catch (e) {
      setToast(`${t("创建软链失败:")} ${e}`);
    }
  };

  const agyBucket = analytics
    ? period === "today"
      ? analytics.agy_today
      : period === "7d"
        ? analytics.agy_7d
        : period === "30d"
          ? analytics.agy_30d
          : analytics.agy_all
    : null;

  const gptBucket = analytics
    ? period === "today"
      ? analytics.gpt_today
      : period === "7d"
        ? analytics.gpt_7d
        : period === "30d"
          ? analytics.gpt_30d
          : analytics.gpt_all
    : null;

  const agyWindowOrder = (window: string) => {
    const w = window.toLowerCase();
    if (w === "5h") return 0;
    if (w.includes("week") || w === "7d") return 2;
    return 1;
  };

  const barColor = (remaining: number) =>
    remaining <= 15
      ? "var(--mac-red-bar)"
      : remaining <= 35
        ? "var(--mac-orange-bar)"
        : "var(--mac-green-bar)";

  return (
    <div className="space-y-4 pb-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--mac-text)]">{t("AI 用量")}</h2>
          <p className="text-xs text-[var(--mac-text-secondary)]">
            {t("官方剩余额度 (AGY + GPT/Codex) 与本地全量会话 Token 统计")}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] text-[var(--mac-text-tertiary)]">
            {t("每 5 分钟自动更新")}
          </span>
          <button
            onClick={() => {
              lastAnalyticsAtRef.current = Date.now();
              analyticsStaleRef.current = false;
              loadAnalytics();
              loadQuotas(true);
            }}
            disabled={loadingQuotas}
            className="mac-btn-secondary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingQuotas ? "animate-spin" : ""}`} />
            {loadingQuotas ? t("正在同步实时配额...") : t("立即刷新配额")}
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

      {/* Side-by-side Live Quota Cards */}
      <div className="grid grid-cols-2 gap-4">
        {/* AGY Card */}
        <div className="mac-card p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div
                className="p-1.5 rounded-lg"
                style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
              >
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <div className="text-[13px] font-semibold text-[var(--mac-text)]">AGY (Google Antigravity)</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  <QuotaStatus quota={quotas?.agy ?? null} loading={loadingQuotas} label={t("官方 CLI 剩余配额")} />
                </div>
              </div>
            </div>
            {!loadingQuotas && quotas?.agy?.source === "live_cli" && (
              <span
                className="text-[10px] px-2 py-0.5 rounded-full font-medium"
                style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
              >
                {t("在线实时")}
              </span>
            )}
          </div>

          {loadingQuotas && !quotas?.agy ? (
            <div className="py-8 text-center text-xs text-[var(--mac-text-secondary)]">
              {t("正在通过 agy usage 拉取实时额度 (约 10s)...")}
            </div>
          ) : quotas?.agy?.available ? (
            <div className="space-y-3.5">
              {quotas.agy.groups
                .filter((group) => !/claude/i.test(group.name))
                .map((group) => (
                <div key={group.name} className="space-y-2">
                  <div className="text-xs font-semibold text-[var(--mac-text)]">{group.name}</div>
                  {[...group.buckets]
                    .sort((a, b) => agyWindowOrder(a.window) - agyWindowOrder(b.window))
                    .map((b) => (
                    <div key={b.id} className="mac-subcard p-2.5">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="text-[var(--mac-text-secondary)]">
                          {b.window === "5h" ? t("5 小时窗口剩余") : t("每周限额剩余")}
                        </span>
                        <span className="font-semibold tabular-nums text-[var(--mac-text)]">
                          {b.remaining_percent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${b.remaining_percent}%`, background: barColor(b.remaining_percent) }}
                        />
                      </div>
                      <div className="mt-1 flex items-center gap-1 text-[10px] text-[var(--mac-text-tertiary)]">
                        <Clock className="w-3 h-3" />
                        <span>{formatCountdownFromIso(locale, b.reset_time)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className="py-6 text-xs" style={{ color: "var(--mac-red)" }}>
              {quotas?.agy?.error ?? t("暂无 AGY 配额数据")}
            </div>
          )}
        </div>

        {/* GPT / Codex Card */}
        <div className="mac-card p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2.5">
                <div
                  className="p-1.5 rounded-lg"
                  style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
                >
                  <Bot className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-[13px] font-semibold text-[var(--mac-text)]">GPT / OpenAI Codex</div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)]">
                    <QuotaStatus quota={quotas?.gpt ?? null} loading={loadingQuotas} label={t("codex-cli 官方 JSON-RPC 配额")} />
                  </div>
                </div>
              </div>
              {quotas?.gpt?.plan_type && (
                <span
                  className="text-[10px] uppercase px-2 py-0.5 rounded-full font-semibold"
                  style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
                >
                  {quotas.gpt.plan_type}
                </span>
              )}
            </div>

            {loadingQuotas && !quotas?.gpt ? (
              <div className="py-8 text-center text-xs text-[var(--mac-text-secondary)]">
                {t("正在查询 Codex 实时配额...")}
              </div>
            ) : quotas?.gpt?.available ? (
              <div className="space-y-3">
                {quotas.gpt.primary && (
                  <div className="mac-subcard p-3">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-[var(--mac-text-secondary)]">
                        {Math.round(quotas.gpt.primary.window_minutes / 60)}{locale === "zh-CN" && " "}{t("小时窗口剩余")}
                      </span>
                      <span className="font-semibold tabular-nums text-[var(--mac-text)]">
                        {quotas.gpt.primary.remaining_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${quotas.gpt.primary.remaining_percent}%`,
                          background: barColor(quotas.gpt.primary.remaining_percent),
                        }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--mac-text-tertiary)]">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {formatCountdownFromEpoch(locale, quotas.gpt.primary.resets_at_epoch)}
                      </span>
                      <span>{t("已用")} {quotas.gpt.primary.used_percent.toFixed(0)}%</span>
                    </div>
                  </div>
                )}

                {quotas.gpt.secondary && (
                  <div className="mac-subcard p-3">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-[var(--mac-text-secondary)]">{t("7 天周限额剩余")}</span>
                      <span className="font-semibold tabular-nums text-[var(--mac-text)]">
                        {quotas.gpt.secondary.remaining_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${quotas.gpt.secondary.remaining_percent}%`,
                          background: barColor(quotas.gpt.secondary.remaining_percent),
                        }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--mac-text-tertiary)]">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {formatCountdownFromEpoch(locale, quotas.gpt.secondary.resets_at_epoch)}
                      </span>
                      <span>{t("已用")} {quotas.gpt.secondary.used_percent.toFixed(0)}%</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-6 text-xs" style={{ color: "var(--mac-red)" }}>
                {quotas?.gpt?.error ?? t("未检测到 Codex 配额")}
              </div>
            )}
          </div>

          {quotas?.gpt && !quotas.gpt.codex_in_path && quotas.gpt.codex_binary_path && (
            <div className="mt-3 pt-3 border-t border-[var(--mac-divider)] flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--mac-text-secondary)]">{t("检测到内置 codex-cli 未加入终端 PATH")}</span>
              <button onClick={handleLinkCodex} className="mac-btn-secondary py-1 px-2 text-[11px] shrink-0">
                <Link2 className="w-3 h-3" /> {t("软链到 ~/.local/bin")}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Token Analytics Summary */}
      <div className="mac-card p-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4" style={{ color: "var(--mac-orange)" }} />
            <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("本地 Token 消耗统计")}</h3>
          </div>
          <div className="mac-segmented">
            {[
              { id: "today", label: t("今日") },
              { id: "7d", label: t("近 7 天") },
              { id: "30d", label: t("近 30 天") },
              { id: "all", label: t("全部历史") },
            ].map((p) => (
              <button
                key={p.id}
                onClick={() => setPeriod(p.id as typeof period)}
                className={`mac-segment-btn ${period === p.id ? "mac-segment-btn-active" : ""}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {loadingAnalytics && !analytics ? (
          <div className="py-6 text-center text-xs text-[var(--mac-text-secondary)]">
            {t("正在聚合本地 AGY 与 Codex 历史日志...")}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-3">
            <div className="mac-subcard p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("AGY 总 Token")}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums" style={{ color: "var(--mac-accent)" }}>
                {formatTokens(locale, agyBucket?.total_tokens ?? 0)}
              </div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                {count(agyBucket?.session_count ?? 0, "个会话")} · {t("输出")} {formatTokens(locale, agyBucket?.output_tokens ?? 0)}
              </div>
            </div>
            <div className="mac-subcard p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("AGY 缓存命中率")}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums" style={{ color: "var(--mac-green)" }}>
                {(analytics?.agy_cache_hit_rate ?? 0).toFixed(1)}%
              </div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                {t("命中")} {formatTokens(locale, agyBucket?.cache_read_tokens ?? 0)} {locale === "en" ? "tokens" : "Tokens"}
              </div>
            </div>
            <div className="mac-subcard p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("GPT / Codex 总 Token")}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums" style={{ color: "var(--mac-purple)" }}>
                {formatTokens(locale, gptBucket?.total_tokens ?? 0)}
              </div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                {count(gptBucket?.session_count ?? 0, "个线程")}
              </div>
            </div>
            <div className="mac-subcard p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">{t("双平台合计")}</div>
              <div className="mt-1 text-xl font-semibold text-[var(--mac-text)] tabular-nums">
                {formatTokens(locale, (agyBucket?.total_tokens ?? 0) + (gptBucket?.total_tokens ?? 0))}
              </div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                {t("共")} {count((agyBucket?.session_count ?? 0) + (gptBucket?.session_count ?? 0), "条本地会话")}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Model Breakdown */}
      <div className="mac-card p-4">
        <h4 className="text-xs font-semibold text-[var(--mac-text)] mb-3">{t("各模型 Token 消耗排行")}</h4>
        <div className="space-y-3">
          {(() => {
            const models = (analytics?.model_breakdown ?? []).slice(0, 12);
            const maxTok = Math.max(1, models[0]?.total_tokens ?? 1);
            return models.map((m, idx) => {
              const rank = idx + 1;
              const pct = (m.total_tokens / maxTok) * 100;
              const isAgy = m.provider === "AGY";
              const rankStyle =
                rank === 1
                  ? { background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }
                  : rank === 2
                    ? { background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }
                    : rank === 3
                      ? { background: "var(--mac-purple-soft)", color: "var(--mac-purple)" }
                      : { background: "var(--mac-track)", color: "var(--mac-text-secondary)" };
              return (
                <div key={`${m.provider}-${m.model}`} className="flex items-center gap-2.5 text-xs">
                  <span
                    className="w-6 h-6 rounded-md flex items-center justify-center text-[11px] font-semibold tabular-nums shrink-0"
                    style={rankStyle}
                  >
                    {rank}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="text-[9px] px-1.5 py-0.5 rounded font-semibold shrink-0"
                          style={
                            isAgy
                              ? { background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }
                              : { background: "var(--mac-green-soft)", color: "var(--mac-green)" }
                          }
                        >
                          {m.provider}
                        </span>
                        <span className="text-[var(--mac-text)] truncate">{m.model}</span>
                      </div>
                      <span className="tabular-nums text-[var(--mac-text-secondary)] font-medium shrink-0 ml-2">
                        {formatTokens(locale, m.total_tokens)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${pct}%`,
                          background: isAgy ? "var(--mac-accent)" : "var(--mac-green-bar)",
                        }}
                      />
                    </div>
                  </div>
                </div>
              );
            });
          })()}
        </div>
      </div>
    </div>
  );
};
