// The Solana JSON-RPC gateway. Only the methods the Jimo app calls pass; each answer that can be
// shared is cached in Redis, and identical calls in flight at the same moment share one upstream
// request. Every Jimo looks at the same Pulse, so the second user to scan a token mostly reads cache.
import crypto from "node:crypto";
import { log } from "./log.js";
import { Semaphore } from "./limits.js";

// method -> seconds an answer stays shared. 0 = never cached (still coalesced while in flight).
const METHODS = {
  getTransaction: 86400,          // a confirmed transaction never changes
  getSignaturesForAddress: 2,
  getAccountInfo: 1,
  getMultipleAccounts: 1,
  getBalance: 2,
  getTokenAccountsByOwner: 2,
  getTokenSupply: 5,
  getTokenLargestAccounts: 5,     // holder maps: heavy upstream, read by everyone looking at the token
  getProgramAccounts: 5,
  getFirstAvailableBlock: 3600,
};
export const WS_METHODS = new Set(["logsSubscribe", "logsUnsubscribe", "accountSubscribe", "accountUnsubscribe"]);

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// null when the call may pass, otherwise the JSON-RPC error to answer with.
export function checkCall(body) {
  if (Array.isArray(body)) return rpcError(null, -32600, "batch requests are not supported");
  if (!body || typeof body !== "object" || body.jsonrpc !== "2.0" || typeof body.method !== "string") return rpcError(body?.id, -32600, "invalid request");
  if (!(body.method in METHODS)) return rpcError(body.id, -32601, `method not allowed: ${String(body.method).slice(0, 40)}`);
  if (body.params != null && !Array.isArray(body.params)) return rpcError(body.id, -32602, "params must be an array");
  // an unfiltered getProgramAccounts reads a whole program: refused before it costs anything
  if (body.method === "getProgramAccounts" && !(Array.isArray(body.params?.[1]?.filters) && body.params[1].filters.length)) return rpcError(body.id, -32602, "getProgramAccounts needs filters");
  return null;
}

// Seconds this answer may be shared, 0 for none. "processed" is the freshest view and changes
// every slot; a null transaction may simply not be confirmed yet.
export function ttlFor(method, params, result) {
  const ttl = METHODS[method] || 0;
  if (!ttl) return 0;
  const opts = (params || []).find(p => p && typeof p === "object" && !Array.isArray(p));
  if (opts?.commitment === "processed") return 0;
  if (method === "getTransaction" && result == null) return 0;
  return ttl;
}

export const cacheKey = (method, params) => `rpc:${method}:${crypto.createHash("sha256").update(JSON.stringify(params ?? [])).digest("base64url")}`;

export class RpcGateway {
  constructor({ config, redis, limits }) {
    this.config = config; this.redis = redis; this.limits = limits;
    this.upstream = new Semaphore(config.rpc.concurrency, config.rpc.queueMax);
    this.inflight = new Map();
  }

  // Answers { status, body } for one JSON-RPC call already parsed.
  async handle(who, body) {
    const bad = checkCall(body);
    if (bad) return { status: 400, body: bad };
    const allowed = await this.limits.rpc(who);
    if (!allowed.ok) return { status: 429, body: rpcError(body.id, -32005, allowed.reason === "daily" ? "daily request quota reached" : "too many requests") };

    const key = cacheKey(body.method, body.params);
    const cached = await this.redis.get(key).catch(() => null);
    if (cached != null) { this.limits.cacheHit(who); return { status: 200, body: { jsonrpc: "2.0", id: body.id, result: JSON.parse(cached) } }; }

    // the same call already on its way up: wait for that one instead of sending another
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.limits.line(who).run(() => this.upstream.run(() => this.call(body.method, body.params)))
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    try {
      const answer = await pending;
      if (answer.error) return { status: 200, body: { jsonrpc: "2.0", id: body.id, error: answer.error } };
      const ttl = ttlFor(body.method, body.params, answer.result);
      if (ttl) this.redis.set(key, JSON.stringify(answer.result), { EX: ttl }).catch(() => {});
      return { status: 200, body: { jsonrpc: "2.0", id: body.id, result: answer.result } };
    } catch (error) {
      const busy = error.message === "queue full";
      log("rpc.upstream_error", { method: body.method, error: error.message });
      return { status: busy ? 503 : 502, body: rpcError(body.id, -32603, busy ? "gateway busy, retry shortly" : "upstream unavailable") };
    }
  }

  // One upstream call, retried once with jitter on a rate limit, a 5xx or a network error: every
  // allowed method is a read, so a retry never does anything twice.
  async call(method, params, attempt = 0) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.config.rpc.timeoutMs);
    try {
      const r = await fetch(this.config.rpc.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: ctrl.signal });
      if ((r.status === 429 || r.status >= 500) && attempt === 0) throw Object.assign(new Error(`upstream ${r.status}`), { retry: true });
      if (!r.ok) throw new Error(`upstream ${r.status}`);
      const j = await r.json();
      return { result: j.result ?? null, error: j.error || null };
    } catch (error) {
      if (attempt === 0 && (error.retry || error.name === "TypeError")) {
        await new Promise(res => setTimeout(res, 100 + Math.random() * 300));
        return this.call(method, params, 1);
      }
      throw error;
    } finally { clearTimeout(timer); }
  }
}
