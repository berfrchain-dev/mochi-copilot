// The hardscan card's content: the same HTML in the overlay's own card window and inside the
// extension's frame. hard = { mint, symbol, lines, report, failed, curve, cached, url }.
export function hardHtml(hard, esc, { locked = null } = {}) {
  const r = hard.report, v = String(r?.crowdVerdict || "");
  const vcls = /skip/i.test(v) ? "bad" : /ape/i.test(v) ? "good" : "wait";
  const n = (label, x) => x == null ? "" : `<span class="hn">${esc(label)} <b>${Math.round(Number(x) || 0)}</b></span>`;
  const list = (label, arr) => arr?.length ? `<div class="hs"><h6>${esc(label)}</h6><ul>${arr.slice(0, 4).map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "";
  const lock = locked == null ? "" : `<button class="hlock${locked ? " on" : ""}" title="${locked ? "Locked to Jimo: it moves with him. Click to free it" : "Free on the screen. Click to lock it to Jimo"}">${locked ? "🔒" : "🔓"}</button>`;
  return `<div class="hh"><span class="ht">🧪 Hardscan · <b>$${esc(hard.symbol || "?")}</b></span><span class="hm">${r ? (hard.cached ? "cached" : "done") : hard.failed ? "failed" : "running…"}</span>${lock}<button class="hx" title="Close">✕</button></div>`
    + `<div class="hbody">`
    + (r ? `<div class="hv"><span class="vb ${vcls}">${esc(v.toUpperCase() || "?")}</span>${r.peak ? `<span class="hn">peak <b>${esc(r.peak)}</b>${r.peakWhen ? ` ${esc(r.peakWhen)}` : ""}</span>` : ""}</div>`
      + `<div class="hnums">${n("narrative", r.narrativeStrength)}${n("virality", r.virality)}${n("holders", r.holderConversion)}</div>`
      + (r.oneLiner ? `<div class="h1">${esc(r.oneLiner)}</div>` : "")
      + (r.play ? `<div class="hs"><h6>play</h6><p>${esc(r.play)}</p></div>` : "")
      + list("risks", r.risks) + list("catalysts", r.catalysts)
      + (r.exitLiquidity ? `<div class="hs"><h6>exit liquidity</h6><p>${esc(r.exitLiquidity)}</p></div>` : "")
      + ((hard.curve || []).length ? `<div class="hs"><h6>simulated curve</h6><p>${hard.curve.map(c => `${esc(c.t)} ${esc(c.priceMove || "")}`).join(" · ")}</p></div>` : "")
      : "")
    + (hard.failed ? `<div class="hs bad"><p>${esc(hard.failed)}</p></div>` : "")
    + (!r && hard.lines?.length ? `<div class="hl2">${hard.lines.map(l => `<div>· ${esc(l)}</div>`).join("")}</div>` : "")
    + `</div><div class="hf"><button data-hact="ca">CA</button><button data-hact="open">open ↗</button></div>`;
}
