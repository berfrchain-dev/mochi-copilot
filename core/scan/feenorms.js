// What a normal launch pays in fees, learned from every launch Jimo samples: the share of its
// transactions that paid a priority fee or a Jito tip. Real traders on Axiom / Photon / GMGN pay
// one; bots on their own node pay the base fee and nothing else. A launch is "no-fee" when it sits
// in the bottom tenth of what Jimo has seen (relative, never a fixed cut once it has a sample).
// Stored in fee-norms.json (the last 400 launches).
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "fee-norms.json");
const KEEP = 400, MIN_SAMPLE = 30, FALLBACK_CUT = 15;   // before 30 launches: under 15% paying is no-fee
let norms = null, dirty = 0;
const load = () => (norms ||= readJson(FILE, null) || { samples: [] });

export function noteLaunchFees(payingPct) {
  if (payingPct == null || !Number.isFinite(payingPct)) return;
  const n = load(); n.samples.push(Math.round(payingPct)); if (n.samples.length > KEEP) n.samples.splice(0, n.samples.length - KEEP);
  if (++dirty >= 10) { dirty = 0; try { writeText(FILE, JSON.stringify(n)); } catch { /* the next ten */ } }
}
// the paying share under which a launch is among the cheapest tenth
export function lowFeeCut() {
  const s = [...load().samples].sort((a, b) => a - b);
  if (s.length < MIN_SAMPLE) return FALLBACK_CUT;
  return Math.max(3, s[Math.floor(s.length * 0.1)]);
}
export function _reset(samples = []) { norms = { samples: [...samples] }; dirty = 0; }
