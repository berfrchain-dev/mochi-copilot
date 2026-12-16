// What the tape and the structure say about a token, weighed by what it costs the chart, not by
// a fixed share of supply: a sell is measured against the pool (SOL sold / liquidity), a transfer
// by the dollars moved against the pool, and the hand by how many wallets it took. 0.1% of a
// $20M token can be a hammer; 2% spread over forty wallets of a $30k token can be nothing.
//
// Two scores, 0-100. Pressure: the one hand selling, side wallets feeding mains, the dev
// selling, launch wallets dumping, a hostage wallet, liquidity leaving. Bullish: organic flow,
// real fees and tips, net buyers, holders growing, smart wallets in. The mood (fud / hype /
// meh) comes from both, against thresholds that learn: every final grade files the pressure and
// the bullish score the token had, and the cut moves to where losses actually began.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";
import { solUsdOf } from "./flows.js";

const FILE = path.join(CONFIG.dataDir, "evidence-memory.json");
const DEFAULTS = { fud: 35, hype: 60 };
const EDGES = [0, 20, 40, 60];            // the buckets a score falls in
const MIN_CASES = 8;                      // a bucket speaks after this many grades
let memory = null;
function load() { if (memory) return memory; memory = readJson(FILE, null) || { pressure: {}, bullish: {}, graded: 0, thresholds: { ...DEFAULTS } }; memory.pressure ||= {}; memory.bullish ||= {}; memory.thresholds ||= { ...DEFAULTS }; return memory; }
const clamp = v => Math.max(0, Math.min(1, v || 0));
const pct = v => `${Math.round(v * 1000) / 10}%`;
const sol = v => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2));

// the dollars behind a move, and their share of the pool
function money(record) {
  const m = record.market?.ok ? record.market : null;
  const liq = m?.liquidityUsd || null, mcap = m?.mcapUsd || null;
  const solUsd = solUsdOf(m) || null;   // priceNative is in the quote token: SOL only on a SOL pair
  return {
    liq, mcap, solUsd,
    ofSupply: p => (mcap && p ? (mcap * p) / 100 : null),      // USD worth of p% of supply
    ofSol: s => (solUsd && s ? s * solUsd : null),             // USD worth of s SOL
    pool: usd => (liq && usd != null ? usd / liq : null),      // share of the pool (0.05 = 5%)
  };
}

