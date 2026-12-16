// The scout: while the owner trades, Jimo quietly works the feed on its own. Every few seconds
// it picks the hottest fresh pair it has not looked at (Jupiter's 5-minute trending / top traded
// lists and the newest launches with holders), runs the full scan (launch sample, fees paid,
// volume quality, holder map, wallet book) and lets the market grade the verdict at 1 / 3 / 10
// minutes. Nothing of it reaches the Pulse: the Pulse is only what is under the mouse or open.
// A strong one (real volume, real fees, net buyers, a verdict to ape) is said once on the HUD.
// It never reads the screen: the feed is public data, so it needs no window in front.
import { tierOf } from "./domain/tiers.js";
import { dexscreener, jupToken } from "./scan/market.js";
import { gmgnConfigured, gmgnFeed } from "./scan/gmgn.js";

const JUP = "https://lite-api.jup.ag";

export class Scout {
  constructor(copilot, log = console.log) {
    this.copilot = copilot; this.log = log;
    this.timer = null; this.looked = new Map();   // mint -> when
    this.stats = { scanned: 0, alerts: 0, last: null, paused: null }; this.hour = { at: Date.now(), n: 0 };
    this.lastLists = 0; this.lists = []; this.lastFeeds = 0;
  }
  start() { if (!this.timer) this.timer = setInterval(() => this.tick().catch(() => {}), 45000); }
  stop() { clearInterval(this.timer); this.timer = null; }
  get on() { const c = this.copilot; return !!(c.settings.get("scout") && c.world.powered && !c.world.needs.asleep); }

  async candidates() {
    const now = Date.now();
    if (now - this.lastLists < 45000 && this.listsModes === JSON.stringify(this.copilot.settings.values)) return this.lists;
    this.listsModes = JSON.stringify(this.copilot.settings.values);
    const get = u => dexscreener.getJson(u, 4000).catch(() => null);
    const [trending, traded, recent] = await Promise.all([get(`${JUP}/tokens/v2/toptrending/5m`), get(`${JUP}/tokens/v2/toptraded/5m`), get(`${JUP}/tokens/v2/recent`)]);
    const seen = new Set(); const out = [];
    const push = (raw, why) => {
      const t = jupToken(raw); if (!t?.mint || seen.has(t.mint)) return; seen.add(t.mint);
      const age = t.createdAt ? now - t.createdAt : null;
      if (age == null) return;
      if (why === "recent") { if (age < 120000 || age > 1200000 || (t.holders ?? 0) < 30) return; }
      else if (age > 12 * 3600000 || (t.mcapUsd ?? 0) < 8000 || (t.mcapUsd ?? 0) > 3000000 || (t.liquidityUsd ?? 0) < 3000) return;
      // the modes: a token outside the owner's chosen tiers is not scouted
      const mcap = t.mcapUsd ?? null, tier = mcap == null ? "trencher" : tierOf({ mcapUsd: mcap }).tier;
      if (!this.copilot.settings.inMode(tier)) return;
      out.push({ ...t, why, heat: (t.flow5m?.traders || 0) + (why === "recent" ? (t.holders || 0) / 4 : 0) });
    };
    for (const raw of Array.isArray(trending) ? trending : []) push(raw, "trending");
    for (const raw of Array.isArray(traded) ? traded : []) push(raw, "traded");
    for (const raw of Array.isArray(recent) ? recent : []) push(raw, "recent");
    out.sort((a, b) => b.heat - a.heat);
    this.lists = out; this.lastLists = now;
    return out;
  }

