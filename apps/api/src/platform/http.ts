import type { Request, Response, NextFunction, RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { ZodError, type ZodType } from "zod";
import { AppError } from "./errors.js";
import type { Logger } from "./logger.js";

export function requestId(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header("x-request-id");
    const id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    (req as any).id = id;
    res.setHeader("X-Request-Id", id);
    next();
  };
}

export const reqId = (req: Request): string => (req as any).id;

export function ok<T>(req: Request, res: Response, data: T, extra: Record<string, unknown> = {}, status = 200) {
  res.status(status).json({ data, meta: { requestId: reqId(req), ...extra } });
}

export const asyncH =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw r.error;
  return r.data;
}

export const pageQuery = (q: any) => {
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
};

export function notFoundHandler(): RequestHandler {
  return (req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" }, meta: { requestId: reqId(req) } });
  };
}

/** Called only for unexpected (5xx) errors: the hook for error monitoring. Must never throw. */
export type ErrorReporter = (err: unknown, ctx: { requestId: string }) => void;

export function errorHandler(logger: Logger, report?: ErrorReporter) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const meta = { requestId: reqId(req) };
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        meta,
      });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details }, meta });
    }
    const t = (err as any)?.type as string | undefined;
    if (t === "entity.parse.failed") return res.status(400).json({ error: { code: "BAD_REQUEST", message: "Malformed JSON body" }, meta });
    if (t === "entity.too.large") return res.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "The request is too large" }, meta });
    if (t === "charset.unsupported" || t === "encoding.unsupported") return res.status(415).json({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Unsupported content encoding" }, meta });
    const st = Number((err as any)?.status ?? (err as any)?.statusCode);
    if (st >= 400 && st < 500) return res.status(st).json({ error: { code: "BAD_REQUEST", message: "Invalid request" }, meta }); // a client error raised by a library: never a 500
    logger.error({ err, requestId: meta.requestId }, "unhandled error");
    try { report?.(err, { requestId: meta.requestId }); } catch { /* monitoring must never break the response */ }
    return res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" }, meta });
  };
}
