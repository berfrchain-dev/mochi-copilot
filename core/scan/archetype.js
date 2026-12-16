// What kind of story a token is, and how good that story is by its own kind's rules. A meme lives
// on attention: buzz, being the one the wave chose, a joke people repeat. A news token lives on an
// event: how fresh it is, who reported it, whether this is the first ticker on it. A tech token
// (AI agent, utility, infra, fintech) lives on the thing working: code seen on the site, a GitHub
// with commits, docs, a product live, a team with a name. A culture token (a celebrity, a
// politician) lives on the figure: an official account or a confirmed backer, and the risk is
// impersonation. Judging a tech token by its buzz, or a meme by its GitHub, is the mistake.
//
// Pure and fast: reads what the scan already holds (the lexicon, the meta radar, the research
// brief, the site audit, GitHub, X, the wave), no network. Where a number must be judged
// (followers, buzz, commits, stars) it is ranked against the values Jimo has graded before, with a
// log-scale prior until there are enough. Every final grade files the type and its quality bucket
// with the PnL (archetype-memory.json), so `paidBefore` says how that kind of story at that
// quality actually paid here.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";

const FILE = path.join(CONFIG.dataDir, "archetype-memory.json");
const TYPES = ["meme", "news", "tech", "culture"];
const EDGES = [0, 0.25, 0.5, 0.75];     // quality buckets
const MIN_CASES = 8;                    // a bucket speaks after this many grades
const MIN_SEEN = 20;                    // a metric is ranked, not guessed, after this many samples
const SEEN_CAP = 400;
const PRIOR = 0.4, PRIOR_W = 0.25;      // thin evidence stays near a cautious prior
const DAY = 86400000;

let memory = null;
function load() {
  if (memory) return memory;
  memory = readJson(FILE, null) || {};
  memory.graded ||= 0; memory.types ||= {}; memory.seen ||= {};
  return memory;
}
export function _reset() { memory = null; }   // tests: drop the RAM copy, the next read comes from disk

const clamp = v => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
const r2 = v => Math.round(v * 100) / 100;
const short = v => (v >= 1e6 ? `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}k` : String(Math.round(v)));
const known = s => !!s && !/^(unknown|none|n\/a|null|nobody|no one)\b/i.test(String(s).trim());

// a number against what Jimo has graded: the share of seen values below it; a prior until then
const PRIORS = {
  followers: v => clamp(Math.log10(1 + v) / 5),       // 100 → .4, 1k → .6, 10k → .8, 100k → 1
  buzz: v => clamp(v / 100),
  commits: v => clamp(Math.log10(1 + v) / 2.7),       // 10 → .39, 100 → .74, 500 → 1
  stars: v => clamp(Math.log10(1 + v) / 2.5),         // 10 → .42, 100 → .8
};
function rank(metric, v) {
  if (v == null || !Number.isFinite(v)) return { v: null, ranked: false };
  const seen = load().seen[metric];
  if (!seen || seen.length < MIN_SEEN) return { v: PRIORS[metric](v), ranked: false };
  let below = 0; for (const x of seen) below += x < v ? 1 : x === v ? 0.5 : 0;
  return { v: below / seen.length, ranked: true };
}
const top = r => (r.ranked ? ` (top ${Math.max(1, Math.round((1 - r.v) * 100))}% seen)` : "");

