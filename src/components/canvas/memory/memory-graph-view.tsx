import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconAdjustments, IconArrowsMaximize, IconArrowsMinimize, IconMinus, IconPlus, IconRefresh, IconScan } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { loadCanvasScroll } from "@/lib/canvas-scroll-pref";
import { newWheelState, pinchFactor, wheelAction, wheelPixels } from "@/lib/wheel-gesture";
import { fitTransform, ForceSim, placeAreas, pickNode, placeLabels, type ForceLink, type PlacedLabel, type Point } from "@/lib/memory-force";
import { autoExpand, buildDisplay, displayIdOf, groupMemories, groupRadius, litNodes, type GEdge, type GroupMode } from "@/lib/memory-groups";
import { EYE, globePlaces, globeRadius, strongest, turnBy, turned, turnTo, type Turn, type Vec } from "@/lib/memory-globe";
import { nearby, outline, soften } from "@/lib/memory-nearby";
import type { Memory, MemoryGraph, MemoryType } from "@/lib/runtime/types";
import { relativeTime, titleOf, truncate, TYPE_META, typeColor } from "./memory-meta";

/* =====================================================================================================================
   Floq memory graph on a <canvas>: small bright dots with a soft halo, hairline curved links, and named areas around what belongs together.
   - One DPR-aware canvas, drawn by a plain class (GraphEngine): React never re-renders per tick, hover or drag.
   - Continuous, damped force simulation (ForceSim): repulsion, springs by similarity, centre gravity, collision. It cools
     down by itself, wakes up on drag / new data and stops drawing when idle.
   - Pan (drag), zoom (wheel, buttons, pinch), node drag, neighbour fade + coloured links + glow on hover/selection,
     greedy collision-aware label placement (the hovered / selected label sits in a pill).
   - Colours come from the app's CSS variables (light/dark), re-read on theme change.
   - prefers-reduced-motion: the layout is solved synchronously, nothing eases or animates (static mode).
   - Grouped mode (Type / Topic / Author): a group is one bubble (name + count). Click expands it in place (its members
     replace the bubble and start from its position, one re-seeded simulation), the hull chip collapses it, double click
     focuses it. Member links fold into one edge per pair of displayed nodes (thickness by link count, count on hover).
   `canvas.__memgraph` exposes read-only state for tests/tooling (node screen positions, labels, frame stats).
   ===================================================================================================================== */

/** `color` is "type:<type>" or "tok:<n>" (n cycles over the four --mem-* tokens); `seedFrom` = previous display nodes this one grows out of. */
interface NodeInfo { id: string; r: number; pinned: boolean; forgotten: boolean; color: string; title: string; label: string; count: number; group: boolean; groupKey: string | null; /** expanded group this memory belongs to */ hull: string | null; charge: number; seedFrom: string[]; /** the middle of an open area: its name, and the handle that moves all of it */ hub?: boolean; /** second line of the tooltip */ sub?: string }
interface EdgeIn { source: string; target: string; /** 0..1 drawing strength */ strength: number; kind: "semantic" | "keyword" | "supersedes"; count: number }
interface HullIn { key: string; label: string; color: string; members: string[] }
interface Callbacks { onSelect: (id: string) => void; onLayout: (ms: number) => void; onToggleGroup: (key: string) => void; onFocusGroup: (key: string) => void; /** A click on nothing. */ onClear?: () => void }
/** `bg` = stage colour (label halos, node cut-out rims), `dot` = canvas grid dots, `edge` = resting link colour, `card` / `border` = label pills and hull chips. */
interface Colors { types: Record<MemoryType, string>; areas: string[]; other: string; muted: string; accent: string; fg: string; bg: string; dot: string; edge: string; card: string; border: string; font: string }
interface View { k: number; tx: number; ty: number }

const BUCKETS = 4;
const GRID = 24; // world units between grid dots (the agent canvas uses 22 px)
const BEND = 0.14; // edge curvature: control point offset as a share of the edge length
const TAU = Math.PI * 2;
const MIN_ZOOM = 0.08, MAX_ZOOM = 6;
const DOCK = 58; // the controls at the foot of the map
const COAST = 0.95; // what is left of the turning after each frame
const DIM = 0.14; // alpha of faded nodes
const ease = 0.17;

