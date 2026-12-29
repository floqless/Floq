import test from "node:test";
import assert from "node:assert/strict";
import { inheritedPermissionMode, opencodePermissions, permissionArgs, permissionModeFor } from "../src/permissionModes.ts";
import { antigravitySettings, opencodeConfigContent } from "../src/cliProviders.ts";
import { getProviderDefinition } from "../src/providers.ts";

const config = { providers: { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy", shell: "bash" } } as never;
const args = (provider: "claude" | "codex" | "opencode" | "antigravity", profile: object) => getProviderDefinition(provider, config).buildArgs(profile as never, "sid");

test("the chat's own mode wins over the user's setting; one the agent does not have is never more than asking", () => {
  assert.equal(permissionModeFor("claude", null, { claudeAutoApprove: true }), "bypass");
  assert.equal(permissionModeFor("claude", null, { claudeAutoApprove: false }), "ask");
  assert.equal(permissionModeFor("claude", "edits", { claudeAutoApprove: true }), "edits");
  assert.equal(permissionModeFor("opencode", "auto", { opencodeAutoApprove: true }), "ask");
  assert.equal(permissionModeFor("codex", "nonsense", { codexAutoApprove: false }), "ask");
});

test("every CLI is told its mode, because Claude Code and Antigravity start in their own auto mode otherwise", () => {
  assert.deepEqual(permissionArgs("claude", { claudeAutoApprove: false }), ["--permission-mode", "manual"]);
  assert.deepEqual(permissionArgs("claude", { permissionMode: "auto", claudeAutoApprove: true }), ["--permission-mode", "auto"]);
  assert.ok(args("claude", { permissionMode: "bypass" }).includes("--dangerously-skip-permissions"));
  assert.ok(args("codex", { permissionMode: "bypass" }).includes("--dangerously-bypass-approvals-and-sandbox"));
  // Hooks of projects and skills need no second approval there, and only there.
  assert.deepEqual((["ask", "edits", "auto", "bypass"] as const).map((permissionMode) => args("codex", { permissionMode }).includes("--dangerously-bypass-hook-trust")), [false, false, false, true]);
  assert.ok(args("codex", { permissionMode: "ask" }).join(" ").includes("--sandbox read-only --ask-for-approval on-request"));
  assert.ok(args("opencode", { permissionMode: "bypass" }).includes("--auto"));
  assert.ok(!args("opencode", { permissionMode: "ask", opencodeAutoApprove: true }).includes("--auto"));
  assert.equal(JSON.parse(antigravitySettings({ hasApiKey: false, trustedWorkspaces: [], mode: "ask" })!).agentMode, "default");
  assert.equal(antigravitySettings({ hasApiKey: false, trustedWorkspaces: [], mode: "auto" }), null);
});

test("OpenCode asks by its rules, and its own subagents stay off in every mode", () => {
  assert.deepEqual([opencodePermissions("ask").edit, opencodePermissions("ask").bash], ["ask", "ask"]);
  assert.deepEqual([opencodePermissions("edits").edit, opencodePermissions("edits").bash], ["allow", "ask"]);
  for (const mode of ["ask", "edits", "bypass"] as const) assert.equal(JSON.parse(opencodeConfigContent(null, false, mode)).permission.task, "deny");
});

test("a recruit gets no more than its recruiter chose", () => {
  assert.equal(inheritedPermissionMode({ provider: "claude", permission_mode: "ask" }, "opencode"), "ask");
  assert.equal(inheritedPermissionMode({ provider: "claude", permission_mode: "bypass" }, "claude"), "bypass");
  assert.equal(inheritedPermissionMode({ provider: "claude", permission_mode: "bypass" }, "codex"), null);
  assert.equal(inheritedPermissionMode({ provider: "claude", permission_mode: null }, "claude"), null);
});
