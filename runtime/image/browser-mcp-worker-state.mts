export type SessionLifecycle = "connecting" | "connected" | "disconnected" | "closing";

export class PendingWorkerCalls {
  private readonly active = new Map<string, Set<string>>();
  private readonly cancelled = new Map<string, Set<string>>();

  begin(sessionId: string, requestId: string): void {
    let ids = this.active.get(sessionId);
    if (!ids) this.active.set(sessionId, ids = new Set());
    ids.add(requestId);
  }

  cancel(sessionId: string, requestId: string): boolean {
    if (!this.active.get(sessionId)?.has(requestId)) return false;
    let ids = this.cancelled.get(sessionId);
    if (!ids) this.cancelled.set(sessionId, ids = new Set());
    ids.add(requestId);
    return true;
  }

  takeCancellation(sessionId: string, requestId: string): boolean {
    const ids = this.cancelled.get(sessionId);
    if (!ids?.delete(requestId)) return false;
    if (ids.size === 0) this.cancelled.delete(sessionId);
    return true;
  }

  finish(sessionId: string, requestId: string): void {
    for (const registry of [this.active, this.cancelled]) {
      const ids = registry.get(sessionId);
      ids?.delete(requestId);
      if (ids?.size === 0) registry.delete(sessionId);
    }
  }
}

export interface BrowserContextState<B extends { isConnected(): boolean; close(): Promise<void> }, C> {
  lifecycle: SessionLifecycle;
  browser?: B;
  context?: C;
  contextConnect?: Promise<C>;
}

export function ensureBrowserContext<B extends { isConnected(): boolean; close(): Promise<void> }, C>(
  state: BrowserContextState<B, C>,
  connect: () => Promise<{ browser: B; context: C }>,
): Promise<C> {
  if (state.lifecycle === "closing") return Promise.reject(new Error("Browser session is closing"));
  if (state.browser?.isConnected() && state.context) return Promise.resolve(state.context);
  if (!state.contextConnect) {
    state.lifecycle = "connecting";
    state.contextConnect = (async () => {
      try {
        const result = await connect();
        if (state.lifecycle === "closing") {
          await result.browser.close();
          throw new Error("Browser session is closing");
        }
        state.browser = result.browser;
        state.context = result.context;
        state.lifecycle = "connected";
        return result.context;
      } catch (error) {
        if (state.lifecycle !== "closing") state.lifecycle = "disconnected";
        state.browser = undefined;
        state.context = undefined;
        throw error;
      } finally {
        state.contextConnect = undefined;
      }
    })();
  }
  return state.contextConnect;
}

interface CallEntry {
  state: "queued" | "running";
  reject(error: Error): void;
}

/** Serializes tool dispatch while allowing cancellation before a queued call starts. */
export class SerialToolQueue {
  private tail: Promise<void> = Promise.resolve();
  private readonly calls = new Map<string, CallEntry>();
  private closedError?: Error;

  enqueue(id: string, run: () => Promise<void>): Promise<void> {
    if (this.closedError) return Promise.reject(this.closedError);
    if (this.calls.has(id)) return Promise.reject(new Error("Duplicate browser request id"));
    const result = new Promise<void>((resolve, reject) => {
      const entry: CallEntry = { state: "queued", reject };
      this.calls.set(id, entry);
      const execute = async () => {
        if (this.calls.get(id) !== entry || this.closedError) return;
        entry.state = "running";
        try {
          await run();
          if (this.calls.get(id) === entry) resolve();
        } catch (error) {
          reject(error);
        } finally {
          if (this.calls.get(id) === entry) this.calls.delete(id);
        }
      };
      this.tail = this.tail.then(execute, execute);
    });
    void result.catch(() => undefined);
    return result;
  }

  /** Returns true when the id was queued/running and therefore recognized. */
  cancel(id: string, error = new Error("Browser call was cancelled")): boolean {
    const entry = this.calls.get(id);
    if (!entry) return false;
    if (entry.state === "queued") {
      this.calls.delete(id);
      entry.reject(error);
    }
    return true;
  }

  close(error = new Error("Browser session closed")): void {
    if (this.closedError) return;
    this.closedError = error;
    for (const [id, entry] of this.calls) {
      if (entry.state !== "queued") continue;
      this.calls.delete(id);
      entry.reject(error);
    }
  }
}

/** Worker shutdown only disconnects its CDP clients; the persistent browser owns the pages. */
export async function closeWorkerSessions(
  ids: Iterable<string>,
  closeSession: (id: string, closePages: boolean) => Promise<void>,
): Promise<void> {
  await Promise.all([...ids].map((id) => closeSession(id, false)));
}
