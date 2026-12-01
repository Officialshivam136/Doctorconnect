import type { Request, Response } from "express";
import { ok, parse } from "../../platform/http.js";
import type { SearchService } from "./search.service.js";
import { localitiesQuerySchema, searchQuerySchema } from "./search.validators.js";

export class SearchController {
  constructor(private svc: SearchService) {}

  search = async (req: Request, res: Response) => {
    const q = parse(searchQuerySchema, req.query);
    const { hits, total } = await this.svc.searchDoctors(q);
    ok(req, res, hits, { page: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) } });
  };
  doctor = async (req: Request, res: Response) => ok(req, res, await this.svc.doctorProfile(String(req.params.id)));
  clinic = async (req: Request, res: Response) => ok(req, res, await this.svc.clinicProfile(String(req.params.id)));
  cities = async (req: Request, res: Response) => ok(req, res, await this.svc.cities());
  localities = async (req: Request, res: Response) => ok(req, res, await this.svc.localities(parse(localitiesQuerySchema, req.query).city));
}
