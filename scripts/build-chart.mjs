// Bundles the React + Recharts chart window into app/renderer/chart/chart.bundle.js.
// Runs on `npm run build:chart` and automatically from `npm start` when the source is newer.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(ROOT, "app", "chart", "chart.tsx");
const out = path.join(ROOT, "app", "renderer", "chart", "chart.bundle.js");

export async function buildChart({ force = false } = {}) {
  const fresh = !force && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(entry).mtimeMs;
  if (fresh) return false;
  await build({ entryPoints: [entry], bundle: true, outfile: out, format: "iife", target: ["chrome120"], minify: true, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "warning" });
  return true;
}

if (process.argv[1] && /build-chart\.mjs$/.test(process.argv[1])) {
  const built = await buildChart({ force: true });
  console.log(built ? `chart bundle written: ${path.relative(ROOT, out)} (${Math.round(fs.statSync(out).size / 1024)} KB)` : "chart bundle up to date");
}
