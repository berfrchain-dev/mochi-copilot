// The golden rule, tested: Jimo reads nothing from the screen unless the window in front is a
// browser on Axiom or GMGN. Fake foreground states drive the real eyes with Electron stubbed,
// and any read (screen capture, clipboard, address or title parsing) outside those sites fails
// the run. Usage: node scripts/test-golden-rule.cjs
const Module = require("node:module");
const path = require("node:path");

// Electron and Tesseract are not loadable in plain Node: stub them, and count what the eyes touch
const touched = { cursor: 0, clipboard: 0, capture: 0 };
const stubs = {
  electron: {
    clipboard: { readText() { touched.clipboard++; return ""; } },
    screen: { getCursorScreenPoint() { touched.cursor++; return { x: 10, y: 10 }; }, getDisplayNearestPoint() { return { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }; } },
    desktopCapturer: { async getSources() { touched.capture++; return []; } },
    app: { getPath() { return __dirname; } },
  },
  "tesseract.js": { async createWorker() { return { async setParameters() {}, async recognize() { return { data: { text: "" } }; }, async terminate() {} }; } },
};
const load = Module._load;
Module._load = function (request, ...rest) { return stubs[request] || load.call(this, request, ...rest); };

const { Foreground } = require(path.join(__dirname, "..", "app", "foreground.cjs"));
const { Eyes } = require(path.join(__dirname, "..", "app", "eyes.cjs"));

let failures = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`); if (!ok) failures++; };

// --- the presence rule: which window counts as Axiom / GMGN
const fg = new Foreground(() => {}); fg.supported = true; fg.proc = {}; fg.at = Date.now();
const site = (process_, title, url) => { fg.process = process_; fg.title = title; fg.url = url; fg.at = Date.now(); return fg.site(); };
check("Axiom in a browser", site("chrome", "PEPE ↑ $35K | Axiom SOL - Google Chrome", "axiom.trade/meme/abc") === "axiom");
check("GMGN in a browser", site("chrome", "PEPE | GMGN", "gmgn.ai/sol/token/abc") === "gmgn");
check("Axiom title, no address read", site("brave", "Axiom SOL | Pulse", "") === "axiom");
check("Padre in a browser (address bar)", site("chrome", "Terminal | Your Edge in Memecoin Trading", "trade.padre.gg/trenches") === "padre");
check("Padre token page by address", site("chrome", "$CAPY $42.1K | Terminal", "trade.padre.gg/trade/solana/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr") === "padre");
check("Padre title, no address read", site("chrome", "Terminal | Your Edge in Memecoin Trading - Google Chrome", "") === "padre");
check("a browser tab merely titled Terminal", site("chrome", "Terminal - Google Chrome", "") === null);
check("VS Code terminal titled Terminal", site("code", "Terminal | Your Edge in Memecoin Trading", "") === null);
check("another site titled like Padre", site("chrome", "Terminal | Your Edge in Memecoin Trading", "notpadre.com/trenches") === null);
check("YouTube with 'Axiom' in the title", site("chrome", "Axiom trading tutorial - YouTube", "youtube.com/watch?v=1") === null);
check("another site, title says Axiom", site("chrome", "Axiom SOL | Pulse", "notaxiom.com/pulse") === null);
check("VS Code with 'Axiom' in the title", site("code", "axiom.trade - Visual Studio Code", "") === null);
check("Discord", site("discord", "#trenches - Discord", "") === null);
check("hidden / empty window", site("", "", "") === null);
fg.at = Date.now() - 10000;
check("stale report (watcher silent 10 s)", fg.site() === null);
fg.at = Date.now();

// --- the eyes: nothing runs without a site
const events = [];
const copilot = {
  hibernating: false,
  settings: { get: () => true },
  catalog: { lookup: () => null, async search() { return null; } },
  focus: { clear() {}, name() {} },
  world: { say() {} },
  emit() {},
  async onScreenEvent(e) { events.push(e); return null; },
};
const eyes = new Eyes(copilot, () => {});
eyes.enabled = { ocr: true, clipboard: true };
eyes.extensionActive = () => false;
let reads = 0;
eyes.readAround = async () => { reads++; };
eyes.foreground = fg;
const tickWith = async (process_, title, url, n = 6) => { site(process_, title, url); for (let i = 0; i < n; i++) { await eyes.tick(); await new Promise(r => setTimeout(r, 130)); } };

const before = () => ({ ...touched, reads, events: events.length });
const same = (a, b) => a.cursor === b.cursor && a.clipboard === b.clipboard && a.capture === b.capture && a.reads === b.reads && a.events === b.events;

let b = before(); await0();
async function await0() {}
(async () => {
  b = before(); await tickWith("chrome", "Axiom trading tutorial - YouTube", "youtube.com/watch?v=1");
  check("eyes idle on YouTube (title says Axiom)", same(b, before()), JSON.stringify(before()));
  b = before(); await tickWith("code", "Jimo trader copilot - Visual Studio Code", "");
  check("eyes idle on VS Code", same(b, before()));
  b = before(); await tickWith("chrome", "Axiom SOL | Pulse", "notaxiom.com/pulse");
  check("eyes idle on a look-alike site", same(b, before()));
  b = before(); await tickWith("", "", "");
  check("eyes idle with no window", same(b, before()));
  copilot.hibernating = true;
  b = before(); await tickWith("chrome", "PEPE ↑ $35K | Axiom SOL - Google Chrome", "axiom.trade/meme/5xYdq3uDkGQFxLNzqHnQzS1nbScXcJhfX2LbwEaw5xvq");
  check("eyes shut on Axiom while hibernating", same(b, before()));
  copilot.hibernating = false;
  b = before(); await tickWith("chrome", "PEPE ↑ $35K | Axiom SOL - Google Chrome", "axiom.trade/meme/5xYdq3uDkGQFxLNzqHnQzS1nbScXcJhfX2LbwEaw5xvq");
  const a = before();
  check("eyes open on Axiom: the page is locked from the address", a.events > b.events && events.some(e => e.type === "token_page" && e.source === "url"));
  check("eyes open on Axiom: the clipboard is read", a.clipboard > b.clipboard);
  console.log(failures ? `\n${failures} failure(s): the golden rule is broken` : "\nall good: nothing is read outside Axiom / GMGN");
  process.exit(failures ? 1 : 0);
})();
