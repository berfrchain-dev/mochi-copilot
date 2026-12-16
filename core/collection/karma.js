// Reputation: the owner's conduct, and the Jimo's karma that follows it.
//
// Owner reputation (0-1000) is a running balance of evidence from the owner's own wallets
// (conduct.js writes the entries): clean trades on one side, washing, bundling, self-sniping and
// dumping on buyers on the other. It is a Beta estimate with a neutral prior, so a new wallet starts
// at 500 with little confidence and moves only as evidence piles up. Old evidence fades (half-lives
// below), bad deeds fade slower than good ones, and a recent rug caps the score: redemption is
// possible, but slow.
//
// Reputation measures honesty, not skill. A losing trade made in good faith is clean evidence.
//
// The Jimo's karma drifts toward its owner's reputation: fast when the owner is worse than the
// Jimo (corruption is quick), slowly when better (trust is earned). It travels with the NFT, so a
// Jimo bought from a rugger arrives tainted and heals under a good owner.
//
// Karma sets the odds of the alignment of each option offered at an evolution (evolution.js).

const DAY = 86400000;

export const REP = {
  prior: { clean: 10, dirty: 10 },     // the neutral start: 500, worth 20 pieces of evidence
  dirtyWeight: 3,                      // one dirty point outweighs three clean ones
  halfLifeDays: { clean: 45, dirty: 120, severe: 240 },
  severeCapDays: 90,                   // after a rug, the score cannot pass Shady for 90 days
  severeCap: 399,
  confidenceK: 20,                     // evidence needed for 50% confidence
};

export const DRIFT = { downHalfLifeDays: 3, upHalfLifeDays: 10, start: 500 };

export const BANDS = [
  { key: "fallen",   name: "Fallen",   min: 0 },
  { key: "shady",    name: "Shady",    min: 200 },
  { key: "neutral",  name: "Neutral",  min: 400 },
  { key: "trusted",  name: "Trusted",  min: 600 },
  { key: "luminous", name: "Luminous", min: 800 },
];
export const bandOf = rep => BANDS.filter(b => rep >= b.min).at(-1);

export function ownerReputation(entries = [], { now = Date.now() } = {}) {
  let clean = 0, dirty = 0, capped = false;
  const why = {};
  for (const e of entries) {
    const age = Math.max(0, (now - e.at) / DAY);
    const hl = e.side === "clean" ? REP.halfLifeDays.clean : e.severe ? REP.halfLifeDays.severe : REP.halfLifeDays.dirty;
    const w = e.w * 0.5 ** (age / hl);
    if (e.side === "clean") clean += w;
    else {
      dirty += w * REP.dirtyWeight;
      why[e.kind] = (why[e.kind] || 0) + w * REP.dirtyWeight;
      if (e.severe && age < REP.severeCapDays) capped = true;
    }
  }
  let rep = (1000 * (clean + REP.prior.clean)) / (clean + dirty + REP.prior.clean + REP.prior.dirty);
  if (capped) rep = Math.min(rep, REP.severeCap);
  const evidence = clean + dirty;
  const reasons = Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind, w]) => ({ kind, weight: Math.round(w * 10) / 10 }));
  return { rep: Math.round(rep), band: bandOf(rep).key, confidence: Math.round((evidence / (evidence + REP.confidenceK)) * 100) / 100, clean: Math.round(clean * 10) / 10, dirty: Math.round(dirty * 10) / 10, capped, reasons };
}

// karma = { value, at }; returns the karma moved toward the owner's reputation for the time passed
export function driftKarma(karma, ownerRep, now = Date.now()) {
  const k = karma || { value: DRIFT.start, at: now };
  const days = Math.max(0, (now - k.at) / DAY);
  const hl = ownerRep < k.value ? DRIFT.downHalfLifeDays : DRIFT.upHalfLifeDays;
  const value = k.value + (ownerRep - k.value) * (1 - 0.5 ** (days / hl));
  return { value: Math.round(value * 10) / 10, at: now };
}

// Per-option odds, [corrupt, radiant] at anchor karma values, interpolated in between so no
// single point is a cliff. The owner picks the best of four options, so what ends up on Jimos is
// far from these per-option numbers: light shows about four times as often as one option's odds,
// and corruption only sticks when every option is corrupt. Hence the floor below. Tuned with an
// offline balance simulation.
export const ANCHORS = [
  [0,    [0.80, 0.000]],
  [200,  [0.55, 0.000]],
  [400,  [0.20, 0.000]],
  [500,  [0.06, 0.003]],
  [600,  [0.02, 0.010]],
  [800,  [0.00, 0.035]],
  [1000, [0.00, 0.070]],
];
export const LIGHT_CAP = 0.2;
// How many of the four options are forced corrupt, interpolated the same way (2.5 means two,
// and a third half the time). Below 200 a Jimo keeps one honest way out at most.
export const FLOOR_ANCHORS = [[0, 3], [200, 2.5], [400, 0.5], [500, 0]];

const clamp01 = v => Math.max(0, Math.min(1, v));
function lerp(anchors, x) {
  let i = anchors.findIndex(([at]) => at >= x);
  if (i <= 0) i = i === 0 ? 1 : anchors.length - 1;
  const [x0, a] = anchors[i - 1], [x1, b] = anchors[i], t = clamp01((x - x0) / (x1 - x0));
  return Array.isArray(a) ? a.map((v, j) => v + (b[j] - v) * t) : a + (b - a) * t;
}
export const corruptFloor = karma => Math.max(0, lerp(FLOOR_ANCHORS, Math.max(0, Math.min(1000, karma))));

// holder: 0-1, how much of the owner's clean trading is holding rather than scalping.
// confidence: 0-1, how much evidence the reputation rests on.
export function alignmentOdds(karma, { holder = 0, confidence = 1, tier = 2 } = {}) {
  const x = Math.max(0, Math.min(1000, karma));
  let [corrupt, radiant] = lerp(ANCHORS, x);
  radiant *= clamp01(confidence / 0.6);            // light needs a track record, not a fresh wallet
  if (x >= 500) radiant *= 1 + clamp01(holder);    // good holders: the gains intensify
  radiant = Math.min(radiant, LIGHT_CAP);
  // the rare top of the light side, only at Tier III and only for the best
  const celestial = tier >= 3 ? radiant * clamp01((x - 700) / 300) * (0.1 + 0.25 * clamp01(holder)) : 0;
  radiant -= celestial;
  const neutral = Math.max(0, 1 - corrupt - radiant - celestial);
  const r4 = v => Math.round(v * 10000) / 10000;
  return { corrupt: r4(corrupt), neutral: r4(neutral), radiant: r4(radiant), celestial: r4(celestial) };
}

// the live glow on the body: the owner's conduct worn in the open, not a permanent part
export const auraOf = karma => (karma >= 800 ? "radiant" : karma < 200 ? "corrupt" : null);
