import { hardHtml } from "./hardcard.js";
// Free mode: Jimo loose on the screen. No card, no panel: the sprite, a speech bubble anchored
// to it, and a small palette on click (needs, a question, the history of the last 20 lines,
// quick actions). The window behind it is transparent and lets clicks through everywhere but
// the sprite, the bubble and the palette, so Jimo never sits on a buy button.
//
// Bubbles: one at a time. Five priorities (alert > call > dip > take/note > life). A higher
// priority replaces the bubble on screen; lower ones wait in a queue shown as "+n". Trade mode
// lets only alerts and calls through. Life (hunger, boredom) never makes a bubble: it shows in
// the palette and in the pet's body.
//
// Inside the extension (embed) the page is a small iframe around the sprite; the bubble and
// the clicks the page must keep are handled by the content script through postMessage.
const PRI = { feeling: 1, alert: 1, panic: 0, rug: 0, warn: 2, call: 2, dip: 3, celebrate: 3, evolved: 3, comment: 4, chat: 4, hype: 4, fud: 4, laugh: 4, meh: 4, tape: 4, trade: 4, sell: 4, meal: 4, loss: 4, praise: 4, scold: 4, toldyou: 4, right: 4, missed: 4, learned: 4, regime: 4 };
const STAY = { 0: 20000, 1: 14000, 2: 9000, 3: 9000, 4: 5500 };   // 0: the rug, over everything
const LABEL = { feeling: "feeling", alert: "alert", panic: "alert", rug: "rug", warn: "warning", call: "call", dip: "dip", celebrate: "win", evolved: "evolved", comment: "take", chat: "jimo", hype: "hype", fud: "fud", laugh: "lol", meh: "meh", tape: "tape", trade: "trade", sell: "sell", meal: "fed", loss: "ouch", praise: "learned", scold: "noted", toldyou: "told you", right: "right", missed: "missed", learned: "lesson", regime: "trenches" };
const HISTORY_MAX = 20;
const NOT_IN_FEED = new Set(["regime"]);
const VOTE_KINDS = new Set(["alert", "warn", "panic", "rug", "dip", "tape", "hype", "sell"]);   // alerts: votable even with no token
// A tracked friend's move (core/trades/friends.js) outranks every other line, the rug included:
// it takes the bubble at once, shows over the open palette, waits ten minutes in the queue instead
// of ninety seconds, and keeps its own list of 20 for the feed's "friends" tab.
const FRIEND_KEEP = 20, FRIEND_STALE = 10 * 60000;
const isFriend = tag => String(tag || "").startsWith("friend:");
const labelOf = (kind, tag) => tag === "friend:sell" ? "friend sold" : isFriend(tag) ? "friend" : LABEL[kind] || kind || "jimo";
const rank = ev => ev.friend ? -1 : ev.pri;
const byRank = (a, b) => rank(a) - rank(b);

