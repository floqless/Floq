import { test } from "node:test";
import assert from "node:assert/strict";
import { globePlaces, strongest, turnBy, turned, turnTo, type Turn, type Vec } from "../src/lib/memory-globe.ts";
import { soften } from "../src/lib/memory-nearby.ts";
import { orbit } from "../src/lib/memory-force.ts";

const edge = (source: string, target: string, weight: number, kind = "keyword") => ({ source, target, weight, kind });

test("the strongest links connect without going round, and never through a replaced memory", () => {
  const kept = strongest(["a", "b", "c", "d", "e"], [edge("a", "b", 0.9), edge("b", "c", 0.8), edge("a", "c", 0.3), edge("c", "d", 1, "supersedes"), edge("a", "x", 1)]);
  assert.deepEqual(kept.map((e) => e.source + e.target).sort(), ["ab", "bc"]);
});

test("every memory lies on the sphere, all the way round, near what it is tied to", () => {
  const n = 240, ids = Array.from({ length: n }, (_, i) => "m" + i);
  const links = ids.flatMap((id, i) => (i < 200 && i % 20 ? [{ source: "m" + (i - (i % 20)), target: id }] : [])); // ten stars of 20, forty alone
  const at = globePlaces(ids, links), apart = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  assert.equal(at.length, n);
  for (const p of at) assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-9);
  for (let axis = 0; axis < 3; axis++) { const half = at.filter((p) => p[axis]! > 0).length / n; assert.ok(half > 0.35 && half < 0.65, `axis ${axis}: ${half}`); }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(apart(at[i]!, at[j]!) > 0.03, `${i} on ${j}`);
  const tied = links.map((l) => apart(at[+l.source.slice(1)]!, at[+l.target.slice(1)]!));
  assert.ok(tied.reduce((t, d) => t + d, 0) / tied.length < 0.7);
  assert.deepEqual(globePlaces(ids, links), at);
  assert.deepEqual(globePlaces([], []), []);
  assert.equal(globePlaces(["a"], []).length, 1);
});

test("a turned globe stays a globe, and what is asked for comes to the front", () => {
  let t: Turn = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  assert.ok(turned(turnBy(t, 0.3, 0), [0, 0, 1])[0] > 0.2, "to the right with the hand");
  assert.ok(turned(turnBy(t, 0, 0.3), [0, 0, 1])[1] > 0.2, "down with the hand");
  for (let i = 0; i < 5000; i++) t = turnBy(t, 0.07, -0.03);
  for (const row of t) assert.ok(Math.abs(Math.hypot(...row) - 1) < 1e-9);
  for (const v of [[0, 0, -1], [0, 1, 0], [0.6, -0.8, 0]] as Vec[]) {
    for (let i = 0, next: Turn | null = t; next && i < 200; i++) { t = next; next = turnTo(t, v, 0.13); }
    assert.ok(turned(t, v)[2] > 0.999);
  }
});

test("an area has a place for each, none on top of another", () => {
  for (const n of [0, 1, 3, 12, 13, 40, 150]) {
    const { places } = orbit(n);
    assert.equal(places.length, n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(Math.hypot(places[i]!.x - places[j]!.x, places[i]!.y - places[j]!.y) > 10, `${n}: ${i} and ${j}`);
  }
});

test("a softened triangle is nearly round", () => {
  const far = soften([{ x: 0, y: -100 }, { x: 87, y: 50 }, { x: -87, y: 50 }], 0, 0).map((p) => Math.hypot(p.x, p.y));
  assert.ok(Math.min(...far) / Math.max(...far) > 0.85);
});
