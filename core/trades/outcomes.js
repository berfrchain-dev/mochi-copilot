// Report cards. After a verdict the market is asked what happened at every horizon (1, 3, 10, 30
// minutes by default), and the whole path is taught: the trader brain writes what each horizon
// brought, the rule learners and the pet hear the 10-minute grade as before. This is the loop
// that makes Jimo learn from every pair it sees, not only from the ones you trade.
//
// Two kinds of card: a verdict (the first full scan of a token, every learner listens) and a
// snapshot (a later reading of a token held in focus, the brain alone listens), so a token that
// lives an hour in front of you teaches its whole life, not one moment of it. Cards are kept on
// disk: a restart resumes them instead of dropping them.
import fs from "node:fs";
import path from "node:path";
import { ACTIONS, SPEC_ID } from "../brain/spec.js";
import { CONFIG } from "../config.js";
import { EMPHASIS, REWARD } from "../life/needs.js";
import { appendOutcome } from "../life/state.js";
import { priceNow, scanJup } from "../scan/market.js";
import { observe } from "../scan/features.js";
import { learnEntry } from "../scan/playbook.js";
import { learnEvidence } from "../scan/evidence.js";
import { learnArchetype } from "../scan/archetype.js";
import { learnJev } from "../voice/router.js";

export function rightAction(pnlPct, rugged) {
  if (rugged || pnlPct <= -35) return 0;        // skip
  if (pnlPct >= 60) return 3;                  // ape
  if (pnlPct >= 20) return 2;                  // ape_small
  if (pnlPct > -10) return 1;                  // watch
  return 0;
}

// A pair that vanished, or whose liquidity was pulled while its price collapsed, is a rug. A
// pair DexScreener does not list is not, by that alone: Jupiter is asked, and a token still
// worth half its verdict price was never rugged, whatever its liquidity did across a migration.
export function judgeRug({ base, baseLiq, now, jup }) {
  const price = now.priceUsd ?? jup?.priceUsd ?? null;
  const pnlPct = base && price ? (price / base - 1) * 100 : null;
  let rugged = false;
  if (!now.listed && !jup?.priceUsd) rugged = (baseLiq || 0) > 2000;
  else if (now.listed && baseLiq > 2000 && now.liquidityUsd != null && now.liquidityUsd < baseLiq * 0.15) rugged = true;
  if (rugged && pnlPct != null && pnlPct > -50) rugged = false;
  return { pnlPct, rugged };
}

const SNAP_EVERY_MS = 3 * 60000, SNAPS_PER_TOKEN = 8;

export class Outcomes {
  constructor({ brain, life, scanner, emit, log = console.log, jevOf = () => null, asleep = () => false, file = path.join(CONFIG.dataDir, "pending-grades.json") }) {
    this.asleep = asleep;   // a lesson due during sleep waits: it would wake the brain host (the prices are still read on time)
    this.jevOf = jevOf;
    this.brain = brain; this.life = life; this.scanner = scanner; this.emit = emit; this.log = log; this.file = file;
    this.horizons = [...CONFIG.outcomeHorizons].sort((a, b) => a - b);
    this.legacyAt = this.horizons.filter(h => h <= 10).pop() ?? this.horizons[0];   // the grade the rule learners and the pet hear
    this.items = new Map();   // id -> card
    this.records = new Map(); // id -> live scan record (verdict cards only; gone after a restart)
    this.timers = new Map();  // id -> timers
    this.snaps = new Map();   // mint -> { n, at }
    this.closing = new Set();
    this.stats = { graded: 0, right: 0, apesRight: 0, apesWrong: 0, snapshots: 0, resumed: 0, horizons: 0, brainLessons: 0 };
  }

