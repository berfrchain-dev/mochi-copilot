// One transaction of a token, read as what it is: a trade, a wallet-to-wallet transfer, or tokens
// going in and out of custody. The tape used to look only at the first signer and only at SOL,
// which broke three ways on 2026-10-10 ($SCAT, a Raydium CPMM pool quoted in another token):
//   - a buy paid in USDC (or any token) moved tokens from the pool to the signer with no SOL out:
//     it was read as "received from another wallet", and a sell as "moved to another wallet".
//     The pool's authority then looked like a main wallet fed by its sides: fake feeds, fake
//     RUG SETUP, fake "fed by transfers" in the wallet book.
//   - a relayed trade (DFlow, routers, private execution) has a fee payer that is not the trader:
//     the first signer moved nothing and the trade vanished.
//   - private execution (Vanish, offered inside Axiom) signs every trade with a fresh one-time
//     wallet and parks the tokens in Vanish's own trading accounts: neither is a person.
//
// How a trade is told from a transfer: the liquidity of a pool sits in accounts owned by a
// program (a PDA, an address off the ed25519 curve); a person's tokens sit in a wallet (on the
// curve). Tokens of this mint that went into or out of a PDA in the same transaction are a swap,
// whoever signed it. Tokens that went only between wallets are a transfer. The trader is the
// wallet whose balance of the mint moved the most; the size is what that wallet paid or got,
// in SOL, wrapped SOL or a dollar stablecoin; when it paid in anything else the size is the
// tokens' worth at the current price, marked as an estimate.
//
// Vanish (docs: core.vanish.trade): users deposit into Vanish; each trade runs through a
// single-use wallet funded from Vanish's trading accounts, and the bought tokens are spread over
// 1 to 9 of those accounts (more than one when the buy is over 0.5% of supply). Withdrawals go
// back to the user's deposit wallet. On chain: program vanshF62…, every transaction co-signed by
// the operator BxEpKHc9…, SOL from accounts owned by the program. The addresses below are the
// ones seen on chain up to 2026-09-20; an address the owner's book tags "vanish" counts too.
import { b58decode } from "./chain.js";
import { WSOL, JITO_TIPS } from "../solana/consts.js";

export const VANISH_PROGRAM = "vanshF62ku4jVVdf8DS47SXuJC1rq8qokGSANAomhey";
const VANISH_KEYS = new Set([
  VANISH_PROGRAM,
  "BxEpKHc9MhTNNNL3m9hHufb4sbHqVzZ1wm7Yt8BMeJDD",   // operator: co-signs every Vanish transaction
  "37p56C7BLiMyG2jEa7zTNSewj94C34SuFEnxnRZ87kWw",   // trading account (funds the one-time wallets)
  "2bxLnNUgnbf7d4CX4sfdY2YoJkKirNc5FHE6awRwKKYY",   // trading account
  "7ozoNcVqgptbAUHjLR1vNHgEfKiE5aYufStEHzJhxKeG",   // deposit account (holds the users' tokens)
]);
export const isVanish = address => VANISH_KEYS.has(address);
// dollars on Solana: a trade paid with them is sized in SOL at the SOL price
export const STABLES = new Map([
  ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC"],
  ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "USDT"],
  ["USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", "USD1"],
  ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", "PYUSD"],
  ["CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH", "CASH"],
]);

// --- ed25519: an address on the curve is a keypair (a wallet); off it, a program address (PDA)
const P = (1n << 255n) - 19n;
const mod = a => ((a % P) + P) % P;
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
const D = mod(-121665n * pow(121666n, P - 2n));
const curveCache = new Map();
export function onCurve(address) {
  if (curveCache.has(address)) return curveCache.get(address);
  let on = true;
  try {
    const bytes = b58decode(address).slice(-32);
    if (bytes.length === 32) {
      let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
      y &= (1n << 255n) - 1n;
      if (y >= P) on = false;
      else {
        const y2 = (y * y) % P, x2 = (mod(y2 - 1n) * pow(mod(D * y2 + 1n), P - 2n)) % P;
        on = x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
      }
    }
  } catch { on = true; }
  curveCache.set(address, on); if (curveCache.size > 20000) curveCache.delete(curveCache.keys().next().value);
  return on;
}

