import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { UpdateItem, UpdateLast, UpdateResult, UpdatesStatus, UpdateTarget } from "@/lib/runtime/admin-types";
import { getLocalRuntimeStatus, isLoopbackUrl, isLocalRuntimeUrl, listenLocalRuntimeProgress, updateLocalRuntime, type LocalRuntimeStatus } from "@/lib/local-runtime";
import { currentVersion, updaterSupported } from "@/lib/updater";
import { formatUpdateLast, markItemInProgress, pollRuntimeUpdate } from "@/lib/runtime/updates-helper";
import { SettingRow, SettingsGroup } from "./ui";
import { useIsAdmin } from "./use-admin";

const LABELS: Record<UpdateTarget, string> = { runtime: "Floq Runtime", claude: "Claude Code", codex: "Codex" };
const RUNTIME_UPDATE_TOAST_ID = "floq-runtime-update";

/** The app is replacing the runtime on this computer. Outlives the settings window, so a second click cannot start another one. */
let localUpdateRunning = false;

/** The runtime this app installed on this computer, when that is the one `client` talks to. Such a runtime cannot replace itself: the app does it. */
async function ownRuntime(client: RuntimeClient): Promise<LocalRuntimeStatus | null> {
    if (!updaterSupported() || !isLoopbackUrl(client.baseUrl)) return null;
    const found = await getLocalRuntimeStatus().catch(() => null);
    return found?.installed && isLocalRuntimeUrl(client.baseUrl, found.url) ? found : null;
}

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
    const [local, setLocal] = useState<LocalRuntimeStatus | null>(null);
    const [appVersion, setAppVersion] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const [busy, setBusy] = useState<Partial<Record<UpdateTarget, boolean>>>({});
    const [confirm, setConfirm] = useState<UpdateItem | null>(null);
    const [savingCliAuto, setSavingCliAuto] = useState(false);

    const setTargetBusy = useCallback((target: UpdateTarget, active: boolean) => {
        setBusy((prev) => (active ? { ...prev, [target]: true } : { ...prev, [target]: false }));
    }, []);

    const check = useCallback(
        async (refresh: boolean) => {
            if (!client) return;
            setChecking(true);
            try {
                const [next, own, version] = await Promise.all([client.checkUpdates(refresh), ownRuntime(client), currentVersion()]);
                setLocal(own);
                setAppVersion(version);
                setStatus(next);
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
    const confirmVersion = confirm?.target === "runtime" && local ? (local.latest ?? appVersion) : confirm?.latest;

    async function applyLocal(item: UpdateItem) {
        if (!client || localUpdateRunning) return;
        localUpdateRunning = true;
        setTargetBusy("runtime", true);
        const show = (description: string) => toast.loading("Updating Floq Runtime...", { id: RUNTIME_UPDATE_TOAST_ID, duration: Infinity, description });
        show("Downloading the new version. This can take a few minutes.");
        let unlisten: (() => void) | undefined;
        try {
            unlisten = await listenLocalRuntimeProgress(show);
            await updateLocalRuntime();
            startRuntimeUpdateWatch(client, { targetVersion: local?.latest ?? appVersion, previousLastAt: item.last?.at ?? null });
        } catch (e) {
            toast.error("Could not update Floq Runtime", { id: RUNTIME_UPDATE_TOAST_ID, duration: 12_000, description: errorMessage(e) });
        } finally {
            unlisten?.();
            localUpdateRunning = false;
            setTargetBusy("runtime", false);
            void ownRuntime(client).then(setLocal);
        }
    }

    async function apply(item: UpdateItem) {
        if (!client) return;
        if (item.target === "runtime" && (local ?? (await ownRuntime(client)))) return applyLocal(item);
        setTargetBusy(item.target, true);
        let result: UpdateResult;
        try {
            // The confirmation dialog already told the admin how many sessions the restart stops.
            result = await client.applyUpdate(item.target, item.target === "runtime" && live > 0);
        } catch (e) {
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
                description: "New sessions will use the new version.",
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
                <Button variant="secondary" size="sm" disabled={checking} onClick={() => void check(true)}>
                    {checking && <Spinner />}
                    Check for updates
                </Button>
            </SettingRow>
            {status?.items.filter((item) => item.target in LABELS).map((item) => {
                const rowBusy = Boolean(busy[item.target]);
                const own = item.target === "runtime" ? local : null;
                const itemUpdating = Boolean(item.inProgress || status.applying === item.target || (own && localUpdateRunning));
                // The app installs the runtime of its own version, so a newer one arrives with the next version of the app.
                const canUpdate = own ? own.updateAvailable : item.updateAvailable;
                const appFirst = Boolean(own && !own.updateAvailable && item.updateAvailable);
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
                                        {item.source === "engine" && ". Comes with the engine and is updated with Floq."}
                                        {appFirst && ". Update the Floq app first, then this one."}
                                    </span>
                                )
                            }
                        >
                            {itemUpdating ? (
                                <Badge variant="secondary" data-slot={`update-in-progress-${item.target}`}>
                                    <Spinner />
                                    Updating...
                                </Badge>
                            ) : canUpdate || appFirst ? (
                                <Badge>Update available</Badge>
                            ) : (
                                item.latest && !item.error && <Badge variant="secondary">Up to date</Badge>
                            )}
                            {canUpdate && (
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
            <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Update {confirm ? LABELS[confirm.target] : ""}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirm?.target === "runtime"
                                ? live > 0
                                    ? `${live} agent session(s) are running and will be stopped when the runtime restarts.`
                                    : "The runtime will restart."
                                : "The CLI is reinstalled globally. Running sessions keep the old version; new sessions use the new one."}
                            {confirmVersion ? ` Target version: ${confirmVersion}.` : ""}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            variant={confirm?.target === "runtime" ? "destructive" : "primary"}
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
