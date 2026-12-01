"use client";
import { use, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Appointment, Medicine, PrescriptionState } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, LinkButton, PageTitle, Skeleton, TextAreaField, TextField, useToast } from "@/components/ui";

const MAX_MEDICINES = 20;
type Row = Required<Medicine>;
const blank = (): Row => ({ name: "", dosage: "", frequency: "", duration: "", instructions: "" });
const clean = (s: string) => s.trim() || undefined;

function Editor({ appointment: a, state }: { appointment: Appointment; state: PrescriptionState }) {
  const qc = useQueryClient();
  const toast = useToast();
  const p = state.prescription;
  const [diagnosis, setDiagnosis] = useState(p?.diagnosis ?? "");
  const [advice, setAdvice] = useState(p?.advice ?? "");
  const [followUpOn, setFollowUpOn] = useState(p?.followUpOn ?? "");
  const [privateNotes, setPrivateNotes] = useState(p?.privateNotes ?? "");
  const [meds, setMeds] = useState<Row[]>(p?.medicines.length ? p.medicines.map((m) => ({ ...blank(), ...m })) : []);
  const issued = p?.status === "ISSUED";
  const locked = !state.canEdit;

  const payload = () => ({
    diagnosis: clean(diagnosis), advice: clean(advice), followUpOn: followUpOn || undefined, privateNotes: clean(privateNotes),
    medicines: meds.filter((m) => m.name.trim()).map((m) => ({ name: m.name.trim(), dosage: clean(m.dosage), frequency: clean(m.frequency), duration: clean(m.duration), instructions: clean(m.instructions) })),
  });
  const store = (d: PrescriptionState) => { qc.setQueryData(["visit-note", a.id], d); void qc.invalidateQueries({ queryKey: ["doc-recent"] }); };
  const save = useMutation({ mutationFn: () => api<PrescriptionState>(`/appointments/${a.id}/prescription`, { method: "PUT", body: JSON.stringify(payload()) }), onSuccess: (d) => { store(d); toast(issued ? "Correction saved. The patient has been told." : "Draft saved. The patient cannot see it yet."); } });
  const issue = useMutation({
    mutationFn: async () => { await api(`/appointments/${a.id}/prescription`, { method: "PUT", body: JSON.stringify(payload()) }); return post<PrescriptionState>(`/appointments/${a.id}/prescription/issue`, {}); },
    onSuccess: (d) => { store(d); toast("Issued. The patient has been notified."); },
  });
  const setMed = (i: number, patch: Partial<Row>) => setMeds((m) => m.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const err = save.error ?? issue.error;
  const empty = !diagnosis.trim() && !advice.trim() && !meds.some((m) => m.name.trim());

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {locked && <Alert tone="warning">{issued ? "This summary was issued more than 24 hours ago, so it is now a fixed record and can no longer be changed." : "A visit summary can only be written once the visit has started, and for 7 days after it ends."}</Alert>}
      {issued && !locked && <Alert tone="info">Issued to the patient. You can correct it for 24 hours after issuing; each correction notifies the patient.</Alert>}

      <Card className="space-y-3">
        <h2 className="font-semibold text-secondary">Shared with the patient once issued</h2>
        <TextField label="Diagnosis" maxLength={500} value={diagnosis} disabled={locked} onChange={(e) => setDiagnosis(e.target.value)} />
        <fieldset className="space-y-3" disabled={locked}>
          <legend className="text-sm font-medium text-ink">Medicines</legend>
          {meds.length === 0 && <p className="text-sm text-muted">No medicines added.</p>}
          {meds.map((m, i) => (
            <div key={i} className="rounded-md border border-line p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <TextField label="Medicine" maxLength={120} value={m.name} onChange={(e) => setMed(i, { name: e.target.value })} />
                <TextField label="Dose" maxLength={60} value={m.dosage} onChange={(e) => setMed(i, { dosage: e.target.value })} />
                <TextField label="How often" maxLength={60} value={m.frequency} onChange={(e) => setMed(i, { frequency: e.target.value })} />
                <TextField label="For how long" maxLength={60} value={m.duration} onChange={(e) => setMed(i, { duration: e.target.value })} />
              </div>
              <TextField className="mt-2" label="Instructions" maxLength={200} value={m.instructions} onChange={(e) => setMed(i, { instructions: e.target.value })} />
              <Button size="sm" variant="ghost" className="mt-1" onClick={() => setMeds((x) => x.filter((_, j) => j !== i))} aria-label={`Remove medicine ${i + 1}`}>Remove</Button>
            </div>
          ))}
          <Button size="sm" variant="secondary" disabled={meds.length >= MAX_MEDICINES} onClick={() => setMeds((x) => [...x, blank()])}>Add a medicine</Button>
        </fieldset>
        <TextAreaField label="Advice" maxLength={2000} rows={4} value={advice} disabled={locked} onChange={(e) => setAdvice(e.target.value)} />
        <TextField label="Follow-up on" type="date" value={followUpOn} disabled={locked} onChange={(e) => setFollowUpOn(e.target.value)} />
      </Card>

      <Card>
        <h2 className="font-semibold text-secondary">Your private notes</h2>
        <p className="mb-2 text-sm text-muted">Only you can see these. They are never shown to the patient, clinic staff or support.</p>
        <TextAreaField label="Private notes" maxLength={4000} rows={4} value={privateNotes} disabled={locked} onChange={(e) => setPrivateNotes(e.target.value)} />
      </Card>

      {err && <Alert tone="danger">{friendlyError(err, tEn)}</Alert>}
      <div className="flex flex-wrap gap-2">
        {issued ? (
          <Button type="submit" loading={save.isPending} disabled={locked || empty}>Save correction</Button>
        ) : (
          <>
            <Button type="submit" variant="secondary" loading={save.isPending} disabled={locked}>Save draft</Button>
            <Button loading={issue.isPending} disabled={locked || empty} onClick={() => issue.mutate()}>Issue to patient</Button>
          </>
        )}
        <LinkButton href="/doctor" variant="ghost">Back to today</LinkButton>
      </div>
    </form>
  );
}

