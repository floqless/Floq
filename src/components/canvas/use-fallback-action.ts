import { useState } from "react";
import { toast } from "sonner";
import { errorMessage, useClient } from "@/lib/runtime/store";
import type { SessionFallback } from "@/lib/runtime/types";

/** "18:00", with the day when that is not within the next 20 hours ("Thu 18:00"); null without a known time. */
export function resetText(resetsAt: string | null): string | null {
    const date = resetsAt ? new Date(resetsAt) : null;
    if (!date || Number.isNaN(date.getTime())) return null;
    const away = date.getTime() - Date.now();
    return date.toLocaleString([], { ...(away > 0 && away < 20 * 3_600_000 ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit" });
}
export const originName = (fallback: Pick<SessionFallback, "from">): string => (fallback.from === "codex" ? "Codex" : "Claude");

/** Go back to the agent's own provider now, or stay where it is. */
export function useFallbackAction(sessionId: string, fallback: SessionFallback | null | undefined) {
    const client = useClient();
    const [busy, setBusy] = useState(false);
    async function act(action: "return" | "keep") {
        setBusy(true);
        try {
            const result = await client.fallbackAction(sessionId, action);
            const reset = resetText(result.resetsAt ?? null);
            if (!result.applied) {
                if (result.reason === "still_limited") toast.warning("Your usage limit is still on", { description: `Switching back now would be blocked again${reset ? ` (resets ${reset})` : ""}. Floq switches back by itself at the reset.` });
                else toast.info("Nothing to change", { description: "This agent is back on its own account and model." });
            } else if (action === "keep") toast.info(`Staying on ${fallback?.label ?? "it"}`, { description: "Floq will not switch this agent back." });
        } catch (error) {
            toast.error("Could not update the agent", { description: errorMessage(error) });
        } finally {
            setBusy(false);
        }
    }
    return { busy, act };
}
