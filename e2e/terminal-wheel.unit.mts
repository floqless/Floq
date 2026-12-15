// Run: node --experimental-strip-types --test e2e/terminal-wheel.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  altWheelSequence,
  applyMouseEncodingMode,
  cellFromPoint,
  consumeWheelSteps,
  createWheelAccumulator,
  mouseWheelReport,
  pixelsFromPoint,
  routeTerminalWheel,
  sgrMouseReport,
  TERMINAL_WHEEL_MAX_STEPS,
  TERMINAL_WHEEL_PIXEL_STEP,
} from "../src/lib/terminal-wheel.ts";

const require = createRequire(import.meta.url);

function createHeadlessXterm(cols = 80, rows = 24) {
  const g = globalThis as Record<string, unknown>;
  if (!g.window) g.window = globalThis;
  if (!g.self) g.self = globalThis;
  const { Terminal } = require("../node_modules/@xterm/xterm/lib/xterm.js") as typeof import("@xterm/xterm");
  return new Terminal({ cols, rows, allowProposedApi: true });
}

test("consumeWheelSteps accumulates precision trackpad deltas and resets remainder on direction reversal", () => {
  const acc = createWheelAccumulator();
  // 4 events of -6px = -24px -> 1 step up
  assert.equal(consumeWheelSteps(acc, { deltaY: -6, deltaMode: 0 }, 24), 0);
  assert.equal(consumeWheelSteps(acc, { deltaY: -6, deltaMode: 0 }, 24), 0);
  assert.equal(consumeWheelSteps(acc, { deltaY: -6, deltaMode: 0 }, 24), 0);
  assert.equal(consumeWheelSteps(acc, { deltaY: -6, deltaMode: 0 }, 24), -1);

  // Leftover positive remainder is cleared immediately when user reverses direction
  assert.equal(consumeWheelSteps(acc, { deltaY: 18, deltaMode: 0 }, 24), 0);
  assert.equal(consumeWheelSteps(acc, { deltaY: -TERMINAL_WHEEL_PIXEL_STEP, deltaMode: 0 }, 24), -1);

  // Mouse notch (100px) yields multiple steps, clamped to maxSteps
  assert.equal(consumeWheelSteps(acc, { deltaY: 100, deltaMode: 0 }, 24), 4);
  assert.equal(consumeWheelSteps(acc, { deltaY: 5000, deltaMode: 0 }, 24), TERMINAL_WHEEL_MAX_STEPS);

  // Line and page modes
  assert.equal(consumeWheelSteps(acc, { deltaY: -3, deltaMode: 1 }, 24), -3);
  assert.equal(consumeWheelSteps(acc, { deltaY: 1, deltaMode: 2 }, 24), TERMINAL_WHEEL_MAX_STEPS);
});

test("routeTerminalWheel keeps Claude/Codex normal scrollback native and routes OpenCode/alt-screen cleanly", () => {
  const base = { shiftKey: false, ctrlKey: false, metaKey: false };
  // Normal buffer without mouse mode (Claude Code, Codex, Shell) -> native xterm viewport scroll
  assert.equal(routeTerminalWheel({ ...base, bufferType: "normal", mouseTrackingMode: "none" }), "native");
  // OpenCode: alternate screen + mouse tracking -> SGR mouse reports
  assert.equal(routeTerminalWheel({ ...base, bufferType: "alternate", mouseTrackingMode: "any" }), "mouse");
  assert.equal(routeTerminalWheel({ ...base, bufferType: "alternate", mouseTrackingMode: "vt200" }), "mouse");
  assert.equal(routeTerminalWheel({ ...base, bufferType: "alternate", mouseTrackingMode: "drag" }), "mouse");
  // Alternate screen without mouse mode -> Up/Down arrow keys
  assert.equal(routeTerminalWheel({ ...base, bufferType: "alternate", mouseTrackingMode: "none" }), "alt-keys");
  // Shift+wheel in normal buffer with mouse mode -> Floq scrollback
  assert.equal(routeTerminalWheel({ ...base, shiftKey: true, bufferType: "normal", mouseTrackingMode: "any" }), "scrollback");
  // Shift+wheel in alternate buffer -> ignore (no scrollback)
  assert.equal(routeTerminalWheel({ ...base, shiftKey: true, bufferType: "alternate", mouseTrackingMode: "any" }), "ignore");
  // Ctrl/Cmd+wheel -> never hijack zoom
  assert.equal(routeTerminalWheel({ ...base, ctrlKey: true, bufferType: "alternate", mouseTrackingMode: "any" }), "native");
  assert.equal(routeTerminalWheel({ ...base, metaKey: true, bufferType: "alternate", mouseTrackingMode: "any" }), "native");
  // X10 does not report wheel
  assert.equal(routeTerminalWheel({ ...base, bufferType: "alternate", mouseTrackingMode: "x10" }), "ignore");
});

