// A battle of Jimos, version 0: offline and fair. Two brains answer the same tokens, ones
// the market has already graded here (this Jimo's outcomes.jsonl), without having seen the
// grade. Points for the right call, more for a rug avoided and a pump called, minus for an ape
// into a dump. The online arena (a shared live set, both owners' signatures) comes later; this
// is what it will be built on.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACTIONS } from "../brain/spec.js";
import { HostBrain } from "../brain/host.js";
import { TraderBrain } from "../brain/trader.js";
import { registered, toCurrent } from "../brain/layouts.js";
import { brainKind, findPython } from "../brain/index.js";
import { NativeBrain } from "../brain/native.js";
import { PATHS } from "../life/state.js";
import { Owner } from "../life/owner.js";

export function readArena(limit = 200) {
  try {
    const lines = fs.readFileSync(PATHS.outcomes, "utf8").trim().split("\n").filter(Boolean);
    const known = registered();
    return lines.map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(o => o && Array.isArray(o.obs) && o.right && o.kind !== "snapshot")
      .map(o => ({ ...o, obs: toCurrent(o.obs, o.spec || null, known) })).filter(o => o.obs).slice(-limit);   // every row in today's body
  } catch { return []; }
}

function score(action, o) {
  const right = ACTIONS.indexOf(o.right), taken = action;
  const pnl = o.pnlPct ?? -100;
  let pts = 0;
  if (taken === right) pts += 3; else if ((taken >= 2) === (right >= 2)) pts += 1;
  if (o.rugged) pts += taken <= 1 ? 4 : -6;
  else if (taken >= 2) pts += pnl >= 60 ? 5 : pnl >= 20 ? 2 : pnl <= -35 ? -4 : pnl < 0 ? -1 : 0;
  else if (pnl >= 60) pts -= 2; // a pump it watched go by
  return pts;
}

async function openBrain(exported, tag) {
  const kind = brainKind(exported.brain?.kind);
  if ((kind === "engine" || kind === "trader") && exported.files?.brain) {
    const python = findPython();
    if (!python) throw new Error("the opponent is an engine brain and the engine pack is not ready here: run npm run setup:engine");
    const file = path.join(os.tmpdir(), `jimo-duel-${tag}-${Date.now()}.life`);
    fs.writeFileSync(file, Buffer.from(exported.files.brain, "base64"));
    const brain = kind === "trader" ? new TraderBrain(file, python) : new HostBrain(file, python);
    brain.save = async () => {}; // a guest never writes
    await brain.boot();
    return { brain, cleanup: () => { brain.close().catch(() => {}); try { fs.unlinkSync(file); } catch { /* gone */ } } };
  }
  if (kind === "native" && exported.files?.nativeBrain) {
    const file = path.join(os.tmpdir(), `jimo-duel-${tag}-${Date.now()}.json`);
    fs.writeFileSync(file, exported.files.nativeBrain);
    const brain = new NativeBrain(file);
    brain.save = () => {};
    return { brain, cleanup: () => { try { fs.unlinkSync(file); } catch { /* gone */ } } };
  }
  throw new Error("the export carries no brain");
}

export async function duel({ home, opponent, limit = 200 }) {
  if (!Owner.verify(opponent)) throw new Error("the opponent's export is not signed by its Jimo ID");
  const arena = readArena(limit);
  if (arena.length < 10) throw new Error(`the arena needs at least 10 graded tokens here (have ${arena.length}); let Jimo live a little first`);
  const guest = await openBrain(opponent, "guest");
  try {
    const rows = [];
    let homePts = 0, guestPts = 0, homeRight = 0, guestRight = 0;
    for (const o of arena) {
      const [h, g] = await Promise.all([home.decide(o.obs), guest.brain.decide(o.obs)]);
      const hp = score(h.action, o), gp = score(g.action, o);
      homePts += hp; guestPts += gp;
      const right = ACTIONS.indexOf(o.right);
      if ((h.action >= 2) === (right >= 2)) homeRight++;
      if ((g.action >= 2) === (right >= 2)) guestRight++;
      rows.push({ symbol: o.symbol, right: o.right, pnlPct: o.pnlPct, rugged: o.rugged, home: ACTIONS[h.action], guest: ACTIONS[g.action], hp, gp });
    }
    const n = arena.length;
    return {
      format: "jimo-duel/1", at: Date.now(), tokens: n,
      home: { points: homePts, accuracy: homeRight / n }, guest: { id: opponent.owner.id, name: opponent.owner.name, stage: opponent.evolution?.stage?.name, points: guestPts, accuracy: guestRight / n },
      winner: homePts === guestPts ? "draw" : homePts > guestPts ? "home" : "guest",
      highlights: rows.filter(r => r.hp !== r.gp).sort((a, b) => Math.abs(b.hp - b.gp) - Math.abs(a.hp - a.gp)).slice(0, 8),
    };
  } finally { guest.cleanup(); }
}
