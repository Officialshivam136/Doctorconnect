import type { Request, Response } from "express";
import { ok } from "../../platform/http.js";
import type { ConsultationsService } from "./consultations.service.js";

const uid = (req: Request) => req.auth!.userId;
const id = (req: Request) => String(req.params.id);

export class ConsultationsController {
  constructor(private svc: ConsultationsService) {}
  status = async (req: Request, res: Response) => ok(req, res, await this.svc.status(uid(req), id(req)));
  join = async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store"); // the response carries a personal token
    ok(req, res, await this.svc.join(uid(req), id(req)));
  };
  end = async (req: Request, res: Response) => ok(req, res, await this.svc.end(uid(req), id(req)));
}
