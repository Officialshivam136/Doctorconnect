import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { patientSignIn, rand, seedDoctor } from "./helpers";

async function accessible(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join("; ")})`), `${label}: accessibility violations`).toEqual([]);
}
const noSidewaysScroll = async (page: Page, label: string) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBeLessThanOrEqual(0);

test.describe("finding your way around", () => {
  // A rendering or hydration error on any page here must fail the test, not hide in the console.
  let errors: string[] = [];
  test.beforeEach(({ page }) => { errors = []; page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`)); });
  test.afterEach(() => expect(errors, "uncaught errors on the page").toEqual([]));

  test("home leads to a speciality, the speciality to a doctor, the doctor to a clinic, and back", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Explore ${rand()}`, clinicName: `Explore Clinic ${rand()}` });
    await page.goto("/");
    await accessible(page, "home");
    await page.getByRole("region", { name: "Browse by speciality" }).getByRole("link", { name: "General Physician" }).click();
    await expect(page).toHaveURL(/\/specializations\/general-physician$/);
    await expect(page.getByRole("heading", { level: 1, name: "General Physician in Noida" })).toBeVisible();
    await expect(page.getByRole("link", { name: doc.name })).toBeVisible();
    await accessible(page, "speciality");

    await page.getByRole("link", { name: doc.name }).click();
    await expect(page.getByRole("heading", { level: 1, name: doc.name })).toBeVisible();
    await page.getByRole("link", { name: /^Explore Clinic/ }).click();
    await expect(page).toHaveURL(/\/clinics\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("link", { name: doc.name })).toBeVisible();
    await accessible(page, "clinic");

    await page.getByRole("navigation", { name: "You are here" }).getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("the specialities page counts doctors, and unknown pages say so", async ({ page, request }) => {
    await seedDoctor(request, { name: `Dr. Count ${rand()}` });
    await page.goto("/specializations");
    await expect(page.getByRole("link", { name: /General Physician.*\d+ doctors?/s })).toBeVisible();
    await accessible(page, "specialities");
    await page.goto("/specializations/not-a-speciality");
    await expect(page.getByText("We do not have that speciality")).toBeVisible();
    await page.goto("/clinics/00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("Clinic not found")).toBeVisible();
  });

  test("the guided tour changes role and step, keeps them in the address, and opens real screens", async ({ page, request }) => {
    await page.goto("/tour");
    await expect(page.getByRole("heading", { level: 2, name: "Find a doctor you can trust" })).toBeVisible();
    await accessible(page, "tour");
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page).toHaveURL(/role=patient&step=2/);
    await expect(page.getByRole("heading", { level: 2, name: "Not sure whom to see?" })).toBeVisible();
    await page.getByRole("tab", { name: "Platform admin" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Spot trouble early" })).toBeVisible();
    await page.getByRole("list").getByRole("button", { name: /Verify doctors/ }).click();
    await expect(page).toHaveURL(/role=admin&step=2/);
    await expect(page.getByText("This screen needs you to sign in with that kind of account.")).toBeVisible();

    // A shared link opens on the same step; a public step opens the real screen.
    await page.goto("/tour?role=patient&step=1");
    await page.getByRole("link", { name: "Open this screen" }).click();
    await expect(page).toHaveURL(/\/doctors$/);

    // In Hindi too, and on a phone, without sideways scrolling.
    await patientSignIn(page, request);
    await page.setViewportSize({ width: 375, height: 800 });
    for (const path of ["/", "/tour?role=doctor&step=3", "/specializations", "/specializations/general-physician"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await noSidewaysScroll(page, path);
    }
    await page.goto("/tour");
    await page.getByRole("button", { name: "हिं" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("DoctorConnect कैसे काम करता है");
    await accessible(page, "tour (Hindi)");
  });
});
