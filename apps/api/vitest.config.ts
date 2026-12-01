import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    fileParallelism: false, // suites share one real Postgres
    testTimeout: 120_000, // the shared test database accumulates queued work from earlier files, which slows the job-driven money tests late in a full run
    hookTimeout: 120_000,
  },
});
