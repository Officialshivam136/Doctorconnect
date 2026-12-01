import { describe, expect, it } from "vitest";
import type { AppointmentStatus } from "@prisma/client";
import { REFUNDABLE_STATUSES, refundTargetPaise } from "./refund-policy.js";

const cfg = { LATE_CANCEL_REFUND_PERCENT: 50, NO_SHOW_REFUND_PERCENT: 0 };
const t = (status: AppointmentStatus, cancelledBy: string | null = null, cancelledLate = false, paid = 50000, c = cfg) =>
  refundTargetPaise(paid, { status, cancelledBy, cancelledLate }, c);

describe("refund policy (integer paise, pure)", () => {
  it("refunds in full when the provider or the system ends the booking", () => {
    expect(t("CANCELLED", "DOCTOR")).toBe(50000);
    expect(t("CANCELLED", "STAFF")).toBe(50000);
    expect(t("CANCELLED", "SYSTEM")).toBe(50000);
    expect(t("REJECTED")).toBe(50000);
    expect(t("EXPIRED")).toBe(50000);
  });

  it("refunds in full when the patient cancels in time, and the configured share when late", () => {
    expect(t("CANCELLED", "PATIENT", false)).toBe(50000);
    expect(t("CANCELLED", "PATIENT", true)).toBe(25000);
  });

  it("a late flag on a provider cancellation never reduces the refund", () => {
    expect(t("CANCELLED", "DOCTOR", true)).toBe(50000);
  });

  it("no-show refunds the configured share (default none)", () => {
    expect(t("NO_SHOW")).toBe(0);
    expect(t("NO_SHOW", null, false, 50000, { ...cfg, NO_SHOW_REFUND_PERCENT: 20 })).toBe(10000);
  });

  it("owes nothing in states where the service is being or was delivered", () => {
    for (const s of ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED"] as AppointmentStatus[]) expect(t(s)).toBe(0);
  });

  it("rounds percentages down to a whole paisa and never exceeds what was paid", () => {
    expect(t("CANCELLED", "PATIENT", true, 12345, { ...cfg, LATE_CANCEL_REFUND_PERCENT: 33 })).toBe(4073); // 4073.85 -> 4073
    for (const pct of [0, 1, 33, 50, 99, 100]) for (const paid of [1, 99, 100, 12345, 99999999]) {
      const r = t("CANCELLED", "PATIENT", true, paid, { ...cfg, LATE_CANCEL_REFUND_PERCENT: pct });
      expect(r).toBeLessThanOrEqual(paid);
      expect(Number.isInteger(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
    }
  });

  it("clamps an out-of-range percentage rather than refunding more than was paid", () => {
    expect(t("CANCELLED", "PATIENT", true, 1000, { ...cfg, LATE_CANCEL_REFUND_PERCENT: 250 })).toBe(1000);
    expect(t("NO_SHOW", null, false, 1000, { ...cfg, NO_SHOW_REFUND_PERCENT: -5 })).toBe(0);
  });

  it("the refundable-status list matches the states that can owe money", () => {
    expect([...REFUNDABLE_STATUSES].sort()).toEqual(["CANCELLED", "EXPIRED", "NO_SHOW", "REJECTED"]);
  });
});
