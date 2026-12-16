// Your wallet, watched: every new transaction is read for SOL and token deltas, buys and sells
// are paired per mint, and a closed position becomes a meal (PnL > 0) or a pain (PnL < 0).
// Approximate by design (fees and partial exits are prorated), fast enough to feel immediate.
import { rpc } from "../scan/chain.js";
import { WSOL } from "../solana/consts.js";

export class WalletWatcher {
  // onTx(tx, signature) sees every new transaction before it is read for trades (conduct)
  constructor({ address, onTrade, onTx = null, log = console.log, every = 8000 }) {
    this.address = address; this.onTrade = onTrade; this.onTx = onTx; this.log = log; this.every = every;
    this.lastSignature = null; this.timer = null; this.positions = new Map(); // mint -> {qty, costSol, proceedsSol, openedAt}
    this.primed = false;
  }
  start() { if (!this.address) return; this.stop(); this.tick(); this.timer = setInterval(() => this.tick(), this.every); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async tick() {
    try {
      const sigs = await rpc("getSignaturesForAddress", [this.address, { limit: 15, commitment: "confirmed" }], { timeout: 5000 });
      if (!Array.isArray(sigs) || !sigs.length) return;
      if (!this.primed) { this.lastSignature = sigs[0].signature; this.primed = true; this.log("[wallet] watching", this.address.slice(0, 6) + "…"); return; }
      const fresh = [];
      for (const s of sigs) { if (s.signature === this.lastSignature) break; if (!s.err) fresh.push(s); }
      if (!fresh.length) return;
      for (const s of fresh.reverse()) {
        const tx = await rpc("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" }], { timeout: 6000 }).catch(() => null);
        if (!tx) { this.log(`[wallet] could not read ${s.signature.slice(0, 8)}…, retrying next tick`); break; }   // the cursor stays: a failed read is retried, never skipped
        try { this.onTx?.(tx, s.signature); } catch (error) { this.log("[wallet] onTx", error.message || error); }
        this.read(tx, s.signature);
        this.lastSignature = s.signature;
      }
    } catch (error) { this.log("[wallet]", error.message || error); }
  }

  read(tx, signature) {
    const keys = tx.transaction?.message?.accountKeys || [];
    const me = keys.findIndex(k => (k.pubkey || k) === this.address);
    if (me < 0 || !tx.meta) return;
    const solDelta = (tx.meta.postBalances[me] - tx.meta.preBalances[me]) / 1e9 + (me === 0 ? tx.meta.fee / 1e9 : 0);
    const deltas = new Map();
    const owned = b => b.owner === this.address && b.mint !== WSOL;
    for (const b of tx.meta.postTokenBalances || []) if (owned(b)) deltas.set(b.mint, (deltas.get(b.mint) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
    for (const b of tx.meta.preTokenBalances || []) if (owned(b)) deltas.set(b.mint, (deltas.get(b.mint) || 0) - Number(b.uiTokenAmount?.uiAmount || 0));
    for (const [mint, qty] of deltas) {
      if (Math.abs(qty) < 1e-9) continue;
      const pos = this.positions.get(mint) || { qty: 0, costSol: 0, proceedsSol: 0, openedAt: Date.now() };
      if (qty > 0 && solDelta < 0) {
        pos.qty += qty; pos.costSol += -solDelta; pos.inSol = (pos.inSol || 0) + -solDelta; pos.boughtQty = (pos.boughtQty || 0) + qty; if (pos.qty === qty) { pos.openedAt = Date.now(); pos.inSol = -solDelta; pos.proceedsSol = 0; pos.initialsOut = false; pos.boughtQty = qty; }
        this.positions.set(mint, pos);
        this.onTrade({ side: "buy", mint, qty, sol: -solDelta, signature, position: { ...pos } });
      } else if (qty < 0 && solDelta > 0) {
        const sold = -qty, had = pos.qty || sold;
        const share = Math.min(1, sold / had);
        const portion = pos.boughtQty ? Math.min(1, sold / pos.boughtQty) : share;   // of the whole position, for XP
        const cost = pos.costSol * share;
        pos.qty = Math.max(0, pos.qty - sold); pos.costSol -= cost; pos.proceedsSol += solDelta;
        const pnlSol = solDelta - cost, pnlPct = cost > 0 ? (pnlSol / cost) * 100 : 0;
        const closed = pos.qty <= had * 0.02;
        // the initials: what went in has come back out while tokens are still held (a free ride from here)
        const initials = !closed && !pos.initialsOut && (pos.inSol || 0) > 0 && pos.proceedsSol >= pos.inSol;
        if (initials) pos.initialsOut = true;
        if (closed) this.positions.delete(mint); else this.positions.set(mint, pos);
        this.onTrade({ side: "sell", mint, qty: sold, sol: solDelta, pnlSol, pnlPct, portion, costKnown: cost > 0, closed, initials, leftPct: had > 0 ? Math.round((pos.qty / had) * 100) : 0, signature, heldMs: Date.now() - pos.openedAt });
      }
    }
  }
}
