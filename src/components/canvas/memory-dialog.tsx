import { useMemo, useRef } from "react";
import { IconBrain } from "@/components/icons";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { RuntimeClient } from "@/lib/runtime/client";
import { MemoryWorkspace, type MemoryWorkspaceHandle } from "./memory/memory-workspace";

interface Props {
  projectId: string;
  projectName: string;
  client: RuntimeClient | null;
  onClose: () => void;
  onPlaceMemory?: (id: string) => void;
}

/** What the agents of one project remember, over its canvas. The Memories page shows the same for all projects. */
export default function MemoryDialog({ projectId, projectName, client, onClose, onPlaceMemory }: Props) {
  const workspace = useRef<MemoryWorkspaceHandle>(null);
  const projects = useMemo(() => [{ id: projectId, name: projectName }], [projectId, projectName]);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        className="mem-dialog flex h-[min(90vh,880px)] max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1280px,calc(100vw-3rem))]"
        data-testid="memory-dialog"
        onEscapeKeyDown={(e) => { if (workspace.current?.closePanel()) e.preventDefault(); }}>
        <MemoryWorkspace ref={workspace} projects={projects} client={client} onPlaceMemory={onPlaceMemory} header={({ status, summary, actions }) => (
          <DialogHeader className="flex-row flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-4 pr-14 pb-3">
            <span aria-hidden className="mem-type-tile flex size-9 shrink-0 items-center justify-center rounded-[10px]" style={{ ["--mem-tint" as string]: "var(--mem-decision)", ["--mem-tint-ink" as string]: "var(--mem-decision-ink)" }}><IconBrain size={19} stroke={1.75} /></span>
            <div className="min-w-0">
              <div className="flex items-center gap-2"><DialogTitle className="text-base leading-6">Memory</DialogTitle>{status}</div>
              <p className="truncate text-xs text-muted-foreground" data-testid="memory-summary">{summary}</p>
            </div>
            <div className="ml-auto flex items-center gap-2">{actions}</div>
            <DialogDescription className="sr-only">What agents in {projectName} remember. Pinned memories are injected into every agent.</DialogDescription>
          </DialogHeader>
        )} />
      </DialogContent>
    </Dialog>
  );
}
