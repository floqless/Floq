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
  deliverSystem(userId: string, sessionId: string, from: { id: string; title: string }, body: string): Promise<"delivered" | "queued">;
  watchChannelTurn(userId: string, sessionId: string, afterPrompts: number, timeoutMs: number, waitForPrompt?: boolean): Promise<{ status: "done" | "waiting-for-input" | "timeout" | "exit"; output: string }>;
  toolkitCaller?(userId: string, sessionId: string, requireLead?: boolean): Promise<{ name: string }>;
};
type Manager = {
  readAgentTurn(id: string, userId: string): { prompts: number; status?: string } | null;
  findLive(id: string, userId: string): { isAlive: boolean; interrupt(): void } | undefined;
};
type ChannelRow = { id: string; user_id: string; project_id: string | null; name: string; owner_session_id: string | null; paused?: boolean; is_default?: boolean; archived_at: Date | string | null; created_at: Date | string; };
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
  constructor(private pool: pg.Pool, private manager: Manager, private orchestrator: Orchestrator) {}

  private pausedChannels = new Set<string>();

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
  async members(userId: string, channelId: string): Promise<ChannelMember[]> {
    const r = await this.pool.query(`SELECT s.id, s.title FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.provider<>'shell' AND s.archived_at IS NULL ORDER BY s.created_at`, [channelId, userId]);
    return r.rows as ChannelMember[];
  }
  async list(userId: string, projectId?: string | null) {
    const rows = await this.pool.query(`SELECT c.*, COALESCE((SELECT array_agg(m.session_id::text ORDER BY m.session_id) FROM floq_channel_members m WHERE m.channel_id=c.id), '{}') member_ids, (SELECT max(created_at) FROM floq_channel_messages x WHERE x.channel_id=c.id) last_message_at FROM floq_channels c WHERE c.user_id=$1 AND ($2::uuid IS NULL OR c.project_id=$2) ORDER BY c.created_at DESC`, [userId, projectId ?? null]);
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
  toMessage(r: Record<string, unknown>) { return { id: r.id, seq: Number(r.seq), authorKind: r.author_kind, authorId: r.author_session_id, body: r.body, mentions: r.mentions, threadId: (r.thread_id as string | null) ?? null, reactions: (r.reactions as Record<string, string[]> | null) ?? {}, createdAt: new Date(r.created_at as string).toISOString() }; }
  async messages(userId: string, id: string, after = 0, limit = 100, threadId: string | null = null) {
    await this.channel(userId,id,true);
    if (threadId) await this.thread(id, threadId);
    const r = await this.pool.query(`SELECT id,seq,author_kind,author_session_id,body,mentions,created_at,thread_id,reactions FROM floq_channel_messages WHERE channel_id=$1 AND seq>$2 AND ${threadId ? "thread_id=$4" : "thread_id IS NULL"} ORDER BY seq LIMIT $3`, threadId ? [id,after,limit,threadId] : [id,after,limit]);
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
    const mentioned = resolveChannelMentions(body, members);
    const { thread, message } = threadId
      ? await this.insertThreadPost(id, threadId, "user", null, body.trim(), mentioned)
      : { thread: null, message: await this.insertMessage(id,"user",null,body.trim(),mentioned) };
    if (!this.deferredThread(thread)) await this.route(userId,c,members,thread,`user:${message.id}`,body.trim(),mentioned);
    return { message };
  }
  /** Routes a message: mentions, then (in a thread) the assignee, then the owner. With no target, posts the pick-an-owner hint. */
  async route(userId: string, c: ChannelRow, members: ChannelMember[], thread: ThreadRow | null, deliveryId: string, text: string, mentioned: string[], forced?: string[]) {
    const targets = forced ?? (thread ? routeTargets(mentioned, members, thread.assignee_session_id, c.owner_session_id) : (mentioned.length ? mentioned : c.owner_session_id ? [c.owner_session_id] : []));
    if (!targets.length) { await this.insertMessage(c.id,"system",null,NO_OWNER_MESSAGE,[],thread?.id ?? null); return; }
    const rootId = `${c.id}:${deliveryId}`;
    if (this.pausedChannels.has(c.id)) await Promise.all(targets.map((target) => this.deliver(userId,c,target,deliveryId,text,rootId,undefined,thread?.id ?? null)));
    else for (const target of targets) void this.deliver(userId,c,target,deliveryId,text,rootId,undefined,thread?.id ?? null);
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
      if (this.pausedChannels.has(c.id)) await Promise.all(mentions.map((target) => this.deliver(userId,c,target,`post:${message.id}`,body.trim(),rootId,authorId,threadId)));
      else for (const target of mentions) void this.deliver(userId,c,target,`post:${message.id}`,body.trim(),rootId,authorId,threadId);
    }
    return { message };
  }
  deliver(userId: string, c: ChannelRow, targetId: string, deliveryId: string, text: string, rootId: string, fromId?: string, threadId: string | null = null, pendingId?: string): Promise<void> {
    const resume = this.resuming.get(c.id);
    if (resume) return resume.then(() => this.deliver(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId)).catch(() => undefined);
    if (this.pausedChannels.has(c.id)) return this.storePending(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId).then(() => undefined).catch(() => undefined);
    return this.enqueueDelivery(userId, c, targetId, deliveryId, text, rootId, fromId, threadId, pendingId);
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
    const prompt = thread
      ? `[Channel #${c.name} > Thread: ${thread.title} (${thread.id})] ${author}: ${text}\n(Your final reply is posted to the thread automatically. End with a line "STATUS: done" or "STATUS: blocked" to set the thread status. @Name a member to hand them work. Members: ${titles}.)`
      : `[Channel #${c.name}] ${author}: ${text}\n(Your final reply is posted to the channel automatically. @Name a member to hand them work. Members: ${titles}.)`;
    if (thread?.status === "open") await this.setThreadStatus(c.id, thread.id, "in_progress");
    const turnKey = `${c.id}:${targetId}`;
    this.turnRoots.set(turnKey,rootId);
    const active = this.working.get(c.id) ?? new Set<string>(); active.add(targetId); this.working.set(c.id,active);
    const before = this.manager.readAgentTurn(targetId,userId)?.prompts ?? 0;
    try {
      const delivery = await this.orchestrator.deliverSystem(userId,targetId,{ id: fromId ?? "user", title: author },prompt);
      const result = await this.orchestrator.watchChannelTurn(userId,targetId,before,30*60_000,delivery === "queued");
      if (result.status === "done" && result.output.trim()) {
        const parsed = thread ? parseThreadStatus(result.output.trim()) : { body: result.output.trim(), status: null };
        const reply = parsed.body;
        if (reply) {
          const mentions = resolveChannelMentions(reply,members).filter((id) => id !== targetId);
          const posted = await this.insertMessage(c.id,"agent",targetId,reply,mentions,threadId);
          if (mentions.length) for (const next of mentions) void this.deliver(userId,c,next,`reply:${posted.id}`,reply,rootId,targetId,threadId);
        }
        if (thread && parsed.status) await this.setThreadStatus(c.id, thread.id, parsed.status, recipient.title);
      } else await this.insertMessage(c.id,"system",null,result.status === "timeout" ? `${recipient.title} timed out` : `${recipient.title} stopped without replying`,[],threadId);
    } catch {
      await this.insertMessage(c.id,"system",null,`${recipient.title} stopped without replying`,[],threadId);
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
