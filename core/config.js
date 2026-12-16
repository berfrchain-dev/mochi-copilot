// Configuration: .env at the project root (parsed here, no dependency), then the environment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[key] = value;   // .env wins over the machine's environment: a stale key there must not shadow it
  }
}
loadDotEnv();
// Jimo was called Mochi: a MOCHI_* setting (in .env or the machine) still counts as its JIMO_* name
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("MOCHI_") && process.env[`JIMO_${k.slice(6)}`] === undefined) process.env[`JIMO_${k.slice(6)}`] = v;

const env = process.env;
const flag = (name, fallback) => (env[name] == null ? fallback : !/^(0|false|no|off)$/i.test(env[name]));
const home = env.JIMO_HOME ? env.JIMO_HOME.replace(/^~/, os.homedir()) : path.join(os.homedir(), ".jimo-copilot");

export const CONFIG = {
  port: Number(env.JIMO_PORT) || 8787,
  dataDir: home,
  rpc: env.SOLANA_RPC || "https://api.mainnet-beta.solana.com",
  wallet: env.WALLET_ADDRESS || null,
  brain: (env.JIMO_BRAIN || "auto").toLowerCase(),
  python: env.JIMO_PYTHON || null,
  githubToken: env.GITHUB_TOKEN || null,
  // GMGN OpenAPI key (gmgn.ai/ai/generateapi): wallet tags (smart money, KOL, sniper, bundler, insider) for the wallet book
  gmgnKey: env.GMGN_API_KEY || null,
  // Off by default: Jimo looks only at what is on your screen (the Pulse / new pairs page,
  // read by the extension). Turn a feed on to pre-warm verdicts for every launch instead.
  feeds: {
    pumpportal: flag("FEED_PUMPPORTAL", false),
    dexscreener: flag("FEED_DEXSCREENER", false),
  },
  // scan every row the Pulse shows (noisy) instead of only the card under your mouse
  passiveScan: flag("JIMO_PASSIVE_SCAN", false),
  // how far after a verdict the market is asked whether Jimo was right (minutes)
  // nano caps live and die in minutes: the grade comes at 1, 3 and 10 minutes
  outcomeHorizons: (env.JIMO_HORIZONS || "1,3,10,30,60").split(",").map(Number).filter(n => n > 0),
  // how many tokens are analysed at once; the rest wait in the queue, newest first
  concurrency: 4,
  // time budgets per stage (ms): stage 1 is chain + market, stage 2 is OSINT
  budgets: { stage1: 1500, stage2: 6500, dev: 1500, chain: 6000, rug: 2500 },
};

// the data of the Mochi days (~/.mochi-copilot) is copied once into Jimo's folder; the old one stays as a backup
{
  const legacy = path.join(os.homedir(), ".mochi-copilot");
  if (!env.JIMO_HOME && !fs.existsSync(CONFIG.dataDir) && fs.existsSync(legacy)) {
    try { fs.cpSync(legacy, CONFIG.dataDir, { recursive: true }); console.log(`[jimo] data carried over from ${legacy} (kept there as a backup)`); }
    catch (error) { console.log(`[jimo] could not carry the data over from ${legacy}: ${error.message}`); }
  }
}
fs.mkdirSync(CONFIG.dataDir, { recursive: true });
