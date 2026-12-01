"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiRequestError, apiPage, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { rupees, todayIst } from "@/lib/format";
import { tEn } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { Appointment, DoctorMe, Earnings } from "@/lib/types";
import { Alert, Card, EmptyState, LinkButton, PageTitle, Section, Skeleton } from "@/components/ui";
import { AppointmentCard } from "@/components/appointment-bits";
import { VideoVisit } from "@/components/video-visit";
import { ProviderActions } from "@/components/provider-actions";

const STATUS_COPY: Record<string, { tone: "info" | "warning" | "success" | "danger"; text: string }> = {
  DRAFT: { tone: "info", text: "Your profile is a draft. Add your registration documents and a practice location, then submit it for review. Patients cannot book you until it is approved." },
  SUBMITTED: { tone: "info", text: "Your profile is submitted and waiting for review. You will be able to take bookings once it is approved." },
  UNDER_REVIEW: { tone: "info", text: "Your profile is being reviewed." },
  REJECTED: { tone: "danger", text: "Your profile was not approved. Open your profile to see what to fix, then submit again." },
  SUSPENDED: { tone: "danger", text: "Your profile is suspended and is not shown to patients. Existing appointments are kept. Contact support." },
};

function Dashboard() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["doctor-me"], queryFn: () => api<DoctorMe>("/doctors/me") });
  const noProfile = me.error instanceof ApiRequestError && me.error.status === 404;
  const verified = me.data?.verificationStatus === "VERIFIED";
  const list = (status: string, extra: Record<string, string | number> = {}) => apiPage<Appointment[]>(`/appointments${qs({ status, pageSize: 50, ...extra })}`);
  const requests = useQuery({ queryKey: ["doc-requests"], queryFn: () => list("PENDING_APPROVAL"), enabled: !!me.data });
  const upcoming = useQuery({ queryKey: ["doc-upcoming"], queryFn: () => list("CONFIRMED,CHECKED_IN,IN_PROGRESS", { from: new Date().toISOString() }), enabled: !!me.data });
  const recent = useQuery({ queryKey: ["doc-recent"], queryFn: () => list("COMPLETED", { from: new Date(Date.now() - 7 * 86_400_000).toISOString() }), enabled: !!me.data });
  const earnings = useQuery({ queryKey: ["earnings"], queryFn: () => api<Earnings>("/payments/earnings"), enabled: !!me.data });
  const refresh = () => { for (const k of ["doc-requests", "doc-upcoming", "doc-recent", "earnings"]) void qc.invalidateQueries({ queryKey: [k] }); };

  if (me.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-32" /></div>;
  if (noProfile) return <EmptyState title="Set up your doctor profile" action={<LinkButton href="/doctor/profile">Create profile</LinkButton>}>Tell patients who you are, add your registration documents and your practice location. Our team reviews every profile before it is shown.</EmptyState>;
  if (me.error || !me.data) return <Alert tone="danger">{friendlyError(me.error, tEn)}</Alert>;

  const today = todayIst();
  const todays = (upcoming.data?.rows ?? []).filter((a) => new Date(a.startsAt).toLocaleDateString("en-CA", { timeZone: a.clinic.timezone }) === today);
  const later = (upcoming.data?.rows ?? []).filter((a) => !todays.includes(a));
  const copy = STATUS_COPY[me.data.verificationStatus];
  return (
    <div>
      <PageTitle sub={me.data.displayName}>Today</PageTitle>
      {copy && <Alert tone={copy.tone} className="mb-4">{copy.text} <a className="underline" href="/doctor/profile">Open profile</a></Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card><p className="text-sm text-muted">Requests waiting</p><p className="text-2xl font-semibold text-secondary" aria-live="polite">{requests.data?.page.total ?? "–"}</p></Card>
        <Card><p className="text-sm text-muted">Today</p><p className="text-2xl font-semibold text-secondary">{upcoming.data ? todays.length : "–"}</p></Card>
        <Card><p className="text-sm text-muted">Online earnings, not yet paid out</p><p className="text-2xl font-semibold text-secondary">{earnings.data ? rupees(earnings.data.totals.pendingNetPaise) : "–"}</p><a className="text-xs text-primary underline" href="/doctor/earnings">Details</a></Card>
      </div>

      <Section title="Booking requests">
        {requests.isPending ? <Skeleton className="h-20" /> : (requests.data?.rows.length ?? 0) === 0 ? <EmptyState title="No requests waiting" /> : (
          <ul className="space-y-3">{requests.data!.rows.map((a) => <li key={a.id}><AppointmentCard a={a} who={a.patient?.name}>{a.reason && <p className="w-full text-sm text-muted">Reason given: {a.reason}</p>}<ProviderActions a={a} onDone={refresh} /></AppointmentCard></li>)}</ul>
        )}
      </Section>
      <Section title="Today's appointments">
        {upcoming.isPending ? <Skeleton className="h-20" /> : todays.length === 0 ? <EmptyState title="Nothing scheduled for today" /> : (
          <ul className="space-y-3">{todays.map((a) => <li key={a.id}><AppointmentCard a={a} who={a.patient?.name}>{a.reason && <p className="w-full text-sm text-muted">Reason given: {a.reason}</p>}<ProviderActions a={a} onDone={refresh} />{a.mode === "ONLINE" && ["CONFIRMED", "CHECKED_IN", "IN_PROGRESS"].includes(a.status) && <div className="w-full"><VideoVisit appointmentId={a.id} timezone={a.clinic.timezone} locale="en" t={tEn} /></div>}</AppointmentCard></li>)}</ul>
        )}
      </Section>
      <Section title="Recent visits">
        {recent.isPending ? <Skeleton className="h-20" /> : (recent.data?.rows.length ?? 0) === 0 ? <p className="text-sm text-muted">Completed visits from the last 7 days appear here, so you can write up visit notes.</p> : (
          <ul className="space-y-3">{recent.data!.rows.map((a) => <li key={a.id}><AppointmentCard a={a} who={a.patient?.name}><ProviderActions a={a} onDone={refresh} /></AppointmentCard></li>)}</ul>
        )}
      </Section>
      <Section title="Coming up">
        {later.length === 0 ? <p className="text-sm text-muted">{verified ? "No later appointments yet." : "Appointments appear here once your profile is approved."}</p> : (
          <ul className="space-y-3">{later.map((a) => <li key={a.id}><AppointmentCard a={a} who={a.patient?.name}><ProviderActions a={a} onDone={refresh} /></AppointmentCard></li>)}</ul>
        )}
      </Section>
    </div>
  );
}
export default function DoctorPage() { return <RequireAuth roles={["DOCTOR"]}><Dashboard /></RequireAuth>; }
