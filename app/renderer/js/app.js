// The page: Jimo, its needs, what it says, and the verdict feed. Same file in the overlay
// and in the browser; it talks to the core over one WebSocket.
import { Pet } from "./pet.js";
// Jimo was called Mochi: the owner's layout keys (card size, folds, history...) carry over once
try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith("mochi.") && localStorage.getItem(`jimo.${k.slice(6)}`) == null) localStorage.setItem(`jimo.${k.slice(6)}`, localStorage.getItem(k)); } } catch { /* no storage */ }
import { installFree } from "./free.js";

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const overlay = !!window.jimoOverlay?.isOverlay || params.has("overlay");
const embed = params.has("embed");   // framed inside the Axiom / GMGN tab by the extension
if (!overlay) document.body.classList.add("browser"); else if (!embed) $("#btn-close").classList.remove("hidden");
if (embed) document.body.classList.add("embed");

// copying: through the main process in the overlay (the free window has no focus, and the page
// clipboard API refuses without it); the page API elsewhere
const copyText = text => { const t = String(text || ""); if (!t) return Promise.resolve(false); if (window.jimoOverlay?.copy) return window.jimoOverlay.copy(t); return navigator.clipboard?.writeText(t).then(() => true, () => false) || Promise.resolve(false); };
window.jimoCopy = copyText;
const pet = new Pet($("#pet"));
const feed = $("#feed"), bubble = $("#bubble"), status = $("#status");
const cards = new Map();
let ws, state = null, bubbleTimer = null, reqId = 1, free = null;
// what the core says about the page in front and the names of tokens, from the events themselves
// (the state broadcast can be seconds old)
let currentFocus = null;
const symbols = new Map();   // mint -> ticker
const symbolOf = mint => (mint && symbols.get(mint)) || null;
const noteSymbol = (mint, sym) => { if (mint && sym && sym !== "?") symbols.set(mint, String(sym).replace(/^\$/, "")); };

// a request to the core: the promise resolves with the reply (or null when offline / no answer in 15 s)
const pending = new Map();
// a question may read the chain first and go to the analysis model: it gets a minute
const SLOW = new Set(["ask", "briefing", "explain"]);
// requests whose caller shows the error itself (in its own field): no bubble for it
const INLINE = new Set(["explain", "friends", "friend_save", "friend_remove"]), inlineIds = new Set();
function send(m) {
  if (ws?.readyState !== 1) return Promise.resolve(null);
  const id = reqId++;
  ws.send(JSON.stringify({ id, ...m }));
  if (INLINE.has(m.type)) inlineIds.add(id);
  return new Promise(resolve => { const t = setTimeout(() => { pending.delete(id); resolve(null); }, SLOW.has(m.type) ? 60000 : 15000); pending.set(id, r => { clearTimeout(t); resolve(r); }); });
}
const TAGS = { call: "CALL", warn: "WARNING", fud: "FUD", laugh: "LOL", hype: "HYPE", meh: "READ", comment: "TAKE", chat: "JIMO", meal: "FED", loss: "OUCH", rug: "RUG", praise: "LEARNED", scold: "NOTED", stroke: "PRRR", evolved: "EVOLVED", regime: "TRENCHES", snack: "TREAT", fed_hardscan: "FED", fed_research: "FED", fed_deep: "FED", tape: "TAPE", alert: "ALERT", panic: "RUG?!", dip: "DIP", celebrate: "GG", right: "CALLED IT", missed: "MISSED", born: "BOOT", woke: "AWAKE", fell_asleep: "SLEEP", hungry: "HUNGRY", thirsty: "THIRSTY", bored: "BORED", toldyou: "TOLD YOU", learned: "LEARNED", duelWon: "VICTORY", duelLost: "DEFEAT" };
// mint: the bubble is about a token; a click on it copies the CA
// the live feed: every line Jimo says, newest first; a line is one idea, bold, with its time
const liveLines = $("#live-lines");
// the links of a tape line: the transaction and the wallets on Solscan (opened in the browser)
const SOLSCAN = "https://solscan.io";
const links = ({ sig, wallet, to }) => [sig ? `<a class="lk" href="${SOLSCAN}/tx/${esc(sig)}" target="_blank" title="Open the transaction on Solscan">tx ↗</a>` : "", wallet ? `<a class="lk" href="${SOLSCAN}/account/${esc(wallet)}" target="_blank" title="Open the wallet on Solscan">wallet</a>` : "", to ? `<a class="lk" href="${SOLSCAN}/account/${esc(to)}" target="_blank" title="Open the receiving wallet on Solscan">→ wallet</a>` : ""].filter(Boolean).join(" ");
function logLine(kind, text, mint, extra = {}) {
  if (!liveLines || !text) return;
  const t = new Date();
  // the same line twice within a minute (a take said again, an update) is one line
  const key = String(text).slice(0, 200);
  for (const prev of [...liveLines.children].slice(0, 6)) if (prev.dataset.key === key && t - Number(prev.dataset.at || 0) < 60000) return;
  const el = document.createElement("div"); el.className = `ln ${kind || "info"}`; if (mint) el.dataset.mint = mint; el.dataset.key = key; el.dataset.at = String(+t);
  el.innerHTML = `<span class="t">${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}</span><span class="txt">${colorLabels(fmt(tidy(String(text).split("\n").slice(0, 2).join(" "))))}${extra.sig || extra.wallet ? ` <span class="lks">${links(extra)}</span>` : ""}</span>`;
  liveLines.prepend(el);
  while (liveLines.children.length > 80) liveLines.lastChild.remove();
}
liveLines?.addEventListener("click", e => { if (e.target.closest("a")) return; const ln = e.target.closest(".ln"); const mint = ln?.dataset.mint; if (!mint) return; copyText(mint); ln.classList.add("copied"); setTimeout(() => ln.classList.remove("copied"), 600); });
// the short form of a take for the bubble: the call and the line that decides (the card has it all)
const brief = text => { const lines = String(text || "").split("\n").map(l => l.trim()).filter(Boolean); if (lines.length <= 2) return lines.join("\n"); const key = lines.slice(1).find(l => /^→ \*\*(why|stop|why not yet)/.test(l)) || lines[1]; return `${lines[0]}\n${key}`; };

