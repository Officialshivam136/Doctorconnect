import { startTestDb } from "./pg.js";

let stop: (() => Promise<void>) | undefined;
export async function setup() {
  if (process.env.TEST_DATABASE_URL) {
    // Use an externally provided Postgres (CI service container / Docker) instead of embedded.
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    return;
  }
  const db = await startTestDb();
  process.env.DATABASE_URL = db.url;
  stop = db.stop;
}
export async function teardown() {
  await stop?.();
}
