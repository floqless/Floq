// Run: node --experimental-strip-types --test e2e/request-selection.unit.mts
// The real approval and port stores, driven through the frames and lists the runtime sends, with a fake clock and the guard the dialogs use.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { ANSWER_GUARD_MS, createAnswerGuard } from "../src/lib/answer-guard.ts";
import * as format from "../src/lib/approval-format.ts";
import * as latestPoll from "../src/lib/latest-poll.ts";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

/** The store as a plain script: types stripped, imports read from the stubs below, exports collected. (TypeScript 7 has no transpile API.) */
function script(path: string): string {
  const names: string[] = [];
  const js = stripTypeScriptTypes(read(path))
    .replace(/^import\s*\{([^}]*)\}\s*from\s*(["'][^"']+["']);/gm, (_, what: string, from: string) => `const {${what.replace(/\s+as\s+/g, ": ")}} = require(${from});`)
    .replace(/^export (async function|function|const) (\w+)/gm, (_, kind: string, name: string) => { names.push(name); return `${kind} ${name}`; });
  assert.doesNotMatch(js, /^(import|export) /m);
  return `${js}\nObject.assign(exports, { ${names.join(", ")} });`;
}

function load(path: string, stubs: Record<string, unknown> = {}) {
  let now = 1_000_000, ids = 0;
  const timers = new Map<number, { at: number; fn: () => void; every: number }>();
  const add = (fn: () => void, ms = 0, every = 0) => { timers.set(++ids, { at: now + ms, fn, every }); return ids; };
  const sockets: { onopen?: () => void; onmessage?: (m: { data: string }) => void }[] = [];
  const exports: Record<string, any> = {};
  const noop = () => undefined;
  const modules: Record<string, unknown> = {
    react: { useEffect: (fn: () => void) => { fn(); }, useSyncExternalStore: (_: unknown, get: () => unknown) => get() },
    "@tauri-apps/api/core": { isTauri: () => false },
    "@tauri-apps/api/window": {},
    "@/lib/approval-format": format,
    "@/lib/latest-poll": latestPoll,
    "@/lib/attention": { applyDecisionFrame: noop, clearAttention: noop, decisionsUnavailable: noop, onDecisionChange: noop, replaceDecisions: noop, setAttentionConnected: noop },
    "@/plugins/events": { dispatchPluginFrame: noop },
    "@/lib/runtime/event-frames": { publishConnect: noop, publishFrame: noop },
    ...stubs,
  };
  vm.runInNewContext(script(path), {
    exports, require: (name: string) => { assert.ok(name in modules, `unexpected import ${name}`); return modules[name]; },
    Date: { now: () => now, parse: Date.parse }, setTimeout: (fn: () => void, ms: number) => add(fn, ms), clearTimeout: (id: number) => timers.delete(id),
    setInterval: (fn: () => void, ms: number) => add(fn, ms, ms), clearInterval: (id: number) => timers.delete(id),
    WebSocket: class { constructor() { sockets.push(this as never); } close() {} }, window: { addEventListener: noop, removeEventListener: noop }, document: { hasFocus: () => true, visibilityState: "visible" },
  });
  return {
    store: exports, now: () => now,
    frame: (frame: unknown) => sockets[0]!.onmessage!({ data: JSON.stringify(frame) }),
    async tick(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        if (next[1].every) next[1].at += next[1].every; else timers.delete(next[0]);
        next[1].fn();
        await new Promise(setImmediate);
      }
      now = end;
    },
  };
}

const LONG = 600_000;
const later = ANSWER_GUARD_MS + 1;

