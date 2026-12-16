// Focus: the token whose page is open. Jimo locks on it, keeps its numbers fresh, and speaks
// when something changes that a copilot should call out: the move since you opened it, the
// liquidity, the flow of buys and sells, the top holders, your own position. Grounded in the
// numbers it reads; one line at a time; quiet when nothing changed.
import { scanJup, scanMarket } from "./scan/market.js";
import { countHolders } from "./scan/chain.js";
import { deepRead } from "./scan/deep.js";
import { readEntry } from "./scan/playbook.js";
import { judgeDip, dipLine, dipNoLine, DIP } from "./dip.js";

const EVERY_MS = 10000;         // how often the numbers are refreshed (the RPC takes it)
const SPEAK_MS = 180000;        // a scheduled note at most this often, and only if the price moved
const MOVE_PCT = 25;            // a move this big since the last note speaks at once

export class Focus {
  constructor(copilot, log = console.log) { this.copilot = copilot; this.log = log; this.current = null; this.timer = null; }
  get mint() { return this.current?.mint || null; }

  async set(mint, { site = "axiom", ticker = null } = {}) {
    if (this.current?.mint === mint) return this.current;
    this.clear(false);
    const record = this.copilot.scanner.get(mint);
    this.current = { mint, site, ticker, since: Date.now(), lastSpoke: 0, lastSpokePct: 0, notes: [], start: null, last: null };
    this.copilot.screen.focus = { mint, ticker, since: this.current.since };
    this.log(`[focus] on ${ticker || mint.slice(0, 6)} (${site})`);
    this.copilot.world.sip("page");
    // "locked on $X" the moment the name is known: from the tab, the catalog, or the scan a
    // second later (a page opened by its address may be ahead of its title)
    const announce = (tries = 0) => {
      if (this.current?.mint !== mint) return;
      const r = this.copilot.scanner.get(mint), name = this.current.ticker || r?.token?.symbol || null;
      if (!name && tries < 12) return setTimeout(() => announce(tries + 1), 250);
      this.current.ticker = this.current.ticker || name;
      const again = this.lastLock?.mint === mint && Date.now() - this.lastLock.at < 120000;
      this.lastLock = { mint, at: Date.now() };
      if (!again) this.copilot.emit("focus_on", { mint, ticker: this.current.ticker, name: r?.token?.name, symbol: r?.token?.symbol || name });
    };
    announce();
    this.timer = setInterval(() => this.tick().catch(e => this.log("[focus]", e.message || e)), EVERY_MS);
    // the tape: the token's transactions live, once the scan knows the token (its supply, its launch buyers)
    // the tape starts now: it needs only the mint; the scan's supply and launch buyers enrich its
    // lines as they land (the record is the same object the scanner fills in)
    const waitTape = (tries = 0) => { if (this.current?.mint !== mint) return; const r = this.copilot.scanner.get(mint); if (r) this.copilot.tape?.start(r); else if (tries < 120) setTimeout(() => waitTape(tries + 1), 250); };
    waitTape();
    // the off-chain brief: what the token is, as the internet knows it, once the scan is in
    const waitScan = (tries = 0) => { const r = this.copilot.scanner.get(mint); if (r && r.stage >= 1) this.copilot.researchFor(r).catch(() => {}); else if (tries < 40 && this.current?.mint === mint) setTimeout(() => waitScan(tries + 1), 500); };
    setTimeout(() => waitScan(), 1500);
    setTimeout(() => this.tick().catch(() => {}), 4000);
    return this.current;
  }
  // the tab's title named the page after the address locked it
  name(ticker) { if (this.current && ticker && !this.current.ticker) { this.current.ticker = ticker; this.copilot.screen.focus = { ...this.copilot.screen.focus, ticker }; } }
  clear(announce = true) {
    if (this.timer) clearInterval(this.timer); this.timer = null;
    if (this.current && announce) { this.log(`[focus] off ${this.current.ticker || this.current.mint.slice(0, 6)}`); this.copilot.emit("focus_off", { mint: this.current.mint }); }
    this.copilot.tape?.release();   // it lingers 30 s: a flicker of the focus keeps the tape
    this.current = null; this.copilot.screen.focus = null;
  }

  position() {
    const c = this.copilot, mint = this.mint;
    for (const w of c.wallets.values()) { const p = w.positions.get(mint); if (p && p.qty > 0) return { qty: p.qty, costSol: p.costSol, since: p.openedAt, source: "wallet" }; }
    const m = c.manual?.get(mint); if (m) return { priceUsd: m.priceUsd, since: m.at, source: "manual" };
    return null;
  }

  // the deep read: holders, top wallets and who funded them, early buyers still in, the newest
  // transactions; all from the RPC, refreshed every minute while the page stays open
  async deep(record) {
    const f = this.current; if (!f || f.deepRunning) return;
    f.deepRunning = true;
    const first = !record.deep;
    try {
      const d = await deepRead(record, { budget: record.deep ? 12000 : 25000, book: this.copilot.book, log: this.log });
      if (this.current?.mint !== record.token.mint) return;
      record.deep = d; f.deepAt = Date.now();
      this.copilot.tape?.watchHand?.(record);
      if (first) this.copilot.world.study("deep", { symbol: record.token.symbol, mint: record.token.mint });
      record.entry = readEntry(record, { price: { hi: f.hi || null, now: f.last?.priceUsd || null } });
      if (d.holders) record.liveHolders = { holders: d.holders, source: "on-chain", at: d.at };
      this.copilot.emit("focus_deep", { mint: record.token.mint, symbol: record.token.symbol, deep: d, entry: record.entry });
    } catch (e) { this.log("[deep] failed", e.message || e); }
    finally { f.deepRunning = false; }
  }

