// Captures real scan records (live network, needs the brain) as fixtures for the characterization
// tests. Usage: node tests/capture-fixtures.mjs [count]. Writes tests/fixtures/records/<symbol>.json
import os from "node:os"; import fs from "node:fs"; import path from "node:path";
process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-capture-"));
const { createBrain } = await import("../core/brain/index.js");
const { Scanner } = await import("../core/scan/pipeline.js");
const { dexscreener } = await import("../core/scan/market.js");
const { World } = await import("../core/life/index.js");
const count = Number(process.argv[2]) || 3;
const brain = await createBrain(() => {});
const life = new World({ emit: () => {}, log: () => {} });
life.attach(brain);
const scanner = new Scanner({ brain, life, emit: () => {}, log: console.log, settings: { inMode: () => true, get: () => true } });
const list = await dexscreener.getJson(dexscreener.DEX + "/token-profiles/latest/v1", 8000);
const picks = (list || []).filter(x => x.chainId === "solana").slice(0, count);
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const out = path.join(here, "fixtures", "records");
fs.mkdirSync(out, { recursive: true });
const SKIP = new Set(["at", "ms", "sinceStartMs", "brainMs", "entryPrev", "obs", "createdAt", "fetchedAt"]);
const strip = (v) => {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) { if (SKIP.has(k)) continue; o[k] = strip(x); } return o; }
  return v;
};
for (const p of picks) {
  const record = scanner.submit({ mint: p.tokenAddress, feed: "axiom", description: p.description }, { priority: 4 });
  if (!record) continue;
  const t0 = Date.now();
  while (!record.done && Date.now() - t0 < 45000) await new Promise(r => setTimeout(r, 300));
  if (!record.done) { console.log("timeout", p.tokenAddress); continue; }
  if (record.market?.ok && record.market.ageSeconds == null) record.market.ageSeconds = 3600;
  const name = `${(record.token.symbol || "token").replace(/[^A-Za-z0-9]/g, "")}-${record.token.mint.slice(0, 6)}.json`;
  fs.writeFileSync(path.join(out, name), JSON.stringify(strip(record), null, 1));
  console.log("saved", name, record.verdict?.label, "chain", record.chain?.ok, "market", record.market?.ok, "jup", record.jup?.ok);
}
await brain.close(); process.exit(0);
