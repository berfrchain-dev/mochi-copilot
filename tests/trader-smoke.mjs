// The trader brain end to end, in a throwaway home: born from a graded log written in an old
// body and the current one, then decides, is graded, trades, votes, sleeps, saves and wakes the
// same. Also the pure parts: reading old bodies, judging a rug, resuming report cards.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-trader-"));
const home = process.env.JIMO_HOME;
const { SPEC, SPEC_ID, INPUTS } = await import("../core/brain/spec.js");
const { LEGACY, toCurrent, registered } = await import("../core/brain/layouts.js");
const { findPython } = await import("../core/brain/index.js");
const { TraderBrain, logLessons } = await import("../core/brain/trader.js");
const { judgeRug, Outcomes } = await import("../core/trades/outcomes.js");
const { PATHS } = await import("../core/life/state.js");

let failures = 0, checks = 0;
const check = (name, ok, detail = "") => { checks++; if (!ok) { failures++; console.log("FAIL", name, detail); } };

// ---------- bodies: an old row is read by sense name into today's body
const old = LEGACY[103];
check("layouts: the oldest body is 103 wide", old.reduce((n, [, s]) => n + s, 0) === 103);
const rowOld = new Array(103).fill(0); let at = 0;
for (const [name, size] of old) { if (name === "chain.bundle") rowOld[at + 2] = 1; if (name === "stage") rowOld[at + 2] = 1; at += size; }
const mapped = toCurrent(rowOld, null, registered());
check("layouts: an old row lands in today's body", mapped && mapped.length === INPUTS, mapped?.length);
const off = name => { let i = 0; for (const s of SPEC.senses) { if (s.name === name) return i; i += s.size; } return -1; };
check("layouts: a sense keeps its cells across bodies", mapped[off("chain.bundle") + 2] === 1 && mapped[off("stage") + 2] === 1);
check("layouts: an unknown body is refused, not guessed", toCurrent(new Array(77).fill(0)) === null);
check("layouts: today's body is registered by id", registered()[SPEC_ID]?.length === SPEC.senses.length);

// ---------- rugs: a pair DexScreener lost is not a rug while Jupiter still prices it
check("rug: unlisted everywhere with liquidity is a rug", judgeRug({ base: 1, baseLiq: 9000, now: { listed: false }, jup: null }).rugged === true);
check("rug: unlisted on DexScreener but priced by Jupiter is a move", judgeRug({ base: 1, baseLiq: 9000, now: { listed: false }, jup: { priceUsd: 1.4 } }).rugged === false);
check("rug: liquidity gone but price held is no rug", judgeRug({ base: 1, baseLiq: 9000, now: { listed: true, priceUsd: 0.9, liquidityUsd: 500 } }).rugged === false);
check("rug: liquidity gone and price gone is a rug", judgeRug({ base: 1, baseLiq: 9000, now: { listed: true, priceUsd: 0.05, liquidityUsd: 500 } }).rugged === true);

// ---------- a graded log: old-body rows and new rows, a duplicate and an old false rug
const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
const lines = [];
for (let i = 0; i < 160; i++) {
  const bad = i % 3 === 0;
  if (i < 60) {
    const obs = new Array(103).fill(0); let a = 0;
    for (const [name, size] of old) { if (name === "chain.bundle") obs[a + (bad ? 2 : 0)] = 1; if (name === "stage") obs[a + 2] = 1; a += size; }
    lines.push({ at: 1000 + i, mint: "M" + i, obs, taken: "watch", pnlPct: bad ? -60 : 30 + rnd() * 20, rugged: bad && i % 2 === 0 });
  } else {
    const obs = new Array(INPUTS).fill(0); obs[off("chain.bundle") + (bad ? 2 : 0)] = 1; obs[off("stage") + 2] = 1;
    lines.push({ at: 1000 + i, kind: "verdict", spec: SPEC_ID, mint: "M" + i, obs, taken: "skip", horizons: { h1: { pnl: bad ? -20 : 5, rugged: false }, h10: { pnl: bad ? -55 : 40, rugged: false } } });
  }
}
lines.push({ ...lines[70], at: 99999 });                                                // graded twice: counts once
lines.push({ at: 5000, mint: "FALSE", obs: lines[5].obs, pnlPct: 48, rugged: true });   // an old false rug
fs.writeFileSync(PATHS.outcomes, lines.map(l => JSON.stringify(l)).join("\n") + "\n");
const lessons = logLessons();
check("log: every row read once", lessons.length === 161, lessons.length);
check("log: an old false rug is read as the move it was", lessons.find(l => l.at === 5000)?.outcomes.h10.rugged === false);

