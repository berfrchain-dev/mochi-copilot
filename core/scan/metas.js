// The narrative radar: what the trenches are talking about right now, and what has actually
// paid. Three sources feed one heat map of keywords:
//   1. the launch catalog: names and tickers being deployed in the last hours (a wave of the
//      same word is a meta forming, and a launch farm milking it);
//   2. DexScreener's boosted / latest profiles: tokens someone paid attention for;
//   3. memory: for every keyword, the rolling PnL of the verdicts the market graded here.
// The brain senses two numbers per token: how hot its words are, and how those words have
// paid before. The rest is what a human reads on the Conselhos tab: hot metas, dead metas.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeText } from "../util/store.js";
import { CONFIG } from "../config.js";

const FILE = path.join(CONFIG.dataDir, "metas.json");
const STOP = new Set(["the", "and", "for", "coin", "token", "sol", "solana", "pump", "fun", "meme", "memecoin", "official", "inu", "new", "with", "this", "that", "from", "your", "you", "are", "our", "its", "not", "all", "just", "will", "can", "has", "have", "was", "but", "out", "one", "get", "now", "com", "www", "http", "https"]);
const WINDOW_MS = 3 * 60 * 60 * 1000;

export function keywordsOf(token) {
  const text = `${token.name || ""} ${token.symbol || ""} ${(token.description || "").slice(0, 200)}`.toLowerCase();
  const words = text.replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length >= 3 && w.length <= 20 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].slice(0, 12);
}

export class MetaRadar {
  constructor() {
    this.launches = [];            // {at, words, source}
    this.boosted = new Map();      // word -> last seen at
    this.memory = {};              // word -> {n, pnl, rugs, wins}
    this.memory = readJson(FILE, {}).memory || {};
    this.lastSave = 0;
  }
  save() { if (Date.now() - this.lastSave < 30000) return; this.lastSave = Date.now(); try { writeText(FILE, JSON.stringify({ memory: this.memory })); } catch (error) { console.log("[metas] save failed:", error.message); } }
  prune() { const cut = Date.now() - WINDOW_MS; while (this.launches.length && this.launches[0].at < cut) this.launches.shift(); for (const [w, at] of this.boosted) if (at < cut) this.boosted.delete(w); }

  // a launch seen (from the catalog feed or from the screen)
  sawLaunch(token, source = "catalog") { const words = keywordsOf(token); if (!words.length) return; this.launches.push({ at: Date.now(), words, source }); if (this.launches.length > 20000) this.launches.splice(0, 5000); }
  sawBoost(token) { for (const w of keywordsOf(token)) this.boosted.set(w, Date.now()); }
  // the market's grade of a token, remembered per word
  learn(token, { pnlPct, rugged }) {
    for (const w of keywordsOf(token)) {
      const m = this.memory[w] || { n: 0, pnl: 0, rugs: 0, wins: 0 };
      m.n++; m.pnl += Math.max(-100, Math.min(300, pnlPct ?? -100)); m.rugs += rugged ? 1 : 0; m.wins += (pnlPct ?? -100) >= 20 ? 1 : 0;
      this.memory[w] = m;
    }
    this.save();
  }
  // counts of each word across recent launches
  counts() {
    this.prune();
    const c = new Map();
    for (const l of this.launches) for (const w of l.words) c.set(w, (c.get(w) || 0) + 1);
    return c;
  }
  // the two senses: heat in [0, 1] and history in [0, 1] (0.5 = unknown / neutral)
  senseOf(token) {
    const words = keywordsOf(token), counts = this.counts();
    let heat = 0, hist = 0, histN = 0;
    for (const w of words) {
      const n = counts.get(w) || 0;
      heat = Math.max(heat, Math.min(1, Math.log10(1 + n) / 2) + (this.boosted.has(w) ? 0.25 : 0));
      const m = this.memory[w];
      if (m && m.n >= 3) { hist += Math.max(-1, Math.min(1, m.pnl / m.n / 60)); histN++; }
    }
    return { heat: Math.min(1, heat), history: histN ? (hist / histN + 1) / 2 : null, words };
  }
  // what a human reads
  report(limit = 8) {
    const counts = this.counts();
    const hot = [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([word, n]) => ({ word, launches: n, boosted: this.boosted.has(word), memory: this.memory[word] || null }));
    const graded = Object.entries(this.memory).filter(([, m]) => m.n >= 3).map(([word, m]) => ({ word, n: m.n, avgPnl: m.pnl / m.n, rugRate: m.rugs / m.n, winRate: m.wins / m.n }));
    return {
      hot, paid: graded.sort((a, b) => b.avgPnl - a.avgPnl).slice(0, limit), bled: graded.sort((a, b) => a.avgPnl - b.avgPnl).slice(0, limit),
      launchesLast3h: this.launches.length, wordsKnown: Object.keys(this.memory).length,
    };
  }
}