// the sources: a wire or a newsroom proves an event happened; a chart, a scraper or a post proves
// only that someone typed the ticker
const NEWS = /(^|\.)(reuters|apnews|bbc|cnn|nytimes|theguardian|bloomberg|wsj|ft|cnbc|foxnews|nbcnews|abcnews|cbsnews|washingtonpost|forbes|axios|politico|npr|aljazeera|independent|usatoday|nypost|businessinsider|theverge|techcrunch|wired|arstechnica|espn|variety|hollywoodreporter|billboard|rollingstone|tmz|people|time|newsweek|latimes|economist|coindesk|cointelegraph|theblock|decrypt|blockworks|dlnews|bitcoinmagazine|news\.yahoo)\.(com|co\.uk|org|net|co|co\.jp)$/i;
const WEAK = /(^|\.)(x|twitter|reddit|youtube|youtu|tiktok|medium|binance|tradingview|facebook|instagram|threads|t|telegram|discord|linktr|substack|blogspot|wordpress|quora|pinterest)\.(com|me|ee|be|net|org)$/i;
const NEWS_WORDS = /\b(breaking|announc(ed|es|ement)|arrested|dies|died|passed away|elected|lawsuit|sued|hacked|signed|banned|tweeted|confirm(ed|s)|leaked|scandal|verdict|indicted|revealed|yesterday|this week|just (said|posted|dropped))\b/i;
const TECH_WORDS = /\b(protocol|platform|sdk|api|infra(structure)?|dapp|framework|open[- ]source|terminal|toolkit|launchpad|staking|yield|vault|bridge|oracle|inference|compute|depin|zk|layer ?[12]|plugin|extension|engine|agent framework|trading bot|ai agent)\b/i;
const KOL_WORDS = /\b(kols?|trending|viral|went viral|tiktok|influencers?|called by|shill(ed)?|top gainer|ansem|murad|retweet(ed)?|quote tweet(ed)?|\d+(\.\d+)?[km] views|millions of views)\b/i;
const OFFICIAL_WORDS = /\b(official|confirmed|launched by|deployed by|endorsed|backed by|his own|her own|their own|tweeted the ca|posted the ca)\b/i;
const FAKE_WORDS = /\b(impersonat\w*|fake|not affiliated|unaffiliated|parody|fan[- ]made|no affiliation|not official|unofficial)\b/i;
const host = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

// everything the scan holds that the story can be judged on, in one shape
function read(record, now) {
  const tok = record.token || {}, n = record.narrative || null, meta = record.meta || null, res = record.research || null;
  const rb = res?.brief || null, model = !!rb && !rb.heuristic;
  const site = res?.siteAudit || record.osint?.website?.audit || null;
  const gh = record.osint?.github?.has ? record.osint.github : null;
  const ghLink = !!(tok.socials?.github || site?.github || gh);
  const ot = record.osint?.twitter?.has && !record.osint.twitter.community ? record.osint.twitter : null, rx = res?.x || null;
  const joined = rx?.joined ? Date.parse(rx.joined) : NaN;
  const x = ot || rx ? {
    followers: ot?.followers ?? rx?.followers ?? null,
    ageDays: ot?.ageDays ?? (Number.isFinite(joined) ? Math.floor((now - joined) / DAY) : null),
    verified: !!(ot?.verified || rx?.verified), farmed: !!ot?.farmed, matches: ot?.handleMatches ?? null, exists: ot ? ot.exists !== false : true,
  } : null;
  const web = Array.isArray(res?.web) ? res.web : [];
  const desc = String(tok.description || "");
  const text = `${tok.name || ""} ${tok.symbol || ""} ${desc}`;
  const blob = [rb?.what, rb?.who, rb?.backing, rb?.buzzWhere, ...(rb?.events || []), ...(rb?.offchainRisks || []), ...web.map(w => w.title)].filter(Boolean).join(" · ");
  const ed = rb?.eventDate ? Date.parse(rb.eventDate) : NaN;
  const eventDays = Number.isFinite(ed) ? (now - ed) / DAY : null;
  // the web pages by credibility of their domain
  let credible = 0, weak = 0, other = 0;
  for (const w of web) { const h = host(w.url); if (w.aggregator || WEAK.test(h)) weak++; else if (NEWS.test(h)) credible++; else if (h) other++; }
  return { tok, n, meta, res, rb, model, site, gh, ghLink, x, web, desc, text, blob, eventDays, src: { credible, weak, other, total: credible + weak + other }, wv: record.waveInfo || null, handle: record.people?.handle || null };
}

