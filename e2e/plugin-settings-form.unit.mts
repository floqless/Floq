// Run: node --experimental-strip-types --test e2e/plugin-settings-form.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PluginSettingDecl } from "../src/lib/runtime/types.ts";
import { draftToValues, initialDraft, isDirty } from "../src/plugins/settings-form.ts";

const jevManifest = JSON.parse(
  readFileSync(new URL("../runtime/src/plugins/jev-router/plugin.json", import.meta.url), "utf8"),
) as { settings: PluginSettingDecl[] };

test("unset boolean settings with default: true render ON and persist true on save", () => {
  const draft = initialDraft(jevManifest.settings, {});
  assert.equal(draft.applyEffort, "true");
  assert.equal(draft.sendRole, "true");
  assert.equal(isDirty(jevManifest.settings, draft, {}), false);

  // Changing another field preserves the defaulted true booleans when saving
  const next = { ...draft, confidenceFloor: "0.7" };
  assert.equal(isDirty(jevManifest.settings, next, {}), true);
  const { values, errors } = draftToValues(jevManifest.settings, next);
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
