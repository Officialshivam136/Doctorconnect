"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiPage, post, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDate } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { AdminReview } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, Modal, PageTitle, Pagination, Skeleton, Tabs, TextAreaField, useToast } from "@/components/ui";
import { Stars } from "@/components/stars";

type Tab = "reported" | "PUBLISHED" | "HIDDEN";

function Page() {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("reported");
  const [page, setPage] = useState(1);
  const [hiding, setHiding] = useState<AdminReview | null>(null);
  const [reason, setReason] = useState("");
  const q = useQuery({ queryKey: ["admin-reviews", tab, page], queryFn: () => apiPage<AdminReview[]>(`/admin/reviews${qs(tab === "reported" ? { reported: "true", status: "PUBLISHED", page, pageSize: 20 } : { status: tab, page, pageSize: 20 })}`) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-reviews"] }); };
  const hide = useMutation({ mutationFn: () => post(`/admin/reviews/${hiding!.id}/hide`, { reason: reason.trim() }), onSuccess: () => { setHiding(null); setReason(""); toast("Review hidden from the public"); refresh(); } });
  const publish = useMutation({ mutationFn: (id: string) => post(`/admin/reviews/${id}/publish`, {}), onSuccess: () => { toast("Done"); refresh(); } });
  return (
    <div className="max-w-4xl">
      <PageTitle sub="Honest low ratings stay. Hide a review only if it breaks the rules: abuse, personal or health details, or a visit that did not happen. Reviewers are not identified here.">Review moderation</PageTitle>
      <Tabs label="Reviews" value={tab} onChange={(v) => { setTab(v); setPage(1); }} tabs={[{ id: "reported", label: "Reported by doctors" }, { id: "PUBLISHED", label: "Published" }, { id: "HIDDEN", label: "Hidden" }]} />
      <div className="mt-4" aria-live="polite">
        {publish.error && <Alert tone="danger" className="mb-3">{friendlyError(publish.error, tEn)}</Alert>}
        {q.isPending ? <Skeleton className="h-32" /> : q.error ? <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert> : q.data.rows.length === 0 ? <EmptyState title={tab === "reported" ? "Nothing reported" : "Nothing here"} /> : (
          <>
            <ul className="space-y-3">
              {q.data.rows.map((r) => (
                <li key={r.id}>
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div><Stars value={r.rating} /><p className="text-xs text-muted">About {r.doctor.name} · visit on {fmtDate(r.visitDate)} · written {fmtDate(r.createdAt)}</p></div>
                      {r.status === "HIDDEN" ? <Badge tone="danger">hidden</Badge> : r.reportedAt ? <Badge tone="warning">reported</Badge> : <Badge tone="success">published</Badge>}
                    </div>
                    {r.comment ? <p className="mt-2 whitespace-pre-line text-sm">{r.comment}</p> : <p className="mt-2 text-sm text-muted">No comment.</p>}
                    {r.reportReason && <Alert tone="warning" className="mt-2">Doctor's report: {r.reportReason}</Alert>}
                    {r.hiddenReason && <Alert tone="danger" className="mt-2">Hidden because: {r.hiddenReason}</Alert>}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {r.status === "PUBLISHED" && <Button size="sm" variant="danger" onClick={() => setHiding(r)}>Hide</Button>}
                      {r.status === "PUBLISHED" && r.reportedAt && <Button size="sm" variant="secondary" loading={publish.isPending && publish.variables === r.id} onClick={() => publish.mutate(r.id)}>Keep it (dismiss report)</Button>}
                      {r.status === "HIDDEN" && <Button size="sm" variant="secondary" loading={publish.isPending && publish.variables === r.id} onClick={() => publish.mutate(r.id)}>Restore</Button>}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
          </>
        )}
      </div>
      <Modal open={!!hiding} onClose={() => setHiding(null)} title="Hide this review">
        <div className="space-y-3">
          <Alert tone="info">It stops counting towards the doctor's rating and is no longer shown. The patient cannot edit it back in. You can restore it later.</Alert>
          <TextAreaField label="Reason (recorded in the audit log)" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          {hide.error && <Alert tone="danger">{friendlyError(hide.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setHiding(null)}>Back</Button><Button variant="danger" loading={hide.isPending} disabled={reason.trim().length < 5} onClick={() => hide.mutate()}>Hide review</Button></div>
        </div>
      </Modal>
    </div>
  );
}
export default function ModerationPage() { return <RequireAuth roles={["PLATFORM_ADMIN"]}><Page /></RequireAuth>; }
