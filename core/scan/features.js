// From everything the scanner found to the observation vector the brain senses.
import { INPUTS, OFFSETS } from "../brain/spec.js";

// Three overlapping bumps over [0, 1]: low, mid, high. Unknown (null/undefined) leaves zeros.
export function level3(v) {
  if (v == null || Number.isNaN(v)) return [0, 0, 0];
  const x = Math.min(1, Math.max(0, v));
  const bump = (c) => Math.max(0, 1 - Math.abs(x - c) * 2);
  return [bump(0), bump(0.5), bump(1)];
}
export const bit = (b) => (b == null ? 0 : b ? 1 : 0);
export function onehot(i, n) { const out = new Array(n).fill(0); if (i != null && i >= 0 && i < n) out[i] = 1; return out; }
// Log scale to [0, 1] between lo and hi.
export function logScale(v, lo, hi) {
  if (v == null || !(v > 0)) return null;
  return Math.min(1, Math.max(0, (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))));
}
export const lin = (v, lo, hi) => (v == null ? null : Math.min(1, Math.max(0, (v - lo) / (hi - lo))));

export const PLATFORMS = ["pumpfun", "bonk", "raydium", "meteora", "other"];
export const SITES = ["axiom", "gmgn", "padre", "direct", "scout", "friend"];
export const ROLES = ["alone", "runner", "original", "contender", "copy"];
export const CHARTS = ["parabolic", "stretched", "breakout", "pullback", "bleeding", "accumulation", "ranging"];
export const TIERS = ["trencher", "midcap", "largecap"];
// a signed quantity onto [0, 1] around 0.5, by a scale it reaches at the ends
const signed = (v, scale) => (v == null || !Number.isFinite(v) ? null : (Math.max(-1, Math.min(1, v / scale)) + 1) / 2);
const share = (a, b) => (a == null || b == null || a + b <= 0 ? null : a / (a + b));
export const METAS = ["ai", "animal", "political", "celeb", "culture", "fintech", "food", "none"];

/**
 * scan: { token, narrative, chain, market, rug, osint, stage }
 * life: { needs: {hunger, thirst, fatigue, boredom}, recentPnl: -1..1, streak: 0..1 }
 */
