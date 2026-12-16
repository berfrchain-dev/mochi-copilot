// Boots the brain in a throwaway home, decides, learns twelve lessons, sleeps. Never the real home.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-brain-smoke-"));
const { createBrain } = await import("../core/brain/index.js");
const { observe } = await import("../core/scan/features.js");
const { scoreNarrative } = await import("../core/scan/narrative.js");
const { ACTIONS } = await import("../core/brain/spec.js");
const t0 = performance.now();
const brain = await createBrain();
console.log("home", process.env.JIMO_HOME, "boot ms", (performance.now() - t0).toFixed(0), brain.report());
const good = { name: "Chill Capybara", symbol: "CHILLCAPY", description: "The first capybara that built a community around staying chill. Fair launch, dev locked, tribute to the chill guy movement.", socials: { twitter: "x", website: "w" }, platform: "pumpfun", feed: "axiom" };
const bad = { name: "ELON TRUMP 2.0 PUMP 1000x", symbol: "ELONTRUMP", description: "", platform: "pumpfun", feed: "gmgn" };
const life = { needs: { hunger: 0.4, thirst: 0.2, fatigue: 0.1, boredom: 0.3 }, recentPnl: 0, streak: 0.5 };
const og = observe({ token: good, narrative: scoreNarrative(good), stage: 0, chain: { mintRenounced: true, freezeRevoked: true, lpSafe: true, top10Pct: 18, devPct: 3, bundlePct: 5, sniperPct: 8, uniqueBuyers: 60, buyRatio: 0.8, secondsTo100: 400, ok: true }, market: { ok: true, mcapUsd: 30000, liquidityUsd: 9000, change5mPct: 12 } }, life);
const ob = observe({ token: bad, narrative: scoreNarrative(bad), stage: 0, chain: { mintRenounced: false, freezeRevoked: false, lpSafe: false, top10Pct: 70, devPct: 30, bundlePct: 60, sniperPct: 40, uniqueBuyers: 5, buyRatio: 0.3, secondsTo100: 20, ok: true }, market: { ok: true, mcapUsd: 8000, liquidityUsd: 1500, change5mPct: -30 } }, life);
console.log("obs len", og.length, "narr good", scoreNarrative(good).score.toFixed(2), "narr bad", scoreNarrative(bad).score.toFixed(2));
let t = performance.now(); let d = await brain.decide(og); console.log("decide ms", (performance.now() - t).toFixed(1), ACTIONS[d.action], d.policy.map(v => v.toFixed(2)), d.refused ? "REFUSED" : "");
d = await brain.decide(ob); console.log("decide", ACTIONS[d.action], d.policy.map(v => v.toFixed(2)));
for (let i = 0; i < 6; i++) {
  t = performance.now();
  const l1 = await brain.lesson({ obs: og, action: 3, reward: 0.8, salience: 2 });
  const l2 = await brain.lesson({ obs: ob, action: 0, reward: 0.6, salience: 4, punish: { action: 3, reward: -0.9 } });
  if (i === 0) console.log("lesson ms", ((performance.now() - t) / 2).toFixed(1), l1, l2);
}
d = await brain.decide(og); console.log("after good ->", ACTIONS[d.action], d.policy.map(v => v.toFixed(2)));
d = await brain.decide(ob); console.log("after bad  ->", ACTIONS[d.action], d.policy.map(v => v.toFixed(2)));
t = performance.now(); console.log("sleep", await brain.sleep(), (performance.now() - t).toFixed(0), "ms");
await brain.close();
console.log("report", brain.report());
