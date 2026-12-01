import { localParts, minutes, weekdayOf, zonedToUtc } from "../../platform/time.js";

export type RuleLike = { id: string; clinicId: string; weekday: number; startMinute: number; endMinute: number; slotMinutes: number; mode: "IN_PERSON" | "ONLINE"; active: boolean };
export type Interval = { startsAt: Date; endsAt: Date };
export type Slot = { startsAt: Date; endsAt: Date; clinicId: string; mode: "IN_PERSON" | "ONLINE"; slotMinutes: number; ruleId: string };

const overlaps = (a: Interval, b: Interval) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

/**
 * THE slot definition. A slot exists iff a rule generates it and nothing blocks it:
 *  - rule is active and its weekday matches the clinic-local date;
 *  - it starts on a slot boundary inside the rule's window and finishes before the window ends;
 *  - it starts at least `leadMinutes` from now;
 *  - it does not overlap a leave/exception interval;
 *  - it does not overlap an active reservation (CONFIRMED, or HELD and not yet expired).
 * The SQL used by search (search.postgres.ts, `date` filter) must stay equivalent; a test compares both.
 */
export function generateSlots(opts: {
  date: string; tz: string; rules: RuleLike[]; exceptions: Interval[]; reservations: (Interval & { status: string; holdExpiresAt: Date | null })[];
  now: Date; leadMinutes: number;
}): Slot[] {
  const earliest = new Date(opts.now.getTime() + minutes(opts.leadMinutes));
  const live = opts.reservations.filter((r) => r.status === "CONFIRMED" || (r.status === "HELD" && (!r.holdExpiresAt || r.holdExpiresAt > opts.now)));
  const out: Slot[] = [];
  for (const rule of opts.rules) {
    if (!rule.active || rule.weekday !== weekdayOf(opts.date)) continue;
    for (let m = rule.startMinute; m + rule.slotMinutes <= rule.endMinute; m += rule.slotMinutes) {
      const startsAt = zonedToUtc(opts.date, m, opts.tz);
      const slot = { startsAt, endsAt: new Date(startsAt.getTime() + minutes(rule.slotMinutes)) };
      if (startsAt < earliest) continue;
      if (opts.exceptions.some((x) => overlaps(slot, x))) continue;
      if (live.some((r) => overlaps(slot, r))) continue;
      out.push({ ...slot, clinicId: rule.clinicId, mode: rule.mode, slotMinutes: rule.slotMinutes, ruleId: rule.id });
    }
  }
  return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/**
 * Which rule (if any) defines a slot starting at `startsAt`? Used to validate a booking request against the
 * schedule without trusting the client: the instant must sit exactly on a generated boundary.
 */
export function matchRule(rules: RuleLike[], startsAt: Date, tz: string, mode: "IN_PERSON" | "ONLINE") {
  const { minute, weekday, second } = localParts(startsAt, tz);
  if (second !== 0 || startsAt.getUTCMilliseconds() !== 0) return null;
  return rules.find((r) =>
    r.active && r.mode === mode && r.weekday === weekday && minute >= r.startMinute && minute + r.slotMinutes <= r.endMinute &&
    (minute - r.startMinute) % r.slotMinutes === 0) ?? null;
}
