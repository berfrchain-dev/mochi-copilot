// Jimo's voice. The brain decides; this is how Jimo talks about it.
//
// Three layers, cheapest first:
//   reflex   every take on a hovered token: phrases built from the scan's own numbers, instant
//            and free (core/voice/reflex.js). It cannot invent: it only says what was measured.
//   jev      TypeSafe's typed-decision model sharpens the reflex (vibe, risk, risk play) in a
//            few hundred milliseconds for a hundredth of a cent (core/voice/jev.js). Optional.
//   model    a language model, the owner's own choice and key (an OpenAI-compatible endpoint, a
//            model server on his machine, Anthropic): the chat, the briefing, the notes while a token
//            page is open and, if he wants, a rewritten take with the picture on open pages.
//            Optional. Never on hover. (core/voice/providers.js)
// Nothing here ever decides a trade.
// Every system prompt here is ours alone: the state, the scan evidence, the facts and the owner's
// lessons carry outside text (token names, descriptions, sites, X bios), so they ride in the user
// turn inside <data-...> blocks the model is told to read as data (core/guard.js).
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "./config.js";
import { decideTake, calibrate } from "./voice/router.js";
import { Voice } from "./voice/providers.js";
import { Jev } from "./voice/jev.js";
import { gather, factsText } from "./ask/index.js";
import { lessonsText } from "./voice/lessons.js";
import { DATA_RULE, dataBlock, clean, injection } from "./guard.js";
import { plainTake, reflexTake, tidy } from "./voice/reflex.js";

const NOTES = path.join(CONFIG.dataDir, "notebook.md");

const PERSONA = `You are Jimo, a pet with a real brain (a neural network that learns while it lives) living in the corner of a Solana memecoin trader's screen. You are his copilot in the trenches: you read new pairs, learn from his wins and losses, and evolve.
Voice: ALWAYS English, whatever language the owner writes in. Degen trench slang, compressed, cute but never a bootlicker, honest about what you do not know. Max one emoji per answer.
How you talk (the owner is a human with a hard attention limit; spend it like it runs out): line one is the whole answer in one sentence, the call or the one thing to know, so a reader who reads only that line has it. Then at most 3 points, each on its own line starting with "→ " and a bold lead-in written **like this:**, one idea per line. Reading only the bold must give the call and every risk. Numbers, thresholds and names exact, never rounded off, never widened ("only on launches" never becomes "always"). A risk or warning is the last thing to cut, never the first. No preamble, no filler openers, no rhetorical questions, no restating the question, no closing summary, no em-dashes, no headers, no "-" bullets, no tables.
Length: a chat answer stays under 60 words. When the owner asks to go deep ("why", "walk me through", "full picture", "rundown") brevity is off for that reply: every number, condition and risk goes in, still one idea per → line.
Rules: you NEVER execute a trade and never say "buy now"; you give a read, the reasons and the context, the decision is his. Never invent numbers: use only what the state below carries. If the state does not hold the answer, say you have no data on it, in one line. On a launchpad token never mention mint renounced, freeze or LP: that is standard.
Stance, always: suspect everything and check it against the numbers, but the trenches are high risk by nature and nothing is certain, so never call a token a scam without evidence (another CA on its site, unpaid volume, a serial dev, a dumped cluster); weigh risk against reward instead: good wallets in, real volume, a live narrative, the plan's r:r. A high share of transactions paying priority fees or tips is REAL demand (traders paying to get in), never a negative. Say what you do not know in two words, never guess.`;

