// Run: node --experimental-strip-types --test e2e/settings-save.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createRouteWriter } from "../src/lib/egress-write.ts";
import { createSettingsGate, createSettingsSaver } from "../src/lib/settings-save.ts";

type S = { a: number; b: number };
/** A server that answers when told, and a screen. */
function setup() {
  let server: S = { a: 0, b: 0 }, screen: S = { ...server };
  const waiting: { ok: () => void; fail: () => void }[] = [];
  const saver = createSettingsSaver<S>(), gate = createSettingsGate<S>(); // as the client wires them
  const settle = () => new Promise(setImmediate);
  return {
    screen: () => screen, server: () => server, waiting,
    save: (update: Partial<S>) => saver.save(update, screen, () => gate.write(() => new Promise<S>((resolve, reject) => waiting.push({
      ok: () => { server = { ...server, ...update }; resolve({ ...server }); }, fail: () => reject(new Error("no")),
    }))), (change) => { screen = change(screen); }).then(() => "saved", () => "failed"),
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

test("writes land in the order they were asked for, also after one that failed", async () => {
  const gate = createSettingsGate<string>(), settle = () => new Promise(setImmediate), landed: string[] = [];
  const open: (() => void)[] = [];
  const put = (value: string, fails = false) => gate.write(() => new Promise<string>((ok, no) => open.push(() => { if (fails) no(new Error("no")); else { landed.push(value); ok(value); } }))).catch(() => "failed");
  void put("first"); void put("broken", true); void put("last");
  await settle(); assert.equal(open.length, 1, "the second waits for the first");
  for (let i = 0; i < 3; i++) { open.shift()!(); await settle(); }
  assert.deepEqual(landed, ["first", "last"]);
});

/** Two windows on one runtime that keeps a revision. `hold` keeps the next request of a window on its way; `lose` drops its answer. */
function windows() {
  type S = { agentBrowserEgress: "server" | "desktop" | "desktop-fallback"; agentBrowserEgressRevision: number };
  let row: S = { agentBrowserEgress: "server", agentBrowserEgressRevision: 0 };
  const arrive = (patch: Partial<S>): S => {
    if (patch.agentBrowserEgress === "server") row = { agentBrowserEgress: "server", agentBrowserEgressRevision: row.agentBrowserEgressRevision + 1 };
    else if (patch.agentBrowserEgressRevision !== undefined && patch.agentBrowserEgressRevision !== row.agentBrowserEgressRevision) throw Object.assign(new Error("stopped since"), { status: 409 });
    else row = { ...row, agentBrowserEgress: patch.agentBrowserEgress! };
    return { ...row };
  };
  const open = () => {
    const gate = createSettingsGate<S>(), net = { hold: null as Promise<void> | null, timeout: false, late: null as (() => void) | null };
    const writer = createRouteWriter<S, Partial<S>>(async (patch) => {
      if (net.timeout) { net.timeout = false; net.late = () => { try { arrive(patch); } catch { /* refused */ } }; throw Object.assign(new Error("too slow"), { status: 408 }); }
      if (net.hold) { const wait = net.hold; net.hold = null; await wait; }
      return arrive(patch);
    }, async () => ({ ...row }));
    writer.note({ ...row });
    return { net, set: (agentBrowserEgress: S["agentBrowserEgress"]) => writer.write({ agentBrowserEgress }, gate.write) };
  };
  return { a: open(), b: open(), mode: () => row.agentBrowserEgress };
}

test("a start that arrives after a stop from another window is refused", async () => {
  const { a, b, mode } = windows(); let go = () => undefined as void;
  a.net.hold = new Promise<void>((r) => { go = r; });
  const start = assert.rejects(a.set("desktop"), /stopped since/);
  await b.set("server"); go(); await start;
  assert.equal(mode(), "server");
  await a.set("desktop"); assert.equal(mode(), "desktop", "chosen again after seeing the stop");
});

test("a start that timed out cannot land after the stop that followed it", async () => {
  const { a, mode } = windows();
  a.net.timeout = true;
  await assert.rejects(a.set("desktop"), /too slow/);
  await a.set("server"); a.net.late!();
  assert.equal(mode(), "server");
});

test("a start chosen after a stop of the same window is taken, also while that stop is on its way", async () => {
  const { a, mode } = windows();
  await Promise.all([a.set("server"), a.set("desktop")]);
  assert.equal(mode(), "desktop");
});

test("a save without an answer is judged by what the runtime has", async () => {
  const { a, b, mode } = windows();
  a.net.timeout = true; await assert.rejects(a.set("server"), /too slow/, "off before, but this stop was not saved");
  await b.set("desktop"); assert.equal(mode(), "desktop");
  const row = { agentBrowserEgress: "desktop" as string, agentBrowserEgressRevision: 4 };
  const writer = createRouteWriter<any, any>(async () => { Object.assign(row, { agentBrowserEgress: "server", agentBrowserEgressRevision: 5 }); throw Object.assign(new Error("answer lost"), { status: 0 }); }, async () => row);
  writer.note({ ...row });
  assert.equal((await writer.write({ agentBrowserEgress: "server" }, (task) => task())).agentBrowserEgress, "server", "it was saved, only the answer was lost");
});

test("a failed save does not block reads", async () => {
  const gate = createSettingsGate<number>();
  await assert.rejects(gate.write(async () => { throw new Error("no"); }));
  assert.equal(await gate.read(async () => 3), 3);
});
