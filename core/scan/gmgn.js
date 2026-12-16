// GMGN OpenAPI: who holds a token (with GMGN's wallet tags: smart money, KOL, sniper, bundler,
// insider, dev, fresh wallet, bot) and the public KOL / smart-money trade feeds. Optional: needs
// GMGN_API_KEY (generated at gmgn.ai/ai/generateapi). Without it every call answers ok: false and
// the wallet book runs on labels and on what Jimo learns by itself.
//
// Auth ("exist" level): X-APIKEY header + timestamp (unix seconds, ±5 s) + client_id (a fresh
// UUID per request, replays rejected). Leaky bucket of 20/s on the server: a small local bucket
// and a cooldown on 429 keep Jimo polite.
import crypto from "node:crypto";
import { CONFIG } from "../config.js";

const HOST = "https://openapi.gmgn.ai";
const POOL_TYPE = 2;
// GMGN's wallet tags -> the book's tags
export const TAG_MAP = { smart_degen: "smart", renowned: "kol", kol: "kol", rat_trader: "insider", bundler: "bundler", sniper: "sniper", dev: "dev", dex_bot: "bot", whale: "whale", fresh_wallet: "fresh", transfer_in: "transfer", bluechip_owner: "bluechip" };

const bucket = { tokens: 12, at: Date.now() };
let cooldownUntil = 0;
export const gmgnConfigured = () => !!CONFIG.gmgnKey;
export const gmgnStatus = () => ({ configured: gmgnConfigured(), cooldownUntil, calls: stats.calls, errors: stats.errors, last: stats.last });
const stats = { calls: 0, errors: 0, last: null };

function take() {
  const now = Date.now();
  bucket.tokens = Math.min(12, bucket.tokens + ((now - bucket.at) / 1000) * 10); bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1; return true;
}

async function call(subPath, query = {}, { timeout = 2500, method = "GET", body = null } = {}) {
  if (!CONFIG.gmgnKey) return { ok: false, error: "no key" };
  if (Date.now() < cooldownUntil) return { ok: false, error: "cooldown" };
  if (!take()) return { ok: false, error: "local rate limit" };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...query, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() })) {
    if (v == null) continue;
    if (Array.isArray(v)) for (const item of v) q.append(k, String(item)); else q.append(k, String(v));
  }
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeout);
  stats.calls++;
  try {
    const res = await fetch(`${HOST}${subPath}?${q}`, { method, headers: { "X-APIKEY": CONFIG.gmgnKey, "Content-Type": "application/json", "User-Agent": "jimo-copilot/0.1" }, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    if (res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset") || json?.reset_at || 0) * 1000;
      cooldownUntil = reset > Date.now() ? Math.min(reset, Date.now() + 300000) : Date.now() + 5000;
      stats.errors++; stats.last = "429"; return { ok: false, error: "rate limited" };
    }
    if (!res.ok || (json && json.code != null && json.code !== 0)) { stats.errors++; stats.last = `${res.status} ${json?.message || json?.error || text.slice(0, 80)}`; return { ok: false, error: stats.last }; }
    stats.last = "ok";
    return { ok: true, data: json?.data ?? json };
  } catch (e) { stats.errors++; stats.last = e.name === "AbortError" ? "timeout" : e.message; return { ok: false, error: stats.last }; }
  finally { clearTimeout(t); }
}

const list = d => (Array.isArray(d) ? d : d?.list || d?.holders || d?.items || []);

function holder(h) {
  const tags = [...new Set((h.tags || h.wallet_tags || []).map(t => TAG_MAP[t] || null).filter(Boolean))];
  const tokenTags = (h.maker_token_tags || []).map(String);
  return {
    address: h.address || h.wallet_address || h.maker, pool: h.addr_type === POOL_TYPE,
    name: h.name || h.maker_info?.name || null, twitter: h.twitter_username || h.maker_info?.twitter_username || null,
    tags, tokenTags,
    pct: h.amount_percentage != null ? Math.round(h.amount_percentage * 1000) / 10 : null,
    soldPct: h.sell_amount_percentage != null ? Math.round(h.sell_amount_percentage * 100) : null,
    profitUsd: h.profit != null ? Math.round(h.profit) : null, pnl: h.profit_change ?? null,
    suspicious: !!h.is_suspicious, funder: h.native_transfer?.address || null,
    buys: h.buy_tx_count_cur ?? null, sells: h.sell_tx_count_cur ?? null,
  };
}

// the top holders of a token with GMGN's tags; pools dropped
export async function gmgnTopHolders(mint, { limit = 50, timeout = 2500 } = {}) {
  const r = await call("/v1/market/token_top_holders", { chain: "sol", address: mint, limit, order_by: "amount_percentage" }, { timeout });
  if (!r.ok) return r;
  const holders = list(r.data).map(holder).filter(h => h.address && !h.pool);
  const funders = {};
  for (const h of holders) if (h.funder) funders[h.funder] = (funders[h.funder] || 0) + 1;
  const sameFunder = Math.max(0, ...Object.values(funders));
  const count = tag => holders.filter(h => h.tags.includes(tag)).length;
  return { ok: true, holders, counts: { smart: count("smart"), kol: count("kol"), insider: count("insider"), bundler: count("bundler"), sniper: count("sniper"), fresh: count("fresh"), bot: count("bot"), suspicious: holders.filter(h => h.suspicious).length }, sameFunder, at: Date.now() };
}

// the top traders (realised profit) of a token

// 7d / 30d stats of up to 20 wallets: winrate, pnl, realised profit

// the public feeds: recent trades by GMGN's KOL / smart money wallets (who they are, what they buy)
export async function gmgnFeed(kind = "kol", { limit = 100, timeout = 4000 } = {}) {
  const r = await call(kind === "smart" ? "/v1/user/smartmoney" : "/v1/user/kol", { chain: "sol", limit }, { timeout });
  if (!r.ok) return r;
  const trades = list(r.data).map(t => ({
    wallet: t.maker, side: t.side, mint: t.base_address, symbol: t.base_token?.symbol || null, usd: t.amount_usd ?? null, at: (t.timestamp || 0) * 1000,
    closed: t.is_open_or_close === 1, name: t.maker_info?.name || null, twitter: t.maker_info?.twitter_username || null,
    tags: [...new Set((t.maker_info?.tags || []).map(x => TAG_MAP[x] || null).filter(Boolean)), kind === "smart" ? "smart" : "kol"],
  })).filter(t => t.wallet);
  return { ok: true, trades };
}
