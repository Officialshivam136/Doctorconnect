export const IST = "Asia/Kolkata";

/** Integer paise to a rupee string with Indian digit grouping: 123456 -> ₹1,234.56; 50000 -> ₹500. */
export function rupees(paise: number): string {
  const whole = paise % 100 === 0;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(paise / 100);
}

const loc = (l: string) => (l === "hi" ? "hi-IN" : "en-IN");
export function fmtDateTime(iso: string, tz = IST, locale = "en"): string {
  return new Intl.DateTimeFormat(loc(locale), { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}
export const fmtDate = (iso: string, tz = IST, locale = "en") => new Intl.DateTimeFormat(loc(locale), { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
export const fmtTime = (iso: string, tz = IST, locale = "en") => new Intl.DateTimeFormat(loc(locale), { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));

/** Today's calendar date in India as YYYY-MM-DD, whatever the browser's own time zone. */
export const todayIst = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "YYYY-MM-DD" shown as a short day label in the user's language. */
export const dayLabel = (date: string, locale = "en") => new Intl.DateTimeFormat(loc(locale), { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00Z`));

/** Minutes since midnight to "HH:MM"; and back. */
export const minToHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const hhmmToMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** Whole minutes, hours or days from now to a future instant, for hold countdowns. Never negative. */
export function secondsUntil(iso: string, now = Date.now()) {
  return Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000));
}
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** A user-entered rupee amount ("500", "499.50") to integer paise, or null if it is not a valid amount. Never uses floating-point rounding. */
export function toPaise(input: string): number | null {
  const m = /^\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}
export const paiseToInput = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));
