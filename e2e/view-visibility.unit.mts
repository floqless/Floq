// Run: node --experimental-strip-types --test e2e/view-visibility.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  canTransitionViewChange,
  isSimpleView,
  isTerminalHidden,
  moveEntry,
  normalizeView,
  pluginEntry,
  pushEntry,
  type AppView,
} from "../src/lib/view-visibility.ts";

test("normalizeView sends legacy tasks and channels views to home and preserves other views", () => {
  assert.equal(normalizeView("tasks"), "home");
  assert.equal(normalizeView("channels"), "home");

  const kept: AppView[] = ["home", "skills", "secrets", "permissions", "canvas", "terminal", "session", "plugin"];
  for (const view of kept) {
    assert.equal(normalizeView(view), view);
  }
});

test("Channels is removed from sidebar NAV and command palette Go to items", () => {
  const sidebarSrc = fs.readFileSync("src/components/app-sidebar.tsx", "utf8");
  const navLabels = [...sidebarSrc.slice(sidebarSrc.indexOf("const NAV"), sidebarSrc.indexOf("export function AppSidebar")).matchAll(/label:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(navLabels, ["Home", "Skills & MCP", "Secrets", "Terminal"]);

  const paletteSrc = fs.readFileSync("src/components/sidebar/command-palette.tsx", "utf8");
  assert.doesNotMatch(paletteSrc, /navigate\(["']channels["']\)/);
});

test("terminal visibility and view transitions stay consistent", () => {
  assert.equal(isTerminalHidden("terminal"), false);
  assert.equal(isTerminalHidden("session"), false);
  assert.equal(isTerminalHidden("home"), true);
  assert.equal(isTerminalHidden("skills"), true);
  assert.equal(isTerminalHidden("secrets"), true);
  assert.equal(isTerminalHidden("permissions"), true);
  assert.equal(isTerminalHidden("canvas"), true);
  assert.equal(isTerminalHidden("plugin"), true);

  assert.equal(isSimpleView("home"), true);
  assert.equal(isSimpleView("permissions"), true);
  assert.equal(isSimpleView("terminal"), false);
  assert.equal(canTransitionViewChange("home", "skills"), true);
  assert.equal(canTransitionViewChange("home", "home"), false);
  assert.equal(canTransitionViewChange("home", "terminal"), false);
});

test("history stack pushEntry, moveEntry, and pluginEntry work cleanly", () => {
  assert.deepEqual(pluginEntry("storage-sense/main"), { view: "plugin", arg: "storage-sense/main" });
  assert.equal(pluginEntry("bad"), null);

  const h0 = { stack: [{ view: "home" as const, arg: null }], index: 0 };
  const h1 = pushEntry(h0, { view: "skills", arg: null });
  assert.ok(h1);
  assert.equal(pushEntry(h1, { view: "skills", arg: null }), null);

  const back = moveEntry(h1, -1);
  assert.ok(back);
  assert.deepEqual(back.entry, { view: "home", arg: null });
  assert.equal(moveEntry(back.state, -1), null);

  const fwd = moveEntry(back.state, 1);
  assert.ok(fwd);
  assert.deepEqual(fwd.entry, { view: "skills", arg: null });
  assert.equal(moveEntry(fwd.state, 1), null);
});