// The SOL price of one token. DexScreener's priceNative is in the pair's quote token, which is
// SOL only when the pair is quoted in SOL: on a USDC pair it is dollars, on a token pair it is
// that token. The $SCAT alert read 9.2M tokens × a price in its quote token as 4,247 SOL.
export const solQuoted = m => !!m && (m.quoteAddress === WSOL || (!m.quoteAddress && /^W?SOL$/i.test(m.quoteSymbol || "")));
export function solUsdOf(market, pulseSolUsd = null) {
  if (pulseSolUsd > 0) return pulseSolUsd;
  return solQuoted(market) && market.priceUsd > 0 && market.priceNative > 0 ? market.priceUsd / market.priceNative : 0;
}
export function priceSolOf({ market = null, focus = null, solUsd = 0 } = {}) {
  const usd = focus?.priceUsd || market?.priceUsd || 0;
  if (usd > 0 && solUsd > 0) return usd / solUsd;
  return solQuoted(market) && market.priceNative > 0 ? market.priceNative : null;
}

const EPS = 1e-9;
const ui = b => Number(b?.uiTokenAmount?.uiAmount ?? b?.uiTokenAmount?.uiAmountString ?? 0) || 0;

// tx: a jsonParsed transaction. Returns null when no hand moved this mint, else
// { signer (the trader), kind: buy | sell | move | receive | transfer | custody, tokens, sol,
//   payer (the fee payer), relayed, private ("vanish"), estimated, paidIn, split, to, from, tip, fee }
export function readTrade(tx, mint, { solUsd = 0, priceSol = null, isCustody = null } = {}) {
  if (!tx?.meta || tx.meta.err) return null;
  const keys = tx.transaction?.message?.accountKeys || [];
  const signers = keys.filter(k => k.signer).map(k => k.pubkey);
  if (!signers.length) return null;
  const pre = tx.meta.preTokenBalances || [], post = tx.meta.postTokenBalances || [];
  // what each owner gained or lost: of this mint, and of everything else
  const tok = new Map(), other = new Map();
  for (const i of new Set([...pre, ...post].map(b => b.accountIndex))) {
    const a = pre.find(b => b.accountIndex === i), b = post.find(x => x.accountIndex === i), any = a || b;
    if (!any?.owner) continue;
    const d = ui(b) - ui(a); if (Math.abs(d) < EPS) continue;
    if (any.mint === mint) tok.set(any.owner, (tok.get(any.owner) || 0) + d);
    else { if (!other.has(any.owner)) other.set(any.owner, new Map()); const m = other.get(any.owner); m.set(any.mint, (m.get(any.mint) || 0) + d); }
  }
  if (!tok.size) return null;
  // SOL per address, the fee given back to the payer: a trade's size is what was swapped
  const lam = new Map();
  keys.forEach((k, i) => { const d = ((tx.meta.postBalances?.[i] ?? 0) - (tx.meta.preBalances?.[i] ?? 0) + (i === 0 ? tx.meta.fee || 0 : 0)) / 1e9; if (Math.abs(d) > EPS) lam.set(k.pubkey, d); });
  // an owner's change in value, in SOL (lamports, wrapped SOL, dollars at the SOL price)
  const valueOf = owner => {
    let v = lam.get(owner) || 0, priced = Math.abs(v) >= 0.0005, via = null;
    for (const [m, d] of other.get(owner) || []) {
      if (m === WSOL) { v += d; priced = true; }
      else if (STABLES.has(m)) { if (solUsd > 0) { v += d / solUsd; priced = true; } via = STABLES.get(m); }
    }
    return { v, priced, via };
  };
  const vanish = keys.some(k => VANISH_KEYS.has(k.pubkey));
  const custody = o => VANISH_KEYS.has(o) || !!isCustody?.(o);
  // pools: program accounts that are not known custody; hands: everyone else
  const movers = [...tok.entries()];
  const poolSet = new Set(movers.filter(([o]) => !onCurve(o) && !custody(o)).map(([o]) => o));
  const hands = movers.filter(([o]) => !poolSet.has(o));
  if (!hands.length) return null;   // only program accounts moved it: a route leg, a fee harvest, the pool's own bookkeeping
  const poolNet = movers.filter(([o]) => poolSet.has(o)).reduce((s, [, d]) => s + d, 0);
  const isSigner = o => signers.includes(o);
  const ixs = [...(tx.transaction?.message?.instructions || []), ...((tx.meta.innerInstructions || []).flatMap(i => i.instructions || []))];
  const tip = ixs.some(ix => ix.parsed?.type === "transfer" && JITO_TIPS.has(ix.parsed.info?.destination));
  const base = { fee: tx.meta.fee || 0, payer: signers[0], tip };

  if (Math.abs(poolNet) > EPS) {
    // a swap: the pool gave tokens (a buy) or took them (a sell)
    const buy = poolNet < 0, sign = buy ? 1 : -1;
    const same = hands.filter(([, d]) => d * sign > EPS).sort((a, b) => (b[1] - a[1]) * sign);
    if (!same.length) return null;
    // the trader: the hand that moved the most; a signer wins a near tie (it holds the keys)
    let [trader, d] = same[0];
    const s = same.find(([o, x]) => isSigner(o) && x * sign >= d * sign * 0.5); if (s) [trader, d] = s;
    const tokens = Math.abs(d), own = valueOf(trader);
    // got this token and another one while paying nothing: liquidity taken out of the pool, not a buy
    if (buy && own.v > -0.0005 && [...(other.get(trader) || [])].some(([m, x]) => x > EPS && m !== WSOL && !STABLES.has(m))) return null;
    let sol = Math.max(0, -sign * own.v), paidIn = own.via, estimated = false, relayed = !isSigner(trader);
    if (!own.priced || sol < 0.0005) {
      // someone else paid, or the proceeds went to someone else (a router, a private executor)
      let alt = 0;
      for (const o of new Set([...lam.keys(), ...other.keys()])) {
        if (o === trader || !onCurve(o) || custody(o)) continue;
        const x = valueOf(o); if (x.priced && -sign * x.v > 0) { alt += -sign * x.v; paidIn ||= x.via; }
      }
      if (alt >= 0.0005) { sol = alt; relayed = true; }
      else if (priceSol > 0) { sol = tokens * priceSol; estimated = true; }
    }
    return { ...base, signer: trader, kind: buy ? "buy" : "sell", tokens, sol, paidIn, estimated, relayed, private: vanish || custody(trader) ? "vanish" : null, split: same.length > 1 ? same.length : null };
  }
  // no pool in it: tokens went between hands. Into or out of custody (a Vanish deposit or
  // withdrawal) is not one wallet feeding another.
  const senders = hands.filter(([, x]) => x < 0).sort((a, b) => a[1] - b[1]), receivers = hands.filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]);
  const touchesCustody = vanish || hands.some(([o]) => custody(o));
  const mine = hands.find(([o]) => isSigner(o));
  if (touchesCustody) {
    const [o, x] = mine || receivers[0] || senders[0];
    return { ...base, signer: o, kind: "custody", tokens: Math.abs(x), sol: 0, private: "vanish", from: senders[0]?.[0] || null, to: receivers[0]?.[0] || null };
  }
  if (!mine) return { ...base, signer: signers[0], kind: "transfer", tokens: 0, sol: 0 };
  const [me, x] = mine;
  if (x < 0) return { ...base, signer: me, kind: "move", tokens: -x, sol: 0, to: receivers[0]?.[0] || null };
  return { ...base, signer: me, kind: "receive", tokens: x, sol: 0, from: senders[0]?.[0] || null };
}
