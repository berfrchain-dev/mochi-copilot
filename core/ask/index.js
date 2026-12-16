// The chat's orchestrator. A question is read first without a model: which wallets (an address,
// a name from the owner's preset or the book, "my wallet"), which tokens (a CA, a $TICKER, "this
// token" = the open page), what kind of answer it wants. The specialists for those go out in
// parallel and bring facts; then one model call answers with them, the fast model for a plain
// question, the analysis model when the question asks for judgment (why, should, what do you
// think, compare) or ties several things together. Every decision is logged ([ask]).
import { rpc } from "../scan/chain.js";
import { resolveMint } from "../scan/resolve.js";
import { walletOnToken, walletProfile, tokenBrief } from "./agents.js";

const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
// the question wants judgment, not a lookup: the analysis model answers it
const DEEP = /\b(why|explain|walk me|full picture|rundown|deep|compare|should|worth|strategy|think|opinion|read on|verdict|por ?que|explica|compar|devo|vale|estrat|acha|opini|analis|analys)/i;
// the question points at the open page's token
const THIS_TOKEN = /\b(this|that|the) (token|coin|ca|chart|one)\b|\b(esse|essa|este|esta|nesse|nessa|neste|nesta|desse|dessa) (token|coin|moeda|ca)\b|\bnele\b|\bnela\b/i;
const MY_WALLET = /\b(my|minha|meu|minhas|meus) (wallet|carteira|bag|position|posi[cç][aã]o|trade|entry|entrada)s?\b/i;
const WALLET_WORD = /\b(wallet|carteira|trader|dev|holder|whale|kol)\b/i;

// what an address is: a token, a wallet, a token account (its owner and mint), or a pair
async function classify(address, copilot) {
  if (copilot.scanner?.get(address)) return { kind: "mint", mint: address };
  const info = await rpc("getAccountInfo", [address, { encoding: "jsonParsed", commitment: "confirmed" }], { timeout: 4000 }).catch(() => undefined);
  if (info === undefined) return { kind: "unknown" };
  const v = info?.value, parsed = v?.data?.parsed;
  if (parsed?.type === "mint") return { kind: "mint", mint: address };
  if (parsed?.type === "account") return { kind: "tokenAccount", wallet: parsed.info?.owner || null, mint: parsed.info?.mint || null };
  if (!v || v.owner === SYSTEM_PROGRAM) return { kind: "wallet", wallet: address };
  const mint = await resolveMint(address).catch(() => null);   // a pair or a bonding curve
  return mint ? { kind: "mint", mint } : { kind: "program-owned" };
}

