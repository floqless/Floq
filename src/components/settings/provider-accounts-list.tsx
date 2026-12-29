import { useState, type ReactNode } from "react";
import { IconArrowDown, IconArrowUp, IconGripVertical, IconRefresh, IconTrash } from "@/components/icons";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
    USAGE_ERROR_TEXT,
    clampPercent,
    formatResetTime,
    formatUsagePercent,
    isUsageStale,
    reorderItems,
    usageTone,
    type MergedProviderAccount,
} from "@/lib/provider-usage";
import { SettingRow, SettingsGroup } from "./ui";

const TONE_BAR: Record<ReturnType<typeof usageTone>, string> = {
    normal: "bg-foreground/60",
    warning: "bg-amber-500",
    critical: "bg-red-500",
};

const TONE_TEXT: Record<ReturnType<typeof usageTone>, string> = {
    normal: "text-muted-foreground",
    warning: "text-amber-600 dark:text-amber-400",
    critical: "text-red-600 dark:text-red-400",
};

interface ProviderAccountsListProps {
    provider: "claude" | "codex" | "antigravity";
    providerLabel: string;
    accounts: MergedProviderAccount[];
    usageLoading: boolean;
    usageUnsupported: boolean;
    installed: boolean;
    statusReady: boolean;
    busyKey: string | null;
    onRefreshUsage: () => void;
    onSetActive?: (id: string) => void;
    onRename?: (id: string, label: string) => void;
    onReorder?: (orderedIds: string[]) => void;
    onRelogin: (account: MergedProviderAccount) => void;
    onRequestRemove: (account: MergedProviderAccount) => void;
    onAddAccount?: () => void;
    /** Inline fallback controls rendered inside the same unified SettingsGroup. */
    children?: ReactNode;
}