function say(text, kind, { mint = null, sig = null, wallet = null, to = null, tag: alertTag = null, card = null, detail = null } = {}) {
  logLine(kind, text, mint, { sig, wallet, to });
  const friend = String(alertTag || "").startsWith("friend:");
  if (alertTag === "friend:buy") notify(`Jimo: ${card?.head || "a friend bought"}`, plain(String(text || "")).slice(0, 180));
  if (free?.on && free.speak({ kind, text, mint, tag: alertTag, card, detail, wallets: [wallet, to] })) return;   // free mode: the bubble by the sprite, with its priorities and queue
  // a friend's move holds the panel's bubble: other lines go to the log until it leaves
  if (!friend && Date.now() < friendHold && !bubble.classList.contains("hidden")) return;
  const ms = $("#minisay"); if (ms) ms.textContent = plain(String(text)).split("\n")[0].slice(0, 70);
  const tag = TAGS[kind] || "JIMO";
  const t = new Date();
  bubble.className = "bubble " + (kind || "") + (mint ? " link" : "");
  if (mint) bubble.dataset.mint = mint; else delete bubble.dataset.mint;
  bubble.innerHTML = `<span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span><div class="tag">${esc(tag)}${mint ? '<span class="copy">· click: copy CA</span>' : ""}${sig || wallet ? `<span class="lks">${links({ sig, wallet, to })}</span>` : ""}<span class="k">${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}</span></div><span class="txt"></span>`;
  // typed in, fast: the HUD writes rather than pops
  const el = bubble.querySelector(".txt"); const full = String(text), shown = plain(full); let i = 0;
  clearInterval(say.typer);
  say.typer = setInterval(() => { i += 3; el.textContent = shown.slice(0, i); if (i >= shown.length) { clearInterval(say.typer); el.innerHTML = takeHtml(full); } }, 12);
  // on screen for as long as it takes to read: ~3 s plus a quarter second per word, between
  // 4 and 25 s; a call stays at least 9 s. The mouse over the panel freezes it; it leaves
  // 2.5 s after the mouse does.
  const words = full.trim().split(/\s+/).length;
  bubbleStay = Math.max(friend ? 14000 : kind === "call" ? 9000 : kind === "alert" || kind === "dip" ? 14000 : kind === "panic" ? 18000 : 4000, Math.min(25000, 3000 + words * 260 + full.length * 10));
  friendHold = friend ? Date.now() + bubbleStay : 0;
  armBubble(bubbleStay);
}
let bubbleStay = 5000, bubbleHover = false, friendHold = 0;
function armBubble(ms) { clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => { if (bubbleHover) return; bubble.classList.add("hidden"); }, ms); }
bubble.addEventListener("mouseenter", () => { bubbleHover = true; clearTimeout(bubbleTimer); bubble.classList.add("pinned"); });
bubble.addEventListener("mouseleave", () => { bubbleHover = false; bubble.classList.remove("pinned"); armBubble(2500); });
bubble.addEventListener("click", e => {
  if (e.target.closest("a")) return;
  const mint = bubble.dataset.mint; if (!mint) return;
  copyText(mint);
  const c = bubble.querySelector(".copy"); if (c) { c.textContent = "· CA copied ✓"; c.classList.add("done"); }
  bubble.classList.add("copied"); setTimeout(() => bubble.classList.remove("copied"), 600);
});
window.say = say;   // for tests
const VIBE = { laugh: "😹", hype: "🔥", fud: "🚩", meh: "😐" };
// pictures go through the core, which races the IPFS gateways and caches them
const imgUrl = u => `http://${location.host || "127.0.0.1:8787"}/img?u=${encodeURIComponent(u)}`;
const fmtXp = v => (v == null ? "0" : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : v >= 100 ? `${Math.round(v)}` : `${Math.round(v * 10) / 10}`);
const fmtUsd = v => v == null ? "—" : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${v.toFixed(0)}`;
const short = m => m.slice(0, 4) + "…" + m.slice(-4);

const NEED_TIP = {
  hunger: "Food: a hardscan (click Jimo on a token page) is a full meal, a research brief a bite, a deep read a crunch, a right call a treat. Green trades are a bonus, never required",
  thirst: "Water: every card you hover is a sip, a token page you open a gulp, a hardscan a drink",
  fatigue: "Rest: sleep (😴). Asleep, fresh memory becomes lasting",
  boredom: "Play: 👍 / 👎 on a call, the chat, a click on Jimo, a pasted CA, a battle",
};
function renderState(s) {
  state = s; pet.set(s);
  for (const el of document.querySelectorAll(".need")) {
    const k = el.dataset.need, v = Math.min(1, s.needs[k] || 0);
    el.querySelector("b").style.width = `${Math.round(v * 100)}%`;
    el.classList.toggle("high", v > 0.7); el.classList.toggle("mid", v > 0.4 && v <= 0.7);
    el.dataset.tip = `${NEED_TIP[k] || k} · ${Math.round(v * 100)}%`;
  }
  $("#power").checked = !!s.powered;
  document.body.classList.toggle("hibernating", !s.powered || !!s.needs?.asleep);
  if (s.memory && $("#memory-stat")) {
    const calls = (s.memory.calls || []).slice(0, 4).map(c => `${c.key.replace("/", " → ")} ${c.won}/${c.n} won`).join(" · ");
    const sw = (s.memory.swarm || []).map(x => `swarm ${x.verdict} ${x.won}/${x.n}`).join(" · ");
    $("#memory-stat").textContent = s.memory.graded ? `${s.memory.graded} graded${calls ? " · " + calls : ""}${sw ? " · " + sw : ""}` : "nothing graded yet";
  }
  if (s.pulse) renderPulse(s.pulse);
  if (s.evolution) {
    const e = s.evolution;
    $("#stagename").textContent = e.stage.name; $("#lvl").textContent = `lv ${e.level}`;
    $("#xpbar").style.width = `${Math.round(e.progress * 100)}%`;
    $("#xptext").textContent = e.next ? `${fmtXp(e.xp)} / ${fmtXp(e.next.xp)} xp` : `${fmtXp(e.xp)} xp · final form`;
    $("#evo").dataset.tip = `${e.stage.blurb}${e.next ? ` · next: ${e.next.name}` : ""} · duels ${e.duels?.won || 0}W ${e.duels?.lost || 0}L`;
    pet.stage = e.stage.key;
  }
  if (s.profile) {
    const p = s.profile;
    if (document.activeElement !== $("#owner-name")) $("#owner-name").value = p.name || "";
    $("#owner-id").textContent = p.id; $("#owner-id").dataset.tip = p.id;
    $("#owner-born").textContent = new Date(p.createdAt).toLocaleDateString() + (p.imported?.from ? ` · adopted from ${p.imported.name}` : "");
    renderWallets(p.wallets || []);
  }
  if (s.eyes) {
    $("#eyes-stat").textContent = `${s.eyes.stats?.ocr || 0} reads · ${s.eyes.stats?.hits || 0} tokens found · ${s.eyes.stats?.lastMs || 0}ms · window: ${s.eyes.process || "?"}`;
  } else { $("#eyes-stat").textContent = "desktop eyes only in the app (npm start)"; }
  if (s.scout) $("#scout-stat").textContent = `${s.scout.scanned} scouted · ${s.scout.alerts} pings${s.scout.last ? ` · last $${s.scout.last.symbol || "?"} (${s.scout.last.why})` : ""}`;
  if (s.book) $("#book-stat").textContent = `${s.book.labels} labelled · ${s.book.gmgn} GMGN-tagged · ${s.book.learned} learned${s.gmgn ? "" : " · no GMGN key"}`;
  if (s.settings && !settingsRendered) { send({ type: "settings" }); settingsRendered = true; }
  if (s.settings) for (const b of document.querySelectorAll("#modes button, #fmodes button")) b.classList.toggle("on", !!s.settings[b.dataset.mode]);
  const vs = $("#voice-stat"); if (vs) vs.textContent = voiceLine();
  if (s.stats) {
    const st = s.stats, names = { precision: "Precision", nose: "Nose", timing: "Timing", discipline: "Discipline", experience: "Experience" };
    $("#stats").innerHTML = Object.entries(names).map(([k, n]) => `<div class="st"><span>${n}</span><i><b style="width:${st[k]}%"></b></i><small>${st[k]}</small></div>`).join("") + `<div class="muted">${s.trades || 0} trades of yours · ${st.raw?.graded || 0} graded verdicts</div>`;
  }
  free?.renderPalette?.();
  const b = s.brain || {};
  $("#braintag").textContent = b.kind === "engine" ? `engine · ${b.neurons} neurons` : "js brain";
  const f = s.feeds || {};
  const fg = s.eyes?.foreground;
  const eyes = f.watching ? `👀 watching the Pulse (${f.screen?.site})` : f.extensionAlive ? `extension ok, open the Pulse / New pairs` : fg === "axiom" || fg === "gmgn" || fg === "padre" ? `👁 reading ${fg} (mouse on a card)` : s.eyes?.ocr ? `👁 waiting for Axiom / GMGN / Padre in front` : "no eyes: extension or npm start";
  $("#feeddot").classList.toggle("on", !!f.watching && s.powered);
  const o = s.outcomes || {};
  status.textContent = `${s.mood} · ${eyes} · queue ${s.queue} · lessons ${o.graded || 0} (${o.graded ? Math.round((o.right / o.graded) * 100) : 0}% right) · rpc ${s.rpc}`;
}

// the numbers of the token in one row of small icons: holders, bundle, top10, the volume and
// the move in the window that fits its size (5 min in the trenches, 1 h for a midcap, 6 h for
// a token in the millions), liquidity
// the trend of a volume window per token: up when the window's volume grew 3%+ since the last
// read of the same window, down when it fell 3%+, flat between (the first read is flat)
const volSeen = new Map();
function volTrend(mint, win, value) {
  const key = `${mint}|${win}`, prev = volSeen.get(key);
  volSeen.set(key, value); if (volSeen.size > 600) volSeen.delete(volSeen.keys().next().value);
  if (prev == null || !prev) return 0;
  return value >= prev * 1.03 ? 1 : value <= prev * 0.97 ? -1 : 0;
}
function statsRow(c) {
  // the playbook's tier (core/domain/tiers.js) is the rule; the guess below only covers a card whose entry is not in yet
  const m = c.market || {}, tier = c.entry?.tier || (m.mcapUsd >= 1e6 ? "largecap" : m.mcapUsd >= 7e4 ? "midcap" : "trencher");
  const win = tier === "largecap" ? ["6h", m.volume6hUsd, m.change6hPct] : tier === "midcap" ? ["1h", m.volume1hUsd, m.change1hPct] : ["5m", m.volume5mUsd, m.change5mPct];
  const holders = c.deep?.holders ?? c.liveHolders ?? null;
  const bundle = c.chain?.bundlePct ?? (c.deep?.bundles?.length ? c.deep.bundles.reduce((s, b) => s + (b.pct || 0), 0) : null);
  const top10 = c.deep?.top10Pct ?? c.holders?.top10Pct ?? c.chain?.top10Pct ?? null;
  const k = v => v == null ? "?" : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1).replace(/\.0$/, "")}k` : `${Math.round(v)}`;
  const chips = [];
  if (holders != null) chips.push(`<span title="holders on-chain">👥 ${k(holders)}</span>`);
  if (bundle != null) chips.push(`<span class="${bundle >= 25 ? "bad" : bundle >= 12 ? "warn" : ""}" title="supply bought in the launch bundle">📦 ${Math.round(bundle)}%</span>`);
  if (top10 != null) chips.push(`<span class="${top10 >= 45 ? "bad" : top10 >= 30 ? "warn" : ""}" title="top 10 holders share">🔝 ${Math.round(top10)}%</span>`);
  if (win[1] != null) { const tr = volTrend(c.mint, win[0], win[1]); chips.push(`<span class="${tr > 0 ? "good" : tr < 0 ? "bad" : ""}" title="volume ${win[0]} · ${tr > 0 ? "rising" : tr < 0 ? "falling" : "flat"} since the last read">${tr > 0 ? "▲" : tr < 0 ? "▼" : "▸"} $${k(win[1])} <i>${win[0]}</i></span>`); }
  if (win[2] != null) chips.push(`<span class="${win[2] >= 0 ? "good" : "bad"}" title="price move ${win[0]}">px ${win[2] > 0 ? "+" : ""}${win[2].toFixed(Math.abs(win[2]) >= 100 ? 0 : 1)}%</span>`);
  if (m.liquidityUsd != null) chips.push(`<span title="liquidity">💧 $${k(m.liquidityUsd)}</span>`);
  return chips.length ? `<div class="statrow">${chips.join("")}</div>` : "";
}

