"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDate, rupees } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Earnings } from "@/lib/types";
import { Alert, Badge, Card, EmptyState, PageTitle, Skeleton, TableWrap, Td, Th } from "@/components/ui";

function Page() {
  const q = useQuery({ queryKey: ["earnings"], queryFn: () => api<Earnings>("/payments/earnings") });
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  const { totals: t, entries } = q.data;
  return (
    <div>
      <PageTitle sub={q.data.note}>Earnings</PageTitle>
      <div className="grid gap-3 sm:grid-cols-4">
        {([["Gross", t.grossPaise], ["Platform commission", t.commissionPaise], ["Your share", t.netPaise], ["Not yet paid out", t.pendingNetPaise]] as const).map(([label, v]) => (
          <Card key={label}><p className="text-sm text-muted">{label}</p><p className="text-xl font-semibold text-secondary">{rupees(v)}</p></Card>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">This is a record of what is owed to you for completed, online-paid visits. Payouts are not automated yet, so nothing here has been transferred to a bank account.</p>
      <div className="mt-6">
        {entries.length === 0 ? <EmptyState title="No completed online-paid visits yet" /> : (
          <TableWrap>
            <thead><tr><Th>Visit date</Th><Th>Gross</Th><Th>Commission</Th><Th>Your share</Th><Th>Status</Th></tr></thead>
            <tbody>{entries.map((e) => <tr key={e.id}><Td>{fmtDate(e.visitDate)}</Td><Td>{rupees(e.grossPaise)}</Td><Td>{rupees(e.commissionPaise)}</Td><Td>{rupees(e.netPaise)}</Td><Td><Badge tone={e.status === "SETTLED" ? "success" : "warning"}>{e.status === "SETTLED" ? "Paid out" : "Pending"}</Badge></Td></tr>)}</tbody>
          </TableWrap>
        )}
      </div>
    </div>
  );
}
export default function EarningsPage() { return <RequireAuth roles={["DOCTOR"]}><Page /></RequireAuth>; }
