// The collection core: genes (Axie-style D/R1/R2), reputation, karma, evolution offers, and the
// conduct reader on hand-made transactions. Offline and deterministic.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-collection-"));
const { prng } = await import("../core/collection/prng.js");
const G = await import("../core/collection/genes.js");
const K = await import("../core/collection/karma.js");
const E = await import("../core/collection/evolution.js");
const { Conduct, eventsOf } = await import("../core/collection/conduct.js");
const { ConductTracker } = await import("../core/collection/tracker.js");

let failures = 0, checks = 0;
function ok(cond, name, detail = "") { checks++; if (!cond) { failures++; console.log(`FAIL ${name}${detail ? `: ${detail}` : ""}`); } }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const DAY = 86400000, T0 = Date.UTC(2026, 9, 1);

// ---------- prng ----------
{
  const a = prng("x"), b = prng("x"), c = prng("y");
  const sa = [a.next(), a.next()], sb = [b.next(), b.next()];
  ok(sa[0] === sb[0] && sa[1] === sb[1], "prng: same seed, same stream");
  ok(c.next() !== sa[0], "prng: another seed, another stream");
}

// ---------- genes ----------
{
  const g = G.mintGenome("seed-1");
  ok(JSON.stringify(g) === JSON.stringify(G.mintGenome("seed-1")), "genes: a mint is deterministic");
  const text = G.encodeGenome(g);
  ok(text.startsWith("mg2:") && JSON.stringify(G.decodeGenome(text)) === JSON.stringify(g), "genes: encode/decode round trip", text);
  let threw = false; try { G.decodeGenome(text.replace(/fire|water|earth|plant|shadow|lightning|metal|bug|cosmic/, "nope")); } catch { threw = true; }
  ok(threw, "genes: a bad gene is refused");
  const p = G.purity(g);
  ok(p >= 0 && p <= 1, "genes: purity in 0..1", String(p));
  const pure = { ...g, parts: Object.fromEntries(Object.keys(g.parts).map(s => [s, { d: `${g.type}.a`, r1: `${g.type}.b`, r2: `${g.type}.c` }])) };
  ok(G.purity(pure) === 1, "genes: an all-own-type genome is pure");
  ok(G.bornParts(g).ears === `ears.${g.parts.ears.d.split(".")[0]}.1.${g.parts.ears.d.split(".")[1]}`, "genes: born parts come from D");
  // Axie inheritance: the child's D comes from a parent's D 37.5%, R1 9.375%, R2 3.125%
  const mk = (t, tag) => ({ v: 2, type: t, coat: { d: 0, r1: 1, r2: 2 }, skin: "normal", parts: Object.fromEntries(["ears", "eyes", "mouth", "tail", "head"].map(s => [s, { d: `${tag[0]}.a`, r1: `${tag[1]}.a`, r2: `${tag[2]}.a` }])) });
  const A = mk("fire", ["fire", "water", "earth"]), B = mk("plant", ["plant", "shadow", "metal"]);
  const n = 20000, seen = {};
  for (let i = 0; i < n; i++) { const d = G.breed(A, B, `b${i}`).parts.ears.d.split(".")[0]; seen[d] = (seen[d] || 0) + 1; }
  ok(near(seen.fire / n, 0.375, 0.015) && near(seen.water / n, 0.09375, 0.01) && near(seen.earth / n, 0.03125, 0.006), "genes: breeding follows Axie's D/R1/R2 odds", JSON.stringify(seen));
  ok(near(G.EXPRESS.d + G.EXPRESS.r1 + G.EXPRESS.r2, 1, 1e-9), "genes: expression weights sum to 1");
  ok(G.coatColours(["#ff0000"], 1)[0] !== "#ff0000" && G.coatColours(["#ff0000"], 0)[0] === "#ff0000", "genes: coat genes shift the palette");
}

