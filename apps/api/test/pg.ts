import EmbeddedPostgres from "embedded-postgres";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { createServer } from "node:net";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); });
  });
}

/** Starts a throwaway PostgreSQL on a free port (fixed ports collided with a previous run still shutting down). */
export async function startTestDb(port?: number) {
  port ??= await freePort();
  const dir = mkdtempSync(join(tmpdir(), "dc-pg-"));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: "dc", password: "dc", port, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("dc_test");
  const url = `postgresql://dc:dc@localhost:${port}/dc_test`;
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
  return {
    url,
    stop: async () => { await pg.stop(); rmSync(dir, { recursive: true, force: true }); },
  };
}