// The trader brain in one line: where the token ranks among all it graded, its odds of a 2x
// against the usual, the plan's expected return (stop -35%, half at 2x), the bag it would take
// (a lotto for a small ape, half Kelly as a share of the bank for a full one), the rug odds.
// Green for, red against, the rest neutral.
function brainRow(c) {
  const b = c.brain; if (!b || b.expectedPct == null) return "";
  const pct = v => `${Math.round(v * 100)}%`;
  const exp = b.expectedPct, apes = b.action === "ape" || b.action === "ape_small";
  const size = b.action === "ape" ? `bag ${b.kelly >= 0.005 ? pct(b.kelly) + " of bank" : "full"}` : b.action === "ape_small" ? "lotto bag" : "no edge";
  const parts = b.parts ? Object.entries(b.parts).map(([k, v]) => `${k} ${v > 0 ? "+" : ""}${Math.round((Math.exp(v) - 1) * 100)}%`).join(", ") : "";
  const trust = b.trust ? Object.entries(b.trust).map(([k, v]) => `${k} ${v}`).join(", ") : "";
  const bits = [`<b class="${exp > 0 ? "good" : exp <= -10 ? "bad" : ""}">${exp > 0 ? "+" : ""}${Math.abs(exp) >= 10 ? Math.round(exp) : exp.toFixed(1)}%</b>`,
    `<span class="${apes ? "good" : ""}">${size}</span>`];
  if (b.rank != null) bits.unshift(`<span class="${b.rank >= 0.9 ? "good" : b.rank < 0.3 ? "bad" : ""}">top ${Math.max(1, Math.round((1 - b.rank) * 100))}%</span>`);
  if (b.moonX != null) bits.push(`<span class="${b.moonX >= 1.5 ? "good" : ""}">2x odds ×${b.moonX}</span>`);
  if (b.rug != null) bits.push(`<span class="${(b.rugX ?? 1) >= 1.5 || b.rug >= 0.15 ? "bad" : ""}">rug ${pct(b.rug)}</span>`);
  if (b.dump != null) bits.push(`<span class="${b.dump >= 0.45 ? "bad" : ""}">dump ${pct(b.dump)}</span>`);
  if (b.confidence != null) bits.push(`<i>seen ${pct(b.confidence)}</i>`);
  return `<div class="brainrow" title="Jimo's trader brain: expected move, Kelly size, rug and dump odds, how familiar this reading is.${parts ? ` Parts: ${esc(parts)}.` : ""}${trust ? ` Trust: ${esc(trust)}.` : ""}">🧠 ${bits.join(" · ")}</div>`;
}

function cardHtml(c) {
  const action = c.action || "watch";
  const stages = [0, 1, 2].map(i => `<i class="${c.stage >= i ? "on" : ""}"></i>`).join("");
  const reasons = (c.reasons || []).slice(0, 5).join(" · ");
  const out = c.outcome?.last;
  const pnl = out?.pnlPct != null ? `<span class="pnl ${out.pnlPct >= 0 ? "up" : "down"}">${out.rugged ? "RUG " : ""}${out.pnlPct > 0 ? "+" : ""}${out.pnlPct}% @${out.minutes}m</span>` : "";
  const links = [c.market?.url ? `<a href="${c.market.url}" target="_blank">dex</a>` : "", c.socials?.twitter ? `<a href="${c.socials.twitter}" target="_blank">x</a>` : "", c.socials?.website ? `<a href="${c.socials.website}" target="_blank">site</a>` : "", `<a href="https://axiom.trade/meme/${c.mint}" target="_blank">axiom</a>`, `<a href="https://gmgn.ai/sol/token/${c.mint}" target="_blank">gmgn</a>`].filter(Boolean).join(" ");
  return `
    <div class="top">${c.image ? `<img src="${imgUrl(c.image)}" alt="" onerror="this.outerHTML='<div class=&quot;img&quot;></div>'">` : `<div class="img"></div>`}
      <div class="name" title="${c.mint}">${esc(c.name)}<small>$${esc(c.symbol)}</small></div>
      ${c.entry?.tier ? `<span class="tierchip ${esc(c.entry.tier)}${c.offMode ? " off" : ""}" title="${c.offMode ? "this tier is switched off: no calls" : "tier"}">${esc(c.entry.tier === "largecap" ? "LARGE" : c.entry.tier === "midcap" ? "MID" : "TRENCH")}</span>` : ""}<span class="badge ${action}">${c.verdict || "…"}</span></div>
    <div class="meta"><span class="stages">${stages}</span><span>${c.platform}</span><span>${fmtUsd(c.market?.mcapUsd)} mc</span>${c.market?.change24hPct != null ? `<span class="${c.market.change24hPct >= 0 ? "good" : "bad"}">${c.market.change24hPct > 0 ? "+" : ""}${Math.round(c.market.change24hPct)}% 24h</span>` : ""}</div>
    ${c.comment || (c.entry && c.entry.phase !== "unknown") ? "" : `<div class="reasons">${esc(reasons)}</div>`}
    ${c.research?.brief ? (() => { const b = c.research.brief, sa = c.research.siteAudit || c.osint?.website?.audit || null, w = c.osint?.website || null; const lore = esc(sentence(b.what && !/unknown/i.test(b.what) ? b.what : (b.summary || ""), 140)); const bits = []; if (w?.domainAgeDays != null) bits.push(`domain ${w.domainAgeDays}d`); if (sa?.verdict) bits.push(`site ${sa.verdict}`); if (sa?.otherCa) bits.push(`<i class="bad">another CA on the site</i>`); else if (sa?.caOnSite) bits.push("CA on site"); if (c.research.x?.followers != null) bits.push(`X ${c.research.x.followers.toLocaleString()}`); if (!w && !c.socials?.website) bits.push("no site"); return `<div class="researchline"><div class="lore">${lore}</div>${bits.length ? `<small>${bits.join(" · ")}</small>` : ""}</div>`; })() : ""}
    ${c.entry && c.entry.phase !== "unknown" && !c.comment ? `<div class="entryline ${c.entry.call === "SKIP" ? "bad" : c.entry.call === "APE" ? "good" : ""}"><b>${esc(c.entry.call)}</b>${c.entry.tier ? ` <i class="tier">${esc(c.entry.tier)}${c.offMode ? " · off" : ""}</i>` : ""} · ${esc(c.entry.phase)}${c.entry.ageMin != null && c.entry.ageMin < 120 ? ` ${c.entry.ageMin}m` : ""} · ${Math.round(c.entry.conviction * 100)}${c.entry.good || c.entry.bad ? ` · 👥 ${c.entry.good}/${c.entry.bad}` : ""}${c.entry.plan ? `<small>${esc(c.entry.plan)}</small>` : ""}</div>` : ""}
    ${c.comment ? `<div class="comment take ${c.comment.vibe}">${takeHtml(c.comment.text)}</div>` : ""}
    ${statsRow(c)}
    ${brainRow(c)}
    ${c.focusStats ? `<div class="focusline">🎯 ${Math.round(c.focusStats.minutes)}min · since open <b class="${c.focusStats.sinceOpenPct >= 0 ? "pnl up" : "pnl down"}">${c.focusStats.sinceOpenPct > 0 ? "+" : ""}${Math.round(c.focusStats.sinceOpenPct)}%</b> · mc ${fmtUsd(c.focusStats.mcapUsd)} · liq ${fmtUsd(c.focusStats.liquidityUsd)}${c.focusStats.liqDropPct >= 20 ? ` <b class="pnl down">(-${Math.round(c.focusStats.liqDropPct)}%)</b>` : ""} · 5m ${c.focusStats.buys5m ?? "?"}B/${c.focusStats.sells5m ?? "?"}S${c.focusStats.position ? " · 💼 position open" : ""}</div>` : ""}
    ${(c.notes || []).map(n => `<div class="comment note ${n.vibe}">${VIBE[n.vibe] || "💬"} ${fmt(n.text)}</div>`).join("")}
    <div class="conf"><b style="width:${Math.round((c.confidence || 0) * 100)}%"></b></div>
    <div class="actions">
      <button data-act="good" title="Right call">👍</button><button data-act="bad" title="Wrong call">👎</button>
      <button data-act="buy" title="I got in">In</button><button data-act="sell" title="I got out">Out</button>
      <button data-act="copy" title="Copy CA">CA</button><span class="meta">${links}</span>${pnl}
    </div>`;
}
const esc = s => String(s ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
// Jimo's words carry one markup: **bold** for the lead-in of a point (Attention Span style).
// fmt renders it, plain strips it for places that take text only (notifications, typing).
const fmt = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");

// tidy, client side too: no long dashes, numbers short (17.7k, $1.06M), decimals trimmed
const tidy = text => String(text || "").replace(/\s*[—–]\s*/g, " · ").replace(/(\$?)(\d{1,3}(?:,\d{3})+|\d{5,})(\.\d+)?(?![\d%])/g, (m, cur, int, dec) => { const n = Number(int.replace(/,/g, "") + (dec || "")); if (!Number.isFinite(n) || n < 1000) return m; const a = n >= 1e9 ? `${(n / 1e9).toFixed(2).replace(/\.?0+$/, "")}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M` : `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`; return cur + a; }).replace(/(-?\d+)\.(\d)\d+%/g, "$1.$2%");
// one plain sentence, at most `max` characters, cut at a word
const sentence = (text, max = 140) => { let t = tidy(text).replace(/[~≈]\s*(?=[\$\d])/g, "").replace(/\s*=\s*(?=[A-Za-z])/g, ": ").replace(/;\s*/g, ", ").replace(/\s+/g, " ").trim(); const first = t.match(/^(.{40,}?[.!?])(\s|$)/); if (first) t = first[1]; if (t.length <= max) return t.replace(/[,:;·\s]+$/, ""); const cut = t.slice(0, max - 1); const at = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf(","), cut.lastIndexOf("·")); return (at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[,:;·\s]+$/, "") + "…"; };
// a take as lines that hang: the arrow stays in the margin when a line wraps
const takeHtml = text => tidy(text).split("\n").map(l => l.trim()).filter(Boolean).map(l => `<div class="tl">${colorLabels(fmt(l))}</div>`).join("");
const plain = s => String(s ?? "").replace(/\*\*/g, "");
// the lead-in of a take line gets its colour: green for the case, red for the stop, blue for the lore
const colorLabels = h => String(h).replace(/<b>([A-Za-z][A-Za-z ]{1,18}?)( \d{1,3})?:<\/b>/g, (m, l, n) => { const base = l.toLowerCase().replace(/[^a-z]+/g, "-"); const score = n != null ? Number(n) : null; const grade = base === "lore" && score != null ? (score >= 85 ? " lore-alpha" : score >= 60 ? " lore-hi" : score >= 35 ? " lore-mid" : " lore-lo") : ""; return `<b class="lb ${base}${grade}">${l}${n ? ` <i class="score">${score}</i>` : ""}:</b>`; });

