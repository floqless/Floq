import { useEffect, useState } from "react";
import { describeRoute, EGRESS_SETTINGS_EVENT, useBrowserEgress } from "@/lib/browser-egress";
import { usePortForwarding } from "@/lib/port-forwarding";
import type { BrowserEgress, BrowserEgressMode } from "@/lib/runtime/browser-types";
import { useClient } from "@/lib/runtime/store";
import { useStandingApprovalsState } from "@/lib/standing-approvals-store";

const ROUTE_POLL_MS = 20_000;

/** Where the browser's traffic leaves, as the runtime sees it: another computer may be relaying. Undefined while loading, null when unknown. */
function useBrowserRoute(): BrowserEgress | null | undefined {
    const client = useClient();
    const [egress, setEgress] = useState<BrowserEgress | null>();
    useEffect(() => {
        let live = true;
        const load = () => client.browserStatus().then((s) => { if (live) setEgress(s.egress ?? null); }, () => { if (live) setEgress(null); });
        const visible = () => { if (document.visibilityState !== "hidden") void load(); };
        const onMode = (event: Event) => {
            const mode = (event as CustomEvent<BrowserEgressMode>).detail;
            if (mode) setEgress((now) => now && { ...now, mode });
            void load();
        };
        void load();
        const timer = setInterval(visible, ROUTE_POLL_MS);
        window.addEventListener("focus", visible);
        window.addEventListener(EGRESS_SETTINGS_EVENT, onMode);
        return () => { live = false; clearInterval(timer); window.removeEventListener("focus", visible); window.removeEventListener(EGRESS_SETTINGS_EVENT, onMode); };
    }, [client]);
    return egress;
}

/** Exceptions in force now: standing approvals, ports open on this computer, and browser traffic through a computer of the user's. `mode` is absent until settings load. */
export function useActiveGrants(mode: BrowserEgressMode | undefined) {
    const { items } = useStandingApprovalsState();
    const { forwarded } = usePortForwarding();
    const { status } = useBrowserEgress();
    const ports = Object.entries(forwarded).map(([port, sessionId]) => ({ port: Number(port), sessionId })).sort((a, b) => a.port - b.port);
    /** What to say about the browser's route; null when it only uses the server. */
    const route = describeRoute(useBrowserRoute(), mode, status?.state === "up");
    const standing = items.filter((item) => item.status === "active").length;
    return { ports, route, count: standing + ports.length + (route ? 1 : 0) };
}
export type ActiveGrantsState = ReturnType<typeof useActiveGrants>;
