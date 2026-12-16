// One way to keep a JSON file: read it with a fallback, write it atomically (tmp + rename, so
// a crash or a busy antivirus never leaves half a file), and quarantine a corrupt file instead
// of silently starting over. Losing wallets.json or ai-spend.json by resetting them to empty
// is worse than refusing: a reset bypasses the budget guard and forgets every label.
import fs from "node:fs";
import path from "node:path";

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(stamp(), "[store]", ...a);

// Reads a JSON file. Missing file: the fallback, quietly. Corrupt file: moved aside as
// <file>.corrupt-<time>, logged loudly, then the fallback. `fallback` may be a function.
export function readJson(file, fallback = null) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") log(`cannot read ${path.basename(file)}: ${error.message}`); return typeof fallback === "function" ? fallback() : fallback; }
  try { return JSON.parse(text); }
  catch (error) {
    const aside = `${file}.corrupt-${Date.now()}`;
    try { fs.renameSync(file, aside); } catch { /* leave it in place */ }
    log(`${path.basename(file)} is corrupt (${error.message}); moved to ${path.basename(aside)}; starting from the fallback`);
    return typeof fallback === "function" ? fallback() : fallback;
  }
}

// Writes a JSON file atomically. On Windows a rename can fail with EPERM while an indexer or
// antivirus holds the file: retried once after 50 ms, then the error is thrown to the caller.
export function writeJson(file, value, { pretty = 0 } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, pretty ? JSON.stringify(value, null, pretty) : JSON.stringify(value));
  try { fs.renameSync(tmp, file); }
  catch (error) {
    if (error.code !== "EPERM" && error.code !== "EBUSY") { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw error; }
    const until = Date.now() + 50; while (Date.now() < until) { /* a short spin: this runs on the main thread */ }
    try { fs.renameSync(tmp, file); } catch (again) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw again; }
  }
}

// The async twin for big files on the main thread (the wallet judgment, the dossier).
export async function writeJsonAsync(file, value, { pretty = 0 } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(tmp, pretty ? JSON.stringify(value, null, pretty) : JSON.stringify(value));
  try { await fs.promises.rename(tmp, file); }
  catch (error) {
    if (error.code !== "EPERM" && error.code !== "EBUSY") { await fs.promises.unlink(tmp).catch(() => {}); throw error; }
    await new Promise(r => setTimeout(r, 80));
    try { await fs.promises.rename(tmp, file); } catch (again) { await fs.promises.unlink(tmp).catch(() => {}); throw again; }
  }
}

// Appends one JSON line; never throws (a diary line lost is better than a dead tick).
export function appendJsonl(file, entry) {
  try { fs.appendFileSync(file, JSON.stringify(entry) + "\n"); return true; }
  catch (error) { log(`cannot append to ${path.basename(file)}: ${error.message}`); return false; }
}

// Reads the last `limit` lines of a JSON-lines file; bad lines are skipped.
export function readJsonl(file, limit = 50) {
  try {
    const lines = fs.readFileSync(file, "utf8").trim().split("\n");
    return (limit ? lines.slice(-limit) : lines).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// The same atomic write for callers that already hold the JSON text.
export function writeText(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text);
  try { fs.renameSync(tmp, file); }
  catch (error) {
    if (error.code !== "EPERM" && error.code !== "EBUSY") { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw error; }
    const until = Date.now() + 50; while (Date.now() < until) { /* short spin */ }
    try { fs.renameSync(tmp, file); } catch (again) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw again; }
  }
}

// The async twin of writeText for big files written from the main thread.
export async function writeTextAsync(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(tmp, text);
  try { await fs.promises.rename(tmp, file); }
  catch (error) {
    if (error.code !== "EPERM" && error.code !== "EBUSY") { await fs.promises.unlink(tmp).catch(() => {}); throw error; }
    await new Promise(r => setTimeout(r, 80));
    try { await fs.promises.rename(tmp, file); } catch (again) { await fs.promises.unlink(tmp).catch(() => {}); throw again; }
  }
}
