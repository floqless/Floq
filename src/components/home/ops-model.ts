import type { OpsStats, ProviderUsage, ProvidersUsage, SessionSummary } from "@/lib/runtime/types";
type OpsProvider = "claude" | "codex" | "opencode" | "antigravity";
export type OpsRange = OpsStats["range"];

const providers: OpsProvider[] = ["claude", "codex", "opencode", "antigravity"];
export const formatCompact = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k` : String(n);
export const formatUsd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 });
export function deltaPercent(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return Math.round((current - previous) / previous * 100);
}

export function pickLowestHeadroom(usage: ProvidersUsage | null | undefined): { remaining: number; detail: string } | null {
  let lowest: { remaining: number; detail: string } | null = null;
  for (const provider of ["claude", "codex", "antigravity"] as const) {
    const item = usage?.[provider];
    if (!item?.connected) continue;
    for (const window of item.windows) {
      const remaining = Math.max(0, Math.min(100, 100 - window.usedPercent));
      if (!lowest || remaining < lowest.remaining) {
        const reset = window.resetsAt ? new Date(window.resetsAt) : null;
        const resetLabel = reset && Number.isFinite(reset.getTime()) ? ` · resets ${reset.toLocaleDateString("en-US", { weekday: "short" })}` : "";
        lowest = { remaining, detail: `${provider === "antigravity" ? "Antigravity" : provider === "claude" ? "Claude" : "Codex"} ${window.label}${resetLabel}` };
      }
    }
  }
  return lowest;
}

export function shapeSeries(series: OpsStats["series"], metric: "tokens" | "cost", bucket: OpsStats["bucket"]) {
  return series.map((entry) => {
    const date = new Date(entry.t);
    const day = Number.isFinite(date.getTime()) ? bucket === "hour" ? date.toLocaleTimeString("en-US", { hour: "numeric" }) : date.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
    return { day, ...Object.fromEntries(providers.map((provider) => [provider, metric === "tokens" ? entry.byProvider[provider]?.tokens ?? 0 : entry.byProvider[provider]?.costUsd ?? 0])) };
  });
}

const stateInfo: Record<string, { text: string; className: string }> = {
  running: { text: "Running", className: "text-emerald-700 dark:text-emerald-400" },
  starting: { text: "Starting", className: "text-amber-700 dark:text-amber-400" },
  sleeping: { text: "Sleeping", className: "text-muted-foreground" },
  exited: { text: "Exited", className: "text-muted-foreground" },
  failed: { text: "Failed", className: "text-destructive" },
};
const median = (a: number | null, b: number | null) => a == null ? b : b == null ? a : Math.round((a + b) / 2);
const duration = (seconds: number | null) => seconds == null ? "—" : seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;

export function usageRows(usage: ProvidersUsage | null | undefined) {
  return (["claude", "codex", "antigravity"] as const).flatMap((provider) => {
    const item: ProviderUsage | null | undefined = usage?.[provider];
    if (!item?.connected || !item.windows.length) return [];
    return [{ provider, note: item.accountLabel ?? "", rows: item.windows.map((w) => ({ label: w.label, used: w.usedPercent, window: w.resetsAt ? `resets ${new Date(w.resetsAt).toLocaleDateString("en-US", { weekday: "short" })}` : w.id })) }];
  });
}

export function toOpsViewModel(stats: OpsStats, sessions: SessionSummary[], projects: Array<{ id: string; displayName?: string | null; name: string }>, range: OpsRange, usage?: ProvidersUsage | null) {
  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.displayName || projects.find((p) => p.id === id)?.name || id || "Unknown project";
  const rows = stats.topSessions.flatMap((item) => {
    const session = sessions.find((s) => s.id === item.sessionId);
    if (!session) return [];
    const state = stateInfo[session.state] ?? stateInfo.exited;
    return [{ session, project: projectName(item.projectId), stateText: state.text, stateClass: state.className, tokens: item.totalTokens, cost: item.estCostUsd, turns: item.turns }];
  });
  const toolCalls = stats.tools.reduce((sum, tool) => sum + tool.calls, 0);
  const toolErrors = stats.tools.reduce((sum, tool) => sum + tool.errors, 0);
  const pending = stats.ops.decisions.pending + stats.ops.approvals.pending;
  const waitParts = [stats.ops.decisions.pending ? `${stats.ops.decisions.pending} ${stats.ops.decisions.pending === 1 ? "decision" : "decisions"}` : "", stats.ops.approvals.pending ? `${stats.ops.approvals.pending} ${stats.ops.approvals.pending === 1 ? "approval" : "approvals"}` : ""].filter(Boolean);
  const headroom = pickLowestHeadroom(usage);
  const maxModel = Math.max(0, ...stats.byModel.map((m) => m.totalTokens));
  const maxProject = Math.max(0, ...stats.byProject.map((p) => p.totalTokens));
  const maxTool = Math.max(0, ...stats.tools.map((t) => t.calls));
  return {
    range,
    totals: { tokens: stats.totals.totalTokens, tokensDelta: deltaPercent(stats.totals.totalTokens, stats.previous.totalTokens), cost: stats.totals.estCostUsd, costDelta: deltaPercent(stats.totals.estCostUsd, stats.previous.estCostUsd), cacheHit: stats.totals.cacheHitRate, cacheSaved: stats.totals.cacheSavingsUsd, active: stats.ops.agents.running + stats.ops.agents.starting, agents: stats.ops.agents.total, subagents: stats.ops.subagents.awake, waiting: pending, waitingDetail: waitParts.join(" · ") || "No pending decisions or approvals", headroom: headroom?.remaining ?? null, headroomDetail: headroom?.detail ?? "Usage unavailable" },
    series: { statsSeries: stats.series, bucket: stats.bucket }, windows: usageRows(usage), topAgents: rows,
    ops: [
      { label: `${stats.ops.agents.running} running · ${stats.ops.agents.sleeping} sleeping`, value: String(stats.ops.agents.running + stats.ops.agents.sleeping), tone: "" },
      { label: "Failed in range", value: String(stats.ops.failedInRange), tone: stats.ops.failedInRange ? "bad" : "" },
      { label: "Median answer time", value: duration(median(stats.ops.decisions.medianAnswerSeconds, stats.ops.approvals.medianAnswerSeconds)), tone: "" },
      { label: `Tool calls · ${toolCalls ? (toolErrors / toolCalls * 100).toFixed(1) : "0.0"}% errors`, value: toolCalls.toLocaleString(), tone: "" },
    ],
    events: [
      { kind: "ok", text: `${stats.ops.createdInRange} agents created in range`, at: "" },
      { kind: "ok", text: `${stats.ops.decisions.answeredInRange} decisions answered`, at: "" },
      { kind: "ok", text: `Approvals: ${stats.ops.approvals.grantedInRange} granted · ${stats.ops.approvals.deniedInRange} denied`, at: "" },
      ...(stats.ops.accountSwitches === null ? [] : [{ kind: "ok" as const, text: `${stats.ops.accountSwitches} account switches`, at: "" }]),
    ],
    models: stats.byModel.map((m) => ({ provider: m.provider, model: m.model, tokens: m.totalTokens, cost: m.estCostUsd, pct: maxModel ? m.totalTokens / maxModel * 100 : 0 })),
    projects: stats.byProject.map((p) => ({ name: p.projectName, tokens: p.totalTokens, cost: p.estCostUsd, pct: maxProject ? p.totalTokens / maxProject * 100 : 0 })),
    tools: stats.tools.map((t) => ({ name: t.name, calls: t.calls, err: t.calls ? t.errors / t.calls * 100 : 0, pct: maxTool ? t.calls / maxTool * 100 : 0 })),
    coverageProviders: stats.coverage.providersWithoutTokenData, empty: stats.totals.totalTokens === 0 && stats.totals.estCostUsd === 0 && stats.totals.sessionsActive === 0 && stats.totals.turns === 0,
  };
}
