import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownUp,
  ArrowUpDown,
  Braces,
  Check,
  Clock,
  Copy,
  Eraser,
  Minimize2,
  Pause,
  Play,
  Sparkles,
  WrapText,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  escapeJsonString,
  formatJson,
  formatLocalDateTime,
  JsonIndent,
  parseDateTimeInput,
  parseTimestampInput,
  TimestampUnit,
  unescapeJsonString,
} from "../utils/converter";
import { formatBytes } from "../utils/format";

export type ConverterTab = "json" | "timestamp";

interface ConverterViewProps {
  initialPayload?: { mode: ConverterTab; content: string; nonce: number } | null;
}

const SAMPLE_JSON = JSON.stringify({
  app: "MyMacPulse",
  platform: "macOS",
  appleSilicon: true,
  features: ["Hardware", "Network", "Clipboard", "Converter"],
  updatedAt: Math.floor(Date.now() / 1000),
});

const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const WEEKDAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function formatRelativeOffset(targetMs: number, nowMs: number, locale: "zh-CN" | "en"): string {
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const isFuture = diffSec > 0;
  if (abs < 5) return locale === "zh-CN" ? "就是现在" : "Just now";
  const formatUnit = (val: number, zh: string, en: string) =>
    locale === "zh-CN"
      ? isFuture
        ? `${val} ${zh}后`
        : `${val} ${zh}前`
      : isFuture
        ? `in ${val}${en}`
        : `${val}${en} ago`;

  if (abs < 60) return formatUnit(abs, "秒", "s");
  const mins = Math.floor(abs / 60);
  if (mins < 60) return formatUnit(mins, "分钟", "m");
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return formatUnit(hrs, "小时", "h");
  const days = Math.floor(hrs / 24);
  if (days < 365) return formatUnit(days, "天", "d");
  const years = Math.floor(days / 365);
  return formatUnit(years, "年", "y");
}

