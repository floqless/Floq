import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SettingRow } from "@/components/settings/ui";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { formatTokenScope, formatTokenTimestamp, isAgUiUnavailableError } from "@/lib/ag-ui";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { AgUiToken, PluginInfo } from "@/lib/runtime/types";
import { describeWhatsappGrant, type WhatsappGrantStatus } from "@/lib/whatsapp-grant";
import { usePlugins } from "@/plugins/host";
import { WHATSAPP_PLUGIN_ID } from "@/plugins/integrations";
import { keepFocus } from "./keep-focus";
import { PermissionsGroup, QuietRow } from "./permissions-group";
import { LinkRow } from "./reach-group";

/** The switches of a plugin that let it act without asking are named this way. */
const standingSwitches = (plugin: PluginInfo) => plugin.settings.filter((s) => s.type === "boolean" && s.key.startsWith("alwaysAllow")).map((s) => s.key);

/** A plugin that can be allowed to act without asking: whether it is now, and the way to its settings. */
function PluginGrantRow({ plugin, version }: { plugin: PluginInfo; version: number }) {
    const client = useClient();
    const { openSettings } = useRuntime();
    const { id } = plugin, keys = standingSwitches(plugin).join();
    const load = useCallback(async () => {
        if (id === WHATSAPP_PLUGIN_ID) return describeWhatsappGrant(await client.pluginFetch<WhatsappGrantStatus>(id, "/settings-status"));
        const values = await client.getPluginSettings(id);
        return keys.split(",").some((key) => values[key] === true) ? "Without asking" : "Asks first";
    }, [client, id, keys]);
    return id === WHATSAPP_PLUGIN_ID
        ? <LinkRow label="WhatsApp" description="Whether agents may send messages from your account without asking. Files and reactions in your chat with yourself never ask." load={load} version={version} open={() => openSettings("integrations")} />
        : <LinkRow label={plugin.name} description="Plugin. Whether it may act without asking you each time." load={load} version={version} open={() => openSettings("plugins")} />;
}

/** Tokens that let something outside Floq control the agents. New tokens and the setup steps stay in Settings > External access. */
export default function OutsideApps({ headingId, version }: { headingId: string; version: number }) {
    const client = useClient();
    const { openSettings } = useRuntime();
    const [tokens, setTokens] = useState<AgUiToken[] | null>(null);
    const [problem, setProblem] = useState<"unavailable" | { message: string } | null>(null);
    const [revoking, setRevoking] = useState<AgUiToken | null>(null);
    const [busy, setBusy] = useState(false);
    const opener = useRef<HTMLElement | null>(null);
    const grantable = usePlugins().plugins.filter((plugin) => standingSwitches(plugin).length > 0);

    const load = useCallback(async () => {
        try {
            setTokens(await client.agUiTokens());
            setProblem(null);
        } catch (error) {
            setProblem(isAgUiUnavailableError(error) ? "unavailable" : { message: errorMessage(error) });
        }
    }, [client]);
    useEffect(() => { void load(); }, [load, version]);

    async function revoke() {
        const target = revoking;
        setRevoking(null);
        if (!target) return;
        const refocus = keepFocus(opener.current);
        setBusy(true);
        try {
            await client.revokeAgUiToken(target.id);
            setTokens((list) => list?.filter((t) => t.id !== target.id) ?? list);
            toast.success(`Revoked "${target.name}"`);
        } catch (error) {
            toast.error("Could not revoke the token", { description: errorMessage(error) });
        } finally { setBusy(false); refocus(); }
    }

    return (
        <PermissionsGroup id={headingId} title="Outside apps" description="Apps that can talk to your agents with a token, and plugins that can be allowed to act without asking.">
            {problem === "unavailable" ? <QuietRow>External access is not available on this runtime yet. Update the runtime to use it.</QuietRow>
                : problem ? (
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-sm text-destructive">Could not load the tokens: {problem.message}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
                    </div>
                ) : tokens === null ? <QuietRow>Loading tokens…</QuietRow>
                : tokens.length === 0 ? <QuietRow>No outside app has a token.</QuietRow>
                : tokens.map((token) => (
                    <SettingRow key={token.id} label={token.name} description={`${formatTokenScope(token.agentIds)}. Last used: ${formatTokenTimestamp(token.lastUsedAt, "never")}.`}>
                        <Button type="button" size="sm" variant="outline" data-stop="" disabled={busy} onClick={(event) => { opener.current = event.currentTarget; setRevoking(token); }}>Revoke<span className="sr-only"> {token.name}</span></Button>
                    </SettingRow>
                ))}
            <SettingRow label="New token and setup" description="Kept with the instructions for connecting an app.">
                <Button type="button" size="sm" variant="outline" onClick={() => openSettings("agui")}>Open External access</Button>
            </SettingRow>
            {grantable.map((plugin) => <PluginGrantRow key={plugin.id} plugin={plugin} version={version} />)}
            <AlertDialog open={revoking !== null} onOpenChange={(open) => { if (!open) setRevoking(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Revoke &ldquo;{revoking?.name}&rdquo;?</AlertDialogTitle>
                        <AlertDialogDescription>Clients using this token will immediately lose access. This cannot be undone.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => void revoke()}>Revoke</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </PermissionsGroup>
    );
}
