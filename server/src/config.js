// Configuration from the environment only (Docker injects it from server/.env). Fail closed: a
// missing secret stops the boot instead of running a gateway that forwards to nowhere or to
// an open upstream.
const env = process.env;

function required(name) {
  const v = env[name];
  if (!v) throw new Error(`${name} is required (see server/.env.example)`);
  return v;
}
const num = (name, fallback) => (env[name] == null || env[name] === "" ? fallback : Number(env[name]));

// Plans live in code, not in the database: a change is a reviewed commit and a redeploy, and no
// admin typo can hand someone an unlimited plan. Every limit is per user.
export const PLANS = {
  beta: {
    rpcPerSecond: 200,          // anti-abuse ceiling; a deep read bursts ~100 calls, so it stays well above it
    rpcInFlight: 32,            // calls of one user at the upstream at once; the rest wait in line, not refused
    rpcDaily: 400_000,
    wsConnections: 4,           // the tape and the friends tracker hold one each
    wsSubscriptions: 96,
    aiMonthlyUsd: 5,
    aiModels: ["openai/gpt-5-mini", "openai/gpt-oss-120b"],
    aiMaxTokens: 6000,
  },
  pro: {
    rpcPerSecond: 300,
    rpcInFlight: 48,
    rpcDaily: 1_500_000,
    wsConnections: 6,
    wsSubscriptions: 192,
    aiMonthlyUsd: 15,
    aiModels: ["openai/gpt-5-mini", "openai/gpt-oss-120b"],
    aiMaxTokens: 8000,
  },
};

export function loadConfig() {
  const rpcUrl = required("UPSTREAM_RPC_URL");
  if (!/^https:\/\//.test(rpcUrl) && env.ALLOW_INSECURE_UPSTREAM !== "1") throw new Error("UPSTREAM_RPC_URL must be https");
  return {
    port: num("PORT", 8080),
    databaseUrl: required("DATABASE_URL"),
    redisUrl: required("REDIS_URL"),
    rpc: {
      url: rpcUrl,
      wsUrl: env.UPSTREAM_RPC_WS_URL || rpcUrl.replace(/^http/, "ws"),
      concurrency: num("UPSTREAM_RPC_CONCURRENCY", 40),   // the upstream plan's own ceiling
      queueMax: num("UPSTREAM_RPC_QUEUE", 2000),
      timeoutMs: num("UPSTREAM_RPC_TIMEOUT_MS", 10_000),
    },
    ai: {
      url: required("UPSTREAM_AI_URL").replace(/\/$/, ""),
      key: required("UPSTREAM_AI_KEY"),
      timeoutMs: num("UPSTREAM_AI_TIMEOUT_MS", 90_000),
    },
  };
}
