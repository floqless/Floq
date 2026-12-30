// Mirrors runtime/src/types.ts and the REST payloads in runtime/src/server.ts.

export type ProviderId = "claude" | "codex" | "opencode" | "antigravity" | "acp" | "shell";

export const PROVIDER_IDS: readonly ProviderId[] = ["claude", "codex", "opencode", "antigravity", "acp", "shell"];

export type AgentProviderId = Exclude<ProviderId, "shell">;

/** ACP agents come with a later release. While false the app does not offer them; agents that already run this way keep working. */
export const ACP_RELEASED: boolean = false;

export const RECRUIT_PROVIDERS: readonly AgentProviderId[] = ["claude", "codex", "opencode", "antigravity", ...(ACP_RELEASED ? ["acp" as const] : [])];

export interface AcpAgentConfig {
  id: string;
  label: string;
  command: string;
  args?: string[];
}

export interface AcpAgentInfo {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
  builtin: boolean;
  supportsResume: boolean;
}

/** What an agent may do without asking; which ones it has depends on its CLI (src/lib/permission-modes.ts). */
export type PermissionModeId = "ask" | "edits" | "plan" | "auto" | "bypass";

export interface SwitchAgentProviderInput {
  provider: AgentProviderId;
  model?: string | null;
  codexAccountId?: string;
  /** Interrupt the agent's current turn. Needs the runtime capability "session-provider-switch-force". */
  force?: boolean;
}

/** Providers authenticated by an API key or env var from the vault (no subscription login flow). */
export type KeyProviderId = "opencode" | "antigravity";

export type SessionState = "starting" | "running" | "sleeping" | "exited" | "failed";

export interface OpsStats {
  range: "24h" | "7d" | "30d"; from: string; to: string; generatedAt: string; bucket: "hour" | "day";
  totals: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; totalTokens: number; estCostUsd: number; cacheHitRate: number; cacheSavingsUsd: number; turns: number; toolCalls: number; toolErrors: number; sessionsActive: number };
  previous: { totalTokens: number; estCostUsd: number; turns: number };
  series: Array<{ t: string; byProvider: Partial<Record<"claude" | "codex" | "opencode" | "antigravity", { tokens: number; costUsd: number }>> }>;
  byModel: Array<{ provider: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; totalTokens: number; estCostUsd: number; turns: number }>;
  byProject: Array<{ projectId: string | null; projectName: string; totalTokens: number; estCostUsd: number; sessions: number }>;
  topSessions: Array<{ sessionId: string; title: string; provider: string; model: string; projectId: string | null; state: SessionState; totalTokens: number; estCostUsd: number; turns: number; toolCalls: number; lastActivityAt: string }>;
  tools: Array<{ name: string; calls: number; errors: number }>;
  ops: { agents: { running: number; sleeping: number; starting: number; failed: number; total: number }; createdInRange: number; failedInRange: number; decisions: { pending: number; answeredInRange: number; medianAnswerSeconds: number | null }; approvals: { pending: number; grantedInRange: number; deniedInRange: number; medianAnswerSeconds: number | null }; subagents: { awake: number; total: number }; accountSwitches: number | null };
  coverage: { sessionsScanned: number; sessionsWithoutUsage: number; providersWithoutTokenData: string[] };
}

/** Mirrors runtime/src/modelTiers.ts ModelTier. */
export type ModelTier = "fast" | "standard" | "strong" | "top";

/** Mirrors runtime/src/plugins/sdk.ts ReasoningEffort. */
export type ReasoningEffort = "low" | "medium" | "high";

/** Mirrors runtime/src/plugins/modelAdvisor.ts AdviceReason. */
export type AdviceReason = "advice" | "cache" | "low-confidence" | "no-advice" | "no-task" | "timeout" | "error" | "circuit-open" | "disabled";

/** Mirrors runtime/src/plugins/modelAdvisor.ts ModelDecision. Never holds task text, keys or headers. */
export interface ModelDecision {
  advisor: string | null;
  source: string | null;
  tier: ModelTier | null;
  effort: ReasoningEffort | null;
  confidence: number | null;
  defaultTier: ModelTier | null;
  finalTier: ModelTier | null;
  model: string | null;
  reason: AdviceReason;
  latencyMs: number;
  costUsd: number | null;
  taskHash: string | null;
  taskChars: number;
  /** Set by the session manager: why the user's own agent outcomes replaced the default pick with `model`. */
  adaptive?: string;
  /** Set by the session manager: false when the provider's CLI has no way to take the effort. */
  effortApplied?: boolean;
}

/** One provider conversation an agent has had (agent_conversations). `current` = the one a resume continues. */
export interface AgentConversation {
  id: string;
  provider: ProviderId;
  providerSessionId: string;
  startedAt: string;
  endedReason: "fresh_start" | "provider_switch" | "switched" | "superseded" | null;
  current: boolean;
}

export type ConversationTransferMode = "fresh" | "merge";

export interface ConversationTransferNewAgent {
  provider: AgentProviderId;
  model?: string;
  role?: string;
  title?: string;
}

export interface ConversationTransferPreviewInput {
  targetSessionId: string | null;
  newAgent?: ConversationTransferNewAgent;
  mode: ConversationTransferMode;
}

export interface ConversationTransferPreview {
  modes: ConversationTransferMode[];
  warnings: string[];
  draft: string;
  token: string;
}

export interface ConversationTransferResult {
  targetSessionId: string;
  receipt: {
    sourceSessionId: string;
    sourceConversationId: string;
    mode: ConversationTransferMode;
    deliveredAt: string;
  };
}

