import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { addDays, dayLabel, fmtDateTime, hhmmToMin, minToHHMM, mmss, paiseToInput, rupees, secondsUntil, todayIst, toPaise } from "@/lib/format";
import { en } from "@/messages/en";
import { hi } from "@/messages/hi";
import { translate } from "@/lib/i18n";
import { friendlyError } from "@/lib/errors";
import { ApiRequestError, api, newIdempotencyKey, qs, withKey } from "@/lib/api";
import { homeFor, safeNext } from "@/lib/session";

describe("money", () => {
  it("formats integer paise with Indian grouping and no needless decimals", () => {
    expect(rupees(50000)).toBe("₹500");
    expect(rupees(123456)).toBe("₹1,234.56");
    expect(rupees(10000000)).toBe("₹1,00,000");
    expect(rupees(0)).toBe("₹0");
    expect(rupees(5)).toBe("₹0.05");
  });
  it("parses typed rupees to paise exactly, never through floating point", () => {
    expect(toPaise("500")).toBe(50000);
    expect(toPaise("499.5")).toBe(49950);
    expect(toPaise("499.50")).toBe(49950);
    expect(toPaise("0.07")).toBe(7);
    expect(toPaise(" 12 ")).toBe(1200);
    expect(toPaise("19.99")).toBe(1999); // 19.99 * 100 is 1998.9999999999998 in floating point
    expect(toPaise("1.005")).toBeNull();
    for (const bad of ["", "abc", "-5", "1,000", "1e3", "12345678", "5."]) expect(toPaise(bad), bad).toBeNull();
  });
  it("round-trips paise through the input field", () => {
    for (const p of [0, 5, 100, 49950, 50000, 123456]) expect(toPaise(paiseToInput(p))).toBe(p);
  });
});

describe("dates and times", () => {
  it("shows the clinic's own time zone, not the browser's", () => {
    expect(fmtDateTime("2026-12-03T05:30:00.000Z", "Asia/Kolkata")).toMatch(/11:00\s?am/i);
    expect(fmtDateTime("2026-12-03T05:30:00.000Z", "America/New_York")).toMatch(/12:30\s?am/i);
  });
  it("works out today's date in India whatever the browser's zone", () => {
    expect(todayIst(new Date("2026-12-03T18:29:00Z"))).toBe("2026-12-03"); // 23:59 IST
    expect(todayIst(new Date("2026-12-03T18:31:00Z"))).toBe("2026-12-04"); // 00:01 IST next day
  });
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("converts HH:MM and minutes both ways", () => {
    expect(minToHHMM(540)).toBe("09:00");
    expect(minToHHMM(1439)).toBe("23:59");
    expect(hhmmToMin("13:45")).toBe(825);
    expect(mmss(75)).toBe("1:15");
    expect(mmss(0)).toBe("0:00");
  });
  it("counts down to a future moment and never goes negative", () => {
    expect(secondsUntil("2026-01-01T00:10:00Z", Date.parse("2026-01-01T00:00:00Z"))).toBe(600);
    expect(secondsUntil("2026-01-01T00:00:00Z", Date.parse("2026-01-01T00:05:00Z"))).toBe(0);
  });
  it("labels days in the chosen language", () => {
    expect(dayLabel("2026-12-03", "en")).toMatch(/Thu/);
    expect(dayLabel("2026-12-03", "hi")).not.toMatch(/Thu/);
  });
});

describe("translations", () => {
  const keys = Object.keys(en) as (keyof typeof en)[];
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it("Hindi has exactly the same keys as English", () => {
    expect(Object.keys(hi).sort()).toEqual([...keys].sort());
  });
  it("every Hindi string keeps the same {placeholders} as the English one", () => {
    for (const k of keys) expect(vars(hi[k]), k).toEqual(vars(en[k]));
  });
  it("no string is empty, untranslated, or a leftover marker", () => {
    for (const k of keys) {
      expect(en[k].trim().length, `en ${k}`).toBeGreaterThan(0);
      expect(hi[k].trim().length, `hi ${k}`).toBeGreaterThan(0);
      expect(hi[k], k).not.toMatch(/TODO|XXX|lorem/i);
    }
    // Hindi strings that equal the English text are only acceptable for brand names, symbols and numbers.
    const same = keys.filter((k) => hi[k] === en[k]);
    expect(same, "untranslated strings").toEqual(["book.summary"]);
  });
  it("substitutes variables and leaves unknown ones visible", () => {
    expect(translate("en", "appt.for", { name: "Asha" })).toBe("For Asha");
    expect(translate("hi", "appt.for", { name: "आशा" })).toBe("आशा के लिए");
    expect(translate("en", "appt.for")).toBe("For {name}");
  });
  it("never claims more than the product does", () => {
    const all = Object.values(en).join(" ").toLowerCase();
    for (const claim of ["abdm", "nabh", "guaranteed", "best doctor", "100% safe", "government approved"]) expect(all, claim).not.toContain(claim);
  });
});

