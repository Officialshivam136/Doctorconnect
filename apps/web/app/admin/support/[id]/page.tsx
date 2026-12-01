"use client";
import { use, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth, SUPPORT_ROLES } from "@/lib/session";
import type { ComplaintStatus, StaffComplaintDetail } from "@/lib/types";
import { Alert, Badge, Button, Card, CheckField, EmptyState, LinkButton, PageTitle, SelectField, Skeleton, TextAreaField, useToast } from "@/components/ui";
import { ComplaintStatusBadge } from "@/components/support-bits";

function Thread({ id }: { id: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const key = ["staff-complaint", id];
  const q = useQuery({ queryKey: key, queryFn: () => api<StaffComplaintDetail>(`/admin/complaints/${id}`) });
  const store = (d: StaffComplaintDetail) => { qc.setQueryData(key, d); void qc.invalidateQueries({ queryKey: ["staff-complaints"] }); };
  const reply = useMutation({ mutationFn: () => post<StaffComplaintDetail>(`/admin/complaints/${id}/messages`, { body: body.trim(), internal }), onSuccess: (d) => { setBody(""); store(d); toast(internal ? "Note added" : "Reply sent. They have been notified."); } });
  const update = useMutation({ mutationFn: (v: { status?: ComplaintStatus; assignToMe?: boolean }) => api<StaffComplaintDetail>(`/admin/complaints/${id}`, { method: "PATCH", body: JSON.stringify(v) }), onSuccess: (d) => { store(d); toast("Updated"); } });

  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-40" /></div>;
  if (isNotFound(q.error)) return <EmptyState title="Request not found" action={<LinkButton href="/admin/support">Support requests</LinkButton>} />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  const c = q.data;
  const closed = c.status === "CLOSED";
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <div>
        <PageTitle sub={`${c.ticket} · ${c.category.toLowerCase()} · opened ${fmtDateTime(c.createdAt)}`} actions={<ComplaintStatusBadge status={c.status} />}>{c.subject}</PageTitle>
        <ol className="space-y-3" aria-label="Conversation">
          {c.messages.map((m) => (
            <li key={m.id}>
              <Card className={m.internal ? "border-amber-300 bg-amber-50" : m.fromFiler ? "" : "border-primary/40 bg-primary/5"}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                  <span className="flex items-center gap-2 font-medium text-secondary">{m.authorName}{m.internal && <Badge tone="warning">internal note, not shown to them</Badge>}</span>
                  <time dateTime={m.createdAt}>{fmtDateTime(m.createdAt)}</time>
                </div>
                <p className="mt-1 whitespace-pre-line text-sm">{m.body}</p>
              </Card>
            </li>
          ))}
        </ol>
        {closed ? <Alert tone="info" className="mt-4">This request is closed.</Alert> : (
          <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); reply.mutate(); }}>
            <TextAreaField label={internal ? "Internal note" : "Reply to " + c.filer.name} rows={4} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
            <CheckField label="Internal note (only staff see it, and they are not notified)" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
            {reply.error && <Alert tone="danger">{friendlyError(reply.error, tEn)}</Alert>}
            <Button type="submit" loading={reply.isPending} disabled={!body.trim()}>{internal ? "Add note" : "Send reply"}</Button>
          </form>
        )}
      </div>

      <aside className="space-y-4" aria-label="Details">
        <Card>
          <h2 className="font-semibold text-secondary">From</h2>
          <p className="mt-1 text-sm">{c.filer.name}</p>
          <p className="text-xs text-muted">{c.filer.role.replace("_", " ").toLowerCase()} · {c.filer.status.toLowerCase()}</p>
          <p className="mt-1 text-xs">{c.filer.email ?? ""}{c.filer.email && c.filer.phone ? <br /> : null}{c.filer.phone ?? ""}</p>
          <Link className="mt-2 inline-block text-sm text-primary underline" href={`/admin/users/${c.filer.id}`}>Open account</Link>
        </Card>
        {c.appointment && (
          <Card>
            <h2 className="font-semibold text-secondary">About a visit</h2>
            <p className="mt-1 text-sm">{c.appointment.doctorName}</p>
            <p className="text-xs text-muted">{fmtDateTime(c.appointment.startsAt)} · {c.appointment.status.toLowerCase().replace("_", " ")}</p>
          </Card>
        )}
        <Card className="space-y-3">
          <h2 className="font-semibold text-secondary">Handling</h2>
          <p className="text-sm">Assigned to: {c.assignedTo?.name ?? "nobody"}</p>
          <Button size="sm" variant="secondary" loading={update.isPending && !!update.variables?.assignToMe} onClick={() => update.mutate({ assignToMe: true })}>Assign to me</Button>
          <SelectField label="Status" value={c.status} disabled={update.isPending} onChange={(e) => update.mutate({ status: e.target.value as ComplaintStatus })}>
            <option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="RESOLVED">Resolved (they are told)</option><option value="CLOSED">Closed (final)</option>
          </SelectField>
          {update.error && <Alert tone="danger">{friendlyError(update.error, tEn)}</Alert>}
        </Card>
        <LinkButton href="/admin/support" variant="secondary" className="w-full">All requests</LinkButton>
      </aside>
    </div>
  );
}
export default function StaffComplaintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={SUPPORT_ROLES}><Thread id={id} /></RequireAuth>;
}
