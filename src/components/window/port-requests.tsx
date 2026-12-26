import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconAlertTriangle, IconPlugConnected } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useActiveForwardSession } from "@/components/window/manual-forward-form";
import { portForwardingSupported, startForward, stopForward, usePortForwarding } from "@/lib/port-forwarding";
import { createAnswerGuard } from "@/lib/answer-guard";
import { dismissPortRequest, endPortRequest, removePortRequest, reopenPortRequest, beginPortAnswer, settlePortAnswer, usePortRequestSync, usePortRequests, useShownPortRequest, type PortRequestItem } from "@/lib/port-requests";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";

const RING_R = 9;
const RING_C = 2 * Math.PI * RING_R;

/** Whole seconds left until `deadline`, re-rendered twice a second while mounted and pending. */
function useSecondsLeft(deadline: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [deadline, active]);
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** Ring plus seconds. Updates in steps (no animation), so it is reduced-motion safe by construction. Hidden from AT; see the status text. */
export function Countdown({ seconds, total }: { seconds: number; total: number }) {
  const fraction = total > 0 ? Math.min(1, seconds / total) : 0;
  return (
    <span aria-hidden="true" data-slot="port-countdown" className="relative inline-flex size-7 shrink-0 items-center justify-center text-[10px] font-medium tabular-nums">
      <svg viewBox="0 0 24 24" className="absolute inset-0 -rotate-90">
        <circle cx="12" cy="12" r={RING_R} fill="none" strokeWidth="2" className="stroke-border" />
        <circle cx="12" cy="12" r={RING_R} fill="none" strokeWidth="2" strokeLinecap="round" className={seconds <= 10 ? "stroke-destructive" : "stroke-foreground/70"} strokeDasharray={RING_C} strokeDashoffset={RING_C * (1 - fraction)} />
      </svg>
      <span className="relative">{seconds}</span>
    </span>
  );
}

/** Polite, sparse announcements: once when the request appears, then at 30s and 10s. Never every tick. */
function useAnnouncement(item: PortRequestItem, seconds: number): string {
  const { request } = item;
  const bucket = seconds <= 10 ? 10 : seconds <= 30 ? 30 : 0;
  const key = `${item.state}:${bucket}`;
  const last = useRef({ key: "", text: "" });
  if (last.current.key !== key) {
    const text = item.state === "expired"
      ? `Port request for ${request.port} expired.`
      : item.state === "answered" ? `Port request for ${request.port} is no longer waiting.`
      : bucket === 0
        ? `${request.agentName} asks to open port ${request.port}. Expires in ${Math.round(request.timeoutMs / 1000)} seconds.`
        : `${bucket} seconds left to answer for port ${request.port}.`;
    last.current = { key, text };
  }
  return last.current.text;
}

function describe(item: PortRequestItem): string {
  const { request } = item;
  return `${request.agentName} wants to open ${request.protocol.toUpperCase()} port ${request.port}.`;
}

/**
 * One request with Allow / Deny. Used in the dialog (the one it shows) and in the footer popover (all of them).
 * `place` changes when the card may have moved on screen: a click that was meant for what was there before is then ignored.
 */
