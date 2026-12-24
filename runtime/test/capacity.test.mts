import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ESTIMATE_BYTES, GiB, MemoryAdmission, QUEUE_MAX, QueueFullError, RESERVE_BYTES, SAMPLE_MS, SETTLE_MS, measureTrees, readMemory } from "../dist/capacity.js";

function files(t, contents) {
  const root = mkdtempSync(join(tmpdir(), "floq-capacity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, value] of Object.entries(contents)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value); }
  return { proc: join(root, "proc"), cgroup: join(root, "cgroup") };
}
const meminfo = (bytes) => "MemTotal: 999 kB\nMemAvailable:   " + bytes / 1024 + " kB\n";

/** A machine with "free" bytes: every started agent takes its share, every sleeping one gives it back. */
function machine({ free = 4 * GiB, idle = [], pressured = false, enabled = true } = {}) {
  const m = { free, pressured, now: 1000, slept: [], started: [], failed: [], sizes: [], measured: 0 };
  m.admission = new MemoryAdmission(enabled, {
    read: () => ({ available: m.free, pressured: m.pressured }),
    measure: () => { m.measured++; return [...m.sizes]; },
    agentPids: () => [1],
    now: () => m.now,
    makeRoom: async (userId, enough) => { while (!enough() && idle.length) { const id = idle.shift(); m.slept.push(id); if (m.free !== null) m.free += GiB / 2; } },
    onStartFailed: (start) => m.failed.push(start.id),
  });
  m.start = (id, { byUser = false, userId = "me", fail = false } = {}) => ({ id, userId, byUser, run: async () => { if (fail) throw new Error("spawn"); m.started.push(id); } });
  return m;
}
const need = ESTIMATE_BYTES.start + RESERVE_BYTES;

test("free memory is MemAvailable, bounded by the cgroup limits above the runtime", (t) => {
  const plain = files(t, { "proc/meminfo": meminfo(8 * GiB) });
  assert.deepEqual(readMemory(plain), { available: 8 * GiB, pressured: false });
  const limited = files(t, {
    "proc/meminfo": meminfo(8 * GiB), "proc/self/cgroup": "0::/system.slice/floq.service\n",
    "cgroup/system.slice/floq.service/memory.max": "max\n", "cgroup/system.slice/floq.service/memory.high": String(3 * GiB),
    "cgroup/system.slice/floq.service/memory.current": String(2 * GiB), "cgroup/system.slice/floq.service/memory.stat": "anon 1\ninactive_file " + GiB / 2 + "\n",
    "cgroup/system.slice/memory.max": String(6 * GiB), "cgroup/system.slice/memory.current": String(2 * GiB),
  });
  assert.equal(readMemory(limited).available, 1.5 * GiB);
  const container = files(t, { "proc/meminfo": meminfo(32 * GiB), "proc/self/cgroup": "0::/\n", "cgroup/memory.max": String(8 * GiB), "cgroup/memory.current": String(7 * GiB) });
  assert.equal(readMemory(container).available, GiB);
});

test("pressure is read from PSI; an unreadable /proc is unknown, not zero", (t) => {
  const psi = (some, full) => files(t, { "proc/meminfo": meminfo(GiB), "proc/pressure/memory": "some avg10=" + some + " avg60=0.00 total=1\nfull avg10=" + full + " avg60=0.00 total=1\n" });
  assert.equal(readMemory(psi("3.10", "0.00")).pressured, false);
  assert.equal(readMemory(psi("25.00", "0.00")).pressured, true);
  assert.equal(readMemory(psi("9.00", "7.50")).pressured, true);
  assert.deepEqual(readMemory({ proc: "/nonexistent", cgroup: "/nonexistent" }), { available: null, pressured: false });
});

test("an agent's size is its process tree, proportional where readable", (t) => {
  const stat = (pid, parent, pages) => pid + " (a b) c) S " + parent + " " + "0 ".repeat(19) + pages + " 0";
  const { proc } = files(t, {
    "proc/10/stat": stat(10, 1, 100), "proc/11/stat": stat(11, 10, 200), "proc/12/stat": stat(12, 11, 300),
    "proc/12/smaps_rollup": "Rss: 9 kB\nPss: 1000 kB\n", "proc/20/stat": stat(20, 1, 50),
  });
  assert.deepEqual(measureTrees([10, 20, 99], proc), [300 * 4096 + 1000 * 1024, 50 * 4096]);
});

test("the estimate follows the median of running agents, within bounds, from a cached sample", () => {
  const m = machine();
  assert.equal(m.admission.estimate(), ESTIMATE_BYTES.start);
  const after = (sizes) => { m.sizes = sizes; m.now += SAMPLE_MS; return m.admission.estimate(); };
  assert.equal(after([0.4 * GiB, 0.6 * GiB, 9 * GiB]), 0.6 * GiB, "one build does not set it");
  assert.equal(after([4 * GiB]), ESTIMATE_BYTES.ceiling);
  assert.equal(after([1024]), ESTIMATE_BYTES.floor);
  const measured = m.measured;
  m.sizes = [GiB];
  assert.equal(m.admission.estimate(), ESTIMATE_BYTES.floor);
  assert.equal(m.measured, measured, "no new scan while the sample is recent");
});

test("a start needs the estimate plus the reserve, else idle agents sleep first, else it is queued", async () => {
  const fits = machine({ free: need });
  assert.ok("admitted" in await fits.admission.admit(fits.start("a")));
  assert.deepEqual(fits.slept, []);

  const room = machine({ free: need - GiB / 2, idle: ["old", "newer"] });
  assert.ok("admitted" in await room.admission.admit(room.start("a")));
  assert.deepEqual(room.slept, ["old"], "only as many as needed, longest idle first");

  const none = machine({ free: need - 1 });
  const answer = await none.admission.admit(none.start("a"));
  assert.equal(answer.queued.position, 1);
  assert.match(answer.queued.reason, /free memory/);
  none.admission.close();
});

test("memory pressure holds starts and sleeps nobody by itself", async () => {
  const m = machine({ pressured: true, idle: ["x"] });
  assert.match((await m.admission.admit(m.start("a"))).queued.reason, /pressure/);
  assert.deepEqual(m.slept, []);
  await m.admission.drain();
  assert.deepEqual(m.started, []);
  m.pressured = false;
  await m.admission.drain();
  assert.deepEqual(m.started, ["a"]);
});

test("ten starts at once do not all get the same memory", async () => {
  const m = machine({ free: RESERVE_BYTES + 3 * ESTIMATE_BYTES.start });
  const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => m.admission.admit(m.start("a" + i))));
  assert.equal(answers.filter((a) => "admitted" in a).length, 3);
  assert.deepEqual(answers.filter((a) => "queued" in a).map((a) => a.queued.position), [1, 2, 3, 4, 5, 6, 7]);
  m.admission.close();
});

