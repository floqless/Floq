import { useEffect, useMemo, useState } from "react";
import { IconArrowRight, IconSend } from "@/components/icons";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import ModelSelect, { normalizeModels } from "@/components/agents/model-select";
import { useAcpAgents } from "@/components/agents/use-acp-agents";
import { useUsableProviders } from "@/components/agents/use-usable-providers";
import { filterTransferTargets, limitTransferDraft, TRANSFER_TEXT_LIMIT } from "@/lib/conversation-transfer";
import { GENERAL_AGENT_ROLE } from "@/lib/voice/contract";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { AgentProviderId, ConversationTransferMode, SessionSummary } from "@/lib/runtime/types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: SessionSummary | null;
  conversationId: string | null;
}

const NEW_AGENT = "__new_agent__";

export default function ConversationTransferDialog({ open, onOpenChange, source, conversationId }: Props) {
  const { client, sessions, archivedSessions, info, projects, focusOnCanvas, upsertSession, refresh } = useRuntime();
  const [targetId, setTargetId] = useState("");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ConversationTransferMode>("fresh");
  const [draft, setDraft] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [modes, setModes] = useState<ConversationTransferMode[]>([]);
  const [token, setToken] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState<AgentProviderId>("codex");
  const [model, setModel] = useState("");
  const [role, setRole] = useState("");
  const [title, setTitle] = useState("");
  const [roles, setRoles] = useState<Array<{ id: string; label: string }>>([]);
  const { usable } = useUsableProviders();
  const { agents: acpAgents } = useAcpAgents(open && provider === "acp");
  const selectedProject = projects.find((project) => project.id === source?.projectId);
  const providerOptions = usable;
  const models = normalizeModels(info?.providers.find((entry) => entry.id === provider)?.models);
  const targets = useMemo(() => filterTransferTargets([...sessions, ...archivedSessions], source?.projectId ?? null, source?.id ?? "", query), [sessions, archivedSessions, source?.projectId, source?.id, query]);
  const newAgent = targetId === NEW_AGENT;

  useEffect(() => {
    if (!client || !open) return;
    client.agentRoles().then((all) => setRoles(all.filter((r) => r.id !== GENERAL_AGENT_ROLE))).catch(() => undefined);
  }, [client, open]);

  useEffect(() => {
    if (!open) return;
    setTargetId(""); setQuery(""); setMode("fresh"); setDraft(""); setWarnings([]); setModes([]); setToken(""); setRole(""); setTitle("");
    const first = providerOptions[0];
    if (first) setProvider(first);
  }, [open]);

  useEffect(() => {
    if (!open || !client || !source || !conversationId || (!targetId && !newAgent)) {
      setToken(""); setModes([]); return;
    }
    let cancelled = false;
    setPreviewBusy(true);
    client.transferPreview(source.id, conversationId, {
      targetSessionId: newAgent ? null : targetId,
      ...(newAgent ? { newAgent: { provider, ...(model ? { model } : {}), ...(role ? { role } : {}), ...(title.trim() ? { title: title.trim() } : {}) } } : {}),
      mode,
    }).then((preview) => {
      if (cancelled) return;
      setToken(preview.token); setModes(preview.modes); setWarnings(preview.warnings); setDraft(limitTransferDraft(preview.draft));
    }).catch((error) => {
      if (cancelled) return;
      setToken(""); setModes([]); toast.error("Could not prepare conversation transfer", { description: errorMessage(error) });
    }).finally(() => { if (!cancelled) setPreviewBusy(false); });
    return () => { cancelled = true; };
  }, [open, client, source, conversationId, targetId, mode, provider, model, role, title]);

  async function send() {
    if (!client || !source || !conversationId || !token || !targetId || (newAgent && !provider)) return;
    setBusy(true);
    try {
      const result = await client.transfer(source.id, conversationId, { token, text: limitTransferDraft(draft), mode, idempotencyKey: crypto.randomUUID() });
      const target = [...sessions, ...archivedSessions].find((item) => item.id === result.targetSessionId);
      if (target) upsertSession(target);
      toast.success("Conversation sent", { icon: <IconSend className="size-4" />, action: { label: "Open agent", onClick: () => focusOnCanvas(target ?? { id: result.targetSessionId, projectId: source.projectId ?? null, provider: newAgent ? provider : source.provider, state: "running" }) } });
      onOpenChange(false);
      void refresh();
    } catch (error) {
      toast.error("Could not send conversation", { description: errorMessage(error) });
    } finally { setBusy(false); }
  }

  const mergeUnavailable = !modes.includes("merge");
  const mergeReason = mergeUnavailable ? (token ? "The target cannot accept a message in its current state." : "Available when the target has an idle current conversation.") : undefined;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Send to agent…</DialogTitle>
          <DialogDescription>Review a redacted summary of {source?.title ?? "the conversation"} before sending it to another agent in this project.</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1">
          <section className="flex flex-col gap-2" aria-label="Choose target agent">
            <Label htmlFor="transfer-target-search">Target agent</Label>
            <Input id="transfer-target-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search agents in this project" />
            <div className="max-h-40 overflow-y-auto rounded-md border border-border" role="listbox" aria-label="Agents in this project">
              {targets.map((target) => <button key={target.id} type="button" role="option" aria-selected={targetId === target.id} onClick={() => setTargetId(target.id)} className="flex w-full items-center gap-2 border-b border-border/60 px-3 py-2 text-left text-sm last:border-0 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <AgentAvatar session={target} size={24} />
                <span className="min-w-0 flex-1 truncate">{target.title}</span>
                <span className="text-xs text-muted-foreground">{target.state}</span>
              </button>)}
              {targets.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No matching agents in this project.</p>}
            </div>
            <Button type="button" variant={newAgent ? "secondary" : "secondary"} className="justify-start" disabled={providerOptions.length === 0} onClick={() => setTargetId(NEW_AGENT)}><IconArrowRight />New agent</Button>
            {providerOptions.length === 0 && <p className="text-xs text-muted-foreground">Connect a provider before creating an agent.</p>}
          </section>
          {newAgent && <div className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5"><Label>Provider</Label><Select value={provider} onValueChange={(value) => { if (value) { setProvider(value as AgentProviderId); setModel(""); } }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{providerOptions.map((id) => <SelectItem key={id} value={id}>{PROVIDER_LABEL[id]}</SelectItem>)}</SelectContent></Select></div>
            <div className="flex flex-col gap-1.5"><Label>Model</Label><ModelSelect options={provider === "acp" ? acpAgents.map((agent) => ({ value: agent.id, label: agent.label })) : models} value={model} onChange={setModel} provider={provider} /></div>
            <div className="flex flex-col gap-1.5"><Label>Role (optional)</Label><Select value={role || "generalist"} onValueChange={(value) => setRole(value === "generalist" ? "" : value ?? "")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="generalist">Generalist</SelectItem>{roles.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>)}</SelectContent></Select></div>
            <div className="flex flex-col gap-1.5"><Label htmlFor="transfer-new-title">Title (optional)</Label><Input id="transfer-new-title" value={title} onChange={(event) => setTitle(event.target.value)} /></div>
          </div>}
          <section className="flex flex-col gap-2">
            <Label>Delivery</Label>
            <RadioGroup value={mode} onValueChange={(value) => setMode(value as ConversationTransferMode)} className="gap-2">
              <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm"><RadioGroupItem value="fresh" /><span><span className="block font-medium">Start a new conversation</span><span className="text-xs text-muted-foreground">Keep the target's current conversation in its history.</span></span></label>
              <label title={mergeReason} className="flex items-start gap-2 rounded-md border border-border p-3 text-sm opacity-70"><RadioGroupItem value="merge" disabled={mergeUnavailable} /><span><span className="block font-medium">Add to its current conversation</span><span className="text-xs text-muted-foreground">{mergeReason ?? "Send the summary as one message."}</span></span></label>
            </RadioGroup>
          </section>
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between"><Label htmlFor="transfer-draft">Summary</Label><span className="font-mono text-xs tabular-nums text-muted-foreground">{draft.length.toLocaleString()} / {TRANSFER_TEXT_LIMIT.toLocaleString()}</span></div>
            <Textarea id="transfer-draft" value={draft} maxLength={TRANSFER_TEXT_LIMIT} onChange={(event) => setDraft(limitTransferDraft(event.target.value))} placeholder={previewBusy ? "Preparing summary…" : "Summary unavailable. Add a brief to send."} className="min-h-44 resize-y font-mono text-xs leading-relaxed" />
          </section>
          {warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">{warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>}
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" disabled={busy || previewBusy || !token || !targetId || modes.length === 0 || !draft.trim() || !selectedProject} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
