import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { ChevronDown } from "lucide-react";
import { TrayDisplayConfig } from "../types";

export const SettingsView: React.FC = () => {
  const [config, setConfig] = useState<TrayDisplayConfig>({
    mode: "icon_only",
    close_to_tray: true,
  });

  useEffect(() => {
    const syncConfig = async () => {
      try {
        const cfg = await invoke<TrayDisplayConfig>("get_tray_config");
        setConfig(cfg);
      } catch {
        // ignore
      }
    };

    syncConfig().finally(() => {
      requestAnimationFrame(() => {
        invoke("reveal_settings_window").catch(() => {});
      });
    });

    const unlisten = listen("settings://refresh", () => {
      syncConfig();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w")) {
        e.preventDefault();
        getCurrentWebviewWindow().hide().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlisten.then((u) => u());
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const updateConfig = async (patch: Partial<TrayDisplayConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    try {
      await invoke("set_tray_config", { config: next });
    } catch {
      // ignore
    }
  };

  return (
    <div className="h-screen w-screen bg-[var(--mac-canvas)] text-[var(--mac-text)] p-5 flex flex-col justify-between select-none">
      <div className="space-y-4">
        <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Row 1: Top Menu Bar Mode */}
          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">顶部菜单栏显示</div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                选择在 macOS 屏幕顶部状态栏显示的图标样式
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.mode}
                onChange={(e) => updateConfig({ mode: e.target.value })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="icon_only">仅图标（下拉列表）</option>
                <option value="net">图标 + 实时网速</option>
                <option value="cpu">图标 + CPU 占用</option>
                <option value="mem">图标 + 内存占用</option>
                <option value="gpu">图标 + GPU 占用</option>
                <option value="temp">图标 + 芯片温度</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          {/* Row 2: Close window behavior */}
          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">关闭主窗口时</div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                点击左上角红色关闭按钮时的行为
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.close_to_tray ? "tray" : "quit"}
                onChange={(e) => updateConfig({ close_to_tray: e.target.value === "tray" })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="tray">退居菜单栏常驻</option>
                <option value="quit">直接退出应用</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>
        </div>
      </div>

      <div className="text-center text-[11px] text-[var(--mac-text-tertiary)]">
        MyMacPulse v0.1.0 · 自动跟随 macOS 系统外观
      </div>
    </div>
  );
};
