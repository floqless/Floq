import { dirname, join } from "node:path";
import { createAuth, migrateAuth } from "./auth.js";
import { loadConfig } from "./config.js";
import { warmProviderVersions } from "./providers.js";
import { ClaudeOAuth } from "./claudeOauth.js";
import { UsageService } from "./usage.js";
import { ClaudeConnectors, apiKeyReachesSessions } from "./claudeConnectors.js";
import { accountUsable, codexChainOf, FallbackService, type FallbackHost, type FallbackOverride, type FallbackState } from "./fallback.js";
import { CodexAccountFallback } from "./codexAccountFallback.js";
import { NEAR_FULL_PERCENT } from "./limitText.js";
import { buildHandoff, parseClaudeContext } from "./handoff.js";
import { ClaudeAccounts } from "./claudeAccounts.js";
import { AgyAccounts } from "./agyAccounts.js";
import { CredentialBroker } from "./credentials.js";
import { createPool, migrateApp } from "./db.js";
import { conflict } from "./errors.js";
import { GithubLinker } from "./github.js";
import { configureLogger, log } from "./logger.js";
import { SessionManager } from "./manager.js";
import { createShardDriver, safeRelative } from "./shard.js";
import { ShardService } from "./shards.js";
import { createRuntimeServer } from "./server.js";
import { ensureDesktopOwner } from "./desktopOwner.js";
import { assertUsersMatchMode, ensureLocalOwner, readLocalSecret } from "./localMode.js";
import { Notifications } from "./notifications.js";
import { MOUNT_RECOVERY_NOTICE, RestartStormGuard, recoverFromMountDeath } from "./mountWatch.js";
import { SetupToken } from "./setupToken.js";
import { SettingsStore } from "./settings.js";
import { AgentLinks } from "./links.js";
import { CanvasNotes } from "./notes.js";
import { MemoryService } from "./memories.js";
import { startMemoryImport } from "./memoryImport.js";
import { createEmbedder } from "./embeddings.js";
import { WiredContext } from "./wiredContext.js";
import { Orchestrator } from "./orchestrator.js";
import { SubagentService } from "./subagents.js";
import { Vault } from "./vault.js";
import { SkillsService } from "./skills.js";
import { GitReview } from "./gitReview.js";
import { Artifacts } from "./artifacts.js";
import { WorkspaceFiles } from "./workspaceFiles.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { TasksService } from "./tasks.js";
import { ProjectTasks } from "./projectTasks.js";
import { Automations } from "./automations.js";
import { TaskScheduler } from "./taskScheduler.js";
import { Channels } from "./channels.js";
import { ChannelThreads } from "./channelThreads.js";
import { ChannelRoutines } from "./channelRoutines.js";
import { StorageSense } from "./storageSense/service.js";
import { measureUsage } from "./storageSense/usage.js";
import { topFolders } from "./storageSense/folders.js";
import { PluginHost, publicBaseFrom } from "./plugins/host.js";
import { BUILTIN_PLUGINS } from "./plugins/index.js";
import { ModelRouting } from "./modelRouting/service.js";
import { removeOwnedPluginSkill } from "./plugins/skillOwnership.js";
import { CatalogClient } from "./plugins/catalog.js";
import { loadInstalledPackages, pluginDirFromEnv } from "./plugins/installed.js";
import { PluginInstaller } from "./plugins/installer.js";
import { BrowserService } from "./browser.js";
import { BrowserMcpService } from "./browserMcp.js";
import { EgressHub } from "./browserEgress.js";
import { BrowserLinks } from "./browserLinks.js";
import { FLOQ_BROWSER_MCP_SPEC } from "./mcpConfig.js";
import { sha256Hex } from "./plugins/package.js";
import { resolveTimeZone } from "./timezone.js";

process.on("uncaughtException", (error) => log.error("process.uncaught", { error: error instanceof Error ? error.message : String(error) }));
process.on("unhandledRejection", (reason) => log.error("process.unhandled_rejection", { error: reason instanceof Error ? reason.message : String(reason) }));

