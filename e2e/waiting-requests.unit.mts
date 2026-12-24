// Run: node --experimental-strip-types --test e2e/waiting-requests.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { expiresIn, waitingRequests } from "../src/lib/waiting-requests.ts";

const agent = (id: string, kind?: "plugin") => ({ id, name: `Agent ${id}`, provider: "claude" as const, projectId: null, projectName: null, kind });
const approval = (id: string, deadline: number, state = "pending", kind?: "plugin") => ({
  approval: { id, requester: agent(id, kind), target: agent(id), action: `git push ${id}`, detail: "", irreversible: true, createdAt: "", expiresAt: "", remainingMs: 0, timeoutMs: 0 }, deadline, state: state as "pending",
});
const port = (id: string, deadline: number, extra: { state?: "pending" | "expired"; dismissed?: boolean; purpose?: string } = {}) => ({
  request: { id, sessionId: `s-${id}`, agentName: `Agent ${id}`, port: 5173, protocol: "http" as const, purpose: extra.purpose ?? "", privileged: false, remainingMs: 0, timeoutMs: 0 }, deadline, state: extra.state ?? "pending", dismissed: extra.dismissed ?? false,
});

test("approvals and ports share one list, the first to expire on top", () => {
  assert.deepEqual(waitingRequests([approval("a", 300), approval("b", 100)], [port("p", 200)]).map((r) => r.id), ["b", "p", "a"]);
});

test("only answerable requests count; one the user put off still does", () => {
  const list = waitingRequests([approval("a", 1, "expired"), approval("b", 2, "allowed"), approval("c", 3, "denied")], [port("p", 4, { state: "expired" }), port("q", 5, { dismissed: true })]);
  assert.deepEqual(list.map((r) => r.id), ["q"]);
});

test("a plugin has no session to draw", () => {
  assert.equal(waitingRequests([approval("a", 1, "pending", "plugin")], [])[0]!.sessionId, null);
  assert.equal(waitingRequests([approval("a", 1)], [])[0]!.sessionId, "a");
});

test("a port request says what it opens, and why when the agent said so", () => {
  assert.equal(waitingRequests([], [port("p", 1)])[0]!.action, "Open HTTP port 5173 on this computer");
  assert.equal(waitingRequests([], [port("p", 1, { purpose: "preview" })])[0]!.action, "Open HTTP port 5173 on this computer: preview");
});

test("the time left never reads 0 while a request is pending", () => {
  assert.equal(expiresIn(1_000, 5_000), "Expires in 1 s");
  assert.equal(expiresIn(59_000, 0), "Expires in 59 s");
  assert.equal(expiresIn(60_000, 0), "Expires in 1 min");
  assert.equal(expiresIn(61_000, 0), "Expires in 2 min");
});

test("the Permissions page cannot answer a request or create a grant by itself", () => {
  const dir = "src/components/permissions/";
  const source = [...readdirSync(dir).map((f) => dir + f), "src/lib/waiting-requests.ts", "src/lib/use-waiting-requests.ts", "src/components/settings/permissions-section.tsx"].map((f) => readFileSync(f, "utf8")).join("\n");
  assert.doesNotMatch(source, /resolveApproval|resolvePortRequest|markApprovalOutcome|createStandingApproval|startForward|Allow once/);
});
