import { useEffect, useRef, useState, type FormEvent } from "react";
import { IconAlertTriangle, IconDownload } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { saveFile } from "@/lib/file-download";
import { vaultUnlockMode } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { confirmVaultUnlock } from "@/lib/local-vault";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";
import type { SecretInfo } from "@/lib/runtime/types";
import {
    VAULT_PASSPHRASE_MAX,
    VAULT_PASSPHRASE_MIN,
    defaultExportSelection,
    getErrorCode,
    isVaultLockedError,
    setAllSelection,
    toggleSelection,
    validatePassphrasePair,
    vaultTransferErrorMessage,
} from "@/lib/vault-transfer";

type Stage = "select" | "password" | "passphrase";

export function ExportSecretsDialog({
    open,
    secrets,
    onClose,
}: {
    open: boolean;
    secrets: SecretInfo[];
    onClose: () => void;
}) {
    const client = useClient();
    const { info, user } = useRuntime();
    const proofMode = vaultUnlockMode(info?.server.capabilities, isLocalOwner(user)) === "proof";
    const unlockRef = useRef<string | null>(null);
    const [stage, setStage] = useState<Stage>("select");
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [password, setPassword] = useState("");
    const [passphrase, setPassphrase] = useState("");
    const [confirm, setConfirm] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        unlockRef.current = null;
    }, [client]);

    useEffect(() => {
        if (open) {
            setStage("select");
            setSelected(new Set(defaultExportSelection(secrets)));
        } else {
            setSelected(new Set());
        }
        setPassword("");
        setPassphrase("");
        setConfirm("");
        setError(null);
        setBusy(false);
        // Reset only when opening/closing or switching client.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, client]);

    const allNames = secrets.map((s) => s.name);
    const selectedNames = allNames.filter((name) => selected.has(name));
    const allSelected = allNames.length > 0 && selectedNames.length === allNames.length;
    const pair = validatePassphrasePair(passphrase, confirm);

    function handleContinueFromSelect() {
        if (selectedNames.length === 0) return;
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

    async function handleExport(event: FormEvent) {
        event.preventDefault();
        if (!pair.valid || selectedNames.length === 0 || busy) return;
        const unlockToken = unlockRef.current;
        if (!unlockToken) {
            setStage("password");
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const result = await client.exportVault(passphrase, unlockToken, selectedNames);
            const blob = new Blob([JSON.stringify(result.file)], { type: "application/json" });
            const saved = await saveFile(blob, result.filename);
            if (saved !== null) {
                setPassphrase("");
                setConfirm("");
                onClose();
            }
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

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Export secrets</DialogTitle>
                    <DialogDescription>
                        {stage === "select"
                            ? "Choose which secrets to include in an encrypted .floqvault file."
                            : stage === "password"
                              ? proofMode
                                ? "Confirm that it is you to unlock the vault for export."
                                : "Enter your Floq password to unlock the vault for export."
                              : `Protect ${selectedNames.length === 1 ? "1 secret" : `${selectedNames.length} secrets`} with a passphrase.`}
                    </DialogDescription>
                </DialogHeader>

                {stage === "select" && (
                    <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>{selectedNames.length} of {allNames.length} selected</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => setSelected(setAllSelection(allNames, !allSelected))}
                            >
                                {allSelected ? "Clear all" : "Select all"}
                            </Button>
                        </div>
                        <div
                            role="group"
                            aria-label="Secrets to export"
                            className="flex max-h-60 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2"
                        >
                            {secrets.map((secret) => {
                                const checked = selected.has(secret.name);
                                const id = `export-secret-${secret.name}`;
                                return (
                                    <label
                                        key={secret.name}
                                        htmlFor={id}
                                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60"
                                    >
                                        <Checkbox
                                            id={id}
                                            checked={checked}
                                            onCheckedChange={() => setSelected((prev) => toggleSelection(prev, secret.name))}
                                        />
                                        <span className="min-w-0 flex-1 truncate font-mono text-xs">{secret.name}</span>
                                        <span className="text-xs text-muted-foreground">{secret.expose}</span>
                                    </label>
                                );
                            })}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
                            <Button type="button" disabled={selectedNames.length === 0} onClick={handleContinueFromSelect}>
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
                                <Label htmlFor="export-vault-password">Floq password</Label>
                                <Input
                                    id="export-vault-password"
                                    type="password"
                                    autoComplete="current-password"
                                    autoFocus
                                    value={password}
                                    aria-invalid={error !== null}
                                    aria-describedby={error ? "export-vault-password-error" : undefined}
                                    onChange={(e) => { setPassword(e.target.value); setError(null); }}
                                />
                                {error && (
                                    <p id="export-vault-password-error" role="alert" className="text-sm text-destructive">
                                        {error}
                                    </p>
                                )}
                            </div>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setPassword(""); setError(null); setStage("select"); }}>
                                Back
                            </Button>
                            <Button type="submit" disabled={busy || (!proofMode && !password)}>
                                {busy ? (proofMode ? "Confirming…" : "Checking…") : proofMode ? "Confirm and unlock" : "Unlock vault"}
                            </Button>
                        </DialogFooter>
                    </form>
                )}

                {stage === "passphrase" && (
                    <form onSubmit={handleExport} noValidate className="flex flex-col gap-3">
                        <Alert>
                            <IconAlertTriangle aria-hidden="true" />
                            <AlertTitle>Save this passphrase somewhere safe</AlertTitle>
                            <AlertDescription>
                                A lost passphrase cannot be recovered. Floq never stores it and cannot decrypt the file without it.
                            </AlertDescription>
                        </Alert>

                        <div className="flex flex-col gap-2">
                            <Label htmlFor="export-passphrase">Passphrase</Label>
                            <PasswordInput
                                id="export-passphrase"
                                autoComplete="new-password"
                                autoFocus
                                maxLength={VAULT_PASSPHRASE_MAX}
                                value={passphrase}
                                aria-invalid={passphrase !== "" && pair.passphraseError !== null}
                                aria-describedby={passphrase !== "" && pair.passphraseError ? "export-passphrase-error" : "export-passphrase-help"}
                                onChange={(e) => { setPassphrase(e.target.value); setError(null); }}
                            />
                            {passphrase !== "" && pair.passphraseError ? (
                                <p id="export-passphrase-error" className="text-xs text-destructive">{pair.passphraseError}</p>
                            ) : (
                                <p id="export-passphrase-help" className="text-xs text-muted-foreground">
                                    At least {VAULT_PASSPHRASE_MIN} characters.
                                </p>
                            )}
                        </div>

                        <div className="flex flex-col gap-2">
                            <Label htmlFor="export-passphrase-confirm">Confirm passphrase</Label>
                            <PasswordInput
                                id="export-passphrase-confirm"
                                autoComplete="new-password"
                                maxLength={VAULT_PASSPHRASE_MAX}
                                value={confirm}
                                aria-invalid={pair.confirmError !== null}
                                aria-describedby={pair.confirmError ? "export-passphrase-confirm-error" : undefined}
                                onChange={(e) => { setConfirm(e.target.value); setError(null); }}
                            />
                            {pair.confirmError && (
                                <p id="export-passphrase-confirm-error" className="text-xs text-destructive">{pair.confirmError}</p>
                            )}
                        </div>

                        {error && (
                            <p role="alert" className="text-sm text-destructive">{error}</p>
                        )}

                        <DialogFooter>
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(null); setStage("select"); }}>
                                Back
                            </Button>
                            <Button type="submit" disabled={busy || !pair.valid}>
                                <IconDownload />
                                {busy ? "Exporting…" : "Export file"}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
