// The wave: the same name launched many times in an hour. A wave is attention (good), but most
// of its tokens are copies, bots and vampires trying to ride the one that runs. The question is
// never "how many" alone; it is "which one is the runner, and is this it". The runner is the one
// the money and the people chose: the most holders, the most real flow, the most market cap,
// weighed together; the first launched is the original, which is often but not always the
// runner (a vampire that out-markets the original is the runner, and the original the bag).
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

// list: Jupiter tokens (jupToken shape) carrying the same name/ticker; mint: the scanned one
export function rankWave(mint, word, list, { windowMs = 2 * 3600000 } = {}) {
  const k = norm(word), cut = Date.now() - windowMs;
  const same = list.filter(t => t.mint && (norm(t.symbol) === k || norm(t.name) === k) && (t.createdAt || 0) >= cut);
  if (!same.some(t => t.mint === mint)) { const self = list.find(t => t.mint === mint); if (self) same.push(self); }
  if (same.length < 2) return { count: same.length, role: same.length === 1 ? "alone" : "unknown", runner: null, first: null, clones: [] };
  // the money and the people, weighed; the quality of the volume too: a copy can buy itself a
  // chart with bots to pass for the runner, so unpaid / churned volume counts against it
  const score = t => {
    const holders = t.holders || 0, vol = (t.flow1h?.buys || 0) + (t.flow1h?.sells || 0), traders = t.flow1h?.traders || t.flow5m?.traders || 0, mcap = t.mcapUsd || 0;
    const quality = t.organicScore == null ? 0 : (t.organicScore / 100 - 0.5) * 1.5;
    return Math.log1p(holders) * 1.2 + Math.log1p(vol) * 0.8 + Math.log1p(traders) * 0.6 + Math.log1p(mcap / 1000) * 0.5 + quality;
  };
  const ranked = same.map(t => ({ mint: t.mint, symbol: t.symbol, name: t.name, createdAt: t.createdAt || 0, mcapUsd: t.mcapUsd ?? null, holders: t.holders ?? null, traders1h: t.flow1h?.traders ?? null, txs1h: (t.flow1h?.buys || 0) + (t.flow1h?.sells || 0) || null, organic: t.organicScore ?? null, launchpad: t.launchpad || null, score: score(t) })).sort((a, b) => b.score - a.score);
  const runner = ranked[0], first = [...ranked].sort((a, b) => a.createdAt - b.createdAt)[0];
  const me = ranked.find(t => t.mint === mint) || null;
  const lead = ranked.length > 1 ? runner.score - ranked[1].score : 0;
  // the one in front is credible only with real volume (a full-bundle copy buys itself a chart);
  // the bundle read of the runner is added by the pipeline and can take the credibility away
  const credible = runner.organic == null || runner.organic >= 40;
  let role = "unknown";
  if (me) {
    if (me.mint === runner.mint) role = lead >= 1.2 ? "runner" : "contender";
    else if (!credible) role = me.mint === first.mint ? "original" : "contender";
    else if (me.mint === first.mint) role = "original overtaken";
    else role = me.score >= runner.score - 1.2 ? "contender" : "copy";
  }
  // a runner whose volume looks bought is not settled as the runner: the chart may be the vamp's
  const suspicious = runner.organic != null && runner.organic < 30;
  const me0 = me, crossPlatform = me0 && runner.mint !== me0.mint && runner.launchpad && me0.launchpad && runner.launchpad !== me0.launchpad;
  return {
    count: same.length, role, lead: Math.round(lead * 10) / 10, suspicious, crossPlatform: crossPlatform ? { runner: runner.launchpad, me: me0.launchpad } : null,
    runner: { ...runner, credible, first: runner.mint === first.mint, ageMin: Math.round((Date.now() - runner.createdAt) / 60000) },
    first: { mint: first.mint, ageMin: Math.round((Date.now() - first.createdAt) / 60000), isRunner: first.mint === runner.mint },
    me: me ? { rank: ranked.indexOf(me) + 1, score: Math.round(me.score * 10) / 10 } : null,
    clones: ranked.slice(0, 5).map(t => ({ mint: t.mint, symbol: t.symbol, mcapUsd: t.mcapUsd, holders: t.holders, txs1h: t.txs1h, organic: t.organic, launchpad: t.launchpad, ageMin: Math.round((Date.now() - t.createdAt) / 60000), runner: t.mint === runner.mint, first: t.mint === first.mint, me: t.mint === mint })),
  };
}

// the runner read deeper (its launch bundle, the people in it): a full bundle is no runner, and
// a vamp pushed by a cabal or KOLs is the one that flips the original and rugs the copytraders
export function rejudge(info, mint, { bundlePct = null, pushedBy = [], cabalPushed = false } = {}) {
  if (!info?.runner || info.runner.mint === mint) return info;
  const r = info.runner;
  r.bundlePct = bundlePct; r.pushedBy = pushedBy; r.cabalPushed = cabalPushed;
  if (bundlePct != null && bundlePct >= 50) r.credible = false;
  if (!r.credible) info.role = info.first?.mint === mint ? "original" : info.role === "copy" ? "contender" : info.role;
  else if (info.role === "original" ) info.role = "original overtaken";
  return info;
}
