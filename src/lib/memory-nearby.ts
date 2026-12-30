/** The memory and everything at most `steps` links away from it. */
export function nearby(start: string, edges: readonly { source: string; target: string }[], steps: number): Set<string> {
  const seen = new Set([start]);
  let edge = [start];
  for (let i = 0; i < steps && edge.length; i++) {
    const from = new Set(edge);
    edge = [];
    for (const e of edges) for (const [a, b] of [[e.source, e.target], [e.target, e.source]] as const) if (from.has(a) && !seen.has(b)) { seen.add(b); edge.push(b); }
  }
  return seen;
}

/** The same shape without its corners: seen from the middle, the distance to the edge changes slowly all the way round. */
export function soften(shape: readonly { x: number; y: number }[], cx: number, cy: number, rays = 48): { x: number; y: number }[] {
  let far = Array.from({ length: rays }, (_, i) => {
    const a = (i / rays) * Math.PI * 2, ux = Math.cos(a), uy = Math.sin(a);
    let best = 0;
    for (let j = 0; j < shape.length; j++) {
      const p = shape[j]!, q = shape[(j + 1) % shape.length]!, ex = q.x - p.x, ey = q.y - p.y, det = ex * uy - ey * ux;
      if (Math.abs(det) < 1e-9) continue;
      const px = p.x - cx, py = p.y - cy, t = (ex * py - ey * px) / det, s = (ux * py - uy * px) / det;
      if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) best = Math.max(best, t);
    }
    return best;
  });
  const most = Math.max(...far);
  far = far.map((d) => Math.max(d, most * 0.9)); // three dots are a circle too, not a triangle
  for (let pass = 0; pass < 2; pass++) far = far.map((_, i) => { let sum = 0; for (let o = -3; o <= 3; o++) sum += far[(i + o + rays) % rays]! * (4 - Math.abs(o)); return sum / 16; });
  return far.map((d, i) => { const a = (i / rays) * Math.PI * 2; return { x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d }; });
}

export interface Dot { x: number; y: number; r: number }
/** Corners of the smallest shape around the dots (counter-clockwise), each pushed out by its own radius plus `air`: the outline of an area on the map. */
export function outline(dots: readonly Dot[], air: number, corners = 10): { x: number; y: number }[] {
  const ring = dots.flatMap((d) => Array.from({ length: corners }, (_, i) => { const a = (i / corners) * Math.PI * 2; return { x: d.x + Math.cos(a) * (d.r + air), y: d.y + Math.sin(a) * (d.r + air) }; }));
  ring.sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (points: typeof ring) => { const out: typeof ring = []; for (const p of points) { while (out.length > 1 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop(); out.push(p); } out.pop(); return out; };
  return [...half(ring), ...half([...ring].reverse())];
}
