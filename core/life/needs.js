// The trader's four needs, in the spirit of Jimo's bowl, dish, bed and ball.
//
//   hunger   — fed by study and by being right, never by trading for its sake: a hardscan is a
//              full meal, a research brief a bite, the first deep read of a page a crunch, a call
//              the market confirmed a treat; your winning trades are a meal too, as a bonus, but
//              a loss never makes it hungrier (that would push you to trade back). A hungry Jimo
//              gets choosy: it only calls you for the very best pairs.
//   thirst   — fresh information. Every scan is a sip. When the feeds are quiet or off it dries
//              out and asks you to turn the scanner on or open the Pulse.
//   fatigue  — every analysis costs a little. A tired Jimo only speaks up for strong verdicts;
//              asleep, its memory consolidates (half of what is fresh becomes lasting).
//   boredom  — nobody is playing with it. Your 👍/👎, a manual "check this CA", a click on it,
//              a paper trade of its own: all of that is play.
//
// Every constant is a gene of the world, not of the brain. Change them freely.

export const BODY = {
  hunger: 1 / 3600, thirst: 1 / 900, fatigue: 1 / 5400, boredom: 1 / 1200,  // per second, awake
  scanFatigue: 0.0006, sip: 0.02, play: 0.3, feedback: 0.35, stroke: 0.25,   // pump.fun fires several launches a second
  sleepRecovery: 1 / 90, sleepOnset: 0.85, wakeAt: 0.15,
  lossHunger: 0,              // a losing trade never leaves it hungrier: hunger must not push a revenge trade
  sated: 0.1,                 // below this need, food pays nothing (like Jimo's bowl)
};

// Food and water that cost no trade: what a piece of study pays. Only fresh work feeds (a cached
// hardscan or brief pays nothing, so the same token cannot be farmed).
export const STUDY = {
  hardscan: { food: 0.45, water: 0.3 },   // the swarm: deep chain read + research + 3 rounds
  research: { food: 0.18, water: 0.1 },   // an off-chain brief on an open page
  deep: { food: 0.12, water: 0.15 },      // the first deep chain read of a page
  page: { food: 0, water: 0.08 },         // opening a token page: a gulp
  scout: { food: 0, water: 0.01 },        // a scout scan while you are away: a drop
};

export const REWARD = {
  // what a closed trade pays, scaled by PnL and by how hungry it was
  mealBase: 0.35, mealPerPnl: 0.6, loss: -0.5, hungryLoss: -0.35,
  // what a verdict's outcome pays once the market has spoken
  rightApe: 0.6, wrongApe: -0.7, rightSkip: 0.25, missedPump: -0.15,
  praise: 0.8, scold: -0.6, stroke: 0.2,
};
// how hard a lesson is written into the brain's memory (the engine saturates near 19). A real trade
// outweighs any vote, more so the bigger its PnL either way: tradeEmphasis.
export const EMPHASIS = { praise: 2, scold: 2, rug: 4, trade: 6, outcome: 1 };
export const tradeEmphasis = pnlPct => EMPHASIS.trade + 6 * Math.min(1, Math.abs(Number(pnlPct) || 0) / 100);

export class Needs {
  constructor(saved) {
    this.hunger = 0.4; this.thirst = 0.3; this.fatigue = 0.1; this.boredom = 0.3;
    this.asleep = false;
    if (saved) Object.assign(this, saved);
  }
  get values() { return { hunger: this.hunger, thirst: this.thirst, fatigue: this.fatigue, boredom: this.boredom }; }

