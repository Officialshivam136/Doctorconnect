"use client";
import { use, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, newIdempotencyKey, post, withKey } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { rupees } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import type { Appointment, Dependent, DoctorPublic, Slot } from "@/lib/types";
import { Alert, Badge, Button, Card, CheckField, EmptyState, PageTitle, SelectField, Skeleton, TextAreaField } from "@/components/ui";
import { SlotPicker } from "@/components/slot-picker";
import { Breadcrumbs } from "@/components/breadcrumbs";
import Link from "next/link";
import { fmtDateTime } from "@/lib/format";

function BookingForm({ doctor, slot }: { doctor: DoctorPublic; slot: Slot }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const path = usePathname();
  const { user } = useSession();
  const clinic = doctor.clinics.find((c) => c.id === slot.clinicId)!;
  const online = slot.mode === "ONLINE";
  const deps = useQuery({ queryKey: ["dependents"], queryFn: () => api<Dependent[]>("/users/me/dependents"), enabled: user?.role === "PATIENT" });
  const [who, setWho] = useState("self");
  const [pay, setPay] = useState<"ONLINE" | "PAY_AT_CLINIC">(online || !doctor.payAtClinicEnabled ? "ONLINE" : "PAY_AT_CLINIC");
  const [reason, setReason] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per booking intent: a double click or a retry after a network blip returns the same booking instead of a second one.
  const [key, setKey] = useState(newIdempotencyKey);
  const touch = <T,>(set: (v: T) => void) => (v: T) => { set(v); setKey(newIdempotencyKey()); };

  const fee = online ? (doctor.onlineFeePaise ?? doctor.consultationFeePaise) : doctor.consultationFeePaise;
  const effectivePay = online ? "ONLINE" : pay;

  async function submit() {
    if (!user) { router.push(`/login?next=${encodeURIComponent(path)}`); return; }
    setBusy(true); setError(null);
    try {
      const a = await post<Appointment>("/appointments", { doctorId: doctor.id, clinicId: slot.clinicId, startsAt: slot.startsAt, mode: slot.mode, paymentMode: effectivePay, ...(who !== "self" && { dependentId: who }), ...(reason.trim() && { reason: reason.trim() }) }, withKey(key));
      router.push(`/appointments/${a.id}${a.status === "PENDING_PAYMENT" ? "?pay=1" : ""}`);
    } catch (e) { setError(friendlyError(e, t)); /* the key is kept: a retry after a lost reply returns the same booking */ } finally { setBusy(false); }
  }

  if (user && user.role !== "PATIENT") return <Alert tone="info">{t("book.patientsOnly")}</Alert>;
  return (
    <form className="mt-4 space-y-4 rounded-lg border border-line bg-bg p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label={t("book.title")}>
      <h3 className="font-semibold text-secondary">{t("book.title")}</h3>
      <p className="text-sm">{t("book.summary", { when: fmtDateTime(slot.startsAt, clinic.timezone, locale), where: online ? t("mode.online") : `${clinic.name}, ${clinic.locality}` })}</p>
      {(deps.data?.length ?? 0) > 0 && (
        <SelectField label={t("book.forWhom")} value={who} onChange={(e) => touch(setWho)(e.target.value)}>
          <option value="self">{t("book.myself")}</option>
          {deps.data!.map((d) => <option key={d.id} value={d.id}>{d.fullName} ({d.relationship.toLowerCase()})</option>)}
        </SelectField>
      )}
      {!online && doctor.payAtClinicEnabled && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium">{t("book.howPay")}</legend>
          {(["PAY_AT_CLINIC", "ONLINE"] as const).map((m) => (
            <label key={m} className="mr-4 inline-flex items-center gap-2 text-sm"><input type="radio" name="pay" checked={pay === m} onChange={() => touch(setPay)(m)} className="accent-[var(--dc-primary)]" />{m === "ONLINE" ? t("book.payOnline", { fee: rupees(fee) }) : t("book.payClinic")}</label>
          ))}
        </fieldset>
      )}
      {(online || !doctor.payAtClinicEnabled) && fee > 0 && <p className="text-sm">{t("book.payOnlineOnly", { fee: rupees(fee) })}</p>}
      <TextAreaField label={t("book.reason")} hint={t("book.reasonHint")} maxLength={500} value={reason} onChange={(e) => touch(setReason)(e.target.value)} />
      {doctor.bookingMode === "REQUEST" && <Alert tone="info">{t("book.requestNote")}</Alert>}
      <CheckField label={t("book.consent")} checked={consent} onChange={(e) => setConsent(e.target.checked)} />
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" loading={busy} disabled={!consent} className="w-full sm:w-auto">{user ? t(doctor.bookingMode === "REQUEST" ? "book.sendRequest" : effectivePay === "ONLINE" && fee > 0 ? "book.continuePay" : "book.confirm") : t("book.signInToBook")}</Button>
    </form>
  );
}

