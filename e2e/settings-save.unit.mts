// Run: node --experimental-strip-types --test e2e/settings-save.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createSettingsGate, createSettingsSaver } from "../src/lib/settings-save.ts";

type S = { a: number; b: number };
/** A server that answers when told, and a screen. */
function setup() {
  let server: S = { a: 0, b: 0 }, screen: S = { ...server };
  const waiting: { ok: () => void; fail: () => void }[] = [];
  const saver = createSettingsSaver<S>();
  const settle = () => new Promise(setImmediate);
  return {
    screen: () => screen, server: () => server, waiting,
    save: (update: Partial<S>) => saver.save(update, screen, () => new Promise<S>((resolve, reject) => waiting.push({
      ok: () => { server = { ...server, ...update }; resolve({ ...server }); }, fail: () => reject(new Error("no")),
    })), (change) => { screen = change(screen); }).then(() => "saved", () => "failed"),
    ok: async () => { await settle(); waiting.shift()!.ok(); await settle(); },
    fail: async () => { await settle(); waiting.shift()!.fail(); await settle(); },
  };
}

test("a failed save takes back its own field and leaves an independent one", async () => {
  const s = setup();
  const a = s.save({ a: 1 }), b = s.save({ b: 1 });
  assert.deepEqual(s.screen(), { a: 1, b: 1 });
  await s.fail(); assert.equal(await a, "failed"); assert.deepEqual(s.screen(), { a: 0, b: 1 });
  await s.ok(); assert.equal(await b, "saved"); assert.deepEqual(s.screen(), { a: 0, b: 1 });
});

test("the reply of an older save does not undo a field changed since", async () => {
  const s = setup();
  void s.save({ a: 1 }); void s.save({ b: 1 });
  await s.ok(); assert.deepEqual(s.screen(), { a: 1, b: 1 }, "that reply still says b: 0");
  await s.ok(); assert.deepEqual(s.server(), { a: 1, b: 1 });
});

test("two saves of one field: a failed older one does not undo the newer", async () => {
  const s = setup();
  void s.save({ a: 1 }); void s.save({ a: 2 });
  await s.fail(); assert.equal(s.screen().a, 2);
  await s.ok(); assert.equal(s.screen().a, 2);
});

test("two saves of one field: a failed newer one goes back to what the server has", async () => {
  const s = setup();
  void s.save({ a: 1 }); void s.save({ a: 2 });
  await s.ok(); assert.equal(s.screen().a, 2);
  await s.fail(); assert.deepEqual([s.screen().a, s.server().a], [1, 1]);
});

test("saves are sent one after the other", async () => {
  const s = setup();
  void s.save({ a: 1 }); void s.save({ a: 2 });
  await new Promise(setImmediate); assert.equal(s.waiting.length, 1);
});

test("a read that overlaps a save is read again", async () => {
  const gate = createSettingsGate<number>(), settle = () => new Promise(setImmediate);
  const gets: ((v: number) => void)[] = [], puts: ((v: number) => void)[] = [];
  const get = () => new Promise<number>((r) => gets.push(r)), put = () => new Promise<number>((r) => puts.push(r));
  const read = gate.read(get);
  await settle(); void gate.write(put); gets.shift()!(0);
  await settle(); assert.equal(gets.length, 0, "waits for the save");
  puts.shift()!(1); await settle(); gets.shift()!(1);
  assert.equal(await read, 1);
});

test("a failed save does not block reads", async () => {
  const gate = createSettingsGate<number>();
  await assert.rejects(gate.write(async () => { throw new Error("no"); }));
  assert.equal(await gate.read(async () => 3), 3);
});
