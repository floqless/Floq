import { useState } from "react";
import { IconPlugConnected, IconPlugConnectedX, IconWorldUpload } from "@tabler/icons-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NewStandingApprovalButton, StandingApprovalsPanel } from "@/components/window/standing-approvals";
import { stopPort } from "@/components/window/stop-port";
import { SettingRow } from "@/components/settings/ui";
import { stopUsingMyConnection } from "@/lib/browser-egress";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import { PermissionsGroup } from "./permissions-group";
import { keepFocus } from "./keep-focus";
import type { ActiveGrantsState } from "./use-active-grants";

/** Exceptions the user made. Every one has its stop action in view. */
export default function ActiveGrants({ headingId, grants }: { headingId: string; grants: ActiveGrantsState }) {
    const client = useClient();
    const { sessions } = useRuntime();
    const { ports, route } = grants;
    const [stopping, setStopping] = useState(false);

    async function stopEgress(button: HTMLElement) {
        const refocus = keepFocus(button);
        setStopping(true);
        try {
            await stopUsingMyConnection(client);
            toast.success("Stopped using your connection", { icon: <IconPlugConnectedX className="size-4" aria-hidden="true" /> });
        } catch (error) {
            toast.error("Could not stop everything", { description: errorMessage(error) });
        } finally { setStopping(false); refocus(); }
    }

    return (
        <PermissionsGroup id={headingId} title="Active now" description="Exceptions you made. Each one can be stopped here.">
            {route && (
                <SettingRow label={<span className="flex items-center gap-2"><IconWorldUpload size={16} aria-hidden="true" className="text-muted-foreground" />Browser uses your internet connection</span>}
                    description={`All your computers. ${route}`}>
                    <Button type="button" size="sm" variant="outline" data-stop="" disabled={stopping} onClick={(event) => void stopEgress(event.currentTarget)}>Stop<span className="sr-only"> using your internet connection</span></Button>
                </SettingRow>
            )}
            {ports.map(({ port, sessionId }) => (
                <SettingRow key={port} label={<span className="flex items-center gap-2 tabular-nums"><IconPlugConnected size={16} aria-hidden="true" className="text-muted-foreground" />Port {port} is open</span>}
                    description={`This computer, from ${sessions.find((s) => s.id === sessionId)?.title ?? "a session that is gone"}. Reachable at localhost:${port}.`}>
                    <Button type="button" size="sm" variant="outline" data-stop="" onClick={(event) => void stopPort(port).then(keepFocus(event.currentTarget))}>Stop<span className="sr-only"> forwarding port {port}</span></Button>
                </SettingRow>
            ))}
            <SettingRow settingId="agents-standing-approvals"
                label="Standing approvals"
                description="Pre-approve specific actions for one agent, and optionally its subagents, until a time you choose, up to 24 hours. Every automatic use is logged. An approval you gave for one action is not listed here and cannot be taken back, and revoking a rule does not take back approvals it already gave."
            >
                <NewStandingApprovalButton />
            </SettingRow>
            <StandingApprovalsPanel />
        </PermissionsGroup>
    );
}
