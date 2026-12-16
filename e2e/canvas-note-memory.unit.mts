import test from "node:test";
import assert from "node:assert/strict";
import { canvasMemoryMetaLabel, MEMORY_DISABLED_HINT } from "../src/lib/canvas-note-memory.ts";

test("memory card metadata shows type, pin, author, and update date", () => {
  assert.equal(canvasMemoryMetaLabel({ memoryId: "m", memoryType: "decision", memoryPinned: true, memoryAuthor: "Ada", memoryUpdatedAt: "2026-01-02T00:00:00.000Z" }), `decision · pinned · by Ada · updated ${new Date("2026-01-02T00:00:00.000Z").toLocaleDateString()}`);
});

test("unlinked cards have no memory metadata and disabled hint is concise", () => {
  assert.equal(canvasMemoryMetaLabel({ memoryId: null }), null);
  assert.match(MEMORY_DISABLED_HINT, /disabled on this server/);
});
