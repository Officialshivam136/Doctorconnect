import type { AppointmentsService } from "./modules/appointments/appointments.service.js";
import type { NotificationsService } from "./modules/notifications/notifications.service.js";
import type { OutboxMessage, OutboxService } from "./modules/outbox/outbox.service.js";
import type { PaymentsService } from "./modules/payments/payments.service.js";
import type { Job } from "./platform/jobs.js";

export type JobDeps = { engine: AppointmentsService; outbox: OutboxService; payments: PaymentsService; notifications: NotificationsService };

/**
 * Routes one outbox event to every consumer. Consumers are idempotent, so if one of them fails the whole event is
 * retried (with backoff) and the others simply see it again.
 */
export function eventDispatcher(d: Pick<JobDeps, "payments" | "notifications">) {
  return async (ev: OutboxMessage) => {
    await d.payments.handleEvent(ev);
    await d.notifications.handleEvent(ev);
  };
}

/** The application's recurring work. Composition only: no logic lives here. */
export function buildJobs(d: JobDeps): Job[] {
  const dispatch = eventDispatcher(d);
  return [
    { name: "outbox.relay", everyMs: 3_000, run: async () => { const r = await d.outbox.relayOnce(dispatch); return r.published; } },
    { name: "appointments.expire-holds", everyMs: 30_000, run: () => d.engine.expireDueHolds() },
    { name: "appointments.expire-proposals", everyMs: 60_000, run: () => d.engine.expireProposals() },
    { name: "payments.process-refunds", everyMs: 15_000, run: () => d.payments.processDueRefunds() },
    { name: "payments.sync-refunds", everyMs: 5 * 60_000, run: () => d.payments.syncPendingRefunds() },
    { name: "payments.reconcile", everyMs: 60_000, run: () => d.payments.reconcile() },
    { name: "notifications.reminders", everyMs: 5 * 60_000, run: () => d.notifications.enqueueReminders() },
    { name: "notifications.deliver", everyMs: 5_000, run: async () => { const r = await d.notifications.deliverDue(); return r.sent; } },
  ];
}
