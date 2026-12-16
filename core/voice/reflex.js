// The reflex voice: Jimo's take on a token with no model at all. Instant, free, and grounded
// by construction: every phrase is built from a number the scan produced, so it cannot invent.
// Jev (when configured) picks the vibe and the risk; otherwise the rules below do. Degen trench
// English, two short sentences at most, like the owner asked.
//
// Phrases come in variants chosen by the token's address, so the voice does not repeat itself
// word for word on consecutive cards.

const k = n => `$${Math.round(n / 1000)}k`;
const pick = (seed, list) => list[seed % list.length];
const seedOf = mint => { let h = 0; for (const ch of String(mint || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };

// the vibe by rule, when Jev is not there to judge
export function vibeByRule(card) {
  const o = card.organic, f = card.fees, w = card.wallets, dv = card.people?.dev, v = card.verdict;
  // The mood is the evidence's (core/scan/evidence.js): pressure and bullish scores weighed
  // against the pool and the hand, with cuts that learn from the grades. FUD needs a hard fact
  // or pressure past the cut; bot-looking volume alone is "meh" with a note.
  if (card.evidence?.mood) return card.evidence.mood;
  const farmed = (w?.dumped || 0) > 0;
  const serial = (dv?.graded || 0) >= 2 && (dv?.rugs || 0) >= Math.max(1, Math.ceil((dv.graded || 0) / 2));
  if (farmed || serial) return "fud";
  const fake = o?.label === "fake" || (f && f.payingPct <= 20);
  if (fake) return "meh";
  const demand = (o?.label === "organic" || o?.riskPlay) && (!f || f.payingPct >= 50) && (o?.netBuyers5m == null || o.netBuyers5m > 0);
  if (demand && (v === "APE" || v === "SMALL APE" || (o?.traders5m || 0) >= 100)) return "hype";
  return "meh";
}

// the take: { vibe, text, source: "reflex" }
export function reflexTake(card, judgment = null) {
  const s = seedOf(card.mint);
  const o = card.organic, f = card.fees, w = card.wallets, c = card.chain, m = card.market, h = card.holders, dv = card.people?.dev, xh = card.people?.handle, j = card.jup;
  const sym = card.symbol ? `$${card.symbol}` : "this one";
  const vibe = judgment?.vibe && judgment.vibeConfidence >= 0.4 ? judgment.vibe : vibeByRule(card);
  const bits = [];   // facts, strongest first; the take uses the first two or three
  // the fact behind the mood goes first: the take says why it feels what it feels
  if (card.evidence?.why && (card.evidence.mood === "fud" || card.evidence.mood === "hype")) bits.push(card.evidence.why);

  // narrative: the wave, the pairing, the launchpad
  if (card.quote && !/^(SOL|WSOL|USDC|USDT)$/i.test(card.quote)) bits.push(pick(s + 1, [`paired in ${card.quote}, it moves with ${card.quote}`, `${card.quote} pair: ${card.quote} dumps, this dumps`]));

  // the people
  const named = w?.named?.[0];
  if (named) {
    const who = named.name || `@${named.twitter}`;
    if (named.tags.includes("farmer")) bits.push(pick(s + 2, [`${who} is in and he farms, exit liquidity alert`, `${who} bought ${named.early ? "the launch" : "in"}: farmer, you are the exit`, `${who} spotted, and ${who} farms his followers`]));
    else if (named.soldPct != null && named.soldPct >= 80) bits.push(`${who} already sold ${named.soldPct}%, the KOL pump is done`);
    else if (named.tags.includes("smart")) bits.push(pick(s + 3, [`${who} (smart money) ${named.early ? "bought the launch" : "is holding"}`, `smart wallet ${who} in ${named.early ? "early" : "the top"}`]));
    else if (named.tags.includes("kol")) bits.push(`${who} in ${named.early ? "early" : "the top holders"}, KOL eyes on it`);
    else if (named.tags.includes("bundler") || named.tags.includes("cabal") || named.tags.includes("insider")) bits.push(`${who} (${named.tags.join("/")}) ${named.early ? "bought the launch" : "in the top"}`);
    else bits.push(`${who} (tracked) ${named.early ? "bought the launch" : "is in the top holders"}${named.soldPct != null && named.soldPct >= 50 ? `, sold ${named.soldPct}%` : ""}`);
  }
  if (!named && w?.counts?.smart) bits.push(`${w.counts.smart} smart wallet${w.counts.smart > 1 ? "s" : ""} ${w.smartEarly ? "bought early" : "holding"}`);
  if (w?.dumped && !named) bits.push(`${w.dumped} tagged wallet${w.dumped > 1 ? "s" : ""} already sold 80%+`);
  if (w?.sameFunder >= 3) bits.push(`${w.sameFunder} top holders funded by one wallet, that is one guy`);

  // the volume and the fees
  if (f && f.payingPct <= 20) bits.push(pick(s + 4, [`${100 - f.payingPct}% of txs pay base fee only: bots washing`, `fees say bot: ${f.payingPct}% paying priority, nobody real in`, `wash volume, ${100 - f.payingPct}% of txs pay zero priority`]));
  else if (f && f.tipPct >= 30) bits.push(pick(s + 5, [`${f.tipPct}% of txs tipping to get in, real demand`, `traders paying Jito tips (${f.tipPct}%), they want in`]));
  if (o?.score != null) {
    const t = o.traders5m, nb = o.netBuyers5m;
    if (o.label === "organic") bits.push(t != null ? pick(s + 6, [`${t} traders/5m, net buyers ${nb > 0 ? "+" : ""}${nb}`, `organic ${o.score}: ${t} wallets trading, net ${nb > 0 ? "+" : ""}${nb}`]) : `volume organic ${o.score}`);
    else if (o.label === "fake") bits.push(o.notes?.[0] ? `volume fake: ${o.notes[0]}` : `volume fake (${o.score})`);
    else if (o.riskPlay) bits.push(`risk play: ${c?.bundlePct >= 25 ? `bundled ${c.bundlePct.toFixed(0)}%` : c?.sniperPct >= 40 ? `sniped ${c.sniperPct.toFixed(0)}%` : "insiders in"} but ${o.traders5m ?? "real"} traders chasing, net ${o.netBuyers5m > 0 ? "+" : ""}${o.netBuyers5m ?? "?"}`);
    else bits.push(`volume mixed ${o.score}${o.notes?.[0] ? `: ${o.notes[0]}` : ""}`);
  } else if (o?.label === "too early" && m?.buys5m != null) bits.push(`too early to call the volume, 5m ${m.buys5m} buys / ${m.sells5m || 0} sells`);
  else if (o?.label === "too early") bits.push("too early, no volume to read yet");

  // the launch or the holder map
  if (h?.mature) {
    if (h.early?.stillInPct != null) bits.push(h.early.stillInPct < 30 ? `launch wallets already out (${h.early.stillInPct.toFixed(0)}% still held)` : `launch wallets still hold ${h.early.stillInPct.toFixed(0)}%`);
    if (h.clusters?.supplyPct >= 15) bits.push(`${h.clusters.count} linked cluster${h.clusters.count > 1 ? "s" : ""} hold ${h.clusters.supplyPct.toFixed(0)}%${h.clusters.soldPct > 30 ? `, sold ${h.clusters.soldPct.toFixed(0)}% already` : ""}`);
  } else if (c) {
    if (c.bundlePct >= 25 && !o?.riskPlay) bits.push(`bundled ${c.bundlePct.toFixed(0)}%`);
    if (c.sniperPct >= 35) bits.push(`snipers ${c.sniperPct.toFixed(0)}% of the launch`);
    if (c.devPct >= 8) bits.push(`dev holds ${c.devPct.toFixed(1)}%`);
  }
  if (dv?.graded >= 2) bits.push(dv.rugs >= dv.pumps ? `serial dev: ${dv.rugs} rug${dv.rugs === 1 ? "" : "s"} in ${dv.graded} graded` : `dev has form: ${dv.pumps} pump${dv.pumps === 1 ? "" : "s"} in ${dv.graded}`);
  if (xh?.lastWeek >= 2) bits.push(`X handle fronted ${xh.lastWeek} launches this week`);
  if (card.liveHolders) bits.push(`${card.liveHolders} holder${card.liveHolders === 1 ? "" : "s"} on-chain`);
  const anonTop10 = h?.anonTop10Pct ?? h?.top10Pct ?? null;
  if (anonTop10 >= 40) bits.push(`top10 hold ${anonTop10.toFixed(0)}%`);
  const named0 = (h?.named || [])[0]; if (named0 && named0.pct >= 1) bits.push(`${named0.name} holds ${named0.pct}%`);
  if (m?.mcapUsd) bits.push(`mc ${k(m.mcapUsd)}${m.liquidityUsd ? `, liq ${k(m.liquidityUsd)}` : ""}`);

  // The take reads the way Attention Span (alexgreensh/attention-span) wants a human to be
  // spoken to: line one is the whole answer (the call), every point after it is its own
  // "→" block with a bold lead-in, numbers exact, and a warning is the last thing cut.
  // Bold is **text**; the HUD, the card, the tooltip and the chat render it.
  const e = card.entry;
  if (e && e.phase !== "unknown") {
    const pv = e.call === "SKIP" ? "fud" : e.call === "APE" || e.call === "SMALL APE" ? "hype" : judgment?.vibe === "laugh" && judgment.vibeConfidence >= 0.5 ? "laugh" : "meh";
    const head = `**${e.call}** · ${e.chartPhase || e.phase}${e.ageMin != null && e.ageMin < 120 ? ` ${e.ageMin}m` : ""} · ${Math.round(e.conviction * 100)}`;
    const lines = [head];
    // the lore, scored; the socials when nothing was read yet
    if (e.lore?.text) lines.push(`→ **lore ${e.lore.score}:** ${e.lore.text}`);
    else if (card.socials?.twitter || card.socials?.website) lines.push(`→ **lore ${e.lore?.score ?? 0}:** socials there, nothing read yet`);
    // the one reason that decides, for the size of the token
    if (e.call === "SKIP") lines.push(`→ **why:** ${e.whyLine || e.stop.slice(0, 2).join(" · ") || e.risks.slice(0, 2).join(" · ")}`);
    else if (e.call === "WATCH" || e.call === "WAIT DIP") {
      lines.push(`→ **why not yet:** ${e.whyLine || "nothing decisive either way"}`);
      if (e.flipLine) lines.push(`→ **flip to ape if:** ${e.flipLine}`);
    } else {
      lines.push(`→ **why now:** ${e.whyLine || e.why.slice(0, 2).join(" · ")}`);
      const risk = e.risks.find(r => !/memory:/.test(r));
      if (risk) lines.push(`→ **risk:** ${risk}`);
      if (e.plan) lines.push(`→ **plan:** ${e.plan}${e.rr ? ` · r:r ${e.rr}:1` : ""}`);
    }
    if (judgment && judgment.apeable != null) lines.push(`→ **Jev:** ape ${Math.round(judgment.apeable * 100)}%${judgment.risk != null ? `, risk ${judgment.risk.toFixed(1)}/4` : ""}${judgment.riskPlay >= 0.6 ? ", risk play" : ""}`);
    return { vibe: pv, text: tidy(clampLines(lines, 380)), source: judgment ? "reflex+jev" : "reflex" };
  }
  // no playbook read yet: the opener is the answer, then one measured fact per line
  const v = card.verdict || "…";
  const risk = judgment?.risk;
  const open = {
    fud: pick(s + 7, ["Nah.", "Pass.", "Trap vibes.", "Not it."]),
    hype: pick(s + 8, ["This one's alive.", "Real one.", "Okay, this moves.", "Alive and breathing."]),
    laugh: pick(s + 9, ["lmao.", "Peak degen.", "Can't unsee it."]),
    meh: pick(s + 10, ["Thin.", "Nothing yet.", "Watch, don't ape.", "Eh."]),
  }[vibe];
  const facts = bits.slice(0, vibe === "fud" ? 2 : 3);
  const head = `**${open}** ${v}${vibe === "hype" && v === "WATCH" ? " · brain says watch, your call" : ""}${vibe !== "fud" && vibe !== "hype" && risk != null && risk >= 3 ? " · risk high" : ""}`;
  const lines = [head, ...facts.map(f => `→ ${f}`)];
  // Jev's judgment, in numbers: the odds a disciplined degen apes, and the risk on a 0-4 scale
  if (judgment && judgment.apeable != null) lines.push(`→ **Jev:** ape ${Math.round(judgment.apeable * 100)}%${risk != null ? `, risk ${risk.toFixed(1)}/4` : ""}${judgment.riskPlay >= 0.6 ? ", risk play" : ""}`);
  return { vibe, text: tidy(clampLines(lines, 320)), source: judgment ? "reflex+jev" : "reflex" };
}

// one line per block, each line tidy; the whole take under `max` characters, cut at a line,
// never mid-fact (a cut fact is a wrong fact)
function clampLines(lines, max) {
  const out = [];
  let used = 0;
  for (const raw of lines) {
    const line = String(raw).replace(/\s+/g, " ").trim();
    if (!line) continue;
    if (out.length && used + line.length + 1 > max) break;
    out.push(line); used += line.length + 1;
  }
  return out.join("\n");
}

// the short form for the bubble: the call line and the one line that decides; the whole take
// lives on the card
export function briefTake(text) {
  const lines = String(text || "").split("\n").map(l => l.trim()).filter(Boolean);
  if (lines.length <= 2) return lines.join("\n");
  const key = lines.slice(1).find(l => /^→ \*\*(why now|why not yet|why|stop)/.test(l)) || lines[1];
  return `${lines[0]}\n${key}`;
}
// the take without its markup, for logs, notifications and model context
// tidy: the voice of a trader, not of a model. Long dashes become a middle dot, numbers with
// thousands become 17.7k / $1.06M (a year or a price stays as it is), decimals lose their tail.
export function tidy(text) {
  return String(text || "")
    .replace(/\s*[—–]\s*/g, " · ")
    .replace(/(\$?)(\d{1,3}(?:,\d{3})+|\d{5,})(\.\d+)?(?![\d%])/g, (m, cur, int, dec) => { const n = Number(int.replace(/,/g, "") + (dec || "")); if (!Number.isFinite(n) || n < 1000) return m; const a = n >= 1e9 ? `${(n / 1e9).toFixed(2).replace(/\.?0+$/, "")}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M` : `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`; return cur + a; })
    .replace(/(-?\d+)\.(\d)\d+%/g, "$1.$2%")
    .replace(/[~≈]\s*(?=[\$\d])/g, "")          // "~$4M" is "$4M"
    .replace(/\s*=\s*(?=[A-Za-z])/g, ": ")      // "docs = thin" is "docs: thin"
    .replace(/;\s*/g, ", ")                      // no semicolon chains
    .replace(/\s*·\s*·\s*/g, " · ")
    .replace(/\.{3,}/g, "…")
    .replace(/[ \t]{2,}/g, " ");
}
// one plain sentence of at most `max` characters, cut at a word, never mid-word; the first
// sentence alone when it is long enough to stand
export function sentence(text, max = 120) {
  let t = tidy(text).replace(/\s+/g, " ").trim();
  const first = t.match(/^(.{40,}?[.!?])(\s|$)/); if (first) t = first[1];
  if (t.length <= max) return t.replace(/[,:;·\s]+$/, "");
  const cut = t.slice(0, max - 1); const at = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf(","), cut.lastIndexOf("·"));
  return (at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[,:;·\s]+$/, "") + "…";
}

// the take without its markup, for logs, notifications and model context
export const plainTake = text => String(text || "").replace(/\*\*/g, "").replace(/\s*\n\s*/g, " · ").trim();
