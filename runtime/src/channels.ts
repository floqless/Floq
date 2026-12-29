import type { LastReply } from "./orchestrator.js";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { stillHere } from "./bots.js";
import { badRequest, HttpError, notFound } from "./errors.js";
import { log } from "./logger.js";

/** In the group of a project a bot is a member with or without a chat there: until it has one, `id` is the bot's own id. */
export type ChannelMember = { id: string; title: string; botId?: string | null; provider?: string };
/** Starts the chat a bot has in the group of a project; returns the session id. */
export type SeatBot = (userId: string, seat: { orgId: string; botId: string; projectId: string; title: string }) => Promise<string>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function resolveChannelMentions(body: string, members: ChannelMember[]): string[] {
  const found = new Set<string>();
  // The longest name first, and what it matched is taken out: "@Nova Two" is not also a word to Nova.
  let left = body;
  for (const title of [...new Set(members.map((m) => m.title))].sort((a, b) => b.length - a.length)) {
    const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rest = left.replace(new RegExp(`@(?:"${escapedTitle}"|${escapedTitle})(?![\\w])`, "gi"), " ");
    if (rest !== left) for (const m of members) if (m.title === title) found.add(m.id);
    left = rest;
  }
  for (const member of members) {
    const escapedId = member.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`@${escapedId}(?![0-9a-f-])`, "i").test(body)) found.add(member.id);
  }
  return members.map((m) => m.id).filter((id) => found.has(id));
}

const EVERYONE = /@(?:everyone|all)(?![\w])/i;
const MAX_EVERYONE = 8;
/** Who gets a message the user wrote in a group: the ones named, else whoever answered last, else the first member. */
export function routeGroupMessage(body: string, members: ChannelMember[], lastSpeaker: string | null): string[] {
  if (EVERYONE.test(body)) {
    const here = members.filter((m) => m.id !== m.botId);
    return (here.length > 1 ? here : members).slice(0, MAX_EVERYONE).map((m) => m.id);
  }
  const named = resolveChannelMentions(body, members);
  if (named.length) return named;
  const next = members.find((m) => m.id === lastSpeaker) ?? members[0];
  return next ? [next.id] : [];
}

/** Thread routing: explicit mentions, then the assignee, then the channel owner. */
export function routeTargets(mentions: string[], members: ChannelMember[], assigneeId: string | null, ownerId: string | null): string[] {
  if (mentions.length) return mentions;
  if (assigneeId && members.some((m) => m.id === assigneeId)) return [assigneeId];
  return ownerId ? [ownerId] : [];
}

export const NO_OWNER_MESSAGE = "Pick an owner or @mention an agent";

export function parseThreadStatus(reply: string): { body: string; status: "done" | "blocked" | null } {
  let status: "done" | "blocked" | null = null;
  const body = reply.split("\n").filter((line) => {
    const m = /^\s*STATUS:\s*(done|blocked)\s*$/i.exec(line);
    if (m) { status = m[1]!.toLowerCase() as "done" | "blocked"; return false; }
    return true;
  }).join("\n").trim();
  return { body, status };
}

export function routeUserMessage(body: string, members: ChannelMember[], ownerId: string): string[] {
  const mentions = resolveChannelMentions(body, members);
  return mentions.length ? mentions : [ownerId];
}

type Orchestrator = {
  deliverSystem(userId: string, sessionId: string, from: { id: string; title: string }, body: string, lead?: string): Promise<"delivered" | "queued">;
  watchChannelTurn(userId: string, sessionId: string, afterPrompts: number, timeoutMs: number, waitForPrompt?: boolean, sent?: { text: string; lead?: string; at: number; from: { id: string; title: string } }): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "exit"; output: string }>;
  lastReply?(userId: string, id: string, seen?: LastReply): Promise<LastReply>;
  toolkitCaller?(userId: string, sessionId: string, requireLead?: boolean): Promise<{ name: string }>;
};
type Manager = {
  readAgentTurn(id: string, userId: string): { prompts: number; status?: string } | null;
  findLive(id: string, userId: string): { isAlive: boolean; interrupt(): void } | undefined;
  isWorking?(id: string, userId: string): boolean;
  sleepForNextProvider?(id: string, userId: string): Promise<void>;
};
const FOLLOW_POLL_MS = 2_000;
/** How long nothing may happen before a turn counts as the last one, and how long an open question is waited for. */
const FOLLOW_QUIET_MS = 60_000;
const FOLLOW_MAX_MS = 6 * 3_600_000;
type ChannelRow = { id: string; user_id: string; project_id: string | null; name: string; owner_session_id: string | null; paused?: boolean; is_default?: boolean; is_group?: boolean; archived_at: Date | string | null; created_at: Date | string; };
export type ThreadRow = { id: string; channel_id: string; title: string; status: string; priority: string; assignee_session_id: string | null; due_at: Date | string | null; run_at: Date | string | null; created_by: string; routine_id: string | null; position: number; created_at: Date | string; updated_at: Date | string; completed_at: Date | string | null };
type Pending = { id: string; user_id: string; channel_id: string; target_session_id: string; delivery_id: string; text: string; root_id: string; from_session_id: string | null; thread_id: string | null; root_hops: number; cap_posted: boolean };

export class Channels {
  private working = new Map<string, Set<string>>();
  private delivered = new Set<string>();
  private turnRoots = new Map<string, string>();
  private roots = new Map<string, { hops: number; active: number; capPosted: boolean }>();
  /** One channel turn per agent at a time: two queued messages to a busy agent would otherwise both capture its next reply. */
  private targetQueues = new Map<string, Promise<void>>();
  private pendingWrites = new Map<string, { channelId: string; promise: Promise<string> }>();
  /** Holds new routing behind the durable backlog while a channel is being resumed. */
  private resuming = new Map<string, Promise<void>>();
  constructor(private pool: pg.Pool, private manager: Manager, private orchestrator: Orchestrator, private seatBot?: SeatBot) {}
  private seating = new Map<string, Promise<string>>();

