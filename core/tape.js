// The tape: every transaction of the token whose page is open, as it lands, read from your RPC.
// A WebSocket subscription to the mint's logs delivers each signature; the transaction is read
// and parsed (who signed, bought or sold, how much SOL, priority paid); a poll every five
// seconds is the safety net when the socket is quiet or dead. Nothing here costs a token: the
// lines Jimo says are built from the numbers and from the wallet book (your preset first).
//
// What it watches for, in order of weight: the dev selling, a wallet you graded (super alpha,
// farmer, rugger…) buying or selling, a launch wallet dumping, a wallet linked by funding
// (one hand) selling, a big trade from a fresh face, and the tape's own rhythm each minute.
// Everything a wallet does here is written to Jimo's judgment of it (walletbook.observe).
import { CONFIG } from "./config.js";
import crypto from "node:crypto";
import { rpc, rpcBatch, b58encode } from "./scan/chain.js";
import { JITO_TIPS, WSOL } from "./solana/consts.js";
import { readEntry } from "./scan/playbook.js";
import { alertQuiet } from "./voice/alert-taste.js";
import { learnGroup } from "./scan/bundles.js";
import { lowFeeCut } from "./scan/feenorms.js";
import { recordRug, rugsBy } from "./scan/ruggers.js";
import { readTrade, priceSolOf, solUsdOf, VANISH_PROGRAM } from "./scan/flows.js";
import { rugMemory } from "./memory/events.js";

// a number's colour on the alert card: red at or above hi, yellow at or above mid, green below
const toneOf = (v, hi, mid) => (v >= hi ? "r" : v >= mid ? "y" : "g");
const cap = t => String(t || "").charAt(0).toUpperCase() + String(t || "").slice(1);

