// One port for everything: the overlay, the browser fallback, the extension's screen reports
// and the live stream of verdicts. HTTP for the static page and the ingest, WebSocket for the
// rest, local only.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import { CONFIG, ROOT } from "./config.js";
import { SESSION, sessionOk, hostOk, rateOk } from "./guard.js";

const STATIC = path.join(ROOT, "app", "renderer");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

// Who may talk to the core, in three rings:
//   owner     the overlay page (and the browser view) with this launch's secret (core/guard.js):
//             everything. Only a page served from this port can read the secret.
//   local     this machine without the secret (curl, a script, the overlay before it has it):
//             reads only.
//   reporter  the extension and the trading sites: report the screen and read, never change
//             settings, export the identity or spend credits.
// A browser page sends its Origin and cannot forge it. "null" (a sandboxed frame, a file:// page,
// a data: URL) is nobody: such a page can be anyone's. And every request must name this machine
// as its Host: a hostile name pointed at 127.0.0.1 (DNS rebinding) brings its own.
const LOCAL = new Set([`http://127.0.0.1:${CONFIG.port}`, `http://localhost:${CONFIG.port}`]);
const REPORTERS = /^(chrome-extension|moz-extension):\/\/|^https:\/\/([a-z0-9-]+\.)?(axiom\.trade|gmgn\.ai|padre\.gg)$/i;
export function trustOf(origin) {
  if (!origin) return "local";
  if (origin === "null") return null;
  if (LOCAL.has(origin)) return "local";
  if (REPORTERS.test(origin)) return "reporter";
  return null;
}
// commands that change nothing and spend nothing: any trusted client; everything else (settings,
// keys, wallets, the book, explain, chat, import / export, trades, sleep...) needs the owner
export const READ_ONLY = new Set(["state", "recent", "diary", "tape", "eyes", "book", "advice", "metas", "volume", "analyze"]);
export function allowed(trust, type, owner = false) { return owner ? trust === "local" : (trust === "local" || trust === "reporter") && READ_ONLY.has(type); }
// what a socket without the secret hears: the verdicts the extension paints on the cards. The
// owner's wallets, positions, friends, diary and settings never go to a reporter.
const REPORTER_EVENTS = new Set(["verdict", "scanned", "focus", "comment"]);
// a fetch from another site carries this header; a navigation, an <img>, a same-origin call do not
const crossSite = req => req.headers["sec-fetch-site"] === "cross-site" || req.headers["sec-fetch-site"] === "same-site";

