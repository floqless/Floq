// Run: node --experimental-strip-types --test e2e/canvas-reveal.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { revealCanvasTarget, subscribeCanvasReveal } from "../src/lib/canvas-reveal.ts";

test("canvas reveal navigates to the target project before revealing it", () => {
  const calls: string[] = [];
  revealCanvasTarget((projectId) => calls.push(`canvas:${projectId}`), "project-1", "note-1");
  assert.deepEqual(calls, ["canvas:project-1"]);
  const unsubscribe = subscribeCanvasReveal("project-1", (targetId) => calls.push(`reveal:${targetId}`));
  assert.deepEqual(calls, ["canvas:project-1", "reveal:note-1"]);
  revealCanvasTarget((projectId) => calls.push(`canvas:${projectId}`), null, "note-2");
  assert.deepEqual(calls, ["canvas:project-1", "reveal:note-1"]);
  unsubscribe();
});
