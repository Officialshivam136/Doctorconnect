import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { patientSignIn, rand, seedAdmin, seedDoctor, staffSignIn, enrollMfa } from "./helpers";

test.describe("access control in the browser", () => {
  test("signed-out visitors are sent to sign in and returned afterwards; other people's links are not followed", async ({ page, request }) => {
    await page.goto("/appointments");
    await expect(page).toHaveURL(/\/login\?next=%2Fappointments/);

    // A hostile "next" is ignored: after signing in the person lands on their own home.
    await page.goto("/login?next=//evil.test/phish");
    await patientSignIn(page, request);
    await expect(page).toHaveURL(/\/appointments$/);
    expect(new URL(page.url()).hostname).toBe("localhost");
  });

  test("a patient who opens a doctor's or admin's page is told it is not for them, and the API refuses regardless", async ({ page, request }) => {
    await patientSignIn(page, request);
    for (const path of ["/doctor", "/admin", "/org"]) {
      await page.goto(path);
      await expect(page.getByText("This page is for a different kind of account.")).toBeVisible();
    }
    const refusals = await page.evaluate(async () => {
      const get = async (p: string) => (await fetch(`/api/v1${p}`, { credentials: "same-origin" })).status;
      return { overview: await get("/admin/overview"), refunds: await get("/admin/refunds"), earnings: await get("/payments/earnings"), queue: await get("/admin/verifications?type=doctor") };
    });
    expect(Object.values(refusals)).toEqual([403, 403, 403, 403]);
  });

  test("a doctor cannot open the patient or admin areas either", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Guard ${rand()}` });
    await staffSignIn(page, doc.email, doc.password);
    for (const path of ["/appointments", "/admin/refunds", "/family"]) {
      await page.goto(path);
      await expect(page.getByText("This page is for a different kind of account.")).toBeVisible();
    }
  });

  test("unknown doctors and appointments say so plainly, and another patient's appointment looks the same as a missing one", async ({ page, request }) => {
    await page.goto("/doctors/00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("Doctor not found")).toBeVisible();
    await page.goto("/doctors/not-a-real-id");
    await expect(page.getByText("Doctor not found")).toBeVisible();
    await patientSignIn(page, request);
    await page.goto("/appointments/00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("We could not find this appointment.")).toBeVisible();
  });

  test("signing out ends the session in the browser", async ({ page, request }) => {
    await patientSignIn(page, request);
    await page.goto("/appointments");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await page.goto("/appointments");
    await expect(page).toHaveURL(/\/login/);
    const status = await page.evaluate(async () => (await fetch("/api/v1/users/me", { credentials: "same-origin" })).status);
    expect(status).toBe(401);
  });
});

/** Fails on any serious or critical accessibility violation, listing what and where. */
async function expectAccessible(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join("; ")})`), `${label}: accessibility violations`).toEqual([]);
}

