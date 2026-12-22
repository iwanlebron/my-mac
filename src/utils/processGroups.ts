import { ProcessItem } from "../types";

export type ProcessSortKey = "cpu" | "memory" | "disk" | "network";
export type ProcessScopeFilter = "all" | "user";

export interface ProcessGroup {
  id: string;
  name: string;
  kind: "app" | "process";
  bundle_path: string | null;
  primary_pid: number;
  process_count: number;
  cpu_usage: number;
  memory_bytes: number;
  disk_read_bps: number;
  disk_write_bps: number;
  total_disk_read_bytes: number;
  total_disk_write_bytes: number;
  net_rx_bps: number;
  net_tx_bps: number;
  total_net_rx_bytes: number;
  total_net_tx_bytes: number;
  is_system: boolean;
  all_protected: boolean;
  has_protected: boolean;
  processes: ProcessItem[];
}

// Terminal emulators should not absorb user CLI commands (cargo, node, python, etc.)
// spawned inside them when aggregating by ancestor app bundle.
const TERMINAL_APP_NAMES = new Set([
  "terminal",
  "iterm",
  "iterm2",
  "warp",
  "ghostty",
  "alacritty",
  "kitty",
  "wezterm",
  "hyper",
  "tabby",
  "rio",
]);

interface BundleIdentity {
  bundlePath: string;
  appName: string;
}

/**
 * Extracts the outermost `.app` bundle from a macOS executable path.
 * For example:
 *   `/Applications/Google Chrome.app/Contents/Frameworks/.../Google Chrome Helper (Renderer).app/Contents/MacOS/...`
 * returns `{ bundlePath: "/Applications/Google Chrome.app", appName: "Google Chrome" }`.
 */
export function extractOuterAppBundle(exePath: string): BundleIdentity | null {
  if (!exePath) return null;
  const parts = exePath.split("/");
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg.length > 4 && seg.toLowerCase().endsWith(".app")) {
      const appName = seg.slice(0, -4).trim();
      if (!appName) continue;
      const bundlePath = parts.slice(0, i + 1).join("/");
      return { bundlePath, appName };
    }
  }
  return null;
}

function isTerminalApp(appName: string): boolean {
  return TERMINAL_APP_NAMES.has(appName.toLowerCase());
}

/**
 * Resolves the ancestor `.app` bundle by walking `parent_pid` up the full process snapshot.
 * Skips terminal emulator apps so CLI tools started inside a terminal remain independent.
 */
function findAncestorAppBundle(
  proc: ProcessItem,
  byPid: Map<number, ProcessItem>,
): BundleIdentity | null {
  let curPid = proc.parent_pid;
  const visited = new Set<number>([proc.pid]);
  while (curPid != null && curPid > 1 && !visited.has(curPid)) {
    visited.add(curPid);
    const parent = byPid.get(curPid);
    if (!parent) break;
    const bundle = extractOuterAppBundle(parent.exe_path);
    if (bundle) {
      return isTerminalApp(bundle.appName) ? null : bundle;
    }
    curPid = parent.parent_pid;
  }
  return null;
}

function resolveGroupIdentity(
  proc: ProcessItem,
  byPid: Map<number, ProcessItem>,
): { id: string; name: string; kind: "app" | "process"; bundlePath: string | null } {
  const ownBundle = extractOuterAppBundle(proc.exe_path);
  if (ownBundle) {
    return {
      id: `app:${ownBundle.bundlePath}`,
      name: ownBundle.appName,
      kind: "app",
      bundlePath: ownBundle.bundlePath,
    };
  }

  const ancestorBundle = findAncestorAppBundle(proc, byPid);
  if (ancestorBundle) {
    return {
      id: `app:${ancestorBundle.bundlePath}`,
      name: ancestorBundle.appName,
      kind: "app",
      bundlePath: ancestorBundle.bundlePath,
    };
  }

  if (proc.exe_path) {
    return {
      id: `exe:${proc.exe_path}`,
      name: proc.name,
      kind: "process",
      bundlePath: null,
    };
  }

  return {
    id: `name:${proc.name.toLowerCase()}`,
    name: proc.name,
    kind: "process",
    bundlePath: null,
  };
}