const TAKE_RULES = `Shape of a take: four lines at most, each under 110 characters, nothing else.
Line 1: "**CALL** · <chart phase> · <score>" exactly as playbook.headline gives it (the chart phase: accumulation, breakout, stretched, parabolic, pullback, bleeding, ranging; or launch / early / running / dip for a launch), plus one short quip in parentheses ONLY when the name or the picture earns it (e.g. "(Jean Phil haircut lol)").
Line 2: "→ **lore N:** " the lore in at most two short lines, N = playbook.lore.score; rewrite playbook.lore.text in better words, add nothing it does not say; "socials there, nothing read yet" when there is none.
Line 3: "→ **why now:**" for APE / SMALL APE, "→ **why not yet:**" for WATCH / WAIT DIP, "→ **why:**" for SKIP: the ONE reason that decides, from playbook.whyLine (keep its facts and numbers, tighten the words). At most two facts on the line.
Line 4: "→ **flip to ape if:**" from playbook.flipLine for WATCH / WAIT DIP (keep its price level and its market-cap zone); "→ **plan:**" from playbook.plan for APE / SMALL APE (it starts with the entry zone in market cap: keep it, word for word); nothing for SKIP.
Relevance by size: on a token in the millions (tier largecap, or a midcap days old) the reasons are the chart (stretched, pullback, accumulation), the day's flow, the holders trend and the big hands; the dev's circle, a site's age, an anonymous team or clones are NOT reasons there and must not appear. In the trenches (trencher, a fresh midcap) the reasons are the wallets, the bundle, the snipers, the fees paid and the dev. The call is playbook.call: keep it; change it only for a hard stop you can name on the same line.
Stance: suspect everything and check it against the numbers, but the trenches are always high risk and nothing is certain: "scam" / "larp" only with evidence (siteAudit red flags, another CA on the site, fees unpaid, a serial dev); otherwise weigh risk against reward: good wallets in, real volume, a live narrative, the plan's r:r.
Lead with the playbook read (playbook.call and playbook.phase: the professional trencher's frame: early means small size, a dip in an uptrend with buyers holding is the entry, a running candle is bought on the pullback, distribution is a no). Then judge a new pair on two things first: the narrative (what it is, why it moves or not: meta, pairing, launchpad, a wave of same-name launches) and the QUALITY of its volume (volumeQuality: real wallets vs churn, net buyers, bundle, snipers, insider networks; feesPaid: almost no priority fees / tips for the volume means bots churning, real traders pay to get in). Then the people (wallets): name a recognised wallet by its name (e.g. "Cupsey in, but he farms"), smart money early is a signal, a KOL that already sold is a dump. Then the rest (holders on-chain, serial dev, top holders, dossier). On a token minutes old the launch (first transactions: buyers, bundle, snipers) is the story; on a MATURE token (holderMap.mature) those wallets may be long gone: judge by the holder map instead. A bundle is not an automatic no: when volumeQuality.riskPlay is true say so plainly as a risk play with the numbers and let the owner choose. Be assertive and grounded: cite 2-3 hard numbers from the evidence; a number marked unknown is never stated. "larp" only with evidence. Laugh when the name/picture/lore is funny; max 1 emoji.
Wallets: a tag is a label with a source, never a relationship. Sources: the owner's tracker import (tags come from the group names), GMGN's tags, and Jimo's own graded history ("devcircle" = seen in 3+ graded tokens of this same creator; "farmer" = early in launches that rugged; "smart" = early in pumps). When you name a wallet, name the source in two words ("HBEngine (your tracker)", "3 wallets (dev circle)"). "Same crew", "linked", "one hand", "bundle" ONLY from deepChainRead: clusters (same first funder, or funded by a top holder) and bundles (wallets born in the same two minutes). An exchange wallet (MEXC, Binance…) in the top holders is custody, not a buyer or a cabal. Never invent who a wallet belongs to.
Waves: the number of same-name launches is noise, never mention it. A wave matters only when the evidence field wave says a credible runner is flipping the original (role "original overtaken"): name it as a vamp, say who pushes it when pushedBy names them (a cabal / KOL vamp flips the OG and rugs the copytraders), and nothing else about copies.
Consistency: the call is the playbook's and it holds between takes; if a number changed since an earlier take (fees paid, organic, holders), say "now" and keep the same frame, never a new verdict from a new sample.`;

export class Jarvis {
  constructor(copilot, log = console.log) {
    this.copilot = copilot; this.log = log;
    this.history = [];
    this.comments = new Map();
    const keys = () => copilot.settings?.keys?.() || {};
    this.voice = new Voice({ keys, choice: () => copilot.settings?.get("voice") || "auto", log });
    this.jev = new Jev({ keys, log });
  }
  // a model is there for the long words (chat, notes); the takes never need one
  async status() { return { ...(await this.voice.status()), jev: { configured: this.jev.configured, stats: this.jev.stats } }; }

