// The playbook: how a professional trader who lives in the trenches decides. The brain learns
// its own weights over time; this is the prior it starts from and the frame every take uses.
// In one line: narrative first, then who is in and
// who is already out, then whether the volume is real, then the phase (early / running / dip
// / distribution), and only then size. Early means risk by definition, so the size is small
// and the plan is written before the entry.
//
// Everything here is computed from the numbers the scan already measured. A missing input
// lowers the evidence, never fabricates a value.
import fs from "node:fs";
import path from "node:path";
import { readJson, writeText } from "../util/store.js";
import { tierOf } from "../domain/tiers.js";
import { CONFIG } from "../config.js";
import { archetypeOf } from "./archetype.js";

const clamp = v => Math.max(0, Math.min(1, v));
const r2 = v => Math.round(v * 100) / 100;

// The playbook's memory: what each phase/call did once the market spoke, and how the swarm's
// verdicts aged. Learned at the final grade of every token Jimo judged (hovered, opened,
// scouted); read back into the next conviction once there are enough cases. A file, so it
// survives restarts; the brain's own weights learn the same lessons in their own way.
const MEMORY_FILE = path.join(CONFIG.dataDir, "playbook-memory.json");
let memory = null;
function loadMemory() { if (memory) return memory; memory = readJson(MEMORY_FILE, null) || { calls: {}, swarm: {}, graded: 0 }; memory.calls ||= {}; memory.swarm ||= {}; return memory; }
export function learnEntry(record, { pnlPct, rugged }) {
  const e = record?.entry; if (!e?.call || !e.phase) return null;
  const m = loadMemory();
  const pnl = pnlPct == null ? -100 : Math.max(-100, Math.min(1000, pnlPct));   // the multiples are the point of the trenches: kept, up to 10x
  const won = !rugged && pnl >= 20, lost = rugged || pnl <= -30;
  const key = `${e.phase}/${e.call}`;
  const slot = m.calls[key] ||= { n: 0, won: 0, lost: 0, pnl: 0 };
  slot.n++; if (won) slot.won++; if (lost) slot.lost++; slot.pnl += pnl;
  const verdict = record.swarm?.report?.crowdVerdict;
  if (verdict) { const s = m.swarm[verdict] ||= { n: 0, won: 0, lost: 0 }; s.n++; if (won) s.won++; if (lost) s.lost++; }
  m.graded++;
  try { writeText(MEMORY_FILE, JSON.stringify(m)); } catch { /* memory stays in RAM */ }
  const right = /ape/i.test(e.call) ? won : /skip/i.test(e.call) ? !won : null;
  return { key, n: slot.n, won: slot.won, lost: slot.lost, right, swarmVerdict: verdict || null, swarmRight: verdict ? (/ape/i.test(verdict) ? won : /skip/i.test(verdict) ? !won : null) : null };
}
// what memory says about a phase/call, once there are enough cases to say anything
export function recall(phase, call) {
  const s = loadMemory().calls[`${phase}/${call}`]; if (!s || s.n < 8) return null;
  return { n: s.n, won: s.won, lost: s.lost, winRate: s.won / s.n, lossRate: s.lost / s.n, avgPnl: s.pnl / s.n };
}
export function memorySummary() {
  const m = loadMemory();
  return { graded: m.graded, calls: Object.entries(m.calls).map(([key, s]) => ({ key, n: s.n, won: s.won, lost: s.lost, avgPnl: Math.round(s.pnl / s.n) })).sort((a, b) => b.n - a.n).slice(0, 8), swarm: Object.entries(m.swarm).map(([verdict, s]) => ({ verdict, ...s })) };
}
const BAD = ["farmer", "bundler", "cabal", "insider", "rugger", "washtrader"];

