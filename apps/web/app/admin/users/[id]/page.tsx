"use client";
import { use, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth, SUPPORT_ROLES, useSession } from "@/lib/session";
import type { AdminUserDetail } from "@/lib/types";
import { Alert, Button, Card, EmptyState, LinkButton, Modal, PageTitle, Skeleton, TextAreaField, useToast } from "@/components/ui";
import { UserStatusBadge } from "@/components/user-bits";

type Upcoming = { asPatient: number; asDoctor: number };

function Detail({ id }: { id: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { user: me } = useSession();
  const [dialog, setDialog] = useState<null | "suspend">(null);
  const [reason, setReason] = useState("");
  const [after, setAfter] = useState<Upcoming | null>(null);
  const q = useQuery({ queryKey: ["admin-user", id], queryFn: () => api<AdminUserDetail>(`/admin/users/${id}`) });
  const done = () => { void qc.invalidateQueries({ queryKey: ["admin-user", id] }); void qc.invalidateQueries({ queryKey: ["admin-users"] }); };
  const suspend = useMutation({
    mutationFn: () => post<{ upcoming: Upcoming }>(`/admin/users/${id}/suspend`, { reason: reason.trim() }),
    onSuccess: (r) => { setDialog(null); setReason(""); setAfter(r.upcoming); toast("Account suspended. Their sessions have ended."); done(); },
  });
  const reinstate = useMutation({ mutationFn: () => post(`/admin/users/${id}/reinstate`, {}), onSuccess: () => { setAfter(null); toast("Account reinstated"); done(); } });

  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-40" /></div>;
  if (isNotFound(q.error)) return <EmptyState title="User not found" action={<LinkButton href="/admin/users">Users</LinkButton>} />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  const u = q.data;
  const canManage = me?.role === "PLATFORM_ADMIN" && u.role !== "PLATFORM_ADMIN" && u.id !== me.id;
  const open = u.counts.upcomingAsPatient + u.counts.upcomingAsDoctor;
  return (
    <div className="max-w-3xl">
      <PageTitle sub={u.role.replace("_", " ").toLowerCase()} actions={<UserStatusBadge status={u.status} />}>{u.fullName}</PageTitle>

      {after && (after.asPatient + after.asDoctor > 0) && (
        <Alert tone="warning" className="mb-4">This account still has {after.asDoctor > 0 ? `${after.asDoctor} upcoming appointment${after.asDoctor > 1 ? "s" : ""} as the doctor` : `${after.asPatient} upcoming appointment${after.asPatient > 1 ? "s" : ""}`}. They have <strong>not</strong> been cancelled. Decide what to do with each one.</Alert>
      )}
      {u.status === "SUSPENDED" && u.suspension && (
        <Alert tone="danger" className="mb-4">Suspended on {fmtDateTime(u.suspension.at)}{u.suspension.by ? ` by ${u.suspension.by}` : ""}. Reason: {u.suspension.reason ?? "none recorded"}.</Alert>
      )}

      <Card>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">Email</dt><dd>{u.email ?? "–"}</dd></div>
          <div><dt className="text-muted">Phone</dt><dd>{u.phone ?? "–"}</dd></div>
          <div><dt className="text-muted">Joined</dt><dd>{fmtDateTime(u.createdAt)}</dd></div>
          <div><dt className="text-muted">Last sign-in</dt><dd>{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "Never"}</dd></div>
          <div><dt className="text-muted">Two-step verification</dt><dd>{u.mfaEnabled ? "On" : "Off"}</dd></div>
          <div><dt className="text-muted">Language</dt><dd>{u.locale === "hi" ? "Hindi" : "English"}</dd></div>
        </dl>
      </Card>

      <Card className="mt-4">
        <h2 className="font-semibold text-secondary">Activity</h2>
        <dl className="mt-2 grid gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">Appointments, all time</dt><dd className="text-xl font-semibold">{u.counts.appointments}</dd></div>
          <div><dt className="text-muted">Upcoming</dt><dd className="text-xl font-semibold">{open}</dd></div>
          <div><dt className="text-muted">Support requests</dt><dd className="text-xl font-semibold">{u.counts.supportRequests}</dd></div>
        </dl>
      </Card>

      {u.doctor && (
        <Card className="mt-4">
          <h2 className="font-semibold text-secondary">Doctor profile</h2>
          <p className="mt-1 text-sm">{u.doctor.displayName} · verification: {u.doctor.verificationStatus.toLowerCase().replace("_", " ")} · {u.doctor.publiclyBookable ? "shown to patients" : "not shown to patients"}</p>
          {me?.role === "PLATFORM_ADMIN" && <Link className="text-sm text-primary underline" href={`/admin/verifications/doctor/${u.doctor.id}`}>Open verification packet</Link>}
        </Card>
      )}
      {u.organizations.length > 0 && (
        <Card className="mt-4">
          <h2 className="font-semibold text-secondary">Organizations</h2>
          <ul className="mt-1 text-sm">{u.organizations.map((o) => <li key={o.id}>{o.name} · {o.memberRole.toLowerCase()} · {o.verificationStatus.toLowerCase().replace("_", " ")}</li>)}</ul>
        </Card>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        {canManage && u.status !== "SUSPENDED" && <Button variant="danger" onClick={() => setDialog("suspend")}>Suspend account</Button>}
        {canManage && u.status === "SUSPENDED" && <Button loading={reinstate.isPending} onClick={() => reinstate.mutate()}>Reinstate account</Button>}
        <LinkButton href="/admin/users" variant="secondary">All users</LinkButton>
      </div>
      {reinstate.error && <Alert tone="danger" className="mt-3">{friendlyError(reinstate.error, tEn)}</Alert>}
      {me?.role === "SUPPORT_AGENT" && <p className="mt-3 text-xs text-muted">Only platform admins can suspend or reinstate accounts.</p>}

      <Modal open={dialog === "suspend"} onClose={() => setDialog(null)} title={`Suspend ${u.fullName}`}>
        <div className="space-y-3">
          <Alert tone="warning">They are signed out everywhere at once and cannot sign in. {u.doctor ? "The doctor disappears from search and cannot be booked. " : ""}Their existing appointments are <strong>not</strong> cancelled.</Alert>
          <TextAreaField label="Reason (recorded in the audit log)" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          {suspend.error && <Alert tone="danger">{friendlyError(suspend.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setDialog(null)}>Back</Button><Button variant="danger" loading={suspend.isPending} disabled={reason.trim().length < 5} onClick={() => suspend.mutate()}>Suspend</Button></div>
        </div>
      </Modal>
    </div>
  );
}
export default function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={SUPPORT_ROLES}><Detail id={id} /></RequireAuth>;
}
