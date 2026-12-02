"use client";
import Link from "next/link";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api, apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";
import type { DoctorSummary, Specialization } from "@/lib/types";
import { Alert, PageTitle, Skeleton } from "@/components/ui";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default function SpecialitiesPage() {
  const { t, locale } = useI18n();
  const specs = useQuery({ queryKey: ["specializations"], queryFn: () => api<Specialization[]>("/specializations"), staleTime: 3_600_000 });
  const counts = useQueries({
    queries: (specs.data ?? []).map((s) => ({
      queryKey: ["spec-count", s.slug],
      queryFn: () => apiPage<DoctorSummary[]>(`/doctors${qs({ city: "Noida", specialization: s.slug, pageSize: 1 })}`).then((r) => r.page.total),
      staleTime: 600_000,
    })),
  });
  return (
    <div>
      <Breadcrumbs items={[{ label: t("nav.specialities") }]} />
      <PageTitle sub={t("spec.sub")}>{t("spec.title")}</PageTitle>
      {specs.isPending ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">{[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        : specs.error ? <Alert tone="danger">{friendlyError(specs.error, t)}</Alert>
        : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {specs.data.map((s, i) => {
              const n = counts[i]?.data;
              return (
                <li key={s.slug}>
                  <Link href={`/specializations/${s.slug}`} className="group block h-full rounded-lg border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:border-primary hover:shadow-md motion-reduce:transform-none motion-reduce:transition-none">
                    <h2 className="font-semibold text-secondary group-hover:text-primary">{locale === "hi" && s.nameHi ? s.nameHi : s.nameEn}</h2>
                    <p className="mt-1 text-sm text-muted">{t(`spec.about.${s.slug}` as MessageKey)}</p>
                    <p className="mt-3 text-sm font-medium text-primary">{n === undefined ? "…" : n === 0 ? t("spec.none") : n === 1 ? t("spec.countOne") : t("spec.count", { n })}</p>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      <p className="mt-6 text-xs text-muted">{t("spec.advice")}</p>
    </div>
  );
}
