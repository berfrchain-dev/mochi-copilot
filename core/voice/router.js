// Who answers, and how much it costs. Jimo has four voices, cheapest first:
//   reflex   rules over the scan, the playbook and the evidence: instant, free
//   Jev      typed judgments (vibe, risk, risk play, apeable): one credit, ~3.5 s via JevStation
//   fast     a small LLM (gpt-oss-120b): chat, focus notes
//   analysis a bigger LLM (gpt-5-mini), with the picture when it helps: research briefs, hardscans,
//            and a model-written take only when the router below says it is worth it
// Immediate answers (a hover, a page opened) come from the reflex at once and from Jev seconds
// later. The analysis model is the exception, not the default: it writes the take of an open
// page only when Jev cannot settle it, or when the token's story is unknown and the picture is
// the story. Every decision is logged ([router]) so the cut can be tuned on real data.
//
// Jev is also calibrated: a FUD it gives without a hard fact under it is downgraded (a wrong
// FUD kicks the owner out of a good trade), a hard fact from the evidence always wins, and its
// track record is learned from the graded outcomes (jev-memory.json).
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "jev-memory.json");
const MIN_CASES = 8;
let memory = null;
function load() { if (memory) return memory; memory = readJson(FILE, null) || { graded: 0, apeable: {}, vibe: {} }; memory.apeable ||= {}; memory.vibe ||= {}; return memory; }
const apeBucket = a => (a == null ? null : a >= 0.6 ? "hi" : a <= 0.3 ? "lo" : "mid");
const rate = (slot, key) => (slot && slot.n >= MIN_CASES ? slot[key] / slot.n : null);

// does Jev's "apeable" mean anything yet? (win rate of its confident yes after enough grades)
export function jevTrust() {
  const m = load(), hi = m.apeable.hi, lo = m.apeable.lo;
  const hiWin = rate(hi, "won"), loLoss = rate(lo, "lost");
  return { hiWin, loLoss, trusted: hiWin == null ? null : hiWin >= 0.4, graded: m.graded };
}

// Jev's judgment, made honest: the evidence decides FUD, Jev never invents it
export function calibrate(card, judgment) {
  if (!judgment) return judgment;
  const j = { ...judgment };
  const ev = card?.evidence || null;
  const hardFud = ev?.mood === "fud";
  if (hardFud && j.vibe !== "fud") { j.vibe = "fud"; j.vibeConfidence = Math.max(j.vibeConfidence || 0, 0.6); j.calibrated = "evidence fud"; }
  else if (!hardFud && j.vibe === "fud" && (ev?.pressure ?? 0) < (ev?.thresholds?.fud ?? 35) / 2) { j.vibe = "meh"; j.calibrated = "fud without a base"; }
  // a confident "apeable" from a Jev whose confident yeses have been losing is not a hype
  const t = jevTrust();
  if (j.vibe === "hype" && t.trusted === false && (j.apeable ?? 0) >= 0.6) { j.vibe = "meh"; j.calibrated = `apeable won ${Math.round(t.hiWin * 100)}% so far`; }
  return j;
}

// the open-page take: Jev settles it, or the analysis model writes it (with the picture or not)
export function decideTake({ card, judgment, focused, allowModel, hasProvider }) {
  if (!focused) return { model: false, image: false, why: "hover: reflex + Jev" };
  if (!allowModel || !hasProvider) return { model: false, image: false, why: "model takes off" };
  const call = card?.entry?.call || "";
  const entryCall = /APE|WAIT DIP/.test(call);
  const loreKnown = !!(card?.research?.brief?.what || card?.research?.x?.bio || (card?.description || "").length >= 60);
  if (!judgment) return { model: true, image: !loreKnown, why: "no Jev judgment" };
  const conf = judgment.vibeConfidence ?? 0, ape = judgment.apeable;
  const coinFlip = ape != null && ape > 0.35 && ape < 0.65;
  if (entryCall && (conf < 0.45 || coinFlip)) return { model: true, image: !loreKnown, why: `Jev unsure on a ${call} (vibe ${Math.round(conf * 100)}%, apeable ${ape == null ? "?" : Math.round(ape * 100) + "%"})` };
  if (!loreKnown && entryCall) return { model: true, image: true, why: `${call} with an unknown story: the picture is the lore` };
  return { model: false, image: false, why: `Jev settled it (vibe ${judgment.vibe} ${Math.round(conf * 100)}%, call ${call || "?"})` };
}

// a final grade teaches how Jev's judgment did
export function learnJev(judgment, { pnlPct, rugged }) {
  if (!judgment) return null;
  const m = load();
  const lost = !!rugged || (pnlPct != null && pnlPct <= -30), won = !rugged && pnlPct != null && pnlPct >= 20;
  const add = (table, key) => { if (!key) return; const s = table[key] ||= { n: 0, won: 0, lost: 0 }; s.n++; if (won) s.won++; if (lost) s.lost++; };
  add(m.apeable, apeBucket(judgment.apeable));
  add(m.vibe, judgment.vibe);
  m.graded++;
  try { writeText(FILE, JSON.stringify(m)); } catch { /* memory stays in RAM */ }
  return { won, lost, graded: m.graded };
}

export function jevSummary() { const m = load(); return { graded: m.graded, apeable: m.apeable, vibe: m.vibe, trust: jevTrust() }; }
