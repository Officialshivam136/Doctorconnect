"use client";
import { use, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime, rupees } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Clinic, Credential, VerificationStatus } from "@/lib/types";
import { Alert, Badge, Button, Card, CheckField, EmptyState, PageTitle, Section, Skeleton, TextAreaField, useToast } from "@/components/ui";

type Action = "start" | "approve" | "reject" | "suspend" | "reinstate";
type Hist = { id: string; status: VerificationStatus; notes: string | null; createdAt: string };
type DoctorPacket = { doctor: { id: string; displayName: string; bio: string | null; yearsExperience: number; languages: string[]; consultationFeePaise: number; verificationStatus: VerificationStatus; publiclyBookable: boolean; specializations: { specialization: { nameEn: string } }[]; clinics: { clinic: Clinic }[]; user: { email: string | null; phone: string | null } }; credentials: (Credential & { downloadUrl: string | null })[]; history: Hist[] };
type OrgPacket = { id: string; name: string; type: string; verificationStatus: VerificationStatus; clinics: Clinic[]; members: { id: string; role: string; user: { fullName: string; email: string | null } }[]; history: Hist[] };

const ACTIONS: Record<VerificationStatus, Action[]> = { DRAFT: [], SUBMITTED: ["start", "reject"], UNDER_REVIEW: ["approve", "reject"], VERIFIED: ["suspend"], REJECTED: [], SUSPENDED: ["reinstate"] };
const LABEL: Record<Action, string> = { start: "Start review", approve: "Approve", reject: "Reject", suspend: "Suspend", reinstate: "Reinstate" };
const NEED: Record<Action, number> = { start: 0, approve: 20, reject: 5, suspend: 5, reinstate: 0 };
const HINT: Partial<Record<Action, string>> = { approve: "Record what you verified: for example the register you checked and the registration number. At least 20 characters. This is kept in the audit trail.", reject: "Say what the applicant must fix. They will see this.", suspend: "Say why. Existing appointments are not cancelled automatically; you will see how many are affected." };