/** A refused configuration must exit non-zero: the handlers above would only log it and let the process end with 0. */
function refuseStart(error: unknown): never {
  log.error("runtime.start_refused", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}

const config = (() => {
  try {
    const loaded = loadConfig();
    // Local mode without its secret stops here, before anything is touched.
    if (loaded.localMode) readLocalSecret(loaded.localMode.secretFile);
    return loaded;
  } catch (error) {
    return refuseStart(error);
  }
})();
// One server zone for the process too: Date's local zone, logs and the agents' TZ (providers.ts) all agree.
const serverZone = resolveTimeZone();
process.env.TZ = serverZone.zone;
log.info("runtime.timezone", { zone: serverZone.zone, source: serverZone.source });
configureLogger(config);

const pool = createPool(config);
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
const auth = createAuth(config, pool);
await migrateAuth(auth);
await assertUsersMatchMode(pool, Boolean(config.localMode)).catch(refuseStart);
await migrateApp(pool);
if (config.localMode) await ensureLocalOwner(pool);
if (config.desktopOwner) await ensureDesktopOwner(auth, pool, config.desktopOwner);

// First-run admin claim needs a one-time token: printed once here, only its hash is stored.
const setupToken = new SetupToken(pool);
const issuedSetupToken = await setupToken.issueIfNeeded(config.bootstrapAdminEmail);
if (issuedSetupToken) {
  process.stdout.write(
    `\n=== FLOQ SETUP TOKEN ===\nEnter this token in the app to create the administrator for ${config.bootstrapAdminEmail}.\nIt is shown once, works once, and a new one is issued on restart while setup is unclaimed:\n\n  ${issuedSetupToken}\n\n========================\n\n`,
  );
}

const settings = new SettingsStore(pool, config);
const github = new GithubLinker(config, settings);
const shards = new ShardService(pool, config, createShardDriver(config));
await shards.reconcile();
// FLOQ_NETNS startup probe (no-op unless the flag is set). Deliberately AFTER reconcile(): reconcile unmounts every shard
// left over from a previous run, so no sandbox can still be inside a namespace when init() removes the stale ones.
await shards.driver.init?.();
const vault = new Vault(pool, config);
const manager = new SessionManager(config, pool, shards, vault);
const skills = new SkillsService(config, shards, pool, (userId, operation) => manager.withUserShardActivity(userId, operation));
// Agent browser: one sandboxed Chromium daemon per user (docs/design/agent-browser.md). The floq-browser MCP entry follows the user's toggle.
const browser = new BrowserService(shards, settings, { sync: (userId, desired) => skills.syncReservedMcp(userId, FLOQ_BROWSER_MCP_SPEC, desired) }, config.browser, (userId) => manager.inNetns(userId));
const browserMcp = new BrowserMcpService(shards, browser, undefined, async (userId, agentSessionId) => {
  const handle = shards.awakeHandle(userId);
  if (!handle) return null;
  const result = await pool.query("SELECT COALESCE(project_cwd, cwd) AS root FROM agent_sessions WHERE id = $1 AND user_id = $2", [agentSessionId, userId]);
  const root = result.rows[0]?.root;
  if (typeof root !== "string") return null;
  try { return join(shards.driver.homePath(handle), safeRelative(root)); } catch { return null; }
});
manager.browserMcp = browserMcp;
browser.egress = new EgressHub({ onChange: (userId, rttOnly) => browser.onEgressChange(userId, rttOnly) });
manager.settings = settings;
manager.attachBrowser(browser);
shards.onWake = (userId) => { manager.noteShardAwake(userId); void browser.syncMcpQuietly(userId); };
const credentials = new CredentialBroker(pool, config);
manager.credentials = credentials;
credentials.onChange = (userId, provider, data, accountId) => {
  if (provider === "codex") usage.invalidateCodexAccount(userId, accountId ?? "primary");
  void manager.distribute(userId, provider, data, accountId).catch(() => undefined);
};
credentials.onReplace = (userId, provider, accountId) => {
  if (provider === "codex") usage.invalidateCodexAccount(userId, accountId ?? "primary");
};
const claudeOauth = new ClaudeOAuth(config, credentials);
const claudeConnectors = new ClaudeConnectors({ credentials, apiKeyInEnv: () => apiKeyReachesSessions(config) });
claudeOauth.onConnected = (userId, data) => { claudeConnectors.invalidate(userId); void manager.distribute(userId, "claude", data).catch(() => undefined); };
credentials.start();
const usage = new UsageService(credentials);
// Extra Claude logins: the active one stays in provider_credentials, the others are reserves (see claudeAccounts.ts).
const claudeAccounts = new ClaudeAccounts(pool, config, credentials, { fetchUsage: (data) => usage.claudeWindowsOf(data) });
claudeAccounts.onActiveChanged = (userId, data) => { usage.invalidate(userId, "claude"); claudeConnectors.invalidate(userId); void manager.distribute(userId, "claude", data).catch(() => undefined); };
claudeOauth.accounts = claudeAccounts;
claudeAccounts.beforeSwitch = (userId) => manager.syncClaudeNow(userId);
claudeAccounts.onReset = (userId) => void fallback.accountChangedByUser(userId).catch(() => undefined);
manager.accounts = claudeAccounts;
manager.agyAccounts = new AgyAccounts(pool, config);
claudeAccounts.start();
// Claude usage-limit fallback: lower model or pause at a limit block, and back again when the window resets.
const fallbackHost: FallbackHost = {
  readTranscript: (id, userId) => manager.readTranscriptText(id, userId),
  launchSlot: (id) => manager.launchSlot(id),
  isLive: (id, userId) => Boolean(manager.findLive(id, userId)?.isAlive),
  quietMs: (id) => manager.outputQuietMs(id),
  isIdle: (id, userId) => manager.readAgentTurn(id, userId)?.status !== "working",
  queueNotice: (id, text) => manager.queueBootNotice(id, text),
  dropNotice: (id) => manager.dropBootNotice(id),
  transcriptStamp: (id, userId) => manager.transcriptStamp(id, userId),
  restart: async (userId, id) => { await manager.restartSelf(userId, await settings.profile(userId), id); },
  sleep: (id, reason) => manager.sleepSession(id, reason, { resumeOnBoot: false }),
  notifyParent: async (userId, parentId, text) => { await manager.typeNotice(userId, parentId, text); },
  buildHandoff: async ({ userId, id, direction, from, back, n, reason, previousHandoff }) => {
    const found = (await pool.query("SELECT title, cwd, role, parent_session_id FROM agent_sessions WHERE id = $1 AND user_id = $2", [id, userId])).rows[0] as { title: string; cwd: string; role: string | null; parent_session_id: string | null } | undefined;
    const git = await gitReview.changes(userId, id).then((c) => ({ branch: c.branch, changes: c.changes.map((x) => ({ status: x.status, path: x.path })), truncated: c.truncated })).catch(() => null);
    const context = from === "claude"
      ? parseClaudeContext(manager.readTranscriptHeadText(id, userId, 256 * 1024) ?? "", manager.readTranscriptText(id, userId) ?? "")
      : { firstPrompt: null, lastPrompts: [], lastReply: null, todos: [] };
    // Non-Claude sources are summarised from their transcript (none for OpenCode/Antigravity: the file then lists the checkout only).
    const summary = from !== "claude" && !back ? await manager.conversationSummary(userId, id).catch(() => null) : null;
    const text = buildHandoff({
      from, back, summary, direction, title: found?.title ?? "Agent", cwd: found?.cwd ?? "", role: found?.role ?? null, parentSessionId: found?.parent_session_id ?? null,
      reason, context, git, transcriptPath: from === "claude" && !back ? manager.transcriptSandboxPath(id, userId) : null,
      codexReply: back || from !== "claude" ? manager.readAgentTurn(id, userId)?.reply ?? null : null, previousHandoff,
    });
    return manager.writeHandoffFile(userId, `${id}-${n}.md`, text);
  },
  switchProvider: async (userId, id, to, options) => {
    const live = options?.guardIdle ? manager.findLive(id, userId) : undefined;
    if (options?.guardIdle && live?.isAlive && (manager.readAgentTurn(id, userId)?.status === "working" || manager.outputQuietMs(id) < 20_000)) {
      throw conflict("Agent became busy before swap-back.", "session_busy");
    }
    await manager.switchProvider(userId, await settings.profile(userId), id, to, live?.isAlive ? { session: live, lastInputAt: live.lastInputAt } : undefined);
  },
  resume: async (userId, id) => { await manager.resume(userId, await settings.profile(userId), id, { strict: true }); },
};
const fallback = new FallbackService(pool, fallbackHost, (userId) => settings.usageFallback(userId));
fallback.codex = {
  usable: async (userId) => { if (!(await manager.providerConnected(userId, "codex"))) return false; const u = (await usage.get(userId)).codex; return Boolean(u?.connected) && (u?.windows.length ?? 0) > 0 && (u?.windows ?? []).every((w) => w.usedPercent < 100); },
  defaultModel: async (userId) => (await manager.codexModels(userId))[0]?.id ?? null,
};
fallback.accounts = claudeAccounts;
/** A Claude destination needs a login whose usage is readable and has room (never a guess: it can be billed). */
const claudeHasRoom = async (userId: string) => {
  const claude = (await usage.get(userId)).claude;
  return Boolean(claude?.connected && !claude.error && claude.windows.length && accountUsable(claude.windows, "five_hour"));
};
fallback.destinations = {
  ready: async (userId, provider, model) => (provider === "claude" && !(await claudeHasRoom(userId)) ? null : manager.fallbackDestination(userId, provider, model)),
};
fallback.codexOrigin = { hasRoom: (userId, accountId) => usage.codexAccountHasRoom(userId, accountId) };
fallback.usage = {
  claudeBlocked: async (userId) => {
    const windows = (await usage.get(userId)).claude?.windows ?? [];
    const full = windows.filter((w) => w.id !== "extra_usage" && w.usedPercent >= NEAR_FULL_PERCENT && w.resetsAt && Date.parse(w.resetsAt) > Date.now());
    full.sort((a, b) => Date.parse(b.resetsAt!) - Date.parse(a.resetsAt!));
    return full[0] ? { window: full[0].id, resetsAt: full[0].resetsAt! } : null;
  },
  claudeWindow: async (userId, windowId) => {
    const claude = (await usage.get(userId)).claude;
    const w = claude?.windows.find((x) => x.id === windowId);
    // A value served with an error is the last good one (usage API failing or rate-limited): never proof that a limit was lifted.
    return w ? { ...w, fresh: !claude?.error } : null;
  } };
manager.fallback = fallback;
manager.codexAccountFallback = new CodexAccountFallback({
  readTranscript: (session, stamp) => manager.readCodexFallbackTranscript(session, stamp),
  settings: (session) => settings.usageFallback(session.userId),
  context: async (session) => {
    const row = (await pool.query("SELECT model, title, parent_session_id, provider_session_id, fallback_state, fallback_override FROM agent_sessions WHERE id = $1 AND user_id = $2", [session.id, session.userId])).rows[0] as
      { model: string | null; title: string; parent_session_id: string | null; provider_session_id: string | null; fallback_state: FallbackState | null; fallback_override: { mode?: FallbackOverride } | null } | undefined;
    return row ? { state: row.fallback_state, model: row.model, title: row.title, parentId: row.parent_session_id, conversationId: row.provider_session_id, override: row.fallback_override?.mode ?? "default" } : null;
  },
  record: (session, state) => fallback.recordSwap(session.id, session.userId, state),
  resetsAt: async (userId, accountId) => (await usage.codexAccountResetsAt(userId, accountId)),
  switchModel: async (session, model, expectedLastInputAt) => manager.switchCodexAccountForFallback(
    session.userId, await settings.profile(session.userId), session.id,
    { codexAccountId: session.codexAccountId ?? "primary", fromCodexAccountId: session.codexAccountId ?? "primary", fromLaunch: session, expectedLastInputAt, model },
  ),
  destination: async (userId, kind, model) => fallback.destinations!.ready(userId, kind, model),
  handoff: async (session, kind, n, previous) => fallbackHost.buildHandoff({ userId: session.userId, id: session.id, direction: `to-${kind}`, from: "codex", back: false, n, reason: { window: "Codex usage limit", resetsAt: null }, previousHandoff: previous }),
  switchProvider: async (session, to, expectedLastInputAt) => { await manager.switchProvider(session.userId, await settings.profile(session.userId), session.id, to, { session, lastInputAt: expectedLastInputAt }); },
  resume: async (session) => {
    await manager.resume(session.userId, await settings.profile(session.userId), session.id, { strict: true });
    return manager.getLive(session.id, session.userId);
  },
  notifyParent: async (userId, parentId, text) => { await manager.typeNotice(userId, parentId, text); },
  listAccounts: (userId) => credentials.listCodexAccounts(userId),
  hasRoom: (userId, accountId) => usage.codexAccountHasRoom(userId, accountId),
  switchAccount: async (session, from, to, expectedLastInputAt) => manager.switchCodexAccountForFallback(
    session.userId, await settings.profile(session.userId), session.id,
    { codexAccountId: to, fromCodexAccountId: from, fromLaunch: session, expectedLastInputAt },
  ),
  proceed: (session, failure) => manager.proceedAfterCodexFallback(session, failure),
  exhausted: async (session, text) => { await notifications.create(session.userId, { title: "Codex agent stopped at its usage limit", body: text, level: "warning", category: "system" }); },
});
/** New Codex sessions without an explicit account start on a login with room: the recruiter's account, else the chain's first. */
manager.codexAccountRoom = {
  hasRoom: (userId, accountId) => usage.codexAccountHasRoom(userId, accountId),
  chain: async (userId) => {
    const step = codexChainOf(await settings.usageFallback(userId)).find((entry) => entry.kind === "account");
    if (!step?.enabled) return [];
    const accounts = await credentials.listCodexAccounts(userId).catch(() => []);
    const connected = accounts.filter((entry) => entry.state === "connected").map((entry) => entry.id);
    return [...step.slots, ...connected.filter((id) => !step.slots.includes(id) && !step.excluded?.includes(id))];
  },
};
void fallback.start().catch((error) => log.error("fallback.start_failed", { error: error instanceof Error ? error.message.slice(0, 160) : "unknown" }));
const agentLinks = new AgentLinks(pool);
const browserLinks = new BrowserLinks(pool);
browser.links = browserLinks;
const canvasNotes = new CanvasNotes(pool);
const wired = new WiredContext(pool);
wired.browserEnabled = async (userId) => browser.capability() === "available" && (await settings.agentBrowser(userId));
manager.wired = wired;
// A provider switch changes what "agent X (claude/codex)" means in the wired block of every agent linked to it: re-sync those and tell the running ones.
manager.onProviderSwitched = (userId, sessionId) => {
  void (async () => {
    for (const id of await agentLinks.linkedSessionIds(userId, sessionId)) {
      const r = await wired.sync(userId, id);
      if (r.added.length || r.removed.length || r.updated.length) await manager.notifyWired(userId, id, r.added, r.removed, r.block, r.updated);
    }
  })().catch(() => undefined);
};
// Agent memory is on only when FLOQ_REDIS_URL is set. It connects in the background and never delays boot.
const memories = new MemoryService(pool, { url: config.redisUrl ?? undefined, embedder: createEmbedder({ ...process.env, FLOQ_EMBEDDINGS: config.embeddings }, { cacheDir: process.env.FLOQ_EMBEDDINGS_CACHE?.trim() || join(dirname(config.shardRoot), "embeddings") }) });
memories.start();
if (memories.enabled()) {
  wired.memories = memories; manager.memories = memories; canvasNotes.memories = memories;
  // First-enable import of legacy kind=memory notes (idempotent, Redis markers, notes untouched).
  const rawCmd = memories.marker;
  startMemoryImport(pool, memories, rawCmd);
}
const orchestrator = new Orchestrator(pool, manager, settings, agentLinks);
const subagents = new SubagentService(pool, orchestrator, manager, settings);
manager.subagents = subagents;
subagents.memoryOn = memories.enabled();
const gitReview = new GitReview(manager, shards);
const workspaceFiles = new WorkspaceFiles(manager, shards);
const artifacts = new Artifacts(manager, shards);
const tasks = new TasksService(prisma);
const plugins: PluginHost = new PluginHost(pool, { plugins: BUILTIN_PLUGINS, encryptionKey: config.encryptionKey, publicUrl: publicBaseFrom(config.publicUrl, config.authUrl) });
// Installed packages (Settings > Plugins > Browse plugins) load next to the built-ins; a broken one is listed as invalid and boot goes on.
const pluginDir = pluginDirFromEnv();
await loadInstalledPackages(pool, plugins, pluginDir, sha256Hex).then((r) => log.info("plugins.installed_loaded", r)).catch((error) => log.error("plugins.installed_load_failed", { error: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
plugins.setInstaller(new PluginInstaller({ pool, host: plugins, catalog: new CatalogClient(), pluginDir }));
plugins.setSkills({
  setPluginSkills: (id, root, names) => skills.setPluginSkills(id, root, names),
  // Plugin skills are copied into the user's own agent home (global scope, both providers): that is where agents load skills from.
  installSkill: async (userId, _name, files) => { for (const provider of ["claude", "codex"] as const) await skills.addSkillPackage(userId, { scope: "global", provider, files }); },
  // Only copies this plugin installed (marker file) are removed; a skill the user already had under that name stays.
  removeSkill: async (userId, name, pluginId) => { await removeOwnedPluginSkill(skills, userId, name, pluginId); },
});
// Before load(): the one-time move of plugin credentials out of the vault needs to read (and clean) the user's MCP configs.
plugins.setSecretMigrationPort({
  vaultReferences: async (userId) => {
    const listed = await skills.listMcp(userId, "global");
    return listed.homeScanned ? listed.servers.map((s) => ({ entry: s.name, secretNames: s.secretNames ?? [] })) : null;
  },
  remove: (userId, name, provider) => skills.removeMcp(userId, { scope: "global", provider, name }),
});
await plugins.load();
const modelRouting = new ModelRouting({ pool, encryptionKey: config.encryptionKey });
manager.modelRouter = modelRouting.router;
manager.typesafeKeys = {
  has: async (userId) => (await modelRouting.view(userId)).keys.JEV_API_KEY,
  get: (userId) => modelRouting.typesafeKey(userId),
  set: async (userId, key) => { await modelRouting.update(userId, { keys: { JEV_API_KEY: key } }); },
};
// A dead gocryptfs mount was remounted: live agent sandboxes still hold the dead mount, so restart them (guarded) and tell the user.
const notifications = new Notifications({ pool });
manager.onDiskSpaceChange((level, body) => {
  const severity = level === "critical" || level === "refuse" ? "error" : level === "warning" ? "warning" : "success";
  void pool.query('SELECT id FROM "user"').then(({ rows }) => Promise.all(rows.map((row: { id: string }) =>
    notifications.create(row.id, { title: "Floq disk space", body, level: severity, category: "system" }).catch((error) => log.warn("disk.space_notification_failed", { userId: row.id, error: error instanceof Error ? error.message.slice(0, 120) : String(error) })),
  ))).catch((error) => log.warn("disk.space_users_failed", { error: error instanceof Error ? error.message.slice(0, 120) : String(error) }));
});
manager.startDiskSpaceMonitor();
const mountStormGuard = new RestartStormGuard();
// Storage Sense (bundled plugin) reaches awake homes only through this narrow host API.
{
  const storageSense = new StorageSense(manager.storageSenseHost());
  const host = manager.storageSenseHost();
  plugins.setStorageSense({
    awakeUserIds: () => host.awakeUserIds(),
    cancel: (userId) => storageSense.cancel(userId),
    run: (userId, config, options) => storageSense.run(userId, config, options),
    freePercent: (userId) => host.freePercent(userId),
    disk: (userId) => host.disk(userId),
    measureUsage: async (userId, budgetMs, onProgress) => { const home = host.homeOf(userId); return home ? measureUsage(home, { budgetMs, onProgress }) : null; },
    topFolders: async (userId, budgetMs) => { const home = host.homeOf(userId); return home ? topFolders(home, { budgetMs }) : null; },
    notify: async (userId, note) => { await notifications.create(userId, { title: note.title, body: note.body, level: note.level, category: "system" }); },
  });
}
shards.onMountRecovered = async (userId) => {
  await recoverFromMountDeath({
    guard: mountStormGuard,
    restartSessions: async (id) => manager.restartLiveSessionsForUser(id, await settings.profile(id), MOUNT_RECOVERY_NOTICE),
    notify: async (id, n) => { await notifications.create(id, { title: n.title, body: n.body, level: n.level, category: "system" }); },
  }, userId);
};
const projectTasks = new ProjectTasks(pool);
const automations = new Automations(pool, projectTasks);
const schedulerChannels = new Channels(pool, manager, orchestrator, async (userId, seat) =>
  (await manager.create(userId, await settings.profile(userId), { botId: seat.botId, projectId: seat.projectId, title: seat.title } as Parameters<typeof manager.create>[2], { orgId: seat.orgId })).id);
const schedulerThreads = new ChannelThreads(pool, schedulerChannels);
const channelRoutines = new ChannelRoutines(pool, schedulerThreads);
const server = createRuntimeServer({ projectTasks, automations, channels: schedulerChannels, channelThreads: schedulerThreads, channelRoutines, notifications, config, setupToken, manager, auth, settings, github, vault, orchestrator, links: agentLinks, notes: canvasNotes, wired, subagents, memories, pool, credentials, claudeOauth, usage, claudeConnectors, fallback, claudeAccounts, skills, gitReview, workspaceFiles, artifacts, tasks, shards, plugins, modelRouting, browser, browserMcp, browserLinks });

// The one synchronous CLI version check happens here, before clients connect; afterwards it only refreshes in the background.
warmProviderVersions(config);
await schedulerChannels.recoverPending().catch((error) => log.warn("channels.pending_recovery_failed", { error: String(error).slice(0, 160) }));
await server.listen();
log.info("runtime.listening", {
  host: config.host,
  port: config.port,
  version: config.version,
  signup: config.allowSignup,
  github: Boolean(config.githubClientId),
});

// Starts that were waiting for memory when the runtime stopped wait again.
void manager.restoreQueue((userId) => settings.profile(userId))
  .catch((error) => log.error("runtime.queue_restore_failed", { error: error instanceof Error ? error.message.slice(0, 200) : String(error) }));

// Continue the work the previous runtime interrupted at shutdown (sessions the user put to sleep are not flagged).
void manager.resumeAfterBoot((userId) => settings.profile(userId))
  .then((r) => log.info("runtime.boot_resume_done", r))
  .catch((error) => log.error("runtime.boot_resume_failed", { error: error instanceof Error ? error.message.slice(0, 200) : String(error) }));

// Channel scheduler: routines create threads and scheduled threads are delivered here; legacy task dispatch is retired.
const taskScheduler = new TaskScheduler(pool, channelRoutines, schedulerThreads, { firstDelayMs: 20_000 });
taskScheduler.start();

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info("runtime.stopping", { signal });
  credentials.stop();
  taskScheduler.stop();
  await plugins.stopAll();
  await browserMcp.shutdown();
  await browser.shutdown();
  browser.egress?.close();
  await manager.shutdown();
  await server.close();
  await pool.end();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void stop("SIGINT"));
process.on("SIGTERM", () => void stop("SIGTERM"));
// The Native engine (native/engine.mjs): Windows has no signal a process can answer, so it asks, and its end is a stop too.
if (process.send) {
  process.on("message", (message) => { if (message === "stop") void stop("engine"); });
  process.on("disconnect", () => void stop("engine ended"));
}
