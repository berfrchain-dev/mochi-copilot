// The deep read: what the chain itself says about one token, for the focus mode (its page is
// open). No index, no third party, no guess: every line here is a fact read from your RPC, and
// what cannot be read with certainty is left out rather than estimated.
//
//   holders    every token account with a balance, counted
//   top        the largest holders, with: pool or person, early buyer or not, the dev, and the
//              wallet that funded each one (its first incoming SOL transfer), when the wallet
//              is young enough for its history to be read whole
//   clusters   top holders funded by the same wallet (a high-traffic funder such as an exchange
//              hot wallet is reported as such, not as a cluster)
//   earlyIn    how much of what the launch buyers bought is still in their wallets
//   now        the newest transactions: distinct wallets, buy share, fees paid (bots pay none)
import { rpc, rpcBatch, countHolders, rememberHolders, TOKEN_PROGRAM, KNOWN_POOLS } from "./chain.js";
import { labelHolders, NOT_A_HAND } from "./labels.js";
import { evidenceOf } from "./bundles.js";
import { eventsOf } from "../collection/conduct.js";

import { JITO_TIPS } from "../solana/consts.js";
export { JITO_TIPS };   // kept for older importers
const funderCache = new Map();   // owner -> { funder, fundedAt } (a wallet's first funding never changes)

// base58, for the owner bytes a token account carries (no library needed for 32 bytes)
const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes) {
  let n = 0n; for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = ""; while (n > 0n) { s = B58_ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
// a small pool: `limit` tasks at a time, nothing started once the budget is spent
async function pool(items, limit, fn, left) {
  const out = new Array(items.length).fill(undefined); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; if (left() < 1500) break; out[k] = await fn(items[k]).catch(() => undefined); } }));
  return out;
}
const trafficCache = new Map();  // address -> { busy, at }

export const txParams = s => ["getTransaction", [s, { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" }]];

// The signature list of an address. The paid RPC's index answers an empty list for many real
// wallets (wallets with SOL and a history the public RPC shows), so an empty answer is asked
// again on the public RPC, three at a time, with a breath on a rate limit. The transactions
// themselves are read from the paid RPC by signature, which it serves fine.
const PUBLIC_URL = "https://api.mainnet-beta.solana.com";
let publicSlots = 3; const publicQueue = [];
async function publicSigs(address, limit, timeout) {
  await new Promise(r => { if (publicSlots > 0) { publicSlots--; r(); } else publicQueue.push(r); });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await rpc("getSignaturesForAddress", [address, { limit }], { timeout, url: PUBLIC_URL }); }
      catch (e) { if (!/429|rate|too many/i.test(String(e.message))) return null; await new Promise(r => setTimeout(r, 1000)); }
    }
    return null;
  } finally { const next = publicQueue.shift(); if (next) next(); else publicSlots++; }
}
export async function signaturesOf(address, { limit = 1000, timeout = 4000 } = {}) {
  const sigs = await rpc("getSignaturesForAddress", [address, { limit, commitment: "confirmed" }], { timeout }).catch(() => null);
  if (Array.isArray(sigs) && sigs.length) return sigs;
  if (Array.isArray(sigs) && !sigs.length) { const pub = await publicSigs(address, limit, Math.min(Math.max(timeout, 4000), 6000)); return Array.isArray(pub) ? pub : null; }
  return sigs;
}

// One wallet's own recent swaps and incoming token transfers, for Wallet Discovery's check of a wallet that looks good
// (core/scan/discovery.js judgeHistory): its last transactions read whole (one signature page,
// at most `limit` reads), cut into buys and sells per token by the collection's own parser.
// null when the chain could not be read.
export async function walletSwaps(address, { limit = 40, timeout = 6000 } = {}) {
  const sigs = await signaturesOf(address, { limit: 100, timeout: 5000 }).catch(() => null);
  if (!Array.isArray(sigs)) return null;
  const list = sigs.filter(s => !s.err).slice(0, limit).map(s => s.signature);
  if (!list.length) return [];
  const txs = await rpcBatch(list.map(txParams), { timeout, concurrency: 10 }).catch(() => null);
  if (!Array.isArray(txs)) return null;
  const me = new Set([address]);
  // the swaps, and the tokens other wallets sent it (sold later, they are a fed PnL, not a trade)
  return txs.flatMap((tx, i) => (tx ? eventsOf(tx, list[i], me).filter(e => e.kind === "swap" || e.kind === "token-in") : []));
}