// ---------- reputation and karma ----------
{
  const start = K.ownerReputation([], { now: T0 });
  ok(start.rep === 500 && start.confidence === 0, "karma: a new owner starts neutral with no confidence", JSON.stringify(start));
  const clean = Array.from({ length: 40 }, (_, i) => ({ at: T0 - i * 3600e3, kind: "trade", side: "clean", w: 1 }));
  const good = K.ownerReputation(clean, { now: T0 });
  ok(good.rep > 750 && good.confidence > 0.6, "karma: clean trading builds reputation", JSON.stringify(good));
  const dirty = K.ownerReputation([...clean, ...Array.from({ length: 8 }, () => ({ at: T0, kind: "wash", side: "dirty", w: 1.5 }))], { now: T0 });
  ok(dirty.rep < good.rep - 200 && dirty.reasons[0].kind === "wash", "karma: dirty evidence weighs three times", JSON.stringify(dirty));
  const rug = K.ownerReputation([...clean, ...clean, { at: T0 - 10 * DAY, kind: "rug", side: "dirty", w: 1, severe: true }], { now: T0 });
  ok(rug.rep <= 399 && rug.capped, "karma: a recent rug caps reputation at Shady", JSON.stringify(rug));
  const old = K.ownerReputation([{ at: T0 - 400 * DAY, kind: "rug", side: "dirty", w: 4, severe: true }, ...clean], { now: T0 });
  ok(!old.capped && old.rep > 600, "karma: an old rug fades", JSON.stringify(old));
  const down = K.driftKarma({ value: 800, at: T0 }, 200, T0 + 3 * DAY).value, up = K.driftKarma({ value: 200, at: T0 }, 800, T0 + 3 * DAY).value;
  ok(near(down, 500, 1) && up < 400, "karma: corruption is fast (3-day half-life), trust slow", `${down} ${up}`);
  ok(K.bandOf(150).key === "fallen" && K.bandOf(650).key === "trusted" && K.bandOf(900).key === "luminous", "karma: bands");
}

// ---------- alignment odds ----------
{
  let lastC = 2, lastR = -1, mono = true;
  for (let x = 0; x <= 1000; x += 50) {
    const o = K.alignmentOdds(x, { holder: 0.5 });
    if (o.corrupt > lastC + 1e-9 || o.radiant + o.celestial < lastR - 1e-9) mono = false;
    lastC = o.corrupt; lastR = o.radiant + o.celestial;
    ok(near(o.corrupt + o.neutral + o.radiant + o.celestial, 1, 1e-3), `odds: sum to 1 at ${x}`);
  }
  ok(mono, "odds: corruption falls and light rises with karma");
  ok(K.alignmentOdds(900, { confidence: 0 }).radiant === 0, "odds: no light without a track record");
  ok(K.alignmentOdds(900, { holder: 1 }).radiant > K.alignmentOdds(900, { holder: 0 }).radiant, "odds: good holders get more light");
  ok(K.alignmentOdds(950, { tier: 2, holder: 1 }).celestial === 0 && K.alignmentOdds(950, { tier: 3, holder: 1 }).celestial > 0, "odds: celestial only at Tier III");
  ok(K.alignmentOdds(300, { holder: 1 }).radiant === 0, "odds: holding does not buy light below 500");
}

// ---------- evolution ----------
{
  const g = G.mintGenome("evo");
  ok(E.SCHEDULE.length === 13 && E.SCHEDULE.filter(e => e.kind === "body").map(e => e.level).join() === "30,60,90", "evolution: 10 part upgrades and bodies at 30/60/90");
  let s = E.newState(g);
  ok(E.pending(s).length === 0, "evolution: nothing pending at level 1");
  s = { ...s, level: 30 };
  ok(E.pending(s).map(e => e.key).join() === "part:10,part:20,body:30,part:30", "evolution: pending milestones in order", E.pending(s).map(e => e.key).join());
  const args = { genome: g, slot: "ears", tier: 2, karma: 550, holder: 0.5, confidence: 1, seed: "m1:10" };
  const o1 = E.partOffers(args), o2 = E.partOffers(args);
  ok(JSON.stringify(o1) === JSON.stringify(o2), "evolution: offers are fixed by their seed");
  ok(o1.options.map(o => o.branch).join() === "strike,guard,hex,flow", "evolution: one option per branch");
  let floorOk = true;
  for (let i = 0; i < 300; i++) if (E.partOffers({ ...args, karma: 50, seed: `f${i}` }).options.filter(o => o.align === "corrupt").length < 2) floorOk = false;
  ok(floorOk, "evolution: a fallen Jimo always gets at least two corrupt options");
  let lightSeen = false;
  for (let i = 0; i < 400 && !lightSeen; i++) lightSeen = E.partOffers({ ...args, karma: 950, holder: 1, seed: `l${i}` }).options.some(o => o.align === "radiant");
  ok(lightSeen, "evolution: a luminous Jimo is offered light parts");
  const m = E.pending(s)[0], pick = o1.options[0];
  const s2 = E.choose(s, m, pick);
  ok(s2.parts.ears.id === pick.id && s2.parts.ears.history.length === 1 && s.parts.ears.tier === 1, "evolution: choose applies without mutating");
  let threw = false; try { E.choose(s2, m, pick); } catch { threw = true; }
  ok(threw, "evolution: a milestone is chosen once");
  const dark = { ...s2, parts: { ...s2.parts, ears: { ...s2.parts.ears, align: "corrupt", type: "corrupt", branch: "hex", tier: 2, id: "ears.corrupt.2.hex" } } };
  threw = false; try { E.purify(dark, "ears", { genome: g, karma: 500 }); } catch { threw = true; }
  ok(threw, "evolution: purifying needs Trusted karma");
  const redeemed = E.purify(dark, "ears", { genome: g, karma: 700 });
  ok(redeemed.parts.ears.align === "neutral" && redeemed.parts.ears.redeemed && redeemed.parts.ears.id === `ears.${g.parts.ears.d.split(".")[0]}.2.hex`, "evolution: purify returns the D-type part, marked redeemed");
}

