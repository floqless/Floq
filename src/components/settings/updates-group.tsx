import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { RuntimeError, type RuntimeClient } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { UpdateItem, UpdateLast, UpdateResult, UpdatesStatus, UpdateTarget, WhatsappServerStatus } from "@/lib/runtime/admin-types";
import { formatUpdateLast, markItemInProgress, pollRuntimeUpdate } from "@/lib/runtime/updates-helper";
import { SettingRow, SettingsGroup } from "./ui";
import { useIsAdmin } from "./use-admin";

const LABELS: Record<UpdateTarget, string> = { runtime: "Floq Runtime", claude: "Claude Code", codex: "Codex", whatsapp: "WhatsApp server" };
const RUNTIME_UPDATE_TOAST_ID = "floq-runtime-update";

let activeRuntimePoll: AbortController | null = null;
const runtimePollListeners = new Set<(source: RuntimeClient, status: UpdatesStatus) => void>();

function startRuntimeUpdateWatch(
    client: RuntimeClient,
    ctx: { targetVersion: string | null; previousLastAt: string | null },
) {
    activeRuntimePoll?.abort();
    const controller = new AbortController();
    activeRuntimePoll = controller;

    toast.loading(
        ctx.targetVersion ? `Updating Floq Runtime to ${ctx.targetVersion}...` : "Updating Floq Runtime...",
        {
            id: RUNTIME_UPDATE_TOAST_ID,
            duration: Infinity,
            description: "The runtime is restarting. This can take a few minutes.",
        },
    );

    void pollRuntimeUpdate({
        poll: () => client.checkUpdates(false, { timeoutMs: 10_000 }),
        targetVersion: ctx.targetVersion,
        previousLastAt: ctx.previousLastAt,
        signal: controller.signal,
        onStatus: (next) => {
            for (const listener of runtimePollListeners) listener(client, next);
        },
    }).then((result) => {
        if (activeRuntimePoll === controller) activeRuntimePoll = null;
        if (result.state === "cancelled") return;
        if (result.state === "succeeded") {
            const version = result.version ?? ctx.targetVersion;
            toast.success(version ? `Floq Runtime updated to ${version}` : "Floq Runtime updated", {
                id: RUNTIME_UPDATE_TOAST_ID,
                duration: 6_000,
                description: undefined,
            });
        } else if (result.state === "failed") {
            toast.error("Floq Runtime update failed", {
                id: RUNTIME_UPDATE_TOAST_ID,
                duration: 12_000,
                description: result.message,
            });
        } else {
            toast.warning(
                ctx.targetVersion ? `Floq Runtime is still updating to ${ctx.targetVersion}` : "Floq Runtime is still updating",
                {
                    id: RUNTIME_UPDATE_TOAST_ID,
                    duration: 10_000,
                    description: "Check Settings > Updates and about in a few minutes to see the result.",
                },
            );
        }
    });
}

function formatResult(last: NonNullable<WhatsappServerStatus["autoUpdate"]["last"]>): string {
    const when = new Date(last.at).toLocaleString();
    const move = last.from && last.to ? ` ${last.from} to ${last.to}` : "";
    return `Last update (${when}):${move ? `${move}.` : ""} ${last.rolledBack ? "Rolled back. " : ""}${last.message}`.replace(/\s+/g, " ").trim();
}

