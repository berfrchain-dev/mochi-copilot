// The optional engine pack: the learning brain host and the long-term memory server.
//
// The copilot runs without it: the JavaScript brain decides and there is no long-term memory.
// When a pack is installed, its Python host and its memory server plug in through two narrow
// contracts (core/brain/host.js speaks JSON lines to the host; core/memory/server.js speaks
// HTTP to the server). The pack lives in ./engine, or wherever JIMO_ENGINE_DIR points, and is
// never part of this repository.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./config.js";

export const ENGINE_DIR = path.resolve(process.env.JIMO_ENGINE_DIR || path.join(ROOT, "engine"));
export const ENGINE_PYTHON_DIR = path.join(ENGINE_DIR, "python");

export const engineInstalled = () => fs.existsSync(ENGINE_DIR);

// A plugin module of the pack (e.g. "memory"), or null when the pack or the module is absent.
// Loaded once; a module that fails to load is reported once and treated as absent.
const cache = new Map();
export function loadEnginePlugin(name, log = console.log) {
  if (cache.has(name)) return cache.get(name);
  const file = path.join(ENGINE_DIR, `${name}.mjs`);
  const loading = fs.existsSync(file)
    ? import(pathToFileURL(file).href).catch(error => { log(`[engine] plugin ${name} failed to load: ${error.message || error}`); return null; })
    : Promise.resolve(null);
  cache.set(name, loading);
  return loading;
}
