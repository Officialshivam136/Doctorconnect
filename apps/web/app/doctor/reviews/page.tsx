"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiPage, post, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDate } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { DoctorReviews } from "@/lib/types";
import { Alert, Badge, Button, Card, EmptyState, Modal, PageTitle, Pagination, Skeleton, TextAreaField, useToast } from "@/components/ui";
import { Stars } from "@/components/stars";

function Distribution({ s }: { s: DoctorReviews["summary"] }) {
  return (
    <ul className="mt-3 space-y-1" aria-label="Ratings breakdown">
      {([5, 4, 3, 2, 1] as const).map((n) => {
        const c = s.distribution[String(n) as "1"];
        return (
          <li key={n} className="flex items-center gap-2 text-sm">
            <span className="w-14 text-muted">{n} star{n > 1 ? "s" : ""}</span>
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-line" aria-hidden="true"><span className="block h-full bg-amber-500" style={{ width: s.count ? `${(c / s.count) * 100}%` : 0 }} /></span>
            <span className="w-8 text-right tabular-nums">{c}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Page() {
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [reporting, setReporting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const q = useQuery({ queryKey: ["doctor-reviews", page], queryFn: () => apiPage<DoctorReviews>(`/reviews/mine${qs({ page, pageSize: 10 })}`) });
  const report = useMutation({
    mutationFn: () => post(`/reviews/${reporting}/report`, { reason: reason.trim() }),
    onSuccess: () => { setReporting(null); setReason(""); toast("Reported. A moderator will take a look."); void qc.invalidateQueries({ queryKey: ["doctor-reviews"] }); },
  });
  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-48" /><Skeleton className="mt-4 h-40" /></div>;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  const { summary, reviews } = q.data.rows;
  return (
    <div className="max-w-3xl">
      <PageTitle sub="What patients said after their visits. You cannot see who wrote a review.">Your reviews</PageTitle>
      {summary.count === 0 ? <EmptyState title="No reviews yet">Patients can review a visit for 30 days after it is completed. Only reviews you see here count towards your public rating.</EmptyState> : (
        <>
          <Card>
            <div className="flex flex-wrap items-center gap-4">
              <p className="text-4xl font-semibold text-secondary">{summary.average?.toFixed(1)}</p>
              <div><Stars value={summary.average ?? 0} /><p className="text-sm text-muted">{summary.count} review{summary.count > 1 ? "s" : ""}</p></div>
            </div>
            <Distribution s={summary} />
          </Card>
          <ul className="mt-4 space-y-3">
            {reviews.map((r) => (
              <li key={r.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <Stars value={r.rating} />
                    <p className="text-xs text-muted">Visit on {fmtDate(r.visitDate)}</p>
                  </div>
                  {r.comment && <p className="mt-2 whitespace-pre-line text-sm">{r.comment}</p>}
                  <div className="mt-2 flex items-center gap-2">
                    {r.reported ? <Badge tone="warning">Reported, waiting for a moderator</Badge> : <Button size="sm" variant="ghost" onClick={() => setReporting(r.id)}>Report this review</Button>}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: "Previous", next: "Next", of: "of" }} />
        </>
      )}
      <Modal open={!!reporting} onClose={() => setReporting(null)} title="Report this review">
        <div className="space-y-3">
          <Alert tone="info">Report a review only if it breaks our rules, for example abuse, a personal detail, or a visit that did not happen. A moderator decides; honest low ratings stay.</Alert>
          <TextAreaField label="What is wrong with it?" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          {report.error && <Alert tone="danger">{friendlyError(report.error, tEn)}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setReporting(null)}>Back</Button><Button loading={report.isPending} disabled={reason.trim().length < 5} onClick={() => report.mutate()}>Send report</Button></div>
        </div>
      </Modal>
    </div>
  );
}
export default function DoctorReviewsPage() { return <RequireAuth roles={["DOCTOR"]}><Page /></RequireAuth>; }
