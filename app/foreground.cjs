// Which window is in front: a tiny PowerShell loop printing the foreground window's process,
// title and, when that window is a browser showing Axiom, GMGN or Padre, the URL in its address bar
// (read through Windows UI Automation: the omnibox is an Edit control named "Address and
// search bar" in Chrome / Edge / Brave, "Search with Google or enter address" in Firefox).
// The URL is never read on any other site: the golden rule applies to the address bar too.
// Elsewhere than Windows it reports nothing and the eyes stay closed.
const { spawn } = require("node:child_process");

const SCRIPT = `
$code = @"
using System; using System.Runtime.InteropServices; using System.Text;
public class FG {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static uint Pid(IntPtr h) { uint pid = 0; GetWindowThreadProcessId(h, out pid); return pid; }
}
"@
Add-Type -TypeDefinition $code
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sep = [string][char]9
$browsers = @('chrome','chromium','msedge','brave','firefox','opera','opera_gx','vivaldi','arc','zen','thorium','comet','dia','iron','yandex','waterfox','librewolf','floorp','msedgewebview2')
$urlBox = @{}; $urlFail = @{}; $pidName = @{}
$AE = [System.Windows.Automation.AutomationElement]
function Get-Url($h) {
  $k = [string]$h
  if ($urlBox.ContainsKey($k)) {
    try { return [string]$urlBox[$k].GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty) } catch { $urlBox.Remove($k) }
  }
  if ($urlFail.ContainsKey($k) -and ((Get-Date) - $urlFail[$k]).TotalSeconds -lt 15) { return "" }
  try {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $root = $AE::FromHandle($h)
    $edit = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    # Chromium browsers (Chrome, Edge, Brave, Opera, Vivaldi...) name the omnibox in the UI language, but its class is always OmniboxViewViews
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.AndCondition($edit, (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'OmniboxViewViews')))))
    if ($el -eq $null) {
      # Firefox and the rest: the edit whose value is an address
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $edit)
      foreach ($e in $all) { $v = ""; try { $v = [string]$e.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty) } catch {}; if ($v -match '^(https?://)?([a-z0-9-]+\.)+[a-z]{2,}(/|$)') { $el = $e; break } }
    }
    if ($el -eq $null) { $urlFail[$k] = Get-Date; [Console]::Error.WriteLine("address bar not found (" + $sw.ElapsedMilliseconds + " ms)"); return "" }
    $urlBox[$k] = $el
    [Console]::Error.WriteLine("address bar found in " + $sw.ElapsedMilliseconds + " ms")
    return [string]$el.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty)
  } catch { $urlFail[$k] = Get-Date; return "" }
}
$last = $null; $beat = 0
# Jimo gone (killed, crashed) means this loop goes too: it never outlives the process that started it
$jimo = $null; try { $jimo = [System.Diagnostics.Process]::GetProcessById(__PARENT__) } catch { exit }
while ($true) {
  if ($jimo.HasExited) { exit }
  $h = [FG]::GetForegroundWindow(); $t = [FG]::Title($h); $p = [FG]::Pid($h)
  $name = ""
  if ($pidName.ContainsKey($p)) { $name = $pidName[$p] } else { try { $name = (Get-Process -Id $p -ErrorAction Stop).ProcessName } catch {}; if ($pidName.Count -gt 200) { $pidName.Clear() }; $pidName[$p] = $name }
  $u = ""
  if (__LIGHT__ -eq 0 -and $browsers -contains $name.ToLower() -and ($t -match 'axiom|gmgn|padre|memecoin')) { $u = Get-Url $h }
  $line = $name + $sep + $t + $sep + $u
  # a broken pipe (the reader is gone) ends the loop instead of failing every beat
  if ($line -ne $last -or $beat -ge 8) { try { [Console]::Out.WriteLine("T " + $line); [Console]::Out.Flush() } catch { exit }; $last = $line; $beat = 0 } else { $beat++ }
  Start-Sleep -Milliseconds __PERIOD__
}
`;

// The browsers a Pulse can be open in, by process name. A window of any other program never
// counts, whatever its title says.
const BROWSERS = new Set(["chrome", "chromium", "msedge", "brave", "firefox", "opera", "opera_gx", "vivaldi", "arc", "zen", "thorium", "comet", "dia", "iron", "yandex", "waterfox", "librewolf", "floorp", "chrome canary", "msedgewebview2"]);

