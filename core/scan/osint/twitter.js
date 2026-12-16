// The X / Twitter account behind a launch, with what can be read without an API key:
// the syndication endpoints (follow-button info, embedded timeline) and the handle itself.
// A fresh handle with digits and no followers tells its own story. A /status/ link means the
// token was deployed off one tweet; the tweet's author is the handle to judge.
const BROWSER = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", accept: "*/*" };

async function get(url, timeout = 3000, asJson = true) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: BROWSER });
    if (!r.ok) return null;
    return asJson ? await r.json() : await r.text();
  } catch { return null; } finally { clearTimeout(timer); }
}

export function parseTwitter(url) {
  if (!url) return null;
  const m = String(url).match(/(?:x|twitter)\.com\/(?:#!\/)?(?:i\/communities\/(\d+)|([A-Za-z0-9_]{1,15}))(?:\/status\/(\d+))?/i);
  if (!m) return null;
  if (m[1]) return { community: m[1], handle: null, tweet: null };
  const handle = m[2];
  if (/^(home|search|explore|i|intent|share|hashtag|login)$/i.test(handle)) return null;
  return { handle, tweet: m[3] || null, community: null };
}

function handleLooksFarmed(handle) {
  return /\d{4,}$/.test(handle) || /^[a-z]+\d{5,}$/i.test(handle) || /_{2,}/.test(handle);
}
function handleMatches(handle, token) {
  const h = handle.toLowerCase().replace(/[^a-z0-9]/g, "");
  const name = String(token?.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const symbol = String(token?.symbol || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return !!((name && (h.includes(name) || name.includes(h))) || (symbol && symbol.length > 2 && h.includes(symbol)));
}

export async function scanTwitter(url, token, { budget = 4000 } = {}) {
  const started = Date.now();
  const parsed = parseTwitter(url);
  if (!parsed) return { ok: false, has: !!url, ms: 0 };
  if (parsed.community) return { ok: true, has: true, community: parsed.community, handle: null, notes: ["X community, not an account"], ms: Date.now() - started };
  const { handle, tweet } = parsed;
  // fxtwitter answers with the profile in one call; the syndication timeline is the fallback
  // and the source of the account's creation date when fxtwitter has none.
  const [fx, timeline] = await Promise.all([
    get(`https://api.fxtwitter.com/${handle}`, Math.min(3500, budget)),
    get(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${handle}`, Math.min(3500, budget), false),
  ]);
  const user = fx?.user || null;
  let followers = user?.followers ?? null;
  let name = user?.name ?? null, verified = user?.verified ?? null;
  let createdAt = user?.joined ?? null, tweets = user?.tweets ?? null, exists = !!user;
  if (typeof timeline === "string") {
    const json = timeline.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (json) {
      try {
        const data = JSON.parse(json[1]);
        const entries = data?.props?.pageProps?.timeline?.entries || [];
        tweets = tweets ?? entries.length;
        const tl = entries.find(e => e?.content?.tweet?.user)?.content?.tweet?.user;
        if (tl) { exists = true; followers = followers ?? tl.followers_count ?? null; name = name ?? tl.name ?? null; createdAt = createdAt ?? tl.created_at ?? null; verified = verified ?? tl.verified ?? null; }
      } catch { /* the page changed shape */ }
    }
  }
  const ageDays = createdAt ? Math.floor((Date.now() - Date.parse(createdAt)) / 86400000) : null;
  const farmed = handleLooksFarmed(handle);
  return {
    ok: true, has: true, ms: Date.now() - started,
    handle, tweet, name, exists, followers, verified, createdAt, ageDays, tweets,
    aged: ageDays == null ? null : ageDays >= 30,
    followed: followers == null ? null : followers >= 1000,
    handleMatches: handleMatches(handle, token), farmed,
    notes: [
      !exists ? "account not found" : null, farmed ? "handle looks farmed" : null,
      followers != null && followers < 50 ? `${followers} followers` : null,
      followers != null && followers >= 10000 ? `${followers} followers` : null,
      ageDays != null && ageDays < 7 ? `account ${ageDays}d old` : null,
      tweet ? "deployed off a tweet" : null,
    ].filter(Boolean),
  };
}
