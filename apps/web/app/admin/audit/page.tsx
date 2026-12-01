"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { AuditLog } from "@/lib/types";
import { Alert, EmptyState, PageTitle, Pagination, SelectField, Skeleton, TableWrap, Td, Th } from "@/components/ui";

const ENTITIES = ["", "Appointment", "Payment", "Refund", "Doctor", "Organization", "User", "PatientDependent"];

function Page() {
  const [entity, setEntity] = useState("");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["audit", entity, page], queryFn: () => apiPage<AuditLog[]>(`/admin/audit-logs${qs({ entity, page, pageSize: 25 })}`) });
  return (
    <div>
      <PageTitle sub="Who did what, and when. Entries cannot be edited. Reading this log is itself restricted to administrators.">Audit log</PageTitle>
      <SelectField className="mb-4 max-w-xs" label="Record type" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }}>{ENTITIES.map((e) => <option key={e} value={e}>{e || "All"}</option>)}</SelectField>
      {q.isPending ? <Skeleton className="h-40" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title="No entries" /> : (
        <>
          <TableWrap><thead><tr><Th>When</Th><Th>Action</Th><Th>Record</Th><Th>By</Th></tr></thead>
            <tbody>{q.data.rows.map((r) => <tr key={r.id}><Td className="whitespace-nowrap">{fmtDateTime(r.createdAt)}</Td><Td>{r.action}</Td><Td className="font-mono text-xs">{r.entity} {r.entityId?.slice(0, 8)}</Td><Td className="font-mono text-xs">{r.actorId ? r.actorId.slice(0, 8) : "system"}</Td></tr>)}</tbody></TableWrap>
          <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
        </>
      )}
    </div>
  );
}
export default function AuditPage() { return <RequireAuth roles={["PLATFORM_ADMIN"]}><Page /></RequireAuth>; }
