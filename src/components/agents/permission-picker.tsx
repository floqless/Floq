import { useEffect, useState } from "react";
import { IconAlertTriangle, IconChevronDown, IconShieldCheck } from "@/components/icons";
import { askConfirm } from "@/components/ui/ask-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { Spinner } from "@/components/ui/spinner";
import { bypassWarning, permissionChoices, permissionOf, permissionRow, type PermissionChoice } from "@/lib/permission-modes";
import { opensLocalRuntime } from "@/lib/local-runtime";
import { RuntimeError } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { SessionSummary, UserSettings } from "@/lib/runtime/types";

/** What this chat may do without asking. A change restarts its agent, which goes on with the same conversation. */
export function PermissionPicker({ session, name }: { session: SessionSummary; name: string }) {
  const { client, info, openSettings, upsertSession, refresh } = useRuntime();
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    client?.settings?.().then((s) => { if (live) setSettings(s); }).catch(() => undefined);
    return () => { live = false; };
  }, [client]);
  const choices = permissionChoices(session.provider);
  const now = settings ? permissionOf(session.provider, session.permissionMode, settings) : undefined;
  if (!now) return null;
  const openPage = () => openSettings(permissionRow(session.provider));
  const Icon = now.id === "bypass" ? IconAlertTriangle : IconShieldCheck;
  const supported = info?.server.capabilities?.includes("session-permissions");
  if (info && !supported && opensLocalRuntime()) {
    return <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" title="Update Floq's engine to change this here" onClick={() => openSettings("runtime-local-update")}><Icon aria-hidden="true" />{now.label} · Update engine</Button>;
  }
  if (session.archived || !supported) {
    return <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" title="Change it in Permissions" onClick={openPage}><Icon aria-hidden="true" />{now.label}</Button>;
  }

  async function change(next: PermissionChoice) {
    if (!client || busy || (next.id === now!.id && !now!.byDefault)) return;
    // The same prompts as now: the agent does not restart, only Floq's approvals change.
    let force = next.id !== now!.id && (session.state === "starting" || session.activity === "working");
    const ask = (working: boolean) => askConfirm({
      title: next.id === "bypass" ? `Let ${name} work without asking?` : `Switch to ${next.label} now?`,
      description: [next.id === "bypass" && `${bypassWarning(name)} Agents of the same kind that it recruits get this too.`, working && `${name} is still working: what it does now is cut off. Send a message to go on.`].filter(Boolean).join(" "),
      actionLabel: next.id === "bypass" ? "Bypass permissions" : "Switch now", destructive: true,
    });
    if ((force || next.id === "bypass") && !(await ask(force))) return;
    setBusy(true);
    try {
      for (;;) {
        try {
          upsertSession(await client.setPermissionMode(session.id, { mode: next.id, ...(force ? { force: true } : {}) }));
          toast.success(`${name}: ${next.label}`, { description: next.hint });
          break;
        } catch (error) {
          // The runtime reads the turn live, so it can know of work the list does not show yet.
          if (force || !(error instanceof RuntimeError) || error.code !== "session_busy") throw error;
          if (!(await ask(true))) break;
          force = true;
        }
      }
    } catch (error) {
      toast.error("Could not change the permissions", { description: errorMessage(error) });
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" disabled={busy} aria-label={`Permissions: ${now.label}. Change them`}>
          {busy ? <Spinner role="presentation" aria-hidden="true" /> : <Icon aria-hidden="true" />}{now.label}<IconChevronDown className="size-3 shrink-0" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-[min(20rem,calc(100vw-1rem))]">
        <DropdownMenuRadioGroup value={now.byDefault ? "" : now.id} onValueChange={(id) => { const next = choices.find((c) => c.id === id); if (next) void change(next); }}>
          {choices.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id} className="py-1.5">
              <span className="min-w-0"><span className="block font-medium">{c.label}</span><span className="block text-xs text-muted-foreground">{c.hint}</span></span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openPage}>What new chats start with</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
