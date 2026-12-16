// The world Jimo lives in: its needs, its arousal, its mood, what it says, and how what
// happens on your screen and in your wallet turns into food, play, pain and lessons.
import { ACTIONS } from "../brain/spec.js";
import { Advisor } from "./advisor.js";
import { Arousal } from "./arousal.js";
import { Evolution, XP, tradeXp } from "./evolution.js";
import { EMPHASIS, Needs, REWARD, tradeEmphasis } from "./needs.js";
import { appendDiary, loadState, saveState } from "./state.js";
import { memorySummary } from "../scan/playbook.js";

const SAY = {
  born: ["gm. Fresh brain, zero memories. Show me some pairs.", "Just hatched. Let's learn the trenches."],
  woke: ["Awake. What did I miss?", "Slept well. Memory consolidated."],
  fell_asleep: ["Zzz... hibernating: no scans, no AI. Wake me for a banger.", "Tired. Scans off, consolidating what I learned."],
  hungry: ["Hungry. Open a token page and click me: a hardscan is a full meal.", "Starving. Feed me study, not apes: hardscan something.", "Need food. A research brief or a deep read will do."],
  thirsty: ["Thirsty for data. Open the Pulse!", "Nothing coming in... open Axiom.", "Dry. Open a token page, that's a gulp."],
  fed_hardscan: ["Full meal. That swarm was tasty.", "Nom. Belly full, brain sharper.", "Hardscan = dinner. Ty."],
  fed_research: ["A bite of research. Good.", "Snack: read the story.", "Nom, off-chain crumbs."],
  fed_deep: ["Chain read. Crunchy.", "Holders counted, snack earned."],
  bored: ["Bored. Give me a 👍 or 👎 on a call?", "Drop a CA, I'll scan it.", "Nobody plays with me..."],
  meal: ["Nom. Green trade, ty!", "Tasty PnL. Bonus meal."],
  celebrate: ["{text}"],
  loss: ["Ouch... that one hurt.", "Lost. Pattern noted."],
  praise: ["Learned it. Ty.", "Nice, saved that."],
  scold: ["Ok, won't do that again.", "Got it, my bad."],
  stroke: ["Hehe.", "❤️", "Prrr."],
  call: ["THIS ONE. Look!", "Worth an ape, trust.", "Good pair. Move!"],
  rug: ["Rug... I had a feeling.", "Rugged. Lesson saved."],
  missed: ["That one ran and I said skip. Noted.", "Missed one. Learning."],
  right: ["Called it!", "Told you!", "See? I knew."],
  evolved: ["I EVOLVED! Check the new form!", "Leveled up. Stronger now."],
  toldyou: ["I said SKIP... but I learned from you.", "Warned you on that one. Pattern noted."],
  learned: ["You were right where I was wrong. Saved.", "Good entry. I'll remember this profile."],
  warn: ["Careful, this profile burned you before.", "Hmm... this type gave you losses before."],
  duelWon: ["WON THE BATTLE!", "Jimo champion!"],
  regime: ["{text}"],
  snack: ["Treat! I called it.", "Nom, right call."],
  duelLost: ["Lost... train me more.", "Not this time. Feed me more trades."],
};
const pick = list => list[Math.floor(Math.random() * list.length)];

export class World {
  constructor({ emit, log = console.log, pulse = null, present = () => true }) {
    this.emit = emit; this.log = log; this.pulse = pulse; this.present = present;
    const saved = loadState();
    this.needs = new Needs(saved?.needs);
    this.arousal = new Arousal(saved?.arousal);
    this.powered = saved?.powered ?? true;
    this.born = saved?.born || Date.now();
    this.counters = saved?.counters || { verdicts: 0, calls: 0, meals: 0, losses: 0, praise: 0, scold: 0, lessons: 0 };
    this.recent = { joy: 0, pain: 0 };
    this.pnlWindow = saved?.pnlWindow || [];      // last closed trades' pnl %
    this.streakWindow = saved?.streakWindow || []; // last outcomes: 1 right, 0 wrong
    this.lastSaid = { kind: null, at: 0 };
    this.timer = null; this.lastTick = Date.now();
    this.brain = null;
    this.evolution = new Evolution();
    this.advisor = new Advisor();
    if (!saved) this.say("born");
  }
  gain(kind, amount, note) {
    const r = this.evolution.gain(kind, amount, note);
    if (r.evolved) { this.say("evolved", { stage: r.to.name }); this.emit("evolved", { from: r.from, to: r.to, xp: this.evolution.xp }); this.recent.joy = 1; }
    return r;
  }
  attach(brain) { this.brain = brain; }

