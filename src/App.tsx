import { useI18n } from "./i18n";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  Bot,
  Box,
  Braces,
  ClipboardList,
  Code2,
  Cpu,
  Gauge,
  Headphones,
  Monitor,
  Package,
  Settings,
  Smartphone,
} from "lucide-react";
import { AirPodsSnapshot, DisplaySnapshot, IphoneSnapshot, SystemSnapshot } from "./types";
import { HardwareView } from "./views/HardwareView";
import { NetworkView } from "./views/NetworkView";
import { HomebrewView } from "./views/HomebrewView";
import { DockerView } from "./views/DockerView";
import { GoVersionsView } from "./views/GoVersionsView";
import { AiUsageView } from "./views/AiUsageView";
import { LocalAiView } from "./views/LocalAiView";
import { IphoneView } from "./views/IphoneView";
import { AirPodsView } from "./views/AirPodsView";
import { DisplayView } from "./views/DisplayView";
import { ClipboardView } from "./views/ClipboardView";
import { ConverterTab, ConverterView } from "./views/ConverterView";
import { SettingsView } from "./views/SettingsView";
import { PopoverView } from "./views/PopoverView";

type TabId = "hardware" | "network" | "homebrew" | "docker" | "go" | "ai" | "local_ai" | "iphone" | "airpods" | "display" | "clipboard" | "converter";

// Only monitoring tabs subscribe to live samples. Rust retains the last 60 while away.
function MonitorView({
  tab,
}: {
  tab: "hardware" | "network";
}) {
  const [history, setHistory] = useState<SystemSnapshot[]>([]);

  useEffect(() => {
    let active = true;
    const unlisten = listen<SystemSnapshot>("metrics://tick", ({ payload }) => {
      if (!active) return;
      setHistory((prev) => prev.at(-1)?.timestamp_ms === payload.timestamp_ms
        ? prev : [...prev.slice(-59), payload]);
    });
    unlisten.then(async () => {
      if (!active) return;
      const samples = await invoke<SystemSnapshot[]>("get_metrics_history");
      if (!active || !samples.length) return;
      // Preserve ticks that arrived while the history was in transit.
      const latest = samples[samples.length - 1].timestamp_ms;
      setHistory((prev) => [...samples, ...prev.filter((s) => s.timestamp_ms > latest)].slice(-60));
    }).catch(() => {});

    return () => {
      active = false;
      unlisten.then((off) => off()).catch(() => {});
    };
  }, []);

  return tab === "hardware" ? (
    <HardwareView history={history} />
  ) : (
    <NetworkView history={history} />
  );
}

