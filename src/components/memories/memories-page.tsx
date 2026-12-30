import { useMemo, useState } from "react";
import { IconBrain } from "@/components/icons";
import { MemoryWorkspace } from "@/components/canvas/memory/memory-workspace";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageTitle } from "@/components/window/page-title";
import { useRuntime } from "@/lib/runtime/store";

const ALL = "all";

/** Everything the agents remember, of all projects together or of one. */
export default function MemoriesPage() {
  const { client, projects, navigate } = useRuntime();
  const [choice, setChoice] = useState(ALL);
  const named = useMemo(() => projects.map((p) => ({ id: p.id, name: p.displayName?.trim() || p.name })), [projects]);
  const one = named.find((p) => p.id === choice);
  const shown = useMemo(() => (one ? [one] : named), [one, named]);
  const icon = <IconBrain className="size-5" aria-hidden="true" />;

  if (!named.length) return (
    <>
      <PageTitle icon={icon} title="Memories" />
      <Empty className="h-full border-0">
        <EmptyHeader><EmptyMedia variant="icon"><IconBrain aria-hidden="true" /></EmptyMedia><EmptyTitle>No memories yet</EmptyTitle><EmptyDescription>What agents learn is kept per project. Add a project, and it shows up here.</EmptyDescription></EmptyHeader>
        <EmptyContent><Button type="button" size="sm" onClick={() => navigate("home")}>Go to Home</Button></EmptyContent>
      </Empty>
    </>
  );
  return (
    <MemoryWorkspace page projects={shown} client={client}
      header={({ status, ready, summary, actions }) => <PageTitle icon={icon} title="Memories" detail={summary}>{!ready && status}{named.length > 1 && (
        <Select value={one ? one.id : ALL} onValueChange={setChoice}>
          <SelectTrigger size="sm" aria-label="Project" className="max-w-44 border-transparent bg-transparent hover:bg-muted dark:bg-transparent dark:hover:bg-muted"><SelectValue /></SelectTrigger>
          <SelectContent position="popper"><SelectItem value={ALL}>All projects</SelectItem>{named.map((p) => <SelectItem key={p.id} value={p.id}><span className="truncate">{p.name}</span></SelectItem>)}</SelectContent>
        </Select>
      )}{actions}</PageTitle>} />
  );
}
