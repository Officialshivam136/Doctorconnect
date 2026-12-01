import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { I18nProvider } from "@/lib/i18n";
import { Modal, Tabs, TextField, ToastProvider } from "@/components/ui";
import { PaymentPanel } from "@/components/payment-panel";
import { SlotPicker } from "@/components/slot-picker";
import { ProviderActions } from "@/components/provider-actions";
import { DoctorCard } from "@/components/doctor-card";
import { AppointmentCard } from "@/components/appointment-bits";
import { addDays, todayIst } from "@/lib/format";
import type { Appointment, DoctorSummary } from "@/lib/types";

const wrap = (ui: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider><ToastProvider>{ui}</ToastProvider></I18nProvider></QueryClientProvider>,
);
type Reply = { status?: number; body: unknown };
/** Replies to API calls in order and records them. */
function mockApi(replies: Reply[] | Reply | ((url: string, init: RequestInit) => Reply)) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const f = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = typeof replies === "function" ? replies(url, init) : Array.isArray(replies) ? replies.shift()! : replies;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", f);
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); delete (window as { Razorpay?: unknown }).Razorpay; });

describe("form fields", () => {
  it("tie the label, hint and error to the control for screen readers", () => {
    const { rerender } = render(<TextField label="Mobile number" hint="10 digits" />);
    const input = screen.getByLabelText("Mobile number");
    expect(input).toHaveAccessibleDescription("10 digits");
    rerender(<TextField label="Mobile number" hint="10 digits" error="Enter a valid number" />);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Enter a valid number");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid number");
  });
});

