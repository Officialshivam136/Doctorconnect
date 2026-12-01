import { describe, expect, it } from "vitest";
import { ACTIVE_STATUSES, CANCELLABLE, RESCHEDULABLE, TRANSITIONS, assertTransition } from "./state-machine.js";

const ALL = Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[];

describe("appointment state machine", () => {
  it("defines every status from the product brief", () => {
    expect([...ALL].sort()).toEqual(["CANCELLED", "CHECKED_IN", "COMPLETED", "CONFIRMED", "EXPIRED", "IN_PROGRESS", "NO_SHOW", "PENDING_APPROVAL", "PENDING_PAYMENT", "REJECTED"]);
  });

  it("allows exactly the documented moves and refuses every other pair (100 pairs checked)", () => {
    const allowed = new Set([
      "PENDING_PAYMENT>CONFIRMED", "PENDING_PAYMENT>PENDING_APPROVAL", "PENDING_PAYMENT>EXPIRED", "PENDING_PAYMENT>CANCELLED",
      "PENDING_APPROVAL>CONFIRMED", "PENDING_APPROVAL>REJECTED", "PENDING_APPROVAL>EXPIRED", "PENDING_APPROVAL>CANCELLED",
      "CONFIRMED>CHECKED_IN", "CONFIRMED>PENDING_APPROVAL", "CONFIRMED>NO_SHOW", "CONFIRMED>CANCELLED",
      "CHECKED_IN>IN_PROGRESS", "IN_PROGRESS>COMPLETED", "EXPIRED>CONFIRMED", "EXPIRED>PENDING_APPROVAL",
    ]);
    let checked = 0;
    for (const from of ALL) for (const to of ALL) {
      checked++;
      if (allowed.has(`${from}>${to}`)) expect(() => assertTransition(from, to), `${from}→${to}`).not.toThrow();
      else expect(() => assertTransition(from, to), `${from}→${to}`).toThrow(/cannot become/);
    }
    expect(checked).toBe(100);
  });

  it("terminal states have no way out; nothing returns to a payment state", () => {
    for (const t of ["COMPLETED", "REJECTED", "CANCELLED", "NO_SHOW"] as const) expect(TRANSITIONS[t]).toEqual([]);
    for (const from of ALL) expect(TRANSITIONS[from]).not.toContain("PENDING_PAYMENT");
  });

  it("a visit cannot be completed without being started, or started without check-in", () => {
    expect(() => assertTransition("CONFIRMED", "IN_PROGRESS")).toThrow();
    expect(() => assertTransition("CONFIRMED", "COMPLETED")).toThrow();
    expect(() => assertTransition("CHECKED_IN", "COMPLETED")).toThrow();
  });

  it("only unstarted bookings are cancellable or reschedulable; active statuses are consistent with the table", () => {
    expect(CANCELLABLE).toEqual(["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED"]);
    expect(RESCHEDULABLE).toEqual(["PENDING_APPROVAL", "CONFIRMED"]);
    for (const s of CANCELLABLE) expect(TRANSITIONS[s]).toContain("CANCELLED");
    for (const s of ACTIVE_STATUSES) expect(["COMPLETED", "REJECTED", "CANCELLED", "NO_SHOW", "EXPIRED"]).not.toContain(s);
  });
});
