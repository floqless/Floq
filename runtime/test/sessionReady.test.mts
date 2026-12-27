import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const requireCjs = createRequire(import.meta.url);
const ptyId = requireCjs.resolve("node-pty");
requireCjs.cache[ptyId] = { id: ptyId, filename: ptyId, loaded: true, children: [], paths: [], exports: { spawn: () => ({ pid: 1 }) } } as any;
const { SessionManager } = await import("../dist/manager.js");

type Listener = (frame: { type: string }) => void;
function busySession(startedAtMs: number) {
  const listeners = new Set<Listener>();
  const s = {
    id: "s1", userId: "u1", provider: "claude", isAlive: true, startedAtMs, lastActivity: Date.now(),
    subscribe(l: Listener) { listeners.add(l); return () => listeners.delete(l); },
    replaySince: () => ({ chunks: [{ data: "spinner" }] }),
  } as any;
  // A working CLI redraws its spinner without pause: never quiet.
  const timer = setInterval(() => { s.lastActivity = Date.now(); for (const l of [...listeners]) l({ type: "output" }); }, 5);
  return { s, stop: () => clearInterval(timer) };
}
function manager(session: any) {
  const m = Object.create(SessionManager.prototype) as any;
  m.readyTiming = { quietMs: 40, timeoutMs: 150 };
  m.getLive = () => session;
  return m;
}

test("a running agent busy redrawing its spinner is ready at once (no wait for quiet)", async () => {
  const { s, stop } = busySession(Date.now() - 10_000);
  try {
    const t0 = Date.now();
    await manager(s).waitSessionReady("u1", "s1");
    assert.ok(Date.now() - t0 < 50, "returned without waiting");
  } finally { stop(); }
});

test("a just-launched agent that keeps printing is accepted after the ready timeout instead of refused", async () => {
  const { s, stop } = busySession(Date.now());
  try { await manager(s).waitSessionReady("u1", "s1"); } finally { stop(); }
});

test("control codes and blank frames are not a screen: ready only comes after visible text", async () => {
  const listeners = new Set<(frame: { type: string; data?: string }) => void>();
  const s = { id: "s1", userId: "u1", provider: "opencode", isAlive: true, startedAtMs: Date.now(), lastActivity: Date.now(),
    subscribe(l: any) { listeners.add(l); return () => listeners.delete(l); }, replaySince: () => ({ chunks: [{ data: "\u001b[?9001h\u001b[?1004h" }] }) } as any;
  const m = manager(s); m.readyTiming = { quietMs: 40, timeoutMs: 2_000 };
  let ready = false;
  const waiting = m.waitSessionReady("u1", "s1").then(() => { ready = true; });
  const send = (data: string) => { for (const l of [...listeners]) l({ type: "output", data }); };
  send("\u001b[?2031h\u001b[2J\u001b[H      \u001b[K\r\n");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ready, false);
  send("\u001b[10;42HAsk anything");
  await waiting;
  assert.ok(ready);
});

test("a dead agent is still refused", async () => {
  const s = { isAlive: false, startedAtMs: Date.now(), subscribe: () => () => {}, replaySince: () => ({ chunks: [] }), lastActivity: 0 };
  await assert.rejects(manager(s).waitSessionReady("u1", "s1"), (e: any) => e.code === "session_not_ready");
});