export interface SessionSummary {
  id: string;
  provider: ProviderId;
  title: string;
  state: SessionState;
  cwd: string;
  organizationId?: string;
  /** Isolated project worktree's underlying checkout, when this session uses one. */
  projectCwd?: string | null;
  projectId?: string | null;
  worktreeId?: string | null;
  branch?: string | null;
  /** Source URL for sessions created by cloning a repository, if any. */
  gitUrl?: string | null;
  cols: number;
  rows: number;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  signal: number | null;
  pid: number | null;
  seq: number;
  bufferedBytes: number;
  droppedBytes: number;
  resumeCount: number;
  sleepReason: string | null;
  model?: string | null;
  /** Reasoning effort the CLI was started with. */
  effort?: ReasoningEffort | null;
  /** Set for an automatic model pick: what was chosen and why ("Auto → …" hint). */
  modelDecision?: ModelDecision | null;
  /** The Codex login used by this agent, including the primary account. */
  codexAccountId?: string | null;
  /** Agent role preset id, or null/absent for a generalist. "orchestrator" = the only role that can recruit. */
  role?: string | null;
  /** The bot this conversation belongs to; null or absent for a plain agent. */
  botId?: string | null;
  /** What this chat may do without asking; null = the setting for its kind of agent, absent on older runtimes. */
  permissionMode?: string | null;
  /** Session that recruited this one via the floq CLI, or null. */
  /** True once the agent was removed: its conversation is kept and listed under Conversations, not on the canvas. */
  archived?: boolean;
  parentSessionId?: string | null;
  /** Turn status of a running agent; only present on polled session lists. */
  activity?: "working" | "idle" | "waiting-for-input";
  /** Set while the agent runs on a usage-limit fallback (or waits, paused, for the limit to reset). */
  fallback?: SessionFallback | null;
  /** Per-agent usage-limit policy; absent/null = the default chain. */
  fallbackOverride?: "model" | "pause" | null;
}

export interface SessionFallback {
  /** Where the agent was routed, or "paused". */
  kind: "model" | "account" | "codex" | "claude" | "opencode" | "antigravity" | "paused";
  /** The agent's origin provider. Absent on older runtimes (Claude). */
  from?: "claude" | "codex";
  label: string;
  originLabel: string;
  resetsAt: string | null;
  keep: boolean;
  /** Paused only: why the agent is paused. */
  reason?: "no_step" | "pause_override" | "fallback_loop" | "steps_unavailable";
  /** Paused only: label of the Claude account the agent waits for. */
  account?: string;
}

/** Result of a badge action: `applied: false` says it changed nothing (no fallback any more, or the limit is still on). */
export interface FallbackActionResult {
  session: SessionSummary;
  applied: boolean;
  reason?: "no_fallback" | "still_limited";
  resetsAt?: string;
}

export type ProviderStepKind = "opencode" | "antigravity";

/** A step of the chain for Claude agents. `model` is "auto" or a model id. */
export type FallbackStep =
  | { kind: "model"; enabled: boolean; ladder: string[] }
  | { kind: "account"; enabled: boolean; slots: string[] }
  | { kind: "codex" | ProviderStepKind; enabled: boolean; model: string };

/**
 * A step of the chain for Codex agents. `slots` are Codex account ids in the user's order, `excluded` the ones the user unchecked
 * (an account in neither list is tried after `slots`), `ladder` Codex model ids (high to low).
 */
export type CodexStep =
  | { kind: "account"; enabled: boolean; slots: string[]; excluded?: string[] }
  | { kind: "model"; enabled: boolean; ladder: string[] }
  | { kind: "claude" | ProviderStepKind; enabled: boolean; model: string };

/** What happens when an agent hits its plan usage limit. */
export interface UsageFallback {
  enabled: boolean;
  steps: FallbackStep[];
  swapBack: boolean;
  /** Mirrors the account step of `codexChain`, for older clients. */
  codexAccounts?: { enabled: boolean; slots: string[] };
  /** Absent on older runtimes and in settings never saved with it. */
  codexChain?: { steps: CodexStep[] };
}

export interface AgentRole {
  id: string;
  label: string;
  summary: string;
  icon: string;
  capability: string;
  readOnly: boolean;
  whenToUse: string;
}

