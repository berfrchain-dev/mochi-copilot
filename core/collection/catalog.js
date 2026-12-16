// What the collection is made of: the types, the part slots, the Tier I variants, the four
// branches and the three alignment sets. The type list below is the registry; an external one
// (JIMO_COLLECTION_REGISTRY, a JSON file with the same shape) replaces it when set. Everything else in core/collection takes its lists here.
import fs from "node:fs";

const REGISTRY = process.env.JIMO_COLLECTION_REGISTRY || null;

export const SLOTS = ["ears", "eyes", "mouth", "tail", "head"];
export const BRANCHES = ["strike", "guard", "hex", "flow"];
// alignment sets are type-less parts: their own art and palette, offered by reputation
export const ALIGNMENTS = {
  radiant:   { side: "light", tiers: [2, 3] },
  corrupt:   { side: "dark",  tiers: [2, 3] },
  celestial: { side: "light", tiers: [3] },   // the rare top of the light side
};
export const SHAPES = ["round", "fluffy", "chunky", "sleek"];

// the registry: elemental types in three groups (heat beats ground beats deep beats heat); a
// draft type is known but not yet mintable
const BUILT_IN = {
  hatchVariants: ["a", "b", "c"],
  groups: { heat: { beats: "ground" }, ground: { beats: "deep" }, deep: { beats: "heat" }, none: { beats: null } },
  types: [
    ["fire", "heat"], ["lightning", "heat"], ["metal", "heat"], ["earth", "ground"], ["plant", "ground"], ["bug", "ground"],
    ["water", "deep"], ["shadow", "deep"], ["cosmic", "deep"], ["genesis", "none"], ["nocturnal", "deep", true],
  ].map(([id, group, draft = false]) => ({ id, group, draft })),
};

export function loadCatalog(file = REGISTRY) {
  let reg = BUILT_IN;
  try { if (file && fs.existsSync(file)) reg = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* the built-in list stands */ }
  const types = (reg.types || []).map(t => ({ id: t.id, group: t.group, draft: !!t.draft }));
  return {
    types,
    groups: reg.groups || BUILT_IN.groups,
    variants: reg.hatchVariants || BUILT_IN.hatchVariants,
    // the types a new Jimo can be born as: not a draft, not the rare Genesis coat
    mintable: types.filter(t => !t.draft && t.id !== "genesis").map(t => t.id),
    has: id => types.some(t => t.id === id),
  };
}

export const CATALOG = loadCatalog();
