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

export interface Dot { x: number; y: number; r: number }
/** Corners of the smallest shape around the dots (counter-clockwise), each pushed out by its own radius plus `air`: the outline of an area on the map. */
export function outline(dots: readonly Dot[], air: number, corners = 10): { x: number; y: number }[] {
  const ring = dots.flatMap((d) => Array.from({ length: corners }, (_, i) => { const a = (i / corners) * Math.PI * 2; return { x: d.x + Math.cos(a) * (d.r + air), y: d.y + Math.sin(a) * (d.r + air) }; }));
  ring.sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (points: typeof ring) => { const out: typeof ring = []; for (const p of points) { while (out.length > 1 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop(); out.push(p); } out.pop(); return out; };
  return [...half(ring), ...half([...ring].reverse())];
}
