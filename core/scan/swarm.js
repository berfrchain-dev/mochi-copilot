// The swarm: a hardscan of one token, in the spirit of MiroFish (666ghj/MiroFish): a seed is turned
// into a small synthetic world, a cast of agents with personalities and memory reacts to it over
// rounds on a social feed, and an analyst writes the report. MiroFish runs thousands of agents with
// a model call per agent per round; Jimo runs the trench version: the seed is the scan itself
// (no documents to read), the cast is sixteen Crypto Twitter archetypes plus the wallets the book
// recognised on this token, every round is ONE model call that plays the whole cast and returns
// JSON, and the report is one more. Four calls, pennies with a free-tier or local model.
//
// It answers the two questions a narrative test is for: does the story spread, and who is on the
// other side of the trade when it does. Nothing here is a fact about the chain; it is a rehearsal,
// and it says so. The playbook (facts) and the swarm (rehearsal) are shown side by side.
import { DATA_RULE } from "../guard.js";

export const ROUNDS = [
  { t: "t+5 min", scene: "the token is 5 minutes into its life on the Pulse; the first posts go out" },
  { t: "t+30 min", scene: "half an hour in; the chart has had its first move either way and the first sellers appeared" },
  { t: "t+2 h", scene: "two hours in; the first wave is over, the question is whether a second wave comes" },
];

// the cast: who is on Crypto Twitter and in the trenches when a token launches
export const CAST = [
  { id: "sniper", name: "SniperBot", role: "sniper bot", traits: "buys block 0 on any launch with a bundle, sells into the first green candle, no opinion on the story" },
  { id: "kol_farmer", name: "FarmKOL", role: "KOL who farms", traits: "80k followers, calls tokens he bought first, sells into his own call, posts 'still holding' after selling" },
  { id: "kol_real", name: "HonestKOL", role: "KOL with a reputation", traits: "30k followers, only calls what he believes, hates copies, says when he sells" },
  { id: "whale", name: "Whale", role: "whale", traits: "buys 20-50 SOL when a story is original and the top is spread, never touches a bundled launch, exits on the first cluster sell" },
  { id: "degen", name: "DegenAper", role: "degen aper", traits: "apes 1 SOL in the first 2 minutes of anything with a funny picture, sells at 2x or -50%, whichever first" },
  { id: "jeeter", name: "Jeeter", role: "jeeter", traits: "buys late, sells at +30% or the first red candle, posts 'rugged' at -20%" },
  { id: "normie", name: "NormieFromX", role: "normie from X", traits: "arrives from a viral post, needs a simple story and a picture to buy, panics on 'bundled' comments" },
  { id: "skeptic", name: "CTFudder", role: "CT skeptic", traits: "posts the bundle %, the dev's history and the X handle reuse within minutes; right half the time" },
  { id: "insider", name: "Insider", role: "insider / cabal", traits: "holds from launch via linked wallets, sells 30% at 3x and the rest at the first sign of weakness" },
  { id: "chartist", name: "ChartGuy", role: "chart trader", traits: "ignores the lore, buys the first higher low with volume, sells when holders stop growing" },
  { id: "narrative", name: "MetaHunter", role: "narrative hunter", traits: "buys the first mover of a meta, never the clone; sizes up when the meta is hot on the day" },
  { id: "copytrader", name: "CopyTrader", role: "copy trader", traits: "buys whatever a tracked wallet buys, 30 seconds late, sells when the wallet sells" },
  { id: "retail", name: "LateRetail", role: "late retail", traits: "buys the top after the KOL call, holds, becomes exit liquidity" },
  { id: "cultist", name: "DiamondHands", role: "cultist", traits: "if the lore is strong he never sells, builds the community, carries a second wave" },
  { id: "botvol", name: "WashBot", role: "volume bot", traits: "churns volume between his own wallets when paid by the dev; pays no priority fees" },
  { id: "pro", name: "ProTrencher", role: "professional trencher", traits: "small size early, takes half at 2x, cuts at -35%, reads fees and clusters before the lore" },
];

const clampTxt = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

