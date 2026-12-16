// Wallet Discovery: which wallets on the tokens you watch are worth a name, and which only look it.
// Only what Jimo saw on the tape of a token it watched counts: a position is a buy it saw, and the
// sells after it. A good wallet has BOTH a high realized PnL (in SOL and in %) and a high win rate
// (the share of its closed positions in profit), across several tokens, not on one lucky one.
// A high PnL is not enough. A wallet is "washed" in two ways and both are read here:
//   washed      washed-up: it printed before, it bleeds lately (its older trades strong, its recent
//               ones weak, against the same room), or a wallet Jimo named good whose record since
//               the naming turned bad (it keeps its name)
//   washtrader  its PnL is not trading: tokens SENT to it by other wallets and sold as if bought
//               (the owner's "washed": fed by transfers), quick round trips that made nothing,
//               profit from tokens it launched or was bundled / linked into, or a huge turnover
//               that nets to zero
// and three more for what the book already knew: bot (base fee only on the transactions read
// whole, or the room's shortest holds at its smallest sizes), insider (buys its own launches, or
// keeps landing early on one creator's launches) and good.
//
// Received tokens carry a cost: their worth in SOL at the market price the moment they arrived,
// so a bag sent for free and sold is no profit. Pure: the inputs are the raw ledger entries the
// book keeps (walletbook.observe), the output a class with a short "why". Every cut is a
// percentile of the cohort seen this pass (the wallets with enough sample); only the minimum
// samples are fixed. The good cuts move with what the named wallets did next (calibrate()).
import { CONDUCT } from "../collection/conduct.js";

// the samples a judgment needs before it speaks
export const MIN = { graded: 4, closed: 4, tokens: 3, washed: 8, readTx: 5, quick: 3, holds: 3, cohort: 10, history: 10, post: 3, judged: 10, newEvidence: 5 };
// the cohort cuts (percentiles of the room); good's pnl / win cuts are the base the learning moves
export const CUT = { pnl: 0.8, win: 0.75, washedOld: 0.7, washedRecent: 0.4, turnover: 0.95, flatNet: 0.1, botFee: 0.9, botFast: 0.1 };
const STEP = { size: 0.05, min: -2, max: 3 };   // one learning step moves both good cuts by 5 points
const QUICK_MS = CONDUCT.churnMs;   // a round trip under a minute (core/collection/conduct.js churn)
const FLAT = 0.02;                  // ... that made under 2% either way: volume, not trading (same rule)
const CONCENTRATED = 0.7;           // one token carrying 70%+ of the profit is luck, not skill
const FED = 0.5, FED_LINKED = 0.2;  // most of what it sold came by transfer; a fifth is enough when the sender is its own
export const CLASSES = ["washtrader", "insider", "bot", "washed", "good"];   // ties go to the first

