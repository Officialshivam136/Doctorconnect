"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { PrescriptionState } from "@/lib/types";
import { Card, LinkButton } from "@/components/ui";

/** Shown on a patient's appointment once the doctor has issued a visit summary. Says nothing (not even an error) otherwise. */
export function PrescriptionCard({ appointmentId }: { appointmentId: string }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ["prescription", appointmentId], queryFn: () => api<PrescriptionState>(`/appointments/${appointmentId}/prescription`) });
  if (!q.data?.prescription) return null;
  return (
    <Card className="mt-4">
      <h2 className="font-semibold text-secondary">{t("rx.card.title")}</h2>
      <p className="mt-1 text-sm">{t("rx.card.ready")}</p>
      <div className="mt-3"><LinkButton href={`/prescriptions/${appointmentId}`}>{t("rx.card.view")}</LinkButton></div>
    </Card>
  );
}
