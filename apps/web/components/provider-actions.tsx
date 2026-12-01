"use client";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { SlotPicker } from "@/components/slot-picker";
import { friendlyError } from "@/lib/errors";
import { tEn } from "@/lib/i18n";
import type { Appointment, DoctorPublic, Slot } from "@/lib/types";
import { Alert, Button, LinkButton, Modal, TextAreaField, useToast } from "@/components/ui";

/**
 * The buttons a doctor or front-desk user may press on an appointment. Which ones appear comes from the server's own
 * `actions` flags; the server re-checks every action, so a stale page can only produce a polite error.
 */
export function ProviderActions({ a, onDone }: { a: Appointment; onDone: () => void }) {
  const toast = useToast();
  const [dialog, setDialog] = useState<null | "reject" | "cancel" | "propose">(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [reason, setReason] = useState("");
  const act = useMutation({
    mutationFn: ({ action, body }: { action: string; body?: object }) => post(`/appointments/${a.id}/${action}`, body ?? {}),
    onSuccess: (_d, v) => { setDialog(null); setReason(""); toast(`Done: ${v.action.replace("-", " ")}`); onDone(); },
  });
  const doctor = useQuery({ queryKey: ["doctor", a.doctor.id], queryFn: () => api<DoctorPublic>(`/doctors/${a.doctor.id}`), enabled: dialog === "propose" });
  const propose = useMutation({
    mutationFn: () => post(`/appointments/${a.id}/reschedule-proposal`, { startsAt: slot!.startsAt, ...(reason.trim() && { note: reason.trim() }) }),
    onSuccess: () => { setDialog(null); setSlot(null); setReason(""); toast("Proposal sent. The patient's current time stays booked until they answer."); onDone(); },
  });
  const withdraw = useMutation({ mutationFn: () => post(`/appointments/${a.id}/reschedule-proposal/withdraw`, {}), onSuccess: () => { toast("Proposal withdrawn"); onDone(); } });
  const go = (action: string, body?: object) => act.mutate({ action, body });
  const x = a.actions;
  const needReason = dialog === "reject";
  const tooShort = needReason && reason.trim().length < 5;

  return (
    <>
      {x.approve && <Button size="sm" loading={act.isPending && act.variables?.action === "approve"} onClick={() => go("approve")}>Approve</Button>}
      {x.reject && <Button size="sm" variant="secondary" onClick={() => setDialog("reject")}>Decline</Button>}
      {x.checkIn && <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.action === "check-in"} onClick={() => go("check-in")}>Check in</Button>}
      {x.start && <Button size="sm" loading={act.isPending && act.variables?.action === "start"} onClick={() => go("start")}>Start</Button>}
      {x.complete && <Button size="sm" loading={act.isPending && act.variables?.action === "complete"} onClick={() => go("complete")}>Complete</Button>}
      {x.noShow && <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.action === "no-show"} onClick={() => go("no-show")}>No-show</Button>}
      {x.proposeReschedule && <Button size="sm" variant="secondary" onClick={() => setDialog("propose")}>Propose new time</Button>}
      {a.proposal && x.withdrawProposal && <span className="text-sm text-muted">Waiting for the patient to answer a proposal for {fmtDateTime(a.proposal.startsAt, a.clinic.timezone, "en")} <Button size="sm" variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw</Button></span>}
      {a.viewerRole === "DOCTOR" && ["IN_PROGRESS", "COMPLETED"].includes(a.status) && <LinkButton href={`/doctor/visit/${a.id}`} variant="secondary" className="!px-3 !py-1.5">Visit notes</LinkButton>}
      {x.cancel && <Button size="sm" variant="ghost" onClick={() => setDialog("cancel")}>Cancel</Button>}
      {act.error && !dialog && <Alert tone="danger" className="w-full">{friendlyError(act.error, tEn)}</Alert>}

      <Modal open={dialog === "propose"} onClose={() => { setDialog(null); setSlot(null); }} title="Propose a new time">
        {doctor.isPending ? <p className="text-sm text-muted">Loading times…</p> : doctor.data ? (
          <div className="space-y-3">
            <Alert tone="info">The patient keeps their current time until they answer. If they decline, the appointment is cancelled and they are refunded in full. The proposed time is not held for them.</Alert>
            <SlotPicker doctorId={a.doctor.id} clinics={doctor.data.clinics.filter((c) => c.id === a.clinic.id)} onlyClinicId={a.clinic.id} offersOnline={doctor.data.offersOnline} fixedMode={a.mode} selected={slot} onPick={setSlot} />
            <TextAreaField label="Message to the patient (optional)" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            {propose.error && <Alert tone="danger">{friendlyError(propose.error, tEn)}</Alert>}
            <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => { setDialog(null); setSlot(null); }}>Back</Button><Button loading={propose.isPending} disabled={!slot} onClick={() => propose.mutate()}>Send proposal</Button></div>
          </div>
        ) : <Alert tone="danger">Could not load this doctor's times.</Alert>}
      </Modal>

      <Modal open={dialog === "reject" || dialog === "cancel"} onClose={() => setDialog(null)} title={dialog === "reject" ? "Decline this request" : "Cancel this appointment"}>
        <div className="space-y-3">
          {dialog === "cancel" && <Alert tone="warning">The patient is notified. If they paid online they are refunded in full.</Alert>}
          {dialog === "reject" && <Alert tone="info">The patient sees your reason. If they paid online they are refunded in full.</Alert>}
          <TextAreaField label={needReason ? "Reason (required)" : "Reason (optional)"} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} error={tooShort && reason ? "Please give at least 5 characters." : undefined} />
          {act.error && <Alert tone="danger">{friendlyError(act.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>Back</Button>
            <Button variant="danger" loading={act.isPending} disabled={tooShort} onClick={() => go(dialog === "reject" ? "reject" : "cancel", reason.trim() ? { reason: reason.trim() } : {})}>{dialog === "reject" ? "Decline request" : "Cancel appointment"}</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
