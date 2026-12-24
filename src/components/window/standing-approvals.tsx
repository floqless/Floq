import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconClock,
  IconPlus,
  IconShieldCheck,
  IconShieldLock,
  IconShieldOff,
} from "@tabler/icons-react";
import { keepFocus } from "@/components/permissions/keep-focus";
import { toast } from "sonner";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { PROVIDER_LABEL } from "@/components/agents/provider";
import { AppDialog, ErrorBanner } from "@/components/ui/app-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { relativeTime } from "@/lib/notifications";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { SessionSummary, StandingApprovalStatus, StandingApprovalUse, StandingApprovalView } from "@/lib/runtime/types";
import {
  MAX_STANDING_NOTE_LEN,
  MAX_STANDING_USES,
  dangerTokens,
  defaultNextTenAmLocal,
  formatLocalDateTimeInput,
  formatUntilTime,
  formatUsesCount,
  validateStandingApprovalDraft,
  type StandingApprovalDraft,
  type StandingApprovalFieldErrors,
} from "@/lib/standing-approvals";
import {
  closeNewStandingApproval,
  openNewStandingApproval,
  refreshStandingApprovals,
  upsertStandingApproval,
  useStandingApprovalsState,
  useStandingApprovalsSync,
  type StandingApprovalUsedEvent,
} from "@/lib/standing-approvals-store";

const STATUS_BADGE: Record<StandingApprovalStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  expired: { label: "Expired", className: "border-border bg-muted/60 text-muted-foreground" },
  revoked: { label: "Revoked", className: "border-border bg-muted/60 text-muted-foreground" },
  used_up: { label: "Used up", className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
};

function formatFullLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function makeInitialDraft(prefillSessionId: string | null, agents: readonly SessionSummary[]): StandingApprovalDraft {
  const sessionId = prefillSessionId && agents.some((a) => a.id === prefillSessionId)
    ? prefillSessionId
    : prefillSessionId ?? (agents.length === 1 ? agents[0].id : "");
  return {
    sessionId,
    includeSubagents: false,
    patternsText: "",
    expiresAtLocal: formatLocalDateTimeInput(defaultNextTenAmLocal()),
    maxUsesText: "",
    note: "",
  };
}

