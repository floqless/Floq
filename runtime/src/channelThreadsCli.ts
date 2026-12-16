import type pg from "pg";
import { notFound } from "./errors.js";

export interface ThreadCliContext { userId: string; projectId: string; sessionId: string }
export interface ThreadCliService {
  list(userId: string, channelId: string, status?: string): Promise<{ threads: Array<{ id: unknown; channelId: unknown; [key: string]: unknown }> }>;
  listAll(userId: string, projectId: string | null, status?: string, assignee?: string | null): Promise<{ threads: Array<{ id: unknown; channelId: unknown; [key: string]: unknown }> }>;
  create(userId: string, channelId: string, input: Record<string, unknown>, createdBy: string): Promise<unknown>;
  patch(userId: string, channelId: string, threadId: string, input: Record<string, unknown>): Promise<unknown>;
}
export interface ThreadCliDeps { pool: pg.Pool; threads: ThreadCliService; postAgent(userId: string, channelId: string, sessionId: string, body: unknown, threadId: string): Promise<unknown> }

/** Dispatches authenticated internal CLI routes through Slice A's thread service. */
export async function dispatchThreadCli(path: string, body: Record<string, unknown>, ctx: ThreadCliContext, deps: ThreadCliDeps): Promise<unknown> {
  const status = typeof body.status === "string" ? body.status === "todo" ? "open" : body.status : undefined;
  const projectChannel = async (channelId: string): Promise<void> => {
    const r = await deps.pool.query("SELECT id FROM floq_channels WHERE id=$1 AND user_id=$2 AND project_id=$3 AND archived_at IS NULL", [channelId, ctx.userId, ctx.projectId]);
    if (!r.rows[0]) throw notFound("Channel not found");
  };
  if (path === "threads/list") {
    let result;
    if (typeof body.channelId === "string") { await projectChannel(body.channelId); result = await deps.threads.list(ctx.userId, body.channelId, status); }
    else if (body.defaultOnly === true) {
      const c = await deps.pool.query<{ id: string }>("SELECT id FROM floq_channels WHERE user_id=$1 AND project_id=$2 AND archived_at IS NULL ORDER BY is_default DESC,created_at ASC LIMIT 1", [ctx.userId, ctx.projectId]);
      result = c.rows[0] ? await deps.threads.list(ctx.userId, c.rows[0].id, status) : { threads: [] };
    } else result = await deps.threads.listAll(ctx.userId, ctx.projectId, status, body.mine === true ? ctx.sessionId : null);
    return { threads: body.mine === true ? result.threads.filter((t) => t.assigneeId === ctx.sessionId) : result.threads };
  }
  if (path === "threads/show" || path === "threads/post" || path === "threads/status" || path === "threads/update") {
    const { threads } = await deps.threads.listAll(ctx.userId, ctx.projectId);
    const thread = threads.find((t) => t.id === body.id);
    if (!thread) throw notFound("Thread not found");
    if (path === "threads/show") return { thread };
    if (path === "threads/post") return deps.postAgent(ctx.userId, String(thread.channelId), ctx.sessionId, body.body, String(thread.id));
    if (path === "threads/update") {
      const result = await deps.threads.patch(ctx.userId, String(thread.channelId), String(thread.id), { title: body.title, status: body.status === "todo" ? "open" : body.status });
      if (typeof body.description === "string" && body.description.trim()) await deps.postAgent(ctx.userId, String(thread.channelId), ctx.sessionId, body.description, String(thread.id));
      if (typeof body.comment === "string" && body.comment.trim()) await deps.postAgent(ctx.userId, String(thread.channelId), ctx.sessionId, body.comment, String(thread.id));
      return result;
    }
    return deps.threads.patch(ctx.userId, String(thread.channelId), String(thread.id), { status: body.status === "todo" ? "open" : body.status });
  }
  if (path === "threads/create") {
    let channelId = typeof body.channelId === "string" ? body.channelId : "";
    if (!channelId) {
      const c = await deps.pool.query<{ id: string }>("SELECT id FROM floq_channels WHERE user_id=$1 AND project_id=$2 AND archived_at IS NULL ORDER BY is_default DESC,created_at ASC LIMIT 1", [ctx.userId, ctx.projectId]);
      channelId = c.rows[0]?.id ?? "";
    }
    if (!channelId) throw notFound("No channel exists for this project");
    await projectChannel(channelId);
    return deps.threads.create(ctx.userId, channelId, { title: body.title, body: body.body, priority: body.priority, assigneeId: body.assigneeId, dueAt: body.dueAt, runAt: body.runAt }, ctx.sessionId);
  }
  throw notFound();
}
