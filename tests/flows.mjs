// Reading a transaction right: real $SCAT transactions of 2026-10-10 (a Raydium CPMM pool quoted
// in another token) where Jimo called a 3.6 SOL sell a 4,247 SOL rug of 100% of the pool, read buys
// paid in USDC as transfers from the pool, and lost relayed trades. Plus Vanish-shaped trades
// (one-time wallet, tokens parked in Vanish's accounts), which must never read as supply feeds.
// Offline: the fixture is trimmed chain data, the copilot is fake.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
if (!process.env.JIMO_TEST) process.env.JIMO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "jimo-flows-"));
const { readTrade, onCurve, priceSolOf, solUsdOf, VANISH_PROGRAM } = await import("../core/scan/flows.js");
const { Tape } = await import("../core/tape.js");
const rugs = await import("../core/scan/ruggers.js"); rugs._reset();

let failures = 0, checks = 0;
const check = (name, ok, detail = "") => { checks++; if (!ok) { failures++; console.log(`FAIL ${name} ${detail}`); } };
const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/tape-scat.json", import.meta.url), "utf8"));
const MINT = fx.mint, tx = name => fx.txs.find(t => t.name === name);
const SOL_USD = 110.6;
// the pair as DexScreener gives it: quoted in HsRpHQ (≈ $0.10), so priceNative is NOT a SOL price
const MARKET = { ok: true, quoteAddress: "HsRpHQn6VbyMs5b5j5SV6xQ2VvpvvCCzu19GjytVSCoz", quoteSymbol: "USD*", priceUsd: 0.0000436, priceNative: 0.000441, mcapUsd: 44500, liquidityUsd: 30000 };
const opts = { solUsd: SOL_USD, priceSol: priceSolOf({ market: MARKET, solUsd: SOL_USD }) };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

// ---------------------------------------------------------------- 1. the curve and the SOL price
check("curve: the Raydium CPMM authority is a program address", onCurve("GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL") === false);
check("curve: a trader's wallet is on the curve", onCurve("5BdxRRPCu3u2ERMRzySEV1TpLKx4VXTcrEUDy8cUszxT") === true);
check("price: a token-quoted pair's priceNative is never taken as SOL", solUsdOf(MARKET) === 0 && priceSolOf({ market: MARKET }) === null);
check("price: the SOL price comes from the pulse", near(priceSolOf({ market: MARKET, solUsd: SOL_USD }), 0.0000436 / SOL_USD, 1e-12));
check("price: a SOL pair's priceNative is a SOL price", priceSolOf({ market: { quoteAddress: "So11111111111111111111111111111111111111112", priceNative: 2e-7 } }) === 2e-7);

// ---------------------------------------------------------------- 2. each transaction read right
const r = name => readTrade(tx(name).tx, MINT, opts);
const bdx = r("5bdx-sell-sol");
check("5Bdx: a sell of 3.6 SOL, not 4,247", bdx?.kind === "sell" && bdx.signer.startsWith("5Bdx") && near(bdx.sol, 3.606) && !bdx.estimated, JSON.stringify(bdx));
const ub = r("usdc-buy"), us = r("usdc-sell");
check("USDC: a buy paid in USDC is a buy, sized in SOL", ub?.kind === "buy" && ub.paidIn === "USDC" && near(ub.sol, 11.2 / SOL_USD, 0.002), JSON.stringify(ub));
check("USDC: a sell for USDC is a sell, not a move to the pool", us?.kind === "sell" && us.paidIn === "USDC" && !us.to, JSON.stringify(us));
const relay = r("dflow-relayed-buy");
check("relayed: the trader is the wallet that got the tokens, not the fee payer", relay?.kind === "buy" && relay.signer.startsWith("6cTf") && relay.payer !== relay.signer, JSON.stringify(relay));
const cash = r("cash-buy-to-other-wallet");
check("relayed: a buy paid by one wallet for another is that wallet's buy", cash?.kind === "buy" && cash.signer.startsWith("5wGR") && cash.relayed && cash.paidIn === "CASH" && near(cash.sol, 143.8 / SOL_USD, 0.05), JSON.stringify(cash));
check("liquidity: taking liquidity out is not a buy", r("lp-remove") === null);
const tok = r("buy-paid-in-token");
check("paid in a token: the size is the tokens' worth, marked as an estimate", tok?.kind === "buy" && tok.estimated && tok.sol > 0, JSON.stringify(tok));
const tr = r("wallet-transfer");
check("transfer: wallet to wallet is still a transfer", tr?.kind === "move" && tr.to?.startsWith("C6xb"), JSON.stringify(tr));
check("flash: a plain SOL sell stays as it was", r("flash-sell-sol")?.kind === "sell" && near(r("flash-sell-sol").sol, 0.1518));