function Page({ id }: { id: string }) {
  const appt = useQuery({ queryKey: ["appointment", id], queryFn: () => api<Appointment>(`/appointments/${id}`) });
  const note = useQuery({ queryKey: ["visit-note", id], queryFn: () => api<PrescriptionState>(`/appointments/${id}/prescription`), gcTime: 0, staleTime: 0 });
  if (appt.isPending || note.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-64" /></div>;
  if (isNotFound(appt.error) || isNotFound(note.error)) return <EmptyState title="Appointment not found" action={<LinkButton href="/doctor">Back to today</LinkButton>} />;
  if (appt.error || note.error || !appt.data || !note.data) return <Alert tone="danger">{friendlyError(appt.error ?? note.error, tEn)}</Alert>;
  const a = appt.data, s = note.data.prescription?.status;
  return (
    <div className="max-w-3xl">
      <PageTitle sub={`${fmtDateTime(a.startsAt, a.clinic.timezone, "en")} · ${a.mode === "ONLINE" ? "Online" : a.clinic.name}`} actions={s ? <Badge tone={s === "ISSUED" ? "success" : "warning"}>{s === "ISSUED" ? `Issued (version ${note.data.prescription!.version})` : "Draft, not shared"}</Badge> : undefined}>Visit notes for {a.patient?.name ?? "patient"}</PageTitle>
      <Editor key={`${note.data.prescription?.id ?? "new"}-${note.data.prescription?.version ?? 0}`} appointment={a} state={note.data} />
    </div>
  );
}
export default function VisitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={["DOCTOR"]}><Page id={id} /></RequireAuth>;
}
