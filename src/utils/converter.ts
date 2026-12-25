export type JsonIndent = 2 | 4 | "tab";

export interface JsonTransformResult {
  ok: true;
  output: string;
  rootType: "object" | "array" | "string" | "number" | "boolean" | "null";
  itemCount: number | null;
  byteSize: number;
}

export interface JsonTransformError {
  ok: false;
  error: string;
}

export type TimestampUnit = "auto" | "s" | "ms";

export interface ParsedTimestampResult {
  ok: true;
  epochMs: number;
  epochSec: number;
  detectedUnit: "s" | "ms";
  localDateTime: string;
  localDateTimeMs: string;
  utcIso: string;
  utcDateTime: string;
  weekdayIndex: number; // 0 = Sun ... 6 = Sat
}

export interface ParsedTimestampError {
  ok: false;
  error: string;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort((a, b) => a.localeCompare(b))) {
      sorted[key] = sortKeysDeep(obj[key]);
    }
    return sorted;
  }
  return value;
}

function getRootMeta(parsed: unknown): {
  rootType: JsonTransformResult["rootType"];
  itemCount: number | null;
} {
  if (parsed === null) return { rootType: "null", itemCount: null };
  if (Array.isArray(parsed)) return { rootType: "array", itemCount: parsed.length };
  if (typeof parsed === "object") {
    return { rootType: "object", itemCount: Object.keys(parsed as object).length };
  }
  if (typeof parsed === "string") return { rootType: "string", itemCount: null };
  if (typeof parsed === "number") return { rootType: "number", itemCount: null };
  return { rootType: "boolean", itemCount: null };
}

export function formatJson(
  input: string,
  options: { indent?: JsonIndent; minify?: boolean; sortKeys?: boolean } = {}
): JsonTransformResult | JsonTransformError {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: "EMPTY" };
  }
  try {
    let parsed: unknown = JSON.parse(trimmed);
    if (options.sortKeys) {
      parsed = sortKeysDeep(parsed);
    }
    const space = options.minify
      ? undefined
      : options.indent === "tab"
        ? "\t"
        : (options.indent ?? 2);
    const output = JSON.stringify(parsed, null, space);
    const { rootType, itemCount } = getRootMeta(parsed);
    return {
      ok: true,
      output,
      rootType,
      itemCount,
      byteSize: new TextEncoder().encode(output).length,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function escapeJsonString(input: string): string {
  return JSON.stringify(input);
}

export function unescapeJsonString(input: string): { ok: true; output: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: "EMPTY" };
  try {
    const candidate =
      trimmed.startsWith('"') && trimmed.endsWith('"')
        ? trimmed
        : `"${trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const parsed = JSON.parse(candidate);
    if (typeof parsed === "string") {
      return { ok: true, output: parsed };
    }
    return { ok: true, output: JSON.stringify(parsed, null, 2) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

export function formatLocalDateTime(date: Date, withMs = false): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return withMs ? `${y}-${m}-${d} ${hh}:${mm}:${ss}.${pad3(date.getMilliseconds())}` : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export function formatUtcDateTime(date: Date): string {
  const y = date.getUTCFullYear();
  const m = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mm = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  return `${y}-${m}-${d} ${hh}:${mm}:${ss} UTC`;
}

export function parseTimestampInput(
  raw: string,
  unit: TimestampUnit = "auto"
): ParsedTimestampResult | ParsedTimestampError {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "EMPTY" };
  }
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: "INVALID_NUMBER" };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, error: "INVALID_NUMBER" };
  }

  let detectedUnit: "s" | "ms";
  let epochMs: number;
  if (unit === "s") {
    detectedUnit = "s";
    epochMs = Math.round(num * 1000);
  } else if (unit === "ms") {
    detectedUnit = "ms";
    epochMs = Math.round(num);
  } else {
    // Auto-detect: >= 1e11 (~1973 in ms) treated as milliseconds; otherwise seconds
    if (Math.abs(num) >= 1e11) {
      detectedUnit = "ms";
      epochMs = Math.round(num);
    } else {
      detectedUnit = "s";
      epochMs = Math.round(num * 1000);
    }
  }

  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: "OUT_OF_RANGE" };
  }

  return {
    ok: true,
    epochMs,
    epochSec: Math.floor(epochMs / 1000),
    detectedUnit,
    localDateTime: formatLocalDateTime(date, false),
    localDateTimeMs: formatLocalDateTime(date, true),
    utcIso: date.toISOString(),
    utcDateTime: formatUtcDateTime(date),
    weekdayIndex: date.getDay(),
  };
}

export function parseDateTimeInput(
  raw: string,
  mode: "local" | "utc" = "local"
): { ok: true; epochSec: number; epochMs: number; iso: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "EMPTY" };

  // Support "YYYY-MM-DD HH:mm:ss(.SSS)" or "YYYY/MM/DD HH:mm:ss"
  const match = trimmed.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,3}))?)?)?$/
  );
  let date: Date;
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const hour = match[4] ? Number(match[4]) : 0;
    const minute = match[5] ? Number(match[5]) : 0;
    const second = match[6] ? Number(match[6]) : 0;
    const ms = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
    date =
      mode === "utc"
        ? new Date(Date.UTC(year, month, day, hour, minute, second, ms))
        : new Date(year, month, day, hour, minute, second, ms);
  } else {
    date = new Date(trimmed);
  }

  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: "INVALID_DATE" };
  }
  const epochMs = date.getTime();
  return {
    ok: true,
    epochSec: Math.floor(epochMs / 1000),
    epochMs,
    iso: date.toISOString(),
  };
}

export function detectConverterHint(text: string): "json" | "timestamp" | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^\d{10}(\d{3})?$/.test(trimmed)) {
    return "timestamp";
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      return null;
    }
  }
  return null;
}