export function pressureOf(record) {
  const $ = money(record), ta = record.tapeAlert || null, d = record.deep || null, st = record.focusStats || null;
  const facts = [], parts = {};
  let score = 0;
  if (ta?.linkedSellers) {
    const r = $.pool($.ofSol(ta.linkedSol)) ?? ($.liq && $.mcap ? ($.ofSupply(ta.linkedPct) || 0) / $.liq : null);
    const pts = (r != null ? 45 * clamp(r / 0.08) : 20) + Math.min(15, ta.linkedSellers * 4);
    parts.hand = Math.round(pts); score += pts;
    facts.push(`${ta.linkedSellers} linked wallet${ta.linkedSellers > 1 ? "s" : ""} sold ${sol(ta.linkedSol)} SOL${r != null ? ` (${pct(r)} of the pool)` : ta.linkedPct ? ` (${ta.linkedPct}% of supply)` : ""}`);
    // a hand that still holds a lot while it sells is the worse case: more to come
    if (ta.hand?.leftPct != null) {
      const leftUsd = $.ofSupply(ta.hand.leftPct), rl = $.pool(leftUsd);
      const more = rl != null ? 15 * clamp(rl / 0.2) : ta.hand.leftPct >= 5 ? 10 : 0;
      if (more > 0) { parts.handLeft = Math.round(more); score += more; }
      facts.push(ta.hand.leftPct <= 0.1 ? "the hand looks empty now" : `the hand still holds ~${ta.hand.leftPct}% of supply${rl != null ? ` (${pct(rl)} of the pool in value)` : ""}`);
    }
  }
  if (ta?.sideFlowPct) {
    const usd = $.ofSupply(ta.sideFlowPct), r = $.pool(usd);
    const pts = (r != null ? 30 * clamp(r / 0.05) : 12) + (ta.sideFlowPct >= 0.5 ? 5 : 0);
    parts.sides = Math.round(pts); score += pts;
    facts.push(`${ta.sideFlowPct}% of supply moved from side wallets into mains${r != null ? ` (${pct(r)} of the pool in value)` : ""}`);
  }
  if (ta?.devSold) {
    const r = $.pool($.ofSol(ta.devSold));
    const pts = (r != null ? 35 * clamp(r / 0.04) : 20) + (ta.devSold >= 0.5 ? 10 : 0);
    parts.dev = Math.round(pts); score += pts;
    facts.push(`the dev sold ${sol(ta.devSold)} SOL${r != null ? ` (${pct(r)} of the pool)` : ""}`);
  }
  if (ta?.earlyDumpers) {
    const r = $.pool($.ofSol(ta.earlyDumpSol));
    const pts = (r != null ? 20 * clamp(r / 0.06) : 8) + Math.min(10, ta.earlyDumpers * 2);
    parts.launch = Math.round(pts); score += pts;
    facts.push(`${ta.earlyDumpers} launch wallet${ta.earlyDumpers > 1 ? "s" : ""} dumped ${sol(ta.earlyDumpSol)} SOL`);
  }
  if (ta?.hostage) { parts.hostage = 10; score += 10; facts.push(`one wallet holds ${ta.hostage.pct}% of supply${ta.hostage.fed ? ", fed by side wallets" : ""}`); }
  const liqDrop = st?.liqDropPct || 0;
  if (liqDrop >= 15) { const pts = liqDrop >= 30 ? 30 : 15; parts.liquidity = pts; score += pts; facts.push(`liquidity down ${Math.round(liqDrop)}% since you opened`); }
  // structure before any tape: a big share of supply in one hand is a loaded gun, not a shot
  const linkedPct = d?.linkedPct || 0;
  if (linkedPct >= 15 && !ta?.linkedSellers) { const pts = linkedPct >= 30 ? 12 : 6; parts.structure = pts; score += pts; facts.push(`${Math.round(linkedPct)}% of supply sits in linked wallets`); }
  return { score: Math.round(Math.min(100, score)), facts, parts };
}

export function bullishOf(record) {
  const o = record.organic || null, f = record.chain?.ok ? record.chain.fees : null, j = record.jup?.ok && !record.jupStale ? record.jup : null, w = record.wallets || null, m = record.market?.ok ? record.market : null;
  const facts = [], parts = {};
  let score = 0;
  if (o?.label === "organic" || o?.riskPlay) { const pts = o.label === "organic" ? 25 : 15; parts.organic = pts; score += pts; facts.push(o.label === "organic" ? "organic volume" : "a risk play real traders chase"); }
  if (f?.payingPct >= 50) { parts.fees = 15; score += 15; facts.push(`${f.payingPct}% of txs pay priority fees`); }
  if (f?.tipPct >= 30) { parts.tips = 10; score += 10; facts.push(`${f.tipPct}% tip to get in`); }
  const net = j?.flow5m?.netBuyers ?? o?.netBuyers5m ?? null;
  if (net != null && net > 0) { const pts = net >= 50 ? 15 : 8; parts.netBuyers = pts; score += pts; facts.push(`net +${net} buyers in 5m`); }
  const traders = j?.flow5m?.traders ?? o?.traders5m ?? null;
  if (traders != null && traders >= 100) { parts.traders = 10; score += 10; facts.push(`${traders} traders in 5m`); }
  const hchg = j?.flow5m?.holderChange ?? null;
  if (hchg != null && hchg > 0) { parts.holders = 10; score += 10; facts.push(`holders +${hchg} in 5m`); }
  if (w?.counts?.smart) { const pts = w.smartEarly ? 12 : 8; parts.smart = pts; score += pts; facts.push(`${w.counts.smart} smart wallet${w.counts.smart > 1 ? "s" : ""} ${w.smartEarly ? "bought early" : "in"}`); }
  if (m && (m.buys5m || 0) > (m.sells5m || 0) * 1.5 && (m.buys5m || 0) >= 20) { parts.flow = 8; score += 8; facts.push(`${m.buys5m} buys vs ${m.sells5m} sells in 5m`); }
  return { score: Math.round(Math.min(100, score)), facts, parts };
}

