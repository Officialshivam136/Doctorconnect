import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@/lib/i18n";
import { ToastProvider } from "@/components/ui";
import { ReviewCard } from "@/components/review-card";
import { NotificationBell } from "@/components/notification-bell";
import { PrescriptionSheet } from "@/components/prescription-sheet";
import { PrescriptionCard } from "@/components/prescription-card";
import { ApiRequestError } from "@/lib/api";
import { friendlyError, mfaRedirect } from "@/lib/errors";
import { translate } from "@/lib/i18n";
import type { Prescription, ReviewState } from "@/lib/types";


const wrap = (ui: React.ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider><ToastProvider>{ui}</ToastProvider></I18nProvider></QueryClientProvider>,
);
type Call = { url: string; method: string; body: unknown };
/** Answers each request from `routes` (keyed "METHOD path") and records what was sent. */
function mock(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.replace("/api/v1", "")}`;
    if (!(key in routes)) return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "no route" } }), { status: 404 });
    return new Response(JSON.stringify({ data: routes[key] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const state = (over: Partial<ReviewState> = {}): ReviewState => ({ review: null, canReview: true, canEdit: false, reviewableUntil: null, ...over });
const mine = { id: "r1", rating: 4, comment: "Kind and clear.", status: "PUBLISHED" as const, createdAt: "2026-12-01T00:00:00Z", editedAt: null };

describe("review card", () => {
  it("asks for a rating, keeps Submit off until one is chosen, and sends the rating and comment", async () => {
    const calls = mock({ "GET /appointments/a1/review": state(), "POST /appointments/a1/review": mine });
    wrap(<ReviewCard appointmentId="a1" />);
    const submit = await screen.findByRole("button", { name: "Submit review" });
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByLabelText("4 out of 5"));
    expect(submit).toBeEnabled();
    await userEvent.type(screen.getByLabelText(/Comment/), "  Kind and clear.  ");
    await userEvent.click(submit);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ rating: 4, comment: "Kind and clear." }));
  });

  it("the rating can be chosen with the keyboard", async () => {
    mock({ "GET /appointments/a1/review": state() });
    wrap(<ReviewCard appointmentId="a1" />);
    await screen.findByRole("button", { name: "Submit review" });
    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getAllByRole("radio").some((r) => (r as HTMLInputElement).checked)).toBe(true);
  });

  it("shows an existing review with Edit while it can still be changed, and Delete", async () => {
    mock({ "GET /appointments/a1/review": state({ review: mine, canReview: false, canEdit: true }) });
    wrap(<ReviewCard appointmentId="a1" />);
    expect(await screen.findByText("Kind and clear.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "4 out of 5" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit review" })).not.toBeInTheDocument();
  });

  it("tells the patient when a moderator removed it, with no Edit", async () => {
    mock({ "GET /appointments/a1/review": state({ review: { ...mine, status: "HIDDEN" }, canReview: false, canEdit: false }) });
    wrap(<ReviewCard appointmentId="a1" />);
    expect(await screen.findByText(/removed by our moderators/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  });

  it("says the window has passed rather than showing a form that would fail", async () => {
    mock({ "GET /appointments/a1/review": state({ canReview: false }) });
    wrap(<ReviewCard appointmentId="a1" />);
    expect(await screen.findByText(/time to review this visit has passed/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("renders nothing, and does not break the page, if the review state cannot be loaded", async () => {
    mock({});
    const { container } = wrap(<ReviewCard appointmentId="a1" />);
    await waitFor(() => expect(container.querySelector("[class*='animate-pulse']")).toBeNull());
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("notification bell", () => {
  it("shows the unread count and announces it", async () => {
    mock({ "GET /notifications/unread-count": { count: 3 } });
    wrap(<NotificationBell />);
    const link = await screen.findByRole("link", { name: /^Notifications\s*3\s*unread$/ });
    expect(link).toHaveAttribute("href", "/notifications");
    expect(link).toHaveTextContent("3");
  });
  it("shows no badge when everything is read, and caps a long count", async () => {
    mock({ "GET /notifications/unread-count": { count: 0 } });
    const { unmount } = wrap(<NotificationBell />);
    const link = await screen.findByRole("link", { name: "Notifications" });
    expect(link.textContent).toBe("Notifications");
    unmount();
    mock({ "GET /notifications/unread-count": { count: 250 } });
    wrap(<NotificationBell />);
    expect(await screen.findByText("99+")).toBeInTheDocument();
  });
});

const rx: Prescription = {
  id: "p1", status: "ISSUED", version: 2, issuedAt: "2026-12-01T10:00:00Z", amendedAt: "2026-12-01T11:00:00Z",
  diagnosis: "Seasonal allergic rhinitis", advice: "Rest and fluids.", followUpOn: "2027-01-15", privateNotes: "DOCTOR EYES ONLY",
  medicines: [{ name: "Cetirizine 10 mg", dosage: "1 tablet", frequency: "At night", duration: "5 days", instructions: "After food" }],
  visit: { appointmentId: "a1", startsAt: "2026-12-01T04:00:00Z", mode: "IN_PERSON", timezone: "Asia/Kolkata", patientName: "Child Sample", clinic: { name: "Sector 18 Clinic", addressLine: "x", locality: "Sector 18", city: "Noida" }, doctor: { name: "Dr. Asha Verma", specializations: ["General Physician"], registrationNo: "UP-12345", issuingBody: "UP Medical Council" } },
};

describe("visit summary", () => {
  it("shows the doctor, the patient, the medicines and the follow-up, and never the doctor's private notes", () => {
    wrap(<PrescriptionSheet p={rx} />);
    expect(screen.getByText("Dr. Asha Verma")).toBeInTheDocument();
    expect(screen.getByText(/Registration no\. UP-12345/)).toBeInTheDocument();
    expect(screen.getByText("Child Sample")).toBeInTheDocument();
    expect(screen.getByText("Seasonal allergic rhinitis")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: /Cetirizine 10 mg/ })).toBeInTheDocument();
    expect(screen.getByText(/Follow-up on/)).toBeInTheDocument();
    expect(screen.getByText(/Corrected by your doctor \(version 2\)/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("DOCTOR EYES ONLY");
  });

  it("leaves out sections the doctor did not fill in, and the correction note on a first version", () => {
    wrap(<PrescriptionSheet p={{ ...rx, version: 1, medicines: [], advice: null, followUpOn: null }} />);
    expect(screen.queryByText("Medicines")).not.toBeInTheDocument();
    expect(screen.queryByText("Advice")).not.toBeInTheDocument();
    expect(screen.queryByText(/Follow-up/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Corrected/)).not.toBeInTheDocument();
  });

  it("the appointment page shows a link only once a summary has been issued", async () => {
    mock({ "GET /appointments/a1/prescription": { prescription: rx, canEdit: false } });
    const { unmount } = wrap(<PrescriptionCard appointmentId="a1" />);
    expect(await screen.findByRole("link", { name: "Read summary" })).toHaveAttribute("href", "/prescriptions/a1");
    unmount();
    mock({ "GET /appointments/a1/prescription": { prescription: null, canEdit: false } });
    wrap(<PrescriptionCard appointmentId="a1" />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("two-step set-up redirect", () => {
  const mfa = new ApiRequestError(403, { code: "MFA_REQUIRED", message: "x" });
  it("sends a privileged account that has not finished set-up to the set-up page, remembering where it was going", () => {
    expect(mfaRedirect(mfa, "/admin/users")).toBe("/account/security?next=%2Fadmin%2Fusers");
  });
  it("never fires from a background widget such as the notification count, from the set-up page, or for other errors", () => {
    expect(mfaRedirect(mfa, "/login", true)).toBeNull(); // a full-page redirect from here would discard the sign-in the set-up page needs
    expect(mfaRedirect(mfa, "/account/security")).toBeNull();
    expect(mfaRedirect(new ApiRequestError(500, { code: "X", message: "x" }), "/admin")).toBeNull();
    expect(mfaRedirect(new Error("boom"), "/admin")).toBeNull();
  });
});

describe("messages", () => {
  it("has plain-language errors for the support limits, in both languages", () => {
    const e = new ApiRequestError(409, { code: "TOO_MANY_OPEN", message: "x" });
    expect(friendlyError(e, (k, v) => translate("en", k, v))).toMatch(/5 open requests/);
    expect(friendlyError(e, (k, v) => translate("hi", k, v))).toMatch(/5 अनुरोध/);
    expect(friendlyError(new ApiRequestError(409, { code: "CLOSED", message: "x" }), (k, v) => translate("en", k, v))).toBe("This request is closed.");
  });
});
