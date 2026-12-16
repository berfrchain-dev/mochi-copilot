// Installs the optional engine pack: the learning brain host and the long-term memory server.
// The pack is not part of this repository. Put it in ./engine (or point JIMO_ENGINE_DIR at it)
// and run `npm run setup:engine`. Without it the copilot runs on the built-in JavaScript brain,
// with no long-term memory. See docs/ENGINE.md.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = path.resolve(process.env.JIMO_ENGINE_DIR || path.join(ROOT, "engine"));
const SETUP = path.join(ENGINE, "setup.mjs");

if (!fs.existsSync(SETUP)) {
  console.log(`No engine pack at ${ENGINE}. Nothing to install: the copilot runs on the JavaScript brain.`);
  process.exit(0);
}
const r = spawnSync(process.execPath, [SETUP, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, JIMO_ROOT: ROOT } });
process.exit(r.status ?? 1);
