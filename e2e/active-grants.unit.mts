// Run: node --experimental-strip-types --test e2e/active-grants.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createLatestPoll } from "../src/lib/latest-poll.ts";
import { createRouteWriter } from "../src/lib/egress-write.ts";
import { createSettingsGate, createSettingsSaver } from "../src/lib/settings-save.ts";
import { nextStandingCheck } from "../src/lib/standing-approvals.ts";
import { describeWhatsappGrant } from "../src/lib/whatsapp-grant.ts";

let relayFails = false;
Object.assign(globalThis, {
  isTauri: true, window: globalThis, dispatchEvent: () => true, localStorage: { getItem: () => null, setItem: () => undefined },
  __TAURI_INTERNALS__: { invoke: async () => { if (relayFails) throw "busy"; } },
});
const { describeRoute, markStopUnconfirmed, noteRoute, reconcileStopUnconfirmed, routeCheckToken, showSavedRoute, useBrowserEgress, routeSwitching, startUsingMyConnection, stopRouting, stopUsingMyConnection } = await import("../src/lib/browser-egress.ts");

test("the route is what the runtime says, also when another computer relays", () => {
  assert.equal(describeRoute({ mode: "server", state: "down" }, "desktop", false), null);
  assert.equal(describeRoute(undefined, "server", false), null);
  assert.match(describeRoute({ mode: "desktop", state: "up", effective: "desktop", machine: "Studio" }, "desktop", false)!, /another computer of yours, Studio/);
  assert.match(describeRoute({ mode: "desktop", state: "up", effective: "desktop", machine: "Laptop" }, "desktop", true)!, /of this computer/);
  assert.match(describeRoute({ mode: "desktop", state: "up", effective: "server" }, "desktop", true)!, /^Changing to this computer/);
  assert.match(describeRoute({ mode: "desktop-fallback", state: "down", effective: "server" }, "desktop", false)!, /^On standby/);
  assert.match(describeRoute({ mode: "desktop", state: "down", effective: "desktop" }, "desktop", false)!, /^Paused/);
  assert.match(describeRoute({ mode: "desktop", state: "down", override: true }, "desktop", false)!, /^Set aside/);
  assert.match(describeRoute(null, "desktop", false)!, /Could not read/);
});

test("stopping says what is still open", async () => {
  await stopRouting(async () => undefined);
  await assert.rejects(stopRouting(async () => { throw new Error("offline"); }), /This computer stopped, but the server did not save the change.*offline/);
  relayFails = true;
  await assert.rejects(stopRouting(async () => undefined), /The setting is off, but the relay on this computer did not confirm/);
  await assert.rejects(stopRouting(async () => { throw new Error("offline"); }), /did not confirm that it stopped, and the server did not save/);
});

/** A runtime that answers each request when told, behind the client's own gate. */
function runtime(mode = "desktop") {
  const gate = createSettingsGate<any>(), open: (() => void)[] = [];
  const held = <T,>(act: () => T) => new Promise<T>((ok) => open.push(() => ok(act())));
  return {
    mode: () => mode, open,
    client: {
      settings: () => gate.read(() => held(() => ({ agentBrowserEgress: mode }))),
      updateSettings: (patch: any) => gate.write(() => held(() => { mode = patch.agentBrowserEgress; return { agentBrowserEgress: mode }; })),
    } as never as Parameters<typeof stopUsingMyConnection>[0] & { updateSettings: (patch: object) => Promise<any> },
    async answer() { for (let i = 0; i < 20; i++) { await new Promise(setImmediate); open.shift()?.(); } },
  };
}

test("a stop wins over a choice whose save is still on its way, and over one waiting behind it", async () => {
  relayFails = false;
  const r = runtime(), saver = createSettingsSaver<any>();
  const choose = (agentBrowserEgress: string) => saver.save({ agentBrowserEgress }, { agentBrowserEgress: "desktop" }, () => r.client.updateSettings({ agentBrowserEgress }), () => undefined);
  void choose("desktop-fallback"); void choose("desktop");
  const stopped = stopUsingMyConnection(r.client);
  await new Promise(setImmediate); assert.equal(r.open.length, 1, "only the first save was sent");
  await r.answer(); await stopped;
  assert.equal(r.mode(), "server");
});

