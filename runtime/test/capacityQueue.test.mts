import assert from "node:assert/strict";
import test from "node:test";
import { GiB, WAITING_FOR_MEMORY } from "../src/capacity.ts";
import { database, runtime, U, A, PROMPT } from "./capacityFixture.ts";

test("a queued start and its first prompt survive a restart and run exactly once", async () => {
  const { pool, row } = await database();
  const free = { gib: 0.5 };
  const before = runtime(pool, free);
  assert.equal((await before.manager.resume(U, {}, A)).sleepReason, WAITING_FOR_MEMORY);
  assert.ok((await row()).queued_at);
  before.close();

  const after = runtime(pool, free);
  assert.equal(await after.manager.restoreQueue(async () => ({})), 1);
  await after.manager.memory.drain();
  assert.deepEqual(after.launches, [], "still no memory");
  free.gib = 8;
  await after.manager.memory.drain();
  assert.deepEqual(after.launches, [{ resuming: false, prompt: PROMPT }]);
  const started = await row();
  assert.equal(started.queued_prompt, null);
  assert.equal(started.queued_at, null);
  after.close();

  const again = runtime(pool, free);
  assert.equal(await again.manager.restoreQueue(async () => ({})), 0);
  again.close();
});

test("cancelling deletes the stored prompt, and only the owner can cancel", async () => {
  const { pool, row } = await database();
  const { manager, close } = runtime(pool, { gib: 0.5 });
  await manager.resume(U, {}, A);
  assert.equal(await manager.cancelQueued("someone-else", A), false);
  assert.equal((await row()).queued_prompt, PROMPT);
  assert.equal(await manager.cancelQueued(U, A), true);
  const after = await row();
  assert.equal(after.queued_prompt, null);
  assert.equal(after.queued_at, null);
  assert.equal(after.sleep_reason, "manual");
  assert.deepEqual(manager.memoryCapacity(U).waiting, []);
  close();
});

test("a failed start keeps the prompt for a manual resume and is not queued again at boot", async () => {
  const { pool, row } = await database();
  const free = { gib: 0.5 };
  const failing = runtime(pool, free, { fail: true });
  await failing.manager.resume(U, {}, A);
  free.gib = 8;
  await failing.manager.memory.drain();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const failed = await row();
  assert.equal(failed.sleep_reason, "start-failed");
  assert.equal(failed.queued_at, null);
  assert.equal(failed.queued_prompt, PROMPT);
  failing.close();

  const next = runtime(pool, free);
  await next.manager.resume(U, {}, A);
  assert.deepEqual(next.launches, [{ resuming: false, prompt: PROMPT }]);
  next.close();
});

test("a boot resume that is queued is neither counted nor reported as resumed", async () => {
  const { db, pool } = await database();
  await db.query("UPDATE agent_sessions SET resume_on_boot = TRUE, queued_fresh = FALSE, queued_prompt = NULL WHERE id = $1", [A]);
  const { manager, launches, close } = runtime(pool, { gib: 0.5 });
  manager.bootRetryTimers = new Set();
  assert.equal(await manager.restoreQueue(async () => ({})), 0, "interrupted agents are left to the boot resume");
  const result = await manager.resumeAfterBoot(async () => ({}));
  assert.deepEqual(result, { resumed: 0, skipped: 0 });
  assert.deepEqual(launches, []);
  assert.equal(manager.memoryCapacity(U).waiting.length, 1);
  close();
});
