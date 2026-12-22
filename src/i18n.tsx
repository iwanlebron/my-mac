import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { english } from "./en";
import type { Locale } from "./types";

type Message = keyof typeof english;
const LocaleContext = createContext<Locale>("zh-CN");

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale | null>(null);

  useEffect(() => {
    const fallback = navigator.language.startsWith("zh") ? "zh-CN" : "en";
    if (!isTauri()) {
      setLocale(fallback);
      return;
    }

    let active = true;
    const unlisten = listen<Locale>("app://language", ({ payload }) => setLocale(payload));
    unlisten.then(() => invoke<Locale>("get_locale"))
      .then((value) => { if (active) setLocale(value); })
      .catch(() => { if (active) setLocale(fallback); });
    return () => {
      active = false;
      unlisten.then((off) => off()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (locale) document.documentElement.lang = locale;
  }, [locale]);

  if (!locale) return null;
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useI18n() {
  const locale = useContext(LocaleContext);
  const t = useCallback(
    (message: Message) => (locale === "en" ? english[message] : message),
    [locale]
  );
  const count = useCallback(
    (value: number | string, unit: "个会话" | "个线程" | "条本地会话" | "项" | "行") => {
      const plural = locale === "en" && Number(value) !== 1 ? "s" : "";
      return `${value} ${t(unit)}${plural}`;
    },
    [locale, t]
  );
  return { locale, t, count };
}
