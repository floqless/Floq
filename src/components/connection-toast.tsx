import { useEffect, useRef } from "react";
import { toast, useSonner } from "sonner";
import { useRuntime } from "@/lib/runtime/store";

const ID = "floq-connection";
/** A first connect that takes less than this never shows a toast (no flash on a fast start). */
const CONNECTING_GRACE_MS = 1_200;

/**
 * The one toast about the link to the runtime: connecting, reconnecting, or failed. It cannot be closed or swiped away and
 * stays until the connection is back; Retry asks the runtime again at once. Other code calling toast.dismiss() cannot remove it:
 * it is put back while the state still needs it.
 */
export function ConnectionToast() {
  const { connectionState, retryConnection } = useRuntime();
  const { toasts } = useSonner();
  const retry = useRef(retryConnection);
  retry.current = retryConnection;
  const present = toasts.some((t) => t.id === ID);

  useEffect(() => {
    if (connectionState === "online" || connectionState === "idle") { toast.dismiss(ID); return; }
    const retryAction = { label: "Retry", onClick: (event: { preventDefault(): void }) => { event.preventDefault(); void retry.current(); } };
    const common = { id: ID, duration: Infinity, dismissible: false, closeButton: false } as const;
    const show = () => {
      if (connectionState === "connecting") toast.loading("Connecting to your runtime…", { ...common });
      else if (connectionState === "reconnecting") toast.loading("Connection lost. Reconnecting…", { ...common, action: retryAction });
      else toast.error("Can't reach your runtime", { ...common, description: "Check your network or the runtime. Floq keeps trying in the background.", action: retryAction });
    };
    if (connectionState !== "connecting") { show(); return; }
    const timer = setTimeout(show, CONNECTING_GRACE_MS);
    return () => clearTimeout(timer);
  // `present`: if anything dismissed the toast while it is still needed, show it again.
  }, [connectionState, present]);

  return null;
}