  // the cards a previous run left: each horizon still on time is measured, a late one is unknown
  resume() {
    let saved = [];
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return 0; }
    for (const item of Array.isArray(saved) ? saved : []) {
      if (!item?.id || this.items.has(item.id)) continue;
      this.items.set(item.id, item); this.schedule(item); this.stats.resumed++;
    }
    if (this.stats.resumed) this.log(`[outcome] resumed ${this.stats.resumed} report cards from the last run`);
    return this.stats.resumed;
  }
  persist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }
  flush() {
    clearTimeout(this.saveTimer);
    try { fs.writeFileSync(this.file, JSON.stringify([...this.items.values()])); } catch (error) { this.log(`[outcome] could not keep the cards: ${error.message}`); }
  }

  track(record) {
    const mint = record.token.mint, id = `v:${mint}`;
    if (record.gradedAt || this.items.has(id) || !record.obs) return;   // graded once: a later "scanned" (tape, research, hardscan) must not teach twice
    const item = { id, kind: "verdict", mint, symbol: record.token.symbol, name: record.token.name, obs: record.obs, spec: SPEC_ID, at: Date.now(),
      base: record.priceAtVerdict || record.market?.priceUsd || null, baseLiq: record.market?.liquidityUsd ?? null, taken: record.verdict?.action || "watch", done: {} };
    this.items.set(id, item); this.records.set(id, record); this.schedule(item); this.persist();
  }

  // a later reading of a token in focus: the brain learns what followed this moment too
  snapshot(record) {
    const mint = record.token.mint, price = record.focusStats?.priceUsd;
    if (!price || record.stage < 1 || !this.brain?.grade || this.asleep()) return null;
    const s = this.snaps.get(mint) || { n: 0, at: 0 };
    if (s.n >= SNAPS_PER_TOKEN || Date.now() - s.at < SNAP_EVERY_MS) return null;
    s.n++; s.at = Date.now(); this.snaps.set(mint, s);
    const item = { id: `s:${mint}:${s.at}`, kind: "snapshot", mint, symbol: record.token.symbol, name: record.token.name, obs: observe(record, this.life.senses()), spec: SPEC_ID,
      at: s.at, base: price, baseLiq: record.focusStats?.liquidityUsd ?? null, taken: record.verdict?.action || "watch", done: {} };
    this.items.set(item.id, item); this.schedule(item); this.persist(); this.stats.snapshots++;
    return item;
  }

  schedule(item) {
    const timers = [];
    for (const h of this.horizons) {
      if (item.done[`h${h}`] !== undefined) continue;
      const due = item.at + h * 60000, late = Date.now() - due;
      if (late > Math.max(60000, h * 60000 * 0.25)) { item.done[`h${h}`] = null; continue; }   // missed by too much: unknown, not a guess
      timers.push(setTimeout(() => this.measure(item, h).catch(e => this.log(`[outcome] ${item.symbol || item.mint.slice(0, 6)} ${h}m failed: ${e.message}`)), Math.max(0, -late)));
    }
    this.timers.set(item.id, timers);
    if (!timers.length) this.finish(item).catch(() => {});
  }
  cancelAll() { for (const t of this.timers.values()) t.forEach(clearTimeout); this.timers.clear(); if (this.saveTimer) this.flush(); }

  async measure(item, h) {
    let now = await priceNow(item.mint);
    if (now.error) { await new Promise(r => setTimeout(r, 20000)); now = await priceNow(item.mint); }   // one more try: a 429 or a timeout is not a rug
    const jup = now.listed && now.priceUsd ? null : await scanJup(item.mint, { timeout: 3000 }).catch(() => null);
    if (now.error && !jup?.priceUsd) { item.done[`h${h}`] = null; this.log(`[outcome] ${item.symbol}: market unreachable at ${h} min, horizon unknown`); }
    else {
      if (!item.base) item.base = now.priceUsd ?? jup?.priceUsd ?? null;   // first price we ever saw: the base from here
      const { pnlPct, rugged } = judgeRug({ base: item.base, baseLiq: item.baseLiq, now, jup: jup?.ok ? jup : null });
      const outcome = { minutes: h, pnlPct: pnlPct == null ? null : Math.round(pnlPct * 10) / 10, rugged, mcapUsd: now.mcapUsd ?? jup?.mcapUsd ?? null, liquidityUsd: now.liquidityUsd ?? null, listed: now.listed ?? null };
      item.done[`h${h}`] = outcome; this.stats.horizons++;
      const record = this.records.get(item.id);
      if (record) {
        if (!record.priceAtVerdict && item.base) record.priceAtVerdict = item.base;
        record.outcome = { ...(record.outcome || {}), [`m${h}`]: outcome, last: outcome };
        this.emit("outcome", { mint: item.mint, name: item.name, symbol: item.symbol, verdict: record.verdict?.label, outcome, final: h === this.legacyAt });
        if (h === this.legacyAt) await this.legacy(record, outcome, item);
      }
    }
    this.persist();
    if (this.horizons.every(x => item.done[`h${x}`] !== undefined)) await this.finish(item);
  }

  // the whole path, to the brain; then the card is closed
  async finish(item) {
    if (this.closing.has(item.id) || !this.items.has(item.id)) return;
    if (this.asleep()) { setTimeout(() => this.finish(item).catch(() => {}), 5 * 60000); return; }
    this.closing.add(item.id);
    try {
      const outcomes = {};
      for (const [h, o] of Object.entries(item.done)) if (o && (o.pnlPct != null || o.rugged)) outcomes[h] = { pnl: o.pnlPct, rugged: !!o.rugged };
      let lesson = null;
      if (Object.keys(outcomes).length && this.brain?.grade) {
        const moves = Object.values(outcomes).map(o => (o.rugged ? 100 : Math.abs(o.pnl ?? 0)));
        const salience = Object.values(outcomes).some(o => o.rugged) ? 3 : 1 + Math.min(1, Math.max(...moves) / 100);
        lesson = await this.brain.grade({ obs: item.obs, outcomes, salience }).catch(e => { this.log(`[brain] grade failed: ${e.message}`); return null; });
        if (lesson) this.stats.brainLessons++;
        if (lesson?.nap?.rehearsed) this.log(`[brain] nap: rehearsed ${lesson.nap.rehearsed} lessons, cortex ranking ${lesson.nap.before} -> ${lesson.nap.after}${lesson.nap.adopted ? " (adopted)" : " (kept the old)"}`);
      }
      const legacy = item.legacy || {}, at10 = item.done[`h${this.legacyAt}`];
      if (Object.keys(outcomes).length) appendOutcome({ kind: item.kind, mint: item.mint, name: item.name, symbol: item.symbol, spec: item.spec, obs: item.obs, horizons: outcomes,
        taken: item.taken, pnlPct: legacy.pnlPct ?? at10?.pnlPct ?? null, rugged: legacy.rugged ?? !!at10?.rugged, right: legacy.right ?? null, entry: legacy.entry ?? null,
        swarm: legacy.swarm ?? null, memory: legacy.memory ?? null, reward: legacy.reward ?? null, stage: legacy.stage ?? null, platform: legacy.platform ?? null, feeds: legacy.feeds ?? null, lesson });
      // the whole path is known: the long memory completes the token's story (a rug at 30 or 60 min included)
      if (item.kind === "verdict" && Object.keys(outcomes).length) this.emit("graded", { mint: item.mint, symbol: item.symbol, horizons: outcomes });
    } finally {
      (this.timers.get(item.id) || []).forEach(clearTimeout); this.timers.delete(item.id);
      this.items.delete(item.id); this.records.delete(item.id); this.closing.delete(item.id); this.persist();
    }
  }

  // the 10-minute grade, as every learner outside the trader brain has always heard it
  async legacy(record, outcome, item) {
    record.gradedAt = Date.now();
    const pnlPct = outcome.pnlPct, rugged = outcome.rugged;
    if (pnlPct == null && !rugged) return;                                   // nothing the market could say
    const taken = ACTIONS.indexOf(record.verdict?.action || "watch");
    const right = rightAction(pnlPct ?? -100, rugged);
    const pnl = pnlPct ?? -100;
    const gain = Math.min(1, Math.abs(pnl) / 100);
    const payoff = right >= 2 ? REWARD.rightApe * (0.5 + gain) : right === 0 ? REWARD.rightSkip * (0.5 + gain) : 0.1;
    let took;
    if (taken >= 2) took = pnl > 0 ? Math.min(1, REWARD.rightApe * (0.5 + gain)) * (taken === 2 ? 0.6 : 1) : Math.max(-1, REWARD.wrongApe * (0.4 + gain)) * (taken === 2 ? 0.6 : 1);
    else took = pnl >= 20 ? REWARD.missedPump * (0.5 + gain) : REWARD.rightSkip * (0.3 + gain * 0.5);
    // the older brains learn here, from the 10-minute grade; the trader brain waits for the whole path
    let lesson = { taught: 0 };
    if (!this.brain?.grade && this.brain?.lesson) {
      const salience = rugged ? EMPHASIS.rug : EMPHASIS.outcome + gain;
      lesson = await this.brain.lesson({ obs: record.obs, action: right, reward: Math.min(1, payoff), salience, punish: taken !== right ? { action: taken, reward: took } : null }).catch(() => ({ taught: 0 }));
    }
    this.stats.graded++;
    if (taken === right || (taken >= 2 && right >= 2) || (taken <= 1 && right <= 1)) this.stats.right++;
    if (taken >= 2) { if (pnl > 0) this.stats.apesRight++; else this.stats.apesWrong++; }
    const mem = learnEntry(record, { pnlPct: pnl, rugged });
    try { learnJev(this.jevOf(record.token.mint), { pnlPct: pnl, rugged }); } catch { /* the next grade */ }
    try { if (record.research) learnArchetype(record, { pnlPct: pnl, rugged }); } catch (error) { this.log(`[archetype] ${error.message}`); }
    try { const evm = learnEvidence(record, { pnlPct: pnl, rugged }); if (evm.pressure >= 20 || evm.bullish >= 40) this.log(`[evidence] ${record.token.symbol}: pressure ${evm.pressure} bullish ${evm.bullish} → ${evm.lost ? "lost" : evm.won ? "won" : "flat"}; cuts fud ${evm.thresholds.fud} hype ${evm.thresholds.hype}`); } catch (error) { this.log(`[evidence] ${error.message}`); }
    if (mem && record.swarm) this.log(`[memory] ${record.token.symbol}: swarm said ${mem.swarmVerdict}, market said ${ACTIONS[right]} (${pnl.toFixed(0)}%)${mem.swarmRight == null ? "" : mem.swarmRight ? " · right" : " · wrong"}`);
    if (item) item.legacy = { pnlPct, rugged, right: ACTIONS[right], reward: took, memory: mem, swarm: record.swarm?.report?.crowdVerdict || null, stage: record.stage, platform: record.token.platform, feeds: record.token.feeds,
      entry: record.entry ? { phase: record.entry.phase, call: record.entry.call, conviction: record.entry.conviction, tier: record.entry.tier } : null };
    this.life.onOutcome(record, { taken, right, pnlPct: pnl, rugged, reward: took });
    this.scanner.radar?.learn(record.token, { pnlPct, rugged });
    this.scanner.dossier?.learn(record.token, { pnlPct, rugged });
    this.scanner.book?.learn(record, { pnlPct: pnl, rugged });
    this.emit("lesson", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, taken: ACTIONS[taken], right: ACTIONS[right], pnlPct, rugged, reward: took, taught: lesson.taught, stats: this.stats });
  }
}
