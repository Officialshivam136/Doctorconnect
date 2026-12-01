"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { PrescriptionRow } from "@/lib/types";
import { Alert, Card, EmptyState, LinkButton, PageTitle, Pagination, Skeleton } from "@/components/ui";

function List() {
  const { t, locale } = useI18n();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["prescriptions", page], queryFn: () => apiPage<PrescriptionRow[]>(`/prescriptions${qs({ page, pageSize: 10 })}`) });
  return (
    <div className="max-w-3xl">
      <PageTitle sub={t("rx.list.sub")}>{t("rx.list.title")}</PageTitle>
      {q.isPending ? <div aria-busy="true"><Skeleton className="h-24" /><Skeleton className="mt-3 h-24" /></div> : q.error ? <Alert tone="danger">{friendlyError(q.error, t)}</Alert> : q.data.rows.length === 0 ? (
        <EmptyState title={t("rx.list.empty")}>{t("rx.list.emptyHint")}</EmptyState>
      ) : (
        <>
          <ul className="space-y-3">
            {q.data.rows.map((r) => (
              <li key={r.appointmentId}>
                <Card className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-secondary">{r.doctorName}</h2>
                    <p className="text-sm">{fmtDate(r.visitDate, undefined, locale)}{r.forName ? ` · ${t("rx.list.for", { name: r.forName })}` : ""}</p>
                    {r.diagnosis && <p className="mt-1 text-sm text-muted">{r.diagnosis}</p>}
                    {r.medicineCount > 0 && <p className="mt-1 text-sm text-muted">{t("rx.list.medicines", { n: r.medicineCount })}</p>}
                  </div>
                  <LinkButton href={`/prescriptions/${r.appointmentId}`} variant="secondary">{t("rx.list.open")}</LinkButton>
                </Card>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
        </>
      )}
    </div>
  );
}
export default function PrescriptionsPage() { return <RequireAuth roles={["PATIENT"]}><List /></RequireAuth>; }