// which kind of story the evidence points to: votes from the model, the lexicon, the site, the
// events; a vote is as loud as the evidence behind it
function vote(c) {
  const v = { meme: 0, news: 0, tech: 0, culture: 0 }, from = { meme: [], news: [], tech: [], culture: [] };
  const add = (t, w, why) => { v[t] += w; if (why) from[t].push(why); };
  const rb = c.rb, meta = c.n?.meta;
  if (c.model && TYPES.includes(rb.archetype)) add(rb.archetype, 1.5 * (0.5 + clamp((rb.confidence ?? 50) / 100) / 2), "the research brief");
  if (meta === "ai") add("tech", 0.45, "AI words"); else if (meta === "fintech") add("tech", 0.35, "fintech words");
  else if (meta === "animal" || meta === "culture" || meta === "food") add("meme", 0.6, `${meta} meme words`);
  else if (meta === "celeb" || meta === "political") add("culture", 0.7, `${meta === "celeb" ? "celebrity" : "political"} figure in the name`);
  if (c.site?.web3 || c.site?.backend) add("tech", 0.6, "app code on the site");
  if (c.site?.docs) add("tech", 0.3, "docs");
  if (c.ghLink) add("tech", c.gh?.active ? 0.8 : 0.5, "a GitHub");
  if (c.site?.utility) add("tech", 0.3);
  if (rb?.productLive === true) add("tech", 0.6, "a live product");
  if (TECH_WORDS.test(c.desc)) add("tech", 0.3, "tech words in the description");
  if (rb?.events?.length && c.eventDays != null) add("news", 0.8, "a dated event");
  else if (rb?.events?.length && c.model) add("news", 0.25);
  if (/news/i.test(rb?.buzzWhere || "")) add("news", 0.4, "talk in the news");
  if (c.src.credible) add("news", Math.min(0.6, 0.3 * c.src.credible), "news outlets");
  if (NEWS_WORDS.test(c.desc)) add("news", 0.3, "news words in the description");
  if (c.x?.verified && meta && /celeb|political/.test(meta)) add("culture", 0.3);
  const total = TYPES.reduce((s, t) => s + v[t], 0);
  if (total > 0) add("meme", 0.25);   // the trenches' base rate: a launch with any story is a meme until shown otherwise
  return { v, from, total };
}

// shared parts: the wave and the buzz mean the same in every kind of story
const waveV = wv => !wv || !wv.role || wv.role === "unknown" ? null : wv.role === "runner" ? (wv.suspicious ? 0.6 : 0.9) : wv.role === "original" ? 0.7 : wv.role === "alone" ? 0.55 : wv.role === "contender" ? 0.45 : wv.role === "original overtaken" ? 0.3 : wv.role === "copy" ? 0.1 : null;
const waveFact = wv => (wv?.role === "runner" ? `runner of a ${wv.count}-launch wave` : wv?.role === "copy" ? `copy: ${wv.runner?.symbol || "another"} is the runner of ${wv.count}` : wv?.role === "original overtaken" ? `original, overtaken by ${wv.runner?.symbol || "a copy"}` : wv?.role === "original" ? `first of ${wv.count} with the name` : null);
function buzzPart(c, w) {
  if (!c.rb || !Number.isFinite(c.rb.buzz)) return null;
  const r = rank("buzz", c.rb.buzz);
  return { k: "buzz", v: r.v, w: c.model ? w : w / 2, fact: `buzz ${Math.round(c.rb.buzz)}${c.rb.buzzWhere && known(c.rb.buzzWhere) ? ` on ${c.rb.buzzWhere}` : ""}${top(r)}${c.model ? "" : " (from snippets)"}` };
}
const firstPart = (c, w) => (c.rb?.firstMover == null ? null : { k: "firstMover", v: c.rb.firstMover ? 0.85 : 0.2, w, fact: c.rb.firstMover ? "first mover on the story" : "not the first on this story" });
function xPart(c, w, ageMatters) {
  if (!c.x) return null;
  if (c.x.exists === false) return { k: "x", v: 0.05, w, fact: "the X account does not exist" };
  const f = rank("followers", c.x.followers), age = c.x.ageDays;
  const ageV = age == null ? null : age >= 180 ? 0.9 : age >= 30 ? 0.7 : age >= 7 ? 0.45 : 0.25;
  let v = f.v == null ? ageV : ageV == null ? f.v : ageMatters ? 0.5 * f.v + 0.5 * ageV : 0.75 * f.v + 0.25 * ageV;
  if (v == null) return null;
  if (c.x.farmed) v *= 0.5;
  if (c.handle?.lastWeek >= 3) v *= 0.4;   // an X fronting three launches this week is a farm's megaphone
  const bits = [c.x.followers != null ? `X ${short(c.x.followers)} followers${top(f)}` : "X account", age != null ? `${age}d old` : null, c.handle?.lastWeek >= 3 ? `fronting ${c.handle.lastWeek} launches this week` : null].filter(Boolean);
  return { k: "x", v: clamp(v), w, fact: bits.join(", ") };
}

