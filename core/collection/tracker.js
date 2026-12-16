// The live side of conduct: the owner's wallets' transactions go in (from WalletWatcher, plus a
// one-time look back at each wallet's history), the reputation and the Jimo's karma come out.
// Saved in the data folder as conduct.json.
//
// What this local copy can and cannot be: the owner runs it, so the owner could change it. It is
// right for showing the owner where they stand. Anything that decides an NFT's parts must run the
// same code on a server over the same public chain data and sign the result (see GENES.md).
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";
import { rpc, PUBLIC_RPC } from "../scan/chain.js";
import { Conduct, eventsOf } from "./conduct.js";
import { ownerReputation, driftKarma, alignmentOdds, bandOf, auraOf } from "./karma.js";

const FILE = path.join(CONFIG.dataDir, "conduct.json");
const BACKFILL = { limit: 300, page: 100, pauseMs: PUBLIC_RPC ? 400 : 60 };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ConductTracker {
  constructor({ log = console.log } = {}) {
    const saved = readJson(FILE, {}) || {};
    this.conduct = new Conduct(saved.conduct || {});
    this.karma = saved.karma || null;
    this.backfilled = saved.backfilled || {};
    this.log = log;
    this.timer = null;
    this.busy = new Set();
  }
  link(addresses) { this.conduct.link(addresses); }

  // live transactions wait while a history is being read, so buys and sells stay in time order
  observe(tx, signature) {
    if (this.busy.size) { (this.queue ||= []).push([tx, signature]); return; }
    try { this.conduct.ingest(eventsOf(tx, signature, this.conduct.linked), signature); this.later(); }
    catch (error) { this.log("[conduct]", error.message || error); }
  }
  drain() { const q = this.queue || []; this.queue = []; for (const [tx, sig] of q) this.observe(tx, sig); }
  flagFor(signature) { return this.conduct.flagFor(signature); }

  // the wallet's past, read once, oldest first, so a new Jimo does not start blind
  async backfill(address) {
    if (this.backfilled[address] || this.busy.has(address)) return;
    this.busy.add(address);
    try {
      const sigs = [];
      let before;
      while (sigs.length < BACKFILL.limit) {
        const page = await rpc("getSignaturesForAddress", [address, { limit: BACKFILL.page, before, commitment: "confirmed" }], { timeout: 8000 });
        if (!Array.isArray(page) || !page.length) break;
        sigs.push(...page.filter(s => !s.err)); before = page.at(-1).signature;
        if (page.length < BACKFILL.page) break;
      }
      for (const s of sigs.reverse()) {
        if (this.conduct.seen.has(s.signature)) continue;
        const tx = await rpc("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" }], { timeout: 8000 }).catch(() => null);
        if (tx) this.conduct.ingest(eventsOf(tx, s.signature, this.conduct.linked), s.signature);
        await sleep(BACKFILL.pauseMs);
      }
      this.backfilled[address] = Date.now();
      this.log(`[conduct] read ${sigs.length} past transactions of ${address.slice(0, 6)}…`);
      this.save();
    } catch (error) { this.log("[conduct] backfill", error.message || error); }
    finally { this.busy.delete(address); if (!this.busy.size) this.drain(); }
  }

  snapshot(now = Date.now()) {
    const owner = ownerReputation(this.conduct.entries, { now });
    const holder = this.conduct.holder();
    this.karma = driftKarma(this.karma, owner.rep, now);
    const karma = this.karma.value;
    const recent = this.conduct.entries.filter(e => e.side === "dirty").slice(-5).reverse().map(e => ({ at: e.at, kind: e.kind, text: e.text }));
    return {
      owner, holder, karma: Math.round(karma), band: bandOf(karma).key, aura: auraOf(karma),
      odds: { tier2: alignmentOdds(karma, { holder, confidence: owner.confidence, tier: 2 }), tier3: alignmentOdds(karma, { holder, confidence: owner.confidence, tier: 3 }) },
      launches: Object.keys(this.conduct.launches).length, recent,
    };
  }

  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), 5000); this.timer.unref?.(); }
  save() {
    clearTimeout(this.timer);
    try { writeText(FILE, JSON.stringify({ conduct: this.conduct.toJSON(), karma: this.karma, backfilled: this.backfilled })); }
    catch (error) { this.log("[conduct] save failed:", error.message); }
  }
}
