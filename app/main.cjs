// The overlay: a small frameless, transparent, always-on-top window in the corner of the
// screen, a tray icon, and the core running underneath it. The window is the same page the
// core serves at http://127.0.0.1:8787/, so the browser is a fallback for any machine.
// CommonJS on purpose: Electron's main process loads this file; the core is ESM and is imported.
const { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, shell, Tray } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Jimo was called Mochi: its window data (positions, the hardscan card, local storage, the OCR cache)
// is copied once from the old folder, which stays as a backup
try {
  const legacy = path.join(app.getPath("appData"), "mochi-copilot"), now = app.getPath("userData");
  if (fs.existsSync(legacy) && !fs.existsSync(now)) { fs.cpSync(legacy, now, { recursive: true }); console.log(`[jimo] window data carried over from ${legacy}`); }
} catch (error) { console.log("[jimo] window data not carried over:", error.message); }
let win = null, tray = null, copilot = null, port = 8787, quitting = false, autoHidden = false;
let followTimer = null, watchdogTimer = null, launcherTimer = null, hostsApi = null;   // hostsApi: core/brain/host.js, to end every brain host on the way out
const stamp = () => new Date().toISOString().slice(11, 19);
process.on("unhandledRejection", e => console.log(stamp(), "[main] unhandled rejection:", String(e?.stack || e).slice(0, 300)));
process.on("uncaughtException", e => console.log(stamp(), "[main] uncaught exception:", String(e?.stack || e).slice(0, 300)));
const sideWins = new Set();   // the chart and other side windows: they hide and show with Jimo
let awaySince = 0, lastGood = 0;   // lastGood: when Axiom / GMGN was last confirmed in front
// free mode: a transparent 460x470 window that lets clicks through except over the sprite, the
// bubble and the palette; it is placed where the owner left it, remembered per site
let freeMode = false, currentSite = null;
const FREE_W = 640, FREE_H = 820;   // room for the bubble and for the history card to grow; the window lets clicks through anyway
const POS_FILE = () => path.join(app.getPath("userData"), "overlay-free-pos.json");
function freePositions() { try { return JSON.parse(fs.readFileSync(POS_FILE(), "utf8")); } catch { return {}; } }
function rememberFreePos(site) {
  if (!win || !freeMode) return;
  const all = freePositions(); const b = win.getBounds(); all[site || "default"] = { x: b.x, y: b.y, w: b.width, h: b.height }; all.default = { ...all[site || "default"] };
  try { fs.writeFileSync(POS_FILE(), JSON.stringify(all)); } catch { /* next time */ }
}
function applyFreePos(site) {
  if (!win) return;
  const all = freePositions(); const saved = all[site || "default"] || all.default;
  // a position saved with another window size keeps its bottom-right corner (where Jimo sits);
  // it is clamped to the display it was saved on (with two monitors, not the one the window is on now)
  const here = screen.getDisplayMatching(win.getBounds()).workArea;
  let x = saved ? saved.x + (saved.w || 520) - FREE_W : here.x + here.width - FREE_W - 4, y = saved ? saved.y + (saved.h || 620) - FREE_H : here.y + here.height - FREE_H - 4;
  const { workArea } = saved ? screen.getDisplayMatching({ x: Math.round(x + FREE_W - 100), y: Math.round(y + FREE_H - 100), width: 100, height: 100 }) : { workArea: here };
  x = Math.max(workArea.x - FREE_W + 120, Math.min(workArea.x + workArea.width - 120, x));
  y = Math.max(workArea.y - FREE_H + 120, Math.min(workArea.y + workArea.height - 120, y));
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: FREE_W, height: FREE_H });
  if (cardWin && cardPrefs().locked) placeCard();
  console.log(stamp(), `[overlay] free window at ${Math.round(x)},${Math.round(y)} (${FREE_W}x${FREE_H}, site ${site || "default"}, visible ${win.isVisible()})`);
}
ipcMain.handle("overlay:free", (e, on) => {
  if (!win) return false;
  freeMode = !!on;
  if (freeMode) { win.setMinimumSize(200, 200); win.setResizable(false); applyFreePos(currentSite); interactiveNow = null; win.setIgnoreMouseEvents(true); watchCursor(); }
  else { clearInterval(hitTimer); hitTimer = null; interactiveNow = null; win.setIgnoreMouseEvents(false); win.setResizable(true); win.setMinimumSize(300, 420); const s = savedSize(); const { workArea } = screen.getDisplayMatching(win.getBounds()); const w = Math.max(300, Math.min(workArea.width - 24, s?.width || 360)), h = Math.max(420, Math.min(workArea.height - 12, s?.height || 560)); win.setBounds({ x: workArea.x + workArea.width - w - 12, y: workArea.y + workArea.height - h - 12, width: w, height: h }); }
  return freeMode;
});
// Clicks pass through the free window except over Jimo, his bubble and his card. Electron's
// mouse forwarding does not reach a transparent always-on-top tool window reliably, so the
// renderer reports the boxes of those pieces (window coordinates) and the main process checks
// the real cursor against them every 60 ms and flips the window between click-through and
// clickable itself.
let interactiveNow = null, hitRects = [], hitTimer = null;
function setInteractive(on) {
  if (!win || !freeMode) return;
  if (interactiveNow === !!on) return;
  interactiveNow = !!on;
  // no { forward: true }: on Windows it installs a system-wide low-level mouse hook that runs on
  // this (main) thread, so every time the main thread is busy (a screen capture, a crop) the
  // whole system's cursor waits for it and stutters. The cursor watch above does the job instead.
  win.setIgnoreMouseEvents(!on);
  console.log(stamp(), `[overlay] ${on ? "clickable (cursor over Jimo)" : "click-through"}`);
}
let hitDebugAt = 0;
function watchCursor() {
  clearInterval(hitTimer);
  let hitTick = 0;
  hitTimer = setInterval(() => {
    if (!win || !freeMode || win.isDestroyed()) return;
    if (copilot?.hibernating && hitTick++ % 4) return;   // asleep: four times slower
    if (!win.isVisible()) { setInteractive(false); return; }
    let p; try { p = screen.getCursorScreenPoint(); } catch { return; }
    const b = win.getBounds(), x = p.x - b.x, y = p.y - b.y;
    const over = x >= 0 && y >= 0 && x <= b.width && y <= b.height && hitRects.some(r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    if (process.env.JIMO_DEBUG_HIT && Date.now() - hitDebugAt > 700) { hitDebugAt = Date.now(); console.log(stamp(), `[hit] cursor ${p.x},${p.y} win ${b.x},${b.y} rel ${x},${y} over=${over} rects ${JSON.stringify(hitRects)}`); }
    setInteractive(over);
  }, 60);
}
ipcMain.on("overlay:hits", (e, rects) => { hitRects = Array.isArray(rects) ? rects.filter(r => r && r.w > 0 && r.h > 0).slice(0, 12) : []; });
ipcMain.handle("overlay:interactive", (e, on) => { setInteractive(!!on); return !!on; });
ipcMain.handle("overlay:move-by", (e, dx, dy) => { if (!win) return null; const b = win.getBounds(); win.setPosition(b.x + Math.round(dx), b.y + Math.round(dy)); if (cardWin && cardPrefs().locked) placeCard(); return true; });
ipcMain.handle("overlay:moved", () => { rememberFreePos(currentSite); return true; });

// ---- the hardscan card: its own window, dragged by its header, resized from its corner.
// Locked (the default) it keeps its place relative to Jimo and moves with him; free, it stays
// where the owner put it on the screen. Both are remembered.
let cardWin = null, cardData = null, cardPlacing = false;
const CARD_FILE = () => path.join(app.getPath("userData"), "hardscan-card.json");
const CARD_DEFAULT = { locked: true, dx: 20, dy: 330, x: null, y: null, w: 320, h: 400, freeW: FREE_W, freeH: FREE_H };
// the locked offset is taken from the window's top-left; when Jimo's window changes size, the
// offset follows its bottom-right (where Jimo sits) so a locked card stays where it was
function cardPrefs() {
  let p; try { p = JSON.parse(fs.readFileSync(CARD_FILE(), "utf8")); } catch { return { ...CARD_DEFAULT }; }
  const fw = p.freeW || 520, fh = p.freeH || 620;
  if (p.dx != null && fw !== FREE_W) p.dx += FREE_W - fw;
  if (p.dy != null && fh !== FREE_H) p.dy += FREE_H - fh;
  return { ...CARD_DEFAULT, ...p, freeW: FREE_W, freeH: FREE_H };
}
function saveCardPrefs(p) { try { fs.writeFileSync(CARD_FILE(), JSON.stringify(p)); } catch { /* next time */ } }
function placeCard() {
  if (!cardWin || cardWin.isDestroyed() || !win) return;
  const p = cardPrefs(), b = win.getBounds();
  let x = p.locked || p.x == null ? b.x + p.dx : p.x, y = p.locked || p.y == null ? b.y + p.dy : p.y;
  const { workArea } = screen.getDisplayMatching({ x, y, width: p.w, height: p.h });
  x = Math.max(workArea.x - p.w + 80, Math.min(workArea.x + workArea.width - 80, x));
  y = Math.max(workArea.y, Math.min(workArea.y + workArea.height - 60, y));
  cardPlacing = true; cardWin.setBounds({ x: Math.round(x), y: Math.round(y), width: p.w, height: p.h }); setTimeout(() => { cardPlacing = false; }, 120);
}
function ensureCard() {
  if (cardWin && !cardWin.isDestroyed()) return cardWin;
  const p = cardPrefs();
  cardWin = new BrowserWindow({ width: p.w, height: p.h, show: false, frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, type: "toolbar", webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false } });
  cardWin.setAlwaysOnTop(true, "screen-saver");
  cardWin.loadURL(`http://127.0.0.1:${port}/card.html`);
  cardWin.webContents.on("did-finish-load", () => { if (cardData && cardWin) cardWin.webContents.send("card:data", cardData); });
  // dragged by the owner: locked, the new place is remembered relative to Jimo; free, as is
  cardWin.on("moved", () => {
    if (cardPlacing || !cardWin || !win) return;
    const p2 = cardPrefs(), c = cardWin.getBounds(), b = win.getBounds();
    if (p2.locked) { p2.dx = c.x - b.x; p2.dy = c.y - b.y; } else { p2.x = c.x; p2.y = c.y; }
    saveCardPrefs(p2);
  });
  cardWin.on("closed", () => { sideWins.delete(cardWin); cardWin = null; cardData = null; if (win && !win.isDestroyed()) win.webContents.send("card:closed"); });
  sideWins.add(cardWin);
  placeCard();
  return cardWin;
}
ipcMain.on("card:show", (e, data) => {
  cardData = data;
  if (!cardWin) console.log(stamp(), `[card] hardscan card for $${data?.symbol || "?"}`);
  const c = ensureCard();
  if (!c.webContents.isLoading()) c.webContents.send("card:data", data);
  if (win?.isVisible() && !c.isVisible()) c.showInactive();
});
ipcMain.on("card:hide", () => { cardData = null; if (cardWin && !cardWin.isDestroyed()) cardWin.close(); });
ipcMain.handle("card:state", () => cardPrefs());
ipcMain.handle("card:lock", (e, on) => {
  const p = cardPrefs(); p.locked = !!on;
  if (cardWin && win) { const c = cardWin.getBounds(), b = win.getBounds(); if (p.locked) { p.dx = c.x - b.x; p.dy = c.y - b.y; } else { p.x = c.x; p.y = c.y; } }
  saveCardPrefs(p); return p;
});
ipcMain.handle("card:resize-by", (e, dw, dh) => {
  if (!cardWin) return null;
  const [w, h] = cardWin.getSize(), nw = Math.max(260, Math.min(900, Math.round(w + dw))), nh = Math.max(200, Math.min(1000, Math.round(h + dh)));
  cardPlacing = true; cardWin.setSize(nw, nh); setTimeout(() => { cardPlacing = false; }, 120);
  const p = cardPrefs(); p.w = nw; p.h = nh; saveCardPrefs(p); return [nw, nh];
});
ipcMain.handle("card:close", () => { if (cardWin && !cardWin.isDestroyed()) cardWin.close(); return true; });
ipcMain.handle("overlay:copy", (e, text) => { const t = String(text || "").slice(0, 2000); if (!t) return false; require("electron").clipboard.writeText(t); return true; });
ipcMain.handle("overlay:open", (e, url) => { const u = String(url || ""); if (!/^https:\/\/([a-z0-9-]+\.)?(axiom\.trade|gmgn\.ai|padre\.gg|solscan\.io|dexscreener\.com)\//i.test(u)) return false; shell.openExternal(u); return true; });

async function startCore() {
  const { Copilot } = await import(pathToFileURL(path.join(__dirname, "..", "core", "index.js")).href);
  const { CONFIG } = await import(pathToFileURL(path.join(__dirname, "..", "core", "config.js")).href);
  port = CONFIG.port;
  hostsApi = await import(pathToFileURL(path.join(__dirname, "..", "core", "brain", "host.js")).href);
  copilot = new Copilot();
  // a token picture sent to a model is shrunk first: a 1254 px PNG costs ten times the text
  copilot.shrinkImage = (buf, width = 384) => { const img = nativeImage.createFromBuffer(buf); if (img.isEmpty()) return null; const { width: w } = img.getSize(); return (w > width ? img.resize({ width }) : img).toJPEG(80); };
  await copilot.start();
  // desktop eyes: the screen around the mouse and the clipboard, no extension needed
  const { Eyes } = require("./eyes.cjs");
  copilot.eyes = new Eyes(copilot, (...a) => console.log(new Date().toISOString().slice(11, 19), ...a));
  await copilot.eyes.start();
  // "hide when Axiom / GMGN / Padre is not in front": the window follows the window in front
  // autoHidden: hidden by this rule (comes back by itself). A hide by the ✕ or the tray is
  // the owner's choice and stays until the tray shows the window again.
  followTimer = setInterval(() => {
    if (!win || !copilot) return;
    try { follow(); } catch (error) { console.log(new Date().toISOString().slice(11, 19), "[overlay] rule failed:", error.message); }
  }, 400);
  // the watchdog: once a minute, says in the log when a part of Jimo went quiet
  watchdogTimer = setInterval(() => {
    if (!copilot) return;
    const fg = copilot.eyes?.foreground;
    if (fg && !fg.fresh) console.log(stamp(), `[watchdog] foreground watcher not fresh (proc ${fg.proc ? "alive" : "dead"}, last ${Math.round((Date.now() - fg.at) / 1000)}s ago)`);
    if (copilot.eyes && copilot.eyes.busy && Date.now() - (copilot.eyes.lastOcrAt || 0) > 60000) { console.log(stamp(), "[watchdog] eyes stuck busy, released"); copilot.eyes.busy = false; }
    if (copilot.brain?.kind === "engine" && copilot.brain.proc === null && !copilot.brain.booting) console.log(stamp(), "[watchdog] brain host is down; it restarts on the next thought");
  }, 60000);
}

// the rule that keeps Jimo on screen only with Axiom / GMGN in front
function follow() {
  {
    const fg = copilot.eyes.foreground, site = fg.site();
    // Fail-closed: Jimo is on screen only while a browser on Axiom / GMGN is confirmed in
    // front. The desktop, the alt-tab switcher, an empty title, a dead watcher, any other
    // program: all count as away. Our own windows (a click on Jimo, the chart) keep it only
    // while Axiom / GMGN was in front moments ago, so a click cannot make it vanish and the
    // window cannot linger once the owner has really left. Away has to last 0.8 s before
    // anything hides, so a focus change in flight does not flicker.
    const now = Date.now();
    const onSite = site === "axiom" || site === "gmgn" || site === "padre";
    if (onSite) { lastGood = now; if (site !== currentSite) { currentSite = site; if (freeMode) applyFreePos(site); } }
    // ours: by the process in front, never by a title (an editor showing a file named Jimo is not us)
    const ours = fg.process === "electron" || fg.process === "jimo";
    const present = onSite || (ours && now - lastGood < 60000);
    const away = copilot.settings.get("hideWhenAway") && !present;   // rule off: always shown
    const sides = [...sideWins].filter(s => !s.isDestroyed());
    if (away) { awaySince ||= now; if (now - awaySince >= 800 && win.isVisible()) { win.hide(); for (const s of sides) s.hide(); autoHidden = true; console.log(new Date().toISOString().slice(11, 19), `[overlay] hidden (in front: ${fg.process || "?"} · ${(fg.title || "").slice(0, 40)})`); } }
    else { awaySince = 0; if (autoHidden) { win.showInactive(); for (const s of sides) s.showInactive(); autoHidden = false; console.log(new Date().toISOString().slice(11, 19), `[overlay] back (${site})`); } }
    const onTop = !!copilot.settings.get("alwaysOnTop");
    if (win.isAlwaysOnTop() !== onTop) win.setAlwaysOnTop(onTop, "screen-saver");
  }
}

// the window's size, as the owner left it (dragged from the grip in the corner)
const SIZE_FILE = () => path.join(app.getPath("userData"), "overlay-size.json");
function savedSize() { try { return JSON.parse(fs.readFileSync(SIZE_FILE(), "utf8")); } catch { return null; } }
function rememberSize() { if (!win || miniFrom || freeMode) return; try { const [width, height] = win.getSize(); fs.writeFileSync(SIZE_FILE(), JSON.stringify({ width, height })); } catch { /* next time */ } }
ipcMain.handle("overlay:resize-by", (e, dw, dh) => {
  if (!win || freeMode) return null;
  const { workArea } = screen.getDisplayMatching(win.getBounds());
  const [cw, ch] = win.getSize();
  const width = Math.max(300, Math.min(workArea.width - 24, Math.round(cw + dw))), height = Math.max(420, Math.min(workArea.height - 12, Math.round(ch + dh)));
  win.setSize(width, height);
  const b = win.getBounds();   // keep it on the screen
  const x = Math.min(b.x, workArea.x + workArea.width - width), y = Math.min(b.y, workArea.y + workArea.height - height);
  if (x !== b.x || y !== b.y) win.setPosition(Math.max(workArea.x, x), Math.max(workArea.y, y));
  rememberSize();
  return [width, height];
});

// mini: the window becomes a bar the height of its header; its size comes back on restore
let miniFrom = null;
ipcMain.handle("overlay:mini", (e, on) => {
  if (!win) return null;
  if (on) { if (!miniFrom) miniFrom = win.getSize(); win.setMinimumSize(300, 40); win.setSize(miniFrom[0], 40); return true; }
  win.setMinimumSize(300, 420); if (miniFrom) win.setSize(miniFrom[0], miniFrom[1]); miniFrom = null; return false;
});

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const saved = savedSize();
  const w = Math.max(300, Math.min(workArea.width - 24, saved?.width || 360)), h = Math.max(420, Math.min(workArea.height - 12, saved?.height || Math.max(480, Math.min(680, workArea.height - 24))));
  win = new BrowserWindow({
    width: w, height: h, x: workArea.x + workArea.width - w - 12, y: workArea.y + workArea.height - h - 12,
    frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: true, hasShadow: false,
    minWidth: 300, minHeight: 420, type: "toolbar",   // a tool window: never in the alt-tab list
    show: false,                                       // shown by the rule below, only with Axiom / GMGN in front
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  autoHidden = true;   // born hidden: the rule shows it the moment Axiom / GMGN is in front (or at once when the rule is off)
  win.loadURL(`http://127.0.0.1:${port}/?overlay=1`);
  // the page's own errors reach the log (a broken module in the overlay is otherwise silent)
  win.webContents.on("console-message", (e, level, message, line, source) => { if (level >= 2) console.log(stamp(), `[page] ${String(message).slice(0, 200)} (${String(source || "").split("/").pop()}:${line})`); });
  // Jimo's own pages (the volume chart) open as side windows next to it; anything else goes
  // to the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${port}/chart/`)) {
      // the side with room: Jimo on the right half of the screen puts the chart on its left,
      // Jimo on the left half puts it on its right; the chart never covers Jimo
      const b = win.getBounds(), w = 560, h = 440;
      const { workArea } = screen.getDisplayMatching(b);
      const jimoCenter = b.x + b.width / 2, onRight = jimoCenter > workArea.x + workArea.width / 2;
      let x = onRight ? b.x - w - 10 : b.x + b.width + 10;
      if (x < workArea.x) x = b.x + b.width + 10;                                   // no room on the left after all
      if (x + w > workArea.x + workArea.width) x = Math.max(workArea.x, b.x - w - 10); // nor on the right
      const y = Math.max(workArea.y, Math.min(b.y, workArea.y + workArea.height - h));
      return { action: "allow", overrideBrowserWindowOptions: { width: w, height: h, x, y, minWidth: 340, minHeight: 280, type: "toolbar", frame: false, transparent: true, alwaysOnTop: !!copilot?.settings.get("alwaysOnTop"), skipTaskbar: true, resizable: true, hasShadow: false, webPreferences: { contextIsolation: true, nodeIntegration: false } } };
    }
    shell.openExternal(url); return { action: "deny" };
  });
  win.webContents.on("did-create-window", child => { sideWins.add(child); child.on("closed", () => sideWins.delete(child)); if (win.isAlwaysOnTop()) child.setAlwaysOnTop(true, "screen-saver"); });
  // the ✕ hides; the window only dies with the app (the tray icon brings it back)
  win.on("close", e => { if (!quitting) { e.preventDefault(); win.hide(); autoHidden = false; } });
  win.on("closed", () => { win = null; });
  win.on("session-end", () => quitJimo("Windows is logging off or shutting down"));   // Windows only: the last chance to save
}

function createTray() {
  // Jimo himself in the tray (the desktop icon's picture), the old 16 px icon as a fallback
  const big = nativeImage.createFromPath(path.join(__dirname, "jimo-256.png"));
  const icon = big.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, "icon.png")) : big.resize({ width: 16, height: 16, quality: "best" });
  tray = new Tray(icon);
  tray.setToolTip("Jimo copilot");
  const menu = Menu.buildFromTemplate([
    { label: "Show / hide", click: () => { if (!win) createWindow(); else if (win.isVisible()) win.hide(); else { win.show(); autoHidden = false; } } },
    { label: "Hide outside Axiom / GMGN", type: "checkbox", checked: !!copilot?.settings.get("hideWhenAway"), click: item => copilot?.settings.set("hideWhenAway", item.checked) },
    { label: "Open in browser", click: () => shell.openExternal(`http://127.0.0.1:${port}/`) },
    { label: "Extension folder", click: () => shell.openPath(path.join(__dirname, "..", "extension")) },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => { if (!win) createWindow(); else if (win.isVisible()) win.hide(); else { win.show(); autoHidden = false; } });
}

