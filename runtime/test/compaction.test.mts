import assert from "node:assert/strict";
import test from "node:test";
import { COMPACTION_PLUGIN, compactionView, parseCompactionUpdate, withCompaction } from "../src/compaction.js";

const installed = { version: 2, plugins: { [COMPACTION_PLUGIN]: [{ scope: "user" }] } };

test("the view reads what Claude's own files say, with the plugin's defaults", () => {
  assert.deepEqual(compactionView({}, {}, false), { installed: false, enabled: false, hasKey: false, compactAtPercent: 60, keepThreshold: 0.5, preserveRecentMessages: 6, minReductionRatio: 0.25 });
  const settings = { enabledPlugins: { [COMPACTION_PLUGIN]: true }, pluginConfigs: { [COMPACTION_PLUGIN]: { options: { keepThreshold: 0.6, compactAtPercent: "x" } } } };
  const view = compactionView(settings, installed, true);
  assert.deepEqual([view.installed, view.enabled, view.keepThreshold, view.compactAtPercent], [true, true, 0.6, 60]);
  assert.equal(compactionView(settings, {}, true).enabled, false, "switched on but gone from the disk");
});

test("a change keeps every other setting, plugin and option", () => {
  const before = { theme: "dark", enabledPlugins: { "other@x": true }, pluginConfigs: { "other@x": { options: { a: 1 } }, [COMPACTION_PLUGIN]: { options: { model: "jev-latest", keepThreshold: 0.5 } } } };
  const after = withCompaction(before, { enabled: true, options: { keepThreshold: 0.7 } });
  assert.deepEqual(after, { theme: "dark", enabledPlugins: { "other@x": true, [COMPACTION_PLUGIN]: true }, pluginConfigs: { "other@x": { options: { a: 1 } }, [COMPACTION_PLUGIN]: { options: { model: "jev-latest", keepThreshold: 0.7 } } } });
  assert.deepEqual(before.enabledPlugins, { "other@x": true });
});

test("wrong values are refused by name, never by value", () => {
  assert.deepEqual(parseCompactionUpdate({ enabled: true, compactAtPercent: 70, key: " k " }), { enabled: true, options: { compactAtPercent: 70 }, key: "k" });
  for (const body of [null, [], { enabled: 1 }, { compactAtPercent: 5 }, { compactAtPercent: 60.5 }, { keepThreshold: NaN }, { key: "" }, { other: 1 }]) assert.throws(() => parseCompactionUpdate(body), (e: Error) => !/60\.5|NaN/.test(e.message));
});