function UpdateLastLine({ target, last }: { target: UpdateTarget; last: UpdateLast }) {
    const [open, setOpen] = useState(false);
    const formatted = formatUpdateLast(last);

    if (!formatted.expandableDetail) {
        return (
            <div
                data-slot={`update-last-${target}`}
                data-ok={formatted.ok ? "true" : "false"}
                className={`-mt-1.5 flex items-start gap-2 px-4 pb-3 text-xs leading-relaxed ${formatted.ok ? "text-muted-foreground" : "text-destructive"}`}
            >
                {formatted.ok && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />}
                <div className="min-w-0 flex-1 break-words">
                    <span>{formatted.summary}</span>
                    {formatted.automatic && (
                        <Badge
                            variant="outline"
                            className={`ml-1.5 h-4 px-1.5 align-middle text-[10px] font-normal ${formatted.ok ? "" : "border-destructive/30 text-destructive"}`}
                        >
                            Automatic
                        </Badge>
                    )}
                </div>
            </div>
        );
    }

    return (
        <Collapsible open={open} onOpenChange={setOpen}>
            <div
                data-slot={`update-last-${target}`}
                data-ok="false"
                className="-mt-1.5 px-4 pb-3 text-xs leading-relaxed text-destructive"
            >
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span className="min-w-0 break-words">{formatted.summary}</span>
                    {formatted.automatic && (
                        <Badge variant="outline" className="h-4 border-destructive/30 px-1.5 text-[10px] font-normal text-destructive">
                            Automatic
                        </Badge>
                    )}
                    <CollapsibleTrigger asChild>
                        <button type="button" className="shrink-0 font-medium underline underline-offset-2 hover:opacity-80">
                            {open ? "Hide details" : "Show details"}
                        </button>
                    </CollapsibleTrigger>
                </div>
                <CollapsibleContent>
                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-destructive/20 bg-destructive/5 p-2.5 font-mono text-[11px] leading-relaxed text-destructive">
                        {formatted.expandableDetail}
                    </pre>
                </CollapsibleContent>
            </div>
        </Collapsible>
    );
}