// ---------- conduct: patterns ----------
const MAIN = "Main1111111111111111111111111111111111111111", ALT = "Alt22222222222222222222222222222222222222222";
const SIDE = ["Side1", "Side2", "Side3", "Side4"].map(s => s.padEnd(44, "9"));
let n = 0;
const ev = (kind, at, extra) => ({ kind, at, sig: `${kind}-${at}-${n++}`, ...extra });
{
  // an honest trader: buys, holds twenty minutes, sells, wins some and loses some
  const c = new Conduct({ linked: [MAIN] });
  for (let i = 0; i < 12; i++) {
    const at = T0 + i * 3600e3;
    c.ingest([ev("swap", at, { side: "buy", wallet: MAIN, mint: `M${i}`, qty: 1000, sol: 1 })]);
    c.ingest([ev("swap", at + 20 * 60e3, { side: "sell", wallet: MAIN, mint: `M${i}`, qty: 1000, sol: i % 3 ? 1.4 : 0.7 })]);
  }
  const r = K.ownerReputation(c.entries, { now: T0 + DAY });
  ok(c.entries.every(e => e.side === "clean") && r.rep > 600, "conduct: an honest trader (wins and losses) builds reputation", JSON.stringify(r));
  ok(c.holder() > 0.8, "conduct: holding past a scalp shows as holder", String(c.holder()));
}
{
  // a serial rugger: funds side wallets, launches, gets its launch back from them, dumps it
  const c = new Conduct({ linked: [MAIN] });
  for (let i = 0; i < 20; i++) c.ingest([ev("sol-out", T0 - 30 * DAY + i * DAY, { wallet: MAIN, to: `Pay${i}`.padEnd(44, "1"), sol: 0.1 })]);   // a normal pace of payments
  SIDE.forEach((s, i) => c.ingest([ev("sol-out", T0 - 10 * 60e3 + i, { wallet: MAIN, to: s, sol: 1 })]));
  c.ingest([ev("create", T0, { wallet: MAIN, mint: "RUG" }), ev("swap", T0, { side: "buy", wallet: MAIN, mint: "RUG", qty: 1e6, sol: 1 })]);
  c.ingest([ev("token-in", T0 + 60e3, { wallet: MAIN, mint: "RUG", qty: 4e6, from: SIDE[0] })]);
  const sell = ev("swap", T0 + 30 * 60e3, { side: "sell", wallet: MAIN, mint: "RUG", qty: 5e6, sol: 6 });
  c.ingest([sell]);
  c.ingest([ev("sol-in", T0 + 40 * 60e3, { wallet: MAIN, from: SIDE[1], sol: 1.5 })]);
  const kinds = new Set(c.entries.map(e => e.kind));
  ok(["bundle-prep", "consolidation", "dump", "rug", "cash-back"].every(k => kinds.has(k)), "conduct: a bundled rug is read as one", [...kinds].join());
  ok(c.flagFor(sell.sig) === "own-launch", "conduct: dumping an own launch earns no XP");
  const r = K.ownerReputation(c.entries, { now: T0 + DAY });
  ok(r.capped && r.rep <= 399, "conduct: the rugger is capped", JSON.stringify(r));
}
{
  // wash between two own wallets, and churn
  const c = new Conduct({ linked: [MAIN, ALT] });
  const b = ev("swap", T0, { side: "buy", wallet: MAIN, mint: "W", qty: 10, sol: 1 }), s = ev("swap", T0 + 20e3, { side: "sell", wallet: ALT, mint: "W", qty: 10, sol: 1 });
  c.ingest([b]); c.ingest([s]);
  ok(c.flagFor(b.sig) === "wash" && c.flagFor(s.sig) === "wash", "conduct: two own wallets trading each other is wash");
  const cb = ev("swap", T0 + DAY, { side: "buy", wallet: MAIN, mint: "C", qty: 10, sol: 1 }), cs = ev("swap", T0 + DAY + 15e3, { side: "sell", wallet: MAIN, mint: "C", qty: 10, sol: 1.005 });
  c.ingest([cb]); c.ingest([cs]);
  ok(c.flagFor(cs.sig) === "churn", "conduct: a flat round trip in seconds is churn");
  const qb = ev("swap", T0 + 2 * DAY, { side: "buy", wallet: MAIN, mint: "Q", qty: 10, sol: 1 }), qs = ev("swap", T0 + 2 * DAY + 15e3, { side: "sell", wallet: MAIN, mint: "Q", qty: 10, sol: 1.6 });
  c.ingest([qb]); c.ingest([qs]);
  ok(!c.flagFor(qs.sig), "conduct: a fast trade that really made money is not churn");
  const c2 = new Conduct({ linked: [MAIN, ALT] });
  c2.ingest([ev("create", T0, { wallet: MAIN, mint: "S" })]);
  const snipe = ev("swap", T0 + 5e3, { side: "buy", wallet: ALT, mint: "S", qty: 5, sol: 2 });
  c2.ingest([snipe]);
  ok(c2.flagFor(snipe.sig) === "self-snipe", "conduct: an own wallet sniping an own launch");
  const before = c2.entries.length;
  c2.ingest([snipe], snipe.sig); c2.ingest([snipe], snipe.sig);
  ok(c2.entries.length <= before + 1, "conduct: a signature is read once");
}

