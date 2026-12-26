import { useMemo } from "react";
import { useAttentionState } from "@/lib/attention";
import type { Asks } from "@/lib/bots";
import { useWaitingRequests } from "@/lib/use-waiting-requests";

/** Sessions with something open for the user, in the form the bot helpers read. `requests` and `review` pass through for callers that open one. */
export function useAsks(): Asks & Pick<ReturnType<typeof useWaitingRequests>, "review"> & { waiting: ReturnType<typeof useWaitingRequests>["requests"] } {
    const { requests: waiting, review } = useWaitingRequests();
    const { decisions } = useAttentionState();
    const asks = useMemo(() => ({
        requests: new Set(waiting.flatMap((r) => r.sessionId ?? [])),
        questions: new Set(decisions.map((d) => d.sessionId)),
    }), [waiting, decisions]);
    return { ...asks, waiting, review };
}
