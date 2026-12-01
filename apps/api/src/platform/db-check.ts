import type { PrismaClient } from "@prisma/client";

export type DbCheck = { problems: string[]; warnings: string[] };

/** Database-level guarantees the application relies on. If any is missing the API must not serve traffic. */
const REQUIRED_CONSTRAINTS = [
  ["slot_no_overlap", "a doctor could be double-booked"],
  ["slot_range_valid", "reservations with inverted time ranges would be accepted"],
  ["appt_person_no_overlap", "one person could hold overlapping appointments"],
] as const;
/** Unique indexes whose absence would allow double payment, double refund or double notification. */
const REQUIRED_INDEXES = [
  ["payment_one_captured_per_appt", "an appointment could hold two captured payments"],
  ["Refund_paymentId_triggerKey_key", "one trigger could refund the same payment twice"],
  ["Payment_providerOrderId_key", "a gateway order could be recorded twice"],
  ["PaymentWebhookEvent_provider_eventId_key", "a redelivered webhook could be applied twice"],
  ["Notification_dedupeKey_key", "a redelivered event could notify a user twice"],
] as const;
const REQUIRED_EXTENSIONS = [
  ["btree_gist", "the double-booking exclusion constraints cannot exist without it"],
  ["pg_trgm", "name and specialization search indexes depend on it"],
] as const;

/**
 * Verifies the database is what the code assumes: UTF-8 encoding (Hindi and other Indian-language text), a real
 * locale (case-insensitive matching and trigram search misbehave under plain "C"), the required extensions, the
 * safety constraints, and that no migration is half-applied. Run at startup; the API refuses to start on problems.
 */
export async function checkDatabase(prisma: PrismaClient, opts: { production: boolean }): Promise<DbCheck> {
  const problems: string[] = [];
  const warnings: string[] = [];

  const [info] = await prisma.$queryRaw<{ enc: string; ctype: string }[]>`
    SELECT pg_encoding_to_char(encoding) AS enc, datctype AS ctype FROM pg_database WHERE datname = current_database()`;
  if (info?.enc !== "UTF8") problems.push(`Database encoding is ${info?.enc}, must be UTF8 (Hindi and other scripts would be corrupted or rejected)`);
  if (info && ["C", "POSIX"].includes(info.ctype)) {
    const msg = `Database ctype is "${info.ctype}"; use a UTF-8 locale (e.g. en_US.UTF-8 or C.UTF-8) so case-insensitive and trigram matching work for non-ASCII text`;
    (opts.production ? problems : warnings).push(msg);
  }

  const ext = new Set((await prisma.$queryRaw<{ extname: string }[]>`SELECT extname FROM pg_extension`).map((r) => r.extname));
  for (const [name, why] of REQUIRED_EXTENSIONS) if (!ext.has(name)) problems.push(`Extension ${name} is missing: ${why}`);
  if (!ext.has("postgis")) warnings.push("PostGIS is not installed: radius search uses the slower Haversine fallback");

  const have = new Set((await prisma.$queryRaw<{ conname: string }[]>`SELECT conname FROM pg_constraint`).map((r) => r.conname));
  for (const [name, why] of REQUIRED_CONSTRAINTS) if (!have.has(name)) problems.push(`Constraint ${name} is missing: ${why}`);

  const idx = new Set((await prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`).map((r) => r.indexname));
  for (const [name, why] of REQUIRED_INDEXES) if (!idx.has(name)) problems.push(`Index ${name} is missing: ${why}`);

  const unfinished = await prisma.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL`.catch(() => null);
  if (unfinished === null) problems.push("Migrations table not found: run `prisma migrate deploy`");
  else if (unfinished.length) problems.push(`Unfinished migration(s): ${unfinished.map((m) => m.migration_name).join(", ")}`);

  return { problems, warnings };
}
