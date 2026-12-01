import type { Consultation, PrismaClient } from "@prisma/client";
import { AppError, forbidden, notFound } from "../../platform/errors.js";
import type { Logger } from "../../platform/logger.js";
import { minutes } from "../../platform/time.js";
import { VideoError, type VideoProvider } from "../../adapters/video.js";
import type { AuditService } from "../audit/audit.service.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { Appt } from "../appointments/appointments.repository.js";

export type VideoConfig = { ONLINE_CONSULTS_ENABLED: boolean; VIDEO_JOIN_EARLY_MINUTES: number; VIDEO_JOIN_GRACE_MINUTES: number };

/**
 * What a participant sees. The waiting room is a rule, not a screen: a patient never receives a token until the
 * doctor has entered, so nobody sits in an unattended room, and a token can only be obtained by the two people on the visit.
 *   UNAVAILABLE  the appointment is not one that can be held (cancelled, expired, not yet confirmed, ...)
 *   NOT_OPEN     too early; opensAt says when
 *   WAITING_ROOM patient only: the doctor has not entered yet
 *   READY        patient only: the doctor is in, join now
 *   OPEN         doctor only: the room can be opened
 *   ENDED        the visit is over or the window has closed
 */
export type VideoState = "UNAVAILABLE" | "NOT_OPEN" | "WAITING_ROOM" | "READY" | "OPEN" | "ENDED";
export type VideoView = { state: VideoState; opensAt: string; closesAt: string; doctorPresent: boolean; patientWaiting: boolean; role: "DOCTOR" | "PATIENT" };
export type VideoJoin = VideoView & { joinUrl?: string };

const JOINABLE = ["CONFIRMED", "CHECKED_IN", "IN_PROGRESS"] as const;

export class ConsultationsService {
  constructor(
    private prisma: PrismaClient,
    private appts: AppointmentsService,
    private video: VideoProvider,
    private audit: AuditService,
    private cfg: VideoConfig,
    private logger: Logger,
    private clock: () => Date = () => new Date(),
  ) {}

  private async load(userId: string, id: string) {
    if (!this.cfg.ONLINE_CONSULTS_ENABLED) throw new AppError("MODE_NOT_OFFERED", 409, "Online consultations are not available yet.");
    const { a, v } = await this.appts.participantFor(userId, id);
    if (a.mode !== "ONLINE" || (v !== "DOCTOR" && v !== "PATIENT")) throw notFound("Appointment not found");
    const c = await this.prisma.consultation.findUnique({ where: { appointmentId: a.id } });
    return { a, role: v, c };
  }

  private window(a: Appt) {
    return { opensAt: new Date(a.startsAt.getTime() - minutes(this.cfg.VIDEO_JOIN_EARLY_MINUTES)), closesAt: new Date(a.endsAt.getTime() + minutes(this.cfg.VIDEO_JOIN_GRACE_MINUTES)) };
  }

  private view(a: Appt, role: "DOCTOR" | "PATIENT", c: Consultation | null, now: Date): VideoView {
    const { opensAt, closesAt } = this.window(a);
    const doctorPresent = !!c?.doctorJoinedAt && c.status !== "ENDED";
    const patientWaiting = c?.status === "WAITING";
    const base = { opensAt: opensAt.toISOString(), closesAt: closesAt.toISOString(), doctorPresent, patientWaiting, role };
    let state: VideoState;
    if (a.status === "COMPLETED" || c?.status === "ENDED") state = "ENDED";
    else if (!(JOINABLE as readonly string[]).includes(a.status)) state = "UNAVAILABLE";
    else if (now < opensAt) state = "NOT_OPEN";
    else if (now > closesAt) state = "ENDED";
    else if (role === "DOCTOR") state = "OPEN";
    else state = doctorPresent ? "READY" : "WAITING_ROOM";
    return { state, ...base };
  }

  async status(userId: string, id: string): Promise<VideoView> {
    const { a, role, c } = await this.load(userId, id);
    return this.view(a, role, c, this.clock());
  }

