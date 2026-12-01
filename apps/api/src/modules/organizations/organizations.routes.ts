import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { uuidParams } from "../../platform/params.js";
import { enforceMfa, requirePermission } from "../../platform/auth.middleware.js";
import type { OrganizationsController as C } from "./organizations.controller.js";

export function organizationsRoutes(c: C, authenticate: RequestHandler, limiter: RequestHandler): Router {
  const r = uuidParams(Router(), ["orgId", "clinicId", "doctorId", "userId", "inviteId"]);

  // Public: receptionist onboarding with an emailed token. Rate-limited; token possession is the credential.
  r.post("/invites/accept-new", limiter, asyncH(c.acceptInviteNew));

  r.use(authenticate, enforceMfa);
  // Declared before /:orgId so "invites" is not parsed as an organization id.
  r.post("/invites/accept", asyncH(c.acceptInvite));

  // Any signed-in org member may read; each handler/service enforces the member role needed.
  r.post("/", requirePermission("org:manage"), asyncH(c.create));
  r.get("/mine", asyncH(c.mine));
  r.get("/:orgId", asyncH(c.get));
  r.patch("/:orgId", requirePermission("org:manage"), asyncH(c.rename));
  r.post("/:orgId/submit", requirePermission("org:manage"), asyncH(c.submit));

  r.get("/:orgId/clinics", asyncH(c.listClinics));
  r.post("/:orgId/clinics", requirePermission("org:manage"), asyncH(c.createClinic));
  r.patch("/:orgId/clinics/:clinicId", requirePermission("org:manage"), asyncH(c.updateClinic));
  r.delete("/:orgId/clinics/:clinicId", requirePermission("org:manage"), asyncH(c.removeClinic));
  r.delete("/:orgId/clinics/:clinicId/doctors/:doctorId", requirePermission("org:manage"), asyncH(c.detachDoctor));

  r.get("/:orgId/doctors", asyncH(c.doctors));
  r.get("/:orgId/members", requirePermission("org:staff:manage"), asyncH(c.members));
  r.delete("/:orgId/members/:userId", requirePermission("org:staff:manage"), asyncH(c.removeMember));
  r.post("/:orgId/invites", requirePermission("org:staff:manage"), asyncH(c.invite));
  r.get("/:orgId/invites", requirePermission("org:staff:manage"), asyncH(c.invites));
  r.delete("/:orgId/invites/:inviteId", requirePermission("org:staff:manage"), asyncH(c.revokeInvite));
  return r;
}
