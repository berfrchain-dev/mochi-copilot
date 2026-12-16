// The wallet book: who is behind the wallets a token's holders and early buyers are.
//
// Three layers, strongest first:
//   labels      what you (or a list you import) say about a wallet: name, KOL handle, tags
//               (kol, smart, farmer, bundler, sniper, insider, dev, cabal, whale) and a note.
//               "Cupsey: huge PnL but a farmer" lives here. Imported from JSON / CSV, or set
//               from the panel.
//   gmgn        GMGN's own tags for a wallet (kol / smart_degen / renowned, X handle), pulled
//               with your GMGN API key when a token is scanned and cached.
//   reputation  what this Jimo has learned itself: every graded token writes on the wallets
//               that bought it early or held the top. Many early buys that rugged = farmer /
//               bundler behaviour; early buys that ran = smart. Grows with every token graded.
//   discovery   Wallet Discovery (core/scan/discovery.js, the "walletDiscovery" setting): the
//               wallets of the tokens you watch, judged on their own positions. Good ones get a
//               name (found + smart); washed-up ones (printed before, bleed lately) and wash
//               traders (PnL from self-trades, round trips, their own launches) are called out.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";
import { metricsOf, cohortOf, classify, qualityOf, judgeHistory, cutsOf, middleOf, postRecord, stillPrinting, calibrate } from "./discovery.js";
import { CONDUCT } from "../collection/conduct.js";