/** A lasting teammate (GET /v1/bots). Its conversations are ordinary agent sessions with this `botId`. */
export interface Bot {
  id: string;
  name: string;
  job: string;
  instructions: string;
  /** Seed of the avatar (lib/robot-avatar.ts), chosen by the user: not the bot's id. */
  avatarSeed: string;
  provider: AgentProviderId;
  model: string | null;
  effort: ReasoningEffort | null;
  canRecruit: boolean;
  /** The bot that brought it in for a task. Null or absent: the user made it. */
  recruitedBy?: string | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type BotInput = Pick<Bot, "name" | "provider"> & Partial<Omit<Bot, "id" | "createdAt" | "updatedAt">>;

/** Text to start a bot from; copied into the form and freely editable. */
export interface BotTemplate { id: string; name: string; job: string; instructions: string; summary: string }

export interface ProjectWorkspace {
  id: string;
  cwd: string;
  name: string;
  branch: string | null;
  isWorktree: boolean;
  /** Sidebar collapse state, stored on the server with the workspace. */
  navExpanded: boolean;
  sessionIds: string[];
}

export interface RuntimeProject {
  id: string;
  name: string;
  displayName: string | null;
  imageUrl: string | null;
  /** Catalog icon (kebab-case Tabler name) and #rrggbb tint; when iconName is set it wins over imageUrl. */
  iconName: string | null;
  iconColor: string | null;
  gitUrl: string | null;
  cwd: string;
  organizationId?: string;
  createdAt: string;
  workspaces: ProjectWorkspace[];
}

export interface TaskCard { id: string; title: string; description: string; position: number; assigneeId: string | null; dueAt: string | null; createdAt: string; updatedAt: string }
export interface TaskList { id: string; title: string; position: number; cards: TaskCard[] }
export interface TaskBoard { id: string; organizationId: string; title: string; createdAt: string; lists: TaskList[] }
export type SlugReason = "invalid" | "reserved" | "taken";
export interface SlugAvailability { slug: string; normalized: string; available: boolean; reason?: SlugReason }
export type OrganizationRole = "owner" | "admin" | "member";
export interface OrganizationMember { id: string; name: string; email: string; role: OrganizationRole }
export interface Organization { id: string; name: string; slug: string; role: OrganizationRole; /** The user's own always-present organization: cannot be deleted, left or invited to. */ personal?: boolean; /** Relative runtime URL of the uploaded image (versioned), or null. Fetch it with RuntimeClient.organizationImage. */ imageUrl?: string | null; createdAt?: string; members: OrganizationMember[] }
/** Pending invitation as the organization's owners and admins see it. */
export interface OrganizationInvitation { id: string; email: string; role: "admin" | "member"; invitedBy: string; createdAt: string; expiresAt: string; status: "pending" | "expired" }
/** Returned once when an invitation is created or resent. The runtime has no email transport, so delivery is always "manual". */
export interface IssuedOrganizationInvitation extends OrganizationInvitation { token: string; delivery: "manual" }
/** An invitation addressed to the signed-in user's email. */
export interface IncomingOrganizationInvitation { id: string; organization: { id: string; name: string; slug: string }; role: "admin" | "member"; invitedBy: string; expiresAt: string }

/** What deleting a Floq-created worktree would lose (read-only; GET .../delete-status). */
export interface WorktreeDeleteStatus {
  path: string;
  branch: string | null;
  /** The local floq/<id> branch that would also be deleted, or null. */
  floqBranch: string | null;
  baseBranch: string | null;
  missing: boolean;
  uncommittedFiles: number;
  commitsNotOnBase: number;
  unpushedCommits: number;
  /** Commits that exist on no other branch or remote: lost if the worktree is deleted. */
  unsavedCommits: number;
  sessions: { live: Array<{ id: string; title: string }>; idle: number };
}

export interface WorktreeDeleteResult {
  alreadyGone: boolean;
  branchDeleted: string | null;
  branchNote: string | null;
  idleSessions: number;
}

/** One checkout (main or worktree) a project owns; part of the delete-project confirmation. */
export interface ProjectCheckoutReport {
  workspaceId: string;
  path: string;
  kind: "project" | "worktree";
  branch: string | null;
  /** Floq created this directory and will delete it. False: outside Floq's directories, left untouched. */
  managed: boolean;
  state: "ok" | "missing" | "unreadable" | "unmanaged";
  uncommittedFiles: number | null;
}

/** What deleting a project would remove (read-only; GET /v1/projects/:id/delete-status). */
export interface ProjectDeleteStatus {
  project: { id: string; name: string };
  sessions: { total: number; live: number };
  notes: number;
  checkouts: ProjectCheckoutReport[];
  worktrees: number;
  dirtyWorktrees: number;
  dirtyMainCheckout: boolean;
  unmanagedCheckouts: number;
  unreadableCheckouts: number;
}

export interface ProjectDeleteResult {
  deleted: true;
  sessionsDeleted: number;
  removedCheckouts: number;
  leftovers: Array<{ path: string; reason: string }>;
}

/** Per-user sidebar folder layout stored on the runtime (GET/PUT /v1/project-folders). */
export interface ProjectFoldersDoc {
  folders: Array<{ id: string; name: string }>;
  root: Array<{ kind: "project" | "folder"; id: string }>;
  membership: Record<string, string[]>;
  expanded: Record<string, boolean>;
}
export interface ProjectFoldersState { version: number; doc: ProjectFoldersDoc | null; updatedAt: string | null }

export type SkillScope = "global" | "project";
export type SkillSource = "project" | "home" | "bundled";
export interface RuntimeSkill {
  name: string;
  description: string;
  provider: "claude" | "codex";
  scope: SkillScope;
  source: SkillSource;
  location: string;
}
export interface RuntimeSkillFile { path: string; size: number }
export interface RuntimeMcpServer {
  name: string;
  provider: "claude" | "codex";
  scope: SkillScope;
  source: "project" | "home" | "bundled";
  transport: "stdio" | "http" | "sse" | "unknown";
  command?: string;
  urlHost?: string;
  /** Shipped with the runtime image (for example context7): it cannot be removed. */
  protected?: boolean;
  /** Env or header values come from the vault; only the secret names are listed. */
  usesSecrets?: boolean;
  secretNames?: string[];
}
export type McpProviderChoice = "claude" | "codex" | "both";
export interface McpServerDraft {
  name: string;
  type: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}
export interface McpNewSecret { name: string; value: string; description?: string }
export interface RuntimeSkillCatalogItem {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs: number;
}
export interface RuntimeSkillCatalogPreview {
  skill: RuntimeSkillCatalogItem;
  files: Array<{ path: string; size: number }>;
  markdown: string;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  command: string;
  available: boolean;
  version: string | null;
  args: string[];
  /** Env var (vault secret exposed as env) the provider needs because it has no login flow. */
  needsApiKey?: string;
  apiKeyConfigured?: boolean;
  /** Antigravity: signed in with a Google account (no API key needed). */
  oauthConnected?: boolean;
  /** Selectable models; absent on older runtimes. */
  models?: ModelOption[];
}

export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  default?: boolean;
}

export interface ServerInfo {
  name: "floq-runtime";
  version: string;
  startedAt: string;
  providers: ProviderId[];
  maxSessions: number;
  activeSessions: number;
  /** Optional features; absent on older runtimes. */
  capabilities?: string[];
  /** Server default IANA time zone and its source; absent on older runtimes. */
  timeZone?: { zone: string; source: "FLOQ_TIMEZONE" | "TZ" | "system" };
}

export interface RuntimeInfo {
  server: ServerInfo;
  providers: ProviderInfo[];
  githubConfigured: boolean;
}