test("a stop wins over a start that has not saved yet", async () => {
  relayFails = false;
  const r = runtime("server");
  const started = assert.rejects(startUsingMyConnection(r.client), /stopped in the meantime/);
  await new Promise(setImmediate);
  const stopped = stopUsingMyConnection(r.client);
  await r.answer(); await Promise.all([started, stopped]);
  assert.equal(r.mode(), "server");
});

test("start captures the revision at the click, before reading settings, so a concurrent stop wins", async () => {
  relayFails = false;
  let row = { agentBrowserEgress: "desktop" as "server" | "desktop" | "desktop-fallback", agentBrowserEgressRevision: 0 };
  const gate = createSettingsGate<any>();
  const writer = createRouteWriter<any, any>(async (patch) => {
    if (patch.agentBrowserEgress === "server") row = { agentBrowserEgress: "server", agentBrowserEgressRevision: row.agentBrowserEgressRevision + 1 };
    else if (patch.agentBrowserEgressRevision !== undefined && patch.agentBrowserEgressRevision !== row.agentBrowserEgressRevision) throw Object.assign(new Error("stopped since"), { status: 409 });
    else row = { ...row, agentBrowserEgress: patch.agentBrowserEgress };
    return { ...row };
  }, async () => ({ ...row }));
  const client = {
    routeState: () => writer.state(),
    settings: () => gate.read(async () => writer.note({ ...row })),
    updateSettings: (patch: any) => writer.write(patch, (task) => gate.write(task)),
  } as never as Parameters<typeof startUsingMyConnection>[0];

  // Before any settings answer: unknown is not legacy -> refused.
  await assert.rejects(startUsingMyConnection(client), /Could not check the current setting\. Try again\./);
  await new Promise(setImmediate);

  // Now A has seen rev 0. Hold A's Start settings GET while B commits Stop (rev 1).
  let unblockGet!: () => void;
  const heldGet = new Promise<void>((r) => { unblockGet = r; });
  const aClient = {
    ...client,
    settings: () => gate.read(async () => { await heldGet; return writer.note({ ...row }); }),
  } as never as Parameters<typeof startUsingMyConnection>[0];
  const start = assert.rejects(startUsingMyConnection(aClient), /stopped since/);
  // B's Stop commits at rev 1 while A's settings GET is in flight.
  row = { agentBrowserEgress: "server", agentBrowserEgressRevision: 1 };
  unblockGet();
  await start;
  assert.equal(row.agentBrowserEgress, "server", "A must send rev 0 captured at click, not rev 1 from held GET");
});

test("a stop whose route could not be read stays in the list", () => {
  assert.match(describeRoute(null, "server", false, true)!, /could not check yet/);
  assert.match(describeRoute(undefined, "server", false, true)!, /could not check yet/);
  assert.match(describeRoute(null, undefined, false, true)!, /could not check yet/, "also before the settings are read");
  assert.equal(describeRoute({ mode: "server", state: "down", effective: "server" }, "server", false, true), null);
  assert.equal(describeRoute(null, "server", false), null, "nobody stopped anything");
});

