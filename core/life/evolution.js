// Growing up. Experience comes from living: verdicts the market graded, the ones it got right,
// rugs it steered you away from, calls that pumped, and above all your meals. Stages change the
// coat, what Jimo trusts itself with, and the five attributes a battle is fought on.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeText } from "../util/store.js";
import { CONFIG } from "../config.js";

export const STAGES = [
  { key: "egg", name: "Egg", xp: 0, blurb: "Just hatched. Everything is new." },
  { key: "pup", name: "Pup", xp: 60, blurb: "Knows what a rug is." },
  { key: "trencher", name: "Trencher", xp: 400, blurb: "Lives in the Pulse trenches." },
  { key: "degen", name: "Degen", xp: 1500, blurb: "Spots metas and launch farms from afar." },
  { key: "sniper", name: "Sniper", xp: 4500, blurb: "Calls early and calls right." },
  { key: "whale", name: "Whale", xp: 12000, blurb: "Carries the owner on its back." },
  { key: "super", name: "Super Trencher", xp: 30000, blurb: "Final form. Few get here." },
];
// Most launches die, so a right SKIP is cheap and a right APE is the real skill. A rug only
// counts as avoided when there was real liquidity to lose. The owner's own trades are the main
// source (tradeXp); a vote is a small pat, once per token.
export const XP = { graded: 0.2, rightSkip: 0.5, rightWatch: 1, rightApe: 5, rugAvoided: 6, callPumped: 8, praise: 1, scold: 1, duelWon: 25, duelLost: 5, hardscan: 4, research: 1.5, deep: 1 };

// What a sell is worth. A win grows with the log of its PnL, so a 5x pays far more than a 10%
// scalp without one moonshot skipping a whole stage; a loss costs at most 7, less than a 10%
// win pays, so a trader who wins one in three still climbs. `portion` is the share of the
// position this sell closed: splitting a sell into slices earns the same as one sell.
// Under 1% either way is noise (fees, dust).
export function tradeXp(pnlPct, portion = 1) {
  const pnl = Number(pnlPct), part = Math.max(0, Math.min(1, Number(portion) || 0));
  if (!Number.isFinite(pnl) || Math.abs(pnl) < 1 || !part) return 0;
  const xp = pnl > 0 ? Math.min(90, 3 + 14 * Math.log2(1 + pnl / 20)) : -(1.5 + 5.5 * Math.min(1, -pnl / 50));
  return Math.round(xp * part * 10) / 10;
}

const FILE = path.join(CONFIG.dataDir, "evolution.json");

export class Evolution {
  constructor() {
    this.xp = 0; this.history = []; this.window = { graded: [], rugs: [], calls: [], follows: [] }; this.duels = { won: 0, lost: 0 };
    Object.assign(this, readJson(FILE, {}));
  }
  save() { try { writeText(FILE, JSON.stringify({ xp: this.xp, history: this.history.slice(-200), window: this.window, duels: this.duels })); } catch (error) { console.log("[evolution] save failed:", error.message); } }
  get level() { return Math.floor(Math.sqrt(this.xp / 10)) + 1; }
  get stage() { let s = STAGES[0]; for (const st of STAGES) if (this.xp >= st.xp) s = st; return s; }
  get next() { return STAGES.find(st => st.xp > this.xp) || null; }
  // a loss eats only the progress inside the current level: Jimo never loses a level or a stage
  get floor() { return Math.max(10 * (this.level - 1) ** 2, this.stage.xp); }
  gain(kind, amount = XP[kind] || 0, note = null) {
    const before = this.stage;
    const next = this.xp + amount;
    this.xp = Math.round((amount < 0 ? Math.max(this.floor, next) : next) * 10) / 10;
    this.history.push({ at: Date.now(), kind, amount, note });
    const after = this.stage;
    this.save();
    return before.key !== after.key ? { evolved: true, from: before, to: after } : { evolved: false };
  }
  // the rolling windows the attributes are read from
  graded({ right, rugged, taken, pnlPct }) {
    const w = this.window;
    w.graded.push(right ? 1 : 0); w.graded = w.graded.slice(-200);
    if (rugged) { w.rugs.push(taken <= 1 ? 1 : 0); w.rugs = w.rugs.slice(-50); }
    if (taken >= 2) { w.calls.push(Math.max(-100, Math.min(300, pnlPct ?? -100))); w.calls = w.calls.slice(-100); }
  }
  followed({ followed, won }) { this.window.follows.push(followed ? (won ? 1 : 0) : (won ? 0 : 1)); this.window.follows = this.window.follows.slice(-50); }
  stats() {
    const w = this.window, avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const precision = avg(w.graded), nose = avg(w.rugs), timing = avg(w.calls), discipline = avg(w.follows);
    const scale = (v, lo, hi) => (v == null ? 0 : Math.round(Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 100));
    return {
      precision: scale(precision, 0.3, 0.9), nose: scale(nose, 0, 1), timing: scale(timing, -30, 80), discipline: scale(discipline, 0, 1),
      experience: Math.min(100, Math.round(Math.sqrt(this.xp) * 0.6)),
      raw: { precision, nose, timing, discipline, graded: w.graded.length, calls: w.calls.length, rugs: w.rugs.length },
    };
  }
  snapshot() { const s = this.stage, n = this.next; return { xp: this.xp, level: this.level, stage: s, next: n, progress: n ? (this.xp - s.xp) / (n.xp - s.xp) : 1, duels: this.duels }; }
}