test("a reservation holds while the start settles, and goes at once when it fails", async () => {
  const m = machine({ free: need });
  const first = (await m.admission.admit(m.start("a"))).admitted;
  first.started();
  assert.equal(m.admission.settling("a"), true);
  assert.equal(m.admission.capacity(), 0);
  m.now += SETTLE_MS;
  assert.equal(m.admission.settling("a"), false);
  const second = (await m.admission.admit(m.start("b"))).admitted;
  second.failed();
  assert.ok("admitted" in await m.admission.admit(m.start("c")));
});

test("the queue: the person first, then arrival; cancel; drains as memory frees; failures give the memory back", async () => {
  const m = machine({ free: 0 });
  for (const [id, byUser] of [["agent1", false], ["agent2", false], ["user1", true], ["user2", true]]) await m.admission.admit(m.start(id, { byUser, fail: id === "user2" }));
  assert.deepEqual(["user1", "user2", "agent1", "agent2"].map((id) => m.admission.position(id)), [1, 2, 3, 4]);
  // Asked again keeps one entry; the person asking for an agent-made one raises it.
  await m.admission.admit(m.start("agent2", { byUser: true }));
  assert.equal(m.admission.queuedCount, 4);
  assert.equal(m.admission.cancel("user1"), true);
  assert.equal(m.admission.cancel("user1"), false);
  await m.admission.drain();
  assert.deepEqual(m.started, []);
  m.free = RESERVE_BYTES + 2 * ESTIMATE_BYTES.start;
  await m.admission.drain();
  assert.deepEqual(m.started, ["agent2", "agent1"]);
  assert.deepEqual(m.failed, ["user2"]);
  assert.equal(m.admission.queuedCount, 0);
});

test("a person's start passes agent-made ones that wait; an agent's never does", async () => {
  const m = machine({ free: 0 });
  await m.admission.admit(m.start("waiting"));
  m.free = 8 * GiB;
  assert.equal((await m.admission.admit(m.start("late-agent"))).queued.position, 2);
  assert.ok("admitted" in await m.admission.admit(m.start("person", { byUser: true })));
  m.admission.close();
});

test("users of a server take turns", async () => {
  const m = machine({ free: 0 });
  for (const [id, userId] of [["a1", "a"], ["a2", "a"], ["b1", "b"]]) await m.admission.admit(m.start(id, { userId }));
  m.free = 64 * GiB;
  await m.admission.drain();
  assert.deepEqual(m.started, ["a1", "b1", "a2"]);
});

test("the queue is bounded", async () => {
  const m = machine({ free: 0 });
  for (let i = 0; i < QUEUE_MAX; i++) await m.admission.admit(m.start("a" + i));
  await assert.rejects(m.admission.admit(m.start("one-more")), QueueFullError);
  m.admission.close();
});

test("capacity is how many more fit, or unknown; unknown memory blocks nothing", async () => {
  assert.equal(machine({ free: RESERVE_BYTES + 5 * ESTIMATE_BYTES.start }).admission.capacity(), 5);
  assert.equal(machine({ free: 0 }).admission.capacity(), 0);
  const unknown = machine({ free: null });
  assert.equal(unknown.admission.capacity(), "unknown");
  assert.ok("admitted" in await unknown.admission.admit(unknown.start("a")));
});

test("off (the server default): everything starts, nothing is read or put to sleep", async () => {
  const m = machine({ free: 0, pressured: true, idle: ["x"], enabled: false });
  for (let i = 0; i < 20; i++) assert.ok("admitted" in await m.admission.admit(m.start("a" + i)));
  assert.deepEqual([m.slept, m.measured, m.admission.queuedCount], [[], 0, 0]);
});
