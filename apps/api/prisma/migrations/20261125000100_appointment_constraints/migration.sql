-- One person cannot hold two overlapping active appointments, whichever doctor they are with.
-- Identity = the patient account plus the dependent (or "self"). Enforced by the database so concurrent
-- requests cannot slip past an application check.
ALTER TABLE "Appointment"
  ADD CONSTRAINT appt_person_no_overlap
  EXCLUDE USING gist (
    ("patientId"::text || ':' || COALESCE("dependentId"::text, 'self')) WITH =,
    tstzrange("startsAt", "endsAt", '[)') WITH &&
  ) WHERE ("status" IN ('PENDING_PAYMENT', 'PENDING_APPROVAL', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'));

-- Speeds the "upcoming active appointments" guards and the expiry sweep.
CREATE INDEX appt_doctor_active_idx ON "Appointment" ("doctorId", "startsAt")
  WHERE "status" IN ('PENDING_PAYMENT', 'PENDING_APPROVAL', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS');
CREATE INDEX reservation_hold_expiry_idx ON "SlotReservation" ("holdExpiresAt") WHERE "status" = 'HELD';
