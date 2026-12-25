// Run: node --experimental-strip-types --test e2e/local-mode.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  CONNECT_TO_SERVER_NOTE,
  LOCAL_MODE_CAPABILITY,
  LOCAL_MODE_NO_ACCOUNTS_NOTE,
  describeLocalRuntimeState,
  isHiddenInLocalMode,
  isLocalMode,
  shouldShowLocalFirstStart,
  vaultUnlockMode,
} from "../src/lib/local-mode.ts";
import { searchSettings, visibleEntries } from "../src/lib/settings-index.ts";
import { missingSectionNote } from "../src/lib/settings-routes.ts";

test("local mode is decided strictly by runtime capabilities, never URL", () => {
  assert.equal(isLocalMode(undefined), false);
  assert.equal(isLocalMode(null), false);
  assert.equal(isLocalMode([]), false);
  assert.equal(isLocalMode(["browser", "session-provider-switch"]), false);
  assert.equal(isLocalMode([LOCAL_MODE_CAPABILITY]), true);
  assert.equal(isLocalMode(["browser", "local-mode"]), true);
});

test("hidden sections and rows in local mode", () => {
  for (const s of ["account", "organization", "users"]) {
    assert.equal(isHiddenInLocalMode(s), true, `${s} hidden in local mode`);
  }
  assert.equal(isHiddenInLocalMode("permissions", "browser-egress"), true, "egress hidden in local mode");
  assert.equal(isHiddenInLocalMode("permissions", "browser-agent"), false);
  assert.equal(isHiddenInLocalMode("runtime"), false);
  assert.equal(isHiddenInLocalMode("agents"), false);
});

test("settings search hides account, organization, users and egress in local mode", () => {
  const local = visibleEntries({ admin: true, desktopWindows: true, localMode: true });
  assert.equal(local.some((e) => e.section === "account"), false);
  assert.equal(local.some((e) => e.section === "organization"), false);
  assert.equal(local.some((e) => e.section === "users"), false);
  assert.equal(local.some((e) => e.id === "browser-egress"), false);
  assert.equal(searchSettings("password", { admin: true, desktopWindows: true, localMode: true }).length, 0);
  assert.equal(searchSettings("internet connection", { admin: true, desktopWindows: true, localMode: true }).length, 0);

  // Server mode unchanged.
  const server = visibleEntries({ admin: true, desktopWindows: true, localMode: false });
  assert.equal(server.some((e) => e.section === "account"), true);
  assert.equal(server.some((e) => e.section === "organization"), true);
  assert.equal(server.some((e) => e.section === "users"), true);
  assert.equal(server.some((e) => e.id === "browser-egress"), true);
});

test("old links to account, organization and users explain that local mode has no accounts", () => {
  for (const s of ["account", "organization", "users"]) {
    assert.equal(missingSectionNote(s, ["agents", "runtime"], { localMode: true }), LOCAL_MODE_NO_ACCOUNTS_NOTE);
  }
  assert.match(missingSectionNote("account", ["agents", "runtime"], { localMode: false })!, /Account settings are not available here\./);
  assert.match(missingSectionNote("nonexistent", ["agents", "runtime"], { localMode: true })!, /There is no settings section named/);
});

test("local runtime states have clear user-facing text", () => {
  assert.match(describeLocalRuntimeState("starting").title, /Starting/);
  assert.match(describeLocalRuntimeState("stopped").title, /stopped/i);
  assert.match(describeLocalRuntimeState("needs_repair").title, /needs repair/i);
  assert.match(describeLocalRuntimeState("running").title, /in use/i);
  assert.match(CONNECT_TO_SERVER_NOTE, /Projects here stay here/);
});

test("first start prompt appears once in local mode until provider connected or skipped", () => {
  assert.equal(shouldShowLocalFirstStart({ localMode: true, hasProvider: false, dismissed: false }), true);
  assert.equal(shouldShowLocalFirstStart({ localMode: true, hasProvider: true, dismissed: false }), false);
  assert.equal(shouldShowLocalFirstStart({ localMode: true, hasProvider: false, dismissed: true }), false);
  assert.equal(shouldShowLocalFirstStart({ localMode: false, hasProvider: false, dismissed: false }), false);
});

