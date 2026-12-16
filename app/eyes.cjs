// Desktop eyes: how Jimo sees the screen with no extension and no access to the browser.
//
//   * The strip of pixels around the mouse is read by a local OCR (Tesseract, on this machine,
//     no network) whenever the cursor stops over something new. Words on that line are matched
//     against the launch catalog (tickers and names of recent launches) and, failing that,
//     DexScreener's search. A hit becomes a hover for the copilot, like the extension's.
//   * The clipboard: copy a contract address anywhere (the copy button on a Pulse row, a chat,
//     a tweet) and Jimo analyses it at once.
//
// Both can be switched off from the panel. Nothing leaves the machine but the token lookups.
const { clipboard, desktopCapturer, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { Foreground } = require("./foreground.cjs");

const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
const STRIP = { w: 1000, h: 150 }; // wide enough for the whole card around the cursor plus its neighbours
const SCALE = 2;                   // OCR likes big letters

class Eyes {
  constructor(copilot, log = console.log) {
    this.copilot = copilot; this.log = log;
    this.enabled = { ocr: true, clipboard: true };
    this.worker = null; this.busy = false; this.lastPoint = null; this.lastMoveAt = 0; this.lastOcrAt = 0; this.lastText = ""; this.lastClip = null;
    this.stats = { ocr: 0, hits: 0, clips: 0, lastMs: 0 };
    this.foreground = new Foreground(log); this.lastTitle = "";
  }
  async start() {
    const s = this.copilot.settings;
    if (s) { this.enabled.ocr = !!s.get("eyesOcr"); this.enabled.clipboard = !!s.get("eyesClipboard"); }
    try { clipboard.readText(); this.lastClip = clipboard.readText(); } catch { /* no clipboard */ }
    this.foreground.start();
    this.timer = setInterval(() => this.tick().catch(e => this.log("[eyes]", e.message || e)), 120);
    this.log("[eyes] desktop eyes on: OCR around the cursor + clipboard, only while Axiom / GMGN / Padre is the window in front");
    // the OCR engine loads now, not on the first card hovered (reads nothing until Axiom / GMGN is in front)
    if (this.enabled.ocr) this.ocrWorker().then(() => this.log("[eyes] OCR engine warm")).catch(e => { this.worker = null; this.log("[eyes] OCR warm-up failed:", e.message || e); });
  }
  // for good (Jimo quits): the read loop, the PowerShell watcher and the OCR worker thread end, and
  // neither hibernate() nor wake() starts anything again. A warm-up still loading is terminated when it lands.
  stop() {
    this.closed = true;
    clearInterval(this.timer); this.timer = null; this.foreground.stop();
    const w = this.worker; this.worker = null;
    return Promise.resolve(w?.terminate?.()).catch(() => {});
  }
  // Asleep: no OCR engine (the tesseract worker is terminated: its memory goes back), no read
  // loop, and the window in front is checked every 1.5 s without the address bar, only so the
  // sleeping Jimo still hides off-site. Waking restores everything.
  hibernate() {
    if (this.sleeping || this.closed) return; this.sleeping = true;
    clearInterval(this.timer); this.timer = null; this.busy = false;
    if (this.worker) { this.worker.terminate().catch(() => {}); this.worker = null; }
    this.foreground.restart({ period: 1500, light: true });
    this.log("[eyes] asleep: OCR engine unloaded, the window in front checked every 1.5 s");
  }
  wake() {
    if (!this.sleeping || this.closed) return; this.sleeping = false;
    this.foreground.restart({ period: 250, light: false });
    this.timer = setInterval(() => this.tick().catch(e => this.log("[eyes]", e.message || e)), 120);
    if (this.enabled.ocr) this.ocrWorker().then(() => this.log("[eyes] awake: OCR engine warm")).catch(e => { this.worker = null; this.log("[eyes] OCR warm-up failed:", e.message || e); });
  }
  set(what, on) { if (what in this.enabled) this.enabled[what] = !!on; return { ...this.enabled }; }
  state() { return { ...this.enabled, stats: this.stats, ready: !!this.worker, foreground: this.foreground.site(), process: this.foreground.process, title: this.foreground.title.slice(0, 60), url: !!this.foreground.url }; }
  // the extension, when it is in that tab, sees the DOM exactly: the eyes step back
  extensionActive() { return Date.now() - (this.copilot.screen?.lastSeen || 0) < 6000; }
  // the site in front: axiom / gmgn, or nothing Jimo should read
  site() { const s = this.foreground.site(); return s === "axiom" || s === "gmgn" || s === "padre" ? s : null; }

  async ocrWorker() {
    if (this.worker) return this.worker;
    if (this.closed) throw new Error("eyes closed");
    const { createWorker } = require("tesseract.js");
    const cache = path.join(require("electron").app.getPath("userData"), "tessdata");
    try { fs.mkdirSync(cache, { recursive: true }); } catch { /* the language file is fetched again next time */ }
    const worker = await createWorker("eng", 1, { cachePath: cache, logger: () => {} });
    if (this.closed) { worker.terminate().catch(() => {}); throw new Error("eyes closed"); }   // Jimo quit while it loaded
    this.worker = worker;
    await this.worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" }); // a block of a few lines (a card)
    return this.worker;
  }

  async tick() {
    const site = this.site();
    if (site !== this.lastSite) { this.lastSite = site; this.log(site ? `[eyes] open on ${site}` : `[eyes] closed (in front: ${this.foreground.process || "?"} · ${this.foreground.title.slice(0, 50)})`); }
    // asleep or switched off: nothing is read; the address and the title are forgotten so the
    // page in front is locked fresh on waking
    if (this.copilot.hibernating) { if (this.page) { this.page = null; } this.lastUrl = null; this.lastTitle = null; return; }
    // a token page opened: the address bar says which (Axiom: /meme/<pair>, GMGN: /sol/token/
    // <mint>), at once and without a guess; the tab's title only adds the ticker
    const url = this.foreground.url;
    if (url !== this.lastUrl) { this.lastUrl = url; if (site && !this.extensionActive()) this.urlChanged(url, site).catch(e => this.log("[eyes] url failed:", e.message || e)); }
    // our own window in front (a click on Jimo, the chart) keeps the page locked and the tape running; nothing is read meanwhile
    const title = this.foreground.title;
    if (title !== this.lastTitle) { this.lastTitle = title; if (site && !this.extensionActive()) this.titleChanged(title, site).catch(e => this.log("[eyes] title failed:", e.message || e)); else if (!site && this.page && this.foreground.site() !== "jimo") { this.page = null; this.copilot.focus.clear(); } }
    if (!site) return;                       // nothing Jimo reads is in front
    if (this.enabled.clipboard) this.clip(site);
    // a token page is open: the focus is that token; the cursor is not read (the page is full
    // of other names: holders, traders, the dev's other tokens), only the title is retried
    if (this.page) { if (!this.page.resolved && Date.now() - (this.page.lastTry || 0) > 4000) { this.page.lastTry = Date.now(); this.resolvePage().catch(() => {}); } return; }
    if (!this.enabled.ocr || this.busy || this.extensionActive()) return;
    const p = screen.getCursorScreenPoint();
    const now = Date.now();
    if (!this.lastPoint || Math.abs(p.x - this.lastPoint.x) > 3 || Math.abs(p.y - this.lastPoint.y) > 3) { this.lastPoint = p; this.lastMoveAt = now; return; }
    // the cursor has settled for a moment on a spot we have not read
    if (now - this.lastMoveAt < 250 || now - this.lastOcrAt < 250) return;
    if (this.readAt && Math.abs(this.readAt.x - p.x) < 40 && Math.abs(this.readAt.y - p.y) < 12) return;
    this.busy = true;
    try { await this.readAround(p, site); } finally { this.busy = false; this.lastOcrAt = Date.now(); this.readAt = p; }
  }

  // The token whose chart you opened, from the tab's title.
  //   Axiom:  "busted ↓ $3.37K | Axiom SOL"   (ticker, arrow, market cap, site)
  //   GMGN:   "TICKER ... | GMGN" / "TICKER - GMGN"  (best effort)
  // The market cap in the title changes every tick, so only a new ticker counts.
  static tickerIn(title, site) {
    if (site === "axiom") {
      const m = title.match(/^\s*\$?([^|↑↓▲▼]+?)\s*[↑↓▲▼]\s*\$?([\d.,]+)\s*([KMBkmb]?)\s*\|\s*Axiom/i);
      if (!m) return null;
      const mult = { k: 1e3, m: 1e6, b: 1e9 }[m[3].toLowerCase()] || 1;
      // Axiom shortens a long name in the tab ("JEANPHI... ↓ $4.07M"): the dots are not part of it
      const raw = m[1].trim(), ticker = raw.replace(/[.…]+$/, "").trim();
      return { ticker, truncated: ticker !== raw, mcapUsd: parseFloat(m[2].replace(/,/g, "")) * mult || null };
    }
    if (site === "padre") {
      // best effort: "$TICKER $42.1K | Terminal", "TICKER | Padre"; the tagline alone names no token
      if (/^\s*terminal\s*\|/i.test(title) || /^\s*your edge/i.test(title)) return null;
      const m = title.match(/^\s*\$?([A-Za-z0-9_.$-]{2,20})\b([^|]*)\|\s*(?:Terminal|Padre)/i);
      if (!m) return null;
      const mc = m[2].match(/\$\s*([\d.,]+)\s*([KMBkmb]?)/);
      const mult = mc ? ({ k: 1e3, m: 1e6, b: 1e9 }[mc[2].toLowerCase()] || 1) : 1;
      return { ticker: m[1].trim(), mcapUsd: mc ? parseFloat(mc[1].replace(/,/g, "")) * mult || null : null };
    }
    const m = title.match(/^\s*\$?([A-Za-z0-9_.$-]{2,20})\b[^|]*(?:\||-)\s*GMGN/i);
    return m ? { ticker: m[1].trim(), mcapUsd: null } : null;
  }
  // The token page by its address: Axiom's /meme/<pair or mint>, GMGN's /sol/token/<mint>
  // (sometimes behind a referral code: /sol/token/CODE_<mint>).
  static pageInUrl(url, site) {
    const u = String(url || "");
    // Axiom: /meme/<pair>, /t/<mint> (share links) and whatever route carries an address next; GMGN: /sol/token/[code_]<mint>;
    // on both, any path segment that is a Solana address is a token page (the lists carry none)
    if (site === "axiom") { const m = u.match(/axiom\.trade\/(?:meme|t|token|trade)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/i) || u.match(/axiom\.trade\/[^?#]*?\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/i); return m ? { id: m[1] } : null; }
    if (site === "gmgn") { const m = u.match(/gmgn\.ai\/sol\/token\/(?:[^/?#]*?_)?([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/i) || u.match(/gmgn\.ai\/[^?#]*?\/(?:[^/?#]*?_)?([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/i); return m ? { id: m[1] } : null; }
    // Padre: /trade/solana/<mint> (seen in shared links); any padre.gg path carrying an address is taken as a token page, the Trenches list carries none
    if (site === "padre") { const m = u.match(/padre\.gg\/(?:trade\/(?:solana|sol)\/|[^?#]*?\/)([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/i); return m ? { id: m[1] } : null; }
    return null;
  }
  async urlChanged(url, site) {
    const hit = url ? Eyes.pageInUrl(url, site) : null;
    if (!hit) { if (this.page?.byUrl && url) { this.page = null; this.copilot.focus.clear(); } return; }   // a real address with no token on it; an empty one (bar not read) changes nothing
    if (this.page?.byUrl && this.page.id === hit.id) return;
    const named = Eyes.tickerIn(this.foreground.title, site);
    this.page = { id: hit.id, site, ticker: named?.ticker || null, mcapUsd: named?.mcapUsd || null, byUrl: true, resolved: false, tries: 0 };
    this.log(`[eyes] token page by url: ${hit.id.slice(0, 8)}… (${site}${named?.ticker ? ", " + named.ticker : ""})`);
    await this.resolvePage();
  }
  // The token page: lock on it. Resolving the ticker may take a few tries (a token seconds old
  // is not in the catalog nor on DexScreener yet), so it is retried while the page stays open.
  async titleChanged(title, site) {
    const page = Eyes.tickerIn(title, site);
    // the address bar already locked the page: the title only hands over the ticker
    // the address bar is the authority whenever it was read: the title only names the page (a title lock
    // by prefix search can pick the wrong token of a wave; the address never does)
    // the address bar is the authority only when it names a token; an address without one (a
    // route we do not know, a stale read) leaves the title to lock the page by its ticker
    if (this.page?.byUrl || (this.foreground.url && Eyes.pageInUrl(this.foreground.url, site))) { if (page && this.page) { this.page.ticker = this.page.ticker || page.ticker; this.page.mcapUsd = page.mcapUsd || this.page.mcapUsd; this.copilot.focus.name(page.ticker); } return; }
    if (!page) { if (this.page) { this.page = null; this.copilot.focus.clear(); } return; }
    if (this.page && this.page.ticker === page.ticker) { this.page.mcapUsd = page.mcapUsd || this.page.mcapUsd; return; }
    this.page = { ...page, site, resolved: false, tries: 0 };
    await this.resolvePage();
  }
  // one resolution at a time per page: the address change and the 4 s retry in tick() used to
  // run the same lookup twice within the same second
  resolvePage() {
    const p = this.page; if (!p || p.resolved) return Promise.resolve();
    if (p.busy) return p.busy;
    p.lastTry = Date.now();
    p.busy = this._resolvePage().finally(() => { p.busy = null; });
    return p.busy;
  }
  async _resolvePage() {
    const p = this.page; if (!p || p.resolved) return;
    p.tries++;
    if (p.byUrl) {
      // the address is the pair or the mint; the copilot turns it into the mint (DexScreener, then the chain)
      const t0 = Date.now();
      const pending = setTimeout(() => this.log(`[eyes] lock on ${p.ticker || p.id.slice(0, 8) + "…"} still pending after 8 s (resolving the address)`), 8000);
      const record = await this.copilot.onScreenEvent({ type: "token_page", mint: p.id, site: p.site, feed: p.site, source: "url", ticker: p.ticker }).finally(() => clearTimeout(pending));
      if (record) { p.resolved = true; this.stats.hits++; this.log(`[eyes] token page: ${p.ticker || p.id.slice(0, 8) + "…"} → ${record.token.mint.slice(0, 8)}… (by url, ${Date.now() - t0} ms)`); }
      else if (p.tries === 1 || p.tries % 10 === 0) this.log(`[eyes] token page ${p.id.slice(0, 8)}… not resolvable yet (try ${p.tries})`);
      return;
    }
    const hit = (!p.truncated && this.copilot.catalog.lookup(p.ticker)) || await this.copilot.catalog.search(p.ticker, { mcapUsd: p.mcapUsd, prefix: !!p.truncated });
    if (!hit) {
      if (p.tries === 1 || p.tries % 10 === 0) this.log(`[eyes] token page open: ${p.ticker}${p.truncated ? "… (name cut in the tab)" : ""} (not resolvable yet, try ${p.tries})`);
      // a name cut short with no match by market cap: the owner can hand over the CA
      if (p.tries === 2 && p.truncated) this.copilot.emit("say", { kind: "chat", text: `Tab name is cut (${p.ticker}…) and no match by mcap yet: copy the CA and I lock on.` });
      return;
    }
    p.resolved = true; this.stats.hits++;
    this.log(`[eyes] token page: ${p.ticker} → ${hit.mint.slice(0, 8)}… (${hit.word ? "by " + hit.word : "catalog"}${hit.mcapUsd ? ", mcap $" + Math.round(hit.mcapUsd / 1000) + "k" : ""})`);
    this.copilot.onScreenEvent({ type: "token_page", mint: hit.mint, site: p.site, feed: p.site, source: "title", ticker: p.ticker });
  }

  clip(site) {
    let text; try { text = clipboard.readText(); } catch { return; }
    if (text === this.lastClip) return;
    this.lastClip = text;
    const m = (text || "").match(B58);
    if (!m) return;
    const mint = m[0];
    this.stats.clips++;
    this.copilot.onScreenEvent({ type: "hover", ids: [mint], feed: site, source: "clipboard" });
    this.copilot.world.say("stroke");
  }

  async readAround(p, site) {
    // the golden rule, checked right before the capture and right after it: the window in
    // front must be a browser on Axiom / GMGN at both moments, or the pixels are dropped unread
    if (this.site() !== site) return;
    const display = screen.getDisplayNearestPoint(p);
    const scale = display.scaleFactor || 1;
    const started = Date.now();
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) } });
    if (this.site() !== site) { this.stats.dropped = (this.stats.dropped || 0) + 1; return; }
    const src = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) return;
    const img = src.thumbnail;
    const size = img.getSize();
    // the strip around the cursor, in the capture's pixels
    const cx = (p.x - display.bounds.x) * scale, cy = (p.y - display.bounds.y) * scale;
    const x = Math.max(0, Math.min(size.width - STRIP.w * scale, cx - (STRIP.w * scale) / 2));
    const y = Math.max(0, Math.min(size.height - STRIP.h * scale, cy - (STRIP.h * scale) / 2));
    const crop = img.crop({ x: Math.round(x), y: Math.round(y), width: Math.round(STRIP.w * scale), height: Math.round(STRIP.h * scale) });
    const big = crop.resize({ width: Math.round(STRIP.w * scale * SCALE), height: Math.round(STRIP.h * scale * SCALE), quality: "best" });
    const png = big.toPNG();
    const worker = await this.ocrWorker();
    const { data } = await worker.recognize(png, {}, { text: true, blocks: true });
    this.stats.ocr++; this.stats.lastMs = Date.now() - started;
    // every word with its position, in the strip's own pixels
    const k = scale * SCALE;
    const lines = [];
    for (const b of data.blocks || []) for (const para of b.paragraphs || []) for (const l of para.lines || []) {
      lines.push({ y0: l.bbox.y0 / k, y1: l.bbox.y1 / k, words: l.words.map(w => ({ text: w.text, x0: w.bbox.x0 / k, x1: w.bbox.x1 / k })) });
    }
    const card = Eyes.pickCard(lines, (cx - x) / scale, (cy - y) / scale);
    if (!card) return;                                  // the cursor is not on a token card
    if (card.key === this.lastText) return;
    this.lastText = card.key;
    // the catalog searches (up to four Jupiter / DexScreener calls) run on their own: the next
    // card is read meanwhile instead of waiting up to twenty seconds
    this.understand(card, p, site).catch(e => this.log("[eyes] understand failed:", e.message || e));
  }

  // The card under the cursor, from the words and their positions. A card's header line holds
  // the ticker, the name and, at its right end, the amounts (V $98K MC $14K). The cursor sits
  // somewhere inside the card: its header is the nearest line above it; its amounts are the
  // first amount cluster not entirely to the left of the cursor; its words are what lies
  // between the previous card's amounts and those. Neighbouring columns never bleed in.
  static pickCard(lines, cx, cy) {
    const AMOUNT = /^(?:[vV]|MC|mc|Mc|vc|1c|we|uc)?\$?\s*[\d][\d.,]*[KMBkmb]?$/;
    const MARKER = /^(?:MC|mc|Mc|vc|1c|we|uc|VC)$/;
    const isAmount = w => AMOUNT.test(w.text) && /[\d]/.test(w.text) && (/\$/.test(w.text) || /[KMBkmb]$/.test(w.text) || /^(?:[vV]|MC|mc)/.test(w.text));
    const isNumberish = w => isAmount(w) || MARKER.test(w.text);
    // header lines above the cursor, nearest first; the columns are offset vertically, so a
    // line also has to hold a card that contains the cursor horizontally
    const candidates = lines.filter(l => l.words.some(isAmount) && l.y0 <= cy + 10 && cy - l.y0 <= 85).sort((a, b) => b.y0 - a.y0);
    for (const line of candidates) {
      const words = [...line.words].sort((a, b) => a.x0 - b.x0);
      // the word run under / left of the cursor: the card's ticker and name are a run of words
      // with small gaps; the amounts at the card's right end are far from them
      let i = words.findIndex(w => w.x0 > cx) - 1; if (i < -1) i = words.length - 1;
      while (i >= 0 && isNumberish(words[i])) i--;              // the cursor is on the amounts: step left to the name
      if (i < 0) continue;
      let from = i;
      while (from > 0 && !isNumberish(words[from - 1]) && words[from].x0 - words[from - 1].x1 < 50) from--;
      let to = i;
      while (to + 1 < words.length && !isNumberish(words[to + 1]) && words[to + 1].x0 - words[to].x1 < 50) to++;
      const text = words.slice(from, to + 1);
      // the amounts of this card: the first cluster to the right of the run
      let cs = to + 1;
      while (cs < words.length && !isNumberish(words[cs])) cs++;
      if (cs >= words.length) continue;
      let ce = cs; while (ce + 1 < words.length && isNumberish(words[ce + 1])) ce++;
      const right = { start: cs, end: ce, x0: words[cs].x0, x1: words[ce].x1 };
      if (cx < text[0].x0 - 90 || cx > right.x1 + 130) continue;   // the cursor is outside this card
      const out = Eyes.cardFrom(text, words.slice(right.start, right.end + 1));
      if (out) return out;
    }
    return null;
  }
  static cardFrom(text, cl) {
    const AMOUNT = /^(?:[vV]|MC|mc|Mc|vc|1c|we|uc)?\$?\s*[\d][\d.,]*[KMBkmb]?$/;
    const MARKER = /^(?:MC|mc|Mc|vc|1c|we|uc|VC)$/;
    const isAmount = w => AMOUNT.test(w.text) && /[\d]/.test(w.text) && (/\$/.test(w.text) || /[KMBkmb]$/.test(w.text) || /^(?:[vV]|MC|mc)/.test(w.text));
    let mcapUsd = null;
    for (let i = 0; i < cl.length; i++) {
      const t = cl[i].text;
      const m = t.match(/^(?:MC|mc|Mc|vc|1c|we|uc)\$?\s*([\d][\d.,]*)([KMBkmb]?)$/) || (MARKER.test(t) && cl[i + 1] ? cl[i + 1].text.match(/^\$?\s*([\d][\d.,]*)([KMBkmb]?)$/) : null);
      if (m) { mcapUsd = parseFloat(m[1].replace(/,/g, "")) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1); break; }
    }
    if (mcapUsd == null) { const last = cl.filter(isAmount).pop(); const m = last?.text.match(/([\d][\d.,]*)([KMBkmb]?)$/); if (m) mcapUsd = parseFloat(m[1].replace(/,/g, "")) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1); }
    const UI = /^(MC|VOL|LIQ|AGE|TX|BUY|SELL|SOL|USD|NEW|TOP|DEV|HOLDERS?|BUNDLE|SNIPERS?|PAID|DS|PULSE|MIGRATED|FINAL|STRETCH|PAIRS?|SEARCH|BY|TICKER|NAME|OR|QUICK|DISPLAY|BONDING|MINHAS|INCINERAR|DISCOVER|FRIENDS|STREAMS|CALLOUTS|POP|OUT|PNL|AXIOM|AXIOM\.TRADE|GMGN|GMGN\.AI|JIMO|ENGINE|NEURONS|SCAN|ADVICE|PROFILE|TRACKERS|PERPETUALS|PREDICTIONS|VISION|PORTFOLIO|REWARDS|DEPOSIT|WATCH|SKIP|APE|SMALL|BRAIN|TOTAL)$/i;
    const clean = text.map(w => w.text.replace(/^[^\p{L}\p{N}$]+/u, "").replace(/[^\p{L}\p{N}$_.]+$/u, "").replace(/^\$/, "")).filter(w => w.length >= 2 && w.length <= 24 && !/^\d+[smhd]$/.test(w) && !/^\d+$/.test(w) && !UI.test(w));
    if (!clean.length || (mcapUsd != null && mcapUsd < 100)) return null;
    const ca = text.map(w => w.text).join(" ").match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
    return { key: `${clean.slice(0, 2).join(" ")}|${mcapUsd ? Math.round(mcapUsd / 100) : ""}`, words: clean.slice(0, 4), mcapUsd, ca: ca ? ca[0] : null, first: clean.join(" ") };
  }

  // What a Pulse card reads like through OCR: a first line "TICKER Name", and somewhere the
  // markers of a card, "V $2K MC $7.52K" (volume and market cap). Anything without the markers
  // is not a card and is never scanned: the page header, the search box, a holders table.

  async understand(card, p, site) {
    const copilot = this.copilot;
    // a full address on the card: the best case
    if (card.ca) { this.stats.hits++; return copilot.onScreenEvent({ type: "hover", ids: [card.ca], feed: site, source: "ocr" }); }
    // "TICKD Tickd": the ticker first, then the name. The catalog (live launches) first, then
    // Jupiter with the card's market cap as the tie-break; only tokens younger than a day.
    const { words, mcapUsd } = card;
    // what OCR does to a card's first words: junk glued to the front ("7X.BRASIL22"), or the
    // ticker and the name glued together ("B22BRASIL22" is ticker B22 + name BRASIL22)
    const variants = [];
    for (const w of words) {
      variants.push(w);
      const junk = w.match(/^[A-Za-z0-9]{1,3}[.\-_:]+(.+)$/); if (junk) variants.push(junk[1]);
      if (w.length >= 7) for (const part of w.split(/(?<=\d)(?=[A-Za-z]{3,})|(?<=[a-z])(?=[A-Z][a-z]{2,})/)) if (part.length >= 3 && part !== w) variants.push(part);
    }
    const nameGuess = words.slice(1, 4).join(" ");
    let hit = copilot.catalog.match([...variants, nameGuess, words.slice(1, 3).join(" ")], { mcapUsd });
    if (!hit) for (const w of [...new Set(variants)].filter(w => /[\p{L}]{3,}/u.test(w)).slice(0, 4)) { hit = await copilot.catalog.search(w, { mcapUsd, maxAgeMs: 86400000 }); if (hit) break; }
    if (!hit) { this.log("[eyes] card read but unknown:", JSON.stringify(card.first).slice(0, 60)); return; }
    // a name found on Jupiter whose market cap is nowhere near the card's is some other token
    if (hit.word && mcapUsd && hit.mcapUsd && (hit.mcapUsd / mcapUsd > 6 || mcapUsd / hit.mcapUsd > 6)) { this.log(`[eyes] ${hit.symbol || hit.name} dropped: mc $${Math.round(hit.mcapUsd / 1000)}k vs card $${Math.round(mcapUsd / 1000)}k`); return; }
    this.stats.hits++;
    this.log(`[eyes] card: ${card.first.slice(0, 30)} → ${hit.symbol || hit.name} ${hit.mint.slice(0, 6)}… (${hit.word ? "jup" : "catalog"}${mcapUsd ? `, card mc $${Math.round(mcapUsd / 1000)}k` : ""})`);
    copilot.onScreenEvent({ type: "hover", ids: [hit.mint], name: hit.name, symbol: hit.symbol, feed: site, source: "ocr", word: hit.word, at: p });
  }
}

module.exports = { Eyes };
