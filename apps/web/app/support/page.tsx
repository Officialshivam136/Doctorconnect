"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiPage, post, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Appointment, ComplaintCategory, ComplaintSummary } from "@/lib/types";
import { Alert, Button, Card, EmptyState, PageTitle, Pagination, SelectField, Skeleton, TextAreaField, TextField, useToast } from "@/components/ui";
import { ComplaintStatusBadge, HELP_ROLES } from "@/components/support-bits";

const CATEGORIES: ComplaintCategory[] = ["APPOINTMENT", "PAYMENT", "DOCTOR", "TECHNICAL", "ACCOUNT", "OTHER"];

function NewRequest({ appointmentId }: { appointmentId: string | null }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const appt = useQuery({ queryKey: ["appointment", appointmentId], queryFn: () => api<Appointment>(`/appointments/${appointmentId}`), enabled: !!appointmentId });
  const linked = appointmentId && appt.data ? appt.data : null; // an id that is not theirs simply is not attached
  const [category, setCategory] = useState<ComplaintCategory>(appointmentId ? "APPOINTMENT" : "OTHER");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () => post<ComplaintSummary>("/support/complaints", { category, subject: subject.trim(), description: description.trim(), ...(linked && { appointmentId: linked.id }) }),
    onSuccess: () => { setSubject(""); setDescription(""); toast(t("support.sent")); void qc.invalidateQueries({ queryKey: ["complaints"] }); },
  });
  return (
    <Card>
      <h2 className="font-semibold text-secondary">{t("support.new")}</h2>
      <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        {linked && <Alert tone="info">{t("support.about", { doctor: linked.doctor.name, time: fmtDateTime(linked.startsAt, linked.clinic.timezone, locale) })}</Alert>}
        <SelectField label={t("support.category")} value={category} onChange={(e) => setCategory(e.target.value as ComplaintCategory)}>
          {CATEGORIES.map((c) => <option key={c} value={c}>{t(`support.cat.${c}` as const)}</option>)}
        </SelectField>
        <TextField label={t("support.subject")} value={subject} onChange={(e) => setSubject(e.target.value)} minLength={3} maxLength={120} required />
        <TextAreaField label={t("support.description")} hint={t("support.privacy")} rows={5} value={description} onChange={(e) => setDescription(e.target.value)} minLength={10} maxLength={2000} required />
        {create.error && <Alert tone="danger">{friendlyError(create.error, t)}</Alert>}
        <Button type="submit" loading={create.isPending} disabled={subject.trim().length < 3 || description.trim().length < 10}>{t("support.submit")}</Button>
      </form>
    </Card>
  );
}

function Page() {
  const { t, locale } = useI18n();
  const params = useSearchParams();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["complaints", page], queryFn: () => apiPage<ComplaintSummary[]>(`/support/complaints${qs({ page, pageSize: 10 })}`) });
  return (
    <div className="max-w-3xl">
      <PageTitle sub={t("support.sub")}>{t("support.title")}</PageTitle>
      <NewRequest appointmentId={params.get("appointment")} />
      <div className="mt-6" aria-live="polite">
        {q.isPending ? <Skeleton className="h-20" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, t)}</Alert> : q.data.rows.length === 0 ? <EmptyState title={t("support.empty")} /> : (
          <>
            <ul className="space-y-2">
              {q.data.rows.map((c) => (
                <li key={c.id}>
                  <Card className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Link href={`/support/${c.id}`} className="font-medium text-secondary hover:underline">{c.subject}</Link>
                      <p className="text-xs text-muted">{t("support.ticket", { ticket: c.ticket })} · {fmtDate(c.createdAt, undefined, locale)}</p>
                    </div>
                    <ComplaintStatusBadge status={c.status} />
                  </Card>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
          </>
        )}
      </div>
    </div>
  );
}
export default function SupportPage() { return <RequireAuth roles={[...HELP_ROLES]}><Suspense><Page /></Suspense></RequireAuth>; }
