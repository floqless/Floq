import { useState } from "react";
import { IconPlugConnected, IconPlugConnectedX, IconWorldUpload } from "@tabler/icons-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NewStandingApprovalButton, StandingApprovalsPanel } from "@/components/window/standing-approvals";
import { SettingRow } from "@/components/settings/ui";
import { describeEgress, stopUsingMyConnection, useBrowserEgress } from "@/lib/browser-egress";
import { stopForward } from "@/lib/port-forwarding";
import type { BrowserEgressMode } from "@/lib/runtime/browser-types";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import { PermissionsGroup } from "./permissions-group";
import { useActiveGrants } from "./use-active-grants";

/** Exceptions the user made. Every one has its stop action in view. */
export default function ActiveGrants({ headingId, mode }: { headingId: string; mode: BrowserEgressMode | undefined }) {
    const client = useClient();
    const { sessions } = useRuntime();
    const { ports, egress } = useActiveGrants(mode);
    const { status } = useBrowserEgress();
    const [stopping, setStopping] = useState(false);

    async function stopEgress() {
        setStopping(true);
        try {
            await stopUsingMyConnection(client);
            toast.success("Stopped using your connection", { icon: <IconPlugConnectedX className="size-4" aria-hidden="true" /> });
        } catch (error) {
            toast.error("Could not save the setting", { description: errorMessage(error) });
        } finally { setStopping(false); }
    }

    return (
        <PermissionsGroup id={headingId} title="Active now" description="Exceptions you made. Each one can be stopped here.">
            {egress && (
                <SettingRow label={<span className="flex items-center gap-2"><IconWorldUpload size={16} aria-hidden="true" className="text-muted-foreground" />Browser uses your internet connection</span>}
                    description={`This computer. Websites see its address and location. ${describeEgress(status)}.`}>
                    <Button type="button" size="sm" variant="outline" disabled={stopping} onClick={() => void stopEgress()}>Stop<span className="sr-only"> using your internet connection</span></Button>
                </SettingRow>
            )}
            {ports.map(({ port, sessionId }) => (
                <SettingRow key={port} label={<span className="flex items-center gap-2 tabular-nums"><IconPlugConnected size={16} aria-hidden="true" className="text-muted-foreground" />Port {port} is open</span>}
                    description={`This computer, from ${sessions.find((s) => s.id === sessionId)?.title ?? "a session that is gone"}. Reachable at localhost:${port}.`}>
                    <Button type="button" size="sm" variant="outline" onClick={() => void stopForward(port).then(() => toast.success(`Stopped forwarding localhost:${port}`, { icon: <IconPlugConnectedX className="size-4" aria-hidden="true" />, description: "The port is no longer reachable from this computer." }))}>Stop<span className="sr-only"> forwarding port {port}</span></Button>
                </SettingRow>
            ))}
            <SettingRow settingId="agents-standing-approvals"
                label="Standing approvals"
                description="Pre-approve specific actions for one agent, and optionally its subagents, until a time you choose, up to 24 hours. Every automatic use is logged."
            >
                <NewStandingApprovalButton />
            </SettingRow>
            <StandingApprovalsPanel />
        </PermissionsGroup>
    );
}
