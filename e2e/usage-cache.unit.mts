import { test } from "node:test";
import assert from "node:assert/strict";
import { CachedResource } from "../src/lib/usage-cache.ts";

test("readers within the TTL share one fetch; force and expiry refetch", async () => {
  let t = 0, calls = 0;
  const r = new CachedResource(async () => ++calls, 60_000, () => t);
  assert.equal(await r.load(), 1);
  t = 30_000;
  assert.equal(await r.load(), 1);
  assert.equal(calls, 1);
  assert.equal(await r.load(true), 2);
  t = 200_000;
  assert.equal(await r.load(), 3);
});

test("concurrent loads share the request in flight and notify subscribers", async () => {
  let calls = 0, seen = 0;
  const r = new CachedResource(async () => { calls++; await new Promise((res) => setTimeout(res, 10)); return "x"; });
  r.subscribe(() => seen++);
  const [a, b] = await Promise.all([r.load(true), r.load(true)]);
  assert.equal(a, "x"); assert.equal(b, "x"); assert.equal(calls, 1);
  assert.ok(seen >= 2);
  assert.equal(r.get().loading, false);
});

test("a failed fetch keeps the last good value and reports the error", async () => {
  let fail = false;
  const r = new CachedResource(async () => { if (fail) throw new Error("down"); return 5; }, 0);
  await r.load();
  fail = true;
  await assert.rejects(r.load());
  assert.equal(r.get().data, 5);
  assert.ok(r.get().error instanceof Error);
});