export interface CreateSessionInput {
  provider: ProviderId;
  title?: string;
  cwd?: string;
  /** Shell sessions only: open in the runtime user's home directory, no project. */
  home?: boolean;
  projectId?: string;
  workspaceId?: string;
  isolated?: boolean;
  gitUrl?: string;
  specKit?: boolean;
  lead?: boolean;
  /** Model id, or "auto" to let the role's capability choose. */
  model?: string;
  /** Reasoning effort for CLIs that take one; an "auto" pick may set it. */
  effort?: ReasoningEffort;
  /** Agent role preset id from /v1/agent-roles. */
  role?: string;
  /** Start as a conversation of this bot; never together with `role`. Needs the runtime capability "bots". */
  botId?: string;
  /** Initial prompt passed to the CLI at launch. */
  prompt?: string;
  cols?: number;
  rows?: number;
}

export interface UserSettings {
  claudeAutoApprove: boolean;
  codexAutoApprove: boolean;
  /** Absent on runtimes that predate the OpenCode / Antigravity providers (treated as on). */
  opencodeAutoApprove?: boolean;
  antigravityAutoApprove?: boolean;
  /** Custom ACP agents configured by the user. Absent on older runtimes. */
  acpAgents?: AcpAgentConfig[];
  /** Default false: auto-approve ACP permission requests. Absent on older runtimes. */
  acpAutoApprove?: boolean;
  /** Agents that run without asking also skip Floq's own approvals. Absent on older runtimes (off). */
  skipFloqApprovals?: boolean;
  gitName: string | null;
  gitEmail: string | null;
  github: { login: string; connectedAt: string } | null;
  /** Absent on older runtimes. */
  gitCoauthor?: boolean;
  gitCoauthorAvailable?: boolean;
  /** Absent on older runtimes (treated as on). */
  alwaysRecruitSubagents?: boolean;
  /** Absent on older runtimes (treated as on). */
  allowCrossProjectAgents?: boolean;
  /** Max direct subagents per agent; null/absent = default (6). Absent on older runtimes. */
  subagentMaxChildren?: number | null;
  /** Max subagents in total; null/absent = default (24). Absent on older runtimes. */
  subagentMaxTotal?: number | null;
  /** Operator ceilings the two limits are clamped to. Absent on older runtimes (UI falls back to 32 / 200). */
  subagentCeilings?: { maxChildren: number; maxTotal: number };
  /** Absent on older runtimes (treated as acknowledged). */
  autoApproveAcknowledged?: boolean;
  /** Absent on older runtimes. */
  usageFallback?: UsageFallback;
  /** Shared agent browser toggle. Absent on older runtimes (treated as on). */
  agentBrowser?: boolean;
  /** Where the agent browser's traffic leaves from. Absent on older runtimes (treated as "server"). */
  agentBrowserEgress?: "server" | "desktop" | "desktop-fallback";
  /** Raised every time the user stops using their own connection. Absent on older runtimes. */
  agentBrowserEgressRevision?: number;
  /** Claude sessions load claude.ai connectors. Absent on older runtimes (treated as on). */
  claudeAiConnectors?: boolean;
}

export type ConnectorDiagnostic = "api_key" | "needs_signin" | "missing_scope";

export interface ClaudeConnector {
  name: string;
  displayName: string;
  host: string;
  connected: boolean;
}

/** GET /v1/claude/connectors (read-only; the runtime never returns tokens). */
export interface ClaudeConnectors {
  diagnostics: ConnectorDiagnostic[];
  connectors: ClaudeConnector[];
  error?: "unavailable";
  fetchedAt: string;
}

export interface SettingsPatch {
  claudeAutoApprove?: boolean;
  codexAutoApprove?: boolean;
  opencodeAutoApprove?: boolean;
  antigravityAutoApprove?: boolean;
  acpAgents?: AcpAgentConfig[];
  acpAutoApprove?: boolean;
  skipFloqApprovals?: boolean;
  gitName?: string | null;
  gitEmail?: string | null;
  gitCoauthor?: boolean;
  alwaysRecruitSubagents?: boolean;
  allowCrossProjectAgents?: boolean;
  subagentMaxChildren?: number | null;
  subagentMaxTotal?: number | null;
  autoApproveAcknowledged?: true;
  usageFallback?: UsageFallback | null;
  agentBrowser?: boolean;
  agentBrowserEgress?: "server" | "desktop" | "desktop-fallback";
  /** Filled in by the client: what the user saw when they turned their connection on. */
  agentBrowserEgressRevision?: number;
  claudeAiConnectors?: boolean;
}

/** The fixed Floq subagent policy, read-only (GET /v1/subagents/policy). */
export interface SubagentPolicy {
  enabled: boolean;
  limits: { maxDepth: number; maxChildren: number; maxTotal: number };
  tools: Array<{ name: string; command: string; summary: string }>;
  instruction: string;
}

export type Exposure = "tool" | "env";

