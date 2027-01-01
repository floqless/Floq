import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { IconDownload, IconEye, IconLock, IconPencil, IconPlus, IconRefresh, IconTrash, IconUpload } from "@/components/icons";
import { toast } from "sonner";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogMedia,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FloqReveal } from "@/components/ui/skeleton";
import { LoadingState } from "@/components/ui/spinner";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { PluginSecretMigration, SecretInfo } from "@/lib/runtime/types";
import { MovedSecretsNotice } from "../settings/plugin-credentials";
import { PageTitle } from "@/components/window/page-title";
import { SettingsGroup } from "../settings/ui";
import { ExportSecretsDialog } from "./export-secrets-dialog";
import { ImportSecretsDialog } from "./import-secrets-dialog";
import { EXPOSURE_LABEL, SecretFormDialog } from "./secret-form-dialog";
import { ViewSecretDialog } from "./view-secret-dialog";

export default function SecretsPage() {
    const client = useClient();
    const { info, secretViewName, searchOpen } = useRuntime();
    const canView = Boolean(info?.server.capabilities?.includes("vault-view"));
    const canTransfer = Boolean(info?.server.capabilities?.includes("vault-transfer"));
    const [secrets, setSecrets] = useState<SecretInfo[] | null>(null);
    const match = useRef<HTMLTableRowElement>(null);
    useEffect(() => {
        if (!searchOpen && secretViewName && secrets) {
            match.current?.scrollIntoView({ block: "center" });
        }
    }, [secretViewName, secrets, searchOpen]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [editing, setEditing] = useState<SecretInfo | null>(null);
    const [formOpen, setFormOpen] = useState(false);
    const [deleting, setDeleting] = useState<string | null>(null);
    const [viewing, setViewing] = useState<string | null>(null);
    const [exportOpen, setExportOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [moved, setMoved] = useState<PluginSecretMigration[]>([]);
    const addButtonRef = useRef<HTMLButtonElement>(null);
    const returnFocusRef = useRef<HTMLElement | null>(null);

    const load = useCallback(async () => {
        setLoadError(null);
        try {
            setSecrets(await client.secrets());
        } catch (e) {
            setLoadError(errorMessage(e));
        }
    }, [client]);

    useEffect(() => {
        let live = true;
        client.getPluginSecretMigrations().then((items) => { if (live) setMoved(items); }, () => undefined);
        return () => { live = false; };
    }, [client]);

    useEffect(() => {
        void load();
    }, [load]);

    const existingNames = useMemo(() => new Set((secrets ?? []).map((s) => s.name)), [secrets]);

    function edit(secret: SecretInfo, event: MouseEvent<HTMLButtonElement>) {
        returnFocusRef.current = event.currentTarget;
        setEditing(secret);
        setFormOpen(true);
    }

    function beginAdd(event: MouseEvent<HTMLButtonElement>) {
        returnFocusRef.current = event.currentTarget;
        setEditing(null);
        setFormOpen(true);
    }

    // `editing` stays until the next open, so the title does not change while the dialog fades out.
    function closeForm() {
        setFormOpen(false);
    }

    function takeReturnFocus() {
        const target = returnFocusRef.current;
        returnFocusRef.current = null;
        return target?.isConnected ? target : addButtonRef.current;
    }

    async function confirmDelete() {
        const target = deleting;
        setDeleting(null);
        if (!target) return;
        try {
            setSecrets(await client.deleteSecret(target));
            window.dispatchEvent(new Event("floq:vault-changed"));
            toast.success("Secret deleted", { description: "It was removed from your vault." });
        } catch (e) {
            toast.error("Could not delete secret", { description: errorMessage(e) });
        }
    }

    return (
        <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-6 p-6 md:p-8">
            <PageTitle icon={<IconLock className="size-5" aria-hidden="true" />} title="Secrets">
                    {canTransfer && (
                        <>
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={!secrets?.length}
                                onClick={() => setExportOpen(true)}
                            >
                                <IconDownload />
                                Export
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => setImportOpen(true)}
                            >
                                <IconUpload />
                                Import
                            </Button>
                        </>
                    )}
                    <Button size="sm" ref={addButtonRef} onClick={beginAdd}>
                        <IconPlus />
                        Add secret
                    </Button>
            </PageTitle>
            <p className="text-sm text-muted-foreground">Store encrypted values and choose when agents get them.</p>
            <MovedSecretsNotice items={moved} onDismiss={() => { setMoved([]); void client.dismissPluginSecretMigrations().catch(() => undefined); }} />
            <SettingsGroup className="overflow-hidden">
            <FloqReveal className="block" loading={secrets === null && !loadError} revealOnMount={false}>
            {secrets === null && !loadError ? (
                <LoadingState label="Loading secrets…" className="min-h-40" />
            ) : loadError ? (
                <Empty className="min-h-32 flex-none border-0 bg-transparent p-5">
                    <EmptyHeader><EmptyTitle>Could not load secrets</EmptyTitle><EmptyDescription>{loadError}</EmptyDescription></EmptyHeader>
                    <EmptyContent><Button type="button" variant="secondary" size="sm" onClick={() => void load()}><IconRefresh />Try again</Button></EmptyContent>
                </Empty>
            ) : secrets?.length ? (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Name</TableHead>
                            <TableHead>Description</TableHead>
                            <TableHead>When agents get it</TableHead>
                            <TableHead>Last used</TableHead>
                            <TableHead className="w-28">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {secrets.map((secret) => (
                            <TableRow key={secret.name} ref={secret.name === secretViewName ? match : undefined} data-state={secret.name === secretViewName ? "selected" : undefined}>
                                <TableCell className="font-mono text-xs">{secret.name}</TableCell>
                                <TableCell className="max-w-40 truncate text-muted-foreground">{secret.description}</TableCell>
                                <TableCell className="whitespace-normal text-xs">{EXPOSURE_LABEL[secret.expose]}</TableCell>
                                <TableCell className="text-muted-foreground">
                                    {secret.lastUsedAt ? new Date(secret.lastUsedAt).toLocaleString() : "never"}
                                </TableCell>
                                <TableCell>
                                    {canView && (
                                        <Button
                                            variant="ghost"
                                            size="icon-xs"
                                            aria-label={"Show value of " + secret.name}
                                            onClick={() => setViewing(secret.name)}
                                        >
                                            <IconEye />
                                        </Button>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={"Edit " + secret.name}
                                        onClick={(event) => edit(secret, event)}
                                    >
                                        <IconPencil />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={"Delete " + secret.name}
                                        onClick={() => setDeleting(secret.name)}
                                    >
                                        <IconTrash />
                                    </Button>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            ) : (
                <Empty className="min-h-40 flex-none border-0 bg-transparent p-5">
                    <EmptyHeader><EmptyTitle>No secrets stored yet</EmptyTitle><EmptyDescription>Add a secret when an agent needs a credential.</EmptyDescription></EmptyHeader>
                    <EmptyContent><Button type="button" size="sm" onClick={beginAdd}><IconPlus />Add secret</Button></EmptyContent>
                </Empty>
            )}
            </FloqReveal>
            </SettingsGroup>

            <SecretFormDialog
                open={formOpen}
                editing={editing}
                existingNames={existingNames}
                onClose={closeForm}
                onSaved={setSecrets}
                onReturnFocus={takeReturnFocus}
            />

            <ViewSecretDialog name={viewing} onClose={() => setViewing(null)} />
            <ExportSecretsDialog open={exportOpen} secrets={secrets ?? []} onClose={() => setExportOpen(false)} />
            <ImportSecretsDialog
                open={importOpen}
                onClose={() => setImportOpen(false)}
                onImported={(next) => {
                    setSecrets(next);
                    window.dispatchEvent(new Event("floq:vault-changed"));
                }}
            />

            <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogMedia className="bg-destructive/10 text-destructive">
                            <IconTrash />
                        </AlertDialogMedia>
                        <AlertDialogTitle>Delete {deleting}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Agents will no longer be able to use this secret. This cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>
                            Delete
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
