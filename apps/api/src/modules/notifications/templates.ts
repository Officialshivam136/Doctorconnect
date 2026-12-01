/**
 * Notification wording. Rules (tested): no visit reason, no diagnosis, no specialization, no patient name in anything
 * that can appear on a lock screen. SMS carries only a time (and an amount for money); email may also name the
 * doctor and clinic, because it is read in an inbox the patient chose, not on a locked phone.
 */
export type TemplateName =
  | "appointment_confirmed" | "appointment_new" | "appointment_request_sent" | "appointment_request_received"
  | "appointment_cancelled_by_provider" | "appointment_cancelled_by_patient" | "appointment_rejected" | "appointment_request_expired"
  | "appointment_rescheduled" | "appointment_reschedule_proposed" | "appointment_no_show" | "payment_received" | "refund_initiated" | "refund_processed"
  | "reminder_24h" | "reminder_1h"
  | "prescription_ready" | "prescription_updated" | "review_received" | "complaint_updated";

export type Vars = { startsAt: string; timezone: string; doctor: string; clinic: string; mode: string; amountPaise?: number; fromStartsAt?: string; ticket?: string };
export type Rendered = { subject: string; text: string; smsVars: string[] };

const inr = (paise: number) => `Rs ${(paise / 100).toFixed(2)}`;
export function formatWhen(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}
const place = (v: Vars) => (v.mode === "ONLINE" ? "as an online consultation" : `at ${v.clinic}`);
export const SIGN = "\n\nDoctorConnect\nThis is an automated message. Please do not share it with others.";
const sign = SIGN;

const T: Record<TemplateName, (v: Vars, when: string) => Rendered> = {
  appointment_confirmed: (v, w) => ({ subject: "Your appointment is confirmed", text: `Your appointment with ${v.doctor} ${place(v)} is confirmed for ${w}.${sign}`, smsVars: [w] }),
  appointment_new: (v, w) => ({ subject: "New appointment booked", text: `A new appointment has been booked for ${w} ${place(v)}.${sign}`, smsVars: [w] }),
  appointment_request_sent: (v, w) => ({ subject: "Your booking request was sent", text: `Your request for ${w} with ${v.doctor} has been sent. You will be notified when the doctor responds.${sign}`, smsVars: [w] }),
  appointment_request_received: (_v, w) => ({ subject: "New booking request", text: `You have a new booking request for ${w}. Please respond in DoctorConnect.${sign}`, smsVars: [w] }),
  appointment_cancelled_by_provider: (v, w) => ({ subject: "Your appointment was cancelled", text: `Your appointment on ${w} with ${v.doctor} was cancelled by the provider. If you paid online, you will be refunded in full.${sign}`, smsVars: [w] }),
  appointment_cancelled_by_patient: (_v, w) => ({ subject: "An appointment was cancelled", text: `The appointment on ${w} was cancelled by the patient.${sign}`, smsVars: [w] }),
  appointment_rejected: (v, w) => ({ subject: "Your booking request was declined", text: `Your request for ${w} with ${v.doctor} could not be accepted. If you paid online, you will be refunded in full.${sign}`, smsVars: [w] }),
  appointment_request_expired: (v, w) => ({ subject: "Your booking request expired", text: `Your request for ${w} with ${v.doctor} was not answered in time and has expired. If you paid online, you will be refunded in full.${sign}`, smsVars: [w] }),
  appointment_rescheduled: (v, w) => ({ subject: "Your appointment time changed", text: `The appointment ${v.fromStartsAt ? `that was on ${formatWhen(v.fromStartsAt, v.timezone)} ` : ""}has been moved to ${w} ${place(v)}.${sign}`, smsVars: [w] }),
  appointment_reschedule_proposed: (v, w) => ({ subject: "A new time is proposed for your appointment", text: `${v.doctor} has proposed moving your appointment${v.fromStartsAt ? ` on ${formatWhen(v.fromStartsAt, v.timezone)}` : ""} to ${w}. Your current time stays booked until you answer in DoctorConnect. If the new time does not suit you, you can decline and be refunded in full.${sign}`, smsVars: [w] }),
  appointment_no_show: (_v, w) => ({ subject: "You missed your appointment", text: `You were marked as not attending your appointment on ${w}.${sign}`, smsVars: [w] }),
  payment_received: (v, w) => ({ subject: "Payment received", text: `We received your payment of ${inr(v.amountPaise ?? 0)} for the appointment on ${w}.${sign}`, smsVars: [inr(v.amountPaise ?? 0)] }),
  refund_initiated: (v, w) => ({ subject: "Your refund has started", text: `A refund of ${inr(v.amountPaise ?? 0)} for the appointment on ${w} has been started. Banks usually take 5 to 7 working days.${sign}`, smsVars: [inr(v.amountPaise ?? 0)] }),
  refund_processed: (v, w) => ({ subject: "Your refund was processed", text: `Your refund of ${inr(v.amountPaise ?? 0)} for the appointment on ${w} has been processed. It may take a few days to show in your account.${sign}`, smsVars: [inr(v.amountPaise ?? 0)] }),
  reminder_24h: (v, w) => ({ subject: "Appointment reminder", text: `Reminder: you have an appointment on ${w} ${place(v)}.${sign}`, smsVars: [w] }),
  reminder_1h: (v, w) => ({ subject: "Your appointment is soon", text: `Reminder: your appointment starts at ${w} ${place(v)}.${sign}`, smsVars: [w] }),
  // Nothing below names a diagnosis or a medicine: that stays inside the signed-in app.
  prescription_ready: (v, w) => ({ subject: "Your visit summary is ready", text: `${v.doctor} has shared the summary of your visit on ${w}. Sign in to DoctorConnect to read it.${sign}`, smsVars: [w] }),
  prescription_updated: (v, w) => ({ subject: "Your visit summary was updated", text: `${v.doctor} has updated the summary of your visit on ${w}. Sign in to DoctorConnect to read it.${sign}`, smsVars: [w] }),
  review_received: (_v, w) => ({ subject: "You have a new review", text: `A patient has reviewed the visit on ${w}. Sign in to DoctorConnect to read it.${sign}`, smsVars: [w] }),
  complaint_updated: (v) => ({ subject: "An update on your support request", text: `There is an update on your support request ${v.ticket ?? ""}. Sign in to DoctorConnect to read it.${sign}`, smsVars: [v.ticket ?? ""] }),
};

/** Title and body for the in-app inbox: the same wording as the email, without the automated-message footer. */
export function renderInApp(template: TemplateName, v: Vars): { title: string; body: string } {
  const r = render(template, v);
  return { title: r.subject, body: r.text.endsWith(SIGN) ? r.text.slice(0, -SIGN.length) : r.text };
}

export const TEMPLATE_NAMES = Object.keys(T) as TemplateName[];
export const isTemplate = (s: string): s is TemplateName => s in T;
export function render(template: TemplateName, v: Vars): Rendered {
  return T[template](v, formatWhen(v.startsAt, v.timezone));
}
