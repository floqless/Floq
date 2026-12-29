import { inheritedPermissionMode } from "./permissionModes.js";
import type pg from "pg";
import type { ModelEntry } from "./config.js";
import { HttpError, badRequest, conflict, notFound } from "./errors.js";
import { safeRelative } from "./shard.js";
import type { SessionManager } from "./manager.js";
import { WAITING_FOR_MEMORY } from "./capacity.js";
import type { Session } from "./session.js";
import { agentStatus, DEFAULT_REPLY_CHARS, truncateReply, type AgentStatus, type TranscriptTurn } from "./turn.js";
import type { SettingsStore } from "./settings.js";
import { GENERAL_AGENT_ROLE_ID, getAgentRole, GENERALIST_ID, ORCHESTRATOR_ROLE_ID } from "./roles.js";
import type { AgentLinks } from "./links.js";
import { CrossProjectGuard, CROSS_DEDUPE_MS, CROSS_MAX_PER_MINUTE, buildProvenance, buildReplyHint } from "./crossProject.js";
import { log } from "./logger.js";
import type { TranscriptEntry } from "./agentTranscript.js";
import { showsText } from "./debugLinks.js";
import { neutralizeApprovalMarker } from "./approvalText.js";
import { AgentOutbox, MessageInbox, OUTBOX_APPROVAL_MAX_AGE_MS, OUTBOX_MESSAGE_MAX_AGE_MS, bracketedPasteState, inboxPointer, needsInbox, serialPerTarget, screenOf, sha256Prefix, typeMessage } from "./messageDelivery.js";
import { RECRUIT_PROVIDERS, type ProviderId, type SessionSummary } from "./types.js";
import { parseRecruitSkills } from "./recruitSkills.js";
import { descendantsOf, uniqueName } from "./subagents.js";
import { AgentProgress, WATCH_MAX_WAIT_SEC, cleanPercent, cleanProgressMessage, cleanStatus, pushLine } from "./progress.js";
import { formatDecision } from "./modelRouting/router.js";

/** How a recruit or spawn that just ran is reported: "queued" is not a failure and must not be waited for. */
function startState(created: SessionSummary): { state: string; note?: string } {
  return created.sleepReason === WAITING_FOR_MEMORY
    ? { state: "queued", note: "Not started yet: it starts by itself when memory frees up, possibly only after you stop using yours. Do not wait for it and do not recruit it again: continue with your own work or end your turn. Messages sent to it are delivered when it starts." }
    : { state: created.state };
}

