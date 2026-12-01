import type { PrismaClient } from "@prisma/client";

/**
 * What an operator needs to see at a glance: work waiting for a human, and signs that background jobs are stuck.
 * Counts only: no personal data.
 */
export class OpsService {
  constructor(private prisma: PrismaClient, private clock: () => Date = () => new Date()) {}

  async overview() {
    const now = this.clock();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const startOfDay = new Date(now.getTime() - (now.getTime() % 86_400_000)); // UTC day: an approximation for a dashboard tile
    const [reportedReviews, supportOpen, doctorsAwaiting, orgsAwaiting, refundsFailed, refundsPending, outboxFailed, outboxStuck, notificationsDead, notificationsStuck, unapplied, appointmentsToday] = await Promise.all([
      this.prisma.review.count({ where: { status: "PUBLISHED", reportedAt: { not: null }, deletedAt: null } }),
      this.prisma.complaint.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
      this.prisma.doctor.count({ where: { verificationStatus: { in: ["SUBMITTED", "UNDER_REVIEW"] }, deletedAt: null } }),
      this.prisma.organization.count({ where: { verificationStatus: { in: ["SUBMITTED", "UNDER_REVIEW"] }, deletedAt: null } }),
      this.prisma.refund.count({ where: { status: "FAILED" } }),
      this.prisma.refund.count({ where: { status: "PENDING", createdAt: { lt: ago(30 * 60_000) } } }),
      this.prisma.outboxEvent.count({ where: { status: "FAILED" } }),
      this.prisma.outboxEvent.count({ where: { status: "PENDING", createdAt: { lt: ago(5 * 60_000) } } }),
      this.prisma.notification.count({ where: { status: "DEAD", createdAt: { gt: ago(7 * 86_400_000) } } }),
      this.prisma.notification.count({ where: { status: "QUEUED", createdAt: { lt: ago(15 * 60_000) } } }),
      this.prisma.payment.count({ where: { status: "CAPTURED", appliedAt: null, updatedAt: { lt: ago(5 * 60_000) } } }),
      this.prisma.appointment.count({ where: { createdAt: { gte: startOfDay } } }),
    ]);
    return {
      awaitingReview: { doctors: doctorsAwaiting, organizations: orgsAwaiting, reportedReviews, supportRequests: supportOpen },
      /** Anything non-zero below needs a person. */
      attention: {
        failedRefunds: refundsFailed, refundsPendingOver30Min: refundsPending, failedOutboxEvents: outboxFailed, outboxEventsStuckOver5Min: outboxStuck,
        deadNotificationsLast7Days: notificationsDead, notificationsQueuedOver15Min: notificationsStuck, capturedPaymentsNotApplied: unapplied,
      },
      bookingsCreatedToday: appointmentsToday,
      generatedAt: now.toISOString(),
    };
  }
}