// the token's page on the site in front (Axiom shares /t/<mint>; GMGN and Padre take the mint)
export function tokenUrl(site, mint) {
  if (!mint) return null;
  if (site === "gmgn") return `https://gmgn.ai/sol/token/${mint}`;
  if (site === "padre") return `https://trade.padre.gg/trade/solana/${mint}`;
  return `https://axiom.trade/t/${mint}`;
}
export function installFree({ $, send, pet, getState, getFocus = () => getState()?.feeds?.screen?.focus || null, symbolOf = () => null, bridge, embed, esc, takeHtml, plain }) {
  // every line names its token: the ticker goes first unless the text already carries it
  const withTicker = (text, mint) => { const sym = symbolOf(mint); if (!sym) return text; const t = String(text || ""); return new RegExp(`\\$${sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t) ? t : `$${sym} · ${t}`; };
  const copy = text => window.jimoCopy ? window.jimoCopy(text) : navigator.clipboard?.writeText(String(text || "")).then(() => true, () => false);
  const siteNow = () => { const s = getState() || {}; return s.eyes?.foreground || s.feeds?.screen?.site || "axiom"; };
  const open = mint => { const url = tokenUrl(siteNow(), mint); if (!url) return; if (bridge?.open) bridge.open(url); else window.open(url, "_blank"); };
  const root = $("#free"), petWrap = $("#free-pet"), petCanvas = $("#pet"), petHome = petCanvas.parentElement;
  const friendsEl = $("#friends"), bubble = $("#fbubble"), palette = $("#palette"), histEl = $("#fhistory"), filters = $("#fhist-filters"), hardEl = $("#fhard");
  const history = [];
  let on = false, current = null, queue = [], timer = null, tradeMode = false, hoverPaused = false, lastHit = null;
  // trade mode is the core's setting (no calls, no scouting, only the open page's token speaks);
  // the card's box shows it and switches it, the panel's ⚙ tab shows the same switch
  tradeMode = !!getState()?.settings?.tradeMode;

  // ---- enter / leave
  function enter() {
    if (on) return; on = true;
    document.body.classList.add("free"); root.classList.remove("hidden");
    petWrap.appendChild(petCanvas);
    try { localStorage.setItem("jimo.ui", "free"); } catch { /* no storage */ }
    bridge?.setFree?.(true); bridge?.size?.(embed ? { w: 290, h: 170 } : null);
    renderPalette(); setTimeout(reportHits, 50);
  }
  function leave() {
    if (!on) return; on = false;
    document.body.classList.remove("free"); root.classList.add("hidden");
    petHome.appendChild(petCanvas); closePalette(); hide();
    try { localStorage.setItem("jimo.ui", "panel"); } catch { /* no storage */ }
    bridge?.setFree?.(false); bridge?.size?.(embed ? { w: 340, h: 480 } : null);
  }
  $("#btn-free")?.addEventListener("click", enter);

  // ---- the boxes of the pieces that take clicks, reported to the window (overlay only)
  let lastHits = "";
  function reportHits() {
    if (!bridge?.hits || !on) return;
    const rects = [];
    for (const el of [...(ringEl?.classList.contains("on") ? ringEl.querySelectorAll("button") : []), petWrap.querySelector(".pet-hit") || petWrap, bubble.classList.contains("on") ? bubble : null, palette.classList.contains("on") ? palette : null, friendsEl?.classList.contains("on") ? friendsEl : null, hardEl && !hardEl.classList.contains("hidden") ? hardEl : null]) {
      if (!el) continue; const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) rects.push({ x: Math.round(r.left) - 4, y: Math.round(r.top) - 4, w: Math.round(r.width) + 8, h: Math.round(r.height) + 8 });
    }
    const key = JSON.stringify(rects); if (key === lastHits) return; lastHits = key; bridge.hits(rects);
  }
  if (bridge?.hits) setInterval(reportHits, 500);
  // ---- clicks go through the window except over our pieces (overlay only)
  if (bridge?.setInteractive) {
    document.addEventListener("mousemove", e => {
      if (!on) return;
      const hit = !!e.target.closest?.(".hit");
      if (hit !== lastHit) { lastHit = hit; bridge.setInteractive(hit); }
    });
    document.addEventListener("mouseleave", () => { if (on && lastHit) { lastHit = false; bridge.setInteractive(false); } });
  }

  // ---- the ring: four icons around Jimo while the mouse is on him (feeling, hardscan, the volume,
  // friends). They stay while the mouse goes from him to an icon and leave 0.4 s after it left both.
  const ringEl = $("#pet-ring"), petHit = petWrap.querySelector(".pet-hit");
  let ringTimer = null;
  function showRing() {
    clearTimeout(ringTimer);
    if (!ringEl || drag || palette.classList.contains("on") || friendsEl?.classList.contains("on")) return;
    if (!ringEl.classList.contains("on")) { ringEl.classList.add("on"); setTimeout(reportHits, 30); }
  }
  function hideRing(now = false) {
    clearTimeout(ringTimer);
    const off = () => { if (ringEl?.classList.contains("on")) { ringEl.classList.remove("on"); setTimeout(reportHits, 30); } };
    if (now) off(); else ringTimer = setTimeout(off, 400);
  }
  petHit?.addEventListener("mouseenter", showRing);
  petHit?.addEventListener("mouseleave", () => hideRing());
  ringEl?.addEventListener("mouseenter", () => clearTimeout(ringTimer));
  ringEl?.addEventListener("mouseleave", () => hideRing());
  ringEl?.addEventListener("pointerdown", e => e.stopPropagation());
  ringEl?.addEventListener("click", async e => {
    const b = e.target.closest("button[data-ring]"); if (!b) return;
    e.stopPropagation(); hideRing(true);
    const what = b.dataset.ring, fm = getFocus();
    if (what === "friends") { openFriends(); return; }
    if (what === "hardscan") {
      if (fm?.mint) { send({ type: "hardscan", mint: fm.mint }); pet.call?.(); }
      else speak({ kind: "feeling", text: "🧪 Open a token page first: I hardscan the one in front of you." });
      return;
    }
    if (what === "volume") {
      const r = await send({ type: "volume_feeling" });
      speak({ kind: "feeling", text: r?.text || r?.error || "No read of the market right now." });
      return;
    }
    // the feeling on the open token: a word at once, the answer when it lands
    speak({ kind: "feeling", text: `🔮 reading${fm?.symbol || fm?.ticker ? ` $${fm.symbol || fm.ticker}` : ""}: holders, clusters, the tape, the chart…`, mint: fm?.mint || null });
    pet.call?.();
    const r = await send({ type: "feeling", mint: fm?.mint || null });
    if (current?.kind === "feeling" && /reading/.test(current.text)) hide();
    if (r?.ok) speak({ kind: "feeling", text: r.text, mint: r.mint, card: r.card });
    else speak({ kind: "feeling", text: `🔮 ${r?.error || "Could not read it right now."}` });
  });

  // ---- the sprite: drag moves the window (or the widget); a click opens the palette
  let drag = null;
  petWrap.addEventListener("pointerdown", e => {
    if (!on) return;
    drag = { x: e.screenX, y: e.screenY, moved: false, pointerId: e.pointerId }; hideRing(true);
    (e.target.closest?.(".pet-hit") || petWrap).setPointerCapture(e.pointerId);
  });
  petWrap.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
    if (!dx && !dy) return;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    drag.x = e.screenX; drag.y = e.screenY;
    bridge?.moveBy?.(dx, dy);
  });
  petWrap.addEventListener("pointerup", () => {
    if (!drag) return;
    const moved = drag.moved; drag = null;
    if (moved) { bridge?.moved?.(); return; }
    togglePalette();
  });
  petWrap.addEventListener("pointercancel", () => { drag = null; });

  // ---- speech
  function speak({ kind = "chat", text, mint = null, tag = null, card = null, wallets = [], detail = null }) {
    const named = walletsOf(card, wallets);
    if (!on || !text) return false;
    const friend = isFriend(tag), pri = friend ? 0 : PRI[kind] ?? 5;
    text = withTicker(text, mint);
    const line = remember(kind, text, mint, tag, card, named, detail);
    if (pri >= 5) return true;                                   // life: palette and body only
    if ((getState()?.settings?.tradeMode ?? tradeMode) && pri > 2) return true;   // trade mode: the open token's alerts only in the bubble
    const ev = { kind, text: String(text), mint, tag, friend, card, wallets: named, line, detail: line?.detail || null, pri, at: Date.now() };
    if (palette.classList.contains("on") && !friend) { queue.push(ev); queue.sort(byRank); if (queue.length > 6) queue.length = 6; return true; }   // the palette is open: it waits
    // the same kind on the same token already waiting: the newer line replaces it (no stale pile);
    // two friends in the same token are two lines
    const dup = friend ? -1 : queue.findIndex(q => q.kind === ev.kind && q.mint === ev.mint); if (dup >= 0) queue.splice(dup, 1);
    if (current && rank(ev) >= rank(current)) { queue.push(ev); queue.sort(byRank); if (queue.length > 6) queue.length = 6; setQueue(); return true; }
    if (current) { queue.unshift(current); queue.sort(byRank); }
    show(ev);
    return true;
  }
  function show(ev) {
    current = ev; clearTimeout(timer); hoverPaused = false;
    document.getElementById("tip")?.classList.add("hidden");   // the sprite's tip would cover the bubble's buttons
    const stay = Math.max(STAY[ev.pri] || 5500, Math.min(20000, 2500 + ev.text.trim().split(/\s+/).length * 220));
    if (embed && bridge?.say) {   // the content script draws it in the page, outside the iframe
      bridge.say({ kind: ev.friend ? `${ev.kind} friend` : ev.kind, label: labelOf(ev.kind, ev.tag), pri: ev.pri, text: plain(ev.text).slice(0, 400), html: ev.card ? cardHtml(ev.card, ev.mint, ev.wallets) : linkWallets(takeHtml(ev.text), ev.wallets), mint: ev.mint, detail: ev.detail ? ev.detail.wallets.length : 0, stay, queued: queue.length });
      timer = setTimeout(hide, stay);
      return;
    }
    bubble.className = `fbubble hit on p${ev.pri} ${ev.kind}${ev.friend ? " friend" : ""}`;
    bubble.style.setProperty("--stay", `${stay}ms`);
    bubble.innerHTML = `<span class="q"></span><span class="k">${esc(labelOf(ev.kind, ev.tag))}</span><div class="txt">${ev.card ? cardHtml(ev.card, ev.mint, ev.wallets) : linkWallets(takeHtml(ev.text), ev.wallets)}</div>`
      + `<div class="acts">${ev.mint ? `<button data-act="good" title="Good call, learn it">👍</button><button data-act="bad" title="Wrong, note it">👎</button>${ev.detail ? `<button data-act="detail" title="The wallets of this alert, each one copyable">👛 ${ev.detail.wallets.length}</button>` : ""}<button data-act="why" title="The full card">why?</button><button data-act="ca" title="Copy the contract address (CA)">CA</button><button data-act="open" title="Open the token page">open ↗</button>` : ""}<button data-act="x" title="Close">✕</button></div><div class="fbar"><i></i></div>`;
    setQueue();
    if (ev.pri <= 2) pet.call?.();
    timer = setTimeout(hide, stay);
    setTimeout(reportHits, 30);
  }
  function hide() {
    clearTimeout(timer); current = null;
    bubble.classList.remove("on"); bridge?.sayHide?.(); setTimeout(reportHits, 30);
    if (palette.classList.contains("on")) return;   // the queue waits until the palette closes
    showNext();
  }
  // the next waiting line, after a short gap; a line that took the bubble during that gap keeps it
  // unless the waiting one outranks it
  function showNext() {
    dropStale(); const next = queue.shift(); setQueue();
    if (!next) return;
    setTimeout(() => {
      if (current && rank(next) >= rank(current)) { queue.push(next); queue.sort(byRank); setQueue(); return; }
      if (current) { queue.unshift(current); queue.sort(byRank); }
      show(next);
    }, 300);
  }
  // an alert that waited a minute and a half is history, not news: it goes to the feed only
  // (a friend's move waits ten minutes)
  function dropStale() { for (let i = queue.length - 1; i >= 0; i--) if (Date.now() - queue[i].at > (queue[i].friend ? FRIEND_STALE : 90000)) queue.splice(i, 1); }
  function setQueue() { const q = bubble.querySelector(".q"); if (q) { q.textContent = `+${queue.length}`; q.classList.toggle("on", queue.length > 0); } }
  bubble.addEventListener("mouseenter", () => { hoverPaused = true; clearTimeout(timer); bubble.classList.add("paused"); });
  bubble.addEventListener("mouseleave", () => { if (!current) return; hoverPaused = false; bubble.classList.remove("paused"); timer = setTimeout(hide, 2500); });
  bubble.addEventListener("click", e => {
    const wl = e.target.closest("[data-copy]"); if (wl) { copyWallet(wl); return; }
    const b = e.target.closest("button[data-act]"); if (!b || !current) return;
    act(b.dataset.act, current.mint);
  });
  function act(what, mint) {
    if (what === "good" || what === "bad") {
      vote(current?.line || { kind: current?.kind, tag: current?.tag, mint, text: current?.text || "" }, what === "good"); flash(what === "good" ? "👍 learned" : "👎 noted");
      const acts = !embed && current?.line ? bubble.querySelector(".acts") : null;
      if (!acts) { hide(); return; }
      acts.innerHTML = `<button data-act="explain" class="explain" title="Tell Jimo why: it becomes a lesson he keeps">EXPLAIN</button><button data-act="x" title="Close">✕</button>`;
      clearTimeout(timer); timer = setTimeout(hide, 8000); setTimeout(reportHits, 30);
    }
    else if (what === "explain") { const line = current?.line; hide(); openPalette(); openExplain(line); }
    else if (what === "detail") { const line = current?.line; hide(); openPalette(); if (line) { openDetail = line.id; renderHistory(); histEl.querySelector(`.hl[data-id="${line.id}"]`)?.scrollIntoView({ block: "nearest" }); } }
    else if (what === "why") { hide(); $("#btn-free-panel")?.click(); }
    else if (what === "ca") { if (mint) copy(mint).then(ok => flash(ok ? `CA copied · ${mint.slice(0, 6)}…${mint.slice(-4)}` : "could not copy")); }
    else if (what === "open") { if (mint) open(mint); hide(); }
    else hide();
  }
  function flash(text) { const el = bubble.querySelector(".txt"); if (el) el.innerHTML = `<b>${esc(text)}</b>`; }

  // 👍 / 👎: on an alert it tunes that kind of alert (a quieter one if the owner keeps calling it
  // noise), on a call or a take it teaches the verdict. One vote per line; the feed shows it.
  function vote(line, good) {
    if (!line || line.vote) return false;
    line.vote = good ? "good" : "bad";
    send({ type: "feedback", mint: line.mint || null, good, kind: line.kind || null, tag: line.tag || null, text: String(line.text || "").slice(0, 200) });
    if (palette.classList.contains("on")) renderHistory();
    return true;
  }

  // ---- history: the last 20 lines, by kind
  let lineIds = 0;
  function remember(kind, text, mint, tag = null, card = null, wallets = [], detail = null) {
    if (NOT_IN_FEED.has(kind)) return null;   // a remark (the market's mood): the bubble only, the bar above shows it anyway
    const friend = isFriend(tag);
    const line = { id: ++lineIds, at: Date.now(), kind, tag, friend, card, wallets, detail: detailOf(detail), pri: friend ? 0 : PRI[kind] ?? 5, text: plain(String(text)).split("\n").slice(0, 2).join(" ").slice(0, 220), mint };
    if (history[0] && history[0].text === line.text && Date.now() - history[0].at < 60000) return history[0];
    history.unshift(line); if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
    if (friend) {   // its own list: twenty friend moves survive a busy feed
      friendLines.unshift(line); if (friendLines.length > FRIEND_KEEP) friendLines.length = FRIEND_KEEP;
      if (filter !== "friend" || !palette.classList.contains("on")) { unseenFriends++; setFriendBadge(); }
    }
    if (palette.classList.contains("on")) renderHistory();
    return line;
  }
  // the "friends" tab: a count of the friend moves not seen there yet
  const friendLines = [];
  const lineById = id => history.find(l => l.id === id) || friendLines.find(l => l.id === id);
  let unseenFriends = 0;
  function setFriendBadge() {
    const b = filters?.querySelector('button[data-f="friend"] .fbadge'); if (!b) return;
    b.textContent = unseenFriends > 9 ? "9+" : String(unseenFriends); b.hidden = unseenFriends === 0;
  }
  const votable = l => l.mint || VOTE_KINDS.has(l.kind);
  const voteHtml = l => !votable(l) ? "" : `<span class="hv${l.vote ? " voted" : ""}">${l.vote && !l.explained && explainOpen !== l.id ? `<button data-explain class="explain" title="Tell Jimo why: it becomes a lesson he keeps">EXPLAIN</button>` : ""}<button data-vote="good" class="${l.vote === "good" ? "on" : ""}" title="Useful, more like this"${l.vote ? " disabled" : ""}>👍</button><button data-vote="bad" class="${l.vote === "bad" ? "on" : ""}" title="Noise, less like this"${l.vote ? " disabled" : ""}>👎</button>${l.mint ? `<button data-ca="${esc(l.mint)}" title="Copy the contract address (CA)">CA</button>` : ""}</span>`;
  // EXPLAIN: a field under the row; what the owner writes goes to the trainer model (core/voice/lessons.js)
  // and comes back as the lesson Jimo keeps, shown on the row
  let explainOpen = null, renderLater = false;
  const drafts = new Map(), explainState = new Map();
  const explainHtml = l => l.explained ? `<div class="lsn" title="${esc([l.explained.note, ...(l.explained.effects || [])].join(" · "))}">📚 ${esc(l.explained.lesson || "noted")}</div>`
    : explainOpen === l.id ? `<div class="xpl"><textarea maxlength="1000" placeholder="Why was it ${l.vote === "good" ? "right" : "wrong"}? Any language. Enter sends, Esc closes.">${esc(drafts.get(l.id) || "")}</textarea><div class="xb"><span class="xs">${esc(explainState.get(l.id) || "")}</span><button data-xcancel title="Close">✕</button><button data-xsend class="explain">TEACH</button></div></div>` : "";
  function openExplain(line) {
    if (!line) return;
    explainOpen = line.id; renderHistory();
    const ta = histEl.querySelector(".xpl textarea"); if (ta) { ta.focus(); ta.scrollIntoView({ block: "nearest" }); }
  }
  function closeExplain() { explainOpen = null; renderLater = false; renderHistory(); }
  async function teach(line) {
    const ta = histEl.querySelector(".xpl textarea"), st = histEl.querySelector(".xpl .xs");
    const note = (ta?.value || "").trim(); if (!note) { ta?.focus(); return; }
    explainState.set(line.id, "teaching Jimo…"); if (st) st.textContent = "teaching Jimo…"; if (ta) ta.disabled = true;
    const r = await send({ type: "explain", mint: line.mint || null, kind: line.kind, tag: line.tag || null, good: line.vote === "good", text: line.text, card: line.card || null, note });
    if (r?.ok) { line.explained = { note, lesson: r.lesson, effects: Array.isArray(r.effects) ? r.effects : [] }; drafts.delete(line.id); explainState.delete(line.id); closeExplain(); return; }
    explainState.set(line.id, r?.error || "Jimo did not answer: try again");
    const ta2 = histEl.querySelector(".xpl textarea"), st2 = histEl.querySelector(".xpl .xs");
    if (ta2) { ta2.disabled = false; ta2.focus(); } if (st2) st2.textContent = explainState.get(line.id);
  }
  // ---- WALLET DISCOVERY: the card's "wallets" tab. The good wallets Jimo found on the tokens it
  // watched (newest first), then the flagged ones with one short why, so the owner sees what was
  // filtered out. Green for good, red for flagged, the rest neutral. The badge counts new names.
  const DISC_SEEN = "jimo.discSeen";
  let discView = null, discAsked = 0, discSeenAt = 0;
  try { discSeenAt = Number(localStorage.getItem(DISC_SEEN)) || 0; } catch { /* no storage */ }
  function askDiscovery() { discAsked = Date.now(); Promise.resolve(send({ type: "discovery" })).then(r => { if (r?.ok) renderDiscovery(r.feed); }).catch(() => {}); }
  function setDiscBadge() {
    const b = filters?.querySelector('button[data-f="wallets"] .fbadge'); if (!b) return;
    const n = discView?.on ? (discView.good || []).filter(w => (w.at || 0) > discSeenAt).length : 0;
    b.textContent = n > 9 ? "9+" : String(n); b.hidden = n === 0;
  }
  function markDiscSeen() {
    const last = Math.max(0, ...(discView?.good || []).map(w => w.at || 0));
    if (last > discSeenAt) { discSeenAt = last; try { localStorage.setItem(DISC_SEEN, String(last)); } catch { /* no storage */ } }
  }
  function renderDiscovery(feed) {
    if (feed && typeof feed === "object") discView = feed;
    if (filter === "wallets" && palette.classList.contains("on")) renderHistory(); else setDiscBadge();
  }
  const discSol = v => `${v >= 0 ? "+" : "−"}${Math.abs(v) >= 10 ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(2)}`;
  const discPct = v => (v == null ? "" : ` (${v >= 0 ? "+" : "−"}${Math.round(Math.abs(v) * 100)}%)`);
  const discAgo = t => { if (!t) return ""; const m = (Date.now() - t) / 60000; return m < 60 ? `${Math.max(1, Math.round(m))}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
  function discRow(w, flagged) {
    const name = w.name || `${w.address.slice(0, 4)}…${w.address.slice(-4)}`;
    const nums = [w.pnlSol != null ? `<b>${discSol(w.pnlSol)} SOL</b>${discPct(w.pnlPct)}` : null, w.winRate != null ? `win ${Math.round(w.winRate * 100)}%${w.closed ? ` of ${w.closed}` : ""}` : null, w.tokens ? `${w.tokens} token${w.tokens > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ");
    const syms = (w.symbols || []).slice(0, 4).map(s => `$${esc(s)}`).join(" ");
    return `<div class="dwr ${flagged ? "flag" : "good"}"><div class="dwh"><span class="dk">${esc(w.label || w.class || "")}</span><span class="wl" data-copy="${esc(w.address)}" title="Copy ${esc(w.address)}">${esc(name)}</span><span class="t" title="last seen on the tape">${discAgo(w.lastSeen)}</span></div>`
      + `<div class="dwn">${nums || "no closed position yet"}${syms ? ` · <span class="dsym">${syms}</span>` : ""}</div>${flagged && w.why ? `<div class="dwy">${esc(w.why)}</div>` : ""}</div>`;
  }
  function discoveryHtml() {
    if (!discView) { if (Date.now() - discAsked > 5000) askDiscovery(); return `<div class="muted">reading the wallet book…</div>`; }
    if (!discView.on) return `<div class="muted">Wallet Discovery is off · ⚙</div>`;
    const good = discView.good || [], flagged = discView.flagged || [], h = discView.header || {};
    if (!good.length && !flagged.length) return `<div class="muted">watching the tape of the tokens you open…</div>`;
    const head = `<div class="dfh">named ${h.named || 0} · ${h.judged ? `${h.still} of ${h.judged} still printing` : "too early to judge"}</div>`;
    return `<div class="dfeed">${head}${good.map(w => discRow(w, false)).join("") || `<div class="muted">no good wallet yet: it takes a high PnL and a high win rate, both</div>`}${flagged.length ? `<div class="dsep">flagged</div>${flagged.map(w => discRow(w, true)).join("")}` : ""}</div>`;
  }
  let filter = "all";
  function renderHistory() {
    if (explainOpen != null && document.activeElement?.matches?.(".xpl textarea")) { renderLater = true; return; }
    if (filter === "wallets") { histEl.innerHTML = discoveryHtml(); markDiscSeen(); setDiscBadge(); return; }
    // friend moves show in "all" and in their own tab, not among the alerts and calls
    const rows = filter === "friend" ? friendLines : history.filter(l => filter === "all" ? l.pri <= 4 : l.friend ? false : filter === "alert" ? l.pri <= 1 : filter === "call" ? l.pri <= 3 && l.pri >= 2 : l.pri === 4);
    if (filter === "friend" && unseenFriends) { unseenFriends = 0; setFriendBadge(); }
    histEl.innerHTML = rows.length ? rows.map(l => {
      const sym = l.mint ? symbolOf(l.mint) : null;
      const lead = sym ? `$${sym} · `.toLowerCase() : null;
      const text = lead && l.text.toLowerCase().startsWith(lead) ? l.text.slice(lead.length) : l.text;
      return `<div class="hl p${l.pri}${l.friend ? " friend" : ""}${l.vote ? ` voted-${l.vote}` : ""}${l.card ? " carded" : ""}" data-id="${l.id}" ${l.mint ? `data-mint="${esc(l.mint)}"` : ""}>`
        + `<div class="hh"><span class="k">${esc(labelOf(l.kind, l.tag))}</span>${l.detail ? `<span class="dchip" title="Click the alert: its wallets">👛 ${l.detail.wallets.length}</span>` : ""}${sym ? `<b class="sym" title="Click the row: open the token page">$${esc(sym)}</b>` : ""}<span class="t">${new Date(l.at).toTimeString().slice(0, 5)}</span>${voteHtml(l)}</div>`
        + `<div class="x">${l.card ? cardHtml(l.card, null, l.wallets) : linkWallets(esc(text), l.wallets)}</div>${openDetail === l.id ? detailHtml(l) : ""}${explainHtml(l)}</div>`;
    }).join("") : filter === "friend" ? `<div class="muted">No friend move yet. Jimo calls the moment one buys. <button class="fr-add" data-open-friends>🤝 track friends</button></div>`
      : `<div class="muted">Nothing yet. Hover a card.</div>`;
  }
  // An alert that names a group of wallets (side wallets buying before a main one...) opens a small
  // card under it: each wallet with its role and its share, and a button that copies its address.
  let openDetail = null;
  function detailOf(d) {
    if (!d || !Array.isArray(d.wallets)) return null;
    const wallets = d.wallets.filter(w => w && B58.test(w.address || "")).slice(0, 12);
    return wallets.length ? { title: String(d.title || "Wallets"), wallets } : null;
  }
  function detailHtml(l) {
    const d = l.detail; if (!d) return "";
    return `<div class="dcard"><div class="dh"><span>${esc(d.title)}</span><button data-dclose title="Close">✕</button></div>`
      + d.wallets.map(w => `<div class="dw"><span class="dr ${w.role === "main" ? "main" : "side"}">${w.role === "main" ? "MAIN" : "SIDE"}</span><span class="da" title="${esc(w.address)}">${esc(w.label && w.role === "main" ? `${w.label} · ` : "")}${esc(w.address.slice(0, 4))}…${esc(w.address.slice(-4))}</span>${w.pct != null ? `<span class="dp">${esc(String(w.pct))}%</span>` : "<span class=\"dp\"></span>"}<button class="dc" data-copy="${esc(w.address)}" title="Copy ${esc(w.address)}">COPY</button></div>`).join("")
      + `${l.mint ? `<button class="dopen" data-open-token>open the token ↗</button>` : ""}</div>`;
  }
  // An alert card: the title, then up to four numbers coloured by how bad they are (r / y / g),
  // then at most one short line. Game-like: chips, not sentences.
  function cardHtml(c, mint, wallets = []) {
    const sym = mint ? symbolOf(mint) : null;
    const stats = (c.stats || []).slice(0, 4).map(s => `<span class="st ${esc(s.tone || "")}"><i>${esc(s.k)}</i><b>${esc(s.v)}</b></span>`).join("");
    const head = linkWallets(esc(c.head || ""), wallets), line = c.line ? linkWallets(esc(c.line), wallets) : "";
    const rest = (wallets || []).filter(w => !head.includes(`data-copy="${w.address}"`) && !line.includes(`data-copy="${w.address}"`)).map(w => chip(w, true)).join("");
    return `<div class="acard"><div class="ah">${sym ? `<b class="sym">$${esc(sym)}</b> ` : ""}${head}${c.badge ? ` <span class="ab ${esc(c.badge)}" title="${esc(c.why || "")}">${esc(c.badge)}</span>` : ""}</div>${stats || rest ? `<div class="as">${stats}${rest}</div>` : ""}${line ? `<div class="al">${line}</div>` : ""}</div>`;
  }
  // A wallet named in a line, abbreviated ("HLnp…") or by its name: a chip that copies the whole address
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  function walletsOf(card, extra = []) {
    const out = new Map();
    for (const w of card?.wallets || []) if (w?.address && B58.test(w.address)) out.set(w.address, { text: String(w.text || `${w.address.slice(0, 4)}…`), address: w.address, role: w.role || null });
    for (const a of extra || []) if (a && B58.test(a) && !out.has(a)) out.set(a, { text: `${a.slice(0, 4)}…`, address: a, role: null });
    return [...out.values()];
  }
  const chip = (w, icon = false) => `<span class="wl" data-copy="${esc(w.address)}" title="Copy ${esc(w.address.slice(0, 6))}…${esc(w.address.slice(-5))}${w.role ? ` · ${esc(w.role)}` : ""}">${icon ? "👛 " : ""}${esc(w.text)}</span>`;
  function linkWallets(html, wallets) {
    let out = String(html || "");
    for (const w of [...(wallets || [])].sort((x, y) => y.text.length - x.text.length)) {
      const t = esc(w.text); if (!t || out.includes(`data-copy="${w.address}"`)) continue;
      const i = out.indexOf(t); if (i < 0) continue;
      out = out.slice(0, i) + chip(w) + out.slice(i + t.length);
    }
    return out;
  }
  async function copyWallet(el) {
    const ok = await copy(el.dataset.copy);
    el.classList.add(ok ? "copied" : "failed"); const was = el.innerHTML; el.textContent = ok ? "✓ copied" : "✕ no copy";
    setTimeout(() => { el.classList.remove("copied", "failed"); el.innerHTML = was; }, 900);
  }
  filters?.addEventListener("click", e => { const b = e.target.closest("button[data-f]"); if (!b) return; filter = b.dataset.f; for (const x of filters.querySelectorAll("button")) x.classList.toggle("on", x === b); if (filter === "wallets") askDiscovery(); renderHistory(); });
  histEl?.addEventListener("input", e => { if (e.target.matches?.(".xpl textarea") && explainOpen != null) drafts.set(explainOpen, e.target.value); });
  histEl?.addEventListener("keydown", e => {
    if (!e.target.matches?.(".xpl textarea")) return;
    const line = lineById(explainOpen);
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (line) teach(line); }
    else if (e.key === "Escape") { e.preventDefault(); closeExplain(); }
  });
  histEl?.addEventListener("focusout", () => setTimeout(() => { if (renderLater && !document.activeElement?.matches?.(".xpl textarea")) { renderLater = false; renderHistory(); } }, 0));
  // a row: its buttons vote or copy the CA; anywhere else on it opens the token it is about
  histEl?.addEventListener("click", e => {
    if (e.target.closest("[data-open-friends]")) { openFriends(); return; }
    const dc = e.target.closest(".dfeed [data-copy]"); if (dc) { copyWallet(dc); return; }   // a discovered wallet: its address
    const row = e.target.closest(".hl[data-id]"); if (!row) return;
    const line = lineById(Number(row.dataset.id));
    const wl = e.target.closest("[data-copy]"); if (wl) { copyWallet(wl); return; }
    if (e.target.closest(".xpl")) { if (e.target.closest("[data-xsend]")) teach(line); else if (e.target.closest("[data-xcancel]")) closeExplain(); return; }
    if (e.target.closest("[data-explain]")) { openExplain(line); return; }
    if (e.target.closest(".lsn")) return;
    const v = e.target.closest("button[data-vote]"); if (v) { if (line) vote(line, v.dataset.vote === "good"); return; }
    const ca = e.target.closest("button[data-ca]"); if (ca) { copy(ca.dataset.ca).then(ok => { ca.textContent = ok ? "✓" : "✕"; setTimeout(() => { ca.textContent = "CA"; }, 900); }); return; }
    if (e.target.closest("[data-dclose]")) { openDetail = null; renderHistory(); return; }
    if (e.target.closest("[data-open-token]")) { if (line?.mint) open(line.mint); return; }
    if (e.target.closest(".dcard")) return;
    if (line?.detail) { openDetail = openDetail === line.id ? null : line.id; renderHistory(); return; }   // its wallets first; the token is one button away
    if (!row.dataset.mint) return;
    open(row.dataset.mint); row.classList.add("copied"); setTimeout(() => row.classList.remove("copied"), 600);
  });

  // ---- TRACK FRIENDS: the owner's friends, each with his wallet and the market-cap band of the
  // tokens he wants a call on (core/trades/friends.js does the watching and the anti-spam)
  let friendsView = { friends: [], live: false }, editing = null, removeArm = null;
  const BANDS = { any: [null, null], small: [null, 100000], mid: [100000, 1000000], big: [1000000, null] };
  const money = v => (v == null ? null : v >= 1e9 ? `$${+(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);
  const parseMoney = t => { const m = String(t || "").trim().toLowerCase().replace(/[$,\s]/g, "").match(/^(\d+(?:\.\d+)?)([kmb])?$/); return m ? Math.round(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1)) : null; };
  const bandText = f => (f.mcapMin == null && f.mcapMax == null ? "any mcap" : f.mcapMin == null ? `under ${money(f.mcapMax)}` : f.mcapMax == null ? `over ${money(f.mcapMin)}` : `${money(f.mcapMin)} – ${money(f.mcapMax)}`);
  const hue = a => [...String(a)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const agoTxt = at => { const m = Math.max(0, Math.round((Date.now() - at) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
  function renderFriends(v) {
    if (v) friendsView = v;
    if (!friendsEl) return;
    const live = $("#fp-live"); if (live) { live.textContent = friendsView.live ? "● LIVE" : "○ POLL"; live.className = `fp-live ${friendsView.live ? "on" : ""}`; live.title = friendsView.live ? "Watching on the chain's live socket" : "The live socket is down or nobody is tracked: checking once a minute"; }
    const list = $("#fp-list"); if (!list) return;
    const fr = friendsView.friends || [];
    list.innerHTML = fr.length ? fr.map(f => {
      const h = hue(f.address), last = f.last ? `${f.last.kind === "buy" ? "bought" : "sold"} $${esc(f.last.symbol || "?")}${f.last.sol != null ? ` · ${f.last.sol} SOL` : ""}${f.last.mcapUsd ? ` · ${money(f.last.mcapUsd)}` : ""} · ${agoTxt(f.last.at)}` : "no move seen yet";
      return `<div class="fr${f.on === false ? " off" : ""}${editing === f.id ? " editing" : ""}" data-fid="${esc(f.id)}">
        <div class="fr-av" style="background:linear-gradient(135deg,hsl(${h} 80% 62%),hsl(${(h + 70) % 360} 75% 45%))">${esc((f.name || "?").charAt(0).toUpperCase())}</div>
        <div class="fr-main"><div class="fr-name">${esc(f.name)}</div><div class="fr-meta"><span class="wl" data-copy="${esc(f.address)}" title="Copy ${esc(f.address.slice(0, 6))}…${esc(f.address.slice(-5))}">${esc(f.address.slice(0, 4))}…${esc(f.address.slice(-4))}</span><span class="fr-band">${esc(bandText(f))}</span></div><div class="fr-last ${f.last?.kind || ""}">${last}</div></div>
        <div class="fr-act"><label class="fr-tog" title="${f.on === false ? "Paused: turn on" : "On: turn off"}"><input type="checkbox" data-ftoggle ${f.on === false ? "" : "checked"}><i></i></label><button data-fedit title="Edit">✎</button><button data-fdel class="${removeArm === f.id ? "armed" : ""}" title="${removeArm === f.id ? "Click again to remove" : "Remove"}">${removeArm === f.id ? "SURE?" : "🗑"}</button></div>
      </div>`;
    }).join("") : `<div class="fp-empty">No friend yet. Add one below: Jimo calls the moment he buys.</div>`;
    setTimeout(reportHits, 30);
  }
  function setBand(min, max, chip) {
    const form = $("#fp-add"); if (!form) return;
    form.mcapMin.value = min == null ? "" : money(min).replace("$", "").toLowerCase(); form.mcapMax.value = max == null ? "" : money(max).replace("$", "").toLowerCase();
    for (const b of form.querySelectorAll("[data-band]")) b.classList.toggle("on", b.dataset.band === chip);
  }
  function resetForm() {
    editing = null; const form = $("#fp-add"); if (!form) return;
    form.reset(); setBand(null, null, "any"); $("#fp-sub").textContent = "ADD A FRIEND"; $("#fp-go").textContent = "ADD FRIEND"; $("#fp-cancel").hidden = true; $("#fp-err").textContent = "";
  }
  async function openFriends() {
    closePalette(); hide(); resetForm();
    friendsEl.classList.add("on"); renderFriends();
    bridge?.size?.(embed ? { w: 380, h: 700 } : null);
    setTimeout(reportHits, 30);
    const r = await send({ type: "friends" }); if (r?.ok) renderFriends(r);
    setTimeout(() => $("#fp-add")?.friend?.focus(), 60);
  }
  function closeFriends() {
    if (!friendsEl?.classList.contains("on")) return;
    friendsEl.classList.remove("on"); removeArm = null; bridge?.size?.(embed ? { w: 290, h: 170 } : null); setTimeout(reportHits, 30);
    if (!current && queue.length) { dropStale(); const next = queue.shift(); setQueue(); setTimeout(() => show(next), 300); }
  }
  $("#fq-friends")?.addEventListener("click", openFriends);
  $("#fp-x")?.addEventListener("click", closeFriends);
  $("#fp-cancel")?.addEventListener("click", () => { resetForm(); renderFriends(); });
  friendsEl?.addEventListener("click", async e => {
    const wl = e.target.closest("[data-copy]"); if (wl) { copyWallet(wl); return; }
    const chipB = e.target.closest("[data-band]"); if (chipB) { const [mn, mx] = BANDS[chipB.dataset.band]; setBand(mn, mx, chipB.dataset.band); return; }
    const card = e.target.closest(".fr[data-fid]"); if (!card) return;
    const f = (friendsView.friends || []).find(x => x.id === card.dataset.fid); if (!f) return;
    if (e.target.closest("[data-fedit]")) {
      editing = f.id; const form = $("#fp-add"); form.friend.value = f.name; form.address.value = f.address;
      const chip = Object.entries(BANDS).find(([, [mn, mx]]) => mn === f.mcapMin && mx === f.mcapMax)?.[0] || null; setBand(f.mcapMin, f.mcapMax, chip);
      $("#fp-sub").textContent = `EDIT ${f.name.toUpperCase()}`; $("#fp-go").textContent = "SAVE"; $("#fp-cancel").hidden = false; renderFriends(); form.friend.focus(); return;
    }
    if (e.target.closest("[data-fdel]")) {
      if (removeArm !== f.id) { removeArm = f.id; renderFriends(); setTimeout(() => { if (removeArm === f.id) { removeArm = null; renderFriends(); } }, 3000); return; }
      removeArm = null; const r = await send({ type: "friend_remove", friendId: f.id }); if (r?.ok) { if (editing === f.id) resetForm(); renderFriends(r); } return;
    }
  });
  friendsEl?.addEventListener("change", async e => {
    const t = e.target.closest("[data-ftoggle]"); if (!t) return;
    const f = (friendsView.friends || []).find(x => x.id === t.closest(".fr")?.dataset.fid); if (!f) return;
    const r = await send({ type: "friend_save", friendId: f.id, name: f.name, address: f.address, mcapMin: f.mcapMin, mcapMax: f.mcapMax, on: t.checked }); if (r?.ok) renderFriends(r);
  });
  $("#fp-add")?.addEventListener("input", e => { if (e.target.name === "mcapMin" || e.target.name === "mcapMax") { for (const b of $("#fp-add").querySelectorAll("[data-band]")) b.classList.remove("on"); } });
  $("#fp-add")?.addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target, err = $("#fp-err");
    const mn = form.mcapMin.value.trim() ? parseMoney(form.mcapMin.value) : null, mx = form.mcapMax.value.trim() ? parseMoney(form.mcapMax.value) : null;
    if ((form.mcapMin.value.trim() && mn == null) || (form.mcapMax.value.trim() && mx == null)) { err.textContent = "Market cap like 10k, 250k or 1.5m."; return; }
    err.textContent = "";
    const r = await send({ type: "friend_save", friendId: editing || undefined, name: form.friend.value, address: form.address.value, mcapMin: mn, mcapMax: mx });
    if (!r?.ok) { err.textContent = r?.error || "Jimo did not answer."; return; }
    resetForm(); renderFriends(r); pet.joy?.();
  });
  document.addEventListener("pointerdown", e => { if (!on || !friendsEl?.classList.contains("on")) return; if (!friendsEl.contains(e.target) && !petWrap.contains(e.target)) closeFriends(); });

  // ---- the palette
  function togglePalette() { if (palette.classList.contains("on")) closePalette(); else openPalette(); }
  // The card hangs above Jimo, pinned at its bottom right, so it is resized from its top-left
  // grip: drag up / left to grow, down / right to shrink (the browser's own grip sat in the
  // pinned corner and could only shrink it). The size is kept, always clamped to what fits, so a
  // card can never get stuck too small. Double-click on the grip: the default size.
  const PAL_MIN = { w: 280, h: 410 }, PAL_DEFAULT = { w: 340, h: 440 };
  const EMBED_PAD = { w: 8, h: 162 };   // the frame around the card in the extension (Jimo below it)
  const palMax = () => embed ? { w: 640, h: 860 } : { w: Math.max(PAL_MIN.w, innerWidth - 24), h: Math.max(PAL_MIN.h, innerHeight - 172) };
  const clampSize = s => { const m = palMax(); return { w: Math.round(Math.min(m.w, Math.max(PAL_MIN.w, s?.w || PAL_DEFAULT.w))), h: Math.round(Math.min(m.h, Math.max(PAL_MIN.h, s?.h || PAL_DEFAULT.h))) }; };
  let palSize = (() => { try { return clampSize(JSON.parse(localStorage.getItem("jimo.paletteSize") || "null")); } catch { return clampSize(null); } })();
  function applySize(s, { keep = false } = {}) {
    palSize = clampSize(s);
    palette.style.width = `${palSize.w}px`; palette.style.height = `${palSize.h}px`;
    if (embed && palette.classList.contains("on")) bridge?.size?.({ w: palSize.w + EMBED_PAD.w, h: palSize.h + EMBED_PAD.h });
    if (keep) { try { localStorage.setItem("jimo.paletteSize", JSON.stringify(palSize)); } catch { /* no storage */ } }
    setTimeout(reportHits, 30);
  }
  const grip = document.createElement("div");
  grip.className = "pgrip"; grip.title = "Drag: resize · double-click: default size";
  palette.appendChild(grip);
  let rs = null;
  grip.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId); rs = { x: e.screenX, y: e.screenY, w: palSize.w, h: palSize.h }; palette.classList.add("resizing"); });
  grip.addEventListener("pointermove", e => { if (!rs) return; if (!(e.buttons & 1)) return endResize();   // the release was lost (the window went click-through)
    applySize({ w: rs.w - (e.screenX - rs.x), h: rs.h - (e.screenY - rs.y) }); });
  const endResize = () => { if (!rs) return; rs = null; palette.classList.remove("resizing"); applySize(palSize, { keep: true }); };
  grip.addEventListener("pointerup", endResize); grip.addEventListener("pointercancel", endResize);
  grip.addEventListener("dblclick", e => { e.stopPropagation(); applySize(PAL_DEFAULT, { keep: true }); });
  addEventListener("resize", () => { if (palette.classList.contains("on") && !embed) applySize(palSize); });
  function openPalette() {
    palette.classList.add("on"); hide(); renderPalette(); renderHistory(); if (!discView && Date.now() - discAsked > 60000) askDiscovery();   // the wallets badge, fresh
    if (embed) bridge?.size?.({ w: palSize.w + EMBED_PAD.w, h: palSize.h + EMBED_PAD.h }); else bridge?.size?.(null);
    applySize(palSize);
    setTimeout(() => $("#fask")?.focus(), 50);
  }
  function closePalette() {
    if (!palette.classList.contains("on")) return;
    palette.classList.remove("on"); bridge?.size?.(embed ? { w: 290, h: 170 } : null); setTimeout(reportHits, 30);
    if (!current && queue.length) showNext();   // what waited while the palette was open
  }
  document.addEventListener("pointerdown", e => { if (!on || !palette.classList.contains("on")) return; if (!palette.contains(e.target) && !petWrap.contains(e.target)) closePalette(); });
  function renderPalette() {
    const s = getState() || {}; const n = s.needs || {}; const e = s.evolution || {};
    for (const el of palette.querySelectorAll(".pn")) { const k = el.dataset.need; const v = Math.min(1, n[k] || 0); el.querySelector("b").style.width = `${Math.round(v * 100)}%`; el.classList.toggle("high", v > 0.7); }
    const who = palette.querySelector(".who"); if (who) who.textContent = `${e.stage?.name || "Jimo"} · lv ${e.level || 1} · ${Math.round(e.xp || 0)} xp${s.needs?.asleep ? " · 😴" : s.powered === false ? " · off" : ""}`;
    const fm = getFocus(); const hs = $("#fq-hardscan"); if (hs) { hs.disabled = !fm?.mint; hs.title = fm?.mint ? `Hardscan $${fm.ticker || fm.symbol || "?"}` : "Open a token page first"; }
    if (s.settings && "tradeMode" in s.settings) tradeMode = !!s.settings.tradeMode;
    const tm = $("#ftrade"); if (tm) tm.checked = tradeMode;
  }
  $("#fask")?.addEventListener("keydown", async e => {
    if (e.key !== "Enter") return;
    const q = e.target.value.trim(); if (!q) return; e.target.value = "";
    closePalette(); speak({ kind: "chat", text: /[1-9A-HJ-NP-Za-km-z]{32,44}|\$[A-Za-z]|wallet|carteira/i.test(q) ? "🔎 reading the chain…" : "…" });
    const r = await send({ type: "ask", text: q });
    hide(); speak({ kind: "chat", text: r?.text || r?.error || "No voice right now." });
  });
  $("#fq-hardscan")?.addEventListener("click", () => { const fm = getFocus(); if (fm?.mint) { send({ type: "hardscan", mint: fm.mint }); pet.call?.(); closePalette(); } });
  $("#fq-stroke")?.addEventListener("click", () => { send({ type: "stroke" }); pet.petted?.(); });
  $("#fq-sleep")?.addEventListener("click", () => { send({ type: getState()?.needs?.asleep ? "wake" : "sleep" }); closePalette(); });
  $("#btn-free-panel")?.addEventListener("click", () => { closePalette(); leave(); });
  $("#ftrade")?.addEventListener("change", e => { tradeMode = e.target.checked; const s = getState(); if (s?.settings) s.settings.tradeMode = tradeMode; send({ type: "settings_set", key: "tradeMode", value: tradeMode }); });

  // messages from the content script (embed): a bubble action taken in the page
  window.addEventListener("message", e => {
    const m = e.data; if (!m || typeof m !== "object") return;
    if (m.type === "jimo:act") act(m.act, m.mint);
    if (m.type === "jimo:toggle-palette") togglePalette();
    if (m.type === "jimo:hide") hide();
  });

  // ---- the hardscan card: its own static feed, apart from the bubbles. It opens when a
  // hardscan starts, collects its progress lines and the report, and stays until closed.
  let hard = null;
  function hardscan(type, d) {
    if (!on) return false;
    if (type === "hardscan_started" || !hard || hard.mint !== d.mint) hard = { mint: d.mint, symbol: d.symbol || hard?.symbol || symbolOf(d.mint) || "?", lines: [], report: null, failed: null, at: Date.now() };
    if (type === "hardscan_started") hard.lines.push(`deep chain read, then the swarm on ${d.provider || "the voice"}…`);
    if (type === "hardscan_progress" && d.text) { hard.lines.push(d.text); if (hard.lines.length > 12) hard.lines.shift(); }
    if (type === "hardscan_failed") hard.failed = d.error || "failed";
    if (type === "hardscan") { hard.symbol = d.symbol || hard.symbol; hard.report = d.swarm?.report || null; hard.curve = d.swarm?.curve || []; hard.cached = !!d.cached; }
    renderHard();
    if (embed && !palette.classList.contains("on")) bridge?.size?.({ w: 360, h: 540 });
    return true;
  }
  function renderHard() {
    // the overlay: the card lives in its own window (movable, resizable, locked to Jimo or free)
    if (!embed && window.jimoOverlay?.card) {
      hardEl.classList.add("hidden");
      if (!hard) { window.jimoOverlay.card.hide(); return; }
      window.jimoOverlay.card.show({ mint: hard.mint, symbol: hard.symbol, lines: hard.lines, report: hard.report, failed: hard.failed, curve: hard.curve || [], cached: !!hard.cached, url: tokenUrl(siteNow(), hard.mint) });
      return;
    }
    if (!hard) { hardEl.classList.add("hidden"); return; }
    hardEl.innerHTML = hardHtml({ ...hard, url: tokenUrl(siteNow(), hard.mint) }, esc);
    hardEl.classList.remove("hidden");
    setTimeout(reportHits, 30);
  }
  window.jimoOverlay?.card?.onClosed?.(() => { hard = null; });
  hardEl?.addEventListener("click", e => {
    if (e.target.closest(".hx")) { hard = null; renderHard(); setTimeout(reportHits, 30); if (embed && !palette.classList.contains("on")) bridge?.size?.({ w: 290, h: 170 }); return; }
    const b = e.target.closest("button[data-hact]"); if (!b || !hard) return;
    if (b.dataset.hact === "ca") copy(hard.mint);
    if (b.dataset.hact === "open") open(hard.mint);
  });

  // a change from the panel's ⚙ tab
  function syncTrade(v) { if (v == null) return; tradeMode = !!v; const tm = $("#ftrade"); if (tm) tm.checked = tradeMode; }
  // A friend bought: Jimo shouts it into a microphone, the words pop next to him in his colours
  // ("FEAR BOUGHT $PENG @ $48K MCAP"). The card still comes in the bubble; this is the show.
  let shoutEl = null, shoutTimer = null;
  function shout({ name, symbol, mcap }) {
    pet.shout?.(4200);
    if (embed || !root) return;   // the extension's frame is too small for the banner: the sprite shouts alone
    shoutEl?.remove(); clearTimeout(shoutTimer);
    shoutEl = document.createElement("div"); shoutEl.className = "shout";
    shoutEl.innerHTML = `<div class="sh1">${esc(String(name || "A FRIEND").toUpperCase())} BOUGHT</div><div class="sh2">$${esc(String(symbol || "?").toUpperCase())}</div>${mcap ? `<div class="sh3">@ ${esc(mcap)} MCAP</div>` : ""}`;
    root.appendChild(shoutEl);
    shoutTimer = setTimeout(() => { shoutEl?.classList.add("out"); setTimeout(() => { shoutEl?.remove(); shoutEl = null; }, 450); }, 4000);
  }
  return { enter, leave, speak, renderPalette, hardscan, syncTrade, renderFriends, renderDiscovery, shout, get on() { return on; } };
}
