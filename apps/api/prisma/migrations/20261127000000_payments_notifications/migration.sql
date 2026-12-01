-- Payment status for a second payment against an already-paid appointment
ALTER TYPE "PaymentStatus" ADD VALUE 'DUPLICATE';

-- Payment
ALTER TABLE "Payment" ADD COLUMN "capturedAt" TIMESTAMPTZ,
ADD COLUMN "appliedAt" TIMESTAMPTZ;

-- PaymentWebhookEvent
ALTER TABLE "PaymentWebhookEvent" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lastError" TEXT;

-- Refund: one refund per (payment, trigger); retry bookkeeping
ALTER TABLE "Refund" ADD COLUMN "triggerKey" TEXT NOT NULL DEFAULT 'LEGACY',
ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lastError" TEXT,
ADD COLUMN "nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
ADD COLUMN "lockedUntil" TIMESTAMPTZ,
ADD COLUMN "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE "Refund" ALTER COLUMN "triggerKey" DROP DEFAULT;
CREATE UNIQUE INDEX "Refund_paymentId_triggerKey_key" ON "Refund"("paymentId", "triggerKey");
CREATE INDEX "Refund_status_nextAttemptAt_idx" ON "Refund"("status", "nextAttemptAt");

-- Notification: idempotent enqueue and delivery backoff
ALTER TABLE "Notification" ADD COLUMN "dedupeKey" TEXT,
ADD COLUMN "nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE "Notification" SET "dedupeKey" = "id"::text WHERE "dedupeKey" IS NULL;
ALTER TABLE "Notification" ALTER COLUMN "dedupeKey" SET NOT NULL;
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- OutboxEvent: retry with backoff instead of immediate retries
ALTER TABLE "OutboxEvent" ADD COLUMN "nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
ADD COLUMN "lastError" TEXT;
DROP INDEX IF EXISTS "OutboxEvent_status_createdAt_idx";
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");

