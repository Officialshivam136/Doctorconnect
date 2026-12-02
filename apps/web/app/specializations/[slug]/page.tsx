"use client";
import { use, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";
import type { DoctorSummary, Specialization } from "@/lib/types";
import { Alert, EmptyState, LinkButton, PageTitle, Pagination, SelectField, Skeleton } from "@/components/ui";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DoctorCard } from "@/components/doctor-card";

export default function SpecialityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const { t, locale } = useI18n();
  const [sort, setSort] = useState("relevance");
  const [area, setArea] = useState("");
  const [page, setPage] = useState(1);

  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });
  const places = useQuery({ queryKey: ["localities", "Noida"], queryFn: () => api<{ locality: string; doctors: number }[]>(`/locations/localities${qs({ city: "Noida" })}`), staleTime: 600_000 });
  const spec = specs.data?.find((s) => s.slug === slug);
  const query = qs({ city: "Noida", specialization: slug, locality: area || undefined, sort: sort === "relevance" ? undefined : sort, page, pageSize: 10 });
  const res = useQuery({ queryKey: ["doctors", query], queryFn: () => apiPage<DoctorSummary[]>(`/doctors${query}`), enabled: !!spec });

  if (specs.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-40" /></div>;
  if (specs.error) return <Alert tone="danger">{friendlyError(specs.error, t)}</Alert>;
  if (!spec) return <EmptyState title={t("spec.notFound")} action={<LinkButton href="/specializations">{t("spec.title")}</LinkButton>} />;
  const name = locale === "hi" && spec.nameHi ? spec.nameHi : spec.nameEn;

  return (
    <div>
      <Breadcrumbs items={[{ label: t("nav.specialities"), href: "/specializations" }, { label: name }]} />
      <PageTitle sub={t(`spec.about.${slug}` as MessageKey)}>{t("spec.doctorsTitle", { name })}</PageTitle>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div role="group" aria-label={t("search.area")} className="flex flex-1 flex-wrap gap-2">
          {[{ locality: "", doctors: 0 }, ...(places.data ?? [])].map((p) => (
            <button key={p.locality || "all"} type="button" aria-pressed={area === p.locality} onClick={() => { setArea(p.locality); setPage(1); }}
              className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${area === p.locality ? "border-primary bg-primary text-white" : "border-line bg-surface text-ink hover:border-primary"}`}>
              {p.locality || t("spec.allAreas")}
            </button>
          ))}
        </div>
        <SelectField label={t("search.sort")} value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} className="w-52">
          <option value="relevance">{t("search.sortRelevance")}</option>
          <option value="fee_asc">{t("search.sortFeeAsc")}</option>
          <option value="fee_desc">{t("search.sortFeeDesc")}</option>
          <option value="experience">{t("search.sortExperience")}</option>
        </SelectField>
      </div>

      <div aria-live="polite">
        {res.isPending ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
          : res.error ? <Alert tone="danger">{friendlyError(res.error, t)}</Alert>
          : res.data.rows.length === 0 ? <EmptyState title={t("spec.noDoctors")} action={<LinkButton href="/specializations">{t("spec.title")}</LinkButton>} />
          : (
            <>
              <ul className="space-y-3">{res.data.rows.map((d) => <li key={d.id}><DoctorCard d={d} dateFiltered={false} /></li>)}</ul>
              <Pagination page={res.data.page.page} totalPages={res.data.page.totalPages} onPage={setPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
            </>
          )}
      </div>
      <p className="mt-6 text-xs text-muted">{t("spec.advice")}</p>
    </div>
  );
}
