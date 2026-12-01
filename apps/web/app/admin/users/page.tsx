"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth, SUPPORT_ROLES } from "@/lib/session";
import type { AdminUserRow } from "@/lib/types";
import { Alert, Button, EmptyState, PageTitle, Pagination, SelectField, Skeleton, TableWrap, Td, TextField, Th } from "@/components/ui";
import { UserStatusBadge } from "@/components/user-bits";

const ROLES = ["PATIENT", "DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN", "RECEPTIONIST", "SUPPORT_AGENT", "PLATFORM_ADMIN"];

function Page() {
  const [draft, setDraft] = useState({ q: "", role: "", status: "" });
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const searched = applied.q.trim().length >= 2 || !!applied.role || !!applied.status;
  const q = useQuery({ queryKey: ["admin-users", applied, page], queryFn: () => apiPage<AdminUserRow[]>(`/admin/users${qs({ q: applied.q.trim() || undefined, role: applied.role, status: applied.status, page, pageSize: 20 })}`) });
  return (
    <div>
      <PageTitle sub="Find an account by name, email or phone. You see who someone is and the state of their account, never their health information.">Users</PageTitle>
      <form className="mb-4 grid gap-3 sm:grid-cols-[1fr_12rem_12rem_auto] sm:items-end" role="search" onSubmit={(e) => { e.preventDefault(); setApplied(draft); setPage(1); }}>
        <TextField label="Name, email or phone" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} hint="At least 2 characters" />
        <SelectField label="Role" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })}><option value="">Any</option>{ROLES.map((r) => <option key={r} value={r}>{r.replace("_", " ").toLowerCase()}</option>)}</SelectField>
        <SelectField label="Status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}><option value="">Any</option><option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option><option value="PENDING_VERIFICATION">Pending verification</option></SelectField>
        <Button type="submit" disabled={draft.q.trim().length === 1}>Search</Button>
      </form>
      <div aria-live="polite">
        {q.isPending ? <Skeleton className="h-40" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title={searched ? "No one matches" : "No accounts"} /> : (
          <>
            <TableWrap><thead><tr><Th>Name</Th><Th>Contact</Th><Th>Role</Th><Th>Status</Th><Th>Last sign-in</Th></tr></thead>
              <tbody>{q.data.rows.map((u) => (
                <tr key={u.id}>
                  <Td><Link className="font-medium text-primary underline" href={`/admin/users/${u.id}`}>{u.fullName}</Link></Td>
                  <Td className="text-xs">{u.email ?? ""}<br />{u.phone ?? ""}</Td>
                  <Td>{u.role.replace("_", " ").toLowerCase()}</Td>
                  <Td><UserStatusBadge status={u.status} /></Td>
                  <Td className="text-xs text-muted">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "Never"}</Td>
                </tr>
              ))}</tbody></TableWrap>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
          </>
        )}
      </div>
    </div>
  );
}
export default function UsersPage() { return <RequireAuth roles={SUPPORT_ROLES}><Page /></RequireAuth>; }
