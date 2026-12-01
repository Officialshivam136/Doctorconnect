import type { PrismaClient } from "@prisma/client";
import type { NotificationSender } from "../../adapters/notification-sender.js";
import type { Logger } from "../../platform/logger.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import { backoffMs, safeError, type OutboxMessage } from "../outbox/outbox.service.js";
import { isTemplate, render, type TemplateName, type Vars } from "./templates.js";

const MAX_ATTEMPTS = 6;
const SEND_TIMEOUT_MS = 15_000;

type Payload = Record<string, unknown>;
type Who = "patient" | "doctor";
type Want = { to: Who; template: TemplateName; vars: Partial<Vars> };

/**
 * Turns outbox events into notifications and delivers them. Enqueueing is idempotent (a unique key per event,
 * recipient and channel), so the at-least-once outbox can never notify twice.
 */
export class NotificationsService {
  constructor(private prisma: PrismaClient, private appts: AppointmentsService, private sender: NotificationSender, private logger?: Logger, private clock: () => Date = () => new Date()) {}

  // ───────────── Event → who gets told what ─────────────
  /** Exported for tests. Events nobody needs to hear about return an empty list. */
  recipients(ev: Pick<OutboxMessage, "type" | "payload">): Want[] {
    const p = ev.payload as Payload;
    const from = (p.from ?? null) as string | null;
    const w = (to: Who, template: TemplateName, vars: Partial<Vars> = {}): Want => ({ to, template, vars });
    switch (ev.type) {
      case "appointment.confirmed":
        // Approved by the doctor: only the patient needs telling. Instant booking or paid online: the doctor learns of a new booking too.
        return from === "PENDING_APPROVAL" ? [w("patient", "appointment_confirmed")] : [w("patient", "appointment_confirmed"), w("doctor", "appointment_new")];
      case "appointment.pending_approval":
        return from === "CONFIRMED" ? [w("doctor", "appointment_request_received")] : [w("patient", "appointment_request_sent"), w("doctor", "appointment_request_received")];
      case "appointment.cancelled":
        return p.cancelledBy === "PATIENT" ? [w("doctor", "appointment_cancelled_by_patient")] : [w("patient", "appointment_cancelled_by_provider")];
      case "appointment.rejected": return [w("patient", "appointment_rejected")];
      case "appointment.expired": return from === "PENDING_APPROVAL" ? [w("patient", "appointment_request_expired")] : []; // an unpaid hold lapsing is not worth a message
      case "appointment.no_show": return [w("patient", "appointment_no_show")];
      case "appointment.rescheduled": return [w(p.by === "PATIENT" ? "doctor" : "patient", "appointment_rescheduled", { fromStartsAt: String(p.fromStartsAt) })];
      case "appointment.reschedule_proposed": return [w("patient", "appointment_reschedule_proposed", { fromStartsAt: String(p.fromStartsAt) })];
      case "prescription.issued": return [w("patient", "prescription_ready")];
      case "prescription.amended": return [w("patient", "prescription_updated")];
      case "review.created": return [w("doctor", "review_received")];
      case "payment.captured": return [w("patient", "payment_received", { amountPaise: Number(p.amountPaise) })];
      case "refund.initiated": return [w("patient", "refund_initiated", { amountPaise: Number(p.amountPaise) })];
      case "refund.processed": return [w("patient", "refund_processed", { amountPaise: Number(p.amountPaise) })];
      default: return [];
    }
  }

  /** Outbox consumer. Idempotent. Returns how many new notification rows were created. */
  async handleEvent(ev: OutboxMessage): Promise<number> {
    const wanted = this.recipients(ev);
    if (!wanted.length) return 0;
    const p = ev.payload as Payload;
    const appointmentId = String(p.appointmentId ?? ev.aggregateId);
    const facts = await this.appts.notificationFacts(appointmentId);
    if (!facts) return 0;
    let n = 0;
    for (const want of wanted) {
      const userId = want.to === "patient" ? facts.patientUserId : facts.doctorUserId;
      const startsAt = typeof p.startsAt === "string" ? p.startsAt : facts.startsAt.toISOString();
      const vars: Vars = { startsAt, timezone: facts.timezone, doctor: facts.doctorName, clinic: facts.clinicName, mode: facts.mode, ...want.vars };
      n += await this.enqueue(`ev:${ev.id}`, userId, want.template, vars, { appointmentId });
    }
    return n;
  }

