// Is a group of top holders really one hand? A group is first found by its funding (one funder,
// or wallets born in the same two minutes); then every piece of evidence is weighed:
//   sameFunder      one funder that is not an exchange sent them their first SOL
//   boughtTogether  they bought the token in the same block (or the next one): a Jito bundle
//   bornTogether    their first SOL arrived in the same two minutes
//   freshForIt      born less than an hour before their first buy of this token
//   evenSizes       they hold near-equal bags: one supply split by one hand
//   exchangeFunded  most of them were funded by a high-traffic wallet (an exchange): counts against
// Copy traders that follow a good wallet buy seconds after it, but with old wallets, their own
// funding and uneven sizes: they score low and never make an alert. Only "confirmed" and
// "likely" groups are hands the tape watches; a "weak" group is shown, never alerted.
//
// Learned (bundle-memory.json): when a hand's wallets then sell, the tape reports whether they
// sold together (two or more within two minutes) or one alone; each signal's weight follows how
// often the groups that carried it really moved together. No fixed truth: the evidence earns it.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "bundle-memory.json");
const BASE = { sameFunder: 2, boughtTogether: 2, bornTogether: 1, freshForIt: 1, evenSizes: 1 };
const AGAINST = { exchangeFunded: -1 };
const MIN_CASES = 8;
let memory = null;
function load() { if (memory) return memory; memory = readJson(FILE, null) || { groups: 0, signals: {} }; memory.signals ||= {}; return memory; }
function save() { try { writeText(FILE, JSON.stringify(memory, null, 1)); } catch { /* the next lesson */ } }

// a signal's weight now: its base, scaled by how often groups carrying it really sold together
export function weightOf(signal) {
  const base = BASE[signal] ?? AGAINST[signal] ?? 0;
  if (base <= 0) return base;
  const s = load().signals[signal];
  if (!s || s.n < MIN_CASES) return base;
  const rate = s.together / s.n;
  return Math.round(base * Math.min(1.5, Math.max(0.25, rate / 0.5)) * 100) / 100;
}

const cv = xs => { if (xs.length < 2) return null; const m = xs.reduce((a, b) => a + b, 0) / xs.length; if (!m) return null; const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); return sd / m; };

// the evidence on one group; ctx: { fundingOf(wallet) -> {funder, fundedAt}, busy(funder) -> bool|null,
// pctOf(wallet), earlyBuys: { wallet: { slot, at } } }
export function evidenceOf(group, ctx) {
  const w = group.wallets || [];
  const f = w.map(x => ctx.fundingOf(x)).filter(Boolean);
  const funders = f.map(x => x.funder).filter(Boolean);
  const busyShare = funders.length ? funders.filter(x => ctx.busy(x) === true).length / funders.length : 0;
  const births = f.map(x => x.fundedAt).filter(Boolean).sort((a, b) => a - b);
  const buys = w.map(x => ({ w: x, b: ctx.earlyBuys?.[x] })).filter(x => x.b?.slot);
  const sharing = buys.filter(x => buys.some(y => y.w !== x.w && Math.abs(y.b.slot - x.b.slot) <= 1)).length;
  const fresh = buys.filter(x => { const born = ctx.fundingOf(x.w)?.fundedAt; return born && x.b.at && x.b.at - born >= 0 && x.b.at - born < 3600; }).length;
  const sizes = cv(w.map(x => ctx.pctOf(x)).filter(v => v > 0));
  const signals = {
    sameFunder: !!group.funder && group.funderBusy === false,
    boughtTogether: buys.length >= 2 && (sharing >= 3 || sharing / buys.length >= 0.5),
    bornTogether: births.length >= 3 && births[births.length - 1] - births[0] <= 120,
    freshForIt: buys.length >= 2 && fresh / buys.length >= 0.5,
    evenSizes: w.length >= 3 && sizes != null && sizes < 0.35,
    exchangeFunded: busyShare >= 0.5,
  };
  // born together means little when an exchange funded them: anyone withdraws in the same minute
  if (signals.exchangeFunded) signals.bornTogether = false;
  const on = Object.keys(signals).filter(k => signals[k]);
  const score = Math.round(on.reduce((s, k) => s + weightOf(k), 0) * 100) / 100;
  const confidence = score >= 3 ? "confirmed" : score >= 2 ? "likely" : "weak";
  const words = { sameFunder: "one funder", boughtTogether: `${sharing} bought in the same block`, bornTogether: "born the same 2 min", freshForIt: "fresh wallets made for it", evenSizes: "near-equal bags", exchangeFunded: "funded by an exchange" };
  return { confidence, score, signals: on, why: on.map(k => words[k]).join(", ") || "funding timing only" };
}

// the tape's report on a hand once its sells are over: did they move together
export function learnGroup(signals, together) {
  if (!signals?.length) return;
  const m = load(); m.groups++;
  for (const k of signals) { const s = (m.signals[k] ||= { n: 0, together: 0 }); s.n++; if (together) s.together++; }
  save();
}
export function bundleMemory() { const m = load(); return { groups: m.groups, weights: Object.fromEntries(Object.keys({ ...BASE, ...AGAINST }).map(k => [k, { weight: weightOf(k), ...(m.signals[k] || { n: 0, together: 0 }) }])) }; }
export function _reset() { memory = { groups: 0, signals: {} }; }