/** The dialog as ApprovalHost wires it: visible while a request is in front, the guard told what is on screen. */
async function approvals(...first: { id: string; createdAt: string; remainingMs: number }[]) {
  const env = load("lib/approvals.ts"), { store } = env, sent: string[] = [];
  let live = [...first];
  const guard = createAnswerGuard(env.now);
  store.useApprovalSync({ eventsUrl: () => "ws://test", approvals: async () => live, decisions: async () => [] });
  const paint = () => { const s = store.useApprovalState(); const open = !!s.shownId && !s.deferred; store.setPromptOpen(open); guard.show(open ? s.shownId : null); };
  const shown = () => { const s = store.useApprovalState(); return s.deferred ? undefined : s.items.find((i: any) => i.approval.id === s.shownId); };
  await new Promise(setImmediate); paint();
  return {
    store, shown, id: () => shown()?.approval.id, state: () => shown()?.state, sent,
    count: () => store.pendingCount(store.useApprovalState().items),
    arrive(a: (typeof first)[number]) { live.push(a); env.frame({ type: "approval-request", approval: a }); paint(); },
    resolve(id: string, status: string) { live = live.filter((a) => a.id !== id); env.frame({ type: "approval-resolved", id, status }); paint(); },
    vanish(id: string) { live = live.filter((a) => a.id !== id); },
    async tick(ms: number) { await env.tick(ms); paint(); },
    /** A click on Allow: names what is on screen, or does nothing. */
    allow(ack = true) {
      const item = shown();
      if (!item || item.state !== "pending" || !guard.take(item.approval.id)) return;
      const { id } = item.approval;
      sent.push(id); live = live.filter((a) => a.id !== id);
      if (ack) { store.markApprovalOutcome(id, "allowed"); paint(); }
    },
    do(fn: () => void) { fn(); paint(); },
  };
}
const ask = (id: string, second: number, remainingMs = LONG) => ({ id, createdAt: `2026-01-01T00:00:0${second}Z`, remainingMs });

test("approvals: a newer one removed by another device does not change the one being read", async () => {
  const ui = await approvals(ask("old", 1), ask("new", 2));
  ui.do(() => ui.store.selectApproval("old"));
  await ui.tick(later);
  ui.resolve("new", "granted");
  assert.equal(ui.id(), "old"); assert.equal(ui.state(), "pending");
  ui.allow(); assert.deepEqual(ui.sent, ["old"]);
});

test("approvals: an arrival while reading only raises the count", async () => {
  const ui = await approvals(ask("a", 1));
  await ui.tick(later);
  ui.arrive(ask("b", 2));
  assert.equal(ui.id(), "a"); assert.equal(ui.count(), 2);
  ui.allow(); assert.deepEqual(ui.sent, ["a"]);
});

test("approvals: an arrival shows itself when the prompt was put off", async () => {
  const ui = await approvals(ask("a", 1));
  ui.do(() => ui.store.deferApprovals()); assert.equal(ui.id(), undefined);
  ui.arrive(ask("b", 2)); assert.equal(ui.id(), "b");
});

test("approvals: one answered elsewhere says so, cannot be allowed, and waits for the user", async () => {
  const ui = await approvals(ask("a", 1), ask("b", 2));
  await ui.tick(later);
  ui.resolve("b", "granted");
  assert.equal(ui.id(), "b"); assert.equal(ui.state(), "answered");
  ui.allow(); assert.deepEqual(ui.sent, []);
  await ui.tick(60_000); assert.equal(ui.id(), "b", "it never moves on by itself");
  ui.do(() => ui.store.removeApproval("b")); assert.equal(ui.id(), "a");
  ui.allow(); assert.deepEqual(ui.sent, [], "the click that moved on does not answer the next one");
  await ui.tick(later); ui.allow(); assert.deepEqual(ui.sent, ["a"]);
});

test("approvals: gone from the runtime's list, or out of time, also ends in place", async () => {
  const gone = await approvals(ask("a", 1), ask("b", 2));
  gone.vanish("b"); await gone.tick(10_001);
  assert.equal(gone.id(), "b"); assert.equal(gone.state(), "answered");
  const late = await approvals(ask("a", 1), ask("b", 2, 3000));
  await late.tick(20_000);
  assert.equal(late.id(), "b"); assert.equal(late.state(), "expired");
  late.do(() => late.store.deferApprovals()); assert.equal(late.count(), 1);
  late.do(() => late.store.reopenApprovals()); assert.equal(late.id(), "a", "an ended request is not shown again");
});