// ---------------------------------------------------------------- 3. Vanish
const OP = "BxEpKHc9MhTNNNL3m9hHufb4sbHqVzZ1wm7Yt8BMeJDD", TRADING = "37p56C7BLiMyG2jEa7zTNSewj94C34SuFEnxnRZ87kWw", DEPOSIT = "7ozoNcVqgptbAUHjLR1vNHgEfKiE5aYufStEHzJhxKeG";
const POOL = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL", OTW = "5BdxRRPCu3u2ERMRzySEV1TpLKx4VXTcrEUDy8cUszxT", USER = "G8Ue1cpEJoMoG3kRTG5gw1RmVq8KTwvonCUMEF1dxVDY";
const bal = (i, owner, ui, mint = MINT) => ({ accountIndex: i, mint, owner, uiTokenAmount: { uiAmount: ui } });
const mk = (keys, lamports, pre, post) => ({ blockTime: 1791662000, transaction: { message: { accountKeys: keys.map(([pubkey, signer]) => ({ pubkey, signer: !!signer })), instructions: [] } }, meta: { err: null, fee: 5000, preBalances: lamports.map(x => x[0]), postBalances: lamports.map(x => x[1]), preTokenBalances: pre, postTokenBalances: post, innerInstructions: [] } });
// a buy: the operator and a one-time wallet sign, the trading account pays 2 SOL, the tokens land in two Vanish accounts
const vBuy = mk([[OP, 1], [OTW, 1], [TRADING], [POOL], [DEPOSIT], [VANISH_PROGRAM]], [[1e7, 1e7 - 5000], [0, 0], [5e9, 3e9], [0, 0], [0, 0], [1, 1]],
  [bal(3, POOL, 100_000_000), bal(2, TRADING, 0), bal(4, DEPOSIT, 0)], [bal(3, POOL, 95_000_000), bal(2, TRADING, 3_000_000), bal(4, DEPOSIT, 2_000_000)]);
const vb = readTrade(vBuy, MINT, opts);
check("vanish: a private buy is a buy, private, sized by what the trading account paid", vb?.kind === "buy" && vb.private === "vanish" && near(vb.sol, 2) && vb.split === 2, JSON.stringify(vb));
// a withdrawal: tokens out of Vanish's deposit account to the user's wallet
const vOut = mk([[OP, 1], [USER, 1], [DEPOSIT]], [[1e7, 1e7 - 5000], [1e7, 1e7], [0, 0]], [bal(2, DEPOSIT, 9_000_000), bal(1, USER, 0)], [bal(2, DEPOSIT, 0), bal(1, USER, 9_000_000)]);
const vo = readTrade(vOut, MINT, opts);
check("vanish: a withdrawal is custody, not a wallet feeding another", vo?.kind === "custody" && vo.private === "vanish", JSON.stringify(vo));
// the owner's book can name a custody wallet "vanish" when Vanish moves to new addresses
const NEWV = "4EjLEerv4zEuKbZ4DXoCN7bnxWhqLNvUVoz89DX5FfP5";
const tagged = readTrade(tx("wallet-transfer").tx, MINT, { ...opts, isCustody: w => w === NEWV });
check("vanish: an address the book tags vanish counts as custody", tagged?.kind === "custody", JSON.stringify(tagged));

