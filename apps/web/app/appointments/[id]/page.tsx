"use client";
import { Suspense, use, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, newIdempotencyKey, post, withKey } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime, rupees } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Appointment, DoctorPublic, PaymentView, Slot } from "@/lib/types";
import { Alert, Button, Card, EmptyState, LinkButton, Modal, PageTitle, Skeleton, TextAreaField, useToast } from "@/components/ui";
import { StatusBadge } from "@/components/appointment-bits";
import { PaymentPanel } from "@/components/payment-panel";
import { VideoVisit } from "@/components/video-visit";
import { ReviewCard } from "@/components/review-card";
import { PrescriptionCard } from "@/components/prescription-card";
import { SlotPicker } from "@/components/slot-picker";

function Detail({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const wantsToPay = useSearchParams().get("pay") === "1";
  const [dialog, setDialog] = useState<null | "cancel" | "reschedule">(null);
  const [reason, setReason] = useState("");
  const [slot, setSlot] = useState<Slot | null>(null);
  const [rescheduleKey, setRescheduleKey] = useState(newIdempotencyKey);

  const appt = useQuery({ queryKey: ["appointment", id], queryFn: () => api<Appointment>(`/appointments/${id}`) });
  const a = appt.data;
  const pays = useQuery({ queryKey: ["payment", id, a?.status], queryFn: () => api<PaymentView>(`/payments/appointments/${id}`), enabled: !!a && a.paymentMode === "ONLINE" });
  const doctor = useQuery({ queryKey: ["doctor", a?.doctor.id], queryFn: () => api<DoctorPublic>(`/doctors/${a!.doctor.id}`), enabled: dialog === "reschedule" && !!a });

  const refresh = () => { void qc.invalidateQueries({ queryKey: ["appointment", id] }); void qc.invalidateQueries({ queryKey: ["payment", id] }); void qc.invalidateQueries({ queryKey: ["appointments"] }); };
  const cancel = useMutation({ mutationFn: () => post<Appointment>(`/appointments/${id}/cancel`, reason.trim() ? { reason: reason.trim() } : {}), onSuccess: () => { setDialog(null); toast(t("appt.cancelled")); refresh(); } });
  const answer = useMutation({
    mutationFn: (accept: boolean) => post<Appointment>(`/appointments/${id}/reschedule-proposal/${accept ? "accept" : "decline"}`, {}),
    onSuccess: (_d, accept) => { toast(t(accept ? "proposal.accepted" : "proposal.declined")); refresh(); },
    onError: () => refresh(),
  });
  const reschedule = useMutation({
    mutationFn: () => post<Appointment>(`/appointments/${id}/reschedule`, { startsAt: slot!.startsAt, clinicId: slot!.clinicId }, withKey(rescheduleKey)),
    onSuccess: () => { setDialog(null); setSlot(null); toast(t("appt.rescheduled")); refresh(); },
  });

  if (appt.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-72" /><Skeleton className="mt-4 h-40" /></div>;
  if (appt.error || !a) return isNotFound(appt.error) ? <EmptyState title={t("appt.notFound")} action={<LinkButton href="/appointments">{t("appt.title")}</LinkButton>} /> : <Alert tone="danger">{friendlyError(appt.error, t)}</Alert>;

  const pastFreeWindow = Date.now() > new Date(a.freeCancellationUntil).getTime();
  const paid = pays.data?.payments.find((p) => ["CAPTURED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(p.status));
  const refunds = pays.data?.payments.flatMap((p) => p.refunds) ?? [];
  return (
    <div className="max-w-2xl">
      <PageTitle sub={fmtDateTime(a.startsAt, a.clinic.timezone, locale)} actions={<StatusBadge status={a.status} />}>{a.doctor.name}</PageTitle>
      <Card>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">{t("appt.where")}</dt><dd>{a.mode === "ONLINE" ? t("mode.online") : `${a.clinic.name}, ${a.clinic.addressLine}, ${a.clinic.locality}`}</dd></div>
          <div><dt className="text-muted">{t("appt.fee")}</dt><dd>{a.feePaise === 0 ? t("common.free") : rupees(a.feePaise)} · {a.paymentMode === "ONLINE" ? t("pay.online") : t("pay.atClinic")}</dd></div>
          {a.bookedFor && <div><dt className="text-muted">{t("appt.forLabel")}</dt><dd>{a.bookedFor.name}</dd></div>}
          {a.reason && <div className="sm:col-span-2"><dt className="text-muted">{t("appt.reason")}</dt><dd className="whitespace-pre-line">{a.reason}</dd></div>}
        </dl>
      </Card>

      {a.proposal && a.actions.answerProposal && (
        <Card className="mt-4" aria-label={t("proposal.title")}>
          <h2 className="font-semibold text-secondary">{t("proposal.title")}</h2>
          <p className="mt-1 text-sm">{t("proposal.body", { doctor: a.doctor.name, time: fmtDateTime(a.proposal.startsAt, a.clinic.timezone, locale), current: fmtDateTime(a.startsAt, a.clinic.timezone, locale) })}</p>
          {a.proposal.note && <p className="mt-2 text-sm">{t("proposal.note", { note: a.proposal.note })}</p>}
          <p className="mt-2 text-sm text-muted">{t("proposal.expires", { time: fmtDateTime(a.proposal.expiresAt, a.clinic.timezone, locale) })}</p>
          <p className="mt-2 text-sm text-muted">{t("proposal.declineHint")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button loading={answer.isPending && answer.variables === true} disabled={answer.isPending} onClick={() => answer.mutate(true)}>{t("proposal.accept")}</Button>
            <Button variant="danger" loading={answer.isPending && answer.variables === false} disabled={answer.isPending} onClick={() => answer.mutate(false)}>{t("proposal.decline")}</Button>
          </div>
          {answer.error && <Alert tone="danger" className="mt-3">{friendlyError(answer.error, t)}</Alert>}
        </Card>
      )}
      {a.status === "PENDING_PAYMENT" && <div className="mt-4" id="pay" aria-label={t("appt.payment")}><PaymentPanel appointmentId={a.id} amountPaise={a.feePaise} holdExpiresAt={a.holdExpiresAt} onChanged={refresh} /></div>}
      {a.status === "PENDING_APPROVAL" && <Alert tone="info" className="mt-4">{paid ? t("appt.awaitingApprovalPaid") : t("appt.awaitingApproval")}</Alert>}
      {a.status === "REJECTED" && <Alert tone="danger" className="mt-4">{t("appt.rejected")}{a.rejectedReason ? ` ${a.rejectedReason}` : ""}</Alert>}
      {a.status === "EXPIRED" && <Alert tone="warning" className="mt-4">{t("appt.expired")}</Alert>}
      {a.status === "CANCELLED" && <Alert tone="warning" className="mt-4">{a.cancelledBy === "PATIENT" ? t("appt.cancelledByYou") : t("appt.cancelledByProvider")}</Alert>}
      {wantsToPay && a.status === "CONFIRMED" && <Alert tone="success" className="mt-4">{t("appt.paidConfirmed")}</Alert>}

      {paid && (
        <Card className="mt-4">
          <h2 className="font-semibold text-secondary">{t("appt.payment")}</h2>
          <p className="mt-1 text-sm">{t("appt.paidAmount", { amount: rupees(paid.amountPaise) })}</p>
          {refunds.length > 0 && <ul className="mt-2 space-y-1 text-sm" aria-label={t("appt.refunds")}>{refunds.map((r) => <li key={r.id}>{t("appt.refundLine", { amount: rupees(r.amountPaise), status: t(`refund.${r.status}` as const) })}</li>)}</ul>}
        </Card>
      )}

      {a.mode === "ONLINE" && ["CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED"].includes(a.status) && <VideoVisit appointmentId={a.id} timezone={a.clinic.timezone} locale={locale} t={t} />}

      {["COMPLETED", "IN_PROGRESS"].includes(a.status) && <PrescriptionCard appointmentId={a.id} />}
      {a.status === "COMPLETED" && <ReviewCard appointmentId={a.id} />}

      {(a.actions.cancel || a.actions.reschedule) && (
        <div className="mt-6 flex flex-wrap gap-3">
          {a.actions.reschedule && <Button variant="secondary" onClick={() => setDialog("reschedule")}>{t("appt.reschedule")}</Button>}
          {a.actions.cancel && <Button variant="danger" onClick={() => setDialog("cancel")}>{t("appt.cancel")}</Button>}
        </div>
      )}

      <p className="mt-6 text-sm"><a className="text-primary underline" href={`/support?appointment=${a.id}`}>{t("support.report")}</a></p>

      <Modal open={dialog === "cancel"} onClose={() => setDialog(null)} title={t("appt.cancelTitle")}>
        <div className="space-y-3">
          {a.status === "CONFIRMED" && a.feePaise > 0 && a.paymentMode === "ONLINE" && (pastFreeWindow
            ? <Alert tone="warning">{t("appt.cancelLate", { time: fmtDateTime(a.freeCancellationUntil, a.clinic.timezone, locale) })}</Alert>
            : <Alert tone="success">{t("appt.cancelFree", { time: fmtDateTime(a.freeCancellationUntil, a.clinic.timezone, locale) })}</Alert>)}
          <TextAreaField label={t("appt.cancelReason")} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          {cancel.error && <Alert tone="danger">{friendlyError(cancel.error, t)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setDialog(null)}>{t("appt.keep")}</Button><Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>{t("appt.cancelConfirm")}</Button></div>
        </div>
      </Modal>

      <Modal open={dialog === "reschedule"} onClose={() => setDialog(null)} title={t("appt.rescheduleTitle")}>
        {doctor.isPending ? <Skeleton className="h-24" /> : doctor.data ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">{t("appt.rescheduleHint", { n: Math.max(0, 2 - a.rescheduleCount) })}</p>
            <SlotPicker doctorId={a.doctor.id} clinics={doctor.data.clinics} offersOnline={doctor.data.offersOnline} fixedMode={a.mode} selected={slot} onPick={(x) => { setSlot(x); setRescheduleKey(newIdempotencyKey()); }} />
            {reschedule.error && <Alert tone="danger">{friendlyError(reschedule.error, t)}</Alert>}
            <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setDialog(null)}>{t("common.close")}</Button><Button loading={reschedule.isPending} disabled={!slot} onClick={() => reschedule.mutate()}>{t("appt.rescheduleConfirm")}</Button></div>
          </div>
        ) : <Alert tone="danger">{t("common.loadError")}</Alert>}
      </Modal>
    </div>
  );
}

export default function AppointmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={["PATIENT"]}><Suspense><Detail id={id} /></Suspense></RequireAuth>;
}
