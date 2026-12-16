// The long-term memory server: an optional local HTTP service supplied by the engine pack
// (core/engine.js). This file owns its lifecycle (start, adopt, stop) and the HTTP client. The
// pack's `memory` plugin owns the rest: whether the server is installed, how it is launched, and
// which language model it learns with.
//
// Plugin contract (engine/memory.mjs):
//   installed({ root })                       -> boolean
//   launch({ root, port, dataDir })           -> { command, args?, env? }
//   llmEnv(choice, keys, { localUp })         -> { provider, vars }   (vars: extra server env)
//   stop()                                    -> void                 (after the server ends)
//
// What costs nothing: storing a memory and recalling (all local). What uses a language model:
// learning, i.e. consolidating memories into observations and standing answers. That model is
// the owner's choice (setting "memoryModel"), or none.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG, ROOT } from "../config.js";
import { loadEnginePlugin } from "../engine.js";
import { trackHost, killTree } from "../brain/host.js";

export const PORT = Number(process.env.JIMO_MEMORY_PORT) || 8798;
const LOG = path.join(CONFIG.dataDir, "memory-server.log");
export const NO_LEARNING = Object.freeze({ provider: "none", vars: {} });

// The model the server learns with, as the plugin maps the owner's choice and keys.
// No plugin, no server: memory without learning.
export function learningModel(plugin, choice, keys = {}, opts = {}) {
  if (!plugin?.llmEnv) return NO_LEARNING;
  try { return plugin.llmEnv(choice, keys, opts) || NO_LEARNING; } catch { return NO_LEARNING; }
}

// The server: started once, adopted when one already answers on the port (a previous run that
// crashed left it running), ended with the brain hosts on quit.
export class MemoryServerHost {
  constructor({ log = console.log, port = PORT, plugin } = {}) {
    this.log = log; this.port = port; this.proc = null; this.url = `http://127.0.0.1:${port}`; this.adopted = false;
    this.plugin = plugin !== undefined ? Promise.resolve(plugin) : loadEnginePlugin("memory", log);
    this.loaded = null;
  }
  async healthy(timeout = 1500) {
    try { const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeout); const r = await fetch(`${this.url}/health`, { signal: ctrl.signal }); clearTimeout(t); return r.ok; } catch { return false; }
  }
  async start(llm = NO_LEARNING, { readyMs = 240000 } = {}) {
    if (await this.healthy()) { this.adopted = true; this.log(`[memory] memory server already up on ${this.url}: adopted`); return true; }
    const plugin = this.loaded = await this.plugin;
    if (!plugin?.installed?.({ root: ROOT })) { this.log("[memory] no memory server installed (optional, see docs/ENGINE.md)"); return false; }
    const { command, args = [], env: extra = {} } = plugin.launch({ root: ROOT, port: this.port, dataDir: CONFIG.dataDir });
    // the log is kept short: past 5 MB it starts over
    try { if (fs.statSync(LOG).size > 5e6) fs.rmSync(LOG); } catch { /* none yet */ }
    const out = fs.openSync(LOG, "a");
    const env = { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", ...extra, ...llm.vars };
    const proc = this.proc = spawn(command, args, { cwd: CONFIG.dataDir, stdio: ["ignore", out, out], windowsHide: true, env });
    fs.closeSync(out);
    if (!trackHost(proc)) { this.proc = null; return false; }
    // below normal: the owner trades on this PC, the memory never takes the CPU from the charts
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed: normal it is */ }
    proc.once("exit", code => { if (this.proc === proc) this.proc = null; if (!this.stopping) this.log(`[memory] memory server exited (${code}); see ${LOG}`); });
    this.log(`[memory] memory server starting on ${this.url} (learning model: ${llm.provider}); the first start may download its local models`);
    const until = Date.now() + readyMs;
    while (Date.now() < until) {
      if (!this.proc) return false;
      if (await this.healthy()) { this.log("[memory] memory server ready"); return true; }
      await new Promise(r => setTimeout(r, 1500));
    }
    this.log(`[memory] memory server did not answer in ${Math.round(readyMs / 1000)} s; see ${LOG}`);
    return false;
  }
  // The server first, then whatever the plugin keeps beside it, cleanly. A server this process
  // only adopted is left as it was found.
  stop() {
    this.stopping = true;
    const ours = !!this.proc;
    if (this.proc && this.proc.exitCode === null) killTree(this.proc.pid, { sync: true });
    this.proc = null;
    if (ours) try { this.loaded?.stop?.(); } catch { /* best effort on the way out */ }
  }
}

// Plain HTTP, every call with a deadline: a slow memory never holds a take or a chat answer.
export class MemoryClient {
  constructor(url = `http://127.0.0.1:${PORT}`) { this.url = url.replace(/\/$/, ""); }
  async call(method, p, body = null, { timeout = 8000 } = {}) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(`${this.url}${p}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
      const text = await r.text();
      let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = { raw: text }; }
      if (!r.ok) { const e = new Error(`${method} ${p} → ${r.status} ${String(j?.detail ? JSON.stringify(j.detail) : text).slice(0, 200)}`); e.status = r.status; throw e; }
      return j;
    } finally { clearTimeout(t); }
  }
  bank = id => `/v1/default/banks/${encodeURIComponent(id)}`;
  getBank(id) { return this.call("GET", this.bank(id)); }
  putBank(id, body) { return this.call("PUT", this.bank(id), body); }
  patchConfig(id, updates) { return this.call("PATCH", `${this.bank(id)}/config`, { updates }); }
  retain(id, items, { async = true } = {}) { return this.call("POST", `${this.bank(id)}/memories`, { items, async }, { timeout: 30000 }); }
  recall(id, query, opts = {}, { timeout = 1500 } = {}) { return this.call("POST", `${this.bank(id)}/memories/recall`, { query, ...opts }, { timeout }); }
  listModels(id) { return this.call("GET", `${this.bank(id)}/mental-models?detail=content`); }
  getModel(id, mid) { return this.call("GET", `${this.bank(id)}/mental-models/${encodeURIComponent(mid)}`); }
  createModel(id, body) { return this.call("POST", `${this.bank(id)}/mental-models`, body, { timeout: 15000 }); }
  refreshModel(id, mid) { return this.call("POST", `${this.bank(id)}/mental-models/${encodeURIComponent(mid)}/refresh`, {}, { timeout: 15000 }); }
}
