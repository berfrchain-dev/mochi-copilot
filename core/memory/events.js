// What Jimo lived, as memories. Every function here turns one event into one memory
// item: a short English text with exact numbers, the entities in it (the token, its dev, the
// wallets, the narrative), tags to scope a recall, and a document id so the same event written
// twice (a restart, the backfill) replaces itself instead of piling up.
//
// Two strategies (core/memory/index.js sets them on the bank):
//   (default)  "chunks": the text is kept as written, no model call. Jimo's own events are
//              already facts; a model would only re-word them and cost a call each.
//   "owner"    the owner's words (an explained lesson, a chat message): a model extracts the
//              facts and preferences in them, because what he means is not in a fixed shape.
// Outside text (token names, the owner's notes) is cleaned and length-capped here; whatever comes
// back out of the memory goes into a prompt only inside a <data-memory> block (core/guard.js).
import { clean, label, injection, defang } from "../guard.js";
import { traitsOf } from "../life/advisor.js";

const short = a => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "?");
const pct = v => (v == null ? "?" : `${v > 0 ? "+" : ""}${Math.round(v * 10) / 10}%`);
const usd = v => (v == null ? "?" : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}k` : `$${Math.round(v)}`);
const iso = at => new Date(at || Date.now()).toISOString();
const sym = t => label(t?.symbol || "", 16) || (t?.mint ? t.mint.slice(0, 6) : "?");
const tok = t => `$${sym(t)}${t?.name && label(t.name, 32) !== sym(t) ? ` (${label(t.name, 32)})` : ""}`;
const CALL = { skip: "SKIP", watch: "WATCH", ape_small: "SMALL APE", ape: "APE" };
const tags = (...xs) => [...new Set(xs.flat().filter(Boolean).map(x => String(x).toLowerCase().replace(/[^a-z0-9:_\-.]/g, "").slice(0, 40)))];
const ents = (...xs) => xs.flat().filter(e => e && e.text).map(e => ({ text: String(e.text).slice(0, 80), type: e.type }));
const tokenEnts = t => ents({ text: `$${sym(t)}`, type: "TOKEN" }, t?.mint && { text: t.mint, type: "MINT" }, t?.creator && { text: t.creator, type: "DEV" });
const outcomeWord = (pnl, rugged) => (rugged ? "rugged" : pnl == null ? "unknown" : pnl >= 20 ? "pumped" : pnl <= -35 ? "dumped" : "flat");

// A token graded by the market: what Jimo called, why, and what happened. The core lesson.
// record: a live scan record (with token, verdict, entry, market...) or a row of outcomes.jsonl.
export function gradeMemory(record, { pnlPct = null, rugged = false, right = null, minutes = 10, horizons = null, at = null } = {}) {
  const t = record.token || { mint: record.mint, symbol: record.symbol, name: record.name, platform: record.platform };
  if (!t.mint) return null;
  const e = record.entry || {}, called = e.call || CALL[record.verdict?.action || record.taken] || "WATCH";
  const tr = record.token ? traitsOf(record) : {};
  const named = (record.wallets?.named || []).slice(0, 4);
  const wallets = named.map(n => typeof n === "string" ? label(n, 40) : `${label(n.name || "", 20) || short(n.address)} (${(n.tags || []).join("/")})`);
  const reasons = (record.reasons || record.verdict?.reasons || []).slice(0, 4).map(r => clean(r, 90));
  const path = horizons ? Object.entries(horizons).filter(([, o]) => o).map(([h, o]) => `${h.replace("h", "")} min ${o.rugged ? "rug" : pct(o.pnl ?? o.pnlPct)}`).join(", ") : null;
  const what = outcomeWord(pnlPct, rugged), rightCall = right ? CALL[right] || String(right).toUpperCase() : null;
  const text = [
    `Graded ${tok(t)}: Jimo said ${called}${e.phase ? ` (phase ${e.phase}${e.tier ? `, ${e.tier}` : ""}${e.conviction != null ? `, conviction ${Math.round(e.conviction * 100)}` : ""})` : ""}.`,
    `${minutes} min later the token ${what === "flat" ? `was flat at ${pct(pnlPct)}` : what === "unknown" ? "had no price" : rugged ? "had rugged" : `had ${what} ${pct(pnlPct)}`}${rightCall ? `; the right call was ${rightCall}, so Jimo was ${rightCall === called ? "right" : "wrong"}` : ""}.`,
    path ? `Path: ${path}.` : null,
    tr.mcap || record.market?.mcapUsd ? `At the call: mcap ${tr.mcap || usd(record.market?.mcapUsd)}${tr.age ? `, age ${tr.age}` : ""}${tr.meta && tr.meta !== "none" ? `, narrative "${label(tr.meta, 20)}"` : ""}${t.platform ? `, ${label(t.platform, 16)}` : ""}${tr.bundled != null ? `, ${tr.bundled ? "bundled" : "not bundled"}` : ""}${tr.devHeavy ? ", dev heavy" : ""}${tr.socials ? `, socials ${tr.socials}` : ""}.` : null,
    reasons.length ? `Reasons given: ${reasons.join("; ")}.` : null,
    wallets.length ? `Named wallets in it: ${wallets.join(", ")}.` : null,
    t.creator ? `Dev ${short(t.creator)}.` : null,
  ].filter(Boolean).join(" ").replace(/\s+/g, " ");
  return {
    content: text, timestamp: iso(at || record.at), context: "a token Jimo called, graded by the market",
    document_id: `grade:${t.mint}`, tags: tags("market", "grade", `call:${called.replace(" ", "_")}`, `result:${what}`, e.tier && `tier:${e.tier}`, tr.meta && tr.meta !== "none" && `meta:${tr.meta}`),
    metadata: { kind: "grade", mint: t.mint, symbol: sym(t), call: called, pnl: pnlPct == null ? "" : String(Math.round(pnlPct)), rugged: String(!!rugged), right: rightCall || "" },
    entities: ents(tokenEnts(t), tr.meta && tr.meta !== "none" && { text: tr.meta, type: "NARRATIVE" }, named.map(n => n?.address && { text: n.address, type: "WALLET" })),
  };
}

// The owner closed a trade: his result, held how long, and whether he followed Jimo.
export function tradeMemory(row, record = null) {
  if (!row?.mint || row.pnlPct == null) return null;
  const t = record?.token || { mint: row.mint, symbol: row.symbol };
  const tr = row.traits || (record ? traitsOf(record) : {});
  const held = row.heldMs != null ? `${Math.max(1, Math.round(row.heldMs / 60000))} min` : "?";
  const jimo = row.jimo ? CALL[row.jimo] || row.jimo : null;
  const text = `The owner closed ${tok(t)} at ${pct(row.pnlPct)} after ${held}${jimo ? `; Jimo had said ${jimo}${row.followed != null ? (row.followed ? " and he followed it" : " and he went against it") : ""}` : ""}.${tr.mcap ? ` Bought at mcap ${tr.mcap}${tr.age ? `, age ${tr.age}` : ""}${tr.meta && tr.meta !== "none" ? `, narrative "${label(tr.meta, 20)}"` : ""}${tr.bundled != null ? `, ${tr.bundled ? "bundled" : "not bundled"}` : ""}${tr.hour ? `, in the ${tr.hour}` : ""}.` : ""}`;
  return {
    content: text, timestamp: iso(row.at), context: "the owner's own trade and its result",
    document_id: `trade:${row.mint}:${row.at || 0}`, tags: tags("owner", "trade", row.pnlPct > 0 ? "result:win" : "result:loss", tr.meta && tr.meta !== "none" && `meta:${tr.meta}`),
    metadata: { kind: "trade", mint: row.mint, symbol: sym(t), pnl: String(Math.round(row.pnlPct)), followed: row.followed == null ? "" : String(row.followed) },
    entities: ents(tokenEnts(t), tr.meta && tr.meta !== "none" && { text: tr.meta, type: "NARRATIVE" }),
  };
}

// A rug the tape saw (core/scan/ruggers.js row): who dumped, who fed it.
export function rugMemory(r) {
  if (!r?.mint || !(r.bite > 0) || r.bite > 1.02) return null;   // an impossible bite is a wrong number, never a memory
  const t = { mint: r.mint, symbol: r.symbol, creator: r.dev };
  const text = `RUG on ${tok(t)}: the sells of 15 s took ${Math.round(Math.min(1, r.bite) * 100)}% of the pool. Dumper ${short(r.dumper)}${r.dev ? `, dev ${short(r.dev)}` : ""}${r.feeders?.length ? `, ${r.feeders.length} wallet(s) fed the dumper first (${r.feeders.slice(0, 3).map(short).join(", ")})` : ""}.`;
  return {
    content: text, timestamp: iso(r.at), context: "a rug Jimo saw happen on the tape",
    document_id: `rug:${r.mint}`, tags: tags("market", "rug"),
    metadata: { kind: "rug", mint: r.mint, symbol: sym(t), bite: String(r.bite) },
    entities: ents(tokenEnts(t), r.dumper && { text: r.dumper, type: "WALLET" }, (r.feeders || []).slice(0, 5).map(f => ({ text: f, type: "WALLET" }))),
  };
}

// The owner explained a 👍/👎 (core/voice/lessons.js row): his words, read by a model for what they mean.
export function lessonMemory(row) {
  if (!row?.lesson && !row?.note) return null;
  const note = defang(clean(row.note || "", 600)), lesson = defang(clean(row.lesson || "", 300)), line = defang(clean(row.line || "", 200));
  if (injection(`${note} ${lesson}`)) return null;
  const t = row.mint ? { mint: row.mint, symbol: row.symbol } : null;
  const text = `The owner ${row.good ? "liked" : "disliked"} Jimo's ${row.kind || "line"}${t ? ` on ${tok(t)}` : ""}${line ? ` ("${line}")` : ""}. His words: "${note}". Lesson Jimo took (${row.category || "other"}, ${row.scope || "general"}${row.direction ? `, ${row.direction}` : ""}): ${lesson}`;
  return {
    content: text, timestamp: iso(row.at), context: "the owner teaching Jimo how he wants it to read and talk", strategy: "owner",
    document_id: `lesson:${row.at || 0}`, tags: tags("owner", "lesson", row.category && `topic:${row.category}`),
    metadata: { kind: "lesson", mint: row.mint || "", category: row.category || "", good: String(!!row.good) },
    entities: t ? tokenEnts(t) : [],
  };
}