export interface SecretInfo {
  name: string;
  description: string;
  expose: Exposure;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export interface VaultExportFile {
  format: "floq-vault-export";
  version: 1;
  createdAt: string;
  count: number;
  kdf: {
    name: "scrypt";
    N: 131072;
    r: 8;
    p: 1;
    salt: string;
  };
  cipher: {
    name: "aes-256-gcm";
    iv: string;
    tag: string;
  };
  data: string;
}

export interface VaultExportResult {
  filename: string;
  file: VaultExportFile;
}

export type VaultImportItemStatus = "new" | "exists" | "invalid";

export interface VaultImportPreviewItem {
  name: string;
  description: string;
  expose: Exposure | null;
  status: VaultImportItemStatus;
  reason?: string;
}

export interface VaultImportPreviewResult {
  items: VaultImportPreviewItem[];
}

export type VaultImportConflict = "skip" | "overwrite";

export interface VaultImportResult {
  imported: string[];
  skipped: string[];
  secrets: SecretInfo[];
}

/** A wire between two agent sessions on the Canvas (directed from -> to). */
/** An agent wired to a canvas Browser node (node ids are the part after `browser:`). */
export interface BrowserLink { nodeId: string; sessionId: string; projectId: string | null }

export interface AgentLink {
  id: string;
  projectId: string | null;
  fromSessionId: string;
  toSessionId: string;
  kind: "recruit" | "message" | "manual";
  createdAt: string;
  lastMessageAt: string | null;
  messageCount: number;
  /** Wire to an agent of another project: the end outside the requested project. */
  foreign?: { sessionId: string; title: string; projectId: string | null; projectName: string; direction: "out" | "in" };
}

// --- canvas notes + agent secrets (runtime/src/notes.ts, secrets.ts) ---
export type NoteColor = "yellow" | "blue" | "green" | "pink" | "purple" | "gray";
/** note: wired agents only. memory: project memory every agent of the project reads and edits. system: project rules every agent follows; only the user can edit them. */
export type NoteKind = "note" | "memory" | "system";
export interface CanvasNote {
  id: string;
  projectId: string | null;
  text: string;
  color: NoteColor;
  /** Defaults to "note" for older runtimes. */
  kind?: NoteKind;
  /** Name of the agent that created the note; null/absent when the user did. */
  author?: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Agents wired to the note; they can read and edit it and create notes with `floq sticky`. */
  linkedSessionIds: string[];
  /** Header title: the `floq note` name for a mirrored card, else what the user typed; null when none. */
  title?: string | null;
  /** Name of the `floq note` this card mirrors; null for plain canvas notes. */
  agentNoteName?: string | null;
  /** False until the canvas has picked and saved a spot for a note an agent created. */
  placed?: boolean;
  createdAt: string;
  updatedAt: string;
  memoryId?: string | null;
  memoryType?: MemoryType | null;
  memoryPinned?: boolean;
  memoryAuthor?: string | null;
  memoryUpdatedAt?: string | null;
}
export interface CanvasNoteInput { text?: string; color?: NoteColor; kind?: NoteKind; x?: number; y?: number; w?: number; h?: number; agentNoteName?: string; title?: string | null; type?: MemoryType; pinned?: boolean; memoryId?: string }
/** Live frame on the `/v1/events` socket and items of GET /v1/projects/:id/events. */
export interface AgentMessageEvent {
  type: "agent-message";
  linkId: string;
  fromSessionId: string;
  toSessionId: string;
  projectId: string | null;
  kind: "ask" | "reply" | "recruit";
  preview: string;
  at: string;
  /** Set when the message crossed projects. */
  cross?: { fromTitle: string; toTitle: string; fromProject: string; toProject: string };
}

/** An agent's request (`floq port open`) to forward a port; the runtime waits for the user's answer for timeoutMs. */
export interface PortRequest {
  id: string;
  sessionId: string;
  agentName: string;
  port: number;
  protocol: "http" | "https" | "tcp";
  purpose: string;
  privileged: boolean;
  /** Time left on the runtime's own clock when this snapshot was taken. */
  remainingMs: number;
  timeoutMs: number;
}

/** Live frames for port requests on the `/v1/events` socket. */
export type PortRequestFrame =
  | { type: "port-request"; request: PortRequest }
  | { type: "port-request-resolved"; id: string; sessionId: string; status: "accepted" | "denied" | "timeout" | "cancelled" | "failed" };

export interface DeviceFlow {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePoll =
  | { status: "pending"; interval: number }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "connected"; login: string };

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export type ServerFrame =
  | { type: "hello"; server: ServerInfo; session: SessionSummary; truncated: number }
  | { type: "output"; seq: number; data: string; ts: number }
  | { type: "state"; session: SessionSummary }
  | { type: "exit"; session: SessionSummary }
  | { type: "error"; code: string; message: string }
  | { type: "pong"; ts: number };

export type ClientFrame =
  | { type: "input"; data: string }
  | { type: "prompt"; text: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "interrupt" }
  | { type: "ping" };

/** Providers with a subscription / account login. Antigravity signs in with a Google account (agy keeps the token itself). */
export type LoginProviderId = "claude" | "codex" | "antigravity";
/** Providers with per-account usage meters (including Antigravity). */
export type UsageProviderId = "claude" | "codex" | "antigravity";

export interface ProviderLoginStatus {
  connected: boolean;
  detail?: string | null;
  expiresAt?: string | null;
  plan?: string | null;
}

export type ProvidersStatus = Record<"claude" | "codex", ProviderLoginStatus> & { antigravity?: ProviderLoginStatus };

export interface GithubRepo {
  fullName: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  cloneUrl: string;
  updatedAt: string;
}

export interface GithubRepoPage {
  repos: GithubRepo[];
  nextPage: number | null;
}

export interface ClaudeOAuthStart {
  flowId: string;
  authorizeUrl: string;
}

/** One connected Claude login (the fallback's "another account" step). */
export interface ClaudeAccount {
  slot: string;
  label: string;
  plan: string | null;
  active: boolean;
  status: "connected" | "disconnected";
}

export interface CodexAccount {
  id: string;
  label: string;
  state: "connected" | "disconnected";
  plan: string | null;
  expiresAt: string | null;
  detail: string | null;
}

export type CodexLoginAttempt =
  | { state: "pending" }
  | { state: "failed"; reason?: string }
  /** `renewed`: the login belongs to an account that was already linked (`label`). */
  | { state: "connected"; accountId: string; renewed?: boolean; label?: string };

/** A Google account of Antigravity. New and restarted agents use the active one. */
export interface AntigravityAccount { id: string; label: string; active: boolean; state: "connected" | "disconnected" }

export interface ClaudeOAuthResult {
  active?: boolean;
  connected: boolean;
  plan?: string | null;
  slot?: string;
  label?: string;
  /** The login belongs to an account that was already linked. */
  renewed?: boolean;
}

export interface UsageWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  detail?: string;
}

export interface ProviderUsage {
  connected: boolean;
  plan?: string | null;
  windows: UsageWindow[];
  fetchedAt?: string | null;
  error?: string | null;
  /** Active Claude account label when it is not the primary one. */
  accountLabel?: string;
}