/** Expandable per-grant audit log loaded lazily on open and refreshed whenever a new use arrives. */
function StandingApprovalAudit({ standingId, usesCount, version }: { standingId: string; usesCount: number; version: number }) {
  const { client } = useRuntime();
  const regionId = useId();
  const [open, setOpen] = useState(false);
  const [uses, setUses] = useState<StandingApprovalUse[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadUses = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      setUses(await client.standingApprovalUses(standingId));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [client, standingId]);

  useEffect(() => {
    if (open) void loadUses();
  }, [open, version, loadUses]);

  return (
    <div className="pt-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:outline-none"
      >
        <IconChevronDown size={14} aria-hidden="true" className={cn("transition-transform", !open && "-rotate-90")} />
        <span>Audit log ({usesCount})</span>
      </button>

      {open && (
        <div id={regionId} className="mt-2 rounded-xl border border-border bg-muted/30 p-2.5">
          {loading && !uses ? (
            <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
              <Spinner />
              <span>Loading uses…</span>
            </div>
          ) : error ? (
            <div role="alert" className="flex items-center justify-between gap-2 text-xs text-destructive">
              <span>{error}</span>
              <Button type="button" variant="outline" size="xs" onClick={() => void loadUses()}>Retry</Button>
            </div>
          ) : !uses || uses.length === 0 ? (
            <p className="text-xs text-muted-foreground">No automatic grants recorded yet.</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {uses.map((use) => (
                <li key={use.approvalId} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">{use.sessionName}</span>
                    <span className="text-muted-foreground" title={formatFullLocal(use.at)}>
                      {relativeTime(use.at)}
                    </span>
                  </div>
                  <code className="block break-words rounded bg-background/70 px-2 py-1 font-mono text-[11px] text-foreground">
                    {use.action}
                  </code>
                  <p className="text-[11px] text-muted-foreground">
                    Matched <code className="font-mono text-foreground/80">{use.pattern}</code>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** List rendered in Permissions > Active now: grants in force first, ended ones (with their audit logs) folded below. */
export function StandingApprovalsPanel() {
  const { client, sessions, projects } = useRuntime();
  const { items, loaded, loading, supported, error, useVersions } = useStandingApprovalsState();
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    // After a failure the person decides (Retry): asking again here would repeat without pause.
    if (client && !loaded && !loading && !error) {
      void refreshStandingApprovals(client);
    }
  }, [client, loaded, loading, error]);

  const sessionMap = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p.displayName?.trim() || p.name])),
    [projects],
  );

  async function handleRevoke(item: StandingApprovalView, button: HTMLElement) {
    if (!client || revokingId) return;
    const refocus = keepFocus(button);
    setRevokingId(item.id);
    try {
      const updated = await client.revokeStandingApproval(item.id);
      upsertStandingApproval(updated);
      toast.success("Standing approval revoked", {
        description: `${item.session.name} will ask before running these actions again.`,
      });
    } catch (err) {
      toast.error("Could not revoke standing approval", { description: errorMessage(err) });
    } finally {
      setRevokingId(null);
      refocus();
    }
  }

  if (supported === false) {
    return (
      <div className="px-4 py-3 text-xs text-muted-foreground" data-slot="standing-approvals-unavailable">
        Standing approvals are not available on this runtime yet. Update the runtime to use them.
      </div>
    );
  }

  if (error && !loaded) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="text-xs text-destructive">{error}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void refreshStandingApprovals(client)}>
          Retry
        </Button>
      </div>
    );
  }

  if (!loaded && loading) {
    return (
      <div role="status" aria-label="Loading standing approvals" className="flex items-center justify-center p-6">
        <Spinner />
      </div>
    );
  }

  const stale = error !== null;
  const lastKnown = stale && (
    <div role="alert" data-slot="standing-approvals-stale" className="flex flex-wrap items-center justify-between gap-3 px-[18px] py-3">
      <p className="text-xs text-destructive">Could not refresh. This is the last known list, and a rule may have ended or changed since: {error}</p>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void refreshStandingApprovals(client)}>Retry</Button>
    </div>
  );

  if (items.length === 0) {
    if (lastKnown) return lastKnown;
    return (
      <div className="px-4 py-3 text-xs text-muted-foreground" data-slot="standing-approvals-empty">
        No standing approvals yet. Create one to let a specific agent run matching actions without prompting until a chosen time.
      </div>
    );
  }

  const active = items.filter((item) => item.status === "active");
  const ended = items.filter((item) => item.status !== "active");
  const row = (item: StandingApprovalView) => {
    const session = sessionMap.get(item.session.id);
    const projectName = item.session.projectName ?? (item.session.projectId ? projectMap.get(item.session.projectId) ?? null : null);
    const badge = STATUS_BADGE[item.status];
    const dangerousSet = new Set(item.dangerousPatterns);
    const isActive = item.status === "active";

    return (
      <div
        key={item.id}
        role="listitem"
        data-slot="standing-approval-row"
        data-status={item.status}
        className={cn("flex flex-col gap-2.5 px-[18px] py-3.5", !isActive && "opacity-75")}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {session ? (
              <AgentAvatar session={session} size={20} />
            ) : (
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <IconShieldLock size={13} aria-hidden="true" />
              </span>
            )}
            <span className="truncate text-sm font-medium">{item.session.name}</span>
            {projectName && <span className="truncate text-xs text-muted-foreground">· {projectName}</span>}
            {item.includeSubagents && (
              <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
                + subagents
              </Badge>
            )}
            <Badge variant="outline" className={cn("h-5 px-1.5 text-[10px] font-medium", badge.className)}>
              {badge.label}{isActive && stale && ", last known"}
            </Badge>
          </div>
          {isActive && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={revokingId !== null}
              data-stop=""
              onClick={(event) => void handleRevoke(item, event.currentTarget)}
              className="h-7 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              {revokingId === item.id ? <Spinner /> : <IconShieldOff size={14} aria-hidden="true" />}
              Revoke<span className="sr-only"> standing approval of {item.session.name}</span>
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1" title={`Expires ${formatFullLocal(item.expiresAt)}`}>
            <IconClock size={12} aria-hidden="true" />
            Until {formatUntilTime(item.expiresAt)}
          </span>
          <span>Uses {formatUsesCount(item.uses, item.maxUses)}</span>
          {item.lastUsedAt && (
            <span title={formatFullLocal(item.lastUsedAt)}>Last used {relativeTime(item.lastUsedAt)}</span>
          )}
          {item.revokedAt && (
            <span title={formatFullLocal(item.revokedAt)}>Revoked {relativeTime(item.revokedAt)}</span>
          )}
        </div>

        {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}

        <div className="flex flex-wrap gap-1.5">
          {item.patterns.map((pattern, idx) => {
            const isDanger = dangerousSet.has(pattern) || dangerTokens(pattern).length > 0;
            return (
              <code
                key={`${idx}-${pattern}`}
                className={cn(
                  "inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] break-all",
                  isDanger
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : "border-border bg-muted/50 text-foreground",
                )}
              >
                {isDanger && <IconAlertTriangle size={12} aria-hidden="true" className="shrink-0" />}
                {pattern}
              </code>
            );
          })}
        </div>

        <StandingApprovalAudit
          standingId={item.id}
          usesCount={item.uses}
          version={useVersions[item.id] ?? 0}
        />
      </div>
    );
  };

  return (
    <>
      {lastKnown}
      {active.length > 0
        ? <div role="list" aria-label="Standing approvals" className="divide-y divide-border p-0!">{active.map(row)}</div>
        : <div className="text-xs text-muted-foreground">No standing approval is active.</div>}
      {ended.length > 0 && (
        <details>
          <summary className="cursor-pointer px-[18px] py-3.5 text-sm font-medium select-none">Ended standing approvals ({ended.length})</summary>
          <div role="list" aria-label="Ended standing approvals" className="divide-y divide-border border-t border-border">{ended.map(row)}</div>
        </details>
      )}
    </>
  );
}

