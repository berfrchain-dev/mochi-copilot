// The eyes' pure parsers (page from url, ticker from title, card from OCR lines) frozen against a golden file.
const Module = require("node:module"); const path = require("node:path"); const fs = require("node:fs");
const stubs = {
  electron: {
    clipboard: { readText() { return ""; } },
    screen: { getCursorScreenPoint() { return { x: 0, y: 0 }; }, getDisplayNearestPoint() { return { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }; } },
    desktopCapturer: { async getSources() { return []; } },
    app: { getPath() { return __dirname; } },
  },
  "tesseract.js": { async createWorker() { return { async setParameters() {}, async recognize() { return { data: { text: "" } }; }, async terminate() {} }; } },
};
const load = Module._load; Module._load = function (request, ...rest) { return stubs[request] || load.call(this, request, ...rest); };
const { Eyes } = require(path.join(__dirname, "..", "app", "eyes.cjs"));
const goldenFile = path.join(__dirname, "fixtures", "golden-eyes.json");
const update = !!process.env.UPDATE_GOLDEN;
const golden = fs.existsSync(goldenFile) ? JSON.parse(fs.readFileSync(goldenFile, "utf8")) : {};
const next = {}; let failures = 0, checks = 0;
const snap = (name, value) => {
  checks++; next[name] = value === undefined ? null : value;
  if (update || !(name in golden)) return;
  const a = JSON.stringify(next[name]), b = JSON.stringify(golden[name]);
  if (a !== b) { failures++; console.log(`FAIL ${name}\n  now:    ${a}\n  golden: ${b}`); }
};
const urls = [
  ["axiom.trade/meme/5xYdq3uDkGQFxLNzqHnQzS1nbScXcJhfX2LbwEaw5xvq", "axiom"], ["https://axiom.trade/pulse", "axiom"],
  ["gmgn.ai/sol/token/abc_7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", "gmgn"], ["https://gmgn.ai/sol/token/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", "gmgn"],
  ["gmgn.ai/?chain=sol", "gmgn"], ["youtube.com/watch?v=1", "axiom"],
  ["https://axiom.trade/t/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", "axiom"], ["axiom.trade/pulse", "axiom"], ["https://axiom.trade/discover/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr?tab=x", "axiom"],
  ["https://trade.padre.gg/trade/solana/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", "padre"], ["trade.padre.gg/trenches", "padre"], ["https://trade.padre.gg/token/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr?ref=x", "padre"],
];
for (const [u, site] of urls) snap(`pageInUrl.${u}`, Eyes.pageInUrl(u, site));
const titles = [["PEPE ↑ $35K | Axiom SOL - Google Chrome", "axiom"], ["Pulse | Axiom SOL", "axiom"], ["$CAPY 42.1K | Axiom", "axiom"], ["PEPE | GMGN", "gmgn"], ["GMGN - Sol Meme", "gmgn"], ["Axiom SOL | Pulse - Brave", "axiom"], ["$CAPY $42.1K | Terminal", "padre"], ["CAPY | Padre", "padre"], ["Terminal | Your Edge in Memecoin Trading", "padre"]];
for (const [t, site] of titles) snap(`tickerIn.${t}`, Eyes.tickerIn(t, site));
const W = (text, x0, x1) => ({ text, x0, x1 });
const L = (y0, y1, words) => ({ y0, y1, words });
const lines = [
  L(100, 120, [W("CAPY", 100, 140), W("Chill", 150, 190), W("Capy", 195, 235), W("V", 400, 410), W("$9.2K", 415, 460), W("MC", 470, 490), W("$42.1K", 495, 550)]),
  L(130, 150, [W("2m", 100, 120), W("TX", 130, 150), W("420", 155, 180)]),
  L(200, 220, [W("ELON", 100, 140), W("Elon", 150, 190), W("2.0", 195, 225), W("V", 400, 410), W("$400", 415, 450), W("MC", 470, 490), W("$8.9K", 495, 540)]),
  L(230, 250, [W("12s", 100, 125)]),
];
snap("pickCard.near-capy", Eyes.pickCard(lines, 160, 110)); snap("pickCard.capy-on-amounts", Eyes.pickCard(lines, 500, 112)); snap("pickCard.near-elon", Eyes.pickCard(lines, 160, 212)); snap("pickCard.far", Eyes.pickCard(lines, 900, 900));
snap("cardFrom.capy", Eyes.cardFrom([W("CAPY", 100, 140), W("Chill", 150, 190), W("Capy", 195, 235)], [W("V", 400, 410), W("$9.2K", 415, 460), W("MC", 470, 490), W("$42.1K", 495, 550)]));
snap("cardFrom.ca", Eyes.cardFrom([W("PEPE", 100, 140), W("7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", 150, 400)], [W("MC", 470, 490), W("$1.2M", 495, 550)]));
snap("cardFrom.tiny", Eyes.cardFrom([W("x", 100, 110)], [W("$5", 400, 420)]));
if (update || !fs.existsSync(goldenFile)) { fs.writeFileSync(goldenFile, JSON.stringify(next, null, 1)); console.log(`golden written: ${Object.keys(next).length} snapshots`); }
console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nall ${checks} checks passed`);
process.exit(failures ? 1 : 0);
