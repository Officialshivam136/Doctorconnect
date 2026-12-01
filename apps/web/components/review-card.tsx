"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, del, patch, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import type { MyReview, ReviewState } from "@/lib/types";
import { Alert, Button, Card, Skeleton, TextAreaField, useToast } from "@/components/ui";
import { StarInput, Stars } from "@/components/stars";

/** The patient's review of a completed visit: write it, change it for a week, or delete it. */
export function ReviewCard({ appointmentId }: { appointmentId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["review", appointmentId];
  const q = useQuery({ queryKey: key, queryFn: () => api<ReviewState>(`/appointments/${appointmentId}/review`) });
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const done = (msg: string) => { setEditing(false); toast(msg); void qc.invalidateQueries({ queryKey: key }); };
  const create = useMutation({ mutationFn: () => post<MyReview>(`/appointments/${appointmentId}/review`, { rating, ...(comment.trim() && { comment: comment.trim() }) }), onSuccess: () => done(t("review.thanks")) });
  const update = useMutation({ mutationFn: () => patch<MyReview>(`/appointments/${appointmentId}/review`, { rating, comment: comment.trim() || null }), onSuccess: () => done(t("review.updated")) });
  const remove = useMutation({ mutationFn: () => del(`/appointments/${appointmentId}/review`), onSuccess: () => { setRating(0); setComment(""); done(t("review.deleted")); } });

  if (q.isPending) return <Skeleton className="mt-4 h-24" />;
  if (q.error || !q.data) return null; // a review is optional: never block the page on it
  const { review, canReview, canEdit } = q.data;
  const form = canReview || editing;
  const mutation = review ? update : create;

  return (
    <Card className="mt-4">
      <h2 className="font-semibold text-secondary">{review && !editing ? t("review.yours") : t("review.title")}</h2>
      {form ? (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
          <p className="text-sm text-muted">{t("review.hint")}</p>
          <StarInput label={t("review.rating")} value={rating} onChange={setRating} />
          <TextAreaField label={t("review.comment")} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />
          {mutation.error && <Alert tone="danger">{friendlyError(mutation.error, t)}</Alert>}
          <div className="flex gap-2">
            <Button type="submit" loading={mutation.isPending} disabled={rating < 1}>{review ? t("common.save") : t("review.submit")}</Button>
            {editing && <Button variant="secondary" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>}
          </div>
        </form>
      ) : review ? (
        <div className="mt-2 space-y-2">
          <Stars value={review.rating} />
          {review.comment && <p className="whitespace-pre-line text-sm">{review.comment}</p>}
          {review.status === "HIDDEN" && <Alert tone="warning">{t("review.hidden")}</Alert>}
          <div className="flex gap-2">
            {canEdit && <Button size="sm" variant="secondary" onClick={() => { setRating(review.rating); setComment(review.comment ?? ""); setEditing(true); }}>{t("review.edit")}</Button>}
            <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()}>{t("review.delete")}</Button>
          </div>
          {remove.error && <Alert tone="danger">{friendlyError(remove.error, t)}</Alert>}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted">{t("review.closed")}</p>
      )}
    </Card>
  );
}
