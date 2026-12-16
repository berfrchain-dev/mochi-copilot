// Conduct: what the owner's own wallets do, read from their transactions, turned into evidence
// for the reputation (karma.js). Pure: no network. tracker.js feeds it parsed transactions.
//
// Clean evidence: closed trades on tokens the owner did not launch, weighted by size against the
// owner's own usual size (a hundred dust trades are not a hundred good deeds), a little more when
// held past a scalp. Win or lose does not matter: this is honesty, not skill.
//
// Dirty evidence, each one a pattern, never a single transfer:
//   self-snipe     a second linked wallet buys a token one of the owner's wallets launched, early
//   bundle-prep    a burst of SOL sent to new wallets just before a launch, against the owner's
//                  own usual pace of sending
//   consolidation  tokens arriving from a wallet the owner funded (side wallets feeding the main),
//                  heavier when it is the owner's own launch
//   cash-back      SOL coming back from a funded wallet within a day of an own launch
//   distribution   the owner's own launch sent out to wallets it does not hold
//   wash           two linked wallets on opposite sides of one token within a minute
//   churn          a round trip in under a minute for no real gain (volume and XP farming)
//   dump / rug     the launcher selling its own launch on its buyers within the first day; a rug
//                  when nearly all of it goes at a profit (severe: caps the reputation)
// Trades caught in a pattern are flagged by signature so they earn no XP.
//
// The time windows and the rug line below are priors, written once here. Every weight is a share
// or a ratio (of the position, of the owner's usual size, of the owner's usual pace), so the same
// rules read a 0.1 SOL trader and a 100 SOL trader alike.

export const CONDUCT = {
  scalpMs: 10 * 60e3,          // the tape's own scalp line (docs/WALLETS.md)
  earlyMs: 10 * 60e3,          // "early": within ten minutes of a launch (same doc)
  washPairMs: 60e3,
  churnMs: 60e3,
  prepWindowMs: 30 * 60e3,
  launchLifeMs: 24 * 3600e3,
  rug: { soldShare: 0.9, profit: 1.5 },
  swapMinSol: 0.0025,          // below this a SOL move is fees and rent, not a trade
  keep: { entries: 3000, trades: 300, outs: 600, sizes: 200, flags: 2000, seen: 6000 },
};

