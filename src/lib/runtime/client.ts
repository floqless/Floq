import type { BrowserData, BrowserEgress, BrowserImportPreview, BrowserImportResult, BrowserStatus } from "./browser-types";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { collectBrowserEnv } from "./browser-env.ts"; // explicit extension: client.ts is also loaded by node --test unit tests
import { agUiAgentEndpointUrl } from "../ag-ui.ts";
import { createRouteWriter } from "../egress-write.ts";
import { createSettingsGate } from "../settings-save.ts";
import type {
  AcpAgentInfo,
  AgUiToken,
  CreateAgUiTokenInput,
  CreateAgUiTokenResult,
  PluginRepoPreview,
  PluginUpdateNotice,
  PluginDeprecation,
  AgentLink,
  BrowserLink,
  CanvasNote,
  Memory,
  MemoryEvent,
  MemoryGraph,
  MemoryInput,
  MemoryPatch,
  MemoryStatus,
  MemoryType,
  CanvasNoteInput,
  AgentMessageEvent,
  AgentRole,
  Bot,
  BotInput,
  BotTemplate,
  AuthUser,
  CreateSessionInput,
  DeviceFlow,
  ClaudeOAuthResult,
  ClaudeConnectors,
  ClaudeOAuthStart,
  ProvidersUsageAccounts,
  DevicePoll,
  PortRequest,
  ApprovalRequest,
  StandingApprovalView,
  CreateStandingApprovalInput,
  StandingApprovalUse,
  DecisionView,
  DecisionAnswer,
  GithubRepoPage,
  Exposure,
  RuntimeInfo,
  RuntimeProject,
  WorktreeDeleteResult,
  WorktreeDeleteStatus,
  ProjectDeleteResult,
  ProjectDeleteStatus,
  ProjectFoldersDoc,
  ProjectFoldersState,
  RuntimeSkill,
  McpProviderChoice,
  McpNewSecret,
  McpServerDraft,
  RuntimeMcpServer,
  RuntimeSkillCatalogItem,
  RuntimeSkillFile,
  RuntimeSkillCatalogPreview,
  SecretInfo,
  LoginProviderId,
  ProvidersStatus,
  ProvidersUsage,
  SessionPort,
  SessionDisplay,
  SessionDebugLink,
  SessionSummary,
  PermissionModeId,
  SwitchAgentProviderInput,
  SettingsPatch,
  ClaudeAccount,
  AntigravityAccount,
  CodexAccount,
  CodexLoginAttempt,
  FallbackActionResult,
  SubagentPolicy,
  UserSettings,
  Organization,
  SlugAvailability,
  OrganizationInvitation,
  IssuedOrganizationInvitation,
  IncomingOrganizationInvitation,
  TaskBoard,
  CompactionSettings, CompactionUpdate, ModelRoutingSettings, ModelRoutingUpdate, PluginInfo,
  PluginSecretMigration,
  PluginSecretStatus,
  PluginSettingValues,
  TaskSourceInfo,
  ExternalTask,
  ExternalTaskPage,
  PluginCatalogItem,
  AgentConversation,
  ConversationTransferPreviewInput,
  ConversationTransferPreview,
  ConversationTransferResult,
  Channel,
  ChannelMessage,
  ChannelMessagesResult,
  CreateChannelInput,
  ProjectGroup,
  UpdateChannelInput,
  ChannelThreadInfo,
  CreateThreadInput,
  UpdateThreadInput,
  ThreadStatus,
  ChannelRoutine,
  RoutineInput,
  OpsStats,
} from "./types";
import type { GitChanges, GitFileDiff } from "./git-review";
import type { ArtifactListing, FileContent, FileListing } from "./workspace-files";
import type { AdminUser, UpdateResult, UpdatesStatus, UpdateTarget, UserRole } from "./admin-types";

function skillFileParams(skill: { scope: string; projectId?: string | null; provider: string; source: string; location: string }, path?: string): URLSearchParams {
  const params = new URLSearchParams({ scope: skill.scope, provider: skill.provider, source: skill.source, location: skill.location });
  if (skill.projectId) params.set("projectId", skill.projectId);
  if (path !== undefined) params.set("path", path);
  return params;
}

import type { CatchUp, Schedule } from "@/lib/project-tasks";

export interface PluginUploadResult { uploadId: string; size: number; filename: string; mime: string; expiresAt?: number | string }