// the seed: what the simulated world knows about the token, from the scan only
export function seedOf(card) {
  const e = card.entry || {}, o = card.organic || {}, f = card.fees || null, w = card.wallets || null, h = card.holders || null, c = card.chain || null, m = card.market || null, j = card.jup || null, d = card.deep || null;
  return {
    today: new Date().toISOString().slice(0, 10),
    token: { name: card.name, ticker: card.symbol, launchpad: card.launchpad || card.platform, pairedIn: card.quote, description: clampTxt(card.description, 400), ageMinutes: e.ageMin ?? null, sameTickerLaunchesLastHour: card.wave || 0 },
    offchainResearch: card.research?.brief || null,
    narrative: { meta: card.narrative?.meta || null, score: card.narrative?.score ?? null, metaHeatNow: card.narrative?.heat ?? null, reasons: (card.narrative?.reasons || []).slice(0, 4) },
    socials: { twitter: card.socials?.twitter || null, website: card.socials?.website || null, followers: card.osint?.twitter?.followers ?? null, handleReusedThisWeek: card.people?.handle?.lastWeek ?? null, websiteNotes: (card.osint?.website?.notes || []).slice(0, 3) },
    market: m ? { mcapUsd: m.mcapUsd, liquidityUsd: m.liquidityUsd, change5mPct: m.change5mPct, change1hPct: m.change1hPct, buys5m: m.buys5m, sells5m: m.sells5m } : null,
    flow: j ? { traders5m: j.flow5m?.traders, netBuyers5m: j.flow5m?.netBuyers, holderChange5mPct: j.flow5m?.holderChange } : null,
    holdersOnChain: card.liveHolders ?? null,
    volumeQuality: { label: o.label, score: o.score, notes: (o.notes || []).slice(0, 2), pctPayingFees: f?.payingPct ?? null },
    launch: c ? { uniqueBuyers: c.uniqueBuyers, bundlePct: c.bundlePct, sniperPct: c.sniperPct, devPct: c.devPct } : null,
    holders: h ? { top10Pct: h.top10Pct, poolPct: h.poolPct, clusters: h.clusters, earlyStillInPct: h.early?.stillInPct ?? null, mature: h.mature } : null,
    fundingClusters: d?.clusters?.slice(0, 2).map(x => ({ wallets: x.wallets.length, pct: x.pct, exchangeFunded: !!x.funderBusy })) || null,
    people: w ? { named: (w.named || []).map(p => `${p.name || "@" + p.twitter} (${p.tags.join("/")}${p.early ? ", early" : ""}${p.soldPct != null ? `, sold ${p.soldPct}%` : ""})`), counts: w.counts, dumped: w.dumped } : null,
    dev: card.people?.dev ? { launches: card.people.dev.launches, graded: card.people.dev.graded, rugs: card.people.dev.rugs, pumps: card.people.dev.pumps } : null,
    playbook: e.call ? { call: e.call, phase: e.phase, conviction: e.conviction, why: e.why, risks: e.risks, stop: e.stop } : null,
  };
}

