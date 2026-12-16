// On-chain reads over plain JSON-RPC, batched, with a time budget. What the first hundred
// transactions say: who bought, how many were the same wallets in the same slots (bundles),
// how fast it filled, whether the mint and freeze authorities are gone, who holds the top.
import { CONFIG } from "../config.js";
import { noteLaunchFees } from "./feenorms.js";

import { TOKEN_PROGRAM, TOKEN_2022, METADATA_PROGRAM, PUMP_PROGRAM, KNOWN_POOLS, JITO_TIPS } from "../solana/consts.js";
export const PUBLIC_RPC = /api\.mainnet-beta\.solana\.com/.test(CONFIG.rpc);

let id = 1;
export async function rpc(method, params, { timeout = 4000, url = CONFIG.rpc } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }), signal: ctrl.signal });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    return j.result;
  } finally { clearTimeout(timer); }
}
// Many calls at once. Not a JSON-RPC batch: the RPC in use drops part of a batch silently
// (and answers null to batched getAccountInfo), so the calls go out individually, 25 at a time,
// which is complete and as fast. Returns one result per call, null where it failed.
export async function rpcBatch(calls, { timeout = 6000, url = CONFIG.rpc, concurrency = 50 } = {}) {
  const started = Date.now();
  const out = new Array(calls.length).fill(null);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, calls.length) }, async () => {
    while (i < calls.length) {
      const k = i++;
      const left = timeout - (Date.now() - started);
      if (left < 200) break;
      out[k] = await rpc(calls[k][0], calls[k][1], { timeout: left, url }).catch(() => null);
    }
  }));
  return out;
}

