// Runs the mobile contract tests against the REAL API: starts the end-to-end API harness (real Postgres, real jobs,
// capturing SMS/payment providers), waits for it, runs the Dart tests that talk to it, and always stops it again.
//   node tool/contract.mjs [flutter test args]
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoRoot, startApi } from "./proc.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.CONTRACT_PORT ?? "4020";
const api = startApi({ root: repoRoot(here), port: PORT, webOrigin: "http://localhost:3010", extraEnv: { ONLINE_CONSULTS_ENABLED: "false" } });
if (!(await api.ready)) { api.stop(); console.error("The API harness did not start."); process.exit(1); }
const r = spawnSync("flutter", ["test", "test/contract", `--dart-define=CONTRACT_API=http://localhost:${PORT}`, ...process.argv.slice(2)], { cwd: join(here, ".."), stdio: "inherit", shell: true });
api.stop();
process.exit(r.status ?? 1);
