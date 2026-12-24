import { egressSupported, useBrowserEgress } from "@/lib/browser-egress";
import { usePortForwarding } from "@/lib/port-forwarding";
import type { BrowserEgressMode } from "@/lib/runtime/browser-types";
import { useStandingApprovalsState } from "@/lib/standing-approvals-store";

/** Exceptions in force now: standing approvals, ports open on this computer, and browser traffic through it. `mode` is absent until settings load. */
export function useActiveGrants(mode: BrowserEgressMode | undefined) {
    const { items } = useStandingApprovalsState();
    const { forwarded } = usePortForwarding();
    const { here, status } = useBrowserEgress();
    const ports = Object.entries(forwarded).map(([port, sessionId]) => ({ port: Number(port), sessionId })).sort((a, b) => a.port - b.port);
    const egress = egressSupported() && here && (mode ? mode !== "server" : !!status && status.state !== "off");
    const standing = items.filter((item) => item.status === "active").length;
    return { ports, egress, count: standing + ports.length + (egress ? 1 : 0) };
}
