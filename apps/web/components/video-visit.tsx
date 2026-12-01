"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";
import { Alert, Button, Card } from "@/components/ui";

export type VideoView = { state: "UNAVAILABLE" | "NOT_OPEN" | "WAITING_ROOM" | "READY" | "OPEN" | "ENDED"; opensAt: string; closesAt: string; doctorPresent: boolean; patientWaiting: boolean; role: "DOCTOR" | "PATIENT" };
type Join = VideoView & { joinUrl?: string };
type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

/**
 * The video visit panel for one online appointment. The server decides everything (who may join, when, whether the
 * doctor is in); this panel only shows that state and opens the personal join link it is given. A patient who arrives
 * first is held in the waiting room by the server: no link is issued until the doctor has entered.
 */
export function VideoVisit({ appointmentId, timezone, locale, t }: { appointmentId: string; timezone: string; locale: Locale; t: T }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["video", appointmentId], queryFn: () => api<VideoView>(`/appointments/${appointmentId}/video`), refetchInterval: 5000 });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["video", appointmentId] }); void qc.invalidateQueries({ queryKey: ["appointment", appointmentId] }); void qc.invalidateQueries({ queryKey: ["appointments"] }); };
  const join = useMutation({
    mutationFn: () => post<Join>(`/appointments/${appointmentId}/video/join`, {}),
    // Only ever open an https link, and without giving the new tab access to this one.
    onSuccess: (r) => { if (r.joinUrl && /^https:\/\//i.test(r.joinUrl)) window.open(r.joinUrl, "_blank", "noopener,noreferrer"); refresh(); },
  });
  const end = useMutation({ mutationFn: () => post<VideoView>(`/appointments/${appointmentId}/video/end`, {}), onSuccess: refresh });
  const v = q.data;
  if (!v || v.state === "UNAVAILABLE") return null;
  const doctor = v.role === "DOCTOR";
  const when = fmtDateTime(v.opensAt, timezone, locale);

  let body: React.ReactNode;
  if (v.state === "ENDED") body = <p className="text-sm">{t("video.ended")}</p>;
  else if (v.state === "NOT_OPEN") body = <p className="text-sm">{t("video.notOpen", { time: when })}</p>;
  else if (doctor) body = <p className="text-sm">{v.patientWaiting ? t("video.patientWaiting") : t("video.doctorOpen")}</p>;
  else if (v.state === "WAITING_ROOM") body = <p className="text-sm" role="status">{v.patientWaiting ? t("video.waiting") : t("video.waitingIntro")}</p>;
  else body = <p className="text-sm" role="status">{t("video.ready")}</p>;

  const canJoin = v.state === "OPEN" || v.state === "READY" || v.state === "WAITING_ROOM";
  return (
    <Card className="mt-4">
      <h2 className="font-semibold text-secondary">{t("video.title")}</h2>
      <div className="mt-1">{body}</div>
      {canJoin && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button loading={join.isPending} onClick={() => join.mutate()}>{v.state === "WAITING_ROOM" && v.patientWaiting ? t("video.checkAgain") : v.state === "WAITING_ROOM" ? t("video.enterWaiting") : t("video.join")}</Button>
          {doctor && v.doctorPresent && <Button variant="secondary" loading={end.isPending} onClick={() => end.mutate()}>{t("video.end")}</Button>}
        </div>
      )}
      {(join.error || end.error) && <Alert tone="danger" className="mt-3">{friendlyError(join.error ?? end.error, t)}</Alert>}
    </Card>
  );
}