describe("tabs", () => {
  it("expose roles and state, and move with the arrow keys", async () => {
    const onChange = vi.fn();
    render(<Tabs label="Views" value="a" onChange={onChange} tabs={[{ id: "a", label: "One" }, { id: "b", label: "Two" }, { id: "c", label: "Three" }]} />);
    expect(screen.getByRole("tablist", { name: "Views" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("tabindex", "-1");
    screen.getByRole("tab", { name: "One" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenCalledWith("b");
    await userEvent.keyboard("{ArrowLeft}"); // focus is now on Two, so this goes back to One
    expect(onChange).toHaveBeenLastCalledWith("a");
    screen.getByRole("tab", { name: "One" }).focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(onChange).toHaveBeenLastCalledWith("c"); // wraps round from the first to the last
  });
});

describe("dialog", () => {
  it("is labelled by its title, and renders nothing inside while closed", () => {
    const { rerender } = render(<Modal open={false} onClose={() => {}} title="Cancel this appointment?"><p>secret body</p></Modal>);
    expect(screen.queryByText("secret body")).not.toBeInTheDocument();
    rerender(<Modal open onClose={() => {}} title="Cancel this appointment?"><p>secret body</p></Modal>);
    expect(screen.getByRole("dialog", { name: "Cancel this appointment?" })).toBeInTheDocument();
    expect(screen.getByText("secret body")).toBeInTheDocument();
  });
});

describe("payment panel", () => {
  const order = { paymentId: "p1", provider: "MOCK", orderId: "order_abc123", keyId: "k", amountPaise: 50000, currency: "INR", holdExpiresAt: null };
  const verified = { appointmentId: "a1", appointmentStatus: "CONFIRMED", payments: [], result: "APPLIED" };

  it("with the test gateway: creates the order, plays the customer, then verifies with the server; it never marks anything paid itself", async () => {
    const calls = mockApi([{ body: { data: order } }, { body: { data: { orderId: "order_abc123", paymentId: "pay_1", signature: "sig" } } }, { body: { data: verified } }]);
    const changed = vi.fn();
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} onChanged={changed} />);
    await userEvent.click(screen.getByRole("button", { name: /Pay ₹500/ }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/v1/payments/orders", "POST /api/v1/payments/dev/simulate", "POST /api/v1/payments/verify"]);
    expect(calls[0]!.body).toEqual({ appointmentId: "a1" }); // the client never sends an amount
    expect(calls[2]!.body).toEqual({ orderId: "order_abc123", paymentId: "pay_1", signature: "sig" });
  });

  it("with Razorpay: opens checkout with the server's order and relays the result for verification", async () => {
    const calls = mockApi([{ body: { data: { ...order, provider: "RAZORPAY", keyId: "rzp_test_k" } } }, { body: { data: verified } }]);
    let opts: Record<string, unknown> = {};
    (window as unknown as { Razorpay: unknown }).Razorpay = class { constructor(o: Record<string, unknown>) { opts = o; } on() {} open() { (opts.handler as (r: unknown) => void)({ razorpay_order_id: "order_abc123", razorpay_payment_id: "pay_9", razorpay_signature: "sigX" }); } };
    const changed = vi.fn();
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} onChanged={changed} />);
    await userEvent.click(screen.getByRole("button", { name: /Pay ₹500/ }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(opts).toMatchObject({ key: "rzp_test_k", order_id: "order_abc123", amount: 50000, currency: "INR" });
    expect(calls[1]!.body).toEqual({ orderId: "order_abc123", paymentId: "pay_9", signature: "sigX" });
  });

  it("explains a closed checkout window and lets the patient try again", async () => {
    mockApi([{ body: { data: { ...order, provider: "RAZORPAY" } } }]);
    (window as unknown as { Razorpay: unknown }).Razorpay = class { o: Record<string, unknown>; constructor(o: Record<string, unknown>) { this.o = o; } on() {} open() { ((this.o.modal as { ondismiss: () => void }).ondismiss)(); } };
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /Pay ₹500/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not completed/i);
    expect(screen.getByRole("button", { name: /Pay ₹500/ })).toBeEnabled();
  });

  it("tells the patient when the gateway says the payment failed, and that they were not charged", async () => {
    mockApi([{ body: { data: order } }, { body: { data: { orderId: "o", paymentId: "p", signature: "s" } } }, { body: { data: { ...verified, result: "FAILED" } } }]);
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /Pay ₹500/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not been charged/i);
  });

  it("shows a calm message when payments are down, keeping the hold", async () => {
    mockApi([{ status: 503, body: { error: { code: "PAYMENT_GATEWAY_UNAVAILABLE", message: "x" } } }]);
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /Pay ₹500/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/slot is held/i);
  });

  it("disables paying once the hold has run out", () => {
    wrap(<PaymentPanel appointmentId="a1" amountPaise={50000} holdExpiresAt={new Date(Date.now() - 1000).toISOString()} onChanged={() => {}} />);
    expect(screen.getByRole("button", { name: /Pay ₹500/ })).toBeDisabled();
    expect(screen.getByRole("timer")).toHaveTextContent(/ended/i);
  });
});

describe("slot picker", () => {
  const clinics = [{ id: "c1", name: "Sector 18 Clinic", addressLine: "x", locality: "Sector 18", city: "Noida", timezone: "Asia/Kolkata" }];
  const d1 = addDays(todayIst(), 2), d2 = addDays(todayIst(), 3);
  const slot = (date: string, hhmmUtc: string, mode: "IN_PERSON" | "ONLINE" = "IN_PERSON") => ({ startsAt: `${date}T${hhmmUtc}:00.000Z`, endsAt: `${date}T${hhmmUtc}:15.000Z`, clinicId: "c1", mode, localDate: date });

  it("shows times in the clinic's time zone, grouped by day, and reports the chosen slot", async () => {
    mockApi({ body: { data: [slot(d1, "04:00"), slot(d1, "04:15"), slot(d2, "05:30")] } });
    const picked = vi.fn();
    wrap(<SlotPicker doctorId="d" clinics={clinics} offersOnline={false} selected={null} onPick={picked} />);
    expect(await screen.findByRole("tab", { selected: true })).toHaveTextContent("2 open");
    expect(screen.getByRole("button", { name: "9:30 am" })).toBeInTheDocument(); // 04:00Z is 09:30 IST
    expect(screen.queryByRole("button", { name: "11:00 am" })).not.toBeInTheDocument(); // that is on the other day
    await userEvent.click(screen.getByRole("button", { name: "9:45 am" }));
    expect(picked).toHaveBeenCalledWith(expect.objectContaining({ startsAt: `${d1}T04:15:00.000Z`, clinicId: "c1", mode: "IN_PERSON" }));
    await userEvent.click(screen.getAllByRole("tab")[1]!);
    expect(screen.getByRole("button", { name: "11:00 am" })).toBeInTheDocument();
  });

  it("offers the online/in-person switch only when the doctor does online visits, and filters by it", async () => {
    mockApi({ body: { data: [slot(d1, "04:00"), slot(d1, "08:30", "ONLINE")] } });
    wrap(<SlotPicker doctorId="d" clinics={clinics} offersOnline selected={null} onPick={() => {}} />);
    await screen.findByRole("button", { name: "9:30 am" });
    expect(screen.queryByRole("button", { name: "2:00 pm" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Online" }));
    expect(screen.getByRole("button", { name: "2:00 pm" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "9:30 am" })).not.toBeInTheDocument();
  });

  it("keeps the visit type fixed when rescheduling", async () => {
    mockApi({ body: { data: [slot(d1, "04:00"), slot(d1, "08:30", "ONLINE")] } });
    wrap(<SlotPicker doctorId="d" clinics={clinics} offersOnline fixedMode="ONLINE" selected={null} onPick={() => {}} />);
    await screen.findByRole("button", { name: "2:00 pm" });
    expect(screen.queryByRole("group", { name: /visit type/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "9:30 am" })).not.toBeInTheDocument();
  });

  it("says so plainly when nothing is open", async () => {
    mockApi({ body: { data: [] } });
    wrap(<SlotPicker doctorId="d" clinics={clinics} offersOnline={false} selected={null} onPick={() => {}} />);
    expect(await screen.findByText("No open times in this period")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next 7 days" })).toBeInTheDocument();
  });
});

const appt = (over: Partial<Appointment> = {}, actions: Partial<Appointment["actions"]> = {}): Appointment => ({
  id: "a1", status: "CONFIRMED", mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", startsAt: "2026-12-03T05:30:00.000Z", endsAt: "2026-12-03T05:45:00.000Z", feePaise: 50000,
  doctor: { id: "d", name: "Dr. Asha Verma" }, clinic: { id: "c", name: "Sector 18 Clinic", addressLine: "x", locality: "Sector 18", city: "Noida", timezone: "Asia/Kolkata" },
  rescheduleCount: 0, viewerRole: "DOCTOR", freeCancellationUntil: "2026-12-03T03:30:00.000Z",
  actions: { cancel: false, reschedule: false, approve: false, reject: false, checkIn: false, start: false, complete: false, noShow: false, ...actions }, ...over,
});

describe("provider actions", () => {
  it("shows exactly the buttons the server allows", () => {
    wrap(<ProviderActions a={appt({}, { checkIn: true, cancel: true })} onDone={() => {}} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Check in", "Cancel"]);
  });
  it("shows nothing for an appointment with no allowed actions", () => {
    wrap(<ProviderActions a={appt()} onDone={() => {}} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
  it("approves with one click and refreshes the list", async () => {
    const calls = mockApi([{ body: { data: {} } }]);
    const done = vi.fn();
    wrap(<ProviderActions a={appt({ status: "PENDING_APPROVAL" }, { approve: true, reject: true })} onDone={done} />);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls[0]).toMatchObject({ url: "/api/v1/appointments/a1/approve", method: "POST" });
  });
  it("will not decline without a real reason, and sends it when given", async () => {
    const calls = mockApi([{ body: { data: {} } }]);
    wrap(<ProviderActions a={appt({ status: "PENDING_APPROVAL" }, { approve: true, reject: true })} onDone={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Decline request" });
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), "abc");
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), "def ghi");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: "/api/v1/appointments/a1/reject", body: { reason: "abcdef ghi" } });
  });
  it("tells a doctor that cancelling refunds the patient", async () => {
    wrap(<ProviderActions a={appt({}, { cancel: true })} onDone={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(screen.getByRole("dialog")).getByText(/refunded in full/i)).toBeInTheDocument();
  });
  it("shows a readable message, not internals, when the server refuses", async () => {
    mockApi([{ status: 409, body: { error: { code: "STATE_CHANGED", message: "raw" } } }]);
    wrap(<ProviderActions a={appt({}, { checkIn: true })} onDone={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Check in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/just changed/i);
  });
});

describe("doctor and appointment cards", () => {
  const doc: DoctorSummary = {
    id: "d1", name: "Dr. Asha Verma", bio: null, yearsExperience: 12, languages: ["en"], consultationFeePaise: 60000, onlineFeePaise: 40000, offersOnline: true, bookingMode: "REQUEST",
    rating: null, clinic: { id: "c", name: "Sector 18 Clinic", addressLine: "x", locality: "Sector 18", city: "Noida" }, hasOpenSlotOnRequestedDate: null, distanceKm: null,
    verified: true, sponsored: false, specializations: [{ slug: "cardiology", name: "Cardiology" }],
  };
  it("shows fee, experience and honest labels, and invents no rating", () => {
    wrap(<DoctorCard d={doc} dateFiltered={false} />);
    expect(screen.getByRole("link", { name: "Dr. Asha Verma" })).toHaveAttribute("href", "/doctors/d1");
    expect(screen.getByText("₹600")).toBeInTheDocument();
    expect(screen.getByText("Online ₹400")).toBeInTheDocument();
    expect(screen.getByText("Doctor confirms each request")).toBeInTheDocument();
    expect(screen.queryByText(/out of 5/)).not.toBeInTheDocument();
  });
  it("shows a rating only when real reviews exist, and the slot badge only when a date was asked for", () => {
    const { rerender } = wrap(<DoctorCard d={{ ...doc, rating: { average: 4.5, count: 8 } }} dateFiltered={false} />);
    expect(screen.getByText("4.5 out of 5 (8 reviews)")).toBeInTheDocument();
    expect(screen.queryByText(/open slot that day/i)).not.toBeInTheDocument();
    rerender(<QueryClientProvider client={new QueryClient()}><I18nProvider><ToastProvider><DoctorCard d={{ ...doc, hasOpenSlotOnRequestedDate: false }} dateFiltered /></ToastProvider></I18nProvider></QueryClientProvider>);
    expect(screen.getByText("No open slot that day")).toBeInTheDocument();
  });
  it("labels an appointment with its status, time in the clinic's zone, and who it is for", () => {
    wrap(<AppointmentCard a={appt({ status: "PENDING_PAYMENT", viewerRole: "PATIENT", bookedFor: { id: "x", name: "Little Verma", relationship: "CHILD" }, paymentMode: "ONLINE" })} href="/appointments/a1" />);
    expect(screen.getByText("Awaiting payment")).toBeInTheDocument();
    expect(screen.getByText(/11:00 am/i)).toBeInTheDocument();
    expect(screen.getByText("For Little Verma")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dr. Asha Verma" })).toHaveAttribute("href", "/appointments/a1");
  });
  it("never shows a visit reason on the shared card", () => {
    wrap(<AppointmentCard a={appt({ reason: "chest pain" })} />);
    expect(screen.queryByText(/chest pain/)).not.toBeInTheDocument();
  });
});

void fireEvent;