// --- Metaplex metadata: name, symbol, uri straight from the chain (for a CA with nothing else)
const te = new TextEncoder();
async function sha256(bytes) { return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)); }
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58decode(s) {
  const bytes = [0];
  for (const ch of s) {
    let carry = ALPHABET.indexOf(ch);
    if (carry < 0) throw new Error("bad base58");
    for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch === "1") bytes.push(0); else break; }
  return new Uint8Array(bytes.reverse());
}
export function b58encode(bytes) {
  const digits = [0];
  for (const b of bytes) {
    let carry = b;
    for (let j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = "";
  for (const b of bytes) { if (b === 0) out += "1"; else break; }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}
// ed25519 "is on curve" is not needed for a PDA lookup: we try bumps from 255 down and take the
// first address whose metadata account exists. In practice the first bump nearly always holds.
async function metadataCandidates(mint) {
  const program = b58decode(METADATA_PROGRAM), m = b58decode(mint);
  const out = [];
  for (let bump = 255; bump >= 250; bump--) {
    const seed = new Uint8Array([...te.encode("metadata"), ...program, ...m, bump, ...program, ...te.encode("ProgramDerivedAddress")]);
    out.push(b58encode(await sha256(seed)));
  }
  return out;
}
function readString(view, at) {
  const len = view.getUint32(at, true);
  const bytes = new Uint8Array(view.buffer, view.byteOffset + at + 4, len);
  return [new TextDecoder().decode(bytes).replace(/\0+$/g, "").trim(), at + 4 + len];
}
export async function fetchMetadata(mint) {
  const candidates = await metadataCandidates(mint);
  const infos = await rpcBatch(candidates.map(c => ["getAccountInfo", [c, { encoding: "base64" }]]));
  for (const info of infos) {
    if (!info?.value?.data?.[0]) continue;
    try {
      const raw = Uint8Array.from(Buffer.from(info.value.data[0], "base64"));
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      let at = 1 + 32 + 32;
      let name, symbol, uri;
      [name, at] = readString(view, at); [symbol, at] = readString(view, at); [uri, at] = readString(view, at);
      const updateAuthority = b58encode(raw.slice(1, 33));
      return { name, symbol, uri, updateAuthority };
    } catch { /* next candidate */ }
  }
  return null;
}

// --- The scan
function parseMint(info) {
  const p = info?.value?.data?.parsed?.info;
  if (!p) return null;
  const out = {
    mintRenounced: p.mintAuthority == null, freezeRevoked: p.freezeAuthority == null,
    supply: Number(p.supply) / 10 ** (p.decimals || 0), decimals: p.decimals, program: info.value.owner,
  };
  // Token-2022: the metadata may live in the mint itself
  const ext = (p.extensions || []).find(e => e.extension === "tokenMetadata")?.state;
  if (ext) out.tokenMetadata = { name: ext.name, symbol: ext.symbol, uri: ext.uri };
  return out;
}

export async function scanChain(mint, { creator = null, budget = 1500 } = {}) {
  const started = Date.now();
  const out = { ok: false, ms: 0, rpc: PUBLIC_RPC ? "public" : "private" };
  try {
    // three separate requests: the public RPC serialises a batch and rate-limits some methods
    const quiet = p => p.catch(e => { out.limited = String(e.message || e).slice(0, 60); return null; });
    const [mintInfo, largest, signatures] = await Promise.all([
      quiet(rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }], { timeout: budget })),
      quiet(rpc("getTokenLargestAccounts", [mint, { commitment: "confirmed" }], { timeout: budget })),
      quiet(rpc("getSignaturesForAddress", [mint, { limit: 100, commitment: "confirmed" }], { timeout: budget })),
    ]);
    Object.assign(out, parseMint(mintInfo) || {});
    const supply = out.supply || 0;

    // holders: the top accounts; the bonding curve / pool is the biggest holder of a fresh launch
    const accounts = largest?.value || [];
    const amounts = accounts.map(a => Number(a.uiAmountString ?? a.uiAmount ?? 0));
    if (supply > 0 && amounts.length) {
      const sorted = [...amounts].sort((a, b) => b - a);
      const pool = sorted[0] > supply * 0.3 ? sorted.shift() : 0; // the curve/pool holds the float
      const circulating = Math.max(1, supply - pool);
      out.top10Pct = Math.min(100, (sorted.slice(0, 10).reduce((a, b) => a + b, 0) / circulating) * 100);
      out.topHolderPct = Math.min(100, ((sorted[0] || 0) / circulating) * 100);
      out.poolPct = (pool / supply) * 100;
    }

    // the first transactions: the creation is at the end of the list, and on a busy token the
    // list has more pages; a private RPC walks up to three pages of a thousand to reach it
    let sigs = (signatures || []).filter(s => !s.err);
    let pageFull = (signatures || []).length >= 100;
    const txParams = s => ["getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" }]];
    let nowP = null;
    // the newest transactions are read only once the walk says the creation is out of reach:
    // read in parallel they were thrown away on every token whose creation was reached (100+
    // getTransaction calls for nothing on most tokens)
    const readNow = () => (async () => {
        const moved = tx => { if (!tx?.meta) return false; const pre = tx.meta.preTokenBalances || [], post = tx.meta.postTokenBalances || []; return post.some(b => b.mint === mint && Number(b.uiTokenAmount?.uiAmount || 0) !== Number(pre.find(p => p.accountIndex === b.accountIndex)?.uiTokenAmount?.uiAmount || 0)) || pre.some(b => b.mint === mint && !post.find(p => p.accountIndex === b.accountIndex)); };
        let got = [], i = 0, real = 0;
        while (i < Math.min(sigs.length, 900) && real < 30 && Date.now() - started < budget * 0.75) {
          const chunk = await rpcBatch(sigs.slice(i, i + 200).map(txParams), { timeout: Math.max(1500, budget * 0.75 - (Date.now() - started)), concurrency: 60 }).catch(() => []);
          got = got.concat(chunk); i += 200; real = got.filter(moved).length;
        }
        return got;
      })();
    if (pageFull && !PUBLIC_RPC) {
      let before = signatures[signatures.length - 1].signature, pages = 0;
      while (pages < 3 && Date.now() - started < budget * 0.6) {
        const page = await rpc("getSignaturesForAddress", [mint, { limit: 1000, before, commitment: "confirmed" }], { timeout: budget - (Date.now() - started) }).catch(() => null);
        if (!Array.isArray(page) || !page.length) { pageFull = false; break; }
        pages++; sigs = sigs.concat(page.filter(s => !s.err)); before = page[page.length - 1].signature;
        if (page.length < 1000) { pageFull = false; break; }
      }
      out.reachedCreation = !pageFull;
      if (!out.reachedCreation) nowP = readNow();
    } else out.reachedCreation = !pageFull;
    out.txCount = sigs.length;
    if (sigs.length >= 2) {
      const times = sigs.map(s => s.blockTime).filter(Boolean);
      out.firstSeen = Math.min(...times) * 1000;
      // time to the hundredth transaction, counted from the creation when it was reached
      if (out.reachedCreation && sigs.length >= 100) { const asc = [...times].sort((a, b) => a - b); out.secondsTo100 = asc[Math.min(99, asc.length - 1)] - asc[0]; }
    }
    const left = budget - (Date.now() - started);
    // the earliest transactions: 30 on a private RPC, a handful on the public one (it limits
    // getTransaction). A busy token whose creation was not reached gets no sample: the middle
    // of its life says nothing about bundles or snipers, and Jupiter carries its live flow.
    out.busy = !out.reachedCreation;
    // the launch: the earliest transactions, up to 150 when the RPC allows it in the budget
    const want = PUBLIC_RPC ? 6 : (left > 4000 ? 150 : left > 2500 ? 80 : 40);
    // a busy token (creation not reached) gets its newest transactions instead: they say nothing
    // of bundles or snipers, but the fees paid right now say whether the volume is bots
    const sample = out.reachedCreation ? sigs.slice(-Math.min(sigs.length, want)).reverse() : sigs.slice(0, Math.min(sigs.length, 150));
    out.sampleWindow = out.reachedCreation ? "launch" : "now";
    const useNow = !!nowP && !out.reachedCreation;
    if (sample.length && (useNow || left > 400)) {
      const params = txParams;
      // a slow batch costs the transaction sample, not the authorities and holders already read
      let txs = [];
      try {
        txs = useNow ? await nowP : PUBLIC_RPC
          ? await Promise.all(sample.map(s => rpc(...params(s), { timeout: left }).catch(() => null)))
          : await rpcBatch(sample.map(params), { timeout: left });
      } catch (error) { out.partial = "transaction sample timed out"; }
      const buyers = new Map(); let buys = 0, sells = 0; const slots = new Map(); let devBuy = 0;
      const firstBuy = new Map();   // wallet -> its first buy in the sample { slot, at }: who bought in the same block
      // the fees paid: a real trader on Axiom / Photon pays a priority fee and often a Jito tip;
      // a wash bot pays the base 5000 lamports and nothing else. Few fees for the volume = bots
      let feeLamports = 0, paying = 0, tipped = 0, volLamports = 0, feeTxs = 0, noise = 0;
      // the creation was reached: the earliest transaction's signer is the dev
      if (out.reachedCreation && txs[0]?.transaction) out.firstSigner = txs[0].transaction.message?.accountKeys?.find(k => k.signer)?.pubkey || null;
      for (const tx of txs) {
        if (!tx?.meta) continue;
        const keys = tx.transaction?.message?.accountKeys || [];
        const signer = keys.find(k => k.signer)?.pubkey;
        // a transaction that only mentions the mint (a bot's ping, a route probe, an account
        // opened and closed) moves no token: it says nothing about the volume or the fees
        const pre = tx.meta.preTokenBalances || [], post = tx.meta.postTokenBalances || [];
        const moved = post.some(b => b.mint === mint && Number(b.uiTokenAmount?.uiAmount || 0) !== Number(pre.find(p => p.accountIndex === b.accountIndex)?.uiTokenAmount?.uiAmount || 0)) || pre.some(b => b.mint === mint && !post.find(p => p.accountIndex === b.accountIndex));
        if (!moved) { noise++; continue; }
        {
          const fee = tx.meta.fee || 0; feeLamports += fee; feeTxs++;
          const ixs = [...(tx.transaction?.message?.instructions || []), ...((tx.meta.innerInstructions || []).flatMap(i => i.instructions || []))];
          const tip = ixs.some(ix => ix.parsed?.type === "transfer" && JITO_TIPS.has(ix.parsed.info?.destination));
          if (tip) tipped++;
          if (tip || fee >= 20000) paying++;
          const si = keys.findIndex(k => k.signer);
          if (si >= 0 && tx.meta.preBalances && tx.meta.postBalances) volLamports += Math.abs((tx.meta.postBalances[si] || 0) - (tx.meta.preBalances[si] || 0));
        }
        let delta = 0;
        for (const b of post) {
          if (b.mint !== mint || !b.owner) continue;
          if (b.owner !== signer) continue;
          const before = pre.find(p => p.accountIndex === b.accountIndex);
          delta += Number(b.uiTokenAmount?.uiAmount || 0) - Number(before?.uiTokenAmount?.uiAmount || 0);
        }
        if (delta > 0) { buys++; if (!firstBuy.has(signer)) firstBuy.set(signer, { slot: tx.slot, at: tx.blockTime || null }); buyers.set(signer, (buyers.get(signer) || 0) + delta); slots.set(tx.slot, (slots.get(tx.slot) || 0) + 1); if (creator && signer === creator) devBuy += delta; }
        else if (delta < 0) sells++;
      }
      out.sampled = txs.filter(t => t?.meta).length - noise; out.noise = noise;
      if (feeTxs >= 15) {
        const sol = feeLamports / 1e9, vol = volLamports / 1e9;
        out.fees = { window: out.sampleWindow, sol: Math.round(sol * 1e4) / 1e4, perTx: feeLamports / feeTxs / 1e9, payingPct: Math.round((paying / feeTxs) * 100), tipPct: Math.round((tipped / feeTxs) * 100), volumeSol: Math.round(vol * 100) / 100, perVolumePct: vol > 0 ? Math.round((sol / vol) * 1000) / 10 : null, sampled: feeTxs };
        if (out.reachedCreation) noteLaunchFees(out.fees.payingPct);
      }
      if (out.sampled >= 10 && !out.reachedCreation) { out.recentBuyers = buyers.size; out.recentBuyRatio = buys + sells ? buys / (buys + sells) : null; }
      if (out.sampled >= 10 && out.reachedCreation) {   // a rate-limited RPC returns a handful or nothing: then nothing is claimed
        const bought = [...buyers.values()].reduce((a, b) => a + b, 0) || 1;
        out.uniqueBuyers = buyers.size;
        out.earlyBuyers = Object.fromEntries(buyers);        // wallet -> tokens bought in the launch
        out.earlyBuys = Object.fromEntries(firstBuy);        // wallet -> { slot, at } of its first launch buy
        out.buyRatio = buys + sells ? buys / (buys + sells) : null;
        // bundles and snipers only mean something on the first transactions: when the creation
        // was not reached, the sample is the middle of the token's life and says nothing of them
        if (out.reachedCreation) {
          const crowded = [...slots.values()].filter(n => n >= 3).reduce((a, b) => a + b, 0);
          out.bundlePct = buys ? (crowded / buys) * 100 : null;
          const firstFive = [...buyers.values()].slice(0, 5).reduce((a, b) => a + b, 0);
          out.sniperPct = (firstFive / bought) * 100;
          out.devPct = supply ? (devBuy / supply) * 100 : null;
        }
      }
    }
    out.ok = true;
  } catch (error) {
    out.error = String(error.message || error).slice(0, 120);
  }
  out.ms = Date.now() - started;
  return out;
}

