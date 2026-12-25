/**
 * How many agents fit is decided by free memory, not by a count (docs/design/bundled-desktop-runtime.md §9). This module
 * reads memory, estimates an agent's size, reserves it for starts in flight and keeps the queue of starts that wait. It
 * starts and sleeps nothing itself: the manager passes in how (see Hooks).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** sleep_reason of an agent that starts when memory frees up. */
export const WAITING_FOR_MEMORY = "waiting-for-memory";
export const GiB = 1024 ** 3;
export const RESERVE_BYTES = GiB / 4;
export const ESTIMATE_BYTES = { start: GiB / 2, floor: 0.3 * GiB, ceiling: 1.5 * GiB };
/** /proc/pressure/memory avg10, in percent of time stalled: above either, new starts wait. */
export const PRESSURE_LIMIT = { some: 20, full: 5 };
/** A start keeps its reservation this long: its processes have not taken their memory yet. */
export const SETTLE_MS = 60_000;
export const SAMPLE_MS = 30_000;
export const QUEUE_MAX = 64;
export const DRAIN_MS = 5_000;
/** An agent-made start that waited this long ranks with the person's own, so a stream of those cannot starve it. */
export const AGE_MS = 2 * 60_000;

export interface MemoryReading {
  /** Bytes an agent could still take; null when it cannot be told. */
  available: number | null;
  pressured: boolean;
}

interface Roots { proc: string; cgroup: string }
const SYSTEM: Roots = { proc: "/proc", cgroup: "/sys/fs/cgroup" };

