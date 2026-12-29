import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** The offered values, with the stored one added when it is another. */
export const withCurrent = (values: number[], current: number) => (values.includes(current) ? values : [...values, current].sort((a, b) => a - b));

export function Choice({ id, value, options, disabled, onChange }: { id: string; value: string; options: { value: string; label: string }[]; disabled: boolean; onChange: (value: string) => void }) {
    return (
        <Select value={value} disabled={disabled} onValueChange={onChange}>
            <SelectTrigger id={id} className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
    );
}

/** One key. The runtime never sends it back, so the field only takes a new one, and it is emptied on every try. */
export function KeyControl({ id, name, present, busy, onSave }: { id: string; name: string; present: boolean; busy: boolean; onSave: (value: string | null) => Promise<boolean> }) {
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState("");
    const close = () => { setEditing(false); setValue(""); };
    async function submit(event: FormEvent) {
        event.preventDefault();
        const key = value.trim();
        if (!key || busy) return;
        setValue("");
        if (await onSave(key)) close();
    }
    if (editing) return (
        <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
            <div className="w-56"><PasswordInput id={id} aria-label={`${name} API key`} autoFocus autoComplete="off" spellCheck={false} value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} /></div>
            <Button type="submit" size="sm" disabled={!value.trim() || busy} loading={busy}>Save key</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        </form>
    );
    return (
        <>
            <Badge variant={present ? "secondary" : "outline"}>{present ? "Set" : "Not set"}</Badge>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>{present ? "Replace" : "Add key"}<span className="sr-only"> for {name}</span></Button>
            {present && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onSave(null)}>Remove<span className="sr-only"> the key for {name}</span></Button>}
        </>
    );
}
