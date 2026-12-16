// Growing up: the level schedule, the four options offered at each part upgrade, and the choice.
//
// Every 10 levels one part upgrades (ears, eyes, mouth, tail, head, then again for Tier III);
// at 30, 60 and 90 the body evolves too. A part upgrade offers four options, one per branch
// (Strike, Guard, Hex, Flow), so the owner always picks the job. What each option looks like is
// rolled from two things:
//   alignment  corrupt / neutral / radiant / celestial, from the Jimo's karma (karma.js);
//   type       for a neutral option, from the slot's genes, D 75%, R1 18.75%, R2 6.25% (genes.js),
//              so hidden genes surface as off-type evolutions. Alignment parts have no type.
// Offers come from a seed (Jimo id + level + a server beacon), so they cannot be rerolled.
// The state is plain data; every function returns a new state.
import { prng } from "./prng.js";
import { SLOTS, BRANCHES, SHAPES } from "./catalog.js";
import { EXPRESS, bornParts } from "./genes.js";
import { alignmentOdds, bandOf, corruptFloor } from "./karma.js";

export const MAX_LEVEL = 100;
export const PURIFY_MIN_KARMA = 600;

export const SCHEDULE = (() => {
  const out = [];
  for (let i = 0; i < 10; i++) out.push({ level: (i + 1) * 10, kind: "part", slot: SLOTS[i % SLOTS.length], tier: i < SLOTS.length ? 2 : 3 });
  for (const [level, stage] of [[30, 2], [60, 3], [90, 4]]) out.push({ level, kind: "body", stage });
  return out.sort((a, b) => a.level - b.level || (a.kind === "body" ? -1 : 1)).map(e => ({ ...e, key: `${e.kind}:${e.level}` }));
})();

export function newState(genome) {
  const born = bornParts(genome);
  return {
    level: 1, stage: 1, shapes: ["round"], done: [],
    parts: Object.fromEntries(SLOTS.map(s => [s, { tier: 1, id: born[s], type: genome.parts[s].d.split(".")[0], align: "neutral", branch: null, history: [] }])),
  };
}

// milestones reached and not yet chosen, oldest first
export const pending = state => SCHEDULE.filter(e => e.level <= state.level && !state.done.includes(e.key));

const geneType = g => g.split(".")[0];

export function partOffers({ genome, slot, tier, karma, holder = 0, confidence = 1, seed }) {
  const r = prng(`offer:${seed}:${slot}:${tier}`);
  const odds = alignmentOdds(karma, { holder, confidence, tier });
  const genes = genome.parts[slot];
  // a low-karma Jimo cannot dodge its corruption: some options are corrupt before any roll,
  // and only the rest are rolled, so the honest way out shrinks as karma falls
  const f = corruptFloor(karma), floor = Math.floor(f) + (r.next() < f % 1 ? 1 : 0);
  const order = BRANCHES.map((b, i) => [i, r.next()]).sort((a, b) => a[1] - b[1]).map(([i]) => i);
  const forced = new Set(order.slice(0, floor));
  const options = BRANCHES.map((branch, i) => {
    const align = forced.has(i) ? "corrupt" : r.weighted(Object.entries(odds).filter(([, w]) => w > 0));
    const type = align === "neutral" ? geneType(r.weighted([[genes.d, EXPRESS.d], [genes.r1, EXPRESS.r1], [genes.r2, EXPRESS.r2]])) : align;
    return { slot, tier, branch, align, type, id: `${slot}.${type}.${tier}.${branch}` };
  });
  return { options, odds, forced: floor, band: bandOf(karma).key };
}

export const bodyOffers = stage => SHAPES.map(shape => ({ kind: "body", stage, shape }));

// apply the option chosen for a pending milestone
export function choose(state, milestone, option) {
  if (!pending(state).some(e => e.key === milestone.key)) throw new Error(`${milestone.key} is not pending`);
  const next = { ...state, done: [...state.done, milestone.key], parts: { ...state.parts }, shapes: [...state.shapes] };
  if (milestone.kind === "body") {
    if (!SHAPES.includes(option.shape)) throw new Error(`unknown shape "${option.shape}"`);
    next.stage = milestone.stage; next.shapes.push(option.shape);
    return next;
  }
  if (option.slot !== milestone.slot || option.tier !== milestone.tier) throw new Error("that option is not for this milestone");
  const prev = state.parts[milestone.slot];
  next.parts[milestone.slot] = { tier: option.tier, id: option.id, type: option.type, align: option.align, branch: option.branch, history: [...prev.history, prev.id] };
  return next;
}

// Redemption: a corrupt part turns back into the neutral part of the same branch and the slot's
// dominant type, once the Jimo's karma is Trusted again. It keeps a "redeemed" mark.
export function purify(state, slot, { genome, karma }) {
  const part = state.parts[slot];
  if (part.align !== "corrupt") throw new Error(`${slot} is not corrupt`);
  if (karma < PURIFY_MIN_KARMA) throw new Error(`karma ${Math.round(karma)} is below ${PURIFY_MIN_KARMA}`);
  const type = geneType(genome.parts[slot].d);
  return { ...state, parts: { ...state.parts, [slot]: { ...part, type, align: "neutral", redeemed: true, id: `${slot}.${type}.${part.tier}.${part.branch}`, history: [...part.history, part.id] } } };
}

export const partIds = state => Object.fromEntries(SLOTS.map(s => [s, state.parts[s].id]));
