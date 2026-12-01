/**
 * Local development database WITHOUT Docker: a persistent embedded PostgreSQL (UTF8, no PostGIS).
 * Prefer `docker compose -f infra/docker-compose.yml up -d` (PostGIS) when Docker is available.
 *
 *   pnpm --filter @doctorconnect/api dev:db
 *   DATABASE_URL=postgresql://dc:dc@localhost:54330/doctorconnect
 */
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";

const dir = join(process.cwd(), ".pgdata");
const port = 54330;
const url = `postgresql://dc:dc@localhost:${port}/doctorconnect`;

const fresh = !existsSync(join(dir, "PG_VERSION"));
const pg = new EmbeddedPostgres({
  databaseDir: dir, user: "dc", password: "dc", port, persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {},
});
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase("doctorconnect");
execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url }, stdio: "inherit" });
console.log(`\nDev database ready: ${url}\nPress Ctrl+C to stop.`);

const stop = async () => { await pg.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
