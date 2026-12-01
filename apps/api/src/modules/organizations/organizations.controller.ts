import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import { clinicInputSchema, clinicPatchSchema } from "../clinics/clinics.validators.js";
import type { OrganizationsService } from "./organizations.service.js";
import * as v from "./organizations.validators.js";

const uid = (req: Request) => req.auth!.userId;
const org = (req: Request) => String(req.params.orgId);

export class OrganizationsController {
  constructor(private svc: OrganizationsService) {}

  create = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.create({ id: uid(req), role: req.auth!.role }, parse(v.createOrgSchema, req.body).name), {}, 201);
  mine = async (req: Request, res: Response) => ok(req, res, await this.svc.mine(uid(req)));
  get = async (req: Request, res: Response) => ok(req, res, await this.svc.get(uid(req), org(req)));
  rename = async (req: Request, res: Response) => ok(req, res, await this.svc.rename(uid(req), org(req), parse(v.patchOrgSchema, req.body).name));
  submit = async (req: Request, res: Response) => ok(req, res, await this.svc.submit(uid(req), org(req)));

  listClinics = async (req: Request, res: Response) => ok(req, res, await this.svc.listClinics(uid(req), org(req)));
  createClinic = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.createClinic(uid(req), org(req), parse(clinicInputSchema, req.body)), {}, 201);
  updateClinic = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.updateClinic(uid(req), org(req), String(req.params.clinicId), parse(clinicPatchSchema, req.body)));
  removeClinic = async (req: Request, res: Response) => {
    await this.svc.removeClinic(uid(req), org(req), String(req.params.clinicId));
    ok(req, res, { deleted: true });
  };

  doctors = async (req: Request, res: Response) => ok(req, res, await this.svc.listDoctors(uid(req), org(req)));
  detachDoctor = async (req: Request, res: Response) => {
    await this.svc.detachDoctor(uid(req), org(req), String(req.params.clinicId), String(req.params.doctorId));
    ok(req, res, { detached: true });
  };

  members = async (req: Request, res: Response) => ok(req, res, await this.svc.listMembers(uid(req), org(req)));
  removeMember = async (req: Request, res: Response) => {
    await this.svc.removeMember(uid(req), org(req), String(req.params.userId));
    ok(req, res, { removed: true });
  };

  invite = async (req: Request, res: Response) => ok(req, res, await this.svc.invite(uid(req), org(req), parse(v.createInviteSchema, req.body)), {}, 201);
  invites = async (req: Request, res: Response) => ok(req, res, await this.svc.listInvites(uid(req), org(req)));
  revokeInvite = async (req: Request, res: Response) => {
    await this.svc.revokeInvite(uid(req), org(req), String(req.params.inviteId));
    ok(req, res, { revoked: true });
  };
  acceptInvite = async (req: Request, res: Response) => ok(req, res, await this.svc.acceptInvite(uid(req), parse(v.acceptInviteSchema, req.body).token));
  acceptInviteNew = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.acceptInviteNewUser(parse(v.acceptNewInviteSchema, req.body)), {}, 201);
}
