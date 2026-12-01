import type { PaymentStatus, Prisma, PrismaClient, RefundStatus } from "@prisma/client";
import { GatewayError, MockGateway, type GatewayRefund, type PaymentGateway } from "../../adapters/payments.js";
import { AppError, notFound } from "../../platform/errors.js";
import type { Db } from "../../platform/db.js";
import type { Logger } from "../../platform/logger.js";
import type { AuditService } from "../audit/audit.service.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { OutboxMessage, OutboxService } from "../outbox/outbox.service.js";
import { backoffMs, safeError } from "../outbox/outbox.service.js";
import { REFUNDABLE_STATUSES, refundTargetPaise, type RefundPolicyConfig } from "./refund-policy.js";

export type PaymentsConfig = RefundPolicyConfig & { PLATFORM_COMMISSION_BPS: number };

const TX = { maxWait: 15_000, timeout: 30_000 };
const MAX_REFUND_ATTEMPTS = 8;
/** A claimed refund is invisible to other workers for this long; if the claimer dies, it becomes claimable again. */
const REFUND_CLAIM_MS = 2 * 60_000;
/** Money statuses in which a payment holds the patient's funds. */
const HOLDING: PaymentStatus[] = ["CAPTURED", "PARTIALLY_REFUNDED"];

/** What we keep of a gateway webhook. Razorpay payloads also carry payer email/phone/card details: we drop all of it. */
export type SanitizedEvent = {
  type: string;
  payment?: { id: string; orderId: string; amountPaise: number; currency: string; status: string };
  refund?: { id: string; paymentId: string; amountPaise: number; status: string; receipt: string | null };
  orderId?: string;
};
const str = (v: unknown, max = 100) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);
const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
export function sanitizeWebhook(body: unknown): SanitizedEvent | null {
  const b = body as { event?: unknown; payload?: { payment?: { entity?: Record<string, unknown> }; refund?: { entity?: Record<string, unknown> }; order?: { entity?: Record<string, unknown> } } };
  const type = str(b?.event, 60);
  if (!type) return null;
  const out: SanitizedEvent = { type };
  const p = b.payload?.payment?.entity;
  if (p && str(p.id) && str(p.order_id) && int(p.amount) !== undefined) out.payment = { id: p.id as string, orderId: p.order_id as string, amountPaise: int(p.amount)!, currency: str(p.currency, 3) ?? "INR", status: str(p.status, 30) ?? "created" };
  const r = b.payload?.refund?.entity;
  if (r && str(r.id) && str(r.payment_id) && int(r.amount) !== undefined) out.refund = { id: r.id as string, paymentId: r.payment_id as string, amountPaise: int(r.amount)!, status: str(r.status, 30) ?? "pending", receipt: str(r.receipt) ?? null };
  const o = b.payload?.order?.entity;
  if (o && str(o.id)) out.orderId = o.id as string;
  return out;
}

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SettleResult = { result: "APPLIED" | "PENDING" | "FAILED" | "IGNORED"; outcome?: string };

export class PaymentsService {
  constructor(
    private prisma: PrismaClient,
    private gateway: PaymentGateway,
    private appts: AppointmentsService,
    private outbox: OutboxService,
    private audit: AuditService,
    private cfg: PaymentsConfig,
    private logger?: Logger,
    private clock: () => Date = () => new Date(),
  ) {}

