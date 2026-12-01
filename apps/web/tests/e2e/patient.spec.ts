import { expect, test } from "@playwright/test";
import { API, apptId, patientSignIn, rand, seedDoctor, staffSignIn } from "./helpers";

test.describe("patient", () => {
  test("finds a doctor, signs in, books, sees it confirmed, and cancels", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Journey ${rand()}` });

    // Search from the home page.
    await page.goto("/");
    await page.getByLabel("Doctor or clinic name").fill(doc.name);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/doctors\?/);
    await expect(page.getByText("1 doctor(s) found")).toBeVisible();
    await expect(page.getByText("Reviewed by DoctorConnect")).toBeVisible();
    await page.getByRole("link", { name: doc.name }).click();

    // Choosing a time and trying to book while signed out leads to sign-in, and back again.
    const times = page.getByRole("list", { name: "Available times" });
    await times.getByRole("button").first().click();
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Sign in to book" }).click();
    await expect(page).toHaveURL(/\/login\?next=%2Fdoctors%2F/);
    const { name } = await patientSignIn(page, request);
    await expect(page).toHaveURL(new RegExp(`/doctors/${doc.doctorId}`));

    // Book (pay at the clinic is the default for an in-person visit).
    await times.getByRole("button").first().click();
    await page.getByLabel(/Reason for visit/).fill("Routine check-up");
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Confirm booking" }).click();
    await expect(page).toHaveURL(/\/appointments\/[0-9a-f-]{36}/);
    await expect(page.getByRole("heading", { name: doc.name })).toBeVisible();
    await expect(page.getByText("Confirmed", { exact: true })).toBeVisible();
    await expect(page.getByText("Routine check-up")).toBeVisible();

    // It shows up in the list, then cancel it.
    await page.goto("/appointments");
    await expect(page.getByRole("link", { name: doc.name })).toBeVisible();
    await page.getByRole("link", { name: doc.name }).click();
    await page.getByRole("button", { name: "Cancel appointment" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, cancel" }).click();
    await expect(page.getByText("You cancelled this appointment.")).toBeVisible();
    await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
    expect(name).toBeTruthy();
  });

  test("two patients cannot take the same slot: the second is told plainly and can pick another", async ({ browser, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Race ${rand()}` });
    const a = await browser.newContext(), b = await browser.newContext();
    const pa = await a.newPage(), pb = await b.newPage();
    await patientSignIn(pa, request); await patientSignIn(pb, request);
    for (const p of [pa, pb]) { await p.goto(`/doctors/${doc.doctorId}`); await p.getByRole("list", { name: "Available times" }).getByRole("button").first().click(); await p.getByLabel(/I agree to share/).check(); }
    await pa.getByRole("button", { name: "Confirm booking" }).click();
    await expect(pa).toHaveURL(/\/appointments\/[0-9a-f-]{36}/);
    await pb.getByRole("button", { name: "Confirm booking" }).click();
    await expect(pb.locator("main").getByRole("alert")).toContainText(/just taken|no longer available/i);
    await expect(pb).toHaveURL(/\/doctors\//); // still on the doctor page, nothing was booked
    await a.close(); await b.close();
  });

  test("pays online, is confirmed, and when the doctor cancels the refund arrives and is shown", async ({ browser, page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Pay ${rand()}`, feeRupees: 600 });
    const { name } = await patientSignIn(page, request);
    await page.goto(`/doctors/${doc.doctorId}`);
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await page.getByLabel(/Pay online \(₹600\)/).check();
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Continue to payment" }).click();
    await expect(page).toHaveURL(/\/appointments\/[0-9a-f-]{36}\?pay=1/);
    const id = apptId(page.url());
    await expect(page.getByText("Awaiting payment")).toBeVisible();
    await expect(page.getByText(/Your slot is held for/)).toBeVisible();

    await page.getByRole("button", { name: "Pay ₹600" }).click();
    await expect(page.getByText("Payment received. Your appointment is confirmed.")).toBeVisible();
    await expect(page.getByText("Paid online: ₹600")).toBeVisible();
    const status = async () => ((await (await request.get(`${API}/__e2e/appointment-status`, { params: { id } })).json()) as { status: string }).status;
    expect(await status()).toBe("CONFIRMED");

    // The doctor cancels from their own dashboard.
    const dctx = await browser.newContext();
    const dpage = await dctx.newPage();
    await staffSignIn(dpage, doc.email, doc.password);
    await expect(dpage).toHaveURL(/\/doctor$/);
    const card = dpage.getByRole("article").filter({ hasText: name });
    await card.getByRole("button", { name: "Cancel" }).click();
    await dpage.getByRole("dialog").getByRole("button", { name: "Cancel appointment" }).click();
    await expect(dpage.getByRole("article").filter({ hasText: name })).toHaveCount(0);
    expect(await status()).toBe("CANCELLED");

    // The refund is paid by the background jobs; the patient sees it without doing anything but looking.
    await expect(async () => {
      await page.reload();
      await expect(page.getByText(/Refund of ₹600: paid/)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByText("This appointment was cancelled by the doctor or clinic.")).toBeVisible();
    await dctx.close();
  });

  test("family: adds a family member and books for them; the doctor sees that person, not the account holder", async ({ browser, page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Family ${rand()}` });
    const { name } = await patientSignIn(page, request);
    await page.goto("/family");
    await page.getByRole("button", { name: "Add family member" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Full name").fill("Little Verma");
    await dlg.getByLabel("Relationship").selectOption("CHILD");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Little Verma")).toBeVisible();

    await page.goto(`/doctors/${doc.doctorId}`);
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await page.getByLabel("Who is the appointment for?").selectOption({ label: "Little Verma (child)" });
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Confirm booking" }).click();
    await expect(page.getByText("Appointment for")).toBeVisible();
    await expect(page.getByText("Little Verma")).toBeVisible();

    // They cannot be removed while they have an appointment.
    await page.goto("/family");
    await page.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/upcoming appointments/i);

    const dctx = await browser.newContext();
    const dpage = await dctx.newPage();
    await staffSignIn(dpage, doc.email, doc.password);
    await expect(dpage.getByText("Little Verma").first()).toBeVisible();
    expect(name).toBeTruthy();
    await dctx.close();
  });

  test("Hindi: switching language changes the page, is remembered, and shows prices the same way", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Hindi ${rand()}`, feeRupees: 750 });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Find and book doctors in Noida");
    await page.getByRole("button", { name: "हिं" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("नोएडा में डॉक्टर खोजें और बुक करें");
    await expect(page.locator("html")).toHaveAttribute("lang", "hi");
    await page.goto(`/doctors/${doc.doctorId}`);
    await expect(page.getByText("₹750").first()).toBeVisible();
    await expect(page.getByText("समय चुनें")).toBeVisible();
    await page.reload();
    await expect(page.getByText("समय चुनें")).toBeVisible(); // remembered
  });
});