function memeParts(c, flags) {
  const P = [], wv = c.wv, n = c.n, meta = c.meta;
  P.push(buzzPart(c, 0.2));
  P.push(waveV(wv) == null ? null : { k: "wave", v: waveV(wv), w: 0.15, fact: waveFact(wv) });
  P.push(firstPart(c, 0.1));
  if (meta?.heat != null) {
    // many same-word launches with no credible runner is a farm milking a word, not a meta
    const farm = meta.heat >= 0.5 && (!wv || wv.count < 2 || wv.runner?.credible === false || wv.suspicious);
    if (farm) flags.push("launch farm");
    P.push({ k: "heat", v: farm ? meta.heat * 0.35 : meta.heat, w: 0.1, fact: meta.heat >= 0.5 ? (farm ? `its words are being farmed (heat ${r2(meta.heat)}, no runner)` : `hot meta (heat ${r2(meta.heat)})`) : null });
  }
  if (meta?.history != null) P.push({ k: "history", v: meta.history, w: 0.1, fact: meta.history >= 0.6 ? `its words paid before (${r2(meta.history)})` : meta.history <= 0.4 ? `its words bled before (${r2(meta.history)})` : null });
  P.push(xPart(c, 0.1, false));
  if (c.rb) { const hit = c.blob.match(KOL_WORDS); P.push({ k: "kol", v: hit ? 0.8 : c.model ? 0.35 : null, w: 0.1, fact: hit ? `${hit[0].toLowerCase()} in the findings` : null }); }
  // a character or a joke people can repeat: the brief names one, the lexicon sees an animal or a culture meme
  if (c.rb || n) {
    let v = 0.4; const what = c.model && known(c.rb.what) ? c.rb.what : null;
    if (what) v += 0.25; if (n && /animal|culture|food/.test(n.meta)) v += 0.15; if (n?.flags?.thesis) v += 0.1;
    P.push({ k: "character", v: clamp(v), w: 0.1, fact: what ? `the joke: ${what.length > 70 ? what.slice(0, 67) + "…" : what}` : null });
  }
  if (n?.flags) {
    const f = n.flags, runner = wv?.role === "runner";
    const v = 0.75 - (f.copycat && !runner ? 0.35 : 0) - (f.derivative ? 0.25 : 0) - (f.spammy ? 0.3 : 0) - (f.lowEffort ? 0.1 : 0) - (f.mismatch ? 0.05 : 0);
    const bad = [f.copycat && !runner && "copycat", f.derivative && "derivative", f.spammy && "spammy", f.lowEffort && "no description"].filter(Boolean);
    P.push({ k: "name", v: clamp(v), w: 0.05, fact: bad.length ? `name: ${bad.join(", ")}` : null });
  }
  return P;
}

function newsParts(c, flags) {
  const P = [], rb = c.rb;
  if (rb) P.push({ k: "event", v: rb.events?.length ? Math.min(0.85, 0.6 + 0.1 * (rb.events.length - 1)) : 0.15, w: 0.2, fact: rb.events?.length ? `event: ${String(rb.events[0]).slice(0, 70)}` : "no event found" });
  if (c.eventDays != null) {
    // the attention of a news story halves every ~3 days; an event a day or two ahead is anticipation
    const d = c.eventDays, v = d < -2 ? 0.55 : d < 0 ? 0.8 : Math.pow(0.5, d / 3);
    if (d > 14) flags.push("stale news");
    P.push({ k: "recency", v, w: 0.3, fact: d < 0 ? `event in ${Math.ceil(-d)}d` : `event ${d < 1 ? "today" : `${Math.floor(d)}d ago`}` });
  }
  const model = { credible: 0.9, mixed: 0.6, weak: 0.3, none: 0.1 }[rb?.sources] ?? null;
  const dom = c.src.total ? (c.src.credible + 0.45 * c.src.other + 0.15 * c.src.weak) / c.src.total : null;
  const sv = model != null && dom != null ? (model + dom) / 2 : model ?? dom;
  if (sv != null) P.push({ k: "sources", v: sv, w: 0.2, fact: c.src.credible ? `${c.src.credible} news outlet${c.src.credible > 1 ? "s" : ""} of ${c.src.total} pages` : c.src.total ? `no news outlet in ${c.src.total} pages (charts / posts only)` : `sources ${rb.sources}` });
  P.push(firstPart(c, 0.15));
  P.push(buzzPart(c, 0.1));
  P.push(waveV(c.wv) == null ? null : { k: "wave", v: waveV(c.wv), w: 0.1, fact: waveFact(c.wv) });
  return P;
}

