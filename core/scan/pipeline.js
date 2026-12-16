// The scan: three stages, a verdict after each, the first within milliseconds of the launch.
//
//   stage 0  what the feed itself carried (name, ticker, description, socials, platform):
//            narrative read + brain probe. Sub-millisecond narrative, a few ms for the brain.
//   stage 1  chain + market + rug report in parallel under one time budget (~1-2 s):
//            first 100 tx, authorities, holders, bundles, liquidity, volume.
//   stage 2  OSINT in parallel under a budget (~4-6 s): website, X account, GitHub.
//
// Every stage ends in the same place: an observation vector, the brain's answer, a verdict card
// for the screen. The final observation is what the lesson will be taught on later.
import { ACTIONS } from "../brain/spec.js";
import { programOf } from "../solana/consts.js";
import { judgeMood } from "./evidence.js";
import { CONFIG } from "../config.js";
import { countHolders, fetchMetadata, lpSafety, scanChain } from "./chain.js";
import { scanDev } from "./dev.js";
import { gmgnConfigured, gmgnTopHolders } from "./gmgn.js";
import { holderMap } from "./holders.js";
import { organicScore } from "./organic.js";
import { readEntry } from "./playbook.js";
import { rankWave, rejudge } from "./wave.js";
const runnerCache = new Map();   // runner mint -> { at, bundlePct, pushedBy, cabalPushed }
import { observe } from "./features.js";
import { jupSearch, scanJup, scanMarket, scanRug } from "./market.js";
import { rememberLaunch, scoreNarrative } from "./narrative.js";
import { scanGithub } from "./osint/github.js";
import { scanTwitter } from "./osint/twitter.js";
import { scanWebsite } from "./osint/website.js";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = s => BASE58.test(String(s || ""));

function withTimeout(promise, ms, fallback) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}

