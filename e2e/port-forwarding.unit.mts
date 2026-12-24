// Run: node --experimental-strip-types --test e2e/port-forwarding.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The desktop bridge must exist before the module loads: it checks once whether forwarding is supported.
let stopFails: unknown = null;
const bridge = { invoke: async (cmd: string) => { if (cmd === "port_forward_stop" && stopFails) throw stopFails; } };
Object.assign(globalThis, { isTauri: true, window: globalThis, __TAURI_INTERNALS__: bridge });
const { startForward, stopForward, usePortForwarding } = await import("../src/lib/port-forwarding.ts");

function forwarded(): string[] {
  let ports: string[] = [];
  renderToStaticMarkup(createElement(() => { ports = Object.keys(usePortForwarding().forwarded); return null; }));
  return ports;
}

test("a port that could not be stopped stays listed, and the caller hears why", async () => {
  await startForward({ portTunnelUrl: () => "ws://x" } as never, "s1", 5173);
  assert.deepEqual(forwarded(), ["5173"]);
  stopFails = "listener is busy";
  await assert.rejects(stopForward(5173), /listener is busy/);
  assert.deepEqual(forwarded(), ["5173"]);
  stopFails = null;
  await stopForward(5173);
  assert.deepEqual(forwarded(), []);
});
