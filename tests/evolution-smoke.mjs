// Owner, evolution, advisor, export / verify / import, and a duel against itself: all offline
// except the brain. Runs on its own port and home.
process.env.JIMO_PORT = "8790";
process.env.JIMO_HOME = process.env.JIMO_HOME || (await import("node:os")).tmpdir() + "/jimo-evo-test-" + Date.now();
const fs = await import("node:fs");
const { Copilot } = await import("../core/index.js");
const { observe } = await import("../core/scan/features.js");
const { scoreNarrative } = await import("../core/scan/narrative.js");
const { Owner } = await import("../core/life/owner.js");
const { PATHS } = await import("../core/life/state.js");
const { ACTIONS } = await import("../core/brain/spec.js");
const c = new Copilot();
const events = []; c.listeners.push((t, d) => events.push([t, d]));
await c.start();
console.log("owner", c.owner.name, c.owner.id.slice(0, 10) + "…", "stage", c.world.evolution.stage.name);
await c.command({ type: "profile", name: "Lukas" });
// twelve fake tokens lived through: six bundled losers, six clean winners
const mk = (i, bundled) => {
  const token = { mint: "Fake" + String(i).padStart(40, "1"), name: bundled ? "Elon 2.0 " + i : "Chill Capy " + i, symbol: bundled ? "ELON" + i : "CAPY" + i, platform: "pumpfun", socials: bundled ? {} : { twitter: "x" } };
  const rec = { token, narrative: scoreNarrative(token), chain: { ok: true, bundlePct: bundled ? 60 : 5, sniperPct: bundled ? 50 : 10, mintRenounced: true, freezeRevoked: true, top10Pct: bundled ? 70 : 20 }, market: { ok: true, mcapUsd: bundled ? 9000 : 40000, ageSeconds: 300 }, stage: 2 };
  rec.obs = observe(rec, c.world.senses()); rec.verdict = { action: bundled ? "skip" : "ape", label: bundled ? "SKIP" : "APE" };
  return rec;
};
for (let i = 0; i < 12; i++) {
  const bundled = i % 2 === 0, rec = mk(i, bundled);
  c.world.onTrade({ side: "sell", mint: rec.token.mint, pnlPct: bundled ? -40 - i : 35 + i, heldMs: bundled ? 600000 : 120000, closed: true }, rec);
  fs.appendFileSync(PATHS.outcomes, JSON.stringify({ at: Date.now(), mint: rec.token.mint, symbol: rec.token.symbol, obs: rec.obs, taken: rec.verdict.action, right: bundled ? "skip" : "ape", pnlPct: bundled ? -60 : 80, rugged: bundled && i === 0 }) + "\n");
}
console.log("xp", c.world.evolution.xp, "stage", c.world.evolution.stage.name, "level", c.world.evolution.level, "stats", c.world.evolution.stats());
console.log("insights:"); for (const i of c.world.advisor.insights(5)) console.log("  -", i.text);
const warn = c.world.advisor.warn(mk(99, true), { force: true }); console.log("warn on a bundled token:", warn?.text);
const exp = await c.export(false);
console.log("export", exp.format, "kind", exp.brain.kind, "bytes", JSON.stringify(exp).length, "verify", Owner.verify(exp), "tampered", Owner.verify({ ...exp, owner: { ...exp.owner, name: "x" } }));
const d = await c.duel(exp);
console.log("duel", d.ok ? `${d.result.winner} home ${d.result.home.points} vs guest ${d.result.guest.points} on ${d.result.tokens}` : d.error, "duels", c.world.evolution.duels, "xp now", c.world.evolution.xp);
const imp = await c.import(exp); console.log("import public", imp.ok ? imp.profile : imp.error);
// trade mode: no calls, nothing about another token, no chatter; the open page's token speaks
c.settings.set("tradeMode", true);
const OPEN = "Open1111111111111111111111111111111111pump", OTHER = "Othr1111111111111111111111111111111111pump";
c.focus.current = { mint: OPEN, ticker: "OPEN" };
const seen = []; c.listeners.push((t, d) => { if (["call", "say", "warning"].includes(t)) seen.push([t, d.mint || null, d.kind || null]); });
c.emit("call", { mint: OPEN, verdict: "APE" });
c.emit("say", { kind: "alert", text: "📡 another token's bundle dumping", mint: OTHER });
c.emit("say", { kind: "regime", text: "Trenches hot. Eyes open." });
c.emit("warning", { mint: OTHER, text: "a losing pattern" });
c.emit("say", { kind: "alert", text: "📡 the dev of the open token sold", mint: OPEN });
const tradeOk = seen.length === 1 && seen[0][1] === OPEN && seen[0][2] === "alert";
c.settings.set("tradeMode", false); c.focus.current = null;
console.log("trade mode:", tradeOk ? "only the open token's alert spoke" : `FAIL ${JSON.stringify(seen)}`);
if (!tradeOk) { await c.stop(); process.exit(1); }
console.log("events:", [...new Set(events.map(e => e[0]))].join(", "));
await c.stop(); process.exit(0);
