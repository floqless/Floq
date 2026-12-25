import { useEffect, useRef, useState } from "react";
import { describeRoute, EGRESS_SETTINGS_EVENT, isRouteTokenFresh, noteRoute, routeCheckToken, routeSwitching, useBrowserEgress } from "@/lib/browser-egress";
import { createLatestPoll } from "@/lib/latest-poll";
import { usePortForwarding } from "@/lib/port-forwarding";
import type { BrowserEgress, BrowserEgressMode } from "@/lib/runtime/browser-types";
import { useClient } from "@/lib/runtime/store";
import { useStandingApprovalsState } from "@/lib/standing-approvals-store";

const ROUTE_POLL_MS = 20_000;
/** While the browser changes its route. */
const SWITCHING_POLL_MS = 3_000;
/** After this long a stop counts as not confirmed, and the user can restart the browser. */
const UNCONFIRMED_MS = 30_000;

/** Where the browser's traffic leaves, as the runtime sees it: another computer may be relaying. Undefined while loading, null when unknown. */
function useBrowserRoute(stopAsked: boolean): { egress: BrowserEgress | null | undefined; refresh: () => void } {
    const client = useClient();
    const [egress, setEgress] = useState<BrowserEgress | null>();
    const switching = egress ? routeSwitching(egress) : stopAsked;
    const poller = useRef<ReturnType<typeof createLatestPoll> | null>(null);
    const every = switching ? SWITCHING_POLL_MS : ROUTE_POLL_MS;
    useEffect(() => {
        const route = createLatestPoll(
            () => {
                const token = routeCheckToken();
                return client.browserStatus().then((status) => ({ status, token }));
            },
            ({ status, token }) => {
                noteRoute(status.egress, token, status.state);
                setEgress((now) => {
                    if (stopAsked && !isRouteTokenFresh(token)) return now && routeSwitching(now) ? now : null;
                    return status.egress ?? null;
                });
            },
            // Not knowing is no proof that a switch has finished.
            () => setEgress((now) => (now && now.mode === "server" && routeSwitching(now) ? now : null)));
        poller.current = route;
        const visible = () => { if (document.visibilityState !== "hidden") route.poll(); };
        const onMode = (event: Event) => {
            const mode = (event as CustomEvent<BrowserEgressMode>).detail;
            if (mode) setEgress((now) => now && { ...now, mode });
            route.refresh();
        };
        route.poll();
        const timer = setInterval(visible, every);
        window.addEventListener("focus", visible);
        window.addEventListener(EGRESS_SETTINGS_EVENT, onMode);
        return () => { route.stop(); clearInterval(timer); window.removeEventListener("focus", visible); window.removeEventListener(EGRESS_SETTINGS_EVENT, onMode); };
    }, [client, every]);
    return { egress, refresh: () => poller.current?.refresh() };
}

/** Exceptions in force now: standing approvals, ports open on this computer, and browser traffic through a computer of the user's. `mode` is absent until settings load. */
export function useActiveGrants(mode: BrowserEgressMode | undefined) {
    const { items } = useStandingApprovalsState();
    const { forwarded } = usePortForwarding();
    const { status, stopAsked } = useBrowserEgress();
    const ports = Object.entries(forwarded).map(([port, sessionId]) => ({ port: Number(port), sessionId })).sort((a, b) => a.port - b.port);
    /** What to say about the browser's route; null when it only uses the server. */
    const { egress, refresh: refreshRoute } = useBrowserRoute(stopAsked);
    const route = describeRoute(egress, mode, status?.state === "up", stopAsked);
    /** Switched off, but the browser still uses the old route or a stop has not been confirmed yet. */
    const routeStopping = (egress ? egress.mode === "server" && routeSwitching(egress) : false) || (stopAsked && (!mode || mode === "server"));
    const [unconfirmed, setUnconfirmed] = useState(false);
    useEffect(() => {
        if (!routeStopping) return;
        const timer = setTimeout(() => setUnconfirmed(true), UNCONFIRMED_MS);
        return () => { clearTimeout(timer); setUnconfirmed(false); };
    }, [routeStopping]);
    const standing = items.filter((item) => item.status === "active").length;
    return { ports, route, routeStopping, routeKnown: !!egress, routeUnconfirmed: routeStopping && unconfirmed, refreshRoute, count: standing + ports.length + (route ? 1 : 0) };
}
export type ActiveGrantsState = ReturnType<typeof useActiveGrants>;
