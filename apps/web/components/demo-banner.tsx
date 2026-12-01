"use client";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { useMeta } from "@/lib/meta";

/** Shown on every page of a public demo, so nobody mistakes sample data for the real thing or enters real information. */
export function DemoBanner() {
  const { t } = useI18n();
  const meta = useMeta();
  if (!meta.demo) return null;
  return (
    <div role="note" className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-sm text-amber-900">
      <strong>{t("demo.badge")}</strong> {t("demo.banner")} <Link href="/login" className="font-medium underline">{t("demo.tryAccounts")}</Link>
    </div>
  );
}