function asleepOutput(row: object): string {
  return (row as { sleep_reason?: string | null }).sleep_reason === WAITING_FOR_MEMORY
    ? "(queued: waiting for memory, not started. Do not wait for it: continue your work or end your turn.)"
    : "(agent is asleep; use ask to wake it)";
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const QUIET_MS = 5_000;
const READY_QUIET_MS = 1_500;
const READY_TIMEOUT_MS = 45_000;
const POLL_MS = 1_000;
const TRANSCRIPT_REGISTER_MS = 30_000;
const RECORD_ENTER_MS = 10_000;
const RECORD_RETYPE_MS = 18_000;
const RECORD_GIVE_UP_MS = 90_000;
const RECORD_LOOK_MS = 4_000;
const RECORD_SILENT_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 900_000;
const MAX_REPLY_CHARS = 20_000;
const NOTE_NAME = /^[\w .-]{1,80}$/;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** The bots a bot can bring in (bots.ts). */
export interface RecruitBots {
  forRecruit(userId: string, orgId: string, callerId: string, want: { name: string; job: string; provider: ProviderId }): Promise<{ bot: { id: string; name: string; provider: ProviderId; model: string | null }; created: boolean } | null>;
  remove(userId: string, orgId: string, id: string): Promise<void>;
}
/** The group chat hears of recruits and of what is said after a turn that began there (channels.ts). */
export interface GroupNews {
  joined(userId: string, parentId: string, child: { id: string; name: string; botId: string | null }): Promise<void>;
  reported(userId: string, parentId: string, childId: string, body: string): Promise<void>;
  follow(userId: string, sessionId: string): void;
}

export interface LastReply { state: "working" | "waiting" | "idle" | "asleep"; stamp: string | null; reply: string | null; at: string | null }

/** What an agent said last: the text after its last step or the last message to it. */
export function closingText(entries: readonly TranscriptEntry[]): { reply: string | null; at: string | null } {
  let said: string[] = [];
  let at: string | null = null;
  for (const e of entries) {
    if (e.type === "user" || e.type === "tool" || (e.type === "notice" && e.background)) { said = []; at = null; }
    else if (e.type === "text" && e.text.trim()) { said.push(e.text.trim()); at = e.at ?? at; }
  }
  return { reply: said.join("\n\n") || null, at };
}

export interface SentMessage { text: string; /** What was typed instead when the text was too long. */ lead?: string; at: number; from: { id: string; title: string } }

/** The turn a sent message began in an agent's conversation record, and the text it ended with. Null: the message is not there. */
export function recordedTurn(entries: readonly TranscriptEntry[], sent: { text: string; lead?: string; at: number }): { reply: string | null } | null {
  const plain = (text: string) => text.replace(/\s+/g, " ").trim();
  // A long message is typed as a preview, so its beginning has to do; the time tells two alike apart.
  const wanted = [sent.text, ...(sent.lead ? [sent.lead] : [])].map((text) => plain(text).slice(0, 120));
  let start = -1;
  entries.forEach((e, i) => { if (e.type === "user" && wanted.some((w) => plain(e.text).includes(w)) && (!e.at || Date.parse(e.at) >= sent.at - 2_000)) start = i; });
  if (start < 0) return null;
  const said: string[] = [];
  for (const e of entries.slice(start + 1)) {
    if (e.type === "user") break;
    if (e.type === "text") said.push(e.text.trim());
    else if (e.type === "tool") said.length = 0; // what it said between steps is not its answer
  }
  return { reply: said.filter(Boolean).join("\n\n") || null };
}

export interface AgentView {
  /** Stable Floq session UUID; never the provider's conversation id or mutable title. */
  id: string;
  name: string;
  provider: ProviderId;
  /** Model selected when this Floq session was configured; null means CLI default. */
  model: string | null;
  /** Set only when the provider's own record shows another model than the requested one (opencode.db / agy log). */
  actualModel?: string;
  modelWarning?: string;
  state: string;
  lead: boolean;
  linked: boolean;
  self: boolean;
  role: string | null;
  /** Project of the agent (id is null outside a registered project); `same` is true for the caller's own project. */
  project: { id: string | null; name: string; same: boolean };
  /** Read-only monitor fields (only with `detail`, used by `floq top`). */
  parentId?: string | null;
  /** working | idle | waiting-for-input | exited | asleep (same vocabulary as `floq check`). */
  status?: AgentStatus;
  startedAt?: number | null;
  lastActivityAt?: number | null;
  /** Last non-empty terminal line, scrubbed of secrets and truncated. */
  lastLine?: string | null;
  pendingApprovals?: number;
  pendingDecisions?: number;
}

export type PendingCounts = Map<string, { approvals: number; decisions: number }>;

export async function selectableAgentModels(
  config: { models: { claude: ModelEntry[]; codex: ModelEntry[]; opencode: ModelEntry[]; antigravity: ModelEntry[] }; codexModelsOverridden: boolean },
  discoverCodexModels: (userId: string) => Promise<ModelEntry[]>,
  userId: string,
  provider?: "claude" | "codex" | "opencode" | "antigravity" | "acp",
  /** The provider CLI's own catalog (opencode / antigravity); absent = the configured list. */
  discoverCli?: (id: "opencode" | "antigravity") => Promise<ModelEntry[]>,
  discoverAcp?: () => Promise<ModelEntry[]>,
): Promise<Record<string, Array<ModelEntry & { default?: boolean }>>> {
  const result: Record<string, Array<ModelEntry & { default?: boolean }>> = {};
  if (!provider || provider === "claude") result.claude = [{ id: "default", label: "Default", default: true }, ...config.models.claude];
  if (!provider || provider === "codex") {
    const codex = config.codexModelsOverridden ? config.models.codex : await discoverCodexModels(userId);
    result.codex = [{ id: "default", label: "Default", default: true }, ...codex];
  }
  for (const id of ["opencode", "antigravity"] as const) {
    if (!provider || provider === id) result[id] = [{ id: "default", label: "Default", default: true }, ...(discoverCli ? await discoverCli(id) : config.models[id])];
  }
  if (!provider || provider === "acp") result.acp = (discoverAcp ? await discoverAcp() : []).map((agent) => ({ ...agent, default: false }));
  return result;
}

/**
 * Agent-to-agent control plane behind the in-sandbox `floq` CLI.
 * Rules: agents (claude/codex, never shells) are linked iff they share a project root; older sessions
 * without a project root fall back to normalized cwd, and auto-assigned workspaces form one "scratch"
 * project. Only a lead agent can recruit and dismiss (within its own project). Scoped to one user.
 * Messaging (ask/check/wait/link) also works across the same user's projects unless they turned that off.
 */
const SCRATCH = /^workspace\/[0-9a-f]{8}$/;

export function projectOf(cwd: string | null | undefined): string {
  let rel = "";
  try {
    rel = safeRelative(cwd ?? "");
  } catch {
    rel = String(cwd);
  }
  return !rel || SCRATCH.test(rel) ? "(scratch)" : rel;
}

export function agentProjectIdentity(agent: { cwd: string | null; git_url?: string | null; project_cwd?: string | null }): string {
  if (agent.project_cwd !== null && agent.project_cwd !== undefined) return "path:" + projectPath(agent.project_cwd);
  if (agent.git_url || projectOf(agent.cwd) !== "(scratch)") return "path:" + projectPath(agent.cwd ?? "");
  return "legacy:scratch";
}

type RecruitRow = { id: string; title: string; role: string | null; lead?: boolean; cwd: string | null; git_url?: string | null; project_cwd?: string | null; invoked_by_session_id?: string | null };

export const ORCHESTRATOR_SPAWN_MAX_LIVE = 3;
export const ORCHESTRATOR_SPAWN_MAX_HOP = 2;
export const ORCHESTRATOR_SPAWN_MAX_PER_MINUTE = CROSS_MAX_PER_MINUTE;
export const ORCHESTRATOR_SPAWN_DEDUPE_MS = CROSS_DEDUPE_MS;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (text: string, max: number) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** How many orchestrator-spawn hops deep a session is (0 = user-created, 1 = spawned by hop-0, 2 = spawned by hop-1). Cycle-safe. */
export function orchestratorHopOf(rows: Array<{ id: string; invoked_by_session_id?: string | null }>, id: string): number {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>([id]);
  let hop = 0;
  let invoker = byId.get(id)?.invoked_by_session_id ?? null;
  while (invoker && !seen.has(invoker) && hop < 16) {
    seen.add(invoker);
    hop++;
    invoker = byId.get(invoker)?.invoked_by_session_id ?? null;
  }
  return hop;
}

/** Only an orchestrator or a lead session may spawn another top-level orchestrator. */
export function assertCanSpawnOrchestrator(me: RecruitRow, all: RecruitRow[], sameProject: (a: RecruitRow, b: RecruitRow) => boolean): void {
  if (me.role === ORCHESTRATOR_ROLE_ID || me.lead) return;
  const orchestrators = all.filter((r) => (r.role === ORCHESTRATOR_ROLE_ID || r.lead) && r.id !== me.id && sameProject(me, r));
  const base = "Only an orchestrator or lead can spawn another orchestrator. ";
  if (!orchestrators.length) {
    throw new HttpError(403, "not_orchestrator", base + "This project has no orchestrator yet: ask the user to mark one (right-click an agent > Set as orchestrator), then ask it to spawn one.");
  }
  const first = orchestrators[0];
  const others = orchestrators.slice(1).map((o) => o.title + " (" + o.id + ")");
  throw new HttpError(
    403,
    "not_orchestrator",
    base + "Ask " + first.title + " (" + first.id + ") to spawn one for you: floq ask " + first.id + ' "Please spawn an orchestrator for <task>"' + (others.length ? ". Other orchestrators: " + others.join(", ") : "") + ".",
  );
}

/** First message for a spawned top-level orchestrator: who invoked it and how to report back. */
export function buildSpawnedOrchestratorBrief(
  invoker: { id: string; title: string; projectName?: string | null },
  hop: number,
  task: string,
): string {
  const proj = invoker.projectName ? ` in project "${oneLine(invoker.projectName, 60)}"` : "";
  return [
    `[Floq orchestrator] You were invoked by orchestrator "${oneLine(invoker.title, 60)}"${proj} (session ${invoker.id}, hop ${hop}). You are a top-level lead orchestrator with your own subagent budget. Report back when done or blocked with: floq ask ${invoker.id} "<summary>" --no-wait`,
    "",
    "Task:",
    task,
  ].join("\n");
}

/** Rate-limit and duplicate/loop guard for `floq orchestrator spawn`. */
export interface ProjectOverview {
  id: string; name: string; gitUrl: string | null; cwd: string; organizationId: string; workspaces: number; self: boolean;
  agents: Array<{ id: string; name: string; role: string | null; state: string; lead: boolean }>;
  approvals: number; decisions: number;
}

export class OrchestratorSpawnGuard {
  private readonly spawns = new Map<string, number[]>();
  private readonly recent = new Map<string, number>();
  constructor(
    private readonly now: () => number = Date.now,
    private readonly limits = { perMinute: ORCHESTRATOR_SPAWN_MAX_PER_MINUTE, dedupeMs: ORCHESTRATOR_SPAWN_DEDUPE_MS },
  ) {}

  admit(fromId: string, targetProjectKey: string, task: string): void {
    const t = this.now();
    const key = fromId + ">" + targetProjectKey + ":" + task.trim();
    for (const [k, at] of this.recent) if (t - at >= this.limits.dedupeMs) this.recent.delete(k);
    if (this.recent.has(key)) {
      throw new HttpError(429, "orchestrator_spawn_duplicate", "Refused: you already spawned an orchestrator in that project with this exact task a moment ago. Wait for it or check it with `floq check`.");
    }
    const window = (this.spawns.get(fromId) ?? []).filter((at) => t - at < 60_000);
    if (window.length >= this.limits.perMinute) {
      throw new HttpError(429, "orchestrator_spawn_rate", `Rate limit: at most ${this.limits.perMinute} orchestrator spawns per minute per orchestrator. Wait a bit.`);
    }
    window.push(t);
    this.spawns.set(fromId, window);
    this.recent.set(key, t);
  }
}

/**
 * Any lead (an agent the user started that may recruit) or older "orchestrator" session may recruit; several can work in one
 * project. Pure so it can be tested; `sameProject` scopes the agents named in the refusal to the caller's project.
 */
export function assertCanRecruit(me: RecruitRow, all: RecruitRow[], sameProject: (a: RecruitRow, b: RecruitRow) => boolean): void {
  if (me.role === ORCHESTRATOR_ROLE_ID || me.lead) return;
  const leads = all.filter((r) => (r.role === ORCHESTRATOR_ROLE_ID || r.lead) && r.id !== me.id && sameProject(me, r));
  const base = "You are not allowed to recruit agents with `floq recruit`. ";
  if (!leads.length) {
    throw new HttpError(403, "not_orchestrator", base + "No other agent in this project can do it for you either: tell the user what help you need. They can start another agent or, if you are a bot, allow recruiting in the bot's settings.");
  }
  const first = leads[0];
  const others = leads.slice(1, 5).map((o) => o.title + " (" + o.id + ")");
  throw new HttpError(
    403,
    "not_orchestrator",
    base + "Ask " + first.title + " (" + first.id + ") to recruit for you: floq ask " + first.id + ' "Please recruit a <role> agent to <task>"' + (others.length ? ". Others who can: " + others.join(", ") : "") + ".",
  );
}

export class Orchestrator {
  private readonly spawnQueues = new Map<string, Promise<unknown>>();
  bots?: RecruitBots;
  groups?: GroupNews;
  constructor(
    private readonly pool: pg.Pool,
    private readonly manager: SessionManager,
    private readonly settings: SettingsStore,
    private readonly links?: AgentLinks,
    private readonly cross: CrossProjectGuard = new CrossProjectGuard(),
    private readonly inbox: MessageInbox = new MessageInbox(pool),
    private readonly readiness: { quietMs: number; timeoutMs: number; pollMs: number } = { quietMs: READY_QUIET_MS, timeoutMs: READY_TIMEOUT_MS, pollMs: 250 },
    readonly outbox: AgentOutbox = new AgentOutbox(pool),
    readonly progressLog: AgentProgress = new AgentProgress(pool),
    private readonly spawnGuard: OrchestratorSpawnGuard = new OrchestratorSpawnGuard(),
  ) {}

  /**
   * Waits until a freshly woken session's TUI is ready to take input: it printed something and then went quiet for
   * `quietMs`. False when it died or never got there within `timeoutMs` (the message then stays pending).
   */
  private async awaitReady(live: Session): Promise<boolean> {
    const { quietMs, timeoutMs, pollMs } = this.readiness;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (!live.isAlive) return false;
      let produced = false;
      try { produced = showsText(live.replaySince(0).chunks.map((c) => c.data).join("")); } catch { /* treat as not yet */ }
      if (produced && Date.now() - live.lastActivity >= quietMs) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /**
   * Types every undelivered outbox row of the session in creation order, one job per target (serialPerTarget), and
   * marks each delivered only after it was typed. The pending list is read INSIDE the serialised job and each row is
   * flipped with a delivered_at IS NULL guard, so concurrent or repeated calls never type a row twice. A session that
   * is not live keeps its rows pending; the next ready (manager hook) or ask retries them.
   */
  async deliverPending(userId: string, sessionId: string): Promise<{ delivered: string[]; pending: number }> {
    return serialPerTarget(sessionId, async () => {
      // A chat that was only just started is live, but loses what is typed before its screen is there. One that never gets there keeps its rows.
      if (this.manager.findLive(sessionId, userId)?.isAlive) {
        try { await this.manager.waitSessionReady?.(userId, sessionId); } catch { return { delivered: [], pending: (await this.outbox.pending(userId, sessionId)).length }; }
      }
      const all = await this.outbox.pending(userId, sessionId);
      const stale = all.filter((r) => r.ageMs > (r.kind === "approval" ? OUTBOX_APPROVAL_MAX_AGE_MS : OUTBOX_MESSAGE_MAX_AGE_MS));
      if (stale.length) {
        await this.outbox.expire(stale.map((r) => r.id));
        log.info("agent.outbox_expired", { userId, toSessionId: sessionId, ids: stale.map((r) => r.id) });
      }
      const rows = all.filter((r) => !stale.includes(r));
      const delivered: string[] = [];
      const live = this.manager.findLive(sessionId, userId);
      if (!rows.length || !live || !live.isAlive || live.provider === "shell") return { delivered, pending: rows.length };
      for (const row of rows) {
        try {
          await this.outbox.attempt(row.id);
          await typeMessage((d) => live.write(d), row.text, { screen: screenOf(live), bracketed: this.bracketed(live), trusted: row.kind === "approval" });
          await this.outbox.markDelivered(row.id);
          delivered.push(row.id);
        } catch (error) {
          log.warn("agent.outbox_deliver_failed", { userId, toSessionId: sessionId, outboxId: row.id, error: String(error).slice(0, 120) });
          break; // keep order: later rows wait behind the failed one
        }
      }
      return { delivered, pending: rows.length - delivered.length };
    });
  }

  /** Approval decisions (trusted text): queue durably, deliver now when the target is live, else on its next ready. */
  async deliverApproval(userId: string, sessionId: string, text: string): Promise<boolean> {
    const id = await this.outbox.enqueue(userId, sessionId, "approval", text);
    await this.deliverPending(userId, sessionId);
    return this.outbox.isDelivered(id);
  }

  /**
   * `lead`: what a long message is about, typed in place of its beginning.
   * Runtime-originated message (task dispatch): persisted in the outbox FIRST, so a sleeping target, a slow start or a
   * restart never loses it. Wakes a sleeping target (refused with provider_not_connected when the user is logged out of
   * its provider: nothing is queued then). Long bodies go through the target's inbox like a long `floq ask`.
   * "delivered" = typed now; "queued" = stored, typed on the target's next ready.
   */
  async deliverSystem(userId: string, sessionId: string, from: { id: string; title: string }, body: string, lead?: string): Promise<"delivered" | "queued"> {
    const other = (await this.rows(userId)).find((r) => r.id === sessionId);
    if (!other) throw notFound("Target agent not found");
    let live = this.manager.findLive(sessionId, userId);
    if (!live || !live.isAlive) await this.manager.assertProviderConnected(userId, other.provider);
    const one = body.replace(/\r?\n/g, " ").trim();
    let typedBody = one;
    if (needsInbox(one)) {
      const stored = await this.inbox.store(userId, from, sessionId, body);
      typedBody = lead ? inboxPointer(lead, stored.id, stored.chars, 1_000) : inboxPointer(one, stored.id, stored.chars);
    }
    const outboxId = await this.outbox.enqueue(userId, sessionId, "message", neutralizeApprovalMarker("[Message from " + from.title + "] " + typedBody));
    if (!live || !live.isAlive) {
      try {
        await this.manager.resume(userId, await this.settings.profile(userId), sessionId, { byAgent: true });
      } catch (error) {
        if (error instanceof HttpError && error.code === "provider_not_connected") throw error;
        log.warn("agent.system_message_queued_wake_failed", { userId, toSessionId: sessionId, error: String(error).slice(0, 120) });
        return "queued";
      }
      live = this.manager.findLive(sessionId, userId);
      if (!live || !(await this.awaitReady(live))) return "queued";
    }
    await this.deliverPending(userId, sessionId);
    return (await this.outbox.isDelivered(outboxId)) ? "delivered" : "queued";
  }

  /** Whether the target TUI takes bracketed paste: what it announced in its output, else yes for the agent TUIs (both enable it). */
  private bracketed(live: Session): boolean {
    try {
      const seen = bracketedPasteState(live.replaySince(0).chunks.map((c) => c.data).join(""));
      if (seen !== undefined) return seen;
    } catch { /* fall through */ }
    return live.provider !== "shell";
  }

  async inboxList(userId: string, sessionId: string) {
    await this.caller(userId, sessionId);
    return { messages: await this.inbox.list(userId, sessionId) };
  }

  async inboxRead(userId: string, sessionId: string, id: unknown) {
    await this.caller(userId, sessionId);
    const m = await this.inbox.read(userId, sessionId, id);
    return { ...m, body: await this.scrub(userId, [sessionId, m.from], m.body) };
  }

  /** The General agent (role "general") is the user's cross-project assistant: reaching every project is its purpose, so the setting does not limit it. */
  private async crossAllowed(userId: string, me?: { role?: string | null }): Promise<boolean> {
    if (me?.role === GENERAL_AGENT_ROLE_ID) return true;
    try { return (await this.settings.get(userId)).allowCrossProjectAgents !== false; } catch { return true; }
  }

  private projectName(row: { project_name?: string | null; project_id: string | null }): string {
    return row.project_name || (row.project_id ? "project" : "(scratch)");
  }

  /** Text the runtime generates for other agents or the UI. */
  private async scrub(_userId: string, _ids: string[], text: string): Promise<string> {
    // Agent-authored text never carries a forged `[FLOQ APPROVAL ...]` marker to another agent.
    return neutralizeApprovalMarker(text);
  }

  private async scrubResult<T extends { output: string }>(userId: string, ids: string[], result: T): Promise<T> {
    return { ...result, output: await this.scrub(userId, ids, result.output) };
  }

  private async rows(userId: string) {
    const rows = (await this.pool.query("SELECT s.id, s.title, s.provider, s.model, s.state, s.sleep_reason, s.lead, s.role, s.cwd, s.git_url, s.project_cwd, s.project_id, s.workspace_id, s.parent_session_id, s.invoked_by_session_id, s.bot_id, s.permission_mode, p.name AS project_name, p.organization_id AS org_id, b.organization_id AS bot_org_id, b.name AS bot_name FROM agent_sessions s LEFT JOIN floq_projects p ON p.id = s.project_id AND p.user_id = s.user_id LEFT JOIN floq_bots b ON b.id = s.bot_id AND b.user_id = s.user_id WHERE s.user_id = $1 AND s.provider <> 'shell' AND s.archived_at IS NULL ORDER BY s.last_active_at DESC NULLS LAST", [userId])).rows as Array<{
      id: string;
      title: string;
      provider: ProviderId;
      model: string | null;
      state: string;
      lead: boolean;
      role: string | null;
      cwd: string | null;
      git_url: string | null;
      project_cwd: string | null;
      project_id: string | null;
      workspace_id: string | null;
      project_name: string | null;
      parent_session_id?: string | null;
      invoked_by_session_id?: string | null;
      org_id?: string | null;
      bot_id?: string | null;
      permission_mode?: string | null;
      bot_org_id?: string | null;
      bot_name?: string | null;
    }>;
    // Scratch sessions (no project) live in their bot's organization, else in the owner's personal one.
    if (rows.some((r) => !r.project_id)) {
      let personal: string | null = null;
      try { personal = (await this.pool.query("SELECT id AS personal_org_id FROM collaboration.organizations WHERE personal_owner_id = $1", [userId])).rows[0]?.personal_org_id ?? null; } catch { /* organizations unavailable: no org boundary */ }
      for (const r of rows) if (!r.project_id) r.org_id = r.bot_org_id ?? personal;
    }
    return rows;
  }

  /** Agents of different organizations never talk, whatever the cross-project setting says. Unknown organization = no boundary. */
  private sameOrg(a: { org_id?: string | null }, b: { org_id?: string | null }): boolean {
    return !a.org_id || !b.org_id || a.org_id === b.org_id;
  }

  private assertSameOrg(me: { org_id?: string | null }, other: { title: string; org_id?: string | null }): void {
    if (!this.sameOrg(me, other)) throw new HttpError(403, "cross_org_disabled", '"' + other.title + '" is in a different organization');
  }

  private sameProject(a: { cwd: string | null; git_url?: string | null; project_cwd?: string | null }, b: { cwd: string | null; git_url?: string | null; project_cwd?: string | null }): boolean {
    return this.projectIdentity(a) === this.projectIdentity(b);
  }

  private projectIdentity(agent: { cwd: string | null; git_url?: string | null; project_cwd?: string | null }): string {
    return agentProjectIdentity(agent);
  }

  /** With `me`, names only match agents of the caller's organization and an id of another organization is refused (403). */
  private async resolve(userId: string, reference: unknown, me?: { id?: string; project_id?: string | null; org_id?: string | null }) {
    if (typeof reference !== "string" || !reference.trim()) throw badRequest("agent UUID or name required");
    const selector = reference.trim();
    const rows = await this.rows(userId);
    // Floq's database UUID is authoritative. Provider conversation IDs are intentionally not accepted.
    const byId = rows.find((r) => r.id.toLowerCase() === selector.toLowerCase());
    if (byId) {
      if (me) this.assertSameOrg(me, byId);
      return byId;
    }
    const named = rows.filter((r) => r.title.toLowerCase() === selector.toLowerCase());
    // Same-organization agents win, so a twin in another organization is neither ambiguous nor chosen. A name that only
    // exists in one other organization still resolves, so the caller's org check answers 403 instead of "not found".
    const mine = me ? named.filter((r) => this.sameOrg(me, r)) : named;
    const matches = mine.length ? mine : me && named.length === 1 ? named : [];
    if (matches.length === 0) {
      // The name of a bot: its chat in the caller's project, else the one used last (rows come latest first).
      const chats = rows.filter((r) => r.id !== me?.id && r.bot_name?.toLowerCase() === selector.toLowerCase() && (!me || this.sameOrg(me, r)));
      const chat = chats.find((r) => me?.project_id && r.project_id === me.project_id) ?? chats[0];
      if (chat) return chat;
    }
    if (matches.length === 0) throw notFound('No agent with UUID or name "' + selector + '"');
    if (matches.length > 1) throw conflict('More than one agent is named "' + selector + '"; use its Floq UUID from `floq list`');
    return matches[0];
  }

  private async caller(userId: string, sessionId: string) {
    const me = (await this.rows(userId)).find((r) => r.id === sessionId);
    if (!me) throw notFound("Calling session not found");
    return me;
  }

  /**
   * The calling agent session for `floq skills|mcp|secrets`. Plain shell sessions are not agents (they are
   * excluded from the session rows, exactly as for `floq list`/`recruit`), so they get "Calling session not found".
   * Changes require a lead session, the same check that gates recruit/dismiss.
   */
  async toolkitCaller(userId: string, sessionId: string, requireLead: boolean): Promise<{ id: string; name: string; projectId: string | null; orgId: string | null; provider: "claude" | "codex" }> {
    const me = await this.caller(userId, sessionId);
    if (requireLead && !me.lead) throw new HttpError(403, "not_lead", "Only a lead agent can install or remove skills and MCP servers or create secrets");
    return { id: me.id, name: me.title, projectId: me.project_id, orgId: me.org_id ?? null, provider: me.provider as "claude" | "codex" };
  }

  /**
   * An explicit `--project <id>` must live in the caller's organization (404 when the project is not the user's,
   * 403 cross_org_disabled when it is in another organization). The caller's own project always passes.
   */
  async assertProjectInCallerOrg(userId: string, me: { projectId: string | null; orgId: string | null }, projectId: string): Promise<void> {
    if (projectId === me.projectId) return;
    let org: string | null = null;
    try {
      const found = await this.pool.query("SELECT organization_id AS org FROM floq_projects WHERE id::text = $1 AND user_id = $2", [projectId, userId]);
      if (!found.rows[0]) throw notFound("Project not found");
      org = found.rows[0].org ? String(found.rows[0].org) : null;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return; // organizations unavailable: no org boundary
    }
    if (org && me.orgId && org !== me.orgId) throw new HttpError(403, "cross_org_disabled", "That project is in a different organization");
  }

  /**
   * The two agents of an approval request: the caller (requester) and the target (another agent of this user, or
   * the caller itself with "self"/omitted). Cross-project targets follow the same setting as `floq ask`.
   */
  async approvalParties(userId: string, sessionId: string, targetRef: unknown) {
    const me = await this.caller(userId, sessionId);
    const view = (r: typeof me) => ({ id: r.id, name: r.title, provider: r.provider as "claude" | "codex", projectId: r.project_id, projectName: r.project_id ? this.projectName(r) : null });
    if (targetRef === undefined || targetRef === null || targetRef === "" || (typeof targetRef === "string" && targetRef.trim().toLowerCase() === "self")) return { requester: view(me), target: view(me) };
    const other = await this.resolve(userId, targetRef, me);
    this.assertSameOrg(me, other);
    if (other.id !== me.id && !this.sameProject(me, other) && !(await this.crossAllowed(userId, me))) {
      throw new HttpError(403, "cross_project_disabled", '"' + other.title + '" is in a different project and the user turned off "Allow agents to talk across projects" in Settings > Agents');
    }
    return { requester: view(me), target: view(other) };
  }

  private async target(userId: string, sessionId: string, name: unknown) {
    const me = await this.caller(userId, sessionId);
    const other = await this.resolve(userId, name, me);
    if (other.id === me.id) throw badRequest("An agent cannot target itself");
    this.assertSameOrg(me, other);
    const cross = !this.sameProject(me, other);
    if (cross && !(await this.crossAllowed(userId, me))) {
      throw new HttpError(403, "cross_project_disabled", '"' + other.title + '" is in a different project and the user turned off "Allow agents to talk across projects" in Settings > Agents');
    }
    return { me, other, cross };
  }

  /**
   * `floq projects`: every project the caller may reach (all of them for the General agent, or when "Allow agents to talk
   * across projects" is on; otherwise only its own), with its agents and what waits on the user there.
   */
  async projectsOverview(userId: string, sessionId: string, projects: Array<{ id: string; name: string; displayName: string | null; gitUrl: string | null; cwd: string; organizationId: string; workspaces: unknown[] }>, pending: PendingCounts): Promise<ProjectOverview[]> {
    const rows = await this.rows(userId);
    const me = rows.find((r) => r.id === sessionId);
    if (!me) throw notFound("Calling session not found");
    const all = await this.crossAllowed(userId, me);
    const visible = projects.filter((p) => all || p.id === me.project_id);
    return visible.map((p) => {
      const agents = rows.filter((r) => r.project_id === p.id);
      const waiting = agents.reduce((n, r) => { const c = pending.get(r.id); return { approvals: n.approvals + (c?.approvals ?? 0), decisions: n.decisions + (c?.decisions ?? 0) }; }, { approvals: 0, decisions: 0 });
      return {
        id: p.id, name: p.displayName || p.name, gitUrl: p.gitUrl, cwd: p.cwd, organizationId: p.organizationId, workspaces: p.workspaces.length, self: p.id === me.project_id,
        agents: agents.map((r) => ({ id: r.id, name: r.title, role: r.role, state: r.state, lead: r.lead })),
        ...waiting,
      };
    });
  }

  /**
   * Agents the caller can reach. Default: every agent of the user's projects (when "Allow agents to talk across
   * projects" is on; otherwise only the caller's own project). `project` filters by project name or id, `here` by own project.
   */
  async list(userId: string, sessionId: string, options: { project?: unknown; here?: unknown; detail?: boolean; pending?: PendingCounts } = {}): Promise<AgentView[]> {
    const rows = await this.rows(userId);
    const me = rows.find((r) => r.id === sessionId);
    if (!me) throw notFound("Calling session not found");
    const crossOk = await this.crossAllowed(userId, me);
    const wanted = typeof options.project === "string" && options.project.trim() ? options.project.trim().toLowerCase() : null;
    const visible = rows
      .filter((r) => this.sameOrg(me, r))
      .map((r) => ({ r, same: this.sameProject(me, r) }))
      .filter(({ r, same }) => (same || (crossOk && options.here !== true)) && (!wanted || (r.project_name ?? "").toLowerCase().includes(wanted) || r.project_id === wanted));
    return Promise.all(visible.map(async ({ r, same }): Promise<AgentView> => ({
      id: r.id,
      name: r.title,
      ...(r.bot_name ? { bot: r.bot_name } : {}),
      provider: r.provider,
      model: r.model,
      ...this.actualFields(r.id),
      state: r.state,
      lead: r.lead,
      linked: r.id !== me.id,
      self: r.id === me.id,
      role: r.role,
      project: { id: r.project_id, name: this.projectName(r), same },
      ...(options.detail ? await this.monitorFields(userId, me.id, r, options.pending) : {}),
    })));
  }

  /** What opencode / antigravity actually run, only when it differs from the requested model. */
  private actualFields(id: string): { actualModel?: string; modelWarning?: string } {
    const seen = this.manager.actualModelOf?.(id);
    return seen?.mismatch ? { actualModel: seen.actual, ...(seen.warning ? { modelWarning: seen.warning } : {}) } : {};
  }

  private async monitorFields(userId: string, callerId: string, r: { id: string; state: string; parent_session_id?: string | null }, pending?: PendingCounts) {
    const live = this.manager.findLive(r.id, userId);
    let status: AgentStatus = r.state === "sleeping" || !live ? "asleep" : "exited";
    let lastLine: string | null = null;
    if (live) {
      status = this.snapshot(live, userId).status;
      const tail = stripAnsi(live.replaySince(0).chunks.slice(-12).map((c) => c.data).join("")).split("\n").map((l) => l.trim()).filter(Boolean).pop();
      if (tail) lastLine = (await this.scrub(userId, [r.id, callerId], tail)).slice(0, 200);
    }
    const counts = pending?.get(r.id);
    return {
      parentId: r.parent_session_id ?? null,
      status,
      startedAt: live ? live.startedAtMs : null,
      lastActivityAt: live ? live.lastActivity : null,
      lastLine,
      pendingApprovals: counts?.approvals ?? 0,
      pendingDecisions: counts?.decisions ?? 0,
    };
  }

  /** Snapshot of another agent: explicit status plus the parsed transcript turn (null without a transcript). */
  private snapshot(live: Session, userId: string) {
    const turn = this.manager.readAgentTurn(live.id, userId);
    const status = agentStatus({
      alive: live.isAlive,
      sessionState: live.state,
      turn,
      outputQuietMs: Date.now() - live.lastActivity,
      transcriptQuietMs: turn ? Date.now() - turn.mtimeMs : Infinity,
    });
    return { turn, status };
  }

  private terminalTail(live: Session): string {
    return stripAnsi(live.replaySince(0).chunks.map((c) => c.data).join("")).trim();
  }

  /** Read another agent's status and last reply. A finished turn returns the full reply from its transcript. */
  async check(userId: string, sessionId: string, name: unknown, chars?: number, full = false) {
    const { me, other } = await this.target(userId, sessionId, name);
    return this.scrubResult(userId, [other.id, me.id], await this.checkRaw(userId, other, chars, full));
  }

  private async checkRaw(userId: string, other: { id: string; title: string; state: string }, chars: number | undefined, full: boolean) {
    const live = this.manager.findLive(other.id, userId);
    if (!live) return { id: other.id, name: other.title, state: other.state, status: "asleep" as AgentStatus, source: "none", output: asleepOutput(other), truncated: 0 };
    const { turn, status } = this.snapshot(live, userId);
    if (turn?.reply && status === "idle") {
      const cut = truncateReply(turn.reply, full ? null : chars ? Math.max(chars, 200) : DEFAULT_REPLY_CHARS);
      return { id: other.id, name: other.title, state: live.state, status, source: "transcript", output: cut.text, truncated: cut.truncated };
    }
    const tail = this.terminalTail(live);
    const limit = full ? MAX_REPLY_CHARS : Math.min(Math.max(chars ?? 6000, 200), MAX_REPLY_CHARS);
    return { id: other.id, name: other.title, state: live.state, status, source: "terminal", output: tail.slice(-limit), truncated: Math.max(0, tail.length - limit) };
  }

  /**
   * Poll until the transcript shows a completed turn after `afterPrompts` user prompts, the agent needs input, it
   * exits, or the timeout hits. Without a usable transcript it falls back to terminal quiet.
   */
  private async awaitTurn(live: Session, userId: string, afterPrompts: number, timeoutMs: number, sentAt: number) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { turn, status } = this.snapshot(live, userId);
      const terminalQuiet = Date.now() - Math.max(sentAt, live.lastActivity) >= QUIET_MS;
      if (status === "exited" || status === "asleep") return { why: "exit" as const, turn };
      if (turn) {
        if (turn.prompts > afterPrompts && status === "idle") return { why: "done" as const, turn };
        if (status === "waiting-for-input" && turn.prompts >= afterPrompts) return { why: "waiting-for-input" as const, turn };
        // Our prompt never reached the transcript (unknown format?): fall back to terminal quiet.
        if (turn.prompts <= afterPrompts && Date.now() - sentAt > TRANSCRIPT_REGISTER_MS && terminalQuiet) return { why: "quiet" as const, turn };
      } else if (terminalQuiet) {
        return { why: "quiet" as const, turn };
      }
      if (Date.now() >= deadline) return { why: "timeout" as const, turn };
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  private turnResult(other: { id: string; title: string }, live: Session, why: string, turn: TranscriptTurn | null, chars: number | undefined, full: boolean, collected = "") {
    const limit = full ? null : chars ? Math.max(chars, 200) : DEFAULT_REPLY_CHARS;
    if (turn?.reply && (why === "done" || why === "quiet")) {
      const cut = truncateReply(turn.reply, limit);
      return { id: other.id, name: other.title, status: why, source: "transcript", output: cut.text, truncated: cut.truncated };
    }
    const tail = (collected || this.terminalTail(live)).slice(-(limit ?? MAX_REPLY_CHARS));
    return { id: other.id, name: other.title, status: why, source: "terminal", output: tail, truncated: 0 };
  }

  /** Block until an agent finishes its current turn, then return its full last reply (`floq wait`). */
  async wait(userId: string, sessionId: string, name: unknown, timeoutSec?: number, chars?: number, full = false) {
    const { me, other } = await this.target(userId, sessionId, name);
    const live = this.manager.findLive(other.id, userId);
    if (!live) return { id: other.id, name: other.title, status: "asleep", source: "none", output: asleepOutput(other), truncated: 0 };
    const timeoutMs = Math.min(Math.max((timeoutSec ?? DEFAULT_TIMEOUT_MS / 1000) * 1000, 10_000), MAX_TIMEOUT_MS);
    // An idle agent satisfies "prompts > afterPrompts" at once; a working one only when its open turn completes.
    const afterPrompts = Math.max(0, (this.manager.readAgentTurn(other.id, userId)?.prompts ?? 0) - 1);
    await this.links?.upsert(me.id, other.id, "message", "none").catch(() => undefined); // wire only; no event until a message moves
    const { why, turn } = await this.awaitTurn(live, userId, afterPrompts, timeoutMs, 0);
    if (why === "done" && turn?.reply) await this.links?.record(userId, other.id, me.id, "message", "reply", "reply", await this.scrub(userId, [other.id, me.id], turn.reply));
    return this.scrubResult(userId, [other.id, me.id], this.turnResult(other, live, why, turn, chars, full));
  }

  /** Type a message into another agent's terminal; by default wait for its turn to finish and return the full reply. */
  async ask(userId: string, sessionId: string, name: unknown, prompt: unknown, timeoutSec?: number, wait = true, chars?: number, full = false) {
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 20_000) throw badRequest("prompt required (max 20000 chars)");
    const { me, other, cross } = await this.target(userId, sessionId, name);
    // Cross-project: size cap, rate limit, dedupe and loop protection run BEFORE anything is typed or woken.
    const hop = cross ? this.cross.admit(me.id, other.id, prompt).hop : 0;
    const timeoutMs = Math.min(Math.max((timeoutSec ?? DEFAULT_TIMEOUT_MS / 1000) * 1000, 10_000), MAX_TIMEOUT_MS);

    // Build and persist FIRST: from here on the message survives a sleeping target, a slow start or a runtime restart.
    const original = prompt;
    const body = prompt.replace(/\r?\n/g, " ").trim();
    const from = { id: me.id, title: me.title, projectName: this.projectName(me) };
    let typedBody = body;
    let delivery: { mode: "full" | "inbox"; chars: number; sha256: string; inboxId?: string } = { mode: "full", chars: body.length, sha256: sha256Prefix(body) };
    // Long bodies are never typed into a terminal (the tail survives, the head is lost): the full text goes to the receiver's inbox.
    if (needsInbox(body)) {
      const stored = await this.inbox.store(userId, from, other.id, await this.scrub(userId, [other.id, me.id], original));
      typedBody = inboxPointer(body, stored.id, stored.chars);
      delivery = { mode: "inbox", chars: stored.chars, sha256: stored.sha256, inboxId: stored.id };
    }
    const typed = await this.scrub(userId, [other.id, me.id], cross
      ? buildProvenance(from, hop) + " " + typedBody + buildReplyHint(from, wait)
      : "[Message from agent " + me.title + " (session " + me.id + ")] " + typedBody + buildReplyHint(from, wait));
    const outboxId = await this.outbox.enqueue(userId, other.id, "message", typed);
    const queued = () => ({ id: other.id, name: other.title, status: "queued", source: "none", output: "", truncated: 0, delivery });

    let live = this.manager.findLive(other.id, userId);
    if (!live || !live.isAlive) {
      try {
        await this.manager.resume(userId, await this.settings.profile(userId), other.id, { byAgent: true });
      } catch (error) {
        log.warn("agent.message_queued_wake_failed", { userId, toSessionId: other.id, error: String(error).slice(0, 120) });
        return queued();
      }
      live = this.manager.findLive(other.id, userId);
      if (!live) return queued();
      if (!(await this.awaitReady(live))) return queued(); // stays in the outbox; delivered on its next ready
    }
    const target = live;

    const afterPrompts = this.manager.readAgentTurn(other.id, userId)?.prompts ?? 0;
    const collected: string[] = [];
    const unsubscribe = target.subscribe((frame) => { if (frame.type === "output") collected.push(frame.data); });
    try {
      await this.deliverPending(userId, other.id);
      if (!(await this.outbox.isDelivered(outboxId))) return queued();
      if (cross) log.info("agent.cross_project_message", { userId, fromSessionId: me.id, toSessionId: other.id, fromProjectId: me.project_id, toProjectId: other.project_id, chars: body.length, hop, wait });
      log.info("agent.message_delivered", { userId, fromSessionId: me.id, toSessionId: other.id, mode: delivery.mode, chars: delivery.chars, typedChars: typed.length, sha256: delivery.sha256, inboxId: delivery.inboxId, cross });
      await this.links?.record(userId, me.id, other.id, "message", "message", "ask", await this.scrub(userId, [other.id, me.id], body), cross ? { fromTitle: me.title, toTitle: other.title, fromProject: this.projectName(me), toProject: this.projectName(other), toProjectId: other.project_id } : undefined);
      if (!wait) return { id: other.id, name: other.title, status: "sent", source: "none", output: "", truncated: 0, delivery };
      const { why, turn } = await this.awaitTurn(target, userId, afterPrompts, timeoutMs, Date.now());
      if ((why === "done" || why === "quiet") && turn?.reply) await this.links?.record(userId, other.id, me.id, "message", "reply", "reply", await this.scrub(userId, [other.id, me.id], turn.reply));
      return this.scrubResult(userId, [other.id, me.id], { ...this.turnResult(other, target, why, turn, chars, full, stripAnsi(collected.join("")).trim()), delivery });
    } finally {
      unsubscribe();
    }
  }

  /** External AG-UI turn: the same durable delivery/wake path as floq ask, with transcript-only reply extraction. */
  async askExternal(userId: string, targetId: string, prompt: string): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "queued" | "busy"; output: string }> {
    const target = (await this.rows(userId)).find((r) => r.id === targetId);
    if (!target) throw notFound("Target agent not found");
    let live = this.manager.findLive(targetId, userId);
    if (live?.isAlive) {
      const current = this.snapshot(live, userId);
      if (current.status === "working") return { status: "busy", output: "" };
    }
    const afterPrompts = this.manager.readAgentTurn(targetId, userId)?.prompts ?? 0;
    const from = { id: targetId, title: "AG-UI client" }, at = Date.now();
    const delivery = await this.deliverSystem(userId, targetId, from, prompt);
    live = this.manager.findLive(targetId, userId);
    if (delivery === "queued" || !live?.isAlive) return { status: "queued", output: "" };
    const result = await this.watchChannelTurn(userId, targetId, afterPrompts, 600_000, false, { text: prompt, at, from });
    if (result.status === "waiting-for-input") return { status: "waiting-for-input", output: "This agent needs your input in Floq before it can continue." };
    if (result.status === "exit") return live.isAlive ? { status: "done", output: "" } : { status: "queued", output: "" };
    return { status: result.status, output: result.output };
  }

  /**
   * The same for OpenCode and Antigravity, which have no turn records like Claude and Codex: the answer is read from their own
   * conversation record. Also makes sure the message arrived: Enter once more when it is not there, then typed again, once.
   */
  private async watchRecordedTurn(live: Session, userId: string, sent: SentMessage, deadline: number, queued: boolean): Promise<{ status: "done" | "timeout" | "exit"; output: string }> {
    const typedAt = Date.now();
    let step = 0;
    let lookedAt = 0;
    let quietSince: number | null = null;
    while (Date.now() < deadline) {
      if (!live.isAlive) return { status: "exit", output: "" };
      const record = await this.manager.readAgentTranscript(live.id, userId, null, 1).catch(() => null);
      const quiet = Date.now() - live.lastActivity >= QUIET_MS;
      const turn = record ? recordedTurn(record.entries, sent) : null;
      if (record?.state === "none" && quiet && Date.now() - lookedAt > RECORD_LOOK_MS) {
        // A new chat: its conversation is not known yet. Found now, it is read at the next look.
        lookedAt = Date.now();
        if (await this.manager.findConversation(live.id, userId).catch(() => false)) continue;
      }
      if (!quiet) quietSince = null;
      else quietSince ??= Date.now();
      if (turn && quiet) {
        if (turn.reply) return { status: "done", output: await this.scrub(userId, [live.id], turn.reply) };
        // It ended its turn without a word (an error, or stopped by the user).
        if (Date.now() - quietSince! > RECORD_SILENT_MS) return { status: "exit", output: "" };
      } else if (!turn && quiet && !queued) {
        const waited = Date.now() - typedAt;
        if (step === 0 && waited > RECORD_ENTER_MS) { step = 1; live.write("\r"); }
        else if (step === 1 && waited > RECORD_RETYPE_MS) {
          step = 2;
          log.warn("agent.message_typed_again", { userId, toSessionId: live.id });
          await this.deliverSystem(userId, live.id, sent.from, sent.text, sent.lead);
        } else if (step === 2 && waited > RECORD_GIVE_UP_MS) return { status: "exit", output: "" };
      }
      await new Promise((r) => setTimeout(r, this.readiness.pollMs));
    }
    return { status: "timeout", output: "" };
  }

  /**
   * Claude and Codex: the turn that read the message, found by the message itself. A count of turns does not do: a bot that
   * slept had none when it was sent, so its last answer from before looked like the reply, and another message can come first.
   */
  private async watchReadTurn(live: Session, userId: string, sent: SentMessage, afterPrompts: number, deadline: number, queued: boolean): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "exit"; output: string }> {
    let entries: readonly TranscriptEntry[] = [];
    let stamp: string | null = null;
    let read = false;
    let idleSince: number | null = null;
    while (Date.now() < deadline) {
      let unknown = false;
      if (!read) {
        const record: Awaited<ReturnType<SessionManager["readAgentTranscript"]>> | null = await this.manager.readAgentTranscript(live.id, userId, stamp, 1).catch(() => null);
        if (record?.state === "ok") { entries = record.entries; stamp = record.stamp; read = recordedTurn(entries, sent) !== null; }
        unknown = record?.state === "none";
      }
      const { turn, status } = this.snapshot(live, userId);
      if (status === "exited" || status === "asleep") return { status: "exit", output: "" };
      if (status === "waiting-for-input") return { status: "waiting-for-input", output: "" };
      if (status !== "idle") idleSince = null;
      else {
        idleSince ??= Date.now();
        // A new chat has no known record at first, and no answer from before either.
        if (read || (unknown && !!turn && turn.prompts > afterPrompts)) return turn?.reply ? { status: "done", output: await this.scrub(userId, [live.id], turn.reply) } : { status: "exit", output: "" };
        if (!queued && Date.now() - idleSince > RECORD_GIVE_UP_MS) {
          // Recorded in words that were not recognised: what it said since is the answer. Nothing older is.
          const said = closingText(entries);
          return said.reply && said.at && Date.parse(said.at) >= sent.at ? { status: "done", output: await this.scrub(userId, [live.id], said.reply) } : { status: "exit", output: "" };
        }
      }
      await new Promise((r) => setTimeout(r, Math.max(this.readiness.pollMs, 1)));
    }
    return { status: "timeout", output: "" };
  }

  /** Background capture for a channel delivery. Unlike askExternal, this watches up to 30 minutes and never blocks an HTTP request. */
  async watchChannelTurn(userId: string, targetId: string, afterPrompts: number, timeoutMs: number, waitForPrompt = false, sent?: SentMessage): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "exit"; output: string }> {
    const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1_000), 30 * 60_000);
    let live = this.manager.findLive(targetId, userId);
    while (!live?.isAlive && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      live = this.manager.findLive(targetId, userId);
    }
    if (!live?.isAlive) return { status: "exit", output: "" };
    if (sent && (live.provider === "opencode" || live.provider === "antigravity")) return this.watchRecordedTurn(live, userId, sent, deadline, waitForPrompt);
    if (sent && (live.provider === "claude" || live.provider === "codex")) return this.watchReadTurn(live, userId, sent, afterPrompts, deadline, waitForPrompt);
    // A queued delivery may be waiting behind an already-running turn. Do not capture that turn's reply; wait until
    // the outbox types this delivery and it appears as a new transcript prompt.
    while (waitForPrompt && (this.manager.readAgentTurn(targetId, userId)?.prompts ?? 0) <= afterPrompts && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      live = this.manager.findLive(targetId, userId);
      if (!live?.isAlive) {
        while (!live?.isAlive && Date.now() < deadline) { await new Promise((r) => setTimeout(r, POLL_MS)); live = this.manager.findLive(targetId, userId); }
      }
    }
    if (Date.now() >= deadline) return { status: "timeout", output: "" };
    if (!live?.isAlive) return { status: "exit", output: "" };
    const { why, turn } = await this.awaitTurn(live, userId, afterPrompts, deadline - Date.now(), Date.now());
    if (why === "done" && turn?.reply) return { status: "done", output: await this.scrub(userId, [targetId], turn.reply) };
    if (why === "waiting-for-input") return { status: "waiting-for-input", output: "" };
    if (why === "timeout") return { status: "timeout", output: "" };
    return { status: "exit", output: "" };
  }

  /** Where an agent stands and what it said last, for the group chat. `seen`: the answer before, so an unchanged record is not read again. */
  async lastReply(userId: string, id: string, seen?: LastReply): Promise<LastReply> {
    const record = await this.manager.readAgentTranscript(id, userId, seen?.stamp ?? null, 1);
    const live = this.manager.findLive(id, userId);
    const state = !live?.isAlive ? "asleep" : record.status === "waiting-for-input" ? "waiting" : record.status === "working" || Date.now() - live.lastActivity < QUIET_MS ? "working" : "idle";
    if (record.state === "same" && seen) return { ...seen, state };
    const said = closingText(record.entries);
    return { state, stamp: record.stamp, at: said.at, reply: said.reply ? await this.scrub(userId, [id], said.reply) : null };
  }

  /**
   * Subagent -> orchestrator, structured and cheap (`floq progress`, `floq ask-parent`). Stored per session with a
   * cursor. `blocked`, `done` and questions are also pushed as ONE line into the parent's terminal (via the outbox,
   * so a sleeping parent gets it on its next ready). Updates are rate limited and identical pushes are deduped.
   */
  async reportProgress(userId: string, sessionId: string, input: { message?: unknown; percent?: unknown; status?: unknown; question?: unknown }) {
    const me = await this.caller(userId, sessionId);
    const question = input.question === true;
    const message = cleanProgressMessage(input.message);
    const status = question ? "blocked" as const : cleanStatus(input.status);
    const parent = me.parent_session_id ? (await this.rows(userId)).find((r) => r.id === me.parent_session_id) : undefined;
    if (question && !parent) throw badRequest("You have no parent agent; ask the user or use floq ask <UUID> for a specific agent");
    const { event, push } = await this.progressLog.add(userId, me.id, { kind: question ? "question" : "progress", status, percent: cleanPercent(input.percent), message });
    let pushed = false;
    if (push && parent) {
      // Long texts go to the parent's inbox like a long `floq ask`; the terminal only gets a preview and the read command.
      const stored = needsInbox(event.message) ? await this.inbox.store(userId, { id: me.id, title: me.title }, parent.id, await this.scrub(userId, [parent.id, me.id], event.message)) : undefined;
      await this.outbox.enqueue(userId, parent.id, "message", await this.scrub(userId, [parent.id, me.id], pushLine({ id: me.id, title: me.title }, event, stored)));
      void this.deliverPending(userId, parent.id).catch(() => undefined);
      if (this.groups) {
        const said = await this.scrub(userId, [me.id], neutralizeApprovalMarker(String(input.message)).trim());
        await this.groups.reported(userId, parent.id, me.id, said).catch((error) => log.warn("group.report_failed", { userId, sessionId: me.id, error: String(error).slice(0, 120) }));
        this.groups.follow(userId, parent.id);
      }
      // A parent that fell asleep while its helper worked must hear the helper. One the user put to sleep stays asleep.
      if (["idle", "memory-pressure"].includes((parent as { sleep_reason?: string | null }).sleep_reason ?? "") && !this.manager.findLive(parent.id, userId)?.isAlive) {
        void this.settings.profile(userId).then((profile) => this.manager.resume(userId, profile, parent.id, { byAgent: true }))
          .catch((error) => log.warn("agent.parent_wake_failed", { userId, toSessionId: parent.id, error: String(error).slice(0, 120) }));
      }
      pushed = true;
    }
    return { seq: event.seq, status: event.status, pushed, parent: parent ? { id: parent.id, name: parent.title } : null };
  }

  /**
   * Orchestrator side: only NEW progress events of one agent since `cursor`, plus its current status. With `waitSec`
   * (max 30) it long-polls until an event arrives or the status changes, so callers never need long timeouts.
   */
  async watch(userId: string, sessionId: string, name: unknown, since: unknown, waitSec?: number, withReply = false) {
    const { me, other } = await this.target(userId, sessionId, name);
    const from = since === undefined || since === null || since === "" ? 0 : Number(since);
    if (!Number.isInteger(from) || from < 0) throw badRequest("since must be a cursor number from a previous watch");
    const waitMs = Math.min(Math.max(waitSec ?? 0, 0), WATCH_MAX_WAIT_SEC) * 1000;
    const statusOf = () => {
      const live = this.manager.findLive(other.id, userId);
      return live ? this.snapshot(live, userId).status : ("asleep" as AgentStatus);
    };
    const first = statusOf();
    const deadline = Date.now() + waitMs;
    for (;;) {
      const { events, cursor } = await this.progressLog.since(userId, other.id, from);
      const status = statusOf();
      if (events.length || status !== first || Date.now() >= deadline) {
        let reply: string | undefined;
        if (withReply && status === "idle") {
          const live = this.manager.findLive(other.id, userId);
          const turn = live ? this.snapshot(live, userId).turn : null;
          if (turn?.reply) reply = (await this.scrub(userId, [other.id, me.id], truncateReply(turn.reply, DEFAULT_REPLY_CHARS).text));
        }
        const clean = await Promise.all(events.map(async (e) => ({ ...e, message: await this.scrub(userId, [other.id, me.id], e.message) })));
        return { id: other.id, name: other.title, status, changed: status !== first, cursor, events: clean, ...(reply ? { reply } : {}) };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /** Agents in one project are always connected: success within the project, 403 across projects. */
  async connect(userId: string, sessionId: string, from: unknown, to: unknown) {
    const me = await this.caller(userId, sessionId);
    if (!me.lead) throw new HttpError(403, "not_lead", "Only a lead agent can connect agents");
    const a = await this.resolve(userId, from, me);
    const b = await this.resolve(userId, to, me);
    if (a.id === b.id) throw badRequest("Cannot connect an agent to itself");
    if (!this.sameProject(me, a) || !this.sameProject(me, b)) {
      throw new HttpError(403, "other_project", "Agents outside your project cannot be connected with `floq connect`; use `floq link <agent>` to wire yourself to an agent of another project");
    }
    return { ok: true };
  }

  /**
   * `floq link`: wire the caller to any agent of the same user, including other projects. The wire appears on the
   * caller's canvas as a labelled chip for a foreign agent, and both agents' wired context lists the other.
   */
  async link(userId: string, sessionId: string, name: unknown) {
    const { me, other, cross } = await this.target(userId, sessionId, name);
    if (!this.links) throw conflict("Agent links are not available");
    const link = await this.links.upsert(me.id, other.id, "manual", "none");
    if (cross) log.info("agent.cross_project_link", { userId, fromSessionId: me.id, toSessionId: other.id, fromProjectId: me.project_id, toProjectId: other.project_id });
    return { ok: true, linkId: link.id, ids: [me.id, other.id], cross, project: this.projectName(other) };
  }

  /** `skipOrchestratorCheck` is only for SubagentService, which enforces its own depth/children/total limits. `prompt` is the first message. */
  async recruit(userId: string, sessionId: string, input: { name?: unknown; provider?: unknown; model?: unknown; cwd?: unknown; role?: unknown; isolated?: unknown; prompt?: unknown; wire?: unknown; skills?: unknown }, options: { skipOrchestratorCheck?: boolean; defaultProvider?: ProviderId; botName?: string } = {}) {
    const skills = parseRecruitSkills(input.skills);
    const me = await this.caller(userId, sessionId);
    if (!options.skipOrchestratorCheck) assertCanRecruit(me, await this.rows(userId), (a, b) => this.sameProject(a, b));
    let name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 60) throw badRequest("name required (max 60 chars)");
    const taken = new Set((await this.rows(userId)).map((r) => r.title.toLowerCase()));
    // The bot of that name may have a chat already, which carries its name too.
    const asked = name;
    if (me.bot_id) for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${asked.slice(0, 55)} ${n}`;
    if (taken.has(name.toLowerCase())) throw conflict('An agent named "' + name + '" already exists');
    const given = RECRUIT_PROVIDERS.find((id) => id === input.provider);
    let provider: ProviderId = given ?? options.defaultProvider ?? "claude";
    if (input.model !== undefined && typeof input.model !== "string") throw badRequest("model must be a configured model id");
    // `--role` is a preset id (see `floq roles`); any other value is the older free-text brief typed into the terminal.
    const roleText = typeof input.role === "string" ? input.role.trim() : "";
    if (roleText && /^[a-z][a-z0-9-]*$/.test(roleText) && roleText !== GENERALIST_ID && !getAgentRole(roleText) && roleText.length <= 20) {
      throw badRequest("Unknown role \"" + roleText + "\"; run `floq roles` to list presets", "invalid_role");
    }
    const rolePreset = roleText && (roleText === GENERALIST_ID || getAgentRole(roleText)) ? roleText : undefined;
    // New agents join the lead's project: same cwd unless an equivalent path inside it is given.
    const requestedCwd = typeof input.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : undefined;
    let cwd = requestedCwd ?? me.cwd;
    let workspaceId = me.workspace_id ?? undefined;
    const allowedPaths = new Set([me.cwd, me.project_cwd].filter((path): path is string => path !== null && path !== undefined).map(projectPath));
    if (requestedCwd && me.project_id) {
      let normalizedCwd: string;
      try {
        normalizedCwd = safeRelative(requestedCwd);
      } catch {
        throw badRequest("cwd must match a registered workspace in this project", "invalid_cwd");
      }
      const result = await this.pool.query(
        "SELECT id,cwd FROM floq_project_workspaces WHERE project_id=$1 AND user_id=$2 AND cwd=$3 LIMIT 1",
        [me.project_id, userId, normalizedCwd],
      );
      const workspace = result.rows[0] as { id?: unknown; cwd?: unknown } | undefined;
      if (!workspace || typeof workspace.id !== "string" || typeof workspace.cwd !== "string" || projectPath(workspace.cwd) !== normalizedCwd) {
        throw badRequest("cwd must match a registered workspace in this project", "invalid_cwd");
      }
      cwd = safeRelative(workspace.cwd);
      workspaceId = workspace.id;
    } else if (requestedCwd && !allowedPaths.has(projectPath(requestedCwd)) && (me.project_cwd || me.git_url || projectOf(requestedCwd) !== projectOf(me.cwd))) {
      throw new HttpError(403, "other_project", "cwd is outside your project");
    }
    // What a bot recruits is a bot too: a teammate that stays, with a face and a place in the group.
    let model = input.model as string | undefined;
    const joined = me.bot_id && me.bot_org_id && this.bots
      ? await this.bots.forRecruit(userId, me.bot_org_id, me.bot_id, { name: options.botName ?? asked, job: (rolePreset && getAgentRole(rolePreset)?.label) || "Helper", provider })
      : null;
    if (joined && !joined.created && !given) {
      if (joined.bot.provider !== provider) model = undefined;
      provider = joined.bot.provider;
      model ??= joined.bot.model ?? undefined;
    }
    const undo = (error: unknown): never => { if (joined?.created) void this.bots!.remove(userId, me.bot_org_id!, joined.bot.id).catch(() => undefined); throw error; };
    const created: SessionSummary = await this.manager.create(userId, await this.settings.profile(userId), {
      provider,
      model,
      role: rolePreset,
      prompt: options.skipOrchestratorCheck && typeof input.prompt === "string" ? input.prompt : undefined,
      title: name,
      cwd: cwd ?? undefined,
      projectId: me.project_id ?? undefined,
      workspaceId,
    }, {
      projectCwd: me.project_cwd ?? (me.git_url ? me.cwd : projectOf(me.cwd) === "(scratch)" ? null : me.cwd),
      projectGitUrl: me.git_url,
      isolated: input.isolated === true,
      parentSessionId: me.id,
      skills,
      recruitBotId: joined?.bot.id ?? null,
      permissionMode: inheritedPermissionMode(me, provider),
    }).catch(undo);
    await this.groups?.joined(userId, me.id, { id: created.id, name: joined?.bot.name ?? name, botId: joined?.bot.id ?? null }).catch((error) => log.warn("group.join_failed", { userId, sessionId: created.id, error: String(error).slice(0, 120) }));
    if (rolePreset !== undefined) {
      // Preset roles are injected into the first message by SessionManager.create.
    } else if (typeof input.role === "string" && input.role.trim()) {
      const live = this.manager.findLive(created.id, userId);
      const role = input.role.replace(/\r?\n/g, " ").trim().slice(0, 4000);
      setTimeout(() => {
        live?.write(role);
        setTimeout(() => live?.write("\r"), 300);
      }, 6_000).unref();
    }
    if (input.wire !== false) await this.links?.record(userId, me.id, created.id, "recruit", "none", "recruit", roleText || "Recruited " + name + (provider === "codex" ? " (codex)" : ""));
    return { id: created.id, name, provider, model: created.model ?? "default", ...startState(created), skills, ...(created.modelDecision ? { decision: formatDecision(created.modelDecision) } : {}) };
  }

  private serialSpawn<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.spawnQueues.get(userId) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.spawnQueues.set(userId, run);
    void run.finally(() => { if (this.spawnQueues.get(userId) === run) this.spawnQueues.delete(userId); }).catch(() => undefined);
    return run;
  }

  private async resolveSpawnProject(
    userId: string,
    me: { project_id: string | null; project_name: string | null; org_id?: string | null; role?: string | null },
    selector: string | undefined,
  ): Promise<{ projectId: string | null; projectName: string | null; cross: boolean }> {
    if (!selector) {
      return { projectId: me.project_id, projectName: me.project_id ? this.projectName(me) : null, cross: false };
    }
    const projects = (await this.pool.query(
      "SELECT id, name, display_name, cwd, organization_id FROM floq_projects WHERE user_id = $1",
      [userId],
    )).rows as Array<{ id: string; name: string; display_name?: string | null; cwd?: string | null; organization_id?: string | null }>;
    let matched: { id: string; name: string; display_name?: string | null; organization_id?: string | null } | undefined;
    if (UUID_RE.test(selector)) {
      matched = projects.find((p) => p.id.toLowerCase() === selector.toLowerCase());
      if (!matched) throw notFound('Project "' + selector + '" not found');
    } else {
      const needle = selector.toLowerCase();
      const sameOrg = (p: { organization_id?: string | null }) => !me.org_id || !p.organization_id || p.organization_id === me.org_id;
      const exactAll = projects.filter((p) => p.name.toLowerCase() === needle || (p.display_name ?? "").toLowerCase() === needle);
      const exactMine = exactAll.filter(sameOrg);
      const exact = exactMine.length ? exactMine : exactAll;
      if (exact.length === 1) matched = exact[0];
      else if (exact.length > 1) throw conflict('More than one project is named "' + selector + '"; pass its project UUID');
      else {
        const partialAll = projects.filter((p) => p.name.toLowerCase().includes(needle) || (p.display_name ?? "").toLowerCase().includes(needle));
        const partialMine = partialAll.filter(sameOrg);
        const partial = partialMine.length ? partialMine : partialAll;
        if (partial.length === 0) throw notFound('Project "' + selector + '" not found');
        if (partial.length > 1) throw conflict('More than one project matches "' + selector + '"; pass its project UUID');
        matched = partial[0];
      }
    }
    if (me.org_id && matched.organization_id && matched.organization_id !== me.org_id) {
      throw new HttpError(403, "cross_org_disabled", '"' + (matched.display_name || matched.name) + '" is in a different organization');
    }
    const cross = matched.id !== me.project_id;
    if (cross && !(await this.crossAllowed(userId, me))) {
      throw new HttpError(403, "cross_project_disabled", 'Cannot spawn an orchestrator in project "' + (matched.display_name || matched.name) + '" because the user turned off "Allow agents to talk across projects" in Settings > Agents');
    }
    return { projectId: matched.id, projectName: matched.display_name || matched.name, cross };
  }

  /**
   * `floq orchestrator spawn`: starts a new top-level lead orchestrator (parent_session_id = NULL, own depth-0 subagent
   * budget) in the caller's project or another project of the same user, wires it to the caller unless --no-wire, and
   * delivers the task with a header explaining who invoked it and how to report back.
   */
  async spawnOrchestrator(
    userId: string,
    sessionId: string,
    input: { name?: unknown; task?: unknown; project?: unknown; provider?: unknown; model?: unknown; wire?: unknown },
  ) {
    if (typeof input.task !== "string" || !input.task.trim() || input.task.length > 20_000 || input.task.includes("\u0000")) {
      throw badRequest("task required (max 20000 chars)", "invalid_task");
    }
    const task = input.task.trim();
    const rawName = typeof input.name === "string" ? oneLine(input.name, 60) : "";
    if (!rawName) throw badRequest("name required (max 60 chars)");
    if (input.provider !== undefined && (typeof input.provider !== "string" || !RECRUIT_PROVIDERS.includes(input.provider as ProviderId))) {
      throw badRequest("provider must be claude, codex, opencode or antigravity");
    }
    if (input.model !== undefined && typeof input.model !== "string") {
      throw badRequest("model must be a configured model id");
    }
    if (input.project !== undefined && (typeof input.project !== "string" || !input.project.trim())) {
      throw badRequest("project must be a project name or UUID", "invalid_project");
    }

    return this.serialSpawn(userId, async () => {
      const rows = await this.rows(userId);
      const me = rows.find((r) => r.id === sessionId);
      if (!me) throw notFound("Calling session not found");
      assertCanSpawnOrchestrator(me, rows, (a, b) => this.sameProject(a, b));

      const lineage = (await this.pool.query(
        "SELECT id, invoked_by_session_id FROM agent_sessions WHERE user_id = $1 AND provider <> 'shell'",
        [userId],
      )).rows as Array<{ id: string; invoked_by_session_id?: string | null }>;
      const callerHop = orchestratorHopOf(lineage.length ? lineage : rows, me.id);
      if (callerHop >= ORCHESTRATOR_SPAWN_MAX_HOP) {
        throw new HttpError(
          403,
          "orchestrator_hop_limit",
          `Orchestrator spawn hop limit reached (max ${ORCHESTRATOR_SPAWN_MAX_HOP}); an orchestrator spawned by a spawned orchestrator cannot spawn further.`,
        );
      }

      const target = await this.resolveSpawnProject(userId, me, typeof input.project === "string" ? input.project.trim() : undefined);

      const liveSpawned = rows.filter((r) => (r.invoked_by_session_id ?? null) === me.id && (r.state === "running" || r.state === "starting"));
      if (liveSpawned.length >= ORCHESTRATOR_SPAWN_MAX_LIVE) {
        throw new HttpError(
          429,
          "orchestrator_spawn_limit",
          `You already have ${liveSpawned.length} live spawned orchestrators (max ${ORCHESTRATOR_SPAWN_MAX_LIVE}). Wait for one to finish or dismiss one first.`,
        );
      }

      const brief = buildSpawnedOrchestratorBrief({ id: me.id, title: me.title, projectName: me.project_id ? this.projectName(me) : null }, callerHop + 1, task);
      if (brief.length > 20_000) throw badRequest("task is too long with header (max 20000 chars total)", "invalid_task");

      const targetProjectKey = target.projectId ? "project:" + target.projectId : "caller:" + this.projectIdentity(me);
      this.spawnGuard.admit(me.id, targetProjectKey, task);

      const name = uniqueName(rawName, rows.map((r) => r.title));
      const provider: ProviderId = (typeof input.provider === "string" ? (input.provider as ProviderId) : undefined) ?? (me.provider !== "shell" ? me.provider : "claude");

      const created: SessionSummary = await this.manager.create(userId, await this.settings.profile(userId), {
        provider,
        model: input.model as string | undefined,
        role: ORCHESTRATOR_ROLE_ID,
        lead: true,
        prompt: brief,
        title: name,
        ...(target.projectId ? { projectId: target.projectId } : { cwd: me.cwd ?? undefined }),
      }, {
        ...(target.projectId
          ? { orgId: me.org_id ?? undefined }
          : {
              projectCwd: me.project_cwd ?? (me.git_url ? me.cwd : projectOf(me.cwd) === "(scratch)" ? null : me.cwd),
              projectGitUrl: me.git_url,
            }),
        parentSessionId: null,
        invokedBySessionId: me.id,
        permissionMode: inheritedPermissionMode(me, provider),
      });

      if (input.wire !== false) {
        await this.links?.record(
          userId,
          me.id,
          created.id,
          "recruit",
          "none",
          "recruit",
          "Spawned orchestrator " + name + (target.projectName ? " in " + target.projectName : ""),
          target.cross ? { fromTitle: me.title, toTitle: name, fromProject: this.projectName(me), toProject: target.projectName ?? "(scratch)", toProjectId: target.projectId } : undefined,
        );
      }

      log.info("orchestrator.spawn", { userId, invokerId: me.id, id: created.id, hop: callerHop + 1, projectId: target.projectId, cross: target.cross });
      return {
        id: created.id,
        name,
        provider,
        model: created.model ?? "default",
        ...startState(created),
        role: ORCHESTRATOR_ROLE_ID,
        lead: true,
        parentId: null,
        invokedBy: me.id,
        hop: callerHop + 1,
        project: { id: target.projectId, name: target.projectName ?? "(scratch)", same: !target.cross },
        wired: input.wire !== false,
        ...(created.modelDecision ? { decision: formatDecision(created.modelDecision) } : {}),
      };
    });
  }

  /** Orchestrators spawned by this session (`floq orchestrator list`). */
  async listSpawnedOrchestrators(userId: string, sessionId: string) {
    const rows = await this.rows(userId);
    const me = rows.find((r) => r.id === sessionId);
    if (!me) throw notFound("Calling session not found");
    const lineage = (await this.pool.query(
      "SELECT id, invoked_by_session_id FROM agent_sessions WHERE user_id = $1 AND provider <> 'shell'",
      [userId],
    )).rows as Array<{ id: string; invoked_by_session_id?: string | null }>;
    const hop = orchestratorHopOf(lineage.length ? lineage : rows, me.id);
    const spawned = rows.filter((r) => (r.invoked_by_session_id ?? null) === me.id);
    const liveCount = spawned.filter((r) => r.state === "running" || r.state === "starting").length;
    return {
      orchestrators: spawned.map((r) => ({
        id: r.id,
        name: r.title,
        provider: r.provider,
        model: r.model ?? "default",
        ...this.actualFields(r.id),
        state: r.state,
        project: { id: r.project_id, name: this.projectName(r), same: this.sameProject(me, r) },
        hop: orchestratorHopOf(lineage.length ? lineage : rows, r.id),
      })),
      hop,
      maxHop: ORCHESTRATOR_SPAWN_MAX_HOP,
      liveCount,
      maxLive: ORCHESTRATOR_SPAWN_MAX_LIVE,
      canSpawn: (me.role === ORCHESTRATOR_ROLE_ID || me.lead) && hop < ORCHESTRATOR_SPAWN_MAX_HOP && liveCount < ORCHESTRATOR_SPAWN_MAX_LIVE,
    };
  }

  async dismiss(userId: string, sessionId: string, name: unknown) {
    const me = await this.caller(userId, sessionId);
    const other = await this.resolve(userId, name, me);
    if (other.id === me.id) throw badRequest("An agent cannot dismiss itself");
    const spawnedByMe = (other.invoked_by_session_id ?? null) === me.id;
    if (!spawnedByMe && !this.sameProject(me, other)) throw new HttpError(403, "other_project", "That agent is in a different project");
    // A lead may dismiss any agent of its project; an invoker may dismiss orchestrators it spawned (including cross-project)
    // along with their subagents; any other agent only the agents it recruited itself, directly or through its own recruits.
    if (!me.lead || spawnedByMe) {
      const tree = (await this.pool.query("SELECT id, parent_session_id FROM agent_sessions WHERE user_id = $1", [userId])).rows as { id: string; parent_session_id: string | null }[];
      if (!me.lead && !spawnedByMe && !descendantsOf(tree, me.id).includes(other.id)) {
        throw new HttpError(403, "not_recruiter", "You can only dismiss agents you recruited; ask your lead to dismiss others");
      }
      // Like `floq subagent dismiss`: its own recruits go too, deepest first, so none is left without a recruiter.
      for (const id of descendantsOf(tree, other.id).reverse()) await this.manager.remove(id, userId);
    }
    await this.manager.remove(other.id, userId);
    return { ok: true };
  }

  // --- shared notes (visible to all of one user's agents) ---
  private noteName(name: unknown): string {
    if (typeof name !== "string" || !NOTE_NAME.test(name)) throw badRequest("note name must be 1-80 chars of letters, digits, space, . _ -");
    return name;
  }

  async noteWrite(userId: string, name: unknown, content: unknown, append: boolean) {
    const n = this.noteName(name);
    if (typeof content !== "string" || content.length > 100_000) throw badRequest("content required (max 100000 chars)");
    await this.pool.query(
      `INSERT INTO agent_notes (user_id, name, content) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, name) DO UPDATE SET content = ${append ? "agent_notes.content || E'\\n' || EXCLUDED.content" : "EXCLUDED.content"}, updated_at = now()`,
      [userId, n, content],
    );
    return { ok: true };
  }

  async noteRead(userId: string, name: unknown) {
    const r = await this.pool.query("SELECT content FROM agent_notes WHERE user_id = $1 AND name = $2", [userId, this.noteName(name)]);
    if (!r.rows[0]) throw notFound("Note not found");
    return { content: r.rows[0].content as string };
  }

  async noteList(userId: string) {
    const r = await this.pool.query("SELECT name, updated_at FROM agent_notes WHERE user_id = $1 ORDER BY name", [userId]);
    return { notes: r.rows.map((x) => ({ name: x.name as string, updatedAt: new Date(x.updated_at).toISOString() })) };
  }
}

function projectPath(path: string): string {
  try {
    return safeRelative(path);
  } catch {
    return path;
  }
}