const sum = a => a.reduce((s, v) => s + v, 0);
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sorted = a => a.filter(Number.isFinite).sort((x, y) => x - y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// the share of the room at or under v (0-1)
export function rankIn(list, v) { if (!list?.length || v == null) return null; let n = 0; for (const x of list) if (x <= v) n++; return n / list.length; }
export function quantile(list, q) { return list?.length ? list[Math.min(list.length - 1, Math.floor(q * list.length))] : null; }
const pct = v => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%`;
const sol = v => `${v >= 0 ? "+" : "-"}${Math.abs(v) >= 10 ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(2)} SOL`;
const top = r => `top ${Math.max(1, Math.round((1 - r) * 100))}%`;
const atOf = t => t.at || t.firstBuyAt || 0;

// One position in money. Tokens in: bought + received; out: sold + sent. The cost of what was
// sold is the average cost of everything that came in, received tokens at their worth on arrival.
// A position with received tokens of unknown worth is not priced (its PnL cannot be told).
export function positionMoney(t) {
  const bought = t.bought || 0, received = t.received || 0, sold = t.sold || 0, inQty = bought + received;
  const priced = !(t.fedUnpriced > 0) && inQty > 0 && (t.buySol || 0) + (t.fedCost || 0) > 0;
  const cost = priced && sold > 0 ? ((t.buySol || 0) + (t.fedCost || 0)) * Math.min(1, sold / inQty) : null;
  const pnl = cost != null ? t.sellSol - cost : null;
  // what the position looks like when the transfers are ignored: the inflated PnL a tracker shows
  const naive = bought > 0 ? t.sellSol - t.buySol * Math.min(1, sold / bought) : t.sellSol;
  return { pnl, cost, naive, fedSold: Math.min(received, sold), sold, closed: inQty > 0 && ((sold + (t.sent || 0)) / inQty) >= 0.9 };
}

// what one wallet's ledger says, in numbers
export function metricsOf(j) {
  const pos = Object.values(j?.tokens && typeof j.tokens === "object" ? j.tokens : {}).filter(t => t && typeof t === "object");
  const money = new Map(pos.map(t => [t, positionMoney(t)]));
  // a position counts for money only when its buy was seen on the tape: a sell of a bag bought
  // before Jimo watched, or of tokens that only arrived by transfer, is not a trade it judged
  const seen = pos.filter(t => t.buys > 0 && t.buySol > 0 && t.bought > 0);
  const closed = seen.filter(t => money.get(t).closed && money.get(t).pnl != null && money.get(t).sold > 0).sort((a, b) => atOf(a) - atOf(b));
  const graded = pos.filter(t => Number.isFinite(t.grade?.excess)).sort((a, b) => atOf(a) - atOf(b));
  const excess = graded.map(t => t.grade.excess);
  const pnlSol = sum(closed.map(t => money.get(t).pnl)), costSol = sum(closed.map(t => money.get(t).cost));
  const ratio = list => { const c = sum(list.map(t => money.get(t).cost)); return c > 0 ? sum(list.map(t => t.sellSol)) / c : null; };
  const realizedOf = seen.filter(t => money.get(t).pnl != null).map(t => [t, money.get(t).pnl]);
  const plus = realizedOf.filter(([, p]) => p > 0), plusSum = sum(plus.map(([, p]) => p));
  const insidePlus = sum(plus.filter(([t]) => t.flags?.dev || t.flags?.linked).map(([, p]) => p));
  // fed: of what it sold on the positions that LOOK profitable (transfers ignored), the share that was sent to it
  const looks = pos.filter(t => money.get(t).sold > 0 && money.get(t).naive > 0);
  const fedSold = sum(looks.map(t => money.get(t).fedSold)), lookSold = sum(looks.map(t => money.get(t).sold));
  const senders = {}; for (const t of looks) for (const [a, q] of Object.entries(t.fedFrom || {})) senders[a] = (senders[a] || 0) + q;
  const fedTop = Object.entries(senders).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const half = list => [list.slice(0, Math.floor(list.length / 2)), list.slice(Math.floor(list.length / 2))];
  const [oldEx, newEx] = half(excess), [oldCl, newCl] = half(closed);
  const holds = sorted(j?.holds || []);
  const turnover = (j?.buySol || 0) + (j?.sellSol || 0);
  const wins = closed.filter(t => money.get(t).pnl > 0).length;
  return {
    positions: pos.length, tokens: seen.length, graded: excess.length, closed: closed.length, wins,
    pnlSol: closed.length ? pnlSol : null, pnlPct: costSol > 0 ? pnlSol / costSol : null, winRate: closed.length ? wins / closed.length : null,
    excessMed: median(excess), beatRate: excess.length ? excess.filter(e => e > 0).length / excess.length : null,
    oldExcess: excess.length >= MIN.washed ? median(oldEx) : null, recentExcess: excess.length >= MIN.washed ? median(newEx) : null,
    oldRealized: closed.length >= MIN.washed ? ratio(oldCl) : null, recentRealized: closed.length >= MIN.washed ? ratio(newCl) : null,
    profit: plusSum, topShare: plusSum > 0 ? Math.max(...plus.map(([, p]) => p)) / plusSum : null, insideShare: plusSum > 0 ? insidePlus / plusSum : null,
    inside: seen.filter(t => t.flags?.dev || t.flags?.linked).length, devBuys: pos.filter(t => t.flags?.dev && t.buys > 0).length,
    quick: closed.filter(t => t.flags?.quickRT).length,
    fedShare: lookSold > 0 ? fedSold / lookSold : null, fedPositions: looks.filter(t => (t.received || 0) > 0).length, fedLinked: looks.some(t => t.received > 0 && t.flags?.fedLinked), fedTop,
    naivePnl: sum(looks.map(t => money.get(t).naive)),
    readTx: j?.readTx || 0, lowFeeShare: (j?.readTx || 0) >= MIN.readTx ? (j.lowFee || 0) / j.readTx : null,
    holdMed: holds.length >= MIN.holds ? median(holds) : null, size: j?.buys >= MIN.holds ? j.buySol / j.buys : null,
    turnover, net: turnover > 0 ? Math.abs((j.sellSol || 0) - (j.buySol || 0)) / Math.max(j.buySol || 0, j.sellSol || 0) : null, trades: (j?.buys || 0) + (j?.sells || 0),
  };
}

// the room this pass: the sorted values the percentiles are read against, each from the wallets
// with enough sample for that number
export function cohortOf(list) {
  const of = (f, when) => sorted(list.filter(when).map(f));
  const closed = m => m.closed >= MIN.closed;
  return {
    excess: of(m => m.excessMed, m => m.graded >= MIN.graded),
    pnlSol: of(m => m.pnlSol, closed), pnlPct: of(m => m.pnlPct, closed), win: of(m => m.winRate, closed),
    realized: of(m => (m.pnlPct != null ? 1 + m.pnlPct : null), closed),   // SOL got back per SOL in
    turnover: of(m => m.turnover, m => m.trades >= MIN.graded),
    trades: of(m => m.trades, m => m.trades >= MIN.graded),
    net: of(m => m.net, m => m.trades >= MIN.graded && m.net != null),
    lowFee: of(m => m.lowFeeShare, m => m.lowFeeShare != null),
    hold: of(m => m.holdMed, m => m.holdMed != null),
    size: of(m => m.size, m => m.size != null),
  };
}
const enough = list => list.length >= MIN.cohort;
// the good cuts after `step` learning steps (stricter up, looser down, never past the bounds)
export function cutsOf(step = 0) { const s = clamp(step || 0, STEP.min, STEP.max) * STEP.size; return { pnl: clamp(CUT.pnl + s, 0.7, 0.95), win: clamp(CUT.win + s, 0.6, 0.95) }; }
// the room's middle: what a named wallet's record since its naming is held against
export function middleOf(c) { return { win: median(c.win), pnlPct: median(c.pnlPct) }; }

// each class: does it pass its cut, how strongly (0-1), and why, in numbers
function washtrader(m, c, ctx) {
  if (m.fedShare != null && m.fedPositions >= 1 && m.naivePnl > 0 && (m.fedShare >= FED || (m.fedLinked && m.fedShare >= FED_LINKED))) {
    const by = m.fedTop ? ctx.nameOf?.(m.fedTop) || `${m.fedTop.slice(0, 4)}…` : null;
    return { score: Math.min(1, 0.5 + m.fedShare), reason: "fed", why: `PnL fed by transfers: ${Math.round(m.fedShare * 100)}% of what it sold was sent to it${by ? ` by ${by}` : ""}${m.pnlSol != null ? ` (real PnL ${sol(m.pnlSol)})` : ""}` };
  }
  if (m.quick >= MIN.quick && m.quick / m.closed >= 0.5) return { score: m.quick / m.closed, reason: "churn", why: `${m.quick} of ${m.closed} closed positions were round trips under a minute for nothing` };
  if (m.insideShare != null && m.insideShare >= 0.5 && m.tokens >= MIN.tokens && (m.pnlSol ?? 0) > 0 && m.inside >= 1) return { score: m.insideShare, reason: "inside", why: `${Math.round(m.insideShare * 100)}% of its profit came from tokens it launched or was bundled / linked into` };
  // size alone is a whale; size AND count with nothing left is a wash
  if (enough(c.turnover) && enough(c.net) && rankIn(c.turnover, m.turnover) >= CUT.turnover && rankIn(c.trades, m.trades) >= CUT.turnover && m.net != null && m.net <= quantile(c.net, CUT.flatNet)) return { score: 0.6, reason: "turnover", why: `${Math.round(m.turnover)} SOL over ${m.trades} trades (${top(rankIn(c.turnover, m.turnover))} of the room) for a net of ${pct(m.net)}` };
  return null;
}
function insider(m, ctx) {
  if (m.devBuys >= 1) return { score: Math.min(1, 0.6 + 0.1 * (m.devBuys - 1)), why: `bought its own launch on ${m.devBuys} token${m.devBuys > 1 ? "s" : ""}` };
  if ((ctx.circle || 0) >= 3 && (ctx.early || 0) >= 3) return { score: 0.6, why: `early on ${ctx.circle} launches of one creator` };
  return null;
}
function bot(m, c) {
  if (m.lowFeeShare != null && enough(c.lowFee) && m.lowFeeShare >= Math.max(0.5, quantile(c.lowFee, CUT.botFee))) return { score: m.lowFeeShare, why: `${Math.round(m.lowFeeShare * 100)}% of ${m.readTx} transactions read paid the base fee only` };
  if (m.holdMed != null && m.size != null && enough(c.hold) && enough(c.size) && m.holdMed <= quantile(c.hold, CUT.botFast) && m.size <= quantile(c.size, CUT.botFast)) return { score: 0.6, why: `holds ~${Math.round(m.holdMed / 1000)} s at ${m.size.toFixed(3)} SOL a buy: the room's fastest flips at its smallest sizes` };
  return null;
}
function washed(m, c, ctx) {
  // named good, and since the naming it lost: the learning's demotion (the name stays)
  const p = ctx.post;
  if (p && p.closed >= MIN.post && p.pnlSol < 0 && ctx.middle?.win != null && p.winRate < ctx.middle.win) return { score: 1, reason: "post", why: `named ${ctx.namedAgo || "earlier"}; since then ${p.closed - p.wins} of ${p.closed} closed positions lost, ${sol(p.pnlSol)}` };
  if (m.oldExcess != null && enough(c.excess)) {
    const o = rankIn(c.excess, m.oldExcess), r = rankIn(c.excess, m.recentExcess);
    if (o >= CUT.washedOld && r <= CUT.washedRecent && m.recentExcess < 0) return { score: Math.min(1, o - r + 0.2), why: `printed before (${pct(m.oldExcess)} over the room, older half of ${m.graded}), bleeds lately (${pct(m.recentExcess)})` };
  }
  if (m.oldRealized != null && enough(c.realized)) {
    const o = rankIn(c.realized, m.oldRealized), r = rankIn(c.realized, m.recentRealized);
    if (o >= CUT.washedOld && r <= CUT.washedRecent && m.recentRealized < 1) return { score: Math.min(1, o - r + 0.2), why: `got back ${m.oldRealized.toFixed(2)}x on its older closed positions, ${m.recentRealized.toFixed(2)}x on its last ${Math.ceil(m.closed / 2)}` };
  }
  return null;
}
function good(m, c, cuts) {
  if (m.closed < MIN.closed || m.tokens < MIN.tokens || !enough(c.pnlSol) || !enough(c.win)) return null;
  const rp = rankIn(c.pnlSol, m.pnlSol), rq = rankIn(c.pnlPct, m.pnlPct), rw = rankIn(c.win, m.winRate);
  // a win rate under half is not high whatever the room does
  if (!(rp >= cuts.pnl && rq >= cuts.pnl && rw >= cuts.win && m.pnlSol > 0 && m.winRate > 0.5)) return null;
  if (m.topShare != null && m.topShare >= CONCENTRATED) return null;
  if (m.graded >= MIN.graded && m.excessMed < 0) return null;   // its entries trail the other buyers: the room's pump, not its edge
  return { score: (rp + rq + rw) / 3, why: `${sol(m.pnlSol)} (${pct(m.pnlPct)}) on ${m.closed} closed positions, ${m.wins} in profit (${Math.round(m.winRate * 100)}%), ${top(Math.min(rp, rq))} PnL, ${top(rw)} win rate` };
}