test("localHostToRuntimeState keeps starting until health proof and maps unhealthy to needs_repair", async () => {
  const { LOCAL_HOST_COMMANDS, LOCAL_HOST_PROGRESS_EVENT, localHostToRuntimeState } = await import("../src/lib/local-mode.ts");
  assert.equal(LOCAL_HOST_COMMANDS.session, "local_session");
  assert.equal(LOCAL_HOST_COMMANDS.vaultProof, "local_vault_proof");
  assert.equal(LOCAL_HOST_PROGRESS_EVENT, "local-host-progress");
  assert.equal(localHostToRuntimeState({ state: "starting" }), "starting");
  assert.equal(localHostToRuntimeState({ state: "running", healthy: false }), "starting");
  assert.equal(localHostToRuntimeState({ state: "running" }), "starting");
  assert.equal(localHostToRuntimeState({ state: "running", healthy: true }), "running");
  assert.equal(localHostToRuntimeState({ state: "unhealthy" }), "needs_repair");
  assert.equal(localHostToRuntimeState({ state: "stopped" }), "stopped");
});

test("vaultUnlockMode uses proof in local mode and password otherwise", () => {
  assert.equal(vaultUnlockMode(undefined), "password");
  assert.equal(vaultUnlockMode([]), "password");
  assert.equal(vaultUnlockMode(["vault-view"]), "password");
  assert.equal(vaultUnlockMode(["local-mode", "vault-view"]), "proof");
});

test("RuntimeClient.unlockVaultWithProof posts nonce and proof without password", async () => {
  const { RuntimeClient } = await import("../src/lib/runtime/client.ts");
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify({ unlockToken: "tok_123", expiresAt: "2026-12-25T00:00:00Z" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const client = new RuntimeClient("http://127.0.0.1:8787", "session-tok");
    const res = await client.unlockVaultWithProof({ nonce: "n1", proof: "p1" });
    assert.equal(res.unlockToken, "tok_123");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "POST");
    assert.match(seen[0].url, /\/v1\/vault\/unlock$/);
    assert.deepEqual(seen[0].body, { nonce: "n1", proof: "p1" });
    assert.equal("password" in (seen[0].body as Record<string, unknown>), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("slice 7 gating keeps localMode consistent across command palette, browser section, network egress, and first start", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const root = resolve(import.meta.dirname, "..");
  const palette = readFileSync(resolve(root, "src/components/sidebar/command-palette.tsx"), "utf8");
  assert.match(palette, /searchSettings\(query,\s*\{[^}]*localMode[^}]*\}\)/, "command palette passes localMode to searchSettings");
  const browserSection = readFileSync(resolve(root, "src/components/settings/browser-section.tsx"), "utf8");
  assert.match(browserSection, /!localMode\s*&&\s*\(\s*<SettingRow label="Internet connection"/, "browser section gates Internet connection row in local mode");
  const networkEgress = readFileSync(resolve(root, "src/components/window/network-egress.tsx"), "utf8");
  assert.match(networkEgress, /if\s*\(localMode\)/, "network egress gates local mode before Use my connection button");
  const app = readFileSync(resolve(root, "src/App.tsx"), "utf8");
  assert.ok(app.indexOf("<LocalFirstStartHost") < app.indexOf("<AutoApproveNotice"), "LocalFirstStartHost renders before AutoApproveNotice in App.tsx");
  assert.match(app, /const infoResolved = infoState !== "loading";/, "App derives infoResolved from /v1/info infoState, not sessions polling");
  assert.doesNotMatch(app, /connectionState === "failed" \|\| !online/, "App does not use sessions online/connectionState for infoResolved");
  assert.match(app, /infoResolved\s*&&\s*\(!localMode \|\| firstStartSettled\)\s*&&\s*<AutoApproveNotice/, "AutoApproveNotice waits for infoResolved and LocalFirstStart in local mode");
  const store = readFileSync(resolve(root, "src/lib/runtime/store.tsx"), "utf8");
  assert.match(store, /setInfoState\("loading"\)/, "store resets infoState per client");
  assert.match(store, /setInfoState\("loaded"\)/, "store marks infoState loaded when /v1/info succeeds");
  assert.match(store, /prev === "loaded" \? "loaded" : "failed"/, "store marks infoState failed when initial /v1/info fails");
  const firstStart = readFileSync(resolve(root, "src/components/onboarding/local-first-start.tsx"), "utf8");
  assert.match(firstStart, /<DialogTitle/, "LocalFirstStartHost includes DialogTitle");
  assert.match(firstStart, /<DialogDescription/, "LocalFirstStartHost includes DialogDescription");
  assert.doesNotMatch(firstStart, /onConnectProvider=\{\(\) => finish\(/, "Connect a provider must not mark first-start done before connection is confirmed");
  assert.doesNotMatch(firstStart, /const settled = [^;]*connectingProvider/, "connectingProvider must not permanently settle first-start");
  assert.match(firstStart, /if \(!hasProvider\) setConnectingProvider\(false\)/, "closing settings without connecting restores the prompt");
});
