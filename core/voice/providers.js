// The model behind Jimo's words, chosen by the owner: a primary OpenAI-compatible endpoint
// (prepaid), a secondary OpenAI-compatible endpoint (a free tier), a model server on his own
// machine, Anthropic with his key, or none at all. Jimo never needs one to live: the hover takes
// come from the reflex voice (free, instant); a provider only writes the long notes (page open,
// chat, briefing).
//
// One call shape for all of them: complete({ system, prompt, image, maxTokens }) -> text.
import Anthropic from "@anthropic-ai/sdk";
import { readJson, writeText } from "../util/store.js";
import { CONFIG } from "../config.js";
import { redact } from "../guard.js";


const env = k => process.env[k] || null;
import fs from "node:fs";
import path from "node:path";

// list prices, USD per million tokens (input, output), matched on the model name: the budget
// meter estimates every call with them, on the high side when in doubt
const PRICES = [
  [/gpt-5-nano/i, 0.05, 0.4], [/gpt-5-mini/i, 0.25, 2], [/gpt-5/i, 1.25, 10],
  [/gpt-oss-120b/i, 0.15, 0.6], [/gpt-oss-20b/i, 0.1, 0.5],
  [/claude-haiku/i, 1, 5], [/claude-sonnet/i, 2, 10], [/claude-opus/i, 4, 20],
  [/flash-lite/i, 0.3, 2.5],
  [/deepseek/i, 0.3, 1.2], [/mistral-small/i, 0.15, 0.6], [/mistral/i, 1.5, 7.5], [/qwen.*vl/i, 0.2, 1.6], [/qwen/i, 0.4, 2.4], [/grok/i, 0.2, 0.5],
];
const priceOf = model => { const hit = PRICES.find(([re]) => re.test(model || "")); return hit ? { in: hit[1], out: hit[2] } : { in: 1, out: 5 }; };
const SPEND_FILE = path.join(CONFIG.dataDir, "ai-spend.json");
const monthKey = () => new Date().toISOString().slice(0, 7);

async function post(url, body, headers, timeout) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    if (!res.ok) { const e = new Error(`${res.status} ${json?.error?.message || json?.error || text.slice(0, 160)}`); e.status = res.status; throw e; }
    return json;
  } finally { clearTimeout(t); }
}

