// The memory's first day: everything Jimo lived before it existed, read from the files it already
// keeps and written once (core/memory/index.js backfillOnce). Every item carries the document id
// a live event would, so a second run, or a grade that also arrives live, replaces instead of
// doubling. Grades, trades, rugs and wallets are stored as written (no model call); only the
// owner's lessons are read by the learning model.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson } from "../util/store.js";
import { gradeMemory, tradeMemory, rugMemory, lessonMemory, walletMemory } from "./events.js";

const file = name => path.join(CONFIG.dataDir, name);
function jsonl(name) {
  try { return fs.readFileSync(file(name), "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
// the owner's own word on a wallet and Jimo's own findings; the tracker import (1,400+ names) stays
// in the wallet book, which already answers "who is this" exactly: as memories they would only
// cost the learning model a pass each and teach nothing a grade does not
const WALLET_SOURCES = new Set(["owner", "preset", "jimo-discovery"]);

export async function backfill(keep) {
  let n = 0;
  const put = item => { if (item && keep(item)) n++; };
  // the graded verdicts (rows before 2026-10-09 carry no "kind": they are verdicts too), one per
  // token, the last grade wins; the snapshots of a focused token teach the brain, not the memory
  const grades = new Map();
  for (const r of jsonl("outcomes.jsonl")) if ((!r.kind || r.kind === "verdict") && r.mint && (r.pnlPct != null || r.rugged)) grades.set(r.mint, r);
  for (const r of grades.values()) put(gradeMemory(r, { pnlPct: r.pnlPct, rugged: !!r.rugged, right: r.right, horizons: r.horizons, at: r.at }));
  for (const t of jsonl("trades.jsonl")) put(tradeMemory(t));
  for (const r of readJson(file("ruggers.json"), []) || []) put(rugMemory(r));
  for (const l of readJson(file("owner-lessons.json"), []) || []) put(lessonMemory(l));
  const book = readJson(file("wallets.json"), {}) || {};
  for (const [address, l] of Object.entries(book.labels || {})) if (WALLET_SOURCES.has(l?.source) && (l.name || l.tags?.length)) put(walletMemory({ address, name: l.name, tags: l.tags, note: l.note, source: l.source, at: l.at }));
  return n;
}
