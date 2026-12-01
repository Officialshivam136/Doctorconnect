// Starts the end-to-end API harness and stops the WHOLE process tree again, on Windows and on Linux/macOS.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

export function startApi({ root, port, webOrigin, extraEnv = {} }) {
  const posix = process.platform !== "win32";
  const child = spawn("pnpm", ["--filter", "@doctorconnect/api", "exec", "tsx", "scripts/e2e-server.ts"], {
    cwd: root, shell: true, detached: posix, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, E2E_API_PORT: String(port), E2E_WEB_ORIGIN: webOrigin, ...extraEnv },
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (posix) { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } }
    else spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { shell: true, stdio: "ignore" });
  };
  process.on("exit", stop);
  process.on("SIGINT", () => { stop(); process.exit(130); });
  const ready = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 180_000);
    child.stdout.on("data", (b) => { if (String(b).includes("E2E API ready")) { clearTimeout(timer); resolve(true); } });
    child.on("exit", () => resolve(false));
  });
  return { stop, ready };
}
export const repoRoot = (here) => join(here, "..", "..", "..");