export default function DoctorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { t, locale } = useI18n();
  const [slot, setSlot] = useState<Slot | null>(null);
  const q = useQuery({ queryKey: ["doctor", id], queryFn: () => api<DoctorPublic>(`/doctors/${id}`) });

  if (q.isPending) return <div aria-busy="true" className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-40" /></div>;
  if (q.error) return isNotFound(q.error) ? <EmptyState title={t("doctor.notFound")}>{t("doctor.notFoundHint")}</EmptyState> : <Alert tone="danger">{friendlyError(q.error, t)}</Alert>;
  const d = q.data;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_26rem]">
      <div className="min-w-0">
        <Breadcrumbs items={[{ label: t("nav.findDoctors"), href: "/doctors" }, { label: d.name }]} />
        <PageTitle sub={<span className="flex flex-wrap gap-x-2">{d.specializations.map((s) => <Link key={s.slug} href={`/specializations/${s.slug}`} className="text-primary underline">{locale === "hi" && s.nameHi ? s.nameHi : s.name}</Link>)}</span>}>{d.name}</PageTitle>
        <div className="flex flex-wrap gap-2"><Badge tone="success">{t("doctor.reviewed")}</Badge>{d.offersOnline && <Badge tone="info">{t("mode.online")}</Badge>}<Badge>{d.bookingMode === "INSTANT" ? t("doctor.instant") : t("doctor.request")}</Badge></div>
        {d.bio && <p className="mt-4 whitespace-pre-line text-ink">{d.bio}</p>}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">{t("doctor.experienceLabel")}</dt><dd className="font-medium">{t("doctor.experience", { years: d.yearsExperience })}</dd></div>
          <div><dt className="text-muted">{t("doctor.languages")}</dt><dd className="font-medium">{d.languages.map((l) => ({ en: "English", hi: "हिन्दी" } as Record<string, string>)[l] ?? l).join(", ")}</dd></div>
          <div><dt className="text-muted">{t("doctor.fee")}</dt><dd className="font-medium">{d.consultationFeePaise === 0 ? t("common.free") : rupees(d.consultationFeePaise)}{d.offersOnline && d.onlineFeePaise !== null && ` · ${t("doctor.onlineFee", { fee: d.onlineFeePaise === 0 ? t("common.free") : rupees(d.onlineFeePaise) })}`}</dd></div>
        </dl>
        <h2 className="mt-8 text-lg font-semibold text-secondary">{t("doctor.where")}</h2>
        <ul className="mt-2 space-y-2">{d.clinics.map((c) => <li key={c.id} className="rounded-md border border-line bg-surface p-3 text-sm"><p className="font-medium"><Link href={`/clinics/${c.id}`} className="text-primary hover:underline">{c.name}</Link>{c.organization ? ` · ${c.organization.name}` : ""}</p><p className="text-muted">{c.addressLine}, {c.locality}, {c.city} {c.pincode}</p></li>)}</ul>
        {d.rating && <p className="mt-6 text-sm">{t("doctor.rating", { avg: d.rating.average, n: d.rating.count })}</p>}
        <p className="mt-8 text-xs text-muted">{t("doctor.disclaimer")}</p>
      </div>
      <aside aria-label={t("book.title")} className="min-w-0">
        <Card>
          <h2 className="text-lg font-semibold text-secondary">{t("slots.title")}</h2>
          <div className="mt-3"><SlotPicker doctorId={d.id} clinics={d.clinics} offersOnline={d.offersOnline} selected={slot} onPick={setSlot} /></div>
          {slot && <BookingForm doctor={d} slot={slot} key={`${slot.clinicId}-${slot.startsAt}`} />}
        </Card>
      </aside>
    </div>
  );
}