test("approvals: a double click answers one request once", async () => {
  const ui = await approvals(ask("a", 1), ask("b", 2));
  ui.allow(); assert.deepEqual(ui.sent, [], "a click as the dialog opens is ignored");
  await ui.tick(later);
  ui.allow(false); ui.allow(false); assert.deepEqual(ui.sent, ["b"], "the second click before the reply does nothing");
  ui.do(() => ui.store.markApprovalOutcome("b", "allowed"));
  await ui.tick(1200); assert.equal(ui.id(), "a");
  ui.allow(); assert.deepEqual(ui.sent, ["b"], "nor on the request that takes its place");
});

test("approvals: the runtime's own frame before its reply is not reported as answered elsewhere", async () => {
  const ui = await approvals(ask("a", 1));
  ui.store.beginAnswer("a"); ui.resolve("a", "granted"); assert.equal(ui.state(), "pending");
  ui.do(() => ui.store.settleAnswer("a", "allowed")); assert.equal(ui.state(), "allowed");
});

test("approvals: an answer that fails after the request ended leaves it ended", async () => {
  const remote = await approvals(ask("a", 1));
  remote.store.beginAnswer("a"); remote.resolve("a", "denied");
  remote.do(() => remote.store.settleAnswer("a")); assert.equal(remote.state(), "answered");
  const late = await approvals(ask("a", 1, 3000));
  late.store.beginAnswer("a"); await late.tick(4000); assert.equal(late.state(), "pending");
  late.do(() => late.store.settleAnswer("a")); assert.equal(late.state(), "expired");
  const open = await approvals(ask("a", 1));
  open.store.beginAnswer("a"); open.do(() => open.store.settleAnswer("a")); assert.equal(open.state(), "pending", "otherwise it can be tried again");
});

test("approvals: Review of a request that is gone opens nothing else", async () => {
  const ui = await approvals(ask("a", 1), ask("b", 2));
  ui.do(() => ui.store.deferApprovals()); ui.resolve("b", "granted");
  let opened = true; ui.do(() => { opened = ui.store.reviewApproval("b"); });
  assert.equal(opened, false); assert.equal(ui.id(), undefined);
  ui.do(() => { opened = ui.store.reviewApproval("a"); }); assert.equal(opened, true); assert.equal(ui.id(), "a");
});

test("approvals: an ended one the user opened stays until they move on, then leaves", async () => {
  const ui = await approvals(ask("a", 1, 3000), ask("b", 2));
  await ui.tick(3500); assert.equal(ui.id(), "b");
  ui.do(() => ui.store.selectApproval("a")); assert.equal(ui.state(), "expired");
  await ui.tick(9000); assert.equal(ui.id(), "a");
  ui.do(() => ui.store.selectApproval("b")); assert.equal(ui.store.useApprovalState().items.length, 1);
});

const port = (id: string, remainingMs = LONG) => ({ id, sessionId: "s", agentName: id, port: 5173, protocol: "http", purpose: "", privileged: false, remainingMs, timeoutMs: LONG });
async function ports(...first: ReturnType<typeof port>[]) {
  const env = load("lib/port-requests.ts"), { store } = env;
  let live = [...first];
  store.usePortRequestSync({ eventsUrl: () => "ws://test", portRequests: async () => live });
  await new Promise(setImmediate);
  return {
    store, tick: env.tick, id: () => store.useShownPortRequest()?.request.id, state: () => store.useShownPortRequest()?.state,
    arrive(p: ReturnType<typeof port>) { live.push(p); env.frame({ type: "port-request", request: p }); },
    resolve(id: string, status: string) { live = live.filter((p) => p.id !== id); env.frame({ type: "port-request-resolved", id, status }); },
  };
}

test("ports: Review opens the chosen request, not an earlier one that is open or has expired", async () => {
  const ui = await ports(port("early", 3000), port("late"));
  ui.store.reopenPortRequest("late"); assert.equal(ui.id(), "late");
  await ui.tick(3500); assert.equal(ui.id(), "late", "the earlier one expiring changes nothing");
  await ui.tick(10_000); assert.equal(ui.id(), "late");
});

