import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = file => readFileSync(new URL("../src-tauri/" + file, import.meta.url), "utf8");

test("all registered commands belong to the correct desktop window", () => {
  const handlers = read("src/lib.rs").split("tauri::generate_handler![")[1].split("])")[0];
  const commands = handlers.split(",").map(line => line.trim().split("::").at(-1)).filter(Boolean);
  const bridge = ["island_intent", "island_set_layout", "island_log"];
  const permissions = read("permissions/island.toml").split("[[permission]]").slice(1);
  for (const [file, window, id, expected] of [
    ["default", "main", "allow-main-commands", commands.filter(name => !bridge.includes(name))],
    ["island", "island", "allow-island-bridge", bridge],
  ]) {
    const capability = JSON.parse(read("capabilities/" + file + ".json"));
    assert.deepEqual(capability.windows, [window]);
    assert.deepEqual(capability.permissions.filter(p => p.startsWith("allow-")), [id]);
    const section = permissions.find(p => p.includes('identifier = "' + id + '"'));
    const allowed = section.split("commands.allow = [")[1].split("]")[0];
    assert.deepEqual([...allowed.matchAll(/"([^"]+)"/g)].map(m => m[1]).sort(), expected.sort());
  }
  assert.ok(bridge.every(name => commands.includes(name)));
});
