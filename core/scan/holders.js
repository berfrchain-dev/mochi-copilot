// The holder map: who holds the token now, as a bubble map would show it, and whether the
// wallets that bought the first transactions are still in. On a token minutes old the launch
// (first 150 tx: buyers, bundles, snipers) is the story. On an older one those wallets may be
// long gone, so the map takes over: the pool's share, the top holders, the linked clusters
// (wallets tied by transfers, how much they hold and how much they already sold), and the
// share of the early buy that is still held.
import { rpc, rpcBatch, PUBLIC_RPC } from "./chain.js";
import { TOKEN_PROGRAM, TOKEN_2022 } from "../solana/consts.js";
import { labelHolders, tradeableConcentration } from "./labels.js";

export const MATURE_AFTER_SECONDS = 20 * 60;
export const MATURE_AFTER_TXS = 400;

export function isMature(record) {
  const age = record.market?.ageSeconds ?? (record.jup?.createdAt ? (Date.now() - record.jup.createdAt) / 1000 : null);
  return (age != null && age >= MATURE_AFTER_SECONDS) || (record.chain?.txCount || 0) >= MATURE_AFTER_TXS;
}

// what the early buyers still hold, as a share of what they bought (private RPC: ~1 call)
async function earlyStillIn(mint, program, earlyBuyers, decimals, budget) {
  const buyers = Object.entries(earlyBuyers || {}).sort((a, b) => b[1] - a[1]).slice(0, PUBLIC_RPC ? 5 : 25);
  if (!buyers.length) return null;
  const calls = buyers.map(([owner]) => ["getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]]);
  let results;
  try { results = PUBLIC_RPC ? await Promise.all(calls.map(c => rpc(...c, { timeout: budget }).catch(() => null))) : await rpcBatch(calls, { timeout: budget }); }
  catch { return null; }
  let bought = 0, held = 0, walletsIn = 0;
  buyers.forEach(([owner, amount], i) => {
    bought += amount;
    const now = (results[i]?.value || []).reduce((s, a) => s + Number(a.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
    held += Math.min(now, amount);
    if (now >= amount * 0.2) walletsIn++;
  });
  return { stillInPct: bought ? Math.min(100, (held / bought) * 100) : null, walletsIn, walletsChecked: buyers.length };
}

export async function holderMap(record, { budget = 2500, book = null } = {}) {
  const started = Date.now();
  const rug = record.rug?.ok ? record.rug : null, chain = record.chain?.ok ? record.chain : null;
  const out = { ok: false, mature: isMature(record), ms: 0 };
  try {
    if (rug?.topHolders?.length) {
      const known = rug.knownAccounts || {};
      // who the big holders are first: pools, lockers, exchanges and parked custody are not hands
      // that dump; a wallet from the owner's book is a named person (a KOL holding is narrative)
      const holders = rug.topHolders.slice(0, 20).map(h => ({ owner: h.owner, account: h.address, pct: h.pct || 0, insider: !!h.insider }));
      const labels = await labelHolders(holders, { known, book, timeout: Math.min(1500, Math.max(400, budget - 800)) });
      const conc = tradeableConcentration(holders, labels);
      const people = conc.hands;
      out.poolPct = conc.parked.filter(p => p.kind === "pool").reduce((s, p) => s + p.pct, 0);
      out.parked = conc.parked; out.parkedPct = conc.parkedPct; out.named = conc.named;
      const circ = Math.max(1, 100 - conc.parkedPct);
      out.top10Pct = conc.top10Pct; out.anonTop10Pct = conc.anonTop10Pct;
      out.topHolderPct = conc.topHolderPct;
      out.insiderTopPct = Math.min(100, people.filter(h => h.insider).reduce((s, h) => s + (h.pct || 0), 0) / circ * 100);
      out.devInTop = !!record.token?.creator && people.some(h => h.owner === record.token.creator);
      out.topHolders = people.slice(0, 10).map(h => ({ owner: h.owner, pct: Math.round(((h.pct || 0) / circ) * 1000) / 10, insider: !!h.insider, early: !!(chain?.earlyBuyers && chain.earlyBuyers[h.owner]), dev: h.owner === record.token?.creator }));
    }
    const nets = rug?.insiderNetworks || [];
    const supply = chain?.supply || null;
    if (nets.length) {
      const dec = chain?.decimals ?? 6;
      const raw = v => Number(v || 0) / 10 ** dec;
      const holding = nets.reduce((s, n) => s + raw(n.currentHolding), 0), bought = nets.reduce((s, n) => s + raw(n.tokenAmount), 0);
      out.clusters = { count: nets.length, wallets: nets.reduce((s, n) => s + (n.size || 0), 0), activeWallets: nets.reduce((s, n) => s + (n.activeAccounts || 0), 0), supplyPct: supply ? Math.min(100, (holding / supply) * 100) : null, soldPct: bought ? Math.max(0, (1 - holding / bought) * 100) : null };
    } else out.clusters = { count: rug?.insiders || 0, wallets: 0, supplyPct: null, soldPct: null };
    // the early buyers: only worth a check on a mature token, and only when the launch was sampled
    if (out.mature && chain?.earlyBuyers && Object.keys(chain.earlyBuyers).length) {
      const left = budget - (Date.now() - started);
      if (left > 500) out.early = await earlyStillIn(record.token.mint, chain.program === TOKEN_2022 ? TOKEN_2022 : TOKEN_PROGRAM, chain.earlyBuyers, chain.decimals, left);
    }
    out.ok = !!(out.topHolders || out.clusters);
  } catch (error) { out.error = String(error.message || error).slice(0, 100); }
  out.ms = Date.now() - started;
  return out;
}