test("ports: arrivals and answers elsewhere never replace the one in the dialog", async () => {
  const ui = await ports(port("a"));
  ui.arrive(port("b")); assert.equal(ui.id(), "a");
  ui.resolve("a", "allowed"); assert.equal(ui.id(), "a"); assert.equal(ui.state(), "answered");
  await ui.tick(60_000); assert.equal(ui.id(), "a");
  ui.store.removePortRequest("a"); assert.equal(ui.id(), "b");
  ui.store.dismissPortRequest("b"); assert.equal(ui.id(), undefined);
  ui.arrive(port("c")); assert.equal(ui.id(), "c"); assert.equal(ui.store.usePortRequests().length, 2);
});

test("ports: an answer that fails after the request ended leaves it ended", async () => {
  const ui = await ports(port("a"), port("b", 3000));
  ui.store.beginPortAnswer("a"); ui.resolve("a", "denied"); assert.equal(ui.state(), "pending");
  ui.store.settlePortAnswer("a"); assert.equal(ui.state(), "answered");
  ui.store.removePortRequest("a"); assert.equal(ui.id(), "b");
  ui.store.beginPortAnswer("b"); await ui.tick(4000); ui.store.settlePortAnswer("b"); assert.equal(ui.state(), "expired");
});

test("an empty list means nothing until the runtime was asked, and again when asking fails", async () => {
  for (const [path, sync, list, known] of [["lib/approvals.ts", "useApprovalSync", "approvals", (s: any) => s.useApprovalState().known], ["lib/port-requests.ts", "usePortRequestSync", "portRequests", (s: any) => s.usePortRequestsKnown()]] as const) {
    let error: unknown = Object.assign(new Error("offline"), { status: 0 });
    const env = load(path);
    assert.equal(known(env.store), null, path);
    env.store[sync]({ eventsUrl: () => "ws://test", decisions: async () => [], [list]: async () => { if (error) throw error; return []; } });
    await new Promise(setImmediate); assert.equal(known(env.store), false, path);
    error = null; await env.tick(10_001); assert.equal(known(env.store), true, path);
    error = new Error("offline"); await env.tick(10_001); assert.equal(known(env.store), false, path);
    error = Object.assign(new Error("no such route"), { status: 404, code: "http_404" }); await env.tick(10_001); assert.equal(known(env.store), false, "a bare 404 can be a proxy");
    error = Object.assign(new Error("Not found"), { status: 404, code: "not_found" }); await env.tick(10_001); assert.equal(known(env.store), true, "the runtime says it has no such list");
  }
});

/** One of the three lists, with answers given by hand. */
function held(kind: "approvals" | "portRequests" | "decisions") {
  const settle = () => new Promise(setImmediate), answers: ((v: unknown[]) => void)[] = [];
  const attention = load("lib/attention.ts").store;
  const env = kind === "portRequests" ? load("lib/port-requests.ts") : load("lib/approvals.ts", { "@/lib/attention": attention });
  const client = { eventsUrl: () => "ws://test", approvals: async () => [], decisions: async () => [], [kind]: () => new Promise((r) => answers.push(r as never)) };
  env.store[kind === "portRequests" ? "usePortRequestSync" : "useApprovalSync"](client);
  const word = { approvals: "approval", portRequests: "port-request", decisions: "decision" }[kind];
  const item = kind === "approvals" ? ask("r", 1) : kind === "portRequests" ? port("r") : { id: "r", status: "pending" };
  return {
    env, attention, answers, item, settle,
    asked: () => env.frame({ type: kind === "portRequests" ? word : `${word}-request`, [{ approvals: "approval", portRequests: "request", decisions: "decision" }[kind]]: item }),
    ended: () => env.frame({ type: `${word}-resolved`, id: "r", status: "allowed" }),
    pending: (): string => (kind === "approvals" ? env.store.useApprovalState().items.filter((i: any) => i.state === "pending").map((i: any) => i.approval.id)
      : kind === "portRequests" ? env.store.usePortRequests().filter((i: any) => i.state === "pending").map((i: any) => i.request.id)
      : attention.useAttentionState().decisions.map((d: any) => d.id)).join(),
    async answer(list: unknown[]) { answers.shift()!(list); await settle(); },
  };
}

