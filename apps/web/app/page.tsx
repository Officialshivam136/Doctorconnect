"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, qs } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";
import type { Specialization } from "@/lib/types";
import { TOUR } from "@/lib/tour";
import { Button, Card, LinkButton, SelectField, Skeleton, TextField } from "@/components/ui";

const lift = "transition hover:-translate-y-0.5 hover:border-primary hover:shadow-md motion-reduce:transform-none motion-reduce:transition-none";

export default function Home() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [spec, setSpec] = useState("");
  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });
  const places = useQuery({ queryKey: ["localities", "Noida"], queryFn: () => api<{ locality: string; doctors: number }[]>(`/locations/localities${qs({ city: "Noida" })}`), staleTime: 600_000 });
  const name = (s: Specialization) => (locale === "hi" && s.nameHi ? s.nameHi : s.nameEn);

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
            {(specs.data ?? []).map((s) => <option key={s.slug} value={s.slug}>{name(s)}</option>)}
          </SelectField>
          <Button type="submit">{t("common.search")}</Button>
        </form>
        <p className="mt-3 text-sm text-muted">{t("home.trust")}</p>
      </section>

      <section className="mt-10 rounded-lg border border-primary/30 bg-primary/5 p-6" aria-labelledby="tour-h">
        <h2 id="tour-h" className="text-lg font-semibold text-secondary">{t("home.tourTitle")}</h2>
        <p className="mt-1 text-sm text-ink">{t("home.tourText")}</p>
        <p className="mt-4 text-sm font-medium text-secondary">{t("home.iAm")}</p>
        <ul className="mt-2 flex flex-wrap gap-2">
          {TOUR.map((x) => <li key={x.role}><Link href={`/tour?role=${x.role}&step=1`} className={`inline-block rounded-md border border-line bg-surface px-4 py-2 text-sm font-medium text-secondary ${lift}`}>{t(`tour.role.${x.role}` as MessageKey)}</Link></li>)}
        </ul>
        <Link href="/tour" className="mt-4 inline-flex rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-hover">{t("home.tourCta")}</Link>
      </section>

      <section className="mt-12" aria-labelledby="spec-h">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="spec-h" className="text-lg font-semibold text-secondary">{t("home.bySpeciality")}</h2>
          <Link href="/specializations" className="text-sm font-medium text-primary underline">{t("home.allSpecialities")}</Link>
        </div>
        {specs.isPending ? <Skeleton className="mt-3 h-24" /> : (
          <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {(specs.data ?? []).map((s) => <li key={s.slug}><Link href={`/specializations/${s.slug}`} className={`flex h-full items-center rounded-lg border border-line bg-surface p-3 text-sm font-medium text-secondary ${lift}`}>{name(s)}</Link></li>)}
          </ul>
        )}
      </section>

      {(places.data?.length ?? 0) > 0 && (
        <section className="mt-10" aria-labelledby="area-h">
          <h2 id="area-h" className="text-lg font-semibold text-secondary">{t("home.byArea")}</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {places.data!.map((p) => <li key={p.locality}><Link href={`/doctors?locality=${encodeURIComponent(p.locality)}`} className={`inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm text-ink ${lift}`}>{p.locality}<span className="text-xs text-muted">{p.doctors === 1 ? t("spec.countOne") : t("home.areaDoctors", { n: p.doctors })}</span></Link></li>)}
          </ul>
        </section>
      )}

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
