import { randomUUID } from "node:crypto";
import type pg from "pg";
import { badRequest, notFound } from "./errors.js";

export type ChannelMember = { id: string; title: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function resolveChannelMentions(body: string, members: ChannelMember[]): string[] {
  const found = new Set<string>();
  for (const member of members) {
    const escapedTitle = member.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`@(?:"${escapedTitle}"|${escapedTitle})(?![\\w])`, "i").test(body)) found.add(member.id);
    const escapedId = member.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`@${escapedId}(?![0-9a-f-])`, "i").test(body)) found.add(member.id);
  }
  return [...found];
}

export function routeUserMessage(body: string, members: ChannelMember[], ownerId: string): string[] {
  const mentions = resolveChannelMentions(body, members);
  return mentions.length ? mentions : [ownerId];
}

type Orchestrator = {
  deliverSystem(userId: string, sessionId: string, from: { id: string; title: string }, body: string): Promise<"delivered" | "queued">;
  watchChannelTurn(userId: string, sessionId: string, afterPrompts: number, timeoutMs: number, waitForPrompt?: boolean): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "exit"; output: string }>;
  toolkitCaller?(userId: string, sessionId: string, requireLead?: boolean): Promise<{ name: string }>;
};
type Manager = {
  readAgentTurn(id: string, userId: string): { prompts: number; status?: string } | null;
  findLive(id: string, userId: string): { isAlive: boolean; interrupt(): void } | undefined;
};
type ChannelRow = { id: string; user_id: string; project_id: string | null; name: string; owner_session_id: string; archived_at: Date | string | null; created_at: Date | string; };

export class Channels {
  private working = new Map<string, Set<string>>();
  private delivered = new Set<string>();
  private turnRoots = new Map<string, string>();
  private roots = new Map<string, { hops: number; active: number; capPosted: boolean }>();
  /** One channel turn per agent at a time: two queued messages to a busy agent would otherwise both capture its next reply. */
  private targetQueues = new Map<string, Promise<void>>();
  constructor(private pool: pg.Pool, private manager: Manager, private orchestrator: Orchestrator) {}