for (const kind of ["approvals", "portRequests", "decisions"] as const) {
  test(`${kind}: an older empty list does not drop a request that was pushed since, and applies without re-ask loop`, async () => {
    const h = held(kind);
    await h.env.tick(25_000); assert.equal(h.answers.length, 1, "one read at a time");
    h.asked(); await h.answer([]);
    assert.equal(h.pending(), "r", "pushed id is skipped");
    assert.equal(h.answers.length, 0, "no tight re-ask loop");
    await h.env.tick(10_001); await h.answer([]);
    assert.equal(h.pending(), "", "a newer list does end it");
  });
  test(`${kind}: an older list does not bring back a request that ended since`, async () => {
    const h = held(kind);
    await h.settle(); await h.answer([h.item]); assert.equal(h.pending(), "r");
    await h.env.tick(10_001); assert.equal(h.answers.length, 1);
    h.ended(); await h.env.tick(6_000); assert.equal(h.pending(), "");
    await h.answer([h.item]); assert.equal(h.pending(), "");
    assert.equal(h.answers.length, 0, "no tight re-ask loop");
  });
}

test("an answer given here, without a frame, also counts as newer than the list", async () => {
  const a = held("approvals"); await a.settle(); await a.answer([a.item]); await a.env.tick(10_001);
  a.env.store.markApprovalOutcome("r", "allowed"); await a.env.tick(2_000); await a.answer([a.item]); assert.equal(a.pending(), "");
  const p = held("portRequests"); await p.settle(); await p.answer([p.item]); await p.env.tick(10_001);
  p.env.store.removePortRequest("r"); await p.answer([p.item]); assert.equal(p.pending(), "");
  const d = held("decisions"); await d.settle(); await d.answer([d.item]); await d.env.tick(10_001);
  d.attention.applyDecisionFrame({ type: "decision-resolved", id: "r" }); await d.answer([d.item]); assert.equal(d.pending(), "");
});

test("the guard: a new key re-arms it, a failed answer can be tried again", () => {
  let now = 0; const guard = createAnswerGuard(() => now);
  guard.show("a"); now = ANSWER_GUARD_MS - 1; assert.equal(guard.take("a"), false);
  now++; assert.equal(guard.take("b"), false); assert.equal(guard.take("a"), true); assert.equal(guard.take("a"), false);
  guard.release("a"); assert.equal(guard.take("a"), true);
  guard.show("b"); guard.release("a"); assert.equal(guard.take("b"), false);
});

test("both dialogs ask the guard before they send, and send the id they show", () => {
  const approval = read("components/window/approval-requests.tsx"), ports = read("components/window/port-requests.tsx");
  assert.match(approval, /if \(!guard\.take\(id\)\) return;[\s\S]*client\.resolveApproval\(id, decision\)/);
  assert.equal(approval.match(/client\.resolveApproval\(/g)!.length, 1);
  assert.match(ports, /!guard\.take\(guardKey\)\) return;/);
  assert.equal(ports.match(/client\.resolvePortRequest\((?!request\.id,)/g), null);
});

test("latest-poll applies within one answer even with a per-id event on every read", async () => {
  const { createLatestPoll } = await import("../src/lib/latest-poll.ts");
  let calls = 0;
  const accepted: Array<{ answer: string[]; skipped: string[] }> = [];
  const poll = createLatestPoll(
    async () => {
      calls++;
      poll.outdate("hot");
      return ["a", "hot"];
    },
    (answer, changed) => { accepted.push({ answer, skipped: [...changed] }); },
    () => { throw new Error("unexpected failure"); },
  );
  poll.poll();
  await new Promise(setImmediate);
  assert.equal(calls, 1, "must not spin in a re-ask loop");
  assert.deepEqual(accepted, [{ answer: ["a", "hot"], skipped: ["hot"] }]);
});