// ---------- the brain itself
const python = findPython();
if (!python) console.log("skip: no engine pack here (npm run setup:engine)");
else {
  const brain = new TraderBrain(PATHS.traderBrain, python);
  const boot = await brain.boot();
  check("brain: born, not loaded", boot.loaded === false);
  check("brain: born knowing the log", brain.birth?.rows === 161 && brain.report().lessons === 161, JSON.stringify(brain.birth));
  check("brain: saved at birth", fs.existsSync(PATHS.traderBrain));
  const good = new Array(INPUTS).fill(0); good[off("chain.bundle")] = 1; good[off("stage") + 2] = 1;
  const bad = new Array(INPUTS).fill(0); bad[off("chain.bundle") + 2] = 1; bad[off("stage") + 2] = 1;
  const dg = await brain.decide(good), db = await brain.decide(bad);
  check("brain: answers with its numbers", dg.trader && typeof dg.trader.expectedPct === "number" && dg.policy.length === 4, JSON.stringify(dg.trader));
  check("brain: the bundled reading is expected worse than the clean one", db.trader.mu < dg.trader.mu, `${db.trader.mu} vs ${dg.trader.mu}`);
  check("brain: never sizes into the bundled reading", db.action === 0, db.action);
  const g = await brain.grade({ obs: good, outcomes: { h1: { pnl: 4, rugged: false }, h10: { pnl: 35, rugged: false }, h30: { pnl: 60, rugged: false } }, salience: 1.5 });
  check("brain: a graded path writes each horizon and the plan", g.written === 4, JSON.stringify(g));
  const tr = await brain.trade({ obs: good, pnl: 42 });
  check("brain: the owner's exit is written", tr.written === 1, JSON.stringify(tr));
  const v = await brain.vote({ obs: bad, good: false, action: 3 });
  check("brain: a vote is taken as an opinion", v.taught === true, JSON.stringify(v));
  const night = await brain.sleep();
  check("brain: a night rehearses on a copy behind a gate", typeof night.adopted === "boolean", JSON.stringify(night));
  const before = await brain.decide(good);
  await brain.close();
  const again = new TraderBrain(PATHS.traderBrain, python);
  const wake = await again.boot();
  check("brain: wakes from its save", wake.loaded === true && again.report().lessons === 162, JSON.stringify(again.report().lessons));
  const after = await again.decide(good);
  check("brain: wakes thinking the same", after.trader.mu === before.trader.mu, `${after.trader.mu} vs ${before.trader.mu}`);
  await again.close();

  // ---------- report cards survive a restart: a late horizon is unknown, what was measured still teaches
  const cards = path.join(home, "pending-grades.json");
  fs.writeFileSync(cards, JSON.stringify([{ id: "v:X", kind: "verdict", mint: "X", obs: good, spec: SPEC_ID, at: Date.now() - 100 * 60000, base: 1, baseLiq: 5000, taken: "skip", done: { h1: { pnlPct: 3, rugged: false } } }]));
  const graded = [];
  const o = new Outcomes({ brain: { grade: async x => { graded.push(x); return { written: 1 }; } }, life: { senses: () => ({}) }, scanner: {}, emit: () => {}, log: () => {}, file: cards });
  o.resume();
  await new Promise(r => setTimeout(r, 50));
  check("cards: a card late on every horizon still teaches what it knew", graded.length === 1 && graded[0].outcomes.h1?.pnl === 3 && !graded[0].outcomes.h10, JSON.stringify(graded));
  o.cancelAll();
}
console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nall ${checks} checks passed`);
process.exit(failures ? 1 : 0);
