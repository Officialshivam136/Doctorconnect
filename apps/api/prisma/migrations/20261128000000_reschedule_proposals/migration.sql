-- Provider-proposed reschedules (the patient answers; the original slot stays booked meanwhile).
CREATE TYPE "ProposalStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'EXPIRED');

CREATE TABLE "RescheduleProposal" (
    "id" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "proposedByUserId" UUID NOT NULL,
    "clinicId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ NOT NULL,
    "endsAt" TIMESTAMPTZ NOT NULL,
    "note" TEXT,
    "status" "ProposalStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "respondedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RescheduleProposal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RescheduleProposal_appointmentId_status_idx" ON "RescheduleProposal"("appointmentId", "status");
CREATE INDEX "RescheduleProposal_expiresAt_idx" ON "RescheduleProposal"("expiresAt");

ALTER TABLE "RescheduleProposal" ADD CONSTRAINT "RescheduleProposal_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- At most one open proposal per appointment, enforced by the database so two staff members cannot both propose.
CREATE UNIQUE INDEX reschedule_proposal_one_pending ON "RescheduleProposal" ("appointmentId") WHERE "status" = 'PENDING';