// ---------- conduct: reading real-shaped transactions ----------
{
  const linked = new Set([MAIN]);
  const tb = (owner, mint, amount) => ({ owner, mint, uiTokenAmount: { uiAmount: amount } });
  const buy = {
    slot: 1, blockTime: T0 / 1000,
    transaction: { message: { accountKeys: [{ pubkey: MAIN }, { pubkey: "Pool" }], instructions: [] } },
    meta: { err: null, fee: 5000, preBalances: [2e9, 0], postBalances: [1e9 - 5000, 0], preTokenBalances: [tb("Pool", "TOK", 1000)], postTokenBalances: [tb(MAIN, "TOK", 100), tb("Pool", "TOK", 900)], innerInstructions: [] },
  };
  const e1 = eventsOf(buy, "sig-buy", linked);
  ok(e1.length === 1 && e1[0].kind === "swap" && e1[0].side === "buy" && near(e1[0].sol, 1, 1e-6) && e1[0].qty === 100, "read: a buy", JSON.stringify(e1));
  const launch = {
    slot: 2, blockTime: T0 / 1000,
    transaction: { message: { accountKeys: [{ pubkey: MAIN }], instructions: [{ program: "system", parsed: { type: "transfer", info: { source: MAIN, destination: SIDE[0], lamports: 5e8 } } }] } },
    meta: { err: null, fee: 5000, preBalances: [3e9], postBalances: [2.5e9 - 5000], preTokenBalances: [], postTokenBalances: [],
      innerInstructions: [{ instructions: [{ program: "spl-token", parsed: { type: "initializeMint2", info: { mint: "NEW", decimals: 6 } } }, { program: "spl-token", parsed: { type: "initializeMint2", info: { mint: "ART", decimals: 0 } } }] }] },
  };
  const e2 = eventsOf(launch, "sig-launch", linked);
  ok(e2.some(e => e.kind === "sol-out" && e.to === SIDE[0] && e.sol === 0.5) && e2.some(e => e.kind === "create" && e.mint === "NEW") && !e2.some(e => e.mint === "ART"), "read: a transfer and a token launch, not an NFT", JSON.stringify(e2));
  const transferIn = {
    slot: 3, blockTime: T0 / 1000,
    transaction: { message: { accountKeys: [{ pubkey: SIDE[0] }, { pubkey: MAIN }], instructions: [] } },
    meta: { err: null, fee: 5000, preBalances: [1e9, 1e9], postBalances: [1e9 - 5000, 1e9], preTokenBalances: [tb(SIDE[0], "NEW", 50)], postTokenBalances: [tb(SIDE[0], "NEW", 0), tb(MAIN, "NEW", 50)], innerInstructions: [] },
  };
  const e3 = eventsOf(transferIn, "sig-in", linked);
  ok(e3.length === 1 && e3[0].kind === "token-in" && e3[0].from === SIDE[0], "read: tokens arriving from another wallet", JSON.stringify(e3));
  ok(eventsOf({ ...buy, meta: { ...buy.meta, err: { x: 1 } } }, "s", linked).length === 0, "read: a failed tx says nothing");
}

// ---------- the tracker, offline ----------
{
  const t = new ConductTracker({ log: () => {} });
  t.link([MAIN]);
  const snap = t.snapshot(T0);
  ok(snap.owner.rep === 500 && snap.karma === 500 && snap.band === "neutral" && snap.odds.tier2.neutral > 0.9, "tracker: a fresh Jimo is neutral", JSON.stringify(snap));
  t.save();
  ok(fs.existsSync(path.join(process.env.JIMO_HOME, "conduct.json")), "tracker: saves conduct.json in the data folder");
}

console.log(`${checks - failures}/${checks} collection checks passed`);
process.exit(failures ? 1 : 0);
