// The AI gateway: OpenAI-compatible /chat/completions, forwarded to the upstream provider with the
// server's key. Each user has a monthly budget; a call is refused once it is spent, so the worst overrun is
// one call. The app's own budget still runs on its side: this one is the one it cannot change.
import { log } from "./log.js";

// USD per million tokens, used only when the upstream does not report the cost itself.
export const PRICES = {
  "openai/gpt-5-mini": { in: 0.25, out: 2 },
  "openai/gpt-oss-120b": { in: 0.15, out: 0.6 },
};

// Request fields passed through as they are. Tools here are only function schemas the model may
// answer with (the memory's structured extraction); nothing runs on the provider's side.
const PASS = ["temperature", "top_p", "stop", "seed", "reasoning", "reasoning_effort", "response_format", "tools", "tool_choice"];

// null when the request may pass, otherwise the reason.
export function checkChat(body, limits) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "invalid body";
  if (!limits.aiModels.includes(body.model)) return `model not in your plan: ${String(body.model).slice(0, 60)}`;
  if (!Array.isArray(body.messages) || !body.messages.length) return "messages required";
  if (body.stream) return "streaming is not supported";
  if (body.plugins || body.web_search_options || /:online$/.test(body.model)) return "web search is not in your plan";
  return null;
}

export function costMicroUsd(model, usage) {
  if (!usage) return 0;
  if (typeof usage.cost === "number" && usage.cost >= 0) return Math.ceil(usage.cost * 1e6);
  const p = PRICES[model];
  if (!p) return 0;
  return Math.ceil((usage.prompt_tokens || 0) * p.in + (usage.completion_tokens || 0) * p.out);   // tokens × USD/M = micro-USD
}

export class AiGateway {
  constructor({ config, limits }) { this.config = config; this.limits = limits; }

  async handle(who, body) {
    const bad = checkChat(body, who.limits);
    if (bad) return { status: 400, body: { error: { message: bad } } };
    if (await this.limits.aiSpent(who) >= who.limits.aiMonthlyUsd * 1e6) return { status: 402, body: { error: { message: "monthly AI budget of your plan is spent" } } };

    // only the fields a chat needs go up (an allowlist: nothing that bills extra, like an upstream's
    // paid plugins, can ride along), with the token ceiling of the plan
    const out = { model: body.model, messages: body.messages, max_tokens: Math.min(Number(body.max_tokens ?? body.max_completion_tokens) || 1000, who.limits.aiMaxTokens), usage: { include: true } };
    for (const k of PASS) if (body[k] != null) out[k] = body[k];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.config.ai.timeoutMs);
    try {
      const r = await fetch(`${this.config.ai.url}/chat/completions`, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${this.config.ai.key}`, "x-title": "Jimo Cloud" },
        body: JSON.stringify(out),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) {
        log("ai.upstream_error", { status: r.status, model: body.model });
        return { status: r.status === 429 ? 429 : 502, body: { error: { message: r.status === 429 ? "AI provider busy, retry shortly" : "AI provider unavailable" } } };
      }
      const micro = costMicroUsd(body.model, j.usage);
      await this.limits.aiCharge(who, micro);
      if (j.usage) delete j.usage.cost;   // the app sums list prices itself; the provider's cost is ours
      return { status: 200, body: j };
    } catch (error) {
      log("ai.upstream_error", { model: body.model, error: error.name === "AbortError" ? "timeout" : error.message });
      return { status: 504, body: { error: { message: "AI provider timed out" } } };
    } finally { clearTimeout(timer); }
  }
}
