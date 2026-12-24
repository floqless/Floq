/**
 * One owner per session. Everything that starts, stops, cancels, removes or replaces a session's process runs as a
 * transition here, one at a time per session, and reads the row again once it is its turn.
 *
 * Why it cannot deadlock: a transition may nest only on its own session (that runs inline). Asking for another session
 * from inside one throws, and so does waiting for memory (manager.admitStart checks holding()). A running transition
 * therefore never waits for a transition or for memory, so each one finishes on its own and no cycle can form.
 */
import { AsyncLocalStorage } from "node:async_hooks";

interface Held { id: string; since: number; active: boolean }

export class SessionGate {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly epochs = new Map<string, number>();
  private readonly held = new AsyncLocalStorage<Held>();

  /** Read before asking for a start, and passed to run(): a revoke in between then reaches it. */
  epoch(id: string): number {
    return this.epochs.get(id) ?? 0;
  }

  /** The person cancelled, removed or parked the session: takes effect at once, before any queue. */
  revoke(id: string): void {
    this.epochs.set(id, this.epoch(id) + 1);
  }

  /** Inside a transition of id: whether it was revoked after it was asked for. */
  revoked(id: string): boolean {
    const held = this.current();
    return held?.id === id && held.since !== this.epoch(id);
  }

  holding(): string | undefined {
    return this.current()?.id;
  }

  /** Work that is not part of the running transition: started from inside one, it must not count as holding it. */
  outside<T>(work: () => T): T {
    return this.held.exit(work);
  }

  busy(id: string): boolean {
    return this.tails.has(id);
  }

  private current(): Held | undefined {
    const held = this.held.getStore();
    return held?.active ? held : undefined;
  }

  run<T>(id: string, work: () => Promise<T>, since = this.epoch(id)): Promise<T> {
    const inside = this.holding();
    if (inside === id) return work();
    if (inside !== undefined) return Promise.reject(new Error("A session transition cannot wait for another session's"));
    const start = () => {
      const held = { id, since, active: true };
      return this.held.run(held, work).finally(() => { held.active = false; });
    };
    const result = (this.tails.get(id) ?? Promise.resolve()).then(start);
    const tail: Promise<void> = result.then(() => undefined, () => undefined).then(() => { if (this.tails.get(id) === tail) this.tails.delete(id); });
    this.tails.set(id, tail);
    return result;
  }
}
