"use client";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import { addDays, dayLabel, fmtTime, todayIst } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ClinicLite, Slot } from "@/lib/types";
import { Button, EmptyState, Skeleton } from "@/components/ui";

const DAYS = 7;

/**
 * Real, currently-open slots from the API (never computed in the browser). Shows a week at a time, grouped by day.
 * Mode and clinic come from the slot itself, so what is shown is exactly what the booking request will contain.
 */
export function SlotPicker({ doctorId, clinics, offersOnline, selected, onPick, fixedMode, onlyClinicId }: { doctorId: string; clinics: ClinicLite[]; offersOnline: boolean; selected: Slot | null; onPick: (s: Slot) => void; fixedMode?: "IN_PERSON" | "ONLINE"; onlyClinicId?: string }) {
  const { t, locale } = useI18n();
  const [start, setStart] = useState(todayIst());
  const [pickedMode, setMode] = useState<"IN_PERSON" | "ONLINE">("IN_PERSON");
  const mode = fixedMode ?? pickedMode; // rescheduling keeps the visit type
  const [day, setDay] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["slots", doctorId, start], queryFn: () => api<Slot[]>(`/availability/doctors/${doctorId}/slots${qs({ date: start, days: DAYS })}`) });
  const tz = (clinicId: string) => clinics.find((c) => c.id === clinicId)?.timezone ?? "Asia/Kolkata";

  const byDay = useMemo(() => {
    const m = new Map<string, Slot[]>();
    for (const s of q.data ?? []) if (s.mode === mode && (!onlyClinicId || s.clinicId === onlyClinicId)) m.set(s.localDate, [...(m.get(s.localDate) ?? []), s]);
    return m;
  }, [q.data, mode, onlyClinicId]);
  const days = [...byDay.keys()].sort();
  const active = day && byDay.has(day) ? day : days[0] ?? null;

  return (
    <div>
      {offersOnline && !fixedMode && (
        <div role="group" aria-label={t("slots.visitType")} className="mb-3 inline-flex overflow-hidden rounded-md border border-line text-sm">
          {(["IN_PERSON", "ONLINE"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); setDay(null); }} className={`px-3 py-1.5 ${mode === m ? "bg-primary text-white" : "bg-surface hover:bg-bg"}`}>{t(m === "IN_PERSON" ? "mode.inPerson" : "mode.online")}</button>
          ))}
        </div>
      )}
      {q.isPending ? <Skeleton className="h-24" /> : q.error ? <p role="alert" className="text-sm text-danger">{t("common.loadError")}</p> : days.length === 0 ? (
        <EmptyState title={t("slots.none")} action={<Button variant="secondary" onClick={() => { setStart(addDays(start, DAYS)); setDay(null); }}>{t("slots.nextWeek")}</Button>}>{t("slots.noneHint")}</EmptyState>
      ) : (
        <>
          <div role="tablist" aria-label={t("slots.pickDay")} className="flex gap-2 overflow-x-auto pb-2">
            {days.map((d) => (
              <button key={d} role="tab" type="button" aria-selected={d === active} onClick={() => setDay(d)} className={`shrink-0 rounded-md border px-3 py-2 text-sm ${d === active ? "border-primary bg-primary text-white" : "border-line bg-surface hover:bg-bg"}`}>
                <span className="block font-medium">{dayLabel(d, locale)}</span>
                <span className="block text-xs">{t("slots.count", { n: byDay.get(d)!.length })}</span>
              </button>
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-2" aria-label={t("slots.times")}>
            {(byDay.get(active!) ?? []).map((s) => {
              const on = selected?.startsAt === s.startsAt && selected.clinicId === s.clinicId;
              return (
                <li key={`${s.clinicId}-${s.startsAt}`}>
                  <button type="button" aria-pressed={on} onClick={() => onPick(s)} className={`rounded-md border px-3 py-1.5 text-sm ${on ? "border-primary bg-primary text-white" : "border-line bg-surface hover:bg-bg"}`}>
                    {fmtTime(s.startsAt, tz(s.clinicId), locale)}
                    {clinics.length > 1 && <span className="ml-1 text-xs">· {clinics.find((c) => c.id === s.clinicId)?.locality}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex justify-between text-sm">
            <Button variant="ghost" size="sm" disabled={start <= todayIst()} onClick={() => { setStart(addDays(start, -DAYS)); setDay(null); }}>{t("slots.prevWeek")}</Button>
            <Button variant="ghost" size="sm" onClick={() => { setStart(addDays(start, DAYS)); setDay(null); }}>{t("slots.nextWeek")}</Button>
          </div>
        </>
      )}
    </div>
  );
}