/** A theme colour with some of it taken away. A gradient to "transparent" would go through grey. */
const fade = (color: string, alpha: number): string => (/^#[0-9a-f]{6}$/i.test(color) ? color + Math.round(alpha * 255).toString(16).padStart(2, "0") : color);

const RIM = EYE / Math.sqrt(EYE * EYE - 1); // a sphere seen from near looks a little larger than it is

class GraphEngine {
  private ctx: CanvasRenderingContext2D;
  private sim: ForceSim | null = null;
  private infos: NodeInfo[] = [];
  private key = "";
  private edges: Array<{ a: number; b: number; s: number; sup: boolean; count: number }> = [];
  private hulls: Array<HullIn & { idx: number[] }> = [];
  private chips: Array<{ key: string; x0: number; y0: number; x1: number; y1: number }> = [];
  private hoverEdge = -1;
  /** Where the titles of the areas stood in the last picture: names keep out of them. */
  private titles: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  private chipHover = "";
  private litCount = new Map<number, number>();
  private fitSubset: number[] | null = null;
  private pending: { key: string; timer: number } | null = null;
  private nbrs: number[][] = [];
  private cur = new Float32Array(0);
  private tgt = new Float32Array(0);
  private eBright = new Uint8Array(0);
  private dimMix = 0;
  private dimTarget = 0;
  private hover = -1;
  private selected = -1;
  private matches: Set<number> | null = null;
  private view: View = { k: 1, tx: 0, ty: 0 };
  private viewT: View = { k: 1, tx: 0, ty: 0 };
  private autoFit = true;
  private w = 800;
  private h = 500;
  private dpr = 1;
  private raf = 0;
  private reduced = false;
  private colors: Colors;
  private placed: PlacedLabel[] = [];
  private labelKey = "";
  private labelAt = 0;
  private labelCount = 0;
  private widthCache = new Map<string, number>();
  private samples: number[] = [];
  private drag: { i: number; moved: boolean; sx: number; sy: number } | null = null;
  private pan: { x: number; y: number; moved: boolean } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; k: number; wx: number; wy: number } | null = null;
  private lastClick = { id: "", t: 0 };
  private disposers: Array<() => void> = [];
  private seedUsed = 1;
  /** One colour per area, with its name in the middle: the look of the page. */
  areas = false;
  /** Names of memories at rest; the hovered and the open one always have theirs. */
  names = true;
  /** What is lit was searched for, so the areas say how many of theirs were found. */
  tally = true;
  /** Everything on one sphere, see memory-globe.ts. */
  globe = false;
  private ball: { places: Vec[]; radius: number; /** of each on the screen side: x, y, z of the unit sphere */ now: Vec[]; /** x of those one can point at, NaN for the far side */ near: Float64Array } | null = null;
  private turn: Turn = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  private spin = { right: 0, down: 0, at: 0 };
  private facing: Vec | null = null;
  private wasGlobe = false;
  private only: ReadonlySet<number> | null = null;
  private hubOf = new Map<string, number>();
  private peeked = -1;
  private litHubs = new Map<number, number>();
  /** How far each area reaches below its middle: its name goes there. */
  private foot = new Map<number, number>();
  private infos_prev: NodeInfo[] = [];

  constructor(private canvas: HTMLCanvasElement, private wrap: HTMLElement, private tip: HTMLElement, private cb: Callbacks) {
    this.ctx = canvas.getContext("2d")!;
    this.colors = this.readColors();
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.reduced = !!mq?.matches;
    const onMq = () => { this.reduced = !!mq?.matches; };
    mq?.addEventListener?.("change", onMq);
    this.disposers.push(() => mq?.removeEventListener?.("change", onMq));

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(wrap);
    this.disposers.push(() => ro.disconnect());
    this.resize(true);

    // Theme: class/data-theme flips on <html> and the OS scheme both change the CSS variables.
    const mo = new MutationObserver(() => { this.colors = this.readColors(); this.request(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    this.disposers.push(() => mo.disconnect());
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onDark = () => { this.colors = this.readColors(); this.request(); };
    dark?.addEventListener?.("change", onDark);
    this.disposers.push(() => dark?.removeEventListener?.("change", onDark));

    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
      canvas.addEventListener(t, f as EventListener, o);
      this.disposers.push(() => canvas.removeEventListener(t, f as EventListener));
    };
    on("pointerdown", (e) => this.onDown(e));
    on("pointermove", (e) => this.onMove(e));
    on("pointerup", (e) => this.onUp(e));
    on("pointercancel", (e) => this.onUp(e));
    on("pointerleave", () => { if (!this.drag && !this.pan && this.pointers.size === 0) this.setHover(-1); });
    on("wheel", (e) => this.onWheel(e), { passive: false });
    on("keydown", (e) => this.onKey(e));

    (canvas as unknown as { __memgraph: unknown }).__memgraph = this.api();
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.disposers.forEach((d) => d());
    this.disposers = [];
    delete (this.canvas as unknown as { __memgraph?: unknown }).__memgraph;
  }

  /* ---------- data ---------- */

  setGraph(infos: NodeInfo[], links: ForceLink[], seed: number, hulls: HullIn[] = []): number {
    const infosPrev = this.infos, openBefore = new Set(this.hulls.map((h) => h.key));
    this.infos = infos;
    this.infos_prev = infosPrev;
    const key = seed + (this.globe ? "globe|" : "|") + infos.map((n) => n.id).join(",") + "|" + links.map((l) => l.source + ">" + l.target).join(",");
    this.hulls = hulls.map((h) => ({ ...h, idx: [] }));
    if (key === this.key && this.sim) {
      infos.forEach((n, i) => this.sim!.setRadius(i, n.r)); this.project();
      this.indexHulls();
      this.request();
      return -1;
    }
    // Continuity: nodes that exist in the old picture stay where they are; a new node starts at the mean of the old nodes it grows out of.
    const old = this.sim ? this.sim.positions() : null;
    const oldR = new Map<string, number>(this.sim ? this.infos_prev.map((n) => [n.id, n.r]) : []);
    const initial = new Map<string, Point & { spread?: number }>();
    if (old) for (const n of infos) {
      let p: (Point & { spread?: number }) | undefined = old.get(n.id);
      if (!p) {
        const from = n.seedFrom.filter((id) => old.has(id));
        if (from.length) {
          const pts = from.map((id) => old.get(id)!);
          p = { x: pts.reduce((t, q) => t + q.x, 0) / pts.length, y: pts.reduce((t, q) => t + q.y, 0) / pts.length };
          // a member leaving its bubble starts spread over the bubble's disc; a bubble forming from members starts at their centroid
          if (from.length === 1) p.spread = (oldR.get(from[0]) ?? n.r) * 0.85;
        }
      }
      if (p) initial.set(n.id, p);
    }
    // Several areas open at once: each gets its own place first, otherwise they start on top of each other and never come apart.
    const placed = this.globe ? null : hulls.filter((h) => !openBefore.has(h.key)).length > 1 ? placeAreas(infos.map(({ id, r, charge }) => ({ id, r, charge })), links, this.withHubs(hulls, infos), seed, this.w / Math.max(this.h, 1), this.areas) : null;
    const continuity = !this.globe && !placed && initial.size > 0 && this.seedUsed === seed && !this.wasGlobe;
    const arriving = this.globe && !this.wasGlobe;
    this.wasGlobe = this.globe;
    this.key = key; this.seedUsed = seed;
    const t0 = performance.now();
    this.sim = new ForceSim(infos.map((n) => ({ id: n.id, pinned: n.pinned, r: n.r, charge: n.charge, group: n.hull, hub: n.hub })), links, { tight: this.areas && !this.globe, seed, aspect: this.w / Math.max(this.h, 1), initial: placed ?? (continuity ? initial : undefined) });
    this.ball = this.globe ? { places: globePlaces(infos.map((n) => n.id), links), radius: globeRadius(infos.length), now: [], near: new Float64Array(infos.length) } : null;
    if (this.ball) {
      this.sim.alpha = 0; // nothing pushes here: the places are made, only the globe turns
      if (arriving || this.seedUsed !== seed) {
        // The best connected one in front. It comes to rest there after a short turn.
        const sum = infos.reduce((best, n, i) => (n.r > infos[best]!.r ? i : best), 0);
        for (let i = 0, next: Turn | null = this.turn; next && i < 40; i++) { this.turn = next; next = turnTo(this.turn, this.ball.places[sum] ?? [0, 0, 1], 0.6); }
        this.spin = { right: 0, down: 0, at: 0 }; this.facing = null;
        if (!this.reduced) { this.turn = turnBy(this.turn, -0.9, 0); this.spin.right = 0.9 * (1 - COAST); }
      }
      this.project();
    } else if (continuity) { this.sim.alpha = 0.4; if (this.reduced) this.sim.run(600); } else { if (placed) this.sim.alpha = 0.3; this.sim.run(this.reduced ? 600 : 110); } // static mode: solved now; otherwise the rest settles visibly
    const ms = Math.round(performance.now() - t0);
    this.cur = new Float32Array(infos.length).fill(1); this.tgt = new Float32Array(infos.length).fill(1);
    this.hover = -1; this.hoverEdge = -1; this.selected = -1; this.matches = null; this.litCount = new Map(); this.peeked = -1; this.only = null; this.litHubs = new Map();
    this.hubOf = new Map(infos.flatMap((n, i) => (n.hub && n.groupKey ? [[n.groupKey, i] as const] : [])));
    this.indexHulls();
    this.placed = []; this.labelKey = "";
    if (!continuity) { this.fitSubset = null; this.autoFit = true; this.fit(false); }
    else if (this.autoFit) { this.viewT = this.fitView(); if (this.reduced) this.view = { ...this.viewT }; }
    this.cb.onLayout(ms);
    this.request();
    return ms;
  }

  private indexHulls(): void { const s = this.sim; for (const h of this.hulls) h.idx = s ? h.members.map((id) => s.indexOf(id)).filter((i) => i >= 0) : []; }

  /** The hub first: it starts in the middle. */
  private withHubs(hulls: HullIn[], infos: NodeInfo[]): HullIn[] {
    const hub = new Map(infos.flatMap((n) => (n.hub ? [[n.groupKey, n.id] as const] : [])));
    return hulls.map((h) => (hub.has(h.key) ? { ...h, members: [hub.get(h.key)!, ...h.members] } : h));
  }

  /** Light one area and what it is linked to, as if the pointer was on its middle. */
  peek(key: string | null): void {
    const i = key === null ? -1 : this.hubOf.get(key) ?? this.sim?.indexOf("g:" + key) ?? -1;
    if (i === this.peeked) return;
    this.peeked = i;
    this.retarget(); this.labelKey = ""; this.request();
  }

  /** The same for memories that lie apart. */
  peekAt(ids: readonly string[] | null): void { this.only = ids && this.sim ? new Set(ids.map((id) => this.sim!.indexOf(id))) : null; this.retarget(); this.labelKey = ""; this.request(); }

  /** Turns to where most of them are. */
  focusOn(ids: readonly string[]): void {
    const b = this.ball, sim = this.sim;
    if (!b || !sim) return;
    const all = ids.map((id) => b.places[sim.indexOf(id)]).filter((v): v is Vec => !!v), near = (v: Vec) => all.reduce((n, o) => n + (v[0] * o[0] + v[1] * o[1] + v[2] * o[2] > 0.8 ? 1 : 0), 0);
    if (all.length) this.face(all.map((v) => ({ v, n: near(v) })).reduce((a, c) => (c.n > a.n ? c : a)).v);
  }

  setNames(on: boolean): void { this.names = on; this.labelKey = ""; this.request(); }

  /** Zoom the camera on one expanded group and keep following it while the layout settles. */
  focusGroup(key: string): void {
    const h = this.hulls.find((x) => x.key === key);
    if (!h || h.idx.length === 0) return;
    this.fitSubset = h.idx; this.autoFit = true;
    this.viewT = this.fitView();
    if (this.reduced) this.view = { ...this.viewT };
    this.request();
  }

  setEdges(list: EdgeIn[]): void {
    const sim = this.sim;
    this.edges = [];
    this.nbrs = this.infos.map(() => []);
    if (sim) for (const e of list) {
      const a = sim.indexOf(e.source), b = sim.indexOf(e.target);
      if (a < 0 || b < 0) continue;
      this.edges.push({ a, b, s: e.strength, sup: e.kind === "supersedes", count: e.count });
      this.nbrs[a].push(b); this.nbrs[b].push(a);
    }
    this.eBright = new Uint8Array(this.edges.length).fill(1);
    this.hoverEdge = -1;
    this.retarget();
    this.request();
  }

  /** `lit`: display node id -> match count (a group counts its matching members); null = nothing to highlight. */
  setHighlight(lit: Map<string, number> | null, selectedId: string | null): void {
    const sim = this.sim;
    this.selected = sim && selectedId ? sim.indexOf(selectedId) : -1;
    this.litCount = new Map();
    if (lit && sim) { const set = new Set<number>(); for (const [id, n] of lit) { const i = sim.indexOf(id); if (i >= 0) { set.add(i); this.litCount.set(i, n); } } this.matches = set; } else this.matches = null;
    this.litHubs = new Map();
    if (this.matches) for (const i of this.matches) { const at = this.hubOf.get(this.infos[i]?.hull ?? ""); if (at !== undefined) this.litHubs.set(at, (this.litHubs.get(at) ?? 0) + 1); }
    this.retarget();
    this.labelKey = "";
    this.request();
  }

  /* ---------- view ---------- */

  fit(animate = true): void {
    this.autoFit = true;
    this.fitSubset = null;
    this.viewT = this.fitView();
    if (!animate || this.reduced) this.view = { ...this.viewT };
    this.request();
  }

  /** From the sphere to the plane everything else works on: where each is seen, and how large. */
  private project(): void {
    const b = this.ball, s = this.sim;
    if (!b || !s) return;
    b.now = b.places.map((v) => turned(this.turn, v));
    b.now.forEach(([x, y, z], i) => { const near = EYE / (EYE - z); s.x[i] = x * near * b.radius; s.y[i] = y * near * b.radius; s.r[i] = this.infos[i]!.r * near * 0.95; b.near[i] = z > 0.12 ? s.x[i]! : NaN; });
  }
  /** 1 in front, a trace of it behind. */
  private depth(z: number): number { const t = Math.min(1, Math.max(0, (z + 0.3) / 0.85)); return 0.1 + 0.9 * t * t * (3 - 2 * t); }
  private depthOf(i: number): number { return this.ball ? this.depth(this.ball.now[i]?.[2] ?? 1) : 1; }
  private rotate(dx: number, dy: number): void { const R = this.ball!.radius * this.view.k * 1.25; this.facing = null; this.turn = turnBy(this.turn, dx / R, dy / R); this.setHover(-1); this.request(); }
  /** The globe on its own: it coasts to a stop, or turns to what was asked for. */
  private revolve(): boolean {
    if (!this.ball) return false;
    let moving = false;
    if (this.facing) {
      const next = turnTo(this.turn, this.facing, this.reduced ? 1 : 0.13);
      if (next) this.turn = next; else this.facing = null;
      moving = true;
    } else if (!this.pan && Math.abs(this.spin.right) + Math.abs(this.spin.down) > 0.0006) {
      this.turn = turnBy(this.turn, this.spin.right, this.spin.down);
      this.spin.right *= COAST; this.spin.down *= COAST; moving = true;
    }
    this.project();
    return moving;
  }
  private face(v: Vec): void { this.spin.right = this.spin.down = 0; this.facing = v; this.request(); }

  zoomBy(f: number): void {
    this.autoFit = false;
    const v = this.viewT, k = Math.min(Math.max(v.k * f, MIN_ZOOM), MAX_ZOOM);
    this.viewT = { k, tx: this.w / 2 - ((this.w / 2 - v.tx) / v.k) * k, ty: this.h / 2 - ((this.h / 2 - v.ty) / v.k) * k };
    if (this.reduced) this.view = { ...this.viewT };
    this.request();
  }

  centerOn(i: number): void {
    const sim = this.sim;
    if (!sim || i < 0) return;
    if (this.ball) { this.face(this.ball.places[i]!); return; }
    this.autoFit = false;
    const k = Math.max(this.view.k, 1.1);
    this.viewT = { k, tx: this.w / 2 - sim.x[i] * k, ty: this.h / 2 - sim.y[i] * k };
    if (this.reduced) this.view = { ...this.viewT };
    this.request();
  }

  private fitView(): View {
    const sim = this.sim;
    if (!sim || sim.n === 0) return { k: 1, tx: this.w / 2, ty: this.h / 2 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const pick = this.fitSubset && this.fitSubset.length ? this.fitSubset : null;
    for (let q = 0; q < (pick ? pick.length : sim.n); q++) { const i = pick ? pick[q] : q; const r = sim.r[i] + (this.areas && this.hulls.length ? 24 : this.hulls.length ? 22 : 6); x0 = Math.min(x0, sim.x[i] - r); x1 = Math.max(x1, sim.x[i] + r); y0 = Math.min(y0, sim.y[i] - r); y1 = Math.max(y1, sim.y[i] + r); }
    const grouped = this.infos.some((n) => n.group);
    // the legend chip covers the bottom strip of the canvas: fit into the rest; bubbles are not magnified beyond 2x
    if (this.areas) {
      if (this.hubOf.size) y1 += 18; // the names
      if (this.ball) { const R = this.ball.radius * RIM + 12; x0 = y0 = -R; x1 = y1 = R; }
      const H = Math.max(this.h - DOCK, 120), box = { minX: x0, minY: y0, maxX: x1, maxY: y1 }, o = { pad: 0.04, maxK: pick ? 2.8 : 1.9 };
      const v = fitTransform(box, this.w, H, o), legend = this.wrap.querySelector<HTMLElement>("[data-legend]");
      if (!legend || !legend.offsetWidth) return v;
      // Nothing may lie under the list of areas: the map moves aside for it, and only then gets smaller.
      const lw = legend.offsetLeft + legend.offsetWidth + 8, lh = legend.offsetTop - 8;
      const clear = (c: { k: number; tx: number; ty: number }) => { for (let i = 0; i < sim.n; i++) if (!(pick && !pick.includes(i)) && (sim.x[i] - sim.r[i] - 18) * c.k + c.tx < lw && (sim.y[i] + sim.r[i] + 18) * c.k + c.ty > lh) return false; return true; };
      for (let s = 1; s > 0.6; s -= 0.04) {
        const k = v.k * s, mx = (x0 + x1) / 2, my = (y0 + y1) / 2, right = Math.max(0, (this.w - (x1 - x0) * k) / 2 - 14), up = Math.max(0, (H - (y1 - y0) * k) / 2 - 14);
        for (const by of [0, 0.5, 1]) { const c = { k, tx: this.w / 2 - mx * k + right * by, ty: H / 2 - my * k - up * by }; if (clear(c)) return c; }
      }
      const f = fitTransform(box, this.w - lw, H, o);
      return { ...f, tx: f.tx + lw };
    }
    const top = this.hulls.length ? 24 : 0; // the titles of the areas stand above them
    const v = fitTransform({ minX: x0, minY: y0, maxX: x1, maxY: y1 }, this.w, this.h - DOCK - top, { pad: 0.045, maxK: pick ? 3 : grouped ? 2 : 3 });
    return { ...v, ty: v.ty + top };
  }

  private resize(initial = false): void {
    const r = this.wrap.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const dw = r.width - this.w, dh = r.height - this.h;
    this.w = r.width; this.h = r.height; this.dpr = dpr;
    this.canvas.width = Math.round(r.width * dpr); this.canvas.height = Math.round(r.height * dpr);
    if (!initial && this.sim) {
      if (this.autoFit) this.fit(false);
      else { this.view.tx += dw / 2; this.view.ty += dh / 2; this.viewT.tx += dw / 2; this.viewT.ty += dh / 2; }
    }
    this.labelKey = "";
    this.tip.style.display = "none"; // what it pointed at has moved
    this.request();
  }

  /* ---------- interaction ---------- */

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  private world(x: number, y: number): { x: number; y: number } { return { x: (x - this.view.tx) / this.view.k, y: (y - this.view.ty) / this.view.k }; }
  private hit(x: number, y: number): number { const s = this.sim; return s ? pickNode(this.ball?.near ?? s.x, s.y, s.r, this.view, x, y, 3) : -1; }
  /** Bring a memory that was opened elsewhere to the middle. */
  reveal(id: string): void { this.centerOn(this.sim?.indexOf(id) ?? -1); }
  private userMoved(): void { this.autoFit = false; this.viewT = { ...this.view }; }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    try { this.canvas.setPointerCapture?.(e.pointerId); } catch { /* synthetic or already released pointer */ }
    this.canvas.focus({ preventScroll: true });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, w = this.world(mid.x, mid.y);
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: this.view.k, wx: w.x, wy: w.y };
      this.drag = null; this.pan = null; this.endDragSim();
      return;
    }
    const chip = this.chips.find((c) => p.x >= c.x0 && p.x <= c.x1 && p.y >= c.y0 && p.y <= c.y1);
    if (chip) { this.cb.onToggleGroup(chip.key); return; }
    this.spin.right = this.spin.down = 0; this.facing = null;
    const i = this.hit(p.x, p.y);
    if (i >= 0) this.drag = { i, moved: false, sx: p.x, sy: p.y };
    else this.pan = { x: p.x, y: p.y, moved: false };
  }

  private onMove(e: PointerEvent): void {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const k = Math.min(Math.max(this.pinch.k * ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / this.pinch.d), MIN_ZOOM), MAX_ZOOM);
      this.view = this.ball ? { ...this.view, k } : { k, tx: mid.x - this.pinch.wx * k, ty: mid.y - this.pinch.wy * k };
      this.userMoved(); this.request();
      return;
    }
    if (this.drag) {
      const d = this.drag;
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) < 4) return;
      // The globe is taken hold of anywhere, also by a memory.
      if (this.ball) { this.drag = null; this.pan = { x: d.sx, y: d.sy, moved: true }; }
    }
    if (this.drag) {
      const d = this.drag, sim = this.sim!;
      if (!d.moved) { d.moved = true; this.userMoved(); this.setHover(-1); if (!this.reduced) { sim.alphaTarget = 0.3; sim.reheat(0.3); } }
      const w = this.world(p.x, p.y);
      const own = this.infos[d.i];
      if (own.hub) { const dx = w.x - sim.x[d.i], dy = w.y - sim.y[d.i]; for (const i of this.hulls.find((h) => h.key === own.groupKey)?.idx ?? []) { sim.x[i] += dx; sim.y[i] += dy; } sim.x[d.i] = w.x; sim.y[d.i] = w.y; }
      sim.fx[d.i] = w.x; sim.fy[d.i] = w.y;
      if (this.reduced) { sim.x[d.i] = w.x; sim.y[d.i] = w.y; }
      this.request();
      return;
    }
    if (this.pan) {
      const d = this.pan, dx = p.x - d.x, dy = p.y - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true; d.x = p.x; d.y = p.y;
      if (this.ball) {
        const R = this.ball.radius * this.view.k * 1.25;
        this.spin = { right: this.spin.right * 0.4 + (dx / R) * 0.6, down: this.spin.down * 0.4 + (dy / R) * 0.6, at: performance.now() };
        this.rotate(dx, dy);
        return;
      }
      this.view.tx += dx; this.view.ty += dy;
      this.userMoved(); this.request();
      return;
    }
    if (e.pointerType !== "touch") { const i = this.hit(p.x, p.y); this.setHover(i, p, i < 0 ? this.pickEdge(p.x, p.y) : -1); }
  }

  /** Nearest edge within 6 px of the pointer (screen space), or -1. Only used when no node is under the pointer. */
  private pickEdge(px: number, py: number): number {
    const s = this.sim, k = this.view.k;
    if (!s) return -1;
    let best = -1, bd = 6;
    // The edges are gentle quadratic curves: test the pointer against 8 chords of each curve (screen space).
    const tx = this.view.tx, ty = this.view.ty;
    for (let i = 0; i < this.edges.length; i++) {
      if (this.ball && this.depthOfEdge(this.edges[i]) < 0.6) continue;
      const c = this.curve(this.edges[i]);
      const x0 = c[0] * k + tx, y0 = c[1] * k + ty, cx = c[2] * k + tx, cy = c[3] * k + ty, x1 = c[4] * k + tx, y1 = c[5] * k + ty;
      if (px < Math.min(x0, cx, x1) - bd || px > Math.max(x0, cx, x1) + bd || py < Math.min(y0, cy, y1) - bd || py > Math.max(y0, cy, y1) + bd) continue;
      let ax = x0, ay = y0;
      for (let q = 1; q <= 8; q++) {
        const t = q / 8, u = 1 - t, bx = u * u * x0 + 2 * u * t * cx + t * t * x1, by = u * u * y0 + 2 * u * t * cy + t * t * y1;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const h = Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / l2, 0), 1);
        const d = Math.hypot(px - (ax + h * dx), py - (ay + h * dy));
        if (d < bd) { bd = d; best = i; }
        ax = bx; ay = by;
      }
    }
    return best;
  }

  private onUp(e: PointerEvent): void {
    const p = this.local(e);
    this.pointers.delete(e.pointerId);
    try { this.canvas.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
    if (this.pinch) { if (this.pointers.size < 2) this.pinch = null; return; }
    const d = this.drag;
    if (d) {
      this.endDragSim();
      this.drag = null;
      if (!d.moved) {
        const info = this.infos[d.i];
        if ((info?.group || info?.hub) && info.groupKey) {
          // the middle of an open area is the other way round: a click goes there, a double click folds it
          const once = info.hub ? this.cb.onFocusGroup : this.cb.onToggleGroup, twice = info.hub ? this.cb.onToggleGroup : this.cb.onFocusGroup;
          // single click expands / collapses (after a short wait), double click focuses the group instead
          const key = info.groupKey;
          if (this.pending && this.pending.key === key) { window.clearTimeout(this.pending.timer); this.pending = null; twice(key); }
          else this.pending = { key, timer: window.setTimeout(() => { this.pending = null; once(key); }, this.reduced ? 0 : 260) };
        } else if (info) {
          const now = performance.now();
          this.cb.onSelect(info.id);
          if (this.lastClick.id === info.id && now - this.lastClick.t < 350) this.centerOn(d.i);
          this.lastClick = { id: info.id, t: now };
        }
      }
      return;
    }
    if (this.pan && !this.pan.moved) this.cb.onClear?.();
    if (this.ball && (this.reduced || performance.now() - this.spin.at > 70)) this.spin.right = this.spin.down = 0; // held still before letting go
    this.pan = null;
    if (e.pointerType === "touch") this.setHover(-1); else { const i = this.hit(p.x, p.y); this.setHover(i, p, i < 0 ? this.pickEdge(p.x, p.y) : -1); }
  }

  private endDragSim(): void {
    const s = this.sim, d = this.drag;
    if (!s || !d) return;
    s.fx[d.i] = NaN; s.fy[d.i] = NaN; s.alphaTarget = 0;
    this.request();
  }

  private wheelState = newWheelState();

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.local(e), v = this.view;
    const action = wheelAction(e, loadCanvasScroll(), this.wheelState, e.timeStamp || performance.now());
    if (action === "pan") {
      const d = wheelPixels(e, this.h);
      if (this.ball) { this.spin.right = this.spin.down = 0; this.rotate(-d.x, -d.y); return; }
      v.tx -= e.shiftKey && d.x === 0 ? d.y : d.x; v.ty -= e.shiftKey && d.x === 0 ? 0 : d.y;
      this.userMoved(); this.request();
      return;
    }
    const k = Math.min(Math.max(v.k * (action === "pinch" ? pinchFactor(e.deltaY, e.deltaMode) : Math.exp(-e.deltaY * 0.0015)), MIN_ZOOM), MAX_ZOOM);
    if (this.ball) { v.k = k; this.userMoved(); this.request(); return; } // it stays in the middle
    v.tx = p.x - ((p.x - v.tx) / v.k) * k; v.ty = p.y - ((p.y - v.ty) / v.k) * k; v.k = k;
    this.userMoved(); this.request();
  }

  private onKey(e: KeyboardEvent): void {
    const to = this.ball && ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (to) { e.preventDefault(); const by = this.reduced ? 0.25 : 0; this.facing = null; if (by) this.turn = turnBy(this.turn, to[0] * by, to[1] * by); else { this.spin.right = to[0] * 0.02; this.spin.down = to[1] * 0.02; } this.request(); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); this.zoomBy(1.3); }
    else if (e.key === "-") { e.preventDefault(); this.zoomBy(1 / 1.3); }
    else if (e.key === "0") { e.preventDefault(); this.fit(true); }
    else if (e.key === "Enter" && this.hover >= 0) { const n = this.infos[this.hover]; if (n.group && n.groupKey) this.cb.onToggleGroup(n.groupKey); else if (n.hub && n.groupKey) this.cb.onFocusGroup(n.groupKey); else this.cb.onSelect(n.id); }
  }

  private setHover(i: number, p?: { x: number; y: number }, edge = -1): void {
    const tip = this.tip;
    let text = "";
    if (i >= 0) text = this.infos[i].title;
    else if (edge >= 0) { const e = this.edges[edge]; text = e.sup ? `${this.infos[e.a].label} superseded by ${this.infos[e.b].label}${e.count > 1 ? ` (${e.count} links)` : ""}` : `${e.count} ${e.count === 1 ? "link" : "links"}: ${this.infos[e.a].label} ↔ ${this.infos[e.b].label}`; }
    if (text && p) {
      tip.textContent = text;
      const sub = i >= 0 ? this.infos[i].sub : undefined;
      if (sub) { const line = document.createElement("span"); line.className = "mem-tip-sub"; line.textContent = sub; tip.append(line); }
      tip.style.display = "block";
      tip.style.left = `${Math.min(p.x + 12, this.w - 260)}px`;
      tip.style.top = `${Math.max(p.y - 34, 4)}px`;
    } else if (!text) tip.style.display = "none";
    const chip = p ? this.chips.find((c) => p.x >= c.x0 && p.x <= c.x1 && p.y >= c.y0 && p.y <= c.y1)?.key ?? "" : "", overChip = !!chip;
    if (chip !== this.chipHover) { this.chipHover = chip; this.request(); }
    this.canvas.style.cursor = i >= 0 || overChip ? "pointer" : edge >= 0 ? "help" : this.pan ? "grabbing" : "grab";
    if (i === this.hover && edge === this.hoverEdge) return;
    this.hover = i; this.hoverEdge = edge;
    this.retarget();
    this.labelKey = "";
    this.request();
  }

  /* ---------- animation ---------- */

  private retarget(): void {
    const n = this.infos.length;
    if (this.tgt.length !== n) { this.tgt = new Float32Array(n).fill(1); this.cur = new Float32Array(n).fill(1); }
    const h = this.hover >= 0 ? this.hover : this.peeked, m = this.matches, he = this.hoverEdge;
    if (h < 0 && he >= 0) {
      this.tgt.fill(DIM); this.tgt[this.edges[he].a] = 1; this.tgt[this.edges[he].b] = 1;
      this.dimTarget = 1;
      this.edges.forEach((_e, i) => { this.eBright[i] = i === he ? 1 : 0; });
    } else if (h >= 0) {
      this.tgt.fill(DIM); this.tgt[h] = 1;
      const own = this.infos[h];
      const from = new Set(own.hub ? this.hulls.find((x) => x.key === own.groupKey)?.idx ?? [] : [h]);
      for (const i of from) { this.tgt[i] = 1; for (const j of this.nbrs[i] ?? []) this.tgt[j] = 1; }
      const home = own.hub ? undefined : this.hubOf.get(own.hull ?? "");
      if (home !== undefined) this.tgt[home] = 1;
      this.dimTarget = 1;
      this.edges.forEach((e, i) => { this.eBright[i] = from.has(e.a) || from.has(e.b) ? 1 : 0; });
    } else if (this.only) {
      const s = this.only;
      for (let i = 0; i < n; i++) this.tgt[i] = s.has(i) ? 1 : DIM;
      this.dimTarget = 1;
      this.edges.forEach((e, i) => { this.eBright[i] = s.has(e.a) && s.has(e.b) ? 1 : 0; });
    } else if (m) {
      for (let i = 0; i < n; i++) this.tgt[i] = m.has(i) || this.litHubs.has(i) ? 1 : DIM;
      this.dimTarget = 1;
      this.edges.forEach((e, i) => { this.eBright[i] = m.has(e.a) && m.has(e.b) ? 1 : 0; });
    } else {
      this.tgt.fill(1); this.dimTarget = 0; this.eBright.fill(1);
    }
    if (this.reduced) { this.cur.set(this.tgt); this.dimMix = this.dimTarget; }
  }

  request(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(_t: number): void {
    this.raf = 0;
    const t0 = performance.now();
    // Opened before the styles of the app were there: read them again until they are.
    if (this.colors.fg === "currentColor") { this.colors = this.readColors(); this.widthCache.clear(); this.labelKey = ""; if (this.colors.fg === "currentColor") window.setTimeout(() => this.request(), 100); }
    const sim = this.sim;
    let busy = false;
    if (sim && !this.reduced && !sim.settled) { sim.tick(); busy = true; }
    if (this.revolve()) busy = true;
    // eased node fade and view
    const c = this.cur, g = this.tgt;
    for (let i = 0; i < c.length; i++) {
      const d = g[i] - c[i];
      if (Math.abs(d) > 0.008) { c[i] += d * 0.3; busy = true; } else c[i] = g[i];
    }
    const dm = this.dimTarget - this.dimMix;
    if (Math.abs(dm) > 0.008) { this.dimMix += dm * 0.3; busy = true; } else this.dimMix = this.dimTarget;
    if (this.autoFit && sim && !sim.settled) this.viewT = this.fitView();
    const v = this.view, vt = this.viewT;
    if (Math.abs(vt.k - v.k) > 0.0005 || Math.abs(vt.tx - v.tx) > 0.1 || Math.abs(vt.ty - v.ty) > 0.1) {
      if (this.reduced) this.view = { ...vt };
      else { v.k += (vt.k - v.k) * ease; v.tx += (vt.tx - v.tx) * ease; v.ty += (vt.ty - v.ty) * ease; busy = true; }
    } else if (v.k !== vt.k || v.tx !== vt.tx || v.ty !== vt.ty) this.view = { ...vt };
    if (this.drag?.moved && !this.reduced) busy = true;
    this.draw(t0, busy);
    if (this.titles.length !== this.chips.length) this.request();
    this.syncAttrs();
    const ms = performance.now() - t0;
    this.samples.push(ms); if (this.samples.length > 400) this.samples.shift();
    if (busy) this.request();
  }

  /* ---------- drawing ---------- */

  private readColors(): Colors {
    const cs = getComputedStyle(this.canvas);
    // Theme variables only. A missing variable falls through to another theme variable and finally to currentColor (never a literal colour).
    const v = (...names: string[]) => { for (const n of names) { const x = cs.getPropertyValue(n).trim(); if (x) return x; } return "currentColor"; };
    return {
      types: { fact: v("--mem-fact", "--chart-2", "--foreground"), decision: v("--mem-decision", "--chart-3", "--foreground"), procedure: v("--mem-procedure", "--chart-4", "--foreground"), reference: v("--mem-reference", "--chart-1", "--foreground"), episode: v("--mem-episode", "--chart-5", "--foreground") },
      areas: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => v(`--mem-area-${n}`, "--mem-fact", "--foreground")), other: v("--mem-area-other", "--muted-foreground", "--foreground"),
      muted: v("--muted-foreground", "--foreground"), accent: v("--mem-link-supersedes", "--primary-text", "--primary", "--foreground"), fg: v("--foreground"),
      bg: v("--mem-stage", "--background", "--card"), dot: v("--mem-stage-dot", "--border", "--muted-foreground"), edge: v("--mem-link", "--muted-foreground", "--foreground"),
      card: v("--popover", "--card", "--background"), border: v("--border", "--muted-foreground"),
      font: cs.fontFamily || "sans-serif",
    };
  }

  private textW(text: string): number {
    let w = this.widthCache.get(text);
    if (w === undefined) { w = this.ctx.measureText(text).width; if (this.widthCache.size > 4000) this.widthCache.clear(); this.widthCache.set(text, w); }
    return w;
  }

  /** Canvas dot grid that pans and zooms with the graph, like the agent canvas behind this dialog. */
  private drawGrid(): void {
    const ctx = this.ctx, k = this.view.k;
    let step = GRID * k;
    while (step < 14) step *= 2;
    while (step > 56) step /= 2;
    const ox = ((this.view.tx % step) + step) % step, oy = ((this.view.ty % step) + step) % step;
    const s = Math.min(1.6, Math.max(1, k * 1.2));
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = this.colors.dot;
    ctx.beginPath();
    for (let y = oy; y < this.h; y += step) for (let x = ox; x < this.w; x += step) ctx.rect(x - s / 2, y - s / 2, s, s);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private draw(_t0: number, moving: boolean): void {
    const ctx = this.ctx, sim = this.sim, col = this.colors, k = this.view.k;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.areas) this.drawGrid();
    if (!sim || sim.n === 0) return;
    ctx.save();
    ctx.translate(this.view.tx, this.view.ty);
    ctx.scale(k, k);
    ctx.lineCap = "round";
    const px = 1 / k; // one screen pixel in world units
    const lw = 1 / Math.max(k, 0.6); // line widths stop thinning out below 0.6x so far views stay legible

    // hulls of expanded groups: a faint tinted disc with a hairline rim behind the members
    this.titles = this.chips; this.chips = [];
    const hullGeo: Array<{ h: HullIn & { idx: number[] }; cx: number; cy: number; r: number; top: number }> = [];
    for (const h of this.hulls) {
      if (!h.idx.length) continue;
      let cx = 0, cy = 0;
      for (const i of h.idx) { cx += sim.x[i]; cy += sim.y[i]; }
      cx /= h.idx.length; cy /= h.idx.length;
      let r = 0;
      for (const i of h.idx) r = Math.max(r, Math.hypot(sim.x[i] - cx, sim.y[i] - cy) + sim.r[i]);
      r += 18;
      hullGeo.push({ h, cx, cy, r, top: cy - r });
      const color = this.colorOf(h.color), hub = this.hubOf.get(h.key);
      ctx.fillStyle = color; ctx.strokeStyle = color;
      const hard = outline((hub === undefined ? h.idx : [hub, ...h.idx]).map((i) => ({ x: sim.x[i], y: sim.y[i], r: sim.r[i] })), this.areas ? 17 : 22);
      const shape = this.areas ? soften(hard, cx, cy) : hard;
      if (hub !== undefined) this.foot.set(hub, Math.max(...shape.map((p) => p.y)) - sim.y[hub]);
      hullGeo[hullGeo.length - 1]!.top = Math.min(...shape.map((p) => p.y));
      // through the middle of each side, with the corners as handles: no corner is left
      ctx.beginPath();
      shape.forEach((p, i) => { const q = shape[(i + 1) % shape.length]!, mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2; if (i) ctx.quadraticCurveTo(p.x, p.y, mx, my); else ctx.moveTo(mx, my); });
      const first = shape[0]!, second = shape[1]!;
      ctx.quadraticCurveTo(first.x, first.y, (first.x + second.x) / 2, (first.y + second.y) / 2); ctx.closePath();
      if (this.areas) {
        // lit from the upper left: the tint and the rim both thin out away from it
        const on = 0.25 + 0.75 * (hub === undefined ? 1 : this.cur[hub]);
        const fill = ctx.createLinearGradient(cx - r * 0.7, cy - r * 0.8, cx + r * 0.6, cy + r * 0.8);
        fill.addColorStop(0, fade(color, 0.27)); fill.addColorStop(1, fade(color, 0.07));
        ctx.globalAlpha = on; ctx.fillStyle = fill; ctx.fill();
        const rim = ctx.createLinearGradient(cx - r * 0.7, cy - r * 0.8, cx + r * 0.6, cy + r * 0.8);
        rim.addColorStop(0, fade(color, 0.75)); rim.addColorStop(0.55, fade(color, 0.18)); rim.addColorStop(1, fade(color, 0.3));
        ctx.strokeStyle = rim; ctx.lineWidth = px; ctx.stroke();
        if (hub !== undefined) {
          ctx.globalAlpha = 0.16 * on; ctx.strokeStyle = color; ctx.lineWidth = px;
          ctx.beginPath(); for (const i of h.idx) { ctx.moveTo(sim.x[hub], sim.y[hub]); ctx.lineTo(sim.x[i], sim.y[i]); } ctx.stroke();
        }
        continue;
      }
      ctx.globalAlpha = 0.07; ctx.fill();
      ctx.globalAlpha = 0.22; ctx.lineWidth = px; ctx.stroke();
    }

    if (this.ball) this.drawBall(px);
    // similarity edges: thin, muted, gently curved; one path per (weight bucket, bright|dim) instead of one stroke per edge
    const dim = 1 - 0.9 * this.dimMix;
    ctx.strokeStyle = col.edge;
    // On the page, links inside an area whisper: that they belong together is already said by the area.
    const lane = this.edges.map((e, i) => (this.areas && this.infos[e.a].hull && this.infos[e.a].hull === this.infos[e.b].hull ? 2 : this.eBright[i]));
    for (const bright of [0, 1, 2]) {
      for (let b = 0; b < BUCKETS; b++) {
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < this.edges.length; i++) {
          const e = this.edges[i];
          if (this.ball || e.sup || lane[i] !== bright || Math.min(BUCKETS - 1, Math.floor(Math.min(Math.max(e.s, 0), 0.9999) * BUCKETS)) !== b) continue;
          const c = this.curve(e); ctx.moveTo(c[0], c[1]); ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]); any = true;
        }
        if (!any) continue;
        const f = b / (BUCKETS - 1);
        ctx.lineWidth = (0.7 + f * 0.9) * lw;
        ctx.globalAlpha = (0.16 + f * 0.34) * (bright === 1 ? 1 : dim) * (bright === 2 ? 0.45 : 1);
        ctx.stroke();
      }
    }
    if (this.ball) {
      // by how far away they are instead: the near ones clear, those behind a trace
      ctx.lineWidth = lw;
      for (const bright of [0, 1]) for (let b = 0; b < 5; b++) {
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < this.edges.length; i++) {
          const e = this.edges[i];
          if (e.sup || this.eBright[i] !== bright || Math.min(4, Math.floor(this.depthOfEdge(e) * 5)) !== b) continue;
          const c = this.curve(e); ctx.moveTo(c[0], c[1]); ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]); any = true;
        }
        if (any) { ctx.globalAlpha = 0.62 * ((b + 0.5) / 5) * (bright ? 1 : dim); ctx.stroke(); }
      }
    }
    // focus edges (hovered node or edge, else the selected node): coloured from one endpoint to the other
    const focus = this.hover >= 0 || this.hoverEdge >= 0 ? (this.dimMix > 0.05 ? this.dimMix : 0) : this.selected >= 0 ? 0.75 : 0;
    if (focus > 0) {
      const sel = this.hover < 0 && this.hoverEdge < 0 ? this.selected : -1;
      ctx.lineWidth = (this.areas ? 1.1 : 1.7) * lw;
      for (let i = 0; i < this.edges.length; i++) {
        const e = this.edges[i];
        if (e.sup) continue;
        if (sel >= 0 ? e.a !== sel && e.b !== sel : this.eBright[i] !== 1) continue;
        const c = this.curve(e), g = ctx.createLinearGradient(c[0], c[1], c[4], c[5]);
        g.addColorStop(0, this.colorOf(this.infos[e.a].color)); g.addColorStop(1, this.colorOf(this.infos[e.b].color));
        ctx.strokeStyle = g; ctx.globalAlpha = 0.85 * focus * this.depthOfEdge(e);
        ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]); ctx.stroke();
      }
    }
    // supersedes: dashed accent curve with a small arrow head at the newer memory
    ctx.strokeStyle = col.accent; ctx.fillStyle = col.accent;
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      if (!e.sup) continue;
      const c = this.curve(e), tdx = c[4] - c[2], tdy = c[5] - c[3], d = Math.hypot(tdx, tdy) || 1, ux = tdx / d, uy = tdy / d;
      const back = this.infos[e.b].group ? 3 * px : sim.r[e.b] + 3 * px;
      const ex = c[4] - ux * back, ey = c[5] - uy * back, s = 6.5 * lw;
      ctx.globalAlpha = 0.9 * (this.eBright[i] ? 1 : dim) * this.depthOfEdge(e);
      ctx.setLineDash([4 * lw, 3.5 * lw]); ctx.lineWidth = 1.5 * lw;
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.quadraticCurveTo(c[2], c[3], ex, ey); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - ux * s - uy * s * 0.55, ey - uy * s + ux * s * 0.55); ctx.lineTo(ex - ux * s + uy * s * 0.55, ey - uy * s - ux * s * 0.55); ctx.closePath(); ctx.fill();
    }

    // nodes: soft discs with a cut-out rim in the stage colour; hovered / selected ones glow and draw last
    const minR = (this.ball ? 1.6 : 3) * px;
    const order = Array.from({ length: sim.n }, (_, i) => i);
    if (this.ball) { const now = this.ball.now; order.sort((a, b) => now[a]![2] - now[b]![2]); }
    for (let pass = 0; pass < 2; pass++) {
      for (const i of order) {
        const top = i === this.hover || i === this.selected;
        if ((pass === 1) !== top) continue;
        const n = this.infos[i], far = this.depthOf(i), a = this.cur[i] * far, r = Math.max(sim.r[i], minR), x = sim.x[i], y = sim.y[i], color = this.colorOf(n.color);
        if (top) {
          const glow = r + (n.group ? 10 : 14) * px, g = ctx.createRadialGradient(x, y, r * 0.6, x, y, glow);
          g.addColorStop(0, color); g.addColorStop(1, "transparent");
          ctx.globalAlpha = (i === this.selected ? 0.5 : 0.36) * far; ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(x, y, glow, 0, TAU); ctx.fill();
        }
        ctx.fillStyle = color; ctx.strokeStyle = color;
        if (n.pinned) { ctx.globalAlpha = 0.85 * a; ctx.lineWidth = 1.4 * px; ctx.beginPath(); ctx.arc(x, y, r + 3.5 * px, 0, TAU); ctx.stroke(); }
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
        if (n.group) {
          ctx.globalAlpha = 0.16 * a; ctx.fill();
          ctx.globalAlpha = 0.9 * a; ctx.lineWidth = 1.6 * px; ctx.stroke();
          ctx.globalAlpha = 0.35 * a; ctx.beginPath(); ctx.arc(x, y, Math.max(r - 5 * px, r * 0.82), 0, TAU); ctx.lineWidth = px; ctx.stroke();
        } else if (n.forgotten) {
          ctx.globalAlpha = 0.12 * a; ctx.fill();
          ctx.globalAlpha = 0.7 * a; ctx.lineWidth = 1.3 * px; ctx.setLineDash([2.5 * px, 2 * px]); ctx.stroke(); ctx.setLineDash([]);
        } else {
          if (!this.areas) { ctx.globalAlpha = 0.16 * a; ctx.beginPath(); ctx.arc(x, y, r + 4 * lw, 0, TAU); ctx.fill(); } // halo
          ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
          if (n.hub) { const light = ctx.createRadialGradient(x - r * 0.4, y - r * 0.5, 0, x - r * 0.4, y - r * 0.5, r * 1.5); light.addColorStop(0, "rgba(255,255,255,0.38)"); light.addColorStop(1, "rgba(255,255,255,0)"); ctx.fillStyle = light; ctx.fill(); }
        }
        if (top) { ctx.globalAlpha = (i === this.selected ? 1 : 0.7) * far; ctx.strokeStyle = col.fg; ctx.lineWidth = (i === this.selected ? 2 : 1.4) * px; ctx.beginPath(); ctx.arc(x, y, r + (n.pinned ? 6 : 3) * px, 0, TAU); ctx.stroke(); }
      }
    }
    ctx.restore();

    // labels in screen space (constant size), collision-aware; the hovered / selected label sits in a pill
    ctx.globalAlpha = 1;
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round";
    ctx.font = `500 11px ${col.font}`;
    this.layoutLabels(moving);
    const quiet = this.hover < 0 && this.hoverEdge < 0 && !this.matches;
    for (const l of this.placed) {
      const i = sim.indexOf(l.id);
      if (i < 0) continue;
      const sx = sim.x[i] * k + this.view.tx, sy = sim.y[i] * k + this.view.ty, r = Math.max(sim.r[i] * k, 3), text = this.labelOf(i), ly = sy + (this.infos[i].hub ? (this.foot.get(i) ?? 0) * k : r) + 13;
      const strong = i === this.hover || i === this.selected;
      if (this.ball && this.ball.now[i]![2] < 0.1) continue; // gone round the edge
      if (this.infos[i].hub) {
        ctx.font = `600 13px ${col.font}`;
        ctx.globalAlpha = Math.max(this.cur[i], 0.35); ctx.strokeStyle = col.bg; ctx.lineWidth = 4; ctx.strokeText(text, sx, ly + 5);
        ctx.fillStyle = col.fg; ctx.fillText(text, sx, ly + 5);
        ctx.font = `500 11px ${col.font}`;
        continue;
      }
      if (strong) {
        ctx.font = `600 11px ${col.font}`;
        const w = this.textW(text) + 14;
        ctx.globalAlpha = 0.96; ctx.fillStyle = col.card; ctx.strokeStyle = col.border; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(sx - w / 2, ly - 12, w, 17, 8.5); ctx.fill(); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillStyle = col.fg; ctx.fillText(text, sx, ly);
        ctx.font = `500 11px ${col.font}`;
        continue;
      }
      // resting labels are a step quieter than lit ones so the eye lands on the nodes first
      ctx.globalAlpha = Math.max(this.cur[i], 0.45) * this.depthOf(i) * (quiet && !this.infos[i].group ? 0.82 : 1);
      ctx.strokeStyle = col.bg; ctx.lineWidth = 3.5; ctx.strokeText(text, sx, ly);
      ctx.fillStyle = col.fg; ctx.fillText(text, sx, ly);
    }
    // member count inside each group bubble
    ctx.font = `600 13px ${col.font}`;
    for (let i = 0; i < sim.n; i++) {
      const n = this.infos[i];
      if (!n.group && !n.hub) continue;
      const r = sim.r[i] * k;
      if (r < 11) continue;
      ctx.globalAlpha = Math.max(this.cur[i], 0.35); ctx.fillStyle = n.hub ? col.bg : col.fg;
      ctx.fillText(String((n.hub && this.tally ? this.litHubs.get(i) : this.litCount.get(i)) ?? n.count), sim.x[i] * k + this.view.tx, sim.y[i] * k + this.view.ty + 4.5);
    }
    // titles of the areas (click folds one into a bubble)
    ctx.font = `600 12px ${col.font}`;
    for (const g of this.areas ? [] : hullGeo) {
      const text = `${g.h.label}  ${g.h.idx.length}`, w = ctx.measureText(text).width + 26;
      const x = Math.min(Math.max(g.cx * k + this.view.tx, w / 2 + 4), this.w - w / 2 - 4), y = Math.min(Math.max(g.top * k + this.view.ty - 11, 14), this.h - 14);
      const box = { key: g.h.key, x0: x - w / 2, y0: y - 10, x1: x + w / 2, y1: y + 10 };
      this.chips.push(box);
      const color = this.colorOf(g.h.color);
      if (this.chipHover === g.h.key) { ctx.globalAlpha = 0.97; ctx.fillStyle = col.card; ctx.strokeStyle = col.border; ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(box.x0, box.y0, w, 20, 6); ctx.fill(); ctx.stroke(); }
      ctx.globalAlpha = 1 - 0.55 * this.dimMix; ctx.strokeStyle = col.bg; ctx.lineWidth = 4; ctx.strokeText(text, x + 6, y + 4);
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(box.x0 + 10, y, 3.5, 0, TAU); ctx.fill();
      ctx.fillStyle = col.fg; ctx.fillText(text, x + 6, y + 4);
    }
    ctx.globalAlpha = 1;
  }

  /** Segment of an edge in world coordinates; it stops at the rim of a group bubble instead of running through it. */
  private seg(e: { a: number; b: number }): [number, number, number, number] {
    const s = this.sim!, ax = s.x[e.a], ay = s.y[e.a], bx = s.x[e.b], by = s.y[e.b];
    const ga = this.infos[e.a].group, gb = this.infos[e.b].group;
    if (!ga && !gb) return [ax, ay, bx, by];
    const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
    const ra = ga ? s.r[e.a] : 0, rb = gb ? s.r[e.b] : 0;
    if (ra + rb >= d) return [ax, ay, ax, ay];
    return [ax + ux * ra, ay + uy * ra, bx - ux * rb, by - uy * rb];
  }

  private depthOfEdge(e: { a: number; b: number }): number { const n = this.ball?.now; return n ? this.depth((n[e.a]![2] + n[e.b]![2]) / 2) : 1; }

  /** The body of the globe: shaded to its rim, with the lines of a map that turn with it. */
  private drawBall(px: number): void {
    const { ctx, colors: col } = this, R = this.ball!.radius, rim = R * RIM + 5;
    const body = ctx.createRadialGradient(-rim * 0.32, -rim * 0.38, rim * 0.1, 0, 0, rim);
    body.addColorStop(0, fade(col.fg, 0.015)); body.addColorStop(0.7, fade(col.fg, 0.03)); body.addColorStop(1, fade(col.fg, 0.1));
    ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(0, 0, rim, 0, TAU); ctx.fillStyle = body; ctx.fill();
    const edge = ctx.createLinearGradient(-rim * 0.7, -rim * 0.7, rim * 0.7, rim * 0.7);
    edge.addColorStop(0, fade(col.fg, 0.4)); edge.addColorStop(0.5, fade(col.fg, 0.1)); edge.addColorStop(1, fade(col.fg, 0.2));
    ctx.strokeStyle = edge; ctx.lineWidth = px; ctx.stroke();
    ctx.strokeStyle = col.fg; ctx.lineWidth = 0.8 * px;
    const line = (at: (a: number) => Vec) => {
      for (const front of [false, true]) {
        ctx.beginPath();
        let on = false;
        for (let i = 0; i <= 60; i++) {
          const [x, y, z] = turned(this.turn, at((i / 60) * TAU)), near = (EYE / (EYE - z)) * R;
          if (z > 1 / EYE !== front) { on = false; continue; }
          if (on) ctx.lineTo(x * near, y * near); else ctx.moveTo(x * near, y * near);
          on = true;
        }
        ctx.globalAlpha = front ? 0.075 : 0.03; ctx.stroke();
      }
    };
    for (let m = 0; m < 6; m++) { const c = Math.cos((m / 6) * Math.PI), s = Math.sin((m / 6) * Math.PI); line((a) => [Math.cos(a) * c, Math.sin(a), Math.cos(a) * s]); }
    for (let p = -2; p <= 2; p++) { const lat = (p * Math.PI) / 6, c = Math.cos(lat), y = Math.sin(lat); line((a) => [Math.cos(a) * c, y, Math.sin(a) * c]); }
  }

  /** Quadratic curve of an edge: [x0, y0, cx, cy, x1, y1]. Bends to the same side for a given pair (lower index first), so parallel links never cross over. */
  private curve(e: { a: number; b: number }): [number, number, number, number, number, number] {
    if (this.ball) {
      // along the surface: through the point of the sphere halfway
      const { now, radius } = this.ball, s = this.sim!, A = now[e.a]!, B = now[e.b]!, mx = A[0] + B[0], my = A[1] + B[1], mz = A[2] + B[2], l = Math.hypot(mx, my, mz) || 1, near = (EYE / (EYE - mz / l)) * radius;
      return [s.x[e.a], s.y[e.a], 2 * (mx / l) * near - (s.x[e.a] + s.x[e.b]) / 2, 2 * (my / l) * near - (s.y[e.a] + s.y[e.b]) / 2, s.x[e.b], s.y[e.b]];
    }
    const q = this.seg(e), dx = q[2] - q[0], dy = q[3] - q[1], sign = this.areas ? 0 : e.a < e.b ? 1 : -1;
    return [q[0], q[1], (q[0] + q[2]) / 2 - dy * BEND * sign, (q[1] + q[3]) / 2 + dx * BEND * sign, q[2], q[3]];
  }

  /** Colour of a node / hull: a type token or one of the four --mem-* tokens by index. */
  private colorOf(key: string): string {
    const t = this.colors.types;
    if (key === "area:other") return this.colors.other;
    if (key.startsWith("area:")) return this.colors.areas[Number(key.slice(5)) % this.colors.areas.length]!;
    if (key.startsWith("type:")) return t[key.slice(5) as MemoryType] ?? this.colors.fg;
    return [t.fact, t.decision, t.procedure, t.episode][Number(key.slice(4)) % 4] ?? this.colors.fg;
  }

  /** Label text: groups carry name + count (and "m of n" while a search lights them). */
  private labelOf(i: number): string {
    const n = this.infos[i];
    if (n.hub) return this.tally && this.matches && this.litHubs.has(i) ? `${n.label} · ${this.litHubs.get(i)} of ${n.count}` : n.label;
    if (!n.group) return n.label;
    const m = this.litCount.get(i);
    return this.matches && m !== undefined ? `${n.label} · ${m} of ${n.count}` : `${n.label} · ${n.count}`;
  }

  private layoutLabels(moving: boolean): void {
    const sim = this.sim;
    if (!sim) return;
    const k = this.view.k, now = performance.now();
    const key = [Math.round(k * 50), Math.round(this.view.tx / 4), Math.round(this.view.ty / 4), this.hover, this.hoverEdge, this.selected, this.matches?.size ?? -1, this.infos.length, this.w | 0, this.h | 0, sim.settled ? 1 : 0, this.titles.length, ...(this.ball ? [this.turn[0][0], this.turn[0][2], this.turn[1][1], this.turn[1][2]].map((v) => Math.round(v * 60)) : [])].join("|");
    if (key === this.labelKey && !moving) return;
    if (moving && now - this.labelAt < 140 && this.placed.length) return;
    this.labelKey = key; this.labelAt = now;
    const forced = new Set<number>();
    if (this.selected >= 0) forced.add(this.selected);
    if (this.hover >= 0) forced.add(this.hover);
    if (this.matches) for (const i of this.matches) forced.add(i);
    for (let i = 0; i < this.infos.length; i++) if (this.infos[i].group || this.infos[i].hub) forced.add(i);
    // Every match of a long search named at once is a pile of text: the areas say how many, the names come while zooming in.
    if (this.areas && this.matches) for (const i of this.matches) if (i !== this.selected && i !== this.hover) forced.delete(i);
    const cand = (i: number, force: boolean) => ({ id: this.infos[i].id, sx: sim.x[i] * k + this.view.tx, sy: sim.y[i] * k + this.view.ty, r: this.infos[i].hub ? (this.foot.get(i) ?? 0) * k + 4 : Math.max(sim.r[i] * k, 3), w: this.textW(this.labelOf(i)) * (this.infos[i].hub ? 1.16 : 1), force });
    const items = [...forced].map((i) => cand(i, true));
    if (this.areas && this.names && this.matches && this.hover < 0) for (const i of this.matches) if (!forced.has(i)) items.push(cand(i, false));
    if (this.names && !(this.ball && !this.close()) && !this.only && !this.matches && this.hover < 0 && this.peeked < 0 && this.hoverEdge < 0) for (const i of this.order()) if (!forced.has(i)) items.push(cand(i, false));
    const seen = this.ball ? items.filter((c) => (this.ball!.now[sim.indexOf(c.id)]?.[2] ?? 0) > (c.force ? 0.1 : 0.45)) : items;
    this.placed = placeLabels(seen, { w: this.w, h: this.h }, { max: this.labelBudget(), pad: 6, height: 17, avoid: [...this.titles, ...this.infos.map((_, i) => { const c = cand(i, false), r = Math.max(sim.r[i] * k, 3) * 0.7; return { x0: c.sx - r, x1: c.sx + r, y0: c.sy - r, y1: c.sy + r }; })] });
    if (this.areas) {
      // The name of the open memory, or of the one under the pointer, wins from that of its area.
      const own = new Set([this.selected, this.hover].filter((i) => i >= 0 && !this.infos[i].hub).map((i) => this.infos[i].id)), strong = this.placed.filter((l) => own.has(l.id));
      this.placed = this.placed.filter((l) => own.has(l.id) || l.id.startsWith("h:") || (l.x0 >= 0 && l.x1 <= this.w)).filter((l) => own.has(l.id) || !strong.some((s) => l.x0 < s.x1 && l.x1 > s.x0 && l.y0 < s.y1 && l.y1 > s.y0));
    }
    this.labelCount++;
  }

  /** Nearer to the globe than when all of it is seen: then names have room. */
  private close(): boolean { return this.ball!.radius * this.view.k > Math.min(this.w, this.h) * 0.56; }
  /** Names of the best connected first; more of them the closer one looks. */
  private labelBudget(): number { if (this.ball && !this.close()) return 7; if (this.areas) return this.hubOf.size && this.view.k < 2.1 ? 0 : 40; return Math.round(Math.min(Math.max(((this.w * this.h) / 26_000) * Math.max(this.view.k, 0.6) ** 2, 8), 80)); }

  private orderCache: { key: string; list: number[] } = { key: "", list: [] };
  /** pinned first, then by degree, then by index: stable label priority */
  private order(): number[] {
    const key = this.key + "#" + this.edges.length;
    if (this.orderCache.key === key) return this.orderCache.list;
    const idx = this.infos.map((_, i) => i);
    idx.sort((a, b) => Number(this.infos[b].pinned) - Number(this.infos[a].pinned) || (this.nbrs[b]?.length ?? 0) - (this.nbrs[a]?.length ?? 0) || a - b);
    this.orderCache = { key, list: idx };
    return idx;
  }

  private syncAttrs(): void {
    const c = this.canvas, s = this.sim;
    c.dataset.nodes = String(this.infos.length - this.hubOf.size);
    c.dataset.running = s && !s.settled && !this.reduced ? "1" : "0";
    c.dataset.hover = this.hover >= 0 ? this.infos[this.hover].id : "";
    c.dataset.hoverEdge = this.hoverEdge >= 0 ? String(this.hoverEdge) : "";
    c.dataset.hulls = String(this.hulls.length);
    c.dataset.selected = this.selected >= 0 ? this.infos[this.selected].id : "";
    c.dataset.match = this.matches ? String(this.matches.size) : "";
    c.dataset.labels = String(this.labelCount);
    c.dataset.reduced = this.reduced ? "1" : "0";
  }

  /* ---------- read-only hooks for tests and tooling ---------- */

  private api() {
    const self = this;
    const screen = (i: number) => { const s = self.sim!, k = self.view.k; return { x: s.x[i] * k + self.view.tx, y: s.y[i] * k + self.view.ty, r: Math.max(s.r[i] * k, 3) }; };
    return {
      ids: () => self.infos.filter((n) => !n.hub).map((n) => n.id),
      hubs: () => self.infos.filter((n) => n.hub).map((n) => n.id),
      node: (id: string) => {
        const s = self.sim, i = s ? s.indexOf(id) : -1;
        if (!s || i < 0) return null;
        const n = self.infos[i];
        return { ...screen(i), world: { x: s.x[i], y: s.y[i] }, color: self.colorOf(n.color), colorKey: n.color, pinned: n.pinned, forgotten: n.forgotten, alpha: self.cur[i], target: self.tgt[i], selected: i === self.selected, label: self.labelOf(i), group: n.group, groupKey: n.groupKey, count: n.count, litCount: self.litCount.get(i) ?? null };
      },
      view: () => ({ ...self.view }),
      rect: () => self.canvas.getBoundingClientRect().toJSON(),
      size: () => ({ w: self.w, h: self.h, dpr: self.dpr, bitmap: [self.canvas.width, self.canvas.height] }),
      labels: () => self.placed.map((l) => ({ ...l, text: self.labelOf(self.sim!.indexOf(l.id)) })),
      edges: () => self.edges.map((e, i) => ({ a: self.infos[e.a].id, b: self.infos[e.b].id, count: e.count, sup: e.sup, strength: e.s, bright: self.eBright[i] === 1 })),
      hulls: () => self.hulls.map((h) => ({ key: h.key, label: h.label, members: h.idx.length })),
      chips: () => self.chips.map((c) => ({ ...c })),
      tooltip: () => (self.tip.style.display === "none" ? "" : self.tip.textContent ?? ""),
      fitSubset: () => !!self.fitSubset,
      /** the places on the unit sphere, and as they are turned now */
      globe: () => (self.ball ? { places: self.ball.places, now: self.ball.now } : null),
      running: () => !!self.facing || (!!self.ball && Math.abs(self.spin.right) + Math.abs(self.spin.down) > 0.0006) || !!self.sim && !self.sim.settled && !self.reduced,
      /** finish the simulation synchronously (deterministic tests) */
      settleNow: () => { for (let i = 0; self.ball && i < 400 && self.revolve(); i++); self.sim?.run(2000); if (self.autoFit) self.fit(false); self.request(); },
      stats: () => { const s = [...self.samples].sort((a, b) => a - b); return { frames: s.length, medianMs: s[Math.floor(s.length / 2)] ?? 0, p95Ms: s[Math.floor(s.length * 0.95)] ?? 0, maxMs: s[s.length - 1] ?? 0 }; },
      resetStats: () => { self.samples = []; },
      colors: () => self.colors,
      reducedMotion: () => self.reduced,
      seed: () => self.seedUsed,
      positionsKey: () => (self.sim ? Array.from(self.sim.x.slice(0, 6)).map((v) => v.toFixed(1)).join(",") : ""),
    };
  }
}