export type ProvidersUsage = Record<"claude" | "codex", ProviderUsage | null> & { antigravity?: ProviderUsage | null };

/** Stable GET /v1/providers/usage/accounts row: one login per provider, with its own windows, fetchedAt, and optional row error. */
export interface ProviderUsageAccount {
  provider: UsageProviderId;
  id: string;
  label: string;
  plan: string | null;
  active: boolean;
  state: "connected" | "disconnected";
  windows: UsageWindow[];
  fetchedAt: string | null;
  error?: string | null;
}

export interface ProvidersUsageAccounts {
  accounts: ProviderUsageAccount[];
}

/** A TCP port a session's processes are listening on (runtime host side). */
export interface SessionPort {
  port: number;
  address: string;
}

/** Mirrors runtime/src/debugLinks.ts DebugLink: an app URL seen in the session's output whose port(s) it listens on. */
export interface SessionDebugLink {
  kind: "preview" | "devtools" | "vm-service";
  url: string;
  /** Local port == remote port once forwarded. */
  port: number;
  /** Also needs these forwarded (DevTools -> VM service). */
  extraPorts?: number[];
  label: string;
  detectedAt: number;
}

/** An agent asking the USER to approve an irreversible or outward-facing action (`floq approval request`). */
export interface ApprovalAgentRef { id: string; name: string; provider: "claude" | "codex"; projectId: string | null; projectName: string | null; /** "plugin" when a Floq plugin (not an agent session) is asking. */ kind?: "agent" | "plugin" }
export interface ApprovalRequest {
  id: string;
  requester: ApprovalAgentRef;
  target: ApprovalAgentRef;
  action: string;
  detail: string;
  irreversible: boolean;
  /** A command that Floq runs as administrator once it is allowed (`floq elevate`). Never answered by a permission mode. */
  admin?: boolean;
  createdAt: string;
  expiresAt: string;
  /** Time left on the runtime's own clock when this snapshot was taken. */
  remainingMs: number;
  timeoutMs: number;
}
export type ApprovalFrame =
  | { type: "approval-request"; approval: ApprovalRequest }
  | { type: "approval-resolved"; id: string; status: "granted" | "denied" | "expired" | "cancelled" | "consumed"; requesterSessionId: string; targetSessionId: string };

export type StandingApprovalStatus = "active" | "expired" | "revoked" | "used_up";

/** Durable, time-limited pre-approval for specific action patterns on an agent (and optionally its subagents). */
export interface StandingApprovalView {
  id: string;
  session: {
    id: string;
    name: string;
    projectId: string | null;
    projectName: string | null;
  };
  includeSubagents: boolean;
  patterns: string[];
  dangerousPatterns: string[];
  note: string;
  maxUses: number | null;
  uses: number;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  status: StandingApprovalStatus;
  lastUsedAt: string | null;
}

export interface CreateStandingApprovalInput {
  sessionId: string;
  includeSubagents?: boolean;
  patterns: string[];
  expiresAt: string;
  maxUses?: number | null;
  note?: string;
}

export interface StandingApprovalUse {
  approvalId: string;
  sessionId: string;
  sessionName: string;
  action: string;
  pattern: string;
  at: string;
}

export type StandingApprovalFrame =
  | { type: "standing-approval-changed"; standingApproval: StandingApprovalView }
  | { type: "standing-approval-used"; standingId: string; approvalId: string; sessionId: string; sessionName: string; action: string };

/** GET /v1/sessions/:id/display: the session's Xpra display (runtime display.ts). token only while running. */
export interface SessionDisplay {
  running: boolean;
  port: number | null;
  token: string | null;
}

export interface DecisionQuestion { id: string; question: string; header?: string; options: { id: string; label: string; description?: string }[]; multiSelect: boolean; allowText: boolean }
export interface DecisionAnswer { questionId: string; optionIds: string[]; text: string }
export interface DecisionView { id: string; source: 'cli' | 'native'; sessionId: string; projectId: string; sessionName: string; provider: 'claude' | 'codex' | null; questions: DecisionQuestion[]; status: 'pending' | 'answered' | 'cancelled' | 'expired'; createdAt: string; expiresAt: string; answerMode: 'direction' | 'hook' | 'keys' | 'terminal'; response?: { answers: DecisionAnswer[] }; deliveryStatus?: 'pending' | 'delivered' | 'failed' }
export type DecisionFrame = { type: 'decision-request' | 'decision-updated'; decision: DecisionView } | { type: 'decision-resolved'; id: string; sessionId: string; status: 'answered' | 'cancelled' | 'expired'; response?: { answers: DecisionAnswer[] }; deliveryStatus?: 'pending' | 'delivered' | 'failed' };

export interface InboxItem {
  id: string; kind: 'agent-message' | 'decision' | 'approval' | 'notification'; title: string; body: string | null;
  createdAt: string; read: boolean; pending: boolean; sessionId: string | null; sessionTitle: string | null;
  /** Agent provider, also for agents no longer on the canvas (older runtimes omit it). */ provider?: ProviderId | null;
  projectId: string | null; level: 'info' | 'success' | 'warning' | 'error' | null; category: string | null; refId: string;
  /** How a decision or approval ended, or "pending" (older runtimes omit it). */ status?: string;
}

// ---- Plugins (hand-mirrored from runtime/src/plugins/sdk.ts and host.ts; keep key lists identical) ----

export type PluginScope = "user" | "install";
export type PluginStatus = "available" | "enabled" | "disabled" | "failed" | "invalid";
export type PluginSettingType = "text" | "url" | "number" | "boolean" | "select" | "secretRef";

export interface PluginSettingDecl {
  key: string;
  type: PluginSettingType;
  label: string;
  description?: string;
  required?: boolean;
  default?: string | number | boolean;
  options?: { value: string; label: string }[];
}
export interface PluginViewDecl { id: string; label: string; icon?: string }
export interface PluginTaskSourceDecl { id: string; label: string; view: "generic" | "custom" }
export interface PluginRightSidebarTabDecl { id: string; label: string; icon?: string }