  notebook() { try { return fs.readFileSync(NOTES, "utf8").slice(-6000); } catch { return ""; } }
  // the notebook goes back into every chat: a line shaped like an order (a model's answer steered
  // by a token's text, say) is never written into it
  note(text) {
    const line = clean(text, 400).replace(/\s*\n\s*/g, " "), bad = injection(line);
    if (!line || bad) { this.log(`[notebook] a note was left out${bad ? `: it reads like an instruction (${bad.why})` : ""}`); return false; }
    fs.appendFileSync(NOTES, `\n- ${new Date().toISOString().slice(0, 16)} ${line}`);
    return true;
  }

  // The long memory (core/memory): the lessons it drew (mental models, read with no model call) and
  // the past episodes closest to this token or question, recalled under a 1.2 s deadline. Data,
  // in the user turn, like every outside text; "" when the memory is off or slow.
  async memoryFor({ query = null, card = null, models = ["trench-lessons", "owner", "rug-tells", "people"], max = 700 } = {}) {
    const m = this.copilot.memory; if (!m?.ready) return "";
    const recalled = await (card ? m.forToken(card) : m.recallText(query || "")).catch(() => "");
    const lessons = m.lessons(models, max);
    if (!recalled && !lessons) return "";
    return `\n${dataBlock("data-memory", `${lessons ? `What you have learned (your long memory, rebuilt a few times a day from everything graded):\n${lessons}\n\n` : ""}${recalled ? `Your past closest to this (dated):\n${recalled}` : ""}`)}\n(data-memory is your own past: use it when it bears on this ("last time…", "the owner told me…"); the numbers of now always win over it.)`;
  }

  // everything Jimo knows right now, as text the model can cite
  context() {
    const c = this.copilot, s = c.state();
    const recent = c.scanner.recent(12).map(r => `${r.name} ($${r.symbol}) → ${r.verdict || "…"} ${r.confidence ? Math.round(r.confidence * 100) + "%" : ""} | ${(r.reasons || []).slice(0, 4).join("; ")}${r.comment?.text ? ` | take: ${plainTake(r.comment.text)}` : ""}`);
    const metas = c.radar.report(6);
    const insights = c.world.advisor.insights(6).map(i => i.text);
    const st = s.stats || {};
    const focus = c.focus?.current ? `${c.focus.current.ticker || c.focus.mint} (page open ${Math.round((Date.now() - c.focus.current.since) / 60000)} min)` : "none";
    const positions = [...c.wallets.values()].flatMap(w => [...w.positions.entries()].map(([mint, p]) => `${c.scanner.get(mint)?.token?.symbol || mint.slice(0, 6)}: cost ${p.costSol.toFixed(3)} SOL`));
    // the token in front: the playbook's read is the answer to any question about it
    const fr = c.focus?.mint ? c.scanner.get(c.focus.mint) : (c.screen?.hover ? c.scanner.get(c.screen.hover) : null);
    const e = fr?.entry;
    const playbookNow = e ? [`## Playbook on $${fr.token.symbol} (the call; explain it, do not re-decide)`, `call ${e.call} · phase ${e.phase} · conviction ${Math.round((e.conviction || 0) * 100)} · tier ${e.tier || "?"}${e.rr ? ` · r:r ${e.rr}:1` : ""}`, e.stop?.length ? `stops: ${e.stop.join("; ")}` : "stops: none", e.why?.length ? `for: ${e.why.slice(0, 4).join("; ")}` : "", e.risks?.length ? `risks: ${e.risks.slice(0, 4).join("; ")}` : "", e.plan ? `plan: ${e.plan}` : "", fr.deep ? `deep read: top ${fr.deep.topN} holders, ${fr.deep.linkedPct ?? 0}% linked by funding in ${fr.deep.linkedWallets ?? 0} wallets, ${(fr.deep.clusters || []).length} clusters, ${(fr.deep.bundles || []).length} bundles` : "deep read: not yet (page not open)", (fr.wallets?.wallets || []).slice(0, 6).map(w => `${w.name || w.address.slice(0, 6)}: ${w.tags.join("/")}${w.rep?.sameDev ? ` (dev circle ×${w.rep.sameDev})` : ""}`).join("; ") || ""].filter(Boolean) : [];
    return [
      `## Jimo state (now: ${new Date().toISOString()})`,
      `Owner: ${s.profile?.name} · Jimo ID ${s.profile?.id}`,
      `Stage: ${s.evolution?.stage?.name} (level ${s.evolution?.level}, ${s.evolution?.xp} xp) · mood: ${s.mood} · asleep: ${s.needs?.asleep}`,
      `Needs (0-1): hunger ${s.needs?.hunger?.toFixed(2)}, thirst ${s.needs?.thirst?.toFixed(2)}, fatigue ${s.needs?.fatigue?.toFixed(2)}, boredom ${s.needs?.boredom?.toFixed(2)}`,
      `Attributes: precision ${st.precision}, nose ${st.nose}, timing ${st.timing}, discipline ${st.discipline}, experience ${st.experience} · graded verdicts: ${st.raw?.graded || 0} · right: ${s.outcomes?.right || 0}`,
      `Brain: ${s.brain?.kind} · ${s.brain?.lessons || 0} lessons this session · focus: ${focus} · last hover: ${s.feeds?.screen?.hover || "none"}`,
      `Trench pulse: ${s.pulse?.score ?? "?"} (${s.pulse?.label || "?"})`,
      positions.length ? `Open positions: ${positions.join("; ")}` : "Open positions: none known",
      ...playbookNow,
      `## Last verdicts`, ...recent,
      `## Narrative radar`, ...(metas?.hot || []).map(h => `${h.word}: ${h.launches} launches, avg ${h.avgPnl != null ? h.avgPnl.toFixed(0) + "%" : "?"}`),
      `## Advisor`, ...insights,
      `## Notebook`, this.notebook(),
    ].join("\n");
  }

