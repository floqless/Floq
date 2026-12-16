import { useRef, useState } from "react";
import { IconRefresh } from "@tabler/icons-react";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "cn";
import IconBrandClaude from "@/components/ui/brand/IconBrandClaude";
import IconBrandCodex from "@/components/ui/brand/IconBrandCodex";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RuntimeError } from "@/lib/runtime/client";
import { useProvidersUsage } from "@/hooks/use-providers-usage";
import { useRuntime } from "@/lib/runtime/store";
import type { UsageProviderId, ProvidersUsage, ProviderUsageAccount, UsageWindow } from "@/lib/runtime/types";

const NAME: Record<UsageProviderId, string> = { claude: "Claude", codex: "Codex" };

/** neutral < 70%, amber 70-90%, red >= 90%. */
function tone(percent: number) {
    if (percent >= 90) return { bar: "bg-red-500", text: "text-red-600 dark:text-red-400" };
    if (percent >= 70) return { bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" };
    return { bar: "bg-foreground/50", text: "" };
}

/** The window that will block you first: highest used %, ties go to the one resetting soonest. */
export function mostConstraining(windows: UsageWindow[]): UsageWindow | null {
    // Extra usage (overage credits) is a spend cap, not a plan window: it never drives the footer percent.
    windows = windows.filter((w) => w.id !== "extra_usage");
    const time = (w: UsageWindow) => (w.resetsAt ? new Date(w.resetsAt).getTime() : Infinity);
    return windows.reduce<UsageWindow | null>((top, w) => {
        if (!top || w.usedPercent > top.usedPercent) return w;
        return w.usedPercent === top.usedPercent && time(w) < time(top) ? w : top;
    }, null);
}

/** Tiny tag for the footer: "5h" for session windows, "w" (or "w·opus") for weekly ones. */
function windowTag(w: UsageWindow): string {
    if (w.id === "extra_usage") return "extra";
    const hours = /(\d+)h/.exec(w.label);
    if (/weekly/i.test(w.label) || /seven_day|secondary/.test(w.id)) {
        const model = /weekly\s*\S\s*(\w+)/i.exec(w.label)?.[1] ?? /seven_day_(\w+)/.exec(w.id)?.[1];
        return model ? "w·" + model.toLowerCase() : "w";
    }
    return hours ? hours[1] + "h" : w.label;
}

/** Compact duration for the footer: "45m", "1h 20m", "3d". */
function compact(iso: string | null): string | null {
    if (!iso) return null;
    const ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms)) return null;
    if (ms <= 0) return "now";
    const minutes = Math.round(ms / 60_000);
    const days = Math.floor(minutes / 1440);
    if (days > 0) return days + "d";
    const hours = Math.floor(minutes / 60);
    return hours > 0 ? hours + "h " + (minutes % 60) + "m" : minutes + "m";
}

/** "2h 10m", or "3d 4h" for longer spans. */
function remaining(iso: string | null): string | null {
    if (!iso) return null;
    const ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms)) return null;
    if (ms <= 0) return "now";
    const minutes = Math.round(ms / 60_000);
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const mins = minutes % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

function resetText(window: UsageWindow): string | null {
    const left = remaining(window.resetsAt);
    if (!left || !window.resetsAt) return null;
    const at = new Date(window.resetsAt);
    const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const longSpan = at.getTime() - Date.now() > 86_400_000;
    const when = longSpan ? `${at.toLocaleDateString([], { weekday: "short" })} ${time}` : time;
    return `Resets in ${left} (${when})`;
}

function tooltip(id: UsageProviderId, window: UsageWindow): string {
    const left = remaining(window.resetsAt);
    return `${NAME[id]} · ${window.label} ${Math.round(window.usedPercent)}%${left ? ` · resets in ${left}` : ""}`;
}

function BrandIcon({ id, size = 12 }: { id: UsageProviderId; size?: number }) {
    return id === "claude" ? <IconBrandClaude size={size} className="shrink-0" /> : <IconBrandCodex size={size} className="shrink-0" />;
}

function WindowRow({ window }: { window: UsageWindow }) {
    const percent = Math.max(0, Math.min(100, window.usedPercent));
    const { bar, text } = tone(percent);
    const reset = resetText(window);
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
                <span className="font-medium">{window.label}</span>
                <span className={cn("text-[11px] text-muted-foreground tabular-nums", text)}>{Math.round(percent)}% used</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full transition-all", bar)} style={{ width: `${percent}%` }} />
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
    if (!client || unsupported || !usage) return null;
    return <UsageMetersView usage={usage} isRefreshing={isRefreshing} refresh={refresh} fetchAccounts={() => client.providersUsageAccounts()} />;
}