const lastCards = new Map();
function cardOf(mint) { return lastCards.get(mint); }
function upsertCard(c, opts) { const merged = { ...(lastCards.get(c.mint) || {}), ...c }; lastCards.set(c.mint, merged); noteSymbol(c.mint, merged.symbol); renderCard(merged, opts); }
function renderCard(c, { called = false } = {}) {
  let el = cards.get(c.mint);
  if (!el) {
    el = document.createElement("div"); el.className = "card"; el.dataset.mint = c.mint;
    feed.prepend(el); cards.set(c.mint, el);
    while (feed.children.length > 60) { const last = feed.lastElementChild; cards.delete(last.dataset.mint); last.remove(); }
  }
  el.innerHTML = cardHtml(c);
  if (called) el.classList.add("called");
  el.querySelectorAll("button[data-act]").forEach(b => b.addEventListener("click", () => act(b.dataset.act, c.mint, el)));
}
function act(kind, mint, el) {
  if (kind === "good" || kind === "bad") { send({ type: "feedback", mint, good: kind === "good" }); el.style.opacity = ".7"; pet.petted(); }
  if (kind === "buy" || kind === "sell") send({ type: "trade", side: kind, mint });
  if (kind === "copy") copyText(mint);
}

// The core's launch secret (core/guard.js): only a page served from the core's own port can read
// it, and every command that changes anything rides on the socket opened with it. Asked again on
// every connect: a restarted core has a new one.
let session = "";
async function getSession() {
  try { const r = await fetch(`http://${location.host || "127.0.0.1:8787"}/api/session`, { cache: "no-store" }); session = r.ok ? String((await r.json()).token || "") : ""; }
  catch { session = ""; }
  return session;
}
async function connect() {
  await getSession();
  const url = `ws://${location.host || "127.0.0.1:8787"}/ws${session ? `?s=${encodeURIComponent(session)}` : ""}`;
  ws = new WebSocket(url);
  ws.onopen = () => { status.textContent = "connected"; };
  ws.onclose = () => { status.textContent = "core offline… reconnecting"; setTimeout(connect, 2000); };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    const d = m.data;
    if ((m.type === "reply" || m.type === "error") && m.id != null && pending.has(m.id)) { const r = pending.get(m.id); pending.delete(m.id); r(m); }
    switch (m.type) {
      case "hello": if (!m.state) { status.textContent = "read-only: no session (reload the page)"; break; } renderState(m.state); for (const c of (m.recent || []).reverse()) if (!c.quiet) upsertCard(c); if (m.diary?.length && !free?.on) say(m.diary[m.diary.length - 1].text); break;   // free mode: an old diary line is not a bubble
      case "life": renderState(d); break;
      case "verdict": case "scanned": if (!d.quiet) upsertCard(d); break;
      case "scout": say(d.text, "call", { mint: d.mint }); pet.call(); notify(`Jimo scout: $${d.symbol}`, plain(d.text)); break;
      case "book": renderBook(d); break;
      case "focus": focus(d); break;
      case "friends": free?.renderFriends?.(d); break;
      case "discovery": free?.renderDiscovery?.(d); break;   // Wallet Discovery named or flagged a wallet
      case "settings": renderSettings(d); if (Array.isArray(d)) { const tm = d.find(s => s.key === "tradeMode"); if (tm) { if (state?.settings) state.settings.tradeMode = !!tm.value; free?.syncTrade?.(tm.value); } } break;
      case "pulse": renderPulse(d); break;
      case "focus_on": currentFocus = { mint: d.mint, ticker: d.ticker || d.symbol || null, symbol: d.symbol || d.ticker || null }; noteSymbol(d.mint, d.symbol || d.ticker); free?.renderPalette?.(); say(`🎯 Locked on $${d.symbol || d.ticker || "?"}`, null, { mint: d.mint }); break;
      case "focus_off": currentFocus = null; free?.renderPalette?.(); focusBox?.remove(); swarmBox?.remove(); tapeBox?.remove(); break;
      case "tape": renderTape(d); break;
      case "hardscan_started": if (free?.on && free.hardscan("hardscan_started", d)) break; say(`🧪 Hardscan $${d.symbol || "?"}: deep chain read, then the swarm on ${d.provider}…`, "chat", { mint: d.mint }); break;
      case "hardscan_progress": if (free?.on && free.hardscan("hardscan_progress", d)) break; say(`🧪 ${d.text}`, "chat", { mint: d.mint }); break;
      case "hardscan_failed": if (free?.on && free.hardscan("hardscan_failed", d)) break; say(`🧪 Hardscan failed: ${d.error}`, "warn", { mint: d.mint }); break;
      case "hardscan": if (free?.on) free.hardscan("hardscan", d); renderSwarm(d); { const c = cardOf(d.mint); if (c) { c.swarm = d.swarm; upsertCard(c); } } break;
      case "research": { const c = cardOf(d.mint); if (c) { c.research = d.research; if (d.entry) c.entry = d.entry; upsertCard(c); } break; }
      case "focus_deep": renderDeep(d); if (d.deep && !d.deep.repeated) logLine("deep", `🎯 $${d.symbol}: ${d.deep.holders ?? "?"} holders · top10 ${d.deep.top10Pct ?? "?"}%${d.deep.linkedPct != null ? ` · **${d.deep.linkedPct}% linked** in ${d.deep.linkedWallets}` : ""}${(d.deep.bundles || []).length ? ` · ${d.deep.bundles.length} bundles` : ""}`, d.mint); if (d.entry) { const c = cardOf(d.mint); if (c) { c.entry = d.entry; upsertCard(c); } } break;
      case "focus_note": { const c = cardOf(d.mint); if (c) { c.notes = [...(c.notes || []), { text: d.text, vibe: d.vibe }].slice(-3); c.focusStats = d.stats; upsertCard(c); } say(`${VIBE[d.vibe] || "💬"} ${d.text}`, d.vibe, { mint: d.mint }); if (d.vibe === "fud") pet.pain(); break; }
      case "focus_stats": { const c = cardOf(d.mint); if (c) { c.focusStats = d.stats; if (d.stats?.entry) c.entry = d.stats.entry; upsertCard(c); } break; }
      case "comment": { noteSymbol(d.mint, d.symbol); const c = cardOf(d.mint); if (c) { c.comment = { vibe: d.vibe, text: d.text, source: d.source }; upsertCard(c); } if ((d.update && !d.turned) || d.quiet) break; say(`${VIBE[d.vibe] || "💬"} ${brief(d.text)}`, d.vibe === "hype" ? "call" : d.vibe, { mint: d.mint }); if (d.vibe === "laugh" || d.vibe === "hype") pet.joy(); if (d.vibe === "fud") pet.pain(); break; }
      case "evolved": say(`EVOLVED: ${d.from.name} → ${d.to.name}!`, "call"); pet.joy(); pet.call(); notify("Jimo evolved!", `${d.from.name} → ${d.to.name}`); break;
      case "warning": say(`⚠️ ${d.text}`, "warn", { mint: d.mint, tag: d.tag || "advisor" }); pet.pain(); break;
      case "advice": renderAdvice(d.insights); break;
      case "duel": renderDuel(d); break;
      case "call": upsertCard({ ...(cardOf(d.mint) || d), ...d }, { called: true }); if (d.quiet) break; pet.call(); say(`${d.verdict} · $${d.symbol}: ${(d.reasons || []).slice(0, 2).join(", ")}`, "call", { mint: d.mint }); notify(`Jimo: ${d.verdict} $${d.symbol}`, (d.reasons || []).slice(0, 3).join(" · ")); break;
      case "say": if (d.kind === "comment") break; noteSymbol(d.mint, d.symbol); say(d.text, d.kind, { mint: d.mint || null, sig: d.sig || null, wallet: d.wallet || null, to: d.to || null, tag: d.tag || null, card: d.card || null, detail: d.detail || null }); if (d.kind === "alert") { pet.call(); pet.pain(); } if (d.shout) { if (free?.on) free.shout(d.shout); else pet.shout?.(4200); } if (d.kind === "rug") { pet.panic?.(3); notify(`Jimo: ${d.card?.head || "RUG"}`, plain(String(d.text || "")).slice(0, 180)); } if (d.kind === "panic") { pet.panic(d.level || 2); } if (d.kind === "celebrate") pet.backflip(); else if (d.kind === "meal" || d.kind === "praise" || d.kind === "right") pet.joy(); if (d.kind === "loss" || d.kind === "rug" || d.kind === "scold") pet.pain(); if (d.kind === "stroke") pet.petted(); break;
      case "outcome": { const c = cardOf(d.mint); if (c) { c.outcome = { last: d.outcome }; upsertCard(c); } break; }
      case "lesson": logLine(d.pnlPct >= 20 ? "good" : d.rugged || d.pnlPct <= -35 ? "bad" : "info", `📚 $${d.symbol}: ${d.rugged ? "RUG" : `${d.pnlPct > 0 ? "+" : ""}${Math.round(d.pnlPct ?? 0)}%`} · said ${String(d.taken).replace("_", " ")}, right was ${String(d.right).replace("_", " ")}`, d.mint); break;
      case "trade": if (d.side === "sell" && d.pnlPct != null) say(`${d.pnlPct > 0 ? "+" : ""}${d.pnlPct.toFixed(1)}% on $${d.symbol || short(d.mint)} ${d.meal ? "🍖" : ""}`, null, { mint: d.mint }); break;
      case "reply":
        if (m.card) upsertCard(m.card); if (m.error && !inlineIds.delete(m.id)) say(m.error); inlineIds.delete(m.id); if (m.pnlPct != null) say(`PnL ${m.pnlPct.toFixed(1)}%`);
        if (m.insights) renderAdvice(m.insights, m.patterns);
        if (m.metas) renderMetas(m.metas);
        if (m.settings) renderSettings(m.settings);
        if (m.text && !m.card) chatAdd("jimo", m.text);
        if (m.ok === false && m.error && !m.card) chatAdd("jimo", m.error);
        if (m.result) renderDuel(m.result);
        if (m.profile && m.brain) say(`Imported: ${m.profile.name} (${m.profile.id.slice(0, 6)}…)`);
        if (m.profile?.wallets) renderWallets(m.profile.wallets);
        if (m.ok === false && m.error && m.profile) say(m.error);
        break;
    }
  };
}
// the thermometer: meme volume of the last 5 minutes, log scale from $100k (cold) to $20M (euphoric)
function renderThermo(p) {
  const c = p.components || {}, v = c.memeVol5m;
  const t = $("#thermo"), fill = $("#thermofill");
  if (v == null) { $("#thermoval").textContent = "…"; return; }
  const pct = Math.max(2, Math.min(100, (Math.log10(Math.max(1, v)) - 5) / (Math.log10(2e7) - 5) * 100));
  fill.style.width = `${pct}%`;
  const tube = t.querySelector(".tube"); fill.style.setProperty("--tube", `${tube.clientWidth || 300}px`);
  t.querySelector(".bulb").style.left = `${pct}%`;
  const regime = pct < 25 ? "cold" : pct < 55 ? "ok" : pct < 80 ? "hot" : "euphoric";
  t.className = "thermo " + regime;
  $("#thermoval").textContent = `${fmtUsd(v)} / 5m`;
  const w = p.why || {};
  $("#thermowhy").innerHTML = `<b>${esc(w.verdict || "")}</b>${w.lines?.length ? " · " + esc(w.lines.slice(0, 2).join(" · ")) : ""}`;
  t.dataset.tip = `Solana meme volume · 5m ${fmtUsd(v)}${c.totalVol5m != null ? ` (all top traded ${fmtUsd(c.totalVol5m)})` : ""}${c.memeVol24h != null ? ` · 24h meme ${fmtUsd(c.memeVol24h)}` : ""}${c.totalVol24h != null ? ` · 24h all ${fmtUsd(c.totalVol24h)}` : ""}\n${(w.lines || []).join("\n")}\nClick for the chart`;
  lastPulse = p;
}
let lastPulse = null;
function renderPulse(p) {
  renderThermo(p);
  const bar = $("#pulsebar"), c = p.components || {};
  bar.className = "pulsebar " + (p.regime || "");
  $("#pulsefill").style.width = `${Math.max(2, p.score)}%`;
  $("#pulseval").textContent = `${p.label || "…"} · ${p.score}`;
  const vol = c.memeVol5m != null ? `meme vol 5m ${fmtUsd(c.memeVol5m)}` : "";
  bar.dataset.tip = [vol, c.breadth != null ? `${Math.round(c.breadth * 100)}% of trending up ≥10%` : "", c.launchesPerMin != null ? `${c.launchesPerMin.toFixed(0)} launches/min` : "", c.solChange24h != null ? `SOL 24h ${c.solChange24h > 0 ? "+" : ""}${c.solChange24h.toFixed(1)}%` : ""].filter(Boolean).join(" · ") || "Trench pulse";
}
// the token under your mouse on the Pulse: its card jumps to the top and glows
let focusBox = null, swarmBox = null, tapeBox = null;
// the tape: the token's transactions live, newest first, the people named
const tapeEvents = [];
function renderTape(d) {
  if (!tapeBox) { tapeBox = document.createElement("div"); tapeBox.className = "card tapebox"; }
  if (d.event) { if (tapeEvents[0]?.mint !== d.mint) tapeEvents.length = 0; tapeEvents.unshift({ mint: d.mint, ...d.event }); if (tapeEvents.length > 10) tapeEvents.length = 10; }
  const s = d.stats || {};
  const net = Math.round(((s.buySol || 0) - (s.sellSol || 0)) * 10) / 10;
  const who = e => e.dev ? `<b class="bad">DEV</b>` : e.who?.name ? `<b class="${/superalpha|alpha|smart|whale/.test(e.who.grade || "") ? "good" : /farmer|rugger|insider|bundler|cabal|sniper/.test(e.who.grade || "") ? "bad" : ""}">${esc(e.who.name)}</b>${e.who.grade ? ` <i>${esc(e.who.grade)}</i>` : ""}` : e.early ? `<i>launch wallet</i>` : e.linked ? `<i class="bad">linked</i>` : e.top ? `<i>top holder</i>` : `<span class="muted">${short(e.signer)}</span>`;
  const rows = tapeEvents.filter(e => e.kind !== "transfer" && e.kind !== "receive").map(e => `<div class="tx ${e.kind}"><span class="k">${e.kind === "buy" ? "🟢" : e.kind === "sell" ? "🔴" : "↔"}</span><span class="amt">${e.kind === "move" ? `${e.pct ?? "?"}% moved` : `${e.sol >= 10 ? e.sol.toFixed(0) : e.sol >= 1 ? e.sol.toFixed(1) : e.sol.toFixed(2)} SOL`}</span>${who(e)}${e.tip ? `<span class="muted" title="paid a tip to get in">⚡</span>` : ""}<span class="t">${new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span></div>`).join("");
  const lm = s.lastMinute;
  tapeBox.innerHTML = `<div class="top"><span class="name">📡 Tape · $${esc(d.symbol || "?")}</span><span class="muted">${s.live === "socket" ? "live" : "polling"} · ${s.txs || 0} txs</span></div>
    <div class="flow"><span class="good">${s.buys || 0} buys · ${s.buySol || 0} SOL</span><span class="bad">${s.sells || 0} sells · ${s.sellSol || 0} SOL</span><span class="${net >= 0 ? "good" : "bad"}">net ${net > 0 ? "+" : ""}${net} SOL</span><span class="muted">${s.wallets || 0} wallets${s.known ? ` · ${s.known} known` : ""}</span>${lm ? `<span class="muted">last min ${lm.buys}/${lm.sells}, ${lm.net > 0 ? "+" : ""}${lm.net} SOL${lm.newWallets ? `, ${lm.newWallets} new` : ""}</span>` : ""}${s.fomo != null ? `<span class="${s.fomo >= 70 ? "good" : s.fomo < 30 ? "bad" : ""}" title="FOMO of the last minute: buys over sells, new wallets, tips paid, sellers back, size, graded wallets buying">fomo ${s.fomo}</span>` : ""}${s.rebuys5m ? `<span class="good">${s.rebuys5m} back in</span>` : ""}</div>
    ${rows || `<div class="muted small">waiting for the next transaction…</div>`}`;
  if (!tapeBox.isConnected) { if (focusBox?.isConnected) focusBox.after(tapeBox); else feed.prepend(tapeBox); }
}
// the swarm's report: a rehearsal, shown as one, next to the facts
function renderSwarm(d) {
  const s = d.swarm, r = s?.report; if (!r) return;
  if (!swarmBox) { swarmBox = document.createElement("div"); swarmBox.className = "card swarmbox"; }
  const lvl = v => v == null ? "" : Number(v) >= 60 ? "hi" : Number(v) >= 35 ? "mid" : "lo";
  const chip = (label, v) => v == null ? "" : `<span class="chip ${lvl(v)}">${label} <b>${Math.round(Number(v) || 0)}</b></span>`;
  const sec = (cls, label, body) => body ? `<div class="sec ${cls}"><h5>${label}</h5>${body}</div>` : "";
  const ul = arr => arr?.length ? `<ul>${arr.slice(0, 4).map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
  const v = String(r.crowdVerdict || "?");
  const vcls = /skip/i.test(v) ? "bad" : /ape/i.test(v) ? "good" : "wait";
  const curve = (s.curve || []).map(c => `<span class="pt"><em>${esc(c.t)}</em> ${esc(c.priceMove || "")} · att ${c.attention ?? "?"} · 🟢${c.buyers ?? "?"} 🔴${c.sellers ?? "?"}</span>`).join("");
  const posts = (s.rounds || []).flatMap(rd => (rd.agents || []).filter(a => a.post).map(a => ({ t: rd.round, ...a }))).slice(0, 8);
  swarmBox.innerHTML = `<div class="top"><span class="name">🧪 Hardscan · $${esc(d.symbol || "?")}</span><span class="muted">${s.cast?.length || 0} agents · ${s.usage?.calls || 0} calls${d.cached ? " · cached" : ""}</span></div>
    <div class="verdict"><span class="vbadge ${vcls}">${esc(v.toUpperCase())}</span>${r.peak ? `<span class="chip peak">peak <b>${esc(r.peak)}</b>${r.peakWhen ? ` at ${esc(r.peakWhen)}` : ""}</span>` : ""}${chip("narrative", r.narrativeStrength)}${chip("virality", r.virality)}${chip("holders", r.holderConversion)}</div>
    ${r.play ? `<div class="play"><b>▶ play</b> ${esc(r.play)}</div>` : ""}
    ${sec("ct", "CT reaction", r.publicReaction ? `<p>${esc(r.publicReaction)}</p>` : "")}
    ${sec("exit", "Exit liquidity", r.exitLiquidity ? `<p>${esc(r.exitLiquidity)}</p>` : "")}
    ${sec("dump", "Who dumps, when", ul(r.dumpers))}
    ${sec("cat", "Catalysts", ul(r.catalysts))}
    ${sec("risk", "Risks", ul(r.risks))}
    <div class="curve">${curve}</div>
    <details><summary>what the agents posted</summary>${posts.map(p => `<div class="post ${esc(p.mood || "")}"><b>${esc(p.name)}</b> <em>${esc(p.t)}</em> · ${esc(p.action)}${p.sizeSol ? ` ${p.sizeSol} SOL` : ""}<br>${esc(p.post)}</div>`).join("")}</details>
    <div class="muted small">a rehearsal of the crowd, not a fact: the facts are on the card</div>`;
  feed.prepend(swarmBox);
}
// the deep read, every line a fact from the RPC; what could not be read is listed, not guessed
function renderDeep(d) {
  const deep = d.deep; if (!deep) return;
  if (!focusBox) { focusBox = document.createElement("div"); focusBox.className = "card focusbox"; }
  const pct = v => v == null ? "?" : `${v}%`;
  const chips = [];
  if (deep.holders != null) chips.push(`<b>${deep.holders}</b> holders`);
  if (deep.top10Pct != null) chips.push(`top10 <b>${deep.top10Pct}%</b>`);
  if (deep.poolPct != null) chips.push(`pool ${deep.poolPct}%`);
  if (deep.devInTop) chips.push(`<i class="bad">dev in top</i>`);
  const hand = (deep.clusters || []).filter(c => c.funderBusy === false), exch = (deep.clusters || []).filter(c => c.funderBusy), unk = (deep.clusters || []).filter(c => c.funderBusy == null), bundles = deep.bundles || [];
  const linked = deep.linkedPct != null && deep.funding?.read >= 5 ? `<div class="kl ${deep.linkedPct >= 10 ? "bad" : deep.linkedPct >= 5 ? "warn" : "ok"}"><b>${deep.linkedPct}% linked</b> in ${deep.linkedWallets} wallets${hand.length ? ` · ${hand.length} one-hand` : ""}${bundles.length ? ` · ${bundles.length} bundle${bundles.length > 1 ? "s" : ""} (${bundles.slice(0, 2).map(b => b.pct + "%").join(", ")})` : ""}${exch.length ? ` · ${exch.length} exchange-funded` : ""} <span class="muted">${deep.funding.read}/${deep.funding.total} read</span></div>` : "";
  const launch = deep.launch ? `launch: <b>${deep.launch.uniqueBuyers ?? "?"}</b> buyers · bundled ${pct(deep.launch.bundlePct)} · snipers ${pct(deep.launch.sniperPct)}${deep.launch.devPct != null ? ` · dev ${deep.launch.devPct}%` : ""}` : null;
  const early = deep.earlyIn ? `early hold <b>${deep.earlyIn.stillInPct}%</b> (${deep.earlyIn.walletsIn}/${deep.earlyIn.walletsChecked} in)` : null;
  const now = deep.now ? `last ${deep.now.sampled} tx: <b>${deep.now.wallets}</b> wallets · ${deep.now.buys}B/${deep.now.sells}S · ${deep.now.payingPct}% pay${deep.now.topWalletShare >= 40 ? ` · <i class="bad">one wallet ${deep.now.topWalletShare}%</i>` : ""}` : null;
  const named = (deep.people?.named || []).slice(0, 3).map(p => `${esc(p.name || "@" + p.twitter)} <i>${esc(p.tags[0] || "")}</i>`);
  const details = [...hand.map(c => `cluster #${c.id || "?"} · ${c.wallets.length} wallets funded by one hand (${c.funderIsDev ? "the dev" : "fund " + String(c.funder || "").slice(0, 4) + "…"}) · ${c.pct}%${c.funderIsDev ? "" : c.funderInTop ? " (funder is a top holder)" : ""}`), ...bundles.map(b => `bundle #${b.id || "?"} · ${b.wallets.length} born in the same 2 min · ${b.pct}%${b.early ? ` · ${b.early} launch buyers` : ""}`), ...exch.map(c => `${c.wallets.length} wallets funded by an exchange · ${c.pct}%`), ...unk.map(c => `${c.wallets.length} share a funder (traffic unread) · ${c.pct}%`), deep.missing?.length ? `not read: ${deep.missing.join(", ")}` : null].filter(Boolean);
  focusBox.innerHTML = `<div class="top"><span class="name">🎯 Focus · $${esc(d.symbol || "?")}</span><span class="muted">${deep.ms} ms · RPC</span></div>
    <div class="chips">${chips.join(" · ")}</div>${linked}
    ${[launch, early, now].filter(Boolean).map(l => `<div class="kl">${l}</div>`).join("")}
    ${named.length ? `<div class="kl">people: ${named.join(", ")}</div>` : ""}
    ${details.length ? `<details><summary>details (${details.length})</summary>${details.map(l => `<div class="dl">${esc(l)}</div>`).join("")}</details>` : ""}`;
  feed.prepend(focusBox);
}
function focus(d) {
  upsertCard(d);
  const el = cards.get(d.mint); if (!el) return;
  for (const other of feed.querySelectorAll(".card.focus")) other.classList.remove("focus");
  el.classList.add("focus"); feed.prepend(el); if (focusBox && focusBox.isConnected) feed.prepend(focusBox); feed.scrollTop = 0;
  if (!d.verdict) pet.joy();
}
function notify(title, body) {
  if (!("Notification" in window) || state?.settings?.notify === false) return;
  if (Notification.permission === "granted") new Notification(title, { body, silent: false });
  else if (Notification.permission !== "denied") Notification.requestPermission();
}