// the book's names (the owner's preset first), longest first so "point farm" beats "farm"
function nameIndex(book) {
  const out = new Map();
  for (const src of [book?.labels || {}, book?.preset || {}]) for (const [address, l] of Object.entries(src)) {
    const n = String(l?.name || "").trim().toLowerCase();
    if (n.length >= 4 && /[a-z]/.test(n)) out.set(n, address);
  }
  return [...out.entries()].sort((a, b) => b[0].length - a[0].length);
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function readQuestion(question, copilot) {
  const q = String(question || ""), wallets = new Map(), mints = new Map(), notes = [];
  const addrs = [...new Set(q.match(B58) || [])].slice(0, 4);
  const kinds = await Promise.all(addrs.map(a => classify(a, copilot)));
  addrs.forEach((a, i) => {
    const k = kinds[i];
    if (k.kind === "mint") mints.set(k.mint, { mint: k.mint, from: "address in the question" });
    else if (k.kind === "wallet") wallets.set(a, { wallet: a, from: "address in the question" });
    else if (k.kind === "tokenAccount") { if (k.wallet) wallets.set(k.wallet, { wallet: k.wallet, from: "owner of the token account in the question" }); if (k.mint) mints.set(k.mint, { mint: k.mint, from: "token account in the question" }); }
    else notes.push(`${a.slice(0, 6)}… could not be read (${k.kind})`);
  });
  // names the owner gave wallets (preset) or the book knows
  const low = q.toLowerCase();
  for (const [n, address] of nameIndex(copilot.book)) {
    if (wallets.size >= 3) break;
    if (!wallets.has(address) && new RegExp(`(^|[^a-z0-9])${escapeRe(n)}([^a-z0-9]|$)`).test(low)) wallets.set(address, { wallet: address, from: `the book's name "${n}"` });
  }
  if (MY_WALLET.test(q)) for (const address of copilot.wallets?.keys?.() || []) wallets.set(address, { wallet: address, from: "your own wallet" });
  // $TICKER: a token Jimo scanned (the open page first)
  const scanned = [...(copilot.scanner?.seen?.values?.() || [])].reverse();
  for (const m of q.matchAll(/\$([A-Za-z0-9]{2,15})\b/g)) {
    const sym = m[1].toLowerCase(), same = r => String(r.token?.symbol || "").toLowerCase() === sym;
    const hit = scanned.find(r => same(r) && r.token.mint === copilot.focus?.mint) || scanned.find(same);
    if (hit) mints.set(hit.token.mint, { mint: hit.token.mint, from: `$${m[1]} (a token Jimo scanned)` });
    else notes.push(`$${m[1]} is not a token Jimo scanned: paste its CA`);
  }
  // "this token", or a wallet question with no token named: the open page (or the card under the mouse)
  const open = copilot.focus?.mint || copilot.screen?.hover || null;
  if (open && !mints.size && (THIS_TOKEN.test(q) || wallets.size || !addrs.length)) mints.set(open, { mint: open, from: copilot.focus?.mint ? "the page you have open" : "the card under your mouse" });
  return { wallets: [...wallets.values()], mints: [...mints.values()], notes, deep: DEEP.test(q) || q.length > 220, aboutWallets: wallets.size > 0 || WALLET_WORD.test(q) };
}

// The specialists for what the question names, in parallel, within a time budget.
export async function gather(question, copilot, { budgetMs = 14000 } = {}) {
  const started = Date.now();
  const read = await readQuestion(question, copilot);
  const solUsd = copilot.pulse?.components?.solPrice || null;
  const book = copilot.book;
  const jobs = [];
  const job = (agent, label, p) => jobs.push(Promise.race([p.then(data => ({ agent, label, data, ms: Date.now() - started })), new Promise(r => setTimeout(() => r({ agent, label, data: { timeout: true }, ms: budgetMs }), budgetMs))]).catch(e => ({ agent, label, data: { error: String(e.message || e).slice(0, 120) } })));
  for (const w of read.wallets.slice(0, 3)) {
    job("walletProfile", `wallet ${w.wallet} (${w.from})`, walletProfile(w.wallet, { book }));
    for (const m of read.mints.slice(0, 2)) job("walletOnToken", `wallet ${w.wallet} on token ${m.mint}`, walletOnToken(w.wallet, m.mint, { solUsd, book, timeout: budgetMs - 1500 }));
  }
  for (const m of read.mints.slice(0, 2)) job("tokenBrief", `token ${m.mint} (${m.from})`, tokenBrief(m.mint, { scanner: copilot.scanner, focused: m.mint === copilot.focus?.mint }));
  const facts = await Promise.all(jobs);
  // the model that fits: judgment, or several things tied together, goes to the analysis model
  const heavy = read.deep || (read.wallets.length >= 1 && read.mints.length >= 1) || read.wallets.length >= 2;
  const route = { task: heavy ? "analysis" : "fast", why: read.deep ? "the question asks for judgment" : heavy ? "it ties wallets and tokens together" : "a plain question" };
  return { read, facts, route, ms: Date.now() - started };
}

// the facts as the model reads them: one block per specialist, numbers as they came
export function factsText(g) {
  if (!g.facts.length && !g.read.notes.length && !g.read.aboutWallets) return "";
  const lines = ["## Facts read live for this question (the chain, the book, the scan). Answer from these; cite their numbers; do not say a wallet is unknown when a block below describes it."];
  for (const f of g.facts) lines.push(`### ${f.label} [${f.agent}, ${f.ms} ms]`, JSON.stringify(f.data).slice(0, 3500));
  if (g.read.notes.length) lines.push(`### notes`, ...g.read.notes);
  if (!g.read.wallets.length && g.read.aboutWallets) lines.push("### no wallet identified: the question names no address Jimo can read and no name from the owner's preset; ask the owner to paste the wallet address.");
  return lines.join("\n");
}
