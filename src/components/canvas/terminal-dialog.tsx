import { useEffect, useRef, useState } from "react";
import { IconArrowsMaximize, IconPlayerPlay, IconRefresh, IconRoute, IconX } from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatModelDecision, modelDecisionVisible, shortModelDecision } from "@/lib/model-decision";
import { ActivityIndicator } from "@/components/agents/activity-indicator";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import { RoleGlyph, roleLabel, roleThemeProps } from "@/lib/role-icons";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { ProviderMark } from "@/components/agents/provider-mark";
import { providerThemeProps } from "@/lib/provider-theme";
import SessionTerminal, { STATE_DOT } from "@/components/agents/session-terminal";
import SessionProviderSwitch from "@/components/agents/session-provider-switch";
import { FloqSurface } from "@/components/ui/floq-surface";
import { cn } from "cn";
import type { SessionSummary } from "@/lib/runtime/types";

interface Props {
  session: SessionSummary | null;
  waking: boolean;
  onClose: () => void;
  onFullView: (session: SessionSummary) => void;
  onWake: (session: SessionSummary) => void;
  onCloseFocus: () => void;
}

/** Hosts the session's normal interactive SessionTerminal in a large dialog; the canvas mirror pauses while it is open. */
export default function TerminalDialog({ session, waking, onClose, onFullView, onWake, onCloseFocus }: Props) {
  // A sleeping or stopped agent is woken when its terminal is opened (once per open).
  const wokenFor = useRef<string | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!session) { wokenFor.current = null; return; }
    if (wokenFor.current === session.id) return;
    wokenFor.current = session.id;
    if (session.state !== "running" && session.state !== "starting") onWake(session);
  }, [session, onWake]);

  const dormant = !!session && session.state !== "running" && session.state !== "starting";
  const decisionHint = session?.modelDecision ? formatModelDecision(session.modelDecision) : null;
  const decisionBadge = session?.modelDecision && modelDecisionVisible(session) ? shortModelDecision(session.modelDecision) : null;
  return (
    <Dialog open={session !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        {...(session ? providerThemeProps(session.provider) : undefined)}
        showCloseButton={false}
        overlayBackdropBlur={false}
        className="provider-frame terminal-dialog-shell flex h-[min(780px,88vh)] w-[min(1200px,92vw)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-none"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => { event.preventDefault(); onCloseFocus(); }}
        // Esc belongs to the TUI while the terminal has focus.
        onEscapeKeyDown={(event) => { if ((event.target as HTMLElement | null)?.closest?.(".xterm")) event.preventDefault(); }}
      >
        {session && (
          <>
            <FloqSurface className="provider-header terminal-dialog-toolbar flex h-12 shrink-0 items-center gap-2 rounded-t-[inherit] rounded-b-none border-b border-border/70 px-3">
              <AgentAvatar session={session} size={20} badge={false} />
              <ProviderMark provider={session.provider} />
              <DialogTitle className="min-w-0 flex-1 truncate text-sm font-medium leading-none" title={session.title}>{session.title}</DialogTitle>
              <DialogDescription className="sr-only">{PROVIDER_LABEL[session.provider]} terminal</DialogDescription>
              <span className={cn("size-2 shrink-0 rounded-full", STATE_DOT[session.state])} title={session.state} />
              <Badge variant="outline" className="h-5 shrink-0 text-[10px] font-normal capitalize leading-none">{session.state}</Badge>
              <ActivityIndicator session={session} className="self-center" />
              {session.role && <Badge variant="outline" {...roleThemeProps(session.role)} data-testid="role-chip" className="role-chip h-5 shrink-0 gap-1 text-[10px] font-normal leading-none"><RoleGlyph roleId={session.role} size={11} />{roleLabel(session.role)}</Badge>}
              {decisionBadge && decisionHint && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge
                      variant="outline"
                      data-testid="model-decision"
                      title={decisionHint}
                      aria-label={decisionHint}
                      className="hidden h-5 min-w-0 max-w-[12rem] shrink gap-1 overflow-hidden text-[10px] font-normal leading-none text-muted-foreground sm:inline-flex"
                    >
                      <IconRoute size={11} className="shrink-0" aria-hidden="true" />
                      <span className="min-w-0 truncate">{decisionBadge}</span>
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>{decisionHint}</TooltipContent>
                </Tooltip>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <div ref={setActionsSlot} className="flex shrink-0 items-center gap-1 empty:hidden" />
                <SessionProviderSwitch key={session.id} session={session} compact />
                {dormant && (
                  <Button type="button" size="xs" variant="secondary" disabled={waking} onClick={() => onWake(session)}>
                    {waking ? <Spinner /> : session.state === "sleeping" ? <IconPlayerPlay size={12} /> : <IconRefresh size={12} />}
                    {session.state === "sleeping" ? "Wake agent" : "Restart agent"}
                  </Button>
                )}
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Open in full view" title="Open in full view" onClick={() => onFullView(session)}><IconArrowsMaximize size={16} /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" title="Close (Esc)" onClick={onClose}><IconX size={16} /></Button>
              </div>
            </FloqSurface>
            <div className="terminal-dialog-body relative min-h-0 flex-1 overflow-hidden">
              <SessionTerminal key={session.id} sessionId={session.id} active titlebarActions={false} titlebarTitle={false} actionsSlot={actionsSlot} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