export function compareProcessMetrics(
  a: {
    cpu_usage: number;
    memory_bytes: number;
    disk_read_bps: number;
    disk_write_bps: number;
    total_disk_read_bytes: number;
    total_disk_write_bytes: number;
    net_rx_bps: number;
    net_tx_bps: number;
    total_net_rx_bytes: number;
    total_net_tx_bytes: number;
  },
  b: {
    cpu_usage: number;
    memory_bytes: number;
    disk_read_bps: number;
    disk_write_bps: number;
    total_disk_read_bytes: number;
    total_disk_write_bytes: number;
    net_rx_bps: number;
    net_tx_bps: number;
    total_net_rx_bytes: number;
    total_net_tx_bytes: number;
  },
  sortBy: ProcessSortKey,
  sortAsc: boolean,
): number {
  const dir = sortAsc ? 1 : -1;
  let diff = 0;
  if (sortBy === "cpu") {
    diff = a.cpu_usage - b.cpu_usage;
  } else if (sortBy === "memory") {
    diff = a.memory_bytes - b.memory_bytes;
  } else if (sortBy === "disk") {
    const da = a.disk_read_bps + a.disk_write_bps;
    const db = b.disk_read_bps + b.disk_write_bps;
    diff = da - db;
    if (Math.abs(diff) < 1) {
      diff =
        a.total_disk_read_bytes +
        a.total_disk_write_bytes -
        (b.total_disk_read_bytes + b.total_disk_write_bytes);
    }
  } else {
    const na = a.net_rx_bps + a.net_tx_bps;
    const nb = b.net_rx_bps + b.net_tx_bps;
    diff = na - nb;
    if (Math.abs(diff) < 1) {
      diff =
        a.total_net_rx_bytes +
        a.total_net_tx_bytes -
        (b.total_net_rx_bytes + b.total_net_tx_bytes);
    }
  }
  if (diff !== 0) return diff * dir;
  return b.cpu_usage - a.cpu_usage || b.memory_bytes - a.memory_bytes;
}

function matchesProcessQuery(proc: ProcessItem, needle: string): boolean {
  return (
    proc.name.toLowerCase().includes(needle) ||
    String(proc.pid).includes(needle) ||
    proc.cmd.toLowerCase().includes(needle) ||
    proc.exe_path.toLowerCase().includes(needle)
  );
}

function pickPrimaryPid(processes: ProcessItem[], bundlePath: string | null): number {
  if (processes.length === 1) return processes[0].pid;

  const groupPids = new Set(processes.map((p) => p.pid));
  const mainPrefix = bundlePath ? `${bundlePath}/Contents/MacOS/` : null;

  let best = processes[0];
  let bestScore = -Infinity;

  for (const proc of processes) {
    let score = 0;
    if (mainPrefix && proc.exe_path.startsWith(mainPrefix)) {
      score += 100;
    }
    if (proc.parent_pid == null || !groupPids.has(proc.parent_pid)) {
      score += 40;
    }
    if (!/\bhelper\b/i.test(proc.name)) {
      score += 20;
    }
    // Slight tie-breaker toward longer-running / lower PID main process
    if (
      score > bestScore ||
      (score === bestScore &&
        (proc.run_time_secs > best.run_time_secs ||
          (proc.run_time_secs === best.run_time_secs && proc.pid < best.pid)))
    ) {
      best = proc;
      bestScore = score;
    }
  }

  return best.pid;
}