function techParts(c, flags) {
  const P = [], s = c.site, rb = c.rb, gh = c.gh;
  if (s) {
    let v = s.verdict === "real" ? 0.85 : s.verdict === "thin" ? 0.4 : 0.05;
    if (s.builder) v -= 0.1; if (s.placeholders >= 2) v -= 0.1;
    if (s.verdict === "larp") flags.push("larp site");
    P.push({ k: "site", v: clamp(v), w: 0.2, fact: `site ${s.verdict}${s.verdict === "larp" && s.red?.[0] ? `: ${s.red[0]}` : s.verdict === "real" && s.evidence?.[0] ? `: ${s.evidence.slice(0, 2).join(", ")}` : ""}` });
    // utility words with the scripts read and no wallet or backend code: the promise is the product
    const noCode = s.utility && s.codeSeen && !s.web3 && !s.backend;
    if (noCode) flags.push("utility words without code");
    P.push(s.web3 || s.backend ? { k: "code", v: 0.85, w: 0.15, fact: s.web3 ? "wallet / on-chain code on the site" : "the site talks to a backend" } : noCode ? { k: "code", v: 0.05, w: 0.15, fact: s.verdict === "larp" ? null : "promises an app, no code behind it" } : s.codeSeen ? { k: "code", v: 0.3, w: 0.15 } : null);
    P.push({ k: "docs", v: s.docs ? 0.8 : 0.3, w: 0.1, fact: s.docs ? "docs linked" : null });
    P.push({ k: "ca", v: s.otherCa ? 0 : s.caOnSite ? 0.8 : 0.4, w: 0.05, fact: s.otherCa ? "the site carries another CA" : s.caOnSite ? "CA on the site" : null });
  }
  if (gh?.ok) {
    const cm = rank("commits", gh.commitCount), st = rank("stars", gh.stars);
    let v = gh.active ? 0.5 + 0.25 * (cm.v ?? 0.4) + 0.25 * (st.v ?? 0.4) : 0.3;
    if (gh.isFork) v = Math.min(v, 0.15);
    P.push({ k: "github", v: clamp(v), w: 0.2, fact: gh.isFork ? "GitHub is a fork" : `GitHub ${gh.active ? "active" : "quiet"}${gh.commitCount != null ? `, ${gh.commitCount} commits${top(cm)}` : ""}${gh.stars != null ? `, ${gh.stars} stars` : ""}` });
  } else if (gh?.has) P.push({ k: "github", v: 0.1, w: 0.2, fact: "GitHub linked but not found" });
  else if (s || rb) P.push({ k: "github", v: c.ghLink ? 0.4 : 0.1, w: 0.2, fact: c.ghLink ? null : "no GitHub" });
  if (rb?.productLive != null) P.push({ k: "product", v: rb.productLive ? 0.9 : 0.15, w: 0.15, fact: rb.productLive ? "product live" : "no product live" });
  if (rb) {
    const team = rb.team === "named" ? 0.85 : rb.team === "anon" ? 0.3 : known(rb.who) ? 0.6 : null;
    const backed = known(rb.backing);
    if (team != null) P.push({ k: "team", v: clamp(team + (backed ? 0.1 : 0)), w: 0.1, fact: team >= 0.6 ? `team: ${known(rb.who) ? String(rb.who).slice(0, 50) : "named"}${backed ? `, backed by ${String(rb.backing).slice(0, 30)}` : ""}` : rb.team === "anon" ? "anonymous team" : null });
  }
  P.push(xPart(c, 0.05, true));
  return P;
}

