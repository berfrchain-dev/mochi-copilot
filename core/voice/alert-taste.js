// The owner's 👍 / 👎 on Jimo's alerts, kept per kind of alert (a tag: "episode:dump",
// "tape:sell:red", "panic", "advisor"...). An alert kind the owner keeps calling useless gets
// quieter: it needs one more step of evidence before it speaks. Nothing is ever muted for good:
// the cut is relative (share of 👎 over enough votes), likes pull it back, and a red alert (a
// dev dump, a rug) always keeps its first word. Stored in alert-taste.json.
// A lesson (core/voice/lessons.js) may also mute one kind of alert on ONE token, for a week:
// the owner explained that this alert on this token was noise (a pool vault read as a whale).
// The same exceptions hold: the callers never let a mute silence a red line or the dev selling.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "alert-taste.json");
const MIN_VOTES = 5;      // below this, one grumpy click says nothing
const QUIET_AT = 0.7;     // share of 👎 that makes a kind of alert wait for more evidence
let memory = null;
const MUTES_KEPT = 300;
// the alert kinds (same list as core/index.js): a 👍 / 👎 on one of them teaches alert taste
export const ALERT_KINDS = new Set(["alert", "warn", "panic", "rug", "dip", "tape", "hype", "sell"]);
function load() { if (memory) return memory; memory = readJson(FILE, null) || { votes: 0, tags: {} }; memory.tags ||= {}; memory.mutes ||= {}; return memory; }
function save() { try { writeText(FILE, JSON.stringify(memory, null, 1)); } catch { /* the next vote */ } }

// one vote; recent votes weigh more (each old vote fades by 5% per new one on the same tag)
export function voteAlert(tag, good) {
  if (!tag) return null;
  const m = load(), t = (m.tags[tag] ||= { good: 0, bad: 0, n: 0, last: 0 });
  t.good *= 0.95; t.bad *= 0.95;
  if (good) t.good += 1; else t.bad += 1;
  t.n += 1; t.last = Date.now(); m.votes += 1;
  save();
  return tasteOf(tag);
}
export function tasteOf(tag) {
  const t = load().tags[tag];
  if (!t) return { tag, n: 0, badShare: null, quiet: false };
  const w = t.good + t.bad, badShare = w ? t.bad / w : null;
  return { tag, n: t.n, badShare: badShare == null ? null : Math.round(badShare * 100) / 100, quiet: t.n >= MIN_VOTES && badShare >= QUIET_AT };
}
// one kind of alert on one token, quiet until `ms` from now (a lesson's bounded effect)
export function muteAlert(tag, mint, ms = 7 * 86400000) {
  if (!tag || !mint) return null;
  const m = load(), now = Date.now();
  for (const [k, until] of Object.entries(m.mutes)) if (until < now) delete m.mutes[k];
  m.mutes[`${tag}@${mint}`] = now + ms;
  const keys = Object.keys(m.mutes); if (keys.length > MUTES_KEPT) for (const k of keys.slice(0, keys.length - MUTES_KEPT)) delete m.mutes[k];
  save();
  return { tag, mint, until: now + ms };
}
export const mutedOn = (tag, mint) => !!tag && !!mint && (load().mutes[`${tag}@${mint}`] || 0) > Date.now();
// true when the owner has said, enough times, that this kind of alert is noise, or explained
// that it is on this token
export const alertQuiet = (tag, mint = null) => !!tag && (tasteOf(tag).quiet || mutedOn(tag, mint));
export function alertTaste() { const m = load(), now = Date.now(); return { votes: m.votes, tags: Object.keys(m.tags).map(tasteOf).sort((a, b) => b.n - a.n), mutes: Object.entries(m.mutes).filter(([, u]) => u > now).map(([k, until]) => ({ key: k, until })) }; }
export function _reset() { memory = { votes: 0, tags: {}, mutes: {} }; }
