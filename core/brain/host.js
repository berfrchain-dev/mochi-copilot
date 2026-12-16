// The engine brain: a learning network run by the engine pack's Python host (core/engine.js), as a
// child process speaking JSON lines. One network per life, born empty, that learns only from what
// this life brings.
//
// Decisions are probes: private imagination that leaves the brain untouched (no pending outcome,
// so a hundred interleaved tokens do not steal each other's reward). Learning goes through
// lessons: when the market has spoken about a token, that moment is lived again with the right
// action shown (a witnessed disagreement teaches the network) and its outcome written to the
// associative store.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ENGINE_PYTHON_DIR } from "../engine.js";
import { ACTIONS, GENES, SPEC } from "./spec.js";

export const PYTHON_DIR = ENGINE_PYTHON_DIR;

// Every host alive in this process (Jimo's brain and any duel guest), so a quit can end them all,
// and a flag that refuses new ones once Jimo is leaving. On Windows the venv's python.exe is a
// launcher with the real interpreter as its child: a host is always ended by its whole tree.
const HOSTS = new Set();
let hostsEnded = false;
export function killTree(pid, { sync = false } = {}) {
  if (!pid) return;
  if (process.platform !== "win32") { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } return; }
  const args = ["/PID", String(pid), "/T", "/F"], opts = { stdio: "ignore", windowsHide: true };
  try { if (sync) spawnSync("taskkill", args, { ...opts, timeout: 3000 }); else spawn("taskkill", args, opts).on("error", () => {}); } catch { /* gone */ }
}
// A host asked to leave: its stdin closes (the JSON-lines loop ends on EOF and the interpreter
// exits); one that does not within `graceMs` (busy in a long op) is killed by tree.
export function stopTree(proc, graceMs = 1500) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return Promise.resolve();
  return new Promise(done => {
    let over = false;
    const end = () => { if (over) return; over = true; clearTimeout(hard); clearTimeout(last); done(); };
    proc.once("exit", end);
    try { proc.stdin?.end(); } catch { /* the pipe is gone already */ }
    const hard = setTimeout(() => { killTree(proc.pid); try { proc.kill(); } catch { /* gone */ } }, graceMs);
    const last = setTimeout(end, graceMs + 2500);
  });
}
// Jimo is leaving: no host may start any more, and every one still alive is killed by tree, now
// (synchronous: this is the last thing the process does)
// another child process (the memory server, core/memory/server.js) ends with the hosts
export function trackHost(proc) {
  if (hostsEnded) { killTree(proc.pid); return false; }
  HOSTS.add(proc); proc.once("exit", () => HOSTS.delete(proc));
  return true;
}
export function endAllHosts() {
  hostsEnded = true;
  for (const proc of HOSTS) if (proc.exitCode === null && !proc.signalCode) killTree(proc.pid, { sync: true });
  HOSTS.clear();
}

export class HostBrain {
  constructor(file, python) {
    this.file = file; this.python = python; this.kind = "engine";
    this.proc = null; this.queue = []; this.buffer = ""; this.lessons = 0; this.decisions = 0;
    this.lastReport = null; this.chain = Promise.resolve();
  }

