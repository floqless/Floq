import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage, useClient } from "@/lib/runtime/store";
import type { Exposure, SecretInfo } from "@/lib/runtime/types";

const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export const EXPOSURE_LABEL: Record<Exposure, string> = {
    tool: "Used only when an agent asks for it",
    env: "Always available in every terminal",
};

const EXPOSURE_HELP: Record<Exposure, string> = {
    tool: "Agents run commands with it without seeing it in the output, but a lead agent can read the value by name.",
    env: "Added as an environment variable in every terminal. No request is needed.",
};

export function SecretFormDialog({
    open,
    editing,
    existingNames,
    onClose,
    onSaved,
    onReturnFocus,
}: {
    open: boolean;
    editing: SecretInfo | null;
    existingNames: ReadonlySet<string>;
    onClose: () => void;
    onSaved: (secrets: SecretInfo[]) => void;
    onReturnFocus?: () => HTMLElement | null;
}) {
    const client = useClient();
    const [name, setName] = useState("");
    const [value, setValue] = useState("");
    const [description, setDescription] = useState("");
    const [expose, setExpose] = useState<Exposure>("tool");
    const [saveError, setSaveError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const nameInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (open) {
            setName(editing?.name ?? "");
            setValue("");
            setDescription(editing?.description ?? "");
            setExpose(editing?.expose ?? "tool");
            setSaveError(null);
            setBusy(false);
        } else {
            setName("");
            setValue("");
            setDescription("");
            setExpose("tool");
            setSaveError(null);
            setBusy(false);
        }
    }, [open, editing]);

    const nameValid = NAME_PATTERN.test(name);
    const duplicate = name !== "" && existingNames.has(name) && name !== editing?.name;

    async function onSubmit(event: FormEvent) {
        event.preventDefault();
        if (!nameValid || duplicate || (editing === null && !value) || busy) return;
        setBusy(true);
        setSaveError(null);
        try {
            if (editing !== null) {
                const input: { name: string; description: string; expose: Exposure; value?: string } = {
                    name,
                    description: description.trim(),
                    expose,
                };
                if (value !== "") input.value = value;
                const next = await client.patchSecret(editing.name, input);
                window.dispatchEvent(new Event("floq:vault-changed"));
                toast.success("Secret changes saved", {
                    description: value !== ""
                        ? "Agents that use this secret get the new value in new sessions."
                        : "Changes take effect in new sessions.",
                });
                onSaved(next);
            } else {
                const next = await client.putSecret(name, {
                    value,
                    description: description.trim(),
                    expose,
                });
                window.dispatchEvent(new Event("floq:vault-changed"));
                toast.success("Secret added", {
                    description: expose === "env"
                        ? "It is stored encrypted in your vault and added to every terminal."
                        : "It is stored encrypted in your vault. Any agent can run a command with it, and a lead agent can ask for it by name.",
                });
                onSaved(next);
            }
            onClose();
        } catch (e) {
            setSaveError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onClose(); }}>
            <DialogContent
                className="sm:max-w-lg"
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    nameInputRef.current?.focus();
                }}
                onCloseAutoFocus={(event) => {
                    const target = onReturnFocus?.();
                    if (target?.isConnected) {
                        event.preventDefault();
                        target.focus();
                    }
                }}
            >
                <DialogHeader>
                    <DialogTitle>{editing !== null ? `Edit ${editing.name}` : "Add secret"}</DialogTitle>
                    <DialogDescription>
                        {editing !== null
                            ? "Update the name, description, value, or when agents get this secret."
                            : "Store an encrypted value in your vault and choose when agents get it."}
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="secret-name">Name</Label>
                            <Input
                                id="secret-name"
                                ref={nameInputRef}
                                className="font-mono"
                                placeholder="MY_API_KEY"
                                value={name}
                                aria-invalid={(name !== "" && !nameValid) || duplicate}
                                aria-describedby={(name !== "" && !nameValid) || duplicate ? "secret-name-error" : undefined}
                                onChange={(e) => { setName(e.target.value.toUpperCase()); setSaveError(null); }}
                            />
                            {((name !== "" && !nameValid) || duplicate) && (
                                <p id="secret-name-error" className="text-xs text-destructive">
                                    {duplicate ? "A secret with this name already exists." : "Use A-Z, 0-9 and _, starting with a letter (max 64)."}
                                </p>
                            )}
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="secret-value">Value</Label>
                            <Input
                                id="secret-value"
                                type="password"
                                autoComplete="off"
                                placeholder={editing !== null ? "Enter a new value" : ""}
                                aria-describedby={editing !== null ? "secret-value-help" : undefined}
                                value={value}
                                onChange={(e) => { setValue(e.target.value); setSaveError(null); }}
                            />
                            {editing !== null && (
                                <p id="secret-value-help" className="text-xs text-muted-foreground">
                                    Leave blank to keep the current value.
                                </p>
                            )}
                        </div>
                    </div>
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="secret-description">Description</Label>
                        <Input
                            id="secret-description"
                            maxLength={300}
                            value={description}
                            onChange={(e) => { setDescription(e.target.value); setSaveError(null); }}
                        />
                    </div>
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="secret-exposure">When agents get it</Label>
                        <Select value={expose} onValueChange={(v) => { setExpose(v as Exposure); setSaveError(null); }}>
                            <SelectTrigger id="secret-exposure" className="w-full" aria-describedby="secret-exposure-help">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="tool">{EXPOSURE_LABEL.tool}</SelectItem>
                                <SelectItem value="env">{EXPOSURE_LABEL.env}</SelectItem>
                            </SelectContent>
                        </Select>
                        <p id="secret-exposure-help" className="text-xs text-muted-foreground">
                            {EXPOSURE_HELP[expose]}
                        </p>
                    </div>
                    {saveError && (
                        <p role="alert" className="text-sm text-destructive">
                            Could not save secret: {saveError}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                            Cancel
                        </Button>
                        <Button type="submit" shimmer disabled={busy || !nameValid || duplicate || (editing === null && !value)}>
                            {busy ? "Saving…" : editing !== null ? "Save changes" : "Add secret"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
