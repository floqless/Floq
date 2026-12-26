import { useEffect, useMemo, useState } from "react";
import { IconFolder, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useRuntime } from "@/lib/runtime/store";
import ChangesTab, { Counts, type WorkspaceTarget } from "./right-sidebar/changes-tab";
import { PanelEmpty } from "./right-sidebar/panel-states";
import { panelWorkspaceTarget } from "./right-sidebar/panel-target";

/** Title, totals, one line that says what the list covers, then every changed file. Fills its parent. */
export function ChangesView({ targets, onClose, onCount, emptyTitle }: { targets: WorkspaceTarget[]; onClose?: () => void; onCount?: (count: number | null) => void; emptyTitle?: string }) {
    const { client } = useRuntime();
    const [totals, setTotals] = useState({ added: 0, removed: 0 });
    const signature = targets.map((t) => t.id).join("|");
    useEffect(() => setTotals({ added: 0, removed: 0 }), [signature]);
    return (
        <section aria-label="Changes" className="changes-view">
            <header className="changes-head">
                <h2>{targets.length > 1 ? "Changes in the project" : "Changes in the folder"}</h2>
                <Counts {...totals} />
                {onClose && <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" aria-label="Close changes" title="Close (Esc)" onClick={onClose}><IconX size={16} /></Button>}
            </header>
            {client && targets.length > 0
                ? <ChangesTab client={client} targets={targets} onCount={onCount} onTotals={setTotals} />
                : <PanelEmpty icon={<IconFolder />} title={emptyTitle ?? "No folder to review"} hint="Start an agent in a project to review its changes." />}
        </section>
    );
}

/** The changes in the folder one agent works in. */
export function ChangesPanel({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const { sessions, projects } = useRuntime();
    const session = sessions.find((s) => s.id === sessionId);
    const project = projects.find((p) => p.id === session?.projectId);
    const label = project?.displayName?.trim() || project?.name || "Folder";
    const targets = useMemo(() => (session?.projectId ? [panelWorkspaceTarget({ id: sessionId, label, branch: null, projectId: session.projectId, sessionId })] : []), [sessionId, session?.projectId, label]);
    return <ChangesView targets={targets} onClose={onClose} />;
}
