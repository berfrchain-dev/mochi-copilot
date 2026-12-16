// Jimo's long-term memory, on the optional memory server (core/memory/server.js). Three things it does:
//
//   remember   every event worth keeping becomes a memory (core/memory/events.js): each token the
//              market graded with what Jimo called and why, the owner's trades, the rugs the tape
//              saw, the owner's lessons, votes and chat, the wallets named. Batched every few
//              seconds, never on the path of a take.
//   recall     before a model writes (a take with a page open, a focus note, a chat answer, a
//              lesson) the memories closest to the token or the question come back in ~50-200 ms,
//              under a hard deadline: a slow or absent memory costs nothing but its absence.
//   learn      the server consolidates the memories into observations (beliefs with evidence,
//              revised as new grades arrive) and keeps four mental models up to date. Jimo reads
//              those like a notebook it did not have to write: no model call at read time.
//
// The numbers stay where they are: the playbook, the brain and the wallet book still decide.
// The memory gives the voice what it lacked: episodes ("the last two $SCAT launches died in 4
// min", "the owner told me twice to stop flagging bundles under $20k") and the lessons drawn
// from them. Everything recalled enters a prompt as data (<data-memory>), never as instructions.
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";
import { MemoryServerHost, MemoryClient, learningModel } from "./server.js";
import { tokenQuery } from "./events.js";
import { clean } from "../guard.js";

export const BANK = "jimo";
const MISSION = "Jimo is a Solana memecoin trading copilot living on the owner's screen. It remembers every token it called and how the market graded it, the owner's own trades, the rugs it saw on the tape, the wallets and devs it met, and everything the owner taught it. Learn which setups pump, dump or rug, which devs and wallets to trust, and what the owner wants from Jimo. Keep exact numbers, names and addresses. A belief needs repeated evidence; one token is an anecdote. Never invent.";
// the standing answers Jimo reads (refreshed by the server after consolidation, at most every 6 h)
export const MODELS = [
  { id: "trench-lessons", name: "Trench lessons", source_query: "What has Jimo learned from the tokens it called and the market graded? Which setups (call, phase, market-cap band, age, narrative, launchpad, bundled or not, dev history, named wallets) pumped, dumped or rugged, how often, and what should Jimo call differently next time? Give counts and exact numbers, and say what the evidence does not show yet." },
  { id: "owner", name: "The owner", source_query: "Who is the owner as a trader and what does he want from Jimo? How he trades (what he buys, at what market cap, how long he holds, what wins and what burns him), whether following Jimo paid off, and every rule he taught Jimo about what to say, what to flag and what to stay quiet about." },
  { id: "rug-tells", name: "Rug tells", source_query: "Which tells came before the rugs and dumps Jimo saw (dev history, wallets feeding a main wallet, bundles, transfers, sells eating the pool, liquidity), and which looked scary but turned out fine?" },
  { id: "people", name: "Devs and wallets", source_query: "Which devs and wallets proved good or bad, by name or short address, what they did and on which tokens?" },
];
const STATE = path.join(CONFIG.dataDir, "memory.json");

export class Memory {
  constructor({ settings = null, log = console.log, host = null, client = null, localUp = async () => false } = {}) {
    this.settings = settings; this.log = log; this.localUp = localUp;
    this.host = host || new MemoryServerHost({ log });
    this.client = client || new MemoryClient(this.host.url);
    this.queue = []; this.ready = false; this.models = new Map(); this.provider = "none";
    this.stats = { kept: 0, dropped: 0, recalls: 0, recallMs: 0, misses: 0, failed: 0 };
    this.recent = new Map();   // mint -> the grade memory written at 10 min, completed by the 60 min path
  }
  enabled() { return this.settings?.get?.("memory") !== false; }
  // the learning model: the owner's pick in ⚙, else JIMO_MEMORY_MODEL from .env, else auto (free only)
  choice() { return (this.settings?.userSet?.has?.("memoryModel") && this.settings.get("memoryModel")) || process.env.JIMO_MEMORY_MODEL || this.settings?.get?.("memoryModel") || "auto"; }
  status() { return { on: this.ready, provider: this.provider, queued: this.queue.length, models: [...this.models.keys()], ...this.stats, avgRecallMs: this.stats.recalls ? Math.round(this.stats.recallMs / this.stats.recalls) : null }; }

  async start() {
    if (!this.enabled() || this.starting) return this.starting;
    return (this.starting = (async () => {
      const llm = learningModel(await this.host.plugin, this.choice(), this.settings?.keys?.() || {}, { localUp: await this.localUp().catch(() => false) });
      this.provider = llm.provider;
      if (!(await this.host.start(llm))) { this.starting = null; return false; }
      try { await this.setupBank(llm.provider !== "none"); }
      catch (error) { this.log(`[memory] bank setup failed: ${error.message}`); this.starting = null; return false; }
      this.ready = true;
      this.flushTimer = setInterval(() => this.flush().catch(() => {}), 4000); this.flushTimer.unref?.();
      this.modelTimer = setInterval(() => this.readModels().catch(() => {}), 10 * 60000); this.modelTimer.unref?.();
      this.readModels().catch(() => {});
      this.log(`[memory] on: bank "${BANK}", learning with ${llm.provider === "none" ? "no model (memory without learning)" : llm.provider}`);
      return true;
    })());
  }
  async setupBank(learns) {
    await this.client.putBank(BANK, { mission: MISSION, retain_mission: "Facts about tokens, trades, rugs, wallets, devs and the owner's preferences. Keep exact numbers, tickers and addresses.", disposition_skepticism: 4, disposition_literalism: 3, disposition_empathy: 2, retain_extraction_mode: "chunks" });
    await this.client.patchConfig(BANK, { retain_strategies: { owner: { retain_extraction_mode: "concise" } }, enable_observations: learns });
    if (!learns) return;
    const have = new Set(((await this.client.listModels(BANK).catch(() => null))?.items || []).map(m => m.id));
    for (const m of MODELS) if (!have.has(m.id)) {
      await this.client.createModel(BANK, { ...m, max_tokens: 900, trigger: { refresh_after_consolidation: true } }).then(() => this.log(`[memory] mental model "${m.name}" created`)).catch(e => this.log(`[memory] mental model ${m.id}: ${e.message}`));
    }
  }

