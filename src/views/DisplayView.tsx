import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Contrast,
  Laptop,
  Link2,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Sun,
  Volume2,
} from "lucide-react";
import { useI18n } from "../i18n";
import { DisplaySnapshot, ExternalDisplay } from "../types";

interface DisplayViewProps {
  snapshot: DisplaySnapshot | null;
  onRefresh: () => Promise<void>;
  onUpdateSnapshot: (snap: DisplaySnapshot) => void;
  refreshing: boolean;
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value?: string | number | null;
  mono?: boolean;
}) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex items-center justify-between gap-4 py-2 border-b border-[var(--mac-divider)] last:border-b-0">
      <span className="text-[12px] text-[var(--mac-text-secondary)] shrink-0">{label}</span>
      <span
        className={`text-[12px] font-medium text-[var(--mac-text)] text-right truncate select-text ${
          mono ? "font-mono text-[11px]" : "tabular-nums"
        }`}
        title={String(value)}
      >
        {value}
      </span>
    </div>
  );
}

const PRESETS = [
  {
    id: "mac_match",
    title: "Mac 显示风格",
    subtitle: "Display P3 · 6500K 观感贴近 Mac",
  },
  {
    id: "mac_truetone",
    title: "Mac 原彩暖白",
    subtitle: "Display P3 · 模拟 True Tone 温润色调",
  },
  {
    id: "srgb_accurate",
    title: "sRGB 精准",
    subtitle: "标准 sRGB · 均衡白平衡",
  },
  {
    id: "night_care",
    title: "夜间护眼",
    subtitle: "低蓝光暖色 · 减少夜间刺眼",
  },
  {
    id: "factory",
    title: "还原默认",
    subtitle: "恢复出厂 ICC 与初始硬件参数",
  },
] as const;

function localizeProfileName(
  name: string,
  t: ReturnType<typeof useI18n>["t"]
): string {
  if (name === "显示器出厂默认") return t("显示器出厂默认");
  if (name === "Display P3 (Apple 广色域)") return t("Display P3 (Apple 广色域)");
  return name;
}

