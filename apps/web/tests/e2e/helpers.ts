import { createHmac } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const API = "http://localhost:4010";
export const PASSWORD = "correct-horse-battery";
export const rand = () => Math.random().toString(36).slice(2, 8);

export async function seedDoctor(request: APIRequestContext, o: { name?: string; feeRupees?: number; bookingMode?: "INSTANT" | "REQUEST"; verified?: boolean; clinicName?: string } = {}) {
  const r = await request.post(`${API}/__e2e/seed/doctor`, { data: o });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { email: string; password: string; doctorId: string; name: string };
}
export async function seedAdmin(request: APIRequestContext, name?: string) {
  const r = await request.post(`${API}/__e2e/seed/admin`, { data: { name } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { email: string; password: string };
}
/** The code the SMS/email provider captured for this address. Polls briefly: the request that sends it may still be in flight. */
export async function codeFor(request: APIRequestContext, target: string) {
  let code = "";
  await expect.poll(async () => { const r = await request.get(`${API}/__e2e/otp`, { params: { target } }); if (r.ok()) code = ((await r.json()) as { code: string }).code; return code; }, { message: `no code was sent to ${target}` }).not.toBe("");
  return code;
}
export async function inviteToken(request: APIRequestContext, email: string) {
  const r = await request.get(`${API}/__e2e/invite`, { params: { email } });
  expect(r.ok(), `no invitation sent to ${email}`).toBeTruthy();
  return ((await r.json()) as { token: string }).token;
}

/** Signs a patient in by mobile number, the way a person would, reading the code the SMS provider captured. */
export async function patientSignIn(page: Page, request: APIRequestContext, name = `E2E Patient ${rand()}`) {
  const phone = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  if (!page.url().includes("/login")) await page.goto("/login"); // keep ?next= when we were sent here
  await page.getByLabel("Mobile number").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  const code = await codeFor(request, `+91${phone}`);
  await page.getByLabel(/^Code sent to/).fill(code);
  await page.getByLabel(/Your name/).fill(name);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login")); // signed in: the session cookie is set
  return { phone, name };
}

export async function staffSignIn(page: Page, email: string, password = PASSWORD) {
  if (!page.url().includes("/login")) await page.goto("/login");
  await page.getByRole("tab", { name: "Doctor, clinic or admin" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login")); // signed in (or sent on to finish two-step setup)
}

// ───────────── RFC 6238 TOTP, written out so the test does not depend on the code under test ─────────────
function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const off = h[h.length - 1]! & 0xf;
  const n = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

/** On /account/security: reads the secret the page shows, enters a valid code, saves the recovery codes, and continues. */
export async function enrollMfa(page: Page) {
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  const secret = (await page.locator("code").first().innerText()).trim();
  await page.getByLabel("6-digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("heading", { name: "Your recovery codes" })).toBeVisible();
  expect(await page.getByRole("list", { name: "Your recovery codes" }).getByRole("listitem").count()).toBe(10);
  await page.getByLabel("I have saved these codes.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  return secret;
}

/** The appointment id from an /appointments/{id} URL. */
export const apptId = (url: string) => /\/appointments\/([0-9a-f-]{36})/.exec(url)?.[1] ?? "";