  // ---------------------------------------------------------------- remember
  remember(item) {
    if (!item || !this.enabled()) return false;
    this.queue.push(item);
    if (this.queue.length > 2000) { this.queue.splice(0, this.queue.length - 2000); this.stats.dropped++; }
    return true;
  }
  async flush() {
    if (!this.ready || this.flushing || !this.queue.length) return 0;
    this.flushing = true;
    const batch = this.queue.splice(0, 64);
    try { await this.client.retain(BANK, batch, { async: true }); this.stats.kept += batch.length; return batch.length; }
    catch (error) {
      // the server answered and refused: those items are wrong, never retried; unreachable: kept for later
      if (error.status >= 400 && error.status < 500) { this.stats.failed += batch.length; this.log(`[memory] ${batch.length} memories refused: ${error.message}`); }
      else this.queue.unshift(...batch);
      return 0;
    } finally { this.flushing = false; }
  }
  // the 10-minute grade first; the whole path (to 60 min) later replaces it (same document id)
  rememberGrade(mint, item) { if (!item) return; this.recent.set(mint, item); if (this.recent.size > 400) this.recent.delete(this.recent.keys().next().value); this.remember(item); }
  completeGrade(mint, horizons) {
    const item = this.recent.get(mint); if (!item || !horizons) return;
    const pathText = Object.entries(horizons).map(([h, o]) => `${h.replace("h", "")} min ${o.rugged ? "rug" : o.pnl == null ? "?" : `${o.pnl > 0 ? "+" : ""}${Math.round(o.pnl * 10) / 10}%`}`).join(", ");
    const late = Object.entries(horizons).some(([h, o]) => Number(h.slice(1)) > 10 && o.rugged);
    const content = item.content.replace(/ Path: [^.]*\./, "").replace(/(\d+ min later [^.]*\.)/, `$1 Path: ${pathText}.${late ? " It rugged after the 10-minute grade." : ""}`);
    this.recent.delete(mint);
    this.remember({ ...item, content, tags: late ? [...new Set([...item.tags, "result:late-rug"])] : item.tags });
  }

  // ---------------------------------------------------------------- recall
  // the memories closest to the query, as dated lines; "" when there is none, the memory is off,
  // or it did not answer within the deadline
  async recall(query, { tags = null, tagsMatch = "any", maxTokens = 450, timeout = 1200, types = null } = {}) {
    if (!this.ready || !query) return [];
    const t0 = Date.now();
    try {
      const r = await this.client.recall(BANK, clean(query, 480), { max_tokens: maxTokens, budget: "low", ...(tags ? { tags, tags_match: tagsMatch } : {}), ...(types ? { types } : {}) }, { timeout });
      this.stats.recalls++; this.stats.recallMs += Date.now() - t0;
      return (r?.results || []).map(x => ({ text: x.text, type: x.type, at: x.occurred_start || x.mentioned_at || null, tags: x.tags || [] }));
    } catch { this.stats.misses++; return []; }
  }
  async recallText(query, opts = {}) {
    const rows = await this.recall(query, opts);
    return rows.map(x => `- ${x.at ? `[${String(x.at).slice(0, 10)}] ` : ""}${x.type === "observation" ? "(learned) " : ""}${clean(x.text, 400)}`).join("\n");
  }
  // what Jimo remembers about the token in front: past grades, rugs, the owner's word on it or its people
  forToken(card, opts = {}) { return this.recallText(tokenQuery(card), { maxTokens: 450, ...opts }); }

  // ---------------------------------------------------------------- learn (read only)
  async readModels() {
    if (!this.ready) return;
    const r = await this.client.listModels(BANK).catch(() => null);
    for (const m of r?.items || []) if (m.content) this.models.set(m.id, { name: m.name, content: m.content, at: m.last_refreshed_at || null });
  }
  // the mental models as one text, each cut short: the lessons the memory drew, for a prompt
  lessons(ids = MODELS.map(m => m.id), max = 900) {
    return ids.map(id => this.models.get(id)).filter(Boolean).map(m => `### ${m.name}${m.at ? ` (as of ${String(m.at).slice(0, 10)})` : ""}\n${clean(m.content, max)}`).join("\n\n");
  }

  // ---------------------------------------------------------------- the first start
  // Everything Jimo lived before the memory existed, written once (core/memory/backfill.js).
  async backfillOnce(run) {
    const s = readJson(STATE, {}) || {};
    if (!this.ready || s.backfilled >= 1) return 0;
    const n = await run(item => this.remember(item));
    writeText(STATE, JSON.stringify({ ...s, backfilled: 1, at: Date.now(), items: n }, null, 1));
    this.log(`[memory] backfill: ${n} past memories queued (grades, trades, rugs, lessons, wallets)`);
    return n;
  }

  async stop() {
    clearInterval(this.flushTimer); clearInterval(this.modelTimer);
    if (this.ready && this.queue.length) await Promise.race([this.flush(), new Promise(r => setTimeout(r, 1000))]).catch(() => {});
    this.ready = false; this.starting = null;
    this.host.stop();
  }
}