// one Jimo at a time: a second launch wakes the first one's window instead of fighting for the port
if (!app.requestSingleInstanceLock()) { console.log(stamp(), "[main] Jimo is already running; this copy exits"); app.quit(); }
app.on("second-instance", () => { if (win) { win.show(); autoHidden = false; } });
// a main thread that stalls makes everything late (the cursor watch, the overlay, the IPC):
// stalls over 200 ms are logged, at most one line per 10 s, with what the eyes were doing
let lagBeat = Date.now(), lagLoggedAt = 0;
setInterval(() => {
  const now = Date.now(), lag = now - lagBeat - 100; lagBeat = now;
  if (lag > 200 && now - lagLoggedAt > 10000) { lagLoggedAt = now; console.log(stamp(), `[lag] main thread stalled ${lag} ms`); }
}, 100).unref?.();
app.whenReady().then(async () => {
  for (const d of screen.getAllDisplays()) console.log(stamp(), `[display] ${d.id} bounds ${d.bounds.x},${d.bounds.y} ${d.bounds.width}x${d.bounds.height} scale ${d.scaleFactor}${d.id === screen.getPrimaryDisplay().id ? " (primary)" : ""}`);
  try { await startCore(); } catch (error) { console.error("core failed:", error); app.quit(); return; }
  createWindow();
  createTray();
});
app.on("window-all-closed", () => { /* lives in the tray */ });

