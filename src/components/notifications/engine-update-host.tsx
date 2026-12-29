import { useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { startMessage } from "@/lib/local-link";
import { getLocalRuntimeStatus, listenLocalRuntimeProgress, opensLocalRuntime, prepareLocalRuntimeUpdate, updateLocalRuntime } from "@/lib/local-runtime";
import { errorMessage, useRuntime } from "@/lib/runtime/store";

const ID = "engine-update";
const IDLE_CHECK_MS = 30_000;

let updating: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function setUpdating(next: Promise<boolean> | null) { updating = next; for (const fn of listeners) fn(); }

/** The engine is being replaced: it does not answer, and the update's own message says so. */
export const useEngineUpdating = (): boolean => useSyncExternalStore(subscribe, () => updating !== null);

/** The one way to update the engine on this computer, from Settings or by itself, with one message from start to end. */
export function updateEngine(): Promise<boolean> {
  if (updating) return updating;
  const show = (line: string | null) => {
    const { title, description } = startMessage(line ?? "Updating");
    // "Starting Floq" is the last step of the update, not something else.
    toast.loading(line?.startsWith("The update did not start") ? title : "Updating Floq's engine…", { id: ID, description: line?.startsWith("Starting") ? "Starting the new engine. Your projects are safe." : description, duration: Infinity, action: undefined, cancel: undefined, closeButton: false });
  };
  const work = async () => {
    show(null);
    const unlisten = await listenLocalRuntimeProgress(show).catch(() => undefined);
    try {
      await updateLocalRuntime();
      toast.success("Floq's engine is up to date", { id: ID, description: undefined, duration: 4_000, action: undefined, cancel: undefined });
      return true;
    } catch (error) {
      toast.error("Could not update Floq's engine", { id: ID, description: errorMessage(error), duration: Infinity, action: { label: "Try again", onClick: () => void updateEngine() }, cancel: undefined, closeButton: true });
      return false;
    } finally {
      unlisten?.();
      setUpdating(null);
    }
  };
  const run = Promise.resolve().then(work);
  setUpdating(run);
  return run;
}

/**
 * Headless: an app update brings a newer engine for this computer. A native one is downloaded while the old one works and
 * then used as soon as no agent is working; the message offers to do it now. WSL and Docker are only offered.
 */
export function EngineUpdateHost() {
  const { client, connectionState } = useRuntime();
  const online = connectionState === "online";
  const clientRef = useRef(client);
  clientRef.current = client;
  const checked = useRef(false);
  const waiting = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const busy = useEngineUpdating();

  useEffect(() => { if (busy) clearInterval(waiting.current); }, [busy]);
  useEffect(() => () => clearInterval(waiting.current), []);

  useEffect(() => {
    if (!online || checked.current || !opensLocalRuntime()) return;
    checked.current = true;
    const offer = (description: string) => {
      toast.info("Engine update ready", { id: ID, description, duration: Infinity, action: { label: "Update now", onClick: () => void updateEngine() }, cancel: { label: "Later", onClick: () => undefined }, closeButton: false });
    };
    // "unknown", and an engine that cannot say it, count as working.
    const idle = async () => (await clientRef.current?.workingAgents().catch(() => null))?.working === 0;
    void (async () => {
      if (!(await getLocalRuntimeStatus()).updateAvailable) return;
      const automatic = await prepareLocalRuntimeUpdate();
      if (updating || !(await getLocalRuntimeStatus()).updateAvailable) return;
      if (!automatic) return offer("New features need it. Agents stop while it updates.");
      if (await idle()) return void updateEngine();
      offer("Your agents are working, so Floq updates its engine when they finish.");
      waiting.current = setInterval(() => { void idle().then((free) => { if (free) void updateEngine(); }); }, IDLE_CHECK_MS);
    })().catch((error) => {
      if (!updating) toast.error("Could not download the engine update", { id: ID, description: `${errorMessage(error)}. Floq tries again the next time it starts.`, duration: 15_000 });
    });
  }, [online]);

  return null;
}
