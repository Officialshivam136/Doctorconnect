import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider, translate } from "@/lib/i18n";
import { VideoVisit, type VideoView } from "@/components/video-visit";

const view = (o: Partial<VideoView>): VideoView => ({ state: "WAITING_ROOM", opensAt: "2030-01-01T09:50:00Z", closesAt: "2030-01-01T10:45:00Z", doctorPresent: false, patientWaiting: false, role: "PATIENT", ...o });
function mock(status: VideoView, joinReply?: object) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${url}`);
    const body = init.method === "POST" && url.endsWith("/join") ? joinReply ?? status : status;
    return new Response(JSON.stringify({ data: body }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
const show = (role: "PATIENT" | "DOCTOR" = "PATIENT") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider>
    <VideoVisit appointmentId="a1" timezone="Asia/Kolkata" locale="en" t={(k, v) => translate("en", k, v)} />
  </I18nProvider></QueryClientProvider>,
);
afterEach(() => vi.unstubAllGlobals());

describe("video visit panel", () => {
  it("a patient before the doctor sees the waiting room and no join link is opened", async () => {
    const open = vi.fn(); vi.stubGlobal("open", open);
    const calls = mock(view({ state: "WAITING_ROOM" }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Enter waiting room" }));
    await waitFor(() => expect(calls).toContain("POST /api/v1/appointments/a1/video/join"));
    expect(open).not.toHaveBeenCalled();
  });

  it("once the doctor is in, the patient joins and the personal link opens in a new tab without leaking the opener", async () => {
    const open = vi.fn(); vi.stubGlobal("open", open);
    mock(view({ state: "READY", doctorPresent: true }), { ...view({ state: "READY", doctorPresent: true }), joinUrl: "https://video.example.test/r?t=abc" });
    show();
    expect(await screen.findByText("The doctor is in. You can join now.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Join video call" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith("https://video.example.test/r?t=abc", "_blank", "noopener,noreferrer"));
  });

  it("too early shows when the room opens and offers no join button", async () => {
    mock(view({ state: "NOT_OPEN" }));
    show();
    expect(await screen.findByText(/The room opens at/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join|waiting/i })).toBeNull();
  });

  it("an ended or unavailable visit offers nothing to join; unavailable shows nothing at all", async () => {
    mock(view({ state: "ENDED" }));
    const { unmount } = show();
    expect(await screen.findByText("This consultation has ended.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    mock(view({ state: "UNAVAILABLE" }));
    const { container } = show();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("the doctor sees a waiting patient and can end the call once in it", async () => {
    mock(view({ state: "OPEN", role: "DOCTOR", patientWaiting: true, doctorPresent: true }));
    show("DOCTOR");
    expect(await screen.findByText("Your patient is waiting.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "End consultation" })).toBeInTheDocument();
  });
});
