-- AlterTable
ALTER TABLE "Doctor" ADD COLUMN     "payAtClinicEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "cancelledBy" TEXT,
ADD COLUMN     "cancelledLate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "rescheduleCount" INTEGER NOT NULL DEFAULT 0;

