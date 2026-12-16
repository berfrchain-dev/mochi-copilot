// Runs every test file in its own process, with its own temporary JIMO_HOME, so no test can
// touch the owner's real brain, diary or outcomes. Usage: node tests/run.mjs [name...]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const SUITES = {
  unit: ["tests/unit.mjs"],
  flows: ["tests/flows.mjs"],
  memory: ["tests/memory.mjs"],
  eyes: ["tests/eyes-parsers.cjs"],
  golden: ["scripts/test-golden-rule.cjs"],
  brain: ["tests/brain-smoke.mjs"],
  trader: ["tests/trader-smoke.mjs"],
  evolution: ["tests/evolution-smoke.mjs"],
  collection: ["tests/collection.mjs"],
  security: ["tests/security.mjs"],
  shutdown: ["tests/shutdown.mjs"],
};
const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(SUITES);
let failed = 0;
for (const name of names) {
  const files = SUITES[name]; if (!files) { console.log(`?    ${name}: unknown suite`); failed++; continue; }
  for (const file of files) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-test-"));
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(here, "..", file)], { stdio: "inherit", env: { ...process.env, JIMO_HOME: home, JIMO_PORT: "8790", JIMO_TEST: "1" }, timeout: 180000 });
    const ok = r.status === 0;
    console.log(`${ok ? "PASS" : "FAIL"} ${file} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    if (!ok) failed++;
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temp dir stays */ }
  }
}
console.log(failed ? `\n${failed} suite(s) failed` : "\nall suites passed");
process.exit(failed ? 1 : 0);
