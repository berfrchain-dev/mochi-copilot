// The tier of a token, the one rule for the playbook, the scout and the mode switches:
// trencher (on the curve, or bonded under $50k), midcap (bonded, $50k to $1M), largecap ($1M+).
// `bonded` unknown: a market cap of $70k or more is taken as bonded (a curve graduates well below that).
import { CURVE_DEX } from "../solana/consts.js";
export const TIER = { midcap: 50000, largecap: 1000000, bondedGuess: 70000 };
export function tierOf({ mcapUsd = null, dexId = null, bonded = null } = {}) {
  const curve = dexId ? CURVE_DEX.test(dexId) : null;
  if (bonded == null) bonded = curve === null ? (mcapUsd != null ? mcapUsd >= TIER.bondedGuess : null) : !curve;
  const tier = mcapUsd == null ? null : mcapUsd >= TIER.largecap ? "largecap" : bonded && mcapUsd >= TIER.midcap ? "midcap" : "trencher";
  return { tier, bonded, curve };
}