/* ===================================================================================================================== */

interface Props {
  memories: Memory[];
  graph: MemoryGraph | null;
  loading: boolean;
  /** "local" when the runtime endpoint failed and edges were computed in the browser */
  source: "runtime" | "local";
  /** ids that match the current search / type filter; null = nothing to highlight */
  matches: Set<string> | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** On its own page: to the edges, and as named areas from the start. */
  page?: boolean;
  /** Given when several projects are shown together. */
  projectNames?: ReadonlyMap<string, string>;
  /** A memory to go to; `turn` counts up so the same one can be asked for again. */
  reveal?: { id: string; turn: number } | null;
  /** All of them on one sphere instead of areas. */
  globe?: boolean;
  /** A click on nothing. */
  onClear: () => void;
}

const MIN_DEFAULT = 0.55;

/** Icon-only action with the shared tooltip (the aria-label stays on the button). */
function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onClick}>{children}</Button></TooltipTrigger>
      <TooltipContent side="top" sideOffset={10}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** One layer of the map, on or off. */
export function LayerSwitch({ label, name = label, checked, onChange, id, sign }: { label: string; /** how it is drawn on the map */ sign?: React.ReactNode; /** what a screen reader says, when the word alone is not enough */ name?: string; checked: boolean; onChange: (on: boolean) => void; id?: string }) {
  return <label className="mem-switch"><Switch size="sm" id={id} aria-label={name} checked={checked} onCheckedChange={onChange} />{sign}{label}</label>;
}