describe("error messages", () => {
  const t = (k: string) => translate("en", k as never);
  it("explains known failure codes in plain words", () => {
    const e = (code: string, status = 409) => new ApiRequestError(status, { code, message: "raw server text" });
    expect(friendlyError(e("SLOT_UNAVAILABLE"), t)).toBe(en["err.slotUnavailable"]);
    expect(friendlyError(e("TOO_MANY_HOLDS", 429), t)).toBe(en["err.tooManyHolds"]);
    expect(friendlyError(e("NETWORK", 0), t)).toBe(en["err.network"]);
  });
  it("never shows internals for server errors or unknown failures", () => {
    expect(friendlyError(new ApiRequestError(500, { code: "INTERNAL_ERROR", message: "TypeError: secret stack" }), t)).toBe(en["err.server"]);
    expect(friendlyError(new Error("boom"), t)).toBe(en["err.generic"]);
    expect(friendlyError(undefined, t)).toBe(en["err.generic"]);
  });
  it("joins validation details when the server supplies them", () => {
    const e = new ApiRequestError(400, { code: "VALIDATION_ERROR", message: "Invalid request", details: [{ path: "a", message: "Too short." }, { path: "b", message: "Required." }] });
    expect(friendlyError(e, t)).toBe("Too short. Required.");
  });
});

describe("navigation helpers", () => {
  it("only follows same-site relative paths after sign-in", () => {
    expect(safeNext("/appointments/abc", "/x")).toBe("/appointments/abc");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "", null, undefined]) expect(safeNext(bad as string | null, "/home"), String(bad)).toBe("/home");
  });
  it("sends each role to its own area", () => {
    expect(homeFor("PATIENT")).toBe("/appointments");
    expect(homeFor("DOCTOR")).toBe("/doctor");
    expect(homeFor("CLINIC_ADMIN")).toBe("/org");
    expect(homeFor("RECEPTIONIST")).toBe("/org");
    expect(homeFor("PLATFORM_ADMIN")).toBe("/admin");
  });
});

describe("API client", () => {
  const calls: { url: string; init: RequestInit }[] = [];
  beforeEach(() => { calls.length = 0; document.cookie = "dc_csrf=tok123"; });
  afterEach(() => { vi.unstubAllGlobals(); document.cookie = "dc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT"; });
  const stub = (...responses: { status: number; body: unknown }[]) =>
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); const r = responses.shift()!; return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } }); }));

  it("sends the CSRF token and same-origin credentials, and unwraps the data envelope", async () => {
    stub({ status: 200, body: { data: { hello: "world" }, meta: { requestId: "r1" } } });
    expect(await api("/users/me")).toEqual({ hello: "world" });
    expect(calls[0]!.url).toBe("/api/v1/users/me");
    expect((calls[0]!.init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok123");
    expect(calls[0]!.init.credentials).toBe("same-origin");
  });
  it("refreshes the session once on 401 and retries", async () => {
    stub({ status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }, { status: 200, body: { data: {} } }, { status: 200, body: { data: { ok: 1 } } });
    expect(await api("/appointments")).toEqual({ ok: 1 });
    expect(calls.map((c) => c.url)).toEqual(["/api/v1/appointments", "/api/v1/auth/refresh", "/api/v1/appointments"]);
  });
  it("does not try to refresh when the sign-in call itself fails", async () => {
    stub({ status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "Wrong password" } } });
    await expect(api("/auth/login", { method: "POST", body: "{}" })).rejects.toMatchObject({ status: 401, code: "INVALID_CREDENTIALS" });
    expect(calls).toHaveLength(1);
  });
  it("gives up cleanly when the refresh fails too", async () => {
    stub({ status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }, { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } });
    await expect(api("/appointments")).rejects.toMatchObject({ status: 401 });
  });
  it("turns a network failure into a typed error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(api("/doctors")).rejects.toMatchObject({ status: 0, code: "NETWORK" });
  });
  it("keeps the request id for support, and survives a non-JSON error body", async () => {
    stub({ status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" }, meta: { requestId: "req-9" } } });
    await expect(api("/doctors")).rejects.toMatchObject({ requestId: "req-9" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 })));
    await expect(api("/doctors")).rejects.toMatchObject({ status: 502, code: "UNKNOWN" });
  });
  it("builds query strings without empty values, and idempotency keys that are unique and well-formed", () => {
    expect(qs({ a: "x", b: "", c: undefined, d: 0, e: false, f: null })).toBe("?a=x&d=0&e=false");
    expect(qs({})).toBe("");
    const k1 = newIdempotencyKey(), k2 = newIdempotencyKey();
    expect(k1).not.toBe(k2);
    expect(k1).toMatch(/^[A-Za-z0-9_\-:.]{8,100}$/); // what the API accepts
    expect(withKey(k1)).toEqual({ "Idempotency-Key": k1 });
  });
});