// price: { hi, now } from the focus history (the high since the page was opened), optional
export function readEntry(record, { price = null } = {}) {
  const m = record.market?.ok ? record.market : null, j = record.jup?.ok && !record.jupStale ? record.jup : null;
  const c = record.chain?.ok ? record.chain : null, o = record.organic, f = c?.fees, h = record.holders?.ok ? record.holders : null;
  const w = record.wallets, n = record.narrative, meta = record.meta, dv = record.people?.dev, xh = record.people?.handle, d = record.deep;
  const ageS = m?.ageSeconds ?? (j?.createdAt ? (Date.now() - j.createdAt) / 1000 : null);
  const mcap = m?.mcapUsd ?? j?.mcapUsd ?? null, liq = m?.liquidityUsd ?? j?.liquidityUsd ?? null;
  const chg5 = m?.change5mPct ?? j?.flow5m?.priceChange ?? null, chg1h = m?.change1hPct ?? j?.flow1h?.priceChange ?? null;
  const buys5 = m?.buys5m ?? j?.flow5m?.buys ?? null, sells5 = m?.sells5m ?? j?.flow5m?.sells ?? null;
  const net = j?.flow5m?.netBuyers ?? null, hchg = j?.flow5m?.holderChange ?? null, vol5 = m?.volume5mUsd ?? null;
  const vol1h = m?.volume1hUsd ?? null, vol24 = m?.volume24hUsd ?? j?.day?.volumeUsd ?? null, chg24 = m?.change24hPct ?? j?.day?.priceChange ?? null;
  const buys1h = m?.buys1h ?? j?.flow1h?.buys ?? null, sells1h = m?.sells1h ?? j?.flow1h?.sells ?? null, buys24 = m?.buys24h ?? null, sells24 = m?.sells24h ?? null;
  const hday = j?.day?.holderChange ?? null, rb = record.research?.brief || null;
  const site = record.research?.siteAudit || record.osint?.website?.audit || null, sh = record.people?.site;
  const established = ageS != null && ageS >= 86400;
  const why = [], risks = [], stop = [];

  // --- the people: confluence weighted by who they are. A farmer early is not a buyer, he is
  // the seller you will be buying from; a KOL who already sold is the same. Smart money early
  // and wallets you track are the signal.
  let good = 0, bad = 0, circleN = 0; const names = [];
  // a good wallet that sold 80% while the price held took profit; one that sold into a falling
  // price is the exit. Only the second is a dump.
  const chg1hNow = record.market?.change1hPct ?? record.jup?.flow1h?.priceChange ?? null;
  const priceHeld = chg1hNow == null || chg1hNow > -15;
  for (const p of w?.wallets || []) {
    const tags = p.tags || [], name = p.name || (p.twitter ? `@${p.twitter}` : null);
    const sold = p.soldPct != null && p.soldPct >= 80;
    const dumped = sold && !(priceHeld && tags.some(t => ["smart", "kol", "superalpha", "alpha", "found"].includes(t)));
    if (sold && !dumped && name) names.push(`${name} (took profit)`);
    if (sold && !dumped) continue;
    if (p.quality?.class === "washed") { if (name) names.push(`${name} (washed: printed before, bleeds lately)`); continue; }
    if (tags.includes("exchange")) continue;   // an exchange wallet is neither a buyer nor a seller to read
    const isBad = dumped || tags.some(t => BAD.includes(t));
    const circle = !isBad && tags.includes("devcircle");
    const isGood = !isBad && !circle && (tags.includes("smart") || tags.includes("kol") || tags.includes("tracked") || tags.includes("whale"));
    if (isBad) { bad += tags.includes("rugger") ? 2 : dumped || tags.includes("farmer") ? 1.5 : 1; if (name) names.push(`${name} (${dumped ? "dumped" : tags.filter(t => BAD.includes(t)).join("/")})`); }
    else if (circle) { circleN++; if (circleN <= 2) names.push(`${name || p.address.slice(0, 4) + "…"} (dev circle)`); }
    else if (tags.includes("superalpha")) { good += 2; names.push(`${name || p.address.slice(0, 4) + "…"} (super alpha${p.early ? ", early" : ""})`); }
    else if (tags.includes("alpha")) { good += 1.5; names.push(`${name || p.address.slice(0, 4) + "…"} (alpha${p.early ? ", early" : ""})`); }
    else if (tags.includes("normal")) { good += 0.5; if (name) names.push(`${name}${p.early ? " (early)" : ""}`); }
    else if (isGood) { good += (tags.includes("smart") ? 1.5 : 1) + (p.quality?.class === "good" ? 0.5 : 0); if (name) names.push(`${name} (${tags.includes("found") ? "found by Jimo" : tags.includes("smart") ? "smart" : tags.includes("kol") ? "kol" : tags.includes("whale") ? "whale" : "tracked"}${p.early ? ", early" : ""})`); }
  }
  // good wallets buying is a plus every time: a smart wallet in moves the people part by a third
  const confluence = Math.max(-1, Math.min(1, (good - bad - Math.min(1, circleN * 0.25)) / 3));
  // backing: two good wallets, or one super alpha early, carry a token past the stops that are
  // about shape (concentration, one big hand) but never past the ones about the exit happening
  const backed = good >= 3 || (w?.wallets || []).some(p => p.early && (p.tags || []).includes("superalpha"));

  // --- the phase: where in its life the token is right now
  const dipFrom = price?.hi && price?.now && price.hi > 0 ? (1 - price.now / price.hi) * 100 : null;
  const buyersHold = buys5 != null && sells5 != null ? buys5 >= sells5 * 0.8 : null;
  let phase = "unknown";
  if (established) {
    // days old: the day is the unit. Dead is a day without volume, not a quiet five minutes.
    if (record.outcome?.rugged || (liq != null && liq < 1500) || (vol24 != null && mcap && vol24 < mcap * 0.02 && vol24 < 20000)) phase = "dead";
    else if (chg24 != null && chg24 <= -25 && sells24 != null && buys24 != null && sells24 > buys24 * 1.3 && chg1h != null && chg1h < -5) phase = "distribution";
    else if ((dipFrom != null && dipFrom >= 20 && buyersHold !== false) || (chg24 != null && chg24 <= -20 && ((chg1h != null && chg1h >= -2) || (buys1h != null && sells1h != null && buys1h >= sells1h)))) phase = "dip";
    else if (chg1h != null && chg1h > 15 && (net ?? 1) > 0) phase = "running";
    else phase = "established";
  }
  else if (record.outcome?.rugged || (liq != null && liq < 1500) || (ageS != null && ageS > 1800 && vol1h != null && vol1h < 500 && (vol24 == null || vol24 < 5000))) phase = "dead";
  else if (ageS != null && ageS < 180) phase = "launch";
  else if (chg5 != null && chg5 <= -25 && sells5 != null && buys5 != null && sells5 > buys5 * 1.4) phase = "distribution";
  else if ((dipFrom != null && dipFrom >= 20 && buyersHold !== false) || (chg1h != null && chg1h >= 40 && chg5 != null && chg5 <= -12 && buyersHold !== false)) phase = "dip";
  else if (ageS != null && ageS < 1200 && (mcap == null || mcap < 250000)) phase = "early";
  else if (chg5 != null && chg5 > 15 && (net ?? 1) > 0) phase = "running";
  else if (ageS != null) phase = mcap != null && mcap < 150000 && ageS < 3600 ? "early" : "running";

  // --- the non-negotiables: one of these and the answer is no, whatever else looks good
  // bots: only on a sample of real swaps (a window of transactions that moved nothing is noise, not evidence)
  const feesSolid = f && (f.sampled ?? 0) >= 25;
  if ((o?.label === "fake" && feesSolid) || (feesSolid && f.payingPct <= 20)) stop.push("volume is bots");
  else if (o?.label === "fake" && !feesSolid) risks.push("volume looks thin or bot-fed (small sample, unconfirmed)");
  if (bad >= 1.5 && good === 0) stop.push("farmers / dumpers in, nobody good");
  if (circleN >= 1) risks.push(`${circleN} top wallet${circleN > 1 ? "s" : ""} from the dev's circle (seen in his other tokens)`);
  if (dv?.graded >= 2 && dv.rugs >= Math.ceil(dv.graded / 2)) stop.push(`serial dev: ${dv.rugs} rugs in ${dv.graded}`);
  // concentration counts only anonymous hands that can trade: pools, lockers, exchanges and parked
  // custody are out of the float, and a named wallet (a KOL in the owner's book) is a person
  const anonTop10 = h?.anonTop10Pct ?? h?.top10Pct ?? null;
  const fresh = ageS != null && ageS < 1200 && !established;
  const shape = backed || fresh ? risks : stop;   // the stops about shape, softened for a fresh launch or a backed token
  if (anonTop10 != null && (established ? anonTop10 > 60 : anonTop10 > 45)) (fresh && anonTop10 <= 65 ? risks : backed ? risks : stop).push(`top10 hold ${anonTop10.toFixed(0)}%${h?.parkedPct >= 5 ? ` (after ${h.parkedPct.toFixed(0)}% parked in pools / custody)` : ""}`);
  for (const p of (h?.named || []).slice(0, 2)) if (p.pct >= 1) why.push(`${p.name} holds ${p.pct}%${p.tags?.includes("kol") ? " (KOL)" : ""}`);
  const bigParked = (h?.parked || []).filter(p => p.kind !== "pool" && p.pct >= 5);
  if (bigParked.length) why.push(`${bigParked.map(p => `${p.pct}% ${p.kind === "exchange" ? "on an exchange" : p.kind === "locker" ? "locked" : "parked in custody"}`).join(", ")}, not a hand`);
  if (d?.clusters?.[0] && !d.clusters[0].funderBusy && d.clusters[0].pct >= 15) (backed ? risks : stop).push(`one hand funds ${d.clusters[0].pct}% of the top`);
  if (d?.now?.topWalletShare >= 50) ((established && vol24 > 300000) || fresh || backed ? risks : stop).push("one wallet is half the tape");
  // the wave: a copy of a running name is bought from the runner's leftovers
  const wv = record.waveInfo;
  if (wv && wv.count >= 2 && wv.role === "copy" && !wv.suspicious && wv.runner?.credible !== false) stop.push(`copy: the runner is ${wv.runner?.symbol || "another"}${wv.runner?.launchpad ? ` on ${wv.runner.launchpad}` : ""} (${wv.runner?.holders ?? "?"} holders, $${Math.round((wv.runner?.mcapUsd || 0) / 1000)}k, ${wv.runner?.ageMin ?? "?"}m earlier)`);
  // a clone keeps the original's site: the page that carries another CA is the tell
  if (site?.otherCa) stop.push(`clone: the site carries another CA (${site.otherCa.slice(0, 6)}…)`);
  if (phase === "dead") stop.push("dead");
  // the tape, while the page is open: the dev or the one hand selling is the exit happening
  const ta = record.tapeAlert;
  if (ta?.devSold >= 0.5) stop.push(`dev selling (${ta.devSold.toFixed(1)} SOL on the tape)`);
  if (ta?.linkedSellers >= 1) (ta.linkedSellers >= 3 || ta.linkedPct >= 1 || ta.linkedSol >= 10 ? stop : risks).push(`linked wallets selling: ${ta.linkedSellers} sold ${ta.linkedSol.toFixed(1)} SOL${ta.linkedPct ? ` (${ta.linkedPct}% of supply)` : ""}`);
  if (ta?.earlyDumpers >= 3) risks.push(`${ta.earlyDumpers} launch wallets dumped ${ta.earlyDumpSol.toFixed(1)} SOL on the tape`);
  if (ta?.hostage?.pct >= 5) stop.push(`hostage: ${ta.hostage.name || "one wallet"} holds ${ta.hostage.pct}% of supply in a single wallet`);
  if (ta?.sideFlowPct >= 1) (ta.sideFlowPct >= 3 ? stop : risks).push(`side wallets feeding a main: ${ta.sideFlowPct}% of supply moved (sides buy first, mains sell)`);
  // the holder map alone: a single non-dev wallet with 5% is bearish size, 8% a hostage
  const biggest = (d?.top || []).find(h => !h.dev && h.pct != null && h.pct >= 5);
  if (biggest && biggest.pct >= 8) (biggest.pct < 12 ? shape : stop).push(`one wallet holds ${biggest.pct}% of supply (hostage size)`);
  else if (biggest) risks.push(`one wallet holds ${biggest.pct}% of supply: bearish size`);
  if (phase === "distribution") stop.push("distribution: sellers lead");

  // --- the edge, in parts (0..1); a missing part is not counted
  // the lexicon reads memes from words; the research reads what the internet and CT say. The
  // research wins when it is confident: a story the chain cannot see is still the story.
  const wavePenalty = wv ? (wv.role === "runner" ? 0.15 : wv.role === "original" ? 0.05 : wv.role === "copy" ? -0.35 : wv.role === "original overtaken" ? (wv.runner?.cabalPushed ? -0.3 : -0.2) : 0) : 0;
  const sitePenalty = site ? (site.verdict === "real" ? 0.1 : site.verdict === "larp" ? -0.1 : 0) : 0;
  const lexicon = clamp((n?.score ?? 0.4) + (meta?.heat || 0) * 0.3 + wavePenalty + sitePenalty + (n?.flags?.copycat && !(wv && wv.role === "runner") ? -0.15 : 0));
  const offchain = rb && Number.isFinite(rb.narrativeStrength) ? clamp((rb.narrativeStrength / 100) * (0.5 + (Number.isFinite(rb.confidence) ? rb.confidence : 50) / 200)) : null;
  const base = offchain != null ? Math.max(lexicon, offchain) : lexicon;
  // the kind of story: a meme or news lives on attention, a tech token on working tech and a
  // team. Its own judge speaks as far as it is sure of the type.
  const arch = record.research ? archetypeOf(record) : null;
  const typed = arch && arch.type !== "unknown" && arch.confidence >= 0.3;
  const narrative = typed ? clamp(arch.edge * arch.confidence + base * (1 - arch.confidence)) : base;
  if (typed && arch.quality >= 0.6 && arch.why[0]) why.push(`${arch.type}: ${arch.why[0]}`);
  for (const flag of arch?.flags || []) if (["larp site", "utility words without code", "impersonation risk", "stale news"].includes(flag)) risks.push(flag);
  const buzz = rb ? clamp(rb.buzz / 100) : null;
  const volume = o?.score != null ? (o.score > 1 ? o.score / 100 : o.score) : null;
  const fees = f ? f.payingPct / 100 : null;
  const structure = clamp(0.5 + (h?.top10Pct != null ? (25 - h.top10Pct) / 60 : 0) + (c?.bundlePct != null ? (15 - c.bundlePct) / 60 : 0) + (hchg != null ? Math.max(-0.2, Math.min(0.2, hchg / 50)) : 0) + (h?.early?.stillInPct != null ? (h.early.stillInPct - 40) / 150 : 0));
  const demand = clamp(0.5 + (net != null ? Math.max(-0.5, Math.min(0.5, net / 60)) : 0) + (buys5 != null && sells5 != null && buys5 + sells5 >= 8 ? buys5 / (buys5 + sells5) - 0.5 : 0));
  const people = clamp(0.5 + confluence * 0.5);
  const dayDemand = established && buys24 != null && sells24 != null && buys24 + sells24 >= 50 ? clamp(0.5 + (buys24 / (buys24 + sells24) - 0.5) * 2 + (hday != null ? Math.max(-0.2, Math.min(0.2, hday / 20)) : 0)) : null;
  const W = typed && (arch.type === "news" || arch.type === "tech") ? { narrative: 0.3, buzz: arch.type === "tech" ? 0.05 : 0.15 } : { narrative: 0.25, buzz: 0.15 };
  const parts = [["narrative", narrative, W.narrative], ["buzz", buzz, W.buzz], ["volume", volume, 0.2], ["fees", fees, 0.1], ["structure", structure, 0.15], ["demand", dayDemand != null ? (demand + dayDemand) / 2 : demand, 0.15], ["people", people, 0.2]].filter(p => Number.isFinite(p[1]));   // a part that is NaN (a brief without a buzz) is unknown, not poison
  const wsum = parts.reduce((s, p) => s + p[2], 0);
  let conviction = wsum ? parts.reduce((s, p) => s + p[1] * p[2], 0) / wsum : 0.3;
  const evidence = parts.length / 6;

  // --- the call and the size. Early = small by definition; a real dip in an uptrend with the
  // buyers still there is the one place the size goes up; a running token is bought on the
  // pullback, not the candle.
  let call = "WATCH", size = "none";
  if (stop.length) { call = "SKIP"; }
  else if (phase === "launch" && (backed || good >= 1.5 || (typed && arch.quality >= 0.6)) && bad === 0) { call = "SMALL APE"; size = "lotto"; why.push(`launch lotto: ${backed || good >= 1.5 ? "good wallets are in" : `a strong ${arch.type} story`}; tiny size, stop at -35%`); }
  else if (phase === "launch" || evidence < 0.5) { call = "WATCH"; }
  else if (phase === "dip" && conviction >= 0.55 && bad === 0) { call = "APE"; size = "normal"; why.push(`dip entry: ${dipFrom != null && dipFrom >= 20 ? `${dipFrom.toFixed(0)}% off the high since you opened it` : chg24 != null && chg24 <= -20 ? `${Math.round(chg24)}% on the day` : "pullback in an uptrend"}, buyers still here`); }
  else if (phase === "early" && conviction >= 0.62 && good >= 1) { call = "APE"; size = "small"; }
  else if (phase === "early" && conviction >= 0.55) { call = "SMALL APE"; size = "small"; }
  else if (phase === "running" && conviction >= 0.65 && (net ?? 0) > 0) { call = "SMALL APE"; size = "small"; risks.push("chasing: buy the pullback, not the candle"); }
  else if (phase === "running" && conviction >= 0.5) { call = "WAIT DIP"; }
  else if (phase === "established" && conviction >= 0.62 && bad === 0) { call = "SMALL APE"; size = "small"; why.push("live story, days old: swing it, not a scalp"); }
  else if (phase === "established" && conviction >= 0.5) { call = "WAIT DIP"; }

  // the trader brain ranks every token against all it graded; its top tenth hit 2x far more often
  const tb = record.verdict?.trader;
  if (!stop.length && (call === "WATCH" || call === "WAIT DIP") && tb?.rank >= 0.9 && (tb.rugX ?? 1) <= 1.25 && bad === 0) {
    call = "SMALL APE"; size = "lotto"; why.push(`brain: top ${Math.max(1, Math.round((1 - tb.rank) * 100))}% of ${tb.valuedOn ? "the tokens it graded" : "its record"}${tb.moonX ? `, 2x odds ×${tb.moonX}` : ""}`);
  }
  // --- consistency: a call does not flip on a wobble. In the same phase, with no stop coming
  // or going, the call changes only when the conviction moved at least 0.08 since the last
  // read, or ten minutes passed. The trenches move in seconds; the decision frame does not.
  const prev = record.entryPrev;
  let held = false;
  if (prev && prev.phase === phase && !stop.length && !prev.stops && prev.call !== call && Math.abs(conviction - prev.conviction) < 0.08 && Date.now() - prev.at < 600000) { call = prev.call; size = prev.size; held = true; }
  record.entryPrev = { call, size, phase, conviction, stops: stop.length > 0, at: held ? prev.at : Date.now() };

  // --- memory: what this phase/call did before shades the conviction, and a call that keeps
  // losing here is downgraded until the record improves
  const past = recall(phase, call);
  if (past) {
    const edge = Math.max(-0.1, Math.min(0.1, (past.winRate - past.lossRate) * 0.15));
    conviction = clamp(conviction + edge);
    if (/APE/.test(call) && past.lossRate >= 0.6 && past.avgPnl < 0) { risks.push(`memory: ${call} on ${phase} lost ${past.lost}/${past.n} times, waiting instead`); call = "WAIT DIP"; size = "none"; }
    else (edge < 0 ? risks : why).push(`memory: ${call} on ${phase} won ${past.won}/${past.n}`);
  }

  // --- the lines a copilot says, strongest first
  if (wv && wv.count >= 2) {
    const rn = wv.runner;
    if (wv.role === "runner") why.push(`the runner of its name (${rn.holders ?? "?"} holders, lead ${wv.lead})${rn.first ? ", the original" : ", the vamp that won"}`);
    else if (wv.role === "original") why.push(`the original; the louder copy is ${rn?.bundlePct != null && rn.bundlePct >= 50 ? `a ${rn.bundlePct}% bundle` : "bot volume"}, not a runner`);
    else if (wv.role === "original overtaken") risks.push(`vamp: ${rn?.symbol} is flipping the original${rn?.pushedBy?.length ? `, pushed by ${rn.pushedBy.join(", ")}` : ""} (${rn?.holders ?? "?"} holders${rn?.bundlePct != null ? `, bundle ${rn.bundlePct}%` : ""}); when the OG dies, its copytraders get rugged`);
    else if (wv.role === "contender" && rn?.credible !== false && rn?.mint !== record.token.mint) risks.push(`runner not settled: ${rn?.symbol} leads${rn?.pushedBy?.length ? ` with ${rn.pushedBy[0]} in` : ""}`);
    if (wv.crossPlatform) risks.push(`same lore on ${wv.crossPlatform.runner} vs ${wv.crossPlatform.me}: a platform fight, the money picks one`);
  }
  // the site: what its code says, and whether the domain fronts many launches
  if (site && site.verdict === "real") why.push(`site real: ${site.evidence.slice(0, 2).join(", ")}`);
  else if (site && site.verdict === "larp" && !site.otherCa) risks.push(`site is a larp: ${site.red[0] || "words, no code"}`);
  if (sh?.lastWeek >= 2) risks.push(`site domain fronted ${sh.lastWeek} launches this week`);
  if (rb && rb.narrativeStrength >= 50 && !/unknown/i.test(rb.what) && !rb.heuristic) why.push(rb.what.length > 90 ? rb.what.slice(0, 87) + "…" : rb.what);
  if (rb && rb.backing && !/unknown|none/i.test(rb.backing)) why.push(`backed by ${rb.backing}`);
  if (rb && rb.buzz >= 60 && !rb.heuristic) why.push(`buzz ${rb.buzz}${rb.buzzWhere ? ` on ${rb.buzzWhere}` : ""}`);
  if (rb?.offchainRisks?.[0]) risks.push(rb.offchainRisks[0]);
  if (established && chg24 != null) (chg24 <= -20 ? risks : why).push(`${chg24 > 0 ? "+" : ""}${Math.round(chg24)}% on the day${vol24 ? `, $${Math.round(vol24 / 1000)}k volume` : ""}`);
  if (good >= 1) why.push(names.filter(s => !/dumped|farmer|bundler|cabal|insider/.test(s)).slice(0, 2).join(", ") || `${good} good wallet${good > 1 ? "s" : ""} in`);
  if (bad >= 1) risks.push(names.filter(s => /dumped|farmer|bundler|cabal|insider/.test(s)).slice(0, 2).join(", ") || "farmers in");
  if (narrative >= 0.6) why.push(meta?.heat >= 0.5 ? "narrative hot right now" : "narrative alive");

  if (volume != null && volume >= 0.65) why.push(`volume organic ${Math.round(volume * 100)}`);
  else if (volume != null && volume < 0.4) risks.push(`volume ${o.label}`);
  if (fees != null && fees >= 0.5) why.push(`${Math.round(fees * 100)}% pay to get in`);
  if (net != null && net > 0) why.push(`net buyers +${net}`); else if (net != null && net < 0) risks.push(`net sellers ${net}`);
  if (hchg != null && hchg >= 10) why.push(`holders +${hchg.toFixed(0)}% in 5m`); else if (hchg != null && hchg <= -5) risks.push(`holders leaving (${hchg.toFixed(0)}% 5m)`);
  if (h?.top10Pct != null && h.top10Pct <= 20) why.push(`top10 ${h.top10Pct.toFixed(0)}%, well spread`);
  if (c?.bundlePct >= 25) risks.push(`bundled ${c.bundlePct.toFixed(0)}%`);
  if (xh?.lastWeek >= 2) risks.push(`X handle reused ${xh.lastWeek}× this week`);
  if (h?.early?.stillInPct != null && h.early.stillInPct < 30) risks.push(`launch wallets out (${h.early.stillInPct.toFixed(0)}% left)`);
  if (phase === "running" && mcap != null && mcap > 1000000 && ageS != null && ageS < 1800) risks.push(`$${Math.round(mcap / 1e6 * 10) / 10}M in ${Math.round(ageS / 60)} min: late`);

  // risk against reward: the plan's target over its stop. The trenches are never certain; what
  // the owner asks is whether the odds pay, so the ratio is on every entry plan.
  const rr = size === "normal" ? 100 / 30 : size === "small" ? (established ? 50 / 25 : 100 / 35) : null;

  let plan = size === "normal" ? "size normal · take half at 2x · cut -30%" : size === "small" ? (established ? "size small · swing: take a third at +50%, cut -25%" : "size small · take half at 2x · cut -35% or on cluster sells") : call === "WAIT DIP" ? (established ? "wait a red day with buyers holding, or the first green hour after one" : "wait the pullback: 20-30% off the high with buyers holding") : null;
  // --- the entry zone in market cap: where the plan buys, and above which it is chasing. An
  // entry on a dip buys from a little under here to a little above; an early entry allows more
  // room up; a pullback waits 15-25% lower; a breakout buys above the range high.
  const fmtMc = v => v == null ? null : v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}k` : `$${Math.round(v)}`;
  let mcZone = null;
  if (mcap) {
    const pxRef = price?.now ?? m?.priceUsd ?? null;
    if (call === "APE" || call === "SMALL APE") mcZone = phase === "dip" ? { lo: mcap * 0.9, hi: mcap * 1.12, what: "entry zone" } : { lo: mcap * 0.92, hi: mcap * 1.25, what: "entry zone" };
    void pxRef;
  }
  const zoneOf = z => z ? `${z.what} ${fmtMc(z.lo)}-${fmtMc(z.hi)} mc` : null;
  let zoneText = zoneOf(mcZone);
  if (zoneText && (call === "APE" || call === "SMALL APE")) plan = `${zoneText} · ${plan}`;
  // the tier: trencher (on the curve, or under $50k), midcap (bonded, $50k-$1M), largecap ($1M+)
  const { tier, bonded, curve } = tierOf({ mcapUsd: mcap, dexId: m?.dexId || null });
  // the chain's deep read, when the page is open: linked supply is a risk the holder map alone misses
  const dd = record.deep;
  if (dd?.linkedPct >= 10) risks.push(`${dd.linkedPct}% of supply in ${dd.linkedWallets} wallets linked by funding (${dd.clusters.filter(c => c.funderBusy === false).length} clusters, ${dd.bundles.length} bundles)`);
  if (dd?.linkedPct >= 25 && !stop.length) stop.push(`one hand: ${dd.linkedPct}% of supply linked by funding`);
  if (dd?.bundles?.[0]?.pct >= 8) risks.push(`bundle (${dd.bundles[0].confidence || "likely"}): ${dd.bundles[0].wallets.length} top wallets (${dd.bundles[0].evidence?.why || "born the same 2 min"}) hold ${dd.bundles[0].pct}%`);
  // --- the chart's phase: what a trader sees on the candles, from the moves and the flows.
  // A token hours or days old is read here; a launch keeps the launch phases.
  const chg6h = m?.change6hPct ?? null, pxNow = price?.now ?? m?.priceUsd ?? null;
  let chart = null, chartWhy = null;
  if (ageS != null && ageS >= 3600 && (chg1h != null || chg24 != null) && phase !== "dead" && phase !== "distribution") {
    if ((chg1h ?? 0) >= 80 || (chg24 ?? 0) >= 300) { chart = "parabolic"; chartWhy = (chg1h ?? 0) >= 80 ? `+${Math.round(chg1h)}% in 1h` : `+${Math.round(chg24)}% on the day`; }
    else if ((chg1h ?? 0) >= 35 || (chg6h ?? 0) >= 120) { chart = "stretched"; chartWhy = (chg1h ?? 0) >= 35 ? `+${Math.round(chg1h)}% in 1h` : `+${Math.round(chg6h)}% in 6h`; }
    else if ((chg5 ?? 0) >= 12 && (chg1h ?? 0) >= 15) { chart = "breakout"; chartWhy = `+${Math.round(chg5)}% 5m, +${Math.round(chg1h)}% 1h`; }
    else if ((dipFrom != null && dipFrom >= 15) || ((chg1h ?? 0) <= -15 && (chg24 ?? 0) >= 20)) { chart = "pullback"; chartWhy = dipFrom != null && dipFrom >= 15 ? `${dipFrom.toFixed(0)}% off the high since you opened` : `${Math.round(chg1h)}% in 1h after +${Math.round(chg24)}% on the day`; }
    else if ((chg24 ?? 0) <= -30 && (chg1h ?? 0) <= -5) { chart = "bleeding"; chartWhy = `${Math.round(chg24)}% on the day, still falling`; }
    else if (Math.abs(chg1h ?? 0) <= 8 && Math.abs(chg6h ?? chg1h ?? 0) <= 15 && ((hday ?? 0) > 0 || (net ?? 0) > 0)) { chart = "accumulation"; chartWhy = `flat ${Math.round(chg1h ?? 0)}% 1h${hday != null ? `, holders ${hday > 0 ? "+" : ""}${hday.toFixed(0)}% today` : net != null ? `, net buyers +${net}` : ""}`; }
    else { chart = "ranging"; chartWhy = [chg1h != null ? `${chg1h > 0 ? "+" : ""}${Math.round(chg1h)}% 1h` : null, chg24 != null ? `${chg24 > 0 ? "+" : ""}${Math.round(chg24)}% day` : null].filter(Boolean).join(" · ") || null; }
  }
  const chartPhase = chart || phase;
  // --- the lore, two short lines at most, scored 0-100 (the brief when there is one, else the lexicon)
  const loreScore = Math.max(0, Math.min(100, rb && !rb.heuristic ? Math.round(0.6 * (rb.narrativeStrength || 0) + 0.4 * (rb.buzz || 0)) : Math.round(narrative * 80)));
  let loreText = rb && rb.what && !/unknown/i.test(rb.what) && !rb.heuristic ? rb.what : (record.osint?.twitter?.bio ? `X bio: ${record.osint.twitter.bio}` : record.token?.description || null);
  if (loreText) { loreText = String(loreText).replace(/\s+/g, " ").trim(); if (rb?.backing && !/unknown|none/i.test(rb.backing) && !loreText.toLowerCase().includes(String(rb.backing).toLowerCase().slice(0, 12))) loreText += ` · ${rb.backing}`; if (loreText.length > 130) loreText = loreText.slice(0, 127) + "…"; }
  // --- the reason that matters for the size of the token. In the trenches: the wallets, the
  // bundle, the snipers, the fees, the dev. In the millions: the chart, the day's flow, the holders
  // trend and the big hands; the dev's circle, a site's age or an anonymous team are not reasons there.
  const big = tier === "largecap" || (tier === "midcap" && established);
  const relevant = line => big ? !/dev circle|dev's circle|domain|site (is|age|thin)|site real|anonymous|clone|copy|launch wallets|X handle|same lore|bundled \d|snipers \d|pay to get in|volume organic|holders \+\d|net buyers \+|narrative (alive|hot)|memory:/i.test(line) : !/on the day|memory:/i.test(line);
  const whyPool = (call === "SKIP" ? stop.concat(risks) : /APE/.test(call) ? why : risks).filter(relevant);
  if (big && (call === "WATCH" || call === "WAIT DIP")) {
    if (chart === "stretched" || chart === "parabolic" || chart === "bleeding") whyPool.unshift(`${chart}: ${chartWhy}`);
    if (buys24 != null && sells24 != null && sells24 > buys24) whyPool.push(`sellers lead the day ${buys24}B/${sells24}S`); else if (buys5 != null && sells5 != null && sells5 > buys5 * 1.3) whyPool.push(`sellers lead 5m ${buys5}B/${sells5}S`);
    if (chg24 != null && chg24 <= -15 && chart !== "bleeding") whyPool.push(`${Math.round(chg24)}% on the day${vol24 ? `, $${Math.round(vol24 / 1000)}k traded` : ""}`);
    if (hday != null && hday < 0) whyPool.push(`holders ${hday.toFixed(0)}% today`);
    if (!whyPool.length && chart) whyPool.push(`${chart}: ${chartWhy}, no edge yet`);
  }
  if (!big && (call === "WATCH" || call === "WAIT DIP") && !whyPool.length) whyPool.push(phase === "launch" ? "minutes old, the first buyers have not shown their hand" : "no good hand in yet");
  if (/APE/.test(call) && !whyPool.length) whyPool.push(...why.slice(0, 2));
  const whyLine = [...new Set(whyPool)].slice(0, 2).join(" · ") || null;
  // --- the flip: what would make it an entry, with a level when the numbers give one
  const fmtP = v => v == null ? null : v < 0.0001 ? v.toExponential(2) : v < 1 ? v.toPrecision(3) : v.toFixed(2);
  let flipLine = null;
  if (call === "WAIT DIP" || call === "WATCH") {
    if (big) {
      if (chart === "pullback") flipLine = `the dip holding: no new low for 30 min, buys at least even with sells${pxNow ? ` (now $${fmtP(pxNow)})` : ""}`;
      else if (chart === "stretched" || chart === "parabolic") flipLine = `a pullback of ~20% to $${fmtP(pxNow ? pxNow * 0.8 : null) || "the last base"} that holds 30 min with net buyers`;
      else if (chart === "accumulation" || chart === "ranging") flipLine = `a 1h candle closing above $${fmtP(price?.hi || (pxNow ? pxNow * 1.1 : null)) || "the range high"} on rising volume`;
      else if (chart === "bleeding") flipLine = `the bleed stopping: a higher low on 1h with sellers no longer leading`;
      else flipLine = pxNow ? `a pullback of ~20% to $${fmtP(pxNow * 0.8)} that holds with net buyers` : "a pullback that holds with net buyers";
    } else flipLine = phase === "launch" || phase === "early" ? "2 graded wallets in early, bundle under 15%, half the tape paying fees, holders climbing" : "a pullback holding with net buyers and no linked wallet selling";
  }
  if (flipLine && mcap && (call === "WAIT DIP" || call === "WATCH")) {
    const pxRef = price?.now ?? m?.priceUsd ?? null;
    const breakout = big && (chart === "accumulation" || chart === "ranging" || call === "WATCH") && pxRef;
    if (breakout) { const up = Math.max(1.05, (price?.hi || pxRef * 1.1) / pxRef); mcZone = { lo: mcap * up, hi: mcap * up * 1.12, what: "breakout zone" }; }
    else mcZone = { lo: mcap * 0.75, hi: mcap * 0.85, what: "pullback zone" };
    zoneText = zoneOf(mcZone); flipLine += ` · ${zoneText}`;
  }
  return { mcZone: mcZone ? { lo: Math.round(mcZone.lo), hi: Math.round(mcZone.hi), what: mcZone.what } : null, zoneText, chart: chart ? { phase: chart, why: chartWhy } : null, chartPhase, lore: { text: loreText || null, score: loreScore }, whyLine, flipLine, headline: `${call} · ${chartPhase}${ageS != null && ageS < 7200 ? ` ${Math.round(ageS / 60)}m` : ""} · ${Math.round(conviction * 100)}`, phase, call, size, tier, bonded, established, held, rr: rr == null ? null : Math.round(rr * 10) / 10, site: site ? { verdict: site.verdict, score: site.score, caOnSite: site.caOnSite, otherCa: site.otherCa, evidence: site.evidence, red: site.red, deep: !!site.deep } : null, research: rb ? { narrativeStrength: rb.narrativeStrength, buzz: rb.buzz, confidence: rb.confidence } : null, conviction: r2(conviction), evidence: r2(evidence), confluence: r2(confluence), good, bad, names: names.slice(0, 4), edge: { narrative: r2(narrative), volume: volume == null ? null : r2(volume), fees: fees == null ? null : r2(fees), structure: r2(structure), demand: r2(demand), people: r2(people) }, why: why.slice(0, 5), risks: risks.slice(0, 5), stop, plan, dipFrom: dipFrom == null ? null : Math.round(dipFrom), ageMin: ageS == null ? null : Math.round(ageS / 60) };
}
