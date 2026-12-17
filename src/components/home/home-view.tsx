import { useEffect, useMemo, useState } from "react";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import ProjectPicker from "@/components/projects/project-picker";
import { useRuntime } from "@/lib/runtime/store";
import { RuntimeError } from "@/lib/runtime/client";
import { useCachedResource, usageCacheFor } from "@/lib/usage-cache";
import { toOpsViewModel } from "./ops-model";
import { OpsDashboard } from "./ops-dashboard";
import { useOpsStats } from "./use-ops-stats";
import type { OpsRange } from "./ops-model";
import "./home.css";

function LoadingDashboard() {
  return <div className="grid gap-10" aria-label="Loading operations dashboard" aria-busy="true">
    <div className="flex items-center justify-between"><Skeleton className="h-8 w-40" /><Skeleton className="h-8 w-44" /></div>
    <div className="grid grid-cols-2 gap-2 @[700px]:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
    <div className="grid gap-8 @[860px]:grid-cols-[1.7fr_1fr]"><Skeleton className="h-80 rounded-2xl" /><Skeleton className="h-80 rounded-2xl" /></div>
    <div className="grid gap-8 @[860px]:grid-cols-[1.7fr_1fr]"><Skeleton className="h-72 rounded-2xl" /><Skeleton className="h-72 rounded-2xl" /></div>
  </div>;
}

export default function HomeView() {
  const { client, sessions, projects, projectsLoading, focusOnCanvas, navigate, activeProjectId, activeWorkspaceId } = useRuntime();
  const [range, setRange] = useState<OpsRange>("7d");
  const [projectId, setProjectId] = useState<string | null>(null);
  const stats = useOpsStats(client, range, projectId);
  const usageResource = useMemo(() => client ? usageCacheFor(client).usage : null, [client]);
  const usage = useCachedResource(usageResource);

  useEffect(() => { if (usageResource && !usageResource.isFresh()) void usageResource.load().catch(() => undefined); }, [usageResource]);

  const vm = useMemo(() => stats.data ? toOpsViewModel(stats.data, sessions, projects, range, usage.data) : null, [stats.data, sessions, projects, range, usage.data]);
  const projectPicker = <ProjectPicker
    projects={projects}
    selectedProjectId={projectId}
    selectedWorkspaceId={projectId === activeProjectId ? activeWorkspaceId : null}
    disabled={projectsLoading}
    allLabel="All projects"
    onSelectAll={() => setProjectId(null)}
    onSelect={(project) => setProjectId(project.id)}
    hideAdd
    onAddProject={() => undefined}
    className="text-muted-foreground"
  />;

  return <div className="home-root absolute inset-0 overflow-y-auto">
    <div aria-hidden="true" className="home-backdrop" />
    <div className="home-page @container relative mx-auto flex min-h-full w-full max-w-[1040px] flex-col px-6 pt-[clamp(28px,6vh,64px)] pb-12 sm:px-10">
      {vm ? <OpsDashboard
        data={vm}
        range={range}
        onRangeChange={setRange}
        projectPicker={projectPicker}
        refreshError={stats.error ? "refresh failed" : null}
        onRetry={stats.retry}
        onOpenInbox={() => navigate("plugin", "waha/inbox")}
        onOpenAgent={(session) => focusOnCanvas(session)}
      /> : stats.loading ? <LoadingDashboard /> : <section className="home-card rounded-2xl border px-5 py-6" role="alert">
        <div className="flex items-start gap-3">
          <IconAlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 flex-1">
            <h1 className="font-medium">{stats.outdated ? "Update the runtime to see operations data" : "Could not load operations data"}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{stats.outdated ? "This runtime does not support the operations stats API yet. Update it, then retry." : stats.error instanceof RuntimeError ? stats.error.message : "The runtime could not return operations stats. Check the connection and retry."}</p>
            <Button variant="outline" size="sm" className="mt-4" onClick={stats.retry}><IconRefresh />Retry</Button>
          </div>
        </div>
      </section>}
    </div>
  </div>;
}
