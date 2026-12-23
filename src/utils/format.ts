import type { Locale } from "../types";

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 B/s";
  if (bytesPerSec >= 1_073_741_824) return `${(bytesPerSec / 1_073_741_824).toFixed(2)} GB/s`;
  if (bytesPerSec >= 1_048_576) return `${(bytesPerSec / 1_048_576).toFixed(1)} MB/s`;
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  return `${bytesPerSec.toFixed(0)} B/s`;
}

const compactEnglish = new Intl.NumberFormat("en", {
  notation: "compact", maximumSignificantDigits: 4,
});

export function formatTokens(locale: Locale, n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (locale === "en") return compactEnglish.format(n);
  // 先保留四位有效数字，再按舍入后的数量选择单位。
  const count = Number(n.toPrecision(4));
  if (count >= 1_000_000_000_000) return `${count / 1_000_000_000_000}万亿`;
  if (count >= 100_000_000) return `${count / 100_000_000}亿`;
  if (count >= 10_000_000) return `${count / 10_000_000}千万`;
  if (count >= 1_000_000) return `${count / 1_000_000}百万`;
  if (count >= 10_000) return `${count / 10_000}万`;
  return String(Math.round(n));
}

export function formatUptime(secs: number, locale: Locale): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (locale === "en") {
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  }
  if (days > 0) return `${days}天 ${hours}小时`;
  if (hours > 0) return `${hours}小时 ${mins}分`;
  return `${mins}分钟`;
}

export function formatCountdownFromIso(locale: Locale, iso: string | null | undefined): string {
  if (!iso) return locale === "en" ? "Full quota available" : "满额可用";
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return iso;
  return formatCountdownMs(locale, target - Date.now());
}

export function formatCountdownFromEpoch(locale: Locale, epochSec: number | null | undefined): string {
  if (!epochSec) return "-";
  return formatCountdownMs(locale, epochSec * 1000 - Date.now());
}

function formatCountdownMs(locale: Locale, diffMs: number): string {
  if (diffMs <= 0) return locale === "en" ? "Reset due" : "即将/已重置";
  const duration = formatUptime(diffMs / 1000, locale);
  return locale === "en" ? `Resets in ${duration}` : `${duration}后重置`;
}

function formatResetTimestampMs(locale: Locale, targetMs: number, nowMs = Date.now()): string {
  const target = new Date(targetMs);
  const now = new Date(nowMs);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  const formatted = sameDay
    ? target.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
    : target.toLocaleString(locale, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
  return locale === "en" ? `Resets at ${formatted}` : `重置时间 ${formatted}`;
}

export function formatResetTimeFromIso(
  locale: Locale,
  iso: string | null | undefined,
  nowMs = Date.now()
): string | undefined {
  if (!iso) return undefined;
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return undefined;
  return formatResetTimestampMs(locale, target, nowMs);
}

export function formatResetTimeFromEpoch(
  locale: Locale,
  epochSec: number | null | undefined,
  nowMs = Date.now()
): string | undefined {
  if (!epochSec) return undefined;
  return formatResetTimestampMs(locale, epochSec * 1000, nowMs);
}

export function extractLocalhostPort(ports: string): number | null {
  const match = ports.match(/(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):(\d+)->/);
  return match ? Number(match[1]) : null;
}
