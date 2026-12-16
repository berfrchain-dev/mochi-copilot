// The rules that decide what passes, what is shared and what is charged: pure functions, no
// Postgres or Redis needed.
import test from "node:test";
import assert from "node:assert/strict";
import { checkCall, ttlFor, cacheKey } from "../src/rpc.js";
import { checkChat, costMicroUsd } from "../src/ai.js";
import { newKey, hashKey, looksLikeKey, keyFrom } from "../src/auth.js";
import { Semaphore } from "../src/limits.js";
import { PLANS } from "../src/config.js";

const call = (method, params = []) => ({ jsonrpc: "2.0", id: 7, method, params });

test("only the app's RPC methods pass", () => {
  assert.equal(checkCall(call("getTransaction", ["sig"])), null);
  assert.equal(checkCall(call("sendTransaction", ["tx"])).error.code, -32601);
  assert.equal(checkCall(call("requestAirdrop")).error.code, -32601);
  assert.equal(checkCall([call("getBalance")]).error.code, -32600);
  assert.equal(checkCall({ method: "getBalance" }).error.code, -32600);
  assert.equal(checkCall({ jsonrpc: "2.0", id: 1, method: "getBalance", params: { a: 1 } }).error.code, -32602);
});

test("getProgramAccounts needs filters", () => {
  assert.equal(checkCall(call("getProgramAccounts", ["Tokenkeg"])).error.code, -32602);
  assert.equal(checkCall(call("getProgramAccounts", ["Tokenkeg", { filters: [] }])).error.code, -32602);
  assert.equal(checkCall(call("getProgramAccounts", ["Tokenkeg", { filters: [{ dataSize: 165 }] }])), null);
});

test("what is shared, and for how long", () => {
  assert.equal(ttlFor("getTransaction", ["s", { commitment: "confirmed" }], { slot: 1 }), 86400);
  assert.equal(ttlFor("getTransaction", ["s"], null), 0, "a transaction not found yet is asked again");
  assert.equal(ttlFor("getMultipleAccounts", [["a"], { commitment: "processed" }], {}), 0, "processed changes every slot");
  assert.equal(ttlFor("getSignaturesForAddress", ["m", { limit: 25 }], []), 2);
  assert.equal(ttlFor("sendTransaction", [], "x"), 0);
  assert.equal(cacheKey("getBalance", ["a"]), cacheKey("getBalance", ["a"]));
  assert.notEqual(cacheKey("getBalance", ["a"]), cacheKey("getBalance", ["b"]));
});

test("AI requests: model allowlist, no streaming, no paid web search", () => {
  const plan = PLANS.beta;
  const ok = { model: "openai/gpt-5-mini", messages: [{ role: "user", content: "hi" }] };
  assert.equal(checkChat(ok, plan), null);
  assert.match(checkChat({ ...ok, model: "openai/gpt-5" }, plan), /not in your plan/);
  assert.match(checkChat({ ...ok, stream: true }, plan), /streaming/);
  assert.match(checkChat({ ...ok, plugins: [{ id: "web" }] }, plan), /web search/);
  assert.match(checkChat({ ...ok, messages: [] }, plan), /messages/);
  assert.equal(checkChat({ ...ok, tools: [{ type: "function", function: { name: "f" } }] }, plan), null);
});

test("AI cost: the provider's number first, list price otherwise", () => {
  assert.equal(costMicroUsd("openai/gpt-5-mini", { cost: 0.0021 }), 2100);
  assert.equal(costMicroUsd("openai/gpt-5-mini", { prompt_tokens: 1_000_000, completion_tokens: 0 }), 250_000);
  assert.equal(costMicroUsd("openai/gpt-oss-120b", { prompt_tokens: 2000, completion_tokens: 1000 }), 900);
  assert.equal(costMicroUsd("openai/gpt-5-mini", null), 0);
});

test("keys: random, hashed, recognisable, read from header or query", () => {
  const a = newKey(), b = newKey();
  assert.notEqual(a.key, b.key);
  assert.ok(looksLikeKey(a.key));
  assert.equal(a.hash, hashKey(a.key));
  assert.equal(a.prefix, a.key.slice(0, 12));
  assert.ok(!looksLikeKey("jimo_short"));
  assert.ok(!looksLikeKey(undefined));
  const url = new URL(`http://x/rpc?api-key=${a.key}`);
  assert.equal(keyFrom({ headers: {} }, url), a.key);
  assert.equal(keyFrom({ headers: { authorization: `Bearer ${b.key}` } }, url), b.key);
});

test("semaphore: bounded concurrency, bounded queue", async () => {
  const s = new Semaphore(2, 1);
  let running = 0, peak = 0;
  const job = () => s.run(async () => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 20)); running--; return 1; });
  const jobs = [job(), job(), job()];
  await assert.rejects(job(), /queue full/);
  assert.deepEqual(await Promise.all(jobs), [1, 1, 1]);
  assert.equal(peak, 2);
  assert.equal(s.active, 0);
});
