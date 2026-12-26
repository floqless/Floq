import { useEffect, useRef, useState } from "react";
import { toast, useSonner } from "sonner";
import { dockerIsClosed, getLocalRuntimeStatus, openDocker, opensLocalRuntime, startLocalRuntime, type LocalRuntimeStatus } from "@/lib/local-runtime";
import { errorMessage, useRuntime } from "@/lib/runtime/store";

const ID = "floq-connection";
/** A first connect that takes less than this never shows a toast (no flash on a fast start). */
const CONNECTING_GRACE_MS = 1_200;
/** How often a runtime on this computer is looked at while it does not answer. */
const LOCAL_CHECK_MS = 4_000;
const FIX_LIMIT_MS = 3 * 60_000;

/** Why a runtime on this computer does not answer, when the person can do something about it. */
export type LocalReason = "docker_closed" | "docker_closed_by_hand" | "stopped" | null;
export function localReason(status: LocalRuntimeStatus): LocalReason {
  if (dockerIsClosed(status)) return status.options?.docker.canOpen ? "docker_closed" : "docker_closed_by_hand";
  return status.installed && !status.running ? "stopped" : null;
}

/**
 * The one toast about the link to the runtime: connecting, reconnecting, or failed. It cannot be closed or swiped away and
 * stays until the connection is back; Retry asks the runtime again at once. Other code calling toast.dismiss() cannot remove it:
 * it is put back while the state still needs it. For a runtime on this computer it says what is wrong and offers to fix that.
 */
export function ConnectionToast() {
  const { connectionState, retryConnection } = useRuntime();
  const { toasts } = useSonner();
  const retry = useRef(retryConnection);
  retry.current = retryConnection;
  const present = toasts.some((t) => t.id === ID);
  const [reason, setReason] = useState<LocalReason>(null);
  const [fixing, setFixing] = useState<string | null>(null);

  useEffect(() => {
    setReason(null);
    setFixing(null);
    if (connectionState !== "failed" || !opensLocalRuntime()) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const status = await getLocalRuntimeStatus().catch(() => null);
      if (stopped) return;
      if (status) setReason(localReason(status));
      // It is up again: do not wait for the next poll.
      if (status?.healthy) void retry.current();
      timer = setTimeout(() => void look(), LOCAL_CHECK_MS);
    };
    void look();
    return () => { stopped = true; clearTimeout(timer); };
  }, [connectionState]);

  // Docker that never comes up must not leave a spinner without a way out.
  useEffect(() => {
    if (!fixing) return;
    const timer = setTimeout(() => setFixing(null), FIX_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [fixing]);

  useEffect(() => {
    if (connectionState === "online" || connectionState === "idle") { toast.dismiss(ID); return; }
    const action = (label: string, run: () => void) => ({ label, onClick: (event: { preventDefault(): void }) => { event.preventDefault(); run(); } });
    const retryAction = action("Retry", () => void retry.current());
    // The toast is one and the same: what an earlier state set is cleared here.
    const common = { id: ID, duration: Infinity, dismissible: false, closeButton: false, description: undefined, action: undefined } as const;
    const fix = (run: () => Promise<unknown>, doing: string, failed: string) => () => {
      setFixing(doing);
      void run().catch((error) => { setFixing(null); toast.error(failed, { description: errorMessage(error) }); });
    };
    const show = () => {
      if (connectionState === "connecting") toast.loading("Connecting to your runtime…", { ...common });
      else if (connectionState === "reconnecting") toast.loading("Connection lost. Reconnecting…", { ...common, action: retryAction });
      else if (fixing) toast.loading(fixing, { ...common });
      else if (reason === "docker_closed") toast.error("Docker is closed", { ...common, description: "Floq runs in Docker on this computer.", action: action("Open Docker", fix(openDocker, "Opening Docker. This can take a minute.", "Could not open Docker")) });
      else if (reason === "docker_closed_by_hand") toast.error("Docker is closed", { ...common, description: "Floq runs in Docker on this computer. Start Docker, and Floq connects by itself.", action: retryAction });
      else if (reason === "stopped") toast.error("Floq is stopped on this computer", { ...common, description: "Your projects are safe. Start it to go on.", action: action("Start", fix(startLocalRuntime, "Starting Floq on this computer…", "Could not start Floq")) });
      else toast.error("Can't reach your runtime", { ...common, description: "Check your network or the runtime. Floq keeps trying in the background.", action: retryAction });
    };
    if (connectionState !== "connecting") { show(); return; }
    const timer = setTimeout(show, CONNECTING_GRACE_MS);
    return () => clearTimeout(timer);
  // `present`: if anything dismissed the toast while it is still needed, show it again.
  }, [connectionState, present, reason, fixing]);

  // Signed out, or the local runtime was removed: the app that this message is about is gone.
  useEffect(() => () => { toast.dismiss(ID); }, []);

  return null;
}
