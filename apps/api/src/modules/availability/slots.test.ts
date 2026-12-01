import { describe, expect, it } from "vitest";
import { addDays, localParts, zonedToUtc } from "../../platform/time.js";
import { generateSlots, matchRule, type RuleLike } from "./slots.js";

const IST = "Asia/Kolkata";
const rule = (over: Partial<RuleLike> = {}): RuleLike => ({ id: "r1", clinicId: "c1", weekday: 1, startMinute: 600, endMinute: 660, slotMinutes: 15, mode: "IN_PERSON", active: true, ...over });
const MON = "2030-01-07"; // a Monday
const farPast = new Date("2029-12-01T00:00:00Z");

describe("timezone helpers", () => {
  it("converts clinic-local wall time to UTC (IST has no DST, +05:30)", () => {
    expect(zonedToUtc("2030-01-07", 600, IST).toISOString()).toBe("2030-01-07T04:30:00.000Z");
    expect(zonedToUtc("2030-01-07", 0, IST).toISOString()).toBe("2030-01-06T18:30:00.000Z");
  });

  it("is correct across a DST change (America/New_York)", () => {
    const ny = "America/New_York";
    expect(zonedToUtc("2030-03-09", 9 * 60, ny).toISOString()).toBe("2030-03-09T14:00:00.000Z"); // EST, UTC-5
    expect(zonedToUtc("2030-03-11", 9 * 60, ny).toISOString()).toBe("2030-03-11T13:00:00.000Z"); // EDT, UTC-4
    expect(zonedToUtc("2030-11-02", 9 * 60, ny).toISOString()).toBe("2030-11-02T13:00:00.000Z"); // EDT
    expect(zonedToUtc("2030-11-04", 9 * 60, ny).toISOString()).toBe("2030-11-04T14:00:00.000Z"); // EST
  });

  it("round-trips: local parts of a converted instant give back the input", () => {
    for (const tz of [IST, "America/New_York", "Australia/Lord_Howe"]) {
      const i = zonedToUtc("2030-06-15", 17 * 60 + 45, tz);
      expect(localParts(i, tz)).toMatchObject({ date: "2030-06-15", minute: 17 * 60 + 45 });
    }
  });

  it("local date can differ from the UTC date", () => {
    expect(localParts(new Date("2030-01-06T20:00:00Z"), IST)).toMatchObject({ date: "2030-01-07", minute: 90, weekday: 1 });
  });

  it("adds days across month and year ends", () => {
    expect(addDays("2030-12-31", 1)).toBe("2031-01-01");
    expect(addDays("2030-03-01", -1)).toBe("2030-02-28");
  });
});

describe("generateSlots", () => {
  const base = { date: MON, tz: IST, now: farPast, leadMinutes: 30, exceptions: [], reservations: [] as any[] };

  it("expands a rule into back-to-back slots inside its window", () => {
    const s = generateSlots({ ...base, rules: [rule()] });
    expect(s.map((x) => x.startsAt.toISOString())).toEqual([
      "2030-01-07T04:30:00.000Z", "2030-01-07T04:45:00.000Z", "2030-01-07T05:00:00.000Z", "2030-01-07T05:15:00.000Z",
    ]);
    expect(s[0]!.endsAt.toISOString()).toBe("2030-01-07T04:45:00.000Z");
  });

  it("drops a trailing partial slot", () => {
    expect(generateSlots({ ...base, rules: [rule({ startMinute: 600, endMinute: 650 })] })).toHaveLength(3);
  });

  it("ignores inactive rules and other weekdays", () => {
    expect(generateSlots({ ...base, rules: [rule({ active: false }), rule({ weekday: 2 })] })).toEqual([]);
  });

  it("enforces the minimum lead time", () => {
    const now = new Date("2030-01-07T04:20:00Z"); // 09:50 IST; first slot 10:00 is only 10 min away
    const s = generateSlots({ ...base, now, rules: [rule()] });
    expect(s[0]!.startsAt.toISOString()).toBe("2030-01-07T05:00:00.000Z"); // 04:30Z and 04:45Z are inside the 30-minute lead
    expect(s.every((x) => x.startsAt.getTime() >= now.getTime() + 30 * 60_000)).toBe(true);
  });

  it("removes slots overlapping leave, partially or fully", () => {
    const leave = { startsAt: new Date("2030-01-07T04:40:00Z"), endsAt: new Date("2030-01-07T05:05:00Z") };
    const s = generateSlots({ ...base, rules: [rule()], exceptions: [leave] });
    expect(s.map((x) => x.startsAt.toISOString())).toEqual(["2030-01-07T05:15:00.000Z"]);
  });

  it("removes slots held or confirmed, but frees expired holds and released/expired reservations", () => {
    const at = (iso: string) => ({ startsAt: new Date(iso), endsAt: new Date(new Date(iso).getTime() + 15 * 60_000) });
    const now = new Date("2030-01-01T00:00:00Z");
    const reservations = [
      { ...at("2030-01-07T04:30:00Z"), status: "CONFIRMED", holdExpiresAt: null },
      { ...at("2030-01-07T04:45:00Z"), status: "HELD", holdExpiresAt: new Date("2030-01-01T00:05:00Z") }, // live hold
      { ...at("2030-01-07T05:00:00Z"), status: "HELD", holdExpiresAt: new Date("2029-12-31T23:00:00Z") }, // expired hold
      { ...at("2030-01-07T05:15:00Z"), status: "RELEASED", holdExpiresAt: null },
    ];
    const s = generateSlots({ ...base, now, rules: [rule()], reservations });
    expect(s.map((x) => x.startsAt.toISOString())).toEqual(["2030-01-07T05:00:00.000Z", "2030-01-07T05:15:00.000Z"]);
  });

  it("supports several rules (clinics, modes) merged in time order", () => {
    const s = generateSlots({ ...base, rules: [rule({ id: "b", clinicId: "c2", startMinute: 600, endMinute: 615, mode: "ONLINE" }), rule({ id: "a", startMinute: 540, endMinute: 555 })] });
    expect(s.map((x) => [x.ruleId, x.mode])).toEqual([["a", "IN_PERSON"], ["b", "ONLINE"]]);
  });
});

describe("matchRule", () => {
  const rules = [rule()];
  const at = (m: number) => zonedToUtc(MON, m, IST);

  it("accepts instants exactly on a slot boundary of the right mode", () => {
    expect(matchRule(rules, at(600), IST, "IN_PERSON")?.id).toBe("r1");
    expect(matchRule(rules, at(645), IST, "IN_PERSON")?.id).toBe("r1");
  });

  it.each([
    ["off the boundary", () => at(607)],
    ["before the window", () => at(585)],
    ["too late for a full slot", () => at(655)],
    ["wrong weekday", () => zonedToUtc("2030-01-08", 600, IST)],
    ["with stray seconds", () => new Date(at(600).getTime() + 1000)],
    ["with stray milliseconds", () => new Date(at(600).getTime() + 1)],
  ])("rejects %s", (_n, mk) => {
    expect(matchRule(rules, mk(), IST, "IN_PERSON")).toBeNull();
  });

  it("rejects the wrong consultation mode", () => {
    expect(matchRule(rules, at(600), IST, "ONLINE")).toBeNull();
  });
});
