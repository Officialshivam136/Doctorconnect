"use client";
import { use, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { RequireAuth } from "@/lib/session";
import type { ComplaintDetail } from "@/lib/types";
import { Alert, Button, Card, EmptyState, LinkButton, PageTitle, Skeleton, TextAreaField } from "@/components/ui";
import { ComplaintStatusBadge, HELP_ROLES } from "@/components/support-bits";

function Thread({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const q = useQuery({ queryKey: ["complaint", id], queryFn: () => api<ComplaintDetail>(`/support/complaints/${id}`) });
  const reply = useMutation({
    mutationFn: () => post<ComplaintDetail>(`/support/complaints/${id}/messages`, { body: body.trim() }),
    onSuccess: (d) => { setBody(""); qc.setQueryData(["complaint", id], d); void qc.invalidateQueries({ queryKey: ["complaints"] }); },
  });
  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-64" /><Skeleton className="mt-4 h-40" /></div>;
  if (isNotFound(q.error)) return <EmptyState title={t("common.loadError")} action={<LinkButton href="/support">{t("support.back")}</LinkButton>} />;
  if (q.error || !q.data) return <Alert tone="danger">{friendlyError(q.error, t)}</Alert>;
  const c = q.data;
  return (
    <div className="max-w-3xl">
      <PageTitle sub={t("support.ticket", { ticket: c.ticket })} actions={<ComplaintStatusBadge status={c.status} />}>{c.subject}</PageTitle>
      <ol className="space-y-3" aria-label={c.subject}>
        {c.messages.map((m) => (
          <li key={m.id} className={m.from === "YOU" ? "" : "pl-6"}>
            <Card className={m.from === "YOU" ? "" : "border-primary/40 bg-primary/5"}>
              <div className="flex flex-wrap justify-between gap-2 text-xs text-muted"><span className="font-medium text-secondary">{m.from === "YOU" ? t("support.you") : t("support.team")}</span><time dateTime={m.createdAt}>{fmtDateTime(m.createdAt, undefined, locale)}</time></div>
              <p className="mt-1 whitespace-pre-line text-sm">{m.body}</p>
            </Card>
          </li>
        ))}
      </ol>
      {c.status === "CLOSED" ? <Alert tone="info" className="mt-4">{t("support.closed")}</Alert> : (
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); reply.mutate(); }}>
          <TextAreaField label={t("support.reply")} hint={c.status === "RESOLVED" ? t("support.reopenHint") : undefined} rows={4} value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} />
          {reply.error && <Alert tone="danger">{friendlyError(reply.error, t)}</Alert>}
          <div className="flex gap-2"><Button type="submit" loading={reply.isPending} disabled={!body.trim()}>{t("support.send")}</Button><LinkButton href="/support" variant="secondary">{t("support.back")}</LinkButton></div>
        </form>
      )}
    </div>
  );
}
export default function ComplaintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <RequireAuth roles={[...HELP_ROLES]}><Thread id={id} /></RequireAuth>;
}
