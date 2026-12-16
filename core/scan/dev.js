// The people behind a launch, remembered. Two dossiers that outlive any single token:
//   devs     — the wallet that created the token: how old it is, how many launches it has in
//              its recent history, and how the tokens Jimo already graded from this wallet
//              ended (rugs, pumps). A serial deployer is known the second time, not the tenth.
//   handles  — the X account used for the thesis / lore: how many tokens it has fronted and
//              how they went. A handle reused across launches in a week is a farm's megaphone.
// Both feed the brain as senses and the panel as reasons. Everything is read-only, public data.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeText } from "../util/store.js";
import { CONFIG } from "../config.js";
import { PUBLIC_RPC, rpc, rpcBatch } from "./chain.js";
import { registrableDomain } from "./osint/website.js";

// the key of a website: its registrable domain, or the full host on a multi-tenant free host
const MULTI = /vercel\.app|netlify\.app|github\.io|pages\.dev|framer\.(website|app)|carrd\.co|wixsite|webflow\.io|lovable\.app|replit\.app|tiiny\.site|glitch\.me|vercel\.run|surge\.sh/i;
export function siteKeyOf(url) {
  if (!url) return null;
  try { const h = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url).hostname.toLowerCase(); if (!h.includes(".")) return null; return MULTI.test(h) ? h : registrableDomain(h); } catch { return null; }
}

const FILE = path.join(CONFIG.dataDir, "dossier.json");

export class Dossier {
  constructor() {
    this.devs = {}; this.handles = {}; this.sites = {};
    Object.assign(this, readJson(FILE, {}));
    this.sites ||= {};
    this.lastSave = 0;
  }
  save(force = false) {
    if (!force && Date.now() - this.lastSave < 20000) return;
    this.lastSave = Date.now();
    try { writeText(FILE, JSON.stringify({ devs: this.devs, handles: this.handles, sites: this.sites })); } catch (error) { console.log("[dossier] save failed:", error.message); }
  }
  // a token seen: bind it to its creator and to its X handle
  saw(token) {
    const now = Date.now();
    if (token.creator) {
      const d = this.devs[token.creator] || { firstSeen: now, tokens: {} };
      d.lastSeen = now;
      d.tokens[token.mint] = d.tokens[token.mint] || { symbol: token.symbol || null, at: now, outcome: null };
      this.devs[token.creator] = d;
    }
    const handle = handleOf(token.socials?.twitter);
    if (handle) {
      const h = this.handles[handle] || { firstSeen: now, tokens: {} };
      h.lastSeen = now;
      h.tokens[token.mint] = h.tokens[token.mint] || { symbol: token.symbol || null, at: now, outcome: null };
      this.handles[handle] = h;
    }
    const site = siteKeyOf(token.socials?.website);
    if (site) {
      const s = this.sites[site] || { firstSeen: now, tokens: {} };
      s.lastSeen = now;
      s.tokens[token.mint] = s.tokens[token.mint] || { symbol: token.symbol || null, at: now, outcome: null };
      this.sites[site] = s;
    }
    this.save();
  }
  // the market's grade of a token, written on its people
  learn(token, { pnlPct, rugged }) {
    const outcome = { pnlPct: pnlPct ?? -100, rugged: !!rugged, at: Date.now() };
    const d = token.creator && this.devs[token.creator]; if (d && d.tokens[token.mint]) d.tokens[token.mint].outcome = outcome;
    const handle = handleOf(token.socials?.twitter);
    const h = handle && this.handles[handle]; if (h && h.tokens[token.mint]) h.tokens[token.mint].outcome = outcome;
    const site = siteKeyOf(token.socials?.website);
    const s = site && this.sites[site]; if (s && s.tokens[token.mint]) s.tokens[token.mint].outcome = outcome;
    this.save(true);
  }
  static stats(entry) {
    if (!entry) return null;
    const tokens = Object.values(entry.tokens || {});
    const graded = tokens.filter(t => t.outcome);
    const rugs = graded.filter(t => t.outcome.rugged || t.outcome.pnlPct <= -60).length;
    const pumps = graded.filter(t => t.outcome.pnlPct >= 50).length;
    const avg = graded.length ? graded.reduce((s, t) => s + Math.max(-100, Math.min(300, t.outcome.pnlPct)), 0) / graded.length : null;
    const week = tokens.filter(t => Date.now() - t.at < 7 * 86400000).length;
    return { launches: tokens.length, graded: graded.length, rugs, pumps, avgPnl: avg, lastWeek: week, firstSeen: entry.firstSeen };
  }
  devStats(creator) { return Dossier.stats(creator && this.devs[creator]); }
  handleStats(twitterUrl) { return Dossier.stats(this.handles[handleOf(twitterUrl)]); }
  siteStats(url) { const k = siteKeyOf(url); return k ? Dossier.stats(this.sites[k]) : null; }
}

