import test from "node:test";
import assert from "node:assert/strict";
import { permissionChoices, permissionOf } from "../../src/lib/permission-modes.ts";
import { PERMISSION_MODES, supportsPermissionMode } from "../../runtime/src/permissionModes.ts";

test("the app offers exactly the modes that the runtime takes", () => {
  for (const provider of ["claude", "codex", "opencode", "antigravity", "acp"] as const) {
    assert.deepEqual(permissionChoices(provider).map((c) => c.id), PERMISSION_MODES.filter((m) => supportsPermissionMode(provider, m)));
  }
  assert.deepEqual(permissionChoices("shell"), []);
});

test("a chat shows its own mode, else the setting", () => {
  const settings = { claudeAutoApprove: true, codexAutoApprove: false } as never;
  assert.equal(permissionOf("claude", null, settings)?.id, "bypass");
  assert.equal(permissionOf("codex", null, settings)?.id, "ask");
  assert.equal(permissionOf("claude", "plan", settings)?.id, "plan");
  assert.equal(permissionOf("opencode", "auto", settings)?.id, "ask");
});
