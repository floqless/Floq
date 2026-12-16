import { useEffect, useRef, useState } from "react";
import { IconRefresh } from "@tabler/icons-react";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "cn";
import IconBrandAntigravity from "@/components/ui/brand/IconBrandAntigravity";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RuntimeError } from "@/lib/runtime/client";
import { useProvidersUsage } from "@/hooks/use-providers-usage";
import { useRuntime } from "@/lib/runtime/store";
import { useCachedResource, usageCacheFor } from "@/lib/usage-cache";
import {
    USAGE_ERROR_TEXT,
    USAGE_PROVIDERS,
    clampPercent,
    formatCompactDuration,
    formatRemainingDuration,
    formatResetTime,
    formatUsagePercent,
    groupUsageAccountsByProvider,
    isUsageStale,
    mostConstrainingWindow,
    usageTone,
    windowTag,
} from "@/lib/provider-usage";
import type { UsageProviderId, ProvidersUsage, ProviderUsageAccount, UsageWindow } from "@/lib/runtime/types";

const NAME: Record<UsageProviderId, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** neutral < 70%, amber 70-90%, red >= 90%. */
function tone(percent: number) {
    const level = usageTone(percent);
    if (level === "critical") return { bar: "bg-red-500", text: "text-red-600 dark:text-red-400" };
    if (level === "warning") return { bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" };
    return { bar: "bg-foreground/50", text: "" };
}

export const mostConstraining = mostConstrainingWindow;

function tooltip(id: UsageProviderId, window: UsageWindow): string {
    const left = formatRemainingDuration(window.resetsAt);
    return `${NAME[id]} · ${window.label} ${formatUsagePercent(window.usedPercent)}${left ? ` · resets in ${left}` : ""}`;
}

function BrandIcon({ id, size = 12 }: { id: UsageProviderId; size?: number }) {
    if (id === "claude") return <IconBrandClaude size={size} className="shrink-0" />;
    if (id === "antigravity") return <IconBrandAntigravity size={size} className="shrink-0" />;
    return <IconBrandCodex size={size} className="shrink-0" />;
}

function WindowRow({ window }: { window: UsageWindow }) {
    const percent = clampPercent(window.usedPercent);
    const { bar, text } = tone(percent);
    const reset = formatResetTime(window);
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
                <span className="font-medium">{window.label}</span>
                <span className={cn("text-[11px] text-muted-foreground tabular-nums", text)}>{formatUsagePercent(percent)} used</span>
            </div>
            <div
                role="progressbar"
                aria-valuenow={Math.round(percent)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${window.label} usage`}
                className="h-1.5 overflow-hidden rounded-full bg-muted"
            >
                <div className={cn("h-full rounded-full transition-[width]", bar)} style={{ width: `${percent}%` }} />
            </div>
            {window.detail && <p className="text-[10px] text-muted-foreground tabular-nums">{window.detail}</p>}
            {reset && <p className="text-[10px] text-muted-foreground tabular-nums">{reset}</p>}
        </div>
    );
}

/** Footer items: one per connected provider. Hidden when signed out or the runtime has no usage endpoint. */
export function UsageMeters() {
    const { client } = useRuntime();
    const { usage, unsupported, isRefreshing, refresh } = useProvidersUsage();
    const accountsResource = client ? usageCacheFor(client).accounts : null;
    const cachedAccounts = useCachedResource(accountsResource).data?.accounts ?? null;
    if (!client || !accountsResource || unsupported || !usage) return null;
    return <UsageMetersView usage={usage} isRefreshing={isRefreshing} refresh={refresh} cachedAccounts={cachedAccounts} fetchAccounts={(force) => accountsResource.load(force)} />;
}

export function UsageMetersView({ usage, isRefreshing, refresh, fetchAccounts, cachedAccounts = null }: { usage: ProvidersUsage; isRefreshing: boolean; refresh: () => Promise<void>; fetchAccounts: (force?: boolean) => Promise<{ accounts: ProviderUsageAccount[] }>; cachedAccounts?: ProviderUsageAccount[] | null }) {
    const [open, setOpen] = useState(false);
    const [focused, setFocused] = useState<UsageProviderId>("claude");
    const [accounts, setAccounts] = useState<ProviderUsageAccount[] | null>(cachedAccounts);
    // Another screen (LLM Providers) refreshed the shared cache: show its reading here too.
    useEffect(() => { if (cachedAccounts) setAccounts(cachedAccounts); }, [cachedAccounts]);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [legacyFallback, setLegacyFallback] = useState(false);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const requestRef = useRef(0);
    const load = async (force = false) => {
        const request = ++requestRef.current;
        setLoading(true);
        setLoadError(null);
        try {
            const result = await fetchAccounts(force);
            if (request === requestRef.current) {
                setAccounts(result.accounts);
                setLegacyFallback(false);
            }
        } catch (error) {
            if (error instanceof RuntimeError && (error.status === 404 || error.status === 405)) {
                if (request === requestRef.current) {
                    setAccounts((Object.keys(usage) as UsageProviderId[]).flatMap((provider) => {
                        const data = usage[provider];
                        return data?.connected ? [{ provider, id: provider, label: data.accountLabel ?? `${NAME[provider]} account`, plan: data.plan ?? null, active: true, state: "connected" as const, windows: data.windows, fetchedAt: data.fetchedAt ?? null, error: data.error }] : [];
                    }));
                    setLegacyFallback(true);
                }
            } else {
                if (request === requestRef.current) setLoadError(error instanceof Error ? error.message : "Could not load account usage.");
            }
        } finally {
            if (request === requestRef.current) setLoading(false);
        }
    };
    const openFor = (provider: UsageProviderId, trigger: HTMLButtonElement) => {
        triggerRef.current = trigger;
        setFocused(provider);
        setOpen(true);
        void load();
    };

    const stamps = USAGE_PROVIDERS
        .map((id) => usage[id]?.fetchedAt)
        .filter((v): v is string => Boolean(v))
        .map((v) => new Date(v).getTime());
    const updated = stamps.length > 0 ? formatDistanceToNowStrict(new Date(Math.max(...stamps)), { addSuffix: true }) : null;
    const grouped = groupUsageAccountsByProvider(accounts ?? []);
    const orderedProviders = [focused, ...USAGE_PROVIDERS.filter((provider) => provider !== focused)];

    return (
        <div className="flex items-center gap-1">
            <Button variant="ghost" size="xs"
                type="button"
                title={"Refresh usage" + (updated ? " · updated " + updated : "")}
                aria-label="Refresh usage"
                disabled={isRefreshing}
                onClick={() => void refresh()}
                className="-ml-2 px-2 text-muted-foreground"
            >
                <IconRefresh size={12} stroke={1.5} aria-hidden="true" className={cn(isRefreshing && "animate-spin motion-reduce:animate-none [.floq-reduced-motion_&]:animate-none")} />
            </Button>
            {USAGE_PROVIDERS.map((id) => {
                const data = usage[id];
                if (!data?.connected) return null;
                const top = mostConstraining(data.windows);
                const percent = top ? clampPercent(top.usedPercent) : null;
                const { bar, text } = tone(percent ?? 0);
                const compactReset = top ? formatCompactDuration(top.resetsAt) : null;
                return <Button key={id} variant="ghost" size="xs" type="button" title={top ? tooltip(id, top) : data.error ? `${NAME[id]} usage unavailable: ${data.error}` : NAME[id] + " usage"} aria-label={`Show ${NAME[id]} usage details`} onClick={(event) => openFor(id, event.currentTarget)} className="gap-1.5 px-2 text-[11px] leading-none text-muted-foreground tabular-nums">
                    <BrandIcon id={id} />
                    <span className="h-1 w-10 shrink-0 self-center overflow-hidden rounded-full bg-foreground/10"><span className={cn("block h-full rounded-full transition-[width]", bar)} style={{ width: `${percent ?? 0}%` }} /></span>
                    <span className={cn("leading-none", text)}>{percent === null ? "—" : formatUsagePercent(percent)}</span>
                    {!top && data.error && <span className="leading-none text-muted-foreground/80">unavailable</span>}
                    {top && <span className="leading-none text-muted-foreground/80">{windowTag(top)}{compactReset ? " · " + compactReset : ""}</span>}
                </Button>;
            })}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus(); }} className="max-h-[85vh] w-[min(94vw,42rem)] max-w-2xl gap-0 overflow-hidden p-0 sm:max-w-2xl">
                    <DialogHeader className="border-b px-5 py-4 pr-12">
                        <DialogTitle>Account usage</DialogTitle>
                        <DialogDescription>Usage limits across connected accounts.</DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[65vh] overflow-y-auto overscroll-contain px-5 py-4">
                        {loading && accounts === null ? <div role="status" aria-label="Loading account usage" className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div> : loadError && accounts === null ? <div className="flex items-center justify-between gap-3 py-5 text-sm"><span className="text-muted-foreground">{loadError}</span><Button size="sm" variant="outline" onClick={() => void load(true)}>Retry</Button></div> : <div className="space-y-5">
                            {legacyFallback && <p className="rounded-lg bg-muted/60 px-3 py-2 text-[11px] text-muted-foreground">This runtime only reports usage for active accounts.</p>}
                            {loadError && <p role="alert" className="text-[11px] text-muted-foreground">Refresh failed: {loadError}</p>}
                            {orderedProviders.map((provider) => {
                                const providerAccounts = grouped[provider];
                                if (provider === "antigravity" && providerAccounts.length === 0 && focused !== "antigravity") return null;
                                return <section key={provider} aria-label={`${NAME[provider]} accounts`} className="space-y-2">
                                    <h3 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><BrandIcon id={provider} size={14} />{NAME[provider]}<span className="font-normal">{providerAccounts.length ? `${providerAccounts.length} ${providerAccounts.length === 1 ? "account" : "accounts"}` : "No accounts"}</span></h3>
                                    {providerAccounts.map((account) => <AccountUsageCard key={account.id} account={account} />)}
                                </section>;
                            })}
                        </div>}
                    </div>
                    <div className="flex items-center justify-between border-t px-5 py-2.5">
                        <span className="text-[10px] text-muted-foreground tabular-nums">{accounts?.length ? `${accounts.length} accounts` : ""}</span>
                        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load(true)}><IconRefresh size={14} aria-hidden="true" className={cn("mr-1.5", loading && "animate-spin motion-reduce:animate-none [.floq-reduced-motion_&]:animate-none")} />Refresh</Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function AccountUsageCard({ account }: { account: ProviderUsageAccount }) {
    const stale = isUsageStale(account.fetchedAt);
    return <article className="rounded-xl border bg-card/60 px-3.5 py-3">
        <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-xs font-medium">{account.label}</span>
            {account.plan && <span className="text-[11px] text-muted-foreground">· {account.plan}</span>}
            {account.active ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground">
                    <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                    {account.provider === "codex" ? "Default" : "Active"}
                </span>
            ) : (
                <span className="text-[11px] text-muted-foreground">Standby</span>
            )}
            {account.state === "disconnected" && <span className="text-[11px] font-medium text-destructive">Sign in again</span>}
        </div>
        {account.state === "disconnected" ? <p className="text-[11px] text-muted-foreground">Account is disconnected.</p> : account.windows.length ? <div className="space-y-3">{account.windows.map((window) => <WindowRow key={window.id} window={window} />)}</div> : <p className="text-[11px] text-muted-foreground">{account.error ? USAGE_ERROR_TEXT : "Usage unavailable"}</p>}
        {account.error && account.windows.length > 0 && <p className="mt-2 text-[10px] text-muted-foreground">{USAGE_ERROR_TEXT}</p>}
        <p className="mt-2 text-[10px] text-muted-foreground">{stale ? "Stale · " : ""}{account.fetchedAt ? `Updated ${formatDistanceToNowStrict(new Date(account.fetchedAt), { addSuffix: true })}` : "Not updated yet"}</p>
    </article>;
}
