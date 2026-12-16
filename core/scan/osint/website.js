// The token's website, read the way web-check reads a site, trimmed to what matters for a
// launch and to a few seconds: is it up, is it on TLS, how old is the domain (RDAP), what do
// its meta and social tags say, is it a template everybody uses, does it link anywhere real.
const TEMPLATE_HINTS = [/pump\.fun/i, /framer\.(website|app)/i, /wixsite|wix\.com/i, /carrd\.co/i, /vercel\.app/i, /netlify\.app/i, /github\.io/i, /webflow\.io/i, /glitch\.me/i, /tiiny\.site/i, /lovable\.app/i, /replit\.app/i, /bolt\.(host|new)/i, /\.pages\.dev$/i, /google sites/i, /webnode/i];
const TECH_HINTS = { react: /react|__NEXT_DATA__|_next\//i, vue: /vue(\.js)?|__vue/i, framer: /framer/i, webflow: /webflow/i, wix: /wix\.com|_wix/i, wordpress: /wp-content|wordpress/i, bootstrap: /bootstrap/i, tailwind: /tailwind/i };

async function fetchText(url, timeout = 3500, redirects = 4) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const started = Date.now();
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; jimo-copilot/0.1)", accept: "text/html,*/*" } });
    const text = (await r.text()).slice(0, 400_000);
    return { status: r.status, url: r.url, headers: Object.fromEntries(r.headers), text, ms: Date.now() - started };
  } catch (error) { return { status: 0, error: String(error.message || error).slice(0, 80), ms: Date.now() - started }; }
  finally { clearTimeout(timer); }
}
async function fetchJson(url, timeout = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try { const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "jimo-copilot/0.1" } }); return r.ok ? await r.json() : null; }
  catch { return null; } finally { clearTimeout(timer); }
}

const meta = (html, re) => { const m = html.match(re); return m ? m[1].trim() : null; };
export function socialTags(html) {
  const get = (attr, key) => meta(html, new RegExp(`<meta[^>]+${attr}=["']${key}["'][^>]+content=["']([^"']*)["']`, "i")) || meta(html, new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+${attr}=["']${key}["']`, "i"));
  return {
    title: meta(html, /<title[^>]*>([^<]*)<\/title>/i),
    description: get("name", "description"), ogTitle: get("property", "og:title"), ogImage: get("property", "og:image"),
    twitterSite: get("name", "twitter:site"), twitterCreator: get("name", "twitter:creator"), generator: get("name", "generator"),
  };
}

export function registrableDomain(host) {
  const parts = host.toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const two = new Set(["co.uk", "com.br", "com.au", "co.jp", "co.in", "com.mx", "co.za", "org.uk", "net.br"]);
  const tail = parts.slice(-2).join(".");
  return two.has(tail) ? parts.slice(-3).join(".") : tail;
}
export async function domainAge(host) {
  const domain = registrableDomain(host);
  const r = await fetchJson(`https://rdap.org/domain/${domain}`, 3500);
  const reg = r?.events?.find(e => e.eventAction === "registration")?.eventDate;
  if (!reg) return { domain, createdAt: null, days: null };
  const days = (Date.now() - Date.parse(reg)) / 86400000;
  return { domain, createdAt: reg, days: Math.floor(days) };
}

// What the site's code says about the project, read without opening it in a browser: does the
// page carry this token's CA (or another one: a clone keeps the original's site), does it link
// docs or a GitHub, do its scripts hold wallet / backend integration or only words, is it a
// builder template with placeholder copy. Verdict: real / thin / larp, with the evidence.
const WEB3 = /@solana\/web3|wallet-adapter|window\.solana|solana\.connect|phantom|solflare|backpack\.app|connectWallet|signTransaction|signMessage|getProvider\(\)|ethers\.|wagmi|rainbowkit|@coral-xyz\/anchor|anchor\.Program/i;
const BACKEND = /fetch\(["'`]\/api|["'`]\/api\/|supabase\.co|firebaseio\.com|firebase\.googleapis|\/graphql|wss:\/\/|socket\.io|axios\.(get|post)|railway\.app|workers\.dev|onrender\.com|fly\.dev|\.lambda-url\./i;
const UTILITY = /launch app|open app|enter app|\bdapp\b|\bstak(e|ing)\b|\bswap\b|trading bot|sniper bot|ai agent|\bterminal\b|dashboard|play now|mint now|connect wallet|\bairdrop\b|claim/i;
const PLACEHOLDER = /lorem ipsum|your token|your coin|coming soon|\{\{\s*\w+\s*\}\}|\bTBA\b|to be announced|insert .{0,20} here|\[your /i;
const DOCS = /docs\.|\/docs\b|\/documentation|station\.|developers?\.|learn\.|gitbook\.io|whitepaper|litepaper|\.pdf\b|notion\.site|mirror\.xyz|\/roadmap|medium\.com\/@/i;
const B58 = /[1-9A-HJ-NP-Za-km-z]{43,44}/g;

async function readScripts(html, base, { budget, maxScripts = 3, maxBytes = 300_000 }) {
  const THIRD = /googletagmanager|gtag\/js|google-analytics|hotjar|segment\.(io|com)|intercom|cloudflareinsights|plausible\.io|clarity\.ms|facebook\.net|twitter\.com\/widgets|cookie|recaptcha|hcaptcha|fontawesome|polyfill/i;
  const srcs = [...new Set([...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map(m => m[1]).map(s => { try { return new URL(s, base).href; } catch { return null; } }).filter(Boolean))];
  // the app's own bundles, wherever they are served from (a CDN is the norm); trackers and widgets are not the app
  const BUNDLE = /_next|assets|static|bundle|main|app|index|chunk/i;
  const own = srcs.filter(s => !THIRD.test(s)).sort((a, b) => (BUNDLE.test(b) ? 1 : 0) - (BUNDLE.test(a) ? 1 : 0)).slice(0, maxScripts);
  const started = Date.now();
  const texts = await Promise.all(own.map(async s => { const left = budget - (Date.now() - started); if (left < 800) return ""; const r = await fetchText(s, Math.min(4000, left)); return (r.text || "").slice(0, maxBytes); }));
  return { count: srcs.length, read: texts.filter(Boolean).length, text: texts.join("\n") };
}

export function auditHtml(html, { scripts = "", mint = null, handle = null, host = "", template = false, textLength = 0, domainAgeDays = null, scriptsRead = 0 } = {}) {
  const code = html + "\n" + scripts;
  // the code was actually seen: the page's own bundles, or a real inline script. Without that,
  // "no code behind the promise" is not a finding, only a question still open.
  const inlineLen = (html.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi) || []).join("").length;
  const codeSeen = scriptsRead > 0 || inlineLen > 2000;
  const plain = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ");
  const cas = [...new Set((code.match(B58) || []).filter(c => /pump$|bonk$/.test(c) || c === mint))];
  const caOnSite = !!mint && cas.includes(mint);
  const otherCa = cas.find(c => c !== mint && /pump$|bonk$/.test(c)) || null;
  const links = [...html.matchAll(/href=["']([^"'#]+)["']/gi)].map(m => m[1]);
  const docs = links.filter(l => DOCS.test(l)).length > 0 || DOCS.test(plain);
  const github = links.find(l => /github\.com\/[\w.-]+/i.test(l)) || null;
  const internal = new Set(links.filter(l => l.startsWith("/") && l.length > 1 && !/\.(png|jpg|svg|css|js|ico)$/i.test(l)).map(l => l.split("?")[0]));
  const xLinks = [...new Set(links.map(l => (l.match(/(?:x|twitter)\.com\/(?!intent|share|home|i\/)([A-Za-z0-9_]{2,15})/i) || [])[1]).filter(Boolean).map(h => h.toLowerCase()))];
  const xMismatch = handle && xLinks.length && !xLinks.includes(String(handle).toLowerCase().replace(/^@/, "")) ? xLinks[0] : null;
  const web3 = WEB3.test(code), backend = BACKEND.test(code);
  const utility = UTILITY.test(plain), placeholders = (plain.match(PLACEHOLDER) || []).length;
  const builder = /lovable|v0\.dev|bolt\.new|framer|carrd|wix|webflow|memecoin (website )?template|coinsite|pumpfun-site|token-landing/i.test(code) || template;
  const evidence = [], red = [];
  let score = 0;
  if (caOnSite) { score += 1; evidence.push("CA on the site matches"); }
  if (otherCa) { score -= 3; red.push(`site carries another CA (${otherCa.slice(0, 6)}…): a clone, or the site is`); }
  if (docs) { score += 2; evidence.push("docs linked"); }
  if (github) { score += 2; evidence.push("GitHub linked"); }
  if (web3) { score += 2; evidence.push("wallet / on-chain code in the scripts"); }
  if (backend) { score += 2; evidence.push("talks to a backend"); }
  if (internal.size >= 3) { score += 1; evidence.push(`${internal.size} pages`); }
  if (domainAgeDays != null && domainAgeDays >= 14) { score += 1; evidence.push(`domain ${domainAgeDays}d old`); }
  if (utility && !web3 && !backend && codeSeen) { score -= 2; red.push("promises an app / utility, no wallet or backend code behind it"); }
  else if (utility && !web3 && !backend) red.push("promises an app; its scripts were not read yet");
  if (builder) { score -= 2; red.push("builder template"); }
  if (placeholders >= 2) { score -= 2; red.push(`${placeholders} placeholder texts`); }
  if (textLength && textLength < 300) { score -= 1; red.push("almost no content"); }
  if (xMismatch) { score -= 1; red.push(`links a different X (@${xMismatch})`); }
  const verdict = otherCa || (utility && !web3 && !backend && codeSeen && !docs && !github) ? "larp" : score >= 5 ? "real" : score >= 2 || !codeSeen ? "thin" : "larp";
  return { verdict, score, codeSeen, caOnSite, otherCa, docs, github, web3, backend, utility, placeholders, builder, pages: internal.size, xLinks: xLinks.slice(0, 3), xMismatch, evidence: evidence.slice(0, 4), red: red.slice(0, 4), scriptsRead: null };
}

export async function scanWebsite(url, { budget = 5000, deep = false, mint = null, handle = null } = {}) {
  const started = Date.now();
  if (!url) return { ok: false, has: false };
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url); } catch { return { ok: false, has: true, invalid: true }; }
  const host = u.hostname;
  const templateHost = TEMPLATE_HINTS.some(re => re.test(host));
  const [page, age] = await Promise.all([fetchText(u.href, Math.min(3500, budget - 500)), domainAge(host)]);
  const html = page.text || "";
  const tags = socialTags(html);
  const links = [...html.matchAll(/href=["'](https?:\/\/[^"'#?]+)/gi)].map(m => m[1]).filter(l => !l.includes(host));
  const external = new Set(links.map(l => { try { return new URL(l).hostname; } catch { return null; } }).filter(Boolean));
  const tech = Object.entries(TECH_HINTS).filter(([, re]) => re.test(html)).map(([k]) => k);
  const template = templateHost || /lovable|framer|carrd|wix/i.test(tags.generator || "") || (tech.includes("framer") || tech.includes("wix") || tech.includes("webflow"));
  const textLength = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
  const twitterLinked = [...external].some(h => /(^|\.)(x|twitter)\.com$/.test(h));
  const telegramLinked = [...external].some(h => /t\.me$/.test(h));
  const githubLinked = links.find(l => /github\.com\//i.test(l)) || null;
  const quality = page.status >= 200 && page.status < 400 && u.protocol === "https:" && !!(tags.title || tags.ogTitle) && textLength > 300 && !template;
  // the audit: on the HTML alone every scan; with the scripts read when there is time (a page open, a hardscan)
  let audit = null;
  if (html) {
    const left = budget - (Date.now() - started);
    const scripts = deep && left > 1500 ? await readScripts(html, page.url || u.href, { budget: left - 300 }) : null;
    audit = auditHtml(html, { scripts: scripts?.text || "", mint, handle, host, template, textLength, domainAgeDays: age.days, scriptsRead: scripts?.read || 0 });
    audit.scriptsRead = scripts ? scripts.read : 0; audit.deep = !!scripts;
  }
  return {
    audit,
    ok: page.status > 0, has: true, ms: Date.now() - started,
    host, status: page.status, https: u.protocol === "https:", finalUrl: page.url || u.href,
    domainAgeDays: age.days, domainAged: age.days == null ? null : age.days >= 14, registrable: age.domain,
    title: tags.title || tags.ogTitle, description: tags.description, generator: tags.generator, twitterSite: tags.twitterSite,
    tech, template, textLength, externalHosts: [...external].slice(0, 20), twitterLinked, telegramLinked, githubLinked,
    quality, server: page.headers?.server || null,
    notes: [
      page.status === 0 ? "site is down" : null, template ? "template / free host" : null,
      age.days != null && age.days < 3 ? `domain registered ${age.days}d ago` : null,
      textLength < 300 ? "almost no content" : null,
    ].filter(Boolean),
  };
}