export interface PluginContributes {
  views: PluginViewDecl[];
  taskSources: PluginTaskSourceDecl[];
  rightSidebarTabs: PluginRightSidebarTabDecl[];
  settingsPanel: boolean;
}

/** `GET /v1/plugins` row: the public manifest subset plus install, user and status state. Secret values are never included. */
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  icon?: string;
  scope: PluginScope;
  status: PluginStatus;
  /** Install-wide switch. */
  enabled: boolean;
  /** This user's switch (always true for install scope when enabled). */
  userEnabled: boolean;
  error?: string;
  /** "installed" plugins come from a package and can be updated or uninstalled by an admin. */
  source: "builtin" | "installed";
  /** Present when the plugin ships a UI bundle: the sha256 the app checks before loading it. */
  ui: { sha256: string } | null;
  secrets: { name: string; description?: string; required: boolean; present: boolean }[];
  settings: PluginSettingDecl[];
  contributes: PluginContributes;
}
export type PluginSettingValues = Record<string, string | number | boolean>;

/** `GET /v1/plugins/:id/secrets` row. Values are write-only: the runtime never returns one. */
export interface PluginSecretStatus {
  name: string;
  description: string;
  required: boolean;
  present: boolean;
  updatedAt: string | null;
  scope: "user" | "install";
  /** Install scope: true only for an administrator. */
  editable: boolean;
}
/** `GET /v1/plugins/secret-migrations` item: names only. */
export interface PluginSecretMigration {
  pluginId: string;
  pluginName: string;
  name: string;
  movedAt: string;
  /** The vault copy was kept because another tool still references it. */
  keptInVault: boolean;
}

// ---- Task sources (mirrors runtime/src/plugins/taskSources.ts) ----

export type TaskStatusCategory = "todo" | "doing" | "done";
export interface ExternalTask {
  sourceId: string;
  externalId: string;
  title: string;
  status: string;
  statusCategory: TaskStatusCategory;
  assignee?: string;
  priority?: string;
  url: string;
  updatedAt: string;
  fields: { label: string; value: string }[];
}
export interface TaskSourceInfo { pluginId: string; sourceId: string; label: string; view: "generic" | "custom"; icon?: string; missingSecrets: string[] }
export interface ExternalTaskPage { items: ExternalTask[]; nextCursor?: string }

// ---- Plugin catalog (installable plugins) ----

/** What the runtime found in a GitHub repository's newest release: shown before an install or update, never stored by the preview. */
export interface PluginRepoPreview {
  repo: string; tag: string; id: string; name: string; version: string; description: string; scope: PluginScope;
  secrets: string[]; network: string[]; contributes: string[]; sha256: string; size: number; installedVersion: string | null; builtin: boolean;
}
export interface PluginUpdateNotice { id: string; name: string; installedVersion: string; availableVersion: string; repo: string | null }
/** An installed catalog plugin its catalog marks as deprecated; `message` says what replaces it. */
export interface PluginDeprecation { id: string; message: string }

export interface PluginCatalogItem {
  id: string; name: string; version: string; apiVersion: number; description: string; icon?: string; scope: PluginScope;
  secrets: string[]; network: string[]; contributes: string[]; minFloq?: string;
  /** Optional grouping label from the catalog, and the `owner/repo` the package is released from (for the avatar). */
  category?: string; repo?: string;
  /** The plugin is no longer developed (the text says what replaces it): not offered for new installs, badged where it is installed. */
  deprecated?: string;
  /** Built into this runtime: listed, but cannot be installed or removed. */
  builtin: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
}

// --- agent memory (runtime/src/memories.ts) ---
export type MemoryType = "fact" | "decision" | "procedure" | "episode" | "reference";
export type MemoryScope = "project" | "user";
export interface Memory {
  id: string;
  projectId: string | null;
  scope: MemoryScope;
  type: MemoryType;
  title: string;
  text: string;
  pinned: boolean;
  author: string | null;
  authorSession: string | null;
  createdAt: string;
  updatedAt: string;
  invalidatedAt: string | null;
  supersededBy: string | null;
  invalidReason: string | null;
  /** Only on search results. */
  score?: number;
}
export type MemorySearchMode = "hybrid" | "fulltext";
export interface MemoryInput { text?: string; title?: string; type?: MemoryType; pinned?: boolean; scope?: MemoryScope }
export interface MemoryPatch { text?: string; title?: string; type?: MemoryType; pinned?: boolean; invalidated?: boolean; /** with invalidated: true */ reason?: string }
export interface MemoryGraphEdge { source: string; target: string; weight: number; kind: "semantic" | "keyword" | "supersedes" }
export interface MemoryGraph { nodes: Array<{ id: string }>; edges: MemoryGraphEdge[]; mode: "semantic" | "keyword" }
export interface MemoryEvent {
  id: number | string;
  memoryId: string;
  sessionId: string | null;
  actor: "agent" | "user" | "system";
  action: "add" | "update" | "invalidate" | "pin" | "unpin" | "delete";
  before: Partial<Memory> | null;
  after: Partial<Memory> | null;
  createdAt: string;
}
export interface MemoryStatus { /** FLOQ_REDIS_URL is set (stable); redis = reachable now */ enabled?: boolean; redis: boolean; backend?: "redis" | "dragonfly" | null; embeddings: "local" | "openai" | "off"; model: string; ready: boolean; migration?: { done: boolean; notes: number; added: number; pinned: number; at: string | null } | null; vectors?: boolean }

