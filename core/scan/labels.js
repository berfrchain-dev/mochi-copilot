// Who the big holders are, before anyone calls a concentration a risk. A top-10 share means
// "one hand can dump" only when the holders are hands that trade. Not counted as that:
//   pool     the liquidity itself (an AMM / bonding curve, or a token account owned by a program)
//   locker   locked tokens (RugCheck's LOCKER accounts)
//   exchange custody that holds a fortune in SOL (tens of thousands): a CEX hot / deposit wallet
//   cold     a wallet that has never signed a transaction: tokens parked by transfer (custody,
//            a treasury, an exchange cold wallet); it cannot sell without moving first
// And named: a wallet the owner's book knows (a KOL, a tracked trader) is a person with a name,
// said as such ("ANSEM holds 9%"), never as an anonymous whale.
//
// Labels are learned once per wallet and kept a day: the chain is asked one batched question
// for the owners' accounts, and one tiny question per large holder for a signature.
import { rpc } from "./chain.js";

const SYSTEM = "11111111111111111111111111111111";
const EXCHANGE_SOL = 20000;          // SOL on the owner: custody, not a trader
const BIG_HOLDER_PCT = 2;            // only holders this big get the signature check
const TTL = 24 * 3600000;
const cache = new Map();             // owner -> { at, label }

export const NOT_A_HAND = new Set(["pool", "locker", "exchange", "cold"]);

function fromKnown(known, owner, account) {
  const k = known?.[owner] || known?.[account] || null;
  if (!k) return null;
  if (k.type === "AMM" || /pump|raydium|meteora|orca|amm|pool|bonding|curve/i.test(k.name || "")) return { kind: "pool", name: k.name || "pool", why: "RugCheck" };
  if (k.type === "LOCKER" || /lock/i.test(k.name || "")) return { kind: "locker", name: k.name || "locker", why: "RugCheck" };
  if (/exchange|binance|coinbase|okx|bybit|kraken|mexc|gate|kucoin|bitget|htx|cex/i.test(k.name || "")) return { kind: "exchange", name: k.name, why: "RugCheck" };
  return null;
}
function fromBook(book, owner) {
  const w = book?.who?.(owner);
  if (!w) return null;
  if (w.tags?.includes("exchange")) return { kind: "exchange", name: w.name || "exchange", why: "book" };
  if (w.tags?.includes("vanish")) return { kind: "exchange", name: w.name || "Vanish custody (private trades)", why: "book" };
  if (w.name) return { kind: "person", name: w.name, tags: w.tags || [], why: "book" };
  return null;
}

// holders: [{ owner, account?, pct }] (pct of supply, any basis). Returns Map owner -> label | null.
export async function labelHolders(holders, { known = null, book = null, timeout = 1500 } = {}) {
  const out = new Map(), ask = [];
  const now = Date.now();
  for (const h of holders) {
    if (!h?.owner) continue;
    const quick = fromKnown(known, h.owner, h.account) || fromBook(book, h.owner);
    if (quick) { out.set(h.owner, quick); continue; }
    const hit = cache.get(h.owner);
    if (hit && now - hit.at < TTL) { out.set(h.owner, hit.label); continue; }
    ask.push(h);
  }
  if (!ask.length) return out;
  const deadline = new Promise(r => setTimeout(() => r(null), timeout));
  const work = (async () => {
    // one batched read: who owns each wallet (a program = a pool / vault PDA) and how much SOL it has
    const infos = await rpc("getMultipleAccounts", [ask.map(h => h.owner), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], { timeout }).catch(() => null);
    const vals = infos?.value || [];
    const big = [];
    ask.forEach((h, i) => {
      const v = vals[i];
      let label = null;
      if (v && v.owner && v.owner !== SYSTEM) label = { kind: "pool", name: "program-owned account", why: "owner is a program" };
      else if (v && v.lamports >= EXCHANGE_SOL * 1e9) label = { kind: "exchange", name: `custody (${Math.round(v.lamports / 1e9).toLocaleString("en-US")} SOL)`, why: "SOL balance" };
      if (label) { out.set(h.owner, label); cache.set(h.owner, { at: now, label }); }
      else if ((h.pct || 0) >= BIG_HOLDER_PCT) big.push(h);
      else { out.set(h.owner, null); cache.set(h.owner, { at: now, label: null }); }
    });
    // a big holder that never signed anything holds tokens it was sent: parked, not trading
    await Promise.all(big.slice(0, 6).map(async h => {
      const sigs = await rpc("getSignaturesForAddress", [h.owner, { limit: 1 }], { timeout }).catch(() => undefined);
      const label = Array.isArray(sigs) && sigs.length === 0 ? { kind: "cold", name: "never-signed wallet (custody / cold)", why: "no signatures" } : null;
      out.set(h.owner, label);
      if (sigs !== undefined) cache.set(h.owner, { at: now, label });
    }));
  })();
  await Promise.race([work, deadline]);
  if (cache.size > 5000) for (const k of [...cache.keys()].slice(0, 1000)) cache.delete(k);
  return out;
}

// The concentration that matters: the top-N share of the float held by hands that trade, with
// the parked / pooled / custodied shares named apart and the known people named.
export function tradeableConcentration(holders, labels, { n = 10 } = {}) {
  const parked = [], named = [], hands = [];
  for (const h of holders) {
    const l = labels.get(h.owner) || null;
    const row = { ...h, label: l };
    if (l && NOT_A_HAND.has(l.kind)) parked.push(row);
    else { if (l?.kind === "person") named.push(row); hands.push(row); }
  }
  const parkedPct = parked.reduce((s, h) => s + (h.pct || 0), 0);
  const float = Math.max(1, 100 - parkedPct);
  const topN = hands.slice(0, n).reduce((s, h) => s + (h.pct || 0), 0);
  const namedPct = named.filter(h => hands.slice(0, n).includes(h)).reduce((s, h) => s + (h.pct || 0), 0);
  return {
    top10Pct: Math.min(100, (topN / float) * 100),
    anonTop10Pct: Math.min(100, (Math.max(0, topN - namedPct) / float) * 100),
    topHolderPct: Math.min(100, ((hands[0]?.pct || 0) / float) * 100),
    parked: parked.map(h => ({ owner: h.owner, pct: Math.round((h.pct || 0) * 10) / 10, kind: h.label.kind, name: h.label.name })),
    named: named.slice(0, 5).map(h => ({ owner: h.owner, pct: Math.round((h.pct || 0) * 10) / 10, name: h.label.name, tags: h.label.tags || [] })),
    parkedPct: Math.round(parkedPct * 10) / 10,
    hands,
  };
}
