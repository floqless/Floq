import { useCallback, useEffect } from "react";
import { RuntimeError } from "@/lib/runtime/client";
import { useRuntime } from "@/lib/runtime/store";
import { USAGE_TTL_MS, useCachedResource, usageCacheFor } from "@/lib/usage-cache";

/** Subscription usage limits from the app-wide cache: every reader shares one reading; it is refetched when older than 60s while visible, or on refresh(). */
export function useProvidersUsage() {
    const { client } = useRuntime();
    const resource = client ? usageCacheFor(client).usage : null;
    const state = useCachedResource(resource);

    const refresh = useCallback(async () => {
        await resource?.load(true).catch(() => {});
    }, [resource]);

    useEffect(() => {
        if (!resource) return;
        const tick = () => { if (document.visibilityState === "visible") void resource.load().catch(() => {}); };
        tick();
        const timer = setInterval(tick, USAGE_TTL_MS);
        document.addEventListener("visibilitychange", tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", tick);
        };
    }, [resource]);

    const unsupported = state.error instanceof RuntimeError && (state.error.status === 404 || state.error.status === 405);
    return { usage: client ? state.data : null, error: state.error, unsupported, isRefreshing: state.loading, refresh };
}
