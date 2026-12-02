"use client";
import Link from "next/link";
import { rupees } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { DoctorSummary } from "@/lib/types";
import { Badge } from "@/components/ui";

export function DoctorCard({ d, dateFiltered }: { d: DoctorSummary; dateFiltered: boolean }) {
  const { t, locale } = useI18n();
  return (
    <article className="rounded-lg border border-line bg-surface p-4 transition hover:border-primary/60 hover:shadow-sm motion-reduce:transition-none">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-secondary"><Link href={`/doctors/${d.id}`} className="hover:underline">{d.name}</Link></h2>
          {d.specializations.length > 0 && (
            <p className="flex flex-wrap gap-x-2 text-sm">{d.specializations.map((s) => <Link key={s.slug} href={`/specializations/${s.slug}`} className="text-primary hover:underline">{locale === "hi" && s.nameHi ? s.nameHi : s.name}</Link>)}</p>
          )}
        </div>
        <div className="text-right">
          <p className="font-semibold text-ink">{d.consultationFeePaise === 0 ? t("common.free") : rupees(d.consultationFeePaise)}</p>
          {d.offersOnline && d.onlineFeePaise !== null && <p className="text-xs text-muted">{t("doctor.onlineFee", { fee: d.onlineFeePaise === 0 ? t("common.free") : rupees(d.onlineFeePaise) })}</p>}
        </div>
      </div>
      <p className="mt-2 text-sm text-muted">
        {t("doctor.experience", { years: d.yearsExperience })} · <Link href={`/clinics/${d.clinic.id}`} className="text-primary underline">{d.clinic.name}</Link>, {d.clinic.locality}
        {d.distanceKm != null ? ` · ${d.distanceKm.toFixed(1)} km` : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Badge tone="success">{t("doctor.reviewed")}</Badge>
        {d.offersOnline && <Badge tone="info">{t("mode.online")}</Badge>}
        <Badge>{d.bookingMode === "INSTANT" ? t("doctor.instant") : t("doctor.request")}</Badge>
        {d.rating && <Badge tone="neutral">{t("doctor.rating", { avg: d.rating.average, n: d.rating.count })}</Badge>}
        {dateFiltered && (d.hasOpenSlotOnRequestedDate ? <Badge tone="success">{t("search.slotThatDay")}</Badge> : <Badge tone="warning">{t("search.noSlotThatDay")}</Badge>)}
      </div>
    </article>
  );
}
