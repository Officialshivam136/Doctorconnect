-- Substring search (ILIKE '%q%') on names and specialization labels uses trigram GIN indexes.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX doctor_name_trgm ON "Doctor" USING gin ("displayName" gin_trgm_ops);
CREATE INDEX specialization_en_trgm ON "Specialization" USING gin ("nameEn" gin_trgm_ops);
CREATE INDEX specialization_hi_trgm ON "Specialization" USING gin ("nameHi" gin_trgm_ops);

-- Radius search without PostGIS filters by bounding box first; this index serves that box.
CREATE INDEX clinic_lat_lng_idx ON "Clinic" ("latitude", "longitude") WHERE "deletedAt" IS NULL;
