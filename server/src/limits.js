// Per-user limits and counters, in Redis so every instance sees the same numbers. One round trip
// per call: the per-second window, the daily total and the "who used today" set in one MULTI.
const day = (d = new Date()) => d.toISOString().slice(0, 10);
const month = (d = new Date()) => d.toISOString().slice(0, 7);

export class Limits {
  constructor(redis) { this.redis = redis; this.lines = new Map(); }

  // { ok: true } or { ok: false, reason }. Counts the call even when refused by the daily cap, so
  // a client hammering past it does not get a free retry.
  async rpc(who) {
    const sec = Math.floor(Date.now() / 1000), d = day();
    const [perSec, , daily] = await this.redis.multi()
      .incr(`rl:${who.userId}:${sec}`).expire(`rl:${who.userId}:${sec}`, 2)
      .hIncrBy(`usage:${d}:${who.userId}`, "rpc", 1)
      .expire(`usage:${d}:${who.userId}`, 3 * 86400)
      .sAdd(`usage:${d}:users`, who.userId).expire(`usage:${d}:users`, 3 * 86400)
      .exec();
    if (perSec > who.limits.rpcPerSecond) return { ok: false, reason: "rate" };
    if (daily > who.limits.rpcDaily) return { ok: false, reason: "daily" };
    return { ok: true };
  }

  cacheHit(who) { this.redis.hIncrBy(`usage:${day()}:${who.userId}`, "hit", 1).catch(() => {}); }

  // Spent this month in micro-USD; the AI route refuses a call once it reaches the plan's budget.
  async aiSpent(who) { return Number(await this.redis.get(`ai:${month()}:${who.userId}`)) || 0; }

  async aiCharge(who, microUsd) {
    const d = day(), m = month();
    await this.redis.multi()
      .incrBy(`ai:${m}:${who.userId}`, microUsd).expire(`ai:${m}:${who.userId}`, 40 * 86400)
      .hIncrBy(`usage:${d}:${who.userId}`, "ai", 1).hIncrBy(`usage:${d}:${who.userId}`, "aiusd", microUsd)
      .expire(`usage:${d}:${who.userId}`, 3 * 86400)
      .sAdd(`usage:${d}:users`, who.userId).expire(`usage:${d}:users`, 3 * 86400)
      .exec();
  }

  // A line per user in front of the upstream: past `rpcInFlight` calls at once the next one waits
  // instead of failing, so a deep read of 100 holders slows down rather than coming back half empty.
  // Per instance; with several instances the ceiling multiplies, which the global semaphore bounds.
  line(who) {
    const id = `${who.userId}:${who.plan}`;   // a plan change gets a new line with the new width
    let l = this.lines.get(id);
    if (!l) { l = new Semaphore(who.limits.rpcInFlight, 500); this.lines.set(id, l); }
    return l;
  }
}

// Copies today's and yesterday's totals from Redis into Postgres. Absolute values, so the upsert is
// idempotent and safe to run from every instance.
export async function flushUsage(redis, pool) {
  for (const d of [day(new Date(Date.now() - 86400000)), day()]) {
    const users = await redis.sMembers(`usage:${d}:users`);
    for (const id of users) {
      const h = await redis.hGetAll(`usage:${d}:${id}`);
      await pool.query(
        `INSERT INTO usage_daily (user_id, day, rpc_requests, rpc_cache_hits, ai_requests, ai_micro_usd)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, day) DO UPDATE SET rpc_requests = EXCLUDED.rpc_requests, rpc_cache_hits = EXCLUDED.rpc_cache_hits,
           ai_requests = EXCLUDED.ai_requests, ai_micro_usd = EXCLUDED.ai_micro_usd`,
        [id, d, Number(h.rpc) || 0, Number(h.hit) || 0, Number(h.ai) || 0, Number(h.aiusd) || 0]);
    }
  }
}

// Bounded concurrency with a bounded queue: `run` waits for a slot, and throws "queue full" past
// `queueMax` waiting callers instead of growing without end.
export class Semaphore {
  constructor(max, queueMax) { this.max = max; this.queueMax = queueMax; this.active = 0; this.queue = []; }
  async run(fn) {
    if (this.active >= this.max) {
      if (this.queue.length >= this.queueMax) throw new Error("queue full");
      await new Promise(resolve => this.queue.push(resolve));
    } else this.active++;
    try { return await fn(); }
    finally { const next = this.queue.shift(); if (next) next(); else this.active--; }
  }
}