export function ProviderAccountsList({
    provider,
    providerLabel,
    accounts,
    usageLoading,
    usageUnsupported,
    installed,
    statusReady,
    busyKey,
    onRefreshUsage,
    onSetActive,
    onRename,
    onReorder,
    onRelogin,
    onRequestRemove,
    onAddAccount,
    children,
}: ProviderAccountsListProps) {
    const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dragOverId, setDragOverId] = useState<string | null>(null);
    const [announcement, setAnnouncement] = useState("");

    const canReorder = Boolean(onReorder) && accounts.length > 1;
    const sectionTitle = provider === "antigravity" ? "Accounts & usage" : "Accounts & usage-limit fallback";

    function moveAccount(fromIndex: number, toIndex: number) {
        if (!onReorder || fromIndex === toIndex || toIndex < 0 || toIndex >= accounts.length) return;
        const ids = accounts.map((a) => a.id);
        const nextIds = reorderItems(ids, fromIndex, toIndex);
        const moved = accounts[fromIndex];
        if (moved) {
            setAnnouncement(`Moved ${moved.label} to position ${toIndex + 1} of ${accounts.length}`);
        }
        onReorder(nextIds);
    }

    return (
        <section className="flex flex-col gap-2" aria-label={`${providerLabel} ${sectionTitle.toLowerCase()}`}>
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{sectionTitle}</h3>
                {accounts.length > 0 && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        disabled={usageLoading}
                        onClick={onRefreshUsage}
                    >
                        <IconRefresh
                            aria-hidden="true"
                            className={cn(
                                "size-3.5",
                                usageLoading && "animate-spin motion-reduce:animate-none [.floq-reduced-motion_&]:animate-none",
                            )}
                        />
                        Refresh usage
                    </Button>
                )}
            </div>
            <p className="sr-only" role="status" aria-live="polite">
                {announcement}
            </p>
            <SettingsGroup>
                {accounts.length === 0 ? (
                    <div className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-xs text-muted-foreground">
                            {installed ? `No ${providerLabel} accounts linked yet.` : `${providerLabel} is unavailable on this runtime.`}
                        </p>
                        {installed && onAddAccount && (
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={!statusReady || busyKey !== null}
                                onClick={onAddAccount}
                            >
                                {provider === "antigravity" ? "Sign in with Google" : "Connect"}
                            </Button>
                        )}
                    </div>
                ) : (
                    <>
                        {canReorder && (
                            <p className="px-4 py-2.5 text-xs leading-relaxed text-muted-foreground">
                                {provider === "claude"
                                    ? "Agents use #1 first. Drag or use the arrows to set the fallback order when a limit is hit."
                                    : "Fallback tries connected accounts in this order when the active login hits a limit."}
                            </p>
                        )}
                        <div className="flex flex-col divide-y divide-border" role="list" aria-label={`${providerLabel} accounts in fallback order`}>
                            {accounts.map((account, index) => {
                                const rowBusy = busyKey === `${provider}:${account.id}`;
                                const stale = isUsageStale(account.fetchedAt);
                                const isDragging = draggingId === account.id;
                                const isDropTarget = dragOverId === account.id && draggingId !== account.id;
                                const rowDraggable = canReorder && editing?.id !== account.id && busyKey === null;

                                return (
                                    <div
                                        key={account.id}
                                        role="listitem"
                                        draggable={rowDraggable}
                                        onDragStart={(event) => {
                                            if (!rowDraggable) return;
                                            event.dataTransfer.effectAllowed = "move";
                                            event.dataTransfer.setData("text/plain", account.id);
                                            setDraggingId(account.id);
                                        }}
                                        onDragOver={(event) => {
                                            if (!draggingId || draggingId === account.id) return;
                                            event.preventDefault();
                                            event.dataTransfer.dropEffect = "move";
                                            if (dragOverId !== account.id) setDragOverId(account.id);
                                        }}
                                        onDragLeave={(event) => {
                                            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                                setDragOverId((prev) => (prev === account.id ? null : prev));
                                            }
                                        }}
                                        onDrop={(event) => {
                                            event.preventDefault();
                                            const sourceId = event.dataTransfer.getData("text/plain") || draggingId;
                                            setDraggingId(null);
                                            setDragOverId(null);
                                            if (!sourceId || sourceId === account.id) return;
                                            const fromIndex = accounts.findIndex((a) => a.id === sourceId);
                                            if (fromIndex >= 0) moveAccount(fromIndex, index);
                                        }}
                                        onDragEnd={() => {
                                            setDraggingId(null);
                                            setDragOverId(null);
                                        }}
                                        className={cn(
                                            "flex flex-col gap-2.5 p-4 transition-colors",
                                            isDragging && "opacity-50 select-none",
                                            isDropTarget && "bg-muted/40 ring-1 ring-inset ring-primary/50",
                                        )}
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                                                {canReorder && (
                                                    <div className="flex shrink-0 items-center gap-0.5">
                                                        <button
                                                            type="button"
                                                            className="inline-flex size-6 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 active:cursor-grabbing"
                                                            aria-roledescription="sortable"
                                                            aria-label={`Reorder ${account.label}, position ${index + 1} of ${accounts.length}. Use up and down arrow keys to move.`}
                                                            disabled={busyKey !== null}
                                                            onKeyDown={(event) => {
                                                                if (event.key === "ArrowUp") {
                                                                    event.preventDefault();
                                                                    moveAccount(index, index - 1);
                                                                } else if (event.key === "ArrowDown") {
                                                                    event.preventDefault();
                                                                    moveAccount(index, index + 1);
                                                                }
                                                            }}
                                                        >
                                                            <IconGripVertical aria-hidden="true" className="size-3.5" />
                                                        </button>
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon-xs"
                                                            aria-label={`Move ${account.label} up`}
                                                            disabled={busyKey !== null || index === 0}
                                                            onClick={() => moveAccount(index, index - 1)}
                                                        >
                                                            <IconArrowUp aria-hidden="true" />
                                                        </Button>
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon-xs"
                                                            aria-label={`Move ${account.label} down`}
                                                            disabled={busyKey !== null || index === accounts.length - 1}
                                                            onClick={() => moveAccount(index, index + 1)}
                                                        >
                                                            <IconArrowDown aria-hidden="true" />
                                                        </Button>
                                                        <span className="ml-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                                                            {index + 1}.
                                                        </span>
                                                    </div>
                                                )}

                                                {editing?.id === account.id ? (
                                                    <Input
                                                        aria-label="Account name"
                                                        autoFocus
                                                        autoComplete="off"
                                                        spellCheck={false}
                                                        maxLength={40}
                                                        value={editing.label}
                                                        className="h-7 w-48 max-w-full"
                                                        onChange={(e) => setEditing({ id: account.id, label: e.target.value })}
                                                        onBlur={() => {
                                                            const nextLabel = editing.label.trim();
                                                            setEditing(null);
                                                            if (nextLabel && nextLabel !== account.label) {
                                                                onRename?.(account.id, nextLabel);
                                                            }
                                                        }}
                                                        onKeyDown={(e) => {
                                                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                                            if (e.key === "Escape") setEditing(null);
                                                        }}
                                                    />
                                                ) : account.canRename && onRename ? (
                                                    <button
                                                        type="button"
                                                        className="min-w-0 truncate rounded text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/70"
                                                        title="Rename account"
                                                        onClick={() => setEditing({ id: account.id, label: account.label })}
                                                    >
                                                        {account.label}
                                                    </button>
                                                ) : (
                                                    <span className="min-w-0 truncate text-sm font-medium">{account.label}</span>
                                                )}

                                                {account.plan && (
                                                    <span className="text-xs text-muted-foreground">· {account.plan}</span>
                                                )}

                                                {account.active && (
                                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
                                                        <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                                                        {provider === "codex" ? "Default" : "Active"}
                                                    </span>
                                                )}

                                                {account.state === "disconnected" && (
                                                    <span className="text-xs font-medium text-destructive">Sign in again</span>
                                                )}
                                            </div>

                                            <div className="flex shrink-0 flex-wrap items-center gap-1">
                                                {account.canSetActive && onSetActive && (
                                                    <Button
                                                        type="button"
                                                        variant="secondary"
                                                        size="xs"
                                                        aria-label={`Set ${account.label} active`}
                                                        disabled={busyKey !== null}
                                                        onClick={() => onSetActive(account.id)}
                                                    >
                                                        {rowBusy && <Spinner />}
                                                        Set active
                                                    </Button>
                                                )}
                                                {installed && (
                                                    <Button
                                                        type="button"
                                                        variant={account.state === "disconnected" ? "secondary" : "ghost"}
                                                        size="xs"
                                                        aria-label={`Re-login ${account.label}`}
                                                        disabled={busyKey !== null}
                                                        onClick={() => onRelogin(account)}
                                                    >
                                                        Re-login
                                                    </Button>
                                                )}
                                                {account.canRemove && (
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon-xs"
                                                        aria-label={`Remove ${account.label}`}
                                                        title="Remove"
                                                        className="text-muted-foreground hover:text-destructive"
                                                        disabled={busyKey !== null}
                                                        onClick={() => onRequestRemove(account)}
                                                    >
                                                        {rowBusy ? <Spinner /> : <IconTrash aria-hidden="true" />}
                                                    </Button>
                                                )}
                                            </div>
                                        </div>

                                        <div>
                                            {account.state === "disconnected" ? (
                                                <p className="text-xs text-muted-foreground">Sign in again to load usage.</p>
                                            ) : provider === "antigravity" && !account.active ? (
                                                <p className="text-xs text-muted-foreground">Usage shows for the active account.</p>
                                            ) : usageLoading && account.windows.length === 0 && !account.error ? (
                                                <div className="space-y-1.5" role="status" aria-label={`Loading ${account.label} usage`}>
                                                    <Skeleton className="h-2.5 w-44 max-w-full" />
                                                    <Skeleton className="h-1.5 w-full" />
                                                </div>
                                            ) : account.error && account.windows.length === 0 ? (
                                                <p className="text-xs text-muted-foreground">{USAGE_ERROR_TEXT}</p>
                                            ) : account.windows.length > 0 ? (
                                                <div className="space-y-2">
                                                    <div className="grid gap-2.5 sm:grid-cols-2">
                                                        {account.windows.map((win) => {
                                                            const percent = clampPercent(win.usedPercent);
                                                            const tone = usageTone(percent);
                                                            const reset = formatResetTime(win);
                                                            return (
                                                                <div key={win.id} className="min-w-0 space-y-1">
                                                                    <div className="flex items-baseline justify-between gap-2 text-xs">
                                                                        <span className="min-w-0 truncate text-foreground/90">{win.label}</span>
                                                                        <span className={cn("shrink-0 font-medium tabular-nums", TONE_TEXT[tone])}>
                                                                            {formatUsagePercent(percent)}
                                                                        </span>
                                                                    </div>
                                                                    <div
                                                                        role="progressbar"
                                                                        aria-valuenow={Math.round(percent)}
                                                                        aria-valuemin={0}
                                                                        aria-valuemax={100}
                                                                        aria-label={`${account.label} ${win.label} usage`}
                                                                        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                                                                    >
                                                                        <div
                                                                            className={cn("h-full rounded-full transition-[width]", TONE_BAR[tone])}
                                                                            style={{ width: `${percent}%` }}
                                                                        />
                                                                    </div>
                                                                    {(reset || win.detail) && (
                                                                        <p className="truncate text-[11px] text-muted-foreground tabular-nums">
                                                                            {[win.detail, reset].filter(Boolean).join(" · ")}
                                                                        </p>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                    {account.error && (
                                                        <p className="text-xs text-muted-foreground">{USAGE_ERROR_TEXT}</p>
                                                    )}
                                                    {account.fetchedAt && (
                                                        <p className="text-[11px] text-muted-foreground">
                                                            {stale ? "Stale · " : ""}Updated {formatDistanceToNowStrict(new Date(account.fetchedAt), { addSuffix: true })}
                                                        </p>
                                                    )}
                                                </div>
                                            ) : (
                                                <p className="text-xs text-muted-foreground">
                                                    {usageUnsupported ? "Usage details unavailable on this runtime." : "No usage limits reported."}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}

                {installed && onAddAccount && provider === "claude" && (
                    <SettingRow
                        settingId="accounts-add-claude"
                        label="Add another Claude account"
                        description="Added at the end of the list. Signing in to an account that is already here renews its login."
                    >
                        <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={!statusReady || busyKey !== null}
                            onClick={onAddAccount}
                        >
                            Add account
                        </Button>
                    </SettingRow>
                )}
                {installed && onAddAccount && provider === "codex" && (
                    <SettingRow
                        settingId="accounts-add-codex"
                        label="Link another ChatGPT login"
                        description="Sign in to add an account or renew a linked account."
                    >
                        <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={!statusReady || busyKey !== null}
                            onClick={onAddAccount}
                        >
                            Add account
                        </Button>
                    </SettingRow>
                )}

                {installed && onAddAccount && provider === "antigravity" && accounts.length > 0 && (
                    <SettingRow
                        settingId="accounts-add-antigravity"
                        label="Add another Google account"
                        description="Agents use the active one. Signing in to an account that is already here renews its login."
                    >
                        <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={!statusReady || busyKey !== null}
                            onClick={onAddAccount}
                        >
                            Add account
                        </Button>
                    </SettingRow>
                )}

                {children}
            </SettingsGroup>
        </section>
    );
}
