import type { Router } from "express";
import { notFound } from "./errors.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rejects malformed ids at the edge with a 404, before they can reach the database (a non-UUID in a uuid column
 * would otherwise surface as a 500). Call once per router with the names of its id parameters.
 */
export function uuidParams(router: Router, names: string[]) {
  for (const name of names) {
    router.param(name, (_req, _res, next, value) => (UUID.test(String(value)) ? next() : next(notFound())));
  }
  return router;
}
