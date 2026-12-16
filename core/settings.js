// Settings: what Jimo does and does not do, chosen on its ⚙ tab, kept in settings.json.
// Every entry here has a label the panel shows; add a line to add a switch. Entries with a
// `type` are a choice (select) or a secret (a key, kept on this machine only, never exported).
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "./config.js";
import { readJson, writeText } from "./util/store.js";

const FILE = path.join(CONFIG.dataDir, "settings.json");

export const SETTINGS = [
  { key: "hideWhenAway", label: "Hide when Axiom / GMGN / Padre is not in front", hint: "The window hides when you switch away and comes back when you return.", default: true },
  { key: "eyesOcr", label: "Screen eyes (OCR under the mouse)", hint: "Only with Axiom / GMGN / Padre in front, never on another window.", default: true },
  { key: "eyesClipboard", label: "Read the clipboard (copied CA)", hint: "A copied address becomes a scan.", default: true },
  { key: "takes", label: "Jimo's takes on tokens", hint: "A take on every token under your mouse: the reflex voice, instant and free. Jev (optional) sharpens its judgment.", default: true },
  { key: "focusNotes", label: "Notes while a token page is open", hint: "Written by the voice model below when something changes. Off without a model.", default: true },
  { key: "warnings", label: "Warnings from your losing patterns", hint: "When the token in front looks like one that burned you.", default: true },
  { key: "notify", label: "System notification on calls", hint: "When it calls an APE with confidence.", default: true },
  { key: "scout", label: "Scout the trenches in the background", hint: "Only while you are idle (no page open, no hover for 2 min), at most 40 tokens an hour: scans the hottest fresh pairs, learns from how they end, pings you on a strong one. Never on the Pulse.", default: true },
  { key: "walletDiscovery", label: "Wallet Discovery", hint: "Jimo learns the good wallets in the tokens you watch and calls out washed-up and wash-trading ones. Off: it stops naming wallets and stops reading their history.", default: true },
  { key: "jevOnHover", label: "Jev after 3 s on a card", hint: "A sweep over the Pulse costs nothing; a card you stay on gets a Jev judgment (1 credit). Open pages and pasted CAs always do.", default: true },
  { key: "tradeMode", label: "Trade mode", hint: "Jimo watches only the token page you have open: no calls, no scouting, no takes on hovers or copied CAs. Only the alerts about that token speak.", default: false },
  { key: "modeTrencher", label: "Mode: Trencher", hint: "Calls on tokens still on the curve, or bonded under $50k.", default: true },
  { key: "modeMidcap", label: "Mode: Midcap", hint: "Calls on bonded tokens from $50k to $1M.", default: true },
  { key: "modeLargecap", label: "Mode: Largecap", hint: "Calls on tokens above $1M.", default: true },
  { key: "alwaysOnTop", label: "Window always on top", hint: "Above every other program.", default: true },
  { key: "voice", label: "Voice model (chat, briefing, notes with a page open)", hint: "auto picks the first one configured: the primary endpoint, then the secondary (free tier), Anthropic, and a model server on this PC. Hover takes never use it.", type: "select", options: ["auto", "openai", "secondary", "local", "anthropic", "off"], default: "auto" },
  { key: "openaiKey", label: "Primary API key (OpenAI-compatible, prepaid)", hint: "Any OpenAI-compatible provider or gateway. Prepaid credits are the safe choice: when the balance is gone the calls stop, the card is never charged. Auto mode uses it first.", type: "secret", default: "" },
  { key: "openaiUrl", label: "Primary endpoint", hint: "Base URL of the OpenAI-compatible API. Empty = https://api.openai.com/v1.", type: "text", default: "" },
  { key: "openaiModel", label: "Analysis model (brief, swarm, take with the picture)", hint: "The model name as the endpoint above spells it. Empty = gpt-5-mini.", type: "text", default: "" },
  { key: "openaiFastModel", label: "Fast model (notes, chat, takes without the picture)", hint: "Empty = the analysis model. A smaller, faster model here cuts cost and latency.", type: "text", default: "" },
  { key: "aiBudget", label: "AI budget per month (USD)", hint: "Every call is estimated at list price and summed; at the limit the voice stops until next month (the reflex, the playbook and the tape keep going). Default 10.", type: "text", default: "10" },
  { key: "aiHourlyCap", label: "AI calls per hour, at most", hint: "A safety net against a loop: default 150.", type: "text", default: "150" },
  { key: "focusTakeLlm", label: "Model-written take when a page is open", hint: "With a page open the voice model rewrites the take with the picture and the lore. Costs one call per token opened.", default: true },
  { key: "webSearch", label: "Paid web search on open pages (Anthropic)", hint: "When the free engines block Jimo, the Anthropic web search tool reads the lore of a page you open: $0.01 per search, up to 2 per token. A hardscan may always use it.", default: false },
  { key: "braveSearchKey", label: "Brave Search API key (free 2000 a month)", hint: "api-dashboard.search.brave.com · keyless engines challenge bots at times; this key keeps the off-chain lore reliable and free.", type: "secret", default: "" },
  { key: "secondaryKey", label: "Secondary API key (OpenAI-compatible, free tier)", hint: "A second endpoint, used after the primary one. Needs the endpoint and model below.", type: "secret", default: "" },
  { key: "secondaryUrl", label: "Secondary endpoint", hint: "Base URL of the second OpenAI-compatible API.", type: "text", default: "" },
  { key: "secondaryModel", label: "Secondary model", hint: "The model name as that endpoint spells it.", type: "text", default: "" },
  { key: "anthropicKey", label: "Anthropic API key (paid)", hint: "console.anthropic.com · Haiku 4.5 by default, the cheapest Claude.", type: "secret", default: "" },
  { key: "typesafeKey", label: "Jev API key", hint: "TypeSafe direct (console.typesafe.ai, early access by waitlist, $0.042 per M tokens) or JevStation (jevstation.com/settings/apikeys, independent reseller, 200 free credits then ~$0.002 per judgment). Set the endpoint below to match.", type: "secret", default: "" },
  { key: "jevUrl", label: "Jev endpoint", hint: "Empty = JEV_URL from .env, else TypeSafe direct. JevStation: https://jevstation.com/api/v1/systemone", type: "text", default: "" },
  { key: "memory", label: "Long-term memory", hint: "Jimo remembers every graded token, your trades, rugs, your lessons and chats, on this PC. Needs the optional engine pack (docs/ENGINE.md). Remembering and recalling are free; the notes and chat use what it recalls.", default: true },
  { key: "memoryModel", label: "Model the memory learns with", hint: "It turns the memories into lessons a few times a day, in the background. auto is free only: the secondary endpoint, else the model server on this PC, else memory without learning. primary uses your primary key (paid, cents a day). fallback: the secondary endpoint, and the primary only while it is down. off: no model calls at all. JIMO_MEMORY_MODEL in .env sets it until you pick one here.", type: "select", options: ["auto", "secondary", "fallback", "primary", "local", "off"], default: "auto" },
  { key: "localUrl", label: "Local model server", hint: "A model server running on this PC. Empty = http://127.0.0.1:11434.", type: "text", default: "" },
  { key: "localModel", label: "Local model", hint: "A model available on that server.", type: "text", default: "qwen3:8b" },
];

