import { useEffect } from "react";
import { noteSessions, useBots, useBotsSync } from "@/lib/bots-store";
import { useRuntime } from "@/lib/runtime/store";

/** Keeps the bots in step with the runtime. Mount once at the app root. */
export function BotsHost() {
    const { client, info, activeOrganizationId, sessions, view, botViewId } = useRuntime();
    useBotsSync(client, info, activeOrganizationId);
    const { open } = useBots();
    useEffect(() => {
        const look = () => noteSessions(sessions, view === "bot" ? botViewId : null);
        look();
        document.addEventListener("visibilitychange", look);
        return () => document.removeEventListener("visibilitychange", look);
    }, [sessions, view, botViewId, open]);
    return null;
}