export function PortRequestCard({ item, client, place = "", autoFocusDeny = false, closeLabel = "Dismiss" }: { item: PortRequestItem; client: RuntimeClient | null; place?: string; autoFocusDeny?: boolean; closeLabel?: string }) {
  const { request } = item;
  const ended = item.state !== "pending";
  const seconds = useSecondsLeft(item.deadline, !ended);
  const [guard] = useState(() => createAnswerGuard());
  const guardKey = `${request.id}|${place}`;
  useLayoutEffect(() => { guard.show(guardKey); }, [guard, guardKey]);
  const live = useAnnouncement(item, seconds);
  const { forwarded } = usePortForwarding();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const owner = forwarded[request.port];
  const alreadyHere = owner === request.sessionId;
  const blockedBy = !portForwardingSupported
    ? "Opening a port needs the Floq desktop app. You can still deny."
    : owner && !alreadyHere ? `Port ${request.port} is already forwarded from another session.`
    : null;
  const needsAck = request.privileged && !alreadyHere;
  const canAllow = !!client && !ended && !blockedBy && !busy && (!needsAck || understood);

  async function answer(decision: "allow" | "deny") {
    if (!client || busy || ended || !guard.take(guardKey)) return;
    setBusy(decision);
    setError(null);
    beginPortAnswer(request.id);
    try {
      if (decision === "deny") {
        await client.resolvePortRequest(request.id, { decision: "deny" });
        removePortRequest(request.id);
        return;
      }
      let opened = false;
      if (!alreadyHere) {
        try {
          // Ports below 1024 can only be tunnelled when the session really listens on them (no manual mode).
          await startForward(client, request.sessionId, request.port, request.port >= 1024);
          opened = true;
        } catch (failure) {
          await client.resolvePortRequest(request.id, { decision: "error", message: errorMessage(failure) }).catch(() => undefined);
          removePortRequest(request.id);
          toast.error(`Could not open port ${request.port}`, { description: errorMessage(failure) });
          return;
        }
      }
      try {
        await client.resolvePortRequest(request.id, { decision: "allow" });
      } catch {
        // The runtime already ended the request (timeout, agent gone): undo what we opened.
        try {
          if (opened) await stopForward(request.port);
          setError(alreadyHere ? "This request had already ended." : `This request had already ended, so port ${request.port} was closed again.`);
        } catch (failure) {
          setError(`This request had already ended, but port ${request.port} could not be closed and may still be open. Stop it from Network in the footer. ${errorMessage(failure)}`);
        }
        settlePortAnswer(request.id);
        endPortRequest(request.id, "answered");
        return;
      }
      removePortRequest(request.id);
      toast.success(`Forwarding localhost:${request.port}`, {
        icon: <IconPlugConnected className="size-4" aria-hidden="true" />,
        description: "Open it in a browser on this computer.",
      });
    } catch (failure) {
      settlePortAnswer(request.id);
      // Only the runtime's "no such request" means that it is over; after any other failure it can be answered again.
      if (/not found|no longer pending|404|409/i.test(errorMessage(failure))) endPortRequest(request.id, "answered");
      else setError(errorMessage(failure));
    } finally {
      settlePortAnswer(request.id);
      guard.release(guardKey);
      setBusy(null);
    }
  }

  return (
    <div data-slot="port-request" data-state={item.state} className="flex flex-col gap-3" onKeyDown={(event) => {
      // A key held down since before this card appeared must not press its buttons.
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    }}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><IconPlugConnected size={16} aria-hidden="true" /></span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium text-pretty">{describe(item)}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <dt>Agent</dt><dd className="truncate text-foreground">{request.agentName}</dd>
            <dt>Port</dt><dd className="text-foreground tabular-nums">{request.port} ({request.protocol.toUpperCase()}) to localhost:{request.port}</dd>
            {request.purpose && (<><dt>Purpose</dt><dd className="text-pretty text-foreground">{request.purpose}</dd></>)}
          </dl>
        </div>
        {ended ? <span className="shrink-0 text-xs text-muted-foreground">{item.state === "expired" ? "Expired" : "Ended"}</span> : <Countdown seconds={seconds} total={Math.round(request.timeoutMs / 1000)} />}
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">{!ended ? `${seconds}s left. No answer cancels the request.`
        : item.state === "expired" ? "This request expired or was cancelled before it was answered." : "This request was answered somewhere else, or it expired."}</p>
      {request.privileged && (
        <p className="flex items-start gap-1.5 text-xs"><IconAlertTriangle size={14} className="mt-px shrink-0 text-destructive" aria-hidden="true" />Privileged port (below 1024), normally reserved for system services.</p>
      )}
      {needsAck && !ended && (
        <label className="flex items-center gap-2 text-xs"><Checkbox checked={understood} onCheckedChange={(value) => setUnderstood(value === true)} />I understand this is a privileged port</label>
      )}
      {blockedBy && !ended && <p className="text-xs text-muted-foreground">{blockedBy}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        {ended ? (
          <Button type="button" variant="secondary" size="sm" data-autofocus={autoFocusDeny ? "" : undefined} onClick={() => removePortRequest(request.id)}>{closeLabel}</Button>
        ) : (
          <>
            <Button type="button" variant="secondary" size="sm" data-autofocus={autoFocusDeny ? "" : undefined} disabled={!client || !!busy} onClick={() => void answer("deny")}>Deny</Button>
            <Button type="button" size="sm" disabled={!canAllow} onClick={() => void answer("allow")}>{busy === "allow" ? "Opening..." : "Allow"}</Button>
          </>
        )}
      </div>
      <span role="status" aria-live="polite" className="sr-only">{live}</span>
    </div>
  );
}

/** Mounted once at the app root: syncs requests and shows one in a dialog. It stays in front until the user answers it or moves on. */
export function PortRequestHost() {
  const { client } = useActiveForwardSession();
  usePortRequestSync(client);
  const items = usePortRequests();
  const current = useShownPortRequest();
  const body = useRef<HTMLDivElement>(null);
  const currentId = current?.request.id;
  const currentState = current?.state;
  useEffect(() => {
    // Another request came in front, or this one ended: focus Deny or the way out, never Allow.
    if (!currentId) return;
    const frame = requestAnimationFrame(() => body.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [currentId, currentState]);
  if (!current) return null;
  const pending = items.filter((item) => item.state === "pending");
  const others = pending.filter((item) => item.request.id !== current.request.id);
  const waiting = others.length;
  /** The one after this in the queue, going round. */
  const next = pending[(pending.findIndex((item) => item.request.id === current.request.id) + 1) % Math.max(1, pending.length)];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) dismissPortRequest(current.request.id); }}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          // Land on Deny: a stray Enter or Space while typing in the terminal must never grant access.
          event.preventDefault();
          body.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Open a port?</DialogTitle>
          <DialogDescription>An agent is asking to reach a port from this computer. Nothing is opened unless you allow it.{waiting > 0 ? ` ${waiting} more waiting.` : ""}</DialogDescription>
        </DialogHeader>
        <div ref={body}><PortRequestCard key={current.request.id} item={current} client={client} autoFocusDeny closeLabel={others.some((item) => !item.dismissed) ? "Next request" : "Close"} /></div>
        <DialogFooter className="bg-transparent text-xs text-muted-foreground sm:justify-start">
          <span className="flex-1">Esc decides later from Network in the footer.</span>
          {current.state === "pending" && waiting > 0 && <Button type="button" variant="ghost" size="xs" onClick={() => reopenPortRequest(next.request.id)}>Next request</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
