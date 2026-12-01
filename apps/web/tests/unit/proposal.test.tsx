import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@/lib/i18n";
import { ToastProvider } from "@/components/ui";
import { ProviderActions } from "@/components/provider-actions";
import { addDays, todayIst } from "@/lib/format";
import type { Appointment } from "@/lib/types";

const wrap = (ui: React.ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider><ToastProvider>{ui}</ToastProvider></I18nProvider></QueryClientProvider>,
);
const day = addDays(todayIst(), 3);
const clinic = { id: "c1", name: "Sector 18 Clinic", addressLine: "x", locality: "Sector 18", city: "Noida", timezone: "Asia/Kolkata" };
const appt = (over: Partial<Appointment> = {}, actions: Partial<Appointment["actions"]> = {}): Appointment => ({
  id: "a1", status: "CONFIRMED", mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", startsAt: `${day}T04:00:00.000Z`, endsAt: `${day}T04:15:00.000Z`, feePaise: 50000,
  doctor: { id: "d1", name: "Dr. Asha Verma" }, clinic, rescheduleCount: 0, viewerRole: "DOCTOR", freeCancellationUntil: `${day}T02:00:00.000Z`,
  actions: { cancel: false, reschedule: false, approve: false, reject: false, checkIn: false, start: false, complete: false, noShow: false, ...actions }, ...over,
});
function mock() {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    const data = url.endsWith("/doctors/d1")
      ? { id: "d1", offersOnline: false, clinics: [{ ...clinic, organization: null }, { ...clinic, id: "c2", name: "Other Clinic", organization: null }] }
      : url.includes("/slots") ? [
        { startsAt: `${day}T05:00:00.000Z`, endsAt: `${day}T05:15:00.000Z`, clinicId: "c1", mode: "IN_PERSON", localDate: day },
        { startsAt: `${day}T06:00:00.000Z`, endsAt: `${day}T06:15:00.000Z`, clinicId: "c2", mode: "IN_PERSON", localDate: day },
      ] : {};
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("proposing a new time", () => {
  it("is offered only when the server says so", () => {
    mock();
    wrap(<ProviderActions a={appt({}, { checkIn: true })} onDone={() => {}} />);
    expect(screen.queryByRole("button", { name: "Propose new time" })).toBeNull();
  });

  it("offers only this clinic's times, tells the provider what happens, and sends the chosen time with the message", async () => {
    const calls = mock();
    const done = vi.fn();
    wrap(<ProviderActions a={appt({}, { proposeReschedule: true })} onDone={done} />);
    await userEvent.click(screen.getByRole("button", { name: "Propose new time" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/refunded in full/i)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getAllByRole("button", { name: /\d:\d\d [ap]m/ })).toHaveLength(1)); // c2's slot is not shown
    const send = within(dialog).getByRole("button", { name: "Send proposal" });
    expect(send).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: /\d:\d\d [ap]m/ }));
    await userEvent.type(within(dialog).getByLabelText(/Message to the patient/), "Clinic closing early");
    await userEvent.click(send);
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/v1/appointments/a1/reschedule-proposal", body: { startsAt: `${day}T05:00:00.000Z`, note: "Clinic closing early" } });
  });

  it("shows an open proposal and lets the provider withdraw it", async () => {
    const calls = mock();
    const done = vi.fn();
    wrap(<ProviderActions a={appt({ proposal: { id: "p1", startsAt: `${day}T05:00:00.000Z`, endsAt: `${day}T05:15:00.000Z`, note: null, expiresAt: `${day}T01:00:00.000Z` } }, { withdrawProposal: true })} onDone={done} />);
    expect(screen.getByText(/Waiting for the patient to answer/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")?.url).toBe("/api/v1/appointments/a1/reschedule-proposal/withdraw");
  });
});
