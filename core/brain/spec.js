// The trader body: what Jimo senses about a new pair and what it can do about it.
//
// Like the original Mochi, no sense names a verdict. Every value is population coded into cells
// between 0 and 1 (three levels for a quantity, one-hot for a kind, a bit for a fact). A fact
// that is not known yet leaves its cells at zero; the `stage` cells say how much is known.
// A saved brain fits exactly this body. The trader brain is then born again from the graded log,
// which keeps every row readable by sense name (layouts.js), so a new sense costs no memory.

export const ACTIONS = ["skip", "watch", "ape_small", "ape"];

export const SENSES = [
  { name: "narrative.score", size: 3, area: "narrative" },
  { name: "narrative.meta", size: 8, area: "narrative" },   // ai, animal, political, celeb, culture, fintech, food, none
  { name: "narrative.flags", size: 6, area: "narrative" },  // copycat, derivative, spammy, lowEffort, thesis, mismatch
  { name: "narrative.heat", size: 3, area: "narrative" },   // how hot its words are in the trenches right now
  { name: "narrative.history", size: 3, area: "narrative" }, // how those words have paid in graded verdicts
  { name: "chain.authority", size: 3, area: "chain" },      // mint renounced, freeze revoked, lp safe
  { name: "chain.top10", size: 3, area: "chain" },
  { name: "chain.dev", size: 3, area: "chain" },
  { name: "chain.bundle", size: 3, area: "chain" },
  { name: "chain.snipers", size: 3, area: "chain" },
  { name: "chain.buyers100", size: 3, area: "chain" },
  { name: "chain.buyRatio", size: 3, area: "chain" },
  { name: "chain.speed100", size: 3, area: "chain" },
  { name: "chain.rug", size: 3, area: "chain" },
  { name: "market.mcap", size: 3, area: "market" },
  { name: "market.liq", size: 3, area: "market" },
  { name: "market.age", size: 3, area: "market" },
  { name: "market.vol5m", size: 3, area: "market" },
  { name: "market.chg5m", size: 3, area: "market" },
  { name: "market.holders", size: 3, area: "market" },
  { name: "social.twitter", size: 4, area: "social" },      // has, aged, followed, handle matches
  { name: "social.website", size: 4, area: "social" },      // has, domain aged, quality, template
  { name: "social.github", size: 3, area: "social" },       // has, active, starred
  { name: "social.telegram", size: 1, area: "social" },
  { name: "social.xhistory", size: 3, area: "social" },     // how the tokens this X handle fronted before went
  { name: "social.xreuse", size: 1, area: "social" },       // the handle fronted another launch this week
  { name: "dev.launches", size: 3, area: "dev" },           // how many launches this wallet is known for
  { name: "dev.history", size: 3, area: "dev" },            // how its graded tokens went (rugs vs pumps)
  { name: "dev.age", size: 3, area: "dev" },                // wallet age and activity
  { name: "source.platform", size: 5, area: "source" },     // pumpfun, bonk, raydium, meteora, other
  { name: "source.site", size: 6, area: "source" },         // axiom, gmgn, padre, direct, scout, friend
  { name: "market.pulse", size: 3, area: "market" },        // how alive the trenches are right now
  { name: "market.organic", size: 3, area: "market" },      // is the volume real: wallets, net buyers, bundle, snipers, insiders
  { name: "holders.earlyIn", size: 3, area: "chain" },      // share of the launch buy still held (mature tokens)
  { name: "holders.clusters", size: 3, area: "chain" },     // supply held by linked wallet clusters
  { name: "holders.mature", size: 1, area: "chain" },       // old enough that the launch is history
  { name: "wallets.smart", size: 3, area: "chain" },        // smart-money wallets in (book: labels, GMGN tags, own reputation)
  { name: "wallets.kol", size: 3, area: "chain" },          // KOL wallets in the top / early
  { name: "wallets.farmer", size: 3, area: "chain" },       // farmers / dumpers in: tagged wallets that already sold
  { name: "entry.phase", size: 6, area: "market" },         // launch, early, running, dip, distribution, dead (the playbook)
  { name: "entry.conviction", size: 3, area: "market" },    // the playbook's conviction
  { name: "entry.people", size: 3, area: "chain" },         // confluence weighed by who they are (-1..1)
  // body v2: what the scanner, the playbook, the deep read and the tape already knew but never said
  { name: "market.chg1h", size: 3, area: "market" },
  { name: "market.chg6h", size: 3, area: "market" },
  { name: "market.chg24h", size: 3, area: "market" },
  { name: "market.vol1h", size: 3, area: "market" },
  { name: "market.vol24h", size: 3, area: "market" },
  { name: "market.buys5m", size: 3, area: "market" },       // share of 5m transactions that are buys
  { name: "market.buys1h", size: 3, area: "market" },
  { name: "flow.netBuyers", size: 3, area: "market" },      // Jupiter 5m net buyers, signed
  { name: "flow.holders", size: 3, area: "market" },        // Jupiter 5m holder change, signed
  { name: "fees.paying", size: 3, area: "chain" },          // share of sampled txs paying priority or a tip
  { name: "fees.tips", size: 3, area: "chain" },
  { name: "research.strength", size: 3, area: "narrative" },
  { name: "research.buzz", size: 3, area: "narrative" },
  { name: "wave.role", size: 5, area: "narrative" },        // alone, runner, original, contender, copy
  { name: "chart.phase", size: 7, area: "market" },         // parabolic, stretched, breakout, pullback, bleeding, accumulation, ranging
  { name: "entry.tier", size: 3, area: "market" },          // trencher, midcap, largecap
  { name: "entry.stops", size: 1, area: "market" },         // the playbook holds a hard stop
  { name: "entry.risks", size: 3, area: "market" },         // how many risks it lists
  { name: "holders.linked", size: 3, area: "chain" },       // supply in linked wallet clusters (deep read)
  { name: "tape.fomo", size: 3, area: "chain" },
  { name: "tape.rug", size: 3, area: "chain" },             // the tape's rug feeling
  { name: "tape.linkedSell", size: 3, area: "chain" },      // supply the linked wallets sold
  { name: "tape.net", size: 3, area: "chain" },             // last minute's net SOL, signed
  { name: "focus.move", size: 3, area: "market" },          // price since the page opened, signed
  { name: "focus.liqDrop", size: 3, area: "market" },
  { name: "stage", size: 3, area: "source" },               // t0 (feed only), t1 (+chain/market), t2 (+osint)
];

export const INPUTS = SENSES.reduce((n, s) => n + s.size, 0);

// The body's name: rows of the graded log carry it, so a later body can still read them by sense.
export const SPEC_ID = "jimo-spec/2";

export const SPEC = { schema: SPEC_ID, actions: ACTIONS, senses: SENSES, inputs: INPUTS };

// Offsets of every sense in the observation vector, by name.
export const OFFSETS = (() => {
  const out = {};
  let at = 0;
  for (const s of SENSES) { out[s.name] = at; at += s.size; }
  return out;
})();

// Genes for the trader brain. Smaller than the pet's (103 inputs, 4 actions) and a little more
// willing to learn from a single outcome, because a day of launches brings fewer lessons than a
// day in the room.
export const GENES = {
  layout: "compose", association: 256, first: 0, temperature: 0.12,
  teach_eta: 0.5, teach_margin: 0.6, trace_amplitude: 0.0, trace_decay: 0.8,
  reward_eta: 0.1, sleep_transfer: 0.5,
};
