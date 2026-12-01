import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, enrollMfa, patientSignIn, rand, seedAdmin, seedDoctor, staffSignIn } from "./helpers";

const seedVisit = async (request: APIRequestContext, o: { phone: string; doctorId: string; status?: "COMPLETED" | "IN_PROGRESS" }) => {
  const r = await request.post(`${API}/__e2e/seed/visit`, { data: o });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { appointmentId: string }).appointmentId;
};
const seedAgent = async (request: APIRequestContext) => {
  const r = await request.post(`${API}/__e2e/seed/support-agent`);
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { email: string; password: string };
};
const publicRating = async (request: APIRequestContext, doctorId: string) => ((await (await request.get(`${API}/api/v1/doctors/${doctorId}`)).json()) as { data: { rating: { average: number; count: number } | null } }).data.rating;

test.describe("visit summary, review and notifications", () => {
  test("the doctor writes and issues a summary; the patient is told, reads it, reviews the visit; a doctor's report is moderated", async ({ browser, page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Summary ${rand()}` });
    const { phone } = await patientSignIn(page, request, "Pia Patient");
    const apptId = await seedVisit(request, { phone, doctorId: doc.doctorId });

    // ── The doctor writes the visit notes: a draft first, which the patient cannot see.
    const dctx = await browser.newContext();
    const dpage = await dctx.newPage();
    await staffSignIn(dpage, doc.email, doc.password);
    await dpage.goto(`/doctor/visit/${apptId}`);
    await expect(dpage.getByRole("heading", { name: /Visit notes for/ })).toBeVisible();
    await dpage.getByLabel("Diagnosis").fill("Seasonal allergic rhinitis");
    await dpage.getByRole("button", { name: "Add a medicine" }).click();
    await dpage.getByLabel("Medicine", { exact: true }).fill("Cetirizine 10 mg");
    await dpage.getByLabel("How often").fill("Once at night");
    await dpage.getByLabel("Advice").fill("Rest and fluids.");
    await dpage.getByLabel("Private notes").fill("DOCTOR EYES ONLY");
    await dpage.getByRole("button", { name: "Save draft" }).click();
    await expect(dpage.getByText("Draft saved. The patient cannot see it yet.")).toBeVisible();

    await page.goto("/notifications");
    await expect(page.getByText("No notifications yet")).toBeVisible();
    await page.goto(`/prescriptions/${apptId}`);
    await expect(page.getByText("There is no visit summary for this appointment yet.")).toBeVisible();

    // ── Issuing it tells the patient, in the app.
    await dpage.getByRole("button", { name: "Issue to patient" }).click();
    await expect(dpage.getByText("Issued. The patient has been notified.")).toBeVisible();
    await expect(async () => { // the message arrives a moment after the doctor issues it
      await page.goto("/notifications");
      await expect(page.getByRole("heading", { name: /Your visit summary is ready/ })).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: /^Notifications\s*1\s*unread$/ })).toBeVisible();
    await page.getByRole("link", { name: "Open" }).click();

    // ── The patient reads it. The doctor's private notes are not there.
    await expect(page).toHaveURL(new RegExp(`/prescriptions/${apptId}$`));
    await expect(page.getByText("Seasonal allergic rhinitis")).toBeVisible();
    await expect(page.getByRole("cell", { name: /Cetirizine 10 mg/ })).toBeVisible();
    await expect(page.getByText("Rest and fluids.")).toBeVisible();
    await expect(page.getByText("Pia Patient")).toBeVisible();
    await expect(page.getByText("DOCTOR EYES ONLY")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
    await page.goto("/notifications");
    await expect(page.getByRole("link", { name: /^Notifications$/ })).toBeVisible(); // opening it marked it read
    await page.goto("/prescriptions");
    await expect(page.getByText("Seasonal allergic rhinitis")).toBeVisible();

    // ── The patient reviews the visit.
    await page.goto(`/appointments/${apptId}`);
    await expect(page.getByRole("link", { name: "Read summary" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit review" })).toBeDisabled();
    await page.getByLabel("5 out of 5").check({ force: true });
    await page.getByLabel("Comment (optional)").fill("Listened carefully and explained clearly.");
    await page.getByRole("button", { name: "Submit review" }).click();
    await expect(page.getByText("Thank you. Your review is published.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your review" })).toBeVisible();
    await expect.poll(() => publicRating(request, doc.doctorId)).toEqual({ average: 5, count: 1 });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit review" })).toHaveCount(0); // once only
    await expect(page.getByText("Listened carefully and explained clearly.")).toBeVisible();

    // ── The doctor sees it (not who wrote it) and reports it.
    await dpage.goto("/doctor/reviews");
    await expect(dpage.getByText("Listened carefully and explained clearly.")).toBeVisible();
    await expect(dpage.getByText("Pia Patient")).toHaveCount(0);
    await dpage.getByRole("button", { name: "Report this review" }).click();
    await dpage.getByLabel("What is wrong with it?").fill("This was not about my care.");
    await dpage.getByRole("button", { name: "Send report" }).click();
    await expect(dpage.getByText("Reported, waiting for a moderator")).toBeVisible();

    // ── A platform admin hides it. The public rating goes away.
    const admin = await seedAdmin(request);
    const actx = await browser.newContext();
    const apage = await actx.newPage();
    await staffSignIn(apage, admin.email, admin.password);
    await enrollMfa(apage);
    await apage.goto("/admin/reviews");
    await expect(apage.getByText("This was not about my care.")).toBeVisible();
    await expect(apage.getByText("Pia Patient")).toHaveCount(0); // moderators do not see the reviewer
    await apage.getByRole("button", { name: "Hide", exact: true }).click();
    await apage.getByLabel(/Reason/).fill("Not about the visit");
    await apage.getByRole("dialog").getByRole("button", { name: "Hide review" }).click();
    await expect(apage.getByText("Review hidden from the public")).toBeVisible();
    await expect.poll(() => publicRating(request, doc.doctorId)).toBeNull();
    await page.reload();
    await expect(page.getByText(/removed by our moderators/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  });

  test("notification preferences are saved", async ({ page, request }) => {
    await patientSignIn(page, request);
    await page.goto("/notifications");
    const email = page.getByLabel("Send me email");
    await expect(email).toBeChecked();
    await email.uncheck();
    await expect(page.getByText("Preferences saved")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Send me email")).not.toBeChecked();
    await expect(page.getByLabel("Send me SMS")).toBeChecked();
  });
});

test.describe("support and account administration", () => {
  test("a patient asks for help; support replies and leaves a private note; an admin suspends the patient", async ({ browser, page, request }) => {
    const doc = await seedDoctor(request, { name: `Dr. Help ${rand()}` });
    const { phone, name } = await patientSignIn(page, request, `Help Seeker ${rand()}`);
    const apptId = await seedVisit(request, { phone, doctorId: doc.doctorId });

    // ── The patient reports a problem with a visit.
    await page.goto(`/appointments/${apptId}`);
    await page.getByRole("link", { name: "Report a problem with this visit" }).click();
    await expect(page.getByText(/About your visit with/)).toBeVisible();
    await page.getByLabel("Subject").fill("Charged twice");
    await page.getByLabel("What happened?").fill("I was charged twice for the same visit last week.");
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText(/Request sent/)).toBeVisible();
    await page.getByRole("link", { name: "Charged twice" }).click();
    await expect(page.getByText("I was charged twice for the same visit last week.")).toBeVisible();

    // ── A support agent (two-step verification first) answers.
    const agent = await seedAgent(request);
    const sctx = await browser.newContext();
    const spage = await sctx.newPage();
    await staffSignIn(spage, agent.email, agent.password);
    await enrollMfa(spage);
    await expect(spage).toHaveURL(/\/admin\/support$/);
    await expect(spage.getByRole("link", { name: "Users" })).toBeVisible();
    await expect(spage.getByRole("link", { name: "Refunds" })).toHaveCount(0); // a support agent is not an admin
    await spage.getByRole("link", { name: "Charged twice" }).click();
    await expect(spage.getByText(name).first()).toBeVisible();
    await expect(spage.getByText(/About a visit/)).toBeVisible();

    await spage.getByLabel("Internal note (only staff see it").check();
    await spage.getByLabel("Internal note", { exact: true }).fill("Checked the gateway: duplicate capture.");
    await spage.getByRole("button", { name: "Add note" }).click();
    await expect(spage.getByText("Note added")).toBeVisible();
    await spage.getByLabel("Internal note (only staff see it").uncheck();
    await spage.getByLabel(/^Reply to /).fill("Sorry about that. We have started a refund.");
    await spage.getByRole("button", { name: "Send reply" }).click();
    await expect(spage.getByText(/Reply sent/)).toBeVisible();

    // ── The patient sees the reply and is told, but never sees the internal note.
    await page.reload();
    await expect(page.getByText("Sorry about that. We have started a refund.")).toBeVisible();
    await expect(page.getByText("We are looking into it")).toBeVisible();
    await expect(page.getByText(/duplicate capture/)).toHaveCount(0);
    await expect(async () => {
      await page.goto("/notifications");
      await expect(page.getByRole("heading", { name: /update on your support request/i })).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 20_000 });

    // ── The agent can look the patient up but cannot suspend; an admin can.
    await spage.goto("/admin/users");
    await spage.getByLabel("Name, email or phone").fill(name);
    await spage.getByRole("button", { name: "Search" }).click();
    await spage.getByRole("link", { name }).click();
    await expect(spage.getByText("Only platform admins can suspend or reinstate accounts.")).toBeVisible();
    await expect(spage.getByRole("button", { name: "Suspend account" })).toHaveCount(0);

    const admin = await seedAdmin(request);
    const actx = await browser.newContext();
    const apage = await actx.newPage();
    await staffSignIn(apage, admin.email, admin.password);
    await enrollMfa(apage);
    await apage.goto("/admin/users");
    await apage.getByLabel("Name, email or phone").fill(name);
    await apage.getByRole("button", { name: "Search" }).click();
    await apage.getByRole("link", { name }).click();
    await apage.getByRole("button", { name: "Suspend account" }).click();
    await apage.getByLabel(/Reason/).fill("Repeated abuse of staff");
    await apage.getByRole("dialog").getByRole("button", { name: "Suspend" }).click();
    await expect(apage.getByText("Account suspended. Their sessions have ended.")).toBeVisible();
    await expect(apage.getByText(/Suspended on .* Reason: Repeated abuse of staff/)).toBeVisible();

    // ── The patient is signed out at once.
    await page.goto("/appointments");
    await expect(page).toHaveURL(/\/login/);

    await apage.getByRole("button", { name: "Reinstate account" }).click();
    await expect(apage.getByText("Account reinstated")).toBeVisible();
  });
});