  // ───────────── locks ─────────────
  private async lockAppointmentPayments(tx: Db, appointmentId: string) {
    await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${"pay:" + appointmentId}::text, 2))) AS l`;
  }
  private async lockPayment(tx: Db, paymentId: string) {
    return tx.$queryRaw<{ status: PaymentStatus }[]>`SELECT status FROM "Payment" WHERE id = ${paymentId}::uuid FOR UPDATE`;
  }

  // ───────────── Patient: start a payment ─────────────
  /**
   * Creates (or returns the existing) gateway order for a booking that is waiting for payment. The amount is the
   * server-side fee on the appointment: the client sends only the appointment id.
   */
  async createOrder(userId: string, appointmentId: string) {
    const facts = await this.appts.paymentFacts(appointmentId);
    if (!facts || facts.patientUserId !== userId) throw notFound("Appointment not found");
    if (facts.paymentMode !== "ONLINE" || facts.feePaise <= 0) throw new AppError("PAYMENT_NOT_REQUIRED", 409, "This booking does not need an online payment.");
    if (facts.status !== "PENDING_PAYMENT") throw new AppError("NOT_PAYABLE", 409, "This booking is not waiting for payment.");
    if (facts.holdExpiresAt && facts.holdExpiresAt <= this.clock()) throw new AppError("HOLD_EXPIRED", 409, "Your hold on this slot has expired. Please book again.");

    return this.prisma.$transaction(async (tx) => {
      await this.lockAppointmentPayments(tx, appointmentId);
      const open = await tx.payment.findFirst({ where: { appointmentId, status: { in: ["CREATED", "FAILED"] }, amountPaise: facts.feePaise }, orderBy: { createdAt: "desc" } });
      if (open) return this.orderView(open, facts.holdExpiresAt);
      let orderId: string;
      try {
        orderId = (await this.gateway.createOrder({ amountPaise: facts.feePaise, currency: "INR", receipt: appointmentId.slice(0, 40), notes: { appointmentId } })).orderId;
      } catch (e) {
        this.logger?.error({ err: safeError(e), appointmentId }, "gateway order creation failed");
        throw new AppError("PAYMENT_GATEWAY_UNAVAILABLE", 503, "Payments are temporarily unavailable. Your slot is held; please try again in a moment.");
      }
      const row = await tx.payment.create({ data: { appointmentId, provider: this.gateway.name, providerOrderId: orderId, amountPaise: facts.feePaise, currency: "INR" } });
      await this.audit.record({ actorId: userId, action: "payment.order_created", entity: "Payment", entityId: row.id, metadata: { amountPaise: row.amountPaise } }, undefined, tx);
      return this.orderView(row, facts.holdExpiresAt);
    }, TX);
  }
  private orderView(p: { id: string; providerOrderId: string; amountPaise: number; currency: string }, expiresAt: Date | null) {
    return { paymentId: p.id, provider: this.gateway.name, orderId: p.providerOrderId, keyId: this.gateway.publicKeyId, amountPaise: p.amountPaise, currency: p.currency, holdExpiresAt: expiresAt?.toISOString() ?? null };
  }

  /**
   * DEVELOPMENT AND TESTS ONLY. With the mock gateway there is no checkout page, so this plays the customer: it makes
   * the mock gateway report the order as paid and returns what the checkout SDK would hand the browser. The route is
   * mounted only when the gateway is the mock, which loadConfig refuses in production. The result still goes through
   * the normal /payments/verify path: this endpoint confirms nothing itself.
   */
  async simulateTestPayment(userId: string, orderId: string) {
    if (!(this.gateway instanceof MockGateway)) throw notFound();
    const pay = await this.prisma.payment.findUnique({ where: { providerOrderId: orderId } });
    const facts = pay ? await this.appts.paymentFacts(pay.appointmentId) : null;
    if (!pay || !facts || facts.patientUserId !== userId) throw notFound("Payment not found");
    const gp = this.gateway.pay(orderId);
    return { orderId, paymentId: gp.id, signature: this.gateway.checkoutSignature(orderId, gp.id) };
  }

  // ───────────── Doctor: what the platform owes them (read-only ledger view) ─────────────
  async earningsFor(userId: string) {
    const doctor = await this.prisma.doctor.findUnique({ where: { userId }, select: { id: true } });
    if (!doctor) throw notFound("Doctor profile not found");
    const rows = await this.prisma.providerSettlement.findMany({ where: { doctorId: doctor.id }, include: { payment: { select: { appointment: { select: { startsAt: true } }, currency: true } } }, orderBy: { payment: { appointment: { startsAt: "desc" } } }, take: 100 });
    const sum = (f: (r: (typeof rows)[number]) => number, status?: "PENDING" | "SETTLED") => rows.filter((r) => !status || r.status === status).reduce((n, r) => n + f(r), 0);
    return {
      currency: "INR",
      totals: { grossPaise: sum((r) => r.grossPaise), commissionPaise: sum((r) => r.commissionPaise), netPaise: sum((r) => r.netPaise), pendingNetPaise: sum((r) => r.netPaise, "PENDING"), settledNetPaise: sum((r) => r.netPaise, "SETTLED") },
      entries: rows.map((r) => ({ id: r.id, visitDate: r.payment.appointment.startsAt.toISOString(), grossPaise: r.grossPaise, commissionPaise: r.commissionPaise, netPaise: r.netPaise, status: r.status, settledAt: r.settledAt?.toISOString() ?? null })),
      note: "Online-paid visits only. Payouts are not automated yet.",
    };
  }

  // ───────────── Patient: the browser says "I paid" ─────────────
  /**
   * The checkout callback. The signature proves the callback came from checkout for THIS order, but the payment state
   * is still read from the gateway itself: a client can never mark anything paid.
   */
  async verifyCheckout(userId: string, input: { orderId: string; paymentId: string; signature: string }) {
    const pay = await this.prisma.payment.findUnique({ where: { providerOrderId: input.orderId } });
    const facts = pay ? await this.appts.paymentFacts(pay.appointmentId) : null;
    if (!pay || !facts || facts.patientUserId !== userId) throw notFound("Payment not found");
    if (!this.gateway.verifyCheckoutSignature(input.orderId, input.paymentId, input.signature)) {
      await this.audit.record({ actorId: userId, action: "payment.signature_invalid", entity: "Payment", entityId: pay.id });
      throw new AppError("INVALID_SIGNATURE", 400, "The payment could not be verified.");
    }
    const r = await this.settle(input.orderId, input.paymentId);
    return { ...(await this.statusFor(userId, pay.appointmentId)), result: r.result };
  }

  /** Payment state for the patient who owns the appointment. */
  async statusFor(userId: string, appointmentId: string) {
    const facts = await this.appts.paymentFacts(appointmentId);
    if (!facts || facts.patientUserId !== userId) throw notFound("Appointment not found");
    const payments = await this.prisma.payment.findMany({ where: { appointmentId }, include: { refunds: { orderBy: { createdAt: "asc" } } }, orderBy: { createdAt: "asc" } });
    return {
      appointmentId, appointmentStatus: facts.status,
      payments: payments.map((p) => ({
        id: p.id, status: p.status, amountPaise: p.amountPaise, currency: p.currency, capturedAt: p.capturedAt?.toISOString() ?? null,
        refundedPaise: p.refunds.filter((r) => r.status === "PROCESSED").reduce((n, r) => n + r.amountPaise, 0),
        refunds: p.refunds.map((r) => ({ id: r.id, amountPaise: r.amountPaise, status: r.status, reason: r.reason })),
      })),
    };
  }

  // ───────────── The one place a payment becomes "paid" ─────────────
  /**
   * Reads the payment from the gateway, checks it is for this order and this amount, captures it if it is only
   * authorized, records it, and hands the booking to the appointment engine. Called by both the checkout callback
   * and the webhook, so there is one code path and it is idempotent.
   */
  async settle(orderId: string, gatewayPaymentId: string): Promise<SettleResult> {
    const pay = await this.prisma.payment.findUnique({ where: { providerOrderId: orderId } });
    if (!pay) { this.logger?.warn({ orderId }, "payment event for an unknown order ignored"); return { result: "IGNORED" }; }

    let gp = await this.gateway.fetchPayment(gatewayPaymentId); // GatewayError propagates: webhook => 500 => gateway retries
    if (gp.orderId !== pay.providerOrderId || gp.amountPaise !== pay.amountPaise || gp.currency !== pay.currency) {
      await this.audit.record({ actorId: null, action: "payment.mismatch", entity: "Payment", entityId: pay.id, metadata: { expected: pay.amountPaise, got: gp.amountPaise } });
      this.logger?.error({ paymentId: pay.id }, "gateway payment does not match our order");
      throw new AppError("PAYMENT_MISMATCH", 422, "The payment does not match the order.");
    }
    if (gp.status === "authorized") gp = await this.gateway.capturePayment(gatewayPaymentId, pay.amountPaise, pay.currency);
    if (gp.status === "failed") {
      await this.prisma.payment.updateMany({ where: { id: pay.id, status: { in: ["CREATED", "AUTHORIZED", "FAILED"] } }, data: { status: "FAILED" } });
      return { result: "FAILED" };
    }
    if (gp.status !== "captured") return { result: "PENDING" };

    const now = this.clock();
    const step = await this.prisma.$transaction(async (tx) => {
      await this.lockAppointmentPayments(tx, pay.appointmentId);
      const [cur] = await this.lockPayment(tx, pay.id);
      if (!cur) throw notFound("Payment not found");
      if (cur.status === "DUPLICATE") return { kind: "ALREADY_DUPLICATE" as const, status: cur.status };
      if (cur.status !== "CREATED" && cur.status !== "AUTHORIZED" && cur.status !== "FAILED") return { kind: "ALREADY" as const, status: cur.status };
      const holder = await tx.payment.findFirst({ where: { appointmentId: pay.appointmentId, id: { not: pay.id }, status: { in: HOLDING } } });
      const status: PaymentStatus = holder ? "DUPLICATE" : "CAPTURED";
      await tx.payment.update({ where: { id: pay.id }, data: { status, providerPaymentId: gatewayPaymentId, capturedAt: now } });
      const facts = (await this.appts.paymentFacts(pay.appointmentId, tx))!;
      await this.outbox.add(tx, holder ? "payment.duplicate" : "payment.captured", pay.id, { paymentId: pay.id, appointmentId: pay.appointmentId, amountPaise: pay.amountPaise, patientUserId: facts.patientUserId });
      await this.audit.record({ actorId: null, action: holder ? "payment.duplicate" : "payment.captured", entity: "Payment", entityId: pay.id, metadata: { amountPaise: pay.amountPaise } }, undefined, tx);
      return { kind: holder ? ("DUPLICATE" as const) : ("FIRST" as const), status };
    }, TX);

    if (step.kind === "DUPLICATE" || step.kind === "ALREADY_DUPLICATE") {
      await this.requestRefund(pay.id, "DUPLICATE", (paid) => paid);
      return { result: "APPLIED", outcome: "DUPLICATE_REFUNDED" };
    }
    if (step.kind === "ALREADY" && step.status !== "CAPTURED") return { result: "APPLIED", outcome: "ALREADY_APPLIED" };
    return { result: "APPLIED", outcome: await this.resolveCaptured(pay.appointmentId) };
  }

  /**
   * For an appointment with a captured payment: make the booking honour it (confirm, or revive a lapsed hold), or
   * refund in full if the slot is gone. Idempotent and safe to call from the reconcile job at any time.
   */
  async resolveCaptured(appointmentId: string): Promise<string> {
    const pay = await this.prisma.payment.findFirst({ where: { appointmentId, status: "CAPTURED" } });
    if (!pay) return "NO_CAPTURED_PAYMENT";
    const facts = await this.appts.paymentFacts(appointmentId);
    if (!facts) return "NO_APPOINTMENT";

    // First time we act on this payment: let the engine confirm it, revive a lapsed hold, or reject it as unpayable.
    // appliedAt is what separates "paid but never applied" (a crash, or a hold that lapsed before payment) from
    // "applied, and the booking has since ended", which must be refunded, never revived.
    if (!pay.appliedAt) {
      const out = await this.appts.confirmPayment(appointmentId, this.clock());
      await this.prisma.payment.updateMany({ where: { id: pay.id, appliedAt: null }, data: { appliedAt: this.clock() } });
      if ("refundRequired" in out) await this.requestRefund(pay.id, "LATE_PAYMENT", (paid) => paid);
      return out.outcome;
    }
    if (REFUNDABLE_STATUSES.includes(facts.status)) {
      // A booking that ended without service: refund per policy (provider-side endings are always 100%).
      await this.requestRefund(pay.id, facts.status, (paid) => refundTargetPaise(paid, { status: facts.status, cancelledBy: facts.cancelledBy, cancelledLate: facts.cancelledLate }, this.cfg));
      return `REFUND_${facts.status}`;
    }
    return "ALREADY_APPLIED";
  }

  // ───────────── Refunds ─────────────
  /**
   * Records that `triggerKey` owes the patient up to `target(paid)` and executes it. At most one refund row exists per
   * (payment, trigger), and the amount is capped by what has not already been refunded, under a row lock, so no
   * combination of retries, duplicate events or concurrent workers can refund more than was paid.
   */
  async requestRefund(paymentId: string, triggerKey: string, target: (paidPaise: number) => number) {
    const created = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ appointmentId: string }[]>`SELECT "appointmentId" FROM "Payment" WHERE id = ${paymentId}::uuid`;
      if (!rows[0]) return null;
      await this.lockAppointmentPayments(tx, rows[0].appointmentId);
      const [lock] = await this.lockPayment(tx, paymentId);
      if (!lock || (lock.status !== "CAPTURED" && lock.status !== "PARTIALLY_REFUNDED" && lock.status !== "DUPLICATE")) return null;
      const pay = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      const existing = await tx.refund.findUnique({ where: { paymentId_triggerKey: { paymentId, triggerKey } } });
      if (existing) return existing;
      const live = await tx.refund.aggregate({ where: { paymentId, status: { in: ["PENDING", "PROCESSED"] } }, _sum: { amountPaise: true } });
      const owed = Math.min(Math.max(0, target(pay.amountPaise)), pay.amountPaise) - (live._sum.amountPaise ?? 0);
      if (owed <= 0) return null;
      const r = await tx.refund.create({ data: { paymentId, amountPaise: owed, reason: triggerKey, triggerKey } });
      await this.audit.record({ actorId: null, action: "refund.requested", entity: "Refund", entityId: r.id, metadata: { triggerKey, amountPaise: owed } }, undefined, tx);
      return r;
    }, TX);
    if (created) await this.executeRefund(created.id);
    return created;
  }

  /**
   * Sends one refund to the gateway. Safe to call from many workers and to repeat:
   *  - the row is CLAIMED with a compare-and-set, and `attempts` is incremented AT CLAIM TIME, so a worker that dies
   *    after the gateway accepted but before we recorded it leaves attempts > 1;
   *  - when attempts > 1 the gateway's own refund list is consulted (we pass our refund id as the receipt) before
   *    creating anything, so an ambiguous earlier attempt is adopted instead of duplicated.
   */
  async executeRefund(refundId: string, now = this.clock()): Promise<"DONE" | "RETRY" | "FAILED" | "SKIPPED"> {
    const claimed = await this.prisma.refund.updateMany({
      where: { id: refundId, status: "PENDING", providerRefundId: null, nextAttemptAt: { lte: now }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: new Date(now.getTime() + REFUND_CLAIM_MS), attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return "SKIPPED";
    const r = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true } });
    try {
      if (!r.payment.providerPaymentId) throw new GatewayError("payment has no gateway id", false);
      if (r.attempts > 1) {
        const adopted = (await this.gateway.listRefunds(r.payment.providerPaymentId)).find((g) => g.receipt === r.id);
        if (adopted) { await this.recordGatewayRefund(r.id, adopted); return "DONE"; }
      }
      const gr = await this.gateway.createRefund({ paymentId: r.payment.providerPaymentId, amountPaise: r.amountPaise, receipt: r.id, notes: { refundId: r.id, appointmentId: r.payment.appointmentId } });
      await this.recordGatewayRefund(r.id, gr);
      return gr.status === "failed" ? "FAILED" : "DONE";
    } catch (e) {
      const retryable = !(e instanceof GatewayError) || e.retryable;
      const exhausted = r.attempts >= MAX_REFUND_ATTEMPTS;
      if (retryable && !exhausted) {
        await this.prisma.refund.update({ where: { id: r.id }, data: { lockedUntil: null, lastError: safeError(e), nextAttemptAt: new Date(now.getTime() + backoffMs(r.attempts)) } });
        return "RETRY";
      }
      await this.failRefund(r.id, safeError(e));
      return "FAILED";
    }
  }

  private async failRefund(refundId: string, error: string) {
    const r = await this.prisma.refund.update({ where: { id: refundId }, data: { status: "FAILED", lockedUntil: null, lastError: error }, include: { payment: true } });
    this.logger?.error({ refundId, error }, "REFUND FAILED: needs operator attention");
    const facts = await this.appts.paymentFacts(r.payment.appointmentId);
    await this.outbox.add(this.prisma, "refund.failed", r.id, { refundId: r.id, paymentId: r.paymentId, appointmentId: r.payment.appointmentId, amountPaise: r.amountPaise, patientUserId: facts?.patientUserId ?? "" });
  }

  /** Applies the gateway's view of a refund to our row, and the resulting total to the payment. Idempotent. */
  private async recordGatewayRefund(refundId: string, g: Pick<GatewayRefund, "id" | "status">) {
    const status: RefundStatus = g.status === "processed" ? "PROCESSED" : g.status === "failed" ? "FAILED" : "PENDING";
    const before = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true } });
    if (before.status === "PROCESSED") return; // never move a completed refund backwards
    const r = await this.prisma.$transaction(async (tx) => {
      // Serialize with other refunds of the same payment: each must see the others' committed totals, or two refunds
      // finishing together could each conclude the payment is only partly refunded.
      await this.lockPayment(tx, before.paymentId);
      const updated = await tx.refund.update({ where: { id: refundId }, data: { providerRefundId: g.id, status, lockedUntil: null, lastError: status === "FAILED" ? "Refund failed at the payment gateway" : null } });
      await this.syncPaymentStatus(tx, before.paymentId);
      const facts = await this.appts.paymentFacts(before.payment.appointmentId, tx);
      const type = status === "PROCESSED" ? "refund.processed" : status === "FAILED" ? "refund.failed" : "refund.initiated";
      if (before.status !== status) await this.outbox.add(tx, type, refundId, { refundId, paymentId: before.paymentId, appointmentId: before.payment.appointmentId, amountPaise: updated.amountPaise, patientUserId: facts?.patientUserId ?? "" });
      return updated;
    }, TX);
    if (r.status === "FAILED") this.logger?.error({ refundId }, "REFUND FAILED at the gateway: needs operator attention");
  }

  private async syncPaymentStatus(tx: Db, paymentId: string) {
    const pay = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const done = await tx.refund.aggregate({ where: { paymentId, status: "PROCESSED" }, _sum: { amountPaise: true } });
    const sum = done._sum.amountPaise ?? 0;
    if (pay.status === "CREATED" || pay.status === "FAILED") return;
    // A duplicate stays DUPLICATE until its refund completes (the refund's DUPLICATE trigger key keeps the reason).
    const status: PaymentStatus = sum >= pay.amountPaise ? "REFUNDED" : pay.status === "DUPLICATE" ? "DUPLICATE" : sum > 0 ? "PARTIALLY_REFUNDED" : "CAPTURED";
    if (status !== pay.status) await tx.payment.update({ where: { id: paymentId }, data: { status } });
  }

  // ───────────── Jobs ─────────────
  /** Sends refunds that are due (new, or waiting to be retried). */
  async processDueRefunds(now = this.clock(), batch = 25): Promise<number> {
    const due = await this.prisma.refund.findMany({
      where: { status: "PENDING", providerRefundId: null, nextAttemptAt: { lte: now }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      orderBy: { nextAttemptAt: "asc" }, take: batch, select: { id: true },
    });
    let n = 0;
    for (const { id } of due) if ((await this.executeRefund(id, now)) !== "SKIPPED") n++;
    return n;
  }

  /** Refunds the gateway accepted but has not finished: ask the gateway where they stand. */
  async syncPendingRefunds(now = this.clock(), olderThanMs = 15 * 60_000, batch = 25): Promise<number> {
    const stale = await this.prisma.refund.findMany({
      where: { status: "PENDING", providerRefundId: { not: null }, updatedAt: { lt: new Date(now.getTime() - olderThanMs) } },
      include: { payment: true }, take: batch, orderBy: { updatedAt: "asc" },
    });
    let n = 0;
    for (const r of stale) {
      try {
        const g = (await this.gateway.listRefunds(r.payment.providerPaymentId!)).find((x) => x.id === r.providerRefundId);
        if (g && g.status !== "pending") { await this.recordGatewayRefund(r.id, g); n++; } else await this.prisma.refund.update({ where: { id: r.id }, data: { updatedAt: now } });
      } catch (e) { this.logger?.warn({ err: safeError(e), refundId: r.id }, "refund status sync failed; will retry"); }
    }
    return n;
  }

  /**
   * Repairs payments that were captured but whose booking was never updated (a crash between the two steps), and
   * refunds owed for bookings that ended. Looks at recent appointments only.
   */
  async reconcile(now = this.clock(), batch = 50): Promise<number> {
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const settleBefore = new Date(now.getTime() - 60_000); // leave in-flight requests alone
    const rows = await this.prisma.payment.findMany({
      where: {
        status: "CAPTURED", updatedAt: { lt: settleBefore },
        OR: [{ appliedAt: null }, { appointment: { updatedAt: { gt: since }, status: { in: ["EXPIRED", "CANCELLED", "REJECTED", "NO_SHOW"] } } }],
      },
      select: { appointmentId: true }, take: batch, orderBy: { updatedAt: "asc" },
    });
    let n = 0;
    for (const { appointmentId } of rows) {
      try { await this.resolveCaptured(appointmentId); n++; } catch (e) { this.logger?.error({ err: safeError(e), appointmentId }, "payment reconcile failed"); }
    }
    return n;
  }

  // ───────────── Settlement ledger (records what is owed to the provider; moving money is out of scope) ─────────────
  async recordSettlement(appointmentId: string) {
    const pay = await this.prisma.payment.findFirst({ where: { appointmentId, status: { in: HOLDING } } });
    const facts = await this.appts.paymentFacts(appointmentId);
    if (!pay || !facts) return;
    const commission = Math.floor((pay.amountPaise * this.cfg.PLATFORM_COMMISSION_BPS) / 10_000);
    await this.prisma.$transaction(async (tx) => {
      await tx.providerSettlement.upsert({
        where: { paymentId: pay.id }, update: {},
        create: { paymentId: pay.id, doctorId: facts.doctorId, grossPaise: pay.amountPaise, commissionPaise: commission, netPaise: pay.amountPaise - commission },
      });
      await tx.payment.update({ where: { id: pay.id }, data: { commissionPaise: commission } });
    }, TX);
  }

  // ───────────── Outbox consumer ─────────────
  /** Reacts to appointment events. Idempotent: the outbox is at-least-once. */
  async handleEvent(ev: Pick<OutboxMessage, "type" | "aggregateId">) {
    switch (ev.type) {
      case "appointment.cancelled": case "appointment.rejected": case "appointment.no_show": case "appointment.expired":
        await this.resolveCaptured(ev.aggregateId);
        break;
      case "appointment.completed":
        await this.recordSettlement(ev.aggregateId);
        break;
    }
  }

  // ───────────── Webhooks ─────────────
  async handleWebhook(rawBody: Buffer, signature: string | undefined, eventId: string | undefined): Promise<{ duplicate: boolean }> {
    if (!signature || !this.gateway.verifyWebhookSignature(rawBody, signature)) throw new AppError("INVALID_SIGNATURE", 400, "Invalid webhook signature.");
    if (!eventId || eventId.length > 100) throw new AppError("BAD_REQUEST", 400, "Missing event id.");
    let evt: SanitizedEvent | null;
    try { evt = sanitizeWebhook(JSON.parse(rawBody.toString("utf8"))); } catch { evt = null; }
    if (!evt) throw new AppError("BAD_REQUEST", 400, "Unreadable webhook payload.");

    const provider = this.gateway.name;
    let row;
    try {
      row = await this.prisma.paymentWebhookEvent.create({ data: { provider, eventId, type: evt.type, payload: evt as unknown as Prisma.InputJsonValue } });
    } catch (e) {
      if (!isUnique(e)) throw e;
      row = await this.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider, eventId } } });
      if (row.processedAt) return { duplicate: true };
    }
    await this.prisma.paymentWebhookEvent.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    try {
      await this.applyEvent(evt);
    } catch (e) {
      // A request the gateway made that we can never act on (mismatch) is recorded and acknowledged; anything else is retried.
      const poison = e instanceof AppError && e.status < 500;
      await this.prisma.paymentWebhookEvent.update({ where: { id: row.id }, data: { lastError: safeError(e), ...(poison && { processedAt: this.clock() }) } });
      if (poison) { this.logger?.error({ eventId, type: evt.type }, "webhook event could not be applied and was parked"); return { duplicate: false }; }
      throw e;
    }
    await this.prisma.paymentWebhookEvent.update({ where: { id: row.id }, data: { processedAt: this.clock(), lastError: null } });
    return { duplicate: false };
  }

  private async applyEvent(evt: SanitizedEvent) {
    if (evt.type.startsWith("payment.") || evt.type === "order.paid") {
      if (evt.payment) await this.settle(evt.payment.orderId, evt.payment.id);
      return;
    }
    if (evt.type.startsWith("refund.") && evt.refund) {
      const g = evt.refund;
      const row = await this.prisma.refund.findFirst({ where: { OR: [{ providerRefundId: g.id }, ...(g.receipt && UUID.test(g.receipt) ? [{ id: g.receipt }] : [])] } });
      if (!row) return; // not a refund this system made
      await this.recordGatewayRefund(row.id, { id: g.id, status: g.status === "processed" ? "processed" : g.status === "failed" ? "failed" : "pending" });
    }
  }

  // ───────────── Admin ─────────────
  async listRefunds(q: { status?: RefundStatus; page: number; pageSize: number }) {
    const where: Prisma.RefundWhereInput = { ...(q.status && { status: q.status }) };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.refund.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.refund.count({ where }),
    ]);
    return { rows: rows.map((r) => ({ id: r.id, paymentId: r.paymentId, amountPaise: r.amountPaise, status: r.status, reason: r.reason, attempts: r.attempts, lastError: r.lastError, createdAt: r.createdAt.toISOString() })), total };
  }

  /** Puts a FAILED refund back in the queue. The gateway's refund list is consulted first, so this cannot double-refund. */
  async retryRefund(adminId: string, refundId: string) {
    const res = await this.prisma.refund.updateMany({ where: { id: refundId, status: "FAILED" }, data: { status: "PENDING", providerRefundId: null, lockedUntil: null, nextAttemptAt: this.clock(), attempts: { increment: 1 } } });
    if (res.count === 0) throw new AppError("NOT_RETRYABLE", 409, "Only failed refunds can be retried.");
    await this.audit.record({ actorId: adminId, action: "refund.retry", entity: "Refund", entityId: refundId });
    await this.executeRefund(refundId);
    const r = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
    return { id: r.id, status: r.status, attempts: r.attempts, lastError: r.lastError };
  }
}