const WS_URL = CONFIG.rpc.replace(/^http/, "ws");
// the WebSocket class: the runtime's own when it has one (Node 22+), else the ws package (Electron's Node 20)
const WS = globalThis.WebSocket || (await import("ws")).default;
const txParams = s => ["getTransaction", [s, { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" }]];
const sol = v => v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2);
// The trade events pump.fun and PumpSwap write in their logs ("Program data:"), decoded the moment
// the signature arrives at "processed": who bought or sold, how many tokens, for how much SOL.
// No transaction read, no wait for "confirmed". Layouts checked against live transactions:
//   pump.fun TradeEvent: mint @8, sol_amount u64 @40, token_amount u64 @48, is_buy @56, user @57
//   PumpSwap Buy/SellEvent: timestamp, 13 u64 (#0 base amount, #12 user quote amount), pool, user
//   PumpSwap pool account: base_mint @43, quote_mint @75 (a pool may hold the token as quote)
// and the pool behind each trade, so a sell's bite of it is known at once:
//   pump.fun TradeEvent: virtual_sol_reserves @97, real_sol_reserves @113 (after the trade)
//   PumpSwap Buy/SellEvent: #4 pool base reserves, #5 pool quote reserves (before the trade)
const PUMP_AMM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const EVT = Object.fromEntries(["TradeEvent", "BuyEvent", "SellEvent"].map(n => [n, crypto.createHash("sha256").update("event:" + n).digest().subarray(0, 8).toString("hex")]));
const poolMintsCache = new Map();   // pool -> promise of { base, quote } | null
function poolMints(pool) {
  if (!poolMintsCache.has(pool)) {
    poolMintsCache.set(pool, rpc("getAccountInfo", [pool, { encoding: "base64" }], { timeout: 3000 }).then(r => {
      const b = Buffer.from(r?.value?.data?.[0] || "", "base64");
      return r?.value?.owner === PUMP_AMM && b.length >= 107 ? { base: b58encode(b.subarray(43, 75)), quote: b58encode(b.subarray(75, 107)) } : null;
    }).catch(() => { poolMintsCache.delete(pool); return null; }));
    if (poolMintsCache.size > 500) poolMintsCache.delete(poolMintsCache.keys().next().value);
  }
  return poolMintsCache.get(pool);
}
async function tradesInLogs(mint, logs) {
  const out = [];
  for (const l of logs || []) {
    if (!l.startsWith("Program data: ")) continue;
    let b; try { b = Buffer.from(l.slice(14), "base64"); } catch { continue; }
    if (b.length < 89) continue;
    const h = b.subarray(0, 8).toString("hex");
    if (h === EVT.TradeEvent) {
      if (b58encode(b.subarray(8, 40)) !== mint) continue;
      const isBuy = b[56] === 1, solAmt = Number(b.readBigUInt64LE(40)) / 1e9;
      const after = b.length >= 121 ? Number(b.readBigUInt64LE(113)) / 1e9 : b.length >= 105 ? Math.max(0, Number(b.readBigUInt64LE(97)) / 1e9 - 30) : null;
      out.push({ user: b58encode(b.subarray(57, 89)), isBuy, sol: solAmt, raw: Number(b.readBigUInt64LE(48)), bite: !isBuy && after != null && solAmt + after > 0 ? solAmt / (solAmt + after) : null, poolSol: after != null ? (isBuy ? after - solAmt : after + solAmt) : null });
    } else if ((h === EVT.BuyEvent || h === EVT.SellEvent) && b.length >= 16 + 13 * 8 + 64) {
      const off = 16 + 13 * 8, pool = b58encode(b.subarray(off, off + 32)), user = b58encode(b.subarray(off + 32, off + 64));
      const pm = await poolMints(pool); if (!pm) continue;
      const n0 = Number(b.readBigUInt64LE(16)), n12 = Number(b.readBigUInt64LE(16 + 12 * 8));
      const n4 = Number(b.readBigUInt64LE(16 + 4 * 8)), n5 = Number(b.readBigUInt64LE(16 + 5 * 8));
      if (pm.base === mint) { const isBuy = h === EVT.BuyEvent; out.push({ user, isBuy, sol: n12 / 1e9, raw: n0, bite: !isBuy && n5 > 0 ? Math.min(1, n12 / n5) : null, poolSol: n5 / 1e9 }); }
      else if (pm.quote === mint) { const isBuy = h === EVT.SellEvent; out.push({ user, isBuy, sol: n0 / 1e9, raw: n12, bite: !isBuy && n4 > 0 ? Math.min(1, n0 / n4) : null, poolSol: n4 / 1e9 }); }
    }
  }
  return out;
}
export const _test = { tradesInLogs, EVT };
const pickOne = list => list[Math.floor(Math.random() * list.length)];
const GRADE_LINES = {
  superalpha: { buy: "{name} in with {sol} SOL. Super alpha: prints more than he misses.", sell: "{name} (super alpha) sold {sol} SOL. Noted." },
  alpha: { buy: "{name} (alpha) bought {sol} SOL.", sell: "{name} (alpha) sold {sol} SOL." },
  normal: { buy: "{name} bought {sol} SOL.", sell: "{name} sold {sol} SOL." },
  farmer: { buy: "{name} bought {sol} SOL. He pulls volume, but he farms his followers: you are his exit.", sell: "{name} (farmer) sold {sol} SOL: the farm is harvesting." },
  rugger: { buy: "{name} bought {sol} SOL. His tokens rug. Not a buyer, a warning.", sell: "{name} (rugger) sold {sol} SOL." },
  kol: { buy: "{name} (KOL) bought {sol} SOL: eyes coming, exits too.", sell: "{name} (KOL) sold {sol} SOL: the followers are next." },
  whale: { buy: "{name} (whale) bought {sol} SOL.", sell: "{name} (whale) sold {sol} SOL." },
  insider: { buy: "{name} (insider) bought {sol} SOL.", sell: "{name} (insider) sold {sol} SOL." },
  bundler: { buy: "{name} (bundler) bought {sol} SOL.", sell: "{name} (bundler) sold {sol} SOL." },
  sniper: { buy: "{name} (sniper) bought {sol} SOL.", sell: "{name} (sniper) sold {sol} SOL: the snipe is done." },
  cabal: { buy: "{name} (cabal) bought {sol} SOL.", sell: "{name} (cabal) sold {sol} SOL." },
  smart: { buy: "{name} (smart money) bought {sol} SOL.", sell: "{name} (smart money) sold {sol} SOL." },
  found: { buy: "{name} (Jimo-found) bought {sol} SOL.", sell: "{name} (Jimo-found) sold {sol} SOL." },
  // Wallet Discovery: a PnL that does not mean what it says
  washed: { buy: "{name} bought {sol} SOL. Washed: printed before, bleeds lately.", sell: "{name} (washed) sold {sol} SOL." },
  washtrader: { buy: "{name} bought {sol} SOL. Its PnL is self-trades: not a signal.", sell: "{name} (wash trader) sold {sol} SOL: volume, not a signal." },
  sidewallet: { buy: "{name} bought {sol} SOL: a side wallet of {main}.", sell: "{name} (side of {main}) sold {sol} SOL." },
  tracked: { buy: "{name} (your tracker) bought {sol} SOL.", sell: "{name} (your tracker) sold {sol} SOL." },
};
const GRADES = ["superalpha", "alpha", "farmer", "washtrader", "rugger", "kol", "whale", "insider", "bundler", "sniper", "cabal", "sidewallet", "washed", "found", "smart", "normal", "tracked"];
// supply in one wallet: a clean cook sizes 0.5-3% per wallet; 3.5% starts to scare the room; 5% holds the token hostage
const SIZE = { clean: 0.5, bearish: 3.5, hostage: 5 };
const MIN_RUG_POOL_SOL = 2;

export class Tape {
  constructor(copilot, log = console.log) { this.copilot = copilot; this.log = log; this.current = null; this.ws = null; }
  get on() { return !!this.current; }

  start(record) {
    if (!record?.token?.mint) return;
    clearTimeout(this.releaseTimer); this.releaseTimer = null;   // the page came back in time: the tape never stopped
    if (this.current?.mint === record.token.mint) { this.current.record = record; return; }
    this.stop();
    const cur = this.session(record);
    this.current = cur;
    this.prime(cur).then(() => this.connect(cur));
    if (record.deep) setTimeout(() => this.watchHand(record), 1500);
    this.pollTimer = setInterval(() => this.poll().catch(() => {}), 5000);
    this.minuteTimer = setInterval(() => this.minute(), 60000);
    this.log(`[tape] on ${record.token.symbol || cur.mint.slice(0, 6)}: live transactions by RPC`);
    setTimeout(() => { if (this.current === cur) { this.ruggerCheck(cur); this.botCheck(cur); } }, 1200);
  }
  // everything the tape keeps about the open token (no socket, no timers: tests build one too)
  session(record) {
    return { mint: record.token.mint, record, since: Date.now(), seen: new Set(), events: [], lastSig: null, lastSayAt: 0, saidWallet: new Map(), wsAlive: false, lastWsAt: 0, minute: { buys: 0, sells: 0, buySol: 0, sellSol: 0, wallets: new Set() }, stats: { buys: 0, sells: 0, buySol: 0, sellSol: 0, wallets: new Set(), txs: 0, known: 0 }, checks: 0, linked: { sellers: new Set(), sol: 0, pct: 0, level: 0 }, earlyDump: { wallets: new Set(), sol: 0, pct: 0 }, devSold: 0, holding: new Map((record.deep?.top || []).filter(h => h.owner && h.pct != null).map(h => [h.owner, h.pct])), recentBuys: [], fedBy: new Map(), sideFlowPct: 0, sizeSaid: new Set(), hostage: null, cobuySaid: new Set(), sold: new Map(), rebuys: [], fomo: null, fomoSaidAt: 0, fomoHot: false, minutes: 0, burst: { items: [], timer: null }, panic: { level: 0, at: 0, score: 0 } };
  }
  // The page left: the tape lingers 30 s before it stops. A focus that flickers (a click on Jimo,
  // a tab switch and back) keeps the socket and everything the tape gathered: who fed whom, the
  // last seconds of sells, the episodes. A rug setup is read across those flickers, not reset.
  release() { clearTimeout(this.releaseTimer); if (!this.current) return; this.releaseTimer = setTimeout(() => { this.releaseTimer = null; this.stop(); }, 30000); this.releaseTimer.unref?.(); }
  stop() {
    clearTimeout(this.releaseTimer); this.releaseTimer = null;
    const cur = this.current; if (!cur) return;
    clearInterval(this.pollTimer); clearInterval(this.minuteTimer); clearTimeout(cur.batchTimer); for (const t of cur.timers || []) clearTimeout(t);
    for (const ep of cur.episodes?.values() || []) if (ep.saidAt) this.learnEpisode(cur, ep);   // the hands still selling teach what they did so far
    try { this.ws?.close(); } catch { /* closing anyway */ }
    this.ws = null; this.current = null;
    this.log(`[tape] off ${cur.record.token.symbol || cur.mint.slice(0, 6)}: ${cur.stats.txs} txs read, ${cur.stats.buys} buys / ${cur.stats.sells} sells`);
  }
  // the newest signature right now, so only what comes after it is read
  async prime(cur) {
    const sigs = await rpc("getSignaturesForAddress", [cur.mint, { limit: 1, commitment: "confirmed" }], { timeout: 4000 }).catch(() => null);
    if (Array.isArray(sigs) && sigs[0]) { cur.lastSig = sigs[0].signature; cur.seen.add(sigs[0].signature); }
  }
  connect(cur) {
    if (this.current !== cur) return;
    let ws;
    try { ws = new WS(WS_URL); } catch (e) { this.log("[tape] websocket unavailable, polling only"); return; }
    this.ws = ws;
    // "processed": the signature arrives the moment a leader saw it, a second or so before it is
    // confirmed; the transaction is then fetched as soon as it confirms (short retries)
    // "confirmed": the transaction is readable the moment its signature arrives, so one read per
    // transaction instead of three; signatures are gathered for 400 ms and read in one batch
    // "processed": the signature the moment a leader saw it; the transaction is read as soon as
    // it confirms (short retries). Signatures are gathered for 150 ms and read in one batch.
    ws.onopen = () => { cur.wsFails = 0; cur.watch = { byReq: new Map(), bySub: new Map(), accounts: new Set() }; try { ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "logsSubscribe", params: [{ mentions: [cur.mint] }, { commitment: "processed" }] })); } catch { /* the poll covers */ } if (cur.record.deep) setTimeout(() => this.watchHand(cur.record), 300); };
    ws.onmessage = m => {
      let j; try { j = JSON.parse(m.data); } catch { return; }
      if (j.method === "accountNotification") { this.onAccount(cur, j.params?.subscription, j.params?.result?.value); return; }
      if (j.id != null && j.result != null && cur.watch?.byReq.has(j.id)) { const meta = cur.watch.byReq.get(j.id); cur.watch.byReq.delete(j.id); meta.sub = j.result; cur.watch.bySub.set(j.result, meta); return; }
      if (j.method !== "logsNotification") return;
      const v = j.params?.result?.value;
      if (v?.signature && !v.err) {
        cur.wsAlive = true; cur.lastWsAt = Date.now();
        if (!cur.seen.has(v.signature) && v.logs?.some(l => l.startsWith("Program data: "))) {
          const sig = v.signature; cur.seen.add(sig);
          tradesInLogs(cur.mint, v.logs).then(trades => {
            if (this.current !== cur) return;
            // pump's TradeEvent often carries a zero sol_amount now (seen 2026-10-10 on routed trades): the whole
            // transaction is read instead, its balances tell the SOL that really moved
            if (!trades.length || trades.some(t => !(t.sol > 0))) { cur.seen.delete(sig); (cur.batch ||= []).push(sig); if (!cur.batchTimer) cur.batchTimer = setTimeout(() => { cur.batchTimer = null; const b = cur.batch || []; cur.batch = []; this.ingest(cur, b).catch(() => {}); }, 150); return; }
            const dec = cur.record.chain?.decimals ?? 6, supply = cur.record.chain?.supply || null;
            // a trade run through Vanish: its "user" is a one-time wallet, never a person to judge
            const priv = v.logs.some(l => l.includes(VANISH_PROGRAM)) ? "vanish" : null;
            for (const t of trades) {
              const tokens = t.raw / 10 ** dec;
              this.handle(cur, { signature: sig, at: Date.now(), signer: t.user, kind: t.isBuy ? "buy" : "sell", tokens, sol: t.sol, bite: t.bite ?? null, poolSol: t.poolSol ?? null, tip: null, fee: null, pct: supply ? Math.round((tokens / supply) * 10000) / 100 : null, fast: true, private: priv });
            }
          }).catch(() => { cur.seen.delete(sig); });
          return;
        }
        (cur.batch ||= []).push(v.signature);
        if (!cur.batchTimer) cur.batchTimer = setTimeout(() => { cur.batchTimer = null; const b = cur.batch || []; cur.batch = []; this.ingest(cur, b).catch(() => {}); }, 150);
      }
    };
    ws.onerror = () => { if (!cur.wsErrorSaid) { cur.wsErrorSaid = true; this.log("[tape] websocket error: polling every 5 s until it is back"); } };
    ws.onclose = () => { if (this.current === cur) { cur.wsAlive = false; cur.wsFails = (cur.wsFails || 0) + 1; setTimeout(() => this.connect(cur), Math.min(60000, 3000 * 2 ** Math.min(5, cur.wsFails - 1))); } };
  }
  // the safety net: whatever the socket did not deliver in the last 45 s
  async poll() {
    const cur = this.current; if (!cur) return;
    if (cur.wsAlive && Date.now() - cur.lastWsAt < 45000) return;
    const sigs = await rpc("getSignaturesForAddress", [cur.mint, { limit: 25, commitment: "confirmed", ...(cur.lastSig ? { until: cur.lastSig } : {}) }], { timeout: 4000 }).catch(() => null);
    if (!Array.isArray(sigs) || !sigs.length) return;
    cur.lastSig = sigs[0].signature;
    await this.ingest(cur, sigs.filter(s => !s.err).map(s => s.signature).reverse());
  }
  async ingest(cur, signatures) {
    const fresh = signatures.filter(s => !cur.seen.has(s)); for (const s of fresh) cur.seen.add(s);
    if (cur.seen.size > 5000) cur.seen = new Set([...cur.seen].slice(-2000));
    if (!fresh.length || this.current !== cur) return;
    let txs = await rpcBatch(fresh.map(txParams), { timeout: 6000, concurrency: 50 }).catch(() => []);
    // a signature seen at "processed" may not be readable yet: ask again, fast, for up to three seconds
    for (let attempt = 0; attempt < 4 && txs.some(t => !t) && this.current === cur; attempt++) {
      await new Promise(r => setTimeout(r, 300));
      const missing = fresh.map((s, i) => (txs[i] ? null : [s, i])).filter(Boolean);
      const again = await rpcBatch(missing.map(([s]) => txParams(s)), { timeout: 4000, concurrency: 50 }).catch(() => []);
      missing.forEach(([, i], k) => { if (again[k]) txs[i] = again[k]; });
    }
    for (let i = 0; i < txs.length; i++) { const ev = this.parse(txs[i], cur, fresh[i]); if (ev) this.handle(cur, ev); }
  }
  // one transaction: a trade (who, which way, how much SOL, paid in what), a transfer between
  // wallets, or tokens in and out of custody (core/scan/flows.js reads it)
  parse(tx, cur, signature) {
    const rec = cur.record, solUsd = this.solUsd(cur);
    const t = readTrade(tx, cur.mint, { solUsd, priceSol: priceSolOf({ market: rec.market, focus: rec.focusStats, solUsd }), isCustody: w => (this.copilot?.book?.who?.(w)?.tags || []).includes("vanish") });
    if (!t) return null;
    const supply = rec.chain?.supply || null;
    return { signature, at: (tx.blockTime ? tx.blockTime * 1000 : Date.now()), signer: t.signer, kind: t.kind, tokens: t.tokens, sol: t.sol, tip: t.tip, fee: t.fee, pct: supply && t.tokens ? Math.round((t.tokens / supply) * 10000) / 100 : null, to: t.kind === "move" ? t.to : null, from: t.kind === "receive" ? t.from : null, payer: t.payer !== t.signer ? t.payer : null, relayed: !!t.relayed, private: t.private || null, estimated: !!t.estimated, paidIn: t.paidIn || null, elsewhere: !!(t.relayed && t.kind === "sell") };
  }
  // the SOL price: the market pulse's, else the pair's own only when the pair is quoted in SOL
  solUsd(cur) { return solUsdOf(cur.record?.market, this.copilot?.pulse?.components?.solPrice); }
  handle(cur, ev) {
    const rec = cur.record, book = this.copilot.book, mint = cur.mint, symbol = rec.token.symbol || mint.slice(0, 6);
    this.worth(cur, ev);
    const who = book?.who?.(ev.signer) || null;
    const grade = who ? GRADES.find(g => who.tags.includes(g)) || null : null;
    ev.who = who ? { name: who.name || null, tags: who.tags, grade, say: who.say || null, twitter: who.twitter || null, source: who.source || null, mainOf: who.mainOf || null } : null;
    ev.dev = !!rec.token.creator && ev.signer === rec.token.creator;
    ev.early = !!rec.chain?.earlyBuyers?.[ev.signer];
    const d = rec.deep;
    ev.linked = !!((d?.clusters || []).some(c => c.funderBusy === false && c.wallets.includes(ev.signer)) || (d?.bundles || []).some(b => b.wallets.includes(ev.signer)) || book?.mainOf?.(ev.signer));
    ev.top = (d?.top || []).some(h => h.owner === ev.signer);
    // the share of supply this wallet holds now (what the deep read knew, plus what the tape saw).
    // A private trade (Vanish) is signed by a one-time wallet and its tokens sit in Vanish's
    // shared accounts: no person's bag grows or shrinks, so nobody is held "hostage" by it.
    const H = cur.holding, p = ev.pct || 0;
    if (!ev.private) {
      if (ev.kind === "buy" || ev.kind === "receive") H.set(ev.signer, (H.get(ev.signer) || 0) + p);
      else if (ev.kind === "sell" || ev.kind === "move") H.set(ev.signer, Math.max(0, (H.get(ev.signer) || 0) - p));
      if (ev.kind === "move" && ev.to) H.set(ev.to, (H.get(ev.to) || 0) + p);
    }
    ev.holdPct = ev.private ? 0 : Math.round((H.get(ev.signer) || 0) * 10) / 10;
    // side wallets: a transfer of tokens is proof (the side feeds the main); the main is remembered
    if (ev.kind === "move" && ev.to && p >= 0.05) {
      book?.link?.(ev.signer, ev.to, { how: "transfer", mint, pct: p });
      cur.fedBy.set(ev.to, (cur.fedBy.get(ev.to) || 0) + p); cur.sideFlowPct += p;
      const fs = (cur.feeders ||= new Map()); if (!fs.has(ev.to)) fs.set(ev.to, new Set()); fs.get(ev.to).add(ev.signer);
      ev.toWho = book?.who?.(ev.to) || null;
    }
    // buys right before a known wallet, each a clean slice: side wallets buying first (three tokens make it a fact)
    if (ev.kind === "buy" && !ev.private) {
      cur.recentBuys.push({ signer: ev.signer, at: ev.at, pct: p, known: !!who }); cur.recentBuys = cur.recentBuys.filter(b => ev.at - b.at < 90000);
      if (who?.name && !cur.cobuySaid.has(ev.signer)) {
        const before = cur.recentBuys.filter(b => b.signer !== ev.signer && !b.known && b.pct >= 0.3 && b.pct <= 3 && ev.at - b.at <= 90000);
        if (before.length >= 2) { cur.cobuySaid.add(ev.signer); for (const b of before) book?.link?.(b.signer, ev.signer, { how: "cobuy", mint, pct: b.pct }); ev.cobuy = before.map(b => ({ signer: b.signer, pct: b.pct })); }
      }
    }
    if (ev.holdPct >= SIZE.hostage && !ev.dev) cur.hostage = { wallet: ev.signer, name: who?.name || null, pct: ev.holdPct };
    // the main fed by its sides crosses the line too
    if (ev.kind === "move" && ev.to && (H.get(ev.to) || 0) >= SIZE.hostage && ev.to !== rec.token.creator) cur.hostage = { wallet: ev.to, name: ev.toWho?.name || null, pct: Math.round((H.get(ev.to) || 0) * 10) / 10, fed: true };
    // the numbers
    const s = cur.stats, m = cur.minute; s.txs++;
    // a wallet that sold and buys again: someone who left and came back says more than a new face
    if (ev.kind === "sell" && (ev.sol >= 0.1 || (ev.pct || 0) >= 0.05)) cur.sold.set(ev.signer, { at: ev.at, sol: ev.sol, pct: ev.pct || 0 });
    // the share each wallet sold since the last deep read: what the hand still holds is the read minus this
    if (cur.soldSinceAt !== (rec.deep?.at || 0)) { cur.soldSince = new Map(); cur.soldSinceAt = rec.deep?.at || 0; }
    if ((ev.kind === "sell" || ev.kind === "move") && !(cur.dropSeen?.get(ev.signer) > Date.now() - 20000)) cur.soldSince.set(ev.signer, (cur.soldSince.get(ev.signer) || 0) + (ev.pct || 0));
    if (ev.kind === "buy" && cur.sold.has(ev.signer) && ev.at - cur.sold.get(ev.signer).at > 20000) { ev.rebuy = cur.sold.get(ev.signer); cur.sold.delete(ev.signer); cur.rebuys.push({ signer: ev.signer, at: ev.at, sol: ev.sol, name: who?.name || null, early: ev.early }); cur.rebuys = cur.rebuys.slice(-50); }
    if (ev.kind === "buy") { m.buyTips = (m.buyTips || 0) + (ev.tip ? 1 : 0); if (!s.wallets.has(ev.signer)) m.newWallets = (m.newWallets || 0) + 1; if (who && /superalpha|alpha|smart|found|kol/.test(ev.who?.grade || "")) m.gradedBuys = (m.gradedBuys || 0) + 1; }
    if (ev.kind === "buy") { s.buys++; s.buySol += ev.sol; m.buys++; m.buySol += ev.sol; } else if (ev.kind === "sell") { s.sells++; s.sellSol += ev.sol; m.sells++; m.sellSol += ev.sol; }
    s.wallets.add(ev.signer); m.wallets.add(ev.signer); if (who) s.known++;
    cur.events.unshift(ev); cur.events = cur.events.slice(0, 40);
    // the one hand leaving: every sell by a linked wallet, a bundle wallet or the dev is counted,
    // and the playbook is re-read with it (a stop once it is more than one wallet)
    let reread = false;
    if (ev.kind === "sell" && ev.linked) { cur.linked.sellers.add(ev.signer); cur.linked.sol += ev.sol; cur.linked.pct += ev.pct || 0; cur.linkedAt = Date.now(); reread = true; }
    if (ev.kind === "sell" && ev.early && !ev.linked) { cur.earlyDump.wallets.add(ev.signer); cur.earlyDump.sol += ev.sol; cur.earlyDump.pct += ev.pct || 0; reread = ev.sol >= 0.5; }
    if (ev.kind === "sell" && ev.dev) { cur.devSold += ev.sol; reread = true; }
    if ((ev.kind === "buy" || ev.kind === "receive") && ev.holdPct >= SIZE.bearish) reread = true;
    if (ev.kind === "move" && ev.to) reread = true;
    if (reread) {
      const hand = this.handLeft(cur, cur.linked.sellers);
      rec.tapeAlert = { hand, sideFlowPct: Math.round((cur.sideFlowPct || 0) * 10) / 10, linkedSellers: cur.linked.sellers.size, linkedSol: cur.linked.sol, linkedPct: Math.round(cur.linked.pct * 10) / 10, earlyDumpers: cur.earlyDump.wallets.size, earlyDumpSol: cur.earlyDump.sol, devSold: cur.devSold, hostage: cur.hostage, sideFlowPct: Math.round(cur.sideFlowPct * 10) / 10, at: Date.now() };
      try { const f = this.copilot.focus?.current; rec.entry = readEntry(rec, { price: f?.hi ? { hi: f.hi, now: f.last?.priceUsd || null } : null }); this.copilot.emit("scanned", this.copilot.scanner.card(rec)); } catch { /* the next read */ }
    }
    // what this wallet did, remembered in Jimo's own judgment (exchanges excluded)
    // (the price, age and market cap at the moment of the trade: the focus read is the freshest)
    // (a one-time Vanish wallet trades once and is gone: judging it would fill the book with ghosts)
    if (!who?.tags?.includes("exchange") && !ev.private && (ev.kind === "buy" || ev.kind === "sell")) {
      const priceUsd = rec.focusStats?.priceUsd ?? rec.market?.priceUsd ?? null, born = rec.token?.createdAt || rec.jup?.createdAt || null;
      const ageMin = born ? Math.max(0, (ev.at - born) / 60000) : rec.entry?.ageMin ?? null;
      // a throw in the book must never cost the tape its lines, its rug read or its emit
      try {
        book?.observe?.(ev.signer, { mint, symbol, kind: ev.kind, sol: ev.sol, tokens: ev.tokens ?? null, early: ev.early, dev: ev.dev, linked: ev.linked, elsewhere: !!ev.elsewhere, at: ev.at, priceUsd, ageMin, mcap: rec.focusStats?.mcapUsd ?? rec.market?.mcapUsd ?? null, name: who?.name || null, tip: ev.tip ?? null, fee: ev.fee ?? null, pct: ev.pct || 0 });
        // every entry is graded 15 minutes later by the book (one price read per token, against the room)
        if (ev.kind === "buy" && priceUsd) book?.queueGrade?.(ev.signer, { mint, at: ev.at, priceUsd });
      } catch (error) { if (!cur.bookErrorSaid) { cur.bookErrorSaid = true; this.log("[tape] wallet book:", error.message); } }
    }
    // tokens moved between two wallets: the receiver's bag gets a cost (its worth in SOL right now),
    // the sender's leaves. A wallet fed by others that sells the bag only looks like a printer
    // (core/scan/discovery.js "fed by transfers"). Exchange custody on either side is not a feed.
    if ((ev.kind === "move" && ev.to) || (ev.kind === "receive" && ev.from)) {
      const giver = ev.kind === "move" ? ev.signer : ev.from, taker = ev.kind === "move" ? ev.to : ev.signer;
      try {
        const custody = w => (book?.who?.(w)?.tags || []).includes("exchange");
        if (giver !== taker && !custody(giver) && !custody(taker)) {
          const priceNative = priceSolOf({ market: rec.market, focus: rec.focusStats, solUsd: this.solUsd(cur) });
          const linked = !!(ev.linked || book?.mainOf?.(giver)?.main === taker || (d?.clusters || []).some(c => (c.wallets || []).includes(giver) && (c.wallets || []).includes(taker)));
          book?.observe?.(taker, { mint, symbol, kind: "receive", tokens: ev.tokens, from: giver, at: ev.at, priceNative, linked });
          book?.observe?.(giver, { mint, symbol, kind: "send", tokens: ev.tokens, to: taker, at: ev.at });
        }
      } catch (error) { if (!cur.bookErrorSaid) { cur.bookErrorSaid = true; this.log("[tape] wallet book:", error.message); } }
    }
    // the rug itself and its setup speak first, over every other line
    const urgent = this.rugNow(cur, ev) || this.rugSetup(cur, ev);
    if (!urgent) {
      const epi = this.episodeOf(cur, ev);
      if (epi) this.episodeHit(cur, ev, epi);
      else { const line = this.lineFor(cur, ev); if (line) this.say(cur, ev, line); }
    }
    this.assess(cur, ev);
    this.botLive(cur, ev);
    this.copilot.emit("tape", { mint, symbol, event: this.view(ev), stats: this.statsView(cur) });
  }
  // ---------------------------------------------------------------- episodes
  // One story per hand: the dev selling, a cluster / bundle selling, side wallets feeding a main.
  // The first tell is said the moment it lands. After that every sell / cut / transfer is added
  // up quietly, and Jimo speaks again only when it gets worse by a step: a bigger share of the
  // hand gone (25 / 50 / 75 / 95%), a bigger bite of the pool (2 / 5 / 10 / 20%), more wallets
  // out (3 / 6 / 10). At most one escalation every 20 s (the hand empty is said at once).
  // Three quiet minutes close the episode.
  episodeOf(cur, ev) {
    if (ev.kind === "sell" && ev.dev) return { key: "dev", kind: "dev", label: "the dev" };
    if (ev.kind === "move" && ev.to && ((ev.pct || 0) >= 0.05 || this.weight(cur, ev).some)) { const main = ev.toWho?.name || `${ev.to.slice(0, 4)}…`; return { key: `feed:${ev.to}`, kind: "feed", label: `side wallets feeding ${main}` }; }
    if (ev.kind === "sell" && (cur.fedBy?.get(ev.signer) || 0) >= 0.3) return { key: `feed:${ev.signer}`, kind: "feed", label: `side wallets feeding ${ev.who?.name || ev.signer.slice(0, 4) + "…"}` };
    if (ev.kind === "sell" && ev.linked) {
      const d = cur.record.deep, groups = d ? [...(d.clusters || []), ...(d.bundles || [])].filter(g => (g.wallets || []).includes(ev.signer)) : [];
      const key = groups.length ? `hand:${groups.map(g => g.id).sort().join(",")}` : "hand:linked";
      return { key, kind: "dump", label: this.handLabel(cur, ev.signer) || "the bundle" };
    }
    return null;
  }
  episodeHit(cur, ev, epi) {
    if (!epi) return;
    const now = Date.now(), eps = (cur.episodes ||= new Map());
    let ep = eps.get(epi.key);
    if (!ep || now - ep.lastAt > 180000) { if (ep) this.learnEpisode(cur, ep); ep = { ...epi, at: now, lastAt: now, saidAt: 0, step: 0, byWallet: new Map() }; eps.set(epi.key, ep); }
    ep.lastAt = now;
    // a wallet seen twice within 20 s (the account watch, then the trade itself) is one sell
    const w = ep.byWallet.get(ev.signer);
    if (w && now - w.at < 20000) { w.sol = Math.max(w.sol, ev.sol || 0); w.pct = Math.max(w.pct, ev.pct || 0); w.at = now; }
    else ep.byWallet.set(ev.signer, { sol: (w?.sol || 0) + (ev.sol || 0), pct: (w?.pct || 0) + (ev.pct || 0), at: now });
    const totals = [...ep.byWallet.values()].reduce((t, x) => ({ sol: t.sol + x.sol, pct: t.pct + x.pct }), { sol: 0, pct: 0 });
    const wallets = ep.byWallet.size;
    const pool = this.weight(cur, { sol: totals.sol, pct: totals.pct }).liqPct / 100;
    const hand = ep.kind === "dump" ? this.handLeft(cur, new Set(ep.byWallet.keys())) : null;
    const gone = hand?.atReadPct ? (hand.atReadPct - hand.leftPct) / hand.atReadPct : null;
    const step = Math.max(gone != null ? [0.25, 0.5, 0.75, 0.95].filter(x => gone >= x).length : 0, [0.02, 0.05, 0.1, 0.2].filter(x => pool >= x).length, ep.kind === "dev" ? 0 : [3, 6, 10].filter(x => wallets >= x).length);
    const sym = cur.record.token.symbol || "this";
    const amount = totals.sol >= 0.01 ? `${sol(totals.sol)} SOL` : `${totals.pct.toFixed(2)}% of supply`;
    const poolTxt = pool >= 0.01 ? ` (${(pool * 100).toFixed(1)}% of the pool)` : "";
    // the owner called this kind of episode noise (👎 on enough of them): the first word waits for
    // the first step up, except the dev selling, which always speaks
    const tag = `episode:${ep.kind}`;
    if (!ep.saidAt && ep.kind !== "dev" && step < 1 && alertQuiet(tag, cur.mint)) return;
    // a hand only "likely" one (core/scan/bundles.js) is a warning, a confirmed one an alert
    const groups = ep.kind === "dump" ? this.groupsOf(cur, new Set(ep.byWallet.keys())) : [];
    const sure = !groups.length || groups.some(g => g.confidence !== "likely");
    // The card: a title, three coloured numbers, at most one short line. Tones: r / y / g.
    const say = (head, stats, line = null) => {
      ep.saidAt = now; cur.lastSayAt = now; cur.saidWallet.set(ev.signer, now);
      // the wallets the card names, with their full address: the owner clicks one to copy it
      const shortOf = x => `${x.slice(0, 4)}…`, main = ep.kind === "feed" ? ep.key.slice(5) : null, ws = [];
      if (main) ws.push({ text: epi.label.match(/feeding (.+)$/)?.[1] || shortOf(main), address: main, role: "main" });
      if (ev.signer && ev.signer !== main) ws.push({ text: ev.who?.name || shortOf(ev.signer), address: ev.signer, role: ep.kind === "dev" ? "dev" : ep.kind === "feed" ? "side" : "seller" });
      const text = `📡 ${head}${stats.length ? ` · ${stats.map(x => `${x.k} ${x.v}`).join(" · ")}` : ""}${line ? `. ${line}` : ""}`;
      this.copilot.emit("say", { kind: sure ? "alert" : "warn", tag, text, card: { head, stats, line, badge: groups.length ? (sure ? "confirmed" : "likely") : null, why: groups[0]?.evidence?.why || null, signals: groups[0]?.evidence?.signals || null, wallets: ws }, mint: cur.mint, symbol: cur.record.token.symbol || null, sig: ev.signature || null, wallet: ev.signer || null, to: ev.to || null });
    };
    const poolStat = pool >= 0.01 ? [{ k: "pool", v: `${(pool * 100).toFixed(1)}%`, tone: toneOf(pool * 100, 5, 2) }] : [];
    const handStats = () => {
      const h = this.handLeft(cur, new Set(ep.byWallet.keys()));
      if (!h) return [{ k: "sold", v: amount, tone: "y" }, ...poolStat];
      return [
        { k: "sold", v: `${Math.max(0, h.atReadPct - h.leftPct).toFixed(2)}%`, tone: "y" },
        { k: "left", v: `${h.leftPct.toFixed(1)}%`, tone: toneOf(h.leftPct, 5, 2) },
        { k: "empty", v: `${h.emptied}/${h.wallets}`, tone: toneOf(h.wallets ? h.emptied / h.wallets : 0, 0.5, 0.2) },
      ];
    };
    // the head's verb grows with the step, so each step is new words (the said-ledger lets it through)
    const VERB = ["started selling", "keeps selling", "is selling harder", "is dumping", "is dumping hard"];
    const title = ep.kind === "dump" ? this.handTitle(cur, groups) || epi.label : epi.label;
    if (!ep.saidAt) {
      ep.step = step;
      if (ep.kind === "dev") return say(`Dev sold on $${sym}`, [{ k: "sold", v: amount, tone: "y" }, ...poolStat], "the first one I watch for");
      if (ep.kind === "feed") return say(cap(epi.label), [{ k: "moved", v: `${(ev.pct || totals.pct).toFixed(2)}%`, tone: "y" }, ...poolStat], "sides feed the main before it sells");
      return say(`${title} started selling`, handStats());
    }
    const final = gone != null && gone >= 0.95;
    if (step <= ep.step || (!final && now - ep.saidAt < 20000)) return;   // nothing new enough to say: it accumulates
    ep.step = step;
    const verb = VERB[Math.min(VERB.length - 1, step)];
    if (ep.kind === "dev") return say(`Dev ${verb === "started selling" ? "keeps selling" : verb} $${sym}`, [{ k: "sold", v: amount, tone: "y" }, ...poolStat], step >= 3 ? "I'd be out" : null);
    if (ep.kind === "feed") return say(`${cap(epi.label)}: ${wallets} wallet${wallets > 1 ? "s" : ""}`, [{ k: "moved", v: `${totals.pct.toFixed(2)}%`, tone: toneOf(totals.pct, 5, 2) }, ...poolStat], "the exit is being set up");
    if (final) return say(`${title} is out`, handStats(), "what is left is the real chart");
    return say(`${title} ${verb}`, handStats(), step >= 3 ? "I'd be out" : null);
  }
  // the hands (clusters, bundles) a set of wallets belongs to
  groupsOf(cur, wallets) {
    const d = cur.record.deep; if (!d) return [];
    return [...(d.clusters || []), ...(d.bundles || [])].filter(g => (g.wallets || []).some(w => wallets.has(w)));
  }
  // "Bundle #5 (9 wallets)" / "Cluster #2 (4 wallets)"
  handTitle(cur, groups) {
    const g = groups[0]; if (!g) return null;
    return `${g.funder ? "Cluster" : "Bundle"} #${g.id || "?"} (${g.wallets.length} wallets)`;
  }
  // Once a hand's sells are over, the lesson: did its wallets sell together (two or more within two
  // minutes) or one alone? Each signal that made the group is weighed by it (core/scan/bundles.js).
  learnEpisode(cur, ep) {
    if (!ep || ep.learned || ep.kind !== "dump") return;
    ep.learned = true;
    const times = [...ep.byWallet.values()].map(x => x.at).sort((a, b) => a - b);
    const together = times.some((t, i) => i > 0 && t - times[i - 1] <= 120000);
    for (const g of this.groupsOf(cur, new Set(ep.byWallet.keys()))) {
      learnGroup(g.evidence?.signals, together);
      this.log(`[bundles] ${this.handTitle(cur, [g])} on ${cur.record.token.symbol || cur.mint.slice(0, 6)}: ${together ? "sold together" : "one wallet alone"} (${g.confidence}: ${g.evidence?.why || "?"})`);
    }
  }
  // A sell whose SOL did not come back to the signer (a router paying another wallet, a bot that
  // forwards its proceeds): the tokens' worth at the current price is the size, marked with "~",
  // and the line says where the SOL went. A buy is never re-priced: what was paid is what was paid.
  // The price is in SOL: the pair's priceNative is in its quote token, which on a USDC or token
  // pair is not SOL (9.2M $SCAT × its price in its quote token was said as a 4,247 SOL sell).
  // A trade the transaction already sized (relayed, or paid in another token) is left as read.
  worth(cur, ev) {
    if (ev.kind !== "sell" || !(ev.tokens > 0) || ev.relayed || ev.estimated) return;
    const native = priceSolOf({ market: cur.record.market, focus: cur.record.focusStats, solUsd: this.solUsd(cur) });
    if (!native) return;
    const est = ev.tokens * native;
    if (est >= 0.05 && (ev.sol || 0) < est * 0.2) { ev.paidOut = ev.sol || 0; ev.sol = est; ev.elsewhere = true; }
  }
  // the line worth saying, if any; by weight: the dev, a graded wallet, a launch wallet, a linked wallet, size
  lineFor(cur, ev) {
    const line = this.lineCore(cur, ev);
    if (line && ev.elsewhere) line.text = line.text.replace(/\.?$/, ". The SOL went to another wallet.");
    return line;
  }
  lineCore(cur, ev) {
    // "~": a size from the tokens' worth (paid in another token, or the SOL left by another door)
    const name = ev.who?.name, amount = ev.estimated || (ev.elsewhere && !ev.relayed) ? `~${sol(ev.sol)}` : sol(ev.sol);
    if (ev.kind === "transfer" || ev.kind === "receive" || ev.kind === "custody") return null;
    // the Cupsey pattern: side wallets buy first, the public wallets buy in the open, the sides
    // feed the mains, the mains sell everything. The transfer is the tell; it is red every time.
    if (ev.kind === "move") {
      if ((ev.pct || 0) < 0.05 && !this.weight(cur, ev).some) return null;   // small in supply but big in value (a large cap): still a tell
      const main = ev.toWho?.name ? `${ev.toWho.name}${ev.toWho.grade ? ` (${ev.toWho.grade})` : ""}` : null;
      const fed = cur.fedBy.get(ev.to) || 0;
      if (main) return { text: `😬 I don't like this. Side wallet feeding ${main}: ${ev.pct}% moved${fed > (ev.pct || 0) + 0.01 ? `, ${fed.toFixed(1)}% pulled in so far` : ""}. Sides buy first, mains sell: the exit is being set up.`, alert: true, red: true };
      if (ev.dev) return { text: `👀 the dev just moved ${ev.pct}% of supply to another wallet. Why would he, if not to sell from there?`, alert: true, red: true };
      return { text: `👀 ${ev.pct}% of supply just moved into another wallet (side → main)${fed > (ev.pct || 0) + 0.01 ? `, ${fed.toFixed(1)}% consolidated there` : ""}. Watch that wallet.`, alert: true, red: (ev.pct || 0) >= 1 || fed >= 2 };
    }
    // a main selling after the sides fed it: the dump of the pattern
    if (ev.kind === "sell" && (cur.fedBy.get(ev.signer) || 0) >= 0.3) return { text: `${name || "a main wallet"} dumping ${amount} SOL after pulling ${(cur.fedBy.get(ev.signer) || 0).toFixed(1)}% from side wallets. That is the pattern, you were the exit.`, alert: true, red: true };
    // the size in one wallet: clean, bearish, or hostage
    if (ev.kind === "buy" && ev.holdPct >= SIZE.hostage && !ev.dev) return { text: `😰 ${name ? `${name} holds` : "one wallet holds"} ${ev.holdPct}% of supply now. Token hostage: one hand can nuke the chart alone.`, alert: true, red: true };
    if (ev.kind === "buy" && ev.holdPct >= SIZE.bearish && !ev.dev && !cur.sizeSaid.has(ev.signer)) { cur.sizeSaid.add(ev.signer); return { text: `${name ? `${name} is at` : "one wallet is at"} ${ev.holdPct}% of supply in a single wallet: bearish size, the room gets scared here.`, alert: true, red: false, size: true }; }
    if (ev.cobuy) return { text: `${ev.cobuy.length} wallets bought ${ev.cobuy.map(x => x.pct + "%").join(", ")} right before ${name}: side wallets buying first?`, alert: true, red: false,
      // the line opens a small card with every wallet of the pattern, each one copyable
      detail: { title: `Side wallets before ${name}`, wallets: [...ev.cobuy.map(x => ({ address: x.signer, pct: x.pct, role: "side" })), { address: ev.signer, pct: ev.pct || null, role: "main", label: name }] } };
    // the return of a seller: a graded wallet, a launch wallet, or several at once
    if (ev.rebuy && (name || ev.early || cur.rebuys.filter(r => ev.at - r.at < 300000).length >= 3)) {
      const back = cur.rebuys.filter(r => ev.at - r.at < 300000).length;
      if (name) return { text: `${name} is back in after selling ${sol(ev.rebuy.sol)} SOL: bought ${amount} SOL${back >= 3 ? ` · ${back} sellers came back in 5 min` : ""}.`, alert: false, size: true };
      if (ev.early) return { text: `launch wallet buying back ${amount} SOL after selling${back >= 3 ? ` · ${back} sellers came back in 5 min` : ""}.`, alert: false, size: true };
      if (!cur.rebuySaidAt || ev.at - cur.rebuySaidAt > 300000) { cur.rebuySaidAt = ev.at; return { text: `${back} wallets that sold are buying back (last 5 min): the sellers want in again.`, alert: false, size: true }; }
    }
    if (ev.kind === "buy" && name && ev.holdPct >= SIZE.clean && ev.holdPct <= 3 && !cur.sizeSaid.has(ev.signer)) cur.sizeSaid.add(ev.signer);
    if (ev.dev) return ev.kind === "sell" ? { text: `🚨 DEV SOLD ${amount} SOL${ev.pct ? ` (${ev.pct}% of supply)` : ""}${cur.devSold > ev.sol + 0.01 ? ` · ${sol(cur.devSold)} SOL in all` : ""}`, alert: true, red: true } : { text: `dev bought ${amount} SOL${ev.pct ? ` (${ev.pct}%)` : ""}`, alert: false };
    if (ev.who?.tags?.includes("exchange")) return null;
    if (ev.who && (name || ev.who.grade)) {
      const g = ev.who.grade;
      if (ev.kind === "buy" && ev.who.say) return { text: ev.who.say.replace(/\{sol\}/g, amount).replace(/\{name\}/g, name || "he"), alert: g === "farmer" || g === "rugger" };
      if (g === "normal" && ev.sol < 1) return null;
      if ((g === "washed" || g === "washtrader") && !this.weight(cur, ev).some) return null;   // a fake PnL is news only when its trade weighs on this token
      const t = (GRADE_LINES[g] || GRADE_LINES.tracked)[ev.kind];
      const size = ev.kind === "buy" && ev.holdPct >= SIZE.clean && ev.holdPct <= 3 ? ` ${ev.holdPct}% of supply, clean size.` : ev.kind === "buy" && ev.holdPct > 0 ? ` (${ev.holdPct}% of supply)` : "";
      const main = ev.who.mainOf?.name || (ev.who.mainOf?.main ? ev.who.mainOf.main.slice(0, 4) + "…" : "a main");
      return { text: t.replace(/\{name\}/g, name || `${ev.signer.slice(0, 4)}…`).replace(/\{sol\}/g, amount).replace(/\{main\}/g, main) + size, alert: ev.kind === "sell" ? ["superalpha", "alpha", "smart", "found", "whale", "insider", "cabal", "bundler", "sidewallet"].includes(g) : g === "farmer" || g === "rugger" || g === "superalpha" };
    }
    // the one hand selling: red, every time, and louder as it goes on
    if (ev.linked && ev.kind === "sell") {
      const L = cur.linked, n = L.sellers.size, level = n >= 6 || L.pct >= 3 ? 3 : n >= 3 || L.pct >= 1 || L.sol >= 10 ? 2 : 1;
      const first = level > L.level; L.level = Math.max(L.level, level);
      if (level === 3 && first) return { text: `🚨🚨 THE CLUSTER IS DUMPING: ${n} linked wallets sold ${sol(L.sol)} SOL (${L.pct.toFixed(1)}% of supply) since you opened${this.handClause(cur)}. One hand leaving. I'm out of this one.`, red: true, alert: true };
      if (level === 2 && first) return { text: `🚨 bundle selling: ${n} linked wallets sold ${sol(L.sol)} SOL${L.pct ? ` (${L.pct.toFixed(1)}% of supply)` : ""}${this.handClause(cur)}. Not one wallet, the hand. I'd have a finger on sell.`, red: true, alert: true };
      return { text: `🚨 ${this.handLabel(cur, ev.signer) || "a bundle wallet (one hand)"} sold ${amount} SOL${ev.pct ? ` (${ev.pct}%)` : ""}${n > 1 ? ` · ${n} linked sellers so far` : ""}${this.handClause(cur)}. First crack.`, red: true, alert: true };
    }
    if (ev.early && ev.kind === "sell" && (ev.sol >= 0.5 || (ev.pct || 0) >= 0.3)) { const E = cur.earlyDump; return { text: `launch wallet dumped ${amount} SOL${ev.pct ? ` (${ev.pct}%)` : ""}${E.wallets.size >= 3 ? ` · ${E.wallets.size} launch wallets out, ${sol(E.sol)} SOL` : ""}`, alert: ev.sol >= 2 || (ev.pct || 0) >= 1 || E.wallets.size >= 3, red: E.wallets.size >= 3 && E.sol >= 5 }; }
    // an unknown hand (not the dev, not graded, not linked, not a launch wallet) is news only by
    // its weight on THIS token: the share of supply (= share of the market cap) or the bite out
    // of the pool. 7 SOL on a $4M token moves nothing and is not said; 7 SOL on a $60k token is.
    const w = this.weight(cur, ev);
    // a private trade (Vanish): the size is real, the wallet is a one-time mask; said only when it weighs
    if (ev.private) {
      if (ev.kind === "buy" && ev.sol >= 5 && w.some) return { text: `big private buy: ${amount} SOL through Vanish, wallet hidden${w.why ? ` (${w.why})` : ""}`, alert: false };
      if (ev.kind === "sell" && w.big) return { text: `big private sell: ${amount} SOL through Vanish, wallet hidden (${w.why})`, alert: true };
      return null;
    }
    if (ev.top && ev.kind === "sell" && ev.sol >= 1) return { text: `top holder sold ${amount} SOL${ev.pct ? ` (${ev.pct}%)` : ""}`, alert: w.big };
    if (ev.kind === "buy" && ev.sol >= 5 && w.some) return { text: `big buy: ${amount} SOL from a fresh face${w.why ? ` (${w.why})` : ""}${ev.tip ? ", tipped to get in" : ""}`, alert: false };
    if (ev.kind === "sell" && w.big) return { text: `big sell: ${amount} SOL (${w.why})`, alert: true };
    if (ev.kind === "sell" && ev.sol >= 2 && w.some) return { text: `sell: ${amount} SOL (${w.why})`, alert: false };
    return null;
  }
  // The hand behind the sellers: every cluster or bundle (deep read) one of them belongs to, what
  // those wallets held at the read, minus what the tape saw them sell since. Null without a read.
  handLeft(cur, sellers) {
    const d = cur.record.deep; if (!d || !sellers?.size) return null;
    const groups = [...(d.clusters || []), ...(d.bundles || [])].filter(g => (g.wallets || []).some(w => sellers.has(w)));
    if (!groups.length) return null;
    const wallets = new Set(groups.flatMap(g => g.wallets));
    const atRead = groups.reduce((s, g) => s + (g.pct || 0), 0);
    const since = cur.soldSinceAt === (d.at || 0) ? cur.soldSince : new Map();
    let sold = 0, soldWallets = 0, emptied = 0;
    for (const w of wallets) { const s = since?.get(w) || 0; if (s > 0) { sold += s; soldWallets++; if (d.pctOf?.[w] && s >= d.pctOf[w] * 0.9) emptied++; } }
    const left = Math.max(0, atRead - sold);
    return { ids: groups.map(g => g.id).filter(Boolean), leftPct: Math.round(left * 10) / 10, atReadPct: Math.round(atRead * 10) / 10, wallets: wallets.size, soldWallets, emptied, readAgoS: Math.round((Date.now() - (d.at || Date.now())) / 1000) };
  }
  // the hand a wallet belongs to, named: "cluster #2 (fund 7Gci…)" or "bundle #3"
  handLabel(cur, wallet) {
    const d = cur.record.deep; if (!d) return null;
    const c = (d.clusters || []).find(g => (g.wallets || []).includes(wallet));
    if (c) return `cluster #${c.id || "?"} (${c.funderIsDev ? "the dev's" : "fund " + String(c.funder).slice(0, 4) + "…"}, ${c.wallets.length} wallets)`;
    const b = (d.bundles || []).find(g => (g.wallets || []).includes(wallet));
    if (b) return `bundle #${b.id || "?"} (${b.wallets.length} wallets: ${b.evidence?.why || "born together"})`;
    return null;
  }
  // The watch on the hand: the token accounts of every cluster / bundle member, subscribed at
  // "processed" on the same socket. A balance that drops is a sell or a transfer the instant a
  // leader saw it, seconds before the transaction can be read: that is when the alert goes out.
  // The transaction, read afterwards, does the accounting; the watch only speaks first.
  watchHand(record) {
    const cur = this.current; if (!cur || cur.mint !== record.token.mint || !this.ws || this.ws.readyState !== 1 || !cur.watch) return;
    const d = record.deep; if (!d?.accountOf) return;
    const fresh = [];
    for (const [owner, account] of Object.entries(d.accountOf)) { if (cur.watch.accounts.size + fresh.length >= 48) break; if (cur.watch.accounts.has(account)) continue; cur.watch.accounts.add(account); fresh.push({ owner, account }); }
    if (!fresh.length) return;
    // the balances now, in one read, so the first drop is measured against something
    rpc("getMultipleAccounts", [fresh.map(f => f.account), { encoding: "base64", dataSlice: { offset: 64, length: 8 }, commitment: "processed" }], { timeout: 4000 }).then(r => {
      const vals = r?.value || [];
      fresh.forEach((f, i) => { try { f.amount = Buffer.from(vals[i]?.data?.[0] || "", "base64").readBigUInt64LE(0); } catch { f.amount = null; } });
      if (!this.ws || this.ws.readyState !== 1 || this.current !== cur) return;
      for (const f of fresh) { const id = 1000 + (cur.watch.nextReq = (cur.watch.nextReq || 0) + 1); cur.watch.byReq.set(id, f); this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "accountSubscribe", params: [f.account, { encoding: "base64", commitment: "processed" }] })); }
      this.log(`[tape] watching the hand on ${record.token.symbol || cur.mint.slice(0, 6)}: ${fresh.length} wallet${fresh.length > 1 ? "s" : ""} of ${(d.clusters || []).length} cluster${(d.clusters || []).length === 1 ? "" : "s"} / ${(d.bundles || []).length} bundle${(d.bundles || []).length === 1 ? "" : "s"}`);
    }).catch(e => this.log("[tape] hand watch failed:", e.message || e));
  }
  onAccount(cur, sub, value) {
    const meta = cur.watch?.bySub.get(sub); if (!meta || !value) return;
    let amount; try { amount = Buffer.from(value.data?.[0] || "", "base64").readBigUInt64LE(64); } catch { return; }
    const before = meta.amount; meta.amount = amount;
    if (before == null || amount >= before) return;
    const rec = cur.record, decimals = rec.chain?.decimals ?? 6, supply = rec.chain?.supply || null;
    const dropped = Number(before - amount) / 10 ** decimals;
    const pct = supply ? Math.round((dropped / supply) * 100 * 1000) / 1000 : null;   // percent of supply
    const w = this.weight(cur, { pct: pct || 0, sol: 0 });
    if (!(pct >= 0.01 || w.some)) return;   // dust: not worth a word
    const now = Date.now();
    (cur.dropSeen ||= new Map()).set(meta.owner, now);
    if (cur.soldSinceAt !== (rec.deep?.at || 0)) { cur.soldSince = new Map(); cur.soldSinceAt = rec.deep?.at || 0; }
    cur.soldSince.set(meta.owner, (cur.soldSince.get(meta.owner) || 0) + (pct || 0));
    cur.linked.sellers.add(meta.owner);
    // the same episode as the trades: the first cut of the hand is said at once, the rest accumulates
    this.episodeHit(cur, { signer: meta.owner, kind: "sell", sol: 0, pct: pct || 0, at: now, watch: true }, this.episodeOf(cur, { signer: meta.owner, kind: "sell", linked: true }));
  }
  // one short clause for the alert lines
  handClause(cur) {
    const h = this.handLeft(cur, cur.linked.sellers); if (!h) return "";
    const who = h.ids.length ? ` [${h.ids.map(i => "#" + i).join(" ")}]` : "";
    if (h.leftPct <= 0.1) return ` · the hand${who} looks empty now (${h.soldWallets} of ${h.wallets} wallets sold)`;
    return ` · the hand${who} still holds ~${h.leftPct}% of supply (${h.soldWallets} of ${h.wallets} wallets sold)`;
  }
  // how much a trade weighs on the token: % of supply (the market cap) and % of the pool.
  // big = 1% of supply or 5% of the pool (an alert); some = 0.3% of supply or 2% of the pool (a line)
  weight(cur, ev) {
    const pct = ev.pct || 0, m = cur.record?.market || {}, liqUsd = m.liquidityUsd || 0, solUsd = this.solUsd(cur);
    // a trade is worth its SOL; a transfer is worth the share of supply it moves (at market cap)
    const usd = ev.sol ? ev.sol * solUsd : pct && m.mcapUsd ? (pct / 100) * m.mcapUsd : 0;
    const liqPct = liqUsd && usd ? (usd / liqUsd) * 100 : 0;
    const big = pct >= 1 || liqPct >= 5, some = big || pct >= 0.3 || liqPct >= 2;
    const why = pct >= 0.3 ? `${pct}% of supply` : liqPct >= 2 ? `${liqPct.toFixed(1)}% of the pool` : "";
    return { pct, liqPct, big, some, why };
  }
  // the feeling of being rugged, 0-100, from what the tape and the page say: the one hand
  // selling, the dev selling, the launch wallets out, the liquidity leaving, the price falling
  // with sellers in charge. Past 50 Jimo panics and screams; past 75 it is the rug itself.
  rugScore(cur) {
    const L = cur.linked, E = cur.earlyDump, st = cur.record.focusStats || {}, lm = cur.lastMinute || null;
    let s = Math.min(45, L.pct * 12 + L.sellers.size * 5);
    if (cur.devSold >= 0.5) s += cur.devSold >= 5 ? 35 : 20;
    s += Math.min(20, E.pct * 6 + E.wallets.size * 3);
    if ((st.liqDropPct || 0) >= 30) s += 30; else if ((st.liqDropPct || 0) >= 15) s += 12;
    if ((st.chg5m ?? 0) <= -25) s += 20; else if ((st.chg5m ?? 0) <= -12) s += 8;
    if (lm && lm.sells >= lm.buys * 2 && lm.net <= -5) s += 10;
    if (cur.record.tapeAlert?.hostage) s += 5;
    return Math.round(Math.max(0, Math.min(100, s)));
  }
  assess(cur, ev) {
    if (!(ev.kind === "sell" || ev.kind === "move")) return;
    const score = this.rugScore(cur); cur.panic.score = score;
    const level = score >= 75 ? 3 : score >= 50 ? 2 : score >= 30 ? 1 : 0;
    const now = Date.now();
    // the feeling only adds a voice when it climbs a level, and never right on top of an
    // episode alert that already said what is happening (level 3, the rug itself, always speaks)
    const episodeSaid = [...(cur.episodes?.values() || [])].some(e => now - (e.saidAt || 0) < 45000);
    if (level > cur.panic.level && (level >= 3 || !episodeSaid) && !(level === 1 && cur.episodes?.size)) {
      cur.panic.level = level; cur.panic.at = now;
      const sym = cur.record.token.symbol || "this";
      const text = level === 3 ? pickOne([`RUG. THEY ARE RUGGING US ON $${sym}. GET OUT NOW.`, `OH NO OH NO. $${sym} IS BEING RUGGED. SELL, DON'T READ.`, `IT'S A RUG. $${sym}: the hand is gone, the dev is gone, run.`])
        : level === 2 ? pickOne([`OH NO! THEY ARE RUGGING US! $${sym} bundle dumping, ${cur.linked.sellers.size} linked wallets out.`, `NOT GOOD. $${sym}: the one hand is leaving (${sol(cur.linked.sol)} SOL sold). I'd be at the door.`, `THIS IS HOW A RUG STARTS. $${sym} linked wallets selling, ${sol(cur.linked.sol + cur.devSold)} SOL out. Hand on the sell button.`])
        : pickOne([`I don't like this on $${sym}: linked wallets selling. Watch your exit.`, `Nervous. $${sym} bundle wallets are moving. Not a rug yet, but I'm counting.`]);
      this.copilot.emit("say", { kind: level >= 2 ? "panic" : "warn", tag: `panic:${level}`, text, mint: cur.mint, symbol: sym, level, score });
      this.copilot.emit("panic", { mint: cur.mint, symbol: sym, level, score });
      this.log(`[tape] rug feeling ${score} (level ${level}) on ${sym}`);
    } else if (level < cur.panic.level && level === 0 && now - cur.panic.at > 300000) { cur.panic.level = 0; }
  }
  // ---------------------------------------------------------------- the rug
  // An urgent card: kind "rug" outranks every bubble (it preempts what is showing) and raises a
  // system notification; one per kind of urgency per token per two minutes.
  urgent(cur, ev, key, card, { kind = "rug", tag }) {
    const now = Date.now(), said = (cur.urgentAt ||= {});
    if (now - (said[key] || 0) < 120000) return false;
    said[key] = now; cur.lastSayAt = now;
    const text = `🚨 ${card.head} · ${card.stats.map(x => `${x.k} ${x.v}`).join(" · ")}${card.line ? `. ${card.line}` : ""}`;
    this.copilot.emit("say", { kind, tag, text, card, mint: cur.mint, symbol: cur.record.token.symbol || null, sig: ev?.signature || null, wallet: ev?.signer || null, urgent: true });
    this.log(`[tape] ${tag} on ${cur.record.token.symbol || cur.mint.slice(0, 6)}: ${card.head}`);
    return true;
  }
  // RUG NOW: a sell that eats the pool. Its bite comes from the trade event itself (the pool's SOL
  // around the trade), so it is known at "processed", with the candle. One sell taking a quarter of
  // the pool, or the sells of 15 seconds taking 40% of it, is the rug, whoever sends it.
  rugNow(cur, ev) {
    if (ev.kind !== "sell") return false;
    // a curve with under 2 SOL in it is too thin to rug anyone: its first sells would all look huge
    if (ev.poolSol != null && ev.poolSol < MIN_RUG_POOL_SOL) return false;
    const now = Date.now();
    let bite = ev.bite ?? (this.weight(cur, ev).liqPct / 100 || 0);
    // one sell cannot take more than the whole pool: a bite over 100% is a wrong number (a price in
    // the wrong unit, a stale pool), never a rug. It is logged and kept out of the 15 s sum.
    if (bite > 1.02) { this.log(`[tape] impossible bite ${Math.round(bite * 100)}% of the pool on ${cur.record.token.symbol || cur.mint.slice(0, 6)} (${sol(ev.sol || 0)} SOL by ${ev.signer.slice(0, 6)}): ignored`); return false; }
    bite = Math.min(1, bite);
    cur.bites = (cur.bites || []).filter(b => now - b.at < 15000); cur.bites.push({ at: now, bite, wallet: ev.signer, sol: ev.sol || 0 });
    const burst = cur.bites.reduce((s, b) => s + b.bite, 0);
    if (!(bite >= 0.25 || burst >= 0.4)) return false;
    const sym = cur.record.token.symbol || "this", fed = cur.fedBy?.get(ev.signer) || 0, sellers = new Set(cur.bites.map(b => b.wallet));
    const who = ev.dev ? "the dev" : ev.private ? "a hidden Vanish wallet" : fed >= 0.3 ? "the wallet the sides fed" : cur.rugSetupMain === ev.signer ? "the consolidated wallet" : sellers.size > 1 ? `${sellers.size} wallets` : `${ev.signer.slice(0, 4)}…`;
    const took = Math.round(Math.min(1, Math.max(bite, burst)) * 100), soldSol = cur.bites.reduce((s, b) => s + b.sol, 0);
    const fired = this.urgent(cur, ev, "now", {
      head: `RUG on $${sym}: ${who} dumped ${took}% of the pool`,
      stats: [{ k: "pool", v: `-${took}%`, tone: "r" }, { k: "sold", v: `${sol(soldSol)} SOL`, tone: "r" }, ...(sellers.size > 1 ? [{ k: "sellers", v: String(sellers.size), tone: "r" }] : [])],
      line: "get out now", wallets: [{ text: ev.dev ? "the dev" : `${ev.signer.slice(0, 4)}…`, address: ev.signer, role: ev.dev ? "dev" : "dumper" }],
    }, { tag: "rug:now" });
    if (fired) { cur.panic.level = 3; cur.panic.at = now; this.copilot.emit("panic", { mint: cur.mint, symbol: sym, level: 3, score: 100 }); this.registerRug(cur, ev, Math.max(bite, burst)); }
    return fired;
  }
  // RUG SETUP: supply gathered into one wallet before the dump (the bots launch, buy with many
  // wallets, send it all to one, sell it there). Two wallets or more feeding one, or one wallet
  // fed to a hostage share, is said before the sell: the moment to leave.
  rugSetup(cur, ev) {
    if (ev.kind !== "move" || !ev.to || ev.to === cur.record.token.creator) return false;
    const fed = cur.fedBy?.get(ev.to) || 0, feeders = cur.feeders?.get(ev.to)?.size || 0, holds = cur.holding?.get(ev.to) || 0;
    if (!((feeders >= 2 && fed >= 1) || holds >= SIZE.hostage)) return false;
    cur.rugSetupMain = ev.to;
    const sym = cur.record.token.symbol || "this", name = ev.toWho?.name || `${ev.to.slice(0, 4)}…`;
    const fired = this.urgent(cur, ev, `setup:${ev.to}`, {
      head: `RUG SETUP on $${sym}: ${feeders} wallet${feeders > 1 ? "s" : ""} fed ${name}`,
      stats: [{ k: "fed", v: `${fed.toFixed(1)}%`, tone: fed >= 5 ? "r" : "y" }, { k: "holds", v: `${holds.toFixed(1)}%`, tone: holds >= 5 ? "r" : holds >= 2 ? "y" : "g" }],
      line: "bots gather the supply before the dump: be out first",
      wallets: [{ text: name, address: ev.to, role: "main" }, { text: `${ev.signer.slice(0, 4)}…`, address: ev.signer, role: "side" }],
    }, { kind: "rug", tag: "rug:setup" });
    if (fired) cur.panic.level = Math.max(cur.panic.level, 2);
    return fired;
  }
  // the rug is remembered: its dev, the dumper and the feeders are ruggers from now on
  registerRug(cur, ev, bite) {
    const dev = cur.record.token.creator || null, main = cur.rugSetupMain && cur.rugSetupMain === ev.signer ? ev.signer : null;
    const feeders = [...(cur.feeders?.get(ev.signer) || [])];
    const sym = cur.record.token.symbol || cur.mint.slice(0, 6);
    const rug = { at: Date.now(), dev, mint: cur.mint, symbol: sym, dumper: ev.private ? null : ev.signer, main, feeders, bite: Math.round(bite * 100) / 100 };
    if (!recordRug(rug)) return;
    try { this.copilot.memory?.remember(rugMemory(rug)); } catch { /* the memory is a bonus */ }
    const book = this.copilot.book, note = `rugged $${sym} ${new Date().toISOString().slice(0, 10)}`;
    // a one-time Vanish wallet is nobody's: it is never tagged
    for (const w of new Set([dev, ev.private ? null : ev.signer, ...feeders].filter(Boolean))) {
      const had = book?.who?.(w);
      if (had && /owner|tracker|import|preset/.test(had.source || "")) continue;   // the owner's word on a wallet stands
      book?.label?.(w, { tags: [...new Set([...(had?.tags || []).filter(t => t !== "tracked"), "rugger"])], note, source: "jimo" });
    }
    this.log(`[ruggers] $${sym}: dev ${dev ? dev.slice(0, 6) : "?"}, dumper ${ev.signer.slice(0, 6)}, ${feeders.length} feeder(s) tagged rugger`);
  }
  // a token by a wallet that rugged before: said the moment its page opens
  ruggerCheck(cur) {
    const dev = cur.record.token.creator; if (!dev) return;
    const past = rugsBy(dev).filter(r => r.mint !== cur.mint);
    if (!past.length) return;
    const last = past[0], hours = Math.max(1, Math.round((Date.now() - last.at) / 3600000));
    this.urgent(cur, null, "rugger", {
      head: `KNOWN RUGGER dev on $${cur.record.token.symbol || "this"}`,
      stats: [{ k: "rugs", v: String(past.length), tone: "r" }, { k: "last", v: `$${last.symbol} ${hours}h ago`, tone: "r" }],
      line: "same hands, same exit: skip or size tiny", wallets: [{ text: "the dev", address: dev, role: "dev" }],
    }, { kind: "alert", tag: "rug:known" });
  }
  // BOT TOKEN at the open: a launch whose transactions mostly paid no priority fee and no tip (bots
  // on their own node), among the cheapest tenth of the launches Jimo has seen, bundled or not
  botCheck(cur) {
    const c = cur.record.chain, f = c?.fees; if (!f || f.payingPct == null || !c.reachedCreation) return;
    const cut = lowFeeCut(); if (f.payingPct > cut) return;
    const bundled = c.bundlePct != null && c.bundlePct >= 30;
    this.urgent(cur, null, "bot", {
      head: `BOT TOKEN: $${cur.record.token.symbol || "this"} launched by no-fee bots`,
      stats: [{ k: "no-fee", v: `${100 - f.payingPct}%`, tone: "r" }, ...(c.bundlePct != null ? [{ k: "bundled", v: `${Math.round(c.bundlePct)}%`, tone: bundled ? "r" : "y" }] : [])],
      line: bundled ? "own-node bots + a bundled launch: the usual rug setup" : "own-node bots: wash volume, a fast rug",
    }, { kind: "alert", tag: "bot:launch" });
  }
  // BOT TOKEN live: most of the trades read now pay only the base fee (fees known on read transactions)
  botLive(cur, ev) {
    if (ev.fast || (ev.kind !== "buy" && ev.kind !== "sell") || ev.fee == null) return;
    const s = (cur.feeLive ||= { n: 0, bare: 0 }); s.n++; if (!ev.tip && ev.fee <= 10000) s.bare++;
    if (s.n < 25 || s.bare / s.n < 0.85) return;
    const bare = Math.round((s.bare / s.n) * 100);
    this.urgent(cur, ev, "botlive", {
      head: `BOT VOLUME on $${cur.record.token.symbol || "this"}: the trades pay no fees`,
      stats: [{ k: "no-fee", v: `${bare}%`, tone: "r" }, { k: "trades", v: String(s.n), tone: "y" }],
      line: "this volume is bots on their own node, not traders",
    }, { kind: "alert", tag: "bot:live" });
  }
  // one line per wallet per five minutes; the tape itself speaks at most every 15 s unless it is an alert
  say(cur, ev, line) {
    const now = Date.now();
    const lastWallet = cur.saidWallet.get(ev.signer) || 0;
    if (!ev.dev && !line.red && !line.size && now - lastWallet < 300000) return;   // a size line is said once per wallet anyway
    if (!line.alert && now - cur.lastSayAt < 15000) return;
    if (line.red && !ev.dev && now - lastWallet < 60000 && !/🚨🚨|the hand/.test(line.text)) return;   // the same linked wallet, one red line a minute
    const tag = `tape:${ev.kind}${line.red ? ":red" : line.alert ? ":alert" : ""}`;
    if (!line.red && alertQuiet(tag, cur.mint)) return;   // the owner called this kind of line noise (or, in a lesson, noise on this token); red lines always speak
    cur.saidWallet.set(ev.signer, now); cur.lastSayAt = now;
    this.copilot.emit("say", { kind: line.red ? "alert" : line.alert ? "warn" : "tape", tag, detail: line.detail || null, text: `📡 ${line.text}`, mint: cur.mint, symbol: cur.record.token.symbol || null, sig: ev.signature || null, wallet: ev.signer || null, to: ev.to || null });
  }
  // the minute's rhythm: said only when it says something (sellers taking over, or a rush in)
  // the FOMO of the minute, 0-100: buys over sells, new wallets against the session's pace, tips
  // paid to get in, sellers coming back, buys growing in size, graded wallets buying
  fomoOf(cur, m) {
    const s = cur.stats, mins = Math.max(1, cur.minutes);
    const buyRatio = m.buys + m.sells >= 4 ? m.buys / (m.buys + m.sells) : 0.5;
    const avgNew = s.wallets.size / mins;
    const newTerm = Math.min(1, (m.newWallets || 0) / Math.max(5, avgNew * 1.5));
    const tipTerm = m.buys ? (m.buyTips || 0) / m.buys : 0;
    const rebuys5 = cur.rebuys.filter(r => Date.now() - r.at < 300000).length;
    const rebuyTerm = Math.min(1, rebuys5 / 3);
    const avgBuy = s.buys ? s.buySol / s.buys : 0, minuteAvg = m.buys ? m.buySol / m.buys : 0;
    const sizeTerm = avgBuy ? Math.min(1, minuteAvg / (avgBuy * 1.5)) : 0;
    const gradedTerm = Math.min(1, (m.gradedBuys || 0) / 2);
    const score = m.buys + m.sells < 3 ? Math.max(0, (cur.fomo ?? 0) - 15) : 25 * buyRatio + 20 * newTerm + 15 * tipTerm + 15 * rebuyTerm + 10 * sizeTerm + 15 * gradedTerm;
    return { score: Math.round(Math.max(0, Math.min(100, score))), newWallets: m.newWallets || 0, rebuys5, tipPct: Math.round(tipTerm * 100), gradedBuys: m.gradedBuys || 0 };
  }
  minute() {
    const cur = this.current; if (!cur) return;
    const m = cur.minute, net = m.buySol - m.sellSol, n = m.buys + m.sells;
    cur.minutes++;
    const fomo = this.fomoOf(cur, m); cur.fomo = fomo.score; cur.fomoDetail = fomo;
    cur.record.tapeLive = { fomo: fomo.score, rug: this.rugScore(cur), net: Math.round(net * 10) / 10, buys: m.buys, sells: m.sells, at: Date.now() };   // the brain senses the tape
    cur.lastMinute = { buys: m.buys, sells: m.sells, net: Math.round(net * 10) / 10, wallets: m.wallets.size, newWallets: fomo.newWallets };
    this.assess(cur, { kind: "sell" });
    cur.minute = { buys: 0, sells: 0, buySol: 0, sellSol: 0, wallets: new Set() };
    const now = Date.now();
    if (fomo.score >= 70 && !cur.fomoHot && now - cur.fomoSaidAt > 300000) { cur.fomoHot = true; cur.fomoSaidAt = now; this.copilot.emit("say", { kind: "hype", tag: "tape:fomo", text: `🔥 FOMO building on $${cur.record.token.symbol}: ${fomo.newWallets} new wallets this minute, ${fomo.rebuys5} sellers back in, ${fomo.tipPct}% tipping to get in${fomo.gradedBuys ? `, ${fomo.gradedBuys} graded wallets buying` : ""}. Chasing here is paying the top.`, mint: cur.mint }); }
    else if (fomo.score < 30 && cur.fomoHot && now - cur.fomoSaidAt > 120000) { cur.fomoHot = false; cur.fomoSaidAt = now; this.copilot.emit("say", { kind: "tape", tag: "tape:fomo-cool", text: `FOMO cooling on $${cur.record.token.symbol}: ${m.buys} buys / ${m.sells} sells, ${fomo.newWallets} new wallets this minute.`, mint: cur.mint }); }
    this.copilot.emit("tape", { mint: cur.mint, symbol: cur.record.token.symbol, stats: this.statsView(cur) });
    if (n < 6) return;
    const busy = [...(cur.episodes?.values() || [])].some(e => Date.now() - (e.lastAt || 0) < 120000);
    if (m.sells >= m.buys * 2 && net <= -3 && !busy && !alertQuiet("tape:sellers-lead", cur.mint)) this.copilot.emit("say", { kind: "warn", tag: "tape:sellers-lead", text: `📡 sellers lead the tape: ${m.buys} buys / ${m.sells} sells, ${sol(net)} SOL in 60 s`, mint: cur.mint });
    else if (m.buys >= m.sells * 3 && net >= 10 && !alertQuiet("tape:rush-in", cur.mint)) this.copilot.emit("say", { kind: "tape", tag: "tape:rush-in", text: `📡 rush in: ${m.buys} buys / ${m.sells} sells, +${sol(net)} SOL in 60 s from ${m.wallets.size} wallets`, mint: cur.mint });
  }
  view(ev) { return { at: ev.at, signer: ev.signer, kind: ev.kind, sol: Math.round(ev.sol * 100) / 100, pct: ev.pct, holdPct: ev.holdPct, tip: ev.tip, who: ev.who ? { name: ev.who.name, grade: ev.who.grade, tags: ev.who.tags.slice(0, 3) } : null, dev: ev.dev, early: ev.early, linked: ev.linked, top: ev.top, to: ev.to || null, private: ev.private || null, relayed: ev.relayed || false, estimated: ev.estimated || false, paidIn: ev.paidIn || null }; }
  statsView(cur) {
    const s = cur.stats;
    return { since: cur.since, txs: s.txs, buys: s.buys, sells: s.sells, buySol: Math.round(s.buySol * 10) / 10, sellSol: Math.round(s.sellSol * 10) / 10, wallets: s.wallets.size, known: s.known, lastMinute: cur.lastMinute || null, live: cur.wsAlive && Date.now() - cur.lastWsAt < 45000 ? "socket" : "poll", linkedSold: { wallets: cur.linked.sellers.size, sol: Math.round(cur.linked.sol * 10) / 10, pct: Math.round(cur.linked.pct * 10) / 10 }, earlyDump: { wallets: cur.earlyDump.wallets.size, sol: Math.round(cur.earlyDump.sol * 10) / 10 }, devSold: Math.round(cur.devSold * 100) / 100, fomo: cur.fomo, rebuys5m: cur.rebuys.filter(r => Date.now() - r.at < 300000).length };
  }
  snapshot() { const cur = this.current; return cur ? { mint: cur.mint, symbol: cur.record.token.symbol, stats: this.statsView(cur), events: cur.events.slice(0, 12).map(e => this.view(e)) } : null; }
}