// ---------------------------------------------------------------- 4. the tape end to end: no fake rug, no fake feed
const said = [], observed = [];
const cop = { emit: (t, d) => { if (t === "say") said.push(d); }, book: { who: () => null, observe: (w, e) => observed.push([w, e.kind]), queueGrade: () => {}, link: () => {}, label: () => {}, mainOf: () => null }, pulse: { components: { solPrice: SOL_USD } }, scanner: { card: () => ({}) } };
const tape = new Tape(cop, () => {});
const record = { token: { mint: MINT, symbol: "SCAT", creator: "6wwzMXePzRMP98L1DC8y7WSCWZ4PyMjLiY6YBvHBtGqc" }, chain: { supply: 1e9, decimals: 6 }, market: MARKET };
let cur = tape.session(record);
for (const name of ["usdc-buy", "usdc-sell", "dflow-relayed-buy", "cash-buy-to-other-wallet", "buy-paid-in-token", "flash-sell-sol", "5bdx-sell-sol"]) {
  const ev = tape.parse(tx(name).tx, cur, tx(name).sig); if (ev) tape.handle(cur, ev);
}
check("tape: the 5Bdx sell fires no RUG card", !said.some(s => /^rug:/.test(s.tag || "")), JSON.stringify(said.filter(s => /^rug:/.test(s.tag || "")).map(s => s.text)));
check("tape: no panic from ordinary trades", cur.panic.level === 0, String(cur.panic.level));
check("tape: the pool's authority is never fed or holding", !cur.fedBy.has(POOL) && !(cur.holding.get(POOL) > 0) && !cur.feeders?.has(POOL));
check("tape: the 5Bdx sell is counted as 3.6 SOL", near(cur.events[0].sol, 3.606) && cur.events[0].kind === "sell", JSON.stringify(cur.events[0] && { kind: cur.events[0].kind, sol: cur.events[0].sol }));
check("tape: no transfer is written to the book for a swap", !observed.some(([, k]) => k === "receive" || k === "send"), JSON.stringify(observed));
// even without a pulse SOL price, a token-quoted pair never turns into a SOL size
const noPulse = new Tape({ ...cop, pulse: null }, () => {});
cur = noPulse.session(record);
const ev2 = noPulse.parse(tx("5bdx-sell-sol").tx, cur, "x"); noPulse.worth(cur, ev2);
check("tape: without a SOL price the sell keeps its own SOL", near(ev2.sol, 3.606) && !ev2.elsewhere, JSON.stringify({ sol: ev2.sol, elsewhere: ev2.elsewhere }));
// an impossible bite (more than the whole pool) is never a rug
cur = tape.session(record); said.length = 0;
check("rug: a bite over 100% of the pool is ignored", tape.rugNow(cur, { kind: "sell", signer: OTW, sol: 4247, bite: 1.41, poolSol: 100 }) === false && !said.length);
// Vanish through the tape: nobody's bag grows, nothing is fed, the one-time wallet is not judged
cur = tape.session(record); said.length = 0; observed.length = 0;
const evb = tape.parse(vBuy, cur, "vbuy"); tape.handle(cur, evb);
const evo = tape.parse(vOut, cur, "vout"); tape.handle(cur, evo);
check("tape vanish: the private buy counts in the volume", cur.stats.buys === 1 && near(cur.stats.buySol, 2));
check("tape vanish: no wallet's holding moves", ![...cur.holding.values()].some(v => v > 0), JSON.stringify([...cur.holding]));
check("tape vanish: nothing is fed, no rug setup", !cur.fedBy.size && !said.some(s => s.tag === "rug:setup"));
check("tape vanish: the one-time wallet is not written to the book", !observed.length, JSON.stringify(observed));
// a real side → main transfer still speaks
const small = { ...record, chain: { supply: 1e6, decimals: 6 } };
cur = tape.session(small); said.length = 0;
const evt = tape.parse(tx("wallet-transfer").tx, cur, "t"); tape.handle(cur, evt);
check("tape: a real wallet-to-wallet transfer is still a feed", evt.kind === "move" && cur.fedBy.get(evt.to) > 3 && said.some(s => /moved into another wallet|feeding/.test(s.text)), JSON.stringify(said.map(s => s.text)));

// the impossible rug already on disk is dropped, and only the rugger tags it wrote are taken back
{
  const { CONFIG } = await import("../core/config.js");
  const DEV = "6wwzMXePzRMP98L1DC8y7WSCWZ4PyMjLiY6YBvHBtGqc", DUMPER = "AozDQYd1bwbyyz58vB4KGEkARvSS48Mp8ntuJyN9Jc4Y", REAL = "4knJUyDPN1Sx4aweMiBQAmEtXfrv1rs2UGsd9JBJEsVa";
  fs.writeFileSync(path.join(CONFIG.dataDir, "ruggers.json"), JSON.stringify([
    { at: 1, dev: "4jr7tXfKqUF1v7S2A52L14UQ6Yc8AgDBm4aBhUevyRNg", mint: "FX24o6kHCG1JXQfK1Tujx2LdZugeCXMYiPre6qwHpump", symbol: "PP", dumper: REAL, feeders: [], bite: 0.4 },
    { at: 2, dev: DEV, mint: MINT, symbol: "SCAT", dumper: DUMPER, feeders: [], bite: 1.41 },
  ]));
  rugs._reload();
  const labels = { [DEV]: { tags: ["rugger"], note: "rugged $SCAT 2026-10-10", source: "jimo" }, [DUMPER]: { tags: ["rugger", "sniper"], note: "rugged $SCAT 2026-10-10", source: "jimo" }, [REAL]: { tags: ["rugger"], note: "rugged $PP 2026-10-08", source: "jimo" } };
  const book = { labels, unlabel: w => delete labels[w], save: () => {} };
  const n = rugs.healBook(book);
  check("heal: the impossible $SCAT rug is gone, the real one stays", rugs.rugsBy(DEV).length === 0 && rugs.rugsBy(REAL).length === 1);
  check("heal: its rugger tags are taken back, other tags kept", n === 2 && !labels[DEV] && JSON.stringify(labels[DUMPER].tags) === '["sniper"]' && labels[REAL].tags.includes("rugger"), JSON.stringify(labels));
  check("heal: the file no longer has it", !JSON.parse(fs.readFileSync(path.join(CONFIG.dataDir, "ruggers.json"), "utf8")).some(r => r.symbol === "SCAT"));
}

rugs._reset();
console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nall ${checks} checks passed`);
process.exit(failures ? 1 : 0);