export class Settings {
  constructor() {
    this.values = Object.fromEntries(SETTINGS.map(s => [s.key, s.default]));
    const saved = readJson(FILE, {});
    // keys the owner chose: only those beat .env. A saved setting that no longer exists, or a saved
    // choice that is no longer an option, is dropped and its default stands.
    for (const [k, v] of Object.entries(saved)) {
      const def = SETTINGS.find(s => s.key === k);
      if (!def || (def.type === "select" && !def.options.includes(v))) delete saved[k];
    }
    this.userSet = new Set(Object.keys(saved));
    Object.assign(this.values, saved);
  }
  get(key) { return this.values[key]; }
  set(key, value) {
    const def = SETTINGS.find(s => s.key === key);
    if (!def) return { ok: false, error: "unknown setting" };
    if (def.type === "select") { if (!def.options.includes(value)) return { ok: false, error: "not an option" }; this.values[key] = value; }
    else if (def.type === "secret" || def.type === "text") this.values[key] = String(value || "").trim().slice(0, 300);
    else this.values[key] = !!value;
    this.userSet.add(key);
    writeText(FILE, JSON.stringify(this.values, null, 1));
    return { ok: true, settings: this.all() };
  }
  // the keys the voice uses (settings first, .env second is the voice's own business)
  // is a token of this tier wanted right now (one or several modes on; none on = all)
  // the three mode buttons are the call switch: a call goes out only for a token whose tier is
  // switched on; no tier on means no calls at all; a tier not yet known gets no call either
  inMode(tier) {
    const on = { trencher: !!this.values.modeTrencher, midcap: !!this.values.modeMidcap, largecap: !!this.values.modeLargecap };
    if (!on.trencher && !on.midcap && !on.largecap) return false;
    return tier ? !!on[tier] : false;
  }
  // what the state broadcast may carry: every switch and text, never a secret
  public() { return Object.fromEntries(SETTINGS.filter(s => s.type !== "secret").map(s => [s.key, this.values[s.key]])); }
  keys() { return { openai: this.values.openaiKey || null, openaiUrl: this.values.openaiUrl || null, openaiModel: this.values.openaiModel || null, openaiFastModel: this.values.openaiFastModel || null, aiBudget: this.userSet.has("aiBudget") ? this.values.aiBudget || null : null, aiHourlyCap: this.userSet.has("aiHourlyCap") ? this.values.aiHourlyCap || null : null, secondary: this.values.secondaryKey || null, secondaryUrl: this.values.secondaryUrl || null, secondaryModel: this.values.secondaryModel || null, anthropic: this.values.anthropicKey || null, typesafeKey: this.values.typesafeKey || null, jevUrl: this.values.jevUrl || null, local: this.values.localUrl || null, localModel: this.userSet.has("localModel") ? this.values.localModel || null : null, braveSearch: this.values.braveSearchKey || null }; }
  // what the panel shows: a secret is shown only as set / not set
  all() { return SETTINGS.map(s => ({ ...s, value: s.type === "secret" ? (this.values[s.key] ? "set" : "") : this.values[s.key] })); }
}
