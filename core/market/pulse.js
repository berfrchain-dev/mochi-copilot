// The trench pulse: how alive the Solana memecoin market is right now, as one number from
// 0 to 100 and a word. Read every minute from public, keyless sources:
//   volume   the 5-minute volume of the most traded meme-sized tokens (Jupiter top traded)
//   breadth  how many of the trending tokens are actually moving up in 5 minutes
//   launches how many tokens are being born per minute (the catalog, and Jupiter's recent list)
//   sol      SOL's 24 h move, a small macro tilt
// It sets Jimo's metabolism (a dead market slows hunger and thirst, so sitting out a bad
// session never starves it), feeds the brain as a sense, and draws the bar on the panel.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config.js";

const JUP = "https://lite-api.jup.ag";
import { WSOL as SOL } from "../solana/consts.js";
const HISTORY = path.join(CONFIG.dataDir, "pulse-history.jsonl");
const KEEP_MS = 8 * 86400000;
// the launchpads and their pools: what "the trenches" trade through, in DefiLlama's names
const TRENCH_PROTOCOLS = /^(pump\.fun|pump\.fun mobile app|pumpswap|launchlab|boop\.fun|moonshot\.money|meteora dynamic bonding curve|stonks|stonkfun|sendfun launchpad|bonkbot|believe|raydium launchlab)$/i;

