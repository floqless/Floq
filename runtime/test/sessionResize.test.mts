import test from "node:test";
import assert from "node:assert/strict";
import { Session } from "../dist/session.js";

function fakePty(initialCols = 120, initialRows = 32) {
  let onDataCb: ((data: string) => void) | undefined;
  let onExitCb: ((e: { exitCode: number; signal?: number }) => void) | undefined;
  const resizes: Array<[number, number]> = [];
  let cols = initialCols;
  let rows = initialRows;
  return {
    resizes,
    emitData(data: string) { onDataCb?.(data); },
    pty: {
      pid: 4242,
      get cols() { return cols; },
      get rows() { return rows; },
      process: "opencode",
      handleFlowControl: false,
      onData(cb: (data: string) => void) { onDataCb = cb; return { dispose() {} }; },
      onExit(cb: (e: { exitCode: number; signal?: number }) => void) { onExitCb = cb; return { dispose() {} }; },
      write() {},
      resize(c: number, r: number) { cols = c; rows = r; resizes.push([c, r]); },
      clear() {},
      kill() { onExitCb?.({ exitCode: 0 }); },
      pause() {},
      resume() {},
    } as never,
  };
}

test("Session.resize emits state only when dimensions actually change", () => {
  const fake = fakePty(120, 32);
  const session = new Session({
    id: "s-resize", userId: "u1", provider: "opencode", title: "OpenCode",
    cwd: "/tmp", cols: 120, rows: 32, outputBufferBytes: 1024, pty: fake.pty,
  });
  const states: Array<{ cols: number; rows: number }> = [];
  session.subscribe((frame) => {
    if (frame.type === "state") states.push({ cols: frame.session.cols, rows: frame.session.rows });
  });
  session.resize(120, 32);
  assert.deepEqual(states, []);
  session.resize(150, 44);
  assert.deepEqual(states, [{ cols: 150, rows: 44 }]);
  session.dispose();
});

test("Session.replaySince restores active DEC private modes when oldest chunks were evicted", () => {
  const fake = fakePty(120, 32);
  const session = new Session({
    id: "s-trunc", userId: "u1", provider: "opencode", title: "OpenCode",
    cwd: "/tmp", cols: 120, rows: 32, outputBufferBytes: 64, pty: fake.pty,
  });
  fake.emitData("\x1b[?1049h\x1b[?1006h\x1b[?2004h");
  fake.emitData("A".repeat(40));
  fake.emitData("B".repeat(40));
  const replay = session.replaySince(0);
  assert.ok(replay.truncatedBytes > 0);
  assert.ok(replay.modePrefix?.includes("\x1b[?1049h"));
  assert.ok(replay.modePrefix?.includes("\x1b[?1006h"));
  assert.ok(replay.modePrefix?.includes("\x1b[?2004h"));
  // Reconnecting right at the last evicted seq (seq 2) missed nothing kept, so modePrefix is omitted.
  const exact = session.replaySince(2);
  assert.equal(exact.modePrefix, undefined);
  session.dispose();
});

test("Session.replaySince tracks mutually exclusive mouse protocol/encoding and DECCKM", () => {
  const fake = fakePty(120, 32);
  const session = new Session({
    id: "s-modes", userId: "u1", provider: "opencode", title: "OpenCode",
    cwd: "/tmp", cols: 120, rows: 32, outputBufferBytes: 64, pty: fake.pty,
  });
  fake.emitData("\x1b[?1h\x1b[?1000h\x1b[?1003h\x1b[?1006h");
  fake.emitData("\x1b[?1003l"); // disabling active protocol clears 1000/1003 together
  fake.emitData("A".repeat(40));
  fake.emitData("B".repeat(40));
  const replay = session.replaySince(0);
  assert.ok(replay.modePrefix?.includes("\x1b[?1h"));
  assert.ok(replay.modePrefix?.includes("\x1b[?1006h"));
  assert.ok(!replay.modePrefix?.includes("\x1b[?1000h"));
  assert.ok(!replay.modePrefix?.includes("\x1b[?1003h"));
  session.dispose();
});

test("Session.nudgeRedraw temporarily changes cols and restores them to force SIGWINCH", async () => {
  const fake = fakePty(150, 44);
  const session = new Session({
    id: "s-nudge", userId: "u1", provider: "opencode", title: "OpenCode",
    cwd: "/tmp", cols: 150, rows: 44, outputBufferBytes: 1024, pty: fake.pty,
  });
  session.nudgeRedraw();
  assert.deepEqual(fake.resizes, [[149, 44]]);
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(fake.resizes, [[149, 44], [150, 44]]);
  session.dispose();
});
