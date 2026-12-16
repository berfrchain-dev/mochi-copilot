// PumpPortal: a free WebSocket that announces every pump.fun / bonk launch the moment it
// lands, with name, ticker, metadata URI, creator and the first buy. The same launches reach
// the Axiom and GMGN Pulse a moment later; this is how Jimo often has a verdict ready before
// the row even renders on your screen.
import WebSocket from "ws";

export class PumpPortalFeed {
  constructor({ onToken, onMigration, log = console.log }) {
    this.onToken = onToken; this.onMigration = onMigration; this.log = log;
    this.ws = null; this.stopped = true; this.backoff = 1000; this.count = 0; this.lastAt = 0;
  }
  start() {
    this.stopped = false; this.connect();
  }
  stop() { this.stopped = true; if (this.ws) { try { this.ws.close(); } catch { /* closing */ } this.ws = null; } }
  get connected() { return !!this.ws && this.ws.readyState === WebSocket.OPEN; }
  connect() {
    if (this.stopped) return;
    const ws = new WebSocket("wss://pumpportal.fun/api/data");
    this.ws = ws;
    ws.on("open", () => {
      this.backoff = 1000;
      ws.send(JSON.stringify({ method: "subscribeNewToken" }));
      ws.send(JSON.stringify({ method: "subscribeMigration" }));
      this.log("[feed] pumpportal connected");
    });
    ws.on("message", raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.txType === "create" && m.mint) {
        this.count++; this.lastAt = Date.now();
        this.onToken({
          mint: m.mint, name: m.name, symbol: m.symbol, uri: m.uri, creator: m.traderPublicKey,
          platform: m.pool === "bonk" ? "bonk" : "pumpfun", feed: "direct", createdAt: Date.now(),
          initialBuySol: m.solAmount, marketCapSol: m.marketCapSol, signature: m.signature,
        });
      } else if (m.txType === "migrate" && m.mint && this.onMigration) {
        this.onMigration({ mint: m.mint, pool: m.pool, signature: m.signature });
      }
    });
    ws.on("close", () => { this.ws = null; if (!this.stopped) { setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(30000, this.backoff * 2); } });
    ws.on("error", e => { this.log("[feed] pumpportal error", e.message || e); });
  }
}