// the verdict on one wallet: the strongest bad class that passes, else good if it passes, else none.
// ctx: circle / early (the dev circle), post / middle / namedAgo (a named wallet's record since),
// nameOf (a sender's name for the "fed by" line)
export function classify(m, cohort, ctx = {}, cuts = cutsOf(0)) {
  const bad = { washtrader: washtrader(m, cohort, ctx), insider: insider(m, ctx), bot: bot(m, cohort), washed: washed(m, cohort, ctx) };
  const best = CLASSES.filter(k => bad[k]).sort((a, b) => bad[b].score - bad[a].score || CLASSES.indexOf(a) - CLASSES.indexOf(b))[0];
  if (best) return { class: best, score: Math.round(bad[best].score * 100) / 100, why: bad[best].why, reason: bad[best].reason || null };
  const g = good(m, cohort, cuts);
  return g ? { class: "good", score: Math.round(g.score * 100) / 100, why: g.why, reason: null } : { class: null, score: 0, why: null, reason: null };
}

// what the book shows next to a wallet: the class and the numbers the playbook can weigh it by
export function qualityOf(m, v) {
  const r = x => (x == null ? null : Math.round(x * 1000) / 1000);
  // recent / old: the two halves of its history as a return (over the room when graded, else what closed positions got back)
  const byExcess = m.recentExcess != null, back = x => (x == null ? null : x - 1);
  return { class: v.class, reason: v.reason || null, why: v.why, pnlSol: r(m.pnlSol), pnlPct: r(m.pnlPct), winRate: r(m.winRate), closed: m.closed, tokens: m.tokens, fedShare: r(m.fedShare), excess: r(m.excessMed), beatRate: r(m.beatRate), positions: m.positions, graded: m.graded, basis: byExcess ? "excess" : m.recentRealized != null ? "realized" : null, recent: r(byExcess ? m.recentExcess : back(m.recentRealized)), old: r(byExcess ? m.oldExcess : back(m.oldRealized)) };
}

