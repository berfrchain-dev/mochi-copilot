// Every body the graded log was written with, so any row can be read into today's body by sense
// name. Bodies before jimo-spec/2 are rebuilt from the v1 list: each one inserted its new senses
// before `stage`, and the widths of the log (103 ... 156) match these steps one to one.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";
import { SENSES, SPEC_ID } from "./spec.js";

const V1 = [
  ["narrative.score", 3], ["narrative.meta", 8], ["narrative.flags", 6], ["narrative.heat", 3], ["narrative.history", 3],
  ["chain.authority", 3], ["chain.top10", 3], ["chain.dev", 3], ["chain.bundle", 3], ["chain.snipers", 3], ["chain.buyers100", 3],
  ["chain.buyRatio", 3], ["chain.speed100", 3], ["chain.rug", 3], ["market.mcap", 3], ["market.liq", 3], ["market.age", 3],
  ["market.vol5m", 3], ["market.chg5m", 3], ["market.holders", 3], ["social.twitter", 4], ["social.website", 4], ["social.github", 3],
  ["social.telegram", 1], ["social.xhistory", 3], ["social.xreuse", 1], ["dev.launches", 3], ["dev.history", 3], ["dev.age", 3],
  ["source.platform", 5], ["source.feed", 3], ["needs", 12], ["state.recentPnl", 3], ["state.streak", 3], ["market.pulse", 3],
  ["market.organic", 3], ["holders.earlyIn", 3], ["holders.clusters", 3], ["holders.mature", 1], ["wallets.smart", 3], ["wallets.kol", 3],
  ["wallets.farmer", 3], ["entry.phase", 6], ["entry.conviction", 3], ["entry.people", 3], ["stage", 3],
];
// newest first: what each earlier body did not have yet
const STEPS = [["entry.phase", "entry.conviction", "entry.people"], ["wallets.smart", "wallets.kol", "wallets.farmer"],
  ["holders.earlyIn", "holders.clusters", "holders.mature"], ["market.organic"], ["market.pulse"],
  ["social.xhistory", "social.xreuse", "dev.launches", "dev.history", "dev.age"], ["narrative.heat", "narrative.history"]];

const width = layout => layout.reduce((n, [, size]) => n + size, 0);
export const LEGACY = (() => {
  const out = { 156: V1 };
  let layout = V1;
  for (const step of STEPS) { layout = layout.filter(([name]) => !step.includes(name)); out[width(layout)] = layout; }
  return out;
})();

export const CURRENT = SENSES.map(s => [s.name, s.size]);
const FILE = () => path.join(CONFIG.dataDir, "spec-layouts.json");

// Bodies from jimo-spec/2 on are registered by id the first time they run.
export function registered() {
  let known = {};
  try { known = JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch { /* none yet */ }
  if (JSON.stringify(known[SPEC_ID]) !== JSON.stringify(CURRENT)) {
    known[SPEC_ID] = CURRENT;
    try { fs.writeFileSync(FILE(), JSON.stringify(known)); } catch { /* read-only home: the current body is still known */ }
  }
  return known;
}

// A logged observation in today's body, or null when its body is unknown. A sense today's body
// has but the row's did not stays at zero (unknown); a sense it no longer has is dropped.
export function toCurrent(obs, spec = null, known = registered()) {
  if (!Array.isArray(obs)) return null;
  const layout = (spec && known[spec]) || (!spec && LEGACY[obs.length]) || null;
  if (!layout || width(layout) !== obs.length) return null;
  const at = {}; let i = 0;
  for (const [name, size] of layout) { at[name] = [i, size]; i += size; }
  const out = []; 
  for (const [name, size] of CURRENT) {
    const from = at[name];
    for (let k = 0; k < size; k++) out.push(from && from[1] === size ? obs[from[0] + k] : 0);
  }
  return out;
}