async function fetchJsonQuick(url, timeout = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const target = url.startsWith("ipfs://") ? "https://ipfs.io/ipfs/" + url.slice(7) : url;
    const r = await fetch(target, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "jimo-copilot/0.1" } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

export function normaliseSocials(s = {}) {
  const out = {};
  for (const [k, v] of Object.entries(s)) if (v && typeof v === "string") out[k] = v;
  if (out.website && /github\.com/i.test(out.website) && !out.github) { out.github = out.website; delete out.website; }
  if (out.website && /(x|twitter)\.com/i.test(out.website) && !out.twitter) { out.twitter = out.website; delete out.website; }
  if (out.website && /t\.me\//i.test(out.website) && !out.telegram) { out.telegram = out.website; delete out.website; }
  return out;
}

// Reasons a human would read, from everything found.
function explain(scan) {
  const r = [];
  // the playbook read leads: the call, the phase, what carries it and what threatens it
  const e = scan.entry;
  if (e) {
    r.push(`playbook: ${e.call} · ${e.phase}${e.ageMin != null ? (e.ageMin < 180 ? ` ${e.ageMin}m` : e.ageMin < 2880 ? ` ${Math.round(e.ageMin / 60)}h` : ` ${Math.round(e.ageMin / 1440)}d`) : ""} · conviction ${Math.round(e.conviction * 100)}${e.good || e.bad ? ` · ${e.good} good / ${e.bad} bad wallets` : ""}`);
    for (const s of e.stop.slice(0, 2)) r.push(`stop: ${s}`);
    for (const w of e.why.slice(0, 2)) r.push(w);
    for (const k of e.risks.slice(0, 2)) r.push(`risk: ${k}`);
    if (e.plan) r.push(`plan: ${e.plan}`);
    if (e.tier) r.push(`tier: ${e.tier}${scan.offMode ? " (outside your modes)" : ""}`);
  }
  const rb = scan.research?.brief;
  if (rb) r.push(`research: ${rb.summary || rb.what}${rb.heuristic ? " (no model: from snippets)" : ""}`);
  r.push(...(scan.narrative?.reasons || []));
  const c = scan.chain, m = scan.market, g = scan.rug, os = scan.osint || {}, j = scan.jup, t = scan.token || {};
  const launchpadToken = /pump|bonk|stonk|launchlab|moonshot|boop/i.test(t.launchpad || t.platform || "");
  const wv = scan.waveInfo;
  if (wv && wv.count >= 2) r.push(`wave: ${wv.count} "${t.symbol}" in 2h · this one is ${wv.role}${wv.runner && wv.role !== "runner" ? ` · runner ${wv.runner.symbol} ${wv.runner.ageMin}m, ${wv.runner.holders ?? "?"} holders, $${Math.round((wv.runner.mcapUsd || 0) / 1000)}k${wv.runner.first ? " (the first)" : " (vampire)"}` : ""}`);
  else if (scan.wave >= 3) r.push(`${scan.wave} "${t.symbol}" launched this hour`);
  if (m?.quoteSymbol && !/^(SOL|WSOL|USDC|USDT)$/i.test(m.quoteSymbol)) r.push(`paired in ${m.quoteSymbol}${t.launchpad ? ` on ${t.launchpad}` : ""}`);
  else if (t.launchpad && !/pump/i.test(t.launchpad)) r.push(`launched on ${t.launchpad}`);
  const o = scan.organic;
  if (o) r.push(o.score == null ? `volume: ${o.label}` : `volume ${o.label} ${Math.round(o.score * 100)}${o.notes.length ? ": " + o.notes.slice(0, 2).join(", ") : ""}`);
  // the people: who the book recognises among the launch buyers and the top holders
  const wl = scan.wallets;
  if (wl?.known) {
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    for (const p of wl.named.slice(0, 2)) r.push(`${p.name || "@" + p.twitter} (${p.tags.join("/")}) ${p.early ? "bought the launch" : "in top holders"}${p.soldPct != null && p.soldPct >= 50 ? `, sold ${p.soldPct}%` : ""}${p.note ? `: ${p.note}` : ""}`);
    if (wl.counts.smart) r.push(`${plural(wl.counts.smart, "smart wallet")}${wl.smartEarly ? ` (${wl.smartEarly} bought early)` : " holding"}`);
    if (wl.counts.kol > wl.named.filter(p => p.tags.includes("kol")).length) r.push(`${plural(wl.counts.kol, "KOL wallet")} in`);
    if (wl.counts.farmer) r.push(`${plural(wl.counts.farmer, "farmer wallet")} in`);
    if (wl.dumped) r.push(`${plural(wl.dumped, "tagged wallet")} already sold 80%+`);
    if (wl.counts.insider + wl.counts.bundler >= 3) r.push(`${wl.counts.insider + wl.counts.bundler} insider / bundler wallets in top`);
    if (wl.counts.fresh >= 5) r.push(`${wl.counts.fresh} fresh wallets in top holders`);
    if (wl.sameFunder >= 3) r.push(`${wl.sameFunder} top holders funded by one wallet`);
  }
  const fees = c?.fees;
  if (fees) r.push(`fees ${fees.window === "now" ? "now" : "at launch"} ${fees.sol} SOL / ${fees.sampled} tx: ${fees.payingPct}% pay priority or tip${fees.payingPct <= 30 ? " (bot volume)" : fees.tipPct >= 30 ? " (real demand)" : ""}`);
  const h = scan.holders;
  if (h?.ok) {
    if (h.mature) r.push("mature: launch metrics are history, holder map rules");
    if (h.early) r.push(h.early.stillInPct != null ? `early buyers still hold ${h.early.stillInPct.toFixed(0)}% of their buy (${h.early.walletsIn}/${h.early.walletsChecked} wallets in)` : "early buyers unknown");
    if (h.clusters?.count) r.push(`${h.clusters.count} linked cluster${h.clusters.count > 1 ? "s" : ""}${h.clusters.wallets ? ` (${h.clusters.wallets} wallets)` : ""}${h.clusters.supplyPct != null ? ` hold ${h.clusters.supplyPct.toFixed(0)}%` : ""}${h.clusters.soldPct != null && h.clusters.soldPct > 30 ? `, already sold ${h.clusters.soldPct.toFixed(0)}%` : ""}`);
    if (h.insiderTopPct > 10) r.push(`insiders ${h.insiderTopPct.toFixed(0)}% of top holders`);
    if (h.devInTop) r.push("dev in top holders");
  }
  const lh = scan.liveHolders;
  // the holder count is said only when counted on the chain; an index's number is never shown
  if (lh) r.push(`${lh.holders} holders (on-chain)`);
  if (m?.ok && (m.buys5m != null || m.sells5m != null)) r.push(`5m: ${m.buys5m ?? 0} buys / ${m.sells5m ?? 0} sells`);
  if (j?.ok) {
    if (j.flow5m?.traders != null && !scan.jupStale) r.push(`5m: ${j.flow5m.traders} traders, net buyers ${j.flow5m.netBuyers ?? "?"}`);
    if (j.devMints != null && j.devMints >= 3) r.push(`dev minted ${j.devMints} tokens${j.devMigrations != null ? `, ${j.devMigrations} graduated` : ""}`);
    if (j.topHoldersPct != null && j.topHoldersPct > 30) r.push(`top holders ${j.topHoldersPct.toFixed(0)}%`);
    if (j.organicLabel && j.organicLabel !== "low") r.push(`organic ${j.organicLabel}`);
  }
  if (c?.ok) {
    // authorities are renounced by construction on a launchpad token: only the exception is news
    if (!launchpadToken && c.mintRenounced === false) r.push("mint authority still active");
    if (!launchpadToken && c.freezeRevoked === false) r.push("freeze authority still active");
    if (c.top10Pct != null && !(scan.holders?.ok && scan.holders.top10Pct != null)) r.push(`top10 ${c.top10Pct.toFixed(0)}%`);
    else if (scan.holders?.top10Pct != null) r.push(`top10 ${scan.holders.top10Pct.toFixed(0)}%${scan.holders.poolPct ? ` (pool ${scan.holders.poolPct.toFixed(0)}%)` : ""}`);
    if (c.bundlePct > 25) r.push(`bundled ${c.bundlePct.toFixed(0)}%`);
    if (c.sniperPct > 35) r.push(`snipers ${c.sniperPct.toFixed(0)}%`);
    if (c.devPct > 8) r.push(`dev holds ${c.devPct.toFixed(1)}%`);
    if (c.uniqueBuyers != null) r.push(`${c.uniqueBuyers} buyers in first txs`);
    if (c.recentBuyers != null) r.push(`${c.recentBuyers} wallets in last ${c.sampled} txs${c.recentBuyRatio != null ? `, ${Math.round(c.recentBuyRatio * 100)}% buys` : ""}`);
    if (c.busy) r.push(`busy: ${c.txCount}+ txs, launch not sampled`);
    if (c.secondsTo100 != null) r.push(c.secondsTo100 < 90 ? `100 tx in ${c.secondsTo100}s` : `slow: 100 tx in ${Math.round(c.secondsTo100 / 60)}min`);
  } else if (c?.pending) r.push("chain read still running");
  else if (c?.error) r.push("chain read failed: " + c.error);
  if (c?.partial) r.push("tx sample timed out");
  if (m?.ok) {
    if (m.mcapUsd) r.push(`mcap $${Math.round(m.mcapUsd / 1000)}k`);
    if (m.liquidityUsd) r.push(`liq $${Math.round(m.liquidityUsd / 1000)}k`);
    if (m.change5mPct != null) r.push(`5m ${m.change5mPct > 0 ? "+" : ""}${m.change5mPct}%`);
  }
  if (g?.ok && g.danger?.length) r.push("rugcheck: " + g.danger.slice(0, 2).join(", "));
  if (g?.ok && g.insiders > 0 && !scan.holders?.ok) r.push(`${g.insiders} insider wallet${g.insiders > 1 ? "s" : ""}`);
  if (g?.ok && g.creatorTokens?.length) r.push(`dev launched ${g.creatorTokens.length} other token${g.creatorTokens.length > 1 ? "s" : ""}`);
  const dv = scan.people?.dev, dd = scan.dev;
  if (dv?.graded) r.push(`dev history: ${dv.rugs} rug${dv.rugs === 1 ? "" : "s"}, ${dv.pumps} pump${dv.pumps === 1 ? "" : "s"} in ${dv.graded} graded`);
  else if (dv?.launches > 1) r.push(`dev seen ${dv.launches}× here`);
  if (dd?.ok) {
    if (dd.ageDays != null && dd.ageDays < 1) r.push("dev wallet < 1 day old");
    if (dd.launchesInSample >= 3) r.push(`dev: ${dd.launchesInSample} launches in last ${dd.sampled} txs`);
    if (dd.balanceSol != null && dd.balanceSol < 0.05) r.push("dev wallet empty");
  }
  const xh = scan.people?.handle;
  if (xh?.lastWeek >= 2) r.push(`X handle used for ${xh.lastWeek} launches this week`);
  if (xh?.graded) r.push(`X handle history: ${xh.rugs} rug${xh.rugs === 1 ? "" : "s"}, ${xh.pumps} pump${xh.pumps === 1 ? "" : "s"}`);
  for (const part of [os.website, os.twitter, os.github]) if (part?.notes?.length) r.push(...part.notes);
  if (os.twitter?.followers != null && os.twitter.followers >= 1000 && !r.some(x => x.includes("followers"))) r.push(`${os.twitter.followers} followers`);
  return r.slice(0, 14);
}

export function verdictOf(decision, scan, life) {
  const policy = decision.policy;
  const apeMass = policy[3] + policy[2] * 0.6;
  const action = ACTIONS[decision.action];
  const confidence = Math.max(...policy);
  const label = { skip: "SKIP", watch: "WATCH", ape_small: "SMALL APE", ape: "APE" }[action];
  // the trader brain's numbers: what it expects, how sure, how much it would size
  const t = decision.trader;
  const trader = t ? { action: ACTIONS[t.action], expectedPct: t.expectedPct, kelly: t.kelly, sigma: t.sigma, rug: t.rug, dump: t.dump, win: t.win, moon: t.moon, moonX: t.moonX, rugX: t.rugX, rank: t.rank, valuedOn: t.valuedOn, confidence: t.confidence, parts: t.parts, trust: t.trust } : null;
  return { action, label, confidence, apeMass, policy, recall: decision.recall, refused: !!decision.refused, source: decision.source, reasons: explain(scan), stage: scan.stage, trader };
}

export class Scanner {
  constructor({ brain, life, emit, log = console.log, radar = null, catalog = null, dossier = null, book = null, settings = null }) {
    this.brain = brain; this.life = life; this.emit = emit; this.log = log; this.radar = radar; this.catalog = catalog; this.dossier = dossier; this.book = book; this.settings = settings;
    this.seen = new Map();   // mint -> scan record
    this.queue = []; this.running = 0;
  }

  // token: {mint, name?, symbol?, description?, uri?, creator?, platform?, feed?, socials?, createdAt?, priceUsd?}
  // quiet: scanned and learned from but never shown on the Pulse (the background scout);
  // the owner's hover or an open page turns a quiet record into a shown one
  submit(token, { priority = 0, quiet = false } = {}) {
    if (!isMint(token.mint)) return null;
    if (this.paused) return this.seen.get(token.mint) || null;   // hibernating: nothing new is scanned
    const known = this.seen.get(token.mint);
    if (known) {
      if (token.feed && !known.token.feeds?.includes(token.feed)) { known.token.feeds = [...(known.token.feeds || []), token.feed]; this.emit("seen_again", { mint: token.mint, feed: token.feed }); }
      if (known.quiet && !quiet && priority >= 3) { known.quiet = false; known.priority = priority; this.emit(known.done ? "scanned" : "verdict", this.card(known)); }
      return known;
    }
    const record = { token: { ...token, feeds: token.feed ? [token.feed] : [] }, stage: -1, verdicts: [], at: Date.now(), priority, quiet };
    this.seen.set(token.mint, record);
    if (this.seen.size > 3000) { const oldest = [...this.seen.keys()].slice(0, 500); for (const k of oldest) this.seen.delete(k); }
    this.queue.push(record);
    this.queue.sort((a, b) => b.priority - a.priority || b.at - a.at);
    // launches come faster than they can be scanned: a stale launch is not worth a look
    while (this.queue.length > 60) { const dropped = this.queue.pop(); dropped.stage = -2; this.seen.delete(dropped.token.mint); }
    this.pump();
    return record;
  }
  pump() {
    if (this.paused) return;
    while (this.running < CONFIG.concurrency && this.queue.length) {
      const record = this.queue.shift();
      this.running++;
      this.analyse(record).catch(e => this.log("[scan] failed", record.token.mint, e.message || e)).finally(() => { this.running--; this.pump(); });
    }
  }

  async decideStage(record, stage) {
    record.stage = stage;
    const obs = observe({ ...record, stage }, this.life.senses());
    const t = performance.now();
    const decision = await this.brain.decide(obs);
    const verdict = verdictOf(decision, record, this.life);
    verdict.brainMs = Math.round((performance.now() - t) * 10) / 10;
    verdict.sinceStartMs = Date.now() - record.at;
    verdict.at = Date.now();
    record.obs = obs; record.verdict = verdict; record.verdicts.push(verdict);
    this.emit("verdict", this.card(record));
    this.life.onVerdict(record, verdict);
    return verdict;
  }

  async analyse(record) {
    const token = record.token;
    token.socials = normaliseSocials(token.socials);
    // a shortened address read off a row is not a ticker
    const addressLike = s => s && (/…|\.\.\./.test(s) || /^[1-9A-HJ-NP-Za-km-z]{3,8}(pump|bonk)$/i.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,}$/.test(s));
    if (addressLike(token.symbol)) token.symbol = null;
    if (addressLike(token.name)) token.name = null;
    // stage 0: what the feed carried. If only a CA arrived (from the screen), read the metadata first.
    if (!token.name && !token.symbol) {
      const meta = await withTimeout(fetchMetadata(token.mint), 2500, null);
      if (meta) { token.name = meta.name; token.symbol = meta.symbol; token.uri = token.uri || meta.uri; token.updateAuthority = meta.updateAuthority; }
    }
    let metaJson = null;
    if (token.uri && (!token.description || !Object.keys(token.socials).length)) {
      metaJson = await withTimeout(fetchJsonQuick(token.uri, 1500), 1600, null);
      if (metaJson) {
        token.description = token.description || metaJson.description || "";
        token.image = token.image || metaJson.image || null;
        token.socials = normaliseSocials({ ...token.socials, twitter: metaJson.twitter, website: metaJson.website, telegram: metaJson.telegram, github: metaJson.github });
        if (metaJson.createdOn && /bonk/i.test(metaJson.createdOn)) token.platform = token.platform || "bonk";
      }
    }
    rememberLaunch(token);
    record.narrative = scoreNarrative(token);
    if (this.radar) { this.radar.sawLaunch(token, token.feed || "direct"); record.meta = this.radar.senseOf(token); }
    if (this.catalog) this.catalog.add(token);
    this.life.sip();
    await this.decideStage(record, 0);

    // Everything else starts now, in parallel: chain, market and the rug report (stage 1); the
    // creator wallet as soon as its address is known (the feed, or the rug report); the OSINT
    // as soon as the socials are known (the metadata, or the listing). Nano caps live in
    // minutes, so nothing waits for anything it does not need.
    const b1 = CONFIG.budgets.stage1, b2 = CONFIG.budgets.stage2;
    // the chain read has its own budget; if it is slower than the market read it joins stage 2
    const chainP = withTimeout(scanChain(token.mint, { creator: token.creator, budget: CONFIG.budgets.chain }), CONFIG.budgets.chain + 300, { ok: false, error: "timeout" });
    const chainSoon = withTimeout(chainP, b1, null);
    const marketP = withTimeout(scanMarket(token.mint, { timeout: b1 }), b1 + 300, { ok: false });
    const rugP = withTimeout(scanRug(token.mint, { timeout: CONFIG.budgets.rug }), CONFIG.budgets.rug + 300, { ok: false });
    const rugSoon = withTimeout(rugP, b1, null);
    const jupP = withTimeout(scanJup(token.mint, { timeout: b1 }), b1 + 300, { ok: false });
    // GMGN's tagged holders (smart money, KOL, sniper, bundler, insider): with a key, in parallel
    const gmgnP = gmgnConfigured() ? withTimeout(gmgnTopHolders(token.mint, { timeout: 2500 }), 2800, { ok: false, error: "timeout" }) : Promise.resolve({ ok: false, error: "no key" });
    // the wave: how many launches carried this name in the last hour, by Jupiter's index (the
    // local catalog only knows launches since Jimo woke up)
    const waveP = jupP.then(async j => {
      const word = j.ok ? j.symbol || j.name : token.symbol || token.name;
      if (!word) return 0;
      const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
      const k = norm(word), cut = Date.now() - 3600000;
      const list = await jupSearch(word, { timeout: b1 }).catch(() => []);
      record.waveInfo = rankWave(token.mint, word, list);
      // the one in front, when it is another token: its launch bundle and who bought it, so a
      // full-bundle scam is not called the runner, and a cabal / KOL vamp is named for what it is
      const rn = record.waveInfo?.runner;
      if (rn && rn.mint !== token.mint && /overtaken|copy|contender|original/.test(record.waveInfo.role)) {
        let read = runnerCache.get(rn.mint);
        if (!read || Date.now() - read.at > 600000) {
          try {
            const ch = await withTimeout(scanChain(rn.mint, { budget: 1500 }), 2200, null);
            const ppl = ch?.ok && this.book ? this.book.people({ chain: ch, holders: null, gmgn: null }) : null;
            const named = (ppl?.wallets || []).filter(w => w.tags.some(t => ["kol", "cabal", "smart", "superalpha", "alpha", "insider", "farmer"].includes(t)));
            read = { at: Date.now(), bundlePct: ch?.ok && ch.bundlePct != null ? Math.round(ch.bundlePct) : null, pushedBy: named.slice(0, 3).map(w => `${w.name || w.address.slice(0, 4) + "…"} (${w.tags[0]})`), cabalPushed: named.length > 0 };
          } catch { read = { at: Date.now(), bundlePct: null, pushedBy: [], cabalPushed: false }; }
          runnerCache.set(rn.mint, read); if (runnerCache.size > 200) runnerCache.delete(runnerCache.keys().next().value);
        }
        rejudge(record.waveInfo, token.mint, read);
      }
      return list.filter(t => (norm(t.symbol) === k || norm(t.name) === k) && (t.createdAt || 0) >= cut).length;
    }).catch(() => 0);
    // the creator: the feed knows it, else Jupiter, else the rug report, else the signer of the mint's first transaction
    const creatorP = token.creator ? Promise.resolve(token.creator) : jupP.then(j => j.dev || rugP.then(r => r.creator || chainP.then(c => c.firstSigner || null)));
    const devP = creatorP.then(creator => { if (!creator) return null; token.creator = creator; return withTimeout(scanDev(creator, { budget: CONFIG.budgets.dev }), CONFIG.budgets.dev + 300, { ok: false, creator }); });
    const osint = s => Promise.all([
      s.website ? withTimeout(scanWebsite(s.website, { budget: b2, mint: record.token.mint, handle: s.twitter ? String(s.twitter).replace(/^.*\/(?:x\.com|twitter\.com)\//i, "").split(/[/?#]/)[0] : null }), b2 + 200, { ok: false, has: true, notes: ["site timed out"] }) : { ok: false, has: false },
      s.twitter ? withTimeout(scanTwitter(s.twitter, token, { budget: b2 }), b2 + 200, { ok: false, has: true }) : { ok: false, has: false },
      s.github ? withTimeout(scanGithub(s.github, { budget: b2 }), b2 + 200, { ok: false, has: true }) : { ok: false, has: false },
    ]);
    const osintP = (Object.keys(token.socials).length ? Promise.resolve(token.socials) : marketP.then(m => normaliseSocials({ ...(m.ok ? m.socials : {}), ...token.socials }))).then(osint);

    const [chainEarly, market, rugEarly, jup] = await Promise.all([chainSoon, marketP, rugSoon, jupP]);
    const chain = chainEarly || { ok: false, pending: true };
    const rug = rugEarly || { ok: false, pending: true };
    record.jup = jup;
    if (jup.ok) {
      token.name = token.name || jup.name; token.symbol = token.symbol || jup.symbol; token.image = token.image || jup.icon;
      token.launchpad = jup.launchpad; if (!token.platform) token.platform = /pump/.test(jup.launchpad || "") ? "pumpfun" : /bonk/.test(jup.launchpad || "") ? "bonk" : "other";
      token.socials = normaliseSocials({ twitter: jup.twitter, website: jup.website, ...token.socials });
      if (!market.ok) { market.ok = true; market.listed = true; market.priceUsd = jup.priceUsd; market.mcapUsd = jup.mcapUsd; market.liquidityUsd = jup.liquidityUsd; market.ageSeconds = jup.createdAt ? (Date.now() - jup.createdAt) / 1000 : null; market.socials = {}; record.priceAtVerdict = jup.priceUsd; }
      market.holders = jup.holders ?? market.holders;   // live, not the rug report's
    }
    // Jupiter indexes a launch minutes late: on a token under 5 minutes old its holders and
    // 5-minute flow are stale and are not trusted; the chain and DexScreener speak instead
    const ageS = market.ageSeconds ?? (jup.ok && jup.createdAt ? (Date.now() - jup.createdAt) / 1000 : null);
    record.jupStale = ageS != null ? ageS < 300 : !jup.ok;
    if (record.jupStale && jup.ok) market.holders = record.rug?.holders ?? null;
    // live holders from the chain, in parallel with stage 2 (fast on a fresh token)
    const program = programOf({ chain, jup });
    const liveHoldersP = withTimeout(countHolders(token.mint, program, { timeout: 6500 }), 6800, null);
    record.wave = Math.max(this.catalog && token.symbol ? this.catalog.wave(token.symbol) : 0, await withTimeout(waveP, 800, 0));
    if (record.wave >= 3 && this.radar) this.radar.sawBoost(token);   // a wave is attention: the words heat up
    if (market.ok) {
      // what the screen read is best effort; the listing's own name and ticker win
      if (market.name) token.name = market.name;
      if (market.symbol) token.symbol = market.symbol;
      token.socials = normaliseSocials({ ...market.socials, ...token.socials });
      token.image = market.imageUrl || token.image;   // the listing's CDN copy loads where an IPFS link stalls
      if (!token.platform && market.dexId) token.platform = /pump/.test(market.dexId) ? "pumpfun" : /bonk|launchlab/.test(market.dexId) ? "bonk" : /raydium/.test(market.dexId) ? "raydium" : /meteora/.test(market.dexId) ? "meteora" : "other";
      record.priceAtVerdict = market.priceUsd; record.mcapAtVerdict = market.mcapUsd;
    }
    if (rug.ok) { market.holders = market.holders ?? rug.holders; token.launchpad = token.launchpad || rug.launchpad; if (!token.platform && rug.launchpad) token.platform = /pump/.test(rug.launchpad) ? "pumpfun" : /bonk/.test(rug.launchpad) ? "bonk" : token.platform; }
    if (chain.ok) {
      chain.lpSafe = lpSafety(rug, market, chain);
      if (chain.tokenMetadata) { token.name = token.name || chain.tokenMetadata.name; token.symbol = token.symbol || chain.tokenMetadata.symbol; token.uri = token.uri || chain.tokenMetadata.uri; }
    }
    // a token the listing does not know yet: the chain's metadata, then its JSON, is the next best name
    if (!market.ok && (!token.name || !token.symbol)) {
      const meta = await withTimeout(fetchMetadata(token.mint), 1500, null);
      if (meta) { token.name = token.name || meta.name; token.symbol = token.symbol || meta.symbol; token.uri = token.uri || meta.uri; }
    }
    record.chain = chain; record.market = market; record.rug = rug;
    record.narrative = scoreNarrative(token);
    if (this.radar) record.meta = this.radar.senseOf(token);
    if (this.catalog) this.catalog.add(token);
    if (this.dossier) { this.dossier.saw(token); record.people = { dev: this.dossier.devStats(token.creator), handle: this.dossier.handleStats(token.socials?.twitter), site: this.dossier.siteStats(token.socials?.website) }; }
    record.organic = organicScore(record);
    if (this.book) record.wallets = this.book.people(record);   // what the book already knows about the launch buyers
    record.entry = readEntry(record);
    await this.decideStage(record, 1);

    // stage 2: the creator wallet, the OSINT and a slow chain read, whichever is still running
    const [dev, [website, twitter, github], chainLate, rugLate, liveHolders, gmgn] = await Promise.all([devP, osintP, chainP, rugP, liveHoldersP, gmgnP]);
    record.gmgn = gmgn; if (gmgn.ok && this.book) this.book.absorb(gmgn.holders);
    if (liveHolders && liveHolders.holders > 0) { record.liveHolders = liveHolders; market.holders = liveHolders.holders; }
    if (rug.pending) { record.rug = rugLate; if (rugLate.ok) { market.holders = market.holders ?? rugLate.holders; } }
    if (chain.pending) {
      record.chain = chainLate;
      if (chainLate.ok) { chainLate.lpSafe = lpSafety(record.rug, market, chainLate); if (chainLate.tokenMetadata) { token.name = token.name || chainLate.tokenMetadata.name; token.symbol = token.symbol || chainLate.tokenMetadata.symbol; } }
    }
    if (website.githubLinked && !token.socials.github) { token.socials.github = website.githubLinked; }
    record.dev = dev; record.osint = { website, twitter, github };
    if (this.dossier) record.people = { dev: this.dossier.devStats(token.creator), handle: this.dossier.handleStats(token.socials?.twitter), site: this.dossier.siteStats(token.socials?.website) };
    // the holder map: free from the rug report on a fresh token; on a mature one it also asks
    // the chain whether the launch wallets are still holding
    record.holders = await withTimeout(holderMap(record, { budget: 2500, book: this.book }), 2800, { ok: false });
    record.organic = organicScore(record);
    if (this.book) record.wallets = this.book.people(record);
    record.entry = readEntry(record);
    await this.decideStage(record, 2);
    record.done = true;
    this.emit("scanned", this.card(record));
    return record;
  }

  card(record) {
    const t = record.token, v = record.verdict || {};
    record.evidence = judgeMood(record);   // pressure / bullish / mood, relative to the pool and the hand, with learned cuts
    return {
      mint: t.mint, name: t.name || "?", symbol: t.symbol || "?", image: t.image || null, platform: t.platform || "other",
      feeds: t.feeds || [], socials: t.socials || {}, description: (t.description || "").slice(0, 240),
      stage: record.stage, done: !!record.done, at: record.at,
      verdict: v.label, action: v.action, confidence: v.confidence, apeMass: v.apeMass, policy: v.policy, reasons: v.reasons, brainMs: v.brainMs, sinceStartMs: v.sinceStartMs, source: v.source, brain: v.trader || null,
      narrative: record.narrative ? { score: record.narrative.score, meta: record.narrative.meta, heat: record.meta?.heat ?? null, history: record.meta?.history ?? null, words: record.meta?.words?.slice(0, 4) || [] } : null,
      chain: record.chain?.ok ? { top10Pct: record.chain.top10Pct, bundlePct: record.chain.bundlePct, sniperPct: record.chain.sniperPct, devPct: record.chain.devPct, uniqueBuyers: record.chain.uniqueBuyers, secondsTo100: record.chain.secondsTo100, mintRenounced: record.chain.mintRenounced, freezeRevoked: record.chain.freezeRevoked, lpSafe: record.chain.lpSafe, ms: record.chain.ms } : null,
      market: record.market?.ok ? { mcapUsd: record.market.mcapUsd, liquidityUsd: record.market.liquidityUsd, change5mPct: record.market.change5mPct, volume5mUsd: record.market.volume5mUsd, change1hPct: record.market.change1hPct ?? null, volume1hUsd: record.market.volume1hUsd ?? null, change6hPct: record.market.change6hPct ?? null, volume6hUsd: record.market.volume6hUsd ?? null, change24hPct: record.market.change24hPct ?? null, volume24hUsd: record.market.volume24hUsd ?? null, buys1h: record.market.buys1h ?? null, sells1h: record.market.sells1h ?? null, priceUsd: record.market.priceUsd, url: record.market.url, dexId: record.market.dexId } : null,
      rug: record.rug?.ok ? { score: record.rug.scoreNormalised, danger: record.rug.danger, insiders: record.rug.insiders, holders: record.rug.holders } : null,
      creator: t.creator || null,
      dev: record.dev?.ok ? { ageDays: record.dev.ageDays, activeDays: record.dev.activeDays, balanceSol: record.dev.balanceSol, launchesInSample: record.dev.launchesInSample, sampled: record.dev.sampled, ms: record.dev.ms } : null,
      people: record.people || null,
      jup: record.jup?.ok ? { stale: !!record.jupStale, holders: record.jupStale ? null : record.jup.holders, devMints: record.jup.devMints, devMigrations: record.jup.devMigrations, topHoldersPct: record.jup.topHoldersPct, organic: record.jupStale ? null : record.jup.organicLabel, launchpad: record.jup.launchpad, flow5m: record.jupStale ? null : record.jup.flow5m, flow1h: record.jupStale ? null : record.jup.flow1h } : null,
      wave: record.wave || 0, waveInfo: record.waveInfo || null, launchpad: t.launchpad || null, quote: record.market?.quoteSymbol || null,
      liveHolders: record.liveHolders?.holders ?? null, jupStale: !!record.jupStale,
      deep: record.deep ? { at: record.deep.at, holders: record.deep.holders ?? null, topN: record.deep.topN, top10Pct: record.deep.top10Pct, top100Pct: record.deep.top100Pct, funding: record.deep.funding, clusters: (record.deep.clusters || []).slice(0, 5), bundles: (record.deep.bundles || []).slice(0, 3), linkedPct: record.deep.linkedPct, linkedWallets: record.deep.linkedWallets, earlyIn: record.deep.earlyIn || null, now: record.deep.now || null, devInTop: record.deep.devInTop } : null,
      holders: record.holders?.ok ? { mature: record.holders.mature, top10Pct: record.holders.top10Pct, anonTop10Pct: record.holders.anonTop10Pct ?? null, parked: record.holders.parked || [], parkedPct: record.holders.parkedPct ?? null, named: record.holders.named || [], poolPct: record.holders.poolPct, insiderTopPct: record.holders.insiderTopPct, devInTop: record.holders.devInTop, clusters: record.holders.clusters, early: record.holders.early, top: record.holders.topHolders?.slice(0, 6) } : null,
      organic: record.organic ? { score: record.organic.score == null ? null : Math.round(record.organic.score * 100), label: record.organic.label, riskPlay: record.organic.riskPlay, notes: record.organic.notes, traders5m: record.organic.traders5m, netBuyers5m: record.organic.netBuyers5m } : null,
      osint: record.osint ? {
        website: record.osint.website?.has ? { ok: record.osint.website.ok, host: record.osint.website.host, title: record.osint.website.title, domainAgeDays: record.osint.website.domainAgeDays, template: record.osint.website.template, quality: record.osint.website.quality, notes: record.osint.website.notes, audit: record.osint.website.audit || null } : null,
        twitter: record.osint.twitter?.has ? { handle: record.osint.twitter.handle, followers: record.osint.twitter.followers, ageDays: record.osint.twitter.ageDays, bio: record.osint.twitter.bio ?? record.osint.twitter.description ?? null, notes: record.osint.twitter.notes } : null,
        github: record.osint.github?.has ? { repo: record.osint.github.repo, stars: record.osint.github.stars, commitCount: record.osint.github.commitCount, notes: record.osint.github.notes } : null,
      } : null,
      outcome: record.outcome || null,
      tapeAlert: record.tapeAlert || null,
      evidence: record.evidence,
      comment: record.comment || null,
      wallets: record.wallets?.known ? { counts: record.wallets.counts, smartEarly: record.wallets.smartEarly, dumped: record.wallets.dumped, sameFunder: record.wallets.sameFunder, named: record.wallets.named, wallets: record.wallets.wallets.slice(0, 8) } : null,
      fees: record.chain?.fees || null,
      entry: record.entry || null, offMode: record.entry?.tier ? !this.settings?.inMode(record.entry.tier) : false,
      research: record.research ? { at: record.research.at, brief: record.research.brief, x: record.research.x ? { handle: record.research.x.handle, followers: record.research.x.followers, bio: record.research.x.bio, joined: record.research.x.joined } : null, web: record.research.web, siteAudit: record.research.siteAudit || null } : null,
      swarm: record.swarm ? { at: record.swarm.at, report: record.swarm.report, curve: record.swarm.curve, usage: record.swarm.usage, cast: record.swarm.cast } : null,
      quiet: !!record.quiet, priority: record.priority,
    };
  }
  recent(limit = 40) { return [...this.seen.values()].filter(r => !r.quiet).slice(-limit).reverse().map(r => this.card(r)); }
  get(mint) { return this.seen.get(mint) || null; }
}
