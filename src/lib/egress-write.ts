/** Saving whose connection the agent browser uses, so that a stop wins across windows and timeouts. Pure and React free. */

type Mode = "server" | "desktop" | "desktop-fallback";
export interface RouteSettings { agentBrowserEgress?: Mode; /** Raised by every stop. Absent on older runtimes. */ agentBrowserEgressRevision?: number }

/** The request may or may not have arrived. */
const uncertain = (error: unknown) => { const status = (error as { status?: number } | null)?.status; return !status || status === 408 || status >= 500; };

/**
 * Turning the connection on names the revision the user saw when they clicked; the runtime refuses it when a stop was saved since, however
 * late it arrives. A stop needs none. While a stop of this window is unanswered, a start is refused. If settings have not answered yet, a
 * start is refused (unknown is not legacy). After an uncertain error (timeout, network), never claim this command landed: refresh and report
 * what the runtime shows now.
 */
export interface RouteWriterState { known: boolean; revision: number | undefined; stopping: boolean }

export function createRouteWriter<S extends RouteSettings, P extends RouteSettings>(send: (patch: P) => Promise<S>, read: () => Promise<S>) {
  let known = false;
  let seen: number | undefined;
  let inFlightStops = 0;
  const note = (settings: S): S => {
    known = true;
    const rev = settings.agentBrowserEgressRevision;
    if (typeof rev === "number") seen = seen === undefined ? rev : Math.max(seen, rev);
    else if (seen === undefined) seen = undefined;
    return settings;
  };
  return {
    note,
    state: (): RouteWriterState => ({ known, revision: seen, stopping: inFlightStops > 0 }),
    /** Call at the click. `queue` runs the save when it is its turn. */
    write(patch: P, queue: (task: () => Promise<S>) => Promise<S>): Promise<S> {
      const stop = patch.agentBrowserEgress === "server";
      const hasExplicit = Object.prototype.hasOwnProperty.call(patch, "agentBrowserEgressRevision");
      let captured: number | undefined;
      if (!stop) {
        if (inFlightStops > 0) return Promise.reject(new Error("Still stopping. Try again in a moment."));
        if (hasExplicit) captured = patch.agentBrowserEgressRevision;
        else if (!known) {
          void read().then(note, () => undefined);
          return Promise.reject(new Error("Could not check the current setting. Try again."));
        } else captured = seen;
      }
      if (stop) inFlightStops++;
      const saved = queue(async () => {
        const outgoing: P = { ...patch };
        if (stop || captured === undefined) delete outgoing.agentBrowserEgressRevision;
        else outgoing.agentBrowserEgressRevision = captured;
        try { return note(await send(outgoing)); }
        catch (error) {
          const now = await read().then(note, () => null);
          if (!uncertain(error)) throw error;
          if (now?.agentBrowserEgress === "server") throw new Error("The server's connection is in use");
          throw new Error("Not confirmed");
        }
      });
      if (stop) {
        const done = () => { inFlightStops = Math.max(0, inFlightStops - 1); };
        void saved.then(done, done);
      }
      return saved;
    },
  };
}
