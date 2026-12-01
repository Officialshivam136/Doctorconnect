import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import { clinicInputSchema } from "../clinics/clinics.validators.js";
import type { DoctorsService } from "./doctors.service.js";
import * as v from "./doctors.validators.js";

const uid = (req: Request) => req.auth!.userId;

export class DoctorsController {
  constructor(private svc: DoctorsService) {}

  specializations = async (req: Request, res: Response) => ok(req, res, await this.svc.listSpecializations());

  create = async (req: Request, res: Response) => ok(req, res, await this.svc.createProfile(uid(req), parse(v.createProfileSchema, req.body)), {}, 201);
  me = async (req: Request, res: Response) => ok(req, res, await this.svc.getMine(uid(req)));
  update = async (req: Request, res: Response) => ok(req, res, await this.svc.updateMine(uid(req), parse(v.patchProfileSchema, req.body)));
  submit = async (req: Request, res: Response) => ok(req, res, await this.svc.submit(uid(req)));

  uploadUrl = async (req: Request, res: Response) => {
    const b = parse(v.uploadUrlSchema, req.body);
    ok(req, res, await this.svc.requestUploadUrl(uid(req), b.filename, b.contentType), {}, 201);
  };
  addCredential = async (req: Request, res: Response) => ok(req, res, await this.svc.addCredential(uid(req), parse(v.credentialSchema, req.body)), {}, 201);
  credentials = async (req: Request, res: Response) => ok(req, res, await this.svc.listCredentials(uid(req)));
  rescanCredential = async (req: Request, res: Response) => ok(req, res, await this.svc.rescanCredential(uid(req), String(req.params.id)));
  deleteCredential = async (req: Request, res: Response) => {
    await this.svc.deleteCredential(uid(req), String(req.params.id));
    ok(req, res, { deleted: true });
  };

  createPractice = async (req: Request, res: Response) => ok(req, res, await this.svc.createPractice(uid(req), parse(clinicInputSchema, req.body)), {}, 201);
  clinics = async (req: Request, res: Response) => ok(req, res, await this.svc.myClinics(uid(req)));
}
