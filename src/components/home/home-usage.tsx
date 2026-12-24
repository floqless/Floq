import { useMemo } from "react";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import ProjectPicker from "@/components/projects/project-picker";
import { useProvidersUsage } from "@/hooks/use-providers-usage";
import { useRuntime } from "@/lib/runtime/store";
import { RuntimeError } from "@/lib/runtime/client";
import { toOpsViewModel, type OpsRange } from "./ops-model";
import { OpsDashboard } from "./ops-dashboard";
import { LoadingDashboard } from "./usage-loading";
import { useOpsStats } from "./use-ops-stats";

export interface UsageFilters { range: OpsRange; projectId: string | null; metric: "tokens" | "cost" }

/** Statistics. Loaded with its chart library, and polling, only while the tab is open. */
export default function HomeUsage({ filters, onFilters, onOpenNow }: { filters: UsageFilters; onFilters: (next: UsageFilters) => void; onOpenNow: () => void }) {
  const { client, sessions, projects, projectsLoading, focusOnCanvas, activeProjectId, activeWorkspaceId } = useRuntime();
  const { range, projectId, metric } = filters;
  const stats = useOpsStats(client, range, projectId);
  const { usage } = useProvidersUsage();
  const vm = useMemo(() => stats.data ? toOpsViewModel(stats.data, sessions, projects, range, usage) : null, [stats.data, sessions, projects, range, usage]);
  const projectPicker = <ProjectPicker
    projects={projects}
    selectedProjectId={projectId}
    selectedWorkspaceId={projectId === activeProjectId ? activeWorkspaceId : null}
    disabled={projectsLoading}
    allLabel="All projects"
    onSelectAll={() => onFilters({ ...filters, projectId: null })}
    onSelect={(project) => onFilters({ ...filters, projectId: project.id })}
    hideAdd
    onAddProject={() => undefined}
    className="text-muted-foreground"
  />;

  if (vm) return <OpsDashboard
    data={vm}
    range={range}
    onRangeChange={(next) => onFilters({ ...filters, range: next })}
    metric={metric}
    onMetricChange={(next) => onFilters({ ...filters, metric: next })}
    projectPicker={projectPicker}
    refreshError={stats.error ? "refresh failed" : null}
    onRetry={stats.retry}
    onOpenNow={onOpenNow}
    onOpenAgent={(session) => focusOnCanvas(session)}
  />;
  if (!stats.error) return <LoadingDashboard />;
  return <section className="home-card rounded-2xl border px-5 py-6" role="alert">
    <div className="flex items-start gap-3">
      <IconAlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="min-w-0 flex-1">
        <h2 className="font-medium">{stats.outdated ? "Update the runtime to see operations data" : "Could not load operations data"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{stats.outdated ? "This runtime does not support the operations stats API yet. Update it, then retry." : stats.error instanceof RuntimeError ? stats.error.message : "The runtime could not return operations stats. Check the connection and retry."}</p>
        <Button variant="outline" size="sm" className="mt-4" disabled={stats.loading} onClick={stats.retry}><IconRefresh aria-hidden="true" />Retry</Button>
      </div>
    </div>
  </section>;
}