function Review({ kind, id }: { kind: "doctor" | "organization"; id: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<Action | null>(null);
  const [notes, setNotes] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [affected, setAffected] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["review", kind, id], queryFn: () => api<DoctorPacket | OrgPacket>(`/admin/${kind === "doctor" ? "doctors" : "organizations"}/${id}`) });
  const decide = useMutation({
    mutationFn: (a: Action) => post<{ affectedAppointments?: number }>(`/admin/${kind === "doctor" ? "doctors" : "organizations"}/${id}/review`, { action: a, ...(notes.trim() && { notes: notes.trim() }), confirm: a === "start" ? false : confirm }),
    onSuccess: async (r, a) => { setAffected(r.affectedAppointments ?? null); setAction(null); setNotes(""); setConfirm(false); toast(`${LABEL[a]}: done`); await qc.invalidateQueries({ queryKey: ["review", kind, id] }); await qc.invalidateQueries({ queryKey: ["queue"] }); },
  });
  if (q.isPending) return <Skeleton className="h-64" />;
  if (q.error || !q.data) return isNotFound(q.error) ? <EmptyState title="Not found" /> : <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;

  const isDoctor = kind === "doctor";
  const d = isDoctor ? (q.data as DoctorPacket) : null;
  const o = !isDoctor ? (q.data as OrgPacket) : null;
  const status = (d?.doctor.verificationStatus ?? o!.verificationStatus);
  const history = d?.history ?? o!.history;
  const min = action ? NEED[action] : 0;
  const ready = action !== null && (action === "start" || confirm) && notes.trim().length >= min;

  return (
    <div className="max-w-4xl">
      <PageTitle sub={isDoctor ? `${d!.doctor.user.email ?? d!.doctor.user.phone ?? ""}` : `${o!.type.toLowerCase()} · ${o!.members.length} member(s)`} actions={<Badge tone={status === "VERIFIED" ? "success" : status === "REJECTED" || status === "SUSPENDED" ? "danger" : "info"}>{status.replace("_", " ").toLowerCase()}</Badge>}>{d?.doctor.displayName ?? o!.name}</PageTitle>
      {affected !== null && <Alert tone="warning" className="mb-4">{affected} upcoming appointment(s) remain booked with this {kind}. They have not been cancelled. Contact the patients or ask the provider to cancel.</Alert>}

      {d && (
        <>
          <Card>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-muted">Specializations</dt><dd>{d.doctor.specializations.map((s) => s.specialization.nameEn).join(", ") || "None added"}</dd></div>
              <div><dt className="text-muted">Experience</dt><dd>{d.doctor.yearsExperience} years</dd></div>
              <div><dt className="text-muted">Fee</dt><dd>{rupees(d.doctor.consultationFeePaise)}</dd></div>
            </dl>
            {d.doctor.bio && <p className="mt-3 whitespace-pre-line text-sm">{d.doctor.bio}</p>}
          </Card>
          <Section title="Practice locations">{d.doctor.clinics.length === 0 ? <p className="text-sm text-danger">No practice location.</p> : <ul className="space-y-2">{d.doctor.clinics.map(({ clinic: c }) => <li key={c.id} className="rounded-md border border-line bg-surface p-3 text-sm">{c.name}, {c.addressLine}, {c.locality}, {c.city} {c.pincode}</li>)}</ul>}</Section>
          <Section title="Documents">
            {d.credentials.length === 0 ? <p className="text-sm text-danger">No documents uploaded.</p> : (
              <ul className="space-y-2">{d.credentials.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface p-3 text-sm">
                  <span>{c.type.replace("_", " ").toLowerCase()}{c.registrationNo ? ` · ${c.registrationNo}` : ""}{c.issuingBody ? ` · ${c.issuingBody}` : ""} <Badge tone={c.scanStatus === "CLEAN" ? "success" : "danger"}>{c.scanStatus === "CLEAN" ? "scan clean" : `scan: ${c.scanStatus.toLowerCase()}`}</Badge></span>
                  {c.downloadUrl ? <a className="text-primary underline" href={c.downloadUrl} target="_blank" rel="noopener noreferrer">Open (link expires shortly)</a> : <span className="text-muted">Not available: failed or pending the security scan</span>}
                </li>))}</ul>
            )}
            <p className="mt-2 text-xs text-muted">Opening documents is recorded in the audit log. Check the registration number against the issuing council&apos;s own register before approving: this system does not do that for you.</p>
          </Section>
        </>
      )}
      {o && (
        <>
          <Section title="Branches">{o.clinics.length === 0 ? <p className="text-sm text-danger">No branches.</p> : <ul className="space-y-2">{o.clinics.map((c) => <li key={c.id} className="rounded-md border border-line bg-surface p-3 text-sm">{c.name}, {c.addressLine}, {c.locality}, {c.city} {c.pincode}</li>)}</ul>}</Section>
          <Section title="Team"><ul className="space-y-1 text-sm">{o.members.map((m) => <li key={m.id}>{m.user.fullName} ({m.user.email}) · {m.role.toLowerCase()}</li>)}</ul></Section>
        </>
      )}

      <Section title="Decision">
        {ACTIONS[status].length === 0 ? <p className="text-sm text-muted">No action is available in this state.</p> : (
          <Card>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Decision">{ACTIONS[status].map((a) => <Button key={a} variant={a === "reject" || a === "suspend" ? "danger" : a === "approve" ? "primary" : "secondary"} onClick={() => { setAction(a); setConfirm(false); }} aria-pressed={action === a}>{LABEL[a]}</Button>)}</div>
            {action && (
              <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate(action); }}>
                {action !== "start" && <TextAreaField label={`Notes${min ? ` (at least ${min} characters)` : ""}`} hint={HINT[action]} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}
                {action !== "start" && <CheckField label={`I confirm I want to ${LABEL[action].toLowerCase()} this ${kind}.`} checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />}
                {decide.error && <Alert tone="danger">{friendlyError(decide.error, tEn)}</Alert>}
                <Button type="submit" loading={decide.isPending} disabled={!ready}>{LABEL[action]}</Button>
              </form>
            )}
          </Card>
        )}
      </Section>
      <Section title="History">{history.length === 0 ? <p className="text-sm text-muted">No earlier decisions.</p> : <ol className="space-y-2 text-sm">{history.map((h) => <li key={h.id} className="rounded-md border border-line bg-surface p-3"><span className="font-medium">{h.status.replace("_", " ").toLowerCase()}</span> · {fmtDateTime(h.createdAt)}{h.notes ? <p className="mt-1 text-muted">{h.notes}</p> : null}</li>)}</ol>}</Section>
    </div>
  );
}
export default function ReviewPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = use(params);
  return <RequireAuth roles={["PLATFORM_ADMIN"]}>{kind === "doctor" || kind === "organization" ? <Review kind={kind} id={id} /> : <EmptyState title="Not found" />}</RequireAuth>;
}
