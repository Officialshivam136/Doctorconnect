import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider, translate } from "@/lib/i18n";
import { ToastProvider } from "@/components/ui";
import { ResendCode } from "@/components/resend-code";
import { ApiRequestError } from "@/lib/api";
import { friendlyError } from "@/lib/errors";

const wrap = (ui: React.ReactElement) => render(<I18nProvider><ToastProvider>{ui}</ToastProvider></I18nProvider>);

describe("send a new code", () => {
  it("sends once, tells the person, and waits before it can be pressed again", async () => {
    const send = vi.fn().mockResolvedValue({});
    const onSent = vi.fn();
    wrap(<ResendCode send={send} onSent={onSent} />);
    await userEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("A new code was sent. Use the newest one.")).toBeInTheDocument();
    const again = screen.getByRole("button", { name: /Send a new code in \d+s/ });
    expect(again).toBeDisabled(); // a double press cannot send two messages
  });

  it("shows why it failed and stays usable", async () => {
    const send = vi.fn().mockRejectedValue(new ApiRequestError(429, { code: "RATE_LIMITED", message: "x" }));
    const onSent = vi.fn();
    wrap(<ResendCode send={send} onSent={onSent} />);
    await userEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
    expect(onSent).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send a new code" })).toBeEnabled();
  });
});

describe("one-time-code errors", () => {
  const en = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate("en", k, v);
  const hi = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate("hi", k, v);
  it("a wrong or expired code says so and how long codes last; a spent budget says to ask for a new one", () => {
    const wrong = new ApiRequestError(400, { code: "INVALID_OTP", message: "The code is invalid or has expired" });
    const spent = new ApiRequestError(400, { code: "OTP_ATTEMPTS_EXCEEDED", message: "x" });
    expect(friendlyError(wrong, en)).toMatch(/5 minutes/);
    expect(friendlyError(spent, en)).toMatch(/Send a new code/);
    expect(friendlyError(spent, hi)).toMatch(/नया कोड भेजें/);
    expect(friendlyError(wrong, hi)).toMatch(/5 मिनट/);
  });
});
