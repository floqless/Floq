// Run: node --experimental-strip-types --test e2e/home-now.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { agentRows, failedAgents, limitRows, needsSummary, questionPlace } from "../src/components/home/home-now-model.ts";
import { allKnown } from "../src/lib/waiting-requests.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const agent = (id: string, state: string, minute: number, extra: object = {}) => ({ id, title: id, provider: "claude", state, createdAt: at(0), startedAt: at(minute), endedAt: null, exitCode: null, ...extra }) as never;
const none = new Set<string>();

test("agents: running first, the latest first in each group, no shells or removed agents", () => {
  const rows = agentRows([agent("slept", "sleeping", 9), agent("ended", "exited", 10, { exitCode: 0 }), agent("old", "running", 1), agent("new", "running", 5), agent("sh", "running", 6, { provider: "shell" }), agent("gone", "running", 7, { archived: true })], none);
  assert.deepEqual(rows.map((r) => r.session.id), ["new", "old", "slept", "ended"]);
});

test("agents: the state is in words, and an open request or question comes before it", () => {
  const text = (state: string, extra = {}, waiting = none) => agentRows([agent("a", state, 1, extra)], waiting)[0]!.state;
  assert.equal(text("running", { activity: "working" }), "Working");
  assert.equal(text("running", { activity: "idle" }), "Running");
  assert.equal(text("running", { activity: "waiting-for-input" }), "Waiting for input");
  assert.equal(text("sleeping", {}, new Set(["a"])), "Waiting for you");
  assert.equal(text("exited", { exitCode: 1 }), "Failed");
  assert.equal(text("exited", { exitCode: 0 }), "Exited");
});

test("failed agents: also those that ended with an error code, the latest first", () => {
  const list = failedAgents([agent("a", "failed", 1, { endedAt: at(1) }), agent("b", "exited", 1, { endedAt: at(2), exitCode: 2 }), agent("c", "exited", 1, { exitCode: 0 }), agent("d", "running", 1)]);
  assert.deepEqual(list.map((s) => s.id), ["b", "a"]);
});

test("requests keep their own number, equal to the sidebar's", () => {
  assert.equal(needsSummary({ requests: 2, questions: 1, failed: 1 }), "2 requests · 1 question · 1 failed agent");
  assert.equal(needsSummary({ requests: 0, questions: 0, failed: 0 }), "");
});

test("one list that could not be read is enough not to say that nothing waits", () => {
  assert.equal(allKnown(true, true), true);
  assert.equal(allKnown(true, null), null);
  assert.equal(allKnown(null, false), false);
});

test("a question opens where it can be answered", () => {
  assert.equal(questionPlace("native", { inbox: true, session: true }), "agent");
  assert.equal(questionPlace("cli", { inbox: true, session: true }), "inbox");
  assert.equal(questionPlace("cli", { inbox: false, session: true }), "agent");
  assert.equal(questionPlace("native", { inbox: true, session: false }), "inbox");
  assert.equal(questionPlace("cli", { inbox: false, session: false }), null);
});

test("limits: unknown is never 0, and a provider that is not connected has no row", () => {
  const rows = limitRows({ claude: { connected: true, windows: [{ id: "5h", label: "5 hours", usedPercent: 61.6, resetsAt: null }, { id: "x", label: "week", usedPercent: Number.NaN, resetsAt: null }] }, codex: { connected: true, windows: [], error: "timeout" }, antigravity: { connected: false, windows: [] } });
  assert.deepEqual(rows.map((r) => [r.label, r.used]), [["Claude, 5 hours", 62], ["Claude, week", null], ["Codex", null]]);
  assert.deepEqual(limitRows(null), []);
});

const dir = "src/components/home/";
const source = (name: string) => readFileSync(dir + name, "utf8");
test("Home cannot answer a request", () => {
  assert.doesNotMatch(readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map(source).join("\n"), /resolveApproval|resolvePortRequest|resolveDecision|createStandingApproval|Allow once/);
});

test("Now loads neither the statistics nor the chart library; Usage is a separate piece that a closed tab unmounts", () => {
  for (const name of ["home-view.tsx", "home-now.tsx", "home-now-model.ts", "usage-loading.tsx"]) assert.doesNotMatch(source(name), /^import (?!type).*(ops-dashboard|use-ops-stats|home-usage|recharts|ui\/chart)/m, name);
  assert.match(source("home-view.tsx"), /lazy\(\(\) => import\("\.\/home-usage"\)/);
  assert.doesNotMatch(source("home-view.tsx"), /forceMount/);
});