  // dt seconds of life. `metabolism` (0.2 dead market .. 1.2 euphoric) and `present` (Axiom /
  // GMGN in front) scale how fast the needs grow: a dead market or a closed terminal never
  // starves Jimo, so it never pushes you to trade when there is nothing to trade.
  step(dt, { powered, metabolism = 1, present = true }) {
    const out = [];
    // switched off: hibernation. Nothing grows, fatigue recovers, and it never begs.
    if (!powered) { this.fatigue = Math.max(0, this.fatigue - BODY.sleepRecovery * dt); return out; }
    if (this.asleep) {
      this.fatigue = Math.max(0, this.fatigue - BODY.sleepRecovery * dt);
      this.boredom = Math.max(0, this.boredom - BODY.boredom * dt * 0.5);
      // it wakes by itself only from a sleep it fell into; a sleep the owner ordered holds until the owner wakes it
      if (this.fatigue <= BODY.wakeAt && !this.manual) { this.asleep = false; out.push("woke"); }
      return out;
    }
    const pace = metabolism * (present ? 1 : 0.25);
    this.hunger = Math.min(1.5, this.hunger + BODY.hunger * dt * pace);
    this.thirst = Math.min(1.5, this.thirst + BODY.thirst * dt * pace * (powered ? 1 : 1.6));
    this.fatigue = Math.min(1.5, this.fatigue + BODY.fatigue * dt * (present ? 1 : 0.3));
    this.boredom = Math.min(1.5, this.boredom + BODY.boredom * dt * (present ? 1 : 0.4));
    if (this.fatigue >= BODY.sleepOnset) { this.asleep = true; out.push("fell_asleep"); }
    return out;
  }
  sip() { this.thirst = Math.max(0, this.thirst - BODY.sip); this.fatigue = Math.min(1.5, this.fatigue + BODY.scanFatigue); }
  // study: food and water without a trade. Returns whether it counted as food (it was hungry).
  study(kind) {
    const s = STUDY[kind]; if (!s) return false;
    const hungry = this.hunger > BODY.sated;
    this.hunger = Math.max(0, this.hunger - s.food); this.thirst = Math.max(0, this.thirst - s.water);
    this.fatigue = Math.min(1.5, this.fatigue + BODY.scanFatigue * 2);
    return hungry && s.food > 0;
  }
  // a treat: Jimo was right and the market said so. Small, so the real meals stay your trades.
  snack(size = 0.12) { const hungry = this.hunger > BODY.sated; this.hunger = Math.max(0, this.hunger - size); return hungry; }
  play(kind = "play") { this.boredom = Math.max(0, this.boredom - (BODY[kind] ?? BODY.play)); }
  // A closed trade. pnlPct is e.g. +45 for +45 %. Returns the reward and whether it counted as a meal.
  eat(pnlPct) {
    if (pnlPct > 0) {
      const portion = Math.min(1, 0.25 + pnlPct / 100);
      const hungry = this.hunger > BODY.sated;
      this.hunger = Math.max(0, this.hunger - portion);
      const reward = hungry ? Math.min(1, REWARD.mealBase + REWARD.mealPerPnl * Math.min(1, pnlPct / 100)) : 0.05;
      return { reward, meal: hungry, portion };
    }
    const pain = REWARD.loss + (this.hunger > 0.6 ? REWARD.hungryLoss : 0);
    this.hunger = Math.min(1.5, this.hunger + BODY.lossHunger);
    return { reward: Math.max(-1, pain * Math.min(1, Math.abs(pnlPct) / 50 + 0.3)), meal: false, portion: 0 };
  }
  sleep(force = true) { if (force) { this.asleep = true; this.manual = true; } }
  wake() { this.asleep = false; this.manual = false; this.fatigue = Math.min(this.fatigue, BODY.wakeAt); }

  // How sure the brain must be before Jimo calls you. Hungry and tired: only the best.
  alertThreshold() { return Math.min(0.9, 0.5 + 0.3 * Math.max(0, this.hunger - 0.3) + 0.2 * Math.max(0, this.fatigue - 0.5)); }

  mood(recent = {}) {
    if (this.asleep) return "asleep";
    if (recent.pain > 0.4) return "hurt";
    if (recent.joy > 0.4) return "excited";
    const worst = Object.entries(this.values).sort((a, b) => b[1] - a[1])[0];
    if (worst[1] > 0.75) return { hunger: "hungry", thirst: "thirsty", fatigue: "sleepy", boredom: "bored" }[worst[0]];
    if (worst[1] < 0.3) return "happy";
    return "calm";
  }
  snapshot() { return { hunger: this.hunger, thirst: this.thirst, fatigue: this.fatigue, boredom: this.boredom, asleep: this.asleep, manual: !!this.manual }; }
}
