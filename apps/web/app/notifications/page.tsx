"use client";
import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiPage, post, qs } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { RequireAuth, useSession } from "@/lib/session";
import type { InboxItem, NotificationPrefs, Role } from "@/lib/types";
import { Alert, Badge, Button, Card, CheckField, EmptyState, PageTitle, Pagination, Section, Skeleton, useToast } from "@/components/ui";

/** Where a message points. Appointment links depend on who is reading: patients and doctors see different pages. */
function hrefFor(n: InboxItem, role: Role | undefined): string | null {
  if (n.complaintId) return `/support/${n.complaintId}`;
  if (!n.appointmentId) return null;
  if (role === "PATIENT") return n.template.startsWith("prescription_") ? `/prescriptions/${n.appointmentId}` : `/appointments/${n.appointmentId}`;
  if (role === "DOCTOR") return n.template === "review_received" ? "/doctor/reviews" : "/doctor";
  return null;
}

function Preferences() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ["notification-prefs"], queryFn: () => api<NotificationPrefs>("/notifications/preferences") });
  if (q.isPending) return <Skeleton className="h-28" />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, t)}</Alert>;
  return <PreferencesForm initial={q.data} />;
}

/** The boxes are held in local state so they flip in the same event as the click (a box that waits for the network looks broken), and go back if the server refuses. */
function PreferencesForm({ initial }: { initial: NotificationPrefs }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [p, setP] = useState(initial);
  const save = useMutation({
    mutationFn: (v: NotificationPrefs) => api<NotificationPrefs>("/notifications/preferences", { method: "PUT", body: JSON.stringify(v) }),
    onSuccess: (v) => { qc.setQueryData(["notification-prefs"], v); toast(t("notif.prefs.saved")); },
  });
  const set = (patch: Partial<NotificationPrefs>) => {
    const before = p, next = { ...p, ...patch };
    setP(next);
    save.mutate(next, { onError: () => setP(before) });
  };
  return (
    <Card>
      <p className="mb-3 text-sm text-muted">{t("notif.prefs.hint")}</p>
      <div className="space-y-3">
        <CheckField label={t("notif.prefs.email")} checked={p.emailEnabled} onChange={(e) => set({ emailEnabled: e.target.checked })} />
        <CheckField label={t("notif.prefs.sms")} checked={p.smsEnabled} onChange={(e) => set({ smsEnabled: e.target.checked })} />
        <CheckField label={t("notif.prefs.reminders")} checked={p.remindersEnabled} onChange={(e) => set({ remindersEnabled: e.target.checked })} />
      </div>
      {save.error && <Alert tone="danger" className="mt-3">{friendlyError(save.error, t)}</Alert>}
    </Card>
  );
}

function Inbox() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["inbox", page], refetchInterval: 30_000, queryFn: async () => { const r = await apiPage<InboxItem[]>(`/notifications${qs({ page, pageSize: 15 })}`); return { ...r, unread: Number(r.meta.unread ?? 0) }; } });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["inbox"] }); void qc.invalidateQueries({ queryKey: ["unread-count"] }); };
  const read = useMutation({ mutationFn: (id: string) => post(`/notifications/${id}/read`, {}), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: () => post("/notifications/read-all", {}), onSuccess: refresh });
  return (
    <div className="max-w-3xl">
      <PageTitle sub={t("notif.sub")} actions={q.data && q.data.unread > 0 ? <Button variant="secondary" loading={readAll.isPending} onClick={() => readAll.mutate()}>{t("notif.markAll")}</Button> : undefined}>{t("notif.title")}</PageTitle>
      <div aria-live="polite">
        {q.isPending ? <div aria-busy="true"><Skeleton className="h-20" /><Skeleton className="mt-3 h-20" /></div> : q.error ? <Alert tone="danger">{friendlyError(q.error, t)}</Alert> : q.data.rows.length === 0 ? <EmptyState title={t("notif.empty")} /> : (
          <>
            <p className="mb-2 text-sm text-muted">{t("notif.unread", { n: q.data.unread })}</p>
            <ul className="space-y-2">
              {q.data.rows.map((n) => {
                const href = hrefFor(n, user?.role);
                return (
                  <li key={n.id}>
                    <Card className={n.readAt ? "" : "border-primary/40 bg-primary/5"}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h2 className="font-medium text-secondary">{n.title} {!n.readAt && <Badge tone="info">{t("notif.new")}</Badge>}</h2>
                        <time className="text-xs text-muted" dateTime={n.createdAt}>{fmtDateTime(n.createdAt, undefined, locale)}</time>
                      </div>
                      <p className="mt-1 text-sm">{n.body}</p>
                      <div className="mt-2 flex gap-3 text-sm">
                        {href && <Link href={href} className="text-primary underline" onClick={() => !n.readAt && read.mutate(n.id)}>{t("notif.open")}</Link>}
                        {!n.readAt && <button type="button" className="text-primary underline" onClick={() => read.mutate(n.id)}>{t("notif.markRead")}</button>}
                      </div>
                    </Card>
                  </li>
                );
              })}
            </ul>
            <Pagination page={q.data.page.page} totalPages={q.data.page.totalPages} onPage={setPage} labels={{ prev: t("common.prev"), next: t("common.next"), of: t("common.of") }} />
          </>
        )}
      </div>
      <p className="mt-4 text-xs text-muted">{t("notif.english")}</p>
      <Section title={t("notif.prefs.title")}><Preferences /></Section>
    </div>
  );
}
export default function NotificationsPage() { return <RequireAuth><Inbox /></RequireAuth>; }
