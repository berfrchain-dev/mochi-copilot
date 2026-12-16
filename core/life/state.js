// Where Jimo keeps its life: state.json (needs, counters, settings), diary.jsonl (what it
// said), outcomes.jsonl (every verdict and what the market said afterwards: the dataset you can
// raise a stronger brain from later) and the brain's own file, written by the brain module.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";
import { writeJson, appendJsonl, readJsonl } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "state.json");
const DIARY = path.join(CONFIG.dataDir, "diary.jsonl");
const OUTCOMES = path.join(CONFIG.dataDir, "outcomes.jsonl");

export function loadState() {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return null; }
}
export function saveState(state) { writeJson(FILE, state, { pretty: 1 }); }
export function appendDiary(entry) { appendJsonl(DIARY, { at: Date.now(), ...entry }); }
export function appendOutcome(entry) { appendJsonl(OUTCOMES, { at: Date.now(), ...entry }); }
export function readDiary(limit = 50) { return readJsonl(DIARY, limit); }
export const PATHS = { state: FILE, diary: DIARY, outcomes: OUTCOMES, brain: path.join(CONFIG.dataDir, "brain.life"), traderBrain: path.join(CONFIG.dataDir, "brain.trader"), nativeBrain: path.join(CONFIG.dataDir, "brain.native.json") };