  async join(userId: string, id: string): Promise<VideoJoin> {
    const { a, role, c } = await this.load(userId, id);
    const now = this.clock();
    const v = this.view(a, role, c, now);
    if (v.state === "NOT_OPEN") throw new AppError("VIDEO_NOT_OPEN", 409, "The consultation room is not open yet.", { opensAt: v.opensAt });
    if (v.state === "ENDED") throw new AppError("VIDEO_ENDED", 409, "This consultation has ended.");
    if (v.state === "UNAVAILABLE") throw new AppError("VIDEO_UNAVAILABLE", 409, "This appointment cannot be held online.");

    if (role === "PATIENT" && v.state === "WAITING_ROOM") {
      // Wait without a token. The mark tells the doctor someone is here; it is replaced when the call starts.
      await this.prisma.consultation.upsert({ where: { appointmentId: a.id }, create: { appointmentId: a.id, status: "WAITING" }, update: {} }).catch(raceOk);
      await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, status: "SCHEDULED" }, data: { status: "WAITING" } });
      return { ...v, patientWaiting: true };
    }

    const { closesAt } = this.window(a);
    const roomId = await this.ensureRoom(a, closesAt);
    const displayName = role === "DOCTOR" ? "Doctor" : "Patient"; // no personal data is sent to the video host
    let issued;
    try {
      issued = await this.video.issueToken({ roomId, userId, displayName, role, expiresAt: closesAt });
    } catch (e) { throw this.unavailable(e); }

    if (role === "DOCTOR") {
      await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, doctorJoinedAt: null }, data: { doctorJoinedAt: now } });
    } else {
      await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, patientJoinedAt: null }, data: { patientJoinedAt: now } });
      await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, status: { in: ["SCHEDULED", "WAITING"] } }, data: { status: "IN_PROGRESS" } });
      await this.advanceAppointment(a);
    }
    await this.audit.record({ actorId: userId, action: "consultation.join", entity: "Appointment", entityId: a.id, metadata: { role } });
    const fresh = await this.prisma.consultation.findUnique({ where: { appointmentId: a.id } });
    return { ...this.view(a, role, fresh, now), joinUrl: `${this.video.roomUrl(roomId)}?t=${encodeURIComponent(issued.token)}` };
  }

  /** The doctor ends the call: the room closes for everyone and the visit is completed. Idempotent. */
  async end(userId: string, id: string): Promise<VideoView> {
    const { a, role, c } = await this.load(userId, id);
    if (role !== "DOCTOR") throw forbidden("Only the doctor can end the consultation");
    const now = this.clock();
    if (c?.status !== "ENDED") {
      await this.prisma.consultation.upsert({ where: { appointmentId: a.id }, create: { appointmentId: a.id }, update: {} }).catch(raceOk);
      await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, status: { not: "ENDED" } }, data: { status: "ENDED", endedAt: now } });
      if (c?.providerRoomId) {
        try { await this.video.closeRoom(c.providerRoomId); }
        catch (e) { this.logger.warn({ err: (e as Error).message, appointmentId: a.id }, "video room could not be closed; it expires on its own"); }
      }
      if (a.status === "IN_PROGRESS") await this.appts.complete(userId, a.id);
      await this.audit.record({ actorId: userId, action: "consultation.end", entity: "Appointment", entityId: a.id });
    }
    const fresh = await this.prisma.consultation.findUnique({ where: { appointmentId: a.id } });
    return this.view((await this.appts.participantFor(userId, id)).a, role, fresh, now);
  }

  // ───────────── internals ─────────────
  /** One room per appointment, even when both people arrive at the same instant: the first writer wins, the loser's room is closed. */
  private async ensureRoom(a: Appt, expiresAt: Date): Promise<string> {
    await this.prisma.consultation.upsert({ where: { appointmentId: a.id }, create: { appointmentId: a.id }, update: {} }).catch(raceOk);
    const cur = await this.prisma.consultation.findUniqueOrThrow({ where: { appointmentId: a.id } });
    if (cur.providerRoomId) return cur.providerRoomId;
    let created;
    try { created = await this.video.createRoom({ appointmentId: a.id, expiresAt }); } catch (e) { throw this.unavailable(e); }
    const won = await this.prisma.consultation.updateMany({ where: { appointmentId: a.id, providerRoomId: null }, data: { providerRoomId: created.roomId } });
    if (won.count === 1) return created.roomId;
    this.video.closeRoom(created.roomId).catch(() => undefined);
    return (await this.prisma.consultation.findUniqueOrThrow({ where: { appointmentId: a.id } })).providerRoomId!;
  }

  /** Both people are present: confirmed -> checked in -> in progress, as the doctor. Already-advanced is fine. */
  private async advanceAppointment(a: Appt) {
    try {
      let status = a.status;
      if (status === "CONFIRMED") { await this.appts.checkIn(a.doctor.userId, a.id); status = "CHECKED_IN"; }
      if (status === "CHECKED_IN") await this.appts.start(a.doctor.userId, a.id);
    } catch (e) {
      this.logger.warn({ err: (e as Error).message, appointmentId: a.id }, "appointment could not be advanced when the call started");
    }
  }

  private unavailable(e: unknown) {
    if (e instanceof VideoError) {
      this.logger.error({ err: e.message, retryable: e.retryable }, "video provider failed");
      return new AppError("VIDEO_UNAVAILABLE", 503, "The video service is not available right now. Please try again in a moment.");
    }
    return e as Error;
  }
}

/** A concurrent upsert can lose the insert race; the row exists, which is all we wanted. */
function raceOk(e: unknown) {
  if ((e as { code?: string })?.code === "P2002") return;
  throw e;
}