  private async channel(userId: string, id: string, includeArchived = false): Promise<ChannelRow> {
    const r = await this.pool.query(`SELECT * FROM floq_channels WHERE id=$1 AND user_id=$2${includeArchived ? "" : " AND archived_at IS NULL"}`, [id, userId]);
    if (!r.rows[0]) throw notFound("Channel not found");
    return r.rows[0] as ChannelRow;
  }
  private async members(userId: string, channelId: string): Promise<ChannelMember[]> {
    const r = await this.pool.query(`SELECT s.id, s.title FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.provider<>'shell' AND s.archived_at IS NULL ORDER BY s.created_at`, [channelId, userId]);
    return r.rows as ChannelMember[];
  }
  async list(userId: string, projectId?: string | null) {
    const rows = await this.pool.query(`SELECT c.*, COALESCE((SELECT array_agg(m.session_id::text ORDER BY m.session_id) FROM floq_channel_members m WHERE m.channel_id=c.id), '{}') member_ids, (SELECT max(created_at) FROM floq_channel_messages x WHERE x.channel_id=c.id) last_message_at FROM floq_channels c WHERE c.user_id=$1 AND ($2::uuid IS NULL OR c.project_id=$2) ORDER BY c.created_at DESC`, [userId, projectId ?? null]);
    return { channels: (rows.rows as Array<Record<string, unknown>>).map((r) => ({ id: r.id, name: r.name, projectId: r.project_id, ownerId: r.owner_session_id, memberIds: r.member_ids, archived: r.archived_at !== null, lastMessageAt: r.last_message_at, unread: 0 })) };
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
    if (typeof input.ownerId !== "string" || !members.some((m) => m.id === input.ownerId)) throw badRequest("ownerId must be one of the channel members", "invalid_channel");
    const projectId = input.projectId === undefined || input.projectId === null ? null : input.projectId;
    if (projectId !== null && (typeof projectId !== "string" || !UUID.test(projectId))) throw badRequest("projectId must be a UUID", "invalid_channel");
    if (projectId) await this.pool.query("SELECT id FROM floq_projects WHERE id=$1 AND user_id=$2", [projectId, userId]).then((r) => { if (!r.rows[0]) throw badRequest("projectId must be your project", "invalid_channel"); });
    const id = randomUUID();
    await this.pool.query("INSERT INTO floq_channels(id,user_id,project_id,name,owner_session_id) VALUES($1,$2,$3,$4,$5)", [id, userId, projectId, input.name.trim(), input.ownerId]);
    for (const m of members) await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2)", [id, m.id]);
    return { channel: { id, name: input.name.trim(), projectId, ownerId: input.ownerId, memberIds: members.map((m) => m.id), archived: false, lastMessageAt: null, unread: 0 } };
  }
  async patch(userId: string, id: string, input: Record<string, unknown>) {
    const c = await this.channel(userId, id, true);
    let members = await this.members(userId, id);
    if (input.memberIds !== undefined) members = await this.validateMembers(userId, input.memberIds);
    const owner = input.ownerId === undefined ? c.owner_session_id : input.ownerId;
    if (typeof owner !== "string" || !members.some((m) => m.id === owner)) throw badRequest("ownerId must be one of the channel members", "invalid_channel");
    if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 80)) throw badRequest("name must be 1-80 characters", "invalid_channel");
    if (input.archived !== undefined && typeof input.archived !== "boolean") throw badRequest("archived must be a boolean", "invalid_channel");
    await this.pool.query("UPDATE floq_channels SET name=$3,owner_session_id=$4,archived_at=CASE WHEN $5 THEN COALESCE(archived_at,now()) ELSE NULL END WHERE id=$1 AND user_id=$2", [id,userId,input.name === undefined ? c.name : (input.name as string).trim(),owner,input.archived ?? (c.archived_at !== null)]);
    if (input.memberIds !== undefined) {
      await this.pool.query("DELETE FROM floq_channel_members WHERE channel_id=$1", [id]);
      for (const m of members) await this.pool.query("INSERT INTO floq_channel_members(channel_id,session_id) VALUES($1,$2)", [id,m.id]);
    }
    return { channel: { id, name: input.name === undefined ? c.name : (input.name as string).trim(), projectId: c.project_id, ownerId: owner, memberIds: members.map((m) => m.id), archived: input.archived ?? (c.archived_at !== null), lastMessageAt: null, unread: 0 } };
  }
  private async insertMessage(channelId: string, authorKind: string, authorId: string | null, body: string, mentions: string[] = []) {
    const r = await this.pool.query("INSERT INTO floq_channel_messages(id,channel_id,author_kind,author_session_id,body,mentions) VALUES($1,$2,$3,$4,$5,$6::uuid[]) RETURNING id,seq,author_kind,author_session_id,body,mentions,created_at", [randomUUID(),channelId,authorKind,authorId,body,mentions]);
    return this.toMessage(r.rows[0] as Record<string, unknown>);
  }
  private toMessage(r: Record<string, unknown>) { return { id: r.id, seq: Number(r.seq), authorKind: r.author_kind, authorId: r.author_session_id, body: r.body, mentions: r.mentions, createdAt: new Date(r.created_at as string).toISOString() }; }
  async messages(userId: string, id: string, after = 0, limit = 100) {
    await this.channel(userId,id,true);
    const r = await this.pool.query("SELECT id,seq,author_kind,author_session_id,body,mentions,created_at FROM floq_channel_messages WHERE channel_id=$1 AND seq>$2 ORDER BY seq LIMIT $3", [id,after,limit]);
    return { messages: (r.rows as Array<Record<string, unknown>>).map((x) => this.toMessage(x)), working: [...(this.working.get(id) ?? [])] };
  }
  async postUser(userId: string, id: string, body: unknown) {
    if (typeof body !== "string" || !body.trim() || body.length > 20_000) throw badRequest("body must be 1-20000 characters", "invalid_channel_message");
    const c = await this.channel(userId,id);
    const members = await this.members(userId,id);
    if (!members.length) throw badRequest("Channel has no active members", "invalid_channel");
    const mentioned = resolveChannelMentions(body, members);
    const message = await this.insertMessage(id,"user",null,body.trim(),mentioned);
    const targets = mentioned.length ? mentioned : [c.owner_session_id];
    const rootId = `${id}:user:${message.id}`;
    for (const target of targets) void this.deliver(userId,c,target,`user:${message.id}`,body.trim(),rootId);
    return { message };
  }
  async postAgent(userId: string, id: string, authorId: string, body: unknown) {
    const c = await this.channel(userId,id);
    const members = await this.members(userId,id);
    if (!members.some((m) => m.id === authorId)) throw notFound("Channel not found");
    if (typeof body !== "string" || !body.trim() || body.length > 20_000) throw badRequest("body must be 1-20000 characters", "invalid_channel_message");
    const mentions = resolveChannelMentions(body,members).filter((id) => id !== authorId);
    const message = await this.insertMessage(id,"agent",authorId,body.trim(),mentions);
    const rootId = this.turnRoots.get(`${id}:${authorId}`) ?? `${id}:post:${message.id}`;
    if (mentions.length) for (const target of mentions) void this.deliver(userId,c,target,`post:${message.id}`,body.trim(),rootId,authorId);
    return { message };
  }
  private deliver(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string): Promise<void> {
    // Count the root before queueing: the parent's turn may finish (and would drop an idle root) before this delivery starts.
    const root = this.roots.get(rootId) ?? { hops: 0, active: 0, capPosted: false };
    this.roots.set(rootId, root); root.active++;
    const queueKey = userId + ":" + targetId;
    const next = (this.targetQueues.get(queueKey) ?? Promise.resolve()).then(() => this.deliverNow(userId, c, targetId, deliveryId, text, rootId, fromId)).catch(() => undefined);
    this.targetQueues.set(queueKey, next);
    void next.then(() => { if (this.targetQueues.get(queueKey) === next) this.targetQueues.delete(queueKey); });
    return next;
  }
  private async deliverNow(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string) {
    const root = this.roots.get(rootId)!;
    if (fromId === targetId) { root.active--; if (!root.active) this.roots.delete(rootId); return; }
    if (fromId) {
      if (root.hops >= 20) {
        if (!root.capPosted) { root.capPosted = true; await this.insertMessage(c.id,"system",null,"Stopped routing after 20 agent-to-agent handoffs."); }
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
    const prompt = `[Channel #${c.name}] ${author}: ${text}\n(Your final reply is posted to the channel automatically. @Name a member to hand them work. Members: ${titles}.)`;
    const turnKey = `${c.id}:${targetId}`;
    this.turnRoots.set(turnKey,rootId);
    const active = this.working.get(c.id) ?? new Set<string>(); active.add(targetId); this.working.set(c.id,active);
    const before = this.manager.readAgentTurn(targetId,userId)?.prompts ?? 0;
    try {
      const delivery = await this.orchestrator.deliverSystem(userId,targetId,{ id: fromId ?? "user", title: author },prompt);
      const result = await this.orchestrator.watchChannelTurn(userId,targetId,before,30*60_000,delivery === "queued");
      if (result.status === "done" && result.output.trim()) {
        const reply = result.output.trim();
        const mentions = resolveChannelMentions(reply,members).filter((id) => id !== targetId);
        const posted = await this.insertMessage(c.id,"agent",targetId,reply,mentions);
        if (mentions.length) for (const next of mentions) void this.deliver(userId,c,next,`reply:${posted.id}`,reply,rootId,targetId);
      } else await this.insertMessage(c.id,"system",null,result.status === "timeout" ? `${recipient.title} timed out` : `${recipient.title} stopped without replying`);
    } catch {
      await this.insertMessage(c.id,"system",null,`${recipient.title} stopped without replying`);
    } finally {
      active.delete(targetId); if (!active.size) this.working.delete(c.id);
      if (this.turnRoots.get(turnKey) === rootId) this.turnRoots.delete(turnKey);
      root.active--; if (!root.active) this.roots.delete(rootId);
      this.delivered.delete(onceKey);
    }
  }
  async stop(userId: string, id: string) {
    await this.channel(userId,id);
    for (const sessionId of this.working.get(id) ?? []) this.manager.findLive(sessionId,userId)?.interrupt();
    this.working.delete(id);
    await this.insertMessage(id,"system",null,"Stopped");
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
