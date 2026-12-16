import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { IconHash, IconUsers } from "@tabler/icons-react";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL, ProviderIcon } from "@/components/agents/provider";
import { AppDialog, ErrorBanner } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  MAX_CHANNEL_NAME_LEN,
  normalizeChannelName,
  selectableChannelAgents,
  validateChannelForm,
} from "@/lib/channels";
import { errorMessage } from "@/lib/runtime/store";
import type { Channel, CreateChannelInput, SessionSummary } from "@/lib/runtime/types";

interface NewChannelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string | null;
  projectLabel: string | null;
  sessions: SessionSummary[];
  onCreate: (input: CreateChannelInput) => Promise<void>;
}

export function NewChannelDialog({
  open,
  onOpenChange,
  projectId,
  projectLabel,
  sessions,
  onCreate,
}: NewChannelDialogProps) {
  const agents = useMemo(() => selectableChannelAgents(sessions, projectId), [sessions, projectId]);
  const [name, setName] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const nameId = useId();
  const ownerFieldId = useId();

  useEffect(() => {
    if (!open) return;
    const defaultIds = agents.map((a) => a.id);
    setName("");
    setMemberIds(defaultIds);
    setOwnerId(defaultIds[0] ?? "");
    setError(null);
  }, [open, agents]);

  const selectedMembers = useMemo(
    () => agents.filter((a) => memberIds.includes(a.id)),
    [agents, memberIds],
  );

  function toggleMember(id: string, checked: boolean) {
    setError(null);
    setMemberIds((prev) => {
      const next = checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id);
      if (!next.includes(ownerId)) {
        setOwnerId(next[0] ?? "");
      } else if (checked && !ownerId) {
        setOwnerId(id);
      }
      return next;
    });
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const validation = validateChannelForm({ name, memberIds, ownerId });
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate({
        name: normalizeChannelName(name),
        projectId,
        memberIds,
        ownerId,
      });
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => { if (!saving) onOpenChange(next); }}
      closable={!saving}
      icon={<IconHash />}
      title="New channel"
      description={
        projectLabel
          ? `Create a team channel for ${projectLabel}.`
          : "Create a team channel with your agents."
      }
      footer={
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="new-channel-form" loading={saving} disabled={agents.length === 0}>
            Create channel
          </Button>
        </>
      }
    >
      <form id="new-channel-form" noValidate onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={nameId}>Name</Label>
          <Input
            id={nameId}
            autoFocus
            maxLength={MAX_CHANNEL_NAME_LEN}
            placeholder="general"
            value={name}
            disabled={saving}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <Label>Members</Label>
            <span>{memberIds.length} selected</span>
          </div>
          {agents.length === 0 ? (
            <p className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              No agents available{projectLabel ? ` in ${projectLabel}` : ""}. Start an agent first.
            </p>
          ) : (
            <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {agents.map((agent) => {
                const checked = memberIds.includes(agent.id);
                return (
                  <label
                    key={agent.id}
                    className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/30"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={saving}
                      onCheckedChange={(value) => toggleMember(agent.id, value === true)}
                    />
                    <AgentAvatar session={agent} size={20} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{agent.title}</span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <ProviderIcon provider={agent.provider} className="size-3" />
                        <span>{PROVIDER_LABEL[agent.provider]}</span>
                        {agent.role === "orchestrator" && <span>· Orchestrator</span>}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ownerFieldId}>Owner</Label>
          <Select
            value={ownerId}
            onValueChange={(value) => {
              setOwnerId(value);
              if (error) setError(null);
            }}
            disabled={saving || selectedMembers.length === 0}
          >
            <SelectTrigger id={ownerFieldId} className="w-full">
              <SelectValue placeholder="Choose channel owner" />
            </SelectTrigger>
            <SelectContent>
              {selectedMembers.map((member) => (
                <SelectItem key={member.id} value={member.id}>
                  <AgentAvatar session={member} size={16} />
                  <span className="truncate">{member.title}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            The owner receives every message that does not @mention another member.
          </p>
        </div>

        {error && <ErrorBanner>{error}</ErrorBanner>}
      </form>
    </AppDialog>
  );
}

interface ChannelMembersDialogProps {
  channel: Channel | null;
  onOpenChange: (open: boolean) => void;
  sessions: SessionSummary[];
  onSave: (channelId: string, memberIds: string[]) => Promise<void>;
}

export function ChannelMembersDialog({
  channel,
  onOpenChange,
  sessions,
  onSave,
}: ChannelMembersDialogProps) {
  const agents = useMemo(
    () => (channel ? selectableChannelAgents(sessions, channel.projectId) : []),
    [sessions, channel],
  );
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!channel) return;
    setMemberIds(channel.memberIds);
    setError(null);
  }, [channel]);

  function toggleMember(id: string, checked: boolean) {
    if (!channel) return;
    if (!checked && id === channel.ownerId) return;
    setError(null);
    setMemberIds((prev) =>
      checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id),
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!channel || saving) return;
    if (memberIds.length === 0) {
      setError("Select at least one member.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(channel.id, memberIds);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open={channel !== null}
      onOpenChange={(next) => { if (!saving) onOpenChange(next); }}
      closable={!saving}
      icon={<IconUsers />}
      title={channel ? `Members of #${channel.name}` : "Members"}
      description="Choose which agents participate in this channel."
      footer={
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="channel-members-form" loading={saving}>
            Save members
          </Button>
        </>
      }
    >
      <form id="channel-members-form" onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {agents.length === 0 ? (
          <p className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
            No active agents available for this channel.
          </p>
        ) : (
          <div className="max-h-64 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {agents.map((agent) => {
              const checked = memberIds.includes(agent.id);
              const isOwner = channel?.ownerId === agent.id;
              return (
                <label
                  key={agent.id}
                  className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/30"
                >
                  <Checkbox
                    checked={checked}
                    disabled={saving || isOwner}
                    onCheckedChange={(value) => toggleMember(agent.id, value === true)}
                  />
                  <AgentAvatar session={agent} size={20} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{agent.title}</span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <ProviderIcon provider={agent.provider} className="size-3" />
                      <span>{PROVIDER_LABEL[agent.provider]}</span>
                    </span>
                  </span>
                  {isOwner && <span className="text-xs text-muted-foreground">Owner</span>}
                </label>
              );
            })}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Change the owner from the channel header before removing the current owner.
        </p>
        {error && <ErrorBanner>{error}</ErrorBanner>}
      </form>
    </AppDialog>
  );
}
