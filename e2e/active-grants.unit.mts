// Run: node --experimental-strip-types --test e2e/active-grants.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { expireStandingApprovals, nextStandingExpiry } from "../src/lib/standing-approvals.ts";

let relayFails = false;
Object.assign(globalThis, {
  isTauri: true, window: globalThis, dispatchEvent: () => true, localStorage: { getItem: () => null, setItem: () => undefined },
  __TAURI_INTERNALS__: { invoke: async () => { if (relayFails) throw "busy"; } },
});
const { describeRoute, stopRouting } = await import("../src/lib/browser-egress.ts");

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

const rule = (id: string, expiresAt: string, status = "active") => ({ id, expiresAt, status }) as never;
test("a rule stops being active when its time runs out, without news from the runtime", () => {
  const items = [rule("a", "2026-01-01T10:00:00Z"), rule("b", "2026-01-01T12:00:00Z"), rule("c", "2026-01-01T09:00:00Z", "revoked")];
  assert.equal(nextStandingExpiry(items), Date.parse("2026-01-01T10:00:00Z"));
  const later = expireStandingApprovals(items, Date.parse("2026-01-01T10:00:00Z"));
  assert.deepEqual(later.map((i) => i.status), ["expired", "active", "revoked"]);
  assert.equal(nextStandingExpiry(later), Date.parse("2026-01-01T12:00:00Z"));
  assert.equal(nextStandingExpiry([]), null);
});
