// Track friends: the owner names a friend, gives his wallet and the market-cap band he cares about,
// and Jimo makes a call the moment that friend buys a token in the band.
//
// Live: one logsSubscribe per friend on the RPC's socket (confirmed: the transaction is readable at
// once), a safety poll when the socket is down. Each transaction is read for what the friend's
// wallet bought and sold (core/ask/agents.js tradeOf).
//
// No spam (friends' wallets can fire buys like a bot):
//   one call per friend per token; more buys of it add up quietly, and speak again only when the
//     position doubled and ten minutes passed
//   a friend's buy far below his own usual size is noise (relative: under a fifth of his median)
//   at most three calls per friend in ten minutes; the rest are counted and said once as a digest
//   a sale of a token Jimo called is said once per ten minutes
// Two friends in the same token within 30 minutes: the call says so (friends' confluence).
import path from "node:path";
import { CONFIG } from "../config.js";
import { readJson, writeText } from "../util/store.js";
import { rpc } from "../scan/chain.js";
import { signaturesOf, txParams } from "../scan/deep.js";
import { scanJup, priceNow } from "../scan/market.js";
import { tradeOf } from "../ask/agents.js";
import { WSOL } from "../solana/consts.js";

const FILE = path.join(CONFIG.dataDir, "friends.json");
const WS_URL = CONFIG.rpc.replace(/^http/, "ws");
const WS = globalThis.WebSocket || (await import("ws")).default;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_FRIENDS = 25, WINDOW = 10 * 60000, PER_WINDOW = 3, POSITION_TTL = 6 * 3600000;
const short = a => `${a.slice(0, 4)}…`;
const usd = v => (v == null ? "?" : v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);
const solTxt = v => (v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3));
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

export class FriendsTracker {
  constructor({ copilot, log = console.log }) {
    this.c = copilot; this.log = log;
    this.list = (readJson(FILE, []) || []).filter(f => f && B58.test(f.address));
    this.state = new Map();   // address -> { byMint, saidAt[], skipped, sizes[], last }
    this.ws = null; this.byReq = new Map(); this.bySub = new Map(); this.reqId = 100;
    this.seen = new Set(); this.wsAlive = false; this.lastWsAt = 0; this.fails = 0; this.stopped = false;
  }
  save() { try { writeText(FILE, JSON.stringify(this.list, null, 1)); } catch (error) { this.log(`[friends] could not save: ${error.message}`); } }
  st(address) { let s = this.state.get(address); if (!s) { s = { byMint: new Map(), saidAt: [], skipped: 0, sizes: [], last: null }; this.state.set(address, s); } return s; }

  // ---- the owner's list
  view() {
    return { live: this.wsAlive, friends: this.list.map(f => { const s = this.state.get(f.address); return { ...f, last: s?.last || null }; }) };
  }
  saveFriend(input) {
    const name = String(input.name || "").trim().slice(0, 24), address = String(input.address || "").trim();
    if (!name) return { ok: false, error: "Give your friend a name." };
    if (!B58.test(address)) return { ok: false, error: "That is not a Solana wallet address." };
    const band = v => (v === "" || v == null || !Number.isFinite(Number(v)) || Number(v) <= 0 ? null : Math.round(Number(v)));
    const mcapMin = band(input.mcapMin), mcapMax = band(input.mcapMax);
    if (mcapMin != null && mcapMax != null && mcapMin >= mcapMax) return { ok: false, error: "The market-cap floor must be under the ceiling." };
    const dup = this.list.find(f => f.address === address && f.id !== input.id);
    if (dup) return { ok: false, error: `That wallet is already tracked as ${dup.name}.` };
    let f = input.id ? this.list.find(x => x.id === input.id) : null;
    if (!f) {
      if (this.list.length >= MAX_FRIENDS) return { ok: false, error: `${MAX_FRIENDS} friends at most.` };
      f = { id: `f${Date.now().toString(36)}`, addedAt: Date.now(), on: true };
      this.list.push(f);
    }
    const moved = !!f.address && f.address !== address;
    Object.assign(f, { name, address, mcapMin, mcapMax, on: input.on == null ? f.on !== false : !!input.on });
    this.save(); this.resubscribe(moved || f.on === false);
    this.log(`[friends] ${f.name} (${short(address)}) · mcap ${usd(mcapMin)}–${mcapMax ? usd(mcapMax) : "∞"} · ${f.on ? "on" : "off"}`);
    return { ok: true, ...this.view() };
  }
  removeFriend(id) {
    const i = this.list.findIndex(f => f.id === id); if (i < 0) return { ok: false, error: "No such friend." };
    const [f] = this.list.splice(i, 1); this.state.delete(f.address); this.save(); this.resubscribe(true);
    this.log(`[friends] ${f.name} removed`);
    return { ok: true, ...this.view() };
  }