// tabs, advice, profile, export / import / duel
function showPanel(name) {
  for (const x of document.querySelectorAll(".tab")) x.classList.toggle("on", x.dataset.tab === name);
  for (const id of ["feed", "advice", "profile", "settings"]) $("#" + id).classList.toggle("hidden", id !== name);
  $("#btn-settings").classList.toggle("on", name === "settings");
  if (name === "advice") { send({ type: "advice" }); send({ type: "metas" }); }
  if (name === "settings") send({ type: "settings" });
  if (name === "profile") send({ type: "book" });
}
for (const b of document.querySelectorAll(".tab")) b.addEventListener("click", () => showPanel(b.dataset.tab));
// the gear in the header opens the settings; again, or any tab, closes them
$("#btn-settings").addEventListener("click", () => showPanel($("#settings").classList.contains("hidden") ? "settings" : "feed"));
// the volume infographic opens beside Jimo in its own window (a tab in the browser)
let chartWin = null;
$("#thermo").addEventListener("click", () => {
  if (chartWin && !chartWin.closed) { try { chartWin.focus(); } catch { /* gone */ } return; }
  chartWin = window.open(`http://${location.host || "127.0.0.1:8787"}/chart/chart.html`, "jimo-chart", "width=560,height=440");
});
function renderMetas(m) {
  const box = $("#metas-box");
  const chip = (w, cls, label) => `<span class="w ${cls}" title="${esc(label)}">${esc(w)}</span>`;
  box.innerHTML = `<div class="metas"><div class="muted">Narrative radar · ${m.launchesLast3h} launches in the last 3h · ${m.wordsKnown} words with history</div>` +
    `<div><b>Hot now</b><br>${m.hot.map(h => chip(`${h.word} ×${h.launches}${h.boosted ? " 🔥" : ""}`, "hot", h.memory ? `history: ${h.memory.n} graded, avg ${(h.memory.pnl / h.memory.n).toFixed(0)}%` : "no history")).join("") || "<span class='muted'>nothing yet</span>"}</div>` +
    `<div><b>Paid</b><br>${m.paid.map(p => chip(`${p.word} ${p.avgPnl > 0 ? "+" : ""}${p.avgPnl.toFixed(0)}%`, "paid", `${p.n} graded, ${Math.round(p.winRate * 100)}% ran ≥20%`)).join("") || "<span class='muted'>no history</span>"}</div>` +
    `<div><b>Bled</b><br>${m.bled.map(p => chip(`${p.word} ${p.avgPnl.toFixed(0)}%`, "bled", `${p.n} graded, rug ${Math.round(p.rugRate * 100)}%`)).join("") || "<span class='muted'>no history</span>"}</div></div>`;
}
function chatAdd(who, text) { const log = $("#chat-log"); const d = document.createElement("div"); d.className = "msg " + who; if (who === "jimo") d.innerHTML = fmt(text); else d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; }
function ask() {
  const q = $("#chat-in").value.trim(); if (!q) return;
  chatAdd("me", q); $("#chat-in").value = ""; send({ type: "ask", text: q }); pet.joy();
}
$("#btn-ask").addEventListener("click", ask);
$("#chat-in").addEventListener("keydown", e => { if (e.key === "Enter") ask(); });
$("#btn-brief").addEventListener("click", () => { chatAdd("me", "(session briefing)"); send({ type: "briefing" }); });
let settingsRendered = false;
function renderSettings(list) {
  const row = s => {
    if (s.type === "select") return `<label class="setting"><span><b>${esc(s.label)}</b><small>${esc(s.hint || "")}</small></span><select data-key="${s.key}">${s.options.map(o => `<option value="${o}" ${o === s.value ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
    if (s.type === "secret" || s.type === "text") return `<label class="setting"><span><b>${esc(s.label)}</b><small>${esc(s.hint || "")}</small></span><span class="keyrow"><input type="${s.type === "secret" ? "password" : "text"}" data-key="${s.key}" data-text="1" placeholder="${s.type === "secret" ? (s.value === "set" ? "set · paste to replace" : "paste key") : ""}" value="${s.type === "text" ? esc(s.value || "") : ""}" spellcheck="false"><button data-save="${s.key}">Save</button>${s.type === "secret" && s.value === "set" ? `<button data-clear="${s.key}" title="Remove">✕</button>` : ""}</span></label>`;
    return `<label class="setting"><input type="checkbox" data-key="${s.key}" ${s.value ? "checked" : ""}><span><b>${esc(s.label)}</b><small>${esc(s.hint || "")}</small></span></label>`;
  };
  const el = $("#settings-list");
  el.innerHTML = `<div class="muted vstat" id="voice-stat">${voiceLine()}</div>` + list.map(row).join("");
  el.querySelectorAll("input[type=checkbox][data-key]").forEach(i => i.addEventListener("change", () => send({ type: "settings_set", key: i.dataset.key, value: i.checked })));
  el.querySelectorAll("select[data-key]").forEach(i => i.addEventListener("change", () => send({ type: "settings_set", key: i.dataset.key, value: i.value })));
  el.querySelectorAll("button[data-save]").forEach(b => b.addEventListener("click", e => { e.preventDefault(); const i = el.querySelector(`input[data-key="${b.dataset.save}"]`); send({ type: "settings_set", key: b.dataset.save, value: i.value.trim() }); i.value = ""; say("Saved. Checking the model…"); }));
  el.querySelectorAll("button[data-clear]").forEach(b => b.addEventListener("click", e => { e.preventDefault(); send({ type: "settings_set", key: b.dataset.clear, value: "" }); }));
  el.querySelectorAll("input[data-text]").forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); send({ type: "settings_set", key: i.dataset.key, value: i.value.trim() }); i.value = ""; } }));
}
function voiceLine() {
  const v = state?.voice; if (!v) return "voice: …";
  const model = v.provider ? `${v.provider} · ${v.model}` : "none (hover takes are free; set an API key in Settings for chat and notes)";
  const b = v.budget;
  return `Voice model: ${model}${v.openai ? ` (fast: ${v.openai.fast})` : ""}${v.jev?.configured ? ` · Jev on${v.jev.stats?.credits != null ? ` (${v.jev.stats.credits} credits)` : ""}` : " · Jev off"}${v.stats?.calls ? ` · ${v.stats.calls} calls, ${Math.round((v.stats.inTokens || 0) / 1000)}k tokens` : ""}${b ? ` · AI spend ${b.month}: $${b.usd.toFixed(2)} of $${b.limit}${b.usd >= b.limit ? " (STOPPED)" : ""}` : ""}`;
}
function renderAdvice(insights, patterns) {
  const box = $("#advice-list");
  box.innerHTML = (insights || []).map(i => `<div class="insight ${i.kind}">${esc(i.text)}</div>`).join("") || `<div class="muted">Nothing yet.</div>`;
  if (patterns?.length) box.innerHTML += `<div class="muted" style="margin-top:6px">Patterns (≥3 trades): ${patterns.slice(0, 8).map(p => `${esc(p.label)} ${Math.round(p.winRate * 100)}% (${p.n})`).join(" · ")}</div>`;
}
function renderDuel(r) {
  const el = $("#duel-result");
  const who = r.winner === "home" ? "🏆 Your Jimo won!" : r.winner === "guest" ? `😿 ${esc(r.guest.name)} won.` : "🤝 Draw.";
  el.innerHTML = `<div class="insight ${r.winner === "home" ? "good" : "bad"}"><b>${who}</b><br>${r.tokens} tokens · you ${r.home.points} pts (${Math.round(r.home.accuracy * 100)}%) vs ${esc(r.guest.name)} [${esc(r.guest.stage || "?")}] ${r.guest.points} pts (${Math.round(r.guest.accuracy * 100)}%)</div>` +
    (r.highlights || []).slice(0, 5).map(h => `<div class="muted">$${esc(h.symbol)}: you ${h.home} / them ${h.guest} · right ${h.right} (${h.rugged ? "RUG" : (h.pnlPct > 0 ? "+" : "") + h.pnlPct + "%"})</div>`).join("");
  showPanel("profile");
}
$("#btn-name").addEventListener("click", () => send({ type: "profile", name: $("#owner-name").value.trim() }));
let walletsShown = "";
function renderWallets(list) {
  const key = JSON.stringify(list); if (key === walletsShown) return; walletsShown = key;
  const el = $("#wallet-list");
  if (!list.length) { el.innerHTML = "No wallets. Add yours so Jimo can follow your real trades."; return; }
  el.innerHTML = list.map(w => `<div class="wallet"><span class="${w.watching ? "on" : "off"}" title="${w.watching ? "watching" : "connecting to the RPC…"}">●</span><code title="${esc(w.address)}">${esc(w.address)}</code><span class="lbl">${esc(w.label || "")}</span><span class="lbl">${w.positions ? w.positions + " open" : ""}</span><button data-remove="${esc(w.address)}" title="Remove">✕</button></div>`).join("");
  el.querySelectorAll("button[data-remove]").forEach(b => b.addEventListener("click", () => { send({ type: "wallet_remove", address: b.dataset.remove }); }));
}
function addWallet() {
  const address = $("#wallet-addr").value.trim(); if (!address) return;
  send({ type: "wallet_add", address, label: $("#wallet-label").value.trim() });
  $("#wallet-addr").value = ""; $("#wallet-label").value = "";
}
$("#btn-wallet-add").addEventListener("click", addWallet);
// the modes: one click toggles a tier; the state comes back from the core
// the panel's switch and the palette's are one: a click on either flips both at once
for (const b of document.querySelectorAll("#modes button, #fmodes button")) b.addEventListener("click", () => { const on = !b.classList.contains("on"); for (const x of document.querySelectorAll(`#modes button[data-mode="${b.dataset.mode}"], #fmodes button[data-mode="${b.dataset.mode}"]`)) x.classList.toggle("on", on); send({ type: "settings_set", key: b.dataset.mode, value: on }); });
// the wallet book: who is behind a wallet (KOL, smart, farmer…), yours to label and import
let bookShown = "";
function renderBook(b) {
  if (!b) return;
  if (b.stats) $("#book-stat").textContent = `${b.stats.labels} labelled · ${b.stats.gmgn} GMGN-tagged · ${b.stats.learned} learned${b.gmgn?.configured ? "" : " · no GMGN key"}`;
  if (b.stats && $("#preset-stat")) $("#preset-stat").textContent = `${b.stats.preset || 0} graded by you · ${b.stats.judged || 0} judged by Jimo`;
  if (b.discovered) renderDiscovered(b.discovered);
  const key = JSON.stringify(b.labels); if (key === bookShown) return; bookShown = key;
  const el = $("#book-list");
  if (!b.labels?.length) { el.innerHTML = "No labelled wallets yet. Add one (Cupsey: kol, farmer) or import a list."; return; }
  el.innerHTML = b.labels.map(w => `<div class="wallet"><code title="${esc(w.address)}">${esc(w.address)}</code><span class="lbl name">${esc(w.name || (w.twitter ? "@" + w.twitter : ""))}</span><span class="lbl tags">${(w.tags || []).map(esc).join(" ")}</span>${w.rep ? `<span class="lbl" title="seen ${w.rep.seen}, ${w.rep.pumps} pumps, ${w.rep.rugs} rugs">${w.rep.seen}×</span>` : ""}<button data-unlabel="${esc(w.address)}" title="Remove">✕</button></div>${w.note ? `<div class="muted note">${esc(w.note)}</div>` : ""}`).join("");
  el.querySelectorAll("button[data-unlabel]").forEach(b => b.addEventListener("click", () => send({ type: "book_unlabel", address: b.dataset.unlabel })));
}
// Wallet Discovery's list: name, class, how far it beats the room, recent vs older trades
let discShown = "";
function renderDiscovered(d) {
  const key = JSON.stringify(d); if (key === discShown) return; discShown = key;
  const stat = $("#disc-stat"), el = $("#disc-list"); if (!stat || !el) return;
  if (!d.on) { stat.textContent = "off (⚙ Wallet Discovery)"; el.innerHTML = ""; return; }
  stat.textContent = Object.entries(d.counts || {}).map(([k, n]) => `${n} ${k}`).join(" · ") || "nothing yet: open token pages and let the tape run";
  const p = v => (v == null ? "?" : `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%`);
  el.innerHTML = (d.wallets || []).map(w => `<div class="wallet"><code title="${esc(w.address)}">${esc(w.address.slice(0, 4))}…</code><span class="lbl name">${esc(w.name || "")}</span><span class="lbl tags">${esc(w.class || "")}</span><span class="lbl" title="${esc(w.why || "")}">${w.excess != null ? `excess ${p(w.excess)}` : ""}${w.recent != null && w.old != null ? ` · ${p(w.old)} → ${p(w.recent)}` : ""}</span><button data-copy="${esc(w.address)}" title="Copy the address">⧉</button></div>`).join("");
  el.querySelectorAll("button[data-copy]").forEach(b => b.addEventListener("click", () => copyText(b.dataset.copy)));
}
function addBook() {
  const address = $("#book-addr").value.trim(); if (!address) return;
  send({ type: "book_label", address, name: $("#book-name").value.trim(), tags: $("#book-tags").value.trim(), note: $("#book-note").value.trim() });
  for (const id of ["#book-addr", "#book-name", "#book-tags", "#book-note"]) $(id).value = "";
}
$("#btn-book-add").addEventListener("click", addBook);
$("#book-note").addEventListener("keydown", e => { if (e.key === "Enter") addBook(); });
$("#file-book").addEventListener("change", async e => { const f = e.target.files?.[0]; if (f) { send({ type: "book_import", text: await f.text() }); say("Reading the list…"); } e.target.value = ""; });
$("#wallet-addr").addEventListener("keydown", e => { if (e.key === "Enter") addWallet(); });
$("#btn-copy-id").addEventListener("click", () => copyText($("#owner-id").textContent));
// the export needs the session too (it carries the identity): it rides in the address
$("#btn-export").addEventListener("click", () => window.open(`http://${location.host || "127.0.0.1:8787"}/api/export?s=${encodeURIComponent(session)}`, "_blank"));
$("#btn-backup").addEventListener("click", () => window.open(`http://${location.host || "127.0.0.1:8787"}/api/export?secret=1&s=${encodeURIComponent(session)}`, "_blank"));
async function readFile(input) { const f = input.files?.[0]; if (!f) return null; try { return JSON.parse(await f.text()); } catch { say("Invalid file."); return null; } }
$("#file-import").addEventListener("change", async e => { const data = await readFile(e.target); if (data) { say("Importing…"); send({ type: "import", data }); } e.target.value = ""; });
$("#file-duel").addEventListener("change", async e => { const data = await readFile(e.target); if (data) { say(`Battle against ${data.owner?.name || "?"}…`, "call"); pet.call(); send({ type: "duel", data }); } e.target.value = ""; });

