// One JSON line per event. Callers pass fields, never a raw URL, header or body: keys travel in
// the query string and the Authorization header, and neither may reach a log.
export function log(event, fields = {}) {
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...fields }) + "\n");
}
