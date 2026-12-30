import { useEffect, useState } from "react";
import { IconArrowRight, IconBan, IconPencil, IconPin, IconPinnedOff, IconRestore, IconTrash, IconX } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LoadingState } from "@/components/ui/spinner";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import type { Memory, MemoryEvent, MemoryType } from "@/lib/runtime/types";
import { dateParts, eventTime } from "@/lib/memory-dates";
import { MAX_TEXT, MEMORY_TYPES, titleOf, TYPE_META, typeColor, typeInk } from "./memory-meta";

export interface Related { memory: Memory; weight: number; kind: "semantic" | "keyword" | "supersedes" }

const tint = (type: MemoryType) => ({ ["--mem-tint" as string]: typeColor(type), ["--mem-tint-ink" as string]: typeInk(type) }) as React.CSSProperties;

/** A date with the relative form visible and the absolute one on hover; "—" when the runtime sent nothing usable. */
export function When({ value, prefix = "" }: { value: unknown; prefix?: string }) {
  const d = dateParts(value);
  return <time dateTime={d.iso} title={d.valid ? `${prefix}${d.absolute}` : "Unknown time"} className="tabular-nums">{d.relative}</time>;
}

const ACTION_LABEL: Record<string, string> = { add: "Added", update: "Edited", invalidate: "Forgotten", pin: "Pinned", unpin: "Unpinned", delete: "Deleted", restore: "Restored" };
const ACTION_DOT: Record<string, string> = { add: "var(--mem-procedure)", invalidate: "var(--destructive)", delete: "var(--destructive)", pin: "var(--mem-decision)" };

interface FormProps {
  initial?: Memory;
  client: RuntimeClient;
  /** Where a new one can go; the first is offered. */
  projects: readonly { id: string; name: string }[];
  onDone: (id: string | null) => void;
}

/** Create (no `initial`) or edit a memory. */
export function MemoryForm({ initial, client, projects, onDone }: FormProps) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [text, setText] = useState(initial?.text ?? "");
  const [type, setType] = useState<MemoryType>(initial?.type ?? "fact");
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [scope, setScope] = useState(projects[0]?.id ?? "user");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!text.trim()) return;
    setSaving(true);
    try {
      if (initial) { await client.updateMemory(initial.id, { text, title, type, pinned }); onDone(initial.id); }
      else { const r = await client.createMemory(scope === "user" ? projects[0]!.id : scope, { text, title: title || undefined, type, pinned, scope: scope === "user" ? "user" : "project" }); onDone(r.id); }
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4" data-testid="memory-form">
      <div>
        <h3 className="text-[15px] font-semibold">{initial ? "Edit memory" : "New memory"}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{initial ? "Agents see the change on their next search." : "One durable fact, decision or procedure. Every agent in the project can find it."}</p>
      </div>
      <Input aria-label="Title" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      <Textarea aria-label="Memory text" placeholder="One durable fact, decision or procedure. No secrets." rows={8} className="min-h-40 max-h-72" maxLength={MAX_TEXT} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <Select value={type} onValueChange={(v) => setType(v as MemoryType)}>
          <SelectTrigger size="sm" aria-label="Type" className="capitalize"><SelectValue /></SelectTrigger>
          <SelectContent position="popper">{MEMORY_TYPES.map((t) => <SelectItem key={t} value={t}><span aria-hidden className="size-2 rounded-full" style={{ background: typeColor(t) }} />{TYPE_META[t].label}</SelectItem>)}</SelectContent>
        </Select>
        {!initial && (
          <Select value={scope} onValueChange={setScope}>
            <SelectTrigger size="sm" aria-label="Scope" className="max-w-48"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              {projects.map((p) => <SelectItem key={p.id} value={p.id}>{projects.length === 1 ? "This project" : p.name}</SelectItem>)}
              <SelectItem value="user">All my projects</SelectItem>
            </SelectContent>
          </Select>
        )}
        <div className="flex items-center gap-1.5">
          <Checkbox id="memory-form-pinned" checked={pinned} onCheckedChange={(c) => setPinned(c === true)} />
          <Label htmlFor="memory-form-pinned" className="text-xs font-normal">Pinned</Label>
        </div>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{text.length}/{MAX_TEXT}</span>
      </div>
      <div className="mt-auto flex justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => onDone(null)}>Cancel</Button>
        <Button type="button" size="sm" disabled={saving || !text.trim()} onClick={() => void save()}>{saving ? <Spinner /> : null}{initial ? "Save" : "Add"}</Button>
      </div>
    </div>
  );
}

