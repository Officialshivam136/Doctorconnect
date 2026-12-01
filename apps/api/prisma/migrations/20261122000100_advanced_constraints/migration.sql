-- Required: btree_gist enables the exclusion constraint that makes double-booking impossible.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- A doctor can never have two overlapping active (HELD / CONFIRMED) reservations.
-- Enforced by the database regardless of application logic or race conditions.
ALTER TABLE "SlotReservation"
  ADD CONSTRAINT slot_range_valid CHECK ("endsAt" > "startsAt");

ALTER TABLE "SlotReservation"
  ADD CONSTRAINT slot_no_overlap
  EXCLUDE USING gist (
    "doctorId" WITH =,
    tstzrange("startsAt", "endsAt", '[)') WITH &&
  ) WHERE ("status" IN ('HELD', 'CONFIRMED'));

-- Money / rating sanity.
ALTER TABLE "Payment"  ADD CONSTRAINT payment_amount_nonneg CHECK ("amountPaise" >= 0 AND "commissionPaise" >= 0);
ALTER TABLE "Refund"   ADD CONSTRAINT refund_amount_pos CHECK ("amountPaise" > 0);
ALTER TABLE "Review"   ADD CONSTRAINT review_rating_range CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "Appointment" ADD CONSTRAINT appt_range_valid CHECK ("endsAt" > "startsAt" AND "feePaise" >= 0);
ALTER TABLE "AvailabilityRule" ADD CONSTRAINT avail_minutes_valid
  CHECK ("weekday" BETWEEN 0 AND 6 AND "startMinute" >= 0 AND "endMinute" <= 1440 AND "endMinute" > "startMinute" AND "slotMinutes" > 0);

-- At most one captured payment per appointment.
CREATE UNIQUE INDEX payment_one_captured_per_appt ON "Payment" ("appointmentId") WHERE "status" = 'CAPTURED';

-- Full-text search over doctors (name + bio).
ALTER TABLE "Doctor" ADD COLUMN "searchVector" tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', coalesce("displayName", '') || ' ' || coalesce("bio", ''))) STORED;
CREATE INDEX doctor_search_gin ON "Doctor" USING gin ("searchVector");

-- Optional PostGIS: radius search. Skipped (with a notice) where PostGIS is unavailable;
-- search then falls back to city/locality/PIN filtering. Production/CI use PostGIS images.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS postgis;
  ALTER TABLE "Clinic" ADD COLUMN "geo" geography(Point, 4326)
    GENERATED ALWAYS AS (
      CASE WHEN "longitude" IS NOT NULL AND "latitude" IS NOT NULL
           THEN ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)::geography END
    ) STORED;
  CREATE INDEX clinic_geo_gist ON "Clinic" USING gist ("geo");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'PostGIS unavailable (%); radius search disabled in this database', SQLERRM;
END $$;
