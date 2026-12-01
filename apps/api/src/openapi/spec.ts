import { z, type ZodType } from "zod";
import { extendZodWithOpenApi, OpenAPIRegistry, OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import * as auth from "../modules/auth/auth.validators.js";
import { exceptionInputSchema, ruleInputSchema, rulePatchSchema, slotsQuerySchema } from "../modules/availability/availability.validators.js";
import { bookSchema, proposeSchema, cancelSchema, listQuerySchema as appointmentsQuerySchema, rejectSchema, rescheduleSchema } from "../modules/appointments/appointments.validators.js";
import { createOrderSchema, refundsQuerySchema, simulatePaymentSchema, verifyPaymentSchema } from "../modules/payments/payments.validators.js";
import { clinicInputSchema, clinicPatchSchema } from "../modules/clinics/clinics.validators.js";
import { createProfileSchema, credentialSchema, patchProfileSchema, uploadUrlSchema } from "../modules/doctors/doctors.validators.js";
import { acceptInviteSchema, acceptNewInviteSchema, createInviteSchema, createOrgSchema, patchOrgSchema } from "../modules/organizations/organizations.validators.js";
import { localitiesQuerySchema, searchQuerySchema } from "../modules/search/search.validators.js";
import { dependentPatchSchema, dependentSchema, updateMeSchema } from "../modules/users/users.validators.js";
import { queueQuerySchema, reviewSchema } from "../modules/verification/verification.validators.js";
import { inboxQuerySchema, preferencesSchema } from "../modules/notifications/inbox.service.js";
import { adminReviewsQuerySchema, createReviewSchema, hideReviewSchema, mineQuerySchema as reviewsMineQuerySchema, patchReviewSchema, reportReviewSchema } from "../modules/reviews/reviews.validators.js";
import { listQuerySchema as prescriptionsQuerySchema, prescriptionSchema } from "../modules/prescriptions/prescriptions.validators.js";
import { createComplaintSchema, mineQuerySchema as supportMineQuerySchema, replySchema, staffQuerySchema, staffReplySchema, staffUpdateSchema } from "../modules/support/support.validators.js";
import { adminUsersQuerySchema, suspendUserSchema } from "../modules/users/admin-users.service.js";

extendZodWithOpenApi(z);

type Method = "get" | "post" | "put" | "patch" | "delete";
export type Endpoint = {
  method: Method; path: string; tag: string; summary: string;
  /** "public" needs no session; otherwise the session role's permission (and MFA for privileged roles) applies. */
  access: "public" | "session" | string;
  body?: ZodType; query?: ZodType; status?: number;
  /** Requires an Idempotency-Key header (a retry with the same key returns the original result). */
  idempotent?: boolean;
};

const SESSION = "session";
const e = (method: Method, path: string, tag: string, summary: string, access: Endpoint["access"], extra: Partial<Endpoint> = {}): Endpoint =>
  ({ method, path, tag, summary, access, ...extra });

/**
 * The authoritative list of HTTP endpoints. test/openapi.test.ts compares it with the routes actually mounted in
 * Express in both directions: an undocumented route, or a documented route that does not exist, fails the build.
 * Request bodies and query strings use the SAME Zod schemas the handlers validate with.
 */
export const ENDPOINTS: Endpoint[] = [
  // Auth
  e("post", "/auth/otp/request", "Auth", "Request a one-time code by SMS or email", "public", { body: auth.otpRequestSchema, status: 202 }),
  e("post", "/auth/otp/verify", "Auth", "Verify a code and sign in (registers a patient on first use)", "public", { body: auth.otpVerifySchema }),
  e("post", "/auth/register", "Auth", "Register with email and password (verification code is emailed)", "public", { body: auth.registerSchema, status: 202 }),
  e("post", "/auth/register/verify", "Auth", "Verify registration email and sign in", "public", { body: auth.registerVerifySchema }),
  e("post", "/auth/login", "Auth", "Sign in with email and password (may return an MFA challenge)", "public", { body: auth.loginSchema }),
  e("post", "/auth/refresh", "Auth", "Rotate the refresh token (cookie for web, body for mobile)", "public", { body: auth.refreshSchema }),
  e("post", "/auth/logout", "Auth", "Revoke the current session", SESSION),
  e("post", "/auth/password/forgot", "Auth", "Request a password reset code", "public", { body: auth.forgotSchema, status: 202 }),
  e("post", "/auth/password/reset", "Auth", "Reset password with an emailed code (revokes all sessions)", "public", { body: auth.resetSchema }),
  e("post", "/auth/mfa/enroll", "Auth", "Begin TOTP enrollment", SESSION),
  e("post", "/auth/mfa/confirm", "Auth", "Confirm TOTP enrollment; returns one-time recovery codes", SESSION, { body: auth.mfaConfirmSchema }),
  e("post", "/auth/mfa/verify", "Auth", "Complete an MFA challenge with a TOTP or recovery code", "public", { body: auth.mfaVerifySchema }),
  e("post", "/auth/mfa/recovery-codes", "Auth", "Regenerate recovery codes (MFA-verified session required)", SESSION, { status: 201 }),

  // Users
  e("get", "/users/me", "Users", "Current user", "profile:read:own"),
  e("get", "/users/me/dependents", "Users", "List the patient's family members", "dependent:manage:own"),
  e("post", "/users/me/dependents", "Users", "Add a family member (max 10)", "dependent:manage:own", { body: dependentSchema, status: 201 }),
  e("patch", "/users/me/dependents/{id}", "Users", "Edit a family member", "dependent:manage:own", { body: dependentPatchSchema }),
  e("delete", "/users/me/dependents/{id}", "Users", "Remove a family member (409 while they have upcoming appointments)", "dependent:manage:own"),
  e("patch", "/users/me", "Users", "Update name or language", "profile:update:own", { body: updateMeSchema }),

  // Public discovery
  e("get", "/specializations", "Discovery", "List specializations", "public"),
  e("get", "/doctors", "Discovery", "Search publicly bookable doctors", "public", { query: searchQuerySchema }),
  e("get", "/doctors/{id}", "Discovery", "Public doctor profile", "public"),
  e("get", "/clinics/{id}", "Discovery", "Public clinic profile", "public"),
  e("get", "/locations/cities", "Discovery", "Cities with bookable-doctor counts", "public"),
  e("get", "/locations/localities", "Discovery", "Localities in a city", "public", { query: localitiesQuerySchema }),

  // Doctor onboarding
  e("post", "/doctors/me", "Doctor onboarding", "Create doctor profile", "doctor:profile:manage:own", { body: createProfileSchema, status: 201 }),
  e("get", "/doctors/me", "Doctor onboarding", "Own profile", "doctor:profile:manage:own"),
  e("patch", "/doctors/me", "Doctor onboarding", "Update profile (name/specialization changes need confirmReverification)", "doctor:profile:manage:own", { body: patchProfileSchema }),
  e("post", "/doctors/me/submit", "Doctor onboarding", "Submit for verification", "doctor:profile:manage:own"),
  e("post", "/doctors/me/credentials/upload-url", "Doctor onboarding", "Signed upload ticket for a credential document", "doctor:profile:manage:own", { body: uploadUrlSchema, status: 201 }),
  e("post", "/doctors/me/credentials", "Doctor onboarding", "Attach an uploaded credential (existence, real file type and malware scan are verified; 422 if rejected)", "doctor:profile:manage:own", { body: credentialSchema, status: 201 }),
  e("get", "/doctors/me/credentials", "Doctor onboarding", "List own credentials (never storage keys)", "doctor:profile:manage:own"),
  e("delete", "/doctors/me/credentials/{id}", "Doctor onboarding", "Remove a credential", "doctor:profile:manage:own"),
  e("post", "/doctors/me/credentials/{id}/rescan", "Doctor onboarding", "Re-run the malware scan after a scanner outage", "doctor:profile:manage:own"),
  e("post", "/doctors/me/clinics", "Doctor onboarding", "Create an independent practice location", "doctor:profile:manage:own", { body: clinicInputSchema, status: 201 }),
  e("get", "/doctors/me/clinics", "Doctor onboarding", "List own locations", "doctor:profile:manage:own"),

  // Availability
  e("get", "/availability/doctors/{doctorId}/slots", "Availability", "Open slots of a bookable doctor (real, unreserved slots only)", "public", { query: slotsQuerySchema }),
  e("get", "/availability/doctors/{doctorId}/rules", "Availability", "Weekly schedule windows (doctor, or org owner/admin for their branches)", SESSION),
  e("post", "/availability/doctors/{doctorId}/rules", "Availability", "Add a weekly window (overlaps are refused)", SESSION, { body: ruleInputSchema, status: 201 }),
  e("patch", "/availability/doctors/{doctorId}/rules/{ruleId}", "Availability", "Change a window. Existing appointments are never cancelled by schedule edits", SESSION, { body: rulePatchSchema }),
  e("delete", "/availability/doctors/{doctorId}/rules/{ruleId}", "Availability", "Remove a window (existing appointments are kept)", SESSION),
  e("get", "/availability/doctors/{doctorId}/leave", "Availability", "Upcoming leave blocks (doctor only)", SESSION),
  e("post", "/availability/doctors/{doctorId}/leave", "Availability", "Add a leave block; 409 if appointments fall inside unless cancelConflicting is true", SESSION, { body: exceptionInputSchema, status: 201 }),
  e("delete", "/availability/doctors/{doctorId}/leave/{exceptionId}", "Availability", "Remove a leave block", SESSION),

  // Appointments
  e("post", "/appointments", "Appointments", "Book a slot (price, slot and mode are verified server-side)", "appointment:create:own", { body: bookSchema, status: 201, idempotent: true }),
  e("get", "/appointments", "Appointments", "List appointments for the caller's role (staff must pass organizationId)", SESSION, { query: appointmentsQuerySchema }),
  e("get", "/appointments/{id}", "Appointments", "Appointment detail, scoped to the viewer's role (404 for non-participants)", SESSION),
  e("post", "/appointments/{id}/cancel", "Appointments", "Cancel (idempotent). Late patient cancellations are flagged", SESSION, { body: cancelSchema }),
  e("post", "/appointments/{id}/reschedule", "Appointments", "Move to another slot of the same doctor, atomically", SESSION, { body: rescheduleSchema, idempotent: true }),
  e("post", "/appointments/{id}/reschedule-proposal", "Appointments", "Doctor or front desk proposes another time at the same place; the patient's slot stays booked until they answer", SESSION, { body: proposeSchema, status: 201 }),
  e("post", "/appointments/{id}/reschedule-proposal/accept", "Appointments", "Patient accepts the proposed time: the appointment moves, payment untouched", SESSION),
  e("post", "/appointments/{id}/reschedule-proposal/decline", "Appointments", "Patient declines: the appointment is cancelled with a full refund", SESSION),
  e("post", "/appointments/{id}/reschedule-proposal/withdraw", "Appointments", "Provider takes back an open proposal", SESSION),
  e("post", "/appointments/{id}/approve", "Appointments", "Doctor or front-desk staff approves a booking request", SESSION),
  e("post", "/appointments/{id}/reject", "Appointments", "Reject a booking request with a reason", SESSION, { body: rejectSchema }),
  e("post", "/appointments/{id}/check-in", "Appointments", "Check a patient in (doctor or staff)", SESSION),
  e("post", "/appointments/{id}/start", "Appointments", "Doctor starts the consultation", SESSION),
  e("get", "/appointments/{id}/video", "Consultations", "Video visit state: not open, waiting room, ready, open or ended (patient and doctor only; 404 for anyone else)", SESSION),
  e("post", "/appointments/{id}/video/join", "Consultations", "Join the video visit. A patient waits without a token until the doctor is in; the response carries a personal, expiring join link (never cached)", SESSION),
  e("post", "/appointments/{id}/video/end", "Consultations", "Doctor ends the visit: the room closes and the appointment completes (idempotent)", SESSION),
  e("post", "/appointments/{id}/complete", "Appointments", "Doctor completes the consultation", SESSION),
  e("post", "/payments/orders", "Payments", "Create (or fetch) the payment order for a booking awaiting payment. The amount is the server-side fee", "payment:pay:own", { body: createOrderSchema, status: 201 }),
  e("post", "/payments/verify", "Payments", "Checkout callback: verifies the signature, then reads the payment from the gateway. A client can never mark a payment paid", "payment:pay:own", { body: verifyPaymentSchema }),
  e("get", "/payments/appointments/{appointmentId}", "Payments", "Payment and refund state for the patient who owns the appointment", "payment:pay:own"),
  e("post", "/payments/dev/simulate", "Payments", "DEVELOPMENT ONLY: exists only with PAYMENT_PROVIDER=mock (refused in production). Plays the customer for a mock order and returns what checkout would; still confirmed only via /payments/verify", "payment:pay:own", { body: simulatePaymentSchema }),
  e("get", "/payments/earnings", "Payments", "The doctor's settlement ledger: gross, commission, net per paid visit (no patient details)", "earnings:read:own"),
  e("get", "/admin/overview", "Admin", "Counts of work waiting for a human and signs of stuck background jobs", "analytics:read:platform"),
  e("post", "/webhooks/razorpay", "Payments", "Razorpay webhook. No session: authenticity is the HMAC signature over the raw body; duplicates are ignored", "public"),
  e("get", "/admin/refunds", "Payments", "List refunds (failed ones need attention)", "payment:read:any", { query: refundsQuerySchema }),
  e("post", "/admin/refunds/{id}/retry", "Payments", "Retry a failed refund (cannot double-refund: the gateway is checked first)", "payment:refund"),
  e("post", "/appointments/{id}/no-show", "Appointments", "Mark a no-show (only after the start time)", SESSION),

  // Organizations
  e("post", "/organizations", "Organizations", "Register an organization (caller becomes OWNER)", "org:manage", { body: createOrgSchema, status: 201 }),
  e("get", "/organizations/mine", "Organizations", "Organizations the caller belongs to", SESSION),
  e("get", "/organizations/{orgId}", "Organizations", "Organization detail (404 for non-members)", SESSION),
  e("patch", "/organizations/{orgId}", "Organizations", "Rename", "org:manage", { body: patchOrgSchema }),
  e("post", "/organizations/{orgId}/submit", "Organizations", "Submit for verification", "org:manage"),
  e("get", "/organizations/{orgId}/clinics", "Organizations", "List branches", SESSION),
  e("post", "/organizations/{orgId}/clinics", "Organizations", "Create a branch", "org:manage", { body: clinicInputSchema, status: 201 }),
  e("patch", "/organizations/{orgId}/clinics/{clinicId}", "Organizations", "Update a branch", "org:manage", { body: clinicPatchSchema }),
  e("delete", "/organizations/{orgId}/clinics/{clinicId}", "Organizations", "Remove a branch (409 if upcoming appointments)", "org:manage"),
  e("delete", "/organizations/{orgId}/clinics/{clinicId}/doctors/{doctorId}", "Organizations", "Detach a doctor from a branch (409 if upcoming appointments)", "org:manage"),
  e("get", "/organizations/{orgId}/doctors", "Organizations", "Doctors at the organization", SESSION),
  e("get", "/organizations/{orgId}/members", "Organizations", "Members", "org:staff:manage"),
  e("delete", "/organizations/{orgId}/members/{userId}", "Organizations", "Remove a member", "org:staff:manage"),
  e("post", "/organizations/{orgId}/invites", "Organizations", "Invite staff (token is emailed, never returned)", "org:staff:manage", { body: createInviteSchema, status: 201 }),
  e("get", "/organizations/{orgId}/invites", "Organizations", "Pending invitations", "org:staff:manage"),
  e("delete", "/organizations/{orgId}/invites/{inviteId}", "Organizations", "Revoke an invitation", "org:staff:manage"),
  e("post", "/organizations/invites/accept", "Organizations", "Accept an invitation as the signed-in invited user", SESSION, { body: acceptInviteSchema }),
  e("post", "/organizations/invites/accept-new", "Organizations", "Receptionist creates an account with an invitation token", "public", { body: acceptNewInviteSchema, status: 201 }),

  // Admin
  e("get", "/admin/audit-logs", "Admin", "Audit log", "audit:read"),
  e("get", "/admin/verifications", "Admin", "Verification queue", "provider:verify", { query: queueQuerySchema }),
  e("get", "/admin/doctors/{id}", "Admin", "Doctor review packet (audited; signed document URLs)", "provider:verify"),
  e("post", "/admin/doctors/{id}/review", "Admin", "Review a doctor", "provider:verify", { body: reviewSchema }),
  e("get", "/admin/organizations/{id}", "Admin", "Organization review packet", "provider:verify"),
  e("post", "/admin/organizations/{id}/review", "Admin", "Review an organization", "provider:verify", { body: reviewSchema }),

  // Reviews
  e("get", "/appointments/{id}/review", "Reviews", "The patient's review of this visit, and whether they can write or edit one now", "review:create:own"),
  e("post", "/appointments/{id}/review", "Reviews", "Review a completed visit (once, within 30 days). Published at once; the doctor never sees who wrote it", "review:create:own", { body: createReviewSchema, status: 201 }),
  e("patch", "/appointments/{id}/review", "Reviews", "Change the rating or comment (within 7 days, unless a moderator hid it)", "review:create:own", { body: patchReviewSchema }),
  e("delete", "/appointments/{id}/review", "Reviews", "Delete the review", "review:create:own"),
  e("get", "/reviews/mine", "Reviews", "The doctor's published reviews with the average and rating counts (no reviewer identity)", "doctor:profile:manage:own", { query: reviewsMineQuerySchema }),
  e("post", "/reviews/{id}/report", "Reviews", "A doctor asks a moderator to look at a review", "doctor:profile:manage:own", { body: reportReviewSchema }),
  e("get", "/admin/reviews", "Admin", "Review moderation queue (reported reviews first when filtered)", "review:moderate", { query: adminReviewsQuerySchema }),
  e("post", "/admin/reviews/{id}/hide", "Admin", "Hide a review from the public, with a reason", "review:moderate", { body: hideReviewSchema }),
  e("post", "/admin/reviews/{id}/publish", "Admin", "Restore a hidden review, or dismiss a doctor's report", "review:moderate"),

  // Visit summaries and prescriptions
  e("get", "/appointments/{id}/prescription", "Prescriptions", "The visit summary. The doctor sees drafts and private notes; the patient sees it only once issued", SESSION),
  e("put", "/appointments/{id}/prescription", "Prescriptions", "Doctor saves the visit summary (a draft, or a correction within 24 hours of issuing)", "appointment:manage:assigned", { body: prescriptionSchema }),
  e("post", "/appointments/{id}/prescription/issue", "Prescriptions", "Doctor issues the summary to the patient (idempotent)", "appointment:manage:assigned"),
  e("get", "/prescriptions", "Prescriptions", "The patient's issued visit summaries", "medical_record:read:own", { query: prescriptionsQuerySchema }),

  // Notifications
  e("get", "/notifications", "Notifications", "The caller's in-app inbox (meta.unread is the unread total)", SESSION, { query: inboxQuerySchema }),
  e("get", "/notifications/unread-count", "Notifications", "Number of unread inbox messages", SESSION),
  e("post", "/notifications/read-all", "Notifications", "Mark every inbox message read", SESSION),
  e("post", "/notifications/{id}/read", "Notifications", "Mark one inbox message read", SESSION),
  e("get", "/notifications/preferences", "Notifications", "Email, SMS and reminder preferences (the inbox always receives everything)", SESSION),
  e("put", "/notifications/preferences", "Notifications", "Change email, SMS and reminder preferences", SESSION, { body: preferencesSchema }),

  // Support
  e("post", "/support/complaints", "Support", "File a support request (max 5 open)", "complaint:create:own", { body: createComplaintSchema, status: 201 }),
  e("get", "/support/complaints", "Support", "The caller's own support requests", "complaint:create:own", { query: supportMineQuerySchema }),
  e("get", "/support/complaints/{id}", "Support", "A support request with the replies meant for the person who filed it", "complaint:create:own"),
  e("post", "/support/complaints/{id}/messages", "Support", "Add to a support request (reopens a resolved one)", "complaint:create:own", { body: replySchema, status: 201 }),
  e("get", "/admin/complaints", "Admin", "Support queue", "complaint:handle", { query: staffQuerySchema }),
  e("get", "/admin/complaints/{id}", "Admin", "A support request with internal notes (audited)", "complaint:handle"),
  e("post", "/admin/complaints/{id}/messages", "Admin", "Reply to the person, or add an internal note", "complaint:handle", { body: staffReplySchema, status: 201 }),
  e("patch", "/admin/complaints/{id}", "Admin", "Change status or assign to yourself", "complaint:handle", { body: staffUpdateSchema }),

  // Account administration
  e("get", "/admin/users", "Admin", "Search accounts by name, email or phone", "user:read:any", { query: adminUsersQuerySchema }),
  e("get", "/admin/users/{id}", "Admin", "Account detail: role, state, organizations and appointment counts (audited; no health information)", "user:read:any"),
  e("post", "/admin/users/{id}/suspend", "Admin", "Suspend an account: sessions end at once, a doctor leaves search. Existing appointments are not cancelled", "user:manage:any", { body: suspendUserSchema }),
  e("post", "/admin/users/{id}/reinstate", "Admin", "Reinstate a suspended account", "user:manage:any"),

  // Meta
  e("get", "/meta", "Meta", "Deployment info: whether this is a public demo, and if so its shared sample accounts", "public"),
  e("get", "/openapi.json", "Meta", "This document", "public"),
];

const ErrorResponse = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
  meta: z.object({ requestId: z.string() }),
}).openapi("ErrorResponse");

