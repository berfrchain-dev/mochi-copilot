// Characterization tests for the pure decision and text functions: the output for fixed inputs is
// frozen in tests/fixtures/golden.json. A change in behaviour fails here until the golden file is
// refreshed on purpose with UPDATE_GOLDEN=1. Runs offline, no brain.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-unit-"));
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const { readEntry } = await import("../core/scan/playbook.js");
const { reflexTake, tidy, sentence, briefTake } = await import("../core/voice/reflex.js");
const { Scanner } = await import("../core/scan/pipeline.js");
const { observe } = await import("../core/scan/features.js");
const { organicScore } = await import("../core/scan/organic.js");
const { rankWave } = await import("../core/scan/wave.js");
const { scoreNarrative } = await import("../core/scan/narrative.js");
const { b58encode, b58decode } = await import("../core/scan/chain.js");
const dip = await import("../core/scan/dip.js").catch(() => ({}));
const { judgeMood } = await import("../core/scan/evidence.js");

const goldenFile = path.join(here, "fixtures", "golden.json");
const update = !!process.env.UPDATE_GOLDEN;
const golden = fs.existsSync(goldenFile) ? JSON.parse(fs.readFileSync(goldenFile, "utf8")) : {};
const next = {};
let failures = 0, checks = 0;
const VOLATILE = new Set(["at", "ms", "sinceStartMs", "brainMs", "entryPrev", "createdAt"]);
const norm = (v) => {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) { if (VOLATILE.has(k)) continue; o[k] = norm(v[k]); } return o; }
  return v === undefined ? null : v;
};
function snap(name, value) {
  checks++;
  const v = norm(value); next[name] = v;
  if (update || !(name in golden)) return;
  const a = JSON.stringify(v), b = JSON.stringify(golden[name]);
  if (a !== b) { failures++; console.log(`FAIL ${name}\n  now:    ${a.slice(0, 300)}\n  golden: ${b.slice(0, 300)}`); }
}
const check = (name, ok, detail = "") => { checks++; if (!ok) { failures++; console.log(`FAIL ${name} ${detail}`); } };

