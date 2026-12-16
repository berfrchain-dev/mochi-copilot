// The ruggers Jimo saw at work: every rug the tape caught (a sell that ate the pool) is kept with
// its dev, the wallet that dumped and the wallets that fed it. The next token of any of them is
// flagged the moment its page opens. Stored in ruggers.json (the last 500 rugs); the wallets are
// also tagged "rugger" in the wallet book, so every alert that names them says what they are.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "ruggers.json");
let list = null, bogus = [];
// A rug whose bite was over 100% of the pool never happened: it is a size read in the wrong unit
// (the $SCAT "4,247 SOL" of 2026-10-10, a price in the pair's quote token taken as SOL). Such
// entries are dropped on load, and healBook() takes back the rugger tags they gave.
const load = () => {
  if (list) return list;
  const all = readJson(FILE, []) || [];
  bogus = all.filter(r => r.bite > 1.02); list = all.filter(r => !(r.bite > 1.02));
  if (bogus.length) try { writeText(FILE, JSON.stringify(list, null, 1)); } catch { /* dropped in memory */ }
  return list;
};
export function healBook(book, log = () => {}) {
  load();
  let n = 0;
  for (const r of bogus) {
    const note = `rugged $${r.symbol} `;
    for (const w of new Set([r.dev, r.dumper, r.main, ...(r.feeders || [])].filter(Boolean))) {
      const l = book?.labels?.[w];
      if (!l || l.source !== "jimo" || !String(l.note || "").startsWith(note)) continue;   // only what that rug wrote
      const tags = (l.tags || []).filter(t => t !== "rugger");
      if (!tags.length && !l.name && !l.twitter) book.unlabel(w); else { book.labels[w] = { ...l, tags, note: null }; book.save?.(true); }
      n++;
    }
    log(`[ruggers] dropped an impossible rug on $${r.symbol} (bite ${Math.round(r.bite * 100)}% of the pool): ${n} wrong rugger tag(s) taken back`);
  }
  bogus = [];
  return n;
}

export function recordRug(entry) {
  const l = load();
  if (l.some(r => r.mint === entry.mint && Date.now() - r.at < 3600000)) return false;   // one rug per token
  l.push({ at: Date.now(), ...entry }); if (l.length > 500) l.splice(0, l.length - 500);
  try { writeText(FILE, JSON.stringify(l, null, 1)); } catch { /* kept in memory */ }
  return true;
}
// the rugs a wallet took part in, newest first
export function rugsBy(address) {
  if (!address) return [];
  return load().filter(r => r.dev === address || r.dumper === address || (r.feeders || []).includes(address)).sort((a, b) => b.at - a.at);
}
export function _reset() { list = []; bogus = []; }
export function _reload() { list = null; bogus = []; }
