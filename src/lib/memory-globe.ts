/**
 * The globe: every memory on the surface of one sphere. Each is tied to what it is most alike, so the links are a forest and not a
 * net; every tree has a country of its own, as large as what is in it.
 */
export interface GlobeEdge { source: string; target: string; weight: number; kind: string }

function sets(ids: readonly string[]) {
  const up = new Map(ids.map((id) => [id, id]));
  const root = (id: string): string => { let r = id; while (up.get(r) !== r) r = up.get(r)!; while (up.get(id) !== r) { const next = up.get(id)!; up.set(id, r); id = next; } return r; };
  return { root, join: (a: string, b: string): boolean => { const x = root(a), y = root(b); if (x === y) return false; up.set(x, y); return true; } };
}

/** The strongest links that connect without going round. Of two alike, the one to the better connected memory wins: that makes stars. */
export function strongest<E extends GlobeEdge>(ids: readonly string[], edges: readonly E[]): E[] {
  const degree = new Map<string, number>();
  for (const e of edges) for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const most = Math.max(1, ...degree.values());
  const rank = (e: E) => e.weight + (0.25 * Math.max(degree.get(e.source)!, degree.get(e.target)!)) / most;
  const { root, join } = sets(ids), known = new Set(ids);
  return edges.filter((e) => e.kind !== "supersedes" && known.has(e.source) && known.has(e.target))
    .map((e) => ({ e, rank: rank(e), key: `${e.source}|${e.target}` })).sort((a, b) => b.rank - a.rank || (a.key < b.key ? -1 : 1))
    .filter(({ e }) => root(e.source) !== root(e.target) && join(e.source, e.target)).map(({ e }) => e);
}

/** World radius: the side one looks at holds half of them. */
export const globeRadius = (count: number): number => 60 + 12 * Math.sqrt(count);

export type Vec = [number, number, number];
const unit = (v: Vec): Vec => { const d = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / d, v[1] / d, v[2] / d]; };
const GOLDEN = 2.399963229728653;

