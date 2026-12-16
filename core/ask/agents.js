// The specialists the chat sends out before a model says a word. Each reads the chain (or the
// book, or the scanner) for one kind of question and returns plain facts with exact numbers;
// none of them calls a model, so a question costs RPC reads, not tokens.
//   walletOnToken  what one wallet did on one token: buys, sells, transfers, entry, PnL now
//   walletProfile  who a wallet is: the book's word, Jimo's judgment, balance, funder, activity
//   tokenBrief     what Jimo knows of a token (the scan, the playbook, the holders), or a quick read
import { rpc, rpcBatch } from "../scan/chain.js";
import { signaturesOf, fundingOf, txParams } from "../scan/deep.js";
import { priceNow, scanMarket } from "../scan/market.js";
import { WSOL } from "../solana/consts.js";

const DUST_SOL = 0.003;   // below this a "buy" is a rent deposit, not a trade
const PUBLIC_URL = "https://api.mainnet-beta.solana.com";

// How far back the RPC in use keeps transactions (some keep about a day): asked once per 10 min.
let horizon = { at: 0, slot: null };
async function firstSlot() {
  if (Date.now() - horizon.at < 600000) return horizon.slot;
  const s = await rpc("getFirstAvailableBlock", [], { timeout: 3000 }).catch(() => null);
  horizon = { at: Date.now(), slot: typeof s === "number" ? s : null };
  return horizon.slot;
}
// A transaction the RPC in use no longer serves, asked of the public RPC: two at a time, a
// breath on a rate limit, never past the deadline. Slow, but an old trade beats no trade.
async function publicTxs(sigs, deadline) {
  const out = new Array(sigs.length).fill(null); let i = 0;
  await Promise.all([0, 1].map(async () => {
    while (i < sigs.length && Date.now() < deadline) {
      const k = i++;
      for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
        try { out[k] = await rpc(...txParams(sigs[k].signature), { timeout: Math.min(5000, Math.max(1000, deadline - Date.now())), url: PUBLIC_URL }); break; }
        catch (e) { if (!/429|rate|too many/i.test(String(e.message))) break; await new Promise(r => setTimeout(r, 1200)); }
      }
    }
  }));
  return out;
}
const r2 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r4 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const short = a => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : null);
const ago = at => (at ? Math.max(0, Math.round((Date.now() - at) / 60000)) : null);

// One transaction, seen from one wallet, for one token: a buy, a sell, a transfer in or out.
// SOL counts the wallet's lamports plus its wrapped SOL; the fee is given back when it paid it.
export function tradeOf(tx, wallet, mint, sig = {}) {
  const meta = tx?.meta; if (!meta || meta.err) return null;
  const keys = (tx.transaction?.message?.accountKeys || []).map(k => k.pubkey || k);
  const i = keys.indexOf(wallet);
  const lamports = i >= 0 ? (meta.postBalances[i] - meta.preBalances[i]) / 1e9 + (i === 0 ? meta.fee / 1e9 : 0) : 0;
  const byOwner = (list, m) => { const o = new Map(); for (const b of list || []) if (b.mint === m && b.owner) o.set(b.owner, (o.get(b.owner) || 0) + Number(b.uiTokenAmount?.uiAmount || 0)); return o; };
  const pre = byOwner(meta.preTokenBalances, mint), post = byOwner(meta.postTokenBalances, mint);
  const qty = (post.get(wallet) || 0) - (pre.get(wallet) || 0);
  if (Math.abs(qty) < 1e-9) return null;
  const wsol = (byOwner(meta.postTokenBalances, WSOL).get(wallet) || 0) - (byOwner(meta.preTokenBalances, WSOL).get(wallet) || 0);
  const sol = lamports + wsol;
  const side = qty > 0 ? (sol < -DUST_SOL ? "buy" : "in") : (sol > DUST_SOL ? "sell" : "out");
  let other = null;
  if (side === "in" || side === "out") {
    // the other side of a transfer: the owner whose balance of this token moved the other way
    for (const owner of new Set([...pre.keys(), ...post.keys()])) {
      if (owner === wallet) continue;
      const d = (post.get(owner) || 0) - (pre.get(owner) || 0);
      if (Math.sign(d) === -Math.sign(qty) && Math.abs(d) >= Math.abs(qty) * 0.5) { other = owner; break; }
    }
  }
  return { side, qty, sol, at: (tx.blockTime || sig.blockTime || 0) * 1000 || null, signature: sig.signature || tx.transaction?.signatures?.[0] || null, other };
}