test("only a fresh runtime word after stop acknowledgement ends a stop", async () => {
  const asked = () => { let now: boolean | undefined; renderToString(createElement(() => { now = useBrowserEgress().stopAsked; return null; })); return now; };
  let unblockSave!: () => void;
  const saving = stopRouting(() => new Promise<void>((r) => { unblockSave = r; }));
  await new Promise(setImmediate);
  assert.equal(asked(), true);
  const beforeAck = routeCheckToken();
  // Stale server/server status sampled before Stop save finished: must NOT clear stopAsked.
  noteRoute({ mode: "server", state: "down", effective: "server" }, beforeAck, "running");
  assert.equal(asked(), true, "status sampled while save was blocked cannot confirm stop");
  unblockSave();
  await saving;
  noteRoute({ mode: "server", state: "down", effective: "server" }, beforeAck, "running");
  assert.equal(asked(), true, "status started before ack still cannot confirm stop");
  const afterAck = routeCheckToken();
  // Missing egress field on running browser is not a confirmation.
  noteRoute(undefined, afterAck, "running"); assert.equal(asked(), true, "missing egress is not confirmation");
  noteRoute({ mode: "server", state: "down" }, afterAck, "running"); assert.equal(asked(), true, "missing effective is not confirmation");
  noteRoute({ mode: "server", state: "up", effective: "desktop" }, afterAck, "running"); assert.equal(asked(), true, "still switching");
  noteRoute({ mode: "server", state: "down", effective: "server" }, afterAck, "running"); assert.equal(asked(), false, "confirmed server route clears stopAsked");

  // Browser stopped with no egress field also confirms the stop.
  await stopRouting(async () => undefined); assert.equal(asked(), true);
  noteRoute(undefined, routeCheckToken(), "stopped"); assert.equal(asked(), false, "stopped browser clears stopAsked");

  // disabled browser while effective is still desktop must NOT clear stopAsked.
  await stopRouting(async () => undefined); assert.equal(asked(), true);
  noteRoute({ mode: "server", state: "down", effective: "desktop" }, routeCheckToken(), "disabled");
  assert.equal(asked(), true, "disabled browser with effective desktop must not clear stopAsked");
  noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "disabled");
  assert.equal(asked(), false, "disabled browser with effective server clears stopAsked");

  // Ambiguous stop timeout enters stopUnconfirmed; stale status cannot clear it, authoritative read reconciles it.
  const stateOf = () => JSON.parse(renderToString(createElement(() => createElement("span", null, JSON.stringify(useBrowserEgress())))) .replace(/^<span>|<\/span>$/g, "").replace(/&quot;/g, '"'));
  await assert.rejects(() => stopRouting(async () => { throw new Error("timeout"); }), /did not save/);
  assert.equal(stateOf().stopAsked, true);
  assert.equal(stateOf().stopUnconfirmed, true);
  noteRoute({ mode: "server", state: "down", effective: "server" }, beforeAck, "running");
  assert.equal(stateOf().stopAsked, true, "stale token cannot clear unconfirmed stop");
  reconcileStopUnconfirmed("desktop");
  assert.equal(stateOf().stopUnconfirmed, true, "desktop read does not reconcile unconfirmed stop");
  reconcileStopUnconfirmed("server");
  assert.equal(stateOf().stopUnconfirmed, false, "server read reconciles unconfirmed stop");
  noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "running");
  assert.equal(stateOf().stopAsked, false, "fresh status after reconciliation clears stopAsked");

  // markStopUnconfirmed + showSavedRoute fences by exact stop generation so a stale read cannot reconcile a newer stop.
  await assert.rejects(() => stopRouting(async () => { throw new Error("timeout-1"); }), /did not save/);
  const gen1 = markStopUnconfirmed();
  assert.ok(gen1 !== undefined);
  let resolveSettings!: (v: { agentBrowserEgress: "server" }) => void;
  showSavedRoute({ settings: () => new Promise((r) => { resolveSettings = r; }) } as never, gen1);
  // A newer stop starts before gen1's read returns.
  let finishStop2!: () => void;
  const stop2 = stopRouting(() => new Promise<void>((r) => { finishStop2 = r; }));
  resolveSettings({ agentBrowserEgress: "server" });
  await new Promise(setImmediate);
  assert.equal(stateOf().stopAsked, true, "stale gen1 read must not reconcile newer stop");
  finishStop2();
  await stop2;
  noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "running");
  assert.equal(stateOf().stopAsked, false);

  // Fresh authoritative server status settles stopUnconfirmed directly.
  await assert.rejects(() => stopRouting(async () => { throw new Error("timeout-2"); }), /did not save/);
  assert.equal(stateOf().stopUnconfirmed, true);
  noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "running");
  assert.equal(stateOf().stopUnconfirmed, false, "fresh authoritative server status clears stopUnconfirmed");
  assert.equal(stateOf().stopAsked, false, "and clears stopAsked");

  // showSavedRoute fenced by stale gen does not dispatch settings event or reconcile newer stop.
  const dispatched: unknown[] = [];
  const origDispatch = globalThis.dispatchEvent;
  globalThis.dispatchEvent = ((e: CustomEvent) => { dispatched.push(e.detail); return true; }) as typeof globalThis.dispatchEvent;
  try {
    await assert.rejects(() => stopRouting(async () => { throw new Error("timeout-3"); }), /did not save/);
    const oldGen = markStopUnconfirmed();
    let resolveOld!: (v: { agentBrowserEgress: "desktop" }) => void;
    showSavedRoute({ settings: () => new Promise((r) => { resolveOld = r; }) } as never, oldGen);
    let releaseNew!: () => void;
    const stopNew = stopRouting(() => new Promise<void>((r) => { releaseNew = r; }));
    resolveOld({ agentBrowserEgress: "desktop" });
    await new Promise(setImmediate);
    assert.deepEqual(dispatched, [], "stale showSavedRoute must not dispatch event for a newer stop");
    releaseNew();
    await stopNew;
    noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "running");
  } finally {
    globalThis.dispatchEvent = origDispatch;
  }
});