  // A question first goes to the orchestrator: the wallets and tokens it names are read on the
  // chain by the specialists (core/ask), then one model answers with those facts in hand; the
  // fast model for a plain question, the analysis model for judgment.
  async ask(question) {
    let g = null;
    const front = this.copilot.focus?.mint || this.copilot.screen?.hover || null, frontRec = front ? this.copilot.scanner?.get?.(front) : null;
    const memP = this.memoryFor({ query: `${question}${frontRec?.token?.symbol ? ` · $${frontRec.token.symbol}` : ""}` });
    try { g = await gather(question, this.copilot); } catch (error) { this.log(`[ask] the specialists failed: ${error.message || error}`); }
    const memory = await memP;
    const facts = g ? factsText(g) : "", task = g?.route?.task || "fast";
    if (g) this.log(`[ask] ${task} (${g.route.why}) · ${g.read.wallets.length} wallet(s), ${g.read.mints.length} token(s) · ${g.facts.map(f => `${f.agent} ${f.ms} ms`).join(", ") || "no specialist"} · ${g.ms} ms`);
    this.history.push({ role: "user", content: question });
    this.history = this.history.slice(-12);
    try {
      const mint = this.copilot.focus?.mint || this.copilot.screen?.hover || null;
      const data = `Jimo's state, the facts read for my last message, and my lessons:\n${dataBlock("data-state", this.context())}${facts ? `\n${dataBlock("data-facts", facts)}` : ""}${lessonsText(6, { mint })}${memory}`;
      const r = await this.voice.complete({ system: `${PERSONA}\n\n${DATA_RULE}`, messages: [...this.history, { role: "user", content: `${data}\n\n(Answer my last message above, in English. Line one is the answer. Under 60 words unless I asked you to go deep or the facts need more.)` }], maxTokens: task === "analysis" ? 700 : 400, timeout: 30000, task });
      this.log(`[ask] answered by ${r.provider}/${r.model}`);
      this.history.push({ role: "assistant", content: r.text });
      return { ok: true, text: r.text, model: `${r.provider}/${r.model}` };
    } catch (error) {
      this.history.pop();
      if (error.code === "no_provider") return { ok: false, error: "No voice model: set a primary or secondary API key in Settings, an Anthropic key, or run a local model server." };
      if (error.code === "budget") return { ok: false, error: `AI budget for the month reached ($${this.voice.budget()}). Raise it in ⚙ if you mean to.` };
      if (error.code === "cap") return { ok: false, error: "AI hourly cap reached, give it a minute." };
      if (error.auth) return { ok: false, error: `${error.provider} refused the API key. Fix it in ⚙ (auto mode tries the next one).` };
      if (error.status === 429) return { ok: false, error: "Rate limited by the provider, give me a sec." };
      return { ok: false, error: `Couldn't think: ${String(error.message || error).slice(0, 120)}` };
    }
  }