test("mouseWheelReport and altWheelSequence format SGR 1006, SGR pixels, X10 and cursor sequences", () => {
  assert.equal(
    mouseWheelReport({ encoding: "sgr", up: true, col: 12, row: 7 }),
    "\x1b[<64;12;7M",
  );
  assert.equal(
    mouseWheelReport({ encoding: "sgr", up: false, col: 12, row: 7, altKey: true }),
    "\x1b[<73;12;7M",
  );
  assert.equal(
    mouseWheelReport({ encoding: "sgr_pixels", up: true, col: 12, row: 7, x: 120, y: 88 }),
    "\x1b[<64;120;88M",
  );
  assert.equal(
    mouseWheelReport({ encoding: "default", up: true, col: 10, row: 5 }),
    "\x1b[M`*%",
  );
  assert.equal(
    mouseWheelReport({ encoding: "default", up: true, col: 250, row: 5 }),
    null,
  );
  assert.equal(sgrMouseReport(0, 3, 4, true, {}), "\x1b[<0;3;4m");
  assert.equal(altWheelSequence(true, false), "\x1b[A");
  assert.equal(altWheelSequence(false, false), "\x1b[B");
  assert.equal(altWheelSequence(true, true), "\x1bOA");
  assert.equal(altWheelSequence(false, true), "\x1bOB");
});

test("cellFromPoint and pixelsFromPoint clamp within terminal bounds including CSS-scaled rects", () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  assert.deepEqual(cellFromPoint(100, 50, rect, 80, 24), [1, 1]);
  assert.deepEqual(cellFromPoint(299, 149, rect, 80, 24), [80, 24]);
  assert.deepEqual(cellFromPoint(500, 500, rect, 80, 24), [80, 24]);
  assert.equal(cellFromPoint(10, 10, { left: 0, top: 0, width: 0, height: 100 }, 80, 24), null);
  assert.deepEqual(pixelsFromPoint(150, 75, rect), [51, 26]);
});

test("headless xterm 6 tracks OpenCode DEC modes and parser encoding handler sees 1006/1016", async () => {
  const term = createHeadlessXterm();
  let encoding = "default" as "default" | "sgr" | "sgr_pixels";
  term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
    for (const p of params) if (typeof p === "number") encoding = applyMouseEncodingMode(encoding, p, true);
    return false;
  });
  term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
    for (const p of params) if (typeof p === "number") encoding = applyMouseEncodingMode(encoding, p, false);
    return false;
  });

  // Exact startup sequence emitted by opencode-ai
  await new Promise<void>((resolve) =>
    term.write("\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h", resolve),
  );
  assert.equal(term.buffer.active.type, "alternate");
  assert.equal(term.modes.mouseTrackingMode, "any");
  assert.equal(encoding, "sgr");

  await new Promise<void>((resolve) => term.write("\x1b[?1003l\x1b[?1006l\x1b[?1049l", resolve));
  assert.equal(term.buffer.active.type, "normal");
  assert.equal(term.modes.mouseTrackingMode, "none");
  assert.equal(encoding, "default");
});
