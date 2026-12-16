// API keys: 32 random bytes shown once, stored as SHA-256. A verified key is remembered for a
// minute, so a revocation or a suspension takes effect within 60 s without a database read per call.
import crypto from "node:crypto";
import { PLANS } from "./config.js";

const TTL = 60_000;
const TOUCH_EVERY = 5 * 60_000;

export function newKey() {
  const key = `jimo_${crypto.randomBytes(32).toString("base64url")}`;
  return { key, hash: hashKey(key), prefix: key.slice(0, 12) };
}
export const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
export const looksLikeKey = key => typeof key === "string" && /^jimo_[A-Za-z0-9_-]{43}$/.test(key);

// The key from `Authorization: Bearer` (the AI route) or `?api-key=` (the RPC route: the app keeps
// its RPC as one URL and derives the socket from it, and its log already masks `api-key=`).
export function keyFrom(req, url) {
  const h = req.headers.authorization;
  if (h && h.startsWith("Bearer ")) return h.slice(7).trim();
  return url.searchParams.get("api-key");
}

export class Auth {
  constructor(pool) { this.pool = pool; this.cache = new Map(); }

  // { userId, plan, limits } or null. Unknown, revoked and suspended keys all answer null.
  async verify(key) {
    if (!looksLikeKey(key)) return null;
    const hash = hashKey(key);
    const hit = this.cache.get(hash);
    const now = Date.now();
    if (hit && now - hit.at < TTL) return hit.who;
    const { rows } = await this.pool.query(
      `SELECT k.id AS key_id, k.last_used_at, u.id AS user_id, u.plan
         FROM api_keys k JOIN users u ON u.id = k.user_id
        WHERE k.hash = $1 AND k.revoked_at IS NULL AND u.status = 'active'`, [hash]);
    const row = rows[0];
    const who = row && PLANS[row.plan] ? { userId: String(row.user_id), plan: row.plan, limits: PLANS[row.plan] } : null;
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(hash, { who, at: now });
    if (row && (!row.last_used_at || now - new Date(row.last_used_at).getTime() > TOUCH_EVERY)) {
      this.pool.query("UPDATE api_keys SET last_used_at = now() WHERE id = $1", [row.key_id]).catch(() => {});
    }
    return who;
  }
}