  async tick() {
    const c = this.copilot;
    if (!this.on || c.settings.get("tradeMode")) return;   // trade mode: no scouting, the open page only
    // who the KOLs and the smart money are, from GMGN's public feeds, into the book
    if (gmgnConfigured() && Date.now() - this.lastFeeds > 600000) {
      this.lastFeeds = Date.now();
      for (const kind of ["kol", "smart"]) gmgnFeed(kind).then(r => { if (r.ok) { const n = c.book.absorb(r.trades.map(t => ({ address: t.wallet, tags: t.tags, name: t.name, twitter: t.twitter }))); if (n) this.log(`[scout] ${n} ${kind} wallets from GMGN into the book`); } }).catch(() => {});
    }
    // the owner comes first: no scouting while a token page is open or the mouse is working
    // the Pulse (the last 2 minutes), and never more than 40 tokens an hour
    if (c.focus?.mint) { this.stats.paused = "page open"; return; }
    if (Date.now() - (c.screen?.hoverAt || 0) < 120000) { this.stats.paused = "owner active"; return; }
    if (Date.now() - this.hour.at > 3600000) this.hour = { at: Date.now(), n: 0 };
    if (this.hour.n >= 40) { this.stats.paused = "hourly cap"; return; }
    this.stats.paused = null;
    if (c.scanner.running > 1 || c.scanner.queue.length) return;
    const now = Date.now();
    for (const [m, at] of this.looked) if (now - at > 3600000) this.looked.delete(m);
    const list = await this.candidates();
    const pick = list.find(t => !this.looked.has(t.mint) && !c.scanner.get(t.mint));
    if (!pick) return;
    this.looked.set(pick.mint, now);
    const record = c.scanner.submit({ mint: pick.mint, name: pick.name, symbol: pick.symbol, feed: "scout", creator: pick.dev || undefined }, { priority: 1, quiet: true });
    c.world.sip("scout");
    if (record) { this.stats.scanned++; this.hour.n++; this.stats.last = { symbol: pick.symbol, why: pick.why, at: now }; }
  }

  // a scouted token finished its scan: worth a word only when it is strong on every count
  judge(record) {
    if (!record.quiet || record.alerted || !this.on) return;
    const v = record.verdict, o = record.organic, f = record.chain?.fees, j = record.jup?.ok && !record.jupStale ? record.jup : null;
    const ape = record.entry ? ["APE", "SMALL APE"].includes(record.entry.call) : v && (v.action === "ape" || v.action === "ape_small");
    const realVolume = o?.score != null && o.score >= 0.65;
    const realFees = !f || f.payingPct >= 50;
    const buyers = j?.flow5m?.netBuyers != null ? j.flow5m.netBuyers > 0 : (record.market?.buys5m || 0) > (record.market?.sells5m || 0);
    const farmed = (record.wallets?.counts?.farmer || 0) > 0 || (record.wallets?.dumped || 0) > 0;
    if (!(ape && realVolume && realFees && buyers && !farmed)) return;
    if (!this.copilot.settings.inMode(record.entry?.tier)) return;
    record.alerted = true; this.stats.alerts++;
    const bits = [];
    if (j?.flow5m?.traders != null) bits.push(`${j.flow5m.traders} traders/5m, net +${j.flow5m.netBuyers}`);
    else if (record.market?.buys5m != null) bits.push(`5m ${record.market.buys5m} buys / ${record.market.sells5m || 0} sells`);
    if (f) bits.push(`${f.payingPct}% paying fees`);
    if (record.liveHolders?.holders) bits.push(`${record.liveHolders.holders} holders`);
    if (record.wallets?.counts?.smart) bits.push(`${record.wallets.counts.smart} smart wallet${record.wallets.counts.smart > 1 ? "s" : ""} in`);
    if (record.market?.mcapUsd) bits.push(`mc $${Math.round(record.market.mcapUsd / 1000)}k`);
    // the call first, then one measured fact per line, the plan last (Attention Span shape)
    const text = `👀 $${record.token.symbol || "?"} **${record.entry ? `${record.entry.call} · ${record.entry.phase}` : v.label}**${bits.slice(0, 4).map(b => `\n→ ${b}`).join("")}${record.entry?.plan ? `\n→ **plan:** ${record.entry.plan}` : ""}`;
    this.log(`[scout] ${text.replace(/\*\*/g, "").replace(/\s*\n\s*/g, " · ")}`);
    this.copilot.emit("scout", { mint: record.token.mint, symbol: record.token.symbol, name: record.token.name, text, verdict: v.label, confidence: v.confidence });
  }
}
