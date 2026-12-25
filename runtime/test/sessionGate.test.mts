import assert from "node:assert/strict";
import test from "node:test";
import { SessionGate } from "../dist/transitions.js";

const tick = () => new Promise<void>((r) => setImmediate(r));

test("one transition at a time per session, in order, and others are not held up", async () => {
  const gate = new SessionGate();
  const log: string[] = [];
  const step = (name: string) => async () => { log.push(name + " in"); await tick(); log.push(name + " out"); };
  await Promise.all([gate.run("a", step("a1")), gate.run("a", step("a2")), gate.run("b", step("b1"))]);
  assert.deepEqual(log.filter((line) => line.startsWith("a")), ["a1 in", "a1 out", "a2 in", "a2 out"]);
  assert.ok(log.indexOf("b1 in") < log.indexOf("a1 out"));
  assert.equal(gate.busy("a"), false);
});

test("a failed transition does not block the next one", async () => {
  const gate = new SessionGate();
  await assert.rejects(gate.run("a", async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await gate.run("a", async () => 1), 1);
});

test("a revoke reaches the running transition and those already asked for, not later ones", async () => {
  const gate = new SessionGate();
  const seen: boolean[] = [];
  const first = gate.run("a", async () => { await tick(); seen.push(gate.revoked("a")); });
  const second = gate.run("a", async () => { seen.push(gate.revoked("a")); });
  gate.revoke("a");
  await Promise.all([first, second, gate.run("a", async () => { seen.push(gate.revoked("a")); })]);
  assert.deepEqual(seen, [true, true, false]);
});

test("nesting the same session runs inline; waiting for another one is refused; outside work does not hold", async () => {
  const gate = new SessionGate();
  await gate.run("a", async () => {
    assert.equal(await gate.run("a", async () => 2), 2);
    await assert.rejects(gate.run("b", async () => 3), /cannot wait/);
    assert.equal(await gate.outside(() => gate.run("b", async () => 4)), 4);
  });
  assert.equal(gate.holding(), undefined);
});

test("work left behind by a finished transition no longer counts as inside it", async () => {
  const gate = new SessionGate();
  let later!: Promise<number>;
  await gate.run("a", async () => { later = tick().then(tick).then(() => gate.run("b", async () => 5)); });
  assert.equal(await later, 5);
});
