// The JavaScript brain: always available, same interface as the engine brain, raised the same
// way (no training phase, lessons from outcomes while it lives). It is simpler than the engine:
// a softmax policy over the senses that learns from each lesson, plus an associative store of
// moments it lived and what they brought, read back by similarity, with a night that
// consolidates half of what is fresh. Good enough to live with; the engine brain learns more.
import fs from "node:fs";
import { ACTIONS, INPUTS } from "./spec.js";

const TEMPERATURE = 0.5, ETA = 0.08, MEMORY_LIMIT = 4000, K = 12, MEMORY_WEIGHT = 1.2;

function softmax(logits, t) {
  const m = Math.max(...logits);
  const e = logits.map(v => Math.exp((v - m) / t));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map(v => v / s);
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function norm(a) { return Math.sqrt(dot(a, a)) || 1; }

export class NativeBrain {
  constructor(file) {
    this.file = file;
    this.kind = "native";
    this.w = ACTIONS.map(() => new Array(INPUTS).fill(0));
    this.b = ACTIONS.map(() => 0);
    this.memory = []; // {obs, action, reward, salience, fresh}
    this.lessons = 0; this.writes = 0; this.decisions = 0;
    this.load();
  }
  async boot() { return { kind: this.kind, report: this.report() }; }

  recallOf(obs) {
    if (!this.memory.length) return { lasting: ACTIONS.map(() => 0), fresh: ACTIONS.map(() => 0) };
    const n = norm(obs);
    const scored = [];
    for (const m of this.memory) {
      const sim = dot(obs, m.obs) / (n * m.norm);
      if (sim > 0.6) scored.push([sim, m]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const lasting = ACTIONS.map(() => 0), fresh = ACTIONS.map(() => 0);
    let total = 0;
    for (const [sim, m] of scored.slice(0, K)) {
      const weight = sim * sim * m.salience;
      (m.fresh > 0.5 ? fresh : lasting)[m.action] += weight * m.reward;
      total += weight;
    }
    if (total > 0) for (let a = 0; a < ACTIONS.length; a++) { lasting[a] /= total; fresh[a] /= total; }
    return { lasting, fresh };
  }
  async decide(obs) {
    this.decisions++;
    const base = this.w.map((row, a) => dot(row, obs) + this.b[a]);
    const recall = this.recallOf(obs);
    const logits = base.map((v, a) => v + MEMORY_WEIGHT * (recall.lasting[a] + recall.fresh[a]));
    const policy = softmax(logits, TEMPERATURE);
    let action = 0;
    for (let a = 1; a < policy.length; a++) if (policy[a] > policy[action]) action = a;
    return { action, policy, recall, source: this.kind };
  }
  // A lesson: this moment (obs), the action that was right, and what it brought. The cortex is
  // taught the right action in proportion to how wrong it was; the store remembers the moment.
  async lesson({ obs, action, reward, salience = 1, punish = null }) {
    const logits = this.w.map((row, a) => dot(row, obs) + this.b[a]);
    const p = softmax(logits, TEMPERATURE);
    const taught = p[action] < 0.6 ? 1 : 0;
    if (taught) {
      const rate = ETA * Math.min(4, Math.max(0.25, salience)) * Math.min(1, Math.abs(reward) + 0.3);
      for (let a = 0; a < ACTIONS.length; a++) {
        const grad = (a === action ? 1 : 0) - p[a];
        const row = this.w[a];
        for (let i = 0; i < obs.length; i++) if (obs[i]) row[i] += rate * grad * obs[i];
        this.b[a] += rate * grad * 0.1;
      }
    }
    const key = Array.from(obs), n = norm(obs);
    this.memory.push({ obs: key, norm: n, action, reward, salience, fresh: 1 });
    if (punish && punish.action !== action) { this.memory.push({ obs: key, norm: n, action: punish.action, reward: punish.reward, salience, fresh: 1 }); this.writes++; }
    if (this.memory.length > MEMORY_LIMIT) this.memory.splice(0, this.memory.length - MEMORY_LIMIT);
    this.lessons++; this.writes++;
    return { taught, before: p[action] };
  }
  async sleep() {
    let kept = 0, faded = 0;
    for (const m of this.memory) {
      if (m.fresh > 0.5) { if (Math.random() < 0.5) { m.fresh = 0; kept++; } else { m.salience *= 0.5; faded++; } }
    }
    this.memory = this.memory.filter(m => m.salience > 0.05);
    this.save();
    return { kept, faded };
  }
  report() { return { kind: this.kind, neurons: INPUTS + ACTIONS.length, synapses: INPUTS * ACTIONS.length, lessons: this.lessons, memory_writes: this.writes, decisions: this.decisions, memories: this.memory.length }; }
  save() {
    if (!this.file) return;
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ format: "jimo-native/1", w: this.w, b: this.b, memory: this.memory, lessons: this.lessons, writes: this.writes, decisions: this.decisions }));
    fs.renameSync(tmp, this.file);
  }
  load() {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!["jimo-native/1", "mochi-native/1"].includes(d.format) || d.w.length !== ACTIONS.length || d.w[0].length !== INPUTS) return;
      Object.assign(this, { w: d.w, b: d.b, memory: d.memory || [], lessons: d.lessons || 0, writes: d.writes || 0, decisions: d.decisions || 0 });
    } catch { /* a corrupt file: start fresh */ }
  }
  async close() { this.save(); }
}