// A thumbs up or down with no words: cheap taste, kept as it is.
export function voteMemory({ good, kind, tag, mint = null, symbol = null, text = "", at = Date.now() }) {
  const t = mint ? { mint, symbol } : null, line = defang(clean(text, 200));
  return {
    content: `The owner ${good ? "liked" : "disliked"} Jimo's ${kind || "line"}${tag ? ` (${clean(tag, 30)})` : ""}${t ? ` on ${tok(t)}` : ""}${line ? `: "${line}"` : ""}.`,
    timestamp: iso(at), context: "the owner's thumbs on what Jimo said", document_id: `vote:${at}`,
    tags: tags("owner", "vote", good ? "vote:up" : "vote:down", kind && `kind:${kind}`),
    metadata: { kind: "vote", good: String(!!good), alert: tag || "", mint: mint || "" }, entities: t ? tokenEnts(t) : [],
  };
}

// The owner talked to Jimo: his message (and the gist of the answer), read for preferences and facts.
export function chatMemory({ question, answer = "", mint = null, symbol = null, at = Date.now() }) {
  const q = defang(clean(question, 700));
  if (!q || q.length < 12 || injection(q)) return null;   // "ok", "lol" and orders aimed at the model teach nothing
  const t = mint ? { mint, symbol } : null;
  return {
    content: `The owner wrote to Jimo${t ? ` while on ${tok(t)}` : ""}: "${q}"${answer ? `. Jimo answered: "${defang(clean(answer, 300))}"` : ""}`,
    timestamp: iso(at), context: "a chat between the owner and Jimo", strategy: "owner", document_id: `chat:${at}`,
    tags: tags("owner", "chat"), metadata: { kind: "chat", mint: mint || "" }, entities: t ? tokenEnts(t) : [],
  };
}

