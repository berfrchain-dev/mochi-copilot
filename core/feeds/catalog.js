// The launch catalog: names and tickers of recent launches, so a word read off the screen (by
// OCR, or a row without an address) can be turned into a mint. Fed by the PumpPortal feed in
// catalog mode (names only, nothing is scanned) and by every token the scanner meets.
// DexScreener's search is the fallback for anything older than the catalog's window.
import { dexscreener, jupSearch } from "../scan/market.js";

const WINDOW_MS = 6 * 60 * 60 * 1000;
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
function levenshtein(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}

export class Catalog {
  constructor() { this.bySymbol = new Map(); this.byName = new Map(); this.count = 0; this.searchCache = new Map(); }
  add(token) {
    if (!token?.mint) return;
    const entry = { mint: token.mint, name: token.name || null, symbol: token.symbol || null, at: Date.now(), platform: token.platform || null };
    const s = norm(token.symbol), n = norm(token.name);
    if (s) { const list = this.bySymbol.get(s) || []; if (!list.some(e => e.mint === entry.mint)) { list.push(entry); this.bySymbol.set(s, list); } }
    if (n && n !== s) { const list = this.byName.get(n) || []; if (!list.some(e => e.mint === entry.mint)) { list.push(entry); this.byName.set(n, list); } }
    this.count++;
    if (this.count % 500 === 0) this.prune();
  }
  prune() {
    const cut = Date.now() - WINDOW_MS;
    for (const map of [this.bySymbol, this.byName]) for (const [k, list] of map) { const kept = list.filter(e => e.at >= cut); if (kept.length) map.set(k, kept); else map.delete(k); }
  }
  // the newest launch with this ticker or name
  lookup(word) {
    const k = norm(word);
    if (k.length < 2) return null;
    const list = this.bySymbol.get(k) || this.byName.get(k);
    if (!list?.length) return null;
    return list[list.length - 1];
  }
  // how many launches carried this ticker or name in the last hour: a wave, or a farm
  wave(word) {
    const k = norm(word); if (k.length < 2) return 0;
    const cut = Date.now() - 3600000;
    const seen = new Set();
    for (const list of [this.bySymbol.get(k) || [], this.byName.get(k) || []]) for (const e of list) if (e.at >= cut) seen.add(e.mint);
    return seen.size;
  }
  // several words from one line of screen text: the first that is a known ticker or name,
  // tickers first because they are the most distinctive thing on a row. Exact first; then
  // what OCR does to a ticker: junk glued to the front ("7X.BRASIL22"), one wrong letter.
  match(words, { mcapUsd = null } = {}) {
    for (const w of words) { const hit = this.lookup(w); if (hit) return { ...hit, word: w }; }
    const cut = Date.now() - 3 * 3600000;
    const best = { score: 0, hit: null };
    for (const w of words) {
      const k = norm(w); if (k.length < 4) continue;
      for (const map of [this.bySymbol, this.byName]) for (const [key, list] of map) {
        if (key.length < 4) continue;
        let score = 0;
        if (k.endsWith(key) || k.includes(key)) score = key.length / k.length;            // junk glued on
        else if (key.includes(k)) score = k.length / key.length;                             // a piece of it
        else if (Math.abs(key.length - k.length) <= 1 && k.length >= 5 && levenshtein(k, key) <= 1) score = 0.9;
        if (score < 0.6) continue;
        const fresh = list.filter(e => e.at >= cut); if (!fresh.length) continue;
        const e = fresh[fresh.length - 1];
        if (score > best.score) best.hit = { ...e, word: w, fuzzy: key }, best.score = score;
      }
    }
    return best.hit;
  }
  // The same ticker is launched many times in a wave (eight "Furrari" in fifteen minutes):
  // `mcapUsd` (from a tab title like "FURRARI ↑ $35K") picks the one on your screen. Jupiter
  // first (live mcap and holders for every candidate), DexScreener as the fallback.
  // prefix: the word is the start of the name (a tab title cut short), and with a market cap the
  // candidate has to be within 0.4x..2.5x of it: a wrong token is worse than none
  async search(word, { mcapUsd = null, fresh = true, maxAgeMs = 14 * 86400000, prefix = false } = {}) {
    const k = norm(word);
    if (k.length < 2) return null;
    if (prefix) return this.searchPrefix(k, word, mcapUsd);
    const key = `${k}|${mcapUsd ? Math.round(Math.log10(mcapUsd) * 6) : ""}|${maxAgeMs}`;
    if (this.searchCache.has(key)) return this.searchCache.get(key);
    const cutJ = fresh ? Date.now() - maxAgeMs : 0;
    // exact ticker or name; or, for a word OCR may have smudged, a ticker it contains / that
    // contains it (4+ letters) or one letter away
    const near = (s, t) => { const a = norm(s); if (!a || a.length < 4) return false; return a === t || (t.length >= 4 && (t.includes(a) || a.includes(t))) || (t.length >= 5 && Math.abs(a.length - t.length) <= 1 && levenshtein(a, t) <= 1); };
    const all = await jupSearch(word).catch(() => []);
    let jup = all.filter(t => (norm(t.symbol) === k || norm(t.name) === k) && (t.createdAt || 0) >= cutJ);
    if (!jup.length) jup = all.filter(t => (near(t.symbol, k) || near(t.name, k)) && (t.createdAt || 0) >= cutJ);
    if (jup.length) {
      const scoreJ = t => (mcapUsd && t.mcapUsd ? -Math.abs(Math.log(t.mcapUsd / mcapUsd)) : -5) + Math.min(0.5, (t.holders || 0) / 1000) - (Date.now() - (t.createdAt || 0)) / 86400000 / 200;
      const best = jup.sort((a, b) => scoreJ(b) - scoreJ(a))[0];
      const hit = { mint: best.mint, name: best.name, symbol: best.symbol, at: best.createdAt || 0, mcapUsd: best.mcapUsd, holders: best.holders, launchpad: best.launchpad, candidates: jup.length, word };
      this.searchCache.set(key, hit); if (this.searchCache.size > 2000) this.searchCache.delete(this.searchCache.keys().next().value);
      return hit;
    }
    const r = await dexscreener.getJson(`${dexscreener.DEX}/latest/dex/search?q=${encodeURIComponent(word)}`, 2500);
    // an exact ticker or name, launched in the last two weeks: what a Pulse card can be
    const cut = fresh ? Date.now() - 14 * 86400000 : 0;
    const pairs = (r?.pairs || []).filter(p => p.chainId === "solana" && (norm(p.baseToken?.symbol) === k || norm(p.baseToken?.name) === k) && (p.pairCreatedAt || 0) >= cut);
    const score = p => mcapUsd && (p.marketCap || p.fdv) ? -Math.abs(Math.log((p.marketCap || p.fdv) / mcapUsd)) : -(Date.now() - (p.pairCreatedAt || 0)) / 86400000 / 100;
    const best = pairs.sort((a, b) => score(b) - score(a))[0];
    const hit = best ? { mint: best.baseToken.address, name: best.baseToken.name, symbol: best.baseToken.symbol, at: best.pairCreatedAt || 0, mcapUsd: best.marketCap || best.fdv || null, word } : null;
    if (hit) { this.searchCache.set(key, hit); if (this.searchCache.size > 2000) this.searchCache.delete(this.searchCache.keys().next().value); }
    return hit;
  }
  // the start of a name, from Jupiter and DexScreener together, the market cap as the judge
  async searchPrefix(k, word, mcapUsd) {
    const within = v => !mcapUsd || !v || (v / mcapUsd >= 0.4 && v / mcapUsd <= 2.5);
    const starts = s => norm(s).startsWith(k);
    const [jup, dex] = await Promise.all([jupSearch(word).catch(() => []), dexscreener.getJson(`${dexscreener.DEX}/latest/dex/search?q=${encodeURIComponent(word)}`, 2500).catch(() => null)]);
    const cands = [];
    for (const t of jup) if ((starts(t.symbol) || starts(t.name)) && within(t.mcapUsd)) cands.push({ mint: t.mint, name: t.name, symbol: t.symbol, at: t.createdAt || 0, mcapUsd: t.mcapUsd, holders: t.holders, launchpad: t.launchpad, src: "jup" });
    for (const p of dex?.pairs || []) if (p.chainId === "solana" && (starts(p.baseToken?.symbol) || starts(p.baseToken?.name)) && within(p.marketCap || p.fdv)) cands.push({ mint: p.baseToken.address, name: p.baseToken.name, symbol: p.baseToken.symbol, at: p.pairCreatedAt || 0, mcapUsd: p.marketCap || p.fdv || null, src: "dex" });
    if (!cands.length) return null;
    const score = c => (mcapUsd && c.mcapUsd ? -Math.abs(Math.log(c.mcapUsd / mcapUsd)) : -3) + (norm(c.symbol).startsWith(k) ? 0.3 : 0);
    const best = cands.sort((a, b) => score(b) - score(a))[0];
    return { ...best, word, candidates: cands.length, prefix: true };
  }
}