  // the python host, wired to the queue: every answer goes to the oldest waiting caller
  // JIMO_PARENT_PID: the host watches this process and exits the moment it is gone (killed, crashed),
  // even while busy and deaf to its stdin (the pack's lifeline)
  spawnHost(module = "jimo.host") {
    if (this.closing || hostsEnded) throw new Error("brain host closed: Jimo is leaving");
    const proc = this.proc = spawn(this.python, ["-m", module], { cwd: PYTHON_DIR, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", JIMO_PARENT_PID: String(process.pid) } });
    HOSTS.add(proc); proc.once("exit", () => HOSTS.delete(proc));
    proc.stdin.on("error", () => {});   // a write to a host that just died: its exit handler rejects the callers
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", chunk => { if (this.proc === proc) this._onData(chunk); });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", chunk => { if (/Traceback|Error/.test(chunk)) console.error("[engine]", chunk.trim().slice(-400)); });
    proc.on("exit", code => { if (this.proc && this.proc !== proc) return; this.proc = null; this.booting = null; for (const q of this.queue) q.reject(new Error(`brain host exited (${code})`)); this.queue = []; if (code !== null && code !== 0 && !this.closing && !hostsEnded) console.error(`[engine] host exited (${code}); it restarts on the next thought`); });
    return proc;
  }

  async boot() {
    this.spawnHost("jimo.host");
    const message = { op: "boot", spec: SPEC, genes: GENES, seed: 7 };
    if (fs.existsSync(this.file)) message.path = this.file;
    let answer;
    try { answer = await this.call(message, 60000); }
    catch (error) {
      if (!message.path) throw error;
      if (/exited|timed out|not running/i.test(String(error.message || error))) throw error;   // a passing failure, not a misfit: the saved brain stays
      // a saved brain of another body: start a new life, the old one kept aside
      const aside = `${this.file}.unfit-${Date.now()}`;
      try { fs.copyFileSync(this.file, aside); } catch { /* the original is still in place */ }
      console.warn(`[engine] saved brain does not fit, starting fresh (the old one kept as ${path.basename(aside)}):`, String(error.message || error).slice(0, 120));
      delete message.path;
      answer = await this.call(message, 60000);
    }
    this.lastReport = answer.report;
    return { kind: this.kind, report: this.report(), loaded: answer.loaded };
  }

  _onData(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim(); this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      const pending = this.queue.shift();
      if (!pending) continue;
      if (pending.expired) { this.lateReplies = (this.lateReplies || 0) + 1; continue; }   // its caller gave up: the line is consumed so the next answer still meets the next caller
      try {
        const data = JSON.parse(line);
        if (data.error) pending.reject(new Error(data.error)); else pending.resolve(data);
      } catch (error) { pending.reject(error); }
    }
  }

