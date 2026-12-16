// Picks the brain: the trader brain (the engine network plus a value head, through the engine
// pack's Python host) when the pack and a Python >= 3.11 with its dependencies are around, the
// JavaScript brain otherwise. JIMO_BRAIN=engine keeps the older single-network engine brain.
// All expose: boot, decide, lesson, sleep, save, report; the trader brain adds grade, trade and vote.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CONFIG, ROOT } from "../config.js";
import { PATHS } from "../life/state.js";
import { HostBrain, PYTHON_DIR } from "./host.js";
import { NativeBrain } from "./native.js";
import { TraderBrain } from "./trader.js";

export const VENV = path.join(ROOT, ".venv-brain");

// A saved brain's kind. The JavaScript and trader brains have fixed names; exports written before
// the engine brain took its current name carry an older label for it, read here as "engine".
export const brainKind = kind => (!kind || kind === "native" || kind === "trader" ? kind : "engine");

// the pack's own readiness check: exits 0 and prints "ok" when its host can run
function works(python) {
  if (!python || !fs.existsSync(PYTHON_DIR)) return false;
  try {
    const r = spawnSync(python, ["-m", "jimo.check"], { cwd: PYTHON_DIR, timeout: 20000, encoding: "utf8" });
    return r.status === 0 && /ok/.test(r.stdout);
  } catch { return false; }
}

export function findPython() {
  const candidates = [CONFIG.python,
    path.join(VENV, process.platform === "win32" ? "Scripts/python.exe" : "bin/python")];
  for (const c of candidates) if (c && fs.existsSync(c) && works(c)) return c;
  return null;
}

export async function createBrain(log = console.log) {
  const want = CONFIG.brain;
  if (want !== "native") {
    const python = findPython();
    if (python) {
      try {
        const brain = want === "engine" ? new HostBrain(PATHS.brain, python) : new TraderBrain(PATHS.traderBrain, python);
        const boot = await brain.boot();
        log(`[brain] ${brain.kind} brain ${boot.loaded ? "woke up" : "was born"}: ${boot.report.neurons} neurons, ${boot.report.synapses} synapses${brain.kind === "trader" ? `, ${boot.report.lessons ?? 0} lessons` : ""} (${python})`);
        return brain;
      } catch (error) {
        log("[brain] engine brain failed to boot: " + (error.message || error));
        if (want === "engine" || want === "trader") throw error;
      }
    } else if (want === "engine" || want === "trader") {
      throw new Error(`JIMO_BRAIN=${want} but the engine pack is not ready. Run: npm run setup:engine`);
    } else {
      log("[brain] no engine pack found (see docs/ENGINE.md); using the JS brain");
    }
  }
  const brain = new NativeBrain(PATHS.nativeBrain);
  await brain.boot();
  log(`[brain] JS brain ready (${brain.report().memories} memories, ${brain.report().lessons} lessons so far)`);
  return brain;
}