export const ConverterView: React.FC<ConverterViewProps> = ({ initialPayload }) => {
  const { t, locale } = useI18n();
  const [subTab, setSubTab] = useState<ConverterTab>("json");

  // JSON formatter state
  const [jsonInput, setJsonInput] = useState("");
  const [jsonIndent, setJsonIndent] = useState<JsonIndent>(2);
  const [jsonMinify, setJsonMinify] = useState(false);
  const [jsonSortKeys, setJsonSortKeys] = useState(false);
  const [jsonCustomOutput, setJsonCustomOutput] = useState<string | null>(null);
  const [jsonCustomError, setJsonCustomError] = useState<string | null>(null);

  // Timestamp converter state
  const [clockRunning, setClockRunning] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [tsInput, setTsInput] = useState(() => String(Math.floor(Date.now() / 1000)));
  const [tsUnit, setTsUnit] = useState<TimestampUnit>("auto");
  const [dateInput, setDateInput] = useState(() => formatLocalDateTime(new Date(), false));
  const [dateMode, setDateMode] = useState<"local" | "utc">("local");

  // Copy feedback key
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!initialPayload) return;
    setSubTab(initialPayload.mode);
    if (initialPayload.mode === "json") {
      setJsonInput(initialPayload.content);
      setJsonCustomOutput(null);
      setJsonCustomError(null);
      setJsonMinify(false);
    } else {
      setTsInput(initialPayload.content.trim());
      setTsUnit("auto");
    }
  }, [initialPayload]);

  useEffect(() => {
    if (!clockRunning || subTab !== "timestamp") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [clockRunning, subTab]);

  const copyValue = async (key: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1400);
    } catch {
      // ignore
    }
  };

  const jsonResult = useMemo(() => {
    return formatJson(jsonInput, {
      indent: jsonIndent,
      minify: jsonMinify,
      sortKeys: jsonSortKeys,
    });
  }, [jsonInput, jsonIndent, jsonMinify, jsonSortKeys]);

  const displayJsonOutput = jsonCustomOutput !== null ? jsonCustomOutput : jsonResult.ok ? jsonResult.output : "";
  const displayJsonError =
    jsonCustomError ?? (!jsonResult.ok && jsonResult.error !== "EMPTY" ? jsonResult.error : null);

  const handleEscape = () => {
    if (!jsonInput) return;
    setJsonCustomOutput(escapeJsonString(jsonInput));
    setJsonCustomError(null);
  };

  const handleUnescape = () => {
    const res = unescapeJsonString(jsonInput);
    if (res.ok) {
      setJsonCustomOutput(res.output);
      setJsonCustomError(null);
    } else if (res.error !== "EMPTY") {
      setJsonCustomError(res.error);
    }
  };

  const parsedTs = useMemo(() => parseTimestampInput(tsInput, tsUnit), [tsInput, tsUnit]);
  const parsedDate = useMemo(() => parseDateTimeInput(dateInput, dateMode), [dateInput, dateMode]);

  const nowDate = useMemo(() => new Date(nowMs), [nowMs]);
  const nowSec = Math.floor(nowMs / 1000);

  return (
    <div className="space-y-4 pb-6">
      {/* Header & Mode Switcher */}
      <div className="mac-card p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="mac-segmented">
          <button
            onClick={() => setSubTab("json")}
            className={`mac-segment-btn inline-flex items-center gap-1.5 ${
              subTab === "json" ? "mac-segment-btn-active" : ""
            }`}
          >
            <Braces className="w-3.5 h-3.5" />
            <span>{t("JSON 格式化")}</span>
          </button>
          <button
            onClick={() => setSubTab("timestamp")}
            className={`mac-segment-btn inline-flex items-center gap-1.5 ${
              subTab === "timestamp" ? "mac-segment-btn-active" : ""
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>{t("时间戳转换")}</span>
          </button>
        </div>

        {subTab === "json" ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="mac-segmented mr-1">
              {([2, 4, "tab"] as JsonIndent[]).map((ind) => (
                <button
                  key={String(ind)}
                  onClick={() => {
                    setJsonIndent(ind);
                    setJsonMinify(false);
                    setJsonCustomOutput(null);
                    setJsonCustomError(null);
                  }}
                  className={`mac-segment-btn px-2 py-0.5 text-[11px] ${
                    !jsonMinify && jsonCustomOutput === null && jsonIndent === ind
                      ? "mac-segment-btn-active"
                      : ""
                  }`}
                >
                  {ind === "tab" ? "Tab" : `${ind} ${t("空格")}`}
                </button>
              ))}
            </div>

            <button
              onClick={() => {
                setJsonMinify((v) => !v);
                setJsonCustomOutput(null);
                setJsonCustomError(null);
              }}
              className={jsonMinify ? "mac-btn-primary py-1 px-2.5 text-[11.5px]" : "mac-btn-secondary py-1 px-2.5 text-[11.5px]"}
            >
              <Minimize2 className="w-3.5 h-3.5" />
              <span>{t("压缩")}</span>
            </button>

            <button
              onClick={() => {
                setJsonSortKeys((v) => !v);
                setJsonCustomOutput(null);
                setJsonCustomError(null);
              }}
              className={jsonSortKeys ? "mac-btn-primary py-1 px-2.5 text-[11.5px]" : "mac-btn-secondary py-1 px-2.5 text-[11.5px]"}
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>{t("键排序")}</span>
            </button>

            <button onClick={handleEscape} className="mac-btn-secondary py-1 px-2.5 text-[11.5px]">
              <WrapText className="w-3.5 h-3.5" />
              <span>{t("转义")}</span>
            </button>

            <button onClick={handleUnescape} className="mac-btn-secondary py-1 px-2.5 text-[11.5px]">
              <ArrowDownUp className="w-3.5 h-3.5" />
              <span>{t("去转义")}</span>
            </button>

            <button
              onClick={() => {
                setJsonInput(SAMPLE_JSON);
                setJsonCustomOutput(null);
                setJsonCustomError(null);
                setJsonMinify(false);
              }}
              className="mac-btn-secondary py-1 px-2.5 text-[11.5px]"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t("示例")}</span>
            </button>

            <button
              onClick={() => {
                setJsonInput("");
                setJsonCustomOutput(null);
                setJsonCustomError(null);
              }}
              className="mac-btn-secondary py-1 px-2.5 text-[11.5px]"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{t("清空")}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setClockRunning((v) => !v)}
              className="mac-btn-secondary py-1 px-2.5 text-[11.5px]"
            >
              {clockRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{clockRunning ? t("暂停时钟") : t("恢复时钟")}</span>
            </button>
          </div>
        )}
      </div>

      {/* JSON Formatter Panel */}
      {subTab === "json" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Input */}
          <div className="mac-card p-3.5 flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[12px] font-semibold text-[var(--mac-text)]">
                {t("输入 JSON")}
              </span>
              <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                {jsonInput.length} {t("字符")}
              </span>
            </div>
            <textarea
              value={jsonInput}
              onChange={(e) => {
                setJsonInput(e.target.value);
                setJsonCustomOutput(null);
                setJsonCustomError(null);
              }}
              spellCheck={false}
              placeholder={t("粘贴或输入 JSON 文本，实时校验并格式化…")}
              className="mac-input w-full min-h-[420px] flex-1 p-3 font-mono text-[12px] leading-relaxed resize-y select-text"
            />
          </div>

          {/* Output */}
          <div className="mac-card p-3.5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[12px] font-semibold text-[var(--mac-text)]">
                  {t("格式化结果")}
                </span>
                {jsonCustomOutput === null && jsonResult.ok && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums truncate"
                    style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
                  >
                    {jsonResult.rootType}
                    {jsonResult.itemCount !== null ? ` (${jsonResult.itemCount})` : ""} ·{" "}
                    {formatBytes(jsonResult.byteSize)}
                  </span>
                )}
                {displayJsonError && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                    style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                  >
                    {t("语法错误")}
                  </span>
                )}
              </div>

              <button
                onClick={() => copyValue("json-out", displayJsonOutput)}
                disabled={!displayJsonOutput}
                className={
                  copiedKey === "json-out"
                    ? "mac-btn-primary py-1 px-2.5 text-[11.5px]"
                    : "mac-btn-secondary py-1 px-2.5 text-[11.5px]"
                }
              >
                {copiedKey === "json-out" ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>{t("已复制")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>{t("复制结果")}</span>
                  </>
                )}
              </button>
            </div>

            {displayJsonError ? (
              <div
                className="flex-1 min-h-[420px] rounded-lg p-3.5 text-[12px] font-mono leading-relaxed select-text"
                style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
              >
                <div className="font-semibold mb-1">{t("JSON 解析失败")}</div>
                <div className="break-all opacity-90">{displayJsonError}</div>
              </div>
            ) : (
              <pre className="mac-subcard flex-1 min-h-[420px] max-h-[600px] p-3 font-mono text-[12px] leading-relaxed text-[var(--mac-text)] overflow-auto whitespace-pre select-text">
                {displayJsonOutput || (
                  <span className="text-[var(--mac-text-tertiary)]">
                    {t("格式化后的内容将实时显示在这里")}
                  </span>
                )}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Timestamp Converter Panel */}
      {subTab === "timestamp" && (
        <div className="space-y-4">
          {/* Live Clock Strip */}
          <div className="grid grid-cols-3 gap-3">
            {[
              {
                key: "now-sec",
                label: t("当前时间戳 (秒)"),
                value: String(nowSec),
                accent: "var(--mac-accent)",
              },
              {
                key: "now-ms",
                label: t("当前时间戳 (毫秒)"),
                value: String(nowMs),
                accent: "var(--mac-teal)",
              },
              {
                key: "now-local",
                label: t("当前本地时间"),
                value: formatLocalDateTime(nowDate, false),
                accent: "var(--mac-green)",
              },
            ].map((item) => (
              <button
                key={item.key}
                onClick={() => copyValue(item.key, item.value)}
                title={t("点击复制")}
                className="mac-card p-3.5 text-left transition hover:ring-1 hover:ring-[var(--mac-accent)] cursor-pointer group"
              >
                <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
                  <span>{item.label}</span>
                  {copiedKey === item.key ? (
                    <Check className="w-3.5 h-3.5 text-[var(--mac-green)]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[var(--mac-text-tertiary)] opacity-0 group-hover:opacity-100 transition" />
                  )}
                </div>
                <div
                  className="mt-1.5 text-[14px] font-semibold font-mono tabular-nums truncate"
                  style={{ color: item.accent }}
                >
                  {item.value}
                </div>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Timestamp -> DateTime */}
            <div className="mac-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">
                  {t("时间戳 → 日期时间")}
                </h3>
                <div className="mac-segmented">
                  {(
                    [
                      { id: "auto", label: t("自动") },
                      { id: "s", label: t("秒 (10位)") },
                      { id: "ms", label: t("毫秒 (13位)") },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => setTsUnit(opt.id)}
                      className={`mac-segment-btn px-2 py-0.5 text-[11px] ${
                        tsUnit === opt.id ? "mac-segment-btn-active" : ""
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={tsInput}
                  onChange={(e) => setTsInput(e.target.value)}
                  placeholder={t("输入 10 位秒或 13 位毫秒时间戳…")}
                  className="mac-input flex-1 px-3 py-2 font-mono tabular-nums select-text"
                />
                <button
                  onClick={() => setTsInput(String(tsUnit === "ms" ? Date.now() : Math.floor(Date.now() / 1000)))}
                  className="mac-btn-secondary shrink-0 py-2"
                >
                  {t("填入当前")}
                </button>
              </div>

              {parsedTs.ok ? (
                <div className="space-y-2 pt-1">
                  {[
                    { key: "ts-local", label: t("本地时间"), value: parsedTs.localDateTime },
                    { key: "ts-local-ms", label: t("本地时间 (毫秒)"), value: parsedTs.localDateTimeMs },
                    { key: "ts-utc", label: "UTC", value: parsedTs.utcDateTime },
                    { key: "ts-iso", label: "ISO 8601", value: parsedTs.utcIso },
                    {
                      key: "ts-meta",
                      label: t("星期 / 相对"),
                      value: `${
                        locale === "zh-CN"
                          ? WEEKDAYS_ZH[parsedTs.weekdayIndex]
                          : WEEKDAYS_EN[parsedTs.weekdayIndex]
                      } · ${formatRelativeOffset(parsedTs.epochMs, nowMs, locale)}`,
                    },
                  ].map((row) => (
                    <div
                      key={row.key}
                      className="mac-subcard px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <span className="text-[var(--mac-text-secondary)] shrink-0">{row.label}</span>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono tabular-nums text-[var(--mac-text)] truncate select-text">
                          {row.value}
                        </span>
                        <button
                          onClick={() => copyValue(row.key, row.value)}
                          className="p-1 rounded hover:bg-[var(--mac-hover)] text-[var(--mac-text-tertiary)] hover:text-[var(--mac-text)] transition cursor-pointer shrink-0"
                          title={t("复制")}
                        >
                          {copiedKey === row.key ? (
                            <Check className="w-3.5 h-3.5 text-[var(--mac-green)]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="text-[11px] text-[var(--mac-text-tertiary)]">
                    {t("识别单位")}: {parsedTs.detectedUnit === "ms" ? t("毫秒 (ms)") : t("秒 (s)")}
                  </div>
                </div>
              ) : parsedTs.error !== "EMPTY" ? (
                <div
                  className="rounded-lg px-3 py-2 text-[12px]"
                  style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                >
                  {t("请输入有效的数字时间戳")}
                </div>
              ) : null}
            </div>

            {/* DateTime -> Timestamp */}
            <div className="mac-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">
                  {t("日期时间 → 时间戳")}
                </h3>
                <div className="mac-segmented">
                  {(
                    [
                      { id: "local", label: t("本地时区") },
                      { id: "utc", label: "UTC" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => setDateMode(opt.id)}
                      className={`mac-segment-btn px-2 py-0.5 text-[11px] ${
                        dateMode === opt.id ? "mac-segment-btn-active" : ""
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={dateInput}
                  onChange={(e) => setDateInput(e.target.value)}
                  placeholder="2026-12-25 20:30:00"
                  className="mac-input flex-1 px-3 py-2 font-mono tabular-nums select-text"
                />
                <button
                  onClick={() => setDateInput(formatLocalDateTime(new Date(), false))}
                  className="mac-btn-secondary shrink-0 py-2"
                >
                  {t("填入当前")}
                </button>
              </div>

              {parsedDate.ok ? (
                <div className="space-y-2 pt-1">
                  {[
                    { key: "dt-sec", label: t("时间戳 (秒)"), value: String(parsedDate.epochSec) },
                    { key: "dt-ms", label: t("时间戳 (毫秒)"), value: String(parsedDate.epochMs) },
                    { key: "dt-iso", label: "ISO 8601", value: parsedDate.iso },
                  ].map((row) => (
                    <div
                      key={row.key}
                      className="mac-subcard px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <span className="text-[var(--mac-text-secondary)] shrink-0">{row.label}</span>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono tabular-nums text-[var(--mac-text)] truncate select-text">
                          {row.value}
                        </span>
                        <button
                          onClick={() => copyValue(row.key, row.value)}
                          className="p-1 rounded hover:bg-[var(--mac-hover)] text-[var(--mac-text-tertiary)] hover:text-[var(--mac-text)] transition cursor-pointer shrink-0"
                          title={t("复制")}
                        >
                          {copiedKey === row.key ? (
                            <Check className="w-3.5 h-3.5 text-[var(--mac-green)]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="text-[11px] text-[var(--mac-text-tertiary)]">
                    {t("支持 YYYY-MM-DD HH:mm:ss、YYYY/MM/DD 或标准 ISO 8601 格式")}
                  </div>
                </div>
              ) : parsedDate.error !== "EMPTY" ? (
                <div
                  className="rounded-lg px-3 py-2 text-[12px]"
                  style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                >
                  {t("无法识别该日期时间格式")}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
