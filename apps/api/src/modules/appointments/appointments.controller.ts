import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import { badRequest } from "../../platform/errors.js";
import { exceptionInputSchema } from "../availability/availability.validators.js";
import type { AppointmentsService } from "./appointments.service.js";
import { bookSchema, proposeSchema, cancelSchema, idempotencyKeySchema, listQuerySchema, rejectSchema, rescheduleSchema } from "./appointments.validators.js";

const uid = (req: Request) => req.auth!.userId;
const id = (req: Request) => String(req.params.id);

function idempotencyKey(req: Request) {
  const raw = req.header("idempotency-key");
  if (!raw) throw badRequest("The Idempotency-Key header is required for this request");
  return parse(idempotencyKeySchema, raw);
}

export class AppointmentsController {
  constructor(private svc: AppointmentsService) {}

  book = async (req: Request, res: Response) => {
    const r = await this.svc.book(uid(req), parse(bookSchema, req.body), idempotencyKey(req));
    if (r.replayed) res.setHeader("Idempotent-Replayed", "true");
    ok(req, res, r.appointment, {}, r.replayed ? 200 : 201);
  };

  list = async (req: Request, res: Response) => {
    const q = parse(listQuerySchema, req.query);
    const { rows, total } = await this.svc.list({ id: uid(req), role: req.auth!.role }, q);
    ok(req, res, rows, { page: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) } });
  };
  get = async (req: Request, res: Response) => ok(req, res, await this.svc.get(uid(req), id(req)));

  cancel = async (req: Request, res: Response) => ok(req, res, await this.svc.cancel(uid(req), id(req), parse(cancelSchema, req.body ?? {}).reason));
  reschedule = async (req: Request, res: Response) => {
    const r = await this.svc.reschedule(uid(req), id(req), parse(rescheduleSchema, req.body), idempotencyKey(req));
    if (r.replayed) res.setHeader("Idempotent-Replayed", "true");
    ok(req, res, r.appointment);
  };
  proposeReschedule = async (req: Request, res: Response) => ok(req, res, await this.svc.proposeReschedule(uid(req), id(req), parse(proposeSchema, req.body)), {}, 201);
  acceptProposal = async (req: Request, res: Response) => ok(req, res, await this.svc.answerProposal(uid(req), id(req), true));
  declineProposal = async (req: Request, res: Response) => ok(req, res, await this.svc.answerProposal(uid(req), id(req), false));
  withdrawProposal = async (req: Request, res: Response) => ok(req, res, await this.svc.withdrawProposal(uid(req), id(req)));
  approve = async (req: Request, res: Response) => ok(req, res, await this.svc.approve(uid(req), id(req)));
  reject = async (req: Request, res: Response) => ok(req, res, await this.svc.reject(uid(req), id(req), parse(rejectSchema, req.body).reason));
  checkIn = async (req: Request, res: Response) => ok(req, res, await this.svc.checkIn(uid(req), id(req)));
  start = async (req: Request, res: Response) => ok(req, res, await this.svc.start(uid(req), id(req)));
  complete = async (req: Request, res: Response) => ok(req, res, await this.svc.complete(uid(req), id(req)));
  noShow = async (req: Request, res: Response) => ok(req, res, await this.svc.noShow(uid(req), id(req)));

  addLeave = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.addLeave(uid(req), String(req.params.doctorId), parse(exceptionInputSchema, req.body)), {}, 201);
}