const SuccessEnvelope = z.object({
  data: z.unknown(),
  meta: z.object({ requestId: z.string(), page: z.object({ page: z.number(), pageSize: z.number(), total: z.number(), totalPages: z.number() }).optional() }),
}).openapi("SuccessEnvelope");

const paramNames = (path: string) => [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();
  registry.registerComponent("securitySchemes", "bearerAuth", { type: "http", scheme: "bearer", bearerFormat: "JWT" });
  registry.registerComponent("securitySchemes", "cookieAuth", { type: "apiKey", in: "cookie", name: "dc_access" });

  for (const ep of ENDPOINTS) {
    const params = paramNames(ep.path);
    const request: Parameters<OpenAPIRegistry["registerPath"]>[0]["request"] = {
      ...(params.length && { params: z.object(Object.fromEntries(params.map((p) => [p, z.uuid()]))) }),
      ...(ep.query && { query: ep.query as never }),
      ...(ep.body && { body: { required: true, content: { "application/json": { schema: ep.body as never } } } }),
      ...(ep.idempotent && { headers: z.object({ "Idempotency-Key": z.string().min(8).max(100).openapi({ description: "Client-generated unique key (a UUID is ideal). A retry with the same key and body returns the original result; the same key with a different body is rejected with 422." }) }) as never }),
    };
    const isPublic = ep.access === "public";
    registry.registerPath({
      method: ep.method,
      path: ep.path,
      tags: [ep.tag],
      summary: ep.summary,
      description: isPublic ? undefined
        : ep.access === SESSION ? "Requires a signed-in session."
        : `Requires a signed-in session whose role holds the permission \`${ep.access}\`. Privileged roles must also have completed MFA.`,
      security: isPublic ? [] : [{ bearerAuth: [] }, { cookieAuth: [] }],
      request,
      responses: {
        [ep.status ?? 200]: { description: "Success", content: { "application/json": { schema: SuccessEnvelope } } },
        ...(ep.body || ep.query ? { 400: { description: "Validation error", content: { "application/json": { schema: ErrorResponse } } } } : {}),
        ...(isPublic ? {} : { 401: { description: "Not authenticated", content: { "application/json": { schema: ErrorResponse } } }, 403: { description: "Forbidden / MFA required / CSRF", content: { "application/json": { schema: ErrorResponse } } } }),
        ...(params.length ? { 404: { description: "Not found (also returned for resources of other tenants)", content: { "application/json": { schema: ErrorResponse } } } } : {}),
        429: { description: "Rate limited", content: { "application/json": { schema: ErrorResponse } } },
      },
    });
  }

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: {
      title: "DoctorConnect API",
      version: "0.5.0",
      description:
        "Request bodies and query strings are generated from the same Zod schemas the server validates with. " +
        "Responses are documented as the standard envelope `{ data, meta }`; per-endpoint response schemas are not yet specified. " +
        "Health probes `/healthz` and `/readyz` live at the server root and are not part of this versioned API.",
    },
    servers: [{ url: "/api/v1" }],
  });
}