export class RuntimeError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields the runtime sent with the error (e.g. project_in_other_org carries the existing project's org). */
  readonly details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeBaseUrl(raw: string): string {
  let value = raw.trim().replace(/\/+$/, "");
  if (value && !/^https?:\/\//i.test(value)) value = "https://" + value;
  return value;
}

/** Thin REST client for floq-runtime. Auth is a better-auth bearer token. */
/** Tell the desktop shell which runtime the signed-in user talks to; Rust checks download, upload and share URLs against it, not against the request. */
function registerRuntimeOrigin(baseUrl: string): void {
  if (!isTauri()) return;
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return;
  }
  void invoke("set_runtime_origin", { origin }).catch(() => undefined);
}

/** A project folder can be browsed directly when it has no session to act as its representative. */
export type RuntimeDataTarget = string | { projectId: string; workspaceId?: string };

function dataRoute(target: RuntimeDataTarget, kind: "files" | "artifacts" | "changes" | "diff"): string {
  if (typeof target === "string") {
    const suffix = kind === "diff" ? "diff" : kind;
    return `/v1/sessions/${encodeURIComponent(target)}/${suffix}`;
  }
  const route = kind === "diff" ? "changes" : kind;
  return `/v1/projects/${encodeURIComponent(target.projectId)}/${route}`;
}

function workspaceQuery(target: RuntimeDataTarget): string {
  return typeof target === "string" || !target.workspaceId ? "" : `workspace=${encodeURIComponent(target.workspaceId)}`;
}

function dataQuery(target: RuntimeDataTarget, path: string): string {
  const params = new URLSearchParams();
  params.set("path", path);
  if (typeof target !== "string" && target.workspaceId) params.set("workspace", target.workspaceId);
  return `${dataRoute(target, "files")}?${params.toString()}`;
}

/** What waits for the user is asked for one request at a time: one that hangs may not hold back the next for long. */
const LIST_TIMEOUT_MS = 20_000;

export class RuntimeClient {
  private readonly createSessionKeys = new Map<string, string>();
  private readonly settingsGate = createSettingsGate<UserSettings>();
  private readonly patchSettings = async (patch: SettingsPatch) => (await this.call<{ settings: UserSettings }>("PATCH", "/v1/settings", patch)).settings;
  private readonly route = createRouteWriter<UserSettings, SettingsPatch>(this.patchSettings,
    async () => (await this.call<{ settings: UserSettings }>("GET", "/v1/settings", undefined, { timeoutMs: 10_000 })).settings);

  readonly baseUrl: string;
  readonly token: string | null;
  /** Called when an authenticated request comes back 401 (token expired/revoked). */
  readonly onUnauthorized?: () => void;

  constructor(baseUrl: string, token: string | null = null, onUnauthorized?: () => void) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.onUnauthorized = onUnauthorized;
    // Only an authenticated client (after sign-in or a restored session) becomes the runtime the shell trusts.
    if (token) registerRuntimeOrigin(baseUrl);
  }

  withToken(token: string | null): RuntimeClient {
    const next = new RuntimeClient(this.baseUrl, token, this.onUnauthorized);
    next.organizationId = this.organizationId;
    return next;
  }

  /** Active organization: sent as X-Floq-Organization on every request so project-scoped lists follow the switcher. */
  private organizationId: string | null = null;
  setOrganization(id: string | null): void { this.organizationId = id; }
  /** The organization requests are scoped to (for keying the on-device startup cache). */
  get currentOrganizationId(): string | null { return this.organizationId; }
  /** Set by the runtime store: who this client acts for, so cached canvas data is kept per user. */
  startupUserId: string | null = null;
  get startupScope(): { baseUrl: string; userId: string } | null { return this.startupUserId ? { baseUrl: this.baseUrl, userId: this.startupUserId } : null; }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { timeoutMs?: number; headers?: Record<string, string>; keepalive?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ data: T; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = "Bearer " + this.token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.organizationId) headers["X-Floq-Organization"] = this.organizationId;
    Object.assign(headers, options.headers);
    let response: Response;
    let text: string;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
    const cancel = () => controller.abort();
    if (options.signal?.aborted) cancel(); else options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        ...(options.keepalive ? { keepalive: true } : {}),
      });
      text = await response.text();
    } catch {
      if (options.signal?.aborted) throw new RuntimeError(0, "aborted", "Cancelled");
      if (controller.signal.aborted) {
        throw new RuntimeError(408, "timeout", "The runtime took too long to respond. Retry the same action to check whether it completed.");
      }
      throw new RuntimeError(0, "network", "Runtime unreachable");
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", cancel);
    }
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      if (response.status === 401 && this.token) this.onUnauthorized?.();
      const payload = data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } | string; message?: string; code?: string } | null;
      const error = typeof payload?.error === "object" ? payload.error : null;
      throw new RuntimeError(
        response.status,
        error?.code ?? payload?.code ?? "http_" + response.status,
        error?.message ?? payload?.message ?? (typeof payload?.error === "string" ? payload.error : response.statusText || "Request failed"),
        // Both shapes: top-level fields, or {error:{code,message,details:{...}}} as the runtime sends.
        { ...(data && typeof data === "object" ? data : {}), ...(error ?? {}), ...(error && typeof error.details === "object" && error.details ? error.details : {}) } as Record<string, unknown>,
      );
    }
    return { data: data as T, headers: response.headers };
  }

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: { timeoutMs?: number; headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<T> {
    return (await this.request<T>(method, path, body, options)).data;
  }

  // --- auth (better-auth) ---

  async signIn(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const { data, headers } = await this.request<{ token?: string; user: AuthUser }>("POST", "/api/auth/sign-in/email", {
      email,
      password,
    });
    const token = headers.get("set-auth-token") ?? data.token;
    if (!token) throw new RuntimeError(500, "no_token", "The runtime did not return a session token");
    return { token, user: data.user };
  }

  /** Unauthenticated: tells the login flow whether the account needs first-run setup. Older runtimes do not send `needsSetup`. */
  async setupLookup(email: string, setupToken?: string): Promise<{ step: "setup" | "password"; needsSetup?: boolean }> {
    return (await this.request<{ step: "setup" | "password"; needsSetup?: boolean }>("POST", "/v1/setup/lookup", { email, ...(setupToken ? { setupToken } : {}) })).data;
  }

  /** Unauthenticated: creates the first administrator; needs the one-time setup token from the runtime logs. 403 setup_unavailable if unavailable or the token is wrong/used. */
  async setupAdmin(email: string, password: string, setupToken: string, name?: string, companyName?: string): Promise<void> {
    await this.request("POST", "/v1/setup/admin", { email, password, setupToken, ...(name ? { name } : {}), ...(companyName ? { companyName } : {}) });
  }

  async signUp(name: string, email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const { data, headers } = await this.request<{ token?: string; user: AuthUser }>("POST", "/api/auth/sign-up/email", {
      name,
      email,
      password,
    });
    const token = headers.get("set-auth-token") ?? data.token;
    if (!token) throw new RuntimeError(500, "no_token", "The runtime did not return a session token");
    return { token, user: data.user };
  }

  async currentUser(): Promise<AuthUser | null> {
    const data = await this.call<{ user: AuthUser } | null>("GET", "/api/auth/get-session");
    return data?.user ?? null;
  }

  async updateName(name: string): Promise<void> {
    await this.call("POST", "/api/auth/update-user", { name });
  }

  async organizations(): Promise<Organization[]> {
    return (await this.call<{ organizations: Organization[] }>("GET", "/v1/organizations")).organizations;
  }

  async createOrganization(name: string, slug?: string): Promise<Organization> {
    return (await this.call<{ organization: Organization }>("POST", "/v1/organizations", { name, ...(slug ? { slug } : {}) })).organization;
  }

  /** Live URL-name check. `excludeId` is the organization being edited so its own slug reads as available. */
  async organizationSlugAvailable(slug: string, excludeId?: string): Promise<SlugAvailability> {
    const query = new URLSearchParams({ slug });
    if (excludeId) query.set("excludeId", excludeId);
    return this.call("GET", `/v1/organizations/slug-available?${query}`);
  }

  async deleteOrganization(organizationId: string, confirm: string): Promise<void> {
    await this.call("DELETE", `/v1/organizations/${encodeURIComponent(organizationId)}`, { confirm });
  }

  async leaveOrganization(organizationId: string): Promise<void> {
    await this.call("POST", `/v1/organizations/${encodeURIComponent(organizationId)}/leave`, {});
  }

  async transferOrganization(organizationId: string, userId: string): Promise<void> {
    await this.call("POST", `/v1/organizations/${encodeURIComponent(organizationId)}/transfer`, { userId });
  }

  async setOrganizationMemberRole(organizationId: string, userId: string, role: "admin" | "member"): Promise<void> {
    await this.call("PATCH", `/v1/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(userId)}`, { role });
  }

  async removeOrganizationMember(organizationId: string, userId: string): Promise<void> {
    await this.call("DELETE", `/v1/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(userId)}`);
  }

  async organizationInvitations(organizationId: string): Promise<OrganizationInvitation[]> {
    return (await this.call<{ invitations: OrganizationInvitation[] }>("GET", `/v1/organizations/${encodeURIComponent(organizationId)}/invitations`)).invitations;
  }

  async resendOrganizationInvitation(organizationId: string, invitationId: string): Promise<IssuedOrganizationInvitation> {
    return (await this.call<{ invitation: IssuedOrganizationInvitation }>("POST", `/v1/organizations/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}/resend`, {})).invitation;
  }

  async cancelOrganizationInvitation(organizationId: string, invitationId: string): Promise<void> {
    await this.call("DELETE", `/v1/organizations/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}`);
  }

  async incomingOrganizationInvitations(): Promise<IncomingOrganizationInvitation[]> {
    return (await this.call<{ invitations: IncomingOrganizationInvitation[] }>("GET", "/v1/me/organization-invitations")).invitations;
  }

  async acceptIncomingOrganizationInvitation(invitationId: string): Promise<{ organizationId: string }> {
    return this.call("POST", `/v1/organization-invitations/${encodeURIComponent(invitationId)}/accept`, {});
  }

  async declineIncomingOrganizationInvitation(invitationId: string): Promise<void> {
    await this.call("POST", `/v1/organization-invitations/${encodeURIComponent(invitationId)}/decline`, {});
  }

  async updateOrganization(organizationId: string, patch: { name?: string; slug?: string }): Promise<void> {
    await this.call("PATCH", `/v1/organizations/${encodeURIComponent(organizationId)}`, patch);
  }

  /** Uploads the (already cropped and resized) image as the raw request body. */
  async setOrganizationImage(organizationId: string, image: Blob): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": image.type };
    if (this.token) headers.Authorization = "Bearer " + this.token;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/organizations/${encodeURIComponent(organizationId)}/image`, { method: "PUT", headers, body: image });
    } catch {
      throw new RuntimeError(0, "network", "Runtime unreachable");
    }
    if (response.ok) return;
    if (response.status === 401 && this.token) this.onUnauthorized?.();
    let message = response.statusText || "Upload failed";
    let code = "http_" + response.status;
    try { const payload = await response.json() as { error?: { code?: string; message?: string } }; message = payload.error?.message ?? message; code = payload.error?.code ?? code; } catch { /* keep defaults */ }
    throw new RuntimeError(response.status, code, message);
  }

  async removeOrganizationImage(organizationId: string): Promise<void> {
    await this.call("DELETE", `/v1/organizations/${encodeURIComponent(organizationId)}/image`);
  }

  /** The image endpoint needs the bearer token, which an <img src> cannot send: fetch it as a Blob. `imageUrl` comes from the organization. */
  async organizationImage(imageUrl: string): Promise<Blob> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = "Bearer " + this.token;
    const response = await fetch(this.baseUrl + imageUrl, { headers });
    if (!response.ok) throw new RuntimeError(response.status, "http_" + response.status, "Could not load the image");
    return response.blob();
  }

  async createOrganizationInvitation(organizationId: string, email: string, role: "admin" | "member" = "member"): Promise<IssuedOrganizationInvitation> {
    return (await this.call<{ invitation: IssuedOrganizationInvitation }>("POST", `/v1/organizations/${encodeURIComponent(organizationId)}/invitations`, { email, role })).invitation;
  }

  async acceptOrganizationInvitation(token: string): Promise<{ organizationId: string }> {
    return this.call("POST", "/v1/organization-invitations/accept", { token });
  }

  async registerWithOrganizationInvitation(input: { token: string; email: string; name: string; password: string }): Promise<{ organizationId: string }> {
    return this.call("POST", "/v1/organization-invitations/register", input);
  }

  async organizationBoards(organizationId: string): Promise<Omit<TaskBoard, "lists">[]> {
    return (await this.call<{ boards: Omit<TaskBoard, "lists">[] }>("GET", `/v1/organizations/${encodeURIComponent(organizationId)}/boards`)).boards;
  }

  async createTaskBoard(organizationId: string, title: string): Promise<TaskBoard> {
    return (await this.call<{ board: TaskBoard }>("POST", `/v1/organizations/${encodeURIComponent(organizationId)}/boards`, { title })).board;
  }

  async taskBoard(boardId: string): Promise<TaskBoard> {
    return (await this.call<{ board: TaskBoard }>("GET", `/v1/task-boards/${encodeURIComponent(boardId)}`)).board;
  }

  async saveTaskBoard(boardId: string, title: string): Promise<void> {
    await this.call("PATCH", `/v1/task-boards/${encodeURIComponent(boardId)}`, { title });
  }

  async deleteTaskBoard(boardId: string): Promise<void> {
    await this.call("DELETE", `/v1/task-boards/${encodeURIComponent(boardId)}`);
  }

  async createTaskList(boardId: string, title: string): Promise<void> {
    await this.call("POST", `/v1/task-boards/${encodeURIComponent(boardId)}/lists`, { title });
  }

  async saveTaskList(boardId: string, listId: string, input: { title: string; position: number }): Promise<void> {
    await this.call("PATCH", `/v1/task-boards/${encodeURIComponent(boardId)}/lists/${encodeURIComponent(listId)}`, input);
  }

  async deleteTaskList(boardId: string, listId: string): Promise<void> {
    await this.call("DELETE", `/v1/task-boards/${encodeURIComponent(boardId)}/lists/${encodeURIComponent(listId)}`);
  }

  async createTaskCard(boardId: string, input: { listId: string; title: string; description?: string; assigneeId?: string | null }): Promise<void> {
    await this.call("POST", `/v1/task-boards/${encodeURIComponent(boardId)}/cards`, input);
  }

  async saveTaskCard(boardId: string, cardId: string, input: { listId: string; title: string; description?: string; position: number; assigneeId?: string | null; dueAt?: string | null }): Promise<void> {
    await this.call("PATCH", `/v1/task-boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`, input);
  }

  async deleteTaskCard(boardId: string, cardId: string): Promise<void> {
    await this.call("DELETE", `/v1/task-boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`);
  }

  taskRealtimeUrl(boardId: string): string {
    if (!this.token) throw new RuntimeError(401, "unauthorized", "Sign in to join this board");
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/v1/tasks/realtime";
    url.search = new URLSearchParams({ boardId, token: this.token }).toString();
    return url.toString();
  }

  /** Agent browser live stream (WebSocket) for one Browser node (one page per node); same auth as the other sockets. */
  browserStreamUrl(nodeId: string): string {
    if (!this.token) throw new RuntimeError(401, "unauthorized", "Sign in to use the browser");
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/v1/browser/stream";
    const params = new URLSearchParams({ token: this.token, node: nodeId });
    const env = collectBrowserEnv();
    if (env) params.set("env", JSON.stringify(env));
    url.search = params.toString();
    return url.toString();
  }
  /** The desktop app's egress relay dials this. No credentials in the URL: Rust sends the token in an Authorization header. */
  browserEgressUrl(): string {
    const url = new URL(this.baseUrl);
    // The bearer token travels in a header of this socket: never over plain ws:// to another machine.
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new RuntimeError(400, "insecure_server", "Use a secure (https) address to route the browser through this computer");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/v1/browser/egress";
    url.search = "";
    return url.toString();
  }
  tinyDroidPoll = (sessionId: string, owner: string, reply?: { id: string; result: string } | { stop: true } | { manual: true }) =>
    this.call<{ request: { id: string; args: string[] } | null }>("POST", "/v1/tinydroid", { sessionId, owner, ...reply });
  chatBrowserPoll = (sessionId: string, owner: string, reply?: { id: string; result: string } | { stop: true } | { manual: true }) =>
    this.call<{ request: { id: string; args: string[] } | null }>("POST", "/v1/browser/chat", { sessionId, owner, ...reply });

  browserStatus = () => this.call<BrowserStatus>("GET", "/v1/browser");
  /** "Use the server connection this time": a transient runtime override, the saved egress mode is left alone. */
  browserEgressOverride = (server: boolean) => this.call<BrowserEgress>("POST", "/v1/browser/egress/override", { server });
  browserRestart = () => this.call<BrowserStatus>("POST", "/v1/browser/restart", {});
  browserImportPreview = (content: string) => this.call<BrowserImportPreview>("POST", "/v1/browser/import/preview", { content });
  browserImportCommit = (importId: string, domains: string[], bookmarks: boolean) => this.call<BrowserImportResult>("POST", "/v1/browser/import/commit", { importId, domains, bookmarks });
  browserData = () => this.call<BrowserData>("GET", "/v1/browser/data");
  browserRemoveDomain = (domain: string) => this.call<{ removed: number }>("POST", "/v1/browser/data/remove", { domain });
  browserClearData = () => this.call<BrowserStatus>("POST", "/v1/browser/clear-data", { confirm: "clear" });

  async changePassword(currentPassword: string, newPassword: string, revokeOtherSessions = false): Promise<void> {
    await this.call("POST", "/api/auth/change-password", { currentPassword, newPassword, revokeOtherSessions });
  }

  async signOut(): Promise<void> {
    await this.call("POST", "/api/auth/sign-out", {});
  }

  // --- runtime ---

  health = () => this.call<{ ok: boolean }>("GET", "/healthz");
  /** `quick`: does not wait for model lists the runtime still has to ask the CLIs for. */
  info = (options: { quick?: boolean } = {}) => this.call<RuntimeInfo>("GET", options.quick ? "/v1/info?models=known" : "/v1/info");
  agentRoles = async () => (await this.call<{ roles: AgentRole[] }>("GET", "/v1/agent-roles")).roles;

  // --- bots (runtime capability "bots") ---
  bots = async (): Promise<Bot[]> => (await this.call<{ bots: Bot[] }>("GET", "/v1/bots")).bots;
  createBot = async (input: BotInput): Promise<Bot> => (await this.call<{ bot: Bot }>("POST", "/v1/bots", input)).bot;
  updateBot = async (id: string, patch: Partial<BotInput>): Promise<Bot> => (await this.call<{ bot: Bot }>("PATCH", `/v1/bots/${encodeURIComponent(id)}`, patch)).bot;
  /** Removes the bot only: its conversations stay as plain agents. */
  deleteBot = async (id: string): Promise<void> => { await this.call("DELETE", `/v1/bots/${encodeURIComponent(id)}`); };
  botTemplates = async (): Promise<BotTemplate[]> => (await this.call<{ templates: BotTemplate[] }>("GET", "/v1/bot-templates")).templates;

  /** Built-in and custom ACP agents. Older runtimes without the route return 404 -> []. */
  acpAgents = async (): Promise<AcpAgentInfo[]> => {
    try {
      return (await this.call<{ agents?: AcpAgentInfo[] }>("GET", "/v1/acp/agents")).agents ?? [];
    } catch (error) {
      if (error instanceof RuntimeError && error.status === 404) return [];
      throw error;
    }
  };

  // --- administration (admin-only on the server) ---

  async myRole(): Promise<UserRole> {
    return (await this.call<{ role: UserRole }>("GET", "/v1/me/role")).role;
  }
  checkUpdates = (refresh = false, options?: { timeoutMs?: number }) =>
    this.call<UpdatesStatus>("GET", `/v1/admin/updates${refresh ? "?refresh=1" : ""}`, undefined, { timeoutMs: options?.timeoutMs ?? 90_000 });
  applyUpdate = (target: UpdateTarget, force = false) =>
    this.call<UpdateResult>("POST", "/v1/admin/updates/apply", { target, force }, { timeoutMs: 11 * 60_000 });
  setUpdateSettings = (body: { cliAutoUpdate: { enabled: boolean } }) =>
    this.call<UpdatesStatus>("POST", "/v1/admin/updates/settings", body);
  async adminUsers(): Promise<AdminUser[]> {
    return (await this.call<{ users: AdminUser[] }>("GET", "/v1/admin/users")).users;
  }
  setUserRole = (id: string, role: UserRole) => this.call<{ id: string; role: UserRole }>("PATCH", `/v1/admin/users/${encodeURIComponent(id)}`, { role });

  async sessions(): Promise<SessionSummary[]> {
    return (await this.call<{ sessions: SessionSummary[] }>("GET", "/v1/sessions")).sessions;
  }

  async projects(): Promise<RuntimeProject[]> {
    return (await this.call<{ projects: RuntimeProject[] }>("GET", "/v1/projects")).projects;
  }

  async createProject(input: { gitUrl?: string; name?: string }): Promise<RuntimeProject> {
    return (await this.call<{ project: RuntimeProject }>("POST", "/v1/projects", input, { timeoutMs: 5 * 60_000 })).project;
  }

  async updateProject(id: string, patch: { displayName?: string | null; imageUrl?: string | null; iconName?: string | null; iconColor?: string | null }): Promise<RuntimeProject> {
    return (await this.call<{ project: RuntimeProject }>("PATCH", `/v1/projects/${encodeURIComponent(id)}`, patch)).project;
  }

  /** Move a project to another organization the user belongs to. */
  async moveProject(id: string, organizationId: string): Promise<RuntimeProject> {
    return (await this.call<{ project: RuntimeProject }>("PATCH", `/v1/projects/${encodeURIComponent(id)}`, { organizationId })).project;
  }

  /** `fetch` first updates remote branches from every remote (best effort; slower). */
  projectBranches(projectId: string, workspaceId: string, options: { fetch?: boolean } = {}): Promise<{ currentBranch: string | null; branches: string[]; remoteOnly?: string[]; fetchError?: string }> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/branches${options.fetch ? "?fetch=1" : ""}`, undefined, { timeoutMs: options.fetch ? 45_000 : 30_000 });
  }

  /** Pre-flight for `switchProjectBranch`: rejects with the same error, changes nothing. */
  async checkProjectBranchSwitch(projectId: string, workspaceId: string, branch: string): Promise<{ ok: true; needsSwitch: boolean }> {
    return this.call("POST", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/branch`, { branch, dryRun: true }, { timeoutMs: 30_000 });
  }

  /** Checks out a local branch in the workspace. Live agents keep running; fails if the tree is dirty or the branch is held by another worktree. */
  async switchProjectBranch(projectId: string, workspaceId: string, branch: string): Promise<RuntimeProject> {
    return (await this.call<{ project: RuntimeProject }>("POST", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/branch`, { branch }, { timeoutMs: 60_000 })).project;
  }

  async setWorkspaceNavExpanded(projectId: string, workspaceId: string, navExpanded: boolean): Promise<void> {
    await this.call("PATCH", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}`, { navExpanded });
  }

  async setProjectNavExpanded(projectId: string, navExpanded: boolean): Promise<void> {
    await this.call("PATCH", `/v1/projects/${encodeURIComponent(projectId)}/workspaces`, { navExpanded });
  }

  projectDeleteStatus(projectId: string): Promise<ProjectDeleteStatus> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/delete-status`, undefined, { timeoutMs: 2 * 60_000 });
  }

  /** Irreversible: removes the project, its sessions and canvas data, and its Floq-managed checkouts. */
  deleteProject(projectId: string): Promise<ProjectDeleteResult> {
    return this.call("DELETE", `/v1/projects/${encodeURIComponent(projectId)}`, undefined, { timeoutMs: 5 * 60_000 });
  }

  // --- task sources (plugins) ---

  // Project tasks and automations moved into Channels (threads and routines); their old REST writes answer 410.

  async taskSources(): Promise<TaskSourceInfo[]> {
    return (await this.call<{ sources: TaskSourceInfo[] }>("GET", "/v1/task-sources")).sources;
  }

  taskSourceItems(pluginId: string, sourceId: string, params: { query?: string; cursor?: string } = {}): Promise<ExternalTaskPage> {
    const q = new URLSearchParams();
    if (params.query) q.set("query", params.query);
    if (params.cursor) q.set("cursor", params.cursor);
    const suffix = q.size ? "?" + q.toString() : "";
    return this.call<ExternalTaskPage>("GET", `/v1/task-sources/${encodeURIComponent(pluginId)}/${encodeURIComponent(sourceId)}/items${suffix}`);
  }

  async taskSourceItem(pluginId: string, sourceId: string, externalId: string): Promise<ExternalTask> {
    return (await this.call<{ item: ExternalTask }>("GET", `/v1/task-sources/${encodeURIComponent(pluginId)}/${encodeURIComponent(sourceId)}/items/${encodeURIComponent(externalId)}`)).item;
  }

  // --- installable plugins (admin only) ---

  async pluginCatalog(): Promise<PluginCatalogItem[]> {
    return (await this.call<{ plugins: PluginCatalogItem[] }>("GET", "/v1/plugins/catalog", undefined, { timeoutMs: 60_000 })).plugins;
  }

  /** `confirm` is the plugin id the admin typed. */
  async installPlugin(id: string, confirm: string): Promise<PluginInfo> {
    return (await this.call<{ plugin: PluginInfo }>("POST", "/v1/plugins/install", { id, confirm }, { timeoutMs: 2 * 60_000 })).plugin;
  }

  /** `sha256` is the digest the admin reviewed: required for plugins installed from a repository, ignored for catalog plugins. */
  async updatePlugin(id: string, sha256?: string): Promise<PluginInfo> {
    return (await this.call<{ plugin: PluginInfo }>("POST", `/v1/plugins/${encodeURIComponent(id)}/update`, sha256 ? { sha256 } : {}, { timeoutMs: 2 * 60_000 })).plugin;
  }

  /** Fetches and verifies the newest release of a GitHub repository (any owner) without installing it. */
  async inspectPluginRepo(url: string): Promise<PluginRepoPreview> {
    return (await this.call<{ preview: PluginRepoPreview }>("POST", "/v1/plugins/inspect-url", { url }, { timeoutMs: 2 * 60_000 })).preview;
  }

  /** `sha256` is the digest from the preview, `confirm` the plugin id the admin typed. */
  async installPluginFromRepo(url: string, sha256: string, confirm: string): Promise<PluginInfo> {
    return (await this.call<{ plugin: PluginInfo }>("POST", "/v1/plugins/install-url", { url, sha256, confirm }, { timeoutMs: 2 * 60_000 })).plugin;
  }

  /** `id -> owner/repo` of plugins installed from a repository. */
  async pluginSources(): Promise<Record<string, string>> {
    return (await this.call<{ sources: Record<string, string> }>("GET", "/v1/plugins/sources")).sources;
  }

  /** Installed plugins with a newer version available (for the toast on app open). Read-only. */
  async pluginUpdates(): Promise<PluginUpdateNotice[]> {
    return (await this.call<{ updates: PluginUpdateNotice[] }>("GET", "/v1/plugins/updates", undefined, { timeoutMs: 60_000 })).updates;
  }

  /** Installed plugins the catalog marks as deprecated (same request as the update check; an older runtime answers none). */
  async pluginDeprecations(): Promise<PluginDeprecation[]> {
    return (await this.call<{ deprecated?: PluginDeprecation[] }>("GET", "/v1/plugins/updates", undefined, { timeoutMs: 60_000 })).deprecated ?? [];
  }

  async uninstallPlugin(id: string, confirm: string): Promise<void> {
    await this.call("DELETE", `/v1/plugins/${encodeURIComponent(id)}?confirm=${encodeURIComponent(confirm)}`);
  }

  /** "Delete data": drops the plugin's schema, settings and migration ledger. The plugin must be off. */
  async purgePluginData(id: string, confirm: string): Promise<void> {
    await this.call("POST", `/v1/plugins/${encodeURIComponent(id)}/purge`, { confirm });
  }

  /** The UI bundle of an installed plugin, with the sha256 the runtime reports for it (checked by the caller). */
  async pluginUiScript(id: string): Promise<{ text: string; sha256: string }> {
    const response = await fetch(`${this.baseUrl}/v1/plugins/${encodeURIComponent(id)}/ui.js`, { headers: this.token ? { Authorization: "Bearer " + this.token } : {} });
    if (!response.ok) throw new RuntimeError(response.status, "http_" + response.status, "The plugin UI could not be loaded.");
    return { text: await response.text(), sha256: response.headers.get("X-Floq-Plugin-Sha256") ?? "" };
  }

  // --- plugins ---

  compaction = () => this.call<CompactionSettings>("GET", "/v1/compaction");
  /** Turning it on the first time downloads the plugin, which can take a while. */
  setCompaction = (body: CompactionUpdate) => this.call<CompactionSettings>("PUT", "/v1/compaction", body, { timeoutMs: 250_000 });
  modelRouting = () => this.call<ModelRoutingSettings>("GET", "/v1/model-routing");
  setModelRouting = (body: ModelRoutingUpdate) => this.call<ModelRoutingSettings>("PUT", "/v1/model-routing", body);
  async listPlugins(): Promise<PluginInfo[]> {
    return (await this.call<{ plugins: PluginInfo[] }>("GET", "/v1/plugins")).plugins;
  }

  /** `install` (admin) enables the plugin for the whole runtime; `user` is the signed-in user's own switch for user-scoped plugins. */
  async setPluginEnabled(id: string, enabled: boolean, level: "install" | "user" = "install"): Promise<{ plugin: PluginInfo; mcpProblems: string[] }> {
    const path = `/v1/plugins/${encodeURIComponent(id)}`;
    const res = level === "user"
      ? await this.call<{ plugin: PluginInfo; mcpProblems?: string[] }>("PUT", path + "/user", { enabled })
      : await this.call<{ plugin: PluginInfo; mcpProblems?: string[] }>("POST", path + (enabled ? "/enable" : "/disable"));
    return { plugin: res.plugin, mcpProblems: res.mcpProblems ?? [] };
  }

  async getPluginSettings(id: string): Promise<PluginSettingValues> {
    return (await this.call<{ settings: PluginSettingValues }>("GET", `/v1/plugins/${encodeURIComponent(id)}/settings`)).settings;
  }

  async savePluginSettings(id: string, settings: PluginSettingValues): Promise<PluginSettingValues> {
    return (await this.call<{ settings: PluginSettingValues }>("PUT", `/v1/plugins/${encodeURIComponent(id)}/settings`, { settings })).settings;
  }

  async getPluginSecrets(id: string): Promise<PluginSecretStatus[]> {
    return (await this.call<{ secrets: PluginSecretStatus[] }>("GET", `/v1/plugins/${encodeURIComponent(id)}/secrets`)).secrets;
  }

  /** Write-only: the value is sent once and never stored by the app. */
  async setPluginSecret(id: string, name: string, value: string): Promise<void> {
    await this.call<void>("PUT", `/v1/plugins/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`, { value });
  }

  async deletePluginSecret(id: string, name: string): Promise<void> {
    await this.call<void>("DELETE", `/v1/plugins/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`);
  }

  async getPluginSecretMigrations(): Promise<PluginSecretMigration[]> {
    return (await this.call<{ items: PluginSecretMigration[] }>("GET", "/v1/plugins/secret-migrations")).items;
  }

  async dismissPluginSecretMigrations(): Promise<void> {
    await this.call<void>("POST", "/v1/plugins/secret-migrations/dismiss");
  }

  /** Call a route the plugin registered under `/v1/plugins/<id>/api/`. `path` starts with `/`. */
  pluginFetch<T = unknown>(id: string, path: string, init: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown } = {}): Promise<T> {
    // Defense in depth: a plugin path must stay under /api/ and never reach core routes with the user's token.
    if (/(^|[/\\])\.\.?([/\\?#]|$)|%2e|%2f|%5c|\/\/|\\/i.test(path)) throw new Error("Invalid plugin path");
    return this.call<T>(init.method ?? "GET", `/v1/plugins/${encodeURIComponent(id)}/api${path.startsWith("/") ? path : "/" + path}`, init.body);
  }

  /**
   * Streams one file to a plugin's pending-upload store (POST /v1/plugins/<id>/upload, raw bytes, any size) and resolves its `uploadId`, which a plugin
   * route then takes instead of the bytes. XHR, because fetch cannot report upload progress. Aborting `signal` cancels the transfer.
   */
  pluginUpload(id: string, file: Blob & { name?: string }, options: { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void } = {}): Promise<PluginUploadResult> {
    const { signal, onProgress } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RuntimeError(0, "aborted", "Upload cancelled"));
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${this.baseUrl}/v1/plugins/${encodeURIComponent(id)}/upload`);
      if (this.token) xhr.setRequestHeader("Authorization", "Bearer " + this.token);
      if (this.organizationId) xhr.setRequestHeader("X-Floq-Organization", this.organizationId);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.setRequestHeader("X-Floq-Filename", encodeURIComponent(file.name ?? "file"));
      xhr.responseType = "text";
      const onAbort = () => xhr.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => signal?.removeEventListener("abort", onAbort);
      xhr.upload.onprogress = (event) => onProgress?.(event.loaded, event.lengthComputable ? event.total : file.size);
      xhr.onerror = () => { done(); reject(new RuntimeError(0, "network", "Runtime unreachable or the connection dropped during upload")); };
      xhr.ontimeout = () => { done(); reject(new RuntimeError(408, "timeout", "The upload timed out")); };
      xhr.onabort = () => { done(); reject(new RuntimeError(0, "aborted", "Upload cancelled")); };
      xhr.onload = () => {
        done();
        let data: (Partial<PluginUploadResult> & { error?: { code?: string; message?: string } | string; message?: string }) | null = null;
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
        if (xhr.status >= 200 && xhr.status < 300 && data?.uploadId) {
          onProgress?.(file.size, file.size);
          return resolve({ uploadId: data.uploadId, size: data.size ?? file.size, filename: data.filename ?? file.name ?? "", mime: data.mime ?? file.type, expiresAt: data.expiresAt });
        }
        if (xhr.status === 401 && this.token) this.onUnauthorized?.();
        const error = typeof data?.error === "object" ? data.error : null;
        reject(new RuntimeError(xhr.status, error?.code ?? "http_" + xhr.status, error?.message ?? data?.message ?? (typeof data?.error === "string" ? data.error : xhr.status === 413 ? "File is too large for the server or its proxy" : xhr.statusText || "Upload failed")));
      };
      xhr.send(file);
    });
  }

  /** Drops a pending plugin upload that will not be sent. Best effort: a failure only means it expires on its own. */
  async pluginUploadDelete(id: string, uploadId: string): Promise<void> {
    await this.call<void>("DELETE", `/v1/plugins/${encodeURIComponent(id)}/upload/${encodeURIComponent(uploadId)}`);
  }

  /**
   * Short-lived, single-use download URL for a GET route of a plugin that streams a file (PluginDownload).
   * Navigations and the Tauri downloader cannot send the bearer header, so the runtime signs the link instead.
   */
  async pluginDownloadUrl(id: string, path: string, query: Record<string, string> = {}): Promise<string> {
    const result = await this.call<{ url: string; expiresAt: number }>("POST", `/v1/plugins/${encodeURIComponent(id)}/download-link`, { path, query });
    return this.baseUrl + result.url;
  }

  projectFolders(): Promise<ProjectFoldersState> {
    return this.call("GET", "/v1/project-folders");
  }

  /** Version-checked replace. A 409 `version_conflict` means another device saved first. `keepalive` survives page unload. */
  async saveProjectFolders(version: number, doc: ProjectFoldersDoc, options: { keepalive?: boolean } = {}): Promise<ProjectFoldersState> {
    return (await this.request<ProjectFoldersState>("PUT", "/v1/project-folders", { version, doc }, { timeoutMs: 20_000, keepalive: options.keepalive })).data;
  }

  worktreeDeleteStatus(projectId: string, workspaceId: string): Promise<WorktreeDeleteStatus> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/delete-status`);
  }

  deleteWorktree(projectId: string, workspaceId: string, force: boolean): Promise<WorktreeDeleteResult> {
    return this.call("DELETE", `/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}?force=${force ? 1 : 0}`, undefined, { timeoutMs: 2 * 60_000 });
  }

  async renameSession(id: string, title: string): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("PATCH", `/v1/sessions/${encodeURIComponent(id)}`, { title })).session;
  }

  async createSession(input: CreateSessionInput): Promise<SessionSummary> {
    const fingerprint = JSON.stringify(input);
    const key = this.createSessionKeys.get(fingerprint) ?? crypto.randomUUID();
    this.createSessionKeys.set(fingerprint, key);
    const result = await this.call<{ session: SessionSummary }>("POST", "/v1/sessions", input, {
      timeoutMs: 5 * 60_000,
      headers: { "Idempotency-Key": key },
    });
    if (this.createSessionKeys.get(fingerprint) === key) this.createSessionKeys.delete(fingerprint);
    return result.session;
  }

  async resumeSession(id: string): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${id}/resume`, {})).session;
  }

  async switchAgentProvider(id: string, input: SwitchAgentProviderInput): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${encodeURIComponent(id)}/provider`, input)).session;
  }

  /** What one chat may do without asking. Its agent restarts and goes on with the same conversation. */
  async setPermissionMode(id: string, input: { mode: PermissionModeId | null; force?: boolean }): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${encodeURIComponent(id)}/permissions`, input)).session;
  }

  /** Every provider conversation this agent has had (pointer history), newest first. */
  async listConversations(id: string): Promise<AgentConversation[]> {
    return (await this.call<{ conversations: AgentConversation[] }>("GET", `/v1/sessions/${id}/conversations`)).conversations;
  }

  /** Explicit, reversible fresh start: the current conversation stays in the history. `summary` makes the first prompt a handoff built from the old transcript (Claude and Codex). */
  async startFresh(id: string, options: { summary?: boolean } = {}): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${id}/start-fresh`, options.summary ? { summary: true } : {})).session;
  }

  /** Make an earlier conversation current again and resume it. */
  async switchConversation(id: string, conversationId: string): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${id}/conversations/${conversationId}/switch`, {})).session;
  }

  async transferPreview(sessionId: string, conversationId: string, input: ConversationTransferPreviewInput): Promise<ConversationTransferPreview> {
    return await this.call<ConversationTransferPreview>("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/conversations/${encodeURIComponent(conversationId)}/transfer-preview`, input);
  }

  async transfer(sessionId: string, conversationId: string, input: { token: string; text: string; mode: "fresh" | "merge"; idempotencyKey: string }): Promise<ConversationTransferResult> {
    return await this.call<ConversationTransferResult>("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/conversations/${encodeURIComponent(conversationId)}/transfer`, input);
  }

  /** Usage-limit fallback actions from the agent badge: return to the original model now, keep the fallback, or set the per-agent policy. */
  async fallbackAction(id: string, action: "return" | "keep" | "override", override?: "default" | "model" | "pause"): Promise<FallbackActionResult> {
    return await this.call<FallbackActionResult>("POST", `/v1/sessions/${id}/fallback`, { action, ...(override ? { override } : {}) });
  }

  async sleepSession(id: string): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/sessions/${id}/sleep`, {})).session;
  }

  async deleteSession(id: string): Promise<void> {
    await this.call("DELETE", `/v1/sessions/${id}`);
  }

  /** DELETE that survives the page unloading (keepalive); fire and forget. */
  deleteSessionKeepalive(id: string): void {
    void this.request("DELETE", `/v1/sessions/${id}`, undefined, { keepalive: true }).catch(() => {});
  }

  gitChanges = (target: RuntimeDataTarget) => this.call<GitChanges>("GET", `${dataRoute(target, "changes")}${workspaceQuery(target) ? `?${workspaceQuery(target)}` : ""}`);

  projectConversations = (projectId: string) =>
    this.call<{ sessions: Array<SessionSummary & { conversations: AgentConversation[] }> }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/conversations`);

  gitDiff = (target: RuntimeDataTarget, path: string) => {
    const route = dataRoute(target, "diff");
    const workspace = workspaceQuery(target);
    return this.call<GitFileDiff>("GET", `${route}?path=${encodeURIComponent(path)}${workspace ? `&${workspace}` : ""}`);
  };

  listFiles = (target: RuntimeDataTarget, path = "") =>
    this.call<FileListing>("GET", dataQuery(target, path));

  /** The project's shared Artifacts folder (agent deliverables), newest first; created on demand. */
  listArtifacts = (target: RuntimeDataTarget) => this.call<ArtifactListing>("GET", dataRoute(target, "artifacts"));

  listAllArtifacts = async (projectId: string): Promise<ArtifactListing> => {
    const route = `/v1/projects/${encodeURIComponent(projectId)}/artifacts`;
    const entries = new Map<string, ArtifactListing["entries"][number]>();
    let offset = 0;
    let truncated = false;
    for (;;) {
      const page = await this.call<ArtifactListing>("GET", route + "?offset=" + offset);
      for (const item of page.entries) entries.set(item.path, item);
      truncated ||= page.truncated;
      if (page.nextOffset === undefined) return { dir: page.dir, entries: [...entries.values()], truncated };
      if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error("Invalid artifacts page");
      offset = page.nextOffset;
    }
  };

  readArtifact = (target: RuntimeDataTarget, path: string) => {
    const route = dataRoute(target, "artifacts");
    const workspace = workspaceQuery(target);
    return this.call<FileContent>("GET", `${route}/content?path=${encodeURIComponent(path)}${workspace ? `&${workspace}` : ""}`);
  };

  async artifactDownloadUrl(target: RuntimeDataTarget, path: string): Promise<string> {
    const route = typeof target === "string" ? `/v1/sessions/${encodeURIComponent(target)}/artifacts/link` : `/v1/projects/${encodeURIComponent(target.projectId)}/artifacts/download-link`;
    const result = await this.call<{ url: string; expiresAt: number }>("POST", route, { path });
    return this.baseUrl + result.url;
  }

  readFile = (target: RuntimeDataTarget, path: string) => {
    const route = dataRoute(target, "files");
    const workspace = workspaceQuery(target);
    return this.call<FileContent>("GET", `${route}/content?path=${encodeURIComponent(path)}${workspace ? `&${workspace}` : ""}`);
  };

  /** Create an empty file or folder named `name` inside the workspace folder `path` ("" = root). Rejects with 409 if it exists. */
  createFileEntry = (target: RuntimeDataTarget, path: string, name: string, kind: "file" | "dir") => {
    const route = typeof target === "string" ? dataRoute(target, "files") : `/v1/projects/${encodeURIComponent(target.projectId)}/files`;
    return this.call<{ path: string; type: "file" | "dir" }>("POST", route, { path, name, kind, ...(typeof target === "string" || !target.workspaceId ? {} : { workspace: target.workspaceId }) });
  };

  /**
   * Short-lived, single-use download URL for a file, or for a folder as a zip. Navigations and the Tauri downloader cannot send
   * the bearer header, so the runtime signs the link instead; the URL is only valid for about a minute.
   */
  async fileDownloadUrl(target: RuntimeDataTarget, path: string): Promise<string> {
    const route = typeof target === "string" ? `/v1/sessions/${encodeURIComponent(target)}/files/link` : `/v1/projects/${encodeURIComponent(target.projectId)}/files/download-link`;
    const result = await this.call<{ url: string; expiresAt: number }>("POST", route, { path, ...(typeof target === "string" || !target.workspaceId ? {} : { workspace: target.workspaceId }) });
    return this.baseUrl + result.url;
  }

  /** Create a read-only WebDAV share of every folder of a project (valid 8h, or until ejected / signed out). */
  createFileMount = (projectId: string) =>
    this.call<{ token: string; path: string; expiresAt: number; folders: string[] }>("POST", `/v1/projects/${projectId}/files/mount`, {});

  /** Eject: revoke one share (by token) or all shares of the project. */
  async revokeFileMount(projectId: string, token?: string): Promise<void> {
    await this.call("DELETE", `/v1/projects/${projectId}/files/mount${token ? `?token=${encodeURIComponent(token)}` : ""}`);
  }

  /** The session's virtual display (Xpra, `floq display start`). Older runtimes answer 404. */
  sessionDisplay = (sessionId: string) =>
    this.call<SessionDisplay>("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/display`);

  stopSessionDisplay = (sessionId: string) =>
    this.call<{ stopped: boolean }>("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/display/stop`);

  sessionPorts = async (sessionId: string) =>
    (await this.call<{ ports: SessionPort[] }>("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/ports`)).ports;

  /** Listening ports plus app preview / DevTools links detected in the session's output (older runtimes send no links). */
  sessionPortsAndLinks = async (sessionId: string) => {
    const result = await this.call<{ ports: SessionPort[]; links?: SessionDebugLink[] }>("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/ports`);
    return { ports: result.ports, links: result.links ?? [] };
  };

  /** WebSocket URL for one TCP connection to a port the session listens on (one socket per connection). */
  /** `manual` asks the runtime to also allow a port it has not detected as listening (still loopback, unprivileged, non-internal). */
  portTunnelUrl(sessionId: string, port: number, manual = false): string {
    const url = new URL(this.baseUrl + `/v1/sessions/${encodeURIComponent(sessionId)}/ports/${port}/tunnel`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (this.token) url.searchParams.set("token", this.token);
    if (manual) url.searchParams.set("manual", "1");
    return url.toString();
  }

  /** Plain input to the PTY (no bracketed paste). */
  async sendInput(id: string, data: string): Promise<void> {
    await this.call("POST", `/v1/sessions/${id}/input`, { data });
  }

  /** Wait until the resumed CLI has finished its initial terminal paint before sending a composer message. */
  async waitSessionReady(id: string): Promise<void> {
    await this.call("POST", `/v1/sessions/${encodeURIComponent(id)}/ready`, {});
  }

  async chatAttachment(id: string, name: string, preview: boolean, signal?: AbortSignal): Promise<Blob> {
    const url = this.baseUrl + "/v1/attachments/" + encodeURIComponent(id) + "?name=" + encodeURIComponent(name) + (preview ? "&preview=1" : "");
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = "Bearer " + this.token;
    const response = await fetch(url, { headers, signal });
    if (!response.ok) throw new Error("Attachment unavailable. It may have expired.");
    if (Number(response.headers.get("content-length")) > (preview ? 12 : 128) * 1024 * 1024) {
      await response.body?.cancel();
      throw new Error("This file is too large to open in chat.");
    }
    return response.blob();
  }

  async uploadSessionAttachment(id: string, name: string, data: string): Promise<{ path: string; size: number }> {
    return this.call("POST", `/v1/sessions/${encodeURIComponent(id)}/attachments`, { name, data }, { timeoutMs: 90_000 });
  }

  /** Raw-body streaming upload endpoint (PUT); used for any size, with no JSON/base64 in memory. */
  attachmentStreamUrl(id: string | null, name: string): string {
    if (id === null) return `${this.baseUrl}/v1/attachments?name=${encodeURIComponent(name)}`;
    return `${this.baseUrl}/v1/sessions/${encodeURIComponent(id)}/attachments?name=${encodeURIComponent(name)}`;
  }

  /** Upload a Blob/File with progress (XHR: fetch cannot report upload progress). Aborting `signal` cancels and the runtime deletes the partial file. */
  uploadSessionAttachmentStream(
    id: string | null,
    file: Blob,
    name: string,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<{ path: string; size: number }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RuntimeError(0, "aborted", "Upload cancelled"));
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", this.attachmentStreamUrl(id, name));
      if (this.token) xhr.setRequestHeader("Authorization", "Bearer " + this.token);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.responseType = "text";
      const onAbort = () => xhr.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => signal?.removeEventListener("abort", onAbort);
      xhr.upload.onprogress = (event) => onProgress?.(event.loaded, event.lengthComputable ? event.total : file.size);
      xhr.onerror = () => { done(); reject(new RuntimeError(0, "network", "Runtime unreachable or the connection dropped during upload")); };
      xhr.ontimeout = () => { done(); reject(new RuntimeError(408, "timeout", "The upload timed out")); };
      xhr.onabort = () => { done(); reject(new RuntimeError(0, "aborted", "Upload cancelled")); };
      xhr.onload = () => {
        done();
        let data: { path?: string; size?: number; error?: { code?: string; message?: string } | string; message?: string } | null = null;
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
        if (xhr.status >= 200 && xhr.status < 300 && data?.path) {
          onProgress?.(file.size, file.size);
          return resolve({ path: data.path, size: data.size ?? file.size });
        }
        if (xhr.status === 401 && this.token) this.onUnauthorized?.();
        const error = typeof data?.error === "object" ? data.error : null;
        reject(new RuntimeError(xhr.status, error?.code ?? "http_" + xhr.status, error?.message ?? data?.message ?? (typeof data?.error === "string" ? data.error : xhr.status === 413 ? "File is too large for the server or its proxy" : xhr.statusText || "Upload failed")));
      };
      xhr.send(file);
    });
  }

  async interrupt(id: string): Promise<void> {
    await this.call("POST", `/v1/sessions/${id}/interrupt`, {});
  }

  streamUrl(id: string, since: number): string {
    const url = new URL(this.baseUrl + `/v1/sessions/${id}/stream`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (this.token) url.searchParams.set("token", this.token);
    if (since > 0) url.searchParams.set("since", String(since));
    return url.toString();
  }

  // --- subscription logins (Claude / ChatGPT) ---

  providersStatus = () => this.call<ProvidersStatus>("GET", "/v1/providers/status");

  async providerLogin(id: LoginProviderId, options?: { addAccount?: boolean }): Promise<SessionSummary> {
    return (await this.call<{ session: SessionSummary }>("POST", `/v1/providers/${id}/login`, options ?? {})).session;
  }

  providerLoginStatus = (provider: "codex" | "antigravity", sessionId: string) =>
    this.call<CodexLoginAttempt>("GET", `/v1/providers/${provider}/login/${encodeURIComponent(sessionId)}`);

  antigravityAccounts = async () =>
    (await this.call<{ accounts: AntigravityAccount[] }>("GET", "/v1/providers/antigravity/accounts")).accounts;
  activateAntigravityAccount = async (id: string) =>
    (await this.call<{ accounts: AntigravityAccount[] }>("POST", `/v1/providers/antigravity/accounts/${encodeURIComponent(id)}/activate`, {})).accounts;
  renameAntigravityAccount = async (id: string, label: string) =>
    (await this.call<{ accounts: AntigravityAccount[] }>("PATCH", `/v1/providers/antigravity/accounts/${encodeURIComponent(id)}`, { label })).accounts;
  removeAntigravityAccount = async (id: string) =>
    (await this.call<{ accounts: AntigravityAccount[] }>("DELETE", `/v1/providers/antigravity/accounts/${encodeURIComponent(id)}`)).accounts;

  codexAccounts = async () =>
    (await this.call<{ accounts: CodexAccount[] }>("GET", "/v1/providers/codex/accounts")).accounts;

  claudeConnectors = (refresh = false) => this.call<ClaudeConnectors>("GET", "/v1/claude/connectors" + (refresh ? "?refresh=1" : ""));

  providersUsage = () => this.call<ProvidersUsage>("GET", "/v1/providers/usage");

  opsStats = (range: "24h" | "7d" | "30d", projectId?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ range });
    if (projectId) params.set("projectId", projectId);
    return this.call<OpsStats>("GET", `/v1/ops/stats?${params.toString()}`, undefined, { signal });
  };

  providersUsageAccounts = () => this.call<ProvidersUsageAccounts>("GET", "/v1/providers/usage/accounts");

  claudeOAuthStart = () => this.call<ClaudeOAuthStart>("POST", "/v1/providers/claude/oauth/start", {});

  claudeOAuthFinish = (flowId: string, code: string, extra?: { addAccount?: boolean; label?: string }) =>
    this.call<ClaudeOAuthResult>("POST", "/v1/providers/claude/oauth/finish", { flowId, code, ...(extra ?? {}) });

  claudeAccounts = async () => (await this.call<{ accounts: ClaudeAccount[] }>("GET", "/v1/providers/claude/accounts")).accounts;
  activateClaudeAccount = async (slot: string) => (await this.call<{ accounts: ClaudeAccount[] }>("POST", `/v1/providers/claude/accounts/${slot}/activate`, {})).accounts;
  renameClaudeAccount = async (slot: string, label: string) => (await this.call<{ accounts: ClaudeAccount[] }>("PATCH", `/v1/providers/claude/accounts/${slot}`, { label })).accounts;
  reorderClaudeAccounts = async (slots: string[]) => (await this.call<{ accounts: ClaudeAccount[] }>("PUT", "/v1/providers/claude/accounts/order", { slots })).accounts;
  removeClaudeAccount = async (slot: string) => (await this.call<{ accounts: ClaudeAccount[] }>("DELETE", `/v1/providers/claude/accounts/${slot}`)).accounts;

  async providerLogout(id: LoginProviderId): Promise<void> {
    await this.call("DELETE", `/v1/providers/${id}/login`);
  }

  // --- settings ---

  /** Agents that a restart of the runtime would interrupt. "unknown" when it cannot tell. */
  workingAgents(): Promise<{ working: number | "unknown" }> {
    return this.call("GET", "/v1/working-agents");
  }

  async settings(): Promise<UserSettings> {
    return this.route.note(await this.settingsGate.read(async () => (await this.call<{ settings: UserSettings }>("GET", "/v1/settings")).settings));
  }

  async subagentPolicy(): Promise<SubagentPolicy> {
    return this.call<SubagentPolicy>("GET", "/v1/subagents/policy");
  }

  async updateSettings(patch: SettingsPatch): Promise<UserSettings> {
    if (patch.agentBrowserEgress !== undefined) return this.route.write(patch, (task) => this.settingsGate.write(task));
    return this.settingsGate.write(() => this.patchSettings(patch));
  }

  /** Last known egress revision and whether a stop from this window is still unanswered. */
  routeState() { return this.route.state(); }

  async skills(): Promise<{ skills: Array<{ name: string; description: string; source: "home" | "bundled"; provider: "claude" | "codex"; location: string }>; homeScanned: boolean }> {
    return this.call("GET", "/v1/skills");
  }

  async projectSkills(projectId: string | null, scope: "global" | "project", provider?: "claude" | "codex"): Promise<{ skills: RuntimeSkill[]; homeScanned?: boolean }> {
    if (scope === "global") {
      const result = await this.skills();
      return { skills: result.skills.filter((skill) => !provider || skill.provider === provider).map((skill) => ({ ...skill, scope: "global" })), homeScanned: result.homeScanned };
    }
    if (!projectId) throw new Error("Choose a project to view its skills.");
    const params = new URLSearchParams({ scope });
    if (provider) params.set("provider", provider);
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/skills?${params}`);
  }

  /** Read-only file list (no path) or one text file of a discovered skill. */
  async skillFiles(skill: { scope: "global" | "project"; projectId?: string | null; provider: "claude" | "codex"; source: string; location: string }): Promise<{ files: RuntimeSkillFile[] }> {
    return this.call("GET", `/v1/skills/files?${skillFileParams(skill)}`);
  }

  async skillFile(skill: { scope: "global" | "project"; projectId?: string | null; provider: "claude" | "codex"; source: string; location: string }, path: string): Promise<{ path: string; size: number; content: string }> {
    return this.call("GET", `/v1/skills/files?${skillFileParams(skill, path)}`);
  }

  /** Removes a global skill for this user (the runtime refuses the protected Floq skills). */
  async deleteSkill(provider: "claude" | "codex", location: string): Promise<{ removed: number; hidden: boolean }> {
    return this.call("DELETE", `/v1/skills?${new URLSearchParams({ provider, location })}`);
  }

  async createProjectSkill(projectId: string, input: { provider: "claude" | "codex"; name: string; description: string; instructions: string }): Promise<{ skill: RuntimeSkill }> {
    return this.call("POST", `/v1/projects/${encodeURIComponent(projectId)}/skills`, input);
  }

  async searchSkillCatalog(query: string, limit = 20): Promise<{ skills: RuntimeSkillCatalogItem[] }> {
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    return this.call("GET", `/v1/skills/catalog/search?${params}`);
  }

  async previewCatalogSkill(input: { source: string; skillId: string } | { url: string }): Promise<RuntimeSkillCatalogPreview> {
    const params = new URLSearchParams(input);
    return this.call("GET", `/v1/skills/catalog/preview?${params}`);
  }

  async importProjectSkill(projectId: string, input: { provider: "claude" | "codex"; source: string; skillId: string } | { provider: "claude" | "codex"; url: string }): Promise<{ skill: RuntimeSkill }> {
    return this.call("POST", `/v1/projects/${encodeURIComponent(projectId)}/skills/import`, input);
  }

  async mcpServers(scope: "global" | "project", projectId?: string | null, provider?: "claude" | "codex"): Promise<{ servers: RuntimeMcpServer[]; homeScanned?: boolean; malformedConfigs?: number }> {
    const params = new URLSearchParams({ scope });
    if (projectId) params.set("projectId", projectId);
    if (provider) params.set("provider", provider);
    return this.call("GET", `/v1/mcp?${params}`);
  }

  /** Installs one MCP server. The runtime stores env/header values in the provider config and never returns them. */
  async addMcpServer(input: { scope: "global" | "project"; projectId?: string | null; providers: McpProviderChoice; server: McpServerDraft; newSecrets?: McpNewSecret[]; allowPlaintext?: boolean }): Promise<{ servers: RuntimeMcpServer[]; restartRequired: boolean }> {
    return this.call("POST", "/v1/mcp", { ...input, projectId: input.projectId ?? undefined });
  }

  /** Removes exactly one named entry from one provider's config. Bundled servers are refused. */
  async removeMcpServer(input: { scope: "global" | "project"; projectId?: string | null; provider: "claude" | "codex"; name: string }): Promise<{ removed: number; restartRequired: boolean }> {
    const params = new URLSearchParams({ scope: input.scope, provider: input.provider, name: input.name });
    if (input.projectId) params.set("projectId", input.projectId);
    return this.call("DELETE", `/v1/mcp?${params}`);
  }

  // --- vault ---

  async secrets(): Promise<SecretInfo[]> {
    return (await this.call<{ secrets: SecretInfo[] }>("GET", "/v1/vault")).secrets;
  }

  async putSecret(name: string, input: { value?: string; description?: string; expose?: Exposure }): Promise<SecretInfo[]> {
    return (await this.call<{ secrets: SecretInfo[] }>("PUT", `/v1/vault/${name}`, input)).secrets;
  }

  async patchSecret(originalName: string, input: { name: string; description: string; expose?: Exposure; value?: string }): Promise<SecretInfo[]> {
    return (await this.call<{ secrets: SecretInfo[] }>("PATCH", `/v1/vault/${encodeURIComponent(originalName)}`, input)).secrets;
  }

  async deleteSecret(name: string): Promise<SecretInfo[]> {
    return (await this.call<{ secrets: SecretInfo[] }>("DELETE", `/v1/vault/${name}`)).secrets;
  }

  /** Trades the account password for a few minutes of reading secrets. Needs the runtime capability "vault-view". */
  async unlockVault(password: string): Promise<{ unlockToken: string; expiresAt: string }> {
    return this.call("POST", "/v1/vault/unlock", { password });
  }

  /** Local mode stand-in for unlockVault: trades a signed nonce/proof from the desktop app. Never sends a password. */
  async unlockVaultWithProof(proof: { nonce: string; proof: string }): Promise<{ unlockToken: string; expiresAt: string }> {
    return this.call("POST", "/v1/vault/unlock", { nonce: proof.nonce, proof: proof.proof });
  }

  async viewSecret(name: string, unlockToken: string): Promise<string> {
    return (await this.call<{ value: string }>("POST", `/v1/vault/${encodeURIComponent(name)}/view`, { unlockToken })).value;
  }

  /** Exports selected (or all) vault secrets as an encrypted .floqvault JSON envelope. Needs "vault-transfer". */
  async exportVault(passphrase: string, unlockToken: string, names?: string[]): Promise<{ filename: string; file: import("./types").VaultExportFile }> {
    const body: { passphrase: string; unlockToken: string; names?: string[] } = { passphrase, unlockToken };
    if (names !== undefined) body.names = names;
    return this.call("POST", "/v1/vault/export", body);
  }

  /** Decrypts and previews a .floqvault file without returning secret values. Needs "vault-transfer". */
  async previewVaultImport(file: import("./types").VaultExportFile, passphrase: string, unlockToken: string): Promise<import("./types").VaultImportPreviewResult> {
    return this.call("POST", "/v1/vault/import/preview", { file, passphrase, unlockToken });
  }

  /** Imports selected secrets from a .floqvault file in a single transaction. Needs "vault-transfer". */
  async importVault(
    file: import("./types").VaultExportFile,
    passphrase: string,
    names: string[],
    onConflict: import("./types").VaultImportConflict,
    unlockToken: string,
  ): Promise<import("./types").VaultImportResult> {
    return this.call("POST", "/v1/vault/import", { file, passphrase, names, onConflict, unlockToken });
  }

  // --- canvas notes, agent secrets, orchestrator role (runtime block) ---

  /** Notes of a project (UUID, or "none" for the scratch canvas). */
  async projectNotes(projectId: string): Promise<CanvasNote[]> {
    return (await this.call<{ notes: CanvasNote[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/notes`)).notes;
  }
  async createNote(projectId: string, input: CanvasNoteInput & { x: number; y: number }): Promise<CanvasNote> {
    return this.call<CanvasNote>("POST", `/v1/projects/${encodeURIComponent(projectId)}/notes`, input);
  }
  async updateNote(noteId: string, patch: CanvasNoteInput): Promise<CanvasNote> {
    return this.call<CanvasNote>("PATCH", `/v1/notes/${encodeURIComponent(noteId)}`, patch);
  }
  async deleteNote(noteId: string): Promise<void> {
    await this.call("DELETE", `/v1/notes/${encodeURIComponent(noteId)}`);
  }
  /** Idempotent; the agent must be in the note's project. */
  async linkNote(noteId: string, sessionId: string): Promise<CanvasNote> {
    return this.call<CanvasNote>("POST", `/v1/notes/${encodeURIComponent(noteId)}/links`, { sessionId });
  }
  async unlinkNote(noteId: string, sessionId: string): Promise<CanvasNote> {
    return this.call<CanvasNote>("DELETE", `/v1/notes/${encodeURIComponent(noteId)}/links/${encodeURIComponent(sessionId)}`);
  }

  // --- agent memory ---
  async projectMemories(projectId: string, opts: { q?: string; type?: MemoryType; includeInvalid?: boolean } = {}): Promise<{ memories: Memory[]; mode: string }> {
    const qs = new URLSearchParams();
    if (opts.q) qs.set("q", opts.q);
    if (opts.type) qs.set("type", opts.type);
    if (opts.includeInvalid) qs.set("include_invalid", "1");
    const query = qs.toString();
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/memories${query ? `?${query}` : ""}`);
  }
  async projectMemoryGraph(projectId: string, opts: { includeInvalid?: boolean; k?: number; min?: number } = {}): Promise<MemoryGraph> {
    const qs = new URLSearchParams();
    if (opts.includeInvalid) qs.set("include_invalid", "1");
    if (opts.k !== undefined) qs.set("k", String(opts.k));
    if (opts.min !== undefined) qs.set("min", String(opts.min));
    const query = qs.toString();
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/memories/graph${query ? `?${query}` : ""}`);
  }
  async createMemory(projectId: string, input: MemoryInput & { text: string }): Promise<Memory> {
    return this.call<Memory>("POST", `/v1/projects/${encodeURIComponent(projectId)}/memories`, input);
  }
  async updateMemory(id: string, patch: MemoryPatch): Promise<Memory> {
    return this.call<Memory>("PATCH", `/v1/memories/${encodeURIComponent(id)}`, patch);
  }
  async deleteMemory(id: string): Promise<void> {
    await this.call("DELETE", `/v1/memories/${encodeURIComponent(id)}`);
  }
  async memoryEvents(id: string): Promise<MemoryEvent[]> {
    return (await this.call<{ events: MemoryEvent[] }>("GET", `/v1/memories/${encodeURIComponent(id)}/events`)).events;
  }
  memoryStatus(): Promise<MemoryStatus> {
    return this.call<MemoryStatus>("GET", "/v1/memory/status");
  }

  /** Mark/unmark an orchestrator ("orchestrator" | null). User-only; returns the updated summary. */
  async setSessionRole(sessionId: string, role: string | null): Promise<SessionSummary> {
    return this.call<SessionSummary>("PATCH", `/v1/sessions/${encodeURIComponent(sessionId)}/role`, { role });
  }

  // --- agent links ---

  /** Wires of one project (project UUID, or "none" for sessions outside a registered project). */
  async projectLinks(projectId: string): Promise<AgentLink[]> {
    return (await this.call<{ links: AgentLink[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/links`)).links;
  }

  /** Manual wire (idempotent). */
  async createLink(fromSessionId: string, toSessionId: string): Promise<AgentLink> {
    return this.call<AgentLink>("POST", "/v1/links", { fromSessionId, toSessionId });
  }

  // --- agent <-> Browser node wires ---

  /** Wires between agents and Browser nodes of one project ("none" for sessions outside a registered project). */
  async browserLinks(projectId: string): Promise<BrowserLink[]> {
    return (await this.call<{ links: BrowserLink[] }>("GET", `/v1/browser/links?project=${encodeURIComponent(projectId)}`)).links;
  }
  /** Idempotent. An agent may be linked to several nodes; `replacedNode` is always null (older runtimes moved the agent). */
  async linkBrowser(nodeId: string, sessionId: string): Promise<{ link: BrowserLink; replacedNode: string | null }> {
    return this.call("POST", "/v1/browser/links", { nodeId, sessionId });
  }
  async unlinkBrowser(nodeId: string, sessionId: string): Promise<void> {
    await this.call("DELETE", `/v1/browser/links/${encodeURIComponent(nodeId)}/${encodeURIComponent(sessionId)}`);
  }
  /** Registers a Browser node on a project (idempotent). Rejects with status 409 when another project owns that node id. */
  async claimBrowserNode(nodeId: string, projectId: string): Promise<void> {
    await this.call("POST", "/v1/browser/nodes", { nodeId, projectId });
  }
  /** A node was closed: drop all its wires. */
  async removeBrowserNode(nodeId: string): Promise<void> {
    await this.call("DELETE", `/v1/browser/links/${encodeURIComponent(nodeId)}`);
  }

  async deleteLink(linkId: string): Promise<void> {
    await this.call("DELETE", `/v1/links/${encodeURIComponent(linkId)}`);
  }

  /** Recent agent-to-agent messages of a project, oldest first (server keeps ~200 in memory). */
  async projectEvents(projectId: string, limit = 50): Promise<AgentMessageEvent[]> {
    return (await this.call<{ events: AgentMessageEvent[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/events?limit=${limit}`)).events;
  }

  /** Port requests agents are waiting on (re-fetched after a reconnect). */
  portRequests = async () => (await this.call<{ requests: PortRequest[] }>("GET", "/v1/port-requests", undefined, { timeoutMs: LIST_TIMEOUT_MS })).requests;

  /** Answer a port request. Rejects (404) once the runtime has expired or cancelled it. */
  resolvePortRequest = (id: string, body: { decision: "allow" | "deny" } | { decision: "error"; message: string }) =>
    this.call<{ status: string }>("POST", `/v1/port-requests/${encodeURIComponent(id)}/resolve`, body);

  /** Approvals agents are waiting on (re-fetched after a reconnect). */
  approvals = async () => (await this.call<{ approvals: ApprovalRequest[] }>("GET", "/v1/approvals", undefined, { timeoutMs: LIST_TIMEOUT_MS })).approvals;

  /** The user's decision on an approval. Only the signed-in user can do this; rejects once it expired. */
  resolveApproval = (id: string, decision: "allow" | "deny") =>
    this.call<{ status: string }>("POST", `/v1/approvals/${encodeURIComponent(id)}/resolve`, { decision });

  /** Durable, time-limited standing approvals owned by the signed-in user (active first, then recent ended). */
  standingApprovals = async (): Promise<StandingApprovalView[]> =>
    (await this.call<{ standingApprovals: StandingApprovalView[] }>("GET", "/v1/standing-approvals")).standingApprovals;

  createStandingApproval = async (input: CreateStandingApprovalInput): Promise<StandingApprovalView> =>
    (await this.call<{ standingApproval: StandingApprovalView }>("POST", "/v1/standing-approvals", input)).standingApproval;

  revokeStandingApproval = async (id: string): Promise<StandingApprovalView> =>
    (await this.call<{ standingApproval: StandingApprovalView }>("POST", `/v1/standing-approvals/${encodeURIComponent(id)}/revoke`, {})).standingApproval;

  standingApprovalUses = async (id: string): Promise<StandingApprovalUse[]> =>
    (await this.call<{ uses: StandingApprovalUse[] }>("GET", `/v1/standing-approvals/${encodeURIComponent(id)}/uses`)).uses;

  decisions = async () => (await this.call<{ decisions: DecisionView[] }>("GET", "/v1/decisions", undefined, { timeoutMs: LIST_TIMEOUT_MS })).decisions;
  inbox = async (query: { limit?: number; before?: string } = {}) => {
    const params = new URLSearchParams(); if (query.limit) params.set('limit', String(query.limit)); if (query.before) params.set('before', query.before);
    return (await this.call<{ items: import('@/lib/runtime/types').InboxItem[] }>('GET', `/v1/inbox${params.size ? `?${params}` : ''}`)).items;
  };
  inboxRead = (ids: string[]) => this.call<{ok:true}>('POST', '/v1/inbox/read', { ids });
  inboxReadAll = () => this.call<{ok:true}>('POST', '/v1/inbox/read-all', {});
  agentInboxMessages = async (sessionId: string, query: { limit?: number; before?: string } = {}) => {
    const params = new URLSearchParams(); if (query.limit) params.set('limit', String(query.limit)); if (query.before) params.set('before', query.before);
    return this.call<{ provider: string | null; messages: Array<{ id: string; kind: string; eventKind: string | null; body: string; status: string | null; direction: 'user' | 'agent' | null; createdAt: string; data: Record<string, unknown> | null }> }>('GET', `/v1/inbox/agents/${encodeURIComponent(sessionId)}/messages${params.size ? `?${params}` : ''}`);
  };
  /** What the agent's own CLI recorded. `since` is the stamp of the last answer: an unchanged record is not sent again. */
  agentTranscript = (sessionId: string, query: { since?: string | null; depth?: number } = {}) => {
    const params = new URLSearchParams({ depth: String(query.depth ?? 1) }); if (query.since) params.set("since", query.since);
    return this.call<import("@/components/inbox/transcript-model").TranscriptAnswer>("GET", `/v1/inbox/agents/${encodeURIComponent(sessionId)}/transcript?${params}`);
  };
  recordAgentInboxMessage = (sessionId: string, text: string) => this.call<{ message: { id: string; createdAt: string } }>('POST', `/v1/inbox/agents/${encodeURIComponent(sessionId)}/messages`, { text });
  resolveDecision = (id: string, answers: DecisionAnswer[]) => this.call<{ status: string }>("POST", `/v1/decisions/${encodeURIComponent(id)}/resolve`, { answers });
  decisionTerminal = (id: string) => this.call<{ status: string }>("POST", `/v1/decisions/${encodeURIComponent(id)}/terminal`, {});

  /** Notification Center (docs/design/notifications.md). The list body is assumed to be { notifications }. */
  notifications = async (query: { limit?: number } = {}) =>
    (await this.call<{ notifications: import("@/lib/notifications").AppNotification[] }>("GET", `/v1/notifications${query.limit ? `?limit=${query.limit}` : ""}`)).notifications;
  markNotificationsRead = (ids: string[] | "all") => this.call<unknown>("POST", "/v1/notifications/read", { ids });
  clearNotifications = (ids: string[] | "all") => this.call<unknown>("POST", "/v1/notifications/clear", { ids });
  /** An action button of a plugin notification: the runtime runs that plugin's own route as this user. */
  /** The audio attachment of a plugin notification (a voice note). The endpoint needs the bearer token, which an <audio src> cannot send: fetch it as a Blob. */
  async notificationAudio(id: string): Promise<Blob> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = "Bearer " + this.token;
    let response: Response;
    try { response = await fetch(`${this.baseUrl}/v1/notifications/${encodeURIComponent(id)}/audio`, { headers }); }
    catch { throw new RuntimeError(0, "network", "Runtime unreachable"); }
    if (!response.ok) {
      if (response.status === 401 && this.token) this.onUnauthorized?.();
      const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      throw new RuntimeError(response.status, payload?.error?.code ?? "http_" + response.status, payload?.error?.message ?? "Could not load the audio");
    }
    return response.blob();
  }
  /** The user started listening: the plugin may tell the sender (a played receipt). */
  notificationAudioPlayed = (id: string) => this.call<{ ok: boolean }>("POST", `/v1/notifications/${encodeURIComponent(id)}/audio/played`, {});
  notificationAction = (id: string, actionId: string, input?: string) => this.call<{ ok: boolean; result?: unknown }>("POST", `/v1/notifications/${encodeURIComponent(id)}/action`, { actionId, ...(input !== undefined ? { input } : {}) });

  // --- agy swarm mirror (virtual agents); older runtimes answer 404 ---
  virtualAgents = async (projectId: string) =>
    (await this.call<{ agents: import("./types").VirtualAgent[] }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/virtual-agents`)).agents;
  virtualAgentTranscript = (vid: string, since = 0, limit = 40) =>
    this.call<{ steps: import("./types").VirtualAgentStep[]; next: number | null }>("GET", `/v1/virtual-agents/${encodeURIComponent(vid)}/transcript?since=${since}&limit=${limit}`);
  messageVirtualAgent = (vid: string, text: string) =>
    this.call<unknown>("POST", `/v1/virtual-agents/${encodeURIComponent(vid)}/message`, { text });

  /** WebSocket of live AgentMessageEvent JSON frames for all of the user's sessions. */
  eventsUrl(): string {
    const url = new URL(this.baseUrl + "/v1/events");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (this.token) url.searchParams.set("token", this.token);
    return url.toString();
  }

  // --- GitHub device flow ---

  githubStart = () => this.call<DeviceFlow>("POST", "/v1/github/device/start", {});
  githubPoll = (flowId: string) => this.call<DevicePoll>("POST", "/v1/github/device/poll", { flowId });

  githubRepos = (q: string, page: number) =>
    this.call<GithubRepoPage>("GET", `/v1/github/repos?q=${encodeURIComponent(q)}&page=${page}`);

  async githubDisconnect(): Promise<void> {
    await this.call("DELETE", "/v1/github");
  }

  // --- AG-UI access tokens ---

  agUiTokens = async (): Promise<AgUiToken[]> =>
    (await this.call<{ tokens: AgUiToken[] }>("GET", "/v1/ag-ui/tokens")).tokens;

  createAgUiToken = (input: CreateAgUiTokenInput): Promise<CreateAgUiTokenResult> =>
    this.call<CreateAgUiTokenResult>("POST", "/v1/ag-ui/tokens", input);

  async revokeAgUiToken(id: string): Promise<void> {
    await this.call("DELETE", `/v1/ag-ui/tokens/${encodeURIComponent(id)}`);
  }

  agUiAgentEndpointUrl(agentId: string): string {
    return agUiAgentEndpointUrl(this.baseUrl, agentId);
  }

  /** Downloads the floq-acp.mjs OpenBot bridge script from the runtime. */
  async agUiAcpScript(): Promise<Blob> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = "Bearer " + this.token;
    if (this.organizationId) headers["X-Floq-Organization"] = this.organizationId;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/ag-ui/floq-acp.mjs`, { headers });
    } catch {
      throw new RuntimeError(0, "network", "Runtime unreachable");
    }
    if (!response.ok) {
      if (response.status === 401 && this.token) this.onUnauthorized?.();
      const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string }; message?: string } | null;
      throw new RuntimeError(
        response.status,
        payload?.error?.code ?? "http_" + response.status,
        payload?.error?.message ?? payload?.message ?? "Could not download floq-acp.mjs",
      );
    }
    return response.blob();
  }

  // --- Floq Channels ---

  channels = async (projectId?: string | null): Promise<Channel[]> =>
    (await this.call<{ channels: Channel[] }>("GET", `/v1/channels${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`)).channels;

  /** The group chat of a project and everyone in it. Needs the capability "project-group". */
  projectGroup = async (projectId: string): Promise<ProjectGroup> =>
    (await this.call<{ group: ProjectGroup }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/group`)).group;

  createChannel = async (input: CreateChannelInput): Promise<Channel> =>
    (await this.call<{ channel: Channel }>("POST", "/v1/channels", {
      name: input.name,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      memberIds: input.memberIds,
      ownerId: input.ownerId,
    })).channel;

  updateChannel = async (id: string, patch: UpdateChannelInput): Promise<Channel> =>
    (await this.call<{ channel: Channel }>("PATCH", `/v1/channels/${encodeURIComponent(id)}`, patch)).channel;

  channelMessages = (id: string, options: { after?: number; limit?: number; threadId?: string } = {}): Promise<ChannelMessagesResult> => {
    const params = new URLSearchParams();
    if (options.threadId) params.set("threadId", options.threadId);
    if (options.after !== undefined) params.set("after", String(options.after));
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    const qs = params.toString();
    return this.call<ChannelMessagesResult>("GET", `/v1/channels/${encodeURIComponent(id)}/messages${qs ? `?${qs}` : ""}`);
  };

  sendChannelMessage = async (id: string, body: string, threadId?: string | null): Promise<ChannelMessage> =>
    (await this.call<{ message: ChannelMessage }>("POST", `/v1/channels/${encodeURIComponent(id)}/messages`, { body, ...(threadId ? { threadId } : {}) })).message;

  /** Adds the user's reaction. Resolves the updated message when the runtime sends it. */
  addChannelReaction = async (id: string, messageId: string, emoji: string): Promise<ChannelMessage | null> =>
    (await this.call<{ message?: ChannelMessage }>("POST", `/v1/channels/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }))?.message ?? null;

  removeChannelReaction = async (id: string, messageId: string, emoji: string): Promise<ChannelMessage | null> =>
    (await this.call<{ message?: ChannelMessage }>("DELETE", `/v1/channels/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }))?.message ?? null;

  channelThreads = async (id: string, status?: ThreadStatus): Promise<ChannelThreadInfo[]> =>
    (await this.call<{ threads: ChannelThreadInfo[] }>("GET", `/v1/channels/${encodeURIComponent(id)}/threads${status ? `?status=${status}` : ""}`)).threads;

  /** Threads across the project's channels (the "All threads" board). */
  projectThreads = async (options: { projectId?: string | null; status?: ThreadStatus; assignee?: string } = {}): Promise<ChannelThreadInfo[]> => {
    const params = new URLSearchParams();
    if (options.projectId) params.set("projectId", options.projectId);
    if (options.status) params.set("status", options.status);
    if (options.assignee) params.set("assignee", options.assignee);
    const qs = params.toString();
    return (await this.call<{ threads: ChannelThreadInfo[] }>("GET", `/v1/threads${qs ? `?${qs}` : ""}`)).threads;
  };

  createThread = async (id: string, input: CreateThreadInput): Promise<ChannelThreadInfo> =>
    (await this.call<{ thread: ChannelThreadInfo }>("POST", `/v1/channels/${encodeURIComponent(id)}/threads`, input)).thread;

  updateThread = async (id: string, threadId: string, patch: UpdateThreadInput): Promise<ChannelThreadInfo> =>
    (await this.call<{ thread: ChannelThreadInfo }>("PATCH", `/v1/channels/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}`, patch)).thread;

  channelRoutines = async (id: string): Promise<ChannelRoutine[]> =>
    (await this.call<{ routines: ChannelRoutine[] }>("GET", `/v1/channels/${encodeURIComponent(id)}/routines`)).routines;

  createRoutine = async (id: string, input: RoutineInput): Promise<ChannelRoutine> =>
    (await this.call<{ routine: ChannelRoutine }>("POST", `/v1/channels/${encodeURIComponent(id)}/routines`, input)).routine;

  updateRoutine = async (id: string, routineId: string, patch: Partial<RoutineInput>): Promise<ChannelRoutine> =>
    (await this.call<{ routine: ChannelRoutine }>("PATCH", `/v1/channels/${encodeURIComponent(id)}/routines/${encodeURIComponent(routineId)}`, patch)).routine;

  deleteRoutine = async (id: string, routineId: string): Promise<void> => {
    await this.call("DELETE", `/v1/channels/${encodeURIComponent(id)}/routines/${encodeURIComponent(routineId)}`);
  };

  /** Next runs for a schedule, computed by the scheduler's own math. */
  previewRoutineSchedule = async (id: string, schedule: Schedule, catchUp?: CatchUp): Promise<string[]> =>
    (await this.call<{ upcoming: string[] }>("POST", `/v1/channels/${encodeURIComponent(id)}/routines/preview`, { schedule, ...(catchUp ? { catchUp } : {}) })).upcoming;

  /** Runs the routine now: creates its thread and routes it. */
  runRoutine = async (id: string, routineId: string): Promise<ChannelThreadInfo | null> =>
    (await this.call<{ thread?: ChannelThreadInfo }>("POST", `/v1/channels/${encodeURIComponent(id)}/routines/${encodeURIComponent(routineId)}/run`, {}))?.thread ?? null;

  stopChannel = async (id: string): Promise<void> => {
    await this.call("POST", `/v1/channels/${encodeURIComponent(id)}/stop`, {});
  };
}
