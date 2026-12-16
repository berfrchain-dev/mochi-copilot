// The trader brain: the engine pack's Python host running the trader mind: a Bayesian value
// head, a records-based market memory and the engine network, fused by how well each one ranked
// the market so far and sized by fractional Kelly. It is born knowing the graded log
// (outcomes.jsonl, every body it was ever written in), so a new sense costs no memory.
//
// It learns from what the market did at every horizon (`grade`), from the owner's exits on the
// reading they entered at (`trade`), and takes a thumbs vote as an opinion only (`vote`).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HostBrain } from "./host.js";
import { ACTIONS, SPEC } from "./spec.js";
import { registered, toCurrent } from "./layouts.js";
import { PATHS } from "../life/state.js";

const ZERO = ACTIONS.map(() => 0);

// The graded log as lessons in time order, every row read into today's body. A verdict graded
// twice (a restart before the cards were kept) counts once; the old false rugs (a token worth
// more than half its verdict price) are read as the moves they were.
export function logLessons(file = PATHS.outcomes) {
  let lines = [];
  try { lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return []; }
  const known = registered(), seen = new Set(), out = [];
  for (const line of lines) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    const obs = toCurrent(r.obs, r.spec || null, known);
    if (!obs) continue;
    const key = r.kind === "snapshot" ? `s:${r.mint}:${r.at}` : `v:${r.mint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const raw = r.horizons || { h10: { pnl: r.pnlPct ?? null, rugged: !!r.rugged } };
    const outcomes = {};
    for (const [h, o] of Object.entries(raw)) {
      if (!o || (o.pnl == null && !o.rugged)) continue;
      outcomes[h] = { pnl: o.pnl ?? null, rugged: !!o.rugged && !(o.pnl != null && o.pnl > -50) };
    }
    if (!Object.keys(outcomes).length) continue;
    const moves = Object.values(outcomes).map(o => (o.rugged ? 100 : Math.abs(o.pnl ?? 0)));
    const salience = Object.values(outcomes).some(o => o.rugged) ? 3 : 1 + Math.min(1, Math.max(...moves) / 100);
    out.push({ at: r.at || 0, obs, outcomes, taken: r.taken || null, salience });
  }
  return out.sort((a, b) => a.at - b.at);
}

export class TraderBrain extends HostBrain {
  constructor(file, python) { super(file, python); this.kind = "trader"; this.graded = 0; this.trades = 0; this.votes = 0; this.birth = null; }

  async boot() {
    this.spawnHost("jimo.trader_host");
    const message = { op: "boot", spec: SPEC };
    if (fs.existsSync(this.file)) message.path = this.file;
    let answer;
    try { answer = await this.call(message, 60000); }
    catch (error) {
      if (!message.path || /exited|timed out|not running/i.test(String(error.message || error))) throw error;
      const aside = `${this.file}.unfit-${Date.now()}`;   // a brain of another body: kept aside, a new one is born from the log
      try { fs.copyFileSync(this.file, aside); } catch { /* the original stays */ }
      console.warn(`[trader] saved brain does not fit this body (kept as ${path.basename(aside)}): ${String(error.message || error).slice(0, 120)}`);
      delete message.path;
      answer = await this.call(message, 60000);
    }
    this.lastReport = answer.report;
    if (!answer.loaded) await this.bear();
    return { kind: this.kind, report: this.report(), loaded: answer.loaded };
  }

  // a newborn reads the whole graded log before its first thought, then is saved at once
  async bear() {
    const lessons = logLessons();
    if (!lessons.length) return null;
    const tmp = path.join(os.tmpdir(), `jimo-birth-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(lessons));
    try {
      const answer = await this.call({ op: "pretrain", rows: tmp }, 15 * 60000);
      this.birth = answer.report;
      await this.call({ op: "save", path: this.file }, 60000);
      const report = await this.call({ op: "report" });
      this.lastReport = report.report;
      const r = this.birth;
      console.error(`[trader] born from ${r.rows} graded lessons: ranking ${r.ranking}, ${r.per_decision_pct}% per decision against ${r.taken_per_decision_pct}% taken, trust ${JSON.stringify(r.trust)}`);
      return r;
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* temp */ }
    }
  }

  async decide(obs) {
    this.decisions++;
    const a = await this.serial(() => this.call({ op: "decide", obs }));
    return { source: this.kind, action: a.action, policy: a.policy, recall: { lasting: ZERO, fresh: ZERO }, trader: a };
  }
  async grade({ obs, outcomes, salience = 1 }) {
    this.graded++;
    const out = await this.serial(() => this.call({ op: "grade", obs, outcomes, salience }, 120000));
    return { ...out, taught: out.written || 0 };
  }
  async trade({ obs, pnl, rugged = false }) { this.trades++; return this.serial(() => this.call({ op: "trade", obs, pnl, rugged })); }
  async vote({ obs, good, action }) { this.votes++; return this.serial(() => this.call({ op: "vote", obs, good, action })); }
  // the older lesson shape: the trader brain learns through grade, trade and vote instead
  async lesson() { return { taught: 0 }; }
  async sleep() { const r = await this.serial(() => this.call({ op: "sleep" }, 120000)); await this.save(); return r.held || {}; }
  async save() {
    if (!this.proc) return;
    await this.serial(() => this.call({ op: "save", path: this.file }, 60000));
    const r = await this.serial(() => this.call({ op: "report" })).catch(() => null);
    if (r) this.lastReport = r.report;
  }
  report() {
    const r = this.lastReport || {};
    return { kind: this.kind, neurons: r.neurons, synapses: r.synapses, lessons: r.lessons, memory_writes: r.memory_writes, decisions: this.decisions,
      graded: this.graded, trades: this.trades, votes: this.votes, trust: r.trust, scores: r.scores, counters: r.counters, birth: this.birth };
  }
}
