// The advisor: what your own trades say about you. Every closed trade is kept with the traits
// of the token (what Jimo saw) and how it went. From that, patterns: where you win, where you
// bleed, whether following Jimo pays, how long you hold winners against losers, which hours
// hurt. They come back as advice on the panel and as a warning the moment you hover or buy a
// token that fits a losing pattern.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";

const FILE = path.join(CONFIG.dataDir, "trades.jsonl");
// chance of a record at least this far from the owner's usual win rate by luck alone (binomial
// tail): 0 wins in 6 means nothing when the owner wins 15% of the time (38% by luck), it means
// a lot when the owner wins 60% (0.4% by luck). Only what luck does not explain is said.
function luck(wins, n, base, side) {
  const p = Math.min(0.999, Math.max(0.001, base)); let c = 1, sum = 0;
  for (let k = 0; k <= n; k++) { if (k) c = c * (n - k + 1) / k; if (side === "low" ? k <= wins : k >= wins) sum += c * p ** k * (1 - p) ** (n - k); }
  return Math.min(1, sum);
}
// traits that say nothing about a token: "no known narrative" fits almost every token, the hour
// is about the owner, not the coin (it stays on the panel, never as a warning on a token)
const NOT_A_TRAIT = new Set(["meta=none", "platform=other"]);
const NOT_A_WARNING = new Set(["hour"]);
const bucket = (v, edges, names) => { if (v == null) return null; for (let i = 0; i < edges.length; i++) if (v < edges[i]) return names[i]; return names[names.length - 1]; };

export function traitsOf(record) {
  if (!record) return {};
  const t = record.token || {}, c = record.chain || {}, m = record.market || {}, n = record.narrative || {}, o = record.osint || {};
  const hour = new Date().getHours();
  return {
    meta: n.meta || "none", platform: t.platform || "other",
    mcap: bucket(m.mcapUsd, [15e3, 60e3, 250e3, 1e6], ["<15k", "15-60k", "60-250k", "250k-1M", ">1M"]),
    age: bucket(m.ageSeconds, [120, 900, 3600, 86400], ["<2min", "2-15min", "15-60min", "1-24h", ">1d"]),
    bundled: c.bundlePct == null ? null : c.bundlePct > 25, sniped: c.sniperPct == null ? null : c.sniperPct > 35,
    devHeavy: c.devPct == null ? null : c.devPct > 8, authorityOn: c.mintRenounced == null ? null : !(c.mintRenounced && c.freezeRevoked),
    socials: Object.keys(t.socials || {}).length ? "with" : "none", copycat: !!n.flags?.copycat, lowEffort: !!n.flags?.lowEffort,
    freshDomain: o.website?.domainAgeDays == null ? null : o.website.domainAgeDays < 3, smallX: o.twitter?.followers == null ? null : o.twitter.followers < 100,
    verdict: record.verdict?.action || null, hour: bucket(hour, [6, 12, 18], ["late night", "morning", "afternoon", "evening"]),
  };
}
const LABEL = {
  meta: v => `"${v}" narrative tokens`, platform: v => `${v} launches`, mcap: v => `mcap ${v}`, age: v => `age ${v}`,
  bundled: v => (v ? "bundled tokens (>25%)" : "unbundled tokens"), sniped: v => (v ? "snipers >35%" : "few snipers"),
  devHeavy: v => (v ? "dev holding >8%" : "light dev"), authorityOn: v => (v ? "mint/freeze still active" : "authorities renounced"),
  socials: v => (v === "with" ? "with socials" : "no socials"), copycat: v => (v ? "copycats" : "original names"), lowEffort: v => (v ? "no description" : "with description"),
  freshDomain: v => (v ? "fresh domain (<3d)" : "aged domain"), smallX: v => (v ? "X under 100 followers" : "X with an audience"),
  verdict: v => ({ skip: "when I said SKIP", watch: "when I said WATCH", ape_small: "when I said SMALL APE", ape: "when I said APE" }[v] || v), hour: v => `${v}`,
};