function cultureParts(c, flags) {
  const P = [], rb = c.rb, x = c.x;
  const figure = /celeb|political/.test(c.n?.meta || "");
  // official: a verified account that is the token's own, with a following; a blue check alone is bought
  const f = rank("followers", x?.followers);
  const official = !!(x?.verified && x.matches !== false && (f.v ?? 0) >= 0.7);
  const confirmed = !!(c.model && known(rb.backing) && OFFICIAL_WORDS.test(c.blob));
  const fake = FAKE_WORDS.test(c.blob);
  if (fake || (figure && !official && !confirmed)) flags.push("impersonation risk");
  if (x || rb) P.push({ k: "official", v: official ? 0.85 : x?.verified ? 0.45 : 0.15, w: 0.3, fact: official ? `official X (${short(x.followers)} followers, verified)` : fake ? "the findings call it unofficial" : figure ? "no official account: impersonation risk" : null });
  if (rb) P.push({ k: "backer", v: confirmed ? 0.9 : known(rb.backing) ? 0.5 : 0.15, w: 0.2, fact: confirmed ? `confirmed by ${String(rb.backing).slice(0, 40)}` : known(rb.backing) ? null : "no backer confirms it" });
  P.push(buzzPart(c, 0.2));
  P.push(waveV(c.wv) == null ? null : { k: "wave", v: waveV(c.wv), w: 0.15, fact: waveFact(c.wv) });
  P.push(firstPart(c, 0.05));
  P.push(xPart(c, 0.1, false));
  return P;
}

const PARTS = { meme: memeParts, news: newsParts, tech: techParts, culture: cultureParts };
const CAPS = { "larp site": 0.25, "utility words without code": 0.3, "impersonation risk": 0.3, "stale news": 0.3 };

// how good the story is by its kind's rules: weighted mean of the parts that are known, pulled to a
// cautious prior when few are; the hard flags cap it whatever the rest says
function judge(type, c) {
  const flags = [];
  const P = PARTS[type](c, flags).filter(p => p && p.v != null);
  const W = P.reduce((s, p) => s + p.w, 0);
  let q = (P.reduce((s, p) => s + p.v * p.w, 0) + PRIOR * PRIOR_W) / (W + PRIOR_W);
  if (c.wv?.role === "copy" && !c.wv.suspicious && c.wv.runner?.credible !== false) { flags.push("copy"); q = Math.min(q, 0.3); }
  for (const f of flags) if (CAPS[f] != null) q = Math.min(q, CAPS[f]);
  const parts = {}; for (const p of P) parts[p.k] = r2(p.v);
  const facts = P.filter(p => p.fact).map(p => ({ fact: p.fact, s: p.w * Math.abs(p.v - 0.5) + (p.v <= 0.1 || p.v >= 0.85 ? 0.05 : 0) })).sort((a, b) => b.s - a.s).map(f => f.fact);
  return { quality: r2(clamp(q)), parts, facts, flags, coverage: W };
}

function missingFor(type, c) {
  const out = [];
  if (!c.rb) out.push("research brief (open the page or hardscan)");
  else if (!c.model) out.push("a model brief (this one is from snippets)");
  if (type === "news") { if (c.eventDays == null) out.push("the event date"); if (!c.src.total && !c.rb?.sources) out.push("sources for the event"); }
  if (type === "tech") {
    if (!c.site) out.push("a site audit"); else if (!c.site.codeSeen) out.push("the site's scripts read (deep scan)");
    if (!c.gh && c.ghLink) out.push("the GitHub read"); if (c.rb && c.rb.productLive == null) out.push("whether the product is live");
    if (c.rb && (!c.rb.team || c.rb.team === "unknown")) out.push("who the team is");
  }
  if (type === "culture" && !c.x) out.push("the X account read (verified, followers)");
  if ((type === "meme" || type === "culture") && !c.wv) out.push("the wave read (runner or copy)");
  if (type === "meme" && !c.x && c.tok.socials?.twitter) out.push("the X account read");
  return out.slice(0, 4);
}

function bucketOf(q) { return `q${Math.round(EDGES.filter(e => q >= e).pop() * 100)}`; }
function paid(type, quality) {
  const slot = load().types[type]?.[bucketOf(quality)];
  const lo = EDGES.filter(e => quality >= e).pop(), hi = EDGES.find(e => e > lo) ?? 1;
  if (!slot?.n) return { bucket: `${lo}-${hi}`, n: 0, meanPnl: null, bigShare: null, rugShare: null, speaks: false };
  return { bucket: `${lo}-${hi}`, n: slot.n, meanPnl: Math.round(slot.pnl / slot.n), bigShare: r2(slot.big / slot.n), rugShare: r2(slot.rugs / slot.n), speaks: slot.n >= MIN_CASES };
}