// the wallet that sent this owner its first SOL, and when, if the owner's whole history fits
// one page. undefined: not read (timeout); { funder: null }: an old wallet, birth out of reach.
export async function fundingOf(owner, { timeout = 4000 } = {}) {
  const hit = funderCache.get(owner); if (hit) return hit;
  const sigs = await signaturesOf(owner, { limit: 1000, timeout });
  if (!Array.isArray(sigs)) return undefined;
  if (!sigs.length) { const v = { funder: null, fundedAt: null, old: false, empty: true }; funderCache.set(owner, v); return v; }
  if (sigs.length >= 1000) { const v = { funder: null, fundedAt: null, old: true }; funderCache.set(owner, v); return v; }
  const first = sigs[sigs.length - 1];
  const tx = await rpc(...txParams(first.signature), { timeout }).catch(() => null);
  if (!tx) return undefined;
  const ixs = [...(tx?.transaction?.message?.instructions || []), ...((tx?.meta?.innerInstructions || []).flatMap(i => i.instructions || []))];
  const t = ixs.find(ix => ix.program === "system" && ix.parsed?.type === "transfer" && ix.parsed.info?.destination === owner);
  const v = { funder: t?.parsed?.info?.source || null, fundedAt: first.blockTime || tx.blockTime || null, old: false };
  funderCache.set(owner, v);
  return v;
}
async function funderOf(owner, opts) { const v = await fundingOf(owner, opts); return v === undefined ? undefined : v.funder; }
// a funder with a thousand transactions on its first page is an exchange or a service
async function highTraffic(address, { timeout = 3000 } = {}) {
  const hit = trafficCache.get(address); if (hit && Date.now() - hit.at < 3600000) return hit.busy;
  const sigs = await signaturesOf(address, { limit: 1000, timeout });
  const busy = Array.isArray(sigs) ? sigs.length >= 1000 : null;
  trafficCache.set(address, { busy, at: Date.now() });
  return busy;
}

// the newest transactions of the mint: who is trading right now, and what they pay for it
export async function recentWindow(mint, { limit = 60, timeout = 6000 } = {}) {
  const started = Date.now();
  const sigs = await rpc("getSignaturesForAddress", [mint, { limit, commitment: "confirmed" }], { timeout: 3000 }).catch(() => null);
  if (!Array.isArray(sigs) || sigs.length < 5) return null;
  const good = sigs.filter(s => !s.err);
  const txs = await rpcBatch(good.map(s => txParams(s.signature)), { timeout: timeout - (Date.now() - started) }).catch(() => []);
  const wallets = new Map(); let buys = 0, sells = 0, fee = 0, paying = 0, tipped = 0, n = 0;
  let noise = 0;
  for (const tx of txs) {
    if (!tx?.meta) continue;
    const keys = tx.transaction?.message?.accountKeys || [], signer = keys.find(k => k.signer)?.pubkey;
    const pre = tx.meta.preTokenBalances || [], post = tx.meta.postTokenBalances || [];
    const moved = post.some(b => b.mint === mint && Number(b.uiTokenAmount?.uiAmount || 0) !== Number(pre.find(p => p.accountIndex === b.accountIndex)?.uiTokenAmount?.uiAmount || 0)) || pre.some(b => b.mint === mint && !post.find(p => p.accountIndex === b.accountIndex));
    if (!moved) { noise++; continue; }   // mentions the mint, moves nothing: not volume
    n++;
    let delta = 0;
    for (const b of post) { if (b.mint !== mint || b.owner !== signer) continue; const before = pre.find(p => p.accountIndex === b.accountIndex); delta += Number(b.uiTokenAmount?.uiAmount || 0) - Number(before?.uiTokenAmount?.uiAmount || 0); }
    if (delta > 0) buys++; else if (delta < 0) sells++;
    if (signer) wallets.set(signer, (wallets.get(signer) || 0) + 1);
    const f = tx.meta.fee || 0; fee += f;
    const ixs = [...(tx.transaction?.message?.instructions || []), ...((tx.meta.innerInstructions || []).flatMap(i => i.instructions || []))];
    const tip = ixs.some(ix => ix.parsed?.type === "transfer" && JITO_TIPS.has(ix.parsed.info?.destination));
    if (tip) tipped++; if (tip || f >= 20000) paying++;
  }
  if (n < 5) return null;
  const span = good.length >= 2 ? (good[0].blockTime || 0) - (good[good.length - 1].blockTime || 0) : null;
  void noise;
  const top = [...wallets.entries()].sort((a, b) => b[1] - a[1])[0];
  return { sampled: n, spanSeconds: span, wallets: wallets.size, buys, sells, buyPct: buys + sells ? Math.round((buys / (buys + sells)) * 100) : null, feesSol: Math.round((fee / 1e9) * 1e4) / 1e4, payingPct: Math.round((paying / n) * 100), tipPct: Math.round((tipped / n) * 100), topWalletShare: top ? Math.round((top[1] / n) * 100) : null, ms: Date.now() - started };
}

