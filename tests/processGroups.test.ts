import { expect, test } from "bun:test";
import { ProcessItem } from "../src/types";
import { extractOuterAppBundle, groupProcessesByApp } from "../src/utils/processGroups";

function makeProc(overrides: Partial<ProcessItem> & { pid: number; name: string }): ProcessItem {
  return {
    parent_pid: 1,
    exe_path: "",
    cmd: "",
    status: "Run",
    cpu_usage: 0,
    memory_bytes: 0,
    disk_read_bps: 0,
    disk_write_bps: 0,
    total_disk_read_bytes: 0,
    total_disk_write_bytes: 0,
    net_rx_bps: 0,
    net_tx_bps: 0,
    total_net_rx_bytes: 0,
    total_net_tx_bytes: 0,
    run_time_secs: 100,
    is_system: false,
    is_protected: false,
    ...overrides,
  };
}

test("extracts outermost .app bundle even for nested helper apps", () => {
  expect(
    extractOuterAppBundle(
      "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/132.0/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)",
    ),
  ).toEqual({
    bundlePath: "/Applications/Google Chrome.app",
    appName: "Google Chrome",
  });

  expect(extractOuterAppBundle("/opt/homebrew/bin/node")).toBeNull();
});

test("aggregates app helpers and IDE-spawned CLI tools while keeping terminal CLI processes separate", () => {
  const processes: ProcessItem[] = [
    makeProc({
      pid: 100,
      name: "Google Chrome",
      exe_path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      cpu_usage: 12,
      memory_bytes: 400_000_000,
      net_rx_bps: 1000,
      run_time_secs: 500,
    }),
    makeProc({
      pid: 101,
      parent_pid: 100,
      name: "Google Chrome Helper (Renderer)",
      exe_path:
        "/Applications/Google Chrome.app/Contents/Frameworks/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)",
      cpu_usage: 25,
      memory_bytes: 700_000_000,
      net_rx_bps: 2000,
      run_time_secs: 300,
    }),
    makeProc({
      pid: 200,
      name: "Electron",
      exe_path: "/Applications/Visual Studio Code.app/Contents/MacOS/Electron",
      cpu_usage: 5,
      memory_bytes: 300_000_000,
      run_time_secs: 600,
    }),
    makeProc({
      pid: 201,
      parent_pid: 200,
      name: "tsserver",
      exe_path: "/opt/homebrew/bin/node",
      cmd: "node tsserver.js",
      cpu_usage: 15,
      memory_bytes: 500_000_000,
      run_time_secs: 400,
    }),
    makeProc({
      pid: 300,
      name: "Ghostty",
      exe_path: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      cpu_usage: 2,
      memory_bytes: 120_000_000,
      run_time_secs: 800,
    }),
    makeProc({
      pid: 301,
      parent_pid: 300,
      name: "cargo",
      exe_path: "/Users/dev/.cargo/bin/cargo",
      cmd: "cargo build",
      cpu_usage: 40,
      memory_bytes: 250_000_000,
      run_time_secs: 10,
    }),
  ];

  const groups = groupProcessesByApp(processes, {
    scope: "all",
    query: "",
    sortBy: "memory",
    sortAsc: false,
  });

  expect(groups.map((g) => g.name)).toEqual(["Google Chrome", "Visual Studio Code", "cargo", "Ghostty"]);

  const chrome = groups[0];
  expect(chrome.kind).toBe("app");
  expect(chrome.process_count).toBe(2);
  expect(chrome.primary_pid).toBe(100);
  expect(chrome.cpu_usage).toBe(37);
  expect(chrome.memory_bytes).toBe(1_100_000_000);
  expect(chrome.net_rx_bps).toBe(3000);

  const vscode = groups[1];
  expect(vscode.process_count).toBe(2);
  expect(vscode.primary_pid).toBe(200);
  expect(vscode.memory_bytes).toBe(800_000_000);

  const cargo = groups[2];
  expect(cargo.kind).toBe("process");
  expect(cargo.process_count).toBe(1);
});

test("search matches either the app name (keeping all children) or specific child processes", () => {
  const processes: ProcessItem[] = [
    makeProc({
      pid: 10,
      name: "Google Chrome",
      exe_path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      memory_bytes: 200,
    }),
    makeProc({
      pid: 11,
      parent_pid: 10,
      name: "Google Chrome Helper (GPU)",
      exe_path:
        "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU)",
      memory_bytes: 300,
    }),
    makeProc({
      pid: 20,
      name: "node",
      exe_path: "/opt/homebrew/bin/node",
      cmd: "node server.js",
      memory_bytes: 150,
    }),
  ];

  const byAppName = groupProcessesByApp(processes, {
    scope: "all",
    query: "chrome",
    sortBy: "memory",
    sortAsc: false,
  });
  expect(byAppName).toHaveLength(1);
  expect(byAppName[0].process_count).toBe(2);
  expect(byAppName[0].memory_bytes).toBe(500);

  const byChildOnly = groupProcessesByApp(processes, {
    scope: "all",
    query: "gpu",
    sortBy: "memory",
    sortAsc: false,
  });
  expect(byChildOnly).toHaveLength(1);
  expect(byChildOnly[0].name).toBe("Google Chrome");
  expect(byChildOnly[0].process_count).toBe(1);
  expect(byChildOnly[0].processes[0].pid).toBe(11);
  expect(byChildOnly[0].memory_bytes).toBe(300);
});

test("merges multiple standalone processes sharing the same executable path and tracks protection flags", () => {
  const processes: ProcessItem[] = [
    makeProc({
      pid: 50,
      name: "node",
      exe_path: "/opt/homebrew/bin/node",
      cpu_usage: 4,
      memory_bytes: 100,
    }),
    makeProc({
      pid: 51,
      name: "node",
      exe_path: "/opt/homebrew/bin/node",
      cpu_usage: 6,
      memory_bytes: 200,
    }),
    makeProc({
      pid: 1,
      name: "launchd",
      exe_path: "/sbin/launchd",
      is_system: true,
      is_protected: true,
      memory_bytes: 50,
    }),
  ];

  const allGroups = groupProcessesByApp(processes, {
    scope: "all",
    query: "",
    sortBy: "memory",
    sortAsc: false,
  });
  expect(allGroups).toHaveLength(2);
  expect(allGroups[0].name).toBe("node");
  expect(allGroups[0].process_count).toBe(2);
  expect(allGroups[0].all_protected).toBe(false);
  expect(allGroups[1].all_protected).toBe(true);

  const userGroups = groupProcessesByApp(processes, {
    scope: "user",
    query: "",
    sortBy: "memory",
    sortAsc: false,
  });
  expect(userGroups.map((g) => g.name)).toEqual(["node"]);
});