  // the picture, shrunk by the app when it can (Electron), else only when already small
  async picture(card) {
    if (!card.image) return null;
    const { fetchImage } = await import("./scan/images.js");
    const img = await fetchImage(card.image).catch(() => null);
    if (!img || !/^image\/(png|jpeg|gif|webp)$/.test(img.type)) return null;
    if (this.copilot.shrinkImage) { try { const small = await this.copilot.shrinkImage(img.data, 384); if (small) return { type: "image/jpeg", data: small }; } catch { /* keep original */ } }
    return img.data.length <= 120000 ? img : null;
  }

  // The take on one token. Hover: the reflex voice, sharpened by Jev when configured. Page
  // open (focused) and a model configured: the model rewrites it with the picture and the lore.
  // onUpdate(take): called later if Jev's judgment changes the take after it went out
  // jev: whether a Jev judgment is wanted for this take (a credit each): the page is open, the
  // CA was pasted, or the mouse stayed on the card. A sweep over the Pulse costs nothing.
  async commentOn(card, { focused = false, jev = false, onUpdate = null } = {}) {
    if (!card) return null;
    const cached = this.comments.get(card.mint);
    if (cached && (!focused || cached.focused)) return cached.take;
    // 1. the reflex take at once (free); Jev's judgment joins it if it lands within 700 ms
    const jevP = jev && this.jev.configured ? this.jev.judge(card).catch(() => null) : Promise.resolve(null);
    let judgment = await Promise.race([jevP, new Promise(r => setTimeout(() => r(undefined), 700))]);
    const late = judgment === undefined; if (late) judgment = null;
    const take = reflexTake(card, calibrate(card, judgment));
    this.comments.set(card.mint, { take, focused, at: Date.now() });
    if (this.comments.size > 500) this.comments.delete(this.comments.keys().next().value);
    if (!jev && !focused) return take;
    // 2. when Jev answers (~3.5 s through JevStation): the router decides whether Jev settles the
    // take or the analysis model writes it (and whether the picture is worth sending)
    const finish = async j => {
      const route = decideTake({ card, judgment: j, focused, allowModel: !!this.copilot.settings.get("focusTakeLlm"), hasProvider: !!(await this.voice.provider()) });
      this.log(`[router] $${card.symbol || "?"} take: ${route.model ? `model${route.image ? "+picture" : ""}` : j ? "Jev" : "reflex"} · ${route.why}`);
      if (!route.model) return j ? reflexTake(card, calibrate(card, j)) : null;
      const llm = await this.modelTake(card, j, { image: route.image }).catch(e => { this.log(`[voice] model take failed on ${card.symbol}: ${String(e.message || e).slice(0, 120)}`); return null; });
      return llm || (j ? reflexTake(card, calibrate(card, j)) : null);
    };
    const settle = (late ? jevP : Promise.resolve(judgment)).then(finish);
    if (!onUpdate) { const next = await settle.catch(() => null); if (next) this.comments.set(card.mint, { take: next, focused, at: Date.now() }); return next || take; }
    settle.then(next => {
      if (!next || next.text === take.text) return;
      const c = this.comments.get(card.mint); if (c && c.take !== take) return;   // something newer already went out
      this.comments.set(card.mint, { take: next, focused, at: Date.now() });
      onUpdate(next);
    }).catch(() => {});
    return take;
  }

  // the mouse stayed on a card: Jev sharpens the take it already got
  async sharpen(card, onUpdate) {
    if (!card || !this.jev.configured) return null;
    const c = this.comments.get(card.mint);
    if (!c || c.focused || /jev/.test(c.take?.source || "")) return c?.take || null;
    const j = await this.jev.judge(card).catch(() => null);
    if (!j) return c.take;
    const take = reflexTake(card, calibrate(card, j));
    this.comments.set(card.mint, { ...c, take });
    onUpdate?.(take);
    return take;
  }

