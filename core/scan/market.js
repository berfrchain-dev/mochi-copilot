// Market reads: DexScreener (pairs, liquidity, volume, socials) and RugCheck (risk report).
const DEX = "https://api.dexscreener.com";
const RUG = "https://api.rugcheck.xyz/v1";

// the same list is asked by several loops (recent every 8 s, the pulse and the scout every
// 45-60 s; the token page by the resolver and the market scan seconds apart): one fetch serves them
const memo = new Map();   // url -> { at, ttl, value | promise }
const memoTtl = url => /tokens\/v2\/recent/.test(url) ? 7000 : /tokens\/v2\/(toptraded|toptrending)/.test(url) ? 30000 : /latest\/dex\/(tokens|pairs)\//.test(url) ? 3000 : 0;
async function getJson(url, timeout = 2500, headers = {}) {
  const ttl = memoTtl(url);
  if (ttl) {
    const hit = memo.get(url);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    const p = getJsonNow(url, timeout, headers).then(v => { if (v != null) memo.set(url, { at: Date.now(), ttl, value: v }); else memo.delete(url); return v; });
    memo.set(url, { at: Date.now(), ttl: Math.min(ttl, timeout), value: p });
    if (memo.size > 300) memo.delete(memo.keys().next().value);
    return p;
  }
  return getJsonNow(url, timeout, headers);
}
async function getJsonNow(url, timeout = 2500, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "jimo-copilot/0.1", ...headers } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(timer); }
}

export function pickPair(pairs, mint) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  const mine = pairs.filter(p => p.chainId === "solana" && (p.baseToken?.address === mint || p.quoteToken?.address === mint));
  return (mine.length ? mine : pairs).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
}

export async function scanMarket(mint, { timeout = 2500 } = {}) {
  const started = Date.now();
  const data = await getJson(`${DEX}/latest/dex/tokens/${mint}`, timeout);
  if (data == null) return { ok: false, ms: Date.now() - started, listed: null, error: "unreachable" };   // DexScreener down, rate-limited or slow: not the same as "no pair"
  const pair = pickPair(data?.pairs, mint);
  if (!pair) return { ok: false, ms: Date.now() - started, listed: false };
  const info = pair.info || {};
  const socials = {};
  for (const s of info.socials || []) { if (s.type === "twitter" && s.url) socials.twitter = s.url; if (s.type === "telegram" && s.url) socials.telegram = s.url; }
  for (const w of info.websites || []) {
    if (!w.url) continue;
    if (/github\.com/i.test(w.url)) socials.github = w.url;
    else if (!socials.website) socials.website = w.url;
  }
  return {
    ok: true, listed: true, ms: Date.now() - started,
    dexId: pair.dexId, pairAddress: pair.pairAddress, url: pair.url,
    quoteSymbol: pair.quoteToken?.symbol || null, quoteAddress: pair.quoteToken?.address || null,
    name: pair.baseToken?.name, symbol: pair.baseToken?.symbol,
    priceUsd: Number(pair.priceUsd) || null, priceNative: Number(pair.priceNative) || null,
    mcapUsd: pair.marketCap ?? pair.fdv ?? null, liquidityUsd: pair.liquidity?.usd ?? null,
    volume5mUsd: pair.volume?.m5 ?? null, volume1hUsd: pair.volume?.h1 ?? null, volume6hUsd: pair.volume?.h6 ?? null, volume24hUsd: pair.volume?.h24 ?? null,
    change5mPct: pair.priceChange?.m5 ?? null, change1hPct: pair.priceChange?.h1 ?? null, change6hPct: pair.priceChange?.h6 ?? null, change24hPct: pair.priceChange?.h24 ?? null,
    buys5m: pair.txns?.m5?.buys ?? null, sells5m: pair.txns?.m5?.sells ?? null, buys1h: pair.txns?.h1?.buys ?? null, sells1h: pair.txns?.h1?.sells ?? null, buys24h: pair.txns?.h24?.buys ?? null, sells24h: pair.txns?.h24?.sells ?? null,
    ageSeconds: pair.pairCreatedAt ? Math.max(0, (Date.now() - pair.pairCreatedAt) / 1000) : null,
    holders: null, socials, imageUrl: info.imageUrl || null,
  };
}