  // the host died (a crash, a kill): it is booted again from the last saved brain, once, on the
  // next call, so a dead python never leaves Jimo without a verdict for the rest of the session
  async ensure() {
    if (this.proc) return;
    // closed for good: a refusal, never a silent return (call() would ask ensure() again at once,
    // an endless microtask loop that starves every timer and froze Jimo's quit at 100% CPU)
    if (this.closing) throw new Error("brain host closed");
    if (this.hold) throw new Error("brain resting: Jimo is asleep");
    if (!this.booting) {
      if (this.rested) { this.rested = false; console.error("[engine] waking the brain host"); this.booting = this.boot().then(r => { this.booting = null; return r; }, e => { this.booting = null; throw e; }); await this.booting; return; }
      if (this.restarts && Date.now() - (this.lastRestartAt || 0) > 600000) this.restarts = 0;   // a quiet ten minutes forgives the count
      this.restarts = (this.restarts || 0) + 1; this.lastRestartAt = Date.now();
      if (this.restarts > 20) throw new Error("brain host keeps dying");
      console.error("[engine] restarting the brain host");
      this.booting = this.boot().then(r => { this.booting = null; console.error(`[engine] brain host back: ${r.report?.neurons || "?"} neurons`); return r; }, e => { this.booting = null; throw e; });
    }
    await this.booting;
  }
  call(message, timeout = 10000) {
    if (!this.proc && message.op !== "boot") return this.ensure().then(() => this.call(message, timeout));
    if (!this.proc) return Promise.reject(new Error("brain host is not running"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { entry.expired = true; reject(new Error(`brain op ${message.op} timed out`)); }, timeout);
      const entry = { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } };
      this.queue.push(entry);
      this.proc.stdin.write(JSON.stringify(message) + "\n");
    });
  }
  // the host answers in order, so every op is serialised through one chain
  serial(fn) { const run = this.chain.then(fn, fn); this.chain = run.catch(() => {}); return run; }

  async decide(obs) {
    this.decisions++;
    const [answer, recall] = await this.serial(async () => [await this.call({ op: "probe", obs: [obs] }), await this.call({ op: "recall", obs: [obs] })]);
    const a = answer.answers[0];
    const store = recall.outcome || Object.values(recall)[0] || {};
    const out = { source: this.kind, recall: { lasting: store.lasting?.[0] || ACTIONS.map(() => 0), fresh: store.fresh?.[0] || ACTIONS.map(() => 0) } };
    if (!a.qualified) {
      // a settle that did not qualify: the body holds still. Read the store alone.
      const sum = out.recall.lasting.map((v, i) => v + out.recall.fresh[i]);
      const best = sum.indexOf(Math.max(...sum));
      return { ...out, action: sum[best] > 0 ? best : 1, policy: ACTIONS.map((_, i) => (i === best ? 0.4 : 0.2)), refused: true };
    }
    return { ...out, action: a.action, policy: a.policy };
  }

  // Live the moment again with the right action shown, then let what that action brought land
  // on it (a witnessed disagreement teaches the cortex; the store remembers the outcome).
  // `punish` records, for the action Jimo actually took, what it brought (negative), without
  // teaching the cortex that action: margin 0 means no lesson, only memory.
  async lesson({ obs, action, reward, salience = 1, punish = null }) {
    this.lessons++;
    const clip = v => Math.max(-1, Math.min(1, v));
    return this.serial(async () => {
      const shown = await this.call({ op: "tick", obs: [obs], guide: [action], salience: [salience], aroused: true, record: true });
      await this.call({ op: "tick", obs: [obs], reward: [clip(reward)], salience: [salience], aroused: false, record: false });
      if (punish && punish.action !== action) {
        await this.call({ op: "tick", obs: [obs], guide: [punish.action], margin: 0, salience: [salience], aroused: true, record: true });
        await this.call({ op: "tick", obs: [obs], reward: [clip(punish.reward)], salience: [salience], aroused: false, record: false });
      }
      await this.call({ op: "streams" }); // forget the live state between lessons: tokens do not follow each other
      return { taught: shown.lesson?.taught ?? 0, before: shown.lesson?.sure?.[0] };
    });
  }
  async sleep() { const held = await this.serial(() => this.call({ op: "sleep" })); await this.save(); return held.held || {}; }
  async save() { if (this.proc) await this.serial(() => this.call({ op: "save", path: this.file }, 30000)); }
  report() {
    const r = this.lastReport || {};
    return { kind: this.kind, neurons: r.neurons, synapses: r.synapses, lessons: this.lessons, memory_writes: r.memory_writes, decisions: this.decisions, counters: r.counters };
  }
  // Asleep: the brain is saved and its python host stopped (no RAM, no CPU). The first thought after
  // waking boots it again from the save, as after a crash, without counting as one.
  rest() {
    return this.serial(async () => {
      if (!this.proc) return;
      try { await this.call({ op: "save", path: this.file }, 30000); } catch { /* the last periodic save stands */ }
      const p = this.proc; this.proc = null; this.hold = true;
      await stopTree(p);
      this.rested = true;
      console.error("[engine] brain host resting (saved, stopped) while Jimo sleeps");
    });
  }
  // awake: the host may boot again (it does on the first thought, from the save)
  wake() { this.hold = false; }
  // Closed for good (Jimo quits, a duel guest leaves): the brain is saved within `saveMs` (a host
  // stuck in a long grade must not hold the quit; the 5-minute save stands), then the host tree
  // is stopped. Idempotent; nothing respawns after it.
  close({ saveMs = 3000 } = {}) {
    if (this._closed) return this._closed;
    this.closing = true;
    return (this._closed = (async () => {
      if (this.proc) {
        let timer;
        await Promise.race([this.save().catch(() => {}), new Promise(r => { timer = setTimeout(r, saveMs); })]);
        clearTimeout(timer);
      }
      const p = this.proc; this.proc = null;
      await stopTree(p);
    })());
  }
}