  // a dip worth a look is said once every ten minutes at most, and only with every proof in;
  // a dip that is not one is named once, with the two reasons, so nobody buys it by mistake
  dipWatch(record, f, now) {
    const tape = this.copilot.tape?.current?.mint === f.mint ? { stats: this.copilot.tape.statsView(this.copilot.tape.current), linkedAt: this.copilot.tape.current.linkedAt || 0 } : null;
    const v = judgeDip(record, f, now, tape);
    if (!v) { f.dipNoSaid = false; return; }
    const symbol = record.token.symbol || f.ticker || f.mint.slice(0, 6);
    record.dipWatch = { at: now.at, ...v };
    if (v.ok) {
      if (f.dipSaidAt && now.at - f.dipSaidAt < DIP.sayEveryMs) return;
      f.dipSaidAt = now.at; f.dipNoSaid = false;
      this.log(`[dip] ${symbol}: -${v.dip}% worth a look: ${v.facts.join("; ")}`);
      this.copilot.emit("dip", { mint: f.mint, symbol, ...v });
      this.copilot.emit("say", { kind: "dip", text: dipLine(symbol, v), mint: f.mint });
    } else if (!f.dipNoSaid && v.dip >= 25) {
      f.dipNoSaid = true;
      this.log(`[dip] ${symbol}: -${v.dip}% but no: ${v.fails.join("; ")}`);
      this.copilot.emit("say", { kind: "tape", text: dipNoLine(symbol, v), mint: f.mint });
    }
  }
  async tick() {
    const f = this.current; if (!f || this.copilot.hibernating) return;
    const record = this.copilot.scanner.get(f.mint); if (!record) return;
    if (record.stage >= 1 && (!f.deepAt || Date.now() - f.deepAt > 60000)) this.deep(record);
    // the holder count comes from the chain (the index lags); unknown rather than wrong
    const [m, j, live] = await Promise.all([scanMarket(f.mint, { timeout: 3000 }), scanJup(f.mint, { timeout: 3000 }).catch(() => ({ ok: false })), countHolders(f.mint, record.chain?.program || null, { timeout: 5000 }).catch(() => null)]);
    if (!m.ok && !j.ok) return;
    if (j.ok) record.jup = j;
    if (live) record.liveHolders = live;
    const now = { at: Date.now(), priceUsd: m.priceUsd ?? j.priceUsd, mcapUsd: m.mcapUsd ?? j.mcapUsd, liquidityUsd: m.liquidityUsd ?? j.liquidityUsd, vol5m: m.volume5mUsd, chg5m: m.change5mPct ?? j.flow5m?.priceChange, buys5m: m.buys5m ?? j.flow5m?.buys, sells5m: m.sells5m ?? j.flow5m?.sells, holders: live?.holders ?? record.liveHolders?.holders ?? null, holderChange5m: live ? j.flow5m?.holderChange ?? null : null, traders5m: j.flow5m?.traders ?? null, netBuyers5m: j.flow5m?.netBuyers ?? null };
    f.start ||= now; f.last = now;
    if (now.priceUsd) f.hi = Math.max(f.hi || 0, now.priceUsd);
    // the price and volume history since the page opened (one sample per tick, an hour kept)
    f.hist ||= []; if (now.priceUsd) { f.hist.push({ at: now.at, priceUsd: now.priceUsd, vol5m: now.vol5m ?? null }); if (f.hist.length > 180) f.hist.shift(); }
    if (now.vol5m) f.bestVol5m = Math.max(f.bestVol5m || 0, now.vol5m);
    // the playbook read, with the high since the page opened: this is where a dip is a dip
    record.entry = readEntry(record, { price: { hi: f.hi || null, now: now.priceUsd || null } });
    now.entry = record.entry;
    const sinceOpenPct = f.start.priceUsd && now.priceUsd ? (now.priceUsd / f.start.priceUsd - 1) * 100 : 0;
    const liqDropPct = f.start.liquidityUsd && now.liquidityUsd != null ? (1 - now.liquidityUsd / f.start.liquidityUsd) * 100 : 0;
    const stats = { sinceOpenPct, liqDropPct, minutes: (now.at - f.since) / 60000, ...now, position: this.position() };
    record.focusStats = stats;
    this.copilot.outcomes?.snapshot(record);   // a later moment of this token, graded like a verdict for the brain
    this.copilot.emit("focus_stats", { mint: f.mint, stats });
    this.dipWatch(record, f, now);
    const moved = Math.abs(sinceOpenPct - f.lastSpokePct) >= MOVE_PCT;
    const liqAlarm = liqDropPct >= 40 && !f.liqAlarmed;
    const due = now.at - f.lastSpoke >= SPEAK_MS && Math.abs(sinceOpenPct - f.lastSpokePct) >= 10;
    if (!(moved || liqAlarm || (due && f.lastSpoke)) && f.lastSpoke) return;
    if (!f.lastSpoke && now.at - f.since < 30000) return;   // the opening take comes from the scan; the first note waits half a minute
    if (!this.copilot.settings.get("focusNotes") || !(await this.copilot.jarvis.voice.provider())) return;
    if (liqAlarm) f.liqAlarmed = true;
    const note = await this.copilot.jarvis.focusNote(this.copilot.scanner.card(record), stats, f.notes.slice(-3));
    if (!note) return;
    f.lastSpoke = now.at; f.lastSpokePct = sinceOpenPct; f.notes.push({ at: now.at, text: note.text, vibe: note.vibe });
    this.copilot.emit("focus_note", { mint: f.mint, symbol: record.token.symbol, text: note.text, vibe: note.vibe, stats });
    this.copilot.emit("say", { kind: "comment", vibe: note.vibe, text: note.text, mint: f.mint });
  }
}