  // ---- the watch
  start() { this.stopped = false; this.connect(); clearInterval(this.pollTimer); this.pollTimer = setInterval(() => this.poll().catch(() => {}), 60000); this.pollTimer.unref?.(); }
  stop() { this.stopped = true; clearInterval(this.pollTimer); try { this.ws?.close(); } catch { /* closing anyway */ } this.ws = null; }
  active() { return this.list.filter(f => f.on !== false); }
  connect() {
    if (this.stopped || this.ws || !this.active().length) return;
    let ws; try { ws = new WS(WS_URL); } catch { this.log("[friends] websocket unavailable: polling every minute"); return; }
    this.ws = ws; this.byReq.clear(); this.bySub.clear();
    ws.onopen = () => { this.fails = 0; for (const f of this.active()) this.subscribe(f.address); };
    ws.onmessage = m => {
      let j; try { j = JSON.parse(m.data); } catch { return; }
      if (j.id != null && j.result != null && this.byReq.has(j.id)) { this.bySub.set(j.result, this.byReq.get(j.id)); this.byReq.delete(j.id); this.wsAlive = true; return; }
      if (j.method !== "logsNotification") return;
      const address = this.bySub.get(j.params?.subscription), v = j.params?.result?.value;
      this.wsAlive = true; this.lastWsAt = Date.now();
      if (address && v?.signature && !v.err) this.read(v.signature, address).catch(() => {});
    };
    ws.onerror = () => {};
    ws.onclose = () => { if (this.ws === ws) this.ws = null; this.wsAlive = false; if (this.stopped) return; this.fails++; setTimeout(() => this.connect(), Math.min(60000, 3000 * 2 ** Math.min(5, this.fails - 1))); };
  }
  subscribe(address) { const id = ++this.reqId; this.byReq.set(id, address); try { this.ws?.send(JSON.stringify({ jsonrpc: "2.0", id, method: "logsSubscribe", params: [{ mentions: [address] }, { commitment: "confirmed" }] })); } catch { /* reconnect resubscribes */ } }
  // a friend added, moved or removed: the socket starts over with the list as it is now
  resubscribe(force = false) {
    if (!this.ws) { this.connect(); return; }
    if (force) { const ws = this.ws; this.ws = null; this.fails = 0; try { ws.close(); } catch { /* reconnects */ } setTimeout(() => this.connect(), 300); return; }
    const subscribed = new Set([...this.byReq.values(), ...this.bySub.values()]);
    for (const f of this.active()) if (!subscribed.has(f.address)) this.subscribe(f.address);
  }
  // the safety net while the socket is down: the newest transactions of each friend, once a minute
  async poll() {
    if (this.wsAlive && Date.now() - this.lastWsAt < 5 * 60000) return;
    for (const f of this.active()) {
      const sigs = await signaturesOf(f.address, { limit: 10, timeout: 5000 }).catch(() => null);
      if (!Array.isArray(sigs)) continue;
      const s = this.st(f.address);
      if (!s.polled) { s.polled = true; for (const x of sigs) this.seen.add(x.signature); continue; }   // the first look only sets the cursor
      for (const x of sigs.reverse()) if (!x.err && !this.seen.has(x.signature)) await this.read(x.signature, f.address).catch(() => {});
    }
  }
  async read(signature, address) {
    if (this.seen.has(signature)) return; this.seen.add(signature);
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-2500));
    let tx = null;
    for (let i = 0; i < 3 && !tx; i++) { tx = await rpc(...txParams(signature), { timeout: 5000 }).catch(() => null); if (!tx) await new Promise(r => setTimeout(r, 700)); }
    if (!tx?.meta || tx.meta.err) return;
    const f = this.list.find(x => x.address === address && x.on !== false); if (!f) return;
    const mints = new Set([...(tx.meta.preTokenBalances || []), ...(tx.meta.postTokenBalances || [])].filter(b => b.owner === address && b.mint !== WSOL).map(b => b.mint));
    for (const mint of mints) {
      const m = tradeOf(tx, address, mint, { signature, blockTime: tx.blockTime });
      if (m?.side === "buy") await this.onBuy(f, mint, m);
      else if (m?.side === "sell") await this.onSell(f, mint, m);
    }
  }

  // ---- what a friend's move says
  async market(mint) {
    const [j, p] = await Promise.all([scanJup(mint, { timeout: 2500 }).catch(() => null), priceNow(mint).catch(() => null)]);
    const rec = this.c.scanner?.get(mint);
    return { mcapUsd: p?.mcapUsd ?? (j?.ok ? j.mcapUsd : null) ?? rec?.market?.mcapUsd ?? null, symbol: rec?.token?.symbol || (j?.ok ? j.symbol : null) || short(mint) };
  }
  inBand(f, mcap) {
    if (mcap == null) return !f.mcapMin;   // a token too new to be priced counts as small
    return (f.mcapMin == null || mcap >= f.mcapMin) && (f.mcapMax == null || mcap <= f.mcapMax);
  }
  room(s) { const now = Date.now(); s.saidAt = s.saidAt.filter(t => now - t < WINDOW); return s.saidAt.length < PER_WINDOW; }
  async onBuy(f, mint, m) {
    const s = this.st(f.address), now = Date.now(), sol = -m.sol;
    const usual = s.sizes.length >= 5 ? median(s.sizes) : null;
    s.sizes.push(sol); if (s.sizes.length > 30) s.sizes.shift();
    for (const [k, x] of s.byMint) if (now - x.lastAt > POSITION_TTL) s.byMint.delete(k);
    let e = s.byMint.get(mint);
    if (e) {   // a buy of a token already bought: it adds up; a doubled position speaks again
      e.sol += sol; e.qty += m.qty; e.buys++; e.lastAt = now;
      if (e.saidAt && e.sol >= e.saidSol * 2 && now - e.saidAt > WINDOW && this.room(s)) { e.saidAt = now; e.saidSol = e.sol; s.saidAt.push(now); this.call(f, mint, e, { adds: true }); }
      return;
    }
    e = { firstAt: now, lastAt: now, sol, qty: m.qty, buys: 1, saidAt: 0, saidSol: 0, soldSaidAt: 0 };
    s.byMint.set(mint, e);
    if (usual && sol < usual * 0.2) { this.log(`[friends] ${f.name}: ${solTxt(sol)} SOL buy under his usual ${solTxt(usual)}: noise`); return; }
    const mk = await this.market(mint);
    e.symbol = mk.symbol; e.mcapUsd = mk.mcapUsd;
    s.last = { kind: "buy", symbol: mk.symbol, mint, sol: Math.round(sol * 1000) / 1000, mcapUsd: mk.mcapUsd, at: now };
    this.c.emit("friends", this.view());
    if (!this.inBand(f, mk.mcapUsd)) { this.log(`[friends] ${f.name} bought $${mk.symbol} at ${usd(mk.mcapUsd)}: outside his band`); return; }
    if (!this.room(s)) { s.skipped++; this.log(`[friends] ${f.name} bought $${mk.symbol}: the 10-minute cap is reached (${s.skipped} held back)`); return; }
    e.saidAt = now; e.saidSol = e.sol; s.saidAt.push(now);
    this.c.scanner?.submit({ mint, feed: "friend" }, { priority: 2 });   // scanned in the background: its card is ready when opened
    this.call(f, mint, e);
  }
  call(f, mint, e, { adds = false } = {}) {
    const s = this.st(f.address), held = s.skipped; s.skipped = 0;
    // friends' confluence: another tracked friend bought the same token in the last 30 minutes
    const others = this.list.filter(o => o.address !== f.address && this.state.get(o.address)?.byMint.get(mint) && Date.now() - this.state.get(o.address).byMint.get(mint).firstAt < 30 * 60000).map(o => o.name);
    const head = adds ? `${f.name} doubled down on $${e.symbol}` : `${f.name} bought $${e.symbol}`;
    const stats = [{ k: adds ? "in" : "buy", v: `${solTxt(e.sol)} SOL`, tone: "g" }, { k: "mcap", v: usd(e.mcapUsd), tone: "y" }];
    if (e.buys > 1) stats.push({ k: "buys", v: String(e.buys), tone: "y" });
    const line = others.length ? `${others.join(" + ")} bought it too` : held ? `+${held} more buy${held > 1 ? "s" : ""} of his held back (spam guard)` : null;
    this.c.emit("say", { kind: "call", tag: "friend:buy", text: `🤝 ${head} · ${stats.map(x => `${x.k} ${x.v}`).join(" · ")}${line ? `. ${line}` : ""}`, card: { head, stats, line, wallets: [{ text: f.name, address: f.address, role: "friend" }] }, mint, symbol: e.symbol, wallet: f.address, shout: adds ? null : { name: f.name, symbol: e.symbol, mcap: e.mcapUsd != null ? usd(e.mcapUsd) : null } });
    this.log(`[friends] call: ${head} (${solTxt(e.sol)} SOL at ${usd(e.mcapUsd)})${others.length ? ` · with ${others.join(", ")}` : ""}`);
  }
  async onSell(f, mint, m) {
    const s = this.st(f.address), e = s.byMint.get(mint), now = Date.now();
    s.last = { kind: "sell", symbol: e?.symbol || short(mint), mint, sol: Math.round(m.sol * 1000) / 1000, at: now };
    this.c.emit("friends", this.view());
    if (!e?.saidAt || now - (e.soldSaidAt || 0) < WINDOW) return;   // only a token Jimo called, once per ten minutes
    const pct = e.qty > 0 ? Math.min(100, Math.round((-m.qty / e.qty) * 100)) : null;
    e.soldSaidAt = now;
    const head = `${f.name} sold $${e.symbol}`;
    const stats = [...(pct != null ? [{ k: "sold", v: `${pct}%`, tone: pct >= 50 ? "r" : "y" }] : []), { k: "got", v: `${solTxt(m.sol)} SOL`, tone: m.sol >= e.sol ? "g" : "r" }];
    this.c.emit("say", { kind: "warn", tag: "friend:sell", text: `🤝 ${head} · ${stats.map(x => `${x.k} ${x.v}`).join(" · ")}`, card: { head, stats, wallets: [{ text: f.name, address: f.address, role: "friend" }] }, mint, symbol: e.symbol, wallet: f.address });
  }
}
