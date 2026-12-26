import { useEffect, useState } from "react";
import { IconPlugConnected, IconShieldLock } from "@/components/icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { Button } from "@/components/ui/button";
import { useRuntime } from "@/lib/runtime/store";
import { useWaitingRequests } from "@/lib/use-waiting-requests";
import { expiresIn, type WaitingRequest } from "@/lib/waiting-requests";
import { PermissionsGroup, QuietRow } from "./permissions-group";

/** Rows (`li`) of open requests, on Permissions and on Home. Review opens the existing dialog on exactly that request, the only place it can be allowed. */
export function RequestRows({ requests, review }: { requests: WaitingRequest[]; review: (request: WaitingRequest) => void }) {
    const { sessions } = useRuntime();
    const [now, setNow] = useState(() => Date.now());
    const some = requests.length > 0;
    useEffect(() => {
        if (!some) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [some]);
    return requests.map((request) => {
        const session = sessions.find((s) => s.id === request.sessionId);
        const Icon = request.kind === "port" ? IconPlugConnected : IconShieldLock;
        return (
            <li key={request.id} data-slot="waiting-request" className="flex flex-wrap items-center gap-3 px-[18px] py-3.5">
                {session ? <AgentAvatar session={session} size={32} /> : <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground"><Icon size={20} aria-hidden="true" /></span>}
                <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate text-sm font-medium">{request.name}</p>
                    <p className="line-clamp-2 text-xs break-words text-muted-foreground">{request.action}</p>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">{expiresIn(request.deadline, now)}</span>
                <Button type="button" size="sm" variant="secondary" onClick={() => review(request)}>Review<span className="sr-only"> request from {request.name}</span></Button>
            </li>
        );
    });
}

/** What agents are asking for right now. */
export default function WaitingRequests({ headingId }: { headingId: string }) {
    const { requests, known, review } = useWaitingRequests();
    return (
        <PermissionsGroup id={headingId} title="Waiting for you" tone={requests.length > 0 ? "attention" : undefined}>
            {requests.length > 0 && <ul className="divide-y divide-(--panel-line)"><RequestRows requests={requests} review={review} /></ul>}
            {known === false ? <QuietRow>Could not check for requests. Floq keeps trying.</QuietRow>
                : requests.length === 0 && <QuietRow>{known ? "No agent is waiting for an answer." : "Checking for requests…"}</QuietRow>}
        </PermissionsGroup>
    );
}
