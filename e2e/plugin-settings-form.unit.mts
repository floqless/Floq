// Run: node --experimental-strip-types --test e2e/plugin-settings-form.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import type { PluginSettingDecl } from "../src/lib/runtime/types.ts";
import { draftToValues, initialDraft, isDirty } from "../src/plugins/settings-form.ts";

const settings: PluginSettingDecl[] = [
  { key: "applyEffort", type: "boolean", label: "Apply effort", default: true },
  { key: "sendRole", type: "boolean", label: "Send role", default: true },
  { key: "confidenceFloor", type: "number", label: "Confidence floor", default: 0.6 },
];

test("unset boolean settings with default: true render ON and persist true on save", () => {
  const draft = initialDraft(settings, {});
  assert.equal(draft.applyEffort, "true");
  assert.equal(draft.sendRole, "true");
  assert.equal(isDirty(settings, draft, {}), false);

  // Changing another field preserves the defaulted true booleans when saving
  const next = { ...draft, confidenceFloor: "0.7" };
  assert.equal(isDirty(settings, next, {}), true);
  const { values, errors } = draftToValues(settings, next);
  assert.deepEqual(errors, {});
  assert.equal(values.applyEffort, true);
  assert.equal(values.sendRole, true);
  assert.equal(values.confidenceFloor, 0.7);
});

test("explicitly saved false overrides default: true, and unset boolean without default stays false", () => {
  const decls: PluginSettingDecl[] = [
    { key: "onByDefault", type: "boolean", label: "On by default", default: true },
    { key: "offByDefault", type: "boolean", label: "Off by default" },
  ];
  assert.deepEqual(initialDraft(decls, {}), { onByDefault: "true", offByDefault: "false" });
  assert.deepEqual(initialDraft(decls, { onByDefault: false, offByDefault: true }), {
    onByDefault: "false",
    offByDefault: "true",
  });
  assert.equal(isDirty(decls, { onByDefault: "false", offByDefault: "false" }, {}), true);
  assert.equal(isDirty(decls, { onByDefault: "false", offByDefault: "true" }, { onByDefault: false, offByDefault: true }), false);
});
