import test from "node:test";
import assert from "node:assert/strict";
import { SessionManager } from "../dist/manager.js";

const prompt = "Do you want to proceed?\n1. Yes\n2. No\n";

/** A manager with only what the count reads: live sessions, their transcripts, and the boot-resume flag. */
function setup(agents, { resuming = false } = {}) {
  const manager = Object.create(SessionManager.prototype);
  const live = new Map();
  const turns = new Map();
  for (const [id, { turn = "idle", screen = "", provider = "claude", userId = "me", alive = true }] of Object.entries(agents)) {
    live.set(id, { id, userId, provider, isAlive: alive, state: "running", lastActivity: Date.now() - 60_000, replaySince: () => ({ chunks: [{ data: screen }] }) });
    turns.set(id, turn);
  }
  Object.assign(manager, {
    live, logins: new Map(),
    pool: { query: async () => ({ rows: resuming ? [{}] : [] }) },
    readAgentTurn: (id) => { const status = turns.get(id); if (status === "unreadable") throw new Error("EIO"); return status ? { status, mtimeMs: Date.now() - 60_000, prompts: 1, reply: null } : null; },
  });
  return manager;
}
const none = () => [];
const approvalBy = (id) => () => [{ requester: { id } }];

test("busy agents count; idle, sleeping, exited, shells and other users' agents do not", async () => {
  assert.equal(await setup({}).workingAgentCount("me", none), 0);
  assert.equal(await setup({ a: { turn: "working" }, b: { turn: "working", provider: "codex" } }).workingAgentCount("me", none), 2);
  // A sleeping agent has no live session.
  assert.equal(await setup({ a: { turn: "idle" }, b: { turn: "working", alive: false }, c: { turn: "working", userId: "them" }, d: { turn: "working", provider: "shell" } }).workingAgentCount("me", none), 0);
});

test("agents waiting for the user's approval count, each agent once", async () => {
  assert.equal(await setup({ a: { screen: prompt } }).workingAgentCount("me", none), 1);
  assert.equal(await setup({ a: { turn: "idle" }, b: { turn: "idle" } }).workingAgentCount("me", approvalBy("a")), 1);
  assert.equal(await setup({ a: { turn: "working" } }).workingAgentCount("me", approvalBy("a")), 1);
  assert.equal(await setup({ a: { turn: "idle" } }).workingAgentCount("me", approvalBy("asleep")), 0);
});

test("what cannot be told is unknown, never 0", async () => {
  assert.equal(await setup({ a: { turn: "unreadable" } }).workingAgentCount("me", none), "unknown");
  assert.equal(await setup({}).workingAgentCount("me", () => { throw new Error("no approvals"); }), "unknown");
  assert.equal(await setup({}, { resuming: true }).workingAgentCount("me", none), "unknown");
  const broken = setup({});
  broken.pool = { query: async () => { throw new Error("database down"); } };
  assert.equal(await broken.workingAgentCount("me", none), "unknown");
});
