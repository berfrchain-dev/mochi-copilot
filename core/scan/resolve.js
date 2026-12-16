// An address read off the screen may be the mint, the pair / pool, or the pump.fun bonding
// curve (Axiom's /meme/<address> is the pair). This turns any of them into the mint, fast,
// and remembers the answer.
import { rpc } from "./chain.js";
import { dexscreener, pickPair } from "./market.js";
import { TOKEN_PROGRAM, TOKEN_2022, WSOL, B58 } from "../solana/consts.js";

const cache = new Map(); // id -> { mint, pair, how } | null
const inflight = new Map();

// assumeMint: the id came from a source that hands out mints (the catalog, Jupiter, the
// clipboard), so when every lookup fails it is still taken as the mint rather than dropped
// the first promise that answers with a value; null once every one of them answered with none
function firstAnswer(promises) {
  return new Promise(resolve => {
    let left = promises.length;
    for (const p of promises) p.then(v => { if (v) resolve(v); else if (--left === 0) resolve(null); }, () => { if (--left === 0) resolve(null); });
  });
}
export async function resolveMint(id, { assumeMint = false } = {}) {
  const hit = cache.get(id);
  if (hit) return hit;
  if (hit === null && cache.has(id) && !assumeMint) return null;
  if (inflight.has(id)) return inflight.get(id);
  const work = (async () => {
    let out = null;
    // a pump.fun / bonk mint carries its origin in the address
    if (/pump$|bonk$/.test(id)) out = { mint: id, pair: null, how: "suffix" };
    if (!out) {
      // DexScreener (an Axiom /meme/<id> is the pair, a GMGN /token/<id> the mint) and the chain
      // (a mint account, or the bonding curve / pool that holds the mint) are asked at the same
      // time: a token seconds old is not indexed yet, and the chain answers in ~300 ms
      const viaDex = (async () => {
        const [t, r] = await Promise.all([
          dexscreener.getJson(`${dexscreener.DEX}/latest/dex/tokens/${id}`, 1500),
          dexscreener.getJson(`${dexscreener.DEX}/latest/dex/pairs/solana/${id}`, 1500),
        ]);
        const asToken = pickPair(t?.pairs, id);
        if (asToken) return { mint: id, pair: asToken.pairAddress, how: "dex-token" };
        const pair = r?.pairs?.[0] || r?.pair;
        if (pair?.baseToken?.address) { const base = pair.baseToken.address === WSOL ? pair.quoteToken?.address : pair.baseToken.address; if (base) return { mint: base, pair: id, how: "dex-pair" }; }
        return null;
      })();
      const viaChain = (async () => {
        const info = await rpc("getAccountInfo", [id, { encoding: "jsonParsed" }], { timeout: 2500 }).catch(() => null);
        const parsed = info?.value?.data?.parsed;
        if (parsed?.type === "mint") return { mint: id, pair: null, how: "rpc-mint" };
        if (!info?.value) return null;
        // a pump.fun curve holds a Token-2022 mint now; a pool holds a classic one: both programs asked at once
        const held = await Promise.all([TOKEN_2022, TOKEN_PROGRAM].map(p => rpc("getTokenAccountsByOwner", [id, { programId: p }, { encoding: "jsonParsed" }], { timeout: 2500 }).catch(() => null)));
        const mint = held.flatMap(h => h?.value || []).map(a => a.account?.data?.parsed?.info?.mint).find(m => m && m !== WSOL);
        return mint ? { mint, pair: id, how: "rpc-holder" } : null;
      })();
      out = await firstAnswer([viaDex, viaChain]);
    }
    // nothing answered: a lookup that failed (DexScreener down, RPC slow) is not a verdict on
    // the address. A mint-shaped id from a mint source is the mint; otherwise the question
    // stays open and is asked again next time.
    if (!out && assumeMint && B58.test(id)) out = { mint: id, pair: null, how: "assumed" };
    if (out) { cache.set(id, out); if (cache.size > 5000) cache.delete(cache.keys().next().value); }
    return out;
  })();
  // ten seconds is the most a lock may wait: past that the caller gets nothing and asks again
  let late; const deadline = new Promise(r => { late = setTimeout(() => r(assumeMint && B58.test(id) ? { mint: id, pair: null, how: "assumed-late" } : null), 10000); });
  const p = Promise.race([work, deadline]).finally(() => clearTimeout(late));
  inflight.set(id, p);
  try { return await p; } finally { inflight.delete(id); }
}
