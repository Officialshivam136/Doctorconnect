"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { tEn } from "@/lib/i18n";
import { RequireAuth, STAFF_ROLES, useSession } from "@/lib/session";
import type { Org } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, PageTitle, Skeleton, TextField } from "@/components/ui";

const TONE = { VERIFIED: "success", SUBMITTED: "info", UNDER_REVIEW: "info", DRAFT: "neutral", REJECTED: "danger", SUSPENDED: "danger" } as const;

function Orgs() {
  const router = useRouter();
  const qc = useQueryClient();
  const { user } = useSession();
  const [name, setName] = useState("");
  const q = useQuery({ queryKey: ["orgs"], queryFn: () => api<Org[]>("/organizations/mine") });
  const create = useMutation({ mutationFn: () => post<Org>("/organizations", { name: name.trim() }), onSuccess: async (o) => { await qc.invalidateQueries({ queryKey: ["orgs"] }); router.push(`/org/${o.id}`); } });
  const canCreate = user?.role === "CLINIC_ADMIN" || user?.role === "HOSPITAL_ADMIN";

  if (q.isPending) return <Skeleton className="h-32" />;
  if (q.error) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  return (
    <div className="max-w-3xl">
      <PageTitle sub="Clinics and hospitals you manage or work at.">Your organizations</PageTitle>
      {q.data.length === 0 ? <EmptyState title="You are not part of an organization yet">{canCreate ? "Register your clinic or hospital below, or ask an administrator to invite you." : "Ask your clinic or hospital administrator to send you an invitation."}</EmptyState> : (
        <ul className="space-y-3">{q.data.map((o) => <li key={o.id}><Card className="flex items-center justify-between gap-3"><div><a className="font-semibold text-secondary hover:underline" href={`/org/${o.id}`}>{o.name}</a><p className="text-sm text-muted">{o.type === "HOSPITAL" ? "Hospital" : "Clinic"} · your role: {o.memberRole.toLowerCase()}</p></div><Badge tone={TONE[o.verificationStatus]}>{o.verificationStatus.replace("_", " ").toLowerCase()}</Badge></Card></li>)}</ul>
      )}
      {canCreate && (
        <Card className="mt-6">
          <h2 className="font-semibold text-secondary">Register an organization</h2>
          <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <TextField className="min-w-60 flex-1" label="Name" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={120} required />
            <Button type="submit" loading={create.isPending} disabled={name.trim().length < 2}>Register</Button>
          </form>
          <p className="mt-2 text-xs text-muted">New organizations are not shown to patients until our team has reviewed them.</p>
          {create.error && <Alert tone="danger" className="mt-3">{friendlyError(create.error, tEn)}</Alert>}
        </Card>
      )}
    </div>
  );
}
export default function OrgPage() { return <RequireAuth roles={STAFF_ROLES}><Orgs /></RequireAuth>; }
