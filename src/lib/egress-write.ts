/** Saving whose connection the agent browser uses, so that a stop wins across windows and timeouts. Pure and React free. */

type Mode = "server" | "desktop" | "desktop-fallback";
export interface RouteSettings { agentBrowserEgress?: Mode; /** Raised by every stop. Absent on older runtimes. */ agentBrowserEgressRevision?: number }

/** The request may or may not have arrived. */
const uncertain = (error: unknown) => { const status = (error as { status?: number } | null)?.status; return !status || status === 408 || status >= 500; };

/**
 * Turning the connection on names the revision the user saw when they chose it; the runtime refuses it when a stop was saved since, however
 * late it arrives. A stop needs none. `read` asks the runtime again after a failure, because a request without an answer may still have landed.
 */
export function createRouteWriter<S extends RouteSettings, P extends RouteSettings>(send: (patch: P) => Promise<S>, read: () => Promise<S>) {
  let seen: number | undefined;
  /** A stop from this window that has no answer yet: a choice made after it follows the revision it will bring. */
  let stopping: Promise<number | undefined> | null = null;
  const note = (settings: S): S => { seen = settings.agentBrowserEgressRevision; return settings; };
  return {
    note,
    /** Call at the click. `queue` runs the save when it is its turn. */
    write(patch: P, queue: (task: () => Promise<S>) => Promise<S>): Promise<S> {
      const before = seen, after = stopping, stop = patch.agentBrowserEgress === "server";
      const saved = queue(async () => {
        const revision = (await after) ?? before;
        try { return note(await send(stop || revision === undefined ? patch : { ...patch, agentBrowserEgressRevision: revision })); }
        catch (error) {
          const now = await read().then(note, () => null);
          if (!now || !uncertain(error) || now.agentBrowserEgress !== patch.agentBrowserEgress) throw error;
          const got = now.agentBrowserEgressRevision;
          // A runtime without revisions can only say what is set now.
          if (got !== undefined && (revision === undefined || (stop ? got <= revision : got !== revision))) throw error;
          return now;
        }
      });
      if (stop) {
        const mine = stopping = saved.then((s) => s.agentBrowserEgressRevision, () => undefined);
        void mine.then(() => { if (stopping === mine) stopping = null; });
      }
      return saved;
    },
  };
}
