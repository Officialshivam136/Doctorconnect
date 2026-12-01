"use client";
import { Suspense, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { paiseToInput, toPaise, todayIst } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { DoctorSummary, Specialization } from "@/lib/types";
import { Alert, Button, EmptyState, PageTitle, Pagination, SelectField, Skeleton, TextField } from "@/components/ui";
import { DoctorCard } from "@/components/doctor-card";

const CITY = "Noida"; // launch market

function SearchInner() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const get = (k: string) => sp.get(k) ?? "";
  // The URL is the source of truth, so a search can be shared and the back button works. Fee inputs are in rupees.
  const [form, setForm] = useState({ q: get("q"), specialization: get("specialization"), locality: get("locality"), mode: get("mode"), date: get("date"), maxFee: sp.get("maxFee") ? paiseToInput(Number(sp.get("maxFee"))) : "", sort: get("sort") || "relevance" });
  useEffect(() => { setForm((f) => ({ ...f, q: get("q"), specialization: get("specialization"), locality: get("locality"), mode: get("mode"), date: get("date"), sort: get("sort") || "relevance" })); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sp.toString()]);
  const [feeError, setFeeError] = useState<string | undefined>();

  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });
  const places = useQuery({ queryKey: ["localities", CITY], queryFn: () => api<{ locality: string; doctors: number }[]>(`/locations/localities${qs({ city: CITY })}`), staleTime: 600_000 });

  const page = Math.max(1, Number(get("page")) || 1);
  const apiQuery = qs({ city: CITY, q: get("q"), specialization: get("specialization"), locality: get("locality"), mode: get("mode"), date: get("date"), maxFee: get("maxFee"), sort: get("sort") || undefined, page, pageSize: 10 });
  const res = useQuery({ queryKey: ["doctors", apiQuery], queryFn: () => apiPage<DoctorSummary[]>(`/doctors${apiQuery}`) });

  function apply(e: React.FormEvent) {
    e.preventDefault();
    const max = form.maxFee.trim() ? toPaise(form.maxFee) : undefined;
    if (max === null) { setFeeError(t("search.feeInvalid")); return; }
    setFeeError(undefined);
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: form.q.trim(), specialization: form.specialization, locality: form.locality, mode: form.mode, date: form.date, sort: form.sort !== "relevance" ? form.sort : "", maxFee: max ? String(max) : "" })) if (v) p.set(k, v);
    router.push(`${path}?${p}`);
  }
  const goPage = (n: number) => { const p = new URLSearchParams(sp.toString()); p.set("page", String(n)); router.push(`${path}?${p}`); };

  return (
    <div>
      <PageTitle sub={t("search.subtitle", { city: CITY })}>{t("search.title")}</PageTitle>
      <form onSubmit={apply} role="search" aria-label={t("search.title")} className="grid gap-3 rounded-lg border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4" noValidate>
        <TextField label={t("home.nameLabel")} value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} />
        <SelectField label={t("home.specialization")} value={form.specialization} onChange={(e) => setForm({ ...form, specialization: e.target.value })}>
          <option value="">{t("home.anySpecialization")}</option>
          {(specs.data ?? []).map((s) => <option key={s.slug} value={s.slug}>{locale === "hi" && s.nameHi ? s.nameHi : s.nameEn}</option>)}
        </SelectField>
        <SelectField label={t("search.area")} value={form.locality} onChange={(e) => setForm({ ...form, locality: e.target.value })}>
          <option value="">{t("search.anyArea")}</option>
          {(places.data ?? []).map((l) => <option key={l.locality} value={l.locality}>{l.locality}</option>)}
        </SelectField>
        <SelectField label={t("search.visitType")} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
          <option value="">{t("search.anyType")}</option>
          <option value="IN_PERSON">{t("mode.inPerson")}</option>
          <option value="ONLINE">{t("mode.online")}</option>
        </SelectField>
        <TextField label={t("search.date")} type="date" min={todayIst()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} hint={t("search.dateHint")} />
        <TextField label={t("search.maxFee")} inputMode="decimal" value={form.maxFee} onChange={(e) => setForm({ ...form, maxFee: e.target.value })} error={feeError} />
        <SelectField label={t("search.sort")} value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })}>
          <option value="relevance">{t("search.sortRelevance")}</option>
          <option value="fee_asc">{t("search.sortFeeAsc")}</option>
          <option value="fee_desc">{t("search.sortFeeDesc")}</option>
          <option value="experience">{t("search.sortExperience")}</option>
        </SelectField>
        <div className="flex items-end"><Button type="submit" className="w-full">{t("common.search")}</Button></div>
      </form>

      <div className="mt-6" aria-live="polite">
        {res.isPending ? (
          <div className="space-y-3" aria-busy="true"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
        ) : res.error ? <Alert tone="danger">{friendlyError(res.error, t)}</Alert> : res.data.rows.length === 0 ? (
          <EmptyState title={t("search.none")}>{t("search.noneHint")}</EmptyState>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">{t("search.count", { n: res.data.page.total })}</p>
            <ul className="space-y-3">{res.data.rows.map((d) => <li key={d.id}><DoctorCard d={d} dateFiltered={!!get("date")} /></li>)}</ul>
            <Pagination page={res.data.page.page} totalPages={res.data.page.totalPages} onPage={goPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
          </>
        )}
      </div>
    </div>
  );
}
export default function DoctorsPage() { return <Suspense><SearchInner /></Suspense>; }
