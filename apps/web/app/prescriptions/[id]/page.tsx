"use client";
import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { PrescriptionState } from "@/lib/types";
import { Alert, Button, EmptyState, LinkButton, Skeleton } from "@/components/ui";
import { PrescriptionSheet } from "@/components/prescription-sheet";

function Detail({ id }: { id: string }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ["prescription", id], queryFn: () => api<PrescriptionState>(`/appointments/${id}/prescription`) });
  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-64" /></div>;
  const missing = isNotFound(q.error) || (q.data && !q.data.prescription);
  if (missing) return <EmptyState title={t("rx.notFound")} action={<LinkButton href="/prescriptions">{t("rx.list.title")}</LinkButton>} />;
  if (q.error || !q.data?.prescription) return <Alert tone="danger">{friendlyError(q.error, t)}</Alert>;
  return (
    <div className="max-w-3xl">
      <div className="no-print mb-4 flex flex-wrap justify-between gap-2">
        <LinkButton href="/prescriptions" variant="secondary">{t("rx.list.title")}</LinkButton>
        <Button onClick={() => window.print()}>{t("rx.print")}</Button>
      </div>
      <PrescriptionSheet p={q.data.prescription} />
    </div>
  );
}
export default function PrescriptionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={["PATIENT"]}><Detail id={id} /></RequireAuth>;
}
