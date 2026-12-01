"use client";
import { use, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiPage, del, patch, post, qs } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDate } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth, STAFF_ROLES } from "@/lib/session";
import type { Appointment, Clinic, Invite, Member, Org, OrgDoctor } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, Modal, PageTitle, Pagination, SelectField, Skeleton, Tabs, TableWrap, Td, TextField, Th, useToast } from "@/components/ui";
import { AppointmentCard } from "@/components/appointment-bits";
import { ProviderActions } from "@/components/provider-actions";

type Tab = "appointments" | "branches" | "doctors" | "team";
const TONE = { VERIFIED: "success", SUBMITTED: "info", UNDER_REVIEW: "info", DRAFT: "neutral", REJECTED: "danger", SUSPENDED: "danger" } as const;
const VIEWS = { requests: "PENDING_APPROVAL", today: "CONFIRMED,CHECKED_IN,IN_PROGRESS", history: "COMPLETED,NO_SHOW,CANCELLED,REJECTED,EXPIRED" } as const;

function Appointments({ org }: { org: Org }) {
  const qc = useQueryClient();
  const [view, setView] = useState<keyof typeof VIEWS>("requests");
  const [clinicId, setClinicId] = useState("");
  const [page, setPage] = useState(1);
  const clinics = useQuery({ queryKey: ["org-clinics", org.id], queryFn: () => api<Clinic[]>(`/organizations/${org.id}/clinics`) });
  const q = useQuery({ queryKey: ["org-appts", org.id, view, clinicId, page], queryFn: () => apiPage<Appointment[]>(`/appointments${qs({ organizationId: org.id, status: VIEWS[view], clinicId, page, pageSize: 10, ...(view === "today" && { from: new Date().toISOString() }) })}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["org-appts"] });
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Tabs label="Appointment views" value={view} onChange={(v) => { setView(v); setPage(1); }} tabs={[{ id: "requests", label: "Requests" }, { id: "today", label: "Upcoming" }, { id: "history", label: "History" }]} />
        <SelectField className="ml-auto min-w-48" label="Branch" value={clinicId} onChange={(e) => { setClinicId(e.target.value); setPage(1); }}><option value="">All branches</option>{(clinics.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>
      </div>
      {q.isPending ? <Skeleton className="h-24" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title="Nothing here" /> : (
        <>
          <ul className="space-y-3">{q.data.rows.map((a) => <li key={a.id}><AppointmentCard a={a} who={`${a.patient?.name ?? "Patient"} with ${a.doctor.name}`}><ProviderActions a={a} onDone={refresh} /></AppointmentCard></li>)}</ul>
          <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
        </>
      )}
      <p className="mt-4 text-xs text-muted">Front-desk staff see who is coming and when. The visit reason is shared only with the patient and the treating doctor.</p>
    </div>
  );
}

const blank = { name: "", addressLine: "", locality: "", city: "Noida", state: "Uttar Pradesh", pincode: "", phone: "" };
function Branches({ org, manage }: { org: Org; manage: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [edit, setEdit] = useState<{ id?: string } | null>(null);
  const [f, setF] = useState(blank);
  const q = useQuery({ queryKey: ["org-clinics", org.id], queryFn: () => api<Clinic[]>(`/organizations/${org.id}/clinics`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["org-clinics", org.id] });
  const save = useMutation({
    mutationFn: () => { const body = { ...f, phone: f.phone.trim() || undefined }; return edit?.id ? patch(`/organizations/${org.id}/clinics/${edit.id}`, body) : post(`/organizations/${org.id}/clinics`, body); },
    onSuccess: async () => { setEdit(null); toast("Branch saved"); await refresh(); },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/organizations/${org.id}/clinics/${id}`), onSuccess: async () => { toast("Branch removed"); await refresh(); } });
  const open = (c?: Clinic) => { setF(c ? { name: c.name, addressLine: c.addressLine, locality: c.locality, city: c.city, state: c.state, pincode: c.pincode, phone: c.phone ?? "" } : blank); setEdit({ id: c?.id }); };
  const valid = f.name.trim().length >= 2 && f.addressLine.trim().length >= 3 && f.locality.trim().length >= 2 && /^\d{6}$/.test(f.pincode);
  return (
    <div>
      {manage && <div className="mb-3 flex justify-end"><Button onClick={() => open()}>Add branch</Button></div>}
      {q.isPending ? <Skeleton className="h-24" /> : (q.data?.length ?? 0) === 0 ? <EmptyState title="No branches yet">Add the address where patients visit.</EmptyState> : (
        <ul className="space-y-3">{q.data!.map((c) => <li key={c.id}><Card className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-medium">{c.name}</p><p className="text-sm text-muted">{c.addressLine}, {c.locality}, {c.city} {c.pincode}</p></div>{manage && <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => open(c)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => remove.mutate(c.id)}>Remove</Button></div>}</Card></li>)}</ul>
      )}
      {remove.error && <Alert tone="danger" className="mt-3">{friendlyError(remove.error, tEn)}</Alert>}
      <Modal open={edit !== null} onClose={() => setEdit(null)} title={edit?.id ? "Edit branch" : "Add branch"}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <TextField label="Branch name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          <TextField label="Address" value={f.addressLine} onChange={(e) => setF({ ...f, addressLine: e.target.value })} required />
          <div className="grid grid-cols-2 gap-3"><TextField label="Area / sector" value={f.locality} onChange={(e) => setF({ ...f, locality: e.target.value })} required /><TextField label="PIN code" inputMode="numeric" maxLength={6} value={f.pincode} onChange={(e) => setF({ ...f, pincode: e.target.value })} required /></div>
          <div className="grid grid-cols-2 gap-3"><TextField label="City" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} required /><TextField label="State" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} required /></div>
          {save.error && <Alert tone="danger">{friendlyError(save.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button type="submit" loading={save.isPending} disabled={!valid}>Save</Button></div>
        </form>
      </Modal>
    </div>
  );
}

function Doctors({ org, manage }: { org: Org; manage: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["org-doctors", org.id], queryFn: () => api<OrgDoctor[]>(`/organizations/${org.id}/doctors`) });
  const detach = useMutation({ mutationFn: (r: OrgDoctor) => del(`/organizations/${org.id}/clinics/${r.clinic.id}/doctors/${r.doctor.id}`), onSuccess: async () => { toast("Doctor removed from the branch"); await qc.invalidateQueries({ queryKey: ["org-doctors", org.id] }); } });
  if (q.isPending) return <Skeleton className="h-24" />;
  return (
    <div>
      <Alert tone="info" className="mb-3">To add a doctor, invite them by email from the Team tab and choose their branch. Doctors are shown to patients only after our team approves their own profile.</Alert>
      {(q.data?.length ?? 0) === 0 ? <EmptyState title="No doctors yet" /> : (
        <TableWrap><thead><tr><Th>Doctor</Th><Th>Branch</Th><Th>Review</Th><Th>Bookable</Th>{manage && <Th />}</tr></thead>
          <tbody>{q.data!.map((r) => <tr key={`${r.clinic.id}-${r.doctor.id}`}><Td>{r.doctor.displayName}</Td><Td>{r.clinic.name}</Td><Td><Badge tone={TONE[r.doctor.verificationStatus]}>{r.doctor.verificationStatus.replace("_", " ").toLowerCase()}</Badge></Td><Td>{r.doctor.publiclyBookable ? "Yes" : "No"}</Td>{manage && <Td><Button size="sm" variant="ghost" onClick={() => detach.mutate(r)}>Remove</Button></Td>}</tr>)}</tbody></TableWrap>
      )}
      {detach.error && <Alert tone="danger" className="mt-3">{friendlyError(detach.error, tEn)}</Alert>}
    </div>
  );
}

function Team({ org }: { org: Org }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [inv, setInv] = useState({ email: "", role: "RECEPTIONIST", clinicId: "" });
  const members = useQuery({ queryKey: ["org-members", org.id], queryFn: () => api<Member[]>(`/organizations/${org.id}/members`) });
  const invites = useQuery({ queryKey: ["org-invites", org.id], queryFn: () => api<Invite[]>(`/organizations/${org.id}/invites`) });
  const clinics = useQuery({ queryKey: ["org-clinics", org.id], queryFn: () => api<Clinic[]>(`/organizations/${org.id}/clinics`) });
  const send = useMutation({ mutationFn: () => post(`/organizations/${org.id}/invites`, { email: inv.email.trim(), role: inv.role, ...(inv.clinicId && { clinicId: inv.clinicId }) }), onSuccess: async () => { toast("Invitation sent by email"); setInv({ ...inv, email: "" }); await qc.invalidateQueries({ queryKey: ["org-invites", org.id] }); } });
  const revoke = useMutation({ mutationFn: (id: string) => del(`/organizations/${org.id}/invites/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["org-invites", org.id] }) });
  const removeMember = useMutation({ mutationFn: (userId: string) => del(`/organizations/${org.id}/members/${userId}`), onSuccess: async () => { toast("Member removed"); await qc.invalidateQueries({ queryKey: ["org-members", org.id] }); } });
  return (
    <div className="space-y-6">
      <Card>
        <h2 className="font-semibold text-secondary">Invite someone</h2>
        <form className="mt-3 grid gap-3 sm:grid-cols-[1fr_10rem_12rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <TextField label="Email" type="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} required />
          <SelectField label="Role" value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}><option value="RECEPTIONIST">Front desk</option><option value="DOCTOR">Doctor</option><option value="ADMIN">Administrator</option></SelectField>
          <SelectField label="Branch (optional)" value={inv.clinicId} onChange={(e) => setInv({ ...inv, clinicId: e.target.value })}><option value="">Any</option>{(clinics.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>
          <Button type="submit" loading={send.isPending} disabled={!inv.email.includes("@")}>Send</Button>
        </form>
        <p className="mt-2 text-xs text-muted">The invitation link goes only to that email address and works once, for 7 days.</p>
        {send.error && <Alert tone="danger" className="mt-3">{friendlyError(send.error, tEn)}</Alert>}
      </Card>
      {(invites.data?.length ?? 0) > 0 && <div><h2 className="mb-2 font-semibold text-secondary">Pending invitations</h2><ul className="space-y-2">{invites.data!.map((i) => <li key={i.id} className="flex items-center justify-between rounded-md border border-line bg-surface px-3 py-2 text-sm"><span>{i.email} · {i.role.toLowerCase()} · expires {fmtDate(i.expiresAt)}</span><Button size="sm" variant="ghost" onClick={() => revoke.mutate(i.id)}>Revoke</Button></li>)}</ul></div>}
      <div>
        <h2 className="mb-2 font-semibold text-secondary">Members</h2>
        {members.isPending ? <Skeleton className="h-20" /> : (
          <TableWrap><thead><tr><Th>Name</Th><Th>Email</Th><Th>Role</Th><Th /></tr></thead>
            <tbody>{(members.data ?? []).map((m) => <tr key={m.id}><Td>{m.user.fullName}</Td><Td>{m.user.email}</Td><Td>{m.role.toLowerCase()}</Td><Td>{m.role !== "OWNER" && <Button size="sm" variant="ghost" onClick={() => removeMember.mutate(m.userId)}>Remove</Button>}</Td></tr>)}</tbody></TableWrap>
        )}
        {removeMember.error && <Alert tone="danger" className="mt-3">{friendlyError(removeMember.error, tEn)}</Alert>}
      </div>
    </div>
  );
}

function OrgPageInner({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("appointments");
  const org = useQuery({ queryKey: ["org", orgId], queryFn: () => api<Org>(`/organizations/${orgId}`) });
  const submit = useMutation({ mutationFn: () => post(`/organizations/${orgId}/submit`, {}), onSuccess: async () => { toast("Submitted for review"); await qc.invalidateQueries({ queryKey: ["org", orgId] }); } });
  if (org.isPending) return <Skeleton className="h-40" />;
  if (org.error || !org.data) return isNotFound(org.error) ? <EmptyState title="Organization not found" /> : <Alert tone="danger">{friendlyError(org.error, tEn)}</Alert>;
  const o = org.data;
  const manage = o.memberRole === "OWNER" || o.memberRole === "ADMIN";
  const tabs: { id: Tab; label: string }[] = [{ id: "appointments", label: "Appointments" }, ...(manage ? [{ id: "branches" as const, label: "Branches" }, { id: "doctors" as const, label: "Doctors" }, { id: "team" as const, label: "Team" }] : [])];
  return (
    <div>
      <PageTitle sub={`${o.type === "HOSPITAL" ? "Hospital" : "Clinic"} · your role: ${o.memberRole.toLowerCase()}`} actions={<Badge tone={TONE[o.verificationStatus]}>{o.verificationStatus.replace("_", " ").toLowerCase()}</Badge>}>{o.name}</PageTitle>
      {o.verificationStatus !== "VERIFIED" && (
        <Alert tone={o.verificationStatus === "REJECTED" || o.verificationStatus === "SUSPENDED" ? "danger" : "info"} className="mb-4">
          {o.verificationStatus === "DRAFT" || o.verificationStatus === "REJECTED" ? "This organization is not shown to patients yet. Add a branch, then submit it for review." : o.verificationStatus === "SUSPENDED" ? "This organization is suspended. Existing appointments are kept; contact support." : "Our team is reviewing this organization."}
          {manage && (o.verificationStatus === "DRAFT" || o.verificationStatus === "REJECTED") && <Button size="sm" className="ml-3" loading={submit.isPending} onClick={() => submit.mutate()}>Submit for review</Button>}
          {submit.error && <span className="ml-2 text-danger">{friendlyError(submit.error, tEn)}</span>}
        </Alert>
      )}
      <Tabs label="Organization sections" value={tab} onChange={setTab} tabs={tabs} />
      <div className="mt-5">
        {tab === "appointments" && <Appointments org={o} />}
        {tab === "branches" && <Branches org={o} manage={manage} />}
        {tab === "doctors" && <Doctors org={o} manage={manage} />}
        {tab === "team" && <Team org={o} />}
      </div>
    </div>
  );
}
export default function OrgDetailPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = use(params);
  return <RequireAuth roles={STAFF_ROLES}><OrgPageInner orgId={orgId} /></RequireAuth>;
}
