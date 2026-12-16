// Jimo's eyes. Runs inside your own logged-in Axiom / GMGN / Padre tab and reads the screen.
//
// The main gesture is the mouse: the row under your cursor is read at once (every address in
// it: mint, pair, bonding curve; the core works out which is which), sent to the local core
// with top priority, and the verdict lands in a tooltip by the cursor and in the overlay.
// While the Pulse / Trenches / new pairs page is on screen, the rows in view are indexed too,
// so a hover usually finds the verdict already waiting, and every row gets its tag: the call,
// the phase and the conviction the playbook gave it. Nothing leaves the machine: 127.0.0.1:8787.
//
// Cost inside the trading tab is the thing to watch: the page re-renders many times a second.
// So: no outerHTML serialisation (attributes and text are read directly), every row lookup is
// cached per element, our own writes (badges, the widget) never trigger our own observer, and
// nothing runs while the tab is hidden.
(() => {
  const CORE = "http://127.0.0.1:8787";
  const SITE = /gmgn\.ai$/.test(location.hostname) ? "gmgn" : /padre\.gg$/.test(location.hostname) ? "padre" : "axiom";
  const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
  const NOT_IDS = new Set(["So11111111111111111111111111111111111111112", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "11111111111111111111111111111111"]);
  const seen = new Map();     // id -> last reported at
  const verdicts = new Map(); // id (mint or pair) -> verdict
  let ws = null, lastPage = null, lastReport = 0, hoverIds = [], hoverRow = null, hoverAt = 0;
  const HEARTBEAT_MS = 8000, SCAN_GAP_MS = 1200, CACHE_MS = 1500;

  // ---------------------------------------------------------------- reading addresses
  const idsIn = s => { const out = []; for (const m of String(s || "").match(B58) || []) if (!NOT_IDS.has(m) && !out.includes(m)) out.push(m); return out; };
  // every address a row carries, the most likely first: links and data attributes, then the
  // picture's address (Axiom names a card's image after its mint), then any text. Cached per
  // element for a moment: the same row is asked by the scan, the hover and the paint.
  const idsCache = new WeakMap();
  function idsOf(el) {
    if (!el) return [];
    const hit = idsCache.get(el); const now = performance.now();
    if (hit && now - hit.at < CACHE_MS) return hit.ids;
    const strong = [], pics = [];
    for (const a of el.querySelectorAll("a[href], [data-mint], [data-address], [data-token], [data-pair], [data-ca], img[src]")) {
      if (a.tagName === "IMG") { for (const id of idsIn(a.getAttribute("src"))) if (!pics.includes(id)) pics.push(id); continue; }
      for (const v of [a.getAttribute("href"), a.dataset?.mint, a.dataset?.address, a.dataset?.token, a.dataset?.pair, a.dataset?.ca]) for (const id of idsIn(v)) if (!strong.includes(id)) strong.push(id);
    }
    if (el.tagName === "A") for (const id of idsIn(el.getAttribute("href"))) if (!strong.includes(id)) strong.push(id);
    const text = el.textContent; const inText = text && text.length < 20000 ? idsIn(text) : [];
    const all = [...new Set([...strong, ...pics, ...inText])];
    const ids = [...new Set([...all.filter(x => /pump$|bonk$/.test(x)), ...all])];
    idsCache.set(el, { at: now, ids });
    return ids;
  }
  function onScreen(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }
  // the row around an element: climb until the box looks like a list row (wide, not tall)
  const rowCache = new WeakMap();
  function rowOf(el) {
    if (!el) return null;
    const hit = rowCache.get(el); const now = performance.now();
    if (hit && now - hit.at < CACHE_MS && (hit.row === null || hit.row.isConnected)) return hit.row;
    let node = el, best = null;
    for (let i = 0; node && i < 12 && node !== document.body; i++, node = node.parentElement) {
      const r = node.getBoundingClientRect();
      if (r.height > 260) break;
      if (r.width >= 200 && r.height >= 28 && idsOf(node).length) { best = node; if (r.height >= 44) break; }
    }
    rowCache.set(el, { at: now, row: best });
    return best;
  }
  // the row's name and ticker, best effort
  function labelOf(row) {
    if (!row) return {};
    const addressLike = t => /[1-9A-HJ-NP-Za-km-z]{32,}/.test(t) || /…|\.\.\./.test(t) || /^[1-9A-HJ-NP-Za-km-z]{3,8}(pump|bonk)$/i.test(t) || /^[1-9A-HJ-NP-Za-km-z]{4,8}[._-]{1,3}[1-9A-HJ-NP-Za-km-z]{3,8}$/.test(t);
    const texts = [];
    for (const e of row.querySelectorAll("span, div, p, b, strong, h3, h4")) {
      if (e.childElementCount !== 0 || e.classList.contains("jimo-badge")) continue;
      const t = e.textContent.trim();
      if (!t || t.length > 24 || /^[\d.$%kKmMbB,+\-\s:/]+$/.test(t) || addressLike(t) || /^(buy|sell|ape|comprar|vender|quick buy|instant buy|new|migrated|bonded|final stretch|almost bonded)$/i.test(t)) continue;
      texts.push(t); if (texts.length >= 2) break;
    }
    return { symbol: texts[0] || null, name: texts[1] || texts[0] || null };
  }
  function isPulsePage() {
    const p = location.pathname.toLowerCase(), q = location.search.toLowerCase();
    if (SITE === "axiom") return /^\/(pulse|discover)/.test(p);
    if (SITE === "padre") return /^\/(trenches|discover|new)/.test(p) || p === "/";
    if (/^\/(meme|new-pair|new_pair|trend)/.test(p) || /tab=new|new_pair|newpair/.test(q)) return true;
    return [...document.querySelectorAll("h1, h2, h3, [role=tab][aria-selected=true], [class*='tab' i][class*='active' i]")].some(e => /new pair|new creation|pulse|trenches|novos pares/i.test(e.textContent || ""));
  }
  // the token page by its address: Axiom /meme/<pair>, GMGN /sol/token/<mint>, Padre /trade/solana/<mint>
  function pageInfo() {
    const m = location.pathname.match(/\/(?:meme|t|sol\/token|token|trade\/(?:solana|sol))\/(?:[^/?#]*?_)?([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/) || location.pathname.match(/\/(?:[^/?#]*?_)?([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/);
    return { page: location.pathname, site: SITE, token: m ? m[1] : null, pulse: !document.hidden && !m && isPulsePage() };
  }

  // ---------------------------------------------------------------- talking to the core
  let reporting = false, reportAgain = null;
  async function report(tokens, event) {
    if (reporting) { reportAgain = [tokens, event]; return; }   // one request in flight; the latest event follows it
    reporting = true;
    const body = { ...pageInfo(), tokens, event, want: [...new Set([...hoverIds, ...[...seen.keys()].slice(-40)])] };
    lastReport = Date.now();
    try {
      const r = await fetch(CORE + "/ingest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      for (const [id, v] of Object.entries(j.verdicts || {})) verdicts.set(id, v);
      schedulePaint(); tip();
    } catch { /* core not running */ }
    finally { reporting = false; if (reportAgain) { const [t, e] = reportAgain; reportAgain = null; report(t, e); } }
  }
  // The rows in view are only indexed (so a cursor landing in a gap still finds its row);
  // nothing is scanned until your mouse is on a card. A heartbeat tells Jimo what page is open.
  const knownRows = new Set();
  let lastScanAt = 0;
  function scan() {
    if (document.hidden) return;
    const now = Date.now();
    if (now - lastScanAt < SCAN_GAP_MS) { scheduleScan(SCAN_GAP_MS - (now - lastScanAt)); return; }
    lastScanAt = now;
    const info = pageInfo();
    if (info.pulse) {
      for (const row of knownRows) if (!row.isConnected) knownRows.delete(row);
      let budget = 400;   // rows in view only; a long list is indexed as it scrolls
      for (const el of document.querySelectorAll("a[href], [role=row], tr, li, [data-mint], [data-address]")) {
        if (budget-- <= 0) break;
        if (!onScreen(el)) continue;
        const row = rowOf(el); if (row) knownRows.add(row);
      }
    }
    if (seen.size > 2000) for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k);
    const pageChanged = info.page !== lastPage; lastPage = info.page;
    if (pageChanged || now - lastReport > HEARTBEAT_MS) report([], pageChanged ? (info.token ? { type: "token_page", mint: info.token, site: SITE } : { type: "page_left", site: SITE }) : null);
    if (info.pulse) schedulePaint();
  }
  let scanTimer = null;
  function scheduleScan(delay = 500) { if (scanTimer) return; scanTimer = setTimeout(() => { scanTimer = null; scan(); }, delay); }

  // ---------------------------------------------------------------- the mouse
  let moveTimer = null, lastMouse = { x: 0, y: 0 };
  document.addEventListener("mousemove", e => {
    lastMouse = { x: e.clientX, y: e.clientY };
    if (moveTimer) return;
    moveTimer = setTimeout(() => { moveTimer = null; hover(document.elementFromPoint(lastMouse.x, lastMouse.y)); }, 60);
  }, { passive: true });
  // rows the last scan found, for a cursor that lands in a gap between elements
  function rowAtPoint(x, y) {
    for (const row of knownRows) {
      if (!row.isConnected) { knownRows.delete(row); continue; }
      const r = row.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return row;
    }
    return null;
  }
  function hover(el) {
    if (el && el.closest("#jimo-widget, #jimo-tip")) return;   // our own windows are not cards
    const row = (el && rowOf(el)) || rowAtPoint(lastMouse.x, lastMouse.y);
    if (!row) { if (hoverRow && Date.now() - hoverAt > 1500) { hoverRow = null; hoverIds = []; hideTip(); } return; }
    knownRows.add(row);
    const ids = idsOf(row).slice(0, 4);
    if (!ids.length) return;
    if (row === hoverRow && ids[0] === hoverIds[0]) { tip(); return; }
    hoverRow = row; hoverIds = ids; hoverAt = Date.now();
    const label = labelOf(row);
    seen.set(ids[0], Date.now());
    report([], { type: "hover", ids, name: label.name, symbol: label.symbol, site: SITE });
    tip();
  }
  document.addEventListener("click", e => {
    const btn = e.target.closest("button, [role=button], a");
    if (!btn || btn.closest("#jimo-widget")) return;
    const text = (btn.textContent || "").trim().toLowerCase();
    const info = pageInfo();
    const mint = info.token || hoverIds[0] || null;
    if (!mint) return;
    if (/^(buy|comprar|ape|quick buy|instant buy|\d+(\.\d+)?\s*sol)$/i.test(text) || (/\bbuy\b/.test(text) && text.length < 24)) report([], { type: "click_buy", mint, site: SITE, text });
    else if (/^(sell|vender|sell all|\d+%|100%)$/i.test(text) || (/\bsell\b/.test(text) && text.length < 24)) report([], { type: "click_sell", mint, site: SITE, text });
  }, true);

  // ---------------------------------------------------------------- what you see
  function verdictFor(ids) { for (const id of ids) { const v = verdicts.get(id); if (v) return v; } return null; }
  const esc = s => String(s ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  let tipEl = null, tipKey = "";
  function tip() {
    if (!hoverRow || !hoverIds.length) return hideTip();
    if (!tipEl) { tipEl = document.createElement("div"); tipEl.id = "jimo-tip"; document.documentElement.appendChild(tipEl); }
    const v = verdictFor(hoverIds);
    const r = hoverRow.getBoundingClientRect();
    tipEl.style.left = Math.min(innerWidth - 300, Math.max(8, lastMouse.x + 14)) + "px";
    tipEl.style.top = Math.min(innerHeight - 150, Math.max(8, r.bottom + 4 > innerHeight - 150 ? r.top - 140 : r.bottom + 4)) + "px";
    tipEl.classList.remove("hidden");
    const key = v ? `${v.mint}|${v.label}|${v.stage}|${v.done}|${v.comment?.text || ""}|${v.entry?.call || ""}` : "wait";
    if (key === tipKey) return;   // the same content: no innerHTML churn on every mouse move
    tipKey = key;
    if (!v) { tipEl.className = "wait"; tipEl.innerHTML = `<b>Jimo</b> looking… <span class="dots"><i></i><i></i><i></i></span>`; return; }
    const stages = [0, 1, 2].map(i => `<i class="${v.stage >= i ? "on" : ""}"></i>`).join("");
    const e = v.entry || null;
    tipEl.className = v.action + (v.done ? " final" : "");
    tipEl.innerHTML = `<b class="badge">${esc(v.label)}</b> <span class="conf">${Math.round((v.confidence || 0) * 100)}%</span> <span class="stages">${stages}</span>`
      + (e ? `<div class="entry"><b>${esc(e.call || "")}</b>${e.phase ? ` · ${esc(e.phase)}` : ""}${e.conviction != null ? ` · ${Math.round(e.conviction * 100)}%` : ""}${e.size ? ` · ${esc(e.size)}` : ""}${e.plan ? `<div class="plan">${esc(e.plan)}</div>` : ""}</div>` : "")
      + `<div class="why">${(v.reasons || []).slice(0, 4).map(esc).join(" · ")}</div>`
      + (v.comment?.text ? `<div class="say">${esc(v.comment.text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")}</div>` : "");
  }
  function hideTip() { if (tipEl) { tipEl.classList.add("hidden"); tipKey = ""; } }
  // the tag on each row in view: the call, the phase, the conviction. Updated in place when the
  // verdict changes; rows the site re-renders get theirs again on the next paint.
  const badges = new WeakMap();   // row -> badge element
  let paintQueued = false;
  function schedulePaint() { if (paintQueued || document.hidden) return; paintQueued = true; requestAnimationFrame(() => { paintQueued = false; paint(); }); }
  function paint() {
    for (const row of knownRows) {
      if (!row.isConnected) { knownRows.delete(row); continue; }
      if (!onScreen(row)) continue;
      const v = verdictFor(idsOf(row)); if (!v) continue;
      const e = v.entry || null;
      const text = e?.call || v.label, cls = "jimo-badge " + v.action + (v.done ? " final" : "") + (e?.phase ? " ph-" + e.phase.replace(/\W+/g, "-") : "");
      const detail = `${v.label}${e?.phase ? ` · ${e.phase}` : ""}${e?.conviction != null ? ` · ${Math.round(e.conviction * 100)}%` : ""}${e?.size ? ` · ${e.size}` : ""}`;
      let b = badges.get(row);
      if (!b || !b.isConnected || b.parentElement !== row) {
        b = row.querySelector(":scope > .jimo-badge");
        if (!b) { b = document.createElement("span"); b.addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); }); row.appendChild(b); }
        badges.set(row, b);
      }
      if (b.className !== cls) b.className = cls;
      if (b.textContent !== text) b.textContent = text;
      const title = detail + (v.reasons?.length ? "\n" + v.reasons.join("\n") : "") + (e?.plan ? "\n" + e.plan : "");
      if (b.title !== title) b.title = title;
      if (e?.phase && b.dataset.phase !== e.phase) b.dataset.phase = e.phase;
    }
  }

  // ---------------------------------------------------------------- live verdicts
  let wsFails = 0;
  function connect() {
    try { ws = new WebSocket("ws://127.0.0.1:8787/ws"); } catch { return setTimeout(connect, 5000); }
    ws.onopen = () => { wsFails = 0; };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      const d = m.data;
      if (m.type === "comment" && d?.mint) { const v = verdicts.get(d.mint); if (v) { v.comment = { vibe: d.vibe, text: d.text }; tip(); } }
      if ((m.type === "verdict" || m.type === "scanned" || m.type === "focus") && d?.mint) {
        const v = { mint: d.mint, label: d.verdict, action: d.action, confidence: d.confidence, stage: d.stage, done: d.done, reasons: d.reasons, entry: d.entry ? { call: d.entry.call, phase: d.entry.phase, conviction: d.entry.conviction, size: d.entry.size, plan: d.entry.plan } : verdicts.get(d.mint)?.entry || null, comment: d.comment || verdicts.get(d.mint)?.comment || null };
        verdicts.set(d.mint, v);
        for (const id of d.ids || []) verdicts.set(id, v);
        // a pair id we hovered whose mint we did not know: the focus carries both
        if (m.type === "focus") for (const id of hoverIds) if (!verdicts.has(id)) verdicts.set(id, v);
        schedulePaint(); tip();
      }
    };
    ws.onclose = () => { wsFails++; setTimeout(connect, Math.min(30000, 3000 * 2 ** Math.min(3, wsFails - 1))); };
  }

  // ---------------------------------------------------------------- Jimo in the corner
  // The overlay page, framed through the extension's own widget.html (exempt from the site's
  // CSP), in the bottom-right of the tab. Drag it by the handle, minimise it to a bubble.
  const KEY = "jimo.widget";
  try { if (localStorage.getItem(KEY) == null && localStorage.getItem("mochi.widget") != null) localStorage.setItem(KEY, localStorage.getItem("mochi.widget")); } catch { /* the page blocks storage */ }   // the Mochi days' widget place
  let widget = null;
  function widgetState() { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } }
  function saveWidget(patch) { try { localStorage.setItem(KEY, JSON.stringify({ ...widgetState(), ...patch })); } catch { /* private mode */ } }
  function mountWidget() {
    if (widget || !chrome.runtime?.id) return;
    const st = widgetState();
    widget = document.createElement("div"); widget.id = "jimo-widget"; widget.classList.add("free");
    widget.innerHTML = `<div class="jimo-handle"><span class="jimo-title">Jimo</span><span class="jimo-min" title="Minimize">–</span><span class="jimo-x" title="Hide (the extension icon brings it back)">✕</span></div><iframe src="${chrome.runtime.getURL("widget.html")}" allow="clipboard-write"></iframe><div class="jimo-drag" title="Click: palette and history · drag: move"></div><div class="jimo-bubble" title="Jimo">🍡</div>`;
    document.documentElement.appendChild(widget);
    wireFree(widget);
    if (st.x != null) { widget.style.left = st.x + "px"; widget.style.top = st.y + "px"; widget.style.right = "auto"; widget.style.bottom = "auto"; }
    if (st.min) widget.classList.add("min");
    if (st.hidden) widget.classList.add("hidden");
    widget.querySelector(".jimo-min").addEventListener("click", () => { widget.classList.add("min"); saveWidget({ min: true }); });
    widget.querySelector(".jimo-bubble").addEventListener("click", () => { widget.classList.remove("min"); saveWidget({ min: false }); });
    widget.querySelector(".jimo-x").addEventListener("click", () => { widget.classList.add("hidden"); saveWidget({ hidden: true }); });
    // drag
    const handle = widget.querySelector(".jimo-handle");
    let drag = null;
    handle.addEventListener("pointerdown", e => { if (e.target.closest(".jimo-min, .jimo-x")) return; const r = widget.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }; handle.setPointerCapture(e.pointerId); widget.classList.add("dragging"); });
    handle.addEventListener("pointermove", e => { if (!drag) return; const x = Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx)), y = Math.max(0, Math.min(innerHeight - 40, e.clientY - drag.dy)); widget.style.left = x + "px"; widget.style.top = y + "px"; widget.style.right = "auto"; widget.style.bottom = "auto"; });
    handle.addEventListener("pointerup", () => { if (!drag) return; drag = null; widget.classList.remove("dragging"); const r = widget.getBoundingClientRect(); saveWidget({ x: r.left, y: r.top }); });
  }
  function toggleWidget() {
    mountWidget();
    const hidden = widget.classList.toggle("hidden");
    if (!hidden) { widget.classList.remove("min"); saveWidget({ min: false }); }
    saveWidget({ hidden });
  }
  chrome.runtime?.onMessage?.addListener(m => { if (m?.type === "jimo:toggle") toggleWidget(); });

  // ---------------------------------------------------------------- free mode in the page
  // The frame holds only the sprite (210x130). Jimo's speech is drawn here, in the page,
  // anchored to the frame, so the bubble never sits inside an iframe that would eat clicks;
  // its buttons talk back to the overlay. The palette opens inside the frame, which grows.
  const toApp = m => { try { widget?.querySelector("iframe")?.contentWindow?.postMessage(m, "*"); } catch { /* frame not ready */ } };
  let sayEl = null, sayTimer = null;
  function placeSay() {
    if (!sayEl || !widget) return;
    const r = widget.getBoundingClientRect();
    sayEl.style.right = Math.max(8, innerWidth - r.right + 6) + "px";
    sayEl.style.bottom = Math.max(8, innerHeight - r.top + 8) + "px";
  }
  function showSay(m) {
    if (!sayEl) { sayEl = document.createElement("div"); sayEl.id = "jimo-say"; document.documentElement.appendChild(sayEl); sayEl.addEventListener("click", e => { const wl = e.target.closest("[data-copy]"); if (wl) { const a = wl.dataset.copy, was = wl.innerHTML; navigator.clipboard?.writeText(a).then(() => { wl.textContent = "✓ copied"; }, () => { wl.textContent = "✕ no copy"; }); setTimeout(() => { wl.innerHTML = was; }, 900); return; } const b = e.target.closest("button[data-act]"); if (!b) return; const act = b.dataset.act, mint = sayEl.dataset.mint || null; if (act === "ca") { const t = sayEl.querySelector(".txt"); navigator.clipboard?.writeText(mint || "").then(() => { if (t) t.innerHTML = `<b>CA copied · ${esc(mint.slice(0, 6))}…${esc(mint.slice(-4))}</b>`; }, () => { if (t) t.innerHTML = "<b>could not copy</b>"; }); return; } if (act === "open") { if (mint) goToken(mint); hideSay(); return; } toApp({ type: "jimo:act", act, mint }); hideSay(); }); sayEl.addEventListener("mouseenter", () => clearTimeout(sayTimer)); sayEl.addEventListener("mouseleave", () => { sayTimer = setTimeout(hideSay, 2500); }); }
    sayEl.className = `p${m.pri ?? 4} ${m.kind || ""}`; sayEl.dataset.mint = m.mint || "";
    sayEl.style.setProperty("--stay", `${m.stay || 6000}ms`);
    sayEl.innerHTML = `<span class="q${m.queued ? " on" : ""}">+${m.queued || 0}</span><span class="k">${esc(m.label || "jimo")}</span><div class="txt">${m.html || esc(m.text || "")}</div><div class="acts">${m.detail ? `<button data-act="detail" title="The wallets of this alert, each one copyable">👛 ${m.detail}</button>` : ""}${m.mint ? `<button data-act="good" title="Good call, learn it">👍</button><button data-act="bad" title="Wrong, note it">👎</button><button data-act="why" title="The full card">why?</button><button data-act="ca" title="Copy the contract address (CA)">CA</button><button data-act="open" title="Open the token page">open ↗</button>` : ""}<button data-act="x" title="Close">✕</button></div><div class="jimo-fbar"><i></i></div>`;
    placeSay(); sayEl.classList.add("on");
    clearTimeout(sayTimer); sayTimer = setTimeout(hideSay, m.stay || 6000);
  }
  function hideSay() { clearTimeout(sayTimer); if (sayEl) sayEl.classList.remove("on"); toApp({ type: "jimo:hide" }); }
  // the token's page on this site, in this tab (speed: no new tab to find)
  function goToken(mint) { const path = SITE === "gmgn" ? `/sol/token/${mint}` : SITE === "padre" ? `/trade/solana/${mint}` : `/t/${mint}`; location.assign(path); }
  function sizeWidget(w, h) {
    if (!widget) return;
    widget.style.width = w + "px"; widget.style.height = h + "px";
    // a frame placed by the owner (left/top set) must stay inside the viewport when it grows
    if (widget.style.left) { const r = widget.getBoundingClientRect(); const x = Math.max(0, Math.min(innerWidth - w, r.left)), y = Math.max(0, Math.min(innerHeight - h, r.top)); widget.style.left = x + "px"; widget.style.top = y + "px"; }
    placeSay();
  }
  window.addEventListener("message", e => {
    const m = e.data; if (!m || typeof m !== "object" || typeof m.type !== "string" || !m.type.startsWith("jimo:")) return;
    if (!widget || e.source !== widget.querySelector("iframe")?.contentWindow) return;
    if (m.type === "jimo:say") showSay(m);
    else if (m.type === "jimo:say-hide") { clearTimeout(sayTimer); sayEl?.classList.remove("on"); }
    else if (m.type === "jimo:size" && m.w && m.h) sizeWidget(Math.round(m.w), Math.round(m.h));
    else if (m.type === "jimo:free") { widget.classList.toggle("free", !!m.on); if (!m.on) sizeWidget(340, 480); }
    else if (m.type === "jimo:open" && typeof m.url === "string") { const u = m.url; if (/^https:\/\/([a-z0-9-]+\.)?(axiom\.trade|gmgn\.ai|padre\.gg)\//i.test(u)) { if (new URL(u).hostname === location.hostname) location.assign(u); else window.open(u, "_blank", "noopener"); } }
  });
  function wireFree(w) {
    // the transparent layer over the sprite: drag moves the frame, a click opens the palette
    const layer = w.querySelector(".jimo-drag"); let drag = null;
    layer.addEventListener("pointerdown", e => { const r = w.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false, x0: e.clientX, y0: e.clientY }; layer.setPointerCapture(e.pointerId); });
    layer.addEventListener("pointermove", e => { if (!drag) return; if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 3) drag.moved = true; if (!drag.moved) return; const x = Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx)), y = Math.max(0, Math.min(innerHeight - 40, e.clientY - drag.dy)); w.style.left = x + "px"; w.style.top = y + "px"; w.style.right = "auto"; w.style.bottom = "auto"; placeSay(); });
    layer.addEventListener("pointerup", () => { if (!drag) return; const moved = drag.moved; drag = null; if (moved) { const r = w.getBoundingClientRect(); saveWidget({ x: r.left, y: r.top }); return; } toApp({ type: "jimo:toggle-palette" }); });
    window.addEventListener("resize", placeSay);
  }
  mountWidget();

  // the site's own re-renders drive the scan; our own writes (badges, tooltip, widget) do not,
  // and a widget the site's re-render dropped comes back on the same signal
  const ours = n => { const el = n.nodeType === 1 ? n : n.parentElement; return !!el && (el.closest("#jimo-widget, #jimo-tip") !== null || el.classList?.contains("jimo-badge")); };
  const observer = new MutationObserver(list => {
    if (widget && !widget.isConnected) document.documentElement.appendChild(widget);
    if (document.hidden) return;
    let foreign = false;
    for (const m of list) {
      if (ours(m.target)) continue;
      let only = true; for (const n of m.addedNodes) if (!ours(n)) { only = false; break; }
      if (only) for (const n of m.removedNodes) if (!ours(n)) { only = false; break; }
      if (!only || (!m.addedNodes.length && !m.removedNodes.length)) { foreign = true; break; }
    }
    if (foreign) scheduleScan(500);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scan(); });
  setInterval(() => { if (!document.hidden) scan(); }, 5000);   // the safety net when the page is still
  connect();
  scan();
})();
