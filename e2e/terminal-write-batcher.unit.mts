// Run: node --experimental-strip-types --test e2e/terminal-write-batcher.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createWriteBatcher } from "../src/lib/terminal-write-batcher.ts";

function setup(opts = {}) {
  const writes: string[] = [];
  const frames = new Map<number, () => void>();
  let n = 0;
  const b = createWriteBatcher(() => ({ write: (d: string) => { writes.push(d); } }), {
    raf: (cb) => { frames.set(++n, cb); return n; },
    caf: (id) => { frames.delete(id); },
    ...opts,
  });
  const tick = () => { const all = [...frames.values()]; frames.clear(); all.forEach((cb) => cb()); };
  return { b, writes, tick };
}

test("chunks in one frame become one ordered write", () => {
  const { b, writes, tick } = setup();
  b.push("a"); b.push("b"); b.push("c");
  assert.deepEqual(writes, []);
  tick();
  assert.deepEqual(writes, ["abc"]);
});

test("flush writes immediately and cancels the frame", () => {
  const { b, writes, tick } = setup();
  b.push("a"); b.flush(); tick();
  assert.deepEqual(writes, ["a"]);
});

test("clear drops queued output; dispose writes it", () => {
  const x = setup(); x.b.push("a"); x.b.clear(); x.tick(); assert.deepEqual(x.writes, []);
  const y = setup(); y.b.push("a"); y.b.dispose(); assert.deepEqual(y.writes, ["a"]);
});

test("a huge backlog flushes without waiting for a frame", () => {
  const { b, writes } = setup({ maxChars: 4 });
  b.push("abcdef");
  assert.deepEqual(writes, ["abcdef"]);
});

test("DEC 2026 synchronized update stays buffered across rAF until ESU arrives", () => {
  const { b, writes, tick } = setup();
  b.push("\x1b[?2026h\x1b[1;1Hpart1");
  tick();
  assert.deepEqual(writes, []);
  b.push("\x1b[2;1Hpart2\x1b[?2026l");
  tick();
  assert.deepEqual(writes, ["\x1b[?2026h\x1b[1;1Hpart1\x1b[2;1Hpart2\x1b[?2026l"]);
});

test("completed DEC 2026 frame flushes on rAF while trailing unclosed BSU waits", () => {
  const { b, writes, tick } = setup();
  b.push("\x1b[?2026hframe1\x1b[?2026l\x1b[?2026hframe2-head");
  tick();
  assert.deepEqual(writes, ["\x1b[?2026hframe1\x1b[?2026l"]);
  b.push("-tail\x1b[?2026l");
  tick();
  assert.deepEqual(writes, ["\x1b[?2026hframe1\x1b[?2026l", "\x1b[?2026hframe2-head-tail\x1b[?2026l"]);
});

test("split DEC 2026 BSU/ESU markers across chunks are still tracked", () => {
  const { b, writes, tick } = setup();
  b.push("\x1b[?202");
  b.push("6hbody");
  tick();
  assert.deepEqual(writes, []);
  b.push("\x1b[?2026");
  b.push("l");
  tick();
  assert.deepEqual(writes, ["\x1b[?2026hbody\x1b[?2026l"]);
});

test("unclosed DEC 2026 block still flushes at maxSyncChars or explicit flush", () => {
  const x = setup({ maxChars: 4, maxSyncChars: 20 });
  x.b.push("\x1b[?2026h1234567890123");
  assert.deepEqual(x.writes, ["\x1b[?2026h1234567890123"]);

  const y = setup();
  y.b.push("\x1b[?2026hpartial");
  y.b.flush();
  assert.deepEqual(y.writes, ["\x1b[?2026hpartial"]);
});
