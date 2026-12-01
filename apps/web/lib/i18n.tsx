"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { en, type MessageKey } from "@/messages/en";
import { hi } from "@/messages/hi";

export type Locale = "en" | "hi";
const catalogs: Record<Locale, Record<MessageKey, string>> = { en, hi };
const STORE = "dc_locale";

/** Replaces {name} placeholders. Missing variables are left visible rather than silently dropped. */
export function translate(locale: Locale, key: MessageKey, vars?: Record<string, string | number>): string {
  const raw = catalogs[locale][key] ?? en[key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : raw;
}

/** English translator for the doctor, organization and admin screens, which are English-only for now. */
export const tEn = (key: MessageKey, vars?: Record<string, string | number>) => translate("en", key, vars);

type Ctx = { locale: Locale; setLocale: (l: Locale) => void; t: (key: MessageKey, vars?: Record<string, string | number>) => string };
const I18nContext = createContext<Ctx>({ locale: "en", setLocale: () => {}, t: (k, v) => translate("en", k, v) });

export function I18nProvider({ children }: { children: React.ReactNode }) {
  // Server and first client render are English; the saved choice is applied after hydration to avoid a mismatch.
  const [locale, setLocaleState] = useState<Locale>("en");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORE);
      if (saved === "hi" || saved === "en") setLocaleState(saved);
    } catch { /* storage unavailable: stay on English */ }
  }, []);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try { localStorage.setItem(STORE, l); } catch { /* ignore */ }
  }, []);
  const t = useCallback((key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars), [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => useContext(I18nContext);
export const useT = () => useContext(I18nContext).t;
