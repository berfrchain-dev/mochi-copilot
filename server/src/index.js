// Jimo Cloud. Stateless: every limit, counter and cache lives in Redis, accounts in Postgres, so
// a second instance behind the proxy is only a second container.
//
//   POST /rpc?api-key=…            Solana JSON-RPC (the app's SOLANA_RPC)
//   GET  /rpc?api-key=…  upgrade   the RPC socket (the app derives it from the same URL)
//   POST /ai/v1/chat/completions   OpenAI-compatible, Authorization: Bearer … (the app's OPENAI_BASE_URL)
//   GET  /healthz, /readyz         liveness, readiness (Postgres + Redis, and not shutting down)
import http from "node:http";
import { createClient } from "redis";
import { loadConfig } from "./config.js";
import { createPool, migrate } from "./db.js";
import { Auth, keyFrom } from "./auth.js";
import { Limits, flushUsage } from "./limits.js";
import { RpcGateway } from "./rpc.js";
import { RpcSockets } from "./rpc-ws.js";
import { AiGateway } from "./ai.js";
import { log } from "./log.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const redis = createClient({ url: config.redisUrl, socket: { connectTimeout: 5000, reconnectStrategy: n => Math.min(n * 200, 5000) } });
redis.on("error", error => log("redis.error", { error: error.message }));
await redis.connect();
await migrate(pool);

const auth = new Auth(pool);
const limits = new Limits(redis);
const rpc = new RpcGateway({ config, redis, limits });
const sockets = new RpcSockets({ config });
const ai = new AiGateway({ config, limits });
let stopping = false;

const send = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(text);
};

// The body as JSON, refused past `limit` bytes before it is all read.
function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(Object.assign(new Error("invalid JSON"), { status: 400 })); } });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, "http://x");
  let who = null, status = 500;
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(res, status = 200, { ok: true });
    if (req.method === "GET" && url.pathname === "/readyz") {
      const ok = !stopping && await Promise.all([pool.query("SELECT 1"), redis.ping()]).then(() => true, () => false);
      return send(res, status = ok ? 200 : 503, { ok });
    }
    const route = req.method === "POST" && url.pathname === "/rpc" ? "rpc" : req.method === "POST" && url.pathname === "/ai/v1/chat/completions" ? "ai" : null;
    if (!route) return send(res, status = 404, { error: "not found" });
    who = await auth.verify(keyFrom(req, url));
    if (!who) return send(res, status = 401, { error: "invalid or revoked key" });
    const body = await readJson(req, route === "rpc" ? 64 * 1024 : 12 * 1024 * 1024);   // the AI route carries chart pictures
    const out = route === "rpc" ? await rpc.handle(who, body) : await ai.handle(who, body);
    send(res, status = out.status, out.body);
  } catch (error) {
    status = error.status || 500;
    if (status === 500) log("http.error", { path: url.pathname, error: error.message });
    if (!res.headersSent) send(res, status, { error: status === 500 ? "internal error" : error.message });
  } finally {
    // the path only: the query string carries the key
    if (url.pathname !== "/healthz" && url.pathname !== "/readyz") log("http", { path: url.pathname, status, ms: Date.now() - started, user: who?.userId });
  }
});

server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname !== "/rpc" || stopping) return socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
  const who = await auth.verify(keyFrom(req, url)).catch(() => null);
  if (!who) return socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
  sockets.accept(req, socket, head, who);
});

server.headersTimeout = 15_000;
server.requestTimeout = 120_000;
server.keepAliveTimeout = 65_000;   // above the proxy's idle timeout, so it never reuses a socket being closed
server.listen(config.port, () => log("listening", { port: config.port }));

const flusher = setInterval(() => flushUsage(redis, pool).catch(error => log("usage.flush_error", { error: error.message })), 60_000);

// SIGTERM (docker stop): not ready any more, no new connections, sockets told to reconnect, the
// usage written, then out. Bounded at 10 s whatever hangs.
async function shutdown(signal) {
  if (stopping) return; stopping = true;
  log("stopping", { signal });
  const force = setTimeout(() => process.exit(1), 10_000); force.unref();
  clearInterval(flusher);
  sockets.closeAll();
  const closed = new Promise(resolve => server.close(resolve));
  server.closeIdleConnections();
  await closed;
  await flushUsage(redis, pool).catch(() => {});
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