const MainLayout: React.FC = () => {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<TabId>("hardware");
  const [iphoneSnapshot, setIphoneSnapshot] = useState<IphoneSnapshot | null>(null);
  const [iphoneRefreshing, setIphoneRefreshing] = useState(false);
  const [airpodsSnapshot, setAirpodsSnapshot] = useState<AirPodsSnapshot | null>(null);
  const [airpodsRefreshing, setAirpodsRefreshing] = useState(false);
  const [displaySnapshot, setDisplaySnapshot] = useState<DisplaySnapshot | null>(null);
  const [displayRefreshing, setDisplayRefreshing] = useState(false);
  const [converterPayload, setConverterPayload] = useState<{
    mode: ConverterTab;
    content: string;
    nonce: number;
  } | null>(null);

  const refreshIphone = async () => {
    setIphoneRefreshing(true);
    try {
      const snap = await invoke<IphoneSnapshot>("get_iphone_status", { force: true });
      setIphoneSnapshot(snap);
    } catch {
      // ignore
    } finally {
      setIphoneRefreshing(false);
    }
  };

  const refreshAirpods = async () => {
    setAirpodsRefreshing(true);
    try {
      const snap = await invoke<AirPodsSnapshot>("get_airpods_status", { force: true });
      setAirpodsSnapshot(snap);
    } catch {
      // ignore
    } finally {
      setAirpodsRefreshing(false);
    }
  };

  const refreshDisplay = async () => {
    setDisplayRefreshing(true);
    try {
      const snap = await invoke<DisplaySnapshot>("get_display_status", { force: true });
      setDisplaySnapshot(snap);
    } catch {
      // ignore
    } finally {
      setDisplayRefreshing(false);
    }
  };

  useEffect(() => {
    document.documentElement.removeAttribute("data-theme");
    invoke("set_window_theme", { theme: "system" }).catch(() => {});

    invoke<IphoneSnapshot>("get_iphone_status", { force: false })
      .then((snap) => setIphoneSnapshot(snap))
      .catch(() => {});

    invoke<AirPodsSnapshot>("get_airpods_status", { force: false })
      .then((snap) => setAirpodsSnapshot(snap))
      .catch(() => {});

    invoke<DisplaySnapshot>("get_display_status", { force: false })
      .then((snap) => setDisplaySnapshot(snap))
      .catch(() => {});

    const unlistenNav = listen<string>("app://navigate", (ev) => {
      const target = ev.payload as TabId;
      if (["hardware", "network", "homebrew", "docker", "go", "ai", "local_ai", "iphone", "airpods", "display", "clipboard", "converter"].includes(target)) {
        setActiveTab(target);
      }
    });

    const unlistenIphone = listen<IphoneSnapshot>("iphone://status", (ev) => {
      setIphoneSnapshot(ev.payload);
    });

    const unlistenAirpods = listen<AirPodsSnapshot>("airpods://status", (ev) => {
      setAirpodsSnapshot(ev.payload);
    });

    const unlistenDisplay = listen<DisplaySnapshot>("display://status", (ev) => {
      setDisplaySnapshot(ev.payload);
    });

    return () => {
      unlistenNav.then((off) => off()).catch(() => {});
      unlistenIphone.then((off) => off()).catch(() => {});
      unlistenAirpods.then((off) => off()).catch(() => {});
      unlistenDisplay.then((off) => off()).catch(() => {});
    };
  }, []);

  const iphoneConnected = Boolean(iphoneSnapshot?.connected && iphoneSnapshot.devices.length > 0);
  const primaryIphone = iphoneSnapshot?.devices[0];
  const airpodsConnected = Boolean(airpodsSnapshot?.connected);
  const displayConnected = Boolean(displaySnapshot?.connected && displaySnapshot.externals.length > 0);

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: TabId;
      label: string;
      icon: React.ReactNode;
      iconColor: string;
    }>;
  }> = [
    {
      title: t("系统监控"),
      items: [
        {
          id: "hardware",
          label: t("硬件概览"),
          icon: <Activity className="w-4 h-4" />,
          iconColor: "text-[var(--mac-green-bar)]",
        },
        {
          id: "network",
          label: t("网络监控"),
          icon: <Gauge className="w-4 h-4" />,
          iconColor: "text-[var(--mac-accent)]",
        },
      ],
    },
    {
      title: t("已连接设备"),
      items: [
        {
          id: "iphone" as TabId,
          label: "iPhone",
          icon: <Smartphone className="w-4 h-4" />,
          iconColor: iphoneConnected
            ? primaryIphone?.is_charging
              ? "text-[var(--mac-green-bar)]"
              : "text-[var(--mac-accent)]"
            : "text-[var(--mac-text-tertiary)]",
        },
        {
          id: "airpods" as TabId,
          label: "AirPods",
          icon: <Headphones className="w-4 h-4" />,
          iconColor: airpodsConnected
            ? "text-[var(--mac-accent)]"
            : "text-[var(--mac-text-tertiary)]",
        },
        {
          id: "display" as TabId,
          label: "Displays",
          icon: <Monitor className="w-4 h-4" />,
          iconColor: displayConnected
            ? "text-[var(--mac-accent)]"
            : "text-[var(--mac-text-tertiary)]",
        },
      ],
    },
    {
      title: t("开发工具"),
      items: [
        {
          id: "homebrew",
          label: "Homebrew",
          icon: <Package className="w-4 h-4" />,
          iconColor: "text-[var(--mac-orange-bar)]",
        },
        {
          id: "docker",
          label: "Docker",
          icon: <Box className="w-4 h-4" />,
          iconColor: "text-[var(--mac-teal-bar)]",
        },
        {
          id: "go",
          label: "Go",
          icon: <Code2 className="w-4 h-4" />,
          iconColor: "text-[var(--mac-accent)]",
        },
      ],
    },
    {
      title: t("AI 工具"),
      items: [
        {
          id: "ai",
          label: t("配额用量"),
          icon: <Bot className="w-4 h-4" />,
          iconColor: "text-[var(--mac-purple-bar)]",
        },
        {
          id: "local_ai",
          label: t("本地模型"),
          icon: <Cpu className="w-4 h-4" />,
          iconColor: "text-[var(--mac-accent)]",
        },
      ],
    },
    {
      title: t("系统效率"),
      items: [
        {
          id: "clipboard",
          label: t("剪贴板历史"),
          icon: <ClipboardList className="w-4 h-4" />,
          iconColor: "text-[var(--mac-orange-bar)]",
        },
        {
          id: "converter",
          label: t("编码转换"),
          icon: <Braces className="w-4 h-4" />,
          iconColor: "text-[var(--mac-teal-bar)]",
        },
      ],
    },
  ];

  const allItems = navGroups.flatMap((g) => g.items);

  return (
    <div className="flex h-screen w-screen bg-transparent overflow-hidden">
      {/* Native macOS Translucent Vibrancy Sidebar */}
      <aside
        className="w-56 shrink-0 border-r border-[var(--mac-border)] flex flex-col justify-between"
        style={{ background: "var(--mac-sidebar-tint)" }}
      >
        <div>
          {/* Traffic lights clearance drag region */}
          <div data-tauri-drag-region className="h-12 flex items-center justify-end px-3.5">
            <span className="text-[11px] font-semibold tracking-tight text-[var(--mac-text-tertiary)] pointer-events-none">
              MyMacPulse
            </span>
          </div>

          <nav className="px-2.5 space-y-4">
            {navGroups.map((group) => (
              <div key={group.title} className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-semibold text-[var(--mac-text-tertiary)]">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActiveTab(item.id)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium transition cursor-pointer ${
                        active
                          ? "bg-[var(--mac-accent)] text-white shadow-xs"
                          : "text-[var(--mac-text)] hover:bg-[var(--mac-hover)]"
                      }`}
                    >
                      <span className={active ? "text-white" : item.iconColor}>{item.icon}</span>
                      <span className="truncate flex-1 text-left">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        {/* Minimal macOS Settings entry */}
        <div className="p-2.5 border-t border-[var(--mac-border)]">
          <button
            onClick={() => invoke("open_settings_window")}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer"
          >
            <Settings className="w-4 h-4" />
            <span>{t("设置")}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <main className="flex-1 flex flex-col min-w-0 bg-[var(--mac-canvas)]">
        {/* macOS Unified Titlebar / Toolbar */}
        <header
          data-tauri-drag-region
          className="h-12 shrink-0 flex items-center justify-between px-6 border-b border-[var(--mac-border)] backdrop-blur-xl"
          style={{ background: "var(--mac-toolbar)" }}
        >
          <h1 className="text-[15px] font-semibold tracking-tight text-[var(--mac-text)] pointer-events-none">
            {allItems.find((i) => i.id === activeTab)?.label}
          </h1>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {(activeTab === "hardware" || activeTab === "network") && (
            <MonitorView tab={activeTab} />
          )}
          {activeTab === "homebrew" && <HomebrewView />}
          {activeTab === "docker" && <DockerView />}
          {activeTab === "go" && <GoVersionsView />}
          {activeTab === "ai" && <AiUsageView />}
          {activeTab === "local_ai" && <LocalAiView />}
          {activeTab === "iphone" && (
            <IphoneView
              snapshot={iphoneSnapshot}
              onRefresh={refreshIphone}
              refreshing={iphoneRefreshing}
            />
          )}
          {activeTab === "airpods" && (
            <AirPodsView
              snapshot={airpodsSnapshot}
              onRefresh={refreshAirpods}
              refreshing={airpodsRefreshing}
            />
          )}
          {activeTab === "display" && (
            <DisplayView
              snapshot={displaySnapshot}
              onRefresh={refreshDisplay}
              onUpdateSnapshot={setDisplaySnapshot}
              refreshing={displayRefreshing}
            />
          )}
          {activeTab === "clipboard" && (
            <ClipboardView
              onSendToConverter={(mode, content) => {
                setConverterPayload({ mode, content, nonce: Date.now() });
                setActiveTab("converter");
              }}
            />
          )}
          {activeTab === "converter" && <ConverterView initialPayload={converterPayload} />}
        </div>
      </main>
    </div>
  );
};

export default function App() {
  const windowType =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("window")
      : null;

  if (windowType === "settings") return <SettingsView />;
  if (windowType === "popover") return <PopoverView />;
  return <MainLayout />;
}
