// The RPC socket: each app socket gets its own upstream socket, and only subscribe / unsubscribe
// calls for logs and accounts go up. Connections and live subscriptions are capped per user.
import WebSocket, { WebSocketServer } from "ws";
import { WS_METHODS } from "./rpc.js";
import { log } from "./log.js";

const MAX_MESSAGE = 64 * 1024;

export class RpcSockets {
  constructor({ config }) {
    this.config = config;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
    this.perUser = new Map();   // userId -> open sockets on this instance
  }

  // Called from the HTTP upgrade once the key is verified. Refuses past the plan's connections.
  accept(req, socket, head, who) {
    const open = this.perUser.get(who.userId) || 0;
    if (open >= who.limits.wsConnections) { socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n"); return; }
    this.wss.handleUpgrade(req, socket, head, client => this.bridge(client, who));
  }

  bridge(client, who) {
    this.perUser.set(who.userId, (this.perUser.get(who.userId) || 0) + 1);
    const up = new WebSocket(this.config.rpc.wsUrl, { maxPayload: 16 * 1024 * 1024 });
    const queued = [];
    let subs = 0, closed = false;
    const refuse = (id, message) => client.send(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } }));

    client.on("message", (data, isBinary) => {
      if (isBinary) return refuse(null, "text frames only");
      let msg; try { msg = JSON.parse(data.toString()); } catch { return refuse(null, "invalid JSON"); }
      if (!msg || typeof msg !== "object" || Array.isArray(msg) || !WS_METHODS.has(msg.method)) return refuse(msg?.id, "method not allowed on the socket");
      if (msg.method.endsWith("Subscribe")) {
        if (subs >= who.limits.wsSubscriptions) return refuse(msg.id, "subscription limit reached");
        subs++;
      } else subs = Math.max(0, subs - 1);
      const text = JSON.stringify(msg);
      if (up.readyState === WebSocket.OPEN) up.send(text); else queued.push(text);
    });
    up.on("open", () => { for (const m of queued.splice(0)) up.send(m); });
    up.on("message", data => { if (client.readyState === WebSocket.OPEN) client.send(data.toString()); });

    // a dead peer on either side is noticed within a minute and both ends close
    let alive = true;
    client.on("pong", () => { alive = true; });
    const ping = setInterval(() => { if (!alive) return client.terminate(); alive = false; client.ping(); }, 30_000);

    const close = (code, why) => {
      if (closed) return; closed = true;
      clearInterval(ping);
      this.perUser.set(who.userId, Math.max(0, (this.perUser.get(who.userId) || 1) - 1));
      try { client.close(code); } catch { /* gone */ }
      try { up.close(); } catch { /* gone */ }
      if (why) log("ws.closed", { user: who.userId, why });
    };
    client.on("close", () => close(1000));
    client.on("error", () => close(1011, "client error"));
    up.on("close", () => close(1011));
    up.on("error", error => close(1011, `upstream: ${error.message}`));
  }

  // On shutdown: tell every app socket to reconnect (1012 = service restart).
  closeAll() { for (const c of this.wss.clients) { try { c.close(1012); } catch { /* gone */ } } }
}
