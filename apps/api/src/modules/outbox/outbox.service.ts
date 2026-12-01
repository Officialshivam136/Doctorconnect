import type { Prisma, PrismaClient } from "@prisma/client";
import type { Db } from "../../platform/db.js";
import type { Logger } from "../../platform/logger.js";

export type OutboxMessage = { id: string; type: string; aggregateId: string; payload: Prisma.JsonValue; attempts: number; createdAt: Date };
export type Publisher = (event: OutboxMessage) => Promise<void>;

const MAX_ATTEMPTS = 10;
/** 5 s, 10 s, 20 s ... capped at 15 minutes: transient outages heal without the event being parked. */
export const backoffMs = (attempts: number) => Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 15 * 60_000);
/** Error text kept for operators: truncated, and stripped of anything that looks like an email or phone number. */
export const safeError = (err: unknown) =>
  String((err as Error)?.message ?? err).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/\+?\d[\d\s-]{8,}\d/g, "[number]").slice(0, 300);

/**
 * Transactional outbox. Producers call add() inside the SAME transaction as their state change, so an event exists
 * if and only if the change committed. A relay later delivers events at-least-once; consumers must be idempotent
 * (use the event id). Payloads carry ids and times only: never clinical or contact information.
 */
export class OutboxService {
  constructor(private prisma: PrismaClient, private logger?: Logger) {}

  add(tx: Db, type: string, aggregateId: string, payload: Prisma.InputJsonValue) {
    return tx.outboxEvent.create({ data: { type, aggregateId, payload } });
  }

  /**
   * Claims a batch with FOR UPDATE SKIP LOCKED (so concurrent relays never take the same event), publishes each
   * claimed event inside the claiming transaction, then marks it. A publish failure increments attempts; after
   * MAX_ATTEMPTS the event is parked as FAILED for operator attention rather than retried forever.
   * Returns counts. Events of one aggregate are claimed in creation order; a failed event does not block others.
   */
  async relayOnce(publish: Publisher, batchSize = 50, now = new Date()): Promise<{ published: number; failed: number; parked: number }> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "OutboxEvent" WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now} ORDER BY "createdAt", id LIMIT ${batchSize} FOR UPDATE SKIP LOCKED`;
      const out = { published: 0, failed: 0, parked: 0 };
      for (const { id } of claimed) {
        const ev = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
        try {
          await publish({ id: ev.id, type: ev.type, aggregateId: ev.aggregateId, payload: ev.payload, attempts: ev.attempts, createdAt: ev.createdAt });
          await tx.outboxEvent.update({ where: { id }, data: { status: "PUBLISHED", publishedAt: new Date(), lastError: null, attempts: { increment: 1 } } });
          out.published++;
        } catch (err) {
          const attempts = ev.attempts + 1;
          const park = attempts >= MAX_ATTEMPTS;
          this.logger?.error({ eventId: id, type: ev.type, attempts, parked: park }, "outbox publish failed");
          await tx.outboxEvent.update({ where: { id }, data: { attempts, lastError: safeError(err), nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), ...(park && { status: "FAILED" }) } });
          park ? out.parked++ : out.failed++;
        }
      }
      return out;
    }, { timeout: 30_000, maxWait: 10_000 });
  }
}
