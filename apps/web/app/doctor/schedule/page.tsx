"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiRequestError, del, patch, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime, hhmmToMin, minToHHMM, WEEKDAYS } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { DoctorMe, Leave, Rule } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, Modal, PageTitle, Section, SelectField, Skeleton, TextField, useToast } from "@/components/ui";

type RuleForm = { clinicId: string; weekday: number; startTime: string; endTime: string; slotMinutes: number; mode: "IN_PERSON" | "ONLINE" };

function Schedule() {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useQuery({ queryKey: ["doctor-me"], queryFn: () => api<DoctorMe>("/doctors/me") });
  const id = me.data?.id;
  const rules = useQuery({ queryKey: ["rules", id], queryFn: () => api<Rule[]>(`/availability/doctors/${id}/rules`), enabled: !!id });
  const leave = useQuery({ queryKey: ["leave", id], queryFn: () => api<Leave[]>(`/availability/doctors/${id}/leave`), enabled: !!id });
  const clinics = (me.data?.clinics ?? []).map((c) => c.clinic);
  const clinicName = (cid: string) => clinics.find((c) => c.id === cid)?.name ?? "Location";

  const [edit, setEdit] = useState<{ rule?: Rule } | null>(null);
  const blank: RuleForm = { clinicId: clinics[0]?.id ?? "", weekday: 1, startTime: "09:00", endTime: "13:00", slotMinutes: 15, mode: "IN_PERSON" };
  const [form, setForm] = useState<RuleForm>(blank);
  const openEdit = (rule?: Rule) => { setForm(rule ? { clinicId: rule.clinicId, weekday: rule.weekday, startTime: minToHHMM(rule.startMinute), endTime: rule.endMinute === 1440 ? "24:00" : minToHHMM(rule.endMinute), slotMinutes: rule.slotMinutes, mode: rule.mode } : { ...blank, clinicId: clinics[0]?.id ?? "" }); setEdit({ rule }); };
  const refreshRules = () => qc.invalidateQueries({ queryKey: ["rules", id] });

  const save = useMutation({
    mutationFn: () => edit?.rule ? patch(`/availability/doctors/${id}/rules/${edit.rule.id}`, { weekday: form.weekday, startTime: form.startTime, endTime: form.endTime, slotMinutes: form.slotMinutes, mode: form.mode }) : post(`/availability/doctors/${id}/rules`, form),
    onSuccess: async () => { setEdit(null); toast("Schedule saved"); await refreshRules(); },
  });
  const toggle = useMutation({ mutationFn: (r: Rule) => patch(`/availability/doctors/${id}/rules/${r.id}`, { active: !r.active }), onSuccess: refreshRules });
  const remove = useMutation({ mutationFn: (r: Rule) => del(`/availability/doctors/${id}/rules/${r.id}`), onSuccess: async () => { toast("Window removed"); await refreshRules(); } });

  // Leave. The API refuses leave over booked time unless told to cancel those bookings, so the doctor must see and confirm that.
  const [lv, setLv] = useState({ from: "", to: "", reason: "" });
  const [conflicts, setConflicts] = useState<number | null>(null);
  const toIso = (v: string) => new Date(`${v}:00+05:30`).toISOString(); // entered as Indian time
  const addLeave = useMutation({
    mutationFn: (cancelConflicting: boolean) => post<{ cancelled: number }>(`/availability/doctors/${id}/leave`, { startsAt: toIso(lv.from), endsAt: toIso(lv.to), ...(lv.reason.trim() && { reason: lv.reason.trim() }), cancelConflicting }),
    onSuccess: async (r) => { setConflicts(null); setLv({ from: "", to: "", reason: "" }); toast(r.cancelled ? `Leave added. ${r.cancelled} appointment(s) cancelled and refunded.` : "Leave added"); await qc.invalidateQueries({ queryKey: ["leave", id] }); },
    onError: (e) => { if (e instanceof ApiRequestError && e.code === "SCHEDULE_CONFLICT") setConflicts((e.error as unknown as { details?: { conflicts?: number } }).details?.conflicts ?? 1); },
  });
  const removeLeave = useMutation({ mutationFn: (l: Leave) => del(`/availability/doctors/${id}/leave/${l.id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["leave", id] }) });

  if (me.isPending) return <Skeleton className="h-40" />;
  if (me.error || !me.data) return <Alert tone="warning">Create your profile first. <a className="underline" href="/doctor/profile">Open profile</a></Alert>;
  if (clinics.length === 0) return <Alert tone="warning">Add a practice location before setting a schedule. <a className="underline" href="/doctor/profile">Open profile</a></Alert>;

  return (
    <div>
      <PageTitle sub="Patients can book only inside these windows. Times are Indian Standard Time." actions={<Button onClick={() => openEdit()}>Add window</Button>}>Schedule</PageTitle>
      <Alert tone="info" className="mb-4">Changing your weekly schedule never cancels appointments that are already booked.</Alert>
      {rules.isPending ? <Skeleton className="h-40" /> : (rules.data?.length ?? 0) === 0 ? <EmptyState title="No windows yet" action={<Button onClick={() => openEdit()}>Add your first window</Button>}>Add the days and hours you see patients.</EmptyState> : (
        <div className="grid gap-3 md:grid-cols-2">
          {WEEKDAYS.map((name, wd) => {
            const day = (rules.data ?? []).filter((r) => r.weekday === wd).sort((a, b) => a.startMinute - b.startMinute);
            return (
              <Card key={name}>
                <h2 className="font-semibold text-secondary">{name}</h2>
                {day.length === 0 ? <p className="mt-1 text-sm text-muted">Not available</p> : <ul className="mt-2 space-y-2">{day.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>{minToHHMM(r.startMinute)}–{r.endMinute === 1440 ? "24:00" : minToHHMM(r.endMinute)} · {r.mode === "ONLINE" ? "Online" : clinicName(r.clinicId)} · {r.slotMinutes} min {!r.active && <Badge tone="warning">Paused</Badge>}</span>
                    <span className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => openEdit(r)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => toggle.mutate(r)}>{r.active ? "Pause" : "Resume"}</Button><Button size="sm" variant="ghost" onClick={() => remove.mutate(r)}>Remove</Button></span>
                  </li>))}</ul>}
              </Card>
            );
          })}
        </div>
      )}
      {(toggle.error || remove.error) && <Alert tone="danger" className="mt-3">{friendlyError(toggle.error ?? remove.error, tEn)}</Alert>}

      <Section title="Time off">
        <Card>
          <form className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); addLeave.mutate(false); }}>
            <TextField label="From" type="datetime-local" value={lv.from} onChange={(e) => setLv({ ...lv, from: e.target.value })} required />
            <TextField label="Until" type="datetime-local" value={lv.to} min={lv.from} onChange={(e) => setLv({ ...lv, to: e.target.value })} required />
            <TextField label="Reason (private)" value={lv.reason} maxLength={200} onChange={(e) => setLv({ ...lv, reason: e.target.value })} />
            <Button type="submit" loading={addLeave.isPending && conflicts === null} disabled={!lv.from || !lv.to}>Add</Button>
          </form>
          {addLeave.error && conflicts === null && <Alert tone="danger" className="mt-3">{friendlyError(addLeave.error, tEn)}</Alert>}
        </Card>
        {(leave.data?.length ?? 0) > 0 && <ul className="mt-3 space-y-2">{leave.data!.map((l) => <li key={l.id} className="flex items-center justify-between rounded-md border border-line bg-surface px-3 py-2 text-sm"><span>{fmtDateTime(l.startsAt)} → {fmtDateTime(l.endsAt)}{l.reason ? ` · ${l.reason}` : ""}</span><Button size="sm" variant="ghost" onClick={() => removeLeave.mutate(l)}>Remove</Button></li>)}</ul>}
      </Section>

      <Modal open={conflicts !== null} onClose={() => setConflicts(null)} title="Appointments fall inside this time off">
        <p className="text-sm">{conflicts} booked appointment(s) overlap this period. You can keep the booking and choose different dates, or cancel them now. Patients are told, and anyone who paid online is refunded in full.</p>
        {addLeave.error && conflicts !== null && !(addLeave.error instanceof ApiRequestError && addLeave.error.code === "SCHEDULE_CONFLICT") && <Alert tone="danger" className="mt-3">{friendlyError(addLeave.error, tEn)}</Alert>}
        <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" onClick={() => setConflicts(null)}>Choose other dates</Button><Button variant="danger" loading={addLeave.isPending} onClick={() => addLeave.mutate(true)}>Cancel {conflicts} appointment(s) and add leave</Button></div>
      </Modal>

      <Modal open={edit !== null} onClose={() => setEdit(null)} title={edit?.rule ? "Edit window" : "Add window"}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <SelectField label="Day" value={form.weekday} onChange={(e) => setForm({ ...form, weekday: Number(e.target.value) })}>{WEEKDAYS.map((n, i) => <option key={n} value={i}>{n}</option>)}</SelectField>
          {!edit?.rule && <SelectField label="Location" value={form.clinicId} onChange={(e) => setForm({ ...form, clinicId: e.target.value })}>{clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>}
          <div className="grid grid-cols-2 gap-3"><TextField label="From" type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} required /><TextField label="Until" type="time" value={form.endTime === "24:00" ? "23:59" : form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} required /></div>
          <div className="grid grid-cols-2 gap-3">
            <SelectField label="Visit type" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as RuleForm["mode"] })}><option value="IN_PERSON">In person</option>{me.data.offersOnline && <option value="ONLINE">Online</option>}</SelectField>
            <SelectField label="Slot length" value={form.slotMinutes} onChange={(e) => setForm({ ...form, slotMinutes: Number(e.target.value) })}>{[10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}</SelectField>
          </div>
          {hhmmToMin(form.endTime) <= hhmmToMin(form.startTime) && <Alert tone="warning">The end time must be after the start time.</Alert>}
          {save.error && <Alert tone="danger">{friendlyError(save.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button type="submit" loading={save.isPending} disabled={hhmmToMin(form.endTime) <= hhmmToMin(form.startTime)}>Save</Button></div>
        </form>
      </Modal>
    </div>
  );
}
export default function SchedulePage() { return <RequireAuth roles={["DOCTOR"]}><Schedule /></RequireAuth>; }
