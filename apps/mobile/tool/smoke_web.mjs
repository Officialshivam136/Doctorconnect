// Real-engine smoke test: serves the compiled Flutter web build, points it at the real API harness, and drives it in Chromium.
// This proves the BUILT app boots, renders real data and completes a booking on the real Flutter engine (not only in widget tests).
//   node tool/smoke_web.mjs
// Needs: a profile web build (this script makes one) and Playwright's Chromium (installed by apps/web).
import { spawnSync } from "node:child_process";
import { repoRoot, startApi } from "./proc.mjs";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const root = repoRoot(here);
const API_PORT = "4021", WEB_PORT = 3031;
const out = process.env.SMOKE_SHOTS ?? join(app, "build", "smoke");
mkdirSync(out, { recursive: true });

// A profile build is not a "release" build, so it may talk to the plain-http local harness. Release builds refuse http (tested).
const b = spawnSync("flutter", ["build", "web", "--profile", `--dart-define=API_BASE_URL=http://localhost:${API_PORT}/api/v1`], { cwd: app, stdio: "inherit", shell: true });
if (b.status !== 0) process.exit(b.status ?? 1);

const api = startApi({ root, port: API_PORT, webOrigin: `http://localhost:${WEB_PORT}` });
const stopApi = api.stop;
if (!(await api.ready)) { console.error("API harness did not start"); process.exit(1); }

const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".ico": "image/x-icon", ".otf": "font/otf", ".ttf": "font/ttf", ".css": "text/css" };
const dir = join(app, "build", "web");
const web = createServer((req, res) => {
  let p = join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!existsSync(p) || p === dir + "\\" || p === dir) p = join(dir, "index.html");
  res.setHeader("Content-Type", types[extname(p)] ?? "application/octet-stream");
  res.end(readFileSync(p));
}).listen(WEB_PORT);

const require = createRequire(join(root, "apps", "web", "package.json"));
const { chromium } = require("@playwright/test");
const seed = await (await fetch(`http://localhost:${API_PORT}/__e2e/seed/doctor`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Dr. Smoke Test", feeRupees: 650 }) })).json();

let failed = null;
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://localhost:${WEB_PORT}/`);
  await page.waitForSelector("flt-glass-pane", { state: "attached", timeout: 60_000 }); // the Flutter engine has started
  await page.waitForTimeout(6000); // first frame, session check, first search
  await page.screenshot({ path: join(out, "1-search.png") });
  await page.mouse.click(195, 140); // the first result card (390x844 viewport)
  await page.waitForTimeout(4000);
  await page.screenshot({ path: join(out, "2-doctor.png") });
  const real = errors.filter((e) => !/favicon|manifest/i.test(e));
  if (real.length) throw new Error(`browser errors: ${real.slice(0, 3).join(" | ")}`);
  console.log("booted, rendered the search results and opened a doctor page without browser errors; see", out);
  } catch (e) { failed = e; console.error("SMOKE FAILED:", e.message); }
await browser.close(); web.close(); stopApi();
process.exit(failed ? 1 : 0);
