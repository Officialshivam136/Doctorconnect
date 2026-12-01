// Builds the web app against the end-to-end API address, then runs the Playwright suite (which starts both servers).
import { spawnSync } from "node:child_process";
const env = { ...process.env, API_ORIGIN: "http://localhost:4010", NEXT_DIST_DIR: ".next-e2e", NEXT_TELEMETRY_DISABLED: "1" };
const run = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: "inherit", env, shell: true }); if (r.status !== 0) process.exit(r.status ?? 1); };
run("npx", ["next", "build"]);
run("npx", ["playwright", "test", ...process.argv.slice(2)]);