export class Voice {
  // keys: a function returning the owner's keys from the settings (they win over .env)
  constructor({ keys = () => ({}), choice = () => "auto", log = console.log } = {}) {
    this.keys = keys; this.choice = choice; this.log = log;
    this.anthropic = null; this.localAlive = null; this.localChecked = 0;
    this.broken = {};   // provider -> when its key was refused (auto mode skips it for 10 min)
    this.unreachable = {};   // provider -> when the network failed twice in a row (auto mode skips it for 1 min)
    this.stats = { calls: 0, errors: 0, inTokens: 0, outTokens: 0, byProvider: {} };
    this.failures = {};   // provider -> consecutive errors (three in a row pause it for five minutes: the breaker)
    this.paused = {};     // provider -> until when
    this.hour = { at: 0, calls: 0 };
    this.spend = { month: monthKey(), usd: 0, calls: 0, byModel: {} };
    const s = readJson(SPEND_FILE, null); if (s && s.month === this.spend.month) this.spend = s;
    this.budgetSaidAt = 0;
  }
  key(name) { return this.keys()[name] || env({ secondary: "JIMO_SECONDARY_API_KEY", anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" }[name]) || null; }
  // the primary OpenAI-compatible endpoint: any gateway or provider; a prepaid gateway is the safe choice
  get openaiUrl() { return (this.keys().openaiUrl || env("OPENAI_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, ""); }
  // the secondary OpenAI-compatible endpoint (a free tier): used only when its URL and model are set too
  get secondaryUrl() { const u = this.keys().secondaryUrl || env("JIMO_SECONDARY_BASE_URL"); return u ? u.replace(/\/$/, "") : null; }
  secondaryConfigured() { return !!(this.key("secondary") && this.secondaryUrl && this.models().secondary); }

  // --- the money: an estimate of every call at list price, summed for the month and kept on disk
  budget() { const b = Number(this.keys().aiBudget ?? env("JIMO_AI_BUDGET") ?? 10); return Number.isFinite(b) && b > 0 ? b : 10; }
  hourlyCap() { const c = Number(this.keys().aiHourlyCap ?? env("JIMO_AI_HOURLY") ?? 150); return Number.isFinite(c) && c > 0 ? c : 150; }
  charge(model, usage, extraUsd = 0) {
    if (this.spend.month !== monthKey()) this.spend = { month: monthKey(), usd: 0, calls: 0, byModel: {} };
    const p = priceOf(model);
    const usd = ((usage?.input_tokens || 0) * p.in + (usage?.output_tokens || 0) * p.out) / 1e6 + extraUsd;
    this.spend.usd += usd; this.spend.calls++; this.spend.byModel[model] = Math.round(((this.spend.byModel[model] || 0) + usd) * 1e6) / 1e6;
    try { writeText(SPEND_FILE, JSON.stringify(this.spend)); } catch { /* next call */ }
    return usd;
  }
  overBudget() { return this.spend.month === monthKey() && this.spend.usd >= this.budget(); }
  // the gates every paid call passes: the month's budget, the hour's cap
  gate() {
    if (this.overBudget()) {
      if (Date.now() - this.budgetSaidAt > 3600000) { this.budgetSaidAt = Date.now(); this.log(`[voice] monthly AI budget reached ($${this.spend.usd.toFixed(2)} of $${this.budget()}): the voice is off until next month or a higher budget in ⚙; the reflex, the playbook and the tape keep going`); }
      throw Object.assign(new Error(`AI budget reached ($${this.budget()}/month)`), { code: "budget" });
    }
    const now = Date.now();
    if (now - this.hour.at > 3600000) this.hour = { at: now, calls: 0 };
    if (this.hour.calls >= this.hourlyCap()) throw Object.assign(new Error(`AI hourly cap reached (${this.hourlyCap()}/h)`), { code: "cap" });
    this.hour.calls++;
  }
  // the model server on this machine (its native chat API, not the OpenAI-compatible one)
  get localUrl() { return (this.keys().local || env("JIMO_LOCAL_URL") || "http://127.0.0.1:11434").replace(/\/$/, ""); }
  models() {
    const k = this.keys();
    const analysis = k.openaiModel || env("OPENAI_MODEL") || "gpt-5-mini";
    return { secondary: k.secondaryModel || env("JIMO_SECONDARY_MODEL") || null, local: k.localModel || env("JIMO_LOCAL_MODEL") || "qwen3:8b", anthropic: k.anthropicModel || env("JIMO_ANTHROPIC_MODEL") || "claude-haiku-4-5-20251001", openai: analysis, openaiFast: k.openaiFastModel || env("OPENAI_FAST_MODEL") || analysis };
  }
  anthropicConfigured() { return !!(this.key("anthropic") || env("ANTHROPIC_AUTH_TOKEN") || env("ANTHROPIC_PROFILE")); }
  // is the local model server answering? checked at most once a minute
  async localUp() {
    if (Date.now() - this.localChecked < 60000) return this.localAlive;
    this.localChecked = Date.now();
    try { const ctrl = new AbortController(); setTimeout(() => ctrl.abort(), 800); const r = await fetch(`${this.localUrl}/api/tags`, { signal: ctrl.signal }); this.localAlive = r.ok; } catch { this.localAlive = false; }
    return this.localAlive;
  }
  // the provider in use: the owner's choice, or the first one configured (free tiers first)
  async provider() {
    const c = this.choice() === "auto" && env("JIMO_VOICE") ? env("JIMO_VOICE") : this.choice();
    if (c === "off") return null;
    if (c && c !== "auto") return c === "local" ? (await this.localUp() ? "local" : null) : c === "anthropic" ? (this.anthropicConfigured() ? "anthropic" : null) : c === "secondary" && !this.secondaryConfigured() ? null : this.key(c) && (!this.paused[c] || Date.now() > this.paused[c]) ? c : null;
    const ok = name => (!this.broken[name] || Date.now() - this.broken[name] > 600000) && (!this.unreachable[name] || Date.now() - this.unreachable[name] > 60000) && (!this.paused[name] || Date.now() > this.paused[name]);
    // the owner's prepaid endpoint first (he chose it and it never surprises the card), then the free tier
    if (this.key("openai") && ok("openai")) return "openai";
    if (this.secondaryConfigured() && ok("secondary")) return "secondary";
    if (this.anthropicConfigured() && ok("anthropic")) return "anthropic";
    if (await this.localUp()) return "local";
    return null;
  }
  async status() { const p = await this.provider(); return { provider: p, model: p ? this.models()[p] : null, choice: this.choice(), broken: Object.keys(this.broken).filter(k => Date.now() - this.broken[k] < 600000), configured: { openai: !!this.key("openai"), secondary: this.secondaryConfigured(), anthropic: this.anthropicConfigured(), local: this.localAlive }, openai: this.key("openai") ? { url: this.openaiUrl, model: this.models().openai, fast: this.models().openaiFast } : null, budget: { month: this.spend.month, usd: Math.round(this.spend.usd * 100) / 100, limit: this.budget(), calls: this.spend.calls, hourly: this.hourlyCap(), hourCalls: this.hour.calls, byModel: this.spend.byModel }, stats: this.stats }; }
  supportsImages(p, model = null) { return p === "anthropic" || ((p === "openai" || p === "secondary") && !/gpt-oss|deepseek|r1|o[134]-mini|llama-3/i.test(model || this.models()[p] || "")) || (p === "local" && /vl|vision|llava|gemma3|gemma4|minicpm|moondream/i.test(this.models().local)); }

  // The Anthropic web search tool: real results when the free engines block. A paid call
  // ($0.01 per search plus Haiku tokens), so research asks for it only when the owner allows.
  async searchWeb(query, { maxUses = 1, timeout = 25000 } = {}) {
    if (!this.anthropicConfigured()) return null;
    this.gate();
    this.anthropic ||= new Anthropic({ apiKey: this.key("anthropic") || undefined });
    this.stats.searches = (this.stats.searches || 0) + 1;
    const r = await this.anthropic.messages.create({
      model: this.models().anthropic, max_tokens: 800,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: maxUses }],
      system: 'You search the web and report what you find. Return ONLY a JSON array of up to 8 objects {"title","url","snippet"}; snippet = the one or two sentences that matter, max 200 chars. No prose before or after.',
      messages: [{ role: "user", content: `Search: ${query}` }],
    }, { timeout });
    const text = r.content.filter(b => b.type === "text").map(b => b.text).join("");
    if (r.usage) { this.stats.inTokens += r.usage.input_tokens || 0; this.stats.outTokens += r.usage.output_tokens || 0; this.charge(this.models().anthropic, r.usage, 0.01 * (r.usage.server_tool_use?.web_search_requests || 1)); }
    const m = text.match(/\[[\s\S]*\]/); if (!m) return [];
    try { return JSON.parse(m[0]).filter(x => x && x.url).map(x => ({ title: String(x.title || "").slice(0, 120), url: String(x.url), snippet: String(x.snippet || "").slice(0, 220) })); } catch { return []; }
  }
  // system: the persona; prompt: the user turn (or messages: a history of {role, content});
  // image: { type, data (Buffer) } or null. Returns { text, provider, model } or throws.
  // task: "fast" (a note, a chat line, a take without the picture) goes to the fast model on the
  // OpenAI-compatible endpoint; "analysis" (a brief, the swarm, a take with the picture) to the
  // analysis model. Other providers have one model each.
  async complete({ system, prompt = null, messages = null, image = null, maxTokens = 300, timeout = 20000, task = "analysis", _retried = false }) {
    const p = await this.provider();
    if (!p) throw Object.assign(new Error("no voice provider configured"), { code: "no_provider" });
    this.gate();
    // nothing secret leaves in a prompt, whatever text carried it there: the keys in use, the
    // identity's private key, the data dir and the home folder (core/guard.js)
    const k = this.keys(), secrets = [this.key("openai"), this.key("secondary"), this.key("anthropic"), k.typesafeKey, k.braveSearch].filter(Boolean);
    system = redact(system, secrets); prompt = redact(prompt, secrets);
    if (messages) messages = messages.map(t => typeof t?.content === "string" ? { ...t, content: redact(t.content, secrets) } : t);
    const model = p === "openai" && task === "fast" && !image ? this.models().openaiFast : this.models()[p];
    const turns = messages || [{ role: "user", content: prompt }];
    const img = image && this.supportsImages(p, model) ? image : null;
    this.stats.calls++; this.stats.byProvider[p] = (this.stats.byProvider[p] || 0) + 1;
    try {
      let text = "", usage = null;
      if (p === "openai") {
        const msgs = [{ role: "system", content: system }, ...turns.map(t => ({ role: t.role, content: t.content }))];
        if (img) msgs[msgs.length - 1] = { role: "user", content: [{ type: "image_url", image_url: { url: `data:${img.type};base64,${img.data.toString("base64")}` } }, { type: "text", text: msgs[msgs.length - 1].content }] };
        // a reasoning model (GPT-5, gpt-oss, o-series, DeepSeek R) thinks before it answers and the
        // thinking counts against max_tokens: it gets room for it, at low effort, and the thinking
        // itself is not returned
        const reasoner = /gpt-5|gpt-oss|\bo[134]\b|o[134]-mini|deepseek-r|\br1\b|qwq|thinking/i.test(model);
        const body = { model, max_tokens: reasoner ? maxTokens + 600 : maxTokens, temperature: 0.7, messages: msgs };
        // the `reasoning` object is a gateway extension: OpenAI's own API refuses it
        if (reasoner) { body.reasoning_effort = "low"; if (!/api\.openai\.com/.test(this.openaiUrl)) body.reasoning = { effort: "low", exclude: true }; }
        const r = await post(`${this.openaiUrl}/chat/completions`, body, { authorization: `Bearer ${this.key("openai")}`, "http-referer": "https://github.com/jimo-copilot", "x-title": "Jimo copilot" }, timeout);
        const c = r.choices?.[0]?.message?.content;
        text = Array.isArray(c) ? c.map(x => x?.text || "").join("") : (c || "");
        if (r.choices?.[0]?.finish_reason === "length") this.log(`[voice] ${model} ran out of tokens (${r.usage?.completion_tokens ?? "?"} used, ${String(text).length} chars of answer)`);
        usage = r.usage && { input_tokens: r.usage.prompt_tokens, output_tokens: r.usage.completion_tokens };
      } else if (p === "anthropic") {
        this.anthropic ||= new Anthropic({ apiKey: this.key("anthropic") || undefined });
        const content = turns.map(t => ({ role: t.role, content: t.content }));
        if (img) content[content.length - 1] = { role: "user", content: [{ type: "image", source: { type: "base64", media_type: img.type, data: img.data.toString("base64") } }, { type: "text", text: content[content.length - 1].content }] };
        const r = await this.anthropic.messages.create({ model, max_tokens: maxTokens, system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }], messages: content }, { timeout });
        if (r.stop_reason === "refusal") throw Object.assign(new Error("refused"), { code: "refusal" });
        text = r.content.filter(b => b.type === "text").map(b => b.text).join(""); usage = r.usage;
      } else if (p === "secondary") {
        const msgs = [{ role: "system", content: system }, ...turns.map(t => ({ role: t.role, content: t.content }))];
        if (img) msgs[msgs.length - 1] = { role: "user", content: [{ type: "image_url", image_url: { url: `data:${img.type};base64,${img.data.toString("base64")}` } }, { type: "text", text: msgs[msgs.length - 1].content }] };
        const r = await post(`${this.secondaryUrl}/chat/completions`, { model, max_tokens: maxTokens, temperature: 0.7, messages: msgs }, { authorization: `Bearer ${this.key("secondary")}` }, timeout);
        const c = r.choices?.[0]?.message?.content;
        text = Array.isArray(c) ? c.map(x => x?.text || "").join("") : (c || ""); usage = r.usage && { input_tokens: r.usage.prompt_tokens, output_tokens: r.usage.completion_tokens };
      } else if (p === "local") {
        const msgs = [{ role: "system", content: system }, ...turns.map(t => ({ role: t.role, content: t.content }))];
        if (img) msgs[msgs.length - 1].images = [img.data.toString("base64")];
        const r = await post(`${this.localUrl}/api/chat`, { model, stream: false, think: false, options: { num_predict: maxTokens, temperature: 0.7 }, messages: msgs }, {}, Math.max(timeout, 60000));
        text = r.message?.content || ""; usage = { input_tokens: r.prompt_eval_count, output_tokens: r.eval_count };
      }
      if (usage) { this.stats.inTokens += usage.input_tokens || 0; this.stats.outTokens += usage.output_tokens || 0; this.charge(model, usage); }
      this.failures[p] = 0;
      // a thinking model may wrap its reasoning: only the answer counts
      text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      return { text, provider: p, model };
    } catch (error) {
      this.stats.errors++; error.provider = p;
      // the breaker: three errors in a row (not the key, not the budget) pause the provider for five minutes
      if (!error.code && !(error.status === 401 || error.status === 403)) { this.failures[p] = (this.failures[p] || 0) + 1; if (this.failures[p] >= 3) { this.paused[p] = Date.now() + 300000; this.failures[p] = 0; this.log(`[voice] ${p} failed three times in a row: paused for five minutes`); } }
      const refused = error.status === 401 || error.status === 403 || (error.status === 400 && /api key/i.test(error.message || ""));
      if (refused) { error.auth = true; this.broken[p] = Date.now(); this.log(`[voice] ${p} refused the key (${String(error.message).slice(0, 80)}); auto mode moves on`); }
      const auto = this.choice() === "auto" || !this.choice();
      // in auto mode a refused key is not the end of the request: the next provider answers it
      if (refused && !_retried && auto && (await this.provider())) return this.complete({ system, prompt, messages, image, maxTokens, timeout, task, _retried: true });
      // the network failed (a reset socket, a DNS hiccup, a timeout): once more on a fresh client
      // after a breath; a second failure hands the request to the next provider for a minute
      const cause = error.cause?.code || error.cause?.message || "";
      const conn = !error.status && /connection error|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|timed out|aborted/i.test(`${error.message} ${cause}`);
      if (conn) {
        error.network = true;
        if (_retried !== "conn" && _retried !== true) {
          this.log(`[voice] ${p} unreachable (${String(error.message).slice(0, 60)}${cause ? " · " + String(cause).slice(0, 40) : ""}); retrying once`);
          if (p === "anthropic") this.anthropic = null;
          await new Promise(r => setTimeout(r, 1200));
          return this.complete({ system, prompt, messages, image, maxTokens, timeout, task, _retried: "conn" });
        }
        if (_retried === "conn" && auto) {
          this.unreachable[p] = Date.now();
          const next = await this.provider();
          if (next && next !== p) { this.log(`[voice] ${p} still unreachable; ${next} takes the request`); return this.complete({ system, prompt, messages, image, maxTokens, timeout, task, _retried: true }); }
        }
        error.message = `voice provider ${p} unreachable (network): ${String(error.message).slice(0, 60)}`;
      }
      throw error;
    }
  }
}