// the hard facts that are FUD on their own, whatever the numbers
function hardFacts(record) {
  const out = [];
  const w = record.wallets || null, dv = record.people?.dev || null, rug = record.rug?.ok ? record.rug : null;
  const chg1h = record.market?.change1hPct ?? record.jup?.flow1h?.priceChange ?? null;
  if ((w?.dumped || 0) > 0 && chg1h != null && chg1h <= -15) out.push(`${w.dumped} tagged wallet${w.dumped > 1 ? "s" : ""} already sold 80%+ of what they had`);
  if ((dv?.graded || 0) >= 2 && (dv?.rugs || 0) >= Math.max(1, Math.ceil((dv.graded || 0) / 2))) out.push(`the dev rugged ${dv.rugs} of his last ${dv.graded}`);
  if (Array.isArray(rug?.danger) && rug.danger.some(x => /mint authority|freeze authority|unlocked|not locked/i.test(String(x?.name || x)))) out.push("mint or freeze authority still live");
  return out;
}

export function thresholds() { return { ...load().thresholds }; }

// the mood of a token right now: fud with pressure past the cut or a hard fact; hype with a
// bullish score past its cut and little pressure; meh otherwise. Also the facts behind it.
export function judgeMood(record) {
  const p = pressureOf(record), b = bullishOf(record), hard = hardFacts(record), t = thresholds();
  let mood = "meh";
  if (hard.length || p.score >= t.fud) mood = "fud";
  else if (b.score >= t.hype && p.score < t.fud / 2) mood = "hype";
  const why = mood === "fud" ? (hard[0] || p.facts[0] || null) : mood === "hype" ? (b.facts[0] || null) : null;
  return { mood, pressure: p.score, bullish: b.score, facts: mood === "fud" ? [...hard, ...p.facts] : mood === "hype" ? b.facts : [...p.facts.slice(0, 1), ...b.facts.slice(0, 1)], why, thresholds: t, parts: { pressure: p.parts, bullish: b.parts } };
}

// A final grade files what the token looked like: the bucket its pressure and bullish scores fell
// in, and whether it lost (rugged or -30%) or won (+20%). Then the cuts move: the FUD cut is
// the lowest pressure bucket where most graded tokens lost; the hype cut the lowest bullish
// bucket where most won. Both stay inside sane bounds and only speak after enough cases.
export function learnEvidence(record, { pnlPct, rugged }) {
  const ev = record.evidence || judgeMood(record);
  const m = load();
  const lost = !!rugged || (pnlPct != null && pnlPct <= -30), won = !rugged && pnlPct != null && pnlPct >= 20;
  const bucket = s => `b${EDGES.filter(e => s >= e).pop()}`;
  for (const [table, score] of [[m.pressure, ev.pressure], [m.bullish, ev.bullish]]) {
    const slot = table[bucket(score)] ||= { n: 0, lost: 0, won: 0 };
    slot.n++; if (lost) slot.lost++; if (won) slot.won++;
  }
  m.graded++;
  let fud = DEFAULTS.fud;
  for (const e of EDGES) { const s = m.pressure[`b${e}`]; if (s && s.n >= MIN_CASES && s.lost / s.n >= 0.6) { fud = Math.max(20, Math.min(70, e || 20)); break; } }
  let hype = DEFAULTS.hype;
  for (const e of EDGES) { const s = m.bullish[`b${e}`]; if (s && s.n >= MIN_CASES && s.won / s.n >= 0.55) { hype = Math.max(45, Math.min(80, e || 45)); break; } }
  m.thresholds = { fud, hype };
  try { writeText(FILE, JSON.stringify(m)); } catch { /* memory stays in RAM */ }
  return { pressure: ev.pressure, bullish: ev.bullish, lost, won, thresholds: m.thresholds };
}

export function evidenceSummary() {
  const m = load();
  const rows = t => EDGES.map(e => ({ from: e, ...(t[`b${e}`] || { n: 0, lost: 0, won: 0 }) }));
  return { graded: m.graded, thresholds: { ...m.thresholds }, pressure: rows(m.pressure), bullish: rows(m.bullish) };
}
