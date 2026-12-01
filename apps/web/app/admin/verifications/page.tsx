"use client";
import { Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { QueueItem, VerificationStatus } from "@/lib/types";
import { Alert, Badge, EmptyState, PageTitle, Pagination, Skeleton, Tabs, TableWrap, Td, Th } from "@/components/ui";

type Kind = "doctor" | "organization";
const STATUSES: (VerificationStatus | "")[] = ["", "SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED", "SUSPENDED"];

function Queue() {
  const [kind, setKind] = useState<Kind>(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("type") === "organization" ? "organization" : "doctor"));
  const [status, setStatus] = useState<string>("");
  const [page, setPage] = useState(1);
  // Without a status the server shows what is waiting (submitted and under review), oldest first.
  const q = useQuery({ queryKey: ["queue", kind, status, page], queryFn: () => apiPage<QueueItem[]>(`/admin/verifications${qs({ type: kind, status, page, pageSize: 20 })}`) });
  return (
    <div>
      <PageTitle sub="Oldest first. Open an item to read the documents and decide.">Verification queue</PageTitle>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Tabs label="Queue type" value={kind} onChange={(k) => { setKind(k); setPage(1); }} tabs={[{ id: "doctor", label: "Doctors" }, { id: "organization", label: "Organizations" }]} />
        <label className="ml-auto text-sm">Status <select className="ml-1 rounded-md border border-line bg-surface px-2 py-1.5" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>{STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace("_", " ").toLowerCase() : "Waiting for review"}</option>)}</select></label>
      </div>
      {q.isPending ? <Skeleton className="h-32" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title="Nothing in this queue" /> : (
        <>
          <TableWrap><thead><tr><Th>Name</Th><Th>Status</Th><Th>Last change</Th></tr></thead>
            <tbody>{q.data.rows.map((r) => <tr key={r.id}><Td><a className="font-medium text-primary underline" href={`/admin/verifications/${kind}/${r.id}`}>{r.displayName ?? r.name}</a></Td><Td><Badge tone={r.verificationStatus === "VERIFIED" ? "success" : r.verificationStatus === "REJECTED" || r.verificationStatus === "SUSPENDED" ? "danger" : "info"}>{r.verificationStatus.replace("_", " ").toLowerCase()}</Badge></Td><Td>{r.updatedAt ? fmtDateTime(r.updatedAt) : ""}</Td></tr>)}</tbody></TableWrap>
          <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
        </>
      )}
    </div>
  );
}
export default function VerificationsPage() { return <RequireAuth roles={["PLATFORM_ADMIN"]}><Suspense><Queue /></Suspense></RequireAuth>; }
