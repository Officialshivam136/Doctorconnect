import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { ENDPOINTS, buildOpenApiDocument } from "../src/openapi/spec.js";

const h = makeHarness();
afterAll(() => h.close());

type Layer = { route?: { path: string; methods: Record<string, boolean> }; name?: string; regexp?: RegExp; handle?: { stack?: Layer[] } };

/** Express 4 stores mount paths only as regexps; recover "/api/v1" etc. from them. */
function mountPath(re: RegExp) {
  return re.source.replace("^\\/?(?=\\/|$)", "").replace(/^\^/, "").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/");
}
const norm = (p: string) => p.replace(/\/:(\w+)\([^)]*\)/g, "/{$1}").replace(/\/:(\w+)/g, "/{$1}");

function walk(stack: Layer[], prefix: string, out: string[]) {
  for (const l of stack) {
    if (l.route) {
      for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${norm(prefix + (l.route.path === "/" ? "" : l.route.path))}`);
    } else if (l.name === "router" && l.handle?.stack) {
      walk(l.handle.stack, prefix + mountPath(l.regexp!), out);
    }
  }
}

function mountedRoutes() {
  const out: string[] = [];
  walk(((h.app as any)._router.stack ?? (h.app as any).router.stack) as Layer[], "", out);
  return out.filter((r) => r.includes(" /api/v1/")).map((r) => r.replace(" /api/v1", " ")).map((r) => r.replace(/ \/\//, " /")).sort();
}
const documented = () => ENDPOINTS.map((e) => `${e.method.toUpperCase()} ${e.path}`).sort();

describe("OpenAPI document", () => {
  it("the route walker really finds the application's routes (guards the guard)", () => {
    const routes = mountedRoutes();
    expect(routes.length).toBeGreaterThan(55);
    expect(routes).toContain("POST /auth/login");
    expect(routes).toContain("GET /doctors/{id}");
    expect(routes).toContain("DELETE /organizations/{orgId}/clinics/{clinicId}/doctors/{doctorId}");
  });

  it("every mounted route is documented, and every documented route is mounted", () => {
    const real = mountedRoutes();
    const docs = documented();
    expect(real.filter((r) => !docs.includes(r)), "routes missing from OpenAPI").toEqual([]);
    expect(docs.filter((d) => !real.includes(d)), "documented routes that do not exist").toEqual([]);
    expect(new Set(docs).size).toBe(docs.length); // no duplicates
  });

  it("is served at /api/v1/openapi.json and is a valid-looking OpenAPI 3.1 document", async () => {
    const r = await h.api().get("/api/v1/openapi.json");
    expect(r.status).toBe(200);
    expect(r.body.openapi).toBe("3.1.0");
    expect(r.body.servers).toEqual([{ url: "/api/v1" }]);
    expect(Object.keys(r.body.paths).length).toBeGreaterThan(40);
    for (const [path, ops] of Object.entries<any>(r.body.paths)) {
      for (const [method, op] of Object.entries<any>(ops)) {
        expect(op.summary, `${method} ${path}`).toBeTruthy();
        expect(op.tags?.length, `${method} ${path}`).toBeGreaterThan(0);
        expect(op.responses, `${method} ${path}`).toBeTruthy();
      }
    }
  });

  it("request schemas come from the real validators", () => {
    const doc: any = buildOpenApiDocument();
    const login = doc.paths["/auth/login"].post.requestBody.content["application/json"].schema;
    expect(login.required).toEqual(expect.arrayContaining(["email", "password"]));
    const search = doc.paths["/doctors"].get.parameters.map((p: any) => p.name);
    expect(search).toEqual(expect.arrayContaining(["q", "city", "lat", "lng", "radiusKm", "date", "minFee", "maxFee", "sort", "page", "pageSize"]));
    const review = doc.paths["/admin/doctors/{id}/review"].post.requestBody.content["application/json"].schema;
    expect(JSON.stringify(review)).toContain("suspend");
    expect(doc.paths["/doctors/{id}"].get.parameters[0]).toMatchObject({ name: "id", in: "path", required: true });
  });

  it("marks public endpoints as unauthenticated and everything else as requiring a session", () => {
    const doc: any = buildOpenApiDocument();
    expect(doc.paths["/doctors"].get.security).toEqual([]);
    expect(doc.paths["/auth/login"].post.security).toEqual([]);
    for (const p of ["/users/me", "/admin/audit-logs", "/doctors/me", "/organizations/mine"]) {
      const op = Object.values<any>(doc.paths[p])[0];
      expect(op.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
    }
    expect(doc.paths["/admin/audit-logs"].get.description).toContain("audit:read");
  });

  it("documents the error envelope and never exposes example secrets", () => {
    const text = JSON.stringify(buildOpenApiDocument());
    expect(text).toContain("ErrorResponse");
    expect(text).not.toMatch(/Bearer [A-Za-z0-9._-]{20,}/);
  });
});
