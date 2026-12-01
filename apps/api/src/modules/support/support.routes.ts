import { Router, type Request, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { SupportService } from "./support.service.js";
import { createComplaintSchema, mineQuerySchema, replySchema, staffQuerySchema, staffReplySchema, staffUpdateSchema } from "./support.validators.js";

const actor = (req: Request) => ({ id: req.auth!.userId, role: req.auth!.role });
const id = (req: { params: Record<string, unknown> }) => String(req.params.id);
const paging = (q: { page?: number; pageSize?: number }) => { const page = q.page ?? 1, pageSize = q.pageSize ?? 20; return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize }; };
const pageMeta = (p: { page: number; pageSize: number }, total: number) => ({ page: { page: p.page, pageSize: p.pageSize, total, totalPages: Math.max(1, Math.ceil(total / p.pageSize)) } });

/** The person's own support requests. Mounted at /support. */
export function supportRoutes(svc: SupportService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const can = requirePermission("complaint:create:own");
  r.post("/complaints", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.create(actor(req), parse(createComplaintSchema, req.body)), {}, 201)));
  r.get("/complaints", authenticate, can, asyncH(async (req, res) => {
    const p = paging(parse(mineQuerySchema, req.query));
    const out = await svc.listMine(req.auth!.userId, p);
    ok(req, res, out.rows, pageMeta(p, out.total));
  }));
  r.get("/complaints/:id", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.getMine(req.auth!.userId, id(req)))));
  r.post("/complaints/:id/messages", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.reply(actor(req), id(req), parse(replySchema, req.body).body), {}, 201)));
  return r;
}

/** The support queue. Mounted at /admin. */
export function supportStaffRoutes(svc: SupportService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const can = requirePermission("complaint:handle");
  r.get("/complaints", authenticate, can, asyncH(async (req, res) => {
    const q = parse(staffQuerySchema, req.query);
    const p = paging(q);
    const out = await svc.staffList(actor(req), { status: q.status, assigned: q.assigned, ticket: q.ticket, skip: p.skip, take: p.take });
    ok(req, res, out.rows, pageMeta(p, out.total));
  }));
  r.get("/complaints/:id", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.staffGet(actor(req), id(req)))));
  r.post("/complaints/:id/messages", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.staffReply(actor(req), id(req), parse(staffReplySchema, req.body)), {}, 201)));
  r.patch("/complaints/:id", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.staffUpdate(actor(req), id(req), parse(staffUpdateSchema, req.body)))));
  return r;
}