/** A place on the unit sphere for each, the same for the same memories. The largest tree comes first. */
export function globePlaces(ids: readonly string[], links: readonly { source: string; target: string }[]): Vec[] {
  const n = ids.length;
  if (!n) return [];
  const { root, join } = sets(ids), at = new Map(ids.map((id, i) => [id, i])), ties = new Array<number>(n).fill(0);
  const pairs = links.flatMap((l): [number, number][] => { const a = at.get(l.source), b = at.get(l.target); if (a === undefined || b === undefined || a === b) return []; join(l.source, l.target); ties[a]!++; ties[b]!++; return [[a, b]]; });
  const trees = new Map<string, number[]>();
  ids.forEach((id, i) => { const r = root(id); (trees.get(r) ?? trees.set(r, []).get(r)!).push(i); });

  // The countries first: round caps that push each other until they cover the sphere.
  let before = 0;
  const caps = [...trees.values()].sort((a, b) => b.length - a.length || (ids[a[0]!]! < ids[b[0]!]! ? -1 : 1)).map((tree, i) => {
    const y = 1 - (2 * (before + tree.length / 2)) / n, far = Math.sqrt(Math.max(0, 1 - y * y));
    before += tree.length;
    return { tree, reach: Math.acos(1 - (2 * tree.length) / n) * 0.92, c: [Math.cos(i * GOLDEN) * far, y, Math.sin(i * GOLDEN) * far] as Vec };
  });
  for (let round = 0; round < (caps.length > 250 ? 40 : 160); round++) for (let i = 0; i < caps.length; i++) for (let j = i + 1; j < caps.length; j++) {
    const a = caps[i]!, b = caps[j]!, dot = Math.min(1, Math.max(-1, a.c[0] * b.c[0] + a.c[1] * b.c[1] + a.c[2] * b.c[2])), lack = a.reach + b.reach - Math.acos(dot);
    if (lack <= 0) continue;
    const d: Vec = [b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2]], l = Math.hypot(...d) || 1, s = (lack * 0.4) / l, wa = b.reach / (a.reach + b.reach), wb = 1 - wa;
    a.c = unit([a.c[0] - d[0] * s * wa, a.c[1] - d[1] * s * wa, a.c[2] - d[2] * s * wa]);
    b.c = unit([b.c[0] + d[0] * s * wb, b.c[1] + d[1] * s * wb, b.c[2] + d[2] * s * wb]);
  }
  const p = new Float64Array(n * 3);
  for (const { tree, reach, c } of caps) {
    const u = unit(Math.abs(c[1]) < 0.9 ? [c[2], 0, -c[0]] : [0, -c[2], c[1]]), v: Vec = [c[1] * u[2] - c[2] * u[1], c[2] * u[0] - c[0] * u[2], c[0] * u[1] - c[1] * u[0]];
    [...tree].sort((a, b) => ties[b]! - ties[a]! || a - b).forEach((i, k) => {
      const far = k ? reach * 0.85 * Math.sqrt(k / tree.length) : 0, x = Math.cos(k * GOLDEN) * Math.sin(far), y = Math.sin(k * GOLDEN) * Math.sin(far), z = Math.cos(far);
      for (let q = 0; q < 3; q++) p[i * 3 + q] = c[q]! * z + u[q]! * x + v[q]! * y;
    });
  }

  // Then everyone: apart from the neighbours, near what they are tied to.
  const gap = Math.sqrt((4 * Math.PI) / n), cut = gap * 2.4, move = new Float64Array(n * 3), rounds = n > 700 ? 50 : 130;
  for (let round = 0; round < rounds; round++) {
    move.fill(0);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = p[j * 3]! - p[i * 3]!, dy = p[j * 3 + 1]! - p[i * 3 + 1]!, dz = p[j * 3 + 2]! - p[i * 3 + 2]!, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= cut * cut) continue;
      const d = Math.sqrt(d2) || 1e-6, f = ((1 - d / cut) ** 2 * gap * 0.32) / d;
      move[i * 3]! -= dx * f; move[i * 3 + 1]! -= dy * f; move[i * 3 + 2]! -= dz * f; move[j * 3]! += dx * f; move[j * 3 + 1]! += dy * f; move[j * 3 + 2]! += dz * f;
    }
    for (const [a, b] of pairs) {
      const dx = p[b * 3]! - p[a * 3]!, dy = p[b * 3 + 1]! - p[a * 3 + 1]!, dz = p[b * 3 + 2]! - p[a * 3 + 2]!, d = Math.hypot(dx, dy, dz) || 1e-6;
      if (d < gap * 0.8) continue;
      const f = ((d - gap * 0.8) * 0.16) / d, wa = 1 / Math.max(1, ties[a]!), wb = 1 / Math.max(1, ties[b]!);
      move[a * 3]! += dx * f * wa; move[a * 3 + 1]! += dy * f * wa; move[a * 3 + 2]! += dz * f * wa; move[b * 3]! -= dx * f * wb; move[b * 3 + 1]! -= dy * f * wb; move[b * 3 + 2]! -= dz * f * wb;
    }
    const cool = 1 - (round / rounds) * 0.7;
    for (let i = 0; i < n; i++) {
      const s = cool * Math.min(1, (gap * 0.5) / (Math.hypot(move[i * 3]!, move[i * 3 + 1]!, move[i * 3 + 2]!) || 1)), v = unit([p[i * 3]! + move[i * 3]! * s, p[i * 3 + 1]! + move[i * 3 + 1]! * s, p[i * 3 + 2]! + move[i * 3 + 2]! * s]);
      p[i * 3] = v[0]; p[i * 3 + 1] = v[1]; p[i * 3 + 2] = v[2];
    }
  }
  return ids.map((_, i): Vec => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!]);
}

/** How the globe is turned: three rows. x goes right, y down, z towards the one who looks. */
export type Turn = [Vec, Vec, Vec];
export const turned = (t: Turn, v: Vec): Vec => [t[0][0] * v[0] + t[0][1] * v[1] + t[0][2] * v[2], t[1][0] * v[0] + t[1][1] * v[1] + t[1][2] * v[2], t[2][0] * v[0] + t[2][1] * v[1] + t[2][2] * v[2]];
/** Turned further, as a hand on its front does: `right` and `down` in radians. */
export function turnBy(t: Turn, right: number, down: number): Turn {
  const ca = Math.cos(right), sa = Math.sin(right), cb = Math.cos(down), sb = Math.sin(down);
  const mix = (a: Vec, b: Vec, x: number, y: number): Vec => [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y];
  const x = mix(t[0], t[2], ca, sa), z1 = mix(t[2], t[0], ca, -sa), y = mix(t[1], z1, cb, sb);
  // squared up again, so a thousand small turns do not bend it
  const X = unit(x), dot = X[0] * y[0] + X[1] * y[1] + X[2] * y[2], Y = unit([y[0] - X[0] * dot, y[1] - X[1] * dot, y[2] - X[2] * dot]);
  return [X, Y, [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]]];
}
/** One step of turning `v` to the front; null when it is there. */
export function turnTo(t: Turn, v: Vec, share: number): Turn | null {
  const p = turned(t, v), right = -Math.atan2(p[0], p[2]), down = -Math.atan2(p[1], Math.hypot(p[0], p[2]));
  return Math.abs(right) + Math.abs(down) < 0.004 ? null : turnBy(t, right * share, down * share);
}
export const EYE = 3.2; // how far away one stands, in radii: near enough to feel the depth
