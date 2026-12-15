// Run: node --experimental-strip-types --test e2e/terminal-unicode.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { registerUnicode11 } from "../src/lib/terminal-unicode.ts";

const require = createRequire(import.meta.url);

function createHeadlessXterm(cols = 80, rows = 10) {
  const g = globalThis as Record<string, unknown>;
  if (!g.window) g.window = globalThis;
  if (!g.self) g.self = globalThis;
  const { Terminal } = require("../node_modules/@xterm/xterm/lib/xterm.js") as typeof import("@xterm/xterm");
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  registerUnicode11(term);
  return term;
}

test("registerUnicode11 gives emojis, VS16 pairs and CJK width 2 while keeping box drawing width 1", async () => {
  const term = createHeadlessXterm();
  const cases: Array<[string, number]> = [
    ["🔍", 2],
    ["✅", 2],
    ["⚡", 2],
    ["⚠️", 2],
    ["⚙️", 2],
    ["日", 2],
    ["┃", 1],
    ["▣", 1],
    ["█", 1],
  ];
  for (const [glyph, expectedWidth] of cases) {
    await new Promise<void>((resolve) => term.write("\x1b[2J\x1b[1;1H" + glyph + "X", resolve));
    assert.equal(term.buffer.active.cursorX - 1, expectedWidth, `expected ${glyph} to advance cursor by ${expectedWidth}`);
  }
});