// --- agy swarm mirror ("virtual agents"): workers/subagents that live inside an Antigravity session, see the runtime contract ---
export type VirtualAgentStatus = "working" | "waiting" | "done" | "killed" | "error" | "stopped";
export interface VirtualAgent {
  id: string;              // "agy:" + conversation_id
  hostSessionId: string;   // Floq session id of the agy PTY session that owns it
  projectId: string;
  parentId: string;        // hostSessionId for direct children of the root conversation, else "agy:" + parentConv
  name: string;
  role: string;            // worker|coordinator|narrator|monitor|subagent
  kind: "swarm" | "subagent";
  model: string | null;
  status: VirtualAgentStatus;
  activity: string | null;
  steps: number;
  lastAt: string | null;
  swarmTitle: string | null;
  unread: number;
}
export interface VirtualAgentStep { index: number; type: string; status: string | null; createdAt: string | null; text: string | null; tools: { name: string; summary: string | null }[]; error: string | null }
export interface VirtualAgentsFrame { type: "virtual-agents"; projectId: string; hostSessionId: string; agents: VirtualAgent[] }

// --- AG-UI access tokens ---

export interface AgUiToken {
  id: string;
  name: string;
  /** null means all of the user's agents; otherwise the allowed agent session UUIDs. */
  agentIds: string[] | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreateAgUiTokenInput {
  name: string;
  agentIds: string[] | null;
}

export interface CreateAgUiTokenResult {
  token: AgUiToken;
  secret: string;
}

// --- Floq Channels ---

export type ChannelAuthorKind = "user" | "agent" | "system";

export interface Channel {
  id: string;
  name: string;
  projectId: string | null;
  /** Null for a channel without an owner: messages without an @mention get a system hint instead of a delivery. */
  ownerId: string | null;
  memberIds: string[];
  archived: boolean;
  /** Paused channels store messages but deliver nothing until resumed. */
  paused?: boolean;
  /** The one default channel per project ("floq task" and quick add land here). */
  isDefault?: boolean;
  lastMessageAt: string | null;
  unread: number;
}

/** Someone in the group chat of a project. A bot that has not spoken there yet has no session; it starts when it is named. */
export interface GroupMember { id: string; name: string; botId: string | null; sessionId: string | null; provider: ProviderId }
export interface ProjectGroup { id: string; name: string; projectId: string; members: GroupMember[] }

export interface CreateChannelInput {
  name: string;
  projectId?: string | null;
  memberIds: string[];
  ownerId: string;
}

export interface UpdateChannelInput {
  name?: string;
  ownerId?: string | null;
  memberIds?: string[];
  archived?: boolean;
  paused?: boolean;
  isDefault?: boolean;
}

export interface ChannelMessage {
  id: string;
  seq: number;
  authorKind: ChannelAuthorKind;
  authorId: string | null;
  /** The agent that said it, also when it is gone since. */
  authorName?: string;
  authorBotId?: string | null;
  body: string;
  mentions: string[];
  createdAt: string;
  /** Null or absent = the main timeline. */
  threadId?: string | null;
  /** emoji -> authors ("user" or a session id). */
  reactions?: Record<string, string[]>;
}

export interface ChannelMessagesResult {
  messages: ChannelMessage[];
  working: string[];
}

export type ThreadStatus = "open" | "in_progress" | "blocked" | "done" | "cancelled";
export type ThreadPriority = "low" | "normal" | "high" | "urgent";

/** A task in a channel. Mirrors GET /v1/channels/:id/threads. */
export interface ChannelThreadInfo {
  id: string;
  channelId: string;
  title: string;
  status: ThreadStatus;
  priority: ThreadPriority;
  assigneeId: string | null;
  dueAt: string | null;
  runAt: string | null;
  routineId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  /** Board order inside a status column (float midpoint). Absent on runtimes that do not send it. */
  position?: number;
}

export interface CreateThreadInput {
  title: string;
  body?: string;
  priority?: ThreadPriority;
  assigneeId?: string | null;
  dueAt?: string | null;
  runAt?: string | null;
}

export interface UpdateThreadInput {
  title?: string;
  status?: ThreadStatus;
  priority?: ThreadPriority;
  assigneeId?: string | null;
  dueAt?: string | null;
  runAt?: string | null;
  position?: number;
}

export interface ChannelRoutine {
  id: string;
  channelId: string;
  title: string;
  instructions: string;
  enabled: boolean;
  schedule: import("@/lib/project-tasks").Schedule;
  catchUp: import("@/lib/project-tasks").CatchUp;
  /** Null = the channel owner. */
  targetId: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
  upcoming: string[];
}

export interface RoutineInput {
  title: string;
  instructions: string;
  enabled: boolean;
  schedule: import("@/lib/project-tasks").Schedule;
  catchUp: import("@/lib/project-tasks").CatchUp;
  targetId: string | null;
}

/** GET /v1/compaction: the Claude Code plugin fast-jev-compaction. The key is never sent back. */
export interface CompactionSettings { installed: boolean; enabled: boolean; hasKey: boolean; compactAtPercent: number; keepThreshold: number; preserveRecentMessages: number; minReductionRatio: number }
export type CompactionUpdate = Partial<Omit<CompactionSettings, "installed" | "hasKey">> & { key?: string | null };

export type ModelRoutingKey = "JEV_API_KEY" | "OPENROUTER_API_KEY";
/** GET /v1/model-routing: Jev model routing of the signed-in user. `keys` says whether each key is set, never its value. */
export interface ModelRoutingSettings {
  enabled: boolean;
  /** Null: TypeSafe when its key is set, else OpenRouter. */
  provider: "typesafe" | "openrouter" | null;
  model: string;
  /** 0.5 to 0.9 */
  confidenceFloor: number;
  /** 200 to 2000 */
  timeoutMs: number;
  applyEffort: boolean;
  sendRole: boolean;
  keys: Record<ModelRoutingKey, boolean>;
}
/** PUT /v1/model-routing: only what changes. For a key, a string sets it and null removes it. */
export type ModelRoutingUpdate = Partial<Omit<ModelRoutingSettings, "keys">> & { keys?: Partial<Record<ModelRoutingKey, string | null>> };