// --- learning: what a wallet named good did AFTER its naming, on the tokens Jimo watched next
export function postRecord(j, since) {
  const after = Object.values(j?.tokens || {}).filter(t => t && t.buys > 0 && t.bought > 0 && (t.firstBuyAt || 0) > since);
  const done = after.map(positionMoney).filter(x => x.closed && x.pnl != null && x.sold > 0);
  const pnlSol = sum(done.map(x => x.pnl)), cost = sum(done.map(x => x.cost)), wins = done.filter(x => x.pnl > 0).length;
  return { closed: done.length, wins, pnlSol, pnlPct: cost > 0 ? pnlSol / cost : null, winRate: done.length ? wins / done.length : null };
}
// still printing: since the naming, its win rate and its PnL % at or above the room's middle
export function stillPrinting(post, middle) {
  if (!post || post.closed < MIN.post || middle?.win == null || middle?.pnlPct == null) return null;
  return post.winRate >= middle.win && (post.pnlPct ?? -1) >= middle.pnlPct;
}
// The precision of the names (named wallets still printing / named wallets judged) moves the good
// cuts: under half right, one step stricter; over three quarters, one step looser. Only with ten
// judged and five new judgments since the last move, so one bad hour does not swing it.
export function calibrate(learn = {}, { judged, hits }) {
  const out = { step: learn.step || 0, lastJudged: learn.lastJudged || 0, judged, hits, precision: judged ? Math.round((hits / judged) * 1000) / 1000 : null, at: learn.at || null };
  if (judged >= MIN.judged && judged >= out.lastJudged + MIN.newEvidence) {
    const p = hits / judged;
    if (p < 0.5) out.step = Math.min(STEP.max, out.step + 1); else if (p > 0.75) out.step = Math.max(STEP.min, out.step - 1);
    out.lastJudged = judged; out.at = Date.now();
  }
  return out;
}

