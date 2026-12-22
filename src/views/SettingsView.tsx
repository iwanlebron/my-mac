import { useI18n } from "../i18n";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { ChevronDown } from "lucide-react";
import { TrayDisplayConfig } from "../types";

export const SettingsView: React.FC = () => {
  const { t } = useI18n();
  const [config, setConfig] = useState<TrayDisplayConfig>({
    language: "system",
    mode: "icon_only",
    close_to_tray: true,
  });
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);

  useEffect(() => {
    const syncConfig = async () => {
      try {
        const [cfg, auto] = await Promise.all([
          invoke<TrayDisplayConfig>("get_tray_config"),
          invoke<boolean>("get_autostart_enabled"),
        ]);
        setConfig(cfg);
        setAutostart(auto);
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

  const [saveFailed, setSaveFailed] = useState(false);

  const updateConfig = async (patch: Partial<TrayDisplayConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    setSaveFailed(false);
    try {
      await invoke("set_tray_config", { config: next });
    } catch {
      setConfig(config);
      setSaveFailed(true);
    }
  };

  const toggleAutostart = async () => {
    if (autostartBusy) return;
    const next = !autostart;
    setAutostart(next);
    setAutostartBusy(true);
    setSaveFailed(false);
    try {
      const actual = await invoke<boolean>("set_autostart_enabled", { enabled: next });
      setAutostart(actual);
    } catch {
      setAutostart(!next);
      setSaveFailed(true);
    } finally {
      setAutostartBusy(false);
    }
  };

  return (
    <div className="h-screen w-screen bg-[var(--mac-canvas)] text-[var(--mac-text)] p-5 flex flex-col justify-between select-none">
      <div className="space-y-4">
        <div className="mac-card divide-y divide-[var(--mac-divider)] overflow-hidden">
          <label className="flex items-center justify-between gap-4 px-4 py-3.5">
            <span className="text-[13px] font-medium">{t("语言")}</span>
            <span className="relative shrink-0 w-44">
              <select
                value={config.language}
                onChange={(e) => updateConfig({ language: e.target.value as TrayDisplayConfig["language"] })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="system">{t("跟随系统")}</option>
                <option value="zh-CN" lang="zh-CN">简体中文</option>
                <option value="en" lang="en">English</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </span>
          </label>

          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">{t("顶部菜单栏显示")}</div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("选择在 macOS 屏幕顶部状态栏显示的图标样式")}
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.mode}
                onChange={(e) => updateConfig({ mode: e.target.value })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="icon_only">{t("仅图标（下拉列表）")}</option>
                <option value="net">{t("图标 + 实时网速")}</option>
                <option value="cpu">{t("图标 + CPU 占用")}</option>
                <option value="mem">{t("图标 + 内存占用")}</option>
                <option value="gpu">{t("图标 + GPU 占用")}</option>
                <option value="temp">{t("图标 + 芯片温度")}</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">{t("关闭主窗口时")}</div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("点击左上角红色关闭按钮时的行为")}
              </div>
            </div>
            <div className="relative shrink-0 w-44">
              <select
                value={config.close_to_tray ? "tray" : "quit"}
                onChange={(e) => updateConfig({ close_to_tray: e.target.value === "tray" })}
                className="mac-input w-full appearance-none px-2.5 py-1.5 pr-7 text-[12px] cursor-pointer"
              >
                <option value="tray">{t("退居菜单栏常驻")}</option>
                <option value="quit">{t("直接退出应用")}</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--mac-text)]">{t("开机自动启动")}</div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t("登录 macOS 时静默常驻顶部菜单栏")}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autostart}
              disabled={autostartBusy}
              onClick={toggleAutostart}
              className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                autostart ? "bg-[var(--mac-accent)]" : "bg-[var(--mac-track)]"
              }`}
            >
              <span
                className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-150 ${
                  autostart ? "translate-x-[18px]" : "translate-x-[2px]"
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      <div className="text-center text-[11px] text-[var(--mac-text-tertiary)]">
        {saveFailed ? t("无法保存设置") : t("MyMacPulse v1.0.3 · 自动跟随 macOS 系统外观")}
      </div>
    </div>
  );
};