async function get(url, timeout = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try { const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "jimo-copilot/0.1" } }); return r.ok ? await r.json() : null; }
  catch { return null; } finally { clearTimeout(timer); }
}
const clamp01 = v => Math.max(0, Math.min(1, v));
const logScale = (v, lo, hi) => (v > 0 ? clamp01((Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) : 0);

export const REGIMES = [
  { max: 20, key: "dead", label: "Dead", say: "Trenches are dead. Napping, go touch grass." },
  { max: 40, key: "cold", label: "Cold", say: "Trenches are cold. Only A+ setups." },
  { max: 60, key: "ok", label: "Normal", say: "Trenches normal. Picking spots." },
  { max: 80, key: "hot", label: "Hot", say: "Trenches hot. Eyes open." },
  { max: 101, key: "euphoric", label: "Euphoric", say: "Trenches euphoric. Size down, everything looks like a winner here." },
];

const SETTLE = { margin: 4, reads: 5 };

export class MarketPulse {
  constructor({ catalog = null, emit = () => {}, log = console.log, every = 60000 } = {}) {
    this.catalog = catalog; this.emit = emit; this.log = log; this.every = every;
    this.score = 50; this.regime = REGIMES[2]; this.components = {}; this.at = 0; this.timer = null; this.launchTimes = [];
    this.samples = []; this.llama = null;
    try { const cut = Date.now() - KEEP_MS; this.samples = fs.readFileSync(HISTORY, "utf8").trim().split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(s => s && s.t >= cut); } catch { /* first run */ }
  }
  // the minute-by-minute record this Jimo keeps of the trenches
  record() {
    const c = this.components;
    const s = { t: this.at, v: c.memeVol5m ?? null, a: c.totalVol5m ?? null, l: c.launchesPerMin ?? null, b: c.breadth ?? null, s: this.score };
    this.samples.push(s);
    const cut = Date.now() - KEEP_MS; while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
    try { fs.appendFileSync(HISTORY, JSON.stringify(s) + "\n"); if (this.samples.length % 500 === 0) fs.writeFileSync(HISTORY, this.samples.map(x => JSON.stringify(x)).join("\n") + "\n"); } catch { /* disk */ }
  }
  // Why the thermometer reads what it reads, in plain words with the numbers behind it.
  why() {
    const c = this.components, out = [];
    if (c.memeVol5m == null) return { verdict: "no reading yet", lines: [] };
    const pace24 = c.memeVol24h != null ? c.memeVol24h / 288 : null;             // the 24 h average per 5 min
    const hour = this.samples.filter(s => s.t >= Date.now() - 3600000 && s.v != null);
    const avg1h = hour.length >= 5 ? hour.reduce((a, s) => a + s.v, 0) / hour.length : null;
    const fmt = v => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}k`);
    if (pace24 != null) { const r = c.memeVol5m / pace24; out.push(`${fmt(c.memeVol5m)} in 5m is ${r.toFixed(1)}× the 24h pace (${fmt(pace24)}/5m)`); }
    if (avg1h != null) { const r = c.memeVol5m / avg1h; out.push(r >= 1.15 ? `rising: ${r.toFixed(1)}× the last hour` : r <= 0.85 ? `fading: ${r.toFixed(1)}× the last hour` : "flat vs the last hour"); }
    if (c.breadth != null) out.push(`${Math.round(c.breadth * 100)}% of trending tokens up ≥10% in 5m${c.breadth >= 0.3 ? " (money is rotating in)" : c.breadth < 0.12 ? " (nothing is running)" : ""}`);
    if (c.launchesPerMin != null) out.push(`${c.launchesPerMin.toFixed(0)} launches/min${c.launchesPerMin >= 60 ? " (crowded, lots of clones)" : c.launchesPerMin < 15 ? " (quiet)" : ""}`);
    if (c.solChange24h != null) out.push(`SOL ${c.solChange24h > 0 ? "+" : ""}${c.solChange24h.toFixed(1)}% 24h`);
    const r24 = pace24 ? c.memeVol5m / pace24 : null;
    const verdict = r24 == null ? this.regime.label : r24 >= 1.8 ? "very strong: volume well above the day's pace" : r24 >= 1.15 ? "good: volume above the day's pace" : r24 >= 0.7 ? "normal: volume around the day's pace" : r24 >= 0.4 ? "weak: volume below the day's pace" : "dead: a fraction of the day's pace";
    return { verdict, lines: out, ratio24h: r24, avg1h };
  }
  // The chart series. 4h / 1d from this Jimo's own minute samples (bucketed); 1w / 1m / 6m
  // from DefiLlama's daily volume of the trench protocols (cached an hour).
  async series(range = "1d") {
    const now = Date.now();
    if (range === "4h" || range === "1d") {
      const span = range === "4h" ? 4 * 3600000 : 86400000, bucket = range === "4h" ? 5 * 60000 : 15 * 60000;
      const pts = this.samples.filter(s => s.t >= now - span && s.v != null);
      const buckets = new Map();
      for (const s of pts) { const k = Math.floor(s.t / bucket) * bucket; const b = buckets.get(k) || { t: k, sum: 0, n: 0 }; b.sum += s.v; b.n++; buckets.set(k, b); }
      const points = [...buckets.values()].sort((a, b) => a.t - b.t).map(b => ({ t: b.t, v: b.sum / b.n }));
      return { range, unit: "$ / 5 min", source: "Jimo samples (Jupiter top traded, every minute)", points, since: this.samples[0]?.t || null, coverageMin: Math.round(pts.length) };
    }
    if (!this.llama || now - this.llama.at > 3600000) {
      const r = await get("https://api.llama.fi/overview/dexs/solana?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=false&dataType=dailyVolume", 15000);
      if (r?.totalDataChartBreakdown) {
        const daily = r.totalDataChartBreakdown.map(([ts, by]) => ({ t: ts * 1000, v: Object.entries(by).filter(([n]) => TRENCH_PROTOCOLS.test(n)).reduce((s, [, v]) => s + (v || 0), 0), all: Object.values(by).reduce((s, v) => s + (v || 0), 0) }));
        this.llama = { at: now, daily };
      }
    }
    const days = range === "1w" ? 7 : range === "1m" ? 30 : 182;
    const points = (this.llama?.daily || []).filter(p => p.t >= now - days * 86400000);
    return { range, unit: "$ / day", source: "DefiLlama · pump.fun, PumpSwap, LaunchLab, boop.fun, moonshot, Meteora DBC, stonk.fun, sendfun", points, all: points.map(p => ({ t: p.t, v: p.all })) };
  }
  start() { this.stop(); this.tick(); this.timer = setInterval(() => this.tick(), this.every); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  sawLaunch() { const now = Date.now(); this.launchTimes.push(now); while (this.launchTimes.length && this.launchTimes[0] < now - 600000) this.launchTimes.shift(); }
  launchesPerMinute() { return this.launchTimes.length / 10; }

  async tick() {
    const [top, trending, recent, price, top24] = await Promise.all([
      get(`${JUP}/tokens/v2/toptraded/5m`), get(`${JUP}/tokens/v2/toptrending/5m`), get(`${JUP}/tokens/v2/recent`), get(`${JUP}/price/v3?ids=${SOL}`), get(`${JUP}/tokens/v2/toptraded/24h`),
    ]);
    const c = {};
    if (Array.isArray(top24)) {
      const v24 = t => (t.stats24h?.buyVolume || 0) + (t.stats24h?.sellVolume || 0);
      c.totalVol24h = top24.reduce((s, t) => s + v24(t), 0);
      c.memeVol24h = top24.filter(t => t.launchpad || (t.mcap && t.mcap < 50e6)).reduce((s, t) => s + v24(t), 0);
    }
    if (Array.isArray(top)) {
      const vol = t => (t.stats5m?.buyVolume || 0) + (t.stats5m?.sellVolume || 0);
      const memes = top.filter(t => t.launchpad || (t.mcap && t.mcap < 50e6));
      c.memeVol5m = memes.reduce((s, t) => s + vol(t), 0);
      c.totalVol5m = top.reduce((s, t) => s + vol(t), 0);
      c.runners = memes.filter(t => (t.stats5m?.priceChange || 0) >= 10).length;
    }
    if (Array.isArray(trending) && trending.length) c.breadth = trending.filter(t => (t.stats5m?.priceChange || 0) >= 10).length / trending.length;
    if (Array.isArray(recent) && recent.length >= 2) {
      const times = recent.map(t => Date.parse(t.firstPool?.createdAt || 0)).filter(Boolean).sort((a, b) => a - b);
      const span = (times[times.length - 1] - times[0]) / 60000;
      c.launchesPerMinJup = span > 0 ? recent.length / span : null;
    }
    // own count only once its ten-minute window has filled; Jupiter's recent list until then
    this.startedAt ||= Date.now();
    c.launchesPerMin = this.launchTimes.length && Date.now() - this.startedAt >= 600000 ? this.launchesPerMinute() : (c.launchesPerMinJup ?? (this.launchTimes.length ? this.launchesPerMinute() : null));
    const sol = price?.[SOL];
    if (sol) { c.solPrice = sol.usdPrice; c.solChange24h = sol.priceChange24h; }
    // the score
    const volScore = c.memeVol5m != null ? logScale(c.memeVol5m, 2e5, 1.5e7) : 0.5;
    const breadthScore = c.breadth != null ? clamp01(c.breadth / 0.4) : 0.5;
    const launchScore = c.launchesPerMin != null ? logScale(c.launchesPerMin, 5, 150) : 0.5;
    const solTilt = c.solChange24h != null ? clamp01(0.5 + c.solChange24h / 20) : 0.5;
    const score = Math.round(100 * (0.45 * volScore + 0.25 * breadthScore + 0.15 * launchScore + 0.15 * solTilt));
    const regime = this.settle(score);
    const changed = regime.key !== this.regime.key && this.at > 0;
    this.score = score; this.regime = regime; this.components = c; this.at = Date.now();
    this.record();
    this.emit("pulse", this.snapshot());
    if (changed) this.emit("regime", { regime, score });
  }
  // The regime does not flip on a score sitting on a line (59, 61, 58...): a new regime needs the
  // score past the line by a margin and kept there for five reads in a row. The first read sets
  // it at once.
  settle(score) {
    const raw = REGIMES.find(r => score < r.max) || REGIMES[REGIMES.length - 1];
    if (!this.at || raw.key === this.regime.key) { this.pending = null; return this.at ? this.regime : raw; }
    const i = REGIMES.indexOf(this.regime), j = REGIMES.indexOf(raw);
    const line = j > i ? REGIMES[i].max : REGIMES[i - 1]?.max ?? 0;   // the boundary crossed out of the current regime
    if (Math.abs(score - line) < SETTLE.margin) { this.pending = null; return this.regime; }
    if (!this.pending || this.pending.key !== raw.key) this.pending = { key: raw.key, reads: 0 };
    if (++this.pending.reads < SETTLE.reads) return this.regime;
    this.pending = null;
    return raw;
  }
  // 0.2 (dead market) .. 1.2 (euphoric): how fast hunger and thirst grow
  metabolism() { return 0.2 + (this.score / 100) * 1.0; }
  snapshot() { return { score: this.score, regime: this.regime.key, label: this.regime.label, components: this.components, at: this.at, why: this.why() }; }
}
