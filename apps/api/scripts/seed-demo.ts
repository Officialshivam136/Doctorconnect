// Creates the public demo's sample world in the database DATABASE_URL points at (once; does nothing if it already exists).
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { loadConfig } from "../src/platform/config.js";
import { createLogger } from "../src/platform/logger.js";
import { ensureDemoData } from "../src/demo/seed-demo.js";

const cfg = loadConfig();
const prisma = new PrismaClient();
try {
  console.log((await ensureDemoData(prisma, cfg, createLogger("info"))) ? "Sample data created." : "Sample data already present.");
} finally {
  await prisma.$disconnect();
}
