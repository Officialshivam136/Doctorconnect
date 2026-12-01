"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth, SUPPORT_ROLES } from "@/lib/session";
import type { ComplaintStatus, StaffComplaintRow } from "@/lib/types";
import { Alert, Button, EmptyState, PageTitle, Pagination, SelectField, Skeleton, Tabs, TableWrap, Td, TextField, Th } from "@/components/ui";
import { ComplaintStatusBadge } from "@/components/support-bits";

type Tab = ComplaintStatus | "ALL";

function Page() {
  const [tab, setTab] = useState<Tab>("OPEN");
  const [assigned, setAssigned] = useState("");
  const [ticket, setTicket] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ["staff-complaints", tab, assigned, applied, page],
    queryFn: () => apiPage<StaffComplaintRow[]>(`/admin/complaints${qs({ status: tab === "ALL" ? undefined : tab, assigned, ticket: applied.replace(/\D/g, "") || undefined, page, pageSize: 20 })}`),
  });
  return (
    <div>
      <PageTitle sub="Oldest waiting first. Open a request to reply, leave an internal note, or change its status.">Support requests</PageTitle>
      <Tabs label="Status" value={tab} onChange={(v) => { setTab(v); setPage(1); }} tabs={[{ id: "OPEN", label: "Open" }, { id: "IN_PROGRESS", label: "In progress" }, { id: "RESOLVED", label: "Resolved" }, { id: "CLOSED", label: "Closed" }, { id: "ALL", label: "All" }]} />
      <form className="my-4 grid gap-3 sm:grid-cols-[12rem_12rem_auto] sm:items-end" role="search" onSubmit={(e) => { e.preventDefault(); setApplied(ticket); setPage(1); }}>
        <SelectField label="Assigned" value={assigned} onChange={(e) => { setAssigned(e.target.value); setPage(1); }}><option value="">Anyone</option><option value="me">Me</option><option value="unassigned">Unassigned</option></SelectField>
        <TextField label="Request number" value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="DC-123" />
        <Button type="submit" variant="secondary">Find</Button>
      </form>
      <div aria-live="polite">
        {q.isPending ? <Skeleton className="h-40" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title="Nothing here" /> : (
          <>
            <TableWrap><thead><tr><Th>Request</Th><Th>From</Th><Th>Topic</Th><Th>Status</Th><Th>Assigned</Th><Th>Opened</Th></tr></thead>
              <tbody>{q.data.rows.map((c) => (
                <tr key={c.id}>
                  <Td><Link className="font-medium text-primary underline" href={`/admin/support/${c.id}`}>{c.subject}</Link><br /><span className="text-xs text-muted">{c.ticket}</span></Td>
                  <Td>{c.filer.name}<br /><span className="text-xs text-muted">{c.filer.role.replace("_", " ").toLowerCase()}</span></Td>
                  <Td className="text-xs">{c.category.toLowerCase()}</Td>
                  <Td><ComplaintStatusBadge status={c.status} /></Td>
                  <Td className="text-xs">{c.assignedTo?.name ?? "Unassigned"}</Td>
                  <Td className="text-xs text-muted">{fmtDateTime(c.createdAt)}</Td>
                </tr>
              ))}</tbody></TableWrap>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
          </>
        )}
      </div>
    </div>
  );
}
export default function SupportQueuePage() { return <RequireAuth roles={SUPPORT_ROLES}><Page /></RequireAuth>; }