// The deep check of a wallet that crossed "good": its own recent swaps and the tokens sent to it
// (read whole from the chain, core/scan/deep.js walletSwaps) cut into round trips per token. A
// history of flat round trips under a minute, of one or two tokens, or of selling what other
// wallets sent it, is a PnL that is not trading. It can veto a name, never give one.
export function judgeHistory(swaps) {
  const list = (swaps || []).filter(s => s && s.mint && (s.side === "buy" || s.side === "sell" || s.kind === "token-in")).sort((a, b) => a.at - b.at);
  const open = new Map(), trips = [];
  let soldQty = 0, fedSold = 0;
  for (const s of list) {
    const p = open.get(s.mint) || { qty: 0, cost: 0, fed: 0, at: s.at };
    if (s.kind === "token-in") { if (p.qty <= 0) p.at = s.at; p.qty += s.qty || 0; p.fed += s.qty || 0; open.set(s.mint, p); continue; }
    if (s.side === "buy") { if (p.qty <= 0) p.at = s.at; p.qty += s.qty; p.cost += s.sol; open.set(s.mint, p); continue; }
    if (!(p.qty > 0)) continue;
    const share = Math.min(1, s.qty / p.qty), cost = p.cost * share, fed = p.fed * share;
    soldQty += Math.min(s.qty, p.qty); fedSold += fed;
    p.qty = Math.max(0, p.qty - s.qty); p.cost -= cost; p.fed -= fed;
    if (p.qty <= 1e-9 || share >= 0.98) { trips.push({ held: s.at - p.at, pnl: cost > 0 ? s.sol / cost - 1 : 0 }); open.delete(s.mint); }
  }
  const swapsN = list.filter(s => s.side).length, tokens = new Set(list.map(s => s.mint)).size, quick = trips.filter(t => t.held < QUICK_MS && Math.abs(t.pnl) < FLAT).length;
  const base = { swaps: swapsN, tokens, trips: trips.length, quick, fed: soldQty > 0 ? Math.round((fedSold / soldQty) * 100) / 100 : 0 };
  if (soldQty > 0 && fedSold / soldQty >= FED) return { ok: false, ...base, why: `its own history: ${Math.round((fedSold / soldQty) * 100)}% of what it sold came in by transfer` };
  if (trips.length >= MIN.quick && quick / trips.length >= 0.5) return { ok: false, ...base, why: `its own history: ${quick} of ${trips.length} round trips under a minute for nothing` };
  if (swapsN >= MIN.history && tokens < MIN.tokens) return { ok: false, ...base, why: `its own history: ${swapsN} swaps on only ${tokens} token${tokens > 1 ? "s" : ""}` };
  return { ok: true, ...base, why: null };
}
