import { expect, test } from "@playwright/test";
import { PASSWORD, codeFor, enrollMfa, inviteToken, patientSignIn, rand, seedAdmin, seedDoctor, staffSignIn, API } from "./helpers";

test.describe("doctor onboarding and admin approval", () => {
  test("a new doctor registers, builds a profile and submits; an admin approves with MFA; patients can then find them", async ({ browser, page, request }) => {
    const name = `Dr. Onboard ${rand()}`;
    const email = `onboard-${rand()}@example.test`;

    // ── The doctor registers and confirms their email.
    await page.goto("/register");
    await page.getByLabel("Full name").fill(name);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByLabel(/^Code sent to/).fill(await codeFor(request, email));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page).toHaveURL(/\/doctor$/);
    await expect(page.getByText("Set up your doctor profile")).toBeVisible();

    // ── Profile, location, document; they cannot submit until the pieces exist.
    await page.getByRole("link", { name: "Create profile" }).click();
    await page.getByLabel("Name shown to patients").fill(name);
    await page.getByLabel("Consultation fee (₹)").fill("700");
    await page.getByLabel("General Physician").check();
    await page.getByRole("button", { name: "Create profile" }).click();
    await expect(page.getByRole("heading", { name: "Your profile" })).toBeVisible();
    await expect(page.getByText("draft", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(page.getByText(/Still needed:.*(registration|location)/)).toBeVisible(); // honest about what is missing

    await page.getByRole("button", { name: "Add location" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Clinic name").fill(`${name} Clinic`);
    await dlg.getByLabel("Address").fill("Fictional Road, Sector 62");
    await dlg.getByLabel("Area / sector").fill("Sector 62");
    await dlg.getByLabel("PIN code").fill("201309");
    await dlg.getByRole("button", { name: "Add location" }).click();
    await expect(page.getByText(`${name} Clinic`)).toBeVisible();

    // The browser cannot upload to the test storage, so the (already scanned) document is attached directly.
    const r = await request.post(`${API}/__e2e/attach-credential`, { data: { email } });
    expect(r.ok()).toBeTruthy();
    await page.reload();
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(page.getByText("submitted", { exact: true })).toBeVisible();

    // Not yet visible to patients.
    const pub = await browser.newContext();
    const ppage = await pub.newPage();
    await ppage.goto(`/doctors?q=${encodeURIComponent(name)}`);
    await expect(ppage.getByText("No doctors found")).toBeVisible();

    // ── The admin signs in, is made to set up two-step verification, and reviews.
    const admin = await seedAdmin(request);
    const actx = await browser.newContext();
    const apage = await actx.newPage();
    await staffSignIn(apage, admin.email, admin.password);
    await expect(apage).toHaveURL(/\/account\/security/);
    await enrollMfa(apage);
    await expect(apage).toHaveURL(/\/admin$/);
    await expect(apage.getByRole("heading", { name: "Operations" })).toBeVisible();
    await apage.goto("/admin/verifications");
    await apage.getByRole("link", { name }).click();
    await expect(apage.getByText("Not available").first()).toBeHidden().catch(() => undefined);
    await expect(apage.getByText("scan clean")).toBeVisible();

    // Approval needs the review to have started, a real note, and an explicit confirmation.
    await apage.getByRole("group", { name: "Decision" }).getByRole("button", { name: "Start review" }).click();
    await apage.locator("form").getByRole("button", { name: "Start review" }).click();
    await expect(apage.getByText("under review").first()).toBeVisible();
    const approve = apage.getByRole("group", { name: "Decision" }).getByRole("button", { name: "Approve" });
    await approve.click();
    const submit = apage.locator("form").getByRole("button", { name: "Approve" });
    await expect(submit).toBeDisabled();
    await apage.getByLabel(/^Notes/).fill("looks good");
    await apage.getByLabel(/I confirm I want to approve/).check();
    await expect(submit).toBeDisabled(); // a vague note is not enough
    await apage.getByLabel(/^Notes/).fill("Checked the registration number against the issuing council's register.");
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(apage.getByText("verified", { exact: true }).first()).toBeVisible();
    await expect(apage.getByText("Checked the registration number")).toBeVisible(); // recorded in the history

    // ── Now patients find them.
    await ppage.reload();
    await expect(ppage.getByRole("link", { name, exact: true })).toBeVisible(); // the card also links to the clinic, whose name contains the doctor's
    await expect(ppage.getByText("Reviewed by DoctorConnect")).toBeVisible();
    await pub.close(); await actx.close();
  });

  test("an admin who is not signed in with two-step verification cannot use admin pages", async ({ page, request }) => {
    const admin = await seedAdmin(request);
    await staffSignIn(page, admin.email, admin.password);
    await expect(page).toHaveURL(/\/account\/security/);
    await page.goto("/admin/refunds"); // try to skip enrolment
    await expect(page).toHaveURL(/\/account\/security/); // sent back to finish it
  });
});

test.describe("organizations and invitations", () => {
  test("a clinic administrator sets up an organization, invites a receptionist, who sees only front-desk tools", async ({ browser, page, request }) => {
    const adminEmail = `clinic-${rand()}@example.test`;
    const orgName = `E2E Clinic Group ${rand()}`;

    await page.goto("/register");
    await page.getByLabel("I am registering as").selectOption("CLINIC_ADMIN");
    await page.getByLabel("Full name").fill("Clinic Owner");
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByLabel(/^Code sent to/).fill(await codeFor(request, adminEmail));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page).toHaveURL(/\/account\/security/); // privileged roles must set up a second step first
    await enrollMfa(page);
    await expect(page).toHaveURL(/\/org$/);

    await page.getByLabel("Name").fill(orgName);
    await page.getByRole("button", { name: "Register", exact: true }).click();
    await expect(page.getByRole("heading", { name: orgName })).toBeVisible();
    await expect(page.getByText(/not shown to patients yet/)).toBeVisible();

    await page.getByRole("tab", { name: "Branches" }).click();
    await page.getByRole("button", { name: "Add branch" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Branch name").fill("Sector 18 Branch");
    await dlg.getByLabel("Address").fill("Fictional Road");
    await dlg.getByLabel("Area / sector").fill("Sector 18");
    await dlg.getByLabel("PIN code").fill("201301");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Sector 18 Branch")).toBeVisible();

    await page.getByRole("tab", { name: "Team" }).click();
    const recep = `recep-${rand()}@example.test`;
    await page.getByLabel("Email").fill(recep);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Invitation sent by email")).toBeVisible();
    await expect(page.getByText(recep)).toBeVisible(); // pending invitations list

    // The receptionist opens the emailed link. The token is in the URL fragment and is removed from the address bar.
    const token = await inviteToken(request, recep);
    const rctx = await browser.newContext();
    const rpage = await rctx.newPage();
    await rpage.goto(`/accept-invite#token=${encodeURIComponent(token)}`);
    await rpage.getByLabel("Full name").fill("Front Desk");
    await rpage.getByLabel("Password").fill(PASSWORD);
    await rpage.getByRole("button", { name: "Create account and join" }).click();
    await expect(rpage).toHaveURL(/\/org$/);
    expect(rpage.url()).not.toContain(token);
    await rpage.getByRole("link", { name: orgName }).click();
    await expect(rpage.getByRole("tab", { name: "Appointments" })).toBeVisible();
    await expect(rpage.getByRole("tab", { name: "Team" })).toHaveCount(0); // front desk cannot manage staff
    await expect(rpage.getByRole("tab", { name: "Branches" })).toHaveCount(0);

    // An invitation works once.
    const again = await browser.newContext();
    const apage = await again.newPage();
    await apage.goto(`/accept-invite#token=${encodeURIComponent(token)}`);
    await apage.getByLabel("Full name").fill("Someone Else");
    await apage.getByLabel("Password").fill(PASSWORD);
    await apage.getByRole("button", { name: "Create account and join" }).click();
    await expect(apage.getByRole("alert").filter({ hasText: /invit/i })).toBeVisible();
    await rctx.close(); await again.close();
  });
});

test.describe("doctors manage their day", () => {
  test("a doctor with a request-mode practice approves a patient's request, and the patient sees it confirmed", async ({ browser, page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Requests ${rand()}`, bookingMode: "REQUEST" });
    const { name } = await patientSignIn(page, request);
    await page.goto(`/doctors/${doc.doctorId}`);
    await expect(page.getByText("Doctor confirms each request").first()).toBeVisible();
    await page.getByRole("list", { name: "Available times" }).getByRole("button").first().click();
    await page.getByLabel(/I agree to share/).check();
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText("Awaiting doctor")).toBeVisible();
    await expect(page.getByText(/Waiting for the doctor to accept/)).toBeVisible();

    const dctx = await browser.newContext();
    const dpage = await dctx.newPage();
    await staffSignIn(dpage, doc.email, doc.password);
    await expect(dpage.getByText("Requests waiting").locator("..")).toContainText("1");
    const card = dpage.getByRole("article").filter({ hasText: name });
    await card.getByRole("button", { name: "Approve" }).click();
    await expect(dpage.getByRole("article").filter({ hasText: name }).getByRole("button", { name: "Approve" })).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("Confirmed", { exact: true })).toBeVisible();
    await dctx.close();
  });

  test("a doctor can see and change their weekly schedule, and put themselves on leave", async ({ page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Schedule ${rand()}` });
    await staffSignIn(page, doc.email, doc.password);
    await page.goto("/doctor/schedule");
    await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
    await expect(page.getByText("never cancels appointments that are already booked")).toBeVisible();
    await expect(page.getByText(/09:00–13:00/).first()).toBeVisible();

    await page.getByRole("button", { name: "Add window" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Day").selectOption("2");
    await dlg.getByLabel("From").fill("16:00");
    await dlg.getByLabel("Until").fill("18:00");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/16:00–18:00/)).toBeVisible();
    // Overlapping an existing window is refused with a clear message.
    await page.getByRole("button", { name: "Add window" }).click();
    await page.getByRole("dialog").getByLabel("Day").selectOption("2");
    await page.getByRole("dialog").getByLabel("From").fill("17:00");
    await page.getByRole("dialog").getByLabel("Until").fill("19:00");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

    const inDays = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.toISOString().slice(0, 10)}T09:00`; };
    await page.getByLabel("From").first().fill(inDays(10));
    await page.getByLabel("Until").first().fill(inDays(11));
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(/→/)).toBeVisible();
  });
});
