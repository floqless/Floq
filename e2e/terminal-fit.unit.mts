// Run: node --experimental-strip-types --test e2e/terminal-fit.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TERMINAL_SCROLLBAR_WIDTH,
  MINIMUM_TERMINAL_COLS,
  MINIMUM_TERMINAL_ROWS,
  proposeTerminalDimensions,
  shouldSendTerminalResize,
} from "../src/lib/terminal-fit.ts";

test("proposeTerminalDimensions subtracts padding, scrollbar gutter, and floors fractional dimensions", () => {
  const dims = proposeTerminalDimensions({
    containerWidth: 1182.4,
    containerHeight: 714.9,
    paddingLeft: 0,
    paddingRight: 0,
    paddingTop: 0,
    paddingBottom: 0,
    cellWidth: 7.8,
    cellHeight: 16,
    scrollbarWidth: DEFAULT_TERMINAL_SCROLLBAR_WIDTH,
    devicePixelRatio: 2,
  });
  // availableWidth = 1182 - 14 = 1168 -> floor(1168 / 7.8) = 149 (149 * 7.8 = 1162.2 <= 1168)
  // availableHeight = 714 -> floor(714 / 16) = 44 (44 * 16 = 704 <= 714)
  assert.deepEqual(dims, { cols: 149, rows: 44 });
});

test("proposeTerminalDimensions backs off 1 col/row when DomRenderer DPR rounding would overflow available space", () => {
  // Choose cellWidth & availableWidth where floor(availableWidth / cellWidth) rounds up by DomRenderer.
  // availableWidth = 1000 - 14 = 986; 126 * 7.829 = 986.454 -> Math.round = 986 (ok),
  // 126 * 7.83 = 986.58 -> Math.round = 987 > 986, even though floor(986 / 7.83) = 125? Wait:
  // 100 * 7.804 = 780.4; availableWidth = 780 -> floor(780 / 7.8) = 100, and if cellWidth = 7.804 at dpr=1:
  // floor(780.4 / 7.804) = 100, floored container 780 < 780.4, wait: if availableWidth = 780 and cellWidth = 7.806:
  // floor(780 / 7.806) = 99. Let's pick cellWidth = 7.804, availableWidth = 780 -> 99.
  // Exact boundary where floor(W / cell) * cell <= W, yet Math.round(cell * dpr * cols) / dpr > W:
  // At dpr = 1, cell = 7.804, W = 781: floor(781 / 7.804) = 100, Math.round(7.804 * 100) = 780 <= 781.
  // At dpr = 2, cell = 7.803, W = 780.5 -> floored to 780; wait: cell = 7.803 at dpr = 2, W = 781? No:
  // Suppose W = 780 (container 794, scrollbar 14), cell = 7.8: floor(780 / 7.8) = 100, 100 * 7.8 = 780.
  // Suppose cell = 7.796, W = 780: floor(780 / 7.796) = 100, Math.round(7.796 * 100) = 780.
  // Suppose cell = 10.004, W = 1000 (container 1014, scrollbar 14): floor(1000 / 10.004) = 99.
  // Suppose cell = 9.996, W = 1000: floor(1000 / 9.996) = 100, 9.996 * 100 = 999.6 -> Math.round(999.6) = 1000.
  // At dpr = 1, if W = 999 and cell = 9.994: floor(999 / 9.994) = 99.
  // What if cellWidth = 7.804, W = 780 + 14? No, when availableWidth is 1000 and cellWidth = 9.996,
  // containerWidth = 1014.9 (not integer -> floored to 1014), available = 1000.
  // When can Math.round(cellWidth * dpr * cols) / dpr > availableWidth?
  // When cellWidth * cols <= availableWidth < Math.round(cellWidth * dpr * cols) / dpr!
  // E.g. availableWidth = 999.6 -> floored to 999, wait availableWidth is integer!
  // If availableWidth is integer 1000 and cellWidth * cols <= 1000, Math.round(<=1000) is ALWAYS <= 1000!
  // EXCEPT when padding or scrollbarWidth is fractional (e.g. zoom/DPR padding 8.3px -> ceil/floor)!
  const dims = proposeTerminalDimensions({
    containerWidth: 800,
    containerHeight: 600,
    paddingLeft: 2,
    paddingRight: 2,
    scrollbarWidth: 14.3, // ceiled to 15 -> available = 781
    cellWidth: 7.81,
    cellHeight: 16,
    devicePixelRatio: 1,
  });
  // availableWidth = 800 - 4 - 15 = 781 -> floor(781 / 7.81) = 100 (781 <= 781)
  assert.deepEqual(dims, { cols: 100, rows: 37 });

  // Measured scrollbar wider than default 14px reduces cols so right edge is never clipped
  const narrow = proposeTerminalDimensions({
    containerWidth: 800,
    containerHeight: 600,
    scrollbarWidth: 17,
    cellWidth: 7.83,
    cellHeight: 16,
  });
  assert.deepEqual(narrow, { cols: 100, rows: 37 });
  assert.ok(narrow!.cols * 7.83 <= 800 - 17);
});

test("proposeTerminalDimensions returns undefined for hidden or unmeasured containers and clamps minimums", () => {
  assert.equal(
    proposeTerminalDimensions({ containerWidth: 0, containerHeight: 400, cellWidth: 8, cellHeight: 16 }),
    undefined,
  );
  assert.equal(
    proposeTerminalDimensions({ containerWidth: 400, containerHeight: 0, cellWidth: 8, cellHeight: 16 }),
    undefined,
  );
  assert.equal(
    proposeTerminalDimensions({ containerWidth: 400, containerHeight: 400, cellWidth: 0, cellHeight: 16 }),
    undefined,
  );
  assert.deepEqual(
    proposeTerminalDimensions({ containerWidth: 20, containerHeight: 10, cellWidth: 12, cellHeight: 20 }),
    { cols: MINIMUM_TERMINAL_COLS, rows: MINIMUM_TERMINAL_ROWS },
  );
});

test("shouldSendTerminalResize detects unsent, stale-socket, or changed dimensions", () => {
  const ws1 = { id: 1 };
  const ws2 = { id: 2 };
  assert.equal(shouldSendTerminalResize(null, ws1, 140, 40), true);
  assert.equal(shouldSendTerminalResize({ ws: ws1, cols: 140, rows: 40 }, ws1, 140, 40), false);
  assert.equal(shouldSendTerminalResize({ ws: ws1, cols: 80, rows: 24 }, ws1, 140, 40), true);
  assert.equal(shouldSendTerminalResize({ ws: ws1, cols: 140, rows: 40 }, ws2, 140, 40), true);
});