export class Advisor {
  constructor() {
    this.trades = [];
    try { this.trades = fs.readFileSync(FILE, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)).slice(-500); } catch { /* no trades yet */ }
    this.warned = new Map();
  }
  record(trade, record) {
    const traits = traitsOf(record);
    const jimo = record?.verdict?.action || null;
    const followed = jimo ? ((jimo === "ape" || jimo === "ape_small") === true) : null; // you bought: following means Jimo said ape
    const entry = { at: Date.now(), mint: trade.mint, symbol: record?.token?.symbol || null, pnlPct: trade.pnlPct, heldMs: trade.heldMs ?? null, source: trade.source || "wallet", traits, jimo, followed, won: trade.pnlPct > 0 };
    this.trades.push(entry); this.trades = this.trades.slice(-500);
    fs.appendFileSync(FILE, JSON.stringify(entry) + "\n");
    return entry;
  }
  summary() {
    const t = this.trades, n = t.length;
    if (!n) return { n: 0 };
    const wins = t.filter(x => x.won), losses = t.filter(x => !x.won);
    const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
    return {
      n, winRate: wins.length / n, avgPnl: avg(t.map(x => x.pnlPct)), avgWin: avg(wins.map(x => x.pnlPct)), avgLoss: avg(losses.map(x => x.pnlPct)),
      holdWin: avg(wins.map(x => x.heldMs).filter(Boolean)), holdLoss: avg(losses.map(x => x.heldMs).filter(Boolean)),
      followed: t.filter(x => x.followed === true), against: t.filter(x => x.followed === false),
    };
  }
  // patterns with enough trades behind them, strongest first
  patterns(min = 3) {
    const groups = new Map();
    for (const tr of this.trades) for (const [k, v] of Object.entries(tr.traits || {})) {
      if (v == null) continue;
      const key = `${k}=${v}`;
      const g = groups.get(key) || { k, v, n: 0, wins: 0, pnl: 0 };
      g.n++; g.wins += tr.won ? 1 : 0; g.pnl += tr.pnlPct || 0; groups.set(key, g);
    }
    const base = this.summary().winRate ?? 0.5, total = this.trades.length;
    return [...groups.values()]
      // a trait every trade shares is the owner's whole record, not a pattern
      .filter(g => g.n >= min && !NOT_A_TRAIT.has(`${g.k}=${g.v}`) && g.n / total < 0.8)
      .map(g => { const winRate = g.wins / g.n, lift = winRate - base; return { ...g, base, winRate, avgPnl: g.pnl / g.n, lift, luck: luck(g.wins, g.n, base, lift < 0 ? "low" : "high"), label: LABEL[g.k] ? LABEL[g.k](g.v) : `${g.k} ${g.v}` }; })
      .sort((a, b) => a.luck - b.luck || Math.abs(b.lift) - Math.abs(a.lift));
  }
  insights(limit = 6) {
    const s = this.summary();
    if (!s.n) return [{ kind: "empty", text: "No trades of yours yet. Close a few (or use In/Out) and I start learning you." }];
    const out = [];
    const pct = v => `${Math.round(v * 100)}%`, p = v => `${v > 0 ? "+" : ""}${v.toFixed(0)}%`;
    out.push({ kind: "overall", text: `${s.n} trades: ${pct(s.winRate)} win rate, avg ${p(s.avgPnl)}${s.avgWin != null && s.avgLoss != null ? ` (avg win ${p(s.avgWin)}, avg loss ${p(s.avgLoss)})` : ""}.` });
    if (s.followed.length >= 3 && s.against.length >= 3) {
      const wf = s.followed.filter(x => x.won).length / s.followed.length, wa = s.against.filter(x => x.won).length / s.against.length;
      out.push({ kind: "follow", text: wf > wa ? `On my APE calls you win ${pct(wf)}; against my SKIP, ${pct(wa)}. Listen to me more.` : `Against my SKIP you win ${pct(wa)}, on my APE ${pct(wf)}. Still learning; your nose beats mine for now.` });
    }
    if (s.holdWin && s.holdLoss && s.holdLoss > s.holdWin * 1.6) out.push({ kind: "hold", text: `You hold losers ${(s.holdLoss / s.holdWin).toFixed(1)}x longer than winners. Cut fast, let winners run.` });
    // the panel shows a pattern once luck explains it less than one time in five
    for (const g of this.patterns().filter(g => g.luck < 0.2 && Math.abs(g.lift) >= 0.15).slice(0, Math.max(0, limit - out.length))) {
      out.push({ kind: g.lift < 0 ? "bad" : "good", text: g.lift < 0 ? `You bleed on ${g.label}: ${g.wins} wins in ${g.n} trades (avg ${p(g.avgPnl)}), against your usual ${pct(g.base)}.` : `Your best ground: ${g.label}, ${g.wins} wins in ${g.n} trades (avg ${p(g.avgPnl)}), against your usual ${pct(g.base)}.`, pattern: g });
    }
    if (out.length === 1 && s.n < 20) out.push({ kind: "empty", text: `${s.n} trades is too few to see a pattern that luck does not explain. I keep counting.` });
    return out.slice(0, limit);
  }
  // a token under your mouse (or about to be bought) that fits a pattern where you lose
  warn(record, { force = false } = {}) {
    if (!record) return null;
    const mint = record.token?.mint;
    if (!force && this.warned.get(mint) && Date.now() - this.warned.get(mint) < 120000) return null;
    const traits = traitsOf(record);
    // a warning on a token needs five trades behind it and luck explaining it less than one time
    // in ten; the strongest one is said with the owner's own numbers
    const bad = this.patterns(5).filter(g => g.lift <= -0.15 && g.luck < 0.1 && !NOT_A_WARNING.has(g.k) && traits[g.k] === g.v);
    if (!bad.length) return null;
    this.warned.set(mint, Date.now());
    const g = bad[0], pct = v => `${Math.round(v * 100)}%`, pnl = `${g.avgPnl > 0 ? "+" : ""}${Math.round(g.avgPnl)}%`;
    const on = g.k === "verdict" ? g.label : `on ${g.label}`;
    return { mint, text: `Careful: ${on} you won ${g.wins} of ${g.n} trades (avg ${pnl}), against your usual ${pct(g.base)}. This one fits.`, pattern: g, all: bad.slice(0, 3).map(x => x.label) };
  }
}
