import { randomUUID } from "node:crypto";
import type pg from "pg";
import { badRequest, notFound } from "./errors.js";
import { resolveChannelMentions, type Channels, type ThreadRow } from "./channels.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const THREAD_STATUSES = ["open", "in_progress", "blocked", "done", "cancelled"] as const;
export const THREAD_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

export type ThreadInput = { title?: unknown; body?: unknown; priority?: unknown; assigneeId?: unknown; targetId?: unknown; dueAt?: unknown; runAt?: unknown; status?: unknown; position?: unknown };

function date(v: unknown, name: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  const d = typeof v === "string" || typeof v === "number" ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw badRequest(`${name} must be an ISO date`, "invalid_thread");
  return d.toISOString();
}

export class ChannelThreads {
  constructor(private pool: pg.Pool, private channels: Channels) {}

  private toThread(r: Record<string, unknown>) {
    const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString());
    return { id: r.id, channelId: r.channel_id, title: r.title, status: r.status, priority: r.priority, assigneeId: r.assignee_session_id ?? null, dueAt: iso(r.due_at), runAt: iso(r.run_at), routineId: r.routine_id ?? null, createdBy: r.created_by, position: Number(r.position), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), completedAt: iso(r.completed_at), lastMessageAt: iso(r.last_message_at), messageCount: Number(r.message_count ?? 0) };
  }
  private static SELECT = "SELECT t.*, (SELECT max(m.created_at) FROM floq_channel_messages m WHERE m.thread_id=t.id) last_message_at, (SELECT count(*) FROM floq_channel_messages m WHERE m.thread_id=t.id) message_count FROM floq_channel_threads t";

  private async view(threadId: string) {
    const r = await this.pool.query(`${ChannelThreads.SELECT} WHERE t.id=$1`, [threadId]);
    return this.toThread(r.rows[0] as Record<string, unknown>);
  }
  private checkStatus(v: unknown) { if (typeof v !== "string" || !(THREAD_STATUSES as readonly string[]).includes(v)) throw badRequest("invalid status", "invalid_thread"); return v; }

  async list(userId: string, channelId: string, status?: string | null) {
    await this.channels.channel(userId, channelId, true);
    if (status) this.checkStatus(status);
    const r = await this.pool.query(`${ChannelThreads.SELECT} WHERE t.channel_id=$1 AND ($2::text IS NULL OR t.status=$2) ORDER BY t.position, t.created_at`, [channelId, status || null]);
    return { threads: (r.rows as Array<Record<string, unknown>>).map((x) => this.toThread(x)) };
  }
  async listAll(userId: string, projectId: string | null, status?: string | null, assignee?: string | null) {
    if (projectId && !UUID.test(projectId)) throw badRequest("projectId must be a UUID", "invalid_thread");
    if (assignee && !UUID.test(assignee)) throw badRequest("assignee must be a UUID", "invalid_thread");
    if (status) this.checkStatus(status);
    const r = await this.pool.query(`${ChannelThreads.SELECT} JOIN floq_channels c ON c.id=t.channel_id WHERE c.user_id=$1 AND c.archived_at IS NULL AND ($2::uuid IS NULL OR c.project_id=$2) AND ($3::text IS NULL OR t.status=$3) AND ($4::uuid IS NULL OR t.assignee_session_id=$4) ORDER BY t.position, t.created_at`, [userId, projectId || null, status || null, assignee || null]);
    return { threads: (r.rows as Array<Record<string, unknown>>).map((x) => this.toThread(x)) };
  }

  /** Creates a thread; the body becomes its first message and is routed unless run_at is in the future. targetId (routines) overrides the assignee. */
  async create(userId: string, channelId: string, input: ThreadInput, createdBy = "user", routineId: string | null = null) {
    const c = await this.channels.channel(userId, channelId);
    const members = await this.channels.members(userId, channelId);
    if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 200) throw badRequest("title must be 1-200 characters", "invalid_thread");
    if (input.body !== undefined && input.body !== null && (typeof input.body !== "string" || input.body.length > 20_000)) throw badRequest("body must be at most 20000 characters", "invalid_thread");
    const priority = input.priority ?? "normal";
    if (typeof priority !== "string" || !(THREAD_PRIORITIES as readonly string[]).includes(priority)) throw badRequest("invalid priority", "invalid_thread");
    const assignee = input.targetId ?? input.assigneeId ?? null;
    if (assignee !== null && (typeof assignee !== "string" || !members.some((m) => m.id === assignee))) throw badRequest("assigneeId must be a channel member", "invalid_thread");
    const routineTargets = routineId ? (typeof input.targetId === "string" ? [input.targetId] : c.owner_session_id ? [c.owner_session_id] : []) : null;
    const dueAt = date(input.dueAt, "dueAt"), runAt = date(input.runAt, "runAt");
    const id = randomUUID();
    const pos = await this.pool.query("SELECT COALESCE(max(position),0)+1 p FROM floq_channel_threads WHERE channel_id=$1", [channelId]);
    await this.pool.query("INSERT INTO floq_channel_threads(id,channel_id,title,priority,assignee_session_id,due_at,run_at,created_by,routine_id,position) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, channelId, input.title.trim(), priority, assignee, dueAt, runAt, createdBy, routineId, Number((pos.rows[0] as { p: number }).p)]);
    const body = typeof input.body === "string" ? input.body.trim() : "";
    const agentAuthor = UUID.test(createdBy) ? createdBy : null;
    const thread = await this.channels.thread(channelId, id);
    if (body) {
      const mentions = resolveChannelMentions(body, members);
      const msg = await this.channels.insertMessage(channelId, agentAuthor ? "agent" : "user", agentAuthor, body, mentions, id);
      if (!(runAt && new Date(runAt) > new Date())) {
        if (routineTargets) await this.channels.route(userId, c, members, thread, `routine:${routineId}:${msg.id}`, body, [], routineTargets);
        else await this.channels.route(userId, c, members, thread, `user:${msg.id}`, body, mentions.filter((m) => m !== agentAuthor));
      }
    } else if (!(runAt && new Date(runAt) > new Date())) {
      if (routineTargets) await this.channels.route(userId, c, members, thread, `routine:${routineId}:${id}`, input.title.trim(), [], routineTargets);
      else await this.channels.route(userId, c, members, thread, `thread:${id}`, input.title.trim(), []);
    }
    return { thread: await this.view(id) };
  }

  /** Inserts a routine thread and its first message inside the routine row's transaction. Caller routes after commit. */
  async createRoutineOccurrence(client: Pick<pg.PoolClient, "query">, userId: string, channelId: string, input: { title: string; body: string; targetId?: string }, routineId: string): Promise<{ dispatch(): Promise<void> }> {
    // Keep reads on the locked routine transaction. A one-connection test pool (PGlite) cannot service a
    // pool-level query while this client holds its transaction, and real pools should see one snapshot.
    const channelResult = await client.query("SELECT * FROM floq_channels WHERE id=$1 AND user_id=$2 AND archived_at IS NULL", [channelId, userId]);
    if (!channelResult.rows[0]) throw notFound("Channel not found");
    const c = channelResult.rows[0] as Awaited<ReturnType<Channels["channel"]>>;
    const memberResult = await client.query("SELECT s.id,s.title FROM floq_channel_members m JOIN agent_sessions s ON s.id=m.session_id WHERE m.channel_id=$1 AND s.user_id=$2 AND s.provider<>'shell' AND s.archived_at IS NULL ORDER BY s.created_at", [channelId, userId]);
    const members = memberResult.rows as Awaited<ReturnType<Channels["members"]>>;
    const title = input.title.trim();
    if (!title || title.length > 200 || input.body.length > 20_000) throw badRequest("invalid routine thread", "invalid_thread");
    const targetId = input.targetId && members.some((m) => m.id === input.targetId) ? input.targetId : null;
    const position = await client.query("SELECT COALESCE(max(position),0)+1 p FROM floq_channel_threads WHERE channel_id=$1", [channelId]);
    const id = randomUUID();
    const inserted = await client.query("INSERT INTO floq_channel_threads(id,channel_id,title,priority,assignee_session_id,created_by,routine_id,position) VALUES($1,$2,$3,'normal',$4,'routine',$5,$6) RETURNING *", [id, channelId, title, targetId, routineId, Number((position.rows[0] as { p: number }).p)]);
    const thread = inserted.rows[0] as ThreadRow;
    const body = input.body.trim();
    const mentions = body ? resolveChannelMentions(body, members) : [];
    if (body) await this.channels.insertMessage(channelId, "user", null, body, mentions, id, client);
    const target = targetId ?? c.owner_session_id;
    return {
      dispatch: async () => {
        await this.channels.route(userId, c, members, thread, `routine:${routineId}:${id}`, body || title, [], target ? [target] : []);
      },
    };
  }

  async patch(userId: string, channelId: string, threadId: string, input: ThreadInput) {
    const c = await this.channels.channel(userId, channelId, true);
    const before = await this.channels.thread(channelId, threadId);
    const sets: string[] = []; const vals: unknown[] = [threadId];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (input.title !== undefined) { if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 200) throw badRequest("title must be 1-200 characters", "invalid_thread"); set("title", input.title.trim()); }
    if (input.priority !== undefined) { if (typeof input.priority !== "string" || !(THREAD_PRIORITIES as readonly string[]).includes(input.priority)) throw badRequest("invalid priority", "invalid_thread"); set("priority", input.priority); }
    if (input.dueAt !== undefined) set("due_at", date(input.dueAt, "dueAt"));
    if (input.runAt !== undefined) set("run_at", date(input.runAt, "runAt"));
    if (input.position !== undefined) { if (typeof input.position !== "number" || !Number.isFinite(input.position)) throw badRequest("position must be a number", "invalid_thread"); set("position", input.position); }
    let reassignTo: string | null = null;
    let didReassign = false;
    if (input.assigneeId !== undefined) {
      const a = input.assigneeId;
      if (a !== null) {
        if (typeof a !== "string") throw badRequest("assigneeId must be a UUID or null", "invalid_thread");
        if (!(await this.channels.members(userId, channelId)).some((m) => m.id === a)) throw badRequest("assigneeId must be a channel member", "invalid_thread");
      }
      if (a !== before.assignee_session_id) { set("assignee_session_id", a); reassignTo = a as string | null; didReassign = true; }
    }
    const status = input.status === undefined ? null : this.checkStatus(input.status);
    if (sets.length) await this.pool.query(`UPDATE floq_channel_threads SET ${sets.join(",")},updated_at=now() WHERE id=$1`, vals);
    if (status) await this.channels.setThreadStatus(channelId, threadId, status);
    if (didReassign && !c.archived_at) await this.reassign(userId, c, threadId, reassignTo);
    return { thread: await this.view(threadId) };
  }

  /** Reassign: announce it in the thread and hand the last user message to the new assignee. */
  private async reassign(userId: string, c: Awaited<ReturnType<Channels["channel"]>>, threadId: string, assigneeId: string | null) {
    const members = await this.channels.members(userId, c.id);
    const who = assigneeId ? members.find((m) => m.id === assigneeId)?.title ?? "agent" : "channel owner";
    await this.channels.insertMessage(c.id, "system", null, `Reassigned to ${who}`, [], threadId);
    const last = await this.pool.query("SELECT id,body FROM floq_channel_messages WHERE thread_id=$1 AND author_kind='user' ORDER BY seq DESC LIMIT 1", [threadId]);
    const row = last.rows[0] as { id: string; body: string } | undefined;
    const thread = await this.channels.thread(c.id, threadId);
    await this.channels.route(userId, c, members, thread, `reassign:${randomUUID()}`, row?.body ?? thread.title, [], assigneeId ? [assigneeId] : undefined);
  }

  /** Delivers open threads whose run_at has passed. Called by the scheduler every ~30 s. Returns the number delivered. */
  async tick(now: Date = new Date()): Promise<number> {
    const due = await this.pool.query("SELECT t.id,t.channel_id,c.user_id FROM floq_channel_threads t JOIN floq_channels c ON c.id=t.channel_id WHERE t.status='open' AND t.run_at IS NOT NULL AND t.run_at<=$1 AND c.archived_at IS NULL AND c.paused=FALSE ORDER BY t.run_at LIMIT 50", [now.toISOString()]);
    let n = 0;
    for (const d of due.rows as Array<{ id: string; channel_id: string; user_id: string }>) {
      const client = await this.pool.connect();
      let messages: Array<{ id: string; author_kind: string; body: string; mentions: string[] }> = [];
      try {
        await client.query("BEGIN");
        const locked = await client.query("SELECT t.id FROM floq_channel_threads t JOIN floq_channels c ON c.id=t.channel_id WHERE t.id=$1 AND t.status='open' AND t.run_at IS NOT NULL AND t.run_at<=$2 AND c.archived_at IS NULL AND c.paused=FALSE FOR UPDATE OF t", [d.id, now.toISOString()]);
        if (!locked.rows[0]) { await client.query("ROLLBACK"); continue; }
        const items = await client.query("SELECT id,author_kind,body,mentions FROM floq_channel_messages WHERE thread_id=$1 AND (author_kind='user' OR (author_kind='agent' AND (cardinality(mentions)>0 OR seq=(SELECT min(seq) FROM floq_channel_messages WHERE thread_id=$1 AND author_kind<>'system')))) ORDER BY seq", [d.id]);
        messages = items.rows as typeof messages;
        await client.query("UPDATE floq_channel_threads SET run_at=NULL,updated_at=now() WHERE id=$1", [d.id]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally { client.release(); }
      const c = await this.channels.channel(d.user_id, d.channel_id);
      const members = await this.channels.members(d.user_id, d.channel_id);
      const thread = await this.channels.thread(d.channel_id, d.id);
      if (messages.length) {
        for (const message of messages) {
          const mentions = message.mentions ?? [];
          await this.channels.route(d.user_id, c, members, thread, `run:${d.id}:${message.id}`, message.body, mentions);
        }
      } else {
        await this.channels.route(d.user_id, c, members, thread, `run:${d.id}:${randomUUID()}`, thread.title, []);
      }
      n++;
    }
    return n;
  }

  async react(userId: string, channelId: string, messageId: string, emoji: unknown, add: boolean) {
    await this.channels.channel(userId, channelId, true);
    if (typeof emoji !== "string" || !emoji.trim() || emoji.length > 32) throw badRequest("emoji must be 1-32 characters", "invalid_reaction");
    if (!UUID.test(messageId)) throw notFound("Message not found");
    const r = await this.pool.query("SELECT reactions FROM floq_channel_messages WHERE id=$1 AND channel_id=$2", [messageId, channelId]);
    if (!r.rows[0]) throw notFound("Message not found");
    const reactions = { ...((r.rows[0] as { reactions: Record<string, string[]> | null }).reactions ?? {}) };
    const list = (reactions[emoji] ?? []).filter((a) => a !== "user");
    if (add) list.push("user");
    if (list.length) reactions[emoji] = list; else delete reactions[emoji];
    const u = await this.pool.query("UPDATE floq_channel_messages SET reactions=$3::jsonb WHERE id=$1 AND channel_id=$2 RETURNING id,seq,author_kind,author_session_id,body,mentions,created_at,thread_id,reactions", [messageId, channelId, JSON.stringify(reactions)]);
    return { message: this.channels.toMessage(u.rows[0] as Record<string, unknown>) };
  }
}