function text(path: string): string | null {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

function field(source: string | null, pattern: RegExp): number | null {
  const found = source === null ? null : pattern.exec(source);
  return found ? Number(found[1]) : null;
}

/** What the cgroup v2 limits above this process still allow (memory.max and memory.high), or null when none is set. */
function cgroupAvailable(roots: Roots): number | null {
  const own = /^0::(\/.*)$/m.exec(text(join(roots.proc, "self", "cgroup")) ?? "")?.[1];
  if (own === undefined) return null;
  let lowest: number | null = null;
  const top = join(roots.cgroup, "/");
  for (let dir = join(roots.cgroup, own, "/"); dir.startsWith(top); dir = join(dirname(dir), "/")) {
    const limits = ["memory.max", "memory.high"].map((name) => field(text(join(dir, name)), /^(\d+)/)).filter((n): n is number => n !== null);
    const current = field(text(join(dir, "memory.current")), /^(\d+)/);
    if (limits.length && current !== null) {
      // Page cache is in memory.current and is given back under pressure.
      const reclaimable = field(text(join(dir, "memory.stat")), /^inactive_file (\d+)/m) ?? 0;
      const free = Math.max(0, Math.min(...limits) - Math.max(0, current - reclaimable));
      lowest = lowest === null ? free : Math.min(lowest, free);
    }
    if (dir === top) break;
  }
  return lowest;
}

export function readMemory(roots: Roots = SYSTEM): MemoryReading {
  const kib = field(text(join(roots.proc, "meminfo")), /^MemAvailable:\s+(\d+) kB/m);
  const psi = text(join(roots.proc, "pressure", "memory"));
  const pressured = (field(psi, /^some avg10=([\d.]+)/m) ?? 0) > PRESSURE_LIMIT.some || (field(psi, /^full avg10=([\d.]+)/m) ?? 0) > PRESSURE_LIMIT.full;
  if (kib === null) return { available: null, pressured };
  const cgroup = cgroupAvailable(roots);
  return { available: cgroup === null ? kib * 1024 : Math.min(kib * 1024, cgroup), pressured };
}

/**
 * Bytes held by each root process and its descendants: one pass over /proc for all of them. Proportional set size where
 * readable, so memory shared between agents is not counted twice; resident size otherwise.
 */
export function measureTrees(rootPids: number[], proc = SYSTEM.proc): number[] {
  if (!rootPids.length) return [];
  let names: string[];
  try { names = readdirSync(proc); } catch { return []; }
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const stat = text(join(proc, name, "stat"));
    if (stat === null) continue;
    // The command name may hold spaces and parentheses: fields are counted after the last one.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const pid = Number(name), parent = Number(fields[1]);
    rss.set(pid, Number(fields[21]) * 4096);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const sizes: number[] = [];
  for (const root of rootPids) {
    let total = 0;
    const seen = new Set<number>();
    for (const queue = [root]; queue.length;) {
      const pid = queue.pop()!;
      if (seen.has(pid) || !rss.has(pid)) continue;
      seen.add(pid);
      const pss = field(text(join(proc, String(pid), "smaps_rollup")), /^Pss:\s+(\d+) kB/m);
      total += pss === null ? rss.get(pid)! : pss * 1024;
      queue.push(...(children.get(pid) ?? []));
    }
    if (total > 0) sizes.push(total);
  }
  return sizes;
}

export interface Hooks {
  /** Put the longest-idle agents to sleep, one at a time, until enough() is true or none may sleep. */
  makeRoom(userId: string, enough: () => boolean, byUser: boolean): Promise<unknown>;
  /** A start that failed only for now (an awake-agent limit): it keeps its place. */
  retryable?: (error: unknown) => boolean;
  /** Root process ids of the running agents (not shells, not ones still settling). */
  agentPids(): number[];
  read?: () => MemoryReading;
  measure?: (pids: number[]) => number[];
  now?: () => number;
  onStartFailed?: (start: QueuedStart, error: unknown) => void;
}

export interface QueuedStart {
  /** The session id. */
  id: string;
  userId: string;
  /** Asked by the person, not by an agent: goes ahead of agent-made starts. */
  byUser: boolean;
  run(): Promise<unknown>;
  /** When it began to wait; set by the queue unless restored. */
  /** Restore claim / queue entry metadata passed back on failures and retries. */
  claim?: string;
  /** Optional DB persistence step executed inside inTurn before drain can select the entry. */
  persistClaim?: () => Promise<string | undefined>;
  /** Monotonic token for the specific queue entry. */
  queuedAt?: number;
  retryAt?: number;
}

/** Held by an admitted start until the launch is known to have worked or not. */
export interface Ticket {
  started(): void;
  failed(): void;
}

export type Admission = { admitted: Ticket } | { queued: { reason: string; position: number } } | { starting: true };

const NO_TICKET: Ticket = { started() {}, failed() {} };

export class QueueFullError extends Error {
  constructor() { super("Too many agents are already waiting for memory"); }
}

export class MemoryAdmission {
  private readonly reservations = new Map<string, { bytes: number; until: number; generation: number }>();
  /** Starts that have their memory but no process yet: still cancellable. */
  private readonly flights = new Map<string, { userId: string; generation: number }>();
  private generation = 0;
  closed = false;
  private queue: QueuedStart[] = [];
  private readonly lastServed = new Map<string, number>();
  private served = 0;
  private sample: { at: number; bytes: number } | null = null;
  private turn: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private draining: Promise<void> | undefined;

  /** enabled = false (the default on servers): everything is admitted at once and nothing is read. */
  constructor(readonly enabled: boolean, private readonly hooks: Hooks) {}

  private now(): number {
    return this.hooks.now?.() ?? Date.now();
  }

  private memory(): MemoryReading {
    try { return (this.hooks.read ?? readMemory)(); } catch { return { available: null, pressured: false }; }
  }

  /** What one more agent is expected to take: the median of the running ones, within bounds, so one build does not stop every start. */
  estimate(): number {
    if (this.sample && this.now() - this.sample.at < SAMPLE_MS) return this.sample.bytes;
    let sizes: number[] = [];
    try { sizes = (this.hooks.measure ?? measureTrees)(this.hooks.agentPids()).sort((a, b) => a - b); } catch { /* keep the starting figure */ }
    const median = sizes.length ? (sizes[(sizes.length - 1) >> 1]! + sizes[sizes.length >> 1]!) / 2 : null;
    const bytes = median === null ? this.sample?.bytes ?? ESTIMATE_BYTES.start : Math.min(ESTIMATE_BYTES.ceiling, Math.max(ESTIMATE_BYTES.floor, median));
    this.sample = { at: this.now(), bytes };
    return bytes;
  }

  private reserved(): number {
    let total = 0;
    for (const [id, held] of this.reservations) {
      if (held.until <= this.now()) this.reservations.delete(id);
      else total += held.bytes;
    }
    return total;
  }

  /** True while a session is starting or has only just started: it looks idle and must not be put to sleep. */
  settling(id: string): boolean {
    this.reserved();
    return this.reservations.has(id);
  }

  private fits(estimate: number, available: number | null): boolean {
    return available === null || available - this.reserved() >= estimate + RESERVE_BYTES;
  }

  private ticket(id: string, userId: string, bytes: number): Ticket {
    const generation = ++this.generation;
    this.reservations.set(id, { bytes, until: Number.POSITIVE_INFINITY, generation });
    this.flights.set(id, { userId, generation });
    let done = false;
    // Once, and only for its own reservation: an old ticket must not touch a newer start of the same session.
    const finish = (settle: boolean) => {
      if (done) return;
      done = true;
      if (this.flights.get(id)?.generation === generation) this.flights.delete(id);
      if (this.reservations.get(id)?.generation !== generation) return;
      if (settle) this.reservations.set(id, { bytes, until: this.now() + SETTLE_MS, generation });
      else {
        this.reservations.delete(id);
        this.release(id);
      }
    };
    return { started: () => finish(true), failed: () => finish(false) };
  }

  /** Reads and reserves with no await between, so starts that arrive together cannot all take the same memory. */
  private reserve(id: string, userId: string): Ticket | null {
    if (this.closed) return null;
    // Only reached when off for a queue restored from a run that had admission on: still track in flights so cancel/sleepUser finds it.
    if (!this.enabled) return this.ticket(id, userId, 0);
    const estimate = this.estimate();
    const memory = this.memory();
    // Memory that cannot be read admits, whatever the pressure says: queueing forever would be worse.
    if (memory.available !== null && (memory.pressured || !this.fits(estimate, memory.available))) return null;
    return this.ticket(id, userId, estimate);
  }

  /** For a process that replaces a running one: never queued or refused, but counted against starts that arrive meanwhile. */
  hold(id: string, userId: string): Ticket {
    if (!this.enabled || this.closed || this.flights.has(id)) return NO_TICKET;
    return this.ticket(id, userId, this.estimate());
  }

  /** The user's sessions that wait or are admitted: what locking the home has to revoke. */
  pending(userId: string): string[] {
    return [...this.queue.filter((start) => start.userId === userId).map((start) => start.id), ...[...this.flights].filter(([, flight]) => flight.userId === userId).map(([id]) => id)];
  }

  private async reserveMakingRoom(userId: string, id: string, byUser: boolean): Promise<Ticket | null> {
    const ticket = this.reserve(id, userId);
    if (ticket) return ticket;
    const estimate = this.estimate();
    // Pressure alone sleeps nobody: its average lags, and the memory may already be there.
    if (this.closed || this.fits(estimate, this.memory().available)) return null;
    await this.hooks.makeRoom(userId, () => this.fits(estimate, this.memory().available), byUser);
    return this.reserve(id, userId);
  }

  /** One admission at a time, so two starts never put agents to sleep for the same memory. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work, work);
    this.turn = run.catch(() => undefined);
    return run;
  }

  /** Admit now, or queue and say why. A queued start runs later; the caller must not wait for it. */
  admit(start: QueuedStart): Promise<Admission> {
    if (!this.enabled) return Promise.resolve({ admitted: NO_TICKET });
    return this.inTurn(async () => {
      if (this.closed) throw new Error("Runtime is shutting down");
      if (this.flights.has(start.id)) return { starting: true as const };
      const waiting = this.position(start.id);
      // Nobody overtakes: only the person's own start passes the agent-made ones.
      if (waiting === null && !this.queue.some((queued) => this.urgent(queued) || !start.byUser)) {
        const ticket = await this.reserveMakingRoom(start.userId, start.id, start.byUser);
        if (ticket) return { admitted: ticket };
        if (this.closed) throw new Error("Runtime is shutting down");
      }
      if (waiting === null && this.queue.length >= QUEUE_MAX) throw new QueueFullError();
      const earlier = this.queue.find((queued) => queued.id === start.id);
      // Asked again: keep the place; the person's request raises an agent-made one.
      if (earlier) earlier.byUser ||= start.byUser;
      else {
        this.push(start);
        if (start.persistClaim) {
          try {
            start.claim = await start.persistClaim();
          } catch (error) {
            this.queue = this.queue.filter((queued) => queued !== start);
            throw error;
          }
        }
      }
      this.arm();
      return { queued: { reason: this.reason(), position: this.position(start.id)! } };
    });
  }

  /** A start that was waiting before a restart takes its place again. It runs once: the same id is never queued twice. */
  restore(start: QueuedStart): void {
    if (this.closed || this.flights.has(start.id) || this.position(start.id) !== null) return;
    this.push(start);
    this.arm();
    queueMicrotask(() => void this.drain());
  }

  private push(start: QueuedStart): void {
    start.queuedAt ??= this.now();
    this.queue.push(start);
  }

  private urgent(start: QueuedStart): boolean {
    return start.byUser || this.now() - (start.queuedAt ?? this.now()) >= AGE_MS;
  }

  private reason(): string {
    return this.memory().pressured
      ? "Waiting for memory: this computer is under memory pressure."
      : "Waiting for free memory: the agent starts when another one finishes or goes idle.";
  }

  /** The person's starts and long-waiting ones first; within a class the user served longest ago, then arrival order. */
  private ordered(): QueuedStart[] {
    return this.queue
      .map((start, arrival) => ({ start, arrival }))
      .sort((a, b) => Number(this.urgent(b.start)) - Number(this.urgent(a.start)) || (this.lastServed.get(a.start.userId) ?? 0) - (this.lastServed.get(b.start.userId) ?? 0) || a.arrival - b.arrival)
      .map((entry) => entry.start);
  }

  /** 1-based place in the queue, or null when not queued. */
  position(id: string): number | null {
    const index = this.ordered().findIndex((start) => start.id === id);
    return index < 0 ? null : index + 1;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  /** The user's places in the queue, for the UI. */
  waiting(userId: string): Array<{ id: string; position: number }> {
    return this.ordered().flatMap((start, index) => (start.userId === userId ? [{ id: start.id, position: index + 1 }] : []));
  }

  /** The user's home was locked or the account signed out: nothing of theirs can start. */
  cancelUser(userId: string): void {
    this.queue = this.queue.filter((start) => start.userId !== userId);
    this.disarm();
  }

  /** Assign the exact database claim string once the queued row is persisted. */
  setClaim(id: string, claim: string): void {
    const queued = this.queue.find((start) => start.id === id);
    if (queued) queued.claim = claim;
  }

  /** Out of the queue. A start already admitted is stopped by its session's gate (transitions.ts), not here. */
  cancel(id: string): boolean {
    const before = this.queue.length;
    this.queue = this.queue.filter((start) => start.id !== id);
    this.disarm();
    return this.queue.length < before;
  }

  /**
   * A session's process ended or was put to sleep: its reservation goes and the queue is looked at again. The reservation
   * of a start or replacement still on its way is kept.
   */
  release(id: string): void {
    const held = this.reservations.get(id);
    if (held && this.flights.get(id)?.generation !== held.generation) this.reservations.delete(id);
    if (this.queue.length) queueMicrotask(() => void this.drain());
  }

  /** Start queued agents for as long as they fit. A call during a drain waits for that one. */
  drain(): Promise<void> {
    return this.draining ??= this.drainQueue().finally(() => {
      this.draining = undefined;
      this.disarm();
    });
  }

  private async drainQueue(): Promise<void> {
    while (!this.closed) {
      const next = await this.inTurn(async () => {
        const start = this.ordered().find((queued) => (queued.retryAt ?? 0) <= this.now());
        if (!start) return null;
        const ticket = await this.reserveMakingRoom(start.userId, start.id, start.byUser);
        if (!ticket) return null;
        // Cancelled while room was being made.
        if (!this.queue.includes(start)) { ticket.failed(); return { skipped: true as const }; }
        this.queue = this.queue.filter((queued) => queued !== start);
        this.lastServed.set(start.userId, ++this.served);
        return { start, ticket };
      });
      if (!next) return;
      if ("skipped" in next) continue;
      try {
        await next.start.run();
        next.ticket.started();
      } catch (error) {
        next.ticket.failed();
        if (this.closed || (error as { code?: string } | null)?.code === "start_cancelled") continue;
        if (this.hooks.retryable?.(error)) {
          next.start.retryAt = this.now() + 4 * DRAIN_MS;
          this.push(next.start);
          this.arm();
        } else this.hooks.onStartFailed?.(next.start, error);
      }
    }
  }

  /** How many more agents fit now. "unknown" when memory cannot be read: never a guessed 0. */
  capacity(): number | "unknown" {
    const memory = this.memory();
    if (memory.available === null) return "unknown";
    if (memory.pressured) return 0;
    return Math.max(0, Math.floor((memory.available - this.reserved() - RESERVE_BYTES) / this.estimate()));
  }

  /** A timer only while something waits. */
  private arm(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.drain(), DRAIN_MS);
    this.timer.unref();
  }

  private disarm(): void {
    if (this.queue.length || !this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    this.disarm();
  }
}
