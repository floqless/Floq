import test from "node:test";
import assert from "node:assert/strict";
import { nearby, outline } from "../src/lib/memory-nearby.ts";
import { groupMemories } from "../src/lib/memory-groups.ts";

const edges = [{ source: "a", target: "b" }, { source: "c", target: "b" }, { source: "c", target: "d" }, { source: "x", target: "y" }];

test("nearby goes one link further with each step, in both directions", () => {
  assert.deepEqual([...nearby("a", edges, 0)], ["a"]);
  assert.deepEqual([...nearby("a", edges, 1)].sort(), ["a", "b"]);
  assert.deepEqual([...nearby("a", edges, 2)].sort(), ["a", "b", "c"]);
  assert.deepEqual([...nearby("a", edges, 9)].sort(), ["a", "b", "c", "d"]);
});

test("an outline holds every dot and leaves out inner corners", () => {
  const dots = [{ x: 0, y: 0, r: 5 }, { x: 100, y: 0, r: 5 }, { x: 50, y: 80, r: 5 }, { x: 50, y: 20, r: 5 }];
  const shape = outline(dots, 10, 24);
  for (const d of dots) assert.ok(shape.every((p, i) => { const q = shape[(i + 1) % shape.length]!; return (q.x - p.x) * (d.y - p.y) - (q.y - p.y) * (d.x - p.x) > 0; }));
  assert.ok(Math.min(...shape.map((p) => p.x)) <= -14.5);
  assert.equal(outline([{ x: 3, y: 4, r: 1 }], 1).length, 10);
});

test("memories group by project, and those of all projects together", () => {
  const mem = (id: string, project: string | null) => ({ id, type: "fact" as const, title: id, text: "", author: null, project });
  const groups = groupMemories([mem("1", "Shop"), mem("2", "Shop"), mem("3", null)], [], "project");
  assert.deepEqual(groups.map((g) => [g.label, g.members]), [["Shop", ["1", "2"]], ["All projects", ["3"]]]);
});