test.describe("accessibility (WCAG 2.1 A and AA, automated checks)", () => {
  test("public pages", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Access ${rand()}` });
    await page.goto("/"); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); await expectAccessible(page, "home");
    await page.goto(`/doctors?q=${encodeURIComponent(doc.name)}`); await expect(page.getByText("1 doctor(s) found")).toBeVisible(); await expectAccessible(page, "search");
    await page.goto(`/doctors/${doc.doctorId}`);
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await expect(page.getByRole("form", { name: "Book this slot" })).toBeVisible(); await expectAccessible(page, "doctor page with booking form");
    await page.goto("/login"); await expectAccessible(page, "sign in (patient)");
    await page.getByRole("tab", { name: "Doctor, clinic or admin" }).click(); await expectAccessible(page, "sign in (staff)");
    await page.goto("/register"); await expectAccessible(page, "register");
    await page.goto("/forgot"); await expectAccessible(page, "forgot password");
  });

  test("patient pages in English and Hindi", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Access2 ${rand()}` });
    await patientSignIn(page, request);
    await page.goto(`/doctors/${doc.doctorId}`);
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Confirm booking" }).click();
    await expect(page).toHaveURL(/\/appointments\/[0-9a-f-]{36}/);
    await expect(page.getByRole("heading", { name: doc.name })).toBeVisible();
    await expectAccessible(page, "appointment detail");
    await page.getByRole("button", { name: "Cancel appointment" }).click();
    await expectAccessible(page, "cancel dialog");
    await page.keyboard.press("Escape");
    await page.goto("/appointments"); await expect(page.getByRole("link", { name: doc.name })).toBeVisible(); await expectAccessible(page, "appointment list");
    await page.goto("/family"); await expectAccessible(page, "family");
    await page.goto("/account"); await expectAccessible(page, "account");
    await page.getByRole("button", { name: "हिं" }).click();
    await page.goto("/appointments"); await expect(page.getByRole("heading", { level: 1 })).toHaveText("मेरे अपॉइंटमेंट");
    await expectAccessible(page, "appointment list (Hindi)");
  });

  test("doctor, organization and admin pages", async ({ browser, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Access3 ${rand()}` });
    const dctx = await browser.newContext(); const dp = await dctx.newPage();
    await staffSignIn(dp, doc.email, doc.password);
    await expect(dp.getByRole("heading", { name: "Today", exact: true })).toBeVisible(); await expectAccessible(dp, "doctor dashboard");
    await dp.goto("/doctor/schedule"); await expect(dp.getByRole("heading", { name: "Schedule" })).toBeVisible(); await expectAccessible(dp, "schedule");
    await dp.goto("/doctor/profile"); await expect(dp.getByRole("heading", { name: "Your profile" })).toBeVisible(); await expectAccessible(dp, "doctor profile");
    await dp.goto("/doctor/earnings"); await expect(dp.getByRole("heading", { name: "Earnings" })).toBeVisible(); await expectAccessible(dp, "earnings");
    await dctx.close();

    const admin = await seedAdmin(request);
    const actx = await browser.newContext(); const ap = await actx.newPage();
    await staffSignIn(ap, admin.email, admin.password);
    await enrollMfa(ap);
    await expect(ap.getByRole("heading", { name: "Operations" })).toBeVisible(); await expectAccessible(ap, "admin overview");
    await ap.goto("/admin/verifications"); await expect(ap.getByRole("heading", { name: "Verification queue" })).toBeVisible(); await expectAccessible(ap, "verification queue");
    await ap.goto("/admin/refunds"); await expect(ap.getByRole("heading", { name: "Refunds" })).toBeVisible(); await expectAccessible(ap, "refunds");
    await ap.goto("/admin/audit"); await expect(ap.getByRole("heading", { name: "Audit log" })).toBeVisible(); await expectAccessible(ap, "audit log");
    await actx.close();
  });
});

test.describe("small screens (375 px wide, as on a basic phone)", () => {
  test.use({ viewport: { width: 375, height: 700 } });
  const noSideways = async (page: Page, label: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${label} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
  };

  test("the main patient pages fit without sideways scrolling, and tap targets are usable", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Mobile ${rand()}` });
    await page.goto("/"); await noSideways(page, "home");
    await page.goto(`/doctors?q=${encodeURIComponent(doc.name)}`); await expect(page.getByText("1 doctor(s) found")).toBeVisible(); await noSideways(page, "search");
    await page.goto(`/doctors/${doc.doctorId}`);
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await noSideways(page, "doctor page");
    await patientSignIn(page, request);
    await page.goto("/appointments"); await noSideways(page, "appointments");
    await page.goto("/family"); await noSideways(page, "family");
    // A checkbox or radio is operated through its label, so the label is the real target; a skip link is hidden until focused.
    const small = await page.locator("button, a[href], input, select").evaluateAll((els) => els.flatMap((e) => {
      const el = e as HTMLInputElement;
      const target = (el.type === "checkbox" || el.type === "radio") ? (el.closest("label") ?? el) : el;
      const r = target.getBoundingClientRect();
      const hidden = !!el.closest(".sr-only") || el.classList.contains("sr-only");
      return !hidden && r.width > 0 && r.height > 0 && (r.height < 24 || r.width < 24) ? [`${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("aria-label") || el.id || "").trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`] : [];
    }));
    expect(small, "controls smaller than 24 px").toEqual([]);
  });

  test("tables on provider pages scroll inside their own box, not the page", async ({ browser, request }) => {
    const admin = await seedAdmin(request);
    const ctx = await browser.newContext({ viewport: { width: 375, height: 700 } }); const p = await ctx.newPage();
    await staffSignIn(p, admin.email, admin.password); await enrollMfa(p);
    await p.goto("/admin/audit"); await expect(p.getByRole("heading", { name: "Audit log" })).toBeVisible();
    await noSideways(p, "audit log");
    await ctx.close();
  });
});