// Every token account of the mint in one call (owner and amount only, 40 bytes each): the
// holder count and the top 100 from the same read. A big token (60k accounts) takes the RPC
// ~13 s, so the rows are kept five minutes per mint and the first read of a page gets the time.
const accountsCache = new Map();   // mint -> { at, rows }
const accountsInflight = new Map(); // mint -> promise (one full read at a time per mint)
function allAccounts(mint, program, { timeout = 30000, decimals = 6 } = {}) {
  const hit = accountsCache.get(mint); if (hit && Date.now() - hit.at < 300000) return Promise.resolve(hit.rows);
  if (accountsInflight.has(mint)) return accountsInflight.get(mint);
  const p = (async () => {
    const filters = [...(program === TOKEN_PROGRAM ? [{ dataSize: 165 }] : []), { memcmp: { offset: 0, bytes: mint } }];
    const accounts = await rpc("getProgramAccounts", [program, { encoding: "base64", dataSlice: { offset: 32, length: 40 }, filters, commitment: "confirmed" }], { timeout }).catch(() => null);
    if (!Array.isArray(accounts) || !accounts.length) return null;
    const rows = [];
    for (const a of accounts) {
      try { const buf = Buffer.from(a.account.data[0], "base64"); const raw = buf.readBigUInt64LE(32); if (raw > 0n) rows.push({ account: a.pubkey, ownerBuf: buf.subarray(0, 32), amount: Number(raw) / 10 ** decimals }); } catch { /* skip */ }
    }
    rows.sort((x, y) => y.amount - x.amount);
    for (let i = 0; i < Math.min(rows.length, 200); i++) { rows[i].owner = b58(rows[i].ownerBuf); delete rows[i].ownerBuf; }   // 60k BigInt encodes blocked the main thread for seconds; only the top are ever read
    rememberHolders(mint, { holders: rows.length, accounts: accounts.length, program, ms: 0, source: "on-chain" });
    accountsCache.set(mint, { at: Date.now(), rows }); if (accountsCache.size > 50) accountsCache.delete(accountsCache.keys().next().value);
    return rows;
  })().finally(() => accountsInflight.delete(mint));
  accountsInflight.set(mint, p);
  return p;
}
// the full read, or nothing when it is not ready within `wait` ms (it keeps running in the
// background and the next read of the page finds it in the cache)
const readyWithin = (p, wait) => Promise.race([p, new Promise(r => setTimeout(() => r(null), wait))]);
// the largest holders with their owners: the top 100 from the full read, else the RPC's own
// "largest accounts" (20 at most)
async function topHolders(mint, program, { timeout = 4000, n = 100, decimals = 6 } = {}) {
  const rows = await allAccounts(mint, program, { timeout, decimals }).catch(() => null);
  if (rows) return rows.slice(0, n);
  const largest = await rpc("getTokenLargestAccounts", [mint, { commitment: "confirmed" }], { timeout }).catch(() => null);
  const accounts = largest?.value || [];
  if (!accounts.length) return [];
  const infos = await rpcBatch(accounts.map(a => ["getAccountInfo", [a.address, { encoding: "jsonParsed", commitment: "confirmed" }]]), { timeout }).catch(() => []);
  return accounts.map((a, i) => ({ account: a.address, owner: infos[i]?.value?.data?.parsed?.info?.owner || null, amount: Number(a.uiAmountString ?? a.uiAmount ?? 0) }));
}

