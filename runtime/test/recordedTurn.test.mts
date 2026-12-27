import assert from "node:assert/strict";
import test from "node:test";
import { Orchestrator, recordedTurn } from "../src/orchestrator.ts";

const at = Date.parse("2026-12-27T06:30:00Z");
const sent = { text: "[Group chat of the project x] User to you: @Nova hi", at, from: { id: "user", title: "User" } };
const entry = (type: string, text: string, seconds: number) => ({ id: `${type}${seconds}`, at: new Date(at + seconds * 1000).toISOString(), type, text, images: 0 }) as never;
const prompt = (seconds: number) => entry("user", `[Message from User] ${sent.text}`, seconds);

test("the answer is the text after the last step of the turn the message began", () => {
  assert.equal(recordedTurn([prompt(-60), entry("text", "old answer", -50)], sent), null, "an equal message from before does not count");
  assert.deepEqual(recordedTurn([prompt(1), entry("thinking", "hm", 2)], sent), { reply: null });
  const tool = { id: "t", at: null, type: "tool", tool: {} } as never;
  assert.deepEqual(recordedTurn([prompt(1), entry("text", "I look first", 2), tool, entry("text", "@Max your turn", 4), entry("user", "next", 9), entry("text", "other", 10)], sent), { reply: "@Max your turn" });
});

test("an OpenCode bot in a group is heard, also when its first message was lost", async () => {
  const entries: unknown[] = []; const typed: string[] = [];
  const live = { id: "s", provider: "opencode", isAlive: true, lastActivity: 0, write: (d: string) => typed.push(d) };
  const manager = { findLive: () => live, readAgentTranscript: async () => ({ entries }) };
  const o = new Orchestrator({} as never, manager as never, {} as never, undefined, undefined, {} as never, { quietMs: 1, timeoutMs: 10, pollMs: 1 }, {} as never, {} as never);
  let again = 0;
  o.deliverSystem = async () => { again++; entries.push(prompt(20), entry("text", "PINEAPPLE", 21)); return "delivered"; };
  const real = Date.now; let skew = 0; Date.now = () => real() + (skew += 200);
  try { assert.deepEqual(await o.watchChannelTurn("u", "s", 0, 300_000, false, sent), { status: "done", output: "PINEAPPLE" }); } finally { Date.now = real; }
  assert.deepEqual([typed, again], [["\r"], 1]);
});

test("a message waits for the screen of a chat that was only just started", async () => {
  const order: string[] = [];
  const live = { id: "s", provider: "opencode", isAlive: true, lastActivity: 0, write: (d: string) => order.push(d), replaySince: () => ({ chunks: [] }) };
  const outbox = { pending: async () => [{ id: "1", text: "hello", kind: "message", ageMs: 0 }], attempt: async () => {}, markDelivered: async () => {}, expire: async () => {} };
  const make = (waitSessionReady: () => Promise<void>) => new Orchestrator({} as never, { findLive: () => live, waitSessionReady } as never, {} as never, undefined, undefined, {} as never, undefined, outbox as never, {} as never);
  assert.deepEqual(await make(async () => { await new Promise((r) => setTimeout(r, 30)); order.push("ready"); }).deliverPending("u", "s"), { delivered: ["1"], pending: 0 });
  assert.deepEqual(order, ["ready", "hello", "\r"]);
  assert.deepEqual(await make(async () => { throw new Error("not ready"); }).deliverPending("u", "s"), { delivered: [], pending: 1 });
});
