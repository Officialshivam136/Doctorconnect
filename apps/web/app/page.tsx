"use client";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { Specialization } from "@/lib/types";
import { Button, Card, LinkButton, SelectField, TextField } from "@/components/ui";

export default function Home() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [spec, setSpec] = useState("");
  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });

  return (
    <div>
      <section className="max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight text-secondary sm:text-4xl">{t("home.title")}</h1>
        <p className="mt-3 text-muted">{t("home.subtitle")}</p>
        <form role="search" aria-label={t("home.searchLabel")} className="mt-6 grid gap-3 rounded-lg border border-line bg-surface p-4 sm:grid-cols-[1fr_14rem_auto] sm:items-end"
          onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(); if (q.trim()) p.set("q", q.trim()); if (spec) p.set("specialization", spec); router.push(`/doctors?${p}`); }}>
          <TextField label={t("home.nameLabel")} placeholder={t("home.namePlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} />
          <SelectField label={t("home.specialization")} value={spec} onChange={(e) => setSpec(e.target.value)}>
            <option value="">{t("home.anySpecialization")}</option>
            {(specs.data ?? []).map((s) => <option key={s.slug} value={s.slug}>{locale === "hi" && s.nameHi ? s.nameHi : s.nameEn}</option>)}
          </SelectField>
          <Button type="submit">{t("common.search")}</Button>
        </form>
        <p className="mt-3 text-sm text-muted">{t("home.trust")}</p>
      </section>
      <section className="mt-12 grid gap-4 md:grid-cols-3" aria-label={t("home.howTitle")}>
        {(["home.how1", "home.how2", "home.how3"] as const).map((k, i) => (
          <Card key={k}><p className="text-sm font-semibold text-primary">{i + 1}</p><p className="mt-1 text-sm text-ink">{t(k)}</p></Card>
        ))}
      </section>
      <section className="mt-12 rounded-lg border border-line bg-surface p-6">
        <h2 className="text-lg font-semibold text-secondary">{t("home.forProviders")}</h2>
        <p className="mt-1 text-sm text-muted">{t("home.forProvidersText")}</p>
        <LinkButton href="/register" variant="secondary" className="mt-3">{t("home.registerProvider")}</LinkButton>
      </section>
    </div>
  );
}
