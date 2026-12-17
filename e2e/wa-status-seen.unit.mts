import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSeenStatusIds, saveSeenStatusIds, statusSeenKey, unseenStatusCount } from "../src/plugins/whatsapp/status-seen.ts";

test("seen status ids persist independently per WAHA account", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
  saveSeenStatusIds("one", new Set(["a"]), storage);
  assert.deepEqual([...loadSeenStatusIds("one", storage)], ["a"]);
  assert.equal(loadSeenStatusIds("two", storage).size, 0);
  assert.equal(statusSeenKey("one"), "waha-status-seen:one");
});

test("unseen status count excludes statuses already seen", () => {
  const groups = [{ poster: { chatId: "a" }, items: [{ id: "1" }, { id: "2" }] }, { poster: { chatId: "b" }, items: [{ id: "3" }] }] as never[];
  assert.equal(unseenStatusCount(groups as never, new Set(["2"])), 2);
  assert.equal(unseenStatusCount(groups as never, new Set(["1", "2", "3"])), 0);
});