export const DisplayView: React.FC<DisplayViewProps> = ({
  snapshot,
  onRefresh,
  onUpdateSnapshot,
  refreshing,
}) => {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busyPreset, setBusyPreset] = useState<string | null>(null);
  const [busyProfile, setBusyProfile] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Debounce timers per DDC control so rapid dragging doesn't flood I2C bus
  const ddcTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const gammaTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const builtinBrightnessTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      Object.values(ddcTimers.current).forEach(clearTimeout);
      if (gammaTimer.current) clearTimeout(gammaTimer.current);
      if (builtinBrightnessTimer.current) clearTimeout(builtinBrightnessTimer.current);
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="flex flex-col h-full items-center justify-center gap-3 text-center">
        <RefreshCw className="w-5 h-5 animate-spin text-[var(--mac-text-tertiary)]" />
        <div className="text-[13px] text-[var(--mac-text-secondary)]">
          {t("正在检测外接显示器…")}
        </div>
      </div>
    );
  }

  const externals = snapshot.externals;
  const active: ExternalDisplay | undefined =
    externals.find((d) => d.display_id === selectedId) ?? externals[0];

  if (!active) {
    return (
      <div className="flex h-full items-center justify-center px-4">
        <div className="mac-card p-8 max-w-md w-full text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--mac-grouped)] flex items-center justify-center text-[var(--mac-text-tertiary)]">
            <Monitor className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--mac-text)]">
              {t("未连接外接显示器")}
            </h2>
            <p className="text-[12.5px] leading-relaxed text-[var(--mac-text-secondary)]">
              {t("连接外接显示器后，这里会自动显示硬件亮度、色彩描述文件与 Mac 风格匹配控制。")}
            </p>
          </div>
          <button
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium bg-[var(--mac-accent)] text-white hover:opacity-90 transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{t("重新检测")}</span>
          </button>
        </div>
      </div>
    );
  }

  const patchLocalExternal = (updater: (d: ExternalDisplay) => ExternalDisplay) => {
    onUpdateSnapshot({
      ...snapshot,
      externals: snapshot.externals.map((d) =>
        d.display_id === active.display_id ? updater(d) : d
      ),
    });
  };

  const handleDdcChange = (
    control: "brightness" | "contrast" | "volume" | "red_gain" | "green_gain" | "blue_gain",
    value: number
  ) => {
    setErrorMsg(null);
    patchLocalExternal((d) => ({
      ...d,
      [control]: value,
      active_preset:
        control === "red_gain" || control === "green_gain" || control === "blue_gain"
          ? "custom"
          : d.active_preset,
    }));

    const key = `${active.display_id}:${control}`;
    if (ddcTimers.current[key]) clearTimeout(ddcTimers.current[key]);
    ddcTimers.current[key] = setTimeout(() => {
      invoke<DisplaySnapshot>("set_display_ddc", {
        displayId: active.display_id,
        control,
        value,
      })
        .then((next) => onUpdateSnapshot(next))
        .catch((err) => setErrorMsg(String(err)));
    }, 60);
  };

  const handleProfileChange = async (profileId: string) => {
    setBusyProfile(true);
    setErrorMsg(null);
    try {
      const next = await invoke<DisplaySnapshot>("set_display_profile", {
        displayId: active.display_id,
        profileId,
      });
      onUpdateSnapshot(next);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyProfile(false);
    }
  };

  const handleGammaChange = (nextGamma: {
    warmth: number;
    gamma: number;
    software_brightness: number;
  }) => {
    setErrorMsg(null);
    patchLocalExternal((d) => ({
      ...d,
      gamma_adjust: nextGamma,
      active_preset: "custom",
    }));

    if (gammaTimer.current) clearTimeout(gammaTimer.current);
    gammaTimer.current = setTimeout(() => {
      invoke<DisplaySnapshot>("set_display_gamma", {
        displayId: active.display_id,
        warmth: nextGamma.warmth,
        gamma: nextGamma.gamma,
        softwareBrightness: nextGamma.software_brightness,
      })
        .then((next) => onUpdateSnapshot(next))
        .catch((err) => setErrorMsg(String(err)));
    }, 40);
  };

  const handlePresetApply = async (presetId: string) => {
    setBusyPreset(presetId);
    setErrorMsg(null);
    try {
      const next = await invoke<DisplaySnapshot>("apply_display_preset", {
        displayId: active.display_id,
        preset: presetId,
      });
      onUpdateSnapshot(next);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyPreset(null);
    }
  };

  const handleBuiltinBrightnessChange = (percent: number) => {
    setErrorMsg(null);
    onUpdateSnapshot({
      ...snapshot,
      builtin: snapshot.builtin
        ? { ...snapshot.builtin, brightness_percent: percent }
        : null,
      externals: snapshot.externals.map((d) => {
        if (!d.sync_with_builtin || !d.ddc_supported) return d;
        const targetPct = Math.max(0, Math.min(100, percent + d.sync_offset));
        return {
          ...d,
          brightness: Math.round((d.brightness_max * targetPct) / 100),
        };
      }),
    });

    if (builtinBrightnessTimer.current) clearTimeout(builtinBrightnessTimer.current);
    builtinBrightnessTimer.current = setTimeout(() => {
      invoke<DisplaySnapshot>("set_builtin_display_brightness", { percent })
        .then((next) => onUpdateSnapshot(next))
        .catch((err) => setErrorMsg(String(err)));
    }, 35);
  };

  const handleSyncChange = async (enabled: boolean, offset: number) => {
    setErrorMsg(null);
    patchLocalExternal((d) => ({
      ...d,
      sync_with_builtin: enabled,
      sync_offset: offset,
    }));
    try {
      const next = await invoke<DisplaySnapshot>("set_display_sync", {
        displayId: active.display_id,
        enabled,
        offset,
      });
      onUpdateSnapshot(next);
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const brightnessPct =
    active.brightness !== null && active.brightness_max > 0
      ? Math.round((active.brightness / active.brightness_max) * 100)
      : null;

  const contrastPct =
    active.contrast !== null && active.contrast_max > 0
      ? Math.round((active.contrast / active.contrast_max) * 100)
      : null;

  const volumePct =
    active.volume !== null && active.volume_max > 0
      ? Math.round((active.volume / active.volume_max) * 100)
      : null;

  return (
    <div className="space-y-5 max-w-4xl mx-auto pb-4">
      {/* Multi-monitor selector */}
      {externals.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          {externals.map((d) => {
            const selected = d.display_id === active.display_id;
            return (
              <button
                key={d.display_id}
                onClick={() => setSelectedId(d.display_id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition cursor-pointer ${
                  selected
                    ? "bg-[var(--mac-accent)] text-white"
                    : "mac-card text-[var(--mac-text)] hover:bg-[var(--mac-hover)]"
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>{d.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Hero Card */}
      <div className="mac-card p-5 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-14 h-14 rounded-2xl bg-[var(--mac-accent)]/12 text-[var(--mac-accent)] flex items-center justify-center shrink-0">
            <Monitor className="w-7 h-7" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[18px] font-semibold tracking-tight text-[var(--mac-text)] truncate">
                {active.name}
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  active.ddc_supported
                    ? "bg-[var(--mac-green-bar)]/15 text-[var(--mac-green-bar)]"
                    : "bg-[var(--mac-orange-bar)]/15 text-[var(--mac-orange-bar)]"
                }`}
              >
                <span>{active.ddc_supported ? t("DDC/CI 硬件控制") : t("仅软件色彩调节")}</span>
              </span>
              {active.is_hidpi && (
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--mac-accent-soft)] text-[var(--mac-accent)]">
                  HiDPI
                </span>
              )}
            </div>
            <div className="text-[12px] text-[var(--mac-text-secondary)] flex items-center gap-3 flex-wrap tabular-nums">
              <span>
                {active.width} × {active.height}
                {active.is_hidpi && ` (${active.pixel_width} × ${active.pixel_height})`}
              </span>
              {active.refresh_rate !== null && <span>{active.refresh_rate} Hz</span>}
              <span className="truncate">{localizeProfileName(active.active_profile_name, t)}</span>
              <span className="text-[var(--mac-text-tertiary)]">
                {t("更新于")} {formatTime(snapshot.updated_at_ms)}
              </span>
            </div>
          </div>
        </div>

        <button
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)] transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          <span>{t("刷新")}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-xl px-4 py-2.5 text-[12px] bg-[var(--mac-red-bar)]/12 text-[var(--mac-red-bar)] border border-[var(--mac-red-bar)]/25">
          {errorMsg}
        </div>
      )}

      {/* Mac Style Presets */}
      <div className="mac-card p-5 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--mac-accent)]" />
            <span className="text-[13px] font-semibold text-[var(--mac-text)]">
              {t("显示效果预设（匹配 Mac 屏幕）")}
            </span>
          </div>
          <span className="text-[11px] text-[var(--mac-text-tertiary)]">
            {t("联合调整 ICC 描述文件、硬件 RGB 与色温")}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {PRESETS.map((preset) => {
            const isSelected = active.active_preset === preset.id;
            const isBusy = busyPreset === preset.id;
            return (
              <button
                key={preset.id}
                onClick={() => handlePresetApply(preset.id)}
                disabled={busyPreset !== null}
                className={`p-3 rounded-xl text-left transition cursor-pointer border space-y-1 ${
                  isSelected
                    ? "bg-[var(--mac-accent)]/12 border-[var(--mac-accent)]/50"
                    : "bg-[var(--mac-grouped)]/60 border-[var(--mac-border)] hover:bg-[var(--mac-hover)]"
                } disabled:opacity-60`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[12.5px] font-semibold text-[var(--mac-text)]">
                    {t(preset.title)}
                  </span>
                  {isBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--mac-accent)] shrink-0" />
                  ) : isSelected ? (
                    <Check className="w-3.5 h-3.5 text-[var(--mac-accent)] shrink-0" />
                  ) : null}
                </div>
                <div className="text-[11px] leading-snug text-[var(--mac-text-secondary)]">
                  {t(preset.subtitle)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Hardware Brightness, Contrast, Volume & Mac Sync */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="mac-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Sun className="w-4 h-4 text-[var(--mac-orange-bar)]" />
            <span className="text-[13px] font-semibold text-[var(--mac-text)]">
              {t("硬件亮度与显示控制")}
            </span>
          </div>

          {active.ddc_supported ? (
            <div className="space-y-4">
              {active.brightness !== null && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                      <Sun className="w-3.5 h-3.5" />
                      {t("硬件亮度")}
                    </span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {brightnessPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={active.brightness_max}
                    value={active.brightness}
                    onChange={(e) => handleDdcChange("brightness", Number(e.target.value))}
                    className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                  />
                </div>
              )}

              {active.contrast !== null && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                      <Contrast className="w-3.5 h-3.5" />
                      {t("硬件对比度")}
                    </span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {contrastPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={active.contrast_max}
                    value={active.contrast}
                    onChange={(e) => handleDdcChange("contrast", Number(e.target.value))}
                    className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                  />
                </div>
              )}

              {active.volume !== null && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                      <Volume2 className="w-3.5 h-3.5" />
                      {t("显示器音量")}
                    </span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {volumePct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={active.volume_max}
                    value={active.volume}
                    onChange={(e) => handleDdcChange("volume", Number(e.target.value))}
                    className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="text-[12px] text-[var(--mac-text-secondary)] leading-relaxed">
              {t("当前接口或显示器未响应 DDC/CI 硬件指令，可使用右侧的色彩描述文件与软件亮度/色温进行调节。")}
            </div>
          )}

          {/* Built-in MacBook Display Brightness & Sync */}
          {snapshot.builtin && (
            <div className="pt-3 border-t border-[var(--mac-divider)] space-y-3">
              {snapshot.builtin.brightness_percent !== null && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                      <Laptop className="w-3.5 h-3.5" />
                      {t("Mac 内置屏亮度")}
                    </span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {snapshot.builtin.brightness_percent}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={snapshot.builtin.brightness_percent}
                    onChange={(e) => handleBuiltinBrightnessChange(Number(e.target.value))}
                    className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                  />
                </div>
              )}

              {active.ddc_supported && (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--mac-text)]">
                        <Link2 className="w-3.5 h-3.5 text-[var(--mac-accent)]" />
                        <span>{t("跟随 Mac 屏幕亮度同步")}</span>
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                        {t("键盘或滑块调节 Mac 亮度时自动同步外接屏")}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={active.sync_with_builtin}
                      onClick={() => handleSyncChange(!active.sync_with_builtin, active.sync_offset)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition cursor-pointer ${
                        active.sync_with_builtin ? "bg-[var(--mac-accent)]" : "bg-[var(--mac-track)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          active.sync_with_builtin ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>

                  {active.sync_with_builtin && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[var(--mac-text-secondary)]">{t("同步亮度偏移")}</span>
                        <span className="font-medium tabular-nums text-[var(--mac-text)]">
                          {active.sync_offset > 0 ? `+${active.sync_offset}%` : `${active.sync_offset}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-50}
                        max={50}
                        value={active.sync_offset}
                        onChange={(e) => handleSyncChange(true, Number(e.target.value))}
                        className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* ColorSync ICC Profile + Hardware RGB Gains */}
        <div className="mac-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-[var(--mac-purple-bar)]" />
            <span className="text-[13px] font-semibold text-[var(--mac-text)]">
              {t("色彩描述文件与硬件白平衡")}
            </span>
          </div>

          {/* ColorSync Profile Selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--mac-text-secondary)]">{t("ColorSync 色彩配置")}</span>
              {busyProfile && (
                <RefreshCw className="w-3 h-3 animate-spin text-[var(--mac-accent)]" />
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {active.available_profiles.map((prof) => {
                const selected = active.active_profile_id === prof.id;
                return (
                  <button
                    key={prof.id}
                    onClick={() => handleProfileChange(prof.id)}
                    disabled={busyProfile}
                    className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition cursor-pointer border ${
                      selected
                        ? "bg-[var(--mac-accent)] text-white border-transparent"
                        : "bg-[var(--mac-grouped)]/70 text-[var(--mac-text)] border-[var(--mac-border)] hover:bg-[var(--mac-hover)]"
                    }`}
                  >
                    {localizeProfileName(prof.name, t)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hardware RGB Gain Sliders */}
          {active.ddc_supported &&
            (active.red_gain !== null || active.green_gain !== null || active.blue_gain !== null) && (
              <div className="pt-3 border-t border-[var(--mac-divider)] space-y-3">
                <div className="text-[12px] font-medium text-[var(--mac-text-secondary)]">
                  {t("硬件 RGB 增益（白平衡）")}
                </div>
                {active.red_gain !== null && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[var(--mac-red-bar)] font-medium">{t("红色 (R)")}</span>
                      <span className="tabular-nums text-[var(--mac-text)]">
                        {active.red_gain} / {active.gain_max}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={active.gain_max}
                      value={active.red_gain}
                      onChange={(e) => handleDdcChange("red_gain", Number(e.target.value))}
                      className="w-full h-1.5 accent-[#ff453a] cursor-pointer"
                    />
                  </div>
                )}
                {active.green_gain !== null && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[var(--mac-green-bar)] font-medium">{t("绿色 (G)")}</span>
                      <span className="tabular-nums text-[var(--mac-text)]">
                        {active.green_gain} / {active.gain_max}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={active.gain_max}
                      value={active.green_gain}
                      onChange={(e) => handleDdcChange("green_gain", Number(e.target.value))}
                      className="w-full h-1.5 accent-[#30d158] cursor-pointer"
                    />
                  </div>
                )}
                {active.blue_gain !== null && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[var(--mac-accent)] font-medium">{t("蓝色 (B)")}</span>
                      <span className="tabular-nums text-[var(--mac-text)]">
                        {active.blue_gain} / {active.gain_max}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={active.gain_max}
                      value={active.blue_gain}
                      onChange={(e) => handleDdcChange("blue_gain", Number(e.target.value))}
                      className="w-full h-1.5 accent-[#0a84ff] cursor-pointer"
                    />
                  </div>
                )}
              </div>
            )}
        </div>
      </div>

      {/* Software Gamma & Color Temperature Fine Tuning */}
      <div className="mac-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--mac-teal-bar)]" />
            <span className="text-[13px] font-semibold text-[var(--mac-text)]">
              {t("精细色温与 Gamma 微调")}
            </span>
          </div>
          <button
            onClick={() =>
              handleGammaChange({
                warmth: 0,
                gamma: 2.2,
                software_brightness: 100,
              })
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)] transition cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t("重置微调")}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--mac-text-secondary)]">{t("色温偏移（冷 ↔ 暖）")}</span>
              <span className="font-medium tabular-nums text-[var(--mac-text)]">
                {active.gamma_adjust.warmth > 0
                  ? `+${active.gamma_adjust.warmth}`
                  : active.gamma_adjust.warmth}
              </span>
            </div>
            <input
              type="range"
              min={-50}
              max={50}
              value={active.gamma_adjust.warmth}
              onChange={(e) =>
                handleGammaChange({
                  ...active.gamma_adjust,
                  warmth: Number(e.target.value),
                })
              }
              className="w-full h-1.5 accent-[var(--mac-orange-bar)] cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--mac-text-secondary)]">{t("Gamma 曲线")}</span>
              <span className="font-medium tabular-nums text-[var(--mac-text)]">
                {active.gamma_adjust.gamma.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={1.6}
              max={2.6}
              step={0.05}
              value={active.gamma_adjust.gamma}
              onChange={(e) =>
                handleGammaChange({
                  ...active.gamma_adjust,
                  gamma: Number(e.target.value),
                })
              }
              className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--mac-text-secondary)]">{t("软件亮度叠加")}</span>
              <span className="font-medium tabular-nums text-[var(--mac-text)]">
                {active.gamma_adjust.software_brightness}%
              </span>
            </div>
            <input
              type="range"
              min={20}
              max={100}
              value={active.gamma_adjust.software_brightness}
              onChange={(e) =>
                handleGammaChange({
                  ...active.gamma_adjust,
                  software_brightness: Number(e.target.value),
                })
              }
              className="w-full h-1.5 accent-[var(--mac-teal-bar)] cursor-pointer"
            />
          </div>
        </div>

        {/* Visual calibration reference strip */}
        <div className="pt-2 space-y-1.5">
          <div className="text-[11px] text-[var(--mac-text-tertiary)]">
            {t("参考色带（可将窗口拖到两块屏幕交界处对照调整白点与灰阶）")}
          </div>
          <div className="grid grid-cols-10 h-6 rounded-lg overflow-hidden border border-[var(--mac-border)]">
            <div style={{ background: "#ffffff" }} title="White" />
            <div style={{ background: "#e5e5e5" }} title="90%" />
            <div style={{ background: "#b3b3b3" }} title="70%" />
            <div style={{ background: "#808080" }} title="50%" />
            <div style={{ background: "#404040" }} title="25%" />
            <div style={{ background: "#141414" }} title="8%" />
            <div style={{ background: "#ff3b30" }} title="Red" />
            <div style={{ background: "#34c759" }} title="Green" />
            <div style={{ background: "#007aff" }} title="Blue" />
            <div style={{ background: "#f5cfa0" }} title="Skin" />
          </div>
        </div>
      </div>

      {/* Display Hardware Details */}
      <div className="mac-card p-5 space-y-2">
        <div className="flex items-center justify-between pb-1">
          <span className="text-[13px] font-semibold text-[var(--mac-text)]">
            {t("显示器规格信息")}
          </span>
          {snapshot.builtin && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <Laptop className="w-3.5 h-3.5" />
              <span>
                {t("本机内置屏")}: {snapshot.builtin.name} ({snapshot.builtin.width}×
                {snapshot.builtin.height}
                {snapshot.builtin.refresh_rate ? ` @ ${snapshot.builtin.refresh_rate}Hz` : ""})
              </span>
            </span>
          )}
        </div>
        <div>
          <DetailRow
            label={t("逻辑分辨率")}
            value={`${active.width} × ${active.height}`}
          />
          <DetailRow
            label={t("物理像素")}
            value={`${active.pixel_width} × ${active.pixel_height}`}
          />
          <DetailRow
            label={t("刷新率")}
            value={active.refresh_rate !== null ? `${active.refresh_rate} Hz` : null}
          />
          <DetailRow label={t("当前色彩配置")} value={localizeProfileName(active.active_profile_name, t)} />
          <DetailRow label={t("厂商 ID")} value={active.vendor_id} mono />
          <DetailRow label={t("产品 ID")} value={active.product_id} mono />
          <DetailRow
            label={t("出厂时间")}
            value={
              active.year
                ? active.week
                  ? `${active.year} · W${active.week}`
                  : `${active.year}`
                : null
            }
          />
          <DetailRow label="UUID" value={active.uuid} mono />
        </div>
      </div>
    </div>
  );
};
