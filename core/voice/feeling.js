// Jimo's feeling, on demand (the icons around him):
//   tokenFeeling   the open token: should the owner enter? The playbook's read (it already weighs
//                  the holders, the clusters, the tape and the chart) answers at once; Jev (one
//                  credit, ~3.5 s, cached) sharpens the vibe and the risk when it answers in time.
//                  An interesting entry comes as a market-cap band in short numbers (20k-25k, 1M).
//   volumeFeeling  Solana's meme volume today, in one line, with the reason.
import { calibrate } from "./router.js";
import { observe } from "../scan/features.js";

const short = v => (v == null ? null : v >= 1e9 ? `${+(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `${+(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : `${Math.round(v)}`);
const ANSWER = { "APE": "yes, enter", "SMALL APE": "enter small", "WATCH": "not yet", "WAIT DIP": "wait for the dip", "SKIP": "stay out" };
const ZONE = { "entry zone": "entry", "pullback zone": "dip buy", "breakout zone": "breakout" };
const JEV_WAIT_MS = 5000;

export async function tokenFeeling(copilot, mint) {
  if (copilot.hibernating) return { ok: false, error: "zzz… asleep. Wake me first." };
  mint = mint || copilot.focus?.mint || copilot.screen?.hover || null;
  if (!mint) return { ok: false, error: "Open a token page first: I read the one in front of you." };
  const record = copilot.scanner?.get(mint);
  if (!record?.entry) {
    copilot.scanner?.submit?.({ mint, feed: "feeling" }, { priority: 4 });
    return { ok: false, error: "First read of this token is running: ask me again in a few seconds." };
  }
  const card = copilot.scanner.card(record), e = record.entry, sym = record.token.symbol || mint.slice(0, 6);
  // Jev, when it answers in time (a cached judgment is instant)
  let judged = null;
  try { judged = await Promise.race([copilot.jarvis?.jev?.judge?.(card) ?? null, new Promise(r => setTimeout(() => r(null), JEV_WAIT_MS))]); } catch { judged = null; }
  const j = judged ? calibrate(card, judged) : null;
  // the answer: the playbook's call; a Jev FUD backed by a hard fact turns an enter into a wait
  let call = e.call || "WATCH";
  if (j?.vibe === "fud" && (call === "APE" || call === "SMALL APE")) call = "WATCH";
  const answer = ANSWER[call] || "not yet";
  const mcap = record.market?.mcapUsd ?? null;
  const zone = e.mcZone && call !== "SKIP" ? e.mcZone : null;
  const risk = j?.risk != null ? (j.risk >= 0.66 ? "high" : j.risk >= 0.33 ? "mid" : "low") : null;
  // the trader brain on this moment's reading (tape, focus and all), not the first scan's
  let brain = null;
  try { const d = copilot.brain?.kind === "trader" ? await copilot.brain.decide(observe(record, copilot.world.senses())) : null; brain = d?.trader || null; } catch { brain = null; }
  // the brain says yes when it ranks the token in its top tenth (a lotto bag) or calls a full ape
  const edge = brain && (brain.action === 2 || brain.action === 3);
  const brainSays = !brain ? null : brain.rank != null ? `top ${Math.max(1, Math.round((1 - brain.rank) * 100))}%${brain.moonX != null ? ` · 2x ×${brain.moonX}` : ""}` : `${brain.expectedPct > 0 ? "+" : ""}${Math.round(brain.expectedPct)}%`;
  const stats = [
    ...(zone ? [{ k: ZONE[zone.what] || "entry", v: `${short(zone.lo)}–${short(zone.hi)}`, tone: "g" }] : []),
    ...(brain ? [{ k: "brain", v: `${brainSays} · ${brain.action === 3 ? "full bag" : brain.action === 2 ? "lotto bag" : "no edge"}`, tone: edge ? "g" : (brain.rugX ?? 1) >= 1.5 || brain.rug >= 0.15 || (brain.rank != null && brain.rank < 0.3) ? "r" : "y" }] : []),
    ...(mcap ? [{ k: "mcap", v: short(mcap), tone: "y" }] : []),
    ...(risk ? [{ k: "risk", v: risk, tone: risk === "high" ? "r" : risk === "mid" ? "y" : "g" }] : []),
    ...(j?.vibe ? [{ k: "vibe", v: j.vibe, tone: j.vibe === "fud" ? "r" : j.vibe === "hype" ? "g" : "y" }] : []),
  ];
  const why = (call === "WATCH" || call === "WAIT DIP") && e.flipLine ? `flips if: ${e.flipLine}` : e.whyLine || null;
  const head = `$${sym}: ${answer}${e.chartPhase ? ` (${e.chartPhase})` : ""}`;
  const text = `🔮 ${head} · ${stats.map(x => `${x.k} ${x.v}`).join(" · ")}${why ? `. ${why}` : ""}`;
  return { ok: true, mint, symbol: sym, call, text, card: { head, stats, line: why ? why.slice(0, 140) : null }, jev: !!judged, brain };
}

export function volumeFeeling(copilot) {
  if (copilot.hibernating) return { ok: false, error: "zzz… asleep. Wake me first." };
  const p = copilot.pulse; if (!p?.at) return { ok: false, error: "No read of the market yet: give me a minute." };
  const snap = p.snapshot(), why = p.why?.() || { lines: [] };
  const mood = { dead: "dead 💤", cold: "cold 🧊", ok: "normal", hot: "hot 🔥", euphoric: "euphoric 🚀" }[snap.regime] || snap.label;
  const reason = (why.lines || []).slice(0, 2).join("; ");
  const text = `📊 Solana memes are ${mood} today (${snap.score}/100)${reason ? `: ${reason}` : ""}.`;
  return { ok: true, text: text.length > 190 ? `${text.slice(0, 187)}…` : text };
}
