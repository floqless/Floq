import { useEffect, useRef, useState, type FormEvent } from "react";
import { IconCopy } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/ui/spinner";
import { copyText } from "@/lib/clipboard";
import { vaultUnlockMode } from "@/lib/local-mode";
import { isLocalOwner } from "@/lib/local-runtime";
import { confirmVaultUnlock } from "@/lib/local-vault";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useClient, useRuntime } from "@/lib/runtime/store";

/** A value left on screen closes by itself after this long. */
const HIDE_AFTER_MS = 60_000;

/**
 * Shows one secret to its owner. The runtime asks for the account password first; the grant lasts a few minutes, lives
 * only in this mounted component and is dropped with the page. The value is never kept after the dialog closes.
 */
export function ViewSecretDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
    const client = useClient();
    const { info, user } = useRuntime();
    const proofMode = vaultUnlockMode(info?.server.capabilities, isLocalOwner(user)) === "proof";
    const unlockRef = useRef<string | null>(null);
    const [stage, setStage] = useState<"loading" | "password" | "value">("loading");
    const [password, setPassword] = useState("");
    const [value, setValue] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    const nameRef = useRef(name);
    nameRef.current = name;

    useEffect(() => { unlockRef.current = null; }, [client]);

    async function show(target: string, token: string) {
        try {
            const next = await client.viewSecret(target, token);
            if (nameRef.current !== target) return;
            setValue(next);
            setStage("value");
        } catch (e) {
            if (nameRef.current !== target) return;
            const locked = e instanceof RuntimeError && e.code === "vault_locked";
            if (locked) unlockRef.current = null;
            setError(locked ? null : errorMessage(e));
            setStage("password");
        }
    }

    useEffect(() => {
        setPassword("");
        setValue("");
        setError(null);
        setBusy(false);
        if (!name) return;
        if (!unlockRef.current) { setStage("password"); return; }
        setStage("loading");
        void show(name, unlockRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [name, client]);

    useEffect(() => {
        if (stage !== "value" || !name) return;
        const timer = window.setTimeout(() => closeRef.current(), HIDE_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, [stage, name]);

    async function onSubmit(event: FormEvent) {
        event.preventDefault();
        if (!name || busy) return;
        if (!proofMode && !password) return;
        setBusy(true);
        setError(null);
        try {
            const { unlockToken } = proofMode
                ? await confirmVaultUnlock(client, info?.server.capabilities)
                : await client.unlockVault(password);
            unlockRef.current = unlockToken;
            setPassword("");
            await show(name, unlockToken);
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    async function copy() {
        try {
            await copyText(value);
            toast.success("Secret copied", { description: "It is on your clipboard." });
        } catch {
            toast.error("Could not copy the secret", { description: "Select the text and copy it by hand." });
        }
    }

    return (
        <Dialog open={name !== null} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="break-all font-mono text-sm">{name}</DialogTitle>
                    <DialogDescription>
                        {stage === "value"
                            ? "Only you can see this. It closes by itself after one minute."
                            : proofMode
                              ? "Confirm that it is you to see this value. You won't be asked again for 5 minutes."
                              : "Enter your Floq password to see this value. You won't be asked again for 5 minutes."}
                    </DialogDescription>
                </DialogHeader>
                {stage === "loading" ? (
                    <LoadingState label="Loading value…" className="min-h-20" />
                ) : stage === "password" ? (
                    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
                        {proofMode ? (
                            <div className="flex flex-col gap-2">
                                <p className="text-sm text-muted-foreground">
                                    Floq on this computer has no account password. Confirm in the desktop prompt to unlock your vault.
                                </p>
                                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                            </div>
                        ) : (
                            <div className="flex flex-col gap-2">
                                <Label htmlFor="vault-password">Password</Label>
                                <Input
                                    id="vault-password"
                                    type="password"
                                    autoComplete="current-password"
                                    autoFocus
                                    value={password}
                                    aria-invalid={error !== null}
                                    aria-describedby={error ? "vault-password-error" : undefined}
                                    onChange={(e) => { setPassword(e.target.value); setError(null); }}
                                />
                                {error && <p id="vault-password-error" role="alert" className="text-sm text-destructive">{error}</p>}
                            </div>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
                            <Button type="submit" disabled={busy || (!proofMode && !password)}>
                                {busy ? (proofMode ? "Confirming…" : "Checking…") : proofMode ? "Confirm to show value" : "Show value"}
                            </Button>
                        </DialogFooter>
                    </form>
                ) : (
                    <>
                        <pre tabIndex={0} aria-label="Secret value" className="max-h-64 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap select-text">{value}</pre>
                        <DialogFooter>
                            <Button type="button" variant="secondary" onClick={() => void copy()}><IconCopy />Copy</Button>
                            <Button type="button" onClick={onClose}>Done</Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
