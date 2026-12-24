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
