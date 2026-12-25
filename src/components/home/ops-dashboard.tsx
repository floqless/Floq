import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
    IconAlertTriangle, IconArrowRight, IconChartBar, IconCircleCheck, IconCircleX, IconClockHour4, IconCoin, IconDatabase,
    IconGauge, IconInfoCircle, IconRobot, IconChevronDown, IconFilter,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { PROVIDER_THEMES, providerThemeProps } from "@/lib/provider-theme";
import type { ProviderId, SessionSummary } from "@/lib/runtime/types";
import { cn } from "cn";
import { formatCompact as compact, formatUsd as usd, shapeSeries } from "./ops-model";
import type { OpsRange } from "./ops-model";

const CHART_PROVIDERS = ["claude", "codex", "opencode", "antigravity"] as const;
const chartConfig = Object.fromEntries(CHART_PROVIDERS.map((p) => [p, { label: PROVIDER_LABEL[p as ProviderId] ?? p, theme: { light: PROVIDER_THEMES[p].light.accent, dark: PROVIDER_THEMES[p].dark.accent } }])) as ChartConfig;

function Delta({ value, invert = false }: { value: number | null; invert?: boolean }) {
    if (value === null) return <span className="font-medium text-muted-foreground">—</span>;
    const good = invert ? value < 0 : value > 0;
    return <span className={cn("font-medium tabular-nums", good ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>{value > 0 ? "+" : ""}{value}%</span>;
}

function Kpi({ icon: Icon, label, value, sub, hint, tone, children, onClick }: { icon: typeof IconCoin; label: string; value: React.ReactNode; sub?: React.ReactNode; hint?: string; tone?: "attention"; children?: React.ReactNode; onClick?: () => void }) {
    const Tag = onClick ? "button" : "div";
    return (
        <Tag type={onClick ? "button" : undefined} onClick={onClick} className={cn("home-card flex min-w-0 flex-col gap-1 rounded-2xl border px-3.5 py-3 text-left", tone === "attention" && "border-primary/35")}>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon aria-hidden="true" className="size-3.5" />{label}
                {hint && <Tooltip><TooltipTrigger asChild><IconInfoCircle aria-label={hint} className="size-3.5 opacity-70" /></TooltipTrigger><TooltipContent>{hint}</TooltipContent></Tooltip>}
            </span>
            <span className={cn("text-[22px] font-semibold leading-tight tracking-tight tabular-nums", tone === "attention" && "text-primary")}>{value}</span>
            {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
            {children}
        </Tag>
    );
}

function Meter({ value, provider, tone }: { value: number; provider?: string; tone?: "warn" | "neutral" }) {
    return (
        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.07]" {...(provider ? providerThemeProps(provider) : {})}>
            <span className={cn("block h-full rounded-full", tone === "warn" ? "bg-amber-500" : tone === "neutral" ? "bg-foreground/45" : provider ? "bg-(--provider-accent)" : "bg-primary")} style={{ width: Math.max(2, Math.min(100, value)) + "%" }} />
        </span>
    );
}

function Section({ title, aside, children, className }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <section className={cn("min-w-0", className)}>
            <div className="mb-3 flex h-7 items-center justify-between gap-3"><h2 className="home-caption">{title}</h2>{aside}</div>
            {children}
        </section>
    );
}

function BarList({ rows, emptyLabel = "No data in this range." }: { rows: { label: React.ReactNode; value: string; pct: number; provider?: string; tone?: "warn" | "neutral" }[]; emptyLabel?: string }) {
    return (
        <ul className="home-card grid gap-3 rounded-2xl border px-3.5 py-3">
            {rows.map((r, i) => (
                <li key={i} className="grid gap-1.5">
                    <span className="flex min-w-0 items-center justify-between gap-3 text-[13px]"><span className="flex min-w-0 items-center gap-1.5 truncate">{r.label}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{r.value}</span></span>
                    <Meter value={r.pct} provider={r.provider} tone={r.tone} />
                </li>
            ))}
            {rows.length === 0 && <li className="text-sm text-muted-foreground">{emptyLabel}</li>}
        </ul>
    );
}

export type OpsDashboardData = ReturnType<typeof import("./ops-model").toOpsViewModel>;

export function OpsDashboard({ data, range = "7d", onRangeChange, metric, onMetricChange, projectPicker, refreshError, onRetry, onOpenNow, onOpenAgent }: { data: OpsDashboardData; range?: OpsRange; onRangeChange?: (range: OpsRange) => void; metric: "tokens" | "cost"; onMetricChange: (metric: "tokens" | "cost") => void; projectPicker?: React.ReactNode; refreshError?: string | null; onRetry?: () => void; onOpenNow?: () => void; onOpenAgent?: (s: SessionSummary) => void }) {
    const t = data.totals;
    const maxAgent = Math.max(1, ...data.topAgents.map((a) => a.tokens));
    const series = shapeSeries(data.series.statsSeries, metric, data.series.bucket);
    return (
        <div className="grid gap-10">
            {refreshError && <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-muted-foreground" role="status"><IconInfoCircle className="size-4 shrink-0" />Could not refresh operations data. Showing the last result.<Button variant="ghost" size="sm" className="ml-auto h-7" onClick={onRetry}>Retry</Button></div>}
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="mr-auto text-base font-semibold tracking-tight">Overview</h2>
                <ToggleGroup type="single" variant="outline" size="sm" value={range} onValueChange={(v) => v && onRangeChange?.(v as OpsRange)} aria-label="Range">
                    <ToggleGroupItem value="24h">24h</ToggleGroupItem><ToggleGroupItem value="7d">7 days</ToggleGroupItem><ToggleGroupItem value="30d">30 days</ToggleGroupItem>
                </ToggleGroup>
                {projectPicker ?? <Button variant="ghost" size="sm" className="text-muted-foreground"><IconFilter />All projects<IconChevronDown className="size-3" /></Button>}
            </div>

            <div className="-mt-6 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 @[700px]:grid-cols-[repeat(3,minmax(0,1fr))]">
                <Kpi icon={IconChartBar} label="Tokens" value={compact(t.tokens)} sub={<><Delta value={t.tokensDelta} /> vs previous {range}</>} />
                <Kpi icon={IconCoin} label="Estimated cost" hint="API list-price estimate. Subscription logins are not billed per token." value={usd(t.cost)} sub={<><Delta value={t.costDelta} invert /> · API-equivalent</>} />
                <Kpi icon={IconDatabase} label="Cache hit" value={Math.round(t.cacheHit * 100) + "%"} sub={"Saved about " + usd(t.cacheSaved)}><span className="mt-1"><Meter value={t.cacheHit * 100} /></span></Kpi>
                <Kpi icon={IconRobot} label="Active agents" value={<>{t.active}<span className="text-sm font-normal text-muted-foreground"> of {t.agents}</span></>} sub={t.subagents + " subagents awake"} />
                <Kpi icon={IconClockHour4} label="Questions and approvals" tone={t.waiting ? "attention" : undefined} value={t.waiting} sub={t.waitingDetail} onClick={onOpenNow} />
                <Kpi icon={IconGauge} label="Lowest usage left" value={t.headroom === null ? "—" : t.headroom + "%"} sub={t.headroomDetail}>{t.headroom !== null && <span className="mt-1"><Meter value={100 - t.headroom} tone="warn" /></span>}</Kpi>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-10 @[860px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <Section title="Token consumption" aside={
                    <ToggleGroup type="single" variant="outline" size="sm" value={metric} onValueChange={(v) => v && onMetricChange(v as "tokens" | "cost")} aria-label="Metric">
                        <ToggleGroupItem value="tokens">Tokens</ToggleGroupItem><ToggleGroupItem value="cost">Cost</ToggleGroupItem>
                    </ToggleGroup>}>
                    <div className="home-card rounded-2xl border px-3 pb-2 pt-4">
                        {data.empty ? <div className="grid h-[232px] place-items-center text-sm text-muted-foreground">No token usage in this range.</div> : <ChartContainer config={chartConfig} className="aspect-auto h-[232px] w-full">
                            <BarChart data={series} margin={{ left: -8, right: 4, top: 4 }} barCategoryGap="22%">
                                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                                <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
                                <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => metric === "tokens" ? compact(v) : "$" + v} />
                                <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" formatter={undefined} />} />
                                {CHART_PROVIDERS.map((p, i) => <Bar key={p} dataKey={p} stackId="a" fill={"var(--color-" + p + ")"} radius={i === CHART_PROVIDERS.length - 1 ? [5, 5, 0, 0] : 0} />)}
                            </BarChart>
                        </ChartContainer>}
                        <div className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-1 text-xs text-muted-foreground">
                            {CHART_PROVIDERS.map((p) => <span key={p} className="flex items-center gap-1.5"><ProviderIcon provider={p as ProviderId} className="size-3.5" />{PROVIDER_LABEL[p as ProviderId]}</span>)}
                        </div>
                    </div>
                </Section>

                <Section title="Usage limits" aside={<span className="text-xs text-muted-foreground">Active accounts</span>}>
                    <ul className="home-card grid gap-4 rounded-2xl border px-3.5 py-3">
                        {data.windows.map((w) => (
                            <li key={w.provider} className="grid gap-2">
                                <span className="flex items-center gap-2 text-[13px] font-medium"><ProviderIcon provider={w.provider as ProviderId} className="size-4" />{PROVIDER_LABEL[w.provider as ProviderId]}{w.note && <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{w.note}</span>}</span>
                                {w.rows.map((r) => (
                                    <span key={r.label} className="grid grid-cols-[minmax(0,104px)_minmax(0,1fr)_auto] items-center gap-2.5 pl-6 text-xs text-muted-foreground">
                                        <span className="truncate">{r.label}</span><Meter value={r.used} provider={w.provider} tone={r.used >= 75 ? "warn" : undefined} /><span className="w-10 text-right tabular-nums" title={r.window}>{r.used}%</span>
                                    </span>
                                ))}
                            </li>
                        ))}
                        {data.windows.length === 0 && <li className="py-5 text-center text-sm text-muted-foreground">Usage limits are unavailable.</li>}
                    </ul>
                </Section>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-10 @[860px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <Section title="Top agents" aside={<span className="text-xs text-muted-foreground">By tokens</span>}>
                    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
                        {data.topAgents.map((a) => (
                            <li key={a.session.id} className="min-w-0">
                                <button type="button" onClick={() => onOpenAgent?.(a.session)} className="home-card group grid w-full min-w-0 grid-cols-[32px_minmax(0,1fr)_minmax(64px,120px)_auto] items-center gap-3 rounded-2xl border px-3 py-2.5 text-left">
                                    <AgentAvatar session={a.session} size={32} />
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                        <span className="truncate text-sm font-medium">{a.session.title}</span>
                                        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                            <span className={cn("shrink-0 font-medium", a.stateClass)}>{a.stateText}</span><span aria-hidden="true">·</span><span className="truncate">{a.project}</span><span aria-hidden="true">·</span><span className="shrink-0 tabular-nums">{a.turns} turns</span>
                                        </span>
                                    </span>
                                    <span className="grid gap-1"><span className="text-right text-xs tabular-nums">{compact(a.tokens)}</span><Meter value={a.tokens / maxAgent * 100} provider={a.session.provider} /></span>
                                    <span className="w-16 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{usd(a.cost)}</span>
                                </button>
                            </li>
                        ))}
                        {data.topAgents.length === 0 && <li className="home-card rounded-2xl border px-4 py-5 text-sm text-muted-foreground">No sessions with usage in this range.</li>}
                    </ul>
                </Section>

                <Section title="Operations">
                    <div className="grid gap-2">
                        <div className="grid grid-cols-2 gap-2">
                            {data.ops.map((o) => (
                                <div key={o.label} className="home-card rounded-2xl border px-3.5 py-2.5">
                                    <span className={cn("block text-lg font-semibold tabular-nums", o.tone === "bad" && "text-destructive")}>{o.value}</span>
                                    <span className="text-xs text-muted-foreground">{o.label}</span>
                                </div>
                            ))}
                        </div>
                        <ul className="home-card grid gap-2.5 rounded-2xl border px-3.5 py-3 text-[13px]">
                            {data.events.map((e, i) => {
                                const Icon = e.kind === "warn" ? IconAlertTriangle : e.kind === "bad" ? IconCircleX : IconCircleCheck;
                                return <li key={i} className="flex items-start gap-2"><Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", e.kind === "warn" ? "text-amber-600 dark:text-amber-400" : e.kind === "bad" ? "text-destructive" : "text-emerald-600 dark:text-emerald-400")} /><span className="min-w-0 flex-1">{e.text}</span></li>;
                            })}
                        </ul>
                    </div>
                </Section>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-10 @[860px]:grid-cols-[repeat(3,minmax(0,1fr))]">
                <Section title="By model"><BarList rows={data.models.map((m) => ({ label: <><ProviderIcon provider={m.provider as ProviderId} className="size-3.5 shrink-0" /><span className="truncate font-mono text-xs">{m.model}</span></>, value: compact(m.tokens) + " · " + usd(m.cost), pct: m.pct, provider: m.provider }))} /></Section>
                <Section title="By project"><BarList rows={data.projects.map((p) => ({ label: p.name, value: compact(p.tokens) + " · " + usd(p.cost), pct: p.pct }))} /></Section>
                <Section title="Tools" aside={<span className="text-xs text-muted-foreground">Calls · errors</span>}><BarList rows={data.tools.map((x) => ({ label: <span className="font-mono text-xs">{x.name}</span>, value: x.calls + " · " + x.err + "%", pct: x.pct, tone: x.err >= 4 ? "warn" as const : "neutral" as const }))} /></Section>
            </div>

            <p className="-mt-4 flex items-start gap-2 text-xs text-muted-foreground"><IconInfoCircle aria-hidden="true" className="mt-px size-3.5 shrink-0" />Token counts come from each agent's own transcript. Costs are API list-price estimates; subscription logins are not billed per token. {data.coverageProviders.length ? `${data.coverageProviders.join(", ")} ${data.coverageProviders.length === 1 ? "has" : "have"} no token data.` : "All providers reported token data."}<IconArrowRight className="hidden" /></p>
        </div>
    );
}