test("superseded failing Stop 1 does not call unfenced showSavedRoute or clear pending Stop 2", async () => {
  const stateOf = () => JSON.parse(renderToString(createElement(() => createElement("span", null, JSON.stringify(useBrowserEgress())))).replace(/^<span>|<\/span>$/g, "").replace(/&quot;/g, '"'));
  let rejectStop1!: (e: Error) => void;
  let resolveStop2!: (v: { agentBrowserEgress: "server" }) => void;
  let settingsReads = 0;
  let patchCount = 0;
  const client = {
    updateSettings: () => {
      patchCount++;
      if (patchCount === 1) return new Promise((_, rej) => { rejectStop1 = rej; });
      return new Promise((res) => { resolveStop2 = res; });
    },
    settings: async () => {
      settingsReads++;
      return { agentBrowserEgress: "server" };
    },
  } as never;
  const p1 = stopUsingMyConnection(client);
  const p2 = stopUsingMyConnection(client);
  assert.equal(patchCount, 2);
  // Stop 1 rejects while Stop 2's PATCH is still pending.
  rejectStop1(new Error("stop1 failed"));
  await assert.rejects(() => p1, /did not save/);
  await new Promise(setImmediate);
  assert.equal(settingsReads, 0, "superseded Stop 1 must not trigger unfenced showSavedRoute");
  assert.equal(stateOf().stopAsked, true, "Stop 2 remains pending");
  assert.equal(stateOf().stopUnconfirmed, false, "Stop 1 must not mark Stop 2 unconfirmed");
  resolveStop2({ agentBrowserEgress: "server" });
  await p2;
  noteRoute({ mode: "server", state: "down", effective: "server" }, routeCheckToken(), "running");
  assert.equal(stateOf().stopAsked, false);
});

test("reach-group onMode skips showSavedRoute on superseded Stop but always refreshes on failed Start/policy", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const src = readFileSync(resolve(import.meta.dirname, "../src/components/permissions/reach-group.tsx"), "utf8");
  assert.match(src, /if \(mode === "server"\) \{[\s\S]*markStopUnconfirmed\(myStop\)[\s\S]*if \(gen !== undefined\) showSavedRoute\(client, gen\);[\s\S]*\} else \{[\s\S]*showSavedRoute\(client, myStop\);/);
});