export function UsageMetersView({ usage, isRefreshing, refresh, fetchAccounts }: { usage: ProvidersUsage; isRefreshing: boolean; refresh: () => Promise<void>; fetchAccounts: () => Promise<{ accounts: ProviderUsageAccount[] }> }) {
    const [open, setOpen] = useState(false);
    const [focused, setFocused] = useState<UsageProviderId>("claude");
    const [accounts, setAccounts] = useState<ProviderUsageAccount[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [legacyFallback, setLegacyFallback] = useState(false);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const requestRef = useRef(0);
    const load = async () => {
        const request = ++requestRef.current;
        setLoading(true);
        setLoadError(null);
        try {
            const result = await fetchAccounts();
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

    const stamps = (["claude", "codex"] as const)
        .map((id) => usage[id]?.fetchedAt)
        .filter((v): v is string => Boolean(v))
        .map((v) => new Date(v).getTime());
    const updated = stamps.length > 0 ? formatDistanceToNowStrict(new Date(Math.max(...stamps)), { addSuffix: true }) : null;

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
                <IconRefresh size={12} stroke={1.5} className={cn(isRefreshing && "animate-spin")} />
            </Button>
            {(["claude", "codex"] as const).map((id) => {
                const data = usage[id];
                if (!data?.connected) return null;
                const top = mostConstraining(data.windows);
                const percent = top ? Math.max(0, Math.min(100, top.usedPercent)) : null;
                const { bar, text } = tone(percent ?? 0);
                return <Button key={id} variant="ghost" size="xs" type="button" title={top ? tooltip(id, top) : data.error ? `${NAME[id]} usage unavailable: ${data.error}` : NAME[id] + " usage"} aria-label={`Show ${NAME[id]} usage details`} onClick={(event) => openFor(id, event.currentTarget)} className="gap-1.5 px-2 text-[11px] leading-none text-muted-foreground tabular-nums">
                    <BrandIcon id={id} />
                    <span className="h-1 w-10 shrink-0 self-center overflow-hidden rounded-full bg-foreground/10"><span className={cn("block h-full rounded-full transition-all", bar)} style={{ width: `${percent ?? 0}%` }} /></span>
                    <span className={cn("leading-none", text)}>{percent === null ? "—" : `${Math.round(percent)}%`}</span>
                    {!top && data.error && <span className="leading-none text-muted-foreground/80">unavailable</span>}
                    {top && <span className="leading-none text-muted-foreground/80">{windowTag(top)}{compact(top.resetsAt) ? " · " + compact(top.resetsAt) : ""}</span>}
                </Button>;
            })}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus(); }} className="max-h-[85vh] w-[min(94vw,42rem)] max-w-2xl gap-0 overflow-hidden p-0 sm:max-w-2xl">
                    <DialogHeader className="border-b px-5 py-4 pr-12">
                        <DialogTitle>Account usage</DialogTitle>
                        <DialogDescription>Usage limits across connected Claude and Codex accounts.</DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[65vh] overflow-y-auto px-5 py-4">
                        {loading && accounts === null ? <div role="status" aria-label="Loading account usage" className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div> : loadError && accounts === null ? <div className="flex items-center justify-between gap-3 py-5 text-sm"><span className="text-muted-foreground">{loadError}</span><Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div> : <div className="space-y-5">
                            {legacyFallback && <p className="rounded-lg bg-muted/60 px-3 py-2 text-[11px] text-muted-foreground">This runtime only reports usage for active accounts.</p>}
                            {loadError && <p role="alert" className="text-[11px] text-muted-foreground">Refresh failed: {loadError}</p>}
                            {([focused, focused === "claude" ? "codex" : "claude"] as const).map((provider) => {
                                const providerAccounts = (accounts ?? []).filter((account) => account.provider === provider);
                                return <section key={provider} aria-label={`${NAME[provider]} accounts`} className="space-y-2">
                                    <h3 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><BrandIcon id={provider} size={14} />{NAME[provider]}<span className="font-normal">{providerAccounts.length ? `${providerAccounts.length} ${providerAccounts.length === 1 ? "account" : "accounts"}` : "No accounts"}</span></h3>
                                    {providerAccounts.map((account) => <AccountUsageCard key={account.id} account={account} />)}
                                </section>;
                            })}
                        </div>}
                    </div>
                    <div className="flex items-center justify-between border-t px-5 py-2.5">
                        <span className="text-[10px] text-muted-foreground">{accounts?.length ? `${accounts.length} accounts` : ""}</span>
                        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}><IconRefresh size={14} className={cn("mr-1.5", loading && "animate-spin")} />Refresh</Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function AccountUsageCard({ account }: { account: ProviderUsageAccount }) {
    const stale = account.fetchedAt && Date.now() - new Date(account.fetchedAt).getTime() > 5 * 60_000;
    return <article className="rounded-xl border bg-card/60 px-3.5 py-3">
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium">{account.label}</span>
            {account.plan && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground">{account.plan}</span>}
            <span className="rounded-md border px-1.5 py-0.5 text-[10px] text-muted-foreground">{account.active ? account.provider === "codex" ? "Default" : "Active" : "Standby"}</span>
            {account.state === "disconnected" && <span className="text-[10px] text-muted-foreground">Disconnected</span>}
        </div>
        {account.state === "disconnected" ? <p className="text-[11px] text-muted-foreground">Account is disconnected.</p> : account.windows.length ? <div className="space-y-3">{account.windows.map((window) => <WindowRow key={window.id} window={window} />)}</div> : <p className="text-[11px] text-muted-foreground">{account.error ?? "Usage unavailable"}</p>}
        {account.error && account.windows.length > 0 && <p className="mt-2 text-[10px] text-muted-foreground">{account.error}</p>}
        <p className="mt-2 text-[10px] text-muted-foreground">{stale ? "Stale · " : ""}{account.fetchedAt ? `Updated ${formatDistanceToNowStrict(new Date(account.fetchedAt), { addSuffix: true })}` : "Not updated yet"}</p>
    </article>;
}