// HUD tooltips: any element's `title` becomes a Jimo tip, so the system never draws its own box
const tipEl = document.createElement("div"); tipEl.id = "tip"; tipEl.className = "hidden"; document.body.appendChild(tipEl);
function adoptTitles(root) { for (const el of root.querySelectorAll ? [root, ...root.querySelectorAll("[title]")] : []) if (el.getAttribute && el.getAttribute("title")) { el.dataset.tip = el.getAttribute("title"); el.removeAttribute("title"); } }
adoptTitles(document.body);
new MutationObserver(ms => { for (const m of ms) { if (m.type === "attributes") adoptTitles(m.target); for (const n of m.addedNodes) if (n.nodeType === 1) adoptTitles(n); } }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
let tipTarget = null;
document.addEventListener("mouseover", e => {
  const el = e.target.closest?.("[data-tip]"); if (!el || el === tipTarget) return;
  if (el.closest?.("#free-pet") && document.getElementById("fbubble")?.classList.contains("on")) return;   // the sprite's tip would cover the bubble's buttons
  tipTarget = el; tipEl.textContent = el.dataset.tip; tipEl.classList.remove("hidden");
  const r = el.getBoundingClientRect(), tw = Math.min(300, tipEl.offsetWidth || 240);
  tipEl.style.left = `${Math.max(6, Math.min(innerWidth - tw - 6, r.left))}px`;
  tipEl.style.top = `${r.bottom + 6 + tipEl.offsetHeight > innerHeight ? r.top - tipEl.offsetHeight - 6 : r.bottom + 6}px`;
});
document.addEventListener("mouseout", e => { if (tipTarget && !tipTarget.contains(e.relatedTarget)) { tipTarget = null; tipEl.classList.add("hidden"); } });

$("#power").addEventListener("change", e => send({ type: "power", on: e.target.checked }));
$("#btn-sleep").addEventListener("click", () => send({ type: state?.needs?.asleep ? "wake" : "sleep" }));
$("#btn-close").addEventListener("click", () => window.close());
$("#pet").addEventListener("click", () => {
  if (free?.on) return;   // free mode: the click opens the palette (handled by the sprite wrapper)
  // with a token page open, a click on Jimo is a hardscan of that token; otherwise a stroke
  const focusMint = state?.feeds?.screen?.focus?.mint;
  if (focusMint) { send({ type: "hardscan", mint: focusMint }); pet.call(); }
  else { send({ type: "stroke" }); pet.petted(); }
});
$("#btn-analyze").addEventListener("click", analyze);
$("#ca").addEventListener("keydown", e => { if (e.key === "Enter") analyze(); });
function analyze() {
  const v = $("#ca").value.trim(); const m = v.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  if (!m) return say("That does not look like a CA.");
  send({ type: "analyze", mint: m[0] }); $("#ca").value = ""; pet.joy();
}
// --- free mode: Jimo loose on the screen (the default in the overlay and in the extension)
{
  const api = window.jimoOverlay;
  const bridge = embed
    ? { open: url => window.parent.postMessage({ type: "jimo:open", url }, "*"), size: s => s && window.parent.postMessage({ type: "jimo:size", w: s.w, h: s.h }, "*"), say: m => window.parent.postMessage({ type: "jimo:say", ...m }, "*"), sayHide: () => window.parent.postMessage({ type: "jimo:say-hide" }, "*"), setFree: on => window.parent.postMessage({ type: "jimo:free", on }, "*") }
    : api?.setInteractive ? { setInteractive: api.setInteractive, hits: api.hits, moveBy: api.moveBy, setFree: api.setFree, moved: api.moved, copy: api.copy, open: api.open } : null;
  free = installFree({ $, send, pet, getState: () => state, getFocus: () => currentFocus || state?.feeds?.screen?.focus || null, symbolOf, bridge, embed, esc, takeHtml, plain });
  window.jimoFree = free;   // for tests
  let pref = null; try { pref = localStorage.getItem("jimo.ui"); } catch { /* no storage */ }
  if ((overlay || embed) && pref !== "panel") free.enter();
}
connect();

// the trader files: the preset you grade, the judgment Jimo writes
$("#btn-preset")?.addEventListener("click", async () => { const r = await send({ type: "preset_export" }); if (r?.path) $("#preset-stat").textContent = `${r.created ? "created" : "exists"}: ${r.path} (${r.rows} wallets)`; });
$("#btn-preset-reload")?.addEventListener("click", async () => { const r = await send({ type: "preset_reload" }); if (r) $("#preset-stat").textContent = `${r.rows} wallets graded by you${r.changed ? " (reloaded)" : ""}`; });
$("#btn-judgment")?.addEventListener("click", async () => { const r = await send({ type: "judgment" }); if (r?.file) $("#preset-stat").textContent = `${r.wallets.length} judged · ${r.file}`; });

// --- sizes: the live feed height is remembered here; the grip resizes the window itself
(() => {
  const lines = $("#live-lines"), grip = $("#grip");
  const setLive = h => { const v = Math.max(40, Math.min(420, Math.round(h))); lines.style.maxHeight = `${v}px`; try { localStorage.setItem("jimo.liveHeight", String(v)); } catch { /* no storage */ } };
  try { const saved = Number(localStorage.getItem("jimo.liveHeight")); if (saved) setLive(saved); } catch { /* no storage */ }
  if (grip) {
    if (!window.jimoOverlay?.resizeBy) grip.hidden = true;
    else grip.addEventListener("pointerdown", e => {
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      let x = e.screenX, y = e.screenY, busy = false;
      const move = async ev => { if (busy) return; const dw = ev.screenX - x, dh = ev.screenY - y; if (!dw && !dh) return; busy = true; x = ev.screenX; y = ev.screenY; try { await window.jimoOverlay.resizeBy(dw, dh); } catch { /* no window */ } busy = false; };
      const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); };
      grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up);
    });
  }
})();

