import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { IconAlertTriangle, IconCheck, IconUpload } from "@/components/icons";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { vaultUnlockMode } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { confirmVaultUnlock } from "@/lib/local-vault";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type {
    SecretInfo,
    VaultExportFile,
    VaultImportConflict,
    VaultImportPreviewItem,
    VaultImportResult,
} from "@/lib/runtime/types";
import {
    VAULT_EXPORT_EXTENSION,
    VAULT_PASSPHRASE_MAX,
    defaultImportSelection,
    formatByteSize,
    formatImportResultSummary,
    getErrorCode,
    isVaultLockedError,
    parseVaultExportJson,
    resolveImportPlan,
    setAllSelection,
    summarizePreview,
    toggleSelection,
    validateImportFileMeta,
    validatePassphrase,
    vaultTransferErrorMessage,
} from "@/lib/vault-transfer";

type Stage = "file" | "password" | "passphrase" | "preview" | "result";

export function ImportSecretsDialog({
    open,
    onClose,
    onImported,
}: {
    open: boolean;
    onClose: () => void;
    onImported: (secrets: SecretInfo[]) => void;
}) {
    const client = useClient();
    const { info, user } = useRuntime();
    const proofMode = vaultUnlockMode(info?.server.capabilities, isLocalOwner(user)) === "proof";
    const unlockRef = useRef<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [stage, setStage] = useState<Stage>("file");
    const [fileMeta, setFileMeta] = useState<{ name: string; size: number } | null>(null);
    const [parsedFile, setParsedFile] = useState<VaultExportFile | null>(null);
    const [password, setPassword] = useState("");
    const [passphrase, setPassphrase] = useState("");
    const [items, setItems] = useState<VaultImportPreviewItem[]>([]);
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [onConflict, setOnConflict] = useState<VaultImportConflict>("skip");
    const [confirmOverwriteOpen, setConfirmOverwriteOpen] = useState(false);
    const [result, setResult] = useState<VaultImportResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        unlockRef.current = null;
    }, [client]);

    useEffect(() => {
        setStage("file");
        setFileMeta(null);
        setParsedFile(null);
        setPassword("");
        setPassphrase("");
        setItems([]);
        setSelected(new Set());
        setOnConflict("skip");
        setConfirmOverwriteOpen(false);
        setResult(null);
        setError(null);
        setBusy(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
    }, [open, client]);

    async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
        setError(null);
        setParsedFile(null);
        setFileMeta(null);
        const file = event.target.files?.[0];
        if (!file) return;

        // Check extension and size before reading file contents into memory.
        const metaError = validateImportFileMeta({ name: file.name, size: file.size });
        if (metaError) {
            setError(metaError);
            event.target.value = "";
            return;
        }

        try {
            const text = await file.text();
            const parsed = parseVaultExportJson(text);
            if (parsed.error || !parsed.file) {
                setError(parsed.error ?? vaultTransferErrorMessage("import_unreadable", "Could not read this file."));
                event.target.value = "";
                return;
            }
            setFileMeta({ name: file.name, size: file.size });
            setParsedFile(parsed.file);
        } catch {
            setError(vaultTransferErrorMessage("import_unreadable", "Could not read this file."));
            event.target.value = "";
        }
    }

    function handleContinueFromFile() {
        if (!parsedFile) return;
        setError(null);
        setStage(unlockRef.current ? "passphrase" : "password");
    }

    async function handleUnlock(event: FormEvent) {
        event.preventDefault();
        if (busy || (!proofMode && !password)) return;
        setBusy(true);
        setError(null);
        try {
            const { unlockToken } = proofMode
                ? await confirmVaultUnlock(client, info?.server.capabilities)
                : await client.unlockVault(password);
            unlockRef.current = unlockToken;
            setPassword("");
            setStage("passphrase");
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    async function handlePreview(event: FormEvent) {
        event.preventDefault();
        if (!parsedFile || busy) return;
        const passphraseError = validatePassphrase(passphrase);
        if (passphraseError) {
            setError(passphraseError);
            return;
        }
        const unlockToken = unlockRef.current;
        if (!unlockToken) {
            setStage("password");
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const preview = await client.previewVaultImport(parsedFile, passphrase, unlockToken);
            setItems(preview.items);
            setSelected(new Set(defaultImportSelection(preview.items)));
            setOnConflict("skip");
            setStage("preview");
        } catch (e) {
            if (isVaultLockedError(e)) {
                unlockRef.current = null;
                setError(vaultTransferErrorMessage("vault_locked", errorMessage(e)));
                setStage("password");
            } else {
                setError(vaultTransferErrorMessage(getErrorCode(e), errorMessage(e)));
            }
        } finally {
            setBusy(false);
        }
    }

    const selectableNames = items.filter((item) => item.status !== "invalid").map((item) => item.name);
    const allSelectableChecked = selectableNames.length > 0 && selectableNames.every((name) => selected.has(name));
    const summary = summarizePreview(items);
    const plan = resolveImportPlan(items, selected, onConflict);

    async function executeImport(names: string[]) {
        if (!parsedFile || busy || names.length === 0) return;
        const unlockToken = unlockRef.current;
        if (!unlockToken) {
            setStage("password");
            return;
        }
        setBusy(true);
        setError(null);
        setConfirmOverwriteOpen(false);
        try {
            const imported = await client.importVault(parsedFile, passphrase, names, onConflict, unlockToken);
            // Clear sensitive state immediately after import succeeds.
            setPassphrase("");
            setParsedFile(null);
            setItems([]);
            setSelected(new Set());
            setResult(imported);
            setStage("result");
            onImported(imported.secrets);
        } catch (e) {
            if (isVaultLockedError(e)) {
                unlockRef.current = null;
                setError(vaultTransferErrorMessage("vault_locked", errorMessage(e)));
                setStage("password");
            } else {
                setError(vaultTransferErrorMessage(getErrorCode(e), errorMessage(e)));
            }
        } finally {
            setBusy(false);
        }
    }

    function handleImportClick() {
        if (plan.selectedNames.length === 0 || busy) return;
        if (plan.needsOverwriteConfirm) {
            setConfirmOverwriteOpen(true);
            return;
        }
        void executeImport(plan.selectedNames);
    }

    const passphraseValidationError = passphrase !== "" ? validatePassphrase(passphrase) : null;

    return (
        <>
            <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
                <DialogContent className={stage === "preview" ? "sm:max-w-lg" : "sm:max-w-md"}>
                    <DialogHeader>
                        <DialogTitle>Import secrets</DialogTitle>
                        <DialogDescription>
                            {stage === "file"
                                ? `Choose an encrypted ${VAULT_EXPORT_EXTENSION} file (up to 4 MB).`
                                : stage === "password"
                                  ? proofMode
                                    ? "Confirm that it is you to unlock the vault for import."
                                    : "Enter your Floq password to unlock the vault for import."
                                  : stage === "passphrase"
                                    ? "Enter the passphrase used when this file was exported."
                                    : stage === "preview"
                                      ? "Review the secrets in this file before importing."
                                      : "Import complete."}
                        </DialogDescription>
                    </DialogHeader>

                    {stage === "file" && (
                        <div className="flex flex-col gap-3">
                            <div className="flex flex-col gap-2">
                                <Label htmlFor="import-vault-file">Vault export file</Label>
                                <Input
                                    id="import-vault-file"
                                    ref={fileInputRef}
                                    type="file"
                                    accept={`${VAULT_EXPORT_EXTENSION},application/json`}
                                    aria-invalid={error !== null}
                                    aria-describedby={error ? "import-vault-file-error" : "import-vault-file-help"}
                                    onChange={(e) => void handleFileChange(e)}
                                />
                                {fileMeta && parsedFile ? (
                                    <p id="import-vault-file-help" className="text-xs text-muted-foreground">
                                        {fileMeta.name} · {formatByteSize(fileMeta.size)} · {parsedFile.count === 1 ? "1 secret" : `${parsedFile.count} secrets`}
                                    </p>
                                ) : !error ? (
                                    <p id="import-vault-file-help" className="text-xs text-muted-foreground">
                                        Secret names and descriptions are decrypted only after you enter the passphrase.
                                    </p>
                                ) : null}
                                {error && (
                                    <p id="import-vault-file-error" role="alert" className="text-sm text-destructive">
                                        {error}
                                    </p>
                                )}
                            </div>
                            <DialogFooter>
                                <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
                                <Button type="button" disabled={!parsedFile} onClick={handleContinueFromFile}>
                                    Continue
                                </Button>
                            </DialogFooter>
                        </div>
                    )}

                    {stage === "password" && (
                        <form onSubmit={handleUnlock} noValidate className="flex flex-col gap-3">
                            {proofMode ? (
                                <div className="flex flex-col gap-2">
                                    <p className="text-sm text-muted-foreground">
                                        Floq on this computer has no account password. Confirm in the desktop prompt to unlock your vault.
                                    </p>
                                    {error && (
                                        <p role="alert" className="text-sm text-destructive">
                                            {error}
                                        </p>
                                    )}
                                </div>
                            ) : (
                                <div className="flex flex-col gap-2">
                                    <Label htmlFor="import-vault-password">Floq password</Label>
                                    <Input
                                        id="import-vault-password"
                                        type="password"
                                        autoComplete="current-password"
                                        autoFocus
                                        value={password}
                                        aria-invalid={error !== null}
                                        aria-describedby={error ? "import-vault-password-error" : undefined}
                                        onChange={(e) => { setPassword(e.target.value); setError(null); }}
                                    />
                                    {error && (
                                        <p id="import-vault-password-error" role="alert" className="text-sm text-destructive">
                                            {error}
                                        </p>
                                    )}
                                </div>
                            )}
                            <DialogFooter>
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => { setPassword(""); setError(null); setStage("file"); }}>
                                    Back
                                </Button>
                                <Button type="submit" disabled={busy || (!proofMode && !password)}>
                                    {busy ? (proofMode ? "Confirming…" : "Checking…") : proofMode ? "Confirm and unlock" : "Unlock vault"}
                                </Button>
                            </DialogFooter>
                        </form>
                    )}

                    {stage === "passphrase" && (
                        <form onSubmit={handlePreview} noValidate className="flex flex-col gap-3">
                            <div className="flex flex-col gap-2">
                                <Label htmlFor="import-passphrase">File passphrase</Label>
                                <PasswordInput
                                    id="import-passphrase"
                                    autoComplete="off"
                                    autoFocus
                                    maxLength={VAULT_PASSPHRASE_MAX}
                                    value={passphrase}
                                    aria-invalid={error !== null || passphraseValidationError !== null}
                                    aria-describedby={error || passphraseValidationError ? "import-passphrase-error" : undefined}
                                    onChange={(e) => { setPassphrase(e.target.value); setError(null); }}
                                />
                                {(error || passphraseValidationError) && (
                                    <p id="import-passphrase-error" role="alert" className="text-sm text-destructive">
                                        {error ?? passphraseValidationError}
                                    </p>
                                )}
                            </div>
                            <DialogFooter>
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(null); setStage("file"); }}>
                                    Back
                                </Button>
                                <Button type="submit" disabled={busy || passphraseValidationError !== null || !passphrase}>
                                    {busy ? "Decrypting…" : "Preview secrets"}
                                </Button>
                            </DialogFooter>
                        </form>
                    )}

                    {stage === "preview" && (
                        <div className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                <span>
                                    {summary.newCount} new · {summary.existsCount} existing
                                    {summary.invalidCount > 0 ? ` · ${summary.invalidCount} invalid` : ""}
                                </span>
                                {selectableNames.length > 0 && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        onClick={() => setSelected(setAllSelection(selectableNames, !allSelectableChecked))}
                                    >
                                        {allSelectableChecked ? "Clear all" : "Select all"}
                                    </Button>
                                )}
                            </div>

                            <div
                                role="group"
                                aria-label="Secrets in export file"
                                className="flex max-h-64 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border p-2"
                            >
                                {items.map((item) => {
                                    const invalid = item.status === "invalid";
                                    const checked = !invalid && selected.has(item.name);
                                    const id = `import-secret-${item.name}`;
                                    return (
                                        <label
                                            key={`${item.name}-${item.status}`}
                                            htmlFor={id}
                                            className={`flex items-start gap-2.5 rounded-md px-2 py-1.5 text-sm ${invalid ? "opacity-70" : "cursor-pointer hover:bg-muted/60"}`}
                                        >
                                            <Checkbox
                                                id={id}
                                                className="mt-0.5"
                                                disabled={invalid}
                                                checked={checked}
                                                onCheckedChange={() => {
                                                    if (!invalid) setSelected((prev) => toggleSelection(prev, item.name));
                                                }}
                                            />
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="break-all font-mono text-xs">{item.name || "(unnamed)"}</span>
                                                    <Badge variant={item.status === "new" ? "secondary" : item.status === "exists" ? "outline" : "destructive"}>
                                                        {item.status === "new" ? "New" : item.status === "exists" ? "Exists" : "Invalid"}
                                                    </Badge>
                                                    <Badge variant="secondary">
                                                        {item.expose ?? "tool (default)"}
                                                    </Badge>
                                                </div>
                                                {item.description && (
                                                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.description}</p>
                                                )}
                                                {item.reason && (
                                                    <p className="mt-0.5 text-xs text-destructive">{item.reason}</p>
                                                )}
                                            </div>
                                        </label>
                                    );
                                })}
                            </div>

                            {summary.existsCount > 0 && (
                                <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                                    <p className="text-xs font-medium">When a secret already exists</p>
                                    <RadioGroup
                                        value={onConflict}
                                        onValueChange={(value) => setOnConflict(value as VaultImportConflict)}
                                    >
                                        <div className="flex items-center gap-2">
                                            <RadioGroupItem value="skip" id="import-conflict-skip" />
                                            <Label htmlFor="import-conflict-skip" className="cursor-pointer font-normal">
                                                Keep existing secrets (skip matching names)
                                            </Label>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <RadioGroupItem value="overwrite" id="import-conflict-overwrite" />
                                            <Label htmlFor="import-conflict-overwrite" className="cursor-pointer font-normal">
                                                Replace existing secrets with values from this file
                                            </Label>
                                        </div>
                                    </RadioGroup>
                                </div>
                            )}

                            {error && (
                                <p role="alert" className="text-sm text-destructive">{error}</p>
                            )}

                            <DialogFooter className="sm:items-center sm:justify-between">
                                <span className="text-xs text-muted-foreground">
                                    {plan.addCount} to add
                                    {plan.replaceCount > 0 ? `, ${plan.replaceCount} to replace` : ""}
                                    {plan.skipCount > 0 ? `, ${plan.skipCount} to skip` : ""}
                                </span>
                                <div className="flex flex-wrap gap-2">
                                    <Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(null); setStage("passphrase"); }}>
                                        Back
                                    </Button>
                                    <Button type="button" disabled={busy || plan.selectedNames.length === 0} onClick={handleImportClick}>
                                        <IconUpload />
                                        {busy ? "Importing…" : "Import"}
                                    </Button>
                                </div>
                            </DialogFooter>
                        </div>
                    )}

                    {stage === "result" && result && (
                        <div className="flex flex-col gap-3">
                            <div className="flex items-center gap-2 text-sm">
                                <IconCheck className="size-4 text-primary" aria-hidden="true" />
                                <span>{formatImportResultSummary(result)}</span>
                            </div>
                            {result.imported.length > 0 && (
                                <div className="flex flex-col gap-1">
                                    <p className="text-xs font-medium text-muted-foreground">Imported</p>
                                    <div className="max-h-32 overflow-y-auto rounded-lg border border-border p-2 font-mono text-xs">
                                        {result.imported.map((name) => (
                                            <div key={name} className="truncate py-0.5">{name}</div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {result.skipped.length > 0 && (
                                <div className="flex flex-col gap-1">
                                    <p className="text-xs font-medium text-muted-foreground">Skipped</p>
                                    <div className="max-h-24 overflow-y-auto rounded-lg border border-border p-2 font-mono text-xs text-muted-foreground">
                                        {result.skipped.map((name) => (
                                            <div key={name} className="truncate py-0.5">{name}</div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <DialogFooter>
                                <Button type="button" onClick={onClose}>Done</Button>
                            </DialogFooter>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            <AlertDialog open={confirmOverwriteOpen} onOpenChange={(next) => !next && setConfirmOverwriteOpen(false)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogMedia className="bg-destructive/10 text-destructive">
                            <IconAlertTriangle />
                        </AlertDialogMedia>
                        <AlertDialogTitle>
                            Replace {plan.replaceCount} existing {plan.replaceCount === 1 ? "secret" : "secrets"}?
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            This will overwrite {plan.replaceCount} existing {plan.replaceCount === 1 ? "secret" : "secrets"} in your vault with the values from this file. This cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void executeImport(plan.selectedNames)}>
                            Replace {plan.replaceCount}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