export function handleOf(url) {
  const m = String(url || "").match(/(?:x|twitter)\.com\/(?:#!\/)?([A-Za-z0-9_]{1,15})(?:[/?]|$)/i);
  if (!m || /^(home|search|explore|i|intent|share|hashtag|login)$/i.test(m[1])) return null;
  return m[1].toLowerCase();
}

// The creator wallet, on chain: age and activity from its signatures, launches counted from
// the transactions that touched a launchpad program. A handful of calls, under one budget.
export async function scanDev(creator, { budget = 1500 } = {}) {
  const started = Date.now();
  const out = { ok: false, creator, ms: 0 };
  if (!creator) return out;
  try {
    const [balance, sigs] = await Promise.all([
      rpc("getBalance", [creator, { commitment: "confirmed" }], { timeout: budget }).catch(() => null),
      rpc("getSignaturesForAddress", [creator, { limit: PUBLIC_RPC ? 50 : 300, commitment: "confirmed" }], { timeout: budget }).catch(() => null),
    ]);
    out.balanceSol = balance?.value != null ? balance.value / 1e9 : null;
    const list = Array.isArray(sigs) ? sigs : [];
    out.txCount = list.length;
    out.exhausted = list.length < (PUBLIC_RPC ? 50 : 300);     // the whole history fits: the wallet is young
    const times = list.map(s => s.blockTime).filter(Boolean);
    if (times.length) {
      out.oldestSeenAt = Math.min(...times) * 1000; out.newestAt = Math.max(...times) * 1000;
      out.ageDays = out.exhausted ? (Date.now() - out.oldestSeenAt) / 86400000 : null;   // only exact when the history fits
      out.activeDays = (Date.now() - out.oldestSeenAt) / 86400000;
    }
    // launches: transactions that touched pump.fun / bonk with a "create"-sized footprint
    const left = budget - (Date.now() - started);
    const sample = list.slice(0, PUBLIC_RPC ? 8 : 60);
    if (sample.length && left > 400) {
      const params = s => ["getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 255, commitment: "confirmed" }]];
      // a slow batch costs the launch count, not the age and balance already read
      let txs = [];
      try { txs = PUBLIC_RPC ? await Promise.all(sample.map(s => rpc(...params(s), { timeout: left }).catch(() => null))) : await rpcBatch(sample.map(params), { timeout: left }); }
      catch { out.partial = "transaction sample timed out"; }
      let creates = 0; const mints = new Set();
      for (const tx of txs) {
        if (!tx?.meta) continue;
        const logs = (tx.meta.logMessages || []).join("\n");
        if (!/Instruction: Create\b/i.test(logs)) continue;
        if (!/6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P|LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj/.test(logs)) continue;
        creates++;
        for (const b of tx.meta.postTokenBalances || []) if (b.mint) mints.add(b.mint);
      }
      out.sampled = txs.filter(t => t?.meta).length;
      out.launchesInSample = creates;
      out.launchRate = out.sampled ? creates / out.sampled : null;
    }
    out.ok = true;
  } catch (error) { out.error = String(error.message || error).slice(0, 100); }
  out.ms = Date.now() - started;
  return out;
}
