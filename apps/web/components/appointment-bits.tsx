"use client";
import Link from "next/link";
import { fmtDateTime, rupees } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Appointment, AppointmentStatus } from "@/lib/types";
import { Badge } from "@/components/ui";

const TONE: Record<AppointmentStatus, "success" | "warning" | "danger" | "info" | "neutral"> = {
  PENDING_PAYMENT: "warning", PENDING_APPROVAL: "warning", CONFIRMED: "success", CHECKED_IN: "info", IN_PROGRESS: "info",
  COMPLETED: "neutral", REJECTED: "danger", CANCELLED: "danger", EXPIRED: "neutral", NO_SHOW: "danger",
};
export function StatusBadge({ status }: { status: AppointmentStatus }) {
  const { t } = useI18n();
  return <Badge tone={TONE[status]}>{t(`status.${status}` as const)}</Badge>;
}

/** One appointment as a card. `href` makes the whole title a link; `children` carries role-specific actions. */
export function AppointmentCard({ a, href, who, children }: { a: Appointment; href?: string; who?: string; children?: React.ReactNode }) {
  const { t, locale } = useI18n();
  return (
    <article className="rounded-lg border border-line bg-surface p-4" aria-label={`${a.doctor.name}, ${fmtDateTime(a.startsAt, a.clinic.timezone, locale)}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-secondary">{href ? <Link href={href} className="hover:underline">{who ?? a.doctor.name}</Link> : (who ?? a.doctor.name)}</h3>
          <p className="text-sm text-ink">{fmtDateTime(a.startsAt, a.clinic.timezone, locale)}</p>
        </div>
        <StatusBadge status={a.status} />
      </div>
      <p className="mt-1 text-sm text-muted">
        {a.mode === "ONLINE" ? t("mode.online") : `${a.clinic.name}, ${a.clinic.locality}`} · {a.feePaise === 0 ? t("common.free") : rupees(a.feePaise)} · {a.paymentMode === "ONLINE" ? t("pay.online") : t("pay.atClinic")}
      </p>
      {a.bookedFor && <p className="mt-1 text-sm text-muted">{t("appt.for", { name: a.bookedFor.name })}</p>}
      {a.patient && <p className="mt-1 text-sm text-muted">{a.patient.relationship === "self" ? a.patient.name : `${a.patient.name} (${a.patient.relationship.toLowerCase()}, ${a.patient.bookedBy ?? ""})`}</p>}
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </article>
  );
}