// --- fixtures: captured real records plus synthetic ones that force each playbook phase
const recDir = path.join(here, "fixtures", "records");
const records = fs.existsSync(recDir) ? fs.readdirSync(recDir).filter(f => f.endsWith(".json")).map(f => [f.replace(/\.json$/, ""), JSON.parse(fs.readFileSync(path.join(recDir, f), "utf8"))]) : [];
const base = (over) => ({
  token: { mint: "So11111111111111111111111111111111111111112", name: "Chill Capy", symbol: "CAPY", platform: "pumpfun", feeds: ["axiom"], socials: { twitter: "https://x.com/chillcapy" }, description: "chill capybara community coin" },
  stage: 2, done: true, priority: 4,
  narrative: { score: 0.62, meta: "animals", reasons: ["capybara wave"] },
  chain: { ok: true, mintRenounced: true, freezeRevoked: true, lpSafe: true, top10Pct: 22, devPct: 3, bundlePct: 6, sniperPct: 9, uniqueBuyers: 80, buyRatio: 0.72, secondsTo100: 300, txCount: 420, fees: { paidPct: 55, tipPct: 12, medianFeeSol: 0.0009 } },
  market: { ok: true, mcapUsd: 42000, liquidityUsd: 12000, change5mPct: 14, change1hPct: 40, volume5mUsd: 9000, volume1hUsd: 60000, volume24hUsd: 61000, buys5m: 60, sells5m: 25, buys1h: 400, sells1h: 220, ageSeconds: 1500, quoteSymbol: "SOL", dexId: "pumpfun" },
  rug: { ok: true, scoreNormalised: 12, danger: false, insiders: 0, holders: 300 },
  jup: { ok: true, holders: 300, devMints: 1, devMigrations: 0, topHoldersPct: 24, organic: 60, flow5m: { buys: 60, sells: 25, netBuyers: 20, holderChange: 15, priceChange: 14 }, flow1h: { buys: 400, sells: 220, priceChange: 40 }, day: { volumeUsd: 61000, priceChange: 40, holderChange: 200 } },
  holders: { ok: true, mature: true, top10Pct: 22, poolPct: 30, insiderTopPct: 4, devInTop: false, clusters: 0, earlyStillIn: 7, earlyBuyers: 10 },
  organic: { score: 0.66, label: "organic", riskPlay: false, notes: [], traders5m: 70 },
  verdict: { action: "ape_small", label: "SMALL APE", confidence: 0.61, apeMass: 0.5, policy: [0.1, 0.2, 0.5, 0.2], reasons: ["clean launch", "wave: capybara"], stage: 2, source: "engine" },
  ...over,
});
const synthetic = [
  ["launch-clean", base({})],
  ["launch-bundled", base({ chain: { ok: true, mintRenounced: false, freezeRevoked: false, lpSafe: false, top10Pct: 71, devPct: 28, bundlePct: 62, sniperPct: 44, uniqueBuyers: 6, buyRatio: 0.3, secondsTo100: 12, txCount: 50, fees: { paidPct: 5, tipPct: 70 } }, market: { ok: true, mcapUsd: 9000, liquidityUsd: 1800, change5mPct: -35, volume5mUsd: 400, buys5m: 3, sells5m: 14, ageSeconds: 240, quoteSymbol: "SOL", dexId: "pumpfun" }, verdict: { action: "skip", label: "SKIP", confidence: 0.8, policy: [0.8, 0.1, 0.05, 0.05], reasons: ["bundled 62%"], stage: 2 } })],
  ["running-dip", base({ market: { ok: true, mcapUsd: 180000, liquidityUsd: 35000, change5mPct: -22, change1hPct: 120, volume5mUsd: 30000, volume1hUsd: 400000, buys5m: 90, sells5m: 130, ageSeconds: 5400, quoteSymbol: "SOL", dexId: "raydium" }, focusStats: { high: 260000 } })],
  ["dead", base({ market: { ok: true, mcapUsd: 4000, liquidityUsd: 900, change5mPct: 0, change1hPct: -70, volume5mUsd: 0, volume1hUsd: 120, volume24hUsd: 3000, buys5m: 0, sells5m: 0, ageSeconds: 20000, quoteSymbol: "SOL", dexId: "pumpfun" }, jup: { ok: false } })],
  ["established", base({ market: { ok: true, mcapUsd: 2400000, liquidityUsd: 300000, change5mPct: 1, change1hPct: 4, change24hPct: 18, volume5mUsd: 12000, volume1hUsd: 150000, volume24hUsd: 3200000, buys5m: 40, sells5m: 35, buys24h: 9000, sells24h: 8500, ageSeconds: 17 * 86400, quoteSymbol: "SOL", dexId: "raydium" }, research: { brief: { what: "AI influencer token", who: "known team", backing: "none", events: [], buzz: 55, narrativeStrength: 60 } } })],
  ["no-market", base({ market: { ok: false }, jup: { ok: false }, rug: { ok: false }, holders: { ok: false }, organic: null, verdict: { action: "watch", label: "WATCH", confidence: 0.4, policy: [0.3, 0.4, 0.2, 0.1], reasons: [], stage: 1 }, stage: 1, done: false })],
];
const scanner = new Scanner({ brain: null, life: null, emit: () => {}, log: () => {}, settings: { inMode: () => true, get: () => true } });
const life = { needs: { hunger: 0.3, thirst: 0.2, fatigue: 0.1, boredom: 0.2 }, recentPnl: 0, streak: 0 };
for (const [name, fixture] of [...synthetic, ...records]) {
  const record = structuredClone(fixture);
  const entry = readEntry(record);
  snap(`readEntry.${name}`, entry);
  record.entry = entry;
  const card = scanner.card(record);
  snap(`card.${name}`, card);
  const take = reflexTake(card);
  snap(`reflexTake.${name}`, take);
  check(`reflexTake.${name} present`, take != null);
  const obs = observe(record, life);
  check(`observe.${name} length`, Array.isArray(obs) && obs.length > 100 && obs.every(Number.isFinite), `len ${obs?.length}`);
  snap(`observe.${name}`, obs.map(v => Math.round(v * 1000) / 1000));
  snap(`organic.${name}`, organicScore(record));
  snap(`evidence.${name}`, judgeMood(record));
  snap(`narrative.${name}`, scoreNarrative(record.token));
  if (dip.judgeDip) { try { snap(`dip.${name}`, dip.judgeDip(record, entry)); } catch (e) { snap(`dip.${name}`, { threw: e.message }); } }
}
// text helpers
snap("tidy", ["$CAPY  is  up ~ 40% ;  liq = $12k", "Ape small, cut -35%. Take half at 2x.", "  double  spaces   and trailing  "].map(tidy));
snap("sentence", ["lowercase start without end", "Already fine.", ""].map(sentence));
snap("briefTake", ["Why: clean launch and a wave. Risk: bundles. Plan: take half at 2x, cut -35%.", "SKIP: bundled 62%, that is the stop. Also the dev dumped before."].map(briefTake));
// wave ranking
const now = Date.now();
const wave = [{ mint: "A", name: "Capy", mcapUsd: 90000, createdAt: now - 3600000 }, { mint: "B", name: "Capy", mcapUsd: 20000, createdAt: now - 1800000 }, { mint: "C", name: "capy coin", mcapUsd: 5000, createdAt: now - 60000 }];
snap("rankWave.A", rankWave("A", "capy", wave)); snap("rankWave.C", rankWave("C", "capy", wave));
// the AI router and Jev's calibration
const { decideTake, calibrate } = await import("../core/voice/router.js");
const J = (vibe, conf, ape) => ({ vibe, vibeConfidence: conf, apeable: ape });
const C = (call, lore, ev) => ({ symbol: "T", entry: { call }, research: lore ? { brief: { what: "a dog" } } : null, description: "", evidence: ev || { mood: "meh", pressure: 5, thresholds: { fud: 35 } } });
check("router: hover never calls the model", !decideTake({ card: C("APE", true), judgment: null, focused: false, allowModel: true, hasProvider: true }).model);
check("router: Jev confident on a SKIP settles it", !decideTake({ card: C("SKIP", true), judgment: J("meh", 0.7, 0.2), focused: true, allowModel: true, hasProvider: true }).model);
check("router: Jev unsure on an APE calls the model", decideTake({ card: C("APE", true), judgment: J("hype", 0.3, 0.5), focused: true, allowModel: true, hasProvider: true }).model);
check("router: unknown story on an APE sends the picture", decideTake({ card: C("SMALL APE", false), judgment: J("hype", 0.8, 0.8), focused: true, allowModel: true, hasProvider: true }).image);
check("router: no Jev answer falls back to the model", decideTake({ card: C("WATCH", true), judgment: null, focused: true, allowModel: true, hasProvider: true }).model);
check("calibrate: FUD without a base becomes meh", calibrate(C("SKIP", true), J("fud", 0.6, 0.2)).vibe === "meh");
check("calibrate: a hard fact makes FUD", calibrate(C("SKIP", true, { mood: "fud", pressure: 50, thresholds: { fud: 35 } }), J("hype", 0.7, 0.7)).vibe === "fud");
check("calibrate: FUD with real pressure stays", calibrate(C("SKIP", true, { mood: "meh", pressure: 30, thresholds: { fud: 35 } }), J("fud", 0.6, 0.2)).vibe === "fud");
// the owner's votes on alerts: relative, needs enough votes, likes pull it back
const taste = await import("../core/voice/alert-taste.js");
taste._reset();
for (let i = 0; i < 4; i++) taste.voteAlert("tape:sell", false);
check("alert taste: four 👎 are not enough", !taste.alertQuiet("tape:sell"));
taste.voteAlert("tape:sell", false);
check("alert taste: five 👎 make it quieter", taste.alertQuiet("tape:sell"));
for (let i = 0; i < 3; i++) taste.voteAlert("tape:sell", true);
check("alert taste: likes pull it back", !taste.alertQuiet("tape:sell"), JSON.stringify(taste.tasteOf("tape:sell")));
check("alert taste: other tags untouched", !taste.alertQuiet("episode:dump") && taste.tasteOf("episode:dump").n === 0);
taste._reset();
// what was said stays said: by meaning, not exact text
const said = await import("../core/voice/said.js");
said._reset();
check("said: first time speaks", said.firstTime("take:M:fud:SKIP", 60000));
check("said: the same take is not said again", !said.firstTime("take:M:fud:SKIP", 60000));
check("said: a turned call speaks", said.firstTime("take:M:fud:WATCH", 60000));
check("said: numbers do not make a new alert", said.signature("📡 4Abc… sold 3.1 SOL (2.4% of the pool)") === said.signature("📡 4Abc… sold 3.4 SOL (2.9% of the pool)"));
check("said: another wallet is a new alert", said.signature("📡 4Abc… sold 3.1 SOL") !== said.signature("📡 9Xyz… sold 3.1 SOL"));
said._reset();
// the advisor: luck, not ratios
const { Advisor } = await import("../core/life/advisor.js");
const adv = new Advisor(); const mk = (won, traits) => ({ won, pnlPct: won ? 50 : -30, traits });
adv.trades = [...Array(6)].map(() => mk(false, { meta: "none", bundled: true })).concat([...Array(7)].map((_, i) => mk(i < 2, { meta: "none", bundled: false })));
check("advisor: no warning on 'none meta' or on what luck explains", !adv.warn({ token: { mint: "A" } }, { force: true }), JSON.stringify(adv.patterns(3).map(g => [g.label, g.luck])));
adv.trades = [...Array(6)].map(() => mk(false, { bundled: true })).concat([...Array(14)].map((_, i) => mk(i < 10, { bundled: false })));
const aw = adv.warn({ token: { mint: "B" }, chain: { bundlePct: 40 } }, { force: true });
check("advisor: a pattern luck does not explain warns with the owner's numbers", aw && /bundled tokens/.test(aw.text) && /0 of 6/.test(aw.text), aw?.text);
// the market's regime does not flip on a score sitting on a line
const { MarketPulse } = await import("../core/market/pulse.js");
const mp = new MarketPulse({ emit: () => {}, log: () => {} });
check("pulse: the first read sets the regime at once", mp.settle(65).key === "hot");
mp.regime = mp.settle(65); mp.at = 1;
check("pulse: a score near the line keeps the regime", mp.settle(58).key === "hot");
const reads = [50, 50, 50, 50].map(s => mp.settle(s).key);
check("pulse: four reads past the line are not enough", reads.every(k => k === "hot"), reads.join(","));
check("pulse: the fifth read in a row turns it", mp.settle(50).key === "ok");
// the chat's orchestrator reads a question without a model
const { readQuestion, gather } = await import("../core/ask/index.js");
const { tradeOf } = await import("../core/ask/agents.js");
const OPEN_M = "Open1111111111111111111111111111111111pump", FRIEND = "Frnd1111111111111111111111111111111111wa11";
const fakeCop = { scanner: { get: m => (m === OPEN_M ? { token: { mint: OPEN_M, symbol: "PENG" } } : null), seen: new Map([[OPEN_M, { token: { mint: OPEN_M, symbol: "PENG" } }]]), card: () => ({}) }, focus: { mint: OPEN_M }, screen: {}, book: { preset: { [FRIEND]: { name: "Lucas Main" } }, labels: {}, who: () => null }, wallets: new Map([["MyWa11111111111111111111111111111111111111", {}]]) };
const q1 = await readQuestion("o que vc acha do trade do lucas main nesse token?", fakeCop);
check("ask: a preset name is a wallet", q1.wallets.length === 1 && q1.wallets[0].wallet === FRIEND, JSON.stringify(q1.wallets));
check("ask: 'nesse token' is the open page", q1.mints.length === 1 && q1.mints[0].mint === OPEN_M);
check("ask: 'o que vc acha' asks for judgment", q1.deep === true);
const q2 = await readQuestion("how much did my wallet make on $PENG", fakeCop);
check("ask: my wallet and a $TICKER", q2.wallets[0]?.wallet.startsWith("MyWa") && q2.mints[0]?.mint === OPEN_M && q2.deep === false, JSON.stringify(q2));
const q3 = await readQuestion("what did the whale do here?", fakeCop);
check("ask: a wallet question with no wallet says so", q3.wallets.length === 0 && q3.aboutWallets);
// a buy, a sell, a transfer, as one wallet sees them
const W1 = "Wa11et1111111111111111111111111111111111111", M1 = "Mint11111111111111111111111111111111111pump";
const txOf = (lamports, mine, other) => ({ blockTime: 1, meta: { err: null, fee: 5000, preBalances: [lamports[0]], postBalances: [lamports[1]], preTokenBalances: [{ mint: M1, owner: W1, uiTokenAmount: { uiAmount: mine[0] } }, ...(other ? [{ mint: M1, owner: "Side", uiTokenAmount: { uiAmount: other[0] } }] : [])], postTokenBalances: [{ mint: M1, owner: W1, uiTokenAmount: { uiAmount: mine[1] } }, ...(other ? [{ mint: M1, owner: "Side", uiTokenAmount: { uiAmount: other[1] } }] : [])] }, transaction: { message: { accountKeys: [{ pubkey: W1 }] } } });
check("ask: a buy", tradeOf(txOf([2e9, 1.5e9 - 5000], [0, 1000]), W1, M1)?.side === "buy");
check("ask: a sell", tradeOf(txOf([1e9, 1.4e9], [1000, 0]), W1, M1)?.side === "sell");
const tr = tradeOf(txOf([1e9, 1e9 - 5000], [1000, 0], [0, 1000]), W1, M1);
check("ask: a transfer out names the other side", tr?.side === "out" && tr.other === "Side", JSON.stringify(tr));
// bundles: evidence, not funding timing alone (copy traders and exchange withdrawals are not a hand)
const bun = await import("../core/scan/bundles.js");
bun._reset();
const ws5 = ["a1", "a2", "a3", "a4", "a5"];
const ctxOf = ({ funders, born, slots, pcts, busy = () => false }) => ({ fundingOf: w => ({ funder: funders[w], fundedAt: born[w] }), busy, pctOf: w => pcts[w], earlyBuys: Object.fromEntries(Object.entries(slots).map(([w, s]) => [w, { slot: s, at: born[w] + 600 }])) });
const T0 = 1_800_000_000;
// a Jito bundle: wallets born together, minutes before, all in one block, the same bag
const jito = bun.evidenceOf({ wallets: ws5 }, ctxOf({ funders: { a1: "f1", a2: "f2", a3: "f3", a4: "f4", a5: "f5" }, born: Object.fromEntries(ws5.map((w, i) => [w, T0 + i * 5])), slots: Object.fromEntries(ws5.map(w => [w, 500])), pcts: Object.fromEntries(ws5.map(w => [w, 1.2])) }));
check("bundles: a Jito bundle is confirmed", jito.confidence === "confirmed", JSON.stringify(jito));
// copy traders: old wallets (no birth in reach), their own funders, different blocks, uneven bags
const copy = bun.evidenceOf({ wallets: ws5 }, { fundingOf: () => null, busy: () => null, pctOf: w => ({ a1: 3, a2: 0.4, a3: 1.1, a4: 0.2, a5: 2 })[w], earlyBuys: { a1: { slot: 500 }, a2: { slot: 509 }, a3: { slot: 515 }, a4: { slot: 530 }, a5: { slot: 544 } } });
check("bundles: copy traders after a leader are weak", copy.confidence === "weak", JSON.stringify(copy));
// an exchange withdrawal minute: born together, but the funders are exchanges and nothing else ties them
const exch = bun.evidenceOf({ wallets: ws5 }, ctxOf({ funders: Object.fromEntries(ws5.map(w => [w, "binance"])), born: Object.fromEntries(ws5.map((w, i) => [w, T0 + i * 10])), slots: {}, pcts: { a1: 3, a2: 0.4, a3: 1.1, a4: 0.2, a5: 2 }, busy: f => f === "binance" }));
check("bundles: exchange-funded wallets born the same minute are weak", exch.confidence === "weak" && exch.signals.includes("exchangeFunded"), JSON.stringify(exch));
// learning: a signal whose groups never sell together loses weight
for (let i = 0; i < 10; i++) bun.learnGroup(["bornTogether"], false);
check("bundles: a signal that never proves out loses weight", bun.weightOf("bornTogether") < 1, String(bun.weightOf("bornTogether")));
for (let i = 0; i < 10; i++) bun.learnGroup(["boughtTogether"], true);
check("bundles: a signal that proves out gains weight", bun.weightOf("boughtTogether") > 2, String(bun.weightOf("boughtTogether")));
bun._reset();
// EXPLAIN: the owner's words become a lesson; a bundle he says was not one loses its evidence's weight
const les = await import("../core/voice/lessons.js");
const bun2 = await import("../core/scan/bundles.js"); bun2._reset();
const fakeVoice = { provider: async () => "fake", complete: async () => ({ provider: "fake", model: "trainer", text: 'Sure: {"lesson": "When wallets only share a birth minute and an exchange funder, call them copy traders, not a bundle.", "category": "bundle", "wrongSignals": ["bornTogether", "made-up"]}' }) };
const notes = [];
const copT = { scanner: { get: () => ({ token: { symbol: "LAYERS" } }) }, jarvis: { voice: fakeVoice, note: t => notes.push(t) }, world: { played: () => {} } };
const before = bun2.bundleMemory().weights.bornTogether.n;
const tr1 = await les.explainFeedback(copT, { mint: "M", kind: "alert", tag: "episode:dump", good: false, text: "Bundle #5 started selling", card: { head: "Bundle #5 (9 wallets) started selling", signals: ["bornTogether", "evenSizes"] }, note: "eram copy traders de uma wallet boa, nao bundle" });
check("explain: the trainer's lesson is kept", tr1.ok && /copy traders/.test(tr1.lesson) && tr1.category === "bundle", JSON.stringify(tr1));
check("explain: only real evidence names are taken from the trainer", JSON.stringify(tr1.wrongSignals) === JSON.stringify(["bornTogether"]));
check("explain: the wrong evidence loses a case", bun2.bundleMemory().weights.bornTogether.n === before + 1 && bun2.bundleMemory().weights.bornTogether.together === 0);
check("explain: the lesson reaches the notebook and the prompts", notes.length === 1 && /copy traders/.test(les.lessonsText(3)));
const tr2 = await les.explainFeedback({ ...copT, jarvis: { voice: { provider: async () => null }, note: () => {} } }, { kind: "call", good: true, note: "dev fez isso antes e deu 10x" });
check("explain: with no model the owner's words are kept", tr2.ok && /dev fez isso/.test(tr2.lesson));
check("explain: an empty note is refused", (await les.explainFeedback(copT, { kind: "call", good: true, note: "  " })).ok === false);
bun2._reset();
// TRACK FRIENDS: the band, one call per token, the doubled position, the cap, the noise, the sale
const { FriendsTracker } = await import("../core/trades/friends.js");
const calls = [];
const ft = new FriendsTracker({ copilot: { emit: (t, d) => { if (t === "say") calls.push(d); }, scanner: { submit: () => null, get: () => null } }, log: () => {} });
ft.connect = () => {};   // no socket in a test
const FW = "Frnd2222222222222222222222222222222222222222";
check("friends: a bad address is refused", !ft.saveFriend({ name: "Lucas", address: "nope" }).ok);
check("friends: a friend is added", ft.saveFriend({ name: "Lucas", address: FW, mcapMin: 10000, mcapMax: 1000000 }).ok && ft.list.length === 1);
check("friends: the same wallet twice is refused", !ft.saveFriend({ name: "Again", address: FW }).ok);
check("friends: a floor over the ceiling is refused", !ft.saveFriend({ name: "X", address: "Frnd3333333333333333333333333333333333333333", mcapMin: 5e6, mcapMax: 1e6 }).ok);
const fr = ft.list[0]; let mcap = 50000;
ft.market = async mint => ({ mcapUsd: mcap, symbol: mint.slice(0, 3).toUpperCase() });
const buy = (sol, qty = 1000) => ({ side: "buy", sol: -sol, qty });
await ft.onBuy(fr, "AAAmint", buy(1));
check("friends: a buy in the band is a call", calls.length === 1 && calls[0].kind === "call" && /Lucas bought \$AAA/.test(calls[0].card.head) && calls[0].card.wallets[0].address === FW, JSON.stringify(calls[0]?.card));
await ft.onBuy(fr, "AAAmint", buy(0.8));
check("friends: more buys of the same token stay quiet", calls.length === 1);
ft.st(FW).byMint.get("AAAmint").saidAt -= 11 * 60000; ft.st(FW).saidAt = [];
await ft.onBuy(fr, "AAAmint", buy(1.5));
check("friends: a doubled position speaks again", calls.length === 2 && /doubled down/.test(calls[1].card.head), calls[1]?.card?.head);
mcap = 2e6; await ft.onBuy(fr, "BIGmint", buy(1));
check("friends: a buy outside the band is quiet", calls.length === 2);
mcap = 50000; ft.st(FW).saidAt = [];
for (const m of ["C1mint", "C2mint", "C3mint", "C4mint"]) await ft.onBuy(fr, m, buy(1));
check("friends: three calls per ten minutes at most", calls.length === 5 && ft.st(FW).skipped === 1, `${calls.length} ${ft.st(FW).skipped}`);
ft.st(FW).saidAt = [];
await ft.onBuy(fr, "C5mint", buy(1));
check("friends: the next call says what was held back", /\+1 more buy/.test(calls[5]?.card?.line || ""), calls[5]?.card?.line);
await ft.onBuy(fr, "DUSTmint", buy(0.05));
check("friends: a buy far under his usual size is noise", calls.length === 6);
await ft.onSell(fr, "AAAmint", { side: "sell", sol: 2, qty: -1400 });
await ft.onSell(fr, "AAAmint", { side: "sell", sol: 1, qty: -100 });
check("friends: a sale of a called token is calls once", calls.length === 7 && calls[6].kind === "warn" && /sold \$AAA/.test(calls[6].card.head));
check("friends: a friend is removed", ft.removeFriend(fr.id).ok && ft.list.length === 0);
{   // a friend's move outranks trade mode: it speaks about any token, the rest stays on the open one
  const { Copilot } = await import("../core/index.js");
  const cp = new Copilot(), heard = [];
  cp.settings = { get: k => k === "tradeMode" }; cp.focus = { mint: "OPENmint" };
  cp.listeners.push((type, d) => { if (type === "say") heard.push(d.tag || d.kind); });
  cp.emit("say", { kind: "call", tag: "friend:buy", text: "Lucas bought $AAA", mint: "OTHERmint" });
  cp.emit("say", { kind: "warn", tag: "friend:sell", text: "Lucas sold $AAA", mint: "OTHERmint" });
  cp.emit("say", { kind: "warn", text: "a warning on another token", mint: "OTHERmint" });
  check("friends: trade mode lets a friend's buy and sell through, not the rest", JSON.stringify(heard) === '["friend:buy","friend:sell"]', JSON.stringify(heard));
}
// the rug: the bite of the pool from the event itself, RUG NOW, RUG SETUP, the ruggers, the bots
const tapeMod = await import("../core/tape.js");
const dec58 = b58decode;
const rugs = await import("../core/scan/ruggers.js"); rugs._reset();
const norms = await import("../core/scan/feenorms.js"); norms._reset();
{
  const MINT = "So11111111111111111111111111111111111111112", USER = "11111111111111111111111111111111";
  const buf = Buffer.alloc(382); Buffer.from(tapeMod._test.EVT.TradeEvent, "hex").copy(buf, 0);
  if (dec58) { Buffer.from(dec58(MINT)).copy(buf, 8); Buffer.from(dec58(USER)).copy(buf, 57); }
  buf.writeBigUInt64LE(6_000_000_000n, 40); buf.writeBigUInt64LE(1_000_000n, 48); buf[56] = 0;   // a sell of 6 SOL
  buf.writeBigUInt64LE(34_000_000_000n, 97); buf.writeBigUInt64LE(4_000_000_000n, 113);           // 4 SOL left in the curve after it
  const tr = dec58 ? await tapeMod._test.tradesInLogs(MINT, ["Program data: " + buf.toString("base64")]) : [];
  check("rug: a pump sell's bite of the curve comes from the event", !dec58 || (tr.length === 1 && Math.abs(tr[0].bite - 0.6) < 1e-9 && Math.abs(tr[0].poolSol - 10) < 1e-9), JSON.stringify(tr));
}
const emitted = [], labels = [];
const fakeCop2 = { emit: (t, d) => emitted.push([t, d]), book: { who: () => null, label: (w, o) => labels.push([w, o.tags]) }, pulse: { components: { solPrice: 200 } } };
const tp = new tapeMod.Tape(fakeCop2, () => {});
const DEV = "Dev11111111111111111111111111111111111111111", DUMP = "Dmp11111111111111111111111111111111111111111", SIDE1 = "Sd111111111111111111111111111111111111111111", SIDE2 = "Sd211111111111111111111111111111111111111111";
const mkCur = (over = {}) => ({ mint: "WINK1111111111111111111111111111111111111111", record: { token: { symbol: "WINK", creator: DEV }, market: { liquidityUsd: 20000, mcapUsd: 8000 } }, panic: { level: 0, at: 0, score: 0 }, fedBy: new Map(), feeders: new Map(), holding: new Map(), lastSayAt: 0, ...over });
let cur = mkCur();
check("rug: a thin curve's sell is not a rug", tp.rugNow(cur, { kind: "sell", signer: DUMP, sol: 0.05, bite: 0.5, poolSol: 0.1 }) === false);
check("rug: a normal sell is not a rug", tp.rugNow(cur, { kind: "sell", signer: DUMP, sol: 0.5, bite: 0.05, poolSol: 12 }) === false);
cur.fedBy.set(DUMP, 6); cur.feeders.set(DUMP, new Set([SIDE1, SIDE2]));
check("rug: a sell eating 62% of the pool is RUG NOW", tp.rugNow(cur, { kind: "sell", signer: DUMP, sol: 20, bite: 0.62, poolSol: 32 }) === true);
const rugSay = emitted.find(([t, d]) => t === "say" && d.tag === "rug:now")?.[1];
check("rug: the card says who and how much, kind rug", rugSay?.kind === "rug" && /dumped 6\d% of the pool/.test(rugSay.card.head) && /sides fed/.test(rugSay.card.head) && rugSay.urgent, JSON.stringify(rugSay?.card));
check("rug: the rug is not said twice in two minutes", tp.rugNow(cur, { kind: "sell", signer: DUMP, sol: 5, bite: 0.5, poolSol: 10 }) === false);
check("rug: the dev, the dumper and the feeders are tagged rugger", [DEV, DUMP, SIDE1, SIDE2].every(w => labels.some(([a, t]) => a === w && t.includes("rugger"))), JSON.stringify(labels.map(l => l[0].slice(0, 4))));
check("rug: the rug is registered by its dev", rugs.rugsBy(DEV).length === 1 && rugs.rugsBy(SIDE2).length === 1);
// RUG SETUP: two wallets feed one before the dump
cur = mkCur(); cur.holding.set("Main1111111111111111111111111111111111111111", 3.2); cur.fedBy.set("Main1111111111111111111111111111111111111111", 3.2); cur.feeders.set("Main1111111111111111111111111111111111111111", new Set([SIDE1, SIDE2]));
check("rug: two wallets feeding one is RUG SETUP", tp.rugSetup(cur, { kind: "move", signer: SIDE2, to: "Main1111111111111111111111111111111111111111", pct: 1.6 }) === true && emitted.some(([t, d]) => d?.tag === "rug:setup"));
// the dev's next token: KNOWN RUGGER at the open
cur = mkCur({ mint: "NEXT1111111111111111111111111111111111111111" }); cur.record.token.symbol = "NEXT";
tp.ruggerCheck(cur);
check("rug: the rugger dev's next token is flagged", emitted.some(([t, d]) => d?.tag === "rug:known" && /KNOWN RUGGER/.test(d.card.head)));
// BOT TOKEN: a no-fee bundled launch
cur = mkCur({ mint: "BOT11111111111111111111111111111111111111111" }); cur.record.chain = { reachedCreation: true, bundlePct: 55, fees: { payingPct: 6 } };
tp.botCheck(cur);
check("rug: a no-fee bundled launch is BOT TOKEN", emitted.some(([t, d]) => d?.tag === "bot:launch" && /no-fee/.test(d.text)));
cur = mkCur({ mint: "OK111111111111111111111111111111111111111111" }); cur.record.chain = { reachedCreation: true, bundlePct: 10, fees: { payingPct: 70 } };
const before2 = emitted.length; tp.botCheck(cur);
check("rug: a launch of paying traders is not a bot token", emitted.length === before2);
rugs._reset(); norms._reset();
// the feeling: the playbook's call in plain words, the entry band in short numbers, Jev on top
const feel = await import("../core/voice/feeling.js");
{
  const rec = { token: { mint: "FEEL", symbol: "PENG" }, market: { mcapUsd: 21500 }, entry: { call: "SMALL APE", chartPhase: "pullback", mcZone: { lo: 19800, hi: 26875, what: "entry zone" }, whyLine: "dip in an uptrend, buyers holding" } };
  const cop = j => ({ hibernating: false, focus: { mint: "FEEL" }, screen: {}, scanner: { get: m => (m === "FEEL" ? rec : null), card: () => ({ mint: "FEEL", evidence: {} }), submit: () => {} }, jarvis: { jev: { judge: async () => j } } });
  const r1 = await feel.tokenFeeling(cop(null));
  check("feeling: the call in plain words", r1.ok && /\$PENG: enter small \(pullback\)/.test(r1.card.head), JSON.stringify(r1.card));
  check("feeling: the entry band in short numbers", r1.card.stats[0].k === "entry" && r1.card.stats[0].v === "20k–27k" && r1.card.stats[1].v === "22k", JSON.stringify(r1.card.stats));
  const r2 = await feel.tokenFeeling(cop({ vibe: "hype", risk: 0.2, apeable: 0.8 }));
  check("feeling: Jev's risk and vibe ride along", r2.card.stats.some(x => x.k === "risk" && x.v === "low") && r2.card.stats.some(x => x.k === "vibe" && x.v === "hype"), JSON.stringify(r2.card.stats));
  const withBrain = (t) => ({ ...cop(null), world: { senses: () => ({}) }, brain: { kind: "trader", decide: async () => ({ trader: t }) } });
  const r3 = await feel.tokenFeeling(withBrain({ action: 2, rank: 0.94, moonX: 2.4, expectedPct: 3.1, kelly: 0.01, rug: 0.03, rugX: 0.8 }));
  check("feeling: the brain's top tenth rides along as a lotto bag, green", r3.card.stats.some(x => x.k === "brain" && x.v === "top 6% · 2x ×2.4 · lotto bag" && x.tone === "g"), JSON.stringify(r3.card.stats));
  const r4 = await feel.tokenFeeling(withBrain({ action: 0, rank: 0.12, moonX: 0.4, expectedPct: -18, kelly: 0, rug: 0.2, rugX: 2 }));
  check("feeling: no edge from the brain says so, red", r4.card.stats.some(x => x.k === "brain" && x.v === "top 88% · 2x ×0.4 · no edge" && x.tone === "r"), JSON.stringify(r4.card.stats));
  const noPage = await feel.tokenFeeling({ hibernating: false, focus: {}, screen: {}, scanner: { get: () => null } });
  check("feeling: no page open says so", !noPage.ok && /Open a token page/.test(noPage.error));
  const vol = feel.volumeFeeling({ hibernating: false, pulse: { at: 1, snapshot: () => ({ regime: "hot", score: 72, label: "Hot" }), why: () => ({ lines: ["$3.2M in 5m is 1.8× the 24h pace ($1.8M/5m)", "rising: 1.3× the last hour"] }) } });
  check("feeling: the volume in one line with its reason", vol.ok && /Solana memes are hot/.test(vol.text) && /1\.8× the 24h pace/.test(vol.text) && !vol.text.includes("\n"), vol.text);
}
// the tape's SOL: a sell paid to another wallet is sized by the tokens' worth, never "0.00 SOL"
{
  const { Tape } = await import("../core/tape.js");
  const t = Object.create(Tape.prototype); t.copilot = { pulse: { components: { solPrice: 150 } } };
  const cur = { record: { market: { priceUsd: 0.00003, priceNative: 0.0000002 } } };
  const away = { kind: "sell", tokens: 6085498, sol: 0.0019 }; t.worth(cur, away);
  check("tape: a sell paid elsewhere is sized by its tokens' worth", away.elsewhere === true && Math.abs(away.sol - 1.217) < 0.01 && away.paidOut === 0.0019, JSON.stringify(away));
  const plainSell = { kind: "sell", tokens: 2634733, sol: 0.39 }; t.worth(cur, plainSell);
  check("tape: a sell paid to its signer keeps its SOL", !plainSell.elsewhere && plainSell.sol === 0.39);
  const buy = { kind: "buy", tokens: 1e6, sol: 0.001 }; t.worth(cur, buy);
  check("tape: a buy is never re-priced", !buy.elsewhere && buy.sol === 0.001);
}
// trade XP: the owner's trades are the main source, by PnL; a loss costs a little and never a level
{
  const { tradeXp, Evolution } = await import("../core/life/evolution.js");
  const scalp = tradeXp(10), x2 = tradeXp(100), x5 = tradeXp(400), loss = tradeXp(-25), rug = tradeXp(-100);
  check("xp: a 2x pays far more than a 10% scalp", x2 > scalp * 3, `${scalp} ${x2}`);
  check("xp: a 5x pays more than a 2x, capped under 90", x5 > x2 && tradeXp(1e6) <= 90, `${x5} ${tradeXp(1e6)}`);
  check("xp: a trade outweighs a vote", scalp > 10, scalp);
  check("xp: a loss costs, at most 7, less than a 10% win pays", loss < 0 && rug === -7 && -rug < scalp, `${loss} ${rug}`);
  check("xp: noise under 1% earns nothing", tradeXp(0.5) === 0 && tradeXp(-0.5) === 0 && tradeXp(null) === 0);
  check("xp: two half sells earn what one sell does", Math.abs(tradeXp(100, 0.5) * 2 - x2) <= 0.1, `${tradeXp(100, 0.5)} ${x2}`);
  const evo = new Evolution(); evo.xp = 95; evo.save = () => {};
  const level = evo.level, stage = evo.stage.key;
  for (let i = 0; i < 20; i++) evo.gain("tradeLoss", -7);
  check("xp: losses never drop a level or a stage", evo.level === level && evo.stage.key === stage && evo.xp === 90, `${evo.xp} L${evo.level}`);
  evo.gain("trade", 20);
  check("xp: a win after the floor climbs again", evo.xp === 110, evo.xp);
}
// the archetype: the story judged by its own kind's rules (meme / news / tech / culture), and a memory of how each paid
{
  const arch = await import("../core/scan/archetype.js");
  const now = Date.parse("2026-10-10T12:00:00Z");
  const tk = t => ({ token: t, narrative: scoreNarrative(t) });
  const meme = { ...tk({ mint: "AM1", name: "Hippo Pop", symbol: "HIPPO", description: "the baby hippo everyone on TikTok loves, a tribute to the viral clip", socials: { twitter: "https://x.com/hippopop" } }), meta: { heat: 0.6, history: 0.7 }, waveInfo: { count: 4, role: "runner", runner: { credible: true } }, research: { brief: { archetype: "meme", what: "the viral baby hippo from the zoo clip", who: "unknown", backing: "none", events: ["went viral on TikTok with 12M views"], buzz: 85, buzzWhere: "CT, TikTok", narrativeStrength: 80, firstMover: true, confidence: 80 }, x: { followers: 25000 } } };
  const a1 = arch.archetypeOf(meme, { now });
  check("archetype: a loud runner meme is a meme of high quality", a1.type === "meme" && a1.quality >= 0.65 && a1.confidence >= 0.5 && a1.why.length > 0 && a1.why.length <= 4, JSON.stringify(a1));
  const tech = { ...tk({ mint: "AT1", name: "Nexus Agent", symbol: "NEXA", description: "AI agent protocol with staking and a trading terminal", socials: { website: "https://nexus.app" } }), research: { brief: { archetype: "tech", what: "an AI agent trading terminal", who: "unknown", backing: "none", events: [], buzz: 30, team: "anon", productLive: false, confidence: 60 }, siteAudit: { verdict: "larp", codeSeen: true, utility: true, web3: false, backend: false, docs: false, github: null, builder: true, caOnSite: false, otherCa: null, placeholders: 0, red: ["promises an app / utility, no wallet or backend code behind it"], evidence: [] } } };
  const a2 = arch.archetypeOf(tech, { now });
  check("archetype: a tech token with a larp site and no GitHub is low quality tech", a2.type === "tech" && a2.quality <= 0.3 && a2.flags.includes("larp site") && a2.why.some(w => /larp|no GitHub/.test(w)), JSON.stringify(a2));
  const news = days => ({ ...tk({ mint: "AN1", name: "Tower Catch", symbol: "CATCH", description: "Starship booster caught by the tower again" }), research: { brief: { archetype: "news", what: "the Starship booster catch", events: ["SpaceX caught the Starship booster with the tower"], eventDate: new Date(now - days * 86400000).toISOString().slice(0, 10), sources: "credible", buzz: 60, buzzWhere: "news, CT", firstMover: true, confidence: 70 }, web: [{ url: "https://www.reuters.com/a", title: "SpaceX catches booster", aggregator: false }, { url: "https://apnews.com/b", title: "Booster caught", aggregator: false }] } });
  const fresh = arch.archetypeOf(news(1), { now }), stale = arch.archetypeOf(news(20), { now });
  check("archetype: fresh news from credible sources beats the same event 20 days old", fresh.type === "news" && stale.type === "news" && fresh.quality >= stale.quality + 0.2 && stale.flags.includes("stale news") && fresh.parts.sources >= 0.8, `${fresh.quality} ${stale.quality}`);
  const none = arch.archetypeOf(tk({ mint: "AU1", name: "zxq", symbol: "ZXQ" }), { now });
  check("archetype: nothing known is unknown, with zero confidence", none.type === "unknown" && none.confidence === 0 && none.missing.length > 0, JSON.stringify(none));
  const celeb = { ...tk({ mint: "AC1", name: "Kanye Coin", symbol: "YE", description: "kanye" }), research: { brief: { archetype: "culture", what: "a Kanye token", backing: "unknown", buzz: 50, confidence: 50 } }, osint: { twitter: { has: true, exists: true, followers: 300, verified: false, ageDays: 2 } } };
  const a5 = arch.archetypeOf(celeb, { now });
  check("archetype: a celebrity name with no official account flags impersonation", a5.type === "culture" && a5.flags.includes("impersonation risk") && a5.quality <= 0.3, JSON.stringify(a5));
  for (const pnlPct of [120, 80, 60, -40]) arch.learnArchetype(meme, { pnlPct, rugged: false });
  arch._reset();   // the next read comes from the file
  const pb = arch.archetypeOf(meme, { now }).paidBefore;
  check("archetype: a grade persists and paidBefore reports it per type and bucket", pb.n === 4 && pb.meanPnl === 55 && pb.bigShare === 0.75 && !pb.speaks && arch.archetypeSummary().graded === 4, JSON.stringify(pb));
}
// WALLET DISCOVERY: a good wallet is more than a high PnL; washed-up wallets and wash traders are called out
{
  const { WalletBook } = await import("../core/scan/walletbook.js");
  const disc = await import("../core/scan/discovery.js");
  const addr = i => b58encode(Uint8Array.from({ length: 32 }, (_, k) => (i * 31 + k * 7 + 1) % 256));
  const sum = a => a.reduce((s, v) => s + v, 0);
  // a position as the ledger keeps it: b SOL in, s SOL out, ex its excess 15 min after the entry
  const P = ({ at = 0, b = 1, s = 1, share = 1, hold = 600000, ex = null, flags = {} }) => ({ symbol: "TOK", at, firstBuyAt: at, buys: 1, sells: share > 0 ? 1 : 0, buySol: b, sellSol: s, bought: 1000, sold: 1000 * share, soldShare: share, holdMs: hold, flags, grade: ex == null ? null : { ret15: ex, excess: ex } });
  const W = (ps, extra = {}) => ({ name: null, seen: ps.length * 2, buys: ps.length, sells: ps.length, buySol: sum(ps.map(p => p.buySol)), sellSol: sum(ps.map(p => p.sellSol)), early: 0, scalps: 0, wins: 0, losses: 0, big: 0, tips: 0, lowFee: 0, readTx: 0, holds: [], maxPct: 0, tokens: Object.fromEntries(ps.map((p, i) => [`M${i}`, p])), first: 0, last: 1, ...extra });
  const room = [...Array(12)].map((_, i) => W([...Array(5)].map((__, k) => P({ at: k, b: 1, s: 0.8 + ((i + k) % 5) * 0.08, ex: ((i * 3 + k) % 7 - 3) / 60 }))));
  const printer = W([...Array(6)].map((_, k) => P({ at: k, b: 1, s: 1.7 + k * 0.05, ex: 0.25 + k * 0.02 })));
  const washedUp = W([...Array(10)].map((_, k) => P({ at: k, b: 1, s: k < 5 ? 1.9 : 0.5, ex: k < 5 ? 0.4 : -0.3 })));
  const churner = W([...Array(5)].map((_, k) => P({ at: k, b: 1, s: 1.01, hold: 20000, flags: { quickRT: true } })));
  const devSelf = W([P({ b: 2, s: 6, flags: { dev: true } })]);
  const lucky = W([P({ at: 0, b: 1, s: 9, ex: 0.5 }), ...[...Array(4)].map((_, k) => P({ at: k + 1, b: 1, s: 1.05, ex: 0.3 }))]);
  const all = { printer, washedUp, churner, devSelf, lucky, ...Object.fromEntries(room.map((w, i) => [`room${i}`, w])) };
  const ms = Object.fromEntries(Object.entries(all).map(([k, j]) => [k, disc.metricsOf(j)]));
  const cohort = disc.cohortOf(Object.values(ms));
  const cls = k => disc.classify(ms[k], cohort, {});
  check("discovery: a clean printer is good", cls("printer").class === "good" && /in profit/.test(cls("printer").why), JSON.stringify(cls("printer")));
  check("discovery: a once-great wallet that bleeds now is washed", cls("washedUp").class === "washed" && /bleeds lately/.test(cls("washedUp").why), JSON.stringify(cls("washedUp")));
  check("discovery: quick round trips at ~0 PnL are a wash trader", cls("churner").class === "washtrader", JSON.stringify(cls("churner")));
  check("discovery: a dev buying its own launch is an insider", cls("devSelf").class === "insider", JSON.stringify(cls("devSelf")));
  check("discovery: profit from one lucky token is not good", cls("lucky").class !== "good", JSON.stringify(cls("lucky")));
  check("discovery: good means a high PnL AND a high win rate, both shown", ms.printer.winRate === 1 && ms.printer.pnlSol > 4 && /closed positions, 6 in profit \(100%\)/.test(cls("printer").why), cls("printer").why);
  const oneHit = W([P({ at: 0, b: 1, s: 12 }), ...[...Array(4)].map((_, k) => P({ at: k + 1, b: 1, s: 0.5 }))]), ohm = disc.metricsOf(oneHit);
  check("discovery: a high PnL from one lucky hit with a low win rate is not good", ohm.pnlSol > 8 && ohm.winRate === 0.2 && disc.classify(ohm, cohort, {}).class !== "good", JSON.stringify(disc.classify(ohm, cohort, {})));
  // the printer again, but 90% of every bag it sold was SENT to it by another wallet
  const SIDEW = addr(77);
  const fedW = W([...Array(6)].map((_, k) => ({ ...P({ at: k, b: 0.1, s: 1.7 + k * 0.05 }), bought: 100, received: 900, sold: 1000, fedCost: 0.9, fedFrom: { [SIDEW]: 900 } })));
  const fm = disc.metricsOf(fedW), fv = disc.classify(fm, cohort, { nameOf: () => null });
  check("discovery: a printer fed by transfers is a wash trader, with the fed why", fv.class === "washtrader" && fv.reason === "fed" && new RegExp(`PnL fed by transfers: 90% of what it sold was sent to it by ${SIDEW.slice(0, 4)}…`).test(fv.why), JSON.stringify(fv));
  check("discovery: received tokens carry their cost, so the PnL is not inflated", Math.abs(fm.pnlSol - ms.printer.pnlSol) < 1e-9 && fm.naivePnl > fm.pnlSol + 5, `${fm.pnlSol} vs ${ms.printer.pnlSol}, naive ${fm.naivePnl}`);
  check("discovery: a deep history of selling what was sent to it is fed", /came in by transfer/.test(disc.judgeHistory([...Array(3)].flatMap((_, k) => [{ mint: `T${k}`, kind: "token-in", qty: 90, at: k * 1e6 }, { mint: `T${k}`, side: "buy", qty: 10, sol: 0.1, at: k * 1e6 + 1 }, { mint: `T${k}`, side: "sell", qty: 100, sol: 2, at: k * 1e6 + 900000 }])).why || ""));
  // the learning: the share of named wallets still printing moves the good cuts, within bounds
  check("learning: under half still printing makes the good cuts stricter", disc.calibrate({ step: 0 }, { judged: 10, hits: 3 }).step === 1 && disc.cutsOf(1).pnl > disc.cutsOf(0).pnl && disc.cutsOf(1).win > disc.cutsOf(0).win);
  const l1 = disc.calibrate({ step: 1, lastJudged: 10 }, { judged: 12, hits: 2 });
  check("learning: no move without five new judgments", l1.step === 1 && l1.precision === 0.167, JSON.stringify(l1));
  check("learning: over three quarters still printing relaxes a step", disc.calibrate(l1, { judged: 15, hits: 14 }).step === 0);
  check("learning: too few named wallets move nothing", disc.calibrate({}, { judged: 6, hits: 0 }).step === 0);
  check("learning: the cuts stay inside their bounds", disc.cutsOf(99).pnl <= 0.95 && disc.cutsOf(-99).win >= 0.6);
  check("learning: a stricter cut stops a wallet a looser one names", disc.classify(ms.printer, cohort, {}, { pnl: 1.01, win: 1.01 }).class == null);
  check("discovery: the average room is nothing", Object.keys(all).filter(k => k.startsWith("room")).every(k => cls(k).class == null), JSON.stringify(Object.keys(all).filter(k => k.startsWith("room")).map(k => cls(k).class)));
  check("discovery: a deep history of flat minute flips is wash", disc.judgeHistory([...Array(4)].flatMap((_, k) => [{ mint: `H${k}`, side: "buy", qty: 10, sol: 1, at: k * 1e5 }, { mint: `H${k}`, side: "sell", qty: 10, sol: 1.005, at: k * 1e5 + 20000 }])).ok === false);
  check("discovery: a deep history of real trades is fine", disc.judgeHistory([...Array(4)].flatMap((_, k) => [{ mint: `H${k}`, side: "buy", qty: 10, sol: 1, at: k * 1e6 }, { mint: `H${k}`, side: "sell", qty: 10, sol: 1.6, at: k * 1e6 + 900000 }])).ok === true);

  // the book: an old flattened export loads, the fee-bug bot labels go, fast events are not fees
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-book-"));
  const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(addr);
  fs.writeFileSync(path.join(home, "wallet-judgment.json"), JSON.stringify({ about: "old export", wallets: { [A]: { name: null, preset: null, seen: 5, buys: 3, sells: 2, buySol: 1.2, sellSol: 2, early: 0, scalps: 1, wins: 0, losses: 0, big: 0, tokens: 3, first: "2026-10-08T13:39:28.123Z", last: "2026-10-09T13:39:28.123Z", verdict: ["nothing special yet"], lastTokens: [] } }, relations: {}, discovered: {} }));
  fs.writeFileSync(path.join(home, "wallets.json"), JSON.stringify({ labels: { [B]: { name: null, tags: ["bot"], note: "bot by behaviour: 100% base-fee only, 3 scalps", source: "jimo" }, [C]: { name: null, tags: ["bot"], note: "bot by behaviour: 97% base-fee only, 0 scalps", source: "mochi" }, [D]: { name: null, tags: ["rugger"], note: "rugged $X", source: "jimo" }, [E]: { name: "Friend", tags: ["bot"], note: "bot by behaviour: mine", source: "owner" } }, gmgn: {}, rep: {} }));
  const book = new WalletBook({ home, historyOf: null, log: () => {} });
  let threw = null; try { book.observe(A, { mint: "MintA", symbol: "OLD", kind: "buy", sol: 0.5, tokens: 100 }); } catch (e) { threw = e.message; }
  check("book: the old flattened export loads and observes without throwing", !threw && typeof book.judgment[A].tokens === "object" && book.judgment[A].tokens.MintA.buys === 1 && book.judgment[A].buys === 4, threw || JSON.stringify(book.judgment[A]));
  check("book: the fee-bug bot labels are dropped, the rest stays", !book.labels[B] && !book.labels[C] && book.labels[D] && book.labels[E], JSON.stringify(Object.keys(book.labels).map(a => a.slice(0, 4))));
  for (let i = 0; i < 30; i++) book.observe(B, { mint: `F${i % 3}`, kind: i % 2 ? "sell" : "buy", sol: 0.4, tokens: 10, tip: null, fee: null });
  const fastM = disc.metricsOf(book.judgment[B]);
  check("book: fast-decoded events count no fees, so they never make a bot", book.judgment[B].readTx === 0 && book.judgment[B].lowFee === 0 && disc.classify(fastM, cohort, {}).class !== "bot", JSON.stringify({ readTx: book.judgment[B].readTx, lowFee: book.judgment[B].lowFee }));
  book.observe(B, { mint: "F0", kind: "buy", sol: 0.4, tokens: 10, tip: false, fee: 5000 });
  check("book: a transaction read whole counts its fee", book.judgment[B].readTx === 1 && book.judgment[B].lowFee === 1);
  const sells = book.judgment[B].sells;
  book.observe(B, { mint: "F1", kind: "sell", sol: 0, tokens: 5 });
  check("book: a sell that moved no SOL is ignored", book.judgment[B].sells === sells);
  book.observe(B, { mint: "F1", kind: "sell", sol: 0.3, tokens: 5, elsewhere: true });
  check("book: a sell whose SOL went elsewhere counts", book.judgment[B].sells === sells + 1 && book.judgment[B].tokens.F1.flags.elsewhere === true);
  book.observe(C, { mint: "AGE", kind: "buy", sol: 1, tokens: 50, ageMin: 12.34, mcap: 45678.9, dev: true });
  const ct = book.judgment[C].tokens.AGE;
  check("book: a position keeps its entry age, market cap and flags", ct.entryAgeMin === 12.3 && ct.entryMcap === 45679 && ct.flags.dev === true, JSON.stringify(ct));
  book.observe(C, { mint: "AGE", kind: "sell", sol: 1.005, tokens: 50, at: ct.firstBuyAt + 30000 });
  check("book: a flat round trip under a minute is flagged", book.judgment[C].tokens.AGE.flags.quickRT === true && book.judgment[C].tokens.AGE.soldShare === 1, JSON.stringify(book.judgment[C].tokens.AGE));
  // a bag sent by another wallet joins the position at its worth on arrival; the sender's leaves
  const FD = addr(30), SD = addr(31);
  book.observe(FD, { mint: "FEDM", kind: "buy", sol: 0.1, tokens: 100 });
  book.observe(FD, { mint: "FEDM", kind: "receive", tokens: 900, from: SD, priceNative: 0.001 });
  book.observe(SD, { mint: "FEDM", kind: "send", tokens: 900, to: FD });
  book.observe(FD, { mint: "FEDM", kind: "sell", sol: 1.2, tokens: 1000 });
  const fp = book.judgment[FD].tokens.FEDM, fmoney = disc.positionMoney(fp);
  check("book: received tokens are costed at their worth on arrival", fp.received === 900 && Math.abs(fp.fedCost - 0.9) < 1e-9 && fp.soldShare === 1 && Math.abs(fmoney.pnl - 0.2) < 1e-9 && Math.abs(fmoney.naive - 1.1) < 1e-9 && fp.fedFrom[SD] === 900, JSON.stringify(fp));
  check("book: the sender's tokens leave its position", book.judgment[SD].tokens.FEDM.sent === 900);
  // the 15-min grade: queued by the book, one price per token, stored as excess over the room
  const T0 = Date.now(), buyers = [6, 7, 8, 9, 10].map(addr);
  buyers.forEach((w, i) => { book.observe(w, { mint: "GRD", kind: "buy", sol: 1, tokens: 10, at: T0 }); book.queueGrade(w, { mint: "GRD", at: T0, priceUsd: i === 4 ? 0.5 : 1 }); });
  check("book: one grade per position", book.queueGrade(buyers[0], { mint: "GRD", at: T0, priceUsd: 1 }) === false && book.queue.length === 5);
  let reads = 0; book.priceOf = async () => { reads++; return { listed: true, priceUsd: 1.1 }; };
  check("book: nothing is graded before 15 minutes", (await book.runGrades(T0 + 60000)) === 0 && reads === 0);
  const graded = await book.runGrades(T0 + 16 * 60000);
  const g = w => book.judgment[w].tokens.GRD.grade;
  check("book: the due entries of a token are graded with one price read", graded === 5 && reads === 1 && book.queue.length === 0, `${graded} ${reads}`);
  check("book: the grade is the excess over the other buyers", Math.abs(g(buyers[0]).ret15 - 0.1) < 1e-6 && Math.abs(g(buyers[0]).excess) < 1e-6 && Math.abs(g(buyers[4]).excess - 1.1) < 1e-6, JSON.stringify([g(buyers[0]), g(buyers[4])]));
  book.observe(buyers[0], { mint: "NEXT", kind: "buy", sol: 1, tokens: 10, at: T0 }); book.queueGrade(buyers[0], { mint: "NEXT", at: T0, priceUsd: 2 });
  book.judgmentDirty = true; book.writeJudgment(); while (book.writing) await new Promise(r => setTimeout(r, 20));
  const again = new WalletBook({ home, historyOf: null, log: () => {} });
  check("book: the grade queue and the positions survive a restart (wallet-ledger.json)", again.queue.length === 1 && again.queue[0].mint === "NEXT" && again.judgment[buyers[4]].tokens.GRD.grade.excess > 1 && !again.labels[B], JSON.stringify(again.queue));
  check("book: the human export stays flattened", typeof JSON.parse(fs.readFileSync(path.join(home, "wallet-judgment.json"), "utf8")).wallets[A].tokens === "number");
  clearInterval(again.gradeTimer); clearInterval(book.gradeTimer);
  // discovery in the book: names a printer, tags a wash trader, the people read counts it as a farmer
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-book-"));
  let on = true; const checked = [], events = [];
  const b2 = new WalletBook({ home: home2, discovery: () => on, onChange: c => events.push(c), historyOf: async a => { checked.push(a); return [...Array(4)].flatMap((_, k) => [{ mint: `H${k}`, side: "buy", qty: 10, sol: 1, at: k * 1e6 }, { mint: `H${k}`, side: "sell", qty: 10, sol: 1.6, at: k * 1e6 + 900000 }]); }, log: () => {} });
  const PR = addr(20), WT = addr(21);
  Object.entries(all).forEach(([k, j], i) => { b2.judgment[k === "printer" ? PR : k === "churner" ? WT : addr(40 + i)] = structuredClone(j); });
  check("book: a good wallet waits for its history check", b2.discover().length === 0 && b2.historyBusy?.has(PR) && !b2.labels[PR]);
  await new Promise(r => setTimeout(r, 10));
  check("book: the history is read once, and kept", checked.length === 1 && checked[0] === PR && b2.history[PR]?.ok === true, JSON.stringify(b2.history[PR]));
  const named = b2.discover();
  const pw = b2.who(PR);
  check("book: a good wallet is named found + smart", named.length === 1 && /-(printer|alpha|early)-01$/.test(pw?.name || "") && pw.tags.includes("found") && pw.source === "jimo-discovery", JSON.stringify(pw));
  check("book: a wash trader is tagged", b2.who(WT)?.tags.includes("washtrader") && b2.who(WT).grade === "washtrader", JSON.stringify(b2.who(WT)));
  const ppl = b2.people({ chain: { earlyBuyers: { [WT]: {}, [PR]: {} } } });
  check("book: the people read counts a wash trader as a farmer and carries quality", ppl.counts.farmer === 1 && ppl.counts.smart === 1 && ppl.wallets.find(w => w.address === PR)?.quality?.class === "good", JSON.stringify(ppl.counts));
  check("book: the panel lists what was discovered", b2.discoveredView().wallets.length >= 2 && b2.discoveredView().wallets[0].class === "good");
  check("feed: a naming is announced live with the feed", events.some(e => e.changed.some(c => c.address === PR && c.class === "good")) && events.at(-1).feed.good.length >= 1, JSON.stringify(events.map(e => e.changed)));
  // the card's feed: good rows with their numbers, the flagged ones under them with their why
  const FW = addr(22); b2.judgment[FW] = structuredClone(fedW); b2.discover();
  const feed = b2.feedView(), row = feed.good.find(w => w.address === PR), frow = feed.flagged.find(w => w.address === FW);
  check("feed: good rows carry what the card shows", row && ["address", "name", "class", "label", "pnlSol", "pnlPct", "winRate", "closed", "tokens", "symbols", "lastSeen", "why", "at"].every(k => k in row) && row.pnlSol > 0 && row.winRate === 1 && row.closed === 6 && row.symbols.includes("TOK"), JSON.stringify(row));
  check("feed: a fed wallet is flagged as washed (fed by transfers), with its why", frow?.label === "washed (fed by transfers)" && /fed by transfers/.test(frow.why) && feed.flagged.some(w => w.address === WT), JSON.stringify(frow));
  check("feed: the header counts the names", feed.on && feed.header.named === 1 && feed.header.cuts.pnl === 0.8, JSON.stringify(feed.header));
  const { allowed } = await import("../core/server.js");
  check("feed: the discovery command needs the owner's session", allowed("local", "discovery", true) && !allowed("local", "discovery", false) && !allowed("reporter", "discovery", false));
  on = false;
  check("book: Wallet Discovery off hides its names and tags", b2.who(PR) == null && b2.discover().length === 0 && !b2.people({ chain: { earlyBuyers: { [WT]: {} } } }).known && b2.discoveredView().on === false);
  check("feed: off, the feed is empty and says so", b2.feedView().on === false && !b2.feedView().good.length && !b2.feedView().flagged.length);
  on = true;
  check("book: back on, they are back", b2.who(PR)?.tags.includes("found"));
  // the learning: a named wallet that bleeds after its naming is demoted to washed, keeping its name
  const namedAt = b2.discovered[PR].at;
  for (let k = 0; k < 4; k++) b2.judgment[PR].tokens[`POST${k}`] = P({ at: namedAt + 1000 + k, b: 1, s: 0.4 });
  b2.discover();
  check("learning: a named wallet that bleeds after its naming is demoted to washed", b2.who(PR)?.grade === "washed" && b2.who(PR).name === pw.name && b2.quality[PR]?.reason === "post" && /since then 4 of 4 closed positions lost/.test(b2.quality[PR].why) && b2.learn.judged === 1 && b2.learn.hits === 0, JSON.stringify({ tags: b2.who(PR)?.tags, q: b2.quality[PR], learn: b2.learn }));
  // a found wallet that turns washed keeps its name
  b2.judgment[PR] = structuredClone(washedUp); b2.discover();
  check("book: a found wallet that turns washed keeps its name", b2.who(PR)?.grade === "washed" && b2.who(PR).name === pw.name && !b2.who(PR).tags.includes("found"), JSON.stringify(b2.who(PR)));
  b2.labels[PR] = { ...b2.labels[PR], source: "owner", tags: ["alpha"] }; b2.judgment[PR] = structuredClone(churner); b2.discover();
  check("book: the owner's label always wins", b2.who(PR).tags.join() === "alpha");
}
// base58 round trip
const bytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256);
const enc = b58encode(bytes);
check("b58 roundtrip", Buffer.from(b58decode(enc)).equals(Buffer.from(bytes)), enc);
check("b58 known", b58encode(Uint8Array.from([0, 0, 1])) === "112", b58encode(Uint8Array.from([0, 0, 1])));

if (update || !fs.existsSync(goldenFile)) { fs.writeFileSync(goldenFile, JSON.stringify(next, null, 1)); console.log(`golden written: ${Object.keys(next).length} snapshots`); }
else { const missing = Object.keys(next).filter(k => !(k in golden)); if (missing.length) console.log(`note: ${missing.length} new snapshot(s) not in golden yet (run with UPDATE_GOLDEN=1):`, missing.slice(0, 5).join(", ")); }
console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nall ${checks} checks passed`);
process.exit(failures ? 1 : 0);