// --- fold: the trench bars, the modes and the CA box out of the way; remembered
(() => {
  const fold = $("#fold"); if (!fold) return;
  const apply = on => { document.body.classList.toggle("folded", on); try { localStorage.setItem("jimo.folded", on ? "1" : "0"); } catch { /* no storage */ } };
  try { if (localStorage.getItem("jimo.folded") === "1") apply(true); } catch { /* no storage */ }
  fold.addEventListener("click", () => apply(!document.body.classList.contains("folded")));
})();
// --- mini: the whole HUD becomes its header with the last line Jimo said; the window follows
(() => {
  const btn = $("#btn-mini"); if (!btn) return;
  let mini = false;
  const apply = async on => { mini = on; document.body.classList.toggle("mini", on); btn.textContent = on ? "▔" : "▁"; btn.title = on ? "Restore" : "Minimize to a bar (click again to restore)"; try { await window.jimoOverlay?.setMini?.(on); } catch { /* browser */ } };
  btn.addEventListener("click", () => apply(!mini));
  $("#minisay")?.addEventListener("dblclick", () => apply(false));
})();

// --- the history drawer: everything Jimo said, out of the way until asked for
(() => {
  const btn = $("#btn-history"), close = $("#btn-history-close"); if (!btn) return;
  const apply = on => { document.body.classList.toggle("history", on); btn.classList.toggle("on", on); try { localStorage.setItem("jimo.history", on ? "1" : "0"); } catch { /* no storage */ } };
  btn.addEventListener("click", () => apply(!document.body.classList.contains("history")));
  close?.addEventListener("click", () => apply(false));
  try { if (localStorage.getItem("jimo.history") === "1") apply(true); } catch { /* no storage */ }
})();
