import { useEffect, useId, useRef, useState } from "react";
import { IconArrowUp, IconGitBranch, IconPlayerStopFilled, IconPlus, IconShieldCheck } from "@/components/icons";
import { AttachmentChips, useAttachments, useTauriDrop } from "@/components/canvas/canvas-attachments";
import type { Attachment } from "@/components/canvas/canvas-send";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";
import { inboxMemory } from "@/lib/inbox-store";
import { useRuntime } from "@/lib/runtime/store";
import type { ProviderId, SessionSummary, UserSettings } from "@/lib/runtime/types";
import { COLUMN } from "./parts";

/** Permissions of the user, per kind of agent. The row on the Permissions page changes them. */
const PERMISSION: Partial<Record<ProviderId, { row: string; on: (s: UserSettings) => boolean }>> = {
  claude: { row: "agents-claude-auto-approve", on: (s) => s.claudeAutoApprove },
  codex: { row: "agents-codex-auto-approve", on: (s) => s.codexAutoApprove },
  opencode: { row: "agents-opencode-auto-approve", on: (s) => s.opencodeAutoApprove ?? true },
  antigravity: { row: "agents-antigravity-auto-approve", on: (s) => s.antigravityAutoApprove ?? true },
  acp: { row: "agents-acp-auto-approve", on: (s) => s.acpAutoApprove ?? false },
};

function PermissionMode({ provider }: { provider: ProviderId }) {
  const { client, openSettings } = useRuntime();
  const [settings, setSettings] = useState<UserSettings | null>(null);
  useEffect(() => {
    let live = true;
    client?.settings?.().then((s) => { if (live) setSettings(s); }).catch(() => undefined);
    return () => { live = false; };
  }, [client]);
  const permission = PERMISSION[provider];
  if (!settings || !permission) return null;
  return (
    <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" title="Change it in Permissions. It counts for new and resumed sessions." onClick={() => openSettings(permission.row)}>
      <IconShieldCheck aria-hidden="true" />{permission.on(settings) ? "Runs without asking" : "Asks first"}
    </Button>
  );
}

export interface ComposerProps {
  sessionId: string;
  name: string;
  session: SessionSummary | null;
  /** A request waits: what is written denies it and tells the agent what to do instead. */
  denies: boolean;
  onSend: (text: string, attachments: Attachment[], onProgress: (id: string, fraction: number) => void) => Promise<boolean>;
}

/** Field of an agent conversation. Enter sends, Shift+Enter starts a new line. The draft is kept per agent. A sent message leaves the field at once and comes back when sending fails. */
export function Composer({ sessionId, name, session, denies, onSend }: ComposerProps) {
  const { client, info } = useRuntime();
  const [text, setText] = useState(() => inboxMemory.drafts.get(sessionId) ?? "");
  const [busy, setBusy] = useState<"send" | "stop" | null>(null);
  const [drop, setDrop] = useState(false);
  const files = useAttachments();
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const hint = useId();
  useTauriDrop(root, files.add, setDrop);
  const disabled = !session;
  const filled = !!text.trim() || files.items.length > 0;
  const working = session?.state === "running" && session.activity === "working";
  const change = (value: string) => {
    setText(value);
    if (value) inboxMemory.drafts.set(sessionId, value); else inboxMemory.drafts.delete(sessionId);
  };
  useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) field.current?.focus({ preventScroll: true }); }, []);

  async function send() {
    if (!filled || busy || disabled) return;
    setBusy("send");
    files.resetProgress();
    try { if (await onSend(text.trim(), files.items, files.setFraction)) { change(""); files.clear(); } } finally {
      setBusy(null);
      field.current?.focus();
    }
  }
  async function stop() {
    if (!client || busy) return;
    setBusy("stop");
    // A stop that does not arrive shows by itself: the agent goes on.
    try { await client.interrupt(sessionId); } catch { /* the button comes back */ } finally { setBusy(null); field.current?.focus(); }
  }

  const models = info?.providers?.find((p) => p.id === session?.provider)?.models;
  const model = session?.model ? models?.find((m) => m.id === session.model)?.label ?? session.model : "";
  return (
    <form className={cn(COLUMN, "shrink-0 pt-2 pb-5")} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {denies && filled && busy !== "send" && <p id={hint} role="status" className="px-3.5 pb-1.5 text-xs text-muted-foreground">Sending this denies the request.</p>}
      <div ref={root} className="composer" data-drop={drop || undefined}
        onDragOver={(e) => { if (!disabled && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrop(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(false); }}
        onDrop={(e) => { setDrop(false); if (!disabled && e.dataTransfer.files.length) { e.preventDefault(); files.addFiles(Array.from(e.dataTransfer.files)); } }}>
        {files.items.length > 0 && <div className="px-3 pt-3"><AttachmentChips items={files.items} progress={files.progress} uploading={busy === "send"} onRemove={files.remove} /></div>}
        <div className="flex items-end gap-1.5 p-2">
          <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label="Attach files" disabled={disabled || busy !== null} onClick={() => picker.current?.click()}><IconPlus aria-hidden="true" /></Button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { files.addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; field.current?.focus(); }} />
          <Textarea ref={field} rows={1} value={busy === "send" ? "" : text} disabled={disabled} readOnly={busy === "send"} aria-label={`Message ${name}`} aria-busy={busy === "send" || undefined} aria-describedby={denies && filled ? hint : undefined}
            placeholder={disabled ? "This agent is no longer there" : denies ? "Write to deny and say what to do instead" : `Message ${name}`} className="max-h-48 min-h-8 flex-1 px-1 py-1.5 text-sm disabled:bg-transparent dark:bg-transparent"
            onChange={(e) => change(e.target.value)}
            onPaste={(e) => { const pasted = Array.from(e.clipboardData.files); if (pasted.length) { e.preventDefault(); files.addFiles(pasted); } }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          {working && !filled
            ? <Button type="button" variant="secondary" size="icon" aria-label={`Stop ${name}`} title="Stop" disabled={busy !== null} onClick={() => void stop()}><IconPlayerStopFilled aria-hidden="true" /></Button>
            : <Button type="submit" size="icon" aria-label={denies ? "Deny and send" : `Send to ${name}`} disabled={disabled || !filled || busy !== null}><IconArrowUp aria-hidden="true" /></Button>}
        </div>
        {session && <div className="composer-info">
          {session.branch && <span className="flex min-w-0 items-center gap-1.5" title={session.branch}><IconGitBranch className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate"><span className="sr-only">Branch </span>{session.branch}</span></span>}
          <PermissionMode provider={session.provider} />
          <span className="ml-auto flex min-w-0 items-center gap-1.5"><ProviderIcon provider={session.provider} /><span className="truncate">{PROVIDER_LABEL[session.provider]}{model && ` · ${model}`}</span></span>
        </div>}
      </div>
    </form>
  );
}
