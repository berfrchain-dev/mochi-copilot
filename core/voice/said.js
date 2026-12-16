// What Jimo already told the owner, kept on disk so a page reopened, a focus that flickers or
// a restart does not make him say it again. A line is known by its meaning, not its exact text:
// a take by token + vibe + call, a call by token + verdict, an alert by token + its words with
// the numbers taken out ("sold 3.1 SOL" and "sold 3.4 SOL" from the same wallet are one alert).
// Anything new (the call turns, the vibe turns, the next step of an episode) is new words and
// speaks at once. Stored in said-ledger.json, entries older than six hours dropped.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "said-ledger.json");
const KEEP_MS = 6 * 3600000;
let ledger = null, saveTimer = null;
function load() {
  if (ledger) return ledger;
  const raw = readJson(FILE, null) || {}, now = Date.now();
  ledger = new Map(Object.entries(raw).filter(([, at]) => typeof at === "number" && now - at < KEEP_MS));
  return ledger;
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const now = Date.now();
    for (const [k, at] of ledger) if (now - at > KEEP_MS) ledger.delete(k);
    try { writeText(FILE, JSON.stringify(Object.fromEntries(ledger))); } catch { /* the next line */ }
  }, 2000);
  saveTimer.unref?.();
}

// the words of a line without its numbers, its emoji and its spacing
export const signature = text => String(text || "").toLowerCase()
  .replace(/(?<![\p{L}\d])\d+(?:[.,]\d+)*(?:%|[kmbx](?![\p{L}\d]))?(?![\p{L}\d])/gu, "#")   // standalone numbers only: "4abc…" is a wallet
  .replace(/[^\p{L}#$ ]+/gu, " ")
  .replace(/\s+/g, " ").trim().slice(0, 160);

// true the first time this key is seen within ttl (and remembers it); false when it was said
export function firstTime(key, ttlMs) {
  if (!key) return true;
  const m = load(), now = Date.now(), at = m.get(key);
  if (at && now - at < Math.min(ttlMs, KEEP_MS)) return false;
  m.set(key, now); save();
  return true;
}
export function _reset() { ledger = new Map(); clearTimeout(saveTimer); }
