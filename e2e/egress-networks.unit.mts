import { test } from "node:test";
import assert from "node:assert/strict";
import { blockedNetworksToAsk, isPrivateV4, networkOf, parseNetwork, topDestinations } from "../src/lib/browser-egress.ts";

test("private network entries follow the desktop guard rules", () => {
  assert.equal(parseNetwork("10.1.32.0/24"), "10.1.32.0/24");
  assert.equal(parseNetwork(" 10.1.32.254 "), "10.1.32.254");
  assert.equal(parseNetwork("10.0.0.0/4"), null);
  assert.equal(parseNetwork("127.0.0.1"), null);
  assert.equal(parseNetwork("169.254.169.254"), null);
  assert.equal(parseNetwork("10.1.32.300"), null);
  assert.equal(parseNetwork("sap.intra"), null);
});

test("a blocked VPN destination offers its /24", () => {
  assert.equal(networkOf("10.1.32.254:44300"), "10.1.32.0/24");
  assert.equal(networkOf("www.google.com"), null);
  const hosts = topDestinations([{ host: "10.1.32.254", port: 44300, bytes: 0, start: 0, end: 0, result: "denied" }]);
  assert.equal(networkOf(hosts[0].host), "10.1.32.0/24");
});

test("a refused private address asks once per network; public and allowed ones never", () => {
  const r = (host: string, port: number, result: string) => ({ host, port, bytes: 0, start: 0, end: 0, result });
  const recent = [r("10.1.32.254", 44300, "denied"), r("10.1.32.10", 443, "denied"), r("8.8.8.8", 25, "denied"), r("10.2.0.1", 443, "ok"), r("www.facebook.com", 443, "denied")];
  assert.deepEqual(blockedNetworksToAsk(recent, [], new Set()), [{ network: "10.1.32.0/24", host: "10.1.32.254:44300" }]);
  assert.deepEqual(blockedNetworksToAsk(recent, ["10.1.32.0/24"], new Set()), []);
  assert.deepEqual(blockedNetworksToAsk(recent, [], new Set(["10.1.32.0/24"])), []);
  assert.equal(isPrivateV4("172.20.1.1"), true);
  assert.equal(isPrivateV4("172.32.1.1"), false);
});