export function observe(scan, life) {
  const obs = new Array(INPUTS).fill(0);
  const put = (name, cells) => { const at = OFFSETS[name]; for (let i = 0; i < cells.length; i++) obs[at + i] = cells[i]; };
  const { token = {}, narrative = {}, chain, market, rug, osint = {}, stage = 0 } = scan;

  put("narrative.score", level3(narrative.score));
  put("narrative.meta", onehot(METAS.indexOf(narrative.meta ?? "none"), 8));
  const f = narrative.flags || {};
  put("narrative.flags", [bit(f.copycat), bit(f.derivative), bit(f.spammy), bit(f.lowEffort), bit(f.thesis), bit(f.mismatch)]);
  put("narrative.heat", level3(scan.meta?.heat));
  put("narrative.history", level3(scan.meta?.history));

  if (chain) {
    put("chain.authority", [bit(chain.mintRenounced), bit(chain.freezeRevoked), bit(chain.lpSafe)]);
    put("chain.top10", level3(lin(chain.top10Pct, 0, 60)));
    put("chain.dev", level3(lin(chain.devPct, 0, 20)));
    put("chain.bundle", level3(lin(chain.bundlePct, 0, 50)));
    put("chain.snipers", level3(lin(chain.sniperPct, 0, 50)));
    put("chain.buyers100", level3(lin(chain.uniqueBuyers, 0, 80)));
    put("chain.buyRatio", level3(chain.buyRatio));
    put("chain.speed100", level3(chain.secondsTo100 == null ? null : 1 - lin(chain.secondsTo100, 0, 600)));
  }
  if (rug) put("chain.rug", level3(rug.scoreNormalised == null ? null : 1 - lin(rug.scoreNormalised, 0, 100)));
  if (market) {
    put("market.mcap", level3(logScale(market.mcapUsd, 3e3, 3e6)));
    put("market.liq", level3(logScale(market.liquidityUsd, 1e3, 3e5)));
    put("market.age", level3(logScale(market.ageSeconds, 10, 86400)));
    put("market.vol5m", level3(logScale(market.volume5mUsd, 100, 1e5)));
    put("market.chg5m", level3(market.change5mPct == null ? null : lin(market.change5mPct, -80, 200)));
    put("market.holders", level3(logScale(scan.jup?.holders ?? market.holders, 5, 5000)));
  }
  const tw = osint.twitter, site = osint.website, gh = osint.github;
  put("social.twitter", [bit(token.socials?.twitter), bit(tw?.aged), bit(tw?.followed), bit(tw?.handleMatches)]);
  put("social.website", [bit(token.socials?.website), bit(site?.domainAged), bit(site?.quality), bit(site?.template)]);
  put("social.github", [bit(token.socials?.github), bit(gh?.active), bit(gh?.starred)]);
  put("social.telegram", [bit(token.socials?.telegram)]);
  const xh = scan.people?.handle;
  put("social.xhistory", level3(xh?.avgPnl == null ? null : (Math.max(-1, Math.min(1, xh.avgPnl / 60)) + 1) / 2));
  put("social.xreuse", [bit(xh ? xh.lastWeek >= 2 : null)]);
  const dv = scan.people?.dev, dd = scan.dev;
  const launches = Math.max(dv?.launches || 0, scan.rug?.creatorTokens?.length || 0, dd?.launchesInSample || 0, scan.jup?.devMints || 0);
  put("dev.launches", level3(dv || dd?.ok || scan.jup?.devMints != null ? logScale(1 + launches, 1, 300) : null));
  put("dev.history", level3(dv?.avgPnl == null ? null : (Math.max(-1, Math.min(1, dv.avgPnl / 60)) + 1) / 2));
  put("dev.age", level3(dd?.ok ? logScale(1 + (dd.ageDays ?? dd.activeDays ?? 0), 1, 365) : null));
  put("source.platform", onehot(Math.max(0, PLATFORMS.indexOf(token.platform || "other")), 5));
  // an unknown site is unknown (zeros), not the first site in the list
  put("source.site", onehot(SITES.indexOf(String(token.feed || "direct").toLowerCase()), SITES.length));
  put("market.pulse", level3(life?.pulse));
  put("market.organic", level3(scan.organic?.score));
  const h = scan.holders?.ok ? scan.holders : null;
  put("holders.earlyIn", level3(h?.early?.stillInPct != null ? h.early.stillInPct / 100 : null));
  put("holders.clusters", level3(h?.clusters?.supplyPct != null ? lin(h.clusters.supplyPct, 0, 40) : h?.clusters ? lin(h.clusters.count, 0, 5) : null));
  put("holders.mature", [bit(h ? h.mature : null)]);
  const wl = scan.wallets?.known ? scan.wallets : null;
  put("wallets.smart", level3(wl ? lin(wl.counts.smart + wl.smartEarly, 0, 4) : null));
  put("wallets.kol", level3(wl ? lin(wl.counts.kol, 0, 3) : null));
  put("wallets.farmer", level3(wl ? lin(wl.counts.farmer + wl.dumped, 0, 3) : null));
  const e = scan.entry;
  put("entry.phase", onehot(e ? ["launch", "early", "running", "dip", "distribution", "dead"].indexOf(e.phase === "established" ? "running" : e.phase) : -1, 6));
  put("entry.conviction", level3(e ? e.conviction : null));
  put("entry.people", level3(e ? (e.confluence + 1) / 2 : null));
  if (market) {
    put("market.chg1h", level3(market.change1hPct == null ? null : lin(market.change1hPct, -80, 300)));
    put("market.chg6h", level3(market.change6hPct == null ? null : lin(market.change6hPct, -90, 500)));
    put("market.chg24h", level3(market.change24hPct == null ? null : lin(market.change24hPct, -95, 1000)));
    put("market.vol1h", level3(logScale(market.volume1hUsd, 500, 1e6)));
    put("market.vol24h", level3(logScale(market.volume24hUsd, 1e3, 1e7)));
    put("market.buys5m", level3(share(market.buys5m, market.sells5m)));
    put("market.buys1h", level3(share(market.buys1h, market.sells1h)));
  }
  const flow = scan.jup?.flow5m;
  put("flow.netBuyers", level3(signed(flow?.netBuyers, 50)));
  put("flow.holders", level3(signed(flow?.holderChange, 50)));
  const fees = chain?.fees;
  put("fees.paying", level3(fees?.payingPct == null ? null : fees.payingPct / 100));
  put("fees.tips", level3(fees?.tipPct == null ? null : fees.tipPct / 100));
  const brief = scan.research?.brief;
  const real = brief && !brief.heuristic ? brief : null;
  put("research.strength", level3(real ? real.narrativeStrength / 100 : null));
  put("research.buzz", level3(real ? real.buzz / 100 : null));
  const role = scan.waveInfo?.role;
  put("wave.role", onehot(role ? ROLES.indexOf(role === "original overtaken" ? "original" : role) : -1, ROLES.length));
  put("chart.phase", onehot(e?.chart?.phase ? CHARTS.indexOf(e.chart.phase) : -1, CHARTS.length));
  put("entry.tier", onehot(e?.tier ? TIERS.indexOf(e.tier) : -1, TIERS.length));
  put("entry.stops", [bit(e ? (e.stop?.length || 0) > 0 : null)]);
  put("entry.risks", level3(e ? lin(e.risks?.length || 0, 0, 5) : null));
  put("holders.linked", level3(scan.deep?.linkedPct == null ? null : lin(scan.deep.linkedPct, 0, 30)));
  const tl = scan.tapeLive, ta = scan.tapeAlert;
  put("tape.fomo", level3(tl?.fomo == null ? null : tl.fomo / 100));
  put("tape.rug", level3(tl?.rug == null ? null : tl.rug / 100));
  put("tape.linkedSell", level3(ta?.linkedPct == null ? (tl ? 0 : null) : lin(ta.linkedPct, 0, 10)));
  put("tape.net", level3(signed(tl?.net, 10)));
  const fs = scan.focusStats;
  put("focus.move", level3(signed(fs?.sinceOpenPct, 100)));
  put("focus.liqDrop", level3(fs?.liqDropPct == null ? null : lin(fs.liqDropPct, 0, 60)));
  put("stage", onehot(stage, 3));
  return obs;
}