  /**
   * One row per channel the person can be reached on and has not switched off. Returns how many NEW email/SMS rows were created.
   * The in-app inbox row is always written (and is already delivered); preferences only govern email and SMS.
   */
  private async enqueue(base: string, userId: string, template: TemplateName, vars: Vars, extra: Record<string, string> = {}): Promise<number> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, phone: true, status: true, deletedAt: true, notificationPreference: { select: { emailEnabled: true, smsEnabled: true, remindersEnabled: true } } },
    });
    if (!user || user.deletedAt || user.status !== "ACTIVE") return 0;
    const pref = user.notificationPreference ?? { emailEnabled: true, smsEnabled: true, remindersEnabled: true };
    if ((template === "reminder_24h" || template === "reminder_1h") && !pref.remindersEnabled) return 0;
    const channels: ("EMAIL" | "SMS")[] = [];
    if (user.email && pref.emailEnabled) channels.push("EMAIL");
    if (user.phone && pref.smsEnabled && this.sender.canSms(template)) channels.push("SMS");
    const payload = { ...extra, ...vars } as never;
    const res = await this.prisma.notification.createMany({
      data: channels.map((channel) => ({ userId, channel, template, payload, dedupeKey: `${base}:${userId}:${channel}` })),
      skipDuplicates: true,
    });
    await this.prisma.notification.createMany({
      data: [{ userId, channel: "IN_APP", template, payload, status: "SENT", sentAt: this.clock(), dedupeKey: `${base}:${userId}:IN_APP` }],
      skipDuplicates: true,
    });
    return res.count;
  }

  /** A message that is not about an appointment (a support reply). Never throws: telling someone must not fail the action that caused it. */
  async notifyUser(userId: string, template: TemplateName, dedupeBase: string, extra: Record<string, string> = {}): Promise<void> {
    try {
      const vars: Vars = { startsAt: this.clock().toISOString(), timezone: "Asia/Kolkata", doctor: "", clinic: "", mode: "", ...(extra.ticket && { ticket: extra.ticket }) };
      await this.enqueue(dedupeBase, userId, template, vars, extra);
    } catch (err) {
      this.logger?.warn({ err, template }, "could not queue notification");
    }
  }

  // ───────────── Reminders ─────────────
  /**
   * Enqueues reminders for confirmed appointments. A 24-hour reminder is only sent for visits booked more than 24 hours
   * ahead (otherwise it would arrive at booking time); likewise 1 hour. The key includes the start time, so a
   * rescheduled appointment is reminded again for its new time.
   */
  async enqueueReminders(now = this.clock()): Promise<number> {
    const min = (m: number) => new Date(now.getTime() + m * 60_000);
    let n = 0;
    const rules = [
      { template: "reminder_24h" as const, key: "rem24", from: min(3 * 60), to: min(24 * 60), minLeadMs: 24 * 3_600_000 },
      { template: "reminder_1h" as const, key: "rem1", from: min(5), to: min(60), minLeadMs: 3_600_000 },
    ];
    for (const r of rules) {
      for (const a of await this.appts.upcomingConfirmed(r.from, r.to)) {
        if (a.startsAt.getTime() - a.createdAt.getTime() < r.minLeadMs) continue;
        const facts = await this.appts.notificationFacts(a.id);
        if (!facts) continue;
        const vars: Vars = { startsAt: facts.startsAt.toISOString(), timezone: facts.timezone, doctor: facts.doctorName, clinic: facts.clinicName, mode: facts.mode };
        n += await this.enqueue(`${r.key}:${a.id}:${a.startsAt.getTime()}`, facts.patientUserId, r.template, vars, { appointmentId: a.id });
      }
    }
    return n;
  }

  // ───────────── Delivery ─────────────
  /** Sends due notifications. Many workers may run this at once: rows are claimed with SKIP LOCKED. */
  async deliverDue(now = this.clock(), batch = 20): Promise<{ sent: number; failed: number; dead: number }> {
    const out = { sent: 0, failed: 0, dead: 0 };
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Notification" WHERE status = 'QUEUED' AND "nextAttemptAt" <= ${now} ORDER BY "createdAt", id LIMIT ${batch} FOR UPDATE SKIP LOCKED`;
      for (const { id } of claimed) {
        const n = await tx.notification.findUniqueOrThrow({ where: { id }, include: { user: { select: { email: true, phone: true, status: true, deletedAt: true } } } });
        const dead = async (why: string) => { await tx.notification.update({ where: { id }, data: { status: "DEAD", lastError: why } }); out.dead++; };
        const to = n.channel === "EMAIL" ? n.user.email : n.user.phone;
        if (n.user.deletedAt || n.user.status !== "ACTIVE" || !to) { await dead("recipient unavailable"); continue; }
        if (!isTemplate(n.template)) { await dead("unknown template"); continue; }
        try {
          const rendered = render(n.template, n.payload as unknown as Vars);
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([
            this.sender.send({ channel: n.channel === "SMS" ? "SMS" : "EMAIL", to, template: n.template, subject: rendered.subject, text: rendered.text, smsVars: rendered.smsVars }),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("send timed out")), SEND_TIMEOUT_MS); }),
          ]).finally(() => clearTimeout(timer));
          await tx.notification.update({ where: { id }, data: { status: "SENT", sentAt: now, attempts: { increment: 1 }, lastError: null } });
          out.sent++;
        } catch (err) {
          const attempts = n.attempts + 1;
          const giveUp = attempts >= MAX_ATTEMPTS;
          this.logger?.warn({ notificationId: id, attempts, giveUp }, "notification delivery failed");
          await tx.notification.update({ where: { id }, data: { attempts, lastError: safeError(err), nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), ...(giveUp && { status: "DEAD" }) } });
          giveUp ? out.dead++ : out.failed++;
        }
      }
    }, { timeout: 120_000, maxWait: 10_000 });
    return out;
  }
}
