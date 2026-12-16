// Jimo leaves nothing behind: every process it starts (the Python brain host, the PowerShell
// foreground watcher) ends when it is closed, nothing respawns once it was, and each of them also
// ends on its own when Jimo is killed outright (Task Manager, a crash), so no orphan keeps eating
// the owner's CPU. Every process this test starts is its own, and is killed by tree at the end.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-shutdown-"));
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, "..");
const WIN = process.platform === "win32";
const role = process.argv[2];

// ---------- the child roles: a stand-in for Jimo's main process, killed outright by the parent
if (role === "brain-child") {
  const { findPython } = await import("../core/brain/index.js");
  const { TraderBrain } = await import("../core/brain/trader.js");
  const brain = new TraderBrain(path.join(process.env.JIMO_HOME, "child.trader"), findPython());
  await brain.boot();
  console.log("PID " + brain.proc.pid);
  setInterval(() => {}, 1000);
} else if (role === "watcher-child") {
  const { Foreground } = (await import(pathToFileURL(path.join(ROOT, "app", "foreground.cjs")).href)).default;
  const fg = new Foreground(); fg.start();
  const wait = setInterval(() => { if (fg.at) { clearInterval(wait); console.log("PID " + fg.proc.pid); } }, 100);
  setInterval(() => {}, 1000);
} else if (role === "idle-child") {
  setInterval(() => {}, 1000);
} else {
  await main();
}

