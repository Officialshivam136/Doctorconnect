/**
 * The shared sample accounts of a public demo (DEMO_MODE). Their sign-in details are published by design: this is sample
 * data on a demo database, and DEMO_MODE is refused in production.
 */
export const DEMO_EMAIL_DOMAIN = "@demo.doctorconnect.test";
export const DEMO_PASSWORD = "demo-sample-pass";

export type DemoRole = "PATIENT" | "DOCTOR" | "CLINIC_ADMIN" | "SUPPORT_AGENT" | "PLATFORM_ADMIN";
export const DEMO_ACCOUNTS: { role: DemoRole; email: string; fullName: string; label: string }[] = [
  { role: "PATIENT", email: `patient${DEMO_EMAIL_DOMAIN}`, fullName: "Ananya Rao", label: "Patient" },
  { role: "DOCTOR", email: `doctor${DEMO_EMAIL_DOMAIN}`, fullName: "Dr. Asha Verma", label: "Doctor" },
  { role: "CLINIC_ADMIN", email: `clinic${DEMO_EMAIL_DOMAIN}`, fullName: "Karan Malhotra", label: "Clinic administrator" },
  { role: "SUPPORT_AGENT", email: `support${DEMO_EMAIL_DOMAIN}`, fullName: "Support Agent", label: "Support agent" },
  { role: "PLATFORM_ADMIN", email: `admin${DEMO_EMAIL_DOMAIN}`, fullName: "Operations Admin", label: "Platform admin" },
];

export const isDemoAccount = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
