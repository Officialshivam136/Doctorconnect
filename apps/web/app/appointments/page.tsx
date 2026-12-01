"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Appointment } from "@/lib/types";
import { Alert, EmptyState, LinkButton, PageTitle, Pagination, Skeleton, Tabs } from "@/components/ui";
import { AppointmentCard } from "@/components/appointment-bits";

type Tab = "upcoming" | "past" | "closed";
const FILTER: Record<Tab, { status: string }> = {
  upcoming: { status: "PENDING_PAYMENT,PENDING_APPROVAL,CONFIRMED,CHECKED_IN,IN_PROGRESS" },
  past: { status: "COMPLETED,NO_SHOW" },
  closed: { status: "CANCELLED,REJECTED,EXPIRED" },
};

function List() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>("upcoming");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["appointments", tab, page], queryFn: () => apiPage<Appointment[]>(`/appointments${qs({ ...FILTER[tab], page, pageSize: 10 })}`) });
  const rows = q.data?.rows ?? [];
  // The API returns newest first; upcoming reads better soonest first.
  const shown = tab === "upcoming" ? [...rows].sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : rows;
  return (
    <div>
      <PageTitle actions={<LinkButton href="/doctors">{t("appt.bookNew")}</LinkButton>}>{t("appt.title")}</PageTitle>
      <Tabs label={t("appt.title")} value={tab} onChange={(v) => { setTab(v); setPage(1); }} tabs={[{ id: "upcoming", label: t("appt.upcoming") }, { id: "past", label: t("appt.past") }, { id: "closed", label: t("appt.closed") }]} />
      <div className="mt-4" aria-live="polite">
        {q.isPending ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-24" /><Skeleton className="h-24" /></div> : q.error ? <Alert tone="danger">{friendlyError(q.error, t)}</Alert> : shown.length === 0 ? (
          <EmptyState title={t("appt.none")} action={tab === "upcoming" ? <LinkButton href="/doctors">{t("home.title")}</LinkButton> : undefined} />
        ) : (
          <>
            <ul className="space-y-3">{shown.map((a) => <li key={a.id}><AppointmentCard a={a} href={`/appointments/${a.id}`}>{a.status === "PENDING_PAYMENT" && <LinkButton href={`/appointments/${a.id}?pay=1`} variant="primary">{t("appt.payNow")}</LinkButton>}</AppointmentCard></li>)}</ul>
            <Pagination page={q.data!.page.page} totalPages={q.data!.page.totalPages} onPage={setPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
          </>
        )}
      </div>
    </div>
  );
}
export default function AppointmentsPage() { return <RequireAuth roles={["PATIENT"]}><List /></RequireAuth>; }
