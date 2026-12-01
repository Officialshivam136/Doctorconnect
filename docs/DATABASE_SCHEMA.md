# Database Schema

Source of truth: `apps/api/prisma/schema.prisma`. Migrations: `apps/api/prisma/migrations`. This file explains conventions and the constraints Prisma cannot express.

## Conventions
- UUID primary keys (`@db.Uuid`, `gen_random_uuid()`).
- Money: integer **paise** (`Int`/`BigInt`), never floats. Currency column defaults `INR`.
- Timestamps: `timestamptz` in UTC. Clinics carry an IANA `timezone` (default `Asia/Kolkata`); availability rules are stored as local wall-clock times + timezone and expanded to UTC at query time.
- Soft delete (`deletedAt`) on User, Doctor, Organization, Clinic, Review. Medical/audit/payment records are **not** hard-deleted (retention rules; erasure handled by a dedicated workflow).
- Enums are Postgres enums.

## Models (grouped)
Identity: `User`, `Session`, `OtpChallenge`, `MfaSecret`.
Patients: `Patient`, `PatientDependent`.
Providers: `Doctor`, `DoctorCredential`, `DoctorVerification`, `Specialization`, `DoctorSpecialization`.
Organizations: `Organization`, `OrganizationMember`, `Clinic` (with PostGIS point), `DoctorClinic`.
Scheduling: `AvailabilityRule`, `AvailabilityException`, `SlotReservation`, `Appointment`.
Money: `Payment`, `PaymentWebhookEvent`, `Refund`, `ProviderSettlement`, `Subscription`, `Invoice`.
Clinical: `Consultation`, `MedicalRecord`, `PatientConsent`, `ConsentAccessLog`.
Other: `Review`, `Notification`, `AuditLog`, `OutboxEvent`, `IdempotencyKey`.

## Constraints added in raw SQL migrations (not expressible in Prisma)
1. `CREATE EXTENSION postgis, btree_gist, pgcrypto;`
2. **No overlapping active reservations**
   ```sql
   ALTER TABLE "SlotReservation" ADD CONSTRAINT slot_no_overlap
     EXCLUDE USING gist ("doctorId" WITH =, tstzrange("startsAt","endsAt",'[)') WITH &&)
     WHERE ("status" IN ('HELD','CONFIRMED'));
   ALTER TABLE "SlotReservation" ADD CONSTRAINT slot_range_valid CHECK ("endsAt" > "startsAt");
   ```
3. `Clinic.location geography(Point,4326)` + GiST index; FTS `tsvector` generated column + GIN index on Doctor search text.
4. CHECKs: `amountPaise >= 0`, `refund <= payment`, rating 1..5.
5. Partial unique index: one active `Review` per appointment; one `Payment` captured per appointment.

## Idempotency
`IdempotencyKey(userId, key)` unique; stores request hash and response snapshot.

## Additions in Phase 4
- `Doctor.payAtClinicEnabled`; `Appointment.cancelledBy`, `cancelledLate`, `rescheduleCount`; `DoctorCredential.scanStatus` (`ScanStatus`: PENDING, CLEAN, INFECTED, ERROR) and `scannedAt`.
- Constraint `appt_person_no_overlap` (exclusion on `patientId:dependentId-or-self` and time range, active statuses only), index `appt_doctor_active_idx`, index `reservation_hold_expiry_idx`.
- Earlier additions in the resolution pass: `MfaSecret.lastUsedStep`, `MfaRecoveryCode`, `OrganizationVerification`, `OrganizationInvite`, trigram and lat/lng indexes.
- `checkDatabase()` (run at API startup) asserts the safety-critical constraints, extensions, encoding and migration state exist.


## Additions in Phase 5 (migration `20261127000000_payments_notifications`)
- `PaymentStatus` gains `DUPLICATE` (a second payment for an appointment that already holds a captured one; refunded in full and then shown as `REFUNDED`).
- `Payment.capturedAt`, `Payment.appliedAt` (null = captured but the appointment engine has not acted on it yet).
- `Refund.triggerKey` with **unique `(paymentId, triggerKey)`**, plus `attempts`, `lastError`, `nextAttemptAt`, `lockedUntil`, `updatedAt` and index `(status, nextAttemptAt)`.
- `PaymentWebhookEvent.attempts`, `lastError`; the payload column holds only ids, amounts and statuses.
- `Notification.dedupeKey` (**unique**) and `nextAttemptAt`.
- `OutboxEvent.nextAttemptAt`, `lastError`; index `(status, nextAttemptAt)` replaces `(status, createdAt)`.
- Existing money constraints relied on: `payment_one_captured_per_appt` (partial unique index on captured payments), `refund_amount_pos`, `payment_amount_nonneg`.
- `checkDatabase()` now also refuses to start without `payment_one_captured_per_appt`, `Refund_paymentId_triggerKey_key`, `Payment_providerOrderId_key`, `PaymentWebhookEvent_provider_eventId_key` and `Notification_dedupeKey_key`.
- "Never refund more than was paid" is enforced by the service under a row lock (sum of live refunds is checked before each insert) and verified by tests; it is not a database constraint.


## Phase 6 and 7
No schema changes. (Family members, earnings and the admin overview read existing tables.)



## Phase 10 (migration `20261201000000_engagement_features`)
- `NotificationChannel` gains `IN_APP`; `Notification.readAt` (only in-app rows can be read: a CHECK enforces it). New `NotificationPreference` (one row per user; no row means everything on).
- `Review` gains `hiddenReason`, `moderatedAt`, `moderatedById`, `reportedAt`, `reportReason`, `editedAt`. CHECKs: rating 1 to 5; a HIDDEN review must have a reason.
- New `Prescription` (one per appointment; `content` and `privateNotes` are encrypted `enc:v1:` text; `status` DRAFT or ISSUED; `version`, `issuedAt`, `amendedAt`; a CHECK requires `issuedAt` once ISSUED).
- New `Complaint` (human ticket number from a sequence, `category`, `status`, `assignedToId`, optional `appointmentId`) and `ComplaintMessage` (encrypted `body`, an `internal` flag for staff-only notes).
- The generated migration also proposed dropping the hand-written search indexes and `Doctor.searchVector` (Prisma cannot see them); those lines were removed. Check for the same whenever a migration is generated with `prisma migrate diff`.
