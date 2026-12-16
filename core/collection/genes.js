// Jimo genes, modelled on Axie Infinity's: every part slot carries three genes. The dominant (D)
// is the part the Jimo is born with; the recessive (R1) and minor recessive (R2) are hidden.
// In Axie the hidden genes matter for breeding (each parent passes D 37.5%, R1 9.375%, R2 3.125%
// per part). Jimo keeps that, and also lets them matter while the Jimo lives: when a part
// evolves, the type of each offered option is drawn from the slot's three genes (evolution.js).
//
// The genome is fixed at birth (it is the NFT's identity). What happens later (level, evolved
// parts, alignment) is the Jimo's state, kept apart, as Axie keeps evolved parts out of breeding.
//
// A gene is "<type>.<variant>", e.g. "fire.a"; its Tier I part id is "ears.fire.1.a".
// Encoded genome (one readable line, for NFT metadata and replays):
//   mg2:<type>:<coat d.r1.r2>:<skin>:<ears d/r1/r2>:<eyes ...>:<mouth ...>:<tail ...>:<head ...>
import { prng } from "./prng.js";
import { CATALOG, SLOTS } from "./catalog.js";

export const VERSION = "mg2";
// Axie's per-parent inheritance weights
export const INHERIT = { d: 0.375, r1: 0.09375, r2: 0.03125 };
// the same proportions for one Jimo on its own (they sum to 1): how often each gene surfaces
export const EXPRESS = { d: 0.75, r1: 0.1875, r2: 0.0625 };
export const SHINY_ODDS = 1 / 256;
export const COATS = ["base", "pastel", "deep"];
const GENES = ["d", "r1", "r2"];

// birth odds: how often a gene matches the body type, and how rare each Tier I variant is
const OWN_TYPE = { d: 0.85, r1: 0.6, r2: 0.4 };
const VARIANT_WEIGHT = [0.5, 0.33, 0.17];       // a common, b uncommon, c rare
const COAT_WEIGHT = [0.6, 0.3, 0.1];            // base common, pastel uncommon, deep rare

const geneType = g => g.split(".")[0];
export const tierOneId = (slot, gene) => `${slot}.${geneType(gene)}.1.${gene.split(".")[1]}`;

function variantPick(r, variants) {
  return r.weighted(variants.map((v, i) => [v, VARIANT_WEIGHT[i] ?? VARIANT_WEIGHT.at(-1)]));
}

// A new Jimo from a seed (a mint). `type` forces the body type (Genesis only when asked).
export function mintGenome(seed, { type = null, catalog = CATALOG } = {}) {
  const r = prng(`mint:${seed}`);
  const body = type || r.pick(catalog.mintable);
  if (!catalog.has(body)) throw new Error(`unknown type "${body}"`);
  const others = catalog.mintable.filter(t => t !== body);
  const gene = which => `${r.next() < OWN_TYPE[which] || !others.length ? body : r.pick(others)}.${variantPick(r, catalog.variants)}`;
  const parts = {};
  for (const slot of SLOTS) parts[slot] = { d: gene("d"), r1: gene("r1"), r2: gene("r2") };
  const coatGene = () => r.weighted(COAT_WEIGHT.map((w, i) => [i, w]));
  return { v: 2, type: body, coat: { d: coatGene(), r1: coatGene(), r2: coatGene() }, skin: r.next() < SHINY_ODDS ? "shiny" : "normal", parts };
}

// Breeding, as Axie does it: for each slot, each of the child's three genes is drawn from the six
// genes of its parents with weights D 37.5%, R1 9.375%, R2 3.125% per parent. Not in the game yet;
// here so the genome stays breeding-ready and the odds are tested.
export function breed(a, b, seed) {
  const r = prng(`breed:${seed}`);
  const pool = pick => [a, b].flatMap(p => GENES.map(g => [pick(p)[g], INHERIT[g]]));
  const parts = {};
  for (const slot of SLOTS) {
    const genes = pool(p => p.parts[slot]);
    parts[slot] = { d: r.weighted(genes), r1: r.weighted(genes), r2: r.weighted(genes) };
  }
  const coats = pool(p => p.coat);
  const shinyOdds = a.skin === "shiny" && b.skin === "shiny" ? 1 / 16 : a.skin === "shiny" || b.skin === "shiny" ? 1 / 64 : SHINY_ODDS;
  return {
    v: 2, type: r.next() < 0.5 ? a.type : b.type,
    coat: { d: r.weighted(coats), r1: r.weighted(coats), r2: r.weighted(coats) },
    skin: r.next() < shinyOdds ? "shiny" : "normal", parts,
  };
}

// Purity as Axie measures it: how much of the genome matches the body type, D counting most.
// 1 = every gene of every slot is the body type.
export function purity(genome) {
  let sum = 0;
  for (const slot of SLOTS) for (const g of GENES) if (geneType(genome.parts[slot][g]) === genome.type) sum += EXPRESS[g];
  return Math.round((sum / SLOTS.length) * 1000) / 1000;
}

// the parts a Jimo is born wearing
export const bornParts = genome => Object.fromEntries(SLOTS.map(s => [s, tierOneId(s, genome.parts[s].d)]));

export function encodeGenome(g) {
  return [VERSION, g.type, `${g.coat.d}.${g.coat.r1}.${g.coat.r2}`, g.skin, ...SLOTS.map(s => GENES.map(k => g.parts[s][k]).join("/"))].join(":");
}

export function decodeGenome(text, { catalog = CATALOG } = {}) {
  const bits = String(text).split(":");
  if (bits[0] !== VERSION || bits.length !== 4 + SLOTS.length) throw new Error(`bad genome "${text}"`);
  const [, type, coat, skin] = bits;
  if (!catalog.has(type)) throw new Error(`unknown type "${type}"`);
  if (!["normal", "shiny"].includes(skin)) throw new Error(`unknown skin "${skin}"`);
  const [cd, cr1, cr2] = coat.split(".").map(Number);
  if (![cd, cr1, cr2].every(c => Number.isInteger(c) && c >= 0 && c < COATS.length)) throw new Error(`bad coat "${coat}"`);
  const parts = {};
  SLOTS.forEach((slot, i) => {
    const genes = bits[4 + i].split("/");
    if (genes.length !== 3) throw new Error(`slot ${slot} needs three genes`);
    for (const g of genes) {
      const [t, v] = g.split(".");
      if (!catalog.has(t) || !catalog.variants.includes(v)) throw new Error(`bad gene "${g}" in ${slot}`);
    }
    parts[slot] = { d: genes[0], r1: genes[1], r2: genes[2] };
  });
  return { v: 2, type, coat: { d: cd, r1: cr1, r2: cr2 }, skin, parts };
}

// Coat colours: the expressed coat gene shifts the type's base gradient. No extra art: the
// renderer tints the body. 0 base, 1 pastel (toward white), 2 deep (toward the outline ink).
const mix = (hex, to, k) => {
  const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [a, b] = [p(hex), p(to)];
  return "#" + a.map((v, i) => Math.round(v + (b[i] - v) * k).toString(16).padStart(2, "0")).join("");
};
export function coatColours(baseGradient, coatGene) {
  if (coatGene === 1) return baseGradient.map(c => mix(c, "#ffffff", 0.35));
  if (coatGene === 2) return baseGradient.map(c => mix(c, "#140d26", 0.3));
  return baseGradient.slice();
}
