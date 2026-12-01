"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiPage, post, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime, rupees } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { RefundRow } from "@/lib/types";
import { Alert, Badge, Button, EmptyState, PageTitle, Pagination, Skeleton, Tabs, TableWrap, Td, Th, useToast } from "@/components/ui";

type Tab = "FAILED" | "PENDING" | "PROCESSED";

function Page() {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("FAILED");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["refunds", tab, page], queryFn: () => apiPage<RefundRow[]>(`/admin/refunds${qs({ status: tab, page, pageSize: 20 })}`) });
  const retry = useMutation({ mutationFn: (id: string) => post<{ status: string }>(`/admin/refunds/${id}/retry`, {}), onSuccess: async (r) => { toast(r.status === "PROCESSED" ? "Refund paid" : `Refund is now ${r.status.toLowerCase()}`); await qc.invalidateQueries({ queryKey: ["refunds"] }); await qc.invalidateQueries({ queryKey: ["overview"] }); } });
  return (
    <div>
      <PageTitle sub="Refunds are paid automatically. A failed refund needs a person: the money is still with us.">Refunds</PageTitle>
      <Tabs label="Refund status" value={tab} onChange={(v) => { setTab(v); setPage(1); }} tabs={[{ id: "FAILED", label: "Failed" }, { id: "PENDING", label: "In progress" }, { id: "PROCESSED", label: "Paid" }]} />
      <div className="mt-4">
        {retry.error && <Alert tone="danger" className="mb-3">{friendlyError(retry.error, tEn)}</Alert>}
        {q.isPending ? <Skeleton className="h-32" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title={tab === "FAILED" ? "No failed refunds" : "Nothing here"} /> : (
          <>
            <TableWrap><thead><tr><Th>Created</Th><Th>Amount</Th><Th>Reason</Th><Th>Tries</Th><Th>Last error</Th><Th /></tr></thead>
              <tbody>{q.data.rows.map((r) => <tr key={r.id}><Td>{fmtDateTime(r.createdAt)}</Td><Td>{rupees(r.amountPaise)}</Td><Td>{r.reason?.replace("_", " ").toLowerCase()}</Td><Td>{r.attempts}</Td><Td className="max-w-xs text-xs text-muted">{r.lastError ?? ""}</Td><Td>{r.status === "FAILED" ? <Button size="sm" loading={retry.isPending && retry.variables === r.id} onClick={() => retry.mutate(r.id)}>Retry</Button> : <Badge tone={r.status === "PROCESSED" ? "success" : "warning"}>{r.status.toLowerCase()}</Badge>}</Td></tr>)}</tbody></TableWrap>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
          </>
        )}
        <p className="mt-4 text-xs text-muted">Retrying checks the payment gateway first, so it cannot refund the same payment twice.</p>
      </div>
    </div>
  );
}
export default function RefundsPage() { return <RequireAuth roles={["PLATFORM_ADMIN"]}><Page /></RequireAuth>; }