function json(res, code, body, origin = null) {
  const headers = { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "no-store" };
  if (origin && trustOf(origin)) { headers["access-control-allow-origin"] = origin; headers["access-control-allow-headers"] = "content-type"; headers.vary = "origin"; }
  res.writeHead(code, headers);
  res.end(JSON.stringify(body));
}
function readBody(req, limit = 512_000) {
  return new Promise((resolve, reject) => {
    let data = ""; req.on("data", c => { data += c; if (data.length > limit) { reject(new Error("too large")); req.destroy(); } });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}
// the picture proxy fetches for the page: public web only, never this machine or the LAN
function publicImageUrl(u) {
  let url; try { url = new URL(String(u || "")); } catch { return false; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return !(h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === "::1" || /^(fc|fd|fe80)/.test(h) || /^\d+$/.test(h));
}

export function startServer({ copilot, log = console.log }) {
  // one line per kind of refusal a minute: a hostile page in a loop does not flood the log
  const saidAt = new Map();
  const refused = (key, text) => { const now = Date.now(); if (now - (saidAt.get(key) || 0) > 60000) { saidAt.set(key, now); log(`[server] refused ${text}`); } };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (!hostOk(req.headers.host)) { refused(`host:${req.headers.host}`, `${req.method} ${url.pathname} for host ${String(req.headers.host || "none").slice(0, 60)} (not this machine: DNS rebinding?)`); res.writeHead(421, { "content-type": "text/plain" }); return res.end("wrong host"); }
    const origin = req.headers.origin || null, trust = trustOf(origin);
    if (req.method === "OPTIONS") return json(res, trust ? 204 : 403, {}, origin);
    if (!trust) { refused(`origin:${origin}`, `${req.method} ${url.pathname} from ${origin}`); return json(res, 403, { error: "origin not allowed" }); }
    const owner = trust === "local" && sessionOk(req.headers["x-jimo-session"]);
    const api = url.pathname.startsWith("/api/") || url.pathname === "/ingest";
    if (api && trust !== "local" && !(url.pathname === "/ingest" || url.pathname === "/api/state" || url.pathname === "/api/recent" || url.pathname === "/api/token")) return json(res, 403, { error: "read-only origin" }, origin);
    try {
      // the launch secret, for the overlay page only: same origin (no Origin header, or ours) and
      // not fetched from another site; a page elsewhere can neither send this nor read the answer
      if (url.pathname === "/api/session") {
        if (req.method !== "GET" || (origin && !LOCAL.has(origin)) || crossSite(req)) { refused("session", `the session secret to ${origin || req.headers["sec-fetch-site"] || "?"}`); return json(res, 403, { error: "not from here" }); }
        return json(res, 200, { token: SESSION });
      }
      if (req.method === "POST" && url.pathname === "/ingest") {
        const body = await readBody(req);
        return json(res, 200, copilot.ingest(body), origin);
      }
      if (req.method === "POST" && url.pathname === "/api/analyze") {
        if (!rateOk("analyze")) return json(res, 429, { error: "slow down" }, origin);
        const body = await readBody(req);
        return json(res, 200, copilot.analyze(body.mint, body) || { error: "not a mint" }, origin);
      }
      if (req.method === "POST" && url.pathname === "/api/command") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || !allowed(trust, body.type, owner)) { refused(`cmd:${body?.type}`, `command ${String(body?.type).slice(0, 30)} without the owner's session (${origin || "no origin"})`); return json(res, 403, { error: "not allowed without the session" }, origin); }
        if (!rateOk(body.type)) return json(res, 429, { ok: false, error: "Too many in a minute: give it a breath." }, origin);
        return json(res, 200, await copilot.command(body), origin);
      }
      if (url.pathname === "/api/state") {
        // a reporter (the extension, the trading sites) learns that Jimo is up, nothing of the owner
        if (trust === "reporter") return json(res, 200, { ok: true }, origin);
        return json(res, 200, copilot.state(), origin);
      }
      if (url.pathname === "/img") {
        if (crossSite(req) || !publicImageUrl(url.searchParams.get("u"))) { res.writeHead(404); return res.end(); }
        const { fetchImage } = await import("./scan/images.js");
        const img = await fetchImage(url.searchParams.get("u"));
        if (!img) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { "content-type": img.type, "cache-control": "public, max-age=86400", "content-length": img.data.length, "x-content-type-options": "nosniff" });
        return res.end(img.data);
      }
      // the identity, the brain, a battle: the owner only (the export opens as a page: the secret
      // rides in its address, which no other site can know)
      if (url.pathname === "/api/export") {
        if (crossSite(req) || !sessionOk(url.searchParams.get("s"))) { refused("export", `an export without the owner's session (${req.headers["sec-fetch-site"] || "no fetch site"})`); return json(res, 403, { error: "not allowed without the session" }); }
        if (!rateOk("export")) return json(res, 429, { error: "slow down" });
        const data = await copilot.export(url.searchParams.get("secret") === "1");
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "content-disposition": `attachment; filename="jimo-${String(data.owner.name).replace(/[^\w.-]+/g, "_").slice(0, 40)}-${data.owner.id.slice(0, 8)}${data.secret ? "-BACKUP" : ""}.jimo.json"` });
        return res.end(JSON.stringify(data));
      }
      if (req.method === "POST" && (url.pathname === "/api/import" || url.pathname === "/api/duel")) {
        const what = url.pathname.slice(5);
        if (!owner) { refused(what, `an ${what} without the owner's session`); return json(res, 403, { error: "not allowed without the session" }); }
        if (!rateOk(what)) return json(res, 429, { error: "slow down" });
        const body = await readBody(req, 50_000_000);
        return json(res, 200, what === "import" ? await copilot.import(body) : await copilot.duel(body));
      }
      if (url.pathname === "/api/recent") return json(res, 200, copilot.scanner.recent(Number(url.searchParams.get("limit")) || 40), origin);
      if (url.pathname === "/api/token") { const r = copilot.scanner.get(url.searchParams.get("mint")); return json(res, r ? 200 : 404, r ? copilot.scanner.card(r) : { error: "unknown" }, origin); }
      // static
      let file = url.pathname === "/" ? "/index.html" : url.pathname;
      file = path.normalize(path.join(STATIC, file));
      if (!file.startsWith(STATIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
      fs.createReadStream(file).pipe(res);
    } catch (error) { json(res, 500, { error: String(error.message || error) }); }
  });

  const wss = new WebSocketServer({
    server, path: "/ws", maxPayload: 60_000_000,
    verifyClient: ({ origin, req }, done) => {
      if (!hostOk(req.headers.host)) { refused(`wshost:${req.headers.host}`, `a socket for host ${String(req.headers.host || "none").slice(0, 60)} (DNS rebinding?)`); return done(false, 421, "wrong host"); }
      const t = trustOf(origin); if (!t) refused(`ws:${origin}`, `a socket from ${origin}`);
      done(!!t, 403, "origin not allowed");
    },
  });
  const safeSend = (ws, msg) => { if (ws.readyState === 1) { try { ws.send(msg); } catch { /* closing */ } } };
  wss.on("connection", (ws, req) => {
    ws.trust = trustOf(req.headers.origin) || "reporter";
    // the overlay page opens its socket with the secret in the address (?s=): the owner's socket
    let token = null; try { token = new URL(req.url, "http://localhost").searchParams.get("s"); } catch { /* none */ }
    ws.owner = ws.trust === "local" && sessionOk(token);
    safeSend(ws, JSON.stringify(ws.owner ? { type: "hello", owner: true, state: copilot.state(), recent: copilot.scanner.recent(40), diary: copilot.diary(30) } : { type: "hello", owner: false, recent: copilot.scanner.recent(40) }));
    ws.on("message", async raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!m || typeof m !== "object") return;
      try {
        if (!allowed(ws.trust, m.type, ws.owner)) { refused(`wscmd:${m.type}`, `command ${String(m.type).slice(0, 30)} on a socket without the owner's session (${ws.trust})`); safeSend(ws, JSON.stringify({ type: "error", id: m.id, error: "not allowed without the session" })); return; }
        if (!rateOk(m.type)) { safeSend(ws, JSON.stringify({ type: "reply", id: m.id, ok: false, error: "Too many in a minute: give it a breath." })); return; }
        const reply = await copilot.command(m);
        if (m.id != null) safeSend(ws, JSON.stringify({ type: "reply", id: m.id, ...reply }));
      } catch (error) { safeSend(ws, JSON.stringify({ type: "error", id: m.id, error: String(error.message || error) })); }
    });
  });
  const clients = () => { let n = 0; for (const c of wss.clients) if (c.readyState === 1) n++; return n; };
  const broadcast = (type, data) => {
    if (!clients()) return;   // nobody listening: nothing is built or serialised
    const msg = JSON.stringify({ type, ...(data && typeof data === "object" && !Array.isArray(data) ? { data } : { data }) });
    const open = REPORTER_EVENTS.has(type);
    for (const c of wss.clients) if (c.readyState === 1 && (c.owner || open)) { try { c.send(msg); } catch { /* closing */ } }
  };
  server.on("error", error => { copilot.serverError = error; log(`[server] cannot listen on ${CONFIG.port}: ${error.code || error.message}${error.code === "EADDRINUSE" ? " (another Jimo is running: stop it first)" : ""}`); });
  server.listen(CONFIG.port, "127.0.0.1", () => log(`[server] http://127.0.0.1:${CONFIG.port}  (overlay, browser view, extension ingest)`));
  return { server, wss, broadcast, clients, close: () => new Promise(r => { for (const c of wss.clients) c.terminate(); server.close(() => r()); }) };
}