async function main() {
  let failures = 0, checks = 0;
  const check = (name, ok, detail = "") => { checks++; if (!ok) { failures++; console.log("FAIL", name, detail); } else console.log("ok  ", name); };
  const mine = new Set();   // every pid this test started, killed by tree at the end whatever happened
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const gone = async (pids, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (!pids.some(alive)) return true; await sleep(200); } return !pids.some(alive); };
  // the venv's python.exe is a launcher that starts the real interpreter as its child: both count
  const tree = pid => {
    if (!WIN) return [pid];
    try {
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId; $want = @(${pid}); $i = 0; while ($i -lt $want.Count) { foreach ($p in $all) { if ($p.ParentProcessId -eq $want[$i] -and $want -notcontains $p.ProcessId) { $want += [int]$p.ProcessId } }; $i++ }; $want -join ','`], { encoding: "utf8", windowsHide: true, timeout: 20000 });
      return out.trim().split(",").map(Number).filter(Boolean);
    } catch { return [pid]; }
  };
  const child = (name, extraEnv = {}) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...extraEnv }, windowsHide: true });
    mine.add(p.pid);
    let buf = ""; const t = setTimeout(() => reject(new Error(`${name} did not start`)), 90000);
    p.stdout.on("data", d => { buf += d; const m = buf.match(/PID (\d+)/); if (m) { clearTimeout(t); resolve({ proc: p, pid: Number(m[1]) }); } });
    p.stderr.on("data", d => { if (/Error/.test(String(d))) console.log("  child:", String(d).trim().slice(0, 200)); });
    p.on("exit", code => { clearTimeout(t); if (!/PID/.test(buf)) reject(new Error(`${name} exited (${code}) before starting`)); });
  });

  try {
    const { findPython } = await import("../core/brain/index.js");
    const python = findPython();
    if (!python) console.log("skip: no engine pack here (npm run setup:engine), the host checks are skipped");
    else {
      const { TraderBrain } = await import("../core/brain/trader.js");
      const { PYTHON_DIR } = await import("../core/brain/host.js");

      // 1. close(): the host and the interpreter behind the venv launcher are both gone, nothing comes back
      const a = new TraderBrain(path.join(process.env.JIMO_HOME, "a.trader"), python);
      await a.boot();
      const aPids = tree(a.proc.pid); aPids.forEach(p => mine.add(p));
      const t0 = Date.now();
      await a.close();
      check("close: every brain host process ends", await gone(aPids, 4000), `alive: ${aPids.filter(alive)}`);
      check("close: it is quick", Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
      // before the fix this never settled: ensure() returned, call() asked it again, an endless
      // microtask loop that starved every timer (Jimo's quit hung at 100% CPU)
      let ticked = false; setTimeout(() => { ticked = true; }, 20);
      const again = await a.decide(new Array(10).fill(0)).then(() => "answered", e => String(e.message || e));
      await sleep(60);
      check("close: a thought after close is refused and spawns no new host", !a.proc && again !== "answered", again);
      check("close: the event loop keeps turning after a refused thought", ticked);
      check("close: is idempotent", await a.close().then(() => true, () => false));

      // 2. rest() (asleep): the whole host tree stops too, not only the venv launcher
      const b = new TraderBrain(path.join(process.env.JIMO_HOME, "b.trader"), python);
      await b.boot();
      const bPids = tree(b.proc.pid); bPids.forEach(p => mine.add(p));
      await b.rest();
      check("rest: every brain host process ends", await gone(bPids, 4000), `alive: ${bPids.filter(alive)}`);
      await b.close();

      // 3. Jimo killed outright while the brain idles: the host sees its stdin close and ends
      const c = await child("brain-child");
      const cPids = tree(c.pid); cPids.forEach(p => mine.add(p));
      c.proc.kill();   // TerminateProcess: no handler, no cleanup runs in the parent
      check("parent killed: the idle host ends by itself", await gone(cPids, 8000), `alive: ${cPids.filter(alive)}`);

      // 4. Jimo killed outright while the host is deaf to stdin (busy, or its pipe held open
      //    elsewhere): the parent watch ends it anyway. The stdin stays open here on purpose.
      {
        const parent = spawn(process.execPath, [fileURLToPath(import.meta.url), "idle-child"], { stdio: "ignore", windowsHide: true });
        mine.add(parent.pid);
        const host = spawn(python, ["-m", "jimo.trader_host"], { cwd: PYTHON_DIR, stdio: ["pipe", "ignore", "ignore"], windowsHide: true, env: { ...process.env, JIMO_PARENT_PID: String(parent.pid) } });
        mine.add(host.pid);
        await sleep(1500);
        const hPids = tree(host.pid); hPids.forEach(p => mine.add(p));
        check("parent watch: the host lives while its parent does", hPids.every(alive));
        parent.kill();
        check("parent killed, stdin still open: the host ends within a few seconds", await gone(hPids, 8000), `alive: ${hPids.filter(alive)}`);
        try { host.stdin.end(); } catch { /* gone */ }
      }

      // 5. the quit's last word (endAllHosts): a host still alive (a duel guest, one the save
      //    deadline left behind) is killed by tree at once, and no host may start after it
      const { endAllHosts } = await import("../core/brain/host.js");
      const d = new TraderBrain(path.join(process.env.JIMO_HOME, "d.trader"), python);
      await d.boot();
      const dPids = tree(d.proc.pid); dPids.forEach(p => mine.add(p));
      endAllHosts();
      check("endAllHosts: every host process ends", await gone(dPids, 4000), `alive: ${dPids.filter(alive)}`);
      const e = new TraderBrain(path.join(process.env.JIMO_HOME, "e.trader"), python);
      const refused = await e.boot().then(() => false, () => true);
      if (e.proc) mine.add(e.proc.pid);
      check("endAllHosts: no host starts afterwards", refused && !e.proc);
    }

    if (!WIN) console.log("skip: the foreground watcher runs on Windows only");
    else {
      const { Foreground } = (await import(pathToFileURL(path.join(ROOT, "app", "foreground.cjs")).href)).default;
      // 6. stop(): the watcher ends and neither its backoff nor a restart brings it back
      const fg = new Foreground();
      fg.start();
      const fPid = fg.proc.pid; mine.add(fPid);
      await sleep(1500);
      fg.stop();
      check("watcher stop: the PowerShell process ends", await gone([fPid], 4000));
      fg.restart({ period: 1500, light: true });
      check("watcher stop: a restart after stop starts nothing", !fg.proc, fg.proc?.pid);
      if (fg.proc) mine.add(fg.proc.pid);
      await sleep(1500);
      check("watcher stop: the backoff respawns nothing", !fg.proc);

      // 7. Jimo killed outright: the watcher sees its parent gone (or its pipe broken) and ends
      const w = await child("watcher-child");
      mine.add(w.pid);
      w.proc.kill();
      check("parent killed: the PowerShell watcher ends by itself", await gone([w.pid], 8000), `alive: ${w.pid}`);
    }
  } finally {
    // nothing this test started survives it, whatever failed
    for (const pid of mine) if (alive(pid)) { try { WIN ? execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }) : process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  }
  console.log(`${checks - failures}/${checks} shutdown checks passed`);
  process.exit(failures ? 1 : 0);
}
