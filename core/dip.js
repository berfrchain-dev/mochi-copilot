// The dip worth a look. A page is open, the price fell from the high it made since you opened
// it, and the question is whether this is the pullback a trencher buys or the start of the
// death. Jimo answers only when EVERY piece of evidence says pullback; one missing piece and
// it stays quiet, or says why not. It never tells you to buy: it lists the facts, the one fact
// that would prove it wrong (the low), and leaves the decision where it belongs.
//
// What must all be true:
//   depth       20% to 55% off the high since you opened: a pullback, not a corpse
//   stabilised  no new low in the last minute, the last sample not below the one before
//   buyers      buys still coming in the last 5 min, at least four fifths of the sells
//   volume      the last five minutes still trade: at least a fifth of the best five minutes seen
//   story       the playbook's narrative edge or the research brief says the story is alive
//   hands out   the launch wallets / bundle hold little now, and nobody linked sold in 5 min
//   nobody big  no dev selling, no hostage wallet, no cluster dumping, liquidity not pulled
//   paid        traders still pay to get in (bots do not chase a dip)
//   playbook    no hard stop, conviction at least 0.5
const DIP = { min: 20, max: 55, buyersRatio: 0.8, volumeFloor: 0.2, storyEdge: 0.55, handsOutPct: 40, payingPct: 45, conviction: 0.5, quietMs: 5 * 60000, sayEveryMs: 10 * 60000 };

export function judgeDip(record, f, now, tape = null) {
  const hi = f?.hi, price = now?.priceUsd;
  if (!hi || !price) return null;
  const dip = (1 - price / hi) * 100;
  if (dip < DIP.min) return null;
  const e = record.entry || {}, d = record.deep || null, rb = record.research?.brief || null, m = record.market || {}, j = record.jup || {};
  const hist = f.hist || [];
  const fails = [], facts = [];
  // depth
  if (dip > DIP.max) fails.push(`${dip.toFixed(0)}% off the high: past a pullback`);
  // stabilised: the lowest price of the last minute is not this sample, and the last sample did not fall again
  const minute = hist.filter(h => now.at - h.at <= 60000 && h.at < now.at);
  const prev = hist[hist.length - 1];
  const lowest = Math.min(price, ...minute.map(h => h.priceUsd));
  if (minute.length && (price <= lowest * 1.001 || (prev && price < prev.priceUsd * 0.97))) fails.push("still making lows");
  else if (minute.length) facts.push("stopped making lows");
  // buyers and volume
  const buys = now.buys5m ?? j.flow5m?.buys ?? null, sells = now.sells5m ?? j.flow5m?.sells ?? null;
  if (buys == null || sells == null) fails.push("5-min flow unknown");
  else if (buys < 8 || buys < sells * DIP.buyersRatio) fails.push(`sellers lead (${buys}B/${sells}S 5m)`);
  else facts.push(`buyers back: ${buys} buys / ${sells} sells last 5m`);
  const vol = now.vol5m ?? m.volume5mUsd ?? null, best = f.bestVol5m || 0;
  if (vol == null) fails.push("volume unknown");
  else if (best && vol < best * DIP.volumeFloor) fails.push(`volume gone (${Math.round(vol / 1000)}k vs ${Math.round(best / 1000)}k best 5m)`);
  else if (vol) facts.push(`$${Math.round(vol / 1000)}k traded last 5m`);
  // the story
  const story = (e.edge?.narrative ?? 0) >= DIP.storyEdge || (rb && rb.narrativeStrength >= 50 && !rb.heuristic);
  if (story) facts.push(rb && rb.what && !/unknown/i.test(rb.what) && !rb.heuristic ? `story alive: ${rb.what.length > 50 ? rb.what.slice(0, 47) + "…" : rb.what}` : "narrative alive");
  else fails.push("no live story");
  // the hands that sold are out
  const stillIn = d?.earlyIn?.stillInPct;
  if (stillIn != null) { if (stillIn <= DIP.handsOutPct) facts.push(`launch wallets out (${stillIn}% still held)`); else fails.push(`launch wallets still hold ${stillIn}%`); }
  else if (d) fails.push("launch wallets unread");
  const ts = tape?.stats || null;
  if (ts?.rebuys5m >= 2) facts.push(`${ts.rebuys5m} sellers buying back`);
  if (ts?.fomo >= 55) facts.push(`fomo ${ts.fomo}`);
  if (ts?.linkedSold?.wallets >= 1 && Date.now() - (tape.linkedAt || 0) < DIP.quietMs) fails.push("linked wallets sold in the last 5 min");
  if ((ts?.devSold || 0) >= 0.5) fails.push("the dev sold");
  if (record.tapeAlert?.hostage?.pct >= 5) fails.push(`${record.tapeAlert.hostage.name || "one wallet"} holds ${record.tapeAlert.hostage.pct}%`);
  if (d?.linkedPct >= 25) fails.push(`${d.linkedPct}% of supply in one hand`);
  // liquidity
  const liqDrop = f.start?.liquidityUsd && now.liquidityUsd != null ? (1 - now.liquidityUsd / f.start.liquidityUsd) * 100 : 0;
  if (liqDrop >= 30) fails.push(`liquidity down ${liqDrop.toFixed(0)}% since you opened`);
  if ((now.liquidityUsd ?? m.liquidityUsd ?? 0) < 5000) fails.push("liquidity under $5k");
  // paid to get in
  const paying = d?.now?.payingPct ?? record.chain?.fees?.payingPct ?? null;
  if (paying != null) { if (paying >= DIP.payingPct) facts.push(`${paying}% paying to get in`); else fails.push(`only ${paying}% pay to get in: bots, not buyers`); }
  // the playbook
  if (e.stop?.length) fails.push(`stop: ${e.stop[0]}`);
  if ((e.conviction ?? 0) < DIP.conviction) fails.push(`conviction ${Math.round((e.conviction ?? 0) * 100)}`);
  const low = Math.min(price, ...hist.map(h => h.priceUsd));
  const mcap = m.mcapUsd ?? null;
  const fmtMc = v => v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}k` : `$${Math.round(v)}`;
  const zone = mcap && price ? `entry zone ${fmtMc(mcap * (low / price))}-${fmtMc(mcap * 1.1)} mc` : null;
  return { dip: Math.round(dip), ok: !fails.length, facts, fails, low, price, hi, zone };
}

// the line, when it is a dip: the facts, and the price that would prove it wrong
export function dipLine(symbol, v) {
  const inval = v.low && v.price ? ` Wrong if it loses $${v.low < 0.001 ? v.low.toExponential(2) : v.low.toPrecision(3)} (the low so far).` : "";
  return `📉→📈 **dip worth a look** on $${symbol}: -${v.dip}% from the high since you opened. ${v.facts.slice(0, 4).join(" · ")}.${v.zone ? ` ${v.zone[0].toUpperCase()}${v.zone.slice(1)}.` : ""}${inval} Your call, size small.`;
}
export function dipNoLine(symbol, v) {
  return `📉 $${symbol} -${v.dip}% from the high, but not one to buy: ${v.fails.slice(0, 2).join(" · ")}.`;
}
export { DIP };