// The full RugCheck report: risks, and also the creator wallet, its balance, its other tokens
// when RugCheck knows them, holders, insider networks and the launchpad.
export async function scanRug(mint, { timeout = 2500 } = {}) {
  const started = Date.now();
  const r = await getJson(`${RUG}/tokens/${mint}/report`, timeout);
  if (!r) return { ok: false, ms: Date.now() - started };
  const risks = (r.risks || []).map(x => ({ name: x.name, level: x.level, score: x.score, description: x.description }));
  const markets = r.markets || [];
  const lpLocked = markets.length ? Math.max(0, ...markets.map(m => m.lp?.lpLockedPct ?? 0)) : null;
  return {
    ok: true, ms: Date.now() - started,
    score: r.score ?? null, scoreNormalised: r.score_normalised ?? null, lpLockedPct: lpLocked,
    risks, danger: risks.filter(x => x.level === "danger").map(x => x.name),
    creator: r.creator || null, creatorBalanceSol: r.creatorBalance != null ? r.creatorBalance / 1e9 : null,
    creatorTokens: Array.isArray(r.creatorTokens) ? r.creatorTokens.map(t => ({ mint: t.mint, createdAt: t.createdAt, marketCap: t.marketCap })) : null,
    holders: r.totalHolders ?? null, insiders: r.graphInsidersDetected ?? 0, rugged: !!r.rugged,
    topHolders: Array.isArray(r.topHolders) ? r.topHolders.map(h => ({ address: h.address, owner: h.owner, pct: h.pct, insider: !!h.insider })) : null,
    insiderNetworks: Array.isArray(r.insiderNetworks) ? r.insiderNetworks : null, knownAccounts: r.knownAccounts || null,
    launchpad: r.launchpad?.platform || r.deployPlatform || null, liquidityUsd: r.totalMarketLiquidity ?? null,
  };
}

// Jupiter's token API: live holder count, the dev wallet and how many tokens it has minted and
// graduated, top-holder share, launchpad, 5-minute flow (buys, sells, traders, net buyers,
// holder change) and an organic score. Keyless, ~300 ms, and far fresher than the rug report.
const JUP = "https://lite-api.jup.ag/tokens/v2";
export function jupToken(t) {
  if (!t) return null;
  const s5 = t.stats5m || {}, s1 = t.stats1h || {}, s24 = t.stats24h || {};
  return {
    ok: true, mint: t.id, name: t.name, symbol: t.symbol, icon: t.icon || null,
    holders: t.holderCount ?? null, mcapUsd: t.mcap ?? t.fdv ?? null, liquidityUsd: t.liquidity ?? null, priceUsd: t.usdPrice ?? null,
    dev: t.dev || null, devMints: t.audit?.devMints ?? null, devMigrations: t.audit?.devMigrations ?? null,
    mintAuthorityDisabled: t.audit?.mintAuthorityDisabled ?? null, freezeAuthorityDisabled: t.audit?.freezeAuthorityDisabled ?? null,
    topHoldersPct: t.audit?.topHoldersPercentage ?? null,   // already a percentage
    launchpad: t.launchpad || null, tokenProgram: t.tokenProgram || null, tags: t.tags || [],
    organicScore: t.organicScore ?? null, organicLabel: t.organicScoreLabel || null,
    createdAt: t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) : null,
    twitter: t.twitter || null, website: t.website || null,
    flow5m: { buys: s5.numBuys ?? null, sells: s5.numSells ?? null, traders: s5.numTraders ?? null, netBuyers: s5.numNetBuyers ?? null, holderChange: s5.holderChange ?? null, buyVolume: s5.buyVolume ?? null, sellVolume: s5.sellVolume ?? null, priceChange: s5.priceChange ?? null },
    flow1h: { buys: s1.numBuys ?? null, sells: s1.numSells ?? null, traders: s1.numTraders ?? null, netBuyers: s1.numNetBuyers ?? null, priceChange: s1.priceChange ?? null },
    day: { priceChange: s24.priceChange ?? null, holderChange: s24.holderChange ?? null, volumeUsd: (s24.buyVolume || 0) + (s24.sellVolume || 0) || null, traders: s24.numTraders ?? null, netBuyers: s24.numNetBuyers ?? null },
    verified: (t.tags || []).includes("verified"),
  };
}
export async function scanJup(mint, { timeout = 2500 } = {}) {
  const started = Date.now();
  const a = await getJson(`${JUP}/search?query=${mint}`, timeout);
  const t = Array.isArray(a) ? a.find(x => x.id === mint) : null;
  const out = jupToken(t);
  return out ? { ...out, ms: Date.now() - started } : { ok: false, ms: Date.now() - started };
}
// Candidates for a ticker or name read off the screen, with the numbers that tell them apart.
export async function jupSearch(word, { timeout = 2500 } = {}) {
  const a = await getJson(`${JUP}/search?query=${encodeURIComponent(word)}`, timeout);
  return Array.isArray(a) ? a.map(jupToken).filter(Boolean) : [];
}

// Price now, for the verdict's report card.
export async function priceNow(mint) {
  const m = await scanMarket(mint, { timeout: 2500 });
  return m.ok ? { priceUsd: m.priceUsd, liquidityUsd: m.liquidityUsd, mcapUsd: m.mcapUsd, listed: true } : { listed: m.error ? null : false, error: m.error || null };
}

export const dexscreener = { getJson, DEX };