  private pausedChannels = new Set<string>();
  /** Turns of group members that have their message and work on it: what the user adds meanwhile goes to them at once. */
  private atWork = new Set<string>();
  /** Turns the user stopped: "Stopped" says it already. */
  private stoppedTurns = new Set<string>();
  private following = new Map<string, { channelId: string | null; at: number; stopped: boolean }>();
  /** Test seam. */
  followTimes = { pollMs: FOLLOW_POLL_MS, quietMs: FOLLOW_QUIET_MS, maxMs: FOLLOW_MAX_MS };

  /** The group this session takes part in. */
  private async groupOf(userId: string, sessionId: string): Promise<ChannelRow | null> {
    return ((await this.pool.query("SELECT c.* FROM floq_channels c JOIN floq_channel_members m ON m.channel_id=c.id WHERE m.session_id=$1 AND c.user_id=$2 AND c.is_group AND c.archived_at IS NULL LIMIT 1", [sessionId, userId])).rows[0] as ChannelRow | undefined) ?? null;
  }
  /** Someone in the group brought in a helper. A bot that had no chat here takes part with this one. */
  async joined(userId: string, parentId: string, child: { id: string; name: string; botId: string | null }): Promise<void> {
    const c = await this.groupOf(userId, parentId);
    if (!c) return;
    const members = await this.members(userId, c.id);
    if (child.botId && members.some((m) => m.botId === child.botId && m.id === m.botId)) await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [c.id, child.id]);
    await this.insertMessage(c.id, "system", null, `${members.find((m) => m.id === parentId)?.title ?? "Someone"} brought in ${child.name}`);
  }
  /** What a helper reports to the one who brought it in is said in the group too. It is handed to nobody: its recruiter has it. */
  async reported(userId: string, parentId: string, childId: string, body: string): Promise<void> {
    const c = body ? await this.groupOf(userId, parentId) : null;
    if (c && !(await this.saidBefore(c.id, childId, body))) await this.insertMessage(c.id, "agent", childId, body);
  }
  private async saidBefore(channelId: string, sessionId: string, body: string): Promise<boolean> {
    const last = await this.pool.query("SELECT body FROM floq_channel_messages WHERE channel_id=$1 AND author_session_id=$2 ORDER BY seq DESC LIMIT 5", [channelId, sessionId]);
    // The two ways to read an answer may cut its beginning differently.
    const flat = (text: string) => text.replace(/\s+/g, " ").trim();
    const now = flat(body);
    return (last.rows as { body: string }[]).some((m) => { const old = flat(m.body); return old === now || (Math.min(old.length, now.length) > 40 && (old.endsWith(now) || now.endsWith(old))); });
  }
  /**
   * A turn that began in the group can go on later: helpers report back, or the user answers a question in the agent's own chat.
   * What it says then belongs here as well. Ends when nothing happens for a while; the next report starts it again.
   */
  follow(userId: string, sessionId: string): void {
    const running = this.following.get(sessionId);
    if (running && !running.stopped) { running.at = Date.now(); return; }
    if (!this.orchestrator.lastReply) return;
    const state = { channelId: null as string | null, at: Date.now(), stopped: false };
    this.following.set(sessionId, state);
    void this.followTurns(userId, sessionId, state).catch(() => undefined).finally(() => { if (this.following.get(sessionId) === state) this.following.delete(sessionId); });
  }
  private async followTurns(userId: string, sessionId: string, state: { channelId: string | null; at: number; stopped: boolean }): Promise<void> {
    const c = await this.groupOf(userId, sessionId);
    if (!c) return;
    state.channelId = c.id;
    const { pollMs, quietMs, maxMs } = this.followTimes;
    const began = state.at;
    const rootId = `${c.id}:follow:${randomUUID()}`;
    const root = { hops: 0, active: 1, capPosted: false }; // kept for all turns, so that its limit of handovers counts for all
    this.roots.set(rootId, root);
    let seen: LastReply | undefined;
    let old: string | null | undefined;
    let quietSince = Date.now();
    try {
      while (!state.stopped && Date.now() - state.at < maxMs) {
        await new Promise((r) => setTimeout(r, pollMs));
        if (this.working.get(c.id)?.has(sessionId)) { quietSince = Date.now(); continue; } // that turn posts its own answer
        seen = await this.orchestrator.lastReply!(userId, sessionId, seen);
        if (seen.state === "working" || seen.state === "waiting") { quietSince = Date.now(); continue; }
        old ??= seen.at ? null : seen.reply; // a record without times: only what changes from here on is new
        const { reply } = seen;
        if (reply && !state.stopped && (seen.at ? Date.parse(seen.at) >= began - 2_000 : reply !== old) && !(await this.saidBefore(c.id, sessionId, reply))) {
          const members = await this.members(userId, c.id);
          const mentions = resolveChannelMentions(reply, members).filter((id) => id !== sessionId);
          const posted = await this.insertMessage(c.id, "agent", sessionId, reply, mentions);
          for (const next of mentions) void this.handOver(userId, c, members, next, `reply:${posted.id}`, reply, rootId, sessionId);
          quietSince = Date.now();
        }
        if (Date.now() - Math.max(quietSince, state.at) > quietMs) return;
      }
    } finally {
      root.active--; if (!root.active && this.roots.get(rootId) === root) this.roots.delete(rootId);
    }
  }

  async channel(userId: string, id: string, includeArchived = false): Promise<ChannelRow> {
    const r = await this.pool.query(`SELECT * FROM floq_channels WHERE id=$1 AND user_id=$2${includeArchived ? "" : " AND archived_at IS NULL"}`, [id, userId]);
    if (!r.rows[0]) throw notFound("Channel not found");
    const row = r.rows[0] as ChannelRow;
    if (row.paused) this.pausedChannels.add(id); else this.pausedChannels.delete(id);
    return row;
  }
  async thread(channelId: string, threadId: string): Promise<ThreadRow> {
    if (!UUID.test(threadId)) throw badRequest("threadId must be a UUID", "invalid_thread");
    const r = await this.pool.query("SELECT * FROM floq_channel_threads WHERE id=$1 AND channel_id=$2", [threadId, channelId]);
    if (!r.rows[0]) throw notFound("Thread not found");
    return r.rows[0] as ThreadRow;
  }
  /** Moves a thread to a new status and records the change as a system message inside the thread. */
  async setThreadStatus(channelId: string, threadId: string, status: string, actor?: string): Promise<boolean> {
    const r = await this.pool.query("UPDATE floq_channel_threads t SET status=$3,updated_at=now(),completed_at=CASE WHEN $3 IN ('done','cancelled') THEN now() ELSE NULL END FROM (SELECT status FROM floq_channel_threads WHERE id=$1 AND channel_id=$2) o WHERE t.id=$1 AND t.channel_id=$2 AND t.status<>$3 RETURNING o.status old_status", [threadId, channelId, status]);
    if (!r.rows[0]) return false;
    await this.insertMessage(channelId, "system", null, `${actor ? actor + ": s" : "S"}tatus ${(r.rows[0] as { old_status: string }).old_status} → ${status}`, [], threadId);
    return true;
  }
  /** The group chat of a project; made at the first look. Everyone is in it: no one has to be added. */
  async group(userId: string, projectId: string) {
    const project = (await this.pool.query("SELECT COALESCE(NULLIF(btrim(display_name),''),name) AS name FROM floq_projects WHERE id=$1 AND user_id=$2", [projectId, userId])).rows[0] as { name: string } | undefined;
    if (!project) throw notFound("Project not found");
    await this.pool.query("INSERT INTO floq_channels(id,user_id,project_id,name,is_group) VALUES($1,$2,$3,$4,TRUE) ON CONFLICT (project_id) WHERE is_group DO UPDATE SET name=EXCLUDED.name", [randomUUID(), userId, projectId, project.name]);
    const row = (await this.pool.query("SELECT id FROM floq_channels WHERE project_id=$1 AND user_id=$2 AND is_group", [projectId, userId])).rows[0] as { id: string };
    const members = await this.members(userId, row.id);
    return { group: { id: row.id, name: project.name, projectId, members: members.map((m) => ({ id: m.id, name: m.title, botId: m.botId ?? null, sessionId: m.id === m.botId ? null : m.id, provider: m.provider })) } };
  }
  /** Bots by name first, each with the chat it has in this group (never one of its other chats), then the project's own agents. */
  private async groupMembers(userId: string, c: { id: string; project_id: string }): Promise<ChannelMember[]> {
    const r = await this.pool.query(`SELECT * FROM (
        SELECT COALESCE((SELECT s.id FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.bot_id=b.id AND s.archived_at IS NULL ORDER BY s.created_at DESC LIMIT 1), b.id) AS id, b.name AS title, b.id AS bot_id, b.provider, 0 AS kind, b.created_at
          FROM floq_bots b JOIN floq_projects p ON p.id=$3 AND p.organization_id=b.organization_id WHERE b.user_id=$2 AND ${stillHere("b")}
        UNION ALL
        SELECT s.id, s.title, NULL, s.provider, 1, s.created_at FROM agent_sessions s WHERE s.user_id=$2 AND s.project_id=$3 AND s.bot_id IS NULL AND s.parent_session_id IS NULL AND s.provider<>'shell' AND s.archived_at IS NULL
      ) x ORDER BY kind, created_at`, [c.id, userId, c.project_id]);
    return (r.rows as { id: string; title: string; bot_id: string | null; provider: string }[]).map((x) => ({ id: x.id, title: x.title, botId: x.bot_id, provider: x.provider }));
  }
  /** The session that takes part for a member; starts the bot's chat when it has none yet. */
  private seat(userId: string, c: ChannelRow, member: ChannelMember): Promise<string> {
    const key = `${c.id}:${member.id}`;
    const running = this.seating.get(key);
    if (running) return running;
    const work = (async () => {
      let id = member.id;
      if (member.botId && member.id === member.botId) {
        if (!this.seatBot) throw new Error("Bots cannot be started here");
        const org = (await this.pool.query("SELECT organization_id AS org FROM floq_bots WHERE id=$1 AND user_id=$2", [member.botId, userId])).rows[0] as { org: string } | undefined;
        if (!org) throw notFound("Bot not found");
        id = await this.seatBot(userId, { orgId: org.org, botId: member.botId, projectId: c.project_id!, title: `${c.name} (group)`.slice(0, 120) });
      }
      await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [c.id, id]);
      return id;
    })().finally(() => { this.seating.delete(key); });
    this.seating.set(key, work);
    return work;
  }
  /** Hands a message to a member. A bot without a chat here is started first; the round it belongs to stays counted meanwhile. */
  private handOver(userId: string, c: ChannelRow, members: ChannelMember[], target: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null): Promise<void> {
    const member = c.is_group ? members.find((m) => m.id === target) : undefined;
    if (!member) return this.deliver(userId, c, target, deliveryId, text, rootId, fromId, threadId);
    const root = this.roots.get(rootId) ?? { hops: 0, active: 0, capPosted: false };
    this.roots.set(rootId, root); root.active++;
    const active = this.working.get(c.id) ?? new Set<string>(); active.add(member.id); this.working.set(c.id, active);
    return this.seat(userId, c, member).then(
      (id) => { if (id !== member.id) active.delete(member.id); return this.deliver(userId, c, id, deliveryId, text, rootId, fromId, threadId); },
      async (error) => { active.delete(member.id); await this.insertMessage(c.id, "system", null, `${member.title} could not start: ${error instanceof Error ? error.message.slice(0, 300) : "unknown error"}`, [], threadId); },
    ).finally(() => {
      if (!active.size && this.working.get(c.id) === active) this.working.delete(c.id);
      root.active--; if (!root.active && this.roots.get(rootId) === root) this.roots.delete(rootId);
    });
  }
  /** What was said since this member last spoke, so that it can follow a conversation it was not part of. */
  private async missed(channelId: string, targetId: string, members: ChannelMember[], text: string): Promise<string> {
    const r = await this.pool.query("SELECT author_kind,author_session_id,body FROM floq_channel_messages WHERE channel_id=$1 AND thread_id IS NULL AND author_kind<>'system' AND seq>COALESCE((SELECT max(seq) FROM floq_channel_messages WHERE channel_id=$1 AND author_session_id=$2 AND thread_id IS NULL),0) ORDER BY seq DESC LIMIT 21", [channelId, targetId]);
    const rows = r.rows as { author_kind: string; author_session_id: string | null; body: string }[];
    // The message being delivered is in the prompt already.
    const own = rows.findIndex((m) => m.body === text);
    if (own >= 0) rows.splice(own, 1);
    const lines: string[] = [];
    let room = 8_000;
    for (const m of rows) {
      const line = `${m.author_kind === "user" ? "User" : members.find((x) => x.id === m.author_session_id)?.title ?? "Agent"}: ${m.body.length > 1_500 ? m.body.slice(0, 1_500) + " [cut]" : m.body}`;
      if ((room -= line.length) < 0) break;
      lines.unshift(line);
    }
    return lines.length ? `Said before in the group:\n${lines.join("\n")}\n\n` : "";
  }
  async members(userId: string, channelId: string): Promise<ChannelMember[]> {
    const c = (await this.pool.query("SELECT id,project_id FROM floq_channels WHERE id=$1 AND is_group", [channelId])).rows[0] as { id: string; project_id: string } | undefined;
    if (c) return this.groupMembers(userId, c);
    const r = await this.pool.query(`SELECT s.id, s.title FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.provider<>'shell' AND s.archived_at IS NULL ORDER BY s.created_at`, [channelId, userId]);
    return r.rows as ChannelMember[];
  }
  async list(userId: string, projectId?: string | null) {
    const rows = await this.pool.query(`SELECT c.*, COALESCE((SELECT array_agg(m.session_id::text ORDER BY m.session_id) FROM floq_channel_members m WHERE m.channel_id=c.id), '{}') member_ids, (SELECT max(created_at) FROM floq_channel_messages x WHERE x.channel_id=c.id) last_message_at FROM floq_channels c WHERE c.user_id=$1 AND NOT c.is_group AND ($2::uuid IS NULL OR c.project_id=$2) ORDER BY c.created_at DESC`, [userId, projectId ?? null]);
    return { channels: (rows.rows as Array<Record<string, unknown>>).map((r) => ({ id: r.id, name: r.name, projectId: r.project_id, ownerId: r.owner_session_id, memberIds: r.member_ids, archived: r.archived_at !== null, paused: r.paused === true, isDefault: r.is_default === true, lastMessageAt: r.last_message_at, unread: 0 })) };
  }
  private async validateMembers(userId: string, ids: unknown): Promise<ChannelMember[]> {
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || ids.some((id) => typeof id !== "string" || !UUID.test(id))) throw badRequest("memberIds must contain 1-50 agent UUIDs", "invalid_channel");
    const unique = [...new Set(ids as string[])];
    if (unique.length !== ids.length) throw badRequest("memberIds must not contain duplicates", "invalid_channel");
    const r = await this.pool.query("SELECT id,title FROM agent_sessions WHERE user_id=$1 AND id=ANY($2::uuid[]) AND provider<>'shell' AND archived_at IS NULL", [userId, unique]);
    if (r.rows.length !== unique.length) throw badRequest("Members must be your active non-shell agents", "invalid_channel");
    return r.rows as ChannelMember[];
  }
  async create(userId: string, input: Record<string, unknown>) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 80) throw badRequest("name must be 1-80 characters", "invalid_channel");
    const members = await this.validateMembers(userId, input.memberIds);
    if (input.ownerId !== undefined && input.ownerId !== null && (typeof input.ownerId !== "string" || !members.some((m) => m.id === input.ownerId))) throw badRequest("ownerId must be one of the channel members", "invalid_channel");
    const projectId = input.projectId === undefined || input.projectId === null ? null : input.projectId;
    if (projectId !== null && (typeof projectId !== "string" || !UUID.test(projectId))) throw badRequest("projectId must be a UUID", "invalid_channel");
    if (projectId) await this.pool.query("SELECT id FROM floq_projects WHERE id=$1 AND user_id=$2", [projectId, userId]).then((r) => { if (!r.rows[0]) throw badRequest("projectId must be your project", "invalid_channel"); });
    const id = randomUUID();
    await this.pool.query("INSERT INTO floq_channels(id,user_id,project_id,name,owner_session_id) VALUES($1,$2,$3,$4,$5)", [id, userId, projectId, input.name.trim(), input.ownerId ?? null]);
    for (const m of members) await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2)", [id, m.id]);
    return { channel: { id, name: input.name.trim(), projectId, ownerId: input.ownerId ?? null, memberIds: members.map((m) => m.id), archived: false, paused: false, isDefault: false, lastMessageAt: null, unread: 0 } };
  }
  async patch(userId: string, id: string, input: Record<string, unknown>) {
    const c = await this.channel(userId, id, true);
    let members = await this.members(userId, id);
    if (input.memberIds !== undefined) members = await this.validateMembers(userId, input.memberIds);
    const owner = input.ownerId === undefined ? c.owner_session_id : input.ownerId;
    if (owner !== null && (typeof owner !== "string" || !members.some((m) => m.id === owner))) throw badRequest("ownerId must be one of the channel members", "invalid_channel");
    if (input.paused !== undefined && typeof input.paused !== "boolean") throw badRequest("paused must be a boolean", "invalid_channel");
    if (input.isDefault !== undefined && typeof input.isDefault !== "boolean") throw badRequest("isDefault must be a boolean", "invalid_channel");
    const paused = input.paused ?? c.paused === true;
    const isDefault = input.isDefault ?? c.is_default === true;
    if (isDefault && c.project_id && !c.is_default) await this.pool.query("UPDATE floq_channels SET is_default=FALSE WHERE project_id=$1 AND user_id=$2 AND id<>$3", [c.project_id, userId, id]);
    if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 80)) throw badRequest("name must be 1-80 characters", "invalid_channel");
    if (input.archived !== undefined && typeof input.archived !== "boolean") throw badRequest("archived must be a boolean", "invalid_channel");
    await this.pool.query("UPDATE floq_channels SET name=$3,owner_session_id=$4,archived_at=CASE WHEN $5 THEN COALESCE(archived_at,now()) ELSE NULL END,paused=$6,is_default=$7 WHERE id=$1 AND user_id=$2", [id,userId,input.name === undefined ? c.name : (input.name as string).trim(),owner,input.archived ?? (c.archived_at !== null),paused,isDefault]);
    if (paused) this.pausedChannels.add(id); else this.pausedChannels.delete(id);
    const archived = input.archived ?? (c.archived_at !== null);
    if (!paused && ((c.paused && !paused) || (c.archived_at !== null && !archived))) void this.resumePending(id).catch(() => undefined);
    if (input.memberIds !== undefined) {
      await this.pool.query("DELETE FROM floq_channel_members WHERE channel_id=$1", [id]);
      for (const m of members) await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2)", [id,m.id]);
    }
    return { channel: { id, name: input.name === undefined ? c.name : (input.name as string).trim(), projectId: c.project_id, ownerId: owner, memberIds: members.map((m) => m.id), archived: input.archived ?? (c.archived_at !== null), paused, isDefault, lastMessageAt: null, unread: 0 } };
  }
  private async flushPending(channelId: string) {
    const channel = await this.pool.query("SELECT * FROM floq_channels WHERE id=$1", [channelId]);
    const c = channel.rows[0] as ChannelRow | undefined;
    if (!c || c.paused || c.archived_at !== null) return;
    const writes = [...this.pendingWrites.values()].filter((write) => write.channelId === channelId).map((write) => write.promise.catch(() => ""));
    await Promise.all(writes);
    const items = await this.pool.query("SELECT * FROM floq_channel_pending_deliveries WHERE channel_id=$1 ORDER BY id", [channelId]);
    for (const item of items.rows as Pending[]) this.enqueueDelivery(item.user_id, c, item.target_session_id, item.delivery_id, item.text, item.root_id, item.from_session_id ?? undefined, item.thread_id, item.id, { hops: item.root_hops, capPosted: item.cap_posted });
  }
  private resumePending(channelId: string): Promise<void> {
    const active = this.resuming.get(channelId);
    if (active) return active;
    const work = this.flushPending(channelId).finally(() => {
      if (this.resuming.get(channelId) === work) this.resuming.delete(channelId);
    });
    this.resuming.set(channelId, work);
    return work;
  }
  /** Requeues durable deliveries left behind by a runtime restart. Call after migrateApp. */
  async recoverPending(): Promise<void> {
    const r = await this.pool.query("SELECT c.id FROM floq_channels c WHERE c.paused=FALSE AND c.archived_at IS NULL AND EXISTS(SELECT 1 FROM floq_channel_pending_deliveries d WHERE d.channel_id=c.id) ORDER BY c.created_at");
    for (const row of r.rows as Array<{ id: string }>) await this.resumePending(row.id);
  }
  async insertMessage(channelId: string, authorKind: string, authorId: string | null, body: string, mentions: string[] = [], threadId: string | null = null, client: Pick<pg.PoolClient, "query"> = this.pool) {
    const r = await client.query("INSERT INTO floq_channel_messages(id,channel_id,author_kind,author_session_id,body,mentions,thread_id) VALUES($1,$2,$3,$4,$5,$6::uuid[],$7) RETURNING id,seq,author_kind,author_session_id,body,mentions,created_at,thread_id,reactions", [randomUUID(),channelId,authorKind,authorId,body,mentions,threadId]);
    if (threadId) await client.query("UPDATE floq_channel_threads SET updated_at=now() WHERE id=$1", [threadId]);
    return this.toMessage(r.rows[0] as Record<string, unknown>);
  }
  toMessage(r: Record<string, unknown>) { return { id: r.id, seq: Number(r.seq), authorKind: r.author_kind, authorId: r.author_session_id, body: r.body, mentions: r.mentions, ...(r.author_name ? { authorName: r.author_name, authorBotId: r.author_bot_id ?? null } : {}), threadId: (r.thread_id as string | null) ?? null, reactions: (r.reactions as Record<string, string[]> | null) ?? {}, createdAt: new Date(r.created_at as string).toISOString() }; }
  /** Messages after `after`, oldest first. `newest`: the last ones instead, for a chat that opens. */
  async messages(userId: string, id: string, after = 0, limit = 100, threadId: string | null = null, newest = false) {
    await this.channel(userId,id,true);
    if (threadId) await this.thread(id, threadId);
    const r = await this.pool.query(`SELECT m.*,b.id AS author_bot_id,COALESCE(b.name,s.title) AS author_name FROM (SELECT id,seq,author_kind,author_session_id,body,mentions,created_at,thread_id,reactions FROM floq_channel_messages WHERE channel_id=$1 AND seq>$2 AND ${threadId ? "thread_id=$4" : "thread_id IS NULL"} ORDER BY seq ${newest ? "DESC" : "ASC"} LIMIT $3) m LEFT JOIN agent_sessions s ON s.id=m.author_session_id LEFT JOIN floq_bots b ON b.id=s.bot_id ORDER BY m.seq`, threadId ? [id,after,limit,threadId] : [id,after,limit]);
    return { messages: (r.rows as Array<Record<string, unknown>>).map((x) => this.toMessage(x)), working: [...(this.working.get(id) ?? [])] };
  }
  private deferredThread(thread: ThreadRow | null): boolean {
    return !!thread && thread.status === "open" && thread.run_at !== null;
  }
  private async insertThreadPost(channelId: string, threadId: string, authorKind: string, authorId: string | null, body: string, mentions: string[]) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query("SELECT * FROM floq_channel_threads WHERE id=$1 AND channel_id=$2 FOR UPDATE", [threadId, channelId]);
      if (!r.rows[0]) throw notFound("Thread not found");
      const thread = r.rows[0] as ThreadRow;
      const message = await this.insertMessage(channelId, authorKind, authorId, body, mentions, threadId, client);
      await client.query("COMMIT");
      return { thread, message };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async postUser(userId: string, id: string, body: unknown, threadId: string | null = null) {
    if (typeof body !== "string" || !body.trim() || body.length > 20_000) throw badRequest("body must be 1-20000 characters", "invalid_channel_message");
    const c = await this.channel(userId,id);
    const members = await this.members(userId,id);
    const mentioned = c.is_group ? routeGroupMessage(body, members, await this.lastSpeaker(id)) : resolveChannelMentions(body, members);
    const { thread, message } = threadId
      ? await this.insertThreadPost(id, threadId, "user", null, body.trim(), mentioned)
      : { thread: null, message: await this.insertMessage(id,"user",null,body.trim(),mentioned) };
    if (!this.deferredThread(thread)) await this.route(userId,c,members,thread,`user:${message.id}`,body.trim(),mentioned);
    return { message };
  }
  private async lastSpeaker(channelId: string): Promise<string | null> {
    const r = await this.pool.query("SELECT author_session_id AS id FROM floq_channel_messages WHERE channel_id=$1 AND author_kind='agent' AND thread_id IS NULL ORDER BY seq DESC LIMIT 1", [channelId]);
    return (r.rows[0] as { id: string } | undefined)?.id ?? null;
  }
  /** Routes a message: mentions, then (in a thread) the assignee, then the owner. With no target, posts the pick-an-owner hint. */
  async route(userId: string, c: ChannelRow, members: ChannelMember[], thread: ThreadRow | null, deliveryId: string, text: string, mentioned: string[], forced?: string[]) {
    const targets = forced ?? (thread ? routeTargets(mentioned, members, thread.assignee_session_id, c.owner_session_id) : (mentioned.length ? mentioned : c.owner_session_id ? [c.owner_session_id] : []));
    if (!targets.length) { await this.insertMessage(c.id,"system",null,c.is_group ? "Nobody is here yet. Create a bot first." : NO_OWNER_MESSAGE,[],thread?.id ?? null); return; }
    const rootId = `${c.id}:${deliveryId}`;
    if (this.pausedChannels.has(c.id)) await Promise.all(targets.map((target) => this.handOver(userId,c,members,target,deliveryId,text,rootId,undefined,thread?.id ?? null)));
    else for (const target of targets) void this.handOver(userId,c,members,target,deliveryId,text,rootId,undefined,thread?.id ?? null);
  }
  async postAgent(userId: string, id: string, authorId: string, body: unknown, threadId: string | null = null) {
    const c = await this.channel(userId,id);
    const members = await this.members(userId,id);
    if (!members.some((m) => m.id === authorId)) throw notFound("Channel not found");
    if (typeof body !== "string" || !body.trim() || body.length > 20_000) throw badRequest("body must be 1-20000 characters", "invalid_channel_message");
    const mentions = resolveChannelMentions(body,members).filter((id) => id !== authorId);
    const { thread, message } = threadId
      ? await this.insertThreadPost(id, threadId, "agent", authorId, body.trim(), mentions)
      : { thread: null, message: await this.insertMessage(id,"agent",authorId,body.trim(),mentions) };
    const rootId = this.turnRoots.get(`${id}:${authorId}`) ?? `${id}:post:${message.id}`;
    if (mentions.length && !this.deferredThread(thread)) {
      if (this.pausedChannels.has(c.id)) await Promise.all(mentions.map((target) => this.handOver(userId,c,members,target,`post:${message.id}`,body.trim(),rootId,authorId,threadId)));
      else for (const target of mentions) void this.handOver(userId,c,members,target,`post:${message.id}`,body.trim(),rootId,authorId,threadId);
    }
    return { message };
  }
  deliver(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null, pendingId?: string): Promise<void> {
    const resume = this.resuming.get(c.id);
    if (resume) return resume.then(() => this.deliver(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId)).catch(() => undefined);
    if (this.pausedChannels.has(c.id)) return this.storePending(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId).then(() => undefined).catch(() => undefined);
    if (c.is_group && !fromId && !threadId && !pendingId && this.atWork.has(`${c.id}:${targetId}`)) return this.steer(userId, c, targetId, text).catch(() => this.enqueueDelivery(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId));
    return this.enqueueDelivery(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId);
  }
  /**
   * The user writes while the agent works. A queue would hold the message until the turn is over; the CLIs take it in after the
   * step they are at. The running turn posts its answer as before; one that comes after it is posted by `follow`.
   */
  private async steer(userId: string, c: ChannelRow, targetId: string, text: string): Promise<void> {
    await this.orchestrator.deliverSystem(userId, targetId, { id: "user", title: "User" }, `[Group chat of the project ${c.name}] User to you, while you work: ${text}\n(Take it into account from here on. Your final reply is posted to the group by itself.)`);
    this.follow(userId, targetId);
  }
  private enqueueDelivery(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null, pendingId?: string, pendingRoot?: { hops: number; capPosted: boolean }): Promise<void> {
    // Count the root before queueing: the parent's turn may finish (and would drop an idle root) before this delivery starts.
    const root = this.roots.get(rootId) ?? { hops: pendingRoot?.hops ?? 0, active: 0, capPosted: pendingRoot?.capPosted ?? false };
    this.roots.set(rootId, root); root.active++;
    const queueKey = userId + ":" + targetId;
    const persisted = pendingId ? Promise.resolve(pendingId) : this.storePending(userId, c, targetId, deliveryId, text, rootId, fromId, threadId);
    const safePersisted = persisted.catch(() => {
      root.active--; if (!root.active) this.roots.delete(rootId);
      return "";
    });
    const next = (this.targetQueues.get(queueKey) ?? Promise.resolve()).then(() => safePersisted).then((id) => id ? this.deliverNow(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, id) : undefined).catch(() => undefined);
    this.targetQueues.set(queueKey, next);
    void next.then(() => { if (this.targetQueues.get(queueKey) === next) this.targetQueues.delete(queueKey); });
    return next;
  }
  private async storePending(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null, id?: string): Promise<string> {
    const root = this.roots.get(rootId);
    const key = userId + ":" + targetId;
    const previous = this.pendingWrites.get(key)?.promise ?? Promise.resolve("");
    const promise = previous.catch(() => "").then(async () => {
      if (id) {
        await this.pool.query("UPDATE floq_channel_pending_deliveries SET root_hops=$2,cap_posted=$3 WHERE id=$1", [id,root?.hops ?? 0,root?.capPosted ?? false]);
        return id;
      }
      const r = await this.pool.query("INSERT INTO floq_channel_pending_deliveries(channel_id,user_id,target_session_id,delivery_id,text,root_id,from_session_id,thread_id,root_hops,cap_posted) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [c.id,userId,targetId,deliveryId,text,rootId,fromId ?? null,threadId,root?.hops ?? 0,root?.capPosted ?? false]);
      return String((r.rows[0] as { id: string | number }).id);
    });
    const entry = { channelId: c.id, promise };
    this.pendingWrites.set(key, entry);
    void promise.then(() => { if (this.pendingWrites.get(key) === entry) this.pendingWrites.delete(key); }, () => { if (this.pendingWrites.get(key) === entry) this.pendingWrites.delete(key); });
    return promise;
  }
  private async deliverNow(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null, pendingId?: string) {
    const root = this.roots.get(rootId)!;
    const state = await this.pool.query("SELECT paused,archived_at FROM floq_channels WHERE id=$1", [c.id]);
    if (state.rows[0]?.paused === true || state.rows[0]?.archived_at != null) {
      await this.storePending(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId);
      root.active--; if (!root.active) this.roots.delete(rootId);
      return;
    }
    if (pendingId) {
      const claimed = await this.pool.query("DELETE FROM floq_channel_pending_deliveries WHERE id=$1 RETURNING id", [pendingId]);
      if (!claimed.rows[0]) { root.active--; if (!root.active) this.roots.delete(rootId); return; }
    }
    if (fromId === targetId) { root.active--; if (!root.active) this.roots.delete(rootId); return; }
    if (fromId) {
      if (root.hops >= 20) {
        if (!root.capPosted) { root.capPosted = true; await this.insertMessage(c.id,"system",null,"Stopped routing after 20 agent-to-agent handoffs.",[],threadId); }
        root.active--; if (!root.active) this.roots.delete(rootId);
        return;
      }
      root.hops++;
    }
    const onceKey = `${deliveryId}:${targetId}`;
    if (this.delivered.has(onceKey)) { root.active--; if (!root.active) this.roots.delete(rootId); return; }
    this.delivered.add(onceKey);
    const members = await this.members(userId,c.id);
    const recipient = members.find((m) => m.id === targetId);
    if (!recipient) { root.active--; if (!root.active) this.roots.delete(rootId); return; }
    const author = fromId ? members.find((m) => m.id === fromId)?.title ?? "Agent" : "User";
    const titles = members.map((m) => m.title).join(", ");
    const thread = threadId ? (await this.pool.query("SELECT id,title,status FROM floq_channel_threads WHERE id=$1", [threadId])).rows[0] as { id: string; title: string; status: string } | undefined : undefined;
    const prompt = c.is_group && !thread
      ? `[Group chat of the project ${c.name}] ${await this.missed(c.id, targetId, members, text)}${author} to you: ${text}\n(You are ${recipient.title}. Everyone in the group reads your final reply; it is posted by itself. To hand work to someone or ask them something, write @Name in that reply: they get it and answer here. Name nobody when nothing is left to do. If you bring in helpers, end your turn: what you write when they report is posted here too. In the group: ${titles}.)`
      : thread
      ? `[Channel #${c.name} > Thread: ${thread.title} (${thread.id})] ${author}: ${text}\n(Your final reply is posted to the thread automatically. End with a line "STATUS: done" or "STATUS: blocked" to set the thread status. @Name a member to hand them work. Members: ${titles}.)`
      : `[Channel #${c.name}] ${author}: ${text}\n(Your final reply is posted to the channel automatically. @Name a member to hand them work. Members: ${titles}.)`;
    if (thread?.status === "open") await this.setThreadStatus(c.id, thread.id, "in_progress");
    const turnKey = `${c.id}:${targetId}`;
    this.turnRoots.set(turnKey,rootId);
    const active = this.working.get(c.id) ?? new Set<string>(); active.add(targetId); this.working.set(c.id,active);
    const before = this.manager.readAgentTurn(targetId,userId)?.prompts ?? 0;
    try {
      // Its bot was switched to another provider: this message is the first one there.
      await this.manager.sleepForNextProvider?.(targetId, userId);
      const sentAt = Date.now();
      // A long message is stored for the agent to fetch; what is typed is then the message itself, not the talk before it.
      const lead = c.is_group && !thread ? `[Group chat of the project ${c.name}] ${author} to you: ${text}` : undefined;
      const delivery = await this.orchestrator.deliverSystem(userId,targetId,{ id: fromId ?? "user", title: author },prompt,lead);
      if (delivery === "delivered" && !this.stoppedTurns.has(turnKey)) this.atWork.add(turnKey);
      const result = await this.orchestrator.watchChannelTurn(userId,targetId,before,30*60_000,delivery === "queued", { text: prompt, lead, at: sentAt, from: { id: fromId ?? "user", title: author } });
      this.atWork.delete(turnKey);
      if (result.status === "done" && result.output.trim()) {
        const parsed = thread ? parseThreadStatus(result.output.trim()) : { body: result.output.trim(), status: null };
        const reply = parsed.body;
        if (reply) {
          const mentions = resolveChannelMentions(reply,members).filter((id) => id !== targetId);
          const posted = await this.insertMessage(c.id,"agent",targetId,reply,mentions,threadId);
          if (mentions.length) for (const next of mentions) void this.handOver(userId,c,members,next,`reply:${posted.id}`,reply,rootId,targetId,threadId);
        }
        if (thread && parsed.status) await this.setThreadStatus(c.id, thread.id, parsed.status, recipient.title);
      } else if (result.status === "waiting-for-input") await this.insertMessage(c.id,"system",null,`${recipient.title} is waiting for your answer`,[],threadId).then(() => { if (c.is_group && !thread) this.follow(userId, targetId); });
      else if (!this.stoppedTurns.has(turnKey)) await this.insertMessage(c.id,"system",null,result.status === "timeout" ? `${recipient.title} timed out` : `${recipient.title} stopped without replying`,[],threadId);
    } catch (error) {
      // Only what is written for people is shown; the rest is in the log.
      const why = error instanceof HttpError ? error.message : "The message could not be handed over.";
      log.warn("channel.delivery_failed", { userId, channelId: c.id, sessionId: targetId, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
      if (!this.stoppedTurns.has(turnKey)) await this.insertMessage(c.id,"system",null,`${recipient.title} did not get the message. ${why}`,[],threadId);
    } finally {
      this.atWork.delete(turnKey);
      active.delete(targetId); if (!active.size) this.working.delete(c.id);
      this.stoppedTurns.delete(turnKey);
      if (this.turnRoots.get(turnKey) === rootId) this.turnRoots.delete(turnKey);
      root.active--; if (!root.active) this.roots.delete(rootId);
      this.delivered.delete(onceKey);
    }
  }
  async stop(userId: string, id: string) {
    await this.channel(userId,id);
    const followed = [...this.following].filter(([, f]) => f.channelId === id);
    for (const [, f] of followed) f.stopped = true;
    const here = [...new Set([...(this.working.get(id) ?? []), ...followed.map(([sessionId]) => sessionId)])];
    const helpers = ((await this.pool.query("SELECT s.id FROM agent_sessions s JOIN floq_channel_members m ON m.session_id=s.parent_session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.archived_at IS NULL", [id, userId])).rows as { id: string }[]).map((r) => r.id).filter((sessionId) => this.manager.isWorking?.(sessionId, userId));
    for (const sessionId of new Set([...here, ...helpers])) this.manager.findLive(sessionId,userId)?.interrupt();
    for (const sessionId of this.working.get(id) ?? []) { this.stoppedTurns.add(`${id}:${sessionId}`); this.atWork.delete(`${id}:${sessionId}`); }
    this.working.delete(id);
    // A second click while they are stopping says nothing new.
    const last = (await this.pool.query("SELECT author_kind,body FROM floq_channel_messages WHERE channel_id=$1 AND thread_id IS NULL ORDER BY seq DESC LIMIT 1", [id])).rows[0] as { author_kind: string; body: string } | undefined;
    if (last?.author_kind !== "system" || last.body !== "Stopped") await this.insertMessage(id,"system",null,"Stopped");
    return { ok: true };
  }
  async agentList(userId: string, sessionId: string) {
    const r = await this.pool.query("SELECT c.id,c.name,c.project_id FROM floq_channels c JOIN floq_channel_members m ON m.channel_id=c.id WHERE c.user_id=$1 AND m.session_id=$2 AND c.archived_at IS NULL ORDER BY c.created_at DESC",[userId,sessionId]);
    return { channels: r.rows };
  }
  async agentRead(userId: string, sessionId: string, id: string, after = 0) {
    const r = await this.pool.query("SELECT 1 FROM floq_channels c JOIN floq_channel_members m ON m.channel_id=c.id WHERE c.id=$1 AND c.user_id=$2 AND m.session_id=$3 AND c.archived_at IS NULL",[id,userId,sessionId]);
    if (!r.rows[0]) throw notFound("Channel not found");
    return this.messages(userId,id,after,100);
  }
}