  // --- the senses the brain gets about Jimo itself
  senses() {
    const pnl = this.pnlWindow.slice(-5);
    const recentPnl = pnl.length ? Math.max(-1, Math.min(1, pnl.reduce((a, b) => a + b, 0) / pnl.length / 50)) : 0;
    const s = this.streakWindow.slice(-10);
    return { needs: this.needs.values, recentPnl, streak: s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0.5, pulse: this.pulse ? this.pulse.score / 100 : null };
  }

  start() {
    this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), 1000);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.save(); }

  tick() {
    const now = Date.now(), dt = Math.min(10, (now - this.lastTick) / 1000); this.lastTick = now;
    const events = this.needs.step(dt, { powered: this.powered, metabolism: this.pulse ? this.pulse.metabolism() : 1, present: !!this.present() });
    for (const e of events) {
      this.say(e);
      if (e === "fell_asleep" && this.brain) this.brain.sleep().then(held => this.emit("slept", held)).catch(() => {});
    }
    this.recent.joy *= 0.98; this.recent.pain *= 0.98;
    this.arousal.update({ reward: 0 }, 0, this.needs.values);
    const mood = this.needs.mood(this.recent);
    if (!this.needs.asleep && now - this.lastSaid.at > 90000) {
      // a dead market is a reason to rest, not to beg: hunger and thirst stay quiet then
      const dead = this.pulse && this.pulse.score < 25;
      if (mood === "bored" || (!dead && (mood === "hungry" || mood === "thirsty"))) this.say(mood);
    }
    this.emit("life", this.snapshot());
    if (now % 30000 < 1000) this.save();
  }

  // --- what happens
  // water: a hovered card is a sip; a page you open a gulp; a scout scan while away a drop
  sip(kind = "scan") { if (kind === "scan") this.needs.sip(); else this.needs.study(kind); }
  // food that is not a trade: study. A hardscan is a full meal, a research brief a bite, the first
  // deep read of a page a crunch. Only fresh work gets here (cached results never feed).
  study(kind, data = {}) {
    const fed = this.needs.study(kind);
    this.counters.studies = (this.counters.studies || 0) + 1;
    if (XP[kind]) this.gain(kind, undefined, data.symbol);
    if (fed) { this.recent.joy = Math.min(1, this.recent.joy + 0.3); this.say(`fed_${kind}`, data); }
    this.arousal.update({ reward: fed ? 0.3 : 0.05 }, 0.1, this.needs.values);
    this.emit("life", this.snapshot());
    return fed;
  }
  onVerdict(record, verdict) {
    this.counters.verdicts++;
    const novelty = record.narrative?.meta && record.narrative.meta !== "none" ? 0.2 : 0.05;
    this.arousal.update({ reward: 0 }, novelty, this.needs.values);
    // a call: the body asks you to look, only when it is sure enough for its hunger
    if (verdict.stage >= 1 && (verdict.action === "ape" || verdict.action === "ape_small") && !this.needs.asleep) {
      const threshold = this.needs.alertThreshold();
      if (verdict.apeMass >= threshold && !record.called && !record.quiet && (!this.inMode || this.inMode(record.entry?.tier))) {
        record.called = true; this.counters.calls++;
        this.say("call", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, confidence: verdict.confidence });
        this.emit("call", { mint: record.token.mint, name: record.token.name, symbol: record.token.symbol, verdict: verdict.label, confidence: verdict.confidence, reasons: verdict.reasons });
      }
    }
  }
  onOutcome(record, { taken, right, pnlPct, rugged, reward }) {
    this.counters.lessons++;
    const wasRight = taken === right || (taken >= 2 && right >= 2) || (taken <= 1 && right <= 1);
    this.streakWindow.push(wasRight ? 1 : 0); this.streakWindow = this.streakWindow.slice(-30);
    this.evolution.graded({ right: wasRight, rugged, taken, pnlPct });
    this.gain("graded");
    if (wasRight) this.gain(taken >= 2 ? "rightApe" : taken === 1 ? "rightWatch" : "rightSkip");
    // a treat for a right call the market confirmed: an ape that ran, or a skip on a real rug
    if (wasRight && (taken >= 2 || (rugged && (record.market?.liquidityUsd || 0) >= 5000))) { if (this.needs.snack(taken >= 2 ? 0.15 : 0.08)) this.counters.snacks = (this.counters.snacks || 0) + 1; }
    const realRug = rugged && (record.market?.liquidityUsd || 0) >= 5000;
    if (realRug && taken <= 1) this.gain("rugAvoided", undefined, record.token.symbol);
    if (record.called && pnlPct >= 20) this.gain("callPumped", undefined, record.token.symbol);
    if (reward > 0) this.recent.joy = Math.min(1, this.recent.joy + reward * 0.5); else this.recent.pain = Math.min(1, this.recent.pain + Math.abs(reward) * 0.5);
    this.arousal.update({ reward, pain: reward < -0.4 ? 0.5 : 0 }, 0, this.needs.values);
    if (rugged && taken >= 2) this.say("rug", { symbol: record.token.symbol });
    else if (taken >= 2 && pnlPct > 20) this.say("right", { symbol: record.token.symbol, pnlPct });
    else if (taken <= 1 && pnlPct >= 60) this.say("missed", { symbol: record.token.symbol, pnlPct });
    // a verdict you ignored and that was right is still a little play: it kept itself busy
    this.needs.play("stroke");
  }
  // your closed trade: the meal or the pain
  onTrade(trade, record) {
    if (trade.side !== "sell" || trade.pnlPct == null) return null;
    const { reward, meal } = this.needs.eat(trade.pnlPct);
    this.pnlWindow.push(trade.pnlPct); this.pnlWindow = this.pnlWindow.slice(-30);
    // what this trade says about you, and about Jimo's advice
    const entry = this.advisor.record(trade, record);
    const jimoSaidApe = record?.verdict && (record.verdict.action === "ape" || record.verdict.action === "ape_small");
    if (record?.verdict) this.evolution.followed({ followed: !!jimoSaidApe, won: trade.pnlPct > 0 });
    // a green close, or the initials out of a position: a backflip and a word, every time
    const sym = record?.token?.symbol ? `$${record.token.symbol}` : "that one";
    const pnl = `${trade.pnlPct > 0 ? "+" : ""}${Math.round(trade.pnlPct)}%`;
    const win = trade.closed && trade.pnlPct > 0, initials = !!trade.initials;
    if (win || initials) {
      this.counters.flips = (this.counters.flips || 0) + 1; this.recent.joy = 1;
      const s = Math.floor(Math.random() * 3);
      const text = initials
        ? [`FLIP! Initials out on ${sym}. Free ride from here, ${trade.leftPct || "a"}% moonbag on.`, `House money on ${sym}. Initials back, can't lose now. Let it run.`, `Initials secured on ${sym}. Zero risk, pure upside. Backflip earned.`][s]
        : [`BACKFLIP! ${pnl} on ${sym} banked. That's how it's done.`, `GREEN CLOSE: ${pnl} on ${sym}. We eat tonight.`, `${sym} paid ${pnl}. Discipline printed. Flip!`][s];
      this.say("celebrate", { text, pnlPct: trade.pnlPct, symbol: record?.token?.symbol, initials, mint: trade.mint });
      this.emit("celebrate", { text, initials, pnlPct: trade.pnlPct, symbol: record?.token?.symbol, mint: trade.mint });
    }
    // XP by PnL on every sell, hungry or not; a trade caught washing, churning or selling an own
    // launch earns none
    const xp = trade.flagged ? 0 : tradeXp(trade.pnlPct, trade.portion ?? 1);
    if (xp) this.gain(xp > 0 ? "trade" : "tradeLoss", xp, record?.token?.symbol);
    if (meal) {
      this.counters.meals++; this.recent.joy = 1;
      if (win || initials) { /* the flip already said it */ }
      else if (record?.verdict && !jimoSaidApe) this.say("learned", { pnlPct: trade.pnlPct, symbol: record?.token?.symbol });
      else this.say("meal", { pnlPct: trade.pnlPct, symbol: record?.token?.symbol });
    } else if (trade.pnlPct <= 0) {
      this.counters.losses++; this.recent.pain = 1;
      if (record?.verdict?.action === "skip") this.say("toldyou", { pnlPct: trade.pnlPct, symbol: record?.token?.symbol });
      else this.say("loss", { pnlPct: trade.pnlPct, symbol: record?.token?.symbol });
    }
    this.emit("advice", { kind: "trade", entry, insights: this.advisor.insights(4) });
    this.arousal.update({ reward, pain: reward < 0 ? 0.6 : 0, social: 0.3 }, 0, this.needs.values);
    // the lesson of a real trade, on the token's final observation, with the emphasis of food
    // a sell whose cost was never seen (bought before the watcher) says pnl 0: nothing to learn
    const known = trade.pnlPct !== 0 || trade.costKnown !== false;
    if (this.brain?.trade && known && (trade.entryObs || record?.obs) && (trade.closed || (trade.portion ?? 1) >= 0.3)) {
      this.brain.trade({ obs: trade.entryObs || record.obs, pnl: trade.pnlPct }).catch(() => {});
    } else if (record?.obs && this.brain && !this.brain.trade && known) {
      const action = trade.pnlPct >= 20 ? 3 : trade.pnlPct > 0 ? 2 : 0;
      const taken = ACTIONS.indexOf(record.verdict?.action || "watch");
      // the lesson's weight is the trade's own, not the hunger's: a sated win still teaches in full
      const worth = trade.pnlPct > 0 ? Math.min(1, REWARD.mealBase + REWARD.mealPerPnl * Math.min(1, trade.pnlPct / 100)) : Math.abs(reward);
      this.brain.lesson({ obs: record.obs, action, reward: worth, salience: tradeEmphasis(trade.pnlPct), punish: taken !== action && trade.pnlPct <= 0 ? { action: taken, reward } : null }).catch(() => {});
    }
    this.emit("trade", { ...trade, reward, meal, symbol: record?.token?.symbol, name: record?.token?.name });
    return { reward, meal };
  }
  // your 👍 / 👎 on a verdict
  feedback(record, good) {
    if (!record?.obs || !this.brain) return;
    this.needs.play("feedback");
    const taken = ACTIONS.indexOf(record.verdict?.action || "watch");
    if (!record.votedXp) { record.votedXp = true; this.gain(good ? "praise" : "scold"); }   // a pat once per token, not a farm
    if (this.brain.vote) this.brain.vote({ obs: record.obs, good, action: taken }).catch(() => {});
    if (good) {
      this.counters.praise++; this.say("praise"); this.recent.joy = Math.min(1, this.recent.joy + 0.5);
      if (!this.brain.vote) this.brain.lesson({ obs: record.obs, action: taken, reward: REWARD.praise, salience: EMPHASIS.praise }).catch(() => {});
    } else {
      this.counters.scold++; this.say("scold"); this.recent.pain = Math.min(1, this.recent.pain + 0.4);
      const opposite = taken >= 2 ? 0 : 3;
      if (!this.brain.vote) this.brain.lesson({ obs: record.obs, action: opposite, reward: 0.4, salience: EMPHASIS.scold, punish: { action: taken, reward: REWARD.scold } }).catch(() => {});
    }
    this.arousal.update({ reward: good ? REWARD.praise : REWARD.scold, social: 1 }, 0, this.needs.values);
    this.streakWindow.push(good ? 1 : 0);
  }
  stroke() { this.needs.play("stroke"); this.say("stroke"); this.arousal.update({ reward: REWARD.stroke, social: 1 }, 0, this.needs.values); }
  played(kind = "play") { this.needs.play(kind); }
  setPower(on) { this.powered = !!on; if (on) this.needs.wake(); this.save(); this.emit("life", this.snapshot()); }
  async sleepNow() { this.needs.sleep(true); this.say("fell_asleep"); if (this.brain) { const held = await this.brain.sleep().catch(() => ({})); this.emit("slept", held); } }
  wakeNow() { this.needs.wake(); this.say("woke"); }

  say(kind, data = {}) {
    const lines = SAY[kind]; if (!lines) return;
    const text = pick(lines).replace("{text}", data.text || "");
    this.lastSaid = { kind, at: Date.now() };
    const entry = { kind, text, ...data };
    appendDiary(entry);
    this.emit("say", entry);
  }
  snapshot() {
    return {
      powered: this.powered, needs: this.needs.snapshot(), mood: this.needs.mood(this.recent), arousal: this.arousal.level,
      alertThreshold: this.needs.alertThreshold(), counters: this.counters, born: this.born, senses: this.senses(),
      brain: this.brain?.report?.() || null,
      evolution: this.evolution.snapshot(), stats: this.evolution.stats(), trades: this.advisor.summary().n,
      memory: memorySummary(),
    };
  }
  save() {
    saveState({ needs: this.needs.snapshot(), arousal: this.arousal.snapshot(), powered: this.powered, born: this.born, counters: this.counters, pnlWindow: this.pnlWindow, streakWindow: this.streakWindow });
  }
}
