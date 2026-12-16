import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../image/floq-args.mjs";
import { dispatchThreadCli } from "../src/channelThreadsCli.ts";

test("thread command parser accepts documented options and preserves post text", () => {
  assert.deepEqual(parseArgs(["create", "Ship it", "--body", "first note", "--channel", "chan", "--priority", "high", "--due", "2030-01-01", "--run-at", "2030-01-02", "--assign", "agent"]), {
    positional: ["create", "Ship it"], named: { body: "first note", channel: "chan", priority: "high", due: "2030-01-01", "run-at": "2030-01-02", assign: "agent" },
  });
  assert.deepEqual(parseArgs(["post", "id", "hello", "there"]), { positional: ["post", "id", "hello", "there"], named: {} });
});

test("internal thread routes resolve default channel, post into a thread, and map legacy todo", async () => {
  const calls: unknown[][] = [];
  const pool = { async query(sql: string, params: unknown[]) { calls.push([sql, ...params]); return { rows: [{ id: "channel" }] }; } };
  const thread = { id: "thread", channelId: "channel", title: "Ship it", status: "open", priority: "normal", assigneeId: "agent" };
  const threads = {
    async list(userId: string, channelId: string, status?: string) { calls.push(["list", userId, channelId, status]); return { threads: [thread] }; },
    async listAll(userId: string, projectId: string | null, status?: string, assignee?: string | null) { calls.push(["listAll", userId, projectId, status, assignee]); return { threads: [thread] }; },
    async create(...args: unknown[]) { calls.push(["create", ...args]); return { thread }; },
    async patch(...args: unknown[]) { calls.push(["patch", ...args]); return { thread }; },
  };
  const deps = { pool: pool as never, threads, async postAgent(...args: unknown[]) { calls.push(["postAgent", ...args]); return { message: "ok" }; } };
  const ctx = { userId: "user", projectId: "project", sessionId: "agent" };
  await dispatchThreadCli("threads/list", { defaultOnly: true, status: "todo" }, ctx, deps as never);
  assert.deepEqual(calls[1], ["list", "user", "channel", "open"]);
  const assigned = await dispatchThreadCli("threads/list", { defaultOnly: true, mine: true }, ctx, deps as never) as { threads: unknown[] };
  assert.equal(assigned.threads.length, 1);
  await dispatchThreadCli("threads/post", { id: "thread", body: "hello" }, ctx, deps as never);
  assert.deepEqual(calls.at(-1), ["postAgent", "user", "channel", "agent", "hello", "thread"]);
  await dispatchThreadCli("threads/status", { id: "thread", status: "todo" }, ctx, deps as never);
  assert.deepEqual(calls.at(-1), ["patch", "user", "channel", "thread", { status: "open" }]);
  await dispatchThreadCli("threads/update", { id: "thread", title: "New", description: "Details", comment: "Note" }, ctx, deps as never);
  assert.deepEqual(calls.slice(-3).map((c) => c[0]), ["patch", "postAgent", "postAgent"]);
});
