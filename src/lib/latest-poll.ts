/** Asks one question at a time. An answer that takes longer than the interval still counts; one asked for before `refresh` does not. */
export function createLatestPoll<T>(ask: () => Promise<T>, onAnswer: (answer: T) => void, onFail: () => void) {
  let asking = false, outdated = false, live = true;
  async function run(): Promise<void> {
    asking = true;
    do {
      outdated = false;
      const result = await ask().then((answer) => ({ answer }), () => null);
      if (!live) return;
      if (outdated) continue;
      if (result) onAnswer(result.answer); else onFail();
    } while (outdated);
    asking = false;
  }
  return {
    /** Asks, unless an answer is on its way. */
    poll() { if (live && !asking) void run(); },
    /** Something changed: what is on its way says what was, so ask again after it. */
    refresh() { if (asking) outdated = true; else if (live) void run(); },
    stop() { live = false; },
  };
}
