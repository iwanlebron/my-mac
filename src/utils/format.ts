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

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  // 先保留四位有效数字，再按舍入后的数量选择单位。
  const count = Number(n.toPrecision(4));
  if (count >= 1_000_000_000_000) return `${count / 1_000_000_000_000}万亿`;
  if (count >= 100_000_000) return `${count / 100_000_000}亿`;
  if (count >= 10_000_000) return `${count / 10_000_000}千万`;
  if (count >= 1_000_000) return `${count / 1_000_000}百万`;
  if (count >= 10_000) return `${count / 10_000}万`;
  return String(Math.round(n));
}

export function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}小时`;
  if (hours > 0) return `${hours}小时 ${mins}分`;
  return `${mins}分钟`;
}

export function formatCountdownFromIso(iso: string | null | undefined): string {
  if (!iso) return "满额可用";
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return iso;
  return formatCountdownMs(target - Date.now());
}

export function formatCountdownFromEpoch(epochSec: number | null | undefined): string {
  if (!epochSec) return "-";
  return formatCountdownMs(epochSec * 1000 - Date.now());
}

function formatCountdownMs(diffMs: number): string {
  if (diffMs <= 0) return "即将/已重置";
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}天 ${hours}小时后重置`;
  if (hours > 0) return `${hours}小时 ${mins}分后重置`;
  return `${mins}分钟后重置`;
}

export function extractLocalhostPort(ports: string): number | null {
  const match = ports.match(/(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):(\d+)->/);
  return match ? Number(match[1]) : null;
}