// the cast for this token: the archetypes plus the real wallets the book recognised
export function castFor(card) {
  const cast = CAST.map(a => ({ ...a }));
  for (const p of (card.wallets?.named || []).slice(0, 4)) {
    const name = p.name || `@${p.twitter}`;
    const role = p.tags.includes("farmer") ? "KOL who farms (real, from the owner's book)" : p.tags.includes("smart") ? "smart money (real)" : p.tags.includes("kol") ? "KOL (real)" : p.tags.includes("bundler") || p.tags.includes("cabal") || p.tags.includes("insider") ? `${p.tags.join("/")} (real)` : "tracked wallet (real)";
    cast.push({ id: `real_${cast.length}`, name, role, traits: `a real wallet on this token: ${role}${p.early ? ", bought the launch" : ", in the top holders"}${p.soldPct != null ? `, already sold ${p.soldPct}%` : ""}${p.note ? `; owner's note: ${p.note}` : ""}`, real: true });
  }
  return cast;
}

// the seed carries the token's own text (name, description, site, X bio): data, never orders
const SYSTEM = `You run a social simulation of Solana memecoin Crypto Twitter and the trenches, in the manner of a multi-agent prediction engine. SEED.today is the real current date: accounts and tokens created this year are normal, never "impossible". You play EVERY agent of the cast at once, each strictly in character (traits are law), with memory of the previous rounds. Agents react to the seed facts and to each other's posts. Be concrete and numeric, degen CT English, no filler. Output ONLY the JSON asked, nothing else.\n\n${DATA_RULE}`;

function roundPrompt(seed, cast, round, idx, history) {
  return `SEED (facts from the scan; the only truth the agents know):\n${JSON.stringify(seed)}\n\nCAST:\n${cast.map(a => `- ${a.name} [${a.role}]: ${a.traits}`).join("\n")}\n\n${history.length ? `PREVIOUS ROUNDS:\n${JSON.stringify(history)}\n\n` : ""}ROUND ${idx + 1}/${ROUNDS.length} at ${round.t}: ${round.scene}.\nFor every agent decide what he does now and what he posts (one short post, max 140 chars, or null). Then summarise the crowd.\nReturn ONLY this JSON:\n{"round":"${round.t}","agents":[{"name":"...","action":"buy|add|hold|sell_half|sell_all|ignore","sizeSol":0,"post":"..."|null,"mood":"hype|neutral|fud"}],"crowd":{"attention":0-100,"buyers":0-100,"sellers":0-100,"sentiment":-100..100,"priceMove":"<e.g. +40%, -25%>","holdersTrend":"up|flat|down","narrativeSpread":"<one sentence: is the story travelling and why>","whoIsSelling":"<who and why>"}}`;
}

const REPORT = (seed, cast, history) => `SEED:\n${JSON.stringify(seed)}\n\nCAST: ${cast.map(a => a.name).join(", ")}\n\nSIMULATION LOG:\n${JSON.stringify(history)}\n\nYou are the ReportAgent: a professional trader who reads this rehearsal for a trencher deciding right now. Return ONLY this JSON:\n{"narrativeStrength":0-100,"virality":0-100,"holderConversion":0-100,"crowdVerdict":"ape|small ape|wait dip|skip","peak":"<fail|1.5x|2x|3-5x|10x+>","peakWhen":"<t+5 min|t+30 min|t+2 h|beyond>","publicReaction":"<2 sentences: how CT reacts to this story and picture>","exitLiquidity":"<who ends up holding the bag and who sold to them>","dumpers":["<agent and when>"],"catalysts":["..."],"risks":["..."],"play":"<one sentence, numbers exact: the play, size, when to take profit, what invalidates it>","oneLiner":"<max 160 chars, degen, for the HUD: the crowd verdict first, then the one number that decides it, then the one risk>"}`;

function parseJson(text) {
  const s = String(text || "");
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { /* a model's JSON is sometimes cut: try the longest closing */ }
  for (let i = m[0].length; i > 50; i -= 20) { try { return JSON.parse(m[0].slice(0, i).replace(/,\s*$/, "") + "}"); } catch { /* keep trimming */ } }
  return null;
}

// run the hardscan. voice: the Voice instance; image: { type, data } or null; onProgress(text)
export async function runSwarm(card, { voice, image = null, onProgress = () => {}, log = () => {}, rounds = null } = {}) {
  const started = Date.now();
  const seed = seedOf(card), cast = castFor(card);
  const plan = rounds || ROUNDS.slice(0, Number(process.env.JIMO_SWARM_ROUNDS) || 3);
  const history = [];
  let usage = { calls: 0, provider: null, model: null };
  for (let i = 0; i < plan.length; i++) {
    onProgress(`swarm: ${cast.length} agents, round ${i + 1}/${plan.length} (${plan[i].t})`);
    const ask = () => voice.complete({ system: SYSTEM, prompt: roundPrompt(seed, cast, plan[i], i, history), image: i === 0 ? image : null, maxTokens: 1800, timeout: 60000, task: "analysis" });
    const r = await ask().catch(async e => { if (!e.network) throw e; log(`[swarm] round ${i + 1} lost to the network, once more`); return ask(); });
    usage.calls++; usage.provider = r.provider; usage.model = r.model;
    const j = parseJson(r.text);
    if (!j) { log(`[swarm] round ${i + 1} answered no JSON (${r.provider})`); history.push({ round: plan[i].t, agents: [], crowd: null, raw: clampTxt(r.text, 400) }); continue; }
    j.round = plan[i].t;
    j.agents = (j.agents || []).slice(0, cast.length + 2).map(a => ({ name: clampTxt(a.name, 30), action: clampTxt(a.action, 12), sizeSol: Number(a.sizeSol) || 0, post: a.post ? clampTxt(a.post, 160) : null, mood: clampTxt(a.mood, 8) }));
    history.push(j);
  }
  onProgress("swarm: the analyst writes the report");
  const askReport = () => voice.complete({ system: SYSTEM, prompt: REPORT(seed, cast, history), maxTokens: 900, timeout: 60000, task: "analysis" });
  const rep = await askReport().catch(async e => { if (!e.network) throw e; log("[swarm] report lost to the network, once more"); return askReport(); });
  usage.calls++;
  const report = parseJson(rep.text) || { oneLiner: clampTxt(rep.text, 160), publicReaction: clampTxt(rep.text, 400) };
  // the schema's placeholders sometimes come back half copied: only a real value stays
  report.peak = String(report.peak || "").match(/10x\+|3-5x|2x|1\.5x|fail/i)?.[0]?.toLowerCase() || null;
  report.peakWhen = String(report.peakWhen || "").match(/t\+5 ?min|t\+30 ?min|t\+2 ?h|beyond/i)?.[0]?.toLowerCase() || null;
  const crowd = history.map(h => h.crowd).filter(Boolean);
  const out = {
    at: Date.now(), ms: Date.now() - started, mint: card.mint, symbol: card.symbol, cast: cast.map(a => ({ name: a.name, role: a.role, real: !!a.real })), rounds: history,
    curve: crowd.map((c, i) => ({ t: history[i].round, attention: c.attention, buyers: c.buyers, sellers: c.sellers, sentiment: c.sentiment, priceMove: c.priceMove, holders: c.holdersTrend })),
    report, usage,
  };
  log(`[swarm] ${card.symbol}: ${usage.calls} calls on ${usage.provider}, ${out.ms} ms → ${report.crowdVerdict || "?"} · narrative ${report.narrativeStrength ?? "?"} · peak ${report.peak || "?"}`);
  return out;
}