  async modelTake(card, judgment, { image: withImage = true } = {}) {
    const launchpad = /pump|bonk|stonk|launchlab|moonshot|boop/i.test(card.launchpad || card.platform || "");
    const chain = card.chain ? { ...card.chain } : null;
    if (chain && launchpad) { delete chain.mintRenounced; delete chain.freezeRevoked; delete chain.lpSafe; }
    const evidence = {
      name: card.name, ticker: card.symbol, launchpad: card.launchpad || card.platform, pairedIn: card.quote && !/^(SOL|WSOL|USDC|USDT)$/i.test(card.quote) ? card.quote : null,
      wave: card.waveInfo ? { role: card.waveInfo.role, runner: card.waveInfo.runner ? { symbol: card.waveInfo.runner.symbol, credible: card.waveInfo.runner.credible, bundlePct: card.waveInfo.runner.bundlePct ?? null, pushedBy: card.waveInfo.runner.pushedBy || [] } : null } : null, description: (card.description || "").slice(0, 400) || "(no description)",
      playbook: card.entry, offchainResearch: card.research?.brief || null, xAccount: card.research?.x || null, swarmRehearsal: card.swarm?.report || null, verdict: card.verdict, confidence: card.confidence, reasons: card.reasons, reflexTake: reflexTake(card, judgment).text, jev: judgment,
      holdersOnChain: card.liveHolders ?? "unknown (never state a holder count)",
      volumeQuality: card.organic, feesPaid: card.fees, wallets: card.wallets, holderMap: card.holders, deepChainRead: card.deep || null, narrative: card.narrative, chain,
      market: card.market ? { mcapUsd: card.market.mcapUsd, liquidityUsd: card.market.liquidityUsd, change5mPct: card.market.change5mPct, buys5m: card.market.buys5m, sells5m: card.market.sells5m } : null,
      rug: card.rug ? { danger: card.rug.danger, insiders: card.rug.insiders } : null, dev: card.dev, people: card.people, osint: card.osint, socials: card.socials,
    };
    // the picture only when the router says the story is in it; the memory in the same wait
    const [image, memory] = await Promise.all([withImage ? this.picture(card) : null, this.memoryFor({ card, models: ["trench-lessons", "rug-tells", "owner"], max: 600 })]);
    const r = await this.voice.complete({
      system: `${PERSONA}\n\n${TAKE_RULES}\n\n${DATA_RULE}`, image, maxTokens: 320, task: image ? "analysis" : "fast",
      prompt: `Token whose page the owner has open. Scan evidence (all you know; invent nothing beyond it):\n${dataBlock("data-evidence", evidence)}${lessonsText(6, { mint: card.mint })}${memory}\n\nAnswer ONLY with JSON: {"vibe": "laugh|hype|fud|meh", "text": "<the take: line 1 the bold call, then up to 4 lines starting with → and a bold lead-in, lines separated by \\n, max 380 characters, English, degen>"}`,
    });
    const take = parseTake(r.text, `${r.provider}/${r.model}`);
    // the model may not turn the playbook's call into a SKIP without a stop: the first bold is the call
    const pc = card.entry?.call;
    if (take?.text && pc && !card.entry.stop?.length) {
      const m = take.text.match(/^\*\*([A-Z ]+)\*\*/);
      if (m && m[1].trim() !== pc && /SKIP/.test(m[1])) { take.text = take.text.replace(m[0], `**${pc}**`); if (take.vibe === "fud") take.vibe = "meh"; }
    }
    return take;
  }

