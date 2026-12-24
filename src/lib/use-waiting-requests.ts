import { useMemo } from "react";
import { toast } from "sonner";
import { reviewApproval, useApprovalState } from "@/lib/approvals";
import { reopenPortRequest, usePortRequests, usePortRequestsKnown } from "@/lib/port-requests";
import { allKnown, waitingRequests, type WaitingRequest } from "@/lib/waiting-requests";

/** Every request waiting for the user, and `review`, which opens the existing dialog on it. Nothing here can answer a request.
 *  An empty list only means "nothing is waiting" when `known` is true. */
export function useWaitingRequests(): { requests: WaitingRequest[]; known: boolean | null; review: (request: WaitingRequest) => void } {
  const { items, known } = useApprovalState();
  const ports = usePortRequests();
  const portsKnown = usePortRequestsKnown();
  const requests = useMemo(() => waitingRequests(items, ports), [items, ports]);
  function review(request: WaitingRequest) {
    if (!(request.kind === "port" ? reopenPortRequest : reviewApproval)(request.id)) toast.info("This request has ended", { description: "It was answered somewhere else, or it expired." });
  }
  return { requests, known: allKnown(known, portsKnown), review };
}