test("startUsingMyConnection reconciles returned mode before emitting desktop", async () => {
  const events: unknown[] = [];
  const origDispatch = globalThis.dispatchEvent;
  globalThis.dispatchEvent = ((e: CustomEvent) => { events.push(e.detail); return true; }) as typeof globalThis.dispatchEvent;
  try {
    const client = {
      routeState: () => ({ known: true, revision: 1, stopping: false }),
      settings: async () => ({ agentBrowserEgress: "server", agentBrowserEgressRevision: 1 }),
      updateSettings: async () => ({ agentBrowserEgress: "server", agentBrowserEgressRevision: 2 }),
    } as never;
    await assert.rejects(() => startUsingMyConnection(client), /stopped since/);
    assert.deepEqual(events, ["server"], "must not emit desktop when PATCH snapshot returns server");
    const rendered = renderToString(createElement(() => createElement("span", null, String(useBrowserEgress().here))));
    assert.equal(rendered, "<span>false</span>", "here must be reset to false");
  } finally {
    globalThis.dispatchEvent = origDispatch;
  }
});

test("the route in use comes before the setting", () => {
  assert.match(describeRoute({ mode: "desktop", state: "down", effective: "server" }, "desktop", false)!, /^No computer of yours is connected. Websites see Floq's server/);
});

test("a slow answer counts, one asked for before a change does not, and only one question is open", async () => {
  const settle = () => new Promise(setImmediate), open: ((v: string | Error) => void)[] = [], got: string[] = [];
  const poll = createLatestPoll(() => new Promise<string>((ok, no) => open.push((v) => (v instanceof Error ? no(v) : ok(v)))), (a) => got.push(a), () => got.push("failed"));
  poll.poll(); poll.poll(); poll.poll(); assert.equal(open.length, 1);
  open.shift()!("slow"); await settle(); assert.deepEqual(got, ["slow"]);
  poll.poll(); poll.refresh(); poll.refresh(); open.shift()!("old"); await settle(); assert.equal(open.length, 1);
  open.shift()!("new"); await settle(); assert.deepEqual(got, ["slow", "new"]);
  poll.poll(); open.shift()!(new Error("offline")); await settle(); assert.deepEqual(got, ["slow", "new", "failed"]);
  poll.poll(); poll.stop(); open.shift()!("late"); await settle(); poll.poll(); assert.deepEqual([got.length, open.length], [3, 0]);
});

test("a stopped route stays in the list until the browser has left it", () => {
  const still = { mode: "server", state: "down", effective: "desktop", machine: "Studio" } as const;
  assert.equal(routeSwitching(still), true);
  assert.match(describeRoute(still, "server", false)!, /^Switching to Floq's server. The setting is saved.*Studio/);
  assert.equal(describeRoute({ ...still, effective: "server" }, "server", false), null);
  assert.equal(routeSwitching({ mode: "desktop", state: "down", effective: "desktop" }), false);
});

const rule = (expiresAt: string, status = "active") => ({ id: expiresAt, expiresAt, status }) as never;
test("this computer's clock only decides when to ask the runtime again", () => {
  const now = Date.parse("2026-01-01T10:00:00Z");
  assert.equal(nextStandingCheck([rule("2026-01-01T10:00:20Z"), rule("2026-01-01T12:00:00Z")], now), 20_500);
  assert.equal(nextStandingCheck([rule("2026-01-01T12:00:00Z")], now), 60_000, "a slow clock must not hide the end for long");
  assert.equal(nextStandingCheck([rule("2026-01-01T09:00:00Z")], now), 15_000, "past here, still active there: ask again, without hurry");
  assert.equal(nextStandingCheck([rule("2026-01-01T12:00:00Z", "revoked")], now), null);
});

test("WhatsApp: messages to the user's own number are a grant of their own", () => {
  const status = { alwaysAllowSend: false, assistantPhoneSet: true, messageMe: true };
  assert.match(describeWhatsappGrant(status), /^To you: without asking/);
  assert.equal(describeWhatsappGrant({ ...status, assistantPhoneSet: false }), "Asks first");
  assert.equal(describeWhatsappGrant({ ...status, messageMe: false }), "Asks first");
  assert.equal(describeWhatsappGrant({ ...status, alwaysAllowSend: true }), "To anyone: without asking, up to 10 a minute, then asks");
});