function buildGroup(
  meta: { id: string; name: string; kind: "app" | "process"; bundlePath: string | null },
  processes: ProcessItem[],
  sortBy: ProcessSortKey,
  sortAsc: boolean,
): ProcessGroup {
  const sortedChildren = [...processes].sort((a, b) =>
    compareProcessMetrics(a, b, sortBy, sortAsc),
  );

  let cpuUsage = 0;
  let memoryBytes = 0;
  let diskReadBps = 0;
  let diskWriteBps = 0;
  let totalDiskReadBytes = 0;
  let totalDiskWriteBytes = 0;
  let netRxBps = 0;
  let netTxBps = 0;
  let totalNetRxBytes = 0;
  let totalNetTxBytes = 0;
  let allSystem = true;
  let allProtected = true;
  let hasProtected = false;

  for (const proc of sortedChildren) {
    cpuUsage += proc.cpu_usage;
    memoryBytes += proc.memory_bytes;
    diskReadBps += proc.disk_read_bps;
    diskWriteBps += proc.disk_write_bps;
    totalDiskReadBytes += proc.total_disk_read_bytes;
    totalDiskWriteBytes += proc.total_disk_write_bytes;
    netRxBps += proc.net_rx_bps;
    netTxBps += proc.net_tx_bps;
    totalNetRxBytes += proc.total_net_rx_bytes;
    totalNetTxBytes += proc.total_net_tx_bytes;
    if (!proc.is_system) allSystem = false;
    if (!proc.is_protected) allProtected = false;
    if (proc.is_protected) hasProtected = true;
  }

  return {
    id: meta.id,
    name: meta.name,
    kind: meta.kind,
    bundle_path: meta.bundlePath,
    primary_pid: pickPrimaryPid(sortedChildren, meta.bundlePath),
    process_count: sortedChildren.length,
    cpu_usage: cpuUsage,
    memory_bytes: memoryBytes,
    disk_read_bps: diskReadBps,
    disk_write_bps: diskWriteBps,
    total_disk_read_bytes: totalDiskReadBytes,
    total_disk_write_bytes: totalDiskWriteBytes,
    net_rx_bps: netRxBps,
    net_tx_bps: netTxBps,
    total_net_rx_bytes: totalNetRxBytes,
    total_net_tx_bytes: totalNetTxBytes,
    is_system: allSystem,
    all_protected: allProtected,
    has_protected: hasProtected,
    processes: sortedChildren,
  };
}

/**
 * Groups processes by macOS application bundle (`.app`, including helpers and non-terminal child processes),
 * falling back to executable path or process name for standalone CLI/system processes.
 */
export function groupProcessesByApp(
  allProcesses: ProcessItem[],
  options: {
    scope: ProcessScopeFilter;
    query: string;
    sortBy: ProcessSortKey;
    sortAsc: boolean;
  },
): ProcessGroup[] {
  const { scope, query, sortBy, sortAsc } = options;
  const byPid = new Map<number, ProcessItem>();
  for (const proc of allProcesses) {
    byPid.set(proc.pid, proc);
  }

  const buckets = new Map<
    string,
    {
      meta: { id: string; name: string; kind: "app" | "process"; bundlePath: string | null };
      items: ProcessItem[];
    }
  >();

  for (const proc of allProcesses) {
    if (scope === "user" && proc.is_system) continue;
    const meta = resolveGroupIdentity(proc, byPid);
    const existing = buckets.get(meta.id);
    if (existing) {
      existing.items.push(proc);
    } else {
      buckets.set(meta.id, { meta, items: [proc] });
    }
  }

  const needle = query.trim().toLowerCase();
  const groups: ProcessGroup[] = [];

  for (const { meta, items } of buckets.values()) {
    if (!needle) {
      groups.push(buildGroup(meta, items, sortBy, sortAsc));
      continue;
    }

    const groupMatches =
      meta.name.toLowerCase().includes(needle) ||
      (meta.bundlePath?.toLowerCase().includes(needle) ?? false);

    if (groupMatches) {
      groups.push(buildGroup(meta, items, sortBy, sortAsc));
    } else {
      const matchedItems = items.filter((p) => matchesProcessQuery(p, needle));
      if (matchedItems.length > 0) {
        groups.push(buildGroup(meta, matchedItems, sortBy, sortAsc));
      }
    }
  }

  groups.sort((a, b) => compareProcessMetrics(a, b, sortBy, sortAsc));
  return groups;
}
