import { useMemo } from "react";
import { reopenApprovals, selectApproval, sortedItems, useApprovalState } from "@/lib/approvals";
import { reopenPortRequest, usePortRequests } from "@/lib/port-requests";
import { waitingRequests, type WaitingRequest } from "@/lib/waiting-requests";

/** Every request waiting for the user, and `review`, which opens the existing dialog on it. Nothing here can answer a request. */
export function useWaitingRequests(): { requests: WaitingRequest[]; review: (request: WaitingRequest) => void } {
  const { items } = useApprovalState();
  const ports = usePortRequests();
  const requests = useMemo(() => waitingRequests(items, ports), [items, ports]);
  function review(request: WaitingRequest) {
    if (request.kind === "port") { reopenPortRequest(request.id); return; }
    selectApproval(Math.max(0, sortedItems(items).findIndex((item) => item.approval.id === request.id)));
    reopenApprovals();
  }
  return { requests, review };
}
