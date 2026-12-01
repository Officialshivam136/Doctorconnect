import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import type { AvailabilityService } from "./availability.service.js";
import { rulePatchSchema, ruleInputSchema, slotsQuerySchema } from "./availability.validators.js";

const actor = (req: Request) => ({ userId: req.auth!.userId });
const doctorId = (req: Request) => String(req.params.doctorId);

export class AvailabilityController {
  constructor(private svc: AvailabilityService) {}

  slots = async (req: Request, res: Response) => ok(req, res, await this.svc.openSlots(doctorId(req), parse(slotsQuerySchema, req.query)));

  rules = async (req: Request, res: Response) => ok(req, res, await this.svc.listRules(actor(req), doctorId(req)));
  createRule = async (req: Request, res: Response) => ok(req, res, await this.svc.createRule(actor(req), doctorId(req), parse(ruleInputSchema, req.body)), {}, 201);
  updateRule = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.updateRule(actor(req), doctorId(req), String(req.params.ruleId), parse(rulePatchSchema, req.body)));
  deleteRule = async (req: Request, res: Response) => {
    await this.svc.deleteRule(actor(req), doctorId(req), String(req.params.ruleId));
    ok(req, res, { deleted: true });
  };

  leave = async (req: Request, res: Response) => ok(req, res, await this.svc.listLeave(actor(req), doctorId(req)));
  deleteLeave = async (req: Request, res: Response) => {
    await this.svc.deleteLeave(actor(req), doctorId(req), String(req.params.exceptionId));
    ok(req, res, { deleted: true });
  };
}
