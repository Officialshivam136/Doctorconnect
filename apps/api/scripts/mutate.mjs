// Mutation check helper: applies one source mutation, runs the named test files, restores the source, reports.
// Usage: node scripts/mutate.mjs <file> <search> <replace> <test files...>
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const [file, search, replace, ...tests] = process.argv.slice(2);
const src = readFileSync(file, "utf8");
if (!src.includes(search)) { console.log("MUTATION NOT APPLICABLE: search text not found"); process.exit(2); }
copyFileSync(file, `${file}.orig`);
try {
  writeFileSync(file, src.replace(search, replace));
  const r = spawnSync("npx", ["vitest", "run", ...tests], { encoding: "utf8", shell: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const failed = [...out.matchAll(/^\s*×\s+(.+?)\s+\d+ms$/gm)].map((m) => m[1]);
  const summary = out.split("\n").filter((l) => /Tests\s/.test(l)).join(" ").trim();
  console.log(JSON.stringify({ killed: r.status !== 0, summary, failed: failed.slice(0, 8) }, null, 1));
} finally {
  copyFileSync(`${file}.orig`, file);
  writeFileSync(`${file}.orig`, "");
}
