/** Timezone helpers. All instants are UTC; clinic-local wall-clock time is only used to expand weekly schedules. */

function parts(tz: string, utcMs: number) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return { y: +p.year!, mo: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, s: +p.second! };
}

/** Offset of `tz` from UTC at the given instant, in ms (local = utc + offset). */
function offsetMs(tz: string, utcMs: number) {
  const p = parts(tz, Math.floor(utcMs / 1000) * 1000);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(utcMs / 1000) * 1000;
}

/** The UTC instant at which the wall clock in `tz` reads `minuteOfDay` on `date` (YYYY-MM-DD). DST-safe. */
export function zonedToUtc(date: string, minuteOfDay: number, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  const first = naive - offsetMs(tz, naive);
  return new Date(naive - offsetMs(tz, first)); // second pass settles instants near an offset change
}

/** Clinic-local calendar date, minute-of-day and weekday (0 = Sunday) of a UTC instant. */
export function localParts(instant: Date, tz: string) {
  const p = parts(tz, instant.getTime());
  const date = `${String(p.y).padStart(4, "0")}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  return { date, minute: p.h * 60 + p.mi, weekday: new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay(), second: p.s };
}

export function addDays(date: string, n: number) {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const minutes = (n: number) => n * 60_000;
export const hours = (n: number) => n * 3_600_000;