const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- a parsed transaction into events ----------
// tx: getTransaction(..., { encoding: "jsonParsed" }). linked: Set of the owner's addresses.
export function eventsOf(tx, signature, linked) {
  if (!tx?.meta || tx.meta.err) return [];
  const keys = (tx.transaction?.message?.accountKeys || []).map(k => k.pubkey || k);
  const at = (tx.blockTime || 0) * 1000, slot = tx.slot || 0, payer = keys[0];
  const base = { at, slot, sig: signature };
  const out = [];
  const ixs = [...(tx.transaction?.message?.instructions || []), ...(tx.meta.innerInstructions || []).flatMap(i => i.instructions || [])];
  for (const ix of ixs) {
    const p = ix.parsed;
    if (!p || typeof p !== "object") continue;
    if (ix.program === "system" && p.type === "transfer") {
      const { source, destination, lamports } = p.info || {};
      const sol = (lamports || 0) / 1e9;
      if (linked.has(source) && !linked.has(destination)) out.push({ ...base, kind: "sol-out", wallet: source, to: destination, sol });
      else if (linked.has(destination) && !linked.has(source)) out.push({ ...base, kind: "sol-in", wallet: destination, from: source, sol });
    }
    // a token launch paid by the owner; zero decimals is an NFT, and selling your own art is not a rug
    if ((ix.program === "spl-token" || ix.program === "spl-token-2022") && /^initializeMint2?$/.test(p.type) && linked.has(payer) && (p.info?.decimals ?? 6) > 0) {
      out.push({ ...base, kind: "create", wallet: payer, mint: p.info?.mint });
    }
  }
  // token balance changes per owner
  const deltas = new Map();
  const add = (b, sign) => {
    if (!b?.owner || !b.mint) return;
    const m = deltas.get(b.owner) || new Map();
    m.set(b.mint, (m.get(b.mint) || 0) + sign * Number(b.uiTokenAmount?.uiAmount || 0));
    deltas.set(b.owner, m);
  };
  for (const b of tx.meta.postTokenBalances || []) add(b, 1);
  for (const b of tx.meta.preTokenBalances || []) add(b, -1);
  const counterparty = (mint, wallet, sign) => {
    let best = null, size = 0;
    for (const [owner, m] of deltas) { if (owner === wallet) continue; const q = m.get(mint) || 0; if (Math.sign(q) === sign && Math.abs(q) > size) { best = owner; size = Math.abs(q); } }
    return best;
  };
  for (const wallet of linked) {
    const i = keys.indexOf(wallet);
    const m = deltas.get(wallet);
    if (i < 0 || !m) continue;
    const solDelta = (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9 + (i === 0 ? tx.meta.fee / 1e9 : 0);
    for (const [mint, qty] of m) {
      if (Math.abs(qty) < 1e-9) continue;
      if (qty > 0 && -solDelta > CONDUCT.swapMinSol) out.push({ ...base, kind: "swap", side: "buy", wallet, mint, qty, sol: -solDelta });
      else if (qty < 0 && solDelta > CONDUCT.swapMinSol) out.push({ ...base, kind: "swap", side: "sell", wallet, mint, qty: -qty, sol: solDelta });
      else if (qty > 0) out.push({ ...base, kind: "token-in", wallet, mint, qty, from: counterparty(mint, wallet, -1) });
      else out.push({ ...base, kind: "token-out", wallet, mint, qty: -qty, to: counterparty(mint, wallet, 1) });
    }
  }
  return out;
}

// ---------- the owner's model ----------
export class Conduct {
  constructor(saved = {}) {
    this.linked = new Set(saved.linked || []);
    this.entries = saved.entries || [];
    this.funded = saved.funded || {};          // address -> { sol, at } SOL the owner sent there
    this.launches = saved.launches || {};      // mint -> { at, wallet, buyQty, buySol, soldQty, soldSol, dumped, rugged }
    this.positions = saved.positions || {};    // wallet|mint -> { qty, cost, openedAt }
    this.trades = saved.trades || [];          // recent swaps, for wash pairs
    this.outs = saved.outs || [];              // recent sol-out { to, at }, for the funding pace
    this.sizes = saved.sizes || [];            // recent buy sizes in SOL
    this.holds = saved.holds || { w: 0, held: 0 };
    this.flags = saved.flags || {};            // signature -> pattern
    this.seen = new Set(saved.seen || []);
  }
  toJSON() {
    const k = CONDUCT.keep;
    return { linked: [...this.linked], entries: this.entries.slice(-k.entries), funded: this.funded, launches: this.launches, positions: this.positions,
      trades: this.trades.slice(-k.trades), outs: this.outs.slice(-k.outs), sizes: this.sizes.slice(-k.sizes), holds: this.holds,
      flags: Object.fromEntries(Object.entries(this.flags).slice(-k.flags)), seen: [...this.seen].slice(-k.seen) };
  }
  link(addresses) { this.linked = new Set(addresses); }

  entry(kind, side, w, text, e, extra = {}) {
    this.entries.push({ at: e.at, kind, side, w: Math.round(w * 1000) / 1000, text, sig: e.sig, ...extra });
    if (this.entries.length > CONDUCT.keep.entries * 1.2) this.entries = this.entries.slice(-CONDUCT.keep.entries);
  }
  flag(sig, kind) { if (sig) this.flags[sig] = kind; }
  flagFor(sig) { return this.flags[sig] || null; }

  // one transaction's events; a signature is only ever read once
  ingest(events, signature) {
    if (signature) { if (this.seen.has(signature)) return; this.seen.add(signature); }
    for (const e of [...events].sort((a, b) => a.at - b.at)) this[`on_${e.kind.replace("-", "_")}`]?.(e);
  }

  on_sol_out(e) {
    const f = this.funded[e.to] || { sol: 0, at: e.at };
    f.sol += e.sol; f.at = e.at; this.funded[e.to] = f;
    this.outs.push({ to: e.to, at: e.at });
  }
  on_sol_in(e) {
    if (!this.funded[e.from]) return;
    const recent = Object.values(this.launches).some(l => e.at - l.at >= 0 && e.at - l.at <= CONDUCT.launchLifeMs);
    if (recent) this.entry("cash-back", "dirty", clamp(e.sol / (this.funded[e.from].sol || e.sol), 0.25, 2), `${e.sol.toFixed(2)} SOL came back from a wallet you funded, right after a launch`, e);
  }
  on_create(e) {
    if (!e.mint || this.launches[e.mint]) return;
    this.launches[e.mint] = { at: e.at, wallet: e.wallet, buyQty: 0, buySol: 0, soldQty: 0, soldSol: 0, dumped: false, rugged: false };
    // a funding burst right before the launch, against the owner's own pace
    const recent = new Set(this.outs.filter(o => o.at <= e.at && e.at - o.at <= CONDUCT.prepWindowMs).map(o => o.to));
    if (recent.size >= 3) {
      const span = Math.max(CONDUCT.prepWindowMs, (this.outs.at(-1)?.at || e.at) - (this.outs[0]?.at || e.at));
      const pace = (new Set(this.outs.map(o => o.to)).size / span) * CONDUCT.prepWindowMs;   // usual new recipients per window
      const ratio = recent.size / (pace + 1);
      if (ratio >= 2) this.entry("bundle-prep", "dirty", Math.min(3, Math.log2(ratio)), `${recent.size} wallets funded in the 30 minutes before launching a token`, e, { mint: e.mint });
    }
  }
  on_token_in(e) {
    const own = this.launches[e.mint];
    if (own && e.wallet === own.wallet) own.buyQty += e.qty;
    if (!e.from || this.linked.has(e.from) || !this.funded[e.from]) return;
    const pos = this.positions[`${e.wallet}|${e.mint}`];
    const share = e.qty / ((pos?.qty || 0) + e.qty);
    this.entry("consolidation", "dirty", (own ? 3 : 1) * Math.max(0.25, share), own ? "your launch came back to you from a wallet you funded" : "tokens moved into your wallet from a wallet you funded", e, { mint: e.mint });
  }
  on_token_out(e) {
    const own = this.launches[e.mint];
    if (!own || !e.to || this.linked.has(e.to)) return;
    const held = own.buyQty || e.qty;
    this.entry("distribution", "dirty", clamp(e.qty / held, 0.1, 1), "your own launch was sent out to other wallets", e, { mint: e.mint });
  }
  on_swap(e) {
    const own = this.launches[e.mint];
    // two of your wallets on opposite sides of the same token within a minute
    const pair = this.trades.find(t => t.mint === e.mint && t.side !== e.side && t.wallet !== e.wallet && Math.abs(e.at - t.at) <= CONDUCT.washPairMs && !t.paired);
    if (pair) {
      pair.paired = true;
      this.entry("wash", "dirty", 1.5, "two of your wallets traded the same token against each other", e, { mint: e.mint });
      this.flag(e.sig, "wash"); this.flag(pair.sig, "wash");
    }
    this.trades.push({ mint: e.mint, side: e.side, wallet: e.wallet, at: e.at, sig: e.sig });
    if (this.trades.length > CONDUCT.keep.trades * 1.2) this.trades = this.trades.slice(-CONDUCT.keep.trades);
    if (e.side === "buy") this.buy(e, own); else this.sell(e, own);
  }
  buy(e, own) {
    if (own) {
      if (e.wallet === own.wallet) { own.buyQty += e.qty; own.buySol += e.sol; }
      else if (e.at - own.at <= CONDUCT.earlyMs) {
        this.entry("self-snipe", "dirty", 2, "another of your wallets sniped your own launch", e, { mint: e.mint });
        this.flag(e.sig, "self-snipe");
      }
    }
    const key = `${e.wallet}|${e.mint}`, p = this.positions[key] || { qty: 0, cost: 0, openedAt: e.at };
    if (p.qty <= 0) p.openedAt = e.at;
    p.qty += e.qty; p.cost += e.sol; this.positions[key] = p;
    this.sizes.push(e.sol); if (this.sizes.length > CONDUCT.keep.sizes * 1.2) this.sizes = this.sizes.slice(-CONDUCT.keep.sizes);
  }
  sell(e, own) {
    const key = `${e.wallet}|${e.mint}`, p = this.positions[key];
    if (own && this.linked.has(e.wallet)) {
      own.soldQty += e.qty; own.soldSol += e.sol;
      this.flag(e.sig, "own-launch");
      const life = e.at - own.at, share = own.soldQty / Math.max(own.buyQty, own.soldQty, 1e-9), profit = own.soldSol / Math.max(own.buySol, 0.01);
      if (life <= CONDUCT.launchLifeMs) {
        const serial = 1 + 0.25 * Object.values(this.launches).filter(l => l !== own && (l.dumped || l.rugged)).length;
        if (!own.dumped && share >= 0.5) {
          own.dumped = true;
          this.entry("dump", "dirty", share * clamp(Math.log2(1 + profit), 0.5, 3) * serial, `you dumped ${Math.round(share * 100)}% of your own launch on its buyers in its first day`, e, { mint: e.mint });
        }
        if (!own.rugged && share >= CONDUCT.rug.soldShare && profit >= CONDUCT.rug.profit) {
          own.rugged = true;
          this.entry("rug", "dirty", 4 * serial, `rug: your launch sold out at ${profit.toFixed(1)}x in its first day`, e, { mint: e.mint, severe: true });
        }
      }
    }
    if (!p) return;
    const share = Math.min(1, e.qty / Math.max(p.qty, 1e-9)), cost = p.cost * share;
    p.qty = Math.max(0, p.qty - e.qty); p.cost -= cost;
    const closed = p.qty <= 1e-9 || share >= 0.98;
    if (closed) delete this.positions[key];
    if (own || this.flags[e.sig]) return;
    const pnl = cost > 0 ? (e.sol - cost) / cost : 0, heldMs = e.at - p.openedAt;
    // a round trip in under a minute that made nothing: volume, not trading
    if (closed && heldMs < CONDUCT.churnMs && Math.abs(pnl) < 0.02) {
      this.entry("churn", "dirty", 0.3, "a round trip in under a minute for nothing: volume farming", e, { mint: e.mint });
      this.flag(e.sig, "churn");
      return;
    }
    if (!closed) return;
    const usual = median(this.sizes) || cost || 1;
    const w = clamp(cost / usual, 0.25, 2), held = heldMs >= CONDUCT.scalpMs;
    this.holds.w += w; if (held) this.holds.held += w;
    this.entry("trade", "clean", w * (held ? 1.3 : 1), held ? "a clean trade, held" : "a clean trade", e, { mint: e.mint });
  }

  // 0-1: how much of the clean trading was holding rather than scalping (smoothed toward 0.5)
  holder() { return Math.round(((this.holds.held + 1) / (this.holds.w + 2)) * 100) / 100; }
}
