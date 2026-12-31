import { useEffect, useRef, useSyncExternalStore } from "react";
import { appendLog, type EngineView } from "./engine-screen";

import { getLocalRuntimeStatus, listenLocalRuntimeProgress, startLocalRuntime, opensLocalRuntime, prepareLocalRuntimeUpdate, updateLocalRuntime } from "@/lib/local-runtime";
import { errorMessage, useRuntime } from "@/lib/runtime/store";


const IDLE_CHECK_MS = 30_000;

let updating: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function setUpdating(next: Promise<boolean> | null) { updating = next; for (const fn of listeners) fn(); }

/** The engine is being replaced: it does not answer, and the update's own message says so. */
export const useEngineUpdating = (): boolean => useSyncExternalStore(subscribe, () => updating !== null);


let view: EngineView | null = null;
function display(next: EngineView | null) {
  view = next;
  for (const fn of listeners) fn();
}
export const useEngineView = () => useSyncExternalStore(subscribe, () => view);
const preparingUpdate = () => view?.title === "Preparing engine update";
const dismiss = () => display(null);

function runEngine(mode: EngineView["mode"]): Promise<boolean> {
  if (updating) return updating;
  const update = mode === "update";
  const work = async () => {
    let log = update && view?.state === "ready" ? view.log : appendLog([], update ? "Preparing engine update" : "Starting local engine");
    display({ mode, log });
    const unlisten = await listenLocalRuntimeProgress(text => {
      log = appendLog(log, text);
      display({ mode, log });
    }).catch(() => undefined);
    try {
      if (update) await updateLocalRuntime();
      else await startLocalRuntime();
      const title = update ? "Engine updated" : "Engine started";
      const done: EngineView = { mode, log: appendLog(log, title), state: "done", title, dismiss };
      display(done);
      setTimeout(() => { if (view === done) dismiss(); }, 1500);
      return true;
    } catch (error) {
      const description = errorMessage(error);
      display({ mode, state: "error", title: update ? "Engine update failed" : "Engine could not start", description,
        log: appendLog(log, description), dismiss, action: { label: "Try again", run: () => void runEngine(mode) } });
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

export const updateEngine = () => runEngine("update");
export const startEngine = () => runEngine("start");

/**
 * An app update brings a newer engine for this computer. A native one is downloaded while the old one works and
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
    let log = appendLog([], "Checking for engine updates");
    const offer = (description: string) => {
      display({ mode: "update", state: "ready", title: "Engine update ready", description, log: appendLog(log, description),
        action: { label: "Update now", run: () => void updateEngine() }, dismiss });
    };
    // "unknown", and an engine that cannot say it, count as working.
    const idle = async () => (await clientRef.current?.workingAgents().catch(() => null))?.working === 0;
    void (async () => {
      if (!(await getLocalRuntimeStatus()).updateAvailable) return;
      if (updating || view) return;
      const preparing = () => display({ mode: "update", title: "Preparing engine update", log, dismiss,
        description: "You can close this screen while the download continues." });
      log = appendLog(log, "Update available");
      preparing();
      const off = await listenLocalRuntimeProgress(text => {
        log = appendLog(log, text);
        if (!updating && preparingUpdate()) preparing();
      }).catch(() => undefined);
      const automatic = await prepareLocalRuntimeUpdate().finally(() => off?.());
      if (preparingUpdate()) dismiss();
      if (updating || !(await getLocalRuntimeStatus()).updateAvailable) return;
      if (!automatic) return offer("New features need it. Agents stop while it updates.");
      const free = await idle();
      if (updating || view) return;
      if (free) { display({ mode: "update", state: "ready", log }); return void updateEngine(); }
      offer("Your agents are working, so Floq updates its engine when they finish.");
      waiting.current = setInterval(() => { void idle().then((free) => { if (free) void updateEngine(); }); }, IDLE_CHECK_MS);
    })().catch((error) => {
      if (updating) return;
      const description = errorMessage(error);
      display({ mode: "update", state: "error", title: "Could not prepare engine update", description, log: appendLog(log, description),
        dismiss, action: { label: "Try again", run: () => void updateEngine() } });
    });
  }, [online]);

  return null;
}