export async function deepRead(record, { budget = 10000, book = null, log = () => {} } = {}) {
  const started = Date.now();
  const left = () => Math.max(500, budget - (Date.now() - started));
  const mint = record.token.mint, chain = record.chain?.ok ? record.chain : null;
  const program = chain?.program || TOKEN_PROGRAM;
  const supply = chain?.supply || null, decimals = chain?.decimals ?? 6, creator = record.token.creator || null;
  const out = { at: Date.now(), mint, missing: [] };

  // the full read first when there is time for it (its holder count is exact); the lighter
  // count only when the full read did not answer
  const [rows, now] = await Promise.all([
    readyWithin(allAccounts(mint, program, { timeout: 30000, decimals }).catch(() => null), Math.min(16000, Math.max(2500, left() - 12000))),
    recentWindow(mint, { timeout: Math.min(7000, left()) }).catch(() => null),
  ]);
  let top;
  if (rows) { out.holders = rows.length; out.holdersSource = "full read"; top = rows.slice(0, 100); }
  else {
    const [count, largest] = await Promise.all([countHolders(mint, program, { timeout: Math.min(6500, left()) }).catch(() => null), topHolders(mint, program, { timeout: Math.min(5000, left()), n: 20, decimals }).catch(() => [])]);
    if (count) out.holders = count.holders; else out.missing.push("holder count (chain read timed out)");
    top = largest; if (top.length) out.missing.push("top 100 (full read still running: next refresh)");
  }
  out.now = now; if (!now) out.missing.push("newest transactions");

  // pools and people among the top holders
  const known = record.rug?.knownAccounts || {};
  // the big holders labelled first (pools, lockers, exchanges, parked custody): they are out of the float
  const labels = supply ? await labelHolders(top.slice(0, 20).map(h => ({ owner: h.owner, account: h.account, pct: (h.amount / supply) * 100 })), { known, book, timeout: Math.min(1500, left()) }).catch(() => new Map()) : new Map();
  out.parked = [...labels.entries()].filter(([, l]) => l && NOT_A_HAND.has(l.kind)).map(([owner, l]) => ({ owner, kind: l.kind, name: l.name, pct: Math.round(((top.find(h => h.owner === owner)?.amount || 0) / (supply || 1)) * 1000) / 10 }));
  const isParked = h => NOT_A_HAND.has(labels.get(h.owner)?.kind);
  const isPool = h => isParked(h) || !h.owner || KNOWN_POOLS?.has?.(h.owner) || known[h.owner]?.type === "AMM" || /pump|raydium|meteora|orca|amm|pool|bonding/i.test(known[h.owner]?.name || known[h.account]?.name || "") || (supply && h.amount > supply * 0.3 && !(chain?.earlyBuyers && chain.earlyBuyers[h.owner]));
  const pools = top.filter(isPool), people = top.filter(h => !isPool(h));
  const poolAmt = pools.reduce((s, h) => s + h.amount, 0);
  const circ = supply ? Math.max(1, supply - poolAmt) : null;
  out.poolPct = supply ? Math.round((poolAmt / supply) * 1000) / 10 : null;
  out.top10Pct = circ ? Math.round((people.slice(0, 10).reduce((s, h) => s + h.amount, 0) / circ) * 1000) / 10 : null;
  const early = chain?.earlyBuyers || {};
  const pctOf = h => circ ? Math.round((h.amount / circ) * 1000) / 10 : null;
  const all = people.slice(0, 100).map(h => ({ owner: h.owner, account: h.account || null, pct: pctOf(h), early: !!early[h.owner], dev: !!creator && h.owner === creator }));
  out.topN = all.length;
  out.top = all.slice(0, 12).map(h => ({ ...h, who: book?.who?.(h.owner) || null }));
  out.devInTop = all.some(h => h.dev);
  out.top100Pct = circ ? Math.round(all.reduce((s, h) => s + (h.pct || 0), 0) * 10) / 10 : null;

  // funding: who sent each of the top 100 its first SOL, and when. The same funder on several
  // wallets is one hand; a funder that is itself a top holder ties its wallets to it; several
  // wallets born in the same two minutes are a bundle's wallets, whoever funded each one. A
  // high-traffic funder (an exchange hot wallet) is reported as such, never as a cluster. The
  // reads are cached per wallet, so a page kept open completes the hundred over its refreshes.
  const owners = all.map(h => h.owner).filter(Boolean);
  const funding = await pool(owners, 20, o => fundingOf(o, { timeout: Math.min(4000, left()) }), left);
  const byFunder = new Map(), byMinute = new Map(); let unknown = 0, old = 0;
  const pctByOwner = new Map(all.map(h => [h.owner, h.pct || 0]));
  owners.forEach((o, i) => {
    const f = funding[i];
    if (f === undefined) { unknown++; return; }
    if (f.old) { old++; return; }
    if (f.funder) byFunder.set(f.funder, [...(byFunder.get(f.funder) || []), o]);
    if (f.fundedAt) { const k = Math.floor(f.fundedAt / 120); byMinute.set(k, [...(byMinute.get(k) || []), o]); }
  });
  out.funding = { total: owners.length, read: owners.length - unknown, old, unknown };
  out.clusters = [];
  for (const [funder, wallets] of byFunder) {
    if (wallets.length < 2) continue;
    const busy = left() > 1500 ? await highTraffic(funder, { timeout: Math.min(3000, left()) }) : null;
    const members = owners.includes(funder) && !wallets.includes(funder) ? [funder, ...wallets] : wallets;
    const pct = members.reduce((s, w) => s + (pctByOwner.get(w) || 0), 0);
    out.clusters.push({ funder, wallets: members, pct: Math.round(pct * 10) / 10, funderBusy: busy, funderIsDev: funder === creator, funderInTop: owners.includes(funder), early: members.filter(w => early[w]).length });
  }
  out.clusters.sort((a, b) => b.pct - a.pct);
  // bundles: wallets of the top 100 funded within the same two minutes, by different funders
  out.bundles = [];
  for (const [k, wallets] of byMinute) {
    const distinct = new Set(wallets.map(w => funding[owners.indexOf(w)]?.funder || w));
    if (wallets.length >= 4 && distinct.size >= 2 && !out.clusters.some(c => wallets.every(w => c.wallets.includes(w)))) {
      out.bundles.push({ at: k * 120, wallets, pct: Math.round(wallets.reduce((s, w) => s + (pctByOwner.get(w) || 0), 0) * 10) / 10, early: wallets.filter(w => early[w]).length });
    }
  }
  out.bundles.sort((a, b) => b.pct - a.pct);
  // the evidence on every group (core/scan/bundles.js): one funder, the same block, born
  // together, fresh, even bags, an exchange behind them. A bundle with nothing but its funding
  // timing is "weak": shown, never watched or alerted (copy traders and exchange withdrawals
  // look like that). The funders of the bundles are checked for exchange traffic first.
  const fundOf = new Map(owners.map((o, i) => [o, funding[i] && !funding[i].old ? funding[i] : null]));
  const busyOf = new Map(out.clusters.map(c => [c.funder, c.funderBusy]));
  const toCheck = [...new Set(out.bundles.flatMap(b => b.wallets.map(w => fundOf.get(w)?.funder).filter(Boolean)))].filter(f => !busyOf.has(f)).slice(0, 6);
  if (toCheck.length && left() > 1500) { const busy = await Promise.all(toCheck.map(f => highTraffic(f, { timeout: Math.min(3000, left()) }).catch(() => null))); toCheck.forEach((f, i) => busyOf.set(f, busy[i])); }
  const ctx = { fundingOf: w => fundOf.get(w) || null, busy: f => busyOf.get(f) ?? null, pctOf: w => pctByOwner.get(w) || 0, earlyBuys: chain?.earlyBuys || {} };
  for (const g of [...out.clusters, ...out.bundles]) { const e = evidenceOf(g, ctx); g.confidence = e.confidence; g.evidence = { score: e.score, signals: e.signals, why: e.why }; }
  out.weakBundles = out.bundles.filter(b => b.confidence === "weak").slice(0, 3);
  out.bundles = out.bundles.filter(b => b.confidence !== "weak");
  // every hand keeps its number across refreshes (#1, #2… in the order they were first seen),
  // so an alert about "cluster #2" means the same wallets ten minutes later
  const ids = record.handIds ||= { next: 1, byKey: {} };
  for (const c of out.clusters) c.id = ids.byKey[`c:${c.funder}`] ||= ids.next++;
  for (const b of out.bundles) b.id = ids.byKey[`b:${b.at}`] ||= ids.next++;
  // the token account of every member, for the live watch on the hand
  const accountOf = new Map(all.map(h => [h.owner, h.account]));
  out.accountOf = {}; for (const g of [...out.clusters, ...out.bundles]) for (const w of g.wallets) if (accountOf.get(w)) out.accountOf[w] = accountOf.get(w);
  // each member's share at the read: the alerts count who emptied their bag
  out.pctOf = {}; for (const g of [...out.clusters, ...out.bundles]) for (const w of g.wallets) out.pctOf[w] = pctByOwner.get(w) || 0;
  // everything linked by funding, as a share of the circulating supply (exchange-funded excluded)
  const linked = new Set([...out.clusters.filter(c => c.funderBusy === false).flatMap(c => c.wallets), ...out.bundles.flatMap(b => b.wallets)]);
  out.linkedPct = Math.round([...linked].reduce((s, w) => s + (pctByOwner.get(w) || 0), 0) * 10) / 10;
  out.linkedWallets = linked.size;

  // the launch buyers: how much of what they bought is still with them (up to 25 wallets)
  const buyers = Object.entries(early).sort((a, b) => b[1] - a[1]).slice(0, 25);
  if (buyers.length && left() > 1500) {
    const bal = await rpcBatch(buyers.map(([o]) => ["getTokenAccountsByOwner", [o, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]]), { timeout: Math.min(5000, left()) }).catch(() => null);
    if (bal) {
      let held = 0, bought = 0, walletsIn = 0;
      buyers.forEach(([o, amt], i) => { const h = (bal[i]?.value || []).reduce((s, a) => s + Number(a.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0); bought += amt; held += Math.min(h, amt); if (h > amt * 0.1) walletsIn++; });
      out.earlyIn = { stillInPct: bought ? Math.round(Math.min(100, (held / bought) * 100)) : null, walletsIn, walletsChecked: buyers.length, boughtPctOfSupply: supply ? Math.round((bought / supply) * 1000) / 10 : null };
    } else out.missing.push("early buyers' balances");
  } else if (!buyers.length) out.missing.push(chain?.busy ? "launch sample (busy token, creation out of reach)" : "launch sample");

  // the launch itself, from the chain sample already read
  if (chain?.reachedCreation && chain.sampled >= 10) out.launch = { sampled: chain.sampled, uniqueBuyers: chain.uniqueBuyers, bundlePct: chain.bundlePct != null ? Math.round(chain.bundlePct) : null, sniperPct: chain.sniperPct != null ? Math.round(chain.sniperPct) : null, devPct: chain.devPct != null ? Math.round(chain.devPct * 10) / 10 : null, secondsTo100: chain.secondsTo100 ?? null, fees: chain.fees || null };

  out.people = book ? book.people({ ...record, holders: { ...(record.holders || {}), topHolders: out.top.map(h => ({ owner: h.owner })) } }) : null;
  out.ms = Date.now() - started;
  log(`[deep] ${record.token.symbol || mint.slice(0, 6)}: holders ${out.holders ?? "?"}, top ${out.topN}, funding read ${out.funding.read}/${owners.length} (${out.funding.old} old), clusters ${out.clusters.length}, bundles ${out.bundles.length} (+${out.weakBundles.length} weak), linked ${out.linkedPct}% in ${out.linkedWallets} wallets, ${out.ms} ms`);
  return out;
}
