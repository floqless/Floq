// Run: node --experimental-strip-types --test e2e/active-grants.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { nextStandingCheck } from "../src/lib/standing-approvals.ts";
import { describeWhatsappGrant } from "../src/lib/whatsapp-grant.ts";

let relayFails = false;
Object.assign(globalThis, {
  isTauri: true, window: globalThis, dispatchEvent: () => true, localStorage: { getItem: () => null, setItem: () => undefined },
  __TAURI_INTERNALS__: { invoke: async () => { if (relayFails) throw "busy"; } },
});
const { describeRoute, routeSwitching, stopRouting } = await import("../src/lib/browser-egress.ts");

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
  assert.equal(describeWhatsappGrant({ ...status, alwaysAllowSend: true }), "To anyone: without asking");
});