// The owner (or Jimo's Wallet Discovery) named a wallet.
export function walletMemory({ address, name = null, tags: wt = [], note = null, source = "owner", at = Date.now() }) {
  if (!address) return null;
  const who = label(name || "", 24) || short(address), n = note ? defang(clean(note, 200)) : "";
  if (n && injection(n)) return null;
  const by = source === "jimo-discovery" ? "Jimo's Wallet Discovery" : source === "jimo" ? "Jimo" : "The owner";
  return {
    content: `${by} labelled wallet ${who} (${address}) as ${(wt || []).join(", ") || "tracked"}${n ? `: "${n}"` : ""}.`,
    timestamp: iso(at), context: "who a wallet is", document_id: `wallet:${address}`,
    tags: tags("wallet", source === "owner" || /tracker|import|preset/.test(source) ? "owner" : "market", (wt || []).map(x => `wtag:${x}`)),
    metadata: { kind: "wallet", address, source }, entities: ents({ text: address, type: "WALLET" }, name && { text: who, type: "PERSON" }),
  };
}

// The query a recall about this token starts from: what it is, who made it, who is in it.
export function tokenQuery(card) {
  const t = card?.token || card || {};
  const tr = card?.token ? traitsOf(card) : {};
  const named = (card?.wallets?.named || []).slice(0, 3).map(n => label(typeof n === "string" ? n : n.name || "", 20)).filter(Boolean);
  return clean([`$${sym(t)}`, t.name && label(t.name, 32), tr.meta && tr.meta !== "none" && `${tr.meta} narrative`, tr.mcap && `mcap ${tr.mcap}`, t.platform, t.creator && `dev ${t.creator}`, named.length && `wallets ${named.join(", ")}`].filter(Boolean).join(" · "), 400);
}