export const TAGS = ["kol", "smart", "farmer", "washtrader", "bundler", "sniper", "insider", "dev", "cabal", "whale", "bot", "exchange", "fresh", "tracked", "devcircle", "superalpha", "alpha", "normal", "rugger", "sidewallet", "washed", "found", "vanish"];
// "vanish": an account of Vanish's private execution (a trading or deposit account, core/scan/flows.js):
// custody shared by many traders, never a person, never a main fed by sides
// the grades the owner gives traders in the preset, strongest first (one wallet shows its strongest);
// "found" is a good wallet Jimo discovered itself, "washed" one that printed and bleeds now,
// "washtrader" one whose PnL is self-trades, "sidewallet" one that feeds a main wallet
export const GRADES = ["superalpha", "alpha", "rugger", "farmer", "washtrader", "kol", "whale", "insider", "bundler", "sniper", "cabal", "sidewallet", "exchange", "bot", "dev", "washed", "found", "normal"];
const USER_SOURCES = new Set(["owner", "tracker", "import", "preset"]);
export const DISCOVERY_SOURCE = "jimo-discovery";
const CLASS_TAGS = { good: ["found", "smart"], washed: ["washed"], washtrader: ["washtrader"], bot: ["bot"], insider: ["insider"] };
const GRADE_MS = 15 * 60000, LATE_MS = 10 * 60000;   // a buy is graded 15 min later; a price read 10 min past that grades another horizon
const DUST_SOL = 0.001;     // the tape's own line (core/tape.js parse): under it a sell moved no SOL
const BASE_FEE = 5000;      // lamports: the protocol's signature fee, nothing paid on top
const KEEP = { wallets: 6000, positions: 40, holds: 20, queue: 5000, mints: 400, rets: 300, history: 2000 };
const HISTORY = { perHour: 20, ttl: 24 * 3600000, retry: 3600000 };
// numbers in the ledger keep six significant digits (prices are tiny, SOL sizes are not)
const tidy = (k, v) => (typeof v === "number" && !Number.isInteger(v) && Number.isFinite(v) ? Number(v.toPrecision(6)) : v);
const fresh = at => ({ name: null, seen: 0, buys: 0, sells: 0, buySol: 0, sellSol: 0, early: 0, scalps: 0, wins: 0, losses: 0, big: 0, tips: 0, lowFee: 0, readTx: 0, holds: [], maxPct: 0, tokens: {}, first: at, last: at });
// an entry read back from disk, whatever version wrote it: the flattened human export of old
// (tokens a count, the fee and hold fields missing) loads as counters with no positions
function sanitize(j) {
  if (!j || typeof j !== "object") return null;
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0), when = v => (typeof v === "string" ? Date.parse(v) || Date.now() : n(v) || Date.now());
  const out = { ...fresh(when(j.first)), ...j };
  for (const k of ["seen", "buys", "sells", "buySol", "sellSol", "early", "scalps", "wins", "losses", "big", "tips", "lowFee", "readTx", "maxPct"]) out[k] = n(j[k]);
  out.tokens = j.tokens && typeof j.tokens === "object" && !Array.isArray(j.tokens) ? j.tokens : {};
  out.holds = Array.isArray(j.holds) ? j.holds.filter(Number.isFinite) : [];
  out.first = when(j.first); out.last = when(j.last);
  delete out.verdict; delete out.lastTokens; delete out.preset; delete out.quality;
  return out;
}
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// one position per wallet and token: tokens in by buy or transfer, out by sell or transfer
const position = (symbol, at) => ({ symbol, at, firstBuyAt: null, firstSellAt: null, buys: 0, sells: 0, buySol: 0, sellSol: 0, pct: 0, bought: 0, received: 0, sold: 0, sent: 0, fedCost: 0, fedUnpriced: 0, fedFrom: null, soldShare: null, holdMs: null, entryAgeMin: null, entryMcap: null, flags: {}, grade: null });
const shareOut = t => { const inQty = (t.bought || 0) + (t.received || 0); return inQty > 0 ? Math.round(Math.min(1, ((t.sold || 0) + (t.sent || 0)) / inQty) * 1000) / 1000 : null; };
const ago = at => { const h = (Date.now() - at) / 3600000; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`; };

// a small CSV reader: quoted fields may hold commas and doubled quotes
function parseCsv(text) {
  const rows = []; let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim()));
}
const csvField = v => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// Tags read off the name a tracker gave a wallet ("CUPSEY BUNDLE1", "Marcel Insider", "K9 MM2"):
// what the owner already knew when he named it. A plain name is simply a wallet he tracks.
export function inferTags(name) {
  const n = String(name || "").toLowerCase();
  const tags = new Set();
  if (/bundle/.test(n)) tags.add("bundler");
  if (/cabal|syndicate/.test(n)) tags.add("cabal");
  if (/insid/.test(n)) tags.add("insider");
  if (/snip/.test(n)) tags.add("sniper");
  if (/\bdev\b|dev\d*$|^dev/.test(n)) tags.add("dev");
  if (/whale|baleia/.test(n)) tags.add("whale");
  if (/\bbot\b|\bmm\d*\b|dexbot|dex bot/.test(n)) tags.add("bot");
  if (/farm/.test(n)) tags.add("farmer");
  if (/\bkol\b/.test(n)) tags.add("kol");
  if (/alpha|smart|\bgood\b|pnl|\bwr\b|winrate|profit|printer|goat/.test(n)) tags.add("smart");
  if (/exchange|binance|mexc|coinbase|okx|bybit|kraken/.test(n)) tags.add("exchange");
  if (/cupsey/.test(n)) { tags.add("kol"); tags.add("farmer"); }
  if (/rug|nuker|trap|danger|cuidado|rapist|ruim|unprofitable|useless/.test(n)) tags.add("farmer");
  if (!tags.size) tags.add("tracked");
  return [...tags];
}
import { readJson, writeText, writeTextAsync } from "../util/store.js";
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export class WalletBook {
  // discovery: a getter for the "walletDiscovery" setting (the book never reads settings itself);
  // priceOf: the price read for the 15-min grades (core/scan/market.js priceNow by default);
  // historyOf: the deep check's read of one wallet's own swaps (null turns the check off);
  // home: the data folder (tests and dry runs point it elsewhere);
  // onChange: told when Discovery names or reclassifies a wallet ({ changed, feed }), for the card's feed
  constructor({ discovery = () => true, priceOf = null, historyOf, home = CONFIG.dataDir, log = console.log, onChange = null } = {}) {
    this.onChange = onChange; this.learn = {};
    this.files = { book: path.join(home, "wallets.json"), preset: path.join(home, "wallet-preset.csv"), judgment: path.join(home, "wallet-judgment.json"), ledger: path.join(home, "wallet-ledger.json") };
    this.discoveryOn = () => { try { return discovery() !== false; } catch { return true; } };
    this.priceOf = priceOf || (async mint => (await import("./market.js")).priceNow(mint));
    this.historyOf = historyOf === undefined ? (async address => (await import("./deep.js")).walletSwaps(address)) : historyOf;
    this.log = log;
    this.labels = {}; this.gmgn = {}; this.rep = {};
    Object.assign(this, readJson(this.files.book, {}));
    this.lastSave = 0;
    this.preset = {}; this.presetAt = 0; this.presetRows = 0;
    this.judgment = {}; this.judgmentDirty = false; this.relations = {}; this.discovered = {};
    this.queue = []; this.queued = new Set(); this.rets = {}; this.history = {}; this.historyHour = { at: 0, n: 0 }; this.quality = {}; this.migrated = {};
    // the raw ledger first (what observe() keeps); the human export only when no ledger exists yet
    const led = readJson(this.files.ledger, null);
    const src = led?.wallets ? led : (() => { try { return readJson(this.files.judgment, {}) || {}; } catch { return {}; } })();
    for (const [a, j] of Object.entries(src.wallets || {})) { const s = sanitize(j); if (s) this.judgment[a] = s; }
    this.relations = src.relations || {}; this.discovered = src.discovered || {};
    if (led?.wallets) { this.queue = Array.isArray(led.queue) ? led.queue : []; this.rets = led.rets || {}; this.history = led.history || {}; this.migrated = led.migrated || {}; this.learn = led.learn || {}; }
    for (const q of this.queue) this.queued.add(`${q.address}|${q.mint}`);
    this.migrate();
    this.loadPreset();
    this.armGrades();
  }
  // One-time fixes of what an older Jimo got wrong. feeBug: the tape's fast-decoded events carried
  // fee 0, so nearly every wallet read as "base fee only" and was tagged bot; those labels are
  // dropped (the new rules re-decide) and the fee counters start over on transactions read whole.
  migrate() {
    if (this.migrated.feeBug) return;
    let dropped = 0;
    for (const [a, l] of Object.entries(this.labels)) {
      if ((l.source === "jimo" || l.source === "mochi") && (l.tags || []).length === 1 && l.tags[0] === "bot" && /^bot by behaviour/.test(l.note || "")) { delete this.labels[a]; dropped++; }
    }
    for (const j of Object.values(this.judgment)) { j.lowFee = 0; j.tips = 0; j.readTx = 0; }
    this.migrated.feeBug = Date.now(); this.judgmentDirty = true;
    if (dropped) { this.save(true); this.log(`[book] dropped ${dropped} bot labels from the fee bug; Wallet Discovery re-decides them`); }
  }

  // --- the owner's preset: a CSV he edits by hand (address,name,tags,x,say,note). It wins over
  // every other source. Reloaded when the file changes; created once from the book if missing.
  get presetFile() { return this.files.preset; }
  loadPreset() {
    const PRESET = this.files.preset;
    let st; try { st = fs.statSync(PRESET); } catch { return false; }
    if (st.mtimeMs === this.presetAt) return false;
    let text; try { text = fs.readFileSync(PRESET, "utf8"); } catch { return false; }
    const rows = parseCsv(text.replace(/^\uFEFF/, ""));
    if (!rows.length) return false;
    const head = rows[0].map(h => h.trim().toLowerCase());
    const col = name => head.indexOf(name);
    const ci = { address: col("address"), name: col("name"), tags: col("tags"), x: col("x") >= 0 ? col("x") : col("twitter"), say: col("say"), note: col("note") };
    if (ci.address < 0) return false;
    const next = {}; let n = 0;
    for (const r of rows.slice(1)) {
      const address = String(r[ci.address] || "").trim(); if (!B58.test(address)) continue;
      const tags = String(ci.tags >= 0 ? r[ci.tags] || "" : "").split(/[|;]+/).map(t => t.trim().toLowerCase()).filter(t => TAGS.includes(t));
      next[address] = { name: ci.name >= 0 ? String(r[ci.name] || "").trim() || null : null, tags, twitter: ci.x >= 0 ? String(r[ci.x] || "").trim().replace(/^@/, "").replace(/^.*\/(?:x\.com|twitter\.com)\//i, "") || null : null, say: ci.say >= 0 ? String(r[ci.say] || "").trim() || null : null, note: ci.note >= 0 ? String(r[ci.note] || "").trim() || null : null };
      n++;
    }
    this.preset = next; this.presetAt = st.mtimeMs; this.presetRows = n;
    return true;
  }
  // the preset file, written once from what the book knows, for the owner to correct the tags
  exportPreset({ force = false } = {}) {
    const PRESET = this.files.preset;
    if (fs.existsSync(PRESET) && !force) return { ok: true, path: PRESET, created: false, rows: this.presetRows };
    const lines = ["address,name,tags,x,say,note"];
    const addrs = Object.keys(this.labels).sort((a, b) => (this.labels[b].name ? 1 : 0) - (this.labels[a].name ? 1 : 0) || String(this.labels[a].name || "").localeCompare(String(this.labels[b].name || "")));
    for (const a of addrs) { const l = this.labels[a]; lines.push([a, l.name || "", (l.tags || []).filter(t => t !== "tracked").join("|"), l.twitter || "", "", l.note || ""].map(csvField).join(",")); }
    fs.writeFileSync(PRESET, "\uFEFF" + lines.join("\n") + "\n");
    this.presetAt = 0; this.loadPreset();
    return { ok: true, path: PRESET, created: true, rows: addrs.length };
  }

  // --- Jimo's own judgment of traders: what each wallet did on the tokens it watched live
  // One position per wallet and token (the last 40): what it put in and took out, the share of its
  // bag sold, how long it held, how old the token was and its market cap at the entry, and the
  // grade 15 minutes after it. fee / tip are null on events decoded from the logs (nothing says
  // what they paid): the fee counters only count transactions read whole (readTx).
  observe(address, { mint, symbol = null, kind, sol = 0, early = false, at = Date.now(), name = null, tip = null, fee = null, pct = 0, tokens = null, priceUsd = null, ageMin = null, mcap = null, dev = false, linked = false, elsewhere = false, from = null, to = null, priceNative = null } = {}) {
    if (kind === "receive" || kind === "send") return this.observeTransfer(address, { mint, symbol, kind, tokens, at, from, to, priceNative, linked });
    if (!B58.test(address) || !mint || (kind !== "buy" && kind !== "sell")) return;
    sol = Number(sol) || 0;
    if (kind === "sell" && sol < DUST_SOL && !elsewhere) return;   // a sell that moved no SOL to anyone: a transfer leg, not a trade
    const j = this.judgment[address] ||= fresh(at);
    if (!j.tokens || typeof j.tokens !== "object") j.tokens = {};
    j.name = name || j.name; j.seen++; j.last = at; j.holds ||= [];
    if (fee != null) { j.readTx = (j.readTx || 0) + 1; if (tip) j.tips = (j.tips || 0) + 1; else if (fee <= BASE_FEE) j.lowFee = (j.lowFee || 0) + 1; }
    const t = j.tokens[mint] || position(symbol, at);
    t.flags ||= {}; t.symbol ||= symbol;
    const qty = Number(tokens) > 0 ? Number(tokens) : 0;
    if (kind === "buy") {
      j.buys++; j.buySol += sol; t.buys++; t.buySol += sol; t.bought = (t.bought || 0) + qty; t.pct = (t.pct || 0) + (pct || 0); j.maxPct = Math.max(j.maxPct || 0, t.pct);
      if (!t.firstBuyAt) { t.firstBuyAt = at; t.entryAgeMin = Number.isFinite(ageMin) ? Math.round(ageMin * 10) / 10 : null; t.entryMcap = Number.isFinite(mcap) ? Math.round(mcap) : null; }
      if (early) { j.early++; t.flags.early = true; } if (dev) t.flags.dev = true; if (linked) t.flags.linked = true;
      if (sol >= 5) j.big++;
    } else {
      j.sells++; j.sellSol += sol; t.sells++; t.sellSol += sol; t.sold = (t.sold || 0) + qty; t.pct = Math.max(0, (t.pct || 0) - (pct || 0));
      if (elsewhere) t.flags.elsewhere = true;
      if (t.firstBuyAt && at - t.firstBuyAt < CONDUCT.scalpMs) j.scalps++;
      if (t.firstBuyAt && !t.firstSellAt) { t.firstSellAt = at; j.holds.push(at - t.firstBuyAt); j.holds = j.holds.slice(-KEEP.holds); }
    }
    t.soldShare = shareOut(t);
    // closed: the hold is the whole position's; a round trip under a minute that made nothing is volume
    if (kind === "sell" && t.firstBuyAt && t.soldShare >= 0.9 && t.holdMs == null) {
      t.holdMs = at - t.firstBuyAt;
      if (t.soldShare >= 0.98 && t.holdMs < CONDUCT.churnMs && t.buySol > 0 && !(t.received > 0) && Math.abs(t.sellSol / t.buySol - 1) < 0.02) t.flags.quickRT = true;
    }
    if (kind === "buy" && t.soldShare != null && t.soldShare < 0.9) t.holdMs = null;   // bought back in: the position is open again
    this.keepPosition(j, mint, t);
  }
  keepPosition(j, mint, t) {
    delete j.tokens[mint]; j.tokens[mint] = t;   // the newest position last, so the oldest is the one dropped
    const keys = Object.keys(j.tokens); if (keys.length > KEEP.positions) for (const k of keys.slice(0, keys.length - KEEP.positions)) delete j.tokens[k];
    this.judgmentDirty = true;
  }
  // Tokens moved by transfer (the tape's "move" and "receive"). What a wallet RECEIVES is the
  // owner's first worry: fed by other wallets and selling the bag, it looks like a printer. The
  // tokens join the position at their worth on arrival (tokens × the SOL price then), so selling a
  // free bag is no profit; the sender is kept (its own side wallet, a cluster) for the "fed by"
  // line. Received tokens of unknown worth leave the position unpriced rather than free.
  observeTransfer(address, { mint, symbol = null, kind, tokens, at = Date.now(), from = null, to = null, priceNative = null, linked = false } = {}) {
    const qty = Number(tokens) > 0 ? Number(tokens) : 0;
    if (!B58.test(address) || !mint || !qty) return;
    const j = this.judgment[address] ||= fresh(at);
    if (!j.tokens || typeof j.tokens !== "object") j.tokens = {};
    j.last = at;
    const t = j.tokens[mint] || position(symbol, at);
    t.flags ||= {}; t.symbol ||= symbol;
    if (kind === "receive") {
      t.received = (t.received || 0) + qty; j.received = (j.received || 0) + 1;
      if (priceNative > 0) t.fedCost = (t.fedCost || 0) + qty * priceNative; else t.fedUnpriced = (t.fedUnpriced || 0) + qty;
      if (from && B58.test(from)) { const f = { ...(t.fedFrom || {}) }; f[from] = (f[from] || 0) + qty; t.fedFrom = Object.fromEntries(Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 3)); }
      if (linked || (from && this.relations[from]?.main === address)) t.flags.fedLinked = true;
    } else { t.sent = (t.sent || 0) + qty; j.sent = (j.sent || 0) + 1; }
    t.soldShare = shareOut(t);
    this.keepPosition(j, mint, t);
  }
  grade(address, { won = false, lost = false } = {}) { const j = this.judgment[address]; if (!j) return; if (won) j.wins++; else if (lost) j.losses++; this.judgmentDirty = true; }

  // --- the 15-min grade of an entry, owned by the book so it survives the tape stopping and a
  // restart (kept in the ledger). The base is the price at the buy; one price read per token
  // grades every entry due on it. What is stored is the EXCESS return: the wallet's 15-min return
  // minus the median of the other graded entries on the same token (null until three exist), so a
  // pump that lifts every buyer grades nobody up.
  queueGrade(address, { mint, at = Date.now(), priceUsd } = {}) {
    const t = this.judgment[address]?.tokens?.[mint], key = `${address}|${mint}`;
    if (!t || t.grade || !(priceUsd > 0) || this.queued.has(key)) return false;   // one grade per position: its entry
    this.queue.push({ address, mint, at, base: priceUsd }); this.queued.add(key);
    if (this.queue.length > KEEP.queue) for (const q of this.queue.splice(0, this.queue.length - KEEP.queue)) this.queued.delete(`${q.address}|${q.mint}`);
    this.judgmentDirty = true; this.armGrades();
    return true;
  }
  armGrades() {
    if (this.gradeTimer || !this.queue.length) return;
    this.gradeTimer = setInterval(() => this.runGrades().catch(error => this.log("[book] grades:", error.message)), 60000); this.gradeTimer.unref?.();
  }
  async runGrades(now = Date.now()) {
    if (this.grading) return 0;
    this.grading = true; let n = 0;
    try {
      const keep = [], due = new Map();
      for (const q of this.queue) {
        if (now - q.at > GRADE_MS + LATE_MS) { this.queued.delete(`${q.address}|${q.mint}`); continue; }   // missed (Jimo was off): not graded on another horizon
        if (now - q.at < GRADE_MS) { keep.push(q); continue; }
        if (!due.has(q.mint)) due.set(q.mint, []); due.get(q.mint).push(q);
      }
      let reads = 0;
      for (const [mint, list] of due) {
        if (reads++ >= 12) { keep.push(...list); continue; }   // the rest next minute: no burst of price reads
        const p = await this.priceOf(mint).catch(() => null);
        if (!(p?.listed && p.priceUsd > 0)) { if (p?.listed !== false) keep.push(...list); else for (const q of list) this.queued.delete(`${q.address}|${q.mint}`); continue; }
        for (const q of list) { this.applyGrade(q, p.priceUsd / q.base - 1); this.queued.delete(`${q.address}|${q.mint}`); n++; }
        this.reExcess(mint);
      }
      this.queue = keep;
      if (!this.queue.length) { clearInterval(this.gradeTimer); this.gradeTimer = null; }
      if (n) this.judgmentDirty = true;
    } finally { this.grading = false; }
    return n;
  }
  applyGrade(q, ret) {
    const list = (this.rets[q.mint] ||= []); list.push({ a: q.address, r: Math.round(ret * 10000) / 10000 });
    if (list.length > KEEP.rets) list.splice(0, list.length - KEEP.rets);
    delete this.rets[q.mint]; this.rets[q.mint] = list;   // the newest token last
    const keys = Object.keys(this.rets); if (keys.length > KEEP.mints) for (const k of keys.slice(0, keys.length - KEEP.mints)) delete this.rets[k];
    const t = this.judgment[q.address]?.tokens?.[q.mint]; if (t) t.grade = { ret15: Math.round(ret * 10000) / 10000, excess: null };
  }
  // every graded entry on a token, re-read against the others: the room grows, the excess follows
  reExcess(mint) {
    const list = this.rets[mint] || []; if (list.length < 4) return;
    for (let i = 0; i < list.length; i++) {
      const others = list.filter((_, k) => k !== i).map(e => e.r), excess = Math.round((list[i].r - median(others)) * 10000) / 10000;
      const j = this.judgment[list[i].a], t = j?.tokens?.[mint]; if (!t?.grade) continue;
      if (t.grade.excess == null) { if (excess > 0) j.wins++; else if (excess < 0) j.losses++; }   // counted once, when the room first allows it
      t.grade.excess = excess;
    }
  }

  // --- side wallets: a wallet that feeds another (a transfer of tokens, or buys right before it,
  // again and again). A transfer is proof; a co-buy becomes one after three tokens.
  link(side, main, { how = "transfer", mint = null, pct = 0 } = {}) {
    if (!B58.test(side) || !B58.test(main) || side === main) return null;
    const r = this.relations[side] || { main, how, count: 0, pct: 0, tokens: [], at: Date.now() };
    if (r.main !== main && how !== "transfer" && r.how === "transfer") return r;   // a proven main is not replaced by a co-buy guess
    r.main = main; r.how = how === "transfer" ? "transfer" : r.how === "transfer" ? "transfer" : "cobuy"; r.count++; r.pct += pct || 0; r.at = Date.now();
    if (mint && !r.tokens.includes(mint)) r.tokens = [...r.tokens, mint].slice(-10);
    this.relations[side] = r; this.judgmentDirty = true;
    return r;
  }
  // the main this wallet feeds, when proven (a transfer) or seen three times (co-buys)
  mainOf(address) { const r = this.relations[address]; return r && (r.how === "transfer" || r.tokens.length >= 3) ? r : null; }

  // --- Wallet Discovery: every wallet of the ledger read against the room this pass
  // (core/scan/discovery.js). Good ones get a name that says where the wallet was first seen and
  // what it does ("JEANPHIL-printer-01"); washed-up, wash-trading, bot and insider wallets get
  // their tag and a "why" in numbers. The owner's preset and his labels are never touched, nor a
  // rug Jimo saw itself. A found wallet that turns washed keeps its name and loses its stars.
  // Off (the setting): nothing is named, no history is read; the observation keeps running.
  discover() {
    if (!this.discoveryOn()) return [];
    const rows = [];
    for (const [a, j] of Object.entries(this.judgment)) if (j.seen >= 4) rows.push([a, j, metricsOf(j)]);
    const cohort = cohortOf(rows.map(r => r[2])), middle = middleOf(cohort), out = [], changed = [];
    // the learning: every wallet named good, held to what it did SINCE its naming (on the tokens
    // Jimo watched next) against the room's middle. The share still printing moves the good cuts.
    const posts = {}; let judged = 0, hits = 0;
    for (const [a, d] of Object.entries(this.discovered)) {
      const j = this.judgment[a]; if (!j) continue;
      const post = postRecord(j, d.at || 0), still = stillPrinting(post, middle); posts[a] = post;
      d.post = { closed: post.closed, wins: post.wins, pnlSol: Math.round(post.pnlSol * 1000) / 1000, still };
      if (still != null) { judged++; if (still) hits++; }
    }
    const before = this.learn.step || 0;
    this.learn = calibrate(this.learn, { judged, hits });
    if ((this.learn.step || 0) !== before) this.log(`[book] Wallet Discovery: ${hits} of ${judged} named wallets still print (${Math.round((this.learn.precision || 0) * 100)}%): good cuts ${this.learn.step > before ? "stricter" : "looser"} (step ${this.learn.step})`);
    const cuts = cutsOf(this.learn.step);
    const nameOf = (s, a) => this.preset[s]?.name || this.labels[s]?.name || (this.relations[s]?.main === a ? `its side wallet ${s.slice(0, 4)}…` : null);
    this.quality = {}; this.passAt = Date.now();
    for (const [a, j, m] of rows) {
      const r = this.rep[a], circle = r ? Math.max(0, ...Object.values(r.devs || {})) : 0, named = this.discovered[a];
      let v = classify(m, cohort, { circle, early: r?.early || 0, post: named ? posts[a] : null, middle, namedAgo: named ? ago(named.at || 0) : null, nameOf: s => nameOf(s, a) }, cuts);
      if (v.class) this.quality[a] = qualityOf(m, v); else if (m.graded || m.closed) this.quality[a] = qualityOf(m, v);
      if (!v.class) continue;
      const l = this.labels[a];
      if (this.preset[a] || (l && USER_SOURCES.has(l.source))) continue;   // the owner's word stands
      if (l && (l.tags || []).includes("rugger")) continue;                // a rug Jimo saw stands too
      if ((l?.tags || []).includes("exchange")) continue;                  // custody is not a trader
      // a wallet that crossed "good" is read once on its own history before it gets a name
      if (v.class === "good") {
        const h = this.historyFor(a);
        if (h === "pending") continue;
        if (h && h.ok === false) { v = { class: "washtrader", score: 1, why: h.why }; this.quality[a] = qualityOf(m, v); }
      }
      const tags = CLASS_TAGS[v.class], mine = l?.source === DISCOVERY_SOURCE || l?.source === "jimo" ? l : null;
      if (l && !mine && v.class === "good") continue;                      // a GMGN / learned tag is not replaced by a name
      if (mine && tags.every(t => mine.tags?.includes(t)) && mine.tags.length === tags.length) continue;   // said already
      if (v.class === "good" && !this.discovered[a]) {
        const first = Object.values(j.tokens)[0]?.symbol || "trench", trait = m.winRate != null && m.winRate >= 0.75 ? "printer" : j.early >= 3 ? "early" : "alpha";
        const n = Object.keys(this.discovered).length + 1;
        const name = `${String(first).replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toUpperCase() || "TRENCH"}-${trait}-${String(n).padStart(2, "0")}`;
        this.discovered[a] = { name, at: Date.now(), trait };
        out.push({ address: a, name });
      }
      if (this.discovered[a]) Object.assign(this.discovered[a], { class: v.class, excess: this.quality[a].excess, winRate: this.quality[a].winRate, why: v.why, seenAt: Date.now() });
      this.label(a, { name: this.discovered[a]?.name ?? null, tags, note: `${v.class === "good" ? "found by Jimo" : v.class}: ${v.why}`, source: DISCOVERY_SOURCE }, { save: false });
      changed.push({ address: a, class: v.class, name: this.discovered[a]?.name || null });
    }
    this.save();
    if (changed.length && this.onChange) { try { this.onChange({ changed, feed: this.feedView() }); } catch (error) { this.log("[book] discovery event:", error.message); } }
    return out;
  }
  // The deep check: one read of the wallet's own recent swaps (core/scan/deep.js walletSwaps),
  // at most 20 wallets an hour, kept a day. "pending" while it runs; null when the check is off
  // or the chain could not be read (the tape's own numbers then decide alone).
  historyFor(address) {
    if (!this.historyOf) return null;
    const h = this.history[address], now = Date.now();
    if (h && now - h.at < (h.error ? HISTORY.retry : HISTORY.ttl)) return h.error ? null : h;
    if (this.historyBusy?.has(address)) return "pending";
    if (now - this.historyHour.at > 3600000) this.historyHour = { at: now, n: 0 };
    if (this.historyHour.n >= HISTORY.perHour) return "pending";
    this.historyHour.n++; (this.historyBusy ||= new Set()).add(address);
    Promise.resolve().then(() => this.historyOf(address)).then(swaps => {
      this.history[address] = Array.isArray(swaps) ? { at: Date.now(), ...judgeHistory(swaps) } : { at: Date.now(), error: "unread" };
    }).catch(error => { this.history[address] = { at: Date.now(), error: String(error?.message || error) }; }).finally(() => {
      this.historyBusy.delete(address); this.judgmentDirty = true;
      const keys = Object.keys(this.history); if (keys.length > KEEP.history) for (const k of keys.slice(0, keys.length - KEEP.history)) delete this.history[k];
    });
    return "pending";
  }
  static scores(j) {
    const m = metricsOf(j);
    return { holdMed: m.holdMed, winRate: m.winRate, excess: m.excessMed, positions: m.positions };
  }
  static verdict(j) {
    const out = [], graded = j.wins + j.losses, trades = j.buys + j.sells, toks = Object.values(j.tokens || {});
    if (graded >= 4 && j.wins / graded >= 0.65) out.push("printer");
    if (graded >= 4 && j.losses / graded >= 0.65) out.push("exit liquidity");
    if (j.scalps >= 3 && j.scalps / Math.max(1, j.sells) >= 0.5) out.push("scalper");
    if (j.early >= 3) out.push("early bird");
    if (j.buys >= 3 && j.buySol / j.buys >= 5) out.push("size");
    if (toks.some(t => t.buys + t.sells >= 10)) out.push("churner");
    if (!out.length && trades >= 5) out.push("nothing special yet");
    return out;
  }
  judgmentOf(address) { const j = this.judgment[address]; return j ? { ...j, verdict: WalletBook.verdict(j), quality: this.discoveryOn() ? this.quality[address] || null : null } : null; }
  // Every minute (core/index.js): discovery, then two files. wallet-ledger.json is the raw state
  // the book reloads from; wallet-judgment.json the human export (flattened, never read back
  // unless no ledger exists). Both written off the main thread, never two at once.
  writeJudgment() {
    if (!this.judgmentDirty || this.writing) return false;
    this.judgmentDirty = false;
    this.discover();
    const all = Object.entries(this.judgment);
    if (all.length > KEEP.wallets) { for (const [a] of all.sort((x, y) => (y[1].last || 0) - (x[1].last || 0)).slice(KEEP.wallets)) delete this.judgment[a]; }
    const wallets = {};
    for (const [a, j] of Object.entries(this.judgment).sort((x, y) => y[1].seen - x[1].seen).slice(0, 5000)) {
      const q = this.discoveryOn() ? this.quality[a] : null;
      wallets[a] = { name: j.name || this.preset[a]?.name || this.labels[a]?.name || null, preset: GRADES.find(g => (this.preset[a]?.tags || []).includes(g)) || null, seen: j.seen, buys: j.buys, sells: j.sells, buySol: Math.round(j.buySol * 100) / 100, sellSol: Math.round(j.sellSol * 100) / 100, early: j.early, scalps: j.scalps, wins: j.wins, losses: j.losses, big: j.big, tokens: Object.keys(j.tokens).length, first: new Date(j.first).toISOString(), last: new Date(j.last).toISOString(), verdict: WalletBook.verdict(j), quality: q ? { class: q.class, why: q.why, excess: q.excess, winRate: q.winRate, graded: q.graded } : null, lastTokens: Object.entries(j.tokens).slice(-6).map(([m, t]) => ({ mint: m, symbol: t.symbol, buys: t.buys, sells: t.sells, buySol: Math.round(t.buySol * 100) / 100, sellSol: Math.round(t.sellSol * 100) / 100, soldShare: t.soldShare ?? null, ret15: t.grade?.ret15 ?? null, excess: t.grade?.excess ?? null })) };
    }
    const relations = {}; for (const [a, r] of Object.entries(this.relations)) relations[a] = { ...r, mainName: this.preset[r.main]?.name || this.labels[r.main]?.name || null };
    const human = JSON.stringify({ about: "Jimo's own judgment of traders, from what they did on the tape of the tokens it watched. Rewritten every minute; edit wallet-preset.csv instead. The raw state is wallet-ledger.json.", at: new Date().toISOString(), discovered: this.discovered, relations, wallets });
    const ledger = JSON.stringify({ about: "Jimo's raw wallet ledger (Wallet Discovery): positions, the grade queue, the room's returns. Machine-read; do not edit.", v: 1, at: Date.now(), migrated: this.migrated, discovered: this.discovered, relations: this.relations, queue: this.queue, rets: this.rets, history: this.history, learn: this.learn, wallets: this.judgment }, tidy);
    this.writing = true;
    Promise.all([writeTextAsync(this.files.judgment, human), writeTextAsync(this.files.ledger, ledger)]).catch(error => { this.judgmentDirty = true; this.log("[book] judgment not written:", error.message); }).finally(() => { this.writing = false; });
    return true;
  }
  judgmentView(limit = 20) { return Object.entries(this.judgment).sort((x, y) => y[1].seen - x[1].seen).slice(0, limit).map(([a, j]) => ({ address: a, name: j.name || this.preset[a]?.name || null, seen: j.seen, buys: j.buys, sells: j.sells, wins: j.wins, losses: j.losses, verdict: WalletBook.verdict(j), quality: this.discoveryOn() ? this.quality[a] || null : null })); }
  // the book panel's "Discovered" list: the wallets Wallet Discovery labelled, good ones first
  discoveredView(limit = 12) {
    if (!this.discoveryOn()) return { on: false, wallets: [] };
    const order = { good: 0, washed: 1, washtrader: 2, insider: 3, bot: 4 };
    const list = Object.entries(this.labels).filter(([, l]) => l.source === DISCOVERY_SOURCE).map(([address, l]) => {
      const q = this.quality[address] || null, cls = q?.class || (l.tags.includes("found") ? "good" : l.tags[0]);
      return { address, name: l.name || null, class: cls, tags: l.tags, excess: q?.excess ?? null, winRate: q?.winRate ?? null, recent: q?.recent ?? null, old: q?.old ?? null, graded: q?.graded ?? null, why: q?.why || l.note || null, at: l.at };
    });
    list.sort((a, b) => (order[a.class] ?? 9) - (order[b.class] ?? 9) || (b.excess ?? -9) - (a.excess ?? -9) || (b.at || 0) - (a.at || 0));
    const counts = {}; for (const w of list) counts[w.class] = (counts[w.class] || 0) + 1;
    return { on: true, counts, wallets: list.slice(0, limit) };
  }
  // The Discovery feed on Jimo's card: the wallets named good, newest first, then the ones flagged
  // (washed, wash traders, bots, insiders) with one short why each, so the owner also sees what was
  // filtered out; the header says how the names held up (named N, M still printing).
  feedView({ good: goodMax = 20, flagged: flaggedMax = 15 } = {}) {
    if (!this.discoveryOn()) return { on: false, header: null, good: [], flagged: [] };
    if (!this.passAt) this.discover();   // after a restart: one pass first, so the numbers are there
    const rows = [];
    for (const [address, l] of Object.entries(this.labels)) {
      if (l.source !== DISCOVERY_SOURCE) continue;
      const cls = (l.tags || []).includes("found") ? "good" : (l.tags || [])[0] || null;   // the label is what Jimo says
      const q0 = this.quality[address] || null, q = q0?.class === cls ? q0 : null, j = this.judgment[address] || null, d = this.discovered[address] || null;
      const fed = q ? q.reason === "fed" : /^washtrader: PnL fed by transfers/.test(l.note || "");
      const toks = j ? Object.values(j.tokens || {}) : [];
      rows.push({
        address, name: l.name || null, class: cls, label: cls === "washtrader" ? (fed ? "washed (fed by transfers)" : "wash trader") : cls, fed,
        pnlSol: q0?.pnlSol ?? null, pnlPct: q0?.pnlPct ?? null, winRate: q0?.winRate ?? null, closed: q0?.closed ?? null, tokens: q0?.tokens ?? toks.filter(t => t.buys > 0).length,
        symbols: [...new Set(toks.slice().reverse().map(t => t.symbol).filter(Boolean))].slice(0, 5), lastSeen: j?.last || null, at: (cls === "good" ? d?.at : l.at) || l.at || 0,
        why: q?.why || String(l.note || "").replace(/^(found by Jimo|washed|washtrader|bot|insider): /, "") || null, post: d?.post || null,
      });
    }
    const counts = {}; for (const r of rows) counts[r.class] = (counts[r.class] || 0) + 1;
    return {
      on: true,
      header: { named: Object.keys(this.discovered).length, judged: this.learn.judged || 0, still: this.learn.hits || 0, precision: this.learn.precision ?? null, step: this.learn.step || 0, cuts: cutsOf(this.learn.step), counts },
      good: rows.filter(r => r.class === "good").sort((a, b) => b.at - a.at).slice(0, goodMax),
      flagged: rows.filter(r => r.class !== "good").sort((a, b) => b.at - a.at).slice(0, flaggedMax),
    };
  }
  save(force = false) { if (!force && Date.now() - this.lastSave < 15000) return; this.lastSave = Date.now(); writeText(this.files.book, JSON.stringify({ labels: this.labels, gmgn: this.gmgn, rep: this.rep })); }

  // --- labels
  label(address, { name = null, tags = [], note = null, twitter = null, source = "owner" } = {}, { save = true } = {}) {
    if (!B58.test(address)) return { ok: false, error: "not a Solana address" };
    const clean = [...new Set(tags.map(t => String(t).toLowerCase().trim()).filter(t => TAGS.includes(t)))];
    this.labels[address] = { ...(this.labels[address] || {}), name: name ?? this.labels[address]?.name ?? null, tags: clean.length ? clean : (this.labels[address]?.tags || []), note: note ?? this.labels[address]?.note ?? null, twitter: twitter ?? this.labels[address]?.twitter ?? null, source, at: Date.now() };
    if (save) this.save(true);
    return { ok: true, wallet: this.labels[address] };
  }
  unlabel(address) { delete this.labels[address]; this.save(true); return { ok: true }; }
  // JSON [{address,name,tags,note,twitter}] or CSV "address,name,tags(;-separated),note,twitter"
  // Also the tracker export of Axiom / GMGN ([{trackedWalletAddress, name, emoji, groups}]): the
  // tags come from the names, and a "?" / maybe / prob in a name is kept as a note of doubt.
  import(text) {
    let rows = [];
    try {
      const j = JSON.parse(text);
      const list = Array.isArray(j) ? j : Object.entries(j).map(([address, v]) => ({ address, ...(typeof v === "string" ? { name: v } : v) }));
      rows = list.map(r => {
        if (r?.trackedWalletAddress) {
          const name = r.name ? String(r.name).trim() : null;
          const doubt = name && /\?|maybe|prob|talvez|acho/i.test(name);
          return { address: String(r.trackedWalletAddress).trim(), name, tags: name ? inferTags(name) : ["tracked"], note: [doubt ? "identity uncertain" : null, r.groups?.length && !(r.groups.length === 1 && r.groups[0] === "Main") ? `groups: ${r.groups.join(", ")}` : null].filter(Boolean).join(" · ") || null, twitter: null, source: "tracker" };
        }
        return r;
      });
    }
    catch {
      for (const line of String(text).split(/\r?\n/)) {
        const [address, name, tags, note, twitter] = line.split(",").map(s => s?.trim());
        if (address && B58.test(address)) rows.push({ address, name, tags: (tags || "").split(/[;| ]+/).filter(Boolean), note, twitter });
      }
    }
    let n = 0;
    let skipped = 0;
    for (const r of rows) { if (r?.address && this.label(r.address, { name: r.name, tags: r.tags || [], note: r.note, twitter: r.twitter, source: r.source || "import" }).ok) n++; else skipped++; }
    return { ok: true, imported: n, skipped };
  }

  // --- gmgn tags, cached a day
  gmgnOf(address) { const g = this.gmgn[address]; return g && Date.now() - g.at < 86400000 ? g : null; }
  // what a GMGN holder list (or trade feed) says about wallets: remembered for a day
  absorb(items) {
    let n = 0;
    for (const h of items || []) {
      const address = h.address || h.wallet; if (!address || !B58.test(address)) continue;
      const tags = (h.tags || []).filter(t => TAGS.includes(t));
      if (!tags.length && !h.twitter && !h.name) continue;
      const old = this.gmgn[address] || {};
      this.gmgn[address] = { tags: [...new Set([...(old.tags || []), ...tags])], name: h.name || old.name || null, twitter: h.twitter || old.twitter || null, at: Date.now() };
      n++;
    }
    if (n) { if (Object.keys(this.gmgn).length > 20000) { for (const k of Object.keys(this.gmgn).slice(0, 5000)) delete this.gmgn[k]; } this.save(); }
    return n;
  }

  // --- what this Jimo learned
  // early buyers and top holders of a token that the market has graded
  learn(record, { pnlPct, rugged }) {
    const early = record.chain?.earlyBuyers ? Object.keys(record.chain.earlyBuyers).slice(0, 40) : [];
    const top = (record.holders?.topHolders || []).map(h => h.owner).filter(Boolean);
    const outcome = rugged || pnlPct <= -60 ? "rug" : pnlPct >= 50 ? "pump" : pnlPct <= -20 ? "dump" : "flat";
    const stillIn = record.holders?.early?.stillInPct;
    for (const w of new Set([...early, ...top])) {
      if ((this.labels[w]?.tags || []).includes("exchange")) continue;   // an exchange hot wallet is in every token: it has no reputation to learn
      const r = this.rep[w] || { seen: 0, early: 0, pumps: 0, rugs: 0, dumps: 0, exits: 0, pnl: 0, devs: {} };
      r.seen++; if (early.includes(w)) r.early++;
      r[outcome === "pump" ? "pumps" : outcome === "rug" ? "rugs" : outcome === "dump" ? "dumps" : "flat"] = (r[outcome === "pump" ? "pumps" : outcome === "rug" ? "rugs" : outcome === "dump" ? "dumps" : "flat"] || 0) + 1;
      r.pnl += Math.max(-100, Math.min(300, pnlPct ?? -100));
      if (early.includes(w) && stillIn != null && stillIn < 30) r.exits++;
      if (record.token?.creator) r.devs[record.token.creator] = (r.devs[record.token.creator] || 0) + 1;
      r.at = Date.now();
      this.rep[w] = r;
    }
    this.save();
  }
  repOf(address) {
    const r = this.rep[address]; if (!r || r.seen < 2) return null;
    const avgPnl = r.pnl / r.seen, rugRate = r.rugs / r.seen, pumpRate = r.pumps / r.seen;
    const sameDev = Math.max(0, ...Object.values(r.devs));
    const tags = [];
    if (r.seen >= 3 && pumpRate >= 0.5 && avgPnl > 30) tags.push("smart");
    if (r.early >= 3 && (rugRate >= 0.5 || r.exits / Math.max(1, r.early) >= 0.6)) tags.push("farmer");
    // seen in three or more graded tokens of the same creator: the dev's circle. A fact about
    // this Jimo's own history, named as such; "cabal" stays for labels and on-chain clusters.
    if (sameDev >= 3) tags.push("devcircle");
    return { seen: r.seen, early: r.early, pumps: r.pumps, rugs: r.rugs, avgPnl, rugRate, exits: r.exits, sameDev, tags };
  }

  // everything known about one wallet
  who(address) {
    const on = this.discoveryOn(), l0 = this.labels[address] || null;
    // Wallet Discovery off: its names and tags are not shown (kept, and back when it is on again)
    const p = this.preset[address] || null, l = l0 && l0.source === DISCOVERY_SOURCE && !on ? null : l0, g = this.gmgnOf(address), r = this.repOf(address);
    if (!p && !l && !g && !r && !this.mainOf(address)) return null;
    // the preset first: its tags replace the imported ones (the owner corrected them); the learned and GMGN tags add to it
    const base = p ? p.tags : (l?.tags || []);
    const tags = new Set([...base, ...(g?.tags || []).map(t => ({ smart_degen: "smart", renowned: "kol" }[t] || t)).filter(t => TAGS.includes(t)), ...(r?.tags || [])]);
    if (p && p.tags.length) for (const t of ["farmer", "cabal", "insider", "bundler", "smart"]) if (!p.tags.includes(t) && !(g?.tags || []).includes(t)) tags.delete(t);   // a grade the owner gave is not second-guessed by a heuristic
    if (tags.has("exchange") || tags.has("vanish")) for (const t of ["devcircle", "smart", "farmer", "cabal", "found", "washed", "washtrader"]) tags.delete(t);   // custody is not a trader
    const rel = this.mainOf(address);
    if (rel) tags.add("sidewallet");
    const grade = GRADES.find(t => tags.has(t)) || null;
    const mainName = rel ? (this.preset[rel.main]?.name || this.labels[rel.main]?.name || null) : null;
    return { address, mainOf: rel ? { main: rel.main, name: mainName, how: rel.how, tokens: rel.tokens.length } : null, name: p?.name || l?.name || g?.name || (rel ? `${mainName || rel.main.slice(0, 4) + "…"} side` : null), twitter: p?.twitter || l?.twitter || g?.twitter || null, tags: [...tags], grade, say: p?.say || null, note: p?.note || l?.note || null, source: p ? "preset" : l ? (l.source || "book") : g ? "gmgn" : "learned", rep: r, gmgn: g ? { tags: g.tags } : null, judged: this.judgment[address] ? WalletBook.verdict(this.judgment[address]) : null, quality: on ? this.quality[address] || null : null };
  }
  // the people on a token: early buyers and top holders, with what we know
  // the people on a token: the launch buyers (chain), the top holders (rug report) and GMGN's
  // tagged holders, with what the book knows about each. `known` says whether anything at all
  // was recognised, so an empty answer is "nobody known", not "nobody".
  people(record) {
    const early = record.chain?.earlyBuyers ? Object.keys(record.chain.earlyBuyers) : [];
    const top = (record.holders?.topHolders || []).map(h => h.owner).filter(Boolean);
    const gm = record.gmgn?.ok ? record.gmgn.holders : [];
    const byAddr = new Map();
    const seenAt = (w, where) => { const p = byAddr.get(w) || { address: w, where: new Set() }; p.where.add(where); byAddr.set(w, p); return p; };
    for (const w of early) seenAt(w, "early");
    for (const w of top) seenAt(w, "top");
    for (const h of gm) { const p = seenAt(h.address, "top"); p.pct = h.pct; p.soldPct = h.soldPct; p.tokenTags = h.tokenTags; p.gmgnTags = h.tags; p.gname = h.name; p.gtwitter = h.twitter; p.suspicious = h.suspicious; }
    const out = { known: false, wallets: [], named: [], counts: { smart: 0, kol: 0, farmer: 0, bundler: 0, insider: 0, sniper: 0, cabal: 0, fresh: 0, bot: 0, devcircle: 0, exchange: 0 }, smartEarly: 0, dumped: 0, sameFunder: record.gmgn?.ok ? record.gmgn.sameFunder || 0 : 0, checked: byAddr.size };
    for (const p of byAddr.values()) {
      const k = this.who(p.address);
      const tags = new Set([...(k?.tags || []), ...(p.gmgnTags || [])]);
      if (!tags.size && !k) continue;
      out.known = true;
      // quality: Wallet Discovery's read of the wallet ({class, excess, winRate, positions, ...}), for the playbook to weigh it by
      const w = { address: p.address, name: k?.name || p.gname || null, twitter: k?.twitter || p.gtwitter || null, note: k?.note || null, tags: [...tags], early: p.where.has("early"), top: p.where.has("top"), pct: p.pct ?? null, soldPct: p.soldPct ?? null, rep: k?.rep || null, quality: k?.quality || null };
      out.wallets.push(w);
      for (const t of w.tags) if (t in out.counts) out.counts[t]++;
      if (w.tags.includes("washtrader") && !w.tags.includes("farmer")) out.counts.farmer++;   // a fake PnL pulls followers in like a farm does; washed-up counts for nothing
      if (w.tags.includes("smart") && w.early) out.smartEarly++;
      if ((w.tags.includes("smart") || w.tags.includes("kol")) && w.soldPct != null && w.soldPct >= 80) out.dumped++;
      if (w.name || w.twitter) out.named.push(w);
    }
    // the people worth a line first: named, then farmer / smart / kol, then the rest
    const rank = w => (w.name || w.twitter ? 4 : 0) + (w.tags.includes("farmer") || w.tags.includes("washtrader") ? 3 : 0) + (w.tags.includes("smart") ? 2 : 0) + (w.tags.includes("kol") ? 2 : 0);
    out.wallets.sort((a, b) => rank(b) - rank(a)); out.named.sort((a, b) => rank(b) - rank(a));
    out.wallets = out.wallets.slice(0, 12); out.named = out.named.slice(0, 4);
    return out;
  }
  stats() { return { labels: Object.keys(this.labels).length, gmgn: Object.keys(this.gmgn).length, learned: Object.values(this.rep).filter(r => r.seen >= 2).length, preset: this.presetRows, judged: Object.keys(this.judgment).length, discovery: this.discoveryOn(), discovered: Object.values(this.labels).filter(l => l.source === DISCOVERY_SOURCE).length, grading: this.queue.length, presetFile: this.files.preset }; }
}
