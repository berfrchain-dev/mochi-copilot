// The copilot: brain + world + scanner + feeds + outcomes + wallet, wired to one server.
import { brainKind, createBrain } from "./brain/index.js";
import { programOf } from "./solana/consts.js";
import { CONFIG } from "./config.js";
import { Catalog } from "./feeds/catalog.js";
import { DexScreenerFeed } from "./feeds/dexscreener.js";
import { PumpPortalFeed } from "./feeds/pumpportal.js";
import { Focus } from "./focus.js";
import { MarketPulse } from "./market/pulse.js";
import { Settings } from "./settings.js";
import { Jarvis } from "./jarvis.js";
import { Dossier } from "./scan/dev.js";
import { MetaRadar } from "./scan/metas.js";
import { duel } from "./arena/duel.js";
import { World } from "./life/index.js";
import { Owner } from "./life/owner.js";
import { PATHS, readDiary } from "./life/state.js";
import { isMint, Scanner } from "./scan/pipeline.js";
import { Tape } from "./tape.js";
import { briefTake } from "./voice/reflex.js";
import { resolveMint } from "./scan/resolve.js";
import { Outcomes } from "./trades/outcomes.js";
import { WalletBook } from "./scan/walletbook.js";
import { healBook } from "./scan/ruggers.js";
import { Memory } from "./memory/index.js";
import { backfill } from "./memory/backfill.js";
import { gradeMemory, tradeMemory, voteMemory, lessonMemory, chatMemory, walletMemory } from "./memory/events.js";
import { gmgnStatus } from "./scan/gmgn.js";
import { Scout } from "./scout.js";
import { runSwarm } from "./scan/swarm.js";
import { research } from "./scan/research.js";
import { readEntry } from "./scan/playbook.js";
import { observe } from "./scan/features.js";
import { WalletWatcher } from "./trades/wallet.js";
import { ConductTracker } from "./collection/tracker.js";
import { startServer } from "./server.js";
import { voteAlert, alertTaste } from "./voice/alert-taste.js";
import { firstTime, signature } from "./voice/said.js";
import { explainFeedback } from "./voice/lessons.js";
import { FriendsTracker } from "./trades/friends.js";
import { tokenFeeling, volumeFeeling } from "./voice/feeling.js";

