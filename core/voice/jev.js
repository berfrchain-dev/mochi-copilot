// Jev, TypeSafe AI's System One model: typed decisions, no prose. Given the scan it answers in
// a few hundred milliseconds direct (about 3.5 s through JevStation) how Jimo should feel about a token (the vibe), how risky it is,
// whether a bundle is a risk play real traders are chasing, and whether a disciplined degen
// would take a small position. $0.042 per million input tokens, output free: a judgment costs
// about a hundredth of a cent. Optional: without TYPESAFE_API_KEY the reflex voice judges by
// its own rules. Text only: the picture never goes here.

const DEFAULT_URL = "https://api.typesafe.ai/v1/systemone";

export class Jev {
  constructor({ keys = () => ({}), log = console.log } = {}) {
    this.keys = keys; this.log = log;
    this.cache = new Map();
    this.hour = { at: Date.now(), n: 0 };
    this.hourlyCap = Number(process.env.JIMO_JEV_HOURLY) || 60;   // Jev now answers the open-page take too
    this.stats = { calls: 0, errors: 0, inTokens: 0, lastMs: null, credits: null };
  }
  get key() { return this.keys().typesafeKey || process.env.TYPESAFE_API_KEY || process.env.JEVSTATION_API_KEY || null; }
  // the ⚙ value wins when set; an empty one means the .env, else TypeSafe direct
  get url() { return (this.keys().jevUrl || process.env.JEV_URL || DEFAULT_URL).trim(); }
  get reseller() { return /jevstation/i.test(this.url); }
  get configured() { return !!this.key; }

  async ask(state, questions, { timeout = 6000 } = {}) {
    if (!this.key) return null;
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeout);
    const started = Date.now();
    this.stats.calls++;
    try {
      // a reseller charges one credit up to 8000 characters of state: the state is kept under it
      let stateText = typeof state === "string" ? state : JSON.stringify(state);
      if (stateText.length > 7900) stateText = stateText.slice(0, 7900);
      const res = await fetch(this.url, { method: "POST", headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "jev-latest", state: stateText, questions }), signal: ctrl.signal });
      const json = await res.json().catch(() => null);
      // TypeSafe answers { model, answers, usage }; JevStation wraps it in { code, message, data }
      const body = json && json.data && json.code != null ? json.data : json;
      if (!res.ok || (json?.code != null && json.code !== 0)) { this.stats.errors++; this.log(`[jev] ${res.status} ${String(json?.message || JSON.stringify(json)).slice(0, 120)}`); return null; }
      this.stats.lastMs = body?.latency_ms || Date.now() - started; this.stats.inTokens += body?.usage?.input_tokens || 0;
      if (body?.credits_remaining != null) this.stats.credits = body.credits_remaining; else if (body?.credits?.remaining != null) this.stats.credits = body.credits.remaining;
      return body?.answers || null;
    } catch (e) { this.stats.errors++; this.log(`[jev] ${e.name === "AbortError" ? "timeout" : e.message}`); return null; }
    finally { clearTimeout(t); }
  }

  // the judgment on a token card: vibe, risk, risk play, apeable; cached per token for a minute
  async judge(card) {
    if (!this.key || !card?.mint) return null;
    const hit = this.cache.get(card.mint);
    if (hit && Date.now() - hit.at < (hit.value ? 600000 : 30000)) return hit.value;
    if (Date.now() - this.hour.at > 3600000) this.hour = { at: Date.now(), n: 0 };
    if (this.hour.n >= this.hourlyCap) { this.log(`[jev] hourly cap (${this.hourlyCap}) reached, judging by rules until it resets`); return null; }
    this.hour.n++;
    const state = {
      token: { name: card.name, ticker: card.symbol, description: (card.description || "").slice(0, 300), launchpad: card.launchpad || card.platform, pairedIn: card.quote, sameTickerLaunchesLastHour: card.wave },
      playbook: card.entry, offchainResearch: card.research?.brief || null, swarmRehearsal: card.swarm?.report || null, verdict: card.verdict, reasons: card.reasons, volumeQuality: card.organic, feesPaid: card.fees, wallets: card.wallets, holdersOnChain: card.liveHolders, holderMap: card.holders, narrative: card.narrative,
      launch: card.chain ? { uniqueBuyers: card.chain.uniqueBuyers, bundlePct: card.chain.bundlePct, sniperPct: card.chain.sniperPct, devPct: card.chain.devPct, busy: card.chain.busy } : null,
      market: card.market ? { mcapUsd: card.market.mcapUsd, liquidityUsd: card.market.liquidityUsd, change5mPct: card.market.change5mPct, buys5m: card.market.buys5m, sells5m: card.market.sells5m } : null,
      dev: card.dev, people: card.people, rug: card.rug, socials: card.socials,
      // what the tape and the structure say, weighed against the pool and the hand (no fixed % rules):
      // FUD needs one of these facts; parked / pooled / custodied supply is not a dumping hand
      evidence: card.evidence ? { mood: card.evidence.mood, pressure: card.evidence.pressure, bullish: card.evidence.bullish, facts: (card.evidence.facts || []).slice(0, 5) } : null,
      holdersWhoTheyAre: card.holders ? { anonymousTop10Pct: card.holders.anonTop10Pct ?? null, parked: (card.holders.parked || []).slice(0, 4), named: (card.holders.named || []).slice(0, 3) } : null,
      tapeNow: card.tapeAlert ? { linkedSellers: card.tapeAlert.linkedSellers, devSoldSol: card.tapeAlert.devSold, sideFlowPct: card.tapeAlert.sideFlowPct, handStillHoldsPct: card.tapeAlert.hand?.leftPct ?? null } : null,
    };
    const questions = {
      vibe: { type: "choice", instructions: "How should a degen trench copilot feel about this token right now?", criteria: { laugh: "the name, picture or lore is genuinely funny or absurd", hype: "real demand: organic volume, net buyers, real fees paid, smart wallets early", fud: "a larp or a trap: fake/bot volume, farmers or dumpers in, serial dev, dead socials, rug signs", meh: "nothing special either way, too early or too thin to say" } },
      risk: { type: "score", instructions: "How likely is the owner to lose most of a position taken now?", criteria: ["very unlikely: organic, real fees, real holders", "unlikely", "coin flip", "likely: churn, bundle, dumpers in", "near certain: rug or wash volume"] },
      riskPlay: { type: "noul", instructions: "Is this a bundled or sniped launch that real traders are chasing anyway (a risk play worth stating, not a no)?", criteria: { true: "bundle/snipers/insiders present AND many real traders with net buyers and real fees", false: "no bundle, or no real traders behind it" } },
      apeable: { type: "noul", instructions: "Would a disciplined degen take a small position right now?", criteria: { true: "narrative alive, volume organic, fees real, no farmer dumping, acceptable top holders", false: "anything fake, thin, farmed or too early" } },
    };
    const a = await this.ask(state, questions);
    const value = a ? { vibe: a.vibe?.choice || null, vibeConfidence: a.vibe?.confidence ?? null, vibeProbs: a.vibe?.probabilities || null, risk: a.risk?.score ?? null, riskPlay: a.riskPlay?.noul ?? null, apeable: a.apeable?.noul ?? null, ms: this.stats.lastMs } : null;
    this.cache.set(card.mint, { at: Date.now(), value });
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value);
    return value;
  }
}