/** Administrator-only: check for and apply updates to the runtime and the bundled agent CLIs. */
export default function UpdatesGroup() {
    const { client } = useRuntime();
    const isAdmin = useIsAdmin();
    const [status, setStatus] = useState<UpdatesStatus | null>(null);
    const [checking, setChecking] = useState(false);
    const [busy, setBusy] = useState<Partial<Record<UpdateTarget, boolean>>>({});
    const [confirm, setConfirm] = useState<UpdateItem | null>(null);
    const [forcing, setForcing] = useState<{ item: UpdateItem; message: string } | null>(null);
    const [wa, setWa] = useState<WhatsappServerStatus | null>(null);
    const [minutes, setMinutes] = useState("");
    const [savingAuto, setSavingAuto] = useState(false);
    const [savingCliAuto, setSavingCliAuto] = useState(false);

    const setTargetBusy = useCallback((target: UpdateTarget, active: boolean) => {
        setBusy((prev) => (active ? { ...prev, [target]: true } : { ...prev, [target]: false }));
    }, []);

    const check = useCallback(
        async (refresh: boolean) => {
            if (!client) return;
            setChecking(true);
            try {
                setStatus(await client.checkUpdates(refresh));
            } catch (e) {
                toast.error("Could not check for updates", { description: errorMessage(e) });
            } finally {
                setChecking(false);
            }
        },
        [client],
    );

    useEffect(() => {
        if (isAdmin) void check(false);
    }, [isAdmin, check]);

    useEffect(() => {
        if (!client) return;
        const onStatus = (source: RuntimeClient, next: UpdatesStatus) => {
            if (source === client) setStatus(next);
        };
        runtimePollListeners.add(onStatus);
        return () => { runtimePollListeners.delete(onStatus); };
    }, [client]);

    const waItem = status?.items.find((i) => i.target === "whatsapp");
    const waManaged = !!waItem && waItem.managed !== false;
    useEffect(() => {
        if (!client || !isAdmin || !waManaged) return;
        let live = true;
        client.whatsappServer().then((s) => { if (live) { setWa(s); setMinutes(String(s.autoUpdate.quietMinutes)); } }, () => undefined);
        return () => { live = false; };
    }, [client, isAdmin, waManaged]);

    async function saveAuto(body: { enabled?: boolean; quietMinutes?: number }) {
        if (!client) return;
        setSavingAuto(true);
        try {
            const next = await client.setWhatsappAutoUpdate(body);
            setWa(next);
            setMinutes(String(next.autoUpdate.quietMinutes));
        } catch (e) {
            toast.error("Could not save the automatic update setting", { description: errorMessage(e) });
            if (wa) setMinutes(String(wa.autoUpdate.quietMinutes));
        } finally {
            setSavingAuto(false);
        }
    }
    function commitMinutes() {
        const n = Math.round(Number(minutes));
        if (!wa || !Number.isFinite(n) || n < 5 || n > 1440) { if (wa) setMinutes(String(wa.autoUpdate.quietMinutes)); return; }
        if (n !== wa.autoUpdate.quietMinutes) void saveAuto({ quietMinutes: n });
    }

    async function saveCliAuto(enabled: boolean) {
        if (!client) return;
        setSavingCliAuto(true);
        try {
            setStatus(await client.setUpdateSettings({ cliAutoUpdate: { enabled } }));
        } catch (e) {
            toast.error("Could not save the automatic CLI update setting", { description: errorMessage(e) });
        } finally {
            setSavingCliAuto(false);
        }
    }

    if (!isAdmin) return null;

    const live = status?.activeSessions ?? 0;

    async function apply(item: UpdateItem, forceWhatsapp = false) {
        if (!client) return;
        setTargetBusy(item.target, true);
        let result: UpdateResult;
        try {
            // The confirmation dialog already told the admin how many sessions the restart stops.
            result = await client.applyUpdate(
                item.target,
                item.target === "whatsapp" ? forceWhatsapp : item.target === "runtime" && live > 0,
            );
        } catch (e) {
            if (e instanceof RuntimeError && e.code === "whatsapp_busy") {
                setForcing({ item, message: e.message });
                return;
            }
            toast.error(`Could not update ${LABELS[item.target]}`, { description: errorMessage(e) });
            // Quietly refresh so any newly recorded failure `last` or `inProgress` state appears.
            void client.checkUpdates(false).then(setStatus, () => undefined);
            return;
        } finally {
            setTargetBusy(item.target, false);
        }

        if (result.restarting) {
            setStatus((prev) => markItemInProgress(prev, item.target));
            startRuntimeUpdateWatch(client, {
                targetVersion: item.latest,
                previousLastAt: item.last?.at ?? null,
            });
        } else {
            toast.success(`${LABELS[item.target]} updated`, {
                description: item.target === "whatsapp" ? "The WhatsApp server restarted with the new version." : "New sessions will use the new version.",
            });
            void check(true);
        }
    }

    return (
        <SettingsGroup title="Server">
            <SettingRow settingId="about-updates"
                label="Check for updates"
                description={status ? `Last checked ${new Date(status.checkedAt).toLocaleTimeString()}` : "Compares installed versions with the latest releases."}
            >
                <Button variant="outline" size="sm" disabled={checking} onClick={() => void check(true)}>
                    {checking && <Spinner />}
                    Check for updates
                </Button>
            </SettingRow>
            {status?.items.map((item) => {
                const rowBusy = Boolean(busy[item.target]);
                const itemUpdating = Boolean(item.inProgress || status.applying === item.target);
                return (
                    <div key={item.target}>
                        <SettingRow
                            label={LABELS[item.target]}
                            description={
                                item.error ? (
                                    <span className="text-destructive">{item.error}</span>
                                ) : (
                                    <span>
                                        Installed {item.current ?? "unknown"}
                                        {item.latest ? ` / latest ${item.latest}` : ""}
                                    </span>
                                )
                            }
                        >
                            {itemUpdating ? (
                                <Badge variant="secondary" data-slot={`update-in-progress-${item.target}`}>
                                    <Spinner />
                                    Updating...
                                </Badge>
                            ) : item.updateAvailable ? (
                                <Badge>Update available</Badge>
                            ) : (
                                item.latest && !item.error && <Badge variant="secondary">Up to date</Badge>
                            )}
                            {item.updateAvailable && item.target === "whatsapp" && item.managed === false && (
                                <span className="max-w-56 text-right text-xs text-muted-foreground">Runs outside Floq: update it where it is hosted</span>
                            )}
                            {item.updateAvailable && !(item.target === "whatsapp" && item.managed === false) && (
                                <Button size="sm" disabled={rowBusy || itemUpdating} onClick={() => setConfirm(item)}>
                                    {rowBusy && <Spinner />}
                                    Update
                                </Button>
                            )}
                        </SettingRow>
                        {item.last && <UpdateLastLine target={item.target} last={item.last} />}
                    </div>
                );
            })}
            {status?.cliAutoUpdate !== undefined && (
                <SettingRow
                    settingId="runtime-cli-auto-update"
                    htmlFor="runtime-cli-auto-update"
                    label="Update Claude Code and Codex automatically"
                    description="Installs new versions in the background; running agents keep their version until they restart. Updates are kept after a runtime update."
                >
                    <Switch
                        id="runtime-cli-auto-update"
                        checked={status.cliAutoUpdate.enabled}
                        disabled={savingCliAuto}
                        aria-label="Update Claude Code and Codex automatically"
                        onCheckedChange={(on) => void saveCliAuto(on)}
                    />
                </SettingRow>
            )}
            {waManaged && wa && (
                <>
                    <SettingRow settingId="runtime-whatsapp-auto-update" label="Update the WhatsApp server automatically"
                        description={`Checks once a day and updates when no message was sent or received for ${wa.autoUpdate.quietMinutes} minutes, never during a QR login.`}>
                        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Input type="number" inputMode="numeric" min={5} max={1440} className="h-8 w-20" aria-label="Quiet minutes before an automatic WhatsApp server update"
                                value={minutes} disabled={savingAuto} onChange={(e) => setMinutes(e.target.value)} onBlur={commitMinutes}
                                onKeyDown={(e) => { if (e.key === "Enter") commitMinutes(); }} />
                            min
                        </label>
                        <Switch checked={wa.autoUpdate.enabled} disabled={savingAuto} aria-label="Update the WhatsApp server automatically" onCheckedChange={(on) => void saveAuto({ enabled: on })} />
                    </SettingRow>
                    {wa.autoUpdate.last && (
                        <div data-slot="whatsapp-auto-update-last" className={`px-4 py-3 text-xs ${wa.autoUpdate.last.ok ? "text-muted-foreground" : "text-destructive"}`}>{formatResult(wa.autoUpdate.last)}</div>
                    )}
                </>
            )}
            <AlertDialog open={forcing !== null} onOpenChange={(open) => !open && setForcing(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>WhatsApp is in use</AlertDialogTitle>
                        <AlertDialogDescription>{forcing?.message || "Messages were sent or received recently."} Updating now interrupts WhatsApp for about a minute.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Not now</AlertDialogCancel>
                        <AlertDialogAction onClick={() => { const item = forcing?.item; setForcing(null); if (item) void apply(item, true); }}>Update anyway</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Update {confirm ? LABELS[confirm.target] : ""}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirm?.target === "whatsapp"
                                ? "WhatsApp disconnects for about a minute while the server restarts. Sessions and media are kept. If the new version does not come up healthy, Floq puts the previous one back."
                                : confirm?.target === "runtime"
                                ? live > 0
                                    ? `${live} agent session(s) are running and will be stopped when the runtime restarts.`
                                    : "The runtime will restart."
                                : "The CLI is reinstalled globally. Running sessions keep the old version; new sessions use the new one."}
                            {confirm?.latest ? ` Target version: ${confirm.latest}.` : ""}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            variant={confirm?.target === "runtime" ? "destructive" : "default"}
                            onClick={() => {
                                const item = confirm;
                                setConfirm(null);
                                if (item) void apply(item);
                            }}
                        >
                            Update
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsGroup>
    );
}
