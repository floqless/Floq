/** The runtime itself said that it has no such list. A bare 404 can come from a proxy or a wrong address, and says nothing about requests. */
export function unsupportedList(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  return status === 404 && code === "not_found";
}

/** Asks one question at a time. An answer that takes longer than the interval still counts; one asked for before something changed does not. */
export function createLatestPoll<T>(ask: () => Promise<T>, onAnswer: (answer: T, changed: ReadonlySet<string>) => void, onFail: (error: unknown) => void) {
  let asking = false, outdated = false, live = true;
  let changed = new Set<string>();
  async function run(): Promise<void> {
    asking = true;
    do {
      outdated = false;
      changed = new Set<string>();
      const result = await ask().then((answer) => ({ answer }), (error: unknown) => ({ error }));
      if (!live) return;
      if (outdated) continue;
      try { if ("answer" in result) onAnswer(result.answer, changed); else onFail(result.error); }
      catch (error) { onFail(error); } // an answer nobody can read is no answer
    } while (outdated);
    asking = false;
  }
  return {
    /** Asks, unless an answer is on its way. */
    poll() { if (live && !asking) void run(); },
    /** Something changed and the caller knows it already. With an id, the answer still applies to every other id (no tight re-ask loop). */
    outdate(id?: string) {
      if (!asking) return;
      if (id !== undefined) changed.add(id);
      else outdated = true;
    },
    /** Something changed, and only the runtime can say what is true now. */
    refresh() { if (asking) outdated = true; else if (live) void run(); },
    stop() { live = false; },
  };
}
