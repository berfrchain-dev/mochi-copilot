// Is the volume real? Organic flow is many wallets each trading a little and more of them
// buying than selling; wash is a few wallets churning; a bundle is one buyer wearing twenty
// wallets at launch. One number from 0 (fake) to 1 (organic), a word, and a line of reasons.
// A bundle is not a death sentence: when real traders pile in behind it, the risk can pay,
// and the card says so instead of hiding it.
export function organicScore(record) {
  // on a token minutes old the indexer's numbers are stale: only the chain and DexScreener count
  const j = record.jup?.ok && !record.jupStale ? record.jup : null, c = record.chain?.ok ? record.chain : null, g = record.rug?.ok ? record.rug : null, m = record.market?.ok ? record.market : null;
  const f = j?.flow5m || {};
  const parts = [], notes = [];
  let w = 0, s = 0;
  const add = (value, weight, note) => { if (value == null) return; s += value * weight; w += weight; parts.push([note, Math.round(value * 100)]); };
  if (j?.organicScore != null) add(Math.min(1, j.organicScore / 100), 0.3, "jupiter organic");
  // DexScreener's 5-minute buys and sells are near real time: the buy share and the pace
  if (m && (m.buys5m != null || m.sells5m != null)) {
    const b = m.buys5m || 0, sl = m.sells5m || 0, n = b + sl;
    if (n >= 5) { add(Math.max(0, Math.min(1, (b / n - 0.3) / 0.5)), 0.15, "buy share 5m"); if (sl > b * 1.5) notes.push(`${sl} sells vs ${b} buys in 5m`); }
  }
  // the launch sample: many distinct buyers for the transactions seen is organic
  if (c?.recentBuyers != null && c.sampled >= 15) { add(Math.max(0, Math.min(1, c.recentBuyers / c.sampled / 0.5)), 0.15, "distinct wallets now"); if (c.recentBuyers / c.sampled < 0.2) notes.push(`${c.recentBuyers} wallets behind the last ${c.sampled} txs (churn)`); }
  if (c?.uniqueBuyers != null && c.sampled >= 10) add(Math.max(0, Math.min(1, c.uniqueBuyers / c.sampled / 0.6)), 0.15, "distinct launch buyers");
  const trades = (f.buys || 0) + (f.sells || 0);
  if (f.traders != null && trades > 0) {
    const perTrader = trades / Math.max(1, f.traders);          // ~1-2 per trader is organic, 8+ is churn
    add(Math.max(0, Math.min(1, (6 - perTrader) / 5)), 0.2, "trades per trader");
    if (perTrader >= 6) notes.push(`${trades} trades by ${f.traders} wallets (churn)`);
  }
  if (f.traders != null && f.netBuyers != null && f.traders > 0) add(Math.max(0, Math.min(1, 0.5 + f.netBuyers / f.traders)), 0.15, "net buyers");
  if (c?.bundlePct != null) { add(1 - Math.min(1, c.bundlePct / 100), 0.15, "bundle"); if (c.bundlePct >= 25) notes.push(`bundled ${c.bundlePct.toFixed(0)}%`); }
  if (c?.sniperPct != null) { add(1 - Math.min(1, c.sniperPct / 100), 0.1, "snipers"); }
  // the fees paid (global fees): real traders pay priority fees and Jito tips; bots churning
  // volume between their own wallets pay the base fee only
  if (c?.fees && c.fees.sampled >= 10) {
    add(Math.min(1, c.fees.payingPct / 100 / 0.6), 0.3, "fees paid");
    if (c.fees.payingPct <= 30) notes.push(`${100 - c.fees.payingPct}% of launch txs pay base fee only (bot volume)`);
    else if (c.fees.tipPct >= 30) notes.push(`${c.fees.tipPct}% of txs tip for inclusion (real demand)`);
  }
  if (g) { add(g.insiders > 0 ? Math.max(0, 1 - g.insiders / 40) : 1, 0.1, "insider wallets"); if (g.insiders > 0) notes.push(`${g.insiders} insider wallet${g.insiders > 1 ? "s" : ""}`); }
  // too little evidence is not a verdict: say so instead of calling fresh volume fake
  if (!w || w < 0.3 || parts.length < 2) return { score: null, label: "too early", riskPlay: false, notes: ["too early to judge the volume"], parts, traders5m: f.traders ?? null, netBuyers5m: f.netBuyers ?? null };
  let score = s / w;
  // almost nobody paying to get in is bots churning, whatever the other parts say
  if (c?.fees && c.fees.sampled >= 25 && c.fees.payingPct <= 20) score = Math.min(score, 0.35);
  const label = score >= 0.65 ? "organic" : score >= 0.4 ? "mixed" : "fake";
  // the risk play: a bundled or sniped launch that real traders are chasing anyway
  const riskPlay = ((c?.bundlePct ?? 0) >= 25 || (c?.sniperPct ?? 0) >= 40 || (g?.insiders ?? 0) > 0) && (f.traders ?? 0) >= 80 && (f.netBuyers ?? 0) > 0 && !(c?.fees && c.fees.payingPct <= 30);
  if (riskPlay) notes.push(`but ${f.traders} real traders chasing it, net buyers +${f.netBuyers}`);
  if (f.traders != null && score >= 0.65) notes.unshift(`${f.traders} traders / 5m, net buyers ${f.netBuyers ?? "?"}`);
  return { score, label, riskPlay, notes, parts, traders5m: f.traders ?? null, netBuyers5m: f.netBuyers ?? null };
}