interface DetailProps {
  memory: Memory;
  client: RuntimeClient;
  related: Related[];
  supersededBy: Memory | null;
  onClose: () => void;
  onEdit: () => void;
  onChanged: () => void;
  onDeleted: () => void;
  onOpen: (id: string) => void;
  /** Its project, when several are shown together. */
  projectName?: string;
}

/** Full text, metadata, relations, history and actions of one memory. */
export function MemoryDetail({ memory: m, client, related, supersededBy, onClose, onEdit, onChanged, onDeleted, onOpen, projectName }: DetailProps) {
  const [events, setEvents] = useState<MemoryEvent[] | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const invalid = m.invalidatedAt !== null;
  const DetailIcon = (TYPE_META[m.type] ?? TYPE_META.fact).icon;

  useEffect(() => {
    let alive = true;
    setEvents(null); setForgetting(false); setConfirmDelete(false); setReason("");
    client.memoryEvents(m.id).then((e) => { if (alive) setEvents(e); }).catch(() => { if (alive) setEvents([]); });
    return () => { alive = false; };
  }, [client, m.id, m.updatedAt]);

  const run = async (fn: () => Promise<unknown>, ok?: string, after: () => void = onChanged) => {
    try { await fn(); if (ok) toast.success(ok); after(); } catch (err) { toast.error(errorMessage(err)); }
  };

  const maxWeight = Math.max(0.0001, ...related.filter((r) => r.kind !== "supersedes").map((r) => r.weight));
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Memory detail" data-testid="memory-detail" style={tint(m.type)}>
      <header className="flex items-center justify-end px-3 pt-3">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close detail" onClick={onClose}><IconX aria-hidden /></Button>
      </header>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 pb-6">
        <div>
          <span aria-hidden className="mem-detail-icon"><DetailIcon size={24} stroke={1.5} /></span>
          <h3 className={`mt-3 text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance break-words ${invalid ? "text-muted-foreground line-through decoration-muted-foreground/50" : ""}`}>{titleOf(m)}</h3>
          <dl className="mem-props" aria-label="Details">
            {([
              ["Type", <span key="t" className="inline-flex items-center gap-1.5"><span aria-hidden className="mem-dot" style={{ background: typeColor(m.type) }} />{(TYPE_META[m.type] ?? TYPE_META.fact).label}</span>],
              ["Scope", m.scope === "user" ? "All my projects" : projectName ?? "This project"],
              ["Author", m.author ?? "you"],
              ["Created", <When key="c" value={m.createdAt} prefix="Created " />],
              ["Updated", <When key="u" value={m.updatedAt} prefix="Updated " />],
              ...(m.pinned ? [["Pinned", "Given to every agent at the start"]] as const : []),
              ...(invalid ? [["Forgotten", <span key="f" className="text-destructive"><When value={m.invalidatedAt} prefix="Forgotten " />: {m.invalidReason ?? "no reason given"}</span>]] as const : []),
            ] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </div>
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{m.text}</p>

        {(supersededBy || related.length > 0) && (
          <section aria-label="Related">
            <h4 className="mem-eyebrow mb-1.5">Related</h4>
            <ul className="-mx-1.5 space-y-0.5 text-[13px]">
              {supersededBy && (
                <li><button type="button" className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left hover:bg-[var(--mem-row-hover)]" onClick={() => onOpen(supersededBy.id)}>
                  <IconArrowRight aria-hidden className="size-3.5 shrink-0 text-[var(--mem-decision-ink)]" /><span className="truncate">Superseded by {titleOf(supersededBy)}</span></button></li>
              )}
              {related.map((r) => (
                <li key={r.memory.id}><button type="button" className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left hover:bg-[var(--mem-row-hover)]" style={tint(r.memory.type)} onClick={() => onOpen(r.memory.id)}>
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: typeColor(r.memory.type) }} />
                  <span className="min-w-0 flex-1 truncate">{titleOf(r.memory)}</span>
                  {r.kind === "supersedes"
                    ? <span className="text-[11px] text-muted-foreground">replaces</span>
                    : <span className="flex items-center gap-1.5" title={`Similarity ${r.weight.toFixed(2)}`}><span aria-hidden className="mem-meter"><span style={{ width: `${Math.round((r.weight / maxWeight) * 100)}%` }} /></span><span className="w-7 text-right font-mono text-[11px] text-muted-foreground tabular-nums">{r.weight.toFixed(2)}</span></span>}
                </button></li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="History">
          <h4 className="mem-eyebrow mb-2">History</h4>
          <ol className="mem-timeline space-y-2.5 text-xs">
            {events === null && <li><LoadingState label="Loading history…" className="min-h-16 text-xs" /></li>}
            {events?.length === 0 && <li className="text-muted-foreground">No history recorded.</li>}
            {events?.map((ev, i) => {
              const at = eventTime(ev as MemoryEvent & { at?: unknown });
              return (
                <li key={`${ev.id ?? "e"}-${i}`} className="flex flex-wrap items-baseline gap-x-1.5" style={{ ["--mem-dot" as string]: ACTION_DOT[ev.action] ?? "var(--muted-foreground)" }} data-testid="history-item">
                  <span className="font-medium">{ACTION_LABEL[ev.action] ?? ev.action}</span>
                  <span className="text-muted-foreground">by {ev.actor ?? "unknown"}</span>
                  <span className="ml-auto text-muted-foreground"><When value={at} /></span>
                </li>
              );
            })}
          </ol>
          <p className="mt-4 truncate text-xs text-muted-foreground select-text" title={m.id}>ID {m.id}</p>
        </section>
      </div>

      <footer className="space-y-2 border-t border-[var(--mem-pane-border)] px-4 py-2.5">
        {forgetting && (
          <div className="flex items-center gap-2">
            <Input aria-label="Reason" placeholder="Why is this no longer true? (optional)" autoFocus value={reason} onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void run(() => client.updateMemory(m.id, { invalidated: true, reason: reason.trim() || undefined }), "Memory forgotten"); } }} />
            <Button type="button" size="sm" variant="destructive" onClick={() => void run(() => client.updateMemory(m.id, { invalidated: true, reason: reason.trim() || undefined }), "Memory forgotten")}>Forget</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setForgetting(false)}>Cancel</Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" onClick={onEdit}><IconPencil aria-hidden />Edit</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => void run(() => client.updateMemory(m.id, { pinned: !m.pinned }))}>{m.pinned ? <IconPinnedOff aria-hidden /> : <IconPin aria-hidden />}{m.pinned ? "Unpin" : "Pin"}</Button>
          {invalid
            ? <Button type="button" size="sm" variant="ghost" onClick={() => void run(() => client.updateMemory(m.id, { invalidated: false }), "Memory restored")}><IconRestore aria-hidden />Restore</Button>
            : <Button type="button" size="sm" variant="ghost" onClick={() => setForgetting((v) => !v)}><IconBan aria-hidden />Forget</Button>}
          <span className="flex-1" />
          {confirmDelete
            ? <Button type="button" size="sm" variant="destructive" onClick={() => void run(() => client.deleteMemory(m.id), "Memory deleted", onDeleted)} onBlur={() => setConfirmDelete(false)} autoFocus>Delete permanently?</Button>
            : <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete" title="Delete" className="text-muted-foreground hover:text-destructive" onClick={() => setConfirmDelete(true)}><IconTrash aria-hidden /></Button>}
        </div>
      </footer>
    </section>
  );
}
