// Token pictures. Metadata points at ipfs.io, which is slow and often refuses the browser; the
// core fetches the picture itself, racing several gateways (pump.fun's pinata first), keeps it
// in memory, and serves it to the page and to Jimo's eyes.
const GATEWAYS = ["https://pump.mypinata.cloud/ipfs/", "https://cloudflare-ipfs.com/ipfs/", "https://ipfs.io/ipfs/", "https://dweb.link/ipfs/", "https://gateway.pinata.cloud/ipfs/", "https://w3s.link/ipfs/"];
const cache = new Map(); // url -> { type, data, at }
const MAX = 300, MAX_BYTES = 32 * 1024 * 1024;
let bytes = 0;

export function cidOf(url) {
  const m = String(url || "").match(/(?:ipfs:\/\/|\/ipfs\/)([A-Za-z0-9]{40,}[^?#]*)/);
  return m ? m[1] : null;
}

async function get(url, timeout = 4000, shared = null) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  if (shared) shared.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "user-agent": "jimo-copilot/0.1", accept: "image/*,*/*" } });
    if (!r.ok) throw new Error(String(r.status));
    const type = r.headers.get("content-type") || "image/png";
    if (!/^image\//.test(type)) throw new Error("not an image: " + type);
    const data = Buffer.from(await r.arrayBuffer());
    if (!data.length || data.length > 8_000_000) throw new Error("bad size");
    return { type, data };
  } finally { clearTimeout(timer); }
}

// the first gateway to answer wins
function race(urls, timeout) {
  const shared = new AbortController();   // the first answer cancels the other downloads: no six-fold bandwidth per picture
  return new Promise((resolve, reject) => {
    let left = urls.length;
    for (const u of urls) get(u, timeout, shared).then(v => { shared.abort(); resolve(v); }, () => { if (--left === 0) reject(new Error("no gateway answered")); });
  });
}

export async function fetchImage(url) {
  if (!url) return null;
  const hit = cache.get(url);
  if (hit) return hit;
  const cid = cidOf(url);
  let out = null;
  try {
    out = cid ? await race(GATEWAYS.map(g => g + cid), 5000) : await get(url, 5000);
  } catch { return null; }
  out.at = Date.now();
  cache.set(url, out); bytes += out.data.length;
  while (cache.size > MAX || bytes > MAX_BYTES) { const [k, v] = cache.entries().next().value; cache.delete(k); bytes -= v.data.length; }
  return out;
}