const GROUP_MODES: Array<[GroupMode, string]> = [["none", "None"], ["type", "Type"], ["topic", "Topic"], ["author", "Author"]];
const AREAS_UP_TO = 150; // more memories than this: the page starts with folded areas
const STEPS = [["0", "All"], ["1", "1 link"], ["2", "2 links"], ["3", "3 links"]] as const;
const GROUP_DEFAULT_ABOVE = 40; // more memories than this: grouped (by type) is the default view

export function MemoryGraphView({ memories, graph, loading, source, matches, selectedId, onSelect, page = false, projectNames, reveal, globe = false, onClear }: Props) {
  const rich = page || globe; // areas have colours of their own
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GraphEngine | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const clearRef = useRef(onClear);
  clearRef.current = onClear;
  const allOpenRef = useRef(false);
  const focusRef = useRef<string | null>(null);
  /** memory id -> id of the node that showed it in the previous picture (bubble or itself): where new nodes grow out of */
  const prevDisplay = useRef(new Map<string, string>());
  const [seed, setSeed] = useState(1);
  const [minSim, setMinSim] = useState(MIN_DEFAULT);
  const [showSim, setShowSim] = useState(true);
  const [showSup, setShowSup] = useState(true);
  const [layoutMs, setLayoutMs] = useState(0);
  const [groupBy, setGroupBy] = useState<GroupMode | null>(null); // null = automatic (by size)
  /** Groups that differ from `all`: open ones while the rest is folded, folded ones while the rest is open. */
  const [folding, setFolding] = useState<{ all: boolean | null; but: ReadonlySet<string> }>({ all: null, but: new Set() });
  const [steps, setSteps] = useState("0");
  const [names, setNames] = useState(true);
  /** What "Areas" goes back to when it is switched on again. */
  const lastMode = useRef<GroupMode | null>(null);

  const byId = useMemo(() => new Map(memories.map((m) => [m.id, m])), [memories]);
  const nodes = useMemo(() => (graph?.nodes ?? []).filter((n) => byId.has(n.id)), [graph, byId]);
  const mode = graph?.mode ?? "keyword";
  // The runtime already applied top-k; the slider only hides weaker edges. Keyword scores run lower, hence the 0.6 scale (same as the server).
  const threshold = mode === "keyword" ? minSim * 0.6 : minSim;
  const allEdges = useMemo(() => (graph?.edges ?? []).filter((e) => byId.has(e.source) && byId.has(e.target)), [graph, byId]);
  const layoutFloor = mode === "keyword" ? 0.12 : 0.3;
  const effMode: GroupMode = groupBy ?? (rich ? (projectNames ? "project" : "topic") : nodes.length > GROUP_DEFAULT_ABOVE ? "type" : "none");
  const allOpen = folding.all ?? (page && nodes.length <= AREAS_UP_TO);

  const degree = useMemo(() => { const d = new Map<string, number>(); for (const e of allEdges) { d.set(e.source, (d.get(e.source) ?? 0) + 1); d.set(e.target, (d.get(e.target) ?? 0) + 1); } return d; }, [allEdges]);
  const layoutEdges = useMemo<GEdge[]>(() => allEdges.filter((e) => e.kind === "supersedes" || e.weight >= layoutFloor), [allEdges, layoutFloor]);
  const edges = useMemo<GEdge[]>(() => allEdges.filter((e) => (e.kind === "supersedes" ? showSup : showSim && e.weight >= threshold)), [allEdges, showSim, showSup, threshold]);

  // Grouping (pure, src/lib/memory-groups.ts): groups, which of them are open, and the displayed nodes / folded edges.
  const gmems = useMemo(() => nodes.map((n) => { const m = byId.get(n.id)!; return { id: m.id, type: m.type, title: m.title, text: m.text, author: m.author, project: m.scope === "user" ? null : projectNames?.get(m.projectId ?? "") ?? null }; }), [nodes, byId, projectNames]);
  const groups = useMemo(() => {
    const found = groupMemories(gmems, layoutEdges, effMode, { minWeight: layoutFloor });
    // On the page every area has a colour of its own; what belongs to none of them stays grey.
    return rich && effMode !== "type" ? found.map((g, i) => ({ ...g, color: g.label === "Other" || g.key === "project:All projects" ? "area:other" : `area:${i}` })) : found;
  }, [gmems, layoutEdges, effMode, layoutFloor, rich]);
  /** What the globe is made of; the slider hides some of it and moves nothing. */
  const tree = useMemo(() => (globe ? strongest(nodes.map((n) => n.id), layoutEdges.filter((e) => e.weight >= (mode === "keyword" ? MIN_DEFAULT * 0.6 : MIN_DEFAULT))) : null), [globe, nodes, layoutEdges, mode]);
  const auto = useMemo(() => autoExpand(groups, matches), [groups, matches]);
  const open = useMemo<ReadonlySet<string>>(() => new Set(groups.filter((g) => folding.but.has(g.key) !== allOpen || auto.has(g.key)).map((g) => g.key)), [groups, folding, allOpen, auto]);
  const display = useMemo(() => (tree ? buildDisplay(gmems, [], open, tree) : buildDisplay(gmems, groups, open, layoutEdges)), [gmems, groups, open, layoutEdges, tree]);
  const drawn = useMemo(() => { if (!tree) return edges; const kept = new Set<GEdge>(tree); return edges.filter((e) => e.kind === "supersedes" || kept.has(e)); }, [edges, tree]);
  const shown = useMemo(() => buildDisplay(gmems, tree ? [] : groups, open, drawn), [gmems, groups, open, drawn, tree]);

  const infos = useMemo<NodeInfo[]>(() => {
    const gby = new Map(groups.map((g) => [g.key, g]));
    const hullOf = new Map<string, string>(), areaOf = new Map(globe ? groups.flatMap((g) => g.members.map((m) => [m, g.key] as const)) : []);
    const ties = new Map<string, number>();
    for (const e of tree ?? []) for (const id of [e.source, e.target]) ties.set(id, (ties.get(id) ?? 0) + 1);
    for (const h of display.hulls) for (const m of h.members) hullOf.set(m, h.key);
    const prev = prevDisplay.current;
    const seedOf = (id: string, members: string[]): string[] => { const out = new Set<string>(); for (const m of members) { const p = prev.get(m); if (p && p !== id) out.add(p); } return [...out]; };
    const hubs = page ? display.hulls.map((h): NodeInfo => ({ id: `h:${h.key}`, r: 11 + Math.min(6, Math.sqrt(h.members.length)), pinned: false, forgotten: false, color: h.color, title: h.label, sub: `${h.members.length} ${h.members.length === 1 ? "memory" : "memories"}. Click to go there, double click to fold, drag to move all.`, label: truncate(h.label, 28), count: h.members.length, group: false, groupKey: h.key, hub: true, hull: h.key, charge: 1, seedFrom: seedOf(`h:${h.key}`, [`g:${h.key}`]) })) : [];
    return [...display.nodes.map((dn): NodeInfo => {
      if (dn.kind === "group") {
        const g = gby.get(dn.groupKey!)!, r = groupRadius(dn.count);
        return { id: dn.id, r, pinned: false, forgotten: false, color: g.color, title: `${g.label} · ${dn.count} ${dn.count === 1 ? "memory" : "memories"}. Click to expand, double click to focus.`, label: g.label, count: dn.count, group: true, groupKey: g.key, hull: null, charge: Math.max(1, Math.pow(r / 8, 1.4)), seedFrom: seedOf(dn.id, gby.get(dn.groupKey!)!.members) };
      }
      const m = byId.get(dn.id)!;
      const links = Math.sqrt(degree.get(m.id) ?? 0), r = globe ? 2.5 + Math.min(6, Math.max(0, (ties.get(m.id) ?? 0) - 1) * 0.75) + (m.pinned ? 0.8 : 0) : page ? 3 + Math.min(2.2, links * 0.75) + (m.pinned ? 0.8 : 0) : 3.5 + Math.min(4.5, links * 1.5) + (m.pinned ? 2.5 : 0);
      const area = rich && effMode !== "none" ? gby.get(hullOf.get(dn.id) ?? areaOf.get(dn.id) ?? "")?.color : undefined;
      const sub = rich ? [m.pinned && "Pinned", m.invalidatedAt !== null && "Forgotten", TYPE_META[m.type]?.label, m.scope === "user" ? "All projects" : projectNames?.get(m.projectId ?? ""), relativeTime(m.updatedAt)].filter(Boolean).join(" · ") : undefined;
      return { id: m.id, r, pinned: m.pinned, forgotten: m.invalidatedAt !== null, color: area ?? "type:" + m.type, title: titleOf(m), sub, label: truncate(titleOf(m), 28), count: 1, group: false, groupKey: null, hull: hullOf.get(dn.id) ?? null, charge: 1, seedFrom: seedOf(dn.id, [dn.id]) };
    }), ...hubs];
  }, [display, groups, byId, degree, page, rich, globe, tree, effMode, projectNames]);
  const hulls = useMemo(() => display.hulls.map((h) => ({ key: h.key, label: h.label, color: h.color, members: h.members })), [display]);
  const simLinks = useMemo(() => display.edges.map((e) => ({ source: e.source, target: e.target, weight: e.aggregated && e.kind !== "supersedes" ? Math.min(0.95, e.weight * (0.6 + 0.4 * Math.min(1, e.count / 8))) : e.weight })), [display]);
  const drawEdges = useMemo<EdgeIn[]>(() => {
    const maxCount = Math.max(1, ...shown.edges.filter((e) => e.aggregated).map((e) => e.count));
    return shown.edges.map((e) => ({
      source: e.source, target: e.target, kind: e.kind, count: e.count,
      strength: e.aggregated ? 0.25 + 0.75 * Math.min(1, Math.log1p(e.count) / Math.log1p(maxCount)) : Math.min(Math.max((e.weight - threshold) / Math.max(1 - threshold, 0.05), 0), 1),
    }));
  }, [shown, threshold]);
  const simCount = shown.edges.filter((e) => e.kind !== "supersedes").reduce((n, e) => n + e.count, 0);
  const supCount = shown.edges.filter((e) => e.kind === "supersedes").reduce((n, e) => n + e.count, 0);
  const lit = useMemo(() => {
    const near = selectedId && steps !== "0" ? nearby(selectedId, drawn, Number(steps)) : null;
    const set = near ?? matches;
    return set ? litNodes(set, display.groupOf, open) : null;
  }, [matches, display, open, selectedId, steps, drawn]);
  const selDisplay = selectedId ? displayIdOf(selectedId, display.groupOf, open) : null;

  useEffect(() => {
    const canvas = canvasRef.current, wrap = wrapRef.current, tip = tipRef.current;
    if (!canvas || !wrap || !tip) return;
    const engine = new GraphEngine(canvas, wrap, tip, {
      onSelect: (id) => selectRef.current(id), onLayout: setLayoutMs, onClear: () => { clearRef.current(); if (engine.areas) engine.fit(true); },
      onToggleGroup: (key) => setFolding((prev) => { const n = new Set(prev.but); if (n.has(key)) n.delete(key); else n.add(key); return { ...prev, but: n }; }),
      onFocusGroup: (key) => { focusRef.current = key; setFolding((prev) => { const n = new Set(prev.but); if (allOpenRef.current) n.delete(key); else n.add(key); return { ...prev, but: n }; }); },
    });
    engineRef.current = engine;
    return () => { engine.destroy(); engineRef.current = null; };
  }, [page]);

  // Layout depends on the data, the grouping and the seed only (not on the slider or toggles), so dragging them never moves nodes.
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.areas = rich; e.globe = globe;
    e.setGraph(infos, simLinks, seed, hulls);
    const next = new Map<string, string>();
    for (const dn of display.nodes) { if (dn.kind === "group") { for (const m of groups.find((g) => g.key === dn.groupKey)!.members) next.set(m, dn.id); } else next.set(dn.id, dn.id); }
    prevDisplay.current = next;
    if (focusRef.current) { e.focusGroup(focusRef.current); focusRef.current = null; }
  }, [infos, simLinks, seed, hulls, display, groups, rich, globe]);
  useEffect(() => { engineRef.current?.setEdges(drawEdges); }, [drawEdges, infos, seed]);
  useEffect(() => { const e = engineRef.current; if (!e) return; e.tally = !selectedId || steps === "0"; e.setHighlight(lit, selDisplay); }, [lit, selDisplay, infos, seed, selectedId, steps]);

  useEffect(() => { engineRef.current?.setNames(names); }, [names]);
  useEffect(() => { allOpenRef.current = allOpen; }, [allOpen]);
  // After the effects above: a memory in a folded area is not on the map, its bubble is.
  useEffect(() => { if (reveal) engineRef.current?.reveal(displayIdOf(reveal.id, display.groupOf, open)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [reveal]);

  const empty = !loading && nodes.length === 0;
  const fit = useCallback(() => engineRef.current?.fit(true), []);

  const meta = `${page ? "" : `${nodes.length} ${nodes.length === 1 ? "memory" : "memories"} · `}${effMode !== "none" ? `${groups.length} groups · ` : ""}${mode === "semantic" ? "embedding" : "keyword"} similarity${source === "local" ? " (computed locally)" : ""}`;
  const group = (v: GroupMode) => { if (v === "none" && effMode !== "none") lastMode.current = effMode; setGroupBy(v); setFolding({ all: null, but: new Set() }); };
  const grouped = effMode !== "none";
  /** The hub is on the map before the click, so this never has to open anything first. */
  const light = (g: { key: string; members: string[] } | null) => { if (globe) engineRef.current?.peekAt(g && g.members); else engineRef.current?.peek(g && g.key); };
  const goTo = (key: string) => {
    if (globe) return engineRef.current?.focusOn(groups.find((g) => g.key === key)?.members ?? []);
    if (open.has(key)) engineRef.current?.focusGroup(key); else { focusRef.current = key; setFolding((prev) => { const n = new Set(prev.but); if (allOpen) n.delete(key); else n.add(key); return { ...prev, but: n }; }); } };
  const swatch = (color: string) => color === "area:other" ? "var(--mem-area-other)" : color.startsWith("type:") ? typeColor(color.slice(5) as MemoryType) : `var(--mem-area-${(Number(color.slice(5)) % 8) + 1})`;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="memory-graph">
      <div ref={wrapRef} className={`mem-stage relative min-h-0 flex-1 overflow-hidden ${page ? "" : "rounded-xl border"}`}>
        {loading && <div className="absolute inset-0 z-10 flex items-center justify-center" role="status" aria-label="Loading graph"><Spinner /></div>}
        {empty && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 text-center">
            <p className="text-sm font-medium">No memories to map yet</p>
            <p className="text-xs text-muted-foreground">What your agents learn shows up here, next to what it is related to.</p>
          </div>
        )}
        <canvas ref={canvasRef} data-testid="graph-canvas" role="img" tabIndex={0} aria-label={`Memory graph, ${nodes.length} memories. ${globe ? "Drag to turn, scroll or pinch to zoom, click to open. Keys: arrows to turn, plus, minus, zero to fit." : "Drag to pan, scroll or pinch to zoom, drag a node to move it, click to open. Keys: plus, minus, zero to fit."}`}
          className="memgraph absolute inset-0 block size-full cursor-grab touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset" />
        <div ref={tipRef} role="tooltip" className="mem-float pointer-events-none absolute z-10 hidden max-w-72 rounded-lg px-2.5 py-1.5 text-xs leading-snug" />

        {selectedId && (
          <div className="mem-float absolute top-3 left-3 z-[1] flex items-center gap-2 rounded-xl py-1 pr-1 pl-2.5">
            <span className="mem-eyebrow">Around it</span>
            <ToggleGroup type="single" size="sm" spacing={0} value={steps} aria-label="Show what is around the open memory" onValueChange={(v) => { if (v) setSteps(v); }}>
              {STEPS.map(([v, label]) => <ToggleGroupItem key={v} value={v} className="px-2 text-xs">{label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
        )}

        {!empty && (
          <TooltipProvider delayDuration={200}>
            <div className="mem-dock" role="toolbar" aria-label="Map controls">
              {!globe && <LayerSwitch label="Areas" checked={grouped} onChange={(on) => group(on ? lastMode.current ?? (projectNames ? "project" : rich ? "topic" : "type") : "none")} />}
              <LayerSwitch label="Similar" name="Similarity links" checked={showSim} onChange={setShowSim} sign={<svg width="14" height="8" aria-hidden><path d="M1 4 H13" stroke="var(--mem-link)" strokeWidth="1.5" strokeLinecap="round" /></svg>} />
              <LayerSwitch label="Superseded" name="Superseded links" checked={showSup} onChange={setShowSup} sign={<svg width="16" height="8" aria-hidden><path d="M1 4 H11" stroke="var(--mem-link-supersedes)" strokeWidth="1.5" strokeDasharray="3 2.5" /><path d="M11 1 L15.5 4 L11 7 z" fill="var(--mem-link-supersedes)" /></svg>} />
              <span aria-hidden className="mem-dock-line" />
              <ToolButton label="Zoom out" onClick={() => engineRef.current?.zoomBy(1 / 1.3)}><IconMinus size={15} /></ToolButton>
              <ToolButton label="Fit to view" onClick={fit}><IconScan size={15} /></ToolButton>
              <ToolButton label="Zoom in" onClick={() => engineRef.current?.zoomBy(1.3)}><IconPlus size={15} /></ToolButton>
              <span aria-hidden className="mem-dock-line" />
          <Popover>
            <PopoverTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="Options" title="Options" data-testid="link-options"><IconAdjustments size={15} aria-hidden /></Button></PopoverTrigger>
            <PopoverContent side="top" align="end" sideOffset={12} className="w-72 space-y-4 p-3 text-xs">
              <section aria-label="Areas" className="space-y-2">
                <h3 className="mem-eyebrow">{globe ? "Colours by" : "Areas by"}</h3>
                <ToggleGroup type="single" size="sm" spacing={1} value={effMode} aria-label="Group by" data-testid="group-mode" className="flex-wrap" onValueChange={(v) => { if (v) group(v as GroupMode); }}>
                  {[...(projectNames ? [["project", "Project"] as [GroupMode, string]] : []), ...GROUP_MODES].map(([v, label]) => <ToggleGroupItem key={v} value={v} data-testid={`group-${v}`} className="mem-tab px-2 text-xs">{label}</ToggleGroupItem>)}
                </ToggleGroup>
                <div className="-mx-2 flex">
                  {grouped && !globe && <>
                    <Button type="button" size="xs" variant="ghost" data-testid="expand-all" onClick={() => setFolding({ all: true, but: new Set() })}><IconArrowsMaximize aria-hidden />Open all</Button>
                    <Button type="button" size="xs" variant="ghost" data-testid="collapse-all" onClick={() => setFolding({ all: false, but: new Set() })}><IconArrowsMinimize aria-hidden />Fold all</Button>
                  </>}
                  <Button type="button" size="xs" variant="ghost" data-testid="arrange" onClick={() => setSeed((s) => s + 1)}><IconRefresh aria-hidden />Arrange again</Button>
                </div>
              </section>
              <section aria-label="Links" className="space-y-2">
                <h3 className="mem-eyebrow">Links</h3>
                <label className="flex items-center gap-2">
                  <span>At least</span>
                  <Slider aria-label="Min similarity" className="flex-1" min={0.2} max={0.95} step={0.05} value={[minSim]} onValueChange={(v) => setMinSim(v[0])} />
                  <span className="w-8 text-right tabular-nums" data-testid="min-sim-value">{minSim.toFixed(2)}</span>
                </label>
                <p className="flex justify-between text-muted-foreground"><span>Similar</span><span className="tabular-nums" data-testid="sim-count">{simCount}</span></p>
                <p className="flex justify-between text-muted-foreground"><span>Superseded</span><span className="tabular-nums" data-testid="sup-count">{supCount}</span></p>
              </section>
              <LayerSwitch label="Names of memories" checked={names} onChange={setNames} />
              <p className="border-t pt-2 text-muted-foreground" data-testid="graph-meta" data-layout-ms={layoutMs}>{meta}</p>
            </PopoverContent>
          </Popover>
            </div>
          </TooltipProvider>
        )}

        {!empty && (
          <div className="mem-legend" data-legend data-testid="graph-legend" onPointerLeave={() => light(null)}>
            {rich && grouped && (
              <ul aria-label="Areas" className="mem-legend-areas">
                {groups.map((g) => (
                  <li key={g.key}>
                    <button type="button" onClick={() => goTo(g.key)} onPointerEnter={() => light(g)} onFocus={() => light(g)} onBlur={() => light(null)}>
                      <span aria-hidden className="mem-dot" style={{ background: swatch(g.color) }} /><span className="truncate">{g.label}</span><span className="mem-legend-count">{g.members.length}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!(rich && grouped) && (
              <ul aria-label="Types" className="mem-legend-lines">
                {(Object.keys(TYPE_META) as MemoryType[]).map((k) => <li key={k}><span aria-hidden className="mem-dot" style={{ background: typeColor(k) }} />{TYPE_META[k].label}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
