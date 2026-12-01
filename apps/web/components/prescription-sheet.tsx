"use client";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Prescription } from "@/lib/types";

/** The visit summary as a document. Used for the patient's page (printable) and the doctor's preview. */
export function PrescriptionSheet({ p }: { p: Prescription }) {
  const { t, locale } = useI18n();
  const v = p.visit;
  const row = (label: string, value: string | null | undefined) => value ? <div><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt><dd className="mt-0.5 whitespace-pre-line text-sm">{value}</dd></div> : null;
  return (
    <article className="print-sheet rounded-lg border border-line bg-surface p-6" aria-label={t("rx.title")}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="text-lg font-semibold text-secondary">{v.doctor.name}</p>
          {v.doctor.specializations.length > 0 && <p className="text-sm text-muted">{v.doctor.specializations.join(", ")}</p>}
          {v.doctor.registrationNo && <p className="text-sm text-muted">{t("rx.registration", { no: v.doctor.registrationNo })}{v.doctor.issuingBody ? `, ${v.doctor.issuingBody}` : ""}</p>}
        </div>
        <div className="text-right text-sm">
          <p>{fmtDateTime(v.startsAt, v.timezone, locale)}</p>
          <p className="text-muted">{v.mode === "ONLINE" ? t("mode.online") : `${v.clinic.name}, ${v.clinic.locality}`}</p>
        </div>
      </header>
      <dl className="mt-4 grid gap-4">
        {row(t("rx.patient"), v.patientName)}
        {row(t("rx.diagnosis"), p.diagnosis)}
        {p.medicines.length > 0 && (
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t("rx.medicines")}</dt>
            <dd className="mt-1 overflow-x-auto">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <thead><tr className="border-b border-line text-xs text-muted"><th className="py-1 pr-3 font-medium">{t("rx.med.name")}</th><th className="py-1 pr-3 font-medium">{t("rx.med.dosage")}</th><th className="py-1 pr-3 font-medium">{t("rx.med.frequency")}</th><th className="py-1 pr-3 font-medium">{t("rx.med.duration")}</th></tr></thead>
                <tbody>
                  {p.medicines.map((m, i) => (
                    <tr key={i} className="border-b border-line align-top last:border-0">
                      <td className="py-2 pr-3 font-medium">{m.name}{m.instructions && <span className="block text-xs font-normal text-muted">{m.instructions}</span>}</td>
                      <td className="py-2 pr-3">{m.dosage ?? ""}</td><td className="py-2 pr-3">{m.frequency ?? ""}</td><td className="py-2 pr-3">{m.duration ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </dd>
          </div>
        )}
        {row(t("rx.advice"), p.advice)}
        {p.followUpOn && <p className="text-sm font-medium">{t("rx.followUp", { date: fmtDate(`${p.followUpOn}T00:00:00Z`, "UTC", locale) })}</p>}
      </dl>
      {p.version > 1 && <p className="mt-4 text-xs text-muted">{t("rx.updated", { n: p.version })}</p>}
      <p className="mt-4 border-t border-line pt-3 text-xs text-muted">{t("rx.disclaimer")}</p>
    </article>
  );
}
