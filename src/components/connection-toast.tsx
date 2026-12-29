import { useCallback, useEffect, useRef, useState } from "react";
import { toast, useSonner } from "sonner";
import { linkMessage, localReason, type LocalReason } from "@/lib/local-link";
import { getLocalRuntimeStatus, listenLocalRuntimeProgress, openDocker, opensLocalRuntime, startLocalRuntime, wakeLocalRuntime } from "@/lib/local-runtime";
import { useEngineUpdating } from "./notifications/engine-update-host";
import { errorMessage, useRuntime } from "@/lib/runtime/store";

const ID = "floq-connection";
/** Less than this never shows a toast (no flash on a fast start, or right after an update). */
const CONNECTING_GRACE_MS = 1_200;
/** How often a runtime on this computer is looked at while it does not answer. */
const LOCAL_CHECK_MS = 2_000;
const DOCKER_LIMIT_MS = 3 * 60_000;

/**
 * The one toast about the link to the runtime: starting, connecting, reconnecting, or failed. It cannot be closed or swiped
 * away and stays until the connection is back. Other code calling toast.dismiss() cannot remove it: it is put back while the
 * state still needs it. Floq on this computer is started from here, and the toast then says how far that is.
 */
export function ConnectionToast() {
  const { connectionState, retryConnection } = useRuntime();
  const { toasts } = useSonner();
  const retry = useRef(retryConnection);
  retry.current = retryConnection;
  const present = toasts.some((t) => t.id === ID);
  const local = opensLocalRuntime();
  const down = connectionState !== "online" && connectionState !== "idle";
  const [reason, setReason] = useState<LocalReason>(null);
  const [waking, setWaking] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [openingDocker, setOpeningDocker] = useState(false);
  const busy = useRef(false);
  const updating = useEngineUpdating();

  const start = useCallback(async (run: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setWaking(true);
    setStartError(null);
    try {
      await run();
      setReason(await getLocalRuntimeStatus().then(localReason, () => null));
      await retry.current();
    } catch (error) {
      setStartError(errorMessage(error));
    } finally {
      busy.current = false;
      setWaking(false);
    }
  }, []);

  // A runtime in WSL stops when nobody uses it, and with WSL itself; a native one ends with the app: start it again when it does not answer.
  useEffect(() => {
    if (local && !updating && (connectionState === "connecting" || connectionState === "failed")) void start(wakeLocalRuntime);
  }, [local, updating, connectionState, start]);

  useEffect(() => {
    if (!local || !down) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    void listenLocalRuntimeProgress((text) => { if (!stopped) setLine(text); }).then((off) => { if (stopped) off(); else unlisten = off; }, () => undefined);
    const look = async () => {
      const status = await getLocalRuntimeStatus().catch(() => null);
      if (stopped) return;
      if (status) setReason(localReason(status));
      // It is up again: do not wait for the next poll.
      if (status?.healthy) void retry.current();
      timer = setTimeout(() => void look(), LOCAL_CHECK_MS);
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
      unlisten?.();
      setReason(null);
      setLine(null);
      setStartError(null);
      setOpeningDocker(false);
    };
  }, [local, down]);

  // Docker that never comes up must not leave a spinner without a way out.
  useEffect(() => {
    if (!openingDocker) return;
    const timer = setTimeout(() => setOpeningDocker(false), DOCKER_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [openingDocker]);

  useEffect(() => {
    if (connectionState === "online" || connectionState === "idle" || updating) { toast.dismiss(ID); return; }
    const message = openingDocker
      ? { kind: "loading" as const, title: "Opening Docker. This can take a minute.", description: undefined, action: undefined }
      : linkMessage({ connection: connectionState, local, reason, waking, line, startError });
    const button = (label: string, run: () => void) => ({ label, onClick: (event: { preventDefault(): void }) => { event.preventDefault(); run(); } });
    const actions = {
      retry: () => button("Retry", () => void retry.current()),
      start: () => button("Start", () => void start(startLocalRuntime)),
      openDocker: () => button("Open Docker", () => {
        setOpeningDocker(true);
        void openDocker().catch((error) => { setOpeningDocker(false); toast.error("Could not open Docker", { description: errorMessage(error) }); });
      }),
    };
    // The toast is one and the same: what an earlier state set is cleared here.
    const show = () => toast[message.kind](message.title, { id: ID, duration: Infinity, dismissible: false, closeButton: false, description: message.description, action: message.action && actions[message.action]() });
    const timer = setTimeout(show, present ? 0 : CONNECTING_GRACE_MS);
    return () => clearTimeout(timer);
  // `present`: if anything dismissed the toast while it is still needed, show it again.
  }, [connectionState, local, present, reason, waking, line, startError, openingDocker, updating, start]);

  // Signed out, or the local runtime was removed: the app that this message is about is gone.
  useEffect(() => () => { toast.dismiss(ID); }, []);

  return null;
}