export function archetypeOf(record, { now = Date.now() } = {}) {
  const c = read(record || {}, now), { v, from, total } = vote(c);
  const ranked = TYPES.map(t => [t, v[t]]).sort((a, b) => b[1] - a[1]);
  if (total < 0.4) {
    const missing = ["research brief (open the page or hardscan)", c.tok.socials?.website ? null : "a website", c.tok.socials?.twitter ? null : "an X account", "a name the lexicon reads"].filter(Boolean);
    return { type: "unknown", confidence: 0, quality: PRIOR, edge: PRIOR, parts: {}, why: ["nothing known about the story yet"], missing: missing.slice(0, 4), flags: [], alt: null, paidBefore: paid("unknown", PRIOR) };
  }
  const [type, best] = ranked[0], second = ranked[1][1];
  // sure when one kind clearly leads and there is a lot of evidence; a name alone never makes it sure
  let confidence = (best / total) * (1 - Math.exp(-total / 1.5));
  if (!c.rb) confidence = Math.min(confidence, 0.4);
  else if (!c.model) confidence = Math.min(confidence, 0.6);
  const j = judge(type, c);
  // the facts carry the flags already (a larp site, no code, no official account), strongest first
  const why = [...j.facts];
  if (from[type][0] && why.length < 4) why.push(`${type}: ${from[type].slice(0, 2).join(", ")}`);
  const alt = second > 0 && second >= best * 0.6 ? { type: ranked[1][0], quality: judge(ranked[1][0], c).quality } : null;
  if (alt) why.push(`could be ${alt.type} too (quality ${alt.quality})`);
  const paidBefore = paid(type, j.quality);
  // the edge: the quality, moved by how this kind at this quality paid here once the bucket speaks
  const edge = paidBefore.speaks ? clamp(j.quality + Math.max(-0.25, Math.min(0.25, paidBefore.meanPnl / 150))) : j.quality;
  return { type, confidence: r2(clamp(confidence)), quality: j.quality, edge: r2(edge), parts: j.parts, why: [...new Set(why)].slice(0, 4), missing: missingFor(type, c), flags: j.flags, alt, paidBefore };
}

// A final grade files the token's type and quality bucket with its PnL, and the numbers it was
// judged on, so the next ranks are against what Jimo has actually graded
export function learnArchetype(record, { pnlPct, rugged }) {
  const a = record.archetype || archetypeOf(record);
  const m = load(), pnl = Math.max(-100, Math.min(300, pnlPct ?? -100));
  const t = m.types[a.type] ||= {}, slot = t[bucketOf(a.quality)] ||= { n: 0, pnl: 0, big: 0, rugs: 0 };
  slot.n++; slot.pnl += rugged ? -100 : pnl; if (!rugged && pnl >= 50) slot.big++; if (rugged) slot.rugs++;
  const c = read(record, Date.now());
  const samples = { followers: c.x?.followers, buzz: c.rb && c.model ? c.rb.buzz : null, commits: c.gh?.commitCount, stars: c.gh?.stars };
  for (const [k, val] of Object.entries(samples)) if (val != null && Number.isFinite(val)) { const s = m.seen[k] ||= []; s.push(val); if (s.length > SEEN_CAP) s.splice(0, s.length - SEEN_CAP); }
  m.graded++;
  try { writeText(FILE, JSON.stringify(m)); } catch { /* memory stays in RAM */ }
  return { type: a.type, quality: a.quality, bucket: bucketOf(a.quality), n: slot.n };
}

export function archetypeSummary() {
  const m = load();
  const rows = {};
  for (const [type, t] of Object.entries(m.types)) rows[type] = EDGES.map(e => { const s = t[`q${Math.round(e * 100)}`]; return { from: e, n: s?.n || 0, meanPnl: s?.n ? Math.round(s.pnl / s.n) : null, bigShare: s?.n ? r2(s.big / s.n) : null }; });
  return { graded: m.graded, types: rows, seen: Object.fromEntries(Object.entries(m.seen).map(([k, s]) => [k, s.length])) };
}