/** Trigger button in Permissions > Active now. */
export function NewStandingApprovalButton({ sessionId }: { sessionId?: string | null }) {
  const { supported } = useStandingApprovalsState();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={supported === false}
      onClick={() => openNewStandingApproval(sessionId ?? null)}
    >
      <IconPlus size={14} aria-hidden="true" />
      New standing approval
    </Button>
  );
}

/** Two-step dialog (configure -> review summary -> grant). Reachable from Permissions and agent context menus. */
export function NewStandingApprovalDialog() {
  const { client, sessions, projects } = useRuntime();
  const { dialogOpen, dialogPrefillSessionId } = useStandingApprovalsState();

  const agents = useMemo(
    () => sessions.filter((s) => s.provider !== "shell" && !s.archived),
    [sessions],
  );
  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p.displayName?.trim() || p.name])),
    [projects],
  );

  const [step, setStep] = useState<"edit" | "summary">("edit");
  const [draft, setDraft] = useState<StandingApprovalDraft>(() => makeInitialDraft(null, []));
  const [fieldErrors, setFieldErrors] = useState<StandingApprovalFieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const agentSelectId = useId();
  const subagentsId = useId();
  const patternsId = useId();
  const untilId = useId();
  const maxUsesId = useId();
  const noteId = useId();

  useEffect(() => {
    if (!dialogOpen) return;
    setStep("edit");
    setDraft(makeInitialDraft(dialogPrefillSessionId, agents));
    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(false);
    // Reset only when opening or when prefill changes while closed/opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogOpen, dialogPrefillSessionId]);

  const liveValidation = useMemo(() => validateStandingApprovalDraft(draft), [draft]);
  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === draft.sessionId) ?? sessions.find((s) => s.id === draft.sessionId) ?? null,
    [agents, sessions, draft.sessionId],
  );
  const selectedProjectName = selectedAgent?.projectId ? projectMap.get(selectedAgent.projectId) ?? null : null;

  function applyQuickUntil(target: Date) {
    setDraft((prev) => ({ ...prev, expiresAtLocal: formatLocalDateTimeInput(target) }));
    setFieldErrors((prev) => ({ ...prev, expiresAt: undefined }));
  }

  function handleReview(event: FormEvent) {
    event.preventDefault();
    const check = validateStandingApprovalDraft(draft, new Date());
    if (!check.input) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setSubmitError(null);
    setStep("summary");
  }

  async function handleGrant() {
    if (!client || submitting) return;
    const check = validateStandingApprovalDraft(draft, new Date());
    if (!check.input) {
      setFieldErrors(check.errors);
      setStep("edit");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await client.createStandingApproval(check.input);
      upsertStandingApproval(created);
      closeNewStandingApproval();
      toast.success("Standing approval granted", {
        icon: <IconShieldCheck className="size-4" aria-hidden="true" />,
        description: `${created.session.name} · until ${formatUntilTime(created.expiresAt)}`,
      });
    } catch (err) {
      setSubmitError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const nowForBounds = new Date();
  const minLocal = formatLocalDateTimeInput(new Date(nowForBounds.getTime() + 60_000));
  const maxLocal = formatLocalDateTimeInput(new Date(nowForBounds.getTime() + 24 * 60 * 60_000));

  return (
    <AppDialog
      open={dialogOpen}
      onOpenChange={(open) => {
        if (!open && !submitting) closeNewStandingApproval();
      }}
      closable={!submitting}
      size="md"
      icon={<IconShieldCheck aria-hidden="true" />}
      title={step === "edit" ? "New standing approval" : "Review standing approval"}
      description={
        step === "edit"
          ? "Pre-approve specific actions for one agent until a chosen time (up to 24 hours)."
          : "Confirm what this agent will be allowed to do without prompting you."
      }
      footer={
        step === "edit" ? (
          <>
            <Button type="button" variant="outline" onClick={closeNewStandingApproval}>
              Cancel
            </Button>
            <Button type="submit" form="standing-approval-form" disabled={agents.length === 0}>
              Review grant
            </Button>
          </>
        ) : (
          <>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => setStep("edit")}>
              Back
            </Button>
            <Button type="button" disabled={submitting} onClick={() => void handleGrant()}>
              {submitting && <Spinner />}
              Grant
            </Button>
          </>
        )
      }
    >
      {step === "edit" ? (
        <form id="standing-approval-form" noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={agentSelectId}>Agent</Label>
            {agents.length === 0 ? (
              <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Create an agent session first before granting a standing approval.
              </p>
            ) : (
              <Select
                value={draft.sessionId}
                onValueChange={(value) => {
                  setDraft((prev) => ({ ...prev, sessionId: value }));
                  setFieldErrors((prev) => ({ ...prev, sessionId: undefined }));
                }}
              >
                <SelectTrigger id={agentSelectId} className="w-full" aria-invalid={Boolean(fieldErrors.sessionId)}>
                  <SelectValue placeholder="Select an agent" />
                </SelectTrigger>
                <SelectContent>
                  {agents.map((agent) => {
                    const project = agent.projectId ? projectMap.get(agent.projectId) : null;
                    return (
                      <SelectItem key={agent.id} value={agent.id}>
                        <span className="flex min-w-0 items-center gap-2">
                          <AgentAvatar session={agent} size={16} badge={false} />
                          <span className="truncate font-medium">{agent.title}</span>
                          <span className="truncate text-xs text-muted-foreground">
                            {project ? `${project} · ` : ""}{PROVIDER_LABEL[agent.provider]}
                          </span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
            {fieldErrors.sessionId && (
              <p role="alert" className="text-xs text-destructive">{fieldErrors.sessionId}</p>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5">
            <div className="min-w-0 flex-1">
              <Label htmlFor={subagentsId} className="text-sm font-medium">Include subagents</Label>
              <p className="text-xs text-muted-foreground">
                Also covers subagents recruited by this agent.
              </p>
            </div>
            <Switch
              id={subagentsId}
              checked={draft.includeSubagents}
              onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, includeSubagents: checked }))}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={patternsId}>Allowed actions</Label>
            <Textarea
              id={patternsId}
              rows={4}
              value={draft.patternsText}
              placeholder={"git push origin feature/*\ngh pr create --base develop --head *"}
              aria-invalid={Boolean(fieldErrors.patterns)}
              className="font-mono text-xs"
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, patternsText: e.target.value }));
                setFieldErrors((prev) => ({ ...prev, patterns: undefined }));
              }}
            />
            <p className="text-xs text-muted-foreground">
              One pattern per line (1–20). Use <code className="rounded bg-muted px-1 font-mono">*</code> to match one argument (no spaces). Dangerous tokens must be written explicitly and are never matched by <code className="rounded bg-muted px-1 font-mono">*</code>.
            </p>
            {fieldErrors.patterns && (
              <p role="alert" className="text-xs text-destructive">{fieldErrors.patterns}</p>
            )}
            {liveValidation.dangerous.length > 0 && (
              <div
                role="alert"
                data-slot="standing-danger-warning"
                className="flex flex-col gap-1.5 rounded-xl border border-destructive/45 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <IconAlertTriangle size={14} aria-hidden="true" className="shrink-0" />
                  <span>Dangerous action pattern detected</span>
                </div>
                <p className="text-destructive/90">
                  These patterns explicitly include high-risk tokens and will be approved without asking you:
                </p>
                <ul className="space-y-1 pl-1">
                  {liveValidation.dangerous.map((match) => (
                    <li key={match.pattern} className="flex flex-wrap items-center gap-1.5">
                      <code className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[11px]">{match.pattern}</code>
                      <span className="text-[11px]">({match.tokens.join(", ")})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={untilId}>Until (local time, max 24h)</Label>
              <Input
                id={untilId}
                type="datetime-local"
                min={minLocal}
                max={maxLocal}
                value={draft.expiresAtLocal}
                aria-invalid={Boolean(fieldErrors.expiresAt)}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, expiresAtLocal: e.target.value }));
                  setFieldErrors((prev) => ({ ...prev, expiresAt: undefined }));
                }}
              />
              <div className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => applyQuickUntil(defaultNextTenAmLocal())}
                >
                  Next 10:00
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => applyQuickUntil(new Date(Date.now() + 2 * 60 * 60_000))}
                >
                  +2h
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => applyQuickUntil(new Date(Date.now() + 8 * 60 * 60_000))}
                >
                  +8h
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => applyQuickUntil(new Date(Date.now() + 24 * 60 * 60_000 - 60_000))}
                >
                  +24h
                </Button>
              </div>
              {fieldErrors.expiresAt && (
                <p role="alert" className="text-xs text-destructive">{fieldErrors.expiresAt}</p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={maxUsesId}>Max uses (optional)</Label>
              <Input
                id={maxUsesId}
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_STANDING_USES}
                step={1}
                placeholder="No cap"
                value={draft.maxUsesText}
                aria-invalid={Boolean(fieldErrors.maxUses)}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, maxUsesText: e.target.value }));
                  setFieldErrors((prev) => ({ ...prev, maxUses: undefined }));
                }}
              />
              <p className="text-xs text-muted-foreground">Leave blank for no use limit (1–{MAX_STANDING_USES}).</p>
              {fieldErrors.maxUses && (
                <p role="alert" className="text-xs text-destructive">{fieldErrors.maxUses}</p>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={noteId}>Note (optional)</Label>
            <Input
              id={noteId}
              maxLength={MAX_STANDING_NOTE_LEN}
              placeholder="Why this grant exists (e.g. Overnight branch pushes)"
              value={draft.note}
              aria-invalid={Boolean(fieldErrors.note)}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, note: e.target.value }));
                setFieldErrors((prev) => ({ ...prev, note: undefined }));
              }}
            />
            {fieldErrors.note && (
              <p role="alert" className="text-xs text-destructive">{fieldErrors.note}</p>
            )}
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-4" data-slot="standing-approval-summary">
          <div className="rounded-xl border border-border bg-muted/40 p-4">
            <p className="text-sm font-medium text-foreground">
              Agent <span className="font-semibold">{selectedAgent?.title ?? "Selected agent"}</span>
              {selectedProjectName ? ` (${selectedProjectName})` : ""}
              {draft.includeSubagents ? " and its subagents" : ""} may, without asking you, until{" "}
              <span className="font-semibold tabular-nums">
                {liveValidation.expiresDate ? formatUntilTime(liveValidation.expiresDate) : "—"}
              </span>
              :
            </p>
            <ul className="mt-3 space-y-1.5">
              {liveValidation.patterns.map((pattern, idx) => {
                const tokens = dangerTokens(pattern);
                const risky = tokens.length > 0;
                return (
                  <li key={`${idx}-${pattern}`} className="flex items-start gap-2 text-xs">
                    <span aria-hidden="true" className="mt-0.5 text-muted-foreground">•</span>
                    <code
                      className={cn(
                        "rounded border px-1.5 py-0.5 font-mono break-all",
                        risky
                          ? "border-destructive/40 bg-destructive/10 text-destructive"
                          : "border-border bg-background/80 text-foreground",
                      )}
                    >
                      {pattern}
                    </code>
                    {risky && (
                      <span className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-destructive">
                        <IconAlertTriangle size={12} aria-hidden="true" />
                        {tokens.join(", ")}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground tabular-nums">
              {liveValidation.maxUses !== null
                ? `Uses ≤ ${liveValidation.maxUses}`
                : "No use cap (rate-limited to 30 automatic grants per 10 minutes)"}
              {liveValidation.expiresDate ? ` · Expires ${formatFullLocal(liveValidation.expiresDate.toISOString())}` : ""}
            </p>
            {draft.note.trim() && (
              <p className="mt-2 border-t border-border/70 pt-2 text-xs text-muted-foreground">
                Note: {draft.note.trim()}
              </p>
            )}
          </div>

          {liveValidation.dangerous.length > 0 && (
            <ErrorBanner>
              One or more patterns explicitly include dangerous tokens ({[...new Set(liveValidation.dangerous.flatMap((d) => d.tokens))].join(", ")}). You can revoke this grant at any time in Settings › Agents.
            </ErrorBanner>
          )}

          {submitError && <ErrorBanner>{submitError}</ErrorBanner>}
        </div>
      )}
    </AppDialog>
  );
}

/** Mounted once at the app root: syncs standing approval WS frames, shows use toasts, and hosts the New dialog. */
export function StandingApprovalHost() {
  const { client, openSettings } = useRuntime();

  const onUsed = useCallback(
    (event: StandingApprovalUsedEvent) => {
      toast(`Standing approval used · ${event.sessionName}`, {
        id: `standing-approval-used-${event.approvalId}`,
        icon: <IconShieldCheck className="size-4" aria-hidden="true" />,
        description: event.action,
        duration: 8000,
        action: {
          label: "Review",
          onClick: () => {
            openSettings("agents-standing-approvals");
          },
        },
      });
    },
    [openSettings],
  );

  useStandingApprovalsSync(client, onUsed);

  return <NewStandingApprovalDialog />;
}
