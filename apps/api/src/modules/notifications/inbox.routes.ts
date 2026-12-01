import { Router, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { enforceMfa } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import { inboxQuerySchema, preferencesSchema, type InboxService } from "./inbox.service.js";

/** The caller's own inbox and delivery preferences. Every signed-in role has one; nobody can reach another person's. */
export function inboxRoutes(svc: InboxService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.use(authenticate, enforceMfa);
  const uid = (req: { auth?: { userId: string } }) => req.auth!.userId;

  r.get("/", asyncH(async (req, res) => {
    const q = parse(inboxQuerySchema, req.query);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const out = await svc.list(uid(req), { unreadOnly: q.unread === "true", skip: (page - 1) * pageSize, take: pageSize });
    ok(req, res, out.rows, { unread: out.unread, page: { page, pageSize, total: out.total, totalPages: Math.max(1, Math.ceil(out.total / pageSize)) } });
  }));
  r.get("/unread-count", asyncH(async (req, res) => ok(req, res, await svc.unreadCount(uid(req)))));
  r.post("/read-all", asyncH(async (req, res) => ok(req, res, await svc.markAllRead(uid(req)))));
  r.get("/preferences", asyncH(async (req, res) => ok(req, res, await svc.preferences(uid(req)))));
  r.put("/preferences", asyncH(async (req, res) => ok(req, res, await svc.setPreferences(uid(req), parse(preferencesSchema, req.body)))));
  r.post("/:id/read", asyncH(async (req, res) => ok(req, res, await svc.markRead(uid(req), String(req.params.id)))));
  return r;
}
