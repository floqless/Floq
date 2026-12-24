// Run: node --experimental-strip-types --test e2e/standing-approvals-store.unit.mts
// The real store, against a runtime whose clock differs from this computer's.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import * as standing from "../src/lib/standing-approvals.ts";

function load() {
  const names: string[] = [];
  const js = stripTypeScriptTypes(readFileSync(new URL("../src/lib/standing-approvals-store.ts", import.meta.url), "utf8"))
    .replace(/^import\s*\{([^}]*)\}\s*from\s*("[^"]+");/gm, (_, what: string, from: string) => `const {${what}} = require(${from});`)
    .replace(/^export (async function|function|const) (\w+)/gm, (_, kind: string, name: string) => { names.push(name); return `${kind} ${name}`; });
  const exports: Record<string, any> = {};
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let ids = 0;
  const modules: Record<string, unknown> = {
    react: { useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useEffect: () => undefined, useRef: () => ({}) },
    "@/lib/runtime/event-frames": {}, "@/lib/standing-approvals": standing,
  };
  vm.runInNewContext(`${js}\nObject.assign(exports, { ${names.join(", ")} });`, {
    exports, require: (name: string) => { assert.ok(name in modules, `unexpected import ${name}`); return modules[name]; }, Date,
    setTimeout: (fn: () => void, ms: number) => { timers.set(++ids, { fn, ms }); return ids; }, clearTimeout: (id: number) => timers.delete(id),
  });
  return { store: exports, timers, items: () => exports.useStandingApprovalsState().items as { id: string; status: string }[] };
}
const settle = () => new Promise(setImmediate);
const rule = (id: string, status = "active", expiresAt = "2020-01-01T00:00:00Z") => ({ id, status, expiresAt, createdAt: "2020-01-01T00:00:00Z", uses: 0, maxUses: null });

test("a rule that is over by this computer's clock stays active until the runtime says so", async () => {
  const { store, timers, items } = load();
  let answer = [rule("a")];
  await store.refreshStandingApprovals({ standingApprovals: async () => answer });
  assert.equal(items()[0]!.status, "active");
  assert.equal(timers.size, 1);
  answer = [rule("a", "expired")];
  [...timers.values()][0]!.fn(); await settle();
  assert.equal(items()[0]!.status, "expired");
});

test("asks again after a failure, and keeps what it knew", async () => {
  const { store, timers, items } = load();
  let fail = false;
  await store.refreshStandingApprovals({ standingApprovals: async () => { if (fail) throw new Error("offline"); return [rule("a")]; } });
  fail = true; const [id, timer] = [...timers][0]!; timers.delete(id); timer.fn(); await settle();
  assert.equal(items()[0]!.status, "active");
  assert.equal(timers.size, 1);
});

test("a list that could not be refreshed is marked as last known until a whole one arrives", async () => {
  const { store, items } = load(), state = () => store.useStandingApprovalsState();
  let fail = false;
  const client = { standingApprovals: async () => { if (fail) throw new Error("offline"); return [rule("a")]; } };
  await store.refreshStandingApprovals(client); assert.equal(state().error, null);
  fail = true; await store.refreshStandingApprovals(client);
  assert.ok(state().loaded && state().error); assert.equal(items().length, 1);
  store.upsertStandingApproval(rule("b")); assert.ok(state().error, "one rule by event is not the whole list");
  const again = store.refreshStandingApprovals(client); assert.ok(state().error, "it stays while asking");
  await again; fail = false; await store.refreshStandingApprovals(client); assert.equal(state().error, null);
});

test("a list asked for before an event does not undo it", async () => {
  const { store, items } = load();
  const answers: ((v: unknown) => void)[] = [];
  const done = store.refreshStandingApprovals({ standingApprovals: () => new Promise((r) => answers.push(r)) });
  store.applyStandingApprovalFrame({ type: "standing-approval-changed", standingApproval: rule("a", "revoked") });
  answers.shift()!([rule("a")]); await settle();
  assert.equal(items()[0]!.status, "revoked");
  answers.shift()!([rule("a", "revoked")]); await done;
  assert.equal(items()[0]!.status, "revoked");
});

test("one rule that arrives by event is not the whole list", () => {
  const { store } = load();
  store.applyStandingApprovalFrame({ type: "standing-approval-changed", standingApproval: rule("a") });
  assert.equal(store.useStandingApprovalsState().loaded, false);
});

test("an answer for a signed-out user is dropped, and nothing is asked for them", async () => {
  const { store, timers, items } = load();
  let answer!: (v: unknown) => void;
  const done = store.refreshStandingApprovals({ standingApprovals: () => new Promise((r) => { answer = r; }) });
  store.clearStandingApprovals(); answer([rule("a")]); await done;
  assert.deepEqual([items().length, timers.size], [0, 0]);
});
