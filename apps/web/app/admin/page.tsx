"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Overview } from "@/lib/types";
import { Alert, Card, PageTitle, Section, Skeleton } from "@/components/ui";

const ATTENTION: [keyof Overview["attention"], string, string][] = [
  ["failedRefunds", "Failed refunds", "/admin/refunds"],
  ["refundsPendingOver30Min", "Refunds pending over 30 minutes", "/admin/refunds"],
  ["capturedPaymentsNotApplied", "Paid but not applied to a booking", "/admin/audit"],
  ["failedOutboxEvents", "Background events that gave up", "/admin/audit"],
  ["outboxEventsStuckOver5Min", "Background events waiting over 5 minutes", "/admin/audit"],
  ["notificationsQueuedOver15Min", "Notifications waiting over 15 minutes", "/admin/audit"],
  ["deadNotificationsLast7Days", "Notifications that could not be delivered (7 days)", "/admin/audit"],
];

function Page() {
  const q = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/admin/overview"), refetchInterval: 30_000 });
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, tEn)}</Alert>;
  const o = q.data;
  const problems = ATTENTION.filter(([k]) => o.attention[k] > 0);
  return (
    <div>
      <PageTitle sub={`Updated ${fmtDateTime(o.generatedAt)}`}>Operations</PageTitle>
      {problems.length === 0 ? <Alert tone="success">Nothing needs attention.</Alert> : <Alert tone="danger">{problems.length} item(s) need attention. Start with the ones marked below.</Alert>}
      <Section title="Waiting for review">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Card><p className="text-sm text-muted">Doctors</p><p className="text-2xl font-semibold text-secondary">{o.awaitingReview.doctors}</p><a className="text-sm text-primary underline" href="/admin/verifications?type=doctor">Open queue</a></Card>
          <Card><p className="text-sm text-muted">Organizations</p><p className="text-2xl font-semibold text-secondary">{o.awaitingReview.organizations}</p><a className="text-sm text-primary underline" href="/admin/verifications?type=organization">Open queue</a></Card>
          <Card><p className="text-sm text-muted">Open support requests</p><p className="text-2xl font-semibold text-secondary">{o.awaitingReview.supportRequests}</p><a className="text-sm text-primary underline" href="/admin/support">Open queue</a></Card>
          <Card><p className="text-sm text-muted">Reviews reported by doctors</p><p className="text-2xl font-semibold text-secondary">{o.awaitingReview.reportedReviews}</p><a className="text-sm text-primary underline" href="/admin/reviews">Open queue</a></Card>
          <Card><p className="text-sm text-muted">Bookings created today</p><p className="text-2xl font-semibold text-secondary">{o.bookingsCreatedToday}</p></Card>
        </div>
      </Section>
      <Section title="Health of background work">
        <ul className="grid gap-3 sm:grid-cols-2">{ATTENTION.map(([k, label, href]) => { const n = o.attention[k]; return (
          <li key={k}><Card className={n > 0 ? "border-red-200 bg-red-50" : ""}><div className="flex items-center justify-between gap-2"><span className="text-sm">{label}</span><span className={`text-xl font-semibold ${n > 0 ? "text-danger" : "text-secondary"}`}>{n}</span></div>{n > 0 && <a className="text-sm text-primary underline" href={href}>Investigate</a>}</Card></li>); })}</ul>
      </Section>
    </div>
  );
}
export default function AdminPage() { return <RequireAuth roles={["PLATFORM_ADMIN"]}><Page /></RequireAuth>; }
