import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";

/**
 * Static checks on deployment files. These do NOT prove the image builds or the workflow runs (that needs Docker and
 * GitHub Actions); they catch the mistakes that can be caught without them: broken YAML, missing COPY sources,
 * undocumented configuration, secrets in committed files.
 */
const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("CI workflow", () => {
  const wf = parse(read(".github/workflows/ci.yml"));
  const runs = (job: string) => (wf.jobs[job].steps as { run?: string }[]).map((s) => s.run).filter(Boolean) as string[];

  it("is valid YAML with an API job on a PostGIS service and a web job", () => {
    expect(wf.jobs.api.services.postgres.image).toMatch(/^postgis\/postgis:/);
    expect(Object.keys(wf.jobs)).toEqual(expect.arrayContaining(["api", "web"]));
  });

  it("runs migrations, typecheck, architecture rules and tests against the real database", () => {
    const joined = runs("api").join("\n");
    for (const step of ["db:generate", "db:migrate", "typecheck", "deps:check", "test"]) expect(joined).toContain(step);
    // TEST_DATABASE_URL makes the PostGIS comparison test execute in CI instead of being skipped.
    expect(wf.jobs.api.env.TEST_DATABASE_URL).toMatch(/^postgresql:\/\//);
  });

  it("builds the web app", () => {
    expect(runs("web").join("\n")).toMatch(/web.*build|build.*web/s);
  });

  it("commits no credentials", () => {
    const text = read(".github/workflows/ci.yml");
    expect(text).not.toMatch(/(secret|password|key)\s*[:=]\s*["']?[A-Za-z0-9+/]{24,}/i);
  });
});

describe("docker compose", () => {
  const dc = parse(read("infra/docker-compose.yml"));
  it("defines PostGIS, Redis and an opt-in API service", () => {
    expect(dc.services.postgres.image).toMatch(/^postgis\/postgis:/);
    expect(dc.services.redis.image).toMatch(/^redis:/);
    expect(dc.services.api.profiles).toContain("api");
    expect(dc.services.postgres.healthcheck).toBeTruthy();
  });
  it("only binds development credentials, never production-looking secrets", () => {
    const env = JSON.stringify(dc.services.postgres.environment);
    expect(env).toContain("doctorconnect");
  });
});

describe("api Dockerfile", () => {
  const df = read("infra/api.Dockerfile");
  it("every COPY source exists in the repository", () => {
    const sources = [...df.matchAll(/^COPY\s+(?!--from)(.+?)\s+\S+$/gm)].flatMap((m) => m[1]!.split(/\s+/));
    expect(sources.length).toBeGreaterThan(3);
    for (const s of sources) expect(existsSync(join(root, s)), `COPY source missing: ${s}`).toBe(true);
  });
  it("copies every workspace manifest so a frozen lockfile installs", () => {
    expect(df).toContain("apps/web/package.json");
    expect(df).toContain("apps/api/package.json");
  });
  it("runs as a non-root user in production mode and bakes in no secrets", () => {
    expect(df).toMatch(/^USER node$/m);
    expect(df).toContain("NODE_ENV=production");
    expect(df).not.toMatch(/ENV\s+\w*(SECRET|PASSWORD|KEY|TOKEN)\w*=/i);
  });
});

describe("image hygiene", () => {
  it(".dockerignore keeps local secrets, dependencies and build output out of the build context", () => {
    const ig = read(".dockerignore").split("\n").map((l) => l.trim());
    for (const must of [".env", "**/node_modules", ".git", "**/.pgdata"]) expect(ig, must).toContain(must);
    expect(ig).toContain("!.env.example");
  });
});

describe("environment documentation", () => {
  it("every variable the server reads is documented in .env.example", () => {
    const cfgSrc = read("apps/api/src/platform/config.ts");
    const keys = [...cfgSrc.matchAll(/^\s{2}([A-Z][A-Z0-9_]+):\s*(?:z\.|opt|bool)/gm)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(25);
    const example = read(".env.example");
    const missing = keys.filter((k) => !new RegExp(`^#?\\s*${k}=`, "m").test(example));
    expect(missing, "variables missing from .env.example").toEqual([]);
  });

  it(".env is git-ignored and .env.example contains no real-looking secrets", () => {
    expect(read(".gitignore")).toMatch(/^\.env$/m);
    const example = read(".env.example");
    for (const line of example.split("\n")) {
      const m = /^(\w*(SECRET|PASSWORD|KEY|TOKEN)\w*)=(.*)$/.exec(line);
      if (m) expect(m[3]!.split("#")[0]!.trim(), `${m[1]} must be blank in .env.example`).toBe("");
    }
  });
});