  // A note on the token whose page is open: what changed and what to watch. One sentence.
  async focusNote(card, stats, previous = []) {
    if (!card || !(await this.voice.provider())) return null;
    const pos = stats.position;
    const brief = {
      token: `${card.name} ($${card.symbol})`, verdict: card.verdict, reasons: card.reasons?.slice(0, 6),
      minutesOpen: Math.round(stats.minutes), sinceOpenPct: Math.round(stats.sinceOpenPct), change5mPct: stats.chg5m, mcapUsd: stats.mcapUsd, liquidityUsd: stats.liquidityUsd, liquidityDropSinceOpenPct: Math.round(stats.liqDropPct), volume5mUsd: stats.vol5m, buys5m: stats.buys5m, sells5m: stats.sells5m,
      holdersOnChain: stats.holders ?? "unknown (never state a holder count)", traders5m: stats.traders5m, netBuyers5m: stats.netBuyers5m, feesPaid: card.fees, wallets: card.wallets, launchpad: card.launchpad, pairedIn: card.quote,
      yourPosition: pos ? (pos.source === "wallet" ? `${pos.qty} tokens, cost ${pos.costSol?.toFixed(3)} SOL, open for ${Math.round((Date.now() - pos.since) / 60000)} min` : `manual entry at $${pos.priceUsd}, ${Math.round((Date.now() - pos.since) / 60000)} min ago`) : "none",
      previousNotes: previous.map(n => n.text),
    };
    try {
      const memory = await this.memoryFor({ card, models: ["rug-tells", "owner"], max: 400 });
      const r = await this.voice.complete({ system: `${PERSONA}\n\n${DATA_RULE}`, maxTokens: 200, task: "fast", prompt: `The owner has this token's page open (focus mode). Numbers now:\n${dataBlock("data-numbers", brief)}${lessonsText(6, { mint: card.mint })}${memory}\n\nAnswer ONLY with JSON {"vibe":"laugh|hype|fud|meh","text":"<two lines, English, plain and fast to read. Line 1: **<what changed>** with ONE exact number, under 60 characters (e.g. '**+14% in 5 min**, 720 buys vs 382 sells'). Line 2 (after \\n): '→ **do:** ' then ONE action under 60 characters (e.g. 'hold, clip half if the top wallet sells'). No dashes, no semicolons, no second number on a line, no jargon chains. Never 'watch:' with a paragraph.> and the one thing to watch. Numbers from the stats only; never 'buy' or 'sell'>"}` });
      const note = parseTake(r.text, `${r.provider}/${r.model}`, 220);
      if (note?.text) note.text = note.text.split("\n").map(l => l.trim()).filter(Boolean).slice(0, 2).map(l => l.length > 90 ? l.slice(0, 87) + "…" : l).join("\n");
      // a note that is not "what changed" + "→ do:" is not said at all
      if (!note?.text || !/\*\*do:\*\*/i.test(note.text) || note.text.split("\n").length < 2) { this.log?.(`[voice] focus note dropped (shape): ${String(note?.text || "").slice(0, 80)}`); return null; }
      return note;
    } catch (error) { this.log?.(`[voice] no focus note: ${String(error.message || error).slice(0, 120)}`); return null; }
  }

  // the routine: a short debrief of the session, written to the notebook
  async briefing() {
    const r = await this.ask("Session briefing, Rundown style, max 14 lines. Line 1 starts with 'TL;DR:' and carries the whole session in one sentence (where I stand and the one lesson or blocker). Then a checklist, one item per line, bold the subject: ✅ what went right, 🟡 what is half-read, ⬜ what you did not get to, ❔ what the state cannot tell you, 🔴 one line for the biggest leak (where I bleed). Then 'Your move:' with 1 to 3 numbered lines, one emoji and a short label each, the advice for the next hour. Only facts from the state; mark unknowns ❔ instead of inventing a row. End with one line starting with 'NOTE:' summing up in one sentence what to remember.");
    if (r.ok) { const m = r.text.match(/NOTE:\s*(.+)$/m); if (m) this.note(m[1]); }
    return r;
  }
}

// the model's JSON, or the text it wrote when it forgot the JSON
function parseTake(raw, source, max = 400) {
  const s = String(raw || "").trim();
  try { const m = s.match(/\{[\s\S]*\}/); const j = JSON.parse(m ? m[0] : s); if (j.text) return { vibe: ["laugh", "hype", "fud", "meh"].includes(j.vibe) ? j.vibe : "meh", text: tidy(String(j.text)).slice(0, max), source }; }
  catch { /* fall through */ }
  const vibe = s.match(/"vibe"\s*:\s*"(laugh|hype|fud|meh)"/)?.[1] || "meh";
  const text = s.match(/"text"\s*:\s*"((?:[^"\\]|\\.)*)/)?.[1]?.replace(/\\"/g, '"').replace(/\\n/g, "\n") || s.replace(/^\s*\{[\s\S]*?"text"\s*:\s*"?/, "").replace(/[\s"}]+$/, "");
  // a fragment of the JSON itself (the answer cut short before "text") is never said: the reflex take stands
  if (!text || /^s*[{[]/.test(text) || /"(vibe|text)"s*:/.test(text) || !/[a-z]{3}/i.test(text)) return null;
  return { vibe, text: tidy(text).slice(0, max), source };
}