// the kinds of line that are alerts (their 👍 / 👎 tunes the alert, not the verdict)
const ALERT_KINDS = new Set(["alert", "warn", "panic", "rug", "dip", "tape", "hype", "sell"]);
// how long a line about a token stays told: a take or a call until it changes (six hours at most),
// an alert's words half an hour (the next step of a story is new words and speaks at once)
const TAKE_TTL = 6 * 3600000, ALERT_TTL = 30 * 60000;
const LEDGER_KINDS = ALERT_KINDS;
// trade mode: the lines with no token that still speak (Jimo evolving, waking, falling asleep)
const TRADE_KEEP = new Set(["evolved", "woke", "fell_asleep"]);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export class Copilot {
  constructor() {
    this.listeners = [];
    // the governor of what Jimo says: the same line twice within ten minutes is not said
    // again, each kind of line keeps a minimum gap, and the whole voice stays under a dozen
    // lines a minute (alerts, calls, dips and celebrations always pass). A living thing reacts;
    // it does not repeat itself.
    this.said = new Map(); this.saidKind = new Map(); this.saidMinute = { at: 0, n: 0 };
    const GAP = { tape: 10000, comment: 20000, warn: 5000, hype: 30000, chat: 0, regime: 0, hungry: 180000, thirsty: 180000, bored: 180000, stroke: 10000, meal: 0, loss: 0, praise: 5000, scold: 5000 };
    const ALWAYS = new Set(["alert", "panic", "call", "dip", "celebrate", "rug", "evolved", "duelWon", "duelLost", "born", "woke", "fell_asleep"]);
    this.emit = (type, data) => {
      // what was already told about a token stays told (said-ledger.json): the same take, the
      // same call, the same alert is not said again when the page is reopened, the focus
      // flickers or Jimo restarts. The card still gets the update, the bubble stays shut.
      const mint = data?.mint;
      // a tracked friend's buy or sell outranks everything: no trade-mode filter, no ledger, no
      // governor (core/trades/friends.js keeps its own anti-spam)
      const friend = type === "say" && String(data?.tag || "").startsWith("friend:");
      // trade mode: Jimo watches the open page's token only. No calls, nothing about another
      // token, no life chatter; the open token's alerts, take and notes still speak.
      if (this.settings?.get("tradeMode") && !friend) {
        const open = this.focus?.mint || null;
        if (type === "call") return;
        if ((type === "say" || type === "warning") && (!mint ? !TRADE_KEEP.has(data?.kind) : mint !== open)) return;
        if (type === "comment" && mint !== open) data = { ...data, quiet: true };
      }
      if (mint && type === "comment" && (!data.update || data.turned)) {
        const r = this.scanner?.get(mint), call = r?.entry?.call || r?.verdict?.action || "-";
        if (!firstTime(`take:${mint}:${data.vibe}:${call}`, TAKE_TTL)) data = { ...data, quiet: true };
      }
      if (mint && type === "call" && !firstTime(`call:${mint}:${data.verdict}`, TAKE_TTL)) data = { ...data, quiet: true };
      if (mint && type === "say" && data?.text && LEDGER_KINDS.has(data.kind) && !friend) {
        const key = data.kind === "panic" || data.level != null ? `panic:${mint}:${data.level}` : `say:${mint}:${data.kind}:${signature(data.text)}`;
        if (!firstTime(key, ALERT_TTL)) return;
      }
      if (type === "say" && data?.text) {
        const now = Date.now(), kind = data.kind || "chat", key = `${kind}|${String(data.text).slice(0, 160)}`;
        for (const [k, at] of this.said) if (now - at > 600000) this.said.delete(k);
        if (this.said.has(key)) return;   // said already, this last ten minutes
        if (!ALWAYS.has(kind) && !friend) {
          if (now - (this.saidKind.get(kind) || 0) < (GAP[kind] ?? 3000)) return;
          if (now - this.saidMinute.at > 60000) this.saidMinute = { at: now, n: 0 };
          if (++this.saidMinute.n > 12) return;
        }
        this.said.set(key, now); this.saidKind.set(kind, now);
      }
      for (const l of this.listeners) { try { l(type, data); } catch (error) { log(`[bus] listener failed on ${type}: ${error.message}`); } }
    };
    this.screen = { page: null, site: null, token: null, hover: null, lastSeen: 0, pulse: 0 };   // what the extension reports
    this.aliases = new Map();   // pair / curve address -> mint
  }
  async start() {
    this.settings = new Settings();
    this.owner = new Owner();
    this.pulse = new MarketPulse({ emit: this.emit, log });
    // "present": Axiom / GMGN in front (desktop eyes) or the extension reporting from the tab
    this.world = new World({ emit: this.emit, log, pulse: this.pulse, present: () => { const s = this.eyes?.foreground?.site?.(); return s === "axiom" || s === "gmgn" || Date.now() - this.screen.lastSeen < 15000; } });
    this.brain = await createBrain(log);
    log(`[owner] ${this.owner.name} · Jimo ID ${this.owner.id}`);
    this.world.attach(this.brain);
    this.world.inMode = tier => this.settings.inMode(tier);
    this.radar = new MetaRadar();
    this.catalog = new Catalog();
    this.jarvis = new Jarvis(this, log);
    // the long-term memory (core/memory, optional engine pack): started after Jimo is alive, never in the way of the boot
    this.memory = new Memory({ settings: this.settings, log, localUp: () => this.jarvis.voice.localUp() });
    this.focus = new Focus(this, log);
    this.tape = new Tape(this, log);
    this.dossier = new Dossier();
    this.book = new WalletBook({ discovery: () => this.settings.get("walletDiscovery"), log, onChange: c => this.emit("discovery", c.feed) });   // the card's Wallet Discovery feed, live (owner sockets only)
    // the preset file for the owner's own grades: created once from the book, then his to edit
    try { const r = this.book.exportPreset(); if (r.created) log(`[book] wallet-preset.csv created with ${r.rows} wallets for you to grade: ${r.path}`); else if (this.book.presetRows) log(`[book] preset: ${this.book.presetRows} wallets graded by you`); } catch (e) { log("[book] preset:", e.message); }
    this.startBookTimer = () => { clearInterval(this.bookTimer); this.bookTimer = setInterval(() => { try { if (this.book.loadPreset()) { log(`[book] preset reloaded: ${this.book.presetRows} wallets`); this.emit("book", this.bookView()); } this.book.writeJudgment(); } catch (error) { log(`[book] ${error.message}`); } }, 60000); };
    this.startBookTimer();
    try { healBook(this.book, log); } catch (e) { log("[ruggers] heal:", e.message); }   // wrong rugger tags from an impossible rug go
    this.scanner = new Scanner({ brain: this.brain, life: this.world, emit: this.emit, log, radar: this.radar, catalog: this.catalog, dossier: this.dossier, book: this.book, settings: this.settings });
    this.scout = new Scout(this, log);
    this.friends = new FriendsTracker({ copilot: this, log });   // the owner's friends: a call when one buys
    this.outcomes = new Outcomes({ asleep: () => this.hibernating, brain: this.brain, life: this.world, scanner: this.scanner, emit: this.emit, log, jevOf: mint => this.jarvis?.jev?.cache?.get(mint)?.value || null });
    this.outcomes.resume();   // the report cards a restart interrupted
    this.listeners.push((type, data) => { if (type === "scanned") { const r = this.scanner.get(data.mint); if (r) { this.outcomes.track(r); this.comment(r).catch(e => log(`[take] failed for ${r.token.symbol}: ${e.message}`)); this.scout.judge(r); this.confluence(r); } } });

    this.pump = new PumpPortalFeed({ onToken: t => this.onFeedToken(t), onMigration: m => this.emit("migration", m), log });
    this.dex = new DexScreenerFeed({ onToken: t => this.onFeedToken(t), log });
    this.wallets = new Map();   // address -> WalletWatcher, one per wallet on the profile
    this.conduct = new ConductTracker({ log });   // the owner's conduct: reputation and the Jimo's karma

    this.server = startServer({ copilot: this, log });
    // the full state is heavy to build (book, pulse, advisor); the 1 s life tick sends it
    // only when something the pet shows changed, else every 5 s; everything else goes as is
    this.lastStateAt = 0; this.lastLifeKey = "";
    this.listeners.push((type, data) => {
      if (type !== "life") return this.server.broadcast(type, data);
      if (!this.server.clients()) return;
      const key = `${data?.powered}|${data?.needs?.asleep}|${data?.mood}|${data?.evolution?.xp}`;
      const now = Date.now();
      if (key === this.lastLifeKey && now - this.lastStateAt < (this.hibernating ? 30000 : 5000)) return;   // asleep: the state twice a minute
      this.lastLifeKey = key; this.lastStateAt = now;
      this.server.broadcast("life", this.state());
    });
    // what the long memory keeps: each token at its 10-minute grade (with what Jimo said and why),
    // completed by its whole path at 60 min, and the owner's closed trades
    this.listeners.push((type, data) => {
      const mem = this.memory; if (!mem?.enabled() || !data?.mint) return;
      try {
        if (type === "lesson") {
          const r = this.scanner.get(data.mint); if (!r) return;
          const horizons = Object.fromEntries(Object.entries(r.outcome || {}).filter(([k, o]) => /^m\d+$/.test(k) && o).map(([k, o]) => [`h${k.slice(1)}`, { pnl: o.pnlPct, rugged: o.rugged }]));
          mem.rememberGrade(data.mint, gradeMemory(r, { pnlPct: data.pnlPct, rugged: data.rugged, right: data.right, horizons, at: r.gradedAt ? r.gradedAt - 10 * 60000 : null }));
        } else if (type === "graded") mem.completeGrade(data.mint, data.horizons);
        else if (type === "trade" && data.side === "sell" && data.pnlPct != null) {
          const r = this.scanner.get(data.mint), jimo = r?.verdict?.action || null;
          mem.remember(tradeMemory({ at: Date.now(), mint: data.mint, symbol: data.symbol, pnlPct: data.pnlPct, heldMs: data.heldMs ?? null, jimo, followed: jimo ? jimo === "ape" || jimo === "ape_small" : null }, r));
        }
      } catch (error) { log(`[memory] ${type}: ${error.message}`); }
    });
    // falling asleep by itself (fatigue) or waking by itself hibernates / revives the same way
    this.listeners.push((type, data) => { if (type === "say" && (data?.kind === "fell_asleep" || data?.kind === "woke")) this.syncHibernation(); });
    // a verdict on the token under your mouse goes out as a focus update too
    this.listeners.push((type, data) => { if ((type === "verdict" || type === "scanned") && data.mint === this.screen.hover) this.server.broadcast("focus", data); });
    this.world.start();
    this.pulse.start();
    // Jupiter's list of the newest launches, every launchpad, every 8 s: the catalog knows a
    // New Pairs card before your mouse reaches it (names only, nothing is scanned)
    this.recentSeen = new Set();
    this.recentTimer = setInterval(() => this.pollRecent().catch(() => {}), 8000);
    this.scout.start();
    this.friends.start();
    const refreshVoice = () => this.jarvis.status().then(s => { this.voiceStatus = s; }).catch(() => {});
    refreshVoice(); this.voiceTimer = setInterval(refreshVoice, 30000); this.refreshVoice = refreshVoice;
    this.pollRecent().catch(() => {});
    // the market's mood is a remark, not news: said awake only, when it differs from the last one
    // said, and once per 45 minutes unless it jumped two steps or reached an end (dead, euphoric)
    let saidRegime = null, saidRegimeAt = 0;
    this.listeners.push((type, data) => {
      if (type !== "regime" || this.hibernating || this.world.needs?.asleep) return;
      const key = data.regime.key, order = ["dead", "cold", "ok", "hot", "euphoric"];
      if (key === saidRegime) return;
      const jump = saidRegime ? Math.abs(order.indexOf(key) - order.indexOf(saidRegime)) : 1;
      if (Date.now() - saidRegimeAt < 45 * 60000 && jump < 2 && key !== "dead" && key !== "euphoric") return;
      saidRegime = key; saidRegimeAt = Date.now();
      this.world.say("regime", { text: data.regime.say, regime: key });
    });
    if (this.world.powered) this.powerFeeds(true);
    this.syncWallets();
    this.saveTimer = setInterval(() => this.brain.save?.().catch(() => {}), 5 * 60000);
    log(`[jimo] alive. brain=${this.brain.kind} rpc=${CONFIG.rpc.replace(/api[-_]key=.*/, "api-key=…")} wallets=${this.wallets.size || "none (add one on the Profile tab, or use In/Out)"}`);
    if (!CONFIG.feeds.pumpportal && !CONFIG.feeds.dexscreener) log("[jimo] screen-only: pairs come from the extension while the Pulse / new pairs page is open");
    this.startMemory();
  }
  // the memory server in the background; its first start writes the past in once
  startMemory() {
    if (!this.memory?.enabled() || process.env.JIMO_TEST) return;
    this.memory.start().then(ok => ok && this.memory.backfillOnce(backfill)).catch(error => log(`[memory] ${error.message}`));
  }
  async restartMemory() { await this.memory?.stop().catch(() => {}); this.startMemory(); }
  // The launch feeds run as a catalog: every launch's name and ticker is indexed (for the
  // screen reader and the narrative radar) but nothing is scanned unless a feed is switched on.
  powerFeeds(on) {
    if (on) { this.pump.start(); this.dex.start(); }
    else { this.pump.stop(); this.dex.stop(); }
  }
  // Hibernation: asleep or switched off, Jimo stops everything that scans, reads the screen or
  // spends a token: feeds, scanner, eyes, scout, focus, research, takes, hardscans, chat. What
  // stays is free and quiet: the sleeping animation, the presence rule (so it still hides off
  // Axiom / GMGN), the trench pulse, the grades of verdicts already pending, and the needs clock.
  get hibernating() { return !this.world.powered || !!this.world.needs.asleep; }
  syncHibernation() {
    const on = this.hibernating;
    if (on === this._hibernating) return;
    this._hibernating = on;
    if (on) {
      this.powerFeeds(false);
      this.scanner.paused = true;
      this.focus.clear(); this.tape?.stop();
      for (const w of this.wallets.values()) w.stop();
      this.screen.hover = null; this.screen.token = null;
      // total hibernation: everything that reads, polls, listens or thinks stops; what stays is the
      // needs clock, the sleeping sprite and a slow look at the window in front (to hide off-site)
      this.pulse.stop(); this.scout.stop?.(); this.friends?.stop();
      clearInterval(this.recentTimer); clearInterval(this.voiceTimer); clearInterval(this.bookTimer);
      this.eyes?.hibernate?.();
      Promise.resolve(this.brain.rest?.()).catch(e => log(`[jimo] brain rest failed: ${e.message || e}`));
      log(`[jimo] hibernating (${this.world.powered ? "asleep" : "switched off"}): scans, feeds, eyes, OCR, tape, friends, scout, pulse, brain host and AI off`);
    } else {
      this.scanner.paused = false; this.scanner.pump();
      for (const w of this.wallets.values()) w.start();
      this.pulse.start(); this.scout.start(); this.friends?.start();
      this.recentTimer = setInterval(() => this.pollRecent().catch(() => {}), 8000);
      this.voiceTimer = setInterval(this.refreshVoice, 30000); this.refreshVoice?.();
      this.startBookTimer?.();
      this.eyes?.wake?.(); this.brain.wake?.();
      if (this.world.powered) this.powerFeeds(true);
      log("[jimo] awake: scans back on");
    }
    this.emit("life", this.state());
  }
  async pollRecent() {
    if (this.hibernating) return;
    const now = Date.now();
    if (this.eyes?.foreground?.site?.() || this.screen.watching) this.lastOnSiteAt = now;
    if (now - (this.lastOnSiteAt || 0) > 300000 && now - (this.lastRecentAt || 0) < 60000) return;   // away from the trenches for 5 min: once a minute is plenty
    this.lastRecentAt = now;
    const { dexscreener, jupToken } = await import("./scan/market.js");
    const list = await dexscreener.getJson("https://lite-api.jup.ag/tokens/v2/recent", 4000);
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const t = jupToken(raw); if (!t?.mint || this.recentSeen.has(t.mint)) continue;
      this.recentSeen.add(t.mint); if (this.recentSeen.size > 5000) this.recentSeen = new Set([...this.recentSeen].slice(-2500));
      this.catalog.add({ mint: t.mint, name: t.name, symbol: t.symbol, platform: /pump/.test(t.launchpad || "") ? "pumpfun" : /bonk/.test(t.launchpad || "") ? "bonk" : "other", creator: t.dev });
      this.radar.sawLaunch({ name: t.name, symbol: t.symbol }, "jupiter"); this.pulse.sawLaunch();
    }
  }
  onFeedToken(token) {
    this.catalog.add(token);
    if (token.source !== "dexscreener") this.pulse.sawLaunch();
    this.radar.sawLaunch(token, token.source || "catalog");
    if (token.source === "dexscreener") this.radar.sawBoost(token);
    const scanFeed = token.source === "dexscreener" ? CONFIG.feeds.dexscreener : CONFIG.feeds.pumpportal;
    if (!scanFeed || !this.world.powered || this.world.needs.asleep) return;
    this.scanner.submit(token, { priority: 0 });
  }
  // what the extension read off your screen. Pairs are analysed only while the page on screen
  // is the Pulse / new pairs list; a token page you open is analysed too (it is on screen).
  ingest(body) {
    const now = Date.now();
    const watching = !!body.pulse;
    if (body.page) { this.screen = { ...this.screen, page: body.page, site: body.site || null, lastSeen: now, watching }; }
    const feed = body.site === "gmgn" || body.site === "padre" ? body.site : "axiom";
    const accepted = [];
    // rows the page lists are scanned only with JIMO_PASSIVE_SCAN=true; the default is the card under your mouse
    if (watching && this.world.powered && CONFIG.passiveScan) {
      for (const t of body.tokens || []) {
        if (!isMint(t.mint)) continue;
        accepted.push(t.mint);
        this.submitScreen(t.mint, { name: t.name, symbol: t.symbol, feed, platform: t.platform }, 2);
      }
    }
    if (accepted.length) { this.screen.pulse = now; this.world.sip(); }
    if (body.event) this.onScreenEvent({ ...body.event, feed });
    // what the page asked about: by any id it knows (mint or pair), answered by mint
    const verdicts = {};
    for (const id of [...accepted, ...(body.want || []), ...(body.event?.ids || [])]) {
      const mint = this.aliases.get(id) || id;
      const r = this.scanner.get(mint);
      if (r?.verdict) verdicts[id] = this.brief(r);
    }
    return { ok: true, accepted: accepted.length, verdicts, powered: this.world.powered };
  }
  brief(r) { return { mint: r.token.mint, label: r.verdict.label, action: r.verdict.action, confidence: r.verdict.confidence, stage: r.stage, done: !!r.done, reasons: r.verdict.reasons.slice(0, 4), name: r.token.name, symbol: r.token.symbol, comment: r.comment || null }; }
  // an id from the screen (mint, pair or curve) becomes a scan of the mint
  async submitScreen(id, extra, priority, { assumeMint = false } = {}) {
    if (this.aliases.has(id)) return this.scanner.submit({ mint: this.aliases.get(id), ...extra }, { priority });
    const t0 = Date.now();
    const resolved = await resolveMint(id, { assumeMint });
    if (Date.now() - t0 > 3000) log(`[screen] ${id.slice(0, 8)}… resolved ${resolved ? `as ${resolved.how}` : "to nothing"} in ${Date.now() - t0} ms`);
    if (!resolved) return null;
    this.aliases.set(id, resolved.mint); if (resolved.pair) this.aliases.set(resolved.pair, resolved.mint);
    if (this.aliases.size > 10000) this.aliases.delete(this.aliases.keys().next().value);
    return this.scanner.submit({ mint: resolved.mint, pair: resolved.pair, ...extra }, { priority });
  }
  // the mouse over a row, a click on Buy / Sell, a token page opened: seen by the extension
  async onScreenEvent(event) {
    try { return await this.handleScreenEvent(event); } catch (e) { log(`[screen] ${event.type} failed: ${String(e.message || e).slice(0, 160)}`); }
  }
  async handleScreenEvent(event) {
    if (this.hibernating) return null;   // asleep or off: the screen is not read
    this.emit("screen", event);
    if (event.type === "hover" && this.settings.get("tradeMode")) return;   // trade mode: only the open page counts
    if (event.type === "hover" && this.world.powered) {
      // with a token page open, the cursor's wanderings do not change the subject
      if (this.focus.mint && event.source !== "clipboard" && !(event.ids || []).some(id => (this.aliases.get(id) || id) === this.focus.mint)) return;
      // the row under your mouse: top priority, and the overlay follows it
      const ids = (event.ids || []).filter(isMint);
      for (const id of ids) {
        const record = await this.submitScreen(id, { name: event.name, symbol: event.symbol, feed: event.feed }, 4, { assumeMint: event.source === "ocr" || event.source === "clipboard" });
        if (record) {
          if (this.scanner.queue.includes(record)) { record.priority = 4; this.scanner.queue.sort((a, b) => b.priority - a.priority || b.at - a.at); }
          this.screen.hover = record.token.mint; this.screen.hoverAt = Date.now();
          // the mouse staying on a card for 3 s is a read: Jev sharpens that take (a credit)
          clearTimeout(this.dwellTimer);
          this.dwellTimer = setTimeout(() => { if (this.screen.hover === record.token.mint && this.settings.get("jevOnHover")) { record.jevWanted = true; if (record.comment) this.jarvis.sharpen(this.scanner.card(record), take => { const turned = record.comment && record.comment.vibe !== take.vibe; record.comment = take; this.emit("comment", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, ...take, update: true, turned }); if (turned) this.emit("say", { kind: "comment", vibe: take.vibe, text: take.text }); }).catch(e => log(`[jev] sharpen failed: ${e.message}`)); } }, 3000);
          this.emit("focus", { ...this.scanner.card(record), ids });
          this.warn(record, false);
          break;
        }
      }
      return;
    }
    const mint = event.mint && (this.aliases.get(event.mint) || event.mint);
    if (event.type === "token_page" && isMint(mint)) {
      // the page of one token: lock on it, scan it first, follow it while the page stays open
      const record = await this.submitScreen(mint, { feed: event.feed, symbol: event.ticker }, 4, { assumeMint: event.source === "title" });
      if (record) {
        if (this.scanner.queue.includes(record)) { record.priority = 4; this.scanner.queue.sort((a, b) => b.priority - a.priority || b.at - a.at); }
        this.screen.token = record.token.mint; this.screen.hover = record.token.mint;
        this.emit("focus", { ...this.scanner.card(record), ids: [mint] });
        this.focus.set(record.token.mint, { site: event.site, ticker: event.ticker || record.token.symbol });
        if (record.done && record.comment?.source && !/\//.test(record.comment.source)) this.comment(record, { again: true });
      }
      return record || null;
    }
    if (event.type === "page_left") this.focus.clear();
    if (event.type === "click_buy" && isMint(mint)) { this.warn(this.scanner.get(mint), true); this.manualTrade({ side: "buy", mint, source: "screen" }); }
    if (event.type === "click_sell" && isMint(mint)) this.manualTrade({ side: "sell", mint, source: "screen" });
  }
  // Jimo's take on a token you are looking at (hover, token page, pasted CA): once per token
  // again: the page of an already-taken token was opened, the take is asked once more (a model
  // may rewrite it with the picture and the lore)
  async comment(record, { again = false } = {}) {
    if (this.hibernating) return;
    if (!this.settings.get("takes") || record.priority < 3 || (record.comment !== undefined && !again)) return;
    // the same page within ten minutes, the same call: the same take, said again (consistency, and no new model call)
    if (again && record.comment?.text && record.comment.at && Date.now() - record.comment.at < 600000 && record.comment.call === record.entry?.call) {
      this.emit("comment", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, ...record.comment, repeated: true });
      this.emit("say", { kind: "comment", vibe: record.comment.vibe, text: briefTake(record.comment.text), mint: record.token.mint });
      return;
    }
    record.comment = null;
    // the numbers that move fastest are read again right before Jimo speaks
    const { scanJup } = await import("./scan/market.js");
    const { countHolders } = await import("./scan/chain.js");
    const program = programOf(record);
    Promise.all([scanJup(record.token.mint, { timeout: 2000 }).catch(() => null), countHolders(record.token.mint, program, { timeout: 3500 }).catch(() => null)]).then(([fresh, live]) => {
      if (fresh?.ok) { record.jup = fresh; if (!record.jupStale && record.market) record.market.holders = fresh.holders ?? record.market.holders; }
      if (live) { record.liveHolders = live; if (record.market) record.market.holders = live.holders; }
    }).catch(() => {});
    const focused = this.focus?.mint === record.token.mint;
    const jev = focused || (record.token.feeds || []).includes("direct") || !!record.jevWanted;
    const out = await this.jarvis.commentOn(this.scanner.card(record), { focused, jev, onUpdate: take => { const turned = record.comment && record.comment.vibe !== take.vibe; record.comment = take; this.emit("comment", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, ...take, update: true, turned }); if (turned) this.emit("say", { kind: "comment", vibe: take.vibe, text: take.text }); } });
    if (!out) { if (!this.jarvis.comments?.has(record.token.mint)) delete record.comment; return; }   // transient: may be asked again
    record.comment = { ...out, at: Date.now(), call: record.entry?.call || null };
    this.emit("comment", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, ...out });
    // the bubble gets the call and the line that decides; the card carries the whole take
    this.emit("say", { kind: "comment", vibe: out.vibe, text: briefTake(out.text), mint: record.token.mint });
    if (out.vibe === "laugh") this.world.played("play");
  }
  // your own losing patterns, spoken when the token in front of you fits one
  warn(record, force) {
    if (!record || record.stage < 1 || !this.settings.get("warnings")) return;
    const w = this.world.advisor.warn(record, { force });
    // one warning per token and pattern (said-ledger), and one voice for it: the warning event
    // carries the token, so the life line that used to double it is gone
    if (w && firstTime(`advisor:${w.mint}:${w.pattern.k}=${w.pattern.v}`, TAKE_TTL)) this.emit("warning", { ...w, tag: "advisor", symbol: record.token.symbol, name: record.token.name });
  }
  // one watcher per wallet on the profile; added and removed from the Perfil tab
  syncWallets() {
    const wanted = new Set(this.owner.wallets.map(w => w.address));
    this.conduct.link([...wanted]);
    for (const [address, watcher] of this.wallets) if (!wanted.has(address)) { watcher.stop(); this.wallets.delete(address); }
    for (const address of wanted) if (!this.wallets.has(address)) {
      const watcher = new WalletWatcher({ address, onTrade: t => this.onTrade({ ...t, wallet: address }), onTx: (tx, sig) => this.conduct.observe(tx, sig), log });
      watcher.start(); this.wallets.set(address, watcher);
      this.conduct.backfill(address).catch(e => log(`[conduct] ${e.message}`));
    }
  }
  // a trade seen in a wallet; one caught in a dirty pattern (wash, churn, an own launch) earns no XP
  onTrade(trade) {
    const flagged = this.conduct.flagFor(trade.signature);
    if (flagged) trade = { ...trade, flagged };
    const record = this.scanner.get(trade.mint);
    if (trade.side === "buy") { this.enter(trade.mint, record); this.emit("trade", { ...trade, symbol: record?.token?.symbol, name: record?.token?.name }); this.world.played("stroke"); return; }
    this.world.onTrade({ ...trade, entryObs: this.entries?.get(trade.mint)?.obs || null }, record);
    if (trade.closed) this.entries?.delete(trade.mint);
  }
  // the reading at the moment of a buy: the owner's exit is taught on what they saw when they went in
  enter(mint, record) {
    if (!record || record.stage < 1) return;
    this.entries ||= new Map();
    if (!this.entries.has(mint)) this.entries.set(mint, { obs: observe(record, this.world.senses()), at: Date.now() });
    if (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value);
  }
  // In / Out buttons and screen clicks: price-based PnL when the wallet is not watched
  async manualTrade({ side, mint, source = "manual" }) {
    const record = this.scanner.get(mint) || this.scanner.submit({ mint, feed: "direct" }, { priority: 3 });
    this.manual ||= new Map();
    const { priceNow } = await import("./scan/market.js");
    const now = await priceNow(mint);
    if (side === "buy") {
      this.manual.set(mint, { priceUsd: now.priceUsd, at: Date.now() });
      this.enter(mint, record);
      this.emit("trade", { side: "buy", mint, source, priceUsd: now.priceUsd, symbol: record?.token?.symbol, name: record?.token?.name });
      this.world.played("stroke");
      return { ok: true, priceUsd: now.priceUsd };
    }
    const entry = this.manual.get(mint);
    if (!entry || !entry.priceUsd || !now.priceUsd) return { ok: false, error: "no entry price known" };
    this.manual.delete(mint);
    const pnlPct = (now.priceUsd / entry.priceUsd - 1) * 100;
    const result = this.world.onTrade({ side: "sell", mint, pnlPct, source, heldMs: Date.now() - entry.at, closed: true, entryObs: this.entries?.get(mint)?.obs || null }, record);
    this.entries?.delete(mint);
    return { ok: true, pnlPct, ...result };
  }
  analyze(mint, extra = {}) {
    if (!isMint(mint)) return null;
    this.world.played("play");
    const r = this.scanner.submit({ mint, name: extra.name, symbol: extra.symbol, feed: "direct" }, { priority: 3 });
    return r ? this.scanner.card(r) : null;
  }
  async command(m) {
    switch (m.type) {
      case "power": this.world.setPower(!!m.on); this.syncHibernation(); return { ok: true, powered: this.world.powered, hibernating: this.hibernating };
      case "analyze": return { ok: true, card: this.analyze(m.mint) };
      case "feedback": {
        // a vote on an alert teaches which kinds of alert are worth the owner's attention; a vote on
        // a call or a take teaches the verdict itself (the brain's lesson)
        const good = !!m.good, kind = String(m.kind || ""), r = m.mint ? this.scanner.get(m.mint) : null;
        this.memory?.remember(voteMemory({ good, kind, tag: m.tag || null, mint: m.mint || null, symbol: r?.token?.symbol || null, text: m.text || "" }));
        if (ALERT_KINDS.has(kind)) {
          const tag = String(m.tag || `kind:${kind}`).slice(0, 80), taste = voteAlert(tag, good);
          this.world.played("feedback");
          log(`[feedback] ${good ? "👍" : "👎"} ${tag} on ${r?.token?.symbol || String(m.mint || "?").slice(0, 6)}: ${taste.n} votes, ${taste.badShare == null ? "-" : Math.round(taste.badShare * 100) + "% 👎"}${taste.quiet ? ", now quieter" : ""}`);
          return { ok: true, taste };
        }
        if (!r) return { ok: false };
        // a life line (a green close, a meal, a level up) is not a verdict: a 👎 on "GREEN CLOSE"
        // means the close was not real, not that the call on the token was wrong; the brain
        // learns only from votes on what it decided
        if (/^(celebrate|meal|loss|praise|scold|stroke|evolved|regime|snack|fed_\w+|born|woke|fell_asleep|hungry|thirsty|bored|learned|duelWon|duelLost)$/.test(kind)) { this.world.played("feedback"); log(`[feedback] ${good ? "👍" : "👎"} ${kind} on ${r.token?.symbol || "?"}: a life line, not a verdict (no brain vote)`); return { ok: true, brain: false }; }
        this.world.feedback(r, good);
        log(`[feedback] ${good ? "👍" : "👎"} ${kind || "verdict"} on ${r.token?.symbol || String(m.mint).slice(0, 6)}`);
        return { ok: true };
      }
      case "alert_taste": return { ok: true, taste: alertTaste() };
      // the owner explains a 👍 / 👎: the trainer model turns it into a typed lesson Jimo keeps and
      // applies (core/voice/lessons.js); the vote itself already came as "feedback"
      case "explain": {
        const res = await explainFeedback(this, m, { log });
        if (res?.ok) this.memory?.remember(lessonMemory({ at: Date.now(), kind: m.kind, good: !!m.good, mint: m.mint || null, symbol: m.mint ? this.scanner.get(m.mint)?.token?.symbol : null, line: m.card?.head || m.card?.text || "", note: m.note, lesson: res.lesson, category: res.category, scope: res.scope, direction: res.direction }));
        return res;
      }
      // TRACK FRIENDS: the list, a friend added or changed, a friend removed
      // the icons around Jimo: his feeling on the open token, and on Solana's volume today
      case "feeling": return tokenFeeling(this, m.mint);
      case "volume_feeling": return volumeFeeling(this);
      case "friends": return { ok: true, ...this.friends.view() };
      case "friend_save": { const r = this.friends.saveFriend({ ...m, id: m.friendId }); if (r.ok) this.emit("friends", this.friends.view()); return r; }
      case "friend_remove": { const r = this.friends.removeFriend(String(m.friendId || "")); if (r.ok) this.emit("friends", this.friends.view()); return r; }
      case "stroke": this.world.stroke(); return { ok: true };
      case "debug_emit": if (!process.env.JIMO_DEBUG_EVENTS) return { ok: false, error: "debug events are off" }; this.emit(String(m.event || ""), m.data || {}); return { ok: true };
      case "sleep": await this.world.sleepNow(); this.syncHibernation(); return { ok: true, hibernating: true };
      case "wake": this.world.wakeNow(); this.syncHibernation(); return { ok: true, hibernating: this.hibernating };
      case "trade": return this.manualTrade({ side: m.side, mint: m.mint });
      case "state": return { ok: true, state: this.state() };
      case "recent": return { ok: true, recent: this.scanner.recent(m.limit || 40) };
      case "diary": return { ok: true, diary: this.diary(m.limit || 30) };
      case "profile": if (m.name) this.owner.setName(m.name); return { ok: true, profile: this.profile() };
      case "wallet_add": { const r = this.owner.addWallet(m.address, m.label); if (r.ok) { this.syncWallets(); this.world.say("stroke"); } return { ...r, profile: this.profile() }; }
      case "wallet_remove": { const r = this.owner.removeWallet(m.address); this.syncWallets(); return { ...r, profile: this.profile() }; }
      // the wallet book: labelled wallets (KOLs, smart money, farmers), lists, one wallet's file
      case "hardscan": if (this.hibernating) return { ok: false, error: "zzz… hibernating. Wake me first." }; return this.hardscan(m.mint);
      case "book": return { ok: true, book: this.bookView() };
      case "discovery": return { ok: true, feed: this.book.feedView() };   // the owner's: not in READ_ONLY (core/server.js), so it needs the session
      case "book_label": { const r = this.book.label(String(m.address || "").trim(), { name: m.name || null, tags: String(m.tags || "").split(/[,;\s]+/).filter(Boolean), note: m.note || null, twitter: m.twitter ? String(m.twitter).replace(/^@/, "") : null }); if (r.ok) { this.world.say("stroke"); this.memory?.remember(walletMemory({ address: String(m.address || "").trim(), name: r.wallet?.name, tags: r.wallet?.tags, note: r.wallet?.note, source: "owner" })); } return { ...r, book: this.bookView() }; }
      case "book_unlabel": { this.book.unlabel(m.address); return { ok: true, book: this.bookView() }; }
      case "book_import": { const r = this.book.import(typeof m.text === "string" ? m.text : JSON.stringify(m.text)); if (r.imported) this.world.say("stroke"); return { ...r, book: this.bookView() }; }
      case "book_who": return { ok: true, who: this.book.who(String(m.address || "").trim()), judged: this.book.judgmentOf(String(m.address || "").trim()) };
      case "preset_export": { const r = this.book.exportPreset({ force: !!m.force }); return { ...r, book: this.bookView() }; }
      case "preset_reload": { const changed = this.book.loadPreset(); return { ok: true, changed, rows: this.book.presetRows, book: this.bookView() }; }
      case "judgment": { this.book.writeJudgment(); return { ok: true, wallets: this.book.judgmentView(Number(m.limit) || 20), file: this.book.stats().presetFile.replace(/wallet-preset\.csv$/, "wallet-judgment.json") }; }
      case "tape": return { ok: true, tape: this.tape?.snapshot() || null };
      case "advice": return { ok: true, insights: this.world.advisor.insights(m.limit || 6), summary: this.world.advisor.summary(), patterns: this.world.advisor.patterns().slice(0, 12) };
      case "export": return { ok: true, data: await this.export(!!m.secret) };
      case "metas": return { ok: true, metas: this.radar.report(m.limit || 8) };
      case "volume": return { ok: true, volume: await this.pulse.series(m.range || "1d"), pulse: this.pulse.snapshot() };
      case "ask": {
        const text = String(m.text || "").slice(0, 2000);
        if (this.hibernating) { const reply = this.world.powered ? "zzz… asleep. Hit 😴 to wake me." : "Switched off. Flip the switch and I'm back."; this.emit("say", { kind: "chat", text: reply }); return { ok: true, text: reply }; }
        this.world.played("play");
        // "good call" / "bad take" about the token in front: a lesson, straight to the brain
        const fb = text.match(/^\s*(good|nice|great|right|correct|based|solid|bad|wrong|terrible|awful|trash|miss|missed)\b.{0,12}\b(call|take|one|read|verdict)\b/i);
        const target = this.focus?.mint || this.screen.hover || this.screen.token;
        if (fb && target && this.scanner.get(target)) {
          const good = /^(good|nice|great|right|correct|based|solid)$/i.test(fb[1]);
          const r = this.scanner.get(target); this.world.feedback(r, good);
          const reply = `${good ? "👍" : "👎"} noted on $${r.token.symbol}: ${good ? "that read is now a lesson" : "the opposite is now the lesson"}.`;
          this.emit("say", { kind: "chat", text: reply, mint: target }); return { ok: true, text: reply };
        }
        const r = await this.jarvis.ask(text);
        if (r.ok) { this.emit("say", { kind: "chat", text: r.text }); this.memory?.remember(chatMemory({ question: text, answer: r.text, mint: target || null, symbol: target ? this.scanner.get(target)?.token?.symbol : null })); }
        return r;
      }
      case "briefing": { const r = await this.jarvis.briefing(); if (r.ok) this.emit("say", { kind: "chat", text: r.text }); return r; }
      case "eyes": return { ok: true, eyes: this.eyes ? this.eyes.set(m.what, m.on) : null };
      case "settings": return { ok: true, settings: this.settings.all() };
      case "settings_set": { const r = this.settings.set(m.key, m.value); if (r.ok) { this.emit("settings", r.settings); if (/voice|Key|Url|Model|^local/.test(m.key)) { this.jarvis.voice.localChecked = 0; this.jarvis.voice.anthropic = null; this.refreshVoice?.(); } if (m.key === "eyesOcr" || m.key === "eyesClipboard") this.eyes?.set(m.key === "eyesOcr" ? "ocr" : "clipboard", m.value); if (m.key === "memory" || m.key === "memoryModel" || (m.key === "secondaryKey" && this.memory?.provider !== "secondary")) this.restartMemory().catch(() => {}); } return r; }
      case "import": return this.import(m.data);
      case "duel": return this.duel(m.data);
      default: return { ok: false, error: "unknown command" };
    }
  }
  // The hardscan: a click on Jimo with a token page open. The deep chain read is refreshed and
  // the swarm (core/scan/swarm.js) rehearses the narrative: a cast of trench archetypes plus the
  // wallets the book recognised reacts over three rounds, and an analyst reports. Four model
  // calls through the owner's voice provider; one hardscan per token per ten minutes.
  async hardscan(mint) {
    mint = mint || this.focus?.mint || this.screen.hover;
    if (!mint) return { ok: false, error: "Open a token page (or hover a card) first." };
    const record = this.scanner.get(mint) || this.scanner.submit({ mint, feed: "direct" }, { priority: 3 });
    if (!record) return { ok: false, error: "Not a mint." };
    if (record.swarm && Date.now() - record.swarm.at < 600000) { this.emit("hardscan", { mint, symbol: record.token.symbol, swarm: record.swarm, cached: true }); return { ok: true, swarm: record.swarm, cached: true }; }
    if (record.swarmRunning) return { ok: false, error: "Already running." };
    const provider = await this.jarvis.voice.provider();
    if (!provider) return { ok: false, error: "The swarm needs a voice model: set a primary or secondary API key in Settings, an Anthropic key, or run a local model server." };
    if (this.jarvis.voice.overBudget()) return { ok: false, error: `AI budget for the month reached ($${this.jarvis.voice.budget()}). Raise it in ⚙ if you mean to.` };
    record.swarmRunning = true;
    this.emit("hardscan_started", { mint, symbol: record.token.symbol, provider });
    this.world.played("play");
    try {
      // the facts first: a scan not finished waits for it, and the chain is read deep
      if (!record.done) await new Promise(r => { const t = setInterval(() => { if (record.done) { clearInterval(t); r(); } }, 300); setTimeout(() => { clearInterval(t); r(); }, 15000); });
      // the deep chain read, the off-chain brief and the picture at the same time
      this.emit("hardscan_progress", { mint, text: "reading the chain, the web and the picture" });
      const [, , image] = await Promise.all([
        this.focus?.mint === mint && (!record.deep || Date.now() - record.deep.at > 60000) ? this.focus.deep(record).catch(() => {}) : null,
        this.researchFor(record, { say: false, feed: false, paid: true, force: !!record.research && !record.research.web?.length }).catch(() => null),
        this.jarvis.picture(this.scanner.card(record)).catch(() => null),
      ]);
      const card = this.scanner.card(record);
      const swarm = await runSwarm(card, { voice: this.jarvis.voice, image, log, onProgress: text => this.emit("hardscan_progress", { mint, text }) });
      record.swarm = swarm;
      this.world.study("hardscan", { symbol: record.token.symbol, mint });
      this.emit("hardscan", { mint, symbol: record.token.symbol, swarm });
      if (swarm.report?.oneLiner) this.emit("say", { kind: "call", text: `🧪 ${swarm.report.oneLiner}`, mint });
      this.emit("scanned", this.scanner.card(record));
      return { ok: true, swarm };
    } catch (e) {
      const error = e.network ? `${e.message.slice(0, 120)}. Click me again.` : String(e.message || e).slice(0, 160);
      log(`[swarm] failed on ${record.token.symbol}: ${error}`);
      this.emit("hardscan_failed", { mint, error });
      return { ok: false, error };
    } finally { record.swarmRunning = false; }
  }
  // The confluence call: two good wallets (or one super alpha) in a token the playbook does not
  // stop, in a tier the mode buttons have on. Once per token. This is the call the owner asked
  // for: good hands together, in the size he trades.
  confluence(record) {
    if (!record || record.confluenced || record.quiet === undefined) return;
    const w = record.wallets; if (!w?.wallets?.length) return;
    const GOOD = ["superalpha", "alpha", "smart", "found"];
    const good = w.wallets.filter(x => !x.tags.includes("exchange") && !(x.soldPct != null && x.soldPct >= 80) && x.tags.some(t => GOOD.includes(t)));
    const strong = good.some(x => x.tags.includes("superalpha"));
    if (!(good.length >= 2 || strong)) return;
    const e = record.entry; if (!e || e.phase === "unknown" || e.stop?.length) return;
    if (!this.settings.inMode(e.tier) || this.settings.get("tradeMode")) return;   // trade mode: no calls
    record.confluenced = true; record.called = true; this.world.counters.calls++;
    const sym = record.token.symbol || record.token.mint.slice(0, 6);
    const names = good.slice(0, 3).map(x => `${x.name || x.address.slice(0, 4) + "…"} (${x.tags.find(t => GOOD.includes(t))}${x.early ? ", early" : ""})`);
    const text = `🔔 **CONFLUENCE** on $${sym} · ${e.tier || "?"} · ${e.call}${e.phase ? ` ${e.phase}` : ""}\n→ **who:** ${names.join(" + ")}\n→ **plan:** ${e.plan || "size small, plan the exit before the entry"}`;
    log(`[call] confluence on ${sym}: ${names.join(" + ")} (${e.tier}, ${e.call})`);
    this.emit("call", { mint: record.token.mint, name: record.token.name, symbol: sym, verdict: e.call, confidence: e.conviction, reasons: [`confluence: ${names.join(", ")}`], confluence: true });
    this.emit("say", { kind: "call", text, mint: record.token.mint });
  }
  // Off-chain research for one token: the web, the X account, the site, read by the voice model
  // into a brief. The playbook is re-read with it and the card updated. Half an hour of cache.
  async researchFor(record, { force = false, say = true, feed = true, paid = null } = {}) {
    if (!record || record.researching || this.hibernating) return record?.research || null;
    if (record.research && !force && Date.now() - record.research.at < 1800000) return record.research;
    record.researching = true;
    try {
      const search = { braveKey: this.settings.get("braveSearchKey") || process.env.BRAVE_SEARCH_API_KEY || null, paid: paid ?? !!this.settings.get("webSearch") };
      const r = await research(this.scanner.card(record), { voice: this.jarvis.voice, log, force, search });
      if (!r) return null;
      record.research = r;
      // a brief just written is a bite of food; one from the cache is not
      if (feed && Date.now() - r.at < 15000) this.world.study("research", { symbol: record.token.symbol, mint: record.token.mint });
      record.entry = readEntry(record, { price: this.focus?.current?.mint === record.token.mint ? { hi: this.focus.current.hi || null, now: this.focus.current.last?.priceUsd || null } : null });
      const card = this.scanner.card(record);
      this.emit("research", { mint: record.token.mint, symbol: record.token.symbol, research: card.research, entry: record.entry });
      this.emit("scanned", card);
      if (say && r.brief?.summary) this.emit("say", { kind: "chat", text: `🔎 ${r.brief.summary}`, mint: record.token.mint });
      return r;
    } catch (e) { log(`[research] failed on ${record.token.symbol}: ${String(e.message || e).slice(0, 120)}`); return null; }
    finally { record.researching = false; }
  }
  bookView() {
    const labels = Object.entries(this.book.labels).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 200).map(([address, l]) => ({ address, ...l, rep: this.book.repOf(address) }));
    return { labels, stats: this.book.stats(), gmgn: gmgnStatus(), discovered: this.book.discoveredView(12) };
  }
  profile() {
    return { id: this.owner.id, name: this.owner.name, createdAt: this.owner.profile.createdAt, imported: this.owner.profile.imported,
      wallets: this.owner.wallets.map(w => ({ ...w, watching: this.wallets.get(w.address)?.primed || false, positions: this.wallets.get(w.address)?.positions.size || 0 })),
      conduct: this.conduct.snapshot() };
  }
  export(secret) { return this.owner.export({ brain: this.brain, world: this.world, evolution: this.world.evolution, advisor: this.world.advisor, secret }); }
  // bring a Jimo back (a backup with its secret) or adopt a public one as a new life
  async import(data) {
    if (!data || !["jimo-export/1", "mochi-export/1"].includes(data.format)) return { ok: false, error: "not a Jimo export" };
    if (!Owner.verify(data)) return { ok: false, error: "signature does not match the Jimo ID" };
    const kind = brainKind(data.brain?.kind);
    if (kind !== this.brain.kind) return { ok: false, error: `this export is a ${kind} brain and this copilot runs a ${this.brain.kind} brain` };
    const fs = await import("node:fs");
    await this.brain.close?.();
    if (kind === "engine") fs.writeFileSync(PATHS.brain, Buffer.from(data.files.brain, "base64"));
    else if (kind === "trader") fs.writeFileSync(PATHS.traderBrain, Buffer.from(data.files.brain, "base64"));
    else fs.writeFileSync(PATHS.nativeBrain, data.files.nativeBrain);
    if (data.secret && data.owner?.privateKey) { this.owner.profile = { ...data.owner, imported: Date.now() }; this.owner.save(); }
    else { this.owner.profile.imported = { from: data.owner.id, name: data.owner.name, at: Date.now() }; this.owner.save(); }
    if (data.evolution) { this.world.evolution.xp = data.evolution.xp || 0; this.world.evolution.save(); }
    this.brain = await createBrain(log);
    this.world.attach(this.brain); this.scanner.brain = this.brain; this.outcomes.brain = this.brain;
    this.world.say("woke");
    return { ok: true, profile: this.profile(), brain: this.brain.report() };
  }
  async duel(data) {
    try {
      const result = await duel({ home: this.brain, opponent: data });
      const won = result.winner === "home";
      if (result.winner !== "draw") { this.world.evolution.duels[won ? "won" : "lost"]++; this.world.gain(won ? "duelWon" : "duelLost", undefined, result.guest.name); }
      this.world.say(won ? "duelWon" : "duelLost", { vs: result.guest.name });
      this.emit("duel", result);
      return { ok: true, result };
    } catch (error) { return { ok: false, error: String(error.message || error) }; }
  }
  state() {
    const extensionAlive = Date.now() - this.screen.lastSeen < 15000;
    this.screen.focusStats = this.focus?.current ? this.scanner.get(this.focus.mint)?.focusStats || null : null;
    return { ...this.world.snapshot(), tape: this.tape?.snapshot() || null, profile: this.profile(), settings: this.settings.public(), pulse: this.pulse.snapshot(), eyes: this.eyes?.state() || null, voice: this.voiceStatus || null, catalog: this.catalog?.count || 0, dossier: { devs: Object.keys(this.dossier?.devs || {}).length, handles: Object.keys(this.dossier?.handles || {}).length }, radar: { launches: this.radar?.launches.length || 0, words: Object.keys(this.radar?.memory || {}).length }, feeds: { pumpportal: this.pump?.connected || false, pumpCount: this.pump?.count || 0, dexCount: this.dex?.count || 0, extensionSeen: this.screen.lastSeen, extensionAlive, watching: extensionAlive && !!this.screen.watching, screen: this.screen }, outcomes: this.outcomes?.stats, book: this.book?.stats(), memory: this.memory?.status() || null, gmgn: gmgnStatus().configured, scout: this.scout?.stats, queue: this.scanner?.queue.length || 0, running: this.scanner?.running || 0, wallet: this.wallets?.size > 0, rpc: /mainnet-beta\.solana/.test(CONFIG.rpc) ? "public" : "custom" };
  }
  diary(limit) { return readDiary(limit); }
  // One idempotent shutdown: what polls, listens or reads stops first (nothing new starts), then
  // what is worth keeping is written (the book, the report cards, the world, the brain within its
  // own deadline), then the brain host and the server close. Each step is guarded and bounded: one
  // that throws or hangs never keeps Jimo, or a child of his, alive. Also safe on a half-started core.
  stop() {
    if (this.stopping) return this.stopping;
    const quiet = (what, fn) => { try { fn(); } catch (error) { log(`[jimo] stop: ${what} failed: ${error.message || error}`); } };
    return (this.stopping = (async () => {
      for (const t of [this.saveTimer, this.recentTimer, this.voiceTimer, this.bookTimer, this.book?.gradeTimer]) clearInterval(t);
      quiet("eyes", () => this.eyes?.stop?.());
      quiet("feeds", () => this.powerFeeds(false));
      quiet("scout", () => this.scout?.stop()); quiet("friends", () => this.friends?.stop()); quiet("pulse", () => this.pulse?.stop());
      quiet("focus", () => this.focus?.clear(false)); quiet("tape", () => this.tape?.stop());
      for (const w of this.wallets?.values() || []) quiet("wallet", () => w.stop());
      quiet("book", () => this.book?.save(true)); quiet("outcomes", () => this.outcomes?.cancelAll()); quiet("world", () => this.world?.stop());
      await Promise.resolve(this.memory?.stop()).catch(error => log(`[jimo] stop: memory failed: ${error.message || error}`));   // the last memories out, then the memory server, cleanly
      await Promise.resolve(this.brain?.close?.()).catch(error => log(`[jimo] stop: brain failed: ${error.message || error}`));
      let timer;
      await Promise.race([Promise.resolve(this.server?.close()).catch(() => {}), new Promise(r => { timer = setTimeout(r, 1500); })]);   // a keep-alive socket never holds the quit
      clearTimeout(timer);
    })());
  }
}

if (process.argv[1] && /core[\\/]index\.js$/.test(process.argv[1])) {
  const copilot = new Copilot();
  await copilot.start();
  const bye = async () => { log("[jimo] saving and leaving"); await copilot.stop(); process.exit(0); };
  process.on("SIGINT", bye); process.on("SIGTERM", bye);
}
