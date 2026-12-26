// Run: node --experimental-strip-types --test e2e/sidebar-agents.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { sidebarAgents } from "../src/lib/sidebar-agents.ts";

const s = (id: string, state: string, extra: object = {}) => ({ id, provider: "claude", state, activity: "idle", createdAt: "2026-01-01T00:00:00Z", startedAt: "2026-01-01T00:00:00Z", exitCode: null, ...extra }) as any;
const none = { requests: new Set<string>(), questions: new Set<string>() };

test("agents that ask come first, on their own: requests, then questions", () => {
  const { waiting, agents } = sidebarAgents([s("a", "running"), s("q", "running"), s("r", "running", { activity: "working" })], { requests: new Set(["r"]), questions: new Set(["q", "r"]) });
  assert.deepEqual(waiting.map((x) => [x.session.id, x.state]), [["r", "request"], ["q", "question"]]);
  assert.deepEqual(agents.map((x) => x.session.id), ["a"]);
});

test("the rest: failed, working, idle, sleeping; the latest started first", () => {
  const { agents } = sidebarAgents([
    s("sleep", "sleeping"), s("idle", "running"), s("old", "running", { activity: "working" }),
    s("new", "running", { activity: "working", startedAt: "2026-01-02T00:00:00Z" }), s("bad", "failed", { exitCode: 1 }),
  ], none);
  assert.deepEqual(agents.map((x) => x.session.id), ["bad", "new", "old", "idle", "sleep"]);
});

test("shells, removed agents and agents that ended normally are left out", () => {
  const { waiting, agents } = sidebarAgents([s("sh", "running", { provider: "shell" }), s("gone", "running", { archived: true }), s("done", "exited", { exitCode: 0 })], none);
  assert.deepEqual([...waiting, ...agents], []);
});
