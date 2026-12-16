// Launches the overlay. Some editor terminals export ELECTRON_RUN_AS_NODE=1,
// which makes the Electron binary behave as plain Node and `require("electron")` return a path.
// This clears it, then runs Electron on the project.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// the chart window is a React bundle: rebuild it when its source changed
try { const { buildChart } = await import("./build-chart.mjs"); if (await buildChart()) console.log("[build] chart bundle rebuilt"); } catch (e) { console.warn("[build] chart bundle skipped:", e.message); }
const electron = createRequire(import.meta.url)("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// Windows: an antivirus (Kaspersky, for one) or a corporate proxy may inspect TLS with its own
// root certificate, which Windows trusts and Node does not: some calls then die with a bare
// "Connection error". The roots Windows trusts are exported at launch and handed to Node.
if (process.platform === "win32" && !env.NODE_EXTRA_CA_CERTS) {
  try {
    const { execFileSync } = await import("node:child_process"); const os = await import("node:os"); const fs = await import("node:fs");
    // the export takes a second of PowerShell at every launch; the roots change rarely, so a file younger than a week is reused
    const cached = path.join(os.tmpdir(), "jimo-windows-roots.pem");
    let age = Infinity; try { age = Date.now() - fs.statSync(cached).mtimeMs; } catch { /* none yet */ }
    if (age < 7 * 86400000) { env.NODE_EXTRA_CA_CERTS = cached; console.log("[tls] Windows roots reused (exported less than a week ago)"); throw { reused: true }; }
    const ps = "Get-ChildItem Cert:\\CurrentUser\\Root, Cert:\\LocalMachine\\Root, Cert:\\CurrentUser\\CA, Cert:\\LocalMachine\\CA | Where-Object { $_.NotAfter -gt (Get-Date) -and $_.NotBefore -lt (Get-Date) } | ForEach-Object { '-----BEGIN CERTIFICATE-----'; [Convert]::ToBase64String($_.RawData, 'InsertLineBreaks'); '-----END CERTIFICATE-----' }";
    const pem = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 20000, windowsHide: true });
    const n = (pem.match(/BEGIN CERTIFICATE/g) || []).length;
    if (n) { const file = path.join(os.tmpdir(), "jimo-windows-roots.pem"); fs.writeFileSync(file, pem); env.NODE_EXTRA_CA_CERTS = file; console.log(`[tls] ${n} roots Windows trusts handed to Node`); }
  } catch (e) { if (!e?.reused) console.warn("[tls] Windows roots not exported:", e.message); }
}
env.NODE_USE_SYSTEM_CA = "1";
// Electron watches this pid: the launcher killed outright (no handler runs then), Jimo quits by itself
env.JIMO_LAUNCHER_PID = String(process.pid);
const child = spawn(electron, [ROOT, ...process.argv.slice(2)], { stdio: "inherit", env, cwd: ROOT });
// Electron gone (quit, crash, killed) means the launcher goes too: the cmd and the node of the
// desktop shortcut never linger after Jimo
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on("error", error => { console.error("[launcher] Electron did not start:", error.message); process.exit(1); });
// The launcher interrupted (Ctrl+C, the console closed, a kill signal): Electron gets the same
// console event on Windows and quits on its own (saving first); elsewhere it is told. If it has not
// left within 10 s its whole tree is killed, so the launcher never exits leaving Jimo behind.
let leaving = false;
const leave = sig => {
  if (leaving) return; leaving = true;
  console.log(`[launcher] ${sig}: waiting for Jimo to close`);
  if (process.platform !== "win32") { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  setTimeout(() => {
    if (child.exitCode !== null || child.signalCode) return;
    console.log("[launcher] Jimo did not close in 10 s: killing its process tree");
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
    else { try { child.kill("SIGKILL"); } catch { /* gone */ } }
    process.exit(1);
  }, 10000);
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(sig, () => leave(sig));