// Everything one wallet did on one token, from its token account's own history (only the
// transactions that touched this coin), or from the wallet's last 300 transactions when that
// account is closed (sold out, rent taken back). Average cost: a sell takes its share of the cost.
export async function walletOnToken(wallet, mint, { solUsd = null, book = null, timeout = 12000 } = {}) {
  const started = Date.now();
  const [accs, supply, price] = await Promise.all([
    rpc("getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }], { timeout: 5000 }).catch(() => null),
    rpc("getTokenSupply", [mint], { timeout: 4000 }).catch(() => null),
    priceNow(mint).catch(() => null),
  ]);
  const accounts = accs?.value || [];
  const balance = accounts.reduce((s, a) => s + Number(a.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
  let sigs = [], scanned = "its token account for this coin";
  for (const a of accounts.slice(0, 3)) { const s = await signaturesOf(a.pubkey, { limit: 200, timeout: 5000 }).catch(() => null); if (Array.isArray(s)) sigs.push(...s); }
  if (!sigs.length) {
    const s = await signaturesOf(wallet, { limit: 300, timeout: 6000 }).catch(() => null);
    sigs = Array.isArray(s) ? s : [];
    scanned = "the wallet's last 300 transactions (no open token account for this coin: sold out or never held)";
  }
  const seen = new Set();
  sigs = sigs.filter(s => !s.err && !seen.has(s.signature) && seen.add(s.signature)).sort((a, b) => (b.slot || 0) - (a.slot || 0));
  const capped = sigs.length > 150; sigs = sigs.slice(0, 150);
  const txs = sigs.length ? await rpcBatch(sigs.map(s => txParams(s.signature)), { timeout: Math.max(4000, timeout - 3000 - (Date.now() - started)), concurrency: 20 }) : [];
  // what the RPC did not serve (too old for it, or dropped) goes to the public RPC, slowly
  const missing = txs.map((t, k) => (t ? -1 : k)).filter(k => k >= 0);
  let fromPublic = 0;
  if (missing.length) {
    const got = await publicTxs(missing.map(k => sigs[k]), started + timeout);
    got.forEach((t, j) => { if (t) { txs[missing[j]] = t; fromPublic++; } });
  }
  const moves = txs.map((tx, k) => (tx ? tradeOf(tx, wallet, mint, sigs[k]) : null)).filter(Boolean).sort((a, b) => (a.at || 0) - (b.at || 0));
  const unread = txs.filter(t => !t).length;
  const first = unread ? await firstSlot() : null;
  const tooOld = first ? sigs.filter((s, k) => !txs[k] && (s.slot || 0) < first).length : 0;
  const supplyUi = Number(supply?.value?.uiAmount || 0) || null;
  const priceUsd = price?.priceUsd || null, priceSol = priceUsd && solUsd ? priceUsd / solUsd : null;
  let qty = 0, cost = 0, realized = 0, solIn = 0, solOut = 0, bought = 0, buys = 0, sells = 0, ins = 0, outs = 0;
  for (const m of moves) {
    if (m.side === "buy") { qty += m.qty; bought += m.qty; cost += -m.sol; solIn += -m.sol; buys++; m.priceSol = -m.sol / m.qty; }
    else if (m.side === "sell") { const share = qty > 0 ? Math.min(1, -m.qty / qty) : 0, c = cost * share; realized += m.sol - c; cost -= c; qty = Math.max(0, qty + m.qty); solOut += m.sol; sells++; m.priceSol = m.sol / -m.qty; }
    else if (m.side === "in") { qty += m.qty; ins++; }
    else { const share = qty > 0 ? Math.min(1, -m.qty / qty) : 0; cost -= cost * share; qty = Math.max(0, qty + m.qty); outs++; }
  }
  const openCost = qty > 0 ? cost * Math.min(1, balance / qty) : 0;
  const valueSol = priceSol != null ? balance * priceSol : null;
  const mcapAt = p => (p && supplyUi && solUsd ? Math.round(p * supplyUi * solUsd) : null);
  const firstBuy = moves.find(m => m.side === "buy");
  const name = w => (w ? book?.who?.(w)?.name || short(w) : null);
  return {
    wallet, walletName: book?.who?.(wallet)?.name || null, mint,
    read: { from: scanned, transactions: sigs.length, fromPublicRpc: fromPublic, unread, unreadTooOldForRpc: tooOld, olderNotRead: capped, complete: !unread && !capped, ms: Date.now() - started,
      warning: unread ? `${unread} of ${sigs.length} transactions could not be read${tooOld ? ` (${tooOld} are older than the RPC's history, about ${first ? "a day" : "?"})` : ""}: the trade counts and the PnL below are PARTIAL, say so` : null },
    holdsNow: { tokens: r2(balance), pctOfSupply: supplyUi ? r4((balance / supplyUi) * 100) : null, valueSol: r4(valueSol), valueUsd: valueSol != null && solUsd ? Math.round(valueSol * solUsd) : null },
    trades: { buys, sells, transfersIn: ins, transfersOut: outs, solIn: r4(solIn), solOut: r4(solOut) },
    entry: firstBuy ? { firstBuyMinAgo: ago(firstBuy.at), firstBuySol: r4(-firstBuy.sol), firstBuyMcapUsd: mcapAt(firstBuy.priceSol), avgBuyMcapUsd: bought ? mcapAt(solIn / bought) : null } : null,
    pnl: { realizedSol: r4(realized), openCostSol: r4(openCost), unrealizedSol: valueSol != null ? r4(valueSol - openCost) : null, totalSol: valueSol != null ? r4(realized + valueSol - openCost) : r4(realized), roiPct: solIn > 0 && valueSol != null ? Math.round(((solOut + valueSol - solIn) / solIn) * 100) : null, note: ins ? "tokens received by transfer carry no cost: the PnL counts them as free" : null },
    priceNow: { usd: priceUsd, mcapUsd: price?.mcapUsd || null },
    timeline: moves.slice(-10).map(m => ({ side: m.side, minAgo: ago(m.at), sol: r4(Math.abs(m.sol)), pctOfSupply: supplyUi ? r4((Math.abs(m.qty) / supplyUi) * 100) : null, mcapUsd: mcapAt(m.priceSol), with: m.other ? name(m.other) : undefined })),
  };
}

// Who a wallet is: the owner's own word (preset), the tags it carries, Jimo's judgment from
// the tapes it watched, its SOL, who funded it, how active it is.
export async function walletProfile(wallet, { book = null } = {}) {
  const [bal, sigs, funding] = await Promise.all([
    rpc("getBalance", [wallet], { timeout: 4000 }).catch(() => null),
    signaturesOf(wallet, { limit: 100, timeout: 5000 }).catch(() => null),
    fundingOf(wallet, { timeout: 5000 }).catch(() => undefined),
  ]);
  const who = book?.who?.(wallet) || null, j = book?.judgmentOf?.(wallet) || null;
  const list = Array.isArray(sigs) ? sigs : [];
  const day = Date.now() / 1000 - 86400;
  return {
    wallet, name: who?.name || null, tags: who?.tags || [], grade: who?.grade || null, source: who?.source || null, twitter: who?.twitter || null, note: who?.note || null, mainOf: who?.mainOf || null,
    inBook: !!who,
    judgment: j ? { verdict: j.verdict, seen: j.seen, buys: j.buys, sells: j.sells, wins: j.wins ?? null, graded: j.graded ?? null } : null,
    solBalance: bal?.value != null ? r4(bal.value / 1e9) : null,
    activity: { lastTxMinAgo: list[0]?.blockTime ? ago(list[0].blockTime * 1000) : null, txLast24h: list.filter(s => (s.blockTime || 0) >= day).length, sampled: list.length },
    funding: funding === undefined ? "not read" : funding?.funder ? { funder: funding.funder, funderName: book?.who?.(funding.funder)?.name || null, fundedMinAgo: funding.fundedAt ? ago(funding.fundedAt * 1000) : null } : funding?.old ? "an old wallet (birth out of reach)" : "no funder found",
  };
}

// What Jimo knows of a token: its scan card, trimmed to what a question needs; a quick market
// read when it was never scanned.
export async function tokenBrief(mint, { scanner = null, focused = false } = {}) {
  const record = scanner?.get?.(mint);
  if (!record) {
    const m = await scanMarket(mint, { timeout: 3000 }).catch(() => null);
    return { mint, scanned: false, market: m?.ok ? { mcapUsd: m.mcapUsd, liquidityUsd: m.liquidityUsd, priceUsd: m.priceUsd, change5mPct: m.change5mPct, change1hPct: m.change1hPct ?? null, volume1hUsd: m.volume1hUsd ?? null } : null };
  }
  const c = scanner.card(record), e = c.entry || {};
  return {
    mint, scanned: true, symbol: c.symbol, name: c.name, pageOpen: focused, platform: c.platform,
    call: e.call ? { call: e.call, phase: e.phase, tier: e.tier, conviction: e.conviction != null ? Math.round(e.conviction * 100) : null, stops: e.stop || [], risks: (e.risks || []).slice(0, 4), plan: e.plan || null } : null,
    verdict: c.verdict ? { label: c.verdict, reasons: (c.reasons || []).slice(0, 4) } : null,
    market: c.market, holders: c.holders ? { top10Pct: c.holders.top10Pct, anonTop10Pct: c.holders.anonTop10Pct, parkedPct: c.holders.parkedPct } : null,
    liveHolders: c.liveHolders, chain: c.chain, dev: c.dev, creator: c.creator,
    deep: c.deep ? { holders: c.deep.holders, top10Pct: c.deep.top10Pct, clusters: (c.deep.clusters || []).slice(0, 3), bundles: (c.deep.bundles || []).slice(0, 3) } : null,
    organic: c.organic, tapeAlert: c.tapeAlert, take: record.comment?.text || null,
  };
}