class Foreground {
  constructor(log = () => {}) { this.title = ""; this.process = ""; this.url = ""; this.at = 0; this.proc = null; this.log = log; this.supported = process.platform === "win32"; }
  start({ period = this.period || 250, light = this.light || false } = {}) {
    if (!this.supported || this.proc || this.closed) return;   // closed: Jimo is quitting, nothing comes back
    this.period = period; this.light = light; this.stopped = false;
    const encoded = Buffer.from(SCRIPT.replace("__PERIOD__", String(period)).replace("__LIGHT__", light ? "1" : "0").replace("__PARENT__", String(process.pid)), "utf16le").toString("base64");
    const proc = this.proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    this.proc.stdout.setEncoding("utf8");
    let buf = "";
    this.proc.stdout.on("data", chunk => {
      buf += chunk; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        if (!line.startsWith("T ")) continue;
        const [process = "", title = "", url = ""] = line.slice(2).split("\t");
        this.process = process.toLowerCase(); this.title = title; this.url = url.trim(); this.at = Date.now();
      }
    });
    this.proc.stderr.on("data", d => this.log("[foreground]", String(d).replace(/\s+/g, " ").slice(0, 200)));
    proc.on("exit", code => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.stopped) return;
      // the watcher is the golden rule's eye: without it Jimo is blind and hidden, so it
      // comes back on its own, a little later each time it dies in a row
      this.deaths = (this.deaths || 0) + 1;
      const wait = Math.min(30000, 1000 * this.deaths);
      this.log(`[foreground] watcher exited (${code}); restarting in ${wait / 1000}s`);
      clearTimeout(this.respawnTimer); clearTimeout(this.forgiveTimer);
      this.respawnTimer = setTimeout(() => { if (!this.stopped && !this.proc) this.start(); }, wait);
      this.forgiveTimer = setTimeout(() => { this.deaths = 0; }, 120000); this.forgiveTimer.unref?.();
    });
  }
  // for good (Jimo quits): the watcher ends, its pending respawn is dropped, and neither start()
  // nor restart() brings it back. PowerShell has no children here: killing it ends it (and its conhost).
  stop() {
    this.closed = this.stopped = true;
    clearTimeout(this.respawnTimer); clearTimeout(this.forgiveTimer);
    const p = this.proc; this.proc = null;
    try { p?.kill(); } catch { /* gone */ }
  }
  // the same watcher at another pace (asleep: slow and light; awake: 4 times a second)
  restart(opts) { if (this.closed) return; const p = this.proc; this.proc = null; this.stopped = true; try { p?.kill(); } catch { /* gone */ } this.at = Date.now(); this.start(opts); }
  // Is the watcher alive and recent? Without a fresh answer the eyes stay closed (fail-closed).
  get fresh() { return !!this.proc && Date.now() - this.at < Math.max(5000, (this.period || 250) * 12); }
  // The site in front, only if the window in front is a browser showing Axiom, GMGN or Padre.
  // Anything else, including doubt, is null: the golden rule is that Jimo never reads the
  // screen outside those two sites.
  site() {
    if (!this.supported || !this.fresh) return null;
    const t = this.title, p = this.process || "", u = this.url || "";
    if ((p === "electron" || p === "jimo") && /^(jimo copilot|trench volume)/i.test(t)) return "jimo";   // our own windows, by process and title
    if (!BROWSERS.has(p)) return null;
    // the address bar settles it when it was read; else the title: "Axiom SOL | Pulse", "Axiom",
    // "Axiom SOL | Portfolio", "TICKER ↑ $35K | Axiom SOL"
    if (/^(https?:\/\/)?([a-z0-9-]+\.)*axiom\.trade([/?#]|$)/i.test(u)) return "axiom";
    if (/^(https?:\/\/)?([a-z0-9-]+\.)*gmgn\.ai([/?#]|$)/i.test(u)) return "gmgn";
    if (/^(https?:\/\/)?([a-z0-9-]+\.)*padre\.gg([/?#]|$)/i.test(u)) return "padre";
    if (u && /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}([/?#]|$)/i.test(u)) return null;   // a real address of another site, whatever the title says
    if (/^\s*axiom(\s+sol)?\s*(\||[-–]|$)/i.test(t) || /\|\s*axiom(\s+sol)?\s*([-–]|$)/i.test(t) || /\baxiom\.trade\b/i.test(t)) return "axiom";
    if (/^\s*gmgn(\.ai)?\s*(\||[-–]|$)/i.test(t) || /\|\s*gmgn(\.ai)?\s*([-–]|$)/i.test(t) || /\bgmgn\.ai\b/i.test(t)) return "gmgn";
    // Padre renamed itself "Terminal" in its tab title; "Terminal" alone is too common a word, so
    // the title counts only with the brand or its tagline next to it
    if (/\bpadre(\.gg)?\b/i.test(t) || /terminal\s*\|\s*your edge in memecoin/i.test(t) || /\|\s*terminal\s*\|\s*your edge/i.test(t)) return "padre";
    return null;
  }
}
module.exports = { Foreground };
