import { useEffect, useState } from "react";
import { describeRoute, EGRESS_SETTINGS_EVENT, routeSwitching, useBrowserEgress } from "@/lib/browser-egress";
import { usePortForwarding } from "@/lib/port-forwarding";
import type { BrowserEgress, BrowserEgressMode } from "@/lib/runtime/browser-types";
import { useClient } from "@/lib/runtime/store";
import { useStandingApprovalsState } from "@/lib/standing-approvals-store";

const ROUTE_POLL_MS = 20_000;
/** While the browser changes its route. */
const SWITCHING_POLL_MS = 3_000;

/** Where the browser's traffic leaves, as the runtime sees it: another computer may be relaying. Undefined while loading, null when unknown. */
function useBrowserRoute(): BrowserEgress | null | undefined {
    const client = useClient();
    const [egress, setEgress] = useState<BrowserEgress | null>();
    const switching = !!egress && routeSwitching(egress);
    const every = switching ? SWITCHING_POLL_MS : ROUTE_POLL_MS;
    useEffect(() => {
        let live = true, latest = 0;
        const load = () => {
            const mine = ++latest; // an answer asked for before the last change says what was
            return client.browserStatus().then((s) => { if (live && mine === latest) setEgress(s.egress ?? null); },
                // Not knowing is no proof that a switch has finished.
                () => { if (live && mine === latest) setEgress((now) => (now && now.mode === "server" && routeSwitching(now) ? now : null)); });
        };
        const visible = () => { if (document.visibilityState !== "hidden") void load(); };
        const onMode = (event: Event) => {
            const mode = (event as CustomEvent<BrowserEgressMode>).detail;
            if (mode) setEgress((now) => now && { ...now, mode });
            void load();
        };
        void load();
        const timer = setInterval(visible, every);
        window.addEventListener("focus", visible);
        window.addEventListener(EGRESS_SETTINGS_EVENT, onMode);
        return () => { live = false; clearInterval(timer); window.removeEventListener("focus", visible); window.removeEventListener(EGRESS_SETTINGS_EVENT, onMode); };
    }, [client, every]);
    return egress;
}

/** Exceptions in force now: standing approvals, ports open on this computer, and browser traffic through a computer of the user's. `mode` is absent until settings load. */
export function useActiveGrants(mode: BrowserEgressMode | undefined) {
    const { items } = useStandingApprovalsState();
    const { forwarded } = usePortForwarding();
    const { status } = useBrowserEgress();
    const ports = Object.entries(forwarded).map(([port, sessionId]) => ({ port: Number(port), sessionId })).sort((a, b) => a.port - b.port);
    /** What to say about the browser's route; null when it only uses the server. */
    const egress = useBrowserRoute();
    const route = describeRoute(egress, mode, status?.state === "up");
    /** Switched off, but the browser still uses the old route. */
    const routeStopping = !!egress && egress.mode === "server" && routeSwitching(egress);
    const standing = items.filter((item) => item.status === "active").length;
    return { ports, route, routeStopping, count: standing + ports.length + (route ? 1 : 0) };
}
export type ActiveGrantsState = ReturnType<typeof useActiveGrants>;