// ---- quitting: one idempotent sequence for every way out (the tray's Quit, a signal, Windows
// logging off, the launcher gone, a second copy, a core that failed to start). Nothing respawns
// once it began (the brain host, the foreground watcher); what is worth keeping is saved within
// short deadlines (Copilot.stop); every child is then ended by tree and the app exits. Past
// HARD_MS whatever is still running is killed and Jimo exits anyway: a quit never hangs.
// The ✕ and the on/off switch are not ways out: the ✕ hides, off hibernates (Jimo stays in the tray).
const HARD_MS = 6000;
let shutdown = null;
function quitJimo(why) {
  if (shutdown) return shutdown;
  quitting = true;
  console.log(stamp(), `[main] quitting (${why}): saving, then ending every process Jimo started`);
  const c = copilot; copilot = null;   // the overlay rule, the watchdog and the tray stop touching the core
  for (const t of [followTimer, watchdogTimer, launcherTimer, hitTimer]) clearInterval(t);
  let done = false;
  const finish = (code, how) => {
    if (done) return; done = true; clearTimeout(hard);
    try { c?.eyes?.stop(); } catch { /* ended already */ }
    try { hostsApi?.endAllHosts(); } catch { /* ended already */ }   // a duel guest, a host still booting, one the deadline left behind
    try { tray?.destroy(); } catch { /* gone */ }
    console.log(stamp(), `[main] ${how}; bye`);
    app.exit(code);   // closes every window (the overlay, the chart, the card) without asking
  };
  const hard = setTimeout(() => finish(1, `shutdown passed ${HARD_MS / 1000} s: what was left was killed`), HARD_MS);
  shutdown = (async () => { try { c?.eyes?.stop(); await c?.stop(); } catch (error) { console.log(stamp(), "[main] shutdown step failed:", String(error?.message || error).slice(0, 200)); } })()
    .finally(() => finish(0, "saved and closed"));
  return shutdown;
}
app.on("before-quit", e => { e.preventDefault(); quitJimo("quit"); });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(sig, () => quitJimo(sig));
// the launcher (scripts/start.mjs) killed outright cannot say so: its pid is watched, and Jimo
// leaves with it instead of living on, orphaned, with nobody to close it
const LAUNCHER = Number(process.env.JIMO_LAUNCHER_PID) || 0;
if (LAUNCHER) {
  launcherTimer = setInterval(() => { try { process.kill(LAUNCHER, 0); } catch (e) { if (e.code === "ESRCH") quitJimo("the launcher is gone"); } }, 3000);
  launcherTimer.unref?.();
}