// Live holders, counted on chain: every token account of the mint with a non-zero balance.
// The indexers lag minutes behind a launch; the chain does not. Not on the public RPC.
// The holder count, counted on the chain: every token account of the mint with a balance.
// The mint's own program is read first (pump.fun launches are Token-2022 now, and a query
// under the wrong program answers an empty list), and an empty list is "unknown", never 0:
// a traded token always has holders. The caller shows nothing rather than a wrong number.
const holdersCache = new Map();    // mint -> { at, value }
const holdersInflight = new Map(); // mint -> promise
// a holder count learned elsewhere (the deep read's full account list) is kept for everyone
export function rememberHolders(mint, value) { if (value?.holders > 0) holdersCache.set(mint, { at: Date.now(), value }); if (holdersCache.size > 500) holdersCache.delete(holdersCache.keys().next().value); }
export async function countHolders(mint, program = null, { timeout = 6000, maxAgeMs = 60000 } = {}) {
  if (PUBLIC_RPC) return null;
  const hit = holdersCache.get(mint); if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
  if (holdersInflight.has(mint)) return holdersInflight.get(mint);
  const p = countHoldersNow(mint, program, { timeout }).then(v => { if (v) rememberHolders(mint, v); return v; }).finally(() => holdersInflight.delete(mint));
  holdersInflight.set(mint, p);
  return p;
}
async function countHoldersNow(mint, program, { timeout }) {
  const started = Date.now();
  try {
    if (!program || program === TOKEN_PROGRAM) {
      const info = await rpc("getAccountInfo", [mint, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], { timeout: Math.min(1500, timeout) }).catch(() => null);
      if (info?.value?.owner) program = info.value.owner;
    }
    if (!program) return null;
    const filters = [...(program === TOKEN_PROGRAM ? [{ dataSize: 165 }] : []), { memcmp: { offset: 0, bytes: mint } }];
    const accounts = await rpc("getProgramAccounts", [program, { encoding: "base64", dataSlice: { offset: 64, length: 8 }, filters, commitment: "confirmed" }], { timeout: timeout - (Date.now() - started) });
    if (!Array.isArray(accounts) || !accounts.length) return null;
    let holders = 0;
    for (const a of accounts) { try { if (Buffer.from(a.account.data[0], "base64").readBigUInt64LE() > 0n) holders++; } catch { /* skip */ } }
    return holders > 0 ? { holders, accounts: accounts.length, program, ms: Date.now() - started, source: "on-chain" } : null;
  } catch { return null; }
}

export function lpSafety(rug, market, chain) {
  // pump.fun / bonk curves hold the liquidity in the program: safe until migration by design
  if (chain?.poolPct > 30 && (market?.dexId == null || /pump|bonk|launchlab/.test(market?.dexId || ""))) return true;
  if (rug?.lpLockedPct != null) return rug.lpLockedPct >= 80;
  return null;
}
export { KNOWN_POOLS, TOKEN_PROGRAM, TOKEN_2022 };
