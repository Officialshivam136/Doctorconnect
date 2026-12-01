import { defineConfig, devices } from "@playwright/test";

const API = "http://localhost:4010";
const WEB = "http://localhost:3010";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: WEB, trace: "retain-on-failure", screenshot: "only-on-failure", ...devices["Desktop Chrome"] },
  webServer: [
    { command: "pnpm --filter @doctorconnect/api exec tsx scripts/e2e-server.ts", url: `${API}/healthz`, timeout: 180_000, reuseExistingServer: false, env: { E2E_API_PORT: "4010", E2E_WEB_ORIGIN: WEB } },
    { command: "npx next start -p 3010", url: WEB, timeout: 120_000, reuseExistingServer: false, env: { API_ORIGIN: API, NEXT_DIST_DIR: ".next-e2e", NEXT_TELEMETRY_DISABLED: "1" } },
  ],
});
