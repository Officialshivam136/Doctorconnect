import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import { badRequest } from "../../platform/errors.js";
import type { PaymentsService } from "./payments.service.js";
import { createOrderSchema, refundsQuerySchema, simulatePaymentSchema, verifyPaymentSchema } from "./payments.validators.js";

const uid = (req: Request) => req.auth!.userId;

export class PaymentsController {
  constructor(private svc: PaymentsService) {}

  createOrder = async (req: Request, res: Response) => ok(req, res, await this.svc.createOrder(uid(req), parse(createOrderSchema, req.body).appointmentId), {}, 201);
  verify = async (req: Request, res: Response) => ok(req, res, await this.svc.verifyCheckout(uid(req), parse(verifyPaymentSchema, req.body)));
  status = async (req: Request, res: Response) => ok(req, res, await this.svc.statusFor(uid(req), String(req.params.appointmentId)));

  simulate = async (req: Request, res: Response) => ok(req, res, await this.svc.simulateTestPayment(uid(req), parse(simulatePaymentSchema, req.body).orderId));
  earnings = async (req: Request, res: Response) => ok(req, res, await this.svc.earningsFor(uid(req)));

  /** Razorpay webhook. The body arrives RAW (express.raw) because the signature covers the exact bytes. */
  webhook = async (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest("Expected a raw JSON body");
    const r = await this.svc.handleWebhook(req.body, req.header("x-razorpay-signature"), req.header("x-razorpay-event-id"));
    res.status(200).json({ received: true, duplicate: r.duplicate });
  };

  listRefunds = async (req: Request, res: Response) => {
    const q = parse(refundsQuerySchema, req.query);
    const { rows, total } = await this.svc.listRefunds(q);
    ok(req, res, rows, { page: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) } });
  };
  retryRefund = async (req: Request, res: Response) => ok(req, res, await this.svc.retryRefund(uid(req), String(req.params.id)));
}
